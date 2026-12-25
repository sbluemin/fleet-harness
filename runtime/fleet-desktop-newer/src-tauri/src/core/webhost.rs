//! Owns every Fleet document's WKWebView configuration: streaming `fleet-desktop` scheme, bridge message handler, shim script.
//! Tauri's own IPC gets no capability, and its uri_scheme API is not used because it cannot stream.

use std::{cell::RefCell, collections::HashMap, sync::{Arc, OnceLock}};

use block2::DynBlock;
use bytes::Bytes;
use objc2::{define_class, msg_send, rc::Retained, runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject}, AllocAnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, Message};
use objc2_foundation::*;
use objc2_web_kit::*;
use tauri::{webview::NewWindowResponse, AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use tokio_util::sync::CancellationToken;

use super::{bridge::{Bridge, Caller}, hub::Hub, log::Logger, types::Role};

pub const APP_ORIGIN: &str = "fleet-desktop://app";
const SCHEME: &str = "fleet-desktop";
const HANDLER: &str = "fleetDesktop";
const BLANK: &str = "fleet-desktop://app/__fleet/blank";
const MAX_CHUNK: usize = 256 * 1024;

/// One request a Fleet document made to `fleet-desktop://app`. Header names are lower case.
/// WebKit does not send Sec-Fetch-*; `is_document` tells a navigation from a fetch.
pub struct AppRequest {
    pub caller: Caller,
    pub method: String,
    pub url: String,
    pub headers: HashMap<String, String>,
    pub body: Bytes,
    pub is_document: bool,
}

/// Streams the answer. Any thread. Everything after `cancelled` fires is ignored.
pub struct AppReply {
    id: u64,
    pub cancelled: CancellationToken,
}

/// Implemented by connect (app_scheme.rs).
pub trait SchemeHandler: Send + Sync {
    fn handle(&self, request: AppRequest, reply: AppReply);
}

/// Implemented by connect (download.rs). Main thread.
pub trait DownloadHandler: Send + Sync {
    /// False cancels. Otherwise WebKit writes to `destination`, which must not exist yet: hand out a temporary neighbour of
    /// the chosen file so a failed download never costs the person the file it would have replaced.
    fn decide(&self, caller: &Caller, url: &tauri::Url, destination: &mut std::path::PathBuf) -> bool;
    /// `success` false: remove the temporary file and leave the chosen one as it was.
    fn finished(&self, caller: &Caller, url: &tauri::Url, success: bool);
}

struct Task { task: Retained<ProtocolObject<dyn WKURLSchemeTask>>, cancelled: CancellationToken }
thread_local! {
    static TASKS: RefCell<HashMap<u64, Task>> = RefCell::default();
    static NEXT: RefCell<u64> = const { RefCell::new(1) };
}

fn on_main<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> tokio::sync::oneshot::Receiver<T> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    dispatch2::DispatchQueue::main().exec_async(move || { let _ = sender.send(work()); });
    receiver
}
/// WebKit throws when a task is touched after it ended. A stop racing with a chunk must not abort the app.
fn touch(id: u64, last: bool, act: impl FnOnce(&ProtocolObject<dyn WKURLSchemeTask>)) -> bool {
    let task = TASKS.with(|tasks| if last { tasks.borrow_mut().remove(&id).map(|entry| entry.task) } else { tasks.borrow().get(&id).map(|entry| entry.task.clone()) });
    let Some(task) = task else { return false };
    let survived = objc2::exception::catch(std::panic::AssertUnwindSafe(|| act(&task))).is_ok();
    if !survived { TASKS.with(|tasks| { tasks.borrow_mut().remove(&id); }); }
    survived
}

