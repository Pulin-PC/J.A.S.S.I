package app.jassi.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OriginsTest {
    private val site = "https://jassi.pulin-chaudhari.workers.dev"

    @Test fun `an origin is scheme, host and any unusual port`() {
        assertEquals(site, Origins.of("$site/setup?x=1#top"))
        assertEquals(site, Origins.of("HTTPS://JASSI.pulin-chaudhari.workers.dev:443/"))
        assertEquals("http://localhost:8787", Origins.of("http://localhost:8787/api"))
    }

    @Test fun `anything that is not a plain web address has no origin`() {
        for (url in listOf(null, "", "jassi://auth?code=1", "javascript:alert(1)", "intent://x#Intent;end", "file:///sdcard/x", "not a url")) {
            assertNull("$url", Origins.of(url))
        }
    }

    @Test fun `look-alike addresses are not the site`() {
        assertTrue(Origins.same("$site/anything", site))
        assertFalse(Origins.same("https://jassi.pulin-chaudhari.workers.dev.evil.com/", site))
        assertFalse(Origins.same("https://jassi.pulin-chaudhari.workers.dev@evil.com/", site))
        assertFalse(Origins.same("http://jassi.pulin-chaudhari.workers.dev/", site))
        assertFalse(Origins.same(null, site))
    }

    @Test fun `the app's own screens are exactly the asset origin`() {
        assertTrue(Origins.isJassi("https://appassets.androidplatform.net/index.html"))
        assertTrue(Origins.isJassi("https://appassets.androidplatform.net/app.js?x=1"))
        assertTrue(Origins.isJassi("HTTPS://APPASSETS.androidplatform.net:443/"))
        for (url in listOf(site, "http://appassets.androidplatform.net/", "https://appassets.androidplatform.net.evil.com/",
                "https://appassets.androidplatform.net@evil.com/", "https://x.appassets.androidplatform.net/",
                "https://appassets.androidplatform.net:8443/", "http://localhost:8787", "file:///android_asset/public/index.html", null)) {
            assertFalse("$url", Origins.isJassi(url))
        }
    }

    @Test fun `pairing is only accepted from the app's own screens, which means relay mode`() {
        assertTrue(Origins.relayMode("https://appassets.androidplatform.net"))
        assertTrue(Origins.serverAllowed("https://appassets.androidplatform.net"))
        assertTrue(Origins.serverAllowed("https://appassets.androidplatform.net/"))
        for (server in listOf(site, "https://evil.example", "http://appassets.androidplatform.net", "http://localhost:8787",
                "http://127.0.0.1:7777", "https://appassets.androidplatform.net.evil.com", "", null)) {
            assertFalse("$server", Origins.serverAllowed(server))
            assertFalse("$server", Origins.relayMode(server))
        }
    }
}
