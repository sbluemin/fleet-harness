import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { CONVERSATION_REFERENCE_MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { ColumnSplitDivider, useColumnSplitWidth } from "../../../core/client/src/chrome/pane/column-split-divider.js";
import { useViewMode } from "../../../core/client/src/integration/view-mode-store.js";
import { useOptionalScreenStorage } from "../../../core/client/src/runtime/screen-context.js";
import { useAvatarAccent } from "../../workspace/client/avatar-accent.js";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { ChatReferenceContext } from "../../execution/client/agent/chat/chat-reference.js";
import { DispatchFlowBlock } from "../../execution/client/agent/chat/group/dispatch-flow.js";
import { buildDispatchTimeline, type DispatchFlowGroup } from "../../execution/client/agent/chat/group/dispatch-flow-model.js";
import type { BoardActionRecordRequest } from "../../execution/client/agent/chat/group/group-conversation.js";
import { ConversationCommodoreContext, SpeakerMark, SpeakerName } from "../../execution/client/agent/chat/group/speaker-mark.js";
import { OpenUIPluginBoundary } from "../../execution/client/agent/openui-boundary.js";
import { StreamedMarkdown } from "../../execution/client/agent/streamed-markdown.js";
import type { ConversationSpeaker } from "../../execution/shared/conversation/types.js";
import type { CommodoreBoardObjective } from "../../objectives/shared/commodore-board-client.js";
import { openCommanderConversation } from "../../workspace/client/commander-tab/commander-navigation.js";
import { useCommanderRows } from "../../workspace/client/commander-tab/commander-rows.js";
import { groupObjectiveCardRows } from "../../workspace/client/commander-tab/commander-sort.js";
import { commanderObjectiveId } from "../../workspace/client/objective-clusters.js";
import { openCommanderRowMenu } from "../../workspace/client/sidebar/commander-row-menu-store.js";
import {
  isSideBarRailCompact,
  setSideBarMotionWidth,
  useSideBarState,
} from "../../workspace/client/sidebar/objective-records-side-bar-store.js";
import { SideBarClusterRow, type SideBarRowItem } from "../../workspace/client/sidebar/side-bar-cluster-row.js";
import { renderObjectiveAvatar, useObjectiveTheater } from "./board.js";
import { CommodoreAvatar } from "./commodore-avatar.js";
import { actionFailureWord, commodoreConsultationCutoff } from "./commodore-chat.js";
import { openCommodoreConversation, revealCommodoreTurn } from "./commodore-conversation-nav.js";
import { fillCommodoreComposerDraft } from "./commodore-inbox-section.js";
import {
  evaluateCriticallyDampedSpring,
  mixScalar,
  objectivePanelOpacity,
} from "./commodore-objective-panel-spring.js";
import {
  closeObjectivePanelDrawer,
  hasActiveCommanderSession,
  isObjectivePanelVisible,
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
  setExpandedObjective,
  setObjectivePanelOpen,
  useObjectivePanelDrawerMode,
  useObjectivePanelState,
} from "./commodore-objective-panel-store.js";
import {
  hasObjectiveUnread,
  projectCommodoreObjectiveSplit,
  type ObjectivePanelTimeline,
  type ObjectivePanelTimelineItem,
} from "./commodore-objective-timeline.js";
import { openReferencedObjective, useCommodoreObjectiveIndex, useCommodoreReferenceHost } from "./commodore-reference-input.js";
import { messageCommodore, useCommodore, useCommodoreName } from "./commodore-state.js";
import { getT } from "./i18n/index.js";
import { useCommodoreOpenUIPort } from "./openui-ports.js";
import "./commodore-objective-panel.css";

type PanelFilter = "all" | "active" | "waiting";
type PanelSectionKey = "not-started" | "completed";
type SectionCollapsedMap = Readonly<Partial<Record<PanelSectionKey, boolean>>>;

export {
  OBJECTIVE_PANEL_DOCK_MIN_STAGE_PX,
  OBJECTIVE_PANEL_LEADING_MIN_WIDTH_PX,
  OBJECTIVE_PANEL_MAX_WIDTH_PX,
  OBJECTIVE_PANEL_MIN_WIDTH_PX,
  OBJECTIVE_PANEL_SPLIT_CHROME_PX,
  OBJECTIVE_PANEL_WIDTH_SPEC,
};

const ACCORDION_CLOSE_MS = 220;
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

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function isViewportResizing(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.viewportResizing === "true";
}

const TIME_FORMATS = {
  en: new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" }),
  ko: new Intl.DateTimeFormat("ko", { hour: "numeric", minute: "2-digit" }),
};

function formatPanelTime(at: number, language: "en" | "ko"): string {
  return TIME_FORMATS[language].format(new Date(at));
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

const SendGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 12.5V3.5M4.2 7.2 8 3.4l3.8 3.8" />
  </svg>
);

const CloseGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <path d="M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8" />
  </svg>
);

const ChevronGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m6 4.2 4 3.8-4 3.8" />
  </svg>
);

const SectionChevronGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4.2 6.2 8 10l3.8-3.8" />
  </svg>
);

const OpenExternalGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 4h6v6M12 4 4.5 11.5" />
  </svg>
);

const JumpDownGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 3.5v9M4.4 9 8 12.6 11.6 9" />
  </svg>
);

function isWaitingRow(item: SideBarRowItem): boolean {
  if (item.row.glyph === "done") return false;
  return item.row.glyph === "review" || item.row.personTurnAt !== undefined;
}

type RenderedTimelineEntry =
  | { readonly kind: "item"; readonly item: ObjectivePanelTimelineItem }
  | { readonly kind: "flow"; readonly group: DispatchFlowGroup; readonly at: number };

