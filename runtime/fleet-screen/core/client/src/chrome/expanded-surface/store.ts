import { useSyncExternalStore } from "react";

import type { ExpandedSurfaceCloseContext, ExpandedSurfaceOpenRequest } from "@fleet-console/protocol/features/workspace/shared/expanded-surface";
import { createListenerSet } from "../../integration/listener-set.js";
import type { KeyValueStore } from "../../runtime/screen-storage.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { getTransitionalServer } from "../../runtime/transitional/index.js";

/**
 * 확대 표면 스토어(`core:expanded-surface`, 서버별 `ServerStore.retain` 분리) — 열린 페인의 순서 있는 목록과 폭 가중치를 소유한다.
 *
 * 데스크톱 대화 화면에서는 이 목록이 아니라 **대화별 도구 작업대**가 표면을 세운다: 대화 칸이 서 있는 동안
 * `bindExpandedSurfaceHost`로 작업대를 묶으면 열기·닫기·조회가 모두 그 대화의 도구 칸으로 간다(공개 `surfaces` 능력의
 * 모양은 그대로다). 묶인 호스트가 없을 때(폰 배치·대화 화면이 내려간 동안)만 아래 목록이 쓰인다 — 그 사이 열린 표면은
 * 호스트가 다시 묶일 때 `takeUnhostedExpandedSurfaces`로 넘겨받는다.
 *
 * 활성 `ServerStore`가 묶여 있으면 `serverStore.sessionStorage`(`c:<id>:...`)에 서버별로 분리 저장한다.
 */

export const EXPANDED_SURFACE_RETAIN_KEY = "core:expanded-surface";

export interface ExpandedSurfaceInstance {
  readonly instanceId: string;
  readonly surfaceId: string;
  readonly params: Readonly<Record<string, string>>;
  /** 페인 폭 가중치. 합이 얼마든 상관없고 레이어가 fr로 정규화한다. */
  readonly weight: number;
}

export interface ExpandedSurfaceState {
  readonly instances: readonly ExpandedSurfaceInstance[];
  readonly focusedInstanceId: string | null;
}

type Listener = () => void;

interface ExpandedSurfaceBucket {
  state: ExpandedSurfaceState;
  instanceSeq: number;
  readonly sessionStore: KeyValueStore | null;
}

const EMPTY: ExpandedSurfaceState = { instances: [], focusedInstanceId: null };
const SESSION_KEY = "fleet.console.expanded-surfaces.v1";
const listeners = createListenerSet();

function parseSessionRaw(rawText: string | null): ExpandedSurfaceState {
  if (!rawText) return EMPTY;
  try {
    const raw: unknown = JSON.parse(rawText);
    if (!isRecord(raw) || !Array.isArray(raw.instances)) return EMPTY;
    const instances: ExpandedSurfaceInstance[] = [];
    const ids = new Set<string>();
    for (const entry of raw.instances) {
      if (!isRecord(entry) || typeof entry.instanceId !== "string" || !entry.instanceId
        || ids.has(entry.instanceId) || typeof entry.surfaceId !== "string" || !entry.surfaceId
        || !isRecord(entry.params) || !Object.values(entry.params).every((value) => typeof value === "string")
        || typeof entry.weight !== "number" || !Number.isFinite(entry.weight) || entry.weight <= 0) return EMPTY;
      ids.add(entry.instanceId);
      instances.push({ instanceId: entry.instanceId, surfaceId: entry.surfaceId, params: entry.params as Record<string, string>, weight: entry.weight });
    }
    const focusedInstanceId = typeof raw.focusedInstanceId === "string" && ids.has(raw.focusedInstanceId)
      ? raw.focusedInstanceId : null;
    return { instances, focusedInstanceId };
  } catch {
    return EMPTY;
  }
}

function readWindowSession(): ExpandedSurfaceState {
  if (typeof window === "undefined") return EMPTY;
  try {
    return parseSessionRaw(window.sessionStorage.getItem(SESSION_KEY));
  } catch {
    return EMPTY;
  }
}

