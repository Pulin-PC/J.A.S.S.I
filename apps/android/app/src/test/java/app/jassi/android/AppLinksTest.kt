package app.jassi.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppLinksTest {
    @Test fun whatsappLinksOpenTheApp() {
        assertEquals("com.whatsapp", AppLinks.packagesFor("https", "wa.me").first())
        assertEquals("com.whatsapp", AppLinks.packagesFor("https", "web.whatsapp.com").first())
        assertEquals("com.whatsapp", AppLinks.packagesFor("whatsapp", null).first())
        assertTrue(AppLinks.homeOnly("web.whatsapp.com"))   // WhatsApp Web has no in-app page: open the app itself
        assertFalse(AppLinks.homeOnly("wa.me"))
    }

    @Test fun knownApps() {
        assertEquals(listOf("com.instagram.android"), AppLinks.packagesFor("https", "ig.me"))
        assertEquals(listOf("com.instagram.android"), AppLinks.packagesFor("https", "www.instagram.com"))
        assertEquals(listOf("com.google.android.youtube"), AppLinks.packagesFor("https", "m.youtube.com"))
        assertEquals("com.google.android.apps.youtube.music", AppLinks.packagesFor("https", "music.youtube.com").first())
        assertEquals(listOf("com.spotify.music"), AppLinks.packagesFor("https", "open.spotify.com"))
        assertEquals(listOf("com.spotify.music"), AppLinks.packagesFor("spotify", null))
        assertEquals(listOf("com.grofers.customerapp"), AppLinks.packagesFor("https", "blinkit.com"))
        assertEquals(listOf("com.google.android.apps.maps"), AppLinks.packagesFor("https", "www.google.com", "/maps/dir/"))
    }

    @Test fun shoppingAppsOpenInTheApp() {
        assertEquals(listOf("com.ril.ajio"), AppLinks.packagesFor("https", "www.ajio.com"))
        assertEquals(listOf("com.myntra.android"), AppLinks.packagesFor("https", "www.myntra.com"))
        assertEquals(listOf("in.amazon.mShop.android.shopping"), AppLinks.packagesFor("https", "www.amazon.in"))
        assertTrue(AppLinks.packagesFor("https", "ajio.com.evil.com").isEmpty())
    }

    @Test fun browserLinksStayInTheBrowser() {
        assertTrue(AppLinks.packagesFor("https", "www.google.com", "/search").isEmpty())
        assertTrue(AppLinks.packagesFor("https", "evil-wa.me").isEmpty())
        assertTrue(AppLinks.packagesFor("https", "wa.me.evil.com").isEmpty())
        assertTrue(AppLinks.packagesFor("intent", null).isEmpty())
        assertFalse("intent" in AppLinks.APP_SCHEMES)
        assertFalse("file" in AppLinks.APP_SCHEMES)
    }
}
