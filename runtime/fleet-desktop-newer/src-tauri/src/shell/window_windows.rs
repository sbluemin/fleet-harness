//! Windows main window chrome, transparent layered caption buttons (height 52, symbolColor,
//! zoom & DPI tracking, Windows 11 Snap Layouts via HTMAXBUTTON), top resize edge hit-testing,
//! menu-free Ctrl/F5 keyboard shortcuts, monitor work areas, AppUserModelID, and power/wake events.
//! Ports `window-policy.ts`, `title-bar-overlay-refresh.ts`, `shell-window.ts`, and `identity.ts`.
#![allow(dead_code)]

use std::{
    cell::Cell,
    ffi::OsStr,
    os::windows::ffi::OsStrExt,
    ptr,
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Arc, Once, OnceLock,
    },
};

use parking_lot::Mutex;
use serde_json::json;
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::core::{bridge::To, hub::Fact};
use super::{
    window::{
        parse_hex_rgba_u8, resolve_windows_title_bar_overlay, zoomed_overlay_height, Rect,
        WindowController, DEFAULT_WINDOW_HEIGHT, DEFAULT_WINDOW_WIDTH,
        WINDOWS_CAPTION_BUTTONS_WIDTH_DIP,
    },
    Base,
};

type Hwnd = *mut std::ffi::c_void;
type Hinstance = *mut std::ffi::c_void;
type Hmenu = *mut std::ffi::c_void;
type Hdc = *mut std::ffi::c_void;
type Hbitmap = *mut std::ffi::c_void;
type Hmonitor = *mut std::ffi::c_void;
type Hbrush = *mut std::ffi::c_void;
type Hicon = *mut std::ffi::c_void;
type Hcursor = *mut std::ffi::c_void;
type Hgdiobj = *mut std::ffi::c_void;
type Wparam = usize;
type Lparam = isize;
type Lresult = isize;
type Dword = u32;
type Uint = u32;
type Bool = i32;

const MAIN_SUBCLASS_ID: usize = 0x464C_4D4E;

const CS_VREDRAW: Uint = 0x0001;
const CS_HREDRAW: Uint = 0x0002;
const CS_DBLCLKS: Uint = 0x0008;

const WS_CHILD: Dword = 0x4000_0000;
const WS_CLIPSIBLINGS: Dword = 0x0400_0000;
const WS_EX_LAYERED: Dword = 0x0008_0000;
const WS_EX_NOREDIRECTIONBITMAP: Dword = 0x0020_0000;

const GWL_EXSTYLE: i32 = -20;
const LWA_ALPHA: Dword = 0x0000_0002;

const SWP_NOSIZE: Uint = 0x0001;
const SWP_NOACTIVATE: Uint = 0x0010;
const SWP_SHOWWINDOW: Uint = 0x0040;

const SW_HIDE: i32 = 0;
const SW_SHOWNOACTIVATE: i32 = 4;

const HOVER_DEFAULT: Dword = 0xFFFF_FFFF;

const IDC_ARROW: *const u16 = 32512usize as *const u16;
const IDC_SIZENWSE: *const u16 = 32642usize as *const u16;
const IDC_SIZENESW: *const u16 = 32643usize as *const u16;
const IDC_SIZENS: *const u16 = 32645usize as *const u16;

const WM_DESTROY: Uint = 0x0002;
const WM_SIZE: Uint = 0x0005;
const WM_ACTIVATE: Uint = 0x0006;
const WM_SETFOCUS: Uint = 0x0007;
const WM_QUERYENDSESSION: Uint = 0x0011;
const WM_ENDSESSION: Uint = 0x0016;
const WM_SHOWWINDOW: Uint = 0x0018;
const WM_CANCELMODE: Uint = 0x001F;
const WM_SETCURSOR: Uint = 0x0020;
const WM_WINDOWPOSCHANGED: Uint = 0x0047;
const WM_NCHITTEST: Uint = 0x0084;
const WM_NCMOUSEMOVE: Uint = 0x00A0;
const WM_NCLBUTTONDOWN: Uint = 0x00A1;
const WM_NCLBUTTONUP: Uint = 0x00A2;
const WM_NCLBUTTONDBLCLK: Uint = 0x00A3;
const WM_NCRBUTTONDOWN: Uint = 0x00A4;
const WM_NCRBUTTONUP: Uint = 0x00A5;
const WM_NCRBUTTONDBLCLK: Uint = 0x00A6;
const WM_KEYDOWN: Uint = 0x0100;
const WM_SYSCOMMAND: Uint = 0x0112;
const WM_PARENTNOTIFY: Uint = 0x0210;
const WM_CAPTURECHANGED: Uint = 0x0215;
const WM_POWERBROADCAST: Uint = 0x0218;
const WM_EXITSIZEMOVE: Uint = 0x0232;
const WM_DPICHANGED: Uint = 0x02E0;
const WM_NCMOUSELEAVE: Uint = 0x02A2;
const WM_MOUSELEAVE: Uint = 0x02A3;

const HTMINBUTTON: Lresult = 8;
const HTMAXBUTTON: Lresult = 9;
const HTTOP: Lresult = 12;
const HTTOPLEFT: Lresult = 13;
const HTTOPRIGHT: Lresult = 14;
const HTCLOSE: Lresult = 20;

const SC_MINIMIZE: Wparam = 0xF020;
const SC_MAXIMIZE: Wparam = 0xF030;
const SC_CLOSE: Wparam = 0xF060;
const SC_RESTORE: Wparam = 0xF120;

const PBT_APMRESUMESUSPEND: Wparam = 0x0007;
const PBT_APMPOWERSTATUSCHANGE: Wparam = 0x000A;
const PBT_APMRESUMEAUTOMATIC: Wparam = 0x0012;

const SM_CXSIZEFRAME: i32 = 32;
const SM_CYSIZEFRAME: i32 = 33;
const SM_CXPADDEDBORDER: i32 = 92;

const TME_LEAVE: Dword = 0x0000_0002;
const TME_NONCLIENT: Dword = 0x0000_0010;

const DWMWA_USE_IMMERSIVE_DARK_MODE: Dword = 20;
const DWMWA_WINDOW_CORNER_PREFERENCE: Dword = 33;
const DWMWCP_ROUND: Dword = 2;

const BI_RGB: Dword = 0;
const DIB_RGB_COLORS: Uint = 0;
const AC_SRC_OVER: u8 = 0;
const AC_SRC_ALPHA: u8 = 1;
const ULW_ALPHA: Dword = 0x0000_0002;

const MONITORINFOF_PRIMARY: Dword = 0x0000_0001;
const MDT_EFFECTIVE_DPI: i32 = 0;

