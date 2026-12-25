//! Passive Entry Veil and Quit Farewell Veil on Windows using a child `ICoreWebView2Controller`
//! sharing the main window's `ICoreWebView2Environment`. Zero Fleet bridge access; supports
//! transparent background (`COREWEBVIEW2_COLOR { A: 0 }`) for the reverse-handoff farewell veil,
//! live resizing with `WM_SIZE`, and async Promise completion (`retry-button`, `startup-choice`).

use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use parking_lot::Mutex;
use serde_json::Value;
use tauri::{AppHandle, Manager, WebviewWindow};
use tokio::sync::oneshot;
use url::Url;
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2Controller, ICoreWebView2Controller2,
        ICoreWebView2Settings3, ICoreWebView2Settings9, COREWEBVIEW2_COLOR,
        COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC,
    },
    take_pwstr, CreateCoreWebView2ControllerCompletedHandler, ExecuteScriptCompletedHandler,
    WebMessageReceivedEventHandler,
};
use crate::core::log::Logger;
use super::window_windows;
use windows::{
    core::{Interface, HSTRING, PWSTR},
    Win32::{
        Foundation::{HWND, RECT},
        UI::WindowsAndMessaging::{
            GetClientRect, GetForegroundWindow, GetWindow, IsIconic, IsWindowVisible,
            SetWindowPos, GW_CHILD, GW_HWNDNEXT, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        },
    },
};

#[derive(Clone)]
struct ActiveVeil {
    controller: ICoreWebView2Controller,
    webview: ICoreWebView2,
    veil_hwnd: Option<HWND>,
}

unsafe fn direct_children(parent: HWND) -> Vec<usize> {
    let mut out = Vec::new();
    let Ok(mut cur) = GetWindow(parent, GW_CHILD) else {
        return out;
    };
    while !cur.is_invalid() && out.len() < 512 {
        out.push(cur.0 as usize);
        match GetWindow(cur, GW_HWNDNEXT) {
            Ok(next) if !next.is_invalid() => cur = next,
            _ => break,
        }
    }
    out
}

thread_local! {
    static VEIL: RefCell<Option<ActiveVeil>> = const { RefCell::new(None) };
    static IN_FOCUS_TRANSFER: Cell<bool> = const { Cell::new(false) };
}

static FOCUS_PENDING: AtomicBool = AtomicBool::new(false);
static VEIL_GENERATION: AtomicU64 = AtomicU64::new(0);

struct ResetCell<'a>(&'a Cell<bool>);
impl Drop for ResetCell<'_> {
    fn drop(&mut self) {
        self.0.set(false);
    }
}

// UI thread only. Closing, showing, or focusing a controller sends window messages that come straight back into this module,
// so nobody holds the cell across a COM or window call: these two are the only way to it.
fn active_veil() -> Option<ActiveVeil> { VEIL.with(|slot| slot.borrow().clone()) }
fn swap_veil(next: Option<ActiveVeil>) -> Option<ActiveVeil> { VEIL.with(|slot| std::mem::replace(&mut *slot.borrow_mut(), next)) }

static PENDING_ASYNC: once_cell_or_lock::PendingMap = once_cell_or_lock::PendingMap::new();

mod once_cell_or_lock {
    use super::*;
    use std::sync::OnceLock;

    pub struct PendingMap(OnceLock<Mutex<HashMap<String, oneshot::Sender<Option<Value>>>>>);

    impl PendingMap {
        pub const fn new() -> Self {
            Self(OnceLock::new())
        }
        fn inner(&self) -> &Mutex<HashMap<String, oneshot::Sender<Option<Value>>>> {
            self.0.get_or_init(|| Mutex::new(HashMap::new()))
        }
        pub fn insert(&self, token: String, tx: oneshot::Sender<Option<Value>>) {
            self.inner().lock().insert(token, tx);
        }
        pub fn take(&self, token: &str) -> Option<oneshot::Sender<Option<Value>>> {
            self.inner().lock().remove(token)
        }
        pub fn clear(&self) {
            let drained: Vec<_> = self.inner().lock().drain().collect();
            for (_, tx) in drained {
                let _ = tx.send(None);
            }
        }
    }
}

