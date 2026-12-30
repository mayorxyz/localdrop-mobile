package expo.modules.localdropnative

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

data class IncomingFileMeta(
    val id: String,
    val name: String,
    val size: Long,
    val mimeType: String,
    val category: String,
    val folderId: String? = null,
    val relativePath: String? = null
)

data class IncomingSession(
    val sessionId: String,
    val token: String,
    val senderIp: String,
    val senderName: String,
    val files: Map<String, IncomingFileMeta>,
    val folderRoots: ConcurrentHashMap<String, File> = ConcurrentHashMap(),
    val partFiles: ConcurrentHashMap<String, File> = ConcurrentHashMap(),
    val cancelled: AtomicBoolean = AtomicBoolean(false),
    @Volatile var lastActivityMs: Long = System.currentTimeMillis()
)

data class PendingApproval(
    val requestId: String,
    val sessionId: String,
    val deferred: CompletableDeferred<Pair<Boolean, String?>>
)

class LocalDropHttpServer(
    private val port: Int,
    private val deviceId: String,
    private var deviceName: String,
    private val wifiLock: LocalDropWifiLock,
    private val saveDirProvider: () -> File,
    private val onIncomingRequest: (Map<String, Any?>) -> Unit,
    private val onProgress: (Map<String, Any?>) -> Unit
) {
    private val running = AtomicBoolean(false)
    private var serverSocket: ServerSocket? = null
    // Allow 6+ concurrent small-file streams plus control requests and accept loop.
    private val executor = Executors.newFixedThreadPool(16)
    private val sessions = ConcurrentHashMap<String, IncomingSession>()
    private val pendingApprovals = ConcurrentHashMap<String, PendingApproval>()
    private val putRouteRegex = Regex("^/transfer/([A-Za-z0-9_-]{1,64})/([A-Za-z0-9_-]{1,64})$")
    private val cancelRouteRegex = Regex("^/transfer/([A-Za-z0-9_-]{1,64})/cancel$")

    fun updateDeviceName(name: String) {
        deviceName = name.trim().take(48).ifEmpty { "LocalDrop Android" }
    }

    fun isRunning(): Boolean = running.get()

    fun start(): Boolean {
        if (running.getAndSet(true)) return true
        return try {
            val socket = ServerSocket(port, 64, InetAddress.getByName("0.0.0.0"))
            socket.reuseAddress = true
            socket.receiveBufferSize = LocalDropSecurity.DEFAULT_SOCKET_BUFFER_BYTES
            serverSocket = socket
            executor.execute { acceptLoop(socket) }
            true
        } catch (_: Exception) {
            running.set(false)
            false
        }
    }

    fun stop() {
        running.set(false)
        pendingApprovals.values.forEach { it.deferred.complete(false to "Server stopped") }
        pendingApprovals.clear()
        sessions.values.forEach { it.cancelled.set(true) }
        sessions.clear()
        try {
            serverSocket?.close()
        } catch (_: Exception) {
            // ignore close error
        }
        serverSocket = null
        executor.shutdownNow()
    }

    fun resolveApproval(requestId: String, accepted: Boolean, reason: String?): String? {
        val pending = pendingApprovals.remove(requestId) ?: return null
        pending.deferred.complete(accepted to reason)
        return if (accepted) pending.sessionId else null
    }

    fun cancelLocalSession(sessionId: String) {
        val session = sessions[sessionId] ?: return
        session.cancelled.set(true)
        cleanupSessionParts(session)
        sessions.remove(sessionId)
    }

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
                val senderIp = sock.inetAddress?.hostAddress ?: "0.0.0.0"
                var served = 0

                // HTTP/1.1 Keep-Alive loop reuses TCP connections across requests and files.
                while (running.get() && !sock.isClosed && served < MAX_KEEP_ALIVE_REQUESTS) {
                    val requestLine = readLineLimited(input, 2048) ?: return
                    if (requestLine.isBlank()) continue
                    val parts = requestLine.trim().split(" ")
                    if (parts.size < 2) {
                        sendJson(output, 400, "Bad Request", JSONObject().put("error", "Malformed request line"), keepAlive = false)
                        return
                    }

                    val method = parts[0].uppercase()
                    val rawPath = parts[1].substringBefore('?')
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
                        method == "GET" && rawPath == "/info" -> handleInfo(output, keepAlive)
                        method == "POST" && rawPath == "/transfer/request" -> {
                            handleTransferRequest(senderIp, headers, input, output, keepAlive)
                        }
                        method == "PUT" && putRouteRegex.matches(rawPath) -> {
                            val match = putRouteRegex.matchEntire(rawPath)!!
                            val sessionId = match.groupValues[1]
                            val fileId = match.groupValues[2]
                            handleFileUpload(sessionId, fileId, headers, input, output, keepAlive)
                        }
                        method == "POST" && cancelRouteRegex.matches(rawPath) -> {
                            val match = cancelRouteRegex.matchEntire(rawPath)!!
                            val sessionId = match.groupValues[1]
                            handleCancel(sessionId, headers, output, keepAlive)
                        }
                        else -> {
                            sendJson(output, 404, "Not Found", JSONObject().put("error", "Unknown endpoint"), keepAlive = keepAlive)
                            keepAlive && !headers.containsKey("content-length")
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

    private fun handleInfo(output: BufferedOutputStream, keepAlive: Boolean): Boolean {
        val info = JSONObject()
            .put("id", deviceId)
            .put("name", deviceName)
            .put("type", "phone")
            .put("port", port)
            .put("version", 1)
        sendJson(output, 200, "OK", info, keepAlive = keepAlive)
        return true
    }

    private fun handleTransferRequest(
        senderIp: String,
        headers: Map<String, String>,
        input: BufferedInputStream,
        output: BufferedOutputStream,
        keepAlive: Boolean
    ): Boolean {
        val contentLength = headers["content-length"]?.toIntOrNull()
        if (contentLength == null || contentLength <= 0 || contentLength > LocalDropSecurity.MAX_JSON_BODY_BYTES) {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Invalid request body size"), keepAlive = false)
            return false
        }

        val bodyBytes = ByteArray(contentLength)
        var readTotal = 0
        while (readTotal < contentLength) {
            val n = input.read(bodyBytes, readTotal, contentLength - readTotal)
            if (n <= 0) break
            readTotal += n
        }
        if (readTotal < contentLength) {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Incomplete request body"), keepAlive = false)
            return false
        }

        val json = try {
            JSONObject(String(bodyBytes, Charsets.UTF_8))
        } catch (_: Exception) {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Invalid JSON"), keepAlive = keepAlive)
            return true
        }

        val senderObj = json.optJSONObject("sender")
        val filesArr = json.optJSONArray("files")
        if (senderObj == null || filesArr == null || filesArr.length() == 0 || filesArr.length() > 500) {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Invalid sender or files list"), keepAlive = keepAlive)
            return true
        }

        val parsedFiles = linkedMapOf<String, IncomingFileMeta>()
        var totalSize = 0L
        for (i in 0 until filesArr.length()) {
            val f = filesArr.optJSONObject(i) ?: continue
            val id = f.optString("id", "").trim()
            val rawName = f.optString("name", "").trim()
            val size = f.optLong("size", -1L)
            if (!LocalDropSecurity.isValidId(id) || rawName.isEmpty() || size < 0) {
                sendJson(output, 400, "Bad Request", JSONObject().put("error", "Invalid file metadata"), keepAlive = keepAlive)
                return true
            }
            val safeName = LocalDropSecurity.sanitizeFileName(rawName)
            val mime = f.optString("mimeType", "application/octet-stream").take(128)
            val cat = f.optString("category", "other").take(24)
            val folderId = f.optString("folderId", "").trim().takeIf { it.isNotEmpty() && LocalDropSecurity.isValidId(it) }
            val rawRel = f.optString("relativePath", "").trim()
            val safeRel = if (rawRel.isNotEmpty()) LocalDropSecurity.sanitizeRelativePath(rawRel).takeIf { it.isNotEmpty() } else null
            parsedFiles[id] = IncomingFileMeta(id, safeName, size, mime, cat, folderId, safeRel)
            totalSize += size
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

        val saveDir = saveDirProvider()
        if (!LocalDropSecurity.hasEnoughFreeSpace(saveDir, totalSize)) {
            sendJson(
                output,
                507,
                "Insufficient Storage",
                JSONObject()
                    .put("accepted", false)
                    .put("reason", "Not enough free storage on this phone"),
                keepAlive = keepAlive
            )
            return true
        }

        val requestId = LocalDropSecurity.generateId("req")
        val sessionId = LocalDropSecurity.generateId("sess")
        val senderName = senderObj.optString("name", "Nearby device").trim().take(48)
        val senderType = senderObj.optString("type", "desktop").take(16)
        val senderPort = senderObj.optInt("port", port).coerceIn(1024, 65535)
        val senderId = senderObj.optString("id", "peer").take(64)

        val deferred = CompletableDeferred<Pair<Boolean, String?>>()
        pendingApprovals[requestId] = PendingApproval(requestId, sessionId, deferred)

        val filesPayload = parsedFiles.values.map {
            mapOf(
                "id" to it.id,
                "name" to it.name,
                "size" to it.size,
                "mimeType" to it.mimeType,
                "category" to it.category,
                "folderId" to it.folderId,
                "relativePath" to it.relativePath
            )
        }

        onIncomingRequest(
            mapOf(
                "requestId" to requestId,
                "senderIp" to senderIp,
                "sender" to mapOf(
                    "id" to senderId,
                    "name" to senderName,
                    "type" to senderType,
                    "port" to senderPort,
                    "version" to 1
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
            false to "Request timed out"
        }

        if (!decision.first) {
            sendJson(
                output,
                403,
                "Forbidden",
                JSONObject()
                    .put("accepted", false)
                    .put("reason", decision.second ?: "Declined by recipient"),
                keepAlive = keepAlive
            )
            return true
        }

        val token = LocalDropSecurity.generateToken()
        sessions[sessionId] = IncomingSession(
            sessionId = sessionId,
            token = token,
            senderIp = senderIp,
            senderName = senderName,
            files = parsedFiles
        )

        val response = JSONObject()
            .put("sessionId", sessionId)
            .put("token", token)
            .put("accepted", true)
        sendJson(output, 200, "OK", response, keepAlive = keepAlive)
        return true
    }

    private fun handleFileUpload(
        sessionId: String,
        fileId: String,
        headers: Map<String, String>,
        input: BufferedInputStream,
        output: BufferedOutputStream,
        keepAlive: Boolean
    ): Boolean {
        val session = sessions[sessionId]
        if (session == null || session.cancelled.get()) {
            sendJson(output, 404, "Not Found", JSONObject().put("error", "Session not found"), keepAlive = false)
            return false
        }

        val providedToken = LocalDropSecurity.extractToken(headers)
        if (!LocalDropSecurity.constantTimeEquals(session.token, providedToken)) {
            sendJson(output, 401, "Unauthorized", JSONObject().put("error", "Invalid session token"), keepAlive = false)
            return false
        }

        val meta = session.files[fileId]
        if (meta == null) {
            sendJson(output, 404, "Not Found", JSONObject().put("error", "File not declared in session"), keepAlive = false)
            return false
        }

        val contentLength = headers["content-length"]?.toLongOrNull()
        if (contentLength == null || contentLength < 0) {
            sendJson(output, 411, "Length Required", JSONObject().put("error", "Content-Length required"), keepAlive = false)
            return false
        }

        val contentRangeHeader = headers["content-range"]
        val range = if (!contentRangeHeader.isNullOrBlank()) {
            LocalDropSecurity.parseContentRange(contentRangeHeader) ?: run {
                sendJson(output, 416, "Range Not Satisfiable", JSONObject().put("error", "Invalid Content-Range"), keepAlive = false)
                return false
            }
        } else {
            if (meta.size == 0L) {
                LocalDropSecurity.ByteRange(0L, 0L, 0L)
            } else {
                LocalDropSecurity.ByteRange(0L, meta.size - 1, meta.size)
            }
        }

        if (meta.size > 0 && range.total != meta.size) {
            sendJson(output, 416, "Range Not Satisfiable", JSONObject().put("error", "Size mismatch"), keepAlive = false)
            return false
        }

        val expectedChunk = if (meta.size == 0L) 0L else (range.end - range.start + 1L)
        if (contentLength != expectedChunk) {
            sendJson(output, 400, "Bad Request", JSONObject().put("error", "Chunk length mismatch"), keepAlive = false)
            return false
        }

        // Honour HTTP Expect: 100-continue so streaming desktop clients begin body send smoothly.
        if (headers["expect"]?.equals("100-continue", ignoreCase = true) == true) {
            output.write("HTTP/1.1 100 Continue\r\n\r\n".toByteArray(Charsets.US_ASCII))
            output.flush()
        }

        val saveDir = saveDirProvider()
        val partName = ".${sessionId}_${fileId}.part"
        val partFile = session.partFiles.getOrPut(fileId) {
            LocalDropSecurity.resolveConfinedFile(saveDir, partName)
        }

        // Reject resume gap past current written bytes.
        val existingLen = if (partFile.exists()) partFile.length() else 0L
        if (range.start > existingLen) {
            sendJson(
                output,
                409,
                "Conflict",
                JSONObject()
                    .put("error", "Resume offset exceeds stored bytes")
                    .put("writtenBytes", existingLen),
                keepAlive = false
            )
            return false
        }

        val bufferSize = LocalDropSecurity.chooseStreamBufferBytes(contentLength)
        val buffer = ByteArray(bufferSize)
        val digest = if (range.start == 0L) MessageDigest.getInstance("SHA-256") else null
        var remaining = contentLength
        var writtenAt = range.start
        var lastEmitNanos = 0L
        val startedAtNanos = System.nanoTime()

        wifiLock.acquire()
        return try {
            val streamChunk: (writeBytes: (ByteArray, Int) -> Unit) -> Boolean = { writeBytes ->
                var ok = true
                while (remaining > 0L) {
                    if (session.cancelled.get() || !running.get()) {
                        sendJson(output, 499, "Client Closed", JSONObject().put("error", "Cancelled"), keepAlive = false)
                        ok = false
                        break
                    }
                    val toRead = minOf(remaining, buffer.size.toLong()).toInt()
                    val n = input.read(buffer, 0, toRead)
                    if (n <= 0) {
                        sendJson(output, 400, "Bad Request", JSONObject().put("error", "Stream ended early"), keepAlive = false)
                        emitProgress(sessionId, meta, "failed", writtenAt, 0.0, null, "Upload interrupted", null, null)
                        ok = false
                        break
                    }
                    // Single-pass inline SHA-256 hashing while streaming (never a second disk pass).
                    digest?.update(buffer, 0, n)
                    // Blocking write naturally propagates backpressure to TCP receive window.
                    writeBytes(buffer, n)
                    remaining -= n
                    writtenAt += n
                    session.lastActivityMs = System.currentTimeMillis()

                    val nowNanos = System.nanoTime()
                    // Strict monotonic throttle: at most 4 progress updates per second.
                    if (nowNanos - lastEmitNanos >= LocalDropSecurity.PROGRESS_INTERVAL_NANOS) {
                        lastEmitNanos = nowNanos
                        val elapsedSec = maxOf(0.05, (nowNanos - startedAtNanos) / 1_000_000_000.0)
                        val speed = (writtenAt - range.start) / elapsedSec
                        val eta = if (speed > 0) (meta.size - writtenAt) / speed else null
                        emitProgress(sessionId, meta, "receiving", writtenAt, speed, eta, null, null, null)
                    }
                }
                ok
            }

            // Use BufferedOutputStream for sequential full writes (faster than RandomAccessFile per chunk);
            // use RandomAccessFile only when resuming from a non-zero Range offset.
            val completedLoop = if (range.start == 0L) {
                BufferedOutputStream(FileOutputStream(partFile, false), bufferSize).use { out ->
                    val ok = streamChunk { buf, count -> out.write(buf, 0, count) }
                    if (ok) out.flush()
                    ok
                }
            } else {
                RandomAccessFile(partFile, "rw").use { raf ->
                    raf.seek(range.start)
                    streamChunk { buf, count -> raf.write(buf, 0, count) }
                }
            }

            if (!completedLoop) return false

            if (writtenAt >= meta.size) {
                val finalFile = if (!meta.relativePath.isNullOrBlank() && meta.relativePath.contains('/')) {
                    val topFolder = meta.relativePath.substringBefore('/')
                    val subPath = meta.relativePath.substringAfter('/')
                    val folderKey = meta.folderId ?: topFolder
                    val rootDir = session.folderRoots.getOrPut(folderKey) {
                        LocalDropSecurity.resolveUniqueFolderDir(saveDir, topFolder)
                    }
                    LocalDropSecurity.resolveConfinedNestedFile(rootDir, subPath, meta.name)
                } else {
                    LocalDropSecurity.resolveUniqueFile(saveDir, meta.name)
                }

                if (!partFile.renameTo(finalFile)) {
                    partFile.copyTo(finalFile, overwrite = false)
                    partFile.delete()
                }
                session.partFiles.remove(fileId)
                val sha256Hex = digest?.digest()?.let { LocalDropSecurity.bytesToHex(it) }
                emitProgress(sessionId, meta, "completed", meta.size, 0.0, 0.0, null, finalFile.absolutePath, sha256Hex)

                val body = JSONObject()
                    .put("ok", true)
                    .put("savedName", finalFile.name)
                    .put("bytesReceived", writtenAt)
                if (sha256Hex != null) {
                    body.put("sha256", sha256Hex)
                }
                sendJson(output, 200, "OK", body, keepAlive = keepAlive)
                true
            } else {
                emitProgress(sessionId, meta, "paused", writtenAt, 0.0, null, null, null, null)
                sendJson(
                    output,
                    206,
                    "Partial Content",
                    JSONObject()
                        .put("ok", true)
                        .put("bytesReceived", writtenAt),
                    keepAlive = keepAlive
                )
                true
            }
        } catch (e: Exception) {
            emitProgress(sessionId, meta, "failed", writtenAt, 0.0, null, e.message ?: "Write failed", null, null)
            sendJson(output, 500, "Internal Server Error", JSONObject().put("error", "Failed to save file"), keepAlive = false)
            false
        } finally {
            wifiLock.release()
        }
    }

    private fun handleCancel(
        sessionId: String,
        headers: Map<String, String>,
        output: BufferedOutputStream,
        keepAlive: Boolean
    ): Boolean {
        val session = sessions[sessionId]
        if (session == null) {
            sendJson(output, 404, "Not Found", JSONObject().put("error", "Session not found"), keepAlive = keepAlive)
            return true
        }
        val providedToken = LocalDropSecurity.extractToken(headers)
        if (!LocalDropSecurity.constantTimeEquals(session.token, providedToken)) {
            sendJson(output, 401, "Unauthorized", JSONObject().put("error", "Invalid session token"), keepAlive = false)
            return false
        }
        session.cancelled.set(true)
        cleanupSessionParts(session)
        session.files.values.forEach { meta ->
            emitProgress(sessionId, meta, "cancelled", 0L, 0.0, null, "Cancelled by sender", null, null)
        }
        sessions.remove(sessionId)
        sendJson(output, 200, "OK", JSONObject().put("ok", true), keepAlive = keepAlive)
        return true
    }

    private fun cleanupSessionParts(session: IncomingSession) {
        val baseDir = saveDirProvider().canonicalPath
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
        sha256: String?
    ) {
        onProgress(
            mapOf(
                "sessionId" to sessionId,
                "fileId" to meta.id,
                "fileName" to meta.name,
                "direction" to "received",
                "status" to status,
                "transferredBytes" to transferred.toDouble(),
                "totalBytes" to meta.size.toDouble(),
                "speedBytesPerSec" to speedBps,
                "etaSeconds" to etaSeconds,
                "errorMessage" to errorMessage,
                "savedPath" to savedPath,
                "sha256" to sha256
            )
        )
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
    }
}
