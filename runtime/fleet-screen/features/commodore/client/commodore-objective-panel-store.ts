import type { PersonHoldTarget } from "@fleet-console/protocol/features/objectives/shared/types";
import type { OpenObjectiveDetailRequest } from "../../objectives/client/unified-detail-nav.js";
import { useSyncExternalStore } from "react";
import { getConsoleAreaWidth, useConsoleAreaMotionTargetWidth, useConsoleAreaRect } from "@fleet-console/ui/console-area";
import type { CommodoreBoardObjective } from "../../objectives/shared/commodore-board-client.js";
import type { ColumnSplitWidthSpec } from "../../../core/client/src/chrome/pane/column-split-width.js";
import {
  COMMANDER_OBJECTIVE_PANEL_OPEN_KEY,
  DEFAULT_OBJECTIVE_PANEL_WIDTH_PX,
  OBJECTIVE_PANEL_FILTER_KEY,
  OBJECTIVE_PANEL_OPEN_KEY,
  OBJECTIVE_PANEL_SECTIONS_KEY,
  OBJECTIVE_PANEL_WIDTH_KEY,
  type SubscribableKeyValueStore,
} from "../../../core/client/src/runtime/screen-storage.js";
import {
  getOptionalScreenStorage,
  subscribeScreenRuntimeHost,
} from "../../../core/client/src/runtime/screen-runtime.js";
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
  CONVERSATION_SIDE_PANEL_MAX_WIDTH_PX,
  CONVERSATION_SIDE_PANEL_MIN_WIDTH_PX,
  CONVERSATION_SIDE_PANEL_SIDEBAR_COMPACT_PX,
  CONVERSATION_SIDE_PANEL_SPLIT_CHROME_PX,
  conversationSidePanelDockMinStagePx,
  responsiveConversationSidePanelDefaultWidth,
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
 * 목표 패널 UI 상태 저장소:
 * - Console 기기 공통 영속 UI 설정(`dockedOpen`, `sectionCollapsed`, `filter`, `filterOpen`, 너비는 `OBJECTIVE_PANEL_WIDTH_KEY`)은
 *   `storage.device`에 저장·구독되어 사령관 전환·재진입·새로고침·서버 전환 뒤에도 유지된다.
 * - Console 공통 세션 일시 UI 상태(`sessionDockedFallback`, `drawerOpen`, `searchQuery`, `searchSectionOverrides`)는
 *   메모리에서만 공유되며 서버 전환 시 초기화된다.
 * - 사령관·목표별 내용 상태(`expandedObjectiveId`, `readWatermarks`)는 사령관별로 분리 보관되며
 *   사령관 삭제·서버 전환 시 정리된다.
 */

