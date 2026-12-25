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
#[cfg(target_os = "macos")]
use std::sync::atomic::AtomicU64;

use parking_lot::Mutex;
use serde_json::{json, Value};
use tauri::WebviewWindow;
use tokio::sync::Notify;
#[cfg(target_os = "macos")]
use tokio::sync::oneshot;

use crate::core::{ctx::Ctx, log::Logger};
use super::{
    lifecycle::{LifecycleWait, CONSOLE_START_TIMEOUT_MS, EXTERNAL_ESCALATION_MS},
    state::{detect_os_locale, entry_lang_for_locale, DesktopStateStore},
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
    Wsl,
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

/// Exact startup chooser renderer ported verbatim from `runtime/fleet-desktop/src/entry-page.ts`.
const STARTUP_CHOICE_RENDERER_JS: &str = r#"new Promise((resolve) => {
  const data = __STARTUP_CHOICE__;
  const root = document.documentElement;
  const byId = (id) => document.getElementById(id);
  const panel = byId("startup-choice");
  const title = byId("startup-choice-title");
  const reason = byId("startup-choice-reason");
  const list = byId("startup-choice-list");
  const note = byId("startup-choice-note");
  if (!panel || !title || !reason || !list || !note) return resolve(null);
  const pending = window.__fleetStartupChoiceSettle;
  if (typeof pending === "function") pending(null);
  let settled = false;
  const settle = (value) => {
    if (settled) return;
    settled = true;
    if (window.__fleetStartupChoiceSettle === settle) window.__fleetStartupChoiceSettle = undefined;
    list.removeEventListener("keydown", onKey);
    list.replaceChildren();
    panel.hidden = true;
    root.classList.remove("is-choosing");
    resolve(value);
  };
  window.__fleetStartupChoiceSettle = settle;
  const buttons = () => Array.from(list.querySelectorAll("button"));
  const onKey = (event) => {
    const all = buttons();
    const at = all.indexOf(document.activeElement);
    const next = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1
      : event.key === "Home" ? 0 : event.key === "End" ? all.length - 1 : null;
    if (next === null || all.length === 0) return;
    event.preventDefault();
    all[(next + all.length) % all.length].focus();
  };
  const option = (value, name, tag, hint) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "startup-choice-option";
    button.dataset.choice = String(value);
    const head = document.createElement("span");
    head.className = "startup-choice-name";
    const label = document.createElement("span");
    label.className = "startup-choice-label";
    label.textContent = name;
    head.append(label);
    if (tag) {
      const chip = document.createElement("span");
      chip.className = "startup-choice-tag";
      chip.textContent = tag;
      head.append(chip);
    }
    const sub = document.createElement("span");
    sub.className = "startup-choice-hint";
    sub.textContent = hint;
    button.append(head, sub);
    button.addEventListener("click", () => {
      for (const other of buttons()) other.disabled = true;
      settle(value);
    }, { once: true });
    return button;
  };
  root.setAttribute("lang", data.lang);
  title.textContent = data.title;
  reason.textContent = data.reason;
  reason.hidden = !data.reason;
  note.textContent = data.note;
  list.setAttribute("aria-label", data.listLabel);
  list.replaceChildren(option(-1, data.local, "", data.localHint), ...data.distros.map((distro) => option(distro.index, distro.name, data.wsl, data.wslHint)));
  list.addEventListener("keydown", onKey);
  root.classList.add("is-choosing");
  panel.hidden = false;
  const first = list.querySelector("button");
  if (first) first.focus();
})"#;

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
mod macos_drag {
    use std::sync::Arc;

    use objc2::{
        define_class, msg_send,
        rc::Retained,
        runtime::{NSObject, NSObjectProtocol},
        DefinedClass, MainThreadMarker, MainThreadOnly,
    };
    use objc2_app_kit::{NSApplication, NSEventType};
    use objc2_foundation::NSString;
    use objc2_web_kit::{WKScriptMessage, WKScriptMessageHandler, WKUserContentController};

    use super::WindowController;

    pub const HANDLER_NAME: &str = "fleetEntryDrag";

