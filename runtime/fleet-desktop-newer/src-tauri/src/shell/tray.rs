//! macOS Menu Bar Icon (Tray) and Dock Icon identity.
//! Ports `runtime/fleet-desktop/src/tray.ts` and `identity.ts`.
//! Left-click opens/restores the main window; right-click displays the native context menu.

use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use parking_lot::Mutex;
use serde_json::Value;
use tauri::{
    image::Image,
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
    Wry,
};

use crate::core::{ctx::Ctx, Result};
use super::{menu, Base};

pub struct TrayController {
    tray: Mutex<Option<TrayIcon<Wry>>>,
}

impl TrayController {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            tray: Mutex::new(None),
        })
    }

    pub fn install(
        &self,
        base: &Arc<Base>,
        locale: &str,
        console_ready: bool,
        companion_state: &Value,
        update_state: Option<&Value>,
    ) -> Result<()> {
        let icon = load_tray_icon(&base.ctx)?;
        let tray_menu = menu::build_tray_menu(
            &base.ctx.app,
            locale,
            console_ready,
            companion_state,
            update_state,
        )?;
        let base_click = base.clone();
        let tooltip = if base.ctx.env.packaged {
            "Fleet Console"
        } else {
            "Fleet Console Dev"
        };
        let mut builder = TrayIconBuilder::with_id("fleet-tray")
            .tooltip(tooltip)
            .menu(&tray_menu)
            .show_menu_on_left_click(false)
            .on_tray_icon_event(move |_tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    base_click.window_ctrl.show_main_window();
                }
            });
        if let Some(img) = icon {
            builder = builder.icon(img);
        }
        let tray = builder.build(&base.ctx.app)?;
        *self.tray.lock() = Some(tray);
        Ok(())
    }

    pub fn refresh_menu(
        &self,
        base: &Arc<Base>,
        locale: &str,
        console_ready: bool,
        companion_state: &Value,
        update_state: Option<&Value>,
    ) {
        let tray = self.tray.lock().clone();
        let Some(tray) = tray else { return };
        if let Ok(next_menu) = menu::build_tray_menu(
            &base.ctx.app,
            locale,
            console_ready,
            companion_state,
            update_state,
        ) {
            let _ = tray.set_menu(Some(next_menu));
        }
    }
}

/// Applies the Fleet Console Dock icon on macOS (`identity.ts applyDesktopDockIcon`).
pub fn apply_dock_icon(_ctx: &Ctx) {
    #[cfg(target_os = "macos")]
    {
        let ctx = _ctx;
        let icon_path = resolve_build_asset(&ctx.env.resources, "icon.png");
        let Ok(bytes) = std::fs::read(&icon_path) else {
            return;
        };
        dispatch2::DispatchQueue::main().exec_async(move || unsafe {
            use objc2::{AllocAnyThread, MainThreadMarker};
            use objc2_app_kit::{NSApplication, NSImage};
            use objc2_foundation::NSData;

            let Some(mtm) = MainThreadMarker::new() else { return };
            let data = NSData::with_bytes(&bytes);
            if let Some(img) = NSImage::initWithData(NSImage::alloc(), &data) {
                let app = NSApplication::sharedApplication(mtm);
                app.setApplicationIconImage(Some(&img));
            }
        });
    }
}

/// Loads the full-color app icon for the Windows taskbar/window and Windows tray icon.
#[allow(dead_code)]
pub fn load_window_icon(ctx: &Ctx) -> Option<Image<'static>> {
    for name in ["icon.png", "icon.ico"] {
        let path = resolve_build_asset(&ctx.env.resources, name);
        if path.is_file() {
            if let Ok(bytes) = std::fs::read(&path) {
                if let Ok(img) = Image::from_bytes(&bytes) {
                    return Some(img.to_owned());
                }
            }
        }
    }
    None
}

fn load_tray_icon(ctx: &Ctx) -> Result<Option<Image<'static>>> {
    let candidates: &[&str] = if cfg!(target_os = "macos") {
        &["tray@2x.png", "tray.png"]
    } else {
        &["icon.png", "tray@2x.png", "tray.png"]
    };
    for name in candidates {
        let path = resolve_build_asset(&ctx.env.resources, name);
        if path.is_file() {
            let bytes = std::fs::read(&path)?;
            if let Ok(img) = Image::from_bytes(&bytes) {
                return Ok(Some(img.to_owned()));
            }
        }
    }
    Ok(None)
}

fn resolve_build_asset(resources: &Path, file_name: &str) -> PathBuf {
    let packaged = resources.join("build").join(file_name);
    if packaged.is_file() {
        return packaged;
    }
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../build")
        .join(file_name)
}
