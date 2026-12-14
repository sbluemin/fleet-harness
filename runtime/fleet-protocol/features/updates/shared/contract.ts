import { parseConsoleLifecycleWait, type ConsoleLifecycleWait } from "../../../lifecycle/wait.js";
import {
  parseConsoleUpdateFailureReason, parseConsoleUpdateOldConsoleEnding,
  type ConsoleUpdateFailureReason, type ConsoleUpdateFailureStage, type ConsoleUpdateOldConsoleEnding,
} from "../../../lifecycle/update.js";
import { isExperimentConsoleVersion, isStableConsoleVersion } from "../../../release/index.js";

export { CONSOLE_UPDATE_CAPABILITY } from "../../../api/contract.js";

const installations = ["standalone", "desktop-home", "desktop-wsl", "desktop-unknown", "unknown"] as const;
const managers = ["not-required", "ready", "unavailable", "unsupported"] as const;
const blocks = ["local_channel", "shell_update_required", "manager_unavailable", "unverified_installation",
  "update_not_available", "registry_unreachable", "update_already_in_progress", "manager_busy", "target_changed"] as const;
const errors = [...blocks, "host_restart_confirmation_required", "invalid_update_apply_body", "manager_timeout",
  "console_not_ready", "download_failed", "checksum_mismatch", "update_worker_unavailable", "managed_runtime_update_requires_relaunch"] as const;
const reasons = [...errors, "manager_lost", "handoff_aborted", "install_failed", "restart_failed", "version_mismatch", "result_unconfirmed", "unknown"] as const;
const steps = ["preparing", "awaiting-manager", "claimed", "downloading", "stopping", "installing", "starting", "verifying", "completed", "failed", "unconfirmed"] as const;
const phases = ["starting", "preflight-ok", "stopping-console", "installing", "starting-daemon", "completed", "failed"] as const;
export type ConsoleInstallation = typeof installations[number];
export type UpdateBlock = typeof blocks[number];
export type ConsoleUpdateApplyError = typeof errors[number];
export type UpdateReason = ConsoleUpdateFailureReason | typeof reasons[number];
export type UpdateStep = typeof steps[number];
export type ConsoleUpdatePhase = typeof phases[number];

export interface ConsoleUpdateStatus {
  readonly updateAvailable: boolean;
  readonly latestVersion?: string;
  readonly shellUpdateRequired?: boolean;
  /** Absent on legacy servers and internal release lookups. */
  readonly updatePolicy?: ConsoleUpdatePolicy;
}
export interface ConsoleUpdatePolicy {
  installation: ConsoleInstallation;
  manager: typeof managers[number];
  requiresHostRestartAck: boolean;
  block: UpdateBlock | null;
  offerId: string | null;
  operationId: string | null;
}
export interface ConsoleUpdateApplyBody {
  acknowledgeHostRestart?: true;
  requestId?: string;
  offerId?: string;
}
export interface UpdateIdentity {
  operationId: string;
  serverId: string;
  generation: string;
}
export interface ConsoleUpdateOperation extends UpdateIdentity {
  executor: "worker" | "manager";
  fromVersion: string;
  targetVersion: string;
  startedAt: string;
  step: UpdateStep;
  revision: number;
  stop: "not-requested" | "requested" | "confirmed" | "unknown";
  reason?: UpdateReason;
  observedVersion?: string;
  observedGeneration?: string;
}
export interface ConsoleUpdateApplyAcceptedResponse {
  status: "accepted" | "delegated";
  operation?: ConsoleUpdateOperation;
}
export interface ConsoleUpdateProgressResponse {
  state: "idle" | "running" | "completed" | "failed";
  phase?: ConsoleUpdatePhase;
  startedAt?: string;
  targetVersion?: string;
  fromVersion?: string;
  endpointChanged?: boolean;
  error?: string;
  oldConsoleOutcome?: ConsoleUpdateOldConsoleEnding;
  reason?: ConsoleUpdateFailureReason | "unknown";
  description?: string;
  failureStage?: ConsoleUpdateFailureStage;
  wait?: ConsoleLifecycleWait;
  operation?: ConsoleUpdateOperation;
}

