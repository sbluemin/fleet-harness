//! Owner: 네이티브 셸 개발. App lifecycle, main window, menus, dialogs, veils, managed Node/Console.

pub mod bridge;
pub mod dialogs;
#[cfg(target_os = "windows")]
pub mod dialogs_windows;
pub mod environment;
#[cfg(target_os = "windows")]
pub mod environment_windows;
pub mod lifecycle;
#[cfg(target_os = "windows")]
pub mod lifecycle_windows;
pub mod handover;
pub mod lock_recover;
pub mod managed;
pub mod managed_ops;
pub mod menu;
pub mod runtime;
pub mod single_instance;
#[cfg(target_os = "windows")]
pub mod single_instance_windows;
pub mod state;
pub mod supervisor;
pub mod terminate;
pub mod tray;
pub mod update_sync;
pub mod veil;
#[cfg(target_os = "windows")]
pub mod veil_windows;
pub mod window;
#[cfg(target_os = "windows")]
pub mod window_windows;
pub mod windows_startup;
pub mod wsl;

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, OnceLock,
    },
    time::Duration,
};

use parking_lot::Mutex;
use serde_json::{json, Value};

use crate::core::{
    bridge::To,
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
    lock_recover::LockRecoverResult,
    managed::ManagedManager,
    managed_ops::ManagedOps,
    runtime::{HomeContractCheck, RuntimePaths},
    state::DesktopStateStore,
    supervisor::{origin_from_endpoint, SidecarError, SidecarSupervisor, HOME_CONNECTION_KEY},
    tray::TrayController,
    update_sync::ManagedUpdateSync,
    veil::{EntryState, VeilController, SIGNAL_READY_TIMEOUT_MS},
    window::WindowController,
    wsl::{ManagedWslPort, WslConsoleManager},
};

static ACTIVE_BASE: OnceLock<Arc<Base>> = OnceLock::new();

