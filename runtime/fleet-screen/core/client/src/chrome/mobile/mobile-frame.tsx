import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { commodoreListLoaded, subscribeCommodoreList, useMobileCommodoreSelection } from "../../../../../features/commodore/client/commodore-list.js";

import { forgetReportedMobileChrome, forgetReportedMobileEdge, reportMobileEdge } from "../../integration/mobile-appearance-store.js";
import { useConsoleLocale, useT } from "../../i18n/index.js";
import { focusObjective } from "../../integration/store.js";
import type { ConsoleState } from "../../integration/types.js";
import { useOptionalActiveServerStore, useOptionalScreenSlots, useOptionalSlotValue } from "../../runtime/screen-context.js";
import { useRailEntries } from "../pane/pane-registry.js";
import { resolveMobileSplitWidth, type MobileSplitViewport } from "./mobile-fold-layout.js";
import { MobileFoldWidth } from "./mobile-fold-list.js";
import { MobileAttentionProvider } from "./mobile-attention.js";
import { mobileHomeCommodoreId, useMobileAttention, useMobileDestinationBindings } from "./mobile-destinations.js";
import { MobileRequestBanner } from "./mobile-request-banner.js";
import { MobileToastHost } from "./mobile-toast.js";
import { MobileSheetHost } from "./mobile-sheet-host.js";
import { MobileChoicePopup, MobileCoordinateChoice, MobileModelChoice } from "./mobile-choice-popup.js";
import { reportShellChrome } from "./mobile-chrome.js";
import { openMobileChoice, useMobileChoice } from "./mobile-choice-store.js";
import { installMobilePressFeedback } from "./mobile-input-modality.js";
import { openMobileInput } from "./mobile-input-sheet.js";
import { openMobileSubScreen } from "./mobile-subscreen-store.js";
import { MobileSettingsHostContext } from "../../../../../features/settings/client/mobile-host.js";
import { useChromeHeightProperty } from "@fleet-console/ui/react";
import { MobileTopBar } from "./mobile-top-bar.js";
import { MobileBarActiveContext } from "./mobile-bar-context.js";
import { installMobileBackBridge } from "./mobile-back.js";
import {
  MOBILE_EDGE_GUARD_PX,
  MOBILE_MOTION_MS,
  beginDrawerEdgeDrag,
  clearDrawerEdgeDrag,
  finishDrawerEdgeDrag,
  isMobileReducedMotion,
  spawnFrozenExitGhost,
  updateDrawerEdgeDrag,
} from "./mobile-motion.js";
import { openMobileDrawer } from "./mobile-shortcut-sheet.js";
import { closeMobileConversationInfo, closeMobileObjective, readMobileObjectiveId } from "./mobile-objective-url.js";
import { installMobileHistory } from "./mobile-history.js";
import { consumeMobileReturnDestination, consumeMobileSettingsReturn, getLiveMobileBar, getMobileDestination, getMobileSheetStack, useMobileBar, useMobileDestination, useMobileSheetStack, registerMobileDestinationEntries, setMobileDestination, setMobileSplitWidth, syncMobileDestinationUrl } from "./mobile-store.js";
import { ledgerObjectiveId, openLedger } from "../../../../../features/execution/client/agent/chat/group/index.js";
import "../../styles/mobile.css";
import "./mobile-transition.css";

const EDITABLE_INPUT_SELECTOR = 'textarea, input:not([type="button"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="submit"]):not([type="reset"]):not([type="file"]), [contenteditable="true"]';
const SOFT_KEYBOARD_MIN_INSET_PX = 100;

function isEditableFocused(frame: HTMLElement): boolean {
  const active = frame.ownerDocument.activeElement;
  return active instanceof HTMLElement && frame.contains(active) && active.matches(EDITABLE_INPUT_SELECTOR);
}

function visibleViewportHeight(frame: HTMLElement): number {
  const frameHeight = frame.clientHeight;
  const vv = frame.ownerDocument.defaultView?.visualViewport;
  if (!vv || vv.scale > 1.05) return frameHeight;
  return Math.min(frameHeight, vv.height);
}

/**
 * The native shell reduces the WebView itself for a docked soft keyboard (and mobile browsers
 * shrink visualViewport). Remember the full height at this width so mobile chrome hides only
 * while a soft keyboard is actually shown: dismissing the IME on Android keeps DOM focus on
 * the field, and focusing with a hardware keyboard must not collapse chrome. Rotating with the
 * keyboard open can land directly on a shrunken viewport, so the full height is kept per width.
 */
