//! J.A.S.S.I's own server, run on this computer by the app: Node running the bundled `server/index.js`
//! (which starts the brain itself). It listens on 127.0.0.1 only and the window shows its pages.
//! The app owns it: started at launch, restarted with back-off if it dies, stopped when the app quits.

use crate::policy::Backoff;
use crate::{http, shell};
use serde_json::json;
use std::ffi::OsStr;
use std::io::ErrorKind;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Url};

pub const PREFERRED_PORT: u16 = 7777;
/// The server needs Node.js 20 or newer.
const NODE_MIN: u32 = 20;

/// Runs in Node before the server. The app holds the other end of stdin: when the app goes away for any
/// reason (quit, crash, update), stdin closes and the server stops itself and its brain.
const LAUNCH: &str = r#"const stop = () => process.listenerCount("SIGTERM") ? process.emit("SIGTERM") : process.exit(0); process.stdin.on("end", stop).on("close", stop).on("error", stop).resume(); await import(process.argv[1]);"#;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Status {
    Starting,
    Ready,
    /// No Node.js 20+ on this computer.
    NoNode,
    /// It would not start or keeps stopping. Still being retried.
    Failed,
}

pub struct Server {
    pub port: u16,
    status: Mutex<Status>,
    child: Mutex<Option<Child>>,
    quitting: AtomicBool,
    /// Which web pack the server runs (src/web.rs), 0 for the code inside the app.
    seq: AtomicU64,
    /// Asked to restart on new code: start again at once, no waiting.
    fresh: AtomicBool,
}

impl Server {
    pub fn new(port: u16) -> Self {
        Server { port, status: Mutex::new(Status::Starting), child: Mutex::new(None), quitting: AtomicBool::new(false), seq: AtomicU64::new(0), fresh: AtomicBool::new(false) }
    }

    /// The address the window shows, and the only one that gets the bridge.
    pub fn origin(&self) -> Url {
        origin(self.port)
    }

