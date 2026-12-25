//! Remote server join executor, strict `fleet://join?code=…` access link parser,
//! pre-approval plain TLS fingerprint verification, per-server serial join queue,
//! rate budget, and external OS link coordinator.
//! Mirrors `runtime/fleet-desktop/src/connection-join.ts` and `runtime/fleet-protocol/remote/index.ts`.

use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use bytes::Bytes;
use http::{header::HeaderValue, Method, Request};
use http_body_util::{BodyExt, Full};
use parking_lot::Mutex;
use serde_json::{json, Value};
use tokio::sync::Mutex as AsyncMutex;
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::core::{
    bridge::{Bridge, BridgeError, To},
    log::Logger,
    ports::Dialogs,
    types::RemoteApprovalPrompt,
};

use super::{
    device_storage::DeviceStorage,
    registry::{
        canonical_origin_string, is_valid_connection_id, is_valid_fingerprint,
        normalize_fingerprint, pin_hostname, sanitize_access_label, ConnectionRegistry,
        RegisteredConnection, MAX_CONNECTION_LABEL_LENGTH,
    },
    relay::{desktop_user_agent, ConnectionRelay},
    socket_relay::ConnectionSocketRelay,
    tls::{read_presented_fingerprint, send_single_pinned, UpstreamError},
};

pub const MAX_ACCESS_LINK_LENGTH: usize = 4096;
pub const MAX_PENDING_EXTERNAL_LINKS: usize = 4;

const JOIN_PATH: &str = "/api/v1/join";
const ACCESS_LINKS_SELF_CHECK_PATH: &str = "/api/v1/access-links";
const DEFAULT_JOIN_TIMEOUT: Duration = Duration::from_secs(10);
const SELF_CHECK_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_JOIN_BODY_BYTES: usize = 64 * 1024;
const JOIN_BUDGET_CAPACITY: f64 = 3.0;
const JOIN_BUDGET_REFILL_PER_SEC: f64 = 12.0 / 60.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JoinCause {
    Open,
    SessionLost,
    Reopen,
}

impl JoinCause {
    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "open" => Some(Self::Open),
            "session-lost" => Some(Self::SessionLost),
            "reopen" => Some(Self::Reopen),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::SessionLost => "session-lost",
            Self::Reopen => "reopen",
        }
    }
}

#[derive(Debug, Clone)]
pub struct ValidatedAccessLink {
    pub origin: String,
    pub hostname: String,
    pub port: u16,
    pub label: String,
    pub token: String,
    pub fingerprint: String,
}

/// Strict parser for `fleet://join?code=<base64url>` matching `runtime/fleet-protocol/remote/index.ts`.
pub fn parse_access_link(input: &str) -> Result<ValidatedAccessLink, &'static str> {
    let candidate = input.trim();
    if candidate.is_empty() || candidate.encode_utf16().count() > MAX_ACCESS_LINK_LENGTH {
        return Err("pairing_target_invalid");
    }
    if candidate
        .chars()
        .any(|c| (c as u32) <= 0x1f || (c as u32) == 0x7f || c.is_whitespace())
    {
        return Err("pairing_target_invalid");
    }

    let parsed = Url::parse(candidate).map_err(|_| "pairing_target_invalid")?;
    if parsed.scheme() != "fleet"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.fragment().is_some()
        || parsed.host_str() != Some("join")
        || parsed.port().is_some()
        || (!parsed.path().is_empty() && parsed.path() != "/")
    {
        return Err("pairing_target_invalid");
    }

    // Wait: exact path check — `fleet://join?code=...` has empty path (`""`), not `/`.
    if !parsed.path().is_empty() {
        return Err("pairing_target_invalid");
    }

    let pairs: Vec<(String, String)> = parsed
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    if pairs.len() != 1 || pairs[0].0 != "code" {
        return Err("pairing_target_invalid");
    }
    let code = &pairs[0].1;
    let decoded = decode_base64url_strict(code).ok_or("pairing_target_invalid")?;
    let text = String::from_utf8(decoded).map_err(|_| "pairing_target_invalid")?;
    let val: Value = serde_json::from_str(&text).map_err(|_| "pairing_target_invalid")?;
    let obj = val.as_object().ok_or("pairing_target_invalid")?;
    if obj.len() != 5 {
        return Err("pairing_target_invalid");
    }
    for key in ["v", "endpoint", "token", "fingerprint", "label"] {
        if !obj.contains_key(key) {
            return Err("pairing_target_invalid");
        }
    }
    if obj.get("v").and_then(Value::as_i64) != Some(1) {
        return Err("pairing_target_invalid");
    }
    let endpoint_raw = obj
        .get("endpoint")
        .and_then(Value::as_str)
        .ok_or("pairing_target_invalid")?;
    let token = obj
        .get("token")
        .and_then(Value::as_str)
        .ok_or("pairing_target_invalid")?;
    let fp_raw = obj
        .get("fingerprint")
        .and_then(Value::as_str)
        .ok_or("pairing_target_invalid")?;
    let label_raw = obj
        .get("label")
        .and_then(Value::as_str)
        .ok_or("pairing_target_invalid")?;

    let ep = Url::parse(endpoint_raw).map_err(|_| "pairing_target_invalid")?;
    if ep.scheme() != "https"
        || !ep.username().is_empty()
        || ep.password().is_some()
        || ep.query().is_some()
        || ep.fragment().is_some()
        || (ep.path() != "/" && !ep.path().is_empty())
    {
        return Err("pairing_target_invalid");
    }
    let ep_host = ep.host_str().filter(|h| !h.is_empty()).ok_or("pairing_target_invalid")?;
    let port = ep.port_or_known_default().ok_or("pairing_target_invalid")?;
    if port == 0 {
        return Err("pairing_target_invalid");
    }
    let origin = canonical_origin_string(&ep).ok_or("pairing_target_invalid")?;

    if token.len() < 16
        || token.len() > 512
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return Err("pairing_target_invalid");
    }
    let fingerprint = normalize_fingerprint(fp_raw);
    if !is_valid_fingerprint(&fingerprint) {
        return Err("pairing_target_invalid");
    }
    let label = sanitize_access_label(label_raw);
    if label.is_empty() {
        return Err("pairing_target_invalid");
    }

    Ok(ValidatedAccessLink {
        origin,
        hostname: pin_hostname(ep_host),
        port,
        label,
        token: token.to_owned(),
        fingerprint,
    })
}

