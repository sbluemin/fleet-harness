//! Main window geometry restoration, macOS traffic light placement, zoom controls,
//! native window drag, titlebar cutouts/state events, and external/local file opening.
//! Ports `window-state.ts`, `window-policy.ts`, `console-controls.ts`, and `own-screen-controller.ts` window parts.

use std::{
    fs,
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use parking_lot::Mutex;
use serde_json::{json, Value};
use tauri::{LogicalPosition, LogicalSize, Manager, WebviewWindow};

use crate::core::{
    bridge::To,
    ctx::Ctx,
    hub::Fact,
    types::Role,
    Result,
};
use super::state::{
    clamp_zoom_level, zoom_factor_for_level, DesktopStateStore, SavedWindowState, ZOOM_STEP,
};

pub const DEFAULT_WINDOW_WIDTH: f64 = 1440.0;
pub const DEFAULT_WINDOW_HEIGHT: f64 = 900.0;
pub const MIN_WINDOW_WIDTH: f64 = 900.0;
pub const MIN_WINDOW_HEIGHT: f64 = 560.0;
const WORK_AREA_SHARE: f64 = 0.9;
const MIN_VISIBLE_WIDTH: f64 = 200.0;
const MIN_VISIBLE_HEIGHT: f64 = 100.0;
const SAVE_DEBOUNCE_MS: u64 = 400;

/// macOS traffic lights geometry (runtime/fleet-protocol/desktop/chrome.ts).
pub const MACOS_TRAFFIC_LIGHTS_LEFT: f64 = 16.0;
pub const MACOS_TRAFFIC_LIGHTS_SPAN: f64 = 60.0;
pub const MACOS_TRAFFIC_LIGHTS_RIGHT: f64 = 16.0;
pub const MACOS_TRAFFIC_LIGHTS_HEIGHT: f64 = 14.0;

/// Windows WCO caption button strip constants (window-policy.ts & own-screen-controller.ts).
pub const WINDOWS_CAPTION_BUTTONS_WIDTH_DIP: f64 = 138.0;
pub const TRANSPARENT_TITLE_BAR_OVERLAY_COLOR: &str = "#00000000";
pub const DARK_VEIL_SYMBOL_COLOR: &str = "#a7a7a7";
pub const LIGHT_VEIL_SYMBOL_COLOR: &str = "#1c1c1c";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedTitleBarOverlay {
    pub color: String,
    pub symbol_color: String,
    pub height: i64,
}

/// Exact port of `title-bar-overlay-refresh.ts zoomedOverlayHeight`.
pub fn zoomed_overlay_height(height: i64, zoom_factor: f64) -> i64 {
    if !(zoom_factor > 0.0) || !zoom_factor.is_finite() {
        return height.max(1);
    }
    ((height as f64) * zoom_factor).round().max(1.0) as i64
}

/// Exact port of `window-policy.ts resolveWindowsTitleBarOverlay`.
pub fn resolve_windows_title_bar_overlay(
    symbol_color: Option<&str>,
    height: i64,
    startup_veil_active: bool,
    startup_veil_scheme: Option<&str>,
) -> ResolvedTitleBarOverlay {
    let symbol = if startup_veil_active {
        if startup_veil_scheme == Some("light") {
            LIGHT_VEIL_SYMBOL_COLOR.to_string()
        } else {
            DARK_VEIL_SYMBOL_COLOR.to_string()
        }
    } else {
        symbol_color
            .filter(|s| !s.is_empty())
            .unwrap_or(DARK_VEIL_SYMBOL_COLOR)
            .to_string()
    };
    ResolvedTitleBarOverlay {
        color: TRANSPARENT_TITLE_BAR_OVERLAY_COLOR.into(),
        symbol_color: symbol,
        height,
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct InitialWindow {
    pub bounds: Rect,
    pub maximized: bool,
}

pub fn resolve_initial_window(
    saved: Option<SavedWindowState>,
    work_areas: &[Rect],
    primary_work_area: Rect,
) -> InitialWindow {
    if let Some(saved) = saved {
        let saved_rect = Rect {
            x: saved.x,
            y: saved.y,
            width: saved.width,
            height: saved.height,
        };
        let mut best: Option<(Rect, f64)> = None;
        for &area in work_areas {
            let (ow, oh) = intersection(saved_rect, area);
            if ow >= MIN_VISIBLE_WIDTH && oh >= MIN_VISIBLE_HEIGHT {
                let score = ow * oh;
                if best.is_none_or(|(_, s)| score > s) {
                    best = Some((area, score));
                }
            }
        }
        if let Some((host, _)) = best {
            let width = saved.width.round().min(host.width).max(MIN_WINDOW_WIDTH);
            let height = saved.height.round().min(host.height).max(MIN_WINDOW_HEIGHT);
            return InitialWindow {
                bounds: Rect {
                    x: fit_within(saved.x.round(), width, host.x, host.width),
                    y: fit_within(saved.y.round(), height, host.y, host.height),
                    width,
                    height,
                },
                maximized: saved.maximized,
            };
        }
    }
    let width = (primary_work_area.width * WORK_AREA_SHARE)
        .floor()
        .min(DEFAULT_WINDOW_WIDTH)
        .max(MIN_WINDOW_WIDTH);
    let height = (primary_work_area.height * WORK_AREA_SHARE)
        .floor()
        .min(DEFAULT_WINDOW_HEIGHT)
        .max(MIN_WINDOW_HEIGHT);
    InitialWindow {
        bounds: Rect {
            x: (primary_work_area.x + (primary_work_area.width - width) / 2.0).round(),
            y: (primary_work_area.y + (primary_work_area.height - height) / 2.0).round(),
            width,
            height,
        },
        maximized: false,
    }
}

fn fit_within(position: f64, size: f64, start: f64, extent: f64) -> f64 {
    position.min(start + extent - size).max(start)
}

fn intersection(a: Rect, b: Rect) -> (f64, f64) {
    let w = (a.x + a.width).min(b.x + b.width) - a.x.max(b.x);
    let h = (a.y + a.height).min(b.y + b.height) - a.y.max(b.y);
    (w, h)
}

/// Computes macOS traffic light origin `(x, y)` in top-left DIP coordinates.
pub fn traffic_light_position(zoom_factor: f64, band: i64) -> (f64, f64) {
    let factor = if zoom_factor > 0.0 { zoom_factor } else { 1.0 };
    let y = (((band as f64) * factor - MACOS_TRAFFIC_LIGHTS_HEIGHT) / 2.0)
        .round()
        .max(0.0);
    (MACOS_TRAFFIC_LIGHTS_LEFT, y)
}

/// Computes `BridgeTitleBarCutouts` JSON matching `own-screen-controller.ts`.
pub fn compute_title_bar_cutouts(fullscreen: bool, zoom_factor: f64, band_height: i64) -> Value {
    let platform = if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win32"
    } else {
        "linux"
    };
    compute_title_bar_cutouts_for(platform, fullscreen, zoom_factor, band_height)
}

pub fn compute_title_bar_cutouts_for(
    platform: &str,
    fullscreen: bool,
    zoom_factor: f64,
    band_height: i64,
) -> Value {
    let factor = if zoom_factor > 0.0 { zoom_factor } else { 1.0 };
    if fullscreen {
        return json!({
            "bandHeight": band_height,
            "leading": null,
            "trailing": null,
        });
    }
    if platform == "darwin" {
        let leading_dip =
            MACOS_TRAFFIC_LIGHTS_LEFT + MACOS_TRAFFIC_LIGHTS_SPAN + MACOS_TRAFFIC_LIGHTS_RIGHT;
        return json!({
            "bandHeight": band_height,
            "leading": {
                "width": (leading_dip / factor).ceil() as i64,
                "height": band_height,
            },
            "trailing": null,
        });
    }
    if platform == "win32" {
        return json!({
            "bandHeight": band_height,
            "leading": null,
            "trailing": {
                "width": (WINDOWS_CAPTION_BUTTONS_WIDTH_DIP / factor).ceil() as i64,
                "height": band_height,
            },
        });
    }
    json!({
        "bandHeight": band_height,
        "leading": null,
        "trailing": null,
    })
}

pub struct WindowController {
    ctx: Ctx,
    state: Arc<DesktopStateStore>,
    band_height: AtomicI64,
    backdrop_transparent: AtomicBool,
    zoom_level: Mutex<f64>,
    handoff_pending: AtomicBool,
    console_ready: AtomicBool,
    quitting: AtomicBool,
    start_maximized: AtomicBool,
    normal_bounds: Mutex<Option<Rect>>,
    save_seq: AtomicU64,
    last_window_state_json: Mutex<String>,
    last_cutouts_json: Mutex<String>,
    /// Native button horizontal offsets relative to the close button, captured once on macOS.
    button_dx: Arc<Mutex<Option<(f64, f64)>>>,
}

impl WindowController {
    pub fn new(ctx: Ctx, state: Arc<DesktopStateStore>) -> Arc<Self> {
        let saved_band = state.remembered_chrome_band();
        let saved_zoom = state.load_zoom_level();
        Arc::new(Self {
            ctx,
            state,
            band_height: AtomicI64::new(saved_band),
            backdrop_transparent: AtomicBool::new(false),
            zoom_level: Mutex::new(saved_zoom),
            handoff_pending: AtomicBool::new(true),
            console_ready: AtomicBool::new(false),
            quitting: AtomicBool::new(false),
            start_maximized: AtomicBool::new(false),
            normal_bounds: Mutex::new(None),
            save_seq: AtomicU64::new(0),
            last_window_state_json: Mutex::new(String::new()),
            last_cutouts_json: Mutex::new(String::new()),
            button_dx: Arc::new(Mutex::new(None)),
        })
    }

    pub fn band_height(&self) -> i64 {
        self.band_height.load(Ordering::SeqCst)
    }

    pub fn zoom_level(&self) -> f64 {
        *self.zoom_level.lock()
    }

    pub fn zoom_factor(&self) -> f64 {
        zoom_factor_for_level(self.zoom_level())
    }

    pub fn pending_zoom_level(&self) -> Option<f64> {
        if self.handoff_pending.load(Ordering::SeqCst) {
            Some(self.state.load_zoom_level())
        } else {
            None
        }
    }

    #[allow(dead_code)]
    pub fn log_error(&self, msg: impl AsRef<str>) {
        self.ctx.log.error(msg.as_ref());
    }

    pub fn console_ready(&self) -> bool {
        self.console_ready.load(Ordering::SeqCst)
    }

    pub fn mark_quitting(&self) {
        self.quitting.store(true, Ordering::SeqCst);
    }

    pub fn is_quitting(&self) -> bool {
        self.quitting.load(Ordering::SeqCst)
    }

    pub fn main_window(&self) -> Option<WebviewWindow> {
        self.ctx.app.get_webview_window("main")
    }

    /// Creates the hidden main window with restored geometry, theme background, and native chrome.
    pub fn create_main_window(self: &Arc<Self>, shim: &str) -> Result<WebviewWindow> {
        let (work_areas, primary) = query_work_areas();
        let saved = self.state.load_window_state();
        let initial = resolve_initial_window(saved, &work_areas, primary);
        *self.normal_bounds.lock() = Some(initial.bounds);

        let builder = self
            .ctx
            .host
            .window_blank("main", Role::Main, self.ctx.hub.clone(), shim)
            .title(crate::core::env::PRODUCT_NAME)
            .position(initial.bounds.x - HIDDEN_FRAME_DIP, initial.bounds.y)
            .inner_size(initial.bounds.width, initial.bounds.height)
            .min_inner_size(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)
            .visible(false)
            .focused(!self.ctx.env.start_inactive);
        #[cfg(target_os = "macos")]
        let builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
        #[cfg(target_os = "windows")]
        let builder = {
            let mut b = builder.decorations(false);
            if let Some(icon) = super::tray::load_window_icon(&self.ctx) {
                b = b.icon(icon)?;
            }
            b
        };
        let window = builder.build()?;

        // Defer maximize until `show_initial_entry_window` so Win32 `SW_MAXIMIZE` does not
        // reveal a blank main window before the startup entry veil has loaded and painted.
        self.start_maximized.store(initial.maximized, Ordering::SeqCst);

        let canvas_hex = self.state.remembered_canvas_color();
        self.apply_window_background(&window, &canvas_hex);
        #[cfg(target_os = "windows")]
        {
            let scheme = self.state.remembered_scheme();
            let symbol = self.state.remembered_symbol_color();
            super::window_windows::attach_main_window(&window, self.clone(), &scheme, &symbol);
        }
        self.place_traffic_lights_on(&window);
        self.install_window_listeners(&window);
        Ok(window)
    }

    fn install_window_listeners(self: &Arc<Self>, window: &WebviewWindow) {
        let ctrl = self.clone();
        let win_handle = window.clone();
        window.on_window_event(move |event| match event {
            tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Moved(_) => {
                ctrl.capture_normal_bounds(&win_handle);
                ctrl.schedule_save_window_state();
                ctrl.place_traffic_lights_on(&win_handle);
                #[cfg(target_os = "windows")]
                {
                    let fs = win_handle.is_fullscreen().unwrap_or(false);
                    super::window_windows::set_fullscreen_state(fs);
                }
                ctrl.emit_window_state_if_changed();
                ctrl.emit_cutouts_if_changed();
            }
            tauri::WindowEvent::Focused(_) => {
                ctrl.emit_window_state_if_changed();
            }
            tauri::WindowEvent::CloseRequested { api, .. } => {
                ctrl.flush_window_state(&win_handle);
                if !ctrl.is_quitting() {
                    api.prevent_close();
                    let _ = win_handle.hide();
                    #[cfg(target_os = "windows")]
                    super::window_windows::refresh_caption_overlay();
                    ctrl.ctx.hub.announce(Fact::MainWindowVisible(false));
                }
            }
            tauri::WindowEvent::Destroyed => {
                ctrl.ctx.host.closed("main");
            }
            _ => {}
        });
    }

    /// Navigates the main window from `/__fleet/blank` to `fleet-desktop://app/index.html`.
    pub fn open_main_document(&self) -> Result<()> {
        self.ctx.host.open_document("main", Role::Main)
    }

    pub fn show_main_window(&self) {
        let Some(window) = self.main_window() else { return };
        if self.console_ready() && is_blank_document(&window) {
            let _ = self.ctx.host.open_document("main", Role::Main);
        }
        let _ = window.unminimize();
        if self.ctx.env.start_inactive {
            show_window_inactive(&window);
        } else {
            let _ = window.show();
            let _ = window.set_focus();
            #[cfg(target_os = "windows")]
            super::veil_windows::focus_active_webview(&self.ctx.app);
        }
        self.place_traffic_lights_on(&window);
        #[cfg(target_os = "windows")]
        super::window_windows::refresh_caption_overlay();
        self.ctx.hub.announce(Fact::MainWindowVisible(true));
        self.emit_window_state_if_changed();
    }

    pub fn show_initial_entry_window(&self) {
        let Some(window) = self.main_window() else { return };
        let maximize = self.start_maximized.swap(false, Ordering::SeqCst);
        if self.ctx.env.start_inactive {
            show_window_inactive(&window);
        } else {
            // On a hidden window `maximize` only records the state on Windows (tao); `show` then opens it maximized.
            if maximize { let _ = window.maximize(); }
            let _ = window.show();
            let _ = window.set_focus();
        }
        self.place_traffic_lights_on(&window);
        #[cfg(target_os = "windows")]
        super::window_windows::refresh_caption_overlay();
        self.ctx.hub.announce(Fact::MainWindowVisible(true));
    }

    pub fn hide_main_window(&self) {
        if let Some(window) = self.main_window() {
            let _ = window.hide();
            #[cfg(target_os = "windows")]
            super::window_windows::refresh_caption_overlay();
            self.ctx.hub.announce(Fact::MainWindowVisible(false));
        }
    }

    pub fn is_visible(&self) -> bool {
        self.main_window()
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false)
    }

    pub fn bounds_dip(&self) -> Option<(f64, f64, f64, f64)> {
        let window = self.main_window()?;
        read_window_bounds_dip(&window).map(|r| (r.x, r.y, r.width, r.height))
    }

    /// Called once the entry veil has finished handoff and Console is live.
    pub fn on_console_loaded(&self) {
        self.handoff_pending.store(false, Ordering::SeqCst);
        self.console_ready.store(true, Ordering::SeqCst);
        let saved_level = self.state.load_zoom_level();
        self.apply_zoom_level(saved_level, false);
        self.emit_window_state_if_changed();
        self.emit_cutouts_if_changed();
    }

    /// Applies saved zoom before the first paint of the screen document.
    pub fn apply_saved_zoom_for_handoff(&self) {
        let saved_level = self.state.load_zoom_level();
        *self.zoom_level.lock() = saved_level;
        let factor = zoom_factor_for_level(saved_level);
        if let Some(window) = self.main_window() {
            let _ = window.set_zoom(factor);
            self.place_traffic_lights_on(&window);
        }
    }

    pub fn zoom_in(&self) {
        if !self.console_ready() {
            return;
        }
        self.apply_zoom_level(self.zoom_level() + ZOOM_STEP, true);
    }

    pub fn zoom_out(&self) {
        if !self.console_ready() {
            return;
        }
        self.apply_zoom_level(self.zoom_level() - ZOOM_STEP, true);
    }

    pub fn actual_size(&self) {
        if !self.console_ready() {
            return;
        }
        self.apply_zoom_level(0.0, true);
    }

    pub fn reload_console(&self) {
        if !self.console_ready() {
            return;
        }
        if let Some(window) = self.main_window() {
            if is_blank_document(&window) {
                let _ = self.ctx.host.open_document("main", Role::Main);
            } else {
                let _ = window.eval("window.location.reload()");
            }
        }
    }

    fn apply_zoom_level(&self, next_level: f64, persist: bool) {
        let clamped = clamp_zoom_level(next_level);
        *self.zoom_level.lock() = clamped;
        if persist {
            self.state.save_zoom_level(clamped);
        }
        let factor = zoom_factor_for_level(clamped);
        if let Some(window) = self.main_window() {
            let _ = window.set_zoom(factor);
            self.place_traffic_lights_on(&window);
        }
        #[cfg(target_os = "windows")]
        super::window_windows::refresh_caption_overlay();
        self.emit_cutouts_if_changed();
        self.ctx.hub.announce(Fact::ZoomChanged(factor));
    }

    pub fn set_band_height(&self, height: i64) {
        let clamped = height.clamp(24, 128);
        self.band_height.store(clamped, Ordering::SeqCst);
        self.state.save_chrome_band(clamped);
        if let Some(window) = self.main_window() {
            self.place_traffic_lights_on(&window);
        }
        #[cfg(target_os = "windows")]
        super::window_windows::refresh_caption_overlay();
        self.emit_cutouts_if_changed();
    }

    pub fn set_backdrop_transparent(&self, transparent: bool) {
        self.backdrop_transparent.store(transparent, Ordering::SeqCst);
    }

    pub fn set_appearance(&self, scheme: &str, background_hex: &str, foreground_hex: &str) {
        self.set_background_hex(background_hex);
        #[cfg(target_os = "windows")]
        super::window_windows::update_appearance(scheme, foreground_hex);
        #[cfg(not(target_os = "windows"))]
        let _ = (scheme, foreground_hex);
    }

    pub fn set_startup_veil_chrome(&self, active: bool, scheme: Option<&str>) {
        #[cfg(target_os = "windows")]
        super::window_windows::set_startup_veil_state(active, scheme);
        #[cfg(not(target_os = "windows"))]
        let _ = (active, scheme);
    }

    pub fn set_background_hex(&self, hex: &str) {
        if let Some(window) = self.main_window() {
            self.apply_window_background(&window, hex);
        }
    }

    pub fn read_window_state_json(&self) -> Value {
        let Some(window) = self.main_window() else {
            return json!({ "fullscreen": false, "maximized": false, "focused": false });
        };
        json!({
            "fullscreen": window.is_fullscreen().unwrap_or(false),
            "maximized": window.is_maximized().unwrap_or(false),
            "focused": window.is_focused().unwrap_or(false),
        })
    }

    pub fn read_cutouts_json(&self) -> Value {
        let fullscreen = self
            .main_window()
            .and_then(|w| w.is_fullscreen().ok())
            .unwrap_or(false);
        compute_title_bar_cutouts(fullscreen, self.zoom_factor(), self.band_height())
    }

    pub fn bootstrap_window_section(&self) -> Value {
        json!({
            "state": self.read_window_state_json(),
            "insets": { "top": 0, "right": 0, "bottom": 0, "left": 0 },
            "titleBar": {
                "supported": cfg!(any(target_os = "macos", target_os = "windows")),
                "supportsBackdropTransparent": cfg!(target_os = "windows"),
                "cutouts": self.read_cutouts_json(),
            }
        })
    }

    pub fn emit_window_state_if_changed(&self) {
        let next = self.read_window_state_json();
        let serialized = next.to_string();
        let mut last = self.last_window_state_json.lock();
        if *last == serialized {
            return;
        }
        *last = serialized;
        drop(last);
        self.ctx
            .bridge
            .emit("shell.windowStateChanged", next, To::Label("main"));
    }

    pub fn emit_cutouts_if_changed(&self) {
        let next = self.read_cutouts_json();
        let serialized = next.to_string();
        let mut last = self.last_cutouts_json.lock();
        if *last == serialized {
            return;
        }
        *last = serialized;
        drop(last);
        self.ctx
            .bridge
            .emit("shell.titleBarCutoutsChanged", next, To::Label("main"));
    }

    /// Starts native macOS window dragging on the caller's window using the current NSEvent (`shell.windowStartDrag`).
    pub fn start_window_drag(&self, label: &str) {
        let Some(window) = self.ctx.app.get_webview_window(label) else { return };
        #[cfg(target_os = "macos")]
        {
            let _ = window.with_webview(|view| unsafe {
                use objc2::MainThreadMarker;
                use objc2_app_kit::{NSApplication, NSWindow};
                let Some(mtm) = MainThreadMarker::new() else { return };
                let ns_window: &NSWindow = &*view.ns_window().cast();
                let app = NSApplication::sharedApplication(mtm);
                if let Some(event) = app.currentEvent() {
                    ns_window.performWindowDragWithEvent(&event);
                }
            });
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = window.start_dragging();
        }
    }

    pub fn minimize(&self) {
        if let Some(window) = self.main_window() {
            let _ = window.minimize();
        }
    }

    pub fn toggle_maximize(&self) {
        if let Some(window) = self.main_window() {
            if window.is_maximized().unwrap_or(false) {
                let _ = window.unmaximize();
            } else {
                let _ = window.maximize();
            }
        }
    }

    pub fn close_main(&self) {
        if let Some(window) = self.main_window() {
            let _ = window.close();
        }
    }

    fn capture_normal_bounds(&self, window: &WebviewWindow) {
        let maximized = window.is_maximized().unwrap_or(false);
        let fullscreen = window.is_fullscreen().unwrap_or(false);
        let minimized = window.is_minimized().unwrap_or(false);
        if maximized || fullscreen || minimized {
            return;
        }
        // Maximizing reports the move before tao updates its own flag: ask the window itself.
        #[cfg(target_os = "windows")]
        if super::window_windows::is_zoomed_or_iconic(window) {
            return;
        }
        if let Some(rect) = read_window_bounds_dip(window) {
            *self.normal_bounds.lock() = Some(rect);
        }
    }

    fn schedule_save_window_state(self: &Arc<Self>) {
        let seq = self.save_seq.fetch_add(1, Ordering::SeqCst) + 1;
        let ctrl = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(SAVE_DEBOUNCE_MS)).await;
            if ctrl.save_seq.load(Ordering::SeqCst) != seq {
                return;
            }
            if let Some(win) = ctrl.main_window() {
                ctrl.flush_window_state(&win);
            }
        });
    }

    pub fn flush_window_state(&self, window: &WebviewWindow) {
        let maximized = window.is_maximized().unwrap_or(false);
        let fullscreen = window.is_fullscreen().unwrap_or(false);
        if !maximized && !fullscreen {
            self.capture_normal_bounds(window);
        }
        let rect = *self.normal_bounds.lock();
        if let Some(rect) = rect {
            self.state.save_window_state(SavedWindowState {
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
                maximized,
            });
        }
    }

    pub fn place_traffic_lights_on(&self, _window: &WebviewWindow) {
        #[cfg(target_os = "macos")]
        {
            let window = _window;
            if window.is_fullscreen().unwrap_or(false) {
                return;
            }
            let zoom_factor = self
                .pending_zoom_level()
                .map(zoom_factor_for_level)
                .unwrap_or_else(|| self.zoom_factor());
            let (target_x, target_y) = traffic_light_position(zoom_factor, self.band_height());
            let dx_out = self.button_dx.clone();
            let _ = window.with_webview(move |view| unsafe {
                use objc2_app_kit::{NSWindow, NSWindowButton};
                use objc2_foundation::{NSPoint, NSRect, NSSize};

                let ns_window: &NSWindow = &*view.ns_window().cast();
                let Some(close) = ns_window.standardWindowButton(NSWindowButton::CloseButton) else {
                    return;
                };
                let Some(mini) = ns_window.standardWindowButton(NSWindowButton::MiniaturizeButton) else {
                    return;
                };
                let Some(zoom) = ns_window.standardWindowButton(NSWindowButton::ZoomButton) else {
                    return;
                };
                let Some(titlebar) = close.superview() else { return };
                let Some(container) = titlebar.superview() else { return };

                let close_frame = close.frame();
                let mini_frame = mini.frame();
                let zoom_frame = zoom.frame();

                let (dx_mini, dx_zoom) = {
                    let mut guard = dx_out.lock();
                    *guard.get_or_insert_with(|| {
                        (
                            (mini_frame.origin.x - close_frame.origin.x).max(16.0),
                            (zoom_frame.origin.x - close_frame.origin.x).max(32.0),
                        )
                    })
                };

                let win_frame = ns_window.frame();
                let btn_h = close_frame.size.height.max(MACOS_TRAFFIC_LIGHTS_HEIGHT);
                let needed_h = (target_y + btn_h + 6.0).max(28.0);

                let mut c_frame = container.frame();
                c_frame.size.height = needed_h;
                c_frame.origin.y = win_frame.size.height - needed_h;
                container.setFrame(c_frame);

                titlebar.setFrame(NSRect::new(
                    NSPoint::new(0.0, 0.0),
                    NSSize::new(c_frame.size.width, needed_h),
                ));

                let btn_y = if titlebar.isFlipped() {
                    target_y
                } else {
                    (needed_h - target_y - btn_h).max(0.0)
                };

                close.setFrameOrigin(NSPoint::new(target_x, btn_y));
                mini.setFrameOrigin(NSPoint::new(target_x + dx_mini, btn_y));
                zoom.setFrameOrigin(NSPoint::new(target_x + dx_zoom, btn_y));
            });
        }
    }

    fn apply_window_background(&self, window: &WebviewWindow, hex: &str) {
        #[cfg(target_os = "macos")]
        {
            let Some((r, g, b, a)) = parse_hex_rgba(hex) else { return };
            let _ = window.with_webview(move |view| unsafe {
                use objc2_app_kit::{NSColor, NSWindow};
                use objc2_web_kit::WKWebView;
                let color = NSColor::colorWithSRGBRed_green_blue_alpha(r, g, b, a);
                let ns_window: &NSWindow = &*view.ns_window().cast();
                ns_window.setBackgroundColor(Some(&color));
                let web: &WKWebView = &*view.inner().cast();
                web.setUnderPageBackgroundColor(Some(&color));
            });
        }
        #[cfg(target_os = "windows")]
        {
            if let Some((r, g, b, a)) = parse_hex_rgba_u8(hex) {
                let _ = window.set_background_color(Some(tauri::window::Color(r, g, b, a)));
            }
        }
    }

    /// Ensures the window's logical position/size matches macOS DIP coordinates cleanly.
    #[allow(dead_code)]
    pub fn set_bounds_dip(&self, rect: Rect) {
        if let Some(window) = self.main_window() {
            let _ = window.set_position(LogicalPosition::new(rect.x, rect.y));
            let _ = window.set_size(LogicalSize::new(rect.width, rect.height));
        }
    }
}

