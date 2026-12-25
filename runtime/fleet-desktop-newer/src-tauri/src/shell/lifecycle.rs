//! Console process lifecycle contract (docs/console-lifecycle-contract.md).
//! Ports `@fleet-console/protocol/lifecycle` and `@fleet-console/lifecycle` with identical
//! budgets, trust checks, instance classification, exit records, and stop ladder.
#![allow(dead_code)]

use std::{
    error::Error as StdError,
    fs::{self, OpenOptions},
    io::{self, ErrorKind, Write},
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
#[cfg(any(unix, target_os = "macos"))]
use std::process::Stdio;

use chrono::{NaiveDate, NaiveDateTime, NaiveTime};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::oneshot;

// ---------- Time budgets (runtime/fleet-protocol/lifecycle/budgets.ts) ----------

pub const CONSOLE_STOP_DEADLINE_MS: u64 = 10_000;
pub const PROCESS_TABLE_TIMEOUT_MS: u64 = 1_000;
pub const ESCALATION_MARGIN_MS: u64 = 1_000;
pub const EXTERNAL_ESCALATION_MS: u64 =
    CONSOLE_STOP_DEADLINE_MS + PROCESS_TABLE_TIMEOUT_MS + ESCALATION_MARGIN_MS;
pub const KILL_CONFIRM_MS: u64 = 3_000;
pub const STOP_POLL_MS: u64 = 50;
pub const LOCK_OBSERVE_BUDGET_MS: u64 = 2_000;
pub const LOCK_REREAD_INTERVAL_MS: u64 = 50;
pub const HEALTH_PROBE_TIMEOUT_MS: u64 = 5_000;
pub const INTERACTIVE_PROBE_TIMEOUT_MS: u64 = 2_000;
pub const CONSOLE_START_TIMEOUT_MS: u64 = 60_000;
pub const CONSOLE_START_POLL_MS: u64 = 100;
pub const PRELOCK_CHILD_GRACE_MS: u64 = 500;
pub const LIFECYCLE_WAIT_NOTICE_MS: u64 = 1_000;

pub const PROCESS_START_MARGIN_MS: i64 = 2_000;
pub const LOCK_AUTHOR_REPLACED_MARGIN_MS: i64 = 10_000;

pub const CONSOLE_LIFECYCLE_WIRE: u64 = 1;
pub const CONSOLE_STOP_REQUEST_PATH: &str = "/api/v1/lifecycle/stop";
pub const CONSOLE_STOP_REQUEST_REVISION: u64 = 1;
pub const CONSOLE_EXIT_RECORD_VERSION: u64 = 1;
pub const CONSOLE_SERVE_EXIT_LOCK_HELD: i32 = 73;

pub const DESKTOP_PROTOCOL_VERSION: u64 = 1;
pub const CONSOLE_LOCK_DIR_MODE: u32 = 0o700;
pub const CONSOLE_LOCK_FILE_MODE: u32 = 0o600;
const LOOPBACK_HOST: &str = "127.0.0.1";
const LAST_PRE_RECLAIM_CONSOLE_VERSION: [u64; 3] = [1, 212, 0];

// ---------- Types ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LifecycleWait {
    OwnerStarting,
    OwnerStopping,
    StopLadder,
    SpawnedStarting,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConsoleManagementRelation {
    ThisDesktop,
    OtherDesktop,
    Cli,
    Unknown,
}

impl ConsoleManagementRelation {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ThisDesktop => "this-desktop",
            Self::OtherDesktop => "other-desktop",
            Self::Cli => "cli",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConsoleManagedLifecycle {
    Running,
    Stopped,
    Starting,
    Stopping,
    Failed,
}

impl ConsoleManagedLifecycle {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Stopped => "stopped",
            Self::Starting => "starting",
            Self::Stopping => "stopping",
            Self::Failed => "failed",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConsoleObservedState {
    Exited,
    Replaced,
    Starting,
    Ready,
    Stopping,
    Releasing,
    Unverified,
}

impl ConsoleObservedState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Exited => "exited",
            Self::Replaced => "replaced",
            Self::Starting => "starting",
            Self::Ready => "ready",
            Self::Stopping => "stopping",
            Self::Releasing => "releasing",
            Self::Unverified => "unverified",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConsoleIdentity {
    Verified,
    Absent,
    Unverified,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConsoleOwnerMetadata {
    pub kind: String,
    pub id: String,
    pub protocol_version: u64,
}

#[derive(Debug, Clone)]
pub struct LockPayload {
    pub pid: u32,
    pub host: String,
    pub port: u16,
    pub endpoint: String,
    pub started_at: i64,
    pub token: String,
    pub version: String,
    pub owner_raw: Option<Value>,
    pub owner: Option<ConsoleOwnerMetadata>,
    pub boot_session: Option<String>,
}

#[derive(Debug, Clone)]
pub struct LockInstance {
    pub bytes: Vec<u8>,
    pub pid: u32,
    pub payload: LockPayload,
}

#[derive(Debug, Clone)]
pub enum LockFileObservation {
    Absent,
    Refused { reason: String },
    Unknown { reason: String },
    Owner {
        instance: LockInstance,
        alive: bool,
        previous_boot: bool,
        untrusted: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LockInstanceState {
    Held,
    Released,
    Unknown,
}

#[derive(Debug, Clone)]
pub struct HealthAnswer {
    pub pid: Option<u32>,
    pub lifecycle_wire: Option<u64>,
    pub stop_request: Option<Value>,
}

#[derive(Debug, Clone)]
pub struct ProbeResult {
    pub healthy: bool,
    pub health: Option<HealthAnswer>,
    pub starting: bool,
    pub refused: bool,
    pub stop_request: Option<Value>,
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct InstanceObservation {
    pub state: ConsoleObservedState,
    pub identity: ConsoleIdentity,
    pub probe: Option<ProbeResult>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopLadderResult {
    Exited,
    ReleasedAlive,
    Held,
    Unproven,
    Forced,
    KillFailed,
}

impl StopLadderResult {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Exited => "exited",
            Self::ReleasedAlive => "released-alive",
            Self::Held => "held",
            Self::Unproven => "unproven",
            Self::Forced => "forced",
            Self::KillFailed => "kill-failed",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessSignal {
    Term,
    Kill,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopRequestKind {
    Signal,
    Delivered,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StopRequestAttempt {
    Accepted,
    Rejected { status: Option<u16> },
    Uncertain { error: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopAttemptDecision {
    Accepted,
    Rejected { observed: Option<ConsoleObservedState> },
    Uncertain { observed: ConsoleObservedState },
}

impl StopRequestKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Signal => "signal",
            Self::Delivered => "delivered",
            Self::None => "none",
        }
    }
}

// ---------- Boot session ----------

static CACHED_BOOT_SESSION: OnceLock<Option<String>> = OnceLock::new();

pub fn current_boot_session() -> Option<&'static str> {
    CACHED_BOOT_SESSION
        .get_or_init(read_os_boot_session)
        .as_deref()
}

fn read_os_boot_session() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("sysctl")
            .args(["-n", "kern.bootsessionuuid"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let id = String::from_utf8(output.stdout).ok()?;
        let trimmed = id.trim();
        if trimmed.is_empty() {
            return None;
        }
        normalize_boot_session(&format!("darwin:{trimmed}"))
    }
    #[cfg(target_os = "windows")]
    {
        let id = super::lifecycle_windows::read_windows_boot_id()?;
        normalize_boot_session(&format!("win32:{id}"))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        None
    }
}

pub fn normalize_boot_session(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return None;
    }
    if trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

pub fn boot_sessions_differ(recorded: Option<&str>, current: Option<&str>) -> bool {
    let (Some(rec), Some(cur)) = (
        recorded.and_then(normalize_boot_session),
        current.and_then(normalize_boot_session),
    ) else {
        return false;
    };
    let Some((rec_plat, _)) = rec.split_once(':') else {
        return false;
    };
    let Some((cur_plat, _)) = cur.split_once(':') else {
        return false;
    };
    if rec_plat.is_empty() || rec_plat != cur_plat {
        return false;
    }
    rec != cur
}

// ---------- Process helpers ----------

/// Only ESRCH (or nonexistent/exited process on Windows) means the process is gone.
/// Live, EPERM/access-denied, or other errors count as alive.
pub fn is_pid_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        if pid == 0 || pid > i32::MAX as u32 {
            return false;
        }
        let rc = unsafe { libc::kill(pid as libc::pid_t, 0) };
        if rc == 0 {
            return true;
        }
        io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
    }
    #[cfg(target_os = "windows")]
    {
        super::lifecycle_windows::is_pid_alive(pid)
    }
    #[cfg(not(any(unix, target_os = "windows")))]
    {
        let _ = pid;
        false
    }
}

/// Sends a POSIX signal on Unix, or terminates the process on Windows. Already-gone returns `Ok(())`.
pub fn signal_pid(pid: u32, signal: ProcessSignal) -> io::Result<()> {
    #[cfg(unix)]
    {
        if pid == 0 || pid > i32::MAX as u32 {
            return Ok(());
        }
        let sig = match signal {
            ProcessSignal::Term => libc::SIGTERM,
            ProcessSignal::Kill => libc::SIGKILL,
        };
        let rc = unsafe { libc::kill(pid as libc::pid_t, sig) };
        if rc == 0 {
            return Ok(());
        }
        let err = io::Error::last_os_error();
        if err.raw_os_error() == Some(libc::ESRCH) {
            return Ok(());
        }
        Err(err)
    }
    #[cfg(target_os = "windows")]
    {
        let _ = signal;
        super::lifecycle_windows::terminate_pid(pid)
    }
    #[cfg(not(any(unix, target_os = "windows")))]
    {
        let _ = (pid, signal);
        Ok(())
    }
}

/// Reads process start time (epoch ms UTC, floored to whole seconds):
/// `ps -o lstart= -p <pid>` on Unix, `GetProcessTimes` on Windows.
pub async fn read_process_start_time(pid: u32) -> Option<i64> {
    if pid == 0 {
        return None;
    }
    #[cfg(unix)]
    {
        let path_env = std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".into());
        let fut = tokio::process::Command::new("ps")
            .args(["-o", "lstart=", "-p", &pid.to_string()])
            .env_clear()
            .env("PATH", path_env)
            .env("LC_ALL", "C")
            .env("TZ", "UTC")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output();
        let output = tokio::time::timeout(Duration::from_millis(PROCESS_TABLE_TIMEOUT_MS), fut)
            .await
            .ok()?
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let text = String::from_utf8(output.stdout).ok()?;
        parse_ps_lstart_utc(&text)
    }
    #[cfg(target_os = "windows")]
    {
        super::lifecycle_windows::read_process_start_time(pid)
    }
    #[cfg(not(any(unix, target_os = "windows")))]
    {
        None
    }
}

/// Parses `ps -o lstart=` (C locale, TZ=UTC) into epoch milliseconds UTC.
pub fn parse_ps_lstart_utc(output: &str) -> Option<i64> {
    let parts: Vec<&str> = output.split_whitespace().collect();
    if parts.len() != 5 {
        return None;
    }
    let month: u32 = match parts[1] {
        "Jan" => 1,
        "Feb" => 2,
        "Mar" => 3,
        "Apr" => 4,
        "May" => 5,
        "Jun" => 6,
        "Jul" => 7,
        "Aug" => 8,
        "Sep" => 9,
        "Oct" => 10,
        "Nov" => 11,
        "Dec" => 12,
        _ => return None,
    };
    let day: u32 = parts[2].parse().ok()?;
    let time_parts: Vec<&str> = parts[3].split(':').collect();
    if time_parts.len() != 3 {
        return None;
    }
    let hour: u32 = time_parts[0].parse().ok()?;
    let min: u32 = time_parts[1].parse().ok()?;
    let sec: u32 = time_parts[2].parse().ok()?;
    let year: i32 = parts[4].parse().ok()?;
    let date = NaiveDate::from_ymd_opt(year, month, day)?;
    let time = NaiveTime::from_hms_opt(hour, min, sec)?;
    Some(NaiveDateTime::new(date, time).and_utc().timestamp_millis())
}

pub struct ProvenStartCapture {
    rx: Option<oneshot::Receiver<Option<i64>>>,
    task: tokio::task::JoinHandle<()>,
}

impl ProvenStartCapture {
    pub fn start(pid: u32, proven_at_ms: i64) -> Self {
        let (tx, rx) = oneshot::channel();
        let task = tokio::spawn(async move {
            let started = read_process_start_time(pid).await;
            let valid = started.filter(|&s| s + PROCESS_START_MARGIN_MS <= proven_at_ms);
            let _ = tx.send(valid);
        });
        Self { rx: Some(rx), task }
    }

    pub async fn wait(&mut self) -> Option<i64> {
        match self.rx.take() {
            Some(rx) => rx.await.ok().flatten(),
            None => None,
        }
    }

    pub fn abort(self) {
        self.task.abort();
    }
}

pub async fn is_lock_author_replaced(lock: &LockPayload) -> bool {
    let Some(started_at) = read_process_start_time(lock.pid).await else {
        return false;
    };
    started_at > lock.started_at + LOCK_AUTHOR_REPLACED_MARGIN_MS
}

pub fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// ---------- Owner & management classification ----------

pub fn parse_owner_metadata(value: &Value) -> Option<ConsoleOwnerMetadata> {
    let obj = value.as_object()?;
    let kind = obj.get("kind")?.as_str()?;
    if kind != "cli" && kind != "desktop" {
        return None;
    }
    let id = obj.get("id")?.as_str()?;
    if id.is_empty() {
        return None;
    }
    let pv = obj.get("protocolVersion")?.as_u64()?;
    Some(ConsoleOwnerMetadata {
        kind: kind.to_string(),
        id: id.to_string(),
        protocol_version: pv,
    })
}

pub fn is_compatible_desktop_owner(
    owner: Option<&ConsoleOwnerMetadata>,
    version: &str,
    expected_owner_id: &str,
    expected_version: &str,
) -> bool {
    let Some(owner) = owner else { return false };
    owner.kind == "desktop"
        && owner.id == expected_owner_id
        && owner.protocol_version == DESKTOP_PROTOCOL_VERSION
        && version == expected_version
}

pub fn classify_management(
    owner_raw: Option<&Value>,
    desktop_owner_id: Option<&str>,
) -> ConsoleManagementRelation {
    let Some(raw) = owner_raw else {
        return ConsoleManagementRelation::Cli;
    };
    let Some(obj) = raw.as_object() else {
        return ConsoleManagementRelation::Unknown;
    };
    let kind = obj.get("kind").and_then(Value::as_str);
    if kind == Some("cli") {
        return ConsoleManagementRelation::Cli;
    }
    if kind != Some("desktop") {
        return ConsoleManagementRelation::Unknown;
    }
    let Some(id) = obj.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        return ConsoleManagementRelation::Unknown;
    };
    if desktop_owner_id == Some(id) {
        ConsoleManagementRelation::ThisDesktop
    } else {
        ConsoleManagementRelation::OtherDesktop
    }
}

pub fn console_lifecycle_actions(
    management: ConsoleManagementRelation,
    lifecycle: Option<ConsoleManagedLifecycle>,
    identity_proven: bool,
    home: bool,
) -> &'static [&'static str] {
    if management != ConsoleManagementRelation::ThisDesktop {
        return &[];
    }
    match lifecycle {
        Some(ConsoleManagedLifecycle::Stopped | ConsoleManagedLifecycle::Failed) => &["start"],
        Some(ConsoleManagedLifecycle::Running) if identity_proven => {
            if home { &["restart"] } else { &["restart", "stop"] }
        }
        _ => &[],
    }
}

pub fn is_pre_reclaim_console_version(version: &str) -> bool {
    let parts: Vec<&str> = version.split('.').collect();
    if parts.len() != 3 {
        return false;
    }
    let mut nums = [0u64; 3];
    for (i, part) in parts.iter().enumerate() {
        if part.is_empty() || part.len() > 6 || (part.len() > 1 && part.starts_with('0')) {
            return false;
        }
        let Ok(n) = part.parse::<u64>() else {
            return false;
        };
        nums[i] = n;
    }
    for i in 0..3 {
        if nums[i] != LAST_PRE_RECLAIM_CONSOLE_VERSION[i] {
            return nums[i] < LAST_PRE_RECLAIM_CONSOLE_VERSION[i];
        }
    }
    true
}

// ---------- Lock file observer ----------

pub fn observe_lock_file(lock_file: &Path) -> LockFileObservation {
    observe_lock_file_with_boot(lock_file, current_boot_session())
}

pub fn observe_lock_file_with_boot(
    lock_file: &Path,
    boot_session: Option<&str>,
) -> LockFileObservation {
    let meta = match fs::symlink_metadata(lock_file) {
        Ok(m) => m,
        Err(err) if err.kind() == ErrorKind::NotFound => return LockFileObservation::Absent,
        Err(err) => {
            return LockFileObservation::Unknown {
                reason: format!("unreadable: {}", errno_name(&err)),
            };
        }
    };
    if meta.file_type().is_symlink() {
        return LockFileObservation::Refused {
            reason: "it is a symbolic link".into(),
        };
    }
    #[cfg(unix)]
    let uid = unsafe { libc::getuid() };
    #[cfg(unix)]
    if meta.uid() != uid {
        return LockFileObservation::Refused {
            reason: format!("it is owned by uid {}", meta.uid()),
        };
    }
    let Some(parent) = lock_file.parent() else {
        return LockFileObservation::Unknown {
            reason: "unreadable directory: missing".into(),
        };
    };
    let dir_meta = match fs::metadata(parent) {
        Ok(m) => m,
        Err(err) => {
            return LockFileObservation::Unknown {
                reason: format!("unreadable directory: {}", errno_name(&err)),
            };
        }
    };
    #[cfg(unix)]
    if dir_meta.uid() != uid {
        return LockFileObservation::Refused {
            reason: format!("its directory is owned by uid {}", dir_meta.uid()),
        };
    }
    if !meta.file_type().is_file() {
        return LockFileObservation::Unknown {
            reason: "not a regular file".into(),
        };
    }
    let bytes = match fs::read(lock_file) {
        Ok(b) => b,
        Err(err) if err.kind() == ErrorKind::NotFound => return LockFileObservation::Absent,
        Err(err) => {
            return LockFileObservation::Unknown {
                reason: format!("unreadable: {}", errno_name(&err)),
            };
        }
    };
    if bytes.is_empty() {
        return LockFileObservation::Unknown {
            reason: "empty".into(),
        };
    }
    let Ok(text) = std::str::from_utf8(&bytes) else {
        return LockFileObservation::Unknown {
            reason: "invalid JSON".into(),
        };
    };
    let parsed: Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(_) => {
            return LockFileObservation::Unknown {
                reason: "invalid JSON".into(),
            };
        }
    };
    let Some(obj) = parsed.as_object() else {
        return LockFileObservation::Unknown {
            reason: "invalid payload".into(),
        };
    };
    let Some(pid_u64) = obj.get("pid").and_then(Value::as_u64).filter(|&p| p > 0 && p <= i32::MAX as u64) else {
        return LockFileObservation::Unknown {
            reason: "invalid pid".into(),
        };
    };
    let pid = pid_u64 as u32;
    let host = obj.get("host").and_then(Value::as_str).unwrap_or_default().to_string();
    let port_u64 = obj.get("port").and_then(Value::as_u64).unwrap_or(0);
    let port = if (1..=65535).contains(&port_u64) { port_u64 as u16 } else { 0 };
    let endpoint = obj.get("endpoint").and_then(Value::as_str).unwrap_or_default().to_string();
    let started_at_num = obj.get("startedAt").and_then(|v| {
        v.as_i64().or_else(|| v.as_f64().filter(|f| f.is_finite()).map(|f| f as i64))
    });
    let token = obj.get("token").and_then(Value::as_str).unwrap_or_default().to_string();
    let version = obj.get("version").and_then(Value::as_str).unwrap_or_default().to_string();
    let owner_raw = obj.get("owner").cloned();
    let owner = owner_raw.as_ref().and_then(parse_owner_metadata);
    let lock_boot = obj.get("bootSession").and_then(Value::as_str).map(ToOwned::to_owned);

    #[cfg(unix)]
    let uid_opt = Some(uid);
    #[cfg(not(unix))]
    let uid_opt = None;

    let untrusted = describe_lock_trust_issue(
        &dir_meta,
        &meta,
        uid_opt,
        &host,
        port_u64,
        &endpoint,
        &token,
        started_at_num.is_some(),
    );

    let payload = LockPayload {
        pid,
        host,
        port,
        endpoint,
        started_at: started_at_num.unwrap_or(0),
        token,
        version,
        owner_raw,
        owner,
        boot_session: lock_boot.clone(),
    };

    LockFileObservation::Owner {
        instance: LockInstance { bytes, pid, payload },
        alive: is_pid_alive(pid),
        previous_boot: boot_sessions_differ(lock_boot.as_deref(), boot_session),
        untrusted,
    }
}

#[allow(clippy::too_many_arguments)]
fn describe_lock_trust_issue(
    dir_meta: &fs::Metadata,
    file_meta: &fs::Metadata,
    uid: Option<u32>,
    host: &str,
    port_u64: u64,
    endpoint: &str,
    token: &str,
    has_started_at: bool,
) -> Option<String> {
    #[cfg(unix)]
    {
        let dir_mode = dir_meta.permissions().mode() & 0o777;
        if dir_mode != CONSOLE_LOCK_DIR_MODE {
            return Some(format!(
                "Console lock directory mode must be 0700, got {:o}",
                dir_mode
            ));
        }
        let file_mode = file_meta.permissions().mode() & 0o777;
        if file_mode != CONSOLE_LOCK_FILE_MODE {
            return Some(format!(
                "Console lock file mode must be 0600, got {:o}",
                file_mode
            ));
        }
        if let Some(expected_uid) = uid {
            if dir_meta.uid() != expected_uid || file_meta.uid() != expected_uid {
                return Some("Console lock owner does not match current user".into());
            }
        }
    }
    #[cfg(not(unix))]
    {
        // Per lock-file.ts: POSIX permission bits (0700/0600) and uid checks apply on POSIX only;
        // Windows relies on per-user profile ACLs.
        let _ = (dir_meta, file_meta, uid);
    }
    if host != LOOPBACK_HOST {
        return Some(format!("Console lock host must match {LOOPBACK_HOST}: {host}"));
    }
    if !(1..=65535).contains(&port_u64) {
        return Some(format!("Console lock port must be a valid TCP port, got {port_u64}"));
    }
    let expected_endpoint = format!("http://{LOOPBACK_HOST}:{port_u64}/");
    let Ok(parsed_url) = url::Url::parse(endpoint) else {
        return Some("Console lock endpoint must be the loopback server root".into());
    };
    if parsed_url.scheme() != "http" || parsed_url.path() != "/" {
        return Some("Console lock endpoint must be the loopback server root".into());
    }
    if parsed_url.host_str() != Some(LOOPBACK_HOST) || parsed_url.port() != Some(port_u64 as u16) {
        return Some("Console lock endpoint must use the loopback host and the lock port".into());
    }
    if endpoint != expected_endpoint {
        return Some("Console lock endpoint must match the lock host and port".into());
    }
    if token.is_empty() {
        return Some("it has no token".into());
    }
    if !has_started_at {
        return Some("its startedAt is not a number".into());
    }
    None
}

pub async fn observe_lock_file_within(lock_file: &Path) -> LockFileObservation {
    let deadline = Instant::now() + Duration::from_millis(LOCK_OBSERVE_BUDGET_MS);
    loop {
        let observed = observe_lock_file(lock_file);
        if !matches!(observed, LockFileObservation::Unknown { .. }) || Instant::now() >= deadline {
            return observed;
        }
        tokio::time::sleep(Duration::from_millis(LOCK_REREAD_INTERVAL_MS)).await;
    }
}

pub fn lock_instance_state(lock_file: &Path, pid: u32, token: Option<&str>) -> LockInstanceState {
    match observe_lock_file(lock_file) {
        LockFileObservation::Absent => LockInstanceState::Released,
        LockFileObservation::Refused { .. } | LockFileObservation::Unknown { .. } => {
            LockInstanceState::Unknown
        }
        LockFileObservation::Owner { instance, .. } => {
            if instance.payload.pid != pid {
                return LockInstanceState::Released;
            }
            if let Some(expected) = token {
                if instance.payload.token != expected {
                    return LockInstanceState::Released;
                }
            }
            LockInstanceState::Held
        }
    }
}

// ---------- Authenticated health probe ----------

fn health_http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .no_proxy()
            .pool_max_idle_per_host(2)
            .build()
            .expect("loopback health http client")
    })
}

pub async fn probe_health(lock: &LockPayload, timeout_ms: u64) -> ProbeResult {
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let primary_url = format!("{}api/v1/health", lock.endpoint);
    let primary = probe_endpoint(&primary_url, lock, remaining_ms(deadline)).await;
    if primary.healthy || primary.starting {
        return primary;
    }
    let rem = remaining_ms(deadline);
    if rem == 0 {
        return primary;
    }
    let legacy_url = format!("{}health", lock.endpoint);
    let legacy = probe_endpoint(&legacy_url, lock, rem).await;
    if legacy.healthy {
        return legacy;
    }
    if legacy.refused {
        ProbeResult { refused: true, ..primary }
    } else {
        primary
    }
}

async fn probe_endpoint(url: &str, lock: &LockPayload, budget_ms: u64) -> ProbeResult {
    let timeout_ms = budget_ms.min(HEALTH_PROBE_TIMEOUT_MS);
    if timeout_ms == 0 {
        return ProbeResult {
            healthy: false,
            health: None,
            starting: false,
            refused: false,
            stop_request: None,
            error: Some("health check timed out".into()),
        };
    }
    let req = health_http_client()
        .get(url)
        .header("Authorization", format!("Bearer {}", lock.token))
        .timeout(Duration::from_millis(timeout_ms))
        .send();

    match req.await {
        Ok(res) => {
            let status = res.status().as_u16();
            if status == 503 {
                if let Ok(body) = res.json::<Value>().await {
                    let is_starting = body.get("error").and_then(Value::as_str) == Some("console_starting");
                    let body_pid = body.get("pid").and_then(Value::as_u64).map(|p| p as u32);
                    if is_starting && body_pid == Some(lock.pid) {
                        return ProbeResult {
                            healthy: false,
                            health: None,
                            starting: true,
                            refused: false,
                            stop_request: body.get("stopRequest").cloned(),
                            error: Some("console_starting".into()),
                        };
                    }
                }
                return ProbeResult {
                    healthy: false,
                    health: None,
                    starting: false,
                    refused: false,
                    stop_request: None,
                    error: Some("health failed: 503".into()),
                };
            }
            if !(200..300).contains(&status) {
                return ProbeResult {
                    healthy: false,
                    health: None,
                    starting: false,
                    refused: false,
                    stop_request: None,
                    error: Some(format!("health failed: {status}")),
                };
            }
            match res.json::<Value>().await {
                Ok(body) => {
                    let pid = body.get("pid").and_then(Value::as_u64).map(|p| p as u32);
                    let lifecycle_wire = body.get("lifecycleWire").and_then(Value::as_u64);
                    let stop_request = body.get("stopRequest").cloned();
                    ProbeResult {
                        healthy: true,
                        health: Some(HealthAnswer {
                            pid,
                            lifecycle_wire,
                            stop_request: stop_request.clone(),
                        }),
                        starting: false,
                        refused: false,
                        stop_request,
                        error: None,
                    }
                }
                Err(err) => ProbeResult {
                    healthy: false,
                    health: None,
                    starting: false,
                    refused: false,
                    stop_request: None,
                    error: Some(err.to_string()),
                },
            }
        }
        Err(err) => {
            let refused = is_connection_refused(&err);
            ProbeResult {
                healthy: false,
                health: None,
                starting: false,
                refused,
                stop_request: None,
                error: Some(err.to_string()),
            }
        }
    }
}

fn is_connection_refused(err: &(dyn StdError + 'static)) -> bool {
    let mut current: Option<&(dyn StdError + 'static)> = Some(err);
    while let Some(source) = current {
        if let Some(io_err) = source.downcast_ref::<io::Error>() {
            if io_err.kind() == ErrorKind::ConnectionRefused {
                return true;
            }
        }
        current = source.source();
    }
    false
}

fn remaining_ms(deadline: Instant) -> u64 {
    deadline
        .checked_duration_since(Instant::now())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// ---------- Instance observation & classification ----------

pub fn classify_instance(
    lock_pid: u32,
    pid_alive: bool,
    previous_boot: bool,
    trusted: bool,
    author_replaced: bool,
    lock_held_by_same_instance: bool,
    probe: Option<&ProbeResult>,
) -> (ConsoleObservedState, ConsoleIdentity) {
    if previous_boot || !pid_alive {
        return (ConsoleObservedState::Exited, ConsoleIdentity::Absent);
    }
    if author_replaced {
        return (ConsoleObservedState::Replaced, ConsoleIdentity::Unverified);
    }
    if !lock_held_by_same_instance {
        return (ConsoleObservedState::Releasing, ConsoleIdentity::Unverified);
    }
    let (true, Some(probe)) = (trusted, probe) else {
        return (ConsoleObservedState::Unverified, ConsoleIdentity::Unverified);
    };
    if probe.refused {
        return (ConsoleObservedState::Stopping, ConsoleIdentity::Unverified);
    }
    if probe.starting {
        return (ConsoleObservedState::Starting, ConsoleIdentity::Verified);
    }
    if probe.healthy {
        if let Some(ref health) = probe.health {
            if health.pid == Some(lock_pid) {
                let wire = health.lifecycle_wire.unwrap_or(0);
                if wire <= CONSOLE_LIFECYCLE_WIRE {
                    return (ConsoleObservedState::Ready, ConsoleIdentity::Verified);
                }
            }
        }
    }
    (ConsoleObservedState::Unverified, ConsoleIdentity::Unverified)
}

pub async fn observe_instance(
    lock_file: &Path,
    lock: &LockPayload,
    trusted: bool,
    probe_timeout_ms: u64,
) -> InstanceObservation {
    let trusted = trusted && !lock.token.is_empty();
    let previous_boot = boot_sessions_differ(lock.boot_session.as_deref(), current_boot_session());
    let pid_alive = is_pid_alive(lock.pid);
    let mut probe = None;
    let mut author_replaced = false;
    if pid_alive && trusted && !previous_boot {
        let res = probe_health(lock, probe_timeout_ms).await;
        if res.refused {
            author_replaced = is_lock_author_replaced(lock).await;
        }
        probe = Some(res);
    }
    let held = lock_instance_state(lock_file, lock.pid, Some(&lock.token)) != LockInstanceState::Released;
    let (state, identity) = classify_instance(
        lock.pid,
        pid_alive,
        previous_boot,
        trusted,
        author_replaced,
        held,
        probe.as_ref(),
    );
    InstanceObservation { state, identity, probe }
}

pub async fn reprove_instance<F>(
    lock_file: &Path,
    lock: &LockPayload,
    mut proven_start: Option<ProvenStartCapture>,
    is_own_child: F,
) -> bool
where
    F: Fn() -> bool,
{
    if is_own_child() {
        return true;
    }
    let held = || lock_instance_state(lock_file, lock.pid, Some(&lock.token)) == LockInstanceState::Held;
    let start_ms = match proven_start.as_mut() {
        Some(capture) => capture.wait().await,
        None => None,
    };
    if let Some(expected_start) = start_ms {
        if read_process_start_time(lock.pid).await == Some(expected_start) && held() {
            return true;
        }
    }
    if !held() {
        return false;
    }
    observe_instance(lock_file, lock, true, INTERACTIVE_PROBE_TIMEOUT_MS)
        .await
        .identity
        == ConsoleIdentity::Verified
}

// ---------- Token-authenticated stop request (Windows & WSL) ----------

/// Pure contract rule (`runtime/fleet-protocol/lifecycle/index.ts decideConsoleStopRoute`).
pub fn decide_console_stop_route(
    is_windows: bool,
    advertised: bool,
    result: StopAttemptDecision,
) -> StopRequestKind {
    if !is_windows || !advertised {
        return StopRequestKind::Signal;
    }
    match result {
        StopAttemptDecision::Accepted => StopRequestKind::Delivered,
        StopAttemptDecision::Rejected { observed } => match observed {
            Some(ConsoleObservedState::Ready) => StopRequestKind::Signal,
            _ => StopRequestKind::Delivered,
        },
        StopAttemptDecision::Uncertain { observed } => match observed {
            ConsoleObservedState::Ready => StopRequestKind::Signal,
            _ => StopRequestKind::Delivered,
        },
    }
}

/// Sends one token-authenticated stop request (`POST /api/v1/lifecycle/stop`, no `Origin` header).
pub async fn request_console_stop(lock: &LockPayload, timeout_ms: u64) -> StopRequestAttempt {
    if lock.token.is_empty() {
        return StopRequestAttempt::Rejected { status: None };
    }
    let Ok(base) = url::Url::parse(&lock.endpoint) else {
        return StopRequestAttempt::Rejected { status: None };
    };
    let Ok(url) = base.join(CONSOLE_STOP_REQUEST_PATH) else {
        return StopRequestAttempt::Rejected { status: None };
    };
    let budget = Duration::from_millis(timeout_ms.max(1));
    let req = health_http_client()
        .post(url)
        .header("Authorization", format!("Bearer {}", lock.token))
        .timeout(budget)
        .send();

    match req.await {
        Ok(resp) => {
            let status = resp.status().as_u16();
            if status == 202 {
                match resp.json::<Value>().await {
                    Ok(body) => {
                        let accepted = body.get("accepted").and_then(Value::as_bool) == Some(true);
                        let pid_ok = body.get("pid").and_then(Value::as_u64) == Some(lock.pid as u64);
                        if accepted && pid_ok {
                            StopRequestAttempt::Accepted
                        } else {
                            StopRequestAttempt::Rejected { status: Some(202) }
                        }
                    }
                    Err(_) => StopRequestAttempt::Uncertain {
                        error: "stop request answer unreadable".into(),
                    },
                }
            } else {
                StopRequestAttempt::Rejected { status: Some(status) }
            }
        }
        Err(err) => StopRequestAttempt::Uncertain {
            error: err.to_string(),
        },
    }
}

/// Chooses the stop route (`stop-request.ts deliverConsoleStop`).
/// Off Windows, always returns `StopRequestKind::Signal` without any HTTP call.
/// On Windows, delivers `POST /api/v1/lifecycle/stop` when advertised, re-observing on rejected/uncertain.
pub async fn deliver_console_stop<O, OFut>(
    lock: Option<&LockPayload>,
    stop_request: Option<&Value>,
    timeout_ms: u64,
    observe: O,
) -> StopRequestKind
where
    O: FnOnce() -> OFut,
    OFut: std::future::Future<Output = ConsoleObservedState>,
{
    let is_windows = cfg!(target_os = "windows");
    let Some(lock) = lock.filter(|l| !l.token.is_empty()) else {
        return decide_console_stop_route(
            is_windows,
            false,
            StopAttemptDecision::Rejected { observed: None },
        );
    };
    if !is_windows {
        return StopRequestKind::Signal;
    }
    let advertised = stop_request.and_then(Value::as_u64) == Some(CONSOLE_STOP_REQUEST_REVISION);
    if !advertised {
        return decide_console_stop_route(
            true,
            false,
            StopAttemptDecision::Rejected { observed: None },
        );
    }
    let attempt = request_console_stop(lock, timeout_ms).await;
    let decision = match attempt {
        StopRequestAttempt::Accepted => StopAttemptDecision::Accepted,
        StopRequestAttempt::Rejected { .. } => StopAttemptDecision::Rejected {
            observed: Some(observe().await),
        },
        StopRequestAttempt::Uncertain { .. } => StopAttemptDecision::Uncertain {
            observed: observe().await,
        },
    };
    decide_console_stop_route(true, true, decision)
}

// ---------- Stop ladder ----------

pub async fn run_stop_ladder<A, R, P, Fut, S>(
    request: StopRequestKind,
    is_alive: A,
    is_released: R,
    reprove: P,
    signal: S,
    escalation_ms: u64,
) -> StopLadderResult
where
    A: Fn() -> bool,
    R: Fn() -> bool,
    P: FnOnce() -> Fut,
    Fut: std::future::Future<Output = bool>,
    S: Fn(ProcessSignal) -> io::Result<()>,
{
    let requested_at = Instant::now();
    let deadline = requested_at + Duration::from_millis(escalation_ms);
    if request == StopRequestKind::Signal {
        let _ = signal(ProcessSignal::Term);
    }
    loop {
        if !is_alive() || is_released() {
            break;
        }
        if Instant::now() >= deadline {
            break;
        }
        let rem = deadline.saturating_duration_since(Instant::now());
        tokio::time::sleep(rem.min(Duration::from_millis(STOP_POLL_MS))).await;
    }
    if !is_alive() {
        return StopLadderResult::Exited;
    }
    if is_released() {
        loop {
            if !is_alive() {
                return StopLadderResult::Exited;
            }
            if Instant::now() >= deadline {
                return StopLadderResult::ReleasedAlive;
            }
            let rem = deadline.saturating_duration_since(Instant::now());
            tokio::time::sleep(rem.min(Duration::from_millis(STOP_POLL_MS))).await;
        }
    }
    if request == StopRequestKind::None {
        return StopLadderResult::Held;
    }
    if !reprove().await {
        return if is_alive() {
            StopLadderResult::Unproven
        } else {
            StopLadderResult::Exited
        };
    }
    if !is_alive() {
        return StopLadderResult::Exited;
    }
    if is_released() {
        return StopLadderResult::ReleasedAlive;
    }
    let _ = signal(ProcessSignal::Kill);
    let killed_at = Instant::now();
    loop {
        if !is_alive() {
            return StopLadderResult::Forced;
        }
        if killed_at.elapsed() >= Duration::from_millis(KILL_CONFIRM_MS) {
            return StopLadderResult::KillFailed;
        }
        tokio::time::sleep(Duration::from_millis(STOP_POLL_MS)).await;
    }
}

// ---------- Exit records ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConsoleExitRecord {
    pub v: u64,
    pub pid: u32,
    #[serde(rename = "lockStartedAt")]
    pub lock_started_at: i64,
    pub outcome: String,
    pub killed: u64,
    pub at: i64,
}

const KNOWN_OUTCOMES: &[&str] = &[
    "clean",
    "deadline",
    "crash",
    "failed",
    "external",
    "forced-external",
];

pub fn exit_record_path(lock_file: &Path, pid: u32, lock_started_at: i64) -> PathBuf {
    lock_file
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(format!("console.exit.{pid}-{lock_started_at}.json"))
}

pub fn read_exit_record(lock_file: &Path, pid: u32, lock_started_at: i64) -> Option<String> {
    let target = exit_record_path(lock_file, pid, lock_started_at);
    let meta = match fs::symlink_metadata(&target) {
        Ok(m) => m,
        Err(err) if err.kind() == ErrorKind::NotFound => return None,
        Err(_) => return Some("unknown".into()),
    };
    if !meta.file_type().is_file() {
        return Some("unknown".into());
    }
    let Ok(text) = fs::read_to_string(&target) else {
        return Some("unknown".into());
    };
    let Ok(parsed) = serde_json::from_str::<ConsoleExitRecord>(&text) else {
        return Some("unknown".into());
    };
    if parsed.v != CONSOLE_EXIT_RECORD_VERSION
        || parsed.pid != pid
        || parsed.lock_started_at != lock_started_at
        || parsed.outcome.is_empty()
    {
        return Some("unknown".into());
    }
    if KNOWN_OUTCOMES.contains(&parsed.outcome.as_str()) {
        Some(parsed.outcome)
    } else {
        Some("unknown".into())
    }
}

pub fn write_forced_exit_record(lock_file: &Path, pid: u32, lock_started_at: i64) -> io::Result<bool> {
    if let Some(existing) = read_exit_record(lock_file, pid, lock_started_at) {
        if existing != "external" {
            return Ok(false);
        }
    }
    let target = exit_record_path(lock_file, pid, lock_started_at);
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let file_name = target.file_name().and_then(|n| n.to_str()).unwrap_or("console.exit.json");
    let staging = parent.join(format!(
        ".{file_name}.{}-{}.tmp",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    let record = ConsoleExitRecord {
        v: CONSOLE_EXIT_RECORD_VERSION,
        pid,
        lock_started_at,
        outcome: "forced-external".into(),
        killed: 0,
        at: now_epoch_ms(),
    };
    let payload = format!("{}\n", serde_json::to_string(&record).unwrap_or_default());
    let mut opts = OpenOptions::new();
    opts.create_new(true).write(true);
    #[cfg(unix)]
    opts.mode(CONSOLE_LOCK_FILE_MODE);
    let mut file = opts.open(&staging)?;
    if let Err(err) = file.write_all(payload.as_bytes()) {
        drop(file);
        let _ = fs::remove_file(&staging);
        return Err(err);
    }
    drop(file);
    #[cfg(unix)]
    let _ = fs::set_permissions(&staging, fs::Permissions::from_mode(CONSOLE_LOCK_FILE_MODE));
    if let Err(err) = fs::rename(&staging, &target) {
        let _ = fs::remove_file(&staging);
        return Err(err);
    }
    Ok(true)
}

pub fn read_console_ending(
    lock_file: &Path,
    pid: u32,
    lock_started_at: i64,
    lifecycle_wire: Option<u64>,
) -> String {
    read_console_ending_with_options(
        lock_file,
        pid,
        lock_started_at,
        lifecycle_wire,
        false,
        cfg!(target_os = "windows"),
    )
}

pub fn read_console_ending_with_options(
    lock_file: &Path,
    pid: u32,
    lock_started_at: i64,
    lifecycle_wire: Option<u64>,
    terminated_by_reader: bool,
    is_windows: bool,
) -> String {
    if let Some(outcome) = read_exit_record(lock_file, pid, lock_started_at) {
        return outcome;
    }
    if is_windows && terminated_by_reader {
        return "unrecorded".into();
    }
    if lifecycle_wire.is_some_and(|w| w >= 1) {
        "external".into()
    } else {
        "unrecorded".into()
    }
}

// ---------- Diagnostic descriptions (exact contract text) ----------

pub fn describe_lock_slot_quiescence_check(lock_file: &Path) -> String {
    let dir = lock_file
        .parent()
        .map(|p| p.display().to_string())
        .unwrap_or_default();
    [
        format!("Before deleting anything, make sure nothing else is using this Console data directory ({dir}):"),
        "  - quit the Fleet desktop app and any update in progress, and do not run fleet console start/stop/restart or serve for it meanwhile;".into(),
        "  - list remaining Fleet processes and check each one:  ps -A -o pid,lstart,command | grep -i fleet   (Windows: Get-CimInstance Win32_Process | Where-Object CommandLine -match 'fleet')".into(),
        "    a \"fleet console stop\" or \"start\" can be the one finishing the cleanup, not only \"serve\".".into(),
        "If a Fleet command, a Console, or the Fleet desktop app is still running, or you cannot tell what a listed entry is, leave the files in place.".into(),
    ]
    .join("\n")
}

pub fn describe_ownerless_console_lock(lock_file: &Path, reason: &str) -> String {
    format!(
        "Fleet Console lock {} has no readable owner ({reason}), so it was left in place.\n{}\nThen delete {} and start again.",
        lock_file.display(),
        describe_lock_slot_quiescence_check(lock_file),
        lock_file.display()
    )
}

pub fn describe_replaced_lock_author(lock_file: &Path, pid: u32) -> String {
    format!(
        "Fleet Console lock {} names pid {pid}, which is running but started after the lock was written: it is another program that reused the pid of a Console that has ended. The lock was left in place, and no Console starts beside it while that pid runs.\n{}\nIf pid {pid} is not a Fleet process, delete {} and start again; otherwise wait until it exits.",
        lock_file.display(),
        describe_lock_slot_quiescence_check(lock_file),
        lock_file.display()
    )
}

pub fn describe_refused_console_lock(lock_file: &Path, reason: &str) -> String {
    format!(
        "Refusing Fleet Console lock {}: {reason}. It was not removed; inspect it (ls -l {}) before starting Fleet Console.",
        lock_file.display(),
        lock_file.display()
    )
}

fn errno_name(err: &io::Error) -> String {
    #[cfg(unix)]
    {
        match err.raw_os_error() {
            Some(libc::EACCES) => "EACCES".into(),
            Some(libc::EPERM) => "EPERM".into(),
            Some(libc::ENOENT) => "ENOENT".into(),
            Some(libc::EISDIR) => "EISDIR".into(),
            Some(code) => format!("errno({code})"),
            None => "error".into(),
        }
    }
    #[cfg(not(unix))]
    {
        match err.kind() {
            ErrorKind::PermissionDenied => "EACCES".into(),
            ErrorKind::NotFound => "ENOENT".into(),
            _ => err
                .raw_os_error()
                .map(|c| format!("os_error({c})"))
                .unwrap_or_else(|| "error".into()),
        }
    }
}

pub type WaitReporter = Arc<dyn Fn(LifecycleWait) + Send + Sync>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ps_lstart_utc() {
        assert_eq!(
            parse_ps_lstart_utc("Fri Dec 25 00:45:12 2026\n"),
            Some(1798159512000)
        );
        assert_eq!(
            parse_ps_lstart_utc("  Mon Jan  5 09:08:07 2026 "),
            Some(1767604087000)
        );
        assert_eq!(parse_ps_lstart_utc("garbage"), None);
    }

    #[test]
    fn boot_session_comparison_requires_same_platform() {
        assert!(boot_sessions_differ(Some("darwin:aaa"), Some("darwin:bbb")));
        assert!(!boot_sessions_differ(Some("darwin:aaa"), Some("darwin:aaa")));
        assert!(boot_sessions_differ(Some("win32:12"), Some("win32:13")));
        assert!(!boot_sessions_differ(Some("win32:12"), Some("win32:12")));
        assert!(!boot_sessions_differ(Some("linux:aaa"), Some("darwin:bbb")));
        assert!(!boot_sessions_differ(Some("linux:aaa"), Some("win32:12")));
        assert!(!boot_sessions_differ(None, Some("darwin:bbb")));
    }

    #[test]
    fn windows_stop_route_and_ending_rules() {
        assert_eq!(
            decide_console_stop_route(false, true, StopAttemptDecision::Accepted),
            StopRequestKind::Signal
        );
        assert_eq!(
            decide_console_stop_route(true, false, StopAttemptDecision::Accepted),
            StopRequestKind::Signal
        );
        assert_eq!(
            decide_console_stop_route(true, true, StopAttemptDecision::Accepted),
            StopRequestKind::Delivered
        );
        assert_eq!(
            decide_console_stop_route(
                true,
                true,
                StopAttemptDecision::Uncertain {
                    observed: ConsoleObservedState::Stopping
                }
            ),
            StopRequestKind::Delivered
        );
        assert_eq!(
            decide_console_stop_route(
                true,
                true,
                StopAttemptDecision::Rejected {
                    observed: Some(ConsoleObservedState::Ready)
                }
            ),
            StopRequestKind::Signal
        );

        let missing = std::env::temp_dir().join("fleet-nonexistent-lock-dir/console.lock");
        assert_eq!(
            read_console_ending_with_options(&missing, 999999, 1, Some(1), true, true),
            "unrecorded"
        );
        assert_eq!(
            read_console_ending_with_options(&missing, 999999, 1, Some(1), false, true),
            "external"
        );
    }

    #[cfg(unix)]
    #[test]
    fn lock_observer_refuses_symlinks_and_bad_modes() {
        let tmp = std::env::temp_dir().join(format!("fleet-lock-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o700)).unwrap();

        let lock = tmp.join("console.lock");
        assert!(matches!(observe_lock_file(&lock), LockFileObservation::Absent));

        // Symlink must be refused.
        let target = tmp.join("other");
        fs::write(&target, "{}").unwrap();
        std::os::unix::fs::symlink(&target, &lock).unwrap();
        assert!(matches!(observe_lock_file(&lock), LockFileObservation::Refused { .. }));
        fs::remove_file(&lock).unwrap();

        // Trusted lock passes.
        let payload = serde_json::json!({
            "pid": std::process::id(),
            "host": "127.0.0.1",
            "port": 41234,
            "endpoint": "http://127.0.0.1:41234/",
            "startedAt": 1700000000000_i64,
            "token": "secret-tok",
            "version": "1.371.0"
        });
        fs::write(&lock, payload.to_string()).unwrap();
        fs::set_permissions(&lock, fs::Permissions::from_mode(0o600)).unwrap();
        match observe_lock_file(&lock) {
            LockFileObservation::Owner { untrusted, alive, .. } => {
                assert!(untrusted.is_none());
                assert!(alive);
            }
            other => panic!("expected trusted owner, got {other:?}"),
        }

        // World-readable mode must be untrusted.
        fs::set_permissions(&lock, fs::Permissions::from_mode(0o644)).unwrap();
        match observe_lock_file(&lock) {
            LockFileObservation::Owner { untrusted, .. } => {
                assert!(untrusted.is_some());
            }
            other => panic!("expected untrusted owner, got {other:?}"),
        }

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn pre_reclaim_version_boundary() {
        assert!(is_pre_reclaim_console_version("1.212.0"));
        assert!(is_pre_reclaim_console_version("1.200.5"));
        assert!(!is_pre_reclaim_console_version("1.212.1"));
        assert!(!is_pre_reclaim_console_version("1.371.0"));
        assert!(!is_pre_reclaim_console_version("1.212.0-exp.1"));
    }
}
