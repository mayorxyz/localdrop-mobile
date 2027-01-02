package expo.modules.localdropnative

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

data class IncomingFileMeta(
    val id: String,
    val name: String,
    val size: Long,
    val mimeType: String,
    val category: String,
    val folderId: String? = null,
    val relativePath: String? = null,
    val kind: String? = null
)

data class IncomingSession(
    val sessionId: String,
    val token: String,
    val senderId: String,
    val senderIp: String,
    val senderName: String,
    val files: Map<String, IncomingFileMeta>,
    val partFiles: ConcurrentHashMap<String, File> = ConcurrentHashMap(),
    val completedFiles: ConcurrentHashMap<String, Boolean> = ConcurrentHashMap(),
    val cancelledFiles: ConcurrentHashMap<String, Boolean> = ConcurrentHashMap(),
    val fileLocks: ConcurrentHashMap<String, Any> = ConcurrentHashMap(),
    val activeUploads: AtomicInteger = AtomicInteger(0),
    val cancelled: AtomicBoolean = AtomicBoolean(false),
    val expired: AtomicBoolean = AtomicBoolean(false),
    @Volatile var disconnectedAtMs: Long? = null,
    @Volatile var lastActivityMs: Long = System.currentTimeMillis()
) {
    fun isFileCancelled(fileId: String): Boolean = cancelled.get() || cancelledFiles[fileId] == true

    fun hasPendingIncompleteFiles(): Boolean {
        if (cancelled.get() || expired.get()) return false
        return files.keys.any { fid -> completedFiles[fid] != true && cancelledFiles[fid] != true }
    }
}

data class PendingApproval(
    val requestId: String,
    val sessionId: String,
    val deferred: CompletableDeferred<Triple<Boolean, String?, Boolean>>
)

data class ActiveStreamSession(
    val streamId: String,
    val key: String,
    val uriString: String,
    val fileName: String,
    val size: Long,
    val mime: String,
    val peerIp: String,
    val peerPort: Int,
    val peerName: String,
    val stopped: AtomicBoolean = AtomicBoolean(false),
    val createdAtMs: Long = System.currentTimeMillis()
)

data class PendingStreamApproval(
    val requestId: String,
    val streamId: String,
    val deferred: CompletableDeferred<Pair<Boolean, String?>>
)

/**
 * HTTP server on port 45455 implementing the exact localdrop v1 endpoints:
 * - GET  /info                       -> discovery JSON
 * - POST /hello                      -> registers caller peer and returns own discovery JSON
 * - POST /request                    -> Accept returns 200 {token}; decline returns 403
 * - GET  /upload-status?token=&fileId= -> returns {received, completed, size}
 * - POST /upload?token=&fileId=&offset= -> raw streamed upload appending to .part
 * - POST /cancel?token=              -> cancels active session and removes temp files
 * - GET/HEAD /stream/<id>/<name>?key -> Range-enabled (206) single-file media streaming
 * - POST /stream-request             -> Accept returns 200; decline/30s expiry returns 403
 * - POST /stream-stop                -> disables active stream or cancels pending prompt
 */
