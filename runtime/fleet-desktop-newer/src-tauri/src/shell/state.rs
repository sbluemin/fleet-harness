//! Persistent desktop state (`desktop-state.json`) and theme memory (`desktop-theme.json`).
//! Ports `runtime/fleet-desktop/src/desktop-state.ts`, `theme-memory.ts`, and `desktop-theme-sync.ts`
//! with full on-disk schema compatibility.

use std::{
    fs,
    path::{Path, PathBuf},
};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::core::{types::Appearance, Result};

pub const DEFAULT_ZOOM_LEVEL: f64 = 0.0;
pub const MIN_ZOOM_LEVEL: f64 = -3.0;
pub const MAX_ZOOM_LEVEL: f64 = 3.0;
pub const ZOOM_STEP: f64 = 0.5;

pub const CANVAS_FAR_BACKGROUND_COLOR: &str = "#121212";
pub const CONVERSATION_TOP_ROW: i64 = 52;
const INITIAL_SYMBOL_COLOR: &str = "#a7a7a7";
const RETIRED_DARK_ENTRY_CANVAS: &str = "#010204";

pub fn clamp_zoom_level(level: f64) -> f64 {
    if !level.is_finite() {
        return DEFAULT_ZOOM_LEVEL;
    }
    level.clamp(MIN_ZOOM_LEVEL, MAX_ZOOM_LEVEL)
}

pub fn zoom_factor_for_level(level: f64) -> f64 {
    1.2_f64.powf(clamp_zoom_level(level))
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SavedWindowState {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub maximized: bool,
}

pub fn is_valid_bcp47_locale(locale: &str) -> bool {
    if locale.is_empty() || locale.len() > 32 {
        return false;
    }
    let mut parts = locale.split('-');
    let Some(first) = parts.next() else { return false };
    if !(2..=8).contains(&first.len()) || !first.bytes().all(|b| b.is_ascii_alphabetic()) {
        return false;
    }
    parts.all(|p| (1..=8).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_alphanumeric()))
}

pub fn is_korean_locale(locale: &str) -> bool {
    locale.to_ascii_lowercase().starts_with("ko")
}

pub fn entry_lang_for_locale(locale: &str) -> &'static str {
    if is_korean_locale(locale) { "ko" } else { "en" }
}

pub fn is_srgb_hex_color(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.first() != Some(&b'#') {
        return false;
    }
    let len = bytes.len() - 1;
    (len == 6 || len == 8) && bytes[1..].iter().all(|b| b.is_ascii_hexdigit())
}

