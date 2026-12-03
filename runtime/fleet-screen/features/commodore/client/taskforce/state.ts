import { useCallback, useSyncExternalStore } from "react";
import { subscribe as subscribeConsoleStore } from "../../../../core/client/src/integration/store.js";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { getTransitionalServer } from "../../../../core/client/src/runtime/transitional/index.js";
import type { CommodoreClientDeps } from "../deps.js";
import { post } from "../request.js";
import { MAX_TASKFORCE_LEDGER_PAGE, TASKFORCE_ROUTE_NAMES, type TaskforceEvent, type TaskforceJudgingStatus, type TaskforceLedgerEntry, type TaskforceLedgerPage, type TaskforceState, type TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";

export const TASKFORCES_RETAIN_KEY = "commodore:taskforces";

type Snapshot = {
  readonly state?: TaskforceState;
  readonly entries: readonly TaskforceLedgerEntry[];
  readonly judging: readonly string[];
  readonly judgingAt: number;
  readonly hasMore: boolean;
  readonly loaded: boolean;
  readonly error: boolean;
  readonly actionEntries: readonly TaskforceLedgerEntry[];
  readonly actionsLoaded: boolean;
  readonly actionsLoading: boolean;
  readonly actionsError: boolean;
};
const EMPTY: Snapshot = { entries: [], judging: [], judgingAt: -1, hasMore: false, loaded: false, error: false, actionEntries: [], actionsLoaded: false, actionsLoading: false, actionsError: false };
type ReadResult = TaskforceLedgerPage & { readonly taskforce: TaskforceState; readonly judging: TaskforceJudgingStatus };

// useSyncExternalStore 스냅숏은 같은 상태에 같은 객체여야 한다 — 매번 새 객체를 내면 렌더가 끝없이 되풀이된다.
const EXPERIMENT_UNKNOWN = { known: false, enabled: false } as const;
const EXPERIMENT_OFF = { known: true, enabled: false } as const;
const EXPERIMENT_ON = { known: true, enabled: true } as const;

interface TaskforcesBucket {
  readonly snapshots: Map<string, Snapshot>;
  readonly removed: Set<string>;
  summaries: readonly TaskforceSummary[];
  version: number;
  refreshFlight: Promise<void> | null;
  readonly flights: Map<string, Promise<void>>;
  /** TF 실험 — 사령관 실험 위에서 돌아가는 옵트인이다. 읽기 전에는 꺼져 있는 것으로 다룬다. */
  taskforceEnabledSnapshot: boolean;
  taskforceExperimentsKnown: boolean;
  retryTimer: ReturnType<typeof setTimeout> | null;
  readonly listeners: Set<() => void>;
  disposed: boolean;
}

function createTaskforcesBucket(): TaskforcesBucket {
  return {
    snapshots: new Map(),
    removed: new Set(),
    summaries: [],
    version: 0,
    refreshFlight: null,
    flights: new Map(),
    taskforceEnabledSnapshot: false,
    taskforceExperimentsKnown: false,
    retryTimer: null,
    listeners: new Set(),
    disposed: false,
  };
}

function disposeTaskforcesBucket(bucket: TaskforcesBucket): void {
  bucket.disposed = true;
  if (bucket.retryTimer !== null) {
    clearTimeout(bucket.retryTimer);
    bucket.retryTimer = null;
  }
  bucket.refreshFlight = null;
  bucket.flights.clear();
  bucket.snapshots.clear();
  bucket.removed.clear();
  bucket.summaries = [];
  bucket.taskforceEnabledSnapshot = false;
  bucket.taskforceExperimentsKnown = false;
  bucket.listeners.clear();
}

/** 호스트 앱(`App`) 설치 수명 동안 공유되는 능력 객체 — M1-다 전환에서 앱이 유지되므로 모듈 단위로 보관한다. */
let installedDeps: CommodoreClientDeps | null = null;
const activeListeners = new Set<() => void>();
const unboundBucket = createTaskforcesBucket();
let lastNotifiedServer: ServerStore | null | undefined = undefined;
let consoleWatcherInstalled = false;

function ensureConsoleSwitchWatcher(): void {
  if (consoleWatcherInstalled) return;
  consoleWatcherInstalled = true;
  try {
    subscribeConsoleStore(() => {
      const active = getTransitionalServer();
      if (active !== lastNotifiedServer) {
        notifyTaskforcesActiveServerChanged();
      }
    });
  } catch {
    /* partial mock of integration/store in isolated tests */
  }
}

function resolveBucket(target?: ServerStore | null): { readonly bucket: TaskforcesBucket; readonly server: ServerStore | null } {
  ensureConsoleSwitchWatcher();
  const server = target === undefined ? getTransitionalServer() : target;
  if (!server) return { bucket: unboundBucket, server: null };
  const bucket = server.retain(TASKFORCES_RETAIN_KEY, createTaskforcesBucket, disposeTaskforcesBucket);
  return { bucket, server };
}

function emitBucket(bucket: TaskforcesBucket, server: ServerStore | null): void {
  if (bucket.disposed) return;
  bucket.version += 1;
  const isActive = server === getTransitionalServer();
  if (isActive) lastNotifiedServer = server;
  const notified = new Set<() => void>();
  for (const listener of [...bucket.listeners]) {
    notified.add(listener);
    listener();
  }
  if (isActive) {
    for (const listener of [...activeListeners]) {
      if (!notified.has(listener)) listener();
    }
  }
}

/**
 * 활성 서버 전환 시 TF 목록·원장 구독자를 깨워 새 서버의 보존 상태를 즉시 읽게 한다.
 * 전환 알림 중에는 서버 HTTP 호출을 일으키지 않는다.
 */
export function notifyTaskforcesActiveServerChanged(): void {
  lastNotifiedServer = getTransitionalServer();
  const { bucket } = resolveBucket();
  if (!bucket.disposed && installedDeps) {
    bucket.taskforceEnabledSnapshot = installedDeps.experiments.read()?.taskforce === true;
    bucket.taskforceExperimentsKnown = (installedDeps.experiments.read() ?? null) !== null;
  }
  for (const listener of [...activeListeners]) listener();
}

function subscribeServerBucket(contextServer: ServerStore | null, listener: () => void): () => void {
  ensureConsoleSwitchWatcher();
  activeListeners.add(listener);
  const bucket = contextServer ? resolveBucket(contextServer).bucket : null;
  bucket?.listeners.add(listener);
  return () => {
    activeListeners.delete(listener);
    bucket?.listeners.delete(listener);
  };
}

function readBucketTaskforce(bucket: TaskforcesBucket, id: string): Snapshot {
  return bucket.snapshots.get(id) ?? EMPTY;
}

function readBucketExperiment(bucket: TaskforcesBucket): { readonly known: boolean; readonly enabled: boolean } {
  return !bucket.taskforceExperimentsKnown ? EXPERIMENT_UNKNOWN : bucket.taskforceEnabledSnapshot ? EXPERIMENT_ON : EXPERIMENT_OFF;
}

export function readTaskforceExperiment(): { readonly known: boolean; readonly enabled: boolean } {
  return readBucketExperiment(resolveBucket().bucket);
}
/** TF가 켜져 있는가 — 꺼져 있으면 사이드바 행·만들기 입구가 숨고 판단이 멈춘다. */
export function useTaskforceExperiment(): { readonly known: boolean; readonly enabled: boolean } {
  const contextServer = useOptionalActiveServerStore();
  const subscribe = useCallback((listener: () => void) => subscribeServerBucket(contextServer, listener), [contextServer]);
  const getSnapshot = useCallback(() => readBucketExperiment(resolveBucket(contextServer ?? undefined).bucket), [contextServer]);
  return useSyncExternalStore(subscribe, getSnapshot, () => EXPERIMENT_UNKNOWN);
}
export const subscribeTaskforces = (listener: () => void): (() => void) => {
  ensureConsoleSwitchWatcher();
  activeListeners.add(listener);
  return () => { activeListeners.delete(listener); };
};
export const readTaskforces = (): readonly TaskforceSummary[] => resolveBucket().bucket.summaries;
export const wasTaskforceRemoved = (id: string): boolean => resolveBucket().bucket.removed.has(id);
export const readTaskforce = (id: string): Snapshot => readBucketTaskforce(resolveBucket().bucket, id);
export function useTaskforces(): readonly TaskforceSummary[] {
  const contextServer = useOptionalActiveServerStore();
  const subscribe = useCallback((listener: () => void) => subscribeServerBucket(contextServer, listener), [contextServer]);
  const getSnapshot = useCallback(() => resolveBucket(contextServer ?? undefined).bucket.summaries, [contextServer]);
  return useSyncExternalStore(subscribe, getSnapshot, () => []);
}
export function useTaskforce(id: string): Snapshot {
  const contextServer = useOptionalActiveServerStore();
  const subscribe = useCallback((listener: () => void) => subscribeServerBucket(contextServer, listener), [contextServer]);
  const getSnapshot = useCallback(() => readBucketTaskforce(resolveBucket(contextServer ?? undefined).bucket, id), [contextServer, id]);
  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY);
}

