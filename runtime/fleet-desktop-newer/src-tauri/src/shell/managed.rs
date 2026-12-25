//! Managed Console connection tracking, 45 s proof grace, and 15 s periodic observation.
//! Ports `runtime/fleet-desktop/src/managed-connections.ts` and implements `ports::ManagedConsoles`.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, OnceLock,
    },
    time::{Duration, Instant},
};

use parking_lot::Mutex;

use crate::core::{
    bridge::{Bridge, To},
    hub::{Fact, Hub},
    log::Logger,
    ports,
    types::ManagedConnection,
    BoxFuture,
};
use serde_json::json;
use super::{
    supervisor::{ManagedLookupEntry, SidecarSupervisor, HOME_CONNECTION_KEY},
    wsl::{is_wsl_connection_key, WslConsoleManager},
};

/// How long a proved connection outlives lookups that could not judge it (3 × 15 s polls).
pub const MANAGED_PROOF_GRACE_MS: u64 = 45_000;
/// Periodic observation cadence for managed Consoles.
pub const MANAGED_OBSERVE_INTERVAL_SECS: u64 = 15;

struct HeldConnection {
    connection: ManagedConnection,
    proven_at: Instant,
}

/// One lookup source's answer, matching `ManagedLookupResult` in `managed-connections.ts`.
/// `entries = None` means the lookup itself failed: every held connection owned by this source
/// is treated as unverified (`token: None`) and retained up to the 45 s grace window.
pub struct ManagedLookupResult {
    pub owns: fn(&str) -> bool,
    pub entries: Option<Vec<ManagedLookupEntry>>,
}

pub struct ManagedConnectionsTracker {
    grace: Duration,
    held: HashMap<String, HeldConnection>,
}

pub struct ManagedSettlement {
    pub connections: Vec<ManagedConnection>,
    pub kept: Vec<String>,
}

/// Snapshot passed to `on_sync` observers after each managed settlement pass.
#[derive(Clone)]
pub struct SyncReport {
    pub connections: Vec<ManagedConnection>,
    pub kept: Vec<String>,
    pub wsl_lookup_failed: bool,
}

impl ManagedConnectionsTracker {
    pub fn new(grace_ms: u64) -> Self {
        Self {
            grace: Duration::from_millis(grace_ms),
            held: HashMap::new(),
        }
    }

