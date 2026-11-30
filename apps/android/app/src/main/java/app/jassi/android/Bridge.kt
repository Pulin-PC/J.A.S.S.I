package app.jassi.android

import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONException
import org.json.JSONObject
import java.util.concurrent.Executors

typealias Reply = (JSONObject) -> Unit

fun ok(): JSONObject = JSONObject().put("ok", true)
fun fail(error: String): JSONObject = JSONObject().put("ok", false).put("error", error)

/** Lets the screen service reach the page (for the "stopped" event) when the app's window exists. */
object Shell {
    @Volatile
    var bridge: Bridge? = null

    @Volatile
    var activity: MainActivity? = null
}

/**
 * window.jassiNative (contract §2). The page talks to us over a web message channel that
 * WebView itself only opens for the J.A.S.S.I origin; we also refuse anything that is not the main frame.
 */
class Bridge(private val activity: MainActivity, private val web: WebView) {
    private val main = Handler(Looper.getMainLooper())
    private val jassiOrigin = Origins.of(BuildConfig.JASSI_URL)!!
    private var page: JavaScriptReplyProxy? = null
    private val waiting = ArrayDeque<JSONObject>()
    private val worker = Executors.newSingleThreadExecutor()

    fun install(): Boolean {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        ) return false   // very old WebView: the site still loads, just without native extras
        val origins = setOf(jassiOrigin)
        WebViewCompat.addWebMessageListener(web, "__jassiHost", origins) { _, message, sourceOrigin, isMainFrame, reply ->
            if (isMainFrame && Origins.same(sourceOrigin.toString(), jassiOrigin)) message.data?.let { onMessage(it, reply) }
        }
        val script = activity.assets.open("bridge.js").bufferedReader().use { it.readText() }
            .replace("__VERSION__", BuildConfig.VERSION_NAME)
        WebViewCompat.addDocumentStartJavaScript(web, script, origins)
        return true
    }

    /** Shell → web event. Kept until a page is there to receive it. */
    fun event(detail: JSONObject) {
        main.post {
            val p = page
            if (p != null) send(p, JSONObject().put("event", detail))
            else if (waiting.size < 20) waiting.add(detail)
        }
    }

    private fun onMessage(raw: String, reply: JavaScriptReplyProxy) {
        val msg = try { JSONObject(raw) } catch (_: JSONException) { return }
        if (msg.has("hello")) {
            if (page != null) {   // a fresh page: what the old one asked for no longer applies
                activity.voice.cancel()
                Presence.end()
            }
            page = reply
            while (waiting.isNotEmpty()) send(reply, JSONObject().put("event", waiting.removeFirst()))
            return
        }
        val id = msg.optInt("id")
        var answered = false
        val done: Reply = { result ->
            main.post {
                if (!answered) {
                    answered = true
                    send(reply, JSONObject().put("id", id).put("result", result))
                }
            }
        }
        try {
            call(msg.optString("method"), msg.opt("args"), done)
        } catch (e: Exception) {
            if (BuildConfig.DEBUG) Log.w("jassi", "bridge call failed", e)
            done(fail("failed"))
        }
    }

    private fun send(to: JavaScriptReplyProxy, message: JSONObject) {
        try { to.postMessage(message.toString()) } catch (_: Exception) { }
    }

    private fun call(method: String, args: Any?, done: Reply) {
        val o = args as? JSONObject ?: JSONObject()
        when (method) {
            "openExternal" -> {
                val url = (args as? String) ?: o.optString("url")
                done(if (External.open(activity, url)) ok() else fail("bad_url"))
            }
            "listApps" -> worker.execute { done(Apps.json(activity)) }
            "permissions" -> done(Perms.snapshot(activity))
            "openPermission" -> done(activity.openPermission((args as? String) ?: o.optString("kind")))
            "pair" -> worker.execute { done(pair(o)) }
            "unpair" -> worker.execute {
                DeviceChannel.stop()
                ScreenService.instance?.stopFromWeb()
                Vault.clear(activity)
                Reminders.clear(activity)
                Listener.forget(activity)
                done(ok())
            }
            "setPolicy" -> {
                val ids = o.optJSONArray("blockedApps")
                Vault.setBlockedApps(activity, List(ids?.length() ?: 0) { ids!!.optString(it) })
                done(ok())
            }
            "notify" -> done(Notify.show(activity, o.optString("title"), o.optString("body")))
            // The assistant's own jobs (Assist.kt, Reminders.kt, Listener.kt): each answers with what really happened.
            "openApp" -> worker.execute { done(Assist.openApp(activity, o)) }
            "navigate" -> worker.execute { done(Assist.navigate(activity, o)) }
            "clock" -> worker.execute { done(Assist.clock(activity, o)) }
            "reminders" -> worker.execute {
                val result = Reminders.apply(activity, o)
                if (!result.optBoolean("notifications")) main.post { activity.openPermission("notifications") }
                done(result)
            }
            "messages" -> worker.execute { done(Listener.messages(activity, o)) }
            "biometric" -> Biometric.ask(activity, o.optString("reason"), done)
            "listenStart" -> done(activity.voice.listenStart(o.optString("lang").ifBlank { null }, o.optBoolean("onDevice")))
            "listenStop" -> done(activity.voice.listenStop())
            "speak" -> activity.voice.speak(o.optString("text"), o.optString("lang").ifBlank { null }, done)
            "speakStop" -> done(activity.voice.speakStop())
            "bubble" -> done(Presence.bubble(activity, o))
            "stop" -> {
                ScreenService.instance?.stopFromWeb()
                done(ok())
            }
            "updateCheck" -> worker.execute { done(Updater.checkNow(activity, false)) }
            "updateInstall" -> worker.execute { done(Updater.install(activity)) }
            else -> done(fail("unknown_method"))
        }
    }

    private fun pair(o: JSONObject): JSONObject {
        val server = o.optString("server")
        val deviceId = o.optString("deviceId")
        val token = o.optString("token")
        if (deviceId.isBlank() || token.isBlank()) return fail("bad_args")
        if (!Origins.serverAllowed(server, BuildConfig.JASSI_URL, BuildConfig.DEBUG)) return fail("bad_server")
        Vault.save(activity, Vault.Pairing(Origins.of(server)!!, deviceId, token))
        DeviceChannel.refresh(activity)   // starts now if screen control is on, otherwise when the user switches it on
        return ok()
    }
}
