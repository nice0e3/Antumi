package app.antumi.android

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ResolveInfo
import app.antumi.push.PushNotifications
import app.antumi.push.PushStore
import app.antumi.push.PairedNotices
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28], manifest = Config.NONE)
class ConversationNoticesTest {
    private lateinit var context: Application
    private lateinit var manager: NotificationManager
    private lateinit var notices: ConversationNotices

    @Before
    fun setUp() {
        context = RuntimeEnvironment.getApplication()
        manager = context.getSystemService(NotificationManager::class.java)
        notices = ConversationNotices(context)
        val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            .setPackage(context.packageName)
        shadowOf(context.packageManager).addResolveInfoForIntentNoDefaults(launcher, ResolveInfo().apply {
            activityInfo = ActivityInfo().apply {
                packageName = context.packageName
                name = "app.antumi.android.TestMainActivity"
            }
        })
    }

    @Test
    fun checkingLocalPermissionFirstLeavesThePushChannelForUnifiedPush() {
        assertTrue(notices.allowed("Conversation notifications"))
        assertNull(manager.getNotificationChannel("conversation-alerts"))
        PushNotifications.show(context, "pc", "chat", "waiting", "Push")
        post("A")
        val local = manager.activeNotifications.single { it.tag != null }.notification.channelId
        assertEquals(NotificationManager.IMPORTANCE_DEFAULT, manager.getNotificationChannel(local).importance)
        val push = manager.getNotificationChannel("conversation-alerts")
        assertEquals(NotificationManager.IMPORTANCE_HIGH, push.importance)
        assertEquals("conversation-alerts", manager.activeNotifications.single { it.tag == null }.notification.channelId)
    }

    @Test
    fun checkingPermissionHonorsAUserDisabledLocalChannel() {
        manager.createNotificationChannel(NotificationChannel(
            "local-conversation-alerts", "Conversation notifications", NotificationManager.IMPORTANCE_NONE
        ))
        assertFalse(notices.allowed("Conversation notifications"))
        post("blocked")
        assertEquals(0, manager.activeNotifications.size)
    }

    @Test
    fun replacementKeepsADeliveredIntentConsumableAfterModuleRecreation() {
        post("A")
        manager.activeNotifications.single().notification.contentIntent.send()
        val tapA = shadowOf(context).nextStartedActivity
        post("B")
        val tapB = postedIntent()
        val recreated = ConversationNotices(context)
        assertEquals("B", manager.activeNotifications.single().notification.extras.getString("android.text"))
        val tokenA = recreated.token(tapA)
        assertNotNull(tokenA)
        assertEquals(mapOf("computer" to "pc", "pairedAt" to 7.0, "conversation" to "chat"), recreated.take(requireNotNull(tokenA)))
        assertNull(recreated.take(tokenA))
        assertNotNull(recreated.token(tapB))
    }

    @Test
    fun clearRevokesPostedAndReplacedTokensOnlyForMatchingTargets() {
        post("A")
        val tapA = postedIntent()
        post("B")
        val tapB = postedIntent()
        notices.show("other", 8.0, "chat", "Conversation notifications", "Antumi", "Other")
        notices.clear("pc", "chat")
        assertNull(notices.token(tapA))
        assertNull(notices.token(tapB))
        assertNotNull(notices.token(postedIntent()))
        notices.clear("", "")
        assertEquals(0, manager.activeNotifications.size)
        assertEquals(0, context.getSharedPreferences("conversation-notices", Context.MODE_PRIVATE).all.size)
    }

    @Test
    fun replacementHistoryStaysBounded() {
        notices.show("other", 8.0, "chat", "Conversation notifications", "Antumi", "Other")
        val otherTap = postedIntent()
        repeat(70) { post(it.toString()) }
        assertEquals(2, manager.activeNotifications.size)
        assertEquals(64, context.getSharedPreferences("conversation-notices", Context.MODE_PRIVATE).all.size)
        assertNotNull(notices.token(otherTap))
    }

