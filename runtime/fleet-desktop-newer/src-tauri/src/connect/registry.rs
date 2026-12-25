//! Main-process connection registry (`desktop-connections.json`, `desktop-relay-cookies.json`,
//! and non-destructive `known-hosts.json` sync), matching `runtime/fleet-desktop/src/connection-registry.ts`.
//!
//! Security boundary: origins, hosts, ports, certificate fingerprints, and cookies stay in Rust.
//! Documents only ever receive opaque connection projections (`id`, `machineId`, `accessPath`, `kind`, `label`, `closed`, `requiresJoin`).

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Mutex as AsyncMutex;
use url::Url;

use crate::core::{log::Logger, types::ConnectionInfo};

use super::fs_util::write_atomic_file;

pub const HOME_CONNECTION_ID: &str = "home";
pub const MAX_CONNECTION_LABEL_LENGTH: usize = 120;
pub const MAX_ACCESS_LABEL_LENGTH: usize = 48;
#[cfg(all(unix, test))]
pub const COOKIE_FILE_MODE: u32 = 0o600;

/// Normalizes a WSL managed key by stripping any leading `"wsl:"` connection-key prefix.
pub fn normalize_wsl_managed_key(raw: &str) -> &str {
    raw.strip_prefix("wsl:").unwrap_or(raw)
}

/// Converts a registry `managed_key` (e.g. `"ubuntu"`) into the `ManagedConnection.key` format
/// (`"wsl:ubuntu"`), matching `wslConnectionKey` in `wsl-console-manager.ts`.
pub fn wsl_connection_key(managed_key: &str) -> String {
    if managed_key.starts_with("wsl:") {
        managed_key.to_owned()
    } else {
        format!("wsl:{managed_key}")
    }
}

/// Single source of truth for opaque connection IDs (matches `bridge/connections.ts` `CONNECTION_ID_PATTERN`).
pub fn is_valid_connection_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.is_empty() || bytes.len() > 64 || value == "." || value == ".." {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

pub fn normalize_fingerprint(value: &str) -> String {
    value
        .bytes()
        .filter(|b| b.is_ascii_hexdigit())
        .map(|b| (b as char).to_ascii_uppercase())
        .collect()
}

pub fn is_valid_fingerprint(fp: &str) -> bool {
    fp.len() == 64 && fp.bytes().all(|b| matches!(b, b'0'..=b'9' | b'A'..=b'F'))
}

pub fn pin_hostname(hostname: &str) -> String {
    let unwrapped = hostname
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(hostname);
    unwrapped.to_ascii_lowercase()
}

pub fn is_loopback_console_origin(origin: &str) -> bool {
    let Some(parsed) = parse_canonical_origin(origin) else { return false };
    if parsed.scheme() != "http" || parsed.port().is_none() {
        return false;
    }
    matches!(parsed.host_str(), Some("127.0.0.1" | "[::1]"))
}

pub fn is_remote_console_origin(origin: &str) -> bool {
    let Some(parsed) = parse_canonical_origin(origin) else { return false };
    parsed.scheme() == "https" && parsed.host_str().is_some_and(|h| !h.is_empty())
}

pub fn parse_canonical_origin(origin: &str) -> Option<Url> {
    let parsed = Url::parse(origin).ok()?;
    if parsed.path() != "/"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return None;
    }
    let canonical = canonical_origin_string(&parsed)?;
    if canonical == origin {
        Some(parsed)
    } else {
        None
    }
}

pub fn canonical_origin_string(url: &Url) -> Option<String> {
    let scheme = url.scheme();
    if scheme != "http" && scheme != "https" {
        return None;
    }
    let host = url.host_str()?;
    if host.is_empty() {
        return None;
    }
    match url.port() {
        Some(port) => Some(format!("{scheme}://{host}:{port}")),
        None => Some(format!("{scheme}://{host}")),
    }
}

pub fn parse_origin_host_port(origin: &str) -> Option<(String, u16)> {
    let parsed = Url::parse(origin).ok()?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return None;
    }
    let host = parsed.host_str()?;
    if host.is_empty() {
        return None;
    }
    let port = parsed.port_or_known_default()?;
    if port == 0 {
        return None;
    }
    Some((pin_hostname(host), port))
}

pub fn sanitize_access_label(value: &str) -> String {
    let filtered: String = value
        .chars()
        .filter(|&c| !is_disallowed_access_label_char(c as u32))
        .collect();
    collapse_whitespace(&filtered)
        .chars()
        .take(MAX_ACCESS_LABEL_LENGTH)
        .collect()
}

pub fn sanitize_label(raw: &str, fallback: &str) -> String {
    let filtered: String = raw
        .chars()
        .filter(|&c| {
            let cp = c as u32;
            !(cp <= 0x1f || cp == 0x7f)
        })
        .collect();
    let collapsed: String = collapse_whitespace(&filtered)
        .chars()
        .take(MAX_CONNECTION_LABEL_LENGTH)
        .collect();
    if collapsed.is_empty() {
        fallback.to_owned()
    } else {
        collapsed
    }
}

fn collapse_whitespace(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_disallowed_access_label_char(cp: u32) -> bool {
    cp <= 0x1f
        || (0x7f..=0x9f).contains(&cp)
        || (0x200b..=0x200f).contains(&cp)
        || cp == 0x2028
        || cp == 0x2029
        || (0x202a..=0x202e).contains(&cp)
        || (0x2066..=0x2069).contains(&cp)
}

pub fn resolve_default_home_label(locale: &str) -> &'static str {
    if locale.trim().to_ascii_lowercase().starts_with("ko") {
        "이 컴퓨터"
    } else {
        "This computer"
    }
}

