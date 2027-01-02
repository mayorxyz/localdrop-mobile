package expo.modules.localdropnative

import android.os.StatFs
import java.io.File
import java.security.MessageDigest
import java.security.SecureRandom

object LocalDropSecurity {
    private val secureRandom = SecureRandom()
    private val idPattern = Regex("^[A-Za-z0-9_-]{1,64}$")
    private val ipv4Pattern = Regex(
        "^(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)(\\.(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)){3}$"
    )
    private val contentRangePattern = Regex("^bytes\\s+(\\d+)-(\\d+)/(\\d+)$", RegexOption.IGNORE_CASE)

    const val FREE_SPACE_BUFFER_BYTES: Long = 50L * 1024L * 1024L
    const val MAX_JSON_BODY_BYTES: Int = 64 * 1024
    const val MAX_REQUEST_JSON_BODY_BYTES: Int = 512 * 1024
    const val MAX_HEADER_BYTES: Int = 16 * 1024
    const val MIN_STREAM_BUFFER_BYTES: Int = 256 * 1024
    const val STREAM_BUFFER_BYTES: Int = 1024 * 1024
    const val MAX_STREAM_BUFFER_BYTES: Int = 4 * 1024 * 1024
    const val DEFAULT_SOCKET_BUFFER_BYTES: Int = 1024 * 1024
    const val PROGRESS_INTERVAL_NANOS: Long = 250_000_000L

    /**
     * Picks a raw streaming buffer in [256 KB, 4 MB] scaled to transfer size.
     */
    fun chooseStreamBufferBytes(fileSizeBytes: Long): Int = when {
        fileSizeBytes >= 256L * 1024L * 1024L -> MAX_STREAM_BUFFER_BYTES
        fileSizeBytes >= 64L * 1024L * 1024L -> 2 * 1024 * 1024
        fileSizeBytes >= 4L * 1024L * 1024L -> STREAM_BUFFER_BYTES
        else -> MIN_STREAM_BUFFER_BYTES
    }

    fun generateId(prefix: String = "sess"): String {
        val bytes = ByteArray(12)
        secureRandom.nextBytes(bytes)
        return "${prefix}_${bytes.toHex()}"
    }

    fun generateToken(): String {
        val bytes = ByteArray(32)
        secureRandom.nextBytes(bytes)
        return bytes.toHex()
    }

    fun constantTimeEquals(expected: String, provided: String): Boolean {
        if (expected.isEmpty() || provided.isEmpty()) return false
        return MessageDigest.isEqual(
            expected.toByteArray(Charsets.UTF_8),
            provided.toByteArray(Charsets.UTF_8)
        )
    }

    fun isValidId(value: String): Boolean = idPattern.matches(value)

    fun isValidLanIpv4(ip: String): Boolean {
        val trimmed = ip.trim()
        if (!ipv4Pattern.matches(trimmed)) return false
        // Disallow unspecified and multicast addresses as direct peer targets
        val first = trimmed.substringBefore('.').toInt()
        if (first == 0 || first >= 224) return false
        return true
    }

