// Authenticated Desktop main only. No manager credential belongs to a public update DTO.
export const UPDATE_MANAGER_ENV = "FLEET_DESKTOP_UPDATE_MANAGER";
export const UPDATE_MANAGER_PATH = "/api/v1/desktop/update-manager";
export const UPDATE_MANAGER_LEASE_HEADER = "x-fleet-update-lease";
export const UPDATE_MANAGER_LEASE_MS = 30_000;
export const UPDATE_MANAGER_RENEW_MS = 10_000;
export const UPDATE_MANAGER_CLAIM_MS = 15_000;
export const UPDATE_MANAGER_COMMIT_MS = 5_000;
export const UPDATE_MANAGER_STOP_ACK_MS = 3_000;
export type UpdateManagerRole = "home" | "wsl" | "ssh";
export interface UpdateManagerLease {
  leaseId: string;
  generation: string;
  serverId: string;
  expiresInMs: number;
}
export interface UpdateManagerOffer {
  operationId: string;
  generation: string;
  fromVersion: string;
  targetVersion: string;
  remainingMs: number;
  /** Match the independently resolved release, without passing a URL or command. */
  sha256: string;
  size: number;
}
export interface UpdateManagerClaim {
  leaseId: string;
  generation: string;
  operationId: string;
  claimId: string;
}
export interface UpdateManagerProgress extends UpdateManagerClaim {
  seq: number;
  step: "downloading" | "stopping";
}
export const UPDATE_MANAGER_FAILURES = ["manager_busy", "target_changed", "shell_update_required", "download_failed", "checksum_mismatch",
  "handoff_aborted", "install_failed", "restart_failed", "version_mismatch", "result_unconfirmed"] as const;
export type UpdateManagerFailure = typeof UPDATE_MANAGER_FAILURES[number];
export interface UpdateManagerResult extends UpdateManagerClaim {
  step: "completed" | "failed";
  reason?: UpdateManagerFailure;
}
