//! Stand-ins so the app boots while a module is still being ported. Delete this file when every owner has delivered.
use serde_json::{json, Value};
use super::{ports::*, types::*, BoxFuture, Result};

pub struct Noop;
impl Connections for Noop {
    fn list(&self) -> Vec<ConnectionInfo> { vec![] }
    fn home_id(&self) -> Option<String> { None }
    fn bootstrap(&self) -> Value { json!({ "all": [], "homeId": null, "preferredId": null }) }
    fn home_ready(&self, _: String, _: &'static str) {}
    fn cancel(&self, _: &str) {}
    fn external_link(&self, _: String) {}
    fn fetch(&self, _: String, _: http::Request<bytes::Bytes>) -> BoxFuture<Result<http::Response<bytes::Bytes>>> { Box::pin(async { Err("not implemented".into()) }) }
    fn publish_shell_home(&self, _: ManagedConnection) -> BoxFuture<&'static str> { Box::pin(async { "failed" }) }
    fn shutdown(&self) -> BoxFuture<()> { Box::pin(async {}) }
}
impl Companion for Noop {
    fn menu_state(&self) -> Value { json!({ "enabled": false }) }
    fn menu_command(&self, _: &str, _: Value) {}
    fn bootstrap(&self) -> Value { json!({ "enabled": false }) }
    fn shutdown(&self) -> BoxFuture<()> { Box::pin(async {}) }
}
impl Updates for Noop {
    fn state(&self) -> Option<Value> { None }
    fn command(&self, _: &str) {}
}
impl Agents for Noop {
    fn console_environment(&self) -> Vec<(String, String)> { vec![] }
    fn shutdown(&self) -> BoxFuture<()> { Box::pin(async {}) }
}
