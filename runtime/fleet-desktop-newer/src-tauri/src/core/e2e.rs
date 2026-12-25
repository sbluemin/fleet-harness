//! Test-only control socket: WKWebView has no CDP. Exists only in builds that are not packaged, and only when
//! FLEET_E2E_DESKTOP_CONTROL names an absolute socket path (macOS) or a full pipe name, \\.\pipe\name (Windows). One JSON line in, one JSON line out:
//! {"cmd":"list"} | {"cmd":"eval","label":"main","js":"return document.title"} | {"cmd":"snapshot","label":"main","path":"/abs/x.png"} | {"cmd":"terminate"}

use serde_json::{json, Value};
use tauri::Manager;
use tokio::{io::{AsyncBufReadExt, AsyncWriteExt, BufReader}, sync::mpsc};

use super::ctx::Ctx;

pub fn start(ctx: &Ctx) {
    let Some(address) = std::env::var_os("FLEET_E2E_DESKTOP_CONTROL").and_then(|value| value.into_string().ok()) else { return };
    if ctx.env.packaged { return }
    let ctx = ctx.clone();
    tauri::async_runtime::spawn(async move { if let Err(error) = listen(&ctx, &address).await { ctx.log.error(format!("e2e control stopped: {error}")); } });
}

#[cfg(unix)]
async fn listen(ctx: &Ctx, address: &str) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::remove_file(address);
    let listener = tokio::net::UnixListener::bind(address)?;
    std::fs::set_permissions(address, std::fs::Permissions::from_mode(0o600))?;
    ctx.log.info("e2e control socket is open");
    loop { let (stream, _) = listener.accept().await?; tauri::async_runtime::spawn(serve(ctx.clone(), stream)); }
}

#[cfg(windows)]
async fn listen(ctx: &Ctx, address: &str) -> std::io::Result<()> {
    use tokio::net::windows::named_pipe::ServerOptions;
    let open = |first| ServerOptions::new().first_pipe_instance(first).reject_remote_clients(true).create(address);
    let mut server = open(true)?;
    ctx.log.info("e2e control pipe is open");
    loop { server.connect().await?; let stream = std::mem::replace(&mut server, open(false)?); tauri::async_runtime::spawn(serve(ctx.clone(), stream)); }
}

async fn serve(ctx: Ctx, stream: impl tokio::io::AsyncRead + tokio::io::AsyncWrite) {
    let (read, mut write) = tokio::io::split(Box::pin(stream));
    let mut lines = BufReader::new(read).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let answer = match serde_json::from_str::<Value>(&line) { Ok(command) => run(&ctx, command).await, Err(error) => json!({ "error": error.to_string() }) };
        if write.write_all(format!("{answer}\n").as_bytes()).await.is_err() { break }
    }
}

async fn run(ctx: &Ctx, command: Value) -> Value {
    let text = |key: &str| command[key].as_str().unwrap_or_default().to_owned();
    match command["cmd"].as_str() {
        Some("list") => {
            let windows: Vec<Value> = ctx.app.webview_windows().iter().map(|(label, window)| json!({
                "label": label, "visible": window.is_visible().ok(), "focused": window.is_focused().ok(), "scale": window.scale_factor().ok(),
                "position": window.outer_position().ok(), "size": window.inner_size().ok(), "url": window.url().ok().map(|url| url.to_string()),
            })).collect();
            json!({ "windows": windows, "missingActions": ctx.bridge.missing() })
        }
        Some(kind @ ("eval" | "snapshot")) => {
            let Some(window) = ctx.app.get_webview_window(&text("label")) else { return json!({ "error": "no such label" }) };
            let (sender, mut receiver) = mpsc::unbounded_channel::<Value>();
            let sent = if kind == "eval" { evaluate(&window, text("js"), sender) } else { snapshot(&window, text("path"), sender) };
            if let Err(error) = sent { return json!({ "error": error.to_string() }) }
            match tokio::time::timeout(std::time::Duration::from_secs(60), receiver.recv()).await { Ok(Some(value)) => value, _ => json!({ "error": "timed out" }) }
        }
        // The same call the system's own Quit ends in.
        Some("terminate") => json!({ "sent": terminate(ctx) }),
        _ => json!({ "error": "unknown cmd" }),
    }
}