function mergeTimelineWithFlows(
  items: readonly ObjectivePanelTimelineItem[],
  flows: readonly DispatchFlowGroup[],
): readonly RenderedTimelineEntry[] {
  if (flows.length === 0) return items.map((item) => ({ kind: "item", item }));
  const sortedFlows = [...flows]
    .map((group) => ({ kind: "flow" as const, group, at: group.endedAt ?? group.startedAt ?? 0 }))
    .sort((a, b) => a.at - b.at);
  const out: RenderedTimelineEntry[] = [];
  let nextFlow = 0;
  for (const item of items) {
    while (nextFlow < sortedFlows.length && sortedFlows[nextFlow]!.at < item.at) {
      out.push(sortedFlows[nextFlow++]!);
    }
    out.push({ kind: "item", item });
  }
  while (nextFlow < sortedFlows.length) {
    out.push(sortedFlows[nextFlow++]!);
  }
  return out;
}

/**
 * 사령관 대화 오른쪽 목표 패널.
 * - 기존 둥근 목표 패널 카드의 원래 위치(`y=52`)·높이를 그대로 유지한 채, 그 위 Console Shell 상단 영역(`0..52px`)에 둥근 단일 ‘목표’ 탭(`role="tablist"`)과 전체 폭 가로 구분선(`role="separator"`)을 배치한다.
 * - 카드 내부에는 검색·필터·닫기 바와 좌측 사이드바의 `SideBarClusterRow(compactObjective)` 목록을 그대로 유지한다.
 * - 행 클릭 시 인라인 아코디언으로 펼쳐 시각 구분선·지휘관↔사령관 자문 대화(OpenUI 지원)·`DispatchFlowBlock`·메인 언급 참조·인라인 입력창을 표시한다.
 * - 하단 인라인 입력창은 해당 목표를 언급한 메시지로 메인 채팅에 전달한다(사령관 응답은 메인 채팅에만 노출).
 * - `<900px`이거나 사이드 작업대·사이드바 등으로 대화 스테이지가 도킹 최소 폭(`828px`)보다 좁아지면 어두운 스크림과 함께 우측 슬라이드 드로어로 전환되며 바깥 클릭·Escape로 닫힌다.
 */
