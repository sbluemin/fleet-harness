import { useSyncExternalStore } from "react";
import type { ApiContractInfo } from "@fleet-console/protocol/api/contract";
import {
  isUpdateId, isUpdateVersion, parseConsoleUpdateApplyResponse, parseConsoleUpdateOperation, parseConsoleUpdateProgress,
  type ConsoleUpdateOperation, type ConsoleUpdateProgressResponse as Progress,
} from "@fleet-console/protocol/features/updates/shared/contract";
import { UPDATE_FAILED_CONSOLE_RETURN_MS } from "@fleet-console/protocol/lifecycle/update";
import { ApiError, checkConsoleUpdate, fetchObserverStatus } from "../../../core/client/src/integration/api.js";
import { deferConsoleReload, observeConsoleVersion, readCurrentContract, updateContract } from "../../../core/client/src/integration/console-version.js";
import { applyServerObserverStatus, getServerConsoleState, setServerConsoleState } from "../../../core/client/src/integration/store.js";
import { isServerBootAuthorized } from "../../../core/client/src/runtime/server-boot.js";
import { isConnectionStoppedError, MonitoringReadOnlyError, type ServerStore } from "../../../core/client/src/runtime/server-store.js";

interface Watch {
  connectionId: string;
  serverId: string;
  fromVersion: string;
  targetVersion: string;
  requestId: string | null;
  operation: ConsoleUpdateOperation | null;
  legacy: boolean;
  startedAt: string | null;
  since: number;
}

export interface UpdateProgressSnapshot {
  preparing: boolean;
  checking: boolean;
  watching: boolean;
  minimized: boolean;
  silentPastReturn: boolean;
  reconnecting: boolean;
  targetVersion: string | null;
  progress: Progress | null;
  outcome: "failed" | "completed" | "connected" | "unconfirmed" | null;
  error: string | null;
}

const IDLE: UpdateProgressSnapshot = {
  preparing: false, checking: false, watching: false, minimized: false, silentPastReturn: false,
  reconnecting: false, targetVersion: null, progress: null, outcome: null, error: null,
};
const POLL_MS = 1_500;
function watchKey(serverId: string) { return `fleet-console.update.watch.${serverId}`; }
const SEEN_KEY = "fleet-console.update.seen.v2";

/** 동의는 특정 표면에만 보관한다. 같은 버전이어도 후보·접속 세대가 바뀌면 재사용하지 않는다. */
export interface UpdateChallenge {
  contract: ApiContractInfo;
  offerId: string | null;
  requestId: string | null;
  targetVersion: string;
  remoteAck: boolean;
}

function matches(watch: Watch, op: ConsoleUpdateOperation): boolean {
  const previous = watch.operation;
  return watch.serverId === op.serverId && watch.fromVersion === op.fromVersion && watch.targetVersion === op.targetVersion
    && (!previous || previous.operationId === op.operationId && previous.generation === op.generation && previous.executor === op.executor);
}

function errorCode(error: unknown): string {
  if (error instanceof MonitoringReadOnlyError) return "monitoring_read_only";
  if (error instanceof ApiError && error.status === 401) return "unauthorized";
  if (error instanceof ApiError && error.status === 503) return "registry_unreachable";
  return "network_error";
}

function restore(server: ServerStore): Watch | null {
  try {
    const serverId = server.connection.contract.get()?.server.id;
    if (!serverId) return null;
    const value: Watch = JSON.parse(server.sessionStorage.get(watchKey(serverId)) ?? "null");
    if (value?.connectionId !== server.id || value.serverId !== serverId || !isUpdateId(value.serverId) || !isUpdateVersion(value.fromVersion)
      || !isUpdateVersion(value.targetVersion) || !Number.isFinite(value.since) || typeof value.legacy !== "boolean"
      || (value.requestId !== null && !isUpdateId(value.requestId)) || (!value.legacy && !value.operation && !value.requestId)) return null;
    const op = parseConsoleUpdateOperation(value.operation);
    if (value.operation && (!op || !matches(value, op))) return null;
    return { ...value, operation: op };
  } catch { return null; }
}

