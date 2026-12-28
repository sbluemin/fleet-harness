import { useCallback, useSyncExternalStore } from "react";

import type { ExpandedSurfaceOpenRequest } from "../../../shared/expanded-surface.js";

import {
  CONVERSATION_WORKBENCH_API_PATH,
  EMPTY_WORKBENCH_LAYOUT,
  EMPTY_WORKBENCH_STACK,
  isWorkbenchEmpty,
  sanitizeLayoutBook,
  sanitizeWorkbenchParams,
  WORKBENCH_MAX_TILES_PER_COLUMN,
  workbenchTiles,
  type WorkbenchLayout,
  type WorkbenchStack,
  type WorkbenchTile,
  type WorkbenchTileSource,
} from "@fleet-console/protocol/features/workspace/shared/conversation-workbench";
import { isServerBootAuthorized } from "../../../../../core/client/src/runtime/server-boot.js";
import { createServerBucket, getActiveServer } from "../../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../../core/client/src/runtime/server-store.js";
import { drainResponse } from "../../../../../connection/response-body.js";

/**
 * 사령관별 도구 작업대 — 목표·구성원 화면은 소유 사령관과 같은 도구 키로 배치를 읽는다.
 *
 * 배치는 도구 키마다 하나이고 서버에 저장된다(`/api/v1/conversation-workbench`). 처음 붙을 때 한 번 읽고, 바뀐 키의 배치만
 * 잠시 모아 쓴다. 칸이 무엇을 그리는지는 이 스토어가 모른다 — 칸의 출처(entry·surface)와 자리만 안다.
 *
 * 포커스(어느 칸을 마지막에 만졌는가)는 저장하지 않는 화면 상태다.
 * 서버별 상태는 `ServerStore.retain("workspace:workbench")`에 분리 보관하고, 호스트 포트(`toolEntryIds`·`surfaceClosed`·`closeGuard`)는 문서 수명 동안 유지한다.
 */

export const WORKBENCH_RETAIN_KEY = "workspace:workbench";

type Listener = () => void;

/** 칸의 지금 자리. */
type WorkbenchTilePlace =
  | { readonly area: "column"; readonly column: number; readonly index: number }
  | { readonly area: "below"; readonly index: number };

interface SurfaceSnapshot {
  readonly instances: readonly { readonly instanceId: string; readonly surfaceId: string; readonly params: Readonly<Record<string, string>>; readonly weight: number }[];
  readonly focusedInstanceId: string | null;
}

export interface WorkbenchParkedPane {
  readonly paneId: string;
  readonly params: Readonly<Record<string, string>>;
}

const EMPTY_SURFACE_SNAPSHOT: SurfaceSnapshot = { instances: [], focusedInstanceId: null };
const SAVE_DELAY_MS = 400;
const NON_CONVERSATION_KEY = "console";

interface WorkbenchBucket {
  layouts: Map<string, WorkbenchLayout>;
  readonly parkedPanes: Map<string, readonly WorkbenchParkedPane[]>;
  readonly forgottenKeys: Set<string>;
  currentKey: string;
  focusedTileId: string | null;
  loadState: "idle" | "loading" | "loaded";
  /** 읽기 전에는 빈 배치의 스냅샷이 아니라 조작 의도를 보관한다. 사령관을 옮겨도 원래 키에 적용한다. */
  readonly pendingChanges: { readonly key: string; readonly apply: () => void }[];
  /** 수화 전 open이 돌려준 임시 id — 이미 저장된 같은 출처의 칸을 재사용하면 그 id로 이어 준다. */
  readonly pendingTileIds: Map<string, { readonly key: string; readonly id: string | null }>;
  replayingChanges: boolean;
  readonly dirty: Set<string>;
  saveTimer: ReturnType<typeof setTimeout> | null;
  pendingClose: { readonly tileId: string; readonly message: string } | null;
  surfaceSnapshot: SurfaceSnapshot;
  surfaceSnapshotVersion: number;
  tileSeq: number;
  version: number;
  loadGeneration: number;
  disposed: boolean;
}

function createWorkbenchBucket(): WorkbenchBucket {
  return {
    layouts: new Map(),
    parkedPanes: new Map(),
    forgottenKeys: new Set(),
    currentKey: NON_CONVERSATION_KEY,
    focusedTileId: null,
    loadState: "idle",
    pendingChanges: [],
    pendingTileIds: new Map(),
    replayingChanges: false,
    dirty: new Set(),
    saveTimer: null,
    pendingClose: null,
    surfaceSnapshot: EMPTY_SURFACE_SNAPSHOT,
    surfaceSnapshotVersion: -1,
    tileSeq: 0,
    version: 0,
    loadGeneration: 0,
    disposed: false,
  };
}

function resetBucket(bucket: WorkbenchBucket): void {
  bucket.loadGeneration += 1;
  bucket.forgottenKeys.clear();
  bucket.layouts = new Map();
  bucket.parkedPanes.clear();
  bucket.currentKey = NON_CONVERSATION_KEY;
  bucket.focusedTileId = null;
  bucket.loadState = "idle";
  bucket.pendingChanges.length = 0;
  bucket.pendingTileIds.clear();
  bucket.replayingChanges = false;
  bucket.dirty.clear();
  bucket.pendingClose = null;
  bucket.surfaceSnapshot = EMPTY_SURFACE_SNAPSHOT;
  bucket.surfaceSnapshotVersion = -1;
  if (bucket.saveTimer !== null) {
    clearTimeout(bucket.saveTimer);
    bucket.saveTimer = null;
  }
  bucket.version += 1;
}

