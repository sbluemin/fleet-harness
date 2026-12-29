import { useCallback, useSyncExternalStore } from "react";
import { subscribe as subscribeConsoleStore } from "../../../../core/client/src/integration/store.js";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { getOptionalScreenStorage } from "../../../../core/client/src/runtime/screen-runtime.js";
import { createServerBucket, getActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { apiOfServer } from "../../../../core/client/src/integration/http-capabilities.js";
import { isServerLive } from "../../../../core/client/src/runtime/server-watch.js";
import { fleetLeadOf, getFleetMachines } from "../../../../core/client/src/runtime/fleet-lead.js";
import type { CommodoreClientDeps } from "../deps.js";
import { post } from "../request.js";
import { noteSentBubbleEcho } from "../../../execution/client/composer-primitives/sent-bubble.js";
import { TASKFORCE_MOVED, TASKFORCE_ROUTE_NAMES, type TaskforceEvent, type TaskforceJudgingSnapshot, type TaskforceJudgingStatus, type TaskforceLedgerEntry, type TaskforceLedgerPage, type TaskforceState, type TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { computeTaskforceUnreadCount, type TaskforceReadCursor } from "./display-model.js";

export const TASKFORCES_RETAIN_KEY = "commodore:taskforces";
export const TASKFORCE_READ_CURSOR_STORAGE_KEY = "fleet-console.taskforce.readCursor.v1";

type LocalEntry = TaskforceLedgerEntry & { readonly receivedAt?: number };
type OutcomesMap = Readonly<TaskforceJudgingSnapshot["outcomes"]>;
const EMPTY_OUTCOMES: OutcomesMap = {};

type Snapshot = {
  readonly state?: TaskforceState;
  readonly entries: readonly LocalEntry[];
  readonly judging: readonly string[];
  readonly reviewing: readonly string[];
  readonly outcomes: OutcomesMap;
  readonly judgingAt: number;
  readonly hasMore: boolean;
  readonly loaded: boolean;
  readonly error: boolean;
};
const EMPTY: Snapshot = { entries: [], judging: [], reviewing: [], outcomes: EMPTY_OUTCOMES, judgingAt: -1, hasMore: false, loaded: false, error: false };
const MAX_HELD_ENTRIES = 2_000;
const MAX_CACHED_TASKFORCE_LEDGERS = 8;
type ReadResult = TaskforceLedgerPage & { readonly taskforce: TaskforceState; readonly judging: TaskforceJudgingStatus };

interface TaskforcesBucket {
  readonly snapshots: Map<string, Snapshot>;
  readonly loadedLedgerLru: string[];
  readonly removed: Set<string>;
  readonly readCursors: Map<string, TaskforceReadCursor>;
  /** 처음 본 방이라 모두 읽은 것으로 시작한 자리. 옮겨 온 방이면 옛 자리로 고친다. */
  readonly assumed: Set<string>;
  cursorsHydrated: boolean;
  summaries: readonly TaskforceSummary[];
  /** 다른 머신에 사는 사령관의 이름. 그 머신이 꺼져 있어도 함대 콘솔은 안다. */
  farNames: Readonly<Record<string, string>>;
  version: number;
  refreshFlight: Promise<void> | null;
  readonly flights: Map<string, Promise<void>>;
  readonly listeners: Set<() => void>;
  disposed: boolean;
}

function createTaskforcesBucket(): TaskforcesBucket {
  return {
    snapshots: new Map(),
    loadedLedgerLru: [],
    removed: new Set(),
    readCursors: new Map(),
    assumed: new Set(),
    cursorsHydrated: false,
    summaries: [],
    farNames: {},
    version: 0,
    refreshFlight: null,
    flights: new Map(),
    listeners: new Set(),
    disposed: false,
  };
}

function disposeTaskforcesBucket(bucket: TaskforcesBucket): void {
  bucket.disposed = true;
  bucket.refreshFlight = null;
  bucket.flights.clear();
  bucket.snapshots.clear();
  bucket.loadedLedgerLru.length = 0;
  bucket.removed.clear();
  bucket.readCursors.clear();
  bucket.cursorsHydrated = false;
  bucket.summaries = [];
  bucket.listeners.clear();
}

function resolveCursorStorage(server: ServerStore | null) {
  return server?.storage ?? getOptionalScreenStorage()?.device ?? null;
}

function ensureCursorsHydrated(bucket: TaskforcesBucket, server: ServerStore | null): void {
  if (bucket.cursorsHydrated) return;
  bucket.cursorsHydrated = true;
  const storage = resolveCursorStorage(server);
  if (!storage) return;
  const raw = storage.get(TASKFORCE_READ_CURSOR_STORAGE_KEY);
  if (!raw) return;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== "object") continue;
      const candidate = entry as { seq?: unknown; readCommodoreCount?: unknown };
      if (
        typeof candidate.seq === "number" && Number.isFinite(candidate.seq) && candidate.seq >= 0
        && typeof candidate.readCommodoreCount === "number" && Number.isFinite(candidate.readCommodoreCount) && candidate.readCommodoreCount >= 0
      ) {
        bucket.readCursors.set(id, {
          seq: Math.floor(candidate.seq),
          readCommodoreCount: Math.floor(candidate.readCommodoreCount),
        });
      }
    }
  } catch {
    /* ignore malformed browser storage */
  }
}

