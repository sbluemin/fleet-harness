//! Native Windows support for Companion windows, displays, cursor polling, fullscreen detection,
//! display/power notifications, and global shortcut parsing using `windows` 0.62.
//!
//! Ports:
//! - `runtime/fleet-desktop/native/companion-windows/overlay.cc` (`WM_MOUSEACTIVATE` -> `MA_NOACTIVATE`)
//! - `runtime/fleet-desktop/src/windows-fullscreen.ts` (direct in-process Win32 fullscreen probe)

use std::ffi::c_void;
use std::sync::{Arc, OnceLock};
use std::thread::ThreadId;

use parking_lot::Mutex;
use tauri::window::Color;
use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};
use windows::{
    core::{BOOL, HSTRING, PCWSTR},
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::{
            Dwm::{
                DwmSetWindowAttribute, DWMWCP_ROUND, DWMWA_USE_IMMERSIVE_DARK_MODE,
                DWMWA_WINDOW_CORNER_PREFERENCE, DWM_WINDOW_CORNER_PREFERENCE,
            },
            Gdi::{
                EnumDisplayMonitors, GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, HDC,
                HMONITOR, MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST,
            },
        },
        System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS},
        UI::{
            HiDpi::{GetDpiForMonitor, GetDpiForWindow, MDT_EFFECTIVE_DPI},
            Shell::{
                DefSubclassProc, RemoveWindowSubclass, SHQueryUserNotificationState,
                SetWindowSubclass, ShellExecuteW, QUERY_USER_NOTIFICATION_STATE, QUNS_BUSY,
                QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
            },
            WindowsAndMessaging::{
                CreateWindowExW, DefWindowProcW, DispatchMessageW, EnumWindows, GetClassNameW,
                GetCursorPos, GetForegroundWindow, GetMessageW, GetWindowLongPtrW, GetWindowRect,
                GetWindowThreadProcessId, IsIconic, IsWindowVisible, RegisterClassW,
                SetForegroundWindow, SetLayeredWindowAttributes, SetWindowLongPtrW, SetWindowPos,
                ShowWindow, TranslateMessage, GWL_EXSTYLE, HTCLIENT, HWND_NOTOPMOST, HWND_TOPMOST,
                LWA_ALPHA, MA_NOACTIVATE, MSG, PBT_APMPOWERSTATUSCHANGE, PBT_APMRESUMEAUTOMATIC,
                PBT_APMRESUMESUSPEND, PBT_APMSUSPEND, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE,
                SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE, SW_SHOW,
                SW_SHOWNOACTIVATE, WINDOW_EX_STYLE, WINDOW_STYLE, WA_INACTIVE, WM_ACTIVATE,
                WM_DISPLAYCHANGE, WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_MBUTTONDOWN,
                WM_MOUSEACTIVATE, WM_NCDESTROY, WM_POWERBROADCAST, WM_RBUTTONDBLCLK,
                WM_RBUTTONDOWN, WM_SETTINGCHANGE, WNDCLASSW, WS_EX_APPWINDOW, WS_EX_LAYERED,
                WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
            },
        },
    },
};

use super::types::{CompanionBounds, CompanionWorkArea};

const OVERLAY_SUBCLASS_ID: usize = 1;
const CHAT_SUBCLASS_ID: usize = 2;
const MONITORINFOF_PRIMARY_FLAG: u32 = 1;

static CHAT_ACTIVATE_CB: OnceLock<Mutex<Option<Arc<dyn Fn(bool) + Send + Sync>>>> = OnceLock::new();

pub fn set_chat_activate_handler(cb: Arc<dyn Fn(bool) + Send + Sync>) {
    let slot = CHAT_ACTIVATE_CB.get_or_init(|| Mutex::new(None));
    *slot.lock() = Some(cb);
}

unsafe extern "system" fn chat_subclass_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    _ref_data: usize,
) -> LRESULT {
    if message == WM_ACTIVATE {
        let state = (wparam.0 & 0xffff) as u32;
        let active = state != WA_INACTIVE;
        let cb = CHAT_ACTIVATE_CB.get().and_then(|slot| slot.lock().clone());
        if let Some(cb) = cb {
            cb(active);
        }
    }
    if message == WM_NCDESTROY {
        let _ = RemoveWindowSubclass(hwnd, Some(chat_subclass_proc), id);
    }
    DefSubclassProc(hwnd, message, wparam, lparam)
}

