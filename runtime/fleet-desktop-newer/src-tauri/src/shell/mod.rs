//! Owner: 네이티브 셸 개발. App lifecycle, main window, menus, dialogs, veils, managed Node/Console.

pub mod bridge;
pub mod dialogs;
pub mod environment;
pub mod lifecycle;
pub mod managed;
pub mod managed_ops;
pub mod menu;
pub mod single_instance;
pub mod state;
pub mod supervisor;
pub mod tray;
pub mod veil;
pub mod window;

use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, OnceLock,
    },
    time::Duration,
};

use parking_lot::Mutex;
use serde_json::Value;

use crate::core::{
    ctx::Ctx,
    env::DesktopEnv,
    hub::Fact,
    log::Logger,
    ports::{self, Dialogs, Lifecycle, MainWindow, ManagedConsoles, ShellState},
    types::{Appearance, ManagedConnection, RemoteApprovalPrompt},
    BoxFuture, Result,
};
use self::{
    lifecycle::{LifecycleWait, LIFECYCLE_WAIT_NOTICE_MS},
    managed::ManagedManager,
    managed_ops::ManagedOps,
    state::DesktopStateStore,
    supervisor::{origin_from_endpoint, SidecarSupervisor},
    tray::TrayController,
    veil::{EntryState, VeilController, SIGNAL_READY_TIMEOUT_MS},
    window::WindowController,
};

static ACTIVE_BASE: OnceLock<Arc<Base>> = OnceLock::new();

/// Built before every other module. Implements Dialogs, ManagedConsoles, ShellState, MainWindow and Lifecycle.
pub struct Base {
    ctx: Ctx,
    owner_id: String,
    state: Arc<DesktopStateStore>,
    window_ctrl: Arc<WindowController>,
    veil: Arc<VeilController>,
    managed: Arc<ManagedManager>,
    managed_ops: Arc<ManagedOps>,
    tray: Arc<TrayController>,
    deps: OnceLock<Deps>,
    quit_started: AtomicBool,
    quit_finished: AtomicBool,
}

pub struct Deps {
    pub connections: Arc<dyn ports::Connections>,
    pub agents: Arc<dyn ports::Agents>,
    pub updates: Arc<dyn ports::Updates>,
    pub companion: Arc<dyn ports::Companion>,
}

/// False: another instance with the same user data runs and was told to show itself.
pub fn acquire_single_instance(env: &DesktopEnv, log: &Logger) -> bool {
    single_instance::acquire(env, log)
}

pub fn base(ctx: &Ctx) -> Result<Arc<Base>> {
    let state = Arc::new(DesktopStateStore::new(&ctx.env.user_data));
    let window_ctrl = WindowController::new(ctx.clone(), state.clone());
    let veil = VeilController::new(ctx.clone(), state.clone(), window_ctrl.clone());
    let tray = TrayController::new();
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
    if !service_version.is_empty() {
        veil.set_console_version(Some(service_version.clone()));
    }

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
    let managed = ManagedManager::new(
        supervisor,
        ctx.hub.clone(),
        ctx.bridge.clone(),
        ctx.log.clone(),
    );
    let managed_ops = ManagedOps::new(ctx.clone(), managed.clone());
    let ops_for_sync = managed_ops.clone();
    managed.set_on_sync(Arc::new(move || {
        let ops = ops_for_sync.clone();
        tauri::async_runtime::spawn(async move {
            let _ = ops.refresh_and_emit_home_details().await;
        });
    }));
    let base = Arc::new(Base {
        ctx: ctx.clone(),
        owner_id,
        state,
        window_ctrl,
        veil,
        managed,
        managed_ops,
        tray,
        deps: OnceLock::new(),
        quit_started: AtomicBool::new(false),
        quit_finished: AtomicBool::new(false),
    });
    let _ = ACTIVE_BASE.set(base.clone());
    Ok(base)
}

