//! Owner: 컴패니언·패키징 개발. Overlay and chat windows.

pub mod controller;
#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(target_os = "windows")]
pub mod windows;
pub mod types;

#[cfg(target_os = "macos")]
pub(crate) use self::macos as platform;
#[cfg(target_os = "windows")]
pub(crate) use self::windows as platform;

use std::sync::Arc;

use serde_json::{json, Value};

use crate::core::{
    bridge::BridgeError,
    ctx::Ctx,
    hub::Fact,
    ports,
    types::Role,
    BoxFuture, Result,
};

use self::{
    controller::CompanionController,
    types::*,
};

pub struct Deps {
    pub connections: Arc<dyn ports::Connections>,
    pub window: Arc<dyn ports::MainWindow>,
    pub state: Arc<dyn ports::ShellState>,
}

struct CompanionPort {
    controller: Arc<CompanionController>,
}

impl ports::Companion for CompanionPort {
    fn menu_state(&self) -> Value {
        self.controller.menu_state()
    }

    fn menu_command(&self, command: &str, argument: Value) {
        self.controller.menu_command(command, argument);
    }

    fn bootstrap(&self) -> Value {
        self.controller.state_snapshot()
    }

    fn shutdown(&self) -> BoxFuture<()> {
        let ctrl = self.controller.clone();
        Box::pin(async move {
            ctrl.shutdown();
        })
    }
}

