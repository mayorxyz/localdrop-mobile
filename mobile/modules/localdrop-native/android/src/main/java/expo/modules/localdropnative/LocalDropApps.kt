package expo.modules.localdropnative

import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Base64
import androidx.core.content.FileProvider
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.util.Locale
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

/**
 * Lists launchable installed Android apps via <queries> launcher-intent discovery (no QUERY_ALL_PACKAGES),
 * bundles split APKs into single .apks archives for transfer, and opens Android's package installer on
 * user demand (never silently or automatically).
 */
class LocalDropApps(private val context: Context) {

    companion object {
        private const val ICON_SIZE_PX = 72
        private const val MAX_SPLIT_ARCHIVE_ENTRIES = 64
        private const val STREAM_BUF = 256 * 1024
        private const val APK_MIME = "application/vnd.android.package-archive"
    }

    fun listInstalledApps(): List<Map<String, Any?>> {
        val pm = context.packageManager
        val launcherIntent = Intent(Intent.ACTION_MAIN).apply {
            addCategory(Intent.CATEGORY_LAUNCHER)
        }
        val resolveInfos = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.queryIntentActivities(
                launcherIntent,
                PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_ALL.toLong())
            )
        } else {
            @Suppress("DEPRECATION")
            pm.queryIntentActivities(launcherIntent, 0)
        }

        val seenPackages = HashSet<String>()
        val results = mutableListOf<Map<String, Any?>>()

        for (ri in resolveInfos) {
            val pkg = ri.activityInfo?.packageName ?: continue
            if (pkg == context.packageName || !seenPackages.add(pkg)) continue

            val pkgInfo = runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    pm.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(0L))
                } else {
                    @Suppress("DEPRECATION")
                    pm.getPackageInfo(pkg, 0)
                }
            }.getOrNull() ?: continue

            val appInfo = pkgInfo.applicationInfo ?: continue
            val basePath = appInfo.sourceDir ?: continue
            val baseFile = File(basePath)
            if (!baseFile.exists() || !baseFile.canRead()) continue

            val splitPaths = appInfo.splitSourceDirs?.filter { path ->
                val f = File(path)
                f.exists() && f.canRead()
            }.orEmpty()
            val isSplit = splitPaths.isNotEmpty()
            val totalSize = baseFile.length() + splitPaths.sumOf { File(it).length() }

            val rawLabel = runCatching {
                appInfo.loadLabel(pm)?.toString()?.trim()
            }.getOrNull()?.takeIf { it.isNotEmpty() } ?: pkg
            val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                pkgInfo.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                pkgInfo.versionCode.toLong()
            }
            val versionName = pkgInfo.versionName?.trim()?.takeIf { it.isNotEmpty() } ?: versionCode.toString()

            val ext = if (isSplit) ".apks" else ".apk"
            val fileName = buildAppFileName(rawLabel, versionName, ext)
            val iconUri = runCatching {
                val drawable = appInfo.loadIcon(pm)
                encodeDrawableToPngDataUri(drawable)
            }.getOrNull()

            results.add(
                mapOf(
                    "packageName" to pkg,
                    "name" to rawLabel,
                    "versionName" to versionName,
                    "versionCode" to versionCode.toDouble(),
                    "size" to totalSize.toDouble(),
                    "isSplit" to isSplit,
                    "splitCount" to (1 + splitPaths.size),
                    "apkUri" to Uri.fromFile(baseFile).toString(),
                    "fileName" to fileName,
                    "iconUri" to iconUri
                )
            )
        }

        return results.sortedBy { (it["name"] as? String).orEmpty().lowercase(Locale.ROOT) }
    }

    fun prepareAppArchive(packageName: String): Map<String, Any?> {
        val cleanPkg = packageName.trim()
        require(cleanPkg.isNotEmpty()) { "Missing package name" }

        val pm = context.packageManager
        val pkgInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageInfo(cleanPkg, PackageManager.PackageInfoFlags.of(0L))
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageInfo(cleanPkg, 0)
        }
        val appInfo = pkgInfo.applicationInfo
            ?: throw IOException("Application metadata unavailable")
        val baseFile = File(appInfo.sourceDir ?: throw IOException("Base APK unavailable"))
        if (!baseFile.exists() || !baseFile.canRead()) {
            throw IOException("Cannot read APK file for $cleanPkg")
        }

        val rawLabel = runCatching {
            appInfo.loadLabel(pm)?.toString()?.trim()
        }.getOrNull()?.takeIf { it.isNotEmpty() } ?: cleanPkg
        val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            pkgInfo.longVersionCode
        } else {
            @Suppress("DEPRECATION")
            pkgInfo.versionCode.toLong()
        }
        val versionName = pkgInfo.versionName?.trim()?.takeIf { it.isNotEmpty() } ?: versionCode.toString()

        val splitFiles = appInfo.splitSourceDirs
            ?.map { File(it) }
            ?.filter { it.exists() && it.canRead() }
            .orEmpty()

        if (splitFiles.isEmpty()) {
            val fileName = buildAppFileName(rawLabel, versionName, ".apk")
            return mapOf(
                "packageName" to cleanPkg,
                "fileName" to fileName,
                "uriString" to Uri.fromFile(baseFile).toString(),
                "size" to baseFile.length().toDouble(),
                "mimeType" to APK_MIME,
                "isSplit" to false
            )
        }

        val stagingDir = File(context.cacheDir, "localdrop_apks").apply { mkdirs() }
        pruneOldCacheFiles(stagingDir, maxAgeMs = 30 * 60 * 1000L)

        val fileName = buildAppFileName(rawLabel, versionName, ".apks")
        val safeTargetName = "${LocalDropSecurity.sanitizeFileName(cleanPkg)}_${versionCode}.apks"
        val outFile = LocalDropSecurity.resolveConfinedFile(stagingDir, safeTargetName)
        val tmpFile = LocalDropSecurity.resolveConfinedFile(stagingDir, "$safeTargetName.tmp")

        val buffer = ByteArray(STREAM_BUF)
        val usedEntryNames = HashSet<String>()

        ZipOutputStream(BufferedOutputStream(FileOutputStream(tmpFile), STREAM_BUF)).use { zos ->
            // APKs are already ZIP compressed; level 0 packs parts rapidly without CPU/recompression overhead.
            zos.setLevel(0)

            writeZipFileEntry(zos, "base.apk", baseFile, buffer)
            usedEntryNames.add("base.apk")

            for ((idx, splitFile) in splitFiles.withIndex()) {
                val baseEntryName = LocalDropSecurity.sanitizeFileName(splitFile.name).let { name ->
                    if (name.lowercase(Locale.ROOT).endsWith(".apk")) name else "split_$idx.apk"
                }
                var entryName = baseEntryName
                var dedupe = 1
                while (!usedEntryNames.add(entryName)) {
                    entryName = "${baseEntryName.removeSuffix(".apk")}_$dedupe.apk"
                    dedupe++
                }
                writeZipFileEntry(zos, entryName, splitFile, buffer)
            }
        }

        if (outFile.exists()) {
            outFile.delete()
        }
        if (!tmpFile.renameTo(outFile)) {
            tmpFile.copyTo(outFile, overwrite = true)
            tmpFile.delete()
        }

        return mapOf(
            "packageName" to cleanPkg,
            "fileName" to fileName,
            "uriString" to Uri.fromFile(outFile).toString(),
            "size" to outFile.length().toDouble(),
            "mimeType" to "application/octet-stream",
            "isSplit" to true
        )
    }

    fun canRequestPackageInstalls(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            runCatching { context.packageManager.canRequestPackageInstalls() }.getOrDefault(false)
        } else {
            true
        }
    }

    fun openUnknownAppsSettings(currentActivity: Activity?): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
        val intent = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${context.packageName}")
        )
        return try {
            if (currentActivity != null && !currentActivity.isFinishing && !currentActivity.isDestroyed) {
                currentActivity.startActivity(intent)
            } else {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(intent)
            }
            true
        } catch (_: Exception) {
            runCatching {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(intent)
                true
            }.getOrDefault(false)
        }
    }

    fun installPackage(
        savedUri: String?,
        savedPath: String?,
        fileName: String?,
        currentActivity: Activity?
    ): Map<String, Any?> {
        if (!canRequestPackageInstalls()) {
            val openedSettings = openUnknownAppsSettings(currentActivity)
            return mapOf(
                "started" to false,
                "permissionRequired" to true,
                "settingsOpened" to openedSettings,
                "message" to "Allow \"Install unknown apps\" for LocalDrop, then tap Install again."
            )
        }

        val cleanName = LocalDropSecurity.sanitizeFileName(fileName?.ifBlank { null } ?: "package.apk")
        val installsDir = File(context.cacheDir, "localdrop_installs").apply { mkdirs() }
        pruneOldCacheFiles(installsDir, maxAgeMs = 15 * 60 * 1000L)

        val stagedName = "${System.currentTimeMillis()}_$cleanName"
        val stagedFile = LocalDropSecurity.resolveConfinedFile(installsDir, stagedName)
        copySourceToFile(savedUri, savedPath, stagedFile)

        val isApks = cleanName.lowercase(Locale.ROOT).endsWith(".apks") || looksLikeSplitApksZip(stagedFile)
        return try {
            if (isApks) {
                commitSplitApksSession(stagedFile, currentActivity)
                mapOf(
                    "started" to true,
                    "permissionRequired" to false,
                    "split" to true,
                    "message" to "Opening Android app installer"
                )
            } else {
                val apkFile = if (stagedFile.name.lowercase(Locale.ROOT).endsWith(".apk")) {
                    stagedFile
                } else {
                    val renamed = LocalDropSecurity.resolveConfinedFile(installsDir, "${stagedFile.name}.apk")
                    stagedFile.copyTo(renamed, overwrite = true)
                    renamed
                }
                launchSingleApkInstaller(apkFile, currentActivity)
                mapOf(
                    "started" to true,
                    "permissionRequired" to false,
                    "split" to false,
                    "message" to "Opening Android app installer"
                )
            }
        } catch (e: Exception) {
            if (stagedFile.exists()) {
                runCatching { stagedFile.delete() }
            }
            mapOf(
                "started" to false,
                "permissionRequired" to false,
                "message" to (e.message ?: "Could not launch Android installer")
            )
        }
    }

    private fun launchSingleApkInstaller(apkFile: File, currentActivity: Activity?) {
        val authority = "${context.packageName}.localdrop.fileprovider"
        val contentUri = FileProvider.getUriForFile(context, authority, apkFile)
        val viewIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(contentUri, APK_MIME)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        try {
            if (currentActivity != null && !currentActivity.isFinishing && !currentActivity.isDestroyed) {
                currentActivity.startActivity(viewIntent)
            } else {
                viewIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(viewIntent)
            }
        } catch (_: Exception) {
            // Fallback to PackageInstaller session if ACTION_VIEW cannot be dispatched.
            installApkViaPackageInstaller(apkFile)
        }
    }

    private fun installApkViaPackageInstaller(apkFile: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        val sessionId = installer.createSession(params)
        val session = installer.openSession(sessionId)
        try {
            val buffer = ByteArray(STREAM_BUF)
            session.openWrite("base.apk", 0L, apkFile.length()).use { out ->
                FileInputStream(apkFile).use { input ->
                    copyStream(input, out, buffer)
                }
                session.fsync(out)
            }
            commitSessionWithReceiver(installer, session, sessionId)
        } catch (e: Exception) {
            session.abandon()
            throw e
        } finally {
            session.close()
        }
    }

    private fun commitSplitApksSession(apksFile: File, @Suppress("UNUSED_PARAMETER") currentActivity: Activity?) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        val sessionId = installer.createSession(params)
        val session = installer.openSession(sessionId)
        val buffer = ByteArray(STREAM_BUF)
        var apkCount = 0

        try {
            ZipInputStream(BufferedInputStream(FileInputStream(apksFile), STREAM_BUF)).use { zis ->
                while (true) {
                    val entry = zis.nextEntry ?: break
                    try {
                        if (entry.isDirectory) continue
                        val rawName = entry.name.replace('\\', '/')
                        if (rawName.contains("..")) {
                            throw SecurityException("Rejected unsafe path in split APK archive")
                        }
                        val leaf = LocalDropSecurity.sanitizeFileName(rawName.substringAfterLast('/'))
                        if (!leaf.lowercase(Locale.ROOT).endsWith(".apk")) continue
                        apkCount++
                        if (apkCount > MAX_SPLIT_ARCHIVE_ENTRIES) {
                            throw SecurityException("Split APK archive contains too many entries")
                        }
                        val sizeBytes = if (entry.size >= 0L) entry.size else -1L
                        val safeWriteName = "${apkCount}_$leaf"
                        session.openWrite(safeWriteName, 0L, sizeBytes).use { out ->
                            copyStream(zis, out, buffer)
                            session.fsync(out)
                        }
                    } finally {
                        zis.closeEntry()
                    }
                }
            }

            if (apkCount == 0) {
                throw IOException("No APK slices found inside split archive")
            }

            commitSessionWithReceiver(installer, session, sessionId)
        } catch (e: Exception) {
            session.abandon()
            throw e
        } finally {
            session.close()
            if (apksFile.exists()) {
                runCatching { apksFile.delete() }
            }
        }
    }

    private fun commitSessionWithReceiver(
        installer: PackageInstaller,
        session: PackageInstaller.Session,
        sessionId: Int
    ) {
        val callbackIntent = Intent(context, LocalDropInstallReceiver::class.java)
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        val pendingIntent = PendingIntent.getBroadcast(context, sessionId, callbackIntent, flags)
        session.commit(pendingIntent.intentSender)
    }

    private fun copySourceToFile(savedUri: String?, savedPath: String?, targetFile: File) {
        val buffer = ByteArray(STREAM_BUF)
        if (!savedUri.isNullOrBlank()) {
            val uri = Uri.parse(savedUri)
            val input = if (uri.scheme == "file") {
                FileInputStream(File(uri.path.orEmpty()))
            } else {
                context.contentResolver.openInputStream(uri)
            }
            if (input != null) {
                input.use { src ->
                    FileOutputStream(targetFile).use { dst ->
                        copyStream(src, dst, buffer)
                    }
                }
                return
            }
        }

        if (!savedPath.isNullOrBlank()) {
            val file = File(savedPath)
            if (file.exists() && file.canRead()) {
                FileInputStream(file).use { src ->
                    FileOutputStream(targetFile).use { dst ->
                        copyStream(src, dst, buffer)
                    }
                }
                return
            }
        }

        throw IOException("Saved package file is no longer accessible")
    }

    private fun looksLikeSplitApksZip(file: File): Boolean {
        return try {
            ZipInputStream(BufferedInputStream(FileInputStream(file), 64 * 1024)).use { zis ->
                var hasNestedApk = false
                var count = 0
                while (count < 16) {
                    val entry = zis.nextEntry ?: break
                    val lower = entry.name.lowercase(Locale.ROOT)
                    if (!entry.isDirectory && lower.endsWith(".apk")) {
                        hasNestedApk = true
                        break
                    }
                    count++
                }
                hasNestedApk
            }
        } catch (_: Exception) {
            false
        }
    }

    private fun writeZipFileEntry(
        zos: ZipOutputStream,
        entryName: String,
        sourceFile: File,
        buffer: ByteArray
    ) {
        val entry = ZipEntry(entryName).apply {
            time = sourceFile.lastModified()
        }
        zos.putNextEntry(entry)
        FileInputStream(sourceFile).use { fis ->
            copyStream(fis, zos, buffer)
        }
        zos.closeEntry()
    }

    private fun copyStream(input: InputStream, output: java.io.OutputStream, buffer: ByteArray) {
        while (true) {
            val n = input.read(buffer)
            if (n <= 0) break
            output.write(buffer, 0, n)
        }
        output.flush()
    }

    private fun buildAppFileName(appLabel: String, versionName: String, ext: String): String {
        val safeBase = "$appLabel $versionName".replace(Regex("\\s+"), " ").trim()
        return LocalDropSecurity.sanitizeFileName("$safeBase$ext")
    }

    private fun encodeDrawableToPngDataUri(drawable: Drawable): String? {
        val sourceBitmap = (drawable as? BitmapDrawable)?.bitmap
        val bitmap = if (sourceBitmap != null) {
            Bitmap.createScaledBitmap(sourceBitmap, ICON_SIZE_PX, ICON_SIZE_PX, true)
        } else {
            val created = Bitmap.createBitmap(ICON_SIZE_PX, ICON_SIZE_PX, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(created)
            drawable.setBounds(0, 0, canvas.width, canvas.height)
            drawable.draw(canvas)
            created
        }
        return try {
            val out = ByteArrayOutputStream()
            bitmap.compress(Bitmap.CompressFormat.PNG, 90, out)
            val encoded = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
            "data:image/png;base64,$encoded"
        } finally {
            if (bitmap !== sourceBitmap && !bitmap.isRecycled) {
                bitmap.recycle()
            }
        }
    }

    private fun pruneOldCacheFiles(dir: File, maxAgeMs: Long) {
        val cutoff = System.currentTimeMillis() - maxAgeMs
        dir.listFiles()?.forEach { file ->
            if (file.isFile && file.lastModified() < cutoff) {
                runCatching { file.delete() }
            }
        }
    }
}
