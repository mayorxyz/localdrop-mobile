package expo.modules.localdropnative

import android.util.Log
import java.util.concurrent.ConcurrentHashMap

data class NativeFileSnapshot(
    val id: String,
    val name: String,
    val size: Long,
    val mimeType: String,
    val category: String,
    val kind: String? = null,
    val folderId: String? = null,
    val relativePath: String? = null
)

data class NativeFileProgressState(
    @Volatile var status: String = "queued",
    @Volatile var transferredBytes: Long = 0L,
    @Volatile var speedBytesPerSec: Double = 0.0,
    @Volatile var etaSeconds: Double? = null,
    @Volatile var savedPath: String? = null,
    @Volatile var savedUri: String? = null,
    @Volatile var sha256: String? = null,
    @Volatile var errorMessage: String? = null,
    @Volatile var updatedAtMs: Long = System.currentTimeMillis()
)

data class NativeFolderSnapshot(
    val id: String,
    val name: String,
    val fileCount: Int,
    val totalSize: Long
)

data class NativeTransferSessionSnapshot(
    val sessionId: String,
    val token: String,
    val direction: String,
    val peerId: String,
    val peerName: String,
    val peerType: String,
    val peerIp: String,
    val peerPort: Int,
    val files: List<NativeFileSnapshot>,
    val folders: List<NativeFolderSnapshot>,
    val startedAtMs: Long = System.currentTimeMillis(),
    @Volatile var updatedAtMs: Long = System.currentTimeMillis(),
    val fileStates: ConcurrentHashMap<String, NativeFileProgressState> = ConcurrentHashMap()
)

/**
 * Process-wide thread-safe registry of active and recent transfer sessions.
 * Survives React UI reloads / Activity recreation inside the same Android process
 * so the UI can rehydrate current transfers without restarting or duplicating them.
 */
object LocalDropTransferRegistry {
    private const val MAX_FINISHED_SESSIONS = 40
    private val sessions = ConcurrentHashMap<String, NativeTransferSessionSnapshot>()

    @Volatile
    private var lastUiErrorLog: Map<String, Any?>? = null

    fun recordUiError(source: String, message: String, stack: String?) {
        Log.e("LocalDropUI", "[$source] $message\n${stack.orEmpty()}")
        lastUiErrorLog = mapOf(
            "source" to source,
            "message" to message,
            "stack" to stack,
            "timestampMs" to System.currentTimeMillis().toDouble()
        )
    }

    fun registerSession(
        sessionId: String,
        token: String,
        direction: String,
        peerId: String,
        peerName: String,
        peerType: String,
        peerIp: String,
        peerPort: Int,
        files: List<NativeFileSnapshot>,
        folders: List<NativeFolderSnapshot> = emptyList(),
        initialStatus: String = if (direction == "sent") "sending" else "receiving"
    ) {
        if (sessionId.isBlank()) return
        val nonTextFiles = files.filter { it.kind != "text" }
        if (nonTextFiles.isEmpty()) return

        val now = System.currentTimeMillis()
        val existing = sessions[sessionId]
        if (existing != null) {
            existing.updatedAtMs = now
            return
        }

        val stateMap = ConcurrentHashMap<String, NativeFileProgressState>()
        for (f in nonTextFiles) {
            stateMap[f.id] = NativeFileProgressState(
                status = initialStatus,
                transferredBytes = 0L,
                speedBytesPerSec = 0.0,
                etaSeconds = null,
                updatedAtMs = now
            )
        }

        sessions[sessionId] = NativeTransferSessionSnapshot(
            sessionId = sessionId,
            token = token,
            direction = direction,
            peerId = peerId.ifBlank { "peer-$peerIp" },
            peerName = peerName.ifBlank { "Nearby device" },
            peerType = peerType.ifBlank { "phone" },
            peerIp = peerIp,
            peerPort = peerPort,
            files = nonTextFiles,
            folders = folders,
            startedAtMs = now,
            updatedAtMs = now,
            fileStates = stateMap
        )
        pruneFinishedSessionsLocked()
    }

    fun updateFileProgress(
        sessionId: String,
        fileId: String,
        fileName: String? = null,
        totalBytes: Long = 0L,
        direction: String = "sent",
        status: String,
        transferredBytes: Long,
        speedBytesPerSec: Double,
        etaSeconds: Double?,
        errorMessage: String? = null,
        savedPath: String? = null,
        savedUri: String? = null,
        sha256: String? = null
    ) {
        if (sessionId.isBlank() || fileId.isBlank()) return
        val now = System.currentTimeMillis()
        val session = sessions[sessionId]
        if (session == null) {
            if (fileName.isNullOrBlank()) return
            val created = NativeTransferSessionSnapshot(
                sessionId = sessionId,
                token = "",
                direction = direction,
                peerId = "peer",
                peerName = "Nearby device",
                peerType = "phone",
                peerIp = "0.0.0.0",
                peerPort = LocalDropDiscovery.HTTP_PORT,
                files = listOf(
                    NativeFileSnapshot(
                        id = fileId,
                        name = fileName,
                        size = maxOf(0L, totalBytes),
                        mimeType = "application/octet-stream",
                        category = "other",
                        kind = "file"
                    )
                ),
                folders = emptyList(),
                startedAtMs = now,
                updatedAtMs = now
            )
            sessions.putIfAbsent(sessionId, created)
        }
        val activeSession = sessions[sessionId] ?: return
        activeSession.updatedAtMs = now

        val st = activeSession.fileStates.computeIfAbsent(fileId) { NativeFileProgressState() }
        // Keep terminal cancelled/completed immutable once reached unless completing cleanly.
        if (st.status == "cancelled" && status != "completed") return
        if (st.status == "completed" && status != "completed") return

        st.status = status
        st.transferredBytes = maxOf(st.transferredBytes, maxOf(0L, transferredBytes))
        st.speedBytesPerSec = if (speedBytesPerSec.isFinite() && speedBytesPerSec >= 0.0) speedBytesPerSec else 0.0
        st.etaSeconds = etaSeconds?.takeIf { it.isFinite() && it >= 0.0 }
        if (!errorMessage.isNullOrBlank()) {
            st.errorMessage = errorMessage
        } else if (status == "completed" || status == "sending" || status == "receiving") {
            st.errorMessage = null
        }
        if (!savedPath.isNullOrBlank()) st.savedPath = savedPath
        if (!savedUri.isNullOrBlank()) st.savedUri = savedUri
        if (!sha256.isNullOrBlank()) st.sha256 = sha256
        st.updatedAtMs = now

        if (isSessionTerminal(activeSession)) {
            pruneFinishedSessionsLocked()
        }
    }