function disposeWorkbenchBucket(bucket: WorkbenchBucket): void {
  bucket.disposed = true;
  resetBucket(bucket);
}

const workbenchBucket = createServerBucket<WorkbenchBucket>({
  key: WORKBENCH_RETAIN_KEY,
  create: createWorkbenchBucket,
  dispose: disposeWorkbenchBucket,
});
const listeners = new Set<Listener>();
let globalVersion = 0;

function resolveBucket(target?: ServerStore | null): { readonly bucket: WorkbenchBucket; readonly server: ServerStore | null } {
  return workbenchBucket.resolve(target);
}

function emitAllListeners(): void {
  for (const listener of [...listeners]) listener();
}

function notifyBucket(bucket: WorkbenchBucket, server: ServerStore | null): void {
  if (bucket.disposed) return;
  bucket.version += 1;
  globalVersion += 1;
  if (bucket.replayingChanges) return;
  if (server === getActiveServer()) emitAllListeners();
}

workbenchBucket.subscribeActive((nextStore, reason, previousStore) => {
  if (reason !== "initial" && previousStore !== nextStore) {
    globalVersion += 1;
    emitAllListeners();
  }
});

export function subscribeWorkbench(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getWorkbenchVersion(): number {
  return globalVersion;
}

function getBucketLayout(bucket: WorkbenchBucket): WorkbenchLayout {
  return bucket.layouts.get(bucket.currentKey) ?? EMPTY_WORKBENCH_LAYOUT;
}

/** 지금 대화의 배치. 같은 상태에는 같은 객체다. */
export function getWorkbenchLayout(server?: ServerStore | null): WorkbenchLayout {
  return getBucketLayout(resolveBucket(server).bucket);
}

export function getWorkbenchKey(server?: ServerStore | null): string {
  return resolveBucket(server).bucket.currentKey;
}

export function getWorkbenchFocusedTileId(server?: ServerStore | null): string | null {
  return resolveBucket(server).bucket.focusedTileId;
}

export function useWorkbenchLayout(): WorkbenchLayout {
  const bucket = workbenchBucket.useActive();
  const getSnapshot = useCallback(
    () => getBucketLayout(bucket),
    [bucket],
  );
  return useSyncExternalStore(subscribeWorkbench, getSnapshot, getSnapshot);
}

export function useWorkbenchFocusedTileId(): string | null {
  const bucket = workbenchBucket.useActive();
  const getSnapshot = useCallback(
    () => bucket.focusedTileId,
    [bucket],
  );
  return useSyncExternalStore(subscribeWorkbench, getSnapshot, () => null);
}

/** 대화 칸이 보이는 대화를 알린다. 대화가 아닌 화면(새 세션·빈 칸)은 null — 그 자리의 Console 도구는 한 배치를 함께 쓴다. */
export function setWorkbenchConversation(key: string | null, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  const next = key && !bucket.forgottenKeys.has(key) ? key : NON_CONVERSATION_KEY;
  if (next === bucket.currentKey) return;
  bucket.currentKey = next;
  bucket.focusedTileId = null;
  bucket.pendingClose = null;
  notifyBucket(bucket, server);
}

/** 삭제된 대화의 읽기·보류 저장도 폐기한다. 서버 삭제를 빈 배치 쓰기로 흉내 내지 않는다. */
export function forgetWorkbenchConversation(key: string, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  bucket.forgottenKeys.add(key);
  bucket.layouts.delete(key);
  bucket.parkedPanes.delete(key);
  bucket.dirty.delete(key);
  for (let index = bucket.pendingChanges.length - 1; index >= 0; index -= 1) {
    if (bucket.pendingChanges[index]!.key === key) bucket.pendingChanges.splice(index, 1);
  }
  for (const [id, value] of bucket.pendingTileIds) {
    if (value.key === key) bucket.pendingTileIds.delete(id);
  }
  if (bucket.currentKey === key) {
    bucket.currentKey = NON_CONVERSATION_KEY;
    bucket.focusedTileId = null;
    bucket.pendingClose = null;
  }
  notifyBucket(bucket, server);
}

/** 대화를 떠날 때 보이던 레일 페인을 서버 버킷에 보관한다. 빈 목록은 엔트리를 지운다. */
export function setWorkbenchParkedPanes(
  key: string,
  panes: readonly WorkbenchParkedPane[],
  targetServer?: ServerStore | null,
): void {
  const { bucket } = resolveBucket(targetServer);
  if (panes.length === 0 || bucket.forgottenKeys.has(key)) {
    bucket.parkedPanes.delete(key);
    return;
  }
  bucket.parkedPanes.set(key, panes);
}

export function getWorkbenchParkedPanes(
  key: string,
  targetServer?: ServerStore | null,
): readonly WorkbenchParkedPane[] | undefined {
  return resolveBucket(targetServer).bucket.parkedPanes.get(key);
}

// ── 저장 ──────────────────────────────────────────────────────────────────

function loadWorkbenchLayoutsInBucket(bucket: WorkbenchBucket, server: ServerStore | null, force = false): void {
  if (bucket.disposed || !server || !isServerBootAuthorized(server)) return;
  if (!force && bucket.loadState !== "idle") return;
  const status = server.connection.status.get();
  if (status !== "open" && status !== "reconnecting") return;
  const wasLoaded = bucket.loadState === "loaded";
  if (!wasLoaded) bucket.loadState = "loading";
  const capturedGeneration = ++bucket.loadGeneration;
  void server.request(CONVERSATION_WORKBENCH_API_PATH, { headers: { Accept: "application/json" } })
    .then(async (response) => {
      if (!response.ok) throw new Error("Workbench load failed");
      return await response.json() as unknown;
    })
    .then((body) => {
      if (bucket.disposed || capturedGeneration !== bucket.loadGeneration) return;
      const book = sanitizeLayoutBook(body !== null && typeof body === "object" ? (body as { readonly layouts?: unknown }).layouts : null);
      const nextLayouts = new Map(Object.entries(book).filter(([key]) => !bucket.forgottenKeys.has(key)).map(([key, stored]) => [key, singleColumnLayout(stored.layout)]));
      // 아직 서버에 저장하지 않은 로컬 배치는 재조회 스냅숏으로 덮지 않는다.
      for (const dirtyKey of bucket.dirty) {
        const local = bucket.layouts.get(dirtyKey);
        if (local) nextLayouts.set(dirtyKey, local);
        else nextLayouts.delete(dirtyKey);
      }
      bucket.layouts = nextLayouts;
      bucket.loadState = "loaded";
      if (bucket.focusedTileId !== null && !workbenchTiles(getBucketLayout(bucket)).some((tile) => tile.id === bucket.focusedTileId)) {
        bucket.focusedTileId = null;
      }
      const activeKey = bucket.currentKey;
      const focusByKey = new Map<string, string | null>([[activeKey, bucket.focusedTileId]]);
      const closeByKey = new Map<string, WorkbenchBucket["pendingClose"]>([[activeKey, bucket.pendingClose]]);
      bucket.replayingChanges = true;
      try {
        for (const change of bucket.pendingChanges.splice(0)) {
          bucket.currentKey = change.key;
          bucket.focusedTileId = focusByKey.get(bucket.currentKey) ?? null;
          bucket.pendingClose = closeByKey.get(bucket.currentKey) ?? null;
          change.apply();
          focusByKey.set(bucket.currentKey, bucket.focusedTileId);
          closeByKey.set(bucket.currentKey, bucket.pendingClose);
        }
      } finally {
        bucket.currentKey = activeKey;
        bucket.focusedTileId = focusByKey.get(activeKey) ?? null;
        bucket.pendingClose = closeByKey.get(activeKey) ?? null;
        bucket.replayingChanges = false;
      }
      notifyBucket(bucket, server);
    }, () => {
      if (bucket.disposed || capturedGeneration !== bucket.loadGeneration) return;
      // 이미 읽은 배치가 있으면 유지하고, 첫 읽기 실패만 idle로 되돌린다.
      if (!wasLoaded) bucket.loadState = "idle";
    });
}

/** 서버의 배치를 먼저 읽고, 기다리던 조작을 그 배치 위에 순서대로 적용한다. 읽기 실패를 빈 배치로 저장하지 않는다. */
export function loadWorkbenchLayouts(targetServer?: ServerStore | null, options?: { readonly force?: boolean }): void {
  const { bucket, server } = resolveBucket(targetServer);
  loadWorkbenchLayoutsInBucket(bucket, server, options?.force === true);
}

function deferUntilLoaded(bucket: WorkbenchBucket, server: ServerStore | null, apply: () => void): boolean {
  if (bucket.loadState === "loaded") return false;
  bucket.pendingChanges.push({ key: bucket.currentKey, apply });
  loadWorkbenchLayoutsInBucket(bucket, server);
  return true;
}

function resolvedTileId(bucket: WorkbenchBucket, tileId: string): string {
  // 자리가 없어 열리지 않은 임시 id는 어느 실제 칸과도 맞지 않는다.
  const resolved = bucket.pendingTileIds.get(tileId);
  return resolved?.key === bucket.currentKey ? resolved.id ?? tileId : tileId;
}

function scheduleSave(bucket: WorkbenchBucket, server: ServerStore | null, key: string): void {
  if (bucket.disposed || bucket.forgottenKeys.has(key)) return;
  bucket.dirty.add(key);
  if (bucket.saveTimer !== null) return;
  bucket.saveTimer = setTimeout(() => flushWorkbenchSavesInBucket(bucket, server), SAVE_DELAY_MS);
}

function flushWorkbenchSavesInBucket(bucket: WorkbenchBucket, server: ServerStore | null): void {
  if (bucket.saveTimer !== null) {
    clearTimeout(bucket.saveTimer);
    bucket.saveTimer = null;
  }
  if (bucket.disposed || bucket.loadState !== "loaded") return;
  if (!server) {
    bucket.dirty.clear();
    return;
  }
  for (const key of bucket.dirty) {
    const layout = bucket.layouts.get(key) ?? null;
    void server.request(CONVERSATION_WORKBENCH_API_PATH, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ key, layout: layout === null || isWorkbenchEmpty(layout) ? null : persistable(layout) }),
      keepalive: true,
    }).then(drainResponse, () => undefined);
  }
  bucket.dirty.clear();
}

