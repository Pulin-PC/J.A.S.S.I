package app.jassi.android

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * Reminders as real scheduled notifications: set with Android's AlarmManager, so they fire with J.A.S.S.I closed,
 * and set again after a restart or an update. Kept on the phone only.
 */
object Reminders {
    private const val CHANNEL = "reminders"
    private const val STORE = "jassi_reminders"
    const val FIRE = "app.jassi.android.REMIND"
    const val SNOOZE = "app.jassi.android.SNOOZE"
    const val DONE = "app.jassi.android.DONE"
    private const val SNOOZE_MS = 10 * 60_000L

    private fun prefs(c: Context) = c.applicationContext.getSharedPreferences(STORE, Context.MODE_PRIVATE)
    private fun load(c: Context, id: String): JSONObject? = prefs(c).getString(id, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
    private fun save(c: Context, item: JSONObject) = prefs(c).edit().putString(item.getString("id"), item.toString()).apply()

    fun canBeExact(c: Context): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.S || c.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()

    private fun intent(c: Context, action: String, id: String): PendingIntent = PendingIntent.getBroadcast(
        c, 0, Intent(c, ReminderReceiver::class.java).setAction(action).setData(Uri.fromParts("jassi-reminder", id, null)),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun schedule(c: Context, id: String, at: Long) {
        val alarms = c.getSystemService(AlarmManager::class.java)
        val fire = intent(c, FIRE, id)
        try {
            if (canBeExact(c)) alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, fire)
            else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, fire)
        } catch (_: SecurityException) {
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, fire)
        }
    }

    private fun remove(c: Context, id: String) {
        c.getSystemService(AlarmManager::class.java).cancel(intent(c, FIRE, id))
        prefs(c).edit().remove(id).apply()
        NotificationManagerCompat.from(c).cancel(id, 1)
    }

    /** reminders({ set: [{ id, title, body, at, repeat }], remove: [ids] }) → { scheduled, exact, notifications } */
    fun apply(c: Context, args: JSONObject): JSONObject {
        val gone = args.optJSONArray("remove") ?: JSONArray()
        for (i in 0 until gone.length()) remove(c, gone.optString(i))
        val set = args.optJSONArray("set") ?: JSONArray()
        val now = System.currentTimeMillis()
        var scheduled = 0
        for (i in 0 until minOf(set.length(), 200)) {
            val o = set.optJSONObject(i) ?: continue
            val id = o.optString("id")
            val at = o.optLong("at")
            if (id.isEmpty() || at <= now) continue   // a past time never overwrites a snoozed one
            val item = JSONObject().put("id", id).put("title", o.optString("title").take(80)).put("body", o.optString("body").take(300)).put("at", at).put("repeat", o.optString("repeat"))
            save(c, item)
            schedule(c, id, at)
            scheduled++
        }
        return ok().put("scheduled", scheduled).put("exact", canBeExact(c)).put("notifications", NotificationManagerCompat.from(c).areNotificationsEnabled())
    }

    /** Signing out or unpairing: nothing of this account stays scheduled. */
    fun clear(c: Context) { for (id in prefs(c).all.keys.toList()) remove(c, id) }

    /** After a restart or an update Android has forgotten every alarm. */
    fun restore(c: Context) {
        val now = System.currentTimeMillis()
        for (id in prefs(c).all.keys.toList()) {
            val item = load(c, id) ?: continue
            val at = item.optLong("at")
            if (at > now) schedule(c, id, at)
            else if (now - at < 12 * 3600_000L) fire(c, id)
            else {
                val next = AlarmTimes.repeat(at, item.optString("repeat"), now)
                if (next > 0) { save(c, item.put("at", next)); schedule(c, id, next) } else remove(c, id)
            }
        }
    }

    fun fire(c: Context, id: String) {
        val item = load(c, id) ?: return
        show(c, item)
        val next = AlarmTimes.repeat(item.optLong("at"), item.optString("repeat"), System.currentTimeMillis())
        if (next > 0) { save(c, item.put("at", next)); schedule(c, id, next) }
        // A one-off stays stored (its time now past) until Snooze or Done, so Snooze still knows what it said.
        else save(c, item.put("at", 0))
    }

    fun snooze(c: Context, id: String) {
        val item = load(c, id) ?: return
        NotificationManagerCompat.from(c).cancel(id, 1)
        val at = System.currentTimeMillis() + SNOOZE_MS
        // A repeating reminder keeps its own timetable; the snooze is a one-off copy.
        val copy = if (item.optString("repeat").isEmpty()) item else JSONObject(item.toString()).put("id", "$id~snooze").put("repeat", "")
        save(c, copy.put("at", at))
        schedule(c, copy.getString("id"), at)
    }

    fun done(c: Context, id: String) {
        NotificationManagerCompat.from(c).cancel(id, 1)
        if (load(c, id)?.optString("repeat").isNullOrEmpty()) remove(c, id)
    }

    private fun show(c: Context, item: JSONObject) {
        val manager = NotificationManagerCompat.from(c)
        if (!manager.areNotificationsEnabled()) return
        c.getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, c.getString(R.string.reminders), NotificationManager.IMPORTANCE_HIGH),
        )
        val id = item.getString("id")
        val open = PendingIntent.getActivity(
            c, 0, Intent(c, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val body = item.optString("body")
        val n = NotificationCompat.Builder(c, CHANNEL)
            .setSmallIcon(R.drawable.ic_notify)
            .setContentTitle(item.optString("title").ifBlank { c.getString(R.string.app_name) })
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setContentIntent(open)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .addAction(0, c.getString(R.string.snooze), intent(c, SNOOZE, id))
            .addAction(0, c.getString(R.string.done), intent(c, DONE, id))
            .build()
        try { manager.notify(id, 1, n) } catch (_: SecurityException) {}
    }
}

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.data?.schemeSpecificPart.orEmpty()
        when (intent.action) {
            Reminders.FIRE -> Reminders.fire(context, id)
            Reminders.SNOOZE -> Reminders.snooze(context, id)
            Reminders.DONE -> Reminders.done(context, id)
        }
    }
}

/** The phone restarted or J.A.S.S.I was updated: schedule every reminder again. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) Reminders.restore(context)
    }
}
