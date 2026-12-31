package expo.modules.localdropnative

import android.content.Context
import android.net.wifi.WifiManager
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.MulticastSocket
import java.net.NetworkInterface
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

data class DiscoveredPeerEntry(
    val id: String,
    val name: String,
    val type: String,
    val ip: String,
    val port: Int,
    val version: Int,
    val sticky: Boolean,
    @Volatile var lastSeenMs: Long
)

/**
 * Automatic LAN discovery implementing the exact localdrop v1 wire format:
 * - UDP port 45454
 * - Every 2s, sends JSON to multicast 224.0.0.167 and each active interface's broadcast address:
 *   {"app":"droplink","v":1,"id":"<uuid>","name":"<device name>","type":"mobile","port":45455}
 * - Ignores own id, takes peer IP strictly from the UDP packet source address
 * - Replies directly (unicast) with the same JSON plus "reply":true
 * - Never answers a packet that already has "reply":true
 * - Shows devices instantly; removes non-sticky peers after 6s of silence
 * - Holds WifiManager.MulticastLock while active
 */
class LocalDropDiscovery(
    private val context: Context,
    private val deviceId: String,
    @Volatile private var deviceName: String,
    private val discoveryPort: Int = DISCOVERY_PORT,
    private val httpPort: Int = HTTP_PORT,
    private val onPeerDiscovered: (Map<String, Any?>) -> Unit,
    private val onPeerLost: (Map<String, Any?>) -> Unit,
    private val onNetworkInterfacesChanged: () -> Unit = {}
) {
    companion object {
        const val APP_ID = "droplink"
        const val MULTICAST_GROUP = "224.0.0.167"
        const val DISCOVERY_PORT = 45454
        const val HTTP_PORT = 45455
        const val ANNOUNCE_INTERVAL_MS = 2_000L
        const val PEER_TIMEOUT_MS = 6_000L
        const val SWEEP_INTERVAL_MS = 500L
        const val MAX_PACKET_BYTES = 2_048
        const val PROTOCOL_VERSION = 1

        fun mapWireTypeToUi(wireType: String): String = when (wireType.lowercase()) {
            "pc", "desktop" -> "desktop"
            "laptop" -> "laptop"
            "tablet" -> "tablet"
            else -> "phone"
        }
    }

    private val running = AtomicBoolean(false)
    private val peers = ConcurrentHashMap<String, DiscoveredPeerEntry>()
    private val allowedWireTypes = setOf("pc", "mobile")

    @Volatile
    private var multicastLock: WifiManager.MulticastLock? = null
    private var multicastSocket: MulticastSocket? = null
    private var sendSocket: DatagramSocket? = null
    private var scheduler: ScheduledExecutorService? = null
    private val listenerExecutor = Executors.newSingleThreadExecutor()
    private val replyExecutor = Executors.newSingleThreadExecutor()
    @Volatile
    private var lastInterfaceSignature: String = ""

    fun isMulticastLockHeld(): Boolean = multicastLock?.isHeld == true

    fun updateDeviceName(name: String) {
        val cleaned = name.trim().take(32)
        if (cleaned.isNotEmpty()) {
            deviceName = cleaned
            if (running.get()) {
                announceNow()
            }
        }
    }

    @Synchronized
    fun start(preservePeers: Boolean = false): Boolean {
        if (running.getAndSet(true)) return true
        return try {
            acquireMulticastLock()
            val group = InetAddress.getByName(MULTICAST_GROUP)
            val mSocket = MulticastSocket(null).apply {
                reuseAddress = true
                broadcast = true
                soTimeout = 1_500
                timeToLive = 4
                bind(InetSocketAddress(discoveryPort))
            }
            val ifaces = activeIpv4Interfaces()
            lastInterfaceSignature = computeInterfaceSignature(ifaces)
            joinAllActiveInterfaces(mSocket, group, ifaces)
            multicastSocket = mSocket

            sendSocket = DatagramSocket().apply {
                reuseAddress = true
                broadcast = true
            }

            listenerExecutor.execute { listenLoop(mSocket) }

            val exec = Executors.newSingleThreadScheduledExecutor()
            scheduler = exec
            // Immediate announce on launch, then every 2s
            exec.scheduleAtFixedRate({ safeBroadcast() }, 0L, ANNOUNCE_INTERVAL_MS, TimeUnit.MILLISECONDS)
            // Sweep silent peers every 500ms (drop after 6s of silence)
            exec.scheduleAtFixedRate({ sweepSilentPeers() }, SWEEP_INTERVAL_MS, SWEEP_INTERVAL_MS, TimeUnit.MILLISECONDS)
            true
        } catch (_: Exception) {
            stop(clearPeers = !preservePeers)
            false
        }
    }

    @Synchronized
    fun restart(dropNonStickyPeers: Boolean = false): Boolean {
        if (dropNonStickyPeers) {
            val iterator = peers.entries.iterator()
            while (iterator.hasNext()) {
                val (id, entry) = iterator.next()
                if (!entry.sticky) {
                    iterator.remove()
                    onPeerLost(mapOf("id" to id, "ip" to entry.ip))
                }
            }
        }
        stop(clearPeers = false)
        return start(preservePeers = true)
    }

    @Synchronized
    fun stop(clearPeers: Boolean = true) {
        running.set(false)
        scheduler?.shutdownNow()
        scheduler = null
        try {
            multicastSocket?.close()
        } catch (_: Exception) {
            // ignore close error
        }
        multicastSocket = null
        try {
            sendSocket?.close()
        } catch (_: Exception) {
            // ignore close error
        }
        sendSocket = null
        releaseMulticastLock()
        if (clearPeers) {
            peers.clear()
            lastInterfaceSignature = ""
        }
    }

    fun destroy() {
        stop(clearPeers = true)
        listenerExecutor.shutdownNow()
        replyExecutor.shutdownNow()
    }

    fun announceNow() {
        if (!running.get()) return
        replyExecutor.execute { safeBroadcast() }
    }

    /**
     * Registers a peer learned via QR scan (GET /info) or incoming POST /hello.
     * Marked sticky so it stays listed even on hotspots that block UDP multicast/broadcast.
     */
    fun registerDirectPeer(
        id: String,
        name: String,
        wireType: String,
        ip: String,
        peerPort: Int,
        version: Int = PROTOCOL_VERSION
    ): Map<String, Any?>? {
        if (id.isEmpty() || id == deviceId || !LocalDropSecurity.isValidLanIpv4(ip)) return null
        val uiType = mapWireTypeToUi(wireType)
        val entry = DiscoveredPeerEntry(
            id = id,
            name = name.trim().take(48).ifEmpty { "Device" },
            type = uiType,
            ip = ip,
            port = peerPort.coerceIn(1024, 65535),
            version = version,
            sticky = true,
            lastSeenMs = System.currentTimeMillis()
        )
        peers[id] = entry
        val map = entryToMap(entry)
        onPeerDiscovered(map)
        return map
    }

    private fun entryToMap(entry: DiscoveredPeerEntry): Map<String, Any?> = mapOf(
        "id" to entry.id,
        "name" to entry.name,
        "type" to entry.type,
        "ip" to entry.ip,
        "port" to entry.port,
        "version" to entry.version,
        "lastSeenMs" to entry.lastSeenMs.toDouble()
    )

    @Synchronized
    private fun acquireMulticastLock() {
        val wifiManager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return
        val lock = multicastLock ?: wifiManager.createMulticastLock("localdrop:MulticastLock").apply {
            setReferenceCounted(false)
        }.also { multicastLock = it }
        runCatching {
            if (!lock.isHeld) {
                lock.acquire()
            }
        }
    }

    @Synchronized
    private fun releaseMulticastLock() {
        try {
            multicastLock?.let { lock ->
                if (lock.isHeld) lock.release()
            }
        } catch (_: Exception) {
            // ignore release error
        }
        multicastLock = null
    }

    private fun activeIpv4Interfaces(): List<NetworkInterface> {
        val result = mutableListOf<NetworkInterface>()
        val all = runCatching { NetworkInterface.getNetworkInterfaces() }.getOrNull() ?: return result
        for (intf in all) {
            try {
                if (!intf.isUp || intf.isLoopback) continue
                val name = intf.name.lowercase()
                if (name.startsWith("rmnet") ||
                    name.startsWith("ccmni") ||
                    name.startsWith("pdp") ||
                    name.startsWith("clat") ||
                    name.startsWith("v4-rmnet") ||
                    name.startsWith("tun") ||
                    name.startsWith("ppp") ||
                    name.startsWith("dummy")
                ) {
                    continue
                }
                val hasIpv4 = intf.interfaceAddresses.any { ia ->
                    val addr = ia.address
                    addr is Inet4Address && !addr.isLoopbackAddress && !addr.isMulticastAddress && !addr.isAnyLocalAddress
                }
                if (hasIpv4) result.add(intf)
            } catch (_: Exception) {
                // skip interface
            }
        }
        return result
    }

    private fun computeInterfaceSignature(interfaces: List<NetworkInterface>): String {
        val parts = mutableListOf<String>()
        for (intf in interfaces) {
            for (ia in intf.interfaceAddresses) {
                val addr = ia.address
                if (addr is Inet4Address && !addr.isLoopbackAddress) {
                    parts.add("${intf.name}=${addr.hostAddress}")
                }
            }
        }
        parts.sort()
        return parts.joinToString("|")
    }

    private fun joinAllActiveInterfaces(
        socket: MulticastSocket,
        group: InetAddress,
        interfaces: List<NetworkInterface> = activeIpv4Interfaces()
    ) {
        for (intf in interfaces) {
            try {
                socket.joinGroup(InetSocketAddress(group, discoveryPort), intf)
            } catch (_: Exception) {
                // interface may reject multicast (e.g. certain hotspot drivers)
            }
        }
    }

    private fun buildAnnouncementBytes(isReply: Boolean): ByteArray {
        val json = JSONObject()
            .put("app", APP_ID)
            .put("v", PROTOCOL_VERSION)
            .put("id", deviceId)
            .put("name", deviceName)
            .put("type", "mobile")
            .put("port", httpPort)
        if (isReply) {
            json.put("reply", true)
        }
        return json.toString().toByteArray(Charsets.UTF_8)
    }

    private fun safeReply(senderAddr: InetAddress) {
        if (!running.get()) return
        val socket = sendSocket ?: return
        val bytes = buildAnnouncementBytes(isReply = true)
        runCatching {
            socket.send(DatagramPacket(bytes, bytes.size, senderAddr, discoveryPort))
        }
    }

    private fun safeBroadcast() {
        if (!running.get()) return
        if (!isMulticastLockHeld()) {
            acquireMulticastLock()
        }
        val bytes = buildAnnouncementBytes(isReply = false)
        val mSocket = multicastSocket
        val bSocket = sendSocket
        val group = runCatching { InetAddress.getByName(MULTICAST_GROUP) }.getOrNull() ?: return
        val limitedBroadcast = runCatching { InetAddress.getByName("255.255.255.255") }.getOrNull()

        val ifaces = activeIpv4Interfaces()
        val sig = computeInterfaceSignature(ifaces)
        if (sig != lastInterfaceSignature) {
            lastInterfaceSignature = sig
            onNetworkInterfacesChanged()
        }

        // Re-join any newly brought-up interfaces (e.g. hotspot toggled on)
        if (mSocket != null) {
            joinAllActiveInterfaces(mSocket, group, ifaces)
        }

        val sentBroadcasts = HashSet<String>()
        for (intf in ifaces) {
            if (mSocket != null) {
                runCatching {
                    mSocket.networkInterface = intf
                    mSocket.send(DatagramPacket(bytes, bytes.size, group, discoveryPort))
                }
            }
            if (bSocket != null) {
                for (ia in intf.interfaceAddresses) {
                    val addr = ia.address
                    if (addr !is Inet4Address || addr.isLoopbackAddress) continue
                    val fallbackPrefix: Short = if (addr.isSiteLocalAddress) 24 else ia.networkPrefixLength
                    val broadcast = ia.broadcast
                        ?: computeSubnetBroadcast(addr, ia.networkPrefixLength)
                        ?: computeSubnetBroadcast(addr, fallbackPrefix)
                        ?: continue
                    val key = broadcast.hostAddress ?: continue
                    if (sentBroadcasts.add(key)) {
                        runCatching {
                            bSocket.send(DatagramPacket(bytes, bytes.size, broadcast, discoveryPort))
                        }
                    }
                }
            }
        }

        // Also send limited broadcast as a hotspot fallback when interface broadcast is absent.
        if (bSocket != null && limitedBroadcast != null && sentBroadcasts.isEmpty()) {
            runCatching {
                bSocket.send(DatagramPacket(bytes, bytes.size, limitedBroadcast, discoveryPort))
            }
        }
    }

    private fun computeSubnetBroadcast(addr: Inet4Address, prefixLength: Short): InetAddress? {
        val prefix = prefixLength.toInt()
        if (prefix !in 1..30) return null
        return runCatching {
            val ipBytes = addr.address
            val mask = if (prefix == 0) 0 else (-1 shl (32 - prefix))
            val ipInt = ((ipBytes[0].toInt() and 0xFF) shl 24) or
                ((ipBytes[1].toInt() and 0xFF) shl 16) or
                ((ipBytes[2].toInt() and 0xFF) shl 8) or
                (ipBytes[3].toInt() and 0xFF)
            val bcastInt = ipInt or mask.inv()
            val out = byteArrayOf(
                ((bcastInt ushr 24) and 0xFF).toByte(),
                ((bcastInt ushr 16) and 0xFF).toByte(),
                ((bcastInt ushr 8) and 0xFF).toByte(),
                (bcastInt and 0xFF).toByte()
            )
            InetAddress.getByAddress(out)
        }.getOrNull()
    }

    private fun listenLoop(socket: MulticastSocket) {
        val buffer = ByteArray(MAX_PACKET_BYTES)
        while (running.get() && !socket.isClosed) {
            try {
                val packet = DatagramPacket(buffer, buffer.size)
                socket.receive(packet)
                if (packet.length <= 0 || packet.length > MAX_PACKET_BYTES) continue
                val text = String(packet.data, packet.offset, packet.length, Charsets.UTF_8)
                val senderAddr = packet.address ?: continue
                val senderIp = (senderAddr.hostAddress ?: continue).removePrefix("::ffff:")
                handleIncomingAnnouncement(text, senderIp, senderAddr)
            } catch (_: Exception) {
                // timeout or closed socket
            }
        }
    }

    private fun handleIncomingAnnouncement(raw: String, senderIp: String, senderAddr: InetAddress) {
        if (!LocalDropSecurity.isValidLanIpv4(senderIp)) return
        val json = runCatching { JSONObject(raw) }.getOrNull() ?: return

        val app = json.optString("app", "")
        val version = json.optInt("v", -1)
        val id = json.optString("id", "").trim()
        val name = json.optString("name", "").trim()
        val wireType = json.optString("type", "").trim().lowercase()
        val peerPort = json.optInt("port", -1)
        val isReply = json.optBoolean("reply", false)

        if (app != APP_ID) return
        if (version != PROTOCOL_VERSION) return
        if (id.isEmpty() || id.length > 64) return
        if (id == deviceId) return // ignore self across all interfaces
        if (name.isEmpty() || name.length > 48) return
        if (wireType !in allowedWireTypes) return
        if (peerPort !in 1024..65535) return

        val existing = peers[id]
        val entry = DiscoveredPeerEntry(
            id = id,
            name = name,
            type = mapWireTypeToUi(wireType),
            ip = senderIp, // always take IP from the packet source address
            port = peerPort,
            version = version,
            sticky = existing?.sticky ?: false,
            lastSeenMs = System.currentTimeMillis()
        )
        peers[id] = entry
        onPeerDiscovered(entryToMap(entry))

        // Reply directly with "reply":true; never answer a reply.
        if (!isReply) {
            replyExecutor.execute { safeReply(senderAddr) }
        }
    }

    private fun sweepSilentPeers() {
        val now = System.currentTimeMillis()
        val iterator = peers.entries.iterator()
        while (iterator.hasNext()) {
            val (id, entry) = iterator.next()
            if (!entry.sticky && now - entry.lastSeenMs > PEER_TIMEOUT_MS) {
                iterator.remove()
                onPeerLost(
                    mapOf(
                        "id" to id,
                        "ip" to entry.ip
                    )
                )
            }
        }
    }
}