impl AppReply {
    pub fn head(&self, status: u16, headers: Vec<(String, String)>) {
        let id = self.id;
        drop(on_main(move || touch(id, false, |task| unsafe {
            let Some(url) = task.request().URL() else { return };
            let fields = NSMutableDictionary::<NSString, NSString>::new();
            for (name, value) in &headers { fields.setObject_forKey(&NSString::from_str(value), ProtocolObject::from_ref(&*NSString::from_str(name))); }
            if let Some(response) = NSHTTPURLResponse::initWithURL_statusCode_HTTPVersion_headerFields(
                NSHTTPURLResponse::alloc(), &url, status as isize, Some(ns_string!("HTTP/1.1")), Some(&fields)) {
                task.didReceiveResponse(&response);
            }
        })));
    }
    /// Resolves once WebKit took the bytes, so a fast upstream is paced. False: the document is gone, stop.
    pub async fn chunk(&self, bytes: Bytes) -> bool {
        let id = self.id;
        for start in (0..bytes.len()).step_by(MAX_CHUNK) {
            let part = bytes.slice(start..bytes.len().min(start + MAX_CHUNK));
            if !on_main(move || touch(id, false, |task| unsafe { task.didReceiveData(&NSData::with_bytes(&part)) })).await.unwrap_or(false) { return false }
        }
        !self.cancelled.is_cancelled()
    }
    pub fn finish(self) { let id = self.id; drop(on_main(move || touch(id, true, |task| unsafe { task.didFinish() }))); }
    pub fn fail(self) {
        let id = self.id;
        drop(on_main(move || touch(id, true, |task| unsafe {
            task.didFailWithError(&NSError::errorWithDomain_code_userInfo(ns_string!("FleetDesktop"), -1, None));
        })));
    }
}

struct Shared { bridge: Arc<Bridge>, scheme: OnceLock<Arc<dyn SchemeHandler>>, download: OnceLock<Arc<dyn DownloadHandler>>, log: Logger }
struct Identity { shared: Arc<Shared>, caller: Caller }

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "FleetNewerSchemeHandler"]
    #[ivars = Identity]
    struct Scheme;
    unsafe impl NSObjectProtocol for Scheme {}
    unsafe impl WKURLSchemeHandler for Scheme {
        #[unsafe(method(webView:startURLSchemeTask:))]
        unsafe fn start(&self, _view: &WKWebView, task: &ProtocolObject<dyn WKURLSchemeTask>) { self.begin(task) }
        #[unsafe(method(webView:stopURLSchemeTask:))]
        unsafe fn stop(&self, _view: &WKWebView, task: &ProtocolObject<dyn WKURLSchemeTask>) {
            TASKS.with(|tasks| {
                let mut tasks = tasks.borrow_mut();
                let id = tasks.iter().find(|(_, entry)| std::ptr::addr_eq(&*entry.task, task)).map(|(id, _)| *id);
                if let Some(entry) = id.and_then(|id| tasks.remove(&id)) { entry.cancelled.cancel(); }
            });
        }
    }
);