static MAIN_THREAD_CTX: OnceLock<(ThreadId, tauri::AppHandle)> = OnceLock::new();

pub fn init(app: &tauri::AppHandle) {
    let _ = MAIN_THREAD_CTX.set((std::thread::current().id(), app.clone()));
}

#[derive(Debug, Clone)]
pub struct DisplayInfo {
    pub id: i64,
    pub label: String,
    pub primary: bool,
    pub work_area: CompanionWorkArea,
}

#[derive(Debug, Clone)]
struct MonitorMetrics {
    info: DisplayInfo,
    phys_work: RECT,
    scale: f64,
}

pub fn on_main_sync<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    if let Some((main_id, app)) = MAIN_THREAD_CTX.get() {
        if std::thread::current().id() == *main_id {
            return Ok(work());
        }
        let (tx, rx) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            let _ = tx.send(work());
        })
        .map_err(|e| format!("main thread dispatch failed: {e}"))?;
        return rx
            .recv()
            .map_err(|_| "main thread dispatch canceled".to_owned());
    }
    Ok(work())
}

fn hwnd_of(window: &tauri::WebviewWindow) -> Option<HWND> {
    let raw = window.hwnd().ok()?;
    if raw.0.is_null() { None } else { Some(HWND(raw.0)) }
}

fn monitor_scale(hmon: HMONITOR) -> f64 {
    let mut dpi_x: u32 = 96;
    let mut dpi_y: u32 = 96;
    if unsafe { GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) }.is_ok() && dpi_x > 0 {
        (dpi_x as f64) / 96.0
    } else {
        1.0
    }
}

fn enumerate_monitors() -> Vec<MonitorMetrics> {
    struct Collector {
        list: Vec<MonitorMetrics>,
    }

    unsafe extern "system" fn callback(
        hmon: HMONITOR,
        _hdc: HDC,
        _rect: *mut RECT,
        data: LPARAM,
    ) -> BOOL {
        let collector = &mut *(data.0 as *mut Collector);
        let mut mi = MONITORINFOEXW::default();
        mi.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if !GetMonitorInfoW(hmon, &mut mi.monitorInfo as *mut MONITORINFO).as_bool() {
            return BOOL(1);
        }
        let scale = monitor_scale(hmon).max(0.5);
        let rc = mi.monitorInfo.rcWork;
        let primary = (mi.monitorInfo.dwFlags & MONITORINFOF_PRIMARY_FLAG) != 0;
        let name_end = mi.szDevice.iter().position(|&c| c == 0).unwrap_or(mi.szDevice.len());
        let raw_name = String::from_utf16_lossy(&mi.szDevice[..name_end]);
        let idx = collector.list.len() + 1;
        let label = if raw_name.is_empty() {
            format!("Display {idx}")
        } else {
            raw_name.trim_start_matches("\\\\.\\").to_owned()
        };
        let work_area = CompanionWorkArea {
            x: (rc.left as f64 / scale).round() as i32,
            y: (rc.top as f64 / scale).round() as i32,
            width: ((rc.right - rc.left) as f64 / scale).round() as i32,
            height: ((rc.bottom - rc.top) as f64 / scale).round() as i32,
            scale_factor: scale,
        }
        .normalized();
        let id = hmon.0 as usize as i64;
        collector.list.push(MonitorMetrics {
            info: DisplayInfo { id, label, primary, work_area },
            phys_work: rc,
            scale,
        });
        BOOL(1)
    }

    let mut collector = Collector { list: Vec::new() };
    unsafe {
        let _ = EnumDisplayMonitors(
            None,
            None,
            Some(callback),
            LPARAM((&mut collector as *mut Collector) as isize),
        );
    }
    collector.list.sort_by_key(|m| !m.info.primary);
    collector.list
}

