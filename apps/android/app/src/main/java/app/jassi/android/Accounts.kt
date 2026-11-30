package app.jassi.android

import android.content.Context
import android.net.Uri
import org.json.JSONObject

/**
 * The J.A.S.S.I account on this phone (Relay.kt has the logic): the session lives only in the Keystore-sealed
 * Vault, and every change is told to the page as the "account" event.
 */
object Accounts {
    private const val VERIFIER_MS = 10 * 60_000L
    @Volatile private var account: Account? = null

    @Synchronized
    fun get(context: Context): Account {
        account?.let { return it }
        val app = context.applicationContext
        val store = object : SessionStore {
            override fun load() = Session.parse(Vault.loadSecret(app, "session"))
            override fun save(session: Session) = Vault.saveSecret(app, "session", session.toJson())
            override fun clear() = Vault.clearSecret(app, "session")
        }
        return Account(UrlHttp(), store, onChange = { state ->
            Shell.bridge?.event(JSONObject(state.toString()).put("type", "account"))
            if (state.optBoolean("signedIn")) DeviceChannel.refresh(app)   // a paired phone checks in at once, not after its back-off
        }).also { account = it }
    }

    /** accountStart(): a fresh PKCE secret (sealed in the Vault), then Google's sign-in page in a Custom Tab. */
    fun start(context: Context): JSONObject {
        val verifier = Supa.verifier()
        Vault.saveSecret(context, "verifier", JSONObject().put("v", verifier).put("at", System.currentTimeMillis()).toString())
        return if (External.open(context, Supa.authorizeUrl(Supa.challenge(verifier)))) ok() else fail("failed")
    }

    /** jassi://auth/account?code=… (or ?error=…) came back from the browser. Runs off the main thread. */
    fun finish(context: Context, link: Uri) {
        val a = get(context)
        val saved = try { JSONObject(Vault.loadSecret(context, "verifier") ?: "") } catch (_: Exception) { null }
        Vault.clearSecret(context, "verifier")   // one use only
        val error = link.getQueryParameter("error")
        val code = link.getQueryParameter("code").orEmpty()
        val verifier = saved?.optString("v").orEmpty()
        when {
            error != null -> a.failed(link.getQueryParameter("error_description")?.take(200) ?: error.take(100))
            code.isBlank() -> a.failed("no_code")
            verifier.isBlank() -> a.failed("no_verifier")
            System.currentTimeMillis() - saved!!.optLong("at") > VERIFIER_MS -> a.failed("expired")
            else -> a.exchange(code, verifier)
        }
    }

    /** jassi://auth/account… (the J.A.S.S.I account), as opposed to the older jassi://auth?code= links. */
    fun isAccountLink(link: Uri?): Boolean = link?.scheme == "jassi" && link.host == "auth" && link.path == "/account"
}
