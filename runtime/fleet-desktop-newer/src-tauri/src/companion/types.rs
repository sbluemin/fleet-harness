//! Companion DTOs, validation, geometry, and persistence.
//! Ports runtime/fleet-desktop-newer/bridge/companion.ts, desktop-state.ts companion prefs,
//! and computeCompanionChatBounds / computeCompanionPlanningBounds from companion-controller.ts.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const COMPANION_MIN_ACTOR_SIZE: u32 = 30;
pub const COMPANION_MAX_ACTOR_SIZE: u32 = 112;
pub const DEFAULT_SHORTCUT_ACCELERATOR: &str = "Alt+Shift+M";

pub const CHAT_DEFAULT_WIDTH: i32 = 460;
pub const CHAT_DEFAULT_HEIGHT: i32 = 620;
pub const CHAT_MIN_WIDTH: i32 = 320;
pub const CHAT_MIN_HEIGHT: i32 = 360;
pub const CHAT_ANCHOR_CLEARANCE_X: i32 = 76;
pub const CHAT_ANCHOR_CLEARANCE_TOP: i32 = 88;
pub const CHAT_ANCHOR_CLEARANCE_BOTTOM: i32 = 44;
pub const CHAT_EDGE_MARGIN: i32 = 12;
pub const PLANNING_WIDTH: i32 = 960;
pub const PLANNING_HEIGHT: i32 = 720;
pub const PLANNING_COMPACT_WIDTH: i32 = 880;
pub const PLANNING_COMPACT_HEIGHT: i32 = 660;

const MIN_ANCHOR_COORD: f64 = -16_384.0;
const MAX_ANCHOR_COORD: f64 = 32_768.0;
const MAX_DISPLAY_LABEL_LEN: usize = 120;
const ADMIRAL_POSITION_KEY: &str = "__admiral__";

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionWorkArea {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub scale_factor: f64,
}

impl Default for CompanionWorkArea {
    fn default() -> Self {
        Self { x: 0, y: 0, width: 1280, height: 720, scale_factor: 1.0 }
    }
}

