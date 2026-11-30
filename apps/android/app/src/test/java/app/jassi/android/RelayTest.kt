package app.jassi.android

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.net.UnknownHostException

class RelayTest {
    private class Call(val method: String, val url: String, val headers: Map<String, String>, val body: String?)

    /** Answers in order; an IOException entry is thrown (no network). */
    private class FakeHttp(vararg answers: Any) : Http {
        val queue = ArrayDeque(answers.toList())
        val calls = mutableListOf<Call>()
        override fun send(method: String, url: String, headers: Map<String, String>, body: String?, timeoutMs: Int): Http.Res {
            calls += Call(method, url, headers, body)
            val next = queue.removeFirstOrNull() ?: throw AssertionError("unexpected call $method $url")
            if (next is IOException) throw next
            return next as Http.Res
        }
    }

    private class MemStore(var session: Session?) : SessionStore {
        override fun load() = session
        override fun save(session: Session) { this.session = session }
        override fun clear() { session = null }
    }

    private var clock = 1_000_000L
    private val events = mutableListOf<JSONObject>()
    private fun session(expiresIn: Long = 3_600_000) =
        Session("acc-1", "ref-1", clock + expiresIn, JSONObject().put("id", "u1").put("email", "a@b.c"))
    private fun res(code: Int, body: String, type: String = "application/json") = Http.Res(code, type, body)
    private fun tokenBody(access: String, refresh: String) =
        JSONObject().put("access_token", access).put("refresh_token", refresh).put("expires_in", 3600)
            .put("user", JSONObject().put("id", "u1").put("email", "a@b.c")
                .put("user_metadata", JSONObject().put("full_name", "Test").put("avatar_url", "https://x/p.png"))).toString()

    private fun relay(http: FakeHttp, store: MemStore): Relay {
        val account = Account(http, store, { clock }, { events += it })
        return Relay(http, account) { clock }
    }

    @Test fun `a ready answer comes back as is, with the account's token and the publishable key`() {
        val http = FakeHttp(res(200, """{"host":"node"}"""))
        val a = relay(http, MemStore(session())).call("GET", "/api/state", null, null)
        assertEquals(200, a.status)
        assertEquals("""{"host":"node"}""", a.body)
        val c = http.calls.single()
        assertEquals("POST", c.method)
        assertEquals("${Supa.URL}/functions/v1/relay", c.url)
        assertEquals("Bearer acc-1", c.headers["authorization"])
        assertEquals(Supa.KEY, c.headers["apikey"])
        val sent = JSONObject(c.body!!)
        assertEquals("GET", sent.getString("method"))
        assertEquals("/api/state", sent.getString("path"))
    }

    @Test fun `202 keeps waiting on the ticket until the answer is there`() {
        val http = FakeHttp(res(202, """{"ticket":"t-1"}"""), res(202, """{"ticket":"t-1"}"""), res(200, "ok", "text/plain"))
        val a = relay(http, MemStore(session())).call("POST", "/api/ask", JSONObject().put("x-here-device", "d"), "{}")
        assertEquals(200, a.status)
        assertEquals("text/plain", a.type)
        assertEquals(3, http.calls.size)
        assertEquals("GET", http.calls[1].method)
        assertTrue(http.calls[1].url.startsWith("${Supa.URL}/functions/v1/relay?ticket=t-1&wait="))
    }

    @Test fun `the whole call gives up after the limit with 504`() {
        val http = object : Http {
            override fun send(method: String, url: String, headers: Map<String, String>, body: String?, timeoutMs: Int): Http.Res {
                clock += 100_000
                return Http.Res(202, "application/json", """{"ticket":"t-1"}""")
            }
        }
        val a = Relay(http, Account(http, MemStore(session(expiresIn = 3_600_000_000)), { clock })) { clock }.call("GET", "/api/state", null, null)
        assertEquals(504, a.status)
        assertEquals("""{"error":"timeout"}""", a.body)
    }

    @Test fun `not signed in answers 401 signin without calling anyone`() {
        val http = FakeHttp()
        val a = relay(http, MemStore(null)).call("GET", "/api/state", null, null)
        assertEquals(401, a.status)
        assertEquals(Relay.SIGNIN, a.body)
        assertTrue(a.signin)
        assertTrue(http.calls.isEmpty())
    }

    @Test fun `computer offline (503) is passed through`() {
        val http = FakeHttp(res(503, """{"error":"computer_offline","say":"Your computer is off"}"""))
        val a = relay(http, MemStore(session())).call("GET", "/api/state", null, null)
        assertEquals(503, a.status)
        assertTrue(a.body.contains("computer_offline"))
    }

