package app.antumi.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import app.antumi.push.NoticeDelivery
import org.json.JSONObject
import java.util.UUID

internal class ConversationNotices(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)
    private val targets = context.getSharedPreferences("conversation-notices", Context.MODE_PRIVATE)

    fun allowed(channelName: String): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL, channelName, NotificationManager.IMPORTANCE_DEFAULT)
            channel.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            manager.createNotificationChannel(channel)
            if (manager.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE) return false
        }
        return manager.areNotificationsEnabled()
    }

    fun showFailure(computer: String, pairedAt: Double, conversation: String, channelName: String, body: String, id: String) {
        NoticeDelivery.post(context, computer, id) {
            show(computer, pairedAt, conversation, channelName, "Antumi", body, failure = true)
        }
    }

    fun show(computer: String, pairedAt: Double, conversation: String, channelName: String, title: String, body: String, failure: Boolean = false): Boolean {
        if (!allowed(channelName)) return false
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return false
        val token = UUID.randomUUID().toString()
        launch.action = AntumiAndroidModule.OPEN_CONVERSATION_NOTICE
        launch.data = Uri.Builder().scheme("antumi-notification").authority("conversation").appendPath(token).build()
        val tap = PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE)
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(context, CHANNEL)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(context)
        }
        val saved = JSONObject()
            .put("computer", computer)
            .put("pairedAt", pairedAt)
            .put("conversation", conversation)
            .put("postedAt", System.currentTimeMillis())
            .put("failure", failure)
        val edit = targets.edit().putString(token, saved.toString())
        val previous = entries()
        for ((old, target) in previous) {
            if (failure || target.optBoolean("failure") || target.optBoolean("replaced") ||
                target.optString("computer") != computer || target.optString("conversation") != conversation
            ) continue
            manager.cancel(old, ID)
            // Android may already be delivering the old tap. Keep its target until JS takes it.
            edit.putString(old, target.put("replaced", true).toString())
        }
        previous.sortedWith(compareBy<Pair<String, JSONObject>> { it.second.optBoolean("replaced") }
            .thenByDescending { it.second.optLong("postedAt") })
            .drop(MAX_TARGETS - 1).forEach { (old, _) ->
                manager.cancel(old, ID)
                edit.remove(old)
            }
        if (!edit.commit()) return false
        manager.notify(token, ID, builder.setSmallIcon(R.drawable.ic_antumi_notification)
            .setContentTitle(title).setContentText(body).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(tap).setAutoCancel(true).build())
        return true
    }

    fun token(intent: Intent?): String? = intent?.takeIf {
        it.action == AntumiAndroidModule.OPEN_CONVERSATION_NOTICE && it.data?.scheme == "antumi-notification" && it.data?.authority == "conversation"
    }?.data?.lastPathSegment?.takeIf { targets.contains(it) }

    fun take(token: String): Map<String, Any>? {
        val target = entry(targets.getString(token, null)) ?: return null
        if (!targets.edit().remove(token).commit()) return null
        return mapOf(
            "computer" to target.getString("computer"),
            "pairedAt" to target.getDouble("pairedAt"),
            "conversation" to target.getString("conversation")
        )
    }

    fun clear(computer: String, conversation: String) {
        val edit = targets.edit()
        for ((token, target) in entries()) {
            if (computer.isNotEmpty() && computer != target.optString("computer")) continue
            if (conversation.isNotEmpty() && conversation != target.optString("conversation")) continue
            manager.cancel(token, ID)
            edit.remove(token)
        }
        edit.apply()
    }

    private fun entries() = targets.all.mapNotNull { (token, value) ->
        entry(value as? String)?.let { token to it }
    }

    private fun entry(raw: String?): JSONObject? = raw?.let { runCatching { JSONObject(it) }.getOrNull() }

    companion object {
        const val CHANNEL = "local-conversation-alerts"
        private const val ID = 101
        private const val MAX_TARGETS = 64
    }
}
