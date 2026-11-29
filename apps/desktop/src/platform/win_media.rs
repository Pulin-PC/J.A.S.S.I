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
