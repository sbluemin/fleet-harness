//! Fleet Chrome Native Messaging host and managed-Console SSE/POST connector.
//! Ports runtime/fleet-desktop/src/fleet-chrome/host.ts and fleet-chrome-connection.ts.
//!
//! Safety invariant: NEVER overwrite a Chrome NativeMessagingHosts manifest registered by
//! another app (e.g. shipped Electron Fleet Console). Existing manifests are inspected read-only.

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use futures_util::StreamExt;
use parking_lot::Mutex;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader},
    sync::{mpsc, oneshot},
};
#[cfg(unix)]
use tokio::net::UnixListener;
#[cfg(target_os = "windows")]
use tokio::net::windows::named_pipe::ServerOptions;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::core::{env::DesktopEnv, log::Logger, types::ManagedConnection};

use super::computer_use::is_loopback_console_origin;

pub const FLEET_CHROME_EXTENSION_ID: &str = "mhkjolejfhlbpieojpmfmegjmieaoedk";
pub const FLEET_CHROME_AVAILABLE_VERSION: &str = "0.1.8";
pub const FLEET_CHROME_HOST_NAME_PROD: &str = "com.dotobokuri.fleet.chrome";
pub const FLEET_CHROME_HOST_NAME_DEV: &str = "com.dotobokuri.fleet.chrome.dev";
pub const FLEET_CHROME_ORIGIN: &str = "chrome-extension://mhkjolejfhlbpieojpmfmegjmieaoedk/";
pub const FLEET_CHROME_PATH: &str = "/api/v1/desktop/fleet-chrome";
pub const FLEET_CHROME_LIMIT: usize = 8 * 1024 * 1024;

