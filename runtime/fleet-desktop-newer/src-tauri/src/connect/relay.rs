//! Main-process HTTP & SSE relay (`/s/<connectionId>/api/v1/…`), matching
//! `runtime/fleet-desktop/src/connection-relay.ts`.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
};

use bytes::{Bytes, BytesMut};
use http::{
    header::{HeaderName, HeaderValue},
    Method, Request, Response,
};
use http_body_util::{BodyExt, Full};
use parking_lot::Mutex;
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::core::{
    hub::{Fact, Hub},
    log::Logger,
    ports::ManagedConsoles,
    webhost::{AppReply, AppRequest},
    Result as CoreResult,
};

use super::{
    app_scheme::{validate_relay_contract_path, ParsedRelayPath},
    registry::{
        is_loopback_console_origin, is_remote_console_origin, wsl_connection_key,
        ConnectionRegistry, HOME_CONNECTION_ID,
    },
    tls::{send_single_pinned, PinnedHttpPools, UpstreamError},
};

pub const RELAY_ERROR_HEADER: &str = "X-Fleet-Relay-Error";
pub const RELAY_REQUEST_ID_HEADER: &str = "x-fleet-relay-request-id";
pub const RELAY_RESPONSE_CSP: &str = "sandbox; default-src 'none'";
pub const COMPANION_APPEARANCE_INVALIDATED_HEADER: &str = "x-fleet-companion-appearance-invalidated";
pub const DESKTOP_BROWSER_OWNER_HEADER: &str = "x-fleet-browser-owner";
pub const DESKTOP_SCREEN_PERMISSION_REPORT_AGENT: &str = "FleetShell-ScreenPermission";

const GLOBAL_SETTINGS_API_PATH: &str = "/api/v1/settings/global";
const MAX_401_INSPECT_BYTES: usize = 64 * 1024;
const MAX_RELAY_ID_LENGTH: usize = 128;

/// Stock `fleet-core` identifies Desktop clients via `/\bElectron\//u` in User-Agent
/// (`runtime/fleet-core/core/host/bootstrap/server.ts:293`), and `fleet-core` is read-only.
pub fn desktop_user_agent() -> String {
    format!("FleetDesktop Electron/{}", env!("FLEET_DESKTOP_VERSION"))
}

const ALLOWED_RELAY_REQUEST_HEADERS: &[&str] = &[
    "content-type",
    "content-length",
    "accept",
    "accept-language",
    "last-event-id",
    "if-none-match",
    "if-modified-since",
    "range",
    "cache-control",
    "x-fleet-client-send",
];

const STRIPPED_RESPONSE_HEADERS: &[&str] = &[
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "set-cookie",
    "content-security-policy",
    "content-security-policy-report-only",
    "x-content-security-policy",
    "x-webkit-csp",
    "x-content-type-options",
    "referrer-policy",
    "service-worker-allowed",
    "clear-site-data",
    "refresh",
    "link",
    "x-fleet-relay-error",
    COMPANION_APPEARANCE_INVALIDATED_HEADER,
];

const FORBIDDEN_RELAY_FETCH_DESTS: &[&str] = &[
    "document",
    "iframe",
    "frame",
    "fencedframe",
    "script",
    "worker",
    "sharedworker",
    "serviceworker",
    "embed",
    "object",
    "style",
    "xslt",
    "manifest",
];

const RFC5987_SET: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'!')
    .remove(b'#')
    .remove(b'$')
    .remove(b'&')
    .remove(b'+')
    .remove(b'-')
    .remove(b'.')
    .remove(b'^')
    .remove(b'_')
    .remove(b'`')
    .remove(b'|')
    .remove(b'~');

pub fn is_safe_opaque_token(value: &str, max_len: usize) -> bool {
    !value.is_empty()
        && value.len() <= max_len
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
}

fn is_null_body_status(status: u16) -> bool {
    matches!(status, 101 | 204 | 205 | 304)
}

fn has_control_char(s: &str) -> bool {
    s.bytes().any(|b| b <= 0x1f || b == 0x7f)
}

fn sanitize_download_filename(raw: Option<&str>) -> Option<String> {
    let raw = raw?;
    let normalized = raw.replace('\\', "/");
    let base = normalized
        .split('/')
        .filter(|s| !s.is_empty())
        .next_back()?
        .trim();
    if base.is_empty() || base == "." || base == ".." || has_control_char(base) {
        return None;
    }
    Some(base.to_owned())
}

pub fn extract_download_fallback_filename(contract_path: &str, search: &str) -> Option<String> {
    if let Some(q) = search.strip_prefix('?') {
        for (k, v) in url::form_urlencoded::parse(q.as_bytes()) {
            if k == "path" {
                if let Some(name) = sanitize_download_filename(Some(&v)) {
                    return Some(name);
                }
            }
        }
    }
    let raw_last = contract_path
        .split('/')
        .filter(|s| !s.is_empty())
        .next_back()?;
    let decoded = percent_encoding::percent_decode_str(raw_last)
        .decode_utf8()
        .ok()
        .map(|s| s.into_owned());
    sanitize_download_filename(decoded.as_deref().or(Some(raw_last)))
}

