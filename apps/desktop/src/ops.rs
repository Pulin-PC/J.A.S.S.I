//! Runs one device-channel op under the safety rules of docs/native-contract.md §4:
//! locked apps, secure fields and protected screens are refused; the "J.A.S.S.I is working · Stop"
//! banner is up while it runs; Stop, the stop shortcut, or the user clicking, scrolling or typing
//! cancels at once (only moving the pointer doesn't); one op at a time, 15 seconds at most. Nothing read from the screen is stored or logged.

use crate::policy::{self, Policy};
use crate::shell::{self, Shell};
use crate::{banner, config, local, platform};

#[path = "control.rs"]
mod control;

/// Where the last screen picture was taken (never the picture itself), so a tap on it lands in the right place.
#[derive(Clone)]
struct Shot {
    pid: u32,
    view: [i32; 4],
    w: u32,
    h: u32,
    at: Instant,
}
static SHOT: Mutex<Option<Shot>> = Mutex::new(None);
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// Shared by the channel, the banner, the stop shortcut and `jassiNative.stop()`.
#[derive(Default)]
pub struct Control {
    cancel: Mutex<Option<Arc<AtomicBool>>>,
    /// After the user says Stop, ops are refused for a moment so a queued action cannot slip through.
    hold_until: Mutex<Option<Instant>>,
    told: Mutex<Option<Instant>>,
}

impl Control {
    fn holding(&self) -> bool {
        self.hold_until.lock().unwrap().is_some_and(|t| Instant::now() < t)
    }
}

/// Stop now. `tell_web` = the user did it (banner or shortcut), so the web app gets the `stopped` event.
pub fn user_stop(app: &AppHandle, tell_web: bool) {
    let control = &app.state::<Shell>().control;
    *control.hold_until.lock().unwrap() = Some(Instant::now() + Duration::from_secs(2));
    if let Some(cancel) = control.cancel.lock().unwrap().as_ref() {
        cancel.store(true, Ordering::SeqCst);
    }
    banner::hide(app);
    if tell_web {
        tell_stopped(app);
    }
}

/// Shell → web: `{ type: "stopped", by: "user" }`. Once per stop, even if the user both moved the mouse and pressed Stop.
fn tell_stopped(app: &AppHandle) {
    let control = &app.state::<Shell>().control;
    {
        let mut last = control.told.lock().unwrap();
        if last.is_some_and(|t| t.elapsed() < Duration::from_millis(1500)) {
            return;
        }
        *last = Some(Instant::now());
    }
    shell::emit(app, json!({ "type": "stopped", "by": "user" }));
}

/// Runs one op and writes one line about it to the device log (devlog.rs).
pub fn run(app: &AppHandle, op: &str, args: &Value) -> Result<Value, String> {
    let started = Instant::now();
    let out = run_op(app, op, args);
    crate::devlog::line(op, &out, started.elapsed().as_millis());
    out
}