export const OBJECTIVE_PANEL_SIDEBAR_COMPACT_PX = CONVERSATION_SIDE_PANEL_SIDEBAR_COMPACT_PX;
export const OBJECTIVE_PANEL_DRAWER_PX = CONVERSATION_SIDE_PANEL_DRAWER_PX;
/** 목표 패널 최소 폭(CSS px). */
export const OBJECTIVE_PANEL_MIN_WIDTH_PX = CONVERSATION_SIDE_PANEL_MIN_WIDTH_PX;
/** 목표 패널 최대 폭(CSS px). 넓은 데스크톱 창에서는 컨테이너 허용 상한(`stageWidth - 480 - 28`)까지 확장할 수 있게 하면서 실측 전 비정상 저장값 상한 보호를 유지한다. */
export const OBJECTIVE_PANEL_MAX_WIDTH_PX = CONVERSATION_SIDE_PANEL_MAX_WIDTH_PX;
/** 왼쪽 사령관 채팅+카드레일 열 최소 폭(CSS px, 3열 공용 계약 `CONVERSATION_MIN_WIDTH`에서 파생). */
export const OBJECTIVE_PANEL_LEADING_MIN_WIDTH_PX = CONVERSATION_MIN_WIDTH;
/** 분할선(4px) + 분할선↔패널 틈(12px) + 패널 우측 여백(12px). */
export const OBJECTIVE_PANEL_SPLIT_CHROME_PX = CONVERSATION_SIDE_PANEL_SPLIT_CHROME_PX;
/** 도킹 목표 패널이 최소 폭(320px)을 유지할 수 있는 최소 스테이지 폭(CSS px). */
export const OBJECTIVE_PANEL_DOCK_MIN_STAGE_PX =
  conversationSidePanelDockMinStagePx(OBJECTIVE_PANEL_MIN_WIDTH_PX);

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
  return responsiveConversationSidePanelDefaultWidth(
    stageWidth,
    DEFAULT_OBJECTIVE_PANEL_WIDTH_PX,
    OBJECTIVE_PANEL_MIN_WIDTH_PX,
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
  const rectAreaWidth = useConsoleAreaRect().width;
  const motionTargetAreaWidth = useConsoleAreaMotionTargetWidth();
  const { width: measuredStageWidth, left: stageLeft } = useConversationStageGeometry();
  const sideBar = useSideBarState();
  const areaWidth = motionTargetAreaWidth ?? rectAreaWidth;
  // 브라우저 닫힘 복귀 목표 폭이 예고된 경우 BrowserColumn의 자동 사이드바 축소(< 1140px)와 동일한 목표 폭으로
  // 스테이지를 계산해 1024px 구간에서 이미 축소된 사이드바 때문에 드로어 모드에 갇히지 않게 한다.
  const targetSidebarWidth = motionTargetAreaWidth !== null
    ? (
      motionTargetAreaWidth < OBJECTIVE_PANEL_SIDEBAR_COMPACT_PX || sideBar.manualCompact
        ? sideBar.compactWidth
        : sideBar.width
    )
    : 0;
  const stageWidth = motionTargetAreaWidth !== null
    ? Math.max(0, motionTargetAreaWidth - targetSidebarWidth)
    : measuredStageWidth;
  const reclaimPx = motionTargetAreaWidth !== null
    ? 0
    : sidebarCompactReclaimPx(areaWidth, sideBar, stageLeft);
  return {
    isDrawer: isObjectivePanelDrawerLayout(areaWidth, stageWidth, reclaimPx),
    stageWidth,
    dockStageWidth: stageWidth > 0 ? stageWidth + reclaimPx : 0,
    areaWidth,
  };
}

export type ObjectivePanelFilter = "all" | "active" | "waiting";
export type ObjectivePanelSectionKey = "not-started" | "completed";
export type ObjectivePanelSectionCollapsedMap = Readonly<Partial<Record<ObjectivePanelSectionKey, boolean>>>;

export interface ObjectivePanelSectionDefaults {
  readonly "not-started": boolean;
  readonly completed: boolean;
}

export interface ObjectivePanelSharedUiState {
  /** 사용자가 명시적으로 설정한 도킹 열림 여부 (`OBJECTIVE_PANEL_OPEN_KEY` 동기화). `null`이면 미설정. */
  readonly dockedOpen: boolean | null;
  /** `dockedOpen === null`인 최초 세션에서 래치된 도킹 기본 열림 여부(비영속). 사령관 전환 시 흔들림을 막는다. */
  readonly sessionDockedFallback: boolean | null;
  /** `<900px` 또는 좁은 스테이지 드로어 모드에서의 단일 공통 열림 여부(비영속, 도킹과 독립). */
  readonly drawerOpen: boolean;
  /** 영속 기본 섹션 접힘 상태 (`OBJECTIVE_PANEL_SECTIONS_KEY` 동기화). 기본 `"not-started": false`, `completed: true`. */
  readonly sectionCollapsed: ObjectivePanelSectionDefaults;
  /** 영속 필터 선택 (`OBJECTIVE_PANEL_FILTER_KEY` 동기화). 기본 `"all"`. */
  readonly filter: ObjectivePanelFilter;
  /** 영속 필터 바 열림 여부 (`OBJECTIVE_PANEL_FILTER_KEY` 동기화). 기본 `false`. */
  readonly filterOpen: boolean;
  /** Console 공통 검색어(메모리 전용, 비영속). */
  readonly searchQuery: string;
  /** 검색 중 임시 섹션 접힘 오버라이드(메모리 전용, 비영속). 기본 `sectionCollapsed`를 덮어쓰지 않는다. */
  readonly searchSectionOverrides: ObjectivePanelSectionCollapsedMap;
}

export interface CommodoreObjectiveDetailFocus {
  readonly missionId?: string;
  readonly section?: OpenObjectiveDetailRequest["section"];
  readonly decisionTarget?: PersonHoldTarget;
  readonly autoFocus?: boolean;
  readonly nonce: number;
}

interface CommodoreObjectiveData {
  /** 현재 상세에 표시하는 목표 id. */
  readonly expandedObjectiveId: string | null;
  readonly detailFocus?: CommodoreObjectiveDetailFocus;
  /** 목표 id → 읽음 처리된 최신 패널 항목 시각(ms). */
  readonly readWatermarks: ReadonlyMap<string, number>;
}