/// Opens the window under the entry veil, brings the home Console up, dismisses the veil on `shell.signalReady`.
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

    let connections_for_links = deps.connections.clone();
    let _ = base.deps.set(deps);

    bridge::register_bootstrap_sections(
        ctx,
        base.state.clone(),
        base.window_ctrl.clone(),
        base.managed.clone(),
        base.managed_ops.clone(),
    );
    bridge::register_window_and_shell_handlers(
        ctx,
        base.state.clone(),
        base.window_ctrl.clone(),
        base.veil.clone(),
    );
    managed_ops::register_managed_bridge_handlers(ctx, base.managed_ops.clone());
    managed_ops::install_wake_observer(ctx);

    // Install Dock icon, native application menu, tray icon, and menu event handler.
    tray::apply_dock_icon(ctx);
    let base_menu_events = base.clone();
    ctx.app.on_menu_event(move |_app, event| {
        menu::handle_menu_event(&base_menu_events, &event);
    });
    refresh_native_menus(&base);
    if let Err(err) = install_tray(&base) {
        ctx.log.error(format!("tray icon setup failed: {err}"));
    }
    spawn_menu_refresh_listener(base.clone());
    install_termination_signal_handlers(base.clone());

    let wc_activate = base.window_ctrl.clone();
    single_instance::attach_handlers(
        Arc::new(move || wc_activate.show_main_window()),
        Arc::new(move |link| connections_for_links.external_link(link)),
    );

    let shim = std::fs::read_to_string(ctx.env.resources.join("shim.js"))?;
    let _window = base.window_ctrl.create_main_window(&shim)?;

    // Mount startup entry veil before revealing the window (A6, F1-F5), then launch Console and hand off.
    let base_boot = base.clone();
    tauri::async_runtime::spawn(async move {
        let initial_state = if base_boot.ctx.env.packaged {
            EntryState::Checking
        } else {
            EntryState::Dev
        };
        base_boot.veil.mount_startup_veil(initial_state).await;
        base_boot.window_ctrl.show_initial_entry_window();

        if !base_boot.ctx.env.packaged {
            let (wait_reporter, cancel_wait) = create_wait_notice_reporter(base_boot.veil.clone());
            let started = base_boot
                .managed
                .supervisor()
                .start_or_adopt(Some(wait_reporter), None)
                .await;
            cancel_wait();

            match started {
                Ok(url) => {
                    let origin = origin_from_endpoint(&url).unwrap_or(url);
                    base_boot.ctx.log.info(format!("home console ready at {origin}"));
                    base_boot.managed.set_home_origin(Some(origin), Some("boot"));
                    base_boot.managed.sync_now().await;
                    let _ = base_boot.managed_ops.refresh_and_emit_home_details().await;
                    base_boot.managed.start_observation_loop();
                }
                Err(err) => {
                    base_boot
                        .ctx
                        .log
                        .error(format!("home console start_or_adopt failed: {err}"));
                }
            }
            // Open the real screen document only after home_ready and managed sync are settled
            // (so synchronous bootstrap sees home connection and managed.targets = ["home"]),
            // and even on Console failure never leave the window stuck on /__fleet/blank.
            base_boot.veil.reset_signal_ready();
            if let Err(err) = base_boot.window_ctrl.open_main_document() {
                base_boot
                    .ctx
                    .log
                    .error(format!("open main document failed: {err}"));
            }
            let _ = base_boot
                .veil
                .wait_for_signal_ready(SIGNAL_READY_TIMEOUT_MS)
                .await;
            base_boot.veil.handoff_and_dismiss().await;
            refresh_native_menus_on_main(base_boot.clone());
        }
    });

    Ok(())
}

fn install_tray(base: &Arc<Base>) -> Result<()> {
    let locale = base.state.locale();
    let ready = base.window_ctrl.console_ready();
    let (comp, upd) = read_menu_deps(base);
    base.tray.install(base, &locale, ready, &comp, upd.as_ref())
}

pub fn refresh_native_menus(base: &Arc<Base>) {
    let locale = base.state.locale();
    let ready = base.window_ctrl.console_ready();
    let (comp, upd) = read_menu_deps(base);
    if let Err(err) = menu::install_app_menu(&base.ctx, &locale, ready, &comp, upd.as_ref()) {
        base.ctx.log.error(format!("menu install failed: {err}"));
    }
    base.tray
        .refresh_menu(base, &locale, ready, &comp, upd.as_ref());
}