fn run_op(app: &AppHandle, op: &str, args: &Value) -> Result<Value, String> {
    if op == "list_apps" {
        return Ok(json!({ "ok": true, "apps": listed_apps(), "partial": false }));
    }
    // The server heard about a new release: check GitHub now and tell the user (update.rs). Answers at once.
    if op == "update_check" {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            crate::update::check(&app, true).await;
        });
        return Ok(json!({ "checking": true, "current": crate::config::VERSION }));
    }
    // Open a link in its app, play / pause / skip, volume (control.rs): the user's own commands, no screen reading,
    // so no Accessibility, no banner, and moving the mouse doesn't stop them. Still only while paired.
    if control::handles(op) {
        if !*app.state::<Shell>().paired.lock().unwrap() {
            return Err("not_paired".into());
        }
        return control::run(op, args);
    }
    // Local connectors talk to an app's own door (local.rs): no screen, no banner, no Accessibility needed,
    // and moving the mouse doesn't stop them. Still only while paired, and never for locked apps.
    if matches!(op, "local_connect" | "local_call") {
        let shell = app.state::<Shell>();
        if !*shell.paired.lock().unwrap() {
            return Err("not_paired".into());
        }
        if shell.control.holding() {
            return Err("stopped".into());
        }
        let policy = shell.policy.read().unwrap().clone();
        let out = if op == "local_connect" { local::connect(args, &policy) } else { local::call(args, &policy) };
        return out.map_err(String::from);
    }
    // "dev_wait" exists in dev builds only: an op that never finishes, to show the 15 second limit.
    if !(matches!(op, "screen_read" | "screen_act" | "open_app" | "screenshot" | "chat_send" | "chat_clear" | "chat_call") || (config::DEV && op == "dev_wait")) {
        return Err("unknown_op".into());
    }
    let shell = app.state::<Shell>();
    let control = &shell.control;
    // Rule 5: only while paired, with the screen permission granted. Opening an app is what a Dock click does:
    // it needs no permission (locked apps stay locked below), so "open X" works before screen control is set up.
    if !*shell.paired.lock().unwrap() {
        return Err("not_paired".into());
    }
    if op != "open_app" && platform::screen_state() != "granted" {
        return Err("no_permission".into());
    }
    if control.holding() {
        return Err("stopped".into());
    }

    let cancel = Arc::new(AtomicBool::new(false));
    *control.cancel.lock().unwrap() = Some(cancel.clone());
    banner::show(app);

    let policy = shell.policy.read().unwrap().clone();
    let (tx, rx) = mpsc::channel();
    let worker = {
        let (op, args, cancel) = (op.to_string(), args.clone(), cancel.clone());
        std::thread::spawn(move || {
            let _ = tx.send(exec(&op, &args, &policy, &cancel));
        })
    };

    let started = Instant::now();
    let watch = platform::InputWatch::start();
    let out = loop {
        match rx.recv_timeout(Duration::from_millis(15)) {
            Ok(out) => break out.map_err(String::from),
            Err(RecvTimeoutError::Disconnected) => break Err("failed".to_string()),
            Err(RecvTimeoutError::Timeout) => {}
        }
        if cancel.load(Ordering::SeqCst) {
            break Err("stopped".into()); // Stop button, shortcut or jassiNative.stop()
        }
        if watch.user_acted() {
            cancel.store(true, Ordering::SeqCst);
            tell_stopped(app);
            break Err("stopped".into());
        }
        if started.elapsed() >= Duration::from_secs(policy::OP_LIMIT_SECS) {
            cancel.store(true, Ordering::SeqCst);
            break Err("timeout".into());
        }
    };
    // One op at a time: the next one waits until this one has really let go.
    let _ = worker.join();
    *control.cancel.lock().unwrap() = None;
    banner::hide_soon(app);
    out
}