pub fn all_displays() -> Vec<DisplayInfo> {
    enumerate_monitors().into_iter().map(|m| m.info).collect()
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

fn dip_bounds_to_physical(bounds: CompanionBounds) -> (i32, i32, i32, i32) {
    let monitors = enumerate_monitors();
    let displays: Vec<DisplayInfo> = monitors.iter().map(|m| m.info.clone()).collect();
    if let Some(matched) = display_matching(&displays, bounds) {
        if let Some(m) = monitors.iter().find(|m| m.info.id == matched.id) {
            let x = m.phys_work.left + ((bounds.x - m.info.work_area.x) as f64 * m.scale).round() as i32;
            let y = m.phys_work.top + ((bounds.y - m.info.work_area.y) as f64 * m.scale).round() as i32;
            let w = (bounds.width as f64 * m.scale).round().max(1.0) as i32;
            let h = (bounds.height as f64 * m.scale).round().max(1.0) as i32;
            return (x, y, w, h);
        }
    }
    (bounds.x, bounds.y, bounds.width.max(1), bounds.height.max(1))
}

fn physical_rect_to_dip(rc: RECT, hwnd: HWND) -> CompanionBounds {
    let hmon = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
    let monitors = enumerate_monitors();
    if let Some(m) = monitors.iter().find(|m| (m.info.id as usize) == (hmon.0 as usize)) {
        let x = m.info.work_area.x + ((rc.left - m.phys_work.left) as f64 / m.scale).round() as i32;
        let y = m.info.work_area.y + ((rc.top - m.phys_work.top) as f64 / m.scale).round() as i32;
        let w = ((rc.right - rc.left) as f64 / m.scale).round().max(1.0) as i32;
        let h = ((rc.bottom - rc.top) as f64 / m.scale).round().max(1.0) as i32;
        return CompanionBounds { x, y, width: w, height: h };
    }
    let dpi = unsafe { GetDpiForWindow(hwnd) };
    let scale = if dpi > 0 { (dpi as f64) / 96.0 } else { 1.0 };
    CompanionBounds {
        x: (rc.left as f64 / scale).round() as i32,
        y: (rc.top as f64 / scale).round() as i32,
        width: ((rc.right - rc.left) as f64 / scale).round().max(1.0) as i32,
        height: ((rc.bottom - rc.top) as f64 / scale).round().max(1.0) as i32,
    }
}

/// Cursor location in top-left DIP coordinates (same space as CompanionWorkArea).
pub fn cursor_screen_point() -> Option<(f64, f64)> {
    let mut pt = POINT::default();
    if unsafe { GetCursorPos(&mut pt) }.is_err() {
        return None;
    }
    let hmon = unsafe { MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST) };
    let monitors = enumerate_monitors();
    if let Some(m) = monitors.iter().find(|m| (m.info.id as usize) == (hmon.0 as usize)) {
        let dx = m.info.work_area.x as f64 + (pt.x - m.phys_work.left) as f64 / m.scale;
        let dy = m.info.work_area.y as f64 + (pt.y - m.phys_work.top) as f64 / m.scale;
        return Some((dx, dy));
    }
    let scale = monitor_scale(hmon).max(0.5);
    Some((pt.x as f64 / scale, pt.y as f64 / scale))
}

static LAST_FRONT_HWND: Mutex<Option<(i32, isize)>> = Mutex::new(None);

pub fn frontmost_external_app_pid() -> Option<i32> {
    let self_pid = std::process::id();
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0.is_null() {
        return None;
    }
    let mut pid: u32 = 0;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    if pid > 0 && pid != self_pid {
        *LAST_FRONT_HWND.lock() = Some((pid as i32, hwnd.0 as isize));
        Some(pid as i32)
    } else {
        None
    }
}

pub fn restore_frontmost_app(pid: i32) {
    if pid <= 0 || pid as u32 == std::process::id() {
        return;
    }
    let saved = LAST_FRONT_HWND.lock().take();
    if let Some((saved_pid, raw_hwnd)) = saved {
        if saved_pid == pid && raw_hwnd != 0 {
            let hwnd = HWND(raw_hwnd as *mut c_void);
            unsafe {
                if IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() {
                    let mut wpid: u32 = 0;
                    GetWindowThreadProcessId(hwnd, Some(&mut wpid));
                    if wpid == pid as u32 {
                        let _ = SetForegroundWindow(hwnd);
                        return;
                    }
                }
            }
        }
    }
    struct Target {
        pid: u32,
        found: HWND,
    }
    unsafe extern "system" fn find_proc(hwnd: HWND, data: LPARAM) -> BOOL {
        let target = &mut *(data.0 as *mut Target);
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return BOOL(1);
        }
        let mut wpid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut wpid));
        if wpid == target.pid {
            target.found = hwnd;
            return BOOL(0);
        }
        BOOL(1)
    }
    let mut target = Target { pid: pid as u32, found: HWND::default() };
    unsafe {
        let _ = EnumWindows(Some(find_proc), LPARAM((&mut target as *mut Target) as isize));
        if !target.found.0.is_null() {
            let _ = SetForegroundWindow(target.found);
        }
    }
}