/// Built before every other module. Implements Dialogs, ManagedConsoles, ShellState, MainWindow and Lifecycle.
pub struct Base {
    ctx: Ctx,
    owner_id: String,
    uses_managed_runtime: bool,
    state: Arc<DesktopStateStore>,
    window_ctrl: Arc<WindowController>,
    veil: Arc<VeilController>,
    wsl: Option<Arc<WslConsoleManager>>,
    managed: Arc<ManagedManager>,
    managed_ops: Arc<ManagedOps>,
    update_sync: Arc<ManagedUpdateSync>,
    tray: Arc<TrayController>,
    deps: OnceLock<Deps>,
    startup_id: Mutex<Option<String>>,
    choosing_startup: AtomicBool,
    skip_next_release_check: Arc<AtomicBool>,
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
    #[cfg(target_os = "windows")]
    window_windows::apply_app_user_model_id(ctx.env.packaged);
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
    } else if let Ok(rt) = environment::resolve_dev_runtime() {
        let root = rt.service_root.clone();
        let ver = rt.service_version.clone();
        (Some(rt), root, ver)
    } else {
        // Test bundles moved outside a worktree (with a `development` marker) have no worktree
        // `runtime/fleet-console/dist`; fall back to installing managed Node + Console under runtime_root.
        let root = ctx.env.runtime_root.join("console").join("latest");
        let version = environment::read_installed_version(&root).unwrap_or_default();
        ctx.log.info(format!(
            "worktree fleet-console dist unavailable; using managed runtime under {}",
            ctx.env.runtime_root.display()
        ));
        (None, root, version)
    };
    let uses_managed_runtime = fixed_runtime.is_none();
    if !service_version.is_empty() {
        veil.set_console_version(Some(service_version.clone()));
    }

    let service_env = environment::build_service_env(
        &ctx.env,
        uses_managed_runtime,
        &app_version,
        &service_root,
        &owner_id,
        &[],
        None,
    );
    let lock_file = ctx.env.console_lock.clone();
    let supervisor = Arc::new(SidecarSupervisor::new(
        lock_file,
        owner_id.clone(),
        service_version,
        service_env,
        fixed_runtime,
        uses_managed_runtime,
        ctx.log.clone(),
    ));
    let confirm_state = state.clone();
    let confirm_maintenance: wsl::MaintenanceConfirmer = Arc::new(move |label, offer| {
        let locale = confirm_state.locale();
        Box::pin(async move {
            let spec = dialogs::describe_wsl_maintenance_dialog(
                &label,
                offer.kind.as_str(),
                &offer.installed,
                &offer.target,
                &locale,
            );
            // Buttons are [Cancel, Update]; response 1 means Update. Like the shipped Desktop, this one and the
            // boot dialogs below have no parent window: no sheet on macOS, a title-bar icon on Windows.
            dialogs::show_alert(spec, None).await == 1
        })
    });
    let wsl = match WslConsoleManager::from_desktop_env(
        ctx.env.clone(),
        owner_id.clone(),
        app_version.clone(),
        Some(confirm_maintenance),
        None,
        ctx.log.clone(),
    ) {
        Ok(mgr) => mgr,
        Err(err) => {
            ctx.log
                .error(format!("WSL console manager initialization failed: {err}"));
            None
        }
    };

    let managed = ManagedManager::new(
        supervisor.clone(),
        wsl.clone(),
        ctx.hub.clone(),
        ctx.bridge.clone(),
        ctx.log.clone(),
    );
    let managed_ops = ManagedOps::new(
        ctx.clone(),
        managed.clone(),
        wsl.clone().map(ManagedWslPort::new),
    );
    let update_sync = ManagedUpdateSync::new(
        ctx.env.clone(),
        supervisor,
        wsl.clone(),
        ctx.log.clone(),
    );

    if let Some(ref wsl_mgr) = wsl {
        let m = managed.clone();
        let o = managed_ops.clone();
        wsl_mgr.set_on_change(Arc::new(move || {
            let m = m.clone();
            let o = o.clone();
            tauri::async_runtime::spawn(async move {
                m.sync_now().await;
                o.sync_managed_wsl(None).await;
            });
        }));
    }

    let ops_for_sync = managed_ops.clone();
    let upd_for_sync = update_sync.clone();
    let is_packaged = ctx.env.packaged;
    managed.set_on_sync(Arc::new(move |report| {
        let proven: Vec<ManagedConnection> = report
            .connections
            .iter()
            .filter(|c| !report.kept.contains(&c.key) && (c.key != HOME_CONNECTION_KEY || is_packaged))
            .cloned()
            .collect();
        let retained_wsl: Vec<ManagedConnection> = if report.wsl_lookup_failed {
            report
                .connections
                .iter()
                .filter(|c| wsl::is_wsl_connection_key(&c.key))
                .cloned()
                .collect()
        } else {
            Vec::new()
        };
        upd_for_sync.sync(&proven, &retained_wsl);
        let ops = ops_for_sync.clone();
        tauri::async_runtime::spawn(async move {
            let _ = ops.refresh_and_emit_home_details().await;
        });
    }));

    let managed_for_upd = managed.clone();
    let bridge_for_upd = ctx.bridge.clone();
    let hub_for_upd = ctx.hub.clone();
    let ops_for_upd = managed_ops.clone();
    let ops_for_upd_state = managed_ops.clone();
    update_sync.set_callbacks(
        Arc::new(move |key, next_origin| {
            if key == HOME_CONNECTION_KEY {
                managed_for_upd.set_home_origin(Some(next_origin), Some("update"));
                hub_for_upd.announce(Fact::WakeConnection {
                    reason: "online",
                    id: HOME_CONNECTION_KEY.to_string(),
                });
                bridge_for_upd.emit(
                    "connections.wake",
                    json!({ "reason": "online", "id": HOME_CONNECTION_KEY }),
                    To::Label("main"),
                );
                let m = managed_for_upd.clone();
                let o = ops_for_upd.clone();
                tauri::async_runtime::spawn(async move {
                    m.sync_now().await;
                    let _ = o.refresh_and_emit_home_details().await;
                });
            } else if let Some(wsl_key) = key.strip_prefix("wsl:") {
                let wsl_key = wsl_key.to_string();
                let m = managed_for_upd.clone();
                let o = ops_for_upd.clone();
                let hub = hub_for_upd.clone();
                let bridge = bridge_for_upd.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(base) = ACTIVE_BASE.get() {
                        if let Some(deps) = base.deps.get() {
                            if let Some(conn) = deps
                                .connections
                                .list()
                                .into_iter()
                                .find(|c| c.managed_key.as_deref() == Some(wsl_key.as_str()))
                            {
                                deps.connections.cancel(&conn.id);
                                o.sync_managed_wsl(None).await;
                                m.sync_now().await;
                                hub.announce(Fact::WakeConnection {
                                    reason: "online",
                                    id: conn.id.clone(),
                                });
                                bridge.emit(
                                    "connections.wake",
                                    json!({ "reason": "online", "id": conn.id }),
                                    To::Label("main"),
                                );
                                return;
                            }
                        }
                    }
                    o.sync_managed_wsl(None).await;
                    m.sync_now().await;
                });
            }
        }),
        Arc::new(move |updating, failed| {
            ops_for_upd_state.set_update_status(updating, failed);
            let o = ops_for_upd_state.clone();
            tauri::async_runtime::spawn(async move {
                let _ = o.refresh_and_emit_home_details().await;
            });
        }),
    );

    let base = Arc::new(Base {
        ctx: ctx.clone(),
        owner_id,
        uses_managed_runtime,
        state,
        window_ctrl,
        veil,
        wsl,
        managed,
        managed_ops,
        update_sync,
        tray,
        deps: OnceLock::new(),
        startup_id: Mutex::new(None),
        choosing_startup: AtomicBool::new(false),
        skip_next_release_check: Arc::new(AtomicBool::new(false)),
        quit_started: AtomicBool::new(false),
        quit_finished: AtomicBool::new(false),
    });
    let _ = ACTIVE_BASE.set(base.clone());
    #[cfg(target_os = "windows")]
    window_windows::register_quit_base(base.clone());
    Ok(base)
}

