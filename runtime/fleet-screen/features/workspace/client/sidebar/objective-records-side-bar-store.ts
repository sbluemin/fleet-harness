import type { ConsoleRosterActivity } from "@fleet-console/protocol/desktop/console-section";
import { useSyncExternalStore } from "react";

import type { ObjectiveRuntimeState } from "../../../execution/shared/client-contract.js";
import { getConsoleAreaWidth, subscribeConsoleAreaResize } from "@fleet-console/ui/console-area";

import { clearDeparture, clearIdleArrival, isIdleArrivalAcknowledgementSuspended, markDeparture, markIdleArrival } from "../../../execution/client/objective-marks.js";
import { resolveObjectiveActivity } from "../../../execution/client/objective-activity.js";
import { getState, subscribe } from "../../../../core/client/src/integration/store.js";
import type { ObjectiveRecord } from "../../../../core/client/src/integration/types.js";
import type { KeyValueStore, SubscribableKeyValueStore } from "../../../../core/client/src/runtime/screen-storage.js";
import { getOptionalScreenStorage } from "../../../../core/client/src/runtime/screen-runtime.js";
import { createServerBucket } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

interface SideBarState {
  readonly width: number;
  readonly compactWidth: number;
  /**
   * 창이 좁아 사이드바가 사령관 중심의 좁은 열로 물러난 상태. 저장하지 않는 화면 상태다 —
   * 창을 넓히면 사람이 정한 폭으로 돌아온다. 사이드바는 접히지 않는다 — 늘 그 자리에 선다.
   */
  readonly compact: boolean;
  /** 대화 폭 요청을 제외한 창 자체의 compact 판정. 목록 위치의 순환을 끊는 기준이다. */
  readonly viewportCompact: boolean;
  /** 사람이 사이드바를 끌어 임계 아래로 밀어 넣어 고른 좁은 열. 창 폭과 무관하게 기억된다. */
  readonly manualCompact: boolean;
}

export const SIDEBAR_ACTIVITY_RETAIN_KEY = "workbench:sidebar-activity";
const STORAGE_KEY_WIDTH = "fleet-console.objectiveRecords.side-width";
const STORAGE_KEY_MANUAL_COMPACT = "fleet-console.objectiveRecords.side-compact";
export const MIN_EXPANDED_PX = 280;
/** 왼쪽 위 창 버튼 컷아웃이 없을 때의 좁은 사령관 열 폭. `data-titlebar-leading`이 서면 `--titlebar-leading-width`에 맞춘다. */
const COMPACT_SIDE_BAR_PX = 72;

function readCompactWidth(): number {
  const root = typeof document === "undefined" ? null : document.documentElement;
  if (root?.dataset.titlebarLeading !== "true") return COMPACT_SIDE_BAR_PX;
  const inline = root.style.getPropertyValue("--titlebar-leading-width").trim();
  const raw = inline || (typeof window !== "undefined" && typeof window.getComputedStyle === "function"
    ? window.getComputedStyle(root).getPropertyValue("--titlebar-leading-width").trim()
    : "");
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : COMPACT_SIDE_BAR_PX;
}
/** 이 폭 이하의 Console 영역에서 사이드바가 좁은 열로 물러난다 — 대화(360)와 도구 한 열(300)을 남기려는 무렵이다. */
export const SIDE_BAR_COMPACT_VIEWPORT_MAX_PX = 800;

function isCompactAreaWidth(areaWidth: number): boolean {
  return areaWidth > 0 && areaWidth <= SIDE_BAR_COMPACT_VIEWPORT_MAX_PX;
}

function readCompact(): boolean {
  return isCompactAreaWidth(getConsoleAreaWidth());
}
const DEFAULT_WIDTH = MIN_EXPANDED_PX;

const sideBarListeners = new Set<() => void>();
let conversationCompact = false;
let conversationRailCompact = false;
let sideBarMotionWidthPx: number | null = null;
let loadedFromDevice: SubscribableKeyValueStore | null = null;

function readDeviceStorage(): SubscribableKeyValueStore | null {
  return getOptionalScreenStorage()?.device ?? null;
}

const initialDevice = readDeviceStorage();
loadedFromDevice = initialDevice;
const initialManualCompact = readManualCompactFromStorage(initialDevice);
let sideBarState: SideBarState = {
  width: readWidthFromStorage(initialDevice),
  compactWidth: readCompactWidth(),
  compact: readCompact() || initialManualCompact,
  viewportCompact: readCompact(),
  manualCompact: initialManualCompact,
};

/** 구독자에게 마지막으로 알린 상태. 그 사이 누가 새 상태를 읽어 가도 알림은 빠지지 않는다. */
let toldSideBarState = sideBarState;

