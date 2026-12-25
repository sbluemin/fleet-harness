//! Binary WebSocket wire framing (`FRS1`) and contract types for remote streaming.
//!
//! Matches `runtime/fleet-protocol/foundation/remote-stream/{contract,wire}.ts`.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub const PROTOCOL_VERSION: u8 = 1;
pub const WIRE_MAGIC: [u8; 4] = *b"FRS1";
pub const ENVELOPE_HEADER_BYTES: usize = 16;
pub const MAX_HEADER_BYTES: usize = 8 * 1024;
pub const MAX_DECODER_DESCRIPTION_BYTES: usize = 64 * 1024;
pub const MAX_MEDIA_PAYLOAD_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_PACKET_BYTES: usize =
    ENVELOPE_HEADER_BYTES + MAX_HEADER_BYTES + MAX_MEDIA_PAYLOAD_BYTES;

pub const MAX_TARGET_ID_LEN: usize = 128;
pub const MAX_STREAM_KEY_LEN: usize = 128;
pub const MAX_CONNECTION_ID_LEN: usize = 64;
pub const MAX_DIMENSION: u32 = 16_384;
pub const MAX_CODEC_STRING_LEN: usize = 64;
pub const MAX_ERROR_DETAIL_LEN: usize = 512;
pub const MAX_VIEWER_COUNT: u32 = 1024;
pub const MAX_SYNCED_COMPUTER_TARGETS: usize = 32;

pub const KIND_CONTROL: u8 = 1;
pub const KIND_DECODER_CONFIG: u8 = 2;
pub const KIND_VIDEO_CHUNK: u8 = 3;
pub const KIND_JPEG: u8 = 4;

pub const FLAG_KEYFRAME: u8 = 0x01;

pub const PUBLISHER_WS_PATH: &str = "/api/v1/desktop/remote-stream/ws";
pub const COMPUTER_CAPTURE_PATH: &str = "/api/v1/desktop/computer-capture";
pub const COMPUTER_PREVIEW_STILL_PATH: &str = "/api/v1/desktop/computer-preview/still";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Channel {
    #[serde(rename = "browser")]
    Browser,
    #[serde(rename = "computer-use")]
    ComputerUse,
}

impl Channel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Browser => "browser",
            Self::ComputerUse => "computer-use",
        }
    }

    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "browser" => Some(Self::Browser),
            "computer-use" => Some(Self::ComputerUse),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum VideoCodec {
    #[serde(rename = "h264")]
    H264,
    #[serde(rename = "vp9")]
    Vp9,
}

impl VideoCodec {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::H264 => "h264",
            Self::Vp9 => "vp9",
        }
    }

    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "h264" => Some(Self::H264),
            "vp9" => Some(Self::Vp9),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum MediaMode {
    #[serde(rename = "h264")]
    H264,
    #[serde(rename = "vp9")]
    Vp9,
    #[serde(rename = "jpeg")]
    Jpeg,
}

