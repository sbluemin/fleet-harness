//! Shell capability publisher for managed home (`PUT /api/v1/desktop/shell`) and remote servers.
//! Mirrors `runtime/fleet-desktop/src/remote-shell-publisher.ts`,
//! `runtime/fleet-desktop/src/home-shell-republisher.ts`, and `main.ts:publishShellHome`.
//!
//! Fleet Browser capabilities removed:
//! - `browser-surface-spaces` (`DESKTOP_BROWSER_SURFACE_CAPABILITY`)
//! - `browser-viewer-shell` (`DESKTOP_BROWSER_VIEWER_CAPABILITY`)
//! - `browser-remote-control` (`DESKTOP_BROWSER_REMOTE_CONTROL_CAPABILITY`)
//! Retained capability:
//! - `local-fonts`

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use bytes::Bytes;
use http::{
    header::{HeaderName, HeaderValue},
    Method, Request,
};
use http_body_util::{BodyExt, Full};
use parking_lot::Mutex;
use serde_json::{json, Value};
use tauri::async_runtime::JoinHandle;
use tokio::sync::Mutex as AsyncMutex;
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::core::{log::Logger, ports::ManagedConsoles, types::ManagedConnection};

use super::{
    registry::{
        is_loopback_console_origin, is_remote_console_origin, ConnectionRegistry,
        RegisteredConnection, HOME_CONNECTION_ID,
    },
    relay::{desktop_user_agent, DESKTOP_BROWSER_OWNER_HEADER},
    tls::send_single_pinned,
};

pub const DESKTOP_SHELL_PATH: &str = "/api/v1/desktop/shell";

/// Shell capabilities published to local and remote Consoles.
/// Only Fleet Browser capabilities (`browser-surface-spaces`, `browser-viewer-shell`,
/// `browser-remote-control`) are omitted.
pub const DESKTOP_SHELL_CAPABILITIES: &[&str] = &["local-fonts"];

const PUBLISH_TIMEOUT: Duration = Duration::from_secs(5);
const CLEAR_TIMEOUT: Duration = Duration::from_secs(2);
const FAILURE_BACKOFF_BASE_MS: u64 = 30_000;
const FAILURE_BACKOFF_MAX_MS: u64 = 5 * 60_000;
const RECONCILE_DEBOUNCE: Duration = Duration::from_millis(250);

fn backoff_duration(consecutive_failures: u32) -> Duration {
    let shift = consecutive_failures.saturating_sub(1).min(8);
    let ms = FAILURE_BACKOFF_BASE_MS
        .saturating_mul(1u64 << shift)
        .min(FAILURE_BACKOFF_MAX_MS);
    Duration::from_millis(ms)
}

/// Executes `PUT /api/v1/desktop/shell` against a managed loopback Console using its lock token and owner ID.
/// Never sends lock tokens or owner headers to remote origins.
pub async fn publish_shell_home_once(
    connection: &ManagedConnection,
    home_origin: &str,
    app_version: &str,
    log: &Logger,
) -> &'static str {
    if !is_loopback_console_origin(&connection.origin) {
        return "rejected";
    }
    let Ok(parsed) = Url::parse(&connection.origin) else {
        return "rejected";
    };
    let host_header = match parsed.port() {
        Some(p) => format!("{}:{p}", parsed.host_str().unwrap_or_default()),
        None => parsed.host_str().unwrap_or_default().to_owned(),
    };

    let put = |body: Value| {
        let origin = connection.origin.clone();
        let host = host_header.clone();
        let token = connection.token.clone();
        let owner_id = connection.owner_id.clone();
        async move {
            let mut builder = Request::builder()
                .method(Method::PUT)
                .uri(DESKTOP_SHELL_PATH)
                .header(http::header::HOST, host)
                .header(http::header::ORIGIN, &origin)
                .header(http::header::CONTENT_TYPE, "application/json");
            if let Ok(v) = HeaderValue::from_str(&format!("Bearer {token}")) {
                builder = builder.header(http::header::AUTHORIZATION, v);
            }
            if let Ok(v) = HeaderValue::from_str(&owner_id) {
                builder = builder.header(HeaderName::from_static(DESKTOP_BROWSER_OWNER_HEADER), v);
            }
            let req = builder
                .body(Full::new(Bytes::from(body.to_string())))
                .map_err(|_| ())?;
            let res = tokio::time::timeout(PUBLISH_TIMEOUT, send_single_pinned(&origin, None, req))
                .await
                .map_err(|_| ())?
                .map_err(|_| ())?;
            let status = res.status().as_u16();
            let _ = res.into_body().collect().await;
            Ok::<u16, ()>(status)
        }
    };

    let first = match put(json!({ "homeOrigin": home_origin })).await {
        Ok(status) => status,
        Err(_) => {
            log.error("shell home publish failed");
            return "failed";
        }
    };
    if first == 401 {
        return "unauthorized";
    }
    if !(200..300).contains(&first) {
        log.error(format!("shell home publish rejected status={first}"));
        return "rejected";
    }

    // Layer version and non-browser capabilities; fall back to version-only if an older Console returns 400.
    let capable = put(json!({
        "homeOrigin": home_origin,
        "version": app_version,
        "capabilities": DESKTOP_SHELL_CAPABILITIES,
    }))
    .await;
    if let Ok(400) = capable {
        let versioned = put(json!({
            "homeOrigin": home_origin,
            "version": app_version,
        }))
        .await;
        if let Ok(status) = versioned {
            if !(200..300).contains(&status) && status != 400 {
                log.error(format!("shell version publish rejected status={status}"));
            }
        }
    } else if let Ok(status) = capable {
        if !(200..300).contains(&status) {
            log.error(format!("shell version publish rejected status={status}"));
        }
    }

    "accepted"
}

