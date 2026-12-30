package expo.modules.localdropnative

import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

class LocalDropHttpClient(
    private val context: Context,
    private val wifiLock: LocalDropWifiLock,
    private val onProgress: (Map<String, Any?>) -> Unit
) {
    private val cancelledSessions = ConcurrentHashMap<String, AtomicBoolean>()

    init {
        // Allow HttpURLConnection's built-in keep-alive pool to hold up to 6 parallel
        // small-file streams plus control requests without churning TCP handshakes.
        try {
            System.setProperty("http.keepAlive", "true")
            System.setProperty("http.maxConnections", "8")
        } catch (_: SecurityException) {
            // Leave JVM default if restricted.
        }
    }

    fun getLocalWifiIp(): String {
        return try {
            val interfaces = NetworkInterface.getNetworkInterfaces() ?: return "0.0.0.0"
            for (intf in interfaces) {
                if (!intf.isUp || intf.isLoopback) continue
                for (addr in intf.inetAddresses) {
                    if (addr is Inet4Address && !addr.isLoopbackAddress && addr.isSiteLocalAddress) {
                        val ip = addr.hostAddress
                        if (!ip.isNullOrBlank()) return ip
                    }
                }
            }
            "0.0.0.0"
        } catch (_: Exception) {
            "0.0.0.0"
        }
    }

    fun fetchPeerInfo(ip: String, port: Int): Map<String, Any?> {
        require(LocalDropSecurity.isValidLanIpv4(ip)) { "Enter a valid local IPv4 address" }
        val safePort = port.coerceIn(1024, 65535)
        val url = URL("http://$ip:$safePort/info")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 5_000
            readTimeout = 5_000
            useCaches = false
            setRequestProperty("Connection", "keep-alive")
            setRequestProperty("Accept-Encoding", "identity")
        }
        return try {
            val code = conn.responseCode
            val text = readAndCloseBody(conn, code)
            if (code !in 200..299) {
                throw IllegalStateException("Peer responded with HTTP $code")
            }
            val json = JSONObject(text)
            mapOf(
                "id" to json.optString("id", "peer-$ip"),
                "name" to json.optString("name", "Device ${ip.substringAfterLast('.')}"),
                "type" to json.optString("type", "desktop"),
                "ip" to ip,
                "port" to json.optInt("port", safePort),
                "version" to json.optInt("version", 1)
            )
        } catch (e: Exception) {
            conn.disconnect()
            throw e
        }
    }

    fun requestTransfer(
        ip: String,
        port: Int,
        sender: Map<String, Any?>,
        files: List<Map<String, Any?>>
    ): Map<String, Any?> {
        require(LocalDropSecurity.isValidLanIpv4(ip)) { "Enter a valid local IPv4 address" }
        val safePort = port.coerceIn(1024, 65535)
        val payload = JSONObject()
            .put("sender", JSONObject(sender))
            .put("files", JSONArray(files.map { JSONObject(it) }))
            .put("createdAt", System.currentTimeMillis().toString())
        val bytes = payload.toString().toByteArray(Charsets.UTF_8)

        val url = URL("http://$ip:$safePort/transfer/request")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 10_000
            readTimeout = 65_000 // allows recipient user time to tap Accept/Decline
            setFixedLengthStreamingMode(bytes.size)
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Connection", "keep-alive")
            setRequestProperty("Accept-Encoding", "identity")
        }

        return try {
            conn.outputStream.use { it.write(bytes) }
            val code = conn.responseCode
            val text = readAndCloseBody(conn, code)
            val json = runCatching { JSONObject(text) }.getOrElse { JSONObject() }
            if (code !in 200..299 || !json.optBoolean("accepted", false)) {
                return mapOf(
                    "accepted" to false,
                    "sessionId" to "",
                    "token" to "",
                    "reason" to json.optString("reason", "Transfer declined (HTTP $code)")
                )
            }
            val sessionId = json.optString("sessionId", "")
            val token = json.optString("token", "")
            if (sessionId.isNotEmpty()) {
                cancelledSessions[sessionId] = AtomicBoolean(false)
            }
            mapOf(
                "accepted" to true,
                "sessionId" to sessionId,
                "token" to token
            )
        } catch (e: Exception) {
            conn.disconnect()
            throw e
        }
    }

    /**
     * Streams a local Android content:// or file:// URI straight into HTTP PUT with:
     * - Adaptive buffer (256 KB – 4 MB) and natural blocking TCP backpressure
     * - HTTP/1.1 Keep-Alive connection reuse (no disconnect() on normal completion)
     * - Raw uncompressed binary (Content-Encoding / Accept-Encoding: identity)
     * - Single-pass inline SHA-256 hashing while streaming (never a second read pass)
     * - Ref-counted Wi-Fi low-latency/high-perf lock held during transfer
     * - Monotonic progress updates capped at 4 per second (never carrying file bytes to JS)
     */
    fun uploadFile(
        ip: String,
        port: Int,
        sessionId: String,
        token: String,
        fileId: String,
        uriString: String,
        fileName: String,
        totalBytes: Long,
        startOffset: Long = 0L
    ): Boolean {
        require(LocalDropSecurity.isValidLanIpv4(ip)) { "Invalid peer IP" }
        require(LocalDropSecurity.isValidId(sessionId) && LocalDropSecurity.isValidId(fileId)) {
            "Invalid session or file id"
        }
        val cancelFlag = cancelledSessions.getOrPut(sessionId) { AtomicBoolean(false) }
        if (cancelFlag.get()) return false

        val safePort = port.coerceIn(1024, 65535)
        val chunkLength = maxOf(0L, totalBytes - startOffset)
        val bufferSize = LocalDropSecurity.chooseStreamBufferBytes(chunkLength)
        val uri = Uri.parse(uriString)
        val stream: InputStream = context.contentResolver.openInputStream(uri)
            ?: throw IllegalStateException("Could not open selected file")

        val url = URL("http://$ip:$safePort/transfer/$sessionId/$fileId")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "PUT"
            doOutput = true
            useCaches = false
            connectTimeout = 10_000
            readTimeout = 30_000
            // Fixed-length streaming avoids buffering the whole body in heap memory.
            setFixedLengthStreamingMode(chunkLength)
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Content-Type", "application/octet-stream")
            setRequestProperty("Content-Encoding", "identity")
            setRequestProperty("Accept-Encoding", "identity")
            setRequestProperty("Connection", "keep-alive")
            if (totalBytes > 0L) {
                setRequestProperty("Content-Range", "bytes $startOffset-${totalBytes - 1}/$totalBytes")
            }
        }

        val buffer = ByteArray(bufferSize)
        val digest = if (startOffset == 0L) MessageDigest.getInstance("SHA-256") else null
        var sentBytes = startOffset
        var lastEmitNanos = 0L
        val startedAtNanos = System.nanoTime()

        wifiLock.acquire()
        return try {
            stream.use { input ->
                if (startOffset > 0L) {
                    var skipped = 0L
                    while (skipped < startOffset) {
                        val n = input.skip(startOffset - skipped)
                        if (n <= 0) break
                        skipped += n
                    }
                }

                BufferedOutputStream(conn.outputStream, bufferSize).use { out ->
                    var remaining = chunkLength
                    while (remaining > 0L) {
                        if (cancelFlag.get()) {
                            conn.disconnect()
                            emitProgress(sessionId, fileId, fileName, "cancelled", sentBytes, totalBytes, 0.0, null, "Cancelled", null)
                            return false
                        }
                        val toRead = minOf(remaining, buffer.size.toLong()).toInt()
                        val n = input.read(buffer, 0, toRead)
                        if (n <= 0) break
                        // Single-pass SHA-256 update on the same buffer before writing out.
                        digest?.update(buffer, 0, n)
                        // Blocking write naturally applies TCP socket backpressure.
                        out.write(buffer, 0, n)
                        remaining -= n
                        sentBytes += n

                        val nowNanos = System.nanoTime()
                        // Strict monotonic throttle: at most 4 progress updates per second.
                        if (nowNanos - lastEmitNanos >= LocalDropSecurity.PROGRESS_INTERVAL_NANOS) {
                            lastEmitNanos = nowNanos
                            val elapsedSec = maxOf(0.05, (nowNanos - startedAtNanos) / 1_000_000_000.0)
                            val speed = (sentBytes - startOffset) / elapsedSec
                            val eta = if (speed > 0) (totalBytes - sentBytes) / speed else null
                            emitProgress(sessionId, fileId, fileName, "sending", sentBytes, totalBytes, speed, eta, null, null)
                        }
                    }
                    out.flush()
                }

                val code = conn.responseCode
                // Fully consume and close the response stream so the socket returns to keep-alive pool.
                readAndCloseBody(conn, code)

                val sha256Hex = digest?.digest()?.let { LocalDropSecurity.bytesToHex(it) }
                if (code in 200..299) {
                    emitProgress(sessionId, fileId, fileName, "completed", totalBytes, totalBytes, 0.0, 0.0, null, sha256Hex)
                    true
                } else {
                    emitProgress(sessionId, fileId, fileName, "failed", sentBytes, totalBytes, 0.0, null, "Upload failed (HTTP $code)", null)
                    false
                }
            }
        } catch (e: Exception) {
            conn.disconnect()
            emitProgress(sessionId, fileId, fileName, "failed", sentBytes, totalBytes, 0.0, null, e.message ?: "Network error", null)
            false
        } finally {
            wifiLock.release()
        }
    }

    fun cancelSession(ip: String, port: Int, sessionId: String, token: String) {
        cancelledSessions[sessionId]?.set(true)
        if (!LocalDropSecurity.isValidLanIpv4(ip) || !LocalDropSecurity.isValidId(sessionId)) return
        val safePort = port.coerceIn(1024, 65535)
        val url = URL("http://$ip:$safePort/transfer/$sessionId/cancel")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 5_000
            readTimeout = 5_000
            setRequestProperty("Connection", "keep-alive")
            setRequestProperty("Accept-Encoding", "identity")
            if (token.isNotEmpty()) {
                setRequestProperty("Authorization", "Bearer $token")
            }
        }
        try {
            val code = conn.responseCode
            readAndCloseBody(conn, code)
        } catch (_: Exception) {
            conn.disconnect()
        } finally {
            cancelledSessions.remove(sessionId)
        }
    }

    private fun readAndCloseBody(conn: HttpURLConnection, code: Int): String {
        val stream = if (code in 200..299) conn.inputStream else conn.errorStream
        return stream?.bufferedReader()?.use { it.readText() }.orEmpty()
    }

    private fun emitProgress(
        sessionId: String,
        fileId: String,
        fileName: String,
        status: String,
        transferred: Long,
        total: Long,
        speedBps: Double,
        etaSeconds: Double?,
        errorMessage: String?,
        sha256: String?
    ) {
        onProgress(
            mapOf(
                "sessionId" to sessionId,
                "fileId" to fileId,
                "fileName" to fileName,
                "direction" to "sent",
                "status" to status,
                "transferredBytes" to transferred.toDouble(),
                "totalBytes" to total.toDouble(),
                "speedBytesPerSec" to speedBps,
                "etaSeconds" to etaSeconds,
                "errorMessage" to errorMessage,
                "sha256" to sha256
            )
        )
    }
}