function rememberState(bucket: TaskforcesBucket, state: TaskforceState): void {
  if (bucket.removed.has(state.id)) return;
  const old = readBucketTaskforce(bucket, state.id);
  bucket.snapshots.set(state.id, { ...old, state });
  const previous = bucket.summaries.find((summary) => summary.id === state.id);
  const summary: TaskforceSummary = { ...state, judging: old.judging, ...(previous?.preview ? { preview: previous.preview } : {}) };
  bucket.summaries = [...bucket.summaries.filter((row) => row.id !== state.id), summary].sort((a, b) => (b.preview?.at ?? b.createdAt) - (a.preview?.at ?? a.createdAt));
}

const mergeEntries = (previous: readonly TaskforceLedgerEntry[], incoming: readonly TaskforceLedgerEntry[]) => {
  const bySeq = new Map(previous.map((entry) => [entry.seq, entry]));
  for (const entry of incoming) bySeq.set(entry.seq, entry);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
};

function rememberEntries(bucket: TaskforcesBucket, id: string, entries: readonly TaskforceLedgerEntry[]): void {
  if (bucket.removed.has(id)) return;
  const old = readBucketTaskforce(bucket, id);
  const merged = mergeEntries(old.entries, entries);
  bucket.snapshots.set(id, { ...old, entries: merged, actionEntries: mergeEntries(old.actionEntries, entries.filter((entry) => entry.actions?.length)) });
  const newestSeq = merged.at(-1)?.seq ?? -1;
  const last = merged.findLast((entry) => entry.speaker.kind !== "system" && entry.text.trim())
    ?? merged.find((entry) => entry.speaker.kind === "system" && entry.speaker.code === "created");
  if (last) bucket.summaries = bucket.summaries.map((summary) => summary.id === id && (summary.preview?.seq ?? -1) <= newestSeq
    ? { ...summary, preview: { seq: last.seq, at: last.at, text: last.text, speaker: last.speaker } } : summary)
    .sort((a, b) => (b.preview?.at ?? b.createdAt) - (a.preview?.at ?? a.createdAt));
}

