//! Fast updates of the server and its pages ("web packs"), without reinstalling the app.
//!
//! Most changes touch only `server/`, `public/` and `brain/`, the JavaScript the app runs with its own Node.js. Those
//! ship as a small signed pack on the rolling GitHub release `web` (`release-web.sh`), in about a minute, instead of
//! a full app release. The app checks for a newer pack when it opens and every minute while it runs. A pack is used
//! only if:
//!   - its signature checks out against the updater key built into this app (the same key as full updates, so only
//!     the person who publishes releases can make one),
//!   - it is newer than the code inside this app (`seq`, the time it was built; a full release is newer still),
//!   - it was made for this version of the app or older (`shell_min`): a pack that needs a newer app waits for it.
//! It is unpacked into this computer's data folder (`web/<seq>`), the server restarts on it and the window reloads.
//! A pack whose server won't start is set aside, and the app goes back to the code it shipped with.

use crate::{http, shell};
use base64::Engine;
use serde::Deserialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// Where the newest pack is described. Fixed here, never something a page or the server can change.
const FEED: &str = "https://github.com/Pulin-PC/J.A.S.S.I/releases/download/web/web.json";
const ORIGIN: &str = "https://github.com/Pulin-PC/J.A.S.S.I/releases/download/web/";
const EVERY: Duration = Duration::from_secs(60);
const MAX_PACK: u64 = 40 * 1024 * 1024;
/// The updater's public key (tauri.conf.json → plugins.updater.pubkey; a test keeps the two the same).
pub const PUBKEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDRGMkUzMDA3NzAwODZCMkIKUldRcmF3aHdCekF1VDloUjE2Q0wwUEs1ZlhKVW1PSFBZUVQzSlh1UWVqNURzSkxMK2VkRjlhVHEK";
/// Every pack says this about itself, so no other file signed with the same key (an app update) passes as one.
const KIND: &str = "jassi-web";

/// web.json: what the newest pack is.
#[derive(Deserialize, Debug, Clone)]
pub struct Feed {
    pub seq: u64,
    pub version: String,
    pub shell_min: String,
    pub file: String,
    pub sha256: String,
    pub size: u64,
    pub sig: String,
}

/// manifest.json inside a pack (and `resources/app/web.json` for the code the app shipped with: just `seq`).
#[derive(Deserialize, Debug, Clone, Default)]
pub struct Manifest {
    #[serde(default)]
    pub kind: String,
    pub seq: u64,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub shell_min: String,
}

static APPLYING: AtomicBool = AtomicBool::new(false);
/// Set when the server is being restarted on a new pack: once it answers again, the window reloads.
pub static RELOAD: AtomicBool = AtomicBool::new(false);

fn dir(data: &Path) -> PathBuf {
    data.join("web")
}

/// "0.5.3" → (0, 5, 3). Anything unreadable counts as 0.
pub fn ver(v: &str) -> (u64, u64, u64) {
    let mut p = v.trim().trim_start_matches('v').split(['.', '-', '+']).map(|x| x.parse().unwrap_or(0));
    (p.next().unwrap_or(0), p.next().unwrap_or(0), p.next().unwrap_or(0))
}

fn read_manifest(path: &Path) -> Option<Manifest> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

/// The code the app shipped with: `seq` written at build time (build.rs).
fn bundled_seq(code: &Path) -> u64 {
    read_manifest(&code.join("web.json")).map(|m| m.seq).unwrap_or(0)
}

/// A pack this app may run: right kind, newer than what it shipped with, made for this version or older, not set aside.
pub fn usable(m: &Manifest, bundled: u64, app_version: &str, bad: u64) -> bool {
    m.kind == KIND && m.seq > bundled && m.seq != bad && ver(&m.shell_min) <= ver(app_version)
}

fn bad_seq(data: &Path) -> u64 {
    std::fs::read_to_string(dir(data).join("bad")).ok().and_then(|t| t.trim().parse().ok()).unwrap_or(0)
}

