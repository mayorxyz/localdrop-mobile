package expo.modules.localdropnative

import android.content.Context
import android.os.Build
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.Locale
import java.util.UUID

class LocalDropNativeModule : Module() {
    private var server: LocalDropHttpServer? = null
    private var client: LocalDropHttpClient? = null
    private var discovery: LocalDropDiscovery? = null
    private var storage: LocalDropStorage? = null
    private var wifiLock: LocalDropWifiLock? = null
    private var currentHttpPort: Int = LocalDropDiscovery.HTTP_PORT

    private val identityPrefs by lazy {
        val ctx = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
        ctx.getSharedPreferences("localdrop_identity", Context.MODE_PRIVATE)
    }

    private fun defaultDeviceName(): String {
        val manufacturer = Build.MANUFACTURER?.trim().orEmpty()
        val model = Build.MODEL?.trim().orEmpty()
        val combined = when {
            model.isEmpty() && manufacturer.isEmpty() -> "Android Phone"
            model.isEmpty() -> manufacturer
            manufacturer.isEmpty() -> model
            model.startsWith(manufacturer, ignoreCase = true) -> model
            else -> {
                val cap = manufacturer.replaceFirstChar {
                    if (it.isLowerCase()) it.titlecase(Locale.ROOT) else it.toString()
                }
                "$cap $model"
            }
        }
        return combined.replace(Regex("\\s+"), " ").trim().take(32).ifEmpty { "Android Phone" }
    }

    @Volatile
    private var cachedDeviceName: String? = null

    private fun resolvedDeviceName(): String {
        cachedDeviceName?.let { return it }
        val ctx = appContext.reactContext
        val saved = if (ctx != null) {
            runCatching {
                identityPrefs.getString("device_name", null)?.trim()?.take(32)
            }.getOrNull()
        } else {
            null
        }
        val name = if (!saved.isNullOrEmpty()) saved else defaultDeviceName()
        cachedDeviceName = name
        return name
    }

    private fun persistDeviceName(name: String): String {
        val cleaned = name.trim().take(32)
        require(cleaned.isNotEmpty()) { "Device name cannot be empty" }
        cachedDeviceName = cleaned
        runCatching {
            identityPrefs.edit().putString("device_name", cleaned).apply()
        }
        return cleaned
    }