impl MediaMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::H264 => "h264",
            Self::Vp9 => "vp9",
            Self::Jpeg => "jpeg",
        }
    }

    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "h264" => Some(Self::H264),
            "vp9" => Some(Self::Vp9),
            "jpeg" => Some(Self::Jpeg),
            _ => None,
        }
    }

    pub fn from_codec(codec: VideoCodec) -> Self {
        match codec {
            VideoCodec::H264 => Self::H264,
            VideoCodec::Vp9 => Self::Vp9,
        }
    }

    pub fn as_video_codec(self) -> Option<VideoCodec> {
        match self {
            Self::H264 => Some(VideoCodec::H264),
            Self::Vp9 => Some(VideoCodec::Vp9),
            Self::Jpeg => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Quality {
    Low,
    Balanced,
    High,
}

#[derive(Debug, Clone, Copy)]
pub struct QualityProfile {
    pub max_width: u32,
    pub max_height: u32,
    pub max_fps: u32,
    pub jpeg_quality: u8,
    pub jpeg_interval_ms: u64,
    pub viewer_capture_interval_ms: u64,
}

impl Quality {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Balanced => "balanced",
            Self::High => "high",
        }
    }

    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "low" => Some(Self::Low),
            "balanced" => Some(Self::Balanced),
            "high" => Some(Self::High),
            _ => None,
        }
    }

    pub fn profile(self) -> QualityProfile {
        match self {
            Self::Low => QualityProfile {
                max_width: 960,
                max_height: 1200,
                max_fps: 15,
                jpeg_quality: 50,
                jpeg_interval_ms: 100,
                viewer_capture_interval_ms: 66,
            },
            Self::Balanced => QualityProfile {
                max_width: 1280,
                max_height: 1600,
                max_fps: 30,
                jpeg_quality: 72,
                jpeg_interval_ms: 50,
                viewer_capture_interval_ms: 33,
            },
            Self::High => QualityProfile {
                max_width: 1920,
                max_height: 2400,
                max_fps: 30,
                jpeg_quality: 85,
                jpeg_interval_ms: 33,
                viewer_capture_interval_ms: 33,
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChunkType {
    Key,
    Delta,
}

impl ChunkType {
    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "key" => Some(Self::Key),
            "delta" => Some(Self::Delta),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum KeyframeReason {
    Subscribe,
    Resubscribe,
    DecoderRecovery,
    PacketLoss,
    Backpressure,
    QualityChange,
}

impl KeyframeReason {
    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "subscribe" => Some(Self::Subscribe),
            "resubscribe" => Some(Self::Resubscribe),
            "decoder-recovery" => Some(Self::DecoderRecovery),
            "packet-loss" => Some(Self::PacketLoss),
            "backpressure" => Some(Self::Backpressure),
            "quality-change" => Some(Self::QualityChange),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FallbackReason {
    WebcodecsUnsupported,
    CodecUnsupported,
    EncoderInitFailed,
    EncoderError,
    DecoderInitFailed,
    DecoderError,
    CaptureUnavailable,
    OffscreenCapture,
    ViewerFallback,
}

impl FallbackReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::WebcodecsUnsupported => "webcodecs-unsupported",
            Self::CodecUnsupported => "codec-unsupported",
            Self::EncoderInitFailed => "encoder-init-failed",
            Self::EncoderError => "encoder-error",
            Self::DecoderInitFailed => "decoder-init-failed",
            Self::DecoderError => "decoder-error",
            Self::CaptureUnavailable => "capture-unavailable",
            Self::OffscreenCapture => "offscreen-capture",
            Self::ViewerFallback => "viewer-fallback",
        }
    }

    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "webcodecs-unsupported" => Some(Self::WebcodecsUnsupported),
            "codec-unsupported" => Some(Self::CodecUnsupported),
            "encoder-init-failed" => Some(Self::EncoderInitFailed),
            "encoder-error" => Some(Self::EncoderError),
            "decoder-init-failed" => Some(Self::DecoderInitFailed),
            "decoder-error" => Some(Self::DecoderError),
            "capture-unavailable" => Some(Self::CaptureUnavailable),
            "offscreen-capture" => Some(Self::OffscreenCapture),
            "viewer-fallback" => Some(Self::ViewerFallback),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EndReason {
    TargetClosed,
    SendingDisabled,
    Unauthorized,
    PublisherDisconnected,
    Superseded,
}

impl EndReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TargetClosed => "target-closed",
            Self::SendingDisabled => "sending-disabled",
            Self::Unauthorized => "unauthorized",
            Self::PublisherDisconnected => "publisher-disconnected",
            Self::Superseded => "superseded",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TargetStatus {
    Starting,
    Live,
    Fallback,
    Paused,
    Ended,
}

impl TargetStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Starting => "starting",
            Self::Live => "live",
            Self::Fallback => "fallback",
            Self::Paused => "paused",
            Self::Ended => "ended",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Capabilities {
    pub codecs: Vec<VideoCodec>,
    pub jpeg: bool,
    pub max_width: Option<u32>,
    pub max_height: Option<u32>,
}

impl Capabilities {
    pub fn jpeg_only() -> Self {
        Self {
            codecs: Vec::new(),
            jpeg: true,
            max_width: None,
            max_height: None,
        }
    }

    pub fn to_json(&self) -> Value {
        let mut obj = Map::new();
        obj.insert(
            "codecs".into(),
            Value::Array(
                self.codecs
                    .iter()
                    .map(|c| Value::String(c.as_str().into()))
                    .collect(),
            ),
        );
        obj.insert("jpeg".into(), Value::Bool(self.jpeg));
        if let (Some(w), Some(h)) = (self.max_width, self.max_height) {
            obj.insert("maxWidth".into(), Value::from(w));
            obj.insert("maxHeight".into(), Value::from(h));
        }
        Value::Object(obj)
    }

    pub fn parse_strict(val: &Value) -> Option<Self> {
        let obj = val.as_object()?;
        for k in obj.keys() {
            if !matches!(k.as_str(), "codecs" | "jpeg" | "maxWidth" | "maxHeight") {
                return None;
            }
        }
        let codecs_arr = obj.get("codecs")?.as_array()?;
        if codecs_arr.len() > 2 {
            return None;
        }
        let mut codecs = Vec::with_capacity(codecs_arr.len());
        for item in codecs_arr {
            let codec = VideoCodec::from_str(item.as_str()?)?;
            if codecs.contains(&codec) {
                return None;
            }
            codecs.push(codec);
        }
        let jpeg = obj.get("jpeg")?.as_bool()?;
        let (max_width, max_height) = match (obj.get("maxWidth"), obj.get("maxHeight")) {
            (None, None) => (None, None),
            (Some(w), Some(h)) => (Some(parse_dimension(w)?), Some(parse_dimension(h)?)),
            _ => return None,
        };
        Some(Self {
            codecs,
            jpeg,
            max_width,
            max_height,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TargetDemandMessage {
    pub channel: Channel,
    pub target_id: String,
    pub viewer_count: u32,
    pub mode: MediaMode,
    pub quality: Quality,
    pub keyframe_request_seq: u64,
    pub fallback_reason: Option<FallbackReason>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequestKeyframeMessage {
    pub channel: Channel,
    pub target_id: String,
    pub reason: KeyframeReason,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamStateNotice {
    pub channel: Channel,
    pub target_id: String,
    pub stream_epoch: u64,
    pub mode: MediaMode,
    pub status: TargetStatus,
    pub reason: Option<String>,
}

impl StreamStateNotice {
    pub fn to_json(&self) -> Value {
        let mut obj = Map::new();
        obj.insert("type".into(), Value::String("stream-state".into()));
        obj.insert("channel".into(), Value::String(self.channel.as_str().into()));
        obj.insert("targetId".into(), Value::String(self.target_id.clone()));
        obj.insert("streamEpoch".into(), Value::from(self.stream_epoch));
        obj.insert("mode".into(), Value::String(self.mode.as_str().into()));
        obj.insert("status".into(), Value::String(self.status.as_str().into()));
        if let Some(ref reason) = self.reason {
            obj.insert("reason".into(), Value::String(reason.clone()));
        }
        Value::Object(obj)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HubToPublisherMessage {
    HelloAck {
        capabilities: Capabilities,
    },
    TargetDemand(TargetDemandMessage),
    RequestKeyframe(RequestKeyframeMessage),
    Error {
        code: String,
        channel: Option<Channel>,
        target_id: Option<String>,
        detail: Option<String>,
    },
}

#[derive(Debug, Clone)]
pub struct DecoderConfigHeader {
    pub channel: Channel,
    pub target_id: String,
    pub stream_epoch: u64,
    pub codec: VideoCodec,
}

#[derive(Debug, Clone)]
pub struct VideoChunkHeader {
    pub channel: Channel,
    pub target_id: String,
    pub stream_epoch: u64,
    #[allow(dead_code)]
    pub seq: u64,
    pub codec: VideoCodec,
    #[allow(dead_code)]
    pub chunk_type: ChunkType,
}

#[derive(Debug, Clone)]
pub struct JpegFrameHeader {
    pub channel: Channel,
    pub target_id: String,
    pub stream_epoch: u64,
    pub seq: u64,
    pub captured_at_ms: u64,
    pub width: u32,
    pub height: u32,
}

impl JpegFrameHeader {
    pub fn to_json(&self) -> Value {
        serde_json::json!({
            "channel": self.channel.as_str(),
            "targetId": self.target_id,
            "streamEpoch": self.stream_epoch,
            "seq": self.seq,
            "capturedAtMs": self.captured_at_ms,
            "width": self.width,
            "height": self.height,
        })
    }
}

#[derive(Debug, Clone)]
pub enum DecodedPacket {
    Control(Value),
    DecoderConfig(DecoderConfigHeader),
    VideoChunk(VideoChunkHeader),
    Jpeg(JpegFrameHeader),
}

pub fn is_valid_target_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= MAX_TARGET_ID_LEN
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
}

pub fn is_valid_stream_key(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= MAX_STREAM_KEY_LEN
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
}

pub fn is_valid_connection_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= MAX_CONNECTION_ID_LEN
        && s != "."
        && s != ".."
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn is_valid_codec_string(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= MAX_CODEC_STRING_LEN
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn parse_non_neg_u64(v: &Value) -> Option<u64> {
    v.as_u64().filter(|&n| n <= 9_007_199_254_740_991)
}

fn parse_pos_u64(v: &Value) -> Option<u64> {
    parse_non_neg_u64(v).filter(|&n| n >= 1)
}

fn parse_dimension(v: &Value) -> Option<u32> {
    let n = v.as_u64()?;
    if n >= 1 && n <= u64::from(MAX_DIMENSION) {
        Some(n as u32)
    } else {
        None
    }
}

fn check_optional_dim_pair(obj: &Map<String, Value>, w_key: &str, h_key: &str) -> bool {
    match (obj.get(w_key), obj.get(h_key)) {
        (None, None) => true,
        (Some(w), Some(h)) => parse_dimension(w).is_some() && parse_dimension(h).is_some(),
        _ => false,
    }
}

pub fn is_valid_jpeg_prefix(bytes: &[u8]) -> bool {
    bytes.len() >= 3 && bytes[0] == 0xff && bytes[1] == 0xd8 && bytes[2] == 0xff
}

/// Encode a `hello` control packet for the publisher WS.
pub fn encode_hello_packet(capabilities: &Capabilities) -> Result<Vec<u8>, &'static str> {
    let msg = serde_json::json!({
        "type": "hello",
        "version": PROTOCOL_VERSION,
        "capabilities": capabilities.to_json(),
    });
    encode_control_packet(&msg)
}

/// Encode a `stream-state` control packet for the publisher WS.
pub fn encode_stream_state_packet(notice: &StreamStateNotice) -> Result<Vec<u8>, &'static str> {
    encode_control_packet(&notice.to_json())
}

pub fn encode_control_packet(message: &Value) -> Result<Vec<u8>, &'static str> {
    if !message.is_object() {
        return Err("invalid_header");
    }
    let header_bytes = serde_json::to_vec(message).map_err(|_| "invalid_header")?;
    encode_frame(KIND_CONTROL, 0, &header_bytes, &[])
}

pub fn encode_jpeg_packet(header: &JpegFrameHeader, jpeg: &[u8]) -> Result<Vec<u8>, &'static str> {
    if !is_valid_target_id(&header.target_id)
        || header.seq == 0
        || header.width == 0
        || header.width > MAX_DIMENSION
        || header.height == 0
        || header.height > MAX_DIMENSION
    {
        return Err("invalid_header");
    }
    if jpeg.is_empty() {
        return Err("empty_payload");
    }
    if jpeg.len() > MAX_MEDIA_PAYLOAD_BYTES {
        return Err("payload_too_large");
    }
    if !is_valid_jpeg_prefix(jpeg) {
        return Err("invalid_jpeg");
    }
    let header_bytes = serde_json::to_vec(&header.to_json()).map_err(|_| "invalid_header")?;
    encode_frame(KIND_JPEG, 0, &header_bytes, jpeg)
}

fn encode_frame(
    kind: u8,
    flags: u8,
    header_bytes: &[u8],
    payload: &[u8],
) -> Result<Vec<u8>, &'static str> {
    if header_bytes.len() < 2 || header_bytes.len() > MAX_HEADER_BYTES {
        return Err("header_too_large");
    }
    let mut out = Vec::with_capacity(ENVELOPE_HEADER_BYTES + header_bytes.len() + payload.len());
    out.extend_from_slice(&WIRE_MAGIC);
    out.push(PROTOCOL_VERSION);
    out.push(kind);
    out.push(flags);
    out.push(0);
    out.extend_from_slice(&(header_bytes.len() as u32).to_be_bytes());
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(header_bytes);
    out.extend_from_slice(payload);
    Ok(out)
}

/// Strictly decode and validate an `FRS1` binary WebSocket frame.
pub fn decode_packet(bytes: &[u8]) -> Result<DecodedPacket, &'static str> {
    if bytes.len() < ENVELOPE_HEADER_BYTES {
        return Err("truncated_envelope");
    }
    if bytes[0..4] != WIRE_MAGIC {
        return Err("invalid_magic");
    }
    if bytes[4] != PROTOCOL_VERSION {
        return Err("unsupported_version");
    }
    let kind = bytes[5];
    if !matches!(
        kind,
        KIND_CONTROL | KIND_DECODER_CONFIG | KIND_VIDEO_CHUNK | KIND_JPEG
    ) {
        return Err("invalid_kind");
    }
    let flags = bytes[6];
    if kind == KIND_VIDEO_CHUNK {
        if (flags & !FLAG_KEYFRAME) != 0 {
            return Err("invalid_flags");
        }
    } else if flags != 0 {
        return Err("invalid_flags");
    }
    if bytes[7] != 0 {
        return Err("invalid_reserved");
    }

    let header_len = u32::from_be_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
    let payload_len = u32::from_be_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]) as usize;

    if !(2..=MAX_HEADER_BYTES).contains(&header_len) {
        return Err("header_too_large");
    }
    match kind {
        KIND_CONTROL if payload_len != 0 => return Err("unexpected_payload"),
        KIND_DECODER_CONFIG if payload_len > MAX_DECODER_DESCRIPTION_BYTES => {
            return Err("payload_too_large")
        }
        KIND_VIDEO_CHUNK | KIND_JPEG if payload_len == 0 => return Err("empty_payload"),
        KIND_VIDEO_CHUNK | KIND_JPEG if payload_len > MAX_MEDIA_PAYLOAD_BYTES => {
            return Err("payload_too_large")
        }
        _ => {}
    }

    let expected_total = ENVELOPE_HEADER_BYTES
        .checked_add(header_len)
        .and_then(|v| v.checked_add(payload_len))
        .ok_or("length_mismatch")?;
    if bytes.len() != expected_total {
        return Err("length_mismatch");
    }

    let header_slice = &bytes[ENVELOPE_HEADER_BYTES..ENVELOPE_HEADER_BYTES + header_len];
    let payload_slice = &bytes[ENVELOPE_HEADER_BYTES + header_len..];
    let header_str = std::str::from_utf8(header_slice).map_err(|_| "invalid_utf8")?;
    let header_val: Value = serde_json::from_str(header_str).map_err(|_| "invalid_json")?;
    let obj = header_val.as_object().ok_or("invalid_header")?;

    match kind {
        KIND_CONTROL => Ok(DecodedPacket::Control(header_val)),
        KIND_DECODER_CONFIG => validate_decoder_config_header(obj).map(DecodedPacket::DecoderConfig),
        KIND_VIDEO_CHUNK => validate_video_chunk_header(obj, flags).map(DecodedPacket::VideoChunk),
        KIND_JPEG => {
            if !is_valid_jpeg_prefix(payload_slice) {
                return Err("invalid_jpeg");
            }
            validate_jpeg_header(obj).map(DecodedPacket::Jpeg)
        }
        _ => Err("invalid_kind"),
    }
}

fn validate_decoder_config_header(
    obj: &Map<String, Value>,
) -> Result<DecoderConfigHeader, &'static str> {
    for k in obj.keys() {
        if !matches!(
            k.as_str(),
            "channel"
                | "targetId"
                | "streamEpoch"
                | "codec"
                | "codecString"
                | "codedWidth"
                | "codedHeight"
                | "cssWidth"
                | "cssHeight"
                | "displayAspectWidth"
                | "displayAspectHeight"
                | "avcFormat"
                | "hardwareAccelerated"
        ) {
            return Err("invalid_header");
        }
    }
    let channel = obj
        .get("channel")
        .and_then(Value::as_str)
        .and_then(Channel::from_str)
        .ok_or("invalid_header")?;
    let target_id = obj
        .get("targetId")
        .and_then(Value::as_str)
        .filter(|s| is_valid_target_id(s))
        .ok_or("invalid_header")?
        .to_owned();
    let stream_epoch = obj
        .get("streamEpoch")
        .and_then(parse_non_neg_u64)
        .ok_or("invalid_header")?;
    let codec = obj
        .get("codec")
        .and_then(Value::as_str)
        .and_then(VideoCodec::from_str)
        .ok_or("invalid_header")?;
    let _codec_string = obj
        .get("codecString")
        .and_then(Value::as_str)
        .filter(|s| is_valid_codec_string(s))
        .ok_or("invalid_header")?;
    let _cw = obj
        .get("codedWidth")
        .and_then(parse_dimension)
        .ok_or("invalid_header")?;
    let _ch = obj
        .get("codedHeight")
        .and_then(parse_dimension)
        .ok_or("invalid_header")?;
    if !check_optional_dim_pair(obj, "cssWidth", "cssHeight")
        || !check_optional_dim_pair(obj, "displayAspectWidth", "displayAspectHeight")
    {
        return Err("invalid_header");
    }
    if let Some(avc) = obj.get("avcFormat") {
        if !matches!(avc.as_str(), Some("annexb" | "avc")) {
            return Err("invalid_header");
        }
    }
    if let Some(hw) = obj.get("hardwareAccelerated") {
        if !hw.is_boolean() {
            return Err("invalid_header");
        }
    }
    Ok(DecoderConfigHeader {
        channel,
        target_id,
        stream_epoch,
        codec,
    })
}

fn validate_video_chunk_header(
    obj: &Map<String, Value>,
    flags: u8,
) -> Result<VideoChunkHeader, &'static str> {
    for k in obj.keys() {
        if !matches!(
            k.as_str(),
            "channel"
                | "targetId"
                | "streamEpoch"
                | "seq"
                | "codec"
                | "chunkType"
                | "timestampUs"
                | "durationUs"
                | "capturedAtMs"
                | "width"
                | "height"
                | "cssWidth"
                | "cssHeight"
        ) {
            return Err("invalid_header");
        }
    }
    let channel = obj
        .get("channel")
        .and_then(Value::as_str)
        .and_then(Channel::from_str)
        .ok_or("invalid_header")?;
    let target_id = obj
        .get("targetId")
        .and_then(Value::as_str)
        .filter(|s| is_valid_target_id(s))
        .ok_or("invalid_header")?
        .to_owned();
    let stream_epoch = obj
        .get("streamEpoch")
        .and_then(parse_non_neg_u64)
        .ok_or("invalid_header")?;
    let seq = obj
        .get("seq")
        .and_then(parse_pos_u64)
        .ok_or("invalid_header")?;
    let codec = obj
        .get("codec")
        .and_then(Value::as_str)
        .and_then(VideoCodec::from_str)
        .ok_or("invalid_header")?;
    let chunk_type = obj
        .get("chunkType")
        .and_then(Value::as_str)
        .and_then(ChunkType::from_str)
        .ok_or("invalid_header")?;
    let expected_flags = if chunk_type == ChunkType::Key {
        FLAG_KEYFRAME
    } else {
        0
    };
    if flags != expected_flags {
        return Err("invalid_flags");
    }
    let _ts = obj
        .get("timestampUs")
        .and_then(parse_non_neg_u64)
        .ok_or("invalid_header")?;
    if let Some(dur) = obj.get("durationUs") {
        if parse_non_neg_u64(dur).is_none() {
            return Err("invalid_header");
        }
    }
    let _cap = obj
        .get("capturedAtMs")
        .and_then(parse_non_neg_u64)
        .ok_or("invalid_header")?;
    let _w = obj
        .get("width")
        .and_then(parse_dimension)
        .ok_or("invalid_header")?;
    let _h = obj
        .get("height")
        .and_then(parse_dimension)
        .ok_or("invalid_header")?;
    if !check_optional_dim_pair(obj, "cssWidth", "cssHeight") {
        return Err("invalid_header");
    }
    Ok(VideoChunkHeader {
        channel,
        target_id,
        stream_epoch,
        seq,
        codec,
        chunk_type,
    })
}

fn validate_jpeg_header(obj: &Map<String, Value>) -> Result<JpegFrameHeader, &'static str> {
    for k in obj.keys() {
        if !matches!(
            k.as_str(),
            "channel"
                | "targetId"
                | "streamEpoch"
                | "seq"
                | "capturedAtMs"
                | "width"
                | "height"
                | "cssWidth"
                | "cssHeight"
        ) {
            return Err("invalid_header");
        }
    }
    let channel = obj
        .get("channel")
        .and_then(Value::as_str)
        .and_then(Channel::from_str)
        .ok_or("invalid_header")?;
    let target_id = obj
        .get("targetId")
        .and_then(Value::as_str)
        .filter(|s| is_valid_target_id(s))
        .ok_or("invalid_header")?
        .to_owned();
    let stream_epoch = obj
        .get("streamEpoch")
        .and_then(parse_non_neg_u64)
        .ok_or("invalid_header")?;
    let seq = obj
        .get("seq")
        .and_then(parse_pos_u64)
        .ok_or("invalid_header")?;
    let captured_at_ms = obj
        .get("capturedAtMs")
        .and_then(parse_non_neg_u64)
        .ok_or("invalid_header")?;
    let width = obj
        .get("width")
        .and_then(parse_dimension)
        .ok_or("invalid_header")?;
    let height = obj
        .get("height")
        .and_then(parse_dimension)
        .ok_or("invalid_header")?;
    if !check_optional_dim_pair(obj, "cssWidth", "cssHeight") {
        return Err("invalid_header");
    }
    Ok(JpegFrameHeader {
        channel,
        target_id,
        stream_epoch,
        seq,
        captured_at_ms,
        width,
        height,
    })
}