function createServerUpdateStore(server: ServerStore) {
  const listeners = new Set<() => void>();
  let state = IDLE;
  let watch = restore(server);
  let epoch = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let started = false;
  let posting = false;
  const connection = server.connection;
  if (watch) {
    deferConsoleReload(server, true);
    state = { ...state, watching: true, targetVersion: watch.targetVersion };
  }

  function publish(patch: Partial<UpdateProgressSnapshot>) {
    if (disposed) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }
  function bind(next: Watch | null) {
    const id = next?.serverId ?? watch?.serverId;
    watch = next;
    deferConsoleReload(server, !!watch);
    try { if (id) server.sessionStorage.set(watchKey(id), next ? JSON.stringify(next) : null); } catch { /* 이 탭에서 계속 지켜본다. */ }
  }
  function resultKey(progress: Progress | null) {
    return `${connection.contract.get()?.server.id}:${progress?.operation?.operationId ?? progress?.startedAt}`;
  }
  function seen(progress: Progress | null, write = false) {
    if (!progress?.operation && !progress?.startedAt) return false;
    try {
      if (write) server.storage.set(SEEN_KEY, resultKey(progress));
      return server.storage.get(SEEN_KEY) === resultKey(progress);
    } catch { return false; }
  }
  function finish(patch: Partial<UpdateProgressSnapshot>) {
    epoch++;
    clearTimeout(timer);
    clearTimeout(silence);
    silence = undefined;
    bind(null);
    publish({ ...IDLE, targetVersion: state.targetVersion, ...patch });
  }
  function mismatch() { finish({ error: "target_changed", outcome: "unconfirmed" }); }
  function uncertain(error = "result_unconfirmed", progress = state.progress) {
    publish({ preparing: false, watching: !!watch, progress, error, outcome: "unconfirmed", targetVersion: watch?.targetVersion ?? state.targetVersion });
  }
  function noteSilence() {
    if (!watch) return;
    if (!silence) silence = setTimeout(() => publish({ silentPastReturn: true }), UPDATE_FAILED_CONSOLE_RETURN_MS);
    if (!state.reconnecting) publish({ preparing: false, reconnecting: true, watching: true });
  }
  function schedule() {
    clearTimeout(timer);
    if (!disposed && watch && server.isOpen()) timer = setTimeout(hydrateUpdateProgress, POLL_MS);
  }

  async function poll(seq: number, signal: AbortSignal) {
    const contract = connection.contract.get();
    const mode = updateContract(contract);
    if (!contract || !mode) {
      if (watch) uncertain("invalid_update_response");
      return;
    }
    const serverId = contract.server.id;
    if (watch && watch.serverId !== serverId) return mismatch();
    const expected = watch;
    const operationId = expected?.operation?.operationId;
    const query = operationId ? `?operationId=${operationId}` : expected?.requestId ? `?requestId=${expected.requestId}` : "";
    const response = await server.request(`/api/v1/updates/progress${query}`, { cache: "no-store", signal });
    if (!response.ok) {
      if (disposed || seq !== epoch || !watch) return;
      if (response.status === 401 || response.status === 403) return uncertain("unauthorized");
      throw new ApiError(response.status, "progress_unavailable");
    }
    const legacy = expected?.legacy ?? mode === "legacy";
    const progress = parseConsoleUpdateProgress(await response.json().catch(() => null), legacy);
    if (disposed || seq !== epoch || !server.isOpen()) return;
    if (connection.contract.get()?.server.id !== serverId) return mismatch();
    if (!progress) {
      if (watch) uncertain("invalid_update_response");
      return;
    }
    clearTimeout(silence);
    silence = undefined;
    if (state.reconnecting) publish({ reconnecting: false, silentPastReturn: false });
    const op = progress.operation;
    if (op && (op.serverId !== serverId || expected && !matches(expected, op))) return mismatch();
    if (op && expected?.operation && (op.revision < expected.operation.revision
      || op.revision === expected.operation.revision && op.step !== expected.operation.step)) return schedule();
    if (!expected && progress.state !== "running" && op?.step !== "unconfirmed") {
      if (progress.state === "failed" && !seen(progress) && resultKey(state.progress) !== resultKey(progress)) {
        finish({ outcome: "failed", progress, targetVersion: progress.targetVersion ?? op?.targetVersion ?? null });
      }
      return;
    }
    if (op || !expected && progress.state === "running") {
      const fromVersion = op?.fromVersion ?? progress.fromVersion;
      const targetVersion = op?.targetVersion ?? progress.targetVersion;
      if (!fromVersion || !targetVersion) return uncertain("invalid_update_response");
      bind({ connectionId: server.id, serverId, legacy, requestId: expected?.requestId ?? null, fromVersion, targetVersion,
        operation: op ?? null, since: expected?.since ?? Date.now(), startedAt: progress.startedAt ?? null });
    }
    if (!watch) return;
    if (legacy && progress.state !== "idle") {
      if (progress.fromVersion !== watch.fromVersion || progress.targetVersion !== watch.targetVersion || !progress.startedAt
        || (watch.startedAt ? watch.startedAt !== progress.startedAt : Date.parse(progress.startedAt) < watch.since - 1000)) return uncertain();
      if (!watch.startedAt) bind({ ...watch, startedAt: progress.startedAt });
    }
    if (progress.state === "running") {
      publish({ progress, outcome: null, error: null, preparing: progress.wait === "update-preflight", watching: true, targetVersion: watch.targetVersion });
      return schedule();
    }
    if (progress.state === "failed") return finish({ outcome: "failed", progress });
    if (progress.state === "idle" && !legacy) {
      // 응답이 유실된 직후에는 예약도 늦을 수 있다. 다음 무효화에서도 같은 요청을 조회한다.
      return uncertain(op?.reason ?? state.error ?? "result_unconfirmed", progress);
    }
    // 구 위임은 결과를 증명할 수 없다. 실제 버전이 바뀔 때만 새 계약을 한 번 읽는다.
    if (legacy && progress.state === "idle" && contract.server.version !== watch.targetVersion) {
      uncertain();
      return;
    }
    const [fresh, status] = await Promise.all([readCurrentContract(server, signal), fetchObserverStatus(null, signal, server)]);
    if (disposed || seq !== epoch || !watch || !server.isOpen()) return;
    if (!fresh || !updateContract(fresh)) return uncertain("invalid_update_response");
    if (fresh.server.id !== watch.serverId || connection.contract.get()?.server.id !== watch.serverId) return mismatch();
    applyServerObserverStatus(server, status);
    if (fresh.server.version !== watch.targetVersion || status.version !== watch.targetVersion) return uncertain("version_mismatch", progress);
    if (!legacy && (updateContract(fresh) !== "current" || !status.updatePolicy || op?.step !== "completed"
      || !op.observedGeneration || op.observedGeneration === op.generation || op.observedVersion !== watch.targetVersion)) return uncertain();
    seen(progress, true);
    finish({ outcome: legacy ? "connected" : "completed", progress });
    observeConsoleVersion(status.version, undefined, server, fresh);
  }

  function hydrateUpdateProgress() {
    if (disposed || posting || state.checking || !isServerBootAuthorized(server)) return;
    if (!started && !watch) {
      const saved = restore(server);
      if (saved) {
        bind(saved);
        publish({ watching: true, targetVersion: saved.targetVersion });
      }
    }
    started = true;
    clearTimeout(timer);
    if (!server.isOpen()) return noteSilence();
    const seq = ++epoch;
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 5000);
    void poll(seq, abort.signal).catch(() => {
      if (disposed || seq !== epoch || !watch) return;
      noteSilence();
      schedule();
    }).finally(() => clearTimeout(timeout));
  }

  async function refresh(force: boolean) {
    if (disposed || !server.isOpen() || posting || state.checking) return;
    if (watch) {
      if (state.outcome !== "unconfirmed" || state.progress?.state !== "idle" || state.progress.operation) return hydrateUpdateProgress();
      // 명시적 재확인에서만 미일치·만료된 조회를 내려놓는다. 새 적용은 별도 사용자 동작이다.
      finish({ outcome: "unconfirmed" });
    }
    const contract = connection.contract.get();
    if (!contract || !updateContract(contract)) return publish({ error: "invalid_update_response" });
    if (force && server.isReadOnly()) return publish({ error: "monitoring_read_only" });
    const seq = ++epoch;
    seen(state.progress, true);
    publish({ ...IDLE, checking: true });
    try {
      if (force) {
        const check = await checkConsoleUpdate(server);
        if (disposed || seq !== epoch) return;
        if (connection.contract.get()?.server.id !== contract.server.id) return mismatch();
        setServerConsoleState(server, { updateAvailable: check.updateAvailable, latestVersion: check.latestVersion ?? null,
          shellUpdateRequired: !!check.shellUpdateRequired, updatePolicy: check.updatePolicy ?? null, updateServerId: contract.server.id });
      } else {
        const status = await fetchObserverStatus(null, undefined, server);
        if (disposed || seq !== epoch) return;
        if (connection.contract.get()?.server.id !== contract.server.id) return mismatch();
        applyServerObserverStatus(server, status);
      }
      publish({ checking: false });
      if (getServerConsoleState(server).updatePolicy?.operationId) hydrateUpdateProgress();
    } catch (error) {
      if (seq === epoch) publish({ checking: false, error: errorCode(error) });
    }
  }

  async function requestConsoleUpdate(confirmation?: UpdateChallenge): Promise<UpdateChallenge | null> {
    if (disposed || posting || watch || state.checking || !server.isOpen()) return null;
    const { version, latestVersion, updateAvailable, updatePolicy, updateServerId, channel, shellUpdateRequired } = getServerConsoleState(server);
    const contract = connection.contract.get();
    const mode = updateContract(contract);
    const legacy = mode === "legacy";
    const reject = (error: string) => { publish({ error }); return null; };
    if (!contract || !mode || !legacy && !updatePolicy) return reject("invalid_update_response");
    if (contract.server.id !== updateServerId || contract.server.version !== version) return reject("target_changed");
    if (server.isReadOnly()) return reject("monitoring_read_only");
    if (channel === "local") return reject("local_channel");
    if (legacy && connection.accessPath === "wsl") return reject("migrate_legacy");
    if (shellUpdateRequired) return reject("shell_update_required");
    if (!legacy && updatePolicy?.block) return reject(updatePolicy.block);
    if (!updateAvailable || !isUpdateVersion(latestVersion)) return reject("update_not_available");
    const offerId = legacy ? null : updatePolicy?.offerId ?? null;
    if (!legacy && !offerId) return reject("invalid_update_response");
    if (confirmation && (confirmation.contract !== contract || confirmation.offerId !== offerId || confirmation.targetVersion !== latestVersion)) return reject("target_changed");
    const attempt = confirmation ?? { contract, offerId, targetVersion: latestVersion, requestId: legacy ? null : crypto.randomUUID(), remoteAck: legacy };
    if (!confirmation && (legacy || !updatePolicy?.requiresHostRestartAck)) return attempt;
    const body = { ...(offerId ? { offerId, requestId: attempt.requestId } : {}), ...(confirmation?.remoteAck ? { acknowledgeHostRestart: true } : {}) };
    started = posting = true;
    const seq = ++epoch;
    clearTimeout(timer);
    publish({ ...IDLE, preparing: true, targetVersion: latestVersion });
    const pending: Watch = { connectionId: server.id, serverId: contract.server.id, fromVersion: version, targetVersion: latestVersion,
      operation: null, requestId: attempt.requestId, since: Date.now(), startedAt: null, legacy };
    bind(pending);
    const follow = (operation: ConsoleUpdateOperation | null, error: string | null) => {
      if (operation && !matches(pending, operation)) return mismatch();
      bind({ ...pending, operation });
      publish({ preparing: false, watching: true, error, progress: operation ? { state: "running", operation } : null });
      posting = false;
      hydrateUpdateProgress();
    };
    try {
      const response = await server.request("/api/v1/updates/apply", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const value = await response.json().catch(() => null);
      if (disposed || seq !== epoch) return null;
      if (connection.contract.get()?.server.id !== pending.serverId) { mismatch(); return null; }
      if (response.status === 409 && value?.error === "host_restart_confirmation_required" && !confirmation?.remoteAck) {
        finish({ targetVersion: null });
        return { ...attempt, remoteAck: true };
      }
      const join = response.status === 409 && value?.error === "update_already_in_progress";
      if (response.status === 202 || join) {
        const accepted = join ? null : parseConsoleUpdateApplyResponse(value, legacy);
        const op = join ? parseConsoleUpdateOperation(value.operation) : accepted?.operation;
        follow(op ?? null, op || legacy && (accepted || join) ? null : "invalid_update_response");
      } else {
        if (!legacy && (response.ok || response.status >= 500 && !value?.error)) {
          follow(null, "invalid_update_response");
          return null;
        }
        const op = parseConsoleUpdateOperation(value?.operation);
        if (op && !matches(pending, op)) { mismatch(); return null; }
        const progress = response.status === 503 && value?.error === "update_worker_unavailable" && value.progress
          ? parseConsoleUpdateProgress({ ...value.progress, ...(op ? { operation: op } : {}) }, legacy) : null;
        const failure = progress?.state === "failed" && progress.phase === "failed" && progress.startedAt
          && progress.fromVersion === version && progress.targetVersion === latestVersion ? progress : null;
        const error = response.status === 401 ? "unauthorized" : typeof value?.error === "string" ? value.error : "invalid_update_response";
        finish({ error, progress: failure, outcome: "failed" });
      }
    } catch (error) {
      if (!disposed && seq === epoch) {
        if (error instanceof MonitoringReadOnlyError) finish({ error: "monitoring_read_only" });
        else if (isConnectionStoppedError(error)) uncertain(connection.status.get() === "unauthorized" ? "unauthorized" : "offline");
        else follow(null, "network_error"); // POST가 도착했을 수 있다. 재전송 대신 요청 ID로만 회수한다.
      }
    } finally { posting = false; }
    return null;
  }

  const unsubscribe = server.subscribeStatus((status) => {
    if (!started && !watch) return;
    if (status === "open") hydrateUpdateProgress();
    else { clearTimeout(timer); noteSilence(); }
  });
  const changed = connection.contract.subscribe(() => {
    if (watch && connection.contract.get() && connection.contract.get()?.server.id !== watch.serverId) mismatch();
    else if (watch && server.isOpen()) hydrateUpdateProgress();
  });
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    requestConsoleUpdate, hydrateUpdateProgress, refresh,
    dismiss() {
      if (watch) publish({ minimized: true });
      else if (!state.checking) { seen(state.progress, true); publish(IDLE); }
    },
    dispose() { disposed = true; epoch++; clearTimeout(timer); clearTimeout(silence); unsubscribe(); changed(); listeners.clear(); },
  };
}

export type ServerUpdateStore = ReturnType<typeof createServerUpdateStore>;
export function getServerUpdateStore(server: ServerStore): ServerUpdateStore {
  return server.retain("updates", () => createServerUpdateStore(server), (instance) => instance.dispose());
}

const empty = () => IDLE;
const noop = () => () => undefined;
export function useUpdateProgress(server: ServerStore | null): UpdateProgressSnapshot {
  const store = server && getServerUpdateStore(server);
  return useSyncExternalStore(store?.subscribe ?? noop, store?.getSnapshot ?? empty, store?.getSnapshot ?? empty);
}