const VK_SHIFT: i32 = 0x10;
const VK_CONTROL: i32 = 0x11;
const VK_MENU: i32 = 0x12;
const VK_0: u32 = 0x30;
const VK_R: u32 = 0x52;
const VK_W: u32 = 0x57;
const VK_NUMPAD0: u32 = 0x60;
const VK_ADD: u32 = 0x6B;
const VK_SUBTRACT: u32 = 0x6D;
const VK_F5: u32 = 0x74;
const VK_OEM_PLUS: u32 = 0xBB;
const VK_OEM_MINUS: u32 = 0xBD;
const MK_CONTROL: usize = 0x0008;

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct WinRect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct WinPoint {
    x: i32,
    y: i32,
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct WinSize {
    cx: i32,
    cy: i32,
}

#[repr(C)]
struct MonitorInfo {
    cb_size: Dword,
    rc_monitor: WinRect,
    rc_work: WinRect,
    dw_flags: Dword,
}

#[repr(C)]
struct TrackMouseEventStruct {
    cb_size: Dword,
    dw_flags: Dword,
    hwnd_track: Hwnd,
    dw_hover_time: Dword,
}

#[repr(C)]
struct BlendFunction {
    blend_op: u8,
    blend_flags: u8,
    source_constant_alpha: u8,
    alpha_format: u8,
}

#[repr(C)]
#[derive(Default)]
struct BitmapInfoHeader {
    bi_size: Dword,
    bi_width: i32,
    bi_height: i32,
    bi_planes: u16,
    bi_bit_count: u16,
    bi_compression: Dword,
    bi_size_image: Dword,
    bi_x_pels_per_meter: i32,
    bi_y_pels_per_meter: i32,
    bi_clr_used: Dword,
    bi_clr_important: Dword,
}

#[repr(C)]
struct BitmapInfo {
    header: BitmapInfoHeader,
    colors: [Dword; 1],
}

#[repr(C)]
struct WndClassExW {
    cb_size: Uint,
    style: Uint,
    lpfn_wnd_proc: unsafe extern "system" fn(Hwnd, Uint, Wparam, Lparam) -> Lresult,
    cb_cls_extra: i32,
    cb_wnd_extra: i32,
    h_instance: Hinstance,
    h_icon: Hicon,
    h_cursor: Hcursor,
    hbr_background: Hbrush,
    lpsz_menu_name: *const u16,
    lpsz_class_name: *const u16,
    h_icon_sm: Hicon,
}

#[repr(C)]
#[derive(Default)]
struct SystemPowerStatus {
    ac_line_status: u8,
    battery_flag: u8,
    battery_life_percent: u8,
    system_status_flag: u8,
    battery_life_time: Dword,
    battery_full_life_time: Dword,
}

type SubclassProc =
    unsafe extern "system" fn(Hwnd, Uint, Wparam, Lparam, usize, usize) -> Lresult;

#[link(name = "shell32")]
extern "system" {
    fn SetCurrentProcessExplicitAppUserModelID(app_id: *const u16) -> i32;
}

#[link(name = "comctl32")]
extern "system" {
    fn SetWindowSubclass(
        hwnd: Hwnd,
        pfn_subclass: SubclassProc,
        uid_subclass: usize,
        dw_ref_data: usize,
    ) -> Bool;
    fn DefSubclassProc(hwnd: Hwnd, msg: Uint, wparam: Wparam, lparam: Lparam) -> Lresult;
}

#[link(name = "dwmapi")]
extern "system" {
    fn DwmSetWindowAttribute(
        hwnd: Hwnd,
        dw_attribute: Dword,
        pv_attribute: *const std::ffi::c_void,
        cb_attribute: Dword,
    ) -> i32;
}

#[link(name = "shcore")]
extern "system" {
    fn GetDpiForMonitor(
        hmonitor: Hmonitor,
        dpi_type: i32,
        dpi_x: *mut Uint,
        dpi_y: *mut Uint,
    ) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(module_name: *const u16) -> Hinstance;
    fn GetSystemPowerStatus(status: *mut SystemPowerStatus) -> Bool;
    fn GetLastError() -> Dword;
    fn GetCurrentThreadId() -> Dword;
}

#[link(name = "gdi32")]
extern "system" {
    fn CreateCompatibleDC(hdc: Hdc) -> Hdc;
    fn DeleteDC(hdc: Hdc) -> Bool;
    fn CreateDIBSection(
        hdc: Hdc,
        pbmi: *const BitmapInfo,
        usage: Uint,
        ppv_bits: *mut *mut std::ffi::c_void,
        h_section: Hwnd,
        offset: Dword,
    ) -> Hbitmap;
    fn SelectObject(hdc: Hdc, h: Hgdiobj) -> Hgdiobj;
    fn DeleteObject(ho: Hgdiobj) -> Bool;
}

#[link(name = "user32")]
extern "system" {
    fn RegisterClassExW(wc: *const WndClassExW) -> u16;
    fn CreateWindowExW(
        ex_style: Dword,
        class_name: *const u16,
        window_name: *const u16,
        style: Dword,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        parent: Hwnd,
        menu: Hmenu,
        instance: Hinstance,
        param: *mut std::ffi::c_void,
    ) -> Hwnd;
    fn DestroyWindow(hwnd: Hwnd) -> Bool;
    fn DefWindowProcW(hwnd: Hwnd, msg: Uint, wparam: Wparam, lparam: Lparam) -> Lresult;
    fn ShowWindow(hwnd: Hwnd, cmd_show: i32) -> Bool;
    fn SetWindowPos(
        hwnd: Hwnd,
        hwnd_insert_after: Hwnd,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: Uint,
    ) -> Bool;
    fn GetClientRect(hwnd: Hwnd, rect: *mut WinRect) -> Bool;
    fn ScreenToClient(hwnd: Hwnd, pt: *mut WinPoint) -> Bool;
    fn IsZoomed(hwnd: Hwnd) -> Bool;
    fn IsWindowVisible(hwnd: Hwnd) -> Bool;
    fn IsIconic(hwnd: Hwnd) -> Bool;
    fn GetDpiForWindow(hwnd: Hwnd) -> Uint;
    fn GetSystemMetricsForDpi(index: i32, dpi: Uint) -> i32;
    fn GetWindowLongPtrW(hwnd: Hwnd, index: i32) -> isize;
    fn SetWindowLongPtrW(hwnd: Hwnd, index: i32, new_long: isize) -> isize;
    fn SetLayeredWindowAttributes(hwnd: Hwnd, cr_key: Dword, alpha: u8, flags: Dword) -> Bool;
    fn UpdateLayeredWindow(
        hwnd: Hwnd,
        hdc_dst: Hdc,
        ppt_dst: *const WinPoint,
        psize: *const WinSize,
        hdc_src: Hdc,
        ppt_src: *const WinPoint,
        cr_key: Dword,
        pblend: *const BlendFunction,
        flags: Dword,
    ) -> Bool;
    fn TrackMouseEvent(tme: *mut TrackMouseEventStruct) -> Bool;
    fn PostMessageW(hwnd: Hwnd, msg: Uint, wparam: Wparam, lparam: Lparam) -> Bool;
    fn SendMessageW(hwnd: Hwnd, msg: Uint, wparam: Wparam, lparam: Lparam) -> Lresult;
    fn LoadCursorW(hinstance: Hinstance, cursor_name: *const u16) -> Hcursor;
    fn SetCursor(hcursor: Hcursor) -> Hcursor;
    fn EnumDisplayMonitors(
        hdc: Hdc,
        clip: *const WinRect,
        enum_fn: unsafe extern "system" fn(Hmonitor, Hdc, *mut WinRect, Lparam) -> Bool,
        data: Lparam,
    ) -> Bool;
    fn GetMonitorInfoW(hmonitor: Hmonitor, info: *mut MonitorInfo) -> Bool;
    fn GetKeyState(vkey: i32) -> i16;
    fn GetDC(hwnd: Hwnd) -> Hdc;
    fn ReleaseDC(hwnd: Hwnd, hdc: Hdc) -> i32;
}

fn to_wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

/// Sets the Windows taskbar AppUserModelID (`identity.ts applyDesktopIdentity`).
/// Must be called before creating any window or tray icon.
pub fn apply_app_user_model_id(packaged: bool) {
    let id = if packaged {
        crate::core::env::BUNDLE_ID
    } else {
        "com.dotobokuri.fleet-console-newer.dev"
    };
    let wide = to_wide(id);
    unsafe {
        let _ = SetCurrentProcessExplicitAppUserModelID(wide.as_ptr());
    }
}

/// Queries all Windows monitor work areas in DIP coordinates (top-left origin).
pub fn query_work_areas() -> (Vec<Rect>, Rect) {
    let fallback = Rect {
        x: 0.0,
        y: 0.0,
        width: DEFAULT_WINDOW_WIDTH,
        height: DEFAULT_WINDOW_HEIGHT,
    };
    struct Collect {
        areas: Vec<Rect>,
        primary: Option<Rect>,
    }
    unsafe extern "system" fn on_monitor(
        hmon: Hmonitor,
        _hdc: Hdc,
        _rect: *mut WinRect,
        lparam: Lparam,
    ) -> Bool {
        let state = &mut *(lparam as *mut Collect);
        let mut info = MonitorInfo {
            cb_size: std::mem::size_of::<MonitorInfo>() as Dword,
            rc_monitor: WinRect::default(),
            rc_work: WinRect::default(),
            dw_flags: 0,
        };
        if GetMonitorInfoW(hmon, &mut info) != 0 {
            let mut dpi_x: Uint = 96;
            let mut dpi_y: Uint = 96;
            let _ = GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y);
            let scale = if dpi_x > 0 { dpi_x as f64 / 96.0 } else { 1.0 };
            let r = Rect {
                x: info.rc_work.left as f64 / scale,
                y: info.rc_work.top as f64 / scale,
                width: (info.rc_work.right - info.rc_work.left) as f64 / scale,
                height: (info.rc_work.bottom - info.rc_work.top) as f64 / scale,
            };
            if info.dw_flags & MONITORINFOF_PRIMARY != 0 {
                state.primary = Some(r);
            }
            state.areas.push(r);
        }
        1
    }
    let mut collect = Collect {
        areas: Vec::new(),
        primary: None,
    };
    unsafe {
        EnumDisplayMonitors(
            ptr::null_mut(),
            ptr::null(),
            on_monitor,
            (&mut collect as *mut Collect) as Lparam,
        );
    }
    if collect.areas.is_empty() {
        return (vec![fallback], fallback);
    }
    let primary = collect.primary.unwrap_or(collect.areas[0]);
    (collect.areas, primary)
}

pub fn is_zoomed_or_iconic(window: &WebviewWindow) -> bool {
    window.hwnd().is_ok_and(|hwnd| unsafe { IsZoomed(hwnd.0) != 0 || IsIconic(hwnd.0) != 0 })
}