    fun sanitizeFileName(raw: String): String {
        val leaf = raw.replace('\\', '/').substringAfterLast('/')
        val cleaned = leaf
            .replace(Regex("[\\u0000-\\u001F\\u007F<>:\"|?*]"), "_")
            .trimStart('.')
            .trim()
        val safe = if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") {
            "unnamed_file"
        } else {
            cleaned.take(200)
        }
        return safe
    }

    /**
     * Resolves a file strictly inside baseDir using canonical path verification.
     * Throws SecurityException if the target escapes baseDir.
     */
    fun resolveConfinedFile(baseDir: File, fileName: String): File {
        if (!baseDir.exists()) {
            baseDir.mkdirs()
        }
        val baseCanonical = baseDir.canonicalPath
        val safeName = sanitizeFileName(fileName)
        val candidate = File(baseDir, safeName).canonicalFile
        val prefix = if (baseCanonical.endsWith(File.separator)) baseCanonical else "$baseCanonical${File.separator}"
        if (!candidate.path.startsWith(prefix)) {
            throw SecurityException("Rejected unsafe file path outside save directory")
        }
        return candidate
    }

    /**
     * Never overwrites existing files. Appends " (1)", " (2)", etc. before the extension.
     */
    fun resolveUniqueFile(baseDir: File, rawFileName: String): File {
        val safeName = sanitizeFileName(rawFileName)
        val initial = resolveConfinedFile(baseDir, safeName)
        if (!initial.exists()) return initial

        val dotIdx = safeName.lastIndexOf('.')
        val stem = if (dotIdx > 0) safeName.substring(0, dotIdx) else safeName
        val ext = if (dotIdx > 0) safeName.substring(dotIdx) else ""

        var counter = 1
        while (counter < 10_000) {
            val candidateName = "$stem ($counter)$ext".take(200)
            val candidate = resolveConfinedFile(baseDir, candidateName)
            if (!candidate.exists()) return candidate
            counter++
        }
        return resolveConfinedFile(baseDir, "${stem}_${System.currentTimeMillis()}$ext")
    }

    /**
     * Sanitizes nested relative path segments (blocks traversal, control chars, and absolute paths).
     */
    fun sanitizeRelativePath(raw: String): String {
        return raw.replace('\\', '/')
            .split('/')
            .map { it.trim() }
            .filter { it.isNotEmpty() && it != "." && it != ".." }
            .take(12)
            .joinToString("/") { sanitizeFileName(it) }
    }

    /**
     * Never overwrites existing folders. Resolves "folder", "folder (1)", "folder (2)"
     * strictly inside baseDir using canonical path verification.
     */
    fun resolveUniqueFolderDir(baseDir: File, rawFolderName: String): File {
        if (!baseDir.exists()) baseDir.mkdirs()
        val safeName = sanitizeFileName(rawFolderName)
        val baseCanonical = baseDir.canonicalPath
        val prefix = if (baseCanonical.endsWith(File.separator)) baseCanonical else "$baseCanonical${File.separator}"

        var candidate = File(baseDir, safeName).canonicalFile
        var counter = 1
        while (candidate.exists() && counter < 10_000) {
            candidate = File(baseDir, "$safeName ($counter)".take(200)).canonicalFile
            counter++
        }
        if (!candidate.path.startsWith(prefix)) {
            throw SecurityException("Rejected unsafe folder path outside save directory")
        }
        candidate.mkdirs()
        return candidate
    }

    /**
     * Resolves a file inside a pre-assigned folder root while preserving nested subdirectories.
     */
    fun resolveConfinedNestedFile(folderRoot: File, subRelativePath: String, fallbackName: String): File {
        val cleanSub = sanitizeRelativePath(subRelativePath)
        val rel = if (cleanSub.isNotEmpty()) cleanSub else sanitizeFileName(fallbackName)
        val rootCanonical = folderRoot.canonicalPath
        val prefix = if (rootCanonical.endsWith(File.separator)) rootCanonical else "$rootCanonical${File.separator}"
        val target = File(folderRoot, rel).canonicalFile
        if (!target.path.startsWith(prefix)) {
            throw SecurityException("Rejected unsafe nested file path")
        }
        target.parentFile?.let { parent ->
            if (!parent.exists()) parent.mkdirs()
        }
        if (!target.exists()) return target
        return resolveUniqueFile(target.parentFile ?: folderRoot, target.name)
    }

    fun hasEnoughFreeSpace(baseDir: File, requiredBytes: Long): Boolean {
        if (!baseDir.exists()) baseDir.mkdirs()
        return try {
            val stat = StatFs(baseDir.path)
            stat.availableBytes > requiredBytes + FREE_SPACE_BUFFER_BYTES
        } catch (_: Exception) {
            false
        }
    }

    data class ByteRange(val start: Long, val end: Long, val total: Long)

    fun parseContentRange(headerValue: String?): ByteRange? {
        if (headerValue.isNullOrBlank()) return null
        val match = contentRangePattern.matchEntire(headerValue.trim()) ?: return null
        val start = match.groupValues[1].toLongOrNull() ?: return null
        val end = match.groupValues[2].toLongOrNull() ?: return null
        val total = match.groupValues[3].toLongOrNull() ?: return null
        if (start < 0 || end < start || total <= 0 || end >= total) return null
        return ByteRange(start, end, total)
    }

    sealed class RangeRequest {
        data class Full(val start: Long, val end: Long) : RangeRequest()
        data class Partial(val start: Long, val end: Long) : RangeRequest()
        object Invalid : RangeRequest()
    }

    /**
     * Parses a single HTTP Range header ("bytes=start-end", "bytes=start-", "bytes=-suffix").
     * Rejects multi-range headers, non-bytes units, negative values, and out-of-bounds starts.
     */
    fun parseRangeHeader(rangeHeader: String?, totalSize: Long): RangeRequest {
        if (rangeHeader.isNullOrBlank()) {
            return RangeRequest.Full(0L, maxOf(-1L, totalSize - 1L))
        }
        val trimmed = rangeHeader.trim()
        if (!trimmed.startsWith("bytes=", ignoreCase = true)) {
            return RangeRequest.Invalid
        }
        val spec = trimmed.substring(6).trim()
        if (spec.isEmpty() || spec.contains(',') || !spec.contains('-') || totalSize <= 0L) {
            return RangeRequest.Invalid
        }
        val dashIdx = spec.indexOf('-')
        val startStr = spec.substring(0, dashIdx).trim()
        val endStr = spec.substring(dashIdx + 1).trim()

        if (startStr.isEmpty()) {
            val suffix = endStr.toLongOrNull() ?: return RangeRequest.Invalid
            if (suffix <= 0L) return RangeRequest.Invalid
            val start = maxOf(0L, totalSize - suffix)
            return RangeRequest.Partial(start, totalSize - 1L)
        }

        val start = startStr.toLongOrNull() ?: return RangeRequest.Invalid
        if (start < 0L || start >= totalSize) return RangeRequest.Invalid

        if (endStr.isEmpty()) {
            return RangeRequest.Partial(start, totalSize - 1L)
        }

        val rawEnd = endStr.toLongOrNull() ?: return RangeRequest.Invalid
        if (rawEnd < start) return RangeRequest.Invalid
        return RangeRequest.Partial(start, minOf(rawEnd, totalSize - 1L))
    }

    fun isValidStreamUrl(rawUrl: String): Boolean {
        if (rawUrl.isBlank() || rawUrl.length > 2048) return false
        if (rawUrl.any { it.code < 0x20 || it.code == 0x7F }) return false
        return try {
            val parsed = java.net.URI(rawUrl)
            val scheme = parsed.scheme?.lowercase() ?: return false
            if (scheme != "http") return false
            val host = parsed.host ?: return false
            if (!isValidLanIpv4(host)) return false
            val port = if (parsed.port == -1) 80 else parsed.port
            if (port !in 1024..65535) return false
            val path = parsed.rawPath ?: return false
            path.startsWith("/stream/")
        } catch (_: Exception) {
            false
        }
    }

    fun inferMediaMime(fileName: String, providedMime: String?): String {
        val clean = providedMime?.substringBefore(';')?.trim()?.lowercase().orEmpty()
        if (clean.startsWith("video/") || clean.startsWith("audio/")) {
            return clean
        }
        val ext = fileName.substringAfterLast('.', "").lowercase()
        return when (ext) {
            "mp4", "m4v" -> "video/mp4"
            "mov" -> "video/quicktime"
            "mkv" -> "video/x-matroska"
            "webm" -> "video/webm"
            "avi" -> "video/x-msvideo"
            "ts" -> "video/mp2t"
            "wmv" -> "video/x-ms-wmv"
            "flv" -> "video/x-flv"
            "3gp" -> "video/3gpp"
            "mp3" -> "audio/mpeg"
            "m4a" -> "audio/mp4"
            "aac" -> "audio/aac"
            "flac" -> "audio/flac"
            "wav" -> "audio/wav"
            "ogg" -> "audio/ogg"
            "opus" -> "audio/opus"
            "wma" -> "audio/x-ms-wma"
            else -> "application/octet-stream"
        }
    }

    fun isMediaMime(mime: String): Boolean {
        val lower = mime.lowercase()
        return lower.startsWith("video/") || lower.startsWith("audio/")
    }

    fun encodePathSegment(segment: String): String {
        return java.net.URLEncoder.encode(segment, "UTF-8").replace("+", "%20")
    }

    fun decodePathSegment(segment: String): String {
        return runCatching {
            java.net.URLDecoder.decode(segment.replace("+", "%2B"), "UTF-8")
        }.getOrDefault(segment)
    }

    fun extractToken(headers: Map<String, String>): String {
        val auth = headers["authorization"]?.trim().orEmpty()
        if (auth.startsWith("Bearer ", ignoreCase = true)) {
            return auth.substring(7).trim()
        }
        return headers["x-localdrop-token"]?.trim().orEmpty()
    }

    fun bytesToHex(bytes: ByteArray): String = bytes.toHex()

    private fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }
}