fn decode_base64url_strict(code: &str) -> Option<Vec<u8>> {
    if code.is_empty()
        || code.len() % 4 == 1
        || !code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return None;
    }
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(code)
        .ok()
}

pub type OnJoinedHook = Arc<dyn Fn(String, &'static str) -> crate::core::BoxFuture<()> + Send + Sync>;
pub type OnBeforeForgetHook = Arc<dyn Fn(RegisteredConnection, Option<String>) + Send + Sync>;

struct BucketState {
    tokens: f64,
    last_refill: Instant,
}

pub struct ConnectionJoinExecutor {
    registry: Arc<ConnectionRegistry>,
    relay: Arc<ConnectionRelay>,
    socket_relay: Arc<ConnectionSocketRelay>,
    storage: Arc<DeviceStorage>,
    dialogs: Arc<dyn Dialogs>,
    bridge: Arc<Bridge>,
    log: Logger,
    device_name: String,
    user_agent: String,
    server_queues: Mutex<HashMap<String, Arc<AsyncMutex<()>>>>,
    active_join_abort: Mutex<HashMap<String, CancellationToken>>,
    join_buckets: Mutex<HashMap<String, BucketState>>,
    on_joined: Mutex<Option<OnJoinedHook>>,
    on_before_forget: Mutex<Option<OnBeforeForgetHook>>,
}

impl ConnectionJoinExecutor {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        registry: Arc<ConnectionRegistry>,
        relay: Arc<ConnectionRelay>,
        socket_relay: Arc<ConnectionSocketRelay>,
        storage: Arc<DeviceStorage>,
        dialogs: Arc<dyn Dialogs>,
        bridge: Arc<Bridge>,
        log: Logger,
    ) -> Arc<Self> {
        Arc::new(Self {
            registry,
            relay,
            socket_relay,
            storage,
            dialogs,
            bridge,
            log,
            device_name: local_hostname(),
            user_agent: desktop_user_agent(),
            server_queues: Mutex::new(HashMap::new()),
            active_join_abort: Mutex::new(HashMap::new()),
            join_buckets: Mutex::new(HashMap::new()),
            on_joined: Mutex::new(None),
            on_before_forget: Mutex::new(None),
        })
    }

    pub fn set_hooks(&self, on_joined: OnJoinedHook, on_before_forget: OnBeforeForgetHook) {
        *self.on_joined.lock() = Some(on_joined);
        *self.on_before_forget.lock() = Some(on_before_forget);
    }

    fn server_queue(&self, server_key: &str) -> Arc<AsyncMutex<()>> {
        let mut queues = self.server_queues.lock();
        queues
            .entry(server_key.to_owned())
            .or_insert_with(|| Arc::new(AsyncMutex::new(())))
            .clone()
    }

    fn abort_in_flight_join(&self, server_key: Option<&str>) {
        let Some(key) = server_key else { return };
        if let Some(tok) = self.active_join_abort.lock().get(key) {
            tok.cancel();
        }
    }

    fn consume_join_budget(&self, server_key: &str) -> Result<(), u64> {
        let now = Instant::now();
        let mut buckets = self.join_buckets.lock();
        buckets.retain(|_, st| {
            let elapsed = now.saturating_duration_since(st.last_refill).as_secs_f64();
            st.tokens + elapsed * JOIN_BUDGET_REFILL_PER_SEC < JOIN_BUDGET_CAPACITY
        });
        let st = buckets.entry(server_key.to_owned()).or_insert(BucketState {
            tokens: JOIN_BUDGET_CAPACITY,
            last_refill: now,
        });
        let elapsed = now.saturating_duration_since(st.last_refill).as_secs_f64();
        st.tokens = (st.tokens + elapsed * JOIN_BUDGET_REFILL_PER_SEC).min(JOIN_BUDGET_CAPACITY);
        st.last_refill = now;
        if st.tokens < 1.0 {
            let missing = 1.0 - st.tokens;
            let wait_ms = ((missing / JOIN_BUDGET_REFILL_PER_SEC) * 1000.0).ceil() as u64;
            return Err(wait_ms.max(1000));
        }
        st.tokens -= 1.0;
        Ok(())
    }

    fn teardown_connection(&self, id: &str) {
        self.relay.cancel_connection(id, None);
        self.socket_relay.close_for_connection(id);
    }

    async fn is_self_origin(&self, target_origin: &str, target_fp: &str) -> bool {
        let Some(home_origin) = self.registry.home_origin() else {
            return false;
        };
        if target_origin == home_origin {
            return true;
        }
        let target_norm = normalize_fingerprint(target_fp);
        let Ok(parsed_home) = Url::parse(&home_origin) else {
            return false;
        };
        let host_header = match parsed_home.port() {
            Some(p) => format!("{}:{p}", parsed_home.host_str().unwrap_or_default()),
            None => parsed_home.host_str().unwrap_or_default().to_owned(),
        };
        let Ok(req) = Request::builder()
            .method(Method::GET)
            .uri(ACCESS_LINKS_SELF_CHECK_PATH)
            .header(http::header::HOST, host_header)
            .header(http::header::ORIGIN, &home_origin)
            .header(http::header::ACCEPT, "application/json")
            .body(Full::new(Bytes::new()))
        else {
            return false;
        };
        let Ok(Ok(res)) =
            tokio::time::timeout(SELF_CHECK_TIMEOUT, send_single_pinned(&home_origin, None, req))
                .await
        else {
            return false;
        };
        if !res.status().is_success() {
            return false;
        }
        let Ok(Some(body)) = tokio::time::timeout(
            SELF_CHECK_TIMEOUT,
            read_body_capped(res.into_body(), MAX_JOIN_BODY_BYTES),
        )
        .await
        else {
            return false;
        };
        let Ok(Value::Object(map)) = serde_json::from_slice::<Value>(&body) else {
            return false;
        };
        if let Some(fp) = map.get("fingerprint").and_then(Value::as_str) {
            if !fp.is_empty() && normalize_fingerprint(fp) == target_norm {
                return true;
            }
        }
        if let Some(listener) = map.get("listener").and_then(Value::as_object) {
            if listener.get("origin").and_then(Value::as_str) == Some(target_origin) {
                return true;
            }
        }
        false
    }

    pub async fn join(&self, id: &str, cause: JoinCause) -> Value {
        let Some(initial) = self.registry.get(id) else {
            return json!({ "kind": "unreachable", "retryAfterMs": Value::Null });
        };
        if !initial.approved {
            return json!({ "kind": "pairing-needed" });
        }
        if !initial.requires_join {
            return json!({ "kind": "joined", "access": "full" });
        }
        let (Some(server_key), Some(_)) = (initial.origin.clone(), initial.fingerprint.as_ref()) else {
            return json!({ "kind": "pairing-needed" });
        };

        let queue = self.server_queue(&server_key);
        let _queue_guard = queue.lock().await;

        let Some(current) = self.registry.get(id) else {
            return json!({ "kind": "unreachable", "retryAfterMs": Value::Null });
        };
        let (Some(origin), Some(fingerprint)) =
            (current.origin.clone(), current.fingerprint.clone())
        else {
            return json!({ "kind": "pairing-needed" });
        };
        if !current.approved {
            return json!({ "kind": "pairing-needed" });
        }

        // While closed, only `reopen` may contact the server.
        if current.closed && cause != JoinCause::Reopen {
            return json!({ "kind": "ended", "reason": "closed" });
        }

        if let Err(retry_ms) = self.consume_join_budget(&server_key) {
            self.log.info(format!(
                "connection-join budget exhausted id={id} cause={}",
                cause.as_str()
            ));
            return json!({ "kind": "unreachable", "retryAfterMs": retry_ms });
        }

        let creds = self.registry.snapshot_request_credentials(id);
        let body = if self.device_name.is_empty() {
            "{}".to_owned()
        } else {
            json!({ "device": self.device_name }).to_string()
        };

        let attempt_abort = CancellationToken::new();
        self.active_join_abort
            .lock()
            .insert(server_key.clone(), attempt_abort.clone());

        let resp_res = self
            .send_join_post(
                &origin,
                &fingerprint,
                creds.as_ref().and_then(|c| c.cookie_header.as_deref()),
                body,
                &attempt_abort,
            )
            .await;

        {
            let mut active = self.active_join_abort.lock();
            if active
                .get(&server_key)
                .is_some_and(|t| t.is_cancelled() == attempt_abort.is_cancelled())
            {
                active.remove(&server_key);
            }
        }

        let (status, set_cookies, retry_after, body_bytes) = match resp_res {
            Ok(v) => v,
            Err(UpstreamError::PinMismatch) => {
                self.log
                    .info(format!("connection-join pin mismatch id={id}"));
                return json!({ "kind": "pairing-needed" });
            }
            Err(_) => {
                return json!({ "kind": "unreachable", "retryAfterMs": Value::Null });
            }
        };

        let payload = serde_json::from_slice::<Value>(&body_bytes)
            .ok()
            .and_then(|v| v.as_object().cloned());

        if (200..300).contains(&status) {
            let (committed, closed) = self
                .registry
                .commit_join_cookies(
                    id,
                    &set_cookies,
                    cause != JoinCause::Reopen,
                    cause == JoinCause::Reopen,
                )
                .await;
            if !committed {
                return if closed {
                    json!({ "kind": "ended", "reason": "closed" })
                } else {
                    json!({ "kind": "unreachable", "retryAfterMs": Value::Null })
                };
            }
            let access = match payload.as_ref().and_then(|p| p.get("access")).and_then(Value::as_str) {
                Some("full") => Value::String("full".into()),
                Some("monitoring") => Value::String("monitoring".into()),
                _ => Value::Null,
            };
            let hook = self.on_joined.lock().clone();
            if let Some(hook) = hook {
                hook(id.to_owned(), cause.as_str()).await;
                match self.registry.get(id) {
                    None => return json!({ "kind": "unreachable", "retryAfterMs": Value::Null }),
                    Some(latest) if latest.closed => {
                        return json!({ "kind": "ended", "reason": "closed" });
                    }
                    _ => {}
                }
            }
            return json!({ "kind": "joined", "access": access });
        }

        if status == 401 {
            let reason = payload
                .as_ref()
                .and_then(|p| p.get("reason"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if let Some(reason) = reason {
                self.registry.mark_closed(id);
                self.teardown_connection(id);
                return json!({ "kind": "ended", "reason": reason });
            }
            if !set_cookies.is_empty() {
                let _ = self
                    .registry
                    .commit_join_cookies(id, &set_cookies, false, false)
                    .await;
            }
            return json!({ "kind": "pairing-needed" });
        }

        if status == 403 {
            return json!({ "kind": "pairing-needed" });
        }

        if status == 409 {
            let err_code = payload
                .as_ref()
                .and_then(|p| p.get("error"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("conflict");
            return json!({ "kind": "ended", "reason": err_code });
        }

        if status == 429 || status == 503 {
            let retry_ms = retry_after
                .as_deref()
                .and_then(parse_retry_after_ms);
            return json!({ "kind": "unreachable", "retryAfterMs": retry_ms });
        }

        json!({ "kind": "unreachable", "retryAfterMs": Value::Null })
    }

    pub async fn add(&self, access_link: &str) -> Value {
        let link = match parse_access_link(access_link) {
            Ok(l) => l,
            Err(reason) => return json!({ "ok": false, "reason": reason }),
        };

        let existing_by_origin = self.registry.find_by_origin(&link.origin);
        if let Some(ref existing) = existing_by_origin {
            if !existing.requires_join || existing.kind == "home" {
                return json!({ "ok": false, "reason": "remote_host_is_self" });
            }
        }
        if self.is_self_origin(&link.origin, &link.fingerprint).await {
            return json!({ "ok": false, "reason": "remote_host_is_self" });
        }

        // 1. Plain TLS fingerprint check BEFORE user approval (zero HTTP bytes sent!).
        match read_presented_fingerprint(&link.hostname, link.port, DEFAULT_JOIN_TIMEOUT).await {
            None => return json!({ "ok": false, "reason": "unreachable" }),
            Some(presented) if presented != link.fingerprint => {
                return json!({ "ok": false, "reason": "pin_mismatch" });
            }
            Some(_) => {}
        }

        // 2. Native approval dialog. Zero HTTP bytes sent until the user clicks Connect.
        let repairing = existing_by_origin.is_some();
        let prompt = RemoteApprovalPrompt {
            label: existing_by_origin
                .as_ref()
                .map(|e| e.label.clone())
                .unwrap_or_else(|| link.label.clone()),
            hostname: link.hostname.clone(),
            port: link.port,
            fingerprint: link.fingerprint.clone(),
            repairing,
        };
        if !self.dialogs.confirm_remote(prompt).await {
            return json!({ "ok": false, "reason": "approval_canceled" });
        }

        // 3. Approved: enqueue tokenized POST /api/v1/join on the server's serial queue.
        self.abort_in_flight_join(Some(&link.origin));
        let queue = self.server_queue(&link.origin);
        let _queue_guard = queue.lock().await;

        let latest_existing = self.registry.find_by_origin(&link.origin);
        let same_identity_repair = latest_existing.as_ref().is_some_and(|e| {
            e.fingerprint
                .as_deref()
                .is_some_and(|fp| normalize_fingerprint(fp) == link.fingerprint)
        });
        let repair_cookie = if same_identity_repair {
            latest_existing
                .as_ref()
                .and_then(|e| self.registry.snapshot_request_credentials(&e.id))
                .and_then(|c| c.cookie_header)
        } else {
            None
        };

        let body = if self.device_name.is_empty() {
            json!({ "token": link.token }).to_string()
        } else {
            json!({ "token": link.token, "device": self.device_name }).to_string()
        };

        let attempt_abort = CancellationToken::new();
        self.active_join_abort
            .lock()
            .insert(link.origin.clone(), attempt_abort.clone());

        let resp_res = self
            .send_join_post(
                &link.origin,
                &link.fingerprint,
                repair_cookie.as_deref(),
                body,
                &attempt_abort,
            )
            .await;

        self.active_join_abort.lock().remove(&link.origin);

        let (status, set_cookies, retry_after, body_bytes) = match resp_res {
            Ok(v) => v,
            Err(UpstreamError::PinMismatch) => {
                return json!({ "ok": false, "reason": "pin_mismatch" });
            }
            Err(_) => {
                return json!({ "ok": false, "reason": "unreachable" });
            }
        };

        let payload = serde_json::from_slice::<Value>(&body_bytes)
            .ok()
            .and_then(|v| v.as_object().cloned());

        if status == 401 {
            return json!({ "ok": false, "reason": "remote_link_rejected" });
        }
        if status == 403 {
            return json!({ "ok": false, "reason": "host_mismatch" });
        }
        if status == 409 {
            if payload.as_ref().and_then(|p| p.get("error")).and_then(Value::as_str)
                == Some("paired_device_limit")
            {
                return json!({ "ok": false, "reason": "paired_device_limit" });
            }
            return json!({ "ok": false, "reason": "unreachable" });
        }
        if status == 429 {
            return match retry_after.as_deref().and_then(parse_retry_after_ms) {
                Some(ms) => json!({ "ok": false, "reason": "too_many_attempts", "retryAfterMs": ms }),
                None => json!({ "ok": false, "reason": "too_many_attempts" }),
            };
        }
        if status == 503 {
            return match retry_after.as_deref().and_then(parse_retry_after_ms) {
                Some(ms) => json!({ "ok": false, "reason": "busy", "retryAfterMs": ms }),
                None => json!({ "ok": false, "reason": "busy" }),
            };
        }
        if !(200..300).contains(&status) {
            return json!({ "ok": false, "reason": "unreachable" });
        }

        let valid_access = matches!(
            payload.as_ref().and_then(|p| p.get("access")).and_then(Value::as_str),
            Some("full" | "monitoring")
        );
        if !valid_access {
            return json!({ "ok": false, "reason": "unreachable" });
        }

        let committed = self
            .registry
            .commit_remote_pairing(
                &link.origin,
                &link.hostname,
                link.port,
                &link.fingerprint,
                &link.label,
                &set_cookies,
                true,
            )
            .await;

        let (connection, was_repaired) = match committed {
            Ok(pair) => pair,
            Err(reason) => return json!({ "ok": false, "reason": reason }),
        };

        self.relay.cancel_connection(&connection.id, None);
        let hook = self.on_joined.lock().clone();
        if let Some(hook) = hook {
            hook(connection.id.clone(), "add").await;
        }

        if was_repaired {
            json!({ "ok": true, "id": connection.id, "repaired": true })
        } else {
            json!({ "ok": true, "id": connection.id })
        }
    }

    pub fn rename(&self, id: &str, label: &str) -> Result<Value, BridgeError> {
        self.registry
            .rename(id, label)
            .ok_or(BridgeError::InvalidArgs)?;
        Ok(json!({ "ok": true }))
    }

    pub fn set_closed(&self, id: &str, closed: bool) -> Result<Value, BridgeError> {
        if !closed {
            return Err(BridgeError::InvalidArgs);
        }
        let existing = self.registry.get(id).ok_or(BridgeError::InvalidArgs)?;
        if !existing.requires_join {
            return Err(BridgeError::InvalidArgs);
        }
        self.registry.mark_closed(id);
        self.teardown_connection(id);
        Ok(json!({ "ok": true }))
    }

    pub fn forget(&self, id: &str) -> Result<Value, BridgeError> {
        let existing = self.registry.get(id).ok_or(BridgeError::InvalidArgs)?;
        if existing.kind == "home" || existing.managed_key.is_some() {
            return Err(BridgeError::InvalidArgs);
        }
        self.abort_in_flight_join(existing.origin.as_deref());
        let forget_cookie = if existing.requires_join && !existing.closed {
            self.registry
                .snapshot_request_credentials(id)
                .and_then(|c| c.cookie_header)
        } else {
            None
        };
        if let Some(hook) = self.on_before_forget.lock().clone() {
            hook(existing, forget_cookie);
        }
        if self.registry.forget(id).is_none() {
            return Err(BridgeError::InvalidArgs);
        }
        self.teardown_connection(id);
        let prefix = format!("c:{id}:");
        self.storage.remove_prefix(&prefix);
        self.bridge.emit(
            "shell.storagePrefixRemoved",
            json!({ "prefix": prefix }),
            To::Audience,
        );
        Ok(json!({ "ok": true }))
    }

    async fn send_join_post(
        &self,
        origin: &str,
        fingerprint: &str,
        cookie_header: Option<&str>,
        body: String,
        abort: &CancellationToken,
    ) -> Result<(u16, Vec<String>, Option<String>, Bytes), UpstreamError> {
        let parsed = Url::parse(origin).map_err(|_| UpstreamError::InvalidOrigin)?;
        let host_header = match parsed.port() {
            Some(p) => format!("{}:{p}", parsed.host_str().unwrap_or_default()),
            None => parsed.host_str().unwrap_or_default().to_owned(),
        };
        let mut builder = Request::builder()
            .method(Method::POST)
            .uri(JOIN_PATH)
            .header(http::header::HOST, host_header)
            .header(http::header::ORIGIN, origin)
            .header(http::header::CONTENT_TYPE, "application/json")
            .header(http::header::USER_AGENT, &self.user_agent);
        if let Some(cookie) = cookie_header {
            if let Ok(v) = HeaderValue::from_str(cookie) {
                builder = builder.header(http::header::COOKIE, v);
            }
        }
        let req = builder
            .body(Full::new(Bytes::from(body)))
            .map_err(|e| UpstreamError::Http(e.to_string()))?;

        let send_fut = send_single_pinned(origin, Some(fingerprint), req);
        let response = tokio::select! {
            biased;
            _ = abort.cancelled() => return Err(UpstreamError::Aborted),
            res = tokio::time::timeout(DEFAULT_JOIN_TIMEOUT, send_fut) => {
                match res {
                    Ok(Ok(r)) => r,
                    Ok(Err(e)) => return Err(e),
                    Err(_) => return Err(UpstreamError::Connect("join_timeout".into())),
                }
            }
        };

        let status = response.status().as_u16();
        let set_cookies: Vec<String> = response
            .headers()
            .get_all(http::header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok().map(ToOwned::to_owned))
            .collect();
        let retry_after = response
            .headers()
            .get(http::header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok())
            .map(ToOwned::to_owned);

        let body_bytes = tokio::select! {
            biased;
            _ = abort.cancelled() => return Err(UpstreamError::Aborted),
            res = tokio::time::timeout(DEFAULT_JOIN_TIMEOUT, read_body_capped(response.into_body(), MAX_JOIN_BODY_BYTES)) => {
                res.ok().flatten().unwrap_or_default()
            }
        };

        Ok((status, set_cookies, retry_after, body_bytes))
    }
}

/// Queues OS-delivered `fleet://join?code=…` links (up to 4, dedup moves to back) until
/// the main screen document is ready, then runs each through `join_executor.add` and emits `connections.externalAdd`.
pub struct ExternalLinkCoordinator {
    executor: Arc<ConnectionJoinExecutor>,
    bridge: Arc<Bridge>,
    log: Logger,
    state: Mutex<ExternalLinkState>,
}

struct ExternalLinkState {
    ready: bool,
    pending_links: Vec<String>,
    pending_result: Option<Value>,
}

impl ExternalLinkCoordinator {
    pub fn new(
        executor: Arc<ConnectionJoinExecutor>,
        bridge: Arc<Bridge>,
        log: Logger,
    ) -> Arc<Self> {
        Arc::new(Self {
            executor,
            bridge,
            log,
            state: Mutex::new(ExternalLinkState {
                ready: false,
                pending_links: Vec::new(),
                pending_result: None,
            }),
        })
    }

    pub fn enqueue(self: &Arc<Self>, access_link: String) {
        if access_link.trim().is_empty() {
            return;
        }
        let process_now = {
            let mut st = self.state.lock();
            if !st.ready {
                if let Some(idx) = st.pending_links.iter().position(|s| s == &access_link) {
                    st.pending_links.remove(idx);
                    st.pending_links.push(access_link);
                    return;
                }
                let mut dropped = 0usize;
                while st.pending_links.len() >= MAX_PENDING_EXTERNAL_LINKS {
                    st.pending_links.remove(0);
                    dropped += 1;
                }
                st.pending_links.push(access_link);
                if dropped > 0 {
                    self.log.info(format!(
                        "external access link pending queue overflow: dropped={dropped}"
                    ));
                }
                return;
            }
            true
        };
        if process_now {
            self.spawn_link(access_link);
        }
    }

    pub fn mark_ready(self: &Arc<Self>) {
        let (pending_result, links) = {
            let mut st = self.state.lock();
            if st.ready {
                return;
            }
            st.ready = true;
            (st.pending_result.take(), std::mem::take(&mut st.pending_links))
        };
        if let Some(res) = pending_result {
            self.bridge
                .emit("connections.externalAdd", res, To::Audience);
        }
        for link in links {
            self.spawn_link(link);
        }
    }

    pub fn mark_not_ready(&self) {
        self.state.lock().ready = false;
    }

    fn spawn_link(self: &Arc<Self>, access_link: String) {
        let this = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let outcome = this.executor.add(&access_link).await;
            let public_result = to_public_add_result(&outcome);
            let emit_now = {
                let mut st = this.state.lock();
                if !st.ready {
                    st.pending_result = Some(public_result.clone());
                    false
                } else {
                    true
                }
            };
            if emit_now {
                this.bridge
                    .emit("connections.externalAdd", public_result, To::Audience);
            }
        });
    }
}

fn to_public_add_result(raw: &Value) -> Value {
    if raw.get("ok").and_then(Value::as_bool) == Some(true) {
        return json!({
            "ok": true,
            "id": raw.get("id").and_then(Value::as_str).unwrap_or_default(),
        });
    }
    let reason = raw
        .get("reason")
        .and_then(Value::as_str)
        .unwrap_or("unreachable");
    if let Some(ms) = raw.get("retryAfterMs").and_then(Value::as_u64) {
        json!({ "ok": false, "reason": reason, "retryAfterMs": ms })
    } else {
        json!({ "ok": false, "reason": reason })
    }
}

fn parse_retry_after_ms(raw: &str) -> Option<u64> {
    let trimmed = raw.trim();
    if !trimmed.is_empty() && trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return trimmed.parse::<u64>().ok().map(|s| s.saturating_mul(1000));
    }
    let dt = chrono::DateTime::parse_from_rfc2822(trimmed).ok()?;
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let diff = dt.timestamp_millis() - now_ms;
    Some(diff.max(0) as u64)
}

async fn read_body_capped(mut body: hyper::body::Incoming, max_bytes: usize) -> Option<Bytes> {
    let mut buf = bytes::BytesMut::new();
    let mut overflowed = false;
    while let Some(frame) = body.frame().await {
        let Ok(frame) = frame else { return None };
        if let Ok(data) = frame.into_data() {
            if !overflowed {
                if buf.len().saturating_add(data.len()) > max_bytes {
                    overflowed = true;
                    buf.clear();
                } else {
                    buf.extend_from_slice(&data);
                }
            }
        }
    }
    Some(if overflowed { Bytes::new() } else { buf.freeze() })
}

#[cfg(unix)]
fn local_hostname() -> String {
    let mut buf = [0u8; 256];
    let rc = unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) };
    if rc != 0 {
        return String::new();
    }
    let len = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..len]).trim().to_owned()
}

