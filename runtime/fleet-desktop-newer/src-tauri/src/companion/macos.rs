//! Native macOS support for Companion windows, displays, cursor polling, fullscreen detection,
//! active Space/display/power notifications, and global shortcut parsing.

use std::sync::Arc;

use block2::RcBlock;
use objc2::{rc::Retained, runtime::AnyObject, MainThreadMarker};
use objc2_app_kit::{
    NSApplicationActivationOptions, NSApplicationDidChangeScreenParametersNotification, NSColor,
    NSEvent, NSRunningApplication, NSScreen, NSWindow, NSWindowCollectionBehavior, NSWorkspace,
    NSWorkspaceActiveSpaceDidChangeNotification, NSWorkspaceDidWakeNotification,
    NSWorkspaceScreensDidSleepNotification, NSWorkspaceScreensDidWakeNotification,
    NSWorkspaceWillSleepNotification,
};
use objc2_core_foundation::{CFArray, CFDictionary, CFNumber, CFString};
use objc2_core_graphics::{CGWindowListCopyWindowInfo, CGWindowListOption};
use objc2_foundation::{
    ns_string, NSNotification, NSNotificationCenter, NSNumber, NSPoint, NSRect, NSSize, NSString,
};
use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};

use super::types::{CompanionBounds, CompanionWorkArea};

const NS_FLOATING_WINDOW_LEVEL: isize = 3;
const NS_NORMAL_WINDOW_LEVEL: isize = 0;

/// Desktop icon & wallpaper layers from runtime/fleet-desktop/src/macos-fullscreen.ts.
const DESKTOP_LAYERS: [i64; 2] = [-2_147_483_603, -2_147_483_625];

#[derive(Debug, Clone)]
pub struct DisplayInfo {
    pub id: i64,
    pub label: String,
    pub primary: bool,
    pub work_area: CompanionWorkArea,
}

pub fn on_main_sync<T: Send + 'static>(work: impl FnOnce(MainThreadMarker) -> T + Send + 'static) -> T {
    if let Some(mtm) = MainThreadMarker::new() {
        return work(mtm);
    }
    let (tx, rx) = std::sync::mpsc::channel();
    dispatch2::DispatchQueue::main().exec_async(move || {
        let mtm = MainThreadMarker::new().expect("main thread");
        let _ = tx.send(work(mtm));
    });
    rx.recv().expect("main thread dispatch")
}

fn primary_screen_height(mtm: MainThreadMarker) -> f64 {
    NSScreen::screens(mtm)
        .firstObject()
        .map(|s| s.frame().size.height)
        .unwrap_or(900.0)
}

pub fn all_displays() -> Vec<DisplayInfo> {
    on_main_sync(|mtm| {
        let screens = NSScreen::screens(mtm);
        let primary_h = primary_screen_height(mtm);
        let mut out = Vec::new();
        for (idx, screen) in screens.iter().enumerate() {
            let desc = screen.deviceDescription();
            let id = desc
                .objectForKey(ns_string!("NSScreenNumber"))
                .and_then(|obj| obj.downcast::<NSNumber>().ok())
                .map(|n| n.longLongValue())
                .unwrap_or((idx + 1) as i64);
            let label = screen.localizedName().to_string();
            let vis = screen.visibleFrame();
            let scale = screen.backingScaleFactor();
            // Convert Cocoa bottom-left origin to top-left DIP coordinates.
            let top_y = (primary_h - (vis.origin.y + vis.size.height)).round() as i32;
            out.push(DisplayInfo {
                id,
                label,
                primary: idx == 0,
                work_area: CompanionWorkArea {
                    x: vis.origin.x.round() as i32,
                    y: top_y,
                    width: vis.size.width.round() as i32,
                    height: vis.size.height.round() as i32,
                    scale_factor: scale,
                }
                .normalized(),
            });
        }
        out
    })
}

pub fn display_matching(displays: &[DisplayInfo], bounds: CompanionBounds) -> Option<DisplayInfo> {
    let cx = bounds.x + bounds.width / 2;
    let cy = bounds.y + bounds.height / 2;
    displays
        .iter()
        .find(|d| {
            cx >= d.work_area.x
                && cx < d.work_area.x + d.work_area.width
                && cy >= d.work_area.y
                && cy < d.work_area.y + d.work_area.height
        })
        .cloned()
        .or_else(|| {
            displays
                .iter()
                .max_by_key(|d| {
                    let ox = (bounds.x + bounds.width).min(d.work_area.x + d.work_area.width)
                        - bounds.x.max(d.work_area.x);
                    let oy = (bounds.y + bounds.height).min(d.work_area.y + d.work_area.height)
                        - bounds.y.max(d.work_area.y);
                    (ox.max(0) as i64) * (oy.max(0) as i64)
                })
                .cloned()
        })
}