const OWNER_HEADER: &str = "x-fleet-browser-owner";
const AUTH_TIMEOUT_MS: u64 = 3_000;
const DEFAULT_REQUEST_TIMEOUT_MS: u64 = 30_000;
const MAX_LINE_BYTES: usize = FLEET_CHROME_LIMIT + 1024;
const MAX_STATUS_TEXT_LEN: usize = 256;
const MAX_CONNECTIONS: usize = 8;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FleetChromeStatus {
    pub installed: bool,
    pub connected: bool,
    pub version: Option<String>,
    pub available_version: String,
    pub platform: &'static str,
    pub error: Option<String>,
    pub active_group: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FleetChromeCommand {
    pub action: String,
    pub input: serde_json::Map<String, Value>,
    pub owner: String,
    pub participant: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub restrict_to_group: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FleetChromeResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl FleetChromeResult {
    fn ok(value: Value) -> Self {
        Self { value: Some(value), error: None }
    }
    fn err(code: impl Into<String>) -> Self {
        Self { value: None, error: Some(code.into()) }
    }
}

pub fn supports_chrome_preview(version: Option<&str>) -> bool {
    let Some(v) = version else { return false };
    let parts: Vec<&str> = v.split('.').collect();
    if parts.is_empty() || parts.len() > 4 {
        return false;
    }
    let mut nums = [0u32; 4];
    for (i, p) in parts.iter().enumerate() {
        if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
        let Ok(n) = p.parse::<u32>() else { return false };
        nums[i] = n;
    }
    nums[0] > 0 || nums[1] > 1 || (nums[1] == 1 && nums[2] >= 2)
}

fn clamp_status_text(value: Option<&Value>) -> Option<String> {
    let s = value?.as_str()?;
    Some(s.chars().take(MAX_STATUS_TEXT_LEN).collect())
}

#[cfg(unix)]
fn escape_sh(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

#[cfg(target_os = "windows")]
fn escape_cmd(value: &str) -> String {
    format!("\"{}\"", value.replace('%', "%%").replace('"', "\"\""))
}

#[cfg(target_os = "windows")]
fn normalize_win_path(path: &Path) -> PathBuf {
    PathBuf::from(path.to_string_lossy().replace('/', "\\"))
}

fn safe_token_equals(expected: &str, received: &str) -> bool {
    let a = expected.as_bytes();
    let b = received.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn compute_ipc_path(install_dir: &Path, channel: &str) -> PathBuf {
    let mut hasher = Sha256::new();
    hasher.update(format!("{}:{channel}", install_dir.display()).as_bytes());
    let digest = hex::encode(hasher.finalize());
    #[cfg(target_os = "windows")]
    {
        return PathBuf::from(format!(r"\\.\pipe\fleet-chrome-{channel}-{}", &digest[..12]));
    }
    #[cfg(not(target_os = "windows"))]
    {
        let preferred = install_dir.join("host.sock");
        if preferred.to_string_lossy().len() < 100 {
            return preferred;
        }
        let short = std::env::temp_dir().join(format!("fc-{channel}-{}.sock", &digest[..12]));
        if short.to_string_lossy().len() < 100 {
            short
        } else {
            PathBuf::from(format!("/tmp/fc-{}.sock", Uuid::new_v4()))
        }
    }
}

fn resolve_node_path(env: &DesktopEnv) -> PathBuf {
    if let Ok(explicit) = std::env::var("FLEET_CONSOLE_NODE_PATH") {
        let p = PathBuf::from(explicit.trim());
        if p.is_absolute() && p.is_file() {
            return p;
        }
    }
    #[cfg(target_os = "windows")]
    {
        let managed = env.runtime_root.join("node").join("node.exe");
        if managed.is_file() {
            return normalize_win_path(&managed);
        }
        for candidate in [r"C:\dev\node\node.exe", r"C:\Program Files\nodejs\node.exe"] {
            let p = PathBuf::from(candidate);
            if p.is_file() {
                return p;
            }
        }
        normalize_win_path(&managed)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let managed = env.runtime_root.join("node/bin/node");
        if managed.is_file() {
            return managed;
        }
        for candidate in ["/opt/homebrew/bin/node", "/usr/local/bin/node"] {
            let p = PathBuf::from(candidate);
            if p.is_file() {
                return p;
            }
        }
        managed
    }
}

fn copy_tree(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    #[cfg(unix)]
    let _ = fs::set_permissions(dst, fs::Permissions::from_mode(0o700));
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        let ty = entry.file_type()?;
        if ty.is_dir() {
            copy_tree(&src_path, &dst_path)?;
        } else if ty.is_file() {
            fs::copy(&src_path, &dst_path)?;
            #[cfg(unix)]
            let _ = fs::set_permissions(&dst_path, fs::Permissions::from_mode(0o644));
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn windows_nmh_reg_subkey(host_name: &str) -> String {
    format!(r"Software\Google\Chrome\NativeMessagingHosts\{host_name}")
}

#[cfg(target_os = "windows")]
fn read_windows_nmh_registry(host_name: &str) -> Option<String> {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
        REG_EXPAND_SZ, REG_SZ, REG_VALUE_TYPE,
    };
    unsafe {
        let subkey = HSTRING::from(windows_nmh_reg_subkey(host_name));
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(HKEY_CURRENT_USER, PCWSTR(subkey.as_ptr()), Some(0), KEY_READ, &mut hkey).is_err() {
            return None;
        }
        let mut buf = [0u16; 1024];
        let mut ty = REG_VALUE_TYPE::default();
        let mut cb = (buf.len() * 2) as u32;
        let ok = RegQueryValueExW(
            hkey,
            PCWSTR::null(),
            None,
            Some(&mut ty),
            Some(buf.as_mut_ptr().cast::<u8>()),
            Some(&mut cb),
        )
        .is_ok();
        let _ = RegCloseKey(hkey);
        if ok && (ty == REG_SZ || ty == REG_EXPAND_SZ) && cb >= 2 {
            let len = (cb as usize / 2).min(buf.len());
            let end = buf[..len].iter().position(|&c| c == 0).unwrap_or(len);
            let s = String::from_utf16_lossy(&buf[..end]).trim().to_owned();
            if !s.is_empty() {
                return Some(s);
            }
        }
        None
    }
}

#[cfg(target_os = "windows")]
fn write_windows_nmh_registry(host_name: &str, manifest_path: &Path) -> Result<(), ()> {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_WRITE,
        REG_OPTION_NON_VOLATILE, REG_SZ,
    };
    unsafe {
        let subkey = HSTRING::from(windows_nmh_reg_subkey(host_name));
        let mut hkey = HKEY::default();
        if RegCreateKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            Some(0),
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_WRITE,
            None,
            &mut hkey,
            None,
        )
        .is_err()
        {
            return Err(());
        }
        let wide: Vec<u16> = manifest_path
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let bytes = std::slice::from_raw_parts(wide.as_ptr().cast::<u8>(), wide.len() * 2);
        let res = RegSetValueExW(hkey, PCWSTR::null(), Some(0), REG_SZ, Some(bytes));
        let _ = RegCloseKey(hkey);
        if res.is_ok() { Ok(()) } else { Err(()) }
    }
}

/// Checks if an existing Chrome native messaging registration belongs to another app.
/// Inspects existing files/registry read-only without modifying them.
fn manifest_owned_by_other_app(host_name: &str, manifest_path: &Path, our_launcher: &Path) -> bool {
    #[cfg(target_os = "windows")]
    {
        if let Some(reg_path) = read_windows_nmh_registry(host_name) {
            if !reg_path.eq_ignore_ascii_case(&manifest_path.to_string_lossy()) {
                return true;
            }
        }
    }
    let _ = host_name;
    if !manifest_path.exists() {
        return false;
    }
    let Ok(raw) = fs::read_to_string(manifest_path) else { return true };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else { return true };
    let existing_path = parsed.get("path").and_then(Value::as_str);
    #[cfg(target_os = "windows")]
    {
        !existing_path.is_some_and(|p| p.eq_ignore_ascii_case(&our_launcher.to_string_lossy()))
    }
    #[cfg(not(target_os = "windows"))]
    {
        existing_path != Some(&*our_launcher.to_string_lossy())
    }
}

fn manifest_points_to_us(host_name: &str, manifest_path: &Path, our_launcher: &Path) -> bool {
    #[cfg(target_os = "windows")]
    {
        let Some(reg_path) = read_windows_nmh_registry(host_name) else {
            return false;
        };
        if !reg_path.eq_ignore_ascii_case(&manifest_path.to_string_lossy()) {
            return false;
        }
    }
    let _ = host_name;
    let Ok(raw) = fs::read_to_string(manifest_path) else { return false };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else { return false };
    let existing_path = parsed.get("path").and_then(Value::as_str);
    #[cfg(target_os = "windows")]
    {
        existing_path.is_some_and(|p| p.eq_ignore_ascii_case(&our_launcher.to_string_lossy()))
    }
    #[cfg(not(target_os = "windows"))]
    {
        existing_path == Some(&*our_launcher.to_string_lossy())
    }
}

struct ActivePeer {
    id: u64,
    tx: mpsc::UnboundedSender<String>,
    version: Option<String>,
    cancel: CancellationToken,
}

struct HostInner {
    disposed: bool,
    installed: bool,
    version: Option<String>,
    error: Option<String>,
    active_group: Option<String>,
    bound_profile: Option<String>,
    active_peer: Option<ActivePeer>,
    next_peer_id: u64,
    active_connections: usize,
    server_started: bool,
    server_cancel: Option<CancellationToken>,
    pending: HashMap<String, oneshot::Sender<FleetChromeResult>>,
}

pub struct FleetChromeHostConfig {
    pub node_path: PathBuf,
    pub data_dir: PathBuf,
    #[cfg_attr(target_os = "windows", allow(dead_code))]
    pub home_dir: PathBuf,
    pub extension_src: PathBuf,
    pub relay_src: PathBuf,
    pub channel: &'static str,
    pub request_timeout_ms: u64,
    pub skip_clipboard: bool,
}

impl FleetChromeHostConfig {
    pub fn from_env(env: &DesktopEnv) -> Self {
        Self {
            node_path: resolve_node_path(env),
            data_dir: env.data_dir.clone(),
            home_dir: env.home.clone(),
            extension_src: env.resources.join("fleet-chrome-extension"),
            relay_src: env.resources.join("fleet-chrome/relay.mjs"),
            channel: if env.packaged { "prod" } else { "dev" },
            request_timeout_ms: DEFAULT_REQUEST_TIMEOUT_MS,
            skip_clipboard: false,
        }
    }
}

pub struct FleetChromeHost {
    cfg: FleetChromeHostConfig,
    host_name: &'static str,
    install_dir: PathBuf,
    extension_dir: PathBuf,
    relay_dest: PathBuf,
    launcher_path: PathBuf,
    ipc_config_path: PathBuf,
    ipc_path: PathBuf,
    manifest_path: PathBuf,
    token: String,
    log: Logger,
    inner: Mutex<HostInner>,
}

impl FleetChromeHost {
    pub fn new(cfg: FleetChromeHostConfig, log: Logger) -> Arc<Self> {
        let host_name = if cfg.channel == "dev" {
            FLEET_CHROME_HOST_NAME_DEV
        } else {
            FLEET_CHROME_HOST_NAME_PROD
        };
        let install_dir = cfg.data_dir.join("fleet-chrome").join(cfg.channel);
        let extension_dir = install_dir.join("extension");
        let relay_dest = install_dir.join("relay.mjs");
        #[cfg(target_os = "windows")]
        let launcher_path = install_dir.join("relay-launcher.cmd");
        #[cfg(not(target_os = "windows"))]
        let launcher_path = install_dir.join("relay-launcher.sh");
        let ipc_config_path = install_dir.join("ipc-config.json");
        let ipc_path = compute_ipc_path(&install_dir, cfg.channel);
        #[cfg(target_os = "windows")]
        let manifest_path = install_dir.join(format!("{host_name}.json"));
        #[cfg(not(target_os = "windows"))]
        let manifest_path = cfg
            .home_dir
            .join("Library/Application Support/Google/Chrome/NativeMessagingHosts")
            .join(format!("{host_name}.json"));

        let mut token_bytes = [0u8; 32];
        rand::rng().fill_bytes(&mut token_bytes);
        let token = hex::encode(token_bytes);

        let installed = extension_dir.join("manifest.json").is_file()
            && relay_dest.is_file()
            && manifest_points_to_us(host_name, &manifest_path, &launcher_path);

        let host = Arc::new(Self {
            cfg,
            host_name,
            install_dir,
            extension_dir,
            relay_dest,
            launcher_path,
            ipc_config_path,
            ipc_path,
            manifest_path,
            token,
            log,
            inner: Mutex::new(HostInner {
                disposed: false,
                installed,
                version: None,
                error: None,
                active_group: None,
                bound_profile: None,
                active_peer: None,
                next_peer_id: 1,
                active_connections: 0,
                server_started: false,
                server_cancel: None,
                pending: HashMap::new(),
            }),
        });

        if installed {
            let _ = host.ensure_server_started();
        }
        if host.cfg.channel == "prod" {
            host.clone().keep_shared_socket();
        }
        host
    }

    /// The Electron Desktop opens this same socket at launch, before it finds the Console taken and leaves again. Once it
    /// is gone, Chrome must be pointed back at this app.
    fn keep_shared_socket(self: Arc<Self>) {
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(15)).await;
                let (disposed, started) = { let s = self.inner.lock(); (s.disposed, s.server_started) };
                if disposed {
                    return;
                }
                let ours = fs::read(&self.ipc_config_path).ok()
                    .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
                    .is_some_and(|config| config["token"] == self.token.as_str());
                if !started || ours || crate::shell::handover::electron_desktop_runs() {
                    continue;
                }
                self.log.info("fleet-chrome took its socket back from the Electron Desktop");
                // Windows never gave the pipe up; only its address file was replaced.
                #[cfg(target_os = "windows")]
                let _ = self.write_ipc_config();
                #[cfg(not(target_os = "windows"))]
                {
                    let old = { let mut s = self.inner.lock(); s.server_started = false; s.server_cancel.take() };
                    if let Some(old) = old {
                        old.cancel();
                    }
                    let _ = self.ensure_server_started();
                }
            }
        });
    }

    pub fn status(&self) -> FleetChromeStatus {
        let s = self.inner.lock();
        FleetChromeStatus {
            installed: s.installed,
            connected: s.active_peer.is_some(),
            version: s.version.clone(),
            available_version: FLEET_CHROME_AVAILABLE_VERSION.into(),
            platform: if cfg!(target_os = "windows") { "win32" } else { "darwin" },
            error: s.error.clone(),
            active_group: s.active_group.clone(),
        }
    }

    fn write_ipc_config(&self) -> std::io::Result<()> {
        fs::create_dir_all(&self.install_dir)?;
        #[cfg(unix)]
        let _ = fs::set_permissions(&self.install_dir, fs::Permissions::from_mode(0o700));
        let body = serde_json::to_string_pretty(&json!({
            "ipcPath": self.ipc_path.to_string_lossy(),
            "token": self.token,
            "hostName": self.host_name,
            "extensionId": FLEET_CHROME_EXTENSION_ID,
        }))?;
        fs::write(&self.ipc_config_path, body)?;
        #[cfg(unix)]
        let _ = fs::set_permissions(&self.ipc_config_path, fs::Permissions::from_mode(0o600));
        Ok(())
    }

    fn ensure_server_started(self: &Arc<Self>) -> Result<(), &'static str> {
        {
            let s = self.inner.lock();
            if s.disposed || s.server_started {
                return Ok(());
            }
        }
        self.write_ipc_config().map_err(|_| "ipc_listen_failed")?;

        #[cfg(unix)]
        {
            let _ = fs::remove_file(&self.ipc_path);
            let listener = UnixListener::bind(&self.ipc_path).map_err(|_| {
                self.inner.lock().error = Some("ipc_listen_failed".into());
                self.log.info("fleet-chrome ipc listen failed: ipc_listen_failed");
                "ipc_listen_failed"
            })?;
            let _ = fs::set_permissions(&self.ipc_path, fs::Permissions::from_mode(0o600));

            let cancel = CancellationToken::new();
            {
                let mut s = self.inner.lock();
                s.server_started = true;
                s.server_cancel = Some(cancel.clone());
            }

            let host = self.clone();
            tokio::spawn(async move {
                loop {
                    let accepted = tokio::select! {
                        _ = cancel.cancelled() => break,
                        res = listener.accept() => res,
                    };
                    let Ok((stream, _)) = accepted else { break };
                    host.accept_peer_stream(stream, &cancel);
                }
            });
            return Ok(());
        }

        #[cfg(target_os = "windows")]
        {
            let pipe_name = self.ipc_path.to_string_lossy().into_owned();
            let mut server = ServerOptions::new()
                .first_pipe_instance(true)
                .reject_remote_clients(true)
                .create(&pipe_name)
                .map_err(|_| {
                    self.inner.lock().error = Some("ipc_listen_failed".into());
                    self.log.info("fleet-chrome ipc listen failed: ipc_listen_failed");
                    "ipc_listen_failed"
                })?;

            let cancel = CancellationToken::new();
            {
                let mut s = self.inner.lock();
                s.server_started = true;
                s.server_cancel = Some(cancel.clone());
            }

            let host = self.clone();
            tokio::spawn(async move {
                loop {
                    let connected = tokio::select! {
                        _ = cancel.cancelled() => break,
                        res = server.connect() => res,
                    };
                    if connected.is_err() {
                        break;
                    }
                    let peer_pipe = server;
                    match ServerOptions::new().reject_remote_clients(true).create(&pipe_name) {
                        Ok(next) => {
                            server = next;
                            host.accept_peer_stream(peer_pipe, &cancel);
                        }
                        Err(_) => {
                            host.accept_peer_stream(peer_pipe, &cancel);
                            break;
                        }
                    }
                }
            });
            return Ok(());
        }
    }

    fn accept_peer_stream<S>(self: &Arc<Self>, stream: S, cancel: &CancellationToken)
    where
        S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        let allowed = {
            let mut s = self.inner.lock();
            if s.disposed || s.active_connections >= MAX_CONNECTIONS {
                false
            } else {
                s.active_connections += 1;
                true
            }
        };
        if !allowed {
            drop(stream);
            return;
        }
        let peer_host = self.clone();
        let peer_cancel = cancel.child_token();
        tokio::spawn(async move {
            peer_host.clone().handle_stream(stream, peer_cancel).await;
            let mut s = peer_host.inner.lock();
            s.active_connections = s.active_connections.saturating_sub(1);
        });
    }

    async fn handle_stream<S>(self: Arc<Self>, stream: S, cancel: CancellationToken)
    where
        S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        let peer_id = {
            let mut s = self.inner.lock();
            let id = s.next_peer_id;
            s.next_peer_id += 1;
            id
        };
        let (read_half, mut write_half) = tokio::io::split(stream);
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();

        let write_cancel = cancel.clone();
        let writer = tokio::spawn(async move {
            loop {
                let msg = tokio::select! {
                    _ = write_cancel.cancelled() => break,
                    m = rx.recv() => match m {
                        Some(m) => m,
                        None => break,
                    }
                };
                if write_half.write_all(msg.as_bytes()).await.is_err()
                    || write_half.write_all(b"\n").await.is_err()
                    || write_half.flush().await.is_err()
                {
                    break;
                }
            }
        });

        let mut reader = BufReader::new(read_half);
        let mut line = String::new();
        let mut authenticated = false;
        let auth_deadline = tokio::time::Instant::now() + Duration::from_millis(AUTH_TIMEOUT_MS);

        loop {
            line.clear();
            let read_res = if !authenticated {
                tokio::select! {
                    _ = cancel.cancelled() => break,
                    _ = tokio::time::sleep_until(auth_deadline) => {
                        self.log.info("fleet-chrome rejected peer: auth timeout");
                        break;
                    }
                    r = reader.read_line(&mut line) => r,
                }
            } else {
                tokio::select! {
                    _ = cancel.cancelled() => break,
                    r = reader.read_line(&mut line) => r,
                }
            };

            let Ok(n) = read_res else { break };
            if n == 0 || line.len() > MAX_LINE_BYTES {
                break;
            }
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(Value::Object(msg)) = serde_json::from_str::<Value>(trimmed) else { break };
            let keep_going = self.handle_peer_message(peer_id, &mut authenticated, &tx, &cancel, msg);
            if !keep_going {
                break;
            }
        }

        cancel.cancel();
        writer.abort();
        self.detach_peer(peer_id, "disconnected");
    }

    fn handle_peer_message(
        &self,
        peer_id: u64,
        authenticated: &mut bool,
        tx: &mpsc::UnboundedSender<String>,
        cancel: &CancellationToken,
        msg: serde_json::Map<String, Value>,
    ) -> bool {
        let msg_type = msg.get("type").and_then(Value::as_str).unwrap_or("");
        if !*authenticated {
            if msg_type != "relay_auth" {
                self.log.info("fleet-chrome rejected peer: missing relay_auth");
                return false;
            }
            let recv_token = msg.get("token").and_then(Value::as_str).unwrap_or("");
            let recv_origin = msg.get("origin").and_then(Value::as_str).unwrap_or("");
            if !safe_token_equals(&self.token, recv_token) || recv_origin != FLEET_CHROME_ORIGIN {
                self.log.info("fleet-chrome rejected peer: invalid token or origin");
                return false;
            }
            *authenticated = true;
            return true;
        }

        if msg_type == "hello" {
            let incoming_profile = msg
                .get("profileId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            let incoming_version = clamp_status_text(msg.get("version"));
            let Some(profile) = incoming_profile else {
                self.log.info("fleet-chrome rejected hello: missing profileId");
                return false;
            };
            let stale = {
                let mut s = self.inner.lock();
                if let Some(bound) = &s.bound_profile {
                    if bound != &profile {
                        s.error = Some("multi_profile_conflict".into());
                        return false;
                    }
                } else {
                    s.bound_profile = Some(profile);
                }
                let old = s.active_peer.take();
                if old.is_some() {
                    fail_all_pending_locked(&mut s, "reconnected");
                }
                s.active_peer = Some(ActivePeer {
                    id: peer_id,
                    tx: tx.clone(),
                    version: incoming_version.clone(),
                    cancel: cancel.clone(),
                });
                s.version = incoming_version.clone();
                if msg.contains_key("activeGroup") {
                    s.active_group = clamp_status_text(msg.get("activeGroup"));
                }
                s.error = None;
                old
            };
            if let Some(old) = stale {
                old.cancel.cancel();
            }
            self.log.info(format!(
                "fleet-chrome connected (version={})",
                incoming_version.as_deref().unwrap_or("unknown")
            ));
            return true;
        }

        let is_active = self.inner.lock().active_peer.as_ref().is_some_and(|p| p.id == peer_id);
        if !is_active {
            return true;
        }

        if msg_type == "heartbeat" {
            if msg.contains_key("activeGroup") {
                self.inner.lock().active_group = clamp_status_text(msg.get("activeGroup"));
            }
            return true;
        }

        if msg_type == "response" {
            if let Some(id) = msg.get("id").and_then(Value::as_str) {
                let responder = {
                    let mut s = self.inner.lock();
                    if msg.contains_key("activeGroup") {
                        s.active_group = clamp_status_text(msg.get("activeGroup"));
                    } else if let Some(val_obj) = msg.get("value").and_then(Value::as_object) {
                        if val_obj.contains_key("activeGroup") {
                            s.active_group = clamp_status_text(val_obj.get("activeGroup"));
                        }
                    }
                    s.pending.remove(id)
                };
                if let Some(tx_reply) = responder {
                    let result = if let Some(err) = msg.get("error").and_then(Value::as_str) {
                        FleetChromeResult::err(err)
                    } else {
                        FleetChromeResult::ok(msg.get("value").cloned().unwrap_or(Value::Null))
                    };
                    let _ = tx_reply.send(result);
                }
            }
        }
        true
    }

    fn detach_peer(&self, peer_id: u64, reason: &str) {
        let was_active = {
            let mut s = self.inner.lock();
            if s.active_peer.as_ref().is_some_and(|p| p.id == peer_id) {
                s.active_peer = None;
                s.active_group = None;
                fail_all_pending_locked(&mut s, reason);
                true
            } else {
                false
            }
        };
        if was_active {
            self.log.info(format!("fleet-chrome disconnected: {reason}"));
        }
    }

    fn copy_folder_to_clipboard(&self) -> Result<(), &'static str> {
        if self.cfg.skip_clipboard {
            return Ok(());
        }
        #[cfg(target_os = "windows")]
        let mut cmd = {
            use std::os::windows::process::CommandExt;
            let mut c = std::process::Command::new("clip.exe");
            c.creation_flags(0x0800_0000);
            c
        };
        #[cfg(not(target_os = "windows"))]
        let mut cmd = std::process::Command::new("/usr/bin/pbcopy");

        let mut child = cmd
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|_| "chrome_copy_failed")?;
        if let Some(mut stdin) = child.stdin.take() {
            use std::io::Write;
            let _ = stdin.write_all(self.extension_dir.to_string_lossy().as_bytes());
        }
        let status = child.wait().map_err(|_| "chrome_copy_failed")?;
        if status.success() { Ok(()) } else { Err("chrome_copy_failed") }
    }

    async fn run_setup(self: &Arc<Self>) -> FleetChromeResult {
        if !self.cfg.extension_src.join("manifest.json").is_file() {
            self.inner.lock().error = Some("extension_source_missing".into());
            self.log.info("fleet-chrome setup failed: extension_source_missing");
            return FleetChromeResult::err("extension_source_missing");
        }
        if !self.cfg.relay_src.is_file() {
            self.inner.lock().error = Some("relay_source_missing".into());
            self.log.info("fleet-chrome setup failed: relay_source_missing");
            return FleetChromeResult::err("relay_source_missing");
        }

        // CRITICAL SAFETY CHECK: never overwrite a native messaging host owned by another app!
        if manifest_owned_by_other_app(self.host_name, &self.manifest_path, &self.launcher_path) {
            self.inner.lock().error = Some("host_owned_by_other_app".into());
            self.log.info("fleet-chrome setup skipped: native messaging host owned by another app");
            return FleetChromeResult::err("host_owned_by_other_app");
        }

        if let Err(code) = self.ensure_server_started() {
            self.inner.lock().error = Some(code.into());
            return FleetChromeResult::err(code);
        }

        let _ = fs::remove_dir_all(&self.extension_dir);
        if copy_tree(&self.cfg.extension_src, &self.extension_dir).is_err() {
            self.inner.lock().error = Some("extension_copy_failed".into());
            return FleetChromeResult::err("extension_copy_failed");
        }
        let ext_cfg = serde_json::to_string_pretty(&json!({
            "hostName": self.host_name,
            "channel": self.cfg.channel,
            "version": FLEET_CHROME_AVAILABLE_VERSION,
        }))
        .unwrap_or_default();
        if fs::write(self.extension_dir.join("fleet-chrome-config.json"), ext_cfg).is_err() {
            self.inner.lock().error = Some("extension_copy_failed".into());
            return FleetChromeResult::err("extension_copy_failed");
        }

        if fs::copy(&self.cfg.relay_src, &self.relay_dest).is_err() || self.write_ipc_config().is_err() {
            self.inner.lock().error = Some("relay_copy_failed".into());
            return FleetChromeResult::err("relay_copy_failed");
        }

        #[cfg(target_os = "windows")]
        let launcher_script = format!(
            "@echo off\r\nset \"FLEET_CHROME_IPC_CONFIG={}\"\r\n{} {} %*\r\n",
            self.ipc_config_path.to_string_lossy().replace('%', "%%"),
            escape_cmd(&self.cfg.node_path.to_string_lossy()),
            escape_cmd(&self.relay_dest.to_string_lossy()),
        );
        #[cfg(not(target_os = "windows"))]
        let launcher_script = format!(
            "#!/bin/sh\nexport FLEET_CHROME_IPC_CONFIG={}\nexec {} {} \"$@\"\n",
            escape_sh(&self.ipc_config_path.to_string_lossy()),
            escape_sh(&self.cfg.node_path.to_string_lossy()),
            escape_sh(&self.relay_dest.to_string_lossy()),
        );
        if fs::write(&self.launcher_path, launcher_script).is_err() {
            self.inner.lock().error = Some("host_registration_failed".into());
            return FleetChromeResult::err("host_registration_failed");
        }
        #[cfg(unix)]
        let _ = fs::set_permissions(&self.launcher_path, fs::Permissions::from_mode(0o755));

        let manifest = serde_json::to_string_pretty(&json!({
            "name": self.host_name,
            "description": "Fleet Chrome native messaging host",
            "path": self.launcher_path.to_string_lossy(),
            "type": "stdio",
            "allowed_origins": [FLEET_CHROME_ORIGIN],
        }))
        .unwrap_or_default();
        if let Some(parent) = self.manifest_path.parent() {
            let _ = fs::create_dir_all(parent);
            #[cfg(unix)]
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
        if fs::write(&self.manifest_path, manifest).is_err() {
            self.inner.lock().error = Some("host_registration_failed".into());
            return FleetChromeResult::err("host_registration_failed");
        }
        #[cfg(unix)]
        let _ = fs::set_permissions(&self.manifest_path, fs::Permissions::from_mode(0o600));
        #[cfg(target_os = "windows")]
        if write_windows_nmh_registry(self.host_name, &self.manifest_path).is_err() {
            self.inner.lock().error = Some("host_registration_failed".into());
            return FleetChromeResult::err("host_registration_failed");
        }

        let (connected, reload_tx) = {
            let mut s = self.inner.lock();
            s.installed = true;
            if s.active_peer.is_none() {
                s.bound_profile = None;
            }
            s.error = None;
            let reload_tx = s
                .active_peer
                .as_ref()
                .filter(|p| p.version.as_deref() != Some(FLEET_CHROME_AVAILABLE_VERSION))
                .map(|p| p.tx.clone());
            (s.active_peer.is_some(), reload_tx)
        };

        // A connected extension reloads by itself, so an update leaves the person's clipboard alone.
        if !connected && self.copy_folder_to_clipboard().is_err() {
            self.log.info("fleet-chrome clipboard copy skipped: clipboard_copy_failed");
        }
        if let Some(tx) = reload_tx {
            let _ = tx.send(json!({ "type": "reload" }).to_string());
        }

        FleetChromeResult::ok(json!(self.status()))
    }

    pub async fn run(self: &Arc<Self>, cmd: FleetChromeCommand) -> FleetChromeResult {
        if self.inner.lock().disposed {
            return FleetChromeResult::err("disposed");
        }
        if cmd.action == "copy" {
            let ok = self.inner.lock().installed
                && self.extension_dir.join("manifest.json").is_file()
                && self.relay_dest.is_file()
                && manifest_points_to_us(self.host_name, &self.manifest_path, &self.launcher_path);
            if !ok {
                return FleetChromeResult::err("chrome_not_prepared");
            }
            return match self.copy_folder_to_clipboard() {
                Ok(()) => FleetChromeResult::ok(json!(self.status())),
                Err(code) => FleetChromeResult::err(code),
            };
        }
        if cmd.action == "setup" {
            return self.run_setup().await;
        }

        let (tx, peer_version) = {
            let s = self.inner.lock();
            match &s.active_peer {
                Some(p) => (p.tx.clone(), p.version.clone()),
                None => return FleetChromeResult::err("not_connected"),
            }
        };

        if cmd.action == "preview" && !supports_chrome_preview(peer_version.as_deref()) {
            return FleetChromeResult::ok(Value::Null);
        }

        let id = Uuid::new_v4().to_string();
        let encoded = match serde_json::to_string(&json!({ "type": "command", "id": id, "cmd": cmd })) {
            Ok(s) => s,
            Err(_) => return FleetChromeResult::err("invalid_command"),
        };
        if encoded.len() > FLEET_CHROME_LIMIT {
            return FleetChromeResult::err("request_too_large");
        }

        let (reply_tx, reply_rx) = oneshot::channel();
        self.inner.lock().pending.insert(id.clone(), reply_tx);
        if tx.send(encoded).is_err() {
            self.inner.lock().pending.remove(&id);
            return FleetChromeResult::err("disconnected");
        }

        match tokio::time::timeout(Duration::from_millis(self.cfg.request_timeout_ms), reply_rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => FleetChromeResult::err("disconnected"),
            Err(_) => {
                self.inner.lock().pending.remove(&id);
                FleetChromeResult::err("timeout")
            }
        }
    }

    pub async fn dispose(&self) {
        let (server_cancel, peer_cancel) = {
            let mut s = self.inner.lock();
            if s.disposed {
                return;
            }
            s.disposed = true;
            fail_all_pending_locked(&mut s, "disposed");
            let pc = s.active_peer.take().map(|p| p.cancel);
            let sc = s.server_cancel.take();
            s.server_started = false;
            (sc, pc)
        };
        if let Some(c) = peer_cancel {
            c.cancel();
        }
        if let Some(c) = server_cancel {
            c.cancel();
        }
        #[cfg(unix)]
        let _ = fs::remove_file(&self.ipc_path);
    }
}

