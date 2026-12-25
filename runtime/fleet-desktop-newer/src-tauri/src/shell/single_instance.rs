//! Per-`user_data` single-instance lock (`flock` + Unix socket on Unix; Named Mutex + Named Pipe on Windows)
//! and secondary-instance activation / `fleet://` forwarding.
//! Ports Electron's `requestSingleInstanceLock`, `second-instance`, `open-url`, and `console-links.ts`.

use std::{
    collections::VecDeque,
    sync::{Arc, OnceLock},
};
#[cfg(unix)]
use std::{
    fs::{self, File, OpenOptions},
    io::{BufRead, BufReader, Write},
    os::unix::{
        fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
        io::AsRawFd,
        net::{UnixListener, UnixStream},
    },
    path::{Path, PathBuf},
    time::Duration,
};

use parking_lot::Mutex;
#[cfg(unix)]
use serde_json::{json, Value};
#[cfg(unix)]
use sha2::{Digest, Sha256};

use crate::core::{env::DesktopEnv, log::Logger};

const FLEET_LINK_PREFIX: &str = "fleet://";
const MAX_LINK_LENGTH: usize = 4096;
const MAX_PENDING_EXTERNAL_LINKS: usize = 4;

type ActivateCallback = Arc<dyn Fn() + Send + Sync>;
type LinkCallback = Arc<dyn Fn(String) + Send + Sync>;

struct InstanceBus {
    #[cfg(unix)]
    lock_file: File,
    #[cfg(unix)]
    socket_path: PathBuf,
    #[cfg(target_os = "windows")]
    _mutex_handle: super::single_instance_windows::MutexGuardHandle,
    on_activate: Mutex<Option<ActivateCallback>>,
    on_link: Mutex<Option<LinkCallback>>,
    pending_links: Mutex<VecDeque<String>>,
    log: Logger,
}

static BUS: OnceLock<Arc<InstanceBus>> = OnceLock::new();

#[cfg(target_os = "windows")]
pub(crate) fn register_windows_bus(
    mutex_handle: super::single_instance_windows::MutexGuardHandle,
    log: Logger,
) {
    let bus = Arc::new(InstanceBus {
        _mutex_handle: mutex_handle,
        on_activate: Mutex::new(None),
        on_link: Mutex::new(None),
        pending_links: Mutex::new(VecDeque::new()),
        log,
    });
    let _ = BUS.set(bus);
}

#[cfg(target_os = "windows")]
pub(crate) fn on_peer_activate() {
    if let Some(bus) = BUS.get() {
        let cb = bus.on_activate.lock().clone();
        if let Some(cb) = cb {
            cb();
        }
    }
}

/// Validates a `fleet://` access link (max 4096 bytes, no ASCII control characters or whitespace).
pub fn is_fleet_protocol_link(value: &str) -> bool {
    if value.is_empty() || value.len() > MAX_LINK_LENGTH {
        return false;
    }
    if value.len() < FLEET_LINK_PREFIX.len()
        || !value[..FLEET_LINK_PREFIX.len()].eq_ignore_ascii_case(FLEET_LINK_PREFIX)
    {
        return false;
    }
    !value
        .chars()
        .any(|c| c.is_whitespace() || (c as u32) <= 0x1f || (c as u32) == 0x7f)
}

/// Finds the first valid `fleet://` link in argv.
pub fn find_access_link_argument<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .map(|s| s.as_ref().to_string())
        .find(|arg| is_fleet_protocol_link(arg))
}

#[cfg(unix)]
fn socket_path_for(user_data: &Path) -> PathBuf {
    let canonical = fs::canonicalize(user_data).unwrap_or_else(|_| user_data.to_path_buf());
    let mut hasher = Sha256::new();
    hasher.update(canonical.to_string_lossy().as_bytes());
    let digest = hex::encode(hasher.finalize());
    // Keep path short (well below macOS's 104-byte sockaddr_un.sun_path limit).
    PathBuf::from(format!("/tmp/fleet-desktop-si-{}.sock", &digest[..24]))
}

/// Acquires the single-instance lock for `env.user_data`.
/// Returns `true` if this process is the primary instance, `false` if another instance was notified.
pub fn acquire(env: &DesktopEnv, log: &Logger) -> bool {
    #[cfg(unix)]
    {
        acquire_unix(env, log)
    }
    #[cfg(target_os = "windows")]
    {
        super::single_instance_windows::acquire(env, log)
    }
    #[cfg(not(any(unix, target_os = "windows")))]
    {
        let _ = (env, log);
        true
    }
}

#[cfg(unix)]
fn acquire_unix(env: &DesktopEnv, log: &Logger) -> bool {
    let _ = fs::create_dir_all(&env.user_data);
    let _ = fs::set_permissions(&env.user_data, fs::Permissions::from_mode(0o700));

    let lock_path = env.user_data.join("single-instance.lock");
    let file = match OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .mode(0o600)
        .open(&lock_path)
    {
        Ok(f) => f,
        Err(err) => {
            log.error(format!("single-instance lock open failed: {err}"));
            return true;
        }
    };

    let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
    let sock_path = socket_path_for(&env.user_data);

    if rc != 0 {
        // Another instance holds the lock: notify it to show its window and forward any fleet:// link.
        let link = find_access_link_argument(std::env::args().skip(1));
        notify_existing_instance(&sock_path, link.as_deref(), log);
        return false;
    }

    // Primary instance: clean up any stale non-symlink socket owned by us and bind listener.
    remove_stale_owned_socket(&sock_path);
    let listener = match UnixListener::bind(&sock_path) {
        Ok(l) => {
            let _ = fs::set_permissions(&sock_path, fs::Permissions::from_mode(0o600));
            Some(l)
        }
        Err(err) => {
            log.error(format!("single-instance socket bind failed: {err}"));
            None
        }
    };

    let bus = Arc::new(InstanceBus {
        lock_file: file,
        socket_path: sock_path,
        on_activate: Mutex::new(None),
        on_link: Mutex::new(None),
        pending_links: Mutex::new(VecDeque::new()),
        log: log.clone(),
    });
    let _ = BUS.set(bus.clone());

    if let Some(arg_link) = find_access_link_argument(std::env::args().skip(1)) {
        receive_access_link(&arg_link);
    }

    if let Some(listener) = listener {
        let bus_ref = bus.clone();
        std::thread::Builder::new()
            .name("fleet-single-instance".into())
            .spawn(move || accept_loop(listener, bus_ref))
            .ok();
    }

    // Keep lock_file referenced via BUS static for process lifetime.
    let _ = bus.lock_file.as_raw_fd();
    true
}