export function observeMobileKeyboardViewport(
  frame: HTMLElement,
  onViewport?: (viewport: MobileSplitViewport) => void,
): () => void {
  if (typeof ResizeObserver === "undefined") return () => undefined;
  const fullHeights = new Map<number, number>();
  let width = frame.clientWidth;
  let fullHeight = visibleViewportHeight(frame);
  let keyboardOpen = false;
  let reportedWidth = -1;
  let reportedHeight = -1;
  const docEl = frame.ownerDocument.documentElement;
  const reportViewport = () => {
    if (!onViewport) return;
    if (width <= 0 || fullHeight <= 0) return;
    if (width === reportedWidth && fullHeight === reportedHeight) return;
    reportedWidth = width;
    reportedHeight = fullHeight;
    onViewport({ width, height: fullHeight });
  };
  const syncInputFocusAttrs = () => {
    const active = frame.ownerDocument.activeElement;
    const isShortGroup = active instanceof Element && frame.contains(active)
      && active.matches('.group-chat-dock :is(textarea, input, [contenteditable="true"])');
    const isFoldCm = active instanceof Element && frame.contains(active)
      && active.matches('.objectives-cm-dock [contenteditable="true"]');
    frame.toggleAttribute("data-short-group-focus", isShortGroup);
    frame.toggleAttribute("data-fold-cm-focus", isFoldCm);
  };
  const measure = () => {
    const height = frame.clientHeight;
    const visibleHeight = visibleViewportHeight(frame);
    const editableFocused = isEditableFocused(frame);
    if (frame.clientWidth !== width) {
      fullHeights.set(width, fullHeight);
      width = frame.clientWidth;
      fullHeight = Math.max(visibleHeight, fullHeights.get(width) ?? 0);
      keyboardOpen = false;
    } else if (!editableFocused && !keyboardOpen) {
      fullHeight = visibleHeight;
    } else {
      fullHeight = Math.max(visibleHeight, fullHeight);
    }
    const shrunk = fullHeight - visibleHeight >= SOFT_KEYBOARD_MIN_INSET_PX;
    keyboardOpen = shrunk && (editableFocused || keyboardOpen);
    frame.toggleAttribute("data-soft-keyboard", keyboardOpen);
    docEl.toggleAttribute("data-mobile-soft-keyboard", keyboardOpen);
    frame.toggleAttribute("data-short-input-viewport", width > fullHeight && height <= 240 && fullHeight - height >= SOFT_KEYBOARD_MIN_INSET_PX);
    syncInputFocusAttrs();
    reportViewport();
  };
  measure();
  const observer = new ResizeObserver(measure);
  observer.observe(frame);
  const vv = frame.ownerDocument.defaultView?.visualViewport;
  vv?.addEventListener("resize", measure);
  frame.addEventListener("focusin", measure);
  frame.addEventListener("focusout", syncInputFocusAttrs);
  return () => {
    observer.disconnect();
    vv?.removeEventListener("resize", measure);
    frame.removeEventListener("focusin", measure);
    frame.removeEventListener("focusout", syncInputFocusAttrs);
    frame.removeAttribute("data-soft-keyboard");
    docEl.removeAttribute("data-mobile-soft-keyboard");
    frame.removeAttribute("data-short-input-viewport");
    frame.removeAttribute("data-short-group-focus");
    frame.removeAttribute("data-fold-cm-focus");
  };
}

/**
 * 모바일 배치의 틀: 상단 막대 · 화면(라우트) · 하단 시트. 탭 막대와 드로어는 없다 — 홈(사령관 목록)이 루트이고, 목적지는 홈의
 * 바로가기 시트가 연다. 「확인 필요」를 여기서 한 번 계산해 바로가기 건수·전체 화면·요청 배너가 같은 행을 읽게 한다.
 */
