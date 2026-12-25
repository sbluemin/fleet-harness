use std::sync::Arc;

use super::{bridge::Bridge, env::DesktopEnv, hub::Hub, log::Logger, webhost::WebHost};

/// Handles every module receives. Carries infrastructure only; features are passed as explicit ports.
#[derive(Clone)]
pub struct Ctx {
    pub app: tauri::AppHandle,
    pub env: Arc<DesktopEnv>,
    pub log: Logger,
    pub bridge: Arc<Bridge>,
    pub hub: Arc<Hub>,
    pub host: Arc<WebHost>,
}
