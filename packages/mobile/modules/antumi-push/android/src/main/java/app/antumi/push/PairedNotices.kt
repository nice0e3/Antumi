package app.antumi.push

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import java.util.Locale
import java.util.UUID

class PairedNotices(private val context: Context) {
  private val targets = context.getSharedPreferences("task-review-notices", Context.MODE_PRIVATE)

  fun showTask(computer: String, pairedAt: Double, task: String, eventId: String, localChannel: String? = null) {
    if (!pairedAt.isFinite() || pairedAt < 0 || !TASK_ID.matches(task)) return
    NoticeDelivery.post(context, computer, eventId) {
      if (localChannel == null && PushStore.read(context, computer)?.containsKey("endpoint") != true) false
      else {
        val body = if (Locale.getDefault().language == "zh") "任务已交付，等你验收" else "Task delivered and ready for your review"
        post(computer, pairedAt, "task", task, "Antumi", body, localChannel ?: PushNotifications.CHANNEL, localChannel == null)
      }
    }
  }

  fun showQuota(computer: String, pairedAt: Double, key: String, eventId: String, title: String, zh: String, en: String, pushed: Boolean) {
    if (!pairedAt.isFinite() || pairedAt < 0 || key.isBlank()) return
    NoticeDelivery.post(context, computer, eventId) {
      val prefs = context.getSharedPreferences("quota-alerts", Context.MODE_PRIVATE)
      val registered = PushStore.read(context, computer)?.containsKey("endpoint") == true
      if (!prefs.getBoolean("enabled", false) || (pushed && (!registered || prefs.getLong(computer, -1L) != pairedAt.toLong()))) false
      else {
        val chinese = Locale.getDefault().language == "zh"
        if (!quotaAllowed()) return@post false
        post(computer, pairedAt, "quota", key, title, if (chinese) zh else en, "quota-alerts", pushed)
      }
    }
  }

  fun quotaAllowed(): Boolean {
    val manager = NotificationManagerCompat.from(context)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val title = if (Locale.getDefault().language == "zh") "额度提醒" else "Quota alerts"
      manager.createNotificationChannel(android.app.NotificationChannel("quota-alerts", title, NotificationManager.IMPORTANCE_DEFAULT))
      if (manager.getNotificationChannel("quota-alerts")?.importance == NotificationManager.IMPORTANCE_NONE) return false
    }
    return manager.areNotificationsEnabled()
  }

  // Serialize with posting so disabling push also revokes a card being delivered.
  fun clearPushed() = synchronized(NoticeDelivery) {
    val manager = NotificationManagerCompat.from(context)
    val edit = targets.edit()
    for ((token, saved) in targets.all) {
      if (entry(saved as? String)?.optBoolean("pushed") != true) continue
      edit.remove(token)
      manager.cancel(token, ID)
    }
    edit.commit()
  }

  private fun post(computer: String, pairedAt: Double, kind: String, key: String, title: String, body: String, channel: String, pushed: Boolean): Boolean {
    val chinese = Locale.getDefault().language == "zh"
    if (channel == PushNotifications.CHANNEL) PushNotifications.ensureChannel(context, chinese)
    val manager = NotificationManagerCompat.from(context)
    if (!manager.areNotificationsEnabled() ||
        (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.getNotificationChannel(channel)?.importance == NotificationManager.IMPORTANCE_NONE)) return false
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return false
    val token = UUID.randomUUID().toString()
    launch.action = OPEN_NOTICE
    launch.data = Uri.Builder().scheme("antumi-notification").authority(kind).appendPath(token).build()
    val tap = PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE)
    val now = System.currentTimeMillis()
    val target = JSONObject().put("computer", computer).put("pairedAt", pairedAt).put(kind, key)
      .put("pushed", pushed).put("postedAt", now)
    val edit = targets.edit().putString(token, target.toString())
    for ((old, saved) in targets.all) {
      if ((entry(saved as? String)?.optLong("postedAt") ?: 0L) <= now - RETAIN_MS) {
        manager.cancel(old, ID)
        edit.remove(old)
      }
    }
    if (!edit.commit()) return false
    manager.notify(token, ID, NotificationCompat.Builder(context, channel)
      .setSmallIcon(R.drawable.antumi_push_mark)
      .setContentTitle(title)
      .setContentText(body)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setCategory(NotificationCompat.CATEGORY_REMINDER)
      .setContentIntent(tap)
      .setAutoCancel(true)
      .build())
    return true
  }

  fun token(intent: Intent?): String? = intent?.takeIf {
    it.action == OPEN_NOTICE && it.data?.scheme == "antumi-notification" && it.data?.authority in setOf("task", "quota")
  }?.data?.lastPathSegment?.takeIf { targets.contains(it) }

  fun take(token: String): Map<String, Any>? {
    val target = entry(targets.getString(token, null)) ?: return null
    if (!targets.edit().remove(token).commit() || target.optLong("postedAt") <= System.currentTimeMillis() - RETAIN_MS) return null
    val kind = if (target.has("quota")) "quota" else "task"
    return mapOf("computer" to target.getString("computer"), "pairedAt" to target.getDouble("pairedAt"),
      kind to target.getString(kind), "pushed" to target.getBoolean("pushed"))
  }

  private fun entry(raw: String?): JSONObject? = raw?.let { runCatching { JSONObject(it) }.getOrNull() }

  companion object {
    const val OPEN_NOTICE = "app.antumi.android.OPEN_CONVERSATION_NOTICE"
    private const val ID = 102
    private const val RETAIN_MS = 48 * 60 * 60 * 1000L
    private val TASK_ID = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
  }
}