function writeBucketSession(bucket: ExpandedSurfaceBucket): void {
  if (bucket.sessionStore) {
    try {
      bucket.sessionStore.set(SESSION_KEY, bucket.state.instances.length === 0 ? null : JSON.stringify(bucket.state));
    } catch {
      /* ignore */
    }
    return;
  }
  if (typeof window === "undefined") return;
  try {
    if (bucket.state.instances.length === 0) window.sessionStorage.removeItem(SESSION_KEY);
    else window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(bucket.state));
  } catch {
    // 탭 저장소를 사용할 수 없는 환경에서도 현재 페이지의 상태는 유지한다.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const unboundBucket: ExpandedSurfaceBucket = {
  state: readWindowSession(),
  instanceSeq: 0,
  sessionStore: null,
};

function getBucket(targetStore?: ServerStore | null): ExpandedSurfaceBucket {
  const store = targetStore === undefined ? getTransitionalServer() : targetStore;
  if (!store) return unboundBucket;
  return store.retain<ExpandedSurfaceBucket>(
    EXPANDED_SURFACE_RETAIN_KEY,
    () => ({
      state: parseSessionRaw(store.sessionStorage.get(SESSION_KEY)),
      instanceSeq: 0,
      sessionStore: store.sessionStorage,
    }),
    (bucket) => {
      bucket.state = EMPTY;
      bucket.instanceSeq = 0;
    },
  );
}

type CloseNotifier = (ctx: ExpandedSurfaceCloseContext) => void;
let notifyClosed: CloseNotifier = () => undefined;

export function bindExpandedSurfaceCloseNotifier(notifier: CloseNotifier): void {
  notifyClosed = notifier;
}

function announceClosed(instances: readonly ExpandedSurfaceInstance[]): void {
  for (const instance of instances) {
    try {
      notifyClosed({ surfaceId: instance.surfaceId, instanceId: instance.instanceId, params: instance.params });
    } catch (error) {
      console.error(`Expanded surface onClose failed: ${instance.surfaceId}`, error);
    }
  }
}

export interface ExpandedSurfaceHost {
  readonly state: () => ExpandedSurfaceState;
  readonly isShown: (surfaceId: string) => boolean;
  readonly subscribe: (listener: Listener) => () => void;
  readonly open: (request: ExpandedSurfaceOpenRequest) => string;
  readonly close: (instanceId: string) => void;
  readonly closeOf: (surfaceId: string) => void;
  readonly closeAll: () => void;
  readonly focus: (instanceId: string) => void;
  readonly replaceParams: (instanceId: string, params: Readonly<Record<string, string>>) => void;
  /** 대화를 드러낸다(펼친 칸을 접는다) — 옛 「접어 두기」의 자리다. 칸은 닫지 않는다. */
  readonly reveal: () => void;
}

let host: ExpandedSurfaceHost | null = null;
let releaseHost: (() => void) | null = null;

function notifyListeners(): void {
  listeners.emit();
}

/** 활성 서버 전환 시 구독자가 새 서버의 확대 표면 상태를 읽도록 깨운다. */
export function notifyExpandedSurfacesActiveServerChanged(): void {
  listeners.emit();
}

/** 호스트를 묶는다. 돌려준 함수로 푼다 — 푼 뒤에는 이 모듈의 목록이 다시 주인이다. */
export function bindExpandedSurfaceHost(next: ExpandedSurfaceHost): () => void {
  releaseHost?.();
  host = next;
  const unsubscribe = next.subscribe(notifyListeners);
  const release = () => {
    if (host !== next) return;
    unsubscribe();
    host = null;
    releaseHost = null;
    notifyListeners();
  };
  releaseHost = release;
  notifyListeners();
  return release;
}

/**
 * 호스트가 없는 동안 이 목록에 열린 표면을 넘겨준다 — 넘긴 것은 목록에서 빠지되 닫힘 통보는 보내지 않는다(자리를 옮길 뿐이다).
 */
