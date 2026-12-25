//! WebView2: a custom scheme registered in our own environment, `WebResourceRequested` with an `IStream` body, and string
//! messages for the bridge (wry's own listener runs first and fails on objects, see shim/entry.ts).
//!
//! WebView2 hands a response to the page only when its body has ended (measured: the head of a 6 s event stream arrived
//! after 6 s). An event stream therefore answers at once with an empty body and `X-Fleet-Stream: <id>`, its bytes follow as
//! messages, and shim/entry.ts puts them back together as the `Response` the page asked for.

use std::{cell::RefCell, collections::HashMap, sync::{atomic::Ordering, mpsc, Arc, Mutex}};

use bytes::{Buf, Bytes};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio_util::sync::CancellationToken;
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{core::{implement, w, Interface, Ref, HRESULT, HSTRING, PCWSTR, PWSTR}, Win32::{Foundation::*, System::Com::*}};

use super::{super::bridge::Caller, AppRequest, Role, Shared, APP_ORIGIN, SCHEME};

const FIRST: &str = "about:blank";
/// Chunks waiting for WebView2. A full queue paces the upstream.
const QUEUE: usize = 8;
/// Largest piece of an event stream in one message, so encoding it never holds the UI thread for long.
const MAX_EVENT_BYTES: usize = 64 * 1024;

/// COM objects of the UI thread, carried through closures that run on it again.
struct Ui<T>(T);
unsafe impl<T> Send for Ui<T> {}
unsafe impl<T> Sync for Ui<T> {}
impl<T> Ui<T> { fn take(self) -> T { self.0 } }

type Piece = std::result::Result<Bytes, ()>;

struct Pending { environment: ICoreWebView2Environment, args: ICoreWebView2WebResourceRequestedEventArgs, deferral: ICoreWebView2Deferral, body: tokio::sync::mpsc::Receiver<Piece> }

/// Event streams in flight, so the page can end one. Removed when the reply is dropped.
static LIVE: Mutex<Option<HashMap<u64, (String, CancellationToken)>>> = Mutex::new(None);

fn cancel_live(label: &str, id: u64) {
    if let Some((_, token)) = LIVE.lock().unwrap().get_or_insert_default().get(&id).filter(|(owner, _)| owner == label) { token.cancel(); }
}

/// Streams the answer. Any thread. Everything after `cancelled` fires is ignored.
pub struct AppReply {
    app: AppHandle,
    label: String,
    /// Set once the head announced an event stream.
    live: std::sync::OnceLock<u64>,
    pending: Mutex<Option<Ui<Pending>>>,
    body: tokio::sync::mpsc::Sender<Piece>,
    pub cancelled: CancellationToken,
}

impl AppReply {
    pub fn head(&self, status: u16, headers: Vec<(String, String)>) {
        let Some(pending) = self.pending.lock().unwrap().take() else { return };
        let cancelled = self.cancelled.clone();
        let mut headers = headers;
        let events = headers.iter().any(|(name, value)| name.eq_ignore_ascii_case("content-type") && value.trim_start().to_ascii_lowercase().starts_with("text/event-stream"));
        if events {
            static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            LIVE.lock().unwrap().get_or_insert_default().insert(id, (self.label.clone(), cancelled.clone()));
            let _ = self.live.set(id);
            headers.push(("X-Fleet-Stream".into(), id.to_string()));
        }
        let _ = self.app.run_on_main_thread(move || unsafe {
            let Pending { environment, args, deferral, body } = pending.take();
            let reason = http::StatusCode::from_u16(status).ok().and_then(|status| status.canonical_reason()).unwrap_or("Status");
            let lines = headers.iter().filter(|(name, value)| !name.contains(['\r', '\n']) && !value.contains(['\r', '\n']))
                .map(|(name, value)| format!("{name}: {value}")).collect::<Vec<_>>().join("\r\n");
            let stream: Option<IStream> = if events { None } else if matches!(status, 204 | 205 | 304) { cancelled.cancel(); None } else {
                Some(Live { state: Mutex::new((body, Bytes::new())), cancelled: cancelled.clone() }.into())
            };
            let response = environment.CreateWebResourceResponse(stream.as_ref(), status.into(), &HSTRING::from(reason), &HSTRING::from(lines));
            if let Ok(response) = response { let _ = args.SetResponse(&response); } else { cancelled.cancel(); }
            let _ = deferral.Complete();
        });
    }
    /// Resolves once there is room for the bytes, so a fast upstream is paced. False: the document is gone, stop.
    pub async fn chunk(&self, bytes: Bytes) -> bool {
        if bytes.is_empty() { return !self.cancelled.is_cancelled() }
        if let Some(id) = self.live.get() {
            // One message at a time. tao empties its whole queue before it looks at window messages again, so a fast
            // stream that did not wait froze the window until it ended (measured: 27 s for 200 MiB).
            for start in (0..bytes.len()).step_by(MAX_EVENT_BYTES) {
                if self.cancelled.is_cancelled() { return false }
                let part = &bytes[start..bytes.len().min(start + MAX_EVENT_BYTES)];
                let (sender, posted) = tokio::sync::oneshot::channel();
                post_then(&self.app, &self.label, serde_json::json!({ "stream": id, "bytes": super::super::bridge::binary(part) }).to_string(), move || { let _ = sender.send(()); });
                let posted = tokio::select! { _ = self.cancelled.cancelled() => false, posted = posted => posted.is_ok() };
                if !posted { return false }
            }
            return true;
        }
        tokio::select! { _ = self.cancelled.cancelled() => false, sent = self.body.send(Ok(bytes)) => sent.is_ok() }
    }
    pub fn finish(self) { self.end_live("end"); }
    pub fn fail(self) {
        self.end_live("error");
        let _ = self.body.try_send(Err(()));
    }
    fn end_live(&self, how: &str) {
        if let Some(id) = self.live.get() { post(&self.app, &self.label, serde_json::json!({ "stream": id, how: true }).to_string()); }
    }
}
impl Drop for AppReply {
    fn drop(&mut self) {
        if let Some(id) = self.live.get() { LIVE.lock().unwrap().get_or_insert_default().remove(id); }
        // No head was sent: let WebView2 end the request instead of leaving it open.
        if let Some(pending) = self.pending.lock().unwrap().take() { let _ = self.app.run_on_main_thread(move || unsafe { let _ = pending.take().deferral.Complete(); }); }
    }
}

