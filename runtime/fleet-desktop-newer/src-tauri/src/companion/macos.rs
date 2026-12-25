//! Native macOS support for Companion windows, displays, cursor polling, fullscreen detection,
//! active Space/display/power notifications, and global shortcut parsing.

use std::collections::HashMap;
use std::ffi::CStr;
use std::sync::Arc;

use parking_lot::Mutex;

use block2::RcBlock;
use objc2::{
    define_class, msg_send,
    rc::Retained,
    runtime::{AnyClass, AnyObject, NSObject, NSObjectProtocol},
    ClassType, MainThreadMarker, MainThreadOnly,
};
use objc2_app_kit::{
    NSApplicationActivationOptions, NSApplicationDidChangeScreenParametersNotification, NSColor,
    NSEvent, NSEventType, NSPanel, NSResponder, NSRunningApplication, NSScreen, NSWindow,
    NSWindowCollectionBehavior, NSWindowStyleMask, NSWorkspace,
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

define_class!(
    #[unsafe(super(NSPanel, NSWindow, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "FleetCompanionOverlayPanel"]
    struct FleetCompanionOverlayPanel;

    impl FleetCompanionOverlayPanel {
        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main_window(&self) -> bool {
            false
        }

        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> bool {
            false
        }
    }
);

define_class!(
    #[unsafe(super(NSPanel, NSWindow, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "FleetCompanionChatPanel"]
    struct FleetCompanionChatPanel;

    impl FleetCompanionChatPanel {
        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main_window(&self) -> bool {
            false
        }

        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> bool {
            true
        }

        #[unsafe(method(sendEvent:))]
        fn send_event(&self, event: &NSEvent) {
            unsafe {
                if event.r#type() == NSEventType::LeftMouseDown && self.isMovableByWindowBackground() {
                    self.performWindowDragWithEvent(event);
                }
                let _: () = msg_send![super(self), sendEvent: event];
            }
        }
    }
);

/// Saved pre-conversion ObjC class per NSWindow pointer so we can restore it before teardown.
static ORIGINAL_CLASSES: std::sync::LazyLock<Mutex<HashMap<usize, usize>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

/// Converts a tao-created NSWindow into our zero-ivar NSPanel subclass using `object_setClass`.
/// Checks instance size against the real base class (unwrapping `NSKVONotifying_*` if AppKit/WKWebView
/// already attached KVO observers) and refuses conversion if the size check fails.
unsafe fn convert_window_to_panel<'a>(ns: &'a NSWindow, target_cls: &AnyClass) -> Result<&'a NSPanel, String> {
    let obj_ptr = (ns as *const NSWindow).cast::<AnyObject>() as *mut AnyObject;
    let current_cls = objc2::ffi::object_getClass(obj_ptr.cast());
    if current_cls.is_null() {
        return Err("panel_convert_failed: null current class".into());
    }
    let current_name = CStr::from_ptr(objc2::ffi::class_getName(current_cls)).to_string_lossy();
    let base_cls = if current_name.starts_with("NSKVONotifying_") {
        let sup = objc2::ffi::class_getSuperclass(current_cls);
        if sup.is_null() { current_cls } else { sup }
    } else {
        current_cls
    };
    let current_size = objc2::ffi::class_getInstanceSize(current_cls);
    let base_size = objc2::ffi::class_getInstanceSize(base_cls);
    let target_size = objc2::ffi::class_getInstanceSize(target_cls as *const AnyClass);
    let panel_size = objc2::ffi::class_getInstanceSize(NSPanel::class() as *const AnyClass);
    if target_size != panel_size || current_size < target_size || base_size < target_size {
        return Err(format!(
            "panel_convert_failed: size mismatch current={current_size} base={base_size} target={target_size} panel={panel_size}"
        ));
    }
    let target_ptr: *const AnyClass = target_cls;
    if current_cls != target_ptr {
        ORIGINAL_CLASSES.lock().entry(obj_ptr as usize).or_insert(current_cls as usize);
        objc2::ffi::object_setClass(obj_ptr.cast(), target_ptr);
    }
    Ok(&*(obj_ptr as *const NSPanel))
}