function hydrateDevicePrefsIfNeeded(): void {
  const device = readDeviceStorage();
  if (!device || device === loadedFromDevice) return;
  loadedFromDevice = device;
  const width = readWidthFromStorage(device);
  const manualCompact = readManualCompactFromStorage(device);
  const compact = sideBarState.viewportCompact || conversationCompact || manualCompact;
  if (sideBarState.width !== width || sideBarState.manualCompact !== manualCompact || sideBarState.compact !== compact) {
    sideBarState = { ...sideBarState, width, manualCompact, compact };
  }
}
if (typeof window !== "undefined") {
  let lastResizeWidth = getConsoleAreaWidth();
  let resizeFrameA = 0;
  let resizeFrameB = 0;
  const syncCompactWidth = () => {
    const compactWidth = readCompactWidth();
    if (sideBarState.compactWidth !== compactWidth) sideBarState = { ...sideBarState, compactWidth };
    if (sideBarState !== toldSideBarState) notifyListeners();
  };
  if (typeof MutationObserver !== "undefined" && typeof document !== "undefined") {
    const titleBarObserver = new MutationObserver(syncCompactWidth);
    titleBarObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-titlebar-leading", "style"],
    });
  }
  subscribeConsoleAreaResize((rect) => {
    const nextWidth = rect.width;
    if (nextWidth !== lastResizeWidth) {
      lastResizeWidth = nextWidth;
      document.documentElement.dataset.viewportResizing = "true";
      cancelAnimationFrame(resizeFrameA);
      cancelAnimationFrame(resizeFrameB);
      resizeFrameA = requestAnimationFrame(() => {
        resizeFrameB = requestAnimationFrame(() => {
          delete document.documentElement.dataset.viewportResizing;
        });
      });
    }
    const viewportCompact = isCompactAreaWidth(nextWidth);
    if (sideBarState.viewportCompact !== viewportCompact) {
      sideBarState = { ...sideBarState, viewportCompact, compact: viewportCompact || conversationCompact || sideBarState.manualCompact };
    }
    if (sideBarState !== toldSideBarState) notifyListeners();
  });
}
// 활동 전이 추적 — 직전 활동과 처음 관측한 라이브 Objective. 출발·도착 표식은 전이 순간에만 붙는다.
// 기기 범위 폭·수동 접힘(`sideBarState`)은 `storage.device`에 두고, 활동 전이 기준선은 서버별 `ServerStore.retain`에 보관한다.
interface SidebarActivityBucket {
  previousActivityById: Map<string, SideBarStatus>;
  /** 화면의 서버가 아닌 동안 명부에서 본 활동. 아직 열지 않은 서버는 이 값끼리만 견준다. */
  readonly rosterActivityById: Map<string, SideBarStatus>;
  baselinedLiveActivityIds: Set<string>;
}

function createActivityBucket(): SidebarActivityBucket {
  return {
    previousActivityById: new Map(),
    rosterActivityById: new Map(),
    baselinedLiveActivityIds: new Set(),
  };
}

function disposeActivityBucket(bucket: SidebarActivityBucket): void {
  bucket.previousActivityById.clear();
  bucket.rosterActivityById.clear();
  bucket.baselinedLiveActivityIds.clear();
}

const sidebarActivityBucket = createServerBucket<SidebarActivityBucket>({
  key: SIDEBAR_ACTIVITY_RETAIN_KEY,
  create: createActivityBucket,
  dispose: disposeActivityBucket,
});

function resolveActivityBucket(target?: ServerStore | null): {
  readonly server: ServerStore | null;
  readonly bucket: SidebarActivityBucket;
} {
  return sidebarActivityBucket.resolve(target);
}

// Objective의 활동 상태 — 전이 추적이 이 값끼리 비교한다.
export type SideBarStatus = "awaiting" | "running" | "idle" | "ended";

export function useSideBarState(): SideBarState {
  return useSyncExternalStore(subscribeSideBarState, getSideBarState, getSideBarState);
}

export function useSideBarContentCompact(): boolean {
  return useSideBarState().compact;
}

export function setSideBarWidth(width: number): void {
  hydrateDevicePrefsIfNeeded();
  const clamped = Math.max(MIN_EXPANDED_PX, Math.min(getMaxPx(), width));
  if (sideBarState.width === clamped) return;
  sideBarState = { ...sideBarState, width: clamped };
  try {
    readDeviceStorage()?.set(STORAGE_KEY_WIDTH, String(clamped));
  } catch { /* ignore */ }
  notifyListeners();
}