fn exec(op: &str, args: &Value, policy: &Policy, cancel: &AtomicBool) -> Result<Value, &'static str> {
    match op {
        "screen_read" => {
            let front = platform::front_app().ok_or("failed")?;
            if policy.is_blocked(&front.app.id) {
                platform::forget_screen();
                return Ok(json!({ "app": front.app, "nodes": [], "blocked": true }));
            }
            let (raw, view) = platform::read_screen(&front, cancel)?;
            Ok(json!({ "app": front.app, "nodes": policy::filter_nodes(&raw, view) }))
        }
        "screenshot" => {
            let front = platform::front_app().ok_or("failed")?;
            *SHOT.lock().unwrap() = None;
            if front.own {
                return Err("protected_screen");
            }
            if policy.is_blocked(&front.app.id) {
                platform::forget_screen();
                return Err("blocked_app");
            }
            // Read it first: that finds the window, and a picture is never taken while a password box is showing.
            let (raw, view) = platform::read_screen(&front, cancel)?;
            if raw.iter().any(|n| n.secure) {
                return Err("secure_field");
            }
            let (bytes, mime, w, h) = platform::capture(view)?;
            if platform::front_app().map(|f| f.pid) != Some(front.pid) {
                return Err("stale"); // another app came to the front while the picture was taken
            }
            *SHOT.lock().unwrap() = Some(Shot { pid: front.pid, view, w, h, at: Instant::now() });
            Ok(json!({ "image": control::b64(&bytes), "mime": mime, "w": w, "h": h, "app": front.app }))
        }
        "screen_act" => {
            let action = policy::parse_action(args)?;
            let front = platform::front_app().ok_or("failed")?;
            if let policy::Action::TapAt { x, y } = action {
                // A point of the last picture, in the same app, within 2 minutes: mapped back onto that window.
                let shot = SHOT.lock().unwrap().clone().ok_or("stale")?;
                if shot.pid != front.pid || shot.at.elapsed() > Duration::from_secs(120) {
                    return Err("stale");
                }
                if x >= shot.w || y >= shot.h {
                    return Err("bad_args");
                }
                policy::check_act(policy, &front, false, false).map_err(|r| r.code())?;
                let px = shot.view[0] + (x as f64 * shot.view[2] as f64 / shot.w as f64) as i32;
                let py = shot.view[1] + (y as f64 * shot.view[3] as f64 / shot.h as f64) as i32;
                platform::click_at(px, py)?;
                return Ok(json!({ "done": true }));
            }
            let secure = match &action {
                policy::Action::Type { n: Some(n), .. } => platform::node_is_secure(&front, *n),
                a if a.uses_keyboard() => platform::focused_is_secure(),
                _ => false,
            };
            policy::check_act(policy, &front, action.uses_keyboard(), secure).map_err(|r| r.code())?;
            platform::act(&front, &action, cancel)?;
            Ok(json!({ "done": true }))
        }
        "open_app" => {
            let id = args.get("id").and_then(|v| v.as_str()).unwrap_or("").trim().to_lowercase();
            if !policy::app_id_ok(&id) {
                return Err("bad_args");
            }
            if policy.is_blocked(&id) {
                return Err("blocked_app");
            }
            platform::open_app(&id, cancel)?;
            Ok(json!({ "done": true }))
        }
        // A message to a chat by its name, in one step (platform::chat_send). The server sends it only after the user's yes.
        "chat_send" => {
            let s = |k: &str| args.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
            let (app, to, text) = (s("app").to_lowercase(), s("to"), s("text"));
            if app != "whatsapp" || to.trim().is_empty() || to.chars().count() > 80 || text.trim().is_empty() || text.chars().count() > 2000 {
                return Err("bad_args");
            }
            if policy.is_blocked(&app) {
                return Err("blocked_app");
            }
            let send = args.get("send").and_then(|v| v.as_bool()).unwrap_or(true);
            let out = platform::chat_send(&app, &to, &text, send, cancel)?;
            Ok(json!({ "chat": out.chat, "sent": out.sent, "options": out.options }))
        }
        // A call to a chat by its name, in one step (platform::chat_call). The server sends it only after the user's yes.
        "chat_call" => {
            let s = |k: &str| args.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
            let (app, to) = (s("app").to_lowercase(), s("to"));
            if app != "whatsapp" || to.trim().is_empty() || to.chars().count() > 80 {
                return Err("bad_args");
            }
            if policy.is_blocked(&app) {
                return Err("blocked_app");
            }
            let video = args.get("video").and_then(|v| v.as_bool()).unwrap_or(false);
            let out = platform::chat_call(&app, &to, video, cancel)?;
            Ok(json!({ "chat": out.chat, "calling": out.calling, "options": out.options }))
        }
        // A file to a chat by its name (platform::chat_send_file). The server sends it only after the user's yes.
        "chat_send_file" => {
            let s = |k: &str| args.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
            let (app, to, path, caption) = (s("app").to_lowercase(), s("to"), s("path"), s("caption"));
            if app != "whatsapp" || to.trim().is_empty() || to.chars().count() > 80 || path.is_empty() || path.len() > 4096 || caption.chars().count() > 1000 {
                return Err("bad_args");
            }
            if policy.is_blocked(&app) {
                return Err("blocked_app");
            }
            let send = args.get("send").and_then(|v| v.as_bool()).unwrap_or(true);
            let out = platform::chat_send_file(&app, &to, &path, &caption, send, cancel)?;
            Ok(json!({ "chat": out.chat, "sent": out.sent, "options": out.options }))
        }
        "chat_clear" => {
            let s = |k: &str| args.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
            let cleared = platform::chat_clear(&s("app").to_lowercase(), &s("to"), &s("text"))?;
            Ok(json!({ "cleared": cleared }))
        }
        "dev_wait" => {
            while !cancel.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(50));
            }
            Err("stopped")
        }
        _ => Err("unknown_op"),
    }
}

/// The app list, with each app's direct door if it has one ("blender", "mcp", "script").
#[cfg(target_os = "macos")]
pub fn listed_apps() -> Vec<Value> {
    platform::bundles()
        .into_iter()
        .map(|(a, path)| {
            let kind = local::kind_for(&a.id, "", platform::scriptable_at(&path));
            json!({ "id": a.id, "name": a.name, "local": kind })
        })
        .collect()
}

#[cfg(not(target_os = "macos"))]
pub fn listed_apps() -> Vec<Value> {
    platform::list_apps()
        .into_iter()
        .map(|a| {
            let exe = platform::app_door_facts(&a.id).map(|(_, e)| e).unwrap_or_default();
            json!({ "id": a.id, "name": a.name, "local": local::kind_for(&a.id, &exe, false) })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    /// `cargo test dump_listed_apps -- --ignored --nocapture`: the app list exactly as the server gets it.
    #[test]
    #[ignore]
    fn dump_listed_apps() {
        println!("APPS{}", serde_json::to_string(&super::listed_apps()).unwrap());
    }
}
