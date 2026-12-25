//! Owner: 컴패니언·패키징 개발. Shell self-update.

pub mod updater;

use std::sync::Arc;

use serde_json::{json, Value};

use crate::core::{
    bridge::BridgeError,
    ctx::Ctx,
    ports,
    types::Role,
    Result,
};

use self::updater::ShellUpdater;

pub struct Deps {
    pub lifecycle: Arc<dyn ports::Lifecycle>,
}

struct UpdatesPort {
    updater: Arc<ShellUpdater>,
}

impl ports::Updates for UpdatesPort {
    fn state(&self) -> Option<Value> {
        self.updater.state_json()
    }

    fn command(&self, command: &str) {
        self.updater.command(command);
    }
}

fn is_empty_args(raw: &Value) -> bool {
    match raw {
        Value::Null => true,
        Value::Object(map) => map.is_empty(),
        _ => false,
    }
}

pub fn build(ctx: &Ctx, deps: Deps) -> Result<Arc<dyn ports::Updates>> {
    let updater = ShellUpdater::new(ctx.clone(), deps.lifecycle);

    let u = updater.clone();
    ctx.bridge.section(Role::Main, "updates", move |_| u.bootstrap_json());

    let u = updater.clone();
    ctx.bridge.on("updates.check", move |args, _| {
        let u = u.clone();
        async move {
            if !is_empty_args(&args) { return Err(BridgeError::InvalidArgs); }
            u.check().await;
            Ok(json!({ "ok": true }))
        }
    });

    let u = updater.clone();
    ctx.bridge.on("updates.download", move |args, _| {
        let u = u.clone();
        async move {
            if !is_empty_args(&args) { return Err(BridgeError::InvalidArgs); }
            u.download().await;
            Ok(json!({ "ok": true }))
        }
    });

    let u = updater.clone();
    ctx.bridge.on("updates.install", move |args, _| {
        let u = u.clone();
        async move {
            if !is_empty_args(&args) { return Err(BridgeError::InvalidArgs); }
            u.install().await;
            Ok(json!({ "ok": true }))
        }
    });

    Ok(Arc::new(UpdatesPort { updater }))
}