fn is_default_home_label(label: &str) -> bool {
    matches!(label, "This computer" | "이 컴퓨터" | "Home")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredCookie {
    pub name: String,
    pub value: String,
    #[serde(rename = "expiresAtMs")]
    pub expires_at_ms: Option<i64>,
    pub secure: bool,
    #[serde(rename = "httpOnly")]
    pub http_only: bool,
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct RegisteredConnection {
    pub id: String,
    pub kind: String, // "home" | "remote"
    pub label: String,
    pub origin: Option<String>,
    pub hostname: Option<String>,
    pub port: Option<u16>,
    pub fingerprint: Option<String>,
    pub approved: bool,
    pub closed: bool,
    pub requires_join: bool,
    pub managed_key: Option<String>,
    pub known_host_id: Option<String>,
    pub cookie_generation: u64,
}

impl RegisteredConnection {
    pub fn to_connection_info(&self) -> ConnectionInfo {
        ConnectionInfo {
            id: self.id.clone(),
            label: self.label.clone(),
            origin: self.origin.clone(),
            managed_key: self.managed_key.clone(),
            requires_join: self.requires_join,
            approved: self.approved,
            closed: self.closed,
        }
    }
}

#[derive(Debug, Clone)]
pub struct RequestCredentials {
    pub cookie_generation: u64,
    pub cookie_header: Option<String>,
}

#[derive(Debug, Clone)]
pub struct RegisterManagedTarget {
    pub managed_key: String,
    pub label: String,
    pub origin: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct SyncManagedTargetsResult {
    /// `(managed_key, connection_id)` for all currently registered non-home managed targets.
    pub registered: Vec<(String, String)>,
    /// Connection IDs that were removed or whose origin changed/cleared (callers must tear down relays & sockets).
    pub torn_down_ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct KnownHostEntry {
    pub id: String,
    pub label: String,
    pub origin: String,
    #[allow(dead_code)]
    pub hostname: Option<String>,
    #[allow(dead_code)]
    pub port: Option<u16>,
    pub fingerprint: String,
}

#[derive(Debug, Clone)]
struct InternalEntry {
    id: String,
    kind: String,
    label: String,
    origin: Option<String>,
    hostname: Option<String>,
    port: Option<u16>,
    fingerprint: Option<String>,
    approved: bool,
    closed: bool,
    requires_join: bool,
    managed_key: Option<String>,
    known_host_id: Option<String>,
    cookie_generation: u64,
    cookies: BTreeMap<String, StoredCookie>,
}

impl InternalEntry {
    fn to_registered(&self) -> RegisteredConnection {
        RegisteredConnection {
            id: self.id.clone(),
            kind: self.kind.clone(),
            label: self.label.clone(),
            origin: self.origin.clone(),
            hostname: self.hostname.clone(),
            port: self.port,
            fingerprint: self.fingerprint.clone(),
            approved: self.approved,
            closed: self.closed,
            requires_join: self.requires_join,
            managed_key: self.managed_key.clone(),
            known_host_id: self.known_host_id.clone(),
            cookie_generation: self.cookie_generation,
        }
    }

    fn machine_id(&self) -> String {
        if self.kind == "home" {
            return HOME_CONNECTION_ID.to_owned();
        }
        if let Some(ref kh) = self.known_host_id {
            return kh.clone();
        }
        if let Some(ref mk) = self.managed_key {
            return mk.clone();
        }
        self.id.clone()
    }

    fn access_path(&self) -> &'static str {
        if self.requires_join || self.managed_key.is_none() {
            "remote"
        } else if self.managed_key.as_deref() == Some(HOME_CONNECTION_ID) {
            "loopback"
        } else {
            "wsl"
        }
    }

    fn to_bridge_record(&self) -> Value {
        json!({
            "id": self.id,
            "machineId": self.machine_id(),
            "accessPath": self.access_path(),
            "kind": self.kind,
            "label": self.label,
            "status": if self.closed { "closed" } else { "connecting" },
            "contract": Value::Null,
            "access": Value::Null,
            "closed": self.closed,
            "requiresJoin": self.requires_join,
        })
    }
}

#[derive(Serialize, Deserialize)]
struct PersistedConnectionMeta {
    id: String,
    kind: String,
    label: String,
    origin: Option<String>,
    hostname: Option<String>,
    port: Option<u16>,
    fingerprint: Option<String>,
    approved: bool,
    closed: bool,
    #[serde(rename = "requiresJoin")]
    requires_join: bool,
    #[serde(rename = "managedKey")]
    managed_key: Option<String>,
    #[serde(rename = "knownHostId")]
    known_host_id: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct PersistedRegistryFile {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    #[serde(rename = "preferredId")]
    preferred_id: Option<String>,
    #[serde(rename = "idByOrigin")]
    id_by_origin: BTreeMap<String, String>,
    #[serde(rename = "idByManagedKey")]
    id_by_managed_key: BTreeMap<String, String>,
    connections: Vec<PersistedConnectionMeta>,
    #[serde(rename = "forgottenKnownOrigins", default, skip_serializing_if = "Vec::is_empty")]
    forgotten_known_origins: Vec<String>,
}

#[derive(Deserialize)]
struct KnownHostsFile {
    version: u32,
    hosts: Vec<KnownHostEntry>,
}

#[derive(Serialize, Deserialize)]
struct PersistedCookieBucketV2 {
    fingerprint: Option<String>,
    cookies: Vec<StoredCookie>,
}

#[derive(Serialize, Deserialize)]
struct PersistedCookiesFile {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    encrypted: bool,
    data: Value,
}

/// Optional cipher for encrypting `desktop-relay-cookies.json` (keychain AES-GCM in Slice 3).
/// Lazy: never touches the keychain unless reading an encrypted file or writing non-empty cookies.
pub trait CookieCipher: Send + Sync {
    fn encrypt(&self, plaintext: &str) -> Result<String, String>;
    fn decrypt(&self, ciphertext: &str) -> Result<String, String>;
}

pub enum ParsedSetCookie {
    Set(StoredCookie),
    Delete(String),
}

fn parse_fleet_cookie_port(name: &str) -> Option<u16> {
    let rest = name
        .strip_prefix("fleet_console_session_")
        .or_else(|| name.strip_prefix("fleet_console_pairing_"))?;
    if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    rest.parse::<u16>().ok()
}

/// Parses one `Set-Cookie` header line, enforcing port isolation and rejecting `Domain` attributes.
pub fn parse_set_cookie_for_port(line: &str, expected_port: Option<u16>, now_ms: i64) -> Option<ParsedSetCookie> {
    if line.is_empty() || line.bytes().any(|b| matches!(b, b'\r' | b'\n' | 0)) {
        return None;
    }
    let mut parts = line.split(';');
    let name_value = parts.next()?.trim();
    let eq = name_value.find('=')?;
    if eq == 0 {
        return None;
    }
    let name = name_value[..eq].trim();
    let value = name_value[eq + 1..].trim();
    if name.is_empty() || name.chars().any(|c| c.is_whitespace() || c == ';' || c == ',') {
        return None;
    }

    if let Some(cookie_port) = parse_fleet_cookie_port(name) {
        if expected_port != Some(cookie_port) {
            return None;
        }
    }

    let mut expires_at_ms: Option<i64> = None;
    let mut max_age_seen = false;
    let mut secure = false;
    let mut http_only = false;
    let mut expired = false;

    for raw_attr in parts {
        let attr = raw_attr.trim();
        if attr.is_empty() {
            continue;
        }
        let (attr_name, attr_val) = match attr.find('=') {
            Some(pos) => (attr[..pos].trim().to_ascii_lowercase(), attr[pos + 1..].trim()),
            None => (attr.to_ascii_lowercase(), ""),
        };
        if attr_name == "domain" {
            // Reject Domain attribute to prevent sibling port/subdomain cookie injection.
            return None;
        } else if attr_name == "secure" {
            secure = true;
        } else if attr_name == "httponly" {
            http_only = true;
        } else if attr_name == "max-age" {
            if let Ok(seconds) = attr_val.parse::<f64>() {
                if seconds.is_finite() {
                    max_age_seen = true;
                    if seconds <= 0.0 {
                        expired = true;
                    } else {
                        expires_at_ms = Some(now_ms.saturating_add((seconds * 1000.0).floor() as i64));
                    }
                }
            }
        } else if attr_name == "expires" && !max_age_seen {
            if let Ok(dt) = chrono::DateTime::parse_from_rfc2822(attr_val) {
                let parsed_ms = dt.timestamp_millis();
                if parsed_ms <= now_ms {
                    expired = true;
                } else {
                    expires_at_ms = Some(parsed_ms);
                }
            }
        }
    }

    if expired || value.is_empty() {
        Some(ParsedSetCookie::Delete(name.to_owned()))
    } else {
        Some(ParsedSetCookie::Set(StoredCookie {
            name: name.to_owned(),
            value: value.to_owned(),
            expires_at_ms,
            secure,
            http_only,
        }))
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

type ChangeListener = Box<dyn Fn() + Send + Sync>;

struct Inner {
    entries: Vec<InternalEntry>, // preserves insertion order; "home" always projected first
    id_by_origin: BTreeMap<String, String>,
    id_by_managed_key: BTreeMap<String, String>,
    forgotten_known_origins: BTreeSet<String>,
    preferred_id: Option<String>,
    current_locale: String,
    last_signature: String,
}

impl Inner {
    fn find(&self, id: &str) -> Option<&InternalEntry> {
        self.entries.iter().find(|e| e.id == id)
    }
    fn find_mut(&mut self, id: &str) -> Option<&mut InternalEntry> {
        self.entries.iter_mut().find(|e| e.id == id)
    }
    fn contains(&self, id: &str) -> bool {
        self.entries.iter().any(|e| e.id == id)
    }

    fn projections_json(&self) -> Vec<Value> {
        let mut out = Vec::with_capacity(self.entries.len());
        if let Some(home) = self.find(HOME_CONNECTION_ID) {
            out.push(home.to_bridge_record());
        }
        for entry in &self.entries {
            if entry.id == HOME_CONNECTION_ID {
                continue;
            }
            out.push(entry.to_bridge_record());
        }
        out
    }

    fn home_id(&self) -> Option<String> {
        self.contains(HOME_CONNECTION_ID)
            .then(|| HOME_CONNECTION_ID.to_owned())
    }

    fn preferred_id(&self) -> Option<String> {
        if let Some(ref pref) = self.preferred_id {
            if self.contains(pref) {
                return Some(pref.clone());
            }
        }
        if self.contains(HOME_CONNECTION_ID) {
            return Some(HOME_CONNECTION_ID.to_owned());
        }
        self.entries.first().map(|e| e.id.clone())
    }

    fn projection_signature(&self) -> String {
        json!({
            "home": self.home_id(),
            "list": self.projections_json(),
        })
        .to_string()
    }

    fn allocate_remote_id(&mut self, origin: &str, candidate: Option<&str>) -> String {
        if let Some(remembered) = self.id_by_origin.get(origin).cloned() {
            if is_valid_connection_id(&remembered) && remembered != HOME_CONNECTION_ID {
                let clash = self
                    .find(&remembered)
                    .is_some_and(|e| e.origin.as_deref() != Some(origin));
                if !clash {
                    return remembered;
                }
            }
        }
        if let Some(cand) = candidate {
            if is_valid_connection_id(cand) && cand != HOME_CONNECTION_ID {
                let clash = self
                    .find(cand)
                    .is_some_and(|e| e.origin.as_deref() != Some(origin));
                if !clash {
                    self.id_by_origin.insert(origin.to_owned(), cand.to_owned());
                    return cand.to_owned();
                }
            }
        }
        for _ in 0..16 {
            let generated = uuid::Uuid::new_v4().to_string();
            if is_valid_connection_id(&generated)
                && generated != HOME_CONNECTION_ID
                && !self.contains(&generated)
            {
                self.id_by_origin.insert(origin.to_owned(), generated.clone());
                return generated;
            }
        }
        let fallback = format!("conn-{}", uuid::Uuid::new_v4().simple());
        self.id_by_origin.insert(origin.to_owned(), fallback.clone());
        fallback
    }

    fn allocate_managed_id(&mut self, managed_key: &str) -> String {
        if let Some(remembered) = self.id_by_managed_key.get(managed_key).cloned() {
            if is_valid_connection_id(&remembered) && remembered != HOME_CONNECTION_ID {
                return remembered;
            }
        }
        let candidate: String = format!("wsl-{managed_key}")
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                    c
                } else {
                    '_'
                }
            })
            .take(64)
            .collect();
        let chosen = if is_valid_connection_id(&candidate)
            && candidate != HOME_CONNECTION_ID
            && !self.contains(&candidate)
        {
            candidate
        } else {
            format!("wsl-{}", &uuid::Uuid::new_v4().simple().to_string()[..20])
        };
        self.id_by_managed_key
            .insert(managed_key.to_owned(), chosen.clone());
        chosen
    }
}

pub struct ConnectionRegistry {
    state_path: Option<PathBuf>,
    cookies_path: Option<PathBuf>,
    known_hosts_path: Option<PathBuf>,
    cookie_cipher: Option<Arc<dyn CookieCipher>>,
    log: Logger,
    inner: Mutex<Inner>,
    /// Serializes disk snapshots + atomic renames (lock order: ALWAYS `persist_lock` -> `inner`)
    /// so concurrent saves (e.g. `shutdown()` + `Fact::Quitting`) never race on `.tmp` or overwrite
    /// a newer connection list with an older snapshot.
    persist_lock: Mutex<()>,
    cookie_locks: Mutex<HashMap<String, Arc<AsyncMutex<()>>>>,
    listeners: Mutex<Vec<ChangeListener>>,
}

impl ConnectionRegistry {
    pub fn open(
        state_path: Option<PathBuf>,
        cookies_path: Option<PathBuf>,
        known_hosts_path: Option<PathBuf>,
        cookie_cipher: Option<Arc<dyn CookieCipher>>,
        initial_locale: String,
        log: Logger,
    ) -> Arc<Self> {
        let reg = Arc::new(Self {
            state_path,
            cookies_path,
            known_hosts_path,
            cookie_cipher,
            log,
            inner: Mutex::new(Inner {
                entries: Vec::new(),
                id_by_origin: BTreeMap::new(),
                id_by_managed_key: BTreeMap::new(),
                forgotten_known_origins: BTreeSet::new(),
                preferred_id: None,
                current_locale: initial_locale,
                last_signature: String::new(),
            }),
            persist_lock: Mutex::new(()),
            cookie_locks: Mutex::new(HashMap::new()),
            listeners: Mutex::new(Vec::new()),
        });
        reg.load_from_disk();
        reg
    }

    pub fn on_change(&self, listener: impl Fn() + Send + Sync + 'static) {
        self.listeners.lock().push(Box::new(listener));
    }

    fn notify_if_changed(&self) {
        let changed = {
            let mut inner = self.inner.lock();
            let next = inner.projection_signature();
            if next == inner.last_signature {
                false
            } else {
                inner.last_signature = next;
                true
            }
        };
        if changed {
            let listeners = self.listeners.lock();
            for listener in listeners.iter() {
                listener();
            }
        }
    }

    pub fn bootstrap_json(&self) -> Value {
        let inner = self.inner.lock();
        json!({
            "all": inner.projections_json(),
            "homeId": inner.home_id(),
            "preferredId": inner.preferred_id(),
        })
    }

    pub fn changed_event_json(&self) -> Value {
        let inner = self.inner.lock();
        json!({
            "all": inner.projections_json(),
            "homeId": inner.home_id(),
        })
    }

    pub fn list_connection_info(&self) -> Vec<ConnectionInfo> {
        let inner = self.inner.lock();
        let mut out = Vec::with_capacity(inner.entries.len());
        if let Some(home) = inner.find(HOME_CONNECTION_ID) {
            out.push(home.to_registered().to_connection_info());
        }
        for entry in &inner.entries {
            if entry.id == HOME_CONNECTION_ID {
                continue;
            }
            out.push(entry.to_registered().to_connection_info());
        }
        out
    }

    pub fn home_id(&self) -> Option<String> {
        self.inner.lock().home_id()
    }

    pub fn get(&self, id: &str) -> Option<RegisteredConnection> {
        self.inner.lock().find(id).map(InternalEntry::to_registered)
    }

    pub fn find_by_origin(&self, origin: &str) -> Option<RegisteredConnection> {
        self.inner
            .lock()
            .entries
            .iter()
            .find(|e| e.origin.as_deref() == Some(origin))
            .map(InternalEntry::to_registered)
    }

    #[allow(dead_code)]
    pub fn find_by_managed_key(&self, managed_key: &str) -> Option<RegisteredConnection> {
        let key = normalize_wsl_managed_key(managed_key);
        self.inner
            .lock()
            .entries
            .iter()
            .find(|e| e.managed_key.as_deref() == Some(key))
            .map(InternalEntry::to_registered)
    }

    #[allow(dead_code)]
    pub fn managed_target_ids(&self) -> Vec<String> {
        let inner = self.inner.lock();
        let mut ids = Vec::new();
        if inner.contains(HOME_CONNECTION_ID) {
            ids.push(HOME_CONNECTION_ID.to_owned());
        }
        for entry in &inner.entries {
            if entry.id != HOME_CONNECTION_ID && entry.managed_key.is_some() {
                ids.push(entry.id.clone());
            }
        }
        ids
    }

    pub fn home_origin(&self) -> Option<String> {
        self.inner
            .lock()
            .find(HOME_CONNECTION_ID)
            .and_then(|e| e.origin.clone())
    }

    pub fn register_home(&self, origin: &str, label: Option<&str>) -> Result<RegisteredConnection, &'static str> {
        if !is_loopback_console_origin(origin) {
            return Err("connection_registry_invalid_home_origin");
        }
        let (hostname, port) = parse_origin_host_port(origin).ok_or("connection_registry_invalid_home_origin")?;
        let registered = {
            let mut inner = self.inner.lock();
            let default_label = resolve_default_home_label(&inner.current_locale).to_owned();
            if let Some(existing) = inner.find_mut(HOME_CONNECTION_ID) {
                let existing_custom = (!is_default_home_label(&existing.label)).then(|| existing.label.clone());
                let chosen = label
                    .map(|l| sanitize_label(l, &default_label))
                    .or(existing_custom)
                    .unwrap_or(default_label);
                existing.label = chosen;
                existing.origin = Some(origin.to_owned());
                existing.hostname = Some(hostname);
                existing.port = Some(port);
                existing.approved = true;
                existing.closed = false;
                existing.requires_join = false;
                existing.managed_key = Some(HOME_CONNECTION_ID.to_owned());
                existing.to_registered()
            } else {
                let chosen = label
                    .map(|l| sanitize_label(l, &default_label))
                    .unwrap_or(default_label);
                let entry = InternalEntry {
                    id: HOME_CONNECTION_ID.to_owned(),
                    kind: "home".to_owned(),
                    label: chosen,
                    origin: Some(origin.to_owned()),
                    hostname: Some(hostname),
                    port: Some(port),
                    fingerprint: None,
                    approved: true,
                    closed: false,
                    requires_join: false,
                    managed_key: Some(HOME_CONNECTION_ID.to_owned()),
                    known_host_id: None,
                    cookie_generation: 0,
                    cookies: BTreeMap::new(),
                };
                let reg = entry.to_registered();
                inner.entries.push(entry);
                if inner.preferred_id.is_none() {
                    inner.preferred_id = Some(HOME_CONNECTION_ID.to_owned());
                }
                reg
            }
        };
        self.notify_if_changed();
        Ok(registered)
    }

    pub fn set_locale(&self, next_locale: &str) {
        if next_locale.trim().is_empty() {
            return;
        }
        let changed = {
            let mut inner = self.inner.lock();
            inner.current_locale = next_locale.to_owned();
            let next_label = resolve_default_home_label(next_locale).to_owned();
            if let Some(home) = inner.find_mut(HOME_CONNECTION_ID) {
                if is_default_home_label(&home.label) && home.label != next_label {
                    home.label = next_label;
                    true
                } else {
                    false
                }
            } else {
                false
            }
        };
        if changed {
            self.notify_if_changed();
        }
    }

    pub fn sync_managed_targets(&self, targets: &[RegisterManagedTarget]) -> SyncManagedTargetsResult {
        let (changed, result) = {
            let mut inner = self.inner.lock();
            let mut active_keys = BTreeSet::new();
            let mut torn_down_ids = Vec::new();
            let mut mutated = false;

            for target in targets {
                let norm_key = normalize_wsl_managed_key(&target.managed_key);
                if norm_key.is_empty() || norm_key == HOME_CONNECTION_ID {
                    continue;
                }
                active_keys.insert(norm_key.to_owned());
                let parsed = target
                    .origin
                    .as_deref()
                    .filter(|o| is_loopback_console_origin(o))
                    .and_then(|o| parse_origin_host_port(o).map(|hp| (o.to_owned(), hp.0, hp.1)));

                if let Some(existing) = inner
                    .entries
                    .iter_mut()
                    .find(|e| e.managed_key.as_deref() == Some(norm_key))
                {
                    let next_label = sanitize_label(&target.label, &existing.label);
                    let next_origin = parsed.as_ref().map(|p| p.0.clone());
                    let origin_changed = existing.origin != next_origin;
                    let had_origin = existing.origin.is_some();
                    if existing.label != next_label || origin_changed {
                        existing.label = next_label;
                        existing.origin = next_origin;
                        existing.hostname = parsed.as_ref().map(|p| p.1.clone());
                        existing.port = parsed.as_ref().map(|p| p.2);
                        if origin_changed && had_origin {
                            torn_down_ids.push(existing.id.clone());
                        }
                        mutated = true;
                    }
                    continue;
                }

                let id = inner.allocate_managed_id(norm_key);
                inner.entries.push(InternalEntry {
                    id,
                    kind: "remote".to_owned(),
                    label: sanitize_label(&target.label, "WSL"),
                    origin: parsed.as_ref().map(|p| p.0.clone()),
                    hostname: parsed.as_ref().map(|p| p.1.clone()),
                    port: parsed.as_ref().map(|p| p.2),
                    fingerprint: None,
                    approved: true,
                    closed: false,
                    requires_join: false,
                    managed_key: Some(norm_key.to_owned()),
                    known_host_id: None,
                    cookie_generation: 0,
                    cookies: BTreeMap::new(),
                });
                mutated = true;
            }

            let mut removed_ids = Vec::new();
            inner.entries.retain(|e| {
                if let Some(ref mk) = e.managed_key {
                    if mk != HOME_CONNECTION_ID && !active_keys.contains(mk) {
                        removed_ids.push(e.id.clone());
                        return false;
                    }
                }
                true
            });
            if !removed_ids.is_empty() {
                mutated = true;
                if let Some(ref pref) = inner.preferred_id {
                    if removed_ids.iter().any(|id| id == pref) {
                        inner.preferred_id = inner
                            .contains(HOME_CONNECTION_ID)
                            .then(|| HOME_CONNECTION_ID.to_owned());
                    }
                }
                torn_down_ids.extend(removed_ids);
            }

            let registered: Vec<(String, String)> = inner
                .entries
                .iter()
                .filter_map(|e| {
                    let mk = e.managed_key.as_deref()?;
                    if mk == HOME_CONNECTION_ID {
                        return None;
                    }
                    Some((mk.to_owned(), e.id.clone()))
                })
                .collect();

            (
                mutated,
                SyncManagedTargetsResult {
                    registered,
                    torn_down_ids,
                },
            )
        };

        if changed {
            self.persist_state();
            self.notify_if_changed();
        }
        result
    }

    /// Reconciles proven running non-home managed connections from `Fact::ManagedSynced`:
    /// - Updates `origin` on registered WSL targets whose proof succeeded (or registers a proven
    ///   target if `sync_managed_targets` has not yet run for it).
    /// - Clears `origin` to `None` (without deleting the stopped registration) for registered WSL
    ///   targets that are no longer proven running, returning their IDs so relays/sockets tear down.
    pub fn reconcile_proven_managed_origins(&self, proven: &[(String, String)]) -> Vec<String> {
        let (changed, torn_down_ids) = {
            let mut inner = self.inner.lock();
            let mut proven_by_key: HashMap<String, (String, String, u16)> = HashMap::new();
            for (raw_key, origin) in proven {
                let norm_key = normalize_wsl_managed_key(raw_key);
                if norm_key.is_empty() || norm_key == HOME_CONNECTION_ID {
                    continue;
                }
                if !is_loopback_console_origin(origin) {
                    continue;
                }
                if let Some((host, port)) = parse_origin_host_port(origin) {
                    proven_by_key.insert(norm_key.to_owned(), (origin.clone(), host, port));
                }
            }

            let mut mutated = false;
            let mut torn_down = Vec::new();
            let mut seen_keys = BTreeSet::new();

            for entry in &mut inner.entries {
                let Some(ref mk) = entry.managed_key else { continue };
                if mk == HOME_CONNECTION_ID {
                    continue;
                }
                seen_keys.insert(mk.clone());
                match proven_by_key.get(mk) {
                    Some((origin, host, port)) => {
                        if entry.origin.as_deref() != Some(origin.as_str()) {
                            let had_origin = entry.origin.is_some();
                            entry.origin = Some(origin.clone());
                            entry.hostname = Some(host.clone());
                            entry.port = Some(*port);
                            if had_origin {
                                torn_down.push(entry.id.clone());
                            }
                            mutated = true;
                        }
                    }
                    None => {
                        if entry.origin.is_some() {
                            entry.origin = None;
                            entry.hostname = None;
                            entry.port = None;
                            torn_down.push(entry.id.clone());
                            mutated = true;
                        }
                    }
                }
            }

            // If a proven WSL Console arrives before shell called `sync_managed_targets`, register it.
            for (mk, (origin, host, port)) in proven_by_key {
                if seen_keys.contains(&mk) {
                    continue;
                }
                let id = inner.allocate_managed_id(&mk);
                inner.entries.push(InternalEntry {
                    id,
                    kind: "remote".to_owned(),
                    label: sanitize_label(&mk, "WSL"),
                    origin: Some(origin),
                    hostname: Some(host),
                    port: Some(port),
                    fingerprint: None,
                    approved: true,
                    closed: false,
                    requires_join: false,
                    managed_key: Some(mk),
                    known_host_id: None,
                    cookie_generation: 0,
                    cookies: BTreeMap::new(),
                });
                mutated = true;
            }

            (mutated, torn_down)
        };

        if changed {
            self.persist_state();
            self.notify_if_changed();
        }
        torn_down_ids
    }

    pub fn rename(&self, id: &str, label: &str) -> Option<RegisteredConnection> {
        let cleaned = sanitize_label(label, "");
        if cleaned.is_empty() {
            return None;
        }
        let (result, changed) = {
            let mut inner = self.inner.lock();
            let entry = inner.find_mut(id)?;
            if entry.label == cleaned {
                (entry.to_registered(), false)
            } else {
                entry.label = cleaned;
                (entry.to_registered(), true)
            }
        };
        if changed {
            self.persist_state();
            self.notify_if_changed();
        }
        Some(result)
    }

    pub fn forget(&self, id: &str) -> Option<RegisteredConnection> {
        let removed = {
            let mut inner = self.inner.lock();
            let pos = inner.entries.iter().position(|e| e.id == id)?;
            let entry = &inner.entries[pos];
            if entry.kind == "home" || entry.managed_key.is_some() {
                return None;
            }
            let entry = inner.entries.remove(pos);
            if let Some(ref origin) = entry.origin {
                inner.forgotten_known_origins.insert(origin.clone());
                if let Ok(url) = Url::parse(origin) {
                    if let Some(canon) = canonical_origin_string(&url) {
                        inner.forgotten_known_origins.insert(canon);
                    }
                }
            }
            if inner.preferred_id.as_deref() == Some(id) {
                inner.preferred_id = inner
                    .contains(HOME_CONNECTION_ID)
                    .then(|| HOME_CONNECTION_ID.to_owned());
            }
            entry.to_registered()
        };
        self.persist_state();
        self.persist_cookies();
        self.notify_if_changed();
        Some(removed)
    }

    pub fn mark_closed(&self, id: &str) -> bool {
        let (ok, changed) = {
            let mut inner = self.inner.lock();
            let Some(entry) = inner.find_mut(id) else { return false };
            if !entry.requires_join {
                return false;
            }
            if entry.closed {
                (true, false)
            } else {
                entry.closed = true;
                (true, true)
            }
        };
        if changed {
            self.persist_state();
            self.notify_if_changed();
        }
        ok
    }

    pub fn snapshot_request_credentials(&self, id: &str) -> Option<RequestCredentials> {
        let mut inner = self.inner.lock();
        let entry = inner.find_mut(id)?;
        let current_ms = now_ms();
        let expected_port = entry.port;
        entry
            .cookies
            .retain(|_, c| c.expires_at_ms.is_none_or(|exp| exp > current_ms));
        let mut pairs = Vec::new();
        for (name, cookie) in &entry.cookies {
            if let Some(cookie_port) = parse_fleet_cookie_port(name) {
                if expected_port != Some(cookie_port) {
                    continue;
                }
            }
            pairs.push(format!("{}={}", cookie.name, cookie.value));
        }
        Some(RequestCredentials {
            cookie_generation: entry.cookie_generation,
            cookie_header: if pairs.is_empty() {
                None
            } else {
                Some(pairs.join("; "))
            },
        })
    }

    fn cookie_lock_for(&self, id: &str) -> Arc<AsyncMutex<()>> {
        let mut locks = self.cookie_locks.lock();
        locks
            .entry(id.to_owned())
            .or_insert_with(|| Arc::new(AsyncMutex::new(())))
            .clone()
    }

    pub async fn apply_relay_set_cookies(
        &self,
        id: &str,
        expected_generation: u64,
        set_cookie_headers: &[String],
    ) -> bool {
        if set_cookie_headers.is_empty() {
            return false;
        }
        let lock = self.cookie_lock_for(id);
        let _guard = lock.lock().await;
        let mutated = {
            let mut inner = self.inner.lock();
            let Some(entry) = inner.find_mut(id) else { return false };
            if entry.cookie_generation != expected_generation {
                return false;
            }
            apply_set_cookie_lines_locked(entry, set_cookie_headers)
        };
        if mutated {
            self.persist_cookies();
        }
        mutated
    }

    pub async fn commit_join_cookies(
        &self,
        id: &str,
        set_cookie_headers: &[String],
        reject_if_closed: bool,
        clear_closed: bool,
    ) -> (bool, bool) {
        let lock = self.cookie_lock_for(id);
        let _guard = lock.lock().await;
        let (committed, closed, closed_changed) = {
            let mut inner = self.inner.lock();
            let Some(entry) = inner.find_mut(id) else {
                return (false, false);
            };
            if reject_if_closed && entry.closed {
                return (false, true);
            }
            apply_set_cookie_lines_locked(entry, set_cookie_headers);
            entry.cookie_generation += 1;
            let mut closed_changed = false;
            if clear_closed && entry.closed {
                entry.closed = false;
                closed_changed = true;
            }
            (true, entry.closed, closed_changed)
        };
        if committed {
            self.persist_cookies();
            if closed_changed {
                self.persist_state();
                self.notify_if_changed();
            }
        }
        (committed, closed)
    }

    /// Atomically validates remote join Set-Cookie headers, registers/repairs the remote server,
    /// and persists both state and cookies. Rolls back completely on persistence failure.
    pub async fn commit_remote_pairing(
        &self,
        origin: &str,
        hostname: &str,
        port: u16,
        fingerprint_raw: &str,
        label_raw: &str,
        set_cookie_headers: &[String],
        clear_closed: bool,
    ) -> Result<(RegisteredConnection, bool), &'static str> {
        if !is_remote_console_origin(origin) {
            return Err("remote_target_persist_failed");
        }
        let (parsed_host, parsed_port) =
            parse_origin_host_port(origin).ok_or("remote_target_persist_failed")?;
        if parsed_host != pin_hostname(hostname) || parsed_port != port {
            return Err("remote_target_persist_failed");
        }
        let fingerprint = normalize_fingerprint(fingerprint_raw);
        if !is_valid_fingerprint(&fingerprint) {
            return Err("remote_target_persist_failed");
        }

        // 1. Pre-validate all Set-Cookie headers before mutating memory or disk.
        if set_cookie_headers.is_empty() {
            return Err("remote_link_cookie_failed");
        }
        let current_ms = now_ms();
        let mut parsed_cookies = Vec::with_capacity(set_cookie_headers.len());
        let mut set_count = 0usize;
        for line in set_cookie_headers {
            let parsed = parse_set_cookie_for_port(line, Some(parsed_port), current_ms)
                .ok_or("remote_link_cookie_failed")?;
            if let ParsedSetCookie::Set(ref c) = parsed {
                if !c.secure {
                    return Err("remote_link_cookie_failed");
                }
                set_count += 1;
            }
            parsed_cookies.push(parsed);
        }
        if set_count == 0 {
            return Err("remote_link_cookie_failed");
        }

        let lock_key = {
            let inner = self.inner.lock();
            inner
                .entries
                .iter()
                .find(|e| e.origin.as_deref() == Some(origin) && e.kind == "remote")
                .map(|e| e.id.clone())
                .unwrap_or_else(|| format!("new:{origin}"))
        };
        let lock = self.cookie_lock_for(&lock_key);
        let _guard = lock.lock().await;

        let norm_origin = Url::parse(origin)
            .ok()
            .and_then(|u| canonical_origin_string(&u))
            .unwrap_or_else(|| origin.to_owned());

        // Snapshot full mutable state before edit for exact rollback if persistence fails.
        let (rollback_entries, rollback_id_by_origin, rollback_forgotten, result_reg, repaired) = {
            let mut inner = self.inner.lock();
            let snap_entries = inner.entries.clone();
            let snap_id_by_origin = inner.id_by_origin.clone();
            let snap_forgotten = inner.forgotten_known_origins.clone();

            inner.forgotten_known_origins.remove(origin);
            inner.forgotten_known_origins.remove(&norm_origin);

            if let Some(existing) = inner
                .entries
                .iter_mut()
                .find(|e| e.origin.as_deref() == Some(origin) && e.kind == "remote")
            {
                let fp_changed = existing
                    .fingerprint
                    .as_deref()
                    .is_some_and(|fp| fp != fingerprint);
                existing.hostname = Some(parsed_host.clone());
                existing.port = Some(parsed_port);
                existing.fingerprint = Some(fingerprint.clone());
                existing.approved = true;
                if clear_closed {
                    existing.closed = false;
                }
                if fp_changed {
                    existing.cookies.clear();
                }
                for item in &parsed_cookies {
                    match item {
                        ParsedSetCookie::Delete(name) => {
                            existing.cookies.remove(name);
                        }
                        ParsedSetCookie::Set(c) => {
                            existing.cookies.insert(c.name.clone(), c.clone());
                        }
                    }
                }
                existing.cookie_generation += 1;
                let reg = existing.to_registered();
                (snap_entries, snap_id_by_origin, snap_forgotten, reg, true)
            } else {
                let id = inner.allocate_remote_id(origin, None);
                let safe_label = {
                    let s = sanitize_access_label(label_raw);
                    sanitize_label(if s.is_empty() { label_raw } else { &s }, &parsed_host)
                };
                let mut new_cookies = BTreeMap::new();
                for item in &parsed_cookies {
                    match item {
                        ParsedSetCookie::Delete(name) => {
                            new_cookies.remove(name);
                        }
                        ParsedSetCookie::Set(c) => {
                            new_cookies.insert(c.name.clone(), c.clone());
                        }
                    }
                }
                let entry = InternalEntry {
                    id,
                    kind: "remote".to_owned(),
                    label: safe_label,
                    origin: Some(origin.to_owned()),
                    hostname: Some(parsed_host),
                    port: Some(parsed_port),
                    fingerprint: Some(fingerprint),
                    approved: true,
                    closed: false,
                    requires_join: true,
                    managed_key: None,
                    known_host_id: None,
                    cookie_generation: 1,
                    cookies: new_cookies,
                };
                let reg = entry.to_registered();
                inner.entries.push(entry);
                (snap_entries, snap_id_by_origin, snap_forgotten, reg, false)
            }
        };

        let mut state_written = false;
        let persist_result: Result<(), String> = (|| {
            self.persist_state_strict()?;
            state_written = true;
            self.persist_cookies_strict()?;
            Ok(())
        })();

        if persist_result.is_err() {
            self.log
                .info("connection-registry commitRemotePairing persist failed; rolling back");
            {
                let mut inner = self.inner.lock();
                inner.entries = rollback_entries;
                inner.id_by_origin = rollback_id_by_origin;
                inner.forgotten_known_origins = rollback_forgotten;
            }
            if state_written {
                let _ = self.persist_state_strict();
            }
            return Err("remote_target_persist_failed");
        }

        self.notify_if_changed();
        Ok((result_reg, repaired))
    }

    pub fn flush(&self) {
        self.persist_state();
        self.persist_cookies();
    }

    fn load_from_disk(&self) {
        let mut inner = self.inner.lock();

        if let Some(ref state_path) = self.state_path {
            if let Ok(raw) = fs::read_to_string(state_path) {
                match serde_json::from_str::<PersistedRegistryFile>(&raw) {
                    Ok(parsed) if parsed.schema_version == 1 => {
                        if let Some(pref) = parsed.preferred_id {
                            if is_valid_connection_id(&pref) {
                                inner.preferred_id = Some(pref);
                            }
                        }
                        for (origin, id) in parsed.id_by_origin {
                            if is_valid_connection_id(&id) && id != HOME_CONNECTION_ID {
                                inner.id_by_origin.insert(origin, id);
                            }
                        }
                        for (key, id) in parsed.id_by_managed_key {
                            if is_valid_connection_id(&id) && id != HOME_CONNECTION_ID {
                                inner.id_by_managed_key.insert(key, id);
                            }
                        }
                        for origin in parsed.forgotten_known_origins {
                            if !origin.is_empty() {
                                inner.forgotten_known_origins.insert(origin);
                            }
                        }
                        for raw_conn in parsed.connections {
                            if !is_valid_connection_id(&raw_conn.id) || raw_conn.id == HOME_CONNECTION_ID {
                                continue;
                            }
                            let fp = raw_conn.fingerprint.as_deref().and_then(|s| {
                                let norm = normalize_fingerprint(s);
                                is_valid_fingerprint(&norm).then_some(norm)
                            });
                            let entry = InternalEntry {
                                id: raw_conn.id.clone(),
                                kind: "remote".to_owned(),
                                label: sanitize_label(&raw_conn.label, &raw_conn.id),
                                origin: raw_conn.origin.clone(),
                                hostname: raw_conn.hostname.as_deref().map(pin_hostname),
                                port: raw_conn.port,
                                fingerprint: fp,
                                approved: raw_conn.approved,
                                closed: raw_conn.closed,
                                requires_join: raw_conn.requires_join,
                                managed_key: raw_conn.managed_key.clone(),
                                known_host_id: raw_conn.known_host_id.clone(),
                                cookie_generation: 0,
                                cookies: BTreeMap::new(),
                            };
                            if let Some(ref origin) = entry.origin {
                                inner.id_by_origin.insert(origin.clone(), entry.id.clone());
                            }
                            if let Some(ref mk) = entry.managed_key {
                                inner.id_by_managed_key.insert(mk.clone(), entry.id.clone());
                            }
                            inner.entries.push(entry);
                        }
                    }
                    _ => {
                        self.log.info("connection-registry state load ignored: invalid format");
                    }
                }
            }
        }

        // Non-destructively read existing Console `known-hosts.json` without mutating it.
        if let Some(ref known_path) = self.known_hosts_path {
            if let Ok(raw) = fs::read_to_string(known_path) {
                if let Ok(parsed) = serde_json::from_str::<KnownHostsFile>(&raw) {
                    if parsed.version == 1 {
                        import_known_hosts_locked(&mut inner, &parsed.hosts, false);
                    }
                }
            }
        }

        // Restore persisted cookies (never touches keychain unless file exists and encrypted == true).
        if let Some(ref cookies_path) = self.cookies_path {
            if let Ok(raw) = fs::read_to_string(cookies_path) {
                if let Ok(parsed) = serde_json::from_str::<PersistedCookiesFile>(&raw) {
                    if parsed.schema_version == 1 || parsed.schema_version == 2 {
                        let decoded: Option<Value> = if parsed.encrypted {
                            if let (Some(ct), Some(cipher)) = (parsed.data.as_str(), self.cookie_cipher.as_ref()) {
                                match cipher.decrypt(ct) {
                                    Ok(plain) => serde_json::from_str(&plain).ok(),
                                    Err(_) => {
                                        self.log.info("connection-registry cookies decryption failed on load; discarded stored cookies");
                                        None
                                    }
                                }
                            } else {
                                self.log.info("connection-registry cookies decryption unavailable on load; discarded stored cookies");
                                None
                            }
                        } else if parsed.data.is_object() {
                            Some(parsed.data)
                        } else {
                            None
                        };

                        if let Some(Value::Object(map)) = decoded {
                            let current_ms = now_ms();
                            for (id, raw_val) in map {
                                let Some(entry) = inner.find_mut(&id) else { continue };
                                let list_val = if parsed.schema_version == 2 {
                                    let Some(bucket) = raw_val.as_object() else { continue };
                                    let bucket_fp = match bucket.get("fingerprint") {
                                        Some(Value::String(s)) => {
                                            let norm = normalize_fingerprint(s);
                                            if !is_valid_fingerprint(&norm) {
                                                continue;
                                            }
                                            Some(norm)
                                        }
                                        Some(Value::Null) => None,
                                        _ => continue,
                                    };
                                    if entry.fingerprint != bucket_fp || (entry.requires_join && bucket_fp.is_none()) {
                                        self.log.info(format!(
                                            "connection-registry discarded mismatched-fingerprint cookies on load id={id}"
                                        ));
                                        continue;
                                    }
                                    bucket.get("cookies")
                                } else {
                                    Some(&raw_val)
                                };

                                let Some(Value::Array(cookies)) = list_val else { continue };
                                for item in cookies {
                                    let Ok(c) = serde_json::from_value::<StoredCookie>(item.clone()) else { continue };
                                    if c.name.is_empty() || c.value.is_empty() {
                                        continue;
                                    }
                                    if let Some(cookie_port) = parse_fleet_cookie_port(&c.name) {
                                        if entry.port != Some(cookie_port) {
                                            continue;
                                        }
                                    }
                                    if c.expires_at_ms.is_some_and(|exp| exp <= current_ms) {
                                        continue;
                                    }
                                    entry.cookies.insert(c.name.clone(), c);
                                }
                            }
                        }
                    }
                } else {
                    self.log.info("connection-registry cookies load ignored: invalid cookie store");
                }
            }
        }

        inner.last_signature = inner.projection_signature();
    }

    fn persist_state_strict(&self) -> Result<(), String> {
        let Some(ref state_path) = self.state_path else { return Ok(()) };
        let _persist_guard = self.persist_lock.lock();
        let payload = {
            let inner = self.inner.lock();
            PersistedRegistryFile {
                schema_version: 1,
                preferred_id: inner.preferred_id.clone(),
                id_by_origin: inner.id_by_origin.clone(),
                id_by_managed_key: inner.id_by_managed_key.clone(),
                connections: inner
                    .entries
                    .iter()
                    .filter(|e| e.kind != "home")
                    .map(|e| PersistedConnectionMeta {
                        id: e.id.clone(),
                        kind: e.kind.clone(),
                        label: e.label.clone(),
                        origin: e.origin.clone(),
                        hostname: e.hostname.clone(),
                        port: e.port,
                        fingerprint: e.fingerprint.clone(),
                        approved: e.approved,
                        closed: e.closed,
                        requires_join: e.requires_join,
                        managed_key: e.managed_key.clone(),
                        known_host_id: e.known_host_id.clone(),
                    })
                    .collect(),
                forgotten_known_origins: inner.forgotten_known_origins.iter().cloned().collect(),
            }
        };
        write_atomic_json(state_path, &payload, false).map_err(|e| e.to_string())
    }

    fn persist_state(&self) {
        if let Err(err) = self.persist_state_strict() {
            self.log.info(format!("connection-registry state save failed: {err}"));
        }
    }

    fn persist_cookies_strict(&self) -> Result<(), String> {
        let Some(ref cookies_path) = self.cookies_path else { return Ok(()) };
        let _persist_guard = self.persist_lock.lock();
        let by_id: BTreeMap<String, PersistedCookieBucketV2> = {
            let inner = self.inner.lock();
            let current_ms = now_ms();
            let mut out = BTreeMap::new();
            for entry in &inner.entries {
                let live: Vec<StoredCookie> = entry
                    .cookies
                    .values()
                    .filter(|c| c.expires_at_ms.is_none_or(|exp| exp > current_ms))
                    .cloned()
                    .collect();
                if !live.is_empty() {
                    out.insert(
                        entry.id.clone(),
                        PersistedCookieBucketV2 {
                            fingerprint: entry.fingerprint.clone(),
                            cookies: live,
                        },
                    );
                }
            }
            out
        };

        if by_id.is_empty() {
            // Never access keychain or create an empty file when there are no cookies to persist.
            if !cookies_path.exists() {
                return Ok(());
            }
            let empty = PersistedCookiesFile {
                schema_version: 2,
                encrypted: false,
                data: json!({}),
            };
            return write_atomic_json(cookies_path, &empty, true)
                .map_err(|_| "cookie_save_failed".to_owned());
        }

        let payload = if let Some(ref cipher) = self.cookie_cipher {
            let plain = serde_json::to_string(&by_id).map_err(|_| "cookie_serialize_failed".to_owned())?;
            let ct = cipher.encrypt(&plain)?;
            PersistedCookiesFile {
                schema_version: 2,
                encrypted: true,
                data: Value::String(ct),
            }
        } else {
            PersistedCookiesFile {
                schema_version: 2,
                encrypted: false,
                data: serde_json::to_value(&by_id).unwrap_or_else(|_| json!({})),
            }
        };

        write_atomic_json(cookies_path, &payload, true)
            .map_err(|_| "cookie_save_failed".to_owned())
    }

    fn persist_cookies(&self) {
        if self.persist_cookies_strict().is_err() {
            self.log.info("connection-registry cookie save failed");
        }
    }
}

fn import_known_hosts_locked(inner: &mut Inner, hosts: &[KnownHostEntry], overwrite_existing: bool) -> bool {
    let mut changed = false;
    for raw in hosts {
        if !is_remote_console_origin(&raw.origin) {
            continue;
        }
        let Ok(url) = Url::parse(&raw.origin) else { continue };
        let Some(norm_origin) = canonical_origin_string(&url) else { continue };
        if inner.forgotten_known_origins.contains(&raw.origin)
            || inner.forgotten_known_origins.contains(&norm_origin)
        {
            continue;
        }
        let Some((hostname, port)) = parse_origin_host_port(&raw.origin) else { continue };
        let fp = normalize_fingerprint(&raw.fingerprint);
        if !is_valid_fingerprint(&fp) {
            continue;
        }

        if let Some(existing) = inner
            .entries
            .iter_mut()
            .find(|e| e.origin.as_deref() == Some(raw.origin.as_str()) && e.kind == "remote")
        {
            if !overwrite_existing {
                if existing.known_host_id.is_none() && !raw.id.is_empty() {
                    existing.known_host_id = Some(raw.id.clone());
                }
                continue;
            }
            let next_label = sanitize_label(&raw.label, &existing.label);
            let next_kh = (!raw.id.is_empty()).then(|| raw.id.clone());
            if existing.fingerprint.as_deref() != Some(fp.as_str())
                || existing.label != next_label
                || (next_kh.is_some() && existing.known_host_id != next_kh)
            {
                existing.fingerprint = Some(fp);
                existing.label = next_label;
                existing.hostname = Some(hostname);
                existing.port = Some(port);
                existing.approved = true;
                if next_kh.is_some() {
                    existing.known_host_id = next_kh;
                }
                changed = true;
            }
            continue;
        }

        let cand = (!raw.id.is_empty()).then_some(raw.id.as_str());
        let id = inner.allocate_remote_id(&raw.origin, cand);
        inner.entries.push(InternalEntry {
            id,
            kind: "remote".to_owned(),
            label: sanitize_label(&raw.label, &hostname),
            origin: Some(raw.origin.clone()),
            hostname: Some(hostname),
            port: Some(port),
            fingerprint: Some(fp),
            approved: true,
            closed: false,
            requires_join: true,
            managed_key: None,
            known_host_id: (!raw.id.is_empty()).then(|| raw.id.clone()),
            cookie_generation: 0,
            cookies: BTreeMap::new(),
        });
        changed = true;
    }
    changed
}

fn apply_set_cookie_lines_locked(entry: &mut InternalEntry, lines: &[String]) -> bool {
    let current_ms = now_ms();
    let mut mutated = false;
    for line in lines {
        let Some(parsed) = parse_set_cookie_for_port(line, entry.port, current_ms) else { continue };
        match parsed {
            ParsedSetCookie::Delete(name) => {
                if entry.cookies.remove(&name).is_some() {
                    mutated = true;
                }
            }
            ParsedSetCookie::Set(cookie) => {
                entry.cookies.insert(cookie.name.clone(), cookie);
                mutated = true;
            }
        }
    }
    mutated
}

fn write_atomic_json<T: Serialize>(path: &Path, payload: &T, private_file: bool) -> std::io::Result<()> {
    let mut content = serde_json::to_string_pretty(payload)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    content.push('\n');
    write_atomic_file(path, content.as_bytes(), private_file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_ids_and_origins_strictly() {
        assert!(is_valid_connection_id("home"));
        assert!(is_valid_connection_id("conn-abc_1.2"));
        assert!(!is_valid_connection_id("."));
        assert!(!is_valid_connection_id(".."));
        assert!(!is_valid_connection_id("a:b"));
        assert!(!is_valid_connection_id("a/b"));

        assert!(is_loopback_console_origin("http://127.0.0.1:4173"));
        assert!(is_loopback_console_origin("http://[::1]:4173"));
        assert!(!is_loopback_console_origin("http://127.0.0.1"));
        assert!(!is_loopback_console_origin("https://127.0.0.1:4173"));
        assert!(!is_loopback_console_origin("http://127.0.0.1:4173/"));

        assert!(is_remote_console_origin("https://example.com:8443"));
        assert!(is_remote_console_origin("https://127.0.0.1:8443"));
        assert!(!is_remote_console_origin("http://example.com:8443"));
    }

    #[test]
    fn enforces_cookie_port_isolation_and_rejects_domain() {
        let now = 1_700_000_000_000i64;
        // Wrong port rejected
        assert!(parse_set_cookie_for_port("fleet_console_session_9000=abc; Secure", Some(8443), now).is_none());
        // Domain attribute rejected
        assert!(parse_set_cookie_for_port("fleet_console_session_8443=abc; Domain=example.com; Secure", Some(8443), now).is_none());
        // Matching port accepted
        match parse_set_cookie_for_port("fleet_console_session_8443=abc; Path=/; HttpOnly; Secure; Max-Age=3600", Some(8443), now) {
            Some(ParsedSetCookie::Set(c)) => {
                assert_eq!(c.name, "fleet_console_session_8443");
                assert_eq!(c.value, "abc");
                assert!(c.secure);
                assert!(c.http_only);
                assert_eq!(c.expires_at_ms, Some(now + 3_600_000));
            }
            _ => panic!("expected set cookie"),
        }
    }

    #[test]
    fn creates_missing_data_dir_with_0700_and_survives_concurrent_flushes() {
        let root = std::env::temp_dir().join(format!("fleet-reg-persist-{}", uuid::Uuid::new_v4()));
        let user_data = root.join("nested").join("Fleet Console Newer");
        let state_path = user_data.join("desktop-connections.json");
        let cookies_path = user_data.join("desktop-relay-cookies.json");
        let log_dir = root.join("logs");

        // Directory does NOT exist before opening registry.
        assert!(!user_data.exists());
        let reg = ConnectionRegistry::open(
            Some(state_path.clone()),
            Some(cookies_path.clone()),
            None,
            None,
            "en".to_owned(),
            Logger::new(&log_dir),
        );

        let rt = tokio::runtime::Runtime::new().unwrap();
        let (entry, _) = rt
            .block_on(reg.commit_remote_pairing(
                "https://127.0.0.1:8443",
                "127.0.0.1",
                8443,
                &"AB".repeat(32),
                "Remote Box",
                &["fleet_console_session_8443=secret123; Path=/; HttpOnly; Secure".to_owned()],
                false,
            ))
            .expect("commit remote pairing into non-existent data dir");

        assert!(state_path.exists());
        assert!(cookies_path.exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&user_data).unwrap().permissions().mode() & 0o777, 0o700);
            assert_eq!(fs::metadata(&cookies_path).unwrap().permissions().mode() & 0o777, COOKIE_FILE_MODE);
        }

        // Concurrent flushes + renames must never fail with ENOENT or lose state.
        let mut threads = Vec::new();
        for i in 0..8 {
            let r = Arc::clone(&reg);
            let id = entry.id.clone();
            threads.push(std::thread::spawn(move || {
                for j in 0..10 {
                    let _ = r.rename(&id, &format!("Remote-{i}-{j}"));
                    r.flush();
                }
            }));
        }
        for t in threads {
            t.join().unwrap();
        }
        let final_entry = reg.rename(&entry.id, "Final Remote Label").unwrap();
        assert_eq!(final_entry.label, "Final Remote Label");
        reg.flush();

        // Reload from disk and verify connection + cookie survived intact with zero leftover .tmp files.
        let reloaded = ConnectionRegistry::open(
            Some(state_path),
            Some(cookies_path),
            None,
            None,
            "en".to_owned(),
            Logger::new(&log_dir),
        );
        let loaded = reloaded.get(&entry.id).expect("persisted remote connection");
        assert_eq!(loaded.label, "Final Remote Label");
        let creds = reloaded.snapshot_request_credentials(&entry.id).unwrap();
        assert_eq!(creds.cookie_header.as_deref(), Some("fleet_console_session_8443=secret123"));

        let leftover_tmps: Vec<_> = fs::read_dir(&user_data)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftover_tmps.is_empty(), "leftover tmp files: {leftover_tmps:?}");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn manages_wsl_targets_lifecycle_stable_ids_and_teardown() {
        let root = std::env::temp_dir().join(format!("fleet-reg-wsl-{}", uuid::Uuid::new_v4()));
        let state_path = root.join("desktop-connections.json");
        let log = Logger::new(&root.join("logs"));
        let reg = ConnectionRegistry::open(Some(state_path.clone()), None, None, None, "en".into(), log.clone());
        reg.register_home("http://127.0.0.1:4100", None).unwrap();

        // 1. Register a running proven WSL target (both "wsl:ubuntu" and "ubuntu" normalize identically).
        let s1 = reg.sync_managed_targets(&[RegisterManagedTarget {
            managed_key: "wsl:ubuntu".into(),
            label: "Ubuntu".into(),
            origin: Some("http://127.0.0.1:4201".into()),
        }]);
        assert_eq!(s1.registered.len(), 1);
        assert_eq!(s1.registered[0].0, "ubuntu");
        let wsl_id = s1.registered[0].1.clone();
        assert_eq!(wsl_id, "wsl-ubuntu");
        assert!(s1.torn_down_ids.is_empty());

        let conn = reg.find_by_managed_key("ubuntu").unwrap();
        assert_eq!(conn.id, wsl_id);
        assert_eq!(conn.origin.as_deref(), Some("http://127.0.0.1:4201"));
        assert!(!conn.requires_join);
        assert!(conn.approved);
        assert!(reg.forget(&wsl_id).is_none(), "managed WSL target cannot be forgotten");

        let boot = reg.bootstrap_json();
        let wsl_proj = boot["all"].as_array().unwrap().iter().find(|r| r["id"] == wsl_id).unwrap();
        assert_eq!(wsl_proj["machineId"], "ubuntu");
        assert_eq!(wsl_proj["accessPath"], "wsl");
        assert_eq!(wsl_proj["requiresJoin"], false);

        // 2. Stopping WSL keeps registration & label with origin=None, and requests teardown.
        let s2 = reg.sync_managed_targets(&[RegisterManagedTarget {
            managed_key: "ubuntu".into(),
            label: "Ubuntu".into(),
            origin: None,
        }]);
        assert_eq!(s2.torn_down_ids, vec![wsl_id.clone()]);
        let stopped = reg.get(&wsl_id).unwrap();
        assert_eq!(stopped.origin, None);
        assert_eq!(stopped.label, "Ubuntu");

        // 3. Re-proving via Fact::ManagedSynced restores origin; port change requests teardown.
        assert!(reg.reconcile_proven_managed_origins(&[("wsl:ubuntu".into(), "http://127.0.0.1:4202".into())]).is_empty());
        assert_eq!(reg.get(&wsl_id).unwrap().origin.as_deref(), Some("http://127.0.0.1:4202"));
        let td = reg.reconcile_proven_managed_origins(&[("wsl:ubuntu".into(), "http://127.0.0.1:4203".into())]);
        assert_eq!(td, vec![wsl_id.clone()]);

        // 4. Removing WSL target unregisters it and tears down.
        let s3 = reg.sync_managed_targets(&[]);
        assert!(s3.registered.is_empty());
        assert_eq!(s3.torn_down_ids, vec![wsl_id.clone()]);
        assert!(reg.get(&wsl_id).is_none());

        // 5. Re-adding the same managed_key reuses the remembered opaque id after reload.
        let reloaded = ConnectionRegistry::open(Some(state_path), None, None, None, "en".into(), log);
        let s4 = reloaded.sync_managed_targets(&[RegisterManagedTarget {
            managed_key: "ubuntu".into(),
            label: "Ubuntu 24.04".into(),
            origin: None,
        }]);
        assert_eq!(s4.registered[0].1, wsl_id);

        let _ = fs::remove_dir_all(&root);
    }
}