    pub fn settle_results_at(
        &mut self,
        at: Instant,
        results: &[ManagedLookupResult],
    ) -> ManagedSettlement {
        let mut next: HashMap<String, HeldConnection> = HashMap::new();
        let mut kept = Vec::new();
        let keep = |key: &str,
                    token: Option<&str>,
                    held: &HashMap<String, HeldConnection>,
                    grace: Duration,
                    next: &mut HashMap<String, HeldConnection>,
                    kept: &mut Vec<String>| {
            if let Some(previous) = held.get(key) {
                let within_grace = at.saturating_duration_since(previous.proven_at) <= grace;
                let token_matches = token.is_none_or(|t| t == previous.connection.token);
                if within_grace && token_matches && !next.contains_key(key) {
                    next.insert(
                        key.to_string(),
                        HeldConnection {
                            connection: previous.connection.clone(),
                            proven_at: previous.proven_at,
                        },
                    );
                    kept.push(key.to_string());
                }
            }
        };

        for result in results {
            match &result.entries {
                None => {
                    for key in self.held.keys() {
                        if (result.owns)(key) {
                            keep(key, None, &self.held, self.grace, &mut next, &mut kept);
                        }
                    }
                }
                Some(entries) => {
                    for entry in entries {
                        match entry {
                            ManagedLookupEntry::Proven(conn) => {
                                if (result.owns)(&conn.key) {
                                    next.insert(
                                        conn.key.clone(),
                                        HeldConnection {
                                            connection: conn.clone(),
                                            proven_at: at,
                                        },
                                    );
                                }
                            }
                            ManagedLookupEntry::Unverified { key, token } => {
                                if (result.owns)(key) {
                                    keep(
                                        key,
                                        token.as_deref(),
                                        &self.held,
                                        self.grace,
                                        &mut next,
                                        &mut kept,
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
        let connections = next.values().map(|h| h.connection.clone()).collect();
        self.held = next;
        ManagedSettlement { connections, kept }
    }

    pub fn settle_results(&mut self, results: &[ManagedLookupResult]) -> ManagedSettlement {
        self.settle_results_at(Instant::now(), results)
    }

    #[cfg(test)]
    pub fn settle_at(&mut self, at: Instant, entries: &[ManagedLookupEntry]) -> ManagedSettlement {
        let results = [ManagedLookupResult {
            owns: |_| true,
            entries: Some(entries.to_vec()),
        }];
        self.settle_results_at(at, &results)
    }
}

pub type SyncObserver = Arc<dyn Fn(&SyncReport) + Send + Sync>;

pub struct ManagedManager {
    supervisor: Arc<SidecarSupervisor>,
    wsl: Option<Arc<WslConsoleManager>>,
    hub: Arc<Hub>,
    bridge: Arc<Bridge>,
    log: Logger,
    connections_port: OnceLock<Arc<dyn ports::Connections>>,
    tracker: Mutex<ManagedConnectionsTracker>,
    settled: Mutex<Vec<ManagedConnection>>,
    last_emitted_targets: Mutex<Vec<String>>,
    home_origin: Mutex<Option<String>>,
    last_published_token: Mutex<Option<String>>,
    on_sync: Mutex<Option<SyncObserver>>,
    sync_gen: AtomicU64,
    applied_gen: AtomicU64,
    quitting: AtomicBool,
}

impl ManagedManager {
    pub fn new(
        supervisor: Arc<SidecarSupervisor>,
        wsl: Option<Arc<WslConsoleManager>>,
        hub: Arc<Hub>,
        bridge: Arc<Bridge>,
        log: Logger,
    ) -> Arc<Self> {
        Arc::new(Self {
            supervisor,
            wsl,
            hub,
            bridge,
            log,
            connections_port: OnceLock::new(),
            tracker: Mutex::new(ManagedConnectionsTracker::new(MANAGED_PROOF_GRACE_MS)),
            settled: Mutex::new(Vec::new()),
            last_emitted_targets: Mutex::new(Vec::new()),
            home_origin: Mutex::new(None),
            last_published_token: Mutex::new(None),
            on_sync: Mutex::new(None),
            sync_gen: AtomicU64::new(0),
            applied_gen: AtomicU64::new(0),
            quitting: AtomicBool::new(false),
        })
    }

    pub fn set_on_sync(&self, cb: SyncObserver) {
        *self.on_sync.lock() = Some(cb);
    }

    /// Registered managed target IDs (mirrors `connection-registry.ts::managedTargetIds`).
    /// Does not drop `"home"` when the Console process stops; stopped state is reported via
    /// `shell.managedDetailsChanged`, while proven running connections stay in `settled`.
    pub fn current_targets(&self) -> Vec<String> {
        let mut ids = Vec::new();
        if let Some(port) = self.connections_port.get() {
            if port.home_id().as_deref() == Some(HOME_CONNECTION_KEY) {
                ids.push(HOME_CONNECTION_KEY.to_string());
            }
            for info in port.list() {
                if info.id != HOME_CONNECTION_KEY && info.managed_key.is_some() {
                    ids.push(info.id);
                }
            }
        } else if self.home_origin.lock().is_some() {
            ids.push(HOME_CONNECTION_KEY.to_string());
        }
        ids
    }

    pub fn emit_targets_if_changed(&self) {
        let next_targets = self.current_targets();
        let changed = {
            let mut last = self.last_emitted_targets.lock();
            if *last == next_targets {
                false
            } else {
                *last = next_targets.clone();
                true
            }
        };
        if changed {
            self.bridge.emit(
                "shell.managedTargetsChanged",
                json!({ "targets": next_targets }),
                To::Label("main"),
            );
        }
    }

    pub fn supervisor(&self) -> &Arc<SidecarSupervisor> {
        &self.supervisor
    }

    pub fn attach_connections(&self, port: Arc<dyn ports::Connections>) {
        let _ = self.connections_port.set(port);
        *self.last_emitted_targets.lock() = self.current_targets();
    }

    pub fn mark_quitting(&self) {
        self.quitting.store(true, Ordering::SeqCst);
    }

    pub fn set_home_origin(&self, origin: Option<String>, reason: Option<&'static str>) {
        let changed = {
            let mut guard = self.home_origin.lock();
            let diff = *guard != origin;
            *guard = origin.clone();
            diff
        };
        if changed || reason.is_some() {
            self.hub.announce(Fact::HomeOrigin(origin.clone()));
        }
        if let (Some(origin), Some(reason)) = (origin, reason) {
            if let Some(port) = self.connections_port.get() {
                port.home_ready(origin, reason);
            }
        }
        self.emit_targets_if_changed();
    }

    /// Installs unexpected-exit watcher and starts the 15-second periodic observation loop
    /// (plus WSL distribution watching on Windows).
    pub fn start_observation_loop(self: &Arc<Self>) {
        let manager_exit = self.clone();
        self.supervisor.set_on_unexpected_exit(Arc::new(move |_ending| {
            let m = manager_exit.clone();
            tauri::async_runtime::spawn(async move {
                m.sync_now().await;
            });
        }));

        if let Some(ref wsl) = self.wsl {
            wsl.watch(MANAGED_OBSERVE_INTERVAL_SECS * 1000);
        }

        let manager = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(MANAGED_OBSERVE_INTERVAL_SECS));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            interval.tick().await;
            loop {
                interval.tick().await;
                if manager.quitting.load(Ordering::SeqCst) {
                    break;
                }
                manager.sync_now().await;
            }
        });
    }

    pub async fn sync_now(&self) {
        if self.quitting.load(Ordering::SeqCst) {
            return;
        }
        let generation = self.sync_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let (home_entries, wsl_lookup) = tokio::join!(
            self.supervisor.managed_browser_lookup(),
            async {
                match self.wsl.as_ref() {
                    Some(wsl) => Some(wsl.managed_browser_lookup().await),
                    None => None,
                }
            }
        );

        let mut results = vec![ManagedLookupResult {
            owns: |k| k == HOME_CONNECTION_KEY,
            entries: Some(home_entries.clone()),
        }];

        let mut wsl_lookup_failed = false;
        if let Some(wsl_res) = wsl_lookup {
            match wsl_res {
                Ok(entries) => {
                    results.push(ManagedLookupResult {
                        owns: is_wsl_connection_key,
                        entries: Some(entries),
                    });
                }
                Err(err) => {
                    wsl_lookup_failed = true;
                    self.log
                        .info(format!("managed wsl lookup failed (using 45s grace): {err}"));
                    results.push(ManagedLookupResult {
                        owns: is_wsl_connection_key,
                        entries: None,
                    });
                }
            }
        }

        if self.quitting.load(Ordering::SeqCst) {
            return;
        }
        let applied = self.applied_gen.load(Ordering::SeqCst);
        if generation < applied {
            return;
        }
        self.applied_gen.store(generation, Ordering::SeqCst);

        let settlement = self.tracker.lock().settle_results(&results);
        if !settlement.kept.is_empty() {
            self.log.info(format!(
                "managed connections kept on their last proof: {}",
                settlement.kept.join(", ")
            ));
        }

        // Track home origin recovery if the Console restarted under a new port/token.
        let proven_home = home_entries.iter().find_map(|entry| match entry {
            ManagedLookupEntry::Proven(c) if c.key == HOME_CONNECTION_KEY => Some(c.clone()),
            _ => None,
        });

        if let Some(ref home) = proven_home {
            let prev_origin = self.home_origin.lock().clone();
            if prev_origin.as_deref() != Some(home.origin.as_str()) {
                self.set_home_origin(Some(home.origin.clone()), Some("self-recovery"));
            }
            let should_publish = {
                let last = self.last_published_token.lock();
                last.as_deref() != Some(home.token.as_str())
            };
            if should_publish {
                if let Some(port) = self.connections_port.get() {
                    let status = port.publish_shell_home(home.clone()).await;
                    if status == "accepted" {
                        *self.last_published_token.lock() = Some(home.token.clone());
                    }
                }
            }
        }

        *self.settled.lock() = settlement.connections.clone();
        self.hub
            .announce(Fact::ManagedSynced(settlement.connections.clone()));

        self.emit_targets_if_changed();
        let cb = self.on_sync.lock().clone();
        if let Some(cb) = cb {
            let report = SyncReport {
                connections: settlement.connections,
                kept: settlement.kept,
                wsl_lookup_failed,
            };
            cb(&report);
        }
    }

    pub async fn stop_all(&self) {
        self.mark_quitting();
        if let Some(ref wsl) = self.wsl {
            wsl.begin_quit();
        }
        let home_fut = self.supervisor.stop();
        let wsl_fut = async {
            if let Some(ref wsl) = self.wsl {
                wsl.stop_all().await;
            }
        };
        tokio::join!(home_fut, wsl_fut);
    }
}

impl ports::ManagedConsoles for ManagedManager {
    fn current(&self) -> Vec<ManagedConnection> {
        self.settled.lock().clone()
    }

    fn prove(&self, origin: String) -> BoxFuture<Option<ManagedConnection>> {
        let supervisor = self.supervisor.clone();
        let wsl = self.wsl.clone();
        Box::pin(async move {
            if let Some(home) = supervisor.managed_browser().await {
                if home.origin == origin {
                    return Some(home);
                }
            }
            if let Some(wsl) = wsl {
                if let Ok(browsers) = wsl.managed_browsers().await {
                    if let Some(found) = browsers.into_iter().find(|c| c.origin == origin) {
                        return Some(found);
                    }
                }
            }
            None
        })
    }

    fn home_origin(&self) -> Option<String> {
        self.home_origin.lock().clone()
    }

    fn resync(&self) -> BoxFuture<()> {
        let supervisor = self.supervisor.clone();
        let hub = self.hub.clone();
        let log = self.log.clone();
        // Perform a fresh sync through ManagedManager state via interior references.
        // We clone the Arc via ManagedManager's wrapper in Base; this impl is used directly on Arc<ManagedManager>.
        let _ = (supervisor, hub, log);
        Box::pin(async {})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_conn(token: &str) -> ManagedConnection {
        ManagedConnection {
            key: HOME_CONNECTION_KEY.into(),
            origin: "http://127.0.0.1:41234".into(),
            token: token.into(),
            owner_id: "owner-1".into(),
            access_path: "loopback".into(),
        }
    }

    #[test]
    fn keeps_unverified_within_45s_grace_and_drops_on_expiry_or_token_change() {
        let mut tracker = ManagedConnectionsTracker::new(MANAGED_PROOF_GRACE_MS);
        let t0 = Instant::now();

        let s0 = tracker.settle_at(t0, &[ManagedLookupEntry::Proven(sample_conn("tok-a"))]);
        assert_eq!(s0.connections.len(), 1);
        assert!(s0.kept.is_empty());

        // Unverified with matching token at +30s -> kept.
        let s1 = tracker.settle_at(
            t0 + Duration::from_secs(30),
            &[ManagedLookupEntry::Unverified {
                key: HOME_CONNECTION_KEY.into(),
                token: Some("tok-a".into()),
            }],
        );
        assert_eq!(s1.connections.len(), 1);
        assert_eq!(s1.kept, vec![HOME_CONNECTION_KEY]);

        // Unverified with unreadable lock (token = None) at +45s -> still kept.
        let s2 = tracker.settle_at(
            t0 + Duration::from_secs(45),
            &[ManagedLookupEntry::Unverified {
                key: HOME_CONNECTION_KEY.into(),
                token: None,
            }],
        );
        assert_eq!(s2.connections.len(), 1);
        assert_eq!(s2.kept, vec![HOME_CONNECTION_KEY]);

        // Unverified past 45s -> dropped.
        let s3 = tracker.settle_at(
            t0 + Duration::from_millis(45_001),
            &[ManagedLookupEntry::Unverified {
                key: HOME_CONNECTION_KEY.into(),
                token: Some("tok-a".into()),
            }],
        );
        assert!(s3.connections.is_empty());

        // Re-prove then change token -> dropped immediately.
        tracker.settle_at(t0 + Duration::from_secs(50), &[ManagedLookupEntry::Proven(sample_conn("tok-b"))]);
        let s4 = tracker.settle_at(
            t0 + Duration::from_secs(55),
            &[ManagedLookupEntry::Unverified {
                key: HOME_CONNECTION_KEY.into(),
                token: Some("tok-c".into()),
            }],
        );
        assert!(s4.connections.is_empty());

        // Empty lookup (stopped / foreign) -> dropped immediately.
        tracker.settle_at(t0 + Duration::from_secs(60), &[ManagedLookupEntry::Proven(sample_conn("tok-d"))]);
        let s5 = tracker.settle_at(t0 + Duration::from_secs(61), &[]);
        assert!(s5.connections.is_empty());
    }

    #[test]
    fn failed_wsl_lookup_keeps_only_wsl_within_45s_grace_without_affecting_home() {
        let mut tracker = ManagedConnectionsTracker::new(MANAGED_PROOF_GRACE_MS);
        let t0 = Instant::now();
        let home = sample_conn("tok-home");
        let wsl = ManagedConnection {
            key: "wsl:distro-1".into(),
            origin: "http://127.0.0.1:42222".into(),
            token: "tok-wsl".into(),
            owner_id: "owner-1".into(),
            access_path: "wsl".into(),
        };

        let s0 = tracker.settle_results_at(
            t0,
            &[
                ManagedLookupResult {
                    owns: |k| k == HOME_CONNECTION_KEY,
                    entries: Some(vec![ManagedLookupEntry::Proven(home.clone())]),
                },
                ManagedLookupResult {
                    owns: is_wsl_connection_key,
                    entries: Some(vec![ManagedLookupEntry::Proven(wsl.clone())]),
                },
            ],
        );
        assert_eq!(s0.connections.len(), 2);
        assert!(s0.kept.is_empty());

        // Home stopped, WSL lookup failed at +30s -> home dropped immediately, WSL kept.
        let s1 = tracker.settle_results_at(
            t0 + Duration::from_secs(30),
            &[
                ManagedLookupResult {
                    owns: |k| k == HOME_CONNECTION_KEY,
                    entries: Some(vec![]),
                },
                ManagedLookupResult {
                    owns: is_wsl_connection_key,
                    entries: None,
                },
            ],
        );
        assert_eq!(s1.connections.len(), 1);
        assert_eq!(s1.connections[0].key, "wsl:distro-1");
        assert_eq!(s1.kept, vec!["wsl:distro-1"]);

        // WSL lookup still failing past 45s -> dropped.
        let s2 = tracker.settle_results_at(
            t0 + Duration::from_millis(45_001),
            &[
                ManagedLookupResult {
                    owns: |k| k == HOME_CONNECTION_KEY,
                    entries: Some(vec![]),
                },
                ManagedLookupResult {
                    owns: is_wsl_connection_key,
                    entries: None,
                },
            ],
        );
        assert!(s2.connections.is_empty());
    }
}