fn is_blank_document(window: &WebviewWindow) -> bool {
    match window.url() {
        Ok(url) => {
            let s = url.as_str();
            s.is_empty() || s == "about:blank" || url.path() == "/__fleet/blank"
        }
        Err(_) => true,
    }
}

fn show_window_inactive(window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        let _ = window.with_webview(|view| unsafe {
            use objc2_app_kit::NSWindow;
            let ns_window: &NSWindow = &*view.ns_window().cast();
            ns_window.orderBack(None);
        });
    }
    #[cfg(target_os = "windows")]
    {
        super::window_windows::show_window_inactive(window);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = window.show();
    }
}

/// Windows positions a window by its invisible resize border, 8 DIP outside the edge a person sees. Bounds are kept by the
/// visible edge, as in Electron: otherwise a window at the left edge counts as off screen and moves when it reopens.
const HIDDEN_FRAME_DIP: f64 = if cfg!(target_os = "windows") { 8.0 } else { 0.0 };

fn read_window_bounds_dip(window: &WebviewWindow) -> Option<Rect> {
    let scale = window.scale_factor().ok().filter(|&s| s > 0.0).unwrap_or(1.0);
    let pos = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    Some(Rect {
        x: pos.x as f64 / scale + HIDDEN_FRAME_DIP,
        y: pos.y as f64 / scale,
        width: size.width as f64 / scale,
        height: size.height as f64 / scale,
    })
}

