//! Composition root. The only file that knows every module; owners do not edit it without the Commander.

use std::sync::Arc;

use crate::core::{bridge::Bridge, ctx::Ctx, env::DesktopEnv, hub::Hub, log::Logger, webhost::WebHost};
use crate::{agents, companion, connect, media, shell, update};

pub fn run() {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let env = match DesktopEnv::resolve() {
        Ok(env) => Arc::new(env),
        Err(error) => {
            eprintln!("Fleet Console Desktop could not start: {error}");
            std::process::exit(2);
        }
    };
    let log = Logger::new(&env.user_data.join("logs"));
    if !env.ignored_overrides.is_empty() {
        log.info(format!("ignored {} because it points at the shipped Desktop's data", env.ignored_overrides.join(", ")));
    }
    // Single instance + fleet:// forwarding must be settled before any window exists.
    if !shell::acquire_single_instance(&env, &log) {
        return;
    }
    let builder = tauri::Builder::default();
    // tao brings the app to the front at launch by default, which would take focus from the person in background runs.
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(!env.start_inactive);
    builder
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(move |app| {
            wire(app.handle(), env.clone(), log.clone()).map_err(|error| error as Box<dyn std::error::Error>)
        })
        .build(tauri::generate_context!())
        .expect("tauri build")
        .run(shell::on_run_event);
}

fn wire(app: &tauri::AppHandle, env: Arc<DesktopEnv>, log: Logger) -> crate::core::Result<()> {
    let bridge = Arc::new(Bridge::new(log.clone()));
    let hub = Arc::new(Hub::new());
    let host = WebHost::new(app.clone(), bridge.clone(), log.clone(), &env);
    let ctx = Ctx { app: app.clone(), env, log, bridge, hub, host };

    crate::core::e2e::start(&ctx);
    let base = shell::base(&ctx)?;
    let connections = connect::build(&ctx, connect::Deps { dialogs: base.clone(), managed: base.clone(), state: base.clone() })?;
    media::build(&ctx, media::Deps { connections: connections.clone(), managed: base.clone() })?;
    let agents = agents::build(&ctx, agents::Deps { managed: base.clone() })?;
    let updates = update::build(&ctx, update::Deps { lifecycle: base.clone() })?;
    let companion = companion::build(
        &ctx,
        companion::Deps { connections: connections.clone(), window: base.clone(), state: base.clone() },
    )?;
    shell::start(&ctx, base, shell::Deps { connections, agents, updates, companion })?;
    Ok(())
}
