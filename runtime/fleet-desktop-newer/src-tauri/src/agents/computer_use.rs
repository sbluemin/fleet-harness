//! Computer Use helper host and Console SSE/relay channel.
//! Ports runtime/fleet-desktop/src/computer-use-host.ts and environment.ts helper config.

use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::{Duration, Instant},
};
#[cfg(unix)]
use std::{ffi::CStr, os::unix::fs::PermissionsExt};

use base64::Engine;
use futures_util::StreamExt;
use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin, Command},
    sync::{mpsc, oneshot, Notify},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::core::{env::DesktopEnv, log::Logger, types::ManagedConnection};

use super::recorder::{CaptureFn, EndFn, RecordCommand, Recorder};

const EVENTS_PATH: &str = "/api/v1/desktop/computer-use/events";
const RELAY_PATH: &str = "/api/v1/desktop/computer-use/relay";
const SSE_EVENT_NAME: &str = "desktop:computer-use";
const OWNER_HEADER: &str = "x-fleet-browser-owner";
const RELAY_VERSION: u32 = 1;
const RELAY_MAX_BYTES: usize = 32 * 1024 * 1024;
const HEARTBEAT_MS: u64 = 15_000;
const POST_TIMEOUT_MS: u64 = 5_000;
const STDOUT_CHUNK_BYTES: usize = 64 * 1024;
const MAX_PROCESSES: usize = 16;
const MAX_QUEUED_EVENTS: usize = 1024;
const PASTE_LEASE_RELEASE_MS: u64 = 3_000;
const COMPUTER_USE_PLATFORM_VERSION_FILE: &str = "computer-use-platform-version";
const COMPUTER_USE_PLATFORM_VERSION: u32 = 1;

#[derive(Clone)]
pub struct HelperConfig {
    pub executable: Option<PathBuf>,
    pub platform_version: Option<u32>,
    pub env: Vec<(String, String)>,
}

impl HelperConfig {
    pub fn resolve(desktop_env: &DesktopEnv) -> Self {
        #[cfg(target_os = "macos")]
        let (executable, platform_version) = {
            let contents = desktop_env.helpers.join("Fleet Computer Use.app/Contents");
            let candidate = contents.join("MacOS/fleet-computer-use");
            let executable = fs::metadata(&candidate)
                .ok()
                .filter(|meta| meta.is_file() && (meta.permissions().mode() & 0o111) != 0)
                .map(|_| candidate);

            let platform_version = executable.as_ref().and_then(|_| {
                let marker = contents.join("Resources").join(COMPUTER_USE_PLATFORM_VERSION_FILE);
                let meta = fs::symlink_metadata(&marker).ok()?;
                let expected = format!("{COMPUTER_USE_PLATFORM_VERSION}\n");
                if meta.is_file() && meta.len() == expected.len() as u64 && fs::read_to_string(&marker).ok()? == expected {
                    Some(COMPUTER_USE_PLATFORM_VERSION)
                } else {
                    None
                }
            });
            (executable, platform_version)
        };

        #[cfg(target_os = "windows")]
        let (executable, platform_version) = {
            let is_arm64_host = is_windows_arm64_host();
            let candidates: &[&str] = if is_arm64_host {
                &["fleet-computer-use-arm64", "fleet-computer-use"]
            } else {
                &["fleet-computer-use"]
            };
            let mut found: Option<(PathBuf, PathBuf)> = None;
            for dir_name in candidates {
                let dir = desktop_env.helpers.join(dir_name);
                let exe = dir.join("fleet-computer-use.exe");
                if fs::metadata(&exe).ok().is_some_and(|m| m.is_file()) {
                    found = Some((dir, exe));
                    break;
                }
            }
            let platform_version = found.as_ref().and_then(|(dir, _)| {
                let marker = dir.join(COMPUTER_USE_PLATFORM_VERSION_FILE);
                let meta = fs::symlink_metadata(&marker).ok()?;
                if !meta.is_file() || meta.len() > 16 {
                    return None;
                }
                let text = fs::read_to_string(&marker).ok()?;
                if text.trim() == COMPUTER_USE_PLATFORM_VERSION.to_string() {
                    Some(COMPUTER_USE_PLATFORM_VERSION)
                } else {
                    None
                }
            });
            (found.map(|(_, exe)| exe), platform_version)
        };

        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let (executable, platform_version): (Option<PathBuf>, Option<u32>) = (None, None);

        let mut env = sanitize_helper_environment();
        if !desktop_env.packaged {
            if let Ok(fault) = std::env::var("FLEET_COMPUTER_USE_FAULT") {
                if !fault.is_empty() {
                    env.push(("FLEET_COMPUTER_USE_FAULT".into(), fault));
                }
            }
        }

        Self {
            executable,
            platform_version,
            env,
        }
    }

    pub fn console_environment(&self) -> Vec<(String, String)> {
        let mut vars = Vec::new();
        if let Some(exe) = &self.executable {
            vars.push(("FLEET_COMPUTER_USE_HELPER".into(), exe.to_string_lossy().into_owned()));
            if let Some(version) = self.platform_version {
                vars.push(("FLEET_COMPUTER_USE_PLATFORM_VERSION".into(), version.to_string()));
            }
        }
        vars
    }
}

#[cfg(target_os = "windows")]
fn is_windows_arm64_host() -> bool {
    use windows::Win32::System::{
        SystemInformation::{IMAGE_FILE_MACHINE, IMAGE_FILE_MACHINE_ARM64},
        Threading::{GetCurrentProcess, IsWow64Process2},
    };
    let mut process_machine = IMAGE_FILE_MACHINE(0);
    let mut native_machine = IMAGE_FILE_MACHINE(0);
    if unsafe { IsWow64Process2(GetCurrentProcess(), &mut process_machine, Some(&mut native_machine)) }.is_ok() {
        return native_machine == IMAGE_FILE_MACHINE_ARM64;
    }
    if cfg!(target_arch = "aarch64") {
        return true;
    }
    std::env::var("PROCESSOR_ARCHITEW6432")
        .map(|v| v.eq_ignore_ascii_case("ARM64"))
        .unwrap_or(false)
        || std::env::var("PROCESSOR_ARCHITECTURE")
            .map(|v| v.eq_ignore_ascii_case("ARM64"))
            .unwrap_or(false)
}

