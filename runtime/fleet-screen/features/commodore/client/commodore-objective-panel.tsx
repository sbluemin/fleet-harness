import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from "react";
import { CommandBoardCardSheet, type CommandBoardCardSheetProps } from "../../workspace/client/command-board/command-board-card-sheet.js";
import { openCommandBoard } from "../../workspace/client/command-board/command-board-store.js";
import { CommandBoardGlyph } from "../../workspace/client/components/command-board-glyph.js";
import { ObjectiveStatusSection } from "./objective-status-section.js";
import { prefersReducedMotion } from "./motion.js";
import { movePanelTitle, PanelFadeSwitch, panelSheetTitle, usePanelListBody } from "./panel-fade.js";
import { ColumnSplitDivider, useColumnSplitWidth } from "../../../core/client/src/chrome/pane/column-split-divider.js";
import { useOptionalScreenStorage } from "../../../core/client/src/runtime/screen-context.js";
import { useAvatarAccent } from "../../workspace/client/avatar-accent.js";
import { commodoreAvatarKey, objectiveRecordAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { openCommanderConversation } from "../../workspace/client/commander-tab/commander-navigation.js";
import { useCommanderRows } from "../../workspace/client/commander-tab/commander-rows.js";
import { groupObjectiveCardRows } from "../../workspace/client/commander-tab/commander-sort.js";
import { commanderObjectiveId } from "../../workspace/client/objective-clusters.js";
import { CommodorePanelHostContext } from "./commodore-panel-host.js";
import { openCommanderRowMenu } from "../../workspace/client/sidebar/commander-row-menu-store.js";
import {
  isSideBarRailCompact,
  setSideBarMotionWidth,
  useSideBarState,
} from "../../workspace/client/sidebar/objective-records-side-bar-store.js";
import { SideBarClusterRow, type SideBarRowItem } from "../../workspace/client/sidebar/side-bar-cluster-row.js";
import { findAnyObjective, subscribeObjectiveOrFinished } from "../../objectives/client/objectives-state.js";
import { useObjectiveTheater } from "./board.js";
import { commodoreConsultationCutoff } from "./commodore-chat.js";
import { openCommodoreConversation } from "./commodore-conversation-nav.js";
import {
  evaluateCriticallyDampedSpring,
  mixScalar,
  objectivePanelOpacity,
} from "./commodore-objective-panel-spring.js";
import {
  clearObjectiveDetailReturn,
  closeCommanderObjectivePanelDrawer,
  closeObjectivePanelDrawer,
  consumeObjectiveDetailReturn,
  hasActiveCommanderSession,
  isCommanderObjectivePanelVisible,
  isObjectivePanelVisible,
  latchInitialObjectivePanelDockedOpen,
  markObjectiveRead,
  OBJECTIVE_PANEL_DOCK_MIN_STAGE_PX,
  OBJECTIVE_PANEL_DRAWER_PX,
  OBJECTIVE_PANEL_LEADING_MIN_WIDTH_PX,
  OBJECTIVE_PANEL_MAX_WIDTH_PX,
  OBJECTIVE_PANEL_MIN_WIDTH_PX,
  OBJECTIVE_PANEL_SIDEBAR_COMPACT_PX,
  OBJECTIVE_PANEL_SPLIT_CHROME_PX,
  OBJECTIVE_PANEL_WIDTH_SPEC,
  responsiveObjectivePanelDefaultWidth,
  setCommanderObjectivePanelOpen,
  setExpandedObjective,
  setObjectivePanelFilter,
  setObjectivePanelOpen,
  setObjectivePanelSearchQuery,
  toggleObjectivePanelFilterOpen,
  toggleObjectivePanelSearchSectionOverride,
  toggleObjectivePanelSectionCollapsed,
  useCommanderObjectivePanelState,
  useObjectivePanelDrawerMode,
  useObjectivePanelState,
  useObjectivePanelUiState,
  type ObjectivePanelFilter,
  type ObjectivePanelSectionKey,
} from "./commodore-objective-panel-store.js";
import {
  hasObjectiveUnread,
  projectCommodoreObjectiveSplit,
} from "./commodore-objective-timeline.js";
import { useCommodoreObjectiveIndex } from "./commodore-reference-input.js";
import { useCommodore, useCommodoreName } from "./commodore-state.js";
import { getT } from "./i18n/index.js";
import "./commodore-objective-panel.css";

type PanelFilter = ObjectivePanelFilter;
type PanelSectionKey = ObjectivePanelSectionKey;

export {
  OBJECTIVE_PANEL_DOCK_MIN_STAGE_PX,
  OBJECTIVE_PANEL_LEADING_MIN_WIDTH_PX,
  OBJECTIVE_PANEL_MAX_WIDTH_PX,
  OBJECTIVE_PANEL_MIN_WIDTH_PX,
  OBJECTIVE_PANEL_SPLIT_CHROME_PX,
  OBJECTIVE_PANEL_WIDTH_SPEC,
};

const OBJECTIVE_PANEL_SETTLED_EVENT = "fleet:objective-panel-settled";
const OPENING_POINTER_GUARD_THRESHOLD = 0.96;
const ESCAPE_BLOCKING_OVERLAY_SELECTOR =
  "[role='menu'], [role='dialog'], [role='listbox'], [aria-modal='true'], [data-popup-mode='modal'], [data-rail-overlay='true'], .context-rail-fly";
const EXTERNAL_EDITABLE_SELECTOR = "input, textarea, select, [contenteditable='true']";

interface PanelSpringRuntime {
  p: number;
  v: number;
  target: number;
  from: number;
  speed: number;
  startMs: number;
  active: boolean;
  rafId: number;
  sidebarSync: {
    readonly consoleBody: HTMLElement;
    readonly expandedWidth: number;
    readonly compactWidth: number;
  } | null;
  stageEl: HTMLElement | null;
}

function isViewportResizing(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.viewportResizing === "true";
}

function isBrowserPanelMotion(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.browserPanelMotion === "true";
}

/** 같은 목록 안에서 상세로 이동할 때만 초점을 옮긴다. 소유자가 달라지면 스크롤과 복귀할 행을 버린다. */
export function useObjectivePanelList(
  owner: string,
  expandedId: string | null,
  visible: boolean,
  lastRowRef: RefObject<string | null>,
  itemAttribute: "data-objective-panel-item" | "data-taskforce-activity-item" | "data-admiral-objective-item",
  relatedFocus: "reset" | "origin" = "reset",
) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const detailOpen = expandedId !== null;
  const showList = usePanelListBody(owner, detailOpen, listRef);
  const scroll = useRef({ owner, top: 0 });
  const previousId = useRef(expandedId);
  const [focus, setFocus] = useState(() => ({ owner, expandedId, active: false }));
  if (focus.owner !== owner || focus.expandedId !== expandedId || (!visible && focus.active)) {
    setFocus({ owner, expandedId, active: visible && focus.owner === owner && detailOpen });
  }

  useLayoutEffect(() => {
    const list = listRef.current;
    if (scroll.current.owner !== owner) {
      scroll.current = { owner, top: 0 };
      lastRowRef.current = null;
    }
    const previous = previousId.current;
    previousId.current = expandedId;
    if (expandedId) {
      if (relatedFocus === "reset" && lastRowRef.current !== expandedId) lastRowRef.current = null;
      if (list?.firstElementChild) scroll.current.top = list.scrollTop;
    } else if (list) {
      list.scrollTop = scroll.current.top;
    }
    if (!lastRowRef.current) return;

    // 페이드가 끝나면 행이 사라지므로 복귀할 때 현재 목록에서 다시 찾는다.
    let row: HTMLElement | null = null;
    if (list) {
      for (const item of list.querySelectorAll<HTMLElement>(`[${itemAttribute}]`)) {
        if (item.getAttribute(itemAttribute) !== lastRowRef.current) continue;
        row = item.querySelector<HTMLElement>(".side-bar-cluster-row-main") ?? item;
        break;
      }
    }
    const title = row?.querySelector<HTMLElement>(".side-bar-cluster-row-head");
    // 관련 목표로 넘어갔어도 처음 누른 행으로 돌아갈 수 있다. 제목은 같은 목표끼리만 잇는다.
    if (expandedId) {
      if (expandedId === lastRowRef.current) movePanelTitle(title, panelSheetTitle(stageRef.current, false));
    } else {
      if (previous === lastRowRef.current) movePanelTitle(panelSheetTitle(stageRef.current, true), title);
      row?.focus({ preventScroll: true });
      lastRowRef.current = null;
    }
  }, [owner, expandedId, itemAttribute, lastRowRef, relatedFocus]);

  return { owner, expandedId, visible, stageRef, listRef, detailOpen, showList, autoFocusClose: focus.active };
}

const GoalsTabGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <circle cx="8" cy="8" r="5.5" />
    <circle cx="8" cy="8" r="2.3" />
  </svg>
);

const SearchGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="7.2" cy="7.2" r="4.6" />
    <path d="m13.5 13.5-2.6-2.6" />
  </svg>
);

const FilterGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <path d="M2.5 4h11M4.5 8h7M6.5 12h3" />
  </svg>
);

const CloseGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <path d="M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8" />
  </svg>
);

interface ObjectivePanelSearchProps<Filter extends string> {
  readonly state: { readonly searchQuery: string; readonly filter: Filter; readonly filterOpen: boolean };
  readonly options: readonly Filter[];
  readonly filterLabel: (option: Filter) => string;
  readonly summary: (label: string) => string;
  readonly placeholder: string;
  readonly filterAria: string;
  readonly clearLabel: string;
  readonly closeLabel: string;
  readonly closeButtonRef: RefObject<HTMLButtonElement | null>;
  readonly onSearch: (query: string) => void;
  readonly onFilter: (filter: Filter | "all") => void;
  readonly onToggle: () => void;
  readonly onClose: () => void;
  readonly className?: string;
  readonly testId?: string;
}

function ObjectivePanelSearch<Filter extends string>({
  state: { searchQuery, filter, filterOpen }, options, filterLabel, summary,
  placeholder, filterAria, clearLabel, closeLabel, closeButtonRef,
  onSearch, onFilter, onToggle, onClose, className, testId,
  hidden,
}: ObjectivePanelSearchProps<Filter> & { readonly hidden?: boolean }) {
  const active = filter !== "all";
  return (
    <div
      className={`commodore-objective-panel-search-wrap${className ? ` ${className}` : ""}${hidden === undefined ? "" : " panel-fade"}`}
      inert={hidden}
      data-hidden={hidden}
    >
      <div className="commodore-objective-panel-top-row">
        <div className="commodore-objective-panel-search">
          <span className="commodore-objective-panel-search-icon" aria-hidden="true"><SearchGlyph /></span>
          <input
            type="search"
            className="commodore-objective-panel-search-input"
            value={searchQuery}
            onChange={(event) => onSearch(event.target.value)}
            data-testid={testId}
            placeholder={placeholder}
            aria-label={placeholder}
          />
          <button
            type="button"
            className={`commodore-objective-panel-filter-btn${active || filterOpen ? " is-active" : ""}`}
            data-filter-active={active ? filter : undefined}
            aria-label={filterAria}
            aria-pressed={filterOpen || active}
            title={filterAria}
            onClick={onToggle}
          >
            <FilterGlyph />
            {active ? <span className="commodore-objective-panel-filter-dot" aria-hidden="true" /> : null}
          </button>
        </div>
        <ObjectivePanelClose buttonRef={closeButtonRef} label={closeLabel} onClose={onClose} />
      </div>
      {filterOpen ? (
        <div className="commodore-objective-panel-filters" role="group" aria-label={filterAria}>
          {options.map((option) => (
            <button
              key={option}
              type="button"
              className={`commodore-objective-panel-filter-chip${filter === option ? " is-active" : ""}`}
              aria-pressed={filter === option}
              onClick={() => onFilter(option)}
            >
              {filterLabel(option)}
            </button>
          ))}
        </div>
      ) : active ? (
        <div className="commodore-objective-panel-active-filter">
          <button
            type="button"
            className="commodore-objective-panel-active-filter-chip"
            data-active-filter-chip={filter}
            aria-label={`${filterLabel(filter)} · ${clearLabel}`}
            onClick={() => onFilter("all")}
          >
            <span>{summary(filterLabel(filter))}</span>
            <span className="commodore-objective-panel-active-filter-x" aria-hidden="true"><CloseGlyph /></span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ObjectivePanelClose({ buttonRef, label, onClose }: {
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
  readonly label: string;
  readonly onClose: () => void;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className="commodore-objective-panel-close-btn"
      data-objective-panel-close=""
      aria-label={label}
      title={label}
      onClick={onClose}
    >
      <CloseGlyph />
    </button>
  );
}

/** 검색을 남겨 두거나 상세로 덮는다. 목록과 상세의 수명, 입력 차단, 전환은 두 배치가 공유한다. */
export function ObjectivePanelBody<Filter extends string>({
  panel, search, sheet, coverSearch, renderList,
}: {
  readonly panel: ReturnType<typeof useObjectivePanelList>;
  readonly search: ObjectivePanelSearchProps<Filter>;
  readonly sheet: (objectiveId: string) => Omit<CommandBoardCardSheetProps, "objectiveId" | "closing" | "headerAction">;
  readonly coverSearch?: { readonly stageClass: string; readonly listClass: string };
  readonly renderList: () => ReactNode;
}) {
  const { owner, expandedId, visible, stageRef, listRef, detailOpen, showList, autoFocusClose } = panel;
  const detail = expandedId ? sheet(expandedId) : null;
  const listClose = useRef<HTMLButtonElement | null>(null);
  const sheetClose = useRef<HTMLButtonElement | null>(null);
  // 교차하는 동안에는 두 닫기 버튼 중 보이는 쪽만 서랍의 초점 대상이다.
  useLayoutEffect(() => {
    if (coverSearch) search.closeButtonRef.current = detailOpen ? sheetClose.current : listClose.current;
  });
  const header = (
    <ObjectivePanelSearch
      {...search}
      closeButtonRef={coverSearch ? listClose : search.closeButtonRef}
      hidden={coverSearch ? detailOpen : undefined}
    />
  );
  const list = (
    <div
      ref={listRef}
      className={`commodore-objective-panel-list panel-fade${coverSearch ? ` ${coverSearch.listClass}` : ""}`}
      inert={detailOpen}
      data-hidden={detailOpen}
    >
      {showList ? <div className="commodore-objective-panel-list-content">{renderList()}</div> : null}
    </div>
  );
  return (
    <>
      {coverSearch ? null : header}
      <div key={owner} ref={stageRef} className={`commodore-objective-panel-stage${coverSearch ? ` ${coverSearch.stageClass}` : ""}`}>
        {coverSearch ? (
          <>
            {header}
            <div className="commodore-objective-panel-stage">{list}</div>
          </>
        ) : list}
        <PanelFadeSwitch className="commodore-objective-panel-detail">
          {expandedId && detail ? (
            <CommandBoardCardSheet
              {...detail}
              key={expandedId}
              objectiveId={expandedId}
              closing={!visible}
              autoFocusClose={autoFocusClose || detail.autoFocusClose === true}
              headerAction={coverSearch ? (
                <ObjectivePanelClose buttonRef={sheetClose} label={search.closeLabel} onClose={search.onClose} />
              ) : undefined}
            />
          ) : null}
        </PanelFadeSwitch>
      </div>
    </>
  );
}

const ChevronGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m6 4.2 4 3.8-4 3.8" />
  </svg>
);

function isWaitingRow(item: SideBarRowItem): boolean {
  if (item.row.glyph === "done") return false;
  return item.row.glyph === "review" || item.row.personTurnAt !== undefined;
}

export interface ObjectivePanelShellTab {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly tabsAriaLabel?: string;
}

/**
 * 사령관·지휘관·제독 우측 패널의 공용 외곽 셸.
 * 도킹 분할선·임계 감쇠 스프링·드로어 스크림·1024px 사이드바 동반 축소·브라우저 동반 전환·Escape 닫기를 공유한다.
 */
export function ObjectivePanelShell({
  contextKey,
  visible,
  isDrawerViewport,
  dockStageWidth,
  areaWidth,
  language,
  accent,
  panelMode,
  closeButtonRef,
  onCloseDrawer,
  onEscape,
  renderBody,
  tab,
  returnFocusSelector = '[data-edge-chip="goals"]',
  widthKey = OBJECTIVE_PANEL_WIDTH_SPEC.storageKey,
  testId,
}: {
  readonly contextKey: string;
  readonly visible: boolean;
  readonly isDrawerViewport: boolean;
  readonly dockStageWidth: number;
  readonly areaWidth: number;
  readonly language: "en" | "ko";
  readonly accent: CSSProperties | undefined;
  readonly panelMode: "list" | "detail" | "single";
  readonly closeButtonRef: RefObject<HTMLButtonElement | null>;
  readonly onCloseDrawer: () => void;
  readonly onEscape: (event: globalThis.KeyboardEvent) => void;
  readonly renderBody: () => ReactNode;
  readonly tab?: ObjectivePanelShellTab;
  readonly returnFocusSelector?: string;
  /** 사람이 조절한 폭을 기억할 기기 키. 생략하면 사령관 목표 패널과 같은 폭을 쓴다. */
  readonly widthKey?: string;
  readonly testId?: string;
}) {
  const t = getT(language);
  const tabIdBase = useId();
  const activeTabId = tab?.id ?? "goals";
  const goalsTabId = `${tabIdBase}-tab-${activeTabId}`;
  const goalsPanelId = `${tabIdBase}-panel-${activeTabId}`;
  const sideBar = useSideBarState();
  const widthStorage = useOptionalScreenStorage()?.device ?? null;
  const splitRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const columnRef = useRef<HTMLDivElement | null>(null);
  const drawerColumnRef = useRef<HTMLDivElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);

  const responsiveDefaultWidth = responsiveObjectivePanelDefaultWidth(dockStageWidth);
  const widthSpec = useMemo(
    () => ({ ...OBJECTIVE_PANEL_WIDTH_SPEC, storageKey: widthKey, defaultWidthPx: responsiveDefaultWidth }),
    [responsiveDefaultWidth, widthKey],
  );
  const widthSplit = useColumnSplitWidth({
    spec: widthSpec,
    widthStorage,
    containerWidth: dockStageWidth > 0 ? dockStageWidth : undefined,
    active: visible && !isDrawerViewport,
    splitRef,
  });
  const settledSplitWidth = widthSplit.effectiveWidth + OBJECTIVE_PANEL_SPLIT_CHROME_PX;

  const setColumnRef = useCallback((node: HTMLDivElement | null) => {
    columnRef.current = node;
    drawerColumnRef.current = isDrawerViewport ? node : null;
  }, [isDrawerViewport]);

  const [mountedForExit, setMountedForExit] = useState(visible);
  const browserMotionRevealRef = useRef(false);
  const springRef = useRef<PanelSpringRuntime>({
    p: visible ? 1 : 0,
    v: 0,
    target: visible ? 1 : 0,
    from: visible ? 1 : 0,
    speed: 0,
    startMs: 0,
    active: false,
    rafId: 0,
    sidebarSync: null,
    stageEl: null,
  });
  const prevContextRef = useRef({
    contextKey,
    visible,
    isDrawerViewport,
    areaWidth,
  });
  const latestLayoutRef = useRef({
    isDrawerViewport,
    settledSplitWidth,
  });
  latestLayoutRef.current = {
    isDrawerViewport,
    settledSplitWidth,
  };
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  const paintProgress = useCallback((progress: number, active: boolean) => {
    const { isDrawerViewport: drawer, settledSplitWidth: splitWidth } = latestLayoutRef.current;
    const opacity = objectivePanelOpacity(progress);
    const holdClosed = !active && progress <= 0;
    const openingGuard = active && springRef.current.target === 1 && progress < OPENING_POINTER_GUARD_THRESHOLD;
    if (drawer) {
      const columnEl = drawerColumnRef.current;
      const scrimEl = scrimRef.current;
      if (columnEl) {
        columnEl.classList.toggle("is-animating", active || holdClosed);
        if (openingGuard) columnEl.setAttribute("data-opening-guard", "true");
        else columnEl.removeAttribute("data-opening-guard");
        if (active || holdClosed) {
          const drawerWidth = columnEl.offsetWidth;
          columnEl.style.transform = drawerWidth > 0
            ? `translate3d(${(1 - progress) * drawerWidth}px, 0, 0)`
            : `translate3d(${(1 - progress) * 100}%, 0, 0)`;
          columnEl.style.opacity = holdClosed ? "0" : String(opacity);
        } else {
          columnEl.style.transform = "";
          columnEl.style.opacity = "";
        }
      }
      if (scrimEl) {
        scrimEl.classList.toggle("is-animating", active || holdClosed);
        scrimEl.style.opacity = active ? String(progress) : (holdClosed ? "0" : "");
      }
    } else {
      const splitEl = splitRef.current;
      const trackEl = trackRef.current;
      if (splitEl) {
        splitEl.classList.toggle("is-animating", active || holdClosed);
        if (openingGuard) splitEl.setAttribute("data-opening-guard", "true");
        else splitEl.removeAttribute("data-opening-guard");
        splitEl.style.width = active ? `${progress * splitWidth}px` : (holdClosed ? "0px" : "");
      }
      if (trackEl) {
        trackEl.style.opacity = active ? String(opacity) : (holdClosed ? "0" : "");
      }
    }
    const sync = springRef.current.sidebarSync;
    if (sync) {
      if (active) {
        const width = mixScalar(sync.expandedWidth, sync.compactWidth, progress);
        sync.consoleBody.style.setProperty("--objective-panel-sidebar-width", `${width}px`);
        setSideBarMotionWidth(width);
      } else {
        delete sync.consoleBody.dataset.objectivePanelSidebarMotion;
        sync.consoleBody.style.removeProperty("--objective-panel-sidebar-width");
        setSideBarMotionWidth(null);
        springRef.current.sidebarSync = null;
      }
    }
  }, []);

  const clearMotion = useCallback((notifySettled: boolean) => {
    const rt = springRef.current;
    if (rt.rafId !== 0) {
      cancelAnimationFrame(rt.rafId);
      rt.rafId = 0;
    }
    rt.active = false;
    splitRef.current?.removeAttribute("data-opening-guard");
    drawerColumnRef.current?.removeAttribute("data-opening-guard");
    if (rt.sidebarSync) {
      delete rt.sidebarSync.consoleBody.dataset.objectivePanelSidebarMotion;
      rt.sidebarSync.consoleBody.style.removeProperty("--objective-panel-sidebar-width");
      setSideBarMotionWidth(null);
      rt.sidebarSync = null;
    }
    if (rt.stageEl) {
      const stage = rt.stageEl;
      delete stage.dataset.objectivePanelMotion;
      rt.stageEl = null;
      if (notifySettled) {
        stage.dispatchEvent(new CustomEvent(OBJECTIVE_PANEL_SETTLED_EVENT));
      }
    }
  }, []);

  const settleSpring = useCallback((targetValue: number, notifySettled = true) => {
    const rt = springRef.current;
    rt.p = targetValue;
    rt.v = 0;
    rt.target = targetValue;
    rt.from = targetValue;
    rt.speed = 0;
    paintProgress(targetValue, false);
    clearMotion(notifySettled);
    if (targetValue === 0) {
      setMountedForExit(false);
    }
  }, [paintProgress, clearMotion]);

  useLayoutEffect(() => {
    const prev = prevContextRef.current;
    const contextChanged = prev.contextKey !== contextKey;
    const visibleChanged = prev.visible !== visible;
    const modeChanged = prev.isDrawerViewport !== isDrawerViewport;
    const areaResized = prev.areaWidth !== areaWidth && prev.areaWidth > 0 && areaWidth > 0;
    prevContextRef.current = { contextKey, visible, isDrawerViewport, areaWidth };

    const host = isDrawerViewport ? drawerColumnRef.current : splitRef.current;
    const stage = host?.closest<HTMLElement>(".conversation-stage") ?? null;
    const consoleBody = stage?.closest<HTMLElement>(".console-body.is-conversation") ?? null;

    if (contextChanged) {
      settleSpring(visible ? 1 : 0, false);
      setMountedForExit(visible);
      if (host) host.inert = !visible;
      return;
    }

    if (isBrowserPanelMotion() && modeChanged && !isDrawerViewport && visible) {
      // 브라우저 닫힘 전환이 좁은 폭(드로어)에서 넓은 폭(도킹)으로 복귀할 때는
      // 독립 스프링 대신 BrowserColumn 스프링이 0px → 정착 폭까지 한 박자로 펼친다.
      browserMotionRevealRef.current = true;
      springRef.current.p = 1;
      springRef.current.v = 0;
      springRef.current.target = 1;
      springRef.current.from = 1;
      springRef.current.speed = 0;
      springRef.current.active = false;
      setMountedForExit(true);
      if (splitRef.current) {
        splitRef.current.setAttribute("data-browser-motion-reveal", "true");
        splitRef.current.classList.add("is-animating");
        splitRef.current.inert = false;
      }
      return;
    }

    if (modeChanged || areaResized || widthSplit.dragging) {
      if (springRef.current.active || springRef.current.p !== (visible ? 1 : 0)) {
        settleSpring(visible ? 1 : 0, true);
      }
      setMountedForExit(visible);
      if (host) host.inert = !visible;
      return;
    }

    if (!visibleChanged) {
      if (host) host.inert = !visible;
      return;
    }

    if (visible) {
      setMountedForExit(true);
      if (host) host.inert = false;
      // 서랍이 열릴 때 표시 직후(및 정착 뒤에도) 닫기 버튼으로 포커스를 옮긴다.
      if (isDrawerViewport) {
        closeButtonRef.current?.focus({ preventScroll: true });
      }
    } else {
      // 닫힘 시작: inert 부여 전에 패널 내부 포커스를 목표 칩으로 복귀시킨다.
      // 메인 입력창 등 패널 바깥의 초점은 건드리지 않는다.
      const activeEl = typeof document !== "undefined" ? document.activeElement : null;
      const shouldReturnFocus = (host !== null && activeEl !== null && host.contains(activeEl))
        || (isDrawerViewport && (activeEl === null || activeEl === document.body));
      if (shouldReturnFocus) {
        stage?.querySelector<HTMLButtonElement>(returnFocusSelector)?.focus({ preventScroll: true });
      }
      if (host) host.inert = true;
    }

    const target = visible ? 1 : 0;
    const rt = springRef.current;
    if (
      prefersReducedMotion()
      || isViewportResizing()
      || typeof requestAnimationFrame !== "function"
    ) {
      settleSpring(target, true);
      return;
    }

    if (rt.rafId !== 0) {
      cancelAnimationFrame(rt.rafId);
      rt.rafId = 0;
    }

    // 반전 연속성: 현재 위치(p)와 속도(v)를 그대로 승계해 되돌아간다.
    rt.from = rt.p;
    rt.speed = rt.v;
    rt.target = target;
    rt.startMs = performance.now();
    rt.active = true;

    if (stage) {
      rt.stageEl = stage;
      stage.dataset.objectivePanelMotion = "true";
    }

    // 1024px(900 <= W < 1140) 도킹 모드에서 좌측 사이드바 자동 축소를 같은 진행률 p로 동기화한다.
    const shouldSyncSidebar = !isDrawerViewport
      && consoleBody !== null
      && areaWidth >= OBJECTIVE_PANEL_DRAWER_PX
      && areaWidth < OBJECTIVE_PANEL_SIDEBAR_COMPACT_PX
      && !sideBar.viewportCompact
      && !sideBar.manualCompact
      && !isSideBarRailCompact();
    if (shouldSyncSidebar && consoleBody) {
      rt.sidebarSync = {
        consoleBody,
        expandedWidth: sideBar.width,
        compactWidth: sideBar.compactWidth,
      };
      consoleBody.dataset.objectivePanelSidebarMotion = "true";
    } else if (rt.sidebarSync) {
      delete rt.sidebarSync.consoleBody.dataset.objectivePanelSidebarMotion;
      rt.sidebarSync.consoleBody.style.removeProperty("--objective-panel-sidebar-width");
      setSideBarMotionWidth(null);
      rt.sidebarSync = null;
    }

    paintProgress(rt.p, true);

    const step = (now: number) => {
      if (!rt.active) return;
      if (prefersReducedMotion() || isViewportResizing()) {
        settleSpring(rt.target, true);
        return;
      }
      if (rt.sidebarSync && isSideBarRailCompact()) {
        delete rt.sidebarSync.consoleBody.dataset.objectivePanelSidebarMotion;
        rt.sidebarSync.consoleBody.style.removeProperty("--objective-panel-sidebar-width");
        setSideBarMotionWidth(null);
        rt.sidebarSync = null;
      }
      const sample = evaluateCriticallyDampedSpring(
        rt.from,
        rt.speed,
        rt.target,
        Math.max(0, now - rt.startMs) / 1000,
      );
      rt.p = sample.value;
      rt.v = sample.velocity;
      if (sample.settled) {
        settleSpring(rt.target, true);
        return;
      }
      paintProgress(rt.p, true);
      rt.rafId = requestAnimationFrame(step);
    };
    rt.rafId = requestAnimationFrame(step);
  }, [
    contextKey,
    visible,
    isDrawerViewport,
    areaWidth,
    widthSplit.dragging,
    sideBar.viewportCompact,
    sideBar.manualCompact,
    sideBar.width,
    sideBar.compactWidth,
    paintProgress,
    settleSpring,
    closeButtonRef,
    returnFocusSelector,
  ]);

  // 모션 감소 설정 변경·창 리사이즈 시 진행 중 스프링을 즉시 정착시키고, 언마운트 시 전역 모션 속성을 회수한다.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const finishIfActive = () => {
      if (springRef.current.active) {
        settleSpring(springRef.current.target, true);
      }
    };
    const reducedMedia = typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
    reducedMedia?.addEventListener?.("change", finishIfActive);
    window.addEventListener("resize", finishIfActive);
    return () => {
      reducedMedia?.removeEventListener?.("change", finishIfActive);
      window.removeEventListener("resize", finishIfActive);
    };
  }, [settleSpring]);

  useEffect(() => () => {
    clearMotion(false);
  }, [clearMotion]);

  // 도킹·드로어 공통 Escape 닫기(모달·메뉴·리스트박스·다이얼로그·레일/컨텍스트 오버레이·IME 조합과 충돌하지 않을 때만)
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (document.querySelector(ESCAPE_BLOCKING_OVERLAY_SELECTOR)) return;
      const target = event.target instanceof Element ? event.target : null;
      // 패널 위에 뜬 제독 대화창에서 누른 Esc는 그 창의 몫이다. 컴패니언에서는 패널이 대화창 안에 선다.
      const chat = target?.closest(".companion-chat-shell");
      if (chat && !chat.contains(splitRef.current ?? drawerColumnRef.current)) return;
      if (!isDrawerViewport) {
        if (
          target !== null
          && !splitRef.current?.contains(target)
          && (target.closest(EXTERNAL_EDITABLE_SELECTOR) !== null
            || (target instanceof HTMLElement && target.isContentEditable))
        ) {
          return;
        }
      }
      onEscapeRef.current(event);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("keydown", onKeyDown); };
  }, [visible, isDrawerViewport]);

  const contextSwitched = prevContextRef.current.contextKey !== contextKey;
  const shouldRender = contextSwitched ? visible : (visible || mountedForExit);
  if (!shouldRender) return null;

  const browserMotionActive = isBrowserPanelMotion();
  if (!browserMotionActive || isDrawerViewport || !visible || contextSwitched) {
    browserMotionRevealRef.current = false;
  } else if (prevContextRef.current.isDrawerViewport) {
    browserMotionRevealRef.current = true;
  }
  const browserMotionReveal = browserMotionRevealRef.current;
  const isEnteringOrClosing = !contextSwitched && !browserMotionReveal && visible !== prevContextRef.current.visible;
  const instantTransition = prefersReducedMotion() || isViewportResizing() || widthSplit.dragging || typeof requestAnimationFrame !== "function";
  const renderAnimating = !contextSwitched && (springRef.current.active || (isEnteringOrClosing && !instantTransition));
  const renderP = contextSwitched
    ? (visible ? 1 : 0)
    : (renderAnimating ? springRef.current.p : (visible ? 1 : 0));
  const closing = !visible;

  const holdClosedRender = closing && !renderAnimating && renderP <= 0;
  const lockMotionRender = renderAnimating || holdClosedRender || browserMotionReveal;
  const openingGuardRender = visible && renderAnimating && renderP < OPENING_POINTER_GUARD_THRESHOLD;

  const drawerStyle: CSSProperties | undefined = isDrawerViewport && lockMotionRender
    ? {
      transform: drawerColumnRef.current && drawerColumnRef.current.offsetWidth > 0
        ? `translate3d(${(1 - renderP) * drawerColumnRef.current.offsetWidth}px, 0, 0)`
        : `translate3d(${(1 - renderP) * 100}%, 0, 0)`,
      opacity: holdClosedRender ? 0 : objectivePanelOpacity(renderP),
    }
    : undefined;
  const columnStyle: CSSProperties | undefined = isDrawerViewport
    ? (accent || drawerStyle ? { ...accent, ...drawerStyle } : undefined)
    : { ...accent, width: `${widthSplit.effectiveWidth}px` };

  const panelElement = (
    <div
      ref={setColumnRef}
      className={`commodore-objective-panel-column${isDrawerViewport ? " is-drawer" : ""}${isDrawerViewport && lockMotionRender ? " is-animating" : ""}`}
      style={columnStyle}
      data-objective-panel-column=""
      data-drawer={isDrawerViewport ? "true" : undefined}
      data-closing={isDrawerViewport && closing ? "true" : undefined}
      data-opening-guard={isDrawerViewport && openingGuardRender ? "true" : undefined}
      aria-hidden={isDrawerViewport && closing ? "true" : undefined}
    >
      <div className="commodore-objective-panel-shell-head">
        <div
          className="commodore-objective-panel-tabs"
          role="tablist"
          aria-label={tab?.tabsAriaLabel ?? t("commodore.panel.tabsAria")}
        >
          <button
            type="button"
            role="tab"
            id={goalsTabId}
            aria-controls={goalsPanelId}
            aria-selected="true"
            tabIndex={0}
            className="commodore-objective-panel-tab"
            data-objective-panel-tab={activeTabId}
          >
            <span className="commodore-objective-panel-tab-icon" aria-hidden="true">
              {tab ? tab.icon : <GoalsTabGlyph />}
            </span>
            <span className="commodore-objective-panel-tab-label">
              {tab ? tab.label : t("commodore.panel.tabGoals")}
            </span>
          </button>
        </div>
        <div
          className="commodore-objective-panel-top-divider"
          role="separator"
          aria-orientation="horizontal"
        />
      </div>
      <aside
        id={goalsPanelId}
        role="tabpanel"
        aria-labelledby={goalsTabId}
        className={`commodore-objective-panel workspace-avatar-panel${isDrawerViewport ? " is-drawer" : ""}`}
        data-objective-panel=""
        data-testid={testId}
        data-drawer={isDrawerViewport ? "true" : undefined}
        data-panel-mode={panelMode}
      >
        {renderBody()}
      </aside>
    </div>
  );

  const splitStyle: CSSProperties | undefined = browserMotionReveal
    ? undefined
    : renderAnimating
      ? { width: `${renderP * settledSplitWidth}px` }
      : holdClosedRender
        ? { width: "0px" }
        : undefined;
  const trackStyle: CSSProperties = {
    width: `${settledSplitWidth}px`,
    ...(browserMotionReveal
      ? {}
      : renderAnimating
        ? { opacity: objectivePanelOpacity(renderP) }
        : holdClosedRender
          ? { opacity: 0 }
          : {}),
  };
  const scrimStyle: CSSProperties | undefined = renderAnimating
    ? { opacity: renderP }
    : holdClosedRender
      ? { opacity: 0 }
      : undefined;

  return (
    <>
      {isDrawerViewport ? (
        <>
          <div
            ref={scrimRef}
            className={`commodore-objective-panel-scrim${lockMotionRender ? " is-animating" : ""}`}
            style={scrimStyle}
            data-closing={closing ? "true" : undefined}
            aria-hidden="true"
            onMouseDown={(event) => { event.preventDefault(); }}
            onClick={onCloseDrawer}
          />
          {panelElement}
        </>
      ) : (
        <div
          ref={splitRef}
          className={`commodore-objective-panel-split${widthSplit.dragging ? " is-resizing" : ""}${lockMotionRender ? " is-animating" : ""}`}
          style={splitStyle}
          data-objective-panel-split=""
          data-browser-motion-reveal={browserMotionReveal ? "true" : undefined}
          data-closing={closing ? "true" : undefined}
          data-opening-guard={openingGuardRender ? "true" : undefined}
          aria-hidden={closing ? "true" : undefined}
        >
          <div
            ref={trackRef}
            className="commodore-objective-panel-split-track"
            style={trackStyle}
          >
            <ColumnSplitDivider
              label={t("commodore.panel.resizeDivider")}
              split={widthSplit}
              className="commodore-objective-panel-split-divider"
            />
            {panelElement}
          </div>
        </div>
      )}
    </>
  );
}