fn file_url_for(path: &Path) -> Option<String> {
    let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    // Strip Windows verbatim prefix `\\?\` so `Url::from_file_path` produces a clean `file:///C:/...`.
    let cleaned = canonical
        .to_str()
        .and_then(|s| s.strip_prefix(r"\\?\"))
        .map(std::path::PathBuf::from)
        .unwrap_or(canonical);
    Url::from_file_path(cleaned).ok().map(|u| u.to_string())
}

fn is_expected_entry_source(source_url: &str, expected_canonical: &Path) -> bool {
    let Ok(url) = Url::parse(source_url) else {
        return false;
    };
    if url.scheme() != "file" {
        return false;
    }
    let Ok(path) = url.to_file_path() else {
        return false;
    };
    let actual = std::fs::canonicalize(&path).unwrap_or(path);
    actual == expected_canonical
}

/// Mounts the child WebView2 veil on top of `window`'s client area.
/// When `start_visible` is `false` (used by Quit Farewell), the controller stays hidden until
/// `present_veil` is called after the initial `veiled` snapshot is pushed, avoiding an opaque flash.
pub async fn mount_veil_view(
    window: &WebviewWindow,
    entry_html: &Path,
    transparent: bool,
    start_visible: bool,
    initial_zoom: Option<f64>,
    background_rgba: Option<(u8, u8, u8, u8)>,
    log: &Logger,
) -> bool {
    let t_start = Instant::now();
    dismiss_veil(&window.app_handle().clone());
    let my_gen = VEIL_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let expected_canonical =
        std::fs::canonicalize(entry_html).unwrap_or_else(|_| entry_html.to_path_buf());
    let Some(file_url) = file_url_for(entry_html) else {
        log.error(format!(
            "windows veil failed to build file URL for {}",
            entry_html.display()
        ));
        return false;
    };
    let Ok(raw_hwnd) = window.hwnd() else {
        log.error("windows veil failed to read main window HWND");
        return false;
    };
    let hwnd_raw = raw_hwnd.0 as usize;
    let (tx, rx) = oneshot::channel::<Result<u64, String>>();
    let tx_slot = Arc::new(Mutex::new(Some(tx)));
    let tx_err = tx_slot.clone();
    let log_cb = log.clone();

    let sent = window.with_webview(move |view| unsafe {
        if VEIL_GENERATION.load(Ordering::SeqCst) != my_gen {
            let sender = tx_slot.lock().take();
            if let Some(sender) = sender {
                let _ = sender.send(Err("veil superseded before controller create".into()));
            }
            return;
        }
        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
        let existing_children = direct_children(hwnd);
        let env = view.environment();
        let tx_done = tx_slot.clone();
        let url_clone = file_url.clone();
        let expected_path = expected_canonical.clone();
        let res = env.CreateCoreWebView2Controller(
            hwnd,
            &CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |status, controller| {
                let finish = |res: Result<u64, String>| {
                    let sender = tx_done.lock().take();
                    if let Some(sender) = sender {
                        let _ = sender.send(res);
                    }
                };
                if let Err(err) = status {
                    finish(Err(format!("CreateCoreWebView2Controller status error: {err}")));
                    return Ok(());
                }
                let Some(controller) = controller else {
                    finish(Err("CreateCoreWebView2Controller returned null controller".into()));
                    return Ok(());
                };
                if VEIL_GENERATION.load(Ordering::SeqCst) != my_gen {
                    let _ = controller.SetIsVisible(false);
                    let _ = controller.Close();
                    log_cb.info(format!(
                        "windows veil controller arrived stale after {}ms (gen={my_gen}); closed",
                        t_start.elapsed().as_millis()
                    ));
                    finish(Err("veil controller arrived after dismiss/supersede".into()));
                    return Ok(());
                }
                window_windows::forward_shortcuts(&controller);
                let webview = match controller.CoreWebView2() {
                    Ok(w) => w,
                    Err(err) => {
                        let _ = controller.Close();
                        finish(Err(format!("veil CoreWebView2() failed: {err}")));
                        return Ok(());
                    }
                };
                if let Ok(settings) = webview.Settings() {
                    let _ = settings.SetAreDefaultContextMenusEnabled(false);
                    let _ = settings.SetAreDevToolsEnabled(false);
                    let _ = settings.SetIsStatusBarEnabled(false);
                    let _ = settings.SetIsZoomControlEnabled(false);
                    if let Ok(s3) = settings.cast::<ICoreWebView2Settings3>() {
                        let _ = s3.SetAreBrowserAcceleratorKeysEnabled(false);
                    }
                    // Honor CSS `-webkit-app-region: drag / no-drag` on the entry/farewell veil
                    // (matching `wry` on the main WebView2 and Electron's `.drag-strip`), while
                    // the raised Win32 top-resize strip and caption overlay stay above the veil.
                    if let Ok(s9) = settings.cast::<ICoreWebView2Settings9>() {
                        let _ = s9.SetIsNonClientRegionSupportEnabled(true);
                    }
                }
                if let Ok(c2) = controller.cast::<ICoreWebView2Controller2>() {
                    if transparent {
                        let _ = c2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                            A: 0,
                            R: 0,
                            G: 0,
                            B: 0,
                        });
                    } else if let Some((r, g, b, _)) = background_rgba {
                        let _ = c2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                            A: 255,
                            R: r,
                            G: g,
                            B: b,
                        });
                    }
                }
                if let Some(zoom) = initial_zoom {
                    if zoom > 0.0 && zoom.is_finite() {
                        let _ = controller.SetZoomFactor(zoom);
                    }
                }
                let mut rect = RECT::default();
                let _ = GetClientRect(hwnd, &mut rect);
                let _ = controller.SetBounds(rect);
                let _ = controller.SetIsVisible(start_visible);

                // Win32 inserts newly created WS_CHILD windows at the bottom of the sibling Z-order
                // (behind Tauri's main WebView2). Track the veil's child HWND so we can promote it
                // to HWND_TOP when visible (keeping the layered caption overlay and top resize strip above).
                let veil_hwnd = direct_children(hwnd)
                    .into_iter()
                    .find(|c| !existing_children.contains(c))
                    .map(|raw| HWND(raw as *mut core::ffi::c_void));
                if start_visible {
                    if let Some(vh) = veil_hwnd {
                        let _ = SetWindowPos(
                            vh,
                            Some(HWND_TOP),
                            0,
                            0,
                            0,
                            0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                        );
                    }
                }

                // Private reply channel for `wait_for_retry_action` and `choose_startup_console`.
                // `ICoreWebView2::add_WebMessageReceived` fires for the top-level document only;
                // verify its source URL matches the local entry HTML file before accepting replies.
                let mut token = 0i64;
                let expected_source_path = expected_path.clone();
                let _ = webview.add_WebMessageReceived(
                    &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let mut src_raw = PWSTR::null();
                        let trusted = args.Source(&mut src_raw).is_ok()
                            && !src_raw.is_null()
                            && is_expected_entry_source(&take_pwstr(src_raw), &expected_source_path);
                        if !trusted {
                            return Ok(());
                        }
                        let mut raw = PWSTR::null();
                        if args.TryGetWebMessageAsString(&mut raw).is_ok() && !raw.is_null() {
                            let text = take_pwstr(raw);
                            if let Ok(msg) = serde_json::from_str::<Value>(&text) {
                                if let Some(tok) = msg.get("__veilReply").and_then(Value::as_str) {
                                    if let Some(sender) = PENDING_ASYNC.take(tok) {
                                        let _ = sender.send(msg.get("value").cloned());
                                    }
                                }
                            }
                        }
                        Ok(())
                    })),
                    &mut token,
                );

                let _ = webview.Navigate(&HSTRING::from(url_clone));
                if start_visible
                    && std::env::var("FLEET_E2E_DESKTOP_BACKGROUND").as_deref() != Ok("1")
                {
                    let _ = controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                }

                if let Some(old) = swap_veil(Some(ActiveVeil { controller, webview, veil_hwnd })) {
                    let _ = old.controller.Close();
                }
                if start_visible {
                    // Keep transparent Windows caption buttons above and hit-testable over the veil.
                    window_windows::raise_caption_overlay();
                }
                finish(Ok(t_start.elapsed().as_millis() as u64));
                Ok(())
            })),
        );
        if let Err(err) = res {
            let sender = tx_err.lock().take();
            if let Some(sender) = sender {
                let _ = sender.send(Err(format!("CreateCoreWebView2Controller call failed: {err}")));
            }
        }
    });

    if let Err(err) = sent {
        log.error(format!("windows veil with_webview dispatch failed: {err}"));
        return false;
    }
    let ok = match tokio::time::timeout(Duration::from_secs(3), rx).await {
        Ok(Ok(Ok(create_ms))) => {
            log.info(format!(
                "windows veil controller ready in {create_ms}ms (transparent={transparent})"
            ));
            true
        }
        Ok(Ok(Err(err))) => {
            log.error(format!("windows veil creation failed: {err}"));
            false
        }
        Ok(Err(_)) => {
            log.error("windows veil creation channel dropped");
            false
        }
        Err(_) => {
            VEIL_GENERATION.fetch_add(1, Ordering::SeqCst);
            log.error("windows veil creation timed out after 3s");
            false
        }
    };
    if ok && start_visible {
        let app = window.app_handle().clone();
        tauri::async_runtime::spawn(async move {
            for delay_ms in [150u64, 500] {
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                let _ = app.run_on_main_thread(|| {
                    window_windows::raise_caption_overlay();
                });
            }
        });
    }
    ok
}

