package expo.modules.localdropnative

import android.os.Environment
import android.os.StatFs
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID

class LocalDropNativeModule : Module() {
    private var server: LocalDropHttpServer? = null
    private var client: LocalDropHttpClient? = null
    private var discovery: LocalDropDiscovery? = null
    private var wifiLock: LocalDropWifiLock? = null
    private var saveFolderKey: String = "downloads"
    private var currentDeviceName: String = "Android Phone"
    private val localDeviceId: String by lazy {
        "android-${UUID.randomUUID().toString().take(8)}"
    }

    private fun ensureWifiLock(): LocalDropWifiLock {
        val ctx = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
        return wifiLock ?: LocalDropWifiLock(ctx).also { wifiLock = it }
    }

    private fun ensureClient(): LocalDropHttpClient {
        val ctx = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
        return client ?: LocalDropHttpClient(ctx, ensureWifiLock()) { event ->
            sendEvent("onTransferProgress", event)
        }.also { client = it }
    }

    private fun ensureDiscovery(port: Int): LocalDropDiscovery {
        val ctx = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
        return discovery ?: LocalDropDiscovery(
            context = ctx,
            deviceId = localDeviceId,
            deviceName = currentDeviceName,
            port = port,
            onPeerDiscovered = { payload -> sendEvent("onPeerDiscovered", payload) },
            onPeerLost = { payload -> sendEvent("onPeerLost", payload) }
        ).also { discovery = it }
    }

    private fun resolveSaveDir(): File {
        val rootType = when (saveFolderKey) {
            "documents" -> Environment.DIRECTORY_DOCUMENTS
            "movies" -> Environment.DIRECTORY_MOVIES
            "pictures" -> Environment.DIRECTORY_PICTURES
            else -> Environment.DIRECTORY_DOWNLOADS
        }
        val base = Environment.getExternalStoragePublicDirectory(rootType)
        val dir = File(base, "LocalDrop")
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    override fun definition() = ModuleDefinition {
        Name("LocalDropNative")

        Events(
            "onIncomingRequest",
            "onTransferProgress",
            "onServerState",
            "onPeerDiscovered",
            "onPeerLost"
        )

        AsyncFunction("getLocalDeviceId") {
            localDeviceId
        }

        AsyncFunction("getLocalIp") {
            ensureClient().getLocalWifiIp()
        }

        AsyncFunction("getFreeStorageBytes") {
            try {
                val dir = resolveSaveDir()
                StatFs(dir.path).availableBytes.toDouble()
            } catch (_: Exception) {
                0.0
            }
        }

        AsyncFunction("startServer") { port: Int, deviceName: String ->
            val safePort = port.coerceIn(1024, 65535)
            currentDeviceName = deviceName.trim().take(48).ifEmpty { currentDeviceName }
            val httpServer = server ?: LocalDropHttpServer(
                port = safePort,
                deviceId = localDeviceId,
                deviceName = currentDeviceName,
                wifiLock = ensureWifiLock(),
                saveDirProvider = { resolveSaveDir() },
                onIncomingRequest = { payload -> sendEvent("onIncomingRequest", payload) },
                onProgress = { payload -> sendEvent("onTransferProgress", payload) }
            ).also { server = it }

            httpServer.updateDeviceName(currentDeviceName)
            val ok = httpServer.start()
            val ip = ensureClient().getLocalWifiIp()
            sendEvent(
                "onServerState",
                mapOf("running" to ok, "localIp" to ip, "port" to safePort)
            )
            mapOf("running" to ok, "localIp" to ip, "port" to safePort)
        }

        AsyncFunction("stopServer") {
            server?.stop()
            server = null
            sendEvent(
                "onServerState",
                mapOf("running" to false, "localIp" to ensureClient().getLocalWifiIp(), "port" to 53318)
            )
        }

        AsyncFunction("startDiscovery") { port: Int, deviceName: String ->
            val safePort = port.coerceIn(1024, 65535)
            currentDeviceName = deviceName.trim().take(48).ifEmpty { currentDeviceName }
            val disc = ensureDiscovery(safePort)
            disc.updateDeviceName(currentDeviceName)
            disc.start()
        }

        AsyncFunction("stopDiscovery") {
            discovery?.stop()
        }

        AsyncFunction("announceNow") {
            discovery?.announceNow()
        }

        AsyncFunction("updateDeviceName") { name: String ->
            currentDeviceName = name.trim().take(48).ifEmpty { currentDeviceName }
            server?.updateDeviceName(currentDeviceName)
            discovery?.updateDeviceName(currentDeviceName)
        }

        AsyncFunction("setSaveFolder") { folder: String ->
            val allowed = setOf("downloads", "documents", "movies", "pictures")
            saveFolderKey = if (folder in allowed) folder else "downloads"
        }

        AsyncFunction("respondToIncoming") { requestId: String, accepted: Boolean, reason: String? ->
            server?.resolveApproval(requestId, accepted, reason)
        }

        AsyncFunction("fetchPeerInfo").Coroutine { ip: String, port: Int ->
            withContext(Dispatchers.IO) {
                ensureClient().fetchPeerInfo(ip, port)
            }
        }

        AsyncFunction("requestTransfer").Coroutine { ip: String, port: Int, sender: Map<String, Any?>, files: List<Map<String, Any?>> ->
            withContext(Dispatchers.IO) {
                ensureClient().requestTransfer(ip, port, sender, files)
            }
        }

        AsyncFunction("uploadFile").Coroutine { params: Map<String, Any?> ->
            val ip = params["ip"] as? String
                ?: throw IllegalArgumentException("Missing peer IP")
            val port = (params["port"] as? Number)?.toInt()
                ?: throw IllegalArgumentException("Missing peer port")
            val sessionId = params["sessionId"] as? String
                ?: throw IllegalArgumentException("Missing session id")
            val token = params["token"] as? String
                ?: throw IllegalArgumentException("Missing session token")
            val fileId = params["fileId"] as? String
                ?: throw IllegalArgumentException("Missing file id")
            val uriString = params["uriString"] as? String
                ?: throw IllegalArgumentException("Missing file URI")
            val fileName = params["fileName"] as? String
                ?: throw IllegalArgumentException("Missing file name")
            val totalBytes = (params["totalBytes"] as? Number)?.toLong()
                ?: throw IllegalArgumentException("Missing file size")
            val startOffset = (params["startOffset"] as? Number)?.toLong() ?: 0L
            withContext(Dispatchers.IO) {
                ensureClient().uploadFile(
                    ip = ip,
                    port = port,
                    sessionId = sessionId,
                    token = token,
                    fileId = fileId,
                    uriString = uriString,
                    fileName = fileName,
                    totalBytes = totalBytes,
                    startOffset = startOffset
                )
            }
        }

        AsyncFunction("cancelSession").Coroutine { ip: String, port: Int, sessionId: String, token: String ->
            server?.cancelLocalSession(sessionId)
            withContext(Dispatchers.IO) {
                ensureClient().cancelSession(ip, port, sessionId, token)
            }
        }

        OnDestroy {
            discovery?.destroy()
            discovery = null
            server?.stop()
            server = null
            wifiLock?.forceRelease()
            wifiLock = null
        }
    }
}