    private val localDeviceId: String by lazy {
        val ctx = appContext.reactContext
        if (ctx != null) {
            val prefs = ctx.getSharedPreferences("localdrop_identity", Context.MODE_PRIVATE)
            val saved = prefs.getString("device_uuid", null)
            if (!saved.isNullOrBlank()) return@lazy saved
            val fresh = UUID.randomUUID().toString()
            prefs.edit().putString("device_uuid", fresh).apply()
            fresh
        } else {
            UUID.randomUUID().toString()
        }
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

    private fun ensureDiscovery(httpPort: Int): LocalDropDiscovery {
        val ctx = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
        return discovery ?: LocalDropDiscovery(
            context = ctx,
            deviceId = localDeviceId,
            deviceName = resolvedDeviceName(),
            discoveryPort = LocalDropDiscovery.DISCOVERY_PORT,
            httpPort = httpPort,
            onPeerDiscovered = { payload -> sendEvent("onPeerDiscovered", payload) },
            onPeerLost = { payload -> sendEvent("onPeerLost", payload) }
        ).also { discovery = it }
    }

    private fun ensureStorage(): LocalDropStorage {
        val ctx = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
        return storage ?: LocalDropStorage(ctx).also { storage = it }
    }

    override fun definition() = ModuleDefinition {
        Name("LocalDropNative")

        Events(
            "onIncomingRequest",
            "onTransferProgress",
            "onServerState",
            "onPeerDiscovered",
            "onPeerLost",
            "onSaveLocationChanged"
        )

        AsyncFunction("getLocalDeviceId") {
            localDeviceId
        }

        AsyncFunction("getDeviceName") {
            resolvedDeviceName()
        }

        AsyncFunction("getLocalIp") {
            ensureClient().getLocalWifiIp()
        }

        AsyncFunction("getLocalIps") {
            ensureClient().getLocalWifiIps()
        }

        AsyncFunction("getFreeStorageBytes") {
            try {
                ensureStorage().availableBytes().toDouble()
            } catch (_: Exception) {
                0.0
            }
        }

        AsyncFunction("getSaveLocation") {
            val location = ensureStorage().getSaveLocation()
            if (location.fellBack) {
                sendEvent("onSaveLocationChanged", location.toMap())
            }
            location.toMap()
        }

        AsyncFunction("setCustomSaveFolder") { treeUri: String ->
            val location = ensureStorage().setCustomTreeUri(treeUri)
            sendEvent("onSaveLocationChanged", location.toMap())
            location.toMap()
        }

        AsyncFunction("resetSaveFolder") {
            val location = ensureStorage().resetToDefault()
            sendEvent("onSaveLocationChanged", location.toMap())
            location.toMap()
        }

        AsyncFunction("startServer") { port: Int, deviceName: String ->
            val safePort = port.coerceIn(1024, 65535)
            currentHttpPort = safePort
            val activeName = deviceName.trim().take(32).ifEmpty { resolvedDeviceName() }
            cachedDeviceName = activeName

            val saveStorage = ensureStorage()
            saveStorage.ensureDefaultFolder()

            val httpServer = server ?: LocalDropHttpServer(
                port = safePort,
                deviceId = localDeviceId,
                deviceName = activeName,
                wifiLock = ensureWifiLock(),
                storage = saveStorage,
                onSaveLocationFallback = { fallback ->
                    sendEvent("onSaveLocationChanged", fallback.toMap())
                },
                onHelloPeer = { id, name, wireType, ip, peerPort ->
                    val disc = discovery
                    if (disc != null) {
                        disc.registerDirectPeer(id, name, wireType, ip, peerPort)
                    } else {
                        sendEvent(
                            "onPeerDiscovered",
                            mapOf(
                                "id" to id,
                                "name" to name,
                                "type" to LocalDropDiscovery.mapWireTypeToUi(wireType),
                                "ip" to ip,
                                "port" to peerPort,
                                "version" to LocalDropDiscovery.PROTOCOL_VERSION,
                                "lastSeenMs" to System.currentTimeMillis().toDouble()
                            )
                        )
                    }
                },
                onIncomingRequest = { payload -> sendEvent("onIncomingRequest", payload) },
                onProgress = { payload -> sendEvent("onTransferProgress", payload) }
            ).also { server = it }

            httpServer.updateDeviceName(activeName)
            val ok = httpServer.start()
            val ips = ensureClient().getLocalWifiIps()
            val ip = ips.firstOrNull() ?: "0.0.0.0"
            sendEvent(
                "onServerState",
                mapOf("running" to ok, "localIp" to ip, "localIps" to ips, "port" to safePort)
            )
            mapOf("running" to ok, "localIp" to ip, "localIps" to ips, "port" to safePort)
        }

        AsyncFunction("stopServer") {
            server?.stop()
            server = null
            val ips = ensureClient().getLocalWifiIps()
            val ip = ips.firstOrNull() ?: "0.0.0.0"
            sendEvent(
                "onServerState",
                mapOf("running" to false, "localIp" to ip, "localIps" to ips, "port" to currentHttpPort)
            )
        }

        AsyncFunction("startDiscovery") { httpPort: Int, deviceName: String ->
            val safeHttpPort = httpPort.coerceIn(1024, 65535)
            currentHttpPort = safeHttpPort
            val activeName = deviceName.trim().take(32).ifEmpty { resolvedDeviceName() }
            cachedDeviceName = activeName
            val disc = ensureDiscovery(safeHttpPort)
            disc.updateDeviceName(activeName)
            disc.start()
        }

        AsyncFunction("stopDiscovery") {
            discovery?.stop()
        }

        AsyncFunction("announceNow") {
            discovery?.announceNow()
        }

        AsyncFunction("updateDeviceName") { name: String ->
            val saved = persistDeviceName(name)
            server?.updateDeviceName(saved)
            discovery?.updateDeviceName(saved)
            saved
        }

        AsyncFunction("setSaveFolder") { _: String ->
            val location = ensureStorage().resetToDefault()
            sendEvent("onSaveLocationChanged", location.toMap())
            location.toMap()
        }

        AsyncFunction("respondToIncoming") { requestId: String, accepted: Boolean, reason: String? ->
            server?.resolveApproval(requestId, accepted, reason)
        }

        AsyncFunction("fetchPeerInfo").Coroutine { ip: String, port: Int ->
            withContext(Dispatchers.IO) {
                val peer = ensureClient().fetchPeerInfo(ip, port)
                val id = peer["id"] as? String
                val name = peer["name"] as? String
                val uiType = peer["type"] as? String ?: "desktop"
                val peerPort = (peer["port"] as? Number)?.toInt() ?: port
                if (!id.isNullOrEmpty() && !name.isNullOrEmpty()) {
                    discovery?.registerDirectPeer(
                        id = id,
                        name = name,
                        wireType = if (uiType == "desktop" || uiType == "laptop") "pc" else "mobile",
                        ip = ip,
                        peerPort = peerPort
                    )
                }
                peer
            }
        }

        AsyncFunction("sendHello").Coroutine { ip: String, port: Int ->
            withContext(Dispatchers.IO) {
                val peer = ensureClient().sendHello(
                    ip = ip,
                    port = port,
                    localId = localDeviceId,
                    localName = resolvedDeviceName(),
                    localHttpPort = currentHttpPort
                )
                val id = peer["id"] as? String
                val name = peer["name"] as? String
                val uiType = peer["type"] as? String ?: "desktop"
                val peerPort = (peer["port"] as? Number)?.toInt() ?: port
                if (!id.isNullOrEmpty() && !name.isNullOrEmpty()) {
                    discovery?.registerDirectPeer(
                        id = id,
                        name = name,
                        wireType = if (uiType == "desktop" || uiType == "laptop") "pc" else "mobile",
                        ip = ip,
                        peerPort = peerPort
                    )
                }
                peer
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
            storage = null
        }
    }
}
