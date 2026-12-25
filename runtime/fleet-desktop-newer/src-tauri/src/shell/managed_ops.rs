//! `shell.managed*` bridge operations, macOS TCC permission reads/requests, and wake notifications.
//! Ports `runtime/fleet-desktop/src/managed-lifecycle-bridge.ts` and `computer-capture.ts` permission helpers.

use std::{
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, OnceLock,
    },
    time::{Duration, Instant},
};

use parking_lot::Mutex;
use serde_json::{json, Value};
use tokio::sync::oneshot;

use crate::core::{
    bridge::{BridgeError, To},
    ctx::Ctx,
    hub::Fact,
    ports,
    types::{ConnectionInfo, ManagedTarget},
    BoxFuture,
};
use super::{
    environment::read_installed_version,
    lifecycle::{
        self, console_lifecycle_actions, now_epoch_ms, ConsoleManagedLifecycle,
        ConsoleManagementRelation,
    },
    managed::ManagedManager,
    supervisor::{origin_from_endpoint, HOME_CONNECTION_KEY},
    wsl::{
        build_wsl_console_details, is_wsl_removable, is_wsl_unusable_error, MaintenanceKind,
        ManagedWslPort,
    },
};

const SCREEN_RECORDING_SETTINGS_URL: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";
const PERMISSION_COOLDOWN_SECS: u64 = 5;

#[derive(Default)]
struct WslSyncQueue {
    running: bool,
    queued_force: HashSet<String>,
    queued_waiters: Vec<oneshot::Sender<()>>,
}

pub struct ManagedOps {
    ctx: Ctx,
    managed: Arc<ManagedManager>,
    wsl: Option<ManagedWslPort>,
    connections_port: OnceLock<Arc<dyn ports::Connections>>,
    in_flight: Mutex<HashSet<String>>,
    restarting_since: Mutex<Option<i64>>,
    updating: AtomicBool,
    update_failed: AtomicBool,
    revisions: Mutex<HashMap<String, u64>>,
    last_details_key: Mutex<HashMap<String, String>>,
    cached_details: Mutex<HashMap<String, Value>>,
    last_wsl_running_origin: Mutex<HashMap<String, Option<String>>>,
    wsl_sync: Mutex<WslSyncQueue>,
    last_screen_settings: Mutex<Option<Instant>>,
    last_accessibility_req: Mutex<Option<Instant>>,
}

impl ManagedOps {
    pub fn new(
        ctx: Ctx,
        managed: Arc<ManagedManager>,
        wsl: Option<ManagedWslPort>,
    ) -> Arc<Self> {
        Arc::new(Self {
            ctx,
            managed,
            wsl,
            connections_port: OnceLock::new(),
            in_flight: Mutex::new(HashSet::new()),
            restarting_since: Mutex::new(None),
            updating: AtomicBool::new(false),
            update_failed: AtomicBool::new(false),
            revisions: Mutex::new(HashMap::new()),
            last_details_key: Mutex::new(HashMap::new()),
            cached_details: Mutex::new(HashMap::new()),
            last_wsl_running_origin: Mutex::new(HashMap::new()),
            wsl_sync: Mutex::new(WslSyncQueue::default()),
            last_screen_settings: Mutex::new(None),
            last_accessibility_req: Mutex::new(None),
        })
    }

    pub fn attach_connections(&self, port: Arc<dyn ports::Connections>) {
        let _ = self.connections_port.set(port);
    }

    fn next_revision(&self, target_id: &str) -> u64 {
        let mut guard = self.revisions.lock();
        let rev = guard.entry(target_id.to_string()).or_insert(0);
        *rev += 1;
        *rev
    }

    fn current_revision(&self, target_id: &str) -> u64 {
        self.revisions.lock().get(target_id).copied().unwrap_or(0)
    }

    fn details_payload_key(details: &Value) -> String {
        let mut copy = details.clone();
        if let Some(obj) = copy.as_object_mut() {
            obj.insert("revision".into(), json!(0));
        }
        copy.to_string()
    }

    fn summary_from_details(details: &Value) -> Option<Value> {
        let obj = details.as_object()?;
        Some(json!({
            "target": obj.get("target").cloned().unwrap_or(json!(HOME_CONNECTION_KEY)),
            "lifecycle": obj.get("lifecycle").cloned().unwrap_or(Value::Null),
            "phase": obj.get("phase").cloned().unwrap_or(Value::Null),
            "actions": obj.get("actions").cloned().unwrap_or(json!([])),
            "management": obj.get("management").cloned().unwrap_or(json!("unknown")),
            "version": obj.get("version").cloned().unwrap_or(Value::Null),
            "unverified": obj.get("unverified").cloned().unwrap_or(json!(false)),
            "failure": obj.get("failure").cloned().unwrap_or(Value::Null),
        }))
    }

    pub fn bootstrap_states(&self) -> Vec<Value> {
        let cache = self.cached_details.lock();
        let mut out = Vec::with_capacity(cache.len());
        if let Some(home) = cache.get(HOME_CONNECTION_KEY) {
            if let Some(summary) = Self::summary_from_details(home) {
                out.push(summary);
            }
        }
        let mut wsl_ids: Vec<&String> = cache
            .keys()
            .filter(|k| k.as_str() != HOME_CONNECTION_KEY)
            .collect();
        wsl_ids.sort();
        for id in wsl_ids {
            if let Some(details) = cache.get(id) {
                if let Some(summary) = Self::summary_from_details(details) {
                    out.push(summary);
                }
            }
        }
        out
    }

