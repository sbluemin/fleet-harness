//! Owner: 컴패니언·패키징 개발. Shell self-update.
use std::sync::Arc;
use crate::core::{ctx::Ctx, ports, Result};

pub struct Deps { pub lifecycle: Arc<dyn ports::Lifecycle> }
pub fn build(_ctx: &Ctx, _deps: Deps) -> Result<Arc<dyn ports::Updates>> { Ok(Arc::new(crate::core::noop::Noop)) }