fn query_work_areas() -> (Vec<Rect>, Rect) {
    let fallback = Rect {
        x: 0.0,
        y: 0.0,
        width: DEFAULT_WINDOW_WIDTH,
        height: DEFAULT_WINDOW_HEIGHT,
    };
    #[cfg(target_os = "macos")]
    {
        use objc2::MainThreadMarker;
        use objc2_app_kit::NSScreen;
        let Some(mtm) = MainThreadMarker::new() else {
            return (vec![fallback], fallback);
        };
        let screens = NSScreen::screens(mtm);
        if screens.is_empty() {
            return (vec![fallback], fallback);
        }
        let primary_screen = screens.objectAtIndex(0);
        let primary_full_h = primary_screen.frame().size.height;
        let to_top_left = |vis: objc2_foundation::NSRect| Rect {
            x: vis.origin.x,
            y: primary_full_h - (vis.origin.y + vis.size.height),
            width: vis.size.width,
            height: vis.size.height,
        };
        let primary = to_top_left(primary_screen.visibleFrame());
        let areas: Vec<Rect> = screens
            .iter()
            .map(|s| to_top_left(s.visibleFrame()))
            .collect();
        (areas, primary)
    }
    #[cfg(target_os = "windows")]
    {
        let _ = fallback;
        super::window_windows::query_work_areas()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        (vec![fallback], fallback)
    }
}