export function takeUnhostedExpandedSurfaces(): readonly ExpandedSurfaceInstance[] {
  const bucket = getBucket();
  const taken = bucket.state.instances;
  if (taken.length === 0) return taken;
  setBucketState(bucket, EMPTY);
  return taken;
}

/** 호스트가 닫은 표면의 닫힘 통보 — 닫기 경로가 어디든 통보는 이 배달부 하나로 간다. */
export function announceExpandedSurfacesClosed(instances: readonly ExpandedSurfaceCloseContext[]): void {
  for (const instance of instances) {
    try {
      notifyClosed(instance);
    } catch (error) {
      console.error(`Expanded surface onClose failed: ${instance.surfaceId}`, error);
    }
  }
}

export const subscribeExpandedSurfaces = listeners.subscribe;

export function getExpandedSurfaceState(targetStore?: ServerStore | null): ExpandedSurfaceState {
  if (targetStore !== undefined) return getBucket(targetStore).state;
  return host ? host.state() : getBucket().state;
}

export function isExpandedSurfaceShown(surfaceId: string): boolean {
  return host ? host.isShown(surfaceId) : getBucket().state.instances.some((instance) => instance.surfaceId === surfaceId);
}

function setBucketState(bucket: ExpandedSurfaceBucket, next: ExpandedSurfaceState): void {
  if (next === bucket.state) return;
  bucket.state = next;
  writeBucketSession(bucket);
  listeners.emit();
}

export function stowExpandedSurfaces(): void {
  host?.reveal();
}

function nextInstanceId(bucket: ExpandedSurfaceBucket, surfaceId: string): string {
  let id: string;
  do {
    bucket.instanceSeq += 1;
    id = `${surfaceId}#${bucket.instanceSeq}`;
  } while (bucket.state.instances.some((instance) => instance.instanceId === id));
  return id;
}

function sameParams(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => a[key] === b[key]);
}

export function openExpandedSurface(request: ExpandedSurfaceOpenRequest): string {
  if (host) return host.open(request);
  const bucket = getBucket();
  const state = bucket.state;
  const params = request.params ?? {};
  const mode = request.mode ?? "reuse";

  if (mode === "reuse") {
    const existing = state.instances.find((instance) => instance.surfaceId === request.surfaceId);
    if (existing) {
      const paramsChanged = !sameParams(existing.params, params);
      const focusChanged = state.focusedInstanceId !== existing.instanceId;
      if (!paramsChanged && !focusChanged) return existing.instanceId;
      setBucketState(bucket, {
        instances: paramsChanged
          ? state.instances.map((instance) =>
              instance.instanceId === existing.instanceId ? { ...instance, params } : instance,
            )
          : state.instances,
        focusedInstanceId: existing.instanceId,
      });
      return existing.instanceId;
    }
  }

  const instanceId = nextInstanceId(bucket, request.surfaceId);
  const weight = averageWeight(state.instances);
  const instance: ExpandedSurfaceInstance = {
    instanceId,
    surfaceId: request.surfaceId,
    params,
    weight,
  };

  const instances = [...state.instances];
  const at =
    (request.paneIndex ?? request.slotIndex) === undefined
      ? instances.length
      : Math.max(0, Math.min(instances.length, Math.trunc((request.paneIndex ?? request.slotIndex)!)));
  instances.splice(at, 0, instance);

  setBucketState(bucket, { instances, focusedInstanceId: instanceId });
  return instanceId;
}

function averageWeight(instances: readonly ExpandedSurfaceInstance[]): number {
  if (instances.length === 0) return 1;
  const total = instances.reduce((sum, instance) => sum + instance.weight, 0);
  return total / instances.length;
}

