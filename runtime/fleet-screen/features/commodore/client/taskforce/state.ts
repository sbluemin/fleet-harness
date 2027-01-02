import { useCallback, useSyncExternalStore } from "react";
import { getOptionalScreenStorage } from "../../../../core/client/src/runtime/screen-runtime.js";
import { fleetLeadOf, getFleetLead, getFleetMachines, onEveryMachine } from "../../../../core/client/src/runtime/fleet.js";
import { useMachine } from "../../../../core/client/src/runtime/machine-scope.js";
import { createServerBucket } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { getServerAttentionSnapshot } from "../../../../core/client/src/runtime/server-attention.js";
import { readConsoleRosterTaskforces } from "@fleet-console/protocol/desktop/console-section";
import type { CommodoreClientDeps } from "../deps.js";
import { post } from "../request.js";
import { noteSentBubbleEcho } from "../../../execution/client/composer-primitives/sent-bubble.js";
import { MAX_TASKFORCE_NAME, TASKFORCE_MOVED, TASKFORCE_ROUTE_NAMES, type TaskforceEvent, type TaskforceJudgingSnapshot, type TaskforceJudgingStatus, type TaskforceLedgerEntry, type TaskforceLedgerPage, type TaskforceState, type TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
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
const JUDGING_EMIT_MS = 50;
type ReadResult = TaskforceLedgerPage & { readonly taskforce: TaskforceState; readonly judging: TaskforceJudgingStatus };

interface TaskforcesBucket {
  judgingTimer?: ReturnType<typeof setTimeout> | undefined;
  readonly snapshots: Map<string, Snapshot>;
  readonly loadedLedgerLru: string[];
  readonly removed: Set<string>;
  readonly readCursors: Map<string, TaskforceReadCursor>;
  /** 처음 본 방이라 모두 읽은 것으로 시작한 자리. 옮겨 온 방이면 옛 자리로 고친다. */
  readonly assumed: Set<string>;
  cursorsHydrated: boolean;
  summaries: readonly TaskforceSummary[];
  /** 목록을 한 번은 읽었다. */
  listed: boolean;
  /** 다른 머신에 사는 사령관의 이름. 그 머신이 꺼져 있어도 함대 대표은 안다. */
  farNames: Readonly<Record<string, string>>;
  version: number;
  refreshFlight: Promise<void> | null;
  readonly flights: Map<string, Promise<void>>;
  readonly listeners: Set<() => void>;
  /** 저장하지 않은 주제. 논의 설정을 닫아도 방마다 남는다. */
  readonly topicDrafts: Map<string, string>;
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
    listed: false,
    farNames: {},
    version: 0,
    refreshFlight: null,
    flights: new Map(),
    listeners: new Set(),
    topicDrafts: new Map(),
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
  bucket.topicDrafts.clear();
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

/** 함대 대표로 옮겨 온 방이면 이 기기가 옛 머신에서 읽은 자리. */
function movedCursor(server: ServerStore | null, id: string): TaskforceReadCursor | undefined {
  if (!server || fleetLeadOf(server) !== server) return undefined;
  for (const machine of getFleetMachines(server)) {
    if (machine === server) continue;
    const bucket = buckets.of(machine);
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

/** 설치마다 바뀌는 표. 앱이 내려간 뒤 늦게 온 응답을 거른다. */
let installation: object | null = null;
/** 머신을 가리지 않는 구독자. */
const listeners = new Set<() => void>();
const buckets = createServerBucket<TaskforcesBucket>({
  key: TASKFORCES_RETAIN_KEY,
  create: () => createTaskforcesBucket(),
  dispose: disposeTaskforcesBucket,
});

function emitBucket(bucket: TaskforcesBucket): void {
  clearTimeout(bucket.judgingTimer);
  bucket.judgingTimer = undefined;
  if (bucket.disposed) return;
  bucket.version += 1;
  for (const listener of new Set([...bucket.listeners, ...listeners])) listener();
}

/** 글 하나가 성원을 모두 깨우면 판단 소식이 성원 수만큼 잇달아 온다. 소식마다 화면을 다시 그리지 않게 모아서 알린다. */
function emitJudging(bucket: TaskforcesBucket): void {
  bucket.judgingTimer ??= setTimeout(() => emitBucket(bucket), JUDGING_EMIT_MS);
}

function readBucketTaskforce(bucket: TaskforcesBucket, id: string): Snapshot {
  return bucket.snapshots.get(id) ?? EMPTY;
}

/** `server`를 주면 그 머신의 목록이 바뀔 때만 부른다. */
export const subscribeTaskforces = (listener: () => void, server?: ServerStore | null): (() => void) => {
  const target = server === undefined ? listeners : buckets.of(server).listeners;
  target.add(listener);
  return () => { target.delete(listener); };
};

/**
 * 그 방이 있는 머신. 방은 함대 대표에 모이고, 옛 머신에 아직 남은 방도 찾는다. 목록을 읽기 전의 방은 명부에서 찾는다.
 * 어디에도 없으면 대표다.
 */
export function taskforceServer(id: string): ServerStore | null {
  const machines = getFleetMachines();
  return machines.find((server) => buckets.of(server).summaries.some((row) => row.id === id))
    ?? machines.find((server) => readConsoleRosterTaskforces(getServerAttentionSnapshot(server).roster).some((row) => row.id === id))
    ?? getFleetLead();
}

export const readTaskforces = (server: ServerStore | null): readonly TaskforceSummary[] => buckets.of(server).summaries;
export const taskforcesListed = (server: ServerStore | null): boolean => buckets.of(server).listed;
export const readFarNames = (server: ServerStore | null): Readonly<Record<string, string>> => buckets.of(server).farNames;
/** 지운 방인가. `server`를 생략하면 어느 머신에도 없는 방일 때만 참이다. */
export const wasTaskforceRemoved = (id: string, server?: ServerStore | null): boolean => server === undefined
  ? getFleetMachines().every((machine) => !buckets.of(machine).summaries.some((row) => row.id === id)) && getFleetMachines().some((machine) => buckets.of(machine).removed.has(id))
  : buckets.of(server).removed.has(id);
export const readTaskforce = (id: string, server: ServerStore | null = taskforceServer(id)): Snapshot => readBucketTaskforce(buckets.of(server), id);
export function readTaskforceCursor(id: string, server: ServerStore | null = taskforceServer(id)): TaskforceReadCursor | undefined {
  const bucket = buckets.of(server);
  ensureCursorsHydrated(bucket, server);
  return bucket.readCursors.get(id);
}
export function markTaskforceRead(id: string, seq: number, readCommodoreCount: number, server: ServerStore | null = taskforceServer(id)): void {
  const bucket = buckets.of(server);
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
  emitBucket(bucket);
}

function useTaskforceSelector<T>(select: (bucket: TaskforcesBucket, server: ServerStore | null) => T): T {
  const server = useMachine();
  const subscribe = useCallback((listener: () => void) => subscribeTaskforces(listener, server), [server]);
  const read = () => select(buckets.of(server), server);
  return useSyncExternalStore(subscribe, read, read);
}
export function useTaskforces(): readonly TaskforceSummary[] {
  return useTaskforceSelector((bucket) => bucket.summaries);
}
export function useTaskforce(id: string): Snapshot {
  return useTaskforceSelector((bucket) => readBucketTaskforce(bucket, id));
}
export function useTaskforceCursor(id: string): TaskforceReadCursor | undefined {
  return useTaskforceSelector((_bucket, server) => readTaskforceCursor(id, server));
}
export function useTaskforceUnreadCount(summary: Pick<TaskforceSummary, "id" | "lastSeq" | "counts"> | undefined): number {
  return useTaskforceSelector((_bucket, server) => summary ? computeTaskforceUnreadCount(
    { lastSeq: summary.lastSeq ?? 0, counts: summary.counts ?? { person: 0, commodore: 0 } },
    readTaskforceCursor(summary.id, server),
  ) : 0);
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
const taskforceMovedListeners = new Set<(taskforceId: string, lead: ServerStore) => void>();

/** 방이 함대 대표(`lead`)에서 열린 뒤, 옛 머신에서 놓기 전에 부른다. */
export function subscribeTaskforceMoved(listener: (taskforceId: string, lead: ServerStore) => void): () => void {
  taskforceMovedListeners.add(listener);
  return () => { taskforceMovedListeners.delete(listener); };
}

const MOVE_TRIES = 40;
const MOVE_WAIT_MS = 250;
const pause = () => new Promise<void>((resolve) => { setTimeout(resolve, MOVE_WAIT_MS); });

/** 옛 방을 보던 화면은 새 방이 열릴 때까지 그대로 두었다가 넘어간다. */
async function followMoved(bucket: TaskforcesBucket, server: ServerStore, id: string): Promise<void> {
  const lead = fleetLeadOf(server);
  if (lead === server) { forgetTaskforce(bucket, server, id); emitBucket(bucket); return; }
  for (let tries = 0; tries < MOVE_TRIES && !bucket.disposed; tries += 1) {
    await loadTaskforce(id, false, lead);
    if (readTaskforce(id, lead).loaded) {
      for (const listener of [...taskforceMovedListeners]) listener(id, lead);
      break;
    }
    await pause();
  }
  if (bucket.disposed) return;
  forgetTaskforce(bucket, server, id, lead);
  emitBucket(bucket);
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
  bucket.topicDrafts.delete(id);
  const lruIndex = bucket.loadedLedgerLru.indexOf(id);
  if (lruIndex >= 0) bucket.loadedLedgerLru.splice(lruIndex, 1);
  ensureCursorsHydrated(bucket, server);
  if (bucket.readCursors.delete(id)) persistReadCursors(bucket, server);
  for (const listener of [...taskforceRemovedListeners]) listener(id, server, movedTo);
}

const taskforceRequest = <T,>(route: keyof typeof TASKFORCE_ROUTE_NAMES, body: unknown, server: ServerStore | null, clientSendId?: string): Promise<T> =>
  post<T>(server, TASKFORCE_ROUTE_NAMES[route], body, undefined, clientSendId);

export function refreshTaskforces(server: ServerStore | null): Promise<void> {
  const bucket = buckets.of(server);
  if (bucket.disposed || server?.connection.status.get() !== "open") return Promise.resolve();
  if (bucket.refreshFlight) return bucket.refreshFlight;
  const owner = installation;
  const run = async () => {
    for (;;) {
      const started = bucket.version;
      const result = await taskforceRequest<{ taskforces: readonly TaskforceSummary[]; farNames?: Readonly<Record<string, string>> }>("list", {}, server);
      if (bucket.disposed || installation !== owner) return;
      // 읽는 동안 도착한 실시간 갱신을 오래된 목록으로 지우지 않고 다시 읽는다.
      if (started !== bucket.version) continue;
      bucket.summaries = result.taskforces.filter((row) => !bucket.removed.has(row.id));
      bucket.farNames = result.farNames ?? {};
      bucket.listed = true;
      for (const row of bucket.summaries) {
        seedReadCursorIfAbsent(bucket, server, row.id, row.lastSeq ?? 0, row.counts?.commodore ?? 0);
        const previous = readBucketTaskforce(bucket, row.id);
        if (previous.judgingAt < 0) bucket.snapshots.set(row.id, { ...previous, judging: row.judging });
      }
      emitBucket(bucket);
      return;
    }
  };
  const flight = run().finally(() => {
    if (bucket.refreshFlight === flight) bucket.refreshFlight = null;
  });
  bucket.refreshFlight = flight;
  return flight;
}

export function loadTaskforce(id: string, older = false, server: ServerStore | null = taskforceServer(id)): Promise<void> {
  const bucket = buckets.of(server);
  if (bucket.disposed || bucket.removed.has(id)) return Promise.resolve();
  const key = `${id}:${older}`;
  const flight = bucket.flights.get(key);
  if (flight) return flight;
  const owner = installation;
  const oldState = readBucketTaskforce(bucket, id).state;
  const oldJudging = readBucketTaskforce(bucket, id).judging;
  const before = older ? readBucketTaskforce(bucket, id).entries[0]?.seq : undefined;
  const run = taskforceRequest<ReadResult>("read", { taskforceId: id, ...(before !== undefined ? { before } : {}) }, server)
    .then((result) => {
      if (bucket.disposed || installation !== owner || bucket.removed.has(id)) return;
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
    }).catch(() => { if (!bucket.disposed && installation === owner && !bucket.removed.has(id)) bucket.snapshots.set(id, { ...readBucketTaskforce(bucket, id), error: true }); })
    .finally(() => { if (bucket.flights.get(key) === run) bucket.flights.delete(key); if (!bucket.disposed && installation === owner) emitBucket(bucket); });
  bucket.flights.set(key, run);
  return run;
}

export async function mutateTaskforce(route: Exclude<keyof typeof TASKFORCE_ROUTE_NAMES, "list" | "read" | "image">, body: unknown, onEntry: ((entry: TaskforceLedgerEntry) => void) | undefined, clientSendId: string | undefined, home: ServerStore | null): Promise<TaskforceState | undefined> {
  let server = home;
  let bucket = buckets.of(server);
  const owner = installation;
  type Answer = { taskforce?: TaskforceState; entry?: TaskforceLedgerEntry; initialEntry?: TaskforceLedgerEntry; deleted?: string; repeated?: boolean };
  const send = () => taskforceRequest<Answer>(route, body, server, clientSendId);
  const result = await send().catch(async (error: unknown): Promise<Answer> => {
    // 말하는 사이에 방이 옮겨졌다. 새 방에 그대로 다시 보낸다. 옛 방에는 적히지 않았다.
    const lead = server && fleetLeadOf(server);
    if (!(error instanceof Error) || error.message !== TASKFORCE_MOVED || !lead || lead === server) throw error;
    server = lead;
    bucket = buckets.of(server);
    for (let tries = 0; ; tries += 1) {
      try { return await send(); }
      catch (failure) { if (!(failure instanceof Error) || failure.message !== "unknown_taskforce" || tries >= MOVE_TRIES) throw failure; }
      await pause();
    }
  });
  if (bucket.disposed || installation !== owner) return;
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
  emitBucket(bucket);
  if (result.repeated) throw new Error(TASKFORCE_ALREADY_RESUMED);
  return result.taskforce;
}

/** 다른 곳에서 먼저 이어 간 논의. */
export const TASKFORCE_ALREADY_RESUMED = "taskforce_not_paused";

/** 상한에서 멈춘 논의를 이어 간다. 이미 이어졌으면 `TASKFORCE_ALREADY_RESUMED`를 던진다. */
/** 방 이름을 바꾼다. 왼쪽 줄과 대화 머리가 함께 쓴다. */
export async function renameTaskforce(id: string, name: string, server: ServerStore | null = taskforceServer(id)): Promise<void> {
  await mutateTaskforce("update", { taskforceId: id, name: name.slice(0, MAX_TASKFORCE_NAME) }, undefined, undefined, server);
}

/** 저장하지 않은 주제 초안. 없으면 `undefined`다. */
export const readTaskforceTopicDraft = (id: string, server: ServerStore | null): string | undefined => buckets.of(server).topicDrafts.get(id);
export function rememberTaskforceTopicDraft(id: string, draft: string | null, server: ServerStore | null): void {
  const { topicDrafts } = buckets.of(server);
  if (draft === null) topicDrafts.delete(id);
  else topicDrafts.set(id, draft);
}

export async function resumeTaskforce(state: TaskforceState, server: ServerStore | null = taskforceServer(state.id)): Promise<void> {
  await mutateTaskforce("continue", { taskforceId: state.id, pauseSeq: state.chain.pause?.seq ?? state.lastSeq }, undefined, undefined, server);
}

export function installTaskforces(next: CommodoreClientDeps): () => void {
  const own = installation = {};
  // 함대의 모든 머신의 방을 읽는다. 아직 이어지지 않은 머신은 이어질 때 읽는다.
  const offMachines = onEveryMachine((server) => {
    const refresh = () => { void refreshTaskforces(server).catch(() => {}); };
    refresh();
    return server.subscribeStatus((status) => { if (status === "open") refresh(); });
  });
  const off = next.consoleEvents.subscribe("commodore", (payload, server) => {
    if (installation !== own) return;
    const bucket = buckets.of(server);
    if (bucket.disposed) return;
    const event = payload as TaskforceEvent | null;
    if (!event?.op?.startsWith("taskforce-")) return;
    const id = event.taskforceId;
    if (event.op === "taskforce-state") rememberState(bucket, server, event.state);
    if (event.op === "taskforce-ledger") {
      if (event.entry.speaker.kind === "person") noteSentBubbleEcho(event.clientSendId, String(event.entry.seq));
      rememberEntries(bucket, id, [event.entry], Date.now());
    }
    if (event.op === "taskforce-removed" && event.moved) { void followMoved(bucket, server, id); return; }
    if (event.op === "taskforce-removed") forgetTaskforce(bucket, server, id);
    if (event.op === "taskforce-judging") {
      rememberJudging(bucket, event);
      emitJudging(bucket);
      return;
    }
    emitBucket(bucket);
  });
  const offReconnect = next.consoleEvents.onReconnect?.((server) => {
    if (installation !== own) return;
    const bucket = buckets.of(server);
    if (bucket.disposed) return;
    for (const [id, snapshot] of bucket.snapshots) {
      bucket.snapshots.set(id, { ...snapshot, judging: [], reviewing: [], outcomes: EMPTY_OUTCOMES, judgingAt: -1 });
      if (snapshot.loaded) void loadTaskforce(id, false, server);
    }
    emitBucket(bucket);
    void refreshTaskforces(server).catch(() => {});
  });
  return () => {
    offMachines();
    off();
    offReconnect?.();
    if (installation !== own) return;
    installation = null;
    for (const server of getFleetMachines()) {
      const bucket = buckets.of(server);
      bucket.flights.clear();
      bucket.refreshFlight = null;
    }
  };
}
