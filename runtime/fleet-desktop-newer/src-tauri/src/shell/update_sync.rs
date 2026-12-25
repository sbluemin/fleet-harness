//! Delegated Console update subscriptions (`home` + `wsl:*`) and `replaceHome` orchestration.
//! Ports `runtime/fleet-desktop/src/desktop-update-sync.ts` and `main.ts replaceHome` / WSL updates.

use std::{
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use futures_util::StreamExt;
use parking_lot::Mutex;
use serde_json::{json, Value};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use crate::core::{env::DesktopEnv, log::Logger, types::ManagedConnection};
use super::{
    environment::{read_installed_version, SidecarRuntime},
    managed::MANAGED_PROOF_GRACE_MS,
    runtime::{
        check_console_release, install_console_release, is_managed_node_runtime_valid,
        load_node_runtime_manifest, read_managed_contract, read_release_tag_override,
        ReleaseTagOverride, RuntimePaths, CONSOLE_UPDATE_CAPABILITY,
        DEFAULT_RELEASE_CHECK_TIMEOUT_MS,
    },
    supervisor::{origin_from_endpoint, SidecarSupervisor, HOME_CONNECTION_KEY},
    wsl::{
        is_wsl_connection_key, DelegatedArtifact, DelegatedWslUpdate, WslConsoleManager,
        WslUpdateIntent, WSL_LIST_TIMEOUT_MS,
    },
};

const UPDATE_MANAGER_PATH: &str = "/api/v1/desktop/update-manager";
const UPDATE_MANAGER_LEASE_HEADER: &str = "x-fleet-update-lease";
const UPDATE_MANAGER_OWNER_HEADER: &str = "x-fleet-browser-owner";
const UPDATE_MANAGER_LEASE_MS: u64 = 30_000;
const UPDATE_MANAGER_RENEW_MS: u64 = 10_000;
const UPDATE_MANAGER_CLAIM_MS: u64 = 15_000;
const UPDATE_MANAGER_COMMIT_MS: u64 = 5_000;
const UPDATE_MANAGER_STOP_ACK_MS: u64 = 3_000;

#[derive(Clone)]
struct PendingResult {
    server_id: String,
    result_body: Value,
}

#[derive(Clone)]
struct OfferPayload {
    operation_id: String,
    generation: String,
    target_version: String,
    remaining_ms: u64,
    size: u64,
    sha256: String,
}

struct ActiveSubscription {
    connection: ManagedConnection,
    cancel: CancellationToken,
    retained: Arc<AtomicBool>,
    proof_gen: Arc<AtomicU64>,
    proven_at: Arc<Mutex<Instant>>,
    expiry_cancel: Mutex<Option<CancellationToken>>,
    flush_notify: Arc<Notify>,
}

impl ActiveSubscription {
    fn stop(&self) {
        if let Some(tok) = self.expiry_cancel.lock().take() {
            tok.cancel();
        }
        self.cancel.cancel();
    }
}

/// Called after a delegated update finishes and passes contract verification: `(key, next_origin)`.
pub type ManagedUpdateDoneCallback = Arc<dyn Fn(String, String) + Send + Sync>;
/// Called when home Console update status changes: `(updating, failed)`.
pub type HomeUpdateStateCallback = Arc<dyn Fn(bool, bool) + Send + Sync>;

fn same_connection(a: &ManagedConnection, b: &ManagedConnection) -> bool {
    a.origin == b.origin
        && a.token == b.token
        && a.owner_id == b.owner_id
        && a.access_path == b.access_path
}

fn is_loopback_origin(origin: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(origin) else {
        return false;
    };
    matches!(url.scheme(), "http" | "https")
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
}

pub struct ManagedUpdateSync {
    instance_id: String,
    env: Arc<DesktopEnv>,
    supervisor: Arc<SidecarSupervisor>,
    wsl: Option<Arc<WslConsoleManager>>,
    log: Logger,
    subscriptions: Mutex<HashMap<String, Arc<ActiveSubscription>>>,
    pending_results: Mutex<HashMap<String, PendingResult>>,
    in_flight_keys: Mutex<HashSet<String>>,
    quitting: AtomicBool,
    on_done: Mutex<Option<ManagedUpdateDoneCallback>>,
    on_home_state: Mutex<Option<HomeUpdateStateCallback>>,
}

impl ManagedUpdateSync {
    pub fn new(
        env: Arc<DesktopEnv>,
        supervisor: Arc<SidecarSupervisor>,
        wsl: Option<Arc<WslConsoleManager>>,
        log: Logger,
    ) -> Arc<Self> {
        Arc::new(Self {
            instance_id: uuid::Uuid::new_v4().to_string(),
            env,
            supervisor,
            wsl,
            log,
            subscriptions: Mutex::new(HashMap::new()),
            pending_results: Mutex::new(HashMap::new()),
            in_flight_keys: Mutex::new(HashSet::new()),
            quitting: AtomicBool::new(false),
            on_done: Mutex::new(None),
            on_home_state: Mutex::new(None),
        })
    }

    pub fn set_callbacks(
        &self,
        on_done: ManagedUpdateDoneCallback,
        on_home_state: HomeUpdateStateCallback,
    ) {
        *self.on_done.lock() = Some(on_done);
        *self.on_home_state.lock() = Some(on_home_state);
    }

    pub fn stop(&self) {
        self.quitting.store(true, Ordering::SeqCst);
        let subs: Vec<Arc<ActiveSubscription>> = {
            let mut guard = self.subscriptions.lock();
            guard.drain().map(|(_, s)| s).collect()
        };
        for sub in subs {
            sub.stop();
        }
    }

    fn arm_wsl_expiry(self: &Arc<Self>, key: &str, sub: &Arc<ActiveSubscription>, delay_ms: u64) {
        if let Some(prev) = sub.expiry_cancel.lock().take() {
            prev.cancel();
        }
        let tok = CancellationToken::new();
        *sub.expiry_cancel.lock() = Some(tok.clone());
        let mgr = self.clone();
        let key_owned = key.to_string();
        let sub_ref = sub.clone();
        tauri::async_runtime::spawn(async move {
            tokio::select! {
                _ = tok.cancelled() => return,
                _ = tokio::time::sleep(Duration::from_millis(delay_ms)) => {}
            }
            let removed = {
                let mut guard = mgr.subscriptions.lock();
                if guard
                    .get(&key_owned)
                    .is_some_and(|cur| Arc::ptr_eq(cur, &sub_ref))
                {
                    guard.remove(&key_owned)
                } else {
                    None
                }
            };
            if let Some(s) = removed {
                s.stop();
            }
        });
    }

    /// Syncs delegated update subscriptions to freshly proven connections (`home` in packaged builds
    /// and every proven `wsl:*`), retaining already-open WSL streams during a failed WSL lookup.
    pub fn sync(
        self: &Arc<Self>,
        proven: &[ManagedConnection],
        retained_wsl: &[ManagedConnection],
    ) {
        if self.quitting.load(Ordering::SeqCst) {
            return;
        }
        let mut wanted: HashMap<String, ManagedConnection> = HashMap::new();
        for conn in proven {
            if !is_loopback_origin(&conn.origin) {
                continue;
            }
            let eligible = if conn.key == HOME_CONNECTION_KEY {
                self.env.packaged && conn.access_path == "loopback"
            } else {
                self.wsl.is_some()
                    && is_wsl_connection_key(&conn.key)
                    && conn.access_path == "wsl"
            };
            if eligible {
                wanted.insert(conn.key.clone(), conn.clone());
            }
        }

        let mut to_stop: Vec<Arc<ActiveSubscription>> = Vec::new();
        let mut to_arm_expiry: Vec<(String, Arc<ActiveSubscription>, u64)> = Vec::new();
        let mut to_start: Vec<(ManagedConnection, Arc<ActiveSubscription>)> = Vec::new();

        {
            let mut subs = self.subscriptions.lock();
            let existing_keys: Vec<String> = subs.keys().cloned().collect();
            for key in existing_keys {
                let Some(sub) = subs.get(&key).cloned() else {
                    continue;
                };
                if let Some(next) = wanted.get(&key) {
                    if same_connection(&sub.connection, next) {
                        sub.retained.store(false, Ordering::SeqCst);
                        *sub.proven_at.lock() = Instant::now();
                        if is_wsl_connection_key(&key) {
                            to_arm_expiry.push((key, sub, MANAGED_PROOF_GRACE_MS));
                        }
                        continue;
                    }
                } else if is_wsl_connection_key(&key)
                    && retained_wsl
                        .iter()
                        .any(|c| c.key == key && same_connection(&sub.connection, c))
                {
                    // Open WSL stream may survive a failed `wsl.exe` lookup: keep lease renewal and
                    // result flushing alive, but refuse new offers until re-proven.
                    let was_retained = sub.retained.swap(true, Ordering::SeqCst);
                    sub.proof_gen.fetch_add(1, Ordering::SeqCst);
                    if !was_retained {
                        let elapsed_ms = sub.proven_at.lock().elapsed().as_millis() as u64;
                        let budget_ms = MANAGED_PROOF_GRACE_MS + WSL_LIST_TIMEOUT_MS;
                        let remaining_ms = budget_ms.saturating_sub(elapsed_ms).max(1);
                        to_arm_expiry.push((key, sub, remaining_ms));
                    }
                    continue;
                }
                if let Some(removed) = subs.remove(&key) {
                    to_stop.push(removed);
                }
            }

            for (key, conn) in wanted {
                if subs.contains_key(&key) {
                    continue;
                }
                let sub = Arc::new(ActiveSubscription {
                    connection: conn.clone(),
                    cancel: CancellationToken::new(),
                    retained: Arc::new(AtomicBool::new(false)),
                    proof_gen: Arc::new(AtomicU64::new(0)),
                    proven_at: Arc::new(Mutex::new(Instant::now())),
                    expiry_cancel: Mutex::new(None),
                    flush_notify: Arc::new(Notify::new()),
                });
                subs.insert(key.clone(), sub.clone());
                if is_wsl_connection_key(&key) {
                    to_arm_expiry.push((key, sub.clone(), MANAGED_PROOF_GRACE_MS));
                }
                to_start.push((conn, sub));
            }
        }

        for sub in to_stop {
            sub.stop();
        }
        for (key, sub, delay_ms) in to_arm_expiry {
            self.arm_wsl_expiry(&key, &sub, delay_ms);
        }
        for (conn, sub) in to_start {
            let mgr = self.clone();
            tauri::async_runtime::spawn(async move {
                mgr.run_subscription_loop(conn, sub).await;
            });
        }
    }

    fn is_current(&self, key: &str, sub: &Arc<ActiveSubscription>) -> bool {
        !self.quitting.load(Ordering::SeqCst)
            && !sub.cancel.is_cancelled()
            && self
                .subscriptions
                .lock()
                .get(key)
                .is_some_and(|cur| Arc::ptr_eq(cur, sub))
    }

    async fn run_subscription_loop(
        self: Arc<Self>,
        conn: ManagedConnection,
        sub: Arc<ActiveSubscription>,
    ) {
        let mut backoff_ms: u64 = 1_000;
        let client = match reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
        {
            Ok(c) => c,
            Err(_) => return,
        };
        let is_wsl = is_wsl_connection_key(&conn.key);

        while self.is_current(&conn.key, &sub) {
            let (ok_stream, opened_stream) = self.run_single_session(&client, &conn, &sub).await;
            if ok_stream {
                backoff_ms = 1_000;
            }
            // If an opened WSL SSE stream drops, wait for the next proof rather than reconnecting blindly.
            if is_wsl && opened_stream {
                let removed = {
                    let mut guard = self.subscriptions.lock();
                    if guard
                        .get(&conn.key)
                        .is_some_and(|cur| Arc::ptr_eq(cur, &sub))
                    {
                        guard.remove(&conn.key)
                    } else {
                        None
                    }
                };
                if let Some(s) = removed {
                    s.stop();
                }
                break;
            }
            if !self.is_current(&conn.key, &sub) {
                break;
            }
            tokio::select! {
                _ = sub.cancel.cancelled() => break,
                _ = tokio::time::sleep(Duration::from_millis(backoff_ms)) => {}
            }
            backoff_ms = (backoff_ms * 2).min(UPDATE_MANAGER_LEASE_MS);
        }
    }

    /// Returns `(ok_stream, opened_stream)`.
    async fn run_single_session(
        self: &Arc<Self>,
        client: &reqwest::Client,
        conn: &ManagedConnection,
        sub: &Arc<ActiveSubscription>,
    ) -> (bool, bool) {
        let Ok(contract) = read_managed_contract(&conn.origin, UPDATE_MANAGER_COMMIT_MS).await
        else {
            return (false, false);
        };
        if !contract
            .capabilities
            .iter()
            .any(|c| c == CONSOLE_UPDATE_CAPABILITY)
        {
            return (false, false);
        }
        let server_id = contract.server_id.clone();
        let version = contract.server_version.clone();
        let role = if conn.key == HOME_CONNECTION_KEY {
            "home"
        } else {
            "wsl"
        };

        let lease_res = post_manager_json(
            client,
            conn,
            "lease",
            &json!({ "v": 1, "role": role, "instanceId": self.instance_id }),
            UPDATE_MANAGER_COMMIT_MS,
        )
        .await;
        let Ok(lease_json) = lease_res else {
            return (false, false);
        };
        let (Some(lease_id), Some(generation)) = (
            lease_json
                .get("leaseId")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            lease_json
                .get("generation")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
        ) else {
            return (false, false);
        };
        if lease_json.get("serverId").and_then(Value::as_str) != Some(server_id.as_str()) {
            return (false, false);
        }

        let sse_resp = client
            .get(format!("{}{UPDATE_MANAGER_PATH}/events", conn.origin))
            .header("Authorization", format!("Bearer {}", conn.token))
            .header(UPDATE_MANAGER_OWNER_HEADER, &conn.owner_id)
            .header(UPDATE_MANAGER_LEASE_HEADER, &lease_id)
            .header("Accept", "text/event-stream")
            .send()
            .await;
        let Ok(resp) = sse_resp else {
            self.release_lease(client, conn, &lease_id).await;
            return (false, false);
        };
        if resp.status().as_u16() != 200 {
            self.release_lease(client, conn, &lease_id).await;
            return (false, false);
        }

        // The Console takes a result only from a manager whose event stream is open; an earlier one is refused as
        // stale and the finished update stays "unconfirmed".
        self.try_flush_pending(client, conn, &server_id, &lease_id, &generation)
            .await;

        let mut stream = resp.bytes_stream();
        let mut renew_interval =
            tokio::time::interval(Duration::from_millis(UPDATE_MANAGER_RENEW_MS));
        renew_interval.tick().await;
        let mut buf = String::new();
        let mut decoder = crate::core::utf8::Utf8Stream::default();
        let mut ok_stream = true;
        let mut consumed: HashSet<String> = HashSet::new();

        loop {
            tokio::select! {
                _ = sub.cancel.cancelled() => break,
                _ = sub.flush_notify.notified() => {
                    self.try_flush_pending(client, conn, &server_id, &lease_id, &generation).await;
                }
                _ = renew_interval.tick() => {
                    let renewed = post_manager_json(
                        client,
                        conn,
                        "lease",
                        &json!({ "v": 1, "role": role, "instanceId": self.instance_id, "leaseId": lease_id }),
                        UPDATE_MANAGER_COMMIT_MS,
                    ).await;
                    if renewed.is_err() {
                        ok_stream = false;
                        break;
                    }
                }
                maybe_chunk = stream.next() => {
                    match maybe_chunk {
                        Some(Ok(bytes)) => {
                            buf.push_str(&decoder.push(&bytes));
                            if buf.len() > 16_384 {
                                buf.clear();
                                ok_stream = false;
                                break;
                            }
                            while let Some(idx) = buf.find("\n\n") {
                                let frame = buf[..idx].to_string();
                                buf.drain(..idx + 2);
                                if let Some(offer) = parse_offer_frame(&frame, &generation, &version) {
                                    let dedup_id = format!("{}:{}", generation, offer.operation_id);
                                    if !consumed.insert(dedup_id) {
                                        continue;
                                    }
                                    if consumed.len() > 128 {
                                        consumed.clear();
                                    }
                                    let mgr = self.clone();
                                    let c = client.clone();
                                    let connection = conn.clone();
                                    let sub_c = sub.clone();
                                    let sid = server_id.clone();
                                    let lid = lease_id.clone();
                                    let ver = version.clone();
                                    tauri::async_runtime::spawn(async move {
                                        mgr.execute_offer(&c, &connection, &sub_c, &sid, &ver, &lid, offer).await;
                                    });
                                }
                            }
                        }
                        _ => break,
                    }
                }
            }
        }

        self.release_lease(client, conn, &lease_id).await;
        (ok_stream, true)
    }

    #[allow(clippy::too_many_arguments)]
    async fn execute_offer(
        self: &Arc<Self>,
        client: &reqwest::Client,
        conn: &ManagedConnection,
        sub: &Arc<ActiveSubscription>,
        server_id: &str,
        from_version: &str,
        lease_id: &str,
        offer: OfferPayload,
    ) {
        if !self.in_flight_keys.lock().insert(conn.key.clone()) {
            return;
        }
        let is_home = conn.key == HOME_CONNECTION_KEY;
        if is_home {
            let cb = self.on_home_state.lock().clone();
            if let Some(cb) = cb {
                cb(true, false);
            }
        }

        let claim_id = uuid::Uuid::new_v4().to_string();
        let binding = json!({
            "operationId": offer.operation_id,
            "generation": offer.generation,
            "claimId": claim_id,
            "leaseId": lease_id,
        });
        let claim_deadline = Instant::now() + Duration::from_millis(offer.remaining_ms);
        let permitted = Arc::new(AtomicBool::new(false));
        let proof_snapshot = sub.proof_gen.load(Ordering::SeqCst);

        let outcome: Result<String, &'static str> = if is_home {
            self.execute_home_offer(
                client,
                conn,
                server_id,
                from_version,
                &offer,
                &binding,
                claim_deadline,
                &permitted,
            )
            .await
        } else {
            self.execute_wsl_offer(
                client,
                conn,
                sub,
                proof_snapshot,
                server_id,
                from_version,
                &offer,
                &binding,
                claim_deadline,
                &permitted,
            )
            .await
        };

        let failed = outcome.is_err();
        let result_body = match &outcome {
            Ok(_) => json!({
                "operationId": offer.operation_id,
                "generation": offer.generation,
                "claimId": claim_id,
                "step": "completed",
            }),
            Err(reason) => {
                self.log
                    .error(format!("managed Console update failed ({}): {reason}", conn.key));
                json!({
                    "operationId": offer.operation_id,
                    "generation": offer.generation,
                    "claimId": claim_id,
                    "step": "failed",
                    "reason": reason,
                })
            }
        };

        if is_home {
            let cb = self.on_home_state.lock().clone();
            if let Some(cb) = cb {
                cb(false, failed);
            }
        }
        self.in_flight_keys.lock().remove(&conn.key);

        if !permitted.load(Ordering::SeqCst) {
            let mut body = result_body;
            body["leaseId"] = json!(lease_id);
            let _ =
                post_manager_json(client, conn, "result", &body, UPDATE_MANAGER_COMMIT_MS).await;
            return;
        }

        self.pending_results.lock().insert(
            conn.key.clone(),
            PendingResult {
                server_id: server_id.to_string(),
                result_body,
            },
        );
        if let Ok(next_origin) = outcome {
            let cb = self.on_done.lock().clone();
            if let Some(cb) = cb {
                cb(conn.key.clone(), next_origin);
            }
        }
        let cur = self.subscriptions.lock().get(&conn.key).cloned();
        if let Some(cur) = cur {
            cur.flush_notify.notify_waiters();
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn execute_home_offer(
        self: &Arc<Self>,
        client: &reqwest::Client,
        conn: &ManagedConnection,
        server_id: &str,
        from_version: &str,
        offer: &OfferPayload,
        binding: &Value,
        claim_deadline: Instant,
        permitted: &Arc<AtomicBool>,
    ) -> Result<String, &'static str> {
        if self.quitting.load(Ordering::SeqCst) {
            return Err("handoff_aborted");
        }
        if !self.env.packaged {
            return Err("shell_update_required");
        }
        let expected_lock = self
            .supervisor
            .prove_update(conn, from_version)
            .await
            .map_err(|_| "target_changed")?;
        let paths = RuntimePaths::from_root(self.env.runtime_root.clone());
        let node_manifest =
            load_node_runtime_manifest(&self.env).map_err(|_| "shell_update_required")?;
        if read_installed_version(&paths.latest).as_deref() != Some(from_version)
            || !is_managed_node_runtime_valid(&paths, &node_manifest)
        {
            return Err("shell_update_required");
        }
        if Instant::now() >= claim_deadline {
            return Err("handoff_aborted");
        }

        // Claim + downloading progress
        let claim_resp =
            post_manager_json(client, conn, "claim", binding, UPDATE_MANAGER_COMMIT_MS)
                .await
                .map_err(|_| "handoff_aborted")?;
        if claim_resp.get("decision").and_then(Value::as_str) != Some("commit") {
            return Err("handoff_aborted");
        }
        let mut p1 = binding.clone();
        p1["step"] = json!("downloading");
        p1["seq"] = json!(1);
        let _ = post_manager_json(client, conn, "progress", &p1, UPDATE_MANAGER_COMMIT_MS)
            .await
            .map_err(|_| "handoff_aborted")?;

        // Independently resolve release & match offer sha256/size
        let check = check_console_release(from_version, DEFAULT_RELEASE_CHECK_TIMEOUT_MS).await;
        let release = check.release.ok_or("target_changed")?;
        if release.version != offer.target_version
            || release.tarball.size != offer.size
            || release.tarball.sha256 != offer.sha256
        {
            return Err("target_changed");
        }

        let allow_exp = matches!(read_release_tag_override(), ReleaseTagOverride::Tag(_));
        let sup = self.supervisor.clone();
        let conn_clone = conn.clone();
        let client_clone = client.clone();
        let binding_clone = binding.clone();
        let quitting_flag = Arc::new(AtomicBool::new(false));
        let mgr_ref = self.clone();

        install_console_release(
            &paths,
            &release,
            &node_manifest.version,
            allow_exp,
            None,
            Some(move || async move {
                if mgr_ref.quitting.load(Ordering::SeqCst) {
                    return Err("handoff_aborted".into());
                }
                let mut p2 = binding_clone.clone();
                p2["step"] = json!("stopping");
                p2["seq"] = json!(2);
                post_manager_json(
                    &client_clone,
                    &conn_clone,
                    "progress",
                    &p2,
                    UPDATE_MANAGER_STOP_ACK_MS,
                )
                .await
                .map_err(|_| "handoff_aborted".to_string())?;
                sup.stop_for_update(&conn_clone, &expected_lock, || {
                    mgr_ref.quitting.load(Ordering::SeqCst)
                })
                .await
                .map_err(|e| e.to_string())
            }),
            || !self.quitting.load(Ordering::SeqCst) && !quitting_flag.load(Ordering::SeqCst),
        )
        .await
        .map_err(classify_update_failure)?;
        permitted.store(true, Ordering::SeqCst);

        if read_installed_version(&paths.latest).as_deref() != Some(offer.target_version.as_str()) {
            return Err("version_mismatch");
        }

        let next_rt = SidecarRuntime {
            node_path: paths.node_binary(),
            cli_path: paths.latest.join("dist").join("cli.mjs"),
            service_root: paths.latest,
            service_version: offer.target_version.clone(),
        };
        let next_url = self
            .supervisor
            .start_or_adopt(None, Some(next_rt))
            .await
            .map_err(|_| "restart_failed")?;
        let next_origin = origin_from_endpoint(&next_url).ok_or("restart_failed")?;
        let proof = self
            .supervisor
            .managed_browser()
            .await
            .ok_or("target_changed")?;
        if proof.origin != next_origin || proof.token == conn.token {
            return Err("target_changed");
        }
        self.supervisor
            .prove_update(&proof, &offer.target_version)
            .await
            .map_err(|_| "target_changed")?;
        let next_info = read_managed_contract(&next_origin, UPDATE_MANAGER_COMMIT_MS)
            .await
            .map_err(|_| "version_mismatch")?;
        if next_info.server_id != server_id
            || next_info.server_version != offer.target_version
            || !next_info
                .capabilities
                .iter()
                .any(|c| c == CONSOLE_UPDATE_CAPABILITY)
        {
            return Err("version_mismatch");
        }
        Ok(next_origin)
    }

    #[allow(clippy::too_many_arguments)]
    async fn execute_wsl_offer(
        self: &Arc<Self>,
        client: &reqwest::Client,
        conn: &ManagedConnection,
        sub: &Arc<ActiveSubscription>,
        proof_snapshot: u64,
        server_id: &str,
        from_version: &str,
        offer: &OfferPayload,
        binding: &Value,
        claim_deadline: Instant,
        permitted: &Arc<AtomicBool>,
    ) -> Result<String, &'static str> {
        if self.quitting.load(Ordering::SeqCst) || sub.retained.load(Ordering::SeqCst) {
            return Err("handoff_aborted");
        }
        let Some(ref wsl) = self.wsl else {
            return Err("target_changed");
        };
        let Some(wsl_key) = conn.key.strip_prefix("wsl:") else {
            return Err("target_changed");
        };

        let claimed = Arc::new(AtomicBool::new(false));

        let claim_cb = {
            let mgr = self.clone();
            let client = client.clone();
            let conn = conn.clone();
            let sub = sub.clone();
            let binding = binding.clone();
            let server_id = server_id.to_string();
            let from_version = from_version.to_string();
            let op_id = offer.operation_id.clone();
            let gen = offer.generation.clone();
            let claimed = claimed.clone();
            Arc::new(move || {
                let mgr = mgr.clone();
                let client = client.clone();
                let conn = conn.clone();
                let sub = sub.clone();
                let binding = binding.clone();
                let server_id = server_id.clone();
                let from_version = from_version.clone();
                let op_id = op_id.clone();
                let gen = gen.clone();
                let claimed = claimed.clone();
                Box::pin(async move {
                    let check = read_managed_contract(&conn.origin, UPDATE_MANAGER_COMMIT_MS)
                        .await
                        .map_err(|_| "target_changed".to_string())?;
                    if check.server_id != server_id
                        || check.server_version != from_version
                        || !check
                            .capabilities
                            .iter()
                            .any(|c| c == CONSOLE_UPDATE_CAPABILITY)
                    {
                        return Err("target_changed".into());
                    }
                    let authorized = mgr.is_current(&conn.key, &sub)
                        && !sub.retained.load(Ordering::SeqCst)
                        && sub.proof_gen.load(Ordering::SeqCst) == proof_snapshot;
                    if !authorized || claimed.load(Ordering::SeqCst) || Instant::now() >= claim_deadline
                    {
                        return Err("handoff_aborted".into());
                    }
                    let decision =
                        post_manager_json(&client, &conn, "claim", &binding, UPDATE_MANAGER_COMMIT_MS)
                            .await?;
                    if decision.get("decision").and_then(Value::as_str) != Some("commit")
                        || decision.get("operationId").and_then(Value::as_str) != Some(op_id.as_str())
                        || decision.get("generation").and_then(Value::as_str) != Some(gen.as_str())
                    {
                        return Err("handoff_aborted".into());
                    }
                    claimed.store(true, Ordering::SeqCst);
                    let mut p1 = binding.clone();
                    p1["step"] = json!("downloading");
                    p1["seq"] = json!(1);
                    let ack =
                        post_manager_json(&client, &conn, "progress", &p1, UPDATE_MANAGER_COMMIT_MS)
                            .await?;
                    if ack.get("ok").and_then(Value::as_bool) != Some(true)
                        || ack.get("seq").and_then(Value::as_u64) != Some(1)
                    {
                        return Err("handoff_aborted".into());
                    }
                    Ok(())
                }) as crate::core::BoxFuture<Result<(), String>>
            })
        };

        let permit_cb = {
            let mgr = self.clone();
            let client = client.clone();
            let conn = conn.clone();
            let sub = sub.clone();
            let binding = binding.clone();
            let server_id = server_id.to_string();
            let from_version = from_version.to_string();
            let claimed = claimed.clone();
            let permitted = permitted.clone();
            Arc::new(move || {
                let mgr = mgr.clone();
                let client = client.clone();
                let conn = conn.clone();
                let sub = sub.clone();
                let binding = binding.clone();
                let server_id = server_id.clone();
                let from_version = from_version.clone();
                let claimed = claimed.clone();
                let permitted = permitted.clone();
                Box::pin(async move {
                    let check = read_managed_contract(&conn.origin, UPDATE_MANAGER_COMMIT_MS)
                        .await
                        .map_err(|_| "target_changed".to_string())?;
                    if check.server_id != server_id
                        || check.server_version != from_version
                        || !check
                            .capabilities
                            .iter()
                            .any(|c| c == CONSOLE_UPDATE_CAPABILITY)
                    {
                        return Err("target_changed".into());
                    }
                    let authorized = mgr.is_current(&conn.key, &sub)
                        && !sub.retained.load(Ordering::SeqCst)
                        && sub.proof_gen.load(Ordering::SeqCst) == proof_snapshot;
                    if !authorized
                        || !claimed.load(Ordering::SeqCst)
                        || permitted.load(Ordering::SeqCst)
                    {
                        return Err("handoff_aborted".into());
                    }
                    let mut p2 = binding.clone();
                    p2["step"] = json!("stopping");
                    p2["seq"] = json!(2);
                    let ack = post_manager_json(
                        &client,
                        &conn,
                        "progress",
                        &p2,
                        UPDATE_MANAGER_STOP_ACK_MS,
                    )
                    .await?;
                    if ack.get("ok").and_then(Value::as_bool) != Some(true)
                        || ack.get("seq").and_then(Value::as_u64) != Some(2)
                    {
                        return Err("handoff_aborted".into());
                    }
                    permitted.store(true, Ordering::SeqCst);
                    Ok(())
                }) as crate::core::BoxFuture<Result<(), String>>
            })
        };

        let intent = WslUpdateIntent::Delegated(DelegatedWslUpdate {
            connection: conn.clone(),
            server_id: server_id.to_string(),
            from_version: from_version.to_string(),
            target_version: offer.target_version.clone(),
            artifact: Some(DelegatedArtifact {
                size: offer.size,
                sha256: offer.sha256.clone(),
            }),
            claim: claim_cb,
            permit: permit_cb,
        });

        let next_origin = wsl
            .update(wsl_key, intent)
            .await
            .map_err(classify_update_failure)?;
        if !permitted.load(Ordering::SeqCst) {
            return Err("handoff_aborted");
        }
        let next_info = read_managed_contract(&next_origin, UPDATE_MANAGER_COMMIT_MS)
            .await
            .map_err(|_| "version_mismatch")?;
        if next_info.server_id != server_id
            || next_info.server_version != offer.target_version
            || !next_info
                .capabilities
                .iter()
                .any(|c| c == CONSOLE_UPDATE_CAPABILITY)
        {
            return Err("version_mismatch");
        }
        Ok(next_origin)
    }

    async fn try_flush_pending(
        &self,
        client: &reqwest::Client,
        conn: &ManagedConnection,
        server_id: &str,
        lease_id: &str,
        generation: &str,
    ) {
        let entry = self.pending_results.lock().get(&conn.key).cloned();
        let Some(entry) = entry else { return };
        if entry.server_id != server_id {
            return;
        }
        if entry.result_body.get("step").and_then(Value::as_str) == Some("completed")
            && entry.result_body.get("generation").and_then(Value::as_str) == Some(generation)
        {
            return;
        }
        let mut body = entry.result_body.clone();
        body["leaseId"] = json!(lease_id);
        if let Ok(resp) =
            post_manager_json(client, conn, "result", &body, UPDATE_MANAGER_COMMIT_MS).await
        {
            if resp.get("ok").and_then(Value::as_bool) == Some(true)
                || resp.get("stale").and_then(Value::as_bool) == Some(true)
            {
                self.pending_results.lock().remove(&conn.key);
            }
        }
    }

    async fn release_lease(
        &self,
        client: &reqwest::Client,
        conn: &ManagedConnection,
        lease_id: &str,
    ) {
        let _ = client
            .delete(format!("{}{UPDATE_MANAGER_PATH}/lease", conn.origin))
            .header("Authorization", format!("Bearer {}", conn.token))
            .header(UPDATE_MANAGER_OWNER_HEADER, &conn.owner_id)
            .header("Content-Type", "application/json")
            .timeout(Duration::from_millis(UPDATE_MANAGER_COMMIT_MS))
            .body(json!({ "leaseId": lease_id }).to_string())
            .send()
            .await;
    }
}

