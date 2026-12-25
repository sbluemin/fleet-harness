//! Passive Entry Veil and Quit Farewell Veil (`assets/entry/index.html` + `entry.css`).
//! Mounted as a native child `WKWebView` directly on top of the main window's `NSWindow.contentView`
//! with zero bridge/IPC, blocking keyboard input to the underlying document while active (A11).

use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use parking_lot::Mutex;
use serde_json::{json, Value};
use tauri::WebviewWindow;
use tokio::sync::Notify;
#[cfg(target_os = "macos")]
use tokio::sync::oneshot;

use crate::core::{ctx::Ctx, log::Logger};
use super::{
    lifecycle::LifecycleWait,
    state::{entry_lang_for_locale, DesktopStateStore},
    window::WindowController,
};

pub const HANDOFF_SETTLE_MS: u64 = 460;
pub const SIGNAL_READY_TIMEOUT_MS: u64 = 3_000;
pub const FAREWELL_MIN_MS: u64 = 900;
const FAREWELL_RETURN_MS: u64 = 480;
pub const FAREWELL_FADE_MS: u64 = 180;
const FAREWELL_VEIL_MS: u64 = 200;
const FAREWELL_FIRST_FRAME_MS: u64 = 34;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)]
pub enum EntryState {
    Dev,
    Checking,
    Compatibility,
    Node,
    Installing,
    Offline,
    FirstFail,
    UpdateRequired,
    Starting,
    Ready,
    Waiting(LifecycleWait),
}

/// Exact snapshot renderer ported verbatim from `runtime/fleet-desktop/src/entry-page.ts`.
const ENTRY_RENDERER_JS: &str = r#"(() => {
  const snapshot = __ENTRY_SNAPSHOT__;
  const root = document.documentElement;
  const byId = (id) => document.getElementById(id);
  const title = byId("status-title");
  const pct = byId("status-pct");
  const detail = byId("detail");
  const bar = byId("bar");
  const fill = byId("bar-fill");
  const versions = byId("versions");
  const devTag = byId("dev-tag");
  const retry = byId("retry-button");
  if (!title || !detail || !bar || !fill || !versions || !devTag) return;
  root.setAttribute("lang", snapshot.lang);
  root.setAttribute("data-platform", snapshot.platform);
  root.setAttribute("data-tone", snapshot.tone);
  root.removeAttribute("style");
  root.removeAttribute("data-scheme");
  if (snapshot.palette) {
    root.setAttribute("data-scheme", snapshot.palette.scheme);
    for (const [token, color] of Object.entries(snapshot.palette.tokens || {})) root.style.setProperty("--" + token, color);
    if (snapshot.palette.fonts) for (const [axis, font] of Object.entries(snapshot.palette.fonts)) {
      root.style.setProperty("--font-" + axis, font.family);
      root.style.setProperty("--font-" + axis + "-size", font.size + "px");
    }
  }
  if (snapshot.zoom) {
    root.style.setProperty("--entry-page-zoom", String(snapshot.zoom.page));
    root.style.setProperty("--handoff-scale", String(snapshot.zoom.console / snapshot.zoom.page));
  }
  root.classList.toggle("has-brand-target", !!snapshot.brandTarget);
  root.classList.toggle("has-mark-only-target", !!snapshot.brandTarget && !snapshot.brandTarget.wordmark);
  if (snapshot.brandTarget) {
    const factor = snapshot.zoom ? snapshot.zoom.console / snapshot.zoom.page : 1;
    for (const [name, box] of [["mark", snapshot.brandTarget.mark], ["word", snapshot.brandTarget.wordmark]]) {
      if (!box) continue;
      for (const key of ["left", "top", "width", "height"]) root.style.setProperty("--target-" + name + "-" + key, box[key] * factor + "px");
      if (name === "word") root.style.setProperty("--target-word-font-size", box.fontSize * factor + "px");
    }
  }
  title.textContent = snapshot.title;
  const progress = snapshot.progress;
  if (pct) pct.textContent = typeof progress === "number" && progress > 0 && progress < 100 ? "· " + Math.round(progress) + "%" : "";
  detail.textContent = snapshot.detail || "";
  if (retry) {
    const hasAction = typeof snapshot.actionLabel === "string" && snapshot.actionLabel.length > 0 && !snapshot.handoff && !snapshot.farewell;
    retry.hidden = !hasAction;
    retry.disabled = !hasAction;
    retry.textContent = hasAction ? snapshot.actionLabel : "";
  }
  versions.textContent = snapshot.versions;
  devTag.classList.toggle("is-visible", snapshot.dev);
  root.classList.toggle("is-dev", snapshot.dev);
  bar.classList.toggle("is-visible", progress !== undefined);
  bar.classList.toggle("is-indeterminate", progress === "indeterminate");
  fill.style.width = typeof progress === "number" ? progress + "%" : "";
  if (snapshot.handoff) root.classList.add("is-handoff");
  if (snapshot.farewell === "veiled") {
    root.classList.add("is-instant", "is-handoff", "is-veiled", "is-farewell");
    void root.offsetWidth;
    root.classList.remove("is-instant");
  }
  if (snapshot.farewell === "shown") root.classList.remove("is-handoff", "is-veiled");
})();"#;