function persistReadCursors(bucket: TaskforcesBucket, server: ServerStore | null): void {
  const storage = resolveCursorStorage(server);
  if (!storage) return;
  if (bucket.readCursors.size === 0) {
    storage.set(TASKFORCE_READ_CURSOR_STORAGE_KEY, null);
    return;
  }
  const serialized: Record<string, TaskforceReadCursor> = {};
  for (const [id, cursor] of bucket.readCursors) serialized[id] = cursor;
  storage.set(TASKFORCE_READ_CURSOR_STORAGE_KEY, JSON.stringify(serialized));
}

/** 함대 콘솔로 옮겨 온 방이면 이 기기가 옛 머신에서 읽은 자리. */
function movedCursor(server: ServerStore | null, id: string): TaskforceReadCursor | undefined {
  if (!server || fleetLeadOf(server) !== server) return undefined;
  for (const machine of getFleetMachines(server)) {
    if (machine === server) continue;
    const { bucket } = resolveBucket(machine);
    ensureCursorsHydrated(bucket, machine);
    const cursor = bucket.readCursors.get(id);
    if (cursor) return cursor;
  }
  return undefined;
}

function seedReadCursorIfAbsent(bucket: TaskforcesBucket, server: ServerStore | null, id: string, seq: number, commodoreCount: number): boolean {
  ensureCursorsHydrated(bucket, server);
  if (bucket.readCursors.has(id) && !bucket.assumed.has(id)) return false;
  const moved = movedCursor(server, id);
  if (!moved && bucket.assumed.has(id)) return false;
  if (moved) bucket.assumed.delete(id);
  else bucket.assumed.add(id);
  bucket.readCursors.set(id, moved ?? {
    seq: Math.max(0, Math.floor(Number.isFinite(seq) ? seq : 0)),
    readCommodoreCount: Math.max(0, Math.floor(Number.isFinite(commodoreCount) ? commodoreCount : 0)),
  });
  persistReadCursors(bucket, server);
  return true;
}

/** 호스트 앱(`App`) 설치 수명 동안 공유되는 능력 객체 — M1-다 전환에서 앱이 유지되므로 모듈 단위로 보관한다. */
let installedDeps: CommodoreClientDeps | null = null;
const activeListeners = new Set<() => void>();
const buckets = createServerBucket<TaskforcesBucket>({
  key: TASKFORCES_RETAIN_KEY,
  create: () => createTaskforcesBucket(),
  dispose: disposeTaskforcesBucket,
});
let lastNotifiedServer: ServerStore | null | undefined = undefined;
let consoleWatcherInstalled = false;