export interface CommodoreObjectivePanelSnapshot {
  /** 사용자가 명시적으로 토글한 도킹 열림 여부(Console 공통). `null`이면 미설정. */
  readonly dockedOpen: boolean | null;
  /** 최초 미설정 세션의 도킹 기본 열림 폴백(Console 공통). */
  readonly sessionDockedFallback: boolean | null;
  /** `<900px` 드로어 모드에서의 공통 열림 여부. */
  readonly drawerOpen: boolean;
  /** 현재 상세에 표시하는 목표 id(사령관별). */
  readonly expandedObjectiveId: string | null;
  readonly detailFocus?: CommodoreObjectiveDetailFocus;
  /** 목표 id → 읽음 처리된 최신 패널 항목 시각(ms)(사령관별). */
  readonly readWatermarks: ReadonlyMap<string, number>;
}

export interface CommanderObjectiveDetailFocus {
  readonly objectiveId: string;
  readonly missionId?: string;
  readonly section?: OpenObjectiveDetailRequest["section"];
  readonly decisionTarget?: PersonHoldTarget;
  readonly autoFocus?: boolean;
  readonly nonce: number;
}

export interface CommanderObjectivePanelSnapshot {
  /** 사용자가 명시적으로 설정한 지휘관 패널 도킹 열림 여부 (`COMMANDER_OBJECTIVE_PANEL_OPEN_KEY` 동기화). `null`이면 미설정(기본 펼침). */
  readonly dockedOpen: boolean | null;
  /** `<900px` 또는 좁은 스테이지 드로어 모드에서의 지휘관 패널 열림 여부(비영속, 도킹과 독립). */
  readonly drawerOpen: boolean;
  /** 현재 지휘관 채팅에서 요청한 섹션·임무 포커스(비영속). */
  readonly detailFocus: CommanderObjectiveDetailFocus | null;
}

const DEFAULT_SECTION_COLLAPSED: ObjectivePanelSectionDefaults = {
  "not-started": false,
  completed: true,
};
const EMPTY_SECTION_OVERRIDES: ObjectivePanelSectionCollapsedMap = {};
const DEFAULT_FILTER: ObjectivePanelFilter = "all";

const DEFAULT_SHARED_UI_STATE: ObjectivePanelSharedUiState = {
  dockedOpen: null,
  sessionDockedFallback: null,
  drawerOpen: false,
  sectionCollapsed: DEFAULT_SECTION_COLLAPSED,
  filter: DEFAULT_FILTER,
  filterOpen: false,
  searchQuery: "",
  searchSectionOverrides: EMPTY_SECTION_OVERRIDES,
};

const DEFAULT_COMMANDER_PANEL_STATE: CommanderObjectivePanelSnapshot = {
  dockedOpen: null,
  drawerOpen: false,
  detailFocus: null,
};

const EMPTY_WATERMARKS: ReadonlyMap<string, number> = new Map();
const EMPTY_COMMODORE_DATA: CommodoreObjectiveData = {
  expandedObjectiveId: null,
  readWatermarks: EMPTY_WATERMARKS,
};

const EMPTY_SNAPSHOT: CommodoreObjectivePanelSnapshot = {
  dockedOpen: null,
  sessionDockedFallback: null,
  drawerOpen: false,
  expandedObjectiveId: null,
  readWatermarks: EMPTY_WATERMARKS,
};

let sharedUi: ObjectivePanelSharedUiState = DEFAULT_SHARED_UI_STATE;
let commanderUi: CommanderObjectivePanelSnapshot = DEFAULT_COMMANDER_PANEL_STATE;
let commodoreFocusNonce = 0;
let commanderFocusNonce = 0;
let activeCommanderPanelHostId: string | null = null;
interface ObjectiveDetailReturnContext {
  readonly objectiveId: string;
  readonly commodoreId: string | null;
  readonly onReturn: () => void;
}
let detailReturnContext: ObjectiveDetailReturnContext | null = null;
const commodoreData = new Map<string, CommodoreObjectiveData>();
const snapshotCache = new Map<string, CommodoreObjectivePanelSnapshot>();
const listeners = new Set<() => void>();

let boundDevice: SubscribableKeyValueStore | null = null;
let deviceUnsubscribers: Array<() => void> = [];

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

