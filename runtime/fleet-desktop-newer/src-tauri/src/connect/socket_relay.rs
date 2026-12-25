//! Main-process WebSocket relay (`connections.socket*`), matching
//! `runtime/fleet-desktop/src/connection-socket-relay.ts`.
//!
//! - Supports `chat`, `events`, and `remote-stream` sockets.
//! - Fetches one-time tickets over pinned HTTP/HTTPS (10s timeout) and strips `ticket` & `ttlMs` from `grant`.
//! - Opens WebSockets over pinned TLS for remote HTTPS (zero WS bytes sent on pin mismatch; 10s upgrade timeout).
//! - Enforces 1 MiB credit-based flow control (`socketAck`), 256 KiB max send frame, 4 MiB max receive message,
//!   128 max concurrent sockets, per-document (`owner_label`) ownership checks, and 1s close handshake timeout.
//! - Closes all sockets belonging to a document on `Fact::DocumentGone(label)` and to a connection on teardown.

use std::{
    collections::HashMap,
    pin::Pin,
    sync::{
        atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering},
        Arc,
    },
    task::{Context, Poll},
    time::Duration,
};

use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use http::{header::HeaderValue, Method, Request};
use http_body_util::{BodyExt, Full};
use parking_lot::Mutex;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde_json::{json, Map, Value};
use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    net::TcpStream,
    sync::{mpsc, Notify},
};
use tokio_rustls::client::TlsStream;
use tokio_tungstenite::{
    client_async_with_config,
    tungstenite::{
        client::IntoClientRequest,
        error::CapacityError,
        protocol::{frame::coding::CloseCode, CloseFrame, WebSocketConfig},
        Error as WsError, Message,
    },
};
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::core::{
    bridge::{as_binary, binary, Bridge, BridgeError, Caller, To},
    log::Logger,
    types::Role,
};

use super::{
    registry::{
        is_loopback_console_origin, is_remote_console_origin, is_valid_connection_id,
        ConnectionRegistry, HOME_CONNECTION_ID,
    },
    relay::{desktop_user_agent, is_safe_opaque_token, ConnectionRelay},
    tls::{connect_pinned_tls, send_single_pinned, UpstreamError},
};

const CHAT_TICKET_PATH: &str = "/api/v1/agent/ticket";
const CHAT_WS_PATH: &str = "/api/v1/agent/ws";
const EVENTS_TICKET_PATH: &str = "/api/v1/events/ticket";
const EVENTS_WS_PATH: &str = "/api/v1/events/ws";
const REMOTE_STREAM_VIEWER_TICKET_PATH: &str = "/api/v1/remote-stream/ticket";
const REMOTE_STREAM_VIEWER_WS_PATH: &str = "/api/v1/remote-stream/ws";
const PRESENCE_NEGOTIATION_HEADER: &str = "x-fleet-presence";
const PRESENCE_NEGOTIATION_DESKTOP: &str = "1/desktop";

const DEFAULT_INITIAL_CREDIT_BYTES: i64 = 1024 * 1024;
pub const MAX_SOCKET_OUTGOING_FRAME_BYTES: usize = 256 * 1024;
const DEFAULT_MAX_INCOMING_MESSAGE_BYTES: usize = 4 * 1024 * 1024;
const REMOTE_STREAM_MAX_PACKET_BYTES: usize = 16 + 8 * 1024 + 4 * 1024 * 1024;
const DEFAULT_MAX_OPEN_SOCKETS: usize = 128;
const DEFAULT_TICKET_TIMEOUT: Duration = Duration::from_secs(10);
const DEFAULT_UPGRADE_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_TICKET_RESPONSE_BYTES: usize = 64 * 1024;
const WS_CLOSE_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(1);

const MAX_SOCKET_ID_LENGTH: usize = 128;
const MAX_SOCKET_FIELD_VALUE_LENGTH: usize = 256;
const MAX_SOCKET_ACK_BYTES: i64 = 4 * 1024 * 1024;
const MAX_SOCKET_CLOSE_REASON_BYTES: usize = 123;
const EVENTS_WS_MAX_CLIENT_PAYLOAD_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SocketKind {
    Chat,
    RemoteStream,
    Events,
}

impl SocketKind {
    fn from_str(s: &str) -> Option<Self> {
        match s {
            "chat" => Some(Self::Chat),
            "remote-stream" => Some(Self::RemoteStream),
            "events" => Some(Self::Events),
            _ => None,
        }
    }
}

pub enum SocketPayload {
    Text(String),
    Binary(Vec<u8>),
}

/// Unified async stream wrapping either loopback TCP or pinned TLS for `tokio-tungstenite`.
enum MaybeTlsStream {
    Plain(TcpStream),
    Tls(Box<TlsStream<TcpStream>>),
}

impl AsyncRead for MaybeTlsStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            MaybeTlsStream::Plain(s) => Pin::new(s).poll_read(cx, buf),
            MaybeTlsStream::Tls(s) => Pin::new(s.as_mut()).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for MaybeTlsStream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        match self.get_mut() {
            MaybeTlsStream::Plain(s) => Pin::new(s).poll_write(cx, buf),
            MaybeTlsStream::Tls(s) => Pin::new(s.as_mut()).poll_write(cx, buf),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            MaybeTlsStream::Plain(s) => Pin::new(s).poll_flush(cx),
            MaybeTlsStream::Tls(s) => Pin::new(s.as_mut()).poll_flush(cx),
        }
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            MaybeTlsStream::Plain(s) => Pin::new(s).poll_shutdown(cx),
            MaybeTlsStream::Tls(s) => Pin::new(s.as_mut()).poll_shutdown(cx),
        }
    }
}

enum OutgoingCommand {
    Send(Message),
    Close(Option<CloseFrame>),
}

struct SocketSession {
    socket_id: String,
    connection_id: String,
    owner_label: String,
    kind: SocketKind,
    available_credit: AtomicI64,
    max_credit: i64,
    credit_notify: Arc<Notify>,
    tx: mpsc::UnboundedSender<OutgoingCommand>,
    cancel: CancellationToken,
    closed_emitted: AtomicBool,
    close_sent: AtomicBool,
    bridge: Arc<Bridge>,
}

