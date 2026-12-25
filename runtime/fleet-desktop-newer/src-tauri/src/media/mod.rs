//! Owner: 화면·더 월드 개발. Device fonts, clipboard fallback, live window capture, remote stream publisher.
pub mod capture;
pub mod clipboard;
pub mod fonts;
pub mod frames;
mod preview;
pub mod publisher;

use std::sync::Arc;

use parking_lot::Mutex;
use serde_json::{json, Value};

use crate::core::{
    bridge::{as_binary, BridgeError},
    ctx::Ctx,
    hub::Fact,
    ports,
    types::Role,
    Result,
};

pub struct Deps {
    pub connections: Arc<dyn ports::Connections>,
    pub managed: Arc<dyn ports::ManagedConsoles>,
}

fn validate_empty_object(args: &Value) -> std::result::Result<(), BridgeError> {
    match args {
        Value::Null => Ok(()),
        Value::Object(map) if map.is_empty() => Ok(()),
        _ => Err(BridgeError::InvalidArgs),
    }
}

pub fn build(ctx: &Ctx, deps: Deps) -> Result<()> {
    let font_scale = Arc::new(Mutex::new(1.0_f64));
    let scale_for_bootstrap = font_scale.clone();
    let previews = preview::PreviewManager::new(
        ctx.clone(),
        deps.connections.clone(),
        deps.managed.clone(),
    );
    publisher::build(ctx, deps)?;

    ctx.bridge.section(Role::Main, "fonts", move |_| {
        let scale = *scale_for_bootstrap.lock();
        json!({ "scale": scale })
    });
    ctx.bridge.section(Role::Main, "pages", |_| {
        json!({ "viewport": null, "presentations": [] })
    });
    ctx.bridge.section(Role::Main, "popupLayer", |_| {
        json!({ "mode": "same-document" })
    });

    ctx.bridge.on("shell.listDeviceFonts", |args, _caller| async move {
        validate_empty_object(&args)?;
        let families = tokio::task::spawn_blocking(fonts::list_device_font_families)
            .await
            .map_err(|err| BridgeError::Failed(err.to_string()))?;
        Ok(json!({ "families": families }))
    });

    ctx.bridge.on("shell.clipboardWrite", |args, _caller| async move {
        let map = args.as_object().ok_or(BridgeError::InvalidArgs)?;
        if map.len() != 1 {
            return Err(BridgeError::InvalidArgs);
        }
        if let Some(text_val) = map.get("text") {
            let text = text_val.as_str().ok_or(BridgeError::InvalidArgs)?;
            if text.len() > clipboard::MAX_CLIPBOARD_TEXT_BYTES {
                return Err(BridgeError::InvalidArgs);
            }
            let ok = clipboard::write_text(text.to_owned()).await;
            return Ok(json!({ "ok": ok }));
        }
        if let Some(png_val) = map.get("pngBytes") {
            let bytes = as_binary(png_val).ok_or(BridgeError::InvalidArgs)?;
            if !clipboard::is_valid_png(&bytes) {
                return Err(BridgeError::InvalidArgs);
            }
            let ok = clipboard::write_png(bytes).await;
            return Ok(json!({ "ok": ok }));
        }
        Err(BridgeError::InvalidArgs)
    });

    {
        let previews = previews.clone();
        ctx.bridge.on("shell.managedPrepareCapture", move |args, caller| {
            let previews = previews.clone();
            async move {
                let (target, window_id) = preview::validate_prepare_args(&args)?;
                Ok(previews.prepare(caller.label, target, window_id).await)
            }
        });
    }

    {
        let previews = previews.clone();
        ctx.bridge.on("shell.managedClearCapture", move |args, caller| {
            let previews = previews.clone();
            async move {
                let capture_id = preview::validate_clear_args(&args)?;
                previews.clear(&caller.label, capture_id.as_deref());
                Ok(json!({ "ok": true }))
            }
        });
    }

    let mut facts = ctx.hub.follow();
    tauri::async_runtime::spawn(async move {
        loop {
            match facts.recv().await {
                Ok(Fact::ZoomChanged(scale)) => {
                    if scale.is_finite() && scale > 0.0 {
                        *font_scale.lock() = scale;
                    }
                }
                Ok(Fact::DocumentGone(label)) => {
                    previews.clear(&label, None);
                    frames::clear_label(&label);
                }
                Ok(Fact::Quitting) | Err(tokio::sync::broadcast::error::RecvError::Closed) => {
                    previews.clear_all();
                    break;
                }
                _ => {}
            }
        }
    });

    Ok(())
}