export function MobileFrame({ state, bands, children }: { readonly state: ConsoleState; readonly bands: ReactNode; readonly children: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const bindings = useRailEntries();
  const locale = useConsoleLocale();
  const { rows } = useMobileAttention(state);
  const destination = useMobileDestination();
  const foldWindow = useOptionalSlotValue(useOptionalScreenSlots()?.shell.foldWindow ?? null, null);
  const [viewportSize, setViewportSize] = useState<MobileSplitViewport | null>(null);
  const listWidth = resolveMobileSplitWidth(foldWindow ?? viewportSize);
  const selectedCommodoreId = useMobileCommodoreSelection();
  const commodoresLoaded = useSyncExternalStore(subscribeCommodoreList, commodoreListLoaded, commodoreListLoaded);

  // 저장된 선택을 확인하기 전에는 기다린다. 고른 사령관이 없으면 빈 화면 대신 홈 목록에서 고르게 한다.
  useEffect(() => {
    if (!commodoresLoaded || selectedCommodoreId !== null) return;
    const current = getMobileDestination();
    if (current.kind !== "plugin" || current.entryId !== "commodore" || current.params?.commodoreId) return;
    setMobileDestination({ kind: "home" });
    closeMobileObjective(false);
  }, [commodoresLoaded, destination, selectedCommodoreId]);

  // 목적지로 선언된 레일 엔트리를 스토어에 알린다 — 그 id를 연 요청(플러그인의 rail.open 등)은 시트가 아니라 화면이 된다.
  const shownDestinations = useMobileDestinationBindings(bindings, mobileHomeCommodoreId());
  const destinationIds = useMemo(() => new Set(shownDestinations.map((binding) => binding.entry.id)), [shownDestinations]);
  registerMobileDestinationEntries(destinationIds);
  // 보고 있던 목적지가 `shown`에서 거둬지면(실험 기능을 끔·Theater 전환) 막다른 길이 되지 않게 홈으로 돌려보낸다.
  useEffect(() => {
    if (destination.kind !== "plugin") return;
    const entryId = destination.entryId;
    const binding = bindings.find((candidate) => candidate.entry.id === entryId);
    // 레지스트리에 없는 id(옛 주소·지워진 플러그인)는 빈 화면이 아니라 홈이다 — 레지스트리는 앱이 마운트되기 전에 만들어져 있다.
    if (bindings.length > 0 && binding === undefined) { setMobileDestination({ kind: "home" }); return; }
    const declared = binding?.entry.mobile?.destination?.shown;
    if (declared !== undefined && !destinationIds.has(entryId)) setMobileDestination({ kind: "home" });
  }, [bindings, destination, destinationIds]);

  const activeServerKey = useOptionalActiveServerStore()?.id ?? "__standalone__";
  const path = location.pathname.replace(/\/+$/, "");
  // 라우트 이동(replace)이 주소의 `?dest=`를 지울 수 있다 — `/objectives`에 정착한 뒤에만 목적지를 주소에 다시 적는다(새로고침 복원용).
  useEffect(() => { if (path === "/objectives") syncMobileDestinationUrl(); }, [path, destination]);
  useLayoutEffect(() => {
    const docEl = document.documentElement;
    const isSettings = path === "/settings";
    docEl.toggleAttribute("data-mobile-settings-open", isSettings);
    return () => { docEl.removeAttribute("data-mobile-settings-open"); };
  }, [path]);

  // 뒤로가 마지막 가드에 닿으면 — 설정에서는 원위치(`/objectives` + 저장된 쿼리)로, 열린 Objective이나 홈이 아닌 목적지 루트이면 대화 목록(홈)으로 돌아간다(S-51 3).
  // 대화 목록이 루트다(4): 앱이면 false를 돌려 앱 기본(Console 목록)에 맡기고, 브라우저는 가드 두 칸을 넘어 이전 페이지로 간다.
  const backRef = useRef<() => boolean>(() => false);
  backRef.current = () => {
    if (path === "/settings") {
      const returnSearch = consumeMobileSettingsReturn();
      navigate({ pathname: "/objectives", search: returnSearch ?? "" }, { replace: true });
      return true;
    }
    const currentDest = getMobileDestination();
    if (path !== "/objectives" || currentDest.kind !== "home") {
      if (currentDest.kind === "info") closeMobileConversationInfo();
      else {
        const returnTo = currentDest.kind === "plugin" && currentDest.entryId === "objectives" ? consumeMobileReturnDestination() : null;
        setMobileDestination(returnTo ?? { kind: "home" });
      }
      if (path !== "/objectives") navigate("/objectives", { replace: true });
      return true;
    }
    const objectiveId = readMobileObjectiveId();
    if (objectiveId !== null) {
      if (ledgerObjectiveId(objectiveId) !== null) { openLedger(objectiveId, null); return true; }
      closeMobileObjective();
      return true;
    }
    return false;
  };
  // 이전 항목이 없는 새 탭은 [가드][루트] 두 칸뿐이라 go(-2)가 범위를 벗어난다 — 나갈 곳이 없으면 닫기만 시도하고 페이지에 남는다.
  useEffect(() => installMobileHistory(() => { if (backRef.current()) return; if (window.history.length > 2) window.history.go(-2); else window.close(); }), []);
  // 앱의 하드웨어 뒤로: 같은 우선순위를 함수 호출로 받는다(history.back을 따로 쓰지 않는다).
  useEffect(() => installMobileBackBridge(() => backRef.current()), []);

  // 시스템 바 색(S-03): 시트가 열리면 아래가 시트 면. 앱이면 네이티브가 칠하고 브라우저는 무시한다.
  const topSheetKind = useMobileSheetStack().at(-1)?.kind;
  const t = useT();
  const settingsHost = useMemo(() => ({ moreLabel: t("mobile.settings.more"), openChoice: openMobileChoice, openInput: openMobileInput, openSubScreen: openMobileSubScreen, ModelChoice: MobileModelChoice, CoordinateChoice: MobileCoordinateChoice }), [t]);
  const connection = state.connection;
  const choiceOpen = useMobileChoice() !== null;
  const reportChrome = reportShellChrome;
  const reportChromeRef = useRef(reportChrome);
  reportChromeRef.current = reportChrome;
  // 엣지투엣지 opt-in도 같은 흐름으로: 첫 마운트·겹침 변화에 보내고, 재연결·페이지 복귀에 다시 보낸다(계약 §2).
  const reportFrameChrome = () => { reportChromeRef.current(); reportMobileEdge(); };
  const forgetFrameChrome = () => { forgetReportedMobileChrome(); forgetReportedMobileEdge(); };
  useEffect(() => { reportFrameChrome(); }, [topSheetKind, choiceOpen]);
  // 재연결·페이지 복귀 뒤에는 지금 겹침 상태를 앱에 다시 알린다(NV-7) — 앱이 상태 바를 되돌려 놓았을 수 있다.
  useEffect(() => {
    if (connection !== "live") return;
    forgetFrameChrome();
    reportFrameChrome();
  }, [connection]);
  useEffect(() => {
    const resend = () => { if (document.visibilityState === "hidden") return; forgetFrameChrome(); reportFrameChrome(); };
    window.addEventListener("pageshow", resend);
    document.addEventListener("visibilitychange", resend);
    return () => { window.removeEventListener("pageshow", resend); document.removeEventListener("visibilitychange", resend); };
  }, []);

  // 상단 막대와 연결·상태 띠는 화면 위에 떠 있다 — 본문은 그 뒤로 흐르고, 화면의 스크롤 영역은 이 높이(`--m-chrome-top`)만큼 위를 비운다.
  // 막대 상태도 구독해, 화면이 막대를 올리거나 숨기는 커밋에 이 틀도 서서 그 그림에서 바로 다시 잰다(다음 프레임으로 미루지 않는다).
  const bar = useMobileBar();
  const frameRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  useChromeHeightProperty(headRef, frameRef, "--m-chrome-top");
  // 접기 전부터 쓰던 입력창에만 짧은 커버의 여백 보정을 이어 준다. 면 수는 현재 슬롯만 따른다.
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const clear = () => frame.removeAttribute("data-fold-input");
    if (foldWindow) frame.setAttribute("data-fold-input", "");
    else if (!isEditableFocused(frame)) clear();
    else frame.addEventListener("focusout", clear, { once: true });
    return () => frame.removeEventListener("focusout", clear);
  }, [foldWindow]);
  useLayoutEffect(() => {
    setMobileSplitWidth(listWidth);
  }, [listWidth]);
  useEffect(() => () => setMobileSplitWidth(null), []);
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    return observeMobileKeyboardViewport(frame, (next) => {
      setViewportSize((prev) => (prev && prev.width === next.width && prev.height === next.height ? prev : next));
    });
  }, []);
  useEffect(() => installMobilePressFeedback(), []);

  // Left-edge finger-following drag to open the navigation drawer.
  const drawerEdgeStateRef = useRef({ path, listWidth, choiceOpen });
  drawerEdgeStateRef.current = { path, listWidth, choiceOpen };
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const SLOP = 10;
    let drag: {
      readonly pointerId: number;
      readonly startX: number;
      readonly startY: number;
      readonly frameLeft: number;
      readonly drawerWidth: number;
      locked: "pending" | "open" | "cancel";
      lastX: number;
      lastTime: number;
      velocityX: number;
      openPx: number;
    } | null = null;
    let fallbackTimer: number | null = null;

    const onTouchMove = (event: TouchEvent) => {
      if (drag?.locked === "open" && event.cancelable) event.preventDefault();
    };

    const detach = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      frame.removeEventListener("touchmove", onTouchMove);
    };

    const end = (cancelled: boolean) => {
      const current = drag;
      drag = null;
      detach();
      if (!current || current.locked !== "open") return;
      const shouldOpen = !cancelled && (
        current.openPx >= current.drawerWidth * 0.28
        || (current.velocityX > 0.35 && current.openPx >= 24)
      );
      finishDrawerEdgeDrag(shouldOpen ? "open" : "close");
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
      fallbackTimer = window.setTimeout(() => {
        fallbackTimer = null;
        clearDrawerEdgeDrag();
      }, MOBILE_MOTION_MS.drawer + 120);
    };

    const onMove = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (drag.locked === "pending") {
        if (Math.hypot(dx, dy) < SLOP) return;
        if (dx <= 0 || Math.abs(dy) >= dx * 0.85) {
          drag.locked = "cancel";
          drag = null;
          detach();
          return;
        }
        drag.locked = "open";
        drag.openPx = Math.max(0, Math.min(drag.drawerWidth, dx));
        beginDrawerEdgeDrag(drag.drawerWidth, drag.openPx);
        openMobileDrawer();
        return;
      }
      if (drag.locked !== "open") return;
      const now = event.timeStamp || performance.now();
      const dt = Math.max(1, now - drag.lastTime);
      const inst = (event.clientX - drag.lastX) / dt;
      drag.velocityX = drag.velocityX * 0.45 + inst * 0.55;
      drag.lastX = event.clientX;
      drag.lastTime = now;
      drag.openPx = Math.max(0, Math.min(drag.drawerWidth, event.clientX - drag.frameLeft));
      updateDrawerEdgeDrag(drag.openPx);
    };

    const onUp = (event: PointerEvent) => {
      if (drag?.pointerId !== event.pointerId) return;
      end(false);
    };
    const onCancel = (event: PointerEvent) => {
      if (drag?.pointerId !== event.pointerId) return;
      end(true);
    };

    const onDown = (event: PointerEvent) => {
      if (drag !== null) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (event.isPrimary === false) return;
      // Fast O(1) guard: 98% of taps are outside the left edge, skip DOM/layout reads completely.
      if (event.clientX > MOBILE_EDGE_GUARD_PX + 24) return;
      const { path: currentPath, listWidth: currentListWidth, choiceOpen: currentChoiceOpen } = drawerEdgeStateRef.current;
      if (currentPath !== "/objectives" || currentListWidth !== null || currentChoiceOpen) return;
      if (getMobileSheetStack().length > 0) return;
      if (frame.hasAttribute("data-soft-keyboard")) return;
      if (document.querySelector('[aria-modal="true"]:not([hidden])')) return;

      const dest = getMobileDestination();
      const liveBar = getLiveMobileBar();
      const drawerReachable = liveBar?.leading === "menu"
        || (liveBar?.hidden === true && dest.kind === "home" && readMobileObjectiveId() === null);
      if (!drawerReachable) return;

      const rect = frame.getBoundingClientRect();
      const localX = event.clientX - rect.left;
      if (localX < 0 || localX > MOBILE_EDGE_GUARD_PX) return;

      const drawerWidth = Math.min(Math.max(200, rect.width - 28), 388);
      const now = event.timeStamp || performance.now();
      drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        frameLeft: rect.left,
        drawerWidth,
        locked: "pending",
        lastX: event.clientX,
        lastTime: now,
        velocityX: 0,
        openPx: 0,
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      frame.addEventListener("touchmove", onTouchMove, { passive: false });
    };

    frame.addEventListener("pointerdown", onDown);
    return () => {
      detach();
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
      clearDrawerEdgeDrag();
      frame.removeEventListener("pointerdown", onDown);
    };
  }, []);

  const openObjective = (objectiveId: string) => {
    setMobileDestination({ kind: "home" });
    if (path !== "/objectives") navigate("/objectives");
    focusObjective(objectiveId);
  };

  return (
    <MobileSettingsHostContext.Provider value={settingsHost}>
    <MobileAttentionProvider rows={rows}>
      <div ref={frameRef} className="mobile-frame" lang={locale}
        data-fold-split={listWidth !== null && path !== "/settings" ? "" : undefined}
        style={listWidth === null ? undefined : { "--m-fold-list-width": `${listWidth}px` } as CSSProperties}>
        <div ref={headRef} className="mobile-frame-head" data-bar-surface={bar?.surface}>
          <MobileTopBar />
          {/* 연결·상태 띠는 상단 막대 바로 아래에 선다(S-34). */}
          {bands}
        </div>
        <MobileFoldWidth.Provider value={listWidth}>{children}</MobileFoldWidth.Provider>
        <MobileRequestBanner
          key={activeServerKey}
          state={state}
          viewingObjectiveId={path === "/objectives" && (destination.kind === "home" || destination.kind === "info") ? state.activeObjectiveId : null}
          onOpen={openObjective}
        />
        <MobileSheetHost state={state} />
        <MobileChoicePopup />
        <MobileToastHost />
      </div>
    </MobileAttentionProvider>
    </MobileSettingsHostContext.Provider>
  );
}