/** 모아 둔 배치를 지금 쓴다. 실패해도 화면의 배치는 그대로다 — 다음 변경이 다시 쓴다. */
export function flushWorkbenchSaves(targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  flushWorkbenchSavesInBucket(bucket, server);
}

/** 저장하는 모양 — 펼침은 남기되(재시작 뒤에도 돌아온다) 화면 상태(포커스)는 싣지 않는다. */
function persistable(layout: WorkbenchLayout): WorkbenchLayout {
  return layout;
}

function commit(
  bucket: WorkbenchBucket,
  server: ServerStore | null,
  next: WorkbenchLayout,
  options: { readonly persist?: boolean } = {},
): void {
  const key = bucket.currentKey;
  if (bucket.disposed || bucket.forgottenKeys.has(key)) return;
  const previous = bucket.layouts.get(key) ?? EMPTY_WORKBENCH_LAYOUT;
  if (next === previous) return;
  const map = new Map(bucket.layouts);
  if (isWorkbenchEmpty(next)) map.delete(key);
  else map.set(key, next);
  bucket.layouts = map;
  if (options.persist !== false) scheduleSave(bucket, server, key);
  notifyBucket(bucket, server);
}

// ── 순수 조작 ─────────────────────────────────────────────────────────────

interface MutableStack { tiles: WorkbenchTile[]; weights: number[] }
interface MutableLayout {
  columns: MutableStack[];
  columnWeights: number[];
  below: MutableStack;
  splitRatio: number | null;
  belowRatio: number | null;
  expandedTileId: string | null;
}

