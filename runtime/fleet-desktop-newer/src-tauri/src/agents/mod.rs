//! Owner: 컴패니언·패키징 개발. Computer Use helper host, recorder, Fleet Chrome host.
use std::sync::Arc;
use crate::core::{ctx::Ctx, ports, Result};

pub struct Deps { pub managed: Arc<dyn ports::ManagedConsoles> }
pub fn build(_ctx: &Ctx, _deps: Deps) -> Result<Arc<dyn ports::Agents>> { Ok(Arc::new(crate::core::noop::Noop)) }