function parseSectionCollapsed(raw: string | null): ObjectivePanelSectionDefaults {
  if (!raw) return DEFAULT_SECTION_COLLAPSED;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return DEFAULT_SECTION_COLLAPSED;
    }
    const record = parsed as Record<string, unknown>;
    const notStarted = typeof record["not-started"] === "boolean"
      ? record["not-started"]
      : DEFAULT_SECTION_COLLAPSED["not-started"];
    const completed = typeof record.completed === "boolean"
      ? record.completed
      : DEFAULT_SECTION_COLLAPSED.completed;
    if (
      notStarted === DEFAULT_SECTION_COLLAPSED["not-started"]
      && completed === DEFAULT_SECTION_COLLAPSED.completed
    ) {
      return DEFAULT_SECTION_COLLAPSED;
    }
    return { "not-started": notStarted, completed };
  } catch {
    return DEFAULT_SECTION_COLLAPSED;
  }
}

function parseFilterState(raw: string | null): { readonly filter: ObjectivePanelFilter; readonly filterOpen: boolean } {
  if (!raw) return { filter: DEFAULT_FILTER, filterOpen: false };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { filter: DEFAULT_FILTER, filterOpen: false };
    }
    const record = parsed as Record<string, unknown>;
    const filter: ObjectivePanelFilter =
      record.filter === "all" || record.filter === "active" || record.filter === "waiting"
        ? record.filter
        : DEFAULT_FILTER;
    const filterOpen = typeof record.filterOpen === "boolean" ? record.filterOpen : false;
    return { filter, filterOpen };
  } catch {
    return { filter: DEFAULT_FILTER, filterOpen: false };
  }
}

function detachDeviceSubscriptions(): void {
  while (deviceUnsubscribers.length > 0) {
    deviceUnsubscribers.pop()?.();
  }
  boundDevice = null;
}

function syncPersistedPrefsFromDevice(device: SubscribableKeyValueStore | null, notify: boolean): void {
  const dockedOpen = device ? parseDockedOpen(device.get(OBJECTIVE_PANEL_OPEN_KEY)) : null;
  const commanderDockedOpen = device ? parseDockedOpen(device.get(COMMANDER_OBJECTIVE_PANEL_OPEN_KEY)) : null;
  const sectionCollapsed = device
    ? parseSectionCollapsed(device.get(OBJECTIVE_PANEL_SECTIONS_KEY))
    : DEFAULT_SECTION_COLLAPSED;
  const { filter, filterOpen } = device
    ? parseFilterState(device.get(OBJECTIVE_PANEL_FILTER_KEY))
    : { filter: DEFAULT_FILTER, filterOpen: false };

  const sharedUnchanged =
    sharedUi.dockedOpen === dockedOpen
    && sharedUi.sectionCollapsed["not-started"] === sectionCollapsed["not-started"]
    && sharedUi.sectionCollapsed.completed === sectionCollapsed.completed
    && sharedUi.filter === filter
    && sharedUi.filterOpen === filterOpen;
  const commanderUnchanged = commanderUi.dockedOpen === commanderDockedOpen;

  if (sharedUnchanged && commanderUnchanged) return;
  if (!sharedUnchanged) {
    sharedUi = {
      ...sharedUi,
      dockedOpen,
      sectionCollapsed,
      filter,
      filterOpen,
    };
    snapshotCache.clear();
  }
  if (!commanderUnchanged) {
    commanderUi = {
      ...commanderUi,
      dockedOpen: commanderDockedOpen,
    };
  }
  if (notify) emit();
}

function hydrateDevicePrefsIfNeeded(notify = false): void {
  const device = readDeviceStorage();
  if (device === boundDevice) return;
  detachDeviceSubscriptions();
  boundDevice = device;
  syncPersistedPrefsFromDevice(device, notify);
  if (device) {
    const onDeviceChange = () => {
      if (boundDevice !== device) return;
      syncPersistedPrefsFromDevice(device, true);
    };
    deviceUnsubscribers = [
      device.subscribe(OBJECTIVE_PANEL_OPEN_KEY, onDeviceChange),
      device.subscribe(COMMANDER_OBJECTIVE_PANEL_OPEN_KEY, onDeviceChange),
      device.subscribe(OBJECTIVE_PANEL_SECTIONS_KEY, onDeviceChange),
      device.subscribe(OBJECTIVE_PANEL_FILTER_KEY, onDeviceChange),
    ];
  }
}

hydrateDevicePrefsIfNeeded(false);
subscribeScreenRuntimeHost(() => {
  hydrateDevicePrefsIfNeeded(true);
});

