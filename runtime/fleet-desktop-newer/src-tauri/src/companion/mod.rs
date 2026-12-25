//! Owner: 컴패니언·패키징 개발. Overlay and chat windows.
use std::sync::Arc;
use crate::core::{ctx::Ctx, ports, Result};

pub struct Deps { pub connections: Arc<dyn ports::Connections>, pub window: Arc<dyn ports::MainWindow>, pub state: Arc<dyn ports::ShellState> }
pub fn build(_ctx: &Ctx, _deps: Deps) -> Result<Arc<dyn ports::Companion>> { Ok(Arc::new(crate::core::noop::Noop)) }