impl Scheme {
    unsafe fn begin(&self, task: &ProtocolObject<dyn WKURLSchemeTask>) {
        let Identity { shared, caller } = self.ivars();
        let request = task.request();
        let url = request.URL().and_then(|url| url.absoluteString()).map(|text| text.to_string()).unwrap_or_default();
        let id = NEXT.with(|next| { let mut next = next.borrow_mut(); *next += 1; *next });
        let cancelled = CancellationToken::new();
        TASKS.with(|tasks| tasks.borrow_mut().insert(id, Task { task: Message::retain(task), cancelled: cancelled.clone() }));
        let reply = AppReply { id, cancelled };
        let mut headers = HashMap::new();
        if let Some(fields) = request.allHTTPHeaderFields() {
            for name in fields.allKeys() { if let Some(value) = fields.objectForKey(&name) { headers.insert(name.to_string().to_lowercase(), value.to_string()); } }
        }
        // A sandboxed frame sends Origin: null. Only the document itself may use this scheme.
        if headers.get("origin").is_some_and(|origin| origin != APP_ORIGIN) { reply.head(403, vec![]); reply.finish(); return }
        if url == format!("{APP_ORIGIN}/__fleet/bootstrap") {
            let body = Bytes::from(shared.bridge.bootstrap(caller).to_string());
            reply.head(200, vec![("Content-Type".into(), "application/json".into()), ("Cache-Control".into(), "no-store".into())]);
            tauri::async_runtime::spawn(async move { reply.chunk(body).await; reply.finish(); });
            return;
        }
        if url == BLANK {
            reply.head(200, vec![("Content-Type".into(), "text/html; charset=utf-8".into()), ("Content-Security-Policy".into(), "default-src 'none'".into())]);
            tauri::async_runtime::spawn(async move { reply.chunk(Bytes::from_static(b"<!doctype html><title></title>")).await; reply.finish(); });
            return;
        }
        let body = request.HTTPBody().map(|data| Bytes::from(data.to_vec())).unwrap_or_default();
        let is_document = headers.contains_key("upgrade-insecure-requests");
        let method = request.HTTPMethod().map(|method| method.to_string()).unwrap_or_else(|| "GET".into());
        match shared.scheme.get() {
            Some(handler) => handler.handle(AppRequest { caller: caller.clone(), method, url, headers, body, is_document }, reply),
            None => { reply.head(503, vec![]); reply.finish() }
        }
    }
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "FleetNewerBridgeHandler"]
    #[ivars = Identity]
    struct Messages;
    unsafe impl NSObjectProtocol for Messages {}
    unsafe impl WKScriptMessageHandlerWithReply for Messages {
        #[unsafe(method(userContentController:didReceiveScriptMessage:replyHandler:))]
        unsafe fn receive(&self, _controller: &WKUserContentController, message: &WKScriptMessage, reply: &DynBlock<dyn Fn(*mut AnyObject, *mut NSString)>) {
            let Identity { shared, caller } = self.ivars();
            let frame = message.frameInfo();
            let origin = frame.securityOrigin();
            let trusted = frame.isMainFrame() && origin.protocol().to_string() == SCHEME && origin.host().to_string() == "app" && origin.port() == 0;
            let text = message.body().downcast::<NSString>().ok().map(|text| text.to_string());
            let (Some(text), true) = (text, trusted) else {
                shared.log.info("bridge rejected: unauthorized_frame");
                reply.call((std::ptr::null_mut(), std::ptr::from_ref(ns_string!("bridge_rejected:unauthorized_frame")).cast_mut()));
                return;
            };
            let work = shared.bridge.call(caller.clone(), &text);
            let reply = MainOnly(reply.copy());
            tauri::async_runtime::spawn(async move {
                let answer = work.await;
                dispatch2::DispatchQueue::main().exec_async(move || {
                    let reply = reply; // moved whole, called on the main thread only
                    match answer {
                        Ok(value) => { let text = NSString::from_str(&value.to_string()); reply.0.call((Retained::as_ptr(&text).cast_mut().cast(), std::ptr::null_mut())) }
                        Err(error) => { let text = NSString::from_str(&error); reply.0.call((std::ptr::null_mut(), Retained::as_ptr(&text).cast_mut())) }
                    }
                });
            });
        }
    }
);
struct MainOnly<T>(T);
unsafe impl<T> Send for MainOnly<T> {}

pub struct WebHost { app: AppHandle, shared: Arc<Shared> }

impl WebHost {
    pub fn new(app: AppHandle, bridge: Arc<Bridge>, log: Logger) -> Arc<Self> {
        let target = app.clone();
        bridge.set_deliver(Box::new(move |label, envelope| {
            let (app, label) = (target.clone(), label.to_owned());
            // JSON is valid JavaScript apart from nothing since ES2019; the shim freezes this receiver.
            drop(on_main(move || { if let Some(view) = app.get_webview(&label) { let _ = view.eval(format!("__fleetDesktopDeliver({envelope})")); } }));
        }));
        Arc::new(Self { app, shared: Arc::new(Shared { bridge, scheme: OnceLock::new(), download: OnceLock::new(), log }) })
    }

    pub fn set_scheme_handler(&self, handler: Arc<dyn SchemeHandler>) { let _ = self.shared.scheme.set(handler); }

    pub fn set_download_handler(&self, handler: Arc<dyn DownloadHandler>) { let _ = self.shared.download.set(handler); }