/**
 * Two-layer mobile route stack for `/objectives` <-> `/settings`.
 * Keeps `/objectives` mounted (scroll & draft preserved, inert, bar-inactive) while `/settings`
 * slides in from the right, and spawns a frozen static ghost on exit so `/settings` unmounts
 * immediately (releasing its back-layers) while visually sliding back out to the right.
 */
export function MobileRouteStage({
  isSettings,
  activeServerKey,
  objectives,
  settings,
}: {
  readonly isSettings: boolean;
  readonly activeServerKey: string;
  readonly objectives: ReactNode;
  readonly settings: ReactNode;
}) {
  const stackRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const ghostCancelRef = useRef<(() => void) | null>(null);
  const committedRef = useRef<{ readonly isSettings: boolean; readonly serverKey: string }>({
    isSettings,
    serverKey: activeServerKey,
  });
  const latestRef = useRef<{ readonly isSettings: boolean; readonly serverKey: string }>({
    isSettings,
    serverKey: activeServerKey,
  });
  latestRef.current = { isSettings, serverKey: activeServerKey };

  // Derived strictly from committed state (no setState during render so layout cleanups never miss transitions).
  const sameServer = committedRef.current.serverKey === activeServerKey;
  const animateEnter = sameServer && !committedRef.current.isSettings && isSettings;
  const [returning, setReturning] = useState(false);

  useLayoutEffect(() => {
    const stack = stackRef.current;
    const overlay = overlayRef.current;
    const prev = committedRef.current;
    committedRef.current = { isSettings, serverKey: activeServerKey };

    if (prev.serverKey !== activeServerKey || isSettings) {
      ghostCancelRef.current?.();
      ghostCancelRef.current = null;
      setReturning(false);
    } else if (prev.isSettings && !isSettings) {
      setReturning(true);
    }

    if (!isSettings || !stack || !overlay) return;
    const mountedServerKey = activeServerKey;
    return () => {
      if (latestRef.current.serverKey !== mountedServerKey) return;
      if (latestRef.current.isSettings) return;
      ghostCancelRef.current?.();
      ghostCancelRef.current = spawnFrozenExitGhost(
        stack,
        overlay,
        "mobile-route-overlay is-exit",
        MOBILE_MOTION_MS.pop,
      );
    };
  }, [isSettings, activeServerKey]);

  useEffect(() => () => {
    ghostCancelRef.current?.();
    ghostCancelRef.current = null;
  }, [activeServerKey]);

  useEffect(() => {
    if (!returning) return;
    const duration = isMobileReducedMotion() ? MOBILE_MOTION_MS.reducedFade : MOBILE_MOTION_MS.pop;
    const timer = window.setTimeout(() => setReturning(false), duration + 30);
    return () => window.clearTimeout(timer);
  }, [returning]);

  return (
    <div ref={stackRef} className="mobile-route-stack">
      <div
        className={`mobile-route-base${isSettings ? " is-covered" : ""}${returning ? " is-returning" : ""}`}
        aria-hidden={isSettings || undefined}
        inert={isSettings ? true : undefined}
      >
        <MobileBarActiveContext.Provider value={!isSettings}>
          {objectives}
        </MobileBarActiveContext.Provider>
      </div>
      {isSettings ? (
        <div ref={overlayRef} className={`mobile-route-overlay${animateEnter ? " is-enter" : ""}`}>
          {settings}
        </div>
      ) : null}
    </div>
  );
}