// ─── Home Shell Republisher ───────────────────────────────────────────────────

struct WslPublishSlot {
    connection: Option<ManagedConnection>,
    origin: String,
    last_published_origin: Option<String>,
    last_published_token: Option<String>,
    last_published_home_origin: Option<String>,
    relay_disconnected: bool,
    failed_origin: Option<String>,
    failed_token: Option<String>,
    last_failure_outcome: Option<&'static str>,
    consecutive_failures: u32,
    next_retry_at: Option<Instant>,
}

impl WslPublishSlot {
    fn new(origin: String) -> Self {
        Self {
            connection: None,
            origin,
            last_published_origin: None,
            last_published_token: None,
            last_published_home_origin: None,
            relay_disconnected: false,
            failed_origin: None,
            failed_token: None,
            last_failure_outcome: None,
            consecutive_failures: 0,
            next_retry_at: None,
        }
    }

    fn reset_backoff(&mut self) {
        self.failed_origin = None;
        self.failed_token = None;
        self.last_failure_outcome = None;
        self.consecutive_failures = 0;
        self.next_retry_at = None;
    }

    fn in_backoff(&self, origin: &str, token: Option<&str>) -> bool {
        if self.consecutive_failures == 0 || self.failed_origin.as_deref() != Some(origin) {
            return false;
        }
        if let (Some(t), Some(ft)) = (token, self.failed_token.as_deref()) {
            if ft != t {
                return false;
            }
        }
        self.next_retry_at.is_some_and(|until| Instant::now() < until)
    }
}

struct HomeRepublisherState {
    active_origin: Option<String>,
    last_published_origin: Option<String>,
    last_published_token: Option<String>,
    saw_absent: bool,
    relay_disconnected: bool,
    failed_origin: Option<String>,
    failed_token: Option<String>,
    last_failure_outcome: Option<&'static str>,
    consecutive_failures: u32,
    next_retry_at: Option<Instant>,
    reconcile_task: Option<JoinHandle<()>>,
    wsl_slots: HashMap<String, WslPublishSlot>,
}

impl HomeRepublisherState {
    fn reset_backoff(&mut self) {
        self.failed_origin = None;
        self.failed_token = None;
        self.last_failure_outcome = None;
        self.consecutive_failures = 0;
        self.next_retry_at = None;
    }

    fn in_backoff(&self, origin: &str, token: Option<&str>) -> bool {
        if self.consecutive_failures == 0 || self.failed_origin.as_deref() != Some(origin) {
            return false;
        }
        if let (Some(t), Some(ft)) = (token, self.failed_token.as_deref()) {
            if ft != t {
                return false;
            }
        }
        self.next_retry_at.is_some_and(|until| Instant::now() < until)
    }
}

pub struct HomeShellRepublisher {
    managed: Arc<dyn ManagedConsoles>,
    app_version: String,
    log: Logger,
    disposed: AtomicBool,
    state: Mutex<HomeRepublisherState>,
    work_lock: AsyncMutex<()>,
}

impl HomeShellRepublisher {
    pub fn new(managed: Arc<dyn ManagedConsoles>, app_version: String, log: Logger) -> Arc<Self> {
        Arc::new(Self {
            managed,
            app_version,
            log,
            disposed: AtomicBool::new(false),
            state: Mutex::new(HomeRepublisherState {
                active_origin: None,
                last_published_origin: None,
                last_published_token: None,
                saw_absent: false,
                relay_disconnected: false,
                failed_origin: None,
                failed_token: None,
                last_failure_outcome: None,
                consecutive_failures: 0,
                next_retry_at: None,
                reconcile_task: None,
                wsl_slots: HashMap::new(),
            }),
            work_lock: AsyncMutex::new(()),
        })
    }