/// Reveals a hidden veil (mounted with `start_visible = false`) on top of the main WebView2
/// while keeping the Windows caption overlay and top resize strip above it.
pub async fn present_veil(app: &AppHandle, window: &WebviewWindow) {
    let Ok(raw_hwnd) = window.hwnd() else { return };
    let hwnd_raw = raw_hwnd.0 as usize;
    let (tx, rx) = oneshot::channel::<()>();
    let tx_slot = Arc::new(Mutex::new(Some(tx)));
    let tx_cb = tx_slot.clone();
    let queued = app.run_on_main_thread(move || {
        if let Some(active) = active_veil() {
            unsafe {
                let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
                let mut rect = RECT::default();
                if GetClientRect(hwnd, &mut rect).is_ok() {
                    let _ = active.controller.SetBounds(rect);
                }
                let _ = active.controller.SetIsVisible(true);
                if let Some(vh) = active.veil_hwnd {
                    let _ = SetWindowPos(
                        vh,
                        Some(HWND_TOP),
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                    );
                }
            }
            window_windows::raise_caption_overlay();
        }
        if let Some(s) = tx_cb.lock().take() {
            let _ = s.send(());
        }
    });
    if queued.is_ok() {
        let _ = tokio::time::timeout(Duration::from_millis(200), rx).await;
    }
}