#[cfg(windows)]
fn local_hostname() -> String {
    use windows::{
        core::PWSTR,
        Win32::System::SystemInformation::{ComputerNameDnsHostname, GetComputerNameExW},
    };

    let mut len: u32 = 256;
    let mut buf = vec![0u16; len as usize];
    let ok = unsafe {
        GetComputerNameExW(
            ComputerNameDnsHostname,
            Some(PWSTR(buf.as_mut_ptr())),
            &mut len,
        )
        .is_ok()
    };
    if ok {
        let name = String::from_utf16_lossy(&buf[..len as usize]).trim().to_owned();
        if !name.is_empty() {
            return name;
        }
    }
    std::env::var("COMPUTERNAME")
        .map(|s| s.trim().to_owned())
        .unwrap_or_default()
}

#[cfg(not(any(unix, windows)))]
fn local_hostname() -> String {
    String::new()
}

// ─── Bridge argument validators ───────────────────────────────────────────────

pub fn validate_add_args(raw: &Value) -> Result<String, BridgeError> {
    let obj = raw.as_object().ok_or(BridgeError::InvalidArgs)?;
    let link = obj
        .get("accessLink")
        .and_then(Value::as_str)
        .ok_or(BridgeError::InvalidArgs)?;
    if link.is_empty()
        || link.encode_utf16().count() > MAX_ACCESS_LINK_LENGTH
        || link.contains('\0')
    {
        return Err(BridgeError::InvalidArgs);
    }
    let trimmed = link.trim();
    if trimmed.is_empty() {
        return Err(BridgeError::InvalidArgs);
    }
    Ok(trimmed.to_owned())
}