#[allow(dead_code)]
fn parse_hex_rgba(hex: &str) -> Option<(f64, f64, f64, f64)> {
    let (r, g, b, a) = parse_hex_rgba_u8(hex)?;
    Some((
        r as f64 / 255.0,
        g as f64 / 255.0,
        b as f64 / 255.0,
        a as f64 / 255.0,
    ))
}

pub fn parse_hex_rgba_u8(hex: &str) -> Option<(u8, u8, u8, u8)> {
    let raw = hex.strip_prefix('#')?;
    if raw.len() != 6 && raw.len() != 8 {
        return None;
    }
    let r = u8::from_str_radix(&raw[0..2], 16).ok()?;
    let g = u8::from_str_radix(&raw[2..4], 16).ok()?;
    let b = u8::from_str_radix(&raw[4..6], 16).ok()?;
    let a = if raw.len() == 8 {
        u8::from_str_radix(&raw[6..8], 16).ok()?
    } else {
        255
    };
    Some((r, g, b, a))
}

// ---------- External URL & local chat document opening (I6) ----------

const MAX_EXTERNAL_URL_LENGTH: usize = 4096;

pub fn is_allowed_external_url(raw: &str) -> bool {
    if raw.is_empty()
        || raw.len() > MAX_EXTERNAL_URL_LENGTH
        || raw
            .chars()
            .any(|c| c.is_whitespace() || (c as u32) <= 0x1f || (c as u32) == 0x7f)
    {
        return false;
    }
    let Ok(parsed) = url::Url::parse(raw) else {
        return false;
    };
    matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_some_and(|h| !h.is_empty())
}

