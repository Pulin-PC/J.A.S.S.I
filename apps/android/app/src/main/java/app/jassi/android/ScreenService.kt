package app.jassi.android

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.app.SearchManager
import android.content.ActivityNotFoundException
import android.graphics.Path
import android.media.AudioManager
import android.net.Uri
import android.provider.MediaStore
import android.view.KeyEvent
import android.view.accessibility.AccessibilityWindowInfo
import java.util.concurrent.CountDownLatch
import android.content.Intent
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import android.view.View
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CancellationException
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * Reads the screen as text and taps / types / scrolls in other apps (contract §4), only when the
 * server asks through the device channel. Every safety rule of §4 is enforced here, on the phone:
 *  1. locked apps are never read or acted on        2. passwords never leave the phone
 *  3. settings, permission and install screens are off limits
 *  4. a "J.A.S.S.I is working · Stop" banner is always up, and a touch stops it at once
 *  5. one action at a time, 15 seconds each         7. nothing read from the screen is stored or logged
 */
class ScreenService : AccessibilityService() {
    companion object {
        @Volatile
        var instance: ScreenService? = null
            private set

        private const val OP_LIMIT_SECONDS = 15L
        private val KNOWN_OPS = setOf("screen_read", "screen_act", "open_app", "list_apps", "open_url", "play_search", "media", "volume",
            "device", "call", "sms", "contacts", "notifications", "notification_reply", "screenshot")

        /** The banner stays up this long after a step so it bridges the steps of one job; a touch in that time still counts. */
        private const val LINGER_MS = 8_000L
    }

    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var banner: Banner
    private var lastNodes: List<AccessibilityNodeInfo> = emptyList()   // worker thread only; in memory until the next read, never written anywhere
    private var lastSigs: List<String> = emptyList()                   // who each of those was, so a tap never lands on a recycled row
    private var lastApp: String? = null                                // the app the last read looked at; actions only ever go there

    @Volatile private var lastChange = 0L
    @Volatile private var running: Future<JSONObject>? = null
    @Volatile private var tookOverAt = -LINGER_MS   // when the user last stopped us or touched the screen
    @Volatile private var webKnows = true
    @Volatile private var acted = false   // this op's tap or typing already happened (it is only settling)
    @Volatile private var injectingUntil = 0L   // our own gesture is on the screen until then: the banner must not take it for the user's finger

    private val hideBanner = Runnable { banner.hide() }

    /** Debug builds only, and only op names and result codes: never anything read from the screen. */
    private fun trace(what: String) {
        if (BuildConfig.DEBUG) Log.d("jassi", what)
    }

    override fun onServiceConnected() {
        banner = Banner(this, onStop = { stoppedByUser(pressedStop = true) }, onScreenTouched = {
            if (SystemClock.uptimeMillis() > injectingUntil) stoppedByUser(pressedStop = false)
        })
        instance = this
        DeviceChannel.refresh(this)
        // The phone locks or the screen goes off: stop at once, take the banner down, forget what was read.
        registerReceiver(lockWatch, android.content.IntentFilter(Intent.ACTION_SCREEN_OFF))
    }

    private val lockWatch = object : android.content.BroadcastReceiver() {
        override fun onReceive(c: android.content.Context?, i: Intent?) {
            running?.cancel(true)
            main.removeCallbacks(hideBanner)
            main.post(hideBanner)
            worker.execute {
                lastNodes = emptyList()
                lastApp = null
            }
        }
    }

    override fun onUnbind(intent: Intent?): Boolean {
        shutDown()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        shutDown()
        super.onDestroy()
    }

    private fun shutDown() {
        if (instance === this) instance = null
        try { unregisterReceiver(lockWatch) } catch (_: IllegalArgumentException) {}
        DeviceChannel.stop()
        running?.cancel(true)
        worker.execute {
            lastNodes = emptyList()
            lastApp = null
        }
        main.post { if (::banner.isInitialized) banner.hide() }
    }

