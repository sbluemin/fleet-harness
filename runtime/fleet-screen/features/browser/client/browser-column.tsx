import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
} from "react";

import {
  setConsoleAreaMotionTargetWidth,
  setConsoleAreaResizeSuspended,
} from "@fleet-console/ui/console-area";
import type { PageSlot, PageSurface } from "../../../slots/index.js";
import { ColumnSplitDivider, useColumnSplitWidth } from "../../../core/client/src/chrome/pane/column-split-divider.js";
import {
  clampColumnSplitWidth,
  readColumnSplitWidth,
  type ColumnSplitWidthSpec,
} from "../../../core/client/src/chrome/pane/column-split-width.js";
import {
  columnSplitOpacity,
  evaluateCriticallyDampedSpring,
  mixScalar,
} from "../../../core/client/src/chrome/pane/column-split-spring.js";
import {
  DEFAULT_OBJECTIVE_PANEL_WIDTH_PX,
  OBJECTIVE_PANEL_WIDTH_KEY,
  type KeyValueStore,
} from "../../../core/client/src/runtime/screen-storage.js";
import { useOptionalScreenSlots, useOptionalScreenStorage } from "../../../core/client/src/runtime/screen-context.js";
import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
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
  isSideBarRailCompact,
  setSideBarBrowserCompact,
  setSideBarMotionWidth,
  SIDE_BAR_COMPACT_VIEWPORT_MAX_PX,
  useSideBarState,
} from "../../workspace/client/sidebar/objective-records-side-bar-store.js";
import {
  BROWSER_COLUMN_DIVIDER_PX,
  BROWSER_COLUMN_WIDTH_SPEC,
  clampBrowserColumnWidth,
  CONSOLE_MIN_WIDTH_PX,
} from "./browser-pane-width.js";
import { samePageSurface, usePagePresentation } from "./browser-page-slot.js";
import {
  resolveActiveBrowserPageSurface,
  setBrowserColumnOpen,
  useBrowserColumnOpen,
} from "./browser-surface.js";
import { getT as getBrowserT } from "./i18n.js";
import "./browser-column.css";

// 펼친 목록의 저장 폭을 기준으로 삼아 접힌 뒤 늘어난 대화 폭으로 곧바로 복귀하지 않는다.
function browserNeedsCompactSidebar(areaWidth: number, expandedWidth: number): boolean {
  return areaWidth > 0 && (areaWidth <= SIDE_BAR_COMPACT_VIEWPORT_MAX_PX || areaWidth - expandedWidth < CONVERSATION_MIN_WIDTH);
}

const BROWSER_PANEL_SETTLED_EVENT = "fleet:browser-panel-settled";
const BROWSER_CHROME_READY_EVENT = "fleet:browser-chrome-ready";
const BROWSER_CHROME_READY_TIMEOUT_MS = 250;
const OPENING_POINTER_GUARD_THRESHOLD = 0.96;

interface BrowserPanelSpringRuntime {
  p: number;
  v: number;
  target: number;
  from: number;
  speed: number;
  startMs: number;
  active: boolean;
  preparing: boolean;
  rafId: number;
  prepareCleanup: (() => void) | null;
  frameEl: HTMLElement | null;
  sidebarSync: {
    readonly consoleBody: HTMLElement;
    readonly closedWidth: number;
    readonly openWidth: number;
  } | null;
  objectivePanelSync: {
    readonly splitEl: HTMLElement;
    readonly trackEl: HTMLElement | null;
    readonly columnEl: HTMLElement | null;
    readonly closedWidth: number;
    readonly openWidth: number;
    readonly fade: boolean;
  } | null;
  expectObjectivePanelReveal: boolean;
  settleLockRafA: number;
  settleLockRafB: number;
}

function measureObjectivePanelSplitWidth(splitEl: HTMLElement, trackEl: HTMLElement | null): number {
  const styledTrackWidth = trackEl ? Number.parseFloat(trackEl.style.width) : Number.NaN;
  if (Number.isFinite(styledTrackWidth) && styledTrackWidth > 0) return styledTrackWidth;
  const rectWidth = splitEl.getBoundingClientRect().width;
  if (Number.isFinite(rectWidth) && rectWidth > 0) return rectWidth;
  return trackEl?.offsetWidth || splitEl.offsetWidth || 0;
}

function resolveTargetObjectivePanelSplitWidth(
  dockStageWidth: number,
  widthStorage: KeyValueStore | null,
): number {
  const responsiveDefault = responsiveConversationSidePanelDefaultWidth(
    dockStageWidth,
    DEFAULT_OBJECTIVE_PANEL_WIDTH_PX,
    CONVERSATION_SIDE_PANEL_MIN_WIDTH_PX,
  );
  const spec: ColumnSplitWidthSpec = {
    storageKey: OBJECTIVE_PANEL_WIDTH_KEY,
    defaultWidthPx: responsiveDefault,
    minWidthPx: CONVERSATION_SIDE_PANEL_MIN_WIDTH_PX,
    maxWidthPx: CONVERSATION_SIDE_PANEL_MAX_WIDTH_PX,
    leadingMinWidthPx: CONVERSATION_MIN_WIDTH,
    chromeWidthPx: CONVERSATION_SIDE_PANEL_SPLIT_CHROME_PX,
  };
  const desired = readColumnSplitWidth(widthStorage, spec);
  const clamped = clampColumnSplitWidth(desired, dockStageWidth, spec);
  return clamped + CONVERSATION_SIDE_PANEL_SPLIT_CHROME_PX;
}