    pub async fn note_active_origin(self: &Arc<Self>, origin: String) -> &'static str {
        let _guard = self.work_lock.lock().await;
        if self.disposed.load(Ordering::SeqCst) {
            return "rejected";
        }
        {
            let mut st = self.state.lock();
            if st.active_origin.as_deref() != Some(origin.as_str()) {
                st.reset_backoff();
            }
            st.active_origin = Some(origin.clone());
            st.saw_absent = false;
        }
        let outcome = self.run_publish(&origin, "active-origin", None).await;
        self.flush_tracked_wsl_for_active_origin("home-origin-active", true)
            .await;
        outcome
    }

    pub async fn observe_managed_home(self: &Arc<Self>, home: Option<ManagedConnection>) {
        let _guard = self.work_lock.lock().await;
        if self.disposed.load(Ordering::SeqCst) {
            return;
        }
        let Some(home) = home else {
            let mut st = self.state.lock();
            st.saw_absent = true;
            st.last_published_origin = None;
            st.last_published_token = None;
            st.reset_backoff();
            return;
        };

        let (home_origin_changed, maybe_reason) = {
            let mut st = self.state.lock();
            let home_origin_changed = st.active_origin.as_deref() != Some(home.origin.as_str());
            let same_published = !st.saw_absent
                && st.last_published_origin.as_deref() == Some(home.origin.as_str())
                && st.last_published_token.as_deref() == Some(home.token.as_str());
            if same_published {
                st.active_origin = Some(home.origin.clone());
                st.relay_disconnected = false;
                (home_origin_changed, None)
            } else {
                let origin_changed = st
                    .active_origin
                    .as_deref()
                    .is_some_and(|prev| prev != home.origin.as_str());
                let restarted = st.saw_absent
                    || origin_changed
                    || st
                        .last_published_origin
                        .as_deref()
                        .is_some_and(|p| p != home.origin.as_str())
                    || st
                        .last_published_token
                        .as_deref()
                        .is_some_and(|t| t != home.token.as_str());
                if restarted {
                    st.reset_backoff();
                    st.active_origin = Some(home.origin.clone());
                    st.saw_absent = false;
                    (home_origin_changed, Some("managed-home-restarted"))
                } else if st.in_backoff(&home.origin, Some(&home.token)) {
                    st.active_origin = Some(home.origin.clone());
                    (home_origin_changed, None)
                } else {
                    let was_disc = st.relay_disconnected;
                    st.active_origin = Some(home.origin.clone());
                    st.saw_absent = false;
                    let reason = if was_disc {
                        "relay-recovered"
                    } else {
                        "managed-home-proven"
                    };
                    (home_origin_changed, Some(reason))
                }
            }
        };

        if let Some(reason) = maybe_reason {
            let origin = home.origin.clone();
            let _ = self.run_publish(&origin, reason, Some(home)).await;
        }
        if home_origin_changed {
            self.flush_tracked_wsl_for_active_origin("home-origin-changed", false)
                .await;
        }
    }

    /// 1st signal (WSL): settled proven managed WSL Consoles from `Fact::ManagedSynced`.
    /// Publishes `PUT /api/v1/desktop/shell` (`{ homeOrigin, version, capabilities }`) to each
    /// proven WSL Console once the home origin is known.
    pub async fn observe_managed_wsl(self: &Arc<Self>, connections: Vec<ManagedConnection>) {
        let _guard = self.work_lock.lock().await;
        if self.disposed.load(Ordering::SeqCst) {
            return;
        }

        let work: Vec<(String, ManagedConnection, &'static str)> = {
            let mut st = self.state.lock();
            let seen: std::collections::HashSet<&str> =
                connections.iter().map(|c| c.key.as_str()).collect();
            st.wsl_slots.retain(|k, _| seen.contains(k.as_str()));

            let active_home = st.active_origin.clone();
            let mut tasks = Vec::new();
            for conn in connections {
                let slot = st
                    .wsl_slots
                    .entry(conn.key.clone())
                    .or_insert_with(|| WslPublishSlot::new(conn.origin.clone()));
                let origin_changed = slot.origin != conn.origin;
                slot.connection = Some(conn.clone());
                slot.origin = conn.origin.clone();

                let same_published = slot.last_published_origin.as_deref()
                    == Some(conn.origin.as_str())
                    && slot.last_published_token.as_deref() == Some(conn.token.as_str())
                    && active_home.is_some()
                    && slot.last_published_home_origin == active_home;
                if same_published {
                    slot.relay_disconnected = false;
                    continue;
                }
                // Defer without backoff until home origin is known.
                let Some(ref home_origin) = active_home else {
                    continue;
                };
                let instance_or_home_changed = origin_changed
                    || slot
                        .last_published_origin
                        .as_deref()
                        .is_some_and(|p| p != conn.origin.as_str())
                    || slot
                        .last_published_token
                        .as_deref()
                        .is_some_and(|t| t != conn.token.as_str())
                    || slot
                        .last_published_home_origin
                        .as_deref()
                        .is_some_and(|h| h != home_origin.as_str());
                if instance_or_home_changed {
                    slot.reset_backoff();
                } else if slot.in_backoff(&conn.origin, Some(&conn.token)) {
                    continue;
                }
                let reason = if instance_or_home_changed {
                    "managed-wsl-restarted"
                } else if slot.relay_disconnected {
                    "wsl-relay-recovered"
                } else {
                    "managed-wsl-proven"
                };
                tasks.push((conn.key.clone(), conn, reason));
            }
            tasks
        };

        for (key, conn, reason) in work {
            if self.disposed.load(Ordering::SeqCst) {
                return;
            }
            let origin = conn.origin.clone();
            let _ = self
                .run_wsl_publish(&key, &origin, reason, Some(conn))
                .await;
        }
    }

    pub fn on_managed_wsl_relay_disconnected(self: &Arc<Self>, key: &str, origin: &str) {
        if self.disposed.load(Ordering::SeqCst) {
            return;
        }
        {
            let mut st = self.state.lock();
            if let Some(existing) = st.wsl_slots.get_mut(key) {
                if existing.origin != origin {
                    return;
                }
                existing.relay_disconnected = true;
            } else {
                let mut slot = WslPublishSlot::new(origin.to_owned());
                slot.relay_disconnected = true;
                st.wsl_slots.insert(key.to_owned(), slot);
            }
        }
        self.schedule_reconcile();
    }

    pub async fn on_managed_wsl_event_stream_opened(
        self: &Arc<Self>,
        key: String,
        origin: String,
    ) {
        let _guard = self.work_lock.lock().await;
        if self.disposed.load(Ordering::SeqCst) {
            return;
        }
        let action = {
            let mut st = self.state.lock();
            let active_home = st.active_origin.clone();
            let slot = st
                .wsl_slots
                .entry(key.clone())
                .or_insert_with(|| WslPublishSlot::new(origin.clone()));
            if slot.origin != origin {
                slot.origin = origin.clone();
                slot.connection = None;
            }
            let needs = slot.relay_disconnected
                || slot.last_published_origin.as_deref() != Some(origin.as_str())
                || (active_home.is_some() && slot.last_published_home_origin != active_home);
            if !needs {
                None
            } else if active_home.is_none() {
                Some(false) // just schedule reconcile
            } else if !slot.relay_disconnected && slot.in_backoff(&origin, None) {
                None
            } else {
                Some(true) // republish with fresh proof + reconcile
            }
        };

        match action {
            Some(true) => {
                // Use fresh proof (`None`) so a same-port WSL restart picks up its new lock token.
                let _ = self
                    .run_wsl_publish(&key, &origin, "wsl-relay-event-stream-reopened", None)
                    .await;
                self.schedule_reconcile();
            }
            Some(false) => {
                self.schedule_reconcile();
            }
            None => {}
        }
    }

    async fn flush_tracked_wsl_for_active_origin(
        self: &Arc<Self>,
        reason: &str,
        reset_unaccepted_backoff: bool,
    ) {
        if self.disposed.load(Ordering::SeqCst) {
            return;
        }
        let pending: Vec<(String, String, Option<ManagedConnection>)> = {
            let mut st = self.state.lock();
            let Some(current_home) = st.active_origin.clone() else {
                return;
            };
            let mut out = Vec::new();
            for (key, slot) in &mut st.wsl_slots {
                let already_current = !slot.relay_disconnected
                    && slot.last_published_origin.as_deref() == Some(slot.origin.as_str())
                    && slot.last_published_home_origin.as_deref() == Some(current_home.as_str());
                if already_current {
                    continue;
                }
                if reset_unaccepted_backoff
                    || slot.last_published_home_origin.as_deref() != Some(current_home.as_str())
                {
                    slot.reset_backoff();
                } else if slot.in_backoff(
                    &slot.origin,
                    slot.connection.as_ref().map(|c| c.token.as_str()),
                ) {
                    continue;
                }
                let proven = if slot.relay_disconnected {
                    None
                } else {
                    slot.connection.clone()
                };
                out.push((key.clone(), slot.origin.clone(), proven));
            }
            out
        };

        for (key, origin, proven) in pending {
            if self.disposed.load(Ordering::SeqCst) {
                return;
            }
            let _ = self.run_wsl_publish(&key, &origin, reason, proven).await;
        }
    }

    async fn run_wsl_publish(
        &self,
        key: &str,
        origin: &str,
        reason: &str,
        proven: Option<ManagedConnection>,
    ) -> &'static str {
        if self.disposed.load(Ordering::SeqCst) {
            return "rejected";
        }
        let Some(home_origin) = self.state.lock().active_origin.clone() else {
            return "rejected";
        };
        let conn = match proven {
            Some(c) if c.origin == origin => Some(c),
            _ => {
                let cached = self
                    .managed
                    .current()
                    .into_iter()
                    .find(|c| c.key == key && c.origin == origin);
                match cached {
                    Some(c) => Some(c),
                    None => self.managed.prove(origin.to_owned()).await,
                }
            }
        };
        let Some(managed_conn) = conn else {
            return "rejected";
        };
        let outcome =
            publish_shell_home_once(&managed_conn, &home_origin, &self.app_version, &self.log)
                .await;
        if self.disposed.load(Ordering::SeqCst) {
            return outcome;
        }

        let mut st = self.state.lock();
        let Some(slot) = st.wsl_slots.get_mut(key) else {
            return outcome;
        };
        if outcome == "accepted" {
            slot.last_published_origin = Some(origin.to_owned());
            slot.last_published_token = Some(managed_conn.token.clone());
            slot.last_published_home_origin = Some(home_origin);
            slot.reset_backoff();
            if slot.origin == origin {
                slot.relay_disconnected = false;
            }
            self.log
                .info(format!("own-screen shell wsl published reason={reason} proven=true"));
        } else {
            let same_failure = slot.failed_origin.as_deref() == Some(origin)
                && slot.last_failure_outcome == Some(outcome);
            slot.consecutive_failures = if slot.failed_origin.as_deref() == Some(origin)
                && slot.failed_token.as_deref() == Some(managed_conn.token.as_str())
            {
                slot.consecutive_failures.saturating_add(1)
            } else {
                1
            };
            let backoff = backoff_duration(slot.consecutive_failures);
            slot.failed_origin = Some(origin.to_owned());
            slot.failed_token = Some(managed_conn.token);
            slot.last_failure_outcome = Some(outcome);
            slot.next_retry_at = Some(Instant::now() + backoff);
            if !same_failure {
                self.log.info(format!(
                    "own-screen shell wsl publish did not succeed reason={reason} outcome={outcome} retryAfterMs={}",
                    backoff.as_millis()
                ));
            }
        }
        outcome
    }

    pub fn on_home_relay_disconnected(self: &Arc<Self>, origin: &str) {
        if self.disposed.load(Ordering::SeqCst) {
            return;
        }
        {
            let mut st = self.state.lock();
            if st
                .active_origin
                .as_deref()
                .is_some_and(|active| active != origin)
            {
                return;
            }
            st.relay_disconnected = true;
        }
        self.schedule_reconcile();
    }

    pub async fn on_home_event_stream_opened(self: &Arc<Self>, origin: String) {
        let _guard = self.work_lock.lock().await;
        if self.disposed.load(Ordering::SeqCst) {
            return;
        }
        let should_run = {
            let mut st = self.state.lock();
            if st
                .active_origin
                .as_deref()
                .is_some_and(|active| active != origin.as_str())
            {
                return;
            }
            let needs = st.relay_disconnected
                || st.last_published_origin.as_deref() != Some(origin.as_str());
            if !needs {
                return;
            }
            if !st.relay_disconnected && st.in_backoff(&origin, None) {
                return;
            }
            st.active_origin = Some(origin.clone());
            true
        };
        if should_run {
            let _ = self
                .run_publish(&origin, "relay-event-stream-reopened", None)
                .await;
            self.schedule_reconcile();
        }
    }

    fn schedule_reconcile(self: &Arc<Self>) {
        let mut st = self.state.lock();
        if self.disposed.load(Ordering::SeqCst) || st.reconcile_task.is_some() {
            return;
        }
        let this = Arc::clone(self);
        let handle = tauri::async_runtime::spawn(async move {
            tokio::time::sleep(RECONCILE_DEBOUNCE).await;
            this.state.lock().reconcile_task = None;
            if this.disposed.load(Ordering::SeqCst) {
                return;
            }
            this.managed.resync().await;
        });
        st.reconcile_task = Some(handle);
    }

    async fn run_publish(
        &self,
        origin: &str,
        reason: &str,
        proven: Option<ManagedConnection>,
    ) -> &'static str {
        if self.disposed.load(Ordering::SeqCst) {
            return "rejected";
        }
        let conn = match proven {
            Some(c) if c.origin == origin => Some(c),
            _ => {
                let cached = self
                    .managed
                    .current()
                    .into_iter()
                    .find(|c| c.origin == origin);
                match cached {
                    Some(c) => Some(c),
                    None => self.managed.prove(origin.to_owned()).await,
                }
            }
        };

        let Some(managed_conn) = conn else {
            return "rejected";
        };
        let outcome =
            publish_shell_home_once(&managed_conn, origin, &self.app_version, &self.log).await;
        if self.disposed.load(Ordering::SeqCst) {
            return outcome;
        }

        let mut st = self.state.lock();
        if outcome == "accepted" {
            st.last_published_origin = Some(origin.to_owned());
            st.last_published_token = Some(managed_conn.token.clone());
            st.reset_backoff();
            if st.active_origin.as_deref() == Some(origin) {
                st.relay_disconnected = false;
            }
            self.log
                .info(format!("own-screen shell home published reason={reason} proven=true"));
        } else {
            let same_failure = st.failed_origin.as_deref() == Some(origin)
                && st.last_failure_outcome == Some(outcome);
            st.consecutive_failures = if st.failed_origin.as_deref() == Some(origin)
                && st.failed_token.as_deref() == Some(managed_conn.token.as_str())
            {
                st.consecutive_failures.saturating_add(1)
            } else {
                1
            };
            let backoff = backoff_duration(st.consecutive_failures);
            st.failed_origin = Some(origin.to_owned());
            st.failed_token = Some(managed_conn.token);
            st.last_failure_outcome = Some(outcome);
            st.next_retry_at = Some(Instant::now() + backoff);
            if !same_failure {
                self.log.info(format!(
                    "own-screen shell home publish did not succeed reason={reason} outcome={outcome} retryAfterMs={}",
                    backoff.as_millis()
                ));
            }
        }
        outcome
    }

    pub fn dispose(&self) {
        self.disposed.store(true, Ordering::SeqCst);
        let mut st = self.state.lock();
        st.wsl_slots.clear();
        if let Some(h) = st.reconcile_task.take() {
            h.abort();
        }
    }
}

