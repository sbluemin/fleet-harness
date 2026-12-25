//! `shell.managed*` bridge operations, macOS TCC permission reads/requests, and wake notifications.
//! Ports `runtime/fleet-desktop/src/managed-lifecycle-bridge.ts` and `computer-capture.ts` permission helpers.

use std::{
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use parking_lot::Mutex;
use serde_json::{json, Value};

use crate::core::{
    bridge::{BridgeError, To},
    ctx::Ctx,
};
#[cfg(target_os = "macos")]
use crate::core::hub::Fact;
use super::{
    environment::read_installed_version,
    lifecycle::{self, console_lifecycle_actions, now_epoch_ms},
    managed::ManagedManager,
    supervisor::{origin_from_endpoint, HOME_CONNECTION_KEY},
};

const SCREEN_RECORDING_SETTINGS_URL: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";
const PERMISSION_COOLDOWN_SECS: u64 = 5;

pub struct ManagedOps {
    ctx: Ctx,
    managed: Arc<ManagedManager>,
    in_flight: AtomicBool,
    restarting_since: Mutex<Option<i64>>,
    updating: AtomicBool,
    update_failed: AtomicBool,
    revision: AtomicU64,
    last_details_key: Mutex<Option<String>>,
    cached_home_details: Mutex<Option<Value>>,
    last_screen_settings: Mutex<Option<Instant>>,
    last_accessibility_req: Mutex<Option<Instant>>,
}

impl ManagedOps {
    pub fn new(ctx: Ctx, managed: Arc<ManagedManager>) -> Arc<Self> {
        Arc::new(Self {
            ctx,
            managed,
            in_flight: AtomicBool::new(false),
            restarting_since: Mutex::new(None),
            updating: AtomicBool::new(false),
            update_failed: AtomicBool::new(false),
            revision: AtomicU64::new(0),
            last_details_key: Mutex::new(None),
            cached_home_details: Mutex::new(None),
            last_screen_settings: Mutex::new(None),
            last_accessibility_req: Mutex::new(None),
        })
    }

    pub fn bootstrap_states(&self) -> Vec<Value> {
        let Some(details) = self.cached_home_details.lock().clone() else {
            return Vec::new();
        };
        let Some(obj) = details.as_object() else {
            return Vec::new();
        };
        vec![json!({
            "target": obj.get("target").cloned().unwrap_or(json!(HOME_CONNECTION_KEY)),
            "lifecycle": obj.get("lifecycle").cloned().unwrap_or(Value::Null),
            "phase": obj.get("phase").cloned().unwrap_or(Value::Null),
            "actions": obj.get("actions").cloned().unwrap_or(json!([])),
            "management": obj.get("management").cloned().unwrap_or(json!("unknown")),
            "version": obj.get("version").cloned().unwrap_or(Value::Null),
            "unverified": obj.get("unverified").cloned().unwrap_or(json!(false)),
            "failure": obj.get("failure").cloned().unwrap_or(Value::Null),
        })]
    }

    #[allow(dead_code)]
    pub fn set_update_status(&self, updating: bool, failed: bool) {
        self.updating.store(updating, Ordering::SeqCst);
        self.update_failed.store(failed, Ordering::SeqCst);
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
        let rev = self.revision.load(Ordering::SeqCst);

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
        let mut key_copy = details.clone();
        key_copy["revision"] = json!(0);
        let key = key_copy.to_string();

        let changed = {
            let mut last = self.last_details_key.lock();
            if last.as_deref() == Some(key.as_str()) {
                false
            } else {
                *last = Some(key);
                true
            }
        };
        if changed {
            let next_rev = self.revision.fetch_add(1, Ordering::SeqCst) + 1;
            details["revision"] = json!(next_rev);
            *self.cached_home_details.lock() = Some(details.clone());
            self.ctx.bridge.emit(
                "shell.managedDetailsChanged",
                json!({ "target": HOME_CONNECTION_KEY, "details": details }),
                To::Label("main"),
            );
        } else if self.cached_home_details.lock().is_none() {
            *self.cached_home_details.lock() = Some(details.clone());
        }
        details
    }

    pub async fn run_home_action(&self, target: &str, action: &str) -> Value {
        if target != HOME_CONNECTION_KEY {
            return json!({ "ok": false, "reason": "not_managed" });
        }
        if action == "stop" {
            return json!({ "ok": false, "reason": "action_not_allowed" });
        }
        if self.in_flight.swap(true, Ordering::SeqCst) {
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
                    self.ctx.bridge.emit(
                        "connections.wake",
                        json!({ "reason": "online", "id": HOME_CONNECTION_KEY }),
                        To::Label("main"),
                    );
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
        self.in_flight.store(false, Ordering::SeqCst);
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

/// Registers all remaining `shell.managed*` and `shell.chooseStartupConsole` bridge actions.
pub fn register_managed_bridge_handlers(ctx: &Ctx, ops: Arc<ManagedOps>) {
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
                Ok(ops.run_home_action(&target, &action).await)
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
                if target != HOME_CONNECTION_KEY {
                    return Ok(json!({ "details": null }));
                }
                let details = ops.refresh_and_emit_home_details().await;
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

    // Windows / WSL actions keep exact macOS answers from Electron:
    ctx.bridge.on("shell.chooseStartupConsole", |args, _| async move {
        super::bridge::validate_empty_object(&args)?;
        Ok(json!({ "target": null }))
    });
    ctx.bridge.on("shell.managedWslList", |args, _| async move {
        super::bridge::validate_empty_object(&args)?;
        Ok(json!({ "ok": false, "error": "failed" }))
    });
    ctx.bridge.on("shell.managedWslInspect", |args, _| async move {
        validate_wsl_distro(&args)?;
        Ok(json!({ "ok": false, "error": "failed" }))
    });
    ctx.bridge.on("shell.managedWslAdd", |args, _| async move {
        validate_wsl_distro(&args)?;
        Ok(json!({ "ok": false, "error": "failed" }))
    });
    ctx.bridge.on("shell.managedCheckTools", |args, _| async move {
        let _ = validate_managed_target(&args)?;
        Ok(json!({ "ok": false }))
    });
    ctx.bridge.on("shell.managedTakeOver", |args, _| async move {
        let _ = validate_managed_target(&args)?;
        Ok(json!({ "ok": false, "reason": "not_managed" }))
    });
    ctx.bridge.on("shell.managedMaintenance", |args, _| async move {
        let obj = args.as_object().ok_or(BridgeError::InvalidArgs)?;
        if obj.len() != 2 {
            return Err(BridgeError::InvalidArgs);
        }
        let _ = validate_managed_target(&args)?;
        let kind = obj.get("kind").and_then(Value::as_str);
        if kind != Some("node-only") && kind != Some("migrate-legacy") {
            return Err(BridgeError::InvalidArgs);
        }
        Ok(json!({ "ok": false, "reason": "not_managed" }))
    });
    ctx.bridge.on("shell.managedRemove", |args, _| async move {
        let _ = validate_managed_target(&args)?;
        Ok(json!({ "ok": false, "reason": "not_managed" }))
    });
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

fn request_macos_accessibility_prompt() {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("/usr/bin/open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
            .spawn();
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