#[cfg(target_os = "macos")]
struct NativeVeilPtr(usize);

pub struct VeilController {
    ctx: Ctx,
    state: Arc<DesktopStateStore>,
    window_ctrl: Arc<WindowController>,
    entry_html_path: PathBuf,
    #[cfg(target_os = "macos")]
    active_veil: Mutex<Option<NativeVeilPtr>>,
    signal_ready_flag: AtomicBool,
    signal_ready_notify: Notify,
    console_version: Mutex<Option<String>>,
    log: Logger,
}

impl VeilController {
    pub fn new(
        ctx: Ctx,
        state: Arc<DesktopStateStore>,
        window_ctrl: Arc<WindowController>,
    ) -> Arc<Self> {
        let entry_html_path = resolve_entry_html_path(&ctx.env.resources);
        let log = ctx.log.clone();
        Arc::new(Self {
            ctx,
            state,
            window_ctrl,
            entry_html_path,
            #[cfg(target_os = "macos")]
            active_veil: Mutex::new(None),
            signal_ready_flag: AtomicBool::new(false),
            signal_ready_notify: Notify::new(),
            console_version: Mutex::new(None),
            log,
        })
    }

    pub fn set_console_version(&self, version: Option<String>) {
        *self.console_version.lock() = version;
    }

    pub fn reset_signal_ready(&self) {
        self.signal_ready_flag.store(false, Ordering::SeqCst);
    }

    pub fn signal_ready(&self) {
        self.signal_ready_flag.store(true, Ordering::SeqCst);
        self.signal_ready_notify.notify_waiters();
    }

    pub async fn wait_for_signal_ready(&self, timeout_ms: u64) -> bool {
        if self.signal_ready_flag.load(Ordering::SeqCst) {
            return true;
        }
        let notified = self.signal_ready_notify.notified();
        if self.signal_ready_flag.load(Ordering::SeqCst) {
            return true;
        }
        tokio::time::timeout(Duration::from_millis(timeout_ms), notified)
            .await
            .is_ok()
    }

    /// Mounts the passive startup entry veil on top of the main window before showing it.
    pub async fn mount_startup_veil(&self, initial_state: EntryState) {
        let Some(window) = self.window_ctrl.main_window() else { return };
        if !self.entry_html_path.is_file() {
            self.log.error(format!(
                "entry html missing at {}",
                self.entry_html_path.display()
            ));
            return;
        }
        let veil_scheme = self.state.remembered_scheme();
        self.window_ctrl
            .set_startup_veil_chrome(true, Some(&veil_scheme));
        if self.mount_veil_view(&window, false).await {
            self.push_entry_state(initial_state, None, None).await;
        }
    }

    /// Pushes an entry state snapshot to the active veil.
    pub async fn push_entry_state(
        &self,
        state: EntryState,
        detail: Option<&str>,
        progress: Option<f64>,
    ) {
        let snap = self.build_entry_snapshot(state, detail, progress);
        let _ = self.eval_on_veil(&snapshot_script(&snap)).await;
    }

