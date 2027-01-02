package expo.modules.localdropnative

import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

class LocalDropNativeModule : Module() {
    private var server: LocalDropHttpServer? = null
    private var client: LocalDropHttpClient? = null
    private var discovery: LocalDropDiscovery? = null
    private var storage: LocalDropStorage? = null
    private var trustStore: LocalDropTrustStore? = null
    private var appsHelper: LocalDropApps? = null
    private var mediaHelper: LocalDropMedia? = null
    private var wifiLock: LocalDropWifiLock? = null
    private var currentHttpPort: Int = LocalDropDiscovery.HTTP_PORT
    private val streamStopExecutor = Executors.newSingleThreadExecutor()
    private val networkRefreshExecutor = Executors.newSingleThreadScheduledExecutor()
    private var pendingNetworkRefresh: ScheduledFuture<*>? = null
    private var networkMonitorsRegistered = false
    private var lanNetworkCallback: ConnectivityManager.NetworkCallback? = null
    private var defaultNetworkCallback: ConnectivityManager.NetworkCallback? = null
    private var wifiBroadcastReceiver: BroadcastReceiver? = null
    @Volatile private var discoveryDesiredActive = false
    @Volatile private var jsTransferForegroundActive = false
    @Volatile private var jsTransferForegroundTitle = "LocalDrop transfer"
    @Volatile private var jsTransferForegroundText = "Transfer in progress"

