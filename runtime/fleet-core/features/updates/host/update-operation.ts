import fs from "node:fs";
import path from "node:path";
import { ensureSafeDirectory, NOFOLLOW_FLAG, writeAtomicSync } from "@fleet-console/infra";
import {
  isUpdateId, parseConsoleUpdateOperation, type ConsoleUpdateOperation, type ConsoleUpdateProgressResponse,
} from "@fleet-console/protocol/features/updates/shared/contract";
import { CONSOLE_DATA_FILES } from "@fleet-console/protocol/lifecycle/console-data";
import { CONSOLE_UPDATE_OUTCOME_TTL_MS, readConsoleUpdateProgress, type ConsoleUpdateProgressStatus } from "./update-progress.js";

export interface OperationRecord {
  operation: ConsoleUpdateOperation;
  offer: string | null;
  requests: string[];
  claimDigest?: string;
  seq: number;
  endedAt?: number;
}
const MAX_RESULTS = 32;
export const MAX_REQUESTS = 128;

function load(raw: string, serverId: string): OperationRecord[] {
  const data = JSON.parse(raw);
  if (data?.v !== 1 || data.serverId !== serverId || !Array.isArray(data.records) || data.records.length > MAX_RESULTS) throw new Error("invalid_update_ledger");
  return data.records.map((row: OperationRecord, i: number) => {
    const operation = parseConsoleUpdateOperation(row.operation);
    if (!operation || operation.serverId !== serverId || !Array.isArray(row.requests) || row.requests.length > MAX_REQUESTS || !row.requests.every(isUpdateId)
      || row.offer !== null && !isUpdateId(row.offer) || !Number.isSafeInteger(row.seq) || row.seq < 0
      || row.claimDigest !== undefined && !/^[a-f0-9]{64}$/.test(row.claimDigest)
      || row.endedAt !== undefined && !Number.isFinite(row.endedAt) || i > 0 && row.endedAt === undefined
      || (row.endedAt !== undefined) !== ["failed", "completed", "unconfirmed"].includes(operation.step)) throw new Error("invalid_update_record");
    return { operation, offer: row.offer, requests: row.requests, seq: row.seq, claimDigest: row.claimDigest, endedAt: row.endedAt };
  });
}