pub fn detect_os_locale() -> String {
    #[cfg(target_os = "macos")]
    {
        use objc2_foundation::NSLocale;
        let langs = NSLocale::preferredLanguages();
        if let Some(first) = langs.firstObject() {
            let tag = first.to_string();
            // macOS may return e.g. "ko-KR" or "en-US" (sometimes with script like "zh-Hans-US").
            if is_valid_bcp47_locale(&tag) {
                return tag;
            }
            if tag.to_ascii_lowercase().starts_with("ko") {
                return "ko".into();
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(tag) = super::environment_windows::detect_windows_locale() {
            if is_valid_bcp47_locale(&tag) {
                return tag;
            }
            if tag.to_ascii_lowercase().starts_with("ko") {
                return "ko".into();
            }
        }
    }
    "en".into()
}

/// Manages `desktop-state.json` and `desktop-theme.json` with atomic rename writes.
pub struct DesktopStateStore {
    state_path: PathBuf,
    theme_path: PathBuf,
    io_lock: Mutex<()>,
    locale: Mutex<String>,
    appearance: Mutex<Option<Appearance>>,
    remembered_theme: Mutex<Option<Value>>,
}

impl DesktopStateStore {
    pub fn new(user_data: &Path) -> Self {
        let state_path = user_data.join("desktop-state.json");
        let theme_path = user_data.join("desktop-theme.json");
        let os_locale = detect_os_locale();

        let store = Self {
            state_path,
            theme_path,
            io_lock: Mutex::new(()),
            locale: Mutex::new(os_locale),
            appearance: Mutex::new(None),
            remembered_theme: Mutex::new(None),
        };

        if let Some(saved_locale) = store.load_locale_from_disk() {
            *store.locale.lock() = saved_locale;
        }
        let loaded_theme = store.load_theme_from_disk();
        *store.remembered_theme.lock() = loaded_theme;

        store
    }

    fn read_state_map(&self) -> Map<String, Value> {
        let Ok(text) = fs::read_to_string(&self.state_path) else {
            return Map::new();
        };
        match serde_json::from_str::<Value>(&text) {
            Ok(Value::Object(map)) => map,
            _ => Map::new(),
        }
    }

    fn write_state_patch(&self, patch: impl FnOnce(&mut Map<String, Value>)) -> Result<()> {
        let _guard = self.io_lock.lock();
        if let Some(parent) = self.state_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut map = self.read_state_map();
        patch(&mut map);
        let tmp = self.state_path.with_extension("json.tmp");
        let serialized = format!("{}\n", serde_json::to_string(&Value::Object(map))?);
        fs::write(&tmp, serialized)?;
        fs::rename(&tmp, &self.state_path)?;
        Ok(())
    }

    fn load_locale_from_disk(&self) -> Option<String> {
        let map = self.read_state_map();
        let locale = map.get("locale")?.as_str()?;
        if is_valid_bcp47_locale(locale) {
            Some(locale.to_string())
        } else {
            None
        }
    }

    pub fn locale(&self) -> String {
        self.locale.lock().clone()
    }

    pub fn set_locale(&self, locale: &str) -> Result<()> {
        if !is_valid_bcp47_locale(locale) {
            return Err("invalid_locale".into());
        }
        *self.locale.lock() = locale.to_string();
        let owned = locale.to_string();
        let _ = self.write_state_patch(|map| {
            map.insert("locale".into(), Value::String(owned));
        });
        Ok(())
    }

    pub fn load_zoom_level(&self) -> f64 {
        let map = self.read_state_map();
        map.get("zoomLevel")
            .and_then(Value::as_f64)
            .map(clamp_zoom_level)
            .unwrap_or(DEFAULT_ZOOM_LEVEL)
    }

    pub fn save_zoom_level(&self, level: f64) {
        let clamped = clamp_zoom_level(level);
        let _ = self.write_state_patch(|map| {
            map.insert("zoomLevel".into(), json!(clamped));
        });
    }

    pub fn load_window_state(&self) -> Option<SavedWindowState> {
        let map = self.read_state_map();
        let win = map.get("window")?.as_object()?;
        let x = win.get("x")?.as_f64().filter(|v| v.is_finite())?;
        let y = win.get("y")?.as_f64().filter(|v| v.is_finite())?;
        let width = win.get("width")?.as_f64().filter(|v| v.is_finite() && *v > 0.0)?;
        let height = win.get("height")?.as_f64().filter(|v| v.is_finite() && *v > 0.0)?;
        let maximized = win.get("maximized").and_then(Value::as_bool).unwrap_or(false);
        Some(SavedWindowState { x, y, width, height, maximized })
    }

    pub fn save_window_state(&self, state: SavedWindowState) {
        let _ = self.write_state_patch(|map| {
            map.insert(
                "window".into(),
                json!({
                    "x": state.x,
                    "y": state.y,
                    "width": state.width,
                    "height": state.height,
                    "maximized": state.maximized,
                }),
            );
        });
    }

    #[allow(dead_code)]
    pub fn load_startup_console(&self) -> Option<String> {
        let map = self.read_state_map();
        let val = map.get("startupConsole")?.as_str()?;
        if is_valid_startup_console_key(val) {
            Some(val.to_string())
        } else {
            None
        }
    }

    #[allow(dead_code)]
    pub fn save_startup_console(&self, key: &str) {
        if !is_valid_startup_console_key(key) {
            return;
        }
        let owned = key.to_string();
        let _ = self.write_state_patch(|map| {
            map.insert("startupConsole".into(), Value::String(owned));
        });
    }

    pub fn load_section(&self, name: &str) -> Option<Value> {
        let _guard = self.io_lock.lock();
        self.read_state_map().remove(name)
    }

    pub fn save_section(&self, name: &str, value: Value) -> Result<()> {
        let key = name.to_string();
        self.write_state_patch(|map| {
            map.insert(key, value);
        })
    }

    pub fn appearance(&self) -> Option<Appearance> {
        self.appearance.lock().clone()
    }

    pub fn set_appearance(&self, appearance: Appearance) {
        *self.appearance.lock() = Some(appearance.clone());
        // Persist basic remembered theme for next cold start (background canvas + scheme).
        let scheme = appearance.scheme.clone();
        let bg = appearance
            .raw
            .get("background")
            .and_then(Value::as_str)
            .filter(|c| is_srgb_hex_color(c))
            .unwrap_or(CANVAS_FAR_BACKGROUND_COLOR)
            .to_string();
        let fg = appearance
            .raw
            .get("foreground")
            .and_then(Value::as_str)
            .filter(|c| is_srgb_hex_color(c))
            .unwrap_or(INITIAL_SYMBOL_COLOR)
            .to_string();

        let existing = self.remembered_theme.lock().clone();
        let mut next = existing
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        next.insert("theme".into(), Value::String(scheme.clone()));
        let band = next
            .get("chrome")
            .and_then(|c| c.get("band"))
            .and_then(Value::as_i64)
            .unwrap_or(CONVERSATION_TOP_ROW);
        next.insert(
            "titleBarOverlay".into(),
            json!({
                "color": opaque_hex(&bg),
                "symbolColor": fg,
                "height": band,
            }),
        );
        if let Some(entry) = next.get_mut("entry").and_then(Value::as_object_mut) {
            entry.insert("scheme".into(), Value::String(scheme));
            entry.insert("canvas".into(), Value::String(opaque_hex(&bg)));
        }
        let val = Value::Object(next);
        self.save_theme_snapshot(&val);
    }

    pub fn remembered_canvas_color(&self) -> String {
        if let Some(app) = self.appearance.lock().as_ref() {
            if let Some(bg) = app.raw.get("background").and_then(Value::as_str) {
                if is_srgb_hex_color(bg) {
                    return opaque_hex(bg);
                }
            }
        }
        let guard = self.remembered_theme.lock();
        if let Some(theme) = guard.as_ref() {
            if let Some(canvas) = theme
                .get("entry")
                .and_then(|e| e.get("canvas"))
                .and_then(Value::as_str)
                .filter(|c| is_srgb_hex_color(c))
            {
                return opaque_hex(canvas);
            }
            if let Some(color) = theme
                .get("titleBarOverlay")
                .and_then(|o| o.get("color"))
                .and_then(Value::as_str)
                .filter(|c| is_srgb_hex_color(c) && !is_translucent_hex(c))
            {
                return opaque_hex(color);
            }
        }
        CANVAS_FAR_BACKGROUND_COLOR.into()
    }

    pub fn remembered_symbol_color(&self) -> String {
        if let Some(app) = self.appearance.lock().as_ref() {
            if let Some(fg) = app.raw.get("foreground").and_then(Value::as_str) {
                if is_srgb_hex_color(fg) {
                    return fg.to_string();
                }
            }
        }
        let guard = self.remembered_theme.lock();
        if let Some(theme) = guard.as_ref() {
            if let Some(sym) = theme
                .get("titleBarOverlay")
                .and_then(|o| o.get("symbolColor"))
                .and_then(Value::as_str)
                .filter(|c| is_srgb_hex_color(c))
            {
                return sym.to_string();
            }
        }
        INITIAL_SYMBOL_COLOR.into()
    }

    pub fn remembered_scheme(&self) -> String {
        if let Some(app) = self.appearance.lock().as_ref() {
            if app.scheme == "light" || app.scheme == "dark" {
                return app.scheme.clone();
            }
        }
        let guard = self.remembered_theme.lock();
        if let Some(theme) = guard.as_ref() {
            if let Some(s) = theme.get("theme").and_then(Value::as_str) {
                if s == "light" || s == "dark" {
                    return s.to_string();
                }
            }
        }
        "dark".into()
    }

    pub fn remembered_chrome_band(&self) -> i64 {
        self.remembered_theme
            .lock()
            .as_ref()
            .and_then(|t| t.get("chrome"))
            .and_then(|c| c.get("band"))
            .and_then(Value::as_i64)
            .filter(|&b| (24..=128).contains(&b))
            .unwrap_or(CONVERSATION_TOP_ROW)
    }

    pub fn remembered_entry_palette(&self) -> Option<Value> {
        self.remembered_theme
            .lock()
            .as_ref()
            .and_then(|t| t.get("entry"))
            .cloned()
    }

    pub fn save_chrome_band(&self, band: i64) {
        let mut guard = self.remembered_theme.lock();
        if let Some(obj) = guard.as_mut().and_then(Value::as_object_mut) {
            obj.insert("chrome".into(), json!({ "band": band }));
            let snapshot = Value::Object(obj.clone());
            drop(guard);
            self.save_theme_snapshot(&snapshot);
        }
    }

    fn load_theme_from_disk(&self) -> Option<Value> {
        let text = fs::read_to_string(&self.theme_path).ok()?;
        let mut parsed: Value = serde_json::from_str(&text).ok()?;
        let obj = parsed.as_object_mut()?;
        let theme_name = obj.get("theme")?.as_str()?;
        let retired = matches!(theme_name, "maritime" | "carbon")
            || (theme_name == "dark"
                && obj
                    .get("entry")
                    .and_then(|e| e.get("canvas"))
                    .and_then(Value::as_str)
                    .is_some_and(|c| c.eq_ignore_ascii_case(RETIRED_DARK_ENTRY_CANVAS)));
        if retired {
            let chrome = obj.get("chrome").cloned();
            let mut clean = Map::new();
            clean.insert("theme".into(), Value::String("dark".into()));
            clean.insert(
                "titleBarOverlay".into(),
                json!({
                    "color": CANVAS_FAR_BACKGROUND_COLOR,
                    "symbolColor": INITIAL_SYMBOL_COLOR,
                    "height": CONVERSATION_TOP_ROW,
                }),
            );
            if let Some(c) = chrome {
                clean.insert("chrome".into(), c);
            }
            return Some(Value::Object(clean));
        }
        Some(parsed)
    }

    fn save_theme_snapshot(&self, snapshot: &Value) {
        *self.remembered_theme.lock() = Some(snapshot.clone());
        let _guard = self.io_lock.lock();
        let Some(parent) = self.theme_path.parent() else { return };
        let _ = fs::create_dir_all(parent);
        let tmp = self.theme_path.with_extension("json.tmp");
        if let Ok(text) = serde_json::to_string(snapshot) {
            if fs::write(&tmp, format!("{text}\n")).is_ok() {
                let _ = fs::rename(&tmp, &self.theme_path);
            }
        }
    }
}

#[allow(dead_code)]
fn is_valid_startup_console_key(key: &str) -> bool {
    if key == "home" {
        return true;
    }
    key.len() == 36
        && key
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f' | b'-'))
}

fn is_translucent_hex(color: &str) -> bool {
    let bytes = color.as_bytes();
    if bytes.len() == 9 {
        !bytes[7..9].eq_ignore_ascii_case(b"ff")
    } else {
        false
    }
}

fn opaque_hex(color: &str) -> String {
    if color.len() == 9 && color.starts_with('#') {
        color[..7].to_string()
    } else {
        color.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_state_preserves_foreign_sections() {
        let tmp = std::env::temp_dir().join(format!("fleet-state-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        fs::write(
            tmp.join("desktop-state.json"),
            r#"{"zoomLevel":1.5,"locale":"ko-KR","browserStrip":{"pinned":true,"orientation":"vertical","autoExpand":false},"companion":{"enabled":true}}"#,
        )
        .unwrap();

        let store = DesktopStateStore::new(&tmp);
        assert_eq!(store.locale(), "ko-KR");
        assert_eq!(store.load_zoom_level(), 1.5);
        assert_eq!(
            store.load_section("companion").and_then(|v| v.get("enabled").and_then(Value::as_bool)),
            Some(true)
        );

        store.save_window_state(SavedWindowState {
            x: 100.0,
            y: 80.0,
            width: 1200.0,
            height: 800.0,
            maximized: false,
        });
        // Foreign section browserStrip must still be intact.
        assert!(store.load_section("browserStrip").is_some());
        assert_eq!(store.load_window_state().unwrap().width, 1200.0);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn clamps_zoom_and_computes_factor() {
        assert_eq!(clamp_zoom_level(10.0), 3.0);
        assert_eq!(clamp_zoom_level(-5.0), -3.0);
        assert_eq!(clamp_zoom_level(f64::NAN), 0.0);
        assert!((zoom_factor_for_level(0.0) - 1.0).abs() < 1e-9);
        assert!((zoom_factor_for_level(1.0) - 1.2).abs() < 1e-9);
    }
}
