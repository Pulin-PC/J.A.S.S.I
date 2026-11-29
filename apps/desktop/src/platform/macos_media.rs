//! macOS: open app links, play / pause / skip, volume (control.rs). Music and Spotify are asked directly
//! (their AppleScript dictionaries say whether they are playing); anything else gets the keyboard's media keys.

use super::{app_path, app_running};
use std::process::Command;

type Res<T> = Result<T, &'static str>;

const WHATSAPP: &[&str] = &["net.whatsapp.WhatsApp", "desktop.WhatsApp"];
const SPOTIFY: &[&str] = &["com.spotify.client"];

fn bundles(app: &str) -> &'static [&'static str] {
    match app {
        "whatsapp" => WHATSAPP,
        "spotify" => SPOTIFY,
        _ => &[],
    }
}

pub fn has_app(app: &str) -> bool {
    bundles(app).iter().any(|b| app_path(b).is_some())
}

pub fn launch_app(app: &str) -> Res<()> {
    let b = bundles(app).iter().find(|b| app_path(b).is_some()).ok_or("not_found")?;
    Command::new("/usr/bin/open").args(["-b", b]).status().ok().filter(|s| s.success()).map(|_| ()).ok_or("failed")
}

/// `open <link>`: the system hands it to the app registered for it (or the default browser). Never through a shell.
pub fn open_link(link: &str) -> Res<()> {
    Command::new("/usr/bin/open").arg(link).status().ok().filter(|s| s.success()).map(|_| ()).ok_or("failed")
}

fn osa(script: &str, lang_js: bool) -> Option<String> {
    let mut c = Command::new("/usr/bin/osascript");
    if lang_js {
        c.args(["-l", "JavaScript"]);
    }
    let out = c.args(["-e", script]).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// The keyboard's media key (NX_KEYTYPE_PLAY 16, NEXT 17, PREVIOUS 18), posted as a system-defined event.
fn media_key_event(nx: i64) -> Res<()> {
    let js = format!(
        "ObjC.import('Cocoa'); ObjC.bindFunction('CGEventPost', ['void', ['int', 'void*']]); \
         [0xa00, 0xb00].forEach(f => {{ const e = $.NSEvent.otherEventWithTypeLocationModifierFlagsTimestampWindowNumberContextSubtypeData1Data2(14, $.NSZeroPoint, f, 0, 0, null, 8, ({nx} << 16) | f, -1); $.CGEventPost(0, e.CGEvent); }}); 'ok'"
    );
    osa(&js, true).map(|_| ()).ok_or("failed")
}

/// Returns whether something is playing afterwards, when the player says.
pub fn media_key(key: &str) -> Res<Option<bool>> {
    let (cmd, nx) = match key {
        "play" | "resume" => ("play", 16),
        "pause" | "stop" => ("pause", 16),
        "toggle" | "play_pause" => ("playpause", 16),
        "next" | "skip" => ("next track", 17),
        "previous" | "back" => ("previous track", 18),
        _ => return Err("bad_args"),
    };
    for (bundle, name) in [("com.spotify.client", "Spotify"), ("com.apple.Music", "Music")] {
        if app_running(bundle) {
            let script = format!("tell application \"{name}\"\n{cmd}\ndelay 0.3\nreturn (player state as text)\nend tell");
            if let Some(state) = osa(&script, false) {
                return Ok(Some(state == "playing"));
            }
        }
    }
    // A browser tab, a podcast app…: the media keys, like the ones on the keyboard (play and pause share one).
    media_key_event(nx)?;
    Ok(None)
}

/// Output volume: up, down, mute, unmute, or set 0-100. Returns the level after.
pub fn set_volume(dir: &str, level: i64) -> Res<i64> {
    let change = match dir {
        "up" => "set volume output volume ((output volume of (get volume settings)) + 10)".to_string(),
        "down" => "set volume output volume ((output volume of (get volume settings)) - 10)".to_string(),
        "mute" => "set volume with output muted".to_string(),
        "unmute" => "set volume without output muted".to_string(),
        "set" if (0..=100).contains(&level) => format!("set volume output volume {level}"),
        _ => return Err("bad_args"),
    };
    let out = osa(&format!("{change}\nreturn output volume of (get volume settings)"), false).ok_or("failed")?;
    Ok(out.parse::<i64>().unwrap_or(-1))
}

// ---------------------------------------------------------------- the computer itself (control.rs "device")

fn ok_settings(pane: &str) -> Res<&'static str> {
    open_link(pane).map(|_| "settings")
}

