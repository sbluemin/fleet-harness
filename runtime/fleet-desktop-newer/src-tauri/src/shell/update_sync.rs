//! Delegated Console update subscription and `replaceHome` orchestration.
//! Ports `runtime/fleet-desktop/src/desktop-update-sync.ts` and `main.ts replaceHome`.

use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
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
    runtime::{
        check_console_release, install_console_release, is_managed_node_runtime_valid,
        load_node_runtime_manifest, read_managed_contract, read_release_tag_override,
        ReleaseTagOverride, RuntimePaths, CONSOLE_UPDATE_CAPABILITY,
        DEFAULT_RELEASE_CHECK_TIMEOUT_MS,
    },
    supervisor::{origin_from_endpoint, SidecarSupervisor, HOME_CONNECTION_KEY},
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

pub type HomeUpdateDoneCallback = Arc<dyn Fn(String) + Send + Sync>;
pub type HomeUpdateStateCallback = Arc<dyn Fn(bool, bool) + Send + Sync>;

pub struct ManagedUpdateSync {
    instance_id: String,
    env: Arc<DesktopEnv>,
    supervisor: Arc<SidecarSupervisor>,
    log: Logger,
    active_conn: Mutex<Option<ManagedConnection>>,
    cancel_current: Mutex<Option<CancellationToken>>,
    pending_result: Mutex<Option<PendingResult>>,
    quitting: AtomicBool,
    in_flight_update: AtomicBool,
    on_done: Mutex<Option<HomeUpdateDoneCallback>>,
    on_state: Mutex<Option<HomeUpdateStateCallback>>,
    flush_notify: Notify,
}

impl ManagedUpdateSync {
    pub fn new(
        env: Arc<DesktopEnv>,
        supervisor: Arc<SidecarSupervisor>,
        log: Logger,
    ) -> Arc<Self> {
        Arc::new(Self {
            instance_id: uuid::Uuid::new_v4().to_string(),
            env,
            supervisor,
            log,
            active_conn: Mutex::new(None),
            cancel_current: Mutex::new(None),
            pending_result: Mutex::new(None),
            quitting: AtomicBool::new(false),
            in_flight_update: AtomicBool::new(false),
            on_done: Mutex::new(None),
            on_state: Mutex::new(None),
            flush_notify: Notify::new(),
        })
    }

    pub fn set_callbacks(
        &self,
        on_done: HomeUpdateDoneCallback,
        on_state: HomeUpdateStateCallback,
    ) {
        *self.on_done.lock() = Some(on_done);
        *self.on_state.lock() = Some(on_state);
    }

    pub fn stop(&self) {
        self.quitting.store(true, Ordering::SeqCst);
        if let Some(tok) = self.cancel_current.lock().take() {
            tok.cancel();
        }
        *self.active_conn.lock() = None;
    }

    /// Syncs the delegated update subscription to the proven home Console (packaged builds only).
    pub fn sync(self: &Arc<Self>, connections: &[ManagedConnection]) {
        if self.quitting.load(Ordering::SeqCst) || !self.env.packaged {
            return;
        }
        let wanted = connections
            .iter()
            .find(|c| c.key == HOME_CONNECTION_KEY && c.access_path == "loopback")
            .cloned();

        let mut current = self.active_conn.lock();
        if *current == wanted {
            return;
        }
        if let Some(tok) = self.cancel_current.lock().take() {
            tok.cancel();
        }
        *current = wanted.clone();
        drop(current);

        if let Some(conn) = wanted {
            let token = CancellationToken::new();
            *self.cancel_current.lock() = Some(token.clone());
            let mgr = self.clone();
            tauri::async_runtime::spawn(async move {
                mgr.run_subscription_loop(conn, token).await;
            });
        }
    }