fn fail_all_pending_locked(s: &mut HostInner, reason: &str) {
    for (_, tx) in s.pending.drain() {
        let _ = tx.send(FleetChromeResult::err(reason));
    }
}

// ── Managed Console SSE/POST Connector (fleet-chrome-connection.ts) ─────────

struct ChromeSession {
    connection: ManagedConnection,
    cancel: CancellationToken,
}

pub struct FleetChromeConnector {
    host: Arc<FleetChromeHost>,
    client: reqwest::Client,
    sessions: Mutex<HashMap<String, ChromeSession>>,
    stopped: Mutex<bool>,
}

impl FleetChromeConnector {
    pub fn new(host: Arc<FleetChromeHost>) -> Arc<Self> {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("reqwest client");
        Arc::new(Self {
            host,
            client,
            sessions: Mutex::new(HashMap::new()),
            stopped: Mutex::new(false),
        })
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

        let mut sessions = self.sessions.lock();
        let keys: Vec<String> = sessions.keys().cloned().collect();
        for key in keys {
            if let Some(arriving) = next.get(&key) {
                if sessions.get(&key).is_some_and(|s| {
                    s.connection.origin == arriving.origin
                        && s.connection.token == arriving.token
                        && s.connection.owner_id == arriving.owner_id
                }) {
                    next.remove(&key);
                    continue;
                }
            }
            if let Some(s) = sessions.remove(&key) {
                s.cancel.cancel();
            }
        }

        for (key, connection) in next {
            let cancel = CancellationToken::new();
            sessions.insert(
                key,
                ChromeSession {
                    connection: connection.clone(),
                    cancel: cancel.clone(),
                },
            );
            let this = self.clone();
            tokio::spawn(async move {
                this.serve_loop(connection, cancel).await;
            });
        }
    }

