//! Managed Console sidecar supervisor.
//! Ports `runtime/fleet-desktop/src/sidecar-supervisor.ts` under the single lifecycle contract:
//! never removes an external or unverified lock, never signals a process without proven identity.
#![allow(dead_code)]

use std::{
    collections::HashMap,
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use parking_lot::Mutex;
use serde_json::Value;
use tokio::{
    io::{AsyncReadExt, AsyncRead},
    process::Child,
};

use crate::core::{log::Logger, types::ManagedConnection};
use super::{
    environment::SidecarRuntime,
    lifecycle::{
        self, ConsoleManagedLifecycle, ConsoleManagementRelation, ConsoleObservedState,
        LifecycleWait, LockFileObservation, LockInstanceState, LockPayload, ProbeResult,
        ProcessSignal, ProvenStartCapture, StopLadderResult, StopRequestKind, WaitReporter,
        CONSOLE_SERVE_EXIT_LOCK_HELD, CONSOLE_START_POLL_MS, CONSOLE_START_TIMEOUT_MS,
        EXTERNAL_ESCALATION_MS, INTERACTIVE_PROBE_TIMEOUT_MS, KILL_CONFIRM_MS,
        PRELOCK_CHILD_GRACE_MS, STOP_POLL_MS,
    },
};

pub const HOME_CONNECTION_KEY: &str = "home";
const SLOT_PASSES: usize = 4;
const STDERR_TAIL_CHARS: usize = 4_000;

#[derive(Debug, Clone)]
pub struct SidecarManagedState {
    pub management: ConsoleManagementRelation,
    pub lifecycle: Option<ConsoleManagedLifecycle>,
    pub identity_proven: bool,
}

#[derive(Debug, Clone)]
pub struct SidecarEnding {
    pub pid: u32,
    pub code: Option<i32>,
    pub signal: Option<i32>,
    pub outcome: Option<String>,
}

#[derive(Debug, Clone)]
pub struct SidecarLockDiagnostic {
    pub pid: u32,
    pub lock_file: PathBuf,
    pub observed: String,
    pub reason: String,
}

#[derive(Debug, thiserror::Error)]
pub enum SidecarError {
    #[error("{code}")]
    Conflict {
        code: String,
        diagnostic: SidecarLockDiagnostic,
    },
    #[error("{code}")]
    StartError {
        code: String,
        detail: String,
        ending: Option<SidecarEnding>,
    },
    #[error("{0}")]
    Other(String),
}

#[derive(Clone)]
pub enum ManagedLookupEntry {
    Proven(ManagedConnection),
    Unverified { key: String, token: Option<String> },
}

enum LockRead {
    Absent,
    Blocked { code: &'static str, detail: String },
    Untrusted { bytes: Vec<u8>, pid: u32, alive: bool, issue: String },
    Trusted { bytes: Vec<u8>, lock: LockPayload, alive: bool },
}

enum SlotDecision {
    Adopt { url: String },
    Ready,
    Changed,
}

struct OwnChild {
    pid: u32,
    child: Child,
    #[cfg(target_os = "windows")]
    _job: Option<super::lifecycle_windows::ChildJob>,
    stopping: bool,
    ready: bool,
    lock: Option<LockPayload>,
    lifecycle_wire: Option<u64>,
    stop_request: Option<Value>,
}

struct StartupMonitor {
    stderr_tail: Mutex<String>,
    failure: Mutex<Option<SidecarError>>,
    ready: AtomicBool,
}

pub type RuntimeResolver = Arc<
    dyn Fn() -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<SidecarRuntime, SidecarError>> + Send>>
        + Send
        + Sync,
>;
pub type UnexpectedExitCallback = Arc<dyn Fn(Option<SidecarEnding>) + Send + Sync>;

pub struct SidecarSupervisor {
    lock_file: PathBuf,
    owner_id: String,
    legacy_lock_cleanup: bool,
    service_env: Mutex<HashMap<String, String>>,
    service_version: Mutex<String>,
    fixed_runtime: Mutex<Option<SidecarRuntime>>,
    resolver: Mutex<Option<RuntimeResolver>>,
    own_child: Arc<Mutex<Option<OwnChild>>>,
    on_unexpected_exit: Mutex<Option<UnexpectedExitCallback>>,
    log: Logger,
}

impl SidecarSupervisor {
    pub fn new(
        lock_file: PathBuf,
        owner_id: String,
        service_version: String,
        service_env: HashMap<String, String>,
        fixed_runtime: Option<SidecarRuntime>,
        legacy_lock_cleanup: bool,
        log: Logger,
    ) -> Self {
        Self {
            lock_file,
            owner_id,
            legacy_lock_cleanup,
            service_env: Mutex::new(service_env),
            service_version: Mutex::new(service_version),
            fixed_runtime: Mutex::new(fixed_runtime),
            resolver: Mutex::new(None),
            own_child: Arc::new(Mutex::new(None)),
            on_unexpected_exit: Mutex::new(None),
            log,
        }
    }

    pub fn lock_file(&self) -> &Path {
        &self.lock_file
    }

    pub fn owner_id(&self) -> &str {
        &self.owner_id
    }

    pub fn set_service_env(&self, env_map: HashMap<String, String>) {
        *self.service_env.lock() = env_map;
    }

    pub fn set_runtime_resolver(&self, resolver: RuntimeResolver) {
        *self.resolver.lock() = Some(resolver);
    }

    pub fn set_on_unexpected_exit(&self, callback: UnexpectedExitCallback) {
        *self.on_unexpected_exit.lock() = Some(callback);
    }

    /// Adopts this Desktop's running Console or starts one.
    pub async fn start_or_adopt(
        self: &Arc<Self>,
        report: Option<WaitReporter>,
        pinned: Option<SidecarRuntime>,
    ) -> Result<String, SidecarError> {
        let mut runtime = pinned;
        if let Some(ref rt) = runtime {
            *self.service_version.lock() = rt.service_version.clone();
        }
        for pass in 0.. {
            let slot = self.prepare_slot(runtime.as_ref(), report.as_ref()).await?;
            match slot {
                SlotDecision::Adopt { url } => return Ok(url),
                SlotDecision::Ready if runtime.is_some() => break,
                SlotDecision::Ready | SlotDecision::Changed => {}
            }
            if pass + 1 >= SLOT_PASSES {
                return Err(SidecarError::Other("console_lock_changed_before_start".into()));
            }
            if runtime.is_none() {
                runtime = Some(self.resolve_runtime().await?);
            }
        }
        let runtime = runtime.ok_or_else(|| SidecarError::Other("sidecar_runtime_resolver_missing".into()))?;
        self.launch(&runtime, report.as_ref()).await
    }

    async fn prepare_slot(
        &self,
        runtime: Option<&SidecarRuntime>,
        report: Option<&WaitReporter>,
    ) -> Result<SlotDecision, SidecarError> {
        let read = self.read_lock_settled().await;
        match read {
            LockRead::Absent => Ok(SlotDecision::Ready),
            LockRead::Blocked { code, detail } => Err(SidecarError::StartError {
                code: code.into(),
                detail,
                ending: None,
            }),
            LockRead::Untrusted { bytes, pid, alive, issue } => {
                if alive {
                    return Err(self.conflict(
                        "console_lock_process_unverified",
                        pid,
                        "untrusted",
                        &format!("the lock cannot be trusted ({issue})"),
                    ));
                }
                self.leave_exited_lock(&bytes, pid, runtime)
            }
            LockRead::Trusted { bytes, lock, alive } => {
                let pid = lock.pid;
                if !alive {
                    return self.leave_exited_lock(&bytes, pid, runtime);
                }
                let owned = self.is_owned(&lock);
                if self.is_own_live_child(pid) {
                    let own = self.observe(&lock).await;
                    if owned && answers_for(own.probe.as_ref(), pid) {
                        return Ok(SlotDecision::Adopt { url: console_url(&lock) });
                    }
                    if let Some(r) = report {
                        r(LifecycleWait::StopLadder);
                    }
                    let wire = own
                        .probe
                        .as_ref()
                        .and_then(|p| p.health.as_ref())
                        .and_then(|h| h.lifecycle_wire)
                        .or_else(|| self.own_child_wire(pid));
                    let stop_req = own
                        .probe
                        .as_ref()
                        .and_then(|p| p.stop_request.clone())
                        .or_else(|| self.own_child_stop_request(pid));
                    self.stop_requested(pid, Some(&lock), wire, stop_req, None).await?;
                    return Ok(SlotDecision::Changed);
                }
                let mut observed = self.observe(&lock).await;
                let start_deadline = Instant::now() + Duration::from_millis(CONSOLE_START_TIMEOUT_MS);
                if observed.state == ConsoleObservedState::Starting {
                    if let Some(r) = report {
                        r(LifecycleWait::OwnerStarting);
                    }
                }
                while observed.state == ConsoleObservedState::Starting && Instant::now() < start_deadline {
                    tokio::time::sleep(Duration::from_millis(CONSOLE_START_POLL_MS)).await;
                    observed = self.observe(&lock).await;
                }
                match observed.state {
                    ConsoleObservedState::Exited => self.leave_exited_lock(&bytes, pid, runtime),
                    ConsoleObservedState::Replaced => {
                        let detail = lifecycle::describe_replaced_lock_author(&self.lock_file, pid);
                        let first = detail.lines().next().unwrap_or_default();
                        self.log.error(format!("console_lock_held: {first}"));
                        Err(SidecarError::StartError {
                            code: "console_lock_held".into(),
                            detail,
                            ending: None,
                        })
                    }
                    ConsoleObservedState::Releasing => Ok(SlotDecision::Changed),
                    ConsoleObservedState::Stopping => {
                        if let Some(r) = report {
                            r(LifecycleWait::OwnerStopping);
                        }
                        let ended = self.wait_for_others_stop(&lock).await;
                        if ended == StopLadderResult::Held {
                            return Err(self.conflict(
                                "console_lock_process_unverified",
                                pid,
                                "stopping",
                                "it closed its listener but kept the lock past the stop budget",
                            ));
                        }
                        Ok(SlotDecision::Changed)
                    }
                    _ => {
                        if answers_for(observed.probe.as_ref(), pid) {
                            if owned {
                                return Ok(SlotDecision::Adopt { url: console_url(&lock) });
                            }
                            return Err(self.conflict(
                                "cli_daemon_requires_confirmation",
                                pid,
                                observed.state.as_str(),
                                "another owner's Console answered as healthy",
                            ));
                        }
                        if !owned {
                            return Err(self.conflict(
                                "console_lock_foreign_process_unhealthy",
                                pid,
                                observed.state.as_str(),
                                "another owner's Console did not answer as healthy",
                            ));
                        }
                        let reason = if observed.state == ConsoleObservedState::Starting {
                            "it kept starting past the start budget"
                        } else {
                            "it did not prove it is the Console"
                        };
                        Err(self.conflict(
                            "console_lock_process_unverified",
                            pid,
                            observed.state.as_str(),
                            reason,
                        ))
                    }
                }
            }
        }
    }

    fn leave_exited_lock(
        &self,
        bytes: &[u8],
        pid: u32,
        runtime: Option<&SidecarRuntime>,
    ) -> Result<SlotDecision, SidecarError> {
        let Some(rt) = runtime else {
            return Ok(SlotDecision::Ready);
        };
        if self.legacy_lock_cleanup && lifecycle::is_pre_reclaim_console_version(&rt.service_version) {
            self.remove_legacy_stale_lock(bytes)?;
            self.log.info(format!(
                "removed the lock left by exited pid {pid}: Console {} cannot reclaim it",
                rt.service_version
            ));
            return Ok(SlotDecision::Ready);
        }
        self.log.info(format!(
            "left the lock of exited pid {pid} in place for the starting Console to reclaim"
        ));
        Ok(SlotDecision::Ready)
    }

    async fn launch(
        self: &Arc<Self>,
        runtime: &SidecarRuntime,
        report: Option<&WaitReporter>,
    ) -> Result<String, SidecarError> {
        let env_snapshot = self.service_env.lock().clone();
        let cwd = runtime
            .cli_path
            .parent()
            .and_then(Path::parent)
            .unwrap_or(&runtime.service_root);
        let mut cmd = tokio::process::Command::new(&runtime.node_path);
        cmd.arg(&runtime.cli_path)
            .arg("serve")
            .current_dir(cwd)
            .env_clear()
            .envs(&env_snapshot)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd
            .spawn()
            .map_err(|err| SidecarError::Other(format!("sidecar_spawn_failed: {err}")))?;

        let pid = child
            .id()
            .ok_or_else(|| SidecarError::Other("sidecar_spawn_failed: missing child pid".into()))?;
        #[cfg(target_os = "windows")]
        let job = super::lifecycle_windows::ChildJob::assign_pid(pid);
        let monitor = Arc::new(StartupMonitor {
            stderr_tail: Mutex::new(String::new()),
            failure: Mutex::new(None),
            ready: AtomicBool::new(false),
        });

        if let Some(stdout) = child.stdout.take() {
            let log = self.log.clone();
            tokio::spawn(pipe_stream(stdout, log, None));
        }
        if let Some(stderr) = child.stderr.take() {
            let log = self.log.clone();
            let mon = monitor.clone();
            tokio::spawn(pipe_stream(stderr, log, Some(mon)));
        }

        {
            let mut slot = self.own_child.lock();
            *slot = Some(OwnChild {
                pid,
                child,
                #[cfg(target_os = "windows")]
                _job: job,
                stopping: false,
                ready: false,
                lock: None,
                lifecycle_wire: None,
                stop_request: None,
            });
        }

        // Background watcher polls try_wait() every 100ms while holding own_child mutex,
        // ensuring zero race between waitpid reaping and signal delivery.
        let sup_weak = Arc::downgrade(self);
        let mon_watch = monitor.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(100)).await;
                let Some(sup) = sup_weak.upgrade() else { break };
                if sup.poll_own_child_exit(pid, &mon_watch) {
                    break;
                }
            }
        });

        let deadline = Instant::now() + Duration::from_millis(CONSOLE_START_TIMEOUT_MS);
        if let Some(r) = report {
            r(LifecycleWait::SpawnedStarting);
        }

        let start_result: Result<String, SidecarError> = async {
            loop {
                self.poll_own_child_exit(pid, &monitor);
                if let Some(err) = monitor.failure.lock().take() {
                    return Err(err);
                }
                if Instant::now() >= deadline {
                    return Err(SidecarError::Other("sidecar_readiness_timeout".into()));
                }
                tokio::time::sleep(Duration::from_millis(CONSOLE_START_POLL_MS)).await;
                self.poll_own_child_exit(pid, &monitor);
                if let Some(err) = monitor.failure.lock().take() {
                    return Err(err);
                }

                let read = self.read_lock();
                let LockRead::Trusted { lock, alive: true, .. } = read else {
                    continue;
                };
                let own = lock.pid == pid;
                if own {
                    if let Some(ref mut c) = *self.own_child.lock() {
                        if c.pid == pid {
                            c.lock = Some(lock.clone());
                        }
                    }
                }
                let answer = lifecycle::probe_health(&lock, INTERACTIVE_PROBE_TIMEOUT_MS).await;
                if !answers_for(Some(&answer), lock.pid) {
                    continue;
                }
                if own {
                    if let Some(ref mut c) = *self.own_child.lock() {
                        if c.pid == pid {
                            c.lifecycle_wire = answer.health.as_ref().and_then(|h| h.lifecycle_wire);
                            c.stop_request = answer.stop_request.clone();
                            c.ready = true;
                        }
                    }
                }
                if !self.is_owned(&lock) {
                    return Err(self.conflict(
                        "cli_daemon_requires_confirmation",
                        lock.pid,
                        "ready",
                        "another owner's Console took the lock and answered as healthy",
                    ));
                }
                monitor.ready.store(true, Ordering::SeqCst);
                return Ok(console_url(&lock));
            }
        }
        .await;

        match start_result {
            Ok(url) => Ok(url),
            Err(err) => {
                self.fail_startup(pid, report).await;
                Err(err)
            }
        }
    }

    /// Checks whether own child `pid` has exited, handling exit record and callbacks.
    /// Returns `true` when the child is gone (so the watcher loop exits).
    fn poll_own_child_exit(&self, pid: u32, monitor: &StartupMonitor) -> bool {
        let mut slot = self.own_child.lock();
        let Some(ref mut own) = *slot else {
            return true;
        };
        if own.pid != pid {
            return true;
        }
        match own.child.try_wait() {
            Ok(None) => false,
            Ok(Some(status)) => {
                let code = status.code();
                #[cfg(unix)]
                let signal = {
                    use std::os::unix::process::ExitStatusExt;
                    status.signal()
                };
                #[cfg(not(unix))]
                let signal: Option<i32> = None;
                let stopping = own.stopping;
                let was_ready = own.ready || monitor.ready.load(Ordering::SeqCst);
                let outcome = if stopping {
                    None
                } else {
                    own.lock.as_ref().map(|lock| {
                        lifecycle::read_console_ending(
                            &self.lock_file,
                            pid,
                            lock.started_at,
                            own.lifecycle_wire,
                        )
                    })
                };
                let ending = SidecarEnding { pid, code, signal, outcome: outcome.clone() };
                *slot = None;
                drop(slot);

                let summary = format!(
                    "code={} signal={}",
                    code.map(|c| c.to_string()).unwrap_or_else(|| "null".into()),
                    signal.map(|s| s.to_string()).unwrap_or_else(|| "null".into())
                );
                let tail = monitor.stderr_tail.lock().trim().to_string();
                if !was_ready && code == Some(CONSOLE_SERVE_EXIT_LOCK_HELD) {
                    let mut fail = monitor.failure.lock();
                    if fail.is_none() {
                        *fail = Some(SidecarError::StartError {
                            code: "console_lock_held".into(),
                            detail: tail,
                            ending: Some(ending),
                        });
                    }
                    self.log.error(format!(
                        "console_lock_held: the sidecar exited without taking {} ({summary})",
                        self.lock_file.display()
                    ));
                    return true;
                }
                let failure_code = format!(
                    "{}: {summary}",
                    if was_ready { "sidecar_exited" } else { "sidecar_exited_before_ready" }
                );
                if !was_ready {
                    let mut fail = monitor.failure.lock();
                    if fail.is_none() {
                        *fail = Some(SidecarError::StartError {
                            code: failure_code.clone(),
                            detail: tail,
                            ending: Some(ending.clone()),
                        });
                    }
                }
                if stopping {
                    self.log.info(format!("{failure_code} (stop requested)"));
                    return true;
                }
                self.log.error(format!(
                    "{failure_code} outcome={}",
                    outcome.as_deref().unwrap_or("unrecorded")
                ));
                if was_ready {
                    let cb = self.on_unexpected_exit.lock().clone();
                    if let Some(cb) = cb {
                        cb(Some(ending));
                    }
                }
                true
            }
            Err(_) => {
                *slot = None;
                true
            }
        }
    }

    async fn fail_startup(&self, pid: u32, report: Option<&WaitReporter>) {
        if !self.is_own_live_child(pid) {
            return;
        }
        let res: Result<(), SidecarError> = async {
            if lifecycle::lock_instance_state(&self.lock_file, pid, None) == LockInstanceState::Held {
                let lock = match self.read_lock() {
                    LockRead::Trusted { lock, .. } if lock.pid == pid => Some(lock),
                    _ => self.own_child_lock(pid),
                };
                if let Some(r) = report {
                    r(LifecycleWait::StopLadder);
                }
                let wire = self.own_child_wire(pid);
                let stop_req = if cfg!(target_os = "windows") {
                    if let Some(ref l) = lock {
                        lifecycle::probe_health(l, INTERACTIVE_PROBE_TIMEOUT_MS)
                            .await
                            .stop_request
                            .or_else(|| self.own_child_stop_request(pid))
                    } else {
                        self.own_child_stop_request(pid)
                    }
                } else {
                    self.own_child_stop_request(pid)
                };
                let _ = self.stop_requested(pid, lock.as_ref(), wire, stop_req, None).await?;
            } else {
                self.mark_own_child_stopping(pid, true);
                let _ = self.signal_checked(pid, ProcessSignal::Term);
                if !self.wait_until(|| !self.is_own_live_child(pid), PRELOCK_CHILD_GRACE_MS).await {
                    let _ = self.signal_checked(pid, ProcessSignal::Kill);
                    let _ = self.wait_until(|| !self.is_own_live_child(pid), KILL_CONFIRM_MS).await;
                }
                self.mark_own_child_stopping(pid, false);
            }
            Ok(())
        }
        .await;
        if let Err(err) = res {
            self.log.error(format!("sidecar_cleanup_failed: pid {pid}: {err}"));
        }
    }

    pub async fn managed_state(&self) -> SidecarManagedState {
        self.read_managed().await.0
    }

    pub async fn managed_browser(&self) -> Option<ManagedConnection> {
        self.managed_browser_lookup()
            .await
            .into_iter()
            .find_map(|entry| match entry {
                ManagedLookupEntry::Proven(conn) => Some(conn),
                ManagedLookupEntry::Unverified { .. } => None,
            })
    }

    pub async fn managed_browser_lookup(&self) -> Vec<ManagedLookupEntry> {
        let (state, lock, unverified) = self.read_managed().await;
        if let Some(token) = unverified {
            return vec![ManagedLookupEntry::Unverified {
                key: HOME_CONNECTION_KEY.into(),
                token,
            }];
        }
        if state.management != ConsoleManagementRelation::ThisDesktop
            || state.lifecycle != Some(ConsoleManagedLifecycle::Running)
            || !state.identity_proven
        {
            return vec![];
        }
        let Some(lock) = lock else { return vec![] };
        if !self.is_owned(&lock) {
            return vec![];
        }
        let Some(origin) = origin_from_endpoint(&lock.endpoint) else {
            return vec![];
        };
        vec![ManagedLookupEntry::Proven(ManagedConnection {
            key: HOME_CONNECTION_KEY.into(),
            origin,
            token: lock.token,
            owner_id: self.owner_id.clone(),
            access_path: "loopback".into(),
        })]
    }

    async fn read_managed(&self) -> (SidecarManagedState, Option<LockPayload>, Option<Option<String>>) {
        let plain = |management, lifecycle, identity_proven| {
            (SidecarManagedState { management, lifecycle, identity_proven }, None, None)
        };
        let read = self.read_lock_settled().await;
        match read {
            LockRead::Absent => plain(
                ConsoleManagementRelation::ThisDesktop,
                Some(ConsoleManagedLifecycle::Stopped),
                false,
            ),
            LockRead::Blocked { code: "console_lock_ownerless", .. } => (
                SidecarManagedState {
                    management: ConsoleManagementRelation::Unknown,
                    lifecycle: None,
                    identity_proven: false,
                },
                None,
                Some(None),
            ),
            LockRead::Blocked { .. } => plain(ConsoleManagementRelation::Unknown, None, false),
            LockRead::Untrusted { alive: false, .. } => plain(
                ConsoleManagementRelation::ThisDesktop,
                Some(ConsoleManagedLifecycle::Stopped),
                false,
            ),
            LockRead::Untrusted { alive: true, .. } => {
                plain(ConsoleManagementRelation::Unknown, None, false)
            }
            LockRead::Trusted { alive: false, .. } => plain(
                ConsoleManagementRelation::ThisDesktop,
                Some(ConsoleManagedLifecycle::Stopped),
                false,
            ),
            LockRead::Trusted { lock, alive: true, .. } => {
                let management = lifecycle::classify_management(
                    lock.owner_raw.as_ref(),
                    Some(&self.owner_id),
                );
                if management != ConsoleManagementRelation::ThisDesktop {
                    return plain(management, None, false);
                }
                if self.is_own_stopping_child(lock.pid) {
                    return plain(management, Some(ConsoleManagedLifecycle::Stopping), true);
                }
                let observed = self.observe(&lock).await;
                let own = self.is_own_live_child(lock.pid);
                match observed.state {
                    ConsoleObservedState::Exited => {
                        plain(management, Some(ConsoleManagedLifecycle::Stopped), false)
                    }
                    ConsoleObservedState::Starting => {
                        plain(management, Some(ConsoleManagedLifecycle::Starting), own)
                    }
                    ConsoleObservedState::Stopping | ConsoleObservedState::Releasing => {
                        plain(management, Some(ConsoleManagedLifecycle::Stopping), own)
                    }
                    state if state != ConsoleObservedState::Replaced
                        && (own || answers_for(observed.probe.as_ref(), lock.pid)) =>
                    {
                        (
                            SidecarManagedState {
                                management,
                                lifecycle: Some(ConsoleManagedLifecycle::Running),
                                identity_proven: true,
                            },
                            Some(lock),
                            None,
                        )
                    }
                    ConsoleObservedState::Unverified => (
                        SidecarManagedState {
                            management,
                            lifecycle: None,
                            identity_proven: false,
                        },
                        None,
                        Some(Some(lock.token)),
                    ),
                    _ => plain(management, None, false),
                }
            }
        }
    }

    pub async fn restart(
        self: &Arc<Self>,
        report: Option<WaitReporter>,
    ) -> Result<String, SidecarError> {
        if let Some(ref r) = report {
            r(LifecycleWait::StopLadder);
        }
        self.stop().await;
        self.start_or_adopt(report, None).await
    }

    pub async fn prove_update(
        &self,
        connection: &ManagedConnection,
        version: &str,
    ) -> Result<LockPayload, SidecarError> {
        let LockRead::Trusted { lock, alive: true, .. } = self.read_lock() else {
            return Err(SidecarError::Other("target_changed".into()));
        };
        let origin = origin_from_endpoint(&lock.endpoint);
        let probe = lifecycle::probe_health(&lock, INTERACTIVE_PROBE_TIMEOUT_MS).await;
        if !self.is_owned(&lock)
            || lock.version != version
            || connection.token != lock.token
            || connection.owner_id != self.owner_id
            || origin.as_deref() != Some(connection.origin.as_str())
            || !answers_for(Some(&probe), lock.pid)
        {
            return Err(SidecarError::Other("target_changed".into()));
        }
        Ok(lock)
    }

    /// Proves identity, verifies the lock has not changed, stops the managed Console for an
    /// in-place update, and confirms exit before promotion proceeds (`sidecar-supervisor.ts stopForUpdate`).
    pub async fn stop_for_update<Q>(
        &self,
        connection: &ManagedConnection,
        expected: &LockPayload,
        quitting: Q,
    ) -> Result<(), SidecarError>
    where
        Q: Fn() -> bool,
    {
        let lock = self.prove_update(connection, &expected.version).await?;
        if lock.pid != expected.pid || lock.started_at != expected.started_at || quitting() {
            return Err(SidecarError::Other("target_changed".into()));
        }
        let LockRead::Trusted { lock: current, alive: true, .. } = self.read_lock() else {
            return Err(SidecarError::Other("target_changed".into()));
        };
        if quitting()
            || !self.is_owned(&current)
            || current.token != lock.token
            || current.pid != lock.pid
            || current.started_at != lock.started_at
            || current.endpoint != lock.endpoint
            || current.version != lock.version
        {
            return Err(SidecarError::Other("target_changed".into()));
        }
        let own = self.is_own_live_child(lock.pid);
        let capture = if own {
            None
        } else {
            Some(ProvenStartCapture::start(lock.pid, lifecycle::now_epoch_ms()))
        };
        let wire = if own { self.own_child_wire(lock.pid) } else { None };
        let stop_req = if cfg!(target_os = "windows") {
            lifecycle::probe_health(&lock, INTERACTIVE_PROBE_TIMEOUT_MS)
                .await
                .stop_request
        } else {
            None
        };
        let _ = self
            .stop_requested(lock.pid, Some(&lock), wire, stop_req, capture)
            .await?;
        if !self
            .wait_until(|| !lifecycle::is_pid_alive(lock.pid), KILL_CONFIRM_MS)
            .await
        {
            return Err(SidecarError::Other("handoff_aborted".into()));
        }
        match self.read_lock() {
            LockRead::Absent if !quitting() => Ok(()),
            LockRead::Trusted { lock: fin, alive: false, .. }
                if !quitting() && fin.token == lock.token =>
            {
                Ok(())
            }
            _ => Err(SidecarError::Other("target_changed".into())),
        }
    }

    pub async fn stop(&self) {
        let LockRead::Trusted { lock, alive, .. } = self.read_lock() else {
            return;
        };
        if !self.is_owned(&lock) {
            return;
        }
        let pid = lock.pid;
        if !alive {
            self.log.info(format!(
                "left the lock of exited pid {pid} in place for the next Console to reclaim"
            ));
            return;
        }
        if self.is_own_live_child(pid) {
            let wire = self.own_child_wire(pid);
            let stop_req = self.own_child_stop_request(pid);
            if let Err(err) = self
                .stop_requested(pid, Some(&lock), wire, stop_req, None)
                .await
            {
                self.log.error(format!(
                    "console_lock_process_unhealthy: pid {pid} could not be stopped; continuing Quit: {err}"
                ));
            }
            return;
        }
        let proven_at = lifecycle::now_epoch_ms();
        let observed = self.observe(&lock).await;
        if observed.identity != lifecycle::ConsoleIdentity::Verified {
            self.log.error(format!(
                "console_lock_process_{}: pid {pid} holds {}; left running without a signal",
                observed.state.as_str(),
                self.lock_file.display()
            ));
            return;
        }
        let capture = ProvenStartCapture::start(pid, proven_at);
        let wire = observed
            .probe
            .as_ref()
            .and_then(|p| p.health.as_ref())
            .and_then(|h| h.lifecycle_wire);
        let stop_req = observed.probe.as_ref().and_then(|p| p.stop_request.clone());
        if let Err(err) = self
            .stop_requested(pid, Some(&lock), wire, stop_req, Some(capture))
            .await
        {
            self.log.error(format!(
                "console_lock_process_unhealthy: pid {pid} could not be stopped; continuing Quit: {err}"
            ));
        }
    }

    async fn stop_requested(
        &self,
        pid: u32,
        lock: Option<&LockPayload>,
        lifecycle_wire: Option<u64>,
        stop_request: Option<Value>,
        proven_start: Option<ProvenStartCapture>,
    ) -> Result<StopLadderResult, SidecarError> {
        let is_own = self.is_own_live_child(pid);
        if is_own {
            self.mark_own_child_stopping(pid, true);
        }
        let request = match lock {
            Some(l) => {
                lifecycle::deliver_console_stop(
                    Some(l),
                    stop_request.as_ref(),
                    INTERACTIVE_PROBE_TIMEOUT_MS,
                    || async { self.observe(l).await.state },
                )
                .await
            }
            None => StopRequestKind::Signal,
        };
        let token = lock.map(|l| l.token.as_str());
        let lock_file = self.lock_file.clone();
        let ended = lifecycle::run_stop_ladder(
            request,
            || {
                if is_own {
                    self.is_own_live_child(pid)
                } else {
                    lifecycle::is_pid_alive(pid)
                }
            },
            || lifecycle::lock_instance_state(&lock_file, pid, token) == LockInstanceState::Released,
            || async {
                match lock {
                    Some(l) => {
                        lifecycle::reprove_instance(&lock_file, l, proven_start, || {
                            self.is_own_live_child(pid)
                        })
                        .await
                    }
                    None => {
                        if let Some(c) = proven_start {
                            c.abort();
                        }
                        self.is_own_live_child(pid)
                    }
                }
            },
            |sig| self.signal_checked(pid, sig),
            EXTERNAL_ESCALATION_MS,
        )
        .await;

        if is_own {
            self.mark_own_child_stopping(pid, false);
        }

        let mut forced_recorded = ended == StopLadderResult::Forced;
        if ended == StopLadderResult::Forced {
            if let Some(l) = lock {
                if let Ok(written) = lifecycle::write_forced_exit_record(&self.lock_file, pid, l.started_at) {
                    forced_recorded = written;
                }
            }
        }
        let outcome = if forced_recorded {
            Some("forced-external".into())
        } else if ended != StopLadderResult::Exited && ended != StopLadderResult::Forced {
            None
        } else if let Some(l) = lock {
            Some(lifecycle::read_console_ending_with_options(
                &self.lock_file,
                pid,
                l.started_at,
                lifecycle_wire,
                request == StopRequestKind::Signal,
                cfg!(target_os = "windows"),
            ))
        } else {
            Some("unrecorded".into())
        };

        let line = match outcome.as_deref() {
            Some(o) => format!("console_stop: pid {pid} {} {} outcome={o}", request.as_str(), ended.as_str()),
            None => format!("console_stop: pid {pid} {} {}", request.as_str(), ended.as_str()),
        };
        if outcome.as_deref() == Some("clean") {
            self.log.info(line);
        } else {
            self.log.error(line);
        }

        if ended == StopLadderResult::Unproven {
            return Err(self.conflict(
                "console_lock_process_unverified",
                pid,
                "unverified",
                "its identity could not be proven again before SIGKILL; no further signal sent",
            ));
        }
        if ended == StopLadderResult::KillFailed {
            return Err(self.conflict(
                "console_lock_process_unhealthy",
                pid,
                "stopping",
                "it outlived SIGKILL",
            ));
        }
        Ok(ended)
    }

    async fn wait_for_others_stop(&self, lock: &LockPayload) -> StopLadderResult {
        let pid = lock.pid;
        let token = lock.token.as_str();
        let lock_file = &self.lock_file;
        lifecycle::run_stop_ladder(
            StopRequestKind::None,
            || lifecycle::is_pid_alive(pid),
            || lifecycle::lock_instance_state(lock_file, pid, Some(token)) == LockInstanceState::Released,
            || async { false },
            |_| Ok(()),
            EXTERNAL_ESCALATION_MS,
        )
        .await
    }

    async fn observe(&self, lock: &LockPayload) -> lifecycle::InstanceObservation {
        lifecycle::observe_instance(&self.lock_file, lock, true, INTERACTIVE_PROBE_TIMEOUT_MS).await
    }

    fn read_lock(&self) -> LockRead {
        self.to_lock_read(lifecycle::observe_lock_file(&self.lock_file))
    }

    async fn read_lock_settled(&self) -> LockRead {
        self.to_lock_read(lifecycle::observe_lock_file_within(&self.lock_file).await)
    }

    fn to_lock_read(&self, observed: LockFileObservation) -> LockRead {
        match observed {
            LockFileObservation::Absent => LockRead::Absent,
            LockFileObservation::Refused { reason } => LockRead::Blocked {
                code: "console_lock_refused",
                detail: lifecycle::describe_refused_console_lock(&self.lock_file, &reason),
            },
            LockFileObservation::Unknown { reason } => LockRead::Blocked {
                code: "console_lock_ownerless",
                detail: lifecycle::describe_ownerless_console_lock(&self.lock_file, &reason),
            },
            LockFileObservation::Owner {
                instance,
                alive,
                previous_boot,
                untrusted,
            } => {
                let alive = alive && !previous_boot;
                let issue = untrusted.or_else(|| adoption_policy_issue(&instance.payload));
                if let Some(issue) = issue {
                    return LockRead::Untrusted {
                        bytes: instance.bytes,
                        pid: instance.pid,
                        alive,
                        issue,
                    };
                }
                LockRead::Trusted {
                    bytes: instance.bytes,
                    lock: instance.payload,
                    alive,
                }
            }
        }
    }

    fn remove_legacy_stale_lock(&self, bytes: &[u8]) -> Result<(), SidecarError> {
        let current = lifecycle::observe_lock_file(&self.lock_file);
        match current {
            LockFileObservation::Absent => Ok(()),
            LockFileObservation::Owner { instance, .. } if instance.bytes == bytes => {
                match fs::remove_file(&self.lock_file) {
                    Ok(()) => Ok(()),
                    Err(err) if err.kind() == ErrorKind::NotFound => Ok(()),
                    Err(err) => Err(SidecarError::Other(format!("console_lock_cleanup_failed: {err}"))),
                }
            }
            _ => Err(SidecarError::Other("console_lock_changed_before_cleanup".into())),
        }
    }

    fn is_owned(&self, lock: &LockPayload) -> bool {
        let expected_version = self.service_version.lock().clone();
        lifecycle::is_compatible_desktop_owner(
            lock.owner.as_ref(),
            &lock.version,
            &self.owner_id,
            &expected_version,
        )
    }

    fn is_own_live_child(&self, pid: u32) -> bool {
        let mut slot = self.own_child.lock();
        let Some(ref mut own) = *slot else { return false };
        if own.pid != pid {
            return false;
        }
        matches!(own.child.try_wait(), Ok(None))
    }

    fn is_own_stopping_child(&self, pid: u32) -> bool {
        let mut slot = self.own_child.lock();
        let Some(ref mut own) = *slot else { return false };
        own.pid == pid && own.stopping && matches!(own.child.try_wait(), Ok(None))
    }

    fn mark_own_child_stopping(&self, pid: u32, stopping: bool) {
        if let Some(ref mut own) = *self.own_child.lock() {
            if own.pid == pid {
                own.stopping = stopping;
            }
        }
    }

    fn own_child_lock(&self, pid: u32) -> Option<LockPayload> {
        self.own_child
            .lock()
            .as_ref()
            .filter(|c| c.pid == pid)
            .and_then(|c| c.lock.clone())
    }

    fn own_child_wire(&self, pid: u32) -> Option<u64> {
        self.own_child
            .lock()
            .as_ref()
            .filter(|c| c.pid == pid)
            .and_then(|c| c.lifecycle_wire)
    }

    fn own_child_stop_request(&self, pid: u32) -> Option<Value> {
        self.own_child
            .lock()
            .as_ref()
            .filter(|c| c.pid == pid)
            .and_then(|c| c.stop_request.clone())
    }

    /// Signals `pid`, holding `own_child` mutex when it is our own child so reaping cannot race with `kill`.
    fn signal_checked(&self, pid: u32, sig: ProcessSignal) -> std::io::Result<()> {
        let mut slot = self.own_child.lock();
        if let Some(ref mut own) = *slot {
            if own.pid == pid {
                if !matches!(own.child.try_wait(), Ok(None)) {
                    return Ok(());
                }
                return lifecycle::signal_pid(pid, sig);
            }
        }
        drop(slot);
        lifecycle::signal_pid(pid, sig)
    }

    async fn resolve_runtime(&self) -> Result<SidecarRuntime, SidecarError> {
        let resolver = self.resolver.lock().clone();
        let rt = if let Some(resolver) = resolver {
            resolver().await?
        } else if let Some(fixed) = self.fixed_runtime.lock().clone() {
            fixed
        } else {
            return Err(SidecarError::Other("sidecar_runtime_resolver_missing".into()));
        };
        *self.service_version.lock() = rt.service_version.clone();
        Ok(rt)
    }

    async fn wait_until<F: Fn() -> bool>(&self, done: F, budget_ms: u64) -> bool {
        let deadline = Instant::now() + Duration::from_millis(budget_ms);
        loop {
            if done() {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            tokio::time::sleep(Duration::from_millis(STOP_POLL_MS)).await;
        }
    }

    fn conflict(&self, code: &str, pid: u32, observed: &str, reason: &str) -> SidecarError {
        self.log.error(format!(
            "{code}: pid {pid} holds {} ({observed}): {reason}",
            self.lock_file.display()
        ));
        SidecarError::Conflict {
            code: code.into(),
            diagnostic: SidecarLockDiagnostic {
                pid,
                lock_file: self.lock_file.clone(),
                observed: observed.into(),
                reason: reason.into(),
            },
        }
    }
}

