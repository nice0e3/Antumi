package app.antumi.push

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import java.text.DateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import org.json.JSONObject

// The tag names one pairing. Each card carries its own instance so a delayed cancellation
// cannot remove a replacement. The local module and push receiver share the same lock.
class ComputerNotices(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)
    private val deliveries = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val settings = context.getSharedPreferences("computer-notice-settings", Context.MODE_PRIVATE)

    fun configure(pairing: String, enabled: Boolean, recovery: Boolean, revision: Long, title: String, lastOnline: Long) {
        if (!enabled) {
            if (settings.contains(pairing)) {
                settings.edit().remove(pairing).remove(recoveryKey(pairing)).commit()
                discard(pairing)
            }
            return
        }
        val value = JSONObject().put("revision", revision).put("recovery", recovery)
            .put("title", title).put("lastOnline", lastOnline)
        if (settings.getString(pairing, null) != value.toString()) settings.edit().putString(pairing, value.toString()).commit()
    }

    private fun closeThrough(pairing: String, round: Long) {
        val mark = closedKey(pairing)
        if (round > settings.getLong(mark, 0)) settings.edit().putLong(mark, round).commit()
    }

    fun closeRemoteThrough(pairing: String, round: Long) {
        closeThrough(pairing, round)
        val shown = settings.getLong(roundKey(pairing), 0)
        if (shown in 1..round) discard(pairing)
    }

    fun push(computer: String, payload: JSONObject) {
        val pairedAt = payload.optLong("pairedAt", -1)
        val revision = payload.optLong("revision", -1)
        val round = payload.optLong("round", -1)
        if (pairedAt < 0 || revision < 0 || round <= 0 || PushStore.read(context, computer)?.containsKey("endpoint") != true) return
        val pairing = "$computer:$pairedAt"
        val value = settings.getString(pairing, null)?.let { JSONObject(it) } ?: return
        if (value.optLong("revision", -1) != revision || round <= settings.getLong(closedKey(pairing), 0)) return
        val shownRound = settings.getLong(roundKey(pairing), 0)
        if (round < shownRound) return

        val chinese = Locale.getDefault().language == "zh"
        val channel = if (chinese) "电脑掉线通知" else "Computer offline alerts"
        val title = value.optString("title")
        when (payload.optString("kind")) {
            "computer-offline" -> {
                if (round == shownRound) return
                if (shownRound > 0) finish(pairing)
                val time = value.optLong("lastOnline")
                val clock = if (time > 0) DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(time)) else null
                val body = if (chinese) {
                    if (clock == null) "现在连不上这台电脑" else "现在连不上这台电脑，上次在线 $clock"
                } else {
                    if (clock == null) "Can't reach this computer" else "Can't reach this computer. Last online at $clock."
                }
                if (show(pairing, channel, title, body, UUID.randomUUID().toString(), true) != null) {
                    settings.edit().putLong(roundKey(pairing), round).commit()
                }
            }
            "computer-recovered" -> {
                closeThrough(pairing, round)
                if (shownRound == 0L) return
                if (round != shownRound) {
                    discard(pairing)
                    return
                }
                val offlineToken = restore(pairing) ?: return
                finish(pairing)
                val body = if (chinese) "电脑已恢复连接" else "Computer is reachable again"
                if (!value.optBoolean("recovery") || recover(pairing, channel, title, body, UUID.randomUUID().toString(), offlineToken) == null) {
                    cancel(pairing, offlineToken)
                }
            }
        }
    }

    private fun closedKey(pairing: String) = "closed:$pairing"
    private fun roundKey(pairing: String) = "round:$pairing"
    private fun recoveryKey(pairing: String) = "recovered:$pairing"

    fun recover(pairing: String, channel: String, title: String, body: String, token: String, offlineToken: String): String? {
        if (settings.getString(recoveryKey(pairing), null) == offlineToken) return null
        val current = deliveries.getString(pairing, null)
        if (current != null && current != DELIVERED + offlineToken && current != POSTING + offlineToken) return null
        if (!settings.edit().putString(recoveryKey(pairing), offlineToken).commit()) return null
        return show(pairing, channel, title, body, token, false)
    }

    fun allowed(channelName: String): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL, channelName, NotificationManager.IMPORTANCE_DEFAULT)
            channel.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            manager.createNotificationChannel(channel)
            if (manager.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE) return false
        }
        return manager.areNotificationsEnabled()
    }

    fun restore(pairing: String): String? {
        val record = deliveries.getString(pairing, null)
        if (record?.startsWith(DELIVERED) == true) return record.removePrefix(DELIVERED)
        if (record?.startsWith(POSTING) == true) {
            val token = record.removePrefix(POSTING)
            if (!awaitCard(pairing, token)) return null
            save(pairing, DELIVERED + token)
            return token
        }
        // Authentication may have committed its clear just before the app stopped, leaving
        // the old card on screen. A recovery card can stay across restarts and short drops.
        if (activeCard(pairing)?.extras?.getBoolean(OFFLINE) == true) cancel(pairing, null)
        return null
    }

    fun show(pairing: String, channelName: String, title: String, body: String, token: String, offline: Boolean): String? {
        if (offline) restore(pairing)?.let { return it }
        if (!allowed(channelName)) return null
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
        val tap = PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE)
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(context, CHANNEL)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(context)
        }
        val card = builder.setSmallIcon(R.drawable.antumi_push_mark)
            .setContentTitle(title).setContentText(body).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(tap).setAutoCancel(true)
            .addExtras(Bundle().apply {
                putString(INSTANCE, token)
                putBoolean(OFFLINE, offline)
            }).build()

        // The journaled attempt is only evidence of intent. If the process stops after notify,
        // the matching system card can still prove acceptance on the next read.
        if (offline && !save(pairing, POSTING + token)) return null
        try {
            manager.notify(pairing, ID, card)
        } catch (error: SecurityException) {
            if (offline) save(pairing, null)
            return null
        }
        if (!awaitCard(pairing, token)) return null
        if (offline) save(pairing, DELIVERED + token)
        return token
    }

    // Authentication consumes this outage independently of whether JS wants a recovery card.
    fun finish(pairing: String) {
        if (deliveries.contains(pairing)) save(pairing, null)
        val round = settings.getLong(roundKey(pairing), 0)
        if (round > 0) {
            closeThrough(pairing, round)
            settings.edit().remove(roundKey(pairing)).commit()
        }
    }

    fun finishAfterAuthentication(pairing: String): String? {
        val delivered = restore(pairing)
        finish(pairing)
        return delivered
    }

    fun discard(pairing: String) {
        finish(pairing)
        cancel(pairing, null)
    }

    fun cancel(pairing: String, token: String?) {
        if (token != null && activeCard(pairing)?.extras?.getString(INSTANCE) != token) return
        manager.cancel(pairing, ID)
    }

    private fun save(pairing: String, value: String?): Boolean {
        val saved = deliveries.edit().putString(pairing, value).commit()
        if (!saved) Log.w("AntumiComputerNotices", "Could not persist notification state")
        return saved
    }

    private fun activeCard(pairing: String): Notification? =
        manager.activeNotifications.firstOrNull { it.id == ID && it.tag == pairing }?.notification

    private fun awaitCard(pairing: String, token: String): Boolean {
        // NotificationManager queues posts. Give the matching instance a short time to appear
        // without blocking the UI thread. A void notify() result alone cannot prove acceptance.
        val deadline = SystemClock.elapsedRealtime() + 400
        do {
            if (activeCard(pairing)?.extras?.getString(INSTANCE) == token) return true
            if (SystemClock.elapsedRealtime() >= deadline) return false
            SystemClock.sleep(20)
        } while (true)
    }

    companion object {
        val lock = Any()
        const val CHANNEL = "computer-offline-alerts"
        private const val PREFS = "computer-notice-deliveries"
        private const val POSTING = "posting:"
        private const val DELIVERED = "delivered:"
        private const val INSTANCE = "app.antumi.android.COMPUTER_NOTICE_INSTANCE"
        private const val OFFLINE = "app.antumi.android.COMPUTER_NOTICE_OFFLINE"
        private const val ID = 102
    }
}