/// Parse a Hub -> Publisher control message.
pub fn parse_hub_to_publisher_message(val: &Value) -> Option<HubToPublisherMessage> {
    let obj = val.as_object()?;
    match obj.get("type")?.as_str()? {
        "hello-ack" => {
            for k in obj.keys() {
                if !matches!(k.as_str(), "type" | "version" | "capabilities") {
                    return None;
                }
            }
            if obj.get("version")?.as_u64()? != u64::from(PROTOCOL_VERSION) {
                return None;
            }
            let capabilities = Capabilities::parse_strict(obj.get("capabilities")?)?;
            Some(HubToPublisherMessage::HelloAck { capabilities })
        }
        "target-demand" => {
            for k in obj.keys() {
                if !matches!(
                    k.as_str(),
                    "type"
                        | "channel"
                        | "targetId"
                        | "viewerCount"
                        | "mode"
                        | "quality"
                        | "keyframeRequestSeq"
                        | "fallbackReason"
                ) {
                    return None;
                }
            }
            let channel = Channel::from_str(obj.get("channel")?.as_str()?)?;
            let target_id = obj
                .get("targetId")?
                .as_str()
                .filter(|s| is_valid_target_id(s))?
                .to_owned();
            let vc = obj.get("viewerCount")?.as_u64()?;
            if vc > u64::from(MAX_VIEWER_COUNT) {
                return None;
            }
            let mode = MediaMode::from_str(obj.get("mode")?.as_str()?)?;
            let quality = Quality::from_str(obj.get("quality")?.as_str()?)?;
            let keyframe_request_seq = parse_non_neg_u64(obj.get("keyframeRequestSeq")?)?;
            let fallback_reason = match obj.get("fallbackReason") {
                None => None,
                Some(v) => Some(FallbackReason::from_str(v.as_str()?)?),
            };
            Some(HubToPublisherMessage::TargetDemand(TargetDemandMessage {
                channel,
                target_id,
                viewer_count: vc as u32,
                mode,
                quality,
                keyframe_request_seq,
                fallback_reason,
            }))
        }
        "request-keyframe" => {
            for k in obj.keys() {
                if !matches!(k.as_str(), "type" | "channel" | "targetId" | "reason") {
                    return None;
                }
            }
            let channel = Channel::from_str(obj.get("channel")?.as_str()?)?;
            let target_id = obj
                .get("targetId")?
                .as_str()
                .filter(|s| is_valid_target_id(s))?
                .to_owned();
            let reason = KeyframeReason::from_str(obj.get("reason")?.as_str()?)?;
            Some(HubToPublisherMessage::RequestKeyframe(
                RequestKeyframeMessage {
                    channel,
                    target_id,
                    reason,
                },
            ))
        }
        "error" => {
            for k in obj.keys() {
                if !matches!(k.as_str(), "type" | "code" | "channel" | "targetId" | "detail") {
                    return None;
                }
            }
            let code = obj.get("code")?.as_str()?.to_owned();
            let channel = match obj.get("channel") {
                None => None,
                Some(v) => Some(Channel::from_str(v.as_str()?)?),
            };
            let target_id = match obj.get("targetId") {
                None => None,
                Some(v) => Some(
                    v.as_str()
                        .filter(|s| is_valid_target_id(s))?
                        .to_owned(),
                ),
            };
            let detail = match obj.get("detail") {
                None => None,
                Some(v) => {
                    let s = v.as_str()?;
                    if s.len() > MAX_ERROR_DETAIL_LEN {
                        return None;
                    }
                    Some(s.to_owned())
                }
            };
            Some(HubToPublisherMessage::Error {
                code,
                channel,
                target_id,
                detail,
            })
        }
        _ => None,
    }
}

