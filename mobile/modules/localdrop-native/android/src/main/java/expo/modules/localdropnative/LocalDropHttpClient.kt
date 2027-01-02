package expo.modules.localdropnative

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * HTTP client implementing exact localdrop v1 transfer & QR fallback endpoints:
 * - GET  /info                           -> parses discovery JSON
 * - POST /hello                          -> sends own discovery JSON so both sides list each other
 * - POST /request                        -> {id, name, files:[{fileId, name, size}]} -> {token} or 403
 * - GET  /upload-status?token=&fileId=   -> queries {received, completed, size} before resume
 * - POST /upload?token=&fileId=&offset=  -> raw streamed file body from offset
 * - POST /cancel?token=                  -> cancels remote session
 */
class LocalDropHttpClient(
    private val context: Context,
    private val wifiLock: LocalDropWifiLock,
    private val trustStore: LocalDropTrustStore,
    private val onProgress: (Map<String, Any?>) -> Unit,
    private val onUploadActivityChanged: () -> Unit = {}
) {
    private val cancelledSessions = ConcurrentHashMap<String, AtomicBoolean>()
    private val cancelledFiles = ConcurrentHashMap<String, AtomicBoolean>()
    private val activeUploadCount = AtomicInteger(0)
    private val lastGlobalProgressEmitNanos = AtomicLong(0L)

    private fun fileCancelKey(scopeId: String, fileId: String): String = "$scopeId::$fileId"

    private fun isFileOrSessionCancelled(sessionId: String, token: String, fileId: String): Boolean {
        if (cancelledSessions[sessionId]?.get() == true) return true
        if (token.isNotEmpty() && cancelledSessions[token]?.get() == true) return true
        if (cancelledFiles[fileCancelKey(sessionId, fileId)]?.get() == true) return true
        if (token.isNotEmpty() && cancelledFiles[fileCancelKey(token, fileId)]?.get() == true) return true
        return false
    }

    fun hasActiveUploads(): Boolean = activeUploadCount.get() > 0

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
                val isExcluded = ifaceName.startsWith("rmnet") ||
                    ifaceName.startsWith("ccmni") ||
                    ifaceName.startsWith("pdp") ||
                    ifaceName.startsWith("clat") ||
                    ifaceName.startsWith("v4-rmnet") ||
                    ifaceName.startsWith("tun") ||
                    ifaceName.startsWith("ppp") ||
                    ifaceName.startsWith("dummy")
                if (isExcluded) continue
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
                        } else {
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

    /**
     * Routes HTTP traffic over the matching Wi-Fi/Ethernet Network when Android keeps cellular
     * as default (common when connecting to a phone hotspot without internet).
     */
    private fun openLanConnection(targetIp: String, url: URL): HttpURLConnection {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            val targetAddr = runCatching { InetAddress.getByName(targetIp) as? Inet4Address }.getOrNull()
            if (cm != null && targetAddr != null) {
                @Suppress("DEPRECATION")
                for (network in cm.allNetworks) {
                    val caps = cm.getNetworkCapabilities(network) ?: continue
                    if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
                        !caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
                    ) {
                        continue
                    }
                    val lp = cm.getLinkProperties(network) ?: continue
                    if (linkPropertiesMatchesSubnet(lp, targetAddr)) {
                        val bound = runCatching { network.openConnection(url) as? HttpURLConnection }.getOrNull()
                        if (bound != null) return bound
                    }
                }
            }
        }
        return url.openConnection() as HttpURLConnection
    }

    private fun linkPropertiesMatchesSubnet(lp: LinkProperties, target: Inet4Address): Boolean {
        val targetBytes = target.address
        val targetInt = ipv4BytesToInt(targetBytes)
        for (la in lp.linkAddresses) {
            val local = la.address as? Inet4Address ?: continue
            val prefix = la.prefixLength
            if (prefix !in 1..30) continue
            val mask = -1 shl (32 - prefix)
            val localInt = ipv4BytesToInt(local.address)
            if ((localInt and mask) == (targetInt and mask)) {
                return true
            }
        }
        return false
    }

    private fun ipv4BytesToInt(bytes: ByteArray): Int =
        ((bytes[0].toInt() and 0xFF) shl 24) or
            ((bytes[1].toInt() and 0xFF) shl 16) or
            ((bytes[2].toInt() and 0xFF) shl 8) or
            (bytes[3].toInt() and 0xFF)

    fun fetchPeerInfo(ip: String, port: Int): Map<String, Any?> {
        require(LocalDropSecurity.isValidLanIpv4(ip)) { "Enter a valid local IPv4 address" }
        val safePort = port.coerceIn(1024, 65535)
        val url = URL("http://$ip:$safePort/info")
        val conn = openLanConnection(ip, url).apply {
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
        val conn = openLanConnection(ip, url).apply {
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
        files: List<Map<String, Any?>>,
        targetPeerId: String = "",
        targetPeerName: String = "",
        targetPeerType: String = "phone",
        folders: List<Map<String, Any?>> = emptyList()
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
            (f["kind"] as? String)?.let { item.put("kind", it) }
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
        val savedTrustToken = if (targetPeerId.isNotEmpty()) {
            trustStore.getOutgoingTrustToken(targetPeerId)
        } else {
            null
        }
        val conn = openLanConnection(ip, url).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 10_000
            readTimeout = 65_000 // allows recipient user time to tap Accept/Decline
            setFixedLengthStreamingMode(bytes.size)
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Connection", "keep-alive")
            setRequestProperty("Accept-Encoding", "identity")
            if (!savedTrustToken.isNullOrEmpty()) {
                setRequestProperty("X-LocalDrop-Trust-Token", savedTrustToken)
            }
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
            val receivedTrustToken = json.optString("trustToken", "").trim()
            if (targetPeerId.isNotEmpty() && receivedTrustToken.length >= 32) {
                trustStore.saveOutgoingTrustToken(targetPeerId, receivedTrustToken)
            }
            val sessionId = json.optString("sessionId", "").ifEmpty { token.take(24) }
            cancelledSessions[sessionId] = AtomicBoolean(false)
            cancelledSessions[token] = AtomicBoolean(false)

            val nativeFiles = files.mapNotNull { f ->
                val fid = (f["fileId"] as? String) ?: (f["id"] as? String) ?: return@mapNotNull null
                val fname = (f["name"] as? String) ?: return@mapNotNull null
                NativeFileSnapshot(
                    id = fid,
                    name = fname,
                    size = maxOf(0L, (f["size"] as? Number)?.toLong() ?: 0L),
                    mimeType = (f["mimeType"] as? String) ?: "application/octet-stream",
                    category = (f["category"] as? String) ?: "other",
                    kind = f["kind"] as? String,
                    folderId = f["folderId"] as? String,
                    relativePath = f["relativePath"] as? String
                )
            }
            val nativeFolders = folders.mapNotNull { fld ->
                val fid = (fld["id"] as? String) ?: return@mapNotNull null
                val fname = (fld["name"] as? String) ?: return@mapNotNull null
                NativeFolderSnapshot(
                    id = fid,
                    name = fname,
                    fileCount = (fld["fileCount"] as? Number)?.toInt() ?: 0,
                    totalSize = maxOf(0L, (fld["totalSize"] as? Number)?.toLong() ?: 0L)
                )
            }
            LocalDropTransferRegistry.registerSession(
                sessionId = sessionId,
                token = token,
                direction = "sent",
                peerId = targetPeerId.ifEmpty { "peer-$ip" },
                peerName = targetPeerName.ifEmpty { "Device ${ip.substringAfterLast('.')}" },
                peerType = targetPeerType.ifEmpty { "phone" },
                peerIp = ip,
                peerPort = safePort,
                files = nativeFiles,
                folders = nativeFolders,
                initialStatus = "sending"
            )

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

    fun getUploadStatus(
        ip: String,
        port: Int,
        token: String,
        fileId: String
    ): Map<String, Any?> {
        if (!LocalDropSecurity.isValidLanIpv4(ip) || token.isEmpty() || !LocalDropSecurity.isValidId(fileId)) {
            return mapOf(
                "reachable" to false,
                "expired" to false,
                "received" to 0.0,
                "completed" to false,
                "size" to 0.0,
                "reason" to "Invalid transfer parameters"
            )
        }
        val safePort = port.coerceIn(1024, 65535)
        val encToken = URLEncoder.encode(token, "UTF-8")
        val encFileId = URLEncoder.encode(fileId, "UTF-8")
        val url = URL("http://$ip:$safePort/upload-status?token=$encToken&fileId=$encFileId")
        val conn = openLanConnection(ip, url).apply {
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
            val json = runCatching { JSONObject(text) }.getOrElse { JSONObject() }
            when {
                code in 200..299 -> {
                    val received = maxOf(0L, json.optLong("received", 0L))
                    val completed = json.optBoolean("completed", false)
                    val size = maxOf(0L, json.optLong("size", 0L))
                    mapOf(
                        "reachable" to true,
                        "expired" to false,
                        "received" to received.toDouble(),
                        "completed" to completed,
                        "size" to size.toDouble(),
                        "reason" to null
                    )
                }
                code == 410 -> {
                    val reason = json.optString("error", "").ifEmpty { "File transfer cancelled" }
                    mapOf(
                        "reachable" to true,
                        "expired" to true,
                        "cancelled" to true,
                        "received" to 0.0,
                        "completed" to false,
                        "size" to 0.0,
                        "reason" to reason
                    )
                }
                code == 401 || code == 403 || code == 404 -> {
                    val reason = json.optString("error", "").ifEmpty { "Transfer expired or cancelled" }
                    mapOf(
                        "reachable" to true,
                        "expired" to true,
                        "cancelled" to false,
                        "received" to 0.0,
                        "completed" to false,
                        "size" to 0.0,
                        "reason" to reason
                    )
                }
                else -> {
                    mapOf(
                        "reachable" to false,
                        "expired" to false,
                        "cancelled" to false,
                        "received" to 0.0,
                        "completed" to false,
                        "size" to 0.0,
                        "reason" to "Peer returned HTTP $code"
                    )
                }
            }
        } catch (e: Exception) {
            conn.disconnect()
            mapOf(
                "reachable" to false,
                "expired" to false,
                "received" to 0.0,
                "completed" to false,
                "size" to 0.0,
                "reason" to (e.message ?: "Waiting for connection")
            )
        }
    }

    /**
     * Streams a local Android content:// or file:// URI straight into
     * POST /upload?token=&fileId=&offset= with:
     * - Adaptive buffer (256 KB – 4 MB) and natural blocking TCP backpressure
     * - Fast seek / FileChannel positioning for offset > 0 resumes
     * - Raw uncompressed binary (identity)
     * - Ref-counted Wi-Fi lock held during transfer
     * - Returns "paused" instead of "failed" on dropped connections so caller can auto-resume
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
        startOffset: Long = 0L,
        textContent: String? = null
    ): Map<String, Any?> {
        require(LocalDropSecurity.isValidLanIpv4(ip)) { "Invalid peer IP" }
        require(token.isNotEmpty() && LocalDropSecurity.isValidId(fileId)) {
            "Invalid token or file id"
        }
        val textBytes = textContent?.toByteArray(Charsets.UTF_8)
        if (textBytes != null && textBytes.size.toLong() > LocalDropHttpServer.MAX_TEXT_BYTES) {
            throw IllegalArgumentException("Text message exceeds 64 KB limit")
        }
        val resolvedTotalBytes = if (textBytes != null) textBytes.size.toLong() else totalBytes
        cancelledSessions.getOrPut(sessionId) { AtomicBoolean(false) }
        cancelledSessions.getOrPut(token) { AtomicBoolean(false) }
        val fileSessionCancel = cancelledFiles.getOrPut(fileCancelKey(sessionId, fileId)) { AtomicBoolean(false) }
        val fileTokenCancel = cancelledFiles.getOrPut(fileCancelKey(token, fileId)) { AtomicBoolean(false) }
        if (isFileOrSessionCancelled(sessionId, token, fileId) || fileSessionCancel.get() || fileTokenCancel.get()) {
            return mapOf(
                "status" to "cancelled",
                "bytesTransferred" to startOffset.toDouble(),
                "reason" to "Cancelled"
            )
        }

        val safeOffset = startOffset.coerceIn(0L, maxOf(0L, resolvedTotalBytes))
        val safePort = port.coerceIn(1024, 65535)
        val chunkLength = maxOf(0L, resolvedTotalBytes - safeOffset)
        val bufferSize = LocalDropSecurity.chooseStreamBufferBytes(chunkLength)
        val uri = if (textBytes == null) Uri.parse(uriString) else null

        val encToken = URLEncoder.encode(token, "UTF-8")
        val encFileId = URLEncoder.encode(fileId, "UTF-8")
        val url = URL("http://$ip:$safePort/upload?token=$encToken&fileId=$encFileId&offset=$safeOffset")
        val conn = openLanConnection(ip, url).apply {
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
        val digest = if (safeOffset == 0L) MessageDigest.getInstance("SHA-256") else null
        var sentBytes = safeOffset
        var lastEmitNanos = 0L
        val startedAtNanos = System.nanoTime()

        activeUploadCount.incrementAndGet()
        onUploadActivityChanged()
        wifiLock.acquire()

        return try {
            val streamBody: (InputStream) -> String = { input ->
                BufferedOutputStream(conn.outputStream, bufferSize).use { out ->
                    var remaining = chunkLength
                    while (remaining > 0L) {
                        if (isFileOrSessionCancelled(sessionId, token, fileId)) {
                            conn.disconnect()
                            emitProgress(sessionId, fileId, fileName, "cancelled", sentBytes, resolvedTotalBytes, 0.0, null, "Cancelled", null)
                            return@use "cancelled"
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
                            val prevGlobal = lastGlobalProgressEmitNanos.get()
                            if (nowNanos - prevGlobal >= LocalDropSecurity.PROGRESS_INTERVAL_NANOS &&
                                lastGlobalProgressEmitNanos.compareAndSet(prevGlobal, nowNanos)
                            ) {
                                lastEmitNanos = nowNanos
                                val elapsedSec = maxOf(0.05, (nowNanos - startedAtNanos) / 1_000_000_000.0)
                                val speed = (sentBytes - safeOffset) / elapsedSec
                                val eta = if (speed > 0 && resolvedTotalBytes > sentBytes) (resolvedTotalBytes - sentBytes) / speed else null
                                emitProgress(sessionId, fileId, fileName, "sending", sentBytes, resolvedTotalBytes, speed, eta, null, null)
                            }
                        }
                    }
                    out.flush()
                    "sent"
                }
            }
            val streamResult = if (textBytes != null) {
                ByteArrayInputStream(textBytes).use { bais ->
                    if (safeOffset > 0L) {
                        skipFully(bais, safeOffset)
                    }
                    streamBody(bais)
                }
            } else {
                openSeekableStream(uri!!, safeOffset, streamBody)
            }

            if (streamResult == "cancelled") {
                return mapOf(
                    "status" to "cancelled",
                    "bytesTransferred" to sentBytes.toDouble(),
                    "reason" to "Cancelled"
                )
            }

            val code = conn.responseCode
            val respText = readAndCloseBody(conn, code)
            val respJson = runCatching { JSONObject(respText) }.getOrElse { JSONObject() }
            val sha256Hex = digest?.digest()?.let { LocalDropSecurity.bytesToHex(it) }
                ?: respJson.optString("sha256", "").ifEmpty { null }

            when {
                code in 200..299 -> {
                    emitProgress(sessionId, fileId, fileName, "completed", resolvedTotalBytes, resolvedTotalBytes, 0.0, 0.0, null, sha256Hex)
                    mapOf(
                        "status" to "completed",
                        "bytesTransferred" to resolvedTotalBytes.toDouble(),
                        "reason" to null
                    )
                }
                code == 410 || code == 499 || respJson.optBoolean("cancelled", false) -> {
                    emitProgress(sessionId, fileId, fileName, "cancelled", sentBytes, resolvedTotalBytes, 0.0, null, "Cancelled", null)
                    mapOf(
                        "status" to "cancelled",
                        "bytesTransferred" to sentBytes.toDouble(),
                        "reason" to "Cancelled"
                    )
                }
                code == 401 || code == 403 || code == 404 || code == 411 -> {
                    val msg = respJson.optString("error", "").ifEmpty { "Transfer expired or rejected (HTTP $code)" }
                    emitProgress(sessionId, fileId, fileName, "failed", sentBytes, resolvedTotalBytes, 0.0, null, msg, null)
                    mapOf(
                        "status" to "failed",
                        "bytesTransferred" to sentBytes.toDouble(),
                        "reason" to msg
                    )
                }
                else -> {
                    val confirmedReceived = respJson.optLong("received", sentBytes)
                    val safeTransferred = minOf(resolvedTotalBytes, maxOf(0L, confirmedReceived))
                    emitProgress(sessionId, fileId, fileName, "paused", safeTransferred, resolvedTotalBytes, 0.0, null, "Waiting for connection", null)
                    mapOf(
                        "status" to "paused",
                        "bytesTransferred" to safeTransferred.toDouble(),
                        "reason" to "Waiting for connection"
                    )
                }
            }
        } catch (_: Exception) {
            conn.disconnect()
            if (isFileOrSessionCancelled(sessionId, token, fileId)) {
                emitProgress(sessionId, fileId, fileName, "cancelled", sentBytes, resolvedTotalBytes, 0.0, null, "Cancelled", null)
                mapOf(
                    "status" to "cancelled",
                    "bytesTransferred" to sentBytes.toDouble(),
                    "reason" to "Cancelled"
                )
            } else {
                emitProgress(sessionId, fileId, fileName, "paused", sentBytes, resolvedTotalBytes, 0.0, null, "Waiting for connection", null)
                mapOf(
                    "status" to "paused",
                    "bytesTransferred" to sentBytes.toDouble(),
                    "reason" to "Waiting for connection"
                )
            }
        } finally {
            wifiLock.release()
            activeUploadCount.decrementAndGet()
            onUploadActivityChanged()
        }
    }

    private fun <T> openSeekableStream(uri: Uri, offset: Long, block: (InputStream) -> T): T {
        if (uri.scheme == "file") {
            val file = File(uri.path.orEmpty())
            FileInputStream(file).use { fis ->
                if (offset > 0L) {
                    fis.channel.position(offset)
                }
                return block(fis)
            }
        }
        val pfd = runCatching { context.contentResolver.openFileDescriptor(uri, "r") }.getOrNull()
        if (pfd != null) {
            return pfd.use { descriptor ->
                FileInputStream(descriptor.fileDescriptor).use { fis ->
                    if (offset > 0L) {
                        val positioned = runCatching {
                            fis.channel.position(offset)
                            true
                        }.getOrDefault(false)
                        if (!positioned) {
                            skipFully(fis, offset)
                        }
                    }
                    block(fis)
                }
            }
        }
        val raw = context.contentResolver.openInputStream(uri)
            ?: throw IllegalStateException("Could not open selected file")
        return raw.use { input ->
            if (offset > 0L) {
                skipFully(input, offset)
            }
            block(input)
        }
    }

    private fun skipFully(input: InputStream, bytesToSkip: Long) {
        var remaining = bytesToSkip
        val discard = ByteArray(64 * 1024)
        while (remaining > 0L) {
            val skipped = input.skip(remaining)
            if (skipped > 0L) {
                remaining -= skipped
            } else {
                val read = input.read(discard, 0, minOf(remaining, discard.size.toLong()).toInt())
                if (read <= 0) break
                remaining -= read
            }
        }
    }

    fun cancelSession(
        ip: String,
        port: Int,
        sessionId: String,
        token: String,
        fileId: String? = null
    ) {
        val cleanFileId = fileId?.trim().orEmpty()
        if (cleanFileId.isNotEmpty()) {
            cancelledFiles.getOrPut(fileCancelKey(sessionId, cleanFileId)) { AtomicBoolean(false) }.set(true)
            if (token.isNotEmpty()) {
                cancelledFiles.getOrPut(fileCancelKey(token, cleanFileId)) { AtomicBoolean(false) }.set(true)
            }
            LocalDropTransferRegistry.markFileCancelled(sessionId, cleanFileId)
        } else {
            cancelledSessions.getOrPut(sessionId) { AtomicBoolean(false) }.set(true)
            if (token.isNotEmpty()) {
                cancelledSessions.getOrPut(token) { AtomicBoolean(false) }.set(true)
            }
            LocalDropTransferRegistry.markSessionCancelled(sessionId)
        }

        if (!LocalDropSecurity.isValidLanIpv4(ip) || token.isEmpty()) {
            if (cleanFileId.isEmpty()) cancelledSessions.remove(sessionId)
            return
        }
        val safePort = port.coerceIn(1024, 65535)
        val encToken = URLEncoder.encode(token, "UTF-8")
        val query = if (cleanFileId.isNotEmpty()) {
            val encFileId = URLEncoder.encode(cleanFileId, "UTF-8")
            "token=$encToken&fileId=$encFileId"
        } else {
            "token=$encToken"
        }
        val url = URL("http://$ip:$safePort/cancel?$query")
        val conn = openLanConnection(ip, url).apply {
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
            if (cleanFileId.isEmpty()) {
                cancelledSessions.remove(sessionId)
                cancelledSessions.remove(token)
            }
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
        val conn = openLanConnection(ip, endpoint).apply {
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
        val conn = openLanConnection(ip, endpoint).apply {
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
        LocalDropTransferRegistry.updateFileProgress(
            sessionId = sessionId,
            fileId = fileId,
            fileName = fileName,
            totalBytes = total,
            direction = "sent",
            status = status,
            transferredBytes = transferred,
            speedBytesPerSec = speedBps,
            etaSeconds = etaSeconds,
            errorMessage = errorMessage,
            sha256 = sha256
        )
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