function updateSharedUi(
  updater: (current: ObjectivePanelSharedUiState) => ObjectivePanelSharedUiState,
): void {
  hydrateDevicePrefsIfNeeded(false);
  const next = updater(sharedUi);
  if (next === sharedUi) return;
  sharedUi = next;
  snapshotCache.clear();
  emit();
}

function updateCommodoreData(
  commodoreId: string,
  updater: (current: CommodoreObjectiveData) => CommodoreObjectiveData,
): void {
  const current = commodoreData.get(commodoreId) ?? EMPTY_COMMODORE_DATA;
  const next = updater(current);
  if (next === current) return;
  commodoreData.set(commodoreId, next);
  snapshotCache.delete(commodoreId);
  emit();
}

function updateCommanderUi(
  updater: (current: CommanderObjectivePanelSnapshot) => CommanderObjectivePanelSnapshot,
): void {
  hydrateDevicePrefsIfNeeded(false);
  const next = updater(commanderUi);
  if (next === commanderUi) return;
  commanderUi = next;
  emit();
}

function pruneCommodore(commodoreId: string): boolean {
  if (detailReturnContext?.commodoreId === commodoreId) {
    detailReturnContext = null;
  }
  const deleted = commodoreData.delete(commodoreId);
  if (deleted) snapshotCache.delete(commodoreId);
  return deleted;
}

function resetServerScopedState(): void {
  detailReturnContext = null;
  const hadData = commodoreData.size > 0;
  const hadEphemeral =
    sharedUi.drawerOpen
    || sharedUi.sessionDockedFallback !== null
    || sharedUi.searchQuery !== ""
    || Object.keys(sharedUi.searchSectionOverrides).length > 0;
  const hadCommanderEphemeral =
    commanderUi.drawerOpen || commanderUi.detailFocus !== null;
  if (!hadData && !hadEphemeral && !hadCommanderEphemeral) return;
  commodoreData.clear();
  snapshotCache.clear();
  if (hadEphemeral) {
    sharedUi = {
      ...sharedUi,
      drawerOpen: false,
      sessionDockedFallback: null,
      searchQuery: "",
      searchSectionOverrides: EMPTY_SECTION_OVERRIDES,
    };
  }
  if (hadCommanderEphemeral) {
    commanderUi = {
      ...commanderUi,
      drawerOpen: false,
      detailFocus: null,
    };
  }
  emit();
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
  if (reason === "switch") resetServerScopedState();
}, { immediate: false });