    /// Isolated client-world drag/double-click listener for the macOS entry and farewell veil.
    /// Mirrors Electron's `.drag-strip` (`-webkit-app-region: drag`) and `no-drag` controls without
    /// exposing the Fleet app bridge or weakening the entry document's `script-src 'none'` CSP.
    pub const SCRIPT: &str = r#"(() => {
  if (window.__fleetEntryDragInstalled) return;
  window.__fleetEntryDragInstalled = true;
  const NO_DRAG = 'button, a[href], input, select, textarea, label, [role="button"], .retry-button, .startup-choice';
  const isDragHit = (event) => {
    const el = event.target instanceof Element ? event.target : (event.target && event.target.parentElement);
    if (!el || el.closest(NO_DRAG)) return false;
    const strip = document.querySelector('.drag-strip');
    if (!strip) return false;
    const style = getComputedStyle(strip);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (el.closest('.drag-strip')) return true;
    const rect = strip.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0
      && event.clientX >= rect.left && event.clientX <= rect.right
      && event.clientY >= rect.top && event.clientY <= rect.bottom;
  };
  document.addEventListener('mousedown', (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (!isDragHit(event)) return;
    const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.fleetEntryDrag;
    if (!handler) return;
    if (event.detail >= 2) {
      event.preventDefault();
      handler.postMessage('toggleMaximize');
      return;
    }
    if (event.detail === 1) {
      event.preventDefault();
      handler.postMessage('drag');
    }
  });
})();"#;

    pub struct Ivars {
        window_ctrl: Arc<WindowController>,
        expected_url: String,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "FleetNewerVeilDragHandler"]
        #[ivars = Ivars]
        pub struct VeilDragHandler;

        unsafe impl NSObjectProtocol for VeilDragHandler {}

        unsafe impl WKScriptMessageHandler for VeilDragHandler {
            #[unsafe(method(userContentController:didReceiveScriptMessage:))]
            unsafe fn receive(
                &self,
                _controller: &WKUserContentController,
                message: &WKScriptMessage,
            ) {
                let ivars = self.ivars();
                let frame = message.frameInfo();
                let origin = frame.securityOrigin();
                let proto = origin.protocol().to_string();
                let frame_url = frame
                    .request()
                    .URL()
                    .and_then(|u| u.absoluteString())
                    .map(|s| s.to_string())
                    .unwrap_or_default();
                let trusted = frame.isMainFrame()
                    && (proto == "file" || proto.is_empty())
                    && origin.host().to_string().is_empty()
                    && origin.port() == 0
                    && !ivars.expected_url.is_empty()
                    && frame_url == ivars.expected_url;
                if !trusted {
                    return;
                }
                let Ok(body) = message.body().downcast::<NSString>() else {
                    return;
                };
                match body.to_string().as_str() {
                    "drag" => {
                        let Some(mtm) = MainThreadMarker::new() else { return };
                        let app = NSApplication::sharedApplication(mtm);
                        if let Some(event) = app.currentEvent() {
                            let kind = event.r#type();
                            if kind == NSEventType::LeftMouseDown
                                || kind == NSEventType::LeftMouseDragged
                            {
                                ivars.window_ctrl.start_window_drag("main");
                            }
                        }
                    }
                    "toggleMaximize" => {
                        ivars.window_ctrl.toggle_maximize();
                    }
                    _ => {}
                }
            }
        }
    );

    impl VeilDragHandler {
        pub unsafe fn new(
            mtm: MainThreadMarker,
            window_ctrl: Arc<WindowController>,
            expected_url: String,
        ) -> Retained<Self> {
            msg_send![
                super(Self::alloc(mtm).set_ivars(Ivars {
                    window_ctrl,
                    expected_url,
                })),
                init
            ]
        }
    }
}

#[cfg(target_os = "macos")]
struct NativeVeilPtr(usize);

