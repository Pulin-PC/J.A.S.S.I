//! Local connectors: J.A.S.S.I talks straight to apps on this computer that have a door of their own, so it can
//! work them without touching the screen. Turning an app on in J.A.S.S.I is all the user does: this module opens
//! the app in the background, switches its door on and checks it answers.
//!
//!   blender  Blender's own MCP add-on (Blender Lab), a socket on 127.0.0.1:9876 that runs Python inside Blender
//!   mcp      an app that runs its own MCP server on this computer (Unity, Figma): fixed loopback addresses only
//!   script   any app with a scripting dictionary (Keynote, Notes, Music, Spotify…), driven with JavaScript (JXA)
//!
//! The server only ever sends an app id and code. Which address or program is used is decided HERE, from the
//! table below, so a server can never point this computer at anything else. Locked apps are refused, and the
//! fences below refuse code that reaches outside the app (files, the shell, the network), on the device itself.

use crate::policy::Policy;
use regex::Regex;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const CONNECT_SECS: u64 = 45; // Blender can take a while to open the first time
pub const CALL_SECS: u64 = 60;
const MAX_CODE: usize = 20_000;
const MAX_OUT: usize = 60_000;

pub const BLENDER_ID: &str = "org.blenderfoundation.blender";
const BLENDER_PORT: u16 = 9876;

/// Apps with their own MCP server on this computer: (Mac bundle id prefix, Windows program name, fixed loopback url).
const MCP_APPS: &[(&str, &str, &str)] = &[
    ("com.unity3d.unityeditor", "\\unity.exe", "http://127.0.0.1:8080/mcp"),
    ("com.figma.desktop", "\\figma.exe", "http://127.0.0.1:3845/mcp"),
];
const BLENDER_EXE: &str = "\\blender.exe";

/// Talking to other people's apps by script always asks first on the server; these also can't be scripted at all
/// (they would let a script reach the whole computer).
const NO_SCRIPT: &[&str] = &[
    "com.apple.terminal", "com.googlecode.iterm2", "com.apple.systemevents", "com.apple.systempreferences",
    "com.apple.scripteditor2", "com.apple.automator", "com.apple.shortcuts", "com.apple.finder.sync", "app.jassi.desktop",
];

/// What kind of door an app has, for the app list ("" = none, J.A.S.S.I can only work it on screen).
/// `exe` is the program behind a Windows Start-menu entry (lower case), "" on a Mac.
pub fn kind_for(id: &str, exe: &str, scriptable: bool) -> &'static str {
    let id = id.trim().to_lowercase();
    if is_blender(&id, exe) {
        return "blender";
    }
    if mcp_app(&id, exe).is_some() {
        return "mcp";
    }
    if scriptable && !NO_SCRIPT.contains(&id.as_str()) {
        return "script";
    }
    ""
}

fn is_blender(id: &str, exe: &str) -> bool {
    id == BLENDER_ID || exe.ends_with(BLENDER_EXE)
}

fn mcp_app(id: &str, exe: &str) -> Option<&'static str> {
    MCP_APPS.iter().find(|(p, w, _)| id.starts_with(p) || (!exe.is_empty() && exe.ends_with(w))).map(|(_, _, u)| *u)
}

fn arg<'a>(args: &'a Value, k: &str) -> &'a str {
    args.get(k).and_then(|v| v.as_str()).unwrap_or("")
}

fn checked_id(args: &Value, policy: &Policy) -> Result<String, &'static str> {
    let id = arg(args, "app").trim().to_lowercase();
    if !crate::policy::app_id_ok(&id) {
        return Err("bad_args");
    }
    if policy.is_blocked(&id) {
        return Err("blocked_app");
    }
    Ok(id)
}

/// `local_connect {app}`: open the app's door and say what it can do. Safe to call again at any time.
pub fn connect(args: &Value, policy: &Policy) -> Result<Value, &'static str> {
    let id = checked_id(args, policy)?;
    match kind_of(&id)? {
        "blender" => blender_connect(&id),
        "mcp" => mcp_connect(&id),
        _ => script_connect(&id),
    }
}

