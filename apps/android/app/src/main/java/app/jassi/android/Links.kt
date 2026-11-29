package app.jassi.android

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri

/** Opens a link inside the installed app that owns it (see [AppLinks]). Never a money, ID or password app. */
object Links {
    /** What happened: the link opened in [pkg] ("link"), only the app's home screen opened ("home"), or nothing (null). */
    data class Opened(val pkg: String, val how: String)

    fun installed(context: Context, pkg: String): Boolean =
        context.packageManager.getLaunchIntentForPackage(pkg) != null

    fun openInApp(context: Context, uri: Uri, preferred: String? = null): Opened? {
        val candidates = (listOfNotNull(preferred?.takeIf { it.isNotBlank() }) + AppLinks.packagesFor(uri.scheme, uri.host, uri.path)).distinct()
        val blocked = Vault.blockedApps(context)
        for (pkg in candidates) {
            if (Policy.isLocked(pkg, blocked) || !installed(context, pkg)) continue
            if (AppLinks.homeOnly(uri.host)) return if (launch(context, pkg)) Opened(pkg, "home") else continue
            try {
                context.startActivity(Intent(Intent.ACTION_VIEW, uri).setPackage(pkg).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                return Opened(pkg, "link")
            } catch (_: ActivityNotFoundException) {
                if (launch(context, pkg)) return Opened(pkg, "home")   // the app is there but doesn't take this link: open it anyway
            } catch (_: SecurityException) {
            }
        }
        return null
    }

    fun launch(context: Context, pkg: String): Boolean {
        val intent = context.packageManager.getLaunchIntentForPackage(pkg) ?: return false
        return try {
            context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            true
        } catch (_: Exception) {
            false
        }
    }
}
