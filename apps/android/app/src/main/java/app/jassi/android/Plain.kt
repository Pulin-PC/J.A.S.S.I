package app.jassi.android

import java.util.Calendar
import java.util.TimeZone
import kotlin.math.abs

/** Pure logic behind [Assist] and [Reminders], with no Android classes, so it is unit tested. */
object AppMatch {
    private fun plain(s: String) = s.lowercase().replace(Regex("[^\\p{L}\\p{N}]+"), " ").trim()

    /**
     * The installed package for what the user called an app. [apps] is (package, label). Order: the exact id, a known
     * package, the same name, a name that starts with it, a name containing it as a word, then ignoring spaces.
     */
    fun find(apps: List<Pair<String, String>>, name: String, id: String, packages: List<String>): String? {
        fun byId(want: String) = apps.firstOrNull { it.first.equals(want.trim(), ignoreCase = true) }?.first
        if (id.isNotBlank()) byId(id)?.let { return it }
        for (p in packages) byId(p)?.let { return it }
        val want = plain(name).removeSuffix(" app").trim()
        if (want.isEmpty()) return null
        val labelled = apps.map { it.first to plain(it.second) }
        labelled.firstOrNull { it.second == want }?.let { return it.first }
        if (want.length < 3) return null
        labelled.filter { it.second.startsWith("$want ") }.minByOrNull { it.second.length }?.let { return it.first }
        labelled.filter { " ${it.second} ".contains(" $want ") }.minByOrNull { it.second.length }?.let { return it.first }
        val tight = want.replace(" ", "")
        return if (tight.length >= 4) labelled.firstOrNull { it.second.replace(" ", "") == tight }?.first else null
    }
}

object NavLinks {
    private val MODES = mapOf("driving" to "d", "walking" to "w", "bicycling" to "b", "two-wheeler" to "l")

    /** Google Maps' turn-by-turn link (it starts navigating by itself); null for public transport, which has none. */
    fun turnByTurn(encodedTo: String, mode: String): String? = MODES[mode]?.let { "google.navigation:q=$encodedTo&mode=$it" }

    fun web(encodedTo: String, mode: String): String {
        val travel = if (mode in MODES || mode == "transit") mode else "driving"
        return "https://www.google.com/maps/dir/?api=1&destination=$encodedTo&travelmode=$travel" + if (travel == "transit") "" else "&dir_action=navigate"
    }
}

object AlarmTimes {
    /** The next time a clock alarm at [hour]:[minute] (on [days], Calendar numbers; empty = once) will ring. */
    fun next(now: Long, hour: Int, minute: Int, days: List<Int> = emptyList(), zone: TimeZone = TimeZone.getDefault()): Long {
        val c = Calendar.getInstance(zone)
        c.timeInMillis = now
        c.set(Calendar.HOUR_OF_DAY, hour); c.set(Calendar.MINUTE, minute); c.set(Calendar.SECOND, 0); c.set(Calendar.MILLISECOND, 0)
        var i = 0
        while (c.timeInMillis <= now || (days.isNotEmpty() && c.get(Calendar.DAY_OF_WEEK) !in days)) {
            c.add(Calendar.DAY_OF_MONTH, 1)
            if (++i > 8) break
        }
        return c.timeInMillis
    }

    fun same(a: Long, b: Long) = a > 0 && abs(a - b) < 60_000L

    fun at(time: Long, hour: Int, minute: Int, zone: TimeZone = TimeZone.getDefault()): Boolean {
        val c = Calendar.getInstance(zone)
        c.timeInMillis = time
        return c.get(Calendar.HOUR_OF_DAY) == hour && c.get(Calendar.MINUTE) == minute
    }

    /** The next time of a repeating reminder after [now]: "daily", "weekdays", "weekly" or "monthly"; 0 when it doesn't repeat. */
    fun repeat(at: Long, kind: String, now: Long, zone: TimeZone = TimeZone.getDefault()): Long {
        if (kind !in setOf("daily", "weekdays", "weekly", "monthly")) return 0
        val c = Calendar.getInstance(zone)
        c.timeInMillis = at
        do {
            when (kind) {
                "weekly" -> c.add(Calendar.DAY_OF_MONTH, 7)
                "monthly" -> c.add(Calendar.MONTH, 1)
                else -> c.add(Calendar.DAY_OF_MONTH, 1)
            }
        } while (c.timeInMillis <= now || (kind == "weekdays" && c.get(Calendar.DAY_OF_WEEK).let { it == Calendar.SATURDAY || it == Calendar.SUNDAY }))
        return c.timeInMillis
    }
}

/** Notification titles → chat names, the same way the server compares them. */
object ChatNames {
    private val MARKS = Regex("[\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2069\\ufeff]")
    private val COUNT = Regex("\\s*\\(\\d+\\s+(?:new\\s+)?messages?\\)\\s*", RegexOption.IGNORE_CASE)
    fun key(s: String): String = s.replace(MARKS, "").replace(COUNT, " ").trim().removePrefix("~").replace(Regex("\\s+"), " ").trim().lowercase()
    fun watched(from: String, watch: Collection<String>): Boolean {
        val f = key(from)
        return watch.any { val w = key(it); w.isNotEmpty() && (f == w || f.startsWith("$w:")) }
    }
}