/// Cursor location in top-left DIP coordinates (same space as CompanionWorkArea).
pub fn cursor_screen_point() -> Option<(f64, f64)> {
    on_main_sync(|mtm| {
        let primary_h = primary_screen_height(mtm);
        let pt = NSEvent::mouseLocation();
        if pt.x.is_finite() && pt.y.is_finite() {
            Some((pt.x, primary_h - pt.y))
        } else {
            None
        }
    })
}

pub fn frontmost_external_app_pid() -> Option<i32> {
    let self_pid = std::process::id() as i32;
    on_main_sync(move |_mtm| {
        let ws = NSWorkspace::sharedWorkspace();
        let app = ws.frontmostApplication()?;
        let pid = app.processIdentifier();
        if pid > 0 && pid != self_pid { Some(pid) } else { None }
    })
}

pub fn restore_frontmost_app(pid: i32) {
    if pid <= 0 || pid == std::process::id() as i32 {
        return;
    }
    dispatch2::DispatchQueue::main().exec_async(move || {
        if let Some(app) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) {
            #[allow(deprecated)]
            let _ = app.activateWithOptions(NSApplicationActivationOptions::ActivateIgnoringOtherApps);
        }
    });
}

fn ns_window_ref(window: &tauri::WebviewWindow) -> Option<&NSWindow> {
    let raw = window.ns_window().ok()?;
    if raw.is_null() {
        return None;
    }
    Some(unsafe { &*(raw as *const NSWindow) })
}

fn dip_bounds_to_cocoa_rect(bounds: CompanionBounds, primary_h: f64) -> NSRect {
    let y = primary_h - (bounds.y as f64 + bounds.height as f64);
    NSRect::new(
        NSPoint::new(bounds.x as f64, y),
        NSSize::new(bounds.width as f64, bounds.height as f64),
    )
}

pub fn configure_overlay_window(window: &tauri::WebviewWindow, bounds: CompanionBounds) {
    let win = window.clone();
    on_main_sync(move |mtm| {
        let Some(ns) = ns_window_ref(&win) else { return };
        let primary_h = primary_screen_height(mtm);
        ns.setOpaque(false);
        ns.setBackgroundColor(Some(&NSColor::clearColor()));
        ns.setHasShadow(false);
        ns.setHidesOnDeactivate(false);
        ns.setMovable(false);
        ns.setLevel(NS_FLOATING_WINDOW_LEVEL);
        ns.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
        ns.setIgnoresMouseEvents(true);
        ns.setFrame_display(dip_bounds_to_cocoa_rect(bounds, primary_h), true);
    });
}

pub fn set_window_bounds(window: &tauri::WebviewWindow, bounds: CompanionBounds) {
    let win = window.clone();
    on_main_sync(move |mtm| {
        let Some(ns) = ns_window_ref(&win) else { return };
        let primary_h = primary_screen_height(mtm);
        ns.setFrame_display(dip_bounds_to_cocoa_rect(bounds, primary_h), true);
    });
}

pub fn get_window_bounds(window: &tauri::WebviewWindow) -> Option<CompanionBounds> {
    let win = window.clone();
    on_main_sync(move |mtm| {
        let ns = ns_window_ref(&win)?;
        let primary_h = primary_screen_height(mtm);
        let frame = ns.frame();
        Some(CompanionBounds {
            x: frame.origin.x.round() as i32,
            y: (primary_h - (frame.origin.y + frame.size.height)).round() as i32,
            width: frame.size.width.round() as i32,
            height: frame.size.height.round() as i32,
        })
    })
}

pub fn set_overlay_passthrough(window: &tauri::WebviewWindow, passthrough: bool) {
    let win = window.clone();
    on_main_sync(move |_mtm| {
        if let Some(ns) = ns_window_ref(&win) {
            ns.setIgnoresMouseEvents(passthrough);
        }
    });
}

pub fn show_window_inactive(window: &tauri::WebviewWindow) {
    let win = window.clone();
    on_main_sync(move |_mtm| {
        if let Some(ns) = ns_window_ref(&win) {
            ns.orderFrontRegardless();
        }
    });
}