fn sanitize_helper_environment() -> Vec<(String, String)> {
    const BLOCKED_EXACT: &[&str] = &[
        "NODE_OPTIONS",
        "FLEET_MOD_TOKEN",
        "FLEET_MOD_BASE_URL",
        "FLEET_COMPACT_HOOK_TOKEN",
        "FLEET_COMPACT_BASE_URL",
        "CLAUDE_CODE_ENABLE_FUNCTION_HOOKS",
        "FLEET_CONSOLE_RELEASE_TAG",
        "FLEET_CONSOLE_UPDATE_MANAGER",
        "FLEET_CONSOLE_DIR",
        "FLEET_CONSOLE_DATA_DIR",
        "FLEET_CONSOLE_DESKTOP_VERSION",
        "FLEET_DESKTOP_CONSOLE_SOURCE",
        "FLEET_DESKTOP_DEVELOPMENT",
        "FLEET_DESKTOP_OWNER_ID",
        "FLEET_DESKTOP_OWNER_KIND",
        "FLEET_DESKTOP_PROTOCOL_VERSION",
        "FLEET_DESKTOP_RESOURCE_ROOT",
        "FLEET_COMPUTER_USE_HELPER",
        "FLEET_COMPUTER_USE_PLATFORM_VERSION",
    ];
    std::env::vars()
        .filter(|(key, _)| {
            let upper = key.to_ascii_uppercase();
            if upper.starts_with("ELECTRON_")
                || upper.starts_with("FLEET_CONSOLE_")
                || upper.starts_with("FLEET_DESKTOP_")
                || upper.starts_with("FLEET_COMPUTER_USE_")
            {
                return false;
            }
            !BLOCKED_EXACT.contains(&upper.as_str())
        })
        .collect()
}

pub fn is_loopback_console_origin(origin: &str) -> bool {
    let Ok(parsed) = url::Url::parse(origin) else { return false };
    if parsed.scheme() != "http"
        || parsed.port().is_none()
        || parsed.path() != "/"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return false;
    }
    let Some(host) = parsed.host_str() else { return false };
    if host != "127.0.0.1" && host != "[::1]" {
        return false;
    }
    parsed.origin().ascii_serialization() == origin
}

pub(crate) fn current_platform() -> &'static str {
    #[cfg(target_os = "macos")]
    { "darwin" }
    #[cfg(target_os = "windows")]
    { "win32" }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    { "linux" }
}

pub(crate) fn host_label() -> Option<String> {
    #[cfg(unix)]
    let raw = {
        let mut buf = [0u8; 256];
        let rc = unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) };
        if rc != 0 {
            return None;
        }
        buf[buf.len() - 1] = 0;
        unsafe { CStr::from_ptr(buf.as_ptr().cast()) }.to_string_lossy().into_owned()
    };

    #[cfg(target_os = "windows")]
    let raw = {
        use windows::core::PWSTR;
        use windows::Win32::System::SystemInformation::{
            ComputerNameDnsHostname, GetComputerNameExW,
        };
        let mut buf = [0u16; 256];
        let mut len = buf.len() as u32;
        if unsafe { GetComputerNameExW(ComputerNameDnsHostname, Some(PWSTR(buf.as_mut_ptr())), &mut len) }.is_ok()
            && len > 0
        {
            String::from_utf16_lossy(&buf[..len as usize])
        } else {
            std::env::var("COMPUTERNAME").ok()?
        }
    };

    #[cfg(not(any(unix, target_os = "windows")))]
    let raw = return None;

    let trimmed_local = if raw.len() >= 6 && raw[raw.len() - 6..].eq_ignore_ascii_case(".local") {
        &raw[..raw.len() - 6]
    } else {
        raw.as_str()
    };
    let clean: String = trimmed_local
        .chars()
        .filter(|c| !matches!(*c as u32, 0x00..=0x1f | 0x7f))
        .collect();
    let clean = clean.trim();
    if clean.is_empty() {
        None
    } else {
        Some(clean.chars().take(200).collect())
    }
}

fn os_release() -> String {
    #[cfg(unix)]
    {
        let mut uts: libc::utsname = unsafe { std::mem::zeroed() };
        if unsafe { libc::uname(&mut uts) } == 0 {
            unsafe { CStr::from_ptr(uts.release.as_ptr()) }
                .to_string_lossy()
                .chars()
                .take(200)
                .collect()
        } else {
            String::new()
        }
    }
    #[cfg(target_os = "windows")]
    {
        use windows::core::{HSTRING, PCWSTR};
        use windows::Win32::System::Registry::{
            RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_LOCAL_MACHINE, KEY_READ,
            REG_DWORD, REG_SZ, REG_VALUE_TYPE,
        };
        unsafe {
            let subkey = HSTRING::from("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion");
            let mut hkey = HKEY::default();
            if RegOpenKeyExW(HKEY_LOCAL_MACHINE, PCWSTR(subkey.as_ptr()), Some(0), KEY_READ, &mut hkey).is_ok() {
                let read_dword = |name: &str, default: u32| -> u32 {
                    let vn = HSTRING::from(name);
                    let mut val: u32 = 0;
                    let mut ty = REG_VALUE_TYPE::default();
                    let mut cb = std::mem::size_of::<u32>() as u32;
                    if RegQueryValueExW(
                        hkey,
                        PCWSTR(vn.as_ptr()),
                        None,
                        Some(&mut ty),
                        Some((&mut val as *mut u32).cast::<u8>()),
                        Some(&mut cb),
                    )
                    .is_ok()
                        && ty == REG_DWORD
                    {
                        val
                    } else {
                        default
                    }
                };
                let read_sz = |name: &str| -> String {
                    let vn = HSTRING::from(name);
                    let mut buf = [0u16; 128];
                    let mut ty = REG_VALUE_TYPE::default();
                    let mut cb = (buf.len() * 2) as u32;
                    if RegQueryValueExW(
                        hkey,
                        PCWSTR(vn.as_ptr()),
                        None,
                        Some(&mut ty),
                        Some(buf.as_mut_ptr().cast::<u8>()),
                        Some(&mut cb),
                    )
                    .is_ok()
                        && ty == REG_SZ
                        && cb >= 2
                    {
                        let len = (cb as usize / 2).min(buf.len());
                        let end = buf[..len].iter().position(|&c| c == 0).unwrap_or(len);
                        String::from_utf16_lossy(&buf[..end])
                    } else {
                        String::new()
                    }
                };
                let major = read_dword("CurrentMajorVersionNumber", 10);
                let minor = read_dword("CurrentMinorVersionNumber", 0);
                let build = read_sz("CurrentBuildNumber");
                let _ = RegCloseKey(hkey);
                if !build.is_empty() {
                    return format!("{major}.{minor}.{build}");
                }
            }
        }
        "10.0.0".to_owned()
    }
    #[cfg(not(any(unix, target_os = "windows")))]
    {
        String::new()
    }
}