    private fun syncTransferForegroundService() {
        val ctx = appContext.reactContext?.applicationContext ?: return
        val (inActive, inWaiting) = server?.getIncomingTransferSummary() ?: (0 to 0)
        val outActive = client?.hasActiveUploads() == true
        when {
            inActive > 0 || outActive -> {
                LocalDropTransferService.update(
                    ctx,
                    "LocalDrop transfer",
                    "Transferring files on local network"
                )
            }
            inWaiting > 0 || jsTransferForegroundActive -> {
                val title = if (jsTransferForegroundActive) jsTransferForegroundTitle else "LocalDrop transfer"
                val text = if (jsTransferForegroundActive) jsTransferForegroundText else "Waiting for connection"
                LocalDropTransferService.update(ctx, title, text)
            }
            else -> {
                LocalDropTransferService.stop(ctx)
            }
        }
    }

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
        return client ?: LocalDropHttpClient(
            context = ctx,
            wifiLock = ensureWifiLock(),
            trustStore = ensureTrustStore(),
            onProgress = { event -> sendEvent("onTransferProgress", event) },
            onUploadActivityChanged = { syncTransferForegroundService() }
        ).also { client = it }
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
            onPeerLost = { payload -> sendEvent("onPeerLost", payload) },
            onNetworkInterfacesChanged = { scheduleNetworkRefresh(dropNonSticky = true) }
        ).also { discovery = it }
    }

    @Synchronized
    private fun registerNetworkMonitors() {
        if (networkMonitorsRegistered) return
        val ctx = appContext.reactContext?.applicationContext ?: return
        val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager

        if (cm != null) {
            val lanCb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    scheduleNetworkRefresh(dropNonSticky = true)
                }

                override fun onLost(network: Network) {
                    scheduleNetworkRefresh(dropNonSticky = true)
                }

                override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                    scheduleNetworkRefresh(dropNonSticky = false)
                }

                override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
                    scheduleNetworkRefresh(dropNonSticky = true)
                }
            }
            val request = NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET)
                .build()
            runCatching {
                cm.registerNetworkCallback(request, lanCb)
                lanNetworkCallback = lanCb
            }

            val defaultCb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    scheduleNetworkRefresh(dropNonSticky = false)
                }

                override fun onLost(network: Network) {
                    scheduleNetworkRefresh(dropNonSticky = false)
                }

                override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
                    scheduleNetworkRefresh(dropNonSticky = false)
                }
            }
            runCatching {
                cm.registerDefaultNetworkCallback(defaultCb)
                defaultNetworkCallback = defaultCb
            }
        }

        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                scheduleNetworkRefresh(dropNonSticky = true)
            }
        }
        val filter = IntentFilter().apply {
            addAction(WifiManager.WIFI_STATE_CHANGED_ACTION)
            @Suppress("DEPRECATION")
            addAction(ConnectivityManager.CONNECTIVITY_ACTION)
            addAction("android.net.wifi.WIFI_AP_STATE_CHANGED")
        }
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                ctx.registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
            } else {
                @Suppress("UnspecifiedRegisterReceiverFlag")
                ctx.registerReceiver(receiver, filter)
            }
            wifiBroadcastReceiver = receiver
        }
        networkMonitorsRegistered = true
    }

    @Synchronized
    private fun unregisterNetworkMonitors() {
        pendingNetworkRefresh?.cancel(false)
        pendingNetworkRefresh = null
        val ctx = appContext.reactContext?.applicationContext
        val cm = ctx?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        lanNetworkCallback?.let { cb -> runCatching { cm?.unregisterNetworkCallback(cb) } }
        lanNetworkCallback = null
        defaultNetworkCallback?.let { cb -> runCatching { cm?.unregisterNetworkCallback(cb) } }
        defaultNetworkCallback = null
        wifiBroadcastReceiver?.let { receiver -> runCatching { ctx?.unregisterReceiver(receiver) } }
        wifiBroadcastReceiver = null
        networkMonitorsRegistered = false
    }

    private fun scheduleNetworkRefresh(dropNonSticky: Boolean) {
        synchronized(networkRefreshExecutor) {
            pendingNetworkRefresh?.cancel(false)
            pendingNetworkRefresh = networkRefreshExecutor.schedule({
                runCatching {
                    val disc = discovery
                    if (discoveryDesiredActive && disc != null) {
                        disc.restart(dropNonStickyPeers = dropNonSticky)
                    }
                    emitCurrentServerState()
                }
            }, 350, TimeUnit.MILLISECONDS)
        }
    }

    private fun emitCurrentServerState() {
        val ips = runCatching { ensureClient().getLocalWifiIps() }.getOrDefault(emptyList())
        val ip = ips.firstOrNull() ?: "0.0.0.0"
        val isRunning = server?.isRunning() == true
        sendEvent(
            "onServerState",
            mapOf("running" to isRunning, "localIp" to ip, "localIps" to ips, "port" to currentHttpPort)
        )
    }

    private fun ensureStorage(): LocalDropStorage {
        val ctx = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
        cachedAppContext = ctx.applicationContext
        return storage ?: LocalDropStorage(ctx).also { storage = it }
    }

    private fun ensureTrustStore(): LocalDropTrustStore {
        val ctx = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
        return trustStore ?: LocalDropTrustStore(ctx.applicationContext).also { trustStore = it }
    }

    private fun ensureApps(): LocalDropApps {
        val ctx = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
        LocalDropInstallReceiver.currentActivityProvider = { appContext.currentActivity }
        LocalDropInstallReceiver.onInstallEvent = { payload ->
            sendEvent("onInstallStatus", payload)
        }
        return appsHelper ?: LocalDropApps(ctx.applicationContext).also { appsHelper = it }
    }

    private fun ensureMedia(): LocalDropMedia {
        val ctx = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
        return mediaHelper ?: LocalDropMedia(ctx.applicationContext).also { mediaHelper = it }
    }

    override fun definition() = ModuleDefinition {
        Name("LocalDropNative")

        OnCreate {
            appContext.reactContext?.applicationContext?.let { cachedAppContext = it }
            sharedIntentListener = { payload ->
                sendEvent("onSharedIntent", mapOf("items" to payload))
            }
        }

        Events(
            "onIncomingRequest",
            "onTransferProgress",
            "onServerState",
            "onPeerDiscovered",
            "onPeerLost",
            "onSaveLocationChanged",
            "onIncomingStreamRequest",
            "onStreamState",
            "onStreamStopped",
            "onInstallStatus",
            "onSharedIntent"
        )

        AsyncFunction("getPendingSharedIntent") {
            if (cachedAppContext == null) {
                appContext.reactContext?.applicationContext?.let { cachedAppContext = it }
            }
            val intent = consumePendingSharedIntent()
            if (intent != null) {
                parseSharedIntent(intent)
            } else {
                emptyList<Map<String, Any?>>()
            }
        }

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

            val ctx = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
            LocalDropStreamService.onStopRequested = {
                val active = server?.stopAllOutgoingStreams().orEmpty()
                active.forEach { session ->
                    streamStopExecutor.execute {
                        ensureClient().sendStreamStop(session.peerIp, session.peerPort, session.streamId)
                    }
                    sendEvent(
                        "onStreamStopped",
                        mapOf(
                            "streamId" to session.streamId,
                            "reason" to "Stopped from notification"
                        )
                    )
                }
            }

            val httpServer = server ?: LocalDropHttpServer(
                context = ctx.applicationContext,
                port = safePort,
                deviceId = localDeviceId,
                deviceName = activeName,
                wifiLock = ensureWifiLock(),
                storage = saveStorage,
                trustStore = ensureTrustStore(),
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
                onProgress = { payload -> sendEvent("onTransferProgress", payload) },
                onIncomingStreamRequest = { payload -> sendEvent("onIncomingStreamRequest", payload) },
                onStreamStopped = { streamId, reason ->
                    if (server?.hasActiveOutgoingStreams() != true) {
                        appContext.reactContext?.let { LocalDropStreamService.stop(it) }
                    }
                    sendEvent(
                        "onStreamStopped",
                        mapOf(
                            "streamId" to streamId,
                            "reason" to reason
                        )
                    )
                },
                onTransferActivityChanged = { syncTransferForegroundService() }
            ).also { server = it }

            httpServer.updateDeviceName(activeName)
            val ok = httpServer.start()
            registerNetworkMonitors()
            val ips = ensureClient().getLocalWifiIps()
            val ip = ips.firstOrNull() ?: "0.0.0.0"
            sendEvent(
                "onServerState",
                mapOf("running" to ok, "localIp" to ip, "localIps" to ips, "port" to safePort)
            )
            mapOf("running" to ok, "localIp" to ip, "localIps" to ips, "port" to safePort)
        }

        AsyncFunction("stopServer") {
            jsTransferForegroundActive = false
            appContext.reactContext?.let {
                LocalDropStreamService.stop(it.applicationContext)
                LocalDropTransferService.stop(it.applicationContext)
            }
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
            discoveryDesiredActive = true
            registerNetworkMonitors()
            val disc = ensureDiscovery(safeHttpPort)
            disc.updateDeviceName(activeName)
            disc.start()
        }

        AsyncFunction("stopDiscovery") {
            discoveryDesiredActive = false
            discovery?.stop()
        }

        AsyncFunction("restartDiscovery").Coroutine<Map<String, Any?>> {
            withContext(Dispatchers.IO) {
                discoveryDesiredActive = true
                registerNetworkMonitors()
                val disc = ensureDiscovery(currentHttpPort)
                disc.updateDeviceName(resolvedDeviceName())
                val started = disc.restart(dropNonStickyPeers = false)
                val ips = ensureClient().getLocalWifiIps()
                val ip = ips.firstOrNull() ?: "0.0.0.0"
                sendEvent(
                    "onServerState",
                    mapOf(
                        "running" to (server?.isRunning() == true),
                        "localIp" to ip,
                        "localIps" to ips,
                        "port" to currentHttpPort
                    )
                )
                mapOf(
                    "discovering" to started,
                    "multicastLockHeld" to disc.isMulticastLockHeld(),
                    "localIp" to ip,
                    "localIps" to ips
                )
            }
        }

        AsyncFunction("getDiscoveryStatus") {
            val ips = runCatching { ensureClient().getLocalWifiIps() }.getOrDefault(emptyList())
            mapOf(
                "discovering" to discoveryDesiredActive,
                "multicastLockHeld" to (discovery?.isMulticastLockHeld() == true),
                "localIp" to (ips.firstOrNull() ?: "0.0.0.0"),
                "localIps" to ips
            )
        }

        AsyncFunction("announceNow") {
            val disc = discovery
            if (disc != null && discoveryDesiredActive) {
                disc.announceNow()
            } else if (discoveryDesiredActive) {
                ensureDiscovery(currentHttpPort).start()
            }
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

        AsyncFunction("respondToIncoming") { requestId: String, accepted: Boolean, reason: String?, alwaysAccept: Boolean? ->
            server?.resolveApproval(requestId, accepted, reason, alwaysAccept == true)
        }

        AsyncFunction("getAutoReceiveMode") {
            ensureTrustStore().getAutoReceiveMode()
        }

        AsyncFunction("setAutoReceiveMode") { mode: String ->
            ensureTrustStore().setAutoReceiveMode(mode)
        }

        AsyncFunction("getTrustedDevices") {
            ensureTrustStore().listTrustedDevices()
        }

        AsyncFunction("removeTrustedDevice") { deviceId: String ->
            ensureTrustStore().removeTrustedDevice(deviceId)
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

        AsyncFunction("requestTransfer").Coroutine { ip: String, port: Int, sender: Map<String, Any?>, files: List<Map<String, Any?>>, targetPeerId: String?, targetPeerName: String?, targetPeerType: String?, folders: List<Map<String, Any?>>? ->
            withContext(Dispatchers.IO) {
                ensureClient().requestTransfer(
                    ip = ip,
                    port = port,
                    sender = sender,
                    files = files,
                    targetPeerId = targetPeerId?.trim().orEmpty(),
                    targetPeerName = targetPeerName?.trim().orEmpty(),
                    targetPeerType = targetPeerType?.trim().orEmpty().ifEmpty { "phone" },
                    folders = folders.orEmpty()
                )
            }
        }

        AsyncFunction("getActiveTransfers") {
            LocalDropTransferRegistry.snapshotList()
        }

        AsyncFunction("recordUiError") { source: String, message: String, stack: String? ->
            LocalDropTransferRegistry.recordUiError(source, message, stack)
            true
        }

        AsyncFunction("getUploadStatus").Coroutine { ip: String, port: Int, token: String, fileId: String ->
            withContext(Dispatchers.IO) {
                ensureClient().getUploadStatus(ip, port, token, fileId)
            }
        }

        AsyncFunction("setTransferForegroundState") { active: Boolean, title: String, text: String ->
            jsTransferForegroundActive = active
            jsTransferForegroundTitle = title.ifBlank { "LocalDrop transfer" }
            jsTransferForegroundText = text.ifBlank { "Waiting for connection" }
            syncTransferForegroundService()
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
            val textContent = params["textContent"] as? String
            val uriString = (params["uriString"] as? String).orEmpty()
            if (textContent == null && uriString.isEmpty()) {
                throw IllegalArgumentException("Missing file URI")
            }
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
                    startOffset = startOffset,
                    textContent = textContent
                )
            }
        }

        AsyncFunction("copyToClipboard").Coroutine { text: String ->
            withContext(Dispatchers.Main) {
                val ctx = appContext.reactContext ?: return@withContext false
                val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    ?: return@withContext false
                runCatching {
                    cm.setPrimaryClip(ClipData.newPlainText("LocalDrop", text))
                    true
                }.getOrDefault(false)
            }
        }

        AsyncFunction("cancelSession").Coroutine { ip: String, port: Int, sessionId: String, token: String, fileId: String? ->
            val cleanFileId = fileId?.trim().orEmpty()
            if (cleanFileId.isNotEmpty()) {
                server?.cancelLocalFile(sessionId, cleanFileId)
            } else {
                server?.cancelLocalSession(sessionId)
            }
            withContext(Dispatchers.IO) {
                ensureClient().cancelSession(ip, port, sessionId, token, cleanFileId.ifEmpty { null })
            }
        }

        AsyncFunction("getInstalledApps").Coroutine<List<Map<String, Any?>>> {
            withContext(Dispatchers.IO) {
                ensureApps().listInstalledApps()
            }
        }

        AsyncFunction("prepareAppArchive").Coroutine { packageName: String ->
            withContext(Dispatchers.IO) {
                ensureApps().prepareAppArchive(packageName)
            }
        }

        AsyncFunction("canRequestPackageInstalls") {
            ensureApps().canRequestPackageInstalls()
        }

        AsyncFunction("installPackage").Coroutine { savedUri: String?, savedPath: String?, fileName: String? ->
            withContext(Dispatchers.IO) {
                ensureApps().installPackage(savedUri, savedPath, fileName, appContext.currentActivity)
            }
        }

        AsyncFunction("queryMedia").Coroutine { kind: String, limit: Int, offset: Int ->
            withContext(Dispatchers.IO) {
                ensureMedia().queryMedia(kind, limit, offset)
            }
        }

        AsyncFunction("getMediaThumbnail").Coroutine { uriString: String, kind: String ->
            withContext(Dispatchers.IO) {
                ensureMedia().getMediaThumbnail(uriString, kind)
            }
        }

        AsyncFunction("enumerateSafFolder").Coroutine { treeUriString: String ->
            withContext(Dispatchers.IO) {
                ensureMedia().enumerateSafFolder(treeUriString)
            }
        }

        AsyncFunction("startStream").Coroutine { params: Map<String, Any?> ->
            val peerIp = (params["ip"] as? String)?.trim()
                ?: throw IllegalArgumentException("Missing peer IP")
            val peerPort = (params["port"] as? Number)?.toInt() ?: LocalDropDiscovery.HTTP_PORT
            val peerName = (params["peerName"] as? String)?.trim().orEmpty().ifEmpty { "Nearby device" }
            val uriString = (params["uriString"] as? String)?.trim()
                ?: throw IllegalArgumentException("Missing media file URI")
            val fileName = (params["fileName"] as? String)?.trim()
                ?: throw IllegalArgumentException("Missing media file name")
            val size = (params["size"] as? Number)?.toLong() ?: 0L
            val mime = params["mime"] as? String

            val httpServer = server ?: throw IllegalStateException("Local server is not running")
            val ctx = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
            require(LocalDropSecurity.isValidLanIpv4(peerIp)) { "Invalid peer IP address" }

            val localIp = ensureClient().getBestLocalIpForPeer(peerIp)
            if (localIp == "0.0.0.0") {
                throw IllegalStateException("No local Wi-Fi or hotspot IP found")
            }

            val streamId = LocalDropSecurity.generateId("strm")
            val key = LocalDropSecurity.generateToken()
            val session = httpServer.registerOutgoingStream(
                streamId = streamId,
                key = key,
                uriString = uriString,
                fileName = fileName,
                size = size,
                mime = mime.orEmpty(),
                peerIp = peerIp,
                peerPort = peerPort,
                peerName = peerName
            )

            val encodedName = LocalDropSecurity.encodePathSegment(session.fileName)
            val streamUrl = "http://$localIp:$currentHttpPort/stream/${session.streamId}/$encodedName?key=$key"

            LocalDropStreamService.start(ctx.applicationContext, session.fileName, session.peerName)

            sendEvent(
                "onStreamState",
                mapOf(
                    "streamId" to session.streamId,
                    "status" to "waiting",
                    "fileName" to session.fileName,
                    "size" to session.size.toDouble(),
                    "mime" to session.mime,
                    "url" to streamUrl,
                    "peerIp" to peerIp,
                    "peerPort" to peerPort,
                    "peerName" to peerName
                )
            )

            try {
                val res = withContext(Dispatchers.IO) {
                    ensureClient().sendStreamRequest(
                        ip = peerIp,
                        port = peerPort,
                        senderId = localDeviceId,
                        senderName = resolvedDeviceName(),
                        streamId = session.streamId,
                        fileName = session.fileName,
                        size = session.size,
                        mime = session.mime,
                        url = streamUrl
                    )
                }
                val accepted = res["accepted"] as? Boolean ?: false
                val status = (res["status"] as? Number)?.toInt() ?: 0
                val reason = res["reason"] as? String

                if (!accepted || session.stopped.get()) {
                    httpServer.stopOutgoingStream(session.streamId)
                    if (!httpServer.hasActiveOutgoingStreams()) {
                        LocalDropStreamService.stop(ctx.applicationContext)
                    }
                    sendEvent(
                        "onStreamState",
                        mapOf(
                            "streamId" to session.streamId,
                            "status" to "stopped",
                            "reason" to (reason ?: "Stream declined")
                        )
                    )
                    mapOf(
                        "ok" to false,
                        "accepted" to false,
                        "streamId" to session.streamId,
                        "status" to status,
                        "reason" to (reason ?: "Stream declined")
                    )
                } else {
                    sendEvent(
                        "onStreamState",
                        mapOf(
                            "streamId" to session.streamId,
                            "status" to "active",
                            "fileName" to session.fileName,
                            "size" to session.size.toDouble(),
                            "mime" to session.mime,
                            "url" to streamUrl,
                            "peerIp" to peerIp,
                            "peerPort" to peerPort,
                            "peerName" to peerName
                        )
                    )
                    mapOf(
                        "ok" to true,
                        "accepted" to true,
                        "streamId" to session.streamId,
                        "fileName" to session.fileName,
                        "size" to session.size.toDouble(),
                        "mime" to session.mime,
                        "url" to streamUrl,
                        "status" to status
                    )
                }
            } catch (e: Exception) {
                httpServer.stopOutgoingStream(session.streamId)
                if (!httpServer.hasActiveOutgoingStreams()) {
                    LocalDropStreamService.stop(ctx.applicationContext)
                }
                val msg = e.message ?: "Could not reach receiver"
                sendEvent(
                    "onStreamState",
                    mapOf(
                        "streamId" to session.streamId,
                        "status" to "stopped",
                        "reason" to msg
                    )
                )
                mapOf(
                    "ok" to false,
                    "accepted" to false,
                    "streamId" to session.streamId,
                    "reason" to msg
                )
            }
        }

        AsyncFunction("stopStream").Coroutine { streamId: String, peerIp: String, peerPort: Int ->
            val removed = server?.stopOutgoingStream(streamId)
            if (server?.hasActiveOutgoingStreams() != true) {
                appContext.reactContext?.let { LocalDropStreamService.stop(it.applicationContext) }
            }
            val targetIp = removed?.peerIp ?: peerIp
            val targetPort = removed?.peerPort ?: peerPort
            withContext(Dispatchers.IO) {
                ensureClient().sendStreamStop(targetIp, targetPort, streamId)
            }
        }

        AsyncFunction("respondToIncomingStream") { requestId: String, accepted: Boolean, reason: String? ->
            server?.resolveStreamApproval(requestId, accepted, reason) ?: false
        }

        AsyncFunction("openExternalPlayer") { url: String, mime: String, fileName: String? ->
            val ctx = appContext.reactContext ?: return@AsyncFunction mapOf(
                "opened" to false,
                "noPlayer" to false,
                "message" to "App context unavailable"
            )
            if (!LocalDropSecurity.isValidStreamUrl(url)) {
                return@AsyncFunction mapOf(
                    "opened" to false,
                    "noPlayer" to false,
                    "message" to "Blocked invalid stream URL"
                )
            }
            val safeName = LocalDropSecurity.sanitizeFileName(fileName.orEmpty().ifEmpty { "stream" })
            val resolvedMime = LocalDropSecurity.inferMediaMime(safeName, mime)
            if (!LocalDropSecurity.isMediaMime(resolvedMime)) {
                return@AsyncFunction mapOf(
                    "opened" to false,
                    "noPlayer" to true,
                    "message" to "No media player can open this format. Install VLC to play it."
                )
            }

            val parsedUri = Uri.parse(url)
            val primaryIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(parsedUri, resolvedMime)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                putExtra("title", safeName)
            }

            try {
                ctx.startActivity(primaryIntent)
                return@AsyncFunction mapOf("opened" to true, "noPlayer" to false, "message" to null)
            } catch (_: ActivityNotFoundException) {
                // Retry with a broad video/* or audio/* MIME type in case a player does not list the exact subtype.
                val fallbackMime = if (resolvedMime.startsWith("audio/")) "audio/*" else "video/*"
                val fallbackIntent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(parsedUri, fallbackMime)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    putExtra("title", safeName)
                }
                return@AsyncFunction try {
                    ctx.startActivity(fallbackIntent)
                    mapOf("opened" to true, "noPlayer" to false, "message" to null)
                } catch (_: ActivityNotFoundException) {
                    mapOf(
                        "opened" to false,
                        "noPlayer" to true,
                        "message" to "No media player can open this stream. Install VLC to play it."
                    )
                }
            } catch (e: Exception) {
                return@AsyncFunction mapOf(
                    "opened" to false,
                    "noPlayer" to false,
                    "message" to (e.message ?: "Could not open media player")
                )
            }
        }

        OnDestroy {
            discoveryDesiredActive = false
            unregisterNetworkMonitors()
            LocalDropStreamService.onStopRequested = null
            LocalDropInstallReceiver.currentActivityProvider = null
            LocalDropInstallReceiver.onInstallEvent = null
            sharedIntentListener = null
            jsTransferForegroundActive = false
            appContext.reactContext?.let {
                LocalDropStreamService.stop(it.applicationContext)
                LocalDropTransferService.stop(it.applicationContext)
            }
            discovery?.destroy()
            discovery = null
            server?.stop()
            server = null
            wifiLock?.forceRelease()
            wifiLock = null
            storage = null
            trustStore = null
            appsHelper = null
            mediaHelper = null
            streamStopExecutor.shutdownNow()
            networkRefreshExecutor.shutdownNow()
        }
    }

    companion object {
        @Volatile
        private var sharedIntentListener: ((List<Map<String, Any?>>) -> Unit)? = null

        @Volatile
        private var pendingSharedIntent: Intent? = null

        fun notifySharedIntent(intent: Intent) {
            pendingSharedIntent = intent
            val listener = sharedIntentListener ?: return
            val parsed = parseSharedIntent(intent)
            if (parsed.isNotEmpty()) {
                listener.invoke(parsed)
            }
        }

        private fun consumePendingSharedIntent(): Intent? =
            pendingSharedIntent.also { pendingSharedIntent = null }

        private fun parseSharedIntent(intent: Intent): List<Map<String, Any?>> {
            val action = intent.action ?: return emptyList()
            if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) {
                return emptyList()
            }
            val list = mutableListOf<Map<String, Any?>>()
            val uris = mutableListOf<Uri>()
            val seenUris = mutableSetOf<String>()

            fun addUri(uri: Uri?) {
                if (uri == null) return
                val key = uri.toString()
                if (seenUris.add(key)) uris.add(uri)
            }

            if (action == Intent.ACTION_SEND) {
                val uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    (intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri)
                }
                addUri(uri)
            } else if (action == Intent.ACTION_SEND_MULTIPLE) {
                val extraList = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
                }
                if (extraList != null) {
                    for (u in extraList) {
                        addUri(u)
                    }
                }
            }

            val clipData = intent.clipData
            val clipTexts = mutableListOf<String>()
            if (clipData != null) {
                for (i in 0 until clipData.itemCount) {
                    val item = clipData.getItemAt(i)
                    addUri(item.uri)
                    item.text?.toString()?.let { if (it.isNotBlank()) clipTexts.add(it) }
                }
            }

            val extraText = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
            val textCandidates = mutableListOf<String>()
            if (!extraText.isNullOrBlank()) textCandidates.add(extraText)
            for (t in clipTexts) {
                if (!textCandidates.contains(t)) textCandidates.add(t)
            }

            if (uris.isEmpty() && textCandidates.isNotEmpty()) {
                val ctx = cachedAppContext
                val text = textCandidates.first()
                val bytes = text.toByteArray(Charsets.UTF_8)
                if (ctx != null) {
                    runCatching {
                        val dir = java.io.File(ctx.cacheDir, "shared_intents").apply { mkdirs() }
                        val fileName = "shared_text_${System.currentTimeMillis()}.txt"
                        val file = java.io.File(dir, fileName)
                        file.writeBytes(bytes)
                        list.add(
                            mapOf(
                                "uriString" to Uri.fromFile(file).toString(),
                                "fileName" to LocalDropSecurity.sanitizeFileName(fileName),
                                "size" to bytes.size.toDouble(),
                                "mimeType" to "text/plain"
                            )
                        )
                    }
                }
            }

            val resolver = cachedAppContext?.contentResolver

            for ((idx, uri) in uris.withIndex()) {
                var fileName = uri.lastPathSegment?.substringAfterLast('/') ?: "shared_file_$idx"
                var size = 0L
                var mimeType = intent.type ?: "application/octet-stream"

                if (resolver != null) {
                    runCatching {
                        resolver.getType(uri)?.let { if (it.isNotBlank()) mimeType = it }
                    }
                    runCatching {
                        resolver.query(uri, null, null, null, null)?.use { cursor ->
                            if (cursor.moveToFirst()) {
                                val nameIdx = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
                                val sizeIdx = cursor.getColumnIndex(android.provider.OpenableColumns.SIZE)
                                if (nameIdx >= 0) {
                                    val n = cursor.getString(nameIdx)
                                    if (!n.isNullOrBlank()) fileName = n
                                }
                                if (sizeIdx >= 0) {
                                    val s = cursor.getLong(sizeIdx)
                                    if (s >= 0) size = s
                                }
                            }
                        }
                    }
                }

                if (size <= 0L && resolver != null) {
                    runCatching {
                        resolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
                            size = afd.declaredLength
                        }
                    }
                }

                list.add(
                    mapOf(
                        "uriString" to uri.toString(),
                        "fileName" to LocalDropSecurity.sanitizeFileName(fileName),
                        "size" to size.toDouble(),
                        "mimeType" to mimeType
                    )
                )
            }
            return list
        }

        private var cachedAppContext: Context? = null
    }
}
