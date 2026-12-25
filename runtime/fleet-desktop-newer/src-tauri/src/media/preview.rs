//! Managed live-preview capture controller backing `shell.managedPrepareCapture` and `shell.managedClearCapture`.
//!
//! Mirrors `runtime/fleet-desktop/src/computer-capture.ts` security & verification invariants using
//! native designated-window capture (`media::capture`: ScreenCaptureKit on macOS, Windows.Graphics.Capture
//! on Windows) + the `/__frame/<id>` scheme lane (`media::frames`).

use std::{
    collections::HashMap,
    sync::Arc,
    time::Duration,
};

use bytes::Bytes;
use http::{header, Method, Request};
use parking_lot::Mutex;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use crate::core::{
    bridge::{BridgeError, To},
    ctx::Ctx,
    ports,
};

use super::{
    capture::{self, CaptureError, CaptureOptions, WindowTarget},
    frames,
};

const DESKTOP_COMPUTER_CAPTURE_PATH: &str = "/api/v1/desktop/computer-capture";
const DESKTOP_SCREEN_PERMISSION_PATH: &str = "/api/v1/desktop/screen-permission";
const DESKTOP_SCREEN_PERMISSION_REPORT_AGENT: &str = "FleetShell-ScreenPermission";
const DEFAULT_CAPTURE_RESERVATION_TTL_MS: u64 = 5_000;
const CONSOLE_FETCH_TIMEOUT: Duration = Duration::from_secs(3);
const PREVIEW_MAX_WIDTH: u32 = 1920;
const PREVIEW_MAX_HEIGHT: u32 = 1080;
const PREVIEW_MAX_FPS: u32 = 30;
const MAX_ACTIVE_PREVIEWS_PER_LABEL: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq)]
struct CaptureTargetRecord {
    id: String,
    pid: i32,
    window_id: u32,
    process_started_at: u64,
}

struct ActivePreview {
    label: String,
    target: String,
    window_id: String,
    cancel: CancellationToken,
}

pub struct PreviewManager {
    ctx: Ctx,
    connections: Arc<dyn ports::Connections>,
    managed: Arc<dyn ports::ManagedConsoles>,
    sessions: Mutex<HashMap<String, ActivePreview>>,
}

impl PreviewManager {
    pub fn new(
        ctx: Ctx,
        connections: Arc<dyn ports::Connections>,
        managed: Arc<dyn ports::ManagedConsoles>,
    ) -> Arc<Self> {
        Arc::new(Self {
            ctx,
            connections,
            managed,
            sessions: Mutex::new(HashMap::new()),
        })
    }