    async fn run_subscription_loop(
        self: Arc<Self>,
        conn: ManagedConnection,
        cancel: CancellationToken,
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

        while !cancel.is_cancelled() && !self.quitting.load(Ordering::SeqCst) {
            if self.run_single_session(&client, &conn, &cancel).await {
                backoff_ms = 1_000;
            }
            if cancel.is_cancelled() || self.quitting.load(Ordering::SeqCst) {
                break;
            }
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = tokio::time::sleep(Duration::from_millis(backoff_ms)) => {}
            }
            backoff_ms = (backoff_ms * 2).min(UPDATE_MANAGER_LEASE_MS);
        }
    }

    async fn run_single_session(
        self: &Arc<Self>,
        client: &reqwest::Client,
        conn: &ManagedConnection,
        cancel: &CancellationToken,
    ) -> bool {
        let Ok(contract) = read_managed_contract(&conn.origin, UPDATE_MANAGER_COMMIT_MS).await
        else {
            return false;
        };
        if !contract
            .capabilities
            .iter()
            .any(|c| c == CONSOLE_UPDATE_CAPABILITY)
        {
            return false;
        }
        let server_id = contract.server_id.clone();
        let version = contract.server_version.clone();

        let lease_res = post_manager_json(
            client,
            conn,
            "lease",
            &json!({ "v": 1, "role": "home", "instanceId": self.instance_id }),
            UPDATE_MANAGER_COMMIT_MS,
        )
        .await;
        let Ok(lease_json) = lease_res else { return false };
        let (Some(lease_id), Some(generation)) = (
            lease_json.get("leaseId").and_then(Value::as_str).map(ToOwned::to_owned),
            lease_json.get("generation").and_then(Value::as_str).map(ToOwned::to_owned),
        ) else {
            return false;
        };
        if lease_json.get("serverId").and_then(Value::as_str) != Some(server_id.as_str()) {
            return false;
        }

        // Flush any pending completed/failed result from the previous generation.
        self.try_flush_pending(client, conn, &server_id, &lease_id, &generation)
            .await;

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
            return false;
        };
        if resp.status().as_u16() != 200 {
            self.release_lease(client, conn, &lease_id).await;
            return false;
        }

        let mut stream = resp.bytes_stream();
        let mut renew_interval = tokio::time::interval(Duration::from_millis(UPDATE_MANAGER_RENEW_MS));
        renew_interval.tick().await;
        let mut buf = String::new();
        let mut ok_stream = true;

        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = self.flush_notify.notified() => {
                    self.try_flush_pending(client, conn, &server_id, &lease_id, &generation).await;
                }
                _ = renew_interval.tick() => {
                    let renewed = post_manager_json(
                        client,
                        conn,
                        "lease",
                        &json!({ "v": 1, "role": "home", "instanceId": self.instance_id, "leaseId": lease_id }),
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
                            buf.push_str(&String::from_utf8_lossy(&bytes));
                            if buf.len() > 16_384 {
                                buf.clear();
                                ok_stream = false;
                                break;
                            }
                            while let Some(idx) = buf.find("\n\n") {
                                let frame = buf[..idx].to_string();
                                buf.drain(..idx + 2);
                                if let Some(offer) = parse_offer_frame(&frame, &generation, &version) {
                                    let mgr = self.clone();
                                    let c = client.clone();
                                    let connection = conn.clone();
                                    let sid = server_id.clone();
                                    let lid = lease_id.clone();
                                    let ver = version.clone();
                                    tauri::async_runtime::spawn(async move {
                                        mgr.execute_offer(&c, &connection, &sid, &ver, &lid, offer).await;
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
        ok_stream
    }

    async fn execute_offer(
        self: &Arc<Self>,
        client: &reqwest::Client,
        conn: &ManagedConnection,
        server_id: &str,
        from_version: &str,
        lease_id: &str,
        offer: OfferPayload,
    ) {
        if self.in_flight_update.swap(true, Ordering::SeqCst) {
            return;
        }
        if let Some(cb) = self.on_state.lock().clone() {
            cb(true, false);
        }

        let claim_id = uuid::Uuid::new_v4().to_string();
        let binding = json!({
            "operationId": offer.operation_id,
            "generation": offer.generation,
            "claimId": claim_id,
            "leaseId": lease_id,
        });
        let claim_deadline = Instant::now() + Duration::from_millis(offer.remaining_ms);
        let mut permitted = false;

        let outcome: Result<String, &'static str> = async {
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
            let node_manifest = load_node_runtime_manifest(&self.env).map_err(|_| "shell_update_required")?;
            if read_installed_version(&paths.latest).as_deref() != Some(from_version)
                || !is_managed_node_runtime_valid(&paths, &node_manifest)
            {
                return Err("shell_update_required");
            }
            if Instant::now() >= claim_deadline {
                return Err("handoff_aborted");
            }

            // Claim + downloading progress
            let claim_resp = post_manager_json(client, conn, "claim", &binding, UPDATE_MANAGER_COMMIT_MS)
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
                    post_manager_json(&client_clone, &conn_clone, "progress", &p2, UPDATE_MANAGER_STOP_ACK_MS)
                        .await
                        .map_err(|_| "handoff_aborted".to_string())?;
                    sup.stop_for_update(&conn_clone, &expected_lock, || mgr_ref.quitting.load(Ordering::SeqCst))
                        .await
                        .map_err(|e| e.to_string())
                }),
                || !self.quitting.load(Ordering::SeqCst) && !quitting_flag.load(Ordering::SeqCst),
            )
            .await
            .map_err(classify_update_failure)?;
            permitted = true;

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
            let proof = self.supervisor.managed_browser().await.ok_or("target_changed")?;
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
            if next_info.server_id != server_id || next_info.server_version != offer.target_version {
                return Err("version_mismatch");
            }
            Ok(next_origin)
        }
        .await;

        let failed = outcome.is_err();
        let result_body = match &outcome {
            Ok(_) => json!({
                "operationId": offer.operation_id,
                "generation": offer.generation,
                "claimId": claim_id,
                "step": "completed",
            }),
            Err(reason) => {
                self.log.error(format!("managed Console update failed: {reason}"));
                json!({
                    "operationId": offer.operation_id,
                    "generation": offer.generation,
                    "claimId": claim_id,
                    "step": "failed",
                    "reason": reason,
                })
            }
        };

        if let Some(cb) = self.on_state.lock().clone() {
            cb(false, failed);
        }
        self.in_flight_update.store(false, Ordering::SeqCst);

        if !permitted {
            let mut body = result_body;
            body["leaseId"] = json!(lease_id);
            let _ = post_manager_json(client, conn, "result", &body, UPDATE_MANAGER_COMMIT_MS).await;
            return;
        }

        *self.pending_result.lock() = Some(PendingResult {
            server_id: server_id.to_string(),
            result_body,
        });
        if let Ok(next_origin) = outcome {
            if let Some(cb) = self.on_done.lock().clone() {
                cb(next_origin);
            }
        }
        self.flush_notify.notify_waiters();
    }

    async fn try_flush_pending(
        &self,
        client: &reqwest::Client,
        conn: &ManagedConnection,
        server_id: &str,
        lease_id: &str,
        generation: &str,
    ) {
        let entry = self.pending_result.lock().clone();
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
        if let Ok(resp) = post_manager_json(client, conn, "result", &body, UPDATE_MANAGER_COMMIT_MS).await {
            if resp.get("ok").and_then(Value::as_bool) == Some(true)
                || resp.get("stale").and_then(Value::as_bool) == Some(true)
            {
                *self.pending_result.lock() = None;
            }
        }
    }

    async fn release_lease(&self, client: &reqwest::Client, conn: &ManagedConnection, lease_id: &str) {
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
    if err.contains("handoff_aborted") {
        "handoff_aborted"
    } else if err.contains("target_changed") {
        "target_changed"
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
