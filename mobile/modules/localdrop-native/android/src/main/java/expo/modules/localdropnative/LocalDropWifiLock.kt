package expo.modules.localdropnative

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Build
import java.util.concurrent.atomic.AtomicInteger

/**
 * Reference-counted Wi-Fi lock held only while one or more active file transfers are in flight.
 * Uses WIFI_MODE_FULL_LOW_LATENCY on Android 10+ (API 29) and falls back to
 * WIFI_MODE_FULL_HIGH_PERF on Android 8–9 (API 26–28).
 */
class LocalDropWifiLock(context: Context) {
    private val wifiManager: WifiManager? =
        context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
    private val activeTransfers = AtomicInteger(0)
    private var lock: WifiManager.WifiLock? = null

    @Synchronized
    fun acquire() {
        val count = activeTransfers.incrementAndGet()
        if (count > 1 && lock?.isHeld == true) return
        try {
            if (lock == null) {
                val manager = wifiManager ?: return
                val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                } else {
                    @Suppress("DEPRECATION")
                    WifiManager.WIFI_MODE_FULL_HIGH_PERF
                }
                lock = manager.createWifiLock(mode, "LocalDrop:TransferLock").apply {
                    setReferenceCounted(false)
                }
            }
            if (lock?.isHeld == false) {
                lock?.acquire()
            }
        } catch (_: SecurityException) {
            // Device/OS refused lock; transfers continue normally without crashing.
        } catch (_: Exception) {
            // Unsupported hardware or Wi-Fi service unavailable.
        }
    }

    @Synchronized
    fun release() {
        val remaining = activeTransfers.decrementAndGet().coerceAtLeast(0)
        if (remaining == 0) {
            activeTransfers.set(0)
            releaseLocked()
        }
    }

    @Synchronized
    fun forceRelease() {
        activeTransfers.set(0)
        releaseLocked()
    }

    private fun releaseLocked() {
        try {
            if (lock?.isHeld == true) {
                lock?.release()
            }
        } catch (_: Exception) {
            // Ignore release errors during shutdown.
        }
    }
}