/// Opens the window under the entry veil, brings the home Console up, dismisses the veil on `shell.signalReady`.
pub fn start(ctx: &Ctx, base: Arc<Base>, deps: Deps) -> Result<()> {
    let agent_env = deps.agents.console_environment();
    let app_version = ctx.app.package_info().version.to_string();
    let service_root = if base.uses_managed_runtime {
        ctx.env.runtime_root.join("console").join("latest")
    } else {
        environment::resolve_dev_runtime()?.service_root
    };
    let full_env = environment::build_service_env(
        &ctx.env,
        base.uses_managed_runtime,
        &app_version,
        &service_root,
        &base.owner_id,
        &agent_env,
        None,
    );
    base.managed.supervisor().set_service_env(full_env);
    base.managed.attach_connections(deps.connections.clone());
    base.managed_ops.attach_connections(deps.connections.clone());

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
    let base_choose = base.clone();
    managed_ops::register_managed_bridge_handlers(
        ctx,
        base.managed_ops.clone(),
        Arc::new(move || {
            let b = base_choose.clone();
            Box::pin(async move {
                if !b.window_ctrl.console_ready() {
                    return None;
                }
                select_startup_console(&b, false).await
            })
        }),
    );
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
    install_terminate_handler(&base);

    let wc_activate = base.window_ctrl.clone();
    single_instance::attach_handlers(
        Arc::new(move || wc_activate.show_main_window()),
        Arc::new(move |link| connections_for_links.external_link(link)),
    );

    let shim = std::fs::read_to_string(ctx.env.resources.join("shim.js"))?;
    let _window = base.window_ctrl.create_main_window(&shim)?;

    // Mount startup entry veil before revealing the window (A6, F1-F5), then launch Console and hand off.
    let base_boot = base.clone();
    let agent_env_boot = agent_env;
    tauri::async_runtime::spawn(async move {
        run_boot_sequence(base_boot, agent_env_boot).await;
    });

    Ok(())
}

