//! Managed Desktop remote stream publisher (`streamSender.*`).
//!
//! Ports `runtime/fleet-desktop/src/remote-stream-publisher.ts` for Computer Use targets
//! (browser tab streaming is excluded):
//! - One uplink WebSocket per proven loopback managed Console (`Fact::ManagedSynced`),
//!   with `[1s, 2s, 5s]` reconnect backoff and 2 s capability probe grace.
//! - Target demand & quality profile negotiation via deterministic FSM (`fsm.rs`).
//! - Native window capture via `media::capture::open`, handing raw BGRA frames to the
//!   main document through `media::frames::put` + `streamSender.frame` (`/__frame/<id>`)
//!   with 1 in-flight frame credit, `ackFrame`, 1 s stall timeout, and FPS pacing.
//! - JPEG fallback via renderer (`start-jpeg`), direct native BGRA->JPEG encoding when
//!   no renderer encoder is attached, and offscreen still polling
//!   (`POST /api/v1/desktop/computer-preview/still?target=<id>`).
//! - All 5 `streamSender.*` bridge handlers (`reportCapabilities`, `syncComputerTargets`,
//!   `sendPacket`, `reportTargetEvent`, `ackFrame`) with strict validation.

pub mod fsm;
pub mod jpeg;
pub mod wire;

