package expo.modules.localdropnative

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.StatFs
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.MediaStore
import androidx.annotation.RequiresApi
import java.io.File
import java.io.IOException

data class LocalDropSaveLocation(
    val mode: String, // "default" or "saf"
    val label: String,
    val displayPath: String,
    val treeUri: String? = null,
    val fellBack: Boolean = false,
    val fallbackMessage: String? = null
) {
    fun toMap(): Map<String, Any?> = mapOf(
        "mode" to mode,
        "label" to label,
        "displayPath" to displayPath,
        "treeUri" to treeUri,
        "fellBack" to fellBack,
        "fallbackMessage" to fallbackMessage
    )
}

data class LocalDropSavedFile(
    val displayPath: String,
    val displayName: String,
    val contentUri: String? = null,
    val fallbackLocation: LocalDropSaveLocation? = null
)

/**
 * Saves completed incoming files without requesting MANAGE_EXTERNAL_STORAGE (all-files access).
 *
 * - Default location: Download/LocalDrop (reused if it already exists)
 *   - API 29+: MediaStore.Downloads with RELATIVE_PATH = "Download/LocalDrop/"
 *   - API 26-28: public Downloads/LocalDrop when writable, else app external Downloads/LocalDrop
 * - Custom location: user-picked Storage Access Framework (SAF) tree URI with persisted
 *   read/write permission. Never moves existing files when changed.
 * - Fallback: if a chosen SAF folder becomes unavailable (deleted, unmounted, permission revoked),
 *   falls back cleanly to Download/LocalDrop and reports it to the user.
 */