/// Response body WebView2 reads on its own thread: a read waits for the next chunk and returns what is there.
#[implement(IStream)]
struct Live { state: Mutex<(tokio::sync::mpsc::Receiver<Piece>, Bytes)>, cancelled: CancellationToken }
impl Drop for Live { fn drop(&mut self) { self.cancelled.cancel(); } }
impl ISequentialStream_Impl for Live_Impl {
    fn Read(&self, target: *mut core::ffi::c_void, size: u32, read: *mut u32) -> HRESULT {
        let mut state = self.state.lock().unwrap();
        let count = if state.1.is_empty() {
            match state.0.blocking_recv() {
                Some(Ok(bytes)) => { state.1 = bytes; None }
                Some(Err(())) => return E_FAIL,
                None => Some(0),
            }
        } else { None }.unwrap_or_else(|| state.1.len().min(size as usize));
        unsafe {
            std::ptr::copy_nonoverlapping(state.1.as_ptr(), target.cast::<u8>(), count);
            if !read.is_null() { *read = count as u32; }
        }
        state.1.advance(count);
        if count == 0 { S_FALSE } else { S_OK }
    }
    fn Write(&self, _: *const core::ffi::c_void, _: u32, _: *mut u32) -> HRESULT { E_NOTIMPL }
}
impl IStream_Impl for Live_Impl {
    fn Seek(&self, _: i64, _: STREAM_SEEK, _: *mut u64) -> windows::core::Result<()> { Err(E_NOTIMPL.into()) }
    fn SetSize(&self, _: u64) -> windows::core::Result<()> { Err(E_NOTIMPL.into()) }
    fn CopyTo(&self, _: Ref<IStream>, _: u64, _: *mut u64, _: *mut u64) -> windows::core::Result<()> { Err(E_NOTIMPL.into()) }
    fn Commit(&self, _: &STGC) -> windows::core::Result<()> { Ok(()) }
    fn Revert(&self) -> windows::core::Result<()> { Ok(()) }
    fn LockRegion(&self, _: u64, _: u64, _: &LOCKTYPE) -> windows::core::Result<()> { Err(E_NOTIMPL.into()) }
    fn UnlockRegion(&self, _: u64, _: u64, _: u32) -> windows::core::Result<()> { Err(E_NOTIMPL.into()) }
    fn Stat(&self, _: *mut STATSTG, _: &STATFLAG) -> windows::core::Result<()> { Err(E_NOTIMPL.into()) }
    fn Clone(&self) -> windows::core::Result<IStream> { Err(E_NOTIMPL.into()) }
}

thread_local! {
    /// One browser process for every Fleet document. UI thread only.
    static ENVIRONMENT: RefCell<Option<ICoreWebView2Environment>> = const { RefCell::new(None) };
}