// ─── Remote Shell Publisher ───────────────────────────────────────────────────

struct RemotePublishSlot {
    joined: bool,
    has_attempted_publish: bool,
    pending_home_origin: bool,
    join_epoch: u64,
    published_join_epoch: Option<u64>,
    published_home_origin: Option<String>,
    attempted_home_origin: Option<String>,
    failed_join_epoch: Option<u64>,
    last_failure_outcome: Option<&'static str>,
    consecutive_failures: u32,
    next_retry_at: Option<Instant>,
    in_flight_epoch: Option<u64>,
    in_flight_cancel: Option<CancellationToken>,
    retry_task: Option<JoinHandle<()>>,
    work_lock: Arc<AsyncMutex<()>>,
}

impl RemotePublishSlot {
    fn new() -> Self {
        Self {
            joined: false,
            has_attempted_publish: false,
            pending_home_origin: false,
            join_epoch: 0,
            published_join_epoch: None,
            published_home_origin: None,
            attempted_home_origin: None,
            failed_join_epoch: None,
            last_failure_outcome: None,
            consecutive_failures: 0,
            next_retry_at: None,
            in_flight_epoch: None,
            in_flight_cancel: None,
            retry_task: None,
            work_lock: Arc::new(AsyncMutex::new(())),
        }
    }