function thaw(layout: WorkbenchLayout): MutableLayout {
  return {
    columns: layout.columns.map((column) => ({ tiles: [...column.tiles], weights: [...column.weights] })),
    columnWeights: [...layout.columnWeights],
    below: { tiles: [...layout.below.tiles], weights: [...layout.below.weights] },
    splitRatio: layout.splitRatio,
    belowRatio: layout.belowRatio,
    expandedTileId: layout.expandedTileId,
  };
}

function freeze(layout: MutableLayout): WorkbenchLayout {
  const columns: WorkbenchStack[] = [];
  const columnWeights: number[] = [];
  layout.columns.forEach((column, index) => {
    if (column.tiles.length === 0) return;
    columns.push({ tiles: column.tiles, weights: column.weights });
    columnWeights.push(layout.columnWeights[index] ?? 1);
  });
  const tiles = new Set([...columns.flatMap((column) => column.tiles), ...layout.below.tiles].map((tile) => tile.id));
  return {
    columns,
    columnWeights,
    below: layout.below.tiles.length === 0 ? EMPTY_WORKBENCH_STACK : { tiles: layout.below.tiles, weights: layout.below.weights },
    splitRatio: layout.splitRatio,
    belowRatio: layout.belowRatio,
    expandedTileId: layout.expandedTileId !== null && tiles.has(layout.expandedTileId) ? layout.expandedTileId : null,
  };
}

/**
 * keep 이 고른 칸만 남긴 배치 — 화면에 세울 모양만 만들고 저장 배치는 건드리지 않는다. 빈 열은 걷히고, 걷힌 칸을 펼쳐 두었으면 펼침도 풀린다.
 * 모두 남으면 같은 배치를 그대로 돌려준다.
 */
export function workbenchLayoutKeeping(layout: WorkbenchLayout, keep: (tile: WorkbenchTile) => boolean): WorkbenchLayout {
  if (workbenchTiles(layout).every(keep)) return layout;
  const draft = thaw(layout);
  for (const stack of [...draft.columns, draft.below]) {
    for (let index = stack.tiles.length - 1; index >= 0; index -= 1) {
      if (keep(stack.tiles[index]!)) continue;
      stack.tiles.splice(index, 1);
      stack.weights.splice(index, 1);
    }
  }
  const next = freeze(draft);
  return isWorkbenchEmpty(next) ? EMPTY_WORKBENCH_LAYOUT : next;
}

function averageWeight(weights: readonly number[]): number {
  return weights.length === 0 ? 1 : weights.reduce((sum, weight) => sum + weight, 0) / weights.length;
}

function findWorkbenchTile(bucket: WorkbenchBucket, layout: WorkbenchLayout, tileId: string): { readonly tile: WorkbenchTile; readonly place: WorkbenchTilePlace } | null {
  tileId = resolvedTileId(bucket, tileId);
  for (let column = 0; column < layout.columns.length; column += 1) {
    const index = layout.columns[column]!.tiles.findIndex((tile) => tile.id === tileId);
    if (index !== -1) return { tile: layout.columns[column]!.tiles[index]!, place: { area: "column", column, index } };
  }
  const index = layout.below.tiles.findIndex((tile) => tile.id === tileId);
  return index === -1 ? null : { tile: layout.below.tiles[index]!, place: { area: "below", index } };
}

function sameSource(tile: WorkbenchTile, source: WorkbenchTileSource): boolean {
  if (tile.kind !== source.kind) return false;
  if (tile.kind === "entry" && source.kind === "entry") return tile.entryId === source.entryId;
  if (tile.kind === "surface" && source.kind === "surface") return tile.surfaceId === source.surfaceId;
  return false;
}

function nextTileId(bucket: WorkbenchBucket): string {
  bucket.tileSeq += 1;
  return `t${Date.now().toString(36)}${bucket.tileSeq.toString(36)}`;
}

function removeTile(draft: MutableLayout, tileId: string): { readonly tile: WorkbenchTile; readonly weight: number } | null {
  for (let column = 0; column < draft.columns.length; column += 1) {
    const stack = draft.columns[column]!;
    const index = stack.tiles.findIndex((tile) => tile.id === tileId);
    if (index === -1) continue;
    const [tile] = stack.tiles.splice(index, 1);
    const [weight] = stack.weights.splice(index, 1);
    return { tile: tile!, weight: weight ?? 1 };
  }
  const index = draft.below.tiles.findIndex((tile) => tile.id === tileId);
  if (index === -1) return null;
  const [tile] = draft.below.tiles.splice(index, 1);
  const [weight] = draft.below.weights.splice(index, 1);
  return { tile: tile!, weight: weight ?? 1 };
}

/** 빈 열을 걷어 낸다. */
function dropEmptyColumns(draft: MutableLayout): void {
  const columns: MutableStack[] = [];
  const weights: number[] = [];
  draft.columns.forEach((column, index) => {
    if (column.tiles.length === 0) return;
    columns.push(column);
    weights.push(draft.columnWeights[index] ?? 1);
  });
  draft.columns = columns;
  draft.columnWeights = weights;
}

