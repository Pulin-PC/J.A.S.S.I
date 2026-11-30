package app.jassi.android

import android.accessibilityservice.AccessibilityService
import android.app.NotificationManager
import android.content.Context
import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import org.json.JSONObject

/**
 * The phone itself, for "flashlight on", "do not disturb", "brightness 40", "lock my phone", "find my phone",
 * "call Mom", "text Riya". No dangerous permissions: calls open the dialer (the server presses Call after the user's
 * yes), texts open the messages app with the text typed in (the server checks it and presses Send).
 * Settings J.A.S.S.I may not change by itself (Do Not Disturb, brightness) open their own switch instead.
 */
object Device {
    private val main = Handler(Looper.getMainLooper())

    private fun ok(data: JSONObject = JSONObject()) = JSONObject().put("ok", true).put("data", data.put("done", true))
    private fun fail(error: String) = JSONObject().put("ok", false).put("error", error)
    private fun settings(ctx: Context, intent: Intent): JSONObject = try {
        ctx.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); ok(JSONObject().put("how", "settings"))
    } catch (_: Exception) { fail("unsupported") }

    fun run(service: AccessibilityService, action: String, value: Int): JSONObject {
        val ctx: Context = service
        return when (action) {
            "flashlight_on", "flashlight_off" -> torch(ctx, action == "flashlight_on")
            "dnd_on", "dnd_off" -> {
                val nm = ctx.getSystemService(NotificationManager::class.java)
                if (!nm.isNotificationPolicyAccessGranted) return settings(ctx, Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS))
                nm.setInterruptionFilter(if (action == "dnd_on") NotificationManager.INTERRUPTION_FILTER_PRIORITY else NotificationManager.INTERRUPTION_FILTER_ALL)
                ok()
            }
            "brightness_up", "brightness_down", "brightness_set" -> brightness(ctx, action, value)
            "lock" -> if (Build.VERSION.SDK_INT >= 28 && service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_LOCK_SCREEN)) ok() else fail("unsupported")
            "wifi" -> settings(ctx, Intent(if (Build.VERSION.SDK_INT >= 29) Settings.Panel.ACTION_WIFI else Settings.ACTION_WIFI_SETTINGS))
            "bluetooth" -> settings(ctx, Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
            "find_phone" -> ring(ctx)
            else -> fail("unsupported")   // dark mode and the rest are for computers
        }
    }

    private fun torch(ctx: Context, on: Boolean): JSONObject {
        val cm = ctx.getSystemService(CameraManager::class.java)
        val id = cm.cameraIdList.firstOrNull { cm.getCameraCharacteristics(it).get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true } ?: return fail("unsupported")
        return try { cm.setTorchMode(id, on); ok() } catch (_: Exception) { fail("failed") }
    }

    private fun brightness(ctx: Context, action: String, value: Int): JSONObject {
        if (!Settings.System.canWrite(ctx)) return settings(ctx, Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, Uri.parse("package:" + ctx.packageName)))
        val cr = ctx.contentResolver
        val now = Settings.System.getInt(cr, Settings.System.SCREEN_BRIGHTNESS, 128)
        val next = when (action) {
            "brightness_up" -> now + 51
            "brightness_down" -> now - 51
            else -> if (value in 0..100) Math.round(value * 2.55f) else return fail("bad_args")
        }.coerceIn(5, 255)
        Settings.System.putInt(cr, Settings.System.SCREEN_BRIGHTNESS_MODE, Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL)
        Settings.System.putInt(cr, Settings.System.SCREEN_BRIGHTNESS, next)
        return ok(JSONObject().put("level", Math.round(next / 2.55f)))
    }

    /** Rings loudly for 20 seconds on the alarm sound, so a phone on silent can still be found. */
    private fun ring(ctx: Context): JSONObject {
        val audio = ctx.getSystemService(AudioManager::class.java)
        audio.setStreamVolume(AudioManager.STREAM_ALARM, audio.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0)
        val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
        val tone = RingtoneManager.getRingtone(ctx, uri) ?: return fail("unsupported")
        tone.audioAttributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build()
        main.post { tone.play() }
        main.postDelayed({ tone.stop() }, 20_000)
        return ok()
    }

    private val NUMBER = Regex("""^\+?\d{6,15}$""")

    /**
     * Rings the number straight away, like Android Auto (the user already said yes to this call, in J.A.S.S.I).
     * Until the user allows phone calls: opens the dialer with the number in it and asks for that permission, and the
     * server presses Call.
     */
    fun call(ctx: Context, number: String): JSONObject {
        if (!NUMBER.matches(number)) return fail("bad_args")
        if (ctx.checkSelfPermission(Manifest.permission.CALL_PHONE) == PackageManager.PERMISSION_GRANTED) {
            val ring = Intent(Intent.ACTION_CALL, Uri.fromParts("tel", number, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try { ctx.startActivity(ring); return ok(JSONObject().put("how", "calling")) } catch (_: Exception) {}   // no phone app takes it: the dialer
        } else {
            Contacts.askPermission(ctx)
        }
        val intent = Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", number, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val pkg = intent.resolveActivity(ctx.packageManager)?.packageName ?: return fail("unsupported")
        return try { ctx.startActivity(intent); ok(JSONObject().put("how", "dial").put("app", pkg)) } catch (_: Exception) { fail("failed") }
    }

    /** Opens the messages app with the text typed in. The server checks the box holds exactly that text, then presses Send. */
    fun sms(ctx: Context, number: String, text: String): JSONObject {
        if (!NUMBER.matches(number) || text.isBlank() || text.length > 1000) return fail("bad_args")
        val intent = Intent(Intent.ACTION_SENDTO, Uri.fromParts("smsto", number, null)).putExtra("sms_body", text).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val pkg = intent.resolveActivity(ctx.packageManager)?.packageName ?: return fail("unsupported")
        if (Policy.isLocked(pkg, Vault.blockedApps(ctx))) return fail("blocked_app")
        return try { ctx.startActivity(intent); ok(JSONObject().put("how", "compose").put("app", pkg)) } catch (_: Exception) { fail("failed") }
    }
}