/// Registers activation and `fleet://` link handlers once the app is wired, flushing queued links.
pub fn attach_handlers(on_activate: ActivateCallback, on_link: LinkCallback) {
    let Some(bus) = BUS.get() else { return };
    *bus.on_activate.lock() = Some(on_activate);
    *bus.on_link.lock() = Some(on_link.clone());
    let drained: Vec<String> = bus.pending_links.lock().drain(..).collect();
    for link in drained {
        on_link(link);
    }
}

/// Queues or delivers a `fleet://` link (from OS `open-url`, argv, or a second instance).
pub fn receive_access_link(link: &str) {
    if !is_fleet_protocol_link(link) {
        return;
    }
    let Some(bus) = BUS.get() else { return };
    let cb = bus.on_link.lock().clone();
    if let Some(cb) = cb {
        cb(link.to_string());
        return;
    }
    let mut queue = bus.pending_links.lock();
    if let Some(pos) = queue.iter().position(|existing| existing == link) {
        queue.remove(pos);
        queue.push_back(link.to_string());
        return;
    }
    let mut dropped = 0usize;
    while queue.len() >= MAX_PENDING_EXTERNAL_LINKS {
        queue.pop_front();
        dropped += 1;
    }
    queue.push_back(link.to_string());
    if dropped > 0 {
        bus.log
            .info(format!("pre-boot access link queue overflow: dropped={dropped}"));
    }
}

/// Cleans up our listener socket on clean exit.
pub fn cleanup_socket() {
    #[cfg(unix)]
    if let Some(bus) = BUS.get() {
        remove_stale_owned_socket(&bus.socket_path);
    }
}

#[cfg(unix)]
fn accept_loop(listener: UnixListener, bus: Arc<InstanceBus>) {
    for incoming in listener.incoming() {
        let Ok(mut stream) = incoming else { continue };
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
        let mut line = String::new();
        let mut reader = BufReader::new(&stream);
        if reader.read_line(&mut line).is_ok() {
            if let Ok(msg) = serde_json::from_str::<Value>(line.trim()) {
                if let Some(link) = msg.get("link").and_then(Value::as_str) {
                    receive_access_link(link);
                }
                if msg.get("cmd").and_then(Value::as_str) == Some("activate") {
                    let cb = bus.on_activate.lock().clone();
                    if let Some(cb) = cb {
                        cb();
                    }
                }
            }
        }
        let _ = stream.write_all(b"{\"ok\":true}\n");
    }
}

#[cfg(unix)]
fn notify_existing_instance(sock_path: &Path, link: Option<&str>, log: &Logger) {
    let payload = json!({ "cmd": "activate", "link": link }).to_string();
    match UnixStream::connect(sock_path) {
        Ok(mut stream) => {
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
            let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
            let _ = stream.write_all(format!("{payload}\n").as_bytes());
            let _ = stream.flush();
            let mut reply = String::new();
            let _ = BufReader::new(&stream).read_line(&mut reply);
        }
        Err(err) => {
            log.info(format!(
                "another instance holds the lock but activation socket was unreachable: {err}"
            ));
        }
    }
}

#[cfg(unix)]
fn remove_stale_owned_socket(sock_path: &Path) {
    let Ok(meta) = fs::symlink_metadata(sock_path) else {
        return;
    };
    if meta.file_type().is_symlink() {
        return;
    }
    let uid = unsafe { libc::getuid() };
    if meta.uid() == uid {
        let _ = fs::remove_file(sock_path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_fleet_protocol_links() {
        assert!(is_fleet_protocol_link("fleet://join?code=abc123"));
        assert!(is_fleet_protocol_link("FLEET://join?code=xyz"));
        assert!(!is_fleet_protocol_link("https://example.com"));
        assert!(!is_fleet_protocol_link("fleet://join?code=a b"));
        assert!(!is_fleet_protocol_link("fleet://join\nfoo"));
        assert!(!is_fleet_protocol_link(""));
        let long = format!("fleet://{}", "a".repeat(4096));
        assert!(!is_fleet_protocol_link(&long));
    }

    #[test]
    fn finds_first_fleet_link_in_argv() {
        let args = ["--foo", "bar", "fleet://join?code=first", "fleet://join?code=second"];
        assert_eq!(
            find_access_link_argument(args).as_deref(),
            Some("fleet://join?code=first")
        );
    }

    #[cfg(unix)]
    #[test]
    fn socket_path_stays_under_macos_sun_path_limit() {
        let deep = PathBuf::from(format!("/tmp/{}", "a/".repeat(80)));
        let sock = socket_path_for(&deep);
        assert!(sock.to_string_lossy().len() < 80);
    }
}
