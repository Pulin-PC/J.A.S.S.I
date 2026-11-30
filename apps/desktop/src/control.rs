//! Things the user asks for directly that need no screen reading: open a link in the installed app that owns it
//! (a WhatsApp link opens WhatsApp Desktop, never WhatsApp Web, when it is installed), play / pause / skip, volume.
//! The same ops as the Android app: `open_url`, `media`, `volume`, `play_search` (docs/native-contract.md §4).
//! Only while paired; nothing here reads the screen or stores anything.

use crate::platform;
use serde_json::{json, Value};
use url::Url;

pub fn handles(op: &str) -> bool {
    matches!(op, "open_url" | "media" | "volume" | "play_search" | "device" | "call" | "sms" | "contacts")
}

pub fn run(op: &str, args: &Value) -> Result<Value, String> {
    let s = |k: &str| args.get(k).and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    match op {
        "open_url" => {
            let (app, how) = open_url(&s("url"))?;
            Ok(json!({ "done": true, "app": app, "how": how }))
        }
        "media" => {
            let playing = platform::media_key(&s("key").to_lowercase()).map_err(String::from)?;
            Ok(json!({ "done": true, "playing": playing }))
        }
        "volume" => {
            let level = args.get("level").and_then(|v| v.as_i64()).unwrap_or(-1);
            let now = platform::set_volume(&s("dir").to_lowercase(), level).map_err(String::from)?;
            Ok(json!({ "done": true, "level": now }))
        }
        "device" => {
            let how = platform::device_action(&s("action"), args.get("value").and_then(|v| v.as_i64()).unwrap_or(-1)).map_err(String::from)?;
            Ok(json!({ "done": true, "how": how }))
        }
        "call" => {
            let number = number(&s("number"))?;
            let how = platform::call_number(&number).map_err(String::from)?;
            Ok(json!({ "done": true, "how": how }))
        }
        // The numbers saved under a name in this computer's contacts: only those, for this one request, never stored.
        "contacts" => {
            let name = s("name");
            if name.is_empty() || name.chars().count() > 80 {
                return Err("bad_args".into());
            }
            let matches = platform::find_contacts(&name).map_err(String::from)?;
            Ok(json!({ "matches": matches }))
        }
        "sms" => {
            let (number, text) = (number(&s("number"))?, args.get("text").and_then(|v| v.as_str()).unwrap_or(""));
            if text.trim().is_empty() || text.chars().count() > 1000 {
                return Err("bad_args".into());
            }
            platform::send_sms(&number, text).map_err(String::from)?;
            Ok(json!({ "done": true, "sent": true }))
        }
        // Desktop music apps have no "play the top match" door: the server searches in the app and clicks instead.
        "play_search" => Err("unsupported".into()),
        _ => Err("unknown_op".into()),
    }
}

/// A phone number as digits with an optional leading +: nothing else ever reaches tel: or Messages.
fn number(raw: &str) -> Result<String, String> {
    let ok = raw.len() >= 6 && raw.len() <= 16 && raw.trim_start_matches('+').chars().all(|c| c.is_ascii_digit()) && raw.matches('+').count() <= 1 && (!raw.contains('+') || raw.starts_with('+'));
    if ok { Ok(raw.to_string()) } else { Err("bad_args".into()) }
}

/// Standard base64, for the screen picture.
pub fn b64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