    /// For the start screen: ready, or the word for why not yet (`starting`, `no_node`, `failed`).
    pub fn ready(&self) -> Result<(), &'static str> {
        match *self.status.lock().unwrap() {
            Status::Ready => Ok(()),
            Status::Starting => Err("starting"),
            Status::NoNode => Err("no_node"),
            Status::Failed => Err("failed"),
        }
    }

    /// The web pack the server runs now (0: the code inside the app).
    pub fn code_seq(&self) -> u64 {
        self.seq.load(Ordering::SeqCst)
    }

    fn set(&self, status: Status) {
        *self.status.lock().unwrap() = status;
    }

    fn quitting(&self) -> bool {
        self.quitting.load(Ordering::SeqCst)
    }

    fn alive(&self) -> bool {
        matches!(self.child.lock().unwrap().as_mut().map(Child::try_wait), Some(Ok(None)))
    }

    fn end_child(&self) {
        let child = self.child.lock().unwrap().take();
        if let Some(child) = child {
            end(child);
        }
    }

    fn nap(&self, secs: u64) {
        for _ in 0..secs * 10 {
            if self.quitting() {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

pub fn origin(port: u16) -> Url {
    Url::parse(&format!("http://localhost:{port}")).expect("a local address")
}

// ---------------------------------------------------------------- port

fn taken(addr: SocketAddr) -> bool {
    TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok()
        || matches!(TcpListener::bind(addr), Err(e) if e.kind() == ErrorKind::AddrInUse)
}

/// Nothing listens on it on either loopback address (the window loads `localhost`, which can mean both).
pub fn port_free(port: u16) -> bool {
    !taken((Ipv4Addr::LOCALHOST, port).into()) && !taken((Ipv6Addr::LOCALHOST, port).into())
}

/// The first wanted port that is free, else one the system hands out.
pub fn pick_port(wanted: &[u16]) -> u16 {
    if let Some(port) = wanted.iter().copied().find(|p| *p >= 1024 && port_free(*p)) {
        return port;
    }
    for _ in 0..20 {
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).and_then(|l| l.local_addr()).map(|a| a.port());
        if let Ok(port) = port {
            if port_free(port) {
                return port;
            }
        }
    }
    PREFERRED_PORT // nothing free: the start screen will say it couldn't start
}

/// The port for this run: the usual one, else the one used last time, else a new one. What the page saves on
/// this computer (which device it paired as, its settings) belongs to its address, port included, so a port
/// that keeps changing would make it start over each time.
pub fn choose_port(app: &AppHandle) -> u16 {
    let file = app.path().app_data_dir().ok().map(|dir| dir.join("port"));
    let last = file.as_ref().and_then(|f| std::fs::read_to_string(f).ok()).and_then(|t| t.trim().parse().ok());
    let port = pick_port(&[PREFERRED_PORT, last.unwrap_or(PREFERRED_PORT)]);
    if let Some(file) = file.filter(|_| last != Some(port)) {
        let _ = std::fs::create_dir_all(file.parent().unwrap_or(Path::new(".")));
        let _ = std::fs::write(file, port.to_string());
    }
    port
}

// ---------------------------------------------------------------- Node

/// Where Node may be, best first: the one shipped inside the app, the usual install places, then PATH.
pub fn node_candidates(resources: Option<&Path>, path_var: Option<&OsStr>, program_files: &[PathBuf]) -> Vec<PathBuf> {
    candidates(cfg!(windows), resources, path_var, program_files)
}

/// `node_candidates` for either kind of computer, so the Windows rules are tested on a Mac too.
fn candidates(windows: bool, resources: Option<&Path>, path_var: Option<&OsStr>, program_files: &[PathBuf]) -> Vec<PathBuf> {
    let node = if windows { "node.exe" } else { "node" };
    let mut list = Vec::new();
    if let Some(r) = resources {
        list.push(r.join("node").join(node));
    }
    if windows {
        list.extend(program_files.iter().map(|p| p.join("nodejs").join(node)));
    } else {
        list.push("/opt/homebrew/bin/node".into());
        list.push("/usr/local/bin/node".into());
    }
    if let Some(p) = path_var {
        list.extend(path_dirs(windows, p).into_iter().map(|d| d.join(node)));
    }
    list
}

/// The absolute folders in PATH, never a relative one (that would mean whatever folder we happen to be in).
/// Windows: separated by `;`, and an entry may be quoted ("C:\Program Files\nodejs").
fn path_dirs(windows: bool, path_var: &OsStr) -> Vec<PathBuf> {
    if !windows {
        return std::env::split_paths(path_var).filter(|d| d.is_absolute()).collect();
    }
    let absolute = |d: &str| {
        let b = d.as_bytes();
        (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')) || d.starts_with(r"\\")
    };
    path_var.to_string_lossy().split(';').map(|d| d.trim().trim_matches('"')).filter(|d| absolute(d)).map(PathBuf::from).collect()
}

/// "v22.11.0" → 22
pub fn node_major(version: &str) -> Option<u32> {
    version.trim().strip_prefix('v')?.split('.').next()?.parse().ok()
}

fn node_ok(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    let mut cmd = Command::new(path);
    cmd.arg("--version").stdin(Stdio::null()).stderr(Stdio::null());
    quiet(&mut cmd);
    let version = cmd.output().ok().filter(|o| o.status.success()).and_then(|o| node_major(&String::from_utf8_lossy(&o.stdout)));
    version.is_some_and(|v| v >= NODE_MIN)
}

fn find_node(resources: &Path) -> Option<PathBuf> {
    let program_files: Vec<PathBuf> = ["ProgramFiles", "ProgramFiles(x86)"].iter().filter_map(std::env::var_os).map(PathBuf::from).collect();
    node_candidates(Some(resources), std::env::var_os("PATH").as_deref(), &program_files).into_iter().find(|p| node_ok(p))
}

/// Windows: no console window flashes up for a helper program.
fn quiet(_cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        _cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
}

/// Windows may hand out `\\?\C:\…` paths, which Node cannot turn into a file address.
fn plain(path: PathBuf) -> PathBuf {
    match path.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(rest) if !rest.starts_with("UNC\\") => PathBuf::from(rest),
        _ => path,
    }
}

// ---------------------------------------------------------------- start, watch, stop

fn spawn(node: &Path, code: &Path, data: &Path, port: u16) -> std::io::Result<Child> {
    let entry = Url::from_file_path(code.join("server").join("index.js")).map_err(|_| std::io::Error::other("bad path"))?;
    let mut cmd = Command::new(node);
    cmd.args(["--input-type=module", "-e", LAUNCH, "--", entry.as_str()])
        .env("PORT", port.to_string())
        .env("HOST", "127.0.0.1") // this computer only, never the network
        .env("JASSI_DATA", data.join("data"))
        .current_dir(data)
        .stdin(Stdio::piped());
    // What the server and the brain print goes to a file next to the data (apps opened from the Dock have no terminal).
    match std::fs::OpenOptions::new().create(true).append(true).open(data.join("server.log")).and_then(|f| Ok((f.try_clone()?, f))) {
        Ok((out, err)) => cmd.stdout(out).stderr(err),
        Err(_) => cmd.stdout(Stdio::null()).stderr(Stdio::null()),
    };
    // An app opened from the Dock has a bare PATH. The brain starts Claude Code, which may itself need `node`.
    let mut dirs: Vec<PathBuf> = node.parent().map(Path::to_path_buf).into_iter().collect();
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    if cfg!(not(windows)) {
        dirs.extend([PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/usr/local/bin")]);
    }
    if let Ok(path) = std::env::join_paths(dirs) {
        cmd.env("PATH", path);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0); // its own group, so the server, the brain and what the brain started stop together
    }
    quiet(&mut cmd);
    cmd.spawn()
}

/// Stop the server and everything it started: ask, wait a moment, then make sure.
fn end(mut child: Child) {
    let id = child.id();
    #[cfg(windows)]
    {
        // Windows has no polite signal: end the whole tree while it is still whole.
        let mut kill = Command::new("taskkill");
        kill.args(["/PID", &id.to_string(), "/T", "/F"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        quiet(&mut kill);
        let _ = kill.status();
    }
    #[cfg(unix)]
    {
        let signal = |name: &str| {
            let _ = Command::new("/bin/kill").args([name, "--", &format!("-{id}")]).stderr(Stdio::null()).status();
        };
        signal("-TERM");
        let until = Instant::now() + Duration::from_secs(3);
        while Instant::now() < until && matches!(child.try_wait(), Ok(None)) {
            std::thread::sleep(Duration::from_millis(50));
        }
        signal("-KILL");
    }
    drop(child.stdin.take());
    let _ = child.kill();
    let _ = child.wait();
}

/// It is ours and it answers: the state call says it is the computer's own server.
fn answers(port: u16) -> bool {
    match http::agent(2).get(&format!("http://127.0.0.1:{port}/api/state")).call() {
        Ok(resp) => resp.into_string().is_ok_and(|text| text.contains("\"host\":\"node\"")),
        Err(_) => false,
    }
}

/// The folder the build put the server (and maybe Node) in: inside the installed app, or next to the program
/// when a development build is run straight from the build folder.
pub fn shipped(app: &AppHandle) -> Option<PathBuf> {
    let inside = app.path().resource_dir().ok();
    let beside = std::env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_path_buf));
    [inside, beside].into_iter().flatten().map(|dir| plain(dir).join("resources")).find(|dir| dir.join("app").join("server").join("index.js").is_file())
}

pub fn start(app: &AppHandle) {
    let app = app.clone();
    let _ = std::thread::Builder::new().name("jassi-server".into()).spawn(move || run(app));
}

fn run(app: AppHandle) {
    let me = app.state::<Server>();
    let (Some(resources), Ok(data)) = (shipped(&app), app.path().app_data_dir()) else { return me.set(Status::Failed) };
    let bundled = resources.join("app");
    let version = app.package_info().version.to_string();
    let _ = std::fs::create_dir_all(&data);
    let _ = std::fs::File::create(data.join("server.log")); // a fresh log each launch
    let mut backoff = Backoff::new();
    let mut was_up = false;
    let mut misses = 0; // starts in a row that never answered, on the same web pack

    while !me.quitting() {
        let Some(node) = find_node(&resources) else {
            me.set(Status::NoNode);
            me.nap(3); // look again: it may be being installed right now
            continue;
        };
        // The newest web pack if there is a usable one (src/web.rs), else the code inside the app.
        let (code, seq) = crate::web::code_dir(&data, &bundled, &version);
        if me.seq.swap(seq, Ordering::SeqCst) != seq {
            misses = 0;
        }
        match spawn(&node, &code, &data, me.port) {
            Ok(child) => *me.child.lock().unwrap() = Some(child),
            Err(_) => {
                me.set(Status::Failed);
                me.nap(backoff.fail());
                continue;
            }
        }
        // Wait for it to answer. It must still be running then: an answer with our server gone is someone else's.
        let asked = Instant::now();
        let mut up = false;
        while !me.quitting() && me.alive() && asked.elapsed() < Duration::from_secs(30) {
            if answers(me.port) {
                up = me.alive();
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        if up {
            misses = 0;
            me.set(Status::Ready);
            if was_up {
                shell::emit(&app, json!({ "type": "server", "state": "up" }));
            }
            was_up = true;
            crate::web::reload_if_new(&app);
            let since = Instant::now();
            while !me.quitting() && me.alive() {
                std::thread::sleep(Duration::from_millis(300));
            }
            if since.elapsed() > Duration::from_secs(60) {
                backoff.ok();
            }
        } else if seq > 0 {
            // A web pack whose server won't start: after two tries, set it aside and go back to the app's own code.
            misses += 1;
            if misses >= 2 {
                crate::web::set_aside(&data, seq);
                misses = 0;
            }
        }
        if me.quitting() {
            break;
        }
        // It stopped, or never answered: clear away what is left, tell the page, wait, start again.
        me.end_child();
        if me.fresh.swap(false, Ordering::SeqCst) {
            me.set(Status::Starting);
            continue; // restarted on purpose for new code: straight back up
        }
        me.set(if up { Status::Starting } else { Status::Failed });
        shell::emit(&app, json!({ "type": "server", "state": "down" }));
        me.nap(backoff.fail());
    }
    me.end_child(); // a quit that raced with a start
}

/// New code was put in place (a web pack): stop the server; the watcher starts it again on the new code at once.
pub fn restart(app: &AppHandle) {
    if let Some(me) = app.try_state::<Server>() {
        me.fresh.store(true, Ordering::SeqCst);
        me.end_child();
    }
}

/// The app is quitting (or restarting for an update): the server and its brain go with it.
pub fn stop(app: &AppHandle) {
    if let Some(me) = app.try_state::<Server>() {
        me.quitting.store(true, Ordering::SeqCst);
        me.end_child();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_port_someone_listens_on_is_never_picked() {
        let other = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let busy = other.local_addr().unwrap().port();
        assert!(!port_free(busy));
        let picked = pick_port(&[busy]);
        assert_ne!(picked, busy);
        assert!(port_free(picked));
        assert_eq!(pick_port(&[busy, picked]), picked); // the usual port is taken: the one used last time
        assert_ne!(pick_port(&[busy, 80]), 80); // never a system port, whatever a file says
        drop(other);
        // A port nobody has touched (the busy one above lingers in TIME_WAIT on macOS after the test connected to it).
        let fresh = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
        assert_eq!(pick_port(&[fresh, picked]), fresh); // the usual port is free: it wins
    }

    #[test]
    fn a_port_taken_on_the_other_loopback_address_counts_as_taken() {
        // The window loads "localhost", which may reach ::1 first: a stranger there must not be shown as J.A.S.S.I.
        let Ok(other) = TcpListener::bind((Ipv6Addr::LOCALHOST, 0)) else { return }; // no IPv6 on this machine
        assert!(!port_free(other.local_addr().unwrap().port()));
    }

    #[test]
    fn the_window_address_is_localhost_with_the_port() {
        assert_eq!(origin(7777).as_str(), "http://localhost:7777/");
        assert_eq!(origin(51234).origin().ascii_serialization(), "http://localhost:51234");
    }

    const NODE: &str = if cfg!(windows) { "node.exe" } else { "node" };

    #[test]
    fn the_bundled_node_comes_first_then_the_usual_places_then_path() {
        let path = std::env::join_paths([Path::new(if cfg!(windows) { r"C:\tools" } else { "/tools" }), Path::new("relative")]).unwrap();
        let list = node_candidates(Some(Path::new("res")), Some(&path), &[PathBuf::from("pf")]);
        assert_eq!(list[0], Path::new("res").join("node").join(NODE));
        assert_eq!(list.last().unwrap(), &Path::new(if cfg!(windows) { r"C:\tools" } else { "/tools" }).join(NODE));
        assert!(!list.iter().any(|p| p.starts_with("relative"))); // never a `node` from whatever folder we are in
        if cfg!(windows) {
            assert_eq!(list[1], Path::new("pf").join("nodejs").join(NODE));
        } else {
            assert_eq!(&list[1..3], [PathBuf::from("/opt/homebrew/bin/node"), PathBuf::from("/usr/local/bin/node")]);
        }
        assert!(node_candidates(None, None, &[]).iter().all(|p| p.is_absolute()));
    }

    #[test]
    fn windows_looks_for_node_exe_in_the_app_program_files_and_path() {
        let res = PathBuf::from(r"C:\Program Files\J.A.S.S.I\resources");
        let pf = [PathBuf::from(r"C:\Program Files"), PathBuf::from(r"C:\Program Files (x86)")];
        // Quoted entries, empty ones, relative ones, forward slashes and network folders, as real PATHs have.
        let path = OsStr::new(r#"C:\Windows\system32;"C:\Program Files\nodejs";relative\bin;; C:\Users\A B\AppData\Roaming\npm ;D:/tools;\\server\share\node"#);
        let want: Vec<PathBuf> = [
            res.join("node"),
            pf[0].join("nodejs"),
            pf[1].join("nodejs"),
            PathBuf::from(r"C:\Windows\system32"),
            PathBuf::from(r"C:\Program Files\nodejs"),
            PathBuf::from(r"C:\Users\A B\AppData\Roaming\npm"),
            PathBuf::from("D:/tools"),
            PathBuf::from(r"\\server\share\node"),
        ]
        .iter()
        .map(|d| d.join("node.exe"))
        .collect();
        assert_eq!(candidates(true, Some(&res), Some(path), &pf), want);
        assert!(candidates(true, None, Some(OsStr::new("relative;.;bin")), &[]).is_empty());
    }

    #[test]
    fn mac_looks_for_node_in_the_app_homebrew_and_path() {
        let path = std::env::join_paths(["/Users/a b/.volta/bin", "relative"]).unwrap();
        let list = candidates(false, Some(Path::new("/Applications/J.A.S.S.I.app/Contents/Resources/resources")), Some(&path), &[PathBuf::from("ignored")]);
        let want: Vec<PathBuf> = ["/Applications/J.A.S.S.I.app/Contents/Resources/resources/node/node", "/opt/homebrew/bin/node", "/usr/local/bin/node", "/Users/a b/.volta/bin/node"].map(PathBuf::from).into();
        assert_eq!(list, want);
    }

    #[test]
    fn node_versions_are_read() {
        assert_eq!(node_major("v22.11.0\n"), Some(22));
        assert_eq!(node_major("v18.20.4"), Some(18));
        assert_eq!(node_major("22.1.0"), None);
        assert_eq!(node_major("not node"), None);
    }

    #[test]
    fn a_missing_or_broken_node_is_passed_over() {
        assert!(!node_ok(Path::new("/no/such/node")));
        assert!(!node_ok(&Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml"))); // a file, but not a program
    }

    #[test]
    fn long_windows_paths_are_made_plain() {
        assert_eq!(plain(PathBuf::from(r"\\?\C:\Program Files\J.A.S.S.I")), PathBuf::from(r"C:\Program Files\J.A.S.S.I"));
        assert_eq!(plain(PathBuf::from(r"\\?\UNC\server\share")), PathBuf::from(r"\\?\UNC\server\share"));
        assert_eq!(plain(PathBuf::from("/Applications/J.A.S.S.I.app")), PathBuf::from("/Applications/J.A.S.S.I.app"));
    }
}