use std::{
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use http::header::{HeaderName, HeaderValue};
use parking_lot::Mutex;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde_json::{json, Value};
use tokio::{
    net::TcpStream,
    sync::{mpsc, Notify},
};
use tokio_tungstenite::{
    client_async_with_config,
    tungstenite::{client::IntoClientRequest, protocol::WebSocketConfig, Message},
};
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::core::{
    bridge::{as_binary, Bridge, BridgeError, To},
    ctx::Ctx,
    hub::Fact,
    log::Logger,
    ports,
    types::ManagedConnection,
    Result,
};
use crate::media::{
    capture::{self, CaptureOptions, CaptureSession, Frame, WindowTarget},
    frames,
};

use self::{
    fsm::{create_publisher_state, transition_publisher, PublisherAction, PublisherEvent, PublisherStatus, PublisherTargetState},
    wire::{
        decode_packet, encode_hello_packet, encode_jpeg_packet, encode_stream_state_packet,
        is_valid_connection_id, is_valid_jpeg_prefix, is_valid_stream_key, is_valid_target_id,
        parse_hub_to_publisher_message, parse_jpeg_dimensions, Capabilities, Channel, DecodedPacket,
        FallbackReason, HubToPublisherMessage, JpegFrameHeader, MediaMode, Quality,
        RequestKeyframeMessage, StreamStateNotice, TargetDemandMessage, TargetStatus, VideoCodec,
        COMPUTER_CAPTURE_PATH, COMPUTER_PREVIEW_STILL_PATH, ENVELOPE_HEADER_BYTES,
        MAX_PACKET_BYTES, MAX_SYNCED_COMPUTER_TARGETS, PUBLISHER_WS_PATH,
    },
};

const RECONNECT_DELAYS_MS: [u64; 3] = [1_000, 2_000, 5_000];
const CAPABILITY_WAIT_MS: u64 = 2_000;
const WS_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const CAPTURE_LOOKUP_TIMEOUT: Duration = Duration::from_secs(3);
const OFFSCREEN_STILL_TIMEOUT: Duration = Duration::from_secs(5);
const OFFSCREEN_STILL_MIN_INTERVAL_MS: u64 = 250;
const OFFSCREEN_STILL_IDLE_RETRY_MS: u64 = 1_000;
const RAW_FRAME_ACK_TIMEOUT: Duration = Duration::from_millis(1_000);
const MEDIA_OUTBOUND_QUEUE_CAPACITY: usize = 64;

const OWNER_HEADER: &str = "x-fleet-browser-owner";
const MAIN_LABEL: &str = "main";

pub struct CaptureStream {
    pub frames: tokio::sync::watch::Receiver<Option<Arc<Frame>>>,
    _backing: CaptureBacking,
}

enum CaptureBacking {
    Real(#[allow(dead_code)] CaptureSession),
    #[cfg(test)]
    Stub(Option<Box<dyn FnOnce() + Send>>),
}

impl CaptureStream {
    fn from_session(session: CaptureSession) -> Self {
        let frames = session.frames.clone();
        Self {
            frames,
            _backing: CaptureBacking::Real(session),
        }
    }

    #[cfg(test)]
    fn from_test(
        frames: tokio::sync::watch::Receiver<Option<Arc<Frame>>>,
        on_drop: impl FnOnce() + Send + 'static,
    ) -> Self {
        Self {
            frames,
            _backing: CaptureBacking::Stub(Some(Box::new(on_drop))),
        }
    }
}

impl Drop for CaptureBacking {
    fn drop(&mut self) {
        #[cfg(test)]
        if let Self::Stub(ref mut stop) = self {
            if let Some(f) = stop.take() {
                f();
            }
        }
    }
}

pub type CaptureOpener =
    Arc<dyn Fn(WindowTarget, CaptureOptions) -> Result<CaptureStream> + Send + Sync>;

type EmitFn = Arc<dyn Fn(&str, Value) + Send + Sync>;

#[derive(Debug, Clone)]
struct SyncedComputerTargetMeta {
    has_track: bool,
    offscreen: bool,
    #[allow(dead_code)]
    minimized: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CapturePumpMode {
    RendererRawFrames,
    DirectJpeg,
}

struct RawFrameCredit {
    state: Mutex<RawFrameCreditState>,
    notify: Notify,
}

struct RawFrameCreditState {
    stream_epoch: u64,
    in_flight_seq: Option<u64>,
    in_flight_since: Option<Instant>,
    pending: Option<Arc<Frame>>,
    next_seq: u64,
}

impl RawFrameCredit {
    fn new(stream_epoch: u64) -> Self {
        Self {
            state: Mutex::new(RawFrameCreditState {
                stream_epoch,
                in_flight_seq: None,
                in_flight_since: None,
                pending: None,
                next_seq: 1,
            }),
            notify: Notify::new(),
        }
    }

    fn reset(&self, stream_epoch: u64) {
        let mut s = self.state.lock();
        s.stream_epoch = stream_epoch;
        s.in_flight_seq = None;
        s.in_flight_since = None;
        s.pending = None;
        s.next_seq = 1;
        drop(s);
        self.notify.notify_waiters();
    }

    fn ack(&self, stream_epoch: u64, frame_seq: u64) {
        let mut s = self.state.lock();
        if s.stream_epoch == stream_epoch && s.in_flight_seq == Some(frame_seq) {
            s.in_flight_seq = None;
            s.in_flight_since = None;
            drop(s);
            self.notify.notify_one();
        }
    }
}

struct UplinkSender {
    control_tx: mpsc::UnboundedSender<Vec<u8>>,
    media_tx: mpsc::Sender<Vec<u8>>,
}

impl UplinkSender {
    fn send_control(&self, bytes: Vec<u8>) -> bool {
        self.control_tx.send(bytes).is_ok()
    }

    fn try_send_media(&self, bytes: Vec<u8>) -> bool {
        self.media_tx.try_send(bytes).is_ok()
    }
}

struct TargetRuntime {
    stream_key: String,
    connection_id: String,
    state: PublisherTargetState,
    capture_cancel: Option<CancellationToken>,
    capture_quality: Option<Quality>,
    capture_mode: Option<CapturePumpMode>,
    still_cancel: Option<CancellationToken>,
    still_quality: Arc<Mutex<Quality>>,
    frame_credit: Arc<RawFrameCredit>,
    jpeg_seq: Arc<AtomicU64>,
    renderer_active: bool,
    /// True when the target fell back to DirectJpeg solely because the main renderer was absent/reloading.
    renderer_fallback_only: bool,
}

impl TargetRuntime {
    fn stop_capture_tasks(&mut self) {
        if let Some(cancel) = self.capture_cancel.take() {
            cancel.cancel();
        }
        self.capture_quality = None;
        self.capture_mode = None;
        if let Some(cancel) = self.still_cancel.take() {
            cancel.cancel();
        }
        self.frame_credit.reset(self.state.stream_epoch);
    }
}

struct ConsoleRuntime {
    instance_id: u64,
    connection: ManagedConnection,
    cancel: CancellationToken,
    sender: Option<Arc<UplinkSender>>,
    targets: HashMap<String, TargetRuntime>,
}

struct PublisherInner {
    disposed: bool,
    capabilities: Capabilities,
    capabilities_reported: bool,
    renderer_recovery_cancel: Option<CancellationToken>,
    consoles: HashMap<String, ConsoleRuntime>,
    /// `stream_key -> (console_key, target_id)`
    stream_index: HashMap<String, (String, String)>,
    /// `connection_id -> (target_id -> meta)` reported via `streamSender.syncComputerTargets`.
    synced_targets: HashMap<String, HashMap<String, SyncedComputerTargetMeta>>,
    next_stream_seq: u64,
    next_console_id: u64,
}

pub struct RemoteStreamPublisher {
    bridge: Arc<Bridge>,
    emit_main: EmitFn,
    connections: Arc<dyn ports::Connections>,
    log: Logger,
    http: reqwest::Client,
    user_agent: String,
    capture_opener: CaptureOpener,
    capability_wait: Duration,
    capabilities_notify: Notify,
    inner: Mutex<PublisherInner>,
}

pub fn build(ctx: &Ctx, deps: super::Deps) -> Result<()> {
    let opener: CaptureOpener = Arc::new(|target, options| {
        capture::open(target, options).map(CaptureStream::from_session)
    });
    let publisher = RemoteStreamPublisher::new(
        ctx.bridge.clone(),
        deps.connections.clone(),
        ctx.log.clone(),
        opener,
        Duration::from_millis(CAPABILITY_WAIT_MS),
    )?;
    publisher.register_bridge_handlers();
    publisher.sync_managed_connections(deps.managed.current());

    let mut facts = ctx.hub.follow();
    let pub_for_facts = Arc::clone(&publisher);
    tauri::async_runtime::spawn(async move {
        loop {
            match facts.recv().await {
                Ok(Fact::ManagedSynced(connections)) => {
                    pub_for_facts.sync_managed_connections(connections);
                }
                Ok(Fact::DocumentGone(label)) => {
                    if label == MAIN_LABEL {
                        pub_for_facts.handle_main_document_gone();
                    }
                }
                Ok(Fact::Quitting) | Err(tokio::sync::broadcast::error::RecvError::Closed) => {
                    pub_for_facts.dispose();
                    break;
                }
                _ => {}
            }
        }
    });

    Ok(())
}

impl RemoteStreamPublisher {
    pub fn new(
        bridge: Arc<Bridge>,
        connections: Arc<dyn ports::Connections>,
        log: Logger,
        capture_opener: CaptureOpener,
        capability_wait: Duration,
    ) -> Result<Arc<Self>> {
        let bridge_for_emit = Arc::clone(&bridge);
        let emit_main: EmitFn = Arc::new(move |topic, payload| {
            bridge_for_emit.emit(topic, payload, To::Label(MAIN_LABEL));
        });
        Self::with_emit(
            bridge,
            emit_main,
            connections,
            log,
            capture_opener,
            capability_wait,
        )
    }

    fn with_emit(
        bridge: Arc<Bridge>,
        emit_main: EmitFn,
        connections: Arc<dyn ports::Connections>,
        log: Logger,
        capture_opener: CaptureOpener,
        capability_wait: Duration,
    ) -> Result<Arc<Self>> {
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()?;
        // Stock `fleet-core` identifies Desktop clients via `/\bElectron\//u` in User-Agent
        // (`runtime/fleet-core/core/host/bootstrap/server.ts`), required by `/api/v1/desktop/computer-preview/still`.
        let user_agent = format!("FleetDesktop Electron/{}", env!("FLEET_DESKTOP_VERSION"));
        Ok(Arc::new(Self {
            bridge,
            emit_main,
            connections,
            log,
            http,
            user_agent,
            capture_opener,
            capability_wait,
            capabilities_notify: Notify::new(),
            inner: Mutex::new(PublisherInner {
                disposed: false,
                capabilities: Capabilities::jpeg_only(),
                capabilities_reported: false,
                renderer_recovery_cancel: None,
                consoles: HashMap::new(),
                stream_index: HashMap::new(),
                synced_targets: HashMap::new(),
                next_stream_seq: 0,
                next_console_id: 0,
            }),
        }))
    }

    pub fn register_bridge_handlers(self: &Arc<Self>) {
        // 1. streamSender.reportCapabilities
        let this = Arc::clone(self);
        self.bridge.on("streamSender.reportCapabilities", move |args, _caller| {
            let this = Arc::clone(&this);
            async move {
                let obj = args.as_object().ok_or(BridgeError::InvalidArgs)?;
                let caps_val = obj.get("capabilities").ok_or(BridgeError::InvalidArgs)?;
                let caps = Capabilities::parse_strict(caps_val).ok_or(BridgeError::InvalidArgs)?;
                this.report_capabilities(caps);
                Ok(json!({ "ok": true }))
            }
        });

        // 2. streamSender.syncComputerTargets
        let this = Arc::clone(self);
        self.bridge.on("streamSender.syncComputerTargets", move |args, _caller| {
            let this = Arc::clone(&this);
            async move {
                let (connection_id, targets) = parse_sync_computer_targets_args(&args)?;
                this.sync_computer_targets(connection_id, targets);
                Ok(json!({ "ok": true }))
            }
        });

        // 3. streamSender.sendPacket
        let this = Arc::clone(self);
        self.bridge.on("streamSender.sendPacket", move |args, _caller| {
            let this = Arc::clone(&this);
            async move {
                let obj = args.as_object().ok_or(BridgeError::InvalidArgs)?;
                let stream_key = obj
                    .get("streamKey")
                    .and_then(Value::as_str)
                    .filter(|s| is_valid_stream_key(s))
                    .ok_or(BridgeError::InvalidArgs)?;
                let packet_val = obj.get("packet").ok_or(BridgeError::InvalidArgs)?;
                let packet = as_binary(packet_val).ok_or(BridgeError::InvalidArgs)?;
                if packet.len() < ENVELOPE_HEADER_BYTES || packet.len() > MAX_PACKET_BYTES {
                    return Err(BridgeError::InvalidArgs);
                }
                let ok = this.send_renderer_packet(stream_key, packet);
                Ok(json!({ "ok": ok }))
            }
        });

        // 4. streamSender.reportTargetEvent
        let this = Arc::clone(self);
        self.bridge.on("streamSender.reportTargetEvent", move |args, _caller| {
            let this = Arc::clone(&this);
            async move {
                let parsed = parse_report_target_event_args(&args)?;
                this.report_target_event(parsed);
                Ok(json!({ "ok": true }))
            }
        });

        // 5. streamSender.ackFrame
        let this = Arc::clone(self);
        self.bridge.on("streamSender.ackFrame", move |args, _caller| {
            let this = Arc::clone(&this);
            async move {
                let obj = args.as_object().ok_or(BridgeError::InvalidArgs)?;
                let stream_key = obj
                    .get("streamKey")
                    .and_then(Value::as_str)
                    .filter(|s| is_valid_stream_key(s))
                    .ok_or(BridgeError::InvalidArgs)?;
                let stream_epoch = obj
                    .get("streamEpoch")
                    .and_then(Value::as_u64)
                    .filter(|&n| n <= 9_007_199_254_740_991)
                    .ok_or(BridgeError::InvalidArgs)?;
                let frame_seq = obj
                    .get("frameSeq")
                    .and_then(Value::as_u64)
                    .filter(|&n| (1..=9_007_199_254_740_991).contains(&n))
                    .ok_or(BridgeError::InvalidArgs)?;
                this.ack_frame(stream_key, stream_epoch, frame_seq);
                Ok(json!({ "ok": true }))
            }
        });
    }

    pub fn sync_managed_connections(self: &Arc<Self>, connections: Vec<ManagedConnection>) {
        let mut valid: HashMap<String, ManagedConnection> = HashMap::new();
        for conn in connections {
            if !is_loopback_console_origin(&conn.origin)
                || conn.token.is_empty()
                || conn.owner_id.is_empty()
            {
                continue;
            }
            valid.insert(conn.key.clone(), conn);
        }

        let mut to_stop_renderer: Vec<String> = Vec::new();
        let mut to_spawn: Vec<(String, u64, ManagedConnection, CancellationToken)> = Vec::new();

        {
            let mut inner = self.inner.lock();
            if inner.disposed {
                return;
            }

            let existing_keys: Vec<String> = inner.consoles.keys().cloned().collect();
            for key in existing_keys {
                let replace = match valid.get(&key) {
                    None => true,
                    Some(next) => {
                        let cur = &inner.consoles[&key].connection;
                        cur.origin != next.origin
                            || cur.token != next.token
                            || cur.owner_id != next.owner_id
                    }
                };
                if replace {
                    if let Some(mut removed) = inner.consoles.remove(&key) {
                        removed.cancel.cancel();
                        for (_, mut t) in removed.targets.drain() {
                            t.stop_capture_tasks();
                            inner.stream_index.remove(&t.stream_key);
                            if t.renderer_active {
                                to_stop_renderer.push(t.stream_key);
                            }
                        }
                    }
                }
            }

            for (key, conn) in valid {
                if !inner.consoles.contains_key(&key) {
                    inner.next_console_id += 1;
                    let instance_id = inner.next_console_id;
                    let cancel = CancellationToken::new();
                    inner.consoles.insert(
                        key.clone(),
                        ConsoleRuntime {
                            instance_id,
                            connection: conn.clone(),
                            cancel: cancel.clone(),
                            sender: None,
                            targets: HashMap::new(),
                        },
                    );
                    to_spawn.push((key, instance_id, conn, cancel));
                }
            }
        }

        for stream_key in to_stop_renderer {
            self.emit_renderer_stop(&stream_key);
        }

        for (key, instance_id, conn, cancel) in to_spawn {
            let this = Arc::clone(self);
            tokio::spawn(async move {
                this.run_console_uplink(key, instance_id, conn, cancel).await;
            });
        }
    }

    pub fn handle_main_document_gone(self: &Arc<Self>) {
        let arm_recovery: Option<CancellationToken> = {
            let mut inner = self.inner.lock();
            if inner.disposed {
                return;
            }
            if let Some(prev) = inner.renderer_recovery_cancel.take() {
                prev.cancel();
            }
            inner.capabilities = Capabilities::jpeg_only();
            inner.capabilities_reported = false;
            inner.synced_targets.clear();

            let mut has_paused_active_target = false;
            for console in inner.consoles.values_mut() {
                for target in console.targets.values_mut() {
                    target.renderer_active = false;
                    target.frame_credit.reset(target.state.stream_epoch);
                    if target.capture_mode == Some(CapturePumpMode::RendererRawFrames) {
                        target.stop_capture_tasks();
                    }
                    if target.state.viewer_count > 0
                        && matches!(
                            target.state.status,
                            PublisherStatus::Live | PublisherStatus::Fallback
                        )
                        && target.capture_cancel.is_none()
                        && target.still_cancel.is_none()
                    {
                        has_paused_active_target = true;
                    }
                }
            }
            frames::clear_label(MAIN_LABEL);

            if has_paused_active_target {
                let token = CancellationToken::new();
                inner.renderer_recovery_cancel = Some(token.clone());
                Some(token)
            } else {
                None
            }
        };

        // If the reloaded/crashed renderer does not report capabilities within `capability_wait` (2 s),
        // fall back active targets to direct native JPEG so attached viewers keep receiving frames.
        if let Some(cancel) = arm_recovery {
            let this = Arc::clone(self);
            let wait = self.capability_wait;
            tokio::spawn(async move {
                tokio::select! {
                    biased;
                    _ = cancel.cancelled() => return,
                    _ = tokio::time::sleep(wait) => {}
                }
                if cancel.is_cancelled() {
                    return;
                }
                this.activate_direct_jpeg_for_absent_renderer();
            });
        }
    }

    fn activate_direct_jpeg_for_absent_renderer(self: &Arc<Self>) {
        let mut control_sends: Vec<(Arc<UplinkSender>, Vec<u8>)> = Vec::new();
        let mut spawns: Vec<SpawnCaptureSpec> = Vec::new();
        let jpeg_hello = encode_hello_packet(&Capabilities::jpeg_only()).ok();

        {
            let mut inner = self.inner.lock();
            if inner.disposed || inner.capabilities_reported {
                return;
            }
            inner.renderer_recovery_cancel = None;

            for (console_key, console) in inner.consoles.iter_mut() {
                let mut console_fell_back = false;
                let origin = console.connection.origin.clone();
                let sender = console.sender.clone();
                for (target_id, target) in console.targets.iter_mut() {
                    if target.state.viewer_count == 0
                        || !matches!(
                            target.state.status,
                            PublisherStatus::Live | PublisherStatus::Fallback
                        )
                        || target.capture_cancel.is_some()
                        || target.still_cancel.is_some()
                    {
                        continue;
                    }
                    let next_epoch = target.state.stream_epoch + 1;
                    target.state.stream_epoch = next_epoch;
                    target.state.status = PublisherStatus::Fallback;
                    target.state.mode = MediaMode::Jpeg;
                    target.state.fallback_reason = Some(FallbackReason::WebcodecsUnsupported);
                    target.state.pending_keyframe = false;
                    target.renderer_active = false;
                    target.renderer_fallback_only = true;
                    target.jpeg_seq.store(0, Ordering::Relaxed);
                    target.frame_credit.reset(next_epoch);

                    let notice = StreamStateNotice {
                        channel: Channel::ComputerUse,
                        target_id: target_id.clone(),
                        stream_epoch: next_epoch,
                        mode: MediaMode::Jpeg,
                        status: TargetStatus::Fallback,
                        reason: Some(FallbackReason::WebcodecsUnsupported.as_str().into()),
                    };
                    if let (Some(ref s), Ok(bytes)) = (&sender, encode_stream_state_packet(&notice)) {
                        control_sends.push((Arc::clone(s), bytes));
                    }

                    let cancel = CancellationToken::new();
                    let quality = target.state.quality;
                    target.capture_cancel = Some(cancel.clone());
                    target.capture_quality = Some(quality);
                    target.capture_mode = Some(CapturePumpMode::DirectJpeg);
                    spawns.push(SpawnCaptureSpec {
                        console_key: console_key.clone(),
                        origin: origin.clone(),
                        target_id: target_id.clone(),
                        stream_key: target.stream_key.clone(),
                        stream_epoch: next_epoch,
                        quality,
                        mode: CapturePumpMode::DirectJpeg,
                        has_renderer_track: false,
                        credit: Arc::clone(&target.frame_credit),
                        jpeg_seq: Arc::clone(&target.jpeg_seq),
                        cancel,
                    });
                    console_fell_back = true;
                }
                if console_fell_back {
                    if let (Some(ref s), Some(ref hb)) = (&sender, &jpeg_hello) {
                        control_sends.push((Arc::clone(s), hb.clone()));
                    }
                }
            }
        }

        for (sender, pkt) in control_sends {
            sender.send_control(pkt);
        }
        for spec in spawns {
            let this = Arc::clone(self);
            tokio::spawn(async move {
                this.run_native_capture_pump(spec).await;
            });
        }
    }

    pub fn dispose(&self) {
        let mut stop_keys = Vec::new();
        {
            let mut inner = self.inner.lock();
            if inner.disposed {
                return;
            }
            inner.disposed = true;
            if let Some(cancel) = inner.renderer_recovery_cancel.take() {
                cancel.cancel();
            }
            for (_, mut console) in inner.consoles.drain() {
                console.cancel.cancel();
                for (_, mut target) in console.targets.drain() {
                    target.stop_capture_tasks();
                    if target.renderer_active {
                        stop_keys.push(target.stream_key);
                    }
                }
            }
            inner.stream_index.clear();
            inner.synced_targets.clear();
        }
        self.capabilities_notify.notify_waiters();
        for key in stop_keys {
            self.emit_renderer_stop(&key);
        }
    }

    fn report_capabilities(self: &Arc<Self>, caps: Capabilities) {
        let hello_bytes = match encode_hello_packet(&caps) {
            Ok(b) => b,
            Err(_) => return,
        };

        let mut control_sends: Vec<(Arc<UplinkSender>, Vec<u8>)> = Vec::new();
        let mut bridge_commands: Vec<Value> = Vec::new();
        let mut spawns: Vec<SpawnCaptureSpec> = Vec::new();

        {
            let mut inner = self.inner.lock();
            if inner.disposed {
                return;
            }
            if let Some(cancel) = inner.renderer_recovery_cancel.take() {
                cancel.cancel();
            }
            inner.capabilities = caps.clone();
            inner.capabilities_reported = true;

            for (console_key, console) in inner.consoles.iter_mut() {
                let origin = console.connection.origin.clone();
                let sender = console.sender.clone();
                if let Some(ref s) = sender {
                    control_sends.push((Arc::clone(s), hello_bytes.clone()));
                }

                for (target_id, target) in console.targets.iter_mut() {
                    target.state.capabilities = caps.clone();

                    // Only rebind active targets with viewers. Keep offscreen still pollers untouched.
                    if target.state.viewer_count == 0
                        || !matches!(
                            target.state.status,
                            PublisherStatus::Live | PublisherStatus::Fallback
                        )
                        || target.still_cancel.is_some()
                        || !target.state.capture_available
                    {
                        continue;
                    }

                    // Fresh renderer instance mounted (boot, Cmd+R reload, or web process crash recovery):
                    // bump streamEpoch so the hub clears stale cache and viewers reset seq to 0, then
                    // re-emit start-video/start-jpeg and restart native capture to feed /__frame/<id>.
                    target.stop_capture_tasks();

                    let desired_video = target
                        .state
                        .demand_mode
                        .as_video_codec()
                        .filter(|c| caps.codecs.contains(c) && !target.state.encoder_failed_codecs.contains(c));
                    let can_use_video = desired_video.is_some()
                        && (!target.state.fallback_locked_for_demand || target.renderer_fallback_only);

                    let next_epoch = target.state.stream_epoch + 1;
                    target.state.stream_epoch = next_epoch;
                    target.frame_credit.reset(next_epoch);
                    target.jpeg_seq.store(0, Ordering::Relaxed);
                    target.renderer_active = true;
                    target.renderer_fallback_only = false;

                    let quality = target.state.quality;
                    if let (true, Some(codec)) = (can_use_video, desired_video) {
                        target.state.status = PublisherStatus::Live;
                        target.state.mode = MediaMode::from_codec(codec);
                        target.state.fallback_locked_for_demand = false;
                        target.state.fallback_reason = None;
                        target.state.pending_keyframe = true;

                        let notice = StreamStateNotice {
                            channel: Channel::ComputerUse,
                            target_id: target_id.clone(),
                            stream_epoch: next_epoch,
                            mode: MediaMode::from_codec(codec),
                            status: TargetStatus::Live,
                            reason: None,
                        };
                        if let (Some(ref s), Ok(bytes)) = (&sender, encode_stream_state_packet(&notice)) {
                            control_sends.push((Arc::clone(s), bytes));
                        }
                        bridge_commands.push(json!({
                            "op": "start-video",
                            "streamKey": target.stream_key,
                            "connectionId": target.connection_id,
                            "channel": "computer-use",
                            "targetId": target_id,
                            "streamEpoch": next_epoch,
                            "codec": codec.as_str(),
                            "quality": quality.as_str(),
                        }));
                    } else {
                        let reason = if caps.codecs.is_empty() {
                            FallbackReason::WebcodecsUnsupported
                        } else if target.state.demand_mode == MediaMode::Jpeg {
                            target
                                .state
                                .demand_fallback_reason
                                .unwrap_or(FallbackReason::ViewerFallback)
                        } else {
                            target
                                .state
                                .fallback_reason
                                .unwrap_or(FallbackReason::CodecUnsupported)
                        };
                        target.state.status = PublisherStatus::Fallback;
                        target.state.mode = MediaMode::Jpeg;
                        target.state.fallback_locked_for_demand = true;
                        target.state.fallback_reason = Some(reason);
                        target.state.pending_keyframe = false;

                        let notice = StreamStateNotice {
                            channel: Channel::ComputerUse,
                            target_id: target_id.clone(),
                            stream_epoch: next_epoch,
                            mode: MediaMode::Jpeg,
                            status: TargetStatus::Fallback,
                            reason: Some(reason.as_str().into()),
                        };
                        if let (Some(ref s), Ok(bytes)) = (&sender, encode_stream_state_packet(&notice)) {
                            control_sends.push((Arc::clone(s), bytes));
                        }
                        bridge_commands.push(json!({
                            "op": "start-jpeg",
                            "streamKey": target.stream_key,
                            "connectionId": target.connection_id,
                            "channel": "computer-use",
                            "targetId": target_id,
                            "streamEpoch": next_epoch,
                            "quality": quality.as_str(),
                            "reason": reason.as_str(),
                        }));
                    }

                    let cancel = CancellationToken::new();
                    target.capture_cancel = Some(cancel.clone());
                    target.capture_quality = Some(quality);
                    target.capture_mode = Some(CapturePumpMode::RendererRawFrames);
                    spawns.push(SpawnCaptureSpec {
                        console_key: console_key.clone(),
                        origin: origin.clone(),
                        target_id: target_id.clone(),
                        stream_key: target.stream_key.clone(),
                        stream_epoch: next_epoch,
                        quality,
                        mode: CapturePumpMode::RendererRawFrames,
                        has_renderer_track: false,
                        credit: Arc::clone(&target.frame_credit),
                        jpeg_seq: Arc::clone(&target.jpeg_seq),
                        cancel,
                    });
                }
            }
        }

        self.capabilities_notify.notify_waiters();
        for (sender, pkt) in control_sends {
            sender.send_control(pkt);
        }
        for cmd in bridge_commands {
            (self.emit_main)("streamSender.command", cmd);
        }
        for spec in spawns {
            let this = Arc::clone(self);
            tokio::spawn(async move {
                this.run_native_capture_pump(spec).await;
            });
        }
    }

    fn sync_computer_targets(
        self: &Arc<Self>,
        connection_id: String,
        targets: HashMap<String, SyncedComputerTargetMeta>,
    ) {
        let affected_console_keys: Vec<String> = {
            let mut inner = self.inner.lock();
            if inner.disposed {
                return;
            }
            if targets.is_empty() {
                inner.synced_targets.remove(&connection_id);
            } else {
                inner.synced_targets.insert(connection_id.clone(), targets);
            }
            let conn_list = self.connections.list();
            inner
                .consoles
                .iter()
                .filter(|(console_key, c)| {
                    resolve_connection_id_for_console(&conn_list, console_key, &c.connection.origin)
                        == connection_id
                })
                .map(|(k, _)| k.clone())
                .collect()
        };

        for console_key in affected_console_keys {
            self.reconcile_console_computer_targets(&console_key, &connection_id);
        }
    }

    fn reconcile_console_computer_targets(self: &Arc<Self>, console_key: &str, connection_id: &str) {
        let events: Vec<(String, PublisherEvent)> = {
            let inner = self.inner.lock();
            let Some(console) = inner.consoles.get(console_key) else {
                return;
            };
            let meta_map = inner.synced_targets.get(connection_id);
            let mut out = Vec::new();
            for (target_id, target) in &console.targets {
                if !matches!(
                    target.state.status,
                    PublisherStatus::Live | PublisherStatus::Fallback
                ) {
                    continue;
                }
                let is_offscreen = meta_map
                    .and_then(|m| m.get(target_id))
                    .is_some_and(|m| m.offscreen);
                if is_offscreen && target.state.capture_available {
                    out.push((
                        target_id.clone(),
                        PublisherEvent::CaptureUnavailable(FallbackReason::OffscreenCapture),
                    ));
                } else if !is_offscreen && !target.state.capture_available {
                    out.push((target_id.clone(), PublisherEvent::CaptureAvailable));
                }
            }
            out
        };

        for (target_id, event) in events {
            self.apply_target_event(console_key, &target_id, event);
        }
    }

    fn send_renderer_packet(&self, stream_key: &str, packet: Vec<u8>) -> bool {
        let decoded = match decode_packet(&packet) {
            Ok(d) => d,
            Err(_) => return false,
        };
        // Security invariant: renderer can NEVER spoof control packets.
        if matches!(decoded, DecodedPacket::Control(_)) {
            return false;
        }

        let sender = {
            let inner = self.inner.lock();
            if inner.disposed {
                return false;
            }
            let Some((console_key, target_id)) = inner.stream_index.get(stream_key) else {
                return false;
            };
            let Some(console) = inner.consoles.get(console_key) else {
                return false;
            };
            let Some(target) = console.targets.get(target_id) else {
                return false;
            };
            let st = &target.state;
            let valid = match &decoded {
                DecodedPacket::Control(_) => false,
                DecodedPacket::DecoderConfig(h) => {
                    h.channel == Channel::ComputerUse
                        && h.target_id == *target_id
                        && h.stream_epoch == st.stream_epoch
                        && st.status == PublisherStatus::Live
                        && st.mode == MediaMode::from_codec(h.codec)
                }
                DecodedPacket::VideoChunk(h) => {
                    h.channel == Channel::ComputerUse
                        && h.target_id == *target_id
                        && h.stream_epoch == st.stream_epoch
                        && st.status == PublisherStatus::Live
                        && st.mode == MediaMode::from_codec(h.codec)
                }
                DecodedPacket::Jpeg(h) => {
                    h.channel == Channel::ComputerUse
                        && h.target_id == *target_id
                        && h.stream_epoch == st.stream_epoch
                        && st.status == PublisherStatus::Fallback
                        && st.mode == MediaMode::Jpeg
                }
            };
            if !valid {
                return false;
            }
            console.sender.clone()
        };

        match sender {
            Some(s) => s.try_send_media(packet),
            None => false,
        }
    }

    fn report_target_event(self: &Arc<Self>, input: ParsedTargetEvent) {
        let target_ref = {
            let inner = self.inner.lock();
            if inner.disposed {
                return;
            }
            let Some((console_key, target_id)) = inner.stream_index.get(&input.stream_key) else {
                return;
            };
            let Some(console) = inner.consoles.get(console_key) else {
                return;
            };
            let Some(target) = console.targets.get(target_id) else {
                return;
            };
            if target.state.stream_epoch != input.stream_epoch {
                return;
            }
            (console_key.clone(), target_id.clone())
        };

        self.apply_target_event(&target_ref.0, &target_ref.1, input.event);
    }

    fn ack_frame(&self, stream_key: &str, stream_epoch: u64, frame_seq: u64) {
        let credit = {
            let inner = self.inner.lock();
            let Some((console_key, target_id)) = inner.stream_index.get(stream_key) else {
                return;
            };
            inner
                .consoles
                .get(console_key)
                .and_then(|c| c.targets.get(target_id))
                .map(|t| Arc::clone(&t.frame_credit))
        };
        if let Some(credit) = credit {
            credit.ack(stream_epoch, frame_seq);
        }
    }

    async fn run_console_uplink(
        self: Arc<Self>,
        console_key: String,
        instance_id: u64,
        conn: ManagedConnection,
        cancel: CancellationToken,
    ) {
        let mut attempt = 0usize;

        loop {
            if cancel.is_cancelled() {
                break;
            }

            // Wait up to `capability_wait` (2 s) for renderer capabilities before first hello.
            if !self.inner.lock().capabilities_reported {
                let notified = self.capabilities_notify.notified();
                tokio::select! {
                    biased;
                    _ = cancel.cancelled() => break,
                    _ = notified => {}
                    _ = tokio::time::sleep(self.capability_wait) => {}
                }
            }
            if cancel.is_cancelled() {
                break;
            }

            let connected_ok = self
                .run_single_ws_session(&console_key, instance_id, &conn, &cancel)
                .await;

            // Tear down active targets only if this uplink instance is still the active entry for `console_key`.
            self.cleanup_console_targets(&console_key, instance_id);

            if cancel.is_cancelled() || self.inner.lock().disposed {
                break;
            }

            if connected_ok {
                attempt = 0;
            }
            let delay_ms = RECONNECT_DELAYS_MS[attempt.min(RECONNECT_DELAYS_MS.len() - 1)];
            attempt = attempt.saturating_add(1);

            tokio::select! {
                biased;
                _ = cancel.cancelled() => break,
                _ = tokio::time::sleep(Duration::from_millis(delay_ms)) => {}
            }
        }
    }

    async fn run_single_ws_session(
        self: &Arc<Self>,
        console_key: &str,
        instance_id: u64,
        conn: &ManagedConnection,
        cancel: &CancellationToken,
    ) -> bool {
        let Some((host, port, authority)) = parse_loopback_host_port(&conn.origin) else {
            self.log.error("remote-stream publisher rejected non-loopback origin");
            return false;
        };

        let tcp = match tokio::select! {
            biased;
            _ = cancel.cancelled() => return false,
            res = tokio::time::timeout(WS_CONNECT_TIMEOUT, TcpStream::connect((host.as_str(), port))) => res,
        } {
            Ok(Ok(stream)) => stream,
            _ => return false,
        };
        let _ = tcp.set_nodelay(true);

        let ws_uri = format!("ws://{authority}{PUBLISHER_WS_PATH}");
        let mut req = match ws_uri.into_client_request() {
            Ok(r) => r,
            Err(_) => return false,
        };
        let headers = req.headers_mut();
        if let Ok(v) = HeaderValue::from_str(&format!("Bearer {}", conn.token)) {
            headers.insert(http::header::AUTHORIZATION, v);
        }
        if let Ok(v) = HeaderValue::from_str(&conn.owner_id) {
            headers.insert(HeaderName::from_static(OWNER_HEADER), v);
        }
        if let Ok(v) = HeaderValue::from_str(&conn.origin) {
            headers.insert(http::header::ORIGIN, v);
        }
        if let Ok(v) = HeaderValue::from_str(&self.user_agent) {
            headers.insert(http::header::USER_AGENT, v);
        }

        let mut cfg = WebSocketConfig::default();
        cfg.max_message_size = Some(MAX_PACKET_BYTES);
        cfg.max_frame_size = Some(MAX_PACKET_BYTES);

        let ws_stream = match tokio::select! {
            biased;
            _ = cancel.cancelled() => return false,
            res = tokio::time::timeout(WS_CONNECT_TIMEOUT, client_async_with_config(req, tcp, Some(cfg))) => res,
        } {
            Ok(Ok((ws, _resp))) => ws,
            _ => return false,
        };

        let (mut ws_write, mut ws_read) = ws_stream.split();
        let (control_tx, mut control_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        let (media_tx, mut media_rx) = mpsc::channel::<Vec<u8>>(MEDIA_OUTBOUND_QUEUE_CAPACITY);
        let sender = Arc::new(UplinkSender {
            control_tx,
            media_tx,
        });

        // Register sender & send initial `hello`.
        let initial_caps = {
            let mut inner = self.inner.lock();
            if inner.disposed {
                return false;
            }
            let Some(console) = inner.consoles.get_mut(console_key) else {
                return false;
            };
            if console.instance_id != instance_id {
                return false;
            }
            console.sender = Some(Arc::clone(&sender));
            inner.capabilities.clone()
        };

        if let Ok(hello_bytes) = encode_hello_packet(&initial_caps) {
            sender.send_control(hello_bytes);
        }

        let session_cancel = cancel.child_token();
        let writer_cancel = session_cancel.clone();
        let writer = tokio::spawn(async move {
            loop {
                let next_bytes = tokio::select! {
                    biased;
                    _ = writer_cancel.cancelled() => break,
                    ctrl = control_rx.recv() => match ctrl {
                        Some(b) => b,
                        None => break,
                    },
                    media = media_rx.recv() => match media {
                        Some(b) => b,
                        None => break,
                    },
                };
                if ws_write
                    .send(Message::Binary(Bytes::from(next_bytes)))
                    .await
                    .is_err()
                {
                    break;
                }
            }
            let _ = ws_write.close().await;
        });

        let mut got_hello_ack = false;
        loop {
            let msg = tokio::select! {
                biased;
                _ = cancel.cancelled() => break,
                m = ws_read.next() => m,
            };
            match msg {
                Some(Ok(Message::Binary(bin))) => {
                    if let Ok(DecodedPacket::Control(val)) = decode_packet(&bin) {
                        if let Some(hub_msg) = parse_hub_to_publisher_message(&val) {
                            match hub_msg {
                                HubToPublisherMessage::HelloAck { .. } => {
                                    if !got_hello_ack {
                                        self.log.info(format!(
                                            "remote-stream publisher connected key={console_key}"
                                        ));
                                    }
                                    got_hello_ack = true;
                                }
                                HubToPublisherMessage::TargetDemand(demand) => {
                                    if demand.channel == Channel::ComputerUse {
                                        self.handle_target_demand(console_key, demand);
                                    }
                                }
                                HubToPublisherMessage::RequestKeyframe(req_kf) => {
                                    if req_kf.channel == Channel::ComputerUse {
                                        self.handle_request_keyframe(console_key, req_kf);
                                    }
                                }
                                HubToPublisherMessage::Error {
                                    code,
                                    target_id,
                                    detail,
                                    ..
                                } => {
                                    self.log.info(format!(
                                        "remote-stream publisher hub error code={code} target={:?} detail={:?}",
                                        target_id, detail
                                    ));
                                }
                            }
                        }
                    }
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_) | Message::Text(_) | Message::Frame(_))) => {}
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
            }
        }

        session_cancel.cancel();
        let _ = writer.await;
        got_hello_ack
    }

    fn cleanup_console_targets(&self, console_key: &str, instance_id: u64) {
        let mut stop_keys = Vec::new();
        {
            let mut inner = self.inner.lock();
            if let Some(console) = inner.consoles.get_mut(console_key) {
                if console.instance_id != instance_id {
                    return;
                }
                console.sender = None;
                let drained: Vec<TargetRuntime> =
                    console.targets.drain().map(|(_, t)| t).collect();
                for mut target in drained {
                    target.stop_capture_tasks();
                    inner.stream_index.remove(&target.stream_key);
                    if target.renderer_active {
                        stop_keys.push(target.stream_key);
                    }
                }
            }
        }
        for key in stop_keys {
            self.emit_renderer_stop(&key);
        }
    }

    fn handle_target_demand(self: &Arc<Self>, console_key: &str, demand: TargetDemandMessage) {
        let target_id = demand.target_id.clone();
        // Ensure target exists when viewerCount > 0; if viewerCount == 0 and unknown, ignore.
        let exists_or_created = {
            let mut inner = self.inner.lock();
            if inner.disposed {
                return;
            }
            let caps = inner.capabilities.clone();
            let conn_list = self.connections.list();
            let Some(console) = inner.consoles.get(console_key) else {
                return;
            };
            let origin = console.connection.origin.clone();
            let connection_id =
                resolve_connection_id_for_console(&conn_list, console_key, &origin);
            let is_offscreen = inner
                .synced_targets
                .get(&connection_id)
                .and_then(|m| m.get(&target_id))
                .is_some_and(|m| m.offscreen);

            let console_has_target = inner
                .consoles
                .get(console_key)
                .is_some_and(|c| c.targets.contains_key(&target_id));

            if !console_has_target {
                if demand.viewer_count == 0 {
                    false
                } else {
                    inner.next_stream_seq += 1;
                    let seq = inner.next_stream_seq;
                    let stream_key = make_stream_key(&connection_id, &target_id, seq);
                    let mut st = create_publisher_state(
                        Channel::ComputerUse,
                        target_id.clone(),
                        caps,
                        demand.quality,
                    );
                    if is_offscreen {
                        st.capture_available = false;
                        st.capture_unavailable_reason = Some(FallbackReason::OffscreenCapture);
                    }
                    inner.stream_index.insert(
                        stream_key.clone(),
                        (console_key.to_owned(), target_id.clone()),
                    );
                    if let Some(console) = inner.consoles.get_mut(console_key) {
                        console.targets.insert(
                            target_id.clone(),
                            TargetRuntime {
                                stream_key,
                                connection_id,
                                state: st,
                                capture_cancel: None,
                                capture_quality: None,
                                capture_mode: None,
                                still_cancel: None,
                                still_quality: Arc::new(Mutex::new(demand.quality)),
                                frame_credit: Arc::new(RawFrameCredit::new(0)),
                                jpeg_seq: Arc::new(AtomicU64::new(0)),
                                renderer_active: false,
                                renderer_fallback_only: false,
                            },
                        );
                    }
                    true
                }
            } else {
                true
            }
        };

        if exists_or_created {
            self.apply_target_event(console_key, &target_id, PublisherEvent::Demand(demand));
        }
    }

    fn handle_request_keyframe(
        self: &Arc<Self>,
        console_key: &str,
        req: RequestKeyframeMessage,
    ) {
        self.apply_target_event(
            console_key,
            &req.target_id,
            PublisherEvent::RequestKeyframe(req.reason),
        );
    }

    fn apply_target_event(
        self: &Arc<Self>,
        console_key: &str,
        target_id: &str,
        event: PublisherEvent,
    ) {
        let mut control_packets: Vec<Vec<u8>> = Vec::new();
        let mut bridge_commands: Vec<Value> = Vec::new();
        let mut spawn_capture: Option<SpawnCaptureSpec> = None;
        let mut spawn_still: Option<SpawnStillSpec> = None;
        let sender: Option<Arc<UplinkSender>>;

        {
            let mut inner = self.inner.lock();
            if inner.disposed {
                return;
            }
            let renderer_caps_reported = inner.capabilities_reported;
            let synced_meta = {
                let conn_id = inner
                    .consoles
                    .get(console_key)
                    .and_then(|c| c.targets.get(target_id))
                    .map(|t| t.connection_id.clone());
                conn_id.and_then(|cid| {
                    inner
                        .synced_targets
                        .get(&cid)
                        .and_then(|m| m.get(target_id))
                        .cloned()
                })
            };

            let Some(console) = inner.consoles.get_mut(console_key) else {
                return;
            };
            let origin = console.connection.origin.clone();
            sender = console.sender.clone();
            let Some(target) = console.targets.get_mut(target_id) else {
                return;
            };

            let (next_state, actions) = transition_publisher(&target.state, event);
            target.state = next_state;

            for action in actions {
                match action {
                    PublisherAction::SendStreamState(notice) => {
                        if let Ok(bytes) = encode_stream_state_packet(&notice) {
                            control_packets.push(bytes);
                        }
                    }
                    PublisherAction::StopCapture => {
                        target.stop_capture_tasks();
                        target.renderer_fallback_only = false;
                        if target.renderer_active {
                            target.renderer_active = false;
                            bridge_commands.push(json!({
                                "op": "stop",
                                "streamKey": target.stream_key,
                            }));
                        }
                    }
                    PublisherAction::StartVideo {
                        codec,
                        quality,
                        stream_epoch,
                    } => {
                        target.stop_capture_tasks();
                        target.frame_credit.reset(stream_epoch);
                        *target.still_quality.lock() = quality;
                        target.renderer_active = true;
                        target.renderer_fallback_only = false;
                        bridge_commands.push(json!({
                            "op": "start-video",
                            "streamKey": target.stream_key,
                            "connectionId": target.connection_id,
                            "channel": "computer-use",
                            "targetId": target_id,
                            "streamEpoch": stream_epoch,
                            "codec": codec.as_str(),
                            "quality": quality.as_str(),
                        }));

                        let offscreen = synced_meta.as_ref().is_some_and(|m| m.offscreen);
                        let has_renderer_track =
                            synced_meta.as_ref().is_some_and(|m| m.has_track);
                        if !offscreen {
                            let cancel = CancellationToken::new();
                            target.capture_cancel = Some(cancel.clone());
                            target.capture_quality = Some(quality);
                            target.capture_mode = Some(CapturePumpMode::RendererRawFrames);
                            spawn_capture = Some(SpawnCaptureSpec {
                                console_key: console_key.to_owned(),
                                origin: origin.clone(),
                                target_id: target_id.to_owned(),
                                stream_key: target.stream_key.clone(),
                                stream_epoch,
                                quality,
                                mode: CapturePumpMode::RendererRawFrames,
                                has_renderer_track,
                                credit: Arc::clone(&target.frame_credit),
                                jpeg_seq: Arc::clone(&target.jpeg_seq),
                                cancel,
                            });
                        }
                    }
                    PublisherAction::StartJpeg {
                        quality,
                        stream_epoch,
                        reason,
                    } => {
                        target.stop_capture_tasks();
                        target.frame_credit.reset(stream_epoch);
                        target.jpeg_seq.store(0, Ordering::Relaxed);
                        *target.still_quality.lock() = quality;

                        let use_offscreen_poller = !target.state.capture_available
                            || matches!(
                                reason,
                                FallbackReason::CaptureUnavailable
                                    | FallbackReason::OffscreenCapture
                            )
                            || synced_meta.as_ref().is_some_and(|m| m.offscreen);

                        if use_offscreen_poller {
                            if target.renderer_active {
                                target.renderer_active = false;
                                bridge_commands.push(json!({
                                    "op": "stop",
                                    "streamKey": target.stream_key,
                                }));
                            }
                            let cancel = CancellationToken::new();
                            target.still_cancel = Some(cancel.clone());
                            spawn_still = Some(SpawnStillSpec {
                                console_key: console_key.to_owned(),
                                origin: origin.clone(),
                                target_id: target_id.to_owned(),
                                stream_epoch,
                                quality: Arc::clone(&target.still_quality),
                                jpeg_seq: Arc::clone(&target.jpeg_seq),
                                cancel,
                            });
                        } else if renderer_caps_reported {
                            target.renderer_active = true;
                            target.renderer_fallback_only = false;
                            bridge_commands.push(json!({
                                "op": "start-jpeg",
                                "streamKey": target.stream_key,
                                "connectionId": target.connection_id,
                                "channel": "computer-use",
                                "targetId": target_id,
                                "streamEpoch": stream_epoch,
                                "quality": quality.as_str(),
                                "reason": reason.as_str(),
                            }));
                            let has_renderer_track =
                                synced_meta.as_ref().is_some_and(|m| m.has_track);
                            let cancel = CancellationToken::new();
                            target.capture_cancel = Some(cancel.clone());
                            target.capture_quality = Some(quality);
                            target.capture_mode = Some(CapturePumpMode::RendererRawFrames);
                            spawn_capture = Some(SpawnCaptureSpec {
                                console_key: console_key.to_owned(),
                                origin: origin.clone(),
                                target_id: target_id.to_owned(),
                                stream_key: target.stream_key.clone(),
                                stream_epoch,
                                quality,
                                mode: CapturePumpMode::RendererRawFrames,
                                has_renderer_track,
                                credit: Arc::clone(&target.frame_credit),
                                jpeg_seq: Arc::clone(&target.jpeg_seq),
                                cancel,
                            });
                        } else {
                            // Headless / renderer capabilities timed out -> direct native BGRA->JPEG fallback.
                            target.renderer_fallback_only = true;
                            let cancel = CancellationToken::new();
                            target.capture_cancel = Some(cancel.clone());
                            target.capture_quality = Some(quality);
                            target.capture_mode = Some(CapturePumpMode::DirectJpeg);
                            spawn_capture = Some(SpawnCaptureSpec {
                                console_key: console_key.to_owned(),
                                origin: origin.clone(),
                                target_id: target_id.to_owned(),
                                stream_key: target.stream_key.clone(),
                                stream_epoch,
                                quality,
                                mode: CapturePumpMode::DirectJpeg,
                                has_renderer_track: false,
                                credit: Arc::clone(&target.frame_credit),
                                jpeg_seq: Arc::clone(&target.jpeg_seq),
                                cancel,
                            });
                        }
                    }
                    PublisherAction::ReconfigureQuality {
                        mode,
                        quality,
                        stream_epoch,
                    } => {
                        *target.still_quality.lock() = quality;
                        if target.renderer_active {
                            bridge_commands.push(json!({
                                "op": "reconfigure-quality",
                                "streamKey": target.stream_key,
                                "streamEpoch": stream_epoch,
                                "mode": mode.as_str(),
                                "quality": quality.as_str(),
                            }));
                        }
                        if target.capture_cancel.is_some()
                            && target.capture_quality != Some(quality)
                        {
                            if let Some(prev_cancel) = target.capture_cancel.take() {
                                prev_cancel.cancel();
                            }
                            let pump_mode =
                                target.capture_mode.unwrap_or(CapturePumpMode::RendererRawFrames);
                            let has_renderer_track =
                                synced_meta.as_ref().is_some_and(|m| m.has_track);
                            let cancel = CancellationToken::new();
                            target.capture_cancel = Some(cancel.clone());
                            target.capture_quality = Some(quality);
                            target.capture_mode = Some(pump_mode);
                            spawn_capture = Some(SpawnCaptureSpec {
                                console_key: console_key.to_owned(),
                                origin: origin.clone(),
                                target_id: target_id.to_owned(),
                                stream_key: target.stream_key.clone(),
                                stream_epoch,
                                quality,
                                mode: pump_mode,
                                has_renderer_track,
                                credit: Arc::clone(&target.frame_credit),
                                jpeg_seq: Arc::clone(&target.jpeg_seq),
                                cancel,
                            });
                        }
                    }
                    PublisherAction::EmitKeyframe { stream_epoch } => {
                        if target.renderer_active {
                            bridge_commands.push(json!({
                                "op": "emit-keyframe",
                                "streamKey": target.stream_key,
                                "streamEpoch": stream_epoch,
                            }));
                        }
                    }
                }
            }
        }

        if let Some(sender) = sender {
            for pkt in control_packets {
                sender.send_control(pkt);
            }
        }
        for cmd in bridge_commands {
            (self.emit_main)("streamSender.command", cmd);
        }
        if let Some(spec) = spawn_capture {
            let this = Arc::clone(self);
            tokio::spawn(async move {
                this.run_native_capture_pump(spec).await;
            });
        }
        if let Some(spec) = spawn_still {
            let this = Arc::clone(self);
            tokio::spawn(async move {
                this.run_offscreen_still_poller(spec).await;
            });
        }
    }

    async fn run_native_capture_pump(self: Arc<Self>, spec: SpawnCaptureSpec) {
        if spec.cancel.is_cancelled() {
            return;
        }
        let lookup = self
            .lookup_window_target(&spec.origin, &spec.target_id, &spec.cancel)
            .await;
        if spec.cancel.is_cancelled() {
            return;
        }

        let window_target = match lookup {
            WindowLookup::Match(target) => target,
            WindowLookup::Offscreen => {
                self.apply_target_event(
                    &spec.console_key,
                    &spec.target_id,
                    PublisherEvent::CaptureUnavailable(FallbackReason::OffscreenCapture),
                );
                return;
            }
            WindowLookup::Unavailable => {
                if !spec.has_renderer_track {
                    self.apply_target_event(
                        &spec.console_key,
                        &spec.target_id,
                        PublisherEvent::CaptureUnavailable(FallbackReason::CaptureUnavailable),
                    );
                }
                return;
            }
        };

        let profile = spec.quality.profile();
        let (max_width, max_height) = match spec.mode {
            CapturePumpMode::RendererRawFrames => {
                (profile.max_width.min(1920), profile.max_height.min(1080))
            }
            CapturePumpMode::DirectJpeg => (profile.max_width, profile.max_height),
        };
        let options = CaptureOptions {
            max_width,
            max_height,
            fps: profile.max_fps,
        };
        let opener = Arc::clone(&self.capture_opener);
        let open_res = tokio::task::spawn_blocking(move || opener(window_target, options)).await;
        let session = match open_res {
            Ok(Ok(s)) => s,
            Ok(Err(err)) => {
                self.log.info(format!(
                    "remote-stream native capture unavailable target={} err={err}",
                    spec.target_id
                ));
                if !spec.has_renderer_track {
                    self.apply_target_event(
                        &spec.console_key,
                        &spec.target_id,
                        PublisherEvent::CaptureUnavailable(FallbackReason::CaptureUnavailable),
                    );
                }
                return;
            }
            Err(_) => {
                if !spec.has_renderer_track {
                    self.apply_target_event(
                        &spec.console_key,
                        &spec.target_id,
                        PublisherEvent::CaptureUnavailable(FallbackReason::CaptureUnavailable),
                    );
                }
                return;
            }
        };
        if spec.cancel.is_cancelled() {
            drop(session);
            return;
        }

        match spec.mode {
            CapturePumpMode::RendererRawFrames => {
                self.pump_frames_to_renderer(spec, session).await;
            }
            CapturePumpMode::DirectJpeg => {
                self.pump_frames_as_direct_jpeg(spec, session).await;
            }
        }
    }

    async fn pump_frames_to_renderer(&self, spec: SpawnCaptureSpec, mut session: CaptureStream) {
        let profile = spec.quality.profile();
        let min_interval = Duration::from_millis((1_000 / u64::from(profile.max_fps.max(1))).max(1));
        let mut last_sent_at: Option<Instant> = None;

        // Seed with any already-available initial frame.
        if let Some(initial) = session.frames.borrow_and_update().clone() {
            spec.credit.state.lock().pending = Some(initial);
        }

        loop {
            if spec.cancel.is_cancelled() {
                break;
            }

            // Expire stalled in-flight frame credit after 1 s so capture never deadlocks.
            let ack_wait: Option<Duration> = {
                let mut st = spec.credit.state.lock();
                if let Some(since) = st.in_flight_since {
                    let elapsed = since.elapsed();
                    if elapsed >= RAW_FRAME_ACK_TIMEOUT {
                        st.in_flight_seq = None;
                        st.in_flight_since = None;
                        None
                    } else {
                        Some(RAW_FRAME_ACK_TIMEOUT - elapsed)
                    }
                } else {
                    None
                }
            };

            // Try to dispatch pending frame if credit is free and FPS pacing allows.
            let mut pacing_wait: Option<Duration> = None;
            if ack_wait.is_none() {
                let maybe_frame = {
                    let mut st = spec.credit.state.lock();
                    if st.in_flight_seq.is_none() && st.pending.is_some() {
                        if let Some(last) = last_sent_at {
                            let elapsed = last.elapsed();
                            if elapsed < min_interval {
                                pacing_wait = Some(min_interval - elapsed);
                                None
                            } else {
                                let seq = st.next_seq;
                                st.next_seq += 1;
                                st.in_flight_seq = Some(seq);
                                st.in_flight_since = Some(Instant::now());
                                st.pending.take().map(|f| (seq, f))
                            }
                        } else {
                            let seq = st.next_seq;
                            st.next_seq += 1;
                            st.in_flight_seq = Some(seq);
                            st.in_flight_since = Some(Instant::now());
                            st.pending.take().map(|f| (seq, f))
                        }
                    } else {
                        None
                    }
                };

                if let Some((seq, frame)) = maybe_frame {
                    if self.emit_raw_frame(&spec, seq, &frame) {
                        last_sent_at = Some(Instant::now());
                    } else {
                        // Invalid frame dimensions -> release credit immediately.
                        spec.credit.ack(spec.stream_epoch, seq);
                    }
                    continue;
                }
            }

            let wake_after = match (ack_wait, pacing_wait) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (Some(a), None) => Some(a),
                (None, Some(b)) => Some(b),
                (None, None) => None,
            };

            let notified = spec.credit.notify.notified();
            match wake_after {
                Some(delay) => {
                    tokio::select! {
                        biased;
                        _ = spec.cancel.cancelled() => break,
                        _ = notified => {}
                        _ = tokio::time::sleep(delay) => {}
                        changed = session.frames.changed() => {
                            if changed.is_err() { break; }
                            if let Some(frame) = session.frames.borrow_and_update().clone() {
                                spec.credit.state.lock().pending = Some(frame);
                            }
                        }
                    }
                }
                None => {
                    tokio::select! {
                        biased;
                        _ = spec.cancel.cancelled() => break,
                        _ = notified => {}
                        changed = session.frames.changed() => {
                            if changed.is_err() { break; }
                            if let Some(frame) = session.frames.borrow_and_update().clone() {
                                spec.credit.state.lock().pending = Some(frame);
                            }
                        }
                    }
                }
            }
        }
    }

    fn emit_raw_frame(&self, spec: &SpawnCaptureSpec, frame_seq: u64, frame: &Frame) -> bool {
        if frame.width == 0 || frame.height == 0 {
            return false;
        }
        let Some(min_stride) = frame.width.checked_mul(4) else {
            return false;
        };
        if frame.stride < min_stride {
            return false;
        }
        let Some(min_bytes) = (frame.stride as usize).checked_mul(frame.height as usize) else {
            return false;
        };
        if frame.bgra.len() < min_bytes {
            return false;
        }

        let row_bytes = min_stride as usize;
        let packed_bgra = if frame.stride == min_stride && frame.bgra.len() == min_bytes {
            frame.bgra.clone()
        } else {
            let mut packed = Vec::with_capacity(row_bytes * (frame.height as usize));
            for y in 0..(frame.height as usize) {
                let start = y * (frame.stride as usize);
                packed.extend_from_slice(&frame.bgra[start..start + row_bytes]);
            }
            Bytes::from(packed)
        };
        let frame_id = frames::put(MAIN_LABEL, packed_bgra);
        let frame_url = format!("/__frame/{frame_id}");
        (self.emit_main)(
            "streamSender.frame",
            json!({
                "streamKey": spec.stream_key,
                "streamEpoch": spec.stream_epoch,
                "frameSeq": frame_seq,
                "width": frame.width,
                "height": frame.height,
                "stride": min_stride,
                "timestampUs": frame.timestamp_us,
                "pixelFormat": "BGRA",
                "frameUrl": frame_url,
                "frameId": frame_id,
            }),
        );
        true
    }

    async fn pump_frames_as_direct_jpeg(&self, spec: SpawnCaptureSpec, mut session: CaptureStream) {
        let profile = spec.quality.profile();
        let min_interval = Duration::from_millis(profile.jpeg_interval_ms.max(33));
        let mut last_sent_at: Option<Instant> = None;
        let mut pending = session.frames.borrow_and_update().clone();

        loop {
            if spec.cancel.is_cancelled() {
                break;
            }
            if let Some(frame) = pending.take() {
                if let Some(last) = last_sent_at {
                    let elapsed = last.elapsed();
                    if elapsed < min_interval {
                        tokio::select! {
                            biased;
                            _ = spec.cancel.cancelled() => break,
                            _ = tokio::time::sleep(min_interval - elapsed) => {}
                        }
                    }
                }
                if spec.cancel.is_cancelled() {
                    break;
                }

                let quality = profile.jpeg_quality;
                let frame_clone = Arc::clone(&frame);
                let jpeg_bytes = tokio::task::spawn_blocking(move || {
                    jpeg::encode_bgra_to_jpeg(
                        &frame_clone.bgra,
                        frame_clone.width,
                        frame_clone.height,
                        frame_clone.stride,
                        quality,
                    )
                })
                .await
                .ok()
                .flatten();

                if let Some(jpeg) = jpeg_bytes {
                    let seq = spec.jpeg_seq.fetch_add(1, Ordering::Relaxed) + 1;
                    let header = JpegFrameHeader {
                        channel: Channel::ComputerUse,
                        target_id: spec.target_id.clone(),
                        stream_epoch: spec.stream_epoch,
                        seq,
                        captured_at_ms: now_ms(),
                        width: frame.width,
                        height: frame.height,
                    };
                    if let Ok(packet) = encode_jpeg_packet(&header, &jpeg) {
                        if self.send_still_packet_if_active(
                            &spec.console_key,
                            &spec.target_id,
                            spec.stream_epoch,
                            packet,
                        ) {
                            last_sent_at = Some(Instant::now());
                        }
                    }
                }
            }

            tokio::select! {
                biased;
                _ = spec.cancel.cancelled() => break,
                changed = session.frames.changed() => {
                    if changed.is_err() { break; }
                    pending = session.frames.borrow_and_update().clone();
                }
            }
        }
    }

    async fn run_offscreen_still_poller(self: Arc<Self>, spec: SpawnStillSpec) {
        let mut last_jpeg: Option<Vec<u8>> = None;
        let encoded_target = utf8_percent_encode(&spec.target_id, NON_ALPHANUMERIC).to_string();
        let url = format!(
            "{}{}?target={}",
            spec.origin, COMPUTER_PREVIEW_STILL_PATH, encoded_target
        );

        loop {
            if spec.cancel.is_cancelled() || !is_loopback_console_origin(&spec.origin) {
                break;
            }
            if !self.is_target_fallback_epoch(&spec.console_key, &spec.target_id, spec.stream_epoch)
            {
                break;
            }

            let started = Instant::now();
            let req_fut = self
                .http
                .post(&url)
                .header(http::header::ORIGIN, &spec.origin)
                .header(http::header::USER_AGENT, &self.user_agent)
                .timeout(OFFSCREEN_STILL_TIMEOUT)
                .send();

            let fetched: Option<Vec<u8>> = tokio::select! {
                biased;
                _ = spec.cancel.cancelled() => break,
                res = req_fut => match res {
                    Ok(resp) if resp.status().is_success() => {
                        match resp.bytes().await {
                            Ok(b) if is_valid_jpeg_prefix(&b) => Some(b.to_vec()),
                            _ => None,
                        }
                    }
                    _ => None,
                },
            };

            if spec.cancel.is_cancelled() {
                break;
            }

            let wait_ms = if let Some(jpeg) = fetched {
                let duplicate = last_jpeg.as_deref() == Some(jpeg.as_slice());
                if !duplicate {
                    if let Some((width, height)) = parse_jpeg_dimensions(&jpeg) {
                        let seq = spec.jpeg_seq.fetch_add(1, Ordering::Relaxed) + 1;
                        let header = JpegFrameHeader {
                            channel: Channel::ComputerUse,
                            target_id: spec.target_id.clone(),
                            stream_epoch: spec.stream_epoch,
                            seq,
                            captured_at_ms: now_ms(),
                            width,
                            height,
                        };
                        if let Ok(packet) = encode_jpeg_packet(&header, &jpeg) {
                            if self.send_still_packet_if_active(
                                &spec.console_key,
                                &spec.target_id,
                                spec.stream_epoch,
                                packet,
                            ) {
                                last_jpeg = Some(jpeg);
                            }
                        }
                    }
                }
                let q = *spec.quality.lock();
                OFFSCREEN_STILL_MIN_INTERVAL_MS.max(q.profile().viewer_capture_interval_ms)
            } else {
                OFFSCREEN_STILL_IDLE_RETRY_MS
            };

            let elapsed = started.elapsed();
            let target_delay = Duration::from_millis(wait_ms);
            if elapsed < target_delay {
                tokio::select! {
                    biased;
                    _ = spec.cancel.cancelled() => break,
                    _ = tokio::time::sleep(target_delay - elapsed) => {}
                }
            }
        }
    }

    async fn lookup_window_target(
        &self,
        origin: &str,
        target_id: &str,
        cancel: &CancellationToken,
    ) -> WindowLookup {
        if !is_loopback_console_origin(origin) {
            return WindowLookup::Unavailable;
        }
        let url = format!("{origin}{COMPUTER_CAPTURE_PATH}");
        let req_fut = self
            .http
            .get(&url)
            .header(http::header::USER_AGENT, &self.user_agent)
            .timeout(CAPTURE_LOOKUP_TIMEOUT)
            .send();

        let resp = tokio::select! {
            biased;
            _ = cancel.cancelled() => return WindowLookup::Unavailable,
            res = req_fut => match res {
                Ok(r) if r.status().is_success() => r,
                _ => return WindowLookup::Unavailable,
            },
        };
        let body: Value = match resp.json().await {
            Ok(v) => v,
            Err(_) => return WindowLookup::Unavailable,
        };

        let mut candidates: Vec<&Value> = Vec::new();
        if let Some(arr) = body.get("targets").and_then(Value::as_array) {
            candidates.extend(arr.iter());
        }
        if let Some(single) = body.get("target") {
            if single.is_object() {
                candidates.push(single);
            }
        }

        for entry in candidates {
            let Some(obj) = entry.as_object() else {
                continue;
            };
            if obj.get("id").and_then(Value::as_str) != Some(target_id) {
                continue;
            }
            if obj.get("offscreen").and_then(Value::as_bool) == Some(true) {
                return WindowLookup::Offscreen;
            }
            let Some(window_id) = obj
                .get("windowId")
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok())
                .filter(|&v| v > 0)
            else {
                return WindowLookup::Unavailable;
            };
            let Some(pid) = obj
                .get("pid")
                .and_then(Value::as_i64)
                .and_then(|v| i32::try_from(v).ok())
                .filter(|&v| v > 0)
            else {
                return WindowLookup::Unavailable;
            };
            let process_start = obj
                .get("processStartedAt")
                .and_then(|v| v.as_u64().or_else(|| v.as_f64().map(|f| f as u64)))
                .filter(|&v| v > 0);
            return WindowLookup::Match(WindowTarget {
                window_id,
                pid,
                process_start,
            });
        }
        WindowLookup::Unavailable
    }

    fn is_target_fallback_epoch(&self, console_key: &str, target_id: &str, epoch: u64) -> bool {
        let inner = self.inner.lock();
        if inner.disposed {
            return false;
        }
        inner
            .consoles
            .get(console_key)
            .and_then(|c| c.targets.get(target_id))
            .is_some_and(|t| {
                t.state.status == PublisherStatus::Fallback
                    && t.state.mode == MediaMode::Jpeg
                    && t.state.stream_epoch == epoch
            })
    }

    fn send_still_packet_if_active(
        &self,
        console_key: &str,
        target_id: &str,
        epoch: u64,
        packet: Vec<u8>,
    ) -> bool {
        let sender = {
            let inner = self.inner.lock();
            if inner.disposed {
                return false;
            }
            let Some(console) = inner.consoles.get(console_key) else {
                return false;
            };
            let active = console.targets.get(target_id).is_some_and(|t| {
                t.state.status == PublisherStatus::Fallback
                    && t.state.mode == MediaMode::Jpeg
                    && t.state.stream_epoch == epoch
            });
            if !active {
                return false;
            }
            console.sender.clone()
        };
        sender.is_some_and(|s| s.try_send_media(packet))
    }

    fn emit_renderer_stop(&self, stream_key: &str) {
        (self.emit_main)(
            "streamSender.command",
            json!({
                "op": "stop",
                "streamKey": stream_key,
            }),
        );
    }
}