impl SocketSession {
    fn emit_closed_once(&self, code: u16, reason: String, had_error: bool) {
        if self.closed_emitted.swap(true, Ordering::SeqCst) {
            return;
        }
        let mut payload = Map::new();
        payload.insert("socketId".into(), json!(self.socket_id));
        payload.insert("code".into(), json!(code));
        payload.insert("reason".into(), json!(reason));
        if had_error {
            payload.insert("hadError".into(), json!(true));
        }
        self.bridge.emit(
            "connections.socketClosed",
            Value::Object(payload),
            To::Label(&self.owner_label),
        );
    }

    fn send(&self, payload: SocketPayload) -> bool {
        if self.closed_emitted.load(Ordering::SeqCst) || self.close_sent.load(Ordering::SeqCst) {
            return false;
        }
        let msg = match payload {
            SocketPayload::Text(text) => {
                if text.len() > MAX_SOCKET_OUTGOING_FRAME_BYTES {
                    return false;
                }
                Message::Text(text.into())
            }
            SocketPayload::Binary(bytes) => {
                if bytes.len() > MAX_SOCKET_OUTGOING_FRAME_BYTES {
                    return false;
                }
                Message::Binary(Bytes::from(bytes))
            }
        };
        self.tx.send(OutgoingCommand::Send(msg)).is_ok()
    }

    fn ack(&self, bytes: i64) {
        if self.closed_emitted.load(Ordering::SeqCst) || bytes <= 0 {
            return;
        }
        let mut cur = self.available_credit.load(Ordering::Relaxed);
        loop {
            let next = cur.saturating_add(bytes).min(self.max_credit);
            match self.available_credit.compare_exchange_weak(
                cur,
                next,
                Ordering::Release,
                Ordering::Relaxed,
            ) {
                Ok(_) => break,
                Err(actual) => cur = actual,
            }
        }
        if self.available_credit.load(Ordering::Acquire) > 0 {
            self.credit_notify.notify_one();
        }
    }

    fn close_graceful(&self, code: Option<u16>, reason: Option<String>) {
        if self.closed_emitted.load(Ordering::SeqCst) {
            return;
        }
        let final_code = sanitize_client_close_code(code);
        let final_reason = reason.unwrap_or_default();
        let trimmed_reason = truncate_utf8(&final_reason, MAX_SOCKET_CLOSE_REASON_BYTES);
        if !self.close_sent.swap(true, Ordering::SeqCst) {
            let frame = if code.is_none() && trimmed_reason.is_empty() {
                None
            } else {
                Some(CloseFrame {
                    code: CloseCode::from(final_code),
                    reason: trimmed_reason.clone().into(),
                })
            };
            let _ = self.tx.send(OutgoingCommand::Close(frame));
        }
        self.cancel.cancel();
        self.emit_closed_once(final_code, trimmed_reason, false);
    }

    fn force_destroy(&self, code: u16, reason: &str) {
        if !self.close_sent.swap(true, Ordering::SeqCst) {
            let safe_code = sanitize_client_close_code(Some(code));
            let frame = CloseFrame {
                code: CloseCode::from(safe_code),
                reason: truncate_utf8(reason, MAX_SOCKET_CLOSE_REASON_BYTES).into(),
            };
            let _ = self.tx.send(OutgoingCommand::Close(Some(frame)));
        }
        self.cancel.cancel();
        self.emit_closed_once(code, reason.to_owned(), false);
    }
}

type HomeEventCallback = Arc<dyn Fn(String) + Send + Sync>;
type ManagedEventsCallback = Arc<dyn Fn(String, String, String) + Send + Sync>;

pub struct ConnectionSocketRelay {
    registry: Arc<ConnectionRegistry>,
    relay: Arc<ConnectionRelay>,
    bridge: Arc<Bridge>,
    log: Logger,
    user_agent: String,
    sessions: Mutex<HashMap<String, Arc<SocketSession>>>,
    next_seq: AtomicU64,
    disposed: AtomicBool,
    on_home_events_disconnected: Mutex<Option<HomeEventCallback>>,
    on_home_events_opened: Mutex<Option<HomeEventCallback>>,
    on_managed_events_disconnected: Mutex<Option<ManagedEventsCallback>>,
    on_managed_events_opened: Mutex<Option<ManagedEventsCallback>>,
}

impl ConnectionSocketRelay {
    pub fn new(
        registry: Arc<ConnectionRegistry>,
        relay: Arc<ConnectionRelay>,
        bridge: Arc<Bridge>,
        log: Logger,
    ) -> Arc<Self> {
        Arc::new(Self {
            registry,
            relay,
            bridge,
            log,
            user_agent: desktop_user_agent(),
            sessions: Mutex::new(HashMap::new()),
            next_seq: AtomicU64::new(1),
            disposed: AtomicBool::new(false),
            on_home_events_disconnected: Mutex::new(None),
            on_home_events_opened: Mutex::new(None),
            on_managed_events_disconnected: Mutex::new(None),
            on_managed_events_opened: Mutex::new(None),
        })
    }

    pub fn set_home_events_hooks(&self, on_disconnected: HomeEventCallback, on_opened: HomeEventCallback) {
        *self.on_home_events_disconnected.lock() = Some(on_disconnected);
        *self.on_home_events_opened.lock() = Some(on_opened);
    }

    pub fn set_managed_events_hooks(
        &self,
        on_disconnected: ManagedEventsCallback,
        on_opened: ManagedEventsCallback,
    ) {
        *self.on_managed_events_disconnected.lock() = Some(on_disconnected);
        *self.on_managed_events_opened.lock() = Some(on_opened);
    }

    fn notify_home_events_disconnected(&self, origin: &str) {
        if self.disposed.load(Ordering::SeqCst) {
            return;
        }
        if let Some(cb) = self.on_home_events_disconnected.lock().clone() {
            cb(origin.to_owned());
        }
    }

    fn notify_home_events_opened(&self, origin: &str) {
        if self.disposed.load(Ordering::SeqCst) {
            return;
        }
        if let Some(cb) = self.on_home_events_opened.lock().clone() {
            cb(origin.to_owned());
        }
    }

    fn notify_managed_events_disconnected(&self, connection_id: &str, managed_key: &str, origin: &str) {
        if self.disposed.load(Ordering::SeqCst) {
            return;
        }
        if let Some(cb) = self.on_managed_events_disconnected.lock().clone() {
            cb(connection_id.to_owned(), managed_key.to_owned(), origin.to_owned());
        }
    }

