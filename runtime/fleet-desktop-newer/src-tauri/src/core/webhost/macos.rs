//! WKWebView: `WKURLSchemeHandler` for the scheme, `WKScriptMessageHandlerWithReply` for the bridge.

use std::{cell::RefCell, collections::HashMap, sync::Arc};

use block2::DynBlock;
use bytes::Bytes;
use objc2::{define_class, msg_send, rc::Retained, runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject}, AllocAnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, Message};
use objc2_foundation::*;
use objc2_web_kit::*;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio_util::sync::CancellationToken;

use super::{super::bridge::Caller, AppRequest, Role, Shared, SCHEME};

const HANDLER: &str = "fleetDesktop";
const MAX_CHUNK: usize = 256 * 1024;

/// Streams the answer. Any thread. Everything after `cancelled` fires is ignored.
pub struct AppReply {
    id: u64,
    pub cancelled: CancellationToken,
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
        let body = request.HTTPBody().map(|data| Bytes::from(data.to_vec())).unwrap_or_default();
        let is_document = headers.contains_key("upgrade-insecure-requests");
        let method = request.HTTPMethod().map(|method| method.to_string()).unwrap_or_else(|| "GET".into());
        shared.dispatch(AppRequest { caller: caller.clone(), method, url, headers, body, is_document }, reply);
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

pub fn deliver(app: &AppHandle, label: &str, envelope: String) {
    let (app, label) = (app.clone(), label.to_owned());
    // JSON is valid JavaScript since ES2019; the shim freezes this receiver.
    drop(on_main(move || { if let Some(view) = app.get_webview(&label) { let _ = view.eval(format!("__fleetDesktopDeliver({envelope})")); } }));
}

pub fn is_first_url(_url: &tauri::Url) -> bool { false }

/// The first page load. WKWebView has its handlers from the configuration, so the document opens directly.
pub struct Opening { url: String, awake: bool }
impl Opening {
    pub fn new(_shared: Arc<Shared>, caller: Caller, url: String) -> Self { Self { url, awake: awake(caller.role) } }
    pub fn first_url(&self) -> WebviewUrl { super::external(&self.url) }
    pub fn page_started(&self, window: &WebviewWindow) {
        if !self.awake { return }
        // A window covered by another one still counts as occluded in WebKit and stops drawing unless occlusion
        // detection is off. Kept fixed (never toggled on hide/show); closed-window paint suppression happens in CSS.
        let _ = window.with_webview(|view| unsafe {
            let web: &WKWebView = &*view.inner().cast();
            let selector = objc2::sel!(_setWindowOcclusionDetectionEnabled:);
            if web.respondsToSelector(selector) { let _: () = msg_send![web, _setWindowOcclusionDetectionEnabled: false]; }
        });
    }
}

/// Reference Electron policy: main.ts sets `backgroundThrottling: true` (never toggled across hide/show),
/// window-policy.ts sets `false` for CompanionOverlay and `true` for CompanionChat.
/// Main and Overlay both disable occlusion detection and hidden DOM timer throttling so covered windows keep
/// drawing and a closed main window still runs timers, SSE/sockets, remote viewing, and companion feeds;
/// Main uses fixed `Throttle` while Overlay uses `Disabled` (`WKInactiveSchedulingPolicy::None`).
fn awake(role: Role) -> bool { role != Role::CompanionChat }

#[derive(Default)]
pub struct Host;
impl Host {
    pub fn prepare<'a>(&self, builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>, shared: &Arc<Shared>, label: &str, role: Role) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
        let builder = builder.with_webview_configuration(configuration(shared, label, role));
        match role {
            Role::Main => builder.background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Throttle),
            Role::CompanionOverlay => builder.background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled),
            Role::CompanionChat => builder,
        }
    }
}

fn configuration(shared: &Arc<Shared>, label: &str, role: Role) -> Retained<WKWebViewConfiguration> {
    let main = MainThreadMarker::new().expect("webviews are created on the main thread");
    let identity = || Identity { shared: shared.clone(), caller: Caller { label: label.into(), role } };
    unsafe {
        let configuration = WKWebViewConfiguration::new(main);
        let scheme: Retained<Scheme> = msg_send![super(Scheme::alloc(main).set_ivars(identity())), init];
        configuration.setURLSchemeHandler_forURLScheme(Some(ProtocolObject::from_ref(&*scheme)), &NSString::from_str(SCHEME));
        let messages: Retained<Messages> = msg_send![super(Messages::alloc(main).set_ivars(identity())), init];
        configuration.userContentController().addScriptMessageHandlerWithReply_contentWorld_name(
            ProtocolObject::from_ref(&*messages), &WKContentWorld::pageWorld(main), &NSString::from_str(HANDLER));
        // WKWebView caps requestAnimationFrame near 60 Hz; the shipped Desktop follows the display (measured: 59.9 → 119.3 fps).
        let mut off = vec!["PreferPageRenderingUpdatesNear60FPSEnabled"];
        // Keep hidden DOM timers unthrottled and prevent process suspension so a closed main window keeps
        // timers, SSE/sockets, remote viewing encoding, and companion feeds alive without slowing down.
        if awake(role) {
            off.extend(["HiddenPageDOMTimerThrottlingEnabled", "HiddenPageDOMTimerThrottlingAutoIncreases", "PageVisibilityBasedProcessSuppressionEnabled"]);
        }
        if shared.software_rendering {
            off.extend(HARDWARE_DRAWING);
        }
        switch_off(&configuration, &off);
        configuration
    }
}

/// Off in test runs on a VM whose WebKit cannot draw with the GPU.
pub const HARDWARE_DRAWING: [&str; 5] = ["AcceleratedDrawingEnabled", "CanvasUsesAcceleratedDrawing", "UseGPUProcessForDOMRenderingEnabled", "UseGPUProcessForCanvasRenderingEnabled", "UseGPUProcessForWebGLEnabled"];

pub unsafe fn switch_off(configuration: &WKWebViewConfiguration, keys: &[&str]) {
    let features: Retained<NSArray<AnyObject>> = msg_send![objc2::class!(WKPreferences), _features];
    for feature in features.iter() {
        let key: Retained<NSString> = msg_send![&*feature, key];
        if keys.contains(&key.to_string().as_str()) {
            let _: () = msg_send![&*configuration.preferences(), _setEnabled: false, forFeature: &*feature];
        }
    }
}
