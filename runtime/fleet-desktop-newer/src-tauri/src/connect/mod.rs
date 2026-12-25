//! Owner: 연결 중계 개발.
use std::{path::PathBuf, sync::Arc};
use crate::core::{ctx::Ctx, ports, webhost::{AppReply, AppRequest, SchemeHandler}, Result};

pub struct Deps { pub dialogs: Arc<dyn ports::Dialogs>, pub managed: Arc<dyn ports::ManagedConsoles>, pub state: Arc<dyn ports::ShellState> }
pub fn build(ctx: &Ctx, _deps: Deps) -> Result<Arc<dyn ports::Connections>> {
    ctx.host.set_scheme_handler(Arc::new(StaticOnly { root: ctx.env.resources.join("screen") }));
    Ok(Arc::new(crate::core::noop::Noop))
}

/// Stand-in: serves the bundled screen only. app_scheme.rs replaces it with the checks of fleet-desktop/src/app-scheme.ts.
struct StaticOnly { root: PathBuf }
impl SchemeHandler for StaticOnly {
    fn handle(&self, request: AppRequest, reply: AppReply) {
        let path = request.url.trim_start_matches("fleet-desktop://app/").split(['?', '#']).next().unwrap_or_default().to_owned();
        let path = if path.contains('.') && !path.contains("..") { path } else { "index.html".into() };
        let kind = match path.rsplit('.').next() { Some("html") => "text/html; charset=utf-8", Some("js") => "text/javascript", Some("css") => "text/css", Some("svg") => "image/svg+xml", Some("woff2") => "font/woff2", _ => "application/octet-stream" };
        let file = self.root.join(&path);
        tauri::async_runtime::spawn(async move {
            match tokio::fs::read(file).await {
                Ok(bytes) => { reply.head(200, vec![("Content-Type".into(), kind.into())]); reply.chunk(bytes.into()).await; }
                Err(_) => reply.head(404, vec![]),
            }
            reply.finish();
        });
    }
}
