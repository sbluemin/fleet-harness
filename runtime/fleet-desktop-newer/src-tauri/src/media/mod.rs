//! Owner: 화면·더 월드 개발. Device fonts, live window capture, remote stream publisher.
use std::sync::Arc;
use crate::core::{ctx::Ctx, ports, Result};

pub struct Deps { pub connections: Arc<dyn ports::Connections>, pub managed: Arc<dyn ports::ManagedConsoles> }
pub fn build(_ctx: &Ctx, _deps: Deps) -> Result<()> { Ok(()) }
