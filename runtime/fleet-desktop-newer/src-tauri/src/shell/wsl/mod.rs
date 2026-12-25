//! Managed WSL Console lifecycle, runtime installation/updates, and proof observation.
//!
//! Port of `runtime/fleet-desktop/src/wsl-console-manager.ts` :
//! - The packaged app shares `~/.fleet` and the lock `/tmp/fleet-console-<uid>-stable/console.lock` inside a
//!   distribution with the Electron Desktop and a terminal `fleet`.
//! - Development and test bundles keep runtime, data and lock under `~/.fleet-desktop-dev/<ownerId[..8]>` and never
//!   touch `~/.fleet`.
//! - Never signals Linux processes, never invokes `sudo`, never terminates/shuts down WSL
//!   distributions, and never runs a user-installed `fleet`.
#![allow(dead_code)]

pub mod host;
pub mod port;
pub mod procurement;
pub mod untar;

use std::{
    collections::{HashMap, HashSet},
    fs::{self, OpenOptions},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use crate::core::{env::DesktopEnv, log::Logger, types::ManagedConnection, BoxFuture};
use super::{
    environment::{
        DESKTOP_DEVELOPMENT_ENV, DESKTOP_OWNER_ID_ENV, DESKTOP_OWNER_KIND_ENV,
        DESKTOP_PROTOCOL_VERSION_ENV, DESKTOP_RESOURCE_ROOT_ENV, UPDATE_MANAGER_ENV,
    },
    lifecycle::{
        self, classify_management, now_epoch_ms, parse_owner_metadata, probe_health,
        request_console_stop, ConsoleManagedLifecycle, ConsoleManagementRelation, LockPayload,
        StopRequestAttempt, DESKTOP_PROTOCOL_VERSION,
    },
    runtime::{
        is_newer_console_version, load_node_runtime_manifest, read_managed_contract,
        NodeRuntimeManifest, NodeRuntimeTarget, CONSOLE_PACKAGE_NAME, CONSOLE_UPDATE_CAPABILITY,
        DESKTOP_RESOURCE_ROOT_MARKER,
    },
    supervisor::{origin_from_endpoint, ManagedLookupEntry},
};

#[allow(unused_imports)]
pub use self::{
    host::{
        archive_arguments, create_wsl_host, decode_wsl_text, is_quote_free_command,
        is_usable_wsl_distro_name, is_valid_linux_user, is_wsl2_unavailable_status,
        parse_wsl_distro_list, wsl_windows_path, WslDistro, WslHost, WslPipeSource, WslRunResult,
        WSL_DEFAULT_TIMEOUT_MS, WSL_LIST_TIMEOUT_MS,
    },
    port::{
        build_wsl_console_details, compute_wsl_unmanage, is_wsl_removable, is_wsl_unusable_error,
        BridgeWslInspectionDto, ManagedProofState, ManagedWslPort, ManagedWslTargetSnapshot,
    },
    procurement::{
        default_candidate_verifier, default_console_target_resolver,
        download_verified_node_archive, is_valid_wsl_console_version, read_console_tarball_meta,
        read_development_wsl_environment, verify_wsl_candidate_tarball, CandidateVerifier,
        ConsoleTargetResolver, DelegatedArtifact, TarballFetcher, WslConsoleTarget, WslTarballMeta,
    },
    untar::WSL_NODE_UNTAR_SOURCE,
};

const LOOPBACK_HOST: &str = "127.0.0.1";
const BUILD_TOOLS: [&str; 3] = ["python3", "make", "g++"];
const INSTALL_TIMEOUT_MS: u64 = 15 * 60_000;
const TRANSFER_TIMEOUT_MS: u64 = 5 * 60_000;
const DISCOVERY_RETRY_MS: u64 = 5_000;
const TARGET_CACHE_OK_MS: u64 = 60 * 60_000;
const TARGET_CACHE_FAIL_MS: u64 = 60_000;
const QUIT_LIST_ATTEMPTS: usize = 3;
const QUIT_LIST_RETRY_DELAY_MS: u64 = 250;
const QUIT_LIST_BUDGET_MS: u64 = 10_000;
const DEFAULT_PROBE_TIMEOUT_MS: u64 = 2_500;
const DEFAULT_START_TIMEOUT_MS: u64 = 60_000;
const DEFAULT_STOP_TIMEOUT_MS: u64 = 30_000;
const DEFAULT_QUIT_WAIT_MS: u64 = 15_000;
const UPDATE_CONTRACT_TIMEOUT_MS: u64 = 5_000;

/// Returns the managed-connection key of a registered WSL Console (`"wsl:<id>"`).
pub fn wsl_connection_key(id: &str) -> String {
    format!("wsl:{id}")
}

pub fn is_wsl_connection_key(key: &str) -> bool {
    key.starts_with("wsl:")
}

/// Returns the default WSL Fleet directory inside the Linux user's home:
/// - packaged: `.fleet`, shared with the Electron Desktop and a terminal `fleet`
/// - development / test bundle: `.fleet-desktop-dev/<owner_id[..8]>`
pub fn default_fleet_directory(packaged: bool, owner_id: &str) -> String {
    if packaged {
        ".fleet".to_string()
    } else {
        let prefix: String = owner_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .take(8)
            .collect();
        let suffix = if prefix.is_empty() {
            "dev".to_string()
        } else {
            prefix
        };
        format!(".fleet-desktop-dev/{suffix}")
    }
}

/// Validates a relative WSL Fleet directory. Development and test bundles never get the shared `.fleet`.
pub fn validate_fleet_directory(dir: &str, development: bool) -> Result<(), String> {
    if dir.is_empty() || dir.starts_with('/') || dir.ends_with('/') || dir.contains('\\') {
        return Err("wsl_fleet_directory_invalid".into());
    }
    if !dir
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'/' | b'-'))
    {
        return Err("wsl_fleet_directory_invalid".into());
    }
    let segments: Vec<&str> = dir.split('/').collect();
    if segments.iter().any(|s| s.is_empty() || *s == "." || *s == "..") {
        return Err("wsl_fleet_directory_invalid".into());
    }
    if development && segments[0] == ".fleet" {
        return Err("wsl_shipped_fleet_directory_refused".into());
    }
    Ok(())
}

// ---------- Public data types ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum MaintenanceKind {
    #[serde(rename = "node-only")]
    NodeOnly,
    #[serde(rename = "migrate-legacy")]
    MigrateLegacy,
}

