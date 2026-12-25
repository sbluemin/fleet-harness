//! Browser-less execution host channel (`/api/v1/desktop/browser/{events,relay}`).
//!
//! Fleet Console decides whether a managing Desktop execution host is connected (and therefore
//! whether `fleet-record` / Computer Use window recording is available) by observing this channel
//! (`server.ts:readExecutionHost`). Because Fleet Console Newer omits Fleet Browser, this module
//! keeps the channel open with `hello` identity only:
//! - Omits `x-fleet-browser-capabilities` so Console never enables browser tab recording
//!   (`supportsRecord === false`) and allows only Computer Use window recording.
//! - Rejects any incoming browser view attach request immediately with `detached` and any
//!   command immediately with `"Fleet Browser is not available in this desktop app"` so callers
//!   fail fast instead of waiting for attach/command timeouts.

use std::{
    collections::{HashMap, HashSet},
    ffi::CStr,
    sync::Arc,
    time::Duration,
};

use futures_util::StreamExt;
use parking_lot::Mutex;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use crate::core::{log::Logger, types::ManagedConnection};

use super::computer_use::is_loopback_console_origin;

const EVENTS_PATH: &str = "/api/v1/desktop/browser/events";
const RELAY_PATH: &str = "/api/v1/desktop/browser/relay";
const SNAPSHOT_EVENT: &str = "desktop:browser";
const COMMANDS_EVENT: &str = "desktop:browser:commands";
const OWNER_HEADER: &str = "x-fleet-browser-owner";
const UNAVAILABLE_ERROR: &str = "Fleet Browser is not available in this desktop app";

const POST_TIMEOUT_MS: u64 = 5_000;
const RELAY_RETRY_MS: u64 = 500;
const RELAY_MAX_RETRIES: u32 = 4;
const MAX_SSE_BUFFER_BYTES: usize = 16 * 1024 * 1024;
const MAX_EXECUTED_HISTORY: usize = 2048;

struct ManagedEntry {
    connection: ManagedConnection,
    cancel: CancellationToken,
}

pub struct ExecutionHost {
    app_version: String,
    log: Logger,
    client: reqwest::Client,
    managed: Mutex<HashMap<String, ManagedEntry>>,
    stopped: Mutex<bool>,
}

impl ExecutionHost {
    pub fn new(app_version: String, log: Logger) -> Arc<Self> {
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("reqwest client");
        Arc::new(Self {
            app_version,
            log,
            client,
            managed: Mutex::new(HashMap::new()),
            stopped: Mutex::new(false),
        })
    }

    pub fn sync(self: &Arc<Self>, connections: &[ManagedConnection]) {
        if *self.stopped.lock() {
            return;
        }
        let mut next: HashMap<String, ManagedConnection> = connections
            .iter()
            .filter(|c| is_loopback_console_origin(&c.origin))
            .map(|c| (c.key.clone(), c.clone()))
            .collect();

        let mut managed = self.managed.lock();
        let keys: Vec<String> = managed.keys().cloned().collect();
        for key in keys {
            if let Some(arriving) = next.get(&key) {
                if managed
                    .get(&key)
                    .is_some_and(|entry| &entry.connection == arriving)
                {
                    next.remove(&key);
                    continue;
                }
            }
            if let Some(entry) = managed.remove(&key) {
                entry.cancel.cancel();
            }
        }

        for (key, connection) in next {
            let cancel = CancellationToken::new();
            managed.insert(
                key,
                ManagedEntry {
                    connection: connection.clone(),
                    cancel: cancel.clone(),
                },
            );
            let host = self.clone();
            tokio::spawn(async move {
                host.connect_loop(connection, cancel).await;
            });
        }
    }

    pub async fn stop(&self) {
        *self.stopped.lock() = true;
        let cancels: Vec<CancellationToken> = {
            let mut managed = self.managed.lock();
            managed.drain().map(|(_, entry)| entry.cancel).collect()
        };
        for cancel in cancels {
            cancel.cancel();
        }
    }