fn split_content_disposition_params(raw: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut escaped = false;
    for ch in raw.chars() {
        if escaped {
            current.push(ch);
            escaped = false;
            continue;
        }
        if in_quotes && ch == '\\' {
            current.push(ch);
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
            current.push(ch);
            continue;
        }
        if ch == ';' && !in_quotes {
            let trimmed = current.trim();
            if !trimmed.is_empty() {
                parts.push(trimmed.to_owned());
            }
            current.clear();
            continue;
        }
        current.push(ch);
    }
    let trimmed = current.trim();
    if !trimmed.is_empty() {
        parts.push(trimmed.to_owned());
    }
    parts
}

fn is_safe_legacy_filename_param(value: &str) -> bool {
    if value.is_empty() || has_control_char(value) {
        return false;
    }
    let unquoted = if let Some(inner) = value.strip_prefix('"') {
        let Some(inner) = inner.strip_suffix('"') else { return false };
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars();
        while let Some(c) = chars.next() {
            if c == '\\' {
                if let Some(next) = chars.next() {
                    out.push(next);
                }
            } else {
                out.push(c);
            }
        }
        out
    } else {
        if value.chars().any(|c| c.is_whitespace() || c == ';' || c == '"') {
            return false;
        }
        value.to_owned()
    };
    let trimmed = unquoted.trim();
    !trimmed.is_empty()
        && trimmed != "."
        && trimmed != ".."
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !has_control_char(trimmed)
}

fn is_safe_ext_filename_param(value: &str) -> bool {
    if value.is_empty() || has_control_char(value) {
        return false;
    }
    let mut iter = value.splitn(3, '\'');
    let (Some(charset), Some(lang), Some(encoded)) = (iter.next(), iter.next(), iter.next()) else {
        return false;
    };
    if charset.is_empty()
        || !charset
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return false;
    }
    if !lang.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return false;
    }
    if encoded.is_empty()
        || !encoded.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(
                    b,
                    b'%' | b'!' | b'#' | b'$' | b'&' | b'+' | b'-' | b'.' | b'^' | b'_' | b'`' | b'|' | b'~'
                )
        })
    {
        return false;
    }
    let Ok(decoded) = percent_encoding::percent_decode_str(encoded).decode_utf8() else {
        return false;
    };
    let trimmed = decoded.trim();
    !trimmed.is_empty()
        && trimmed != "."
        && trimmed != ".."
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !has_control_char(trimmed)
}

pub fn force_attachment_content_disposition(
    raw_header: Option<&str>,
    fallback_filename: Option<&str>,
) -> String {
    let mut preserved = Vec::new();
    if let Some(raw) = raw_header {
        if !raw.trim().is_empty() && !has_control_char(raw) {
            let parts = split_content_disposition_params(raw);
            for part in parts.iter().skip(1) {
                let Some(eq) = part.find('=') else { continue };
                if eq == 0 {
                    continue;
                }
                let name = part[..eq].trim().to_ascii_lowercase();
                let value = part[eq + 1..].trim();
                if name == "filename" && is_safe_legacy_filename_param(value) {
                    preserved.push(format!("filename={value}"));
                } else if name == "filename*" && is_safe_ext_filename_param(value) {
                    preserved.push(format!("filename*={value}"));
                }
            }
        }
    }
    if !preserved.is_empty() {
        return format!("attachment; {}", preserved.join("; "));
    }
    if let Some(safe) = sanitize_download_filename(fallback_filename) {
        let encoded = utf8_percent_encode(&safe, RFC5987_SET).to_string();
        return format!("attachment; filename*=UTF-8''{encoded}");
    }
    "attachment".to_owned()
}

fn relay_error_headers(reason: &str) -> Vec<(String, String)> {
    vec![
        ("Cache-Control".into(), "no-store".into()),
        ("Content-Security-Policy".into(), RELAY_RESPONSE_CSP.into()),
        ("X-Content-Type-Options".into(), "nosniff".into()),
        ("Referrer-Policy".into(), "no-referrer".into()),
        (RELAY_ERROR_HEADER.into(), reason.into()),
    ]
}

fn reply_relay_error(reply: AppReply, reason: &str) {
    reply.head(502, relay_error_headers(reason));
    reply.finish();
}

fn reply_plain_error(reply: AppReply, status: u16, body: &'static str) {
    reply.head(
        status,
        vec![
            ("Content-Type".into(), "text/plain; charset=utf-8".into()),
            ("Cache-Control".into(), "no-store".into()),
            ("Content-Security-Policy".into(), RELAY_RESPONSE_CSP.into()),
            ("X-Content-Type-Options".into(), "nosniff".into()),
            ("Referrer-Policy".into(), "no-referrer".into()),
        ],
    );
    tauri::async_runtime::spawn(async move {
        let _ = reply.chunk(Bytes::from_static(body.as_bytes())).await;
        reply.finish();
    });
}

fn query_has_download_one(search: &str) -> bool {
    let Some(q) = search.strip_prefix('?') else { return false };
    url::form_urlencoded::parse(q.as_bytes()).any(|(k, v)| k == "download" && v == "1")
}

fn extract_closed_reason_from_401(bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() {
        return None;
    }
    let val: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    let reason = val.as_object()?.get("reason")?.as_str()?.trim();
    if reason.is_empty() {
        None
    } else {
        Some(reason.to_owned())
    }
}

struct ActiveRelayEntry {
    seq: u64,
    connection_id: String,
    owner_label: String,
    relay_id: Option<String>,
    is_download: bool,
    cancel: CancellationToken,
}