#[cfg(target_os = "macos")]
use macos::{evaluate, snapshot, terminate};
#[cfg(target_os = "macos")]
mod macos {
    use block2::RcBlock;
    use objc2::{rc::Retained, runtime::AnyObject, AllocAnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::*;
    use objc2_web_kit::*;
    use serde_json::{json, Value};
    use tokio::sync::mpsc::UnboundedSender;

    use super::Ctx;

    pub fn evaluate(window: &tauri::WebviewWindow, js: String, sender: UnboundedSender<Value>) -> tauri::Result<()> {
        window.with_webview(move |view| unsafe {
            let main = MainThreadMarker::new_unchecked();
            let web: &WKWebView = &*view.inner().cast();
            let done = RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
                let _ = sender.send(match (value.as_ref(), error.as_ref()) {
                    (_, Some(error)) => json!({ "error": error.userInfo().objectForKey(ns_string!("WKJavaScriptExceptionMessage")).and_then(|text| text.downcast::<NSString>().ok()).map(|text| text.to_string()).unwrap_or_else(|| error.localizedDescription().to_string()) }),
                    (Some(value), None) => value.downcast_ref::<NSString>().map(|text| json!({ "value": serde_json::from_str::<Value>(&text.to_string()).unwrap_or(Value::Null) })).unwrap_or(json!({ "value": null })),
                    _ => json!({ "value": null }),
                });
            });
            let body = NSString::from_str(&format!("return JSON.stringify((await (async () => {{ {js} }})()) ?? null)"));
            web.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(&body, None, None, &WKContentWorld::pageWorld(main), Some(&done));
        })
    }

    pub fn snapshot(window: &tauri::WebviewWindow, path: String, sender: UnboundedSender<Value>) -> tauri::Result<()> {
        window.with_webview(move |view| unsafe {
            let web: &WKWebView = &*view.inner().cast();
            let done = RcBlock::new(move |image: *mut NSImage, _error: *mut NSError| {
                let written = image.as_ref().and_then(|image| image.TIFFRepresentation())
                    .and_then(|tiff| NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &tiff))
                    .and_then(|bitmap| { let options: Retained<NSDictionary<_, AnyObject>> = NSDictionary::new(); bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &options) })
                    .is_some_and(|png| png.writeToFile_atomically(&NSString::from_str(&path), true));
                let _ = sender.send(json!({ "written": written }));
            });
            web.takeSnapshotWithConfiguration_completionHandler(None, &done);
        })
    }

    pub fn terminate(ctx: &Ctx) -> bool {
        ctx.app.run_on_main_thread(|| { if let Some(main) = MainThreadMarker::new() { NSApplication::sharedApplication(main).terminate(None) } }).is_ok()
    }
}

#[cfg(windows)]
use windows_impl::{evaluate, snapshot, terminate};
#[cfg(windows)]
mod windows_impl {
    use serde_json::{json, Value};
    use tauri::Manager;
    use tokio::sync::mpsc::UnboundedSender;
    use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, Microsoft::Web::WebView2::Win32::ICoreWebView2};
    use windows::core::HSTRING;

    use super::Ctx;

    fn protocol(window: &tauri::WebviewWindow, method: &'static str, parameters: Value, done: impl FnOnce(Option<Value>) + Send + 'static) -> tauri::Result<()> {
        window.with_webview(move |view| unsafe {
            let Ok(web): windows::core::Result<ICoreWebView2> = view.controller().CoreWebView2() else { return done(None) };
            let _ = web.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(parameters.to_string()),
                &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, answer| { done(serde_json::from_str(&answer).ok()); Ok(()) })));
        })
    }

    pub fn evaluate(window: &tauri::WebviewWindow, js: String, sender: UnboundedSender<Value>) -> tauri::Result<()> {
        let expression = format!("(async () => {{ {js} }})().then((value) => value ?? null)");
        protocol(window, "Runtime.evaluate", json!({ "expression": expression, "awaitPromise": true, "returnByValue": true, "userGesture": true }), move |answer| {
            let answer = answer.unwrap_or(Value::Null);
            let _ = sender.send(match answer.get("exceptionDetails") {
                Some(details) => json!({ "error": details["exception"]["description"].as_str().or(details["text"].as_str()).unwrap_or("evaluation failed") }),
                None => json!({ "value": answer["result"]["value"] }),
            });
        })
    }

    pub fn snapshot(window: &tauri::WebviewWindow, path: String, sender: UnboundedSender<Value>) -> tauri::Result<()> {
        protocol(window, "Page.captureScreenshot", json!({ "format": "png" }), move |answer| {
            use base64::Engine;
            let bytes = answer.and_then(|answer| base64::engine::general_purpose::STANDARD.decode(answer["data"].as_str()?).ok());
            let _ = sender.send(json!({ "written": bytes.is_some_and(|bytes| std::fs::write(path, bytes).is_ok()) }));
        })
    }

    /// What closing the session asks of a window. The shell answers WM_QUERYENDSESSION and the tray's Quit the same way.
    pub fn terminate(ctx: &Ctx) -> bool { ctx.app.get_webview_window("main").is_some() && { ctx.app.exit(0); true } }
}