class LocalDropHttpServer(
    private val context: Context,
    private val port: Int,
    private val deviceId: String,
    @Volatile private var deviceName: String,
    private val wifiLock: LocalDropWifiLock,
    private val storage: LocalDropStorage,
    private val trustStore: LocalDropTrustStore,
    private val onSaveLocationFallback: (LocalDropSaveLocation) -> Unit,
    private val onHelloPeer: (id: String, name: String, wireType: String, ip: String, port: Int) -> Unit,
    private val onIncomingRequest: (Map<String, Any?>) -> Unit,
    private val onProgress: (Map<String, Any?>) -> Unit,
    private val onIncomingStreamRequest: (Map<String, Any?>) -> Unit,
    private val onStreamStopped: (streamId: String, reason: String) -> Unit,
    private val onTransferActivityChanged: () -> Unit = {}
) {
    private val running = AtomicBoolean(false)
    private var serverSocket: ServerSocket? = null
    // Allow concurrent file streams, media Range seeks, control requests, and accept loop.
    private val executor = Executors.newFixedThreadPool(32)
    private var sweeper: ScheduledExecutorService? = null
    private val sessions = ConcurrentHashMap<String, IncomingSession>()
    private val pendingApprovals = ConcurrentHashMap<String, PendingApproval>()
    private val outgoingStreams = ConcurrentHashMap<String, ActiveStreamSession>()
    private val pendingStreamApprovals = ConcurrentHashMap<String, PendingStreamApproval>()
    private val lastGlobalProgressEmitNanos = AtomicLong(0L)

    fun updateDeviceName(name: String) {
        val cleaned = name.trim().take(32)
        if (cleaned.isNotEmpty()) {
            deviceName = cleaned
        }
    }

    fun isRunning(): Boolean = running.get()

    /**
     * Returns (activeSessionsWithInFlightReads, pausedOrWaitingIncompleteSessions).
     */
    fun getIncomingTransferSummary(): Pair<Int, Int> {
        var active = 0
        var waiting = 0
        for (session in sessions.values) {
            if (session.cancelled.get() || session.expired.get()) continue
            if (session.activeUploads.get() > 0) {
                active++
            } else if (session.hasPendingIncompleteFiles()) {
                waiting++
            }
        }
        return active to waiting
    }

    fun hasActiveOutgoingStreams(): Boolean = outgoingStreams.values.any { !it.stopped.get() }

    fun getActiveOutgoingStreams(): List<ActiveStreamSession> =
        outgoingStreams.values.filter { !it.stopped.get() }

    fun resolveActualFileSize(uriString: String, fallbackSize: Long): Long {
        return try {
            val uri = Uri.parse(uriString)
            if (uri.scheme == "file") {
                val f = File(uri.path.orEmpty())
                if (f.exists() && f.isFile) return f.length()
            }
            context.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { c ->
                val idx = c.getColumnIndex(OpenableColumns.SIZE)
                if (idx >= 0 && c.moveToFirst() && !c.isNull(idx)) {
                    val queried = c.getLong(idx)
                    if (queried >= 0L) return queried
                }
            }
            context.contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
                if (afd.length >= 0L) return afd.length
            }
            fallbackSize
        } catch (_: Exception) {
            fallbackSize
        }
    }

    fun registerOutgoingStream(
        streamId: String,
        key: String,
        uriString: String,
        fileName: String,
        size: Long,
        mime: String,
        peerIp: String,
        peerPort: Int,
        peerName: String
    ): ActiveStreamSession {
        val safeName = LocalDropSecurity.sanitizeFileName(fileName)
        val safeMime = LocalDropSecurity.inferMediaMime(safeName, mime)
        require(LocalDropSecurity.isValidId(streamId)) { "Invalid stream ID" }
        require(key.length >= 32) { "Invalid stream key" }
        require(LocalDropSecurity.isMediaMime(safeMime)) { "Only video or audio files can be streamed" }

        val resolvedSize = resolveActualFileSize(uriString, size)
        val session = ActiveStreamSession(
            streamId = streamId,
            key = key,
            uriString = uriString,
            fileName = safeName,
            size = maxOf(0L, resolvedSize),
            mime = safeMime,
            peerIp = peerIp,
            peerPort = peerPort,
            peerName = peerName
        )
        outgoingStreams[streamId] = session
        return session
    }

    fun stopOutgoingStream(streamId: String): ActiveStreamSession? {
        val removed = outgoingStreams.remove(streamId) ?: return null
        removed.stopped.set(true)
        return removed
    }

    fun stopAllOutgoingStreams(): List<ActiveStreamSession> {
        val all = outgoingStreams.values.toList()
        outgoingStreams.clear()
        all.forEach { it.stopped.set(true) }
        return all
    }

    fun resolveStreamApproval(requestId: String, accepted: Boolean, reason: String?): Boolean {
        val pending = pendingStreamApprovals.remove(requestId) ?: return false
        pending.deferred.complete(accepted to reason)
        return true
    }

    fun start(): Boolean {
        if (running.getAndSet(true)) return true
        return try {
            val socket = ServerSocket(port, 64, InetAddress.getByName("0.0.0.0"))
            socket.reuseAddress = true
            socket.receiveBufferSize = LocalDropSecurity.DEFAULT_SOCKET_BUFFER_BYTES
            serverSocket = socket
            executor.execute { acceptLoop(socket) }
            sweeper = Executors.newSingleThreadScheduledExecutor().also { exec ->
                exec.scheduleWithFixedDelay({ sweepExpiredSessions() }, 15L, 15L, TimeUnit.SECONDS)
            }
            true
        } catch (_: Exception) {
            running.set(false)
            false
        }
    }

    fun stop() {
        running.set(false)
        sweeper?.shutdownNow()
        sweeper = null
        pendingApprovals.values.forEach { it.deferred.complete(Triple(false, "Server stopped", false)) }
        pendingApprovals.clear()
        pendingStreamApprovals.values.forEach { it.deferred.complete(false to "Server stopped") }
        pendingStreamApprovals.clear()
        outgoingStreams.values.forEach { it.stopped.set(true) }
        outgoingStreams.clear()
        sessions.values.forEach {
            it.cancelled.set(true)
            cleanupSessionParts(it)
        }
        sessions.clear()
        onTransferActivityChanged()
        try {
            serverSocket?.close()
        } catch (_: Exception) {
            // ignore close error
        }
        serverSocket = null
        executor.shutdownNow()
    }

    fun resolveApproval(
        requestId: String,
        accepted: Boolean,
        reason: String?,
        alwaysAccept: Boolean = false
    ): String? {
        val pending = pendingApprovals.remove(requestId) ?: return null
        pending.deferred.complete(Triple(accepted, reason, accepted && alwaysAccept))
        return if (accepted) pending.sessionId else null
    }

    fun cancelLocalSession(sessionId: String) {
        val session = sessions[sessionId] ?: return
        session.cancelled.set(true)
        cleanupSessionParts(session)
        sessions.remove(sessionId)
        LocalDropTransferRegistry.markSessionCancelled(sessionId)
        onTransferActivityChanged()
    }

    fun cancelLocalFile(sessionId: String, fileId: String) {
        if (fileId.isBlank()) {
            cancelLocalSession(sessionId)
            return
        }
        val session = sessions[sessionId] ?: return
        session.cancelledFiles[fileId] = true
        cleanupSinglePart(session, fileId)
        LocalDropTransferRegistry.markFileCancelled(sessionId, fileId)
        if (!session.hasPendingIncompleteFiles() && session.activeUploads.get() == 0) {
            sessions.remove(sessionId)
        }
        onTransferActivityChanged()
    }

    private fun sweepExpiredSessions() {
        val now = System.currentTimeMillis()
        var changed = false
        for (session in sessions.values.toList()) {
            if (session.cancelled.get() || session.expired.get()) continue
            if (session.activeUploads.get() > 0) continue

            val refTime = session.disconnectedAtMs ?: session.lastActivityMs
            if (now - refTime < TRANSFER_TOKEN_EXPIRY_MS) continue

            if (!session.hasPendingIncompleteFiles()) {
                // All files already completed; quietly drop token metadata without failing.
                sessions.remove(session.sessionId)
                changed = true
                continue
            }

            if (session.expired.compareAndSet(false, true)) {
                sessions.remove(session.sessionId)
                for (meta in session.files.values) {
                    if (session.completedFiles[meta.id] == true || session.isFileCancelled(meta.id)) continue
                    val partLen = session.partFiles[meta.id]?.let { f ->
                        if (f.exists()) minOf(f.length(), meta.size) else 0L
                    } ?: 0L
                    emitProgress(
                        sessionId = session.sessionId,
                        meta = meta,
                        status = "failed",
                        transferred = partLen,
                        speedBps = 0.0,
                        etaSeconds = null,
                        errorMessage = "Transfer expired after 10 minutes without connection",
                        savedPath = null,
                        sha256 = null
                    )
                }
                LocalDropTransferRegistry.markSessionFailed(
                    session.sessionId,
                    "Transfer expired after 10 minutes without connection"
                )
                cleanupSessionParts(session)
                changed = true
            }
        }
        if (changed) {
            onTransferActivityChanged()
        }
    }

    private fun discoveryJson(): JSONObject = JSONObject()
        .put("app", LocalDropDiscovery.APP_ID)
        .put("v", LocalDropDiscovery.PROTOCOL_VERSION)
        .put("id", deviceId)
        .put("name", deviceName)
        .put("type", "mobile")
        .put("port", port)

    private fun acceptLoop(socket: ServerSocket) {
        while (running.get() && !socket.isClosed) {
            try {
                val client = socket.accept()
                client.soTimeout = KEEP_ALIVE_TIMEOUT_MS
                client.tcpNoDelay = true
                client.receiveBufferSize = LocalDropSecurity.DEFAULT_SOCKET_BUFFER_BYTES
                client.sendBufferSize = LocalDropSecurity.DEFAULT_SOCKET_BUFFER_BYTES
                executor.execute { handleClient(client) }
            } catch (_: Exception) {
                if (!running.get()) break
            }
        }
    }

    private fun handleClient(socket: Socket) {
        socket.use { sock ->
            try {
                val input = BufferedInputStream(sock.getInputStream(), LocalDropSecurity.MIN_STREAM_BUFFER_BYTES)
                val output = BufferedOutputStream(sock.getOutputStream(), 32 * 1024)
                val senderIp = (sock.inetAddress?.hostAddress ?: "0.0.0.0").removePrefix("::ffff:")
                var served = 0

                // HTTP/1.1 Keep-Alive loop reuses TCP connections across requests and files.
                while (running.get() && !sock.isClosed && served < MAX_KEEP_ALIVE_REQUESTS) {
                    val requestLine = readLineLimited(input, 4096) ?: return
                    if (requestLine.isBlank()) continue
                    val parts = requestLine.trim().split(" ")
                    if (parts.size < 2) {
                        sendJson(output, 400, "Bad Request", JSONObject().put("error", "Malformed request line"), keepAlive = false)
                        return
                    }

                    val method = parts[0].uppercase()
                    val fullTarget = parts[1]
                    val rawPath = fullTarget.substringBefore('?')
                    val queryParams = parseQueryParams(fullTarget.substringAfter('?', ""))
                    val httpVersion = if (parts.size >= 3) parts[2].uppercase() else "HTTP/1.1"
                    val headers = readHeaders(input) ?: run {
                        sendJson(output, 400, "Bad Request", JSONObject().put("error", "Invalid headers"), keepAlive = false)
                        return
                    }

                    val connHeader = headers["connection"]?.lowercase().orEmpty()
                    val keepAlive = if (httpVersion == "HTTP/1.0") {
                        connHeader.contains("keep-alive")
                    } else {
                        !connHeader.contains("close")
                    }

                    val canContinue = when {
                        method == "GET" && rawPath == "/info" -> {
                            sendJson(output, 200, "OK", discoveryJson(), keepAlive = keepAlive)
                            true
                        }
                        method == "POST" && rawPath == "/hello" -> {
                            handleHello(senderIp, headers, input, output, keepAlive)
                        }
                        method == "POST" && rawPath == "/request" -> {
                            handleTransferRequest(senderIp, headers, input, output, keepAlive)
                        }
                        method == "GET" && rawPath == "/upload-status" -> {
                            val token = queryParams["token"].orEmpty().ifEmpty { LocalDropSecurity.extractToken(headers) }
                            val fileId = queryParams["fileId"].orEmpty()
                            handleUploadStatus(token, fileId, output, keepAlive)
                        }
                        method == "POST" && rawPath == "/upload" -> {
                            val token = queryParams["token"].orEmpty().ifEmpty { LocalDropSecurity.extractToken(headers) }
                            val fileId = queryParams["fileId"].orEmpty()
                            val rawOffset = queryParams["offset"]
                            handleFileUpload(token, fileId, rawOffset, headers, input, output, keepAlive)
                        }
                        method == "POST" && rawPath == "/cancel" -> {
                            val token = queryParams["token"].orEmpty().ifEmpty { LocalDropSecurity.extractToken(headers) }
                            val fileId = queryParams["fileId"]?.trim().orEmpty()
                            handleCancel(token, fileId, output, keepAlive)
                        }
                        (method == "GET" || method == "HEAD") && rawPath.startsWith("/stream/") -> {
                            handleStreamMedia(
                                isHead = method == "HEAD",
                                rawPath = rawPath,
                                queryParams = queryParams,
                                headers = headers,
                                output = output,
                                keepAlive = keepAlive
                            )
                        }
                        method == "POST" && rawPath == "/stream-request" -> {
                            handleStreamRequest(senderIp, headers, input, output, keepAlive)
                        }
                        method == "POST" && rawPath == "/stream-stop" -> {
                            handleStreamStop(headers, input, output, keepAlive)
                        }
                        else -> {
                            sendJson(output, 404, "Not Found", JSONObject().put("error", "Unknown endpoint"), keepAlive = keepAlive)
                            keepAlive && !headers.containsKey("content-length") && !isChunked(headers)
                        }
                    }

                    served++
                    if (!keepAlive || !canContinue) return
                }
            } catch (_: SocketTimeoutException) {
                // idle keep-alive socket timed out cleanly
            } catch (_: Exception) {
                // drop malformed or disconnected socket cleanly
            }
        }
    }

    private fun readJsonBody(
        headers: Map<String, String>,
        input: BufferedInputStream,
        maxBytes: Int = LocalDropSecurity.MAX_JSON_BODY_BYTES
    ): JSONObject? {
        val contentLength = headers["content-length"]?.toIntOrNull()
        if (contentLength == null || contentLength <= 0 || contentLength > maxBytes) {
            return null
        }
        val bodyBytes = ByteArray(contentLength)
        var readTotal = 0
        while (readTotal < contentLength) {
            val n = input.read(bodyBytes, readTotal, contentLength - readTotal)
            if (n <= 0) break
            readTotal += n
        }
        if (readTotal < contentLength) return null
        return runCatching { JSONObject(String(bodyBytes, Charsets.UTF_8)) }.getOrNull()
    }

    private fun handleHello(
        senderIp: String,
        headers: Map<String, String>,
        input: BufferedInputStream,
        output: BufferedOutputStream,
        keepAlive: Boolean
    ): Boolean {
        val json = readJsonBody(headers, input) ?: run {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Invalid JSON body"), keepAlive = false)
            return false
        }
        val app = json.optString("app", "")
        val id = json.optString("id", "").trim()
        val name = json.optString("name", "").trim()
        val wireType = json.optString("type", "pc").trim().lowercase()
        val peerPort = json.optInt("port", LocalDropDiscovery.HTTP_PORT).coerceIn(1024, 65535)

        if (app != LocalDropDiscovery.APP_ID || id.isEmpty() || name.isEmpty()) {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Invalid hello payload"), keepAlive = keepAlive)
            return true
        }

        if (id != deviceId && LocalDropSecurity.isValidLanIpv4(senderIp)) {
            onHelloPeer(id, name.take(48), if (wireType == "mobile") "mobile" else "pc", senderIp, peerPort)
        }
        sendJson(output, 200, "OK", discoveryJson(), keepAlive = keepAlive)
        return true
    }

    private fun handleTransferRequest(
        senderIp: String,
        headers: Map<String, String>,
        input: BufferedInputStream,
        output: BufferedOutputStream,
        keepAlive: Boolean
    ): Boolean {
        val json = readJsonBody(headers, input, LocalDropSecurity.MAX_REQUEST_JSON_BODY_BYTES) ?: run {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Invalid request body"), keepAlive = false)
            return false
        }

        val senderId = json.optString("id", "").trim().take(64).ifEmpty { "peer" }
        val senderName = json.optString("name", "Nearby device").trim().take(48).ifEmpty { "Nearby device" }
        val wireType = json.optString("type", "pc").trim().lowercase()
        val senderPort = json.optInt("port", port).coerceIn(1024, 65535)
        val filesArr = json.optJSONArray("files")

        if (filesArr == null || filesArr.length() == 0 || filesArr.length() > 500) {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Invalid files list"), keepAlive = keepAlive)
            return true
        }

        val parsedFiles = linkedMapOf<String, IncomingFileMeta>()
        var totalSize = 0L
        var diskBytesNeeded = 0L
        for (i in 0 until filesArr.length()) {
            val f = filesArr.optJSONObject(i) ?: continue
            val fileId = f.optString("fileId", "").trim()
            val rawName = f.optString("name", "").trim()
            val size = f.optLong("size", -1L)
            if (!LocalDropSecurity.isValidId(fileId) || rawName.isEmpty() || size < 0) {
                sendJson(output, 400, "Bad Request", JSONObject().put("error", "Invalid file metadata"), keepAlive = keepAlive)
                return true
            }
            val rawKind = f.optString("kind", "").trim().lowercase()
            val kind = when (rawKind) {
                "text", "file" -> rawKind
                else -> null
            }
            if (kind == "text" && size > MAX_TEXT_BYTES) {
                sendJson(
                    output,
                    413,
                    "Payload Too Large",
                    JSONObject().put("error", "Text message exceeds 64 KB limit"),
                    keepAlive = keepAlive
                )
                return true
            }
            val safeName = LocalDropSecurity.sanitizeFileName(rawName)
            val mime = f.optString("mimeType", "application/octet-stream").take(128)
            val cat = f.optString("category", inferCategory(safeName, mime)).take(24)
            val folderId = f.optString("folderId", "").trim().takeIf { it.isNotEmpty() && LocalDropSecurity.isValidId(it) }
            val rawRel = f.optString("relativePath", "").trim()
            val safeRel = if (rawRel.isNotEmpty()) LocalDropSecurity.sanitizeRelativePath(rawRel).takeIf { it.isNotEmpty() } else null
            parsedFiles[fileId] = IncomingFileMeta(fileId, safeName, size, mime, cat, folderId, safeRel, kind)
            totalSize += size
            if (kind != "text") {
                diskBytesNeeded += size
            }
        }

        val foldersPayload = mutableListOf<Map<String, Any>>()
        val foldersArr = json.optJSONArray("folders") ?: JSONArray()
        for (i in 0 until minOf(foldersArr.length(), 100)) {
            val fld = foldersArr.optJSONObject(i) ?: continue
            val fldId = fld.optString("id", "").trim()
            val fldName = LocalDropSecurity.sanitizeFileName(fld.optString("name", "").trim())
            val fileCount = fld.optInt("fileCount", 0)
            val fldTotalSize = fld.optLong("totalSize", 0L)
            if (LocalDropSecurity.isValidId(fldId) && fileCount > 0 && fldTotalSize >= 0L) {
                foldersPayload.add(
                    mapOf(
                        "id" to fldId,
                        "name" to fldName,
                        "fileCount" to fileCount,
                        "totalSize" to fldTotalSize
                    )
                )
            }
        }

        if (diskBytesNeeded > 0L && !storage.hasEnoughFreeSpace(diskBytesNeeded)) {
            sendJson(
                output,
                507,
                "Insufficient Storage",
                JSONObject().put("error", "Not enough free storage on this phone"),
                keepAlive = keepAlive
            )
            return true
        }

        val providedTrustToken = headers["x-localdrop-trust-token"]?.trim().orEmpty()
            .ifEmpty { json.optString("trustToken", "").trim() }
        val trustedVerified = trustStore.verifyIncomingTrust(senderId, providedTrustToken)
        if (trustedVerified) {
            trustStore.updateTrustedDeviceMetadata(senderId, senderName, senderIp)
        }
        val autoReceiveMode = trustStore.getAutoReceiveMode()
        val autoAccepted = when (autoReceiveMode) {
            LocalDropTrustStore.MODE_EVERYONE -> true
            LocalDropTrustStore.MODE_TRUSTED -> trustedVerified
            else -> false
        }

        val requestId = LocalDropSecurity.generateId("req")
        val sessionId = LocalDropSecurity.generateId("sess")
        val uiSenderType = LocalDropDiscovery.mapWireTypeToUi(wireType)

        val filesPayload = parsedFiles.values.map {
            mapOf(
                "id" to it.id,
                "name" to it.name,
                "size" to it.size,
                "mimeType" to it.mimeType,
                "category" to it.category,
                "kind" to it.kind,
                "folderId" to it.folderId,
                "relativePath" to it.relativePath
            )
        }

        if (autoAccepted) {
            val token = LocalDropSecurity.generateToken()
            sessions[sessionId] = IncomingSession(
                sessionId = sessionId,
                token = token,
                senderId = senderId,
                senderIp = senderIp,
                senderName = senderName,
                files = parsedFiles
            )
            LocalDropTransferRegistry.registerSession(
                sessionId = sessionId,
                token = token,
                direction = "received",
                peerId = senderId,
                peerName = senderName,
                peerType = uiSenderType,
                peerIp = senderIp,
                peerPort = senderPort,
                files = parsedFiles.values.map {
                    NativeFileSnapshot(
                        id = it.id,
                        name = it.name,
                        size = it.size,
                        mimeType = it.mimeType,
                        category = it.category,
                        kind = it.kind,
                        folderId = it.folderId,
                        relativePath = it.relativePath
                    )
                },
                folders = foldersPayload.map { fld ->
                    NativeFolderSnapshot(
                        id = fld["id"] as String,
                        name = fld["name"] as String,
                        fileCount = (fld["fileCount"] as? Number)?.toInt() ?: 0,
                        totalSize = (fld["totalSize"] as? Number)?.toLong() ?: 0L
                    )
                },
                initialStatus = "receiving"
            )
            onTransferActivityChanged()

            onIncomingRequest(
                mapOf(
                    "requestId" to requestId,
                    "sessionId" to sessionId,
                    "senderIp" to senderIp,
                    "autoAccepted" to true,
                    "trustedVerified" to trustedVerified,
                    "sender" to mapOf(
                        "id" to senderId,
                        "name" to senderName,
                        "type" to uiSenderType,
                        "port" to senderPort,
                        "version" to LocalDropDiscovery.PROTOCOL_VERSION
                    ),
                    "files" to filesPayload,
                    "folders" to foldersPayload,
                    "totalSize" to totalSize
                )
            )

            val isTextOnly = parsedFiles.values.isNotEmpty() && parsedFiles.values.all { it.kind == "text" }
            val summaryText = when {
                isTextOnly && parsedFiles.size == 1 -> "Text message"
                isTextOnly -> "${parsedFiles.size} text messages"
                parsedFiles.size == 1 -> parsedFiles.values.first().name
                else -> "${parsedFiles.size} files"
            }
            LocalDropNotifier.showAutoReceived(context, senderName, summaryText, isTextOnly)

            sendJson(output, 200, "OK", JSONObject().put("token", token), keepAlive = keepAlive)
            return true
        }

        val deferred = CompletableDeferred<Triple<Boolean, String?, Boolean>>()
        pendingApprovals[requestId] = PendingApproval(requestId, sessionId, deferred)

        onIncomingRequest(
            mapOf(
                "requestId" to requestId,
                "sessionId" to sessionId,
                "senderIp" to senderIp,
                "autoAccepted" to false,
                "trustedVerified" to trustedVerified,
                "sender" to mapOf(
                    "id" to senderId,
                    "name" to senderName,
                    "type" to uiSenderType,
                    "port" to senderPort,
                    "version" to LocalDropDiscovery.PROTOCOL_VERSION
                ),
                "files" to filesPayload,
                "folders" to foldersPayload,
                "totalSize" to totalSize
            )
        )

        val decision = runBlocking {
            withTimeoutOrNull(60_000L) { deferred.await() }
        } ?: run {
            pendingApprovals.remove(requestId)
            Triple(false, "Request timed out", false)
        }

        if (!decision.first) {
            sendJson(
                output,
                403,
                "Forbidden",
                JSONObject().put("error", decision.second ?: "Declined by recipient"),
                keepAlive = keepAlive
            )
            return true
        }

        val token = LocalDropSecurity.generateToken()
        sessions[sessionId] = IncomingSession(
            sessionId = sessionId,
            token = token,
            senderId = senderId,
            senderIp = senderIp,
            senderName = senderName,
            files = parsedFiles
        )
        LocalDropTransferRegistry.registerSession(
            sessionId = sessionId,
            token = token,
            direction = "received",
            peerId = senderId,
            peerName = senderName,
            peerType = uiSenderType,
            peerIp = senderIp,
            peerPort = senderPort,
            files = parsedFiles.values.map {
                NativeFileSnapshot(
                    id = it.id,
                    name = it.name,
                    size = it.size,
                    mimeType = it.mimeType,
                    category = it.category,
                    kind = it.kind,
                    folderId = it.folderId,
                    relativePath = it.relativePath
                )
            },
            folders = foldersPayload.map { fld ->
                NativeFolderSnapshot(
                    id = fld["id"] as String,
                    name = fld["name"] as String,
                    fileCount = (fld["fileCount"] as? Number)?.toInt() ?: 0,
                    totalSize = (fld["totalSize"] as? Number)?.toLong() ?: 0L
                )
            },
            initialStatus = "receiving"
        )
        onTransferActivityChanged()

        val responseJson = JSONObject().put("token", token)
        if (decision.third) {
            val issuedTrustToken = runCatching {
                trustStore.trustIncomingDevice(senderId, senderName, uiSenderType, senderIp)
            }.getOrNull()
            if (!issuedTrustToken.isNullOrEmpty()) {
                responseJson.put("trustToken", issuedTrustToken)
            }
        }

        sendJson(output, 200, "OK", responseJson, keepAlive = keepAlive)
        return true
    }

    private fun findSessionByToken(providedToken: String): IncomingSession? {
        if (providedToken.isEmpty()) return null
        for (session in sessions.values) {
            if (LocalDropSecurity.constantTimeEquals(session.token, providedToken)) {
                return session
            }
        }
        return null
    }

    private fun handleUploadStatus(
        providedToken: String,
        fileId: String,
        output: BufferedOutputStream,
        keepAlive: Boolean
    ): Boolean {
        val session = findSessionByToken(providedToken)
        if (session == null || session.cancelled.get() || session.expired.get()) {
            sendJson(output, 401, "Unauthorized", JSONObject().put("error", "Invalid or expired token"), keepAlive = false)
            return false
        }

        val meta = session.files[fileId]
        if (meta == null) {
            sendJson(output, 404, "Not Found", JSONObject().put("error", "File not declared in request"), keepAlive = keepAlive)
            return true
        }
        if (session.isFileCancelled(fileId)) {
            sendJson(
                output,
                410,
                "Gone",
                JSONObject().put("error", "File transfer cancelled").put("cancelled", true),
                keepAlive = keepAlive
            )
            return true
        }

        session.lastActivityMs = System.currentTimeMillis()
        session.disconnectedAtMs = null

        if (session.completedFiles[fileId] == true) {
            sendJson(
                output,
                200,
                "OK",
                JSONObject()
                    .put("received", meta.size)
                    .put("completed", true)
                    .put("size", meta.size),
                keepAlive = keepAlive
            )
            return true
        }

        if (meta.kind == "text") {
            sendJson(
                output,
                200,
                "OK",
                JSONObject()
                    .put("received", 0L)
                    .put("completed", false)
                    .put("size", meta.size),
                keepAlive = keepAlive
            )
            return true
        }

        val partsDir = storage.partsDir()
        val partName = "${session.sessionId}_${fileId}.part"
        val partFile = session.partFiles[fileId] ?: runCatching {
            LocalDropSecurity.resolveConfinedFile(partsDir, partName)
        }.getOrNull()

        val received = if (partFile != null && partFile.exists() && partFile.isFile) {
            minOf(partFile.length(), meta.size)
        } else {
            0L
        }

        sendJson(
            output,
            200,
            "OK",
            JSONObject()
                .put("received", received)
                .put("completed", false)
                .put("size", meta.size),
            keepAlive = keepAlive
        )
        return true
    }

    private fun handleFileUpload(
        providedToken: String,
        fileId: String,
        rawOffset: String?,
        headers: Map<String, String>,
        input: BufferedInputStream,
        output: BufferedOutputStream,
        keepAlive: Boolean
    ): Boolean {
        val session = findSessionByToken(providedToken)
        if (session == null || session.cancelled.get() || session.expired.get()) {
            sendJson(output, 401, "Unauthorized", JSONObject().put("error", "Invalid or expired token"), keepAlive = false)
            return false
        }

        val meta = session.files[fileId]
        if (meta == null) {
            sendJson(output, 404, "Not Found", JSONObject().put("error", "File not declared in request"), keepAlive = false)
            return false
        }

        val offset = if (rawOffset == null) {
            0L
        } else {
            rawOffset.toLongOrNull() ?: run {
                sendJson(output, 400, "Bad Request", JSONObject().put("error", "Invalid offset"), keepAlive = false)
                return false
            }
        }
        if (offset < 0L || offset > meta.size) {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Offset out of range"), keepAlive = false)
            return false
        }

        val chunked = isChunked(headers)
        val contentLength = headers["content-length"]?.toLongOrNull()
        if (!chunked && (contentLength == null || contentLength < 0L)) {
            sendJson(output, 411, "Length Required", JSONObject().put("error", "Content-Length or chunked encoding required"), keepAlive = false)
            return false
        }
        if (!chunked && contentLength != null && offset + contentLength > meta.size) {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Upload exceeds declared file size"), keepAlive = false)
            return false
        }

        val fileLock = session.fileLocks.computeIfAbsent(fileId) { Any() }
        synchronized(fileLock) {
            if (session.cancelled.get() || session.expired.get()) {
                sendJson(output, 401, "Unauthorized", JSONObject().put("error", "Invalid or expired token"), keepAlive = false)
                return false
            }
            if (session.isFileCancelled(fileId)) {
                cleanupSinglePart(session, fileId)
                sendJson(
                    output,
                    410,
                    "Gone",
                    JSONObject().put("error", "File transfer cancelled").put("cancelled", true),
                    keepAlive = false
                )
                return false
            }

            // Completed files are never overwritten or re-saved.
            if (session.completedFiles[fileId] == true) {
                emitProgress(session.sessionId, meta, "completed", meta.size, 0.0, 0.0, null, null, null)
                sendJson(
                    output,
                    200,
                    "OK",
                    JSONObject()
                        .put("ok", true)
                        .put("alreadyCompleted", true)
                        .put("bytesReceived", meta.size),
                    keepAlive = false
                )
                return false
            }

            if (meta.kind == "text") {
                return handleTextUpload(
                    session = session,
                    meta = meta,
                    offset = offset,
                    chunked = chunked,
                    contentLength = contentLength,
                    headers = headers,
                    input = input,
                    output = output,
                    keepAlive = keepAlive
                )
            }

            val partsDir = storage.partsDir()
            val partName = "${session.sessionId}_${fileId}.part"
            val partFile = session.partFiles.getOrPut(fileId) {
                LocalDropSecurity.resolveConfinedFile(partsDir, partName)
            }

            val existingLength = if (partFile.exists() && partFile.isFile) partFile.length() else 0L
            if (offset > existingLength) {
                sendJson(
                    output,
                    409,
                    "Conflict",
                    JSONObject()
                        .put("error", "Offset exceeds received bytes")
                        .put("received", existingLength),
                    keepAlive = false
                )
                return false
            }

            if (offset > 0L && offset < existingLength) {
                runCatching {
                    FileOutputStream(partFile, true).use { fos ->
                        fos.channel.truncate(offset)
                    }
                }
            }

            if (headers["expect"]?.equals("100-continue", ignoreCase = true) == true) {
                output.write("HTTP/1.1 100 Continue\r\n\r\n".toByteArray(Charsets.US_ASCII))
                output.flush()
            }

            val remainingExpected = maxOf(0L, meta.size - offset)
            val bufferSize = LocalDropSecurity.chooseStreamBufferBytes(contentLength ?: remainingExpected)
            val buffer = ByteArray(bufferSize)
            val digest = if (offset == 0L) MessageDigest.getInstance("SHA-256") else null
            var writtenBytes = offset
            var lastEmitNanos = 0L
            val startedAtNanos = System.nanoTime()

            session.activeUploads.incrementAndGet()
            session.disconnectedAtMs = null
            session.lastActivityMs = System.currentTimeMillis()
            onTransferActivityChanged()
            wifiLock.acquire()

            return try {
                val appendMode = offset > 0L
                val streamOk = BufferedOutputStream(FileOutputStream(partFile, appendMode), bufferSize).use { out ->
                    val result = if (chunked) {
                        streamChunkedBody(input, buffer, session, meta, digest, offset, startedAtNanos, { writtenBytes }, { writtenBytes = it }, { lastEmitNanos }, { lastEmitNanos = it }, out)
                    } else {
                        streamFixedLengthBody(input, contentLength!!, buffer, session, meta, digest, offset, startedAtNanos, { writtenBytes }, { writtenBytes = it }, { lastEmitNanos }, { lastEmitNanos = it }, out)
                    }
                    out.flush()
                    result
                }

                if (!streamOk) {
                    if (session.isFileCancelled(fileId) || !running.get()) {
                        if (session.isFileCancelled(fileId)) {
                            cleanupSinglePart(session, fileId)
                            emitProgress(session.sessionId, meta, "cancelled", writtenBytes, 0.0, null, "Cancelled", null, null)
                        }
                        runCatching {
                            sendJson(
                                output,
                                499,
                                "Client Closed",
                                JSONObject().put("error", "Cancelled").put("cancelled", true),
                                keepAlive = false
                            )
                        }
                        return false
                    }
                    // Keep .part file intact and wait up to 10 minutes for connection recovery.
                    val partLen = if (partFile.exists()) minOf(partFile.length(), meta.size) else writtenBytes
                    session.disconnectedAtMs = System.currentTimeMillis()
                    emitProgress(session.sessionId, meta, "paused", partLen, 0.0, null, "Waiting for connection", null, null)
                    runCatching {
                        sendJson(
                            output,
                            400,
                            "Bad Request",
                            JSONObject().put("error", "Stream interrupted").put("received", partLen),
                            keepAlive = false
                        )
                    }
                    return false
                }

                // Verify the final size matches declared metadata before publishing/renaming.
                val finalSize = if (partFile.exists()) partFile.length() else 0L
                if (finalSize != meta.size) {
                    val safeLen = minOf(finalSize, meta.size)
                    session.disconnectedAtMs = System.currentTimeMillis()
                    emitProgress(session.sessionId, meta, "paused", safeLen, 0.0, null, "Waiting for connection", null, null)
                    runCatching {
                        sendJson(
                            output,
                            409,
                            "Conflict",
                            JSONObject()
                                .put("error", "Incomplete upload size")
                                .put("received", safeLen)
                                .put("expected", meta.size),
                            keepAlive = false
                        )
                    }
                    return false
                }

                val sha256Hex = if (digest != null) {
                    LocalDropSecurity.bytesToHex(digest.digest())
                } else {
                    computeFileSha256(partFile, buffer)
                }

                val saved = storage.publishPart(
                    relativePath = meta.relativePath,
                    fileName = meta.name,
                    mimeType = meta.mimeType,
                    partFile = partFile
                )
                saved.fallbackLocation?.let { fallback ->
                    onSaveLocationFallback(fallback)
                }
                session.completedFiles[fileId] = true
                session.partFiles.remove(fileId)
                emitProgress(
                    sessionId = session.sessionId,
                    meta = meta,
                    status = "completed",
                    transferred = finalSize,
                    speedBps = 0.0,
                    etaSeconds = 0.0,
                    errorMessage = null,
                    savedPath = saved.displayPath,
                    sha256 = sha256Hex,
                    savedUri = saved.contentUri
                )

                val body = JSONObject()
                    .put("ok", true)
                    .put("savedName", saved.displayName)
                    .put("bytesReceived", finalSize)
                    .put("sha256", sha256Hex)
                sendJson(output, 200, "OK", body, keepAlive = keepAlive)
                true
            } catch (_: Exception) {
                if (session.isFileCancelled(fileId) || !running.get()) {
                    if (session.isFileCancelled(fileId)) {
                        cleanupSinglePart(session, fileId)
                        emitProgress(session.sessionId, meta, "cancelled", writtenBytes, 0.0, null, "Cancelled", null, null)
                    }
                    return false
                }
                // Connection dropped or socket failed — keep .part and show "Waiting for connection".
                val partLen = if (partFile.exists()) minOf(partFile.length(), meta.size) else writtenBytes
                session.disconnectedAtMs = System.currentTimeMillis()
                emitProgress(session.sessionId, meta, "paused", partLen, 0.0, null, "Waiting for connection", null, null)
                runCatching {
                    sendJson(
                        output,
                        500,
                        "Internal Server Error",
                        JSONObject().put("error", "Connection interrupted").put("received", partLen),
                        keepAlive = false
                    )
                }
                false
            } finally {
                wifiLock.release()
                session.activeUploads.decrementAndGet()
                session.lastActivityMs = System.currentTimeMillis()
                onTransferActivityChanged()
            }
        }
    }

    private class BoundedByteArrayOutputStream(private val maxBytes: Int) : ByteArrayOutputStream() {
        override fun write(b: Int) {
            if (count + 1 > maxBytes) {
                throw IOException("Text message exceeds 64 KB limit")
            }
            super.write(b)
        }

        override fun write(b: ByteArray, off: Int, len: Int) {
            if (count + len > maxBytes) {
                throw IOException("Text message exceeds 64 KB limit")
            }
            super.write(b, off, len)
        }
    }

    private fun handleTextUpload(
        session: IncomingSession,
        meta: IncomingFileMeta,
        offset: Long,
        chunked: Boolean,
        contentLength: Long?,
        headers: Map<String, String>,
        input: BufferedInputStream,
        output: BufferedOutputStream,
        keepAlive: Boolean
    ): Boolean {
        if (meta.size > MAX_TEXT_BYTES || (!chunked && contentLength != null && contentLength > MAX_TEXT_BYTES)) {
            sendJson(
                output,
                413,
                "Payload Too Large",
                JSONObject().put("error", "Text message exceeds 64 KB limit"),
                keepAlive = false
            )
            return false
        }
        if (offset != 0L) {
            sendJson(
                output,
                400,
                "Bad Request",
                JSONObject().put("error", "Text messages do not support non-zero offset"),
                keepAlive = false
            )
            return false
        }
        if (headers["expect"]?.equals("100-continue", ignoreCase = true) == true) {
            output.write("HTTP/1.1 100 Continue\r\n\r\n".toByteArray(Charsets.US_ASCII))
            output.flush()
        }

        val buffer = ByteArray(8192)
        val digest = MessageDigest.getInstance("SHA-256")
        val memOut = BoundedByteArrayOutputStream(MAX_TEXT_BYTES.toInt())
        var writtenBytes = 0L
        var lastEmitNanos = 0L
        val startedAtNanos = System.nanoTime()

        session.activeUploads.incrementAndGet()
        session.disconnectedAtMs = null
        session.lastActivityMs = System.currentTimeMillis()
        onTransferActivityChanged()

        return try {
            val streamOk = BufferedOutputStream(memOut, 8192).use { out ->
                val result = if (chunked) {
                    streamChunkedBody(input, buffer, session, meta, digest, 0L, startedAtNanos, { writtenBytes }, { writtenBytes = it }, { lastEmitNanos }, { lastEmitNanos = it }, out)
                } else {
                    streamFixedLengthBody(input, contentLength!!, buffer, session, meta, digest, 0L, startedAtNanos, { writtenBytes }, { writtenBytes = it }, { lastEmitNanos }, { lastEmitNanos = it }, out)
                }
                out.flush()
                result
            }

            if (!streamOk) {
                runCatching {
                    sendJson(
                        output,
                        400,
                        "Bad Request",
                        JSONObject().put("error", "Text upload interrupted"),
                        keepAlive = false
                    )
                }
                return false
            }

            val bytes = memOut.toByteArray()
            if (bytes.size.toLong() != meta.size) {
                sendJson(
                    output,
                    409,
                    "Conflict",
                    JSONObject()
                        .put("error", "Incomplete text message size")
                        .put("received", bytes.size)
                        .put("expected", meta.size),
                    keepAlive = false
                )
                return false
            }

            val sha256Hex = LocalDropSecurity.bytesToHex(digest.digest())
            val decodedText = String(bytes, Charsets.UTF_8)
            session.completedFiles[meta.id] = true

            emitProgress(
                sessionId = session.sessionId,
                meta = meta,
                status = "completed",
                transferred = bytes.size.toLong(),
                speedBps = 0.0,
                etaSeconds = 0.0,
                errorMessage = null,
                savedPath = null,
                sha256 = sha256Hex,
                savedUri = null,
                textContent = decodedText,
                senderId = session.senderId,
                senderName = session.senderName,
                senderIp = session.senderIp
            )

            val body = JSONObject()
                .put("ok", true)
                .put("savedName", meta.name)
                .put("bytesReceived", bytes.size)
                .put("sha256", sha256Hex)
            sendJson(output, 200, "OK", body, keepAlive = keepAlive)
            true
        } catch (e: IOException) {
            val tooLarge = e.message?.contains("64 KB") == true
            runCatching {
                sendJson(
                    output,
                    if (tooLarge) 413 else 400,
                    if (tooLarge) "Payload Too Large" else "Bad Request",
                    JSONObject().put("error", e.message ?: "Failed to read text message"),
                    keepAlive = false
                )
            }
            false
        } finally {
            session.activeUploads.decrementAndGet()
            session.lastActivityMs = System.currentTimeMillis()
            onTransferActivityChanged()
        }
    }

    private fun computeFileSha256(file: File, buffer: ByteArray): String {
        val md = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { fis ->
            while (true) {
                val n = fis.read(buffer)
                if (n <= 0) break
                md.update(buffer, 0, n)
            }
        }
        return LocalDropSecurity.bytesToHex(md.digest())
    }

    private fun streamFixedLengthBody(
        input: BufferedInputStream,
        expectedBytes: Long,
        buffer: ByteArray,
        session: IncomingSession,
        meta: IncomingFileMeta,
        digest: MessageDigest?,
        startOffset: Long,
        startedAtNanos: Long,
        getWritten: () -> Long,
        setWritten: (Long) -> Unit,
        getLastEmit: () -> Long,
        setLastEmit: (Long) -> Unit,
        out: BufferedOutputStream
    ): Boolean {
        var remaining = expectedBytes
        while (remaining > 0L) {
            if (session.isFileCancelled(meta.id) || session.expired.get() || !running.get()) {
                return false
            }
            val toRead = minOf(remaining, buffer.size.toLong()).toInt()
            val n = input.read(buffer, 0, toRead)
            if (n <= 0) {
                return false
            }
            digest?.update(buffer, 0, n)
            out.write(buffer, 0, n)
            remaining -= n
            val nowWritten = getWritten() + n
            setWritten(nowWritten)
            session.lastActivityMs = System.currentTimeMillis()
            maybeEmitProgress(session.sessionId, meta, nowWritten, startOffset, startedAtNanos, getLastEmit, setLastEmit)
        }
        return true
    }

    private fun streamChunkedBody(
        input: BufferedInputStream,
        buffer: ByteArray,
        session: IncomingSession,
        meta: IncomingFileMeta,
        digest: MessageDigest?,
        startOffset: Long,
        startedAtNanos: Long,
        getWritten: () -> Long,
        setWritten: (Long) -> Unit,
        getLastEmit: () -> Long,
        setLastEmit: (Long) -> Unit,
        out: BufferedOutputStream
    ): Boolean {
        while (true) {
            val sizeLine = readLineLimited(input, 128) ?: return false
            val chunkSize = sizeLine.substringBefore(';').trim().toLongOrNull(16) ?: return false
            if (chunkSize < 0L) return false
            if (chunkSize == 0L) {
                // Consume trailing headers up to the blank line.
                while (true) {
                    val trailer = readLineLimited(input, 1024) ?: break
                    if (trailer.isEmpty()) break
                }
                return true
            }
            var remaining = chunkSize
            while (remaining > 0L) {
                if (session.isFileCancelled(meta.id) || session.expired.get() || !running.get()) {
                    return false
                }
                val toRead = minOf(remaining, buffer.size.toLong()).toInt()
                val n = input.read(buffer, 0, toRead)
                if (n <= 0) return false
                digest?.update(buffer, 0, n)
                out.write(buffer, 0, n)
                remaining -= n
                val nowWritten = getWritten() + n
                setWritten(nowWritten)
                session.lastActivityMs = System.currentTimeMillis()
                maybeEmitProgress(session.sessionId, meta, nowWritten, startOffset, startedAtNanos, getLastEmit, setLastEmit)
            }
            // Consume CRLF after each chunk payload.
            consumeChunkCrlf(input)
        }
    }

    private fun consumeChunkCrlf(input: InputStream) {
        val b1 = input.read()
        if (b1 == '\r'.code) {
            input.read() // '\n'
        }
    }

    private fun maybeEmitProgress(
        sessionId: String,
        meta: IncomingFileMeta,
        written: Long,
        startOffset: Long,
        startedAtNanos: Long,
        getLastEmit: () -> Long,
        setLastEmit: (Long) -> Unit
    ) {
        val nowNanos = System.nanoTime()
        if (nowNanos - getLastEmit() >= LocalDropSecurity.PROGRESS_INTERVAL_NANOS) {
            val prevGlobal = lastGlobalProgressEmitNanos.get()
            if (nowNanos - prevGlobal < LocalDropSecurity.PROGRESS_INTERVAL_NANOS ||
                !lastGlobalProgressEmitNanos.compareAndSet(prevGlobal, nowNanos)
            ) {
                return
            }
            setLastEmit(nowNanos)
            val elapsedSec = maxOf(0.05, (nowNanos - startedAtNanos) / 1_000_000_000.0)
            val deltaBytes = maxOf(0L, written - startOffset)
            val speed = deltaBytes / elapsedSec
            val eta = if (speed > 0 && meta.size > written) (meta.size - written) / speed else null
            emitProgress(sessionId, meta, "receiving", written, speed, eta, null, null, null)
        }
    }

    private fun handleCancel(
        providedToken: String,
        fileId: String,
        output: BufferedOutputStream,
        keepAlive: Boolean
    ): Boolean {
        val session = findSessionByToken(providedToken)
        if (session == null) {
            sendJson(output, 404, "Not Found", JSONObject().put("error", "Session not found"), keepAlive = keepAlive)
            return true
        }
        if (fileId.isNotEmpty()) {
            val meta = session.files[fileId]
            if (meta == null) {
                sendJson(output, 404, "Not Found", JSONObject().put("error", "File not found in session"), keepAlive = keepAlive)
                return true
            }
            session.cancelledFiles[fileId] = true
            cleanupSinglePart(session, fileId)
            LocalDropTransferRegistry.markFileCancelled(session.sessionId, fileId, "Cancelled by sender")
            emitProgress(session.sessionId, meta, "cancelled", 0L, 0.0, null, "Cancelled by sender", null, null)
            if (!session.hasPendingIncompleteFiles() && session.activeUploads.get() == 0) {
                sessions.remove(session.sessionId)
            }
            onTransferActivityChanged()
            sendJson(output, 200, "OK", JSONObject().put("ok", true).put("fileId", fileId), keepAlive = keepAlive)
            return true
        }
        session.cancelled.set(true)
        cleanupSessionParts(session)
        LocalDropTransferRegistry.markSessionCancelled(session.sessionId, "Cancelled by sender")
        session.files.values.forEach { meta ->
            if (session.completedFiles[meta.id] != true && !session.isFileCancelled(meta.id)) {
                emitProgress(session.sessionId, meta, "cancelled", 0L, 0.0, null, "Cancelled by sender", null, null)
            }
        }
        sessions.remove(session.sessionId)
        onTransferActivityChanged()
        sendJson(output, 200, "OK", JSONObject().put("ok", true), keepAlive = keepAlive)
        return true
    }

    private fun handleStreamRequest(
        senderIp: String,
        headers: Map<String, String>,
        input: BufferedInputStream,
        output: BufferedOutputStream,
        keepAlive: Boolean
    ): Boolean {
        val json = readJsonBody(headers, input) ?: run {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Invalid stream request body"), keepAlive = false)
            return false
        }

        val senderId = json.optString("id", "").trim().take(64)
        val senderName = json.optString("name", "").trim().take(48)
        val streamId = json.optString("streamId", "").trim()
        val rawFileName = json.optString("fileName", "").trim()
        val size = json.optLong("size", -1L)
        val rawMime = json.optString("mime", "").trim()
        val url = json.optString("url", "").trim()

        if (senderId.isEmpty() || senderName.isEmpty() || !LocalDropSecurity.isValidId(streamId) || rawFileName.isEmpty() || size < 0L) {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Invalid stream metadata"), keepAlive = keepAlive)
            return true
        }
        val safeFileName = LocalDropSecurity.sanitizeFileName(rawFileName)
        val resolvedMime = LocalDropSecurity.inferMediaMime(safeFileName, rawMime)
        if (!LocalDropSecurity.isMediaMime(resolvedMime)) {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Only video or audio streams are supported"), keepAlive = keepAlive)
            return true
        }
        if (!LocalDropSecurity.isValidStreamUrl(url)) {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Invalid stream URL"), keepAlive = keepAlive)
            return true
        }

        val senderPort = runCatching {
            val parsed = java.net.URI(url)
            if (parsed.port in 1024..65535) parsed.port else port
        }.getOrDefault(port)

        val requestId = LocalDropSecurity.generateId("sreq")
        val deferred = CompletableDeferred<Pair<Boolean, String?>>()
        pendingStreamApprovals[requestId] = PendingStreamApproval(requestId, streamId, deferred)
        val expiresAtMs = System.currentTimeMillis() + STREAM_REQUEST_TIMEOUT_MS

        onIncomingStreamRequest(
            mapOf(
                "requestId" to requestId,
                "senderIp" to senderIp,
                "senderPort" to senderPort,
                "id" to senderId,
                "name" to senderName,
                "streamId" to streamId,
                "fileName" to safeFileName,
                "size" to size.toDouble(),
                "mime" to resolvedMime,
                "url" to url,
                "expiresAtMs" to expiresAtMs.toDouble()
            )
        )

        val decision = runBlocking {
            withTimeoutOrNull(STREAM_REQUEST_TIMEOUT_MS) { deferred.await() }
        } ?: run {
            pendingStreamApprovals.remove(requestId)
            onStreamStopped(streamId, "Stream request expired")
            false to "Stream request timed out"
        }

        if (!decision.first) {
            sendJson(
                output,
                403,
                "Forbidden",
                JSONObject().put("error", decision.second ?: "Declined by recipient"),
                keepAlive = keepAlive
            )
            return true
        }

        sendJson(
            output,
            200,
            "OK",
            JSONObject().put("ok", true).put("accepted", true),
            keepAlive = keepAlive
        )
        return true
    }

    private fun handleStreamStop(
        headers: Map<String, String>,
        input: BufferedInputStream,
        output: BufferedOutputStream,
        keepAlive: Boolean
    ): Boolean {
        val json = readJsonBody(headers, input) ?: run {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Invalid stream-stop body"), keepAlive = false)
            return false
        }
        val streamId = json.optString("streamId", "").trim()
        if (!LocalDropSecurity.isValidId(streamId)) {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Invalid streamId"), keepAlive = keepAlive)
            return true
        }

        // Disable outgoing stream if we are the sender.
        val stoppedOutgoing = stopOutgoingStream(streamId)

        // Cancel any pending incoming prompt if we are the receiver waiting on user decision.
        val matchingPending = pendingStreamApprovals.values.filter { it.streamId == streamId }
        matchingPending.forEach {
            pendingStreamApprovals.remove(it.requestId)
            it.deferred.complete(false to "Stream stopped by sender")
        }

        val reason = if (stoppedOutgoing != null) "Stopped by receiver" else "Stream stopped by sender"
        onStreamStopped(streamId, reason)
        sendJson(output, 200, "OK", JSONObject().put("ok", true), keepAlive = keepAlive)
        return true
    }

    private fun handleStreamMedia(
        isHead: Boolean,
        rawPath: String,
        queryParams: Map<String, String>,
        headers: Map<String, String>,
        output: BufferedOutputStream,
        keepAlive: Boolean
    ): Boolean {
        val tail = rawPath.removePrefix("/stream/")
        val slashIdx = tail.indexOf('/')
        if (slashIdx <= 0 || slashIdx >= tail.length - 1 || tail.indexOf('/', slashIdx + 1) != -1) {
            sendJson(output, 404, "Not Found", JSONObject().put("error", "Stream not found"), keepAlive = false)
            return false
        }

        val streamId = tail.substring(0, slashIdx)
        val encodedFileName = tail.substring(slashIdx + 1)
        if (!LocalDropSecurity.isValidId(streamId)) {
            sendJson(output, 404, "Not Found", JSONObject().put("error", "Stream not found"), keepAlive = false)
            return false
        }

        val session = outgoingStreams[streamId]
        if (session == null || session.stopped.get()) {
            sendJson(output, 404, "Not Found", JSONObject().put("error", "Stream is not active"), keepAlive = false)
            return false
        }

        val providedKey = queryParams["key"].orEmpty()
        if (!LocalDropSecurity.constantTimeEquals(session.key, providedKey)) {
            sendJson(output, 403, "Forbidden", JSONObject().put("error", "Invalid stream key"), keepAlive = false)
            return false
        }

        val requestedFileName = LocalDropSecurity.decodePathSegment(encodedFileName)
        if (
            requestedFileName != session.fileName ||
            requestedFileName.contains('/') ||
            requestedFileName.contains('\\') ||
            requestedFileName.contains('\u0000')
        ) {
            sendJson(output, 403, "Forbidden", JSONObject().put("error", "Requested file does not match active stream"), keepAlive = false)
            return false
        }

        val totalSize = resolveActualFileSize(session.uriString, session.size)
        val rangeResult = LocalDropSecurity.parseRangeHeader(headers["range"], totalSize)
        if (rangeResult is LocalDropSecurity.RangeRequest.Invalid) {
            val header = buildString {
                append("HTTP/1.1 416 Range Not Satisfiable\r\n")
                append("Content-Range: bytes */$totalSize\r\n")
                append("Accept-Ranges: bytes\r\n")
                append("Content-Length: 0\r\n")
                append("Cache-Control: no-store\r\n")
                append("Connection: close\r\n\r\n")
            }
            output.write(header.toByteArray(Charsets.US_ASCII))
            output.flush()
            return false
        }

        val isPartial = rangeResult is LocalDropSecurity.RangeRequest.Partial
        val start = when (rangeResult) {
            is LocalDropSecurity.RangeRequest.Full -> rangeResult.start
            is LocalDropSecurity.RangeRequest.Partial -> rangeResult.start
            LocalDropSecurity.RangeRequest.Invalid -> 0L
        }
        val end = when (rangeResult) {
            is LocalDropSecurity.RangeRequest.Full -> rangeResult.end
            is LocalDropSecurity.RangeRequest.Partial -> rangeResult.end
            LocalDropSecurity.RangeRequest.Invalid -> -1L
        }
        val contentLength = if (end >= start && totalSize > 0L) (end - start + 1L) else 0L
        val statusCode = if (isPartial) 206 else 200
        val reason = if (isPartial) "Partial Content" else "OK"
        val safeMime = session.mime.replace("\r", "").replace("\n", "")

        val header = buildString {
            append("HTTP/1.1 $statusCode $reason\r\n")
            append("Content-Type: $safeMime\r\n")
            append("Accept-Ranges: bytes\r\n")
            append("Content-Length: $contentLength\r\n")
            if (isPartial) {
                append("Content-Range: bytes $start-$end/$totalSize\r\n")
            }
            append("Cache-Control: no-store\r\n")
            append("X-Content-Type-Options: nosniff\r\n")
            if (keepAlive) {
                append("Connection: keep-alive\r\n")
                append("Keep-Alive: timeout=30, max=$MAX_KEEP_ALIVE_REQUESTS\r\n\r\n")
            } else {
                append("Connection: close\r\n\r\n")
            }
        }

        if (isHead || contentLength == 0L) {
            output.write(header.toByteArray(Charsets.US_ASCII))
            output.flush()
            return keepAlive
        }

        val uri = Uri.parse(session.uriString)
        val buffer = ByteArray(STREAM_CHUNK_BUFFER_BYTES)

        return try {
            output.write(header.toByteArray(Charsets.US_ASCII))
            output.flush()

            var streamComplete = false
            // Prefer seekable FileDescriptor/FileChannel so Range requests seek in O(1) directly from disk.
            val pfd = if (uri.scheme == "file") {
                null
            } else {
                runCatching { context.contentResolver.openFileDescriptor(uri, "r") }.getOrNull()
            }

            if (pfd != null) {
                pfd.use { descriptor ->
                    FileInputStream(descriptor.fileDescriptor).use { fis ->
                        val channel = fis.channel
                        val seekOk = runCatching {
                            channel.position(start)
                            true
                        }.getOrDefault(false)
                        if (!seekOk && start > 0L) {
                            skipFully(fis, start)
                        }
                        streamComplete = copyBounded(fis, output, contentLength, buffer, session)
                    }
                }
            } else if (uri.scheme == "file") {
                val file = File(uri.path.orEmpty())
                if (!file.exists() || !file.isFile) {
                    return false
                }
                FileInputStream(file).use { fis ->
                    if (start > 0L) {
                        fis.channel.position(start)
                    }
                    streamComplete = copyBounded(fis, output, contentLength, buffer, session)
                }
            } else {
                val inputStream = context.contentResolver.openInputStream(uri) ?: return false
                inputStream.use { rawIn ->
                    if (start > 0L) {
                        skipFully(rawIn, start)
                    }
                    streamComplete = copyBounded(rawIn, output, contentLength, buffer, session)
                }
            }

            if (streamComplete) {
                output.flush()
                keepAlive
            } else {
                false
            }
        } catch (_: Exception) {
            // Client disconnected or sought to a new position — close just this socket.
            false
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

    private fun copyBounded(
        input: InputStream,
        output: BufferedOutputStream,
        length: Long,
        buffer: ByteArray,
        session: ActiveStreamSession
    ): Boolean {
        var remaining = length
        while (remaining > 0L) {
            if (!running.get() || session.stopped.get()) {
                return false
            }
            val toRead = minOf(remaining, buffer.size.toLong()).toInt()
            val n = input.read(buffer, 0, toRead)
            if (n <= 0) return false
            output.write(buffer, 0, n)
            remaining -= n
        }
        return true
    }

    private fun cleanupSinglePart(session: IncomingSession, fileId: String) {
        val baseDir = storage.partsDir().canonicalPath
        val partFile = session.partFiles.remove(fileId) ?: runCatching {
            LocalDropSecurity.resolveConfinedFile(storage.partsDir(), "${session.sessionId}_${fileId}.part")
        }.getOrNull() ?: return
        try {
            if (partFile.canonicalPath.startsWith(baseDir + File.separator) && partFile.exists()) {
                partFile.delete()
            }
        } catch (_: Exception) {
            // ignore cleanup error
        }
    }

    private fun cleanupSessionParts(session: IncomingSession) {
        val baseDir = storage.partsDir().canonicalPath
        session.partFiles.values.forEach { file ->
            try {
                if (file.canonicalPath.startsWith(baseDir + File.separator) && file.exists()) {
                    file.delete()
                }
            } catch (_: Exception) {
                // ignore cleanup error
            }
        }
        session.partFiles.clear()
    }

    private fun emitProgress(
        sessionId: String,
        meta: IncomingFileMeta,
        status: String,
        transferred: Long,
        speedBps: Double,
        etaSeconds: Double?,
        errorMessage: String?,
        savedPath: String?,
        sha256: String?,
        savedUri: String? = null,
        textContent: String? = null,
        senderId: String? = null,
        senderName: String? = null,
        senderIp: String? = null
    ) {
        if (meta.kind != "text") {
            LocalDropTransferRegistry.updateFileProgress(
                sessionId = sessionId,
                fileId = meta.id,
                fileName = meta.name,
                totalBytes = meta.size,
                direction = "received",
                status = status,
                transferredBytes = transferred,
                speedBytesPerSec = speedBps,
                etaSeconds = etaSeconds,
                errorMessage = errorMessage,
                savedPath = savedPath,
                savedUri = savedUri,
                sha256 = sha256
            )
        }
        onProgress(
            mapOf(
                "sessionId" to sessionId,
                "fileId" to meta.id,
                "fileName" to meta.name,
                "kind" to meta.kind,
                "direction" to "received",
                "status" to status,
                "transferredBytes" to transferred.toDouble(),
                "totalBytes" to meta.size.toDouble(),
                "speedBytesPerSec" to speedBps,
                "etaSeconds" to etaSeconds,
                "errorMessage" to errorMessage,
                "savedPath" to savedPath,
                "savedUri" to savedUri,
                "sha256" to sha256,
                "textContent" to textContent,
                "senderId" to senderId,
                "senderName" to senderName,
                "senderIp" to senderIp
            )
        )
    }

    private fun inferCategory(name: String, mime: String): String {
        val lowerMime = mime.lowercase()
        val ext = name.substringAfterLast('.', "").lowercase()
        return when {
            lowerMime.startsWith("video/") || ext in setOf("mp4", "mov", "mkv", "webm", "avi") -> "video"
            lowerMime.startsWith("image/") || ext in setOf("jpg", "jpeg", "png", "webp", "heic", "raw", "dng") -> "images"
            lowerMime.contains("pdf") || lowerMime.contains("text/") || ext in setOf("pdf", "doc", "docx", "txt", "md", "csv", "xlsx", "pptx", "rtf") -> "documents"
            else -> "other"
        }
    }

    private fun isChunked(headers: Map<String, String>): Boolean =
        headers["transfer-encoding"]?.contains("chunked", ignoreCase = true) == true

    private fun parseQueryParams(query: String): Map<String, String> {
        if (query.isBlank()) return emptyMap()
        val map = mutableMapOf<String, String>()
        for (pair in query.split('&')) {
            if (pair.isEmpty()) continue
            val idx = pair.indexOf('=')
            val key = if (idx >= 0) pair.substring(0, idx) else pair
            val rawVal = if (idx >= 0) pair.substring(idx + 1) else ""
            val decodedKey = runCatching { URLDecoder.decode(key, "UTF-8") }.getOrDefault(key)
            val decodedVal = runCatching { URLDecoder.decode(rawVal, "UTF-8") }.getOrDefault(rawVal)
            if (decodedKey.isNotEmpty()) map[decodedKey] = decodedVal
        }
        return map
    }

    private fun readHeaders(input: BufferedInputStream): Map<String, String>? {
        val headers = mutableMapOf<String, String>()
        var totalBytes = 0
        while (true) {
            val line = readLineLimited(input, 4096) ?: return null
            if (line.isEmpty()) break
            totalBytes += line.length
            if (totalBytes > LocalDropSecurity.MAX_HEADER_BYTES) return null
            val idx = line.indexOf(':')
            if (idx <= 0) continue
            val key = line.substring(0, idx).trim().lowercase()
            val value = line.substring(idx + 1).trim()
            headers[key] = value
        }
        return headers
    }

    private fun readLineLimited(input: BufferedInputStream, maxLen: Int): String? {
        val sb = StringBuilder()
        while (sb.length < maxLen) {
            val ch = input.read()
            if (ch == -1) return if (sb.isEmpty()) null else sb.toString()
            if (ch == '\n'.code) {
                return if (sb.isNotEmpty() && sb[sb.length - 1] == '\r') {
                    sb.substring(0, sb.length - 1)
                } else {
                    sb.toString()
                }
            }
            sb.append(ch.toChar())
        }
        return null
    }

    private fun sendJson(
        output: BufferedOutputStream,
        status: Int,
        reason: String,
        body: JSONObject,
        keepAlive: Boolean
    ) {
        val bytes = body.toString().toByteArray(Charsets.UTF_8)
        val header = buildString {
            append("HTTP/1.1 $status $reason\r\n")
            append("Content-Type: application/json; charset=utf-8\r\n")
            append("Content-Encoding: identity\r\n")
            append("Content-Length: ${bytes.size}\r\n")
            if (keepAlive) {
                append("Connection: keep-alive\r\n")
                append("Keep-Alive: timeout=30, max=$MAX_KEEP_ALIVE_REQUESTS\r\n\r\n")
            } else {
                append("Connection: close\r\n\r\n")
            }
        }
        output.write(header.toByteArray(Charsets.US_ASCII))
        output.write(bytes)
        output.flush()
    }

    companion object {
        private const val KEEP_ALIVE_TIMEOUT_MS = 30_000
        private const val MAX_KEEP_ALIVE_REQUESTS = 100
        private const val STREAM_REQUEST_TIMEOUT_MS = 30_000L
        private const val STREAM_CHUNK_BUFFER_BYTES = 256 * 1024
        const val MAX_TEXT_BYTES = 64L * 1024L
        const val TRANSFER_TOKEN_EXPIRY_MS = 10L * 60L * 1000L
    }
}
