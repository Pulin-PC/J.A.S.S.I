package app.jassi.android

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.Locale

/**
 * Updates from the public GitHub releases page (the same design as Nazar Rakho's updater).
 * The app checks when it opens and whenever the J.A.S.S.I server says a new version came out (op `update_check`),
 * then the page shows "J.A.S.S.I x.y is ready · Update" and a notification says so once per version.
 *
 * A downloaded APK is only installed if ALL of these hold:
 *  1. its SHA-256 matches the one in the release's version.json,
 *  2. it is J.A.S.S.I (same package) and strictly newer than what's installed (no downgrades),
 *  3. it is signed with exactly the same certificate as the installed app.
 * Android checks the signature again itself, and the user confirms on Android's own install screen.
 */
object Updater {
    const val REPO = "Pulin-PC/J.A.S.S.I"
    private const val MANIFEST = "https://github.com/$REPO/releases/latest/download/version.json"
    private val APK_URL = Regex("^https://github\\.com/" + Regex.escape(REPO) + "/releases/download/[A-Za-z0-9._-]{1,40}/[A-Za-z0-9._-]{1,80}\\.apk$")
    private val SHA = Regex("^[0-9a-f]{64}$")
    private const val MAX_APK = 120L * 1024 * 1024
    private const val MAX_MANIFEST = 32 * 1024
    private const val ACTION_STATUS = "app.jassi.android.UPDATE_STATUS"
    private const val PREFS = "updates"

    class Info(val versionCode: Long, val versionName: String, val apk: String, val sha256: String, val size: Long, val notes: String) {
        fun json(): JSONObject = JSONObject().put("version", versionName).put("notes", notes)
    }

    @Volatile private var found: Info? = null
    @Volatile private var busy = false

    fun installedVersion(c: Context): Long = try {
        val pi = c.packageManager.getPackageInfo(c.packageName, 0)
        if (Build.VERSION.SDK_INT >= 28) pi.longVersionCode else @Suppress("DEPRECATION") pi.versionCode.toLong()
    } catch (_: Exception) { BuildConfig.VERSION_CODE.toLong() }

    private fun open(url: String): HttpURLConnection {
        val u = URL(url)
        if (u.protocol != "https") throw SecurityException("not https")
        val h = u.openConnection() as HttpURLConnection
        h.connectTimeout = 15000
        h.readTimeout = 30000
        h.instanceFollowRedirects = true // HttpURLConnection never follows https -> http
        h.setRequestProperty("User-Agent", "JASSI-Updater")
        h.setRequestProperty("Accept-Encoding", "identity")
        h.useCaches = false
        if (h.responseCode != 200) { h.disconnect(); throw java.io.IOException("http ${h.responseCode}") }
        if (h.url.protocol != "https") { h.disconnect(); throw SecurityException("redirected off https") }
        return h
    }

    /** Fetches and checks version.json. Never trusts a field it doesn't check. */
    fun check(): Info {
        val h = open(MANIFEST)
        val buf = try {
            h.inputStream.use { input ->
                val out = ByteArrayOutputStream()
                val b = ByteArray(4096)
                while (true) {
                    val n = input.read(b)
                    if (n <= 0) break
                    out.write(b, 0, n)
                    if (out.size() > MAX_MANIFEST) throw SecurityException("manifest too large")
                }
                out.toByteArray()
            }
        } finally { h.disconnect() }
        val o = JSONObject(String(buf, Charsets.UTF_8))
        val i = Info(
            versionCode = o.getLong("versionCode"),
            versionName = o.optString("versionName").replace(Regex("[^0-9A-Za-z._ -]"), "").take(20),
            apk = o.getString("apk"),
            sha256 = o.getString("sha256").lowercase(Locale.ROOT),
            size = o.optLong("size", 0),
            notes = o.optString("notes").replace(Regex("[\\p{Cntrl}&&[^\\n]]"), " ").take(600),
        )
        if (i.versionCode <= 0 || !APK_URL.matches(i.apk) || !SHA.matches(i.sha256) || i.size < 0 || i.size > MAX_APK) throw SecurityException("bad manifest")
        return i
    }

    /**
     * Checks GitHub (on a background thread). If there is a newer version, tells the page and, when [notify],
     * shows a notification once per version. Returns what it found, for the page's own updateCheck().
     */
    fun checkNow(c: Context, notify: Boolean): JSONObject {
        val current = BuildConfig.VERSION_NAME
        val i = try { check() } catch (_: Exception) { return JSONObject().put("ok", false).put("available", false).put("current", current).put("error", "unreachable") }
        if (i.versionCode <= installedVersion(c)) return JSONObject().put("ok", true).put("available", false).put("current", current)
        found = i
        Shell.bridge?.event(i.json().put("type", "update").put("state", "available").put("current", current))
        if (notify) {
            val prefs = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            if (prefs.getLong("told", 0) != i.versionCode) {
                prefs.edit().putLong("told", i.versionCode).apply()
                Notify.show(c, "J.A.S.S.I ${i.versionName} is ready", "Open J.A.S.S.I and tap Update. Your settings stay as they are.")
            }
        }
        return i.json().put("ok", true).put("available", true).put("current", current)
    }

    private fun apkFile(c: Context, i: Info): File = File(File(c.cacheDir, "updates").apply { mkdirs() }, "jassi-${i.versionCode}.apk")

    private fun clean(c: Context) { File(c.cacheDir, "updates").listFiles()?.forEach { it.delete() } }

