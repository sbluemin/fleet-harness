//! Adapter matching `createManagedWslPort` and WSL details projection from
//! `runtime/fleet-desktop/src/managed-lifecycle-bridge.ts`.
//!
//! Shell's `bridge.rs` and `managed_ops.rs` can plug directly into [`ManagedWslPort`] without
//! re-implementing `wslConsoleDetail`, `computeWslUnmanage`, `buildWslDetails`, or error mapping.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::super::lifecycle::{
    console_lifecycle_actions, ConsoleManagedLifecycle, ConsoleManagementRelation,
};
use super::{
    wsl_console_detail, ConsoleManagedDetail, MaintenanceKind, WslConsoleManager, WslConsolePhase,
    WslDistroStatus, WslExistingConsole, WslRuntimeState, WslUpdateIntent,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ManagedProofState {
    pub management: ConsoleManagementRelation,
    pub lifecycle: Option<ConsoleManagedLifecycle>,
    pub identity_proven: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManagedWslTargetSnapshot {
    pub key: String,
    pub label: String,
    pub origin: Option<String>,
    pub version: Option<String>,
    pub phase: Option<WslConsolePhase>,
    pub phase_started_at: Option<i64>,
    pub missing_tools: Option<Vec<String>>,
    pub state: ManagedProofState,
    pub detail: ConsoleManagedDetail,
}

/// Exact `BridgeWslInspection` wire DTO returned by `shell.managedWslInspect`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeWslInspectionDto {
    pub distro: String,
    pub user: String,
    pub runtime: WslRuntimeState,
    pub runtime_directory: String,
    pub missing_tools: Vec<String>,
    pub existing: WslExistingConsole,
    pub own_fleet: bool,
}

/// Complete adapter over [`WslConsoleManager`] for own-screen `shell.managed*` handlers.
#[derive(Clone)]
pub struct ManagedWslPort {
    manager: Arc<WslConsoleManager>,
}

impl ManagedWslPort {
    pub fn new(manager: Arc<WslConsoleManager>) -> Self {
        Self { manager }
    }

    pub fn manager(&self) -> &Arc<WslConsoleManager> {
        &self.manager
    }

    pub fn retry_maintenance_discovery(&self, key: &str) {
        self.manager.retry_maintenance_discovery(key);
    }

    pub async fn list(&self) -> Result<Vec<ManagedWslTargetSnapshot>, String> {
        let views = self.manager.list().await?;
        Ok(views
            .into_iter()
            .map(|view| {
                let detail = wsl_console_detail(&view);
                ManagedWslTargetSnapshot {
                    key: view.key,
                    label: view.distro,
                    origin: view.origin,
                    version: view.version,
                    phase: view.phase,
                    phase_started_at: view.phase_started_at,
                    missing_tools: view.missing_tools,
                    state: ManagedProofState {
                        management: view.management,
                        lifecycle: view.lifecycle,
                        identity_proven: view.identity_proven,
                    },
                    detail,
                }
            })
            .collect())
    }

    /// Runs `"start"`, `"restart"`, or `"stop"` on a registered WSL Console.
    /// Returns `Ok(Some(origin))` for start/restart, `Ok(None)` for stop.
    pub async fn run(&self, key: &str, action: &str) -> Result<Option<String>, String> {
        match action {
            "start" => self.manager.start(key).await.map(Some),
            "restart" => self.manager.restart(key).await.map(Some),
            "stop" => self.manager.stop(key).await.map(|()| None),
            _ => Err("action_not_allowed".into()),
        }
    }

    /// Strictly read-only distribution listing (never starts or modifies a distribution).
    pub async fn distros(&self) -> Result<Vec<WslDistroStatus>, String> {
        self.manager.distros().await
    }

    pub async fn wsl2_unavailable(&self) -> bool {
        self.manager.wsl2_unavailable().await
    }

    pub async fn inspect(&self, distro: &str) -> Result<BridgeWslInspectionDto, String> {
        let seen = self.manager.inspect(distro).await?;
        Ok(BridgeWslInspectionDto {
            distro: seen.distro,
            user: seen.user,
            runtime: seen.runtime,
            runtime_directory: seen.runtime_directory,
            missing_tools: seen.missing_tools,
            existing: seen.existing,
            own_fleet: seen.own_fleet,
        })
    }

    pub fn add(&self, distro: &str) -> Result<String, String> {
        self.manager.add(distro).map(|rec| rec.id)
    }

    pub async fn check_tools(&self, key: &str) -> Result<Vec<String>, String> {
        self.manager.check_tools(key).await
    }

    pub async fn take_over(&self, key: &str) -> Result<String, String> {
        self.manager.take_over(key).await
    }

    pub async fn maintenance(&self, key: &str, kind: MaintenanceKind) -> Result<String, String> {
        self.manager
            .update(key, WslUpdateIntent::Maintenance(kind))
            .await
    }

    pub async fn remove(&self, key: &str) -> Result<bool, String> {
        self.manager.remove(key).await
    }
}

/// Resolves the effective transition phase of a WSL snapshot.
pub fn resolve_wsl_phase(view: &ManagedWslTargetSnapshot) -> Option<WslConsolePhase> {
    if view.phase.is_some() {
        return view.phase;
    }
    if view.detail.updating {
        return Some(WslConsolePhase::Updating);
    }
    if view.detail.installing {
        return Some(WslConsolePhase::Installing);
    }
    None
}

/// Returns `"stop-first"` or `"allowed"` matching `computeWslUnmanage` in `managed-lifecycle-bridge.ts`.
pub fn compute_wsl_unmanage(view: &ManagedWslTargetSnapshot) -> &'static str {
    let phase = resolve_wsl_phase(view);
    if phase.is_some() || view.detail.installing || view.detail.updating {
        return "stop-first";
    }
    if view.state.management == ConsoleManagementRelation::ThisDesktop
        && view.state.lifecycle != Some(ConsoleManagedLifecycle::Stopped)
        && view.state.lifecycle != Some(ConsoleManagedLifecycle::Failed)
    {
        return "stop-first";
    }
    "allowed"
}