async fn run_boot_sequence(base: Arc<Base>, agent_env: Vec<(String, String)>) {
    let initial_state = if base.uses_managed_runtime {
        EntryState::Checking
    } else {
        EntryState::Dev
    };
    base.veil.mount_startup_veil(initial_state).await;
    base.window_ctrl.show_initial_entry_window();

    // Packaged builds and standalone dev bundles outside a worktree hydrate PATH (login shell on macOS,
    // Registry on Windows) and install/update managed Node + Console under `ctx.env.runtime_root`.
    if base.uses_managed_runtime {
        let raw_env: HashMap<String, String> = std::env::vars().collect();
        let login_path = environment::read_interactive_login_shell_path(true, &raw_env).await;
        let app_version = base.ctx.app.package_info().version.to_string();
        let service_root = base.ctx.env.runtime_root.join("console").join("latest");
        let hydrated_env = environment::build_service_env(
            &base.ctx.env,
            true,
            &app_version,
            &service_root,
            &base.owner_id,
            &agent_env,
            login_path.as_deref(),
        );
        base.managed.supervisor().set_service_env(hydrated_env);

        let env_res = base.ctx.env.clone();
        let veil_res = base.veil.clone();
        let log_res = base.ctx.log.clone();
        let skip_release = base.skip_next_release_check.clone();
        base.managed.supervisor().set_runtime_resolver(Arc::new(move || {
            let env = env_res.clone();
            let veil = veil_res.clone();
            let log = log_res.clone();
            let skip_check = skip_release.swap(false, Ordering::SeqCst);
            Box::pin(async move {
                let rt = runtime::resolve_packaged_runtime(
                    &env,
                    skip_check,
                    |state, detail, progress| {
                        let v = veil.clone();
                        async move {
                            v.push_entry_state(state, detail.as_deref(), progress).await;
                        }
                    },
                    &log,
                )
                .await
                .map_err(SidecarError::Other)?;
                veil.set_console_version(Some(rt.service_version.clone()));
                Ok(rt)
            })
        }));
    }

    // Windows startup Console chooser (matches Electron `main.ts:2745-2757`):
    // When registered WSL distributions exist, choose/start the remembered or picked Console first,
    // and skip the packaged home release check if opening directly into WSL.
    if base.wsl.is_some() {
        let chosen = select_startup_console(&base, true).await;
        if base.window_ctrl.is_quitting() {
            return;
        }
        *base.startup_id.lock() = chosen.clone();
        if chosen
            .as_deref()
            .is_some_and(|id| id != HOME_CONNECTION_KEY)
        {
            base.skip_next_release_check.store(true, Ordering::SeqCst);
        }
    }

    let mut console_url = String::new();
    let mut retrying_incompatible = false;

    loop {
        if base.window_ctrl.is_quitting() {
            return;
        }
        let mut should_check_contract = true;
        let (wait_reporter, cancel_wait) = create_wait_notice_reporter(base.veil.clone());
        let step_result: std::result::Result<Option<String>, SidecarError> = if !retrying_incompatible {
            start_home_with_lock_recover(&base, Some(wait_reporter)).await.map(Some)
        } else {
            base.veil.push_entry_state(EntryState::Checking, None, None).await;
            let origin_opt = origin_from_endpoint(&console_url);
            match recover_incompatible_packaged_home(&base, origin_opt.as_deref(), Some(wait_reporter)).await {
                Ok(Some(url)) => Ok(Some(url)),
                Ok(None) => {
                    should_check_contract = false;
                    Ok(None)
                }
                Err(err) => Err(err),
            }
        };
        cancel_wait();

        match step_result {
            Ok(Some(url)) => console_url = url,
            Ok(None) => {}
            Err(err) => {
                if is_recover_declined(&err) {
                    base.ctx.app.exit(1);
                    return;
                }
                if !retrying_incompatible && is_first_run_unavailable(&err) {
                    base.veil.push_entry_state(EntryState::FirstFail, None, None).await;
                    let retry = dialogs::show_alert(
                        dialogs::describe_first_run_failure(),
                        None,
                    )
                    .await
                        == 0;
                    if retry {
                        continue;
                    }
                    base.ctx.app.exit(1);
                    return;
                }
                if retrying_incompatible {
                    should_check_contract = false;
                } else {
                    handle_fatal_boot_error(&base, &err).await;
                    return;
                }
            }
        }

        if base.uses_managed_runtime && should_check_contract {
            if let Some(origin) = origin_from_endpoint(&console_url) {
                let contract = runtime::check_home_console_contract(&origin).await;
                let ok = if retrying_incompatible {
                    matches!(contract, HomeContractCheck::Compatible | HomeContractCheck::UpdateScreen)
                } else {
                    contract != HomeContractCheck::UpdateServer
                };
                if ok {
                    break;
                }
                if !retrying_incompatible {
                    base.veil
                        .push_entry_state(EntryState::Compatibility, None, None)
                        .await;
                    let (rec_wait, cancel_rec) = create_wait_notice_reporter(base.veil.clone());
                    let recovered =
                        recover_incompatible_packaged_home(&base, Some(&origin), Some(rec_wait)).await;
                    cancel_rec();
                    if let Ok(Some(new_url)) = recovered {
                        console_url = new_url;
                        if let Some(new_origin) = origin_from_endpoint(&console_url) {
                            let recheck = runtime::check_home_console_contract(&new_origin).await;
                            if matches!(
                                recheck,
                                HomeContractCheck::Compatible | HomeContractCheck::UpdateScreen
                            ) {
                                break;
                            }
                        }
                    }
                }
                retrying_incompatible = true;
                base.veil
                    .push_entry_state(EntryState::UpdateRequired, None, None)
                    .await;
                if !base.veil.wait_for_retry_action().await {
                    return;
                }
                continue;
            }
        }
        break;
    }

    if let Some(origin) = origin_from_endpoint(&console_url) {
        base.ctx.log.info(format!("home console ready at {origin}"));
        base.managed.set_home_origin(Some(origin), Some("boot"));
        base.managed.sync_now().await;
        let _ = base.managed_ops.refresh_and_emit_home_details().await;
        base.managed_ops.sync_managed_wsl(None).await;
        base.managed.start_observation_loop();
    }

    // Open the real screen document only after home_ready and managed sync are settled
    // (so synchronous bootstrap sees home connection and managed.targets = ["home"]),
    // and never leave the window stuck on /__fleet/blank.
    base.veil.reset_signal_ready();
    if let Err(err) = base.window_ctrl.open_main_document() {
        base.ctx.log.error(format!("open main document failed: {err}"));
    }
    let _ = base.veil.wait_for_signal_ready(SIGNAL_READY_TIMEOUT_MS).await;
    base.veil.handoff_and_dismiss().await;
    refresh_native_menus_on_main(base);
}

