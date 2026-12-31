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
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/**
 * HTTP client implementing exact localdrop v1 transfer & QR fallback endpoints:
 * - GET  /info                       -> parses discovery JSON
 * - POST /hello                      -> sends own discovery JSON so both sides list each other
 * - POST /request                    -> {id, name, files:[{fileId, name, size}]} -> {token} or 403
 * - POST /upload?token=&fileId=      -> raw streamed file body (no whole-file buffering)
 * - POST /cancel?token=              -> cancels remote session
 */
class LocalDropHttpClient(
    private val context: Context,
    private val wifiLock: LocalDropWifiLock,
    private val onProgress: (Map<String, Any?>) -> Unit
) {
    private val cancelledSessions = ConcurrentHashMap<String, AtomicBoolean>()

    init {
        try {
            System.setProperty("http.keepAlive", "true")
            System.setProperty("http.maxConnections", "8")
        } catch (_: SecurityException) {
            // Leave JVM default if restricted.
        }
    }

    /**
     * Enumerates all active non-loopback site-local IPv4 addresses (Wi-Fi + hotspot/tethering).
     * Prioritizes Wi-Fi and hotspot interfaces ahead of generic/cellular interfaces.
     */
    fun getLocalWifiIps(): List<String> {
        val preferred = mutableListOf<String>()
        val others = mutableListOf<String>()
        val seen = HashSet<String>()
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces() ?: return emptyList()
            for (intf in interfaces) {
                if (!intf.isUp || intf.isLoopback) continue
                val ifaceName = intf.name.lowercase()
                val isCellular = ifaceName.startsWith("rmnet") || ifaceName.startsWith("ccmni") || ifaceName.startsWith("pdp")
                val isWifiOrHotspot = ifaceName.startsWith("wlan") ||
                    ifaceName.startsWith("ap") ||
                    ifaceName.startsWith("swlan") ||
                    ifaceName.startsWith("softap") ||
                    ifaceName.startsWith("rndis") ||
                    ifaceName.startsWith("eth") ||
                    ifaceName.startsWith("usb")
                for (addr in intf.inetAddresses) {
                    if (addr is Inet4Address && !addr.isLoopbackAddress && addr.isSiteLocalAddress) {
                        val ip = addr.hostAddress ?: continue
                        if (!seen.add(ip)) continue
                        if (isWifiOrHotspot) {
                            preferred.add(ip)
                        } else if (!isCellular) {
                            others.add(ip)
                        }
                    }
                }
            }
        } catch (_: Exception) {
            // Return whatever we collected
        }
        return preferred + others
    }

    fun getLocalWifiIp(): String = getLocalWifiIps().firstOrNull() ?: "0.0.0.0"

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
            val app = json.optString("app", "")
            if (app.isNotEmpty() && app != LocalDropDiscovery.APP_ID) {
                throw IllegalStateException("Not a localdrop device")
            }
            val wireType = json.optString("type", "pc")
            val version = if (json.has("v")) json.optInt("v", 1) else json.optInt("version", 1)
            mapOf(
                "id" to json.optString("id", "peer-$ip"),
                "name" to json.optString("name", "Device ${ip.substringAfterLast('.')}"),
                "type" to LocalDropDiscovery.mapWireTypeToUi(wireType),
                "ip" to ip,
                "port" to json.optInt("port", safePort),
                "version" to version
            )
        } catch (e: Exception) {
            conn.disconnect()
            throw e
        }
    }

    fun sendHello(
        ip: String,
        port: Int,
        localId: String,
        localName: String,
        localHttpPort: Int
    ): Map<String, Any?> {
        require(LocalDropSecurity.isValidLanIpv4(ip)) { "Enter a valid local IPv4 address" }
        val safePort = port.coerceIn(1024, 65535)
        val payload = JSONObject()
            .put("app", LocalDropDiscovery.APP_ID)
            .put("v", LocalDropDiscovery.PROTOCOL_VERSION)
            .put("id", localId)
            .put("name", localName)
            .put("type", "mobile")
            .put("port", localHttpPort)
        val bytes = payload.toString().toByteArray(Charsets.UTF_8)

        val url = URL("http://$ip:$safePort/hello")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 5_000
            readTimeout = 5_000
            useCaches = false
            setFixedLengthStreamingMode(bytes.size)
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Connection", "keep-alive")
            setRequestProperty("Accept-Encoding", "identity")
        }
        return try {
            conn.outputStream.use { it.write(bytes) }
            val code = conn.responseCode
            val text = readAndCloseBody(conn, code)
            if (code !in 200..299) {
                throw IllegalStateException("Hello failed with HTTP $code")
            }
            val json = runCatching { JSONObject(text) }.getOrElse { JSONObject() }
            val wireType = json.optString("type", "pc")
            val version = if (json.has("v")) json.optInt("v", 1) else 1
            mapOf(
                "id" to json.optString("id", "peer-$ip"),
                "name" to json.optString("name", "Device ${ip.substringAfterLast('.')}"),
                "type" to LocalDropDiscovery.mapWireTypeToUi(wireType),
                "ip" to ip,
                "port" to json.optInt("port", safePort),
                "version" to version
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
        val senderId = (sender["id"] as? String).orEmpty()
        val senderName = (sender["name"] as? String).orEmpty()
        val senderPort = (sender["port"] as? Number)?.toInt() ?: LocalDropDiscovery.HTTP_PORT

        val filesJson = JSONArray()
        for (f in files) {
            val fileId = (f["fileId"] as? String) ?: (f["id"] as? String).orEmpty()
            val item = JSONObject()
                .put("fileId", fileId)
                .put("name", f["name"])
                .put("size", (f["size"] as? Number)?.toLong() ?: 0L)
            (f["mimeType"] as? String)?.let { item.put("mimeType", it) }
            (f["category"] as? String)?.let { item.put("category", it) }
            (f["folderId"] as? String)?.let { item.put("folderId", it) }
            (f["relativePath"] as? String)?.let { item.put("relativePath", it) }
            filesJson.put(item)
        }

        val payload = JSONObject()
            .put("id", senderId)
            .put("name", senderName)
            .put("type", "mobile")
            .put("port", senderPort)
            .put("files", filesJson)
        val bytes = payload.toString().toByteArray(Charsets.UTF_8)

        val url = URL("http://$ip:$safePort/request")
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
            val token = json.optString("token", "")
            if (code !in 200..299 || token.isEmpty()) {
                val reason = json.optString("error", "").ifEmpty {
                    json.optString("reason", if (code == 403) "Transfer declined" else "Transfer declined (HTTP $code)")
                }
                return mapOf(
                    "accepted" to false,
                    "sessionId" to "",
                    "token" to "",
                    "reason" to reason
                )
            }
            val sessionId = json.optString("sessionId", "").ifEmpty { token.take(24) }
            cancelledSessions[sessionId] = AtomicBoolean(false)
            cancelledSessions[token] = AtomicBoolean(false)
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
     * Streams a local Android content:// or file:// URI straight into
     * POST /upload?token=&fileId= with:
     * - Adaptive buffer (256 KB – 4 MB) and natural blocking TCP backpressure
     * - HTTP/1.1 Keep-Alive connection reuse
     * - Raw uncompressed binary (identity)
     * - Single-pass inline SHA-256 hashing while streaming
     * - Ref-counted Wi-Fi lock held during transfer
     * - Monotonic progress updates capped at 4 per second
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
        require(token.isNotEmpty() && LocalDropSecurity.isValidId(fileId)) {
            "Invalid token or file id"
        }
        val cancelFlag = cancelledSessions.getOrPut(sessionId) { AtomicBoolean(false) }
        val tokenCancel = cancelledSessions.getOrPut(token) { AtomicBoolean(false) }
        if (cancelFlag.get() || tokenCancel.get()) return false

        val safePort = port.coerceIn(1024, 65535)
        val chunkLength = maxOf(0L, totalBytes - startOffset)
        val bufferSize = LocalDropSecurity.chooseStreamBufferBytes(chunkLength)
        val uri = Uri.parse(uriString)
        val stream: InputStream = context.contentResolver.openInputStream(uri)
            ?: throw IllegalStateException("Could not open selected file")

        val encToken = URLEncoder.encode(token, "UTF-8")
        val encFileId = URLEncoder.encode(fileId, "UTF-8")
        val url = URL("http://$ip:$safePort/upload?token=$encToken&fileId=$encFileId")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            useCaches = false
            connectTimeout = 10_000
            readTimeout = 30_000
            // Fixed-length streaming avoids buffering the whole file in heap memory.
            setFixedLengthStreamingMode(chunkLength)
            setRequestProperty("Content-Type", "application/octet-stream")
            setRequestProperty("Content-Encoding", "identity")
            setRequestProperty("Accept-Encoding", "identity")
            setRequestProperty("Connection", "keep-alive")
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
                        if (cancelFlag.get() || tokenCancel.get()) {
                            conn.disconnect()
                            emitProgress(sessionId, fileId, fileName, "cancelled", sentBytes, totalBytes, 0.0, null, "Cancelled", null)
                            return false
                        }
                        val toRead = minOf(remaining, buffer.size.toLong()).toInt()
                        val n = input.read(buffer, 0, toRead)
                        if (n <= 0) break
                        digest?.update(buffer, 0, n)
                        out.write(buffer, 0, n)
                        remaining -= n
                        sentBytes += n

                        val nowNanos = System.nanoTime()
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
            if (cancelFlag.get() || tokenCancel.get()) {
                emitProgress(sessionId, fileId, fileName, "cancelled", sentBytes, totalBytes, 0.0, null, "Cancelled", null)
            } else {
                emitProgress(sessionId, fileId, fileName, "failed", sentBytes, totalBytes, 0.0, null, e.message ?: "Network error", null)
            }
            false
        } finally {
            wifiLock.release()
        }
    }

    fun cancelSession(ip: String, port: Int, sessionId: String, token: String) {
        cancelledSessions[sessionId]?.set(true)
        if (token.isNotEmpty()) cancelledSessions[token]?.set(true)
        if (!LocalDropSecurity.isValidLanIpv4(ip) || token.isEmpty()) {
            cancelledSessions.remove(sessionId)
            return
        }
        val safePort = port.coerceIn(1024, 65535)
        val encToken = URLEncoder.encode(token, "UTF-8")
        val url = URL("http://$ip:$safePort/cancel?token=$encToken")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 5_000
            readTimeout = 5_000
            setRequestProperty("Connection", "keep-alive")
            setRequestProperty("Accept-Encoding", "identity")
        }
        try {
            val code = conn.responseCode
            readAndCloseBody(conn, code)
        } catch (_: Exception) {
            conn.disconnect()
        } finally {
            cancelledSessions.remove(sessionId)
            cancelledSessions.remove(token)
        }
    }

    fun getBestLocalIpForPeer(peerIp: String): String {
        val ips = getLocalWifiIps()
        if (ips.isEmpty()) return "0.0.0.0"
        val peerPrefix = peerIp.substringBeforeLast('.', "")
        if (peerPrefix.isNotEmpty()) {
            val sameSubnet = ips.firstOrNull { it.substringBeforeLast('.', "") == peerPrefix }
            if (sameSubnet != null) return sameSubnet
        }
        return ips.first()
    }

    fun sendStreamRequest(
        ip: String,
        port: Int,
        senderId: String,
        senderName: String,
        streamId: String,
        fileName: String,
        size: Long,
        mime: String,
        url: String
    ): Map<String, Any?> {
        require(LocalDropSecurity.isValidLanIpv4(ip)) { "Invalid peer IP" }
        val safePort = port.coerceIn(1024, 65535)
        val payload = JSONObject()
            .put("id", senderId)
            .put("name", senderName)
            .put("streamId", streamId)
            .put("fileName", fileName)
            .put("size", size)
            .put("mime", mime)
            .put("url", url)
        val bytes = payload.toString().toByteArray(Charsets.UTF_8)

        val endpoint = URL("http://$ip:$safePort/stream-request")
        val conn = (endpoint.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 8_000
            readTimeout = 35_000 // receiver expires stream requests after 30s
            useCaches = false
            setFixedLengthStreamingMode(bytes.size)
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Connection", "close")
            setRequestProperty("Accept-Encoding", "identity")
        }

        return try {
            conn.outputStream.use { it.write(bytes) }
            val code = conn.responseCode
            val text = readAndCloseBody(conn, code)
            val json = runCatching { JSONObject(text) }.getOrElse { JSONObject() }
            if (code in 200..299) {
                mapOf(
                    "accepted" to true,
                    "status" to code,
                    "reason" to null
                )
            } else {
                val reason = json.optString("error", "").ifEmpty {
                    when (code) {
                        403 -> "Stream declined or expired"
                        else -> "Stream request failed (HTTP $code)"
                    }
                }
                mapOf(
                    "accepted" to false,
                    "status" to code,
                    "reason" to reason
                )
            }
        } catch (e: Exception) {
            conn.disconnect()
            throw e
        }
    }

    fun sendStreamStop(ip: String, port: Int, streamId: String) {
        if (!LocalDropSecurity.isValidLanIpv4(ip) || !LocalDropSecurity.isValidId(streamId)) {
            return
        }
        val safePort = port.coerceIn(1024, 65535)
        val bytes = JSONObject()
            .put("streamId", streamId)
            .toString()
            .toByteArray(Charsets.UTF_8)
        val endpoint = URL("http://$ip:$safePort/stream-stop")
        val conn = (endpoint.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 3_000
            readTimeout = 3_000
            useCaches = false
            setFixedLengthStreamingMode(bytes.size)
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Connection", "close")
            setRequestProperty("Accept-Encoding", "identity")
        }
        try {
            conn.outputStream.use { it.write(bytes) }
            val code = conn.responseCode
            readAndCloseBody(conn, code)
        } catch (_: Exception) {
            conn.disconnect()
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