pub fn is_wsl_removable(view: &ManagedWslTargetSnapshot) -> bool {
    compute_wsl_unmanage(view) == "allowed"
}

/// Classifies an error string from `inspect`/`add` into `"unusable"` vs `"failed"`
/// (matches `isWslUnusableError` in `managed-lifecycle-bridge.ts`).
pub fn is_wsl_unusable_error(error: &str) -> bool {
    let lower = error.to_ascii_lowercase();
    lower.contains("unusable")
        || lower.contains("not_found")
        || lower.contains("wsl_unavailable")
        || lower.contains("distro_unavailable")
        || lower.contains("unsupported")
}

/// Builds the exact sanitized `BridgeManagedConsoleDetails` JSON DTO for a WSL target.
/// Never carries server origins, hosts, ports, file paths, certificate fingerprints, or commands.
pub fn build_wsl_console_details(
    target_id: &str,
    label: &str,
    revision: u64,
    view: &ManagedWslTargetSnapshot,
) -> Value {
    let phase = resolve_wsl_phase(view);
    let phase_started_at = phase.and(view.phase_started_at);
    let actions: &[&str] = if phase.is_some() {
        &[]
    } else {
        console_lifecycle_actions(
            view.state.management,
            view.state.lifecycle,
            view.state.identity_proven,
            false,
        )
    };
    let unmanage = compute_wsl_unmanage(view);
    let removable = unmanage == "allowed";
    json!({
        "target": target_id,
        "label": label,
        "home": false,
        "version": view.version,
        "management": view.state.management.as_str(),
        "path": "wsl",
        "lifecycle": view.state.lifecycle.map(|l| l.as_str()),
        "phase": phase.map(|p| p.as_str()),
        "phaseStartedAt": phase_started_at,
        "revision": revision,
        "missingTools": view.missing_tools,
        "unmanage": unmanage,
        "actions": actions,
        "installing": phase == Some(WslConsolePhase::Installing) || view.detail.installing,
        "updating": phase == Some(WslConsolePhase::Updating) || view.detail.updating,
        "takeover": view.detail.takeover,
        "removable": removable,
        "failure": view.detail.failure.map(|f| f.as_str()),
        "unverified": view.detail.unverified,
        "maintenance": view.detail.maintenance,
    })
}
