//! J.A.S.S.I for macOS and Windows: a thin shell around the web app. See docs/native-contract.md.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod banner;
mod bubble;
mod bridge;
mod channel;
mod config;
mod devlog;
mod http;
mod local;
mod ops;
mod platform;
mod policy;
mod server;
mod shell;
mod store;
mod update;
mod web;

use tauri::{Manager, WindowEvent};

fn main() {
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_notification::init());
    let app = builder
        // A second launch (for example Windows opening a jassi:// link) hands over to the running app,
        // so there is only ever one server working in this person's data folder.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| shell::bring_to_front(app)))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(update::Updates::default())
        .invoke_handler(tauri::generate_handler![
            bridge::shell_connect,
            bridge::banner_stop,
            bridge::jn_page,
            bridge::jn_dev_log,
            bridge::jn_list_apps,
            bridge::jn_permissions,
            bridge::jn_open_permission,
            bridge::jn_pair,
            bridge::jn_unpair,
            bridge::jn_set_policy,
            bridge::jn_open_external,
            bridge::jn_biometric,
            bridge::jn_listen_start,
            bridge::jn_listen_stop,
            bridge::jn_speak,
            bridge::jn_speak_stop,
            bridge::jn_notify,
            bridge::jn_stop,
            bridge::jn_update_check,
            bridge::jn_update_install,
            bubble::jn_bubble,
            bubble::bubble_tap,
            bubble::bubble_grab,
            bubble::bubble_move,
            bubble::bubble_dismiss,
        ])
        .setup(|app| {
            // The window shows J.A.S.S.I's own server on this computer, on a port picked now and kept for this
            // run. A development build may be pointed at another server instead (JASSI_URL, src/config.rs).
            match config::override_url() {
                Some(other) => drop(app.manage(shell::Shell::new(other, false))),
                None => {
                    let own = server::Server::new(server::choose_port(app.handle()));
                    app.manage(shell::Shell::new(own.origin(), true));
                    app.manage(own);
                    server::start(app.handle());
                    web::start(app.handle());   // fast updates of the server and its pages (src/web.rs)
                }
            }
            update::start(app.handle());
            shell::setup(app)
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                // macOS: closing the window keeps the app (and screen control) running; the Dock icon brings it back.
                // Windows: closing the window quits.
                if cfg!(target_os = "macos") {
                    api.prevent_close();
                    let _ = window.hide();
                } else {
                    window.app_handle().exit(0);
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("J.A.S.S.I could not start");

    app.run(|app, event| match event {
        tauri::RunEvent::Exit => server::stop(app),
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => shell::bring_to_front(app),
        _ => {}
    });
}