export function CommodoreObjectivePanel({
  commodoreId,
  theaterId,
  language,
}: {
  readonly commodoreId: string;
  readonly theaterId: string | null;
  readonly language: "en" | "ko";
}) {
  const t = getT(language);
  const tabIdBase = useId();
  const goalsTabId = `${tabIdBase}-tab-goals`;
  const goalsPanelId = `${tabIdBase}-panel-goals`;
  const desktop = useViewMode().effective !== "mobile";
  const { isDrawer: isDrawerViewport, dockStageWidth, areaWidth } = useObjectivePanelDrawerMode();
  const sideBar = useSideBarState();
  const widthStorage = useOptionalScreenStorage()?.device ?? null;
  const splitRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const drawerColumnRef = useRef<HTMLDivElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const { view, entries, live, hasMore, transcriptLoaded, clearedAt } = useCommodore(commodoreId);
  const board = useObjectiveTheater(commodoreId);
  const name = useCommodoreName(commodoreId, t);
  const accent = useAvatarAccent(commodoreAvatarKey(commodoreId));
  const panelState = useObjectivePanelState(commodoreId);
  const { sorted } = useCommanderRows(commodoreId, null);
  const index = useCommodoreObjectiveIndex(commodoreId);
  const references = useCommodoreReferenceHost(t, commodoreId);
  const openUIOpen = useCommodoreOpenUIPort(commodoreId, undefined, openCommodoreConversation);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<PanelFilter>("all");
  const [filterOpen, setFilterOpen] = useState(false);
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [sendError, setSendError] = useState<Readonly<Record<string, string>>>({});
  const [collapsedByCommodore, setCollapsedByCommodore] = useState<Readonly<Record<string, SectionCollapsedMap>>>({});
  const [searchSectionOverrides, setSearchSectionOverrides] = useState<SectionCollapsedMap>({});
  const sectionIdBase = useId();

  useEffect(() => {
    setQuery("");
    setFilter("all");
    setFilterOpen(false);
    setSendError({});
    setSearchSectionOverrides({});
  }, [commodoreId]);

  const allGoals = useMemo(
    () => board.objectives.filter((objective) => objective.removed === null),
    [board.objectives],
  );
  const goalById = useMemo(
    () => new Map(allGoals.map((goal) => [goal.id, goal] as const)),
    [allGoals],
  );
  const hasActiveSession = hasActiveCommanderSession(allGoals);
  const visible = desktop && isObjectivePanelVisible(commodoreId, hasActiveSession, isDrawerViewport);
  const responsiveDefaultWidth = responsiveObjectivePanelDefaultWidth(dockStageWidth);
  const widthSpec = useMemo(
    () => (responsiveDefaultWidth === OBJECTIVE_PANEL_WIDTH_SPEC.defaultWidthPx
      ? OBJECTIVE_PANEL_WIDTH_SPEC
      : { ...OBJECTIVE_PANEL_WIDTH_SPEC, defaultWidthPx: responsiveDefaultWidth }),
    [responsiveDefaultWidth],
  );
  const widthSplit = useColumnSplitWidth({
    spec: widthSpec,
    widthStorage,
    containerWidth: dockStageWidth > 0 ? dockStageWidth : undefined,
    active: visible && !isDrawerViewport,
    splitRef,
  });
  const settledSplitWidth = widthSplit.effectiveWidth + OBJECTIVE_PANEL_SPLIT_CHROME_PX;

  const [mountedForExit, setMountedForExit] = useState(visible);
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
    commodoreId,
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
    const commodoreChanged = prev.commodoreId !== commodoreId;
    const visibleChanged = prev.visible !== visible;
    const modeChanged = prev.isDrawerViewport !== isDrawerViewport;
    const areaResized = prev.areaWidth !== areaWidth && prev.areaWidth > 0 && areaWidth > 0;
    prevContextRef.current = { commodoreId, visible, isDrawerViewport, areaWidth };

    const host = isDrawerViewport ? drawerColumnRef.current : splitRef.current;
    const stage = host?.closest<HTMLElement>(".conversation-stage") ?? null;
    const consoleBody = stage?.closest<HTMLElement>(".console-body.is-conversation") ?? null;

    if (commodoreChanged) {
      settleSpring(visible ? 1 : 0, false);
      setMountedForExit(visible);
      if (host) host.inert = !visible;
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
        stage?.querySelector<HTMLButtonElement>('[data-edge-chip="goals"]')?.focus({ preventScroll: true });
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
    commodoreId,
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
      name,
      clearedAt: consultationCutoff,
    }),
    [t, commodoreId, entries, live, allGoals, view?.state.asks, index.finished, name, consultationCutoff],
  );

  // 도킹·드로어 공통 Escape 닫기(모달·메뉴·리스트박스·다이얼로그·레일/컨텍스트 오버레이·IME 조합과 충돌하지 않을 때만)
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (document.querySelector(ESCAPE_BLOCKING_OVERLAY_SELECTOR)) return;
      if (!isDrawerViewport) {
        const target = event.target instanceof Element ? event.target : null;
        if (
          target !== null
          && !splitRef.current?.contains(target)
          && (target.closest(EXTERNAL_EDITABLE_SELECTOR) !== null
            || (target instanceof HTMLElement && target.isContentEditable))
        ) {
          return;
        }
      }
      event.preventDefault();
      if (isDrawerViewport) {
        event.stopPropagation();
        closeObjectivePanelDrawer(commodoreId);
      } else {
        setObjectivePanelOpen(commodoreId, false, false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("keydown", onKeyDown); };
  }, [visible, isDrawerViewport, commodoreId]);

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

  const userCollapsed = collapsedByCommodore[commodoreId];
  const notStartedOpen = searchActive
    ? !(searchSectionOverrides["not-started"] ?? false)
    : !(userCollapsed?.["not-started"] ?? false);
  const completedOpen = searchActive
    ? !(searchSectionOverrides.completed ?? false)
    : !(userCollapsed?.completed ?? true);
  const isSectionOpen = (section: PanelSectionKey): boolean => (
    section === "not-started" ? notStartedOpen : completedOpen
  );

  // 펼쳐진 목표가 실제로 화면에 보일 때만 새 자문·보드 동작 흐름을 즉시 읽음 처리한다.
  const expandedId = panelState.expandedObjectiveId;
  const expandedTimeline = expandedId ? split.byObjective.get(expandedId) : undefined;
  const expandedRowVisible = useMemo(() => {
    if (!expandedId) return false;
    const matchesExpanded = (item: SideBarRowItem) => commanderObjectiveId(item.layout.cluster) === expandedId;
    return visibleActive.some(matchesExpanded)
      || (notStartedOpen && visibleFresh.some(matchesExpanded))
      || (completedOpen && visibleCompleted.some(matchesExpanded));
  }, [expandedId, visibleActive, visibleFresh, visibleCompleted, notStartedOpen, completedOpen]);

  useEffect(() => {
    if (!visible || !expandedId || !expandedTimeline || !expandedRowVisible) return;
    const watermark = panelState.readWatermarks.get(expandedId) ?? 0;
    if (expandedTimeline.latestActivityAt > watermark) {
      markObjectiveRead(commodoreId, expandedId, expandedTimeline.latestActivityAt);
    }
  }, [visible, commodoreId, expandedId, expandedTimeline, expandedRowVisible, panelState.readWatermarks]);

  const handleToggleSection = useCallback((section: PanelSectionKey) => {
    const currentlyOpen = section === "not-started" ? notStartedOpen : completedOpen;
    if (currentlyOpen && expandedId !== null) {
      const sectionRows = section === "not-started" ? fresh : completed;
      if (sectionRows.some((item) => commanderObjectiveId(item.layout.cluster) === expandedId)) {
        setExpandedObjective(commodoreId, null);
      }
    }
    if (searchActive) {
      setSearchSectionOverrides((prev) => ({
        ...prev,
        [section]: !(prev[section] ?? false),
      }));
      return;
    }
    setCollapsedByCommodore((prev) => {
      const current = prev[commodoreId];
      return {
        ...prev,
        [commodoreId]: {
          ...current,
          [section]: !(current?.[section] ?? (section === "completed")),
        },
      };
    });
  }, [commodoreId, searchActive, notStartedOpen, completedOpen, expandedId, fresh, completed]);

  const handleOpenObjective = useCallback((objectiveId: string) => {
    if (isDrawerViewport) closeObjectivePanelDrawer(commodoreId);
    openCommanderConversation(commodoreId, objectiveId);
  }, [commodoreId, isDrawerViewport]);

  const handleClosePanel = useCallback(() => {
    if (isDrawerViewport) closeObjectivePanelDrawer(commodoreId);
    else setObjectivePanelOpen(commodoreId, false, false);
  }, [commodoreId, isDrawerViewport]);

  const handleOpenBoardRecord = useCallback((request: BoardActionRecordRequest) => {
    if (request.objectiveId.startsWith("commodore:")) {
      references.open?.(request.objectiveId);
    } else if (request.objectiveId) {
      openReferencedObjective(theaterId ?? commodoreId, request.objectiveId);
    }
  }, [references, theaterId, commodoreId]);

  const handleToggleRow = useCallback((objectiveId: string) => {
    if (panelState.expandedObjectiveId === objectiveId) {
      setExpandedObjective(commodoreId, null);
      return;
    }
    setExpandedObjective(commodoreId, objectiveId);
    const latestActivityAt = split.byObjective.get(objectiveId)?.latestActivityAt ?? 0;
    if (latestActivityAt > 0) markObjectiveRead(commodoreId, objectiveId, latestActivityAt);
  }, [commodoreId, panelState.expandedObjectiveId, split.byObjective]);

  const canSend = view?.boardReady === true && view.enabled;

  const sendOpenUI = useCallback((text: string) => {
    void messageCommodore(commodoreId, text).catch(() => undefined);
  }, [commodoreId]);

  const draftOpenUI = useCallback((text: string) => {
    fillCommodoreComposerDraft(commodoreId, text);
  }, [commodoreId]);

  const handleSend = useCallback(async (objectiveId: string) => {
    const raw = drafts[objectiveId] ?? "";
    const text = raw.split(CONVERSATION_REFERENCE_MARK).join("").trim();
    if (!text || !canSend || sendingId === objectiveId) return;
    setSendingId(objectiveId);
    setSendError((prev) => {
      if (!(objectiveId in prev)) return prev;
      const next = { ...prev };
      delete next[objectiveId];
      return next;
    });
    setDrafts((prev) => ({ ...prev, [objectiveId]: "" }));
    try {
      await messageCommodore(commodoreId, `${CONVERSATION_REFERENCE_MARK} ${text}`, undefined, [objectiveId]);
    } catch (error) {
      setDrafts((prev) => ({ ...prev, [objectiveId]: prev[objectiveId] ? prev[objectiveId] : raw }));
      setSendError((prev) => ({ ...prev, [objectiveId]: actionFailureWord(t, error) }));
    } finally {
      setSendingId((current) => (current === objectiveId ? null : current));
    }
  }, [drafts, canSend, sendingId, commodoreId, t]);

  const commodoreSwitched = prevContextRef.current.commodoreId !== commodoreId;
  const shouldRender = commodoreSwitched ? visible : (visible || mountedForExit);
  if (!shouldRender) return null;

  const isEnteringOrClosing = !commodoreSwitched && visible !== prevContextRef.current.visible;
  const instantTransition = prefersReducedMotion() || isViewportResizing() || widthSplit.dragging || typeof requestAnimationFrame !== "function";
  const renderAnimating = !commodoreSwitched && (springRef.current.active || (isEnteringOrClosing && !instantTransition));
  const renderP = commodoreSwitched
    ? (visible ? 1 : 0)
    : (renderAnimating ? springRef.current.p : (visible ? 1 : 0));
  const closing = !visible;

  const renderObjectiveItem = (item: SideBarRowItem) => {
    const objectiveId = commanderObjectiveId(item.layout.cluster);
    const key = objectiveId ?? item.layout.cluster.id;
    const goal = objectiveId ? goalById.get(objectiveId) : undefined;
    const timeline = objectiveId ? split.byObjective.get(objectiveId) : undefined;
    const isDone = item.row.glyph === "done";
    const watermark = objectiveId ? (panelState.readWatermarks.get(objectiveId) ?? 0) : 0;
    const unread = hasObjectiveUnread(timeline, watermark, isDone);
    const isExpanded = objectiveId !== null && panelState.expandedObjectiveId === objectiveId;

    const rowOpenGlyph = objectiveId !== null && !isExpanded ? (
      <span className="commodore-objective-panel-row-glyphs">
        <button
          type="button"
          className="commodore-objective-panel-row-open"
          aria-label={t("commodore.panel.openObjectiveAria", { title: item.layout.cluster.title })}
          title={t("commodore.panel.openObjective")}
          onClick={(event) => {
            event.stopPropagation();
            handleOpenObjective(objectiveId);
          }}
        >
          <OpenExternalGlyph />
        </button>
      </span>
    ) : undefined;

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
            className={`commodore-objective-panel-chevron${isExpanded ? " is-open" : ""}`}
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
          isExpanded ? "is-open" : "",
          unread ? "is-unread" : "",
        ].filter(Boolean).join(" ")}
        data-objective-panel-item={objectiveId ?? undefined}
      >
        <ol className="commodore-objective-panel-row-list side-bar-group-chips">
          <SideBarClusterRow
            item={item}
            selected={false}
            compactObjective={objectiveId !== null}
            expanded={objectiveId !== null ? isExpanded : undefined}
            rowGlyphs={rowOpenGlyph}
            trailing={trailingMark}
            onFocus={(id) => { handleToggleRow(id); }}
            onContextMenu={(row, anchor, returnFocus, focusFirst) => openCommanderRowMenu({ item: row, anchor, returnFocus, focusFirst })}
          />
        </ol>
        {objectiveId !== null ? (
          <ObjectiveAccordionFold open={isExpanded}>
            <ObjectiveExpandedBody
              commodoreId={commodoreId}
              commodoreName={name}
              objectiveId={objectiveId}
              objective={goal}
              rowItem={item}
              open={isExpanded}
              language={language}
              t={t}
              timeline={timeline}
              references={references}
              onOpenObjective={() => handleOpenObjective(objectiveId)}
              onOpenBoardRecord={handleOpenBoardRecord}
              onOpenUISend={sendOpenUI}
              onOpenUIDraft={draftOpenUI}
              draft={drafts[objectiveId] ?? ""}
              onDraftChange={(value) => setDrafts((prev) => ({ ...prev, [objectiveId]: value }))}
              onSend={() => { void handleSend(objectiveId); }}
              canSend={canSend}
              sending={sendingId === objectiveId}
              error={sendError[objectiveId] ?? null}
            />
          </ObjectiveAccordionFold>
        ) : null}
      </div>
    );
  };

  const hasAnyRows = totalCount > 0;
  const hasVisibleRows = visibleCount > 0;
  const filterLabel = (option: PanelFilter) => (
    option === "all"
      ? t("commodore.panel.filterAll")
      : option === "active"
        ? t("commodore.panel.filterActive")
        : t("commodore.panel.filterWaiting")
  );

  const holdClosedRender = closing && !renderAnimating && renderP <= 0;
  const lockMotionRender = renderAnimating || holdClosedRender;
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
    ? drawerStyle
    : { width: `${widthSplit.effectiveWidth}px` };

  const panelElement = (
    <div
      ref={isDrawerViewport ? drawerColumnRef : undefined}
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
          aria-label={t("commodore.panel.tabsAria")}
        >
          <button
            type="button"
            role="tab"
            id={goalsTabId}
            aria-controls={goalsPanelId}
            aria-selected="true"
            tabIndex={0}
            className="commodore-objective-panel-tab"
            data-objective-panel-tab="goals"
          >
            <span className="commodore-objective-panel-tab-icon" aria-hidden="true">
              <GoalsTabGlyph />
            </span>
            <span className="commodore-objective-panel-tab-label">
              {t("commodore.panel.tabGoals")}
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
        style={accent ?? undefined}
        data-objective-panel=""
        data-drawer={isDrawerViewport ? "true" : undefined}
      >
        <div className="commodore-objective-panel-search-wrap">
          <div className="commodore-objective-panel-top-row">
            <div className="commodore-objective-panel-search">
              <span className="commodore-objective-panel-search-icon" aria-hidden="true"><SearchGlyph /></span>
              <input
                type="search"
                className="commodore-objective-panel-search-input"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSearchSectionOverrides({});
                }}
                placeholder={t("commodore.panel.searchPlaceholder")}
                aria-label={t("commodore.panel.searchPlaceholder")}
              />
              <button
                type="button"
                className={`commodore-objective-panel-filter-btn${filter !== "all" || filterOpen ? " is-active" : ""}`}
                data-filter-active={filter !== "all" ? filter : undefined}
                aria-label={t("commodore.panel.filterAria")}
                aria-pressed={filterOpen || filter !== "all"}
                title={t("commodore.panel.filterAria")}
                onClick={() => setFilterOpen((current) => !current)}
              >
                <FilterGlyph />
                {filter !== "all" ? <span className="commodore-objective-panel-filter-dot" aria-hidden="true" /> : null}
              </button>
            </div>
            <button
              ref={closeButtonRef}
              type="button"
              className="commodore-objective-panel-close-btn"
              data-objective-panel-close=""
              aria-label={t("commodore.panel.closeToggle")}
              title={t("commodore.panel.closeToggle")}
              onClick={handleClosePanel}
            >
              <CloseGlyph />
            </button>
          </div>
          {filterOpen ? (
            <div className="commodore-objective-panel-filters" role="group" aria-label={t("commodore.panel.filterAria")}>
              {(["all", "active", "waiting"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`commodore-objective-panel-filter-chip${filter === option ? " is-active" : ""}`}
                  aria-pressed={filter === option}
                  onClick={() => setFilter(option)}
                >
                  {filterLabel(option)}
                </button>
              ))}
            </div>
          ) : filter !== "all" ? (
            <div className="commodore-objective-panel-active-filter">
              <button
                type="button"
                className="commodore-objective-panel-active-filter-chip"
                data-active-filter-chip={filter}
                aria-label={`${filterLabel(filter)} · ${t("commodore.panel.clearFilter")}`}
                onClick={() => setFilter("all")}
              >
                <span>{t("commodore.panel.activeFilterSummary", { filter: filterLabel(filter), shown: visibleCount, total: totalCount })}</span>
                <span className="commodore-objective-panel-active-filter-x" aria-hidden="true"><CloseGlyph /></span>
              </button>
            </div>
          ) : null}
        </div>
        <div className="commodore-objective-panel-list">
          {!hasAnyRows ? (
            <p className="commodore-objective-panel-empty">{t("commodore.panel.emptyList")}</p>
          ) : !hasVisibleRows ? (
            <p className="commodore-objective-panel-empty">{t("commodore.panel.emptyFiltered")}</p>
          ) : (
            <>
              {visibleActive.map(renderObjectiveItem)}
              {visibleFresh.length > 0 ? (
                <ObjectiveStatusSection
                  key={`${commodoreId}:not-started`}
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
                  key={`${commodoreId}:completed`}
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
        </div>
      </aside>
    </div>
  );

  const splitStyle: CSSProperties | undefined = renderAnimating
    ? { width: `${renderP * settledSplitWidth}px` }
    : holdClosedRender
      ? { width: "0px" }
      : undefined;
  const trackStyle: CSSProperties = {
    width: `${settledSplitWidth}px`,
    ...(renderAnimating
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
    <OpenUIPluginBoundary port={openUIOpen} language={language}>
      <ConversationCommodoreContext.Provider value={commodoreId}>
        {isDrawerViewport ? (
          <>
            <div
              ref={scrimRef}
              className={`commodore-objective-panel-scrim${lockMotionRender ? " is-animating" : ""}`}
              style={scrimStyle}
              data-closing={closing ? "true" : undefined}
              aria-hidden="true"
              onMouseDown={(event) => { event.preventDefault(); }}
              onClick={() => closeObjectivePanelDrawer(commodoreId)}
            />
            {panelElement}
          </>
        ) : (
          <div
            ref={splitRef}
            className={`commodore-objective-panel-split${widthSplit.dragging ? " is-resizing" : ""}${lockMotionRender ? " is-animating" : ""}`}
            style={splitStyle}
            data-objective-panel-split=""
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
      </ConversationCommodoreContext.Provider>
    </OpenUIPluginBoundary>
  );
}

/** 상태별 섹션(시작 전 / 완료 됨) — 절제된 좌측 정렬 토글과 독립 접기·펼치기 전환 래퍼. */
function ObjectiveStatusSection({
  section,
  idBase,
  label,
  open,
  onToggle,
  children,
}: {
  readonly section: PanelSectionKey;
  readonly idBase: string;
  readonly label: string;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  const toggleId = `${idBase}-${section}-toggle`;
  const bodyId = `${idBase}-${section}-body`;

  return (
    <section
      className="commodore-objective-panel-section"
      data-objective-panel-section={section}
      aria-labelledby={toggleId}
    >
      <div className="commodore-objective-panel-section-head">
        <button
          id={toggleId}
          type="button"
          className="commodore-objective-panel-section-toggle"
          data-objective-panel-section-toggle={section}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
        >
          <span className="commodore-objective-panel-section-label">{label}</span>
          <span
            className={`commodore-objective-panel-section-chevron${open ? " is-open" : ""}`}
            aria-hidden="true"
          >
            <SectionChevronGlyph />
          </span>
        </button>
      </div>
      <ObjectiveSectionFold id={bodyId} open={open}>
        <div className="commodore-objective-panel-section-items">
          {children}
        </div>
      </ObjectiveSectionFold>
    </section>
  );
}

/** 상태 섹션 접기·펼치기 래퍼 — 초기 펼침에서는 전환 없이 즉시 표시하고, 접힌 섹션은 전환 완료 후 DOM에서 비운다. */
function ObjectiveSectionFold({
  id,
  open,
  children,
}: {
  readonly id: string;
  readonly open: boolean;
  readonly children: ReactNode;
}) {
  const [mounted, setMounted] = useState(open);
  const [expanded, setExpanded] = useState(open);

  useEffect(() => {
    if (open) {
      if (!mounted) {
        setMounted(true);
        if (prefersReducedMotion() || typeof requestAnimationFrame === "undefined") {
          setExpanded(true);
        }
        return;
      }
      if (expanded) return;
      if (prefersReducedMotion() || typeof requestAnimationFrame === "undefined") {
        setExpanded(true);
        return;
      }
      let frame2 = 0;
      const frame1 = requestAnimationFrame(() => {
        frame2 = requestAnimationFrame(() => {
          setExpanded(true);
        });
      });
      return () => {
        cancelAnimationFrame(frame1);
        if (frame2 !== 0) cancelAnimationFrame(frame2);
      };
    }
    setExpanded(false);
    if (!mounted) return;
    if (prefersReducedMotion()) {
      setMounted(false);
      return;
    }
    const timer = setTimeout(() => {
      setMounted(false);
    }, ACCORDION_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [open, mounted, expanded]);

  return (
    <div
      id={id}
      className={`commodore-objective-panel-section-fold${expanded ? " is-open" : ""}`}
      hidden={!mounted || undefined}
      aria-hidden={!open || undefined}
      onTransitionEnd={(event) => {
        if (!open && event.target === event.currentTarget && event.propertyName === "grid-template-rows") {
          setMounted(false);
        }
      }}
    >
      {mounted ? (
        <div className="commodore-objective-panel-section-fold-inner">
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** 아코디언 펼침·접힘 전환 래퍼 — 닫힌 행의 타임라인 DOM은 유지하지 않고, 열고 닫을 때만 부드럽게 높이를 전환한다. */
function ObjectiveAccordionFold({
  open,
  children,
}: {
  readonly open: boolean;
  readonly children: ReactNode;
}) {
  const [mounted, setMounted] = useState(open);
  const [expanded, setExpanded] = useState(open);

  useEffect(() => {
    if (open) {
      setMounted(true);
      if (prefersReducedMotion() || typeof requestAnimationFrame === "undefined") {
        setExpanded(true);
        return;
      }
      let frame2 = 0;
      const frame1 = requestAnimationFrame(() => {
        frame2 = requestAnimationFrame(() => {
          setExpanded(true);
        });
      });
      return () => {
        cancelAnimationFrame(frame1);
        if (frame2 !== 0) cancelAnimationFrame(frame2);
      };
    }
    setExpanded(false);
    if (!mounted) return;
    if (prefersReducedMotion()) {
      setMounted(false);
      return;
    }
    const timer = setTimeout(() => {
      setMounted(false);
    }, ACCORDION_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [open, mounted]);

  if (!mounted) return null;

  return (
    <div
      className={`commodore-objective-panel-accordion${expanded ? " is-open" : ""}`}
      aria-hidden={!open || undefined}
      onTransitionEnd={(event) => {
        if (!open && event.target === event.currentTarget && event.propertyName === "grid-template-rows") {
          setMounted(false);
        }
      }}
    >
      <div className="commodore-objective-panel-accordion-inner">
        {children}
      </div>
    </div>
  );
}

function ObjectiveExpandedBody({
  commodoreId,
  commodoreName,
  objectiveId,
  objective,
  rowItem,
  open,
  language,
  t,
  timeline,
  references,
  onOpenObjective,
  onOpenBoardRecord,
  onOpenUISend,
  onOpenUIDraft,
  draft,
  onDraftChange,
  onSend,
  canSend,
  sending,
  error,
}: {
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly objectiveId: string;
  readonly objective: CommodoreBoardObjective | undefined;
  readonly rowItem: SideBarRowItem;
  readonly open: boolean;
  readonly language: "en" | "ko";
  readonly t: ReturnType<typeof getT>;
  readonly timeline: ObjectivePanelTimeline | undefined;
  readonly references: ReturnType<typeof useCommodoreReferenceHost>;
  readonly onOpenObjective: () => void;
  readonly onOpenBoardRecord: (request: BoardActionRecordRequest) => void;
  readonly onOpenUISend: (text: string) => void;
  readonly onOpenUIDraft: (text: string) => void;
  readonly draft: string;
  readonly onDraftChange: (value: string) => void;
  readonly onSend: () => void;
  readonly canSend: boolean;
  readonly sending: boolean;
  readonly error: string | null;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const programmaticScrollRef = useRef(false);
  const [scrollEdge, setScrollEdge] = useState<{ readonly top: boolean; readonly bottom: boolean }>({ top: false, bottom: false });
  const commanderSpeaker = useMemo<ConversationSpeaker>(
    () => ({ kind: "commander", objectiveId, name: t("commodore.panel.consultCommander") }),
    [objectiveId, t],
  );
  const commodoreSpeaker = useMemo<ConversationSpeaker>(
    () => ({ kind: "commodore", commodoreId, name: commodoreName }),
    [commodoreId, commodoreName],
  );
  const flowGroups = useMemo<readonly DispatchFlowGroup[]>(() => {
    if (!timeline || timeline.boardActions.length === 0) return [];
    return buildDispatchTimeline(timeline.boardActions, language, false)
      .flatMap((entry) => (entry.kind === "dispatch-group" ? [entry.group] : []));
  }, [timeline, language]);

  const renderedEntries = useMemo(
    () => mergeTimelineWithFlows(timeline?.items ?? [], flowGroups),
    [timeline?.items, flowGroups],
  );

  const syncScrollEdges = useCallback((el: HTMLDivElement) => {
    const top = el.scrollTop > 4;
    const bottom = el.scrollHeight - el.clientHeight - el.scrollTop > 4;
    setScrollEdge((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
  }, []);

  const snapToBottom = useCallback((el: HTMLDivElement) => {
    const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (Math.abs(el.scrollTop - targetTop) > 1) {
      programmaticScrollRef.current = true;
      el.scrollTop = targetTop;
      requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    }
    syncScrollEdges(el);
  }, [syncScrollEdges]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (!programmaticScrollRef.current) {
      stickToBottomRef.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 16;
    }
    syncScrollEdges(el);
  }, [syncScrollEdges]);

  const jumpToLatest = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottomRef.current = true;
    snapToBottom(el);
  }, [snapToBottom]);

  // 목표를 처음 펼치거나 다른 목표로 전환할 때만 바닥 고정을 초기화해 최신 항목으로 맞춘다.
  useLayoutEffect(() => {
    if (!open) return;
    stickToBottomRef.current = true;
    const el = scrollRef.current;
    if (!el) return;
    snapToBottom(el);
    const frame = requestAnimationFrame(() => {
      if (stickToBottomRef.current && scrollRef.current) snapToBottom(scrollRef.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [objectiveId, open, snapToBottom]);

  // 새 항목이 도착했을 때는 사용자가 바닥을 보고 있을 때만 따라가고, 위로 스크롤해 읽는 중이면 위치를 유지한다.
  useLayoutEffect(() => {
    if (!open) return;
    const el = scrollRef.current;
    if (!el) return;
    if (!stickToBottomRef.current) {
      syncScrollEdges(el);
      return;
    }
    snapToBottom(el);
    const frame = requestAnimationFrame(() => {
      if (stickToBottomRef.current && scrollRef.current) snapToBottom(scrollRef.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [renderedEntries.length, open, snapToBottom, syncScrollEdges]);

  useEffect(() => {
    if (!open) return;
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content) return;
    const adjust = () => {
      if (el.clientHeight <= 0) return;
      if (stickToBottomRef.current) snapToBottom(el);
      else syncScrollEdges(el);
    };
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(adjust);
    resizeObserver?.observe(el);
    resizeObserver?.observe(content);
    const mutationObserver = typeof MutationObserver === "undefined" ? null : new MutationObserver((records) => {
      if (!records.some((record) => record.oldValue !== (record.target as Element).getAttribute("data-openui-state"))) return;
      adjust();
    });
    mutationObserver?.observe(content, { subtree: true, attributes: true, attributeFilter: ["data-openui-state"], attributeOldValue: true });
    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [open, objectiveId, snapToBottom, syncScrollEdges]);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    onSend();
  };

  const hasSendableDraft = draft.split(CONVERSATION_REFERENCE_MARK).join("").trim().length > 0;
  const commanderAvatar = renderObjectiveAvatar(commodoreId, objectiveId, 20);
  const isDone = rowItem.row.glyph === "done" || Boolean(objective?.done);
  const isReview = !isDone && (rowItem.row.glyph === "review" || objective?.awaitingReview === true || (objective?.inboxHolds.length ?? 0) > 0);
  const isFresh = !isDone && !isReview && (rowItem.row.glyph === "fresh" || objective?.commenced === false);
  const statusLabel = isDone
    ? t("commodore.panel.statusDone")
    : isReview
      ? t("commodore.panel.statusReview")
      : isFresh
        ? t("commodore.panel.statusFresh")
        : t("commodore.panel.statusRunning");
  const missionTotal = rowItem.row.progress?.total ?? objective?.missions.length ?? 0;
  const missionDone = rowItem.row.progress?.done ?? objective?.missions.filter((m) => Boolean(m.done)).length ?? 0;
  const statusSummary = missionTotal > 0
    ? `${statusLabel} · ${t("commodore.panel.missionsCount", { done: missionDone, total: missionTotal })}`
    : statusLabel;
  const activeHold = isReview ? (objective?.inboxHolds[0] ?? null) : null;
  const hasDialogueItems = (timeline?.items ?? []).some((item) => item.kind === "consult" || item.kind === "main-ref");
  const showPreConsultContext = !activeHold && (isFresh || !hasDialogueItems);
  const briefSummary = showPreConsultContext ? (objective?.brief?.trim() || "") : "";
  const previewMissions = showPreConsultContext
    ? (objective?.missions ?? [])
      .map((mission, idx) => ({
        key: mission.id ?? `m-${idx}`,
        label: (mission.title?.trim() || mission.text?.trim() || ""),
        done: Boolean(mission.done),
      }))
      .filter((mission) => mission.label.length > 0)
    : [];
  const visibleMissions = previewMissions.slice(0, 3);
  const remainingMissions = Math.max(0, previewMissions.length - visibleMissions.length);

  return (
    <div className="commodore-objective-panel-body" data-objective-panel-body={objectiveId}>
      <div className="commodore-objective-panel-context">
        <div className="commodore-objective-panel-context-head">
          <span className="commodore-objective-panel-context-meta">{statusSummary}</span>
          <button
            type="button"
            className="commodore-objective-panel-open-link"
            data-objective-panel-open={objectiveId}
            onClick={onOpenObjective}
          >
            <span>{isReview ? t("commodore.panel.openReview") : t("commodore.panel.openObjective")}</span>
            <OpenExternalGlyph />
          </button>
        </div>
        {activeHold?.reason ? (
          <p className="commodore-objective-panel-summary-note is-review" data-objective-summary="review">
            {activeHold.reason}
          </p>
        ) : null}
        {briefSummary ? (
          <p className="commodore-objective-panel-summary-brief" data-objective-summary="brief">
            {briefSummary}
          </p>
        ) : null}
        {visibleMissions.length > 0 ? (
          <ul className="commodore-objective-panel-mission-preview" data-objective-summary="missions">
            {visibleMissions.map((mission) => (
              <li key={mission.key} className={mission.done ? "is-done" : undefined}>
                <span className="commodore-objective-panel-mission-mark" aria-hidden="true">{mission.done ? "✓" : "○"}</span>
                <span className="commodore-objective-panel-mission-label">{mission.label}</span>
              </li>
            ))}
            {remainingMissions > 0 ? (
              <li className="commodore-objective-panel-mission-more">
                {t("commodore.panel.moreMissions", { n: remainingMissions })}
              </li>
            ) : null}
          </ul>
        ) : null}
      </div>
      <div
        className="commodore-objective-panel-timeline-wrap"
        data-scroll-top={scrollEdge.top ? "true" : undefined}
        data-scroll-bottom={scrollEdge.bottom ? "true" : undefined}
      >
        <div className="commodore-objective-panel-timeline" ref={scrollRef} onScroll={handleScroll}>
          <div className="commodore-objective-panel-timeline-content" ref={contentRef}>
            <ChatReferenceContext.Provider value={references}>
              {renderedEntries.length === 0 ? (
                <p className="commodore-objective-panel-timeline-empty">{t("commodore.panel.emptyTimeline")}</p>
              ) : null}
              {renderedEntries.map((entry) => {
                if (entry.kind === "flow") {
                  return (
                    <div key={entry.group.id} className="commodore-objective-panel-flow">
                      <DispatchFlowBlock
                        group={entry.group}
                        language={language}
                        onOpenRecord={onOpenBoardRecord}
                        openLabel={t("commodore.trail.open")}
                      />
                    </div>
                  );
                }
                const { item } = entry;
                switch (item.kind) {
                  case "time":
                    return (
                      <div key={item.id} className="commodore-objective-panel-time">
                        <span className="commodore-objective-panel-time-line" aria-hidden="true" />
                        <span>{formatPanelTime(item.at, language)}</span>
                        <span className="commodore-objective-panel-time-line" aria-hidden="true" />
                      </div>
                    );
                  case "main-ref":
                    return (
                      <div key={item.id} className="commodore-objective-panel-mainref" data-objective-main-ref={item.seq}>
                        <span>{t("commodore.panel.mainMention", { excerpt: item.excerpt })}</span>
                        <button
                          type="button"
                          className="commodore-objective-panel-mainref-btn"
                          onClick={() => revealCommodoreTurn(commodoreId, item.at, `c${item.seq}`)}
                        >
                          {t("commodore.panel.viewInMain")}
                        </button>
                      </div>
                    );
                  case "consult": {
                    if (item.role === "ask") {
                      return (
                        <article
                          key={item.id}
                          className="commodore-objective-panel-consult is-ask"
                          data-consult-role="ask"
                          data-consult-speaker="commander"
                        >
                          <header className="commodore-objective-panel-consult-head">
                            <span className="commodore-objective-panel-consult-avatar" aria-hidden="true">
                              {commanderAvatar ?? <SpeakerMark speaker={commanderSpeaker} size="sm" />}
                            </span>
                            <SpeakerName speaker={commanderSpeaker} avatarTone className="commodore-objective-panel-consult-name" />
                            <span className="commodore-objective-panel-consult-role">{t("commodore.panel.consultAskTag")}</span>
                            <time className="commodore-objective-panel-consult-time">{formatPanelTime(item.at, language)}</time>
                          </header>
                          <div className="commodore-objective-panel-consult-bubble">
                            <StreamedMarkdown
                              text={item.text}
                              streaming={false}
                              className="markdown-body commodore-objective-panel-md"
                              language={language}
                              openui
                              siteLinks
                              onOpenUISend={onOpenUISend}
                              onOpenUIDraft={onOpenUIDraft}
                            />
                          </div>
                        </article>
                      );
                    }
                    if (item.noAdvice) {
                      return (
                        <article
                          key={item.id}
                          className="commodore-objective-panel-consult is-reply is-no-advice"
                          data-consult-role="reply"
                          data-consult-speaker="commodore"
                          data-consult-no-advice="true"
                        >
                          <header className="commodore-objective-panel-consult-head">
                            <time className="commodore-objective-panel-consult-time">{formatPanelTime(item.at, language)}</time>
                            <SpeakerName speaker={commodoreSpeaker} avatarTone className="commodore-objective-panel-consult-name" />
                            <span className="commodore-objective-panel-consult-avatar" aria-hidden="true">
                              <CommodoreAvatar commodoreId={commodoreId} state="idle" size={20} label="" decorative />
                            </span>
                          </header>
                          <p className="commodore-objective-panel-consult-noadvice">
                            {t("commodore.panel.consultNoAdvice")}
                          </p>
                        </article>
                      );
                    }
                    return (
                      <article
                        key={item.id}
                        className="commodore-objective-panel-consult is-reply"
                        data-consult-role="reply"
                        data-consult-speaker="commodore"
                      >
                        <header className="commodore-objective-panel-consult-head">
                          <time className="commodore-objective-panel-consult-time">{formatPanelTime(item.at, language)}</time>
                          <span className="commodore-objective-panel-consult-role">{t("commodore.panel.consultReplyTag")}</span>
                          <SpeakerName speaker={commodoreSpeaker} avatarTone className="commodore-objective-panel-consult-name" />
                          <span className="commodore-objective-panel-consult-avatar" aria-hidden="true">
                            <CommodoreAvatar commodoreId={commodoreId} state="idle" size={20} label="" decorative />
                          </span>
                        </header>
                        <div className="commodore-objective-panel-consult-bubble">
                          <StreamedMarkdown
                            text={item.text}
                            streaming={false}
                            className="markdown-body commodore-objective-panel-md"
                            language={language}
                            openui
                            siteLinks
                            onOpenUISend={onOpenUISend}
                            onOpenUIDraft={onOpenUIDraft}
                          />
                        </div>
                      </article>
                    );
                  }
                }
              })}
            </ChatReferenceContext.Provider>
          </div>
        </div>
        {scrollEdge.bottom ? (
          <button
            type="button"
            className="commodore-objective-panel-jump-latest"
            data-objective-panel-jump-latest=""
            onClick={jumpToLatest}
          >
            <JumpDownGlyph />
            <span>{t("commodore.panel.jumpToLatest")}</span>
          </button>
        ) : null}
      </div>
      {error ? <p className="commodore-objective-panel-error" role="alert">{error}</p> : null}
      <div className="commodore-objective-panel-composer">
        <input
          type="text"
          className="commodore-objective-panel-input"
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t("commodore.panel.composerPlaceholder")}
          aria-label={t("commodore.panel.composerPlaceholder")}
          disabled={!canSend || sending}
          autoComplete="off"
        />
        <button
          type="button"
          className="commodore-objective-panel-send"
          aria-label={t("commodore.panel.composerSend")}
          disabled={!canSend || sending || !hasSendableDraft}
          onClick={onSend}
        >
          <SendGlyph />
        </button>
      </div>
    </div>
  );
}
