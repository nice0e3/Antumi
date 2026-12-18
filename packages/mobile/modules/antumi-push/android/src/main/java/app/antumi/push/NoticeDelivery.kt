package app.antumi.push

import android.content.Context

// The local bridge and the push receiver run in the same process. A dismissed notice
// must still win over a delayed duplicate from the other route.
object NoticeDelivery {
  private const val RETAIN_MS = 48 * 60 * 60 * 1000L
  private val eventId = Regex("(?:[0-9a-f-]{36}|[0-9a-f]{64})")

  @Synchronized
  fun post(context: Context, computer: String, id: String, show: () -> Boolean) {
    if (!eventId.matches(id)) return
    val prefs = context.getSharedPreferences("work-failure-notices", Context.MODE_PRIVATE)
    val key = "$computer/$id"
    val now = System.currentTimeMillis()
    if (prefs.getLong(key, 0) > now - RETAIN_MS) return
    try {
      if (!show()) return
    } catch (_: SecurityException) {
      return
    }
    val edit = prefs.edit().putLong(key, now)
    for ((previous, at) in prefs.all) {
      if (previous != key && at is Long && at <= now - RETAIN_MS) edit.remove(previous)
    }
    edit.apply()
  }
}