    fun markFileCancelled(sessionId: String, fileId: String, message: String = "Cancelled") {
        val session = sessions[sessionId] ?: return
        val now = System.currentTimeMillis()
        session.updatedAtMs = now
        val st = session.fileStates.computeIfAbsent(fileId) { NativeFileProgressState() }
        if (st.status == "completed") return
        st.status = "cancelled"
        st.speedBytesPerSec = 0.0
        st.etaSeconds = null
        st.errorMessage = message
        st.updatedAtMs = now
        pruneFinishedSessionsLocked()
    }

    fun markSessionCancelled(sessionId: String, message: String = "Cancelled") {
        val session = sessions[sessionId] ?: return
        val now = System.currentTimeMillis()
        session.updatedAtMs = now
        for (file in session.files) {
            val st = session.fileStates.computeIfAbsent(file.id) { NativeFileProgressState() }
            if (st.status == "completed") continue
            st.status = "cancelled"
            st.speedBytesPerSec = 0.0
            st.etaSeconds = null
            st.errorMessage = message
            st.updatedAtMs = now
        }
        pruneFinishedSessionsLocked()
    }

    fun markSessionFailed(sessionId: String, message: String) {
        val session = sessions[sessionId] ?: return
        val now = System.currentTimeMillis()
        session.updatedAtMs = now
        for (file in session.files) {
            val st = session.fileStates.computeIfAbsent(file.id) { NativeFileProgressState() }
            if (st.status == "completed" || st.status == "cancelled") continue
            st.status = "failed"
            st.speedBytesPerSec = 0.0
            st.etaSeconds = null
            st.errorMessage = message
            st.updatedAtMs = now
        }
        pruneFinishedSessionsLocked()
    }

    fun snapshotList(): List<Map<String, Any?>> {
        val ordered = sessions.values.sortedByDescending { it.startedAtMs }
        return ordered.map { s ->
            val fileStatesMap = LinkedHashMap<String, Map<String, Any?>>(s.fileStates.size)
            for ((fileId, st) in s.fileStates) {
                fileStatesMap[fileId] = mapOf(
                    "status" to st.status,
                    "transferredBytes" to st.transferredBytes.toDouble(),
                    "speedBytesPerSec" to st.speedBytesPerSec,
                    "etaSeconds" to st.etaSeconds,
                    "savedPath" to st.savedPath,
                    "savedUri" to st.savedUri,
                    "sha256" to st.sha256,
                    "errorMessage" to st.errorMessage
                )
            }
            mapOf(
                "sessionId" to s.sessionId,
                "token" to s.token,
                "direction" to s.direction,
                "peer" to mapOf(
                    "id" to s.peerId,
                    "name" to s.peerName,
                    "type" to s.peerType,
                    "ip" to s.peerIp,
                    "port" to s.peerPort
                ),
                "files" to s.files.map { f ->
                    mapOf(
                        "id" to f.id,
                        "name" to f.name,
                        "size" to f.size.toDouble(),
                        "mimeType" to f.mimeType,
                        "category" to f.category,
                        "kind" to f.kind,
                        "folderId" to f.folderId,
                        "relativePath" to f.relativePath
                    )
                },
                "folders" to s.folders.map { fld ->
                    mapOf(
                        "id" to fld.id,
                        "name" to fld.name,
                        "fileCount" to fld.fileCount,
                        "totalSize" to fld.totalSize.toDouble()
                    )
                },
                "fileStates" to fileStatesMap,
                "startedAtMs" to s.startedAtMs.toDouble()
            )
        }
    }

    private fun isSessionTerminal(session: NativeTransferSessionSnapshot): Boolean {
        if (session.files.isEmpty()) return true
        return session.files.all { f ->
            val st = session.fileStates[f.id]?.status ?: "queued"
            st == "completed" || st == "failed" || st == "cancelled"
        }
    }

    private fun pruneFinishedSessionsLocked() {
        val finished = sessions.values
            .filter { isSessionTerminal(it) }
            .sortedByDescending { it.updatedAtMs }
        if (finished.size <= MAX_FINISHED_SESSIONS) return
        for (old in finished.drop(MAX_FINISHED_SESSIONS)) {
            sessions.remove(old.sessionId)
        }
    }
}