    pub fn set_update_status(&self, updating: bool, failed: bool) {
        self.updating.store(updating, Ordering::SeqCst);
        self.update_failed.store(failed, Ordering::SeqCst);
    }

    fn find_connection_by_id(&self, id: &str) -> Option<ConnectionInfo> {
        self.connections_port
            .get()?
            .list()
            .into_iter()
            .find(|c| c.id == id)
    }

    fn find_connection_by_managed_key(&self, key: &str) -> Option<ConnectionInfo> {
        let norm = key.strip_prefix("wsl:").unwrap_or(key);
        self.connections_port
            .get()?
            .list()
            .into_iter()
            .find(|c| c.managed_key.as_deref() == Some(norm))
    }

    fn resolve_managed_wsl_connection(&self, target: &str) -> Option<(ConnectionInfo, String)> {
        let conn = self.find_connection_by_id(target)?;
        if conn.requires_join {
            return None;
        }
        let key = conn.managed_key.clone()?;
        if key == HOME_CONNECTION_KEY {
            return None;
        }
        Some((conn, key))
    }

    fn emit_wake_online(&self, target_id: &str) {
        self.ctx.hub.announce(Fact::WakeConnection {
            reason: "online",
            id: target_id.to_string(),
        });
        self.ctx.bridge.emit(
            "connections.wake",
            json!({ "reason": "online", "id": target_id }),
            To::Label("main"),
        );
    }

    fn emit_details_removed(&self, target_id: &str) {
        self.last_details_key.lock().remove(target_id);
        let existed = self.cached_details.lock().remove(target_id).is_some();
        if existed {
            self.ctx.bridge.emit(
                "shell.managedDetailsChanged",
                json!({ "target": target_id, "details": Value::Null }),
                To::Label("main"),
            );
        }
    }

    pub async fn build_home_details(&self) -> Value {
        let state = self.managed.supervisor().managed_state().await;
        let restarting_at = *self.restarting_since.lock();
        let restarting = restarting_at.is_some();
        let updating = self.updating.load(Ordering::SeqCst);
        let failed = self.update_failed.load(Ordering::SeqCst);

        let lifecycle_str: Option<&str> = if restarting {
            Some("starting")
        } else {
            state.lifecycle.map(|l| l.as_str())
        };
        let phase: Option<&str> = if restarting {
            Some("restarting")
        } else if updating {
            Some("updating")
        } else {
            None
        };
        let actions: &[&str] = if restarting || updating {
            &[]
        } else {
            console_lifecycle_actions(state.management, state.lifecycle, state.identity_proven, true)
        };
        let version = self.installed_console_version();
        let rev = self.current_revision(HOME_CONNECTION_KEY);

        let mut details = json!({
            "target": HOME_CONNECTION_KEY,
            "label": "Home",
            "home": true,
            "version": version,
            "management": state.management.as_str(),
            "path": "loopback",
            "lifecycle": lifecycle_str,
            "phase": phase,
            "phaseStartedAt": restarting_at,
            "revision": rev,
            "missingTools": null,
            "unmanage": null,
            "actions": actions,
            "installing": false,
            "updating": updating,
            "takeover": false,
            "removable": false,
            "failure": if failed { json!("install") } else { Value::Null },
            "unverified": false,
            "maintenance": null,
        });
        // Only macOS asks for these; elsewhere the key is absent and the screen shows no permission rows.
        if cfg!(target_os = "macos") {
            let (screen_recording, accessibility) = read_macos_permissions();
            details["permissions"] = json!({ "screenRecording": screen_recording, "accessibility": accessibility });
        }
        details
    }

    pub async fn refresh_and_emit_home_details(&self) -> Value {
        let mut details = self.build_home_details().await;
        let key = Self::details_payload_key(&details);

        let changed = {
            let mut last = self.last_details_key.lock();
            if last.get(HOME_CONNECTION_KEY).map(String::as_str) == Some(key.as_str()) {
                false
            } else {
                last.insert(HOME_CONNECTION_KEY.to_string(), key);
                true
            }
        };
        if changed {
            let next_rev = self.next_revision(HOME_CONNECTION_KEY);
            details["revision"] = json!(next_rev);
            self.cached_details
                .lock()
                .insert(HOME_CONNECTION_KEY.to_string(), details.clone());
            self.ctx.bridge.emit(
                "shell.managedDetailsChanged",
                json!({ "target": HOME_CONNECTION_KEY, "details": details }),
                To::Label("main"),
            );
        } else {
            let mut cache = self.cached_details.lock();
            if !cache.contains_key(HOME_CONNECTION_KEY) {
                cache.insert(HOME_CONNECTION_KEY.to_string(), details.clone());
            }
        }
        details
    }

    /// Serialized, coalesced WSL target sync matching `syncManagedWslInternal` in
    /// `managed-lifecycle-bridge.ts`. Never mutates cached state or registry when `wsl.list()` fails.
    pub async fn sync_managed_wsl(self: &Arc<Self>, force_target: Option<String>) {
        if self.wsl.is_none() || self.connections_port.get().is_none() {
            return;
        }
        let waiter = {
            let mut q = self.wsl_sync.lock();
            if let Some(target) = force_target {
                q.queued_force.insert(target);
            }
            if q.running {
                let (tx, rx) = oneshot::channel();
                q.queued_waiters.push(tx);
                Some(rx)
            } else {
                q.running = true;
                None
            }
        };
        if let Some(rx) = waiter {
            let _ = rx.await;
            return;
        }

        let first_force = {
            let mut q = self.wsl_sync.lock();
            std::mem::take(&mut q.queued_force)
        };
        self.run_sync_managed_wsl_pass(&first_force).await;

        loop {
            let (next_force, waiters) = {
                let mut q = self.wsl_sync.lock();
                if q.queued_waiters.is_empty() && q.queued_force.is_empty() {
                    q.running = false;
                    break;
                }
                (
                    std::mem::take(&mut q.queued_force),
                    std::mem::take(&mut q.queued_waiters),
                )
            };
            self.run_sync_managed_wsl_pass(&next_force).await;
            for tx in waiters {
                let _ = tx.send(());
            }
        }
    }

