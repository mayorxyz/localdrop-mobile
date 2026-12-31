package expo.modules.localdropnative

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.StatFs
import android.provider.MediaStore
import java.io.File
import java.io.IOException

data class LocalDropSavedFile(
    val displayPath: String,
    val displayName: String
)

/**
 * Saves completed incoming files into the user-visible folder selected in Settings.
 *
 * Android 10+ enforces scoped storage, so direct File writes to public Downloads/Documents
 * fail even when the folder exists. Files are therefore streamed into a private cache part
 * file and published atomically through MediaStore on API 29+. API 26-28 falls back to
 * public external storage when writable, otherwise to the app's external files directory.
 */
class LocalDropStorage(private val context: Context) {
    private val allowedFolders = setOf("downloads", "documents", "movies", "pictures")

    fun normalizeFolderKey(folderKey: String?): String =
        if (folderKey != null && folderKey in allowedFolders) folderKey else "downloads"

    fun partsDir(): File = File(context.cacheDir, "localdrop_parts").apply { mkdirs() }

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
        folderKey: String,
        relativePath: String?,
        fileName: String,
        mimeType: String,
        partFile: File
    ): LocalDropSavedFile {
        if (!partFile.exists()) {
            throw IOException("Temporary file is missing")
        }
        val safeFolder = normalizeFolderKey(folderKey)
        val safeRelative = if (!relativePath.isNullOrBlank()) {
            LocalDropSecurity.sanitizeRelativePath(relativePath)
        } else {
            ""
        }
        val safeName = LocalDropSecurity.sanitizeFileName(fileName)
        val safeMime = mimeType.trim().take(128).ifEmpty { "application/octet-stream" }

        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            publishToMediaStore(safeFolder, safeRelative, safeName, safeMime, partFile)
        } else {
            publishLegacy(safeFolder, safeRelative, safeName, partFile)
        }
    }

    private fun collectionFor(folderKey: String): Uri {
        val primary = MediaStore.VOLUME_EXTERNAL_PRIMARY
        return when (folderKey) {
            "pictures" -> MediaStore.Images.Media.getContentUri(primary)
            "movies" -> MediaStore.Video.Media.getContentUri(primary)
            "documents" -> MediaStore.Files.getContentUri(primary)
            else -> MediaStore.Downloads.getContentUri(primary)
        }
    }

    private fun publicBaseFor(folderKey: String): String = when (folderKey) {
        "documents" -> Environment.DIRECTORY_DOCUMENTS
        "movies" -> Environment.DIRECTORY_MOVIES
        "pictures" -> Environment.DIRECTORY_PICTURES
        else -> Environment.DIRECTORY_DOWNLOADS
    }

    private fun publishToMediaStore(
        folderKey: String,
        safeRelative: String,
        safeName: String,
        mimeType: String,
        partFile: File
    ): LocalDropSavedFile {
        val baseDir = publicBaseFor(folderKey)
        val relativeDir = buildRelativeDir(baseDir, safeRelative)
        val collection = collectionFor(folderKey)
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
            return LocalDropSavedFile(displayPath = displayPath, displayName = uniqueName)
        } catch (e: Exception) {
            runCatching { resolver.delete(itemUri, null, null) }
            throw e
        }
    }

    private fun buildRelativeDir(baseDir: String, safeRelative: String): String {
        val parts = mutableListOf(baseDir, "LocalDrop")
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
        folderKey: String,
        safeRelative: String,
        safeName: String,
        partFile: File
    ): LocalDropSavedFile {
        val baseDir = try {
            File(Environment.getExternalStoragePublicDirectory(publicBaseFor(folderKey)), "LocalDrop")
        } catch (_: Exception) {
            fallbackLegacyBase(folderKey)
        }
        val targetBase = if (canWriteLegacy(baseDir)) baseDir else fallbackLegacyBase(folderKey)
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
            displayName = finalFile.name
        )
    }

    private fun fallbackLegacyBase(folderKey: String): File {
        val extType = when (folderKey) {
            "documents" -> Environment.DIRECTORY_DOCUMENTS
            "movies" -> Environment.DIRECTORY_MOVIES
            "pictures" -> Environment.DIRECTORY_PICTURES
            else -> Environment.DIRECTORY_DOWNLOADS
        }
        val root = context.getExternalFilesDir(extType) ?: context.filesDir
        return File(root, "LocalDrop")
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