/// Exact Rust port of `runtime/fleet-desktop/native/companion-windows/overlay.cc`:
/// Keep activation veto on a non-focusable overlay window, while letting Windows dispatch
/// the initiating mouse button press (left/right/middle) to WebView2.
unsafe extern "system" fn overlay_subclass_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    _ref_data: usize,
) -> LRESULT {
    if message == WM_MOUSEACTIVATE {
        let hit_test = (lparam.0 as usize & 0xffff) as u32;
        let mouse_msg = ((lparam.0 as usize >> 16) & 0xffff) as u32;
        if hit_test == HTCLIENT
            && matches!(
                mouse_msg,
                WM_LBUTTONDOWN | WM_LBUTTONDBLCLK | WM_RBUTTONDOWN | WM_RBUTTONDBLCLK | WM_MBUTTONDOWN
            )
        {
            return LRESULT(MA_NOACTIVATE as isize);
        }
    }
    if message == WM_NCDESTROY {
        let _ = RemoveWindowSubclass(hwnd, Some(overlay_subclass_proc), id);
    }
    DefSubclassProc(hwnd, message, wparam, lparam)
}

fn overlay_ex_style(current: isize, passthrough: bool) -> isize {
    let base = (current & !(WS_EX_APPWINDOW.0 as isize))
        | (WS_EX_NOACTIVATE.0 as isize)
        | (WS_EX_TOOLWINDOW.0 as isize)
        | (WS_EX_TOPMOST.0 as isize);
    if passthrough {
        base | (WS_EX_LAYERED.0 as isize) | (WS_EX_TRANSPARENT.0 as isize)
    } else {
        base & !((WS_EX_TRANSPARENT.0 | WS_EX_LAYERED.0) as isize)
    }
}

pub fn configure_overlay_window(window: &tauri::WebviewWindow, bounds: CompanionBounds) -> Result<(), String> {
    let win = window.clone();
    on_main_sync(move || {
        let Some(hwnd) = hwnd_of(&win) else {
            return Err("overlay hwnd unavailable".into());
        };
        unsafe {
            // Do NOT call win.set_ignore_cursor_events() on Windows: tao recomputes GWL_EXSTYLE
            // from WindowFlags and wipes WS_EX_NOACTIVATE / WS_EX_TOOLWINDOW while restoring WS_EX_APPWINDOW.
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let desired = overlay_ex_style(ex, true);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, desired);
            let _ = SetWindowSubclass(hwnd, Some(overlay_subclass_proc), OVERLAY_SUBCLASS_ID, 0);
            let (px, py, pw, ph) = dip_bounds_to_physical(bounds);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                px,
                py,
                pw,
                ph,
                SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_FRAMECHANGED,
            );
        }
        Ok(())
    })
    .and_then(|res| res)
}

pub fn set_window_bounds(window: &tauri::WebviewWindow, bounds: CompanionBounds) {
    let win = window.clone();
    let _ = on_main_sync(move || {
        let Some(hwnd) = hwnd_of(&win) else { return };
        let (px, py, pw, ph) = dip_bounds_to_physical(bounds);
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                None,
                px,
                py,
                pw,
                ph,
                SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_NOZORDER,
            );
        }
    });
}

pub fn get_window_bounds(window: &tauri::WebviewWindow) -> Option<CompanionBounds> {
    let win = window.clone();
    on_main_sync(move || {
        let hwnd = hwnd_of(&win)?;
        let mut rc = RECT::default();
        if unsafe { GetWindowRect(hwnd, &mut rc) }.is_err() {
            return None;
        }
        Some(physical_rect_to_dip(rc, hwnd))
    })
    .ok()
    .flatten()
}

pub fn set_overlay_passthrough(window: &tauri::WebviewWindow, passthrough: bool) {
    let win = window.clone();
    let _ = on_main_sync(move || {
        if let Some(hwnd) = hwnd_of(&win) {
            unsafe {
                let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
                let next = overlay_ex_style(ex, passthrough);
                if next != ex {
                    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
                }
            }
        }
    });
}

