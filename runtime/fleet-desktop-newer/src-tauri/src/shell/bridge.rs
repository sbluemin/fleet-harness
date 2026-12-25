//! `shell.*` bridge action handlers and bootstrap sections (`appVersion`, `locale`, `window`, `managed`).
//! Ports argument validation from `runtime/fleet-desktop-newer/bridge/shell.ts` and behavior from `own-screen-controller.ts`.

use std::sync::Arc;

use serde_json::{json, Value};

use crate::core::{
    bridge::{BridgeError, BridgeResult},
    ctx::Ctx,
    hub::Fact,
    types::{Appearance, Role},
};
use super::{
    managed::ManagedManager,
    managed_ops::ManagedOps,
    state::{is_srgb_hex_color, is_valid_bcp47_locale, DesktopStateStore},
    veil::VeilController,
    window::{is_allowed_external_url, open_external_url, open_local_chat_path, WindowController},
};

const BRIDGE_CATALOG_JSON: &str = include_str!("../../gen/bridge-catalog.json");

pub fn register_bootstrap_sections(
    ctx: &Ctx,
    state: Arc<DesktopStateStore>,
    window_ctrl: Arc<WindowController>,
    managed: Arc<ManagedManager>,
    managed_ops: Arc<ManagedOps>,
) {
    let app_version = ctx.app.package_info().version.to_string();
    ctx.bridge.section(Role::Main, "appVersion", move |_| json!(app_version));

    let state_locale = state.clone();
    ctx.bridge
        .section(Role::Main, "locale", move |_| json!(state_locale.locale()));

    let win_ctrl = window_ctrl.clone();
    ctx.bridge
        .section(Role::Main, "window", move |_| win_ctrl.bootstrap_window_section());

    let mgmt = managed.clone();
    let ops = managed_ops.clone();
    ctx.bridge.section(Role::Main, "managed", move |_| {
        let targets = mgmt.current_targets();
        let states = if targets.is_empty() {
            Vec::new()
        } else {
            ops.bootstrap_states()
        };
        json!({
            "targets": targets,
            "states": states,
            "canAddManaged": cfg!(target_os = "windows"),
            "canRequestPermission": cfg!(target_os = "macos"),
            "canCaptureWindow": true,
        })
    });
}

