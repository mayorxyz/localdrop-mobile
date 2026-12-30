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
    @Volatile var lastSeenMs: Long
)

/**
 * Automatic LAN discovery over UDP multicast (224.0.0.167:53318)
 * with subnet broadcast fallback across all active IPv4 interfaces (Wi-Fi + hotspot).
 *
 * Protocol message (unchanged): { id, name, type, port, version }
 * - Announces immediately on start and every 3s
 * - Replies immediately when a new peer is heard
 * - Ignores self (matching local device id)
 * - Removes peers after 10s of silence
 * - Holds WifiManager.MulticastLock while active
 */
class LocalDropDiscovery(
    private val context: Context,
    private val deviceId: String,
    @Volatile private var deviceName: String,
    private val port: Int,
    private val onPeerDiscovered: (Map<String, Any?>) -> Unit,
    private val onPeerLost: (Map<String, Any?>) -> Unit
) {
    companion object {
        const val MULTICAST_GROUP = "224.0.0.167"
        const val ANNOUNCE_INTERVAL_MS = 3_000L
        const val PEER_TIMEOUT_MS = 10_000L
        const val SWEEP_INTERVAL_MS = 1_000L
        const val MAX_PACKET_BYTES = 2_048
        const val PROTOCOL_VERSION = 1
    }

    private val running = AtomicBoolean(false)
    private val peers = ConcurrentHashMap<String, DiscoveredPeerEntry>()
    private val allowedTypes = setOf("phone", "tablet", "desktop", "laptop")

    private var multicastLock: WifiManager.MulticastLock? = null
    private var multicastSocket: MulticastSocket? = null
    private var broadcastSendSocket: DatagramSocket? = null
    private var scheduler: ScheduledExecutorService? = null
    private val listenerExecutor = Executors.newSingleThreadExecutor()

    fun updateDeviceName(name: String) {
        deviceName = name.trim().take(48).ifEmpty { "LocalDrop Android" }
        if (running.get()) {
            announceNow()
        }
    }

    fun start(): Boolean {
        if (running.getAndSet(true)) return true
        return try {
            acquireMulticastLock()
            val group = InetAddress.getByName(MULTICAST_GROUP)
            val mSocket = MulticastSocket(null).apply {
                reuseAddress = true
                soTimeout = 1_500
                bind(InetSocketAddress(port))
            }
            joinAllActiveInterfaces(mSocket, group)
            multicastSocket = mSocket

            broadcastSendSocket = DatagramSocket().apply {
                reuseAddress = true
                broadcast = true
            }

            listenerExecutor.execute { listenLoop(mSocket) }

            val exec = Executors.newSingleThreadScheduledExecutor()
            scheduler = exec
            // Immediate announce on launch, then every 3s
            exec.scheduleAtFixedRate({ safeAnnounce() }, 0L, ANNOUNCE_INTERVAL_MS, TimeUnit.MILLISECONDS)
            // Sweep silent peers every 1s (drop after 10s of silence)
            exec.scheduleAtFixedRate({ sweepSilentPeers() }, SWEEP_INTERVAL_MS, SWEEP_INTERVAL_MS, TimeUnit.MILLISECONDS)
            true
        } catch (_: Exception) {
            stop()
            false
        }
    }

    fun stop() {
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
            broadcastSendSocket?.close()
        } catch (_: Exception) {
            // ignore close error
        }
        broadcastSendSocket = null
        releaseMulticastLock()
        peers.clear()
    }

    fun destroy() {
        stop()
        listenerExecutor.shutdownNow()
    }

    fun announceNow() {
        if (!running.get()) return
        listenerExecutor.execute { safeAnnounce() }
    }

    private fun acquireMulticastLock() {
        val wifiManager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return
        val lock = multicastLock ?: wifiManager.createMulticastLock("LocalDrop:MulticastLock").apply {
            setReferenceCounted(false)
        }.also { multicastLock = it }
        if (!lock.isHeld) {
            lock.acquire()
        }
    }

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
        val all = NetworkInterface.getNetworkInterfaces() ?: return result
        for (intf in all) {
            try {
                if (!intf.isUp || intf.isLoopback) continue
                val hasIpv4 = intf.interfaceAddresses.any { ia ->
                    val addr = ia.address
                    addr is Inet4Address && !addr.isLoopbackAddress
                }
                if (hasIpv4) result.add(intf)
            } catch (_: Exception) {
                // skip interface
            }
        }
        return result
    }

    private fun joinAllActiveInterfaces(socket: MulticastSocket, group: InetAddress) {
        for (intf in activeIpv4Interfaces()) {
            try {
                socket.joinGroup(InetSocketAddress(group, port), intf)
            } catch (_: Exception) {
                // interface may reject multicast (e.g. cellular or certain hotspots)
            }
        }
    }

    private fun buildAnnouncementBytes(): ByteArray {
        val json = JSONObject()
            .put("id", deviceId)
            .put("name", deviceName)
            .put("type", "phone")
            .put("port", port)
            .put("version", PROTOCOL_VERSION)
        return json.toString().toByteArray(Charsets.UTF_8)
    }

    private fun safeAnnounce(replyTarget: InetAddress? = null) {
        if (!running.get()) return
        val bytes = buildAnnouncementBytes()
        val mSocket = multicastSocket
        val bSocket = broadcastSendSocket
        val group = runCatching { InetAddress.getByName(MULTICAST_GROUP) }.getOrNull() ?: return

        // Re-join any newly brought-up interfaces (e.g. hotspot toggled on)
        if (mSocket != null) {
            joinAllActiveInterfaces(mSocket, group)
        }

        // Send immediate unicast reply to a newly heard peer when specified
        if (replyTarget != null && bSocket != null) {
            runCatching {
                bSocket.send(DatagramPacket(bytes, bytes.size, replyTarget, port))
            }
        }

        // Send multicast + subnet broadcast on every active IPv4 interface
        for (intf in activeIpv4Interfaces()) {
            if (mSocket != null) {
                runCatching {
                    mSocket.networkInterface = intf
                    mSocket.send(DatagramPacket(bytes, bytes.size, group, port))
                }
            }
            if (bSocket != null) {
                for (ia in intf.interfaceAddresses) {
                    val broadcast = ia.broadcast ?: continue
                    runCatching {
                        bSocket.send(DatagramPacket(bytes, bytes.size, broadcast, port))
                    }
                }
            }
        }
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
                val senderIp = senderAddr.hostAddress ?: continue
                handleIncomingAnnouncement(text, senderIp, senderAddr)
            } catch (_: Exception) {
                // timeout or closed socket
            }
        }
    }

    private fun handleIncomingAnnouncement(raw: String, senderIp: String, senderAddr: InetAddress) {
        if (!LocalDropSecurity.isValidLanIpv4(senderIp)) return
        val json = runCatching { JSONObject(raw) }.getOrNull() ?: return

        val id = json.optString("id", "").trim()
        val name = json.optString("name", "").trim()
        val type = json.optString("type", "").trim().lowercase()
        val peerPort = json.optInt("port", -1)
        val version = json.optInt("version", -1)

        if (id.isEmpty() || id.length > 64) return
        if (id == deviceId) return // ignore self across all interfaces
        if (name.isEmpty() || name.length > 48) return
        if (type !in allowedTypes) return
        if (peerPort !in 1024..65535) return
        if (version != PROTOCOL_VERSION) return

        val now = System.currentTimeMillis()
        val existing = peers[id]
        val entry = DiscoveredPeerEntry(
            id = id,
            name = name,
            type = type,
            ip = senderIp,
            port = peerPort,
            version = version,
            lastSeenMs = now
        )
        peers[id] = entry

        val isNew = existing == null || existing.ip != senderIp || existing.name != name
        onPeerDiscovered(
            mapOf(
                "id" to entry.id,
                "name" to entry.name,
                "type" to entry.type,
                "ip" to entry.ip,
                "port" to entry.port,
                "version" to entry.version,
                "lastSeenMs" to entry.lastSeenMs.toDouble()
            )
        )

        // Reply immediately when a new peer appears so both sides converge quickly
        if (existing == null) {
            safeAnnounce(replyTarget = senderAddr)
        } else if (isNew) {
            safeAnnounce(replyTarget = senderAddr)
        }
    }

    private fun sweepSilentPeers() {
        val now = System.currentTimeMillis()
        val iterator = peers.entries.iterator()
        while (iterator.hasNext()) {
            val (id, entry) = iterator.next()
            if (now - entry.lastSeenMs > PEER_TIMEOUT_MS) {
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