pub fn show_window_inactive(window: &tauri::WebviewWindow) {
    let win = window.clone();
    let _ = on_main_sync(move || {
        if let Some(hwnd) = hwnd_of(&win) {
            unsafe {
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                let _ = SetWindowPos(
                    hwnd,
                    Some(HWND_TOPMOST),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
            }
        }
        let _ = win.with_webview(|view| unsafe {
            let _ = view.controller().SetIsVisible(true);
        });
    });
}

pub fn hide_window(window: &tauri::WebviewWindow) {
    let win = window.clone();
    let _ = on_main_sync(move || {
        let _ = win.with_webview(|view| unsafe {
            let _ = view.controller().SetIsVisible(false);
        });
        if let Some(hwnd) = hwnd_of(&win) {
            unsafe {
                let _ = ShowWindow(hwnd, SW_HIDE);
            }
        }
    });
}

pub fn destroy_panel_window(window: &tauri::WebviewWindow) {
    let win = window.clone();
    let _ = on_main_sync(move || {
        if let Some(hwnd) = hwnd_of(&win) {
            unsafe {
                let _ = RemoveWindowSubclass(hwnd, Some(overlay_subclass_proc), OVERLAY_SUBCLASS_ID);
                let _ = RemoveWindowSubclass(hwnd, Some(chat_subclass_proc), CHAT_SUBCLASS_ID);
                let _ = ShowWindow(hwnd, SW_HIDE);
            }
        }
        let _ = win.destroy();
    });
}

fn apply_chat_background_inner(win: &tauri::WebviewWindow, hwnd: HWND, is_light: bool) {
    let dark: i32 = if is_light { 0 } else { 1 };
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            (&dark as *const i32).cast::<c_void>(),
            std::mem::size_of::<i32>() as u32,
        );
    }
    let color = if is_light {
        Color(0xfc, 0xfc, 0xfc, 0xff)
    } else {
        Color(0x14, 0x14, 0x16, 0xff)
    };
    let _ = win.set_background_color(Some(color));
}

fn apply_chat_layer_inner(hwnd: HWND, planning: bool, dialog_guard_depth: usize) {
    let floating = !planning && dialog_guard_depth == 0;
    let insert_after = if floating { HWND_TOPMOST } else { HWND_NOTOPMOST };
    unsafe {
        let _ = SetWindowPos(
            hwnd,
            Some(insert_after),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
    }
}

fn apply_chat_opacity_inner(hwnd: HWND, opacity: f64) {
    let alpha = (opacity.clamp(0.0, 1.0) * 255.0).round() as u8;
    unsafe {
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        if alpha < 255 {
            if (ex & (WS_EX_LAYERED.0 as isize)) == 0 {
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | (WS_EX_LAYERED.0 as isize));
            }
            let _ = SetLayeredWindowAttributes(hwnd, windows::Win32::Foundation::COLORREF(0), alpha, LWA_ALPHA);
        } else if (ex & (WS_EX_LAYERED.0 as isize)) != 0 {
            let _ = SetLayeredWindowAttributes(hwnd, windows::Win32::Foundation::COLORREF(0), 255, LWA_ALPHA);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex & !(WS_EX_LAYERED.0 as isize));
        }
    }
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
    on_main_sync(move || {
        let Some(hwnd) = hwnd_of(&win) else {
            return Err("chat hwnd unavailable".into());
        };
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            SetWindowLongPtrW(
                hwnd,
                GWL_EXSTYLE,
                (ex & !(WS_EX_APPWINDOW.0 as isize)) | (WS_EX_TOOLWINDOW.0 as isize),
            );
            let _ = SetWindowSubclass(hwnd, Some(chat_subclass_proc), CHAT_SUBCLASS_ID, 0);
            let pref: DWM_WINDOW_CORNER_PREFERENCE = DWMWCP_ROUND;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                (&pref as *const DWM_WINDOW_CORNER_PREFERENCE).cast::<c_void>(),
                std::mem::size_of_val(&pref) as u32,
            );
            let (px, py, pw, ph) = dip_bounds_to_physical(bounds);
            let insert_after = if planning { HWND_NOTOPMOST } else { HWND_TOPMOST };
            let _ = SetWindowPos(
                hwnd,
                Some(insert_after),
                px,
                py,
                pw,
                ph,
                SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_FRAMECHANGED,
            );
        }
        apply_chat_background_inner(&win, hwnd, is_light);
        apply_chat_layer_inner(hwnd, planning, 0);
        apply_chat_opacity_inner(hwnd, if veiled { 0.0 } else { 1.0 });
        Ok(())
    })
    .and_then(|res| res)
}

