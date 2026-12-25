//! Owner: 네이티브 셸 개발. App lifecycle, main window, menus, dialogs, veils, managed Node/Console.

pub mod environment;
pub mod lifecycle;
pub mod managed;
pub mod supervisor;

use std::sync::{Arc, OnceLock};

use serde_json::Value;
use tauri::Manager;

use crate::core::{
    ctx::Ctx,
    env::DesktopEnv,
    log::Logger,
    ports::{self, Dialogs, Lifecycle, MainWindow, ManagedConsoles, ShellState},
    types::{Appearance, ManagedConnection, RemoteApprovalPrompt, Role},
    BoxFuture, Result,
};
use self::{
    managed::ManagedManager,
    supervisor::SidecarSupervisor,
};

static ACTIVE_BASE: OnceLock<Arc<Base>> = OnceLock::new();

/// Built before every other module. Implements Dialogs, ManagedConsoles, ShellState, MainWindow and Lifecycle.
pub struct Base {
    ctx: Ctx,
    owner_id: String,
    managed: Arc<ManagedManager>,
    deps: OnceLock<Deps>,
}

pub struct Deps {
    pub connections: Arc<dyn ports::Connections>,
    pub agents: Arc<dyn ports::Agents>,
    #[allow(dead_code)]
    pub updates: Arc<dyn ports::Updates>,
    pub companion: Arc<dyn ports::Companion>,
}

/// False: another instance with the same user data runs and was told to show itself.
pub fn acquire_single_instance(_env: &DesktopEnv, _log: &Logger) -> bool {
    true
}

pub fn base(ctx: &Ctx) -> Result<Arc<Base>> {
    let owner_id = environment::resolve_owner_id(&ctx.env.user_data)?;
    let app_version = ctx.app.package_info().version.to_string();
    let (fixed_runtime, service_root, service_version) = if ctx.env.packaged {
        let root = ctx.env.runtime_root.join("console").join("latest");
        let version = environment::read_installed_version(&root).unwrap_or_default();
        (None, root, version)
    } else {
        let rt = environment::resolve_dev_runtime()?;
        let root = rt.service_root.clone();
        let ver = rt.service_version.clone();
        (Some(rt), root, ver)
    };

    let service_env = environment::build_service_env(
        &ctx.env,
        &app_version,
        &service_root,
        &owner_id,
        &[],
        None,
    );
    let lock_file = ctx.env.console_dir.join("console.lock");
    let supervisor = Arc::new(SidecarSupervisor::new(
        lock_file,
        owner_id.clone(),
        service_version,
        service_env,
        fixed_runtime,
        ctx.env.packaged,
        ctx.log.clone(),
    ));
    let managed = ManagedManager::new(supervisor, ctx.hub.clone(), ctx.log.clone());
    let base = Arc::new(Base {
        ctx: ctx.clone(),
        owner_id,
        managed,
        deps: OnceLock::new(),
    });
    let _ = ACTIVE_BASE.set(base.clone());
    Ok(base)
}

/// Opens the window, brings the home Console up, and starts managed observation.
pub fn start(ctx: &Ctx, base: Arc<Base>, deps: Deps) -> Result<()> {
    let agent_env = deps.agents.console_environment();
    let app_version = ctx.app.package_info().version.to_string();
    let service_root = if ctx.env.packaged {
        ctx.env.runtime_root.join("console").join("latest")
    } else {
        environment::resolve_dev_runtime()?.service_root
    };
    let full_env = environment::build_service_env(
        &ctx.env,
        &app_version,
        &service_root,
        &base.owner_id,
        &agent_env,
        None,
    );
    base.managed.supervisor().set_service_env(full_env);
    base.managed.attach_connections(deps.connections.clone());
    let _ = base.deps.set(deps);

    let shim = std::fs::read_to_string(ctx.env.resources.join("shim.js"))?;
    ctx.host
        .window("main", Role::Main, ctx.hub.clone(), &shim)
        .title("Fleet Console")
        .inner_size(1440.0, 900.0)
        .min_inner_size(900.0, 560.0)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .focused(!ctx.env.start_inactive)
        .build()?;

    if !ctx.env.packaged {
        base.managed.start_dev_boot_and_poll();
    }
    Ok(())
}

pub fn on_run_event(_app: &tauri::AppHandle, event: tauri::RunEvent) {
    if let tauri::RunEvent::Exit = event {
        if let Some(base) = ACTIVE_BASE.get() {
            tauri::async_runtime::block_on(async {
                if let Some(deps) = base.deps.get() {
                    deps.connections.shutdown().await;
                    deps.agents.shutdown().await;
                    deps.companion.shutdown().await;
                }
                base.managed.stop_home().await;
            });
        }
    }
}

// ---------- Port implementations on Base ----------

impl ManagedConsoles for Base {
    fn current(&self) -> Vec<ManagedConnection> {
        self.managed.current()
    }

    fn prove(&self, origin: String) -> BoxFuture<Option<ManagedConnection>> {
        self.managed.prove(origin)
    }

    fn home_origin(&self) -> Option<String> {
        self.managed.home_origin()
    }

    fn resync(&self) -> BoxFuture<()> {
        let managed = self.managed.clone();
        Box::pin(async move {
            managed.sync_now().await;
        })
    }
}

impl Dialogs for Base {
    fn confirm_remote(&self, _prompt: RemoteApprovalPrompt) -> BoxFuture<bool> {
        Box::pin(async { false })
    }
}

impl ShellState for Base {
    fn locale(&self) -> String {
        "en".into()
    }

    fn appearance(&self) -> Option<Appearance> {
        None
    }

    fn load_section(&self, _name: &str) -> Option<Value> {
        None
    }

    fn save_section(&self, _name: &str, _value: Value) -> Result<()> {
        Ok(())
    }
}

impl MainWindow for Base {
    fn show(&self) -> BoxFuture<Result<()>> {
        let app = self.ctx.app.clone();
        let start_inactive = self.ctx.env.start_inactive;
        Box::pin(async move {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                if !start_inactive {
                    let _ = window.set_focus();
                }
            }
            Ok(())
        })
    }

    fn hide(&self) {
        if let Some(window) = self.ctx.app.get_webview_window("main") {
            let _ = window.hide();
        }
    }

    fn is_visible(&self) -> bool {
        self.ctx
            .app
            .get_webview_window("main")
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false)
    }

    fn bounds(&self) -> Option<(f64, f64, f64, f64)> {
        let window = self.ctx.app.get_webview_window("main")?;
        let scale = window.scale_factor().ok().filter(|&s| s > 0.0).unwrap_or(1.0);
        let pos = window.outer_position().ok()?;
        let size = window.outer_size().ok()?;
        Some((
            pos.x as f64 / scale,
            pos.y as f64 / scale,
            size.width as f64 / scale,
            size.height as f64 / scale,
        ))
    }
}

impl Lifecycle for Base {
    fn prepare_restart(&self) -> BoxFuture<Result<()>> {
        let managed = self.managed.clone();
        Box::pin(async move {
            managed.stop_home().await;
            Ok(())
        })
    }
}