    /** Downloads the APK, checking its SHA-256 as it streams, then verifies package, version and signer. */
    private fun download(c: Context, i: Info, progress: (Long, Long) -> Unit): File {
        clean(c)
        val out = apkFile(c, i)
        val md = MessageDigest.getInstance("SHA-256")
        val h = open(i.apk)
        val total = if (h.contentLengthLong > 0) h.contentLengthLong else i.size
        if (total > MAX_APK) { h.disconnect(); throw SecurityException("too large") }
        var done = 0L
        try {
            h.inputStream.use { input ->
                FileOutputStream(out).use { os ->
                    val b = ByteArray(64 * 1024)
                    var last = 0L
                    while (true) {
                        val n = input.read(b)
                        if (n <= 0) break
                        done += n
                        if (done > MAX_APK) throw SecurityException("too large")
                        md.update(b, 0, n)
                        os.write(b, 0, n)
                        val now = System.currentTimeMillis()
                        if (now - last > 250) { last = now; progress(done, total) }
                    }
                }
            }
        } finally { h.disconnect() }
        val hex = md.digest().joinToString("") { "%02x".format(it) }
        if (!MessageDigest.isEqual(hex.toByteArray(), i.sha256.toByteArray())) { out.delete(); throw SecurityException("checksum") }
        verify(c, out, i.versionCode)
        return out
    }

    /** Same package, exactly the expected newer version, same signing certificate as the installed app. */
    private fun verify(c: Context, apk: File, expect: Long) {
        val pm = c.packageManager
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else @Suppress("DEPRECATION") PackageManager.GET_SIGNATURES
        var got = pm.getPackageArchiveInfo(apk.absolutePath, flags)
        @Suppress("DEPRECATION")
        if (got != null && got.signingInfo == null && got.signatures == null) got = pm.getPackageArchiveInfo(apk.absolutePath, flags or PackageManager.GET_SIGNATURES)
        val mine = pm.getPackageInfo(c.packageName, flags)
        if (got == null) throw SecurityException("unreadable apk")
        val v = if (Build.VERSION.SDK_INT >= 28) got.longVersionCode else @Suppress("DEPRECATION") got.versionCode.toLong()
        if (got.packageName != c.packageName) throw SecurityException("wrong package")
        if (v != expect || v <= installedVersion(c)) throw SecurityException("not newer")
        val theirs = signers(got)
        val ours = signers(mine)
        if (theirs.isEmpty() || ours.isEmpty() || theirs.size != ours.size) throw SecurityException("signer")
        for (k in theirs.indices) if (!MessageDigest.isEqual(theirs[k], ours[k])) throw SecurityException("signer")
    }

    @Suppress("DEPRECATION")
    private fun signers(pi: PackageInfo): List<ByteArray> {
        var s = if (Build.VERSION.SDK_INT >= 28) pi.signingInfo?.apkContentsSigners else null
        if (s.isNullOrEmpty()) s = pi.signatures
        return (s ?: emptyArray()).map { it.toByteArray() }.sortedBy { it.contentToString() }
    }

    /**
     * The user tapped Update: download, check, hand to Android's installer. Runs on a background thread.
     * First time only, Android asks the user to let J.A.S.S.I install updates; we open that page and say so.
     */
    fun install(c: Context): JSONObject {
        if (busy) return fail("busy")
        busy = true
        try {
            if (!c.packageManager.canRequestPackageInstalls()) {
                val i = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${c.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                try { c.startActivity(i) } catch (_: Exception) { }
                return fail("allow_installs")
            }
            val info = found ?: try { check().takeIf { it.versionCode > installedVersion(c) } } catch (_: Exception) { null } ?: return fail("none")
            val apk = try {
                download(c, info) { done, total -> Shell.bridge?.event(JSONObject().put("type", "update").put("state", "downloading").put("done", done).put("total", total)) }
            } catch (e: SecurityException) {
                Shell.bridge?.event(JSONObject().put("type", "update").put("state", "failed").put("error", "signature"))
                return fail("signature")
            } catch (_: Exception) {
                Shell.bridge?.event(JSONObject().put("type", "update").put("state", "failed").put("error", "failed"))
                return fail("failed")
            }
            verify(c, apk, info.versionCode) // the file sat in cache: check again right before installing
            val installer = c.packageManager.packageInstaller
            val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
            params.setAppPackageName(c.packageName)
            params.setSize(apk.length())
            if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            val id = installer.createSession(params)
            installer.openSession(id).use { s ->
                FileInputStream(apk).use { input -> s.openWrite("jassi.apk", 0, apk.length()).use { os -> input.copyTo(os, 64 * 1024); s.fsync(os) } }
                val cb = Intent(c, StatusReceiver::class.java).setAction(ACTION_STATUS).setPackage(c.packageName)
                val f = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
                s.commit(PendingIntent.getBroadcast(c, id, cb, f).intentSender)
            }
            Shell.bridge?.event(JSONObject().put("type", "update").put("state", "installing"))
            return ok()
        } catch (_: Exception) {
            return fail("failed")
        } finally {
            busy = false
        }
    }

    /** The installer's answer: shows Android's "Update J.A.S.S.I?" screen when it needs the user. */
    class StatusReceiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action != ACTION_STATUS) return
            when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
                PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                    val confirm = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                    else @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_INTENT)
                    confirm?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    try { if (confirm != null) context.startActivity(confirm) } catch (_: Exception) { }
                }
                PackageInstaller.STATUS_SUCCESS -> clean(context)
                else -> Shell.bridge?.event(JSONObject().put("type", "update").put("state", "failed").put("error", "failed"))
            }
        }
    }
}