pub fn hide_window(window: &tauri::WebviewWindow) {
    let win = window.clone();
    on_main_sync(move |_mtm| {
        if let Some(ns) = ns_window_ref(&win) {
            ns.orderOut(None);
        }
    });
}

pub fn configure_chat_window(
    window: &tauri::WebviewWindow,
    bounds: CompanionBounds,
    theme: &str,
    planning: bool,
    veiled: bool,
) {
    let win = window.clone();
    let is_light = theme == "light";
    on_main_sync(move |mtm| {
        let Some(ns) = ns_window_ref(&win) else { return };
        let primary_h = primary_screen_height(mtm);
        ns.setOpaque(false);
        ns.setHasShadow(true);
        ns.setHidesOnDeactivate(false);
        ns.setMovable(true);
        apply_chat_background_inner(ns, is_light);
        apply_chat_layer_inner(ns, planning, 0);
        ns.setAlphaValue(if veiled { 0.0 } else { 1.0 });
        ns.setFrame_display(dip_bounds_to_cocoa_rect(bounds, primary_h), true);
        if let Some(content) = ns.contentView() {
            content.setWantsLayer(true);
            unsafe {
                let layer: Option<Retained<AnyObject>> = objc2::msg_send![&*content, layer];
                if let Some(layer) = layer {
                    let _: () = objc2::msg_send![&*layer, setCornerRadius: 12.0_f64];
                    let _: () = objc2::msg_send![&*layer, setMasksToBounds: true];
                }
            }
        }
    });
}

fn apply_chat_background_inner(ns: &NSWindow, is_light: bool) {
    let color = if is_light {
        // #fcfcfc
        NSColor::colorWithSRGBRed_green_blue_alpha(0xfc as f64 / 255.0, 0xfc as f64 / 255.0, 0xfc as f64 / 255.0, 1.0)
    } else {
        // #141416
        NSColor::colorWithSRGBRed_green_blue_alpha(0x14 as f64 / 255.0, 0x14 as f64 / 255.0, 0x16 as f64 / 255.0, 1.0)
    };
    ns.setBackgroundColor(Some(&color));
}

fn apply_chat_layer_inner(ns: &NSWindow, planning: bool, dialog_guard_depth: usize) {
    if planning || dialog_guard_depth > 0 {
        ns.setLevel(NS_NORMAL_WINDOW_LEVEL);
    } else {
        ns.setLevel(NS_FLOATING_WINDOW_LEVEL);
    }
    if planning {
        ns.setCollectionBehavior(NSWindowCollectionBehavior::empty());
    } else {
        ns.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces | NSWindowCollectionBehavior::FullScreenAuxiliary,
        );
    }
}

pub fn set_chat_layer(window: &tauri::WebviewWindow, planning: bool, dialog_guard_depth: usize) {
    let win = window.clone();
    on_main_sync(move |_mtm| {
        if let Some(ns) = ns_window_ref(&win) {
            apply_chat_layer_inner(ns, planning, dialog_guard_depth);
        }
    });
}

pub fn set_chat_opacity(window: &tauri::WebviewWindow, opacity: f64) {
    let win = window.clone();
    on_main_sync(move |_mtm| {
        if let Some(ns) = ns_window_ref(&win) {
            ns.setAlphaValue(opacity);
        }
    });
}

pub fn set_chat_background(window: &tauri::WebviewWindow, theme: &str) {
    let win = window.clone();
    let is_light = theme == "light";
    on_main_sync(move |_mtm| {
        if let Some(ns) = ns_window_ref(&win) {
            apply_chat_background_inner(ns, is_light);
        }
    });
}

pub fn show_and_focus_chat(window: &tauri::WebviewWindow) {
    let win = window.clone();
    on_main_sync(move |_mtm| {
        if let Some(ns) = ns_window_ref(&win) {
            ns.makeKeyAndOrderFront(None);
        }
    });
}

pub fn open_external_url(url: &str) -> Result<(), String> {
    std::process::Command::new("/usr/bin/open")
        .arg(url)
        .status()
        .map_err(|e| e.to_string())
        .and_then(|s| if s.success() { Ok(()) } else { Err("open_failed".into()) })
}