    fn notify_managed_events_opened(&self, connection_id: &str, managed_key: &str, origin: &str) {
        if self.disposed.load(Ordering::SeqCst) {
            return;
        }
        if let Some(cb) = self.on_managed_events_opened.lock().clone() {
            cb(connection_id.to_owned(), managed_key.to_owned(), origin.to_owned());
        }
    }

    pub async fn socket_open(
        self: &Arc<Self>,
        connection_id: &str,
        kind: SocketKind,
        fields: HashMap<String, String>,
        caller: &Caller,
    ) -> Value {
        if caller.role != Role::Main && (kind != SocketKind::Events || !fields.is_empty()) {
            return json!({ "ok": false, "kind": "refused", "code": "forbidden" });
        }
        if self.disposed.load(Ordering::SeqCst) {
            return json!({ "ok": false, "kind": "unreachable", "code": "disposed" });
        }
        if self.sessions.lock().len() >= DEFAULT_MAX_OPEN_SOCKETS {
            return json!({ "ok": false, "kind": "unreachable", "code": "busy" });
        }

        let Some(connection) = self.registry.get(connection_id) else {
            return json!({ "ok": false, "kind": "unreachable", "code": "unknown_connection" });
        };
        if !connection.approved {
            return json!({ "ok": false, "kind": "unreachable", "code": "unauthorized" });
        }
        if connection.closed {
            return json!({ "ok": false, "kind": "unreachable", "code": "closed" });
        }
        let Some(origin) = connection.origin.clone() else {
            return json!({ "ok": false, "kind": "unreachable", "code": "unreachable" });
        };

        let is_remote = connection.requires_join;
        let is_home_events = kind == SocketKind::Events && connection.id == HOME_CONNECTION_ID;
        let managed_loopback_key =
            if kind == SocketKind::Events && connection.id != HOME_CONNECTION_ID && !is_remote {
                connection.managed_key.clone()
            } else {
                None
            };
        if is_remote {
            if !is_remote_console_origin(&origin) || connection.fingerprint.is_none() {
                return json!({ "ok": false, "kind": "unreachable", "code": "unauthorized" });
            }
        } else if !is_loopback_console_origin(&origin) {
            return json!({ "ok": false, "kind": "unreachable", "code": "unauthorized" });
        }

        let Some(body_fields) = build_ticket_body(kind, &fields) else {
            return json!({ "ok": false, "kind": "refused", "code": "invalid_fields" });
        };

        let Some(creds) = self.registry.snapshot_request_credentials(&connection.id) else {
            return json!({ "ok": false, "kind": "unreachable", "code": "unknown_connection" });
        };

        let Ok(parsed_origin) = Url::parse(&origin) else {
            return json!({ "ok": false, "kind": "unreachable", "code": null });
        };
        let host_header = match parsed_origin.port() {
            Some(p) => format!("{}:{p}", parsed_origin.host_str().unwrap_or_default()),
            None => parsed_origin.host_str().unwrap_or_default().to_owned(),
        };

        let (ticket_path, ws_path, max_incoming) = match kind {
            SocketKind::Chat => (
                CHAT_TICKET_PATH,
                CHAT_WS_PATH,
                DEFAULT_MAX_INCOMING_MESSAGE_BYTES,
            ),
            SocketKind::Events => (
                EVENTS_TICKET_PATH,
                EVENTS_WS_PATH,
                DEFAULT_MAX_INCOMING_MESSAGE_BYTES,
            ),
            SocketKind::RemoteStream => (
                REMOTE_STREAM_VIEWER_TICKET_PATH,
                REMOTE_STREAM_VIEWER_WS_PATH,
                DEFAULT_MAX_INCOMING_MESSAGE_BYTES.max(REMOTE_STREAM_MAX_PACKET_BYTES),
            ),
        };

        let mut req_builder = Request::builder().method(Method::POST).uri(ticket_path);
        if let Some(h) = req_builder.headers_mut() {
            if let Ok(v) = HeaderValue::from_str(&host_header) {
                h.insert(http::header::HOST, v);
            }
            if let Ok(v) = HeaderValue::from_str(&origin) {
                h.insert(http::header::ORIGIN, v);
            }
            h.insert(
                http::header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            );
            h.insert(
                http::header::HeaderName::from_static("sec-fetch-site"),
                HeaderValue::from_static("same-origin"),
            );
            if let Ok(v) = HeaderValue::from_str(&self.user_agent) {
                h.insert(http::header::USER_AGENT, v);
            }
            if is_remote {
                if let Some(ref cookie) = creds.cookie_header {
                    if let Ok(v) = HeaderValue::from_str(cookie) {
                        h.insert(http::header::COOKIE, v);
                    }
                }
            }
            if kind == SocketKind::Events {
                h.insert(
                    http::header::HeaderName::from_static(PRESENCE_NEGOTIATION_HEADER),
                    HeaderValue::from_static(PRESENCE_NEGOTIATION_DESKTOP),
                );
            }
        }
        let body_json = body_fields.to_string();
        let Ok(ticket_req) = req_builder.body(Full::new(Bytes::from(body_json))) else {
            return json!({ "ok": false, "kind": "unreachable", "code": null });
        };

        let ticket_res = match tokio::time::timeout(
            DEFAULT_TICKET_TIMEOUT,
            send_single_pinned(
                &origin,
                if is_remote {
                    connection.fingerprint.as_deref()
                } else {
                    None
                },
                ticket_req,
            ),
        )
        .await
        {
            Ok(Ok(res)) => res,
            Ok(Err(UpstreamError::PinMismatch)) => {
                self.log
                    .info(format!("socket-relay ticket pin mismatch id={}", connection.id));
                return json!({ "ok": false, "kind": "unreachable", "code": "unauthorized" });
            }
            _ => {
                if is_home_events {
                    self.notify_home_events_disconnected(&origin);
                } else if let Some(ref mk) = managed_loopback_key {
                    self.notify_managed_events_disconnected(&connection.id, mk, &origin);
                }
                return json!({ "ok": false, "kind": "unreachable", "code": null });
            }
        };

        let status = ticket_res.status().as_u16();
        if is_remote {
            let set_cookies: Vec<String> = ticket_res
                .headers()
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

        let ticket_body = match tokio::time::timeout(
            DEFAULT_TICKET_TIMEOUT,
            read_incoming_capped(ticket_res.into_body(), MAX_TICKET_RESPONSE_BYTES),
        )
        .await
        {
            Ok(Some(bytes)) => bytes,
            _ => return json!({ "ok": false, "kind": "unreachable", "code": null }),
        };

        let payload = serde_json::from_slice::<Value>(&ticket_body)
            .ok()
            .and_then(|v| v.as_object().cloned());

        if !(200..300).contains(&status) {
            if status == 401 {
                let reason = payload
                    .as_ref()
                    .and_then(|p| p.get("reason"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                if is_remote && reason.is_some() {
                    self.registry.mark_closed(&connection.id);
                    self.close_for_connection(&connection.id);
                    self.relay.cancel_connection(&connection.id, None);
                }
                return json!({ "ok": false, "kind": "unreachable", "code": "unauthorized" });
            }
            let error_code = payload
                .as_ref()
                .and_then(|p| p.get("error"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| format!("http_{status}"));
            if status == 503 || status == 429 || status >= 500 {
                return json!({ "ok": false, "kind": "unreachable", "code": error_code });
            }
            return json!({ "ok": false, "kind": "refused", "code": error_code });
        }

        let Some(payload_map) = payload else {
            return json!({ "ok": false, "kind": "unreachable", "code": "invalid_ticket" });
        };
        let Some(ticket) = payload_map
            .get("ticket")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            return json!({ "ok": false, "kind": "unreachable", "code": "invalid_ticket" });
        };

        // Contract §7.2: strip `ticket` and `ttlMs` from `grant`.
        let mut grant = Map::new();
        for (k, v) in &payload_map {
            if k == "ticket" || k == "ttlMs" {
                continue;
            }
            match v {
                Value::String(_) => {
                    grant.insert(k.clone(), v.clone());
                }
                Value::Number(n) if n.as_f64().is_some_and(f64::is_finite) => {
                    grant.insert(k.clone(), v.clone());
                }
                _ => {}
            }
        }

        // Re-check connection and fresh cookies right before WS upgrade.
        let Some(fresh_conn) = self.registry.get(&connection.id) else {
            return json!({ "ok": false, "kind": "unreachable", "code": "unauthorized" });
        };
        if !fresh_conn.approved || fresh_conn.closed {
            return json!({
                "ok": false,
                "kind": "unreachable",
                "code": if fresh_conn.closed { "closed" } else { "unauthorized" },
            });
        }
        let Some(fresh_origin) = fresh_conn.origin.clone() else {
            return json!({ "ok": false, "kind": "unreachable", "code": "unauthorized" });
        };
        let fresh_creds = self.registry.snapshot_request_credentials(&connection.id);
        let encoded_ticket = utf8_percent_encode(ticket, NON_ALPHANUMERIC).to_string();
        let path_with_query = format!("{ws_path}?ticket={encoded_ticket}");

        let ws_stream = match self
            .open_pinned_ws(
                &fresh_origin,
                if is_remote {
                    fresh_conn.fingerprint.as_deref()
                } else {
                    None
                },
                &path_with_query,
                if is_remote {
                    fresh_creds.as_ref().and_then(|c| c.cookie_header.as_deref())
                } else {
                    None
                },
                max_incoming,
            )
            .await
        {
            Ok(stream) => stream,
            Err(WsOpenFailure::PinMismatch) => {
                self.log
                    .info(format!("socket-relay ws upgrade pin mismatch id={}", connection.id));
                return json!({ "ok": false, "kind": "unreachable", "code": "unauthorized" });
            }
            Err(WsOpenFailure::Unauthorized) => {
                return json!({ "ok": false, "kind": "unreachable", "code": "unauthorized" });
            }
            Err(WsOpenFailure::Unreachable) => {
                if is_home_events {
                    self.notify_home_events_disconnected(&fresh_origin);
                } else if let Some(ref mk) = managed_loopback_key {
                    self.notify_managed_events_disconnected(&connection.id, mk, &fresh_origin);
                }
                return json!({ "ok": false, "kind": "unreachable", "code": null });
            }
        };

        if self.disposed.load(Ordering::SeqCst)
            || self.sessions.lock().len() >= DEFAULT_MAX_OPEN_SOCKETS
        {
            drop(ws_stream);
            return json!({ "ok": false, "kind": "unreachable", "code": "busy" });
        }

        let seq = self.next_seq.fetch_add(1, Ordering::Relaxed);
        let rand_hex = &uuid::Uuid::new_v4().simple().to_string()[..16];
        let socket_id = format!("sock-{seq}-{rand_hex}");

        let (tx, mut rx) = mpsc::unbounded_channel::<OutgoingCommand>();
        let cancel = CancellationToken::new();
        let credit_notify = Arc::new(Notify::new());

        let session = Arc::new(SocketSession {
            socket_id: socket_id.clone(),
            connection_id: connection.id.clone(),
            owner_label: caller.label.clone(),
            kind,
            available_credit: AtomicI64::new(DEFAULT_INITIAL_CREDIT_BYTES),
            max_credit: DEFAULT_INITIAL_CREDIT_BYTES,
            credit_notify: Arc::clone(&credit_notify),
            tx,
            cancel: cancel.clone(),
            closed_emitted: AtomicBool::new(false),
            close_sent: AtomicBool::new(false),
            bridge: Arc::clone(&self.bridge),
        });

        self.sessions
            .lock()
            .insert(socket_id.clone(), Arc::clone(&session));

        if is_home_events {
            self.notify_home_events_opened(&fresh_origin);
        } else if let Some(ref mk) = managed_loopback_key {
            self.notify_managed_events_opened(&connection.id, mk, &fresh_origin);
        }

        let (mut ws_sink, mut ws_read) = ws_stream.split();

        // Writer task: forwards outgoing frames and handles graceful close handshake (1s timeout).
        let writer_cancel = cancel.clone();
        tauri::async_runtime::spawn(async move {
            while let Some(cmd) = rx.recv().await {
                match cmd {
                    OutgoingCommand::Send(msg) => {
                        if ws_sink.send(msg).await.is_err() {
                            writer_cancel.cancel();
                            break;
                        }
                    }
                    OutgoingCommand::Close(frame) => {
                        let _ = tokio::time::timeout(
                            WS_CLOSE_HANDSHAKE_TIMEOUT,
                            ws_sink.send(Message::Close(frame)),
                        )
                        .await;
                        let _ = tokio::time::timeout(
                            WS_CLOSE_HANDSHAKE_TIMEOUT,
                            ws_sink.close(),
                        )
                        .await;
                        break;
                    }
                }
            }
        });

        // Reader task: applies credit-based backpressure and emits `connections.socketMessage` / `socketClosed`.
        let this = Arc::clone(self);
        let read_session = Arc::clone(&session);
        let home_events_origin = is_home_events.then(|| fresh_origin.clone());
        let managed_events_info = managed_loopback_key.map(|mk| (connection.id.clone(), mk, fresh_origin));
        tauri::async_runtime::spawn(async move {
            // Yield so the `socketOpen` reply reaches the document before early frames.
            tokio::task::yield_now().await;

            let (close_code, close_reason, had_error, unexpected) = loop {
                // Backpressure: pause reading from the socket when credit window is exhausted.
                while read_session.available_credit.load(Ordering::Acquire) <= 0 {
                    tokio::select! {
                        biased;
                        _ = read_session.cancel.cancelled() => break,
                        _ = read_session.credit_notify.notified() => {}
                    }
                }
                if read_session.cancel.is_cancelled() {
                    break (1000u16, String::new(), false, false);
                }

                let next = tokio::select! {
                    biased;
                    _ = read_session.cancel.cancelled() => break (1000u16, String::new(), false, false),
                    msg = ws_read.next() => msg,
                };

                match next {
                    Some(Ok(Message::Text(text))) => {
                        let text_str = text.to_string();
                        let byte_len = text_str.len();
                        let cost = (byte_len.max(1)) as i64;
                        read_session
                            .available_credit
                            .fetch_sub(cost, Ordering::AcqRel);
                        read_session.bridge.emit(
                            "connections.socketMessage",
                            json!({
                                "socketId": read_session.socket_id,
                                "data": text_str,
                                "byteLength": byte_len,
                            }),
                            To::Label(&read_session.owner_label),
                        );
                    }
                    Some(Ok(Message::Binary(bin))) => {
                        let byte_len = bin.len();
                        let cost = (byte_len.max(1)) as i64;
                        read_session
                            .available_credit
                            .fetch_sub(cost, Ordering::AcqRel);
                        read_session.bridge.emit(
                            "connections.socketMessage",
                            json!({
                                "socketId": read_session.socket_id,
                                "data": binary(&bin),
                                "byteLength": byte_len,
                            }),
                            To::Label(&read_session.owner_label),
                        );
                    }
                    Some(Ok(Message::Close(frame))) => {
                        let (code, reason) = match frame {
                            Some(f) => (u16::from(f.code), f.reason.to_string()),
                            None => (1005u16, String::new()),
                        };
                        break (code, reason, false, true);
                    }
                    Some(Ok(Message::Ping(_) | Message::Pong(_) | Message::Frame(_))) => {}
                    Some(Err(err)) => {
                        let (code, reason) = map_ws_error_to_close(&err);
                        break (code, reason.to_owned(), true, true);
                    }
                    None => {
                        break (1006u16, String::new(), false, true);
                    }
                }
            };

            {
                let mut sessions = this.sessions.lock();
                if sessions
                    .get(&read_session.socket_id)
                    .is_some_and(|s| Arc::ptr_eq(s, &read_session))
                {
                    sessions.remove(&read_session.socket_id);
                }
            }
            if unexpected {
                if let Some(ref origin) = home_events_origin {
                    this.notify_home_events_disconnected(origin);
                } else if let Some((ref cid, ref mk, ref origin)) = managed_events_info {
                    this.notify_managed_events_disconnected(cid, mk, origin);
                }
            }
            read_session.emit_closed_once(close_code, close_reason, had_error);
        });

        json!({
            "ok": true,
            "socketId": socket_id,
            "grant": Value::Object(grant),
        })
    }

    pub fn socket_send(
        &self,
        socket_id: &str,
        payload: SocketPayload,
        owner_label: &str,
        required_kind: Option<SocketKind>,
    ) -> Value {
        let session = self.sessions.lock().get(socket_id).cloned();
        let Some(session) = session else {
            return json!({ "ok": false });
        };
        if session.owner_label != owner_label {
            return json!({ "ok": false });
        }
        if let Some(req_kind) = required_kind {
            if session.kind != req_kind {
                return json!({ "ok": false });
            }
        }
        json!({ "ok": session.send(payload) })
    }

    pub fn socket_ack(&self, socket_id: &str, bytes: i64, owner_label: &str) -> Value {
        let session = self.sessions.lock().get(socket_id).cloned();
        if let Some(session) = session {
            if session.owner_label == owner_label {
                session.ack(bytes);
            }
        }
        json!({ "ok": true })
    }

    pub fn socket_close(
        &self,
        socket_id: &str,
        code: Option<u16>,
        reason: Option<String>,
        owner_label: &str,
    ) -> Value {
        let session = {
            let mut sessions = self.sessions.lock();
            if sessions
                .get(socket_id)
                .is_some_and(|s| s.owner_label == owner_label)
            {
                sessions.remove(socket_id)
            } else {
                None
            }
        };
        if let Some(session) = session {
            session.close_graceful(code, reason);
        }
        json!({ "ok": true })
    }

    pub fn close_for_connection(&self, connection_id: &str) {
        let to_close: Vec<Arc<SocketSession>> = {
            let mut sessions = self.sessions.lock();
            let ids: Vec<String> = sessions
                .values()
                .filter(|s| s.connection_id == connection_id)
                .map(|s| s.socket_id.clone())
                .collect();
            ids.into_iter()
                .filter_map(|id| sessions.remove(&id))
                .collect()
        };
        for session in to_close {
            session.force_destroy(1001, "connection_closed");
        }
    }

    pub fn close_for_label(&self, owner_label: &str) {
        let to_close: Vec<Arc<SocketSession>> = {
            let mut sessions = self.sessions.lock();
            let ids: Vec<String> = sessions
                .values()
                .filter(|s| s.owner_label == owner_label)
                .map(|s| s.socket_id.clone())
                .collect();
            ids.into_iter()
                .filter_map(|id| sessions.remove(&id))
                .collect()
        };
        for session in to_close {
            session.force_destroy(1001, "document_disposed");
        }
    }

    pub fn dispose(&self) {
        self.disposed.store(true, Ordering::SeqCst);
        let to_close: Vec<Arc<SocketSession>> = {
            let mut sessions = self.sessions.lock();
            sessions.drain().map(|(_, s)| s).collect()
        };
        for session in to_close {
            session.force_destroy(1001, "relay_disposed");
        }
    }

    async fn open_pinned_ws(
        &self,
        origin: &str,
        expected_fingerprint: Option<&str>,
        path_with_query: &str,
        cookie_header: Option<&str>,
        max_incoming_bytes: usize,
    ) -> Result<tokio_tungstenite::WebSocketStream<MaybeTlsStream>, WsOpenFailure> {
        let parsed = Url::parse(origin).map_err(|_| WsOpenFailure::Unreachable)?;
        let is_https = parsed.scheme() == "https";
        let raw_host = parsed.host_str().ok_or(WsOpenFailure::Unreachable)?;
        let hostname = raw_host
            .strip_prefix('[')
            .and_then(|s| s.strip_suffix(']'))
            .unwrap_or(raw_host);
        let port = parsed
            .port_or_known_default()
            .ok_or(WsOpenFailure::Unreachable)?;
        let host_authority = match parsed.port() {
            Some(p) => format!("{raw_host}:{p}"),
            None => raw_host.to_owned(),
        };

        let stream = if is_https {
            let fp = expected_fingerprint.ok_or(WsOpenFailure::PinMismatch)?;
            let tls = tokio::time::timeout(
                DEFAULT_UPGRADE_TIMEOUT,
                connect_pinned_tls(hostname, port, fp),
            )
            .await
            .map_err(|_| WsOpenFailure::Unreachable)?
            .map_err(|e| match e {
                UpstreamError::PinMismatch => WsOpenFailure::PinMismatch,
                _ => WsOpenFailure::Unreachable,
            })?;
            MaybeTlsStream::Tls(Box::new(tls))
        } else {
            let tcp = tokio::time::timeout(
                DEFAULT_UPGRADE_TIMEOUT,
                TcpStream::connect((hostname, port)),
            )
            .await
            .map_err(|_| WsOpenFailure::Unreachable)?
            .map_err(|_| WsOpenFailure::Unreachable)?;
            let _ = tcp.set_nodelay(true);
            MaybeTlsStream::Plain(tcp)
        };

        let ws_scheme = if is_https { "wss" } else { "ws" };
        let ws_uri = format!("{ws_scheme}://{host_authority}{path_with_query}");
        let mut ws_req = ws_uri
            .into_client_request()
            .map_err(|_| WsOpenFailure::Unreachable)?;
        let h = ws_req.headers_mut();
        if let Ok(v) = HeaderValue::from_str(origin) {
            h.insert(http::header::ORIGIN, v);
        }
        h.insert(
            http::header::HeaderName::from_static("sec-fetch-site"),
            HeaderValue::from_static("same-origin"),
        );
        if let Ok(v) = HeaderValue::from_str(&self.user_agent) {
            h.insert(http::header::USER_AGENT, v);
        }
        if let Some(cookie) = cookie_header {
            if let Ok(v) = HeaderValue::from_str(cookie) {
                h.insert(http::header::COOKIE, v);
            }
        }

        let mut cfg = WebSocketConfig::default();
        cfg.max_message_size = Some(max_incoming_bytes);
        cfg.max_frame_size = Some(max_incoming_bytes);

        let (ws_stream, _resp) = tokio::time::timeout(
            DEFAULT_UPGRADE_TIMEOUT,
            client_async_with_config(ws_req, stream, Some(cfg)),
        )
        .await
        .map_err(|_| WsOpenFailure::Unreachable)?
        .map_err(|err| match err {
            WsError::Http(resp) if resp.status().as_u16() == 401 => WsOpenFailure::Unauthorized,
            _ => WsOpenFailure::Unreachable,
        })?;

        Ok(ws_stream)
    }
}

enum WsOpenFailure {
    PinMismatch,
    Unauthorized,
    Unreachable,
}

fn build_ticket_body(kind: SocketKind, raw_fields: &HashMap<String, String>) -> Option<Value> {
    match kind {
        SocketKind::Chat => {
            let obj_id = raw_fields.get("objectiveId")?;
            if obj_id.is_empty() {
                return None;
            }
            Some(json!({
                "objectiveId": obj_id,
                "channel": "chat",
            }))
        }
        SocketKind::Events | SocketKind::RemoteStream => {
            if raw_fields.is_empty() {
                Some(json!({}))
            } else {
                None
            }
        }
    }
}

async fn read_incoming_capped(
    mut body: hyper::body::Incoming,
    max_bytes: usize,
) -> Option<Bytes> {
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

fn sanitize_client_close_code(code: Option<u16>) -> u16 {
    match code {
        None => 1000,
        Some(c) if c == 1000 || (3000..=4999).contains(&c) => c,
        Some(_) => 1000,
    }
}

fn truncate_utf8(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_owned();
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    s[..end].to_owned()
}

fn map_ws_error_to_close(err: &WsError) -> (u16, &'static str) {
    match err {
        WsError::Capacity(CapacityError::MessageTooLong { .. }) => (1009, "message_too_big"),
        WsError::Utf8(_) => (1007, "invalid_utf8"),
        WsError::Protocol(_) => (1002, "protocol_error"),
        _ => (1006, ""),
    }
}

// ─── Bridge argument validators (exact ports of `bridge/connections.ts`) ─────────

pub fn validate_socket_open_args(
    raw: &Value,
) -> Result<(String, SocketKind, HashMap<String, String>), BridgeError> {
    let obj = raw.as_object().ok_or(BridgeError::InvalidArgs)?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| is_valid_connection_id(s))
        .ok_or(BridgeError::InvalidArgs)?;
    let kind = obj
        .get("kind")
        .and_then(Value::as_str)
        .and_then(SocketKind::from_str)
        .ok_or(BridgeError::InvalidArgs)?;
    let fields_obj = obj
        .get("fields")
        .and_then(Value::as_object)
        .ok_or(BridgeError::InvalidArgs)?;

    let mut validated = HashMap::new();
    match kind {
        SocketKind::Chat => {
            if fields_obj.len() > 1 {
                return Err(BridgeError::InvalidArgs);
            }
            for (k, v) in fields_obj {
                if k != "objectiveId" {
                    return Err(BridgeError::InvalidArgs);
                }
                let s = v.as_str().ok_or(BridgeError::InvalidArgs)?;
                if s.encode_utf16().count() > MAX_SOCKET_FIELD_VALUE_LENGTH || s.contains('\0') {
                    return Err(BridgeError::InvalidArgs);
                }
                validated.insert(k.clone(), s.to_owned());
            }
        }
        SocketKind::Events | SocketKind::RemoteStream => {
            if !fields_obj.is_empty() {
                return Err(BridgeError::InvalidArgs);
            }
        }
    }

    Ok((id.to_owned(), kind, validated))
}

pub fn validate_socket_send_args(raw: &Value) -> Result<(String, SocketPayload), BridgeError> {
    let obj = raw.as_object().ok_or(BridgeError::InvalidArgs)?;
    let socket_id = obj
        .get("socketId")
        .and_then(Value::as_str)
        .filter(|s| is_safe_opaque_token(s, MAX_SOCKET_ID_LENGTH))
        .ok_or(BridgeError::InvalidArgs)?;
    let data = obj.get("data").ok_or(BridgeError::InvalidArgs)?;
    if let Some(text) = data.as_str() {
        if text.len() > MAX_SOCKET_OUTGOING_FRAME_BYTES {
            return Err(BridgeError::InvalidArgs);
        }
        return Ok((socket_id.to_owned(), SocketPayload::Text(text.to_owned())));
    }
    if let Some(bytes) = as_binary(data) {
        if bytes.len() > MAX_SOCKET_OUTGOING_FRAME_BYTES {
            return Err(BridgeError::InvalidArgs);
        }
        return Ok((socket_id.to_owned(), SocketPayload::Binary(bytes)));
    }
    Err(BridgeError::InvalidArgs)
}

pub fn validate_socket_ack_args(raw: &Value) -> Result<(String, i64), BridgeError> {
    let obj = raw.as_object().ok_or(BridgeError::InvalidArgs)?;
    let socket_id = obj
        .get("socketId")
        .and_then(Value::as_str)
        .filter(|s| is_safe_opaque_token(s, MAX_SOCKET_ID_LENGTH))
        .ok_or(BridgeError::InvalidArgs)?;
    let bytes = obj
        .get("bytes")
        .and_then(Value::as_i64)
        .filter(|&b| b > 0 && b <= MAX_SOCKET_ACK_BYTES)
        .ok_or(BridgeError::InvalidArgs)?;
    Ok((socket_id.to_owned(), bytes))
}

pub fn validate_socket_close_args(
    raw: &Value,
) -> Result<(String, Option<u16>, Option<String>), BridgeError> {
    let obj = raw.as_object().ok_or(BridgeError::InvalidArgs)?;
    let socket_id = obj
        .get("socketId")
        .and_then(Value::as_str)
        .filter(|s| is_safe_opaque_token(s, MAX_SOCKET_ID_LENGTH))
        .ok_or(BridgeError::InvalidArgs)?;

    let code = match obj.get("code") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let n = v.as_i64().ok_or(BridgeError::InvalidArgs)?;
            if !(1000..=4999).contains(&n) {
                return Err(BridgeError::InvalidArgs);
            }
            Some(n as u16)
        }
    };

    let reason = match obj.get("reason") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let s = v.as_str().ok_or(BridgeError::InvalidArgs)?;
            if s.contains('\0') || s.len() > MAX_SOCKET_CLOSE_REASON_BYTES {
                return Err(BridgeError::InvalidArgs);
            }
            Some(s.to_owned())
        }
    };

    Ok((socket_id.to_owned(), code, reason))
}

