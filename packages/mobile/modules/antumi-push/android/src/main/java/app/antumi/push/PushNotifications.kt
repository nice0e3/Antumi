package app.antumi.push

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.util.Locale

// A pushed alert as a notification that opens its conversation (antumi://chat?…, as the
// computer's ntfy pushes do), worded in the phone's language as the app is.
object PushNotifications {
  internal const val CHANNEL = "conversation-alerts"

  fun showFailure(context: Context, computer: String, conversation: String, kind: String, eventId: String, reason: String = "") {
    if (kind != "turn" && kind != "member") return
    NoticeDelivery.post(context, computer, eventId) {
      post(context, computer, conversation, kind, "Antumi", eventId, reason)
    }
  }

  fun show(context: Context, computer: String, conversation: String, alert: String, title: String) {
    try {
      post(context, computer, conversation, alert, title)
    } catch (_: SecurityException) {
    }
  }

  private fun post(context: Context, computer: String, conversation: String, alert: String, title: String, eventId: String? = null, reason: String = ""): Boolean {
    val chinese = Locale.getDefault().language == "zh"
    ensureChannel(context, chinese)
    val manager = NotificationManagerCompat.from(context)
    if (eventId != null && (!manager.areNotificationsEnabled() ||
        (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE))) return false
    val link = Uri.parse("antumi://chat?c=${Uri.encode(computer)}&id=${Uri.encode(conversation)}")
    // A fresh task: one left from before, its process gone, would come back with the link that
    // first opened it (a pairing link, say) rather than this one.
    val open = Intent(Intent.ACTION_VIEW, link).setPackage(context.packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
    val id = conversation.hashCode()
    val tap = PendingIntent.getActivity(context, id, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    val notification = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.antumi_push_mark)
      .setContentTitle(title.ifBlank { "Antumi" })
      .setContentText(if (eventId == null) text(alert, chinese) else failureText(alert, reason, chinese))
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setContentIntent(tap)
      .setAutoCancel(true)
      .setCategory(if (alert == "waiting") NotificationCompat.CATEGORY_REMINDER else NotificationCompat.CATEGORY_STATUS)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .build()
    if (eventId == null) manager.notify(id, notification)
    else manager.notify("$computer/$eventId", id, notification)
    return true
  }

  private fun failureText(kind: String, reason: String, chinese: Boolean): String {
    val failure = if (kind == "member") {
      if (chinese) "团队成员工作失败" else "A team member’s work failed"
    } else {
      if (chinese) "本轮执行失败" else "The turn failed"
    }

    val detail = when (reason) {
      "model-unavailable" -> if (chinese) "模型服务不可用" else "Model service unavailable"
      "credentials-invalid" -> if (chinese) "API 凭据需要更新" else "API credentials need updating"
      else -> return failure
    }
    return "$failure · $detail"
  }

  private fun text(alert: String, chinese: Boolean): String = when (alert) {
    "waiting" -> if (chinese) "在等你确认或回答" else "Waiting for your answer"
    "crashed" -> if (chinese) "Agent 意外退出了" else "The agent exited unexpectedly"
    "finishedAsking" -> if (chinese) "本轮结束，留了一个问题" else "Turn finished, with a question for you"
    else -> if (chinese) "本轮结束了" else "Turn finished"
  }

  internal fun ensureChannel(context: Context, chinese: Boolean) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(NotificationManager::class.java)
    val name = if (chinese) "会话提醒" else "Conversation alerts"
    manager.createNotificationChannel(NotificationChannel(CHANNEL, name, NotificationManager.IMPORTANCE_HIGH))
  }
}
