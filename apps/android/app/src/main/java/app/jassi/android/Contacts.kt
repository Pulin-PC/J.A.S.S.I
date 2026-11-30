package app.jassi.android

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.ContactsContract.CommonDataKinds.Phone
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * "Call Mom": the phone numbers saved under a name, and nothing else from the address book. Only the people whose
 * name holds every word asked for are read (at most [MAX]), sent for that one request, and never stored or logged.
 */
object Contacts {
    const val MAX = 12
    private const val ROWS = 200

    /** The words of a name as a database filter: every word must appear. `%`, `_` and `\` are ordinary letters. */
    fun filter(name: String): Pair<String, Array<String>>? {
        val words = name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }.take(6)
        if (words.isEmpty() || name.length > 80) return null
        val where = words.joinToString(" AND ") { "${Phone.DISPLAY_NAME} LIKE ? ESCAPE '\\'" }
        val args = words.map { "%" + it.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%" }
        return where to args.toTypedArray()
    }

    fun find(ctx: Context, name: String): JSONObject {
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) {
            askPermission(ctx)
            return fail("contacts_permission")
        }
        val (where, args) = filter(name) ?: return fail("bad_args")
        val people = LinkedHashMap<String, JSONArray>()
        val columns = arrayOf(Phone.DISPLAY_NAME, Phone.NUMBER, Phone.TYPE, Phone.IS_SUPER_PRIMARY)
        return try {
            ctx.contentResolver.query(Phone.CONTENT_URI, columns, where, args, "${Phone.DISPLAY_NAME} ASC")?.use { c ->
                var rows = 0
                while (c.moveToNext() && rows++ < ROWS) {
                    val who = c.getString(0)?.trim().orEmpty()
                    val number = c.getString(1)?.trim().orEmpty()
                    if (who.isEmpty() || number.isEmpty()) continue
                    // An exact name is never crowded out by longer names that also match.
                    if (who !in people && people.size >= MAX && !who.equals(name.trim(), ignoreCase = true)) continue
                    val label = if (c.getInt(2) == Phone.TYPE_MOBILE) "mobile" else "other"
                    people.getOrPut(who) { JSONArray() }.put(JSONObject().put("number", number).put("label", label).put("primary", c.getInt(3) != 0))
                }
            }
            val matches = JSONArray()
            people.forEach { (who, numbers) -> matches.put(JSONObject().put("name", who).put("numbers", numbers)) }
            JSONObject().put("ok", true).put("data", JSONObject().put("matches", matches))
        } catch (_: Exception) {
            fail("failed")
        }
    }

    private fun fail(error: String) = JSONObject().put("ok", false).put("error", error)

    /** Brings J.A.S.S.I forward with Android's own "allow contacts and calls?" question. */
    fun askPermission(ctx: Context) {
        try {
            ctx.startActivity(Intent(ctx, MainActivity::class.java).putExtra(MainActivity.ASK_CONTACTS, true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: Exception) {
        }
    }
}