pub struct VeilController {
    ctx: Ctx,
    state: Arc<DesktopStateStore>,
    window_ctrl: Arc<WindowController>,
    entry_html_path: PathBuf,
    #[cfg(target_os = "macos")]
    active_veil: Mutex<Option<NativeVeilPtr>>,
    #[cfg(target_os = "macos")]
    veil_gen: Arc<AtomicU64>,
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
            #[cfg(target_os = "macos")]
            veil_gen: Arc::new(AtomicU64::new(0)),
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
            #[cfg(target_os = "windows")]
            {
                // Flush layout and wait briefly for the initial entry frame before revealing the window.
                let _ = self
                    .eval_on_veil("void document.documentElement.offsetWidth; '1'")
                    .await;
            }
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
                #[cfg(target_os = "windows")]
                super::veil_windows::focus_main_webview(&window);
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
        // macOS keeps Electron's 600ms budget unchanged. Windows creates a new child WebView2
        // controller on demand, so allow 2000ms for loaded VMs before falling back without a veil.
        let show_timeout_ms: u64 = if cfg!(target_os = "windows") { 2_000 } else { 600 };
        let mounted = match tokio::time::timeout(
            Duration::from_millis(show_timeout_ms),
            self.mount_farewell_veil(&window),
        )
        .await
        {
            Ok(Some(res)) => Some(res),
            Ok(None) => {
                self.log.info(format!(
                    "quit farewell veil skipped (mount failed after {}ms)",
                    started.elapsed().as_millis()
                ));
                None
            }
            Err(_) => {
                self.log.info(format!(
                    "quit farewell veil timed out after {}ms (limit={show_timeout_ms}ms)",
                    started.elapsed().as_millis()
                ));
                None
            }
        };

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
        let t0 = Instant::now();
        let zoom_factor = self.window_ctrl.zoom_factor();
        // Measure the Console brand anchor on the main window in parallel with mounting the veil.
        let (mounted, brand_target) = tokio::join!(
            self.mount_veil_view(window, true),
            self.measure_brand_target(window, 120),
        );
        if !mounted {
            return None;
        }
        let mount_ms = t0.elapsed().as_millis();
        #[cfg(not(target_os = "windows"))]
        self.set_veil_zoom(zoom_factor);

        let t_veiled = Instant::now();
        let veiled_snap = self.build_farewell_snapshot("veiled", zoom_factor, brand_target.clone());
        let veiled_and_reduced = format!(
            "{}\nmatchMedia('(prefers-reduced-motion: reduce)').matches ? '1' : '0'",
            snapshot_script(&veiled_snap)
        );
        let reduced = self
            .eval_on_veil(&veiled_and_reduced)
            .await
            .as_deref()
            == Some("1");
        let veiled_ms = t_veiled.elapsed().as_millis();

        #[cfg(target_os = "windows")]
        super::veil_windows::present_veil(&self.ctx.app, window).await;

        tokio::time::sleep(Duration::from_millis(FAREWELL_FIRST_FRAME_MS)).await;
        let t_shown = Instant::now();
        let shown_snap = self.build_farewell_snapshot("shown", zoom_factor, brand_target);
        let _ = self.eval_on_veil(&snapshot_script(&shown_snap)).await;
        let shown_ms = t_shown.elapsed().as_millis();
        let total_ms = t0.elapsed().as_millis();
        self.log.info(format!(
            "quit farewell veil ready: mount+brand={mount_ms}ms veiled={veiled_ms}ms shown={shown_ms}ms total={total_ms}ms"
        ));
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

    /// Waits for a click on `#retry-button` on the active veil (`update-required`).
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

