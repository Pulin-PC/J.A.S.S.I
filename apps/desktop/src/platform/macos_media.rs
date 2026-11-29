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
