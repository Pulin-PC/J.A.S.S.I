//! Everything that differs between macOS and Windows. Both sides offer the same functions.

use serde::Serialize;

/// Contract §2 `permissions()`: each is "granted" | "denied" | "ask" | "unsupported".
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Permissions {
    pub screen: &'static str,
    pub mic: &'static str,
    pub speech: &'static str,
    pub notifications: &'static str,
}

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::*;
#[cfg(target_os = "macos")]
mod macos_screen;
#[cfg(target_os = "macos")]
pub use macos_screen::*;
#[cfg(target_os = "macos")]
mod macos_extras;
#[cfg(target_os = "macos")]
pub use macos_extras::*;
#[cfg(target_os = "macos")]
mod macos_media;
#[cfg(target_os = "macos")]
pub use macos_media::*;

#[cfg(windows)]
mod win;
#[cfg(windows)]
pub use win::*;
#[cfg(windows)]
mod win_screen;
#[cfg(windows)]
pub use win_screen::*;
#[cfg(windows)]
mod win_extras;
#[cfg(windows)]
pub use win_extras::*;
#[cfg(windows)]
mod win_media;
#[cfg(windows)]
pub use win_media::*;
