//! Test-only control socket: WKWebView has no CDP. Exists only in builds that are not packaged, and only when
//! FLEET_E2E_DESKTOP_CONTROL names an absolute socket path. One JSON line in, one JSON line out:
//! {"cmd":"list"} | {"cmd":"eval","label":"main","js":"return document.title"} | {"cmd":"snapshot","label":"main","path":"/abs/x.png"} | {"cmd":"terminate"}

use std::os::unix::fs::PermissionsExt;

use block2::RcBlock;
use objc2::{rc::Retained, runtime::AnyObject, AllocAnyThread, MainThreadMarker};
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage, NSWindow};
use objc2_foundation::*;
use objc2_web_kit::*;
use serde_json::{json, Value};
use tauri::Manager;
use tokio::{io::{AsyncBufReadExt, AsyncWriteExt, BufReader}, sync::mpsc};

use super::ctx::Ctx;

pub fn start(ctx: &Ctx) {
    let Some(path) = std::env::var_os("FLEET_E2E_DESKTOP_CONTROL").map(std::path::PathBuf::from).filter(|path| path.is_absolute()) else { return };
    if ctx.env.packaged { return }
    let ctx = ctx.clone();
    tauri::async_runtime::spawn(async move {
        let _ = std::fs::remove_file(&path);
        let Ok(listener) = tokio::net::UnixListener::bind(&path) else { ctx.log.error("e2e control socket could not be opened"); return };
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        ctx.log.info("e2e control socket is open");
        while let Ok((stream, _)) = listener.accept().await {
            let ctx = ctx.clone();
            tauri::async_runtime::spawn(async move {
                let (read, mut write) = stream.into_split();
                let mut lines = BufReader::new(read).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let answer = match serde_json::from_str::<Value>(&line) { Ok(command) => run(&ctx, command).await, Err(error) => json!({ "error": error.to_string() }) };
                    if write.write_all(format!("{answer}\n").as_bytes()).await.is_err() { break }
                }
            });
        }
    });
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
            let (eval, js, path) = (kind == "eval", text("js"), text("path"));
            let sent = window.with_webview(move |view| unsafe {
                let main = MainThreadMarker::new_unchecked();
                let web: &WKWebView = &*view.inner().cast();
                let _number = (*view.ns_window().cast::<NSWindow>()).windowNumber();
                if eval {
                    let done = RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
                        let _ = sender.send(match (value.as_ref(), error.as_ref()) {
                            (_, Some(error)) => json!({ "error": error.userInfo().objectForKey(ns_string!("WKJavaScriptExceptionMessage")).and_then(|text| text.downcast::<NSString>().ok()).map(|text| text.to_string()).unwrap_or_else(|| error.localizedDescription().to_string()) }),
                            (Some(value), None) => value.downcast_ref::<NSString>().map(|text| json!({ "value": serde_json::from_str::<Value>(&text.to_string()).unwrap_or(Value::Null) })).unwrap_or(json!({ "value": null })),
                            _ => json!({ "value": null }),
                        });
                    });
                    let body = NSString::from_str(&format!("return JSON.stringify((await (async () => {{ {js} }})()) ?? null)"));
                    web.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(&body, None, None, &WKContentWorld::pageWorld(main), Some(&done));
                } else {
                    let done = RcBlock::new(move |image: *mut NSImage, _error: *mut NSError| {
                        let written = image.as_ref().and_then(|image| image.TIFFRepresentation())
                            .and_then(|tiff| NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &tiff))
                            .and_then(|bitmap| { let options: Retained<NSDictionary<_, AnyObject>> = NSDictionary::new(); bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &options) })
                            .is_some_and(|png| png.writeToFile_atomically(&NSString::from_str(&path), true));
                        let _ = sender.send(json!({ "written": written }));
                    });
                    web.takeSnapshotWithConfiguration_completionHandler(None, &done);
                }
            });
            if let Err(error) = sent { return json!({ "error": error.to_string() }) }
            match tokio::time::timeout(std::time::Duration::from_secs(60), receiver.recv()).await { Ok(Some(value)) => value, _ => json!({ "error": "timed out" }) }
        }
        // The same call ⌘Q, the Dock's Quit and logout end in.
        Some("terminate") => {
            let sent = ctx.app.run_on_main_thread(|| {
                if let Some(main) = MainThreadMarker::new() { objc2_app_kit::NSApplication::sharedApplication(main).terminate(None) }
            });
            json!({ "sent": sent.is_ok() })
        }
        _ => json!({ "error": "unknown cmd" }),
    }
}