function resolveObjectivePanelFadeSync(frame: HTMLElement | null): BrowserPanelSpringRuntime["objectivePanelSync"] {
  const splitEl = frame?.querySelector<HTMLElement>(".commodore-objective-panel-split") ?? null;
  if (!splitEl) return null;
  const trackEl = splitEl.querySelector<HTMLElement>(".commodore-objective-panel-split-track");
  const columnEl = splitEl.querySelector<HTMLElement>(".commodore-objective-panel-column");
  const expandedWidth = measureObjectivePanelSplitWidth(splitEl, trackEl);
  if (!Number.isFinite(expandedWidth) || expandedWidth <= 0) return null;
  return { splitEl, trackEl, columnEl, closedWidth: expandedWidth, openWidth: 0, fade: true };
}

function releaseObjectivePanelSync(rt: BrowserPanelSpringRuntime, settledOpen: boolean): void {
  const sync = rt.objectivePanelSync;
  if (!sync) return;
  sync.splitEl.removeAttribute("data-browser-motion-reveal");
  if (sync.fade) {
    if (settledOpen) {
      sync.splitEl.classList.add("is-animating");
      sync.splitEl.style.width = "0px";
      if (sync.trackEl) sync.trackEl.style.opacity = "0";
    } else {
      sync.splitEl.classList.remove("is-animating");
      sync.splitEl.style.width = "";
      if (sync.trackEl) sync.trackEl.style.opacity = "";
    }
  } else {
    const finalWidth = settledOpen ? sync.openWidth : sync.closedWidth;
    sync.splitEl.classList.remove("is-animating");
    sync.splitEl.style.width = "";
    if (sync.trackEl) sync.trackEl.style.width = `${finalWidth}px`;
    if (sync.columnEl) {
      sync.columnEl.style.width = `${Math.max(0, finalWidth - CONVERSATION_SIDE_PANEL_SPLIT_CHROME_PX)}px`;
    }
  }
  rt.objectivePanelSync = null;
}

function releaseSettleLock(rt: BrowserPanelSpringRuntime): void {
  if (rt.settleLockRafA !== 0) {
    cancelAnimationFrame(rt.settleLockRafA);
    rt.settleLockRafA = 0;
  }
  if (rt.settleLockRafB !== 0) {
    cancelAnimationFrame(rt.settleLockRafB);
    rt.settleLockRafB = 0;
  }
  if (typeof document !== "undefined") {
    delete document.documentElement.dataset.browserPanelSettling;
  }
}