pub fn build(ctx: &Ctx, deps: Deps) -> Result<Arc<dyn ports::Companion>> {
    platform::init(&ctx.app);
    let ctrl = CompanionController::new(ctx.clone(), deps.connections, deps.window, deps.state);

    register_bridge_actions(ctx, &ctrl);
    register_bootstrap_sections(ctx, &ctrl);

    // Subscribe to hub facts.
    let ctrl_facts = ctrl.clone();
    let mut facts = ctx.hub.follow();
    tauri::async_runtime::spawn(async move {
        loop {
            match facts.recv().await {
                Ok(Fact::ConnectionsChanged) => ctrl_facts.sync_connections(),
                Ok(Fact::LocaleChanged(locale)) => ctrl_facts.set_locale(locale),
                Ok(Fact::AppearanceChanged(app)) => ctrl_facts.set_theme(&app.scheme),
                Ok(Fact::MainWindowVisible(visible)) => ctrl_facts.set_main_window_visible(visible),
                Ok(Fact::PowerPaused(paused)) => ctrl_facts.set_power_paused(paused),
                Ok(Fact::OnBattery(on_battery)) => ctrl_facts.set_on_battery(on_battery),
                Ok(Fact::CompanionAppearanceInvalidated(kind)) => ctrl_facts.invalidate_appearance(kind),
                Ok(Fact::Quitting) => {
                    ctrl_facts.shutdown();
                    break;
                }
                Ok(_) => {}
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    // Install OS display/space/power observers.
    let c_disp = ctrl.clone();
    let c_space = ctrl.clone();
    let c_power = ctrl.clone();
    platform::install_observers(
        Arc::new(move || c_disp.handle_display_metrics_changed()),
        Arc::new(move || c_space.handle_active_space_changed()),
        Arc::new(move |paused| c_power.set_power_paused(paused)),
    );

    Ok(Arc::new(CompanionPort { controller: ctrl }))
}

fn register_bootstrap_sections(ctx: &Ctx, ctrl: &Arc<CompanionController>) {
    let c = ctrl.clone();
    ctx.bridge.section(Role::Main, "companion", move |_| c.state_snapshot());

    const OVERLAY_KEYS: &[&str] = &[
        "locale", "theme", "enabled", "overlayVisible", "snoozed", "paused",
        "mainWindowVisible", "homeConnectionId", "serverConnectionId", "connections",
        "displays", "workArea", "chatOpen", "chatPlanning", "chatInFront",
        "position", "preferences", "batteryStillActive", "shortcut",
    ];
    for &key in OVERLAY_KEYS {
        let c = ctrl.clone();
        ctx.bridge.section(Role::CompanionOverlay, key, move |_| c.overlay_bootstrap_section(key));
    }

    const CHAT_KEYS: &[&str] = &[
        "locale", "theme", "enabled", "mainWindowVisible", "homeConnectionId",
        "connections", "open", "connectionId", "openAsk", "openMode", "notice",
    ];
    for &key in CHAT_KEYS {
        let c = ctrl.clone();
        ctx.bridge.section(Role::CompanionChat, key, move |_| c.chat_bootstrap_section(key));
    }
}

fn register_bridge_actions(ctx: &Ctx, ctrl: &Arc<CompanionController>) {
    let c = ctrl.clone();
    ctx.bridge.on("companion.getState", move |args, _| {
        let c = c.clone();
        async move {
            if !validate_empty_object(&args) { return Err(BridgeError::InvalidArgs); }
            Ok(c.state_snapshot())
        }
    });

    let c = ctrl.clone();
    ctx.bridge.on("companion.enter", move |args, _| {
        let c = c.clone();
        async move {
            if !validate_empty_object(&args) { return Err(BridgeError::InvalidArgs); }
            c.enter();
            Ok(json!({ "ok": true }))
        }
    });

    let c = ctrl.clone();
    ctx.bridge.on("companion.setEnabled", move |args, _| {
        let c = c.clone();
        async move {
            let enabled = validate_bool_field(&args, "enabled").ok_or(BridgeError::InvalidArgs)?;
            Ok(c.set_enabled(enabled))
        }
    });

    let c = ctrl.clone();
    ctx.bridge.on("companion.setPointerPassthrough", move |args, _| {
        let c = c.clone();
        async move {
            let passthrough = validate_bool_field(&args, "passthrough").ok_or(BridgeError::InvalidArgs)?;
            c.set_pointer_passthrough(passthrough);
            Ok(json!({ "ok": true }))
        }
    });

    let c = ctrl.clone();
    ctx.bridge.on("companion.openChat", move |args, _| {
        let c = c.clone();
        async move {
            let input = validate_open_chat(&args).ok_or(BridgeError::InvalidArgs)?;
            c.open_chat(input);
            Ok(json!({ "ok": true }))
        }
    });

    let c = ctrl.clone();
    ctx.bridge.on("companion.setChatPlanning", move |args, _| {
        let c = c.clone();
        async move {
            let planning = validate_bool_field(&args, "planning").ok_or(BridgeError::InvalidArgs)?;
            c.set_chat_planning(planning);
            Ok(json!({ "ok": true }))
        }
    });

    let c = ctrl.clone();
    ctx.bridge.on("companion.chatReady", move |args, _| {
        let c = c.clone();
        async move {
            if !validate_empty_object(&args) { return Err(BridgeError::InvalidArgs); }
            c.chat_ready();
            Ok(json!({ "ok": true }))
        }
    });

    let c = ctrl.clone();
    ctx.bridge.on("companion.closeChat", move |args, _| {
        let c = c.clone();
        async move {
            if !validate_empty_object(&args) { return Err(BridgeError::InvalidArgs); }
            c.close_chat();
            Ok(json!({ "ok": true }))
        }
    });

    let c = ctrl.clone();
    ctx.bridge.on("companion.openMainWindow", move |args, _| {
        let c = c.clone();
        async move {
            let input = validate_open_main_window(&args).ok_or(BridgeError::InvalidArgs)?;
            c.open_main_window(input).await;
            Ok(json!({ "ok": true }))
        }
    });

    ctx.bridge.on("companion.openExternal", move |args, _| async move {
        let url = validate_open_external(&args).ok_or(BridgeError::InvalidArgs)?;
        match tokio::task::spawn_blocking(move || platform::open_external_url(&url)).await {
            Ok(Ok(())) => Ok(json!({ "ok": true })),
            Ok(Err(reason)) => Ok(json!({ "ok": false, "reason": reason })),
            Err(_) => Ok(json!({ "ok": false, "reason": "open_failed" })),
        }
    });

    let c = ctrl.clone();
    ctx.bridge.on("companion.savePosition", move |args, _| {
        let c = c.clone();
        async move {
            let pos = validate_save_position(&args).ok_or(BridgeError::InvalidArgs)?;
            c.save_position(pos);
            Ok(json!({ "ok": true }))
        }
    });

    let c = ctrl.clone();
    ctx.bridge.on("companion.setShortcut", move |args, _| {
        let c = c.clone();
        async move {
            let input = validate_set_shortcut(&args).ok_or(BridgeError::InvalidArgs)?;
            Ok(c.set_shortcut(input))
        }
    });

    let c = ctrl.clone();
    ctx.bridge.on("companion.summonChat", move |args, _| {
        let c = c.clone();
        async move {
            if !validate_empty_object(&args) { return Err(BridgeError::InvalidArgs); }
            c.summon_chat_internal(None);
            Ok(json!({ "ok": true }))
        }
    });

    let c = ctrl.clone();
    ctx.bridge.on("companion.setSnoozed", move |args, _| {
        let c = c.clone();
        async move {
            let snoozed = validate_bool_field(&args, "snoozed").ok_or(BridgeError::InvalidArgs)?;
            Ok(c.set_snoozed(snoozed))
        }
    });

    let c = ctrl.clone();
    ctx.bridge.on("companion.resetPosition", move |args, _| {
        let c = c.clone();
        async move {
            if !validate_empty_object(&args) { return Err(BridgeError::InvalidArgs); }
            c.reset_position();
            Ok(json!({ "ok": true }))
        }
    });

    let c = ctrl.clone();
    ctx.bridge.on("companion.setPreferences", move |args, _| {
        let c = c.clone();
        async move {
            let patch = validate_set_preferences(&args).ok_or(BridgeError::InvalidArgs)?;
            Ok(c.set_preferences(patch))
        }
    });

    let c = ctrl.clone();
    ctx.bridge.on("companion.selectDisplay", move |args, _| {
        let c = c.clone();
        async move {
            let id = validate_select_display(&args).ok_or(BridgeError::InvalidArgs)?;
            c.select_display(id);
            Ok(json!({ "ok": true }))
        }
    });
}