    /// Runs the 460ms handoff transition and removes the startup veil, focusing the main screen.
    pub async fn handoff_and_dismiss(&self) {
        self.window_ctrl.apply_saved_zoom_for_handoff();
        self.push_entry_state(EntryState::Ready, None, Some(100.0)).await;
        let reduced = self
            .eval_on_veil("matchMedia('(prefers-reduced-motion: reduce)').matches ? '1' : '0'")
            .await
            .as_deref()
            == Some("1");
        if !reduced {
            tokio::time::sleep(Duration::from_millis(HANDOFF_SETTLE_MS)).await;
        }
        self.dismiss_veil();
        self.window_ctrl.set_startup_veil_chrome(false, None);
        self.window_ctrl.on_console_loaded();
        if !self.ctx.env.start_inactive {
            if let Some(window) = self.window_ctrl.main_window() {
                let _ = window.set_focus();
            }
        }
    }

    /// Runs the reverse-handoff Quit Farewell animation while `stop` shuts down the Console.
    /// If the veil cannot mount, `stop` still runs immediately. If `stop` fails, the veil is dismissed.
    pub async fn run_quit_farewell<F, Fut>(&self, stop: F) -> std::result::Result<(), String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = std::result::Result<(), String>>,
    {
        let Some(window) = self.window_ctrl.main_window() else {
            return stop().await;
        };
        let visible = window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
        if !visible || !self.window_ctrl.console_ready() || !self.entry_html_path.is_file() {
            return stop().await;
        }

        let started = Instant::now();
        let mounted = tokio::time::timeout(
            Duration::from_millis(600),
            self.mount_farewell_veil(&window),
        )
        .await
        .ok()
        .flatten();

        let Some((reduced, shown_at)) = mounted else {
            self.dismiss_veil();
            return stop().await;
        };

        if !reduced {
            tokio::time::sleep(Duration::from_millis(FAREWELL_VEIL_MS)).await;
        }

        if let Err(err) = stop().await {
            self.dismiss_veil();
            return Err(err);
        }

        if !reduced {
            let min_until = started + Duration::from_millis(FAREWELL_MIN_MS);
            let return_until = shown_at + Duration::from_millis(FAREWELL_RETURN_MS);
            let settle_until = min_until.max(return_until);
            if let Some(rem) = settle_until.checked_duration_since(Instant::now()) {
                tokio::time::sleep(rem).await;
            }
            self.fade_window_out(&window).await;
        }
        Ok(())
    }

    async fn mount_farewell_veil(&self, window: &WebviewWindow) -> Option<(bool, Instant)> {
        if !self.mount_veil_view(window, true).await {
            return None;
        }
        let zoom_factor = self.window_ctrl.zoom_factor();
        self.set_veil_zoom(zoom_factor);
        let brand_target = self.measure_brand_target(window, 120).await;
        let reduced = self
            .eval_on_veil("matchMedia('(prefers-reduced-motion: reduce)').matches ? '1' : '0'")
            .await
            .as_deref()
            == Some("1");
        let veiled_snap = self.build_farewell_snapshot("veiled", zoom_factor, brand_target.clone());
        let _ = self.eval_on_veil(&snapshot_script(&veiled_snap)).await;
        tokio::time::sleep(Duration::from_millis(FAREWELL_FIRST_FRAME_MS)).await;
        let shown_snap = self.build_farewell_snapshot("shown", zoom_factor, brand_target);
        let _ = self.eval_on_veil(&snapshot_script(&shown_snap)).await;
        Some((reduced, Instant::now()))
    }