function rememberJudging(bucket: TaskforcesBucket, status: TaskforceJudgingStatus): void {
  if (bucket.removed.has(status.taskforceId)) return;
  const previous = readBucketTaskforce(bucket, status.taskforceId);
  if (previous.judgingAt > status.at) return;
  bucket.snapshots.set(status.taskforceId, { ...previous, judging: status.judging, judgingAt: status.at });
  bucket.summaries = bucket.summaries.map((row) => row.id === status.taskforceId ? { ...row, judging: status.judging } : row);
}

function forgetTaskforce(bucket: TaskforcesBucket, id: string): void {
  bucket.removed.add(id);
  bucket.summaries = bucket.summaries.filter((row) => row.id !== id);
  bucket.snapshots.delete(id);
}

async function taskforceRequestWithDeps<T>(deps: CommodoreClientDeps | null, route: keyof typeof TASKFORCE_ROUTE_NAMES, body: unknown): Promise<T> {
  if (!deps) throw new Error("taskforce_unavailable");
  return post<T>(deps.api, TASKFORCE_ROUTE_NAMES[route], body);
}

export async function taskforceRequest<T>(route: keyof typeof TASKFORCE_ROUTE_NAMES, body: unknown): Promise<T> {
  return taskforceRequestWithDeps<T>(installedDeps, route, body);
}

export function refreshTaskforces(targetServer?: ServerStore | null): Promise<void> {
  const { bucket, server } = resolveBucket(targetServer);
  if (bucket.disposed) return Promise.resolve();
  if (server !== null && (server.connection.status.get() !== "open" || getTransitionalServer() !== server)) return Promise.resolve();
  if (bucket.refreshFlight) return bucket.refreshFlight;
  const owner = installedDeps;
  const run = async () => {
    for (;;) {
      const started = bucket.version;
      const result = await taskforceRequestWithDeps<{ taskforces: readonly TaskforceSummary[] }>(owner, "list", {});
      if (bucket.disposed || installedDeps !== owner) return;
      // 읽는 동안 도착한 실시간 갱신을 오래된 목록으로 지우지 않고 다시 읽는다.
      if (started !== bucket.version) continue;
      bucket.summaries = result.taskforces.filter((row) => !bucket.removed.has(row.id));
      for (const row of bucket.summaries) {
        const previous = readBucketTaskforce(bucket, row.id);
        if (previous.judgingAt < 0) bucket.snapshots.set(row.id, { ...previous, judging: row.judging });
      }
      emitBucket(bucket, server);
      return;
    }
  };
  const flight = run().finally(() => {
    if (bucket.refreshFlight === flight) bucket.refreshFlight = null;
  });
  bucket.refreshFlight = flight;
  return flight;
}

