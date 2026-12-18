package app.antumi.android

import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import app.antumi.push.PairedNotices
import app.antumi.push.ComputerNotices
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.Executors

class AntumiAndroidModule : Module() {
    companion object {
        const val OPEN_CONVERSATION_NOTICE = PairedNotices.OPEN_NOTICE
        private val computerNoticeQueue = Executors.newSingleThreadExecutor()
    }

    private val handler = Handler(Looper.getMainLooper())
    private val timers = mutableMapOf<Int, Runnable>()
    private var serviceOwner: Int? = null
    private var tappedNotice: String? = null
    // What the system's default-network callback last said; null until the first callback.
    private var reliableNetwork: Boolean? = null
    private var defaultNetwork: Network? = null
    private var networkRevision = 0
    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = onNetworkQueue {
            defaultNetwork = network
            announce(true)
        }

        override fun onLost(network: Network) = onNetworkQueue {
            if (defaultNetwork != null && defaultNetwork != network) return@onNetworkQueue
            defaultNetwork = null
            announce(false)
        }

        private fun announce(available: Boolean) {
            reliableNetwork = available
            sendEvent("network", networkSnapshot(available))
        }
    }
    private val notices by lazy { ConversationNotices(requireNotNull(appContext.reactContext).applicationContext) }
    private val taskReviews by lazy { PairedNotices(requireNotNull(appContext.reactContext).applicationContext) }
    private val computerNotices by lazy { ComputerNotices(requireNotNull(appContext.reactContext).applicationContext) }

    private fun noticeToken(intent: Intent?) = notices.token(intent) ?: taskReviews.token(intent)

    private fun onNetworkQueue(update: () -> Unit) {
        if (Looper.myLooper() == handler.looper) update() else handler.post(update)
    }

    private fun networkSnapshot(available: Boolean) = mapOf("available" to available, "revision" to ++networkRevision)

    private fun withComputerNotices(promise: Promise, action: (ComputerNotices) -> Any?) {
        val notices = computerNotices
        computerNoticeQueue.execute {
            try {
                promise.resolve(synchronized(ComputerNotices.lock) { action(notices) })
            } catch (error: Exception) {
                promise.reject("ERR_COMPUTER_NOTICE", error.message, error)
            }
        }
    }

    override fun definition() = ModuleDefinition {
        Name("AntumiAndroid")
        Events("timer", "connectionService", "conversationNoticeTapped", "network")

        OnCreate {
            runCatching {
                val connectivity = requireNotNull(appContext.reactContext).getSystemService(ConnectivityManager::class.java)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    connectivity.registerDefaultNetworkCallback(networkCallback, handler)
                } else {
                    connectivity.registerDefaultNetworkCallback(networkCallback)
                }
            }
        }

        Function("scheduleTimer") { id: Int, delay: Int ->
            handler.post {
                timers.remove(id)?.let(handler::removeCallbacks)
                val timer = Runnable {
                    timers.remove(id)
                    sendEvent("timer", mapOf("id" to id))
                }
                timers[id] = timer
                handler.postDelayed(timer, delay.toLong().coerceAtLeast(0))
            }
        }

        Function("cancelTimer") { id: Int ->
            handler.post { timers.remove(id)?.let(handler::removeCallbacks) }
        }

        AsyncFunction("startConnection") { owner: Int, channel: String, title: String, body: String ->
            val context = appContext.reactContext ?: return@AsyncFunction false
            val activity = appContext.currentActivity as? LifecycleOwner
            if (activity?.lifecycle?.currentState != Lifecycle.State.RESUMED) {
                return@AsyncFunction false
            }
            serviceOwner = owner
            ConnectionService.start(context, owner, channel, title, body) { type ->
                sendEvent("connectionService", mapOf("owner" to owner, "type" to type))
            }
        }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)

        AsyncFunction("stopConnection") { owner: Int ->
            appContext.reactContext?.let { ConnectionService.stop(it, owner) }
            if (serviceOwner == owner) serviceOwner = null
        }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)

        AsyncFunction("canNotify") { channel: String -> notices.allowed(channel) }
            .runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)
        AsyncFunction("showNotice") { computer: String, pairedAt: Double, conversation: String, channel: String, title: String, body: String ->
            notices.show(computer, pairedAt, conversation, channel, title, body)
            Unit
        }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)
        AsyncFunction("showFailureNotice") { computer: String, pairedAt: Double, conversation: String, channel: String, body: String, id: String ->
            notices.showFailure(computer, pairedAt, conversation, channel, body, id)
        }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)
        AsyncFunction("showTaskReview") { computer: String, pairedAt: Double, task: String, channel: String, id: String ->
            if (notices.allowed(channel)) taskReviews.showTask(computer, pairedAt, task, id, ConversationNotices.CHANNEL)
        }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)
        AsyncFunction("clearNotices") { computer: String, conversation: String ->
            notices.clear(computer, conversation)
        }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)
        AsyncFunction("takeNotice") {
            val token = tappedNotice ?: noticeToken(appContext.currentActivity?.intent)
            tappedNotice = null
            token?.let { notices.take(it) ?: taskReviews.take(it) }
        }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)

        AsyncFunction("installUpdate") { contentUri: String ->
            val activity = requireNotNull(appContext.currentActivity)
            activity.startActivity(Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(Uri.parse(contentUri), "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            })
        }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)
        AsyncFunction("canNotifyComputer") { channel: String, promise: Promise ->
            withComputerNotices(promise) { it.allowed(channel) }
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("showComputerNotice") { pairing: String, channel: String, title: String, body: String, token: String, offline: Boolean, promise: Promise ->
            withComputerNotices(promise) { it.show(pairing, channel, title, body, token, offline) }
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("restoreComputerNotice") { pairing: String, promise: Promise ->
            withComputerNotices(promise) { it.restore(pairing) }
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("recoverComputerNotice") { pairing: String, channel: String, title: String, body: String, token: String, offlineToken: String, promise: Promise ->
            withComputerNotices(promise) { it.recover(pairing, channel, title, body, token, offlineToken) }
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("finishComputerOutage") { pairing: String, promise: Promise ->
            withComputerNotices(promise) { it.finishAfterAuthentication(pairing) }
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("discardComputerNotices") { pairing: String, promise: Promise ->
            withComputerNotices(promise) { it.discard(pairing) }
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("configureComputerPush") { pairing: String, enabled: Boolean, recovery: Boolean, revision: Double, title: String, lastOnlineAt: Double, promise: Promise ->
            withComputerNotices(promise) { it.configure(pairing, enabled, recovery, revision.toLong(), title, lastOnlineAt.toLong()) }
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("closeComputerPushThrough") { pairing: String, round: Double, promise: Promise ->
            withComputerNotices(promise) { it.closeRemoteThrough(pairing, round.toLong()) }
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("cancelComputerNotice") { pairing: String, token: String?, promise: Promise ->
            withComputerNotices(promise) { it.cancel(pairing, token) }
        }.runOnQueue(Queues.MAIN)
        // Reads and callbacks share the main looper. Revisions also order their JS deliveries.
        AsyncFunction("networkAvailable") {
            networkSnapshot(reliableNetwork ?: (appContext.reactContext?.getSystemService(ConnectivityManager::class.java)?.activeNetwork != null))
        }.runOnQueue(Queues.MAIN)

        OnNewIntent { intent ->
            noticeToken(intent)?.let {
                tappedNotice = it
                sendEvent("conversationNoticeTapped")
            }
        }

        OnDestroy {
            runCatching {
                appContext.reactContext?.getSystemService(ConnectivityManager::class.java)
                    ?.unregisterNetworkCallback(networkCallback)
            }
            handler.post {
                timers.values.forEach(handler::removeCallbacks)
                timers.clear()
                val owner = serviceOwner
                if (owner != null) appContext.reactContext?.let { ConnectionService.stop(it, owner) }
                serviceOwner = null
            }
        }
    }
}
