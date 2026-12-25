//! Companion controller: overlay & chat windows, click-through pointer polling,
//! global shortcut, display/space/fullscreen/power lifecycle, and native menu state.
//! Ports runtime/fleet-desktop/src/companion-controller.ts.

use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use parking_lot::Mutex;
use serde_json::{json, Value};
use tauri::{Manager, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tokio_util::sync::CancellationToken;

use crate::core::{
    bridge::To,
    ctx::Ctx,
    hub::Fact,
    ports,
    types::{ConnectionInfo, Role},
};

use super::{
    platform::{self, DisplayInfo},
    types::*,
};

pub const OVERLAY_LABEL: &str = "companion-overlay";
pub const CHAT_LABEL: &str = "companion-chat";

const SPACE_SWITCH_BLUR_MS: u64 = 500;
const POINTER_POLL_ACTIVE_MS: u64 = 50;
const POINTER_POLL_IDLE_1_MS: u64 = 200;
const POINTER_POLL_IDLE_2_MS: u64 = 350;
const POINTER_IDLE_1_AFTER_MS: u64 = 1_500;
const POINTER_IDLE_2_AFTER_MS: u64 = 5_000;
const SUMMON_FALLBACK_TIMEOUT_MS: u64 = 600;
const CHAT_READY_TIMEOUT_MS: u64 = 1_500;
#[cfg(not(target_os = "windows"))]
const FULLSCREEN_SETTLE_MS: u64 = 700;

struct Inner {
    enabled: bool,
    session_active: bool,
    snoozed: bool,
    preferred_size: (i32, i32),
    pinned_display_id: Option<i64>,
    active_display_id: Option<i64>,
    position: Option<CompanionSavedPosition>,
    shortcut_enabled: bool,
    shortcut_accelerator: String,
    registered_shortcut: Option<Shortcut>,
    shortcut_status: CompanionShortcutStatus,
    preferences: CompanionBehaviorPreferences,

    locale: String,
    theme: String,
    home_connection_id: Option<String>,
    connections: Vec<CompanionConnectionDescriptor>,
    main_window_visible: bool,
    work_area: CompanionWorkArea,
    displays_cache: Vec<DisplayInfo>,

    overlay_visible: bool,
    overlay_passthrough: bool,
    hidden_by_fullscreen: bool,
    fullscreen_gen: u64,
    power_paused: bool,
    on_battery: bool,
    battery_still_override: bool,
    pointer_cancel: Option<CancellationToken>,
    last_pointer: Option<PointerState>,

    chat_open: bool,
    chat_may_hold_draft: bool,
    chat_connection_id: Option<String>,
    chat_anchor: Option<CompanionAnchor>,
    chat_open_ask: bool,
    chat_open_mode: Option<String>,
    chat_notice: Option<CompanionChatNoticeTarget>,
    chat_notice_seq: u64,
    chat_planning: bool,
    chat_behind: bool,
    chat_veiled: bool,
    chat_veil_cancel: Option<CancellationToken>,
    conversation_bounds: Option<CompanionBounds>,
    previous_front_pid: Option<i32>,
    summon_fallback_cancel: Option<CancellationToken>,

    space_changed_at: Option<Instant>,
    prefs_rev: u64,
    quitting: bool,
    disposed: bool,
}

pub struct CompanionController {
    ctx: Ctx,
    connections_port: Arc<dyn ports::Connections>,
    main_window_port: Arc<dyn ports::MainWindow>,
    state_port: Arc<dyn ports::ShellState>,
    inner: Mutex<Inner>,
    prefs_write_rev: Mutex<u64>,
}

impl CompanionController {
    pub fn new(
        ctx: Ctx,
        connections_port: Arc<dyn ports::Connections>,
        main_window_port: Arc<dyn ports::MainWindow>,
        state_port: Arc<dyn ports::ShellState>,
    ) -> Arc<Self> {
        let prefs = CompanionPrefs::from_section(state_port.load_section("companion"));
        let locale = state_port.locale();
        let theme = match state_port.appearance().map(|a| a.scheme) {
            Some(ref s) if s == "light" => "light".to_owned(),
            _ => "dark".to_owned(),
        };
        let home_id = connections_port.home_id();
        let conns = map_connections(&connections_port.list(), home_id.as_deref());
        let displays = platform::all_displays();
        let (active_id, work_area) = pick_work_area(&displays, prefs.display_id, None, None);

        let controller = Arc::new(Self {
            ctx,
            connections_port,
            main_window_port,
            state_port,
            inner: Mutex::new(Inner {
                enabled: prefs.enabled,
                session_active: false,
                snoozed: false,
                preferred_size: prefs.chat_size.unwrap_or((CHAT_DEFAULT_WIDTH, CHAT_DEFAULT_HEIGHT)),
                pinned_display_id: prefs.display_id,
                active_display_id: active_id,
                position: prefs.position,
                shortcut_enabled: prefs.shortcut_enabled,
                shortcut_accelerator: prefs.shortcut_accelerator,
                registered_shortcut: None,
                shortcut_status: CompanionShortcutStatus::Disabled,
                preferences: prefs.preferences,

                locale,
                theme,
                home_connection_id: home_id,
                connections: conns,
                main_window_visible: true,
                work_area,
                displays_cache: displays,

                overlay_visible: false,
                overlay_passthrough: true,
                hidden_by_fullscreen: false,
                fullscreen_gen: 0,
                power_paused: false,
                on_battery: false,
                battery_still_override: false,
                pointer_cancel: None,
                last_pointer: None,

                chat_open: false,
                chat_may_hold_draft: false,
                chat_connection_id: None,
                chat_anchor: None,
                chat_open_ask: false,
                chat_open_mode: None,
                chat_notice: None,
                chat_notice_seq: 0,
                chat_planning: false,
                chat_behind: false,
                chat_veiled: false,
                chat_veil_cancel: None,
                conversation_bounds: None,
                previous_front_pid: None,
                summon_fallback_cancel: None,

                space_changed_at: None,
                prefs_rev: 0,
                quitting: false,
                disposed: false,
            }),
            prefs_write_rev: Mutex::new(0),
        });

        #[cfg(target_os = "windows")]
        {
            let ctrl_act = controller.clone();
            platform::set_chat_activate_handler(Arc::new(move |active| {
                let ctrl = ctrl_act.clone();
                tauri::async_runtime::spawn(async move {
                    ctrl.handle_chat_focus_change(active);
                });
            }));
        }

        // Register global shortcut at startup only if already enabled.
        controller.sync_global_shortcut();
        controller
    }

    fn overlay_window(&self) -> Option<tauri::WebviewWindow> {
        self.ctx.app.get_webview_window(OVERLAY_LABEL)
    }

    fn chat_window(&self) -> Option<tauri::WebviewWindow> {
        self.ctx.app.get_webview_window(CHAT_LABEL)
    }

    fn snapshot_prefs(s: &mut Inner) -> (u64, CompanionPrefs) {
        s.prefs_rev = s.prefs_rev.saturating_add(1);
        (
            s.prefs_rev,
            CompanionPrefs {
                enabled: s.enabled,
                chat_size: Some(s.preferred_size),
                display_id: s.pinned_display_id,
                position: s.position,
                shortcut_enabled: s.shortcut_enabled,
                shortcut_accelerator: s.shortcut_accelerator.clone(),
                preferences: s.preferences,
            },
        )
    }

    fn persist_prefs(&self, snapshot: (u64, CompanionPrefs)) {
        let (rev, prefs) = snapshot;
        let mut written = self.prefs_write_rev.lock();
        if rev <= *written {
            return;
        }
        let _ = self.state_port.save_section("companion", prefs.to_section());
        *written = rev;
    }

    fn snapshot_from(s: &Inner, has_overlay_win: bool) -> Value {
        let battery_still = is_battery_still(s);
        let eff_prefs = effective_prefs(s, battery_still);
        let displays = format_displays(&s.displays_cache, s.active_display_id, s.pinned_display_id, &s.locale);
        json!({
            "enabled": s.enabled,
            "overlayVisible": !s.snoozed && s.overlay_visible && has_overlay_win,
            "snoozed": s.snoozed,
            "paused": s.power_paused,
            "mainWindowVisible": s.main_window_visible,
            "homeConnectionId": s.home_connection_id,
            "serverConnectionId": s.home_connection_id,
            "connections": s.connections,
            "displays": displays,
            "chatOpen": s.chat_open,
            "chatConnectionId": s.chat_connection_id,
            "chatPlanning": s.chat_planning,
            "chatInFront": s.chat_open && !s.chat_behind,
            "shortcut": {
                "enabled": s.shortcut_enabled,
                "accelerator": s.shortcut_accelerator,
                "status": s.shortcut_status,
            },
            "preferences": eff_prefs,
            "batteryStillActive": battery_still,
        })
    }

    pub fn state_snapshot(&self) -> Value {
        let has_overlay = self.overlay_window().is_some();
        let s = self.inner.lock();
        Self::snapshot_from(&s, has_overlay)
    }

    pub fn menu_state(&self) -> Value {
        let has_overlay = self.overlay_window().is_some();
        let s = self.inner.lock();
        let battery_still = is_battery_still(&s);
        let eff_prefs = effective_prefs(&s, battery_still);
        let displays = format_displays(&s.displays_cache, s.active_display_id, s.pinned_display_id, &s.locale);
        let shortcut_accel = if s.shortcut_enabled && s.shortcut_status == CompanionShortcutStatus::Registered {
            Some(s.shortcut_accelerator.clone())
        } else {
            None
        };
        json!({
            "enabled": s.enabled,
            "overlayVisible": !s.snoozed && s.overlay_visible && has_overlay,
            "snoozed": s.snoozed,
            "shortcut": {
                "enabled": s.shortcut_enabled,
                "accelerator": s.shortcut_accelerator,
                "status": s.shortcut_status,
            },
            "shortcutAccelerator": shortcut_accel,
            "preferences": eff_prefs,
            "displays": displays,
        })
    }

    pub fn overlay_bootstrap_section(&self, key: &str) -> Value {
        let has_overlay = self.overlay_window().is_some();
        let s = self.inner.lock();
        let battery_still = is_battery_still(&s);
        let eff_prefs = effective_prefs(&s, battery_still);
        match key {
            "locale" => json!(s.locale),
            "theme" => json!(s.theme),
            "enabled" => json!(s.enabled),
            "overlayVisible" => json!(s.enabled && !s.snoozed && !s.quitting && !s.disposed && (s.overlay_visible || has_overlay)),
            "snoozed" => json!(s.snoozed),
            "paused" => json!(s.power_paused),
            "mainWindowVisible" => json!(s.main_window_visible),
            "homeConnectionId" => json!(s.home_connection_id),
            "serverConnectionId" => json!(s.home_connection_id),
            "connections" => json!(s.connections),
            "displays" => json!(format_displays(&s.displays_cache, s.active_display_id, s.pinned_display_id, &s.locale)),
            "workArea" => json!(s.work_area),
            "chatOpen" => json!(s.chat_open),
            "chatPlanning" => json!(s.chat_planning),
            "chatInFront" => json!(s.chat_open && !s.chat_behind),
            "position" => match s.position { Some(p) => json!(p), None => Value::Null },
            "preferences" => json!(eff_prefs),
            "batteryStillActive" => json!(battery_still),
            "shortcut" => json!({
                "enabled": s.shortcut_enabled,
                "accelerator": s.shortcut_accelerator,
                "status": s.shortcut_status,
            }),
            _ => Value::Null,
        }
    }

    pub fn chat_bootstrap_section(&self, key: &str) -> Value {
        let s = self.inner.lock();
        match key {
            "locale" => json!(s.locale),
            "theme" => json!(s.theme),
            "enabled" => json!(s.enabled),
            "mainWindowVisible" => json!(s.main_window_visible),
            "homeConnectionId" => json!(s.home_connection_id),
            "connections" => json!(s.connections),
            "open" => json!(s.chat_open),
            "connectionId" => json!(s.chat_connection_id.as_ref().or(s.home_connection_id.as_ref())),
            "openAsk" => json!(s.chat_open_ask),
            "openMode" => json!(s.chat_open_mode),
            "notice" => json!(s.chat_notice),
            _ => Value::Null,
        }
    }

    fn chat_target_json(s: &Inner) -> Value {
        let mut obj = serde_json::Map::new();
        obj.insert("open".into(), json!(s.chat_open));
        obj.insert("connectionId".into(), json!(s.chat_connection_id.as_ref().or(s.home_connection_id.as_ref())));
        if s.chat_open_ask {
            obj.insert("openAsk".into(), json!(true));
        }
        if let Some(mode) = &s.chat_open_mode {
            obj.insert("openMode".into(), json!(mode));
        }
        if let Some(notice) = &s.chat_notice {
            obj.insert("notice".into(), json!(notice));
        }
        Value::Object(obj)
    }

    fn emit_state_changed(&self) {
        let snap = self.state_snapshot();
        self.ctx.bridge.emit("companion.stateChanged", snap, To::Audience);
        self.ctx.hub.announce(Fact::CompanionChanged);
    }

    fn emit_chat_target_changed(&self) {
        let target = {
            let s = self.inner.lock();
            Self::chat_target_json(&s)
        };
        self.ctx.bridge.emit("companion.chatTargetChanged", target, To::Audience);
    }

    fn emit_display_changed(&self) {
        let payload = {
            let s = self.inner.lock();
            let displays = format_displays(&s.displays_cache, s.active_display_id, s.pinned_display_id, &s.locale);
            json!({ "workArea": s.work_area, "displays": displays })
        };
        self.ctx.bridge.emit("companion.displayChanged", payload, To::Audience);
    }

    fn clear_overlay_hover(&self) {
        self.inner.lock().last_pointer = Some(PointerState::Outside);
        self.ctx.bridge.emit("companion.pointerChanged", PointerState::Outside.to_json(), To::Audience);
    }

    fn stop_pointer_poll(&self) {
        let mut s = self.inner.lock();
        if let Some(cancel) = s.pointer_cancel.take() {
            cancel.cancel();
        }
        s.last_pointer = None;
    }

    fn start_pointer_poll(self: &Arc<Self>) {
        self.stop_pointer_poll();
        let should_run = {
            let s = self.inner.lock();
            s.session_active && s.overlay_visible && !s.power_paused && !s.quitting && !s.disposed
        };
        if !should_run || self.overlay_window().is_none() {
            return;
        }
        let cancel = CancellationToken::new();
        self.inner.lock().pointer_cancel = Some(cancel.clone());
        let this = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut last_screen_pt: Option<(i32, i32)> = None;
            let mut last_moved = Instant::now();
            loop {
                if cancel.is_cancelled() {
                    break;
                }
                let Some(overlay_win) = this.overlay_window() else { break };
                let (active, passthrough, work_area, chat_open, chat_behind) = {
                    let s = this.inner.lock();
                    (
                        s.session_active && s.overlay_visible && !s.power_paused && !s.quitting && !s.disposed,
                        s.overlay_passthrough,
                        s.work_area,
                        s.chat_open,
                        s.chat_behind,
                    )
                };
                if !active {
                    break;
                }
                if let Some((cx, cy)) = platform::cursor_screen_point() {
                    let rx = cx.round() as i32;
                    let ry = cy.round() as i32;
                    if last_screen_pt != Some((rx, ry)) {
                        last_screen_pt = Some((rx, ry));
                        last_moved = Instant::now();
                    }
                    let ob = platform::get_window_bounds(&overlay_win).unwrap_or(CompanionBounds {
                        x: work_area.x,
                        y: work_area.y,
                        width: work_area.width,
                        height: work_area.height,
                    });
                    let covered_by_chat = chat_open
                        && !chat_behind
                        && this.chat_window().is_some_and(|cw| {
                            cw.is_visible().unwrap_or(false)
                                && platform::get_window_bounds(&cw).is_some_and(|cb| point_in_bounds(rx, ry, cb))
                        });
                    let next = if !covered_by_chat && point_in_bounds(rx, ry, ob) {
                        PointerState::Inside { x: rx - ob.x, y: ry - ob.y }
                    } else {
                        PointerState::Outside
                    };
                    let changed = {
                        let mut s = this.inner.lock();
                        if s.last_pointer != Some(next) {
                            s.last_pointer = Some(next);
                            true
                        } else {
                            false
                        }
                    };
                    if changed {
                        this.ctx.bridge.emit("companion.pointerChanged", next.to_json(), To::Audience);
                    }
                }
                let delay = if !passthrough {
                    POINTER_POLL_ACTIVE_MS
                } else {
                    let idle = last_moved.elapsed().as_millis() as u64;
                    if idle >= POINTER_IDLE_2_AFTER_MS {
                        POINTER_POLL_IDLE_2_MS
                    } else if idle >= POINTER_IDLE_1_AFTER_MS {
                        POINTER_POLL_IDLE_1_MS
                    } else {
                        POINTER_POLL_ACTIVE_MS
                    }
                };
                tokio::select! {
                    _ = cancel.cancelled() => break,
                    _ = tokio::time::sleep(Duration::from_millis(delay)) => {}
                }
            }
        });
    }

    fn apply_overlay_passthrough(&self, passthrough: bool, force: bool) {
        let changed = {
            let mut s = self.inner.lock();
            if !force && s.overlay_passthrough == passthrough {
                false
            } else {
                s.overlay_passthrough = passthrough;
                true
            }
        };
        if changed {
            if let Some(win) = self.overlay_window() {
                platform::set_overlay_passthrough(&win, passthrough);
            }
        }
    }

    fn check_mac_fullscreen(self: &Arc<Self>) {
        let has_overlay = self.overlay_window().is_some();
        let (should_check, work_area, gen) = {
            let mut s = self.inner.lock();
            s.fullscreen_gen += 1;
            let gen = s.fullscreen_gen;
            let ok = s.enabled
                && s.session_active
                && !s.snoozed
                && !s.power_paused
                && !s.quitting
                && !s.disposed
                && s.preferences.hide_on_full_screen
                && has_overlay;
            (ok, s.work_area, gen)
        };
        if !should_check {
            self.restore_if_hidden_by_fullscreen();
            return;
        }
        let run_probe = {
            let this = self.clone();
            move || {
                let this3 = this.clone();
                tauri::async_runtime::spawn(async move {
                    let result = tokio::task::spawn_blocking(move || platform::detect_fullscreen_space(work_area))
                        .await
                        .ok()
                        .flatten();
                    let still_valid = {
                        let s = this3.inner.lock();
                        s.fullscreen_gen == gen
                            && s.enabled
                            && s.session_active
                            && !s.snoozed
                            && !s.power_paused
                            && !s.quitting
                            && !s.disposed
                            && s.preferences.hide_on_full_screen
                    };
                    if !still_valid {
                        return;
                    }
                    match result {
                        Some(true) => this3.hide_overlay_for_fullscreen(),
                        Some(false) => this3.restore_if_hidden_by_fullscreen(),
                        None => {}
                    }
                });
            }
        };
        run_probe();
        let this_settle = self.clone();
        tauri::async_runtime::spawn(async move {
            #[cfg(target_os = "windows")]
            {
                loop {
                    tokio::time::sleep(Duration::from_millis(1800)).await;
                    let still_gen = this_settle.inner.lock().fullscreen_gen == gen;
                    if !still_gen {
                        break;
                    }
                    run_probe();
                }
            }
            #[cfg(not(target_os = "windows"))]
            {
                tokio::time::sleep(Duration::from_millis(FULLSCREEN_SETTLE_MS)).await;
                let still_gen = this_settle.inner.lock().fullscreen_gen == gen;
                if still_gen {
                    run_probe();
                }
            }
        });
    }

    fn hide_overlay_for_fullscreen(&self) {
        let changed = {
            let mut s = self.inner.lock();
            if s.hidden_by_fullscreen {
                false
            } else {
                s.hidden_by_fullscreen = true;
                s.overlay_visible = false;
                s.overlay_passthrough = true;
                true
            }
        };
        if !changed {
            return;
        }
        self.stop_pointer_poll();
        if let Some(win) = self.overlay_window() {
            platform::set_overlay_passthrough(&win, true);
            platform::hide_window(&win);
        }
        self.clear_overlay_hover();
        self.emit_state_changed();
    }

    fn restore_if_hidden_by_fullscreen(self: &Arc<Self>) {
        let should_show = {
            let mut s = self.inner.lock();
            if !s.hidden_by_fullscreen {
                return;
            }
            s.hidden_by_fullscreen = false;
            s.enabled && s.session_active && !s.snoozed && !s.power_paused && !s.quitting && !s.disposed
        };
        if should_show {
            if let Some(win) = self.overlay_window() {
                self.apply_overlay_passthrough(true, true);
                platform::show_window_inactive(&win);
                self.inner.lock().overlay_visible = true;
                self.start_pointer_poll();
                self.emit_state_changed();
            }
        }
    }

    fn load_shim(&self) -> Option<String> {
        std::fs::read_to_string(self.ctx.env.resources.join("shim.js")).ok()
    }

    fn ensure_overlay_window(self: &Arc<Self>) -> Result<(), String> {
        let displays = platform::all_displays();
        let main_bounds = self.main_window_port.bounds().map(|(x, y, w, h)| CompanionBounds {
            x: x.round() as i32,
            y: y.round() as i32,
            width: w.round() as i32,
            height: h.round() as i32,
        });
        let (work_area, hidden_fs, already_visible) = {
            let mut s = self.inner.lock();
            if !s.session_active || s.snoozed || s.quitting || s.disposed {
                return Ok(());
            }
            let (active_id, wa) = pick_work_area(&displays, s.pinned_display_id, s.active_display_id, main_bounds);
            s.displays_cache = displays;
            s.active_display_id = active_id;
            s.work_area = wa;
            (wa, s.hidden_by_fullscreen, s.overlay_visible)
        };

        let bounds = CompanionBounds {
            x: work_area.x,
            y: work_area.y,
            width: work_area.width,
            height: work_area.height,
        };

        if let Some(existing) = self.overlay_window() {
            platform::set_window_bounds(&existing, bounds);
            if !already_visible && !hidden_fs {
                self.apply_overlay_passthrough(true, true);
                platform::show_window_inactive(&existing);
                self.inner.lock().overlay_visible = true;
                self.start_pointer_poll();
            }
            self.check_mac_fullscreen();
            return Ok(());
        }

        let shim = self.load_shim().ok_or_else(|| "missing shim.js".to_owned())?;
        {
            let mut s = self.inner.lock();
            s.overlay_visible = true;
            s.overlay_passthrough = true;
        }

        // Windows must ONLY be created through ctx.host.window, on the main thread.
        let ctx_for_build = self.ctx.clone();
        let win = platform::on_main_sync(move || {
            let builder = ctx_for_build
                .host
                .window(OVERLAY_LABEL, Role::CompanionOverlay, ctx_for_build.hub.clone(), &shim)
                .title("Fleet Desktop Companion")
                .decorations(false)
                .transparent(true)
                .shadow(false)
                .resizable(false)
                .maximizable(false)
                .minimizable(false)
                .skip_taskbar(true)
                .focused(false)
                .visible(false)
                .always_on_top(true)
                .position(bounds.x as f64, bounds.y as f64)
                .inner_size(bounds.width as f64, bounds.height as f64);
            let win = builder.build().map_err(|e| format!("build: {e}"))?;
            platform::configure_overlay_window(&win, bounds)?;
            platform::show_window_inactive(&win);
            Ok::<tauri::WebviewWindow, String>(win)
        })
        .and_then(|res| res)?;

        let this = self.clone();
        win.on_window_event(move |event| {
            if matches!(event, WindowEvent::Destroyed) {
                this.ctx.host.closed(OVERLAY_LABEL);
                this.stop_pointer_poll();
                {
                    let mut s = this.inner.lock();
                    s.session_active = false;
                    s.overlay_visible = false;
                    s.overlay_passthrough = true;
                }
                this.destroy_chat_window();
                this.emit_state_changed();
            }
        });

        self.start_pointer_poll();
        self.check_mac_fullscreen();
        Ok(())
    }

    fn destroy_overlay_window(&self) {
        self.stop_pointer_poll();
        {
            let mut s = self.inner.lock();
            s.fullscreen_gen += 1;
            s.hidden_by_fullscreen = false;
            s.overlay_visible = false;
            s.overlay_passthrough = true;
            if let Some(c) = s.summon_fallback_cancel.take() {
                c.cancel();
            }
        }
        if let Some(win) = self.overlay_window() {
            platform::set_overlay_passthrough(&win, true);
            platform::destroy_panel_window(&win);
            self.ctx.host.closed(OVERLAY_LABEL);
        }
    }

    fn veil_chat(self: &Arc<Self>, win: &tauri::WebviewWindow) {
        let cancel = CancellationToken::new();
        {
            let mut s = self.inner.lock();
            if let Some(old) = s.chat_veil_cancel.replace(cancel.clone()) {
                old.cancel();
            }
            s.chat_veiled = true;
        }
        platform::set_chat_opacity(win, 0.0);
        let this = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::select! {
                _ = cancel.cancelled() => {}
                _ = tokio::time::sleep(Duration::from_millis(CHAT_READY_TIMEOUT_MS)) => {
                    this.unveil_chat();
                }
            }
        });
    }

    fn unveil_chat(&self) {
        let (was_veiled, should_focus) = {
            let mut s = self.inner.lock();
            if let Some(c) = s.chat_veil_cancel.take() {
                c.cancel();
            }
            let v = std::mem::replace(&mut s.chat_veiled, false);
            (v, s.chat_open && !s.chat_behind && !self.ctx.env.start_inactive)
        };
        if was_veiled {
            if let Some(win) = self.chat_window() {
                platform::set_chat_opacity(&win, 1.0);
                #[cfg(target_os = "windows")]
                if should_focus {
                    platform::focus_chat_webview(&win);
                }
                #[cfg(not(target_os = "windows"))]
                let _ = should_focus;
            }
        }
    }

    fn destroy_chat_window(&self) {
        self.unveil_chat();
        {
            let mut s = self.inner.lock();
            s.chat_may_hold_draft = false;
            reset_chat_selection(&mut s);
        }
        if let Some(win) = self.chat_window() {
            platform::destroy_panel_window(&win);
            self.ctx.host.closed(CHAT_LABEL);
        }
    }

    fn ensure_and_show_chat_window(self: &Arc<Self>, keep_bounds: Option<CompanionBounds>) {
        let (work_area, anchor, preferred_size, theme, planning, start_inactive) = {
            let s = self.inner.lock();
            if !s.session_active || s.quitting || s.disposed || !s.chat_open {
                return;
            }
            (
                s.work_area,
                s.chat_anchor,
                s.preferred_size,
                s.theme.clone(),
                s.chat_planning,
                self.ctx.env.start_inactive,
            )
        };
        let bounds = keep_bounds.unwrap_or_else(|| compute_companion_chat_bounds(work_area, anchor, preferred_size));

        if let Some(existing) = self.chat_window() {
            platform::set_chat_background(&existing, &theme);
            platform::set_window_bounds(&existing, bounds);
            platform::set_chat_layer(&existing, planning, 0);
            self.clear_overlay_hover();
            if start_inactive {
                platform::show_window_inactive(&existing);
            } else {
                platform::show_and_focus_chat(&existing);
            }
            self.emit_chat_target_changed();
            self.emit_state_changed();
            return;
        }

        let Some(shim) = self.load_shim() else { return };
        let ctx_for_build = self.ctx.clone();
        let theme_for_build = theme.clone();
        let win = match platform::on_main_sync(move || {
            let builder = ctx_for_build
                .host
                .window(CHAT_LABEL, Role::CompanionChat, ctx_for_build.hub.clone(), &shim)
                .title("Fleet Companion Chat")
                .decorations(false)
                .transparent(false)
                .shadow(true)
                .resizable(true)
                .maximizable(false)
                .minimizable(false)
                .skip_taskbar(true)
                .focused(false)
                .visible(false)
                .always_on_top(true)
                .accept_first_mouse(true)
                .position(bounds.x as f64, bounds.y as f64)
                .inner_size(bounds.width as f64, bounds.height as f64)
                .min_inner_size(CHAT_MIN_WIDTH as f64, CHAT_MIN_HEIGHT as f64);
            let win = builder.build().map_err(|e| e.to_string())?;
            platform::configure_chat_window(&win, bounds, &theme_for_build, planning, !start_inactive)?;
            Ok::<tauri::WebviewWindow, String>(win)
        })
        .and_then(|res| res)
        {
            Ok(w) => w,
            Err(err) => {
                self.ctx.log.error(format!("companion chat window build failed: {err}"));
                return;
            }
        };

        if !start_inactive {
            self.veil_chat(&win);
        }

        let this = self.clone();
        win.on_window_event(move |event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                let keep_alive = {
                    let s = this.inner.lock();
                    !s.quitting && !s.disposed && s.enabled
                };
                if keep_alive {
                    api.prevent_close();
                    this.close_chat_internal(true, true);
                }
            }
            WindowEvent::Focused(focused) => {
                // On Windows, tao's Focused(false) fires spuriously when focus moves into the
                // WebView2 child HWND (WM_KILLFOCUS) and misses WM_NCACTIVATE(FALSE). Use
                // WM_ACTIVATE from chat_subclass_proc instead.
                #[cfg(not(target_os = "windows"))]
                this.handle_chat_focus_change(*focused);
                #[cfg(target_os = "windows")]
                let _ = focused;
            }
            WindowEvent::Resized(_) => {
                let should_save = {
                    let s = this.inner.lock();
                    s.chat_open && !s.chat_planning && !s.quitting && !s.disposed
                };
                if should_save {
                    if let Some(cw) = this.chat_window() {
                        if let Some(b) = platform::get_window_bounds(&cw) {
                            let to_save = {
                                let mut s = this.inner.lock();
                                if b.width >= CHAT_MIN_WIDTH
                                    && b.height >= CHAT_MIN_HEIGHT
                                    && s.preferred_size != (b.width, b.height)
                                {
                                    s.preferred_size = (b.width, b.height);
                                    Some(Self::snapshot_prefs(&mut s))
                                } else {
                                    None
                                }
                            };
                            if let Some(snap) = to_save {
                                this.persist_prefs(snap);
                            }
                        }
                    }
                }
            }
            WindowEvent::Destroyed => {
                this.ctx.host.closed(CHAT_LABEL);
                this.unveil_chat();
                let should_emit = {
                    let mut s = this.inner.lock();
                    let was_open = s.chat_open;
                    reset_chat_selection(&mut s);
                    was_open && !s.quitting && !s.disposed
                };
                if should_emit {
                    this.emit_chat_target_changed();
                    this.emit_state_changed();
                }
            }
            _ => {}
        });

        self.clear_overlay_hover();
        if start_inactive {
            platform::show_window_inactive(&win);
        } else {
            platform::show_and_focus_chat(&win);
        }
        self.emit_chat_target_changed();
        self.emit_state_changed();
    }

    fn handle_chat_focus_change(&self, focused: bool) {
        if !focused {
            let (open, planning, behind, space_recent) = {
                let s = self.inner.lock();
                if !s.chat_open || s.quitting || s.disposed {
                    return;
                }
                let recent = s
                    .space_changed_at
                    .is_some_and(|t| t.elapsed() < Duration::from_millis(SPACE_SWITCH_BLUR_MS));
                (s.chat_open, s.chat_planning, s.chat_behind, recent)
            };
            if !open {
                return;
            }
            if planning {
                if !behind {
                    {
                        let mut s = self.inner.lock();
                        s.chat_behind = true;
                        s.previous_front_pid = None;
                    }
                    if space_recent {
                        if let Some(cw) = self.chat_window() {
                            platform::hide_window(&cw);
                        }
                    }
                    self.emit_state_changed();
                }
            } else {
                self.close_chat_internal(true, false);
            }
        } else {
            let was_behind = {
                let mut s = self.inner.lock();
                if s.chat_behind {
                    s.chat_behind = false;
                    true
                } else {
                    false
                }
            };
            if was_behind {
                self.clear_overlay_hover();
                self.emit_state_changed();
            }
        }
    }

    fn close_chat_internal(&self, emit: bool, mut restore_focus: bool) {
        let (was_open, was_planning, prev_pid) = {
            let mut s = self.inner.lock();
            if let Some(c) = s.summon_fallback_cancel.take() {
                c.cancel();
            }
            let was_open = s.chat_open;
            let was_planning = s.chat_planning;
            if s.chat_behind {
                restore_focus = false;
            }
            reset_chat_selection(&mut s);
            let pid = if was_open && restore_focus && !s.quitting && !s.disposed && !s.main_window_visible {
                s.previous_front_pid.take()
            } else {
                s.previous_front_pid = None;
                None
            };
            (was_open, was_planning, pid)
        };

        if let Some(win) = self.chat_window() {
            platform::hide_window(&win);
            if was_planning {
                platform::set_chat_layer(&win, false, 0);
            }
        }
        if let Some(pid) = prev_pid {
            platform::restore_frontmost_app(pid);
        }
        self.apply_overlay_passthrough(true, true);
        self.clear_overlay_hover();
        if emit && was_open {
            self.emit_chat_target_changed();
            self.emit_state_changed();
        }
    }

    fn teardown_windows(&self, emit: bool, keep_chat: bool) {
        {
            let mut s = self.inner.lock();
            s.previous_front_pid = None;
            s.snoozed = false;
        }
        if keep_chat {
            self.close_chat_internal(false, false);
        } else {
            self.destroy_chat_window();
        }
        self.destroy_overlay_window();
        if emit {
            self.emit_chat_target_changed();
            self.emit_state_changed();
        }
    }

    fn unregister_global_shortcut(&self) {
        let prev = self.inner.lock().registered_shortcut.take();
        if let Some(shortcut) = prev {
            let _ = self.ctx.app.global_shortcut().unregister(shortcut);
        }
    }

    fn sync_global_shortcut(self: &Arc<Self>) {
        let (should_register, accel, already_ok) = {
            let s = self.inner.lock();
            let should = s.enabled && s.shortcut_enabled && !s.quitting && !s.disposed;
            let already = should
                && s.shortcut_status == CompanionShortcutStatus::Registered
                && s.registered_shortcut.is_some();
            (should, s.shortcut_accelerator.clone(), already)
        };
        if !should_register {
            self.unregister_global_shortcut();
            self.inner.lock().shortcut_status = CompanionShortcutStatus::Disabled;
            return;
        }
        if already_ok {
            return;
        }
        self.unregister_global_shortcut();
        let Some(parsed) = platform::parse_shortcut_accelerator(&accel) else {
            self.inner.lock().shortcut_status = CompanionShortcutStatus::Conflict;
            return;
        };
        let this = self.clone();
        match self.ctx.app.global_shortcut().on_shortcut(parsed, move |_app, _sc, event| {
            if event.state == ShortcutState::Pressed {
                this.summon_chat_internal(None);
            }
        }) {
            Ok(()) => {
                let mut s = self.inner.lock();
                s.registered_shortcut = Some(parsed);
                s.shortcut_status = CompanionShortcutStatus::Registered;
            }
            Err(_) => {
                {
                    let mut s = self.inner.lock();
                    s.registered_shortcut = None;
                    s.shortcut_status = CompanionShortcutStatus::Conflict;
                }
                self.ctx.log.info(format!("companion globalShortcut conflict accelerator={accel}"));
            }
        }
    }

    // ── Public actions ──────────────────────────────────────────────────────

    pub fn set_enabled(self: &Arc<Self>, next_enabled: bool) -> Value {
        let has_overlay = self.overlay_window().is_some();
        let (changed, was_session, main_visible, to_save) = {
            let mut s = self.inner.lock();
            if s.enabled == next_enabled {
                return Self::snapshot_from(&s, has_overlay);
            }
            s.enabled = next_enabled;
            let snap = Self::snapshot_prefs(&mut s);
            let was_session = s.session_active;
            if !next_enabled {
                s.session_active = false;
            }
            (true, was_session, s.main_window_visible, snap)
        };
        self.persist_prefs(to_save);
        if changed {
            self.sync_global_shortcut();
            if !next_enabled {
                self.teardown_windows(true, false);
                if was_session && !main_visible {
                    let win = self.main_window_port.clone();
                    tauri::async_runtime::spawn(async move { let _ = win.show().await; });
                }
            } else {
                self.emit_state_changed();
            }
        }
        self.state_snapshot()
    }

    pub fn toggle_enabled(self: &Arc<Self>) -> Value {
        let currently = self.inner.lock().enabled;
        let res = self.set_enabled(!currently);
        if !currently {
            let should_enter = {
                let mut s = self.inner.lock();
                if !s.main_window_visible && !s.session_active && !s.quitting && !s.disposed {
                    s.session_active = true;
                    true
                } else {
                    false
                }
            };
            if should_enter {
                if self.ensure_overlay_window().is_err() {
                    self.inner.lock().session_active = false;
                    self.teardown_windows(true, false);
                } else {
                    self.emit_state_changed();
                }
            }
        }
        res
    }

    pub fn enter(self: &Arc<Self>) {
        let should_enter = {
            let mut s = self.inner.lock();
            if !s.enabled || s.quitting || s.disposed {
                return;
            }
            s.snoozed = false;
            if !s.session_active {
                s.session_active = true;
                true
            } else {
                false
            }
        };
        if should_enter {
            if let Err(err) = self.ensure_overlay_window() {
                self.ctx.log.error(format!("companion enter overlay failed: {err}"));
                self.inner.lock().session_active = false;
                self.teardown_windows(true, false);
                return;
            }
            self.main_window_port.hide();
            self.inner.lock().main_window_visible = false;
            self.emit_state_changed();
        } else if !self.inner.lock().overlay_visible {
            let _ = self.ensure_overlay_window();
            self.emit_state_changed();
        }
    }

    pub fn set_snoozed(self: &Arc<Self>, next_snoozed: bool) -> Value {
        let has_overlay = self.overlay_window().is_some();
        let action = {
            let mut s = self.inner.lock();
            if !s.enabled || s.quitting || s.disposed {
                s.snoozed = false;
                return Self::snapshot_from(&s, has_overlay);
            }
            if s.snoozed == next_snoozed {
                return Self::snapshot_from(&s, has_overlay);
            }
            s.snoozed = next_snoozed;
            if next_snoozed {
                s.overlay_visible = false;
                s.overlay_passthrough = true;
                1
            } else if s.session_active && !s.main_window_visible {
                2
            } else {
                3
            }
        };
        match action {
            1 => {
                self.close_chat_internal(false, true);
                self.stop_pointer_poll();
                if let Some(win) = self.overlay_window() {
                    platform::set_overlay_passthrough(&win, true);
                    platform::hide_window(&win);
                }
                self.emit_chat_target_changed();
                self.emit_state_changed();
            }
            2 => {
                let _ = self.ensure_overlay_window();
                self.emit_state_changed();
            }
            _ => self.emit_state_changed(),
        }
        self.state_snapshot()
    }

    pub fn set_pointer_passthrough(&self, passthrough: bool) {
        let (active, becoming_interactive, chat_open) = {
            let s = self.inner.lock();
            (
                s.session_active && !s.quitting && !s.disposed,
                !passthrough && s.overlay_passthrough,
                s.chat_open,
            )
        };
        if !active {
            self.apply_overlay_passthrough(true, true);
            return;
        }
        if becoming_interactive && !chat_open && !self.ctx.env.start_inactive {
            if let Some(pid) = platform::frontmost_external_app_pid() {
                self.inner.lock().previous_front_pid = Some(pid);
            }
        }
        self.apply_overlay_passthrough(passthrough, false);
    }

    pub fn open_chat(self: &Arc<Self>, input: CompanionOpenChatInput) {
        let captured_front = if !self.ctx.env.start_inactive {
            platform::frontmost_external_app_pid()
        } else {
            None
        };
        let existing_chat = self.chat_window();
        let current_chat_bounds = if input.anchor.is_none() {
            existing_chat.as_ref().and_then(platform::get_window_bounds)
        } else {
            None
        };
        let keep_bounds = {
            let mut s = self.inner.lock();
            if !s.session_active || s.quitting || s.disposed {
                return;
            }
            let target_conn = resolve_allowed_connection(&s, input.connection_id.as_deref());
            if input.connection_id.is_some() && target_conn.is_none() {
                drop(s);
                self.ctx.log.info("companion openChat rejected disallowed connectionId");
                return;
            }
            if let Some(c) = s.summon_fallback_cancel.take() {
                c.cancel();
            }
            let had_open = s.chat_open && existing_chat.is_some();
            if s.chat_planning
                && had_open
                && matches!(input.open_mode.as_deref(), None | Some("plan"))
                && target_conn == s.chat_connection_id
            {
                if s.chat_behind && captured_front.is_some() {
                    s.previous_front_pid = captured_front;
                }
                drop(s);
                self.bring_planning_to_front();
                return;
            }
            if (!had_open || s.chat_behind) && s.previous_front_pid.is_none() && captured_front.is_some() {
                s.previous_front_pid = captured_front;
            }
            s.chat_open = true;
            s.chat_may_hold_draft = true;
            s.chat_connection_id = target_conn;
            s.chat_open_ask = input.open_ask || input.open_mode.as_deref() == Some("ask");
            s.chat_open_mode = input.open_mode.clone();
            s.chat_notice = input.notice.map(|(kind, id)| {
                s.chat_notice_seq += 1;
                CompanionChatNoticeTarget { kind, id, seq: s.chat_notice_seq }
            });
            let kb = if had_open && input.anchor.is_none() {
                s.conversation_bounds
                    .map(|b| fit_companion_bounds(s.work_area, b))
                    .or(current_chat_bounds)
            } else {
                None
            };
            if s.chat_planning {
                s.chat_planning = false;
                s.chat_behind = false;
                s.conversation_bounds = None;
            }
            if let Some(anchor) = input.anchor {
                s.chat_anchor = Some(anchor);
            } else if !had_open {
                s.chat_anchor = None;
            }
            kb
        };
        self.ensure_and_show_chat_window(keep_bounds);
    }

    fn bring_planning_to_front(&self) {
        self.clear_overlay_hover();
        if let Some(win) = self.chat_window() {
            if self.ctx.env.start_inactive {
                platform::show_window_inactive(&win);
            } else {
                platform::show_and_focus_chat(&win);
            }
        }
    }

    pub fn set_chat_planning(&self, planning: bool) {
        let Some(cw) = self.chat_window() else { return };
        let current_bounds = platform::get_window_bounds(&cw);
        let action = {
            let mut s = self.inner.lock();
            if planning == s.chat_planning || !s.chat_open || s.quitting || s.disposed {
                return;
            }
            if planning {
                let cur = current_bounds.unwrap_or(CompanionBounds {
                    x: s.work_area.x,
                    y: s.work_area.y,
                    width: s.preferred_size.0,
                    height: s.preferred_size.1,
                });
                s.chat_planning = true;
                s.conversation_bounds = Some(cur);
                s.chat_open_ask = false;
                s.chat_open_mode = None;
                s.chat_notice = None;
                let wa = platform::display_matching(&s.displays_cache, cur)
                    .map(|d| d.work_area)
                    .unwrap_or(s.work_area);
                let next = compute_companion_planning_bounds(wa, cur, s.chat_anchor);
                (1, Some(next))
            } else if s.chat_behind {
                (2, None)
            } else {
                s.chat_planning = false;
                let restored = s.conversation_bounds.take().map(|b| {
                    let wa = platform::display_matching(&s.displays_cache, b)
                        .map(|d| d.work_area)
                        .unwrap_or(s.work_area);
                    fit_companion_bounds(wa, b)
                });
                (3, restored)
            }
        };
        match action.0 {
            1 => {
                platform::set_chat_layer(&cw, true, 0);
                if let Some(b) = action.1 {
                    platform::set_window_bounds(&cw, b);
                }
                self.emit_state_changed();
            }
            2 => self.close_chat_internal(true, false),
            3 => {
                platform::set_chat_layer(&cw, false, 0);
                if let Some(b) = action.1 {
                    platform::set_window_bounds(&cw, b);
                }
                self.emit_state_changed();
            }
            _ => {}
        }
    }

    pub fn chat_ready(&self) {
        self.unveil_chat();
    }

    pub fn close_chat(&self) {
        self.close_chat_internal(true, true);
    }

    pub async fn open_main_window(&self, input: CompanionOpenMainWindowInput) {
        let focus_payload = {
            let mut s = self.inner.lock();
            let target_conn = if input.connection_id.is_some() {
                resolve_allowed_connection(&s, input.connection_id.as_deref())
            } else {
                s.chat_connection_id.clone().or_else(|| s.home_connection_id.clone())
            };
            if input.connection_id.is_some() && target_conn.is_none() {
                drop(s);
                self.ctx.log.info("companion openMainWindow rejected disallowed connectionId");
                return;
            }
            if input.ask_id.is_some() && (target_conn.is_none() || target_conn != s.chat_connection_id || !s.chat_open) {
                return;
            }
            s.previous_front_pid = None;
            let mut payload = serde_json::Map::new();
            if let Some(cid) = target_conn {
                payload.insert("connectionId".into(), json!(cid));
            }
            if let Some(v) = input.commodore_id { payload.insert("commodoreId".into(), json!(v)); }
            if let Some(v) = input.objective_id { payload.insert("objectiveId".into(), json!(v)); }
            if let Some(v) = input.ask_id { payload.insert("askId".into(), json!(v)); }
            if let Some(v) = input.surface { payload.insert("surface".into(), json!(v)); }
            if let Some(v) = input.section { payload.insert("section".into(), json!(v)); }
            if let Some(v) = input.taskforce_id { payload.insert("taskforceId".into(), json!(v)); }
            Value::Object(payload)
        };
        let _ = self.main_window_port.show().await;
        if focus_payload.as_object().is_some_and(|m| !m.is_empty()) {
            self.ctx.bridge.emit("companion.focusCommodore", focus_payload, To::Audience);
        }
    }

    pub fn save_position(&self, pos: CompanionSavedPosition) {
        let to_save = {
            let mut s = self.inner.lock();
            s.position = Some(pos);
            Self::snapshot_prefs(&mut s)
        };
        self.persist_prefs(to_save);
    }

    pub fn reset_position(&self) {
        let (should_emit, to_save) = {
            let mut s = self.inner.lock();
            if s.quitting || s.disposed {
                return;
            }
            s.position = None;
            let snap = Self::snapshot_prefs(&mut s);
            (s.enabled && s.session_active, snap)
        };
        self.persist_prefs(to_save);
        if should_emit {
            self.ctx.bridge.emit("companion.positionReset", json!({}), To::Audience);
        }
    }

    pub fn set_shortcut(self: &Arc<Self>, input: CompanionSetShortcutInput) -> Value {
        let to_save = {
            let mut s = self.inner.lock();
            let mut c = false;
            if let Some(en) = input.enabled {
                if s.shortcut_enabled != en {
                    s.shortcut_enabled = en;
                    c = true;
                }
            }
            if let Some(accel) = input.accelerator {
                if s.shortcut_accelerator != accel {
                    s.shortcut_accelerator = accel;
                    c = true;
                }
            }
            if c {
                Some(Self::snapshot_prefs(&mut s))
            } else {
                None
            }
        };
        if let Some(snap) = to_save {
            self.persist_prefs(snap);
            self.sync_global_shortcut();
            self.emit_state_changed();
        }
        self.state_snapshot()
    }

    pub fn summon_chat_internal(self: &Arc<Self>, open_mode: Option<&'static str>) {
        let captured_front = if !self.ctx.env.start_inactive {
            platform::frontmost_external_app_pid()
        } else {
            None
        };
        let has_chat = self.chat_window().is_some();
        let step = {
            let mut s = self.inner.lock();
            if !s.enabled || s.quitting || s.disposed {
                return;
            }
            if open_mode.is_none() && s.chat_open && has_chat {
                if s.chat_behind { 1 } else { 2 }
            } else if open_mode == Some("plan") && s.chat_planning && s.chat_open {
                1
            } else {
                if captured_front.is_some() {
                    s.previous_front_pid = captured_front;
                }
                s.snoozed = false;
                3
            }
        };
        match step {
            1 => {
                self.bring_planning_to_front();
                return;
            }
            2 => {
                self.close_chat_internal(true, true);
                return;
            }
            _ => {}
        }

        let need_enter = {
            let mut s = self.inner.lock();
            if !s.session_active {
                s.session_active = true;
                true
            } else {
                false
            }
        };
        if need_enter {
            if let Err(err) = self.ensure_overlay_window() {
                self.ctx.log.error(format!("companion enter overlay failed: {err}"));
                self.inner.lock().session_active = false;
                self.teardown_windows(true, false);
                return;
            }
            self.main_window_port.hide();
            self.inner.lock().main_window_visible = false;
            self.emit_state_changed();
        } else if !self.inner.lock().overlay_visible {
            let _ = self.ensure_overlay_window();
            self.emit_state_changed();
        }

        let req = match open_mode {
            Some(m) => json!({ "openMode": m }),
            None => json!({}),
        };
        self.ctx.bridge.emit("companion.summonRequested", req, To::Audience);

        // Fallback if overlay doesn't respond within 600ms.
        let cancel = CancellationToken::new();
        let old = self.inner.lock().summon_fallback_cancel.replace(cancel.clone());
        if let Some(old) = old {
            old.cancel();
        }
        let this = self.clone();
        let mode_owned = open_mode.map(str::to_owned);
        tauri::async_runtime::spawn(async move {
            tokio::select! {
                _ = cancel.cancelled() => {}
                _ = tokio::time::sleep(Duration::from_millis(SUMMON_FALLBACK_TIMEOUT_MS)) => {
                    let should_open = {
                        let mut s = this.inner.lock();
                        if !s.session_active || s.quitting || s.disposed || s.chat_open {
                            false
                        } else {
                            s.chat_open = true;
                            s.chat_may_hold_draft = true;
                            s.chat_open_mode = mode_owned;
                            s.chat_connection_id = resolve_allowed_connection(&s, None);
                            true
                        }
                    };
                    if should_open {
                        this.ensure_and_show_chat_window(None);
                    }
                }
            }
        });
    }

    pub fn set_preferences(self: &Arc<Self>, patch: CompanionBehaviorPreferencesPatch) -> Value {
        let has_overlay = self.overlay_window().is_some();
        let (changed, hide_fs_changed, eff_payload, to_save) = {
            let mut s = self.inner.lock();
            let prev_bs = is_battery_still(&s);
            let prev_eff = effective_prefs(&s, prev_bs);
            let mut next = s.preferences;
            if let Some(v) = patch.actor_size { next.actor_size = v; }
            if let Some(v) = patch.motion_mode { next.motion_mode = v; }
            if let Some(v) = patch.hide_on_full_screen { next.hide_on_full_screen = v; }
            if let Some(v) = patch.still_on_battery { next.still_on_battery = v; }

            let mut next_override = s.battery_still_override;
            if patch.motion_mode == Some(CompanionMotionMode::Still) || patch.still_on_battery.is_some() {
                next_override = false;
            } else if matches!(patch.motion_mode, Some(CompanionMotionMode::Calm | CompanionMotionMode::Lively))
                && s.on_battery
                && next.still_on_battery
            {
                next_override = true;
            }

            let prefs_changed = next != s.preferences;
            let hide_fs_changed = next.hide_on_full_screen != s.preferences.hide_on_full_screen;
            let override_changed = next_override != s.battery_still_override;
            if !prefs_changed && !override_changed {
                return Self::snapshot_from(&s, has_overlay);
            }
            s.preferences = next;
            s.battery_still_override = next_override;
            let snap = if prefs_changed {
                Some(Self::snapshot_prefs(&mut s))
            } else {
                None
            };
            let next_bs = is_battery_still(&s);
            let next_eff = effective_prefs(&s, next_bs);
            let payload = if prefs_changed || prev_eff != next_eff || prev_bs != next_bs {
                Some(json!({ "preferences": next_eff, "batteryStillActive": next_bs }))
            } else {
                None
            };
            (true, hide_fs_changed, payload, snap)
        };
        if let Some(snap) = to_save {
            self.persist_prefs(snap);
        }
        if changed {
            if hide_fs_changed {
                self.check_mac_fullscreen();
            }
            if let Some(payload) = eff_payload {
                self.ctx.bridge.emit("companion.preferencesChanged", payload, To::Audience);
                self.emit_state_changed();
            }
        }
        self.state_snapshot()
    }

    pub fn select_display(self: &Arc<Self>, display_id: i64) {
        let displays = platform::all_displays();
        if !displays.iter().any(|d| d.id == display_id) {
            return;
        }
        let to_save = {
            let mut s = self.inner.lock();
            s.displays_cache = displays;
            s.pinned_display_id = Some(display_id);
            s.active_display_id = Some(display_id);
            Self::snapshot_prefs(&mut s)
        };
        self.persist_prefs(to_save);
        self.handle_display_metrics_changed();
    }

    pub fn handle_display_metrics_changed(self: &Arc<Self>) {
        let displays = platform::all_displays();
        let (changed, work_area, chat_open, chat_planning, chat_anchor, pref_size) = {
            let mut s = self.inner.lock();
            let (active_id, next_wa) = pick_work_area(&displays, s.pinned_display_id, s.active_display_id, None);
            let changed = next_wa != s.work_area;
            s.displays_cache = displays;
            s.active_display_id = active_id;
            s.work_area = next_wa;
            (changed, next_wa, s.chat_open, s.chat_planning, s.chat_anchor, s.preferred_size)
        };
        if changed {
            if let Some(ow) = self.overlay_window() {
                platform::set_window_bounds(
                    &ow,
                    CompanionBounds {
                        x: work_area.x,
                        y: work_area.y,
                        width: work_area.width,
                        height: work_area.height,
                    },
                );
            }
            if chat_open && !chat_planning {
                if let Some(cw) = self.chat_window() {
                    platform::set_window_bounds(&cw, compute_companion_chat_bounds(work_area, chat_anchor, pref_size));
                }
            }
        }
        if chat_planning {
            if let Some(cw) = self.chat_window() {
                if let Some(cur) = platform::get_window_bounds(&cw) {
                    let wa = {
                        let s = self.inner.lock();
                        platform::display_matching(&s.displays_cache, cur)
                            .map(|d| d.work_area)
                            .unwrap_or(work_area)
                    };
                    platform::set_window_bounds(&cw, fit_companion_bounds(wa, cur));
                }
            }
        }
        self.emit_display_changed();
        self.check_mac_fullscreen();
        self.emit_state_changed();
    }

    pub fn handle_active_space_changed(self: &Arc<Self>) {
        let should_tuck = {
            let mut s = self.inner.lock();
            s.space_changed_at = Some(Instant::now());
            s.chat_planning && s.chat_behind
        };
        if should_tuck {
            if let Some(cw) = self.chat_window() {
                platform::hide_window(&cw);
            }
        }
        self.check_mac_fullscreen();
    }

    // ── Hub fact reactions ──────────────────────────────────────────────────

    pub fn sync_connections(&self) {
        let home_id = self.connections_port.home_id();
        let next = map_connections(&self.connections_port.list(), home_id.as_deref());
        let (changed, chat_open) = {
            let mut s = self.inner.lock();
            let c = s.home_connection_id != home_id || s.connections != next;
            if c {
                s.home_connection_id = home_id;
                s.connections = next;
            }
            (c, s.chat_open)
        };
        if changed {
            self.emit_state_changed();
            if chat_open {
                self.emit_chat_target_changed();
            }
        }
    }

    pub fn set_main_window_visible(&self, visible: bool) {
        let (teardown, keep_chat, changed) = {
            let mut s = self.inner.lock();
            if visible && s.session_active {
                s.main_window_visible = true;
                s.session_active = false;
                (true, s.chat_may_hold_draft, true)
            } else if s.main_window_visible != visible {
                s.main_window_visible = visible;
                (false, false, true)
            } else {
                (false, false, false)
            }
        };
        if teardown {
            self.teardown_windows(true, keep_chat);
        } else if changed {
            self.emit_state_changed();
        }
    }

    pub fn set_locale(&self, locale: String) {
        let changed = {
            let mut s = self.inner.lock();
            if s.locale == locale {
                false
            } else {
                s.locale = locale.clone();
                true
            }
        };
        if changed {
            self.ctx.bridge.emit("companion.localeChanged", json!({ "locale": locale }), To::Audience);
            self.emit_display_changed();
            self.emit_state_changed();
        }
    }

    pub fn set_theme(&self, theme: &str) {
        let next = if theme == "light" { "light" } else { "dark" };
        let changed = {
            let mut s = self.inner.lock();
            if s.theme == next {
                false
            } else {
                s.theme = next.to_owned();
                true
            }
        };
        if changed {
            if let Some(cw) = self.chat_window() {
                platform::set_chat_background(&cw, next);
            }
            self.ctx.bridge.emit("companion.themeChanged", json!({ "theme": next }), To::Audience);
        }
    }

    pub fn set_power_paused(self: &Arc<Self>, paused: bool) {
        let (changed, should_resume) = {
            let mut s = self.inner.lock();
            if s.power_paused == paused {
                return;
            }
            s.power_paused = paused;
            let resume = !paused && s.session_active && !s.snoozed && !s.quitting && !s.disposed;
            (true, resume)
        };
        if !changed {
            return;
        }
        if paused {
            self.stop_pointer_poll();
            self.inner.lock().fullscreen_gen += 1;
        } else if should_resume {
            if let Some(ow) = self.overlay_window() {
                if !self.inner.lock().overlay_visible {
                    self.apply_overlay_passthrough(true, true);
                    platform::show_window_inactive(&ow);
                    self.inner.lock().overlay_visible = true;
                }
                self.start_pointer_poll();
                self.check_mac_fullscreen();
            }
        }
        self.ctx.bridge.emit("companion.powerPaused", json!({ "paused": paused }), To::Audience);
        self.emit_state_changed();
    }

    pub fn set_on_battery(&self, on_battery: bool) {
        let payload = {
            let mut s = self.inner.lock();
            if s.on_battery == on_battery {
                return;
            }
            let prev_bs = is_battery_still(&s);
            let prev_eff = effective_prefs(&s, prev_bs);
            s.on_battery = on_battery;
            if !on_battery {
                s.battery_still_override = false;
            }
            let next_bs = is_battery_still(&s);
            let next_eff = effective_prefs(&s, next_bs);
            if prev_eff != next_eff || prev_bs != next_bs {
                Some(json!({ "preferences": next_eff, "batteryStillActive": next_bs }))
            } else {
                None
            }
        };
        if let Some(p) = payload {
            self.ctx.bridge.emit("companion.preferencesChanged", p, To::Audience);
            self.emit_state_changed();
        }
    }

    pub fn invalidate_appearance(&self, kind: String) {
        let has_overlay = self.overlay_window().is_some();
        let ok = {
            let s = self.inner.lock();
            !s.disposed && !s.quitting && s.enabled && s.overlay_visible && has_overlay
        };
        if ok {
            self.ctx.bridge.emit("companion.appearanceInvalidated", json!({ "kind": kind }), To::Audience);
        }
    }

    pub fn menu_command(self: &Arc<Self>, command: &str, argument: Value) {
        let cmd = command.strip_prefix("companion.").unwrap_or(command);
        match cmd {
            "toggleEnabled" => { self.toggle_enabled(); }
            "toggleSession" => {
                let active = {
                    let s = self.inner.lock();
                    s.overlay_visible || s.snoozed
                };
                if active {
                    let this = self.clone();
                    tauri::async_runtime::spawn(async move {
                        this.open_main_window(CompanionOpenMainWindowInput::default()).await;
                    });
                } else {
                    self.enter();
                }
            }
            "toggleSnoozed" => {
                let cur = self.inner.lock().snoozed;
                self.set_snoozed(!cur);
            }
            "resetPosition" => self.reset_position(),
            "summonChat" => self.summon_chat_internal(None),
            "openPlanning" => self.summon_chat_internal(Some("plan")),
            "setPreferences" => {
                if let Some(patch) = validate_set_preferences(&argument) {
                    self.set_preferences(patch);
                }
            }
            "selectDisplay" => {
                let id = argument.as_i64().or_else(|| validate_select_display(&argument));
                if let Some(id) = id {
                    self.select_display(id);
                }
            }
            _ => {}
        }
    }

    pub fn shutdown(&self) {
        {
            let mut s = self.inner.lock();
            s.quitting = true;
            s.disposed = true;
        }
        self.unregister_global_shortcut();
        self.teardown_windows(false, false);
    }
}

