use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Document roles. Each webview is created with exactly one; callers never choose their own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Role {
    Main,
    CompanionOverlay,
    CompanionChat,
}

impl Role {
    pub fn document(self) -> &'static str {
        match self {
            Role::Main => "index.html",
            Role::CompanionOverlay => "companion-overlay.html",
            Role::CompanionChat => "companion-chat.html",
        }
    }
}

/// Same meaning as fleet-desktop/src/browser-connection.ts ManagedBrowserConnection. Never crosses the bridge.
#[derive(Clone, PartialEq, Eq)]
pub struct ManagedConnection {
    pub key: String,
    pub origin: String,
    pub token: String,
    pub owner_id: String,
    pub access_path: String,
}

/// Internal view of a registered server. Never serialize it to a document.
#[derive(Clone)]
pub struct ConnectionInfo {
    pub id: String,
    pub label: String,
    pub origin: Option<String>,
    pub managed_key: Option<String>,
    pub requires_join: bool,
    pub approved: bool,
    pub closed: bool,
}

/// Remembered look, pushed by `shell.setAppearance` and persisted by the shell.
#[derive(Clone, Default)]
pub struct Appearance {
    pub scheme: String,
    /// The validated `shell.setAppearance` payload as received.
    pub raw: Value,
}

#[derive(Debug, Clone)]
pub struct RemoteApprovalPrompt {
    pub label: String,
    pub hostname: String,
    pub port: u16,
    pub fingerprint: String,
    pub repairing: bool,
}

/// A Console other than home that this Desktop manages (a WSL distribution). Stopped ones stay listed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManagedTarget {
    /// Stable id without the `wsl:` prefix.
    pub managed_key: String,
    pub label: String,
    /// Proven loopback origin while running, None when stopped or unproven.
    pub origin: Option<String>,
}