/// `local_call {app, code}` or `{app, tool, args}` for MCP apps. Reconnects by itself when the app was closed.
pub fn call(args: &Value, policy: &Policy) -> Result<Value, &'static str> {
    let id = checked_id(args, policy)?;
    match kind_of(&id)? {
        "blender" => {
            let code = arg(args, "code");
            python_fence(code)?;
            if !port_open(BLENDER_PORT) {
                blender_connect(&id)?;
            }
            let r = blender_exec(code, false, CALL_SECS)?;
            Ok(json!({ "kind": "blender", "response": r }))
        }
        "mcp" => {
            let tool = arg(args, "tool");
            if tool.is_empty() || tool.len() > 80 {
                return Err("bad_args");
            }
            let input = args.get("args").cloned().unwrap_or(json!({}));
            mcp_call(&id, tool, input)
        }
        _ => {
            let code = arg(args, "code");
            script_fence(code)?;
            script_run(&id, code)
        }
    }
}

fn kind_of(id: &str) -> Result<&'static str, &'static str> {
    let (scriptable, exe) = crate::platform::app_door_facts(id).ok_or("not_found")?;
    match kind_for(id, &exe, scriptable) {
        "" => Err("no_door"),
        k => Ok(k),
    }
}

// ---------------------------------------------------------------- fences (device-side, server can't loosen them)

fn re(cell: &'static OnceLock<Regex>, pat: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pat).expect("fence pattern"))
}