    /// Start a window for one Fleet document. The owner adds size, chrome and level, then builds it on the main thread.
    /// Call `closed` when the window is destroyed.
    pub fn window<'a>(&'a self, label: &str, role: Role, hub: Arc<Hub>, shim: &str) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
        self.window_at(format!("{APP_ORIGIN}/{}", role.document()), label, role, hub, shim)
    }

    /// Same window with an empty page. The bootstrap is read once at document start, so a document that must see the home
    /// Console starts here and is opened with `open_document` when the Console is ready (Electron loads the screen then too).
    pub fn window_blank<'a>(&'a self, label: &str, role: Role, hub: Arc<Hub>, shim: &str) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
        self.window_at(BLANK.into(), label, role, hub, shim)
    }

    pub fn open_document(&self, label: &str, role: Role) -> super::Result<()> {
        let window = self.app.get_webview_window(label).ok_or("no such window")?;
        Ok(window.navigate(format!("{APP_ORIGIN}/{}", role.document()).parse()?)?)
    }

    fn window_at<'a>(&'a self, url: String, label: &str, role: Role, hub: Arc<Hub>, shim: &str) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
        self.shared.bridge.attach(label, role);
        let owner = label.to_owned();
        let log = self.shared.log.clone();
        let (shared, saver) = (self.shared.clone(), Caller { label: label.into(), role });
        // window-policy.ts: backgroundThrottling is false for the main window and the overlay, true for the chat window.
        let awake = role != Role::CompanionChat;
        let builder = WebviewWindowBuilder::new(&self.app, label, WebviewUrl::CustomProtocol(url.parse().expect("document url")))
            .with_webview_configuration(self.configuration(label, role))
            .initialization_script(shim)
            .disable_drag_drop_handler()
            .on_navigation(move |url| {
                let allowed = url.scheme() == SCHEME && url.host_str() == Some("app") && url.port().is_none() && !url.path().starts_with("/s/");
                if !allowed { log.info("blocked navigation outside the app document"); }
                allowed
            })
            // Without a handler wry cancels every download.
            .on_download(move |_, event| {
                let Some(handler) = shared.download.get() else { return false };
                match event {
                    tauri::webview::DownloadEvent::Requested { url, destination } => handler.decide(&saver, &url, destination),
                    tauri::webview::DownloadEvent::Finished { url, success, .. } => { handler.finished(&saver, &url, success); true }
                    _ => true,
                }
            })
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_page_load(move |window, payload| {
                if !matches!(payload.event(), tauri::webview::PageLoadEvent::Started) { return }
                hub.announce(super::hub::Fact::DocumentGone(owner.clone()));
                // The scheduling policy keeps timers running; a window covered by another one still counts as hidden and stops
                // drawing unless occlusion detection is off too.
                if awake {
                    let _ = window.with_webview(|view| unsafe {
                        let web: &WKWebView = &*view.inner().cast();
                        let selector = objc2::sel!(_setWindowOcclusionDetectionEnabled:);
                        if web.respondsToSelector(selector) { let _: () = msg_send![web, _setWindowOcclusionDetectionEnabled: false]; }
                    });
                }
            });
        if awake { builder.background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled) } else { builder }
    }

    pub fn closed(&self, label: &str) { self.shared.bridge.detach(label); }

    fn configuration(&self, label: &str, role: Role) -> Retained<WKWebViewConfiguration> {
        let main = MainThreadMarker::new().expect("webviews are created on the main thread");
        let identity = || Identity { shared: self.shared.clone(), caller: Caller { label: label.into(), role } };
        unsafe {
            let configuration = WKWebViewConfiguration::new(main);
            let scheme: Retained<Scheme> = msg_send![super(Scheme::alloc(main).set_ivars(identity())), init];
            configuration.setURLSchemeHandler_forURLScheme(Some(ProtocolObject::from_ref(&*scheme)), &NSString::from_str(SCHEME));
            let messages: Retained<Messages> = msg_send![super(Messages::alloc(main).set_ivars(identity())), init];
            configuration.userContentController().addScriptMessageHandlerWithReply_contentWorld_name(
                ProtocolObject::from_ref(&*messages), &WKContentWorld::pageWorld(main), &NSString::from_str(HANDLER));
            // WKWebView caps requestAnimationFrame near 60 Hz; the shipped Desktop follows the display (measured: 59.9 → 119.3 fps).
            let mut off = vec!["PreferPageRenderingUpdatesNear60FPSEnabled"];
            // backgroundThrottling: false. A closed main window still encodes remote viewing and feeds the companion.
            if role != Role::CompanionChat {
                off.extend(["HiddenPageDOMTimerThrottlingEnabled", "HiddenPageDOMTimerThrottlingAutoIncreases", "PageVisibilityBasedProcessSuppressionEnabled"]);
            }
            let features: Retained<NSArray<AnyObject>> = msg_send![objc2::class!(WKPreferences), _features];
            for feature in features.iter() {
                let key: Retained<NSString> = msg_send![&*feature, key];
                if off.contains(&key.to_string().as_str()) {
                    let _: () = msg_send![&*configuration.preferences(), _setEnabled: false, forFeature: &*feature];
                }
            }
            configuration
        }
    }
}