pub fn show_window_inactive(window: &WebviewWindow) {
    if is_on_ui_thread() {
        if let Ok(hwnd) = window.hwnd() {
            unsafe {
                ShowWindow(hwnd.0, SW_SHOWNOACTIVATE);
            }
        }
    } else {
        let win = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(hwnd) = win.hwnd() {
                unsafe {
                    ShowWindow(hwnd.0, SW_SHOWNOACTIVATE);
                }
            }
        });
    }
}

pub fn set_window_alpha(_window: &WebviewWindow, alpha: f64) {
    let byte = (alpha.clamp(0.0, 1.0) * 255.0).round() as u8;
    {
        let mut guard = overlay_lock().lock();
        if let Some(ref mut st) = *guard {
            if st.window_alpha != byte {
                st.window_alpha = byte;
                st.state_epoch = st.state_epoch.wrapping_add(1);
            }
        }
    }
    schedule_refresh_on_ui();
}

pub fn is_on_battery() -> bool {
    let mut status = SystemPowerStatus::default();
    if unsafe { GetSystemPowerStatus(&mut status) } != 0 {
        status.ac_line_status == 0
    } else {
        false
    }
}

// ---------- Caption button overlay + Win32 subclass state ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CaptionButton {
    Minimize,
    Maximize,
    Close,
}

#[derive(Debug, Clone, PartialEq)]
struct PaintedCaptionKey {
    w: i32,
    h: i32,
    dpi: u32,
    symbol_hex: String,
    is_light_surface: bool,
    focused: bool,
    maximized: bool,
    hovered: Option<CaptionButton>,
    pressed: Option<CaptionButton>,
    window_alpha: u8,
}

struct OverlayState {
    main_hwnd: usize,
    overlay_hwnd: usize,
    top_resize_hwnd: usize,
    ctrl: Arc<WindowController>,
    hovered: Option<CaptionButton>,
    pressed: Option<CaptionButton>,
    tracking_mouse: bool,
    focused: bool,
    dark_mode: bool,
    last_dwm_dark: Option<bool>,
    symbol_color: String,
    veil_active: bool,
    veil_scheme: Option<String>,
    fullscreen: bool,
    window_alpha: u8,
    last_applied_window_alpha: u8,
    last_dpi: u32,
    last_w: i32,
    last_h: i32,
    state_epoch: u64,
    last_painted: Option<PaintedCaptionKey>,
}

static OVERLAY: OnceLock<Mutex<Option<OverlayState>>> = OnceLock::new();
static OVERLAY_CLASS_ONCE: Once = Once::new();
static TOP_RESIZE_CLASS_ONCE: Once = Once::new();
static QUIT_BASE: OnceLock<Arc<Base>> = OnceLock::new();
static UI_THREAD_ID: AtomicU32 = AtomicU32::new(0);
static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
static REFRESH_PENDING: AtomicBool = AtomicBool::new(false);

thread_local! {
    static IN_REFRESH: Cell<bool> = const { Cell::new(false) };
}

struct ResetCell<'a>(&'a Cell<bool>);
impl Drop for ResetCell<'_> {
    fn drop(&mut self) {
        self.0.set(false);
    }
}

fn overlay_lock() -> &'static Mutex<Option<OverlayState>> {
    OVERLAY.get_or_init(|| Mutex::new(None))
}

fn is_on_ui_thread() -> bool {
    let ui_tid = UI_THREAD_ID.load(Ordering::Relaxed);
    ui_tid != 0 && unsafe { GetCurrentThreadId() } == ui_tid
}

/// Dispatches caption overlay + DWM/alpha refresh onto the Win32 UI thread without blocking,
/// coalescing bursty off-thread updates and preventing re-entrant refresh loops.
fn schedule_refresh_on_ui() {
    if is_on_ui_thread() {
        IN_REFRESH.with(|in_refresh| {
            if in_refresh.get() {
                REFRESH_PENDING.store(true, Ordering::SeqCst);
                return;
            }
            in_refresh.set(true);
            let _reset = ResetCell(in_refresh);
            // Painting sends window messages that ask for another refresh. Never let that keep the UI thread:
            // after a few rounds the rest waits until the message loop has run.
            for _ in 0..4 {
                REFRESH_PENDING.store(false, Ordering::SeqCst);
                refresh_caption_overlay_on_ui();
                if !REFRESH_PENDING.swap(false, Ordering::SeqCst) {
                    return;
                }
            }
            static LOGGED: Once = Once::new();
            LOGGED.call_once(|| {
                if let Some(base) = QUIT_BASE.get() {
                    base.ctx.log.error("windows caption overlay refresh did not settle; deferring");
                }
            });
            tauri::async_runtime::spawn(async {
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                schedule_refresh_on_ui();
            });
        });
        return;
    }

    if !REFRESH_PENDING.swap(true, Ordering::SeqCst) {
        if let Some(app) = APP_HANDLE.get() {
            if app
                .run_on_main_thread(|| {
                    schedule_refresh_on_ui();
                })
                .is_err()
            {
                REFRESH_PENDING.store(false, Ordering::SeqCst);
            }
        } else {
            REFRESH_PENDING.store(false, Ordering::SeqCst);
        }
    }
}

pub fn register_quit_base(base: Arc<Base>) {
    let _ = QUIT_BASE.set(base);
}

fn ensure_overlay_window_class() -> Vec<u16> {
    let class_name = to_wide("FleetNewerCaptionOverlay");
    OVERLAY_CLASS_ONCE.call_once(|| unsafe {
        let hinst = GetModuleHandleW(ptr::null());
        let wc = WndClassExW {
            cb_size: std::mem::size_of::<WndClassExW>() as Uint,
            style: CS_HREDRAW | CS_VREDRAW | CS_DBLCLKS,
            lpfn_wnd_proc: overlay_wnd_proc,
            cb_cls_extra: 0,
            cb_wnd_extra: 0,
            h_instance: hinst,
            h_icon: ptr::null_mut(),
            h_cursor: LoadCursorW(ptr::null_mut(), IDC_ARROW),
            hbr_background: ptr::null_mut(),
            lpsz_menu_name: ptr::null(),
            lpsz_class_name: class_name.as_ptr(),
            h_icon_sm: ptr::null_mut(),
        };
        RegisterClassExW(&wc);
    });
    class_name
}

fn ensure_top_resize_window_class() -> Vec<u16> {
    let class_name = to_wide("FleetNewerTopResizeStrip");
    TOP_RESIZE_CLASS_ONCE.call_once(|| unsafe {
        let hinst = GetModuleHandleW(ptr::null());
        let wc = WndClassExW {
            cb_size: std::mem::size_of::<WndClassExW>() as Uint,
            style: CS_HREDRAW | CS_VREDRAW | CS_DBLCLKS,
            lpfn_wnd_proc: top_resize_wnd_proc,
            cb_cls_extra: 0,
            cb_wnd_extra: 0,
            h_instance: hinst,
            h_icon: ptr::null_mut(),
            h_cursor: LoadCursorW(ptr::null_mut(), IDC_SIZENS),
            hbr_background: ptr::null_mut(),
            lpsz_menu_name: ptr::null(),
            lpsz_class_name: class_name.as_ptr(),
            h_icon_sm: ptr::null_mut(),
        };
        RegisterClassExW(&wc);
    });
    class_name
}

unsafe fn set_ht_cursor(ht: Lresult) -> bool {
    let cursor = match ht {
        HTTOP => IDC_SIZENS,
        HTTOPLEFT => IDC_SIZENWSE,
        HTTOPRIGHT => IDC_SIZENESW,
        HTMINBUTTON | HTMAXBUTTON | HTCLOSE => IDC_ARROW,
        _ => return false,
    };
    SetCursor(LoadCursorW(ptr::null_mut(), cursor));
    true
}

fn is_top_resize_ht(ht: Wparam) -> bool {
    matches!(ht as Lresult, HTTOP | HTTOPLEFT | HTTOPRIGHT)
}

