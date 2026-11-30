package app.jassi.android

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

/**
 * The phone reaches its owner's computer through the Supabase relay (supabase/functions/relay): the J.A.S.S.I
 * account (Supabase Auth) is owned here, in native code, so only ONE place ever refreshes its rotating tokens.
 * Plain Kotlin (no Android types) so it is unit tested with a fake HTTP layer. Tokens are never logged.
 */
object Supa {
    const val URL = "https://lblbqtocylorieofqmzi.supabase.co"
    const val KEY = "sb_publishable_r3SAC-GP-nLRtvHFrjxiVA_e9dGaMim"   // publishable: public by design
    const val REDIRECT = "jassi://auth/account"

    fun b64url(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    fun verifier(): String = b64url(ByteArray(32).also { SecureRandom().nextBytes(it) })
    fun challenge(verifier: String): String = b64url(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()))
    fun authorizeUrl(challenge: String): String =
        "$URL/auth/v1/authorize?provider=google&redirect_to=${URLEncoder.encode(REDIRECT, "UTF-8")}" +
            "&code_challenge=$challenge&code_challenge_method=s256"
}

/** The HTTP layer, swappable in tests. Throws IOException when the network is not there. */
interface Http {
    class Res(val code: Int, val type: String, val body: String)
    fun send(method: String, url: String, headers: Map<String, String>, body: String?, timeoutMs: Int): Res
}

/** HttpURLConnection, with the open request kept so another thread can cut it short (DeviceChannel.stop). */
class UrlHttp : Http {
    @Volatile private var open: HttpURLConnection? = null

    fun cancel() { val c = open; if (c != null) Thread { c.disconnect() }.start() }

    override fun send(method: String, url: String, headers: Map<String, String>, body: String?, timeoutMs: Int): Http.Res {
        if (!url.startsWith("https://")) throw IOException("https only")
        val c = URL(url).openConnection() as HttpURLConnection
        open = c
        try {
            c.requestMethod = method
            c.connectTimeout = 15_000
            c.readTimeout = timeoutMs
            c.useCaches = false
            for ((k, v) in headers) c.setRequestProperty(k, v)
            if (body != null) {
                c.doOutput = true
                c.outputStream.use { it.write(body.toByteArray()) }
            }
            val code = c.responseCode
            val stream = if (code < 400) c.inputStream else c.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            return Http.Res(code, c.contentType ?: "application/json", text)
        } finally {
            open = null
            c.disconnect()
        }
    }
}

/** A signed-in Supabase session. expiresAt is epoch milliseconds. */
class Session(val access: String, val refresh: String, val expiresAt: Long, val user: JSONObject) {
    fun toJson(): String = JSONObject().put("access", access).put("refresh", refresh).put("expiresAt", expiresAt).put("user", user).toString()

    companion object {
        fun parse(text: String?): Session? = try {
            val o = JSONObject(text ?: return null)
            Session(o.getString("access"), o.getString("refresh"), o.getLong("expiresAt"), o.optJSONObject("user") ?: JSONObject())
        } catch (_: Exception) { null }

        /** Supabase's token answer → a session, or null when it isn't one. */
        fun fromToken(o: JSONObject, now: Long): Session? {
            val access = o.optString("access_token"); val refresh = o.optString("refresh_token")
            if (access.isBlank() || refresh.isBlank()) return null
            val u = o.optJSONObject("user") ?: JSONObject()
            val meta = u.optJSONObject("user_metadata") ?: JSONObject()
            val user = JSONObject()
                .put("id", u.optString("id"))
                .put("email", u.optString("email"))
                .put("name", meta.optString("full_name").ifBlank { meta.optString("name") })
                .put("picture", meta.optString("avatar_url").ifBlank { meta.optString("picture") })
            return Session(access, refresh, now + o.optLong("expires_in", 3600) * 1000, user)
        }
    }
}

interface SessionStore {
    fun load(): Session?
    fun save(session: Session)
    fun clear()
}

/** Not signed in, or the account could not be reached for a moment. */
class AccountUnavailable : Exception()

