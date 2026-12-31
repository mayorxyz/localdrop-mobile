package expo.modules.localdropnative

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

/**
 * Foreground service keeping the local HTTP media stream server alive when the
 * screen turns off or the user switches apps.
 */
class LocalDropStreamService : Service() {
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: LocalDropWifiLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                onStopRequested?.invoke()
                releaseLocks()
                stopForegroundCompat()
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_START -> {
                val fileName = intent.getStringExtra(EXTRA_FILE_NAME).orEmpty().ifBlank { "Media file" }
                val peerName = intent.getStringExtra(EXTRA_PEER_NAME).orEmpty().ifBlank { "nearby device" }
                ensureChannel()
                acquireLocks()
                val notification = buildNotification(fileName, peerName)
                startForegroundCompat(notification)
                return START_NOT_STICKY
            }
            else -> {
                stopForegroundCompat()
                stopSelf()
                return START_NOT_STICKY
            }
        }
    }

    override fun onDestroy() {
        releaseLocks()
        stopForegroundCompat()
        super.onDestroy()
    }

    private fun startForegroundCompat(notification: Notification) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (_: Exception) {
            // Avoid crashing if the OS refuses foreground promotion on restricted OEM builds.
        }
    }

    private fun stopForegroundCompat() {
        try {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } catch (_: Exception) {
            // ignore
        }
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            if (manager.getNotificationChannel(CHANNEL_ID) != null) return
            val channel = NotificationChannel(
                CHANNEL_ID,
                "LocalDrop Streaming",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Keeps local media streaming active while the screen is off"
                setShowBadge(false)
            }
            manager.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(fileName: String, peerName: String): Notification {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        val contentPendingIntent = if (launchIntent != null) {
            PendingIntent.getActivity(
                this,
                0,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        } else {
            null
        }

        val stopIntent = Intent(this, LocalDropStreamService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPendingIntent = PendingIntent.getService(
            this,
            1,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val iconRes = applicationInfo.icon.takeIf { it != 0 } ?: android.R.drawable.ic_media_play

        val builder = Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(iconRes)
            .setContentTitle("Streaming to $peerName")
            .setContentText(fileName)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .addAction(
                Notification.Action.Builder(
                    null,
                    "Stop",
                    stopPendingIntent
                ).build()
            )

        if (contentPendingIntent != null) {
            builder.setContentIntent(contentPendingIntent)
        }

        return builder.build()
    }

    private fun acquireLocks() {
        try {
            if (wakeLock == null) {
                val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
                wakeLock = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LocalDrop:StreamWakeLock")?.apply {
                    setReferenceCounted(false)
                }
            }
            if (wakeLock?.isHeld == false) {
                wakeLock?.acquire(MAX_WAKELOCK_MS)
            }
        } catch (_: Exception) {
            // Best-effort wakelock.
        }
        if (wifiLock == null) {
            wifiLock = LocalDropWifiLock(applicationContext)
        }
        wifiLock?.acquire()
    }

    private fun releaseLocks() {
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Exception) {
            // ignore
        }
        wifiLock?.forceRelease()
    }

    companion object {
        private const val CHANNEL_ID = "localdrop_streaming"
        private const val NOTIFICATION_ID = 45455
        private const val ACTION_START = "expo.modules.localdropnative.action.START_STREAM"
        private const val ACTION_STOP = "expo.modules.localdropnative.action.STOP_STREAM"
        private const val EXTRA_FILE_NAME = "file_name"
        private const val EXTRA_PEER_NAME = "peer_name"
        private const val MAX_WAKELOCK_MS = 6L * 60L * 60L * 1000L

        @Volatile
        var onStopRequested: (() -> Unit)? = null

        fun start(context: Context, fileName: String, peerName: String) {
            val intent = Intent(context, LocalDropStreamService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_FILE_NAME, fileName)
                putExtra(EXTRA_PEER_NAME, peerName)
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (_: Exception) {
                // Best-effort; local server still serves while app is active.
            }
        }

        fun stop(context: Context) {
            try {
                context.stopService(Intent(context, LocalDropStreamService::class.java))
            } catch (_: Exception) {
                // ignore
            }
        }
    }
}