    async fn connect_loop(
        self: Arc<Self>,
        connection: ManagedConnection,
        lifetime: CancellationToken,
    ) {
        let mut failures: u32 = 0;
        while !lifetime.is_cancelled() {
            let healthy = self.run_once(&connection, &lifetime).await;
            if lifetime.is_cancelled() {
                break;
            }
            if healthy {
                failures = 0;
            }
            let exp = failures.min(5);
            failures = failures.saturating_add(1);
            let delay_ms = (1_000u64 << exp).min(30_000);
            tokio::select! {
                _ = lifetime.cancelled() => break,
                _ = tokio::time::sleep(Duration::from_millis(delay_ms)) => {}
            }
        }
    }

    async fn run_once(
        &self,
        connection: &ManagedConnection,
        lifetime: &CancellationToken,
    ) -> bool {
        let hello = build_hello_relay(&self.app_version, &connection.access_path);
        let _ = self.post_relay(connection, &hello, lifetime).await;
        if lifetime.is_cancelled() {
            return false;
        }

        let url = format!("{}{}", connection.origin, EVENTS_PATH);
        let req = self
            .client
            .get(&url)
            .header("Accept", "text/event-stream")
            .header("Authorization", format!("Bearer {}", connection.token))
            .header(OWNER_HEADER, &connection.owner_id);
        // Intentionally omit `x-fleet-browser-capabilities` so Console sees neither `record`
        // (browser tab recording stays disabled) nor `command-delta`.

        let resp = tokio::select! {
            _ = lifetime.cancelled() => return false,
            r = req.send() => match r {
                Ok(resp) => resp,
                Err(err) => {
                    self.log.info(format!("execution host stream connect failed: {err}"));
                    return false;
                }
            }
        };

        if !resp.status().is_success() {
            self.log.info(format!(
                "execution host stream rejected status={}",
                resp.status().as_u16()
            ));
            return false;
        }

        let mut state = StreamState::default();
        let mut buffer = String::new();
        let mut stream = resp.bytes_stream();

        loop {
            let chunk = tokio::select! {
                _ = lifetime.cancelled() => return true,
                next = stream.next() => match next {
                    Some(Ok(bytes)) => bytes,
                    Some(Err(err)) => {
                        self.log.info(format!("execution host stream read error: {err}"));
                        return true;
                    }
                    None => return true,
                }
            };

            let piece = String::from_utf8_lossy(&chunk);
            if buffer.len() + piece.len() > MAX_SSE_BUFFER_BYTES {
                self.log.error("execution host SSE buffer exceeded limit; reconnecting");
                return true;
            }
            buffer.push_str(&piece);

            while let Some((event_name, data)) = take_sse_frame(&mut buffer) {
                if event_name != SNAPSHOT_EVENT && event_name != COMMANDS_EVENT {
                    continue;
                }
                let Ok(payload) = serde_json::from_str::<Value>(&data) else {
                    continue;
                };
                let decision = state.process_event(&event_name, &payload);
                if decision.resend_hello {
                    let _ = self.post_relay(connection, &hello, lifetime).await;
                }
                if let Some(reply) = decision.relay_body {
                    let _ = self.post_relay(connection, &reply, lifetime).await;
                }
            }
        }
    }

    async fn post_relay(
        &self,
        connection: &ManagedConnection,
        body: &Value,
        lifetime: &CancellationToken,
    ) -> bool {
        let url = format!("{}{}", connection.origin, RELAY_PATH);
        for attempt in 0..=RELAY_MAX_RETRIES {
            if lifetime.is_cancelled() {
                return false;
            }
            let req = self
                .client
                .post(&url)
                .timeout(Duration::from_millis(POST_TIMEOUT_MS))
                .header("Content-Type", "application/json")
                .header("Origin", &connection.origin)
                .header("Authorization", format!("Bearer {}", connection.token))
                .header(OWNER_HEADER, &connection.owner_id)
                .json(body);

            let res = tokio::select! {
                _ = lifetime.cancelled() => return false,
                r = req.send() => r,
            };

            match res {
                Ok(resp) if resp.status().is_success() => return true,
                Ok(resp) if resp.status().as_u16() == 400 => {
                    self.log.info("execution host relay rejected status=400");
                    return false;
                }
                Ok(resp) => {
                    self.log.info(format!(
                        "execution host relay rejected status={}",
                        resp.status().as_u16()
                    ));
                }
                Err(err) => {
                    self.log.info(format!("execution host relay failed: {err}"));
                }
            }

            if attempt < RELAY_MAX_RETRIES {
                tokio::select! {
                    _ = lifetime.cancelled() => return false,
                    _ = tokio::time::sleep(Duration::from_millis(RELAY_RETRY_MS)) => {}
                }
            }
        }
        false
    }
}