/// Resizes the active veil controller to match the main window's client rect (`WM_SIZE`)
/// and keeps its child HWND above the main WebView2.
pub fn resize_if_active(width: i32, height: i32) {
    let Some(active) = active_veil() else { return };
    unsafe {
        let _ = active.controller.SetBounds(RECT { left: 0, top: 0, right: width.max(1), bottom: height.max(1) });
        if let Some(vh) = active.veil_hwnd {
            let _ = SetWindowPos(vh, Some(HWND_TOP), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
    }
}

/// Moves WebView2 keyboard focus to the main window's WebView2 controller so shortcuts
/// (such as Ctrl+K) work immediately without requiring a click first.
pub fn focus_main_webview(window: &WebviewWindow) {
    let win = window.clone();
    let _ = window.run_on_main_thread(move || {
        let _ = win.with_webview(|view| unsafe {
            let _ = view
                .controller()
                .MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
        });
    });
}

/// Transfers keyboard focus from the main HWND into whichever WebView2 is currently on top
/// (the active Entry/Farewell veil if mounted, otherwise the main Console WebView2).
/// Always defers asynchronously (even when called on the UI thread from `WM_SETFOCUS`, where
/// `AppHandle::run_on_main_thread` would otherwise execute inline inside `WM_SETFOCUS`), coalesces
/// duplicate requests, and guards against synchronous re-entrancy.
pub fn focus_active_webview(app: &AppHandle) {
    if FOCUS_PENDING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        let app_inner = app_clone.clone();
        if app_clone
            .run_on_main_thread(move || {
                FOCUS_PENDING.store(false, Ordering::SeqCst);
                IN_FOCUS_TRANSFER.with(|busy| {
                    if busy.get() {
                        return;
                    }
                    busy.set(true);
                    let _reset = ResetCell(busy);
                    let Some(main_win) = app_inner.get_webview_window("main") else {
                        return;
                    };
                    let Ok(raw_hwnd) = main_win.hwnd() else { return };
                    let hwnd = HWND(raw_hwnd.0);
                    unsafe {
                        if !IsWindowVisible(hwnd).as_bool()
                            || IsIconic(hwnd).as_bool()
                            || GetForegroundWindow() != hwnd
                        {
                            return;
                        }
                    }
                    if let Some(active) = active_veil() {
                        let _ = unsafe {
                            active
                                .controller
                                .MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC)
                        };
                    } else {
                        let _ = main_win.with_webview(|view| unsafe {
                            let _ = view
                                .controller()
                                .MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                        });
                    }
                });
            })
            .is_err()
        {
            FOCUS_PENDING.store(false, Ordering::SeqCst);
        }
    });
}

