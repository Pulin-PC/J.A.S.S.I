package app.jassi.android

import android.content.Context
import org.json.JSONObject

/**
 * The device channel (contract §4): asks the computer for the next thing to do, does it through
 * [ScreenService], posts the result. Every call goes through the relay (Relay.kt) as the signed-in
 * J.A.S.S.I account, carrying this phone's own device token. It runs in native code so it keeps going while another app
 * is in front, and only while the phone is paired AND the user has switched the service on.
 * The token is never logged; nothing read from the screen is stored.
 */
object DeviceChannel {
    private const val WAIT_SECONDS = 25

    @Volatile private var loop: Thread? = null
    @Volatile private var open: UrlHttp? = null

    /** Start or stop to match the current state. Call after pair / unpair and when the service comes or goes. */
    @Synchronized
    fun refresh(context: Context) {
        val app = context.applicationContext
        val shouldRun = ScreenService.instance != null && Vault.load(app) != null
        if (!shouldRun) return stop()
        if (loop?.isAlive == true) stop()   // paired again, maybe with a new token: start fresh
        loop = Thread({ run(app) }, "jassi-device-channel").apply {
            isDaemon = true
            start()
        }
    }

    @Synchronized
    fun stop() {
        val thread = loop ?: return
        loop = null
        thread.interrupt()
        open?.cancel()   // the old loop's request; a new loop has its own
        open = null
    }

    private fun active() = loop === Thread.currentThread()

    private fun run(context: Context) {
        val backoff = Backoff()
        val http = UrlHttp().also { open = it }
        val relay = Relay(http, Accounts.get(context))
        while (active()) {
            val pairing = Vault.load(context) ?: break
            val service = ScreenService.instance ?: break
            if (!Origins.serverAllowed(pairing.server)) break   // an old pairing with the website: the page pairs again
            try {
                val next = call(relay, "GET", "/api/device/next?wait=$WAIT_SECONDS", pairing.token, null)
                if (next.signin) {
                    // Signed out of the J.A.S.S.I account: stay paired, wait, and look again.
                    Thread.sleep(backoff.nextDelay())
                    continue
                }
                when (next.status) {
                    200 -> {
                        backoff.reset()
                        val op = JSONObject(next.body)
                        val result = if (op.optString("op") == "update_check") {
                            // The server heard about a new release: ask GitHub and tell the user (Updater.kt).
                            Thread { Updater.checkNow(context.applicationContext, true) }.start()
                            JSONObject().put("ok", true).put("data", JSONObject().put("checking", true))
                        } else service.run(op.optString("op"), op.optJSONObject("args") ?: JSONObject())
                        if (active()) post(relay, pairing, result.put("id", op.opt("id")))
                    }
                    204 -> backoff.reset()
                    401 -> {
                        // The computer no longer knows this phone: forget the token and stop.
                        if (active()) {
                            Vault.clear(context)
                            synchronized(this) { if (active()) loop = null }
                        }
                        return
                    }
                    else -> Thread.sleep(backoff.nextDelay())
                }
            } catch (_: InterruptedException) {
                return
            } catch (_: Exception) {
                if (!active()) return
                try { Thread.sleep(backoff.nextDelay()) } catch (_: InterruptedException) { return }
            }
        }
    }

    private fun post(relay: Relay, pairing: Vault.Pairing, result: JSONObject) {
        repeat(2) {
            try {
                if (call(relay, "POST", "/api/device/result", pairing.token, result.toString()).status in 200..299) return
            } catch (_: InterruptedException) {
                return
            } catch (_: Exception) {
            }
            try { Thread.sleep(1_000) } catch (_: InterruptedException) { return }
        }
    }

    private fun call(relay: Relay, method: String, path: String, token: String, body: String?): Relay.Answer {
        val headers = JSONObject().put("authorization", "Bearer $token").put("accept", "application/json")
        if (body != null) headers.put("content-type", "application/json")
        val answer = relay.call(method, path, headers, body, limitMs = (WAIT_SECONDS + 60) * 1_000L)
        if (Thread.currentThread().isInterrupted) throw InterruptedException()
        return answer
    }
}
