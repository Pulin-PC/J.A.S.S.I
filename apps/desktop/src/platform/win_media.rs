//! Windows: open app links, play / pause / skip, volume (control.rs). Media goes through the system's media
//! sessions (the same ones the volume flyout shows), so "pause" really pauses; the media keys are the fallback.

use std::process::Command;
use std::time::Duration;
use windows::core::HSTRING;
use windows::Media::Control::{GlobalSystemMediaTransportControlsSessionManager as Sessions, GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status};
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_MEDIA_NEXT_TRACK, VK_MEDIA_PLAY_PAUSE, VK_MEDIA_PREV_TRACK, VK_MEDIA_STOP,
};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

type Res<T> = Result<T, &'static str>;

/// Whether an app registered its link scheme (whatsapp:, spotify:) — that's how the installed app takes links.
pub fn has_app(app: &str) -> bool {
    if !matches!(app, "whatsapp" | "spotify") {
        return false;
    }
    Command::new("reg").args(["query", &format!("HKCR\\{app}"), "/ve"]).output().is_ok_and(|o| o.status.success())
}

pub fn launch_app(app: &str) -> Res<()> {
    open_link(&format!("{app}:"))
}

/// ShellExecute "open": Windows hands the link to the app registered for it (or the default browser).
pub fn open_link(link: &str) -> Res<()> {
    let r = unsafe { ShellExecuteW(None, &HSTRING::from("open"), &HSTRING::from(link), None, None, SW_SHOWNORMAL) };
    if r.0 as isize > 32 {
        Ok(())
    } else {
        Err("failed")
    }
}

fn press(vk: VIRTUAL_KEY) {
    let key = |flags| INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, dwFlags: flags, ..Default::default() } } };
    let inputs = [key(Default::default()), key(KEYEVENTF_KEYUP)];
    unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
}

/// Returns whether something is playing afterwards, when Windows says.
pub fn media_key(key: &str) -> Res<Option<bool>> {
    let vk = match key {
        "play" | "resume" | "pause" | "toggle" | "play_pause" => VK_MEDIA_PLAY_PAUSE,
        "next" | "skip" => VK_MEDIA_NEXT_TRACK,
        "previous" | "back" => VK_MEDIA_PREV_TRACK,
        "stop" => VK_MEDIA_STOP,
        _ => return Err("bad_args"),
    };
    let session = Sessions::RequestAsync().and_then(|op| op.join()).and_then(|m| m.GetCurrentSession());
    if let Ok(s) = session {
        let asked = match key {
            "play" | "resume" => s.TryPlayAsync(),
            "pause" => s.TryPauseAsync(),
            "toggle" | "play_pause" => s.TryTogglePlayPauseAsync(),
            "next" | "skip" => s.TrySkipNextAsync(),
            "previous" | "back" => s.TrySkipPreviousAsync(),
            _ => s.TryStopAsync(),
        };
        if asked.and_then(|op| op.join()).unwrap_or(false) {
            std::thread::sleep(Duration::from_millis(400));
            let playing = s.GetPlaybackInfo().and_then(|i| i.PlaybackStatus()).map(|st| st == Status::Playing).ok();
            return Ok(playing);
        }
    }
    press(vk); // no media session answered: the keyboard's media key
    Ok(None)
}

/// Speaker volume: up, down, mute, unmute, or set 0-100. Returns the level after.
pub fn set_volume(dir: &str, level: i64) -> Res<i64> {
    super::win::com();
    let none = std::ptr::null();
    let vol: IAudioEndpointVolume = unsafe {
        let all: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|_| "unsupported")?;
        let dev = all.GetDefaultAudioEndpoint(eRender, eConsole).map_err(|_| "unsupported")?;
        dev.Activate(CLSCTX_ALL, None).map_err(|_| "unsupported")?
    };
    let r = unsafe {
        match dir {
            "up" => (0..5).try_for_each(|_| vol.VolumeStepUp(none)),
            "down" => (0..5).try_for_each(|_| vol.VolumeStepDown(none)),
            "mute" => vol.SetMute(true, none),
            "unmute" => vol.SetMute(false, none),
            "set" if (0..=100).contains(&level) => vol.SetMasterVolumeLevelScalar(level as f32 / 100.0, none),
            _ => return Err("bad_args"),
        }
    };
    r.map_err(|_| "failed")?;
    let now = unsafe { vol.GetMasterVolumeLevelScalar() }.map_err(|_| "failed")?;
    Ok((now * 100.0).round() as i64)
}

// ---------------------------------------------------------------- the computer itself (control.rs "device")