/** The J.A.S.S.I account: sign in, keep the session fresh, sign out. onChange gets {signedIn, user} for the page. */
class Account(
    private val http: Http,
    private val store: SessionStore,
    private val now: () -> Long = System::currentTimeMillis,
    private val onChange: (JSONObject) -> Unit = {},
) {
    private val headers = mapOf("apikey" to Supa.KEY, "content-type" to "application/json")

    fun info(): JSONObject {
        val s = store.load()
        return JSONObject().put("signedIn", s != null).put("user", s?.user ?: JSONObject.NULL)
    }

    private fun signedIn(s: Session): JSONObject = JSONObject().put("signedIn", true).put("user", s.user)
    private fun out(error: String?): JSONObject = JSONObject().put("signedIn", false).also { if (error != null) it.put("error", error) }

    /** grant_type pkce or password. Returns the {signedIn, user[, error]} answer, and tells the page. */
    private fun grant(type: String, body: JSONObject): JSONObject {
        val answer = try {
            val r = http.send("POST", "${Supa.URL}/auth/v1/token?grant_type=$type", headers, body.toString(), 20_000)
            val s = if (r.code == 200) Session.fromToken(JSONObject(r.body), now()) else null
            if (s != null) { store.save(s); signedIn(s) }
            else out(if (r.code in 400..499) "rejected" else "failed")
        } catch (_: IOException) { out("offline") } catch (_: Exception) { out("failed") }
        onChange(answer)
        return answer
    }

    fun exchange(code: String, verifier: String) = grant("pkce", JSONObject().put("auth_code", code).put("code_verifier", verifier))
    fun password(email: String, password: String) = grant("password", JSONObject().put("email", email).put("password", password))
    fun failed(error: String): JSONObject = out(error).also(onChange)

    fun signOut(): JSONObject {
        val s = store.load()
        store.clear()
        if (s != null) try {
            http.send("POST", "${Supa.URL}/auth/v1/logout?scope=local", headers + ("authorization" to "Bearer ${s.access}"), "{}", 10_000)
        } catch (_: Exception) { }
        return out(null).also(onChange)
    }

    /**
     * An access token with at least a minute left, refreshing it first when needed (one refresh at a time).
     * null: signed out (also after the account refused the refresh: the session is gone and the page is told).
     * Throws IOException with no network, AccountUnavailable when the account answered oddly.
     */
    @Synchronized
    fun token(force: Boolean = false): String? {
        val s = store.load() ?: return null
        if (!force && s.expiresAt - now() > 60_000) return s.access
        val r = http.send("POST", "${Supa.URL}/auth/v1/token?grant_type=refresh_token", headers,
            JSONObject().put("refresh_token", s.refresh).toString(), 20_000)
        if (r.code == 400 || r.code == 401) {
            store.clear()
            onChange(out(null))
            return null
        }
        val fresh = (if (r.code == 200) try { Session.fromToken(JSONObject(r.body), now()) } catch (_: Exception) { null } else null)
            ?: throw AccountUnavailable()
        // Some answers leave the user out: keep the one we had.
        val kept = if (fresh.user.optString("id").isBlank()) Session(fresh.access, fresh.refresh, fresh.expiresAt, s.user) else fresh
        store.save(kept)
        return kept.access
    }
}

/** One call through the relay to the owner's computer: {status, type, body}. */
class Relay(private val http: Http, private val account: Account, private val now: () -> Long = System::currentTimeMillis) {
    class Answer(val status: Int, val type: String, val body: String) {
        /** The "sign in to your J.A.S.S.I account" answer (not a 401 from the computer itself). */
        val signin get() = status == 401 && body == SIGNIN
        fun toJson(): JSONObject = JSONObject().put("status", status).put("type", type).put("body", body)
    }

    companion object {
        const val SIGNIN = """{"signin":true,"google":true,"account":true}"""
        const val LIMIT_MS = 5 * 60_000L
        private const val JSON = "application/json"
        val SIGNED_OUT = Answer(401, JSON, SIGNIN)
        val OFFLINE = Answer(503, JSON, """{"error":"offline","say":"No internet connection."}""")
        val UNAVAILABLE = Answer(503, JSON, """{"error":"offline","say":"Couldn't reach your J.A.S.S.I account. Try again in a moment."}""")
        val TIMEOUT = Answer(504, JSON, """{"error":"timeout"}""")
        val BAD = Answer(400, JSON, """{"error":"bad_call"}""")

        /** A 401 from Supabase itself (our sign-in token), not from the computer. */
        fun sessionProblem(r: Http.Res): Boolean {
            if (r.code != 401) return false
            val o = try { JSONObject(r.body) } catch (_: Exception) { return true }
            return o.optString("error") == "sign_in" || o.optString("message").contains("JWT", true) || o.optString("msg").contains("JWT", true)
        }
    }

    fun call(method: String, path: String, headers: JSONObject?, body: String?, limitMs: Long = LIMIT_MS): Answer {
        val m = method.uppercase()
        if (!path.startsWith("/api/") || m !in setOf("GET", "POST")) return BAD
        val until = now() + limitMs
        val request = JSONObject().put("method", m).put("path", path)
            .put("headers", headers ?: JSONObject()).put("body", body ?: "")
        var ticket: String? = null
        var retried = false
        try {
            while (true) {
                val left = until - now()
                if (left <= 0) return TIMEOUT
                val wait = minOf(100L, maxOf(1L, left / 1000))
                val token = account.token(force = retried) ?: return SIGNED_OUT
                val auth = mapOf("apikey" to Supa.KEY, "authorization" to "Bearer $token", "content-type" to JSON)
                val timeout = ((wait + 20) * 1000).toInt()
                val r = if (ticket == null) {
                    http.send("POST", "${Supa.URL}/functions/v1/relay", auth, request.put("wait", wait).toString(), timeout)
                } else {
                    http.send("GET", "${Supa.URL}/functions/v1/relay?ticket=${URLEncoder.encode(ticket, "UTF-8")}&wait=$wait", auth, null, timeout)
                }
                if (sessionProblem(r)) {
                    if (retried) return SIGNED_OUT
                    retried = true   // once: a fresh token, then the same step again
                    continue
                }
                if (r.code == 202) {
                    val t = try { JSONObject(r.body).optString("ticket") } catch (_: Exception) { "" }
                    if (t.isBlank()) return Answer(502, JSON, """{"error":"relay_failed"}""")
                    ticket = t
                    retried = false
                    continue
                }
                return Answer(r.code, r.type.ifBlank { JSON }, r.body)
            }
        } catch (_: IOException) {
            return OFFLINE
        } catch (_: AccountUnavailable) {
            return UNAVAILABLE
        }
    }
}
