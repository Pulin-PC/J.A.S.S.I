package app.jassi.android

/**
 * Which installed app owns a web link, so wa.me, instagram.com, youtube.com, open.spotify.com, blinkit.com…
 * open in the real app instead of a browser tab (and WhatsApp never falls back to WhatsApp Web when the app is there).
 * Pure logic, no Android classes, so it is unit tested. The opening itself is in [Links].
 */
object AppLinks {
    private val HOSTS: List<Pair<Regex, List<String>>> = listOf(
        Regex("""^(wa\.me|api\.whatsapp\.com|web\.whatsapp\.com|chat\.whatsapp\.com|(www\.)?whatsapp\.com)$""") to listOf("com.whatsapp", "com.whatsapp.w4b"),
        Regex("""^((www|m)\.)?instagram\.com$|^ig\.me$""") to listOf("com.instagram.android"),
        Regex("""^music\.youtube\.com$""") to listOf("com.google.android.apps.youtube.music", "com.google.android.youtube"),
        Regex("""^((www|m)\.)?youtube\.com$|^youtu\.be$""") to listOf("com.google.android.youtube"),
        Regex("""^open\.spotify\.com$|^spotify\.link$""") to listOf("com.spotify.music"),
        Regex("""^(www\.)?blinkit\.com$""") to listOf("com.grofers.customerapp"),
        Regex("""^(www\.)?zepto(now)?\.com$""") to listOf("com.zeptoconsumerapp"),
        Regex("""^(www\.)?swiggy\.com$""") to listOf("in.swiggy.android"),
        Regex("""^(www\.)?zomato\.com$""") to listOf("com.application.zomato"),
        Regex("""^(www\.)?bigbasket\.com$""") to listOf("com.bigbasket.mobileapp"),
        Regex("""^(www\.)?flipkart\.com$""") to listOf("com.flipkart.android"),
        Regex("""^(www\.)?myntra\.com$""") to listOf("com.myntra.android"),
        Regex("""^(www\.)?ajio\.com$""") to listOf("com.ril.ajio"),
        Regex("""^(www\.)?amazon\.in$""") to listOf("in.amazon.mShop.android.shopping"),
        Regex("""^(www\.)?meesho\.com$""") to listOf("com.meesho.supply"),
        Regex("""^(www\.)?nykaa\.com$""") to listOf("com.fsn.nykaa"),
        Regex("""^(www\.)?nykaafashion\.com$""") to listOf("com.fsn.nds"),
        Regex("""^(www\.)?tatacliq\.com$""") to listOf("com.tul.tatacliq"),
        Regex("""^(www\.)?jiomart\.com$""") to listOf("com.jpl.jiomart"),
        Regex("""^(www\.)?snapdeal\.com$""") to listOf("com.snapdeal.main"),
        Regex("""^t\.me$|^web\.telegram\.org$""") to listOf("org.telegram.messenger"),
        Regex("""^(www\.|mobile\.)?(x|twitter)\.com$""") to listOf("com.twitter.android"),
        Regex("""^((www|m)\.)?facebook\.com$|^m\.me$""") to listOf("com.facebook.katana", "com.facebook.orca"),
        Regex("""^(www\.)?threads\.(net|com)$""") to listOf("com.instagram.barcelona"),
        Regex("""^(www\.)?linkedin\.com$""") to listOf("com.linkedin.android"),
        Regex("""^(www\.)?reddit\.com$""") to listOf("com.reddit.frontpage"),
        Regex("""^(www\.)?snapchat\.com$|^web\.snapchat\.com$""") to listOf("com.snapchat.android"),
        Regex("""^(www\.)?pinterest\.(com|in)$""") to listOf("com.pinterest"),
        Regex("""^(www\.)?netflix\.com$""") to listOf("com.netflix.mediaclient"),
        Regex("""^(www\.)?(jio)?hotstar\.com$""") to listOf("in.startv.hotstar"),
        Regex("""^(www\.)?primevideo\.com$""") to listOf("com.amazon.avod.thirdpartyclient"),
        Regex("""^(maps\.google\.com|maps\.app\.goo\.gl)$""") to listOf("com.google.android.apps.maps"),
        Regex("""^mail\.google\.com$""") to listOf("com.google.android.gm"),
        Regex("""^m\.uber\.com$""") to listOf("com.ubercab"),
        Regex("""^book\.olacabs\.com$""") to listOf("com.olacabs.customer"),
    )

    /** Web pages that have no in-app equivalent: the app's home screen opens instead of the page. */
    private val HOME_ONLY = setOf("web.whatsapp.com", "whatsapp.com", "www.whatsapp.com", "web.telegram.org", "web.snapchat.com")

    /** App schemes a link may use. `intent:` and `file:` never: they can start anything. */
    val APP_SCHEMES = setOf("whatsapp", "spotify", "vnd.youtube", "instagram", "tg", "fb-messenger", "twitter", "snapchat", "geo", "google.navigation")
    private val SCHEME_APPS = mapOf(
        "whatsapp" to listOf("com.whatsapp", "com.whatsapp.w4b"),
        "spotify" to listOf("com.spotify.music"),
        "vnd.youtube" to listOf("com.google.android.youtube"),
        "instagram" to listOf("com.instagram.android"),
        "tg" to listOf("org.telegram.messenger"),
    )

    /** The apps (best first) that open this link, or empty when it belongs to the browser. */
    fun packagesFor(scheme: String?, host: String?): List<String> {
        val s = scheme?.lowercase().orEmpty()
        if (s != "http" && s != "https") return SCHEME_APPS[s].orEmpty()
        val h = host?.lowercase()?.trimEnd('.').orEmpty()
        if (h == "www.google.com" || h == "google.com") return emptyList()   // google.com/maps is handled by the caller's path check
        return HOSTS.firstOrNull { it.first.matches(h) }?.second.orEmpty()
    }

    /** google.com/maps/… belongs to Maps even though google.com does not. */
    fun packagesFor(scheme: String?, host: String?, path: String?): List<String> {
        val h = host?.lowercase().orEmpty()
        if ((h == "www.google.com" || h == "google.com") && path.orEmpty().startsWith("/maps")) return listOf("com.google.android.apps.maps")
        return packagesFor(scheme, host)
    }

    fun homeOnly(host: String?): Boolean = host?.lowercase().orEmpty() in HOME_ONLY
}