#[derive(Default)]
struct StreamState {
    epoch: Option<String>,
    generation: i64,
    has_snapshot: bool,
    detached_views: HashSet<String>,
    executed_commands: HashSet<i64>,
    closed_surfaces: HashSet<String>,
}

struct EventDecision {
    resend_hello: bool,
    relay_body: Option<Value>,
}

impl StreamState {
    fn process_event(&mut self, event_name: &str, payload: &Value) -> EventDecision {
        let mut resend_hello = false;

        if event_name == SNAPSHOT_EVENT {
            let next_epoch = payload
                .get("epoch")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            if self.has_snapshot && next_epoch != self.epoch {
                self.reset_lifetime();
                resend_hello = true;
            }
            if !self.has_snapshot || resend_hello {
                self.epoch = next_epoch;
                self.generation = -1;
            }

            if let Some(gen) = payload.get("generation").and_then(Value::as_i64) {
                if self.has_snapshot && gen < self.generation {
                    return EventDecision {
                        resend_hello,
                        relay_body: None,
                    };
                }
                self.generation = gen;
            }
            self.has_snapshot = true;
        } else if event_name == COMMANDS_EVENT {
            if !self.has_snapshot {
                return EventDecision {
                    resend_hello: false,
                    relay_body: None,
                };
            }
            let delta_epoch = payload.get("epoch").and_then(Value::as_str);
            if delta_epoch != self.epoch.as_deref() {
                return EventDecision {
                    resend_hello: false,
                    relay_body: None,
                };
            }
            if let Some(gen) = payload.get("generation").and_then(Value::as_i64) {
                if gen < self.generation {
                    return EventDecision {
                        resend_hello: false,
                        relay_body: None,
                    };
                }
                self.generation = gen;
            }
        }

        let mut detached: Vec<String> = Vec::new();
        if event_name == SNAPSHOT_EVENT {
            let mut present_ids: HashSet<String> = HashSet::new();
            if let Some(views) = payload.get("views").and_then(Value::as_array) {
                for view in views {
                    if let Some(id) = view.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                        present_ids.insert(id.to_string());
                        if self.detached_views.insert(id.to_string()) {
                            detached.push(id.to_string());
                        }
                    }
                }
            }
            self.detached_views.retain(|id| present_ids.contains(id));
        }

        let mut results: Vec<Value> = Vec::new();
        if let Some(commands) = payload.get("commands").and_then(Value::as_array) {
            for cmd in commands {
                if let Some(id) = cmd.get("id").and_then(Value::as_i64) {
                    if self.executed_commands.len() >= MAX_EXECUTED_HISTORY {
                        self.executed_commands.clear();
                    }
                    if self.executed_commands.insert(id) {
                        results.push(json!({
                            "id": id,
                            "error": UNAVAILABLE_ERROR,
                        }));
                    }
                }
            }
        }

        let mut surface_close: Option<Value> = None;
        if event_name == SNAPSHOT_EVENT {
            if let Some(surface_id) = payload
                .get("surface")
                .and_then(|s| s.get("id"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                if self.closed_surfaces.insert(surface_id.to_string()) {
                    surface_close = Some(json!({
                        "id": surface_id,
                        "status": "closed",
                    }));
                }
            } else {
                self.closed_surfaces.clear();
            }
        }

        let mut body = serde_json::Map::new();
        if !detached.is_empty() {
            body.insert("detached".into(), json!(detached));
        }
        if !results.is_empty() {
            body.insert("results".into(), Value::Array(results));
        }
        if let Some(surface) = surface_close {
            body.insert("surface".into(), surface);
        }

        EventDecision {
            resend_hello,
            relay_body: if body.is_empty() {
                None
            } else {
                Some(Value::Object(body))
            },
        }
    }

    fn reset_lifetime(&mut self) {
        self.epoch = None;
        self.generation = -1;
        self.has_snapshot = false;
        self.detached_views.clear();
        self.executed_commands.clear();
        self.closed_surfaces.clear();
    }
}