/// Validates `connections.socketSendPresence` for `companion-chat`, matching
/// `validatePresenceSend` in `bridge/connections.ts` and `presence/contract.ts`.
pub fn validate_socket_send_presence_args(raw: &Value) -> Result<(String, String), BridgeError> {
    let obj = raw.as_object().ok_or(BridgeError::InvalidArgs)?;
    let socket_id = obj
        .get("socketId")
        .and_then(Value::as_str)
        .filter(|s| is_safe_opaque_token(s, MAX_SOCKET_ID_LENGTH))
        .ok_or(BridgeError::InvalidArgs)?;
    let raw_data = obj.get("data").and_then(Value::as_str).ok_or(BridgeError::InvalidArgs)?;
    if raw_data.len() > EVENTS_WS_MAX_CLIENT_PAYLOAD_BYTES {
        return Err(BridgeError::InvalidArgs);
    }
    let frame: Value = serde_json::from_str(raw_data).map_err(|_| BridgeError::InvalidArgs)?;
    let frame_obj = frame.as_object().ok_or(BridgeError::InvalidArgs)?;
    if frame_obj.len() != 2 {
        return Err(BridgeError::InvalidArgs);
    }
    let event = frame_obj
        .get("event")
        .and_then(Value::as_str)
        .ok_or(BridgeError::InvalidArgs)?;
    let payload = frame_obj.get("data").ok_or(BridgeError::InvalidArgs)?;

    let clean = match event {
        "presence:activity" => validate_presence_activity(payload),
        "presence:cursor" => validate_presence_cursor(payload),
        "presence:click" => validate_presence_click(payload),
        _ => None,
    }
    .ok_or(BridgeError::InvalidArgs)?;

    let encoded = json!({ "event": event, "data": clean }).to_string();
    Ok((socket_id.to_owned(), encoded))
}