    pub async fn stop(&self) {
        *self.stopped.lock() = true;
        let cancels: Vec<CancellationToken> = {
            let mut s = self.sessions.lock();
            s.drain().map(|(_, e)| e.cancel).collect()
        };
        for c in cancels {
            c.cancel();
        }
        self.host.dispose().await;
    }

    async fn serve_loop(self: Arc<Self>, connection: ManagedConnection, lifetime: CancellationToken) {
        let url = format!("{}{}", connection.origin, FLEET_CHROME_PATH);
        while !lifetime.is_cancelled() {
            let stream_cancel = lifetime.child_token();
            let active_participants: Arc<Mutex<HashMap<String, String>>> = Arc::new(Mutex::new(HashMap::new()));
            let channel_slot: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
            let last_status: Arc<Mutex<String>> = Arc::new(Mutex::new(String::new()));
            let mut retry_ms = 1_500u64;

            let req = self
                .client
                .get(&url)
                .header("Authorization", format!("Bearer {}", connection.token))
                .header(OWNER_HEADER, &connection.owner_id)
                .header("Origin", &connection.origin)
                .header("Accept", "text/event-stream");

            let resp_res = tokio::select! {
                _ = stream_cancel.cancelled() => Err(()),
                r = req.send() => r.map_err(|_| ()),
            };

            let mut hb_handle: Option<tokio::task::JoinHandle<()>> = None;

            if let Ok(resp) = resp_res {
                if resp.status().as_u16() == 404 {
                    retry_ms = 60_000;
                } else if resp.status().is_success()
                    && resp
                        .headers()
                        .get("content-type")
                        .and_then(|v| v.to_str().ok())
                        .is_some_and(|ct| ct.starts_with("text/event-stream"))
                {
                    let mut stream = resp.bytes_stream();
                    let mut buf = String::new();
                    let mut decoder = crate::core::utf8::Utf8Stream::default();
                    let watchdog = Duration::from_secs(30);

                    loop {
                        let chunk = tokio::select! {
                            _ = stream_cancel.cancelled() => break,
                            _ = tokio::time::sleep(watchdog) => {
                                stream_cancel.cancel();
                                break;
                            }
                            c = stream.next() => c,
                        };
                        let Some(Ok(bytes)) = chunk else { break };
                        if bytes.is_empty() {
                            continue;
                        }
                        buf.push_str(&decoder.push(&bytes));
                        if buf.len() > FLEET_CHROME_LIMIT {
                            stream_cancel.cancel();
                            break;
                        }
                        while let Some((end, next_start)) = find_sse_sep(&buf) {
                            let frame = buf[..end].to_owned();
                            buf.drain(..next_start);
                            let Some((ev_name, payload)) = parse_sse_event(&frame) else { continue };
                            if ev_name == "ready" {
                                if let Some(ch) = payload.as_str() {
                                    let is_first = {
                                        let mut ch_lock = channel_slot.lock();
                                        if ch_lock.is_none() {
                                            *ch_lock = Some(ch.to_owned());
                                            true
                                        } else {
                                            false
                                        }
                                    };
                                    if is_first {
                                        self.report_status(&url, &connection, ch, &last_status, &stream_cancel).await;
                                        let this_hb = self.clone();
                                        let url_hb = url.clone();
                                        let conn_hb = connection.clone();
                                        let ch_hb = ch.to_owned();
                                        let ls_hb = last_status.clone();
                                        let sc_hb = stream_cancel.clone();
                                        hb_handle = Some(tokio::spawn(async move {
                                            loop {
                                                tokio::select! {
                                                    _ = sc_hb.cancelled() => break,
                                                    _ = tokio::time::sleep(Duration::from_secs(1)) => {
                                                        this_hb.report_status(&url_hb, &conn_hb, &ch_hb, &ls_hb, &sc_hb).await;
                                                    }
                                                }
                                            }
                                        }));
                                    }
                                }
                                continue;
                            }

                            let ch_opt = channel_slot.lock().clone();
                            let Some(ch) = ch_opt else {
                                stream_cancel.cancel();
                                break;
                            };
                            if ev_name != "request" {
                                stream_cancel.cancel();
                                break;
                            }
                            let Some((req_id, mut cmd)) = parse_chrome_request(&payload) else {
                                stream_cancel.cancel();
                                break;
                            };
                            let owner = json!([connection.key, cmd.owner]).to_string();
                            let participant = json!([connection.key, cmd.participant]).to_string();
                            cmd.owner = owner.clone();
                            cmd.participant = participant.clone();

                            {
                                let mut act = active_participants.lock();
                                if cmd.action == "cleanup" {
                                    act.retain(|_, o| o != &owner);
                                } else if cmd.action == "release" {
                                    act.remove(&participant);
                                } else if cmd.action != "setup" && cmd.action != "copy" {
                                    act.insert(participant, owner);
                                }
                            }

                            let this_run = self.clone();
                            let url_run = url.clone();
                            let conn_run = connection.clone();
                            let ls_run = last_status.clone();
                            let sc_run = stream_cancel.clone();
                            tokio::spawn(async move {
                                let result = this_run.host.run(cmd).await;
                                this_run.report_status(&url_run, &conn_run, &ch, &ls_run, &sc_run).await;
                                this_run
                                    .post_json(&url_run, &conn_run, json!({ "channel": ch, "id": req_id, "result": result }), &sc_run)
                                    .await;
                            });
                        }
                    }
                }
            }

            stream_cancel.cancel();
            if let Some(h) = hb_handle {
                h.abort();
            }

            let to_release: Vec<(String, String)> = active_participants.lock().drain().collect();
            for (participant, owner) in to_release {
                let mut input = serde_json::Map::new();
                input.insert("reason".into(), json!("manager_disconnected"));
                let _ = self
                    .host
                    .run(FleetChromeCommand {
                        action: "release".into(),
                        input,
                        owner,
                        participant,
                        group_key: None,
                        group_label: None,
                        restrict_to_group: None,
                    })
                    .await;
            }

            tokio::select! {
                _ = lifetime.cancelled() => break,
                _ = tokio::time::sleep(Duration::from_millis(retry_ms)) => {}
            }
        }
    }