pub fn dismiss_veil(app: &AppHandle) {
    VEIL_GENERATION.fetch_add(1, Ordering::SeqCst);
    PENDING_ASYNC.clear();
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        let veil = swap_veil(None);
        if let Some(active) = &veil {
            unsafe {
                let _ = active.controller.SetIsVisible(false);
                let _ = active.controller.Close();
            }
        }
        window_windows::raise_caption_overlay();
        if veil.is_some() && std::env::var("FLEET_E2E_DESKTOP_BACKGROUND").as_deref() != Ok("1") {
            if let Some(main_win) = app_clone.get_webview_window("main") {
                let _ = main_win.with_webview(|view| unsafe {
                    let _ = view
                        .controller()
                        .MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                });
            }
        }
    });
}

/// Evaluates synchronous JS on the active veil and returns a decoded string result (if string).
pub async fn eval_on_veil(app: &AppHandle, script: &str) -> Option<String> {
    let js = script.to_string();
    let (tx, rx) = oneshot::channel::<Option<String>>();
    let tx_slot = Arc::new(Mutex::new(Some(tx)));
    let tx_outer = tx_slot.clone();

    let queued = app.run_on_main_thread(move || {
        let Some(active) = active_veil() else {
            let s = tx_outer.lock().take();
            if let Some(s) = s {
                let _ = s.send(None);
            }
            return;
        };
        let tx_cb = tx_outer.clone();
        let res = unsafe {
            active.webview.ExecuteScript(
                &HSTRING::from(js),
                &ExecuteScriptCompletedHandler::create(Box::new(move |status, result| {
                    let parsed = if status.is_ok() {
                        serde_json::from_str::<String>(&result).ok()
                    } else {
                        None
                    };
                    let s = tx_cb.lock().take();
                    if let Some(s) = s {
                        let _ = s.send(parsed);
                    }
                    Ok(())
                })),
            )
        };
        if res.is_err() {
            let s = tx_outer.lock().take();
            if let Some(s) = s {
                let _ = s.send(None);
            }
        }
    });
    if queued.is_err() {
        return None;
    }
    tokio::time::timeout(Duration::from_secs(2), rx)
        .await
        .ok()?
        .ok()
        .flatten()
}

