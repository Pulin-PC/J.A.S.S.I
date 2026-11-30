package app.jassi.android

import android.app.Notification
import android.app.NotificationManager
import android.app.RemoteInput
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.speech.tts.TextToSpeech
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/**
 * Message notifications, so J.A.S.S.I can say "Message from Riya on WhatsApp", read them when asked, and reply from
 * the notification. Only while the user has given notification access (Settings). Kept in memory only, the last 30
 * from the last day; locked apps (banks, UPI, passwords…) are never kept; one-time codes are never kept or read.
 */
class Listener : NotificationListenerService() {
    private class Item(val key: String, val app: String, val from: String, val text: String, val at: Long, val reply: Notification.Action?)

    companion object {
        @Volatile var instance: Listener? = null
            private set
        private val recent = ArrayDeque<Item>()
        private const val KEEP = 30
        private const val DAY_MS = 24 * 3600_000L
        private fun watched(ctx: Context): Set<String> = Vault.prefs(ctx).getStringSet("watch", emptySet()).orEmpty()

        private fun replies(ctx: Context): List<JSONObject> {
            val list = runCatching { JSONArray(Vault.prefs(ctx).getString("replies", "[]")) }.getOrDefault(JSONArray())
            val cutoff = System.currentTimeMillis() - 3 * DAY_MS
            return List(list.length()) { list.getJSONObject(it) }.filter { it.optLong("at") > cutoff }
        }

        private fun keepReply(ctx: Context, item: JSONObject) {
            val list = (replies(ctx) + item).takeLast(KEEP)
            Vault.prefs(ctx).edit().putString("replies", JSONArray(list).toString()).apply()
        }

        fun forget(ctx: Context) { Vault.prefs(ctx).edit().remove("watch").remove("replies").apply() }

        /** The page's messages({ watch?, reply?, quiet? }): new message notifications, and replies from watched chats. */
        fun messages(ctx: Context, args: JSONObject): JSONObject {
            if (Assist.locked(ctx)) return fail("locked")
            args.optJSONArray("watch")?.let { w ->
                val names = List(w.length()) { w.optString(it) }.filter { it.isNotBlank() }.take(30).toSet()
                Vault.prefs(ctx).edit().putStringSet("watch", names).apply()
            }
            if (!enabled(ctx) || instance == null) return if (args.optBoolean("quiet")) fail("notification_access") else noAccess(ctx)
            args.optJSONObject("reply")?.let { r ->
                val sent = reply(ctx, r.optString("key"), r.optString("text"))
                return if (sent.optBoolean("ok")) ok() else fail(sent.optString("error"))
            }
            val items = list(ctx).optJSONObject("data")?.optJSONArray("items") ?: JSONArray()
            val have = (0 until items.length()).map { items.getJSONObject(it).let { o -> "${o.optString("from")}|${o.optString("text")}|${o.optLong("at")}" } }.toSet()
            for (r in replies(ctx)) if ("${r.optString("from")}|${r.optString("text")}|${r.optLong("at")}" !in have) items.put(r)
            return ok().put("items", items)
        }

        private val CODE = Regex("""\b(otp|one[- ]time|verification code|passcode|security code|login code|\d{4,8} is your)\b""", RegexOption.IGNORE_CASE)

        fun enabled(ctx: Context): Boolean =
            Settings.Secure.getString(ctx.contentResolver, "enabled_notification_listeners")?.contains(ComponentName(ctx, Listener::class.java).flattenToString()) == true

        private fun noAccess(ctx: Context): JSONObject {
            try { ctx.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) {}
            return JSONObject().put("ok", false).put("error", "notification_access")
        }

        fun list(ctx: Context): JSONObject {
            if (instance == null) return noAccess(ctx)
            val items = JSONArray()
            synchronized(recent) {
                val cutoff = System.currentTimeMillis() - DAY_MS
                for (i in recent.reversed()) if (i.at > cutoff) items.put(JSONObject().put("key", i.key).put("app", i.app).put("from", i.from).put("text", i.text).put("at", i.at).put("canReply", i.reply != null))
            }
            return JSONObject().put("ok", true).put("data", JSONObject().put("items", items))
        }

        fun reply(ctx: Context, key: String, text: String): JSONObject {
            val me = instance ?: return noAccess(ctx)
            if (text.isBlank() || text.length > 1000) return JSONObject().put("ok", false).put("error", "bad_args")
            val item = synchronized(recent) { recent.lastOrNull { it.key == key } } ?: return JSONObject().put("ok", false).put("error", "stale")
            val action = item.reply ?: return JSONObject().put("ok", false).put("error", "unsupported")
            val inputs = action.remoteInputs ?: return JSONObject().put("ok", false).put("error", "unsupported")
            val intent = Intent()
            RemoteInput.addResultsToIntent(inputs, intent, Bundle().apply { for (r in inputs) putCharSequence(r.resultKey, text) })
            return try {
                action.actionIntent.send(me, 0, intent)
                synchronized(recent) { recent.removeAll { it.key == key } }
                JSONObject().put("ok", true).put("data", JSONObject().put("done", true))
            } catch (_: Exception) { JSONObject().put("ok", false).put("error", "failed") }
        }
    }

