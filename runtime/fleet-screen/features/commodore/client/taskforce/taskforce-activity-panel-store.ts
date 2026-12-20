import { useSyncExternalStore } from "react";
import {
  TASKFORCE_ACTIVITY_PANEL_OPEN_KEY,
  type SubscribableKeyValueStore,
} from "../../../../core/client/src/runtime/screen-storage.js";
import {
  getOptionalScreenStorage,
  subscribeScreenRuntimeHost,
} from "../../../../core/client/src/runtime/screen-runtime.js";
import { subscribeActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import { registerConnectionSwitchReset } from "../../../../core/client/src/runtime/store-classification.js";
import { subscribeTaskforceRemoved } from "./state.js";

export type TaskforceActivityFilter = "all" | "waiting" | "active" | "done";

export interface TaskforceActivityPanelSnapshot {
  /** 사용자가 명시적으로 설정한 도킹 열림 여부 (`TASKFORCE_ACTIVITY_PANEL_OPEN_KEY` 동기화). `null`이면 미설정(기본 펼침). */
  readonly dockedOpen: boolean | null;
  /** `<900px` 또는 좁은 스테이지 드로어 모드에서의 열림 여부(비영속, 도킹과 독립). */
  readonly drawerOpen: boolean;
  readonly searchQuery: string;
  readonly filter: TaskforceActivityFilter;
  readonly filterOpen: boolean;
  /** 비검색 상태에서 완료 아코디언이 펼쳐진 사령관 id 집합(기본 빈 집합 = 모두 접힘). */
  readonly expandedCompletedCommodores: ReadonlySet<string>;
  /** 검색 중 완료 아코디언의 사령관별 수동 열림/접힘 오버라이드(비영속, 미설정 시 매칭 항목 자동 펼침). */
  readonly searchCompletedOpenOverrides: ReadonlyMap<string, boolean>;
  /** 현재 태스크포스 방에서 펼쳐진 목표 상세 id. */
  readonly expandedObjectiveId: string | null;
}

interface TaskforceActivitySharedUi {
  readonly dockedOpen: boolean | null;
  readonly drawerOpen: boolean;
  readonly searchQuery: string;
  readonly filter: TaskforceActivityFilter;
  readonly filterOpen: boolean;
}

const DEFAULT_SHARED_UI: TaskforceActivitySharedUi = {
  dockedOpen: null,
  drawerOpen: false,
  searchQuery: "",
  filter: "all",
  filterOpen: false,
};

const EMPTY_COMPLETED_SET: ReadonlySet<string> = new Set();
const EMPTY_SEARCH_OVERRIDES: ReadonlyMap<string, boolean> = new Map();

const EMPTY_SNAPSHOT: TaskforceActivityPanelSnapshot = {
  ...DEFAULT_SHARED_UI,
  expandedCompletedCommodores: EMPTY_COMPLETED_SET,
  searchCompletedOpenOverrides: EMPTY_SEARCH_OVERRIDES,
  expandedObjectiveId: null,
};

let sharedUi: TaskforceActivitySharedUi = DEFAULT_SHARED_UI;
const expandedByTaskforce = new Map<string, string>();
const completedExpandedByTaskforce = new Map<string, ReadonlySet<string>>();
const searchCompletedOverridesByTaskforce = new Map<string, ReadonlyMap<string, boolean>>();
const snapshotCache = new Map<string, TaskforceActivityPanelSnapshot>();
const listeners = new Set<() => void>();

let boundDevice: SubscribableKeyValueStore | null = null;
let unsubscribeDevice: (() => void) | null = null;

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function readDeviceStorage(): SubscribableKeyValueStore | null {
  return getOptionalScreenStorage()?.device ?? null;
}

function parseDockedOpen(raw: string | null): boolean | null {
  if (raw === "1") return true;
  if (raw === "0") return false;
  return null;
}

function syncFromDevice(device: SubscribableKeyValueStore | null, notify: boolean): void {
  const dockedOpen = device ? parseDockedOpen(device.get(TASKFORCE_ACTIVITY_PANEL_OPEN_KEY)) : null;
  if (sharedUi.dockedOpen === dockedOpen) return;
  sharedUi = { ...sharedUi, dockedOpen };
  snapshotCache.clear();
  if (notify) emit();
}

function hydrateDeviceIfNeeded(notify = false): void {
  const device = readDeviceStorage();
  if (device === boundDevice) return;
  unsubscribeDevice?.();
  unsubscribeDevice = null;
  boundDevice = device;
  syncFromDevice(device, notify);
  if (device) {
    unsubscribeDevice = device.subscribe(TASKFORCE_ACTIVITY_PANEL_OPEN_KEY, () => {
      if (boundDevice !== device) return;
      syncFromDevice(device, true);
    });
  }
}

hydrateDeviceIfNeeded(false);
subscribeScreenRuntimeHost(() => {
  hydrateDeviceIfNeeded(true);
});

function updateSharedUi(updater: (current: TaskforceActivitySharedUi) => TaskforceActivitySharedUi): void {
  hydrateDeviceIfNeeded(false);
  const next = updater(sharedUi);
  if (next === sharedUi) return;
  sharedUi = next;
  snapshotCache.clear();
  emit();
}

function resetServerScopedState(): void {
  const hadPerRoom =
    expandedByTaskforce.size > 0
    || completedExpandedByTaskforce.size > 0
    || searchCompletedOverridesByTaskforce.size > 0;
  const hadEphemeral =
    sharedUi.drawerOpen
    || sharedUi.searchQuery !== ""
    || sharedUi.filter !== "all"
    || sharedUi.filterOpen;
  if (!hadPerRoom && !hadEphemeral) return;
  expandedByTaskforce.clear();
  completedExpandedByTaskforce.clear();
  searchCompletedOverridesByTaskforce.clear();
  snapshotCache.clear();
  if (hadEphemeral) {
    sharedUi = {
      ...sharedUi,
      drawerOpen: false,
      searchQuery: "",
      filter: "all",
      filterOpen: false,
    };
  }
  emit();
}

subscribeTaskforceRemoved((taskforceId) => {
  const removedExpanded = expandedByTaskforce.delete(taskforceId);
  const removedCompleted = completedExpandedByTaskforce.delete(taskforceId);
  const removedOverrides = searchCompletedOverridesByTaskforce.delete(taskforceId);
  if (!removedExpanded && !removedCompleted && !removedOverrides) return;
  snapshotCache.delete(taskforceId);
  emit();
});

subscribeActiveServer((_store, reason) => {
  if (reason === "switch") resetServerScopedState();
}, { immediate: false });

registerConnectionSwitchReset("commodore:taskforce-activity-panel", () => {
  resetServerScopedState();
});

export function subscribeTaskforceActivityPanel(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function readTaskforceActivityPanelState(taskforceId: string | null): TaskforceActivityPanelSnapshot {
  hydrateDeviceIfNeeded(false);
  if (!taskforceId) return EMPTY_SNAPSHOT;
  const cached = snapshotCache.get(taskforceId);
  if (cached) return cached;
  const built: TaskforceActivityPanelSnapshot = {
    ...sharedUi,
    expandedCompletedCommodores: completedExpandedByTaskforce.get(taskforceId) ?? EMPTY_COMPLETED_SET,
    searchCompletedOpenOverrides: searchCompletedOverridesByTaskforce.get(taskforceId) ?? EMPTY_SEARCH_OVERRIDES,
    expandedObjectiveId: expandedByTaskforce.get(taskforceId) ?? null,
  };
  snapshotCache.set(taskforceId, built);
  return built;
}

export function useTaskforceActivityPanelState(taskforceId: string | null): TaskforceActivityPanelSnapshot {
  return useSyncExternalStore(
    subscribeTaskforceActivityPanel,
    () => readTaskforceActivityPanelState(taskforceId),
    () => EMPTY_SNAPSHOT,
  );
}

/** 도킹 모드(`>= 900px`)에서 태스크포스 활동 패널이 열려 있어야 하는가. 미설정 시 기본 펼침(`true`). */
export function isTaskforceActivityPanelDockedOpen(): boolean {
  hydrateDeviceIfNeeded(false);
  return sharedUi.dockedOpen ?? true;
}

/** 현재 뷰포트 폭을 기준으로 태스크포스 활동 패널이 보이는지(도킹 또는 드로어). */
export function isTaskforceActivityPanelVisible(isDrawerViewport: boolean): boolean {
  hydrateDeviceIfNeeded(false);
  return isDrawerViewport ? sharedUi.drawerOpen : (sharedUi.dockedOpen ?? true);
}

export function toggleTaskforceActivityPanel(isDrawerViewport: boolean): void {
  if (isDrawerViewport) {
    updateSharedUi((current) => ({ ...current, drawerOpen: !current.drawerOpen }));
    return;
  }
  hydrateDeviceIfNeeded(false);
  const nextOpen = !(sharedUi.dockedOpen ?? true);
  updateSharedUi((current) => (current.dockedOpen === nextOpen ? current : { ...current, dockedOpen: nextOpen }));
  readDeviceStorage()?.set(TASKFORCE_ACTIVITY_PANEL_OPEN_KEY, nextOpen ? "1" : "0");
}

export function setTaskforceActivityPanelOpen(open: boolean, isDrawerViewport: boolean): void {
  if (isDrawerViewport) {
    updateSharedUi((current) => (current.drawerOpen === open ? current : { ...current, drawerOpen: open }));
    return;
  }
  hydrateDeviceIfNeeded(false);
  updateSharedUi((current) => (current.dockedOpen === open ? current : { ...current, dockedOpen: open }));
  readDeviceStorage()?.set(TASKFORCE_ACTIVITY_PANEL_OPEN_KEY, open ? "1" : "0");
}

export function closeTaskforceActivityPanelDrawer(): void {
  updateSharedUi((current) => (current.drawerOpen ? { ...current, drawerOpen: false } : current));
}

export function setTaskforceActivityExpandedObjective(taskforceId: string, objectiveId: string | null): void {
  const prev = expandedByTaskforce.get(taskforceId) ?? null;
  if (prev === objectiveId) return;
  if (objectiveId === null) expandedByTaskforce.delete(taskforceId);
  else expandedByTaskforce.set(taskforceId, objectiveId);
  snapshotCache.delete(taskforceId);
  emit();
}

export function setTaskforceActivitySearchQuery(query: string): void {
  const hadOverrides = searchCompletedOverridesByTaskforce.size > 0;
  if (sharedUi.searchQuery === query && !hadOverrides) return;
  if (hadOverrides) searchCompletedOverridesByTaskforce.clear();
  hydrateDeviceIfNeeded(false);
  if (sharedUi.searchQuery !== query) {
    sharedUi = { ...sharedUi, searchQuery: query };
  }
  snapshotCache.clear();
  emit();
}

export function setTaskforceActivityFilter(filter: TaskforceActivityFilter): void {
  updateSharedUi((current) => (current.filter === filter ? current : { ...current, filter }));
}

export function toggleTaskforceActivityFilterOpen(): void {
  updateSharedUi((current) => ({ ...current, filterOpen: !current.filterOpen }));
}

export function toggleTaskforceActivityCompleted(
  taskforceId: string,
  commodoreId: string,
  searchActive: boolean,
): void {
  if (searchActive) {
    const prev = searchCompletedOverridesByTaskforce.get(taskforceId);
    const currentOpen = prev?.get(commodoreId) ?? true;
    const next = new Map(prev);
    next.set(commodoreId, !currentOpen);
    searchCompletedOverridesByTaskforce.set(taskforceId, next);
  } else {
    const prev = completedExpandedByTaskforce.get(taskforceId);
    const next = new Set(prev);
    if (next.has(commodoreId)) next.delete(commodoreId);
    else next.add(commodoreId);
    if (next.size === 0) completedExpandedByTaskforce.delete(taskforceId);
    else completedExpandedByTaskforce.set(taskforceId, next);
  }
  snapshotCache.delete(taskforceId);
  emit();
}

export function resetTaskforceActivityPanelForTest(): void {
  expandedByTaskforce.clear();
  completedExpandedByTaskforce.clear();
  searchCompletedOverridesByTaskforce.clear();
  snapshotCache.clear();
  sharedUi = DEFAULT_SHARED_UI;
  emit();
}