    async fn run_sync_managed_wsl_pass(&self, force_targets: &HashSet<String>) {
        let Some(ref wsl) = self.wsl else { return };
        let Some(connections) = self.connections_port.get() else {
            return;
        };
        let views = match wsl.list().await {
            Ok(v) => v,
            Err(err) => {
                self.ctx
                    .log
                    .info(format!("managed wsl list failed (keeping cached state): {err}"));
                return;
            }
        };

        let existing_list = connections.list();
        let previous_managed_ids: HashSet<String> = existing_list
            .iter()
            .filter(|c| c.id != HOME_CONNECTION_KEY && c.managed_key.is_some())
            .map(|c| c.id.clone())
            .collect();
        let mut previous_payload_keys: HashMap<String, String> = HashMap::new();
        {
            let keys = self.last_details_key.lock();
            for id in &previous_managed_ids {
                if let Some(k) = keys.get(id) {
                    previous_payload_keys.insert(id.clone(), k.clone());
                }
            }
        }

        // Pre-update cached details for already-registered WSL targets before calling
        // `sync_managed_targets`, so synchronous observers never see stale `stopped` snapshots.
        let mut stamped_in_pass: HashSet<String> = HashSet::new();
        for view in &views {
            if let Some(existing) = existing_list
                .iter()
                .find(|c| c.managed_key.as_deref() == Some(view.key.as_str()))
            {
                let label = if view.label.is_empty() {
                    existing.label.as_str()
                } else {
                    view.label.as_str()
                };
                let draft = build_wsl_console_details(&existing.id, label, 0, view);
                let draft_key = Self::details_payload_key(&draft);
                let changed = previous_payload_keys.get(&existing.id).map(String::as_str)
                    != Some(draft_key.as_str())
                    || force_targets.contains(&existing.id);
                if changed {
                    let rev = self.next_revision(&existing.id);
                    let mut stamped = draft;
                    stamped["revision"] = json!(rev);
                    self.last_details_key
                        .lock()
                        .insert(existing.id.clone(), draft_key);
                    self.cached_details
                        .lock()
                        .insert(existing.id.clone(), stamped);
                    stamped_in_pass.insert(existing.id.clone());
                }
            }
        }

        let managed_targets: Vec<ManagedTarget> = views
            .iter()
            .map(|view| {
                let proven_running = view.state.management == ConsoleManagementRelation::ThisDesktop
                    && view.state.identity_proven
                    && view.state.lifecycle == Some(ConsoleManagedLifecycle::Running);
                ManagedTarget {
                    managed_key: view.key.clone(),
                    label: view.label.clone(),
                    origin: if proven_running {
                        view.origin.clone()
                    } else {
                        None
                    },
                }
            })
            .collect();
        let registered_pairs = connections.sync_managed_targets(managed_targets);
        let id_by_key: HashMap<String, String> = registered_pairs.into_iter().collect();
        let current_list = connections.list();
        self.managed.emit_targets_if_changed();

        let mut active_keys: HashSet<String> = HashSet::new();
        let mut active_target_ids: HashSet<String> = HashSet::new();

        for view in &views {
            active_keys.insert(view.key.clone());
            let registered = id_by_key
                .get(&view.key)
                .and_then(|id| current_list.iter().find(|c| &c.id == id));

            if let Some(reg) = registered {
                active_target_ids.insert(reg.id.clone());
                let draft = build_wsl_console_details(&reg.id, &reg.label, 0, view);
                let draft_key = Self::details_payload_key(&draft);
                if stamped_in_pass.contains(&reg.id) {
                    let final_details = {
                        let mut cache = self.cached_details.lock();
                        let cur_rev = cache
                            .get(&reg.id)
                            .and_then(|v| v.get("revision"))
                            .and_then(Value::as_u64)
                            .unwrap_or_else(|| self.current_revision(&reg.id));
                        let mut final_v = draft;
                        final_v["revision"] = json!(cur_rev);
                        cache.insert(reg.id.clone(), final_v.clone());
                        final_v
                    };
                    self.last_details_key
                        .lock()
                        .insert(reg.id.clone(), draft_key);
                    self.ctx.bridge.emit(
                        "shell.managedDetailsChanged",
                        json!({ "target": reg.id, "details": final_details }),
                        To::Label("main"),
                    );
                } else {
                    let changed = previous_payload_keys.get(&reg.id).map(String::as_str)
                        != Some(draft_key.as_str())
                        || force_targets.contains(&reg.id);
                    if changed {
                        let rev = self.next_revision(&reg.id);
                        let mut stamped = draft;
                        stamped["revision"] = json!(rev);
                        self.last_details_key
                            .lock()
                            .insert(reg.id.clone(), draft_key);
                        self.cached_details
                            .lock()
                            .insert(reg.id.clone(), stamped.clone());
                        self.ctx.bridge.emit(
                            "shell.managedDetailsChanged",
                            json!({ "target": reg.id, "details": stamped }),
                            To::Label("main"),
                        );
                    }
                }
            }

            let is_proven_running = view.state.management == ConsoleManagementRelation::ThisDesktop
                && view.state.identity_proven
                && view.state.lifecycle == Some(ConsoleManagedLifecycle::Running)
                && view.origin.is_some();
            let current_origin = if is_proven_running {
                view.origin.clone()
            } else {
                None
            };
            let (had_previous, prev_origin) = {
                let mut map = self.last_wsl_running_origin.lock();
                let had = map.contains_key(&view.key);
                let prev = map.get(&view.key).cloned().flatten();
                map.insert(view.key.clone(), current_origin.clone());
                (had, prev)
            };

            if had_previous && current_origin.is_some() && current_origin != prev_origin {
                if let Some(reg) = registered {
                    if !self.in_flight.lock().contains(&reg.id) {
                        self.ctx
                            .log
                            .info(format!("managed wsl self-recovered id={}", reg.id));
                        self.emit_wake_online(&reg.id);
                    }
                }
            }
        }

        self.last_wsl_running_origin
            .lock()
            .retain(|k, _| active_keys.contains(k));

        for old_id in previous_managed_ids {
            if !active_target_ids.contains(&old_id) {
                self.emit_details_removed(&old_id);
                connections.cancel(&old_id);
                self.ctx.hub.announce(Fact::ConnectionTornDown(old_id));
            }
        }
    }

