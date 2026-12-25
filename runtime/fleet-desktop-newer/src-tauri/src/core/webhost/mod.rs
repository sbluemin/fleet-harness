//! Owns every Fleet document's webview: streaming `fleet-desktop` scheme, bridge messages, shim script.
//! Tauri's own IPC gets no capability, and its uri_scheme API is not used because it answers in one piece.
//! `macos.rs` and `windows.rs` hold what differs; owners only see this file.

use std::{collections::HashMap, path::PathBuf, sync::{Arc, OnceLock}};

use bytes::Bytes;
use tauri::{webview::NewWindowResponse, AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use super::{bridge::{Bridge, Caller}, hub::{Fact, Hub}, log::Logger, types::Role};

#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;

pub use platform::AppReply;
#[cfg(target_os = "macos")]
pub use platform::{switch_off, HARDWARE_DRAWING};

pub fn software_rendering(packaged: bool) -> bool {
    !packaged && std::env::var("FLEET_E2E_DESKTOP_SOFTWARE_RENDERING").as_deref() == Ok("1")
}

pub const APP_ORIGIN: &str = "fleet-desktop://app";
const SCHEME: &str = "fleet-desktop";
const BLANK: &str = "fleet-desktop://app/__fleet/blank";

/// One request a Fleet document made to `fleet-desktop://app`. Header names are lower case.
/// `is_document` tells a navigation from a fetch (WebKit does not send Sec-Fetch-*).
pub struct AppRequest {
    pub caller: Caller,
    pub method: String,
    pub url: String,
    pub headers: HashMap<String, String>,
    pub body: Bytes,
    pub is_document: bool,
}

/// Implemented by connect (app_scheme.rs).
pub trait SchemeHandler: Send + Sync {
    fn handle(&self, request: AppRequest, reply: AppReply);
}

/// Implemented by connect (download.rs). Main thread.
pub trait DownloadHandler: Send + Sync {
    /// False cancels. Otherwise the webview writes to `destination`, which must not exist yet: hand out a temporary neighbour
    /// of the chosen file so a failed download never costs the person the file it would have replaced.
    fn decide(&self, caller: &Caller, url: &tauri::Url, destination: &mut PathBuf) -> bool;
    /// `success` false: remove the temporary file and leave the chosen one as it was.
    fn finished(&self, caller: &Caller, url: &tauri::Url, success: bool);
    /// A link to our own scheme that the webview will not download itself (WebView2). `name` is the link's `download` attribute.
    fn start(&self, _caller: &Caller, _url: &tauri::Url, _name: Option<String>) {}
}

struct Shared {
    app: AppHandle,
    bridge: Arc<Bridge>,
    scheme: OnceLock<Arc<dyn SchemeHandler>>,
    download: OnceLock<Arc<dyn DownloadHandler>>,
    log: Logger,
    /// Where a webview engine that needs a profile folder keeps it.
    #[allow(dead_code)]
    profile: PathBuf,
    /// Test builds only, FLEET_E2E_DESKTOP_SOFTWARE_RENDERING=1: WebKit draws nothing but the background in a Parallels macOS
    /// guest (Safari included) unless its hardware paths are off.
    #[allow(dead_code)]
    software_rendering: bool,
}

impl Shared {
    /// Answers core's own addresses and the requests nobody may make; the rest goes to connect.
    fn dispatch(&self, request: AppRequest, reply: AppReply) {
        // A sandboxed frame sends Origin: null. Only the document itself may use this scheme.
        if request.headers.get("origin").is_some_and(|origin| origin != APP_ORIGIN) {
            reply.head(403, vec![]);
            return reply.finish();
        }
        let own = if request.url == format!("{APP_ORIGIN}/__fleet/bootstrap") {
            Some(("application/json", Bytes::from(self.bridge.bootstrap(&request.caller).to_string())))
        } else if request.url == BLANK {
            Some(("text/html; charset=utf-8", Bytes::from_static(b"<!doctype html><title></title>")))
        } else {
            None
        };
        if let Some((kind, body)) = own {
            reply.head(200, vec![("Content-Type".into(), kind.into()), ("Cache-Control".into(), "no-store".into()), ("Content-Security-Policy".into(), "default-src 'none'".into())]);
            tauri::async_runtime::spawn(async move { reply.chunk(body).await; reply.finish(); });
            return;
        }
        match self.scheme.get() {
            Some(handler) => handler.handle(request, reply),
            None => { reply.head(503, vec![]); reply.finish() }
        }
    }
}

pub struct WebHost { shared: Arc<Shared>, platform: platform::Host }

impl WebHost {
    pub fn new(app: AppHandle, bridge: Arc<Bridge>, log: Logger, env: &super::env::DesktopEnv) -> Arc<Self> {
        let software_rendering = software_rendering(env.packaged);
        let target = app.clone();
        bridge.set_deliver(Box::new(move |label, envelope| platform::deliver(&target, label, envelope)));
        let shared = Arc::new(Shared { app, bridge, scheme: OnceLock::new(), download: OnceLock::new(), log, profile: env.user_data.join("webview"), software_rendering });
        Arc::new(Self { shared, platform: platform::Host::default() })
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
        let window = self.shared.app.get_webview_window(label).ok_or("no such window")?;
        Ok(window.navigate(format!("{APP_ORIGIN}/{}", role.document()).parse()?)?)
    }

    fn window_at<'a>(&'a self, url: String, label: &str, role: Role, hub: Arc<Hub>, shim: &str) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
        self.shared.bridge.attach(label, role);
        let caller = Caller { label: label.into(), role };
        let log = self.shared.log.clone();
        let (shared, saver) = (self.shared.clone(), caller.clone());
        let opening = platform::Opening::new(self.shared.clone(), caller, url);
        let builder = WebviewWindowBuilder::new(&self.shared.app, label, opening.first_url())
            .initialization_script(shim)
            .disable_drag_drop_handler()
            .on_navigation(move |url| {
                if platform::is_first_url(url) { return true }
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
            .on_new_window(|_, _| NewWindowResponse::Deny);
        let owner = label.to_owned();
        let builder = builder.on_page_load(move |window, payload| {
            if !matches!(payload.event(), tauri::webview::PageLoadEvent::Started) { return }
            hub.announce(Fact::DocumentGone(owner.clone()));
            opening.page_started(&window);
        });
        self.platform.prepare(builder, &self.shared, label, role)
    }

    pub fn closed(&self, label: &str) { self.shared.bridge.detach(label); }
}

fn external(url: &str) -> WebviewUrl { WebviewUrl::CustomProtocol(url.parse().expect("document url")) }