    @Test
    fun aLocalFailureAndItsDelayedPushAlertOnceEvenAfterDismissal() {
        val event = "a".repeat(64)
        notices.showFailure("pc", 7.0, "leader", "Conversation notifications", "Work failed", event)
        val notification = manager.activeNotifications.single()
        assertEquals("Work failed", notification.notification.extras.getString("android.text"))
        val tap = postedIntent()
        val token = requireNotNull(notices.token(tap))
        assertEquals(mapOf("computer" to "pc", "pairedAt" to 7.0, "conversation" to "leader"), notices.take(token))
        manager.cancel(notification.tag, notification.id)
        PushNotifications.showFailure(context, "pc", "leader", "member", event)
        assertEquals(0, manager.activeNotifications.size)
    }

    @Test
    fun aPushedFailureKeepsItsPairedTapAndLeavesRoomForADifferentFailedWork() {
        val first = "a".repeat(64)
        val second = "b".repeat(64)
        PushNotifications.showFailure(context, "pc", "leader", "member", first)
        PushNotifications.showFailure(context, "pc", "leader", "member", first)
        assertEquals("antumi://chat?c=pc&id=leader", postedIntent().dataString)
        ConversationNotices(context).showFailure("pc", 7.0, "leader", "Conversation notifications", "duplicate", first)
        assertEquals(1, manager.activeNotifications.size)
        notices.showFailure("pc", 7.0, "leader", "Conversation notifications", "other work", second)
        assertEquals(2, manager.activeNotifications.size)
    }

    @Test
    fun taskReviewSharesDedupAcrossRoutesAndRetainsItsPairedTaskTap() {
        val task = "11111111-1111-4111-8111-111111111111"
        val first = "22222222-2222-4222-8222-222222222222"
        val second = "33333333-3333-4333-8333-333333333333"
        val reviews = PairedNotices(context)
        PushStore.write(context, "pc", mapOf("endpoint" to "https://example.invalid/up"))
        assertTrue(notices.allowed("Conversation notifications"))
        reviews.showTask("pc", 7.0, task, first, ConversationNotices.CHANNEL)
        val local = manager.activeNotifications.single()
        val tap = postedIntent()
        manager.cancel(local.tag, local.id)
        reviews.showTask("pc", 7.0, task, first)
        assertEquals(0, manager.activeNotifications.size)

        val recreated = PairedNotices(context)
        val token = requireNotNull(recreated.token(tap))
        assertEquals(mapOf("computer" to "pc", "pairedAt" to 7.0, "task" to task, "pushed" to false), recreated.take(token))
        assertNull(recreated.take(token))
        recreated.showTask("pc", 7.0, task, second)
        recreated.showTask("pc", 7.0, task, second, ConversationNotices.CHANNEL)
        assertEquals(1, manager.activeNotifications.size)
        val pushedTap = postedIntent()
        PushStore.write(context, "pc", null)
        assertNull(PushStore.read(context, "pc"))
        val pushedToken = requireNotNull(recreated.token(pushedTap))
        assertEquals(mapOf("computer" to "pc", "pairedAt" to 7.0, "task" to task, "pushed" to true), recreated.take(pushedToken))
        assertNull(recreated.take(pushedToken))
    }

    @Test
    fun quotaUsesTheCurrentPairingAndShowsOneCardAcrossBothRoutes() {
        val cards = PairedNotices(context)
        val event = "99999999-2222-4222-8222-222222222222"
        val prefs = context.getSharedPreferences("quota-alerts", Context.MODE_PRIVATE)
        PushStore.write(context, "pc", mapOf("endpoint" to "https://example.invalid/up"))
        fun show(epoch: Double, pushed: Boolean) =
            cards.showQuota("pc", epoch, "codex/default", event, "Codex", "额度偏低", "Quota low", pushed)
        show(7.0, true)
        prefs.edit().putBoolean("enabled", true).putLong("pc", 7L).commit()
        show(6.0, true)
        assertEquals(0, manager.activeNotifications.size)
        show(7.0, true)
        show(7.0, false)
        assertEquals("quota-alerts", manager.activeNotifications.single().notification.channelId)
        val token = requireNotNull(cards.token(postedIntent()))
        assertEquals(mapOf("computer" to "pc", "pairedAt" to 7.0, "quota" to "codex/default", "pushed" to true), cards.take(token))
    }