fn reset_chat_selection(s: &mut Inner) {
    s.chat_open = false;
    s.chat_connection_id = None;
    s.chat_anchor = None;
    s.chat_open_ask = false;
    s.chat_open_mode = None;
    s.chat_notice = None;
    s.chat_planning = false;
    s.chat_behind = false;
    s.conversation_bounds = None;
}

fn is_battery_still(s: &Inner) -> bool {
    s.on_battery
        && s.preferences.still_on_battery
        && !s.battery_still_override
        && s.preferences.motion_mode != CompanionMotionMode::Still
}

fn effective_prefs(s: &Inner, battery_still: bool) -> CompanionBehaviorPreferences {
    let mut p = s.preferences;
    if battery_still {
        p.motion_mode = CompanionMotionMode::Still;
    }
    p
}

fn format_displays(
    displays: &[DisplayInfo],
    active_id: Option<i64>,
    pinned_id: Option<i64>,
    locale: &str,
) -> Vec<CompanionDisplayDescriptor> {
    if displays.is_empty() {
        return Vec::new();
    }
    let ko = locale.trim().to_ascii_lowercase().starts_with("ko");
    let current_id = active_id
        .or(pinned_id)
        .or_else(|| displays.iter().find(|d| d.primary).map(|d| d.id))
        .unwrap_or(displays[0].id);
    displays
        .iter()
        .enumerate()
        .map(|(i, d)| {
            let suffix = if d.primary {
                if ko { " (주 모니터)" } else { " (Primary)" }
            } else {
                ""
            };
            let base = if !d.label.trim().is_empty() {
                d.label.trim().to_owned()
            } else if ko {
                format!("디스플레이 {}", i + 1)
            } else {
                format!("Display {}", i + 1)
            };
            CompanionDisplayDescriptor {
                id: d.id,
                label: format!("{base}{suffix} — {}×{}", d.work_area.width, d.work_area.height),
                active: d.id == current_id,
            }
        })
        .collect()
}