/**
 * 지휘관 세션 채팅 우측의 단일 목표 상세 패널.
 * 사령관 우측 패널의 외곽 레이아웃과 공용 목표 상세 UI를 재사용하되 목록·검색·뒤로가기 없이
 * 해당 지휘관의 목표 상세만 원페이지로 보여주고, 도킹 모드에서는 기본 펼침 상태를 유지한다.
 */
export function CommanderObjectivePanel({
  objectiveId,
  commodoreId,
  language,
}: {
  readonly objectiveId: string;
  readonly commodoreId: string | null;
  readonly language: "en" | "ko";
}) {
  const t = getT(language);
  const { isDrawer: isDrawerViewport, dockStageWidth, areaWidth } = useObjectivePanelDrawerMode();
  const panelState = useCommanderObjectivePanelState();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const readLive = useCallback(() => findAnyObjective(objectiveId), [objectiveId]);
  const liveObjective = useSyncExternalStore(subscribeObjectiveOrFinished, readLive, readLive);
  const resolvedCommodoreId = liveObjective?.commodoreId ?? commodoreId;
  const accent = useAvatarAccent(objectiveRecordAvatarKey(objectiveId));
  const visible = isCommanderObjectivePanelVisible(isDrawerViewport);
  const focus = panelState.detailFocus?.objectiveId === objectiveId ? panelState.detailFocus : undefined;

  useEffect(() => {
    if (!visible || !resolvedCommodoreId || !liveObjective?.done) return;
    const doneAt = Math.max(liveObjective.done.at, liveObjective.boardUpdatedAt ?? 0);
    if (doneAt > 0) {
      markObjectiveRead(resolvedCommodoreId, objectiveId, doneAt);
    }
  }, [visible, resolvedCommodoreId, objectiveId, liveObjective?.done, liveObjective?.boardUpdatedAt]);

  const handleClosePanel = useCallback(() => {
    if (consumeObjectiveDetailReturn(objectiveId)) return;
    if (isDrawerViewport) closeCommanderObjectivePanelDrawer();
    else setCommanderObjectivePanelOpen(false, false);
  }, [isDrawerViewport, objectiveId]);

  const handleCloseDrawer = useCallback(() => {
    closeCommanderObjectivePanelDrawer();
    consumeObjectiveDetailReturn(objectiveId);
  }, [objectiveId]);

  const handleOpenCommodore = useCallback(() => {
    if (!resolvedCommodoreId) return;
    clearObjectiveDetailReturn();
    if (isDrawerViewport) closeCommanderObjectivePanelDrawer();
    openCommodoreConversation(resolvedCommodoreId);
  }, [resolvedCommodoreId, isDrawerViewport]);

  const handleEscape = useCallback((event: globalThis.KeyboardEvent) => {
    event.preventDefault();
    if (consumeObjectiveDetailReturn(objectiveId)) {
      event.stopPropagation();
      return;
    }
    if (isDrawerViewport) {
      event.stopPropagation();
      closeCommanderObjectivePanelDrawer();
    } else {
      setCommanderObjectivePanelOpen(false, false);
    }
  }, [isDrawerViewport, objectiveId]);

  useEffect(() => {
    if (!visible || !focus?.autoFocus || focus.decisionTarget) return;
    const frame = requestAnimationFrame(() => {
      closeButtonRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [visible, focus?.autoFocus, focus?.decisionTarget, focus?.nonce]);

  return (
    <ObjectivePanelShell
      contextKey={objectiveId}
      visible={visible}
      isDrawerViewport={isDrawerViewport}
      dockStageWidth={dockStageWidth}
      areaWidth={areaWidth}
      language={language}
      accent={accent ?? undefined}
      panelMode="single"
      closeButtonRef={closeButtonRef}
      onCloseDrawer={handleCloseDrawer}
      onEscape={handleEscape}
      renderBody={() => (
        <CommandBoardCardSheet
          key={objectiveId}
          objectiveId={objectiveId}
          closing={!visible}
          language={language}
          hideBack
          resolveTimeline
          focusMissionId={focus?.missionId}
          section={focus?.section}
          decisionTarget={focus?.decisionTarget}
          focusNonce={focus?.nonce}
          autoFocusClose={focus?.autoFocus === true}
          onClose={handleClosePanel}
          onOpenObjective={null}
          onOpenCommodore={resolvedCommodoreId ? handleOpenCommodore : undefined}
          headerAction={(
            <ObjectivePanelClose buttonRef={closeButtonRef} label={t("commodore.panel.closeToggle")} onClose={handleClosePanel} />
          )}
        />
      )}
    />
  );
}

/** 목록과 상세를 한 패널에서 전환한다. 검색과 목록 스크롤은 상세를 보는 동안에도 그대로 둔다. */
export function CommodoreObjectivePanel({
  commodoreId,
  language,
}: {
  readonly commodoreId: string;
  readonly theaterId: string | null;
  readonly language: "en" | "ko";
}) {
  const t = getT(language);
  const host = useContext(CommodorePanelHostContext);
  const stage = useObjectivePanelDrawerMode();
  const { isDrawer: isDrawerViewport, dockStageWidth, areaWidth } = host ?? stage;
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const { view, entries, live, hasMore, transcriptLoaded, clearedAt } = useCommodore(commodoreId);
  const board = useObjectiveTheater(commodoreId);
  const name = useCommodoreName(commodoreId, t);
  const accent = useAvatarAccent(commodoreAvatarKey(commodoreId));
  const panelState = useObjectivePanelState(commodoreId);
  const panelUi = useObjectivePanelUiState();
  const { filter, sectionCollapsed } = panelUi;
  const { searchQuery: query, searchSectionOverrides } = panelState;
  const { sorted } = useCommanderRows(commodoreId, null);
  const index = useCommodoreObjectiveIndex(commodoreId);
  const sectionIdBase = useId();

  const allGoals = useMemo(
    () => board.objectives.filter((objective) => objective.removed === null),
    [board.objectives],
  );
  const hasActiveSession = hasActiveCommanderSession(allGoals);
  useEffect(() => {
    if (board.loaded && !host) {
      latchInitialObjectivePanelDockedOpen(hasActiveSession);
    }
  }, [board.loaded, hasActiveSession, host]);
  const visible = host ? host.open : isObjectivePanelVisible(commodoreId, hasActiveSession, isDrawerViewport);

  const consultationCutoff = commodoreConsultationCutoff(view, clearedAt, { entries, hasMore, transcriptLoaded });
  const split = useMemo(
    () => projectCommodoreObjectiveSplit({
      t,
      commodoreId,
      entries,
      live,
      objectives: allGoals,
      asks: view?.state.asks,
      finished: index.finished,
      archived: index.archived,
      name,
      clearedAt: consultationCutoff,
    }),
    [t, commodoreId, entries, live, allGoals, view?.state.asks, index.finished, index.archived, name, consultationCutoff],
  );

  const closePanel = useCallback(() => {
    if (host) host.setOpen(false);
    else if (isDrawerViewport) closeObjectivePanelDrawer(commodoreId);
    else setObjectivePanelOpen(commodoreId, false, false);
  }, [commodoreId, host, isDrawerViewport]);
  const uncoverChat = useCallback(() => { if (isDrawerViewport) closePanel(); }, [closePanel, isDrawerViewport]);

  const lastRowRef = useRef<string | null>(null);
  const handleEscape = useCallback((event: globalThis.KeyboardEvent) => {
    event.preventDefault();
    if (panelState.expandedObjectiveId) {
      const closingId = panelState.expandedObjectiveId;
      setExpandedObjective(commodoreId, null);
      if (consumeObjectiveDetailReturn(closingId)) {
        lastRowRef.current = null;
        event.stopPropagation();
      }
    } else {
      if (isDrawerViewport) event.stopPropagation();
      closePanel();
    }
  }, [panelState.expandedObjectiveId, closePanel, commodoreId, isDrawerViewport]);

  const { open, active, fresh, completed } = useMemo(() => groupObjectiveCardRows(sorted), [sorted]);
  const totalCount = open.length + completed.length;
  const searchActive = query.trim().length > 0;

  const matchesFilter = useCallback((item: SideBarRowItem): boolean => {
    const trimmed = query.trim().toLowerCase();
    if (trimmed && !item.layout.cluster.title.toLowerCase().includes(trimmed)) {
      return false;
    }
    if (filter === "all") return true;
    if (filter === "waiting") return isWaitingRow(item);
    const isDone = item.row.glyph === "done";
    return !isDone && (item.row.glyph !== "fresh" || item.row.personTurnAt !== undefined);
  }, [query, filter]);

  const visibleActive = useMemo(() => active.filter(matchesFilter), [active, matchesFilter]);
  const visibleFresh = useMemo(() => fresh.filter(matchesFilter), [fresh, matchesFilter]);
  const visibleCompleted = useMemo(() => completed.filter(matchesFilter), [completed, matchesFilter]);
  const visibleCount = visibleActive.length + visibleFresh.length + visibleCompleted.length;

  const notStartedOpen = searchActive
    ? !(searchSectionOverrides["not-started"] ?? false)
    : !sectionCollapsed["not-started"];
  const completedOpen = searchActive
    ? !(searchSectionOverrides.completed ?? false)
    : !sectionCollapsed.completed;
  const isSectionOpen = (section: PanelSectionKey): boolean => (
    section === "not-started" ? notStartedOpen : completedOpen
  );

  const expandedId = panelState.expandedObjectiveId;
  const expandedTimeline = expandedId ? split.byObjective.get(expandedId) : undefined;
  const readExpandedObjective = useCallback(
    () => (expandedId ? findAnyObjective(expandedId) : null),
    [expandedId],
  );
  const expandedObjective = useSyncExternalStore(
    subscribeObjectiveOrFinished,
    readExpandedObjective,
    readExpandedObjective,
  );
  useEffect(() => {
    if (!visible || !expandedId) return;
    const timelineAt = expandedTimeline?.latestActivityAt ?? 0;
    const doneAt = expandedObjective?.done
      ? Math.max(expandedObjective.done.at, expandedObjective.boardUpdatedAt ?? 0)
      : 0;
    const readAt = Math.max(timelineAt, doneAt);
    if (readAt <= 0) return;
    const watermark = panelState.readWatermarks.get(expandedId) ?? 0;
    if (readAt > watermark) {
      markObjectiveRead(commodoreId, expandedId, readAt);
    }
  }, [visible, commodoreId, expandedId, expandedTimeline, expandedObjective, panelState.readWatermarks]);

  const handleToggleSection = useCallback((section: PanelSectionKey) => {
    if (searchActive) {
      toggleObjectivePanelSearchSectionOverride(commodoreId, section);
      return;
    }
    toggleObjectivePanelSectionCollapsed(section);
  }, [commodoreId, searchActive]);

  const handleOpenObjective = useCallback((objectiveId: string) => {
    clearObjectiveDetailReturn();
    uncoverChat();
    if (host) host.openObjective(objectiveId);
    else openCommanderConversation(commodoreId, objectiveId);
  }, [commodoreId, host, uncoverChat]);

  const handleClosePanel = useCallback(() => {
    const closingId = panelState.expandedObjectiveId;
    if (closingId && consumeObjectiveDetailReturn(closingId)) {
      lastRowRef.current = null;
      setExpandedObjective(commodoreId, null);
      return;
    }
    closePanel();
  }, [closePanel, commodoreId, panelState.expandedObjectiveId]);

  const handleCloseDrawer = useCallback(() => {
    const closingId = panelState.expandedObjectiveId;
    closePanel();
    if (closingId && consumeObjectiveDetailReturn(closingId)) {
      lastRowRef.current = null;
      setExpandedObjective(commodoreId, null);
    }
  }, [closePanel, commodoreId, panelState.expandedObjectiveId]);

  const hasAnyRows = totalCount > 0;
  const errands = view?.state.errands ?? [];
  // 상세 진입 페이드가 끝난 뒤에는 inert 목록 본문과 아바타 마운트를 내려 반복 렌더를 줄이고,
  // 목록 복귀 시에는 같은 커밋에서 즉시 마운트해 최신 상태·스크롤·포커스를 복원한다.
  const panel = useObjectivePanelList(
    commodoreId, expandedId, visible, lastRowRef, "data-objective-panel-item",
  );

  const renderObjectiveItem = (item: SideBarRowItem) => {
    const objectiveId = commanderObjectiveId(item.layout.cluster);
    const key = objectiveId ?? item.layout.cluster.id;
    const timeline = objectiveId ? split.byObjective.get(objectiveId) : undefined;
    const isDone = item.row.glyph === "done";
    const watermark = objectiveId ? (panelState.readWatermarks.get(objectiveId) ?? 0) : 0;
    const unread = hasObjectiveUnread(timeline, watermark, isDone);
    const trailingMark = (
      <span className="commodore-objective-panel-row-trail">
        <span className="commodore-objective-panel-unread-slot" aria-hidden={!unread || undefined}>
          {unread ? (
            <span
              className="commodore-objective-panel-unread-dot"
              title={t("commodore.panel.unreadUpdateAria")}
              aria-label={t("commodore.panel.unreadUpdateAria")}
            />
          ) : null}
        </span>
        {objectiveId !== null ? (
          <span
            className="commodore-objective-panel-chevron"
            aria-hidden="true"
          >
            <ChevronGlyph />
          </span>
        ) : null}
      </span>
    );

    return (
      <div
        key={key}
        className={[
          "commodore-objective-panel-item",
          unread ? "is-unread" : "",
        ].filter(Boolean).join(" ")}
        data-objective-panel-item={objectiveId ?? undefined}
      >
        <ol className="commodore-objective-panel-row-list side-bar-group-chips">
          <SideBarClusterRow
            item={item}
            selected={false}
            compactObjective={objectiveId !== null}
            trailing={trailingMark}
            onFocus={(id) => {
              lastRowRef.current = id;
              setExpandedObjective(commodoreId, id);
            }}
            onContextMenu={(row, anchor, returnFocus, focusFirst) => openCommanderRowMenu({ item: row, anchor, returnFocus, focusFirst })}
          />
        </ol>
      </div>
    );
  };

  const hasVisibleRows = visibleCount > 0;
  const filterLabel = (option: PanelFilter) => (
    option === "all"
      ? t("commodore.panel.filterAll")
      : option === "active"
        ? t("commodore.panel.filterActive")
        : t("commodore.panel.filterWaiting")
  );

  return (
    <ObjectivePanelShell
      contextKey={commodoreId}
      visible={visible}
      isDrawerViewport={isDrawerViewport}
      dockStageWidth={dockStageWidth}
      areaWidth={areaWidth}
      language={language}
      accent={accent ?? undefined}
      panelMode={panel.detailOpen ? "detail" : "list"}
      closeButtonRef={closeButtonRef}
      onCloseDrawer={handleCloseDrawer}
      onEscape={handleEscape}
      widthKey={host?.widthKey}
      renderBody={() => (
        <ObjectivePanelBody
          panel={panel}
          search={{
            state: { ...panelUi, searchQuery: query },
            options: ["all", "active", "waiting"],
            filterLabel,
            summary: (label) => t("commodore.panel.activeFilterSummary", { filter: label, shown: visibleCount, total: totalCount }),
            placeholder: t("commodore.panel.searchPlaceholder"),
            filterAria: t("commodore.panel.filterAria"),
            clearLabel: t("commodore.panel.clearFilter"),
            closeLabel: t("commodore.panel.closeToggle"),
            closeButtonRef,
            onSearch: (value) => setObjectivePanelSearchQuery(commodoreId, value),
            onFilter: setObjectivePanelFilter,
            onToggle: toggleObjectivePanelFilterOpen,
            onClose: handleClosePanel,
          }}
          sheet={(expandedId) => ({
            language,
            timeline: expandedTimeline,
            focusMissionId: panelState.detailFocus?.missionId,
            section: panelState.detailFocus?.section,
            decisionTarget: panelState.detailFocus?.decisionTarget,
            focusNonce: panelState.detailFocus?.nonce,
            autoFocusClose: panelState.detailFocus?.autoFocus,
            onClose: () => {
              setExpandedObjective(commodoreId, null);
              if (consumeObjectiveDetailReturn(expandedId)) {
                lastRowRef.current = null;
              }
            },
            onOpenCommodore: () => {
              clearObjectiveDetailReturn();
              uncoverChat();
            },
            onOpenObjective: () => handleOpenObjective(expandedId),
          })}
          renderList={() => (
            <>
              <button
                type="button"
                className="commodore-edge-board-link"
                onClick={() => {
                  uncoverChat();
                  if (host?.openFlow) host.openFlow(query);
                  else openCommandBoard({ commodoreId, searchQuery: query });
                }}
              >
                <span className="commodore-edge-board-link-main">
                  <CommandBoardGlyph />
                  <span>{t("commodore.panel.openFlow", { name })}</span>
                </span>
                <span className="commodore-edge-board-link-meta" aria-hidden="true">→</span>
              </button>
              {!hasAnyRows ? (
                <p className="commodore-objective-panel-empty">{t("commodore.panel.emptyList")}</p>
              ) : !hasVisibleRows ? (
                <p className="commodore-objective-panel-empty">{t("commodore.panel.emptyFiltered")}</p>
              ) : (
                <>
                  {visibleActive.map(renderObjectiveItem)}
                  {visibleFresh.length > 0 ? (
                    <ObjectiveStatusSection
                      key="not-started"
                      section="not-started"
                      idBase={sectionIdBase}
                      label={t("commodore.panel.notStartedSection", { n: visibleFresh.length })}
                      open={isSectionOpen("not-started")}
                      onToggle={() => handleToggleSection("not-started")}
                    >
                      {visibleFresh.map(renderObjectiveItem)}
                    </ObjectiveStatusSection>
                  ) : null}
                  {visibleCompleted.length > 0 ? (
                    <ObjectiveStatusSection
                      key="completed"
                      section="completed"
                      idBase={sectionIdBase}
                      label={t("commodore.panel.completedSection", { n: visibleCompleted.length })}
                      open={isSectionOpen("completed")}
                      onToggle={() => handleToggleSection("completed")}
                    >
                      {visibleCompleted.map(renderObjectiveItem)}
                    </ObjectiveStatusSection>
                  ) : null}
                </>
              )}
              {errands.length > 0 ? (
                <section className="commodore-objective-panel-errands" aria-label={t("commodore.panel.errands")}>
                  <h3 className="commodore-objective-panel-errands-title">{t("commodore.panel.errands")}</h3>
                  <ul>
                    {errands.map((errand) => {
                      const line = (
                        <>
                          <span className="commodore-objective-panel-errand-title">{errand.title}</span>
                          <span className="commodore-objective-panel-errand-next">{errand.next}</span>
                        </>
                      );
                      const full = `${errand.title}\n${errand.next}`;
                      return (
                        <li key={errand.id}>
                          {errand.link
                            ? <a className="commodore-objective-panel-errand" href={errand.link} target="_blank" rel="noopener noreferrer" title={full}>{line}<span className="commodore-objective-panel-errand-link" aria-hidden="true">↗</span></a>
                            : <div className="commodore-objective-panel-errand" title={full}>{line}</div>}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ) : null}
            </>
          )}
        />
      )}
    />
  );
}