pub fn register_window_and_shell_handlers(
    ctx: &Ctx,
    state: Arc<DesktopStateStore>,
    window_ctrl: Arc<WindowController>,
    veil: Arc<VeilController>,
) {
    // shell.signalReady
    {
        let veil = veil.clone();
        ctx.bridge.on("shell.signalReady", move |args, _caller| {
            let veil = veil.clone();
            async move {
                validate_empty_object(&args)?;
                veil.signal_ready();
                Ok(json!({ "ok": true }))
            }
        });
    }

    // shell.setLocale
    {
        let state = state.clone();
        let hub = ctx.hub.clone();
        ctx.bridge.on("shell.setLocale", move |args, _caller| {
            let state = state.clone();
            let hub = hub.clone();
            async move {
                let locale = args
                    .as_object()
                    .and_then(|o| o.get("locale"))
                    .and_then(Value::as_str)
                    .filter(|s| is_valid_bcp47_locale(s))
                    .ok_or(BridgeError::InvalidArgs)?
                    .to_string();
                let _ = state.set_locale(&locale);
                hub.announce(Fact::LocaleChanged(locale));
                Ok(json!({ "ok": true }))
            }
        });
    }

    // shell.setAppearance
    {
        let state = state.clone();
        let window_ctrl = window_ctrl.clone();
        let hub = ctx.hub.clone();
        ctx.bridge.on("shell.setAppearance", move |args, _caller| {
            let state = state.clone();
            let window_ctrl = window_ctrl.clone();
            let hub = hub.clone();
            async move {
                let (scheme, background, foreground) = validate_appearance_args(&args)?;
                window_ctrl.set_appearance(&scheme, &background, &foreground);
                let appearance = Appearance {
                    scheme,
                    raw: args,
                };
                state.set_appearance(appearance.clone());
                hub.announce(Fact::AppearanceChanged(appearance));
                Ok(json!({ "ok": true }))
            }
        });
    }

    // shell.openExternal
    {
        let log = ctx.log.clone();
        ctx.bridge.on("shell.openExternal", move |args, _caller| {
            let log = log.clone();
            async move {
                let url = args
                    .as_object()
                    .and_then(|o| o.get("url"))
                    .and_then(Value::as_str)
                    .filter(|u| is_allowed_external_url(u))
                    .ok_or(BridgeError::InvalidArgs)?
                    .to_string();
                match open_external_url(&url) {
                    Ok(()) => Ok(json!({ "ok": true })),
                    Err(reason) => {
                        log.info(format!("own-screen openExternal failed: {reason}"));
                        Ok(json!({ "ok": false, "reason": reason }))
                    }
                }
            }
        });
    }

    // shell.openLocalPath
    {
        ctx.bridge.on("shell.openLocalPath", move |args, _caller| async move {
            let path = args
                .as_object()
                .and_then(|o| o.get("path"))
                .and_then(Value::as_str)
                .filter(|p| !p.is_empty() && p.len() <= 4096)
                .ok_or(BridgeError::InvalidArgs)?
                .to_string();
            match open_local_chat_path(&path) {
                Ok(()) => Ok(json!({ "ok": true })),
                Err(reason) => Ok(json!({ "ok": false, "reason": reason })),
            }
        });
    }

    // shell.windowMinimize
    {
        let wc = window_ctrl.clone();
        ctx.bridge.on("shell.windowMinimize", move |args, _caller| {
            let wc = wc.clone();
            async move {
                validate_empty_object(&args)?;
                wc.minimize();
                Ok(json!({ "ok": true }))
            }
        });
    }

    // shell.windowToggleMaximize
    {
        let wc = window_ctrl.clone();
        ctx.bridge.on("shell.windowToggleMaximize", move |args, _caller| {
            let wc = wc.clone();
            async move {
                validate_empty_object(&args)?;
                wc.toggle_maximize();
                Ok(json!({ "ok": true }))
            }
        });
    }

    // shell.windowClose
    {
        let wc = window_ctrl.clone();
        ctx.bridge.on("shell.windowClose", move |args, _caller| {
            let wc = wc.clone();
            async move {
                validate_empty_object(&args)?;
                wc.close_main();
                Ok(json!({ "ok": true }))
            }
        });
    }

    // shell.windowStartDrag (drags the caller's own window, including companion-chat)
    if BRIDGE_CATALOG_JSON.contains("\"shell.windowStartDrag\"") {
        let wc = window_ctrl.clone();
        ctx.bridge.on("shell.windowStartDrag", move |args, caller| {
            let wc = wc.clone();
            async move {
                validate_empty_object(&args)?;
                wc.start_window_drag(&caller.label);
                Ok(json!({ "ok": true }))
            }
        });
    }

    // shell.titleBarSetBand
    {
        let wc = window_ctrl.clone();
        ctx.bridge.on("shell.titleBarSetBand", move |args, _caller| {
            let wc = wc.clone();
            async move {
                let height = args
                    .as_object()
                    .and_then(|o| o.get("height"))
                    .and_then(Value::as_f64)
                    .filter(|h| h.is_finite() && (24.0..=128.0).contains(h))
                    .ok_or(BridgeError::InvalidArgs)?;
                wc.set_band_height(height.round() as i64);
                Ok(json!({ "ok": true }))
            }
        });
    }

    // shell.titleBarSetBackdropTransparent
    {
        let wc = window_ctrl.clone();
        ctx.bridge
            .on("shell.titleBarSetBackdropTransparent", move |args, _caller| {
                let wc = wc.clone();
                async move {
                    let transparent = args
                        .as_object()
                        .and_then(|o| o.get("transparent"))
                        .and_then(Value::as_bool)
                        .ok_or(BridgeError::InvalidArgs)?;
                    wc.set_backdrop_transparent(transparent);
                    Ok(json!({ "ok": true }))
                }
            });
    }
}

pub fn validate_empty_object(args: &Value) -> std::result::Result<(), BridgeError> {
    match args {
        Value::Null => Ok(()),
        Value::Object(map) if map.is_empty() => Ok(()),
        _ => Err(BridgeError::InvalidArgs),
    }
}

fn validate_appearance_args(
    args: &Value,
) -> std::result::Result<(String, String, String), BridgeError> {
    let obj = args.as_object().ok_or(BridgeError::InvalidArgs)?;
    let scheme = obj
        .get("scheme")
        .and_then(Value::as_str)
        .filter(|&s| s == "light" || s == "dark")
        .ok_or(BridgeError::InvalidArgs)?;
    let bg = obj
        .get("background")
        .and_then(Value::as_str)
        .filter(|s| is_srgb_hex_color(s))
        .ok_or(BridgeError::InvalidArgs)?;
    let fg = obj
        .get("foreground")
        .and_then(Value::as_str)
        .filter(|s| is_srgb_hex_color(s))
        .ok_or(BridgeError::InvalidArgs)?;
    if let Some(surfaces) = obj.get("surfaces") {
        let s = surfaces.as_object().ok_or(BridgeError::InvalidArgs)?;
        for key in ["bg", "bgDeep", "surface", "scrim"] {
            s.get(key)
                .and_then(Value::as_str)
                .filter(|v| is_srgb_hex_color(v))
                .ok_or(BridgeError::InvalidArgs)?;
        }
    }
    Ok((scheme.to_string(), bg.to_string(), fg.to_string()))
}

#[allow(dead_code)]
pub fn ok_result() -> BridgeResult {
    Ok(json!({ "ok": true }))
}