fn pick_work_area(
    displays: &[DisplayInfo],
    pinned_id: Option<i64>,
    active_id: Option<i64>,
    main_bounds: Option<CompanionBounds>,
) -> (Option<i64>, CompanionWorkArea) {
    if displays.is_empty() {
        return (None, CompanionWorkArea::default());
    }
    if let Some(pid) = pinned_id {
        if let Some(d) = displays.iter().find(|d| d.id == pid) {
            return (Some(d.id), d.work_area);
        }
    }
    if let Some(mb) = main_bounds {
        if let Some(d) = platform::display_matching(displays, mb) {
            return (Some(d.id), d.work_area);
        }
    }
    if let Some(aid) = active_id {
        if let Some(d) = displays.iter().find(|d| d.id == aid) {
            return (Some(d.id), d.work_area);
        }
    }
    let primary = displays.iter().find(|d| d.primary).unwrap_or(&displays[0]);
    (Some(primary.id), primary.work_area)
}

fn map_connections(raw: &[ConnectionInfo], home_id: Option<&str>) -> Vec<CompanionConnectionDescriptor> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for c in raw {
        if !is_valid_connection_id(&c.id) || !seen.insert(c.id.clone()) {
            continue;
        }
        let kind: &'static str = if Some(c.id.as_str()) == home_id {
            "home"
        } else if c.managed_key.is_some() {
            "wsl"
        } else {
            "remote"
        };
        let label = sanitize_connection_label(&c.label, if kind == "home" { "Home" } else { &c.id });
        out.push(CompanionConnectionDescriptor {
            id: c.id.clone(),
            kind,
            label,
        });
    }
    if let Some(hid) = home_id {
        if is_valid_connection_id(hid) && !seen.contains(hid) {
            out.insert(
                0,
                CompanionConnectionDescriptor {
                    id: hid.to_owned(),
                    kind: "home",
                    label: "Home".into(),
                },
            );
        }
    }
    out
}

fn resolve_allowed_connection(s: &Inner, requested: Option<&str>) -> Option<String> {
    if let Some(req) = requested {
        if !is_valid_connection_id(req) {
            return None;
        }
        if s.connections.iter().any(|c| c.id == req) {
            return Some(req.to_owned());
        }
        if s.connections.is_empty() && s.home_connection_id.as_deref() == Some(req) {
            return Some(req.to_owned());
        }
        return None;
    }
    if let Some(hid) = &s.home_connection_id {
        if is_valid_connection_id(hid) {
            return Some(hid.clone());
        }
    }
    s.connections.first().map(|c| c.id.clone())
}

fn point_in_bounds(x: i32, y: i32, b: CompanionBounds) -> bool {
    x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height
}