export function loadTaskforce(id: string, older = false, targetServer?: ServerStore | null): Promise<void> {
  const { bucket, server } = resolveBucket(targetServer);
  if (bucket.disposed || bucket.removed.has(id)) return Promise.resolve();
  const key = `${id}:${older}`;
  const flight = bucket.flights.get(key);
  if (flight) return flight;
  const owner = installedDeps;
  const oldState = readBucketTaskforce(bucket, id).state;
  const oldJudging = readBucketTaskforce(bucket, id).judging;
  const before = older ? readBucketTaskforce(bucket, id).entries[0]?.seq : undefined;
  const run = taskforceRequestWithDeps<ReadResult>(owner, "read", { taskforceId: id, ...(before !== undefined ? { before } : {}) })
    .then((result) => {
      if (bucket.disposed || installedDeps !== owner || bucket.removed.has(id)) return;
      const current = readBucketTaskforce(bucket, id);
      // 같은 seq의 주제 편집도 실시간 상태가 우선한다. 과거 페이지로 새 상태를 되돌리지 않는다.
      if (current.state === oldState || (current.state?.lastSeq ?? -1) < result.taskforce.lastSeq) rememberState(bucket, result.taskforce);
      rememberEntries(bucket, id, result.entries);
      if (result.judging && (readBucketTaskforce(bucket, id).judging === oldJudging || result.judging.at > readBucketTaskforce(bucket, id).judgingAt)) rememberJudging(bucket, result.judging);
      const updated = readBucketTaskforce(bucket, id);
      bucket.snapshots.set(id, { ...updated, loaded: true, error: false, hasMore: older || !updated.loaded ? result.hasMore : updated.hasMore });
    }).catch(() => { if (!bucket.disposed && installedDeps === owner && !bucket.removed.has(id)) bucket.snapshots.set(id, { ...readBucketTaskforce(bucket, id), error: true }); })
    .finally(() => { if (bucket.flights.get(key) === run) bucket.flights.delete(key); if (!bucket.disposed && installedDeps === owner) emitBucket(bucket, server); });
  bucket.flights.set(key, run);
  return run;
}

/** 행동 목록만 원장 첫머리까지 읽는다. 피드의 읽은 범위와 스크롤 위치는 바꾸지 않는다. */
export async function loadTaskforceActions(id: string): Promise<void> {
  const { bucket, server } = resolveBucket();
  const previous = readBucketTaskforce(bucket, id);
  if (bucket.disposed || previous.actionsLoaded || previous.actionsLoading || bucket.removed.has(id)) return;
  const owner = installedDeps;
  bucket.snapshots.set(id, { ...previous, actionsLoading: true, actionsError: false });
  emitBucket(bucket, server);
  try {
    let before: number | undefined;
    for (;;) {
      const page = await taskforceRequestWithDeps<ReadResult>(owner, "read", { taskforceId: id, limit: MAX_TASKFORCE_LEDGER_PAGE, ...(before !== undefined ? { before } : {}) });
      if (bucket.disposed || installedDeps !== owner || bucket.removed.has(id)) return;
      const current = readBucketTaskforce(bucket, id);
      bucket.snapshots.set(id, { ...current, actionEntries: mergeEntries(current.actionEntries, page.entries.filter((entry) => entry.actions?.length)) });
      if (!page.hasMore) break;
      const next = page.entries[0]?.seq;
      if (next === undefined || next === before) throw new Error("taskforce_invalid_page");
      before = next;
    }
    bucket.snapshots.set(id, { ...readBucketTaskforce(bucket, id), actionsLoaded: true });
  } catch { if (!bucket.disposed && installedDeps === owner && !bucket.removed.has(id)) bucket.snapshots.set(id, { ...readBucketTaskforce(bucket, id), actionsError: true }); }
  finally { if (!bucket.disposed && installedDeps === owner && !bucket.removed.has(id)) { bucket.snapshots.set(id, { ...readBucketTaskforce(bucket, id), actionsLoading: false }); emitBucket(bucket, server); } }
}

