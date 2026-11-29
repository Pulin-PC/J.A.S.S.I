//! A plain log of what J.A.S.S.I did on this computer, one line per step, for the user to read:
//! Mac: ~/Library/Logs/J.A.S.S.I/device.log, Windows: %LOCALAPPDATA%\J.A.S.S.I\device.log.
//! Only the step's name, how it ended and how long it took: never anything read from the screen, never message
//! text or names. Kept under 1 MB (the older half goes).

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

pub fn path() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    let dir = std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Logs/J.A.S.S.I"));
    #[cfg(windows)]
    let dir = std::env::var_os("LOCALAPPDATA").map(|h| PathBuf::from(h).join("J.A.S.S.I"));
    #[cfg(not(any(target_os = "macos", windows)))]
    let dir: Option<PathBuf> = None;
    dir.map(|d| d.join("device.log"))
}

/// `step=chat_send ok 231ms` or `step=chat_send error=not_opened 5012ms`.
pub fn line(op: &str, result: &Result<serde_json::Value, String>, ms: u128) {
    let Some(file) = path() else { return };
    let _ = fs::create_dir_all(file.parent().unwrap());
    if fs::metadata(&file).map(|m| m.len() > 1_000_000).unwrap_or(false) {
        if let Ok(text) = fs::read_to_string(&file) {
            let _ = fs::write(&file, &text[text.len() / 2..]);
        }
    }
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let how = match result {
        Ok(v) => {
            // A few outcome flags only (sent / cleared / how many chats matched), never their contents.
            let mut extra = String::new();
            if let Some(b) = v.get("sent").and_then(|x| x.as_bool()) {
                extra += &format!(" sent={b}");
            }
            if let Some(n) = v.get("options").and_then(|x| x.as_array()).map(|a| a.len()).filter(|n| *n > 0) {
                extra += &format!(" matches={n}");
            }
            if let Some(b) = v.get("cleared").and_then(|x| x.as_bool()) {
                extra += &format!(" cleared={b}");
            }
            format!("ok{extra}")
        }
        Err(e) => format!("error={}", e.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(40).collect::<String>()),
    };
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&file) {
        let _ = writeln!(f, "{} UTC  step={op} {how} {ms}ms", clock(secs));
    }
}

fn clock(secs: u64) -> String {
    // yyyy-mm-dd hh:mm:ss in UTC, without a date library.
    let (days, rem) = (secs / 86400, secs % 86400);
    let (h, m, s) = (rem / 3600, rem % 3600 / 60, rem % 60);
    let z = days as i64 + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if mo <= 2 { 1 } else { 0 };
    format!("{y:04}-{mo:02}-{d:02} {h:02}:{m:02}:{s:02}")
}

#[cfg(test)]
mod tests {
    #[test]
    fn clock_is_utc_calendar_time() {
        assert_eq!(super::clock(0), "1970-01-01 00:00:00");
        assert_eq!(super::clock(1_795_980_000), "2026-11-29 19:20:00");
    }
}