    pub async fn prepare(
        self: &Arc<Self>,
        label: String,
        target: String,
        window_id: String,
    ) -> Value {
        let Some(origin) = self.resolve_managed_origin(&target).await else {
            self.ctx
                .log
                .info("computer capture prepare rejected: unmanaged or offline target");
            return json!({ "ok": false, "reason": "unavailable" });
        };

        #[cfg(target_os = "macos")]
        {
            let has_permission = capture::has_screen_recording_permission();
            let permission_reason = if has_permission {
                None
            } else {
                Some("screen_recording_permission_required")
            };
            let _ = self
                .publish_screen_permission(&target, permission_reason)
                .await;

            if !has_permission {
                self.ctx
                    .log
                    .info("computer capture prepare rejected: screen recording permission required");
                return json!({ "ok": false, "reason": "screen-recording-permission" });
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            // Non-macOS platforms (Windows WGC) do not gate capture on macOS Screen Recording
            // permission; publish `reason: null` to match Electron's `screenRecordingReason`.
            let _ = self.publish_screen_permission(&target, None).await;
        }

        let Some(initial) = self.read_capture_target(&target, &window_id).await else {
            self.ctx
                .log
                .info("computer capture prepare rejected: target unavailable or mismatch");
            return json!({ "ok": false, "reason": "unavailable" });
        };

        let win_target = WindowTarget {
            window_id: initial.window_id,
            pid: initial.pid,
            process_start: Some(initial.process_started_at),
        };
        let options = CaptureOptions {
            max_width: PREVIEW_MAX_WIDTH,
            max_height: PREVIEW_MAX_HEIGHT,
            fps: PREVIEW_MAX_FPS,
        };

        let opened = tokio::task::spawn_blocking(move || capture::open(win_target, options)).await;
        let session = match opened {
            Ok(Ok(session)) => session,
            Ok(Err(err)) => {
                let reason = err
                    .downcast_ref::<CaptureError>()
                    .map(|e| e.reason_code())
                    .unwrap_or("unavailable");
                self.ctx
                    .log
                    .info(format!("computer capture open rejected: {reason} ({err})"));
                return json!({ "ok": false, "reason": reason });
            }
            Err(err) => {
                self.ctx
                    .log
                    .error(format!("computer capture task join failed: {err}"));
                return json!({ "ok": false, "reason": "unavailable" });
            }
        };

        // Re-verify managed origin and console target selection after stream open.
        if self.resolve_managed_origin(&target).await.as_deref() != Some(origin.as_str()) {
            drop(session);
            return json!({ "ok": false, "reason": "unavailable" });
        }
        let Some(confirmed) = self.read_capture_target(&target, &window_id).await else {
            drop(session);
            self.ctx
                .log
                .info("computer capture rejected: selection changed");
            return json!({ "ok": false, "reason": "unavailable" });
        };
        if confirmed != initial {
            drop(session);
            self.ctx
                .log
                .info("computer capture rejected: target identity changed");
            return json!({ "ok": false, "reason": "unavailable" });
        }

        let capture_id = uuid::Uuid::new_v4().to_string();
        let cancel = CancellationToken::new();
        {
            let mut map = self.sessions.lock();
            // Replace any existing preview of the same (label, target, window_id).
            let duplicate_ids: Vec<String> = map
                .iter()
                .filter(|(_, entry)| {
                    entry.label == label
                        && entry.target == target
                        && entry.window_id == window_id
                })
                .map(|(id, _)| id.clone())
                .collect();
            for old_id in duplicate_ids {
                if let Some(old) = map.remove(&old_id) {
                    old.cancel.cancel();
                }
            }

            // Enforce per-label cap.
            let label_count = map.values().filter(|entry| entry.label == label).count();
            if label_count >= MAX_ACTIVE_PREVIEWS_PER_LABEL {
                drop(session);
                return json!({ "ok": false, "reason": "unavailable" });
            }

            map.insert(
                capture_id.clone(),
                ActivePreview {
                    label: label.clone(),
                    target,
                    window_id,
                    cancel: cancel.clone(),
                },
            );
        }

        let mgr = Arc::clone(self);
        let id_for_task = capture_id.clone();
        tauri::async_runtime::spawn(async move {
            let mut session = session;

            // Native capture backends (`SCStream` on macOS, WGC on Windows) already pace output
            // to `PREVIEW_MAX_FPS` and `watch::Receiver` coalesces bursts, so avoid a second
            // fixed-interval gate here that would alias 30 fps down to 15 fps on VSync jitter.
            let emit_latest = |frame: &Arc<capture::Frame>| {
                let Some(min_stride) = frame.width.checked_mul(4) else {
                    return;
                };
                let Some(min_bytes) = (min_stride as usize).checked_mul(frame.height as usize) else {
                    return;
                };
                let packed_bgra = if frame.stride == min_stride && frame.bgra.len() == min_bytes {
                    frame.bgra.clone()
                } else {
                    let row_bytes = min_stride as usize;
                    let stride_usize = frame.stride as usize;
                    if stride_usize < row_bytes
                        || frame.bgra.len() < stride_usize.saturating_mul(frame.height as usize)
                    {
                        return;
                    }
                    let mut packed = Vec::with_capacity(min_bytes);
                    for y in 0..(frame.height as usize) {
                        let start = y * stride_usize;
                        packed.extend_from_slice(&frame.bgra[start..start + row_bytes]);
                    }
                    Bytes::from(packed)
                };
                let frame_id = frames::put(&label, packed_bgra);
                mgr.ctx.bridge.emit(
                    "shell.capturePreviewFrame",
                    json!({
                        "captureId": id_for_task,
                        "frameId": frame_id,
                        "width": frame.width,
                        "height": frame.height,
                        "timestampUs": frame.timestamp_us,
                    }),
                    To::Label(&label),
                );
            };

            if let Some(first) = session.frames.borrow_and_update().clone() {
                emit_latest(&first);
            }

            loop {
                tokio::select! {
                    _ = cancel.cancelled() => {
                        break;
                    }
                    changed = session.frames.changed() => {
                        if changed.is_err() {
                            break;
                        }
                        if let Some(frame) = session.frames.borrow_and_update().clone() {
                            emit_latest(&frame);
                        }
                    }
                }
            }

            drop(session);
            let was_active = mgr.sessions.lock().remove(&id_for_task).is_some();
            if was_active && !cancel.is_cancelled() {
                mgr.ctx.bridge.emit(
                    "shell.capturePreviewEnded",
                    json!({ "captureId": id_for_task }),
                    To::Label(&label),
                );
            }
        });

        json!({
            "ok": true,
            "expiresInMs": DEFAULT_CAPTURE_RESERVATION_TTL_MS,
            "captureId": capture_id,
        })
    }

    pub fn clear(&self, label: &str, capture_id: Option<&str>) {
        let mut map = self.sessions.lock();
        if let Some(id) = capture_id {
            if map.get(id).is_some_and(|entry| entry.label == label) {
                if let Some(entry) = map.remove(id) {
                    entry.cancel.cancel();
                }
            }
            return;
        }
        let ids: Vec<String> = map
            .iter()
            .filter(|(_, entry)| entry.label == label)
            .map(|(id, _)| id.clone())
            .collect();
        for id in ids {
            if let Some(entry) = map.remove(&id) {
                entry.cancel.cancel();
            }
        }
    }

    pub fn clear_all(&self) {
        let mut map = self.sessions.lock();
        for (_, entry) in map.drain() {
            entry.cancel.cancel();
        }
    }

    async fn resolve_managed_origin(&self, target: &str) -> Option<String> {
        let conn = self
            .connections
            .list()
            .into_iter()
            .find(|c| c.id == target && c.approved && !c.closed && !c.requires_join)?;
        let origin = conn.origin?;
        let proven = self.managed.prove(origin.clone()).await?;
        if proven.origin == origin {
            Some(origin)
        } else {
            None
        }
    }

    async fn publish_screen_permission(&self, target: &str, reason: Option<&str>) -> bool {
        let body = Bytes::from(json!({ "reason": reason }).to_string());
        let Ok(req) = Request::builder()
            .method(Method::PUT)
            .uri(DESKTOP_SCREEN_PERMISSION_PATH)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::USER_AGENT, DESKTOP_SCREEN_PERMISSION_REPORT_AGENT)
            .body(body)
        else {
            return false;
        };
        match tokio::time::timeout(
            CONSOLE_FETCH_TIMEOUT,
            self.connections.fetch(target.to_owned(), req),
        )
        .await
        {
            Ok(Ok(resp)) => resp.status().is_success(),
            _ => false,
        }
    }