fn environment(shared: &Shared) -> windows::core::Result<ICoreWebView2Environment> {
    if let Some(environment) = ENVIRONMENT.with(|slot| slot.borrow().clone()) { return Ok(environment) }
    let options = CoreWebView2EnvironmentOptions::default();
    let scheme = CoreWebView2CustomSchemeRegistration::new(SCHEME.into());
    let (sender, receiver) = mpsc::channel();
    unsafe {
        // The first window has not initialized COM yet. S_FALSE only says someone already did.
        let _ = windows::Win32::System::Ole::OleInitialize(None);
        scheme.set_treat_as_secure(true);
        scheme.set_has_authority_component(true);
        scheme.set_allowed_origins(vec![APP_ORIGIN.into()]);
        options.set_scheme_registrations(vec![Some(scheme.into())]);
        // window-policy.ts backgroundThrottling: false. The flags are per browser process, so the chat window keeps full rate too.
        options.set_additional_browser_arguments("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --autoplay-policy=document-user-activation-required".into());
        CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &HSTRING::from(shared.profile.as_os_str()), &ICoreWebView2EnvironmentOptions::from(options),
            &CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |status, environment| {
                let _ = sender.send(status.and_then(|()| environment.ok_or_else(|| E_POINTER.into())));
                Ok(())
            })))?;
    }
    let environment = webview2_com::wait_with_pump(receiver).map_err(|_| windows::core::Error::from(E_FAIL))??;
    ENVIRONMENT.with(|slot| *slot.borrow_mut() = Some(environment.clone()));
    Ok(environment)
}

fn text(read: impl FnOnce(*mut PWSTR) -> windows::core::Result<()>) -> String {
    let mut value = PWSTR::null();
    if read(&mut value).is_ok() && !value.is_null() { take_pwstr(value) } else { String::new() }
}

pub fn deliver(app: &AppHandle, label: &str, envelope: String) { post(app, label, format!("{{\"deliver\":{envelope}}}")) }

fn post(app: &AppHandle, label: &str, message: String) { post_then(app, label, message, || {}) }

/// `done` runs on the UI thread after WebView2 took the message, and is dropped when there is no document to take it.
fn post_then(app: &AppHandle, label: &str, message: String, done: impl FnOnce() + Send + 'static) {
    let Some(window) = app.get_webview_window(label) else { return };
    let _ = window.with_webview(move |view| unsafe {
        if let Ok(web) = view.controller().CoreWebView2() { let _ = web.PostWebMessageAsJson(&HSTRING::from(message)); done(); }
    });
}

pub fn is_first_url(url: &tauri::Url) -> bool { url.as_str() == FIRST }

/// Handlers can only be attached to an existing webview, so it starts empty and opens the document once they are in place.
/// wry raises no load event for the empty first page, so this waits for the window instead.
pub struct Opening;
impl Opening {
    pub fn new(shared: Arc<Shared>, caller: Caller, url: String) -> Self {
        tauri::async_runtime::spawn(async move {
            for _ in 0..600 {
                if let Some(window) = shared.app.get_webview_window(&caller.label) {
                    let _ = window.with_webview(move |view| {
                        let log = shared.log.clone();
                        let opened = unsafe { view.controller().CoreWebView2().and_then(|web| { attach(&web, view.environment(), shared, caller)?; web.Navigate(&HSTRING::from(url)) }) };
                        if let Err(error) = opened { log.error(format!("webview handlers could not be attached: {error}")); }
                    });
                    return;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
            shared.log.error("webview handlers could not be attached: the window never appeared");
        });
        Self
    }
    pub fn first_url(&self) -> WebviewUrl { super::external(FIRST) }
    pub fn page_started(&self, _window: &WebviewWindow) {}
}

#[derive(Default)]
pub struct Host;
impl Host {
    pub fn prepare<'a>(&self, builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>, shared: &Arc<Shared>, _label: &str, _role: Role) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
        match environment(shared) {
            Ok(environment) => builder.with_environment(environment),
            Err(error) => { shared.log.error(format!("WebView2 could not start: {error}")); builder }
        }
    }
}

unsafe fn attach(web: &ICoreWebView2, environment: ICoreWebView2Environment, shared: Arc<Shared>, caller: Caller) -> windows::core::Result<()> {
    let settings = web.Settings()?;
    settings.SetAreDefaultContextMenusEnabled(false)?;
    settings.SetAreDevToolsEnabled(cfg!(debug_assertions))?;
    // Ctrl+F, Ctrl+P, F5, F12 belong to the app; editing keys stay with the page.
    settings.cast::<ICoreWebView2Settings3>()?.SetAreBrowserAcceleratorKeysEnabled(false)?;
    let mut token = 0;

    web.cast::<ICoreWebView2_22>()?.AddWebResourceRequestedFilterWithRequestSourceKinds(
        w!("fleet-desktop://*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL, COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL)?;
    let (host, owner) = (shared.clone(), caller.clone());
    web.add_WebResourceRequested(&WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        let request = args.Request()?;
        let mut headers = HashMap::new();
        let iterator = request.Headers()?.GetIterator()?;
        loop {
            let mut more = Default::default();
            iterator.HasCurrentHeader(&mut more)?;
            if !more.as_bool() { break }
            let (mut name, mut value) = (PWSTR::null(), PWSTR::null());
            iterator.GetCurrentHeader(&mut name, &mut value)?;
            headers.insert(take_pwstr(name).to_lowercase(), take_pwstr(value));
            iterator.MoveNext(&mut more)?;
        }
        let mut body = Vec::new();
        if let Ok(content) = request.Content() {
            let mut buffer = vec![0u8; 64 * 1024];
            loop {
                let mut count = 0;
                let status = content.Read(buffer.as_mut_ptr().cast(), buffer.len() as u32, Some(&mut count));
                body.extend_from_slice(&buffer[..count as usize]);
                if count == 0 || status.is_err() { break }
            }
        }
        let is_document = headers.get("sec-fetch-mode").is_some_and(|mode| mode == "navigate");
        let (sender, receiver) = tokio::sync::mpsc::channel(QUEUE);
        let reply = AppReply {
            app: host.app.clone(),
            label: owner.label.clone(),
            live: std::sync::OnceLock::new(),
            pending: Mutex::new(Some(Ui(Pending { environment: environment.clone(), deferral: args.GetDeferral()?, args: args.clone(), body: receiver }))),
            body: sender,
            cancelled: CancellationToken::new(),
        };
        host.dispatch(AppRequest { caller: owner.clone(), method: text(|out| request.Method(out)), url: text(|out| request.Uri(out)), headers, body: body.into(), is_document }, reply);
        Ok(())
    })), &mut token)?;