function ensureConsoleSwitchWatcher(): void {
  if (consoleWatcherInstalled) return;
  consoleWatcherInstalled = true;
  try {
    subscribeConsoleStore(() => {
      const active = getActiveServer();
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
  return buckets.resolve(target);
}

function emitBucket(bucket: TaskforcesBucket, server: ServerStore | null): void {
  if (bucket.disposed) return;
  bucket.version += 1;
  const isActive = server === getActiveServer();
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
  lastNotifiedServer = getActiveServer();
  resolveBucket();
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

/** `targetServer`를 주면 화면의 서버가 무엇이든 그 서버의 목록이 바뀔 때 부른다. */
export const subscribeTaskforces = (listener: () => void, targetServer?: ServerStore): (() => void) => {
  ensureConsoleSwitchWatcher();
  const target = targetServer ? resolveBucket(targetServer).bucket.listeners : activeListeners;
  target.add(listener);
  return () => { target.delete(listener); };
};
export const readTaskforces = (targetServer?: ServerStore | null): readonly TaskforceSummary[] => resolveBucket(targetServer).bucket.summaries;
export const readFarNames = (targetServer?: ServerStore | null): Readonly<Record<string, string>> => resolveBucket(targetServer).bucket.farNames;
export const wasTaskforceRemoved = (id: string, targetServer?: ServerStore | null): boolean => resolveBucket(targetServer).bucket.removed.has(id);
export const readTaskforce = (id: string, targetServer?: ServerStore | null): Snapshot => readBucketTaskforce(resolveBucket(targetServer).bucket, id);
export function readTaskforceCursor(id: string, targetServer?: ServerStore | null): TaskforceReadCursor | undefined {
  const { bucket, server } = resolveBucket(targetServer ?? undefined);
  ensureCursorsHydrated(bucket, server);
  return bucket.readCursors.get(id);
}
export function markTaskforceRead(id: string, seq: number, readCommodoreCount: number, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer ?? undefined);
  if (bucket.disposed || bucket.removed.has(id)) return;
  ensureCursorsHydrated(bucket, server);
  const nextSeq = Math.max(0, Math.floor(Number.isFinite(seq) ? seq : 0));
  const nextCount = Math.max(0, Math.floor(Number.isFinite(readCommodoreCount) ? readCommodoreCount : 0));
  bucket.assumed.delete(id);
  const existing = bucket.readCursors.get(id);
  if (existing && (nextSeq < existing.seq || (nextSeq === existing.seq && nextCount <= existing.readCommodoreCount))) {
    return;
  }
  bucket.readCursors.set(id, {
    seq: existing ? Math.max(existing.seq, nextSeq) : nextSeq,
    readCommodoreCount: existing ? Math.max(existing.readCommodoreCount, nextCount) : nextCount,
  });
  persistReadCursors(bucket, server);
  emitBucket(bucket, server);
}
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
export function useTaskforceCursor(id: string): TaskforceReadCursor | undefined {
  const contextServer = useOptionalActiveServerStore();
  const subscribe = useCallback((listener: () => void) => subscribeServerBucket(contextServer, listener), [contextServer]);
  const getSnapshot = useCallback(() => {
    const { bucket, server } = resolveBucket(contextServer ?? undefined);
    ensureCursorsHydrated(bucket, server);
    return bucket.readCursors.get(id);
  }, [contextServer, id]);
  return useSyncExternalStore(subscribe, getSnapshot, () => undefined);
}
export function useTaskforceUnreadCount(summary: Pick<TaskforceSummary, "id" | "lastSeq" | "counts"> | undefined): number {
  const contextServer = useOptionalActiveServerStore();
  const subscribe = useCallback((listener: () => void) => subscribeServerBucket(contextServer, listener), [contextServer]);
  const getSnapshot = useCallback(() => {
    const { bucket, server } = resolveBucket(contextServer ?? undefined);
    ensureCursorsHydrated(bucket, server);
    if (!summary) return 0;
    const cursor = bucket.readCursors.get(summary.id);
    return computeTaskforceUnreadCount(
      { lastSeq: summary.lastSeq ?? 0, counts: summary.counts ?? { person: 0, commodore: 0 } },
      cursor,
    );
  }, [contextServer, summary?.id, summary?.lastSeq, summary?.counts]);
  return useSyncExternalStore(subscribe, getSnapshot, () => 0);
}

function resolveReviewing(judging: readonly string[], reviewing: readonly string[] | undefined): readonly string[] {
  if (reviewing === undefined) return judging;
  const active = new Set(judging);
  return reviewing.filter((id) => active.has(id));
}

function rememberState(bucket: TaskforcesBucket, server: ServerStore | null, state: TaskforceState): void {
  if (bucket.removed.has(state.id)) return;
  seedReadCursorIfAbsent(bucket, server, state.id, state.lastSeq ?? 0, state.counts?.commodore ?? 0);
  const old = readBucketTaskforce(bucket, state.id);
  const chainPaused = state.chain?.paused === true;
  const incomingJudging = state.judging && old.judgingAt < state.judging.at ? state.judging : null;
  const rawJudging = incomingJudging ? incomingJudging.judging : old.judging;
  const rawReviewing = incomingJudging ? resolveReviewing(incomingJudging.judging, incomingJudging.reviewing) : old.reviewing;
  const nextJudging = chainPaused ? [] : rawJudging;
  const nextReviewing = chainPaused ? [] : rawReviewing;
  const nextOutcomes = incomingJudging ? incomingJudging.outcomes : old.outcomes;
  const nextJudgingAt = incomingJudging ? incomingJudging.at : old.judgingAt;
  bucket.snapshots.set(state.id, {
    ...old,
    state,
    judging: nextJudging,
    reviewing: nextReviewing,
    outcomes: nextOutcomes,
    judgingAt: nextJudgingAt,
  });
  const previous = bucket.summaries.find((summary) => summary.id === state.id);
  const summary: TaskforceSummary = {
    ...state,
    counts: state.counts ?? { person: 0, commodore: 0 },
    lastSeq: state.lastSeq ?? 0,
    judging: nextJudging,
    chainPaused,
    ...(previous?.preview ? { preview: previous.preview } : {}),
  };
  bucket.summaries = [...bucket.summaries.filter((row) => row.id !== state.id), summary].sort((a, b) => (b.preview?.at ?? b.createdAt) - (a.preview?.at ?? a.createdAt));
}

const mergeEntries = (previous: readonly LocalEntry[], incoming: readonly TaskforceLedgerEntry[], receivedAt?: number) => {
  const bySeq = new Map(previous.map((entry) => [entry.seq, entry]));
  // 읽기와 이벤트가 겹치거나 원장이 재전송돼도 첫 수신 시각(과거 줄은 없음)을 유지한다.
  for (const entry of incoming) {
    const previousEntry = bySeq.get(entry.seq);
    const arrived = previousEntry ? previousEntry.receivedAt : receivedAt;
    bySeq.set(entry.seq, arrived === undefined ? entry : { ...entry, receivedAt: arrived });
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
};

function touchTaskforceLedgerLru(bucket: TaskforcesBucket, id: string): void {
  const idx = bucket.loadedLedgerLru.indexOf(id);
  if (idx >= 0) bucket.loadedLedgerLru.splice(idx, 1);
  bucket.loadedLedgerLru.push(id);
  while (bucket.loadedLedgerLru.length > MAX_CACHED_TASKFORCE_LEDGERS) {
    const victimId = bucket.loadedLedgerLru.shift();
    if (!victimId || victimId === id) continue;
    const victim = bucket.snapshots.get(victimId);
    if (!victim) continue;
    if (victim.entries.length === 0 && !victim.loaded) continue;
    bucket.snapshots.set(victimId, {
      ...victim,
      entries: [],
      hasMore: false,
      loaded: false,
    });
  }
}

function rememberEntries(
  bucket: TaskforcesBucket,
  id: string,
  entries: readonly TaskforceLedgerEntry[],
  receivedAt?: number,
  forceStoreEntries = false,
  keepOldest = false,
): boolean {
  if (bucket.removed.has(id)) return false;
  const old = readBucketTaskforce(bucket, id);
  const merged = mergeEntries(old.entries, entries, receivedAt);
  let truncatedOlder = false;
  if (forceStoreEntries || old.loaded) {
    const overCap = merged.length > MAX_HELD_ENTRIES;
    const nextEntries = overCap
      ? (keepOldest ? merged.slice(0, MAX_HELD_ENTRIES) : merged.slice(-MAX_HELD_ENTRIES))
      : merged;
    truncatedOlder = overCap && !keepOldest;
    bucket.snapshots.set(id, {
      ...old,
      entries: nextEntries,
      ...(truncatedOlder ? { hasMore: true } : {}),
    });
  }
  const newestSeq = merged.at(-1)?.seq ?? -1;
  const last = merged.findLast((entry) => entry.speaker.kind !== "system" && entry.text.trim())
    ?? merged.find((entry) => entry.speaker.kind === "system" && entry.speaker.code === "created");
  if (last) bucket.summaries = bucket.summaries.map((summary) => summary.id === id && (summary.preview?.seq ?? -1) <= newestSeq
    ? { ...summary, preview: { seq: last.seq, at: last.at, text: last.text, speaker: last.speaker } } : summary)
    .sort((a, b) => (b.preview?.at ?? b.createdAt) - (a.preview?.at ?? a.createdAt));
  return truncatedOlder;
}

function rememberJudging(bucket: TaskforcesBucket, status: TaskforceJudgingStatus): void {
  if (bucket.removed.has(status.taskforceId)) return;
  const previous = readBucketTaskforce(bucket, status.taskforceId);
  if (previous.judgingAt > status.at) return;
  const paused = previous.state?.chain?.paused === true;
  const effectiveJudging = paused ? [] : status.judging;
  const effectiveReviewing = paused ? [] : resolveReviewing(status.judging, status.reviewing);
  bucket.snapshots.set(status.taskforceId, {
    ...previous,
    judging: effectiveJudging,
    reviewing: effectiveReviewing,
    outcomes: status.outcomes ?? EMPTY_OUTCOMES,
    judgingAt: status.at,
  });
  bucket.summaries = bucket.summaries.map((row) => row.id === status.taskforceId ? { ...row, judging: effectiveJudging } : row);
}

const taskforceRemovedListeners = new Set<(taskforceId: string, server: ServerStore | null, movedTo?: ServerStore) => void>();
const taskforceMovedListeners = new Set<(taskforceId: string, from: ServerStore) => void>();

/** 방이 함대 콘솔에서 열린 뒤, 옛 머신에서 놓기 전에 부른다. */
export function subscribeTaskforceMoved(listener: (taskforceId: string, from: ServerStore) => void): () => void {
  taskforceMovedListeners.add(listener);
  return () => { taskforceMovedListeners.delete(listener); };
}

const MOVE_TRIES = 40;
const MOVE_WAIT_MS = 250;
const pause = () => new Promise<void>((resolve) => { setTimeout(resolve, MOVE_WAIT_MS); });

/** 옛 방을 보던 화면은 새 방이 열릴 때까지 그대로 두었다가 넘어간다. */
async function followMoved(bucket: TaskforcesBucket, server: ServerStore, id: string): Promise<void> {
  const lead = fleetLeadOf(server);
  if (lead === server) { forgetTaskforce(bucket, server, id); emitBucket(bucket, server); return; }
  for (let tries = 0; tries < MOVE_TRIES && !bucket.disposed; tries += 1) {
    await loadTaskforce(id, false, lead);
    if (readTaskforce(id, lead).loaded) {
      for (const listener of [...taskforceMovedListeners]) listener(id, server);
      break;
    }
    await pause();
  }
  if (bucket.disposed) return;
  forgetTaskforce(bucket, server, id, lead);
  emitBucket(bucket, server);
}

/** TF가 삭제될 때 입력 초안과 로컬 이미지 페이로드를 함께 정리할 수 있도록 알린다. */
export function subscribeTaskforceRemoved(
  listener: (taskforceId: string, server: ServerStore | null, movedTo?: ServerStore) => void,
): () => void {
  taskforceRemovedListeners.add(listener);
  return () => { taskforceRemovedListeners.delete(listener); };
}

function forgetTaskforce(bucket: TaskforcesBucket, server: ServerStore | null, id: string, movedTo?: ServerStore): void {
  bucket.removed.add(id);
  bucket.summaries = bucket.summaries.filter((row) => row.id !== id);
  bucket.snapshots.delete(id);
  const lruIndex = bucket.loadedLedgerLru.indexOf(id);
  if (lruIndex >= 0) bucket.loadedLedgerLru.splice(lruIndex, 1);
  ensureCursorsHydrated(bucket, server);
  if (bucket.readCursors.delete(id)) persistReadCursors(bucket, server);
  for (const listener of [...taskforceRemovedListeners]) listener(id, server, movedTo);
}

async function taskforceRequestWithDeps<T>(deps: CommodoreClientDeps | null, route: keyof typeof TASKFORCE_ROUTE_NAMES, body: unknown, clientSendId?: string, server: ServerStore | null = getActiveServer()): Promise<T> {
  if (!deps) throw new Error("taskforce_unavailable");
  const api = server === null || server === getActiveServer() ? deps.api : apiOfServer(server);
  return post<T>(api, TASKFORCE_ROUTE_NAMES[route], body, undefined, clientSendId);
}

export async function taskforceRequest<T>(route: keyof typeof TASKFORCE_ROUTE_NAMES, body: unknown): Promise<T> {
  return taskforceRequestWithDeps<T>(installedDeps, route, body);
}

export function refreshTaskforces(targetServer?: ServerStore | null): Promise<void> {
  const { bucket, server } = resolveBucket(targetServer);
  if (bucket.disposed) return Promise.resolve();
  if (server !== null && (server.connection.status.get() !== "open" || !isServerLive(server))) return Promise.resolve();
  if (bucket.refreshFlight) return bucket.refreshFlight;
  const owner = installedDeps;
  const run = async () => {
    for (;;) {
      const started = bucket.version;
      const result = await taskforceRequestWithDeps<{ taskforces: readonly TaskforceSummary[]; farNames?: Readonly<Record<string, string>> }>(owner, "list", {}, undefined, server);
      if (bucket.disposed || installedDeps !== owner || !isServerLive(server)) return;
      // 읽는 동안 도착한 실시간 갱신을 오래된 목록으로 지우지 않고 다시 읽는다.
      if (started !== bucket.version) continue;
      bucket.summaries = result.taskforces.filter((row) => !bucket.removed.has(row.id));
      bucket.farNames = result.farNames ?? {};
      for (const row of bucket.summaries) {
        seedReadCursorIfAbsent(bucket, server, row.id, row.lastSeq ?? 0, row.counts?.commodore ?? 0);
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
  const run = taskforceRequestWithDeps<ReadResult>(owner, "read", { taskforceId: id, ...(before !== undefined ? { before } : {}) }, undefined, server)
    .then((result) => {
      if (bucket.disposed || installedDeps !== owner || bucket.removed.has(id)) return;
      const current = readBucketTaskforce(bucket, id);
      // 같은 seq의 주제 편집도 실시간 상태가 우선한다. 과거 페이지로 새 상태를 되돌리지 않는다.
      const currentLastSeq = current.state?.lastSeq ?? -1;
      const incomingLastSeq = result.taskforce.lastSeq ?? 0;
      if ((current.state === oldState && currentLastSeq <= incomingLastSeq) || currentLastSeq < incomingLastSeq) rememberState(bucket, server, result.taskforce);
      const truncatedOlder = rememberEntries(bucket, id, result.entries, undefined, true, older);
      if (result.judging && (readBucketTaskforce(bucket, id).judging === oldJudging || result.judging.at >= readBucketTaskforce(bucket, id).judgingAt)) rememberJudging(bucket, result.judging);
      const updated = readBucketTaskforce(bucket, id);
      bucket.snapshots.set(id, {
        ...updated,
        loaded: true,
        error: false,
        hasMore: (older || !updated.loaded ? result.hasMore : updated.hasMore) || truncatedOlder,
      });
      touchTaskforceLedgerLru(bucket, id);
    }).catch(() => { if (!bucket.disposed && installedDeps === owner && !bucket.removed.has(id)) bucket.snapshots.set(id, { ...readBucketTaskforce(bucket, id), error: true }); })
    .finally(() => { if (bucket.flights.get(key) === run) bucket.flights.delete(key); if (!bucket.disposed && installedDeps === owner) emitBucket(bucket, server); });
  bucket.flights.set(key, run);
  return run;
}

export async function mutateTaskforce(route: Exclude<keyof typeof TASKFORCE_ROUTE_NAMES, "list" | "read" | "image">, body: unknown, onEntry?: (entry: TaskforceLedgerEntry) => void, clientSendId?: string, targetServer?: ServerStore | null): Promise<TaskforceState | undefined> {
  let { bucket, server } = resolveBucket(targetServer);
  const owner = installedDeps;
  type Answer = { taskforce?: TaskforceState; entry?: TaskforceLedgerEntry; initialEntry?: TaskforceLedgerEntry; deleted?: string; repeated?: boolean };
  const send = () => taskforceRequestWithDeps<Answer>(owner, route, body, clientSendId, server);
  const result = await send().catch(async (error: unknown): Promise<Answer> => {
    // 말하는 사이에 방이 옮겨졌다. 새 방에 그대로 다시 보낸다. 옛 방에는 적히지 않았다.
    const lead = server && fleetLeadOf(server);
    if (!(error instanceof Error) || error.message !== TASKFORCE_MOVED || !lead || lead === server) throw error;
    ({ bucket, server } = resolveBucket(lead));
    for (let tries = 0; ; tries += 1) {
      try { return await send(); }
      catch (failure) { if (!(failure instanceof Error) || failure.message !== "unknown_taskforce" || tries >= MOVE_TRIES) throw failure; }
      await pause();
    }
  });
  if (bucket.disposed || installedDeps !== owner) return;
  if (result.taskforce) {
    const id = result.taskforce.id;
    if ((readBucketTaskforce(bucket, id).state?.lastSeq ?? -1) <= (result.taskforce.lastSeq ?? 0)) rememberState(bucket, server, result.taskforce);
    if (result.entry) {
      const sent = result.initialEntry ?? result.entry;
      if (sent.speaker.kind === "person" && !bucket.snapshots.get(id)?.entries.some((entry) => entry.seq === sent.seq)) noteSentBubbleEcho(clientSendId, String(sent.seq));
      rememberEntries(bucket, id, result.initialEntry ? [result.entry, result.initialEntry] : [result.entry], undefined, true);
      touchTaskforceLedgerLru(bucket, id);
      onEntry?.(result.entry);
    }
  }
  if (result.deleted) forgetTaskforce(bucket, server, result.deleted);
  emitBucket(bucket, server);
  if (result.repeated) throw new Error(TASKFORCE_ALREADY_RESUMED);
  return result.taskforce;
}

/** 다른 곳에서 먼저 이어 간 논의. */
export const TASKFORCE_ALREADY_RESUMED = "taskforce_not_paused";

/** 상한에서 멈춘 논의를 이어 간다. 이미 이어졌으면 `TASKFORCE_ALREADY_RESUMED`를 던진다. */
export async function resumeTaskforce(state: TaskforceState): Promise<void> {
  await mutateTaskforce("continue", { taskforceId: state.id, pauseSeq: state.chain.pause?.seq ?? state.lastSeq });
}

export function installTaskforces(next: CommodoreClientDeps): () => void {
  installedDeps = next;
  const initial = resolveBucket();
  emitBucket(initial.bucket, initial.server);
  void refreshTaskforces(initial.server).catch(() => {});
  const off = next.consoleEvents.subscribe("commodore", (payload, origin) => {
    if (installedDeps !== next) return;
    const { bucket, server } = resolveBucket(origin);
    if (bucket.disposed) return;
    const event = payload as TaskforceEvent | null;
    if (!event?.op?.startsWith("taskforce-")) return;
    const id = event.taskforceId;
    if (event.op === "taskforce-state") rememberState(bucket, server, event.state);
    if (event.op === "taskforce-ledger") {
      if (event.entry.speaker.kind === "person") noteSentBubbleEcho(event.clientSendId, String(event.entry.seq));
      rememberEntries(bucket, id, [event.entry], Date.now());
    }
    if (event.op === "taskforce-removed" && event.moved && server) { void followMoved(bucket, server, id); return; }
    if (event.op === "taskforce-removed") forgetTaskforce(bucket, server, id);
    if (event.op === "taskforce-judging") rememberJudging(bucket, event);
    emitBucket(bucket, server);
  }, { watched: true });
  const offReconnect = next.consoleEvents.onReconnect?.((origin) => {
    if (installedDeps !== next) return;
    const { bucket, server } = resolveBucket(origin);
    if (bucket.disposed) return;
    for (const [id, snapshot] of bucket.snapshots) {
      bucket.snapshots.set(id, { ...snapshot, judging: [], reviewing: [], outcomes: EMPTY_OUTCOMES, judgingAt: -1 });
      if (snapshot.loaded) void loadTaskforce(id, false, server);
    }
    emitBucket(bucket, server);
    void refreshTaskforces(server).catch(() => {});
  }, { watched: true });
  return () => {
    off();
    offReconnect?.();
    const { bucket } = resolveBucket();
    if (installedDeps === next) {
      installedDeps = null;
      bucket.flights.clear();
      bucket.refreshFlight = null;
    }
    // 서버별 보존(`ServerStore.retain`) — 활성 서버 전환으로 언마운트될 때 목록·원장을 지우지 않고
    // 돌아왔을 때 즉시 보여 준다. 서버 목록 이탈·화면 종료 시 `ServerStore.dispose()`가 비운다.
  };
}