#[derive(Debug, Clone)]
pub enum ManagedRelayLifecycleEvent {
    Disconnected {
        #[allow(dead_code)]
        connection_id: String,
        managed_key: String,
        origin: String,
    },
    EventStreamOpened {
        #[allow(dead_code)]
        connection_id: String,
        managed_key: String,
        origin: String,
    },
}

type HomeOriginCallback = Arc<dyn Fn(String) + Send + Sync>;
type ManagedRelayCallback = Arc<dyn Fn(ManagedRelayLifecycleEvent) + Send + Sync>;

pub struct ConnectionRelay {
    registry: Arc<ConnectionRegistry>,
    managed: Arc<dyn ManagedConsoles>,
    hub: Arc<Hub>,
    log: Logger,
    pools: PinnedHttpPools,
    user_agent: String,
    next_seq: AtomicU64,
    disposed: AtomicBool,
    active: Mutex<HashMap<u64, Arc<ActiveRelayEntry>>>,
    by_relay_id: Mutex<HashMap<String, u64>>,
    on_home_disconnected: Mutex<Option<HomeOriginCallback>>,
    on_home_event_stream_opened: Mutex<Option<HomeOriginCallback>>,
    on_managed_relay_event: Mutex<Option<ManagedRelayCallback>>,
}

impl ConnectionRelay {
    pub fn new(
        registry: Arc<ConnectionRegistry>,
        managed: Arc<dyn ManagedConsoles>,
        hub: Arc<Hub>,
        log: Logger,
    ) -> Arc<Self> {
        let ua = desktop_user_agent();
        debug_assert_ne!(ua, DESKTOP_SCREEN_PERMISSION_REPORT_AGENT);
        Arc::new(Self {
            registry,
            managed,
            hub,
            log,
            pools: PinnedHttpPools::new(),
            user_agent: ua,
            next_seq: AtomicU64::new(1),
            disposed: AtomicBool::new(false),
            active: Mutex::new(HashMap::new()),
            by_relay_id: Mutex::new(HashMap::new()),
            on_home_disconnected: Mutex::new(None),
            on_home_event_stream_opened: Mutex::new(None),
            on_managed_relay_event: Mutex::new(None),
        })
    }

    pub fn set_on_home_disconnected(&self, cb: HomeOriginCallback) {
        *self.on_home_disconnected.lock() = Some(cb);
    }

    pub fn set_on_home_event_stream_opened(&self, cb: HomeOriginCallback) {
        *self.on_home_event_stream_opened.lock() = Some(cb);
    }

    pub fn set_on_managed_relay_event(&self, cb: ManagedRelayCallback) {
        *self.on_managed_relay_event.lock() = Some(cb);
    }

    pub fn cancel_relay(&self, relay_id: &str) -> bool {
        let seq = {
            let mut by_id = self.by_relay_id.lock();
            by_id.remove(relay_id)
        };
        let Some(seq) = seq else { return false };
        let entry = self.active.lock().remove(&seq);
        if let Some(entry) = entry {
            entry.cancel.cancel();
            true
        } else {
            false
        }
    }

    pub fn cancel_connection(&self, connection_id: &str, except_seq: Option<u64>) {
        let to_cancel: Vec<Arc<ActiveRelayEntry>> = {
            let mut active = self.active.lock();
            let mut by_id = self.by_relay_id.lock();
            let seqs: Vec<u64> = active
                .values()
                .filter(|e| e.connection_id == connection_id && Some(e.seq) != except_seq)
                .map(|e| e.seq)
                .collect();
            let mut out = Vec::with_capacity(seqs.len());
            for seq in seqs {
                if let Some(entry) = active.remove(&seq) {
                    if let Some(ref rid) = entry.relay_id {
                        if by_id.get(rid) == Some(&seq) {
                            by_id.remove(rid);
                        }
                    }
                    out.push(entry);
                }
            }
            out
        };
        for entry in to_cancel {
            entry.cancel.cancel();
        }
        self.pools.destroy_for_connection(connection_id);
    }

    pub fn cancel_for_label(&self, owner_label: &str) {
        let to_cancel: Vec<Arc<ActiveRelayEntry>> = {
            let mut active = self.active.lock();
            let mut by_id = self.by_relay_id.lock();
            let seqs: Vec<u64> = active
                .values()
                .filter(|e| e.owner_label == owner_label && !e.is_download)
                .map(|e| e.seq)
                .collect();
            let mut out = Vec::with_capacity(seqs.len());
            for seq in seqs {
                if let Some(entry) = active.remove(&seq) {
                    if let Some(ref rid) = entry.relay_id {
                        if by_id.get(rid) == Some(&seq) {
                            by_id.remove(rid);
                        }
                    }
                    out.push(entry);
                }
            }
            out
        };
        for entry in to_cancel {
            entry.cancel.cancel();
        }
    }

    pub fn cancel_all(&self) {
        let entries: Vec<Arc<ActiveRelayEntry>> = {
            let mut active = self.active.lock();
            self.by_relay_id.lock().clear();
            active.drain().map(|(_, e)| e).collect()
        };
        for entry in entries {
            entry.cancel.cancel();
        }
        self.pools.destroy_all();
    }

    pub fn dispose(&self) {
        self.disposed.store(true, Ordering::SeqCst);
        self.cancel_all();
    }

