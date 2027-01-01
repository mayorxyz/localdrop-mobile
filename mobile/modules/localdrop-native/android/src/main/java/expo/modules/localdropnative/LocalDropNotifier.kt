package expo.modules.localdropnative

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import java.util.concurrent.atomic.AtomicInteger

/**
 * Posts non-intrusive OS notifications when an incoming transfer or text message is auto-received.
 * Tapping only opens the app — never auto-installs APKs or auto-opens received files.
 */
object LocalDropNotifier {
    private const val CHANNEL_ID = "localdrop_auto_receive"
    private const val CHANNEL_NAME = "Auto-received transfers"
    private val nextNotificationId = AtomicInteger(46000)

    fun showAutoReceived(
        context: Context,
        senderName: String,
        summaryText: String,
        isTextOnly: Boolean
    ) {
        val appContext = context.applicationContext
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = appContext.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
            if (!granted) return
        }

        val manager = appContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: return

        try {
            ensureChannel(manager)
            val safeSender = senderName.trim().ifEmpty { "Nearby device" }.take(48)
            val safeSummary = summaryText.trim().ifEmpty {
                if (isTextOnly) "Text message" else "Incoming transfer"
            }.take(120)

            val launchIntent = appContext.packageManager.getLaunchIntentForPackage(appContext.packageName)
            val contentPendingIntent = if (launchIntent != null) {
                PendingIntent.getActivity(
                    appContext,
                    nextNotificationId.get(),
                    launchIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            } else {
                null
            }

            val iconRes = appContext.applicationInfo.icon.takeIf { it != 0 }
                ?: android.R.drawable.stat_sys_download_done
            val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Notification.Builder(appContext, CHANNEL_ID)
            } else {
                @Suppress("DEPRECATION")
                Notification.Builder(appContext)
            }

            builder
                .setSmallIcon(iconRes)
                .setContentTitle(
                    if (isTextOnly) "Message received from $safeSender"
                    else "Auto-received from $safeSender"
                )
                .setContentText(safeSummary)
                .setAutoCancel(true)
                .setOnlyAlertOnce(false)
                .setCategory(
                    if (isTextOnly) Notification.CATEGORY_MESSAGE
                    else Notification.CATEGORY_STATUS
                )

            if (contentPendingIntent != null) {
                builder.setContentIntent(contentPendingIntent)
            }

            val id = nextNotificationId.getAndIncrement()
            manager.notify(id, builder.build())
        } catch (_: SecurityException) {
            // Notifications permission may be revoked at runtime.
        } catch (_: Exception) {
            // Best-effort notification; transfer continues normally.
        }
    }

    private fun ensureChannel(manager: NotificationManager) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (manager.getNotificationChannel(CHANNEL_ID) != null) return
            val channel = NotificationChannel(
                CHANNEL_ID,
                CHANNEL_NAME,
                NotificationManager.IMPORTANCE_DEFAULT
            ).apply {
                description = "Alerts you when files or messages are auto-accepted"
                setShowBadge(true)
            }
            manager.createNotificationChannel(channel)
        }
    }
}