/// The folder the server runs from: the newest usable pack, else the code inside the app.
pub fn code_dir(data: &Path, bundled: &Path, app_version: &str) -> (PathBuf, u64) {
    let (base, bad) = (bundled_seq(bundled), bad_seq(data));
    let mut best: Option<(u64, PathBuf)> = None;
    if let Ok(entries) = std::fs::read_dir(dir(data)) {
        for e in entries.flatten() {
            let p = e.path();
            let Some(m) = read_manifest(&p.join("manifest.json")) else { continue };
            if usable(&m, base, app_version, bad) && p.join("app").join("server").join("index.js").is_file() && best.as_ref().is_none_or(|(s, _)| m.seq > *s) {
                best = Some((m.seq, p.join("app")));
            }
        }
    }
    match best {
        Some((seq, p)) => (p, seq),
        None => (bundled.to_path_buf(), 0),
    }
}

/// The server wouldn't start on this pack: never use it again (a newer pack can still come).
pub fn set_aside(data: &Path, seq: u64) {
    if seq > 0 {
        let _ = std::fs::write(dir(data).join("bad"), seq.to_string());
    }
}

/// Keep the pack in use and the one before it; remove older ones and half-unpacked leftovers.
fn tidy(data: &Path, keep: u64) {
    let Ok(entries) = std::fs::read_dir(dir(data)) else { return };
    let mut seqs: Vec<(u64, PathBuf)> = entries
        .flatten()
        .filter(|e| e.path().is_dir())
        .map(|e| (e.file_name().to_string_lossy().parse::<u64>().unwrap_or(0), e.path()))
        .collect();
    seqs.sort_by(|a, b| b.0.cmp(&a.0));
    let mut older_kept = false;
    for (seq, p) in seqs {
        let remove = if seq == 0 {
            true // a leftover ".tmp-…" folder
        } else if seq < keep && !older_kept {
            older_kept = true; // the one before, to fall back to
            false
        } else {
            seq < keep
        };
        if remove {
            let _ = std::fs::remove_dir_all(p);
        }
    }
}

// ---------------------------------------------------------------- signature

/// A minisign signature (the updater's format: both key and signature base64 of the minisign text) over `bytes`.
pub fn signed(bytes: &[u8], sig_b64: &str, pubkey_b64: &str) -> bool {
    let b64 = base64::engine::general_purpose::STANDARD;
    let text = |s: &str| b64.decode(s.trim()).ok().and_then(|v| String::from_utf8(v).ok());
    let (Some(pk), Some(sig)) = (text(pubkey_b64), text(sig_b64)) else { return false };
    let (Ok(pk), Ok(sig)) = (minisign_verify::PublicKey::decode(&pk), minisign_verify::Signature::decode(&sig)) else { return false };
    pk.verify(bytes, &sig, false).is_ok()
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::Digest;
    sha2::Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

// ---------------------------------------------------------------- unpack

/// Check and unpack a downloaded pack into `web/<seq>`. Nothing is changed unless every check passes.
pub fn install(data: &Path, feed: &Feed, bytes: &[u8], bundled: &Path, app_version: &str, pubkey: &str) -> Result<PathBuf, &'static str> {
    if bytes.len() as u64 != feed.size || sha256_hex(bytes) != feed.sha256.to_lowercase() {
        return Err("damaged");
    }
    if !signed(bytes, &feed.sig, pubkey) {
        return Err("signature");
    }
    let root = dir(data);
    let tmp = root.join(format!(".tmp-{}", feed.seq));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|_| "disk")?;
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(bytes));
    for entry in archive.entries().map_err(|_| "damaged")? {
        let mut entry = entry.map_err(|_| "damaged")?;
        let kind = entry.header().entry_type();
        if !(kind.is_file() || kind.is_dir()) {
            continue; // no links or devices, only plain files and folders
        }
        // unpack_in refuses anything that would land outside the folder (absolute paths, "..").
        if !entry.unpack_in(&tmp).map_err(|_| "damaged")? {
            let _ = std::fs::remove_dir_all(&tmp);
            return Err("damaged");
        }
    }
    let m = read_manifest(&tmp.join("manifest.json")).ok_or("damaged")?;
    if m.seq != feed.seq || !usable(&m, bundled_seq(bundled), app_version, bad_seq(data)) || !tmp.join("app/server/index.js").is_file() {
        let _ = std::fs::remove_dir_all(&tmp);
        return Err("not for this app");
    }
    // The Google client the release put inside the app (resources/app/.env) is not in packs: carry it over.
    if bundled.join(".env").is_file() {
        let _ = std::fs::copy(bundled.join(".env"), tmp.join("app/.env"));
    }
    let done = root.join(feed.seq.to_string());
    let _ = std::fs::remove_dir_all(&done);
    std::fs::rename(&tmp, &done).map_err(|_| "disk")?;
    Ok(done)
}