fn is_valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_valid_base64(s: &str) -> bool {
    let mut eq_seen = 0usize;
    for b in s.bytes() {
        if b == b'=' {
            eq_seen += 1;
            if eq_seen > 2 {
                return false;
            }
        } else if eq_seen > 0 {
            return false;
        } else if !(b.is_ascii_alphanumeric() || b == b'+' || b == b'/') {
            return false;
        }
    }
    true
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
enum HelperMode {
    Session,
    Platform,
    PasteLease,
}

impl HelperMode {
    fn args(self) -> &'static [&'static str] {
        match self {
            HelperMode::Session => &[],
            HelperMode::Platform => &["--platform"],
            HelperMode::PasteLease => &["--paste-lease"],
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordTarget {
    pid: u32,
    window_id: u32,
    process_started_at: f64,
}

#[derive(Debug, Clone)]
enum ComputerUseCommand {
    Ready { channel: String },
    Spawn { process: String, mode: HelperMode },
    Stdin { process: String, data: String },
    StdinEnd { process: String },
    Kill { process: String },
    Record { request: String, command: RecordCommand, target: Option<RecordTarget> },
}

fn parse_command(value: &Value) -> Option<ComputerUseCommand> {
    let obj = value.as_object()?;
    match obj.get("op")?.as_str()? {
        "ready" => {
            let channel = obj.get("channel")?.as_str()?;
            if is_valid_id(channel) {
                Some(ComputerUseCommand::Ready { channel: channel.to_owned() })
            } else {
                None
            }
        }
        "spawn" => {
            let process = obj.get("process")?.as_str()?;
            if !is_valid_id(process) {
                return None;
            }
            let mode: HelperMode = serde_json::from_value(obj.get("mode")?.clone()).ok()?;
            Some(ComputerUseCommand::Spawn { process: process.to_owned(), mode })
        }
        "stdin" => {
            let process = obj.get("process")?.as_str()?;
            let data = obj.get("data")?.as_str()?;
            if is_valid_id(process) && is_valid_base64(data) {
                Some(ComputerUseCommand::Stdin { process: process.to_owned(), data: data.to_owned() })
            } else {
                None
            }
        }
        "stdin-end" => {
            let process = obj.get("process")?.as_str()?;
            if is_valid_id(process) {
                Some(ComputerUseCommand::StdinEnd { process: process.to_owned() })
            } else {
                None
            }
        }
        "kill" => {
            let process = obj.get("process")?.as_str()?;
            if is_valid_id(process) {
                Some(ComputerUseCommand::Kill { process: process.to_owned() })
            } else {
                None
            }
        }
        "record" => {
            let request = obj.get("request")?.as_str()?;
            if !is_valid_id(request) {
                return None;
            }
            let cmd_val = obj.get("command")?;
            let command: RecordCommand = serde_json::from_value(cmd_val.clone()).ok()?;
            let id = match &command {
                RecordCommand::Start { id, .. } | RecordCommand::Stop { id } | RecordCommand::Cancel { id } => id,
            };
            if id.is_empty() || id.len() > 128 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
                return None;
            }
            let target = match &command {
                RecordCommand::Start { .. } => {
                    let target: RecordTarget = serde_json::from_value(obj.get("target")?.clone()).ok()?;
                    if target.pid == 0
                        || target.pid > 0x7fff_ffff
                        || target.window_id == 0
                        || !target.process_started_at.is_finite()
                        || target.process_started_at <= 0.0
                    {
                        return None;
                    }
                    Some(target)
                }
                _ => {
                    if obj.get("target").is_some_and(|v| !v.is_null()) {
                        return None;
                    }
                    None
                }
            };
            Some(ComputerUseCommand::Record {
                request: request.to_owned(),
                command,
                target,
            })
        }
        _ => None,
    }
}

struct ManagedHostEntry {
    connection: ManagedConnection,
    cancel: CancellationToken,
}

pub struct ComputerUseHost {
    helper: HelperConfig,
    log: Logger,
    client: reqwest::Client,
    managed: Mutex<HashMap<String, ManagedHostEntry>>,
    logged_legacy: Arc<Mutex<HashSet<String>>>,
    releasing: Arc<Mutex<Vec<tokio::task::JoinHandle<()>>>>,
    stopped: Mutex<bool>,
}

impl ComputerUseHost {
    pub fn new(desktop_env: &DesktopEnv, log: Logger) -> Arc<Self> {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("reqwest client");
        Arc::new(Self {
            helper: HelperConfig::resolve(desktop_env),
            log,
            client,
            managed: Mutex::new(HashMap::new()),
            logged_legacy: Arc::new(Mutex::new(HashSet::new())),
            releasing: Arc::new(Mutex::new(Vec::new())),
            stopped: Mutex::new(false),
        })
    }

    pub fn console_environment(&self) -> Vec<(String, String)> {
        self.helper.console_environment()
    }

    pub fn sync(self: &Arc<Self>, connections: &[ManagedConnection]) {
        if *self.stopped.lock() {
            return;
        }
        let mut next: HashMap<String, ManagedConnection> = connections
            .iter()
            .filter(|c| is_loopback_console_origin(&c.origin))
            .map(|c| (c.key.clone(), c.clone()))
            .collect();

        let mut managed = self.managed.lock();
        let keys: Vec<String> = managed.keys().cloned().collect();
        for key in keys {
            if let Some(arriving) = next.get(&key) {
                if managed.get(&key).is_some_and(|entry| &entry.connection == arriving) {
                    next.remove(&key);
                    continue;
                }
            }
            if let Some(entry) = managed.remove(&key) {
                entry.cancel.cancel();
            }
        }

        for (key, connection) in next {
            let cancel = CancellationToken::new();
            managed.insert(
                key,
                ManagedHostEntry {
                    connection: connection.clone(),
                    cancel: cancel.clone(),
                },
            );
            let host = self.clone();
            tokio::spawn(async move {
                host.connect_loop(connection, cancel).await;
            });
        }
    }

    pub async fn stop(&self) {
        *self.stopped.lock() = true;
        let cancels: Vec<CancellationToken> = {
            let mut managed = self.managed.lock();
            managed.drain().map(|(_, e)| e.cancel).collect()
        };
        for cancel in cancels {
            cancel.cancel();
        }
        let handles: Vec<_> = {
            let mut releasing = self.releasing.lock();
            releasing.drain(..).collect()
        };
        for handle in handles {
            let _ = handle.await;
        }
    }

    async fn connect_loop(self: Arc<Self>, connection: ManagedConnection, lifetime: CancellationToken) {
        let mut failures: u32 = 0;
        let mut legacy_failures: u32 = 0;
        while !lifetime.is_cancelled() {
            let outcome = self.run_channel_active(&connection, lifetime.clone()).await;
            if lifetime.is_cancelled() {
                break;
            }
            if outcome.legacy {
                let mut logged = self.logged_legacy.lock();
                if logged.insert(connection.key.clone()) {
                    self.log.info(format!(
                        "computer use relay unavailable on an older {} Console",
                        connection.access_path
                    ));
                }
            }
            if outcome.healthy {
                failures = 0;
            }
            if !outcome.legacy {
                legacy_failures = 0;
            }
            let delay_ms = if outcome.legacy {
                let exp = legacy_failures.min(4);
                legacy_failures = legacy_failures.saturating_add(1);
                (30_000u64 << exp).min(300_000)
            } else {
                let exp = failures.min(5);
                failures = failures.saturating_add(1);
                (1_000u64 << exp).min(30_000)
            };
            tokio::select! {
                _ = lifetime.cancelled() => break,
                _ = tokio::time::sleep(Duration::from_millis(delay_ms)) => {}
            }
        }
    }
}

struct ChannelOutcome {
    legacy: bool,
    healthy: bool,
}

fn find_sse_separator(buf: &str) -> Option<(usize, usize)> {
    let bytes = buf.as_bytes();
    let mut i = 0;
    while i + 1 < bytes.len() {
        if bytes[i] == b'\n' && bytes[i + 1] == b'\n' {
            return Some((i, i + 2));
        }
        if i + 3 < bytes.len()
            && bytes[i] == b'\r'
            && bytes[i + 1] == b'\n'
            && bytes[i + 2] == b'\r'
            && bytes[i + 3] == b'\n'
        {
            return Some((i, i + 4));
        }
        i += 1;
    }
    None
}

fn parse_sse_frame(frame: &str) -> Option<(String, Value)> {
    let mut event = "message".to_owned();
    let mut data_lines: Vec<&str> = Vec::new();
    for line in frame.split('\n').map(|l| l.trim_end_matches('\r')) {
        if let Some(rest) = line.strip_prefix("event:") {
            event = rest.trim().to_owned();
        } else if let Some(rest) = line.strip_prefix("data:") {
            data_lines.push(rest.trim_start());
        }
    }
    if data_lines.is_empty() {
        return None;
    }
    let payload: Value = serde_json::from_str(&data_lines.join("\n")).ok()?;
    Some((event, payload))
}

struct RunningChild {
    stdin_tx: mpsc::UnboundedSender<StdinMsg>,
    kill_notify: Arc<Notify>,
}

enum StdinMsg {
    Bytes(Vec<u8>),
    End,
}

struct FramePipe {
    req_tx: mpsc::Sender<oneshot::Sender<Result<Vec<u8>, &'static str>>>,
    cancel: CancellationToken,
}

impl FramePipe {
    fn spawn(executable: &Path, env: &[(String, String)], target: RecordTarget) -> Result<Self, &'static str> {
        let mut cmd = Command::new(executable);
        cmd.args(HelperMode::Platform.args())
            .env_clear()
            .envs(env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        let mut child = cmd.spawn().map_err(|_| "record_capture_failed")?;
        let mut stdin = child.stdin.take().ok_or("record_capture_failed")?;
        let mut stdout = child.stdout.take().ok_or("record_capture_failed")?;

        let body = serde_json::to_vec(&json!({
            "version": 1,
            "method": "recordWindow",
            "params": {
                "pid": target.pid,
                "windowId": target.window_id,
                "processStartedAt": target.process_started_at,
            }
        }))
        .map_err(|_| "record_capture_failed")?;
        let mut request = Vec::with_capacity(8 + body.len());
        request.extend_from_slice(format!("{:08}", body.len()).as_bytes());
        request.extend_from_slice(&body);

        let (req_tx, mut req_rx) = mpsc::channel::<oneshot::Sender<Result<Vec<u8>, &'static str>>>(2);
        let cancel = CancellationToken::new();
        let worker_cancel = cancel.clone();

        tokio::spawn(async move {
            let mut buf = Vec::new();
            let mut tmp = [0u8; 64 * 1024];
            loop {
                let reply_tx = tokio::select! {
                    _ = worker_cancel.cancelled() => break,
                    req = req_rx.recv() => match req {
                        Some(tx) => tx,
                        None => break,
                    }
                };
                let capture_res = tokio::time::timeout(Duration::from_millis(5_000), async {
                    stdin.write_all(&request).await.map_err(|_| "record_capture_failed")?;
                    stdin.flush().await.map_err(|_| "record_capture_failed")?;
                    buf.clear();
                    loop {
                        let n = stdout.read(&mut tmp).await.map_err(|_| "record_capture_failed")?;
                        if n == 0 {
                            return Err("record_capture_failed");
                        }
                        if buf.len() + n > RELAY_MAX_BYTES {
                            return Err("record_capture_failed");
                        }
                        let prev_len = buf.len();
                        buf.extend_from_slice(&tmp[..n]);
                        if let Some(rel_pos) = tmp[..n].iter().position(|&b| b == b'\n') {
                            let pos = prev_len + rel_pos;
                            if pos != buf.len() - 1 {
                                return Err("record_capture_failed");
                            }
                            let parsed: Value = serde_json::from_slice(&buf).map_err(|_| "record_capture_failed")?;
                            if parsed.get("version").and_then(Value::as_u64) != Some(1)
                                || parsed.get("ok").and_then(Value::as_bool) != Some(true)
                            {
                                return Err("record_capture_failed");
                            }
                            let result = parsed.get("result").and_then(Value::as_object).ok_or("record_capture_failed")?;
                            if result.get("mime").and_then(Value::as_str) != Some("image/png") {
                                return Err("record_capture_failed");
                            }
                            let b64 = result.get("data").and_then(Value::as_str).ok_or("record_capture_failed")?;
                            return base64::engine::general_purpose::STANDARD
                                .decode(b64)
                                .map_err(|_| "record_capture_failed");
                        }
                    }
                })
                .await
                .unwrap_or(Err("record_capture_failed"));

                let ok = capture_res.is_ok();
                let _ = reply_tx.send(capture_res);
                if !ok {
                    break;
                }
            }
            let _ = child.start_kill();
        });

        Ok(Self { req_tx, cancel })
    }

    async fn capture(&self) -> Result<Vec<u8>, &'static str> {
        let (tx, rx) = oneshot::channel();
        self.req_tx.send(tx).await.map_err(|_| "record_capture_failed")?;
        rx.await.map_err(|_| "record_capture_failed")?
    }

    fn close(&self) {
        self.cancel.cancel();
    }
}

struct ChannelInner {
    ready: bool,
    live_since: Option<Instant>,
    before_hello: Vec<ComputerUseCommand>,
    before_hello_chars: usize,
    children: HashMap<String, RunningChild>,
    frames: Option<Arc<FramePipe>>,
}

struct SerialSender {
    tx: mpsc::UnboundedSender<SenderMsg>,
    queued_bytes: Arc<Mutex<usize>>,
    queued_count: Arc<Mutex<usize>>,
    cancel: CancellationToken,
}

enum SenderMsg {
    Hello { body: String, done: oneshot::Sender<bool> },
    Event { json: String, sent: Option<oneshot::Sender<()>> },
}

impl SerialSender {
    fn start(
        channel_id: String,
        connection: ManagedConnection,
        client: reqwest::Client,
        cancel: CancellationToken,
    ) -> Self {
        let envelope_size = format!("{{\"channel\":\"{channel_id}\",\"events\":[]}}").len();
        let queued_bytes = Arc::new(Mutex::new(envelope_size));
        let queued_count = Arc::new(Mutex::new(0usize));
        let (tx, mut rx) = mpsc::unbounded_channel::<SenderMsg>();

        let q_bytes = queued_bytes.clone();
        let q_count = queued_count.clone();
        let w_cancel = cancel.clone();
        let relay_url = format!("{}{}", connection.origin, RELAY_PATH);

        tokio::spawn(async move {
            let mut pending: Vec<(String, Option<oneshot::Sender<()>>)> = Vec::new();
            let mut hello_sent = false;
            loop {
                let first = tokio::select! {
                    _ = w_cancel.cancelled() => break,
                    msg = rx.recv() => match msg {
                        Some(m) => m,
                        None => break,
                    }
                };
                match first {
                    SenderMsg::Hello { body, done } => {
                        let ok = post_relay(&client, &relay_url, &connection, body, &w_cancel).await;
                        let _ = done.send(ok);
                        if !ok {
                            w_cancel.cancel();
                            break;
                        }
                        hello_sent = true;
                    }
                    SenderMsg::Event { json, sent } => {
                        pending.push((json, sent));
                    }
                }
                if !hello_sent {
                    continue;
                }
                while let Ok(msg) = rx.try_recv() {
                    match msg {
                        SenderMsg::Event { json, sent } => pending.push((json, sent)),
                        SenderMsg::Hello { done, .. } => {
                            let _ = done.send(false);
                        }
                    }
                }
                if pending.is_empty() {
                    continue;
                }
                let batch = std::mem::take(&mut pending);
                *q_bytes.lock() = envelope_size;
                *q_count.lock() = 0;

                let mut body = String::with_capacity(envelope_size + batch.len() * 64);
                body.push_str("{\"channel\":\"");
                body.push_str(&channel_id);
                body.push_str("\",\"events\":[");
                for (i, (ev, _)) in batch.iter().enumerate() {
                    if i > 0 {
                        body.push(',');
                    }
                    body.push_str(ev);
                }
                body.push_str("]}");

                if !post_relay(&client, &relay_url, &connection, body, &w_cancel).await {
                    w_cancel.cancel();
                    break;
                }
                for (_, sent) in batch {
                    if let Some(tx) = sent {
                        let _ = tx.send(());
                    }
                }
            }
        });

        Self {
            tx,
            queued_bytes,
            queued_count,
            cancel,
        }
    }

    async fn send_hello(&self, body: String) -> bool {
        let (tx, rx) = oneshot::channel();
        if self.tx.send(SenderMsg::Hello { body, done: tx }).is_err() {
            return false;
        }
        rx.await.unwrap_or(false)
    }

    fn enqueue(&self, event: Value, sent: Option<oneshot::Sender<()>>) {
        if self.cancel.is_cancelled() {
            return;
        }
        let json = event.to_string();
        let mut bytes = self.queued_bytes.lock();
        let mut count = self.queued_count.lock();
        let extra = json.len() + usize::from(*count > 0);
        if *bytes + extra > RELAY_MAX_BYTES || *count >= MAX_QUEUED_EVENTS {
            drop(bytes);
            drop(count);
            self.cancel.cancel();
            return;
        }
        *bytes += extra;
        *count += 1;
        drop(bytes);
        drop(count);
        let _ = self.tx.send(SenderMsg::Event { json, sent });
    }
}

async fn post_relay(
    client: &reqwest::Client,
    url: &str,
    connection: &ManagedConnection,
    body: String,
    cancel: &CancellationToken,
) -> bool {
    let req = client
        .post(url)
        .header("Content-Type", "application/json")
        .header("Origin", &connection.origin)
        .header("Authorization", format!("Bearer {}", connection.token))
        .header(OWNER_HEADER, &connection.owner_id)
        .body(body);
    let fut = tokio::time::timeout(Duration::from_millis(POST_TIMEOUT_MS), req.send());
    let res = tokio::select! {
        _ = cancel.cancelled() => return false,
        r = fut => r,
    };
    match res {
        Ok(Ok(resp)) => resp.status().is_success(),
        _ => false,
    }
}

// Replace ChannelState methods to use SerialSender cleanly.
struct ActiveChannel {
    channel_id: String,
    connection: ManagedConnection,
    helper: HelperConfig,
    cancel: CancellationToken,
    releasing: Arc<Mutex<Vec<tokio::task::JoinHandle<()>>>>,
    can_record: bool,
    recorder: Recorder,
    sender: SerialSender,
    inner: Mutex<ChannelInner>,
}

impl ActiveChannel {
    fn new(
        channel_id: String,
        connection: ManagedConnection,
        helper: HelperConfig,
        client: reqwest::Client,
        cancel: CancellationToken,
        releasing: Arc<Mutex<Vec<tokio::task::JoinHandle<()>>>>,
        can_record: bool,
    ) -> Arc<Self> {
        let sender = SerialSender::start(channel_id.clone(), connection.clone(), client, cancel.clone());
        Arc::new(Self {
            channel_id,
            connection,
            helper,
            cancel,
            releasing,
            can_record,
            recorder: Recorder::new(),
            sender,
            inner: Mutex::new(ChannelInner {
                ready: false,
                live_since: None,
                before_hello: Vec::new(),
                before_hello_chars: 0,
                children: HashMap::new(),
                frames: None,
            }),
        })
    }

    async fn on_frame(self: &Arc<Self>, frame: &str) -> bool {
        let Some((event, payload)) = parse_sse_frame(frame) else { return true };
        if event != SSE_EVENT_NAME {
            return true;
        }
        let Some(command) = parse_command(&payload) else { return true };

        match command {
            ComputerUseCommand::Ready { channel } => {
                {
                    let mut inner = self.inner.lock();
                    if inner.ready || channel != self.channel_id {
                        return false;
                    }
                    inner.ready = true;
                }
                let mut hello = json!({
                    "relayVersion": RELAY_VERSION,
                    "platform": current_platform(),
                    "osRelease": os_release(),
                    "hostLabel": host_label(),
                    "accessPath": self.connection.access_path,
                    "helper": {
                        "available": self.helper.executable.is_some(),
                        "platformVersion": self.helper.platform_version,
                    }
                });
                if self.can_record {
                    hello["recording"] = json!(true);
                }
                let body = json!({ "channel": self.channel_id, "hello": hello }).to_string();
                let this = self.clone();
                tokio::spawn(async move {
                    if !this.sender.send_hello(body).await || this.cancel.is_cancelled() {
                        return;
                    }
                    let queued = {
                        let mut inner = this.inner.lock();
                        inner.live_since = Some(Instant::now());
                        std::mem::take(&mut inner.before_hello)
                    };
                    for cmd in queued {
                        if this.cancel.is_cancelled() {
                            break;
                        }
                        this.handle_command(cmd);
                    }
                });
                true
            }
            other => {
                let should_execute_now = {
                    let mut inner = self.inner.lock();
                    if !inner.ready {
                        return false;
                    }
                    if inner.live_since.is_none() {
                        inner.before_hello_chars += frame.len();
                        if inner.before_hello_chars > RELAY_MAX_BYTES
                            || inner.before_hello.len() >= MAX_QUEUED_EVENTS
                        {
                            return false;
                        }
                        inner.before_hello.push(other.clone());
                        false
                    } else {
                        true
                    }
                };
                if should_execute_now {
                    self.handle_command(other);
                }
                true
            }
        }
    }

    fn handle_command(self: &Arc<Self>, command: ComputerUseCommand) {
        match command {
            ComputerUseCommand::Ready { .. } => {}
            ComputerUseCommand::Spawn { process, mode } => self.start_helper(process, mode),
            ComputerUseCommand::Kill { process } => {
                if let Some(running) = self.inner.lock().children.get(&process) {
                    running.kill_notify.notify_one();
                }
            }
            ComputerUseCommand::StdinEnd { process } => {
                if let Some(running) = self.inner.lock().children.get(&process) {
                    let _ = running.stdin_tx.send(StdinMsg::End);
                }
            }
            ComputerUseCommand::Stdin { process, data } => {
                let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&data) else { return };
                if let Some(running) = self.inner.lock().children.get(&process) {
                    let _ = running.stdin_tx.send(StdinMsg::Bytes(bytes));
                }
            }
            ComputerUseCommand::Record { request, command, target } => {
                let this = self.clone();
                tokio::spawn(async move {
                    this.handle_record(request, command, target).await;
                });
            }
        }
    }

    fn start_helper(self: &Arc<Self>, id: String, mode: HelperMode) {
        let executable = {
            let inner = self.inner.lock();
            if inner.children.contains_key(&id) {
                return;
            }
            let total = inner.children.len() + usize::from(inner.frames.is_some());
            if total >= MAX_PROCESSES {
                self.sender.enqueue(json!({ "op": "error", "process": id, "reason": "too_many_processes" }), None);
                return;
            }
            match &self.helper.executable {
                Some(exe) => exe.clone(),
                None => {
                    self.sender.enqueue(json!({ "op": "error", "process": id, "reason": "helper_missing" }), None);
                    return;
                }
            }
        };

        let mut cmd = Command::new(&executable);
        cmd.args(mode.args())
            .env_clear()
            .envs(self.helper.env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(_) => {
                self.sender.enqueue(json!({ "op": "error", "process": id, "reason": "spawn_failed" }), None);
                return;
            }
        };

        let stdin = match child.stdin.take() {
            Some(s) => s,
            None => {
                let _ = child.start_kill();
                self.sender.enqueue(json!({ "op": "error", "process": id, "reason": "spawn_failed" }), None);
                return;
            }
        };
        let stdout = match child.stdout.take() {
            Some(s) => s,
            None => {
                let _ = child.start_kill();
                self.sender.enqueue(json!({ "op": "error", "process": id, "reason": "spawn_failed" }), None);
                return;
            }
        };

        let (stdin_tx, stdin_rx) = mpsc::unbounded_channel();
        let kill_notify = Arc::new(Notify::new());
        {
            let mut inner = self.inner.lock();
            inner.children.insert(
                id.clone(),
                RunningChild {
                    stdin_tx,
                    kill_notify: kill_notify.clone(),
                },
            );
        }
        self.sender.enqueue(json!({ "op": "spawned", "process": id }), None);

        let this = self.clone();
        tokio::spawn(async move {
            this.drive_child(id, mode, child, stdin, stdout, stdin_rx, kill_notify).await;
        });
    }

    async fn drive_child(
        self: Arc<Self>,
        id: String,
        mode: HelperMode,
        mut child: Child,
        mut stdin: ChildStdin,
        mut stdout: tokio::process::ChildStdout,
        mut stdin_rx: mpsc::UnboundedReceiver<StdinMsg>,
        kill_notify: Arc<Notify>,
    ) {
        let child_cancel = self.cancel.child_token();
        let stdin_cancel = child_cancel.clone();
        let stdin_task = tokio::spawn(async move {
            loop {
                let msg = tokio::select! {
                    _ = stdin_cancel.cancelled() => break,
                    m = stdin_rx.recv() => match m {
                        Some(m) => m,
                        None => break,
                    }
                };
                match msg {
                    StdinMsg::Bytes(bytes) => {
                        if stdin.write_all(&bytes).await.is_err() {
                            break;
                        }
                        let _ = stdin.flush().await;
                    }
                    StdinMsg::End => {
                        let _ = stdin.shutdown().await;
                        break;
                    }
                }
            }
            drop(stdin);
        });

        let this_out = self.clone();
        let id_out = id.clone();
        let out_cancel = child_cancel.clone();
        let stdout_task = tokio::spawn(async move {
            let mut buf = vec![0u8; STDOUT_CHUNK_BYTES];
            loop {
                let n = tokio::select! {
                    _ = out_cancel.cancelled() => break,
                    r = stdout.read(&mut buf) => match r {
                        Ok(0) | Err(_) => break,
                        Ok(n) => n,
                    }
                };
                // Backpressure per child: await relay POST completion before reading next chunk.
                let encoded = base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
                let (ack_tx, ack_rx) = oneshot::channel();
                this_out.sender.enqueue(
                    json!({ "op": "stdout", "process": id_out, "data": encoded }),
                    Some(ack_tx),
                );
                tokio::select! {
                    _ = out_cancel.cancelled() => break,
                    _ = ack_rx => {}
                }
            }
            // If paste-lease is releasing, drain stdout so the helper can exit cleanly.
            if mode == HelperMode::PasteLease {
                let mut drain = [0u8; 4096];
                while matches!(stdout.read(&mut drain).await, Ok(n) if n > 0) {}
            }
        });

        let exit_code: Option<i32> = tokio::select! {
            status = child.wait() => {
                child_cancel.cancel();
                let _ = stdout_task.await;
                let _ = stdin_task.await;
                status.ok().and_then(|s| s.code())
            }
            _ = kill_notify.notified() => {
                child_cancel.cancel();
                let _ = child.start_kill();
                let status = child.wait().await;
                let _ = stdout_task.await;
                let _ = stdin_task.await;
                status.ok().and_then(|s| s.code())
            }
            _ = self.cancel.cancelled() => {
                child_cancel.cancel();
                if mode == HelperMode::PasteLease {
                    // Closing stdin ends the paste lease; wait up to 3s for helper to restore clipboard.
                    let handle = tokio::spawn(async move {
                        let _ = stdin_task.await;
                        let wait = tokio::time::timeout(Duration::from_millis(PASTE_LEASE_RELEASE_MS), child.wait()).await;
                        if wait.is_err() {
                            let _ = child.start_kill();
                            let _ = child.wait().await;
                        }
                        stdout_task.abort();
                    });
                    self.releasing.lock().push(handle);
                } else {
                    let _ = child.start_kill();
                    let _ = child.wait().await;
                    stdin_task.abort();
                    stdout_task.abort();
                }
                None
            }
        };

        let removed = self.inner.lock().children.remove(&id).is_some();
        if removed && !self.cancel.is_cancelled() {
            self.sender.enqueue(json!({ "op": "exit", "process": id, "code": exit_code }), None);
        }
    }

    async fn handle_record(self: &Arc<Self>, request: String, command: RecordCommand, target: Option<RecordTarget>) {
        if !self.can_record {
            self.sender.enqueue(json!({ "op": "record", "request": request, "error": "record_unavailable" }), None);
            return;
        }
        let this_cap = self.clone();
        let target_cap = target.clone();
        let capture: Option<CaptureFn> = if matches!(command, RecordCommand::Start { .. }) {
            Some(Arc::new(move || {
                let this = this_cap.clone();
                let target = target_cap.clone();
                Box::pin(async move {
                    if this.cancel.is_cancelled() {
                        return Err("record_cancelled");
                    }
                    let pipe = {
                        let mut inner = this.inner.lock();
                        if let Some(existing) = &inner.frames {
                            existing.clone()
                        } else {
                            let Some(target) = target else { return Err("record_no_target") };
                            let Some(exe) = &this.helper.executable else { return Err("record_no_target") };
                            if inner.children.len() >= MAX_PROCESSES {
                                return Err("record_busy");
                            }
                            let pipe = Arc::new(FramePipe::spawn(exe, &this.helper.env, target)?);
                            inner.frames = Some(pipe.clone());
                            pipe
                        }
                    };
                    pipe.capture().await
                })
            }))
        } else {
            None
        };

        let this_end = self.clone();
        let on_end: Option<EndFn> = Some(Arc::new(move || {
            if let Some(pipe) = this_end.inner.lock().frames.take() {
                pipe.close();
            }
        }));

        match self.recorder.run(command, capture, on_end).await {
            Ok(reply) => {
                self.sender.enqueue(json!({ "op": "record", "request": request, "reply": reply }), None);
            }
            Err(code) => {
                self.sender.enqueue(json!({ "op": "record", "request": request, "error": code }), None);
            }
        }
    }

    async fn cleanup(&self) -> bool {
        self.recorder.dispose();
        let (frames, live_since) = {
            let mut inner = self.inner.lock();
            inner.before_hello.clear();
            (inner.frames.take(), inner.live_since)
        };
        if let Some(pipe) = frames {
            pipe.close();
        }
        live_since.is_some_and(|t| t.elapsed() >= Duration::from_millis(HEARTBEAT_MS))
    }
}

