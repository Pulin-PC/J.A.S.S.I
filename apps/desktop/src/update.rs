//! Updates from the GitHub releases page (the same idea as Nazar Rakho's updater, with Tauri's own updater doing
//! the install). The app checks when it opens, every 6 hours while it runs, and whenever the J.A.S.S.I server says
//! a new version came out (device op `update_check`). When there is one:
//!   - the page gets `{ type: "update", state: "available", version, notes }` and shows "Update" (§2 of the contract),
//!   - and a system notification says so, once per version.
//! An update is only installed if its signature checks out against the public key built into this app
//! (tauri.conf.json → plugins.updater.pubkey). The private key lives only with the person who publishes releases,
//! so a changed file, a fake release or a hijacked download is refused. It never installs by itself: the user taps
//! Update. The address it checks is fixed in tauri.conf.json, not something a page or server can change.

use crate::{platform, shell};
use serde_json::json;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

const EVERY: Duration = Duration::from_secs(6 * 3600);
// Without a limit the updater waits forever on a stuck connection. Generous, because some networks take over a
// minute just to reach GitHub; a check that runs out simply tries again at the next open or in 6 hours.
const CHECK_LIMIT: Duration = Duration::from_secs(120);
const DOWNLOAD_LIMIT: Duration = Duration::from_secs(900);

fn updater(app: &AppHandle, limit: Duration) -> tauri_plugin_updater::Result<tauri_plugin_updater::Updater> {
    app.updater_builder().timeout(limit).build()
}

#[derive(Default)]
pub struct Updates {
    found: Mutex<Option<Update>>,
    told: Mutex<String>, // the version a notification was already shown for
    busy: Mutex<bool>,
}

/// Start the regular checks: a few seconds after opening, then every 6 hours.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio_sleep(Duration::from_secs(8)).await;
        loop {
            check(&app, true).await;
            tokio_sleep(EVERY).await;
        }
    });
}

async fn tokio_sleep(d: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(d)).await;
}

/// Ask GitHub now. `notify`: also show a system notification (once per version).
pub async fn check(app: &AppHandle, notify: bool) -> serde_json::Value {
    let current = app.package_info().version.to_string();
    let found = match updater(app, CHECK_LIMIT) {
        Ok(u) => u.check().await,
        Err(e) => Err(e),
    };
    match found {
        Ok(Some(update)) => {
            let version = update.version.clone();
            let notes: String = update.body.clone().unwrap_or_default().chars().take(600).collect();
            *app.state::<Updates>().found.lock().unwrap() = Some(update);
            shell::emit_when_loaded(app, json!({ "type": "update", "state": "available", "version": version, "current": current, "notes": notes }));
            if notify {
                let st = app.state::<Updates>();
                let mut told = st.told.lock().unwrap();
                if *told != version {
                    *told = version.clone();
                    let _ = platform::notify(app, &format!("J.A.S.S.I {version} is ready"), "Open J.A.S.S.I and tap Update. Your settings stay as they are.");
                }
            }
            json!({ "ok": true, "available": true, "version": version, "current": current, "notes": notes })
        }
        Ok(None) => json!({ "ok": true, "available": false, "current": current }),
        // No release yet, offline, or GitHub hasn't finished publishing: not an error for the user.
        Err(_) => json!({ "ok": false, "available": false, "current": current, "error": "unreachable" }),
    }
}

/// Download, check the signature, install, restart. Progress goes to the page as `state: "downloading"`.
pub async fn install(app: &AppHandle) -> serde_json::Value {
    {
        let st = app.state::<Updates>();
        let mut busy = st.busy.lock().unwrap();
        if *busy {
            return json!({ "ok": false, "error": "busy" });
        }
        *busy = true;
    }
    let out = install_inner(app).await;
    *app.state::<Updates>().busy.lock().unwrap() = false;
    out
}

async fn install_inner(app: &AppHandle) -> serde_json::Value {
    let taken = app.state::<Updates>().found.lock().unwrap().take();
    let mut update = match taken {
        Some(u) => u,
        None => match updater(app, DOWNLOAD_LIMIT) {
            Ok(u) => match u.check().await {
                Ok(Some(u)) => u,
                Ok(None) => return json!({ "ok": false, "error": "none" }),
                Err(_) => return json!({ "ok": false, "error": "unreachable" }),
            },
            Err(_) => return json!({ "ok": false, "error": "unreachable" }),
        },
    };
    update.timeout = Some(DOWNLOAD_LIMIT);   // found by a check (2-minute limit): the download gets longer
    let version = update.version.clone();
    let (a1, a2) = (app.clone(), app.clone());
    let mut done: u64 = 0;
    let mut last = std::time::Instant::now();
    let res = update
        .download_and_install(
            move |chunk, total| {
                done += chunk as u64;
                if last.elapsed() > Duration::from_millis(250) {
                    last = std::time::Instant::now();
                    shell::emit(&a1, json!({ "type": "update", "state": "downloading", "version": version, "done": done, "total": total }));
                }
            },
            move || shell::emit(&a2, json!({ "type": "update", "state": "installing" })),
        )
        .await;
    match res {
        Ok(()) => {
            crate::server::stop(app); // the new version starts its own
            app.restart()
        }
        // A bad signature, a broken download or a full disk: nothing was changed.
        Err(e) => {
            let bad = e.to_string().to_lowercase().contains("signature");
            shell::emit(app, json!({ "type": "update", "state": "failed", "error": if bad { "signature" } else { "failed" } }));
            json!({ "ok": false, "error": if bad { "signature" } else { "failed" } })
        }
    }
}