/// Evaluates a Promise-returning JS expression on the active veil and awaits its resolved JSON value.
pub async fn eval_async_json_on_veil(app: &AppHandle, promise_expr: &str) -> Option<Value> {
    let token = uuid::Uuid::new_v4().simple().to_string();
    let (tx, rx) = oneshot::channel::<Option<Value>>();
    PENDING_ASYNC.insert(token.clone(), tx);

    let wrapped = format!(
        "(async () => {{ try {{ const __v = await ({promise_expr}); window.chrome.webview.postMessage(JSON.stringify({{ __veilReply: \"{token}\", value: __v }})); }} catch {{ window.chrome.webview.postMessage(JSON.stringify({{ __veilReply: \"{token}\", value: null }})); }} }})();"
    );

    let token_fail = token.clone();
    let queued = app.run_on_main_thread(move || {
        let Some(active) = active_veil() else {
            if let Some(s) = PENDING_ASYNC.take(&token_fail) {
                let _ = s.send(None);
            }
            return;
        };
        let res = unsafe {
            active.webview.ExecuteScript(
                &HSTRING::from(wrapped),
                &ExecuteScriptCompletedHandler::create(Box::new(|_, _| Ok(()))),
            )
        };
        if res.is_err() {
            if let Some(s) = PENDING_ASYNC.take(&token_fail) {
                let _ = s.send(None);
            }
        }
    });
    if queued.is_err() {
        let _ = PENDING_ASYNC.take(&token);
        return None;
    }
    rx.await.ok().flatten()
}

/// Measures the main document's `[data-fleet-brand-mark]` / `[data-fleet-brand-wordmark]` target
/// via synchronous `ExecuteScript` polling on WebView2 (no message-handler interference).
pub async fn measure_brand_target(window: &WebviewWindow, wait_ms: u64) -> Option<Value> {
    let script = r#"(() => {
      if (!document.documentElement.hasAttribute("data-fleet-console-ready")) return "";
      const rect = (el) => {
        if (!el) return null;
        const box = el.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0 || getComputedStyle(el).visibility === "hidden") return null;
        return { left: box.left, top: box.top, width: box.width, height: box.height };
      };
      const mark = rect(document.querySelector("[data-fleet-brand-mark]"));
      if (!mark) return "";
      const word = document.querySelector("[data-fleet-brand-wordmark]");
      const wbox = rect(word);
      return JSON.stringify({
        mark,
        wordmark: wbox ? { ...wbox, fontSize: parseFloat(getComputedStyle(word).fontSize) } : null
      });
    })()"#;

    let deadline = tokio::time::Instant::now() + Duration::from_millis(wait_ms);
    loop {
        let (tx, rx) = oneshot::channel::<Option<String>>();
        let tx_slot = Arc::new(Mutex::new(Some(tx)));
        let tx_err = tx_slot.clone();
        let sent = window.with_webview(move |view| unsafe {
            let Ok(web) = view.controller().CoreWebView2() else {
                let s = tx_err.lock().take();
                if let Some(s) = s {
                    let _ = s.send(None);
                }
                return;
            };
            let tx_cb = tx_slot.clone();
            let res = web.ExecuteScript(
                &HSTRING::from(script),
                &ExecuteScriptCompletedHandler::create(Box::new(move |status, result| {
                    let parsed = if status.is_ok() {
                        serde_json::from_str::<String>(&result).ok()
                    } else {
                        None
                    };
                    let s = tx_cb.lock().take();
                    if let Some(s) = s {
                        let _ = s.send(parsed);
                    }
                    Ok(())
                })),
            );
            if res.is_err() {
                let s = tx_err.lock().take();
                if let Some(s) = s {
                    let _ = s.send(None);
                }
            }
        });
        if sent.is_err() {
            return None;
        }
        if let Ok(Ok(Some(text))) =
            tokio::time::timeout(Duration::from_millis(120), rx).await
        {
            if !text.is_empty() {
                if let Ok(val) = serde_json::from_str::<Value>(&text) {
                    return Some(val);
                }
            }
        }
        if tokio::time::Instant::now() >= deadline {
            return None;
        }
        tokio::time::sleep(Duration::from_millis(34)).await;
    }
}