/// Python run inside Blender: scene work only. No files outside Blender's own save, no shell, no network,
/// no changing Blender's settings or add-ons. (A fence, not a sandbox: it stops mistakes and tricked scripts.)
pub fn python_fence(code: &str) -> Result<(), &'static str> {
    static R: OnceLock<Regex> = OnceLock::new();
    if code.trim().is_empty() || code.len() > MAX_CODE {
        return Err("bad_args");
    }
    let bad = re(&R, r"(?x)
        \bimport[\t\x20]+[\w\t\x20,.]*?\b(os|sys|subprocess|socket|ssl|shutil|ctypes|cffi|urllib|urllib3|http|requests|httpx|aiohttp|ftplib|smtplib|telnetlib|
            pathlib|importlib|builtins|multiprocessing|threading|asyncio|pty|signal|webbrowser|tempfile|glob|pickle|marshal|shelve|zipfile|tarfile|
            platform|getpass|pwd|code|codeop|runpy|inspect|gc|io|fileinput|sqlite3|dbm|winreg|_winapi|posix|nt|mmap|resource)\b
        | \bfrom\s+(os|sys|subprocess|socket|ssl|shutil|ctypes|cffi|urllib|urllib3|http|requests|httpx|aiohttp|ftplib|smtplib|telnetlib|
            pathlib|importlib|builtins|multiprocessing|threading|asyncio|pty|signal|webbrowser|tempfile|glob|pickle|marshal|shelve|zipfile|tarfile|
            platform|getpass|pwd|code|codeop|runpy|inspect|gc|io|fileinput|sqlite3|dbm|winreg|_winapi|posix|nt|mmap|resource)\b
        | __import__ | __builtins__ | __subclasses__ | __globals__ | __code__ | __loader__ | __spec__
        | \b(open|exec|eval|compile|getattr|setattr|delattr|globals|locals|vars|breakpoint|input)\s*\(
        | bpy\.utils\.(execfile|register_|unregister_|user_resource|script_path)
        | bpy\.ops\.(wm\.(quit_blender|save_userpref|read_factory_settings|read_userpref|url_open|path_open)|preferences\.|extensions\.|script\.|text\.run_script|import_|export_)
        | bpy\.app\.(handlers|timers|driver_namespace)
        | bpy\.context\.preferences
        | \.as_module\s*\(
    ");
    if bad.is_match(code) {
        return Err("fenced");
    }
    Ok(())
}

/// JavaScript for an app's scripting dictionary: it may only use `app` (that one app). No shell, no other apps,
/// no Objective-C bridge, no files, no running JavaScript inside web pages.
pub fn script_fence(code: &str) -> Result<(), &'static str> {
    static R: OnceLock<Regex> = OnceLock::new();
    if code.trim().is_empty() || code.len() > MAX_CODE {
        return Err("bad_args");
    }
    let bad = re(&R, r"(?x)
        doShellScript | do\s+shell\s+script | \bObjC\b | \$\s*[.(\[] | \bApplication\s*[.(] | \bLibrary\s*\( | \bPath\s*\(
        | \b(eval|Function|require|importScripts)\s*\( | \bnew\s+Function\b | System\s*Events
        | \b(doJavaScript|execute|openLocation|runScript|loadScript|systemAttribute|readFile|writeFile)\b | \bincludeStandardAdditions\b
        | \[[^\]]*(\+|`)[^\]]*\] | \bconstructor\b | __proto__ | \bglobalThis\b | \bthis\s*\.
    ");
    if bad.is_match(code) {
        return Err("fenced");
    }
    Ok(())
}

// ---------------------------------------------------------------- Blender (Blender Lab's MCP add-on)

fn port_open(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
}

fn wait_port(port: u16, secs: u64) -> bool {
    let until = Instant::now() + Duration::from_secs(secs);
    while Instant::now() < until {
        if port_open(port) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    false
}

/// One request to the add-on: `{"type":"execute","code":…,"strict_json":…}` ending in a zero byte, same reply back.
fn blender_exec(code: &str, strict: bool, secs: u64) -> Result<Value, &'static str> {
    let addr = SocketAddr::from(([127, 0, 0, 1], BLENDER_PORT));
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).map_err(|_| "app_closed")?;
    s.set_read_timeout(Some(Duration::from_secs(secs))).ok();
    let mut req = serde_json::to_vec(&json!({ "type": "execute", "code": code, "strict_json": strict })).map_err(|_| "failed")?;
    req.push(0);
    s.write_all(&req).map_err(|_| "app_closed")?;
    let mut buf = Vec::new();
    let mut chunk = [0u8; 16384];
    loop {
        let n = s.read(&mut chunk).map_err(|_| "timeout")?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(i) = buf.iter().position(|b| *b == 0) {
            buf.truncate(i);
            break;
        }
        if buf.len() > MAX_OUT * 4 {
            return Err("too_big");
        }
    }
    serde_json::from_slice(&buf).map_err(|_| "failed")
}

const BLENDER_HELLO: &str = "import bpy\nresult = {'version': bpy.app.version_string, 'file': bpy.path.basename(bpy.data.filepath) or 'untitled', \
'scene': bpy.context.scene.name, 'objects': [o.name for o in bpy.context.scene.objects][:40], 'count': len(bpy.context.scene.objects)}";

fn blender_connect(id: &str) -> Result<Value, &'static str> {
    if !port_open(BLENDER_PORT) {
        blender_open(id)?;
    }
    let r = blender_exec(BLENDER_HELLO, true, 10)?;
    if r.get("status").and_then(|v| v.as_str()) != Some("ok") {
        return Err("failed");
    }
    Ok(json!({ "kind": "blender", "info": r.get("result").cloned().unwrap_or(Value::Null) }))
}

fn blender_open(id: &str) -> Result<(), &'static str> {
    if crate::platform::app_running(id) {
        // Already open with its door shut: only the user can turn it on in a running Blender.
        return Err("bridge_off");
    }
    let module = blender_module().or_else(|| {
        blender_install(id);
        blender_module()
    });
    let module = module.ok_or("addon_missing")?;
    // Turn the add-on on, make it start by itself from now on, then start it. `--online-mode` is what lets an
    // add-on open a socket; it lasts only for this launch and doesn't change the user's Blender settings.
    let expr = format!(
        "import bpy, addon_utils, importlib\n\
         def _jassi():\n\
         \x20   m = {m:?}\n\
         \x20   try:\n\
         \x20       addon_utils.enable(m, default_set=True, persistent=True)\n\
         \x20       bpy.context.preferences.addons[m].preferences.use_autostart = True\n\
         \x20       bpy.ops.wm.save_userpref()\n\
         \x20       if not importlib.import_module(m + '.mcp_to_blender_server').is_running():\n\
         \x20           bpy.ops.blmcp.server_start()\n\
         \x20   except Exception as e:\n\
         \x20       print('jassi:', e)\n\
         bpy.app.timers.register(_jassi, first_interval=0.3)",
        m = module
    );
    launch_blender(id, &expr)?;
    if wait_port(BLENDER_PORT, CONNECT_SECS - 5) {
        Ok(())
    } else {
        Err("timeout")
    }
}

/// Mac: through `open`, in the background. Windows: start blender.exe straight away (it opens its own window).
#[cfg(target_os = "macos")]
fn launch_blender(_id: &str, expr: &str) -> Result<(), &'static str> {
    let ok = Command::new("/usr/bin/open")
        .args(["-g", "-b", BLENDER_ID, "--args", "--online-mode", "--python-expr", expr])
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    ok.then_some(()).ok_or("not_found")
}

#[cfg(not(target_os = "macos"))]
fn launch_blender(id: &str, expr: &str) -> Result<(), &'static str> {
    let bin = blender_bin(id).ok_or("not_found")?;
    Command::new(bin).args(["--online-mode", "--python-expr", expr]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map(|_| ()).map_err(|_| "not_found")
}

/// The Blender program itself, for running its command line.
fn blender_bin(id: &str) -> Option<std::path::PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let _ = id;
        return crate::platform::app_path(BLENDER_ID).map(|p| p.join("Contents/MacOS/Blender"));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let (_, exe) = crate::platform::app_door_facts(id)?;
        let p = std::path::PathBuf::from(exe);
        return p.is_file().then_some(p);
    }
}

/// Where Blender keeps its settings and add-ons, one folder per version.
fn blender_config_dir() -> Option<std::path::PathBuf> {
    #[cfg(target_os = "macos")]
    return std::env::var_os("HOME").map(|h| std::path::Path::new(&h).join("Library/Application Support/Blender"));
    #[cfg(not(target_os = "macos"))]
    return std::env::var_os("APPDATA").map(|a| std::path::Path::new(&a).join("Blender Foundation").join("Blender"));
}

/// `bl_ext.<repo>.mcp` for the installed Blender Lab MCP add-on, in the newest Blender version that has it.
fn blender_module() -> Option<String> {
    let base = blender_config_dir()?;
    let mut versions: Vec<_> = std::fs::read_dir(&base).ok()?.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
    versions.sort();
    for v in versions.iter().rev() {
        let Ok(repos) = std::fs::read_dir(v.join("extensions")) else { continue };
        for repo in repos.flatten() {
            let manifest = repo.path().join("mcp").join("blender_manifest.toml");
            if let Ok(text) = std::fs::read_to_string(&manifest) {
                if text.contains("id = \"mcp\"") && text.contains("Blender Lab") {
                    return Some(format!("bl_ext.{}.mcp", repo.file_name().to_string_lossy()));
                }
            }
        }
    }
    None
}

/// First time only: install the add-on from Blender's own Lab extension repository, in the background.
fn blender_install(id: &str) {
    let Some(bin) = blender_bin(id) else { return };
    let mut child = match Command::new(bin)
        .args(["--background", "--online-mode", "--command", "extension", "install", "--sync", "--enable", "mcp"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(c) => c,
        Err(_) => return,
    };
    let _ = wait_child(&mut child, 60);
}

// ---------------------------------------------------------------- apps with their own MCP server on this computer

static SESSIONS: OnceLock<Mutex<std::collections::HashMap<String, String>>> = OnceLock::new();

fn mcp_url(id: &str) -> Result<&'static str, &'static str> {
    let (_, exe) = crate::platform::app_door_facts(id).unwrap_or_default();
    mcp_app(id, &exe).ok_or("no_door")
}

fn mcp_port(url: &str) -> u16 {
    url.rsplit(':').next().and_then(|s| s.split('/').next()).and_then(|p| p.parse().ok()).unwrap_or(0)
}

fn mcp_post(url: &str, session: Option<&str>, body: &Value, secs: u64) -> Result<(Option<String>, Option<Value>), &'static str> {
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(secs)).redirects(0).build();
    let mut req = agent
        .post(url)
        .set("content-type", "application/json")
        .set("accept", "application/json, text/event-stream")
        .set("mcp-protocol-version", "2025-06-18");
    if let Some(s) = session {
        req = req.set("mcp-session-id", s);
    }
    let resp = match req.send_string(&body.to_string()) {
        Ok(r) => r,
        Err(ureq::Error::Status(404, _)) => return Err("session_gone"),
        Err(_) => return Err("app_closed"),
    };
    let sid = resp.header("mcp-session-id").map(String::from);
    let sse = resp.header("content-type").unwrap_or("").contains("text/event-stream");
    let mut text = String::new();
    resp.into_reader().take((MAX_OUT * 4) as u64).read_to_string(&mut text).map_err(|_| "failed")?;
    if text.trim().is_empty() {
        return Ok((sid, None));
    }
    let id = body.get("id").cloned();
    if sse {
        for block in text.split("\n\n") {
            let data: String = block.lines().filter_map(|l| l.strip_prefix("data:")).map(str::trim).collect::<Vec<_>>().join("\n");
            if let Ok(v) = serde_json::from_str::<Value>(&data) {
                if v.get("id") == id.as_ref() {
                    return Ok((sid, Some(v)));
                }
            }
        }
        return Err("failed");
    }
    Ok((sid, serde_json::from_str(&text).ok()))
}

fn mcp_session(id: &str, url: &str, fresh: bool) -> Result<String, &'static str> {
    let map = SESSIONS.get_or_init(Default::default);
    if !fresh {
        if let Some(s) = map.lock().unwrap().get(id) {
            return Ok(s.clone());
        }
    }
    let init = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "jassi-desktop", "version": "1" } } });
    let (sid, _) = mcp_post(url, None, &init, 10)?;
    let sid = sid.unwrap_or_default();
    let _ = mcp_post(url, Some(&sid).filter(|s| !s.is_empty()).map(|s| s.as_str()), &json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }), 5);
    map.lock().unwrap().insert(id.to_string(), sid.clone());
    Ok(sid)
}

fn mcp_rpc(id: &str, method: &str, params: Value, secs: u64) -> Result<Value, &'static str> {
    let url = mcp_url(id)?;
    for attempt in 0..2 {
        let sid = mcp_session(id, url, attempt > 0)?;
        let body = json!({ "jsonrpc": "2.0", "id": 2, "method": method, "params": params });
        match mcp_post(url, Some(&sid).filter(|s| !s.is_empty()).map(|s| s.as_str()), &body, secs) {
            Ok((_, Some(v))) => return Ok(v),
            Ok((_, None)) => return Err("failed"),
            Err("session_gone") => continue,
            Err(e) => return Err(e),
        }
    }
    Err("failed")
}

fn mcp_connect(id: &str) -> Result<Value, &'static str> {
    let url = mcp_url(id)?;
    if !port_open(mcp_port(url)) {
        crate::platform::launch_quiet(id);
        if !wait_port(mcp_port(url), CONNECT_SECS - 5) {
            return Err("bridge_off");
        }
    }
    let r = mcp_rpc(id, "tools/list", json!({}), 15)?;
    let tools = r.pointer("/result/tools").cloned().unwrap_or(json!([]));
    Ok(json!({ "kind": "mcp", "tools": tools }))
}

fn mcp_call(id: &str, tool: &str, input: Value) -> Result<Value, &'static str> {
    if !port_open(mcp_port(mcp_url(id)?)) {
        mcp_connect(id)?;
    }
    let r = mcp_rpc(id, "tools/call", json!({ "name": tool, "arguments": input }), CALL_SECS)?;
    Ok(json!({ "kind": "mcp", "response": r.get("result").or(r.get("error")).cloned().unwrap_or(Value::Null) }))
}

// ---------------------------------------------------------------- apps with a scripting dictionary (JXA)

fn wait_child(child: &mut std::process::Child, secs: u64) -> Option<std::process::ExitStatus> {
    let until = Instant::now() + Duration::from_secs(secs);
    loop {
        match child.try_wait() {
            Ok(Some(s)) => return Some(s),
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(15)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn osascript(script: &str, secs: u64) -> Result<String, String> {
    let mut child = Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "failed".to_string())?;
    let mut out = child.stdout.take().unwrap();
    let mut err = child.stderr.take().unwrap();
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = (&mut out).take((MAX_OUT * 2) as u64).read_to_string(&mut s);
        s
    });
    let ereader = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = (&mut err).take(4000).read_to_string(&mut s);
        s
    });
    let status = wait_child(&mut child, secs).ok_or_else(|| "timeout".to_string())?;
    let (out, err) = (reader.join().unwrap_or_default(), ereader.join().unwrap_or_default());
    if status.success() {
        Ok(out)
    } else {
        // -1743 = the user said no to "J.A.S.S.I wants to control…" (or hasn't been asked yet).
        if err.contains("-1743") || err.contains("Not authorized") {
            return Err("not_allowed".into());
        }
        Err(format!("script_error:{}", err.trim().chars().take(600).collect::<String>()))
    }
}

/// The user's code runs as the body of a function that has only `app` (this one app) in reach; its return value
/// comes back as JSON.
#[cfg(target_os = "macos")]
fn wrap(id: &str, body: &str) -> String {
    format!(
        "function run() {{ const app = Application({id:?}); app.includeStandardAdditions = false;\n\
         const out = (function(app) {{\n{body}\n}})(app);\n\
         try {{ return JSON.stringify(out === undefined ? null : out); }} catch (e) {{ return JSON.stringify(String(out)); }} }}"
    )
}

#[cfg(target_os = "macos")]
fn script_connect(id: &str) -> Result<Value, &'static str> {
    if NO_SCRIPT.contains(&id) {
        return Err("no_door");
    }
    let path = crate::platform::app_path(id).ok_or("not_found")?;
    if !crate::platform::app_running(id) {
        crate::platform::launch_quiet(id);   // in the background and hidden, so the user stays where they are
    }
    // A first harmless request: this is when macOS asks "J.A.S.S.I wants to control …" (once per app).
    // `name()` is answered without asking the app, so also ask it something real (its windows): that is the Apple Event
    // macOS asks permission for, so the box shows up now, while the user is looking at the switch, not mid-task.
    let probe = wrap(id, "let windows = null; try { windows = app.windows.length; } catch (e) { if (/-1743|-1744|not authori[sz]ed/i.test(String(e))) throw e; }\n\
        return { name: app.name(), version: (function(){ try { return app.version(); } catch (e) { return ''; } })(), windows };");
    let info = match osascript(&probe, CONNECT_SECS - 5) {
        Ok(out) => parse_out(&out),
        Err(e) if e == "not_allowed" => return Err("not_allowed"),
        Err(e) if e == "timeout" => return Err("timeout"),
        Err(_) => return Err("failed"),
    };
    Ok(json!({ "kind": "script", "info": info, "dictionary": dictionary(&path) }))
}

#[cfg(not(target_os = "macos"))]
fn script_connect(_id: &str) -> Result<Value, &'static str> {
    Err("unsupported")
}

#[cfg(target_os = "macos")]
fn script_run(id: &str, code: &str) -> Result<Value, &'static str> {
    if NO_SCRIPT.contains(&id) {
        return Err("no_door");
    }
    match osascript(&wrap(id, code), CALL_SECS) {
        Ok(out) => Ok(json!({ "kind": "script", "result": parse_out(&out) })),
        Err(e) if e == "not_allowed" => Err("not_allowed"),
        Err(e) if e == "timeout" => Err("timeout"),
        Err(e) => Ok(json!({ "kind": "script", "error": e.trim_start_matches("script_error:") })),
    }
}

#[cfg(not(target_os = "macos"))]
fn script_run(_id: &str, _code: &str) -> Result<Value, &'static str> {
    Err("unsupported")
}

/// A short summary of the app's scripting dictionary (`sdef`), so the AI knows what it can ask for:
/// "Suite: command(…), class{property, …}". Hidden items are left out. At most ~6,000 characters.
#[cfg(target_os = "macos")]
fn dictionary(path: &std::path::Path) -> String {
    // The app's own .sdef file (named in Info.plist), read straight from the bundle: no Xcode needed.
    let res = path.join("Contents/Resources");
    let named = plist::Value::from_file(path.join("Contents/Info.plist"))
        .ok()
        .and_then(|v| v.as_dictionary().and_then(|d| d.get("OSAScriptingDefinition")).and_then(|v| v.as_string()).map(String::from));
    let file = named.map(|n| res.join(n)).filter(|p| p.is_file()).or_else(|| {
        std::fs::read_dir(&res).ok()?.flatten().map(|e| e.path()).find(|p| p.extension().is_some_and(|e| e == "sdef"))
    });
    let Some(file) = file else { return String::new() };
    let Ok(meta) = std::fs::metadata(&file) else { return String::new() };
    if meta.len() > 4_000_000 {
        return String::new();
    }
    std::fs::read_to_string(&file).map(|x| summarize_sdef(&x)).unwrap_or_default()
}

/// osascript prints what `run()` returns: our JSON text. Parse it back into a value.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn parse_out(out: &str) -> Value {
    let out = out.trim();
    match serde_json::from_str::<Value>(out) {
        Ok(Value::String(inner)) => serde_json::from_str(&inner).unwrap_or(Value::String(inner)),
        Ok(v) => v,
        Err(_) => json!(out),
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn summarize_sdef(xml: &str) -> String {
    static TAG: OnceLock<Regex> = OnceLock::new();
    static ATTR: OnceLock<Regex> = OnceLock::new();
    let tag = re(&TAG, r#"<(/?)(suite|command|class|class-extension|property|element|parameter|enumeration)\b([^>]*?)(/?)>"#);
    let attr = re(&ATTR, r#"\b(name|extends|type|hidden|access)="([^"]*)""#);
    let get = |a: &str, k: &str| attr.captures_iter(a).find(|c| &c[1] == k).map(|c| c[2].to_string());
    let mut out = String::new();
    let mut current: Option<(String, Vec<String>)> = None; // a command or class being collected
    let flush = |out: &mut String, cur: &mut Option<(String, Vec<String>)>| {
        if let Some((head, items)) = cur.take() {
            out.push_str(&head);
            if !items.is_empty() {
                out.push_str(&format!("{{{}}}", items.join(", ")));
            }
            out.push_str("; ");
        }
    };
    for c in tag.captures_iter(xml) {
        let (close, kind, attrs, selfclose) = (&c[1] == "/", &c[2], &c[3], &c[4] == "/");
        if get(attrs, "hidden").as_deref() == Some("yes") {
            continue;
        }
        if close {
            if matches!(kind, "command" | "class" | "class-extension") {
                flush(&mut out, &mut current);
            }
            continue;
        }
        match kind {
            "suite" => {
                flush(&mut out, &mut current);
                if let Some(n) = get(attrs, "name") {
                    out.push_str(&format!("\n{n}: "));
                }
            }
            "command" | "class" | "class-extension" => {
                flush(&mut out, &mut current);
                let name = get(attrs, "name").or_else(|| get(attrs, "extends")).unwrap_or_default();
                let head = if kind == "command" { format!("{name}()") } else { format!("[{name}]") };
                if !selfclose {
                    current = Some((head, vec![]));
                } else {
                    out.push_str(&head);
                    out.push_str("; ");
                }
            }
            "property" | "element" | "parameter" => {
                if let Some((_, items)) = current.as_mut() {
                    let n = get(attrs, "name").or_else(|| get(attrs, "type")).unwrap_or_default();
                    let ro = get(attrs, "access").as_deref() == Some("r");
                    let item = match kind {
                        "element" => format!("+{n}"),
                        _ if ro => format!("{n}(read-only)"),
                        _ => n,
                    };
                    if items.len() < 24 && !item.is_empty() {
                        items.push(item);
                    }
                }
            }
            _ => {}
        }
        if out.len() > 6000 {
            break;
        }
    }
    flush(&mut out, &mut current);
    out.trim().chars().take(6000).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds() {
        assert_eq!(kind_for("org.blenderfoundation.blender", "", false), "blender");
        assert_eq!(kind_for("com.unity3d.UnityEditor5.x", "", false), "mcp");
        assert_eq!(kind_for("com.apple.iwork.keynote", "", true), "script");
        assert_eq!(kind_for("com.apple.terminal", "", true), "");
        assert_eq!(kind_for("com.example.plain", "", false), "");
        // Windows: the Start-menu id is whatever Windows made up; the program decides.
        assert_eq!(kind_for("{6d809377-6af0-444b-8957-a3773f02200e}\\blender foundation\\blender 5.2\\blender.exe", "c:\\program files\\blender foundation\\blender 5.2\\blender.exe", false), "blender");
        assert_eq!(kind_for("com.squirrel.figma.figma", "c:\\users\\me\\appdata\\local\\figma\\figma.exe", false), "mcp");
        assert_eq!(kind_for("microsoft.windowsnotepad_8wekyb3d8bbwe!app", "", false), "");
    }

    #[test]
    fn python_fence_lets_scene_work_through() {
        assert!(python_fence("import bpy\nbpy.ops.mesh.primitive_cube_add(size=2)\nresult = {'ok': True}").is_ok());
        assert!(python_fence("import bpy, math\nobj = bpy.context.active_object\nobj.location.x += 1").is_ok());
        assert!(python_fence("bpy.ops.wm.open_mainfile(filepath='x.blend')").is_ok());
    }

    #[test]
    fn python_fence_stops_reaching_out() {
        for bad in [
            "import os\nos.system('rm -rf ~')",
            "import subprocess",
            "import math, os",
            "from urllib import request",
            "__import__('os')",
            "open('/etc/passwd').read()",
            "exec('x')",
            "getattr(bpy, 'ops')",
            "bpy.ops.wm.quit_blender()",
            "bpy.ops.preferences.addon_install(filepath='x')",
            "bpy.app.handlers.load_post.append(f)",
            "bpy.ops.wm.url_open(url='http://x')",
            "bpy.context.preferences.system.use_online_access = True",
        ] {
            assert_eq!(python_fence(bad), Err("fenced"), "{bad}");
        }
        assert_eq!(python_fence("  "), Err("bad_args"));
    }

    #[test]
    fn script_fence() {
        assert!(super::script_fence("return app.slides().length;").is_ok());
        assert!(super::script_fence("const d = app.documents[0]; d.slides.push(app.Slide()); return true;").is_ok());
        for bad in [
            "app.doShellScript('ls')",
            "ObjC.import('Foundation')",
            "$.NSFileManager",
            "Application('Terminal').doScript('x')",
            "Application.currentApplication()",
            "app.doJavaScript('x', {in: w})",
            "eval('1')",
            "Library('x')",
            "this.constructor",
            "app[\"doShell\" + \"Script\"](\"ls\")",
        ] {
            assert_eq!(super::script_fence(bad), Err("fenced"), "{bad}");
        }
    }

    #[test]
    fn sdef_summary() {
        let xml = r#"<dictionary><suite name="Keynote Suite"><command name="start"><parameter name="from" type="slide"/></command>
            <class name="slide"><property name="body text" type="text"/><property name="slide number" type="integer" access="r"/><element type="image"/></class>
            <class name="secret" hidden="yes"><property name="x"/></class></suite></dictionary>"#;
        let s = summarize_sdef(xml);
        assert!(s.contains("Keynote Suite: start(){from}"), "{s}");
        assert!(s.contains("[slide]{body text, slide number(read-only), +image}"), "{s}");
    }

    /// Real apps on this Mac: `cargo test live_ -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn live_blender() {
        let p = Policy::default();
        let c = connect(&json!({ "app": BLENDER_ID }), &p);
        println!("connect: {c:?}");
        let r = call(&json!({ "app": BLENDER_ID, "code": "import bpy\nbpy.ops.mesh.primitive_cube_add(size=1, location=(0,0,3))\nresult = {'made': bpy.context.active_object.name, 'count': len(bpy.data.objects)}" }), &p);
        println!("call: {r:?}");
        assert!(r.is_ok());
    }

    #[test]
    #[ignore]
    fn live_script() {
        let p = Policy::default();
        let c = connect(&json!({ "app": "com.apple.iwork.keynote" }), &p);
        println!("connect: {}", c.as_ref().map(|v| v.to_string().chars().take(900).collect::<String>()).unwrap_or_else(|e| e.to_string()));
        let r = call(&json!({ "app": "com.apple.iwork.keynote", "code": "return { docs: app.documents().length, themes: app.themes().length };" }), &p);
        println!("call: {r:?}");
        assert!(r.is_ok());
    }
}