fn powershell(script: &str) -> Option<String> {
    let out = Command::new("powershell").args(["-NoProfile", "-NonInteractive", "-Command", script]).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Returns "done" or "settings" (the switch was opened for the user).
pub fn device_action(action: &str, value: i64) -> Res<&'static str> {
    let brightness = |level: i64| -> Res<&'static str> {
        let l = level.clamp(0, 100);
        powershell(&format!("(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods | Select-Object -First 1 | Invoke-CimMethod -MethodName WmiSetBrightness -Arguments @{{Timeout=1;Brightness={l}}}) | Out-Null"))
            .map(|_| "done")
            .ok_or("unsupported") // desktop monitors don't take brightness from Windows
    };
    let now = || powershell("(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness | Select-Object -First 1).CurrentBrightness").and_then(|v| v.parse::<i64>().ok());
    let dark = |on: bool| -> Res<&'static str> {
        let v = if on { "0" } else { "1" };
        for name in ["AppsUseLightTheme", "SystemUsesLightTheme"] {
            Command::new("reg").args(["add", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize", "/v", name, "/t", "REG_DWORD", "/d", v, "/f"]).output().map_err(|_| "failed")?;
        }
        Ok("done")
    };
    match action {
        "dnd_on" | "dnd_off" => open_link("ms-settings:quiethours").map(|_| "settings"),
        "brightness_set" => brightness(value),
        "brightness_up" => brightness(now().ok_or("unsupported")? + 20),
        "brightness_down" => brightness(now().ok_or("unsupported")? - 20),
        "lock" => Command::new("rundll32.exe").args(["user32.dll,LockWorkStation"]).status().map(|_| "done").map_err(|_| "failed"),
        "wifi" => open_link("ms-settings:network-wifi").map(|_| "settings"),
        "bluetooth" => open_link("ms-settings:bluetooth").map(|_| "settings"),
        "dark_on" => dark(true),
        "dark_off" => dark(false),
        _ => Err("unsupported"),
    }
}

/// "Call Mom": Phone Link (or the app registered for tel:) opens with the number.
pub fn call_number(number: &str) -> Res<&'static str> {
    open_link(&format!("tel:{number}")).map(|_| "dial")
}

/// Windows gives a desktop app like this one no way into the People contacts: the server asks for the number instead.
pub fn find_contacts(_name: &str) -> Res<Vec<serde_json::Value>> {
    Err("unsupported")
}

/// Windows has no way for an app to send a text by itself.
pub fn send_sms(_number: &str, _text: &str) -> Res<()> {
    Err("unsupported")
}

// ---------------------------------------------------------------- eyes: a picture of the front window

/// A PNG (at most 1280 px long) of the screen area `view` (screen pixels): the front window, nothing else.
pub fn capture(view: [i32; 4]) -> Res<(Vec<u8>, &'static str, u32, u32)> {
    use windows::Win32::Graphics::Gdi::*;
    let (x, y, w, h) = (view[0], view[1], view[2], view[3]);
    if w <= 0 || h <= 0 || w > 16384 || h > 16384 {
        return Err("no_screen");
    }
    let mut bgra = vec![0u8; (w * h * 4) as usize];
    unsafe {
        let screen = GetDC(None);
        let mem = CreateCompatibleDC(Some(screen));
        let bmp = CreateCompatibleBitmap(screen, w, h);
        let old = SelectObject(mem, bmp.into());
        let copied = BitBlt(mem, 0, 0, w, h, Some(screen), x, y, SRCCOPY).is_ok();
        let mut info = BITMAPINFO { bmiHeader: BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() }, ..Default::default() };
        let lines = GetDIBits(mem, bmp, 0, h as u32, Some(bgra.as_mut_ptr() as *mut _), &mut info, DIB_RGB_COLORS);
        SelectObject(mem, old);
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(mem);
        ReleaseDC(None, screen);
        if !copied || lines == 0 {
            return Err("failed");
        }
    }
    // Shrink to at most 1280 px on the long side (nearest pixel: enough to see and point at things).
    let scale = (1280.0 / w.max(h) as f64).min(1.0);
    let (ow, oh) = (((w as f64) * scale).round().max(1.0) as u32, ((h as f64) * scale).round().max(1.0) as u32);
    let mut rgb = Vec::with_capacity((ow * oh * 3) as usize);
    for oy in 0..oh {
        let sy = ((oy as f64 / scale) as i32).min(h - 1);
        for ox in 0..ow {
            let sx = ((ox as f64 / scale) as i32).min(w - 1);
            let i = ((sy * w + sx) * 4) as usize;
            rgb.extend_from_slice(&[bgra[i + 2], bgra[i + 1], bgra[i]]);
        }
    }
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, ow, oh);
        enc.set_color(png::ColorType::Rgb);
        enc.set_depth(png::BitDepth::Eight);
        let mut writer = enc.write_header().map_err(|_| "failed")?;
        writer.write_image_data(&rgb).map_err(|_| "failed")?;
    }
    Ok((out, "image/png", ow, oh))
}