/** 펼친 채팅 목록의 자리 요청. 사람이 정한 폭은 저장소·메모리 어느 쪽에서도 바꾸지 않는다. */
export function setSideBarConversationCompact(
  compact: boolean,
  sources?: { readonly rail?: boolean; readonly sidePanel?: boolean },
): void {
  hydrateDevicePrefsIfNeeded();
  conversationCompact = compact;
  conversationRailCompact = sources !== undefined ? sources.rail === true : false;
  const next = sideBarState.viewportCompact || sideBarState.manualCompact || compact;
  if (sideBarState.compact === next) return;
  sideBarState = { ...sideBarState, compact: next };
  notifyListeners();
}

/** 오른쪽 레일 때문에 좌측 사이드바가 자동 축소된 상태인가. */
export function isSideBarRailCompact(): boolean {
  return conversationRailCompact;
}

/** 목표 패널 스프링이 좌측 사이드바 폭을 직접 구동 중일 때 현재 폭(px)을 기록·조회한다. */
export function setSideBarMotionWidth(widthPx: number | null): void {
  sideBarMotionWidthPx = widthPx !== null && Number.isFinite(widthPx) ? widthPx : null;
}

export function getSideBarMotionWidth(): number | null {
  return sideBarMotionWidthPx;
}

/** 끌기로 좁은 열에 들어가거나 나온다. 사람의 선택이라 저장하고, 사람이 정한 폭은 건드리지 않는다. */
export function setSideBarManualCompact(manualCompact: boolean): void {
  hydrateDevicePrefsIfNeeded();
  if (sideBarState.manualCompact === manualCompact) return;
  sideBarState = { ...sideBarState, manualCompact, compact: sideBarState.viewportCompact || conversationCompact || manualCompact };
  try {
    readDeviceStorage()?.set(STORAGE_KEY_MANUAL_COMPACT, manualCompact ? "1" : "0");
  } catch { /* ignore */ }
  notifyListeners();
}

/** 끌기로 폭이나 좁은 열을 바꿀 수 있는가 — 창 폭이나 열린 패널 때문에 물러난 좁은 열은 끌어서 풀 수 없다. */
export function sideBarDragCanResize(state: SideBarState): boolean {
  return !state.compact || state.manualCompact;
}

/** 카드가 실제로 차지하는 폭 — 좁은 창에서는 아바타 열, 그 밖에는 사용자가 정한 폭. */
export function sideBarOccupiedWidth(state: SideBarState): number {
  if (state.compact) return state.compactWidth;
  return state.width;
}

export function trackObjectiveActivityTransitions(
  input: {
    readonly objectiveRecords: readonly ObjectiveRecord[];
    readonly objectiveRecordRuntime: Readonly<Record<string, ObjectiveRuntimeState>>;
    readonly activeObjectiveId: string | null;
    readonly activeObjectiveAcknowledged: boolean;
  },
  targetServer?: ServerStore | null,
): readonly string[] {
  const { server, bucket } = resolveActivityBucket(targetServer);
  const nextStatuses = new Map<string, SideBarStatus>(
    input.objectiveRecords.map((objectiveRecord) => [
      objectiveRecord.id,
      resolveObjectiveActivity(objectiveRecord, input.objectiveRecordRuntime),
    ]),
  );
  const firstLiveIds = input.objectiveRecords
    .filter((objectiveRecord) => {
      if (input.objectiveRecordRuntime[objectiveRecord.id] === undefined || bucket.baselinedLiveActivityIds.has(objectiveRecord.id)) {
        return false;
      }
      bucket.baselinedLiveActivityIds.add(objectiveRecord.id);
      return true;
    })
    .map((objectiveRecord) => objectiveRecord.id);
  const movedIds = input.objectiveRecords
    .filter((objectiveRecord) => {
      const previous = bucket.previousActivityById.get(objectiveRecord.id);
      return previous !== undefined
        && previous !== nextStatuses.get(objectiveRecord.id)
        && !firstLiveIds.includes(objectiveRecord.id);
    })
    .map((objectiveRecord) => objectiveRecord.id);

  for (const objectiveRecord of input.objectiveRecords) {
    if (!movedIds.includes(objectiveRecord.id)) continue;
    // 확인 처리가 정지된 동안에는 어떤 활성도 "이미 확인됨"으로 치지 않는다. 정지는 그 사이 완료를
    // 도착 마크로 남기지 않으며, 마크는 전이 순간에만 붙는다. 판정만 정지에 맞추고
    // activeObjectiveAcknowledged 자체는 두어야 한다 — 그 값을 내리면 종료 복구(setActiveObjective)가
    // 전부터 있던 도착 마크까지 확인 처리해 지운다.
    const watched = objectiveRecord.id === input.activeObjectiveId && input.activeObjectiveAcknowledged === true;
    const focusedAndAcknowledged = watched && !isIdleArrivalAcknowledgementSuspended(server);
    if (nextStatuses.get(objectiveRecord.id) === "running") {
      if (!focusedAndAcknowledged) markDeparture(objectiveRecord.id, server);
    } else {
      clearDeparture(objectiveRecord.id, server);
    }
    if (nextStatuses.get(objectiveRecord.id) === "idle") {
      if (!focusedAndAcknowledged) markIdleArrival(objectiveRecord.id, server);
    } else {
      clearIdleArrival(objectiveRecord.id, server);
    }
  }
  bucket.previousActivityById = nextStatuses;
  return movedIds;
}