    @Test
    fun disablingPushRevokesOnlyPushedReviewTargets() {
        val task = "11111111-1111-4111-8111-111111111111"
        val reviews = PairedNotices(context)
        PushStore.write(context, "pc", mapOf("endpoint" to "https://example.invalid/up"))
        reviews.showTask("pc", 7.0, task, "22222222-2222-4222-8222-222222222222")
        val pushedTap = postedIntent()
        val pushedToken = requireNotNull(reviews.token(pushedTap))
        assertTrue(notices.allowed("Conversation notifications"))
        reviews.showTask("pc", 7.0, task, "33333333-3333-4333-8333-333333333333", ConversationNotices.CHANNEL)
        val local = manager.activeNotifications.single { it.tag != pushedToken }
        val localTap = shadowOf(local.notification.contentIntent).savedIntent

        PushStore.clear(context)
        reviews.clearPushed()
        reviews.showTask("pc", 7.0, task, "44444444-4444-4444-8444-444444444444")
        assertEquals(1, manager.activeNotifications.size)
        assertNull(reviews.token(pushedTap))
        assertNull(reviews.take(pushedToken))
        val localToken = requireNotNull(reviews.token(localTap))
        assertEquals(false, reviews.take(localToken)?.get("pushed"))
    }

    @Test
    fun pushedFailureAddsOnlyTheRecognizedReasonToTheSameCard() {
        val id = "f".repeat(64)
        PushNotifications.showFailure(context, "pc", "leader", "member", id, "credentials-invalid")
        assertEquals("A team member’s work failed · API credentials need updating",
            manager.activeNotifications.single().notification.extras.getString("android.text"))
        PushNotifications.showFailure(context, "pc", "leader", "member", "e".repeat(64), "secret URL")
        assertEquals("A team member’s work failed",
            manager.activeNotifications.single { it.tag == "pc/${"e".repeat(64)}" }.notification.extras.getString("android.text"))
    }

    @Test
    fun aPushedTurnFailureAndAnIndependentExitKeepSeparateNotifications() {
        val event = "d".repeat(64)
        PushNotifications.showFailure(context, "pc", "chat", "turn", event)
        PushNotifications.showFailure(context, "pc", "chat", "turn", event)
        PushNotifications.show(context, "pc", "chat", "crashed", "Codex")

        val failure = manager.activeNotifications.single { it.tag == "pc/$event" }
        val exit = manager.activeNotifications.single { it.tag == null }
        assertEquals("Antumi", failure.notification.extras.getString("android.title"))
        assertEquals("Codex", exit.notification.extras.getString("android.title"))
        assertEquals(2, manager.activeNotifications.size)
        for (posted in listOf(failure, exit)) {
            val tap = shadowOf(posted.notification.contentIntent).savedIntent
            assertEquals("antumi://chat?c=pc&id=chat", tap.dataString)
        }
    }

    @Test
    fun aBlockedLocalFailureLeavesTheSameEventDeliverableByPush() {
        val event = "c".repeat(64)
        manager.createNotificationChannel(NotificationChannel(
            "local-conversation-alerts", "Conversation notifications", NotificationManager.IMPORTANCE_NONE
        ))
        notices.showFailure("pc", 7.0, "leader", "Conversation notifications", "Work failed", event)
        assertEquals(0, manager.activeNotifications.size)
        PushNotifications.showFailure(context, "pc", "leader", "turn", event)
        assertEquals("conversation-alerts", manager.activeNotifications.single().notification.channelId)
    }

    private fun post(text: String) {
        notices.show("pc", 7.0, "chat", "Conversation notifications", "Antumi", text)
    }

    private fun postedIntent(): Intent =
        shadowOf(manager.activeNotifications.single().notification.contentIntent).savedIntent
}