fn is_safe_segment_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 120
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn is_presence_surface(s: &str) -> bool {
    matches!(s, "flow" | "world" | "browser" | "companion")
}

fn is_presence_activity_mode(s: &str) -> bool {
    matches!(s, "viewing" | "editing" | "dragging" | "driving" | "idle")
}

fn parse_presence_target_kind(target: &str) -> Option<&'static str> {
    if !is_safe_opaque_token(target, 128) {
        return None;
    }
    let parts: Vec<&str> = target.split(':').collect();
    match parts.as_slice() {
        ["objective", id] if is_safe_segment_id(id) => Some("objective"),
        ["board", id] if is_safe_segment_id(id) => Some("board"),
        ["review", id] if is_safe_segment_id(id) => Some("review-queue"),
        ["conv", scope, id]
            if matches!(*scope, "commander" | "group") && is_safe_segment_id(id) =>
        {
            Some("conversation")
        }
        ["tab", id, epoch]
            if is_safe_segment_id(id)
                && (*epoch == "0"
                    || (epoch.starts_with(|c: char| ('1'..='9').contains(&c))
                        && epoch.bytes().all(|b| b.is_ascii_digit())))
                && epoch.parse::<u64>().is_ok() =>
        {
            Some("browser-tab")
        }
        ["world", id] if is_safe_segment_id(id) => Some("world-room"),
        ["mailbox", id] if is_safe_segment_id(id) => Some("world-mailbox"),
        _ => None,
    }
}

