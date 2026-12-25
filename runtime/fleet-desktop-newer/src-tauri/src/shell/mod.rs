//! Owner: 네이티브 셸 개발. App lifecycle, main window, menus, dialogs, veils, managed Node/Console.
use std::sync::Arc;
use crate::core::{ctx::Ctx, env::DesktopEnv, log::Logger, ports, Result};

/// Built before every other module. Implements Dialogs, ManagedConsoles, ShellState, MainWindow and Lifecycle.
pub struct Base;
pub struct Deps {
    pub connections: Arc<dyn ports::Connections>,
    pub agents: Arc<dyn ports::Agents>,
    pub updates: Arc<dyn ports::Updates>,
    pub companion: Arc<dyn ports::Companion>,
}

/// False: another instance with the same user data runs and was told to show itself.
pub fn acquire_single_instance(_env: &DesktopEnv, _log: &Logger) -> bool { true }
pub fn base(_ctx: &Ctx) -> Result<Arc<Base>> { Ok(Arc::new(Base)) }
/// Opens the window under the entry veil, brings the home Console up, dismisses the veil on `shell.signalReady`.
pub fn start(ctx: &Ctx, _base: Arc<Base>, _deps: Deps) -> Result<()> {
    // Stand-in: a bare main window without the veil, menus or a Console.
    let shim = std::fs::read_to_string(ctx.env.resources.join("shim.js"))?;
    ctx.host.window("main", crate::core::types::Role::Main, ctx.hub.clone(), &shim)
        .title("Fleet Console").inner_size(1440.0, 900.0).min_inner_size(900.0, 560.0)
        .title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true).focused(!ctx.env.start_inactive).build()?;
    Ok(())
}
pub fn on_run_event(_app: &tauri::AppHandle, _event: tauri::RunEvent) {}

mod placeholder {
    //! Replace with real implementations.
    use super::Base;
    use crate::core::{ports::*, types::*, BoxFuture, Result};
    use serde_json::Value;
    impl Dialogs for Base { fn confirm_remote(&self, _: RemoteApprovalPrompt) -> BoxFuture<bool> { Box::pin(async { false }) } }
    impl ManagedConsoles for Base {
        fn current(&self) -> Vec<ManagedConnection> { vec![] }
        fn prove(&self, _: String) -> BoxFuture<Option<ManagedConnection>> { Box::pin(async { None }) }
        fn home_origin(&self) -> Option<String> { None }
        fn resync(&self) -> BoxFuture<()> { Box::pin(async {}) }
    }
    impl ShellState for Base {
        fn locale(&self) -> String { "en".into() }
        fn appearance(&self) -> Option<Appearance> { None }
        fn load_section(&self, _: &str) -> Option<Value> { None }
        fn save_section(&self, _: &str, _: Value) -> Result<()> { Ok(()) }
    }
    impl MainWindow for Base {
        fn show(&self) -> BoxFuture<Result<()>> { Box::pin(async { Ok(()) }) }
        fn hide(&self) {}
        fn is_visible(&self) -> bool { false }
        fn bounds(&self) -> Option<(f64, f64, f64, f64)> { None }
    }
    impl Lifecycle for Base { fn prepare_restart(&self) -> BoxFuture<Result<()>> { Box::pin(async { Ok(()) }) } }
}