pub fn set_chat_layer(window: &tauri::WebviewWindow, planning: bool, dialog_guard_depth: usize) {
    let win = window.clone();
    let _ = on_main_sync(move || {
        if let Some(hwnd) = hwnd_of(&win) {
            apply_chat_layer_inner(hwnd, planning, dialog_guard_depth);
        }
    });
}

pub fn set_chat_opacity(window: &tauri::WebviewWindow, opacity: f64) {
    let win = window.clone();
    let _ = on_main_sync(move || {
        if let Some(hwnd) = hwnd_of(&win) {
            apply_chat_opacity_inner(hwnd, opacity);
        }
    });
}

pub fn set_chat_background(window: &tauri::WebviewWindow, theme: &str) {
    let win = window.clone();
    let is_light = theme == "light";
    let _ = on_main_sync(move || {
        if let Some(hwnd) = hwnd_of(&win) {
            apply_chat_background_inner(&win, hwnd, is_light);
        }
    });
}

pub fn focus_chat_webview(window: &tauri::WebviewWindow) {
    let win = window.clone();
    let _ = on_main_sync(move || {
        let _ = win.with_webview(|view| unsafe {
            use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC;
            let _ = view.controller().SetIsVisible(true);
            let _ = view.controller().MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
        });
    });
}

pub fn show_and_focus_chat(window: &tauri::WebviewWindow) {
    let win = window.clone();
    let _ = on_main_sync(move || {
        let _ = win.with_webview(|view| unsafe {
            let _ = view.controller().SetIsVisible(true);
        });
        if let Some(hwnd) = hwnd_of(&win) {
            unsafe {
                let _ = ShowWindow(hwnd, SW_SHOW);
                let _ = SetForegroundWindow(hwnd);
            }
        }
        let _ = win.set_focus();
        let _ = win.with_webview(|view| unsafe {
            use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC;
            let _ = view.controller().MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
        });
    });
}

pub fn open_external_url(url: &str) -> Result<(), String> {
    let op = HSTRING::from("open");
    let target = HSTRING::from(url);
    let res = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(op.as_ptr()),
            PCWSTR(target.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOW,
        )
    };
    if (res.0 as usize) > 32 {
        Ok(())
    } else {
        Err("open_failed".into())
    }
}

/// Direct in-process Win32 port of `runtime/fleet-desktop/src/windows-fullscreen.ts`.
pub fn detect_fullscreen_space(_display: CompanionWorkArea) -> Option<bool> {
    let self_pid = std::process::id();
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return Some(false);
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 || pid == self_pid {
            return Some(false);
        }
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return Some(false);
        }
        let mut cls_buf = [0u16; 64];
        let cls_len = GetClassNameW(hwnd, &mut cls_buf);
        if cls_len > 0 {
            let class_name = String::from_utf16_lossy(&cls_buf[..cls_len as usize]);
            if matches!(
                class_name.as_str(),
                "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
            ) {
                return Some(false);
            }
        }
        if let Ok(quns) = SHQueryUserNotificationState() {
            let quns: QUERY_USER_NOTIFICATION_STATE = quns;
            if quns == QUNS_BUSY || quns == QUNS_RUNNING_D3D_FULL_SCREEN || quns == QUNS_PRESENTATION_MODE {
                return Some(true);
            }
        }
        let mut wr = RECT::default();
        if GetWindowRect(hwnd, &mut wr).is_err() {
            return Some(false);
        }
        let mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if mon.0.is_null() {
            return Some(false);
        }
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(mon, &mut mi).as_bool() {
            return Some(false);
        }
        let mr = mi.rcMonitor;
        Some(
            wr.left <= mr.left + 2
                && wr.top <= mr.top + 2
                && wr.right >= mr.right - 2
                && wr.bottom >= mr.bottom - 2,
        )
    }
}

struct ObserverCallbacks {
    on_display: Arc<dyn Fn() + Send + Sync>,
    on_power_pause: Arc<dyn Fn(bool) + Send + Sync>,
    on_battery: Option<Arc<dyn Fn(bool) + Send + Sync>>,
}

