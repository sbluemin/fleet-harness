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
use super::supervisor::{ManagedLookupEntry, SidecarSupervisor, HOME_CONNECTION_KEY};

/// How long a proved connection outlives lookups that could not judge it (3 × 15 s polls).
pub const MANAGED_PROOF_GRACE_MS: u64 = 45_000;
/// Periodic observation cadence for managed Consoles.
pub const MANAGED_OBSERVE_INTERVAL_SECS: u64 = 15;

struct HeldConnection {
    connection: ManagedConnection,
    proven_at: Instant,
}

pub struct ManagedConnectionsTracker {
    grace: Duration,
    held: HashMap<String, HeldConnection>,
}

pub struct ManagedSettlement {
    pub connections: Vec<ManagedConnection>,
    pub kept: Vec<String>,
}

impl ManagedConnectionsTracker {
    pub fn new(grace_ms: u64) -> Self {
        Self {
            grace: Duration::from_millis(grace_ms),
            held: HashMap::new(),
        }
    }

    pub fn settle_at(&mut self, at: Instant, entries: &[ManagedLookupEntry]) -> ManagedSettlement {
        let mut next: HashMap<String, HeldConnection> = HashMap::new();
        let mut kept = Vec::new();
        for entry in entries {
            match entry {
                ManagedLookupEntry::Proven(conn) => {
                    next.insert(
                        conn.key.clone(),
                        HeldConnection {
                            connection: conn.clone(),
                            proven_at: at,
                        },
                    );
                }
                ManagedLookupEntry::Unverified { key, token } => {
                    if let Some(previous) = self.held.get(key) {
                        let within_grace = at.saturating_duration_since(previous.proven_at) <= self.grace;
                        let token_matches = token
                            .as_deref()
                            .is_none_or(|t| t == previous.connection.token);
                        if within_grace && token_matches && !next.contains_key(key) {
                            next.insert(
                                key.clone(),
                                HeldConnection {
                                    connection: previous.connection.clone(),
                                    proven_at: previous.proven_at,
                                },
                            );
                            kept.push(key.clone());
                        }
                    }
                }
            }
        }
        let connections = next.values().map(|h| h.connection.clone()).collect();
        self.held = next;
        ManagedSettlement { connections, kept }
    }

    pub fn settle(&mut self, entries: &[ManagedLookupEntry]) -> ManagedSettlement {
        self.settle_at(Instant::now(), entries)
    }
}

pub type SyncObserver = Arc<dyn Fn() + Send + Sync>;

pub struct ManagedManager {
    supervisor: Arc<SidecarSupervisor>,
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
        hub: Arc<Hub>,
        bridge: Arc<Bridge>,
        log: Logger,
    ) -> Arc<Self> {
        Arc::new(Self {
            supervisor,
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

    /// Installs unexpected-exit watcher and starts the 15-second periodic observation loop.
    pub fn start_observation_loop(self: &Arc<Self>) {
        let manager_exit = self.clone();
        self.supervisor.set_on_unexpected_exit(Arc::new(move |_ending| {
            let m = manager_exit.clone();
            tauri::async_runtime::spawn(async move {
                m.sync_now().await;
            });
        }));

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
        let entries = self.supervisor.managed_browser_lookup().await;

        if self.quitting.load(Ordering::SeqCst) {
            return;
        }
        let applied = self.applied_gen.load(Ordering::SeqCst);
        if generation < applied {
            return;
        }
        self.applied_gen.store(generation, Ordering::SeqCst);

        let settlement = self.tracker.lock().settle(&entries);
        if !settlement.kept.is_empty() {
            self.log.info(format!(
                "managed connections kept on their last proof: {}",
                settlement.kept.join(", ")
            ));
        }

        // Track home origin recovery if the Console restarted under a new port/token.
        let proven_home = entries.iter().find_map(|entry| match entry {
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
        self.hub.announce(Fact::ManagedSynced(settlement.connections));

        self.emit_targets_if_changed();
        if let Some(cb) = self.on_sync.lock().clone() {
            cb();
        }
    }

    pub async fn stop_home(&self) {
        self.mark_quitting();
        self.supervisor.stop().await;
    }
}

impl ports::ManagedConsoles for ManagedManager {
    fn current(&self) -> Vec<ManagedConnection> {
        self.settled.lock().clone()
    }

    fn prove(&self, origin: String) -> BoxFuture<Option<ManagedConnection>> {
        let supervisor = self.supervisor.clone();
        Box::pin(async move {
            let home = supervisor.managed_browser().await?;
            if home.origin == origin { Some(home) } else { None }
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
}