fn is_allowed_target_anchor(target: &str, anchor: &str) -> bool {
    let Some(target_kind) = parse_presence_target_kind(target) else {
        return false;
    };
    if !is_safe_opaque_token(anchor, 128) {
        return false;
    }
    let anchor_kind = if anchor == "viewport" {
        "viewport"
    } else {
        let parts: Vec<&str> = anchor.split(':').collect();
        match parts.as_slice() {
            ["card", id] if is_safe_segment_id(id) => "card",
            ["section", id] if is_safe_segment_id(id) => "section",
            ["entry", id] if is_safe_segment_id(id) => "entry",
            ["signpost", id] if is_safe_segment_id(id) => "signpost",
            _ => return false,
        }
    };
    matches!(
        (target_kind, anchor_kind),
        ("objective", "section")
            | ("board", "card")
            | ("conversation", "entry")
            | ("browser-tab", "viewport")
            | ("world-room", "signpost")
    )
}

fn validate_point(v: &Value) -> Option<(f64, f64)> {
    let obj = v.as_object()?;
    if obj.len() != 2 {
        return None;
    }
    let u = obj.get("u")?.as_f64()?;
    let vv = obj.get("v")?.as_f64()?;
    if u.is_finite() && (0.0..=1.0).contains(&u) && vv.is_finite() && (0.0..=1.0).contains(&vv) {
        Some((u, vv))
    } else {
        None
    }
}