static OBSERVERS: OnceLock<Mutex<Option<ObserverCallbacks>>> = OnceLock::new();

pub fn query_on_battery() -> bool {
    let mut status = SYSTEM_POWER_STATUS::default();
    if unsafe { GetSystemPowerStatus(&mut status) }.is_ok() {
        status.ACLineStatus == 0
    } else {
        false
    }
}

/// Spawns a lightweight hidden Win32 top-level window thread to receive
/// `WM_DISPLAYCHANGE`, `WM_SETTINGCHANGE`, and `WM_POWERBROADCAST`.
pub fn install_observers(
    on_display: Arc<dyn Fn() + Send + Sync>,
    _on_space: Arc<dyn Fn() + Send + Sync>,
    on_power_pause: Arc<dyn Fn(bool) + Send + Sync>,
) {
    let slot = OBSERVERS.get_or_init(|| Mutex::new(None));
    *slot.lock() = Some(ObserverCallbacks {
        on_display,
        on_power_pause,
        on_battery: None,
    });

    std::thread::Builder::new()
        .name("fleet-companion-win-observers".into())
        .spawn(|| {
            unsafe extern "system" fn wnd_proc(
                hwnd: HWND,
                msg: u32,
                wparam: WPARAM,
                lparam: LPARAM,
            ) -> LRESULT {
                match msg {
                    WM_DISPLAYCHANGE | WM_SETTINGCHANGE => {
                        let cb = OBSERVERS
                            .get()
                            .and_then(|lock| lock.lock().as_ref().map(|c| c.on_display.clone()));
                        if let Some(cb) = cb {
                            cb();
                        }
                    }
                    WM_POWERBROADCAST => {
                        let event = wparam.0 as u32;
                        if event == PBT_APMSUSPEND {
                            let cb = OBSERVERS
                                .get()
                                .and_then(|lock| lock.lock().as_ref().map(|c| c.on_power_pause.clone()));
                            if let Some(cb) = cb {
                                cb(true);
                            }
                        } else if event == PBT_APMRESUMEAUTOMATIC || event == PBT_APMRESUMESUSPEND {
                            let cb = OBSERVERS
                                .get()
                                .and_then(|lock| lock.lock().as_ref().map(|c| c.on_power_pause.clone()));
                            if let Some(cb) = cb {
                                cb(false);
                            }
                        } else if event == PBT_APMPOWERSTATUSCHANGE {
                            let cb = OBSERVERS
                                .get()
                                .and_then(|lock| lock.lock().as_ref().and_then(|c| c.on_battery.clone()));
                            if let Some(on_bat) = cb {
                                on_bat(query_on_battery());
                            }
                        }
                    }
                    _ => {}
                }
                DefWindowProcW(hwnd, msg, wparam, lparam)
            }

            let class_name = HSTRING::from("FleetCompanionObserverWindow");
            unsafe {
                let wc = WNDCLASSW {
                    lpfnWndProc: Some(wnd_proc),
                    lpszClassName: PCWSTR(class_name.as_ptr()),
                    ..Default::default()
                };
                RegisterClassW(&wc);
                let Ok(hwnd) = CreateWindowExW(
                    WINDOW_EX_STYLE(0),
                    PCWSTR(class_name.as_ptr()),
                    PCWSTR::null(),
                    WINDOW_STYLE(0),
                    0,
                    0,
                    0,
                    0,
                    None,
                    None,
                    None,
                    None,
                ) else {
                    return;
                };
                if hwnd.0.is_null() {
                    return;
                }
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        })
        .ok();
}

/// Converts an Electron accelerator string (e.g. "Alt+Shift+M", "CommandOrControl+K") to a Tauri Shortcut.
/// On Windows, CommandOrControl / CmdOrCtrl maps to Control.
pub fn parse_shortcut_accelerator(accel: &str) -> Option<Shortcut> {
    let parts: Vec<&str> = accel.trim().split('+').collect();
    if parts.len() < 2 {
        return None;
    }
    let mut mods = Modifiers::empty();
    for &part in &parts[..parts.len() - 1] {
        match part {
            "Command" | "Cmd" | "Super" | "Meta" => mods |= Modifiers::SUPER,
            "Control" | "Ctrl" | "CommandOrControl" | "CmdOrCtrl" => mods |= Modifiers::CONTROL,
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
