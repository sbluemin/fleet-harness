//! Owner: 화면·더 월드 개발. Device fonts, live window capture, remote stream publisher.
pub mod frames;

use std::sync::Arc;

use parking_lot::Mutex;
use serde_json::json;

use crate::core::{ctx::Ctx, hub::Fact, ports, types::Role, Result};

pub struct Deps {
    pub connections: Arc<dyn ports::Connections>,
    pub managed: Arc<dyn ports::ManagedConsoles>,
}

pub fn build(ctx: &Ctx, _deps: Deps) -> Result<()> {
    let font_scale = Arc::new(Mutex::new(1.0_f64));
    let scale_for_bootstrap = font_scale.clone();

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
                    frames::clear_label(&label);
                }
                Ok(Fact::Quitting) | Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                _ => {}
            }
        }
    });

    Ok(())
}