    fn cleanup_tracking(&self, entry: &ActiveRelayEntry) {
        self.active.lock().remove(&entry.seq);
        if let Some(ref rid) = entry.relay_id {
            let mut by_id = self.by_relay_id.lock();
            if by_id.get(rid) == Some(&entry.seq) {
                by_id.remove(rid);
            }
        }
    }

    /// Handles a validated `/s/<connectionId>/api/v1/…` request from a Fleet document.
    pub fn handle(self: &Arc<Self>, request: AppRequest, target: ParsedRelayPath, reply: AppReply) {
        if self.disposed.load(Ordering::SeqCst) {
            reply_relay_error(reply, "unreachable");
            return;
        }

        let method_upper = request.method.to_ascii_uppercase();
        let has_download_query = method_upper == "GET" && query_has_download_one(&target.search);

        // WebKit does not send Sec-Fetch-*; `request.is_document` distinguishes navigations from fetches.
        // Also keep Sec-Fetch-* checks as defense-in-depth if present.
        let fetch_dest = request
            .headers
            .get("sec-fetch-dest")
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default();
        let fetch_mode = request
            .headers
            .get("sec-fetch-mode")
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default();
        let is_fetch_meta_download =
            method_upper == "GET" && fetch_mode == "navigate" && fetch_dest == "empty";
        let is_forbidden_fetch_meta = (!fetch_dest.is_empty()
            && FORBIDDEN_RELAY_FETCH_DESTS.contains(&fetch_dest.as_str()))
            || (fetch_mode == "navigate" && !is_fetch_meta_download)
            || (request.is_document && !has_download_query && !is_fetch_meta_download);

        if is_forbidden_fetch_meta {
            reply_plain_error(reply, 403, "Forbidden");
            return;
        }

        // Defense-in-depth contract path re-check.
        let Some((contract_path, search)) =
            validate_relay_contract_path(&target.contract_path, &target.search)
        else {
            reply_plain_error(reply, 404, "Not Found");
            return;
        };

        let force_attachment = is_fetch_meta_download || has_download_query;
        let fallback_filename = if force_attachment {
            extract_download_fallback_filename(&contract_path, &search)
        } else {
            None
        };

        let Some(connection) = self.registry.get(&target.connection_id) else {
            reply_relay_error(reply, "unknown-connection");
            return;
        };
        if !connection.approved {
            reply_relay_error(reply, "unapproved");
            return;
        }
        if connection.closed {
            reply_relay_error(reply, "closed");
            return;
        }
        let Some(target_origin) = connection.origin.clone() else {
            reply_relay_error(reply, "unreachable");
            return;
        };

        let is_remote = connection.requires_join;
        if is_remote {
            if !is_remote_console_origin(&target_origin) || connection.fingerprint.is_none() {
                reply_relay_error(reply, "unapproved");
                return;
            }
        } else if !is_loopback_console_origin(&target_origin) {
            reply_relay_error(reply, "unapproved");
            return;
        }

        let relay_id = request
            .headers
            .get(RELAY_REQUEST_ID_HEADER)
            .map(|s| s.trim())
            .filter(|s| is_safe_opaque_token(s, MAX_RELAY_ID_LENGTH))
            .map(ToOwned::to_owned);

        let seq = self.next_seq.fetch_add(1, Ordering::Relaxed);
        let cancel = CancellationToken::new();
        let entry = Arc::new(ActiveRelayEntry {
            seq,
            connection_id: connection.id.clone(),
            owner_label: request.caller.label.clone(),
            relay_id: relay_id.clone(),
            is_download: force_attachment,
            cancel: cancel.clone(),
        });

        {
            let mut active = self.active.lock();
            active.insert(seq, entry.clone());
            if let Some(ref rid) = relay_id {
                let mut by_id = self.by_relay_id.lock();
                if let Some(prev_seq) = by_id.insert(rid.clone(), seq) {
                    if let Some(prev) = active.remove(&prev_seq) {
                        prev.cancel.cancel();
                    }
                }
            }
        }

        let this = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            this.run_relay(
                request,
                connection,
                target_origin,
                contract_path,
                search,
                force_attachment,
                fallback_filename,
                entry,
                reply,
            )
            .await;
        });
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_relay(
        self: Arc<Self>,
        request: AppRequest,
        connection: super::registry::RegisteredConnection,
        target_origin: String,
        contract_path: String,
        search: String,
        force_attachment: bool,
        fallback_filename: Option<String>,
        entry: Arc<ActiveRelayEntry>,
        reply: AppReply,
    ) {
        let is_remote = connection.requires_join;
        let managed_loopback_key = if connection.id != HOME_CONNECTION_ID && !is_remote {
            connection.managed_key.clone()
        } else {
            None
        };
        let method_upper = request.method.to_ascii_uppercase();
        let Ok(method) = Method::from_bytes(method_upper.as_bytes()) else {
            self.cleanup_tracking(&entry);
            reply_relay_error(reply, "unreachable");
            return;
        };

        let Some(creds) = self.registry.snapshot_request_credentials(&connection.id) else {
            self.cleanup_tracking(&entry);
            reply_relay_error(reply, "unknown-connection");
            return;
        };

        let Ok(parsed_origin) = Url::parse(&target_origin) else {
            self.cleanup_tracking(&entry);
            reply_relay_error(reply, "unreachable");
            return;
        };
        let host_header = match parsed_origin.port() {
            Some(p) => format!("{}:{p}", parsed_origin.host_str().unwrap_or_default()),
            None => parsed_origin.host_str().unwrap_or_default().to_owned(),
        };

        let path_with_search = format!("{contract_path}{search}");
        let mut req_builder = Request::builder().method(method.clone()).uri(&path_with_search);
        let Some(headers_map) = req_builder.headers_mut() else {
            self.cleanup_tracking(&entry);
            reply_relay_error(reply, "unreachable");
            return;
        };

        // Allowlist document request headers only.
        for (k, v) in &request.headers {
            let lower = k.to_ascii_lowercase();
            if !ALLOWED_RELAY_REQUEST_HEADERS.contains(&lower.as_str()) {
                continue;
            }
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(lower.as_bytes()),
                HeaderValue::from_str(v),
            ) {
                headers_map.insert(name, val);
            }
        }

        // Fixed headers added by main (never from document).
        if let Ok(v) = HeaderValue::from_str(&host_header) {
            headers_map.insert(http::header::HOST, v);
        }
        if let Ok(v) = HeaderValue::from_str(&target_origin) {
            headers_map.insert(http::header::ORIGIN, v);
        }
        headers_map.insert(
            HeaderName::from_static("sec-fetch-site"),
            HeaderValue::from_static("same-origin"),
        );
        if let Ok(v) = HeaderValue::from_str(&self.user_agent) {
            headers_map.insert(http::header::USER_AGENT, v);
        }
        if is_remote {
            if let Some(ref cookie) = creds.cookie_header {
                if let Ok(v) = HeaderValue::from_str(cookie) {
                    headers_map.insert(http::header::COOKIE, v);
                }
            }
        }

        let body_bytes = if method == Method::GET || method == Method::HEAD {
            Bytes::new()
        } else {
            request.body
        };

        let Ok(upstream_req) = req_builder.body(Full::new(body_bytes)) else {
            self.cleanup_tracking(&entry);
            reply_relay_error(reply, "unreachable");
            return;
        };

        let send_fut = self.pools.send_pooled(
            &connection.id,
            &target_origin,
            if is_remote {
                connection.fingerprint.as_deref()
            } else {
                None
            },
            upstream_req,
        );

        let result = tokio::select! {
            biased;
            _ = entry.cancel.cancelled() => Err(UpstreamError::Aborted),
            _ = reply.cancelled.cancelled() => Err(UpstreamError::Aborted),
            res = send_fut => res,
        };

        let (upstream_res, guard) = match result {
            Ok(pair) => pair,
            Err(UpstreamError::PinMismatch) => {
                self.cleanup_tracking(&entry);
                self.pools.destroy_for_connection(&connection.id);
                self.log
                    .info(format!("connection-relay pin mismatch id={}", connection.id));
                reply_relay_error(reply, "pairing-needed");
                return;
            }
            Err(UpstreamError::Aborted) => {
                self.cleanup_tracking(&entry);
                reply.finish();
                return;
            }
            Err(_) => {
                self.cleanup_tracking(&entry);
                if !self.disposed.load(Ordering::SeqCst) {
                    if connection.id == HOME_CONNECTION_ID {
                        if let Some(cb) = self.on_home_disconnected.lock().clone() {
                            cb(target_origin);
                        }
                    } else if let Some(mk) = managed_loopback_key {
                        if let Some(cb) = self.on_managed_relay_event.lock().clone() {
                            cb(ManagedRelayLifecycleEvent::Disconnected {
                                connection_id: connection.id.clone(),
                                managed_key: mk,
                                origin: target_origin,
                            });
                        }
                    }
                }
                reply_relay_error(reply, "unreachable");
                return;
            }
        };

        let status = upstream_res.status().as_u16();
        let upstream_headers = upstream_res.headers().clone();

        // Notify home / managed WSL republisher when an SSE stream opens cleanly (2xx text/event-stream).
        if !self.disposed.load(Ordering::SeqCst)
            && (200..300).contains(&status)
            && upstream_headers
                .get(http::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|ct| ct.trim().to_ascii_lowercase().starts_with("text/event-stream"))
        {
            if connection.id == HOME_CONNECTION_ID {
                if let Some(cb) = self.on_home_event_stream_opened.lock().clone() {
                    cb(target_origin.clone());
                }
            } else if let Some(ref mk) = managed_loopback_key {
                if let Some(cb) = self.on_managed_relay_event.lock().clone() {
                    cb(ManagedRelayLifecycleEvent::EventStreamOpened {
                        connection_id: connection.id.clone(),
                        managed_key: mk.clone(),
                        origin: target_origin.clone(),
                    });
                }
            }
        }

        // Companion appearance invalidation signal on home `PUT /api/v1/settings/global`.
        if connection.id == HOME_CONNECTION_ID
            && !self.disposed.load(Ordering::SeqCst)
            && method == Method::PUT
            && (200..300).contains(&status)
            && contract_path == GLOBAL_SETTINGS_API_PATH
        {
            let mut values = upstream_headers.get_all(COMPANION_APPEARANCE_INVALIDATED_HEADER).iter();
            if let (Some(first), None) = (values.next(), values.next()) {
                if first.to_str().ok().map(str::trim) == Some("avatarFuzz") {
                    self.hub
                        .announce(Fact::CompanionAppearanceInvalidated("avatarFuzz".into()));
                }
            }
        }

        // Absorb upstream Set-Cookie for remote connections inside the cookie generation lock.
        if is_remote {
            let set_cookies: Vec<String> = upstream_headers
                .get_all(http::header::SET_COOKIE)
                .iter()
                .filter_map(|v| v.to_str().ok().map(ToOwned::to_owned))
                .collect();
            if !set_cookies.is_empty() {
                let _ = self
                    .registry
                    .apply_relay_set_cookies(&connection.id, creds.cookie_generation, &set_cookies)
                    .await;
            }
        }

        // Build sanitized response headers.
        let response_headers = build_sanitized_response_headers(
            &upstream_headers,
            force_attachment,
            fallback_filename.as_deref(),
        );

        let mut body = upstream_res.into_body();

        // Remote 401 with JSON `{ reason }` marks connection permanently closed until reopen.
        if is_remote && status == 401 && method != Method::HEAD {
            let body_401 = read_body_capped(&mut body, MAX_401_INSPECT_BYTES, &entry.cancel, &reply.cancelled).await;
            self.cleanup_tracking(&entry);
            if let Some(ref bytes) = body_401 {
                if extract_closed_reason_from_401(bytes).is_some() {
                    self.registry.mark_closed(&connection.id);
                    self.cancel_connection(&connection.id, Some(entry.seq));
                }
            }
            reply.head(401, response_headers);
            if let Some(bytes) = body_401 {
                if !bytes.is_empty() {
                    let _ = reply.chunk(bytes).await;
                }
            }
            guard.finish_reusable();
            reply.finish();
            return;
        }

        if method == Method::HEAD || is_null_body_status(status) {
            self.cleanup_tracking(&entry);
            reply.head(status, response_headers);
            guard.finish_reusable();
            reply.finish();
            return;
        }

        // Stream response chunks immediately (SSE-friendly, zero buffering).
        reply.head(status, response_headers);
        let mut completed_cleanly = false;
        loop {
            let next_frame = tokio::select! {
                biased;
                _ = entry.cancel.cancelled() => break,
                _ = reply.cancelled.cancelled() => break,
                frame = body.frame() => frame,
            };
            match next_frame {
                Some(Ok(frame)) => {
                    if let Ok(data) = frame.into_data() {
                        if !data.is_empty() && !reply.chunk(data).await {
                            break;
                        }
                    }
                }
                Some(Err(_)) => {
                    break;
                }
                None => {
                    completed_cleanly = true;
                    break;
                }
            }
        }

        self.cleanup_tracking(&entry);
        if completed_cleanly {
            guard.finish_reusable();
            reply.finish();
        } else {
            // Dropping `guard` without calling `finish_reusable()` closes the upstream socket.
            // Signal `fail()` so WebKit/WKDownload treats an interrupted transfer as failed
            // rather than committing a truncated file.
            drop(guard);
            reply.fail();
        }
    }

    /// Opens a streaming upstream GET response for `DownloadManager` when WebKit's `WKDownload`
    /// cannot load the custom `fleet-desktop://` scheme directly.
    /// Enforces all relay security invariants (approval, closed, origin/pin, remote cookies, 401-closed).
    pub async fn open_download_stream(
        self: &Arc<Self>,
        target: &ParsedRelayPath,
    ) -> std::result::Result<DownloadStreamResponse, &'static str> {
        if self.disposed.load(Ordering::SeqCst) {
            return Err("disposed");
        }
        let (contract_path, search) =
            validate_relay_contract_path(&target.contract_path, &target.search)
                .ok_or("invalid_path")?;
        let connection = self
            .registry
            .get(&target.connection_id)
            .ok_or("unknown_connection")?;
        if !connection.approved {
            return Err("unapproved");
        }
        if connection.closed {
            return Err("closed");
        }
        let target_origin = connection.origin.clone().ok_or("unreachable")?;
        let is_remote = connection.requires_join;
        if is_remote {
            if !is_remote_console_origin(&target_origin) || connection.fingerprint.is_none() {
                return Err("unapproved");
            }
        } else if !is_loopback_console_origin(&target_origin) {
            return Err("unapproved");
        }

        let creds = self
            .registry
            .snapshot_request_credentials(&connection.id)
            .ok_or("unknown_connection")?;
        let parsed_origin = Url::parse(&target_origin).map_err(|_| "unreachable")?;
        let host_header = match parsed_origin.port() {
            Some(p) => format!("{}:{p}", parsed_origin.host_str().unwrap_or_default()),
            None => parsed_origin.host_str().unwrap_or_default().to_owned(),
        };

        let path_with_search = format!("{contract_path}{search}");
        let mut req_builder = Request::builder().method(Method::GET).uri(&path_with_search);
        let headers = req_builder.headers_mut().ok_or("unreachable")?;
        if let Ok(v) = HeaderValue::from_str(&host_header) {
            headers.insert(http::header::HOST, v);
        }
        if let Ok(v) = HeaderValue::from_str(&target_origin) {
            headers.insert(http::header::ORIGIN, v);
        }
        headers.insert(
            HeaderName::from_static("sec-fetch-site"),
            HeaderValue::from_static("same-origin"),
        );
        if let Ok(v) = HeaderValue::from_str(&self.user_agent) {
            headers.insert(http::header::USER_AGENT, v);
        }
        if is_remote {
            if let Some(ref cookie) = creds.cookie_header {
                if let Ok(v) = HeaderValue::from_str(cookie) {
                    headers.insert(http::header::COOKIE, v);
                }
            }
        }

        let upstream_req = req_builder
            .body(Full::new(Bytes::new()))
            .map_err(|_| "unreachable")?;

        let (upstream_res, guard) = self
            .pools
            .send_pooled(
                &connection.id,
                &target_origin,
                if is_remote {
                    connection.fingerprint.as_deref()
                } else {
                    None
                },
                upstream_req,
            )
            .await
            .map_err(|err| match err {
                UpstreamError::PinMismatch => {
                    self.pools.destroy_for_connection(&connection.id);
                    "pin_mismatch"
                }
                _ => "unreachable",
            })?;

        let status = upstream_res.status().as_u16();
        let res_headers = upstream_res.headers().clone();

        if is_remote {
            let set_cookies: Vec<String> = res_headers
                .get_all(http::header::SET_COOKIE)
                .iter()
                .filter_map(|v| v.to_str().ok().map(ToOwned::to_owned))
                .collect();
            if !set_cookies.is_empty() {
                let _ = self
                    .registry
                    .apply_relay_set_cookies(&connection.id, creds.cookie_generation, &set_cookies)
                    .await;
            }
        }

        let mut body = upstream_res.into_body();
        if is_remote && status == 401 {
            let dummy_cancel = CancellationToken::new();
            if let Some(bytes) =
                read_body_capped(&mut body, MAX_401_INSPECT_BYTES, &dummy_cancel, &dummy_cancel)
                    .await
            {
                if extract_closed_reason_from_401(&bytes).is_some() {
                    self.registry.mark_closed(&connection.id);
                    self.cancel_connection(&connection.id, None);
                }
            }
            return Err("unauthorized");
        }

        if !(200..300).contains(&status) {
            return Err("http_error");
        }

        let content_disposition = res_headers
            .get_all(http::header::CONTENT_DISPOSITION)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find(|s| !s.trim().is_empty())
            .map(ToOwned::to_owned);
        let fallback_filename = extract_download_fallback_filename(&contract_path, &search);

        Ok(DownloadStreamResponse {
            content_disposition,
            fallback_filename,
            body,
            guard,
        })
    }

    /// Authenticated main-process fetch for `ports::Connections::fetch`.
    /// Adds Host, Origin, cookies (remote), or lock token + owner headers (managed loopback).
    /// Does NOT attach `Sec-Fetch-Site` so managerGate/shell-report endpoints accept it.
    pub async fn authenticated_fetch(
        &self,
        connection_id: &str,
        request: Request<Bytes>,
    ) -> CoreResult<Response<Bytes>> {
        let connection = self
            .registry
            .get(connection_id)
            .ok_or("unknown_connection")?;
        if !connection.approved {
            return Err("unapproved_connection".into());
        }
        if connection.closed {
            return Err("closed_connection".into());
        }
        let origin = connection.origin.clone().ok_or("connection_unreachable")?;
        let is_remote = connection.requires_join;
        if is_remote {
            if !is_remote_console_origin(&origin) || connection.fingerprint.is_none() {
                return Err("unapproved_connection".into());
            }
        } else if !is_loopback_console_origin(&origin) {
            return Err("unapproved_connection".into());
        }

        let parsed_origin = Url::parse(&origin).map_err(|_| "invalid_origin")?;
        let host_header = match parsed_origin.port() {
            Some(p) => format!("{}:{p}", parsed_origin.host_str().unwrap_or_default()),
            None => parsed_origin.host_str().unwrap_or_default().to_owned(),
        };

        let (parts, body) = request.into_parts();
        let path_and_query = parts
            .uri
            .path_and_query()
            .map(|pq| pq.as_str())
            .unwrap_or("/");

        let mut builder = Request::builder().method(parts.method).uri(path_and_query);
        let headers = builder.headers_mut().ok_or("invalid_request")?;
        for (name, val) in &parts.headers {
            let lower = name.as_str();
            if matches!(lower, "host" | "origin" | "cookie") {
                continue;
            }
            headers.append(name.clone(), val.clone());
        }
        headers.insert(
            http::header::HOST,
            HeaderValue::from_str(&host_header).map_err(|_| "invalid_host")?,
        );
        headers.insert(
            http::header::ORIGIN,
            HeaderValue::from_str(&origin).map_err(|_| "invalid_origin")?,
        );
        if !headers.contains_key(http::header::USER_AGENT) {
            if let Ok(ua) = HeaderValue::from_str(&self.user_agent) {
                headers.insert(http::header::USER_AGENT, ua);
            }
        }

        let creds = self.registry.snapshot_request_credentials(connection_id);
        if is_remote {
            if let Some(cookie) = creds.as_ref().and_then(|c| c.cookie_header.as_deref()) {
                if let Ok(v) = HeaderValue::from_str(cookie) {
                    headers.insert(http::header::COOKIE, v);
                }
            }
        } else if let Some(ref mk) = connection.managed_key {
            // Attach managed Console lock token & owner header only when both key and origin match
            // a proven managed Console (home or WSL).
            let expected_wsl_key = if mk == HOME_CONNECTION_ID {
                None
            } else {
                Some(wsl_connection_key(mk))
            };
            let managed = self.managed.current().into_iter().find(|m| {
                m.origin == origin
                    && (m.key == *mk
                        || expected_wsl_key.as_deref() == Some(m.key.as_str()))
            });
            if let Some(m) = managed {
                if !headers.contains_key(http::header::AUTHORIZATION) {
                    if let Ok(v) = HeaderValue::from_str(&format!("Bearer {}", m.token)) {
                        headers.insert(http::header::AUTHORIZATION, v);
                    }
                }
                if !headers.contains_key(DESKTOP_BROWSER_OWNER_HEADER) {
                    if let Ok(v) = HeaderValue::from_str(&m.owner_id) {
                        headers.insert(HeaderName::from_static(DESKTOP_BROWSER_OWNER_HEADER), v);
                    }
                }
            }
        }

        let req = builder.body(Full::new(body)).map_err(|e| e.to_string())?;
        let upstream = send_single_pinned(
            &origin,
            if is_remote {
                connection.fingerprint.as_deref()
            } else {
                None
            },
            req,
        )
        .await
        .map_err(|e| e.to_string())?;

        if is_remote {
            if let Some(ref c) = creds {
                let set_cookies: Vec<String> = upstream
                    .headers()
                    .get_all(http::header::SET_COOKIE)
                    .iter()
                    .filter_map(|v| v.to_str().ok().map(ToOwned::to_owned))
                    .collect();
                if !set_cookies.is_empty() {
                    let _ = self
                        .registry
                        .apply_relay_set_cookies(connection_id, c.cookie_generation, &set_cookies)
                        .await;
                }
            }
        }

        let (res_parts, res_body) = upstream.into_parts();
        let collected = res_body
            .collect()
            .await
            .map_err(|e| e.to_string())?
            .to_bytes();

        let mut out = Response::builder().status(res_parts.status);
        if let Some(out_headers) = out.headers_mut() {
            for (name, val) in &res_parts.headers {
                if name == http::header::SET_COOKIE {
                    continue;
                }
                out_headers.append(name.clone(), val.clone());
            }
        }
        out.body(collected).map_err(|e| e.to_string().into())
    }
}