/// Restores the saved pre-conversion class (including any KVO subclass) and safely destroys the window on the main thread.
pub fn destroy_panel_window(window: &tauri::WebviewWindow) {
    let win = window.clone();
    let _ = on_main_sync_mtm(move |_mtm| {
        if let Some(ns) = ns_window_ref(&win) {
            let obj_ptr = (ns as *const NSWindow).cast::<AnyObject>() as *mut AnyObject;
            ns.orderOut(None);
            // Strip NonactivatingPanel before restoring TaoWindow/KVO class so NSWindow teardown sees valid flags.
            let clean_mask = ns.styleMask().difference(NSWindowStyleMask::NonactivatingPanel);
            ns.setStyleMask(clean_mask);
            let orig_cls_addr = ORIGINAL_CLASSES.lock().remove(&(obj_ptr as usize));
            if let Some(orig_cls_addr) = orig_cls_addr {
                unsafe {
                    let current_cls = objc2::ffi::object_getClass(obj_ptr.cast());
                    let current_name = if !current_cls.is_null() {
                        CStr::from_ptr(objc2::ffi::class_getName(current_cls)).to_string_lossy().into_owned()
                    } else {
                        String::new()
                    };
                    // Only restore directly if Foundation didn't wrap our panel in a fresh KVO subclass.
                    if !current_name.starts_with("NSKVONotifying_") {
                        objc2::ffi::object_setClass(obj_ptr.cast(), orig_cls_addr as *const AnyClass);
                    }
                }
            }
        }
        let _ = objc2::exception::catch(std::panic::AssertUnwindSafe(|| {
            let _ = win.destroy();
        }));
    });
}

#[derive(Debug, Clone)]
pub struct DisplayInfo {
    pub id: i64,
    pub label: String,
    pub primary: bool,
    pub work_area: CompanionWorkArea,
}

pub fn init(_app: &tauri::AppHandle) {}

pub fn on_main_sync<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    on_main_sync_mtm(move |_| work())
}

fn on_main_sync_mtm<T: Send + 'static>(work: impl FnOnce(MainThreadMarker) -> T + Send + 'static) -> Result<T, String> {
    if let Some(mtm) = MainThreadMarker::new() {
        return Ok(work(mtm));
    }
    let (tx, rx) = std::sync::mpsc::channel();
    dispatch2::DispatchQueue::main().exec_async(move || {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let _ = tx.send(work(mtm));
    });
    rx.recv()
        .map_err(|_| "main thread dispatch canceled".to_owned())
}

fn primary_screen_height(mtm: MainThreadMarker) -> f64 {
    NSScreen::screens(mtm)
        .firstObject()
        .map(|s| s.frame().size.height)
        .unwrap_or(900.0)
}