    pub async fn get_details(self: &Arc<Self>, target: &str) -> Option<Value> {
        if target == HOME_CONNECTION_KEY {
            return Some(self.refresh_and_emit_home_details().await);
        }
        let (conn, managed_key) = self.resolve_managed_wsl_connection(target)?;
        let wsl = self.wsl.as_ref()?;
        wsl.retry_maintenance_discovery(&managed_key);
        if let Some(cached) = self.cached_details.lock().get(&conn.id).cloned() {
            let ops = self.clone();
            tauri::async_runtime::spawn(async move {
                ops.sync_managed_wsl(None).await;
            });
            return Some(cached);
        }
        self.sync_managed_wsl(None).await;
        self.cached_details.lock().get(&conn.id).cloned()
    }

    pub async fn run_action(self: &Arc<Self>, target: &str, action: &str) -> Value {
        if target == HOME_CONNECTION_KEY {
            return self.run_home_action(action).await;
        }
        let Some((conn, managed_key)) = self.resolve_managed_wsl_connection(target) else {
            return json!({ "ok": false, "reason": "not_managed" });
        };
        let Some(ref wsl) = self.wsl else {
            return json!({ "ok": false, "reason": "managed_wsl_unavailable" });
        };
        if !self.in_flight.lock().insert(conn.id.clone()) {
            return json!({ "ok": false, "reason": "busy" });
        }

        let mut did_run = false;
        let mut synced = false;
        let res = async {
            let views = match wsl.list().await {
                Ok(v) => v,
                Err(err) => {
                    self.ctx
                        .log
                        .error(format!("managed wsl list before run failed: {err}"));
                    return json!({ "ok": false, "reason": "managed_run_failed" });
                }
            };
            let Some(view) = views.iter().find(|e| e.key == managed_key) else {
                return json!({ "ok": false, "reason": "action_not_allowed" });
            };
            let allowed = console_lifecycle_actions(
                view.state.management,
                view.state.lifecycle,
                view.state.identity_proven,
                false,
            );
            if !allowed.contains(&action) {
                return json!({ "ok": false, "reason": "action_not_allowed" });
            }
            did_run = true;
            match wsl.run(&managed_key, action).await {
                Ok(origin) => {
                    self.last_wsl_running_origin
                        .lock()
                        .insert(managed_key.clone(), origin.clone());
                    self.sync_managed_wsl(None).await;
                    self.managed.sync_now().await;
                    synced = true;
                    if matches!(action, "start" | "restart") && origin.is_some() {
                        self.emit_wake_online(&conn.id);
                    }
                    json!({ "ok": true })
                }
                Err(err) => {
                    self.ctx.log.error(format!(
                        "managed wsl run failed target={} action={}: {}",
                        conn.id, action, err
                    ));
                    json!({ "ok": false, "reason": "managed_run_failed" })
                }
            }
        }
        .await;

        if did_run && !synced {
            self.sync_managed_wsl(None).await;
        }
        self.in_flight.lock().remove(&conn.id);
        res
    }

    async fn run_home_action(&self, action: &str) -> Value {
        if action == "stop" {
            return json!({ "ok": false, "reason": "action_not_allowed" });
        }
        if !self.in_flight.lock().insert(HOME_CONNECTION_KEY.to_string()) {
            return json!({ "ok": false, "reason": "busy" });
        }

        let res: Value = async {
            let state = self.managed.supervisor().managed_state().await;
            let allowed = console_lifecycle_actions(
                state.management,
                state.lifecycle,
                state.identity_proven,
                true,
            );
            if !allowed.contains(&action) {
                return json!({ "ok": false, "reason": "action_not_allowed" });
            }
            if action == "restart" {
                *self.restarting_since.lock() = Some(now_epoch_ms());
                self.refresh_and_emit_home_details().await;
            }
            let started = if action == "restart" {
                self.managed.supervisor().restart(None).await
            } else {
                self.managed.supervisor().start_or_adopt(None, None).await
            };
            *self.restarting_since.lock() = None;
            match started {
                Ok(url) => {
                    let origin = origin_from_endpoint(&url).unwrap_or(url);
                    self.managed.set_home_origin(Some(origin), Some("lifecycle"));
                    self.managed.sync_now().await;
                    self.emit_wake_online(HOME_CONNECTION_KEY);
                    self.refresh_and_emit_home_details().await;
                    json!({ "ok": true })
                }
                Err(err) => {
                    self.ctx
                        .log
                        .error(format!("managed home {action} failed: {err}"));
                    self.refresh_and_emit_home_details().await;
                    json!({ "ok": false, "reason": "managed_run_failed" })
                }
            }
        }
        .await;

        *self.restarting_since.lock() = None;
        self.in_flight.lock().remove(HOME_CONNECTION_KEY);
        res
    }