    fn clear_retry(&mut self) {
        if let Some(h) = self.retry_task.take() {
            h.abort();
        }
    }

    fn reset_backoff(&mut self) {
        self.failed_join_epoch = None;
        self.last_failure_outcome = None;
        self.consecutive_failures = 0;
        self.next_retry_at = None;
    }

    fn abort_in_flight(&mut self) {
        if let Some(tok) = self.in_flight_cancel.take() {
            tok.cancel();
        }
        self.in_flight_epoch = None;
    }
}

fn is_eligible_remote(conn: Option<&RegisteredConnection>) -> bool {
    conn.is_some_and(|c| {
        c.requires_join
            && c.approved
            && !c.closed
            && c.origin.as_deref().is_some_and(is_remote_console_origin)
            && c.fingerprint.is_some()
    })
}

pub struct RemoteShellPublisher {
    registry: Arc<ConnectionRegistry>,
    app_version: String,
    user_agent: String,
    log: Logger,
    disposed: AtomicBool,
    slots: Mutex<HashMap<String, RemotePublishSlot>>,
}

impl RemoteShellPublisher {
    pub fn new(registry: Arc<ConnectionRegistry>, app_version: String, log: Logger) -> Arc<Self> {
        Arc::new(Self {
            registry,
            app_version,
            user_agent: desktop_user_agent(),
            log,
            disposed: AtomicBool::new(false),
            slots: Mutex::new(HashMap::new()),
        })
    }