fn answers_for(probe: Option<&ProbeResult>, pid: u32) -> bool {
    probe.is_some_and(|p| p.healthy && p.health.as_ref().and_then(|h| h.pid) == Some(pid))
}

fn console_url(lock: &LockPayload) -> String {
    format!("{}console/", lock.endpoint)
}

pub fn origin_from_endpoint(endpoint: &str) -> Option<String> {
    let parsed = url::Url::parse(endpoint).ok()?;
    let origin = parsed.origin().ascii_serialization();
    if origin.is_empty() || origin == "null" {
        None
    } else {
        Some(origin)
    }
}

fn adoption_policy_issue(payload: &LockPayload) -> Option<String> {
    if payload.version.is_empty() {
        return Some("it has no version".into());
    }
    if payload.owner_raw.is_some() && payload.owner.is_none() {
        return Some("invalid owner".into());
    }
    None
}

async fn pipe_stream<R: AsyncRead + Unpin>(
    mut stream: R,
    log: Logger,
    stderr_monitor: Option<Arc<StartupMonitor>>,
) {
    let mut buf = [0u8; 4096];
    let mut decoder = crate::core::utf8::Utf8Stream::default();
    while let Ok(n) = stream.read(&mut buf).await {
        if n == 0 {
            break;
        }
        let text = decoder.push(&buf[..n]);
        let trimmed = text.trim_end_matches('\n');
        if let Some(ref mon) = stderr_monitor {
            let mut tail = mon.stderr_tail.lock();
            tail.push_str(&text);
            if tail.chars().count() > STDERR_TAIL_CHARS {
                let keep_from = tail
                    .char_indices()
                    .rev()
                    .nth(STDERR_TAIL_CHARS - 1)
                    .map(|(idx, _)| idx)
                    .unwrap_or(0);
                tail.drain(..keep_from);
            }
            if !trimmed.is_empty() {
                log.error(trimmed);
            }
        } else if !trimmed.is_empty() {
            log.info(trimmed);
        }
    }
}
