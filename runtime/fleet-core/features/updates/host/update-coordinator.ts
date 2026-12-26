import { createHash, randomUUID } from "node:crypto";
import type { ConsoleReleaseManifest } from "@fleet-console/protocol/release";
import { isVersionGreater } from "@fleet-console/updates";
import type {
  ConsoleUpdateApplyBody, ConsoleUpdateApplyError, ConsoleUpdateOperation, ConsoleUpdatePolicy, ConsoleUpdateStatus,
  UpdateReason, UpdateBlock,
} from "@fleet-console/protocol/features/updates/shared/contract";
import {
  UPDATE_MANAGER_CLAIM_MS, UPDATE_MANAGER_COMMIT_MS, UPDATE_MANAGER_LEASE_MS, UPDATE_MANAGER_STOP_ACK_MS,
  type UpdateManagerLease, type UpdateManagerRole, type UpdateManagerOffer, type UpdateManagerClaim,
  type UpdateManagerProgress, type UpdateManagerResult,
} from "@fleet-console/protocol/features/updates/shared/manager";
import type { UpdateInstallation } from "./installation.js";
import { createOperationLedger, MAX_REQUESTS, projectProgress, type OperationRecord } from "./update-operation.js";
import { readConsoleUpdateProgress, type ConsoleUpdateProgressStatus } from "./update-progress.js";

interface CoordinatorDeps {
  dir: string;
  serverId: string;
  version: string;
  channel: string;
  installation: UpdateInstallation;
  latest(): ConsoleReleaseManifest | null;
  unavailable(): boolean;
  invalidate(): void;
  failure(): ConsoleUpdateProgressStatus | null;
  now?: () => number;
}
export interface Stream {
  send(kind: "offer" | "cancel" | "snapshot", data: UpdateManagerOffer | null): void;
  close(): void;
}
interface Lease extends UpdateManagerLease {
  instanceId: string;
  deadline: number;
  stream?: Stream;
}
interface Handoff {
  id: string;
  deadline: number;
  ready: (error?: ConsoleUpdateApplyError) => void;
  decision?: (commit: boolean) => void;
  committed: boolean;
  cancelled: () => void;
}
function defer<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
const digest = (id: string) => createHash("sha256").update(id).digest("hex");