function armSettleLock(rt: BrowserPanelSpringRuntime): void {
  releaseSettleLock(rt);
  if (typeof document === "undefined") return;
  if (prefersReducedMotion() || typeof requestAnimationFrame !== "function") return;
  document.documentElement.dataset.browserPanelSettling = "true";
  rt.settleLockRafA = requestAnimationFrame(() => {
    rt.settleLockRafA = 0;
    rt.settleLockRafB = requestAnimationFrame(() => {
      rt.settleLockRafB = 0;
      delete document.documentElement.dataset.browserPanelSettling;
    });
  });
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function isViewportResizing(): boolean {
  return typeof document !== "undefined"
    && document.documentElement.dataset.viewportResizing === "true"
    && document.documentElement.dataset.browserPanelMotion !== "true";
}

export interface BrowserColumnProps {
  /** `slots.pages`. null이면 칸과 구분선을 전혀 그리지 않는다. */
  readonly pages: PageSlot | null;
  /** 지금 보이는 서버의 브라우저 표면(`{ connectionId, surfaceId }`). null이면 닫힘. */
  readonly surface: PageSurface | null;
  /** 제어 모드 열림 상태. 생략하면 `pages.onHostRequest`와 `presentation`에 따라 자체 관리한다. */
  readonly open?: boolean;
  /** 열림 상태가 바뀔 때(외부 요청·떼어내기 접힘 포함) 호출된다. */
  readonly onOpenChange?: (open: boolean) => void;
  /** 기기 저장소(`storage.device`). `fleet-console.browser.columnWidth` 읽기·쓰기. */
  readonly widthStorage?: KeyValueStore | null;
  /** 바깥 수평 분할 컨테이너 폭(px). 생략 시 부모 요소의 `clientWidth`를 관찰한다. */
  readonly containerWidth?: number;
  /** 구분선 접근성 라벨. */
  readonly dividerLabel?: string;
}

/**
 * 콘솔 오른쪽에 서는 Fleet Browser 분할 칸 + 끌기 구분선(계약 6.4).
 *
 * - `pages === null`이거나 닫힘이 정착하면 `null`을 반환해 콘솔이 전체 폭을 차지한다.
 * - 열리고 닫힐 때 사령관 목표 패널과 같은 임계 감쇠 스프링(`omega = 20` rad/s)으로 점유 폭을 보간해
 *   옆 대화 영역·좌측 사이드바·네이티브 브라우저 화면이 함께 움직인다.
 * - `pages.presentation(surface)`가 `"detached"`가 되면 즉시 칸을 접고 `detach()`를 호출한다.
 * - `pages.onHostRequest`의 `"show"`에는 칸을 열어 `attach`, `"hide"`에는 칸을 접어 정착 시 `detach`로 답한다.
 */
export function BrowserColumn({
  pages,
  surface,
  open: controlledOpen,
  onOpenChange,
  widthStorage = null,
  containerWidth: providedContainerWidth,
  dividerLabel = "Resize Fleet Browser column",
}: BrowserColumnProps): ReactElement | null {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;

  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChangeRef.current?.(next);
    },
    [isControlled],
  );

  const splitRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const sideBar = useSideBarState();

  const connectionId = surface?.connectionId ?? null;
  const surfaceId = surface?.surfaceId ?? null;
  const canHaveSurface = pages !== null && connectionId !== null && surfaceId !== null;
  const effectiveOpen = canHaveSurface && open;

  const [mountedForExit, setMountedForExit] = useState(effectiveOpen);
  const immediateCollapseRef = useRef(false);

  const prevContextRef = useRef({
    pages,
    connectionId,
    surfaceId,
    open: effectiveOpen,
  });
  const surfaceChanged = prevContextRef.current.pages !== pages
    || prevContextRef.current.connectionId !== connectionId
    || prevContextRef.current.surfaceId !== surfaceId;
  const shouldRender = canHaveSurface && (surfaceChanged ? effectiveOpen : (effectiveOpen || mountedForExit));

  const split = useColumnSplitWidth({
    spec: BROWSER_COLUMN_WIDTH_SPEC,
    widthStorage,
    containerWidth: providedContainerWidth,
    active: shouldRender,
    allowTemporaryExpand: true,
    splitRef,
  });
  const settledSplitWidth = split.effectiveWidth + BROWSER_COLUMN_DIVIDER_PX;

  const presentation = usePagePresentation(pages, surface);
  const observedAttachedRef = useRef(false);

  const springRef = useRef<BrowserPanelSpringRuntime>({
    p: effectiveOpen ? 1 : 0,
    v: 0,
    target: effectiveOpen ? 1 : 0,
    from: effectiveOpen ? 1 : 0,
    speed: 0,
    startMs: 0,
    active: false,
    preparing: false,
    rafId: 0,
    prepareCleanup: null,
    frameEl: null,
    sidebarSync: null,
    objectivePanelSync: null,
    expectObjectivePanelReveal: false,
    settleLockRafA: 0,
    settleLockRafB: 0,
  });
  const latestLayoutRef = useRef({ settledSplitWidth });
  latestLayoutRef.current = { settledSplitWidth };

  const paintProgress = useCallback((progress: number, active: boolean) => {
    const { settledSplitWidth: splitWidth } = latestLayoutRef.current;
    const opacity = columnSplitOpacity(progress);
    const holdClosed = !active && progress <= 0;
    const openingGuard = active && springRef.current.target === 1 && progress < OPENING_POINTER_GUARD_THRESHOLD;

    const splitEl = splitRef.current;
    const trackEl = trackRef.current;
    if (splitEl) {
      splitEl.classList.toggle("is-animating", active || holdClosed);
      if (openingGuard) splitEl.setAttribute("data-opening-guard", "true");
      else splitEl.removeAttribute("data-opening-guard");
      splitEl.style.width = active ? `${progress * splitWidth}px` : (holdClosed ? "0px" : "");
    }
    if (trackEl) {
      trackEl.style.width = active || holdClosed ? `${splitWidth}px` : "";
      trackEl.style.opacity = active ? String(opacity) : (holdClosed ? "0" : "");
    }

    const sync = springRef.current.sidebarSync;
    if (sync) {
      if (active) {
        const width = mixScalar(sync.closedWidth, sync.openWidth, progress);
        sync.consoleBody.style.setProperty("--objective-panel-sidebar-width", `${width}px`);
        setSideBarMotionWidth(width);
      } else {
        delete sync.consoleBody.dataset.objectivePanelSidebarMotion;
        sync.consoleBody.style.removeProperty("--objective-panel-sidebar-width");
        sync.consoleBody.style.removeProperty("--browser-panel-sidebar-expanded-width");
        setSideBarMotionWidth(null);
        springRef.current.sidebarSync = null;
      }
    }

    const objSync = springRef.current.objectivePanelSync;
    if (objSync) {
      if (active) {
        const width = mixScalar(objSync.closedWidth, objSync.openWidth, progress);
        objSync.splitEl.classList.add("is-animating");
        objSync.splitEl.style.width = `${width}px`;
        if (objSync.fade) {
          const objProgress = Math.max(0, Math.min(1, 1 - progress));
          if (objSync.trackEl) {
            objSync.trackEl.style.opacity = String(columnSplitOpacity(objProgress));
          }
        } else {
          if (objSync.trackEl) {
            objSync.trackEl.style.width = `${width}px`;
          }
          if (objSync.columnEl) {
            objSync.columnEl.style.width = `${Math.max(0, width - CONVERSATION_SIDE_PANEL_SPLIT_CHROME_PX)}px`;
          }
        }
      } else {
        releaseObjectivePanelSync(springRef.current, progress >= 1);
      }
    }
  }, []);

  const clearMotion = useCallback((notifySettled: boolean) => {
    const rt = springRef.current;
    if (rt.prepareCleanup) {
      rt.prepareCleanup();
      rt.prepareCleanup = null;
    }
    if (rt.rafId !== 0) {
      cancelAnimationFrame(rt.rafId);
      rt.rafId = 0;
    }
    const hadMotion = rt.active || rt.frameEl !== null || rt.sidebarSync !== null || rt.objectivePanelSync !== null;
    rt.active = false;
    rt.preparing = false;
    rt.expectObjectivePanelReveal = false;
    splitRef.current?.removeAttribute("data-opening-guard");
    splitRef.current?.removeAttribute("data-preparing");
    if (notifySettled && hadMotion) {
      armSettleLock(rt);
    } else if (!notifySettled) {
      releaseSettleLock(rt);
    }
    if (rt.sidebarSync) {
      delete rt.sidebarSync.consoleBody.dataset.objectivePanelSidebarMotion;
      rt.sidebarSync.consoleBody.style.removeProperty("--objective-panel-sidebar-width");
      rt.sidebarSync.consoleBody.style.removeProperty("--browser-panel-sidebar-expanded-width");
      setSideBarMotionWidth(null);
      rt.sidebarSync = null;
    }
    releaseObjectivePanelSync(rt, notifySettled && rt.target === 1);
    rt.frameEl?.querySelector<HTMLElement>('.commodore-objective-panel-split[data-browser-motion-reveal="true"]')
      ?.removeAttribute("data-browser-motion-reveal");
    setConsoleAreaMotionTargetWidth(null);
    if (typeof document !== "undefined") {
      delete document.documentElement.dataset.browserPanelMotion;
    }
    setConsoleAreaResizeSuspended(false);
    if (rt.frameEl) {
      const frame = rt.frameEl;
      delete frame.dataset.browserPanelMotion;
      rt.frameEl = null;
      if (notifySettled) {
        const stages = frame.querySelectorAll<HTMLElement>(".conversation-stage");
        for (const stage of stages) {
          stage.dispatchEvent(new CustomEvent(BROWSER_PANEL_SETTLED_EVENT));
        }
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

  // 표면이 바뀌거나 칸이 완전히 닫히면 이전 붙임 관측을 비운다.
  useEffect(() => {
    if (!shouldRender || connectionId === null || surfaceId === null) {
      observedAttachedRef.current = false;
    }
  }, [shouldRender, connectionId, surfaceId]);

  // 계약 6.4 규칙 5: 런타임이 show/hide를 요청하면 칸을 열거나 접어 attach/detach로 답한다.
  useEffect(() => {
    if (pages === null || connectionId === null || surfaceId === null) return;
    const expected: PageSurface = { connectionId, surfaceId };
    return pages.onHostRequest((request) => {
      if (!samePageSurface(request.surface, expected)) return;
      if (request.action === "show") setOpen(true);
      else if (request.action === "hide") setOpen(false);
    });
  }, [pages, connectionId, surfaceId, setOpen]);

  // 계약 6.4 규칙 5: 창으로 떼어내기(`detached`)나 외부 닫힘(`attached` → `none`) 시 즉시 접는다.
  useEffect(() => {
    if (presentation === "detached") {
      observedAttachedRef.current = false;
      immediateCollapseRef.current = true;
      if (effectiveOpen) {
        setOpen(false);
      } else if (mountedForExit || springRef.current.active || springRef.current.p !== 0) {
        settleSpring(0, true);
      }
      return;
    }
    if (!effectiveOpen) return;
    if (presentation === "attached") {
      observedAttachedRef.current = true;
      return;
    }
    if (presentation === "none" && observedAttachedRef.current) {
      observedAttachedRef.current = false;
      immediateCollapseRef.current = true;
      setOpen(false);
    }
  }, [effectiveOpen, mountedForExit, presentation, setOpen, settleSpring]);

  // 열려 있거나 닫힘 슬라이드 중인 동안 host div에 PageSlot 표면을 유지하고, 정착하거나 떼어낼 때 detach를 호출한다.
  // 스프링 layout effect보다 먼저 실행해 Desktop 크롬 첫 페인트 준비 표식(`data-browser-chrome-ready="pending"`)을 즉시 관측한다.
  const attached = shouldRender && presentation !== "detached";
  useLayoutEffect(() => {
    if (!attached || pages === null || connectionId === null || surfaceId === null) return;
    const host = hostRef.current;
    if (host === null) return;
    const detach = pages.attach({ connectionId, surfaceId }, host);
    return () => {
      detach();
    };
  }, [attached, pages, connectionId, surfaceId]);

  useLayoutEffect(() => {
    const prev = prevContextRef.current;
    const contextSurfaceChanged = prev.pages !== pages
      || prev.connectionId !== connectionId
      || prev.surfaceId !== surfaceId;
    const openChanged = prev.open !== effectiveOpen;
    prevContextRef.current = { pages, connectionId, surfaceId, open: effectiveOpen };

    const host = splitRef.current;
    const frame = host?.closest<HTMLElement>(".console-layout-frame") ?? host?.parentElement ?? null;
    const consoleBody = frame?.querySelector<HTMLElement>(".console-body.is-conversation") ?? null;

    if (contextSurfaceChanged || !canHaveSurface) {
      immediateCollapseRef.current = false;
      settleSpring(effectiveOpen ? 1 : 0, false);
      setMountedForExit(effectiveOpen);
      if (host) host.inert = !effectiveOpen;
      return;
    }

    if (split.dragging) {
      immediateCollapseRef.current = false;
      if (springRef.current.active || springRef.current.p !== (effectiveOpen ? 1 : 0)) {
        settleSpring(effectiveOpen ? 1 : 0, true);
      }
      setMountedForExit(effectiveOpen);
      if (host) host.inert = !effectiveOpen;
      return;
    }

    if (!openChanged) {
      if (host) host.inert = !effectiveOpen;
      return;
    }

    const immediateCollapse = !effectiveOpen && immediateCollapseRef.current;
    immediateCollapseRef.current = false;

    if (effectiveOpen) {
      setMountedForExit(true);
      if (host) host.inert = false;
    } else {
      const activeEl = typeof document !== "undefined" ? document.activeElement : null;
      if (host && activeEl instanceof HTMLElement && host.contains(activeEl)) {
        activeEl.blur();
      }
      if (host) host.inert = true;
    }

    const target = effectiveOpen ? 1 : 0;
    const rt = springRef.current;
    if (
      immediateCollapse
      || prefersReducedMotion()
      || isViewportResizing()
      || typeof requestAnimationFrame !== "function"
    ) {
      settleSpring(target, true);
      return;
    }

    if (rt.prepareCleanup) {
      rt.prepareCleanup();
      rt.prepareCleanup = null;
    }
    if (rt.rafId !== 0) {
      cancelAnimationFrame(rt.rafId);
      rt.rafId = 0;
    }

    const startSpringNow = () => {
      if (!rt.active) return;
      rt.preparing = false;
      splitRef.current?.removeAttribute("data-preparing");

      // 반전 연속성: 현재 위치(p)와 속도(v)를 그대로 승계해 되돌아간다.
      rt.from = rt.p;
      rt.speed = rt.v;
      rt.target = target;
      rt.startMs = performance.now();

      releaseSettleLock(rt);
      setConsoleAreaResizeSuspended(true);
      if (typeof document !== "undefined") {
        document.documentElement.dataset.browserPanelMotion = "true";
      }
      if (frame) {
        rt.frameEl = frame;
        frame.dataset.browserPanelMotion = "true";
      }

      // 브라우저 칸 여닫기가 Console 영역의 사이드바 축소 경계(800px 또는 목표 패널 열림 시 1140px)나
      // 목표 패널 도킹↔드로어 경계(900px/828px)를 넘나들면 같은 스프링 진행률 p로 함께 움직여 중간 스냅과 끝점 점프를 막는다.
      const frameWidth = providedContainerWidth ?? frame?.clientWidth ?? 0;
      const clampedSplitWidth = frameWidth > 0
        ? clampBrowserColumnWidth(split.effectiveWidth, frameWidth) + BROWSER_COLUMN_DIVIDER_PX
        : latestLayoutRef.current.settledSplitWidth;
      latestLayoutRef.current = { settledSplitWidth: clampedSplitWidth };
      const openAreaWidth = frameWidth > 0
        ? Math.max(CONSOLE_MIN_WIDTH_PX, frameWidth - clampedSplitWidth)
        : 0;

      const objDockMinStage = conversationSidePanelDockMinStagePx(CONVERSATION_SIDE_PANEL_MIN_WIDTH_PX);
      const existingObjSplit = frame?.querySelector<HTMLElement>(".commodore-objective-panel-split") ?? null;
      const railEl = consoleBody?.querySelector<HTMLElement>(".right-rail.is-open") ?? null;
      const railWidth = railEl ? Math.max(0, railEl.getBoundingClientRect().width) : 0;
      const openForcesDrawer = openAreaWidth > 0 && (
        openAreaWidth < CONVERSATION_SIDE_PANEL_DRAWER_PX
        || Math.max(0, openAreaWidth - sideBar.compactWidth - railWidth) < objDockMinStage
      );
      const closedSidebarWidthForDock = frameWidth < CONVERSATION_SIDE_PANEL_SIDEBAR_COMPACT_PX
        ? sideBar.compactWidth
        : (sideBar.manualCompact ? sideBar.compactWidth : sideBar.width);
      const closedAllowsDock = frameWidth >= CONVERSATION_SIDE_PANEL_DRAWER_PX
        && Math.max(0, frameWidth - closedSidebarWidthForDock - railWidth) >= objDockMinStage;

      const willExpectObjectivePanelReveal = target === 0 && !existingObjSplit && openForcesDrawer && closedAllowsDock;
      const hasDockedObjWhenClosed = (existingObjSplit !== null || willExpectObjectivePanelReveal) && closedAllowsDock;
      const hasDockedObjWhenOpen = existingObjSplit !== null && !openForcesDrawer;
      const closedNeedsSidePanelCompact = hasDockedObjWhenClosed
        && frameWidth >= CONVERSATION_SIDE_PANEL_DRAWER_PX
        && frameWidth < CONVERSATION_SIDE_PANEL_SIDEBAR_COMPACT_PX;
      const openNeedsSidePanelCompact = hasDockedObjWhenOpen
        && openAreaWidth >= CONVERSATION_SIDE_PANEL_DRAWER_PX
        && openAreaWidth < CONVERSATION_SIDE_PANEL_SIDEBAR_COMPACT_PX;
      const closedCompact = sideBar.manualCompact
        || isSideBarRailCompact()
        || (frameWidth > 0 && frameWidth <= SIDE_BAR_COMPACT_VIEWPORT_MAX_PX)
        || closedNeedsSidePanelCompact;
      const openCompact = sideBar.manualCompact
        || isSideBarRailCompact()
        || browserNeedsCompactSidebar(openAreaWidth, sideBar.width)
        || openNeedsSidePanelCompact;

      // 실제 시작 사이드바 폭과 목표 정착 폭이 실제로 달라질 때만 동반 보간해,
      // 이미 축소된 사이드바(예: 92px)에서 p=0 순간 280px로 튀는 현상을 막는다.
      const sideBarEl = consoleBody?.querySelector<HTMLElement>(".objective-records-side-bar") ?? null;
      const measuredSideBarWidth = sideBarEl ? sideBarEl.getBoundingClientRect().width : 0;
      const currentSideBarWidth = measuredSideBarWidth > 0
        ? measuredSideBarWidth
        : (sideBar.compact ? sideBar.compactWidth : sideBar.width);
      const targetSideBarWidth = (target === 1 ? openCompact : closedCompact)
        ? sideBar.compactWidth
        : sideBar.width;
      const canDriveSidebar = consoleBody !== null
        && frameWidth > 0
        && openAreaWidth > 0
        && !sideBar.manualCompact
        && !isSideBarRailCompact()
        && (rt.sidebarSync !== null || consoleBody.dataset.objectivePanelSidebarMotion !== "true");

      if (canDriveSidebar && consoleBody) {
        if (rt.sidebarSync !== null) {
          // 진행 중 반전: 기존 구간을 유지해 연속 승계한다.
        } else if (Math.abs(targetSideBarWidth - currentSideBarWidth) > 1) {
          const closedWidth = target === 1 ? currentSideBarWidth : targetSideBarWidth;
          const openWidth = target === 1 ? targetSideBarWidth : currentSideBarWidth;
          rt.sidebarSync = { consoleBody, closedWidth, openWidth };
          consoleBody.dataset.objectivePanelSidebarMotion = "true";
          consoleBody.style.setProperty("--browser-panel-sidebar-expanded-width", `${sideBar.width}px`);
        }
      } else if (rt.sidebarSync) {
        delete rt.sidebarSync.consoleBody.dataset.objectivePanelSidebarMotion;
        rt.sidebarSync.consoleBody.style.removeProperty("--objective-panel-sidebar-width");
        rt.sidebarSync.consoleBody.style.removeProperty("--browser-panel-sidebar-expanded-width");
        setSideBarMotionWidth(null);
        rt.sidebarSync = null;
      }

      if (target === 1 && existingObjSplit && openForcesDrawer) {
        rt.objectivePanelSync = rt.objectivePanelSync ?? resolveObjectivePanelFadeSync(frame);
        rt.expectObjectivePanelReveal = false;
        setConsoleAreaMotionTargetWidth(null);
      } else if (target === 0 && openForcesDrawer && closedAllowsDock) {
        if (existingObjSplit) {
          rt.objectivePanelSync = rt.objectivePanelSync ?? resolveObjectivePanelFadeSync(frame);
          rt.expectObjectivePanelReveal = false;
        } else {
          rt.expectObjectivePanelReveal = true;
          setConsoleAreaMotionTargetWidth(frameWidth);
        }
      } else if (existingObjSplit && !openForcesDrawer && closedAllowsDock && frameWidth > 0 && openAreaWidth > 0) {
        // 도킹 유지 구도(C): 브라우저 개폐로 스테이지 폭이 바뀌어 목표 패널 반응형/클램프 정착 폭이 달라지면
        //(예: 408px ↔ 348px) 같은 스프링 p로 부드럽게 보간해 정착 시 한 번에 튀는 현상을 막는다.
        setConsoleAreaMotionTargetWidth(null);
        rt.expectObjectivePanelReveal = false;
        // 대화창 안의 제독 패널은 폭을 따로 기억하고 가운데 화면의 폭도 따르지 않으므로 사령관 패널의 폭으로 끌고 가지 않는다.
        const isAdmiralPanel = existingObjSplit.closest(".console-admiral-layer") !== null;
        if (!isAdmiralPanel && (!rt.objectivePanelSync || rt.objectivePanelSync.fade)) {
          if (rt.objectivePanelSync?.fade) releaseObjectivePanelSync(rt, false);
          const trackEl = existingObjSplit.querySelector<HTMLElement>(".commodore-objective-panel-split-track");
          const columnEl = existingObjSplit.querySelector<HTMLElement>(".commodore-objective-panel-column");
          const currentObjWidth = measureObjectivePanelSplitWidth(existingObjSplit, trackEl);
          const targetAreaWidth = target === 1 ? openAreaWidth : frameWidth;
          const targetStageWidth = Math.max(0, targetAreaWidth - targetSideBarWidth - railWidth);
          const targetObjWidth = resolveTargetObjectivePanelSplitWidth(targetStageWidth, widthStorage);
          if (currentObjWidth > 0 && Math.abs(targetObjWidth - currentObjWidth) > 1) {
            rt.objectivePanelSync = {
              splitEl: existingObjSplit,
              trackEl,
              columnEl,
              closedWidth: target === 1 ? currentObjWidth : targetObjWidth,
              openWidth: target === 1 ? targetObjWidth : currentObjWidth,
              fade: false,
            };
          }
        }
      } else {
        releaseObjectivePanelSync(rt, false);
        rt.expectObjectivePanelReveal = false;
        setConsoleAreaMotionTargetWidth(null);
      }

      paintProgress(rt.p, true);

      const scheduleStep = () => {
        let inRaf = true;
        let ranSync = false;
        const id = requestAnimationFrame((now) => {
          ranSync = true;
          if (inRaf) {
            // 동기 rAF 스텁(테스트 등)에서는 무한 재귀 대신 즉시 정착한다.
            settleSpring(rt.target, true);
            return;
          }
          step(now);
        });
        inRaf = false;
        if (!ranSync && rt.active) {
          rt.rafId = id;
        }
      };

      const step = (now: number) => {
        if (!rt.active) return;
        if (prefersReducedMotion() || isViewportResizing()) {
          settleSpring(rt.target, true);
          return;
        }
        if (rt.sidebarSync && isSideBarRailCompact()) {
          delete rt.sidebarSync.consoleBody.dataset.objectivePanelSidebarMotion;
          rt.sidebarSync.consoleBody.style.removeProperty("--objective-panel-sidebar-width");
          rt.sidebarSync.consoleBody.style.removeProperty("--browser-panel-sidebar-expanded-width");
          setSideBarMotionWidth(null);
          rt.sidebarSync = null;
        }
        if (rt.expectObjectivePanelReveal && !rt.objectivePanelSync && rt.frameEl) {
          const synced = resolveObjectivePanelFadeSync(rt.frameEl);
          if (synced) {
            rt.objectivePanelSync = synced;
            rt.expectObjectivePanelReveal = false;
          }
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
        scheduleStep();
      };
      scheduleStep();
    };

    rt.active = true;
    rt.target = target;
    const initialFrameWidth = providedContainerWidth ?? frame?.clientWidth ?? 0;
    if (initialFrameWidth > 0) {
      latestLayoutRef.current = {
        settledSplitWidth: clampBrowserColumnWidth(split.effectiveWidth, initialFrameWidth) + BROWSER_COLUMN_DIVIDER_PX,
      };
    }
    const chromeHost = hostRef.current;
    if (target === 1 && rt.p === 0 && chromeHost?.dataset.browserChromeReady === "pending") {
      // 크롬 첫 페인트(DOCK_CHROME_PAINT)가 완료되어 네이티브 뷰가 즉시 경계 추종을 시작할 수 있을 때까지
      // 0px 준비 상태로 대기한 뒤 이동을 시작해 초기 빈 본문 구간을 없앤다.
      rt.preparing = true;
      const splitEl = splitRef.current;
      const trackEl = trackRef.current;
      if (splitEl) {
        splitEl.classList.add("is-animating");
        splitEl.setAttribute("data-preparing", "true");
        splitEl.style.width = "0px";
      }
      if (trackEl) {
        trackEl.style.width = `${latestLayoutRef.current.settledSplitWidth}px`;
        trackEl.style.opacity = "";
      }
      let finished = false;
      const begin = () => {
        if (finished) return;
        finished = true;
        rt.prepareCleanup?.();
        rt.prepareCleanup = null;
        if (!rt.active || rt.target !== 1) return;
        startSpringNow();
      };
      const timer = setTimeout(begin, BROWSER_CHROME_READY_TIMEOUT_MS);
      chromeHost.addEventListener(BROWSER_CHROME_READY_EVENT, begin, { once: true });
      rt.prepareCleanup = () => {
        clearTimeout(timer);
        chromeHost.removeEventListener(BROWSER_CHROME_READY_EVENT, begin);
      };
      return;
    }

    startSpringNow();
  }, [
    pages,
    connectionId,
    surfaceId,
    canHaveSurface,
    effectiveOpen,
    split.dragging,
    split.effectiveWidth,
    providedContainerWidth,
    widthStorage,
    sideBar.compact,
    sideBar.manualCompact,
    sideBar.width,
    sideBar.compactWidth,
    paintProgress,
    settleSpring,
  ]);

  // 창 resize 시점에는 이전 브라우저 폭이 남아 있을 수 있다. 분할선과 같은 실측·클램프 결과로 판정한다.
  const browserCompact = effectiveOpen && browserNeedsCompactSidebar(split.containerWidth - settledSplitWidth, sideBar.width);
  useLayoutEffect(() => {
    if (!browserCompact) return;
    setSideBarBrowserCompact(true);
    return () => setSideBarBrowserCompact(false);
  }, [browserCompact]);

  // 모션 감소 설정 변경·실제 창 리사이즈 시 진행 중 스프링을 즉시 정착시키고, 언마운트 시 전역 모션 속성을 회수한다.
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
      clearMotion(false);
    };
  }, [settleSpring, clearMotion]);

  if (!shouldRender || surface === null) return null;

  const isEnteringOrClosing = !surfaceChanged && effectiveOpen !== prevContextRef.current.open;
  const instantTransition = prefersReducedMotion()
    || isViewportResizing()
    || split.dragging
    || (!effectiveOpen && immediateCollapseRef.current)
    || typeof requestAnimationFrame !== "function";
  const renderAnimating = !surfaceChanged && (springRef.current.active || (isEnteringOrClosing && !instantTransition));
  const renderP = surfaceChanged
    ? (effectiveOpen ? 1 : 0)
    : (renderAnimating ? springRef.current.p : (effectiveOpen ? 1 : 0));
  const closing = !effectiveOpen;
  const holdClosedRender = !surfaceChanged && !renderAnimating && renderP <= 0;
  const lockMotionRender = renderAnimating || holdClosedRender;
  const openingGuardRender = renderAnimating && effectiveOpen && renderP < OPENING_POINTER_GUARD_THRESHOLD;

  const preparingRender = !surfaceChanged && springRef.current.preparing;
  const splitStyle: CSSProperties | undefined = preparingRender
    ? { width: "0px" }
    : renderAnimating
      ? { width: `${renderP * settledSplitWidth}px` }
      : holdClosedRender
        ? { width: "0px" }
        : undefined;
  const trackStyle: CSSProperties | undefined = preparingRender
    ? { width: `${settledSplitWidth}px` }
    : renderAnimating
      ? { width: `${settledSplitWidth}px`, opacity: columnSplitOpacity(renderP) }
      : holdClosedRender
        ? { width: `${settledSplitWidth}px`, opacity: 0 }
        : undefined;

  return (
    <div
      ref={splitRef}
      className={`browser-column-split${split.dragging ? " is-resizing" : ""}${lockMotionRender ? " is-animating" : ""}`}
      style={splitStyle}
      data-browser-column={effectiveOpen ? "open" : "closing"}
      data-preparing={preparingRender ? "true" : undefined}
      data-closing={closing ? "true" : undefined}
      data-opening-guard={openingGuardRender ? "true" : undefined}
      aria-hidden={closing ? "true" : undefined}
    >
      <div
        ref={trackRef}
        className="browser-column-split-track"
        style={trackStyle}
      >
        <ColumnSplitDivider
          label={dividerLabel}
          split={split}
          className="browser-column-divider"
        />
        <div
          ref={hostRef}
          className="browser-column-host"
          data-browser-surface-id={surface.surfaceId}
          style={{ width: `${split.effectiveWidth}px` }}
        />
      </div>
    </div>
  );
}

/**
 * `App` 최상위 수평 분할에서 콘솔 본문 오른쪽에 프롭 없이 한 줄로 꽂는 호스트 컴포넌트(계약 6.4).
 * - `slots.pages === null`이거나 활성 서버가 없으면 아무것도 그리지 않고 어떤 리스너도 걸지 않는다(웹 0px).
 * - 표면 식별(`PageSurface`)은 `resolveActiveBrowserPageSurface()` 한 곳에서 활성 서버의 `connectionId`로 정한다.
 */
export function BrowserColumnHost(): ReactElement | null {
  const pages = useOptionalScreenSlots()?.pages ?? null;
  const surface = resolveActiveBrowserPageSurface();
  if (pages === null || surface === null) return null;
  return <MountedBrowserColumnHost pages={pages} surface={surface} />;
}

function MountedBrowserColumnHost({
  pages,
  surface,
}: {
  readonly pages: PageSlot;
  readonly surface: PageSurface;
}): ReactElement | null {
  const open = useBrowserColumnOpen(surface);
  const widthStorage = useOptionalScreenStorage()?.device ?? null;
  const dividerLabel = getBrowserT(useConsoleLocale())("terminal.browser.resizeColumn");
  const { connectionId, surfaceId } = surface;
  const handleOpenChange = useCallback(
    (next: boolean) => {
      setBrowserColumnOpen({ connectionId, surfaceId }, next);
    },
    [connectionId, surfaceId],
  );
  return (
    <BrowserColumn
      pages={pages}
      surface={surface}
      open={open}
      onOpenChange={handleOpenChange}
      widthStorage={widthStorage}
      dividerLabel={dividerLabel}
    />
  );
}