/// Direct CoreGraphics port of runtime/fleet-desktop/src/macos-fullscreen.ts.
pub fn detect_fullscreen_space(display: CompanionWorkArea) -> Option<bool> {
    let self_pid = std::process::id() as i64;
    let array = CGWindowListCopyWindowInfo(CGWindowListOption::OptionOnScreenOnly, 0)?;
    let count = CFArray::count(&array);
    let mut app_window = false;

    for i in 0..count {
        let ptr = unsafe { CFArray::value_at_index(&array, i) };
        if ptr.is_null() {
            continue;
        }
        let dict = unsafe { &*(ptr as *const CFDictionary) };
        let pid = cf_dict_i64(dict, "kCGWindowOwnerPID").unwrap_or(0);
        if pid == self_pid {
            continue;
        }
        let alpha = cf_dict_f64(dict, "kCGWindowAlpha").unwrap_or(0.0);
        if alpha <= 0.0 {
            continue;
        }
        let layer = cf_dict_i64(dict, "kCGWindowLayer").unwrap_or(0);
        let Some((x, y, width, height)) = cf_dict_bounds(dict) else { continue };

        let overlap_x = (x + width).min((display.x + display.width) as f64) - x.max(display.x as f64);
        let overlap_y = (y + height).min((display.y + display.height) as f64) - y.max(display.y as f64);
        if overlap_x <= 0.0 || overlap_y <= 0.0 {
            continue;
        }
        if DESKTOP_LAYERS.contains(&layer) && overlap_x >= (display.width - 2) as f64 {
            return Some(false);
        }
        if layer == 0 && overlap_x * overlap_y >= (display.width as f64) * (display.height as f64) * 0.1 {
            app_window = true;
        }
    }
    Some(app_window)
}

fn cf_dict_value(dict: &CFDictionary, key: &str) -> Option<*const std::ffi::c_void> {
    let cf_key = CFString::from_str(key);
    let key_ptr: *const CFString = &*cf_key;
    let val = unsafe { dict.value(key_ptr.cast()) };
    if val.is_null() { None } else { Some(val) }
}

fn cf_dict_i64(dict: &CFDictionary, key: &str) -> Option<i64> {
    let val = cf_dict_value(dict, key)?;
    let num = unsafe { &*(val as *const CFNumber) };
    num.as_i64()
}

fn cf_dict_f64(dict: &CFDictionary, key: &str) -> Option<f64> {
    let val = cf_dict_value(dict, key)?;
    let num = unsafe { &*(val as *const CFNumber) };
    num.as_f64()
}

fn cf_dict_bounds(dict: &CFDictionary) -> Option<(f64, f64, f64, f64)> {
    let val = cf_dict_value(dict, "kCGWindowBounds")?;
    let b = unsafe { &*(val as *const CFDictionary) };
    Some((
        cf_dict_f64(b, "X")?,
        cf_dict_f64(b, "Y")?,
        cf_dict_f64(b, "Width")?,
        cf_dict_f64(b, "Height")?,
    ))
}

/// Registers NSNotificationCenter observers for screen geometry, active Space, and sleep/wake.
/// Retained tokens are intentionally leaked for process lifetime.
pub fn install_macos_observers(
    on_display: Arc<dyn Fn() + Send + Sync>,
    on_space: Arc<dyn Fn() + Send + Sync>,
    on_power_pause: Arc<dyn Fn(bool) + Send + Sync>,
) {
    dispatch2::DispatchQueue::main().exec_async(move || {
        unsafe {
            let default_center = NSNotificationCenter::defaultCenter();
            let disp_block = RcBlock::new(move |_notif: std::ptr::NonNull<NSNotification>| {
                on_display();
            });
            let obs_disp = default_center.addObserverForName_object_queue_usingBlock(
                Some(NSApplicationDidChangeScreenParametersNotification),
                None,
                None,
                &disp_block,
            );
            std::mem::forget(obs_disp);

            let ws_center = NSWorkspace::sharedWorkspace().notificationCenter();
            let space_block = RcBlock::new(move |_notif: std::ptr::NonNull<NSNotification>| {
                on_space();
            });
            let obs_space = ws_center.addObserverForName_object_queue_usingBlock(
                Some(NSWorkspaceActiveSpaceDidChangeNotification),
                None,
                None,
                &space_block,
            );
            std::mem::forget(obs_space);

            let p1 = on_power_pause.clone();
            let sleep_block = RcBlock::new(move |_notif: std::ptr::NonNull<NSNotification>| p1(true));
            for name in [NSWorkspaceWillSleepNotification, NSWorkspaceScreensDidSleepNotification] {
                let obs = ws_center.addObserverForName_object_queue_usingBlock(Some(name), None, None, &sleep_block);
                std::mem::forget(obs);
            }

            let p2 = on_power_pause;
            let wake_block = RcBlock::new(move |_notif: std::ptr::NonNull<NSNotification>| p2(false));
            for name in [NSWorkspaceDidWakeNotification, NSWorkspaceScreensDidWakeNotification] {
                let obs = ws_center.addObserverForName_object_queue_usingBlock(Some(name), None, None, &wake_block);
                std::mem::forget(obs);
            }
        }
    });
}