// Connect `ChannelState` removal: wire `run_channel` directly to `ActiveChannel`.
impl ComputerUseHost {
    async fn run_channel_active(&self, connection: &ManagedConnection, lifetime: CancellationToken) -> ChannelOutcome {
        let channel_id = Uuid::new_v4().to_string();
        let cancel = CancellationToken::new();
        let cancel_on_lifetime = cancel.clone();
        let lifetime_guard = tokio::spawn(async move {
            lifetime.cancelled().await;
            cancel_on_lifetime.cancel();
        });

        let can_record = self.helper.platform_version == Some(1) && self.helper.executable.is_some();
        let active = ActiveChannel::new(
            channel_id.clone(),
            connection.clone(),
            self.helper.clone(),
            self.client.clone(),
            cancel.clone(),
            self.releasing.clone(),
            can_record,
        );

        let events_url = format!("{}{}?channel={}", connection.origin, EVENTS_PATH, channel_id);
        let req = self
            .client
            .get(&events_url)
            .header("Authorization", format!("Bearer {}", connection.token))
            .header(OWNER_HEADER, &connection.owner_id)
            .header("Accept", "text/event-stream")
            .header("Origin", &connection.origin);

        let mut legacy = false;
        let response_res = tokio::select! {
            _ = cancel.cancelled() => Err(None),
            res = req.send() => res.map_err(Some),
        };

        if let Ok(response) = response_res {
            legacy = response.status().as_u16() == 404;
            let is_sse = response.status().is_success()
                && response
                    .headers()
                    .get("content-type")
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(|ct| ct.starts_with("text/event-stream"));
            if is_sse {
                let mut stream = response.bytes_stream();
                let mut buffer = String::new();
                let mut decoder = crate::core::utf8::Utf8Stream::default();
                let watchdog_dur = Duration::from_millis(3 * HEARTBEAT_MS);

                loop {
                    let next_chunk = tokio::select! {
                        _ = cancel.cancelled() => break,
                        _ = tokio::time::sleep(watchdog_dur) => {
                            cancel.cancel();
                            break;
                        }
                        chunk = stream.next() => chunk,
                    };
                    let Some(Ok(bytes)) = next_chunk else { break };
                    if bytes.is_empty() {
                        continue;
                    }
                    buffer.push_str(&decoder.push(&bytes));
                    if buffer.len() > RELAY_MAX_BYTES {
                        cancel.cancel();
                        break;
                    }
                    while let Some(sep) = find_sse_separator(&buffer) {
                        let frame = buffer[..sep.0].to_owned();
                        buffer.drain(..sep.1);
                        if !active.on_frame(&frame).await {
                            cancel.cancel();
                            break;
                        }
                    }
                }
            }
        }

        cancel.cancel();
        lifetime_guard.abort();
        let healthy = active.cleanup().await;
        ChannelOutcome { legacy, healthy }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_loopback_origins() {
        assert!(is_loopback_console_origin("http://127.0.0.1:4312"));
        assert!(is_loopback_console_origin("http://[::1]:4312"));
        assert!(!is_loopback_console_origin("https://127.0.0.1:4312"));
        assert!(!is_loopback_console_origin("http://127.0.0.1"));
        assert!(!is_loopback_console_origin("http://127.0.0.1:4312/path"));
        assert!(!is_loopback_console_origin("http://example.com:4312"));
    }

    #[test]
    fn parses_sse_and_commands() {
        let frame = "event: desktop:computer-use\ndata: {\"op\":\"spawn\",\"process\":\"p1\",\"mode\":\"session\"}";
        let (event, payload) = parse_sse_frame(frame).unwrap();
        assert_eq!(event, SSE_EVENT_NAME);
        assert!(matches!(
            parse_command(&payload),
            Some(ComputerUseCommand::Spawn { process, mode: HelperMode::Session }) if process == "p1"
        ));
    }
}