/// Returns "done" or "settings" (the switch was opened for the user).
pub fn device_action(action: &str, _value: i64) -> Res<&'static str> {
    let keys = |code: u8, times: usize| -> Res<&'static str> {
        let script = format!("tell application \"System Events\"\nrepeat {times} times\nkey code {code}\nend repeat\nend tell");
        osa(&script, false).map(|_| "done").ok_or("failed")
    };
    match action {
        // macOS gives apps no switch for Focus: open its settings.
        "dnd_on" | "dnd_off" => ok_settings("x-apple.systempreferences:com.apple.Focus-Settings.extension"),
        "brightness_up" => keys(144, 3),
        "brightness_down" => keys(145, 3),
        "lock" => osa("tell application \"System Events\" to keystroke \"q\" using {control down, command down}", false).map(|_| "done").ok_or("failed"),
        "wifi" => ok_settings("x-apple.systempreferences:com.apple.wifi-settings-extension"),
        "bluetooth" => ok_settings("x-apple.systempreferences:com.apple.BluetoothSettings"),
        "dark_on" | "dark_off" => {
            let on = if action == "dark_on" { "true" } else { "false" };
            osa(&format!("tell application \"System Events\" to tell appearance preferences to set dark mode to {on}"), false).map(|_| "done").ok_or("failed")
        }
        _ => Err("unsupported"), // flashlight, find my phone: the phone does those
    }
}

/// "Call Mom" on a Mac: FaceTime / iPhone hand-off asks the user to press Call.
pub fn call_number(number: &str) -> Res<&'static str> {
    open_link(&format!("tel:{number}")).map(|_| "dial")
}

/// A text through Messages (SMS through the linked iPhone when it can, iMessage otherwise). The words go in as an
/// argument, never inside the script, so nothing in a message can change what the script does.
pub fn send_sms(number: &str, text: &str) -> Res<()> {
    let script = "on run argv\nset num to item 1 of argv\nset msg to item 2 of argv\ntell application \"Messages\"\ntry\nset s to 1st account whose service type = SMS\nsend msg to participant num of s\non error\nset s to 1st account whose service type = iMessage\nsend msg to participant num of s\nend try\nend tell\nreturn \"sent\"\nend run";
    let out = Command::new("/usr/bin/osascript").args(["-e", script, number, text]).output().map_err(|_| "failed")?;
    if out.status.success() { Ok(()) } else { Err("failed") }
}

// ---------------------------------------------------------------- eyes: a picture of the front window

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

/// A JPEG (at most 1280 px long) of just the window in `view` (screen points). Needs Screen Recording; asks once.
pub fn capture(view: [i32; 4]) -> Res<(Vec<u8>, &'static str, u32, u32)> {
    if view[2] <= 0 || view[3] <= 0 {
        return Err("no_screen");
    }
    if !unsafe { CGPreflightScreenCaptureAccess() } {
        unsafe { CGRequestScreenCaptureAccess() };
        return Err("no_permission");
    }
    let file = std::env::temp_dir().join(format!("jassi-look-{}.jpg", std::process::id()));
    let rect = format!("{},{},{},{}", view[0], view[1], view[2], view[3]);
    let taken = Command::new("/usr/sbin/screencapture").args(["-x", "-t", "jpg", "-R", &rect]).arg(&file).status().map_err(|_| "failed")?;
    let result = (|| {
        if !taken.success() {
            return Err("failed");
        }
        let _ = Command::new("/usr/bin/sips").args(["-Z", "1280", "-s", "formatOptions", "70"]).arg(&file).output();
        let size = Command::new("/usr/bin/sips").args(["-g", "pixelWidth", "-g", "pixelHeight"]).arg(&file).output().map_err(|_| "failed")?;
        let info = String::from_utf8_lossy(&size.stdout).to_string();
        let num = |k: &str| info.lines().find(|l| l.contains(k)).and_then(|l| l.split(':').nth(1)).and_then(|v| v.trim().parse::<u32>().ok()).unwrap_or(0);
        let bytes = std::fs::read(&file).map_err(|_| "failed")?;
        Ok((bytes, "image/jpeg", num("pixelWidth"), num("pixelHeight")))
    })();
    let _ = std::fs::remove_file(&file); // never kept
    result
}