export async function mutateTaskforce(route: Exclude<keyof typeof TASKFORCE_ROUTE_NAMES, "list" | "read" | "image">, body: unknown): Promise<TaskforceState | undefined> {
  const { bucket, server } = resolveBucket();
  const owner = installedDeps;
  const result = await taskforceRequestWithDeps<{ taskforce?: TaskforceState; entry?: TaskforceLedgerEntry; deleted?: string }>(owner, route, body);
  if (bucket.disposed || installedDeps !== owner) return;
  if (result.taskforce) {
    const id = result.taskforce.id;
    if ((readBucketTaskforce(bucket, id).state?.lastSeq ?? -1) <= result.taskforce.lastSeq) rememberState(bucket, result.taskforce);
    if (result.entry) rememberEntries(bucket, id, [result.entry]);
  }
  if (result.deleted) forgetTaskforce(bucket, result.deleted);
  emitBucket(bucket, server);
  return result.taskforce;
}

export function installTaskforces(next: CommodoreClientDeps): () => void {
  installedDeps = next;
  const initial = resolveBucket();
  const readEnabled = () => next.experiments.read()?.taskforce === true;
  const readKnown = () => (next.experiments.read() ?? null) !== null;
  initial.bucket.taskforceEnabledSnapshot = readEnabled();
  initial.bucket.taskforceExperimentsKnown = readKnown();
  emitBucket(initial.bucket, initial.server);
  void refreshTaskforces(initial.server).catch(() => {});
  const offExperiments = next.experiments.subscribe(() => {
    if (installedDeps !== next) return;
    const { bucket, server } = resolveBucket();
    if (bucket.disposed) return;
    const enabled = readEnabled();
    const known = readKnown();
    if (enabled === bucket.taskforceEnabledSnapshot && known === bucket.taskforceExperimentsKnown) return;
    const was = bucket.taskforceEnabledSnapshot;
    bucket.taskforceEnabledSnapshot = enabled;
    bucket.taskforceExperimentsKnown = known;
    emitBucket(bucket, server);
    // 다시 켜면 저장된 TF가 그대로 이어진다 — 목록을 다시 읽는다. 설정 저장이 서버에 닿기 전에 읽으면
    // 아직 꺼진 것으로 거절되므로, 켜져 있는 동안은 몇 번 간격을 두고 다시 읽는다.
    if (!was && enabled && (server === null || server.connection.status.get() === "open")) {
      const retry = (attempt: number) => void refreshTaskforces(server).catch(() => {
        if (!bucket.disposed && installedDeps === next && bucket.taskforceEnabledSnapshot && (server === null || getTransitionalServer() === server) && attempt < 5) {
          bucket.retryTimer = setTimeout(() => {
            bucket.retryTimer = null;
            retry(attempt + 1);
          }, 300 * (attempt + 1));
        }
      });
      retry(0);
    }
  });
  const off = next.consoleEvents.subscribe("commodore", (payload) => {
    if (installedDeps !== next) return;
    const { bucket, server } = resolveBucket();
    if (bucket.disposed) return;
    const event = payload as TaskforceEvent | null;
    if (!event?.op?.startsWith("taskforce-")) return;
    const id = event.taskforceId;
    if (event.op === "taskforce-state") rememberState(bucket, event.state);
    if (event.op === "taskforce-ledger") rememberEntries(bucket, id, [event.entry]);
    if (event.op === "taskforce-removed") forgetTaskforce(bucket, id);
    if (event.op === "taskforce-judging") rememberJudging(bucket, event);
    emitBucket(bucket, server);
  });
  const offReconnect = next.consoleEvents.onReconnect?.(() => {
    if (installedDeps !== next) return;
    const { bucket, server } = resolveBucket();
    if (bucket.disposed) return;
    for (const [id, snapshot] of bucket.snapshots) {
      bucket.snapshots.set(id, { ...snapshot, judging: [], judgingAt: -1 });
      if (snapshot.loaded) void loadTaskforce(id, false, server);
    }
    emitBucket(bucket, server);
    void refreshTaskforces(server).catch(() => {});
  });
  return () => {
    off();
    offReconnect?.();
    offExperiments();
    const { bucket } = resolveBucket();
    if (bucket.retryTimer !== null) {
      clearTimeout(bucket.retryTimer);
      bucket.retryTimer = null;
    }
    if (installedDeps === next) {
      installedDeps = null;
      bucket.flights.clear();
      bucket.refreshFlight = null;
    }
    // 서버별 보존(`ServerStore.retain`) — 활성 서버 전환으로 언마운트될 때 목록·원장을 지우지 않고
    // 돌아왔을 때 즉시 보여 준다. 서버 목록 이탈·화면 종료 시 `ServerStore.dispose()`가 비운다.
  };
}
