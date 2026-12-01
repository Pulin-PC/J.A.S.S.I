use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

// Every command the two kinds of page may call. Listing them here puts them behind Tauri's
// access rules, so a page gets nothing unless a capability names it:
//   capabilities/shell.json    → the two bundled screens (start / can't reach, working banner)
//   src/shell.rs (at start-up)  → the bridge, for the J.A.S.S.I origin only: the app's own server on this
//                                computer (http://localhost:<port>, src/server.rs), or JASSI_URL in a dev build
const COMMANDS: &[&str] = &[
    "shell_connect",
    "banner_stop",
    "jn_page",
    "jn_dev_log",
    "jn_list_apps",
    "jn_permissions",
    "jn_open_permission",
    "jn_pair",
    "jn_unpair",
    "jn_set_policy",
    "jn_open_external",
    "jn_biometric",
    "jn_listen_start",
    "jn_listen_stop",
    "jn_speak",
    "jn_speak_stop",
    "jn_notify",
    "jn_stop",
    "jn_update_check",
    "jn_update_install",
    "jn_bubble",
    "bubble_tap",
    "bubble_grab",
    "bubble_move",
    "bubble_dismiss",
];

/// The server the app runs on this computer (src/server.rs), copied into `resources/app/` so it ships inside
/// the app: `server/`, `public/`, `brain/`, `data/demo.json`, `package.json` and the packages the server
/// needs from `node_modules/`. `resources/node/` (a Node.js program to ship, see the README) is left alone.
fn stage_server() {
    let root = Path::new("../..");
    let app = Path::new("resources/app");
    for dir in ["server", "public", "brain", "data", "node_modules"] {
        let _ = fs::remove_dir_all(app.join(dir));
    }
    for dir in ["server", "public", "brain"] {
        println!("cargo:rerun-if-changed=../../{dir}");
        copy_dir(&root.join(dir), &app.join(dir));
    }
    for file in ["package.json", "data/demo.json"] {
        println!("cargo:rerun-if-changed=../../{file}");
        copy_file(&root.join(file), &app.join(file));
    }
    // When this code was built: a web pack (src/web.rs) is used only if it is newer than the code inside the app.
    let seq = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    fs::write(app.join("web.json"), format!("{{\"seq\":{seq}}}\n")).expect("writing resources/app/web.json");

    // The packages package.json names, and whatever those need in turn.
    println!("cargo:rerun-if-changed=../../package-lock.json");
    let modules = root.join("node_modules");
    let mut todo = dependencies(&root.join("package.json"));
    let mut done = BTreeSet::new();
    while let Some(name) = todo.pop() {
        if !done.insert(name.clone()) {
            continue;
        }
        let from = modules.join(&name);
        if !from.join("package.json").is_file() {
            // Without them the server cannot start. A release must never ship like that.
            let dev = std::env::var("PROFILE").map(|p| p == "debug").unwrap_or(false);
            assert!(dev, "node_modules/{name} is missing: run `npm ci` in the repository root, then build again");
            println!("cargo:warning=node_modules/{name} is missing, so the app's own server will not start: run `npm ci` in the repository root");
            continue;
        }
        copy_dir(&from, &app.join("node_modules").join(&name));
        todo.extend(dependencies(&from.join("package.json")));
    }
}

fn dependencies(package_json: &Path) -> Vec<String> {
    let text = fs::read_to_string(package_json).unwrap_or_else(|e| panic!("{}: {e}", package_json.display()));
    let json: serde_json::Value = serde_json::from_str(&text).unwrap_or_else(|e| panic!("{}: {e}", package_json.display()));
    json["dependencies"].as_object().map(|d| d.keys().cloned().collect()).unwrap_or_default()
}

fn copy_file(from: &Path, to: &Path) {
    fs::create_dir_all(to.parent().unwrap()).unwrap();
    fs::copy(from, to).unwrap_or_else(|e| panic!("copying {}: {e}", from.display()));
}

fn copy_dir(from: &Path, to: &Path) {
    for entry in fs::read_dir(from).unwrap_or_else(|e| panic!("{}: {e}", from.display())) {
        let entry = entry.unwrap();
        let name = entry.file_name();
        if name == ".DS_Store" || name == "node_modules" {
            continue; // a package's own nested copies are not used: everything needed is listed at the top
        }
        if entry.file_type().unwrap().is_dir() {
            copy_dir(&entry.path(), &to.join(name));
        } else {
            copy_file(&entry.path(), &to.join(name));
        }
    }
}

fn main() {
    stage_server();

    // JASSI_URL points a development build at another server instead of the app's own. HTTPS only;
    // plain HTTP only for localhost in dev builds.
    println!("cargo:rerun-if-env-changed=JASSI_URL");
    if let Ok(raw) = std::env::var("JASSI_URL") {
        if !raw.trim().is_empty() {
            let u = url::Url::parse(raw.trim()).expect("JASSI_URL must be a full address, for example https://example.com");
            let local = matches!(u.host_str(), Some("localhost") | Some("127.0.0.1") | Some("[::1]"));
            let dev = std::env::var("PROFILE").map(|p| p == "debug").unwrap_or(false);
            let ok = u.scheme() == "https" || (u.scheme() == "http" && local && dev);
            assert!(ok, "JASSI_URL must be https (http is allowed only for localhost in dev builds)");
        }
    }

    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("tauri build failed");
}