pub fn validate_join_args(raw: &Value) -> Result<(String, JoinCause), BridgeError> {
    let obj = raw.as_object().ok_or(BridgeError::InvalidArgs)?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| is_valid_connection_id(s))
        .ok_or(BridgeError::InvalidArgs)?;
    let cause = obj
        .get("cause")
        .and_then(Value::as_str)
        .and_then(JoinCause::from_str)
        .ok_or(BridgeError::InvalidArgs)?;
    Ok((id.to_owned(), cause))
}

pub fn validate_rename_args(raw: &Value) -> Result<(String, String), BridgeError> {
    let obj = raw.as_object().ok_or(BridgeError::InvalidArgs)?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| is_valid_connection_id(s))
        .ok_or(BridgeError::InvalidArgs)?;
    let raw_label = obj
        .get("label")
        .and_then(Value::as_str)
        .ok_or(BridgeError::InvalidArgs)?;
    if raw_label.bytes().any(|b| b <= 0x1f || b == 0x7f) {
        return Err(BridgeError::InvalidArgs);
    }
    let trimmed = raw_label.trim();
    if trimmed.is_empty() || trimmed.encode_utf16().count() > MAX_CONNECTION_LABEL_LENGTH {
        return Err(BridgeError::InvalidArgs);
    }
    Ok((id.to_owned(), trimmed.to_owned()))
}