    /// Shows the Windows startup Console chooser inside the active entry veil (`entry-page.ts chooseStartupConsole`).
    /// Returns `-1` for This computer, `0..distros.len()` for a registered distro, or `None` if cancelled/closed.
    #[allow(dead_code)]
    pub async fn choose_startup_console(
        &self,
        distros: &[String],
        reason: Option<&str>,
    ) -> Option<i32> {
        let locale = self.state.locale();
        let lang = entry_lang_for_locale(&locale);
        let ko = lang == "ko";
        let valid_distros: Vec<Value> = distros
            .iter()
            .enumerate()
            .filter_map(|(index, name)| {
                let trimmed = name.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(json!({ "name": trimmed, "index": index }))
                }
            })
            .collect();
        let reason_text = match (reason, ko) {
            (Some("missing"), true) => "지난번에 고른 WSL 배포판을 찾을 수 없어요. 다시 골라 주세요.",
            (Some("missing"), false) => "The WSL distribution you chose last time is no longer registered. Choose again.",
            (Some("failed"), true) => "지난번에 고른 WSL Console을 시작하지 못했어요. 다시 고르거나 이 컴퓨터로 시작할 수 있어요.",
            (Some("failed"), false) => "The WSL Console you chose last time could not start. Choose again, or start on this computer.",
            _ => "",
        };
        let data = json!({
            "lang": lang,
            "title": if ko { "어디에서 시작할까요?" } else { "Where should Fleet start?" },
            "reason": reason_text,
            "note": if ko {
                "고른 곳을 기억해 다음 실행부터 바로 이어갑니다. WSL을 고르면 다음 실행에도 배포판을 자동으로 시작합니다."
            } else {
                "Your choice is remembered for the next launch. Choosing WSL also starts that distribution automatically on later launches."
            },
            "listLabel": if ko { "시작할 곳" } else { "Start on" },
            "local": if ko { "이 컴퓨터" } else { "This computer" },
            "localHint": if ko { "Windows에서 바로 시작합니다" } else { "Starts directly on Windows" },
            "wsl": "WSL",
            "wslHint": if ko { "꺼져 있으면 지금 함께 시작합니다" } else { "Starts the distribution now if it is stopped" },
            "distros": valid_distros,
        });
        let script = STARTUP_CHOICE_RENDERER_JS.replace("__STARTUP_CHOICE__", &serialize_js_value(&data));
        let answer = self.eval_async_json_on_veil(&script).await?;
        let chosen = answer.as_i64()? as i32;
        if chosen == -1 || (chosen >= 0 && (chosen as usize) < distros.len() && !distros[chosen as usize].trim().is_empty()) {
            Some(chosen)
        } else {
            None
        }
    }

    pub fn dismiss_veil(&self) {
        #[cfg(target_os = "macos")]
        {
            self.veil_gen.fetch_add(1, Ordering::SeqCst);
            let Some(ptr) = self.active_veil.lock().take() else { return };
            let raw = ptr.0;
            let window = self.window_ctrl.main_window();
            dispatch2::DispatchQueue::main().exec_async(move || unsafe {
                use objc2::{rc::Retained, MainThreadMarker};
                use objc2_web_kit::{WKContentWorld, WKWebView};
                let view: Retained<WKWebView> = Retained::from_raw(raw as *mut WKWebView)
                    .expect("valid retained veil WKWebView");
                if let Some(mtm) = MainThreadMarker::new() {
                    let world = WKContentWorld::defaultClientWorld(mtm);
                    view.configuration()
                        .userContentController()
                        .removeAllScriptMessageHandlersFromContentWorld(&world);
                }
                view.removeFromSuperview();
                drop(view);
                // The veil held the keyboard. Without this the window keeps it and shortcuts wait for a first click.
                let _ = window.map(|window| window.with_webview(|main| {
                    let ns_window: &objc2_app_kit::NSWindow = &*main.ns_window().cast();
                    let _ = ns_window.makeFirstResponder(Some(&*main.inner().cast::<WKWebView>()));
                }));
            });
        }
        #[cfg(target_os = "windows")]
        {
            super::veil_windows::dismiss_veil(&self.ctx.app);
        }
    }

    async fn mount_veil_view(&self, window: &WebviewWindow, transparent: bool) -> bool {
        self.dismiss_veil();
        #[cfg(target_os = "macos")]
        {
            let my_gen = self.veil_gen.fetch_add(1, Ordering::SeqCst) + 1;
            let veil_gen_cb = self.veil_gen.clone();
            let software_rendering = crate::core::webhost::software_rendering(self.ctx.env.packaged);
            let html_path = std::fs::canonicalize(&self.entry_html_path)
                .unwrap_or_else(|_| self.entry_html_path.clone());
            let dir_path = html_path
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| PathBuf::from("/"));
            let window_ctrl = self.window_ctrl.clone();
            let (tx, rx) = oneshot::channel::<Option<usize>>();
            let sent = window.with_webview(move |view| unsafe {
                use objc2::{
                    msg_send, rc::Retained, runtime::ProtocolObject, MainThreadMarker,
                    MainThreadOnly,
                };
                use objc2_app_kit::{NSAutoresizingMaskOptions, NSWindow};
                use objc2_foundation::{ns_string, NSNumber, NSString, NSURL};
                use objc2_web_kit::{
                    WKContentWorld, WKUserScript, WKUserScriptInjectionTime, WKWebView,
                    WKWebViewConfiguration,
                };

                if veil_gen_cb.load(Ordering::SeqCst) != my_gen {
                    let _ = tx.send(None);
                    return;
                }
                let Some(mtm) = MainThreadMarker::new() else {
                    let _ = tx.send(None);
                    return;
                };
                let ns_window: &NSWindow = &*view.ns_window().cast();
                let Some(content_view) = ns_window.contentView() else {
                    let _ = tx.send(None);
                    return;
                };
                let file_url = NSURL::fileURLWithPath(&NSString::from_str(&html_path.to_string_lossy()));
                let dir_url = NSURL::fileURLWithPath_isDirectory(
                    &NSString::from_str(&dir_path.to_string_lossy()),
                    true,
                );
                let expected_url = file_url
                    .absoluteString()
                    .map(|s| s.to_string())
                    .unwrap_or_default();

                let config = WKWebViewConfiguration::new(mtm);
                if software_rendering {
                    crate::core::webhost::switch_off(&config, &crate::core::webhost::HARDWARE_DRAWING);
                }
                let world = WKContentWorld::defaultClientWorld(mtm);
                let handler = macos_drag::VeilDragHandler::new(mtm, window_ctrl, expected_url);
                let ucc = config.userContentController();
                ucc.addScriptMessageHandler_contentWorld_name(
                    ProtocolObject::from_ref(&*handler),
                    &world,
                    &NSString::from_str(macos_drag::HANDLER_NAME),
                );
                let drag_script = WKUserScript::initWithSource_injectionTime_forMainFrameOnly_inContentWorld(
                    WKUserScript::alloc(mtm),
                    &NSString::from_str(macos_drag::SCRIPT),
                    WKUserScriptInjectionTime::AtDocumentEnd,
                    true,
                    &world,
                );
                ucc.addUserScript(&drag_script);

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
            if self.veil_gen.load(Ordering::SeqCst) != my_gen {
                dispatch2::DispatchQueue::main().exec_async(move || unsafe {
                    use objc2::{rc::Retained, MainThreadMarker};
                    use objc2_web_kit::{WKContentWorld, WKWebView};
                    let view: Retained<WKWebView> = Retained::from_raw(raw as *mut WKWebView)
                        .expect("valid retained veil WKWebView");
                    if let Some(mtm) = MainThreadMarker::new() {
                        let world = WKContentWorld::defaultClientWorld(mtm);
                        view.configuration()
                            .userContentController()
                            .removeAllScriptMessageHandlersFromContentWorld(&world);
                    }
                    view.removeFromSuperview();
                    drop(view);
                });
                return false;
            }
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
        #[cfg(target_os = "windows")]
        {
            let t_mount = Instant::now();
            let bg_rgba = super::window::parse_hex_rgba_u8(&self.state.remembered_canvas_color());
            let start_visible = !transparent;
            let initial_zoom = transparent.then(|| self.window_ctrl.zoom_factor());
            if !super::veil_windows::mount_veil_view(
                window,
                &self.entry_html_path,
                transparent,
                start_visible,
                initial_zoom,
                bg_rgba,
                &self.log,
            )
            .await
            {
                return false;
            }
            let t_dom = Instant::now();
            for _ in 0..300 {
                if self
                    .eval_on_veil(
                        "(document.readyState !== 'loading' && document.getElementById('status-title')) ? '1' : '0'",
                    )
                    .await
                    .as_deref()
                    == Some("1")
                {
                    self.log.info(format!(
                        "windows veil doc ready in {}ms (total_mount={}ms, transparent={transparent})",
                        t_dom.elapsed().as_millis(),
                        t_mount.elapsed().as_millis(),
                    ));
                    return true;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            self.log.info(format!(
                "windows veil doc poll exhausted after {}ms (transparent={transparent})",
                t_dom.elapsed().as_millis()
            ));
            true
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = (window, transparent);
            false
        }
    }

    #[cfg(not(target_os = "windows"))]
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
        #[cfg(target_os = "windows")]
        {
            super::veil_windows::eval_on_veil(&self.ctx.app, script).await
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = script;
            None
        }
    }

    #[allow(dead_code)]
    async fn eval_async_on_veil(&self, script: &str) -> Option<String> {
        self.eval_async_json_on_veil(script)
            .await
            .and_then(|v| v.as_str().map(ToOwned::to_owned))
    }

    #[allow(dead_code)]
    async fn eval_async_json_on_veil(&self, script: &str) -> Option<Value> {
        #[cfg(target_os = "macos")]
        {
            let raw = self.active_veil.lock().as_ref().map(|p| p.0)?;
            let js = format!("return JSON.stringify(await ({script}));");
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
            let text = rx.await.ok().flatten()?;
            serde_json::from_str(&text).ok()
        }
        #[cfg(target_os = "windows")]
        {
            super::veil_windows::eval_async_json_on_veil(&self.ctx.app, script).await
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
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
        #[cfg(target_os = "windows")]
        {
            super::veil_windows::measure_brand_target(window, wait_ms).await
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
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
        // Matches Electron `main.ts`: entry screen uses the OS display language (`entryLanguage`).
        let os_locale = detect_os_locale();
        let lang = entry_lang_for_locale(&os_locale);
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
            EntryState::Wsl => (
                "busy",
                if ko { "WSL Console 시작 중" } else { "Starting WSL Console" }.into(),
                detail.map(ToOwned::to_owned),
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
                // Verbatim English wait sentences from `runtime/fleet-protocol/lifecycle/wait.ts`.
                let start_s = CONSOLE_START_TIMEOUT_MS / 1_000;
                let esc_s = EXTERNAL_ESCALATION_MS / 1_000;
                let (w_title, w_detail) = match wait {
                    LifecycleWait::OwnerStarting => (
                        if ko { "Console 시작 중" } else { "Starting Console" },
                        format!("The Fleet Console holding the Console lock is still starting. It is not signalled while it starts; this waits up to {start_s}s for it to finish."),
                    ),
                    LifecycleWait::SpawnedStarting => (
                        if ko { "Console 시작 중" } else { "Starting Console" },
                        format!("Fleet Console is starting. This waits up to {start_s}s for it to answer."),
                    ),
                    LifecycleWait::OwnerStopping => (
                        if ko { "Console 종료를 기다리는 중" } else { "Waiting for Console to shut down" },
                        format!("The previous Fleet Console closed its listener and is still shutting down. Nothing starts beside it; this waits up to {esc_s}s for it to release the Console lock."),
                    ),
                    LifecycleWait::StopLadder => (
                        if ko { "Console 종료를 기다리는 중" } else { "Waiting for Console to shut down" },
                        format!("Waiting up to {esc_s}s for Fleet Console to finish shutting down."),
                    ),
                };
                (
                    "busy",
                    w_title.into(),
                    Some(w_detail),
                    None,
                    Some(json!("indeterminate")),
                    false,
                )
            }
        };

        let mut snap = json!({
            "platform": entry_platform_tag(),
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
        // Matches Electron `main.ts`: quit farewell follows the OS language (`entryLanguage`),
        // not the in-app screen locale.
        let os_locale = detect_os_locale();
        let lang = entry_lang_for_locale(&os_locale);
        let title = if lang == "ko" {
            "Fleet 종료 중…"
        } else {
            "Quitting Fleet…"
        };
        let mut snap = json!({
            "platform": entry_platform_tag(),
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

fn entry_platform_tag() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win32"
    } else {
        "linux"
    }
}

fn serialize_js_value(value: &Value) -> String {
    value
        .to_string()
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('&', "\\u0026")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029")
}

fn snapshot_script(snapshot: &Value) -> String {
    ENTRY_RENDERER_JS.replace("__ENTRY_SNAPSHOT__", &serialize_js_value(snapshot))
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
