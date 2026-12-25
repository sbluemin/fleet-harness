//! Main side of `window.fleetDesktop`. Same five checks as fleet-desktop/src/screen-bridge.ts: registered document and main
//! frame (webhost), exact origin (webhost), sender budget + catalog role, per-action budget, argument validation (handler).

use std::{collections::HashMap, sync::{atomic::{AtomicBool, Ordering}, Arc, OnceLock}, time::Instant};

use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{log::Logger, types::Role, BoxFuture};

#[derive(Debug, Clone)]
pub struct Caller {
    /// Webview label. Ownership key for sockets, captures and streams.
    pub label: String,
    pub role: Role,
}

#[derive(Debug)]
pub enum BridgeError {
    /// Arguments failed validation. Never log the values.
    InvalidArgs,
    /// Rejects the promise with `Error(message)`.
    Failed(String),
}
impl<E: std::error::Error> From<E> for BridgeError {
    fn from(error: E) -> Self { Self::Failed(error.to_string()) }
}

pub type BridgeResult = std::result::Result<Value, BridgeError>;
type Handler = Arc<dyn Fn(Value, Caller) -> BoxFuture<BridgeResult> + Send + Sync>;
type Section = Arc<dyn Fn(&Caller) -> Value + Send + Sync>;
type Deliver = Box<dyn Fn(&str, String) + Send + Sync>;

#[derive(Deserialize)]
struct Budget { capacity: f64, #[serde(rename = "refillPerSecond")] refill: f64 }
#[derive(Deserialize)]
struct ActionSpec { budget: Budget, roles: Vec<Role> }
#[derive(Deserialize)]
struct EventSpec { audience: Vec<Role> }
#[derive(Deserialize)]
struct Catalog { actions: HashMap<String, ActionSpec>, events: HashMap<String, EventSpec> }

const SENDER_CAPACITY: f64 = 1_200.0;
const SENDER_REFILL: f64 = 600.0;

pub enum To<'a> {
    /// Every registered document the catalog audience allows.
    Audience,
    /// One document, still subject to the catalog audience.
    Label(&'a str),
}

pub struct Bridge {
    catalog: Catalog,
    handlers: Mutex<HashMap<String, Handler>>,
    sections: Mutex<Vec<(Role, String, Section)>>,
    documents: Mutex<HashMap<String, Role>>,
    buckets: Mutex<HashMap<(String, String), (f64, Instant)>>,
    deliver: OnceLock<Deliver>,
    closing: AtomicBool,
    log: Logger,
}

impl Bridge {
    pub fn new(log: Logger) -> Self {
        let catalog = serde_json::from_str(include_str!("../../gen/bridge-catalog.json")).expect("bridge catalog");
        Self {
            catalog, log, handlers: Default::default(), sections: Default::default(), documents: Default::default(),
            buckets: Default::default(), deliver: OnceLock::new(), closing: AtomicBool::new(false),
        }
    }

    /// Register the one handler of a catalog action. Panics on an unknown or doubly registered name.
    pub fn on<F, Fut>(&self, action: &str, handler: F)
    where F: Fn(Value, Caller) -> Fut + Send + Sync + 'static, Fut: std::future::Future<Output = BridgeResult> + Send + 'static {
        assert!(self.catalog.actions.contains_key(action), "bridge action is not in the catalog: {action}");
        let previous = self.handlers.lock().insert(action.into(), Arc::new(move |args, caller| Box::pin(handler(args, caller))));
        assert!(previous.is_none(), "bridge action registered twice: {action}");
    }

    /// Contribute one top-level key of a role's bootstrap. Evaluated on every document load, on the main thread: no I/O.
    pub fn section(&self, role: Role, key: &str, value: impl Fn(&Caller) -> Value + Send + Sync + 'static) {
        self.sections.lock().push((role, key.into(), Arc::new(value)));
    }

    pub fn bootstrap(&self, caller: &Caller) -> Value {
        let sections: Vec<_> = self.sections.lock().iter().filter(|(role, ..)| *role == caller.role)
            .map(|(_, key, value)| (key.clone(), value.clone())).collect();
        let mut out = serde_json::Map::from_iter([("schemaVersion".into(), json!(1)), ("platform".into(), json!(if cfg!(windows) { "win32" } else { "darwin" }))]);
        if caller.role != Role::Main { out.insert("document".into(), json!(caller.role)); }
        for (key, value) in sections { out.insert(key, value(caller)); }
        Value::Object(out)
    }