// ---------------------------------------------------------------- checking

/// A line in server.log, next to what the server prints.
fn note(data: &Path, line: &str) {
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(data.join("server.log")) {
        let _ = writeln!(f, "  [update] {line}");
    }
}

fn fetch(url: &str, limit: u64, secs: u64) -> Option<Vec<u8>> {
    let resp = http::agent(secs).get(url).call().ok()?;
    let mut out = Vec::new();
    resp.into_reader().take(limit + 1).read_to_end(&mut out).ok()?;
    (out.len() as u64 <= limit).then_some(out)
}

/// Look for a newer pack; if there is one, install it and restart the server on it.
fn check(app: &AppHandle) {
    let Some(server) = app.try_state::<crate::server::Server>() else { return };
    let (Some(bundled), Ok(data)) = (crate::server::shipped(app).map(|r| r.join("app")), app.path().app_data_dir()) else { return };
    let version = app.package_info().version.to_string();
    let Some(feed) = fetch(FEED, 64 * 1024, 20).and_then(|b| serde_json::from_slice::<Feed>(&b).ok()) else { return };
    let current = server.code_seq();
    let fake = Manifest { kind: KIND.into(), seq: feed.seq, version: feed.version.clone(), shell_min: feed.shell_min.clone() };
    if feed.seq <= current || !usable(&fake, bundled_seq(&bundled), &version, bad_seq(&data)) || feed.size > MAX_PACK {
        return;
    }
    // Only a plain file name on the same release: the feed can't send the app anywhere else.
    if feed.file.is_empty() || !feed.file.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) {
        return;
    }
    if APPLYING.swap(true, Ordering::SeqCst) {
        return;
    }
    let result = fetch(&format!("{ORIGIN}{}", feed.file), MAX_PACK, 300).ok_or("unreachable").and_then(|bytes| install(&data, &feed, &bytes, &bundled, &version, PUBKEY));
    match result {
        Ok(_) => {
            note(&data, &format!("web pack {} ({}) installed: restarting the server on it", feed.version, feed.seq));
            RELOAD.store(true, Ordering::SeqCst);
            crate::server::restart(app);
            tidy(&data, feed.seq);
        }
        Err(why) => note(&data, &format!("web pack {} refused: {why}", feed.seq)),
    }
    APPLYING.store(false, Ordering::SeqCst);
}

/// Start the checks: shortly after opening, then every minute.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    let _ = std::thread::Builder::new().name("jassi-web".into()).spawn(move || {
        std::thread::sleep(Duration::from_secs(5));
        loop {
            check(&app);
            std::thread::sleep(EVERY);
        }
    });
}