fn refresh_native_menus_on_main(base: Arc<Base>) {
    #[cfg(target_os = "macos")]
    {
        dispatch2::DispatchQueue::main().exec_async(move || {
            refresh_native_menus(&base);
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        refresh_native_menus(&base);
    }
}

fn read_menu_deps(base: &Base) -> (Value, Option<Value>) {
    match base.deps.get() {
        Some(deps) => (deps.companion.menu_state(), deps.updates.state()),
        None => (serde_json::json!({ "enabled": false }), None),
    }
}

fn spawn_menu_refresh_listener(base: Arc<Base>) {
    let mut rx = base.ctx.hub.follow();
    tauri::async_runtime::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(Fact::LocaleChanged(_) | Fact::CompanionChanged | Fact::UpdateChanged) => {
                    refresh_native_menus_on_main(base.clone());
                }
                Ok(Fact::Quitting) => break,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    refresh_native_menus_on_main(base.clone());
                }
                _ => {}
            }
        }
    });
}

/// Handles POSIX SIGTERM, SIGINT, and SIGHUP via the same graceful quit flow as Cmd+Q
/// (matching Electron's before-quit path; SIGKILL remains uncatchable so Console adoption works).
fn install_termination_signal_handlers(base: Arc<Base>) {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        tauri::async_runtime::spawn(async move {
            let Ok(mut sigterm) = signal(SignalKind::terminate()) else {
                base.ctx.log.error("failed to install SIGTERM handler");
                return;
            };
            let Ok(mut sigint) = signal(SignalKind::interrupt()) else {
                base.ctx.log.error("failed to install SIGINT handler");
                return;
            };
            let Ok(mut sighup) = signal(SignalKind::hangup()) else {
                base.ctx.log.error("failed to install SIGHUP handler");
                return;
            };
            let name = tokio::select! {
                _ = sigterm.recv() => "SIGTERM",
                _ = sigint.recv() => "SIGINT",
                _ = sighup.recv() => "SIGHUP",
            };
            base.ctx
                .log
                .info(format!("received {name}; starting graceful quit"));
            begin_graceful_quit(base.clone(), base.ctx.app.clone());
        });
    }
}