fn validate_presence_activity(raw: &Value) -> Option<Value> {
    let obj = raw.as_object()?;
    if obj.len() != 5 || obj.get("v")?.as_i64()? != 1 {
        return None;
    }
    let seq = obj.get("seq")?.as_i64()?;
    if seq < 1 {
        return None;
    }
    let surface = obj.get("surface")?.as_str()?;
    if !is_presence_surface(surface) {
        return None;
    }
    let mode = obj.get("mode")?.as_str()?;
    if !is_presence_activity_mode(mode) {
        return None;
    }
    let target_val = obj.get("target")?;
    let target = match target_val {
        Value::Null => None,
        Value::String(s) if mode != "idle" && parse_presence_target_kind(s).is_some() => {
            Some(s.as_str())
        }
        _ => return None,
    };
    Some(json!({
        "v": 1,
        "seq": seq,
        "surface": surface,
        "target": target,
        "mode": mode,
    }))
}

fn validate_presence_cursor(raw: &Value) -> Option<Value> {
    let obj = raw.as_object()?;
    if obj.get("v")?.as_i64()? != 1 {
        return None;
    }
    let seq = obj.get("seq")?.as_i64()?;
    if seq < 1 {
        return None;
    }
    let surface = obj.get("surface")?.as_str()?;
    if !is_presence_surface(surface) {
        return None;
    }
    let target = obj.get("target")?.as_str()?;
    parse_presence_target_kind(target)?;
    let visible = obj.get("visible")?.as_bool()?;
    if !visible {
        if obj.len() != 5 {
            return None;
        }
        return Some(json!({
            "v": 1,
            "seq": seq,
            "surface": surface,
            "target": target,
            "visible": false,
        }));
    }
    if obj.len() != 7 {
        return None;
    }
    let anchor = obj.get("anchor")?.as_str()?;
    if !is_allowed_target_anchor(target, anchor) {
        return None;
    }
    let (u, v) = validate_point(obj.get("point")?)?;
    Some(json!({
        "v": 1,
        "seq": seq,
        "surface": surface,
        "target": target,
        "anchor": anchor,
        "point": { "u": u, "v": v },
        "visible": true,
    }))
}