class LocalDropStorage(private val context: Context) {
    private val prefs by lazy {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    companion object {
        private const val PREFS_NAME = "localdrop_storage"
        private const val KEY_MODE = "save_mode"
        private const val KEY_TREE_URI = "save_tree_uri"
        private const val KEY_LABEL = "save_label"
        private const val KEY_DISPLAY_PATH = "save_display_path"

        private const val MODE_DEFAULT = "default"
        private const val MODE_SAF = "saf"
        private const val FOLDER_NAME = "LocalDrop"
        private const val DEFAULT_LABEL = "Downloads / LocalDrop"
        private const val DEFAULT_DISPLAY_PATH = "Download/LocalDrop"
        private const val FALLBACK_MESSAGE =
            "Selected save folder is unavailable. Switched back to Downloads/LocalDrop."
    }

    fun partsDir(): File = File(context.cacheDir, "localdrop_parts").apply { mkdirs() }

    /**
     * Best-effort creation/reuse of Download/LocalDrop on first launch without requesting
     * all-files access. On API 29+, MediaStore also creates/reuses Download/LocalDrop
     * automatically when files are published there.
     */
    fun ensureDefaultFolder(): LocalDropSaveLocation {
        runCatching {
            val downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
            val localDropDir = File(downloads, FOLDER_NAME)
            if (!localDropDir.exists()) {
                localDropDir.mkdirs()
            }
        }
        return LocalDropSaveLocation(
            mode = MODE_DEFAULT,
            label = DEFAULT_LABEL,
            displayPath = DEFAULT_DISPLAY_PATH,
            treeUri = null
        )
    }

    /**
     * Returns the current active save location. Validates any persisted SAF folder and
     * falls back to Download/LocalDrop if it is no longer reachable or writable.
     */
    fun getSaveLocation(): LocalDropSaveLocation {
        ensureDefaultFolder()
        val mode = prefs.getString(KEY_MODE, MODE_DEFAULT) ?: MODE_DEFAULT
        val rawUri = prefs.getString(KEY_TREE_URI, null)
        if (mode != MODE_SAF || rawUri.isNullOrBlank()) {
            return defaultLocation()
        }

        val treeUri = runCatching { Uri.parse(rawUri) }.getOrNull()
        if (treeUri == null || !isSafTreeAvailable(treeUri)) {
            clearPersistedSaf(treeUri)
            return defaultLocation(fellBack = true, fallbackMessage = FALLBACK_MESSAGE)
        }

        val fallbackLabel = formatTreeLabel(treeUri)
        val label = prefs.getString(KEY_LABEL, null)?.takeIf { it.isNotBlank() } ?: fallbackLabel
        val displayPath = prefs.getString(KEY_DISPLAY_PATH, null)?.takeIf { it.isNotBlank() } ?: label
        return LocalDropSaveLocation(
            mode = MODE_SAF,
            label = label,
            displayPath = displayPath,
            treeUri = rawUri
        )
    }

    /**
     * Saves a user-chosen SAF directory URI across restarts without moving old files.
     */
    fun setCustomTreeUri(rawUri: String): LocalDropSaveLocation {
        val trimmed = rawUri.trim()
        require(trimmed.isNotEmpty()) { "Invalid folder URI" }
        val treeUri = Uri.parse(trimmed)

        val previousRaw = prefs.getString(KEY_TREE_URI, null)
        val previousUri = previousRaw?.let { runCatching { Uri.parse(it) }.getOrNull() }

        // Ensure read+write permission is persisted when granted by the system picker.
        runCatching {
            val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            context.contentResolver.takePersistableUriPermission(treeUri, flags)
        }

        if (!isSafTreeAvailable(treeUri)) {
            throw IOException("Selected folder is not writable")
        }

        val label = formatTreeLabel(treeUri)
        val displayPath = label

        if (previousUri != null && previousUri != treeUri) {
            runCatching {
                val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                context.contentResolver.releasePersistableUriPermission(previousUri, flags)
            }
        }

        prefs.edit()
            .putString(KEY_MODE, MODE_SAF)
            .putString(KEY_TREE_URI, treeUri.toString())
            .putString(KEY_LABEL, label)
            .putString(KEY_DISPLAY_PATH, displayPath)
            .apply()

        return LocalDropSaveLocation(
            mode = MODE_SAF,
            label = label,
            displayPath = displayPath,
            treeUri = treeUri.toString()
        )
    }

    /**
     * Resets the save location back to Download/LocalDrop without moving existing files.
     */
    fun resetToDefault(): LocalDropSaveLocation {
        val previousRaw = prefs.getString(KEY_TREE_URI, null)
        val previousUri = previousRaw?.let { runCatching { Uri.parse(it) }.getOrNull() }
        clearPersistedSaf(previousUri)
        return ensureDefaultFolder()
    }

    fun freeSpaceCheckDir(): File = try {
        Environment.getExternalStorageDirectory()
    } catch (_: Exception) {
        context.cacheDir
    }

    fun availableBytes(): Long = try {
        StatFs(freeSpaceCheckDir().path).availableBytes
    } catch (_: Exception) {
        0L
    }

    fun hasEnoughFreeSpace(requiredBytes: Long): Boolean {
        return try {
            StatFs(freeSpaceCheckDir().path).availableBytes >
                requiredBytes + LocalDropSecurity.FREE_SPACE_BUFFER_BYTES
        } catch (_: Exception) {
            false
        }
    }

    fun publishPart(
        relativePath: String?,
        fileName: String,
        mimeType: String,
        partFile: File
    ): LocalDropSavedFile {
        if (!partFile.exists()) {
            throw IOException("Temporary file is missing")
        }
        val safeRelative = if (!relativePath.isNullOrBlank()) {
            LocalDropSecurity.sanitizeRelativePath(relativePath)
        } else {
            ""
        }
        val safeName = LocalDropSecurity.sanitizeFileName(fileName)
        val safeMime = mimeType.trim().take(128).ifEmpty { "application/octet-stream" }

        val current = getSaveLocation()
        var fallbackNotice: LocalDropSaveLocation? = if (current.fellBack) current else null

        if (current.mode == MODE_SAF && !current.treeUri.isNullOrBlank()) {
            val treeUri = runCatching { Uri.parse(current.treeUri) }.getOrNull()
            if (treeUri != null) {
                val safResult = runCatching {
                    publishToSaf(treeUri, current.label, safeRelative, safeName, safeMime, partFile)
                }.getOrNull()
                if (safResult != null) {
                    return safResult
                }
            }
            // Custom folder became unavailable mid-session: reset and fall back to Download/LocalDrop.
            clearPersistedSaf(treeUri)
            fallbackNotice = defaultLocation(fellBack = true, fallbackMessage = FALLBACK_MESSAGE)
        }

        val saved = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            publishToMediaStore(safeRelative, safeName, safeMime, partFile)
        } else {
            publishLegacy(safeRelative, safeName, partFile)
        }
        return if (fallbackNotice != null) {
            saved.copy(fallbackLocation = fallbackNotice)
        } else {
            saved
        }
    }