impl MaintenanceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NodeOnly => "node-only",
            Self::MigrateLegacy => "migrate-legacy",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MaintenanceOffer {
    pub kind: MaintenanceKind,
    pub installed: String,
    pub target: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VersionSpan {
    pub installed: String,
    pub target: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConsoleRuntimeUpdate {
    pub node: VersionSpan,
    pub console: VersionSpan,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WslConsolePhase {
    Installing,
    Starting,
    Stopping,
    Restarting,
    Updating,
}

impl WslConsolePhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Installing => "installing",
            Self::Starting => "starting",
            Self::Stopping => "stopping",
            Self::Restarting => "restarting",
            Self::Updating => "updating",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WslConsoleFailure {
    BuildTools,
    Download,
    Install,
    Start,
    OtherOwner,
    Unverified,
    Stop,
}

impl WslConsoleFailure {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::BuildTools => "build-tools",
            Self::Download => "download",
            Self::Install => "install",
            Self::Start => "start",
            Self::OtherOwner => "other-owner",
            Self::Unverified => "unverified",
            Self::Stop => "stop",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ConsoleManagedFailure {
    BuildTools,
    Download,
    Install,
    Start,
    OtherOwner,
    Stop,
}

impl ConsoleManagedFailure {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::BuildTools => "build-tools",
            Self::Download => "download",
            Self::Install => "install",
            Self::Start => "start",
            Self::OtherOwner => "other-owner",
            Self::Stop => "stop",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConsoleManagedDetail {
    pub installing: bool,
    pub failure: Option<ConsoleManagedFailure>,
    pub unverified: bool,
    pub takeover: bool,
    pub maintenance: Option<MaintenanceOffer>,
    pub updating: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WslArch {
    X64,
    Arm64,
}

impl WslArch {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::X64 => "x64",
            Self::Arm64 => "arm64",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WslConsoleRecord {
    pub id: String,
    pub distro: String,
    pub user: String,
    pub uid: u32,
    pub home: String,
    pub arch: WslArch,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missing_tools: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WslConsoleView {
    pub key: String,
    pub distro: String,
    pub origin: Option<String>,
    pub version: Option<String>,
    pub management: ConsoleManagementRelation,
    pub lifecycle: Option<ConsoleManagedLifecycle>,
    pub phase: Option<WslConsolePhase>,
    pub phase_started_at: Option<i64>,
    pub missing_tools: Option<Vec<String>>,
    pub identity_proven: bool,
    pub installing: bool,
    pub failure: Option<WslConsoleFailure>,
    pub takeover: bool,
    pub update: Option<ConsoleRuntimeUpdate>,
    pub maintenance: Option<MaintenanceOffer>,
    pub updating: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WslDistroStatus {
    pub name: String,
    pub version: Option<u8>,
    pub running: bool,
    pub managed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WslRuntimeState {
    Ready,
    Missing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WslExistingConsole {
    None,
    Stale,
    Cli,
    ThisDesktop,
    OtherDesktop,
    Unknown,
}

impl WslExistingConsole {
    fn from_management(rel: ConsoleManagementRelation) -> Self {
        match rel {
            ConsoleManagementRelation::ThisDesktop => Self::ThisDesktop,
            ConsoleManagementRelation::OtherDesktop => Self::OtherDesktop,
            ConsoleManagementRelation::Cli => Self::Cli,
            ConsoleManagementRelation::Unknown => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WslInspection {
    pub distro: String,
    pub user: String,
    pub version: Option<u8>,
    pub runtime: WslRuntimeState,
    pub runtime_directory: String,
    pub missing_tools: Vec<String>,
    pub existing: WslExistingConsole,
    pub own_fleet: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WslStartupTarget {
    pub key: String,
    pub distro: String,
}

impl From<WslStartupTarget> for super::windows_startup::StartupTarget {
    fn from(value: WslStartupTarget) -> Self {
        Self {
            key: value.key,
            distro: value.distro,
        }
    }
}

pub type AsyncUnitCallback = Arc<dyn Fn() -> BoxFuture<Result<(), String>> + Send + Sync>;

pub struct DelegatedWslUpdate {
    pub connection: ManagedConnection,
    pub server_id: String,
    pub from_version: String,
    pub target_version: String,
    pub artifact: Option<DelegatedArtifact>,
    pub claim: AsyncUnitCallback,
    pub permit: AsyncUnitCallback,
}

pub enum WslUpdateIntent {
    Delegated(DelegatedWslUpdate),
    Maintenance(MaintenanceKind),
}

pub type NodeManifestProvider = Arc<dyn Fn() -> Result<NodeRuntimeManifest, String> + Send + Sync>;
pub type ConsoleTarballProvider = Arc<dyn Fn() -> BoxFuture<Result<PathBuf, String>> + Send + Sync>;
pub type NodeArchiveDownloader = Arc<
    dyn Fn(PathBuf, NodeRuntimeManifest, NodeRuntimeTarget) -> BoxFuture<Result<PathBuf, String>>
        + Send
        + Sync,
>;
pub type MaintenanceConfirmer =
    Arc<dyn Fn(String, MaintenanceOffer) -> BoxFuture<bool> + Send + Sync>;
pub type ChangeCallback = Arc<dyn Fn() + Send + Sync>;

pub struct WslConsoleManagerOptions {
    pub host: Arc<dyn WslHost>,
    pub owner_id: String,
    pub registry_file: PathBuf,
    pub cache_directory: PathBuf,
    /// Relative Fleet directory inside the Linux user's home (`.fleet` or `.fleet-desktop-dev/<owner8>`).
    /// Must NOT be `.fleet` or inside `.fleet/`.
    pub fleet_directory: String,
    pub desktop_version: String,
    pub development: bool,
    pub package_name: String,
    pub node_manifest: NodeManifestProvider,
    pub console_tarball: ConsoleTarballProvider,
    pub console_target: Option<ConsoleTargetResolver>,
    pub verify_candidate: Option<CandidateVerifier>,
    pub node_downloader: Option<NodeArchiveDownloader>,
    pub confirm_maintenance: Option<MaintenanceConfirmer>,
    pub system_ca: bool,
    pub extra_environment: HashMap<String, String>,
    pub log: Logger,
    pub on_change: Option<ChangeCallback>,
    pub probe_timeout_ms: u64,
    pub start_timeout_ms: u64,
    pub stop_timeout_ms: u64,
    pub quit_wait_ms: u64,
    pub quit_list_retry_delay_ms: u64,
}

/// Projects a [`WslConsoleView`] into the dialog detail shape (`wslConsoleDetail`).
/// A start refused because the look could not judge travels as `other-owner` + `unverified = true`.
pub fn wsl_console_detail(view: &WslConsoleView) -> ConsoleManagedDetail {
    let (failure, unverified) = match view.failure {
        Some(WslConsoleFailure::Unverified) => (Some(ConsoleManagedFailure::OtherOwner), true),
        Some(WslConsoleFailure::BuildTools) => (Some(ConsoleManagedFailure::BuildTools), false),
        Some(WslConsoleFailure::Download) => (Some(ConsoleManagedFailure::Download), false),
        Some(WslConsoleFailure::Install) => (Some(ConsoleManagedFailure::Install), false),
        Some(WslConsoleFailure::Start) => (Some(ConsoleManagedFailure::Start), false),
        Some(WslConsoleFailure::OtherOwner) => (Some(ConsoleManagedFailure::OtherOwner), false),
        Some(WslConsoleFailure::Stop) => (Some(ConsoleManagedFailure::Stop), false),
        None => (None, false),
    };
    ConsoleManagedDetail {
        installing: view.installing,
        failure,
        unverified,
        takeover: view.takeover,
        maintenance: view.maintenance.clone(),
        updating: view.updating,
    }
}

// ---------- Internal state types ----------

#[derive(Debug, Clone)]
struct Layout {
    fleet: String,
    runtime: String,
    node: String,
    pkg: String,
    cli: String,
    /// Told to the Console only when it is not the standard folder.
    data: Option<String>,
    lock: String,
}

#[derive(Debug, Clone)]
struct Observed {
    management: ConsoleManagementRelation,
    lifecycle: Option<ConsoleManagedLifecycle>,
    identity_proven: bool,
    origin: Option<String>,
    version: Option<String>,
    lock: Option<LockPayload>,
    unverified: bool,
}

fn observed_stopped() -> Observed {
    Observed {
        management: ConsoleManagementRelation::ThisDesktop,
        lifecycle: Some(ConsoleManagedLifecycle::Stopped),
        identity_proven: false,
        origin: None,
        version: None,
        lock: None,
        unverified: false,
    }
}

fn observed_unknown() -> Observed {
    Observed {
        management: ConsoleManagementRelation::Unknown,
        lifecycle: None,
        identity_proven: false,
        origin: None,
        version: None,
        lock: None,
        unverified: false,
    }
}

fn observed_unread() -> Observed {
    Observed {
        unverified: true,
        ..observed_unknown()
    }
}

#[derive(Debug, Clone)]
struct RuntimeProbe {
    ok: bool,
    node: bool,
    console: bool,
    node_version: String,
    console_version: String,
    missing_tools: Vec<String>,
    has_rollback: bool,
}

#[derive(Debug, Clone)]
struct BusyEntry {
    phase: WslConsolePhase,
    started_at: i64,
}

#[derive(Debug, Clone)]
struct InstalledVersions {
    node_version: String,
    console_version: String,
}

#[derive(Debug, Clone)]
struct DiscoverySlot<T> {
    value: Option<T>,
    pending: bool,
    retry_at: Option<Instant>,
}

impl<T> Default for DiscoverySlot<T> {
    fn default() -> Self {
        Self {
            value: None,
            pending: false,
            retry_at: None,
        }
    }
}

#[derive(Debug, Clone)]
struct RuntimeDiscovery {
    lock: LockPayload,
    installed: DiscoverySlot<InstalledVersions>,
    legacy: DiscoverySlot<bool>,
}

struct TargetCacheEntry {
    until: Instant,
    pending: bool,
    resolved: Option<WslConsoleTarget>,
}

struct ManagerState {
    records: Vec<WslConsoleRecord>,
    busy: HashMap<String, BusyEntry>,
    target_cache: Option<TargetCacheEntry>,
    discoveries: HashMap<String, RuntimeDiscovery>,
    running_failures: HashSet<String>,
    failures: HashMap<String, WslConsoleFailure>,
    inspections: HashMap<String, WslConsoleRecord>,
    in_flight: HashMap<String, watch::Receiver<bool>>,
    last_running_distros: HashSet<String>,
    last_seen: String,
}

pub struct WslConsoleManager {
    options: WslConsoleManagerOptions,
    on_change: Mutex<Option<ChangeCallback>>,
    state: Mutex<ManagerState>,
    quitting: AtomicBool,
    watch_cancel: Mutex<Option<CancellationToken>>,
}

struct ExclusiveGuard {
    manager: Arc<WslConsoleManager>,
    key: String,
    phase: WslConsolePhase,
    tx: Option<watch::Sender<bool>>,
    failed: bool,
}

impl Drop for ExclusiveGuard {
    fn drop(&mut self) {
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(true);
        }
        {
            let mut st = self.manager.state.lock();
            if self.failed && self.phase == WslConsolePhase::Updating {
                if let Some(&f) = st.failures.get(&self.key) {
                    if f != WslConsoleFailure::Start {
                        st.running_failures.insert(self.key.clone());
                    }
                }
            }
            st.in_flight.remove(&self.key);
            st.discoveries.remove(&self.key);
            st.busy.remove(&self.key);
        }
        self.manager.notify_change();
    }
}

impl WslConsoleManager {
    pub fn new(options: WslConsoleManagerOptions) -> Result<Arc<Self>, String> {
        validate_fleet_directory(&options.fleet_directory, options.development)?;
        let records = load_registry_records(&options.registry_file);
        let on_change = options.on_change.clone();
        Ok(Arc::new(Self {
            options,
            on_change: Mutex::new(on_change),
            state: Mutex::new(ManagerState {
                records,
                busy: HashMap::new(),
                target_cache: None,
                discoveries: HashMap::new(),
                running_failures: HashSet::new(),
                failures: HashMap::new(),
                inspections: HashMap::new(),
                in_flight: HashMap::new(),
                last_running_distros: HashSet::new(),
                last_seen: String::new(),
            }),
            quitting: AtomicBool::new(false),
            watch_cancel: Mutex::new(None),
        }))
    }

    /// Standard constructor wired from [`DesktopEnv`]. Returns `Ok(None)` off Windows.
    pub fn from_desktop_env(
        env: Arc<DesktopEnv>,
        owner_id: String,
        desktop_version: String,
        confirm_maintenance: Option<MaintenanceConfirmer>,
        on_change: Option<ChangeCallback>,
        log: Logger,
    ) -> Result<Option<Arc<Self>>, String> {
        let Some(host) = create_wsl_host() else {
            return Ok(None);
        };
        let cache_directory = env.user_data.join("wsl-runtime-cache");
        let registry_file = env.user_data.join("wsl-consoles.json");
        let fleet_directory = default_fleet_directory(env.packaged, &owner_id);
        let system_ca = std::env::var("FLEET_CONSOLE_NO_SYSTEM_CA").as_deref() != Ok("1");
        let extra_environment = if env.packaged {
            HashMap::new()
        } else {
            read_development_wsl_environment(
                std::env::var("FLEET_DESKTOP_WSL_CONSOLE_ENV").ok().as_deref(),
            )
        };
        let target_resolver = default_console_target_resolver(env.clone(), cache_directory.clone());
        let tarball_resolver = target_resolver.clone();
        let console_tarball: ConsoleTarballProvider = Arc::new(move || {
            let resolve = tarball_resolver.clone();
            Box::pin(async move {
                let target = resolve().await?;
                (target.tarball)(None).await
            })
        });
        let env_for_manifest = env.clone();
        let node_manifest: NodeManifestProvider =
            Arc::new(move || load_node_runtime_manifest(&env_for_manifest));

        let manager = Self::new(WslConsoleManagerOptions {
            host,
            owner_id,
            registry_file,
            cache_directory,
            fleet_directory,
            desktop_version,
            development: !env.packaged,
            package_name: CONSOLE_PACKAGE_NAME.to_string(),
            node_manifest,
            console_tarball,
            console_target: Some(target_resolver),
            verify_candidate: Some(default_candidate_verifier()),
            node_downloader: None,
            confirm_maintenance,
            system_ca,
            extra_environment,
            log,
            on_change,
            probe_timeout_ms: DEFAULT_PROBE_TIMEOUT_MS,
            start_timeout_ms: DEFAULT_START_TIMEOUT_MS,
            stop_timeout_ms: DEFAULT_STOP_TIMEOUT_MS,
            quit_wait_ms: DEFAULT_QUIT_WAIT_MS,
            quit_list_retry_delay_ms: QUIT_LIST_RETRY_DELAY_MS,
        })?;
        Ok(Some(manager))
    }

    pub fn set_on_change(&self, cb: ChangeCallback) {
        *self.on_change.lock() = Some(cb);
    }

    /// Only registered distributions still present on Windows. Listing never wakes them.
    pub async fn startup_targets(&self) -> Result<Vec<WslStartupTarget>, String> {
        let records = self.state.lock().records.clone();
        if records.is_empty() {
            return Ok(Vec::new());
        }
        let available: HashSet<String> = self
            .read_distros()
            .await?
            .into_iter()
            .map(|d| d.name)
            .collect();
        Ok(records
            .into_iter()
            .filter(|r| available.contains(&r.distro))
            .map(|r| WslStartupTarget {
                key: r.id,
                distro: r.distro,
            })
            .collect())
    }

    /// Distributions as `wsl.exe` lists them, with which ones are already managed.
    /// Starts no distribution. Errors with `"wsl_list_failed"` when `wsl.exe` cannot list them.
    pub async fn distros(&self) -> Result<Vec<WslDistroStatus>, String> {
        let listed = self.read_distros().await?;
        let managed: HashSet<String> = self
            .state
            .lock()
            .records
            .iter()
            .map(|r| r.distro.clone())
            .collect();
        Ok(listed
            .into_iter()
            .map(|d| {
                let is_managed = managed.contains(&d.name);
                WslDistroStatus {
                    name: d.name,
                    version: d.version,
                    running: d.running,
                    managed: is_managed,
                }
            })
            .collect())
    }

    /// True only when `wsl.exe --status` definitively reports WSL 2 is unavailable. Starts no distro.
    pub async fn wsl2_unavailable(&self) -> bool {
        self.options.host.wsl2_unavailable().await
    }

    /// Origins of managed Consoles that proved themselves just now.
    pub async fn origins(self: &Arc<Self>) -> Result<Vec<String>, String> {
        Ok(self
            .list()
            .await?
            .into_iter()
            .filter(|v| v.identity_proven)
            .filter_map(|v| v.origin)
            .collect())
    }

    /// Proven running Consoles this Desktop manages.
    pub async fn managed_browsers(&self) -> Result<Vec<ManagedConnection>, String> {
        Ok(self
            .managed_browser_lookup()
            .await?
            .into_iter()
            .filter_map(|entry| match entry {
                ManagedLookupEntry::Proven(conn) => Some(conn),
                ManagedLookupEntry::Unverified { .. } => None,
            })
            .collect())
    }

    /// Each registered Console as one look judges it, for Fleet Browser and Computer Use hosts.
    /// Never wakes a stopped distribution. Throws `"wsl_list_failed"` when `wsl.exe` cannot list.
    pub async fn managed_browser_lookup(&self) -> Result<Vec<ManagedLookupEntry>, String> {
        let records = self.state.lock().records.clone();
        if records.is_empty() {
            return Ok(Vec::new());
        }
        let listed = self.read_distros().await?;
        let running: HashSet<String> = listed
            .into_iter()
            .filter(|d| d.running)
            .map(|d| d.name)
            .collect();
        let mut entries = Vec::new();
        for record in records {
            if !running.contains(&record.distro) {
                continue;
            }
            let key = wsl_connection_key(&record.id);
            let seen = self.observe(&record).await;
            if seen.management == ConsoleManagementRelation::ThisDesktop
                && seen.identity_proven
                && seen.lifecycle == Some(ConsoleManagedLifecycle::Running)
            {
                if let (Some(origin), Some(lock)) = (&seen.origin, &seen.lock) {
                    entries.push(ManagedLookupEntry::Proven(ManagedConnection {
                        key,
                        origin: origin.clone(),
                        token: lock.token.clone(),
                        owner_id: self.options.owner_id.clone(),
                        access_path: "wsl".to_string(),
                    }));
                    continue;
                }
            }
            if seen.unverified
                && (seen.lock.is_none()
                    || seen.management == ConsoleManagementRelation::ThisDesktop)
            {
                entries.push(ManagedLookupEntry::Unverified {
                    key,
                    token: seen.lock.map(|l| l.token),
                });
            }
        }
        Ok(entries)
    }

    /// Lists every registered WSL Console. Stopped distributions are reported `stopped` without
    /// touching their files (never wakes a stopped distribution).
    pub async fn list(self: &Arc<Self>) -> Result<Vec<WslConsoleView>, String> {
        let records = self.state.lock().records.clone();
        if records.is_empty() {
            return Ok(Vec::new());
        }
        let listed = self.read_distros().await?;
        let running: HashSet<String> = listed
            .into_iter()
            .filter(|d| d.running)
            .map(|d| d.name)
            .collect();

        let mut views = Vec::with_capacity(records.len());
        for record in records {
            let seen = if running.contains(&record.distro) {
                self.observe(&record).await
            } else {
                observed_stopped()
            };

            let (phase, phase_started_at) = {
                let st = self.state.lock();
                match st.busy.get(&record.id) {
                    Some(b) => (Some(b.phase), Some(b.started_at)),
                    None => (None, None),
                }
            };

            if seen.lifecycle != Some(ConsoleManagedLifecycle::Running) {
                self.invalidate_versions(&record.id);
            } else {
                {
                    let mut st = self.state.lock();
                    if !st.running_failures.contains(&record.id) {
                        st.failures.remove(&record.id);
                    }
                }
                if seen.management == ConsoleManagementRelation::ThisDesktop
                    && seen.identity_proven
                    && record.missing_tools.is_some()
                {
                    self.set_missing_tools(&record.id, None, false);
                }
            }

            let eligible = phase.is_none()
                && !self.quitting.load(Ordering::SeqCst)
                && seen.management == ConsoleManagementRelation::ThisDesktop
                && seen.identity_proven
                && seen.lifecycle == Some(ConsoleManagedLifecycle::Running);

            let (update, maintenance) = if eligible {
                if let (Some(origin), Some(lock)) = (seen.origin.as_deref(), seen.lock.as_ref()) {
                    let discovery = self.refresh_versions(&record, origin, lock);
                    let update = discovery
                        .as_ref()
                        .and_then(|d| d.installed.value.as_ref())
                        .and_then(|inst| self.cached_update(inst));
                    let legacy = discovery
                        .as_ref()
                        .and_then(|d| d.legacy.value)
                        .unwrap_or(false);
                    let maintenance = update
                        .as_ref()
                        .and_then(|u| self.maintenance_offer(u, legacy));
                    (update, maintenance)
                } else {
                    (None, None)
                }
            } else {
                (None, None)
            };

            let (failure, current_missing_tools) = {
                let st = self.state.lock();
                let fail = st.failures.get(&record.id).copied();
                let tools = st
                    .records
                    .iter()
                    .find(|r| r.id == record.id)
                    .and_then(|r| r.missing_tools.clone());
                (fail, tools)
            };

            let lifecycle = match phase {
                Some(WslConsolePhase::Stopping) => Some(ConsoleManagedLifecycle::Stopping),
                Some(_) => Some(ConsoleManagedLifecycle::Starting),
                None if failure.is_some()
                    && seen.lifecycle == Some(ConsoleManagedLifecycle::Stopped) =>
                {
                    Some(ConsoleManagedLifecycle::Failed)
                }
                None => seen.lifecycle,
            };

            views.push(WslConsoleView {
                key: record.id.clone(),
                distro: record.distro.clone(),
                origin: if seen.identity_proven {
                    seen.origin
                } else {
                    None
                },
                version: seen.version,
                management: seen.management,
                lifecycle,
                phase,
                phase_started_at,
                missing_tools: current_missing_tools,
                identity_proven: seen.identity_proven,
                installing: phase == Some(WslConsolePhase::Installing),
                failure: if phase.is_some() { None } else { failure },
                takeover: phase.is_none()
                    && seen.management == ConsoleManagementRelation::Cli
                    && seen.identity_proven,
                update,
                maintenance,
                updating: phase == Some(WslConsolePhase::Updating),
            });
        }

        Ok(views)
    }

    /// Looks inside one distribution. This is the person's explicit step, so a stopped distribution
    /// starts here (and ONLY here / on `check_tools` / on `start`).
    pub async fn inspect(&self, distro: &str) -> Result<WslInspection, String> {
        let listed = self
            .options
            .host
            .distros()
            .await
            .into_iter()
            .find(|entry| entry.name == distro)
            .ok_or_else(|| "wsl_distro_unknown".to_string())?;

        let script = format!(
            r#"
echo user=$(id -un); echo uid=$(id -u); echo home=$HOME; echo machine=$(uname -m)
for tool in {tools}; do command -v "$tool" >/dev/null 2>&1 || echo "missing_$(echo "$tool" | tr -c 'a-z0-9\n' '_')=1"; done
shell=$(getent passwd "$(id -un)" | cut -d: -f7); [ -x "$shell" ] || shell=/bin/sh
own=$(timeout 20 setsid -w "$shell" -lic 'printf "\n__FLEET_OWN__%s\n" "$(command -v fleet 2>/dev/null)"' 2>/dev/null </dev/null | sed -n 's/^__FLEET_OWN__//p' | grep '^/' | grep -v '^/mnt/' | tail -1)
[ -n "$own" ] && echo own_fleet=1
echo slots=$(ls -d /tmp/fleet-console-*-stable 2>/dev/null | tr '\n' ' ')
"#,
            tools = BUILD_TOOLS.join(" ")
        );

        let result = self
            .options
            .host
            .sh(distro, None, &script, Some(45_000))
            .await?;
        let read = parse_key_value_fields(&result.stdout);
        let user = read.get("user").cloned().unwrap_or_default();
        let uid: Option<u32> = read.get("uid").and_then(|s| s.parse().ok());
        let home = read.get("home").cloned().unwrap_or_default();
        let arch = match read.get("machine").map(String::as_str) {
            Some("x86_64") => Some(WslArch::X64),
            Some("aarch64") => Some(WslArch::Arm64),
            _ => None,
        };
        if result.code != Some(0)
            || !is_valid_linux_user(&user)
            || uid.is_none()
            || !is_valid_linux_path(&home)
            || arch.is_none()
        {
            self.options.log.error(format!(
                "wsl inspect {distro} unusable: code={:?} user={user} uid={:?} home={home} machine={:?} {}",
                result.code,
                read.get("uid"),
                read.get("machine"),
                tail_str(&result.stderr, 300)
            ));
            return Err("wsl_distro_unusable".into());
        }
        let uid = uid.unwrap();
        let arch = arch.unwrap();
        let missing_tools: Vec<String> = BUILD_TOOLS
            .iter()
            .filter(|tool| {
                let key = format!("missing_{}", sanitize_tool_key(tool));
                read.contains_key(&key)
            })
            .map(|t| (*t).to_string())
            .collect();

        let base_record = WslConsoleRecord {
            id: uuid::Uuid::new_v4().to_string(),
            distro: distro.to_string(),
            user: user.clone(),
            uid,
            home,
            arch,
            missing_tools: None,
        };
        let rt = self.runtime(&base_record).await;
        let runtime_ready = rt.node && rt.console;
        let record = if rt.console {
            base_record.clone()
        } else {
            WslConsoleRecord {
                missing_tools: Some(missing_tools.clone()),
                ..base_record.clone()
            }
        };
        self.state
            .lock()
            .inspections
            .insert(distro.to_string(), record);

        // Consoles already in the standard slots of this distribution, by who manages them. Development looks only at its own.
        let layout = self.layout(&base_record);
        let slots: Vec<String> = if self.options.development {
            vec![layout.lock.clone()]
        } else {
            read.get("slots").map(String::as_str).unwrap_or_default().split(' ')
                .filter(|slot| slot.strip_prefix("/tmp/fleet-console-").and_then(|rest| rest.strip_suffix("-stable")).is_some_and(|uid| !uid.is_empty() && uid.bytes().all(|b| b.is_ascii_digit())))
                .map(|slot| format!("{slot}/console.lock"))
                .collect()
        };
        let mut found = Vec::new();
        for lock in &slots {
            let seen = self.observe_lock(&base_record, lock).await;
            found.push(if seen.management == ConsoleManagementRelation::Unknown {
                WslExistingConsole::Unknown
            } else if seen.lock.is_none() {
                WslExistingConsole::None
            } else if seen.identity_proven || seen.lifecycle != Some(ConsoleManagedLifecycle::Stopped) {
                WslExistingConsole::from_management(seen.management)
            } else {
                WslExistingConsole::Stale
            });
        }
        let existing = [
            WslExistingConsole::from_management(ConsoleManagementRelation::OtherDesktop),
            WslExistingConsole::from_management(ConsoleManagementRelation::ThisDesktop),
            WslExistingConsole::from_management(ConsoleManagementRelation::Cli),
            WslExistingConsole::Unknown,
            WslExistingConsole::Stale,
        ]
        .into_iter()
        .find(|kind| found.contains(kind))
        .unwrap_or(WslExistingConsole::None);

        Ok(WslInspection {
            distro: distro.to_string(),
            user,
            version: listed.version,
            runtime: if runtime_ready {
                WslRuntimeState::Ready
            } else {
                WslRuntimeState::Missing
            },
            runtime_directory: layout.runtime,
            missing_tools,
            existing,
            own_fleet: read.contains_key("own_fleet"),
        })
    }

    /// Registers a distribution the person just inspected. Starts and installs nothing.
    pub fn add(&self, distro: &str) -> Result<WslConsoleRecord, String> {
        let record = {
            let mut st = self.state.lock();
            if let Some(existing) = st.records.iter().find(|r| r.distro == distro) {
                return Ok(existing.clone());
            }
            let record = st
                .inspections
                .get(distro)
                .cloned()
                .ok_or_else(|| "wsl_distro_not_inspected".to_string())?;
            st.records.push(record.clone());
            record
        };
        self.save(true)?;
        Ok(record)
    }

    /// Forgets the registration only. Console data, installed runtime, and the distribution stay.
    pub async fn remove(self: &Arc<Self>, key: &str) -> Result<bool, String> {
        let views = self.list().await?;
        let Some(view) = views.into_iter().find(|entry| entry.key == key) else {
            return Ok(false);
        };
        if self.quitting.load(Ordering::SeqCst) {
            return Ok(false);
        }
        let is_busy = self.state.lock().busy.contains_key(key);
        if is_busy
            || (view.management == ConsoleManagementRelation::ThisDesktop
                && view.lifecycle != Some(ConsoleManagedLifecycle::Stopped)
                && view.lifecycle != Some(ConsoleManagedLifecycle::Failed))
        {
            return Ok(false);
        }
        {
            let mut st = self.state.lock();
            st.records.retain(|r| r.id != key);
            st.failures.remove(key);
            st.running_failures.remove(key);
            st.discoveries.remove(key);
        }
        self.save(true)?;
        Ok(true)
    }

    /// Explicit user-initiated build-tool re-check. May wake a stopped distribution.
    pub async fn check_tools(&self, key: &str) -> Result<Vec<String>, String> {
        let record = self.record(key)?;
        if self.quitting.load(Ordering::SeqCst) {
            return Err("wsl_console_quitting".into());
        }
        if self.state.lock().busy.contains_key(&record.id) {
            return Err("wsl_console_busy".into());
        }
        let present = self.runtime(&record).await;
        if !present.ok {
            return Err("wsl_check_tools_failed".into());
        }
        if present.console {
            self.set_missing_tools(&record.id, None, false);
            {
                let mut st = self.state.lock();
                if st.failures.get(&record.id) == Some(&WslConsoleFailure::BuildTools) {
                    st.failures.remove(&record.id);
                }
            }
            self.notify_change();
            return Ok(Vec::new());
        }
        self.set_missing_tools(&record.id, Some(present.missing_tools.clone()), false);
        if present.missing_tools.is_empty() {
            let mut st = self.state.lock();
            if st.failures.get(&record.id) == Some(&WslConsoleFailure::BuildTools) {
                st.failures.remove(&record.id);
            }
        }
        self.notify_change();
        Ok(present.missing_tools)
    }

    pub async fn start(self: &Arc<Self>, key: &str) -> Result<String, String> {
        let record = self.record(key)?;
        self.exclusive(&record, WslConsolePhase::Starting, async {
            self.start_locked(&record).await
        })
        .await
    }

    async fn start_locked(&self, record: &WslConsoleRecord) -> Result<String, String> {
        let before = self.observe(record).await;
        if before.management == ConsoleManagementRelation::ThisDesktop
            && before.lifecycle == Some(ConsoleManagedLifecycle::Running)
        {
            if let Some(origin) = before.origin {
                return Ok(origin);
            }
        }
        if before.lifecycle != Some(ConsoleManagedLifecycle::Stopped) {
            let reason = if before.unverified {
                WslConsoleFailure::Unverified
            } else {
                WslConsoleFailure::OtherOwner
            };
            return Err(self.fail(record, reason));
        }
        self.ensure_runtime(record).await?;
        self.launch(record).await
    }

    async fn launch(&self, record: &WslConsoleRecord) -> Result<String, String> {
        if self.quitting.load(Ordering::SeqCst) {
            return Err("wsl_console_quitting".into());
        }
        if self.current_phase(&record.id) == Some(WslConsolePhase::Installing) {
            self.set_phase(&record.id, WslConsolePhase::Starting);
        }
        let script = self.launch_script(record);
        let launched = self
            .options
            .host
            .sh(&record.distro, Some(&record.user), &script, Some(60_000))
            .await
            .map_err(|err| {
                self.options
                    .log
                    .error(format!("wsl start {}: {err}", record.distro));
                self.fail(record, WslConsoleFailure::Start)
            })?;
        if launched.code != Some(0) || !launched.stdout.contains("launched") {
            self.options.log.error(format!(
                "wsl start {}: {}",
                record.distro,
                tail_str(&launched.stderr, 400)
            ));
            return Err(self.fail(record, WslConsoleFailure::Start));
        }
        let deadline = Instant::now() + Duration::from_millis(self.options.start_timeout_ms);
        while Instant::now() < deadline {
            let seen = self.observe(record).await;
            if seen.management == ConsoleManagementRelation::ThisDesktop
                && seen.lifecycle == Some(ConsoleManagedLifecycle::Running)
            {
                if let Some(origin) = seen.origin {
                    return Ok(origin);
                }
            }
            if seen.lock.is_some() && seen.management != ConsoleManagementRelation::ThisDesktop {
                return Err(self.fail(record, WslConsoleFailure::OtherOwner));
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        Err(self.fail(record, WslConsoleFailure::Start))
    }

    pub async fn stop(self: &Arc<Self>, key: &str) -> Result<(), String> {
        let record = self.record(key)?;
        self.exclusive(&record, WslConsolePhase::Stopping, async {
            self.stop_locked(&record).await
        })
        .await
    }

    async fn stop_locked(&self, record: &WslConsoleRecord) -> Result<(), String> {
        let seen = self.observe(record).await;
        if seen.lifecycle == Some(ConsoleManagedLifecycle::Stopped) {
            return Ok(());
        }
        if seen.management != ConsoleManagementRelation::ThisDesktop
            || !seen.identity_proven
            || seen.lock.is_none()
        {
            return Err(self.fail(record, WslConsoleFailure::OtherOwner));
        }
        self.request_stop(record, seen.lock.as_ref().unwrap()).await
    }

    pub async fn restart(self: &Arc<Self>, key: &str) -> Result<String, String> {
        let record = self.record(key)?;
        self.exclusive(&record, WslConsolePhase::Restarting, async {
            self.stop_locked(&record).await?;
            self.start_locked(&record).await
        })
        .await
    }

    /// Hands a CLI-started Console in this Desktop's slot over to this Desktop via stop request + start.
    pub async fn take_over(self: &Arc<Self>, key: &str) -> Result<String, String> {
        let record = self.record(key)?;
        self.exclusive(&record, WslConsolePhase::Stopping, async {
            let seen = self.observe(&record).await;
            if seen.management != ConsoleManagementRelation::Cli
                || !seen.identity_proven
                || seen.lock.is_none()
            {
                return Err(self.fail(&record, WslConsoleFailure::OtherOwner));
            }
            self.request_stop(&record, seen.lock.as_ref().unwrap())
                .await?;
            self.set_phase(&record.id, WslConsolePhase::Starting);
            self.start_locked(&record).await
        })
        .await
    }

    /// Runs a delegated Console update or local maintenance (`node-only` / `migrate-legacy`).
    pub async fn update(
        self: &Arc<Self>,
        key: &str,
        intent: WslUpdateIntent,
    ) -> Result<String, String> {
        let record = self.record(key)?;
        self.exclusive(&record, WslConsolePhase::Updating, async {
            let expected = self.prove_running_for_update(&record, key).await?;
            let origin = origin_from_endpoint(&expected.endpoint)
                .ok_or_else(|| self.fail(&record, WslConsoleFailure::OtherOwner))?;
            let is_same = |lock: &LockPayload| {
                same_instance(&expected, lock)
                    && classify_management(
                        lock.owner_raw.as_ref(),
                        Some(self.options.owner_id.as_str()),
                    ) == ConsoleManagementRelation::ThisDesktop
            };

            let delegated_artifact = match &intent {
                WslUpdateIntent::Delegated(d) => {
                    if d.connection.key != wsl_connection_key(key)
                        || d.connection.token != expected.token
                        || d.connection.owner_id != self.options.owner_id
                        || d.connection.origin != origin
                        || d.from_version != expected.version
                        || d.artifact.is_none()
                    {
                        return Err("target_changed".into());
                    }
                    (d.claim)().await?;
                    d.artifact.clone()
                }
                WslUpdateIntent::Maintenance(_) => None,
            };

            let legacy = match &intent {
                WslUpdateIntent::Maintenance(MaintenanceKind::MigrateLegacy) => {
                    let info = read_managed_contract(&origin, UPDATE_CONTRACT_TIMEOUT_MS).await?;
                    if info
                        .capabilities
                        .iter()
                        .any(|c| c == CONSOLE_UPDATE_CAPABILITY)
                        || info.server_version != expected.version
                    {
                        return Err("target_changed".into());
                    }
                    Some(info)
                }
                _ => None,
            };

            self.recover(&record, true, true).await?;
            let initial = self.runtime(&record).await;
            if !initial.ok
                || !initial.console
                || !initial.node
                || initial.console_version != expected.version
            {
                return Err("target_changed".into());
            }

            let is_node_only = matches!(intent, WslUpdateIntent::Maintenance(MaintenanceKind::NodeOnly));
            let target = if is_node_only {
                None
            } else {
                match self.options.console_target.as_ref() {
                    Some(resolver) => Some(resolver().await?),
                    None => None,
                }
            };

            let manifest = (self.options.node_manifest)()?;
            let update_info = ConsoleRuntimeUpdate {
                node: VersionSpan {
                    installed: initial.node_version.clone(),
                    target: manifest.version.clone(),
                },
                console: VersionSpan {
                    installed: initial.console_version.clone(),
                    target: target
                        .as_ref()
                        .map(|t| t.version.clone())
                        .unwrap_or_else(|| initial.console_version.clone()),
                },
            };

            let change_node = is_newer_console_version(
                &update_info.node.target,
                &update_info.node.installed,
            );
            let change_console = !is_node_only;
            if change_console {
                let Some(ref tgt) = target else {
                    return Err("target_changed".into());
                };
                if !is_newer_console_version(&tgt.version, &initial.console_version) {
                    return Err("target_changed".into());
                }
            } else if !change_node {
                return Err("target_changed".into());
            }

            if let WslUpdateIntent::Delegated(ref d) = intent {
                if target.as_ref().map(|t| t.version.as_str()) != Some(d.target_version.as_str()) {
                    return Err("target_changed".into());
                }
            }

            let confirmation = match &intent {
                WslUpdateIntent::Delegated(_) => None,
                WslUpdateIntent::Maintenance(kind) => {
                    let offer = self.maintenance_offer(&update_info, legacy.is_some());
                    if offer.as_ref().map(|o| o.kind) != Some(*kind) {
                        return Err("target_changed".into());
                    }
                    offer
                }
            };

            fs::create_dir_all(&self.options.cache_directory)
                .map_err(|e| format!("wsl_cache_mkdir_failed: {e}"))?;
            let download_dir = self
                .options
                .cache_directory
                .join(format!("update-{}", uuid::Uuid::new_v4().simple()));
            fs::create_dir_all(&download_dir)
                .map_err(|e| format!("wsl_download_mkdir_failed: {e}"))?;

            let res: Result<String, String> = async {
                let layout = self.layout(&record);
                let stage = format!("{}/.runtime-staging-{}", layout.runtime, uuid::Uuid::new_v4());
                let mut archive: Option<(PathBuf, String)> = None;
                let mut tarball: Option<PathBuf> = None;

                let download_res: Result<(), String> = async {
                    if change_node {
                        let target_key = format!("linux-{}", record.arch.as_str());
                        let node_target = manifest
                            .targets
                            .get(&target_key)
                            .cloned()
                            .ok_or_else(|| "wsl_node_target_missing".to_string())?;
                        let path = self
                            .download_node_archive(&download_dir, &manifest, &node_target)
                            .await?;
                        archive = Some((path, node_target.archive));
                    }
                    if change_console {
                        if let Some(ref tgt) = target {
                            let file = (tgt.tarball)(Some(download_dir.clone())).await?;
                            let verify = self
                                .options
                                .verify_candidate
                                .as_ref()
                                .ok_or_else(|| "unverified_installation".to_string())?;
                            verify(file.clone(), tgt.version.clone(), delegated_artifact.clone())
                                .await?;
                            tarball = Some(file);
                        }
                    }
                    Ok(())
                }
                .await;

                if let Err(err) = download_res {
                    let failure = self.fail(&record, WslConsoleFailure::Download);
                    if err == "target_changed" || err == "checksum_mismatch" {
                        return Err(err);
                    }
                    return Err(failure);
                }

                if let Some(offer) = confirmation {
                    let confirmed = match self.options.confirm_maintenance.as_ref() {
                        Some(cb) => cb(record.distro.clone(), offer).await,
                        None => false,
                    };
                    if !confirmed {
                        return Err("handoff_aborted".into());
                    }
                }
                if self.quitting.load(Ordering::SeqCst)
                    || !is_same(&self.prove_running_for_update(&record, key).await?)
                {
                    return Err("target_changed".into());
                }

                let mut promoted = false;
                let staged_res: Result<String, String> = async {
                    if let Some((ref arch_path, ref arch_name)) = archive {
                        let placed = self
                            .place_node(&record, arch_path, arch_name, &format!("{stage}/node"))
                            .await;
                        if placed.code != Some(0) {
                            self.options.log.error(format!(
                                "wsl update node {}: {}",
                                record.distro,
                                tail_str(&placed.stderr, 400)
                            ));
                            return Err(self.fail(&record, WslConsoleFailure::Install));
                        }
                    }
                    if let Some(ref tb_path) = tarball {
                        let handed = self
                            .options
                            .host
                            .pipe(
                                &record.distro,
                                &record.user,
                                WslPipeSource::File(tb_path.clone()),
                                &format!("mkdir -p {stage} && cat > {stage}/console.tgz"),
                                Some(TRANSFER_TIMEOUT_MS),
                            )
                            .await
                            .map_err(|_| self.fail(&record, WslConsoleFailure::Install))?;
                        if handed.code != Some(0) {
                            return Err(self.fail(&record, WslConsoleFailure::Install));
                        }
                    }
                    if self.quitting.load(Ordering::SeqCst) {
                        return Err("wsl_console_quitting".into());
                    }

                    // Re-prove authority immediately before the stop request.
                    if !self
                        .read_distros()
                        .await?
                        .iter()
                        .any(|d| d.name == record.distro && d.running)
                    {
                        return Err(self.fail(&record, WslConsoleFailure::OtherOwner));
                    }
                    let installed_before_stop = self.runtime(&record).await;
                    if !installed_before_stop.ok
                        || installed_before_stop.console_version != initial.console_version
                        || installed_before_stop.node_version != initial.node_version
                        || !is_same(&self.prove_running_for_update(&record, key).await?)
                    {
                        return Err("target_changed".into());
                    }
                    if let Some(ref old_legacy) = legacy {
                        let check =
                            read_managed_contract(&origin, UPDATE_CONTRACT_TIMEOUT_MS).await?;
                        if check.server_id != old_legacy.server_id
                            || check.server_version != old_legacy.server_version
                            || check
                                .capabilities
                                .iter()
                                .any(|c| c == CONSOLE_UPDATE_CAPABILITY)
                        {
                            return Err("target_changed".into());
                        }
                    }
                    if let WslUpdateIntent::Delegated(ref d) = intent {
                        (d.permit)().await?;
                    }
                    let lock_win = self.options.host.windows_path(&record.distro, &layout.lock)?;
                    let held = observe_wsl_lock_file(&lock_win);
                    let lock_still_same = match held {
                        WslLockObservation::Owner {
                            payload,
                            untrusted: None,
                        } => is_same(&payload),
                        _ => false,
                    };
                    if self.quitting.load(Ordering::SeqCst) || !lock_still_same {
                        return Err("target_changed".into());
                    }

                    self.request_stop(&record, &expected).await?;
                    if self.observe(&record).await.lifecycle
                        != Some(ConsoleManagedLifecycle::Stopped)
                    {
                        return Err(self.fail(&record, WslConsoleFailure::OtherOwner));
                    }
                    self.recover(&record, false, false).await?;

                    let update_script = self.update_script(
                        &record,
                        &stage,
                        &update_info,
                        change_node,
                        change_console,
                    )?;
                    let installed = self
                        .options
                        .host
                        .sh(
                            &record.distro,
                            Some(&record.user),
                            &update_script,
                            Some(INSTALL_TIMEOUT_MS),
                        )
                        .await
                        .map_err(|_| self.fail(&record, WslConsoleFailure::Install))?;
                    if installed.code != Some(0) || !installed.stdout.contains("prepared") {
                        self.options.log.error(format!(
                            "wsl update install {}: {}",
                            record.distro,
                            tail_str(&installed.stderr, 600)
                        ));
                        return Err(self.fail(&record, WslConsoleFailure::Install));
                    }

                    // Separate short rename transaction for promotion.
                    if self.quitting.load(Ordering::SeqCst) {
                        return Err("wsl_console_quitting".into());
                    }
                    if self.observe(&record).await.lifecycle
                        != Some(ConsoleManagedLifecycle::Stopped)
                        || self.quitting.load(Ordering::SeqCst)
                    {
                        return Err(self.fail(&record, WslConsoleFailure::OtherOwner));
                    }
                    let promote_script = self.promote_script(&record, &stage, change_node);
                    let placed = self
                        .options
                        .host
                        .sh(&record.distro, Some(&record.user), &promote_script, Some(20_000))
                        .await;
                    let ok_promoted = matches!(
                        placed,
                        Ok(ref r) if r.code == Some(0) && r.stdout.contains("installed")
                    );
                    if !ok_promoted {
                        let restore = self.recovery_script(&record, true, false, false);
                        let _ = self
                            .options
                            .host
                            .sh(&record.distro, Some(&record.user), &restore, Some(20_000))
                            .await;
                        return Err(self.fail(&record, WslConsoleFailure::Install));
                    }

                    promoted = true;
                    if let Err(err) = self.recover(&record, false, false).await {
                        self.state.lock().failures.remove(&record.id);
                        self.options
                            .log
                            .error(format!("wsl update cleanup {}: {err}", record.distro));
                    }

                    let next_origin = self.launch(&record).await?;
                    let next = self.prove_running_for_update(&record, key).await?;
                    if next.version != update_info.console.target || next.token == expected.token {
                        return Err("version_mismatch".into());
                    }
                    if let Some(ref old_legacy) = legacy {
                        let info =
                            read_managed_contract(&next_origin, UPDATE_CONTRACT_TIMEOUT_MS).await?;
                        if old_legacy.server_id != info.server_id
                            || info.server_version != next.version
                            || !info
                                .capabilities
                                .iter()
                                .any(|c| c == CONSOLE_UPDATE_CAPABILITY)
                        {
                            return Err("result_unconfirmed".into());
                        }
                    }
                    Ok(next_origin)
                }
                .await;

                if staged_res.is_err() && !self.quitting.load(Ordering::SeqCst) {
                    let mut st = self.state.lock();
                    st.failures
                        .entry(record.id.clone())
                        .or_insert(WslConsoleFailure::Install);
                }
                if promoted {
                    let _ = self
                        .options
                        .host
                        .sh(
                            &record.distro,
                            Some(&record.user),
                            &format!(r#"rm -rf "{stage}""#),
                            Some(20_000),
                        )
                        .await;
                } else {
                    self.options
                        .log
                        .error(format!("wsl update staging retained for recovery: {stage}"));
                }
                staged_res
            }
            .await;

            let _ = fs::remove_dir_all(&download_dir);
            res
        })
        .await
    }

    /// Re-enables immediate maintenance discovery retries on the next proven `list()` pass.
    pub fn retry_maintenance_discovery(&self, key: &str) {
        let mut st = self.state.lock();
        if let Some(d) = st.discoveries.get_mut(key) {
            d.installed.retry_at = None;
            d.legacy.retry_at = None;
        }
    }

    /// Marks the manager as quitting: forbids new transitions, stops watcher, clears discoveries.
    pub fn begin_quit(&self) {
        self.quitting.store(true, Ordering::SeqCst);
        self.unwatch();
        self.state.lock().discoveries.clear();
    }

    /// Waits for all in-flight transitions to settle before clearing the quitting flag.
    pub async fn recover_from_failed_quit(&self) {
        let receivers: Vec<watch::Receiver<bool>> = self
            .state
            .lock()
            .in_flight
            .values()
            .cloned()
            .collect();
        for mut rx in receivers {
            let _ = rx.wait_for(|&done| done).await;
        }
        self.quitting.store(false, Ordering::SeqCst);
    }

    /// Quit: asks every managed WSL Console in a running distribution to stop via stop request.
    /// Never wakes stopped distributions; falls back to `last_running_distros` if `wsl.exe` fails.
    pub async fn stop_all(&self) {
        self.begin_quit();
        let records = self.state.lock().records.clone();
        if records.is_empty() {
            return;
        }
        let running = match self.list_running_for_quit().await {
            Some(set) => set,
            None => self.state.lock().last_running_distros.clone(),
        };
        let mut futs = Vec::new();
        for record in records.into_iter().filter(|r| running.contains(&r.distro)) {
            futs.push(async move {
                let (rx_opt, is_updating) = {
                    let st = self.state.lock();
                    (
                        st.in_flight.get(&record.id).cloned(),
                        st.busy.get(&record.id).map(|b| b.phase) == Some(WslConsolePhase::Updating),
                    )
                };
                if let Some(mut rx) = rx_opt {
                    if is_updating {
                        let _ = rx.wait_for(|&done| done).await;
                    } else {
                        let _ = tokio::time::timeout(
                            Duration::from_millis(self.options.quit_wait_ms),
                            rx.wait_for(|&done| done),
                        )
                        .await;
                    }
                }
                let seen = self.observe(&record).await;
                if seen.management == ConsoleManagementRelation::ThisDesktop
                    && seen.identity_proven
                {
                    if let Some(lock) = seen.lock {
                        if let Err(err) = self.request_stop(&record, &lock).await {
                            self.options.log.error(format!(
                                "wsl stop on quit {}: {err}",
                                record.distro
                            ));
                        }
                    }
                }
            });
        }
        futures_util::future::join_all(futs).await;
    }

    /// Starts periodic background polling and fires `on_change` whenever a registered Console's
    /// observable view changes. Does nothing while no Consoles are registered or any is busy.
    pub fn watch(self: &Arc<Self>, interval_ms: u64) {
        let mut guard = self.watch_cancel.lock();
        if guard.is_some() {
            return;
        }
        let cancel = CancellationToken::new();
        *guard = Some(cancel.clone());
        drop(guard);

        let mgr = self.clone();
        spawn_background(async move {
            let mut ticker = tokio::time::interval(Duration::from_millis(interval_ms.max(100)));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            ticker.tick().await;
            loop {
                tokio::select! {
                    _ = cancel.cancelled() => break,
                    _ = ticker.tick() => {
                        let skip = {
                            let st = mgr.state.lock();
                            st.records.is_empty() || !st.busy.is_empty()
                        };
                        if skip || mgr.quitting.load(Ordering::SeqCst) {
                            continue;
                        }
                        if let Ok(views) = mgr.list().await {
                            let snapshot = watch_snapshot_key(&views);
                            let changed = {
                                let mut st = mgr.state.lock();
                                if st.last_seen == snapshot {
                                    false
                                } else {
                                    st.last_seen = snapshot;
                                    true
                                }
                            };
                            if changed {
                                mgr.notify_change();
                            }
                        }
                    }
                }
            }
        });
    }

    pub fn unwatch(&self) {
        if let Some(cancel) = self.watch_cancel.lock().take() {
            cancel.cancel();
        }
    }

    // ---------- Internal helpers ----------

    fn notify_change(&self) {
        if let Some(cb) = self.on_change.lock().clone() {
            cb();
        }
    }

    fn record(&self, key: &str) -> Result<WslConsoleRecord, String> {
        self.state
            .lock()
            .records
            .iter()
            .find(|r| r.id == key)
            .cloned()
            .ok_or_else(|| "wsl_console_unknown".to_string())
    }

    fn current_phase(&self, key: &str) -> Option<WslConsolePhase> {
        self.state.lock().busy.get(key).map(|b| b.phase)
    }

    fn set_phase(&self, key: &str, phase: WslConsolePhase) {
        let changed = {
            let mut st = self.state.lock();
            if st.busy.get(key).map(|b| b.phase) == Some(phase) {
                false
            } else {
                st.busy.insert(
                    key.to_string(),
                    BusyEntry {
                        phase,
                        started_at: now_epoch_ms(),
                    },
                );
                true
            }
        };
        if changed {
            self.notify_change();
        }
    }

    fn set_missing_tools(&self, key: &str, missing_tools: Option<Vec<String>>, notify: bool) {
        let changed = {
            let mut st = self.state.lock();
            let Some(rec) = st.records.iter_mut().find(|r| r.id == key) else {
                return;
            };
            if rec.missing_tools == missing_tools {
                false
            } else {
                rec.missing_tools = missing_tools;
                true
            }
        };
        if changed {
            let _ = self.save(notify);
        }
    }

    async fn exclusive<T, Fut>(
        self: &Arc<Self>,
        record: &WslConsoleRecord,
        phase: WslConsolePhase,
        run: Fut,
    ) -> Result<T, String>
    where
        Fut: std::future::Future<Output = Result<T, String>>,
    {
        if self.quitting.load(Ordering::SeqCst) {
            return Err("wsl_console_quitting".into());
        }
        let tx = {
            let mut st = self.state.lock();
            if st.busy.contains_key(&record.id) {
                return Err("wsl_console_busy".into());
            }
            let (tx, rx) = watch::channel(false);
            st.busy.insert(
                record.id.clone(),
                BusyEntry {
                    phase,
                    started_at: now_epoch_ms(),
                },
            );
            st.discoveries.remove(&record.id);
            st.running_failures.remove(&record.id);
            st.failures.remove(&record.id);
            st.in_flight.insert(record.id.clone(), rx);
            tx
        };
        self.notify_change();

        let mut guard = ExclusiveGuard {
            manager: self.clone(),
            key: record.id.clone(),
            phase,
            tx: Some(tx),
            failed: false,
        };
        let res = run.await;
        if res.is_err() {
            guard.failed = true;
        }
        res
    }

    fn fail(&self, record: &WslConsoleRecord, failure: WslConsoleFailure) -> String {
        self.state.lock().failures.insert(record.id.clone(), failure);
        format!("wsl_console_{}", failure.as_str().replace('-', "_"))
    }

    fn invalidate_versions(&self, key: &str) {
        self.state.lock().discoveries.remove(key);
    }

    fn layout(&self, record: &WslConsoleRecord) -> Layout {
        let fleet = format!("{}/{}", record.home, self.options.fleet_directory);
        let runtime = format!("{fleet}/desktop/runtime");
        let pkg = format!(
            "{runtime}/console/latest/node_modules/{}",
            self.options.package_name
        );
        // The standard slot is the one the Electron Desktop and a terminal `fleet` use too, so one lock guards the data
        // whoever starts it. Development keeps data and lock inside its own folder.
        let data = self.options.development.then(|| format!("{fleet}/console"));
        let lock = match &data {
            Some(data) => format!("{data}/console.lock"),
            None => format!("/tmp/fleet-console-{}-stable/console.lock", record.uid),
        };
        Layout {
            fleet,
            runtime: runtime.clone(),
            node: format!("{runtime}/node/bin/node"),
            pkg: pkg.clone(),
            cli: format!("{pkg}/dist/cli.mjs"),
            data,
            lock,
        }
    }

    async fn read_distros(&self) -> Result<Vec<WslDistro>, String> {
        let listed = self
            .options
            .host
            .list_distros()
            .await
            .ok_or_else(|| "wsl_list_failed".to_string())?;
        let running: HashSet<String> = listed
            .iter()
            .filter(|d| d.running)
            .map(|d| d.name.clone())
            .collect();
        self.state.lock().last_running_distros = running;
        Ok(listed)
    }

    async fn list_running_for_quit(&self) -> Option<HashSet<String>> {
        let started = Instant::now();
        let delay_ms = self.options.quit_list_retry_delay_ms;
        let mut last_error = String::new();
        let mut attempts = 0usize;
        for attempt in 1..=QUIT_LIST_ATTEMPTS {
            attempts = attempt;
            match self.read_distros().await {
                Ok(listed) => {
                    return Some(
                        listed
                            .into_iter()
                            .filter(|d| d.running)
                            .map(|d| d.name)
                            .collect(),
                    );
                }
                Err(err) => last_error = err,
            }
            if attempt < QUIT_LIST_ATTEMPTS
                && started.elapsed().as_millis() as u64 + delay_ms < QUIT_LIST_BUDGET_MS
            {
                if delay_ms > 0 {
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                }
            } else {
                break;
            }
        }
        let fallback_count = self.state.lock().last_running_distros.len();
        self.options.log.error(format!(
            "wsl stop on quit: wsl_list_failed after {attempts} attempt(s) ({last_error}); falling back to last known running distributions ({fallback_count})"
        ));
        None
    }

    async fn observe(&self, record: &WslConsoleRecord) -> Observed {
        let lock_path = self.layout(record).lock;
        self.observe_lock(record, &lock_path).await
    }

    /// Reads one lock file inside a running distribution and proves (or fails to prove) the instance.
    async fn observe_lock(&self, record: &WslConsoleRecord, lock_file: &str) -> Observed {
        let Ok(win_path) = self.options.host.windows_path(&record.distro, lock_file) else {
            return observed_unread();
        };
        let lock = match observe_wsl_lock_file(&win_path) {
            WslLockObservation::Absent => return observed_stopped(),
            WslLockObservation::Unknown => return observed_unread(),
            WslLockObservation::Refused
            | WslLockObservation::Owner {
                untrusted: Some(_), ..
            } => return observed_unknown(),
            WslLockObservation::Owner {
                payload,
                untrusted: None,
            } => payload,
        };
        let management =
            classify_management(lock.owner_raw.as_ref(), Some(self.options.owner_id.as_str()));
        let mine = management == ConsoleManagementRelation::ThisDesktop;
        let Some(origin) = origin_from_endpoint(&lock.endpoint) else {
            return observed_unknown();
        };
        let version = (!lock.version.is_empty()).then(|| lock.version.clone());

        let probe = probe_health(&lock, self.options.probe_timeout_ms).await;
        if probe.healthy && probe.health.as_ref().and_then(|h| h.pid) == Some(lock.pid) {
            return Observed {
                management,
                lifecycle: mine.then_some(ConsoleManagedLifecycle::Running),
                identity_proven: true,
                origin: Some(origin),
                version,
                lock: Some(lock),
                unverified: false,
            };
        }
        if probe.starting {
            return Observed {
                management,
                lifecycle: mine.then_some(ConsoleManagedLifecycle::Starting),
                identity_proven: false,
                origin: None,
                version,
                lock: Some(lock),
                unverified: false,
            };
        }

        // The lock's pid is a Linux pid: ask the distribution, never Windows.
        let liveness = self
            .options
            .host
            .sh(
                &record.distro,
                Some(&record.user),
                &format!("[ -d /proc/{} ] && echo alive || echo gone", lock.pid),
                Some(10_000),
            )
            .await
            .ok();
        let answer = liveness
            .filter(|r| r.code == Some(0))
            .map(|r| r.stdout.trim().to_string())
            .unwrap_or_default();
        if answer == "gone" {
            return Observed {
                lock: Some(lock),
                ..observed_stopped()
            };
        }
        let stopping = Observed {
            management,
            lifecycle: mine.then_some(ConsoleManagedLifecycle::Stopping),
            identity_proven: false,
            origin: None,
            version,
            lock: Some(lock),
            unverified: false,
        };
        if answer == "alive" && probe.refused {
            stopping
        } else {
            Observed {
                unverified: true,
                ..stopping
            }
        }
    }

    async fn request_stop(
        &self,
        record: &WslConsoleRecord,
        lock: &LockPayload,
    ) -> Result<(), String> {
        let asked = request_console_stop(lock, 5_000).await;
        if matches!(asked, StopRequestAttempt::Rejected { .. }) {
            return Err(self.fail(record, WslConsoleFailure::Stop));
        }
        let deadline = Instant::now() + Duration::from_millis(self.options.stop_timeout_ms);
        while Instant::now() < deadline {
            let seen = self.observe(record).await;
            if seen.lifecycle == Some(ConsoleManagedLifecycle::Stopped)
                || seen.lock.as_ref().is_some_and(|l| l.pid != lock.pid)
            {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        // Left running and reported; no Linux signal follows.
        Err(self.fail(record, WslConsoleFailure::Stop))
    }

    async fn prove_running_for_update(
        &self,
        record: &WslConsoleRecord,
        key: &str,
    ) -> Result<LockPayload, String> {
        if !self
            .read_distros()
            .await?
            .iter()
            .any(|d| d.name == record.distro && d.running)
        {
            return Err(self.fail(record, WslConsoleFailure::OtherOwner));
        }
        let seen = self.observe(record).await;
        if seen.management != ConsoleManagementRelation::ThisDesktop
            || !seen.identity_proven
            || seen.lifecycle != Some(ConsoleManagedLifecycle::Running)
            || seen.origin.is_none()
        {
            return Err(self.fail(record, WslConsoleFailure::OtherOwner));
        }
        let Some(lock) = seen.lock else {
            return Err(self.fail(record, WslConsoleFailure::OtherOwner));
        };
        if self.quitting.load(Ordering::SeqCst)
            || self.record(key).map(|r| r.distro).ok().as_deref() != Some(record.distro.as_str())
        {
            return Err("handoff_aborted".into());
        }
        Ok(lock)
    }

    fn maintenance_offer(
        &self,
        update: &ConsoleRuntimeUpdate,
        legacy: bool,
    ) -> Option<MaintenanceOffer> {
        if legacy && is_newer_console_version(&update.console.target, &update.console.installed) {
            return Some(MaintenanceOffer {
                kind: MaintenanceKind::MigrateLegacy,
                installed: update.console.installed.clone(),
                target: update.console.target.clone(),
            });
        }
        if is_newer_console_version(&update.node.target, &update.node.installed) {
            return Some(MaintenanceOffer {
                kind: MaintenanceKind::NodeOnly,
                installed: update.node.installed.clone(),
                target: update.node.target.clone(),
            });
        }
        None
    }

    fn cached_update(&self, installed: &InstalledVersions) -> Option<ConsoleRuntimeUpdate> {
        let target_version = self
            .state
            .lock()
            .target_cache
            .as_ref()
            .and_then(|c| c.resolved.as_ref())
            .map(|t| t.version.clone())?;
        let node_target = (self.options.node_manifest)().ok()?.version;
        if installed.node_version.is_empty() || installed.console_version.is_empty() {
            return None;
        }
        if is_newer_console_version(&node_target, &installed.node_version)
            || is_newer_console_version(&target_version, &installed.console_version)
        {
            Some(ConsoleRuntimeUpdate {
                node: VersionSpan {
                    installed: installed.node_version.clone(),
                    target: node_target,
                },
                console: VersionSpan {
                    installed: installed.console_version.clone(),
                    target: target_version,
                },
            })
        } else {
            None
        }
    }

    fn trigger_target_refresh(self: &Arc<Self>) {
        let Some(resolver) = self.options.console_target.clone() else {
            return;
        };
        let now = Instant::now();
        let should_fetch = {
            let mut st = self.state.lock();
            let needs = match st.target_cache.as_ref() {
                None => true,
                Some(entry) => !entry.pending && entry.until <= now,
            };
            if needs {
                let prev_resolved = st.target_cache.as_ref().and_then(|c| c.resolved.clone());
                st.target_cache = Some(TargetCacheEntry {
                    until: now + Duration::from_millis(TARGET_CACHE_OK_MS),
                    pending: true,
                    resolved: prev_resolved,
                });
                true
            } else {
                false
            }
        };
        if !should_fetch {
            return;
        }
        let mgr = self.clone();
        spawn_background(async move {
            let res = resolver().await;
            let notify = {
                let mut st = mgr.state.lock();
                if let Some(entry) = st.target_cache.as_mut() {
                    entry.pending = false;
                    match res {
                        Ok(resolved) => {
                            entry.resolved = Some(resolved);
                            entry.until = Instant::now() + Duration::from_millis(TARGET_CACHE_OK_MS);
                            true
                        }
                        Err(_) => {
                            entry.until =
                                Instant::now() + Duration::from_millis(TARGET_CACHE_FAIL_MS);
                            false
                        }
                    }
                } else {
                    false
                }
            };
            if notify {
                mgr.notify_change();
            }
        });
    }

    fn refresh_versions(
        self: &Arc<Self>,
        record: &WslConsoleRecord,
        origin: &str,
        lock: &LockPayload,
    ) -> Option<RuntimeDiscovery> {
        self.options.console_target.as_ref()?;
        self.trigger_target_refresh();

        let now = Instant::now();
        let (snapshot, spawn_installed, spawn_legacy) = {
            let mut st = self.state.lock();
            let needs_reset = st
                .discoveries
                .get(&record.id)
                .is_none_or(|d| !same_instance(&d.lock, lock));
            if needs_reset {
                st.discoveries.insert(
                    record.id.clone(),
                    RuntimeDiscovery {
                        lock: lock.clone(),
                        installed: DiscoverySlot::default(),
                        legacy: DiscoverySlot::default(),
                    },
                );
            }
            let d = st.discoveries.get_mut(&record.id).unwrap();
            let do_installed = !d.installed.pending
                && d.installed.value.is_none()
                && d.installed.retry_at.is_none_or(|t| now >= t);
            if do_installed {
                d.installed.pending = true;
            }
            let do_legacy = !d.legacy.pending
                && d.legacy.value.is_none()
                && d.legacy.retry_at.is_none_or(|t| now >= t);
            if do_legacy {
                d.legacy.pending = true;
            }
            (d.clone(), do_installed, do_legacy)
        };

        if spawn_installed {
            let mgr = self.clone();
            let rec = record.clone();
            let expected_lock = lock.clone();
            spawn_background(async move {
                let rt = mgr.runtime(&rec).await;
                let value = (rt.ok
                    && rt.node
                    && rt.console
                    && rt.console_version == expected_lock.version)
                    .then_some(InstalledVersions {
                        node_version: rt.node_version,
                        console_version: rt.console_version,
                    });
                let notify = {
                    let mut st = mgr.state.lock();
                    if mgr.quitting.load(Ordering::SeqCst) || st.busy.contains_key(&rec.id) {
                        false
                    } else if let Some(d) = st.discoveries.get_mut(&rec.id) {
                        if !same_instance(&d.lock, &expected_lock) {
                            false
                        } else {
                            d.installed.pending = false;
                            match value {
                                Some(v) => {
                                    d.installed.value = Some(v);
                                    true
                                }
                                None => {
                                    d.installed.retry_at = Some(
                                        Instant::now() + Duration::from_millis(DISCOVERY_RETRY_MS),
                                    );
                                    false
                                }
                            }
                        }
                    } else {
                        false
                    }
                };
                if notify {
                    mgr.notify_change();
                }
            });
        }

        if spawn_legacy {
            let mgr = self.clone();
            let rec_id = record.id.clone();
            let origin = origin.to_string();
            let expected_lock = lock.clone();
            spawn_background(async move {
                let value = read_managed_contract(&origin, UPDATE_CONTRACT_TIMEOUT_MS)
                    .await
                    .ok()
                    .and_then(|info| {
                        (info.server_version == expected_lock.version).then(|| {
                            !info
                                .capabilities
                                .iter()
                                .any(|c| c == CONSOLE_UPDATE_CAPABILITY)
                        })
                    });
                let notify = {
                    let mut st = mgr.state.lock();
                    if mgr.quitting.load(Ordering::SeqCst) || st.busy.contains_key(&rec_id) {
                        false
                    } else if let Some(d) = st.discoveries.get_mut(&rec_id) {
                        if !same_instance(&d.lock, &expected_lock) {
                            false
                        } else {
                            d.legacy.pending = false;
                            match value {
                                Some(v) => {
                                    d.legacy.value = Some(v);
                                    true
                                }
                                None => {
                                    d.legacy.retry_at = Some(
                                        Instant::now() + Duration::from_millis(DISCOVERY_RETRY_MS),
                                    );
                                    false
                                }
                            }
                        }
                    } else {
                        false
                    }
                };
                if notify {
                    mgr.notify_change();
                }
            });
        }

        Some(snapshot)
    }

    async fn runtime(&self, record: &WslConsoleRecord) -> RuntimeProbe {
        let layout = self.layout(record);
        let script = format!(
            r#"
echo node=$("{node}" -v 2>/dev/null)
[ -f "{cli}" ] && echo console=1
echo console_version=$("{node}" -p 'require(process.argv[1]).version' "{pkg}/package.json" 2>/dev/null)
for tool in {tools}; do command -v "$tool" >/dev/null 2>&1 || echo "tool=$tool"; done
[ -d "{runtime}/.update-rollback" ] && echo rollback=1
:
"#,
            node = layout.node,
            cli = layout.cli,
            pkg = layout.pkg,
            runtime = layout.runtime,
            tools = BUILD_TOOLS.join(" ")
        );
        let Ok(result) = self
            .options
            .host
            .sh(&record.distro, Some(&record.user), &script, Some(20_000))
            .await
        else {
            return RuntimeProbe {
                ok: false,
                node: false,
                console: false,
                node_version: String::new(),
                console_version: String::new(),
                missing_tools: Vec::new(),
                has_rollback: false,
            };
        };
        let read = parse_key_value_fields(&result.stdout);
        let node_version = read
            .get("node")
            .map(|v| v.strip_prefix('v').unwrap_or(v).to_string())
            .unwrap_or_default();
        let node_ok = starts_with_semver_triplet(&node_version);
        let missing_tools = result
            .stdout
            .lines()
            .filter_map(|line| line.strip_prefix("tool=").map(|s| s.trim().to_string()))
            .collect();
        RuntimeProbe {
            ok: result.code == Some(0),
            node: node_ok,
            console: read.contains_key("console"),
            node_version,
            console_version: read.get("console_version").cloned().unwrap_or_default(),
            missing_tools,
            has_rollback: read.contains_key("rollback"),
        }
    }

    fn trust_environment(&self) -> Vec<(&'static str, &'static str)> {
        if self.options.system_ca {
            vec![("NODE_USE_SYSTEM_CA", "1")]
        } else {
            Vec::new()
        }
    }

    fn installer_environment(&self, record: &WslConsoleRecord) -> String {
        let root = format!("{}/.installer", self.layout(record).runtime);
        let mut trust = String::new();
        for (name, value) in self.trust_environment() {
            trust.push_str(&format!(r#" {name}="{value}""#));
        }
        format!(
            r#"HOME="{root}/home" XDG_CACHE_HOME="{root}/cache" TMPDIR="{root}/tmp" TMP="{root}/tmp" TEMP="{root}/tmp" npm_config_cache="{root}/npm-cache" npm_config_devdir="{root}/node-gyp"{trust}"#
        )
    }

    fn marker_commands(&self, dir: &str) -> Vec<String> {
        let content = format!("{DESKTOP_PROTOCOL_VERSION}\n");
        let trimmed = content.trim();
        let file = format!("{dir}/{DESKTOP_RESOURCE_ROOT_MARKER}");
        vec![
            format!(r#"printf %s '{content}' > "{file}.tmp""#),
            format!(r#"mv -f "{file}.tmp" "{file}""#),
            format!(r#"[ "$(cat "{file}")" = "{trimmed}" ]"#),
        ]
    }

    async fn restore_marker(&self, record: &WslConsoleRecord) -> Result<(), String> {
        let layout = self.layout(record);
        let file = format!("{}/{DESKTOP_RESOURCE_ROOT_MARKER}", layout.pkg);
        let marker_cmds = self.marker_commands(&layout.pkg).join("\n");
        let script = format!(
            r#"
set -eu
[ -f "{cli}" ]
if [ "$(cat "{file}" 2>/dev/null || :)" != "{ver}" ]; then
{marker_cmds}
fi
"#,
            cli = layout.cli,
            ver = DESKTOP_PROTOCOL_VERSION
        );
        let restored = self
            .options
            .host
            .sh(&record.distro, Some(&record.user), &script, Some(20_000))
            .await
            .map_err(|_| self.fail(record, WslConsoleFailure::Install))?;
        if restored.code != Some(0) {
            self.options.log.error(format!(
                "wsl console marker {}: {}",
                record.distro,
                tail_str(&restored.stderr, 400)
            ));
            return Err(self.fail(record, WslConsoleFailure::Install));
        }
        Ok(())
    }

    async fn download_node_archive(
        &self,
        dir: &Path,
        manifest: &NodeRuntimeManifest,
        target: &NodeRuntimeTarget,
    ) -> Result<PathBuf, String> {
        if let Some(ref custom) = self.options.node_downloader {
            custom(dir.to_path_buf(), manifest.clone(), target.clone()).await
        } else {
            download_verified_node_archive(dir, manifest, target).await
        }
    }

    async fn place_node(
        &self,
        record: &WslConsoleRecord,
        archive: &Path,
        archive_name: &str,
        directory: &str,
    ) -> WslRunResult {
        let Some(top) = parse_linux_node_archive_top(archive_name) else {
            return WslRunResult {
                code: Some(1),
                stdout: String::new(),
                stderr: format!("wsl_node_archive_unexpected: {archive_name}"),
            };
        };
        if !is_valid_linux_path(directory) {
            return WslRunResult {
                code: Some(1),
                stdout: String::new(),
                stderr: format!("wsl_node_archive_unexpected: {directory}"),
            };
        }
        let untar = format!("{directory}/.fleet-untar.cjs");
        let prep_script = format!(
            "set -eu\nrm -rf \"{directory}\"\nmkdir -p \"{directory}/bin\"\ncat > \"{untar}\" <<'FLEET_UNTAR'\n{WSL_NODE_UNTAR_SOURCE}FLEET_UNTAR\n"
        );
        let prepared = match self
            .options
            .host
            .sh(&record.distro, Some(&record.user), &prep_script, Some(20_000))
            .await
        {
            Ok(r) => r,
            Err(err) => {
                return WslRunResult {
                    code: Some(1),
                    stdout: String::new(),
                    stderr: err,
                };
            }
        };
        if prepared.code != Some(0) {
            return prepared;
        }
        let binary = match self
            .options
            .host
            .pipe(
                &record.distro,
                &record.user,
                WslPipeSource::ArchiveMember {
                    archive: archive.to_path_buf(),
                    member: format!("{top}/bin/node"),
                },
                &format!("cat > {directory}/bin/node && chmod 755 {directory}/bin/node"),
                Some(TRANSFER_TIMEOUT_MS),
            )
            .await
        {
            Ok(r) => r,
            Err(err) => {
                return WslRunResult {
                    code: Some(1),
                    stdout: String::new(),
                    stderr: err,
                };
            }
        };
        if binary.code != Some(0) {
            return binary;
        }
        match self
            .options
            .host
            .pipe(
                &record.distro,
                &record.user,
                WslPipeSource::ArchiveStream {
                    archive: archive.to_path_buf(),
                    exclude: Some(format!("{top}/bin/node")),
                },
                &format!("env -i {directory}/bin/node {untar} {directory} && rm -f {untar}"),
                Some(TRANSFER_TIMEOUT_MS),
            )
            .await
        {
            Ok(r) => r,
            Err(err) => WslRunResult {
                code: Some(1),
                stdout: String::new(),
                stderr: err,
            },
        }
    }

    async fn ensure_runtime(&self, record: &WslConsoleRecord) -> Result<(), String> {
        let initial = self.runtime(record).await;
        if !initial.console && !initial.missing_tools.is_empty() && !initial.has_rollback {
            self.set_missing_tools(&record.id, Some(initial.missing_tools), false);
            return Err(self.fail(record, WslConsoleFailure::BuildTools));
        }
        self.recover(record, false, true).await?;
        let present = if initial.has_rollback {
            self.runtime(record).await
        } else {
            initial
        };
        if present.console {
            self.restore_marker(record).await?;
        }
        if present.node && present.console {
            self.set_missing_tools(&record.id, None, false);
            return Ok(());
        }
        if !present.console && !present.missing_tools.is_empty() {
            self.set_missing_tools(&record.id, Some(present.missing_tools), false);
            return Err(self.fail(record, WslConsoleFailure::BuildTools));
        }
        if !present.console {
            self.set_missing_tools(&record.id, Some(Vec::new()), false);
        }
        if self.current_phase(&record.id) == Some(WslConsolePhase::Starting) {
            self.set_phase(&record.id, WslConsolePhase::Installing);
        }

        let layout = self.layout(record);
        if !present.node {
            let manifest = (self.options.node_manifest)()
                .map_err(|_| self.fail(record, WslConsoleFailure::Download))?;
            let target_key = format!("linux-{}", record.arch.as_str());
            let target = manifest
                .targets
                .get(&target_key)
                .cloned()
                .ok_or_else(|| self.fail(record, WslConsoleFailure::Download))?;
            let archive = self
                .download_node_archive(&self.options.cache_directory, &manifest, &target)
                .await
                .map_err(|err| {
                    self.options.log.error(format!("wsl node download: {err}"));
                    self.fail(record, WslConsoleFailure::Download)
                })?;
            let staged = format!("{}/node.staging", layout.runtime);
            let handed = self
                .place_node(record, &archive, &target.archive, &staged)
                .await;
            let placed = if handed.code != Some(0) {
                handed
            } else {
                let swap_script = format!(
                    "set -eu; [ -x {staged}/bin/node ]; if [ -d {rt}/node ]; then mv {rt}/node {staged}.old; fi; if mv {staged} {rt}/node; then rm -rf {staged}.old; else [ ! -d {staged}.old ] || mv {staged}.old {rt}/node; exit 1; fi",
                    rt = layout.runtime
                );
                self.options
                    .host
                    .sh(&record.distro, Some(&record.user), &swap_script, Some(20_000))
                    .await
                    .unwrap_or(WslRunResult {
                        code: Some(1),
                        stdout: String::new(),
                        stderr: "wsl_node_swap_failed".into(),
                    })
            };
            if placed.code != Some(0) {
                self.options.log.error(format!(
                    "wsl node install {}: {}",
                    record.distro,
                    tail_str(&placed.stderr, 400)
                ));
                return Err(self.fail(record, WslConsoleFailure::Install));
            }
        }

        if !present.console {
            let tarball = (self.options.console_tarball)().await.map_err(|err| {
                self.options
                    .log
                    .error(format!("wsl console download: {err}"));
                self.fail(record, WslConsoleFailure::Download)
            })?;
            let console_home = format!("{}/console", layout.runtime);
            let handed = self
                .options
                .host
                .pipe(
                    &record.distro,
                    &record.user,
                    WslPipeSource::File(tarball),
                    &format!("mkdir -p {console_home} && cat > {console_home}/.incoming.tgz"),
                    Some(TRANSFER_TIMEOUT_MS),
                )
                .await
                .unwrap_or(WslRunResult {
                    code: Some(1),
                    stdout: String::new(),
                    stderr: "wsl_console_transfer_failed".into(),
                });
            let installed = if handed.code != Some(0) {
                handed
            } else {
                let marker = self
                    .marker_commands(&format!(
                        ".staging/node_modules/{}",
                        self.options.package_name
                    ))
                    .join(" && ");
                let script = format!(
                    r#"
cd "{home}" && mkdir -p "{rt}/.installer/home" "{rt}/.installer/tmp" && rm -rf .staging && env -i {inst_env} PATH="{rt}/node/bin:/usr/local/bin:/usr/bin:/bin" npm_config_userconfig="{home}/.no-user-npmrc" npm_config_globalconfig="{home}/.no-global-npmrc" npm_config_update_notifier=false \
  npm install --prefix .staging --no-audit --no-fund --loglevel=error ./.incoming.tgz </dev/null \
  && {marker} \
  && {{ [ ! -d latest ] || mv latest latest.old; }} && {{ mv .staging latest || {{ [ ! -d latest.old ] || mv latest.old latest; exit 1; }}; }} && rm -rf latest.old .incoming.tgz && echo installed
"#,
                    home = console_home,
                    rt = layout.runtime,
                    inst_env = self.installer_environment(record),
                    marker = marker,
                );
                self.options
                    .host
                    .sh(
                        &record.distro,
                        Some(&record.user),
                        &script,
                        Some(INSTALL_TIMEOUT_MS),
                    )
                    .await
                    .unwrap_or(WslRunResult {
                        code: Some(1),
                        stdout: String::new(),
                        stderr: "wsl_console_install_failed".into(),
                    })
            };
            if installed.code != Some(0) || !installed.stdout.contains("installed") {
                self.options.log.error(format!(
                    "wsl console install {}: {}",
                    record.distro,
                    tail_str(&installed.stderr, 600)
                ));
                return Err(self.fail(record, WslConsoleFailure::Install));
            }
        }

        self.set_missing_tools(&record.id, None, false);
        Ok(())
    }

    fn update_script(
        &self,
        record: &WslConsoleRecord,
        stage: &str,
        update: &ConsoleRuntimeUpdate,
        change_node: bool,
        change_console: bool,
    ) -> Result<String, String> {
        let layout = self.layout(record);
        let node_root = if change_node {
            format!("{stage}/node")
        } else {
            format!("{}/node", layout.runtime)
        };
        let expected_node = if change_node {
            &update.node.target
        } else {
            &update.node.installed
        };
        let expected_console = if change_console {
            &update.console.target
        } else {
            &update.console.installed
        };
        if !is_valid_wsl_console_version(expected_node)
            || !is_valid_wsl_console_version(expected_console)
        {
            return Err(self.fail(record, WslConsoleFailure::Install));
        }
        let inst_env = self.installer_environment(record);
        let step = if change_console {
            format!(
                r#"env -i {inst_env} PATH="{node_root}/bin:/usr/local/bin:/usr/bin:/bin" npm_config_userconfig="$stage/.no-user-npmrc" npm_config_globalconfig="$stage/.no-global-npmrc" npm_config_update_notifier=false npm install --prefix "$stage/console" --no-audit --no-fund --loglevel=error "$stage/console.tgz" </dev/null"#
            )
        } else {
            format!(
                "cp -a \"$runtime/console/latest\" \"$stage/console\"\ncd \"$stage/console\"\nenv -i {inst_env} PATH=\"{node_root}/bin:/usr/local/bin:/usr/bin:/bin\" npm_config_userconfig=\"$stage/.no-user-npmrc\" npm_config_globalconfig=\"$stage/.no-global-npmrc\" npm_config_update_notifier=false npm rebuild --no-audit --no-fund --loglevel=error </dev/null"
            )
        };
        let pkg_rel = format!("$stage/console/node_modules/{}", self.options.package_name);
        let marker = self.marker_commands(&pkg_rel).join("\n");
        Ok(format!(
            r#"
set -eu
stage="{stage}"
runtime="{rt}"
[ "$("{node_root}/bin/node" -v)" = "v{expected_node}" ]
mkdir -p "$runtime/.installer/home" "$runtime/.installer/tmp"
{step}
"{node_root}/bin/node" -e 'const p=process.argv[1]; if(require(p+"/package.json").version!==process.argv[2])process.exit(1); const r=require("node:module").createRequire(p+"/package.json"); r("ws")' "{pkg_rel}" "{expected_console}"
[ -f "{pkg_rel}/dist/cli.mjs" ]
{marker}
echo prepared
"#,
            rt = layout.runtime
        ))
    }

    fn recovery_script(
        &self,
        record: &WslConsoleRecord,
        force_restore: bool,
        running: bool,
        cleanup: bool,
    ) -> String {
        let layout = self.layout(record);
        let running_guard = if running {
            r#"[ -f "$backup/committed" ]"#
        } else {
            "true"
        };
        let force_cmd = if force_restore {
            r#"rm -f "$backup/committed""#
        } else {
            ":"
        };
        let cleanup_block = if cleanup {
            r#"for staging in "$runtime"/.runtime-staging-* "$runtime"/.update-????????-????-????-????-????????????; do
  [ ! -d "$staging" ] || rm -rf "$staging"
done"#
        } else {
            ""
        };
        format!(
            r#"
set -eu
runtime="{rt}"
backup="$runtime/.update-rollback"
if [ -d "$backup" ] && {running_guard}; then
  {force_cmd}
  if [ ! -f "$backup/committed" ]; then
    if [ -d "$backup/console" ]; then rm -rf "$runtime/console/latest"; mv "$backup/console" "$runtime/console/latest"; fi
    if [ -d "$backup/node" ]; then rm -rf "$runtime/node"; mv "$backup/node" "$runtime/node"; fi
  fi
  retired="$runtime/.retired-rollback-$$"
  mv "$backup" "$retired"
  rm -rf "$retired" || :
fi
{cleanup_block}
"#,
            rt = layout.runtime
        )
    }

    async fn recover(
        &self,
        record: &WslConsoleRecord,
        running: bool,
        cleanup: bool,
    ) -> Result<(), String> {
        self.invalidate_versions(&record.id);
        let script = self.recovery_script(record, false, running, cleanup);
        let recovered = self
            .options
            .host
            .sh(&record.distro, Some(&record.user), &script, Some(20_000))
            .await
            .map_err(|_| self.fail(record, WslConsoleFailure::Install))?;
        if recovered.code != Some(0) {
            return Err(self.fail(record, WslConsoleFailure::Install));
        }
        Ok(())
    }

    fn promote_script(&self, record: &WslConsoleRecord, stage: &str, change_node: bool) -> String {
        let layout = self.layout(record);
        let node_swap = if change_node {
            "mv \"$runtime/node\" \"$backup/node\"\nmv \"$stage/node\" \"$runtime/node\""
        } else {
            ""
        };
        format!(
            r#"
set -eu
runtime="{rt}"
stage="{stage}"
backup="$runtime/.update-rollback"
[ ! -e "$backup" ]
mkdir "$backup"
rollback() {{
  rc=$?
  trap - EXIT HUP INT TERM
  if [ ! -f "$backup/committed" ]; then
    if [ -d "$backup/console" ]; then rm -rf "$runtime/console/latest"; mv "$backup/console" "$runtime/console/latest"; fi
    if [ -d "$backup/node" ]; then rm -rf "$runtime/node"; mv "$backup/node" "$runtime/node"; fi
  fi
  exit "$rc"
}}
trap rollback EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
{node_swap}
mv "$runtime/console/latest" "$backup/console"
mv "$stage/console" "$runtime/console/latest"
: > "$backup/committed"
echo installed
"#,
            rt = layout.runtime
        )
    }

    fn launch_script(&self, record: &WslConsoleRecord) -> String {
        let layout = self.layout(record);
        let mut env_pairs: Vec<(String, String)> = Vec::new();
        for (k, v) in &self.options.extra_environment {
            if matches!(
                k.as_str(),
                "FLEET_DATA_DIR"
                    | "FLEET_CONSOLE_DATA_DIR"
                    | "FLEET_CONSOLE_DIR"
                    | DESKTOP_OWNER_KIND_ENV
                    | DESKTOP_OWNER_ID_ENV
                    | DESKTOP_PROTOCOL_VERSION_ENV
                    | DESKTOP_RESOURCE_ROOT_ENV
            ) {
                continue;
            }
            env_pairs.push((k.clone(), v.clone()));
        }
        env_pairs.push((DESKTOP_OWNER_KIND_ENV.into(), "desktop".into()));
        env_pairs.push((DESKTOP_OWNER_ID_ENV.into(), self.options.owner_id.clone()));
        env_pairs.push((
            DESKTOP_PROTOCOL_VERSION_ENV.into(),
            DESKTOP_PROTOCOL_VERSION.to_string(),
        ));
        env_pairs.push((DESKTOP_RESOURCE_ROOT_ENV.into(), layout.pkg.clone()));
        env_pairs.push((
            "FLEET_CONSOLE_DESKTOP_VERSION".into(),
            self.options.desktop_version.clone(),
        ));
        if self.options.development {
            env_pairs.push((DESKTOP_DEVELOPMENT_ENV.into(), "1".into()));
        }
        if let Some(data) = &layout.data {
            env_pairs.push(("FLEET_DATA_DIR".into(), layout.fleet.clone()));
            env_pairs.push(("FLEET_CONSOLE_DATA_DIR".into(), data.clone()));
            env_pairs.push(("FLEET_CONSOLE_DIR".into(), data.clone()));
        }
        for (k, v) in self.trust_environment() {
            env_pairs.push((k.into(), v.into()));
        }
        env_pairs.push((UPDATE_MANAGER_ENV.into(), "wsl-v1".into()));

        // Deduplicate preserving last write (so required Desktop vars override extra_environment).
        let mut deduped: HashMap<String, String> = HashMap::new();
        let mut order: Vec<String> = Vec::new();
        for (k, v) in env_pairs {
            if !is_safe_env_name(&k) || !is_safe_env_value(&v) {
                continue;
            }
            if !deduped.contains_key(&k) {
                order.push(k.clone());
            }
            deduped.insert(k, v);
        }
        let assignments: String = order
            .into_iter()
            .filter_map(|k| deduped.get(&k).map(|v| format!(r#"{k}="{v}""#)))
            .collect::<Vec<_>>()
            .join(" ");

        format!(
            r#"
cd "$HOME" || exit 1
name=$(id -un)
shell=$(getent passwd "$name" | cut -d: -f7); [ -x "$shell" ] || shell=/bin/sh
found=$(timeout 20 setsid -w "$shell" -lic 'printf "\n__FLEET_PATH__%s\n" "$PATH"' 2>/dev/null </dev/null | sed -n 's/^__FLEET_PATH__//p' | tail -1)
[ -n "$found" ] || found=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
found=$(printf %s "$found" | tr ':' '\n' | grep -v '^/mnt/' | paste -sd: -)
nohup setsid env -i HOME="$HOME" USER="$name" LOGNAME="$name" SHELL="$shell" LANG="${{LANG:-C.UTF-8}}" TERM=xterm-256color PATH="{rt}/node/bin:$found" {assignments} "{node}" "{cli}" serve >/dev/null 2>&1 </dev/null &
child=$!
tries=0
while [ $tries -lt 50 ]; do
  [ "$(cut -d' ' -f6 "/proc/$child/stat" 2>/dev/null)" = "$child" ] && break
  tries=$((tries + 1)); sleep 0.1
done
echo launched
"#,
            rt = layout.runtime,
            node = layout.node,
            cli = layout.cli,
        )
    }

    fn save(&self, notify: bool) -> Result<(), String> {
        let records = self.state.lock().records.clone();
        let payload = format!(
            "{}\n",
            serde_json::to_string_pretty(&json!({ "v": 1, "consoles": records }))
                .map_err(|e| format!("wsl_registry_serialize_failed: {e}"))?
        );
        atomic_write_private(&self.options.registry_file, payload.as_bytes())
            .map_err(|e| format!("wsl_registry_save_failed: {e}"))?;
        if notify {
            self.notify_change();
        }
        Ok(())
    }
}

// ---------- WSL lock observation (never calls Windows OpenProcess on a Linux pid) ----------

enum WslLockObservation {
    Absent,
    Refused,
    Unknown,
    Owner {
        payload: LockPayload,
        untrusted: Option<String>,
    },
}

fn observe_wsl_lock_file(lock_file: &Path) -> WslLockObservation {
    let meta = match fs::symlink_metadata(lock_file) {
        Ok(m) => m,
        Err(err) if err.kind() == ErrorKind::NotFound => return WslLockObservation::Absent,
        Err(_) => return WslLockObservation::Unknown,
    };
    if meta.file_type().is_symlink() {
        return WslLockObservation::Refused;
    }
    if !meta.file_type().is_file() {
        return WslLockObservation::Unknown;
    }
    let bytes = match fs::read(lock_file) {
        Ok(b) => b,
        Err(err) if err.kind() == ErrorKind::NotFound => return WslLockObservation::Absent,
        Err(_) => return WslLockObservation::Unknown,
    };
    if bytes.is_empty() {
        return WslLockObservation::Unknown;
    }
    let Ok(text) = std::str::from_utf8(&bytes) else {
        return WslLockObservation::Unknown;
    };
    let Ok(parsed) = serde_json::from_str::<Value>(text) else {
        return WslLockObservation::Unknown;
    };
    let Some(obj) = parsed.as_object() else {
        return WslLockObservation::Unknown;
    };
    let Some(pid_u64) = obj
        .get("pid")
        .and_then(Value::as_u64)
        .filter(|&p| p > 0 && p <= i32::MAX as u64)
    else {
        return WslLockObservation::Unknown;
    };
    let pid = pid_u64 as u32;
    let host = obj
        .get("host")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let port_u64 = obj.get("port").and_then(Value::as_u64).unwrap_or(0);
    let port = if (1..=65535).contains(&port_u64) {
        port_u64 as u16
    } else {
        0
    };
    let endpoint = obj
        .get("endpoint")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let started_at_num = obj.get("startedAt").and_then(|v| {
        v.as_i64()
            .or_else(|| v.as_f64().filter(|f| f.is_finite()).map(|f| f as i64))
    });
    let token = obj
        .get("token")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let version = obj
        .get("version")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let owner_raw = obj.get("owner").cloned();
    let owner = owner_raw.as_ref().and_then(parse_owner_metadata);
    let boot_session = obj
        .get("bootSession")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);

    let untrusted = describe_wsl_lock_trust_issue(
        &host,
        port_u64,
        &endpoint,
        &token,
        started_at_num.is_some(),
    );
    WslLockObservation::Owner {
        payload: LockPayload {
            pid,
            host,
            port,
            endpoint,
            started_at: started_at_num.unwrap_or(0),
            token,
            version,
            owner_raw,
            owner,
            boot_session,
        },
        untrusted,
    }
}

fn describe_wsl_lock_trust_issue(
    host: &str,
    port_u64: u64,
    endpoint: &str,
    token: &str,
    has_started_at: bool,
) -> Option<String> {
    if host != LOOPBACK_HOST {
        return Some(format!("Console lock host must match {LOOPBACK_HOST}"));
    }
    if !(1..=65535).contains(&port_u64) {
        return Some("Console lock port invalid".into());
    }
    let expected = format!("http://{LOOPBACK_HOST}:{port_u64}/");
    let Ok(parsed) = url::Url::parse(endpoint) else {
        return Some("Console lock endpoint invalid".into());
    };
    if parsed.scheme() != "http"
        || parsed.path() != "/"
        || parsed.host_str() != Some(LOOPBACK_HOST)
        || parsed.port() != Some(port_u64 as u16)
        || endpoint != expected
    {
        return Some("Console lock endpoint mismatch".into());
    }
    if token.is_empty() {
        return Some("it has no token".into());
    }
    if !has_started_at {
        return Some("its startedAt is not a number".into());
    }
    None
}

// ---------- Pure helpers & atomic file persistence ----------

fn same_instance(a: &LockPayload, b: &LockPayload) -> bool {
    a.pid == b.pid
        && a.started_at == b.started_at
        && a.token == b.token
        && a.endpoint == b.endpoint
        && a.version == b.version
}

fn is_valid_linux_path(path: &str) -> bool {
    path.starts_with('/')
        && path.len() > 1
        && path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'/' | b'-'))
        && !path.split('/').any(|seg| seg == "..")
}

fn is_safe_env_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes[0].is_ascii_uppercase()
        && bytes[1..]
            .iter()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || *b == b'_')
}

fn is_safe_env_value(value: &str) -> bool {
    value.bytes().all(|b| {
        b.is_ascii_alphanumeric()
            || matches!(b, b' ' | b'_' | b'.' | b'/' | b':' | b'@' | b'=' | b'+' | b'-')
    })
}

fn parse_key_value_fields(output: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in output.lines() {
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        if !k.is_empty()
            && k.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        {
            map.insert(k.to_string(), v.trim().to_string());
        }
    }
    map
}

fn sanitize_tool_key(tool: &str) -> String {
    tool.chars()
        .map(|c| {
            if c.is_ascii_lowercase() || c.is_ascii_digit() {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn starts_with_semver_triplet(s: &str) -> bool {
    let mut parts = s.split('.');
    let Some(a) = parts.next() else {
        return false;
    };
    let Some(b) = parts.next() else {
        return false;
    };
    let Some(c) = parts.next() else {
        return false;
    };
    !a.is_empty()
        && a.bytes().all(|x| x.is_ascii_digit())
        && !b.is_empty()
        && b.bytes().all(|x| x.is_ascii_digit())
        && c.bytes().next().is_some_and(|x| x.is_ascii_digit())
}

fn parse_linux_node_archive_top(archive_name: &str) -> Option<&str> {
    let top = archive_name
        .strip_suffix(".tar.xz")
        .or_else(|| archive_name.strip_suffix(".tar.gz"))?;
    let rest = top.strip_prefix("node-v")?;
    let (ver, suffix) = rest.split_once("-linux-")?;
    if suffix != "x64" && suffix != "arm64" {
        return None;
    }
    let mut parts = ver.split('.');
    for _ in 0..3 {
        let p = parts.next()?;
        if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
    }
    if parts.next().is_some() {
        return None;
    }
    Some(top)
}

fn tail_str(s: &str, max_chars: usize) -> String {
    let chars: Vec<char> = s.chars().collect();
    if chars.len() <= max_chars {
        s.to_string()
    } else {
        chars[chars.len() - max_chars..].iter().collect()
    }
}

fn watch_snapshot_key(views: &[WslConsoleView]) -> String {
    let tuples: Vec<Value> = views
        .iter()
        .map(|v| {
            json!([
                v.key,
                v.lifecycle.map(|l| l.as_str()),
                v.phase.map(|p| p.as_str()),
                v.management.as_str(),
                v.origin,
                v.maintenance,
                v.updating,
                v.failure.map(|f| f.as_str()),
                v.missing_tools,
            ])
        })
        .collect();
    serde_json::to_string(&tuples).unwrap_or_default()
}

fn load_registry_records(registry_file: &Path) -> Vec<WslConsoleRecord> {
    let Ok(text) = fs::read_to_string(registry_file) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&text) else {
        return Vec::new();
    };
    let Some(arr) = parsed.get("consoles").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| serde_json::from_value::<WslConsoleRecord>(item.clone()).ok())
        .filter(|r| !r.id.is_empty() && !r.distro.is_empty() && !r.user.is_empty() && is_valid_linux_path(&r.home))
        .collect()
}

fn atomic_write_private(path: &Path, data: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
        #[cfg(unix)]
        let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
    }
    let staging = path.with_extension(format!(
        "json.{}-{}.tmp",
        std::process::id(),
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    ));
    let mut opts = OpenOptions::new();
    opts.create_new(true).write(true);
    #[cfg(unix)]
    opts.mode(0o600);
    let mut file = opts.open(&staging)?;
    if let Err(err) = file.write_all(data).and_then(|()| file.sync_all()) {
        drop(file);
        let _ = fs::remove_file(&staging);
        return Err(err);
    }
    drop(file);
    #[cfg(unix)]
    let _ = fs::set_permissions(&staging, fs::Permissions::from_mode(0o600));

    if let Err(err) = atomic_replace(&staging, path) {
        let _ = fs::remove_file(&staging);
        return Err(err);
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn atomic_replace(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::rename(src, dst)
}

#[cfg(target_os = "windows")]
fn atomic_replace(src: &Path, dst: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };

    let src_w: Vec<u16> = src.as_os_str().encode_wide().chain(Some(0)).collect();
    let dst_w: Vec<u16> = dst.as_os_str().encode_wide().chain(Some(0)).collect();
    let flags = MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH;
    let delays = [50u64, 100, 200, 400];
    for (idx, &wait_ms) in delays.iter().enumerate() {
        let res = unsafe { MoveFileExW(PCWSTR(src_w.as_ptr()), PCWSTR(dst_w.as_ptr()), flags) };
        match res {
            Ok(()) => return Ok(()),
            Err(_) => {
                let err = std::io::Error::last_os_error();
                let retryable = matches!(err.raw_os_error(), Some(5 | 32 | 33));
                if !retryable || idx + 1 == delays.len() {
                    return Err(err);
                }
                std::thread::sleep(Duration::from_millis(wait_ms));
            }
        }
    }
    Ok(())
}

fn spawn_background<F>(fut: F)
where
    F: std::future::Future<Output = ()> + Send + 'static,
{
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(fut);
    } else {
        tauri::async_runtime::spawn(fut);
    }
}

#[allow(dead_code)]
fn _keep_lifecycle_import() {
    let _ = lifecycle::CONSOLE_LIFECYCLE_WIRE;
}

#[cfg(test)]
mod tests;