    pub fn stop_connection(&self, connection_id: &str) {
        if let Some(mut slot) = self.slots.lock().remove(connection_id) {
            slot.clear_retry();
            slot.abort_in_flight();
        }
    }

    pub fn prune_ineligible(&self) {
        if self.disposed.load(Ordering::SeqCst) {
            return;
        }
        let ids: Vec<String> = self.slots.lock().keys().cloned().collect();
        for id in ids {
            let conn = self.registry.get(&id);
            if !is_eligible_remote(conn.as_ref()) {
                self.stop_connection(&id);
            }
        }
    }

    pub async fn on_joined(
        self: &Arc<Self>,
        connection_id: String,
        reason: &'static str,
    ) -> &'static str {
        if self.disposed.load(Ordering::SeqCst) {
            return "stopped";
        }
        let conn = self.registry.get(&connection_id);
        if !is_eligible_remote(conn.as_ref()) {
            self.stop_connection(&connection_id);
            return "stopped";
        }

        let (target_epoch, work_lock) = {
            let mut slots = self.slots.lock();
            let slot = slots
                .entry(connection_id.clone())
                .or_insert_with(RemotePublishSlot::new);
            slot.joined = true;
            slot.join_epoch += 1;
            let epoch = slot.join_epoch;
            slot.clear_retry();
            slot.reset_backoff();
            if slot.in_flight_epoch != Some(epoch) {
                slot.abort_in_flight();
            }
            (epoch, Arc::clone(&slot.work_lock))
        };