    pub async fn wsl_list(&self) -> Value {
        let Some(ref wsl) = self.wsl else {
            return json!({ "ok": false, "error": "failed" });
        };
        let (distros_res, wsl2_unavail) = tokio::join!(wsl.distros(), wsl.wsl2_unavailable());
        match distros_res {
            Ok(distros) => {
                if wsl2_unavail {
                    json!({ "ok": true, "distros": distros, "wsl2Unavailable": true })
                } else {
                    json!({ "ok": true, "distros": distros })
                }
            }
            Err(err) => {
                self.ctx.log.info(format!("managed wslList failed: {err}"));
                json!({ "ok": false, "error": "failed" })
            }
        }
    }

    pub async fn wsl_inspect(&self, distro: &str) -> Value {
        let Some(ref wsl) = self.wsl else {
            return json!({ "ok": false, "error": "failed" });
        };
        match wsl.inspect(distro).await {
            Ok(inspection) => json!({ "ok": true, "inspection": inspection }),
            Err(err) => {
                self.ctx
                    .log
                    .info(format!("managed wslInspect failed: {err}"));
                let code = if is_wsl_unusable_error(&err) {
                    "unusable"
                } else {
                    "failed"
                };
                json!({ "ok": false, "error": code })
            }
        }
    }

    pub async fn wsl_add(self: &Arc<Self>, distro: &str) -> Value {
        let Some(ref wsl) = self.wsl else {
            return json!({ "ok": false, "error": "failed" });
        };
        let added_key = match wsl.add(distro) {
            Ok(k) => k,
            Err(err) => {
                self.ctx.log.info(format!("managed wslAdd failed: {err}"));
                let code = if is_wsl_unusable_error(&err) {
                    "unusable"
                } else {
                    "failed"
                };
                return json!({ "ok": false, "error": code });
            }
        };
        self.sync_managed_wsl(None).await;
        let mut registered = if !added_key.is_empty() {
            self.find_connection_by_managed_key(&added_key)
        } else {
            None
        };
        if registered.is_none() {
            if let Ok(views) = wsl.list().await {
                if let Some(view) = views.iter().find(|v| v.label == distro) {
                    registered = self.find_connection_by_managed_key(&view.key);
                }
            }
        }
        match registered {
            Some(conn) => json!({ "ok": true, "target": conn.id }),
            None => json!({ "ok": false, "error": "failed" }),
        }
    }

    pub async fn check_tools(self: &Arc<Self>, target: &str) -> Value {
        let Some((conn, managed_key)) = self.resolve_managed_wsl_connection(target) else {
            return json!({ "ok": false });
        };
        let Some(ref wsl) = self.wsl else {
            return json!({ "ok": false });
        };
        if !self.in_flight.lock().insert(conn.id.clone()) {
            return json!({ "ok": false });
        }
        let mut succeeded = false;
        let res = match wsl.check_tools(&managed_key).await {
            Ok(missing_tools) => {
                succeeded = true;
                self.sync_managed_wsl(Some(conn.id.clone())).await;
                json!({ "ok": true, "missingTools": missing_tools })
            }
            Err(err) => {
                self.ctx.log.info(format!(
                    "managed checkTools failed target={}: {}",
                    conn.id, err
                ));
                json!({ "ok": false })
            }
        };
        if !succeeded {
            self.sync_managed_wsl(None).await;
        }
        self.in_flight.lock().remove(&conn.id);
        res
    }

    pub async fn take_over(self: &Arc<Self>, target: &str) -> Value {
        let Some((conn, managed_key)) = self.resolve_managed_wsl_connection(target) else {
            return json!({ "ok": false, "reason": "not_managed" });
        };
        let Some(ref wsl) = self.wsl else {
            return json!({ "ok": false, "reason": "not_managed" });
        };
        if !self.in_flight.lock().insert(conn.id.clone()) {
            return json!({ "ok": false, "reason": "busy" });
        }
        let mut did_run = false;
        let mut synced = false;
        let res = async {
            let views = match wsl.list().await {
                Ok(v) => v,
                Err(err) => {
                    self.ctx.log.info(format!(
                        "managed takeOver list failed target={}: {}",
                        conn.id, err
                    ));
                    return json!({ "ok": false, "reason": "managed_takeover_failed" });
                }
            };
            let Some(view) = views.iter().find(|e| e.key == managed_key) else {
                return json!({ "ok": false, "reason": "not_allowed" });
            };
            if !view.detail.takeover {
                return json!({ "ok": false, "reason": "not_allowed" });
            }
            did_run = true;
            match wsl.take_over(&managed_key).await {
                Ok(origin) => {
                    self.last_wsl_running_origin
                        .lock()
                        .insert(managed_key.clone(), Some(origin));
                    self.sync_managed_wsl(None).await;
                    self.managed.sync_now().await;
                    synced = true;
                    self.emit_wake_online(&conn.id);
                    json!({ "ok": true })
                }
                Err(err) => {
                    self.ctx.log.info(format!(
                        "managed takeOver failed target={}: {}",
                        conn.id, err
                    ));
                    json!({ "ok": false, "reason": "managed_takeover_failed" })
                }
            }
        }
        .await;
        if did_run && !synced {
            self.sync_managed_wsl(None).await;
        }
        self.in_flight.lock().remove(&conn.id);
        res
    }