export function closeExpandedSurface(instanceId: string): void {
  if (host) { host.close(instanceId); return; }
  const bucket = getBucket();
  const state = bucket.state;
  const index = state.instances.findIndex((instance) => instance.instanceId === instanceId);
  if (index === -1) return;
  const instances = state.instances.filter((instance) => instance.instanceId !== instanceId);

  let focusedInstanceId = state.focusedInstanceId;
  if (focusedInstanceId === instanceId) {
    const heir = instances[index] ?? instances[index - 1] ?? null;
    focusedInstanceId = heir?.instanceId ?? null;
  }

  const closed = state.instances[index];
  setBucketState(bucket, { instances, focusedInstanceId });
  if (closed) announceClosed([closed]);
}

export function closeExpandedSurfacesOf(surfaceId: string): void {
  if (host) { host.closeOf(surfaceId); return; }
  const bucket = getBucket();
  const state = bucket.state;
  const closed = state.instances.filter((instance) => instance.surfaceId === surfaceId);
  if (closed.length === 0) return;
  const instances = state.instances.filter((instance) => instance.surfaceId !== surfaceId);
  const stillOpen = instances.some((instance) => instance.instanceId === state.focusedInstanceId);
  setBucketState(bucket, { instances, focusedInstanceId: stillOpen ? state.focusedInstanceId : instances[0]?.instanceId ?? null });
  announceClosed(closed);
}

export function closeAllExpandedSurfaces(): void {
  if (host) { host.closeAll(); return; }
  const bucket = getBucket();
  const state = bucket.state;
  if (state.instances.length === 0) return;
  const closed = state.instances;
  setBucketState(bucket, EMPTY);
  announceClosed(closed);
}

export function focusExpandedSurface(instanceId: string): void {
  if (host) { host.focus(instanceId); return; }
  const bucket = getBucket();
  const state = bucket.state;
  if (state.focusedInstanceId === instanceId) return;
  if (!state.instances.some((instance) => instance.instanceId === instanceId)) return;
  setBucketState(bucket, { ...state, focusedInstanceId: instanceId });
}

export function replaceExpandedSurfaceParams(
  instanceId: string,
  params: Readonly<Record<string, string>>,
): void {
  if (host) { host.replaceParams(instanceId, params); return; }
  const bucket = getBucket();
  const state = bucket.state;
  const target = state.instances.find((instance) => instance.instanceId === instanceId);
  if (!target || sameParams(target.params, params)) return;
  setBucketState(bucket, {
    ...state,
    instances: state.instances.map((instance) =>
      instance.instanceId === instanceId ? { ...instance, params } : instance,
    ),
  });
}

export function setExpandedSurfaceWeights(weights: readonly number[]): void {
  const bucket = getBucket();
  const state = bucket.state;
  if (weights.length !== state.instances.length) return;
  let changed = false;
  const instances = state.instances.map((instance, index) => {
    const weight = weights[index];
    if (weight === undefined || !Number.isFinite(weight) || weight <= 0) return instance;
    if (instance.weight === weight) return instance;
    changed = true;
    return { ...instance, weight };
  });
  if (!changed) return;
  setBucketState(bucket, { ...state, instances });
}

/** 열려 있는 페인 중 focus 대상의 인덱스. 없으면 -1. */
export function focusedExpandedSurfaceIndex(): number {
  const current = getExpandedSurfaceState();
  return current.instances.findIndex(
    (instance) => instance.instanceId === current.focusedInstanceId,
  );
}

export function focusExpandedSurfaceByIndex(index: number): void {
  const target = getExpandedSurfaceState().instances[index];
  if (!target) return;
  focusExpandedSurface(target.instanceId);
}

export function useExpandedSurfaces(): ExpandedSurfaceState {
  return useSyncExternalStore(
    subscribeExpandedSurfaces,
    () => getExpandedSurfaceState(),
    () => getExpandedSurfaceState(),
  );
}

/** 테스트 전용 — 모듈 싱글턴을 초기 상태로 되돌린다. */
export function resetExpandedSurfacesForTest(): void {
  const active = getBucket();
  active.state = EMPTY;
  active.instanceSeq = 0;
  unboundBucket.state = EMPTY;
  unboundBucket.instanceSeq = 0;
  releaseHost?.();
  host = null;
  listeners.clear();
  notifyClosed = () => undefined;
}