    private var tts: TextToSpeech? = null
    private var ttsReady = false

    override fun onListenerConnected() {
        instance = this
        tts = TextToSpeech(this) { ttsReady = it == TextToSpeech.SUCCESS; if (ttsReady) tts?.language = Locale("en", "IN") }
    }

    override fun onListenerDisconnected() { shutDown() }
    override fun onDestroy() { shutDown(); super.onDestroy() }
    private fun shutDown() {
        if (instance === this) instance = null
        synchronized(recent) { recent.clear() }
        tts?.shutdown(); tts = null
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        val n = sbn?.notification ?: return
        val pkg = sbn.packageName ?: return
        if (pkg == packageName || sbn.isOngoing || n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
        if (Policy.isLocked(pkg.lowercase(), Vault.blockedApps(this))) return
        val reply = n.actions?.firstOrNull { a -> a.remoteInputs?.isNotEmpty() == true && (Build_SEMANTIC_REPLY(a) || a.title?.toString()?.contains("reply", true) == true) }
        val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)
        val isMessage = style != null || n.category == Notification.CATEGORY_MESSAGE || n.category == Notification.CATEGORY_EMAIL || reply != null
        if (!isMessage) return
        val x = n.extras
        val from = (x.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE) ?: x.getCharSequence(Notification.EXTRA_TITLE))?.toString()?.take(60) ?: return
        // A chat notification says who wrote each line and when. Your own line (no sender) is never someone's message.
        val last = style?.messages?.lastOrNull()
        if (last != null && last.person == null) return
        val raw = last?.text?.toString() ?: x.getCharSequence(Notification.EXTRA_TEXT)?.toString().orEmpty()
        val at = last?.timestamp?.takeIf { it > 0 } ?: sbn.postTime
        val text = if (CODE.containsMatchIn(raw)) "(a one-time code, hidden)" else Nodes.redact(raw).take(300)
        val app = Apps.name(this, pkg)
        val fresh = synchronized(recent) {
            val seen = recent.any { it.key == sbn.key && it.text == text && it.at == at }
            recent.removeAll { it.key == sbn.key }
            recent.addLast(Item(sbn.key, app, from, text, at, reply))
            while (recent.size > KEEP) recent.removeFirst()
            !seen
        }
        if (!fresh) return
        // Someone you're waiting to hear from: kept (even once you've read it) and told to J.A.S.S.I.
        if (ChatNames.watched(from, watched(this))) {
            val item = JSONObject().put("app", app).put("from", from).put("text", text).put("at", at)
            keepReply(this, item)
            if (!Assist.locked(this)) Shell.bridge?.event(JSONObject(item.toString()).put("type", "message"))
        }
        if (!Assist.locked(this)) announce(from, app)   // nothing is said aloud on a locked phone
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        val key = sbn?.key ?: return
        synchronized(recent) { recent.removeAll { it.key == key } }   // read or dismissed on the phone: gone here too
    }

    /** "Message from Riya on WhatsApp" — the sender only, never the words, and never in Do Not Disturb. */
    private fun announce(from: String, app: String) {
        if (!Vault.prefs(this).getBoolean("announce_messages", true) || !ttsReady) return
        val nm = getSystemService(NotificationManager::class.java)
        if (nm.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL) return
        tts?.speak("Message from $from on $app", TextToSpeech.QUEUE_ADD, null, "jassi-msg")
    }

    @Suppress("FunctionName")
    private fun Build_SEMANTIC_REPLY(a: Notification.Action): Boolean =
        android.os.Build.VERSION.SDK_INT >= 28 && a.semanticAction == Notification.Action.SEMANTIC_ACTION_REPLY
}