async fn select_startup_console(base: &Arc<Base>, launching: bool) -> Option<String> {
    let wsl = base.wsl.as_ref()?.clone();
    if base.window_ctrl.is_quitting() || base.window_ctrl.main_window().is_none() {
        return None;
    }
    if base.choosing_startup.swap(true, Ordering::SeqCst) {
        return None;
    }

    let targets_failed = Arc::new(AtomicBool::new(false));
    let remembered = if launching {
        base.state.load_startup_console()
    } else {
        None
    };

    let wsl_targets = wsl.clone();
    let tf = targets_failed.clone();
    let log_targets = base.ctx.log.clone();
    let base_choose = base.clone();
    let base_start = base.clone();
    let wsl_start = wsl.clone();
    let state_remember = base.state.clone();
    let base_closing = base.clone();

    let result = windows_startup::choose_windows_startup(
        remembered,
        move || {
            let wsl = wsl_targets.clone();
            let tf = tf.clone();
            let log = log_targets.clone();
            async move {
                match wsl.startup_targets().await {
                    Ok(list) => list.into_iter().map(Into::into).collect(),
                    Err(err) => {
                        log.info(format!("Could not load Windows startup choices: {err}"));
                        tf.store(true, Ordering::SeqCst);
                        Vec::new()
                    }
                }
            }
        },
        move |choices| {
            let b = base_choose.clone();
            async move {
                if launching {
                    b.veil
                        .choose_startup_console(
                            &choices.distros,
                            choices.reason.map(|r| r.as_str()),
                        )
                        .await
                } else {
                    let locale = b.state.locale();
                    let spec = dialogs::describe_startup_console_dialog(
                        &choices.distros,
                        choices.reason.map(|r| r.as_str()),
                        &locale,
                    );
                    let cancel_id = spec.cancel_id;
                    let response = dialogs::show_alert(spec, b.window_ctrl.main_window()).await;
                    if response == cancel_id {
                        None
                    } else {
                        Some(response as i32 - 1)
                    }
                }
            }
        },
        move |target| {
            let b = base_start.clone();
            let wsl = wsl_start.clone();
            async move {
                if launching {
                    b.veil
                        .push_entry_state(EntryState::Wsl, Some(&target.distro), None)
                        .await;
                }
                let origin = wsl.start(&target.key).await?;
                b.managed_ops.sync_managed_wsl(None).await;
                b.managed.sync_now().await;
                let conn = b
                    .deps
                    .get()
                    .and_then(|deps| {
                        deps.connections
                            .list()
                            .into_iter()
                            .find(|c| c.managed_key.as_deref() == Some(target.key.as_str()))
                    })
                    .filter(|c| c.origin.as_deref() == Some(origin.as_str()))
                    .ok_or_else(|| "wsl_startup_unavailable".to_string())?;
                Ok(conn.id)
            }
        },
        move |key| {
            state_remember.save_startup_console(key);
        },
        move || base_closing.window_ctrl.is_quitting() || base_closing.window_ctrl.main_window().is_none(),
    )
    .await;

    base.choosing_startup.store(false, Ordering::SeqCst);
    if targets_failed.load(Ordering::SeqCst) {
        return launching.then(|| HOME_CONNECTION_KEY.to_string());
    }
    result
}