/// After a pack was put in place and the server answers again: reload the window so the new pages show.
pub fn reload_if_new(app: &AppHandle) {
    if RELOAD.swap(false, Ordering::SeqCst) {
        if let Some(main) = app.get_webview_window("main") {
            let shell = app.state::<shell::Shell>();
            if main.url().map(|u| crate::policy::same_origin(&u, &shell.jassi)).unwrap_or(false) {
                let _ = main.eval("location.reload()");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_key_is_the_updater_key() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["plugins"]["updater"]["pubkey"].as_str().unwrap(), PUBKEY);
    }

    #[test]
    fn versions_compare_as_numbers() {
        assert!(ver("0.5.10") > ver("0.5.9"));
        assert_eq!(ver("v0.5.3"), (0, 5, 3));
        assert!(ver("0.5.3") <= ver("0.5.3"));
    }

    #[test]
    fn only_newer_packs_made_for_this_app() {
        let m = |seq, shell_min: &str| Manifest { kind: KIND.into(), seq, version: String::new(), shell_min: shell_min.into() };
        assert!(usable(&m(200, "0.5.3"), 100, "0.5.3", 0));
        assert!(usable(&m(200, "0.5.2"), 100, "0.5.3", 0));
        assert!(!usable(&m(200, "0.5.4"), 100, "0.5.3", 0), "needs a newer app");
        assert!(!usable(&m(100, "0.5.3"), 100, "0.5.3", 0), "not newer than what the app shipped with");
        assert!(!usable(&m(200, "0.5.3"), 100, "0.5.3", 200), "set aside");
        assert!(!usable(&Manifest { kind: "other".into(), ..m(200, "0.5.3") }, 100, "0.5.3", 0), "wrong kind");
    }

    #[test]
    fn a_bad_signature_is_refused() {
        assert!(!signed(b"hello", "bm90IGEgc2lnbmF0dXJl", PUBKEY));
        assert!(!signed(b"hello", "", PUBKEY));
    }

    #[test]
    fn a_damaged_pack_changes_nothing() {
        let data = std::env::temp_dir().join(format!("jassi-web-test-{}", std::process::id()));
        let bundled = data.join("bundled");
        std::fs::create_dir_all(&bundled).unwrap();
        let feed = Feed { seq: 5, version: "t".into(), shell_min: "0.0.1".into(), file: "x".into(), sha256: "00".into(), size: 3, sig: String::new() };
        assert_eq!(install(&data, &feed, b"abc", &bundled, "0.5.3", PUBKEY).unwrap_err(), "damaged");
        assert!(!data.join("web").join("5").exists());
        let (code, seq) = code_dir(&data, &bundled, "0.5.3");
        assert_eq!((code, seq), (bundled.clone(), 0));
        let _ = std::fs::remove_dir_all(&data);
    }

    /// A pack made by `release-web.sh --dry-run`: JASSI_WEB_JSON=… JASSI_WEB_PACK=… cargo test real_pack -- --ignored
    #[test]
    #[ignore]
    fn a_real_pack_installs() {
        let feed: Feed = serde_json::from_str(&std::fs::read_to_string(std::env::var("JASSI_WEB_JSON").unwrap()).unwrap()).unwrap();
        let bytes = std::fs::read(std::env::var("JASSI_WEB_PACK").unwrap()).unwrap();
        let data = std::env::temp_dir().join(format!("jassi-web-real-{}", std::process::id()));
        let bundled = data.join("bundled");
        std::fs::create_dir_all(&bundled).unwrap();
        std::fs::write(bundled.join("web.json"), "{\"seq\":1}").unwrap();
        let shell = feed.shell_min.clone();
        install(&data, &feed, &bytes, &bundled, &shell, PUBKEY).unwrap();
        let (code, seq) = code_dir(&data, &bundled, &shell);
        assert_eq!(seq, feed.seq);
        assert!(code.join("server/index.js").is_file() && code.join("public/app.js").is_file());
        let mut changed = bytes.clone();
        let n = changed.len() / 2;
        changed[n] ^= 1;
        let tampered = Feed { sha256: sha256_hex(&changed), ..feed.clone() };
        assert_eq!(install(&data, &tampered, &changed, &bundled, &shell, PUBKEY).unwrap_err(), "signature");
        let _ = std::fs::remove_dir_all(&data);
    }
}