    pub fn emit(&self, topic: &str, payload: Value, to: To) {
        let Some(spec) = self.catalog.events.get(topic) else { self.log.error(format!("bridge topic is not in the catalog: {topic}")); return };
        let Some(deliver) = self.deliver.get() else { return };
        let envelope = json!({ "topic": topic, "payload": payload }).to_string();
        let targets: Vec<String> = self.documents.lock().iter()
            .filter(|(label, role)| spec.audience.contains(role) && match &to { To::Audience => true, To::Label(only) => *only == label.as_str() })
            .map(|(label, _)| label.clone()).collect();
        for label in targets { deliver(&label, envelope.clone()); }
    }

    /// Actions in the catalog without a handler. Logged at startup; must be empty in a finished build.
    pub fn missing(&self) -> Vec<String> {
        let handlers = self.handlers.lock();
        let mut names: Vec<_> = self.catalog.actions.keys().filter(|name| !handlers.contains_key(*name)).cloned().collect();
        names.sort();
        names
    }

    pub fn close(&self) { self.closing.store(true, Ordering::SeqCst); }

    // ── webhost side ────────────────────────────────────────────────────────
    pub(super) fn attach(&self, label: &str, role: Role) { self.documents.lock().insert(label.into(), role); }
    pub(super) fn detach(&self, label: &str) {
        self.documents.lock().remove(label);
        self.buckets.lock().retain(|(owner, _), _| owner != label);
    }
    pub(super) fn set_deliver(&self, deliver: Deliver) { let _ = self.deliver.set(deliver); }

    fn spend(&self, label: &str, bucket: &str, capacity: f64, refill: f64) -> bool {
        let mut buckets = self.buckets.lock();
        let now = Instant::now();
        let state = buckets.entry((label.into(), bucket.into())).or_insert((capacity, now));
        state.0 = (state.0 + now.duration_since(state.1).as_secs_f64() * refill).min(capacity);
        state.1 = now;
        if state.0 < 1.0 { return false }
        state.0 -= 1.0;
        true
    }

    /// `message` is what shim/entry.ts posted: `{ action, args }` as JSON text. Err is the rejection message.
    pub(super) fn call(self: &Arc<Self>, caller: Caller, message: &str) -> BoxFuture<std::result::Result<Value, String>> {
        let reject = |reason: &str| { let text = format!("bridge_rejected:{reason}"); Box::pin(async move { Err(text) }) as BoxFuture<_> };
        if self.closing.load(Ordering::SeqCst) { return Box::pin(async { Ok(json!({ "ok": false, "shuttingDown": true })) }) }
        if self.documents.lock().get(&caller.label) != Some(&caller.role) { return reject("unauthorized_frame") }
        if !self.spend(&caller.label, "", SENDER_CAPACITY, SENDER_REFILL) { self.log.info("bridge rejected: rate_limited (sender_total)"); return reject("rate_limited") }
        let Ok(Value::Object(mut body)) = serde_json::from_str::<Value>(message) else { return reject("invalid_args") };
        let action = body.get("action").and_then(Value::as_str).unwrap_or_default().to_owned();
        let Some(spec) = self.catalog.actions.get(&action).filter(|spec| spec.roles.contains(&caller.role)) else {
            self.log.info("bridge rejected: unknown_action"); return reject("unknown_action")
        };
        if !self.spend(&caller.label, &action, spec.budget.capacity, spec.budget.refill) {
            self.log.info(format!("bridge rejected: rate_limited ({action})")); return reject("rate_limited")
        }
        let Some(handler) = self.handlers.lock().get(&action).cloned() else {
            self.log.error(format!("bridge action has no handler: {action}")); return reject("unknown_action")
        };
        let log = self.log.clone();
        let work = handler(body.remove("args").unwrap_or(Value::Null), caller);
        Box::pin(async move {
            work.await.map_err(|error| match error {
                BridgeError::InvalidArgs => { log.info(format!("bridge rejected: invalid_args ({action})")); "bridge_rejected:invalid_args".into() }
                BridgeError::Failed(message) => message,
            })
        })
    }
}

/// Bytes across the bridge travel as `{ "$b64": "…" }`; the shim turns them into Uint8Array and back.
pub fn binary(bytes: &[u8]) -> Value {
    use base64::Engine;
    json!({ "$b64": base64::engine::general_purpose::STANDARD.encode(bytes) })
}
pub fn as_binary(value: &Value) -> Option<Vec<u8>> {
    use base64::Engine;
    let object = value.as_object().filter(|object| object.len() == 1)?;
    base64::engine::general_purpose::STANDARD.decode(object.get("$b64")?.as_str()?).ok()
}