pub struct DownloadStreamResponse {
    pub content_disposition: Option<String>,
    pub fallback_filename: Option<String>,
    pub body: hyper::body::Incoming,
    pub guard: super::tls::PooledSenderGuard,
}

fn build_sanitized_response_headers(
    raw: &http::HeaderMap,
    force_attachment: bool,
    fallback_filename: Option<&str>,
) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for (name, value) in raw {
        let lower = name.as_str().to_ascii_lowercase();
        if STRIPPED_RESPONSE_HEADERS.contains(&lower.as_str()) {
            continue;
        }
        if force_attachment && lower == "content-disposition" {
            continue;
        }
        if let Ok(val_str) = value.to_str() {
            out.push((name.as_str().to_owned(), val_str.to_owned()));
        }
    }
    if force_attachment {
        let raw_cd = raw
            .get_all(http::header::CONTENT_DISPOSITION)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find(|s| !s.trim().is_empty());
        out.push((
            "Content-Disposition".into(),
            force_attachment_content_disposition(raw_cd, fallback_filename),
        ));
    }
    out.push(("Content-Security-Policy".into(), RELAY_RESPONSE_CSP.into()));
    out.push(("X-Content-Type-Options".into(), "nosniff".into()));
    out.push(("Referrer-Policy".into(), "no-referrer".into()));
    out
}