pub fn open_external_url(raw: &str) -> std::result::Result<(), String> {
    if !is_allowed_external_url(raw) {
        return Err("invalid_url".into());
    }
    open_with_os_default(raw).map_err(|_| "open_external_failed".into())
}

pub fn open_folder_in_os(dir: &Path) {
    let _ = fs::create_dir_all(dir);
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("/usr/bin/open").arg(dir).spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer.exe").arg(dir).spawn();
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = std::process::Command::new("xdg-open").arg(dir).spawn();
    }
}

fn open_with_os_default(target: &str) -> std::result::Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("/usr/bin/open")
            .arg(target)
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() { Ok(()) } else { Err("open_failed".into()) }
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: *mut std::ffi::c_void,
                operation: *const u16,
                file: *const u16,
                parameters: *const u16,
                directory: *const u16,
                show_cmd: i32,
            ) -> isize;
        }
        let op: Vec<u16> = std::ffi::OsStr::new("open").encode_wide().chain(Some(0)).collect();
        let file: Vec<u16> = std::ffi::OsStr::new(target).encode_wide().chain(Some(0)).collect();
        let rc = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                op.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1, // SW_SHOWNORMAL
            )
        };
        if rc > 32 { Ok(()) } else { Err(format!("shell_execute_failed:{rc}")) }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let status = std::process::Command::new("xdg-open")
            .arg(target)
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() { Ok(()) } else { Err("open_failed".into()) }
    }
}