/// Extract `(width, height)` from a JPEG SOF segment, matching `parseJpegDimensions` in
/// `runtime/fleet-desktop/src/remote-stream-publisher.ts`.
pub fn parse_jpeg_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if !is_valid_jpeg_prefix(bytes) {
        return None;
    }
    let mut i = 2usize;
    while i + 3 < bytes.len() {
        while i < bytes.len() && bytes[i] != 0xff {
            i += 1;
        }
        while i < bytes.len() && bytes[i] == 0xff {
            i += 1;
        }
        if i >= bytes.len() {
            return None;
        }
        let marker = bytes[i];
        i += 1;
        // Standalone markers without length
        if marker == 0xd8 || marker == 0xd9 || marker == 0x01 || (0xd0..=0xd7).contains(&marker) {
            continue;
        }
        // Start of Scan: image data follows
        if marker == 0xda {
            return None;
        }
        if i + 1 >= bytes.len() {
            return None;
        }
        let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > bytes.len() {
            return None;
        }
        let is_sof = matches!(
            marker,
            0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf
        );
        if is_sof {
            if seg_len < 7 || i + 7 > bytes.len() {
                return None;
            }
            let height = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
            let width = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
            if width >= 1 && width <= MAX_DIMENSION && height >= 1 && height <= MAX_DIMENSION {
                return Some((width, height));
            }
            return None;
        }
        i += seg_len;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hello_packet_roundtrip_and_hub_demand_parse() {
        let caps = Capabilities {
            codecs: vec![VideoCodec::H264, VideoCodec::Vp9],
            jpeg: true,
            max_width: Some(1920),
            max_height: Some(1080),
        };
        let encoded = encode_hello_packet(&caps).expect("encode hello");
        assert_eq!(&encoded[0..4], b"FRS1");
        assert_eq!(encoded[4], 1);
        assert_eq!(encoded[5], KIND_CONTROL);
        assert_eq!(encoded[6], 0);
        assert_eq!(encoded[7], 0);

        match decode_packet(&encoded).expect("decode hello") {
            DecodedPacket::Control(v) => {
                assert_eq!(v["type"], "hello");
                assert_eq!(v["version"], 1);
                assert_eq!(v["capabilities"]["codecs"][0], "h264");
            }
            other => panic!("unexpected packet: {other:?}"),
        }

        let demand_json = serde_json::json!({
            "type": "target-demand",
            "channel": "computer-use",
            "targetId": "obj-1",
            "viewerCount": 2,
            "mode": "h264",
            "quality": "balanced",
            "keyframeRequestSeq": 1
        });
        let parsed = parse_hub_to_publisher_message(&demand_json).expect("parse demand");
        assert_eq!(
            parsed,
            HubToPublisherMessage::TargetDemand(TargetDemandMessage {
                channel: Channel::ComputerUse,
                target_id: "obj-1".into(),
                viewer_count: 2,
                mode: MediaMode::H264,
                quality: Quality::Balanced,
                keyframe_request_seq: 1,
                fallback_reason: None,
            })
        );
    }

    #[test]
    fn jpeg_packet_roundtrip_and_invalid_prefix_rejected() {
        let valid_jpeg = [0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0xb4, 0x01, 0x40, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9];
        assert_eq!(parse_jpeg_dimensions(&valid_jpeg), Some((320, 180)));

        let header = JpegFrameHeader {
            channel: Channel::ComputerUse,
            target_id: "target-a".into(),
            stream_epoch: 1,
            seq: 1,
            captured_at_ms: 1_700_000_000_000,
            width: 320,
            height: 180,
        };
        let encoded = encode_jpeg_packet(&header, &valid_jpeg).expect("encode jpeg");
        match decode_packet(&encoded).expect("decode jpeg") {
            DecodedPacket::Jpeg(h) => {
                assert_eq!(h.target_id, "target-a");
                assert_eq!(h.width, 320);
                assert_eq!(h.height, 180);
            }
            other => panic!("unexpected: {other:?}"),
        }

        assert_eq!(encode_jpeg_packet(&header, b"not-a-jpeg"), Err("invalid_jpeg"));
    }

    #[test]
    fn video_chunk_flag_mismatch_is_rejected() {
        let header = serde_json::json!({
            "channel": "computer-use",
            "targetId": "t1",
            "streamEpoch": 1,
            "seq": 1,
            "codec": "h264",
            "chunkType": "key",
            "timestampUs": 1000,
            "capturedAtMs": 1_700_000_000_000u64,
            "width": 640,
            "height": 360
        });
        let h_bytes = serde_json::to_vec(&header).unwrap();
        // Keyframe with flags=0 must fail.
        let bad = encode_frame(KIND_VIDEO_CHUNK, 0, &h_bytes, &[1, 2, 3]).unwrap();
        assert_eq!(decode_packet(&bad).unwrap_err(), "invalid_flags");

        // Keyframe with FLAG_KEYFRAME succeeds.
        let good = encode_frame(KIND_VIDEO_CHUNK, FLAG_KEYFRAME, &h_bytes, &[1, 2, 3]).unwrap();
        match decode_packet(&good).expect("decode good keyframe") {
            DecodedPacket::VideoChunk(vc) => {
                assert_eq!(vc.chunk_type, ChunkType::Key);
                assert_eq!(vc.codec, VideoCodec::H264);
            }
            other => panic!("unexpected: {other:?}"),
        }
    }
}
