package app.jassi.android

import android.app.AlarmManager
import android.app.KeyguardManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.Uri
import android.os.PowerManager
import android.provider.AlarmClock
import androidx.core.location.LocationManagerCompat
import org.json.JSONObject
import java.util.Calendar

/**
 * What the page asks this phone to do for the person using it right now: open an installed app (no screen control
 * needed), start Google Maps navigation, and work the Clock app. Each answers with what really happened; nothing
 * runs on a locked phone or with the screen off.
 */
object Assist {
    private const val MAPS = "com.google.android.apps.maps"

    fun locked(context: Context): Boolean {
        val keyguard = context.getSystemService(KeyguardManager::class.java)
        val power = context.getSystemService(PowerManager::class.java)
        return keyguard.isKeyguardLocked || !power.isInteractive
    }

    private fun start(context: Context, intent: Intent): Boolean = try {
        context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        true
    } catch (_: ActivityNotFoundException) {
        false
    } catch (_: SecurityException) {
        false
    }

    // ── open an installed app ──────────────────────────────────────────────────────────────

    /** openApp({ name, id?, packages?, url?, search? }) → { how: "app" | "link" | "home", id, name } or not_installed. */
    fun openApp(context: Context, args: JSONObject): JSONObject {
        if (locked(context)) return fail("locked")
        val url = args.optString("url")
        val uri = url.takeIf { it.startsWith("https://") }?.let { Uri.parse(it) }
        val listed = args.optJSONArray("packages")
        val known = List(listed?.length() ?: 0) { listed!!.optString(it) } +
            (uri?.let { AppLinks.packagesFor(it.scheme, it.host, it.path) } ?: emptyList())
        val apps = Apps.list(context)
        val app = AppMatch.find(apps.map { it.packageName to it.name }, args.optString("name"), args.optString("id"), known)
            ?: return fail("not_installed")
        if (Policy.isLocked(app.lowercase(), Vault.blockedApps(context))) return fail("blocked_app")
        val name = apps.first { it.packageName == app }.name
        fun done(how: String) = ok().put("how", how).put("id", app.lowercase()).put("name", name)
        if (args.optBoolean("search") && uri != null && !AppLinks.homeOnly(uri.host)) {
            // The app's own search page, opened inside the app. An app that doesn't take the link still opens.
            if (start(context, Intent(Intent.ACTION_VIEW, uri).setPackage(app).addCategory(Intent.CATEGORY_BROWSABLE))) return done("link")
            return if (Links.launch(context, app)) done("home") else fail("failed")
        }
        return if (Links.launch(context, app)) done(if (args.optBoolean("search")) "home" else "app") else fail("failed")
    }

    // ── navigation ─────────────────────────────────────────────────────────────────────────