async fn start_home_with_lock_recover(
    base: &Arc<Base>,
    report: Option<lifecycle::WaitReporter>,
) -> std::result::Result<String, SidecarError> {
    match base.managed.supervisor().start_or_adopt(report.clone(), None).await {
        Ok(url) => Ok(url),
        Err(err) => {
            // Matches Electron `main.ts:407-416`: boot lock recovery dialogs use OS locale.
            let locale = state::detect_os_locale();
            let logs_dir = base.ctx.env.user_data.join("logs");
            let Some(offer) = dialogs::describe_lock_recover_dialog(&err, Some(&logs_dir), &locale) else {
                return Err(err);
            };
            // Buttons: [Recover, Cancel]; 0 = Recover.
            let choice = dialogs::show_alert(offer, None).await;
            if choice != 0 {
                return Err(SidecarError::Other("console_lock_recover_declined".into()));
            }
            let lock_file = base.ctx.env.console_lock.clone();
            match lock_recover::recover_console_lock_slot(&lock_file, &base.ctx.env.console_dir).await {
                LockRecoverResult::Refused { code, reason } => {
                    let refused_dialog = dialogs::describe_lock_recover_refused_dialog(
                        code,
                        &reason,
                        &locale,
                        Some(&lock_file),
                    );
                    let _ = dialogs::show_alert(refused_dialog, None).await;
                    Err(SidecarError::Other("console_lock_recover_declined".into()))
                }
                LockRecoverResult::Cleared { removed } => {
                    base.ctx.log.info(format!(
                        "cleared a stuck Console lock ({} entries) and is starting again",
                        removed.len()
                    ));
                    base.managed.supervisor().start_or_adopt(report, None).await
                }
                LockRecoverResult::Absent => {
                    base.ctx.log.info("lock was absent on recovery; starting again");
                    base.managed.supervisor().start_or_adopt(report, None).await
                }
            }
        }
    }
}

