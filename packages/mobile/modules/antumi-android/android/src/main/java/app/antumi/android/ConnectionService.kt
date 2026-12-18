package app.antumi.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper

class ConnectionService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private var observed: ConnectivityManager.NetworkCallback? = null
    private var current: Request? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val request = requested
        if (intent?.action != START || request == null || intent.getIntExtra(OWNER, 0) != request.owner) {
            if (requested == null) stopSelfResult(startId)
            return START_NOT_STICKY
        }
        current = request
        try {
            val notification = notification(request)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            stopObserving()
            val callback = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) = networkChanged(request)
                override fun onLost(network: Network) = networkChanged(request)
            }
            getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(callback)
            observed = callback
            request.event("started")
        } catch (error: RuntimeException) {
            android.util.Log.w("AntumiConnection", "Unable to start the foreground connection", error)
            requested = null
            request.event("failed")
            stopSelfResult(startId)
        }
        return START_NOT_STICKY
    }

    private fun networkChanged(request: Request) {
        handler.post { if (requested === request) request.event("network") }
    }

    private fun stopObserving() {
        observed?.let { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) }
        observed = null
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        current?.let { stop(this, it.owner, "stopped") }
    }

    override fun onDestroy() {
        stopObserving()
        val request = current
        if (requested === request && request != null) {
            requested = null
            request.event("stopped")
        }
        super.onDestroy()
    }

    private fun notification(request: Request): Notification {
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL, request.channel, NotificationManager.IMPORTANCE_LOW)
            channel.setShowBadge(false)
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
            Notification.Builder(this, CHANNEL)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this).setPriority(Notification.PRIORITY_LOW)
        }
        val launch = packageManager.getLaunchIntentForPackage(packageName)
        if (launch != null) {
            builder.setContentIntent(PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE))
        }
        return builder.setSmallIcon(R.drawable.ic_antumi_notification)
            .setContentTitle(request.title)
            .setContentText(request.body)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .build()
    }

    private data class Request(val owner: Int, val channel: String, val title: String, val body: String, val event: (String) -> Unit)

    companion object {
        private const val START = "app.antumi.android.START_CONNECTION"
        private const val OWNER = "owner"
        private const val CHANNEL = "connection"
        private const val NOTIFICATION_ID = 100
        // Service callbacks and the module's start/stop calls all run on the main looper.
        private var requested: Request? = null

        fun start(context: Context, owner: Int, channel: String, title: String, body: String, event: (String) -> Unit): Boolean {
            val request = Request(owner, channel, title, body, event)
            requested = request
            val intent = Intent(context, ConnectionService::class.java).setAction(START).putExtra(OWNER, owner)
            return try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent)
                else context.startService(intent)
                true
            } catch (error: RuntimeException) {
                requested = null
                android.util.Log.w("AntumiConnection", "Unable to request the foreground connection", error)
                false
            }
        }

        fun stop(context: Context, owner: Int, reason: String? = null) {
            val request = requested ?: return
            if (request.owner != owner) return
            requested = null
            context.stopService(Intent(context, ConnectionService::class.java))
            if (reason != null) request.event(reason)
        }
    }
}
