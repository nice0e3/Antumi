package app.antumi.android

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ResolveInfo
import app.antumi.push.ComputerNotices
import app.antumi.push.PushStore
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28], manifest = Config.NONE)
class ComputerNoticesTest {
    private val context get() = RuntimeEnvironment.getApplication()
    private val manager get() = context.getSystemService(NotificationManager::class.java)
    private val records get() = context.getSharedPreferences("computer-notice-deliveries", Context.MODE_PRIVATE)
    private val pairing = "computer:1"
    private val replacement = "computer:2"

    @Before
    fun registerLauncher() {
        val launch = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(context.packageName)
        shadowOf(context.packageManager).addResolveInfoForIntentNoDefaults(launch, ResolveInfo().apply {
            activityInfo = ActivityInfo().apply {
                packageName = context.packageName
                name = "app.antumi.android.TestMainActivity"
            }
        })
    }

    @Test
    fun relayAndLocalShareDeliveryAndRejectLateNotifications() {
        val notices = ComputerNotices(context)
        PushStore.write(context, "computer", mapOf("endpoint" to "https://example.test"))
        notices.configure(pairing, true, true, 7, "Test computer", 0)
        fun payload(kind: String, round: Int, revision: Int = 7) = JSONObject()
            .put("kind", kind).put("pairedAt", 1).put("revision", revision).put("round", round)

        notices.push("computer", payload("computer-recovered", 1))
        notices.push("computer", payload("computer-offline", 1))
        assertEquals(0, manager.activeNotifications.size)

        assertEquals("local", notices.show(pairing, "Computer alerts", "Test computer", "Down", "local", true))
        notices.push("computer", payload("computer-offline", 2))
        assertEquals("local", notices.restore(pairing))
        notices.push("computer", payload("computer-recovered", 2))
        val card = manager.activeNotifications.single().notification
        assertNull(notices.recover(pairing, "Computer alerts", "Test computer", "Again", "second", "local"))
        notices.push("computer", payload("computer-offline", 2))
        assertEquals(card.extras.getCharSequence(android.app.Notification.EXTRA_TEXT),
            manager.activeNotifications.single().notification.extras.getCharSequence(android.app.Notification.EXTRA_TEXT))

        notices.configure(pairing, false, false, 8, "", 0)
        notices.configure(pairing, true, true, 9, "Test computer", 0)
        notices.push("computer", payload("computer-offline", 3))
        assertEquals(0, manager.activeNotifications.size)

        notices.push("computer", payload("computer-offline", 3, revision = 9))
        assertEquals(1, manager.activeNotifications.size)
        notices.closeRemoteThrough(pairing, 3)
        assertEquals(0, manager.activeNotifications.size)
    }

    @Test
    fun reconcilesOnlyTheMatchingPendingInstanceAndRemembersItAfterDismissal() {
        val notices = ComputerNotices(context)
        assertEquals("first", notices.show(pairing, "Computer alerts", "Outage", "Down", "first", true))
        // Recreate the observable state of a process death just after notify.
        records.edit().putString(pairing, "posting:other").commit()
        assertNull(ComputerNotices(context).restore(pairing))
        assertEquals("posting:other", records.getString(pairing, null))
        records.edit().putString(pairing, "posting:first").commit()
        assertEquals("first", ComputerNotices(context).restore(pairing))
        notices.cancel(pairing, "first")
        assertEquals(0, manager.activeNotifications.size)
        assertEquals("first", ComputerNotices(context).restore(pairing))
        assertEquals("first", notices.show(pairing, "Computer alerts", "Outage", "Down", "duplicate", true))
        assertEquals(0, manager.activeNotifications.size)
    }

    @Test
    fun clearsTheMarkerAtAuthenticationEvenIfTheOldCardIsStillPresent() {
        val notices = ComputerNotices(context)
        assertEquals("first", notices.show(pairing, "Computer alerts", "Outage", "Down", "first", true))
        notices.finish(pairing)
        assertFalse(records.contains(pairing))
        assertNull(ComputerNotices(context).restore(pairing))
        assertEquals(0, manager.activeNotifications.size)
        assertEquals("second", notices.show(pairing, "Computer alerts", "Outage", "Down", "second", true))
    }

    @Test
    fun leavesRefusedNoticesUnrecordedAndOnlyCancelsThePrecedingCard() {
        val notices = ComputerNotices(context)
        assertEquals("first", notices.show(pairing, "Computer alerts", "Outage", "Down", "first", true))
        notices.finish(pairing)
        shadowOf(manager).setNotificationsEnabled(false)
        assertNull(notices.show(pairing, "Computer alerts", "Recovered", "Up", "recovery", false))
        assertNull(notices.show(replacement, "Computer alerts", "Outage", "Down", "refused", true))
        assertFalse(records.contains(replacement))
        notices.cancel(pairing, "first")
        assertEquals(0, manager.activeNotifications.size)
        shadowOf(manager).setNotificationsEnabled(true)
        assertEquals("next", notices.show(pairing, "Computer alerts", "Outage", "Down", "next", true))
        notices.cancel(pairing, "first")
        assertEquals("next", notices.restore(pairing))
        assertEquals(1, manager.activeNotifications.size)
    }

    @Test
    fun discardsOnlyTheOldPairing() {
        val notices = ComputerNotices(context)
        notices.show(pairing, "Computer alerts", "Old", "Down", "first", true)
        notices.show(replacement, "Computer alerts", "New", "Down", "second", true)
        notices.discard(pairing)
        assertNull(notices.restore(pairing))
        assertEquals("second", notices.restore(replacement))
        assertEquals(replacement, manager.activeNotifications.single().tag)
    }
}