/**
 * 작업대는 대화 오른쪽 한 열이다. 칸은 연 순서대로 쌓이며 열이 차 있으면 false다.
 */
function insertIntoColumn(draft: MutableLayout, tile: WorkbenchTile): boolean {
  if (draft.columns.length === 0) {
    draft.columns.push({ tiles: [tile], weights: [1] });
    draft.columnWeights = [1];
    return true;
  }
  const column = draft.columns[0]!;
  if (column.tiles.length >= WORKBENCH_MAX_TILES_PER_COLUMN) return false;
  const at = column.tiles.length;
  column.tiles.splice(at, 0, tile);
  column.weights.splice(at, 0, averageWeight(column.weights));
  return true;
}

/**
 * 저장된 배치를 한 열 모양으로 읽는다 — 이동 기능이 있던 때의 여러 열·대화 아래 줄은 열 순서, 그다음 아래 줄 순서로 한 열에 모으고
 * 합친다. 칸마다 가중치는 따라간다. 한 열에 들지 못한 칸은 닫힌 채로 읽는다. 이미 그 모양이면 같은 배치를 돌려준다.
 */
function singleColumnLayout(layout: WorkbenchLayout): WorkbenchLayout {
  if (layout.columns.length <= 1 && layout.below.tiles.length === 0) return layout;
  const entries = [...layout.columns, layout.below].flatMap((stack) => stack.tiles.map((tile, index) => ({ tile, weight: stack.weights[index] ?? 1 })));
  const kept = entries.slice(0, WORKBENCH_MAX_TILES_PER_COLUMN);
  if (kept.length === 0) return EMPTY_WORKBENCH_LAYOUT;
  const ids = new Set(kept.map(({ tile }) => tile.id));
  return {
    columns: [{ tiles: kept.map(({ tile }) => tile), weights: kept.map(({ weight }) => weight) }],
    columnWeights: [1],
    below: EMPTY_WORKBENCH_STACK,
    splitRatio: layout.splitRatio,
    belowRatio: layout.belowRatio,
    expandedTileId: layout.expandedTileId !== null && ids.has(layout.expandedTileId) ? layout.expandedTileId : null,
  };
}

// ── 조작 ──────────────────────────────────────────────────────────────────

export interface OpenTileOptions {
  /** 같은 출처의 칸이 있으면 그 칸을 쓴다(기본). false 면 하나 더 연다. */
  readonly reuse?: boolean;
}

function openWorkbenchTileInBucket(
  bucket: WorkbenchBucket,
  server: ServerStore | null,
  source: WorkbenchTileSource,
  options: OpenTileOptions = {},
): string | null {
  if (bucket.loadState !== "loaded") {
    const id = nextTileId(bucket);
    deferUntilLoaded(bucket, server, () => {
      bucket.pendingTileIds.set(id, { key: bucket.currentKey, id: openLoadedWorkbenchTile(bucket, server, source, options, id) });
    });
    return id;
  }
  return openLoadedWorkbenchTile(bucket, server, source, options);
}

/** 칸을 연다. 같은 출처는 재사용한다(표면은 params 를 갈아탄다). 수화 전에는 후속 조작용 임시 id, 수화 뒤 자리가 없으면 null. */
export function openWorkbenchTile(source: WorkbenchTileSource, options: OpenTileOptions = {}, targetServer?: ServerStore | null): string | null {
  const { bucket, server } = resolveBucket(targetServer);
  return openWorkbenchTileInBucket(bucket, server, source, options);
}

function openLoadedWorkbenchTile(
  bucket: WorkbenchBucket,
  server: ServerStore | null,
  source: WorkbenchTileSource,
  options: OpenTileOptions,
  reservedId?: string,
): string | null {
  const layout = getBucketLayout(bucket);
  if (options.reuse !== false) {
    const existing = workbenchTiles(layout).find((tile) => sameSource(tile, source));
    if (existing) {
      let next = layout;
      if (existing.kind === "surface" && source.kind === "surface" && !sameParams(existing.params, source.params)) {
        next = replaceTile(layout, existing.id, { ...existing, params: sanitizeWorkbenchParams(source.params) });
      }
      // 펼친 다른 칸이 있으면 접는다 — 여는 것은 보려는 뜻이다.
      if (next.expandedTileId !== null && next.expandedTileId !== existing.id) next = { ...next, expandedTileId: null };
      commit(bucket, server, next);
      focusWorkbenchTileInBucket(bucket, server, existing.id);
      return existing.id;
    }
  }
  const draft = thaw(layout);
  const id = reservedId ?? nextTileId(bucket);
  const tile: WorkbenchTile = source.kind === "surface"
    ? { id, kind: "surface", surfaceId: source.surfaceId, params: sanitizeWorkbenchParams(source.params) }
    : { id, kind: "entry", entryId: source.entryId };
  if (!insertIntoColumn(draft, tile)) return null;
  draft.expandedTileId = null;
  bucket.focusedTileId = id;
  commit(bucket, server, freeze(draft));
  return id;
}

function replaceTile(layout: WorkbenchLayout, tileId: string, tile: WorkbenchTile): WorkbenchLayout {
  const swap = (stack: WorkbenchStack): WorkbenchStack => stack.tiles.some((candidate) => candidate.id === tileId)
    ? { tiles: stack.tiles.map((candidate) => (candidate.id === tileId ? tile : candidate)), weights: stack.weights }
    : stack;
  return { ...layout, columns: layout.columns.map(swap), below: swap(layout.below) };
}