    private fun defaultLocation(
        fellBack: Boolean = false,
        fallbackMessage: String? = null
    ): LocalDropSaveLocation = LocalDropSaveLocation(
        mode = MODE_DEFAULT,
        label = DEFAULT_LABEL,
        displayPath = DEFAULT_DISPLAY_PATH,
        treeUri = null,
        fellBack = fellBack,
        fallbackMessage = fallbackMessage
    )

    private fun clearPersistedSaf(previousUri: Uri?) {
        if (previousUri != null) {
            runCatching {
                val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                context.contentResolver.releasePersistableUriPermission(previousUri, flags)
            }
        }
        prefs.edit()
            .putString(KEY_MODE, MODE_DEFAULT)
            .remove(KEY_TREE_URI)
            .remove(KEY_LABEL)
            .remove(KEY_DISPLAY_PATH)
            .apply()
    }

    private fun isSafTreeAvailable(treeUri: Uri): Boolean {
        return try {
            val resolver = context.contentResolver
            val hasPerm = resolver.persistedUriPermissions.any { perm ->
                perm.uri == treeUri && perm.isWritePermission
            }
            if (!hasPerm) return false

            val treeDocId = DocumentsContract.getTreeDocumentId(treeUri)
            val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId)
            val projection = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_MIME_TYPE)
            resolver.query(docUri, projection, null, null, null)?.use { cursor ->
                if (!cursor.moveToFirst()) return false
                val mimeIdx = cursor.getColumnIndex(Document.COLUMN_MIME_TYPE)
                val mime = if (mimeIdx >= 0) cursor.getString(mimeIdx) else null
                mime == Document.MIME_TYPE_DIR
            } ?: false
        } catch (_: Exception) {
            false
        }
    }

    private fun formatTreeLabel(treeUri: Uri): String {
        val treeDocId = runCatching { DocumentsContract.getTreeDocumentId(treeUri) }.getOrNull().orEmpty()
        val authority = treeUri.authority.orEmpty()
        if (authority == "com.android.externalstorage.documents" && treeDocId.contains(':')) {
            val volume = treeDocId.substringBefore(':')
            val relPath = treeDocId.substringAfter(':').trim('/')
            return when {
                volume.equals("primary", ignoreCase = true) && relPath.isEmpty() -> "Internal storage"
                volume.equals("primary", ignoreCase = true) -> relPath.replace("/", " / ")
                relPath.isEmpty() -> "Storage ($volume)"
                else -> "SD card / ${relPath.replace("/", " / ")}"
            }
        }
        val queriedName = runCatching {
            val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId)
            context.contentResolver.query(
                docUri,
                arrayOf(Document.COLUMN_DISPLAY_NAME),
                null,
                null,
                null
            )?.use { cursor ->
                if (cursor.moveToFirst()) cursor.getString(0) else null
            }
        }.getOrNull()
        return queriedName?.trim()?.takeIf { it.isNotEmpty() } ?: "Selected folder"
    }

    private fun publishToSaf(
        treeUri: Uri,
        label: String,
        safeRelative: String,
        safeName: String,
        mimeType: String,
        partFile: File
    ): LocalDropSavedFile {
        if (!isSafTreeAvailable(treeUri)) {
            throw IOException("Selected folder is unavailable")
        }
        val resolver = context.contentResolver
        var currentDocId = DocumentsContract.getTreeDocumentId(treeUri)
        var currentDirUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, currentDocId)

        val relSegments = if (safeRelative.isNotEmpty()) {
            val parts = safeRelative.split('/').filter { it.isNotEmpty() }
            if (parts.size > 1) parts.dropLast(1) else emptyList()
        } else {
            emptyList()
        }

        for (rawSegment in relSegments) {
            val segment = LocalDropSecurity.sanitizeFileName(rawSegment)
            val existingChild = findChildDirectory(treeUri, currentDocId, segment)
            if (existingChild != null) {
                currentDocId = existingChild
                currentDirUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, currentDocId)
            } else {
                val createdDirUri = DocumentsContract.createDocument(
                    resolver,
                    currentDirUri,
                    Document.MIME_TYPE_DIR,
                    segment
                ) ?: throw IOException("Could not create subfolder")
                currentDocId = DocumentsContract.getDocumentId(createdDirUri)
                currentDirUri = createdDirUri
            }
        }

        val uniqueName = resolveUniqueSafName(treeUri, currentDocId, safeName)
        val itemUri = DocumentsContract.createDocument(resolver, currentDirUri, mimeType, uniqueName)
            ?: throw IOException("Could not create destination file")

        try {
            resolver.openOutputStream(itemUri, "w")?.use { out ->
                partFile.inputStream().use { input ->
                    input.copyTo(out, LocalDropSecurity.MIN_STREAM_BUFFER_BYTES)
                }
            } ?: throw IOException("Could not open destination file")

            if (!partFile.delete()) {
                partFile.deleteOnExit()
            }
            val displayPath = if (relSegments.isNotEmpty()) {
                "$label / ${relSegments.joinToString(" / ")} / $uniqueName"
            } else {
                "$label / $uniqueName"
            }
            return LocalDropSavedFile(
                displayPath = displayPath,
                displayName = uniqueName,
                contentUri = itemUri.toString()
            )
        } catch (e: Exception) {
            runCatching { DocumentsContract.deleteDocument(resolver, itemUri) }
            throw e
        }
    }

    private fun findChildDirectory(treeUri: Uri, parentDocId: String, name: String): String? {
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
        val projection = arrayOf(
            Document.COLUMN_DOCUMENT_ID,
            Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE
        )
        return try {
            context.contentResolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
                while (cursor.moveToNext()) {
                    val docId = cursor.getString(0) ?: continue
                    val displayName = cursor.getString(1) ?: continue
                    val mime = cursor.getString(2) ?: continue
                    if (mime == Document.MIME_TYPE_DIR && displayName.equals(name, ignoreCase = true)) {
                        return docId
                    }
                }
                null
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun resolveUniqueSafName(treeUri: Uri, parentDocId: String, safeName: String): String {
        val existingLower = HashSet<String>()
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
        val projection = arrayOf(Document.COLUMN_DISPLAY_NAME)
        runCatching {
            context.contentResolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
                while (cursor.moveToNext()) {
                    cursor.getString(0)?.lowercase()?.let { existingLower.add(it) }
                }
            }
        }

        if (safeName.lowercase() !in existingLower) return safeName
        val dotIdx = safeName.lastIndexOf('.')
        val stem = if (dotIdx > 0) safeName.substring(0, dotIdx) else safeName
        val ext = if (dotIdx > 0) safeName.substring(dotIdx) else ""
        var counter = 1
        while (counter < 10_000) {
            val candidate = "$stem ($counter)$ext".take(200)
            if (candidate.lowercase() !in existingLower) return candidate
            counter++
        }
        return "${stem}_${System.currentTimeMillis()}$ext".take(200)
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun publishToMediaStore(
        safeRelative: String,
        safeName: String,
        mimeType: String,
        partFile: File
    ): LocalDropSavedFile {
        ensureDefaultFolder()
        val relativeDir = buildRelativeDir(Environment.DIRECTORY_DOWNLOADS, safeRelative)
        val collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        val resolver = context.contentResolver
        val uniqueName = resolveUniqueMediaStoreName(collection, relativeDir, safeName)

        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, uniqueName)
            put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
            put(MediaStore.MediaColumns.RELATIVE_PATH, relativeDir)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val itemUri = resolver.insert(collection, values)
            ?: throw IOException("Could not create destination file")

        try {
            resolver.openOutputStream(itemUri)?.use { out ->
                partFile.inputStream().use { input ->
                    input.copyTo(out, LocalDropSecurity.MIN_STREAM_BUFFER_BYTES)
                }
            } ?: throw IOException("Could not open destination file")

            val completed = ContentValues().apply {
                put(MediaStore.MediaColumns.IS_PENDING, 0)
            }
            resolver.update(itemUri, completed, null, null)
            if (!partFile.delete()) {
                partFile.deleteOnExit()
            }
            val displayPath = "/storage/emulated/0/$relativeDir$uniqueName"
            return LocalDropSavedFile(
                displayPath = displayPath,
                displayName = uniqueName,
                contentUri = itemUri.toString()
            )
        } catch (e: Exception) {
            runCatching { resolver.delete(itemUri, null, null) }
            throw e
        }
    }

    private fun buildRelativeDir(baseDir: String, safeRelative: String): String {
        val parts = mutableListOf(baseDir, FOLDER_NAME)
        if (safeRelative.isNotEmpty()) {
            val segments = safeRelative.split('/').filter { it.isNotEmpty() }
            // Relative paths include the file name as their final segment; only
            // nested paths contribute parent folders.
            val dirSegments = if (segments.size > 1) segments.dropLast(1) else emptyList()
            parts.addAll(dirSegments)
        }
        return parts.joinToString("/") + "/"
    }

    private fun resolveUniqueMediaStoreName(
        collection: Uri,
        relativeDir: String,
        safeName: String
    ): String {
        val resolver = context.contentResolver
        fun exists(candidate: String): Boolean {
            val projection = arrayOf(MediaStore.MediaColumns._ID)
            val selection =
                "${MediaStore.MediaColumns.RELATIVE_PATH}=? AND ${MediaStore.MediaColumns.DISPLAY_NAME}=?"
            return try {
                resolver.query(
                    collection,
                    projection,
                    selection,
                    arrayOf(relativeDir, candidate),
                    null
                )?.use { cursor -> cursor.moveToFirst() } ?: false
            } catch (_: Exception) {
                false
            }
        }

        if (!exists(safeName)) return safeName
        val dotIdx = safeName.lastIndexOf('.')
        val stem = if (dotIdx > 0) safeName.substring(0, dotIdx) else safeName
        val ext = if (dotIdx > 0) safeName.substring(dotIdx) else ""
        var counter = 1
        while (counter < 10_000) {
            val candidate = "$stem ($counter)$ext".take(200)
            if (!exists(candidate)) return candidate
            counter++
        }
        return "${stem}_${System.currentTimeMillis()}$ext".take(200)
    }

    private fun publishLegacy(
        safeRelative: String,
        safeName: String,
        partFile: File
    ): LocalDropSavedFile {
        val baseDir = try {
            File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), FOLDER_NAME)
        } catch (_: Exception) {
            fallbackLegacyBase()
        }
        val targetBase = if (canWriteLegacy(baseDir)) baseDir else fallbackLegacyBase()
        if (!targetBase.exists()) targetBase.mkdirs()

        val segments = safeRelative.split('/').filter { it.isNotEmpty() }
        val dirSegments = if (segments.size > 1) segments.dropLast(1) else emptyList()
        var targetDir = targetBase
        for (segment in dirSegments) {
            targetDir = File(targetDir, LocalDropSecurity.sanitizeFileName(segment))
        }
        if (!targetDir.exists()) targetDir.mkdirs()

        val finalFile = LocalDropSecurity.resolveUniqueFile(targetDir, safeName)
        if (!partFile.renameTo(finalFile)) {
            partFile.inputStream().use { input ->
                finalFile.outputStream().use { out ->
                    input.copyTo(out, LocalDropSecurity.MIN_STREAM_BUFFER_BYTES)
                }
            }
            partFile.delete()
        }
        return LocalDropSavedFile(
            displayPath = finalFile.absolutePath,
            displayName = finalFile.name,
            contentUri = Uri.fromFile(finalFile).toString()
        )
    }

    private fun fallbackLegacyBase(): File {
        val root = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir
        return File(root, FOLDER_NAME)
    }

    private fun canWriteLegacy(dir: File): Boolean {
        return try {
            if (!dir.exists()) dir.mkdirs()
            dir.isDirectory && dir.canWrite()
        } catch (_: Exception) {
            false
        }
    }
}