        let _guard = work_lock.lock().await;
        self.execute_publish(&connection_id, target_epoch, reason)
            .await
    }

    pub fn on_home_origin_changed(self: &Arc<Self>, home_origin: &str) {
        if self.disposed.load(Ordering::SeqCst) || home_origin.is_empty() {
            return;
        }
        let targets: Vec<(String, u64, Arc<AsyncMutex<()>>)> = {
            let mut slots = self.slots.lock();
            let mut out = Vec::new();
            let ids: Vec<String> = slots.keys().cloned().collect();
            for id in ids {
                let conn = self.registry.get(&id);
                if !is_eligible_remote(conn.as_ref()) {
                    if let Some(mut s) = slots.remove(&id) {
                        s.clear_retry();
                        s.abort_in_flight();
                    }
                    continue;
                }
                let Some(slot) = slots.get_mut(&id) else { continue };
                if !slot.joined {
                    continue;
                }
                let epoch = slot.join_epoch;
                if slot.published_join_epoch == Some(epoch)
                    && slot.published_home_origin.as_deref() == Some(home_origin)
                {
                    continue;
                }
                if slot.failed_join_epoch == Some(epoch)
                    && matches!(slot.last_failure_outcome, Some("unauthorized" | "forbidden"))
                {
                    continue;
                }
                if !slot.pending_home_origin
                    && slot.consecutive_failures > 0
                    && slot.failed_join_epoch == Some(epoch)
                    && slot.attempted_home_origin.as_deref() == Some(home_origin)
                    && slot.next_retry_at.is_some_and(|t| Instant::now() < t)
                {
                    continue;
                }
                slot.clear_retry();
                out.push((id, epoch, Arc::clone(&slot.work_lock)));
            }
            out
        };

        for (id, epoch, work_lock) in targets {
            let this = Arc::clone(self);
            tauri::async_runtime::spawn(async move {
                let _guard = work_lock.lock().await;
                let _ = this.execute_publish(&id, epoch, "home-origin").await;
            });
        }
    }

    /// Best-effort non-blocking `{ homeOrigin: null }` clear on forget. Never delays forget.
    pub fn clear_on_forget(&self, connection: &RegisteredConnection, cookie_header: Option<String>) {
        let had_attempted = self
            .slots
            .lock()
            .get(&connection.id)
            .is_some_and(|s| s.has_attempted_publish);
        self.stop_connection(&connection.id);

        if self.disposed.load(Ordering::SeqCst) || !had_attempted || connection.closed {
            return;
        }
        let (Some(origin), Some(fingerprint), Some(cookie)) = (
            connection.origin.clone(),
            connection.fingerprint.clone(),
            cookie_header,
        ) else {
            return;
        };
        if !is_remote_console_origin(&origin) {
            return;
        }

        let ua = self.user_agent.clone();
        tauri::async_runtime::spawn(async move {
            let Ok(parsed) = Url::parse(&origin) else { return };
            let host = match parsed.port() {
                Some(p) => format!("{}:{p}", parsed.host_str().unwrap_or_default()),
                None => parsed.host_str().unwrap_or_default().to_owned(),
            };
            let mut builder = Request::builder()
                .method(Method::PUT)
                .uri(DESKTOP_SHELL_PATH)
                .header(http::header::HOST, host)
                .header(http::header::ORIGIN, &origin)
                .header(http::header::CONTENT_TYPE, "application/json")
                .header(HeaderName::from_static("sec-fetch-site"), "same-origin");
            if let Ok(v) = HeaderValue::from_str(&ua) {
                builder = builder.header(http::header::USER_AGENT, v);
            }
            if let Ok(v) = HeaderValue::from_str(&cookie) {
                builder = builder.header(http::header::COOKIE, v);
            }
            let Ok(req) = builder.body(Full::new(Bytes::from(
                json!({ "homeOrigin": Value::Null }).to_string(),
            ))) else {
                return;
            };
            let _ = tokio::time::timeout(
                CLEAR_TIMEOUT,
                send_single_pinned(&origin, Some(&fingerprint), req),
            )
            .await;
        });
    }

    fn execute_publish(
        self: &Arc<Self>,
        connection_id: &str,
        target_epoch: u64,
        reason: &'static str,
    ) -> crate::core::BoxFuture<&'static str> {
        let this = Arc::clone(self);
        let connection_id = connection_id.to_owned();
        Box::pin(async move {
            this.execute_publish_inner(&connection_id, target_epoch, reason)
                .await
        })
    }

    async fn execute_publish_inner(
        self: &Arc<Self>,
        connection_id: &str,
        target_epoch: u64,
        reason: &'static str,
    ) -> &'static str {
        if self.disposed.load(Ordering::SeqCst) {
            return "stopped";
        }
        let Some(conn) = self.registry.get(connection_id) else {
            self.stop_connection(connection_id);
            return "stopped";
        };
        if !is_eligible_remote(Some(&conn)) {
            self.stop_connection(connection_id);
            return "stopped";
        }

        let home_origin = self.registry.home_origin();
        let cancel = {
            let mut slots = self.slots.lock();
            let Some(slot) = slots.get_mut(connection_id) else {
                return "stopped";
            };
            if !slot.joined || slot.join_epoch != target_epoch {
                return "stopped";
            }
            let Some(ref home) = home_origin else {
                slot.pending_home_origin = true;
                return "deferred";
            };
            slot.pending_home_origin = false;
            slot.attempted_home_origin = Some(home.clone());
            slot.has_attempted_publish = true;
            let cancel = CancellationToken::new();
            slot.in_flight_cancel = Some(cancel.clone());
            slot.in_flight_epoch = Some(target_epoch);
            cancel
        };
        let home = home_origin.expect("checked above");

        let step = self
            .put_remote_with_fallback(connection_id, &home, &cancel)
            .await;

        {
            let mut slots = self.slots.lock();
            if let Some(slot) = slots.get_mut(connection_id) {
                if slot.in_flight_epoch == Some(target_epoch) {
                    slot.in_flight_cancel = None;
                    slot.in_flight_epoch = None;
                }
            }
        }

        if self.disposed.load(Ordering::SeqCst)
            || !is_eligible_remote(self.registry.get(connection_id).as_ref())
        {
            self.stop_connection(connection_id);
            return "stopped";
        }

        match step {
            PutOutcome::Accepted => {
                let mut slots = self.slots.lock();
                if let Some(slot) = slots.get_mut(connection_id) {
                    if !slot.joined || slot.join_epoch != target_epoch {
                        return "stopped";
                    }
                    slot.published_join_epoch = Some(target_epoch);
                    slot.published_home_origin = Some(home);
                    slot.reset_backoff();
                }
                self.log
                    .info(format!("remote-shell published id={connection_id} reason={reason}"));
                "accepted"
            }
            PutOutcome::Stopped => {
                self.stop_connection(connection_id);
                "stopped"
            }
            PutOutcome::Unauthorized | PutOutcome::Forbidden => {
                let outcome = if matches!(step, PutOutcome::Unauthorized) {
                    "unauthorized"
                } else {
                    "forbidden"
                };
                let log_now = {
                    let mut slots = self.slots.lock();
                    let Some(slot) = slots.get_mut(connection_id) else {
                        return "stopped";
                    };
                    if !slot.joined || slot.join_epoch != target_epoch {
                        return "stopped";
                    }
                    let same = slot.failed_join_epoch == Some(target_epoch)
                        && slot.last_failure_outcome == Some(outcome);
                    slot.failed_join_epoch = Some(target_epoch);
                    slot.last_failure_outcome = Some(outcome);
                    if outcome == "forbidden" && slot.published_join_epoch.is_none() {
                        slot.has_attempted_publish = false;
                    }
                    !same
                };
                if log_now {
                    self.log.info(format!(
                        "remote-shell publish skipped id={connection_id} reason={reason} outcome={outcome}"
                    ));
                }
                outcome
            }
            PutOutcome::Rejected | PutOutcome::BadRequest | PutOutcome::Failed => {
                let outcome = if matches!(step, PutOutcome::Rejected | PutOutcome::BadRequest) {
                    "rejected"
                } else {
                    "failed"
                };
                let (backoff, work_lock, log_now) = {
                    let mut slots = self.slots.lock();
                    let Some(slot) = slots.get_mut(connection_id) else {
                        return "stopped";
                    };
                    if !slot.joined || slot.join_epoch != target_epoch {
                        return "stopped";
                    }
                    let same = slot.failed_join_epoch == Some(target_epoch)
                        && slot.last_failure_outcome == Some(outcome);
                    slot.consecutive_failures = if slot.failed_join_epoch == Some(target_epoch) {
                        slot.consecutive_failures.saturating_add(1)
                    } else {
                        1
                    };
                    let b = backoff_duration(slot.consecutive_failures);
                    slot.failed_join_epoch = Some(target_epoch);
                    slot.last_failure_outcome = Some(outcome);
                    slot.next_retry_at = Some(Instant::now() + b);
                    slot.clear_retry();
                    (b, Arc::clone(&slot.work_lock), !same)
                };
                if log_now {
                    self.log.info(format!(
                        "remote-shell publish did not succeed id={connection_id} reason={reason} outcome={outcome} retryAfterMs={}",
                        backoff.as_millis()
                    ));
                }
                let this = Arc::clone(self);
                let id_owned = connection_id.to_owned();
                let handle = tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(backoff).await;
                    let _guard = work_lock.lock().await;
                    let _ = this.execute_publish(&id_owned, target_epoch, "retry").await;
                });
                if let Some(slot) = self.slots.lock().get_mut(connection_id) {
                    slot.retry_task = Some(handle);
                }
                outcome
            }
        }
    }

    async fn put_remote_with_fallback(
        &self,
        connection_id: &str,
        home_origin: &str,
        cancel: &CancellationToken,
    ) -> PutOutcome {
        let bodies = [
            json!({
                "homeOrigin": home_origin,
                "version": self.app_version,
                "capabilities": DESKTOP_SHELL_CAPABILITIES,
            }),
            json!({
                "homeOrigin": home_origin,
                "version": self.app_version,
            }),
            json!({
                "homeOrigin": home_origin,
            }),
        ];

        for (idx, body) in bodies.iter().enumerate() {
            match self.put_remote_once(connection_id, body, cancel).await {
                PutOutcome::BadRequest => {
                    if idx + 1 == bodies.len() {
                        return PutOutcome::Rejected;
                    }
                    continue;
                }
                other => return other,
            }
        }
        PutOutcome::Rejected
    }

    async fn put_remote_once(
        &self,
        connection_id: &str,
        body: &Value,
        cancel: &CancellationToken,
    ) -> PutOutcome {
        if self.disposed.load(Ordering::SeqCst) || cancel.is_cancelled() {
            return PutOutcome::Stopped;
        }
        let Some(conn) = self.registry.get(connection_id) else {
            return PutOutcome::Stopped;
        };
        if !is_eligible_remote(Some(&conn)) {
            return PutOutcome::Stopped;
        }
        let (Some(origin), Some(fingerprint)) = (conn.origin.as_deref(), conn.fingerprint.as_deref()) else {
            return PutOutcome::Stopped;
        };
        let Some(creds) = self.registry.snapshot_request_credentials(connection_id) else {
            return PutOutcome::Stopped;
        };
        let Ok(parsed) = Url::parse(origin) else {
            return PutOutcome::Stopped;
        };
        let host = match parsed.port() {
            Some(p) => format!("{}:{p}", parsed.host_str().unwrap_or_default()),
            None => parsed.host_str().unwrap_or_default().to_owned(),
        };

        // Remote shell publication NEVER attaches lock tokens or `x-fleet-browser-owner`.
        let mut builder = Request::builder()
            .method(Method::PUT)
            .uri(DESKTOP_SHELL_PATH)
            .header(http::header::HOST, host)
            .header(http::header::ORIGIN, origin)
            .header(http::header::CONTENT_TYPE, "application/json")
            .header(HeaderName::from_static("sec-fetch-site"), "same-origin");
        if let Ok(v) = HeaderValue::from_str(&self.user_agent) {
            builder = builder.header(http::header::USER_AGENT, v);
        }
        if let Some(ref cookie) = creds.cookie_header {
            if let Ok(v) = HeaderValue::from_str(cookie) {
                builder = builder.header(http::header::COOKIE, v);
            }
        }
        let Ok(req) = builder.body(Full::new(Bytes::from(body.to_string()))) else {
            return PutOutcome::Failed;
        };

        let send_fut = send_single_pinned(origin, Some(fingerprint), req);
        let res = tokio::select! {
            biased;
            _ = cancel.cancelled() => return PutOutcome::Stopped,
            r = tokio::time::timeout(PUBLISH_TIMEOUT, send_fut) => match r {
                Ok(Ok(res)) => res,
                Ok(Err(super::tls::UpstreamError::PinMismatch)) => return PutOutcome::Stopped,
                _ => return PutOutcome::Failed,
            }
        };

        let status = res.status().as_u16();
        let set_cookies: Vec<String> = res
            .headers()
            .get_all(http::header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok().map(ToOwned::to_owned))
            .collect();
        if !set_cookies.is_empty() {
            let _ = self
                .registry
                .apply_relay_set_cookies(connection_id, creds.cookie_generation, &set_cookies)
                .await;
        }
        let _ = res.into_body().collect().await;

        if self.disposed.load(Ordering::SeqCst) || cancel.is_cancelled() {
            return PutOutcome::Stopped;
        }
        if (200..300).contains(&status) {
            PutOutcome::Accepted
        } else if status == 401 {
            PutOutcome::Unauthorized
        } else if status == 403 {
            PutOutcome::Forbidden
        } else if status == 400 {
            PutOutcome::BadRequest
        } else {
            PutOutcome::Rejected
        }
    }

    pub fn dispose(&self) {
        self.disposed.store(true, Ordering::SeqCst);
        let mut slots = self.slots.lock();
        for (_, mut slot) in slots.drain() {
            slot.clear_retry();
            slot.abort_in_flight();
        }
    }
}

enum PutOutcome {
    Accepted,
    Unauthorized,
    Forbidden,
    BadRequest,
    Rejected,
    Failed,
    Stopped,
}

pub fn home_from_managed_list(list: &[ManagedConnection]) -> Option<ManagedConnection> {
    list.iter()
        .find(|m| m.key == HOME_CONNECTION_ID || m.key == "home")
        .cloned()
}

pub fn wsl_from_managed_list(list: &[ManagedConnection]) -> Vec<ManagedConnection> {
    list.iter()
        .filter(|m| m.key != HOME_CONNECTION_ID && m.key != "home")
        .cloned()
        .collect()
}