function sameParams(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/** 닫힌 표면 칸을 알릴 곳 — 확대 표면 스토어의 닫힘 통보 배달부가 묶인다(문서 수명 유지). */
let surfaceClosed: (closed: readonly { readonly surfaceId: string; readonly instanceId: string; readonly params: Readonly<Record<string, string>> }[]) => void = () => undefined;

export function bindWorkbenchSurfaceCloseNotifier(notifier: typeof surfaceClosed): () => void {
  surfaceClosed = notifier;
  return () => { if (surfaceClosed === notifier) surfaceClosed = () => undefined; };
}

/**
 * 사람이 닫는 길(닫기 단추·도구 아이콘)에서 닫기 전에 물어볼 말 — 칸을 그리는 쪽이 서술자의 `confirmClose`로 답한다(문서 수명 유지).
 * null 이면 묻지 않는다.
 */
type CloseGuard = (tile: WorkbenchTile) => string | null | Promise<string | null>;
let closeGuard: CloseGuard = () => null;

export function bindWorkbenchCloseGuard(guard: CloseGuard): () => void {
  closeGuard = guard;
  return () => { if (closeGuard === guard) closeGuard = () => null; };
}

export function useWorkbenchPendingClose(): { readonly tileId: string; readonly message: string } | null {
  const bucket = workbenchBucket.useActive();
  const getSnapshot = useCallback(
    () => bucket.pendingClose,
    [bucket],
  );
  return useSyncExternalStore(subscribeWorkbench, getSnapshot, () => null);
}

function askBeforeClose(bucket: WorkbenchBucket, server: ServerStore | null, tileId: string, message: string): void {
  bucket.pendingClose = { tileId, message };
  notifyBucket(bucket, server);
}

export function cancelWorkbenchClose(): void {
  const { bucket, server } = resolveBucket();
  if (bucket.pendingClose === null) return;
  bucket.pendingClose = null;
  notifyBucket(bucket, server);
}

function closeWorkbenchTileInBucket(
  bucket: WorkbenchBucket,
  server: ServerStore | null,
  tileId: string,
  options: { readonly confirmed?: boolean } = {},
): void {
  if (deferUntilLoaded(bucket, server, () => closeWorkbenchTileInBucket(bucket, server, tileId, options))) return;
  tileId = resolvedTileId(bucket, tileId);
  if (options.confirmed !== true) {
    const found = findWorkbenchTile(bucket, getBucketLayout(bucket), tileId);
    const answer = found === null ? null : closeGuard(found.tile);
    if (answer instanceof Promise) {
      // 물을지는 표면이 서버에 물어 답한다 — 그 사이 대화가 바뀌었거나 칸이 이미 닫혔으면 아무것도 하지 않는다.
      const key = bucket.currentKey;
      void answer.catch(() => null).then((message) => {
        if (bucket.disposed || bucket.currentKey !== key || findWorkbenchTile(bucket, getBucketLayout(bucket), tileId) === null) return;
        if (message === null) closeWorkbenchTileInBucket(bucket, server, tileId, { confirmed: true });
        else askBeforeClose(bucket, server, tileId, message);
      });
      return;
    }
    if (answer !== null) {
      askBeforeClose(bucket, server, tileId, answer);
      return;
    }
  }
  if (bucket.pendingClose?.tileId === tileId) bucket.pendingClose = null;
  const draft = thaw(getBucketLayout(bucket));
  const removed = removeTile(draft, tileId);
  if (removed === null) return;
  dropEmptyColumns(draft);
  if (draft.expandedTileId === tileId) draft.expandedTileId = null;
  if (bucket.focusedTileId === tileId) bucket.focusedTileId = null;
  commit(bucket, server, freeze(draft));
  if (removed.tile.kind === "surface") surfaceClosed([{ surfaceId: removed.tile.surfaceId, instanceId: removed.tile.id, params: removed.tile.params }]);
}

/**
 * 칸을 닫는다. 사람이 닫는 길이면 먼저 물을 말이 있는지 보고, 있으면 칸이 한 줄로 묻는다(`confirmed`로 다시 부르면 닫는다).
 * 표면이 스스로 부르는 `close()`와 확인을 마친 닫기는 묻지 않는다.
 */
export function closeWorkbenchTile(tileId: string, options: { readonly confirmed?: boolean } = {}, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  closeWorkbenchTileInBucket(bucket, server, tileId, options);
}

function closeWhereInBucket(bucket: WorkbenchBucket, server: ServerStore | null, predicate: (tile: WorkbenchTile) => boolean): void {
  if (deferUntilLoaded(bucket, server, () => closeWhereInBucket(bucket, server, predicate))) return;
  const targets = workbenchTiles(getBucketLayout(bucket)).filter(predicate);
  for (const tile of targets) closeWorkbenchTileInBucket(bucket, server, tile.id);
}

function focusWorkbenchTileInBucket(bucket: WorkbenchBucket, server: ServerStore | null, tileId: string | null): void {
  if (deferUntilLoaded(bucket, server, () => focusWorkbenchTileInBucket(bucket, server, tileId))) return;
  if (tileId !== null) {
    tileId = resolvedTileId(bucket, tileId);
    if (findWorkbenchTile(bucket, getBucketLayout(bucket), tileId) === null) return;
  }
  if (bucket.focusedTileId === tileId) return;
  bucket.focusedTileId = tileId;
  notifyBucket(bucket, server);
}

export function focusWorkbenchTile(tileId: string | null, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  focusWorkbenchTileInBucket(bucket, server, tileId);
}

function setWorkbenchExpandedInBucket(bucket: WorkbenchBucket, server: ServerStore | null, tileId: string | null): void {
  if (deferUntilLoaded(bucket, server, () => setWorkbenchExpandedInBucket(bucket, server, tileId))) return;
  if (tileId !== null) tileId = resolvedTileId(bucket, tileId);
  const layout = getBucketLayout(bucket);
  if (layout.expandedTileId === tileId) return;
  const found = tileId === null ? null : findWorkbenchTile(bucket, layout, tileId);
  if (tileId !== null && found === null) return;
  commit(bucket, server, { ...layout, expandedTileId: tileId });
}

export function setWorkbenchExpanded(tileId: string | null, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  setWorkbenchExpandedInBucket(bucket, server, tileId);
}

function replaceWorkbenchTileParamsInBucket(
  bucket: WorkbenchBucket,
  server: ServerStore | null,
  tileId: string,
  params: Readonly<Record<string, string>>,
): void {
  if (deferUntilLoaded(bucket, server, () => replaceWorkbenchTileParamsInBucket(bucket, server, tileId, params))) return;
  tileId = resolvedTileId(bucket, tileId);
  const layout = getBucketLayout(bucket);
  const found = findWorkbenchTile(bucket, layout, tileId);
  if (found === null || found.tile.kind !== "surface") return;
  const clean = sanitizeWorkbenchParams(params);
  if (sameParams(found.tile.params, clean)) return;
  commit(bucket, server, replaceTile(layout, tileId, { ...found.tile, params: clean }));
}

export function replaceWorkbenchTileParams(tileId: string, params: Readonly<Record<string, string>>, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  replaceWorkbenchTileParamsInBucket(bucket, server, tileId, params);
}

function setWorkbenchSplitRatioInBucket(
  bucket: WorkbenchBucket,
  server: ServerStore | null,
  ratio: number | null,
  options: { readonly persist?: boolean } = {},
): void {
  if (deferUntilLoaded(bucket, server, () => setWorkbenchSplitRatioInBucket(bucket, server, ratio, options))) return;
  const layout = getBucketLayout(bucket);
  const next = ratio === null ? null : Math.min(0.92, Math.max(0.05, ratio));
  if (layout.splitRatio === next) return;
  commit(bucket, server, { ...layout, splitRatio: next }, options);
}

export function setWorkbenchSplitRatio(ratio: number | null, options: { readonly persist?: boolean } = {}, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  setWorkbenchSplitRatioInBucket(bucket, server, ratio, options);
}

function setWorkbenchBelowRatioInBucket(
  bucket: WorkbenchBucket,
  server: ServerStore | null,
  ratio: number | null,
  options: { readonly persist?: boolean } = {},
): void {
  if (deferUntilLoaded(bucket, server, () => setWorkbenchBelowRatioInBucket(bucket, server, ratio, options))) return;
  const layout = getBucketLayout(bucket);
  const next = ratio === null ? null : Math.min(0.85, Math.max(0.08, ratio));
  if (layout.belowRatio === next) return;
  commit(bucket, server, { ...layout, belowRatio: next }, options);
}

export function setWorkbenchBelowRatio(ratio: number | null, options: { readonly persist?: boolean } = {}, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  setWorkbenchBelowRatioInBucket(bucket, server, ratio, options);
}

function setWorkbenchWeightsInBucket(
  bucket: WorkbenchBucket,
  server: ServerStore | null,
  target: { readonly area: "columns" } | { readonly area: "column"; readonly column: number } | { readonly area: "below" },
  weights: readonly number[],
  options: { readonly persist?: boolean } = {},
): void {
  if (deferUntilLoaded(bucket, server, () => setWorkbenchWeightsInBucket(bucket, server, target, weights, options))) return;
  const layout = getBucketLayout(bucket);
  const clean = weights.map((weight) => (Number.isFinite(weight) && weight > 0 ? weight : 1));
  if (target.area === "columns") {
    if (clean.length !== layout.columns.length) return;
    commit(bucket, server, { ...layout, columnWeights: clean }, options);
    return;
  }
  if (target.area === "below") {
    if (clean.length !== layout.below.tiles.length) return;
    commit(bucket, server, { ...layout, below: { tiles: layout.below.tiles, weights: clean } }, options);
    return;
  }
  const column = layout.columns[target.column];
  if (column === undefined || clean.length !== column.tiles.length) return;
  commit(bucket, server, { ...layout, columns: layout.columns.map((stack, index) => (index === target.column ? { tiles: stack.tiles, weights: clean } : stack)) }, options);
}

/** 가중치 갈아 끼우기 — 열 사이(`columns`), 한 열 안(`column`), 대화 아래 줄(`below`). 끄는 동안은 persist 없이 따라간다. */
export function setWorkbenchWeights(
  target: { readonly area: "columns" } | { readonly area: "column"; readonly column: number } | { readonly area: "below" },
  weights: readonly number[],
  options: { readonly persist?: boolean } = {},
  targetServer?: ServerStore | null,
): void {
  const { bucket, server } = resolveBucket(targetServer);
  setWorkbenchWeightsInBucket(bucket, server, target, weights, options);
}

function persistWorkbenchInBucket(bucket: WorkbenchBucket, server: ServerStore | null): void {
  if (deferUntilLoaded(bucket, server, () => persistWorkbenchInBucket(bucket, server))) return;
  scheduleSave(bucket, server, bucket.currentKey);
}

/** 끌기가 끝났다 — 그 사이 따라간 값을 쓴다. */
export function persistWorkbench(targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  persistWorkbenchInBucket(bucket, server);
}

// ── 도구 질의 ─────────────────────────────────────────────────────────────

/** 칸으로 여는 레일 엔트리(도구) — 대화 칸이 지금 레지스트리에서 골라 알린다(문서 수명 유지). 오른쪽 사이드바의 탭(대상의 탭·설정)은 여기 없다. */
let toolEntryIds: ReadonlySet<string> = new Set();

export function setWorkbenchToolEntries(ids: Iterable<string>): void {
  toolEntryIds = new Set(ids);
}

export function ownsWorkbenchEntry(entryId: string): boolean {
  return toolEntryIds.has(entryId);
}

/** 칸이 화면에 보이는가 — 펼친 칸이 없거나 그 칸 자신일 때다. */
function isTileShown(layout: WorkbenchLayout, tile: WorkbenchTile): boolean {
  return layout.expandedTileId === null || layout.expandedTileId === tile.id;
}

function isWorkbenchShownInBucket(bucket: WorkbenchBucket, predicate: (tile: WorkbenchTile) => boolean): boolean {
  const layout = getBucketLayout(bucket);
  return workbenchTiles(layout).some((tile) => predicate(tile) && isTileShown(layout, tile));
}

export function isWorkbenchEntryShown(entryId: string, targetServer?: ServerStore | null): boolean {
  return isWorkbenchShownInBucket(resolveBucket(targetServer).bucket, (tile) => tile.kind === "entry" && tile.entryId === entryId);
}

export function isWorkbenchSurfaceShown(surfaceId: string, targetServer?: ServerStore | null): boolean {
  return isWorkbenchShownInBucket(resolveBucket(targetServer).bucket, (tile) => tile.kind === "surface" && tile.surfaceId === surfaceId);
}

export function openWorkbenchEntry(entryId: string, targetServer?: ServerStore | null): void {
  openWorkbenchTile({ kind: "entry", entryId }, {}, targetServer);
}

export function closeWorkbenchEntry(entryId: string, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  closeWhereInBucket(bucket, server, (tile) => tile.kind === "entry" && tile.entryId === entryId);
}

function toggleWorkbenchEntryInBucket(bucket: WorkbenchBucket, server: ServerStore | null, entryId: string): void {
  if (deferUntilLoaded(bucket, server, () => toggleWorkbenchEntryInBucket(bucket, server, entryId))) return;
  if (isWorkbenchShownInBucket(bucket, (tile) => tile.kind === "entry" && tile.entryId === entryId)) {
    closeWhereInBucket(bucket, server, (tile) => tile.kind === "entry" && tile.entryId === entryId);
  } else {
    openWorkbenchTileInBucket(bucket, server, { kind: "entry", entryId });
  }
}

/** 보이는 칸은 닫고, 없거나 다른 칸에 가려 있으면 연다. 가려진 칸은 다시 열기 경로가 펼침을 접고 초점을 준다. */
export function toggleWorkbenchEntry(entryId: string, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  toggleWorkbenchEntryInBucket(bucket, server, entryId);
}

// ── 확대 표면 호스트 ──────────────────────────────────────────────────────

/** 지금 대화의 표면 칸 — 확대 표면 스토어가 호스트 상태로 읽는다. 같은 상태에는 같은 객체다. */
export function getWorkbenchSurfaceSnapshot(targetServer?: ServerStore | null): SurfaceSnapshot {
  const { bucket } = resolveBucket(targetServer);
  if (bucket.surfaceSnapshotVersion === bucket.version) return bucket.surfaceSnapshot;
  bucket.surfaceSnapshotVersion = bucket.version;
  const instances = workbenchTiles(getBucketLayout(bucket)).flatMap((tile) => tile.kind === "surface"
    ? [{ instanceId: tile.id, surfaceId: tile.surfaceId, params: tile.params, weight: 1 }]
    : []);
  const focused = instances.some((instance) => instance.instanceId === bucket.focusedTileId) ? bucket.focusedTileId : null;
  const previous = bucket.surfaceSnapshot;
  const same = previous.focusedInstanceId === focused
    && previous.instances.length === instances.length
    && previous.instances.every((instance, index) => {
      const next = instances[index]!;
      return instance.instanceId === next.instanceId && instance.surfaceId === next.surfaceId && instance.params === next.params;
    });
  if (!same) bucket.surfaceSnapshot = { instances, focusedInstanceId: focused };
  return bucket.surfaceSnapshot;
}

export function openWorkbenchSurface(request: ExpandedSurfaceOpenRequest, targetServer?: ServerStore | null): string {
  const params = request.params ?? {};
  return openWorkbenchTile({ kind: "surface", surfaceId: request.surfaceId, params }, { reuse: request.mode !== "split" }, targetServer) ?? "";
}

export function closeWorkbenchSurfacesOf(surfaceId: string, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  closeWhereInBucket(bucket, server, (tile) => tile.kind === "surface" && tile.surfaceId === surfaceId);
}

export function closeAllWorkbenchSurfaces(targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  closeWhereInBucket(bucket, server, (tile) => tile.kind === "surface");
}

function revealWorkbenchConversationInBucket(bucket: WorkbenchBucket, server: ServerStore | null): void {
  if (deferUntilLoaded(bucket, server, () => revealWorkbenchConversationInBucket(bucket, server))) return;
  if (getBucketLayout(bucket).expandedTileId !== null) setWorkbenchExpandedInBucket(bucket, server, null);
}

/** 대화를 드러낸다 — 펼친 칸을 접는다. */
export function revealWorkbenchConversation(targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  revealWorkbenchConversationInBucket(bucket, server);
}

/** 테스트·핫 리로드 전용 — 현재 버킷 상태를 비운다. */
export function resetWorkbenchForTest(targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  resetBucket(bucket);
  globalVersion += 1;
  if (server === getActiveServer()) emitAllListeners();
}