/** One instance per live Console. All admission and state changes are synchronous, including the durable CAS before a stop. */
export function createUpdateCoordinator(deps: CoordinatorDeps) {
  const { dir, serverId, version, installation, invalidate } = deps;
  const now = deps.now ?? (() => performance.now());
  const generation = randomUUID();
  let role = installation.role;
  let lease: Lease | undefined;
  let handoff: Handoff | undefined;
  let quarantineAt = Infinity;
  // Until abort or commit settles, only the parent can conclude a worker attempt.
  let preparingWorker: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  let candidate: { key: string; id: string } | undefined;
  const ledger = createOperationLedger(dir, serverId, generation, version, () => { candidate = undefined; invalidate(); });

  function schedule() {
    clearTimeout(timer);
    const deadline = Math.min(lease?.deadline ?? Infinity, handoff?.deadline ?? Infinity, quarantineAt);
    if (Number.isFinite(deadline)) timer = setTimeout(expire, Math.max(1, Math.ceil(deadline - now()))).unref();
  }
  function cancel(reason: ConsoleUpdateApplyError, failure: UpdateReason = reason) {
    const pending = handoff;
    handoff = undefined;
    const row = ledger.active();
    if (row?.operation.executor === "manager" && row.operation.step !== "stopping") {
      ledger.change(row, { step: "failed", reason: failure });
    }
    pending?.ready(reason);
    pending?.decision?.(false);
    pending?.cancelled();
    if (pending) lease?.stream?.send("cancel", null);
    schedule();
  }
  function disconnect() {
    const current = lease;
    const row = ledger.active();
    if (current && row?.operation.executor === "manager" && row.operation.step === "stopping") {
      // This core may still be alive after the ACK. Until a result or another verified boot, no new stop.
      quarantineAt = now() + UPDATE_MANAGER_STOP_ACK_MS;
    }
    lease = undefined;
    candidate = undefined;
    cancel("manager_unavailable", handoff?.committed ? "manager_lost" : "manager_unavailable");
    current?.stream?.close();
    if (current) invalidate();
  }
  function expire() {
    if (lease && lease.deadline <= now()) disconnect();
    if (handoff && handoff.deadline <= now()) cancel("manager_timeout");
    if (quarantineAt <= now()) {
      quarantineAt = Infinity;
      const row = ledger.active();
      if (row?.operation.executor === "manager" && row.operation.step === "stopping") {
        ledger.change(row, { step: "unconfirmed", reason: "result_unconfirmed", observedGeneration: generation, observedVersion: version });
      }
    }
    schedule();
  }
  function dispose() {
    disconnect();
    clearTimeout(timer);
    quarantineAt = Infinity;
  }
  function valid(id: string) {
    expire();
    return lease?.leaseId === id && !ledger.damaged();
  }
  function register(requested: UpdateManagerRole, instanceId: string, leaseId?: string): UpdateManagerLease | null {
    expire();
    if (ledger.damaged() || !installation.verified || !installation.protected || (role && role !== requested) || (requested === "home" && !installation.homeSource)) return null;
    if (lease ? lease.instanceId !== instanceId || lease.leaseId !== leaseId : leaseId !== undefined) return null;
    role = requested;
    if (!lease) {
      lease = { instanceId, leaseId: randomUUID(), generation, serverId, expiresInMs: UPDATE_MANAGER_LEASE_MS, deadline: now() + UPDATE_MANAGER_LEASE_MS };
      candidate = undefined;
      invalidate();
    } else lease.deadline = now() + UPDATE_MANAGER_LEASE_MS;
    schedule();
    return { leaseId: lease.leaseId, generation, serverId, expiresInMs: UPDATE_MANAGER_LEASE_MS };
  }
  function subscribe(id: string, stream: Stream) {
    if (!valid(id) || !lease || lease.stream) return false;
    lease.stream = stream;
    stream.send("snapshot", null);
    invalidate();
    return true;
  }
  function managerBlock(): UpdateBlock | null {
    if (!installation.verified || ledger.damaged()) return "unverified_installation";
    if (!installation.protected) return null;
    const latest = ledger.recent()[0]?.operation;
    if (latest?.step === "unconfirmed" && latest.generation === generation) return "manager_busy";
    if (!role || role === "home" && !installation.homeSource) return "shell_update_required";
    return lease?.stream ? null : "manager_unavailable";
  }
  function offer(manifest = deps.latest()): string | null {
    if (!manifest) { candidate = undefined; return null; }
    const key = JSON.stringify([serverId, generation, deps.channel, version, manifest.version, manifest.tarball.sha256, manifest.tarball.size, role, lease?.leaseId]);
    if (candidate?.key !== key) candidate = { key, id: randomUUID() };
    return candidate.id;
  }
  function policy(status: ConsoleUpdateStatus, requiresHostRestartAck: boolean): ConsoleUpdateStatus {
    expire();
    const current = ledger.active();
    if (current && current.operation.operationId !== preparingWorker) ledger.worker(current, deps.failure());
    const active = ledger.active();
    const gate = managerBlock();
    const block = deps.channel === "local" ? "local_channel" : active ? "update_already_in_progress" : gate
      ?? (deps.unavailable() ? "registry_unreachable" : !status.updateAvailable || !deps.latest() ? "update_not_available" : null);
    const updatePolicy: ConsoleUpdatePolicy = {
      installation: !installation.verified ? "unknown" : !installation.protected ? "standalone" : role === "home" ? "desktop-home" : role === "wsl" ? "desktop-wsl"
        // Mobile apps already released refuse a policy that names an installation they do not know.
        : "desktop-unknown",
      manager: !installation.protected ? "not-required" : gate === "shell_update_required" ? "unsupported" : gate ? "unavailable" : "ready",
      requiresHostRestartAck, block, offerId: active ? active.offer : offer(), operationId: active?.operation.operationId ?? null,
    };
    return { updateAvailable: status.updateAvailable, ...(status.latestVersion ? { latestVersion: status.latestVersion } : {}),
      ...(gate === "shell_update_required" && status.updateAvailable ? { shellUpdateRequired: true } : {}), updatePolicy };
  }
  function reserve(body: ConsoleUpdateApplyBody): { operation: ConsoleUpdateOperation; error?: undefined } | { error: ConsoleUpdateApplyError; operation?: ConsoleUpdateOperation } {
    expire();
    if (ledger.damaged()) return { error: "console_not_ready" };
    const { requestId, offerId } = body;
    const current = ledger.active();
    if (current && current.operation.operationId !== preparingWorker) ledger.worker(current, deps.failure());
    const prior = requestId && ledger.recent().find((r) => r.requests.includes(requestId));
    const row = prior || ledger.active();
    if (row) {
      if (offerId && row.offer !== offerId) return { error: "target_changed" };
      if (!prior && requestId && row.requests.length < MAX_REQUESTS && !ledger.save({ ...row, requests: [...row.requests, requestId] })) return { error: "console_not_ready" };
      return { error: "update_already_in_progress", operation: row.operation };
    }
    const gate = managerBlock();
    if (gate) return { error: gate };
    const manifest = deps.latest();
    const id = offer(manifest);
    if (offerId && offerId !== id) return { error: "target_changed" };
    const operation: ConsoleUpdateOperation = {
      operationId: randomUUID(), generation, serverId, fromVersion: version, targetVersion: manifest?.version ?? version,
      startedAt: new Date().toISOString(), step: "preparing", revision: 1, stop: "not-requested", executor: installation.protected ? "manager" : "worker",
    };
    if (!ledger.save({ operation, offer: id, requests: requestId ? [requestId] : [], seq: 0 })) return { error: "console_not_ready" };
    if (operation.executor === "worker") preparingWorker = operation.operationId;
    invalidate();
    return { operation };
  }
  function find(id: string) { return ledger.recent().find((r) => r.operation.operationId === id); }
  function fail(id: string, reason: UpdateReason) {
    const row = ledger.active();
    if (row?.operation.operationId === id && row.operation.step !== "stopping") {
      if (handoff) cancel("manager_unavailable", reason);
      else ledger.change(row, { step: "failed", reason });
    }
    return find(id)?.operation;
  }
  function verify(id: string, manifest: ConsoleReleaseManifest | null): ConsoleUpdateApplyError | null {
    expire();
    const row = ledger.active();
    if (!row || row.operation.operationId !== id) return "target_changed";
    if (!manifest || !isVersionGreater(manifest.version, version)) return row.offer ? "target_changed" : "update_not_available";
    if (row.offer && row.offer !== offer(manifest)) return "target_changed";
    if (!row.offer && !ledger.change(row, { targetVersion: manifest.version }, { offer: offer(manifest) })) return "console_not_ready";
    return managerBlock();
  }
  function delegate(id: string) {
    const row = ledger.active();
    const manifest = deps.latest();
    if (!row || row.operation.operationId !== id || !lease?.stream || !manifest || !ledger.change(row, { step: "awaiting-manager" })) return null;
    const cancelled = defer<void>();
    const claimed = defer<ConsoleUpdateApplyError | undefined>();
    handoff = { id, deadline: now() + UPDATE_MANAGER_CLAIM_MS, ready: claimed.resolve, cancelled: cancelled.resolve, committed: false };
    schedule();
    lease.stream.send("offer", { generation, operationId: id, fromVersion: version, targetVersion: manifest.version, remainingMs: UPDATE_MANAGER_CLAIM_MS,
      sha256: manifest.tarball.sha256, size: manifest.tarball.size });
    return { claimed: claimed.promise, cancelled: cancelled.promise };
  }
  function claim(binding: UpdateManagerClaim): Promise<boolean> | null {
    if (!valid(binding.leaseId) || !lease?.stream || !handoff || handoff.id !== binding.operationId || binding.generation !== generation) return null;
    const row = ledger.active();
    if (!row || row.operation.step !== "awaiting-manager" || row.claimDigest) return null;
    if (verify(handoff.id, deps.latest()) || !ledger.change(row, { step: "claimed" }, { claimDigest: digest(binding.claimId) })) {
      cancel("target_changed");
      return null;
    }
    const decision = defer<boolean>();
    handoff.deadline = now() + UPDATE_MANAGER_COMMIT_MS;
    handoff.decision = decision.resolve;
    schedule();
    handoff.ready();
    return decision.promise;
  }
  function commit(id: string) {
    expire();
    if (!handoff || handoff.id !== id || !handoff.decision || handoff.committed || verify(id, deps.latest())) return false;
    handoff.committed = true;
    handoff.deadline = Infinity;
    handoff.decision(true);
    schedule();
    return true;
  }
  function matches(row: OperationRecord, input: UpdateManagerClaim) {
    return row.operation.generation === input.generation && row.operation.operationId === input.operationId && row.claimDigest === digest(input.claimId);
  }
  function advance(input: UpdateManagerProgress) {
    if (!valid(input.leaseId) || !lease?.stream || !handoff?.committed) return false;
    const row = ledger.active();
    if (!row || !matches(row, input) || input.seq <= row.seq || verify(input.operationId, deps.latest()) || deps.unavailable()) return false;
    if (input.step === "downloading") return row.operation.step === "claimed" && ledger.change(row, { step: "downloading" }, { seq: input.seq });
    if (row.operation.step !== "downloading" || lease.deadline - now() < UPDATE_MANAGER_STOP_ACK_MS) return false;
    if (!ledger.change(row, { step: "stopping", stop: "unknown" }, { seq: input.seq })) return false;
    handoff = undefined; // losing the old listener after this boundary is expected
    return valid(input.leaseId);
  }
  function result(input: UpdateManagerResult) {
    if (!valid(input.leaseId) || !lease?.stream) return false;
    const row = find(input.operationId);
    if (!row || row.operation.executor !== "manager" || row.operation.generation !== input.generation) return false;
    const { step, reason } = input;
    if (row.operation.step === "awaiting-manager" && step === "failed" && reason && handoff?.id === input.operationId) {
      cancel(reason === "manager_busy" || reason === "shell_update_required" ? reason : "target_changed", reason);
      return true;
    }
    if (!matches(row, input)) return false;
    if (row.endedAt !== undefined && row.operation.step !== "unconfirmed") return row.operation.step === step && row.operation.reason === reason;
    if (generation === input.generation) {
      if (row.operation.step === "unconfirmed" && step === "failed" && reason) return ledger.change(row, { step, reason });
      if (step !== "failed" || !reason || !handoff?.committed && row.operation.step !== "stopping") return false;
      cancel("manager_unavailable", reason);
      return row.operation.step === "stopping" ? ledger.change(row, { step, reason }) : !ledger.damaged();
    }
    if (row.operation.step !== "unconfirmed" || row.operation.stop !== "unknown" || row.operation.observedGeneration !== generation
      || step === "completed" && version !== row.operation.targetVersion) return false;
    return ledger.change(row, { step, reason, stop: "confirmed", observedGeneration: generation, observedVersion: version });
  }
  function progress(operationId?: string, requestId?: string) {
    expire();
    const row = ledger.recent().find((r) => operationId ? r.operation.operationId === operationId : !requestId || r.requests.includes(requestId));
    if (!row) {
      if (operationId || requestId || ledger.damaged()) return { state: "idle" };
      return projectProgress(null, readConsoleUpdateProgress(dir));
    }
    const worker = ledger.worker(row, deps.failure(), preparingWorker !== row.operation.operationId);
    return projectProgress(find(row.operation.operationId)?.operation ?? row.operation, worker);
  }
  return { register, valid, subscribe, disconnect, dispose, policy, reserve, verify, delegate, claim, commit, advance, result, fail, find, progress,
    workerSettled: (id: string) => { if (preparingWorker === id) preparingWorker = undefined; },
    release: (id: string) => { if (!valid(id)) return false; disconnect(); return true; },
    lostClaim: (id: string) => { if (handoff?.id === id && !handoff.committed) cancel("manager_unavailable"); },
    lostStream: (stream: Stream) => { if (stream === lease?.stream) disconnect(); }, damaged: ledger.damaged };
}
export type UpdateCoordinator = ReturnType<typeof createUpdateCoordinator>;