    pub async fn maintenance(self: &Arc<Self>, target: &str, kind: MaintenanceKind) -> Value {
        let Some((conn, managed_key)) = self.resolve_managed_wsl_connection(target) else {
            return json!({ "ok": false, "reason": "not_managed" });
        };
        let Some(ref wsl) = self.wsl else {
            return json!({ "ok": false, "reason": "not_managed" });
        };
        if !self.in_flight.lock().insert(conn.id.clone()) {
            return json!({ "ok": false, "reason": "busy" });
        }
        let mut did_run = false;
        let mut synced = false;
        let res = async {
            let views = match wsl.list().await {
                Ok(v) => v,
                Err(err) => {
                    self.ctx.log.info(format!(
                        "managed maintenance list failed target={}: {}",
                        conn.id, err
                    ));
                    return json!({ "ok": false, "reason": "managed_update_failed" });
                }
            };
            let Some(view) = views.iter().find(|e| e.key == managed_key) else {
                return json!({ "ok": false, "reason": "no_update" });
            };
            let matches_offer = view.state.management == ConsoleManagementRelation::ThisDesktop
                && view.state.identity_proven
                && view.state.lifecycle == Some(ConsoleManagedLifecycle::Running)
                && view.detail.maintenance.as_ref().map(|m| m.kind) == Some(kind);
            if !matches_offer {
                return json!({ "ok": false, "reason": "no_update" });
            }
            did_run = true;
            match wsl.maintenance(&managed_key, kind).await {
                Ok(origin) => {
                    self.last_wsl_running_origin
                        .lock()
                        .insert(managed_key.clone(), Some(origin));
                    self.sync_managed_wsl(None).await;
                    self.managed.sync_now().await;
                    synced = true;
                    self.emit_wake_online(&conn.id);
                    json!({ "ok": true })
                }
                Err(err) => {
                    self.ctx.log.info(format!(
                        "managed maintenance failed target={}: {}",
                        conn.id, err
                    ));
                    json!({ "ok": false, "reason": "managed_update_failed" })
                }
            }
        }
        .await;
        if did_run && !synced {
            self.sync_managed_wsl(None).await;
        }
        self.in_flight.lock().remove(&conn.id);
        res
    }

    pub async fn remove(self: &Arc<Self>, target: &str) -> Value {
        let Some((conn, managed_key)) = self.resolve_managed_wsl_connection(target) else {
            return json!({ "ok": false, "reason": "not_managed" });
        };
        let Some(ref wsl) = self.wsl else {
            return json!({ "ok": false, "reason": "not_managed" });
        };
        if !self.in_flight.lock().insert(conn.id.clone()) {
            return json!({ "ok": false, "reason": "busy" });
        }
        let res = async {
            let views = match wsl.list().await {
                Ok(v) => v,
                Err(err) => {
                    self.ctx.log.info(format!(
                        "managed remove list failed target={}: {}",
                        conn.id, err
                    ));
                    return json!({ "ok": false, "reason": "managed_remove_failed" });
                }
            };
            let Some(view) = views.iter().find(|e| e.key == managed_key) else {
                return json!({ "ok": false, "reason": "not_removable" });
            };
            if !is_wsl_removable(view) {
                return json!({ "ok": false, "reason": "not_removable" });
            }
            match wsl.remove(&managed_key).await {
                Ok(true) => {
                    self.sync_managed_wsl(None).await;
                    self.emit_details_removed(&conn.id);
                    json!({ "ok": true })
                }
                Ok(false) => json!({ "ok": false, "reason": "not_removable" }),
                Err(err) => {
                    self.ctx.log.info(format!(
                        "managed remove failed target={}: {}",
                        conn.id, err
                    ));
                    json!({ "ok": false, "reason": "managed_remove_failed" })
                }
            }
        }
        .await;
        self.in_flight.lock().remove(&conn.id);
        res
    }

    pub fn request_permission(&self, target: &str, kind: &str) -> Value {
        if target != HOME_CONNECTION_KEY {
            return json!({ "ok": false });
        }
        match kind {
            "screen-recording" => {
                let mut last = self.last_screen_settings.lock();
                if last.is_some_and(|t| t.elapsed() < Duration::from_secs(PERMISSION_COOLDOWN_SECS))
                {
                    return json!({ "ok": true });
                }
                *last = Some(Instant::now());
                drop(last);
                let _ = std::process::Command::new("/usr/bin/open")
                    .arg(SCREEN_RECORDING_SETTINGS_URL)
                    .spawn();
                json!({ "ok": true })
            }
            "accessibility" => {
                let mut last = self.last_accessibility_req.lock();
                if last.is_some_and(|t| t.elapsed() < Duration::from_secs(PERMISSION_COOLDOWN_SECS))
                {
                    return json!({ "ok": true });
                }
                *last = Some(Instant::now());
                drop(last);
                request_macos_accessibility_prompt();
                json!({ "ok": true })
            }
            _ => json!({ "ok": false }),
        }
    }

