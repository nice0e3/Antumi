package app.antumi.push

import org.json.JSONObject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

// Started by the connector when the distributor has news, the app's JS running or not.
class AntumiPushService : PushService() {
  override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
    val keys = endpoint.pubKeySet
    // Without Web Push keys a push could not be encrypted to this phone, so none is asked for.
    val value: Map<String, Any> = if (keys == null) mapOf("failed" to "NO_KEYS")
    else mapOf("endpoint" to endpoint.url, "p256dh" to keys.pubKey, "auth" to keys.auth)
    PushStore.write(this, instance, value)
  }

  override fun onRegistrationFailed(reason: FailedReason, instance: String) {
    PushStore.write(this, instance, mapOf("failed" to reason.name))
  }

  override fun onUnregistered(instance: String) {
    PushStore.write(this, instance, null)
  }

  override fun onMessage(message: PushMessage, instance: String) {
    // Only what this computer encrypted to this phone's keys.
    if (!message.decrypted) return
    val payload = try { JSONObject(String(message.content, Charsets.UTF_8)) } catch (_: Exception) { return }
    val computer = payload.optString("c")
    if (computer != instance) return
    val version = payload.optInt("v")
    if (version == 5) {
      synchronized(ComputerNotices.lock) { ComputerNotices(this).push(computer, payload) }
      return
    }
    val conversation = payload.optString("id")
    if (conversation.isEmpty()) return
    if (version < 3 && PushStore.onScreen == conversation) return
    when (version) {
      1 -> PushNotifications.show(this, computer, conversation, payload.optString("alert"), payload.optString("title"))
      2 -> if (PushStore.read(this, computer)?.containsKey("endpoint") == true) {
        PushNotifications.showFailure(this, computer, conversation, payload.optString("kind"), payload.optString("eventId"), payload.optString("reason"))
      }
      4 -> PairedNotices(this).showQuota(computer, payload.optDouble("pairedAt", -1.0), conversation, payload.optString("eventId"),
        payload.optString("title"), payload.optString("zh"), payload.optString("en"), true)
      3 -> PairedNotices(this).showTask(computer, payload.optDouble("pairedAt", -1.0), conversation, payload.optString("eventId"))
    }
  }
}