struct SpawnCaptureSpec {
    console_key: String,
    origin: String,
    target_id: String,
    stream_key: String,
    stream_epoch: u64,
    quality: Quality,
    mode: CapturePumpMode,
    has_renderer_track: bool,
    credit: Arc<RawFrameCredit>,
    jpeg_seq: Arc<AtomicU64>,
    cancel: CancellationToken,
}

struct SpawnStillSpec {
    console_key: String,
    origin: String,
    target_id: String,
    stream_epoch: u64,
    quality: Arc<Mutex<Quality>>,
    jpeg_seq: Arc<AtomicU64>,
    cancel: CancellationToken,
}

enum WindowLookup {
    Match(WindowTarget),
    Offscreen,
    Unavailable,
}

struct ParsedTargetEvent {
    stream_key: String,
    stream_epoch: u64,
    event: PublisherEvent,
}

fn parse_sync_computer_targets_args(
    raw: &Value,
) -> std::result::Result<(String, HashMap<String, SyncedComputerTargetMeta>), BridgeError> {
    let obj = raw.as_object().ok_or(BridgeError::InvalidArgs)?;
    let connection_id = obj
        .get("connectionId")
        .and_then(Value::as_str)
        .filter(|s| is_valid_connection_id(s))
        .ok_or(BridgeError::InvalidArgs)?
        .to_owned();
    let arr = obj
        .get("targets")
        .and_then(Value::as_array)
        .ok_or(BridgeError::InvalidArgs)?;
    if arr.len() > MAX_SYNCED_COMPUTER_TARGETS {
        return Err(BridgeError::InvalidArgs);
    }
    let mut targets = HashMap::with_capacity(arr.len());
    let mut seen = HashSet::with_capacity(arr.len());
    for item in arr {
        let item_obj = item.as_object().ok_or(BridgeError::InvalidArgs)?;
        let target_id = item_obj
            .get("targetId")
            .and_then(Value::as_str)
            .filter(|s| is_valid_target_id(s))
            .ok_or(BridgeError::InvalidArgs)?;
        if !seen.insert(target_id.to_owned()) {
            return Err(BridgeError::InvalidArgs);
        }
        let has_track = item_obj
            .get("hasTrack")
            .and_then(Value::as_bool)
            .ok_or(BridgeError::InvalidArgs)?;
        let offscreen = item_obj
            .get("offscreen")
            .and_then(Value::as_bool)
            .ok_or(BridgeError::InvalidArgs)?;
        let minimized = match item_obj.get("minimized") {
            None => false,
            Some(v) => v.as_bool().ok_or(BridgeError::InvalidArgs)?,
        };
        targets.insert(
            target_id.to_owned(),
            SyncedComputerTargetMeta {
                has_track,
                offscreen,
                minimized,
            },
        );
    }
    Ok((connection_id, targets))
}