    async fn read_capture_target(
        &self,
        target: &str,
        requested_window_id: &str,
    ) -> Option<CaptureTargetRecord> {
        let req = Request::builder()
            .method(Method::GET)
            .uri(DESKTOP_COMPUTER_CAPTURE_PATH)
            .body(Bytes::new())
            .ok()?;
        let resp = tokio::time::timeout(
            CONSOLE_FETCH_TIMEOUT,
            self.connections.fetch(target.to_owned(), req),
        )
        .await
        .ok()?
        .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let body: Value = serde_json::from_slice(resp.body()).ok()?;
        parse_capture_target(&body, requested_window_id)
    }
}

fn parse_target_entry(value: &Value) -> Option<CaptureTargetRecord> {
    let obj = value.as_object()?;
    let id = obj.get("id")?.as_str()?.trim();
    if id.is_empty() {
        return None;
    }
    let pid = obj.get("pid")?.as_i64()?;
    let window_id = obj.get("windowId")?.as_u64()?;
    let started_f = obj.get("processStartedAt")?.as_f64()?;
    if pid <= 0 || window_id == 0 || !started_f.is_finite() || started_f <= 0.0 {
        return None;
    }
    let pid_i32 = i32::try_from(pid).ok()?;
    let window_id_u32 = u32::try_from(window_id).ok()?;
    let process_started_at = started_f.round() as u64;
    if process_started_at == 0 {
        return None;
    }
    Some(CaptureTargetRecord {
        id: id.to_owned(),
        pid: pid_i32,
        window_id: window_id_u32,
        process_started_at,
    })
}

