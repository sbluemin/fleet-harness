//! Requests that cross module owners. Implementers: shell = Base, connect, companion, update, agents.

use serde_json::Value;

use super::{types::*, BoxFuture, Result};

/// Implemented by shell.
pub trait Dialogs: Send + Sync {
    /// Native sheet asking to trust a remote server (main.ts confirmOwnScreenRemoteApproval).
    fn confirm_remote(&self, prompt: RemoteApprovalPrompt) -> BoxFuture<bool>;
}

/// Implemented by shell.
pub trait ManagedConsoles: Send + Sync {
    /// Last settled list, without I/O.
    fn current(&self) -> Vec<ManagedConnection>;
    /// Fresh proof for one origin. None when this Desktop does not manage it.
    fn prove(&self, origin: String) -> BoxFuture<Option<ManagedConnection>>;
    fn home_origin(&self) -> Option<String>;
    /// Connection id the screen opens first when another Console than home was chosen at startup (WSL).
    fn startup_id(&self) -> Option<String> { None }
    /// Look again now (reconcileManagedHome).
    fn resync(&self) -> BoxFuture<()>;
}

/// Implemented by shell (desktop-state.json, desktop-theme.json).
pub trait ShellState: Send + Sync {
    fn locale(&self) -> String;
    fn appearance(&self) -> Option<Appearance>;
    /// Raw section of desktop-state.json owned by another module, e.g. "companion".
    fn load_section(&self, name: &str) -> Option<Value>;
    fn save_section(&self, name: &str, value: Value) -> Result<()>;
}

/// Implemented by shell.
pub trait MainWindow: Send + Sync {
    fn show(&self) -> BoxFuture<Result<()>>;
    fn hide(&self);
    fn is_visible(&self) -> bool;
    /// Screen frame in DIP: x, y, width, height (top-left origin).
    fn bounds(&self) -> Option<(f64, f64, f64, f64)>;
}

/// Implemented by shell.
pub trait Lifecycle: Send + Sync {
    /// Stops the managed Console with the farewell veil, then resolves. The caller replaces the app and exits.
    fn prepare_restart(&self) -> BoxFuture<Result<()>>;
}

/// Implemented by connect.
pub trait Connections: Send + Sync {
    fn list(&self) -> Vec<ConnectionInfo>;
    fn home_id(&self) -> Option<String>;
    /// `BridgeConnectionRecord[]` + homeId/preferredId as the bootstrap carries them.
    fn bootstrap(&self) -> Value;
    /// Register or refresh the home Console. Called by the shell once it is ready and on every recovery.
    fn home_ready(&self, origin: String, reason: &'static str);
    /// The full list of managed targets besides home. Keeps stopped ones registered, tears down removed ones and those whose
    /// origin changed. Returns `(managed_key, connection_id)` for what is registered now.
    fn sync_managed_targets(&self, targets: Vec<ManagedTarget>) -> Vec<(String, String)>;
    /// Drop every relayed request of this connection.
    fn cancel(&self, connection_id: &str);
    /// OS-delivered fleet:// link. Queued until the screen is ready.
    fn external_link(&self, link: String);
    /// Authenticated request to a registered server (cookies/pins/lock headers added here, never by callers).
    fn fetch(&self, connection_id: String, request: http::Request<bytes::Bytes>) -> BoxFuture<Result<http::Response<bytes::Bytes>>>;
    /// PUT /api/v1/desktop/shell to a managed Console. "accepted" | "unauthorized" | "rejected" | "failed"
    fn publish_shell_home(&self, connection: ManagedConnection) -> BoxFuture<&'static str>;
    /// Drains relays, sockets and writes pending state before exit.
    fn shutdown(&self) -> BoxFuture<()>;
}

/// Implemented by companion. Menu text and structure stay with the shell (menu.rs), state and commands come from here.
pub trait Companion: Send + Sync {
    /// `CompanionMenuState` of fleet-desktop/src/menu.ts as JSON.
    fn menu_state(&self) -> Value;
    /// Command ids of fleet-desktop/src/menu.ts companion actions.
    fn menu_command(&self, command: &str, argument: Value);
    /// Bootstrap section `companion` for the main document.
    fn bootstrap(&self) -> Value;
    fn shutdown(&self) -> BoxFuture<()>;
}

/// Implemented by update.
pub trait Updates: Send + Sync {
    /// `BridgeAppUpdateState` JSON, or None when this build has no updater (menu item absent).
    fn state(&self) -> Option<Value>;
    /// "check" | "download" | "install"
    fn command(&self, command: &str);
}

/// Implemented by agents (Computer Use helper host, recorder, Fleet Chrome host).
pub trait Agents: Send + Sync {
    /// FLEET_COMPUTER_USE_* variables for the managed Console's environment, as environment.ts computes them.
    fn console_environment(&self) -> Vec<(String, String)>;
    fn shutdown(&self) -> BoxFuture<()>;
}
