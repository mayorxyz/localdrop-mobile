package expo.modules.localdropnative

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build

/**
 * Receives PackageInstaller commit callbacks for .apks split-APK sessions.
 * Launches the system confirmation Activity when STATUS_PENDING_USER_ACTION arrives;
 * never performs silent/automatic installation.
 */
class LocalDropInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
        val ctx = context ?: return
        val it = intent ?: return

        val status = it.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val packageName = it.getStringExtra(PackageInstaller.EXTRA_PACKAGE_NAME)
        val message = it.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)

        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            val confirmIntent: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                it.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
            } else {
                @Suppress("DEPRECATION")
                it.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
            }
            if (confirmIntent != null) {
                val activeActivity = currentActivityProvider?.invoke()
                try {
                    if (activeActivity != null && !activeActivity.isFinishing && !activeActivity.isDestroyed) {
                        activeActivity.startActivity(confirmIntent)
                    } else {
                        confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        ctx.startActivity(confirmIntent)
                    }
                } catch (e: Exception) {
                    runCatching {
                        confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        ctx.startActivity(confirmIntent)
                    }
                }
            }
            return
        }

        val statusKey = when (status) {
            PackageInstaller.STATUS_SUCCESS -> "success"
            PackageInstaller.STATUS_FAILURE_ABORTED -> "cancelled"
            PackageInstaller.STATUS_FAILURE_CONFLICT -> "conflict"
            PackageInstaller.STATUS_FAILURE_INCOMPATIBLE -> "incompatible"
            PackageInstaller.STATUS_FAILURE_INVALID -> "invalid"
            PackageInstaller.STATUS_FAILURE_STORAGE -> "storage"
            else -> "failed"
        }

        onInstallEvent?.invoke(
            mapOf(
                "status" to statusKey,
                "packageName" to packageName,
                "message" to message
            )
        )
    }

    companion object {
        @Volatile
        var currentActivityProvider: (() -> Activity?)? = null

        @Volatile
        var onInstallEvent: ((Map<String, Any?>) -> Unit)? = null
    }
}