impl CompanionWorkArea {
    pub fn normalized(self) -> Self {
        Self {
            x: self.x,
            y: self.y,
            width: if self.width > 0 { self.width } else { 1280 },
            height: if self.height > 0 { self.height } else { 720 },
            scale_factor: if self.scale_factor.is_finite() && self.scale_factor > 0.0 { self.scale_factor } else { 1.0 },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompanionBounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionAnchor {
    pub x: i32,
    pub y: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actor_size: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionSavedPosition {
    pub x_ratio: f64,
    pub y_ratio: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CompanionActorSize {
    Auto,
    Fixed(u32),
}

impl Serialize for CompanionActorSize {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            CompanionActorSize::Auto => serializer.serialize_str("auto"),
            CompanionActorSize::Fixed(px) => serializer.serialize_u32(*px),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CompanionMotionMode {
    Calm,
    Lively,
    Still,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionBehaviorPreferences {
    pub actor_size: CompanionActorSize,
    pub motion_mode: CompanionMotionMode,
    pub hide_on_full_screen: bool,
    pub still_on_battery: bool,
}

impl Default for CompanionBehaviorPreferences {
    fn default() -> Self {
        Self {
            actor_size: CompanionActorSize::Auto,
            motion_mode: CompanionMotionMode::Calm,
            hide_on_full_screen: true,
            still_on_battery: false,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct CompanionBehaviorPreferencesPatch {
    pub actor_size: Option<CompanionActorSize>,
    pub motion_mode: Option<CompanionMotionMode>,
    pub hide_on_full_screen: Option<bool>,
    pub still_on_battery: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CompanionShortcutStatus {
    Registered,
    Conflict,
    Disabled,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionDisplayDescriptor {
    pub id: i64,
    pub label: String,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionConnectionDescriptor {
    pub id: String,
    pub kind: &'static str,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionChatNoticeTarget {
    pub kind: String,
    pub id: String,
    pub seq: u64,
}

#[derive(Debug, Clone)]
pub struct CompanionOpenChatInput {
    pub connection_id: Option<String>,
    pub anchor: Option<CompanionAnchor>,
    pub open_ask: bool,
    pub open_mode: Option<String>,
    pub notice: Option<(String, String)>,
}

#[derive(Debug, Clone, Default)]
pub struct CompanionOpenMainWindowInput {
    pub connection_id: Option<String>,
    pub commodore_id: Option<String>,
    pub objective_id: Option<String>,
    pub ask_id: Option<String>,
    pub surface: Option<String>,
    pub section: Option<String>,
    pub taskforce_id: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct CompanionSetShortcutInput {
    pub enabled: Option<bool>,
    pub accelerator: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PointerState {
    Outside,
    Inside { x: i32, y: i32 },
}

impl PointerState {
    pub fn to_json(self) -> Value {
        match self {
            PointerState::Outside => json!({ "inside": false }),
            PointerState::Inside { x, y } => json!({ "inside": true, "x": x, "y": y }),
        }
    }
}

#[derive(Debug, Clone)]
pub struct CompanionPrefs {
    pub enabled: bool,
    pub chat_size: Option<(i32, i32)>,
    pub display_id: Option<i64>,
    pub position: Option<CompanionSavedPosition>,
    pub shortcut_enabled: bool,
    pub shortcut_accelerator: String,
    pub preferences: CompanionBehaviorPreferences,
}

impl Default for CompanionPrefs {
    fn default() -> Self {
        Self {
            enabled: false,
            chat_size: None,
            display_id: None,
            position: None,
            shortcut_enabled: true,
            shortcut_accelerator: DEFAULT_SHORTCUT_ACCELERATOR.into(),
            preferences: CompanionBehaviorPreferences::default(),
        }
    }
}

impl CompanionPrefs {
    pub fn from_section(value: Option<Value>) -> Self {
        let Some(Value::Object(map)) = value else { return Self::default() };
        let Some(enabled) = map.get("enabled").and_then(Value::as_bool) else { return Self::default() };
        let mut out = Self { enabled, ..Self::default() };

        if let Some(size) = map.get("chatSize").and_then(Value::as_object) {
            if let (Some(w), Some(h)) = (
                size.get("width").and_then(Value::as_f64),
                size.get("height").and_then(Value::as_f64),
            ) {
                if w.is_finite() && w > 0.0 && h.is_finite() && h > 0.0 {
                    out.chat_size = Some((w.round() as i32, h.round() as i32));
                }
            }
        }

        if let Some(id) = map.get("displayId").and_then(Value::as_f64) {
            if id.is_finite() {
                out.display_id = Some(id.trunc() as i64);
            }
        }

        let saved_admiral = map
            .get("actorPositions")
            .and_then(Value::as_object)
            .and_then(|pos| pos.get(ADMIRAL_POSITION_KEY))
            .and_then(Value::as_object);
        if let Some(saved) = saved_admiral {
            if let (Some(xr), Some(yr)) = (
                saved.get("xRatio").and_then(Value::as_f64),
                saved.get("yRatio").and_then(Value::as_f64),
            ) {
                if xr.is_finite() && yr.is_finite() {
                    out.position = Some(CompanionSavedPosition {
                        x_ratio: xr.clamp(0.0, 1.0),
                        y_ratio: yr.clamp(0.0, 1.0),
                    });
                }
            }
        }

        if let Some(sc) = map.get("shortcut").and_then(Value::as_object) {
            if let (Some(sc_en), Some(accel)) = (
                sc.get("enabled").and_then(Value::as_bool),
                sc.get("accelerator").and_then(Value::as_str),
            ) {
                if is_valid_shortcut_accelerator(accel) {
                    out.shortcut_enabled = sc_en;
                    out.shortcut_accelerator = accel.trim().to_owned();
                }
            }
        }

        if let Some(pref_obj) = map.get("preferences").and_then(Value::as_object) {
            let mut prefs = parse_behavior_prefs(pref_obj, CompanionBehaviorPreferences::default());
            if pref_obj.get("roamRange").and_then(Value::as_str) == Some("pinned")
                || saved_admiral.and_then(|s| s.get("pinned")).and_then(Value::as_bool) == Some(true)
            {
                prefs.motion_mode = CompanionMotionMode::Still;
            }
            out.preferences = prefs;
        }

        out
    }

    pub fn to_section(&self) -> Value {
        let mut obj = serde_json::Map::new();
        obj.insert("enabled".into(), json!(self.enabled));
        if let Some((w, h)) = self.chat_size {
            obj.insert("chatSize".into(), json!({ "width": w, "height": h }));
        }
        if let Some(display_id) = self.display_id {
            obj.insert("displayId".into(), json!(display_id));
        }
        obj.insert(
            "shortcut".into(),
            json!({ "enabled": self.shortcut_enabled, "accelerator": self.shortcut_accelerator }),
        );
        obj.insert("preferences".into(), json!(self.preferences));
        if let Some(pos) = self.position {
            obj.insert(
                "actorPositions".into(),
                json!({
                    ADMIRAL_POSITION_KEY: {
                        "xRatio": pos.x_ratio,
                        "yRatio": pos.y_ratio,
                        "snappedEdge": null
                    }
                }),
            );
        }
        Value::Object(obj)
    }
}

fn parse_actor_size(value: &Value) -> Option<CompanionActorSize> {
    if value.as_str() == Some("auto") {
        return Some(CompanionActorSize::Auto);
    }
    let n = value.as_u64()?;
    if value.is_f64() {
        return None;
    }
    if n >= COMPANION_MIN_ACTOR_SIZE as u64 && n <= COMPANION_MAX_ACTOR_SIZE as u64 {
        Some(CompanionActorSize::Fixed(n as u32))
    } else {
        None
    }
}

fn parse_motion_mode(value: &Value) -> Option<CompanionMotionMode> {
    match value.as_str()? {
        "calm" => Some(CompanionMotionMode::Calm),
        "lively" => Some(CompanionMotionMode::Lively),
        "still" => Some(CompanionMotionMode::Still),
        _ => None,
    }
}

fn parse_behavior_prefs(
    obj: &serde_json::Map<String, Value>,
    fallback: CompanionBehaviorPreferences,
) -> CompanionBehaviorPreferences {
    CompanionBehaviorPreferences {
        actor_size: obj.get("actorSize").and_then(parse_actor_size).unwrap_or(fallback.actor_size),
        motion_mode: obj.get("motionMode").and_then(parse_motion_mode).unwrap_or(fallback.motion_mode),
        hide_on_full_screen: obj.get("hideOnFullScreen").and_then(Value::as_bool).unwrap_or(fallback.hide_on_full_screen),
        still_on_battery: obj.get("stillOnBattery").and_then(Value::as_bool).unwrap_or(fallback.still_on_battery),
    }
}

// ── Validators (matching bridge/companion.ts) ───────────────────────────────

pub fn is_valid_connection_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s != "."
        && s != ".."
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.')
}

pub fn is_valid_entity_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s != "."
        && s != ".."
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

pub fn is_valid_taskforce_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

pub fn is_valid_notice_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 200
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b':' | b'.' | b'-'))
}

pub fn sanitize_connection_label(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !matches!(*c as u32, 0x00..=0x1f | 0x7f))
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        fallback.to_owned()
    } else {
        trimmed.chars().take(MAX_DISPLAY_LABEL_LEN).collect()
    }
}

pub fn is_valid_shortcut_accelerator(raw: &str) -> bool {
    const MODS: &[&str] = &[
        "Command", "Cmd", "Control", "Ctrl", "CommandOrControl", "CmdOrCtrl",
        "Alt", "Option", "AltGr", "Shift", "Super", "Meta",
    ];
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || trimmed.chars().any(|c| matches!(c as u32, 0x00..=0x1f | 0x7f))
    {
        return false;
    }
    let parts: Vec<&str> = trimmed.split('+').collect();
    if parts.len() < 2 || parts.len() > 4 {
        return false;
    }
    let key = parts[parts.len() - 1];
    if !is_valid_shortcut_key(key) {
        return false;
    }
    let mut seen = std::collections::HashSet::new();
    for &m in &parts[..parts.len() - 1] {
        if !MODS.contains(&m) || !seen.insert(m) {
            return false;
        }
    }
    true
}

fn is_valid_shortcut_key(key: &str) -> bool {
    if key.len() == 1 {
        let b = key.as_bytes()[0];
        return b.is_ascii_uppercase() || b.is_ascii_digit();
    }
    if let Some(rest) = key.strip_prefix('F') {
        if let Ok(n) = rest.parse::<u8>() {
            return (1..=24).contains(&n) && rest == n.to_string();
        }
    }
    matches!(
        key,
        "Space" | "Tab" | "Enter" | "Return" | "Escape" | "Backspace" | "Delete" | "Insert"
        | "Home" | "End" | "PageUp" | "PageDown" | "Up" | "Down" | "Left" | "Right"
        | "Plus" | "Minus" | "Period" | "Comma" | "Slash" | "Backslash"
        | "BracketLeft" | "BracketRight" | "Semicolon" | "Quote" | "Backquote"
    )
}

pub fn validate_empty_object(raw: &Value) -> bool {
    match raw {
        Value::Null => true,
        Value::Object(map) => map.is_empty(),
        _ => false,
    }
}

pub fn validate_bool_field(raw: &Value, key: &str) -> Option<bool> {
    raw.as_object()?.get(key)?.as_bool()
}

pub fn validate_save_position(raw: &Value) -> Option<CompanionSavedPosition> {
    let obj = raw.as_object()?;
    let xr = obj.get("xRatio")?.as_f64()?;
    let yr = obj.get("yRatio")?.as_f64()?;
    if !xr.is_finite() || !yr.is_finite() {
        return None;
    }
    Some(CompanionSavedPosition {
        x_ratio: xr.clamp(0.0, 1.0),
        y_ratio: yr.clamp(0.0, 1.0),
    })
}

pub fn validate_open_external(raw: &Value) -> Option<String> {
    let url_str = raw.as_object()?.get("url")?.as_str()?;
    if url_str.is_empty()
        || url_str.len() > 4096
        || url_str.chars().any(|c| c.is_whitespace() || matches!(c as u32, 0x00..=0x1f | 0x7f))
    {
        return None;
    }
    let parsed = url::Url::parse(url_str).ok()?;
    if (parsed.scheme() == "http" || parsed.scheme() == "https")
        && parsed.host_str().is_some_and(|h| !h.is_empty())
    {
        Some(url_str.to_owned())
    } else {
        None
    }
}

pub fn validate_set_shortcut(raw: &Value) -> Option<CompanionSetShortcutInput> {
    let obj = raw.as_object()?;
    if obj.is_empty() || obj.len() > 2 {
        return None;
    }
    let mut out = CompanionSetShortcutInput::default();
    for (k, v) in obj {
        match k.as_str() {
            "enabled" => out.enabled = Some(v.as_bool()?),
            "accelerator" => {
                let s = v.as_str()?;
                if !is_valid_shortcut_accelerator(s) {
                    return None;
                }
                out.accelerator = Some(s.trim().to_owned());
            }
            _ => return None,
        }
    }
    Some(out)
}

pub fn validate_set_preferences(raw: &Value) -> Option<CompanionBehaviorPreferencesPatch> {
    let obj = raw.as_object()?;
    if obj.is_empty() || obj.len() > 4 {
        return None;
    }
    let mut patch = CompanionBehaviorPreferencesPatch::default();
    for (k, v) in obj {
        match k.as_str() {
            "motionMode" => patch.motion_mode = Some(parse_motion_mode(v)?),
            "actorSize" => patch.actor_size = Some(parse_actor_size(v)?),
            "hideOnFullScreen" => patch.hide_on_full_screen = Some(v.as_bool()?),
            "stillOnBattery" => patch.still_on_battery = Some(v.as_bool()?),
            _ => return None,
        }
    }
    Some(patch)
}

pub fn validate_select_display(raw: &Value) -> Option<i64> {
    let obj = raw.as_object()?;
    if obj.len() != 1 {
        return None;
    }
    let v = obj.get("displayId")?;
    if v.is_f64() {
        return None;
    }
    v.as_i64()
}

pub fn validate_open_chat(raw: &Value) -> Option<CompanionOpenChatInput> {
    let obj = raw.as_object()?;
    let connection_id = match obj.get("connectionId") {
        None => None,
        Some(v) => {
            let s = v.as_str()?;
            if !is_valid_connection_id(s) {
                return None;
            }
            Some(s.to_owned())
        }
    };
    let open_ask = match obj.get("openAsk") {
        None => false,
        Some(v) => v.as_bool()?,
    };
    let open_mode = match obj.get("openMode") {
        None => None,
        Some(v) => {
            let s = v.as_str()?;
            if !matches!(s, "chat" | "ask" | "plan") {
                return None;
            }
            Some(s.to_owned())
        }
    };
    let anchor = match obj.get("anchor") {
        None => None,
        Some(v) => {
            let a = v.as_object()?;
            let x = a.get("x")?.as_f64()?;
            let y = a.get("y")?.as_f64()?;
            if !x.is_finite()
                || !y.is_finite()
                || x < MIN_ANCHOR_COORD
                || x > MAX_ANCHOR_COORD
                || y < MIN_ANCHOR_COORD
                || y > MAX_ANCHOR_COORD
            {
                return None;
            }
            let actor_size = match a.get("actorSize") {
                None => None,
                Some(sz) => match parse_actor_size(sz)? {
                    CompanionActorSize::Fixed(n) => Some(n),
                    CompanionActorSize::Auto => return None,
                },
            };
            Some(CompanionAnchor {
                x: x.round() as i32,
                y: y.round() as i32,
                actor_size,
            })
        }
    };
    let notice = match obj.get("notice") {
        None => None,
        Some(v) => {
            let n = v.as_object()?;
            let kind = n.get("kind")?.as_str()?;
            if !matches!(kind, "approval" | "ask" | "review") {
                return None;
            }
            let id = n.get("id")?.as_str()?;
            if !is_valid_notice_id(id) {
                return None;
            }
            Some((kind.to_owned(), id.to_owned()))
        }
    };
    Some(CompanionOpenChatInput {
        connection_id,
        anchor,
        open_ask,
        open_mode,
        notice,
    })
}

pub fn validate_open_main_window(raw: &Value) -> Option<CompanionOpenMainWindowInput> {
    if raw.is_null() {
        return Some(CompanionOpenMainWindowInput::default());
    }
    let obj = raw.as_object()?;
    let mut out = CompanionOpenMainWindowInput::default();
    for (k, v) in obj {
        if v.is_null() {
            continue;
        }
        match k.as_str() {
            "connectionId" => {
                let s = v.as_str()?;
                if !is_valid_connection_id(s) {
                    return None;
                }
                out.connection_id = Some(s.to_owned());
            }
            "commodoreId" => {
                let s = v.as_str()?;
                if !is_valid_entity_id(s) {
                    return None;
                }
                out.commodore_id = Some(s.to_owned());
            }
            "objectiveId" => {
                let s = v.as_str()?;
                if !is_valid_entity_id(s) {
                    return None;
                }
                out.objective_id = Some(s.to_owned());
            }
            "askId" => {
                let s = v.as_str()?;
                if !is_valid_entity_id(s) {
                    return None;
                }
                out.ask_id = Some(s.to_owned());
            }
            "surface" => {
                let s = v.as_str()?;
                if !matches!(s, "models" | "admiral" | "taskforce") {
                    return None;
                }
                out.surface = Some(s.to_owned());
            }
            "section" => {
                let s = v.as_str()?;
                if !matches!(s, "pool" | "providers") {
                    return None;
                }
                out.section = Some(s.to_owned());
            }
            "taskforceId" => {
                let s = v.as_str()?;
                if !is_valid_taskforce_id(s) {
                    return None;
                }
                out.taskforce_id = Some(s.to_owned());
            }
            _ => return None,
        }
    }
    if out.section.is_some() && out.surface.as_deref() != Some("models") {
        return None;
    }
    if (out.surface.as_deref() == Some("taskforce")) != out.taskforce_id.is_some() {
        return None;
    }
    if matches!(out.surface.as_deref(), Some("admiral" | "taskforce"))
        && (out.commodore_id.is_some() || out.objective_id.is_some())
    {
        return None;
    }
    if out.ask_id.is_some()
        && (out.connection_id.is_none()
            || out.commodore_id.is_none()
            || out.objective_id.is_some()
            || out.surface.is_some())
    {
        return None;
    }
    Some(out)
}

// ── Geometry (matching protocol companion-chat-placement.ts) ────────────────

/// `Math.round`: halves go up, also below zero on displays left of or above the main one.
fn js_round(value: f64) -> i32 {
    (value + 0.5).floor() as i32
}

pub fn compute_companion_chat_bounds(
    work_area: CompanionWorkArea,
    anchor: Option<CompanionAnchor>,
    size: (i32, i32),
) -> CompanionBounds {
    let max_width = (work_area.width - CHAT_EDGE_MARGIN * 2).max(1);
    let max_height = (work_area.height - CHAT_EDGE_MARGIN * 2).max(1);
    let width = size.0.max(CHAT_MIN_WIDTH).min(max_width);
    let height = size.1.max(CHAT_MIN_HEIGHT).min(max_height);

    let min_x = work_area.x + CHAT_EDGE_MARGIN;
    let max_x = (work_area.x + work_area.width - width - CHAT_EDGE_MARGIN).max(min_x);
    let min_y = work_area.y + CHAT_EDGE_MARGIN;
    let max_y = (work_area.y + work_area.height - height - CHAT_EDGE_MARGIN).max(min_y);

    let Some(anchor) = anchor else {
        return CompanionBounds { x: max_x, y: max_y, width, height };
    };

    let grown = (anchor.actor_size.unwrap_or(0) as i32 - 45).max(0);
    let clearance_x = CHAT_ANCHOR_CLEARANCE_X + ((grown as f64) * 0.5).ceil() as i32;
    let clearance_top = CHAT_ANCHOR_CLEARANCE_TOP + grown;
    let clearance_bottom = CHAT_ANCHOR_CLEARANCE_BOTTOM + ((grown as f64) * 0.5).ceil() as i32;
    let screen_x = work_area.x + anchor.x;
    let screen_y = work_area.y + anchor.y;

    let right_candidate = screen_x + clearance_x;
    let left_candidate = screen_x - clearance_x - width;
    let fits_right = right_candidate <= max_x;
    let fits_left = left_candidate >= min_x;

    let above_y = screen_y - clearance_top - height;
    let below_y = screen_y + clearance_bottom;
    let fits_above = above_y >= min_y;
    let fits_below = below_y <= max_y;

    if fits_right || fits_left {
        let preferred_y = js_round(screen_y as f64 - height as f64 * 0.65);
        return CompanionBounds {
            x: if fits_right { right_candidate } else { left_candidate },
            y: preferred_y.clamp(min_y, max_y),
            width,
            height,
        };
    }

    if fits_above || fits_below {
        let preferred_x = js_round(screen_x as f64 - width as f64 / 2.0);
        return CompanionBounds {
            x: preferred_x.clamp(min_x, max_x),
            y: if fits_above { above_y } else { below_y },
            width,
            height,
        };
    }

    let right_avail = work_area.x + work_area.width - CHAT_EDGE_MARGIN - right_candidate;
    let left_avail = (screen_x - clearance_x) - min_x;
    let best_avail = right_avail.max(left_avail);
    if best_avail >= CHAT_MIN_WIDTH {
        let fitted_w = width.min(best_avail);
        let fitted_max_x = (work_area.x + work_area.width - fitted_w - CHAT_EDGE_MARGIN).max(min_x);
        let preferred_x = if right_avail >= left_avail {
            right_candidate
        } else {
            screen_x - clearance_x - fitted_w
        };
        let preferred_y = js_round(screen_y as f64 - height as f64 * 0.65);
        return CompanionBounds {
            x: preferred_x.clamp(min_x, fitted_max_x),
            y: preferred_y.clamp(min_y, max_y),
            width: fitted_w,
            height,
        };
    }

    let prefer_right = screen_x <= work_area.x + work_area.width / 2;
    let preferred_x = if prefer_right { right_candidate } else { left_candidate };
    let preferred_y = js_round(screen_y as f64 - height as f64 * 0.65);
    CompanionBounds {
        x: preferred_x.clamp(min_x, max_x),
        y: preferred_y.clamp(min_y, max_y),
        width,
        height,
    }
}

pub fn fit_companion_bounds(work_area: CompanionWorkArea, bounds: CompanionBounds) -> CompanionBounds {
    let m = CHAT_EDGE_MARGIN;
    let width = bounds.width.min(work_area.width - m * 2).max(1);
    let height = bounds.height.min(work_area.height - m * 2).max(1);
    let min_x = work_area.x + m;
    let max_x = (work_area.x + work_area.width - m - width).max(min_x);
    let min_y = work_area.y + m;
    let max_y = (work_area.y + work_area.height - m - height).max(min_y);
    CompanionBounds {
        x: bounds.x.clamp(min_x, max_x),
        y: bounds.y.clamp(min_y, max_y),
        width,
        height,
    }
}

pub fn compute_companion_planning_bounds(
    work_area: CompanionWorkArea,
    chat: CompanionBounds,
    anchor: Option<CompanionAnchor>,
) -> CompanionBounds {
    let margin = CHAT_EDGE_MARGIN * 2;
    let roomy = work_area.width - margin >= PLANNING_WIDTH && work_area.height - margin >= PLANNING_HEIGHT;
    let (target_w, target_h) = if roomy {
        (PLANNING_WIDTH, PLANNING_HEIGHT)
    } else {
        (PLANNING_COMPACT_WIDTH, PLANNING_COMPACT_HEIGHT)
    };
    let width = chat.width.max(target_w);
    let height = chat.height.max(target_h);
    let center_x = chat.x as f64 + chat.width as f64 / 2.0;
    let keep_left = match anchor {
        Some(a) => (work_area.x + a.x) as f64 <= center_x,
        None => center_x <= work_area.x as f64 + work_area.width as f64 / 2.0,
    };
    let x = if keep_left { chat.x } else { chat.x + chat.width - width };
    let y = chat.y + (chat.height - height) / 2;
    fit_companion_bounds(work_area, CompanionBounds { x, y, width, height })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_and_planning_bounds_respect_anchor_and_work_area() {
        let wa = CompanionWorkArea { x: 0, y: 25, width: 1440, height: 875, scale_factor: 2.0 };
        let bounds = compute_companion_chat_bounds(
            wa,
            Some(CompanionAnchor { x: 200, y: 500, actor_size: Some(45) }),
            (CHAT_DEFAULT_WIDTH, CHAT_DEFAULT_HEIGHT),
        );
        assert_eq!(bounds.x, 200 + CHAT_ANCHOR_CLEARANCE_X);
        assert_eq!(bounds.width, CHAT_DEFAULT_WIDTH);
        assert_eq!(bounds.height, CHAT_DEFAULT_HEIGHT);

        let plan = compute_companion_planning_bounds(wa, bounds, Some(CompanionAnchor { x: 200, y: 500, actor_size: Some(45) }));
        assert_eq!(plan.width, PLANNING_WIDTH);
        assert_eq!(plan.height, PLANNING_HEIGHT);
        assert!(plan.x >= wa.x + CHAT_EDGE_MARGIN);
        assert!(plan.x + plan.width <= wa.x + wa.width - CHAT_EDGE_MARGIN);
    }

    #[test]
    fn placement_matches_the_protocol_module() {
        type Bounds = (i32, i32, i32, i32);
        type Case = (Bounds, Option<(i32, i32, u32)>, (i32, i32), Bounds, Bounds, Bounds, Bounds);
        let cases: Vec<Case> = serde_json::from_str(include_str!("../../gen/companion-placement-cases.json")).unwrap();
        let bounds = |(x, y, width, height): Bounds| CompanionBounds { x, y, width, height };
        for case in cases {
            let ((x, y, width, height), anchor, size, chat, planning, moved, fitted) = case;
            let wa = CompanionWorkArea { x, y, width, height, scale_factor: 1.0 };
            let anchor = anchor.map(|(x, y, actor)| CompanionAnchor { x, y, actor_size: Some(actor) });
            assert_eq!(compute_companion_chat_bounds(wa, anchor, size), bounds(chat), "chat {case:?}");
            assert_eq!(compute_companion_planning_bounds(wa, bounds(chat), anchor), bounds(planning), "planning {case:?}");
            assert_eq!(fit_companion_bounds(wa, bounds(moved)), bounds(fitted), "fit {case:?}");
        }
    }

    #[test]
    fn shortcut_validator_accepts_default_and_rejects_invalid() {
        assert!(is_valid_shortcut_accelerator(DEFAULT_SHORTCUT_ACCELERATOR));
        assert!(is_valid_shortcut_accelerator("CommandOrControl+Shift+F12"));
        assert!(!is_valid_shortcut_accelerator("M"));
        assert!(!is_valid_shortcut_accelerator("Alt+Alt+M"));
        assert!(!is_valid_shortcut_accelerator("Alt+lowercase"));
    }
}