fn parse_report_target_event_args(raw: &Value) -> std::result::Result<ParsedTargetEvent, BridgeError> {
    let obj = raw.as_object().ok_or(BridgeError::InvalidArgs)?;
    let stream_key = obj
        .get("streamKey")
        .and_then(Value::as_str)
        .filter(|s| is_valid_stream_key(s))
        .ok_or(BridgeError::InvalidArgs)?
        .to_owned();
    let stream_epoch = obj
        .get("streamEpoch")
        .and_then(Value::as_u64)
        .filter(|&n| n <= 9_007_199_254_740_991)
        .ok_or(BridgeError::InvalidArgs)?;
    let kind = obj
        .get("event")
        .and_then(Value::as_str)
        .ok_or(BridgeError::InvalidArgs)?;
    let event = match kind {
        "keyframe-emitted" => PublisherEvent::KeyframeEmitted,
        "capture-unavailable" => {
            let reason = match obj.get("reason").and_then(Value::as_str) {
                Some("capture-unavailable") => FallbackReason::CaptureUnavailable,
                Some("offscreen-capture") => FallbackReason::OffscreenCapture,
                _ => return Err(BridgeError::InvalidArgs),
            };
            PublisherEvent::CaptureUnavailable(reason)
        }
        "encoder-failed" => {
            let codec = obj
                .get("codec")
                .and_then(Value::as_str)
                .and_then(VideoCodec::from_str)
                .ok_or(BridgeError::InvalidArgs)?;
            let reason = match obj.get("reason").and_then(Value::as_str) {
                Some("encoder-init-failed") => FallbackReason::EncoderInitFailed,
                Some("encoder-error") => FallbackReason::EncoderError,
                _ => return Err(BridgeError::InvalidArgs),
            };
            PublisherEvent::EncoderFailed { codec, reason }
        }
        _ => return Err(BridgeError::InvalidArgs),
    };
    Ok(ParsedTargetEvent {
        stream_key,
        stream_epoch,
        event,
    })
}