fn build_hello_relay(app_version: &str, access_path: &str) -> Value {
    let product = format!("FleetDesktop/{app_version}");
    let mut hello = serde_json::Map::new();
    hello.insert("product".into(), json!(product));
    hello.insert("userAgent".into(), json!(product));
    if let Some(label) = host_label() {
        hello.insert("hostLabel".into(), json!(label));
    }
    hello.insert("platform".into(), json!(current_platform()));
    if matches!(access_path, "loopback" | "wsl") {
        hello.insert("accessPath".into(), json!(access_path));
    }
    json!({ "hello": Value::Object(hello) })
}

fn current_platform() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "darwin"
    }
    #[cfg(target_os = "windows")]
    {
        "win32"
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        "linux"
    }
}

fn host_label() -> Option<String> {
    let mut buf = [0u8; 256];
    let rc = unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) };
    if rc != 0 {
        return None;
    }
    buf[buf.len() - 1] = 0;
    let raw = unsafe { CStr::from_ptr(buf.as_ptr().cast()) }.to_string_lossy();
    let trimmed_local = if raw.len() >= 6 && raw[raw.len() - 6..].eq_ignore_ascii_case(".local") {
        &raw[..raw.len() - 6]
    } else {
        raw.as_ref()
    };
    let clean: String = trimmed_local
        .trim()
        .chars()
        .filter(|&c| !matches!(c, '/' | '\\') && (c as u32) >= 0x20 && (c as u32) != 0x7f)
        .take(128)
        .collect();
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

fn take_sse_frame(buffer: &mut String) -> Option<(String, String)> {
    let (sep_idx, sep_len) = find_frame_separator(buffer)?;
    let raw_frame = buffer[..sep_idx].to_string();
    buffer.drain(..sep_idx + sep_len);

    let mut event_name = String::from("message");
    let mut data_lines: Vec<String> = Vec::new();
    for raw_line in raw_frame.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if line.is_empty() || line.starts_with(':') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("event:") {
            event_name = rest.trim().to_string();
        } else if let Some(rest) = line.strip_prefix("data:") {
            let val = rest.strip_prefix(' ').unwrap_or(rest);
            data_lines.push(val.to_string());
        }
    }
    if data_lines.is_empty() {
        return Some((String::new(), String::new()));
    }
    Some((event_name, data_lines.join("\n")))
}

fn find_frame_separator(s: &str) -> Option<(usize, usize)> {
    let lf = s.find("\n\n").map(|i| (i, 2));
    let crlf = s.find("\r\n\r\n").map(|i| (i, 4));
    match (lf, crlf) {
        (Some(a), Some(b)) => Some(if a.0 <= b.0 { a } else { b }),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_views_and_commands_fast_without_retriggering_or_looping() {
        let hello = build_hello_relay("0.93.3", "loopback");
        assert_eq!(hello["hello"]["platform"], "darwin");
        assert_eq!(hello["hello"]["accessPath"], "loopback");
        assert_eq!(hello["hello"]["product"], "FleetDesktop/0.93.3");

        let mut state = StreamState::default();
        let snap1 = json!({
            "generation": 1,
            "epoch": "ep-1",
            "views": [{ "id": "view-1", "objectiveId": "global", "partition": "p", "visible": false, "url": "about:blank" }],
            "commands": [{ "id": 7, "viewId": "shell", "method": "Fleet.chromeProfiles", "params": {} }],
            "surface": { "id": "surface-1", "browserId": "global", "mode": "pane" }
        });
        let d1 = state.process_event(SNAPSHOT_EVENT, &snap1);
        assert!(!d1.resend_hello);
        let body = d1.relay_body.expect("relay body");
        assert_eq!(body["detached"], json!(["view-1"]));
        assert_eq!(
            body["results"],
            json!([{ "id": 7, "error": UNAVAILABLE_ERROR }])
        );
        assert_eq!(body["surface"], json!({ "id": "surface-1", "status": "closed" }));

        // Replayed snapshot with same view/command does not loop.
        let d2 = state.process_event(SNAPSHOT_EVENT, &snap1);
        assert!(d2.relay_body.is_none());

        // New Console epoch resets state and asks to resend hello.
        let snap2 = json!({
            "generation": 0,
            "epoch": "ep-2",
            "views": [],
            "commands": []
        });
        let d3 = state.process_event(SNAPSHOT_EVENT, &snap2);
        assert!(d3.resend_hello);
        assert!(d3.relay_body.is_none());
    }
}