    async fn fade_window_out(&self, window: &WebviewWindow) {
        let started = Instant::now();
        loop {
            let progress = (started.elapsed().as_secs_f64() / (FAREWELL_FADE_MS as f64 / 1000.0)).min(1.0);
            let alpha = (1.0 - progress).powi(3);
            set_ns_window_alpha(window, alpha);
            if progress >= 1.0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(16)).await;
        }
    }

    /// Waits for a click on `#retry-button` on the active veil (used in Slice 4 `update-required`).
    #[allow(dead_code)]
    pub async fn wait_for_retry_action(&self) -> bool {
        let script = r#"new Promise((resolve) => {
          const button = document.getElementById("retry-button");
          if (!button || button.hidden) return resolve("0");
          button.addEventListener("click", () => { button.disabled = true; resolve("1"); }, { once: true });
          button.focus();
        })"#;
        self.eval_async_on_veil(script).await.as_deref() == Some("1")
    }

    pub fn dismiss_veil(&self) {
        #[cfg(target_os = "macos")]
        {
            let Some(ptr) = self.active_veil.lock().take() else { return };
            let raw = ptr.0;
            dispatch2::DispatchQueue::main().exec_async(move || unsafe {
                use objc2::rc::Retained;
                use objc2_web_kit::WKWebView;
                let view: Retained<WKWebView> = Retained::from_raw(raw as *mut WKWebView)
                    .expect("valid retained veil WKWebView");
                view.removeFromSuperview();
                drop(view);
            });
        }
    }

    async fn mount_veil_view(&self, window: &WebviewWindow, transparent: bool) -> bool {
        self.dismiss_veil();
        #[cfg(target_os = "macos")]
        {
            let html_path = self.entry_html_path.clone();
            let dir_path = html_path
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| PathBuf::from("/"));
            let (tx, rx) = oneshot::channel::<Option<usize>>();
            let sent = window.with_webview(move |view| unsafe {
                use objc2::{msg_send, rc::Retained, MainThreadMarker, MainThreadOnly};
                use objc2_app_kit::{NSAutoresizingMaskOptions, NSWindow};
                use objc2_foundation::{ns_string, NSNumber, NSString, NSURL};
                use objc2_web_kit::{WKWebView, WKWebViewConfiguration};

                let Some(mtm) = MainThreadMarker::new() else {
                    let _ = tx.send(None);
                    return;
                };
                let ns_window: &NSWindow = &*view.ns_window().cast();
                let Some(content_view) = ns_window.contentView() else {
                    let _ = tx.send(None);
                    return;
                };
                let config = WKWebViewConfiguration::new(mtm);
                let frame = content_view.bounds();
                let veil = WKWebView::initWithFrame_configuration(
                    WKWebView::alloc(mtm),
                    frame,
                    &config,
                );
                veil.setAutoresizingMask(
                    NSAutoresizingMaskOptions::ViewWidthSizable
                        | NSAutoresizingMaskOptions::ViewHeightSizable,
                );
                if transparent {
                    let _: () = msg_send![&*veil, setValue: &*NSNumber::new_bool(false), forKey: ns_string!("drawsBackground")];
                }
                let file_url = NSURL::fileURLWithPath(&NSString::from_str(&html_path.to_string_lossy()));
                let dir_url = NSURL::fileURLWithPath_isDirectory(
                    &NSString::from_str(&dir_path.to_string_lossy()),
                    true,
                );
                let _ = veil.loadFileURL_allowingReadAccessToURL(&file_url, &dir_url);
                content_view.addSubview(&veil);
                // Make the veil first responder so keyboard input is blocked from the main screen underneath (A11).
                let _ = ns_window.makeFirstResponder(Some(&veil));
                let raw = Retained::into_raw(veil) as usize;
                let _ = tx.send(Some(raw));
            });
            if sent.is_err() {
                return false;
            }
            let Ok(Some(raw)) = rx.await else {
                return false;
            };
            *self.active_veil.lock() = Some(NativeVeilPtr(raw));

            // Wait briefly for the local HTML document DOM to finish parsing (typically < 15ms).
            for _ in 0..40 {
                if self
                    .eval_on_veil("document.getElementById('status-title') ? '1' : '0'")
                    .await
                    .as_deref()
                    == Some("1")
                {
                    return true;
                }
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
            true
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (window, transparent);
            false
        }
    }

    fn set_veil_zoom(&self, _factor: f64) {
        #[cfg(target_os = "macos")]
        {
            let factor = _factor;
            let Some(raw) = self.active_veil.lock().as_ref().map(|p| p.0) else { return };
            dispatch2::DispatchQueue::main().exec_async(move || unsafe {
                use objc2_web_kit::WKWebView;
                let veil: &WKWebView = &*(raw as *const WKWebView);
                veil.setPageZoom(factor);
            });
        }
    }

    async fn eval_on_veil(&self, script: &str) -> Option<String> {
        #[cfg(target_os = "macos")]
        {
            let raw = self.active_veil.lock().as_ref().map(|p| p.0)?;
            let js = script.to_string();
            let (tx, rx) = oneshot::channel::<Option<String>>();
            dispatch2::DispatchQueue::main().exec_async(move || unsafe {
                use block2::RcBlock;
                use objc2::runtime::AnyObject;
                use objc2_foundation::{NSError, NSString};
                use objc2_web_kit::WKWebView;

                let veil: &WKWebView = &*(raw as *const WKWebView);
                let tx = Mutex::new(Some(tx));
                let done = RcBlock::new(move |val: *mut AnyObject, _err: *mut NSError| {
                    let result = val
                        .as_ref()
                        .and_then(|obj| obj.downcast_ref::<NSString>())
                        .map(|s| s.to_string());
                    if let Some(sender) = tx.lock().take() {
                        let _ = sender.send(result);
                    }
                });
                veil.evaluateJavaScript_completionHandler(&NSString::from_str(&js), Some(&done));
            });
            tokio::time::timeout(Duration::from_secs(2), rx).await.ok()?.ok().flatten()
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = script;
            None
        }
    }

    #[allow(dead_code)]
    async fn eval_async_on_veil(&self, script: &str) -> Option<String> {
        #[cfg(target_os = "macos")]
        {
            let raw = self.active_veil.lock().as_ref().map(|p| p.0)?;
            let js = format!("return await ({script});");
            let (tx, rx) = oneshot::channel::<Option<String>>();
            dispatch2::DispatchQueue::main().exec_async(move || unsafe {
                use block2::RcBlock;
                use objc2::{runtime::AnyObject, MainThreadMarker};
                use objc2_foundation::{NSError, NSString};
                use objc2_web_kit::{WKContentWorld, WKWebView};

                let Some(mtm) = MainThreadMarker::new() else {
                    let _ = tx.send(None);
                    return;
                };
                let veil: &WKWebView = &*(raw as *const WKWebView);
                let tx = Mutex::new(Some(tx));
                let done = RcBlock::new(move |val: *mut AnyObject, _err: *mut NSError| {
                    let result = val
                        .as_ref()
                        .and_then(|obj| obj.downcast_ref::<NSString>())
                        .map(|s| s.to_string());
                    if let Some(sender) = tx.lock().take() {
                        let _ = sender.send(result);
                    }
                });
                veil.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
                    &NSString::from_str(&js),
                    None,
                    None,
                    &WKContentWorld::pageWorld(mtm),
                    Some(&done),
                );
            });
            rx.await.ok().flatten()
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = script;
            None
        }
    }

    async fn measure_brand_target(&self, window: &WebviewWindow, wait_ms: u64) -> Option<Value> {
        #[cfg(target_os = "macos")]
        {
            let script = format!(
                r#"return await new Promise((resolve) => {{
                  const until = performance.now() + {wait_ms};
                  const rect = (el) => {{
                    if (!el) return null;
                    const box = el.getBoundingClientRect();
                    if (box.width <= 0 || box.height <= 0 || getComputedStyle(el).visibility === "hidden") return null;
                    return {{ left: box.left, top: box.top, width: box.width, height: box.height }};
                  }};
                  const measure = () => {{
                    if (document.documentElement.hasAttribute("data-fleet-console-ready")) {{
                      const mark = rect(document.querySelector("[data-fleet-brand-mark]"));
                      const word = document.querySelector("[data-fleet-brand-wordmark]");
                      const wbox = rect(word);
                      if (mark) {{
                        return resolve(JSON.stringify({{
                          mark,
                          wordmark: wbox ? {{ ...wbox, fontSize: parseFloat(getComputedStyle(word).fontSize) }} : null
                        }}));
                      }}
                    }}
                    if (performance.now() >= until) return resolve("");
                    setTimeout(measure, 30);
                  }};
                  measure();
                }});"#
            );
            let (tx, rx) = oneshot::channel::<Option<String>>();
            let sent = window.with_webview(move |view| unsafe {
                use block2::RcBlock;
                use objc2::{runtime::AnyObject, MainThreadMarker};
                use objc2_foundation::{NSError, NSString};
                use objc2_web_kit::{WKContentWorld, WKWebView};

                let Some(mtm) = MainThreadMarker::new() else {
                    let _ = tx.send(None);
                    return;
                };
                let web: &WKWebView = &*view.inner().cast();
                let tx = Mutex::new(Some(tx));
                let done = RcBlock::new(move |val: *mut AnyObject, _err: *mut NSError| {
                    let result = val
                        .as_ref()
                        .and_then(|obj| obj.downcast_ref::<NSString>())
                        .map(|s| s.to_string());
                    if let Some(sender) = tx.lock().take() {
                        let _ = sender.send(result);
                    }
                });
                web.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
                    &NSString::from_str(&script),
                    None,
                    None,
                    &WKContentWorld::pageWorld(mtm),
                    Some(&done),
                );
            });
            if sent.is_err() {
                return None;
            }
            let text = tokio::time::timeout(Duration::from_millis(wait_ms + 100), rx)
                .await
                .ok()?
                .ok()
                .flatten()?;
            if text.is_empty() {
                return None;
            }
            serde_json::from_str(&text).ok()
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (window, wait_ms);
            None
        }
    }

    fn build_entry_snapshot(
        &self,
        state: EntryState,
        detail: Option<&str>,
        progress: Option<f64>,
    ) -> Value {
        let locale = self.state.locale();
        let lang = entry_lang_for_locale(&locale);
        let ko = lang == "ko";
        let dev = !self.ctx.env.packaged;
        let desktop_ver = self.ctx.app.package_info().version.to_string();
        let versions = if dev {
            format!("Desktop {desktop_ver}")
        } else if let Some(cv) = self.console_version.lock().as_deref() {
            format!("Desktop {desktop_ver} · Console {cv}")
        } else {
            format!("Desktop {desktop_ver}")
        };
        let bar: Value = match progress {
            Some(p) if p > 0.0 => json!(p.clamp(0.0, 100.0)),
            _ => json!("indeterminate"),
        };

        let (tone, title, line_detail, action_label, prog, handoff): (
            &str,
            String,
            Option<String>,
            Option<&str>,
            Option<Value>,
            bool,
        ) = match state {
            EntryState::Dev => (
                "busy",
                if ko { "Console 시작 중" } else { "Starting Console" }.into(),
                Some(if ko { "개발 빌드 · 업데이트 건너뜀" } else { "Development build · updates skipped" }.into()),
                None,
                Some(json!("indeterminate")),
                false,
            ),
            EntryState::Checking => (
                "busy",
                if ko { "업데이트 확인 중" } else { "Checking for updates" }.into(),
                None,
                None,
                Some(json!("indeterminate")),
                false,
            ),
            EntryState::Compatibility => (
                "busy",
                if ko { "이 컴퓨터의 Console을 업데이트해야 합니다" } else { "This computer’s Console needs an update" }.into(),
                Some(if ko { "현재 Desktop과 호환되는 버전을 확인하고 있어요." } else { "Checking for a version compatible with this Desktop." }.into()),
                None,
                Some(json!("indeterminate")),
                false,
            ),
            EntryState::Node => (
                "busy",
                if ko { "실행 환경을 받는 중" } else { "Downloading the runtime" }.into(),
                Some("Node.js".into()),
                None,
                Some(bar),
                false,
            ),
            EntryState::Installing => (
                "busy",
                match detail {
                    Some(t) if ko => format!("{t} 설치 중"),
                    Some(t) => format!("Installing {t}"),
                    None if ko => "Fleet Console 설치 중".into(),
                    None => "Installing Fleet Console".into(),
                },
                None,
                None,
                Some(bar),
                false,
            ),
            EntryState::Offline => (
                "warning",
                if detail == Some("install-failed") {
                    if ko { "업데이트를 설치하지 못했어요" } else { "Couldn't install the update" }
                } else if ko {
                    "업데이트를 확인하지 못했어요"
                } else {
                    "Couldn't check for updates"
                }
                .into(),
                Some(if ko { "설치된 버전으로 시작해요" } else { "Starting with the installed version" }.into()),
                None,
                None,
                false,
            ),
            EntryState::FirstFail => (
                "failed",
                if ko { "Fleet Console을 설치하지 못했어요" } else { "Couldn't install Fleet Console" }.into(),
                Some(if ko { "연결을 확인한 뒤 다시 시도해 주세요" } else { "Check your connection and try again" }.into()),
                None,
                None,
                false,
            ),
            EntryState::UpdateRequired => (
                "failed",
                if ko { "이 컴퓨터의 Fleet Console 업데이트가 필요합니다" } else { "Fleet Console on this computer needs an update" }.into(),
                Some(if ko { "네트워크 연결을 확인한 뒤 다시 시도해 주세요" } else { "Check your connection and try again" }.into()),
                Some(if ko { "다시 시도" } else { "Try again" }),
                None,
                false,
            ),
            EntryState::Starting => (
                "busy",
                if ko { "Console 시작 중" } else { "Starting Console" }.into(),
                None,
                None,
                Some(json!("indeterminate")),
                false,
            ),
            EntryState::Ready => (
                "done",
                if ko { "준비됐어요" } else { "Ready" }.into(),
                None,
                None,
                Some(json!(100)),
                true,
            ),
            EntryState::Waiting(wait) => {
                let (w_title, w_detail) = match wait {
                    LifecycleWait::OwnerStarting => (
                        if ko { "Console 시작 중" } else { "Starting Console" },
                        "Waiting for another Fleet Console instance to finish starting",
                    ),
                    LifecycleWait::SpawnedStarting => (
                        if ko { "Console 시작 중" } else { "Starting Console" },
                        "Waiting for Fleet Console to finish starting",
                    ),
                    LifecycleWait::OwnerStopping => (
                        if ko { "Console 종료를 기다리는 중" } else { "Waiting for Console to shut down" },
                        "Waiting for Fleet Console to finish shutting down",
                    ),
                    LifecycleWait::StopLadder => (
                        if ko { "Console 종료를 기다리는 중" } else { "Waiting for Console to shut down" },
                        "Waiting for Fleet Console to stop",
                    ),
                };
                (
                    "busy",
                    w_title.into(),
                    Some(w_detail.into()),
                    None,
                    Some(json!("indeterminate")),
                    false,
                )
            }
        };

        let mut snap = json!({
            "platform": "darwin",
            "lang": lang,
            "dev": dev,
            "tagline": if ko { "에이전트 작업을 한 화면에서" } else { "Agent work, on one screen" },
            "tone": tone,
            "title": title,
            "versions": versions,
            "zoom": {
                "page": 1.0,
                "console": self.window_ctrl.zoom_factor(),
            }
        });
        if let Some(d) = line_detail {
            snap["detail"] = json!(d);
        }
        if let Some(a) = action_label {
            snap["actionLabel"] = json!(a);
        }
        if let Some(p) = prog {
            snap["progress"] = p;
        }
        if handoff {
            snap["handoff"] = json!(true);
        }
        if let Some(palette) = self.state.remembered_entry_palette() {
            snap["palette"] = palette;
        }
        snap
    }

    fn build_farewell_snapshot(
        &self,
        phase: &str,
        zoom_factor: f64,
        brand_target: Option<Value>,
    ) -> Value {
        let locale = self.state.locale();
        let lang = entry_lang_for_locale(&locale);
        let title = if lang == "ko" {
            "Fleet 종료 중…"
        } else {
            "Quitting Fleet…"
        };
        let mut snap = json!({
            "platform": "darwin",
            "lang": lang,
            "dev": !self.ctx.env.packaged,
            "tagline": "",
            "tone": "busy",
            "title": title,
            "progress": "indeterminate",
            "versions": "",
            "farewell": phase,
            "zoom": { "page": zoom_factor, "console": zoom_factor },
        });
        if let Some(palette) = self.state.remembered_entry_palette() {
            snap["palette"] = palette;
        }
        if let Some(bt) = brand_target {
            snap["brandTarget"] = bt;
        }
        snap
    }
}

fn resolve_entry_html_path(resources: &Path) -> PathBuf {
    let packaged_path = resources.join("entry").join("index.html");
    if packaged_path.is_file() {
        return packaged_path;
    }
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../assets/entry/index.html")
}

fn snapshot_script(snapshot: &Value) -> String {
    let serialized = snapshot
        .to_string()
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('&', "\\u0026")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    ENTRY_RENDERER_JS.replace("__ENTRY_SNAPSHOT__", &serialized)
}

fn set_ns_window_alpha(window: &WebviewWindow, alpha: f64) {
    #[cfg(target_os = "macos")]
    {
        let _ = window.with_webview(move |view| unsafe {
            use objc2_app_kit::NSWindow;
            let ns_window: &NSWindow = &*view.ns_window().cast();
            ns_window.setAlphaValue(alpha);
        });
    }
    #[cfg(target_os = "windows")]
    {
        super::window_windows::set_window_alpha(window, alpha);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (window, alpha);
    }
}