    @Test fun `no network answers 503 offline`() {
        val http = FakeHttp(UnknownHostException("no dns"))
        val a = relay(http, MemStore(session())).call("GET", "/api/state", null, null)
        assertEquals(503, a.status)
        assertEquals("""{"error":"offline","say":"No internet connection."}""", a.body)
    }

    @Test fun `only api paths and GET or POST are relayed`() {
        val http = FakeHttp()
        val r = relay(http, MemStore(session()))
        for (path in listOf("/", "/index.html", "api/state", "https://evil/api/x", "/auth/app")) assertEquals(path, 400, r.call("GET", path, null, null).status)
        assertEquals(400, r.call("DELETE", "/api/state", null, null).status)
        assertTrue(http.calls.isEmpty())
    }

    @Test fun `a token with under a minute left is refreshed first, and the new pair is kept`() {
        val store = MemStore(session(expiresIn = 30_000))
        val http = FakeHttp(res(200, tokenBody("acc-2", "ref-2")), res(200, "{}"))
        relay(http, store).call("GET", "/api/state", null, null)
        assertTrue(http.calls[0].url.endsWith("/auth/v1/token?grant_type=refresh_token"))
        assertEquals("ref-1", JSONObject(http.calls[0].body!!).getString("refresh_token"))
        assertEquals("Bearer acc-2", http.calls[1].headers["authorization"])
        assertEquals("ref-2", store.session!!.refresh)
    }

    @Test fun `a refused refresh signs out, tells the page, and answers 401 signin`() {
        val store = MemStore(session(expiresIn = 10_000))
        val http = FakeHttp(res(400, """{"error":"invalid_grant"}"""))
        val a = relay(http, store).call("GET", "/api/state", null, null)
        assertTrue(a.signin)
        assertNull(store.session)
        assertFalse(events.single().getBoolean("signedIn"))
    }

    @Test fun `a sign-in 401 from the relay refreshes once and retries`() {
        val store = MemStore(session())
        val http = FakeHttp(res(401, """{"error":"sign_in"}"""), res(200, tokenBody("acc-2", "ref-2")), res(200, "{}"))
        val a = relay(http, store).call("GET", "/api/state", null, null)
        assertEquals(200, a.status)
        assertEquals("Bearer acc-2", http.calls[2].headers["authorization"])
    }

    @Test fun `a 401 from the computer itself is passed through, not treated as signed out`() {
        val http = FakeHttp(res(401, """{"ok":false}"""))
        val a = relay(http, MemStore(session())).call("GET", "/api/device/next?wait=25", JSONObject().put("authorization", "Bearer jd_x"), null)
        assertEquals(401, a.status)
        assertFalse(a.signin)
        assertEquals(1, http.calls.size)
    }

    @Test fun `password sign-in stores the session with the user's name and picture`() {
        val store = MemStore(null)
        val http = FakeHttp(res(200, tokenBody("acc-9", "ref-9")))
        val account = Account(http, store, { clock }, { events += it })
        val r = account.password("a@b.c", "pw")
        assertTrue(r.getBoolean("signedIn"))
        assertTrue(http.calls[0].url.endsWith("/auth/v1/token?grant_type=password"))
        assertEquals("Test", store.session!!.user.getString("name"))
        assertEquals("https://x/p.png", store.session!!.user.getString("picture"))
        assertTrue(events.single().getBoolean("signedIn"))
        assertTrue(account.info().getBoolean("signedIn"))
    }

    @Test fun `PKCE challenge is the S256 of the verifier and the authorize link comes back to the app`() {
        // RFC 7636 appendix B
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", Supa.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
        val url = Supa.authorizeUrl("abc")
        assertTrue(url.startsWith("${Supa.URL}/auth/v1/authorize?provider=google&redirect_to=jassi%3A%2F%2Fauth%2Faccount"))
        assertTrue(url.endsWith("&code_challenge=abc&code_challenge_method=s256"))
        assertEquals(43, Supa.verifier().length)
    }

    @Test fun `sign out forgets the session even when the network is gone`() {
        val store = MemStore(session())
        val http = FakeHttp(IOException("offline"))
        val r = Account(http, store, { clock }, { events += it }).signOut()
        assertFalse(r.getBoolean("signedIn"))
        assertNull(store.session)
        assertTrue(http.calls[0].url.endsWith("/auth/v1/logout?scope=local"))
    }
}
