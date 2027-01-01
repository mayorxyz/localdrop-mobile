package expo.modules.localdropnative

import android.content.ContentUris
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.util.Size
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.ArrayDeque
import java.util.Locale

/**
 * Queries Android MediaStore for images, videos, and audio using only the granular permissions
 * granted to the app, caches small JPEG thumbnails for fast scrolling, and recursively enumerates
 * SAF folder trees via DocumentsContract without extra library dependencies.
 */
class LocalDropMedia(private val context: Context) {

    companion object {
        private const val THUMB_SIZE_PX = 240
        private const val THUMB_QUALITY = 72
        private const val MAX_MEDIA_LIMIT = 400
        private const val MAX_FOLDER_FILES = 500
        private const val MAX_FOLDER_DEPTH = 10
        private const val THUMB_CACHE_MAX_AGE_MS = 60L * 60L * 1000L
        private const val THUMB_CACHE_MAX_FILES = 250
        private const val DURATION_COLUMN = "duration"
    }

    private data class DirNode(val docId: String, val relPrefix: String, val depth: Int)

    fun queryMedia(kind: String, limit: Int, offset: Int): List<Map<String, Any?>> {
        val safeLimit = limit.coerceIn(1, MAX_MEDIA_LIMIT)
        val safeOffset = offset.coerceAtLeast(0)
        val normalized = kind.trim().lowercase(Locale.ROOT)
        val resolver = context.contentResolver

        val collectionUri: Uri
        val projection: Array<String>
        val defaultMime: String
        val includeDuration: Boolean
        val includeAudioMeta: Boolean

        when (normalized) {
            "images" -> {
                collectionUri = MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                projection = arrayOf(
                    MediaStore.Images.Media._ID,
                    MediaStore.Images.Media.DISPLAY_NAME,
                    MediaStore.Images.Media.SIZE,
                    MediaStore.Images.Media.MIME_TYPE,
                    MediaStore.Images.Media.DATE_MODIFIED
                )
                defaultMime = "image/jpeg"
                includeDuration = false
                includeAudioMeta = false
            }
            "videos" -> {
                collectionUri = MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                projection = arrayOf(
                    MediaStore.Video.Media._ID,
                    MediaStore.Video.Media.DISPLAY_NAME,
                    MediaStore.Video.Media.SIZE,
                    MediaStore.Video.Media.MIME_TYPE,
                    MediaStore.Video.Media.DATE_MODIFIED,
                    MediaStore.Video.VideoColumns.DURATION
                )
                defaultMime = "video/mp4"
                includeDuration = true
                includeAudioMeta = false
            }
            "audio" -> {
                collectionUri = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
                projection = arrayOf(
                    MediaStore.Audio.Media._ID,
                    MediaStore.Audio.Media.DISPLAY_NAME,
                    MediaStore.Audio.Media.SIZE,
                    MediaStore.Audio.Media.MIME_TYPE,
                    MediaStore.Audio.Media.DATE_MODIFIED,
                    DURATION_COLUMN,
                    MediaStore.Audio.AudioColumns.ARTIST,
                    MediaStore.Audio.AudioColumns.ALBUM
                )
                defaultMime = "audio/mpeg"
                includeDuration = true
                includeAudioMeta = true
            }
            else -> throw IllegalArgumentException("Unsupported media kind: $kind")
        }

        val sortOrder = "${MediaStore.MediaColumns.DATE_MODIFIED} DESC"
        val items = mutableListOf<Map<String, Any?>>()

        resolver.query(collectionUri, projection, null, null, sortOrder)?.use { cursor ->
            val idIdx = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
            val nameIdx = cursor.getColumnIndex(MediaStore.MediaColumns.DISPLAY_NAME)
            val sizeIdx = cursor.getColumnIndex(MediaStore.MediaColumns.SIZE)
            val mimeIdx = cursor.getColumnIndex(MediaStore.MediaColumns.MIME_TYPE)
            val modifiedIdx = cursor.getColumnIndex(MediaStore.MediaColumns.DATE_MODIFIED)
            val durationIdx = if (includeDuration) {
                if (normalized == "videos") {
                    cursor.getColumnIndex(MediaStore.Video.VideoColumns.DURATION)
                } else {
                    cursor.getColumnIndex(DURATION_COLUMN)
                }
            } else {
                -1
            }
            val artistIdx = if (includeAudioMeta) {
                cursor.getColumnIndex(MediaStore.Audio.AudioColumns.ARTIST)
            } else {
                -1
            }
            val albumIdx = if (includeAudioMeta) {
                cursor.getColumnIndex(MediaStore.Audio.AudioColumns.ALBUM)
            } else {
                -1
            }

            var seen = 0
            while (cursor.moveToNext()) {
                val sizeBytes = if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                    cursor.getLong(sizeIdx).coerceAtLeast(0L)
                } else {
                    0L
                }
                if (sizeBytes <= 0L) continue

                if (seen < safeOffset) {
                    seen++
                    continue
                }
                if (items.size >= safeLimit) break

                val rowId = cursor.getLong(idIdx)
                val uri = ContentUris.withAppendedId(collectionUri, rowId)
                val rawName = if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                    cursor.getString(nameIdx)
                } else {
                    null
                }
                val fileName = LocalDropSecurity.sanitizeFileName(
                    rawName?.takeIf { it.isNotBlank() } ?: "${normalized}_$rowId"
                )
                val mimeType = (if (mimeIdx >= 0 && !cursor.isNull(mimeIdx)) {
                    cursor.getString(mimeIdx)
                } else {
                    null
                })?.takeIf { it.isNotBlank() } ?: defaultMime
                val modifiedSec = if (modifiedIdx >= 0 && !cursor.isNull(modifiedIdx)) {
                    cursor.getLong(modifiedIdx).coerceAtLeast(0L)
                } else {
                    0L
                }
                val durationMs = if (durationIdx >= 0 && !cursor.isNull(durationIdx)) {
                    cursor.getLong(durationIdx).coerceAtLeast(0L)
                } else {
                    0L
                }
                val artist = if (artistIdx >= 0 && !cursor.isNull(artistIdx)) {
                    cursor.getString(artistIdx)?.takeIf { it.isNotBlank() && it != "<unknown>" }
                } else {
                    null
                }
                val album = if (albumIdx >= 0 && !cursor.isNull(albumIdx)) {
                    cursor.getString(albumIdx)?.takeIf { it.isNotBlank() && it != "<unknown>" }
                } else {
                    null
                }

                items.add(
                    mapOf(
                        "id" to "${normalized}_$rowId",
                        "uriString" to uri.toString(),
                        "fileName" to fileName,
                        "size" to sizeBytes.toDouble(),
                        "mimeType" to mimeType,
                        "durationMs" to durationMs.toDouble(),
                        "dateModifiedMs" to (modifiedSec * 1000L).toDouble(),
                        "artist" to artist,
                        "album" to album
                    )
                )
                seen++
            }
        }

        return items
    }

    fun getMediaThumbnail(uriString: String, kind: String): String? {
        val cleanUri = uriString.trim()
        if (cleanUri.isEmpty()) return null
        val normalized = kind.trim().lowercase(Locale.ROOT)
        if (normalized != "images" && normalized != "videos") return null

        val thumbDir = File(context.cacheDir, "localdrop_thumbs").apply { mkdirs() }
        val key = sha256Hex("$normalized|$cleanUri")
        val targetFile = LocalDropSecurity.resolveConfinedFile(thumbDir, "$key.jpg")
        if (targetFile.exists() && targetFile.length() > 0L) {
            return Uri.fromFile(targetFile).toString()
        }

        pruneThumbnailCache(thumbDir)

        val uri = Uri.parse(cleanUri)
        val bitmap: Bitmap = try {
            loadBitmapThumbnail(uri, normalized) ?: return null
        } catch (e: Exception) {
            return null
        }

        var scaled: Bitmap? = null
        return try {
            val resized = scaleDownBitmap(bitmap, THUMB_SIZE_PX)
            scaled = resized
            val tmpFile = LocalDropSecurity.resolveConfinedFile(thumbDir, "$key.tmp")
            FileOutputStream(tmpFile).use { out ->
                resized.compress(Bitmap.CompressFormat.JPEG, THUMB_QUALITY, out)
                out.flush()
            }
            if (targetFile.exists()) targetFile.delete()
            if (!tmpFile.renameTo(targetFile)) {
                tmpFile.copyTo(targetFile, overwrite = true)
                tmpFile.delete()
            }
            Uri.fromFile(targetFile).toString()
        } catch (e: Exception) {
            null
        } finally {
            if (scaled != null && scaled !== bitmap && !scaled.isRecycled) {
                scaled.recycle()
            }
            if (!bitmap.isRecycled) {
                bitmap.recycle()
            }
        }
    }

    fun enumerateSafFolder(treeUriString: String): Map<String, Any?> {
        val cleanTree = treeUriString.trim()
        require(cleanTree.isNotEmpty()) { "Missing folder URI" }
        val treeUri = Uri.parse(cleanTree)
        val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
        val rootDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, rootDocId)
        val resolver = context.contentResolver

        var rawFolderName: String? = null
        runCatching {
            resolver.query(
                rootDocUri,
                arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
                null,
                null,
                null
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val idx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                    if (idx >= 0 && !cursor.isNull(idx)) {
                        rawFolderName = cursor.getString(idx)
                    }
                }
            }
        }

        val folderName = LocalDropSecurity.sanitizeFileName(
            rawFolderName?.takeIf { it.isNotBlank() } ?: "Folder"
        )
        val folderId = LocalDropSecurity.generateId("fld")

        val queue = ArrayDeque<DirNode>()
        queue.add(DirNode(rootDocId, folderName, 0))

        val files = mutableListOf<Map<String, Any?>>()
        var totalSize = 0L
        var truncated = false
        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE
        )

        while (queue.isNotEmpty()) {
            if (files.size >= MAX_FOLDER_FILES) {
                truncated = true
                break
            }
            val current = queue.removeFirst()
            val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, current.docId)
            val cursor = runCatching {
                resolver.query(childrenUri, projection, null, null, null)
            }.getOrNull() ?: continue

            cursor.use { c ->
                val idIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                val nameIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                val mimeIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
                val sizeIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)

                while (c.moveToNext()) {
                    if (files.size >= MAX_FOLDER_FILES) {
                        truncated = true
                        break
                    }
                    if (idIdx < 0 || c.isNull(idIdx)) continue
                    val childDocId = c.getString(idIdx) ?: continue
                    val rawName = if (nameIdx >= 0 && !c.isNull(nameIdx)) c.getString(nameIdx) else null
                    val safeName = LocalDropSecurity.sanitizeFileName(
                        rawName?.takeIf { it.isNotBlank() } ?: "item"
                    )
                    val mime = (if (mimeIdx >= 0 && !c.isNull(mimeIdx)) c.getString(mimeIdx) else null)
                        ?.takeIf { it.isNotBlank() }
                        ?: "application/octet-stream"

                    if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
                        if (current.depth < MAX_FOLDER_DEPTH) {
                            val nextPrefix = LocalDropSecurity.sanitizeRelativePath("${current.relPrefix}/$safeName")
                            queue.add(DirNode(childDocId, nextPrefix, current.depth + 1))
                        }
                        continue
                    }

                    val sizeBytes = if (sizeIdx >= 0 && !c.isNull(sizeIdx)) {
                        c.getLong(sizeIdx).coerceAtLeast(0L)
                    } else {
                        0L
                    }
                    val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, childDocId)
                    val relPath = LocalDropSecurity.sanitizeRelativePath("${current.relPrefix}/$safeName")
                    val resolvedSize = if (sizeBytes > 0L) {
                        sizeBytes
                    } else {
                        runCatching {
                            resolver.openAssetFileDescriptor(docUri, "r")?.use { afd ->
                                if (afd.declaredLength >= 0L) afd.declaredLength else 0L
                            } ?: 0L
                        }.getOrDefault(0L)
                    }

                    totalSize += resolvedSize
                    files.add(
                        mapOf(
                            "id" to LocalDropSecurity.generateId("file"),
                            "name" to safeName,
                            "size" to resolvedSize.toDouble(),
                            "mimeType" to mime,
                            "uriString" to docUri.toString(),
                            "folderId" to folderId,
                            "relativePath" to relPath
                        )
                    )
                }
            }
        }

        return mapOf(
            "folderId" to folderId,
            "folderName" to folderName,
            "treeUri" to cleanTree,
            "fileCount" to files.size,
            "totalSize" to totalSize.toDouble(),
            "truncated" to truncated,
            "files" to files
        )
    }

    private fun loadBitmapThumbnail(uri: Uri, kind: String): Bitmap? {
        val resolver = context.contentResolver
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            return runCatching {
                resolver.loadThumbnail(uri, Size(THUMB_SIZE_PX, THUMB_SIZE_PX), null)
            }.getOrNull()
        }

        val mediaId = runCatching { ContentUris.parseId(uri) }.getOrNull() ?: return null
        @Suppress("DEPRECATION")
        return if (kind == "videos") {
            MediaStore.Video.Thumbnails.getThumbnail(
                resolver,
                mediaId,
                MediaStore.Video.Thumbnails.MINI_KIND,
                null
            )
        } else {
            val thumb = MediaStore.Images.Thumbnails.getThumbnail(
                resolver,
                mediaId,
                MediaStore.Images.Thumbnails.MINI_KIND,
                null
            )
            thumb ?: runCatching {
                resolver.openInputStream(uri)?.use { stream ->
                    val opts = BitmapFactory.Options().apply { inSampleSize = 4 }
                    BitmapFactory.decodeStream(stream, null, opts)
                }
            }.getOrNull()
        }
    }

    private fun scaleDownBitmap(source: Bitmap, maxDim: Int): Bitmap {
        val w = source.width
        val h = source.height
        if (w <= 0 || h <= 0 || (w <= maxDim && h <= maxDim)) {
            return source
        }
        val ratio = maxDim.toFloat() / maxOf(w, h).toFloat()
        val targetW = maxOf(1, Math.round(w * ratio))
        val targetH = maxOf(1, Math.round(h * ratio))
        return Bitmap.createScaledBitmap(source, targetW, targetH, true)
    }

    private fun pruneThumbnailCache(dir: File) {
        val files = dir.listFiles() ?: return
        val cutoff = System.currentTimeMillis() - THUMB_CACHE_MAX_AGE_MS
        val remaining = mutableListOf<File>()
        for (file in files) {
            if (!file.isFile) continue
            if (file.lastModified() < cutoff) {
                runCatching { file.delete() }
            } else {
                remaining.add(file)
            }
        }
        if (remaining.size > THUMB_CACHE_MAX_FILES) {
            remaining.sortedBy { it.lastModified() }
                .take(remaining.size - THUMB_CACHE_MAX_FILES)
                .forEach { oldFile -> runCatching { oldFile.delete() } }
        }
    }

    private fun sha256Hex(value: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(value.toByteArray(Charsets.UTF_8))
        return LocalDropSecurity.bytesToHex(digest).take(32)
    }
}