/// Exact port of `runtime/fleet-protocol/features/workspace/shared/chat-file.ts` `isChatDocument`.
pub fn is_chat_document(raw_path: &str) -> bool {
    let normalized = raw_path.replace('\\', "/");
    if normalized.starts_with("//") {
        return false;
    }
    let without_drive = if normalized.len() >= 3
        && normalized.as_bytes()[0].is_ascii_alphabetic()
        && normalized.as_bytes()[1] == b':'
        && normalized.as_bytes()[2] == b'/'
    {
        &normalized[3..]
    } else {
        normalized.as_str()
    };
    if without_drive
        .chars()
        .any(|c| (c as u32) <= 0x1f || (c as u32) == 0x7f || c == ':')
    {
        return false;
    }
    let lower = normalized.to_ascii_lowercase();
    for bundle_ext in [
        ".app/",
        ".bundle/",
        ".workflow/",
        ".pkg/",
        ".framework/",
        ".plugin/",
        ".xpc/",
        ".appex/",
    ] {
        if lower.contains(bundle_ext) {
            return false;
        }
    }
    let allowed_exts = [
        ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".odp", ".rtf",
        ".pages", ".numbers", ".key", ".epub",
    ];
    allowed_exts.iter().any(|ext| lower.ends_with(ext))
}