fn parse_capture_target(body: &Value, requested_window_id: &str) -> Option<CaptureTargetRecord> {
    if let Some(targets) = body.get("targets").and_then(Value::as_array) {
        for entry in targets {
            let Some(parsed) = parse_target_entry(entry) else {
                continue;
            };
            if parsed.id == requested_window_id {
                return Some(parsed);
            }
        }
        return None;
    }
    let single = parse_target_entry(body.get("target")?)?;
    if single.id == requested_window_id {
        Some(single)
    } else {
        None
    }
}

pub fn validate_prepare_args(args: &Value) -> std::result::Result<(String, String), BridgeError> {
    let map = args.as_object().ok_or(BridgeError::InvalidArgs)?;
    let target = map
        .get("target")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 64)
        .ok_or(BridgeError::InvalidArgs)?;
    let window_id = map
        .get("windowId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .ok_or(BridgeError::InvalidArgs)?;
    Ok((target.to_owned(), window_id.to_owned()))
}

pub fn validate_clear_args(args: &Value) -> std::result::Result<Option<String>, BridgeError> {
    match args {
        Value::Null => Ok(None),
        Value::Object(map) if map.is_empty() => Ok(None),
        Value::Object(map) if map.len() == 1 => {
            let Some(val) = map.get("captureId") else {
                return Err(BridgeError::InvalidArgs);
            };
            if val.is_null() {
                return Ok(None);
            }
            let id = val
                .as_str()
                .filter(|s| !s.is_empty() && s.len() <= 128)
                .ok_or(BridgeError::InvalidArgs)?;
            Ok(Some(id.to_owned()))
        }
        _ => Err(BridgeError::InvalidArgs),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_targets_array_and_legacy_single_target() {
        let multi = json!({
            "targets": [
                { "id": "win-a", "pid": 42, "windowId": 1001, "processStartedAt": 1766620123.6 },
                { "id": "win-b", "pid": 99, "windowId": 2002, "processStartedAt": 1766620200.2 }
            ]
        });
        assert_eq!(
            parse_capture_target(&multi, "win-b"),
            Some(CaptureTargetRecord {
                id: "win-b".into(),
                pid: 99,
                window_id: 2002,
                process_started_at: 1766620200,
            })
        );
        assert_eq!(parse_capture_target(&multi, "win-c"), None);

        let single = json!({
            "target": { "id": "win-1", "pid": 10, "windowId": 55, "processStartedAt": 1700000000.0 }
        });
        assert_eq!(
            parse_capture_target(&single, "win-1"),
            Some(CaptureTargetRecord {
                id: "win-1".into(),
                pid: 10,
                window_id: 55,
                process_started_at: 1700000000,
            })
        );
    }
}
