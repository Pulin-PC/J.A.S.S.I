package app.jassi.android

import java.net.URI

/** Pure helpers for "is this address the J.A.S.S.I site?" and "may the device channel talk to this server?". */
object Origins {
    /** The web screens ship inside the app and are served from here (WebViewAssetLoader's default domain). */
    const val ASSET_HOST = "appassets.androidplatform.net"
    const val ASSET = "https://$ASSET_HOST"
    const val HOME = "$ASSET/index.html"

    /** scheme://host[:port] in lower case, or null when the address is not a plain web address. */
    fun of(url: String?): String? {
        if (url.isNullOrBlank()) return null
        val u = try { URI(url.trim()) } catch (_: Exception) { return null }
        val scheme = u.scheme?.lowercase() ?: return null
        if (scheme != "http" && scheme != "https") return null
        val host = u.host?.lowercase() ?: return null
        val standard = if (scheme == "https") 443 else 80
        return if (u.port == -1 || u.port == standard) "$scheme://$host" else "$scheme://$host:${u.port}"
    }

    fun same(a: String?, b: String?): Boolean {
        val x = of(a)
        return x != null && x == of(b)
    }

    /** Is this the app's own web screens? (bridge, microphone, navigation inside the app) */
    fun isJassi(url: String?): Boolean = of(url) == ASSET

    /**
     * May the device channel use this pairing? Only one made by the app's own screens, which is relay mode:
     * the phone reaches the computer through the J.A.S.S.I account (Relay.kt), never a server a page names.
     */
    fun serverAllowed(server: String?): Boolean = relayMode(server)

    /** pair({server: location.origin}) from the app's own screens means "reach the computer through the relay". */
    fun relayMode(server: String?): Boolean = of(server) == ASSET
}