registerConnectionSwitchReset("commodore:objective-panel", () => {
  resetServerScopedState();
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

export function readObjectivePanelUiState(): ObjectivePanelSharedUiState {
  hydrateDevicePrefsIfNeeded(false);
  return sharedUi;
}

export function useObjectivePanelUiState(): ObjectivePanelSharedUiState {
  return useSyncExternalStore(
    subscribeObjectivePanel,
    readObjectivePanelUiState,
    () => DEFAULT_SHARED_UI_STATE,
  );
}

export function readObjectivePanelState(commodoreId: string | null): CommodoreObjectivePanelSnapshot {
  hydrateDevicePrefsIfNeeded(false);
  if (!commodoreId) return EMPTY_SNAPSHOT;
  const cached = snapshotCache.get(commodoreId);
  if (cached) return cached;
  const data = commodoreData.get(commodoreId) ?? EMPTY_COMMODORE_DATA;
  const built: CommodoreObjectivePanelSnapshot = {
    dockedOpen: sharedUi.dockedOpen,
    sessionDockedFallback: sharedUi.sessionDockedFallback,
    drawerOpen: sharedUi.drawerOpen,
    expandedObjectiveId: data.expandedObjectiveId,
    detailFocus: data.detailFocus,
    readWatermarks: data.readWatermarks,
  };
  snapshotCache.set(commodoreId, built);
  return built;
}

export function useObjectivePanelState(commodoreId: string | null): CommodoreObjectivePanelSnapshot {
  return useSyncExternalStore(
    subscribeObjectivePanel,
    () => readObjectivePanelState(commodoreId),
    () => EMPTY_SNAPSHOT,
  );
}

/**
 * 최초 미설정(`dockedOpen === null`) 세션에서 도킹 기본 열림 상태를 최초 1회 래치한다.
 * 이후 다른 사령관으로 전환해도 진행 중 세션 유무 차이로 패널이 흔들리지 않게 유지한다.
 */
export function latchInitialObjectivePanelDockedOpen(hasActiveSession: boolean): void {
  hydrateDevicePrefsIfNeeded(false);
  if (sharedUi.dockedOpen !== null || sharedUi.sessionDockedFallback !== null) return;
  sharedUi = { ...sharedUi, sessionDockedFallback: hasActiveSession };
  snapshotCache.clear();
  emit();
}

/** 도킹 모드(`>= 900px`)에서 목표 패널이 열려 있어야 하는가. */
export function isObjectivePanelDockedOpen(
  commodoreId: string | null,
  hasActiveSession: boolean,
): boolean {
  hydrateDevicePrefsIfNeeded(false);
  if (!commodoreId) return false;
  return sharedUi.dockedOpen ?? sharedUi.sessionDockedFallback ?? hasActiveSession;
}

/** 현재 뷰포트 폭을 기준으로 목표 패널이 보이는지(도킹 또는 드로어). */
export function isObjectivePanelVisible(
  commodoreId: string | null,
  hasActiveSession: boolean,
  isDrawerViewport: boolean,
): boolean {
  hydrateDevicePrefsIfNeeded(false);
  if (!commodoreId) return false;
  return isDrawerViewport
    ? sharedUi.drawerOpen
    : (sharedUi.dockedOpen ?? sharedUi.sessionDockedFallback ?? hasActiveSession);
}

export function toggleObjectivePanel(
  _commodoreId: string,
  hasActiveSession: boolean,
  isDrawerViewport: boolean,
): void {
  if (isDrawerViewport) {
    updateSharedUi((current) => ({ ...current, drawerOpen: !current.drawerOpen }));
    return;
  }
  hydrateDevicePrefsIfNeeded(false);
  const currentlyOpen = sharedUi.dockedOpen ?? sharedUi.sessionDockedFallback ?? hasActiveSession;
  const nextOpen = !currentlyOpen;
  updateSharedUi((current) => (current.dockedOpen === nextOpen ? current : { ...current, dockedOpen: nextOpen }));
  readDeviceStorage()?.set(OBJECTIVE_PANEL_OPEN_KEY, nextOpen ? "1" : "0");
}

export function setObjectivePanelOpen(
  _commodoreId: string,
  open: boolean,
  isDrawerViewport: boolean,
  options?: { readonly persist?: boolean },
): void {
  const persist = options?.persist ?? true;
  if (isDrawerViewport) {
    updateSharedUi((current) => (current.drawerOpen === open ? current : { ...current, drawerOpen: open }));
    return;
  }
  hydrateDevicePrefsIfNeeded(false);
  if (!persist) {
    // 온보딩·프로그램적 자동 열기는 사용자가 이미 정한 명시 설정을 덮어쓰지 않고, 미설정 시에도 기기 저장소에 쓰지 않는다.
    if (sharedUi.dockedOpen !== null) return;
    updateSharedUi((current) => (
      current.sessionDockedFallback === open ? current : { ...current, sessionDockedFallback: open }
    ));
    return;
  }
  updateSharedUi((current) => (current.dockedOpen === open ? current : { ...current, dockedOpen: open }));
  readDeviceStorage()?.set(OBJECTIVE_PANEL_OPEN_KEY, open ? "1" : "0");
}

export function closeObjectivePanelDrawer(_commodoreId?: string): void {
  updateSharedUi((current) => (current.drawerOpen ? { ...current, drawerOpen: false } : current));
}

export function setObjectivePanelSectionCollapsed(
  section: ObjectivePanelSectionKey,
  collapsed: boolean,
): void {
  hydrateDevicePrefsIfNeeded(false);
  if (sharedUi.sectionCollapsed[section] === collapsed) return;
  const nextSections: ObjectivePanelSectionDefaults = {
    ...sharedUi.sectionCollapsed,
    [section]: collapsed,
  };
  updateSharedUi((current) => ({ ...current, sectionCollapsed: nextSections }));
  readDeviceStorage()?.set(OBJECTIVE_PANEL_SECTIONS_KEY, JSON.stringify(nextSections));
}

export function toggleObjectivePanelSectionCollapsed(section: ObjectivePanelSectionKey): void {
  hydrateDevicePrefsIfNeeded(false);
  setObjectivePanelSectionCollapsed(section, !sharedUi.sectionCollapsed[section]);
}

export function setObjectivePanelFilter(filter: ObjectivePanelFilter): void {
  hydrateDevicePrefsIfNeeded(false);
  if (sharedUi.filter === filter) return;
  const nextFilterOpen = sharedUi.filterOpen;
  updateSharedUi((current) => ({ ...current, filter }));
  readDeviceStorage()?.set(OBJECTIVE_PANEL_FILTER_KEY, JSON.stringify({ filter, filterOpen: nextFilterOpen }));
}

export function setObjectivePanelFilterOpen(filterOpen: boolean): void {
  hydrateDevicePrefsIfNeeded(false);
  if (sharedUi.filterOpen === filterOpen) return;
  const nextFilter = sharedUi.filter;
  updateSharedUi((current) => ({ ...current, filterOpen }));
  readDeviceStorage()?.set(OBJECTIVE_PANEL_FILTER_KEY, JSON.stringify({ filter: nextFilter, filterOpen }));
}

export function toggleObjectivePanelFilterOpen(): void {
  hydrateDevicePrefsIfNeeded(false);
  setObjectivePanelFilterOpen(!sharedUi.filterOpen);
}

export function setObjectivePanelSearchQuery(query: string): void {
  updateSharedUi((current) => {
    const hasOverrides = Object.keys(current.searchSectionOverrides).length > 0;
    if (current.searchQuery === query && !hasOverrides) return current;
    return {
      ...current,
      searchQuery: query,
      searchSectionOverrides: EMPTY_SECTION_OVERRIDES,
    };
  });
}

export function toggleObjectivePanelSearchSectionOverride(section: ObjectivePanelSectionKey): void {
  updateSharedUi((current) => ({
    ...current,
    searchSectionOverrides: {
      ...current.searchSectionOverrides,
      [section]: !(current.searchSectionOverrides[section] ?? false),
    },
  }));
}

export type ObjectiveDetailFocusInput = Pick<OpenObjectiveDetailRequest, "missionId" | "section" | "decisionTarget"> & {
  readonly autoFocus?: boolean;
};

export function clearObjectiveDetailReturn(): void {
  detailReturnContext = null;
}

export function consumeObjectiveDetailReturn(objectiveId: string | null): boolean {
  const current = detailReturnContext;
  if (!current) return false;
  if (objectiveId !== null && current.objectiveId !== objectiveId) return false;
  detailReturnContext = null;
  current.onReturn();
  return true;
}

export function setExpandedObjective(
  commodoreId: string,
  objectiveId: string | null,
  focus?: ObjectiveDetailFocusInput,
  options?: { readonly onReturn?: (() => void) | undefined },
): void {
  if (objectiveId && options?.onReturn) {
    detailReturnContext = { objectiveId, commodoreId, onReturn: options.onReturn };
  } else if (objectiveId !== null) {
    detailReturnContext = null;
  }
  const hasFocus = Boolean(focus && (focus.missionId || focus.section || focus.decisionTarget || focus.autoFocus));
  const nextFocus: CommodoreObjectiveDetailFocus | undefined = objectiveId && hasFocus && focus
    ? {
      ...(focus.missionId ? { missionId: focus.missionId } : {}),
      ...(focus.section ? { section: focus.section } : {}),
      ...(focus.decisionTarget ? { decisionTarget: focus.decisionTarget } : {}),
      ...(focus.autoFocus ? { autoFocus: true } : {}),
      nonce: ++commodoreFocusNonce,
    }
    : undefined;
  updateCommodoreData(commodoreId, (current) => (
    current.expandedObjectiveId === objectiveId && current.detailFocus === nextFocus ? current : {
      ...current,
      expandedObjectiveId: objectiveId,
      detailFocus: nextFocus,
    }
  ));
}

export function markObjectiveRead(commodoreId: string, objectiveId: string, activityAt: number): void {
  if (activityAt <= 0) return;
  updateCommodoreData(commodoreId, (current) => {
    const existing = current.readWatermarks.get(objectiveId) ?? 0;
    if (existing >= activityAt) return current;
    const next = new Map(current.readWatermarks);
    next.set(objectiveId, activityAt);
    return { ...current, readWatermarks: next };
  });
}

export function readCommanderObjectivePanelState(): CommanderObjectivePanelSnapshot {
  hydrateDevicePrefsIfNeeded(false);
  return commanderUi;
}

export function useCommanderObjectivePanelState(): CommanderObjectivePanelSnapshot {
  return useSyncExternalStore(
    subscribeObjectivePanel,
    readCommanderObjectivePanelState,
    () => DEFAULT_COMMANDER_PANEL_STATE,
  );
}

/** 도킹 모드(`>= 900px`)에서 지휘관 목표 상세 패널이 열려 있어야 하는가. 미설정 시 기본 펼침(`true`). */
export function isCommanderObjectivePanelDockedOpen(): boolean {
  hydrateDevicePrefsIfNeeded(false);
  return commanderUi.dockedOpen ?? true;
}

/** 현재 뷰포트 폭을 기준으로 지휘관 목표 상세 패널이 보이는지(도킹 또는 드로어). */
export function isCommanderObjectivePanelVisible(isDrawerViewport: boolean): boolean {
  hydrateDevicePrefsIfNeeded(false);
  return isDrawerViewport ? commanderUi.drawerOpen : (commanderUi.dockedOpen ?? true);
}

export function toggleCommanderObjectivePanel(isDrawerViewport: boolean): void {
  if (isDrawerViewport) {
    updateCommanderUi((current) => ({ ...current, drawerOpen: !current.drawerOpen }));
    return;
  }
  hydrateDevicePrefsIfNeeded(false);
  const currentlyOpen = commanderUi.dockedOpen ?? true;
  const nextOpen = !currentlyOpen;
  updateCommanderUi((current) => (current.dockedOpen === nextOpen ? current : { ...current, dockedOpen: nextOpen }));
  readDeviceStorage()?.set(COMMANDER_OBJECTIVE_PANEL_OPEN_KEY, nextOpen ? "1" : "0");
}

export function setCommanderObjectivePanelOpen(open: boolean, isDrawerViewport: boolean): void {
  if (isDrawerViewport) {
    updateCommanderUi((current) => (current.drawerOpen === open ? current : { ...current, drawerOpen: open }));
    return;
  }
  hydrateDevicePrefsIfNeeded(false);
  updateCommanderUi((current) => (current.dockedOpen === open ? current : { ...current, dockedOpen: open }));
  readDeviceStorage()?.set(COMMANDER_OBJECTIVE_PANEL_OPEN_KEY, open ? "1" : "0");
}

export function closeCommanderObjectivePanelDrawer(): void {
  updateCommanderUi((current) => (current.drawerOpen ? { ...current, drawerOpen: false } : current));
}

export function focusCommanderObjectivePanel(
  objectiveId: string,
  focus: ObjectiveDetailFocusInput | undefined,
  isDrawerViewport: boolean,
  options?: { readonly onReturn?: (() => void) | undefined },
): void {
  hydrateDevicePrefsIfNeeded(false);
  detailReturnContext = options?.onReturn
    ? { objectiveId, commodoreId: null, onReturn: options.onReturn }
    : null;
  const nextFocus: CommanderObjectiveDetailFocus | null = focus?.missionId || focus?.section || focus?.decisionTarget || focus?.autoFocus
    ? {
      objectiveId,
      ...(focus.missionId ? { missionId: focus.missionId } : {}),
      ...(focus.section ? { section: focus.section } : {}),
      ...(focus.decisionTarget ? { decisionTarget: focus.decisionTarget } : {}),
      ...(focus.autoFocus ? { autoFocus: true } : {}),
      nonce: ++commanderFocusNonce,
    }
    : null;
  if (isDrawerViewport) {
    updateCommanderUi((current) => ({
      ...current,
      drawerOpen: true,
      detailFocus: nextFocus,
    }));
    return;
  }
  updateCommanderUi((current) => ({
    ...current,
    dockedOpen: true,
    detailFocus: nextFocus,
  }));
  readDeviceStorage()?.set(COMMANDER_OBJECTIVE_PANEL_OPEN_KEY, "1");
}

/** 현재 데스크톱 대화 스테이지에 지휘관 목표 상세 패널 호스트가 서 있는 목표 id를 기록한다. */
export function setActiveCommanderPanelHost(objectiveId: string | null): void {
  activeCommanderPanelHostId = objectiveId;
}

export function getActiveCommanderPanelHostId(): string | null {
  return activeCommanderPanelHostId;
}

/** 테스트 격리용 초기화 — 메모리 상태를 비우고 바인딩된 `storage.device`가 있으면 재수화한다. */
export function resetObjectivePanelStore(): void {
  commodoreData.clear();
  snapshotCache.clear();
  detachDeviceSubscriptions();
  sharedUi = DEFAULT_SHARED_UI_STATE;
  commanderUi = DEFAULT_COMMANDER_PANEL_STATE;
  commodoreFocusNonce = 0;
  commanderFocusNonce = 0;
  activeCommanderPanelHostId = null;
  detailReturnContext = null;
  hydrateDevicePrefsIfNeeded(false);
  emit();
}