    /** Only used as a "the screen just changed" tick. What the event says is never read. */
    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        lastChange = SystemClock.uptimeMillis()
    }

    override fun onInterrupt() {}

    // ── one op at a time, with the banner up ────────────────────────────────────────────────

    /** Runs one op from the device channel and returns `{ ok, data? , error? }`. Blocks the channel thread. */
    fun run(op: String, args: JSONObject): JSONObject {
        // A step this app doesn't know never shows the banner or touches anything.
        if (op !in KNOWN_OPS) return failure("unknown_op")
        // Locked phone or screen off: nothing on the screen is looked at or touched, and no banner shows over the
        // lock screen. Only the list of installed apps (no screen involved) still answers.
        if (op != "list_apps" && locked()) {
            trace("$op refused: phone locked")
            return failure("locked")
        }
        // "pause", "volume down", "open YouTube" are new commands from the user, not the next step of a job they just stopped.
        val direct = op in setOf("media", "volume", "open_app", "open_url", "play_search", "list_apps", "device", "call", "sms", "contacts", "notifications", "notification_reply")
        if (!direct && SystemClock.uptimeMillis() - tookOverAt < LINGER_MS) {
            trace("$op refused: the user took over")
            tellWebStopped()
            return failure("stopped")
        }
        trace("$op start")
        // Looking a name up and placing a call touch no screen: they run without the banner.
        if (op == "contacts" || op == "call") return execute(op, args).also { trace("$op end: ${if (it.optBoolean("ok")) "ok" else it.optString("error")}") }
        main.removeCallbacks(hideBanner)
        val shown = FutureTask { banner.show() }.also { main.post(it) }
        if (!try { shown.get(2, TimeUnit.SECONDS) } catch (_: Exception) { false }) return failure("no_banner")

        acted = false
        val job = worker.submit<JSONObject> {
            Thread.interrupted()   // a Stop that landed just as the last op finished must not stop this one
            execute(op, args)
        }
        running = job
        val result = try {
            job.get(OP_LIMIT_SECONDS, TimeUnit.SECONDS)
        } catch (_: TimeoutException) {
            job.cancel(true)
            failure("timeout")
        } catch (_: CancellationException) {
            stoppedOrDone()
        } catch (e: ExecutionException) {
            if (e.cause is InterruptedException) stoppedOrDone() else failure("failed")
        } catch (_: InterruptedException) {
            job.cancel(true)
            stoppedOrDone()
        }
        running = null
        trace("$op end: ${if (result.optBoolean("ok")) "ok" else result.optString("error")}")
        if (SystemClock.uptimeMillis() - tookOverAt >= LINGER_MS) main.postDelayed(hideBanner, LINGER_MS)
        return result
    }

    /** The user pressed Stop on the banner, or touched the screen while the banner was up. */
    private fun stoppedByUser(pressedStop: Boolean) {
        val job = running
        trace(if (pressedStop) "Stop pressed" else "screen touched")
        tookOverAt = SystemClock.uptimeMillis()
        webKnows = false
        job?.cancel(true)
        main.removeCallbacks(hideBanner)
        hideBanner.run()
        if (pressedStop || job != null) tellWebStopped()
    }

    /** stop() from the web app: same effect, but the web app already knows. */
    fun stopFromWeb() {
        tookOverAt = SystemClock.uptimeMillis()
        webKnows = true
        running?.cancel(true)
        main.removeCallbacks(hideBanner)
        main.post(hideBanner)
    }

    private fun tellWebStopped() {
        if (webKnows) return
        webKnows = true
        Shell.bridge?.event(JSONObject().put("type", "stopped").put("by", "user"))
    }

    // ── the ops ─────────────────────────────────────────────────────────────────────────────

    /** Locked (keyguard showing) or the screen is off. */
    private fun locked(): Boolean {
        val keyguard = getSystemService(KEYGUARD_SERVICE) as android.app.KeyguardManager
        val power = getSystemService(POWER_SERVICE) as android.os.PowerManager
        return keyguard.isKeyguardLocked || keyguard.isDeviceLocked || !power.isInteractive
    }

    private fun success(data: JSONObject): JSONObject = JSONObject().put("ok", true).put("data", data)
    private fun failure(error: String): JSONObject = JSONObject().put("ok", false).put("error", error)
    private fun done(): JSONObject = success(JSONObject().put("done", true))
    /** Stopped while waiting for the screen to settle after the tap: the tap still happened, so say so. Later steps stay stopped. */
    private fun stoppedOrDone(): JSONObject = if (acted) done() else failure("stopped")

    private fun execute(op: String, args: JSONObject): JSONObject = when (op) {
        "screen_read" -> read()
        "screen_act" -> act(args)
        "open_app" -> openApp(args.optString("id"))
        "list_apps" -> success(Apps.json(this))
        "open_url" -> openUrl(args.optString("url"), args.optString("id"))
        "play_search" -> playSearch(args.optString("id"), args.optString("q"))
        "media" -> media(args.optString("key"))
        "volume" -> volume(args.optString("dir"), args.optInt("level", -1))
        "device" -> Device.run(this, args.optString("action"), args.optInt("value", -1))
        "call" -> Device.call(this, args.optString("number").trim())
        "sms" -> Device.sms(this, args.optString("number").trim(), args.optString("text"))
        "contacts" -> Contacts.find(this, args.optString("name"))
        "notifications" -> Listener.list(this)
        "notification_reply" -> Listener.reply(this, args.optString("key"), args.optString("text"))
        "screenshot" -> screenshot()
        else -> failure("unknown_op")
    }

    private class Front(val root: AccessibilityNodeInfo, val packageName: String) {
        val id = packageName.lowercase()
    }

    /**
     * The app the user is looking at: the active app window. Overlays (the bubble, the banner, other apps' chat heads)
     * and the keyboard are never it. Falls back to the active window when the system gives no window list.
     */
    private fun front(): Front? {
        val root = try {
            val apps = windows.filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
            (apps.firstOrNull { it.isActive } ?: apps.firstOrNull { it.isFocused } ?: apps.firstOrNull())?.root
        } catch (_: Exception) {
            null
        } ?: rootInActiveWindow ?: return null
        return Front(root, root.packageName?.toString() ?: return null)
    }

    private fun hasWindow(): Boolean = try { windows.any { it.type == AccessibilityWindowInfo.TYPE_APPLICATION && it.isActive } } catch (_: Exception) { false }

    /** "blocked_app", "protected_screen", or null when the app in front may be read and used. */
    private fun refusal(appId: String): String? {
        Policy.refusal(appId, Vault.blockedApps(this), packageName)?.let { return it }
        val keyboard = Settings.Secure.getString(contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD)?.substringBefore('/')?.lowercase()
        return if (appId == keyboard) "protected_screen" else null   // never press keyboard keys
    }

    private fun read(): JSONObject {
        lastNodes = emptyList()
        lastSigs = emptyList()
        lastApp = null
        // A window is up but the system won't let us see into it (a permission prompt, a secure dialog): the user's step.
        val front = front() ?: return failure(if (hasWindow()) "protected_screen" else "no_screen")
        val data = JSONObject().put("app", JSONObject().put("id", front.id).put("name", Apps.name(this, front.packageName)))
        when (refusal(front.id)) {
            null -> {}
            "blocked_app" -> return success(data.put("nodes", JSONArray()).put("blocked", true))
            else -> return success(data.put("nodes", JSONArray()).put("protected", true))
        }
        val kept = ArrayList<AccessibilityNodeInfo>()
        val sigs = ArrayList<String>()
        val nodes = JSONArray()
        val todo = ArrayDeque<AccessibilityNodeInfo>().apply { add(front.root) }
        var visited = 0
        while (todo.isNotEmpty() && kept.size < Nodes.MAX_NODES && visited++ < 4000) {
            val node = todo.removeLast()
            val raw = named(node)
            if (!raw.visible) continue
            if (Nodes.keep(raw)) {
                nodes.put(Nodes.toJson(kept.size, raw))
                kept.add(node)
                sigs.add(Nodes.signature(raw))
            }
            for (i in node.childCount - 1 downTo 0) node.getChild(i)?.let { todo.add(it) }
        }
        lastNodes = kept
        lastSigs = sigs
        lastApp = front.id
        return success(data.put("nodes", nodes))
    }

    private fun raw(node: AccessibilityNodeInfo): RawNode {
        val box = Rect().also { node.getBoundsInScreen(it) }
        return RawNode(
            className = node.className?.toString(),
            text = if (node.isShowingHintText) null else node.text?.toString(),
            description = node.contentDescription?.toString(),
            hint = node.hintText?.toString(),
            viewId = node.viewIdResourceName,
            visible = node.isVisibleToUser,
            editable = node.isEditable,
            clickable = node.isClickable,
            focused = node.isFocused,
            password = node.isPassword,
            scrollable = node.isScrollable,
            checkable = node.isCheckable,
            checked = node.isChecked,
            x = box.left, y = box.top, w = box.width(), h = box.height(),
        )
    }

    /** [raw], plus the words inside a tappable row or card that has no name of its own. */
    private fun named(node: AccessibilityNodeInfo): RawNode {
        val r = raw(node)
        if (!r.clickable || !r.text.isNullOrBlank() || !r.description.isNullOrBlank()) return r
        val words = ArrayList<String>()
        val todo = ArrayDeque<Pair<AccessibilityNodeInfo, Int>>()
        for (i in 0 until node.childCount) node.getChild(i)?.let { todo.add(it to 1) }
        var seen = 0
        while (todo.isNotEmpty() && words.size < 6 && seen++ < 40) {
            val (c, depth) = todo.removeFirst()
            if (!c.isVisibleToUser || c.isPassword) continue
            val w = (if (c.isShowingHintText) null else c.text?.toString())?.takeIf { it.isNotBlank() } ?: c.contentDescription?.toString()?.takeIf { it.isNotBlank() }
            if (w != null && !(c.isEditable && Nodes.isSecure(raw(c)))) words.add(w.trim())
            if (depth < 4) for (i in 0 until c.childCount) c.getChild(i)?.let { todo.add(it to depth + 1) }
        }
        return if (words.isEmpty()) r else r.copy(childText = words.joinToString(" · ").take(Nodes.MAX_TEXT))
    }

    private fun act(args: JSONObject): JSONObject {
        var front = front() ?: return failure(if (hasWindow()) "protected_screen" else "no_screen")
        // The user came back to J.A.S.S.I to tap "Yes, do it": step out of the way and carry on where we were looking.
        if (front.id == packageName.lowercase() && lastApp != null) front = stepAside() ?: return failure("stale")
        refusal(front.id)?.let { return failure(it) }
        if (front.id != lastApp) return failure("stale")   // never act in an app we have not just looked at
        val error = when (args.optString("action")) {
            "tap" -> tap(args, front)
            "tap_at" -> tapAt(args, front)
            "type" -> type(args, front)
            "scroll" -> scroll(args, front)
            "back" -> global(GLOBAL_ACTION_BACK)
            "home" -> global(GLOBAL_ACTION_HOME)
            "key" -> when (args.optString("key").lowercase()) {
                "enter" -> enter(front)
                "tab" -> nextField(front)
                "escape", "back" -> global(GLOBAL_ACTION_BACK)   // Android's Escape is Back
                "home" -> global(GLOBAL_ACTION_HOME)
                else -> "unsupported"
            }
            else -> "unsupported"
        }
        if (error != null) return failure(error)
        acted = true
        settle()
        return done()
    }

    /** Puts J.A.S.S.I's own window behind the app we last looked at. Null when that app can't be brought back. */
    private fun stepAside(): Front? {
        val target = lastApp ?: return null
        main.post { Shell.activity?.moveTaskToBack(true) }
        val start = SystemClock.uptimeMillis()
        var reopened = false
        while (SystemClock.uptimeMillis() - start < 6_000) {
            Thread.sleep(100)   // Stop interrupts this
            val now = front()
            if (now?.id == target) {
                settle()
                return front()?.takeIf { it.id == target }
            }
            if (!reopened && SystemClock.uptimeMillis() - start > 2_000) {   // something else was behind us: open the right app
                reopened = true
                if (!Apps.open(this, target)) return null
            }
        }
        return null
    }

    /** Node `n` from the last read, if it is still on screen and still belongs to the app in front. */
    private fun node(args: JSONObject, front: Front): AccessibilityNodeInfo? {
        val i = args.optInt("n", -1)
        val node = lastNodes.getOrNull(i) ?: return null
        if (!node.refresh() || node.packageName?.toString() != front.packageName) return null
        return node.takeIf { Nodes.signature(named(it)) == lastSigs.getOrNull(i) }   // still the thing that was read, not a recycled view
    }

    private fun tap(args: JSONObject, front: Front): String? {
        val target = node(args, front) ?: return "stale"
        return press(target)
    }

    /**
     * Taps a node the way the app expects. Marked tappable: the click action. Not marked (React Native, Compose and
     * Flutter apps often aren't: Instagram, Spotify, Blinkit): a real tap where a finger would go. Last, the nearest tappable parent.
     */
    private fun press(t: AccessibilityNodeInfo): String? {
        if (t.isClickable && t.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return null
        if (tapAt(t)) return null
        var p = t.parent
        repeat(6) {
            val q = p ?: return "not_clickable"
            if (q.isClickable) return if (q.performAction(AccessibilityNodeInfo.ACTION_CLICK)) null else "failed"
            p = q.parent
        }
        return "not_clickable"
    }

    /** A finger tap at the middle of the part of the node that is on screen. Never on top of the Stop banner. */
    private fun tapAt(node: AccessibilityNodeInfo): Boolean {
        val box = Rect().also { node.getBoundsInScreen(it) }
        val screen = Rect(0, 0, resources.displayMetrics.widthPixels, resources.displayMetrics.heightPixels)
        if (!box.intersect(screen) || box.isEmpty) return false
        val x = box.exactCenterX(); val y = box.exactCenterY()
        bannerBox()?.let { if (it.contains(x.toInt(), y.toInt())) return false }
        return gesture(Path().apply { moveTo(x, y) }, 60)
    }

    private fun bannerBox(): Rect? {
        val task = FutureTask { banner.bounds() }.also { main.post(it) }
        return try { task.get(1, TimeUnit.SECONDS) } catch (_: Exception) { null }
    }

    /** Runs one gesture and waits for it to finish. Our own touches are not mistaken for the user taking over. */
    private fun gesture(path: Path, ms: Long): Boolean {
        val stroke = GestureDescription.StrokeDescription(path, 0, ms)
        val done = CountDownLatch(1)
        var ok = false
        injectingUntil = SystemClock.uptimeMillis() + ms + 600
        val sent = dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), object : GestureResultCallback() {
            override fun onCompleted(g: GestureDescription?) { ok = true; done.countDown() }
            override fun onCancelled(g: GestureDescription?) { done.countDown() }
        }, main)
        if (!sent) return false
        done.await(ms + 2_000, TimeUnit.MILLISECONDS)   // Stop interrupts this
        injectingUntil = SystemClock.uptimeMillis() + 300
        return ok
    }

    private fun type(args: JSONObject, front: Front): String? {
        var field = (if (args.has("n")) node(args, front) ?: return "stale" else focusedInput(front))
            ?: return "no_field"
        if (!field.isEditable) {
            // A search bar that only opens the typing box when tapped (YouTube, Spotify, Blinkit…): tap it, then type in the box that opens.
            val r = named(field)
            if (Nodes.isSecure(r) || !Nodes.looksTypeable(r)) return "not_editable"
            press(field)?.let { return it }
            settle()
            val now = front() ?: return "no_screen"
            if (now.id != lastApp) return "stale"
            field = focusedInput(now) ?: firstEditable(now.root) ?: return "not_editable"
        }
        if (Nodes.isSecure(raw(field))) return "secure_field"
        field.performAction(AccessibilityNodeInfo.ACTION_FOCUS)   // so a following Enter or Tab applies to this box
        val text = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, args.optString("text")) }
        return if (field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, text)) null else "failed"
    }

    private fun focusedInput(front: Front): AccessibilityNodeInfo? =
        front.root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.isEditable && it.packageName?.toString() == front.packageName }

    private fun firstEditable(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        val todo = ArrayDeque<AccessibilityNodeInfo>().apply { add(root) }
        var visited = 0
        while (todo.isNotEmpty() && visited++ < 4000) {
            val node = todo.removeFirst()
            if (node.isEditable && node.isVisibleToUser && !Nodes.isSecure(raw(node))) return node
            for (i in 0 until node.childCount) node.getChild(i)?.let { todo.add(it) }
        }
        return null
    }

    private fun enter(front: Front): String? {
        val field = front.root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return "no_field"
        if (Nodes.isSecure(raw(field))) return "secure_field"
        if (Build.VERSION.SDK_INT < 30) return "unsupported"
        return if (field.performAction(AccessibilityAction.ACTION_IME_ENTER.id)) null else "failed"
    }

    /** Tab: move the typing cursor to the next box. */
    private fun nextField(front: Front): String? {
        val field = front.root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return "no_field"
        val next = field.focusSearch(View.FOCUS_FORWARD)?.takeIf { it.packageName?.toString() == front.packageName } ?: return "no_field"
        return if (next.performAction(AccessibilityNodeInfo.ACTION_FOCUS)) null else "failed"
    }

    private fun scroll(args: JSONObject, front: Front): String? {
        val dir = args.optString("dir", "down")
        val exact = when (dir) {
            "down" -> AccessibilityAction.ACTION_SCROLL_DOWN
            "up" -> AccessibilityAction.ACTION_SCROLL_UP
            "left" -> AccessibilityAction.ACTION_SCROLL_LEFT
            "right" -> AccessibilityAction.ACTION_SCROLL_RIGHT
            else -> return "bad_dir"
        }
        var list: AccessibilityNodeInfo? = if (args.has("n")) node(args, front) ?: return "stale" else firstScrollable(front.root)
        while (list != null && !list.isScrollable) list = list.parent
        val target = list ?: return if (swipe(dir)) null else "not_scrollable"
        val forward = dir == "down" || dir == "right"
        val action = if (exact in target.actionList) exact.id
        else if (forward) AccessibilityNodeInfo.ACTION_SCROLL_FORWARD else AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
        return if (target.performAction(action) || swipe(dir)) null else "cant_scroll"
    }

    /** A finger swipe across the middle of the screen, for lists that don't say they scroll (reels, feeds, carousels). */
    private fun swipe(dir: String): Boolean {
        val w = resources.displayMetrics.widthPixels.toFloat(); val h = resources.displayMetrics.heightPixels.toFloat()
        val path = Path()
        when (dir) {   // "down" shows what is further down: the finger moves up
            "down" -> { path.moveTo(w / 2, h * 0.70f); path.lineTo(w / 2, h * 0.30f) }
            "up" -> { path.moveTo(w / 2, h * 0.30f); path.lineTo(w / 2, h * 0.70f) }
            "right" -> { path.moveTo(w * 0.80f, h / 2); path.lineTo(w * 0.20f, h / 2) }
            "left" -> { path.moveTo(w * 0.20f, h / 2); path.lineTo(w * 0.80f, h / 2) }
            else -> return false
        }
        return gesture(path, 300)
    }

    private fun firstScrollable(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        val todo = ArrayDeque<AccessibilityNodeInfo>().apply { add(root) }
        var visited = 0
        while (todo.isNotEmpty() && visited++ < 4000) {
            val node = todo.removeFirst()
            if (node.isScrollable && node.isVisibleToUser) return node
            for (i in 0 until node.childCount) node.getChild(i)?.let { todo.add(it) }
        }
        return null
    }

    private fun global(action: Int): String? = if (performGlobalAction(action)) null else "failed"

    private fun openApp(id: String): JSONObject {
        val target = id.trim().lowercase()
        if (target.isEmpty()) return failure("bad_args")
        Policy.refusal(target, Vault.blockedApps(this), packageName)?.let { return failure(it) }
        if (!Apps.open(this, target)) return failure("not_found")
        return if (waitFor(target)) done() else failure("not_opened")
    }

    /** Waits until [pkg] is the app in front (5 s at most). */
    private fun waitFor(pkg: String): Boolean {
        val start = SystemClock.uptimeMillis()
        while (SystemClock.uptimeMillis() - start < 5_000) {
            Thread.sleep(100)   // Stop interrupts this
            if (front()?.id == pkg.lowercase()) {
                settle()
                return true
            }
        }
        return false
    }

    /**
     * Opens a link straight inside the app that owns it: wa.me in WhatsApp, ig.me/m/… in an Instagram chat,
     * youtube.com/results in YouTube, blinkit.com in Blinkit. Never a browser, never a locked app, never `intent:` links.
     */
    private fun openUrl(url: String, id: String): JSONObject {
        val uri = try { Uri.parse(url.trim()) } catch (_: Exception) { return failure("bad_args") }
        val scheme = uri.scheme?.lowercase() ?: return failure("bad_args")
        if (scheme != "https" && scheme != "http" && scheme !in AppLinks.APP_SCHEMES) return failure("bad_args")
        val preferred = id.trim().lowercase().takeIf { it.isNotEmpty() }?.let { want -> Apps.list(this).firstOrNull { it.id == want }?.packageName }
        if (preferred != null) Policy.refusal(preferred, Vault.blockedApps(this), packageName)?.let { return failure(it) }
        val opened = Links.openInApp(this, uri, preferred) ?: return failure("not_found")
        val front = waitFor(opened.pkg)
        return success(JSONObject().put("done", true).put("app", opened.pkg.lowercase()).put("how", opened.how).put("front", front))
    }

    /** "Play X on Spotify": the music app's own play-from-search, the way voice assistants do it. The top match starts playing. */
    private fun playSearch(id: String, q: String): JSONObject {
        val pkg = Apps.list(this).firstOrNull { it.id == id.trim().lowercase() }?.packageName ?: return failure("not_found")
        Policy.refusal(pkg, Vault.blockedApps(this), packageName)?.let { return failure(it) }
        if (q.isBlank()) return failure("bad_args")
        val intent = Intent(MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH).setPackage(pkg)
            .putExtra(SearchManager.QUERY, q.take(200)).putExtra(MediaStore.EXTRA_MEDIA_FOCUS, "vnd.android.cursor.item/*")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try { startActivity(intent) } catch (_: ActivityNotFoundException) { return failure("unsupported") } catch (_: SecurityException) { return failure("unsupported") }
        waitFor(pkg)
        Thread.sleep(1_200)
        val audio = getSystemService(AudioManager::class.java)
        return success(JSONObject().put("done", true).put("playing", audio.isMusicActive))
    }

    /** Play, pause, next, previous for whatever is playing (Spotify, YouTube Music, podcasts…), like the buttons on headphones. */
    private fun media(key: String): JSONObject {
        val code = when (key.lowercase()) {
            "play", "resume" -> KeyEvent.KEYCODE_MEDIA_PLAY
            "pause" -> KeyEvent.KEYCODE_MEDIA_PAUSE
            "toggle", "play_pause" -> KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
            "next", "skip" -> KeyEvent.KEYCODE_MEDIA_NEXT
            "previous", "back" -> KeyEvent.KEYCODE_MEDIA_PREVIOUS
            "stop" -> KeyEvent.KEYCODE_MEDIA_STOP
            else -> return failure("bad_args")
        }
        val audio = getSystemService(AudioManager::class.java)
        audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, code))
        audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
        Thread.sleep(500)
        // A player that ignores the media keys (YouTube often does) still pauses when another app takes the sound.
        if ((code == KeyEvent.KEYCODE_MEDIA_PAUSE || code == KeyEvent.KEYCODE_MEDIA_STOP) && audio.isMusicActive) { takeSound(audio); Thread.sleep(300) }
        return success(JSONObject().put("done", true).put("playing", audio.isMusicActive))
    }

    /** Takes the sound for a moment and gives it back: players stop as if a call came in, and stay paused. */
    private fun takeSound(audio: AudioManager) {
        if (Build.VERSION.SDK_INT < 26) return
        val attrs = android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_MEDIA)
            .setContentType(android.media.AudioAttributes.CONTENT_TYPE_MUSIC).build()
        val request = android.media.AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN).setAudioAttributes(attrs)
            .setOnAudioFocusChangeListener { }.build()
        if (audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
            Thread.sleep(400)
            audio.abandonAudioFocusRequest(request)
        }
    }

    // ── eyes: a picture of the app in front, for apps that can't be read as text ──────────────

    private class Shot(val app: String, val w: Int, val h: Int, val screenW: Int, val screenH: Int, val at: Long)
    private var lastShot: Shot? = null   // worker thread only; only its size is kept, never the picture

    /**
     * A JPEG of the screen, at most 1280 px long, while an allowed app is in front. Never a locked app, a protected
     * screen, or any screen with a password box on it. Windows marked secure (banking, DRM) come out black anyway.
     */
    private fun screenshot(): JSONObject {
        lastShot = null
        if (Build.VERSION.SDK_INT < 30) return failure("unsupported")
        val front = front() ?: return failure(if (hasWindow()) "protected_screen" else "no_screen")
        refusal(front.id)?.let { return failure(it) }
        if (hasPasswordBox(front.root)) return failure("secure_field")
        val got = CountDownLatch(1)
        var bitmap: android.graphics.Bitmap? = null
        takeScreenshot(android.view.Display.DEFAULT_DISPLAY, mainExecutor, object : TakeScreenshotCallback {
            override fun onSuccess(result: ScreenshotResult) {
                val hw = android.graphics.Bitmap.wrapHardwareBuffer(result.hardwareBuffer, result.colorSpace)
                bitmap = hw?.copy(android.graphics.Bitmap.Config.ARGB_8888, false)
                result.hardwareBuffer.close()
                got.countDown()
            }
            override fun onFailure(errorCode: Int) { got.countDown() }
        })
        got.await(5, TimeUnit.SECONDS)
        val full = bitmap ?: return failure("failed")
        if (front()?.id != front.id) return failure("stale")   // the app changed while the picture was taken
        val scale = minOf(1f, 1280f / maxOf(full.width, full.height))
        val small = if (scale < 1f) android.graphics.Bitmap.createScaledBitmap(full, Math.round(full.width * scale), Math.round(full.height * scale), true) else full
        val out = java.io.ByteArrayOutputStream()
        small.compress(android.graphics.Bitmap.CompressFormat.JPEG, 70, out)
        lastShot = Shot(front.id, small.width, small.height, full.width, full.height, SystemClock.uptimeMillis())
        lastApp = front.id
        return success(JSONObject().put("image", android.util.Base64.encodeToString(out.toByteArray(), android.util.Base64.NO_WRAP))
            .put("mime", "image/jpeg").put("w", small.width).put("h", small.height)
            .put("app", JSONObject().put("id", front.id).put("name", Apps.name(this, front.packageName))))
    }

    private fun hasPasswordBox(root: AccessibilityNodeInfo): Boolean {
        val todo = ArrayDeque<AccessibilityNodeInfo>().apply { add(root) }
        var visited = 0
        while (todo.isNotEmpty() && visited++ < 4000) {
            val node = todo.removeFirst()
            if (node.isVisibleToUser && (node.isPassword || (node.isEditable && Nodes.isSecure(raw(node))))) return true
            for (i in 0 until node.childCount) node.getChild(i)?.let { todo.add(it) }
        }
        return false
    }

    /** A tap at a point of the last picture, in the same app, within 2 minutes of taking it. Never on the Stop banner. */
    private fun tapAt(args: JSONObject, front: Front): String? {
        val shot = lastShot ?: return "stale"
        if (shot.app != front.id || SystemClock.uptimeMillis() - shot.at > 120_000) return "stale"
        val x = args.optDouble("x", -1.0); val y = args.optDouble("y", -1.0)
        if (x < 0 || y < 0 || x >= shot.w || y >= shot.h) return "bad_args"
        val sx = (x * shot.screenW / shot.w).toFloat(); val sy = (y * shot.screenH / shot.h).toFloat()
        bannerBox()?.let { if (it.contains(sx.toInt(), sy.toInt())) return "protected_screen" }
        return if (gesture(Path().apply { moveTo(sx, sy) }, 60)) null else "failed"
    }

    /** Media volume: up, down, mute, unmute, or a level from 0 to 100. */
    private fun volume(dir: String, level: Int): JSONObject {
        val audio = getSystemService(AudioManager::class.java)
        val stream = AudioManager.STREAM_MUSIC
        val max = audio.getStreamMaxVolume(stream).coerceAtLeast(1)
        try {
            when (dir.lowercase()) {
                "up" -> repeat(2) { audio.adjustStreamVolume(stream, AudioManager.ADJUST_RAISE, AudioManager.FLAG_SHOW_UI) }
                "down" -> repeat(2) { audio.adjustStreamVolume(stream, AudioManager.ADJUST_LOWER, AudioManager.FLAG_SHOW_UI) }
                "mute" -> audio.adjustStreamVolume(stream, AudioManager.ADJUST_MUTE, AudioManager.FLAG_SHOW_UI)
                "unmute" -> audio.adjustStreamVolume(stream, AudioManager.ADJUST_UNMUTE, AudioManager.FLAG_SHOW_UI)
                "set" -> if (level in 0..100) audio.setStreamVolume(stream, Math.round(level / 100f * max), AudioManager.FLAG_SHOW_UI) else return failure("bad_args")
                else -> return failure("bad_args")
            }
        } catch (_: SecurityException) {
            return failure("unsupported")   // Do Not Disturb can refuse volume changes
        }
        return success(JSONObject().put("done", true).put("level", Math.round(audio.getStreamVolume(stream) * 100f / max)))
    }

    /** Give the screen a moment to finish changing, so the next read sees the result. */
    private fun settle() {
        val start = SystemClock.uptimeMillis()
        while (true) {
            Thread.sleep(60)   // Stop interrupts this
            val now = SystemClock.uptimeMillis()
            if (now - start > 1_500 || now - maxOf(lastChange, start) >= 300) return
        }
    }
}