    fn installed_console_version(&self) -> Option<String> {
        if !self.ctx.env.packaged {
            if let Ok(rt) = super::environment::resolve_dev_runtime() {
                if !rt.service_version.is_empty() {
                    return Some(rt.service_version);
                }
            }
        }
        read_installed_version(&self.ctx.env.runtime_root.join("console/latest"))
    }
}

pub type StartupChooser = Arc<dyn Fn() -> BoxFuture<Option<String>> + Send + Sync>;

/// Registers all remaining `shell.managed*` and `shell.chooseStartupConsole` bridge actions.
pub fn register_managed_bridge_handlers(
    ctx: &Ctx,
    ops: Arc<ManagedOps>,
    choose_startup: StartupChooser,
) {
    // shell.managedRun
    {
        let ops = ops.clone();
        ctx.bridge.on("shell.managedRun", move |args, _caller| {
            let ops = ops.clone();
            async move {
                let obj = args.as_object().ok_or(BridgeError::InvalidArgs)?;
                let target = obj
                    .get("target")
                    .and_then(Value::as_str)
                    .filter(|s| is_valid_managed_target_id(s))
                    .ok_or(BridgeError::InvalidArgs)?
                    .to_string();
                let action = obj
                    .get("action")
                    .and_then(Value::as_str)
                    .filter(|&a| matches!(a, "start" | "restart" | "stop"))
                    .ok_or(BridgeError::InvalidArgs)?
                    .to_string();
                Ok(ops.run_action(&target, &action).await)
            }
        });
    }

    // shell.managedGetDetails
    {
        let ops = ops.clone();
        ctx.bridge.on("shell.managedGetDetails", move |args, _caller| {
            let ops = ops.clone();
            async move {
                let target = validate_managed_target(&args)?;
                let details = ops.get_details(&target).await;
                Ok(json!({ "details": details }))
            }
        });
    }

    // shell.managedRequestPermission
    {
        let ops = ops.clone();
        ctx.bridge
            .on("shell.managedRequestPermission", move |args, _caller| {
                let ops = ops.clone();
                async move {
                    let obj = args.as_object().ok_or(BridgeError::InvalidArgs)?;
                    let target = obj
                        .get("target")
                        .and_then(Value::as_str)
                        .filter(|s| is_valid_managed_target_id(s))
                        .ok_or(BridgeError::InvalidArgs)?;
                    let kind = obj
                        .get("kind")
                        .and_then(Value::as_str)
                        .filter(|&k| k == "screen-recording" || k == "accessibility")
                        .ok_or(BridgeError::InvalidArgs)?;
                    Ok(ops.request_permission(target, kind))
                }
            });
    }

    // shell.managedOpenLogsFolder
    {
        let logs_dir = ctx.env.user_data.join("logs");
        ctx.bridge
            .on("shell.managedOpenLogsFolder", move |args, _caller| {
                let logs_dir = logs_dir.clone();
                async move {
                    match &args {
                        Value::Null => {}
                        Value::Object(map) if map.is_empty() => {}
                        Value::Object(map) if map.len() == 1 && map.contains_key("target") => {
                            if let Some(t) = map.get("target") {
                                if !t.is_null() {
                                    t.as_str()
                                        .filter(|s| is_valid_managed_target_id(s))
                                        .ok_or(BridgeError::InvalidArgs)?;
                                }
                            }
                        }
                        _ => return Err(BridgeError::InvalidArgs),
                    }
                    super::window::open_folder_in_os(&logs_dir);
                    Ok(json!({ "ok": true }))
                }
            });
    }

    // Windows / WSL managed Console actions (non-Windows returns the exact macOS answers from Electron):
    ctx.bridge
        .on("shell.chooseStartupConsole", move |args, _| {
            let choose = choose_startup.clone();
            async move {
                super::bridge::validate_empty_object(&args)?;
                let target = choose().await;
                Ok(json!({ "target": target }))
            }
        });
    {
        let ops = ops.clone();
        ctx.bridge.on("shell.managedWslList", move |args, _| {
            let ops = ops.clone();
            async move {
                super::bridge::validate_empty_object(&args)?;
                Ok(ops.wsl_list().await)
            }
        });
    }
    {
        let ops = ops.clone();
        ctx.bridge.on("shell.managedWslInspect", move |args, _| {
            let ops = ops.clone();
            async move {
                let distro = validate_wsl_distro(&args)?;
                Ok(ops.wsl_inspect(&distro).await)
            }
        });
    }
    {
        let ops = ops.clone();
        ctx.bridge.on("shell.managedWslAdd", move |args, _| {
            let ops = ops.clone();
            async move {
                let distro = validate_wsl_distro(&args)?;
                Ok(ops.wsl_add(&distro).await)
            }
        });
    }
    {
        let ops = ops.clone();
        ctx.bridge.on("shell.managedCheckTools", move |args, _| {
            let ops = ops.clone();
            async move {
                let target = validate_managed_target(&args)?;
                Ok(ops.check_tools(&target).await)
            }
        });
    }
    {
        let ops = ops.clone();
        ctx.bridge.on("shell.managedTakeOver", move |args, _| {
            let ops = ops.clone();
            async move {
                let target = validate_managed_target(&args)?;
                Ok(ops.take_over(&target).await)
            }
        });
    }
    {
        let ops = ops.clone();
        ctx.bridge.on("shell.managedMaintenance", move |args, _| {
            let ops = ops.clone();
            async move {
                let obj = args.as_object().ok_or(BridgeError::InvalidArgs)?;
                if obj.len() != 2 {
                    return Err(BridgeError::InvalidArgs);
                }
                let target = validate_managed_target(&args)?;
                let kind = match obj.get("kind").and_then(Value::as_str) {
                    Some("node-only") => MaintenanceKind::NodeOnly,
                    Some("migrate-legacy") => MaintenanceKind::MigrateLegacy,
                    _ => return Err(BridgeError::InvalidArgs),
                };
                Ok(ops.maintenance(&target, kind).await)
            }
        });
    }
    {
        let ops = ops.clone();
        ctx.bridge.on("shell.managedRemove", move |args, _| {
            let ops = ops.clone();
            async move {
                let target = validate_managed_target(&args)?;
                Ok(ops.remove(&target).await)
            }
        });
    }
}