pub fn validate_set_closed_args(raw: &Value) -> Result<(String, bool), BridgeError> {
    let obj = raw.as_object().ok_or(BridgeError::InvalidArgs)?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| is_valid_connection_id(s))
        .ok_or(BridgeError::InvalidArgs)?;
    if obj.get("closed").and_then(Value::as_bool) != Some(true) {
        return Err(BridgeError::InvalidArgs);
    }
    Ok((id.to_owned(), true))
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    #[test]
    fn parses_valid_access_link_and_rejects_malformed() {
        let fp = "A".repeat(64);
        let payload = json!({
            "v": 1,
            "endpoint": "https://127.0.0.1:9471",
            "token": "0123456789abcdef_token",
            "fingerprint": fp,
            "label": "fixture"
        })
        .to_string();
        let code = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(payload.as_bytes());
        let link = format!("fleet://join?code={code}");
        let parsed = parse_access_link(&link).unwrap();
        assert_eq!(parsed.origin, "https://127.0.0.1:9471");
        assert_eq!(parsed.hostname, "127.0.0.1");
        assert_eq!(parsed.port, 9471);
        assert_eq!(parsed.label, "fixture");
        assert_eq!(parsed.fingerprint, fp);

        // Plain HTTP endpoint rejected
        let bad_http = json!({
            "v": 1,
            "endpoint": "http://127.0.0.1:9471",
            "token": "0123456789abcdef_token",
            "fingerprint": fp,
            "label": "fixture"
        })
        .to_string();
        let bad_code = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bad_http.as_bytes());
        assert!(parse_access_link(&format!("fleet://join?code={bad_code}")).is_err());

        // Extra param or bad scheme rejected
        assert!(parse_access_link(&format!("{link}&x=1")).is_err());
        assert!(parse_access_link("https://example.com").is_err());
        assert!(parse_access_link("fleet://join?code=bad").is_err());
    }
}