unsafe extern "system" fn top_resize_wnd_proc(
    hwnd: Hwnd,
    msg: Uint,
    wparam: Wparam,
    lparam: Lparam,
) -> Lresult {
    let main = overlay_lock()
        .lock()
        .as_ref()
        .map(|s| s.main_hwnd as Hwnd)
        .unwrap_or(ptr::null_mut());
    if main.is_null() {
        return DefWindowProcW(hwnd, msg, wparam, lparam);
    }
    match msg {
        WM_NCHITTEST => {
            let sx = (lparam & 0xFFFF) as i16 as i32;
            let sy = ((lparam >> 16) & 0xFFFF) as i16 as i32;
            let mut pt = WinPoint { x: sx, y: sy };
            if ScreenToClient(main, &mut pt) != 0 {
                let dpi = window_dpi(main);
                let scale = dpi as f64 / 96.0;
                // Baseline 0.93.3 at 96 DPI: top-left corner is x=0..12, y=0..7 (DWM coords).
                let corner_left = (13.0 * scale).round().max(1.0) as i32;
                if pt.x < corner_left {
                    return HTTOPLEFT;
                }
            }
            return HTTOP;
        }
        WM_SETCURSOR => {
            let ht = (lparam & 0xFFFF) as u16 as Lresult;
            if set_ht_cursor(ht) {
                return 1;
            }
        }
        WM_NCMOUSEMOVE
        | WM_NCLBUTTONDOWN
        | WM_NCLBUTTONUP
        | WM_NCLBUTTONDBLCLK
        | WM_NCRBUTTONDOWN
        | WM_NCRBUTTONUP
        | WM_NCRBUTTONDBLCLK => {
            return SendMessageW(main, msg, wparam, lparam);
        }
        _ => {}
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

unsafe extern "system" fn overlay_wnd_proc(
    hwnd: Hwnd,
    msg: Uint,
    wparam: Wparam,
    lparam: Lparam,
) -> Lresult {
    let main = overlay_lock()
        .lock()
        .as_ref()
        .map(|s| s.main_hwnd as Hwnd)
        .unwrap_or(ptr::null_mut());
    if main.is_null() {
        return DefWindowProcW(hwnd, msg, wparam, lparam);
    }
    match msg {
        WM_NCHITTEST => {
            let sx = (lparam & 0xFFFF) as i16 as i32;
            let sy = ((lparam >> 16) & 0xFFFF) as i16 as i32;
            if let Some(ht) = hit_test_main(main, sx, sy) {
                return ht;
            }
        }
        WM_SETCURSOR => {
            let ht = (lparam & 0xFFFF) as u16 as Lresult;
            if set_ht_cursor(ht) {
                return 1;
            }
        }
        WM_NCMOUSEMOVE => {
            if is_top_resize_ht(wparam) {
                let cleared = {
                    let mut guard = overlay_lock().lock();
                    if let Some(ref mut st) = *guard {
                        let was = st.hovered.is_some() || st.pressed.is_some();
                        st.hovered = None;
                        st.pressed = None;
                        if was {
                            st.state_epoch = st.state_epoch.wrapping_add(1);
                        }
                        was
                    } else {
                        false
                    }
                };
                if cleared {
                    refresh_caption_overlay();
                }
                return SendMessageW(main, msg, wparam, lparam);
            }
            let next = button_for_ht(wparam);
            let (changed, need_track) = {
                let mut guard = overlay_lock().lock();
                if let Some(ref mut st) = *guard {
                    let c = st.hovered != next;
                    if c {
                        st.hovered = next;
                        st.state_epoch = st.state_epoch.wrapping_add(1);
                    }
                    let track = next.is_some() && !st.tracking_mouse;
                    if track {
                        st.tracking_mouse = true;
                    }
                    (c, track)
                } else {
                    (false, false)
                }
            };
            if need_track {
                let mut tme = TrackMouseEventStruct {
                    cb_size: std::mem::size_of::<TrackMouseEventStruct>() as Dword,
                    dw_flags: TME_LEAVE | TME_NONCLIENT,
                    hwnd_track: hwnd,
                    dw_hover_time: HOVER_DEFAULT,
                };
                if TrackMouseEvent(&mut tme) == 0 {
                    if let Some(ref mut st) = *overlay_lock().lock() {
                        st.tracking_mouse = false;
                    }
                }
            }
            if changed {
                refresh_caption_overlay();
            }
            // Fall through to DefWindowProcW (matching Windows Terminal NonClientIslandWindow)
            // so Windows 11 Snap Layouts observes WM_NCMOUSEMOVE on HTMAXBUTTON.
        }
        WM_NCMOUSELEAVE | WM_MOUSELEAVE | WM_CANCELMODE | WM_CAPTURECHANGED => {
            let changed = {
                let mut guard = overlay_lock().lock();
                if let Some(ref mut st) = *guard {
                    st.tracking_mouse = false;
                    let was = st.hovered.is_some() || st.pressed.is_some();
                    st.hovered = None;
                    st.pressed = None;
                    if was {
                        st.state_epoch = st.state_epoch.wrapping_add(1);
                    }
                    was
                } else {
                    false
                }
            };
            if changed {
                refresh_caption_overlay();
            }
        }
        WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => {
            if is_top_resize_ht(wparam) {
                let cleared = {
                    let mut guard = overlay_lock().lock();
                    if let Some(ref mut st) = *guard {
                        let was = st.hovered.is_some() || st.pressed.is_some();
                        st.hovered = None;
                        st.pressed = None;
                        if was {
                            st.state_epoch = st.state_epoch.wrapping_add(1);
                        }
                        was
                    } else {
                        false
                    }
                };
                if cleared {
                    refresh_caption_overlay();
                }
                return SendMessageW(main, msg, wparam, lparam);
            }
            if let Some(btn) = button_for_ht(wparam) {
                {
                    let mut guard = overlay_lock().lock();
                    if let Some(ref mut st) = *guard {
                        st.pressed = Some(btn);
                        st.hovered = Some(btn);
                        st.state_epoch = st.state_epoch.wrapping_add(1);
                    }
                }
                refresh_caption_overlay();
                return 0;
            }
        }
        WM_NCLBUTTONUP => {
            if is_top_resize_ht(wparam) {
                return SendMessageW(main, msg, wparam, lparam);
            }
            if let Some(btn) = button_for_ht(wparam) {
                let matched = {
                    let mut guard = overlay_lock().lock();
                    if let Some(ref mut st) = *guard {
                        let m = st.pressed == Some(btn);
                        st.pressed = None;
                        st.state_epoch = st.state_epoch.wrapping_add(1);
                        m
                    } else {
                        false
                    }
                };
                refresh_caption_overlay();
                if matched {
                    match btn {
                        CaptionButton::Minimize => {
                            PostMessageW(main, WM_SYSCOMMAND, SC_MINIMIZE, 0);
                        }
                        CaptionButton::Maximize => {
                            let cmd = if IsZoomed(main) != 0 {
                                SC_RESTORE
                            } else {
                                SC_MAXIMIZE
                            };
                            PostMessageW(main, WM_SYSCOMMAND, cmd, 0);
                        }
                        CaptionButton::Close => {
                            PostMessageW(main, WM_SYSCOMMAND, SC_CLOSE, 0);
                        }
                    }
                }
                return 0;
            }
        }
        WM_NCRBUTTONDOWN | WM_NCRBUTTONUP | WM_NCRBUTTONDBLCLK => {
            return SendMessageW(main, msg, wparam, lparam);
        }
        _ => {}
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

/// Attaches the Win32 frameless subclass, DWM attributes, layered child caption-button overlay,
/// top resize input strip, keyboard shortcuts, and power/wake notifications to the main window.
pub fn attach_main_window(
    window: &WebviewWindow,
    ctrl: Arc<WindowController>,
    initial_scheme: &str,
    initial_symbol_color: &str,
) {
    let Ok(raw_hwnd) = window.hwnd() else { return };
    let hwnd = raw_hwnd.0;
    let dark = initial_scheme != "light";
    UI_THREAD_ID.store(unsafe { GetCurrentThreadId() }, Ordering::SeqCst);
    let _ = APP_HANDLE.set(window.app_handle().clone());
    let _ = window.with_webview(|view| forward_shortcuts(&view.controller()));

    unsafe {
        // Windows 11 rounded corners + dark/light border mode.
        let corner = DWMWCP_ROUND;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            (&corner as *const Dword).cast(),
            std::mem::size_of::<Dword>() as Dword,
        );
        let dark_val: Bool = if dark { 1 } else { 0 };
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            (&dark_val as *const Bool).cast(),
            std::mem::size_of::<Bool>() as Dword,
        );

        // Layered WS_CHILD above WebView2 siblings (Windows 8+, enabled by windows-app-manifest.xml
        // supportedOS). Receives mouse/hit-test input directly (no WS_EX_TRANSPARENT, alpha >= 1
        // everywhere) so out-of-process WebView2 children cannot steal caption/Snap/resize hits,
        // and moves atomically with the parent window with zero lag or Z-order drift.
        let class_name = ensure_overlay_window_class();
        let hinst = GetModuleHandleW(ptr::null());
        let overlay = CreateWindowExW(
            WS_EX_LAYERED,
            class_name.as_ptr(),
            ptr::null(),
            WS_CHILD | WS_CLIPSIBLINGS,
            0,
            0,
            138,
            52,
            hwnd,
            ptr::null_mut(),
            hinst,
            ptr::null_mut(),
        );
        if overlay.is_null() {
            ctrl.log_error(format!(
                "windows caption overlay CreateWindowExW failed (err={})",
                GetLastError()
            ));
        }

        // Full-width input-only child along the top resize border (Windows Terminal drag bar pattern:
        // WS_CHILD + WS_EX_LAYERED | WS_EX_NOREDIRECTIONBITMAP + LWA_ALPHA=255 -> invisible while
        // receiving top / top-left / top-right resize hits above WebView2; hidden when maximized).
        let top_class = ensure_top_resize_window_class();
        let top_resize = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_NOREDIRECTIONBITMAP,
            top_class.as_ptr(),
            ptr::null(),
            WS_CHILD | WS_CLIPSIBLINGS,
            0,
            0,
            1,
            8,
            hwnd,
            ptr::null_mut(),
            hinst,
            ptr::null_mut(),
        );
        if top_resize.is_null() {
            ctrl.log_error(format!(
                "windows top resize strip CreateWindowExW failed (err={})",
                GetLastError()
            ));
        } else {
            let _ = SetLayeredWindowAttributes(top_resize, 0, 255, LWA_ALPHA);
        }

        let dpi = window_dpi(hwnd);
        {
            *overlay_lock().lock() = Some(OverlayState {
                main_hwnd: hwnd as usize,
                overlay_hwnd: overlay as usize,
                top_resize_hwnd: top_resize as usize,
                ctrl,
                hovered: None,
                pressed: None,
                tracking_mouse: false,
                focused: true,
                dark_mode: dark,
                last_dwm_dark: Some(dark),
                symbol_color: initial_symbol_color.to_string(),
                veil_active: true,
                veil_scheme: Some(if dark { "dark".into() } else { "light".into() }),
                fullscreen: false,
                window_alpha: 255,
                last_applied_window_alpha: 255,
                last_dpi: dpi,
                last_w: 0,
                last_h: 0,
                state_epoch: 0,
                last_painted: None,
            });
        }

        SetWindowSubclass(hwnd, main_subclass_proc, MAIN_SUBCLASS_ID, 0);
    }

    schedule_refresh_on_ui();

    // WebView2 creates its inner children asynchronously; re-raise caption overlay above them.
    let win_clone = window.clone();
    tauri::async_runtime::spawn(async move {
        for delay_ms in [100u64, 300, 800, 2000] {
            tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
            let _ = win_clone.run_on_main_thread(move || {
                schedule_refresh_on_ui();
            });
        }
    });
}

pub fn update_appearance(scheme: &str, symbol_color: &str) {
    let dark = scheme != "light";
    {
        let mut guard = overlay_lock().lock();
        let Some(ref mut st) = *guard else { return };
        if st.dark_mode != dark || st.symbol_color != symbol_color {
            st.dark_mode = dark;
            st.symbol_color = symbol_color.to_string();
            st.state_epoch = st.state_epoch.wrapping_add(1);
        }
    }
    schedule_refresh_on_ui();
}

pub fn set_startup_veil_state(active: bool, scheme: Option<&str>) {
    {
        let mut guard = overlay_lock().lock();
        let Some(ref mut st) = *guard else { return };
        let next_scheme = scheme.map(ToOwned::to_owned);
        if st.veil_active != active || st.veil_scheme != next_scheme {
            st.veil_active = active;
            st.veil_scheme = next_scheme;
            st.state_epoch = st.state_epoch.wrapping_add(1);
        }
    }
    schedule_refresh_on_ui();
}

pub fn set_fullscreen_state(fullscreen: bool) {
    {
        let mut guard = overlay_lock().lock();
        let Some(ref mut st) = *guard else { return };
        if st.fullscreen != fullscreen {
            st.fullscreen = fullscreen;
            st.state_epoch = st.state_epoch.wrapping_add(1);
        }
    }
    schedule_refresh_on_ui();
}

/// Raises the caption button child overlay and top-resize strip back to HWND_TOP above WebView2
/// and veil children (called after creating or dismissing the Entry/Farewell veil).
pub fn raise_caption_overlay() {
    schedule_refresh_on_ui();
}

/// Schedules a coalesced UI-thread refresh of the caption overlay, top-resize strip, DWM mode,
/// and window alpha. Safe to call from any thread without blocking.
pub fn refresh_caption_overlay() {
    schedule_refresh_on_ui();
}

/// Runs strictly on the Win32 UI thread without ever holding `OVERLAY` across Win32 or log calls.
fn refresh_caption_overlay_on_ui() {
    let pre = {
        let guard = overlay_lock().lock();
        let Some(ref st) = *guard else { return };
        if st.overlay_hwnd == 0 || st.main_hwnd == 0 {
            return;
        }
        (
            st.main_hwnd as Hwnd,
            st.overlay_hwnd as Hwnd,
            st.top_resize_hwnd as Hwnd,
            st.ctrl.clone(),
            st.dark_mode,
            st.last_dwm_dark,
            st.window_alpha,
            st.last_applied_window_alpha,
            st.fullscreen,
            st.symbol_color.clone(),
            st.veil_active,
            st.veil_scheme.clone(),
            st.focused,
            st.hovered,
            st.pressed,
            st.state_epoch,
            st.last_painted.clone(),
        )
    };

    let (
        main,
        overlay,
        top_resize,
        ctrl,
        dark_mode,
        last_dwm_dark,
        window_alpha,
        last_applied_window_alpha,
        fullscreen,
        symbol_color,
        veil_active,
        veil_scheme,
        focused,
        hovered,
        pressed,
        my_epoch,
        last_painted,
    ) = pre;

    // Apply pending DWM dark/light border mode on the UI thread (coalesced).
    if last_dwm_dark != Some(dark_mode) {
        unsafe {
            let dark_val: Bool = if dark_mode { 1 } else { 0 };
            let _ = DwmSetWindowAttribute(
                main,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                (&dark_val as *const Bool).cast(),
                std::mem::size_of::<Bool>() as Dword,
            );
        }
        let mut guard = overlay_lock().lock();
        if let Some(ref mut st) = *guard {
            if st.main_hwnd == main as usize {
                st.last_dwm_dark = Some(dark_mode);
            }
        }
    }

    // Apply pending farewell window alpha on the UI thread (coalesced).
    if window_alpha != last_applied_window_alpha {
        unsafe {
            let ex = GetWindowLongPtrW(main, GWL_EXSTYLE);
            if (ex as Dword) & WS_EX_LAYERED == 0 {
                SetWindowLongPtrW(main, GWL_EXSTYLE, ex | (WS_EX_LAYERED as isize));
            }
            SetLayeredWindowAttributes(main, 0, window_alpha, LWA_ALPHA);
        }
        let mut guard = overlay_lock().lock();
        if let Some(ref mut st) = *guard {
            if st.main_hwnd == main as usize {
                st.last_applied_window_alpha = window_alpha;
            }
        }
    }

    let dpi = unsafe { window_dpi(main) };
    let scale = dpi as f64 / 96.0;
    let band = ctrl.band_height();
    let zoom = ctrl.zoom_factor();
    let strip_h_dip = zoomed_overlay_height(band, zoom);
    let w = (WINDOWS_CAPTION_BUTTONS_WIDTH_DIP * scale).round().clamp(3.0, 4096.0) as i32;
    let h = (strip_h_dip as f64 * scale).round().clamp(1.0, 1024.0) as i32;
    let mut client = WinRect::default();
    unsafe {
        GetClientRect(main, &mut client);
    }
    let client_w = client.right.saturating_sub(client.left).max(0);
    let dst_pt = WinPoint {
        x: (client_w - w).max(0),
        y: 0,
    };
    // Baseline 0.93.3 at 96 DPI: DWM top border is y=0..7 (8px, including the 1px DWM border
    // at client y=-1), so the inside-client top resize band left of the caption buttons is
    // 7 DIP tall (client y=0..6), scaled by DPI.
    let frame_y = (7.0 * scale).round().max(1.0) as i32;
    let owner_visible = unsafe { IsWindowVisible(main) != 0 && IsIconic(main) == 0 };
    let should_hide = !owner_visible || fullscreen || window_alpha == 0 || w <= 0 || h <= 0;

    if should_hide {
        {
            let mut guard = overlay_lock().lock();
            if let Some(ref mut st) = *guard {
                if st.overlay_hwnd == overlay as usize {
                    st.last_dpi = dpi;
                    st.last_w = w;
                    st.last_h = h;
                    st.last_painted = None;
                    st.state_epoch = st.state_epoch.wrapping_add(1);
                }
            }
        }
        unsafe {
            if IsWindowVisible(overlay) != 0 {
                ShowWindow(overlay, SW_HIDE);
            }
            if !top_resize.is_null() && IsWindowVisible(top_resize) != 0 {
                ShowWindow(top_resize, SW_HIDE);
            }
        }
        return;
    }

    let maximized = unsafe { IsZoomed(main) != 0 };
    let resolved = resolve_windows_title_bar_overlay(
        Some(&symbol_color),
        band,
        veil_active,
        veil_scheme.as_deref(),
    );
    let is_light_surface = if veil_active {
        veil_scheme.as_deref() == Some("light")
    } else {
        !dark_mode
    };
    let symbol_hex = resolved.symbol_color;

    let paint_key = PaintedCaptionKey {
        w,
        h,
        dpi,
        symbol_hex: symbol_hex.clone(),
        is_light_surface,
        focused,
        maximized,
        hovered,
        pressed,
        window_alpha,
    };
    let needs_repaint = last_painted.as_ref() != Some(&paint_key);
    {
        let mut guard = overlay_lock().lock();
        if let Some(ref mut st) = *guard {
            if st.overlay_hwnd == overlay as usize {
                st.last_dpi = dpi;
                st.last_w = w;
                st.last_h = h;
            }
        }
    }

    let position_top_resize = || {
        if !top_resize.is_null() {
            unsafe {
                // Span only to the left of the caption buttons (x = 0..dst_pt.x) so the 3 caption
                // buttons respond from DWM y=1 (client y=0); DWM y=0 (client y=-1) handles the
                // 1px resize row above the buttons, and overlay_wnd_proc handles the rightmost
                // 1px HTTOPRIGHT column.
                if maximized || dst_pt.x <= 0 || frame_y <= 0 {
                    if IsWindowVisible(top_resize) != 0 {
                        ShowWindow(top_resize, SW_HIDE);
                    }
                } else {
                    SetWindowPos(
                        top_resize,
                        ptr::null_mut(), // HWND_TOP
                        0,
                        0,
                        dst_pt.x,
                        frame_y,
                        SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    );
                }
            }
        }
    };

    // Fast path when bitmap content is unchanged: keep child aligned at right edge and HWND_TOP.
    if !needs_repaint {
        unsafe {
            SetWindowPos(
                overlay,
                ptr::null_mut(), // HWND_TOP
                dst_pt.x,
                dst_pt.y,
                0,
                0,
                SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
        position_top_resize();
        return;
    }

    let pixels = render_caption_strip_bgra(
        w as usize,
        h as usize,
        scale,
        &symbol_hex,
        is_light_surface,
        focused,
        maximized,
        hovered,
        pressed,
    );

    let mut painted_ok = false;
    let mut ulw_err: Option<Dword> = None;
    let mut dib_err: Option<Dword> = None;
    unsafe {
        let screen_dc = GetDC(ptr::null_mut());
        let mem_dc = if screen_dc.is_null() {
            ptr::null_mut()
        } else {
            CreateCompatibleDC(screen_dc)
        };
        let bmi = BitmapInfo {
            header: BitmapInfoHeader {
                bi_size: std::mem::size_of::<BitmapInfoHeader>() as Dword,
                bi_width: w,
                bi_height: -h, // top-down DIB
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: BI_RGB,
                ..BitmapInfoHeader::default()
            },
            colors: [0],
        };
        let mut bits: *mut std::ffi::c_void = ptr::null_mut();
        let hbmp = if mem_dc.is_null() {
            ptr::null_mut()
        } else {
            CreateDIBSection(mem_dc, &bmi, DIB_RGB_COLORS, &mut bits, ptr::null_mut(), 0)
        };
        if !hbmp.is_null() && !bits.is_null() {
            ptr::copy_nonoverlapping(pixels.as_ptr(), bits.cast::<u8>(), pixels.len());
            let old = SelectObject(mem_dc, hbmp);
            let src_pt = WinPoint { x: 0, y: 0 };
            let sz = WinSize { cx: w, cy: h };
            let blend = BlendFunction {
                blend_op: AC_SRC_OVER,
                blend_flags: 0,
                source_constant_alpha: window_alpha,
                alpha_format: AC_SRC_ALPHA,
            };
            // For WS_CHILD | WS_EX_LAYERED (Windows 8+), dst_pt is in parent client coordinates.
            let ok = UpdateLayeredWindow(
                overlay,
                screen_dc,
                &dst_pt,
                &sz,
                mem_dc,
                &src_pt,
                0,
                &blend,
                ULW_ALPHA,
            );
            if ok != 0 {
                painted_ok = true;
                SetWindowPos(
                    overlay,
                    ptr::null_mut(), // HWND_TOP
                    dst_pt.x,
                    dst_pt.y,
                    w,
                    h,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
            } else {
                ulw_err = Some(GetLastError());
            }
            SelectObject(mem_dc, old);
            DeleteObject(hbmp);
        } else {
            dib_err = Some(GetLastError());
        }
        if !mem_dc.is_null() {
            DeleteDC(mem_dc);
        }
        if !screen_dc.is_null() {
            ReleaseDC(ptr::null_mut(), screen_dc);
        }
    }

    if let Some(err) = ulw_err {
        static LOGGED_ULW_ERR: Once = Once::new();
        LOGGED_ULW_ERR.call_once(|| {
            ctrl.log_error(format!(
                "windows caption overlay UpdateLayeredWindow failed (err={err})"
            ));
        });
    }
    if let Some(err) = dib_err {
        static LOGGED_DIB_ERR: Once = Once::new();
        LOGGED_DIB_ERR.call_once(|| {
            ctrl.log_error(format!(
                "windows caption overlay CreateDIBSection failed (err={err})"
            ));
        });
    }

    position_top_resize();

    {
        let mut guard = overlay_lock().lock();
        if let Some(ref mut st) = *guard {
            if st.overlay_hwnd == overlay as usize {
                if painted_ok && st.state_epoch == my_epoch {
                    st.last_painted = Some(paint_key);
                } else {
                    st.last_painted = None;
                }
            }
        }
    }
}

unsafe fn window_dpi(hwnd: Hwnd) -> u32 {
    let dpi = GetDpiForWindow(hwnd);
    if dpi > 0 { dpi } else { 96 }
}

/// Computes whether screen coordinate `(sx, sy)` hits the top resize edge or one of the 3 caption buttons.
unsafe fn hit_test_main(hwnd: Hwnd, sx: i32, sy: i32) -> Option<Lresult> {
    let mut pt = WinPoint { x: sx, y: sy };
    if ScreenToClient(hwnd, &mut pt) == 0 {
        return None;
    }
    let mut client = WinRect::default();
    if GetClientRect(hwnd, &mut client) == 0 {
        return None;
    }
    let cw = client.right.saturating_sub(client.left);
    let ch = client.bottom.saturating_sub(client.top);
    if cw <= 0 || ch <= 0 || pt.x < 0 || pt.y < 0 || pt.x >= cw || pt.y >= ch {
        return None;
    }

    let dpi = window_dpi(hwnd);
    let scale = dpi as f64 / 96.0;
    let maximized = IsZoomed(hwnd) != 0;
    let (fullscreen, ctrl) = {
        let guard = overlay_lock().lock();
        let Some(ref st) = *guard else { return None };
        (st.fullscreen, st.ctrl.clone())
    };
    if fullscreen {
        return None;
    }
    let h_dip = zoomed_overlay_height(ctrl.band_height(), ctrl.zoom_factor());
    let strip_h_px = (h_dip as f64 * scale).round().clamp(1.0, 1024.0) as i32;

    // Top-right 138 DIP × strip_h caption button strip.
    // Baseline 0.93.3 at 96 DPI: over the caption buttons, DWM y=0 (client y=-1) is resize,
    // client y>=0 (DWM y>=1) hits the buttons except the rightmost 1px column of the top resize
    // band (y=0..6 in client coords) which is HTTOPRIGHT when not maximized.
    let strip_w = (WINDOWS_CAPTION_BUTTONS_WIDTH_DIP * scale).round().clamp(3.0, 4096.0) as i32;
    let strip_left = cw.saturating_sub(strip_w);
    let frame_y = (7.0 * scale).round().clamp(1.0, 256.0) as i32;
    let right_corner_px = scale.round().clamp(1.0, 64.0) as i32;

    if pt.x >= strip_left && pt.y < strip_h_px {
        if !maximized && pt.y < frame_y && pt.x >= cw.saturating_sub(right_corner_px) {
            return Some(HTTOPRIGHT);
        }
        let rel_x = pt.x.saturating_sub(strip_left);
        let b1 = (46.0 * scale).round() as i32;
        let b2 = (92.0 * scale).round() as i32;
        if rel_x < b1 {
            return Some(HTMINBUTTON);
        }
        if rel_x < b2 {
            return Some(HTMAXBUTTON);
        }
        return Some(HTCLOSE);
    }

    // Top resize border left of the caption buttons when not maximized (DWM y=0..7 -> client y=0..6,
    // top-left corner x=0..12 scaled by DPI).
    if !maximized && pt.y < frame_y {
        let corner_left = (13.0 * scale).round().max(1.0) as i32;
        if pt.x < corner_left {
            return Some(HTTOPLEFT);
        }
        return Some(HTTOP);
    }

    None
}

fn button_for_ht(ht: Wparam) -> Option<CaptionButton> {
    match ht as Lresult {
        HTMINBUTTON => Some(CaptionButton::Minimize),
        HTMAXBUTTON => Some(CaptionButton::Maximize),
        HTCLOSE => Some(CaptionButton::Close),
        _ => None,
    }
}

unsafe extern "system" fn main_subclass_proc(
    hwnd: Hwnd,
    msg: Uint,
    wparam: Wparam,
    lparam: Lparam,
    _uid: usize,
    _dw_ref_data: usize,
) -> Lresult {
    match msg {
        WM_NCHITTEST => {
            let sx = (lparam & 0xFFFF) as i16 as i32;
            let sy = ((lparam >> 16) & 0xFFFF) as i16 as i32;
            if let Some(ht) = hit_test_main(hwnd, sx, sy) {
                return ht;
            }
        }
        WM_ACTIVATE => {
            let active = (wparam & 0xFFFF) != 0;
            {
                let mut guard = overlay_lock().lock();
                if let Some(ref mut st) = *guard {
                    st.focused = active;
                    if !active {
                        st.hovered = None;
                        st.pressed = None;
                        st.tracking_mouse = false;
                    }
                    st.state_epoch = st.state_epoch.wrapping_add(1);
                }
            }
            refresh_caption_overlay();
        }
        WM_SIZE
        | WM_WINDOWPOSCHANGED
        | WM_EXITSIZEMOVE
        | WM_DPICHANGED
        | WM_SHOWWINDOW
        | WM_SETFOCUS
        | WM_PARENTNOTIFY => {
            let res = DefSubclassProc(hwnd, msg, wparam, lparam);
            if matches!(msg, WM_SIZE | WM_WINDOWPOSCHANGED | WM_SHOWWINDOW) {
                let mut client = WinRect::default();
                if GetClientRect(hwnd, &mut client) != 0 {
                    super::veil_windows::resize_if_active(
                        client.right.saturating_sub(client.left),
                        client.bottom.saturating_sub(client.top),
                    );
                }
            }
            if msg == WM_SETFOCUS {
                if let Some(app) = APP_HANDLE.get() {
                    super::veil_windows::focus_active_webview(app);
                }
            }
            refresh_caption_overlay();
            return res;
        }
        WM_KEYDOWN => {
            if handle_windows_shortcut(wparam as u32) {
                return 0;
            }
        }
        WM_POWERBROADCAST => {
            if wparam == PBT_APMRESUMEAUTOMATIC || wparam == PBT_APMRESUMESUSPEND {
                if let Some(base) = QUIT_BASE.get() {
                    base.ctx.log.info("system wake -> connections.wake(resume)");
                    base.ctx.hub.announce(Fact::Wake { reason: "resume" });
                    base.ctx
                        .bridge
                        .emit("connections.wake", json!({ "reason": "resume" }), To::Label("main"));
                }
            } else if wparam == PBT_APMPOWERSTATUSCHANGE {
                if let Some(base) = QUIT_BASE.get() {
                    base.ctx.hub.announce(Fact::OnBattery(is_on_battery()));
                }
            }
        }
        WM_QUERYENDSESSION => {
            if let Some(base) = QUIT_BASE.get() {
                super::begin_graceful_quit(base.clone(), base.ctx.app.clone());
            }
            return 1;
        }
        WM_ENDSESSION => {
            if wparam != 0 {
                if let Some(base) = QUIT_BASE.get() {
                    super::begin_graceful_quit(base.clone(), base.ctx.app.clone());
                }
            }
        }
        WM_DESTROY => {
            let taken = { overlay_lock().lock().take() };
            if let Some(st) = taken {
                if st.overlay_hwnd != 0 {
                    DestroyWindow(st.overlay_hwnd as Hwnd);
                }
                if st.top_resize_hwnd != 0 {
                    DestroyWindow(st.top_resize_hwnd as Hwnd);
                }
            }
        }
        _ => {}
    }
    DefSubclassProc(hwnd, msg, wparam, lparam)
}

/// The keyboard belongs to WebView2's own process, so the window never sees WM_KEYDOWN while a page has the focus.
/// WebView2 offers Ctrl combinations and function keys here before the page gets them, as Electron does for menu accelerators.
pub fn forward_shortcuts(controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller) {
    use webview2_com::{AcceleratorKeyPressedEventHandler, Microsoft::Web::WebView2::Win32::*};
    let handler = AcceleratorKeyPressedEventHandler::create(Box::new(|_, args| {
        let Some(args) = args else { return Ok(()) };
        let (mut kind, mut key) = (COREWEBVIEW2_KEY_EVENT_KIND::default(), 0);
        unsafe {
            args.KeyEventKind(&mut kind)?;
            args.VirtualKey(&mut key)?;
            if kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && handle_windows_shortcut(key) {
                args.SetHandled(true)?;
            }
        }
        Ok(())
    }));
    let mut token = 0;
    let _ = unsafe { controller.add_AcceleratorKeyPressed(&handler, &mut token) };
}

/// Handles menu-free Windows shortcuts matching `menu.ts nonDarwinConsoleActions` + `Ctrl+W`:
/// `Ctrl+R`, `F5`, `Ctrl+=`, `Ctrl+Shift+=`, `Ctrl+NumAdd`, `Ctrl+-`, `Ctrl+NumSub`, `Ctrl+0`, `Ctrl+W`.
unsafe fn handle_windows_shortcut(vk: u32) -> bool {
    let ctrl_down = GetKeyState(VK_CONTROL) < 0;
    let alt_down = GetKeyState(VK_MENU) < 0;
    let shift_down = GetKeyState(VK_SHIFT) < 0;
    if alt_down {
        return false;
    }
    let wc = { overlay_lock().lock().as_ref().map(|s| s.ctrl.clone()) };
    let Some(wc) = wc else {
        return false;
    };
    if !ctrl_down {
        if vk == VK_F5 && !shift_down {
            wc.reload_console();
            return true;
        }
        return false;
    }
    match vk {
        VK_R if !shift_down => {
            wc.reload_console();
            true
        }
        VK_OEM_PLUS | VK_ADD => {
            wc.zoom_in();
            true
        }
        VK_OEM_MINUS | VK_SUBTRACT => {
            wc.zoom_out();
            true
        }
        VK_0 | VK_NUMPAD0 if !shift_down => {
            wc.actual_size();
            true
        }
        VK_W if !shift_down => {
            wc.close_main();
            true
        }
        _ => false,
    }
}

// ---------- Software per-pixel premultiplied BGRA renderer for Fluent caption buttons ----------

#[allow(clippy::too_many_arguments)]
fn render_caption_strip_bgra(
    width: usize,
    height: usize,
    scale: f64,
    symbol_hex: &str,
    is_light_surface: bool,
    focused: bool,
    maximized: bool,
    hovered: Option<CaptionButton>,
    pressed: Option<CaptionButton>,
) -> Vec<u8> {
    // Fill every pixel with minimum alpha = 1 (premultiplied BGRA [0, 0, 0, 1]) so the layered
    // child receives WM_NCHITTEST across the entire button strip (zero-alpha pixels are click-through)
    // while keeping the strip visually transparent over the window backdrop.
    let Some(byte_len) = width.checked_mul(height).and_then(|n| n.checked_mul(4)) else {
        return Vec::new();
    };
    let mut buf = vec![0u8; byte_len];
    if width == 0 || height == 0 {
        return buf;
    }
    for px in buf.chunks_exact_mut(4) {
        px[3] = 1;
    }
    let (sr, sg, sb, sa) = parse_hex_rgba_u8(symbol_hex).unwrap_or((0xa7, 0xa7, 0xa7, 0xff));
    let idle_alpha = if focused { sa } else { ((sa as f64) * 0.55).round() as u8 };

    let b1 = ((46.0 * scale).round() as usize).min(width);
    let b2 = ((92.0 * scale).round() as usize).min(width);
    let rects = [
        (CaptionButton::Minimize, 0usize, b1),
        (CaptionButton::Maximize, b1, b2),
        (CaptionButton::Close, b2, width),
    ];

    for (kind, x0, x1) in rects {
        let is_hovered = hovered == Some(kind);
        let is_pressed = pressed == Some(kind) && is_hovered;
        // 1) Background fill (normal = completely transparent #00000000).
        let bg = match (kind, is_hovered, is_pressed) {
            (CaptionButton::Close, _, true) => Some((0xB2u8, 0x26u8, 0x19u8, 0xFFu8)),
            (CaptionButton::Close, true, false) => Some((0xC4u8, 0x2Bu8, 0x1Cu8, 0xFFu8)),
            (_, true, true) if is_light_surface => Some((0, 0, 0, 16)),
            (_, true, false) if is_light_surface => Some((0, 0, 0, 11)),
            (_, true, true) => Some((255, 255, 255, 11)),
            (_, true, false) => Some((255, 255, 255, 16)),
            _ => None,
        };
        if let Some((r, g, b, a)) = bg {
            fill_rect(&mut buf, width, height, x0, 0, x1, height, r, g, b, a);
        }

        // 2) Glyph color (white on close hover/press, full symbol on hover, dimmed when unfocused).
        let (gr, gg, gb, ga) = match (kind, is_hovered || is_pressed) {
            (CaptionButton::Close, true) => (255, 255, 255, 255),
            (_, true) => (sr, sg, sb, sa),
            (_, false) => (sr, sg, sb, idle_alpha),
        };

        let bw = x1.saturating_sub(x0) as f64;
        let cx = x0 as f64 + bw / 2.0;
        let cy = height as f64 / 2.0;
        let glyph = (10.0 * scale).round().max(8.0);
        let stroke = scale.round().max(1.0);

        match kind {
            CaptionButton::Minimize => {
                let x_start = (cx - glyph / 2.0).round() as i32;
                let x_end = (cx + glyph / 2.0).round() as i32;
                let y_top = (cy - stroke / 2.0).round() as i32;
                fill_rect_i32(
                    &mut buf,
                    width,
                    height,
                    x_start,
                    y_top,
                    x_end,
                    y_top + stroke as i32,
                    gr,
                    gg,
                    gb,
                    ga,
                );
            }
            CaptionButton::Maximize if !maximized => {
                let half = (glyph / 2.0).round() as i32;
                let left = (cx.round() as i32) - half;
                let top = (cy.round() as i32) - half;
                let size = half * 2;
                draw_rect_outline(
                    &mut buf,
                    width,
                    height,
                    left,
                    top,
                    size,
                    size,
                    stroke as i32,
                    gr,
                    gg,
                    gb,
                    ga,
                );
            }
            CaptionButton::Maximize => {
                // Windows 11 Restore double-square icon.
                let front = (8.0 * scale).round().max(6.0) as i32;
                let offset = (2.0 * scale).round().max(2.0) as i32;
                let total = front + offset;
                let left = (cx - total as f64 / 2.0).round() as i32;
                let top = (cy - total as f64 / 2.0).round() as i32;
                let s = stroke as i32;
                // Front square (bottom-left)
                draw_rect_outline(
                    &mut buf,
                    width,
                    height,
                    left,
                    top + offset,
                    front,
                    front,
                    s,
                    gr,
                    gg,
                    gb,
                    ga,
                );
                // Back square top edge & right edge (top-right)
                fill_rect_i32(
                    &mut buf,
                    width,
                    height,
                    left + offset,
                    top,
                    left + offset + front,
                    top + s,
                    gr,
                    gg,
                    gb,
                    ga,
                );
                fill_rect_i32(
                    &mut buf,
                    width,
                    height,
                    left + offset + front - s,
                    top,
                    left + offset + front,
                    top + front,
                    gr,
                    gg,
                    gb,
                    ga,
                );
                // Short vertical stub on back left edge above front square
                fill_rect_i32(
                    &mut buf,
                    width,
                    height,
                    left + offset,
                    top,
                    left + offset + s,
                    top + offset,
                    gr,
                    gg,
                    gb,
                    ga,
                );
                // Short horizontal stub on back bottom edge right of front square
                fill_rect_i32(
                    &mut buf,
                    width,
                    height,
                    left + front,
                    top + front - s,
                    left + offset + front,
                    top + front,
                    gr,
                    gg,
                    gb,
                    ga,
                );
            }
            CaptionButton::Close => {
                let half = glyph / 2.0;
                draw_aa_line(
                    &mut buf,
                    width,
                    height,
                    cx - half,
                    cy - half,
                    cx + half,
                    cy + half,
                    stroke * 1.05,
                    gr,
                    gg,
                    gb,
                    ga,
                );
                draw_aa_line(
                    &mut buf,
                    width,
                    height,
                    cx + half,
                    cy - half,
                    cx - half,
                    cy + half,
                    stroke * 1.05,
                    gr,
                    gg,
                    gb,
                    ga,
                );
            }
        }
    }
    buf
}

fn blend_pixel(buf: &mut [u8], width: usize, height: usize, x: i32, y: i32, r: u8, g: u8, b: u8, a: u8) {
    if x < 0 || y < 0 || (x as usize) >= width || (y as usize) >= height || a == 0 {
        return;
    }
    let Some(idx) = (y as usize)
        .checked_mul(width)
        .and_then(|row| row.checked_add(x as usize))
        .and_then(|px| px.checked_mul(4))
    else {
        return;
    };
    if idx + 3 >= buf.len() {
        return;
    }
    let sa = a as f64 / 255.0;
    let sr = (r as f64) * sa;
    let sg = (g as f64) * sa;
    let sb = (b as f64) * sa;
    let inv = 1.0 - sa;
    let db = buf[idx] as f64;
    let dg = buf[idx + 1] as f64;
    let dr = buf[idx + 2] as f64;
    let da = buf[idx + 3] as f64 / 255.0;
    let out_a = sa + da * inv;
    buf[idx] = (sb + db * inv).round().clamp(0.0, 255.0) as u8;
    buf[idx + 1] = (sg + dg * inv).round().clamp(0.0, 255.0) as u8;
    buf[idx + 2] = (sr + dr * inv).round().clamp(0.0, 255.0) as u8;
    buf[idx + 3] = (out_a * 255.0).round().clamp(1.0, 255.0) as u8;
}

#[allow(clippy::too_many_arguments)]
fn fill_rect(
    buf: &mut [u8],
    width: usize,
    height: usize,
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
    r: u8,
    g: u8,
    b: u8,
    a: u8,
) {
    for y in y0..y1.min(height) {
        for x in x0..x1.min(width) {
            blend_pixel(buf, width, height, x as i32, y as i32, r, g, b, a);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn fill_rect_i32(
    buf: &mut [u8],
    width: usize,
    height: usize,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    r: u8,
    g: u8,
    b: u8,
    a: u8,
) {
    let sx = x0.max(0) as usize;
    let sy = y0.max(0) as usize;
    let ex = x1.max(0).min(width as i32) as usize;
    let ey = y1.max(0).min(height as i32) as usize;
    fill_rect(buf, width, height, sx, sy, ex, ey, r, g, b, a);
}

#[allow(clippy::too_many_arguments)]
fn draw_rect_outline(
    buf: &mut [u8],
    width: usize,
    height: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    s: i32,
    r: u8,
    g: u8,
    b: u8,
    a: u8,
) {
    fill_rect_i32(buf, width, height, x, y, x.saturating_add(w), y.saturating_add(s), r, g, b, a);
    fill_rect_i32(
        buf,
        width,
        height,
        x,
        y.saturating_add(h).saturating_sub(s),
        x.saturating_add(w),
        y.saturating_add(h),
        r,
        g,
        b,
        a,
    );
    fill_rect_i32(
        buf,
        width,
        height,
        x,
        y.saturating_add(s),
        x.saturating_add(s),
        y.saturating_add(h).saturating_sub(s),
        r,
        g,
        b,
        a,
    );
    fill_rect_i32(
        buf,
        width,
        height,
        x.saturating_add(w).saturating_sub(s),
        y.saturating_add(s),
        x.saturating_add(w),
        y.saturating_add(h).saturating_sub(s),
        r,
        g,
        b,
        a,
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_aa_line(
    buf: &mut [u8],
    width: usize,
    height: usize,
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
    thickness: f64,
    r: u8,
    g: u8,
    b: u8,
    a: u8,
) {
    if width == 0 || height == 0 {
        return;
    }
    let min_x = (x0.min(x1) - thickness - 1.0).floor().max(0.0) as i32;
    let max_x = (x0.max(x1) + thickness + 1.0).ceil().min(width as f64 - 1.0) as i32;
    let min_y = (y0.min(y1) - thickness - 1.0).floor().max(0.0) as i32;
    let max_y = (y0.max(y1) + thickness + 1.0).ceil().min(height as f64 - 1.0) as i32;
    if min_x > max_x || min_y > max_y {
        return;
    }
    let dx = x1 - x0;
    let dy = y1 - y0;
    let len_sq = dx * dx + dy * dy;
    if len_sq <= 1e-6 {
        return;
    }
    let half_w = thickness / 2.0;
    for py in min_y..=max_y {
        for px in min_x..=max_x {
            let cx = px as f64 + 0.5;
            let cy = py as f64 + 0.5;
            let t = (((cx - x0) * dx + (cy - y0) * dy) / len_sq).clamp(0.0, 1.0);
            let proj_x = x0 + t * dx;
            let proj_y = y0 + t * dy;
            let dist = ((cx - proj_x).powi(2) + (cy - proj_y).powi(2)).sqrt();
            let cov = (half_w + 0.5 - dist).clamp(0.0, 1.0);
            if cov > 0.0 {
                let eff_a = ((a as f64) * cov).round().clamp(0.0, 255.0) as u8;
                blend_pixel(buf, width, height, px, py, r, g, b, eff_a);
            }
        }
    }
}
