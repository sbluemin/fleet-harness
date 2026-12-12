import { useSyncExternalStore } from "react";
import { getConsoleAreaWidth, useConsoleAreaRect } from "@fleet-console/ui/console-area";
import type { CommodoreBoardObjective } from "../../objectives/shared/commodore-board-client.js";
import type { ColumnSplitWidthSpec } from "../../../core/client/src/chrome/pane/column-split-width.js";
import {
  DEFAULT_OBJECTIVE_PANEL_WIDTH_PX,
  OBJECTIVE_PANEL_WIDTH_KEY,
} from "../../../core/client/src/runtime/screen-storage.js";
import { subscribeActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
import {
  getConversationStageLeft,
  getConversationStageWidth,
  useConversationStageGeometry,
} from "../../workspace/client/conversation/conversation-dock-height.js";
import {
  CONVERSATION_MIN_WIDTH,
  CONVERSATION_SIDE_PANEL_DRAWER_PX,
  CONVERSATION_SIDE_PANEL_MIN_WIDTH_PX,
  CONVERSATION_SIDE_PANEL_SIDEBAR_COMPACT_PX,
  CONVERSATION_SIDE_PANEL_SPLIT_CHROME_PX,
  conversationSidePanelDockMinStagePx,
} from "../../workspace/client/conversation/conversation-layout.js";
import {
  getSideBarMotionWidth,
  getSideBarState,
  useSideBarState,
} from "../../workspace/client/sidebar/objective-records-side-bar-store.js";
import { isRunningObjective } from "./board.js";
import { subscribeCommodoreLifecycle } from "./commodore-delete-events.js";
import { subscribeCommodorePruned } from "./commodore-state.js";

/**
 * 사령관별 목표 패널 UI 상태 — 열림 여부(사용자 토글), 좁은 창·좁은 스테이지 드로어 열림, 펼친 목표 행,
 * 그리고 목표별 읽음 기준선(`readWatermark`, 마지막으로 읽은 패널 활동 시각 `ms`)을 세션 수명 동안 보관한다.
 * 서버 전환·사령관 삭제 시 자동으로 비워져 다른 사령관/서버의 상태가 누출되지 않는다.
 */

export const OBJECTIVE_PANEL_SIDEBAR_COMPACT_PX = CONVERSATION_SIDE_PANEL_SIDEBAR_COMPACT_PX;
export const OBJECTIVE_PANEL_DRAWER_PX = CONVERSATION_SIDE_PANEL_DRAWER_PX;
/** 목표 패널 최소 폭(CSS px). */
export const OBJECTIVE_PANEL_MIN_WIDTH_PX = CONVERSATION_SIDE_PANEL_MIN_WIDTH_PX;
/** 목표 패널 최대 폭(CSS px). 넓은 데스크톱 창에서는 컨테이너 허용 상한(`stageWidth - 480 - 28`)까지 확장할 수 있게 하면서 실측 전 비정상 저장값 상한 보호를 유지한다. */
export const OBJECTIVE_PANEL_MAX_WIDTH_PX = 1200;
/** 왼쪽 사령관 채팅+카드레일 열 최소 폭(CSS px, 3열 공용 계약 `CONVERSATION_MIN_WIDTH`에서 파생). */
export const OBJECTIVE_PANEL_LEADING_MIN_WIDTH_PX = CONVERSATION_MIN_WIDTH;
/** 분할선(4px) + 분할선↔패널 틈(12px) + 패널 우측 여백(12px). */
export const OBJECTIVE_PANEL_SPLIT_CHROME_PX = CONVERSATION_SIDE_PANEL_SPLIT_CHROME_PX;
/** 도킹 목표 패널이 최소 폭(320px)을 유지할 수 있는 최소 스테이지 폭(CSS px). */
export const OBJECTIVE_PANEL_DOCK_MIN_STAGE_PX =
  conversationSidePanelDockMinStagePx(OBJECTIVE_PANEL_MIN_WIDTH_PX);

/** 중간 뷰포트 구간에서 기본 패널 폭을 탄력 축소하기 시작하는 대화 스테이지 폭(CSS px). */
export const OBJECTIVE_PANEL_RESPONSIVE_STAGE_PX = 1120;

export const OBJECTIVE_PANEL_WIDTH_SPEC: ColumnSplitWidthSpec = {
  storageKey: OBJECTIVE_PANEL_WIDTH_KEY,
  defaultWidthPx: DEFAULT_OBJECTIVE_PANEL_WIDTH_PX,
  minWidthPx: OBJECTIVE_PANEL_MIN_WIDTH_PX,
  maxWidthPx: OBJECTIVE_PANEL_MAX_WIDTH_PX,
  leadingMinWidthPx: OBJECTIVE_PANEL_LEADING_MIN_WIDTH_PX,
  chromeWidthPx: OBJECTIVE_PANEL_SPLIT_CHROME_PX,
};

/**
 * 사용자가 수동 리사이즈 폭을 저장하지 않았을 때 대화 스테이지 폭에 맞춰 기본 패널 폭을 정한다.
 * 넓은 창(스테이지 >= 1120px)은 380px 기본값을 유지하고, 1120px 미만 중간 구간에서는
 * 스테이지의 31%(최소 320px)로 탄력 축소해 메인 채팅 열의 호흡을 지킨다.
 */
export function responsiveObjectivePanelDefaultWidth(stageWidth: number): number {
  if (!Number.isFinite(stageWidth) || stageWidth <= 0 || stageWidth >= OBJECTIVE_PANEL_RESPONSIVE_STAGE_PX) {
    return DEFAULT_OBJECTIVE_PANEL_WIDTH_PX;
  }
  return Math.max(
    OBJECTIVE_PANEL_MIN_WIDTH_PX,
    Math.min(DEFAULT_OBJECTIVE_PANEL_WIDTH_PX, Math.round(stageWidth * 0.31)),
  );
}

function sidebarCompactReclaimPx(
  areaWidth: number,
  sideBar: { readonly compact: boolean; readonly width: number; readonly compactWidth: number },
  stageLeft = 0,
): number {
  if (areaWidth <= 0 || areaWidth >= OBJECTIVE_PANEL_SIDEBAR_COMPACT_PX) return 0;
  // 좌측 사이드바 동반 축소·확장 전환 중에는 실제 스테이지 좌측 오프셋(또는 모션 폭)을 기준으로
  // 잔여 회수 폭을 계산해 1024px 구간에서 스테이지 폭 변동으로 드로어 모드가 오발하지 않게 한다.
  if (stageLeft > 0) {
    return Math.max(0, stageLeft - sideBar.compactWidth);
  }
  const motionWidth = getSideBarMotionWidth();
  if (motionWidth !== null) {
    return Math.max(0, motionWidth - sideBar.compactWidth);
  }
  if (sideBar.compact) return 0;
  return Math.max(0, sideBar.width - sideBar.compactWidth);
}

/**
 * Console 영역 폭과 실제 대화 스테이지 폭을 함께 보아 목표 패널을 드로어로 띄울지 판정한다.
 * 사이드 작업대·넓은 사이드바 등으로 스테이지 폭이 도킹 최소 폭(`OBJECTIVE_PANEL_DOCK_MIN_STAGE_PX`)보다
 * 좁아지면 도킹 패널이 최소 폭(320px) 아래나 0px로 찌그러지기 전에 드로어로 전환한다.
 */
export function isObjectivePanelDrawerLayout(
  areaWidth: number,
  stageWidth = 0,
  reclaimPx = 0,
): boolean {
  if (areaWidth > 0 && areaWidth < OBJECTIVE_PANEL_DRAWER_PX) return true;
  if (stageWidth > 0 && stageWidth + Math.max(0, reclaimPx) < OBJECTIVE_PANEL_DOCK_MIN_STAGE_PX) return true;
  return false;
}

/** 명령 팔레트·온보딩 등 React 바깥에서 현재 드로어 모드 여부를 판정한다. */
export function isCurrentObjectivePanelDrawerLayout(): boolean {
  const areaWidth = getConsoleAreaWidth();
  const stageWidth = getConversationStageWidth();
  const stageLeft = getConversationStageLeft();
  return isObjectivePanelDrawerLayout(areaWidth, stageWidth, sidebarCompactReclaimPx(areaWidth, getSideBarState(), stageLeft));
}

/** 현재 Console 영역·대화 스테이지 실측 폭을 기준으로 목표 패널의 드로어 모드 여부와 스테이지 폭을 구독한다. */
export function useObjectivePanelDrawerMode(): {
  readonly isDrawer: boolean;
  readonly stageWidth: number;
  readonly dockStageWidth: number;
  readonly areaWidth: number;
} {
  const areaWidth = useConsoleAreaRect().width;
  const { width: stageWidth, left: stageLeft } = useConversationStageGeometry();
  const sideBar = useSideBarState();
  const reclaimPx = sidebarCompactReclaimPx(areaWidth, sideBar, stageLeft);
  return {
    isDrawer: isObjectivePanelDrawerLayout(areaWidth, stageWidth, reclaimPx),
    stageWidth,
    dockStageWidth: stageWidth > 0 ? stageWidth + reclaimPx : 0,
    areaWidth,
  };
}

export interface CommodoreObjectivePanelSnapshot {
  /** 사용자가 명시적으로 토글한 열림 여부. `null`이면 진행 중 지휘관 세션 유무에 따른 기본값을 쓴다. */
  readonly userOpen: boolean | null;
  /** `<900px` 드로어 모드에서의 열림 여부. */
  readonly drawerOpen: boolean;
  /** 현재 인라인 아코디언으로 펼쳐진 목표 id. */
  readonly expandedObjectiveId: string | null;
  /** 목표 id → 읽음 처리된 최신 패널 항목 시각(ms). */
  readonly readWatermarks: ReadonlyMap<string, number>;
}

const EMPTY_WATERMARKS: ReadonlyMap<string, number> = new Map();

const EMPTY_SNAPSHOT: CommodoreObjectivePanelSnapshot = {
  userOpen: null,
  drawerOpen: false,
  expandedObjectiveId: null,
  readWatermarks: EMPTY_WATERMARKS,
};

const snapshots = new Map<string, CommodoreObjectivePanelSnapshot>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function updateSnapshot(
  commodoreId: string,
  updater: (current: CommodoreObjectivePanelSnapshot) => CommodoreObjectivePanelSnapshot,
): void {
  const current = snapshots.get(commodoreId) ?? EMPTY_SNAPSHOT;
  const next = updater(current);
  if (next === current) return;
  snapshots.set(commodoreId, next);
  emit();
}

function pruneCommodore(commodoreId: string): boolean {
  return snapshots.delete(commodoreId);
}

subscribeCommodorePruned((commodoreId) => {
  if (pruneCommodore(commodoreId)) emit();
});

subscribeCommodoreLifecycle((event) => {
  if (event.op !== "removed") return;
  let changed = pruneCommodore(event.commodoreId);
  for (const theaterId of event.theaterIds) {
    if (pruneCommodore(theaterId)) changed = true;
  }
  if (changed) emit();
});

subscribeActiveServer((_store, reason) => {
  if (reason === "switch" && snapshots.size > 0) {
    snapshots.clear();
    emit();
  }
}, { immediate: false });

registerConnectionSwitchReset("commodore:objective-panel", () => {
  if (snapshots.size === 0) return;
  snapshots.clear();
  emit();
});

/** 진행 중 지휘관 세션 판정 — `commodore-context-rail.tsx`와 동일한 조건을 공유한다. */
export function hasActiveCommanderSession(objectives: readonly CommodoreBoardObjective[]): boolean {
  return objectives.some(
    (objective) => objective.removed === null && objective.done === null && (objective.commenced || isRunningObjective(objective)),
  );
}

export function subscribeObjectivePanel(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function readObjectivePanelState(commodoreId: string | null): CommodoreObjectivePanelSnapshot {
  if (!commodoreId) return EMPTY_SNAPSHOT;
  return snapshots.get(commodoreId) ?? EMPTY_SNAPSHOT;
}

export function useObjectivePanelState(commodoreId: string | null): CommodoreObjectivePanelSnapshot {
  return useSyncExternalStore(
    subscribeObjectivePanel,
    () => readObjectivePanelState(commodoreId),
    () => EMPTY_SNAPSHOT,
  );
}

/** 도킹 모드(`>= 900px`)에서 목표 패널이 열려 있어야 하는가. */
export function isObjectivePanelDockedOpen(
  commodoreId: string | null,
  hasActiveSession: boolean,
): boolean {
  if (!commodoreId) return false;
  const state = readObjectivePanelState(commodoreId);
  return state.userOpen ?? hasActiveSession;
}

/** 현재 뷰포트 폭을 기준으로 목표 패널이 보이는지(도킹 또는 드로어). */
export function isObjectivePanelVisible(
  commodoreId: string | null,
  hasActiveSession: boolean,
  isDrawerViewport: boolean,
): boolean {
  if (!commodoreId) return false;
  const state = readObjectivePanelState(commodoreId);
  return isDrawerViewport ? state.drawerOpen : (state.userOpen ?? hasActiveSession);
}

export function toggleObjectivePanel(
  commodoreId: string,
  hasActiveSession: boolean,
  isDrawerViewport: boolean,
): void {
  updateSnapshot(commodoreId, (current) => {
    if (isDrawerViewport) {
      return { ...current, drawerOpen: !current.drawerOpen };
    }
    const open = current.userOpen ?? hasActiveSession;
    return { ...current, userOpen: !open };
  });
}

export function setObjectivePanelOpen(
  commodoreId: string,
  open: boolean,
  isDrawerViewport: boolean,
): void {
  updateSnapshot(commodoreId, (current) => {
    if (isDrawerViewport) {
      return current.drawerOpen === open ? current : { ...current, drawerOpen: open };
    }
    return current.userOpen === open ? current : { ...current, userOpen: open };
  });
}

export function closeObjectivePanelDrawer(commodoreId: string): void {
  updateSnapshot(commodoreId, (current) => (current.drawerOpen ? { ...current, drawerOpen: false } : current));
}

export function setExpandedObjective(commodoreId: string, objectiveId: string | null): void {
  updateSnapshot(commodoreId, (current) => (
    current.expandedObjectiveId === objectiveId ? current : { ...current, expandedObjectiveId: objectiveId }
  ));
}

export function markObjectiveRead(commodoreId: string, objectiveId: string, activityAt: number): void {
  if (activityAt <= 0) return;
  updateSnapshot(commodoreId, (current) => {
    const existing = current.readWatermarks.get(objectiveId) ?? 0;
    if (existing >= activityAt) return current;
    const next = new Map(current.readWatermarks);
    next.set(objectiveId, activityAt);
    return { ...current, readWatermarks: next };
  });
}

/** 테스트 격리용 초기화. */
export function resetObjectivePanelStore(): void {
  if (snapshots.size === 0) return;
  snapshots.clear();
  emit();
}