    async fn report_status(
        &self,
        url: &str,
        connection: &ManagedConnection,
        channel: &str,
        last_status: &Mutex<String>,
        cancel: &CancellationToken,
    ) {
        if cancel.is_cancelled() {
            return;
        }
        let status = self.host.status();
        let key = serde_json::to_string(&status).unwrap_or_default();
        {
            let mut last = last_status.lock();
            if *last == key {
                return;
            }
            *last = key;
        }
        self.post_json(url, connection, json!({ "channel": channel, "status": status }), cancel).await;
    }

    async fn post_json(
        &self,
        url: &str,
        connection: &ManagedConnection,
        body: Value,
        cancel: &CancellationToken,
    ) {
        if cancel.is_cancelled() {
            return;
        }
        let req = self
            .client
            .post(url)
            .header("Authorization", format!("Bearer {}", connection.token))
            .header(OWNER_HEADER, &connection.owner_id)
            .header("Origin", &connection.origin)
            .header("Content-Type", "application/json")
            .body(body.to_string());
        let res = tokio::select! {
            _ = cancel.cancelled() => return,
            r = tokio::time::timeout(Duration::from_secs(10), req.send()) => r,
        };
        if !matches!(res, Ok(Ok(resp)) if resp.status().is_success()) {
            cancel.cancel();
        }
    }
}

