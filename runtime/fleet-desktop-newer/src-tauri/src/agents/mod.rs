//! Owner: 컴패니언·패키징 개발. Computer Use helper host, recorder, Fleet Chrome host.

pub mod computer_use;
pub mod record_webp;
pub mod recorder;

use std::sync::Arc;

use crate::core::{ctx::Ctx, hub::Fact, ports, BoxFuture, Result};

use self::computer_use::ComputerUseHost;

pub struct Deps {
    pub managed: Arc<dyn ports::ManagedConsoles>,
}

struct AgentsService {
    computer_use: Arc<ComputerUseHost>,
}

impl ports::Agents for AgentsService {
    fn console_environment(&self) -> Vec<(String, String)> {
        self.computer_use.console_environment()
    }

    fn shutdown(&self) -> BoxFuture<()> {
        let computer_use = self.computer_use.clone();
        Box::pin(async move {
            computer_use.stop().await;
        })
    }
}

pub fn build(ctx: &Ctx, deps: Deps) -> Result<Arc<dyn ports::Agents>> {
    let computer_use = ComputerUseHost::new(&ctx.env, ctx.log.clone());
    computer_use.sync(&deps.managed.current());

    let cu = computer_use.clone();
    let mut facts = ctx.hub.follow();
    tauri::async_runtime::spawn(async move {
        loop {
            match facts.recv().await {
                Ok(Fact::ManagedSynced(list)) => cu.sync(&list),
                Ok(Fact::Quitting) => {
                    cu.stop().await;
                    break;
                }
                Ok(_) => {}
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    Ok(Arc::new(AgentsService { computer_use }))
}