export function isUpdateId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
export function isUpdateVersion(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128 && (isStableConsoleVersion(value) || isExperimentConsoleVersion(value));
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function oneOf<T extends string>(choices: readonly T[], value: unknown): value is T {
  return typeof value === "string" && choices.includes(value as T);
}
export function parseConsoleUpdatePolicy(value: unknown): ConsoleUpdatePolicy | null {
  if (!record(value)) return null;
  const { installation, manager, requiresHostRestartAck, block, offerId, operationId } = value;
  if (!oneOf(installations, installation) || !oneOf(managers, manager) || typeof requiresHostRestartAck !== "boolean"
    || (block !== null && !oneOf(blocks, block)) || (offerId !== null && !isUpdateId(offerId))
    || (operationId !== null && !isUpdateId(operationId))) return null;
  return { installation, manager, requiresHostRestartAck, block, offerId, operationId };
}
export function parseConsoleUpdateApplyBody(value: unknown): ConsoleUpdateApplyBody | null {
  if (!record(value) || Object.keys(value).some((k) => !["acknowledgeHostRestart", "requestId", "offerId"].includes(k))) return null;
  const { requestId, offerId } = value;
  if ("acknowledgeHostRestart" in value && value.acknowledgeHostRestart !== true) return null;
  const ack = value.acknowledgeHostRestart === true ? { acknowledgeHostRestart: true as const } : {};
  if (!("requestId" in value || "offerId" in value)) return ack;
  return isUpdateId(requestId) && isUpdateId(offerId) ? { ...ack, requestId, offerId } : null;
}
export function parseConsoleUpdateOperation(value: unknown): ConsoleUpdateOperation | null {
  if (!record(value)) return null;
  const { operationId, serverId, generation, executor, fromVersion, targetVersion, startedAt, step, revision, stop, observedVersion, observedGeneration } = value;
  if (!isUpdateId(operationId) || !isUpdateId(serverId) || !isUpdateId(generation) || !isUpdateVersion(fromVersion) || !isUpdateVersion(targetVersion)
    || (executor !== "manager" && executor !== "worker") || !oneOf(steps, step) || typeof startedAt !== "string" || !Number.isFinite(Date.parse(startedAt))
    || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0
    || !oneOf(["not-requested", "requested", "confirmed", "unknown"] as const, stop)
    || (observedVersion !== undefined && !isUpdateVersion(observedVersion)) || (observedGeneration !== undefined && !isUpdateId(observedGeneration))) return null;
  const reason = oneOf(reasons, value.reason) ? value.reason : parseConsoleUpdateFailureReason(value.reason);
  if (value.reason !== undefined && (!reason || reason === "unknown" && value.reason !== "unknown")) return null;
  if (step === "completed" && (reason || !observedGeneration || observedGeneration === generation || observedVersion !== targetVersion || stop !== "confirmed")) return null;
  return { operationId, serverId, generation, executor, fromVersion, targetVersion, startedAt, step, revision, stop,
    ...(reason ? { reason } : {}), ...(observedVersion ? { observedVersion } : {}), ...(observedGeneration ? { observedGeneration } : {}) };
}
/** Legacy parsing must be selected explicitly, after compatible discovery without the capability. */
export function parseConsoleUpdateProgress(value: unknown, legacy = false): ConsoleUpdateProgressResponse | null {
  if (!record(value) || !oneOf(["idle", "running", "completed", "failed"] as const, value.state)) return null;
  const operation = parseConsoleUpdateOperation(value.operation);
  if (!operation && (value.operation !== undefined || !legacy && value.state !== "idle")) return null;
  if (operation) {
    const state = operation.step === "unconfirmed" ? "idle" : operation.step === "completed" || operation.step === "failed" ? operation.step : "running";
    if (state !== value.state || (value.targetVersion !== undefined && value.targetVersion !== operation.targetVersion)
      || (value.fromVersion !== undefined && value.fromVersion !== operation.fromVersion)) return null;
  }
  const { phase, startedAt, targetVersion, fromVersion, endpointChanged, failureStage } = value;
  const reason = parseConsoleUpdateFailureReason(value.reason);
  const oldConsoleOutcome = parseConsoleUpdateOldConsoleEnding(value.oldConsoleOutcome);
  const wait = parseConsoleLifecycleWait(value.wait);
  if (phase !== undefined && !oneOf(phases, phase) || startedAt !== undefined && (typeof startedAt !== "string" || !Number.isFinite(Date.parse(startedAt)))
    || targetVersion !== undefined && !isUpdateVersion(targetVersion) || fromVersion !== undefined && !isUpdateVersion(fromVersion)
    || endpointChanged !== undefined && typeof endpointChanged !== "boolean" || failureStage !== undefined && failureStage !== "preflight" && failureStage !== "handoff"
    || !legacy && ((value.wait !== undefined && !wait) || (value.reason !== undefined && value.reason !== reason)
      || (value.oldConsoleOutcome !== undefined && value.oldConsoleOutcome !== oldConsoleOutcome))) return null;
  return { state: value.state, ...(operation ? { operation } : {}), ...(phase ? { phase } : {}), ...(startedAt ? { startedAt } : {}),
    ...(targetVersion ? { targetVersion } : {}), ...(fromVersion ? { fromVersion } : {}), ...(endpointChanged ? { endpointChanged } : {}),
    ...(reason ? { reason } : {}), ...(oldConsoleOutcome ? { oldConsoleOutcome } : {}), ...(failureStage ? { failureStage } : {}), ...(wait ? { wait } : {}) };
}
export function parseConsoleUpdateApplyResponse(value: unknown, legacy = false): ConsoleUpdateApplyAcceptedResponse | null {
  if (!record(value) || (value.status !== "accepted" && value.status !== "delegated")) return null;
  if (legacy && value.operation === undefined) return { status: value.status };
  const operation = parseConsoleUpdateOperation(value.operation);
  if (!operation || (value.status === "accepted") !== (operation.executor === "worker")) return null;
  return { status: value.status, operation };
}