    let (host, owner) = (shared.clone(), caller.clone());
    web.add_WebMessageReceived(&WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        // Only the top-level document raises this event; its address is checked all the same.
        let trusted = text(|out| args.Source(out)).starts_with(&format!("{APP_ORIGIN}/"));
        let Ok(serde_json::Value::Object(message)) = serde_json::from_str(&text(|out| args.TryGetWebMessageAsString(out))) else { return Ok(()) };
        if let (true, Some(id)) = (trusted, message.get("cancelStream").and_then(|id| id.as_u64())) { cancel_live(&owner.label, id); return Ok(()) }
        if let (true, Some(url)) = (trusted, message.get("download").and_then(|url| url.as_str())) {
            let name = message.get("name").and_then(|name| name.as_str()).filter(|name| !name.is_empty()).map(str::to_owned);
            if let (Ok(url), Some(handler)) = (tauri::Url::parse(url), host.download.get()) { handler.start(&owner, &url, name); }
            return Ok(());
        }
        let (Some(id), Some(call)) = (message.get("fleet").and_then(|id| id.as_u64()), message.get("call").and_then(|call| call.as_str())) else { return Ok(()) };
        let (app, label) = (host.app.clone(), owner.label.clone());
        if !trusted {
            host.log.info("bridge rejected: unauthorized_frame");
            post(&app, &label, serde_json::json!({ "reply": id, "error": "bridge_rejected:unauthorized_frame" }).to_string());
            return Ok(());
        }
        let work = host.bridge.call(owner.clone(), call);
        tauri::async_runtime::spawn(async move {
            post(&app, &label, match work.await {
                Ok(value) => serde_json::json!({ "reply": id, "value": value }),
                Err(error) => serde_json::json!({ "reply": id, "error": error }),
            }.to_string());
        });
        Ok(())
    })), &mut token)?;

    // Everything Electron denies is denied; the screen needs clipboard writes and the device font list only. A second download
    // without a click asks here too: refusing it blocks every later one, and each already passes connect's allowlist and save dialog.
    let host = shared.clone();
    web.add_PermissionRequested(&PermissionRequestedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
        args.PermissionKind(&mut kind)?;
        let allowed = matches!(kind, COREWEBVIEW2_PERMISSION_KIND_LOCAL_FONTS | COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS) && text(|out| args.Uri(out)).strip_prefix(APP_ORIGIN).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'));
        if !allowed { host.log.info(format!("webview permission denied kind={}", kind.0)); }
        args.SetState(if allowed { COREWEBVIEW2_PERMISSION_STATE_ALLOW } else { COREWEBVIEW2_PERMISSION_STATE_DENY })
    })), &mut token)?;

    let host = shared;
    web.add_ProcessFailed(&ProcessFailedEventHandler::create(Box::new(move |web, args| {
        let (Some(web), Some(args)) = (web, args) else { return Ok(()) };
        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
        args.ProcessFailedKind(&mut kind)?;
        host.log.error(format!("webview process failed kind={}", kind.0));
        if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED { web.Reload()?; }
        Ok(())
    })), &mut token)
}