async fn post_manager_json(
    client: &reqwest::Client,
    conn: &ManagedConnection,
    action: &str,
    body: &Value,
    timeout_ms: u64,
) -> Result<Value, String> {
    let resp = client
        .post(format!("{}{UPDATE_MANAGER_PATH}/{action}", conn.origin))
        .header("Authorization", format!("Bearer {}", conn.token))
        .header(UPDATE_MANAGER_OWNER_HEADER, &conn.owner_id)
        .header("Content-Type", "application/json")
        .timeout(Duration::from_millis(timeout_ms))
        .body(body.to_string())
        .send()
        .await
        .map_err(|_| "handoff_aborted".to_string())?;
    let status = resp.status().as_u16();
    if status == 409 && action == "result" {
        return Ok(json!({ "stale": true }));
    }
    if status != 200 {
        return Err("handoff_aborted".into());
    }
    resp.json::<Value>()
        .await
        .map_err(|_| "handoff_aborted".to_string())
}

fn parse_offer_frame(frame: &str, expected_gen: &str, expected_from: &str) -> Option<OfferPayload> {
    let mut event_name = "";
    let mut data_lines = Vec::new();
    for line in frame.lines() {
        if let Some(ev) = line.strip_prefix("event:") {
            event_name = ev.trim();
        } else if let Some(d) = line.strip_prefix("data:") {
            data_lines.push(d.trim());
        }
    }
    if event_name != "offer" || data_lines.is_empty() {
        return None;
    }
    let val: Value = serde_json::from_str(&data_lines.join("\n")).ok()?;
    let obj = val.as_object()?;
    let generation = obj.get("generation")?.as_str()?;
    let from = obj.get("fromVersion")?.as_str()?;
    if generation != expected_gen || from != expected_from {
        return None;
    }
    let operation_id = obj.get("operationId")?.as_str()?.to_string();
    let target_version = obj.get("targetVersion")?.as_str()?.to_string();
    let remaining_ms = obj.get("remainingMs")?.as_u64()?;
    if remaining_ms == 0 || remaining_ms > UPDATE_MANAGER_CLAIM_MS {
        return None;
    }
    let size = obj.get("size")?.as_u64()?;
    let sha256 = obj.get("sha256")?.as_str()?.to_string();
    if size == 0 || sha256.len() != 64 || !sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(OfferPayload {
        operation_id,
        generation: generation.to_string(),
        target_version,
        remaining_ms,
        size,
        sha256: sha256.to_ascii_lowercase(),
    })
}

fn classify_update_failure(err: String) -> &'static str {
    if err == "wsl_console_busy" || err.contains("manager_busy") {
        "manager_busy"
    } else if err.contains("handoff_aborted") {
        "handoff_aborted"
    } else if err.contains("target_changed") {
        "target_changed"
    } else if err.contains("shell_update_required") {
        "shell_update_required"
    } else if err.contains("version_mismatch") {
        "version_mismatch"
    } else if err.contains("checksum") {
        "checksum_mismatch"
    } else if err.contains("download") {
        "download_failed"
    } else if err.contains("start") {
        "restart_failed"
    } else {
        "install_failed"
    }
}