fn validate_presence_click(raw: &Value) -> Option<Value> {
    let obj = raw.as_object()?;
    if obj.len() != 6 || obj.get("v")?.as_i64()? != 1 {
        return None;
    }
    let seq = obj.get("seq")?.as_i64()?;
    if seq < 1 {
        return None;
    }
    let surface = obj.get("surface")?.as_str()?;
    if !is_presence_surface(surface) {
        return None;
    }
    let target = obj.get("target")?.as_str()?;
    parse_presence_target_kind(target)?;
    let anchor = obj.get("anchor")?.as_str()?;
    if !is_allowed_target_anchor(target, anchor) {
        return None;
    }
    let (u, v) = validate_point(obj.get("point")?)?;
    Some(json!({
        "v": 1,
        "seq": seq,
        "surface": surface,
        "target": target,
        "anchor": anchor,
        "point": { "u": u, "v": v },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_socket_args_and_presence_frames() {
        assert!(validate_socket_open_args(&json!({
            "id": "home",
            "kind": "chat",
            "fields": { "objectiveId": "obj-1" }
        }))
        .is_ok());
        // Extra fields rejected
        assert!(validate_socket_open_args(&json!({
            "id": "home",
            "kind": "chat",
            "fields": { "objectiveId": "obj-1", "extra": "x" }
        }))
        .is_err());
        // Events fields must be empty
        assert!(validate_socket_open_args(&json!({
            "id": "home",
            "kind": "events",
            "fields": { "objectiveId": "obj-1" }
        }))
        .is_err());

        // Presence activity valid
        let act = json!({
            "event": "presence:activity",
            "data": { "v": 1, "seq": 1, "surface": "companion", "target": "conv:commander:abc", "mode": "viewing" }
        })
        .to_string();
        assert!(validate_socket_send_presence_args(&json!({
            "socketId": "sock-1",
            "data": act,
        }))
        .is_ok());

        // Invalid idle with non-null target rejected
        let bad = json!({
            "event": "presence:activity",
            "data": { "v": 1, "seq": 1, "surface": "companion", "target": "conv:commander:abc", "mode": "idle" }
        })
        .to_string();
        assert!(validate_socket_send_presence_args(&json!({
            "socketId": "sock-1",
            "data": bad,
        }))
        .is_err());
    }
}