/// Converts an Electron accelerator string (e.g. "Alt+Shift+M", "CommandOrControl+K") to a Tauri Shortcut.
pub fn parse_shortcut_accelerator(accel: &str) -> Option<Shortcut> {
    let parts: Vec<&str> = accel.trim().split('+').collect();
    if parts.len() < 2 {
        return None;
    }
    let mut mods = Modifiers::empty();
    for &part in &parts[..parts.len() - 1] {
        match part {
            "Command" | "Cmd" | "CommandOrControl" | "CmdOrCtrl" | "Super" | "Meta" => mods |= Modifiers::SUPER,
            "Control" | "Ctrl" => mods |= Modifiers::CONTROL,
            "Alt" | "Option" | "AltGr" => mods |= Modifiers::ALT,
            "Shift" => mods |= Modifiers::SHIFT,
            _ => return None,
        }
    }
    let code = match parts[parts.len() - 1] {
        "A" => Code::KeyA, "B" => Code::KeyB, "C" => Code::KeyC, "D" => Code::KeyD,
        "E" => Code::KeyE, "F" => Code::KeyF, "G" => Code::KeyG, "H" => Code::KeyH,
        "I" => Code::KeyI, "J" => Code::KeyJ, "K" => Code::KeyK, "L" => Code::KeyL,
        "M" => Code::KeyM, "N" => Code::KeyN, "O" => Code::KeyO, "P" => Code::KeyP,
        "Q" => Code::KeyQ, "R" => Code::KeyR, "S" => Code::KeyS, "T" => Code::KeyT,
        "U" => Code::KeyU, "V" => Code::KeyV, "W" => Code::KeyW, "X" => Code::KeyX,
        "Y" => Code::KeyY, "Z" => Code::KeyZ,
        "0" => Code::Digit0, "1" => Code::Digit1, "2" => Code::Digit2, "3" => Code::Digit3,
        "4" => Code::Digit4, "5" => Code::Digit5, "6" => Code::Digit6, "7" => Code::Digit7,
        "8" => Code::Digit8, "9" => Code::Digit9,
        "F1" => Code::F1, "F2" => Code::F2, "F3" => Code::F3, "F4" => Code::F4,
        "F5" => Code::F5, "F6" => Code::F6, "F7" => Code::F7, "F8" => Code::F8,
        "F9" => Code::F9, "F10" => Code::F10, "F11" => Code::F11, "F12" => Code::F12,
        "F13" => Code::F13, "F14" => Code::F14, "F15" => Code::F15, "F16" => Code::F16,
        "F17" => Code::F17, "F18" => Code::F18, "F19" => Code::F19, "F20" => Code::F20,
        "F21" => Code::F21, "F22" => Code::F22, "F23" => Code::F23, "F24" => Code::F24,
        "Space" => Code::Space, "Tab" => Code::Tab, "Enter" | "Return" => Code::Enter,
        "Escape" => Code::Escape, "Backspace" => Code::Backspace, "Delete" => Code::Delete,
        "Insert" => Code::Insert, "Home" => Code::Home, "End" => Code::End,
        "PageUp" => Code::PageUp, "PageDown" => Code::PageDown,
        "Up" => Code::ArrowUp, "Down" => Code::ArrowDown,
        "Left" => Code::ArrowLeft, "Right" => Code::ArrowRight,
        "Plus" => Code::Equal, "Minus" => Code::Minus, "Period" => Code::Period,
        "Comma" => Code::Comma, "Slash" => Code::Slash, "Backslash" => Code::Backslash,
        "BracketLeft" => Code::BracketLeft, "BracketRight" => Code::BracketRight,
        "Semicolon" => Code::Semicolon, "Quote" => Code::Quote, "Backquote" => Code::Backquote,
        _ => return None,
    };
    Some(Shortcut::new(Some(mods), code))
}

#[allow(dead_code)]
fn _keep_ns_string_used(_: &NSString) {}