/// Where a link should go on a computer.
#[derive(Debug, PartialEq, Eq)]
pub enum Dest {
    /// Open this app link in the named app ("whatsapp", "spotify").
    App(&'static str, String),
    /// Just bring the app up (WhatsApp Web has no in-app page).
    Launch(&'static str),
    /// The default browser.
    Browser(String),
}

/// Pure: a web link → the desktop app link that does the same thing. Tested below.
pub fn dest(raw: &str) -> Result<Dest, &'static str> {
    let u = Url::parse(raw).map_err(|_| "bad_args")?;
    if !matches!(u.scheme(), "https" | "http") {
        return Err("bad_args"); // only web links come from the server: never file:, intent: or a custom scheme
    }
    let host = u.host_str().unwrap_or("").to_lowercase();
    let q = |k: &str| u.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned()).unwrap_or_default();
    let enc = |s: &str| url::form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>().replace('+', "%20");
    let digits = |s: &str| s.chars().filter(|c| c.is_ascii_digit()).collect::<String>();
    match host.as_str() {
        "wa.me" | "api.whatsapp.com" => {
            let phone = digits(&if host == "wa.me" { u.path().to_string() } else { q("phone") });
            let text = q("text");
            let mut link = "whatsapp://send?".to_string();
            if !phone.is_empty() {
                link += &format!("phone={phone}");
            }
            if !text.is_empty() {
                link += &format!("{}text={}", if phone.is_empty() { "" } else { "&" }, enc(&text));
            }
            Ok(Dest::App("whatsapp", link))
        }
        "web.whatsapp.com" | "whatsapp.com" | "www.whatsapp.com" => Ok(Dest::Launch("whatsapp")),
        "open.spotify.com" => {
            let parts: Vec<&str> = u.path().trim_matches('/').split('/').filter(|p| !p.is_empty()).collect();
            if parts.is_empty() {
                return Ok(Dest::Launch("spotify"));
            }
            Ok(Dest::App("spotify", format!("spotify:{}", parts.join(":"))))
        }
        _ => Ok(Dest::Browser(u.to_string())),
    }
}

fn open_url(raw: &str) -> Result<(String, &'static str), String> {
    match dest(raw).map_err(String::from)? {
        Dest::App(app, link) if platform::has_app(app) => platform::open_link(&link).map(|_| (app.to_string(), "link")).map_err(String::from),
        Dest::Launch(app) if platform::has_app(app) => platform::launch_app(app).map(|_| (app.to_string(), "home")).map_err(String::from),
        // The app isn't installed: the website still works.
        _ => platform::open_link(&Url::parse(raw).map_err(|_| "bad_args")?.to_string()).map(|_| ("browser".to_string(), "browser")).map_err(String::from),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whatsapp_links_open_the_desktop_app() {
        assert_eq!(dest("https://wa.me/919800000001?text=On%20my%20way").unwrap(), Dest::App("whatsapp", "whatsapp://send?phone=919800000001&text=On%20my%20way".into()));
        assert_eq!(dest("https://api.whatsapp.com/send?phone=91980&text=hi").unwrap(), Dest::App("whatsapp", "whatsapp://send?phone=91980&text=hi".into()));
        assert_eq!(dest("https://web.whatsapp.com/").unwrap(), Dest::Launch("whatsapp"));
    }

    #[test]
    fn spotify_and_the_rest() {
        assert_eq!(dest("https://open.spotify.com/search/arijit%20singh").unwrap(), Dest::App("spotify", "spotify:search:arijit%20singh".into()));
        assert_eq!(dest("https://www.youtube.com/results?search_query=lofi").unwrap(), Dest::Browser("https://www.youtube.com/results?search_query=lofi".into()));
        assert_eq!(dest("https://wa.me.evil.com/1").unwrap(), Dest::Browser("https://wa.me.evil.com/1".into()));
    }

    #[test]
    fn numbers_and_base64() {
        assert!(number("+919800000001").is_ok());
        assert!(number("9800000001").is_ok());
        assert!(number("98000;rm -rf").is_err());
        assert!(number("1+2345678").is_err());
        assert_eq!(b64(b"Man"), "TWFu");
        assert_eq!(b64(b"Ma"), "TWE=");
        assert_eq!(b64(b"M"), "TQ==");
    }

    #[test]
    fn only_web_links() {
        assert!(dest("file:///etc/passwd").is_err());
        assert!(dest("whatsapp://send?phone=1").is_err());
        assert!(dest("javascript:alert(1)").is_err());
    }

    /// `cargo test volume_round_trip -- --ignored`: sets the volume to what it already is, on this machine.
    #[test]
    #[ignore]
    #[cfg(target_os = "macos")]
    fn volume_round_trip() {
        let now = std::process::Command::new("/usr/bin/osascript").args(["-e", "output volume of (get volume settings)"]).output().unwrap();
        let level: i64 = String::from_utf8_lossy(&now.stdout).trim().parse().unwrap();
        assert_eq!(platform::set_volume("set", level).unwrap(), level);
        assert!(platform::set_volume("loud", 0).is_err());
    }
}
