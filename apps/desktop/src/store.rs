//! What the shell remembers between launches.
//! - The pairing (with its token): Windows Credential Manager on Windows. On a Mac, a file only this user can
//!   read. Not the Keychain: without an Apple Developer ID, macOS ties a Keychain item to one exact build, so
//!   every update would ask for the Mac password again.
//! - The list of locked apps: a small file in the app's own data folder. It holds app ids, nothing secret.
//! Nothing read from the screen is ever kept.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

/// No `Debug` on purpose: the token must never reach a log.
#[derive(Clone, Serialize, Deserialize)]
pub struct Pairing {
    pub server: String,
    #[serde(rename = "deviceId")]
    pub device_id: String,
    pub token: String,
}

#[cfg(not(target_os = "macos"))]
mod secret {
    use tauri::AppHandle;

    const SERVICE: &str = "J.A.S.S.I";
    const ACCOUNT: &str = "device";

    fn entry() -> Option<keyring::Entry> {
        keyring::Entry::new(SERVICE, ACCOUNT).ok()
    }

    pub fn save(_: &AppHandle, text: &str) -> bool {
        entry().is_some_and(|e| e.set_password(text).is_ok())
    }

    pub fn load(_: &AppHandle) -> Option<String> {
        entry()?.get_password().ok()
    }

    pub fn forget(_: &AppHandle) {
        if let Some(e) = entry() {
            let _ = e.delete_credential();
        }
    }
}

#[cfg(target_os = "macos")]
mod secret {
    use std::io::Write;
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    use std::path::{Path, PathBuf};
    use tauri::{AppHandle, Manager};

    fn path(app: &AppHandle) -> Option<PathBuf> {
        Some(app.path().app_data_dir().ok()?.join("pairing.json"))
    }

    /// Readable by this user only (0600) from the first byte; swapped in whole, never half-written.
    pub fn write_private(path: &Path, text: &str) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("tmp");
        let _ = std::fs::remove_file(&tmp);
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp)?;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        std::fs::rename(&tmp, path)
    }

    pub fn save(app: &AppHandle, text: &str) -> bool {
        path(app).is_some_and(|p| write_private(&p, text).is_ok())
    }

    pub fn load(app: &AppHandle) -> Option<String> {
        std::fs::read_to_string(path(app)?).ok()
    }

    pub fn forget(app: &AppHandle) {
        if let Some(p) = path(app) {
            let _ = std::fs::remove_file(p);
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn pairing_file_is_private_and_replaceable() {
            let dir = std::env::temp_dir().join(format!("jassi-store-{}", std::process::id()));
            let file = dir.join("pairing.json");
            write_private(&file, "one").unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
            write_private(&file, "two").unwrap();
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "two");
            assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
            std::fs::remove_dir_all(dir).unwrap();
        }
    }
}

pub fn save_pairing(app: &AppHandle, p: &Pairing) -> bool {
    let Ok(text) = serde_json::to_string(p) else { return false };
    secret::save(app, &text)
}

pub fn load_pairing(app: &AppHandle) -> Option<Pairing> {
    serde_json::from_str(&secret::load(app)?).ok()
}

pub fn forget_pairing(app: &AppHandle) {
    secret::forget(app);
}

#[derive(Default, Serialize, Deserialize)]
struct PolicyFile {
    #[serde(rename = "blockedApps", default)]
    blocked_apps: Vec<String>,
}

fn policy_path(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_data_dir().ok()?.join("policy.json"))
}

pub fn save_blocked(app: &AppHandle, ids: &[String]) -> bool {
    let Some(path) = policy_path(app) else { return false };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let Ok(text) = serde_json::to_string(&PolicyFile { blocked_apps: ids.to_vec() }) else { return false };
    std::fs::write(path, text).is_ok()
}

pub fn load_blocked(app: &AppHandle) -> Vec<String> {
    policy_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str::<PolicyFile>(&t).ok())
        .map(|f| f.blocked_apps)
        .unwrap_or_default()
}