fn resolve_connection_id_for_console(
    connections: &[crate::core::types::ConnectionInfo],
    console_key: &str,
    origin: &str,
) -> String {
    if let Some(found) = connections.iter().find(|c| {
        c.managed_key.as_deref() == Some(console_key) || c.origin.as_deref() == Some(origin)
    }) {
        return found.id.clone();
    }
    "home".to_owned()
}

fn make_stream_key(connection_id: &str, target_id: &str, seq: u64) -> String {
    let candidate = format!("{connection_id}:computer-use:{target_id}");
    if is_valid_stream_key(&candidate) {
        candidate
    } else {
        format!("stream-{seq}")
    }
}

fn is_loopback_console_origin(origin: &str) -> bool {
    let Ok(parsed) = Url::parse(origin) else {
        return false;
    };
    if parsed.scheme() != "http"
        || parsed.port().is_none()
        || parsed.path() != "/"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    if !matches!(host, "127.0.0.1" | "[::1]") {
        return false;
    }
    let canonical = format!("http://{host}:{}", parsed.port().unwrap());
    canonical == origin
}

fn parse_loopback_host_port(origin: &str) -> Option<(String, u16, String)> {
    if !is_loopback_console_origin(origin) {
        return None;
    }
    let parsed = Url::parse(origin).ok()?;
    let host = parsed.host_str()?;
    let port = parsed.port()?;
    let connect_host = host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host)
        .to_owned();
    Some((connect_host, port, format!("{host}:{port}")))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;
    use crate::core::{bridge::binary, types::ConnectionInfo, BoxFuture};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
        sync::watch,
    };
    use tokio_tungstenite::accept_hdr_async;

    struct StubConnections {
        list: Vec<ConnectionInfo>,
    }

    impl ports::Connections for StubConnections {
        fn sync_managed_targets(&self, _: Vec<crate::core::types::ManagedTarget>) -> Vec<(String, String)> { vec![] }
        fn list(&self) -> Vec<ConnectionInfo> {
            self.list.clone()
        }
        fn home_id(&self) -> Option<String> {
            Some("home".into())
        }
        fn bootstrap(&self) -> Value {
            json!({})
        }
        fn home_ready(&self, _origin: String, _reason: &'static str) {}
        fn cancel(&self, _connection_id: &str) {}
        fn external_link(&self, _link: String) {}
        fn fetch(
            &self,
            _connection_id: String,
            _request: http::Request<Bytes>,
        ) -> BoxFuture<Result<http::Response<Bytes>>> {
            Box::pin(async { Err("unused".into()) })
        }
        fn publish_shell_home(&self, _connection: ManagedConnection) -> BoxFuture<&'static str> {
            Box::pin(async { "accepted" })
        }
        fn shutdown(&self) -> BoxFuture<()> {
            Box::pin(async {})
        }
    }

    /// Temporary black-frame `CaptureSession` generator used ONLY inside tests.
    fn black_frame_capture_opener(drop_flag: Arc<AtomicBool>) -> CaptureOpener {
        Arc::new(move |_target, options| {
            let width = options.max_width.clamp(16, 320) & !1;
            let height = options.max_height.clamp(16, 180) & !1;
            let stride = width * 4;
            let mut buf = vec![0u8; (stride * height) as usize];
            for px in buf.chunks_exact_mut(4) {
                px[3] = 255; // opaque black BGRA
            }
            let bgra = Bytes::from(buf);
            let initial = Arc::new(Frame {
                width,
                height,
                stride,
                timestamp_us: 1_000,
                bgra: bgra.clone(),
            });
            let (tx, rx) = watch::channel(Some(initial));
            let cancel = CancellationToken::new();
            let task_cancel = cancel.clone();
            let interval_ms = (1_000 / u64::from(options.fps.max(1))).max(15);
            tokio::spawn(async move {
                let mut tick = 2u64;
                loop {
                    tokio::select! {
                        biased;
                        _ = task_cancel.cancelled() => break,
                        _ = tokio::time::sleep(Duration::from_millis(interval_ms)) => {
                            let f = Arc::new(Frame {
                                width,
                                height,
                                stride,
                                timestamp_us: tick * 33_333,
                                bgra: bgra.clone(),
                            });
                            tick += 1;
                            if tx.send(Some(f)).is_err() {
                                break;
                            }
                        }
                    }
                }
            });
            let flag = Arc::clone(&drop_flag);
            Ok(CaptureStream::from_test(rx, move || {
                cancel.cancel();
                flag.store(true, Ordering::SeqCst);
            }))
        })
    }

    /// Minimal HTTP+WS test server serving `/api/v1/desktop/computer-capture` and
    /// `/api/v1/desktop/remote-stream/ws`, forwarding received packets to a channel.
    async fn spawn_mock_console_hub(
        expected_token: &'static str,
        expected_owner: &'static str,
        target_id: &'static str,
    ) -> (
        String,
        mpsc::UnboundedSender<Value>,
        mpsc::UnboundedReceiver<DecodedPacket>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let origin = format!("http://127.0.0.1:{}", addr.port());

        let (hub_send_tx, hub_send_rx) = mpsc::unbounded_channel::<Value>();
        let (hub_recv_tx, hub_recv_rx) = mpsc::unbounded_channel::<DecodedPacket>();

        let hub_send_rx = Arc::new(tokio::sync::Mutex::new(Some(hub_send_rx)));
        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut peek = [0u8; 512];
                let n = stream.peek(&mut peek).await.unwrap_or(0);
                let head = String::from_utf8_lossy(&peek[..n]);
                if head.starts_with("GET /api/v1/desktop/computer-capture") {
                    let mut req_buf = [0u8; 2048];
                    let _ = stream.read(&mut req_buf).await;
                    let body = json!({
                        "targets": [{
                            "id": target_id,
                            "pid": 4242,
                            "windowId": 9001,
                            "processStartedAt": 1_700_000_000_000u64,
                            "title": "Test Target",
                            "offscreen": false
                        }]
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                    continue;
                }
                if head.starts_with("GET /api/v1/desktop/remote-stream/ws") {
                    let rx_holder = Arc::clone(&hub_send_rx);
                    let recv_tx = hub_recv_tx.clone();
                    tokio::spawn(async move {
                        let ws = accept_hdr_async(
                            stream,
                            |req: &http::Request<()>, resp: http::Response<()>| {
                                let auth = req
                                    .headers()
                                    .get(http::header::AUTHORIZATION)
                                    .and_then(|v| v.to_str().ok());
                                let owner = req
                                    .headers()
                                    .get(OWNER_HEADER)
                                    .and_then(|v| v.to_str().ok());
                                assert_eq!(auth, Some(format!("Bearer {expected_token}")).as_deref());
                                assert_eq!(owner, Some(expected_owner));
                                Ok(resp)
                            },
                        )
                        .await
                        .expect("accept publisher ws");

                        let (mut ws_w, mut ws_r) = ws.split();
                        let maybe_rx = rx_holder.lock().await.take();
                        if let Some(mut send_rx) = maybe_rx {
                            tokio::spawn(async move {
                                while let Some(ctrl_val) = send_rx.recv().await {
                                    let pkt = wire::encode_control_packet(&ctrl_val).unwrap();
                                    if ws_w.send(Message::Binary(Bytes::from(pkt))).await.is_err() {
                                        break;
                                    }
                                }
                            });
                        }
                        while let Some(Ok(Message::Binary(bin))) = ws_r.next().await {
                            if let Ok(decoded) = decode_packet(&bin) {
                                let _ = recv_tx.send(decoded);
                            }
                        }
                    });
                }
            }
        });

        (origin, hub_send_tx, hub_recv_rx)
    }

    #[tokio::test]
    async fn headless_jpeg_fallback_delivers_black_frames_from_stub_capture() {
        let (origin, hub_send_tx, mut hub_recv_rx) =
            spawn_mock_console_hub("tok-1", "owner-1", "obj-cu-1").await;

        let tmp = std::env::temp_dir().join(format!("fleet-pub-test-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&tmp);
        let log = Logger::new(&tmp);
        let bridge = Arc::new(Bridge::new(log.clone()));
        let conns: Arc<dyn ports::Connections> = Arc::new(StubConnections {
            list: vec![ConnectionInfo {
                id: "home".into(),
                label: "Home".into(),
                origin: Some(origin.clone()),
                managed_key: Some("home".into()),
                requires_join: false,
                approved: true,
                closed: false,
            }],
        });
        let dropped = Arc::new(AtomicBool::new(false));
        let publisher = RemoteStreamPublisher::new(
            bridge,
            conns,
            log,
            black_frame_capture_opener(Arc::clone(&dropped)),
            Duration::from_millis(50),
        )
        .unwrap();

        publisher.sync_managed_connections(vec![ManagedConnection {
            key: "home".into(),
            origin,
            token: "tok-1".into(),
            owner_id: "owner-1".into(),
            access_path: "local".into(),
        }]);

        // 1. Publisher sends `hello` (jpeg-only after 50ms probe grace).
        let hello = tokio::time::timeout(Duration::from_secs(3), hub_recv_rx.recv())
            .await
            .expect("hello timeout")
            .expect("hello packet");
        match hello {
            DecodedPacket::Control(v) => {
                assert_eq!(v["type"], "hello");
                assert_eq!(v["capabilities"]["jpeg"], true);
            }
            other => panic!("expected hello control, got {other:?}"),
        }

        // 2. Hub replies hello-ack + target-demand for computer-use target.
        hub_send_tx
            .send(json!({
                "type": "hello-ack",
                "version": 1,
                "capabilities": { "codecs": ["h264", "vp9"], "jpeg": true }
            }))
            .unwrap();
        hub_send_tx
            .send(json!({
                "type": "target-demand",
                "channel": "computer-use",
                "targetId": "obj-cu-1",
                "viewerCount": 1,
                "mode": "jpeg",
                "quality": "low",
                "keyframeRequestSeq": 1
            }))
            .unwrap();

        // 3. Publisher sends stream-state(fallback) and then valid JPEG frames from stub capture!
        let mut saw_state = false;
        let mut saw_jpeg = false;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && (!saw_state || !saw_jpeg) {
            let pkt = tokio::time::timeout(Duration::from_secs(2), hub_recv_rx.recv())
                .await
                .expect("packet timeout")
                .expect("packet");
            match pkt {
                DecodedPacket::Control(v) if v["type"] == "stream-state" => {
                    assert_eq!(v["status"], "fallback");
                    assert_eq!(v["mode"], "jpeg");
                    saw_state = true;
                }
                DecodedPacket::Jpeg(h) => {
                    assert_eq!(h.target_id, "obj-cu-1");
                    assert_eq!(h.stream_epoch, 1);
                    assert!(h.width >= 16 && h.height >= 16);
                    saw_jpeg = true;
                }
                _ => {}
            }
        }
        assert!(saw_state, "expected stream-state(fallback)");
        assert!(saw_jpeg, "expected JPEG frame from black-frame capture stub");

        // 4. Viewer count drops to 0 -> CaptureSession must be dropped cleanly.
        hub_send_tx
            .send(json!({
                "type": "target-demand",
                "channel": "computer-use",
                "targetId": "obj-cu-1",
                "viewerCount": 0,
                "mode": "jpeg",
                "quality": "low",
                "keyframeRequestSeq": 1
            }))
            .unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(dropped.load(Ordering::SeqCst), "CaptureSession must drop on viewerCount=0");

        publisher.dispose();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn renderer_raw_frame_lane_and_packet_validation() {
        let (origin, hub_send_tx, mut hub_recv_rx) =
            spawn_mock_console_hub("tok-2", "owner-2", "obj-cu-2").await;

        let tmp = std::env::temp_dir().join(format!("fleet-pub-test-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&tmp);
        let log = Logger::new(&tmp);
        let bridge = Arc::new(Bridge::new(log.clone()));
        let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<Value>();
        let emit_sink: EmitFn = Arc::new(move |topic, payload| {
            let _ = ev_tx.send(json!({ "topic": topic, "payload": payload }));
        });

        let conns: Arc<dyn ports::Connections> = Arc::new(StubConnections {
            list: vec![ConnectionInfo {
                id: "home".into(),
                label: "Home".into(),
                origin: Some(origin.clone()),
                managed_key: Some("home".into()),
                requires_join: false,
                approved: true,
                closed: false,
            }],
        });
        let dropped = Arc::new(AtomicBool::new(false));
        let publisher = RemoteStreamPublisher::with_emit(
            Arc::clone(&bridge),
            emit_sink,
            conns,
            log,
            black_frame_capture_opener(Arc::clone(&dropped)),
            Duration::from_millis(500),
        )
        .unwrap();
        publisher.register_bridge_handlers();

        // Renderer reports H264 capability.
        publisher.report_capabilities(Capabilities {
            codecs: vec![VideoCodec::H264],
            jpeg: true,
            max_width: Some(1920),
            max_height: Some(1080),
        });

        publisher.sync_managed_connections(vec![ManagedConnection {
            key: "home".into(),
            origin,
            token: "tok-2".into(),
            owner_id: "owner-2".into(),
            access_path: "local".into(),
        }]);

        let hello = tokio::time::timeout(Duration::from_secs(3), hub_recv_rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(hello, DecodedPacket::Control(ref v) if v["capabilities"]["codecs"][0] == "h264"));

        hub_send_tx
            .send(json!({
                "type": "target-demand",
                "channel": "computer-use",
                "targetId": "obj-cu-2",
                "viewerCount": 1,
                "mode": "h264",
                "quality": "balanced",
                "keyframeRequestSeq": 1
            }))
            .unwrap();

        // Expect `streamSender.command` (`start-video`) AND `streamSender.frame` with `/__frame/<id>`.
        let mut stream_key = String::new();
        let mut frame_url = String::new();
        let mut frame_seq = 0u64;
        let deadline = Instant::now() + Duration::from_secs(4);
        while Instant::now() < deadline && (stream_key.is_empty() || frame_url.is_empty()) {
            let ev = tokio::time::timeout(Duration::from_secs(2), ev_rx.recv())
                .await
                .unwrap()
                .unwrap();
            if ev["topic"] == "streamSender.command" && ev["payload"]["op"] == "start-video" {
                stream_key = ev["payload"]["streamKey"].as_str().unwrap().to_owned();
            } else if ev["topic"] == "streamSender.frame" {
                frame_url = ev["payload"]["frameUrl"].as_str().unwrap().to_owned();
                frame_seq = ev["payload"]["frameSeq"].as_u64().unwrap();
            }
        }
        assert!(!stream_key.is_empty(), "expected start-video command");
        assert!(frame_url.starts_with("/__frame/"), "expected /__frame/<id>, got {frame_url}");

        // Verify frame bytes can be taken once from `media::frames::take` by main document.
        let frame_id = frame_url.strip_prefix("/__frame/").unwrap();
        let raw_bytes = frames::take(frame_id, MAIN_LABEL).expect("frame bytes present in frames store");
        assert_eq!(raw_bytes.len(), 320 * 180 * 4);
        assert!(frames::take(frame_id, MAIN_LABEL).is_none(), "single-use frame must be removed after take");

        // Ack frame releases 1-in-flight credit.
        publisher.ack_frame(&stream_key, 1, frame_seq);

        // Spoofed control packet via `sendPacket` MUST be rejected.
        let spoofed_ctrl = wire::encode_control_packet(&json!({
            "type": "stream-state",
            "channel": "computer-use",
            "targetId": "obj-cu-2",
            "streamEpoch": 1,
            "mode": "h264",
            "status": "ended"
        }))
        .unwrap();
        assert!(!publisher.send_renderer_packet(&stream_key, spoofed_ctrl));

        // Valid H264 keyframe video-chunk via `sendPacket` is forwarded over uplink WS!
        let vc_header = serde_json::to_vec(&json!({
            "channel": "computer-use",
            "targetId": "obj-cu-2",
            "streamEpoch": 1,
            "seq": 1,
            "codec": "h264",
            "chunkType": "key",
            "timestampUs": 1000,
            "capturedAtMs": now_ms(),
            "width": 320,
            "height": 180
        }))
        .unwrap();
        let mut vc_pkt = Vec::new();
        vc_pkt.extend_from_slice(&wire::WIRE_MAGIC);
        vc_pkt.push(wire::PROTOCOL_VERSION);
        vc_pkt.push(wire::KIND_VIDEO_CHUNK);
        vc_pkt.push(wire::FLAG_KEYFRAME);
        vc_pkt.push(0);
        vc_pkt.extend_from_slice(&(vc_header.len() as u32).to_be_bytes());
        vc_pkt.extend_from_slice(&4u32.to_be_bytes());
        vc_pkt.extend_from_slice(&vc_header);
        vc_pkt.extend_from_slice(&[0x00, 0x00, 0x00, 0x01]);
        let _ = binary(&vc_pkt); // exercise helper
        assert!(publisher.send_renderer_packet(&stream_key, vc_pkt));

        // Drain stream-state(live) then observe forwarded video-chunk at hub.
        let mut saw_vc = false;
        for _ in 0..4 {
            let pkt = tokio::time::timeout(Duration::from_secs(2), hub_recv_rx.recv())
                .await
                .unwrap()
                .unwrap();
            if matches!(pkt, DecodedPacket::VideoChunk(ref h) if h.target_id == "obj-cu-2" && h.seq == 1) {
                saw_vc = true;
                break;
            }
        }
        assert!(saw_vc, "expected forwarded video-chunk at hub");

        publisher.dispose();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn renderer_reload_restarts_active_stream_with_new_epoch() {
        let (origin, hub_send_tx, mut hub_recv_rx) =
            spawn_mock_console_hub("tok-reload", "owner-reload", "obj-reload").await;

        let tmp = std::env::temp_dir().join(format!("fleet-pub-reload-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&tmp);
        let log = Logger::new(&tmp);
        let bridge = Arc::new(Bridge::new(log.clone()));
        let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<Value>();
        let emit_sink: EmitFn = Arc::new(move |topic, payload| {
            let _ = ev_tx.send(json!({ "topic": topic, "payload": payload }));
        });
        let conns: Arc<dyn ports::Connections> = Arc::new(StubConnections {
            list: vec![ConnectionInfo {
                id: "home".into(),
                label: "Home".into(),
                origin: Some(origin.clone()),
                managed_key: Some("home".into()),
                requires_join: false,
                approved: true,
                closed: false,
            }],
        });
        let dropped = Arc::new(AtomicBool::new(false));
        let publisher = RemoteStreamPublisher::with_emit(
            Arc::clone(&bridge),
            emit_sink,
            conns,
            log,
            black_frame_capture_opener(Arc::clone(&dropped)),
            Duration::from_millis(500),
        )
        .unwrap();

        let h264_caps = Capabilities {
            codecs: vec![VideoCodec::H264],
            jpeg: true,
            max_width: Some(1920),
            max_height: Some(1080),
        };
        publisher.report_capabilities(h264_caps.clone());
        publisher.sync_managed_connections(vec![ManagedConnection {
            key: "home".into(),
            origin,
            token: "tok-reload".into(),
            owner_id: "owner-reload".into(),
            access_path: "local".into(),
        }]);

        let _ = tokio::time::timeout(Duration::from_secs(3), hub_recv_rx.recv())
            .await
            .unwrap()
            .unwrap();

        hub_send_tx
            .send(json!({
                "type": "target-demand",
                "channel": "computer-use",
                "targetId": "obj-reload",
                "viewerCount": 1,
                "mode": "h264",
                "quality": "balanced",
                "keyframeRequestSeq": 1
            }))
            .unwrap();

        // Wait for epoch 1 start-video AND first raw frame so CaptureSession is genuinely active.
        let mut stream_key = String::new();
        let mut saw_frame_v1 = false;
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline && (stream_key.is_empty() || !saw_frame_v1) {
            let ev = tokio::time::timeout(Duration::from_secs(2), ev_rx.recv())
                .await
                .unwrap()
                .unwrap();
            if ev["topic"] == "streamSender.command"
                && ev["payload"]["op"] == "start-video"
                && ev["payload"]["streamEpoch"] == 1
            {
                stream_key = ev["payload"]["streamKey"].as_str().unwrap().to_owned();
            } else if ev["topic"] == "streamSender.frame" && ev["payload"]["streamEpoch"] == 1 {
                saw_frame_v1 = true;
            }
        }
        assert!(!stream_key.is_empty());
        assert!(saw_frame_v1);

        // Simulate Cmd+R reload: DocumentGone("main") followed shortly by reportCapabilities from new renderer.
        publisher.handle_main_document_gone();
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(dropped.load(Ordering::SeqCst), "old capture must stop on DocumentGone");
        while ev_rx.try_recv().is_ok() {}
        while hub_recv_rx.try_recv().is_ok() {}

        publisher.report_capabilities(h264_caps);

        // New renderer MUST receive start-video with bumped streamEpoch=2 AND a fresh /__frame/<id>.
        let mut saw_start_v2 = false;
        let mut saw_frame_v2 = false;
        let deadline = Instant::now() + Duration::from_secs(4);
        while Instant::now() < deadline && (!saw_start_v2 || !saw_frame_v2) {
            let ev = tokio::time::timeout(Duration::from_secs(2), ev_rx.recv())
                .await
                .unwrap()
                .unwrap();
            if ev["topic"] == "streamSender.command"
                && ev["payload"]["op"] == "start-video"
                && ev["payload"]["streamEpoch"] == 2
            {
                saw_start_v2 = true;
            } else if ev["topic"] == "streamSender.frame"
                && ev["payload"]["streamEpoch"] == 2
                && ev["payload"]["frameUrl"].as_str().is_some_and(|u| u.starts_with("/__frame/"))
            {
                saw_frame_v2 = true;
            }
        }
        assert!(saw_start_v2, "expected start-video epoch=2 after reload");
        assert!(saw_frame_v2, "expected /__frame/<id> epoch=2 after reload");

        // Hub MUST receive stream-state(live, epoch=2) so attached viewers reset seq without reconnecting.
        let mut saw_state_v2 = false;
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline && !saw_state_v2 {
            let pkt = tokio::time::timeout(Duration::from_secs(2), hub_recv_rx.recv())
                .await
                .unwrap()
                .unwrap();
            if matches!(
                pkt,
                DecodedPacket::Control(ref v)
                    if v["type"] == "stream-state"
                        && v["status"] == "live"
                        && v["mode"] == "h264"
                        && v["streamEpoch"] == 2
            ) {
                saw_state_v2 = true;
            }
        }
        assert!(saw_state_v2, "expected stream-state(live, epoch=2) at hub");

        // New renderer keyframe at epoch=2 is accepted and forwarded; stale epoch=1 is rejected.
        let make_key_pkt = |epoch: u64| {
            let h = serde_json::to_vec(&json!({
                "channel": "computer-use",
                "targetId": "obj-reload",
                "streamEpoch": epoch,
                "seq": 1,
                "codec": "h264",
                "chunkType": "key",
                "timestampUs": 1000,
                "capturedAtMs": now_ms(),
                "width": 320,
                "height": 180
            }))
            .unwrap();
            let mut pkt = Vec::new();
            pkt.extend_from_slice(&wire::WIRE_MAGIC);
            pkt.push(wire::PROTOCOL_VERSION);
            pkt.push(wire::KIND_VIDEO_CHUNK);
            pkt.push(wire::FLAG_KEYFRAME);
            pkt.push(0);
            pkt.extend_from_slice(&(h.len() as u32).to_be_bytes());
            pkt.extend_from_slice(&4u32.to_be_bytes());
            pkt.extend_from_slice(&h);
            pkt.extend_from_slice(&[0x00, 0x00, 0x00, 0x01]);
            pkt
        };
        assert!(!publisher.send_renderer_packet(&stream_key, make_key_pkt(1)));
        assert!(publisher.send_renderer_packet(&stream_key, make_key_pkt(2)));

        let mut saw_vc_v2 = false;
        for _ in 0..4 {
            let pkt = tokio::time::timeout(Duration::from_secs(2), hub_recv_rx.recv())
                .await
                .unwrap()
                .unwrap();
            if matches!(pkt, DecodedPacket::VideoChunk(ref h) if h.stream_epoch == 2 && h.seq == 1) {
                saw_vc_v2 = true;
                break;
            }
        }
        assert!(saw_vc_v2, "expected epoch=2 keyframe forwarded to hub");

        publisher.dispose();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn absent_renderer_falls_back_to_jpeg_and_restores_video_on_revival() {
        let (origin, hub_send_tx, mut hub_recv_rx) =
            spawn_mock_console_hub("tok-crash", "owner-crash", "obj-crash").await;

        let tmp = std::env::temp_dir().join(format!("fleet-pub-crash-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&tmp);
        let log = Logger::new(&tmp);
        let bridge = Arc::new(Bridge::new(log.clone()));
        let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<Value>();
        let emit_sink: EmitFn = Arc::new(move |topic, payload| {
            let _ = ev_tx.send(json!({ "topic": topic, "payload": payload }));
        });
        let conns: Arc<dyn ports::Connections> = Arc::new(StubConnections {
            list: vec![ConnectionInfo {
                id: "home".into(),
                label: "Home".into(),
                origin: Some(origin.clone()),
                managed_key: Some("home".into()),
                requires_join: false,
                approved: true,
                closed: false,
            }],
        });
        let dropped = Arc::new(AtomicBool::new(false));
        let publisher = RemoteStreamPublisher::with_emit(
            Arc::clone(&bridge),
            emit_sink,
            conns,
            log,
            black_frame_capture_opener(Arc::clone(&dropped)),
            Duration::from_millis(80),
        )
        .unwrap();

        let h264_caps = Capabilities {
            codecs: vec![VideoCodec::H264],
            jpeg: true,
            max_width: None,
            max_height: None,
        };
        publisher.report_capabilities(h264_caps.clone());
        publisher.sync_managed_connections(vec![ManagedConnection {
            key: "home".into(),
            origin,
            token: "tok-crash".into(),
            owner_id: "owner-crash".into(),
            access_path: "local".into(),
        }]);
        let _ = tokio::time::timeout(Duration::from_secs(3), hub_recv_rx.recv())
            .await
            .unwrap()
            .unwrap();

        hub_send_tx
            .send(json!({
                "type": "target-demand",
                "channel": "computer-use",
                "targetId": "obj-crash",
                "viewerCount": 1,
                "mode": "h264",
                "quality": "low",
                "keyframeRequestSeq": 1
            }))
            .unwrap();
        // Wait for epoch 1 live state.
        let _ = tokio::time::timeout(Duration::from_secs(3), hub_recv_rx.recv())
            .await
            .unwrap()
            .unwrap();

        // Renderer dies and stays gone past capability_wait (80ms) -> DirectJpeg fallback at epoch 2.
        publisher.handle_main_document_gone();
        let mut saw_fallback_jpeg = false;
        let deadline = Instant::now() + Duration::from_secs(4);
        while Instant::now() < deadline && !saw_fallback_jpeg {
            let pkt = tokio::time::timeout(Duration::from_secs(2), hub_recv_rx.recv())
                .await
                .unwrap()
                .unwrap();
            if matches!(pkt, DecodedPacket::Jpeg(ref h) if h.target_id == "obj-crash" && h.stream_epoch == 2) {
                saw_fallback_jpeg = true;
            }
        }
        assert!(saw_fallback_jpeg, "expected DirectJpeg fallback frames while renderer is dead");

        // Renderer later revives and reports H264 -> restores Live H264 at epoch 3!
        while ev_rx.try_recv().is_ok() {}
        publisher.report_capabilities(h264_caps);
        let mut saw_restored_video = false;
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline && !saw_restored_video {
            let ev = tokio::time::timeout(Duration::from_secs(2), ev_rx.recv())
                .await
                .unwrap()
                .unwrap();
            if ev["topic"] == "streamSender.command"
                && ev["payload"]["op"] == "start-video"
                && ev["payload"]["streamEpoch"] == 3
            {
                saw_restored_video = true;
            }
        }
        assert!(saw_restored_video, "expected Live H264 restored at epoch=3 when renderer revives");

        publisher.dispose();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn console_restart_under_same_key_does_not_clobber_new_uplink() {
        let (origin1, _tx1, mut rx1) =
            spawn_mock_console_hub("tok-c1", "owner-c1", "obj-c").await;
        let (origin2, tx2, mut rx2) =
            spawn_mock_console_hub("tok-c2", "owner-c2", "obj-c").await;

        let tmp = std::env::temp_dir().join(format!("fleet-pub-restart-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&tmp);
        let log = Logger::new(&tmp);
        let bridge = Arc::new(Bridge::new(log.clone()));
        let conns: Arc<dyn ports::Connections> = Arc::new(StubConnections { list: vec![] });
        let dropped = Arc::new(AtomicBool::new(false));
        let publisher = RemoteStreamPublisher::new(
            bridge,
            conns,
            log,
            black_frame_capture_opener(Arc::clone(&dropped)),
            Duration::from_millis(50),
        )
        .unwrap();

        publisher.sync_managed_connections(vec![ManagedConnection {
            key: "home".into(),
            origin: origin1,
            token: "tok-c1".into(),
            owner_id: "owner-c1".into(),
            access_path: "local".into(),
        }]);
        let _ = tokio::time::timeout(Duration::from_secs(3), rx1.recv())
            .await
            .unwrap()
            .unwrap();

        // Console restarts under the SAME key "home" with a new origin/token.
        publisher.sync_managed_connections(vec![ManagedConnection {
            key: "home".into(),
            origin: origin2,
            token: "tok-c2".into(),
            owner_id: "owner-c2".into(),
            access_path: "local".into(),
        }]);
        let hello2 = tokio::time::timeout(Duration::from_secs(3), rx2.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(hello2, DecodedPacket::Control(ref v) if v["type"] == "hello"));

        // Allow old uplink task to finish unwinding, then verify Console #2 still streams cleanly.
        tokio::time::sleep(Duration::from_millis(100)).await;
        tx2.send(json!({
            "type": "target-demand",
            "channel": "computer-use",
            "targetId": "obj-c",
            "viewerCount": 1,
            "mode": "jpeg",
            "quality": "low",
            "keyframeRequestSeq": 1
        }))
        .unwrap();

        let mut saw_jpeg = false;
        let deadline = Instant::now() + Duration::from_secs(4);
        while Instant::now() < deadline && !saw_jpeg {
            let pkt = tokio::time::timeout(Duration::from_secs(2), rx2.recv())
                .await
                .unwrap()
                .unwrap();
            if matches!(pkt, DecodedPacket::Jpeg(ref h) if h.target_id == "obj-c") {
                saw_jpeg = true;
            }
        }
        assert!(saw_jpeg, "restarted Console #2 must deliver frames without being clobbered by old uplink");

        publisher.dispose();
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