/// Opens a validated local chat document, rejecting non-regular files, executables, and symlinks.
pub fn open_local_chat_path(raw_path: &str) -> std::result::Result<(), &'static str> {
    let path = Path::new(raw_path);
    if !path.is_absolute() || !is_chat_document(raw_path) {
        return Err("unsupported");
    }
    let meta = fs::symlink_metadata(path).map_err(|_| "unsupported")?;
    if !meta.file_type().is_file() {
        return Err("unsupported");
    }
    #[cfg(unix)]
    if meta.permissions().mode() & 0o111 != 0 {
        return Err("unsupported");
    }
    let real = fs::canonicalize(path).map_err(|_| "unsupported")?;
    let real_str = real.to_str().ok_or("unsupported")?;
    // Strip Windows verbatim prefix `\\?\` when comparing against the user's path.
    let cmp_real = real_str.strip_prefix(r"\\?\").unwrap_or(real_str);
    let same_path = if cfg!(target_os = "windows") {
        cmp_real.eq_ignore_ascii_case(raw_path)
    } else {
        cmp_real == raw_path
    };
    if !same_path || !is_chat_document(cmp_real) {
        return Err("unsupported");
    }
    open_with_os_default(cmp_real).map_err(|_| "failed")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_initial_window_within_work_area_and_falls_back_offscreen() {
        let primary = Rect { x: 0.0, y: 25.0, width: 1728.0, height: 1092.0 };
        let initial = resolve_initial_window(None, &[primary], primary);
        assert_eq!(initial.bounds.width, 1440.0);
        assert_eq!(initial.bounds.height, 900.0);
        assert!(!initial.maximized);

        // Off-screen saved window falls back to centered primary.
        let offscreen = SavedWindowState {
            x: 5000.0,
            y: 5000.0,
            width: 1000.0,
            height: 700.0,
            maximized: true,
        };
        let reset = resolve_initial_window(Some(offscreen), &[primary], primary);
        assert_eq!(reset.bounds.width, 1440.0);
        assert!(!reset.maximized);

        // Partially overhanging window is clamped inside work area.
        let overhanging = SavedWindowState {
            x: 1000.0,
            y: 50.0,
            width: 1000.0,
            height: 700.0,
            maximized: false,
        };
        let clamped = resolve_initial_window(Some(overhanging), &[primary], primary);
        assert_eq!(clamped.bounds.x, 728.0);
        assert_eq!(clamped.bounds.width, 1000.0);
    }

    #[test]
    fn traffic_lights_and_cutouts_follow_zoom() {
        assert_eq!(traffic_light_position(1.0, super::super::state::CONVERSATION_TOP_ROW), (16.0, 19.0));
        assert_eq!(traffic_light_position(1.2, super::super::state::CONVERSATION_TOP_ROW), (16.0, 24.0));

        let normal = compute_title_bar_cutouts_for("darwin", false, 1.0, 52);
        assert_eq!(normal["leading"]["width"], 92);
        assert!(normal["trailing"].is_null());
        let full = compute_title_bar_cutouts_for("darwin", true, 1.0, 52);
        assert!(full["leading"].is_null());

        let win = compute_title_bar_cutouts_for("win32", false, 1.0, 52);
        assert!(win["leading"].is_null());
        assert_eq!(win["trailing"]["width"], 138);
        assert_eq!(win["trailing"]["height"], 52);
        assert_eq!(zoomed_overlay_height(52, 1.2), 62);
        let veil_light = resolve_windows_title_bar_overlay(Some("#a7a7a7"), 52, true, Some("light"));
        assert_eq!(veil_light.color, "#00000000");
        assert_eq!(veil_light.symbol_color, "#1c1c1c");
        let live = resolve_windows_title_bar_overlay(Some("#eaeaea"), 52, false, Some("light"));
        assert_eq!(live.symbol_color, "#eaeaea");
    }

    #[test]
    fn chat_document_filter_rejects_scripts_and_bundles() {
        assert!(is_chat_document("/Users/test/report.pdf"));
        assert!(is_chat_document("/Users/test/deck.KEY"));
        assert!(is_chat_document(r"C:\Users\test\report.pdf"));
        assert!(!is_chat_document(r"C:\Users\test\report.pdf:stream"));
        assert!(!is_chat_document("/Users/test/run.sh"));
        assert!(!is_chat_document("/Users/test/Evil.app/Contents/doc.pdf"));
        assert!(!is_chat_document("//server/share/doc.pdf"));
    }
}