async fn recover_incompatible_packaged_home(
    base: &Arc<Base>,
    origin: Option<&str>,
    wait: Option<lifecycle::WaitReporter>,
) -> std::result::Result<Option<String>, SidecarError> {
    let paths = RuntimePaths::from_root(base.ctx.env.runtime_root.clone());
    let manifest = runtime::load_node_runtime_manifest(&base.ctx.env)
        .map_err(SidecarError::Other)?;
    runtime::reconcile_node_runtime(&paths).map_err(SidecarError::Other)?;
    if !runtime::is_managed_node_runtime_valid(&paths, &manifest) {
        base.veil.push_entry_state(EntryState::Node, None, Some(0.0)).await;
        runtime::bootstrap_node_runtime(&paths, &manifest)
            .await
            .map_err(SidecarError::Other)?;
    }

    let installed = environment::read_installed_version(&paths.latest);
    let check = runtime::check_console_release(
        installed.as_deref().unwrap_or(""),
        runtime::REQUIRED_UPDATE_RELEASE_TIMEOUT_MS,
    )
    .await;

    if let Some(release) = check.release {
        base.ctx.log.info(format!(
            "home console contract missing; installing required Console {}",
            release.version
        ));
        base.veil
            .push_entry_state(
                EntryState::Installing,
                Some(&format!("Fleet Console {}", release.version)),
                Some(0.0),
            )
            .await;
        let dl_dir = paths
            .console
            .join(format!(".staging-req-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]));
        let tarball = runtime::download_verified_console_tarball(&release, &dl_dir)
            .await
            .map_err(SidecarError::Other)?;
        base.managed.supervisor().stop().await;
        let allow_exp = matches!(
            runtime::read_release_tag_override(),
            runtime::ReleaseTagOverride::Tag(_)
        );
        let install_res = runtime::install_console_release::<fn() -> std::future::Ready<std::result::Result<(), String>>, _>(
            &paths,
            &release,
            &manifest.version,
            allow_exp,
            Some(&tarball),
            None,
            || !base.window_ctrl.is_quitting(),
        )
        .await;
        let _ = std::fs::remove_dir_all(&dl_dir);
        install_res.map_err(SidecarError::Other)?;
        base.veil.set_console_version(Some(release.version.clone()));
        base.veil.push_entry_state(EntryState::Starting, None, None).await;
        let rt = environment::SidecarRuntime {
            node_path: paths.node_binary(),
            cli_path: paths.latest.join("dist").join("cli.mjs"),
            service_root: paths.latest,
            service_version: release.version,
        };
        let url = base.managed.supervisor().start_or_adopt(wait, Some(rt)).await?;
        return Ok(Some(url));
    }

    if let (Some(inst), Some(orig)) = (installed, origin) {
        if let Some(running) = runtime::read_home_running_version(orig).await {
            if runtime::is_newer_console_version(&inst, &running) {
                base.ctx.log.info(format!(
                    "home console running {running} behind installed {inst}; restarting sidecar"
                ));
                base.veil.push_entry_state(EntryState::Starting, None, None).await;
                base.managed.supervisor().stop().await;
                let url = base.managed.supervisor().start_or_adopt(wait, None).await?;
                return Ok(Some(url));
            }
        }
    }
    Ok(None)
}

async fn handle_fatal_boot_error(base: &Arc<Base>, err: &SidecarError) {
    let logs_dir = base.ctx.env.user_data.join("logs");
    base.ctx.log.error(format!("boot failed: {err}"));
    // In background E2E runs, avoid blocking indefinitely on a modal NSAlert.
    if base.ctx.env.start_inactive {
        base.veil.reset_signal_ready();
        let _ = base.window_ctrl.open_main_document();
        base.veil.handoff_and_dismiss().await;
        return;
    }
    if dialogs::is_console_conflict(err) {
        if let SidecarError::Conflict { code, diagnostic } = err {
            let spec = dialogs::describe_console_conflict(code, Some(diagnostic), Some(&logs_dir));
            let _ = dialogs::show_alert(spec, None).await;
        }
        base.ctx.app.exit(1);
        return;
    }
    let (code, detail) = match err {
        SidecarError::StartError { code, detail, .. } => (code.as_str(), Some(detail.as_str())),
        SidecarError::Other(msg) => (msg.as_str(), None),
        SidecarError::Conflict { code, .. } => (code.as_str(), None),
    };
    let spec = dialogs::describe_boot_failure(code, detail, Some(&logs_dir));
    let _ = dialogs::show_alert(spec, None).await;
    base.ctx.app.exit(1);
}

fn is_first_run_unavailable(err: &SidecarError) -> bool {
    matches!(err, SidecarError::Other(msg) if msg == "console_runtime_unavailable")
}

fn is_recover_declined(err: &SidecarError) -> bool {
    matches!(err, SidecarError::Other(msg) if msg == "console_lock_recover_declined")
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
        let b = base.clone();
        let _ = base.ctx.app.run_on_main_thread(move || {
            refresh_native_menus(&b);
        });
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

fn install_terminate_handler(base: &Arc<Base>) {
    let target = base.clone();
    let log = base.ctx.log.clone();
    let installed = terminate::install(Box::new(move || {
        if target.quit_finished.load(Ordering::SeqCst) {
            return true;
        }
        begin_graceful_quit(target.clone(), target.ctx.app.clone());
        false
    }), Box::new(move |found| log.error(found)));
    if let Err(error) = installed {
        base.ctx.log.error(format!("quit handler could not be installed: {error}"));
    }
}

/// Handles POSIX SIGTERM, SIGINT, and SIGHUP via the same graceful quit flow as Cmd+Q
/// (matching Electron's before-quit path; SIGKILL remains uncatchable so Console adoption works).
fn install_termination_signal_handlers(_base: Arc<Base>) {
    #[cfg(unix)]
    {
        let base = _base;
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
        // tao's own exit request. terminate: (Cmd+Q, Dock Quit, logout) never gets here: see terminate.rs.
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

/// Quits as the tray's Quit does. False before the shell is up.
#[cfg(target_os = "windows")]
pub fn request_quit() -> bool {
    ACTIVE_BASE.get().is_some_and(|base| { begin_graceful_quit(base.clone(), base.ctx.app.clone()); true })
}

/// Runs the graceful Quit flow (farewell veil, Console stop, subsystem shutdown) then exits.
pub fn begin_graceful_quit(base: Arc<Base>, app: tauri::AppHandle) {
    if base.quit_started.swap(true, Ordering::SeqCst) {
        return;
    }
    base.ctx.log.info("starting graceful quit");
    base.update_sync.stop();
    if let Some(ref wsl) = base.wsl {
        wsl.begin_quit();
    }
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
                base_stop.managed.stop_all().await;
                Ok(())
            })
            .await;
        single_instance::cleanup_socket();
        base.quit_finished.store(true, Ordering::SeqCst);
        base.ctx.log.info("graceful quit complete");
        if !terminate::answer() {
            app.exit(0);
        }
        // While AppKit waits for the answer it runs a modal loop; make sure the process ends either way.
        std::thread::spawn(|| {
            std::thread::sleep(Duration::from_secs(2));
            std::process::exit(0);
        });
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

    fn startup_id(&self) -> Option<String> {
        if self.window_ctrl.console_ready() {
            None
        } else {
            self.startup_id.lock().clone()
        }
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
        let wsl = self.wsl.clone();
        let update_sync = self.update_sync.clone();
        let wc = self.window_ctrl.clone();
        let hub = self.ctx.hub.clone();
        let bridge = self.ctx.bridge.clone();
        let deps_cell = self.deps.get().map(|d| {
            (d.companion.clone(), d.agents.clone(), d.connections.clone())
        });
        Box::pin(async move {
            update_sync.stop();
            if let Some(ref wsl) = wsl {
                wsl.begin_quit();
            }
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
                    managed.stop_all().await;
                    Ok(())
                })
                .await;
            single_instance::cleanup_socket();
            Ok(())
        })
    }
}