async fn read_body_capped(
    body: &mut hyper::body::Incoming,
    max_bytes: usize,
    cancel: &CancellationToken,
    reply_cancel: &CancellationToken,
) -> Option<Bytes> {
    let mut buf = BytesMut::new();
    let mut overflowed = false;
    loop {
        let next = tokio::select! {
            biased;
            _ = cancel.cancelled() => return None,
            _ = reply_cancel.cancelled() => return None,
            frame = body.frame() => frame,
        };
        match next {
            Some(Ok(frame)) => {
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
            Some(Err(_)) => return None,
            None => break,
        }
    }
    Some(if overflowed { Bytes::new() } else { buf.freeze() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forces_attachment_safely() {
        assert_eq!(
            force_attachment_content_disposition(Some("inline; filename=\"report.txt\""), None),
            "attachment; filename=\"report.txt\""
        );
        assert_eq!(
            force_attachment_content_disposition(Some("inline; filename=\"../evil.txt\""), Some("safe.txt")),
            "attachment; filename*=UTF-8''safe.txt"
        );
        assert_eq!(
            force_attachment_content_disposition(None, Some("한글 파일.txt")),
            "attachment; filename*=UTF-8''%ED%95%9C%EA%B8%80%20%ED%8C%8C%EC%9D%BC.txt"
        );
    }

    #[test]
    fn extracts_fallback_filename_from_query_or_path() {
        assert_eq!(
            extract_download_fallback_filename("/api/v1/objectives/shared/file", "?path=dir/sub/notes.md&download=1"),
            Some("notes.md".into())
        );
        assert_eq!(
            extract_download_fallback_filename("/api/v1/files/report%201.pdf", "?download=1"),
            Some("report 1.pdf".into())
        );
    }
}