/// Observes macOS wake notifications (`NSWorkspaceDidWakeNotification`) and emits `connections.wake`.
pub fn install_wake_observer(_ctx: &Ctx) {
    #[cfg(target_os = "macos")]
    {
        let ctx = _ctx;
        let hub = ctx.hub.clone();
        let bridge = ctx.ctx_bridge_arc();
        let log = ctx.log.clone();
        dispatch2::DispatchQueue::main().exec_async(move || unsafe {
            use block2::RcBlock;
            use objc2_app_kit::NSWorkspace;
            use objc2_foundation::{ns_string, NSNotification};

            let ws = NSWorkspace::sharedWorkspace();
            let center = ws.notificationCenter();
            let block = RcBlock::new(move |_notif: std::ptr::NonNull<NSNotification>| {
                log.info("system wake -> connections.wake(resume)");
                hub.announce(Fact::Wake { reason: "resume" });
                bridge.emit("connections.wake", json!({ "reason": "resume" }), To::Label("main"));
            });
            let observer = center.addObserverForName_object_queue_usingBlock(
                Some(ns_string!("NSWorkspaceDidWakeNotification")),
                None,
                None,
                &block,
            );
            // Keep observer alive for the app's lifetime.
            std::mem::forget(observer);
        });
    }
}

#[allow(dead_code)]
trait CtxBridgeExt {
    fn ctx_bridge_arc(&self) -> Arc<crate::core::bridge::Bridge>;
}
impl CtxBridgeExt for Ctx {
    fn ctx_bridge_arc(&self) -> Arc<crate::core::bridge::Bridge> {
        self.bridge.clone()
    }
}

/// Reads macOS Screen Recording and Accessibility TCC states WITHOUT triggering OS permission prompts.
pub fn read_macos_permissions() -> (&'static str, &'static str) {
    #[cfg(target_os = "macos")]
    {
        #[link(name = "CoreGraphics", kind = "framework")]
        extern "C" {
            fn CGPreflightScreenCaptureAccess() -> bool;
        }
        #[link(name = "ApplicationServices", kind = "framework")]
        extern "C" {
            fn AXIsProcessTrusted() -> bool;
        }
        let screen = if unsafe { CGPreflightScreenCaptureAccess() } {
            "granted"
        } else {
            "denied"
        };
        let accessibility = if unsafe { AXIsProcessTrusted() } {
            "granted"
        } else {
            "denied"
        };
        (screen, accessibility)
    }
    #[cfg(not(target_os = "macos"))]
    {
        ("not-applicable", "not-applicable")
    }
}

/// `systemPreferences.isTrustedAccessibilityClient(true)`: macOS asks and lists the app; silent when already trusted.
fn request_macos_accessibility_prompt() {
    #[cfg(target_os = "macos")]
    {
        use objc2_foundation::{ns_string, NSDictionary, NSNumber, NSString};
        #[link(name = "ApplicationServices", kind = "framework")]
        extern "C" {
            // CFDictionaryRef and NSDictionary are the same object.
            fn AXIsProcessTrustedWithOptions(options: *const NSDictionary<NSString, NSNumber>) -> bool;
        }
        // The documented value of kAXTrustedCheckOptionPrompt.
        let options = NSDictionary::from_slices(&[ns_string!("AXTrustedCheckOptionPrompt")], &[&*NSNumber::new_bool(true)]);
        unsafe { AXIsProcessTrustedWithOptions(&*options) };
    }
}

fn is_valid_managed_target_id(s: &str) -> bool {
    if s.is_empty() || s.len() > 64 || s == "." || s == ".." {
        return false;
    }
    s.bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn validate_managed_target(args: &Value) -> Result<String, BridgeError> {
    let target = args
        .as_object()
        .and_then(|o| o.get("target"))
        .and_then(Value::as_str)
        .filter(|s| is_valid_managed_target_id(s))
        .ok_or(BridgeError::InvalidArgs)?;
    Ok(target.to_string())
}

fn validate_wsl_distro(args: &Value) -> Result<String, BridgeError> {
    let distro = args
        .as_object()
        .and_then(|o| o.get("distro"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| {
            !s.is_empty()
                && s.len() <= 128
                && !s.chars().any(|c| (c as u32) <= 0x1f || (c as u32) == 0x7f)
        })
        .ok_or(BridgeError::InvalidArgs)?;
    Ok(distro.to_string())
}

// Keep unused import warning silent if lifecycle helper is only needed on some builds.
#[allow(dead_code)]
fn _keep_lifecycle_link() {
    let _ = lifecycle::CONSOLE_LIFECYCLE_WIRE;
}