pub fn on_run_event(app: &tauri::AppHandle, event: tauri::RunEvent) {
    match event {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => {
            if let Some(base) = ACTIVE_BASE.get() {
                if !base.window_ctrl.is_quitting() {
                    base.window_ctrl.show_main_window();
                }
            }
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Opened { urls } => {
            for url in urls {
                single_instance::receive_access_link(url.as_str());
            }
        }
        // Covers Cmd+Q, Dock Quit, AppleScript Quit, macOS Logout, and System Shutdown
        // (all route through NSApplicationDelegate::applicationShouldTerminate:).
        tauri::RunEvent::ExitRequested { api, code, .. } => {
            if code.is_some() {
                return;
            }
            let Some(base) = ACTIVE_BASE.get() else {
                return;
            };
            if base.quit_finished.load(Ordering::SeqCst) {
                return;
            }
            api.prevent_exit();
            begin_graceful_quit(base.clone(), app.clone());
        }
        tauri::RunEvent::Exit => {
            single_instance::cleanup_socket();
        }
        _ => {}
    }
}

/// Runs the graceful Quit flow (farewell veil, Console stop, subsystem shutdown) then exits.
pub fn begin_graceful_quit(base: Arc<Base>, app: tauri::AppHandle) {
    if base.quit_started.swap(true, Ordering::SeqCst) {
        return;
    }
    base.ctx.log.info("starting graceful quit");
    base.window_ctrl.mark_quitting();
    base.ctx.hub.announce(Fact::Quitting);
    if let Some(win) = base.window_ctrl.main_window() {
        base.window_ctrl.flush_window_state(&win);
    }

    tauri::async_runtime::spawn(async move {
        let base_stop = base.clone();
        let _ = base
            .veil
            .run_quit_farewell(move || async move {
                base_stop.ctx.bridge.close();
                if let Some(deps) = base_stop.deps.get() {
                    deps.companion.shutdown().await;
                    deps.agents.shutdown().await;
                    deps.connections.shutdown().await;
                }
                base_stop.managed.stop_home().await;
                Ok(())
            })
            .await;
        single_instance::cleanup_socket();
        base.quit_finished.store(true, Ordering::SeqCst);
        base.ctx.log.info("graceful quit complete");
        app.exit(0);
    });
}

fn create_wait_notice_reporter(
    veil: Arc<VeilController>,
) -> (lifecycle::WaitReporter, impl FnOnce()) {
    let active = Arc::new(AtomicBool::new(true));
    let shown = Arc::new(AtomicBool::new(false));
    let current: Arc<Mutex<Option<LifecycleWait>>> = Arc::new(Mutex::new(None));
    let timer_armed = Arc::new(AtomicBool::new(false));

    let active_cb = active.clone();
    let shown_cb = shown.clone();
    let current_cb = current.clone();
    let timer_cb = timer_armed.clone();
    let veil_cb = veil.clone();

    let reporter: lifecycle::WaitReporter = Arc::new(move |wait| {
        if !active_cb.load(Ordering::SeqCst) {
            return;
        }
        *current_cb.lock() = Some(wait);
        if shown_cb.load(Ordering::SeqCst) {
            let v = veil_cb.clone();
            tauri::async_runtime::spawn(async move {
                v.push_entry_state(EntryState::Waiting(wait), None, None).await;
            });
            return;
        }
        if !timer_cb.swap(true, Ordering::SeqCst) {
            let active_t = active_cb.clone();
            let shown_t = shown_cb.clone();
            let current_t = current_cb.clone();
            let v = veil_cb.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(LIFECYCLE_WAIT_NOTICE_MS)).await;
                if !active_t.load(Ordering::SeqCst) {
                    return;
                }
                shown_t.store(true, Ordering::SeqCst);
                let w = *current_t.lock();
                if let Some(w) = w {
                    v.push_entry_state(EntryState::Waiting(w), None, None).await;
                }
            });
        }
    });

    let cancel = move || {
        active.store(false, Ordering::SeqCst);
    };
    (reporter, cancel)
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
    fn confirm_remote(&self, prompt: RemoteApprovalPrompt) -> BoxFuture<bool> {
        let locale = self.state.locale();
        let parent = self.window_ctrl.main_window();
        Box::pin(async move {
            let spec = dialogs::describe_remote_approval(&prompt, &locale);
            // Buttons are [Cancel, Connect]; index 1 is Connect.
            dialogs::show_alert(spec, parent).await == 1
        })
    }
}

impl ShellState for Base {
    fn locale(&self) -> String {
        self.state.locale()
    }

    fn appearance(&self) -> Option<Appearance> {
        self.state.appearance()
    }

    fn load_section(&self, name: &str) -> Option<Value> {
        self.state.load_section(name)
    }

    fn save_section(&self, name: &str, value: Value) -> Result<()> {
        self.state.save_section(name, value)
    }
}

impl MainWindow for Base {
    fn show(&self) -> BoxFuture<Result<()>> {
        let wc = self.window_ctrl.clone();
        Box::pin(async move {
            wc.show_main_window();
            Ok(())
        })
    }

    fn hide(&self) {
        self.window_ctrl.hide_main_window();
    }

    fn is_visible(&self) -> bool {
        self.window_ctrl.is_visible()
    }

    fn bounds(&self) -> Option<(f64, f64, f64, f64)> {
        self.window_ctrl.bounds_dip()
    }
}

impl Lifecycle for Base {
    fn prepare_restart(&self) -> BoxFuture<Result<()>> {
        let veil = self.veil.clone();
        let managed = self.managed.clone();
        let wc = self.window_ctrl.clone();
        let hub = self.ctx.hub.clone();
        let bridge = self.ctx.bridge.clone();
        let deps_cell = self.deps.get().map(|d| {
            (d.companion.clone(), d.agents.clone(), d.connections.clone())
        });
        Box::pin(async move {
            wc.mark_quitting();
            hub.announce(Fact::Quitting);
            let _ = veil
                .run_quit_farewell(move || async move {
                    bridge.close();
                    if let Some((companion, agents, connections)) = deps_cell {
                        companion.shutdown().await;
                        agents.shutdown().await;
                        connections.shutdown().await;
                    }
                    managed.stop_home().await;
                    Ok(())
                })
                .await;
            single_instance::cleanup_socket();
            Ok(())
        })
    }
}
