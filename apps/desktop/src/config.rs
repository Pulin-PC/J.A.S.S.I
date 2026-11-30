//! Build settings.

use url::Url;

/// The app runs J.A.S.S.I's own server on this computer (src/server.rs) and shows its pages from there.
/// For development it can show another server instead, chosen at build time:
/// `JASSI_URL=http://localhost:3000 cargo run` (the address `npm start` prints).
pub fn override_url() -> Option<Url> {
    let raw = option_env!("JASSI_URL").map(str::trim).filter(|s| !s.is_empty())?;
    Some(Url::parse(raw).expect("JASSI_URL must be a full address, for example https://example.com"))
}

/// Dev builds may talk to any server on localhost over plain HTTP. Release builds only to the app's own.
pub const DEV: bool = cfg!(debug_assertions);

pub const PLATFORM: &str = if cfg!(target_os = "macos") { "macos" } else { "windows" };

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