/** 명부의 활동 → 표시 어휘. 화면의 `resolveObjectiveActivity` 와 같이 background 는 작업 중이다. */
export function rosterActivityVisual(activity: ConsoleRosterActivity): SideBarStatus {
  return activity === "background" ? "running" : activity;
}

/**
 * 화면의 서버가 아닌 동안의 활동 전이. 그 사이 끝난 턴도 그 서버를 보고 있었을 때와 같이 「새 답」으로 남고,
 * 돌아왔을 때의 추적(`trackObjectiveActivityTransitions`)은 여기서 본 활동을 이어받는다.
 */
export function trackRosterActivityTransitions(entries: readonly { readonly id: string; readonly activity: SideBarStatus }[], server: ServerStore): void {
  const { bucket } = resolveActivityBucket(server);
  for (const { id, activity } of entries) {
    const known = bucket.previousActivityById.get(id);
    const previous = known ?? bucket.rosterActivityById.get(id);
    bucket.rosterActivityById.set(id, activity);
    if (known !== undefined) bucket.previousActivityById.set(id, activity);
    if (previous === undefined || previous === activity) continue;
    if (activity === "idle") markIdleArrival(id, server);
    else clearIdleArrival(id, server);
  }
}

export function subscribeObjectiveActivityTracking(): () => void {
  let lastBucket: SidebarActivityBucket | null = null;
  let lastObjectiveRecords: readonly ObjectiveRecord[] | null = null;
  let lastObjectiveRecordRuntime: Readonly<Record<string, ObjectiveRuntimeState>> | null = null;
  return subscribe(() => {
    const { server, bucket } = resolveActivityBucket();
    const state = getState();
    const { objectiveRecords, objectiveRecordRuntime } = state;
    // 상태 전이는 목표 목록·runtime만으로 결정되며 선택·확인 여부는 실제 전이 시점에만 쓰인다.
    if (
      bucket === lastBucket
      && objectiveRecords === lastObjectiveRecords
      && objectiveRecordRuntime === lastObjectiveRecordRuntime
    ) {
      return;
    }
    trackObjectiveActivityTransitions({
      objectiveRecords,
      objectiveRecordRuntime,
      activeObjectiveId: state.activeObjectiveId,
      activeObjectiveAcknowledged: state.activeObjectiveAcknowledged,
    }, server);
    lastBucket = bucket;
    lastObjectiveRecords = objectiveRecords;
    lastObjectiveRecordRuntime = objectiveRecordRuntime;
  });
}

function getMaxPx(): number {
  const areaWidth = getConsoleAreaWidth();
  return areaWidth > 0 ? Math.max(MIN_EXPANDED_PX, areaWidth - 480) : 800;
}

function readManualCompactFromStorage(device: KeyValueStore | null): boolean {
  try {
    return (device?.get(STORAGE_KEY_MANUAL_COMPACT) ?? null) === "1";
  } catch { return false; }
}

function readWidthFromStorage(device: KeyValueStore | null): number {
  try {
    const value = device?.get(STORAGE_KEY_WIDTH) ?? null;
    if (value !== null) {
      const parsed = parseInt(value, 10);
      if (!Number.isNaN(parsed)) return Math.max(MIN_EXPANDED_PX, Math.min(getMaxPx(), parsed));
    }
  } catch { /* ignore */ }
  return DEFAULT_WIDTH;
}

function notifyListeners(): void {
  toldSideBarState = sideBarState;
  for (const listener of sideBarListeners) listener();
}

export function getSideBarState(): SideBarState {
  hydrateDevicePrefsIfNeeded();
  // 모듈을 읽은 뒤 `mountScreen`이 제목 줄 컷아웃·Console 영역을 붙일 수 있다. 첫 소비도 실제 값을 읽되 같으면 스냅숏 참조를 유지한다.
  const compactWidth = readCompactWidth();
  const viewportCompact = readCompact();
  const compact = viewportCompact || conversationCompact || sideBarState.manualCompact;
  if (sideBarState.compactWidth !== compactWidth
    || sideBarState.viewportCompact !== viewportCompact
    || sideBarState.compact !== compact) {
    sideBarState = { ...sideBarState, compactWidth, viewportCompact, compact };
  }
  return sideBarState;
}

export function subscribeSideBarState(listener: () => void): () => void {
  sideBarListeners.add(listener);
  return () => sideBarListeners.delete(listener);
}