    /** navigate({ to, mode }) → Google Maps starts turn-by-turn navigation by itself. */
    fun navigate(context: Context, args: JSONObject): JSONObject {
        if (locked(context)) return fail("locked")
        val to = args.optString("to").trim().take(200)
        if (to.isEmpty()) return fail("bad_args")
        val mode = args.optString("mode", "driving")
        val pm = context.packageManager
        val installed = try { pm.getApplicationInfo(MAPS, 0).enabled } catch (_: PackageManager.NameNotFoundException) { false }
        val web = Uri.parse(NavLinks.web(Uri.encode(to), mode))
        val location = context.getSystemService(LocationManager::class.java)
        fun done(how: String): JSONObject {
            val allowed = pm.checkPermission(android.Manifest.permission.ACCESS_FINE_LOCATION, MAPS) == PackageManager.PERMISSION_GRANTED ||
                pm.checkPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION, MAPS) == PackageManager.PERMISSION_GRANTED
            val o = ok().put("how", how).put("location", if (LocationManagerCompat.isLocationEnabled(location)) "on" else "off")
            return if (how == "web") o else o.put("permission", allowed)
        }
        if (installed) {
            val turnByTurn = NavLinks.turnByTurn(Uri.encode(to), mode)
            if (turnByTurn != null && start(context, Intent(Intent.ACTION_VIEW, Uri.parse(turnByTurn)).setPackage(MAPS))) return done("maps")
            if (start(context, Intent(Intent.ACTION_VIEW, web).setPackage(MAPS))) return done("maps")
        }
        return if (start(context, Intent(Intent.ACTION_VIEW, web))) done("web") else fail("failed")
    }

    // ── the Clock app ──────────────────────────────────────────────────────────────────────

    private fun next(context: Context): Long = context.getSystemService(AlarmManager::class.java).nextAlarmClock?.triggerTime ?: 0L

    /** Waits up to [ms] for the phone's next-alarm time to satisfy [done]. */
    private fun awaitNext(context: Context, ms: Long, done: (Long) -> Boolean): Boolean {
        val until = System.currentTimeMillis() + ms
        while (true) {
            if (done(next(context))) return true
            if (System.currentTimeMillis() > until) return false
            Thread.sleep(250)
        }
    }

    /**
     * clock({ action: set | dismiss | snooze | show | timer, … }). Real alarms in the phone's own Clock app through
     * Android's standard alarm intents. `verified` is true only when Android's next-alarm time shows the change.
     * Runs on a worker thread (it waits for the Clock app).
     */
    fun clock(context: Context, args: JSONObject): JSONObject {
        if (locked(context)) return fail("locked")
        val action = args.optString("action")
        val hour = args.optInt("hour", -1)
        val minute = args.optInt("minute", -1)
        val label = args.optString("label").take(60)
        val hasTime = hour in 0..23 && minute in 0..59
        fun run(intent: Intent): JSONObject? = when {
            intent.resolveActivity(context.packageManager) == null -> fail("unsupported")
            !start(context, intent) -> fail("failed")
            else -> null
        }
        return when (action) {
            "set" -> {
                if (!hasTime) return fail("bad_args")
                val list = args.optJSONArray("days")
                val days = ArrayList(List(list?.length() ?: 0) { list!!.optInt(it) }.filter { it in Calendar.SUNDAY..Calendar.SATURDAY })
                val intent = Intent(AlarmClock.ACTION_SET_ALARM)
                    .putExtra(AlarmClock.EXTRA_HOUR, hour).putExtra(AlarmClock.EXTRA_MINUTES, minute)
                    .putExtra(AlarmClock.EXTRA_SKIP_UI, true).putExtra(AlarmClock.EXTRA_VIBRATE, true)
                if (label.isNotBlank()) intent.putExtra(AlarmClock.EXTRA_MESSAGE, label)
                if (days.isNotEmpty()) intent.putExtra(AlarmClock.EXTRA_DAYS, days)
                val expected = AlarmTimes.next(System.currentTimeMillis(), hour, minute, days)
                run(intent)?.let { return it }
                if (awaitNext(context, 4_000) { AlarmTimes.same(it, expected) }) return ok().put("verified", true).put("next", next(context))
                // An earlier alarm hides the new one from the next-alarm time: show the list so the person sees it.
                start(context, Intent(AlarmClock.ACTION_SHOW_ALARMS))
                val now = next(context)
                ok().put("verified", false).also { if (now > 0 && now < expected) it.put("next", now) }
            }
            "dismiss" -> {
                val intent = Intent(AlarmClock.ACTION_DISMISS_ALARM)
                when {
                    args.optBoolean("ringing") -> intent.putExtra(AlarmClock.EXTRA_ALARM_SEARCH_MODE, AlarmClock.ALARM_SEARCH_MODE_NEXT)
                    hasTime -> intent.putExtra(AlarmClock.EXTRA_ALARM_SEARCH_MODE, AlarmClock.ALARM_SEARCH_MODE_TIME)
                        .putExtra(AlarmClock.EXTRA_HOUR, hour).putExtra(AlarmClock.EXTRA_MINUTES, minute)
                        .putExtra(AlarmClock.EXTRA_IS_PM, hour >= 12)
                    label.isNotBlank() -> intent.putExtra(AlarmClock.EXTRA_ALARM_SEARCH_MODE, AlarmClock.ALARM_SEARCH_MODE_LABEL)
                        .putExtra(AlarmClock.EXTRA_MESSAGE, label)
                    else -> return fail("bad_args")
                }
                val before = next(context)
                val wasNext = hasTime && before > 0 && AlarmTimes.at(before, hour, minute)
                run(intent)?.let { return it }
                val gone = wasNext && awaitNext(context, 4_000) { !AlarmTimes.same(it, before) }
                if (!gone && !args.optBoolean("ringing")) start(context, Intent(AlarmClock.ACTION_SHOW_ALARMS))
                ok().put("verified", gone)
            }
            "snooze" -> run(Intent(AlarmClock.ACTION_SNOOZE_ALARM).putExtra(AlarmClock.EXTRA_ALARM_SNOOZE_DURATION, args.optInt("minutes", 10).coerceIn(1, 60))) ?: ok()
            "show" -> run(Intent(AlarmClock.ACTION_SHOW_ALARMS)) ?: ok().also { o -> next(context).takeIf { it > 0 }?.let { o.put("next", it) } }
            "timer" -> {
                val seconds = args.optInt("seconds", 0)
                if (seconds !in 1..86400) return fail("bad_args")
                val intent = Intent(AlarmClock.ACTION_SET_TIMER).putExtra(AlarmClock.EXTRA_LENGTH, seconds).putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                if (label.isNotBlank()) intent.putExtra(AlarmClock.EXTRA_MESSAGE, label)
                run(intent) ?: ok()
            }
            else -> fail("unsupported")
        }
    }
}