// Only the lock-owning core writes this file. The independent worker writes update-progress.json.
export function createOperationLedger(dir: string, serverId: string, generation: string, version: string, invalidate: () => void) {
  const file = path.join(dir, CONSOLE_DATA_FILES.updateOperation);
  let records: OperationRecord[] = [];
  let snapshot: string | undefined;
  let damaged = false;
  function read(): string | undefined {
    let fd: number | undefined;
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > 512 * 1024) throw new Error("unsafe_update_ledger");
      fd = fs.openSync(file, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
      return fs.readFileSync(fd, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    } finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  function recent(): OperationRecord[] {
    return records.filter((r) => r.endedAt === undefined || Date.now() - r.endedAt <= CONSOLE_UPDATE_OUTCOME_TTL_MS);
  }
  function active() { return records[0]?.endedAt === undefined ? records[0] : undefined; }
  function save(record: OperationRecord): boolean {
    if (damaged) return false;
    try {
      ensureSafeDirectory(dir);
      if (read() !== snapshot) throw new Error("update_ledger_replaced");
      const next = [record, ...recent().filter((r) => r.operation.operationId !== record.operation.operationId)].slice(0, MAX_RESULTS);
      const raw = JSON.stringify({ v: 1, serverId, records: next });
      writeAtomicSync(file, raw, { mode: 0o600 });
      snapshot = raw;
      records = next;
    } catch {
      damaged = true;
      return false;
    }
    return true;
  }
  function change(row: OperationRecord, patch: Partial<ConsoleUpdateOperation>, extra: Partial<OperationRecord> = {}): boolean {
    if (records[0] !== row || row.endedAt !== undefined && row.operation.step !== "unconfirmed") return false;
    const operation = { ...row.operation, ...patch, revision: row.operation.revision + 1 };
    const terminal = ["completed", "failed", "unconfirmed"].includes(operation.step);
    if (!save({ ...row, ...extra, operation, ...(terminal ? { endedAt: row.endedAt ?? Date.now() } : {}) })) return false;
    if (terminal) invalidate();
    return true;
  }
  function worker(row: OperationRecord, failure?: ConsoleUpdateProgressStatus | null, settle = true): ConsoleUpdateProgressStatus | undefined {
    const op = row.operation;
    if (op.executor !== "worker") return;
    const match = (p: ConsoleUpdateProgressStatus) => p.operationId === op.operationId && p.generation === op.generation && p.serverId === op.serverId
      && p.targetVersion === op.targetVersion && p.fromVersion === op.fromVersion;
    const progress = failure && match(failure) ? failure : readConsoleUpdateProgress(dir, { ignoreOutcomeTtl: row.endedAt === undefined });
    if (!match(progress)) {
      if (settle && row.endedAt === undefined && op.generation !== generation) {
        change(row, { step: "unconfirmed", reason: "result_unconfirmed", observedGeneration: generation, observedVersion: version });
      }
      return;
    }
    if (!settle || row.endedAt !== undefined) return progress;
    const observed = op.generation !== generation ? { observedGeneration: generation, observedVersion: version } : {};
    if (progress.state === "completed") {
      if (observed.observedVersion === op.targetVersion) change(row, { step: "completed", ...observed, stop: "confirmed" });
      else change(row, { step: "unconfirmed", ...observed, reason: "version_mismatch", stop: "unknown" });
    } else if (progress.state === "failed") {
      change(row, { step: "failed", reason: progress.reason ?? "unknown", ...observed,
        stop: progress.failureStage ? "not-requested" : observed.observedGeneration ? "confirmed" : "unknown" });
    } else if (progress.state === "running" && progress.phase) {
      const step = progress.phase === "installing" ? "installing" : progress.phase === "starting-daemon" ? "starting"
        : progress.phase === "stopping-console" ? "stopping" : "preparing";
      const order = ["preparing", "stopping", "installing", "starting"];
      if (order.indexOf(step) > order.indexOf(op.step)) change(row, { step, stop: step === "stopping" ? "requested" : "confirmed" });
    }
    return progress;
  }
  /** The new version running here is the result itself. Its manager may have quit before it could report one. */
  function booted(op: ConsoleUpdateOperation): Partial<ConsoleUpdateOperation> {
    const observed = { observedGeneration: generation, observedVersion: version };
    return op.executor === "manager" && op.stop === "unknown" && op.targetVersion === version
      ? { step: "completed", reason: undefined, stop: "confirmed", ...observed }
      : { step: "unconfirmed", reason: op.reason ?? "result_unconfirmed", ...observed };
  }
  try {
    snapshot = read();
    if (snapshot !== undefined) records = load(snapshot, serverId);
    const row = active();
    const last = recent()[0];
    if (row && row.operation.generation !== generation) {
      if (row.operation.executor === "manager") {
        if (row.operation.step === "stopping") change(row, booted(row.operation));
        else change(row, { step: "failed", reason: "handoff_aborted" });
      } else if (!worker(row)) change(row, { step: "unconfirmed", reason: "result_unconfirmed", observedGeneration: generation, observedVersion: version });
    } else if (!row && last?.operation.step === "unconfirmed" && last.operation.generation !== generation) {
      // A manager that kept the original claim may reconnect after manual recovery of this same slot.
      change(last, booted(last.operation));
    }
  } catch { damaged = true; }
  return { active, recent, change, save, worker, damaged: () => damaged };
}

/** Only these fields are public, including when the worker predates operation identities. */
export function projectProgress(operation: ConsoleUpdateOperation | null, worker?: ConsoleUpdateProgressStatus): ConsoleUpdateProgressResponse {
  let result: ConsoleUpdateProgressResponse;
  if (!operation) {
    if (!worker || worker.operationId || worker.state === "idle") return { state: "idle" };
    const { state, startedAt, fromVersion, targetVersion } = worker;
    result = { state, startedAt, fromVersion, targetVersion };
  } else {
    const { step, startedAt, fromVersion, targetVersion } = operation;
    if (step === "unconfirmed") return { state: "idle", operation };
    const state = step === "completed" || step === "failed" ? step : "running";
    const phase = state !== "running" ? state : step === "stopping" ? "stopping-console" : step === "installing" ? "installing"
      : step === "starting" || step === "verifying" ? "starting-daemon" : "starting";
    result = { state, phase, startedAt, fromVersion, targetVersion, operation };
  }
  if (worker && worker.state === result.state) {
    if (worker.phase) result.phase = worker.phase;
    if (worker.wait) result.wait = worker.wait;
    if (worker.reason) result.reason = worker.reason;
    if (worker.description) result.description = worker.description;
    if (worker.failureStage) result.failureStage = worker.failureStage;
    if (worker.oldConsoleOutcome) result.oldConsoleOutcome = worker.oldConsoleOutcome;
    if (worker.endpointChanged) result.endpointChanged = true;
  }
  return result;
}
