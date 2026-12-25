//! Owner: 컴패니언·패키징 개발. Computer Use helper host, recorder, Fleet Chrome host.

pub mod computer_use;
pub mod fleet_chrome;
pub mod record_webp;
pub mod recorder;

use std::sync::Arc;

use crate::core::{ctx::Ctx, hub::Fact, ports, BoxFuture, Result};

use self::{
    computer_use::ComputerUseHost,
    fleet_chrome::{FleetChromeConnector, FleetChromeHost, FleetChromeHostConfig},
};

pub struct Deps {
    pub managed: Arc<dyn ports::ManagedConsoles>,
}

struct AgentsService {
    computer_use: Arc<ComputerUseHost>,
    fleet_chrome: Arc<FleetChromeConnector>,
}

impl ports::Agents for AgentsService {
    fn console_environment(&self) -> Vec<(String, String)> {
        self.computer_use.console_environment()
    }

    fn shutdown(&self) -> BoxFuture<()> {
        let computer_use = self.computer_use.clone();
        let fleet_chrome = self.fleet_chrome.clone();
        Box::pin(async move {
            tokio::join!(computer_use.stop(), fleet_chrome.stop());
        })
    }
}

pub fn build(ctx: &Ctx, deps: Deps) -> Result<Arc<dyn ports::Agents>> {
    let computer_use = ComputerUseHost::new(&ctx.env, ctx.log.clone());
    let chrome_host = FleetChromeHost::new(FleetChromeHostConfig::from_env(&ctx.env), ctx.log.clone());
    let fleet_chrome = FleetChromeConnector::new(chrome_host);

    let initial = deps.managed.current();
    computer_use.sync(&initial);
    fleet_chrome.sync(&initial);

    let cu = computer_use.clone();
    let fc = fleet_chrome.clone();
    let mut facts = ctx.hub.follow();
    tauri::async_runtime::spawn(async move {
        loop {
            match facts.recv().await {
                Ok(Fact::ManagedSynced(list)) => {
                    cu.sync(&list);
                    fc.sync(&list);
                }
                Ok(Fact::Quitting) => {
                    tokio::join!(cu.stop(), fc.stop());
                    break;
                }
                Ok(_) => {}
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    Ok(Arc::new(AgentsService { computer_use, fleet_chrome }))
}