fn find_sse_sep(buf: &str) -> Option<(usize, usize)> {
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

fn parse_sse_event(frame: &str) -> Option<(String, Value)> {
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

fn parse_chrome_request(value: &Value) -> Option<(String, FleetChromeCommand)> {
    let obj = value.as_object()?;
    let id = obj.get("id")?.as_str()?.to_owned();
    let cmd_obj = obj.get("command")?.as_object()?;
    let action = cmd_obj.get("action")?.as_str()?.to_owned();
    let owner = cmd_obj.get("owner")?.as_str()?.to_owned();
    let participant = cmd_obj.get("participant")?.as_str()?.to_owned();
    let input = cmd_obj.get("input")?.as_object()?.clone();
    let group_key = match cmd_obj.get("groupKey") {
        None => None,
        Some(v) => {
            let s = v.as_str()?;
            if s.trim().is_empty() || s.len() > 256 { return None; }
            Some(s.to_owned())
        }
    };
    let group_label = match cmd_obj.get("groupLabel") {
        None => None,
        Some(v) => {
            let s = v.as_str()?;
            if s.len() > 256 { return None; }
            Some(s.to_owned())
        }
    };
    let restrict_to_group = match cmd_obj.get("restrictToGroup") {
        None => None,
        Some(v) => Some(v.as_bool()?),
    };
    Some((
        id,
        FleetChromeCommand {
            action,
            input,
            owner,
            participant,
            group_key,
            group_label,
            restrict_to_group,
        },
    ))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use tokio::net::UnixStream;

    #[tokio::test]
    async fn refuses_to_overwrite_existing_foreign_manifest_and_bridges_relay() {
        let base = std::env::temp_dir().join(format!("fc-test-{}", Uuid::new_v4()));
        let home = base.join("home");
        let data = base.join("data");
        let ext_src = base.join("ext-src");
        let relay_src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../native/fleet-chrome/relay.mjs");
        fs::create_dir_all(&ext_src).unwrap();
        fs::write(ext_src.join("manifest.json"), r#"{"name":"Fleet","version":"0.1.8"}"#).unwrap();

        let nmh_dir = home.join("Library/Application Support/Google/Chrome/NativeMessagingHosts");
        fs::create_dir_all(&nmh_dir).unwrap();
        let manifest_path = nmh_dir.join(format!("{FLEET_CHROME_HOST_NAME_DEV}.json"));
        let foreign_content = r#"{"name":"com.dotobokuri.fleet.chrome.dev","path":"/other/app/relay.sh"}"#;
        fs::write(&manifest_path, foreign_content).unwrap();

        let log = Logger::new(&base.join("logs"));
        let host = FleetChromeHost::new(
            FleetChromeHostConfig {
                node_path: PathBuf::from("/usr/bin/env"),
                data_dir: data.clone(),
                home_dir: home.clone(),
                extension_src: ext_src.clone(),
                relay_src: relay_src.clone(),
                channel: "dev",
                request_timeout_ms: 5_000,
                skip_clipboard: true,
            },
            log.clone(),
        );

        // Must NOT overwrite foreign manifest!
        let res = host
            .run(FleetChromeCommand {
                action: "setup".into(),
                input: serde_json::Map::new(),
                owner: "o".into(),
                participant: "p".into(),
                group_key: None,
                group_label: None,
                restrict_to_group: None,
            })
            .await;
        assert_eq!(res.error.as_deref(), Some("host_owned_by_other_app"));
        assert_eq!(fs::read_to_string(&manifest_path).unwrap(), foreign_content);
        host.dispose().await;

        // Now remove foreign manifest and verify clean setup + Unix socket relay auth + command roundtrip.
        fs::remove_file(&manifest_path).unwrap();
        let host2 = FleetChromeHost::new(
            FleetChromeHostConfig {
                node_path: PathBuf::from("/usr/bin/env"),
                data_dir: data.clone(),
                home_dir: home.clone(),
                extension_src: ext_src.clone(),
                relay_src: relay_src.clone(),
                channel: "dev",
                request_timeout_ms: 5_000,
                skip_clipboard: true,
            },
            log,
        );
        let setup = host2
            .run(FleetChromeCommand {
                action: "setup".into(),
                input: serde_json::Map::new(),
                owner: "o".into(),
                participant: "p".into(),
                group_key: None,
                group_label: None,
                restrict_to_group: None,
            })
            .await;
        assert!(setup.error.is_none(), "setup failed: {:?}", setup.error);
        assert!(host2.status().installed);

        // Connect to Unix socket directly like relay.mjs does.
        let cfg: Value = serde_json::from_str(&fs::read_to_string(&host2.ipc_config_path).unwrap()).unwrap();
        let mut sock = UnixStream::connect(cfg["ipcPath"].as_str().unwrap()).await.unwrap();
        let auth = json!({ "type": "relay_auth", "token": cfg["token"], "origin": FLEET_CHROME_ORIGIN }).to_string();
        let hello = json!({ "type": "hello", "profileId": "prof-1", "version": "0.1.8" }).to_string();
        sock.write_all(format!("{auth}\n{hello}\n").as_bytes()).await.unwrap();
        sock.flush().await.unwrap();

        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(host2.status().connected);
        assert_eq!(host2.status().version.as_deref(), Some("0.1.8"));

        // Roundtrip a command.
        let h_cmd = host2.clone();
        let cmd_task = tokio::spawn(async move {
            h_cmd
                .run(FleetChromeCommand {
                    action: "list_tabs".into(),
                    input: serde_json::Map::new(),
                    owner: "o".into(),
                    participant: "p".into(),
                    group_key: None,
                    group_label: None,
                    restrict_to_group: None,
                })
                .await
        });
        let (r, mut w) = sock.into_split();
        let mut reader = BufReader::new(r);
        let mut req_line = String::new();
        reader.read_line(&mut req_line).await.unwrap();
        let req_val: Value = serde_json::from_str(req_line.trim()).unwrap();
        let reply = json!({ "type": "response", "id": req_val["id"], "value": { "tabs": 2 } }).to_string();
        w.write_all(format!("{reply}\n").as_bytes()).await.unwrap();
        w.flush().await.unwrap();

        let cmd_res = cmd_task.await.unwrap();
        assert_eq!(cmd_res.value, Some(json!({ "tabs": 2 })));

        host2.dispose().await;
        let _ = fs::remove_dir_all(&base);
    }
}