pub fn all_displays() -> Vec<DisplayInfo> {
    on_main_sync_mtm(|mtm| {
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
    .unwrap_or_default()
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
    on_main_sync_mtm(|mtm| {
        let primary_h = primary_screen_height(mtm);
        let pt = NSEvent::mouseLocation();
        if pt.x.is_finite() && pt.y.is_finite() {
            Some((pt.x, primary_h - pt.y))
        } else {
            None
        }
    })
    .ok()
    .flatten()
}

pub fn frontmost_external_app_pid() -> Option<i32> {
    let self_pid = std::process::id() as i32;
    on_main_sync_mtm(move |_mtm| {
        let ws = NSWorkspace::sharedWorkspace();
        let app = ws.frontmostApplication()?;
        let pid = app.processIdentifier();
        if pid > 0 && pid != self_pid { Some(pid) } else { None }
    })
    .ok()
    .flatten()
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

pub fn configure_overlay_window(window: &tauri::WebviewWindow, bounds: CompanionBounds) -> Result<(), String> {
    let win = window.clone();
    on_main_sync_mtm(move |mtm| {
        let Some(ns) = ns_window_ref(&win) else {
            return Err("overlay ns_window unavailable".into());
        };
        let panel = unsafe { convert_window_to_panel(ns, FleetCompanionOverlayPanel::class()) }?;
        let primary_h = primary_screen_height(mtm);
        panel.setStyleMask(NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel);
        panel.setFloatingPanel(true);
        panel.setWorksWhenModal(true);
        panel.setBecomesKeyOnlyIfNeeded(true);
        panel.setOpaque(false);
        panel.setBackgroundColor(Some(&NSColor::clearColor()));
        panel.setHasShadow(false);
        panel.setHidesOnDeactivate(false);
        panel.setMovable(false);
        panel.setLevel(NS_FLOATING_WINDOW_LEVEL);
        panel.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
        panel.setIgnoresMouseEvents(true);
        panel.setFrame_display(dip_bounds_to_cocoa_rect(bounds, primary_h), true);
        Ok(())
    })
    .and_then(|res| res)
}

pub fn set_window_bounds(window: &tauri::WebviewWindow, bounds: CompanionBounds) {
    let win = window.clone();
    let _ = on_main_sync_mtm(move |mtm| {
        let Some(ns) = ns_window_ref(&win) else { return };
        let primary_h = primary_screen_height(mtm);
        ns.setFrame_display(dip_bounds_to_cocoa_rect(bounds, primary_h), true);
    });
}

pub fn get_window_bounds(window: &tauri::WebviewWindow) -> Option<CompanionBounds> {
    let win = window.clone();
    on_main_sync_mtm(move |mtm| {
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
    .ok()
    .flatten()
}

pub fn set_overlay_passthrough(window: &tauri::WebviewWindow, passthrough: bool) {
    let win = window.clone();
    let _ = on_main_sync_mtm(move |_mtm| {
        if let Some(ns) = ns_window_ref(&win) {
            ns.setIgnoresMouseEvents(passthrough);
        }
    });
}

pub fn show_window_inactive(window: &tauri::WebviewWindow) {
    let win = window.clone();
    let _ = on_main_sync_mtm(move |_mtm| {
        if let Some(ns) = ns_window_ref(&win) {
            ns.orderFrontRegardless();
        }
    });
}

pub fn hide_window(window: &tauri::WebviewWindow) {
    let win = window.clone();
    let _ = on_main_sync_mtm(move |_mtm| {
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
) -> Result<(), String> {
    let win = window.clone();
    let is_light = theme == "light";
    on_main_sync_mtm(move |mtm| {
        let Some(ns) = ns_window_ref(&win) else {
            return Err("chat ns_window unavailable".into());
        };
        let panel = unsafe { convert_window_to_panel(ns, FleetCompanionChatPanel::class()) }?;
        let primary_h = primary_screen_height(mtm);
        panel.setStyleMask(
            NSWindowStyleMask::Borderless
                | NSWindowStyleMask::Resizable
                | NSWindowStyleMask::NonactivatingPanel,
        );
        panel.setFloatingPanel(!planning);
        panel.setWorksWhenModal(false);
        panel.setBecomesKeyOnlyIfNeeded(false);
        panel.setOpaque(false);
        panel.setHasShadow(true);
        panel.setHidesOnDeactivate(false);
        panel.setMovable(true);
        apply_chat_background_inner(panel, is_light);
        apply_chat_layer_inner(panel, planning, 0);
        panel.setAlphaValue(if veiled { 0.0 } else { 1.0 });
        panel.setFrame_display(dip_bounds_to_cocoa_rect(bounds, primary_h), true);
        if let Some(content) = panel.contentView() {
            content.setWantsLayer(true);
            unsafe {
                let layer: Option<Retained<AnyObject>> = objc2::msg_send![&*content, layer];
                if let Some(layer) = layer {
                    let _: () = objc2::msg_send![&*layer, setCornerRadius: 12.0_f64];
                    let _: () = objc2::msg_send![&*layer, setMasksToBounds: true];
                }
            }
        }
        Ok(())
    })
    .and_then(|res| res)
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
    let floating = !planning && dialog_guard_depth == 0;
    if ns.isKindOfClass(NSPanel::class()) {
        let panel = unsafe { &*(ns as *const NSWindow as *const NSPanel) };
        panel.setFloatingPanel(floating);
    }
    if floating {
        ns.setLevel(NS_FLOATING_WINDOW_LEVEL);
    } else {
        ns.setLevel(NS_NORMAL_WINDOW_LEVEL);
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
    let _ = on_main_sync_mtm(move |_mtm| {
        if let Some(ns) = ns_window_ref(&win) {
            apply_chat_layer_inner(ns, planning, dialog_guard_depth);
        }
    });
}

pub fn set_chat_opacity(window: &tauri::WebviewWindow, opacity: f64) {
    let win = window.clone();
    let _ = on_main_sync_mtm(move |_mtm| {
        if let Some(ns) = ns_window_ref(&win) {
            ns.setAlphaValue(opacity);
        }
    });
}

pub fn set_chat_background(window: &tauri::WebviewWindow, theme: &str) {
    let win = window.clone();
    let is_light = theme == "light";
    let _ = on_main_sync_mtm(move |_mtm| {
        if let Some(ns) = ns_window_ref(&win) {
            apply_chat_background_inner(ns, is_light);
        }
    });
}

pub fn show_and_focus_chat(window: &tauri::WebviewWindow) {
    let win = window.clone();
    let _ = on_main_sync_mtm(move |_mtm| {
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

pub fn install_observers(
    on_display: Arc<dyn Fn() + Send + Sync>,
    on_space: Arc<dyn Fn() + Send + Sync>,
    on_power_pause: Arc<dyn Fn(bool) + Send + Sync>,
) {
    install_macos_observers(on_display, on_space, on_power_pause);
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
