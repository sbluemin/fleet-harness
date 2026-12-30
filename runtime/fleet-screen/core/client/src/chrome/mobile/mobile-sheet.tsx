import { PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId, type PopupDismissReason } from "@fleet-console/ui/popup-layer";
import { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";

import { useT } from "../../i18n/index.js";
import { MobileIcon } from "./mobile-icons.js";
import { openedByKeyboard } from "./mobile-input-modality.js";
import { clearDrawerEdgeDrag, getDrawerEdgeDrag, isMobileReducedMotion, MOBILE_MOTION_MS, subscribeDrawerEdgeDrag } from "./mobile-motion.js";
import "./mobile-overlay-motion.css";

const DRAG_START = 6;
const BOTTOM_DRAG_CLOSE_PX = 100;
const DRAWER_DRAG_CLOSE_RATIO = 0.28;
const FLICK_VELOCITY_PX_MS = 0.45;
const SHEET_EXIT_MS = 220;

type DragMotionState =
  | { readonly phase: "idle" }
  | { readonly phase: "dragging" }
  | { readonly phase: "settling-open" }
  | { readonly phase: "settling-close" };

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("button, a, input, textarea, select, [role='button']") !== null;
}

/**
 * 하단 시트·좌측 드로어 공통 골격. 스크림·손잡이/제목 끌어내리기(하단)·좌측 가장자리/패널 추종 드래그(드로어)·
 * 머리(제목 가운데, 오른쪽 닫기)·스크롤 본문·발을 소유하고, 시트 종류마다 본문과 발만 채운다.
 * 시트에서 다른 시트를 열면(`pushMobileSheet`) 쌓이고, 닫기·스크림·끌어내리기는 앞 시트로 돌아간다 —
 * 동작을 끝내는 버튼은 `closeMobileSheets`로 모두 닫는다.
 */
export function MobileSheet({ title, ariaLabel, labelledBy, onClose, full = false, direction = "bottom", footer, children, className, focusInputOnTouch = true, dismissible = true, scrimDismissible = true, describedBy }: {
  readonly title?: ReactNode;
  readonly ariaLabel?: string;
  /** 제목 없이 여는 시트가 질문을 가리키는 자리 — 확인 시트가 질문 한 문장을 가리킨다. */
  readonly labelledBy?: string;
  readonly dismissible?: boolean;
  readonly scrimDismissible?: boolean;
  readonly describedBy?: string;
  /** 닫기·스크림·끌어내리기·뒤로가 부른다. 호출자는 보통 `popMobileSheet`를 넘긴다. */
  readonly onClose: () => void;
  readonly full?: boolean;
  /** 시트 진입·드래그 축 — 기본은 아래에서 올라오는 바텀시트, `"left"`는 좌측 탐색 드로어. */
  readonly direction?: "bottom" | "left";
  readonly footer?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
  /** 터치로 열 때 첫 입력칸에 포커스를 줄지. 글을 쓰러 여는 시트는 기본(true)이고, 목록을 고르는 시트(폴더)는 false라 키보드가 목록을 가리지 않는다. */
  readonly focusInputOnTouch?: boolean;
}) {
  const t = useT();
  const layerId = usePopupLayerId();
  const [leaving, setLeaving] = useState(false);
  const [entered, setEntered] = useState(() => direction === "left" && getDrawerEdgeDrag().active);
  const [dragMotion, setDragMotion] = useState<DragMotionState>({ phase: "idle" });
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    size: number;
    lastPos: number;
    lastTime: number;
    velocity: number;
    lock: "none" | "drag" | "scroll";
    captured: boolean;
  } | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const leaveTimerRef = useRef<number | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);

  // Only re-render on edge-drag phase transitions; per-frame translateX/opacity updates write directly to DOM.
  const [edgePhase, setEdgePhase] = useState<{ readonly active: boolean; readonly settle: "open" | "close" | null }>(() => {
    if (direction !== "left") return { active: false, settle: null };
    const snap = getDrawerEdgeDrag();
    return { active: snap.active, settle: snap.settle };
  });
  const edgeActive = direction === "left" && edgePhase.active;
  const edgeSettle = direction === "left" ? edgePhase.settle : null;

  useEffect(() => {
    if (direction !== "left") return;
    let cachedWidth = 0;
    const apply = () => {
      const snap = getDrawerEdgeDrag();
      setEdgePhase((prev) => (prev.active === snap.active && prev.settle === snap.settle ? prev : { active: snap.active, settle: snap.settle }));
      if (!snap.active) {
        cachedWidth = 0;
        return;
      }
      const panel = panelRef.current;
      const scrim = scrimRef.current;
      if (panel) {
        if (cachedWidth <= 0) cachedWidth = panel.offsetWidth || snap.width;
        const tx = Math.min(0, snap.openPx - cachedWidth);
        panel.style.transform = `translate3d(${tx}px, 0, 0)`;
      }
      if (scrim) scrim.style.opacity = String(snap.progress);
    };
    apply();
    return subscribeDrawerEdgeDrag(apply);
  }, [direction]);

  const titleId = useId();
  const dismissibleRef = useRef(dismissible); dismissibleRef.current = dismissible;
  const clearTimers = () => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  };
  const exitDurationMs = () => {
    if (isMobileReducedMotion()) return MOBILE_MOTION_MS.reducedFade;
    return SHEET_EXIT_MS;
  };
  const finish = () => {
    if (!dismissibleRef.current) return;
    if (leaveTimerRef.current !== null) return;
    setLeaving(true);
    leaveTimerRef.current = window.setTimeout(() => {
      leaveTimerRef.current = null;
      if (dismissibleRef.current) closeRef.current();
      else setLeaving(false);
    }, exitDurationMs());
  };
  const finishFromDrag = () => {
    if (!dismissibleRef.current) return;
    if (leaveTimerRef.current !== null) return;
    setDragMotion({ phase: "settling-close" });
    setLeaving(true);
    const delay = isMobileReducedMotion()
      ? MOBILE_MOTION_MS.reducedFade
      : direction === "left" ? SHEET_EXIT_MS : MOBILE_MOTION_MS.sheetOut;
    leaveTimerRef.current = window.setTimeout(() => {
      leaveTimerRef.current = null;
      if (dismissibleRef.current) closeRef.current();
      else {
        setLeaving(false);
        setDragMotion({ phase: "idle" });
      }
    }, delay);
  };
  const settleBackOpen = () => {
    setDragMotion({ phase: "settling-open" });
    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
    const delay = isMobileReducedMotion()
      ? MOBILE_MOTION_MS.reducedFade
      : direction === "left" ? MOBILE_MOTION_MS.drawer : MOBILE_MOTION_MS.sheetOut;
    settleTimerRef.current = window.setTimeout(() => {
      settleTimerRef.current = null;
      setDragMotion({ phase: "idle" });
    }, delay);
  };
  const closeImmediately = () => {
    clearTimers();
    if (direction === "left") clearDrawerEdgeDrag();
    closeRef.current();
  };

  useEffect(() => clearTimers, []);

  // Once the initial enter animation finishes (or if a drag/edge-drag begins), freeze animation to
  // `none` so releasing a cancelled drag never replays the enter keyframe from off-screen.
  useEffect(() => {
    if (entered) return;
    const duration = isMobileReducedMotion() ? MOBILE_MOTION_MS.reducedFade : Math.max(MOBILE_MOTION_MS.sheetIn, MOBILE_MOTION_MS.drawer);
    const timer = window.setTimeout(() => setEntered(true), duration + 20);
    return () => window.clearTimeout(timer);
  }, [entered]);

  useEffect(() => {
    if (edgeActive && !entered) setEntered(true);
  }, [edgeActive, entered]);

  // 좌측 가장자리 손가락 추종 열기 정착 — 손을 떼면 현재 위치에서 열림(0) 또는 닫힘(-100%)으로 이어진다.
  useEffect(() => {
    if (direction !== "left" || edgeSettle === null) return;
    const duration = isMobileReducedMotion()
      ? MOBILE_MOTION_MS.reducedFade
      : edgeSettle === "open" ? MOBILE_MOTION_MS.drawer : SHEET_EXIT_MS;
    if (edgeSettle === "open") {
      const timer = window.setTimeout(() => {
        clearDrawerEdgeDrag();
      }, duration);
      return () => window.clearTimeout(timer);
    }
    setLeaving(true);
    const timer = window.setTimeout(() => {
      clearDrawerEdgeDrag();
      closeRef.current();
    }, duration);
    return () => window.clearTimeout(timer);
  }, [direction, edgeSettle]);

  // 열리면 첫 입력(없으면 첫 버튼)으로, 닫히면 연 손가락이 있던 곳으로 초점을 돌려 준다.
  // (뒤로 가기의 history 항목은 시트 하나하나가 아니라 호스트가 쌓인 시트 전체에 대해 하나만 든다.)
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // 입력칸은 터치로 열어도 포커스를 받는다(글을 쓰러 연 시트). 버튼으로는 키보드로 열었을 때만 옮긴다(PR-0c).
    const target = openedByKeyboard() ? "input, textarea, button:not(.mobile-sheet-close)" : focusInputOnTouch ? "input, textarea" : null;
    if (target) panelRef.current?.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
    return () => { opener?.focus?.({ preventScroll: true }); };
  }, []);

  // Esc·막 누름은 닫힘 애니메이션을 유지하고, 함대 이동·정지 덮개의 일괄 닫기(`dismissAllLayers` → "blur")는 즉시 닫는다.
  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: panelRef,
    outsidePolicy: "topmost",
    dismissOnOutsidePointer: scrimDismissible,
    dismissOnEscape: true,
    enabled: dismissible,
    onDismiss: (reason: PopupDismissReason) => {
      if (reason === "blur") {
        closeImmediately();
        return;
      }
      finish();
    },
  });

  // `aria-modal="true"` 시트가 하드웨어 키보드 Tab을 시트 안에 가둔다.
  // 첫 초점(터치 시 입력칸만, 키보드 시 첫 조작 요소)과 닫힘 시 opener 복귀는 위 효과가 그대로 소유한다(PR-0c).
  usePopupFocus({
    open: true,
    layerId,
    containerRef: panelRef,
    autoFocus: false,
    trapTab: true,
    restoreFocus: false,
  });

  // ── 하단 시트 끌어내리기 (손잡이 및 제목 줄) ──
  const onBottomPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (direction !== "bottom" || !dismissibleRef.current || leaving) return;
    if (event.currentTarget.classList.contains("mobile-sheet-title") && isInteractiveTarget(event.target)) return;
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      size: Math.max(180, panelRef.current?.offsetHeight ?? 420),
      lastPos: event.clientY,
      lastTime: performance.now(),
      velocity: 0,
      lock: "none",
      captured: false,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
      dragRef.current.captured = true;
    } catch { /* ignore capture error */ }
  };
  const onBottomPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || direction !== "bottom") return;
    const delta = event.clientY - drag.startY;
    if (drag.lock === "none") {
      if (Math.abs(delta) < DRAG_START) return;
      drag.lock = "drag";
      if (!entered) setEntered(true);
      setDragMotion({ phase: "dragging" });
    }
    const now = performance.now();
    const dt = now - drag.lastTime;
    if (dt > 0) {
      const instant = (event.clientY - drag.lastPos) / dt;
      drag.velocity = drag.velocity * 0.4 + instant * 0.6;
      drag.lastPos = event.clientY;
      drag.lastTime = now;
    }
    const offset = Math.max(0, delta);
    const opacity = Math.max(0, Math.min(1, 1 - offset / drag.size));
    if (panelRef.current) panelRef.current.style.transform = `translate3d(0, ${offset}px, 0)`;
    if (scrimRef.current) scrimRef.current.style.opacity = String(opacity);
  };
  const onBottomPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || drag.pointerId !== event.pointerId || direction !== "bottom") return;
    if (drag.lock !== "drag") return;
    const offset = Math.max(0, event.clientY - drag.startY);
    if (offset > BOTTOM_DRAG_CLOSE_PX || (offset > 24 && drag.velocity > FLICK_VELOCITY_PX_MS)) {
      finishFromDrag();
      return;
    }
    settleBackOpen();
  };

  // ── 좌측 드로어 손가락 추종 닫기 (패널 전체에서 왼쪽 스와이프, 세로 스크롤 우선 보호) ──
  const onDrawerPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (direction !== "left" || !dismissibleRef.current || leaving || edgeActive) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      size: Math.max(200, panelRef.current?.offsetWidth ?? 320),
      lastPos: event.clientX,
      lastTime: performance.now(),
      velocity: 0,
      lock: "none",
      captured: false,
    };
  };
  const onDrawerPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || direction !== "left") return;
    if (drag.lock === "scroll") return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (drag.lock === "none") {
      if (Math.abs(dx) < DRAG_START && Math.abs(dy) < DRAG_START) return;
      if (dx < 0 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        drag.lock = "drag";
        if (!entered) setEntered(true);
        setDragMotion({ phase: "dragging" });
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.captured = true;
        } catch { /* ignore capture error */ }
      } else {
        drag.lock = "scroll";
        return;
      }
    }
    const now = performance.now();
    const dt = now - drag.lastTime;
    if (dt > 0) {
      const instant = (drag.lastPos - event.clientX) / dt; // positive = leftward
      drag.velocity = drag.velocity * 0.4 + instant * 0.6;
      drag.lastPos = event.clientX;
      drag.lastTime = now;
    }
    const offset = Math.min(0, dx);
    const opacity = Math.max(0, Math.min(1, 1 + offset / drag.size));
    if (panelRef.current) panelRef.current.style.transform = `translate3d(${offset}px, 0, 0)`;
    if (scrimRef.current) scrimRef.current.style.opacity = String(opacity);
  };
  const onDrawerPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || drag.pointerId !== event.pointerId || direction !== "left") return;
    if (drag.captured) {
      try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    }
    if (drag.lock !== "drag") return;
    const offset = Math.min(0, event.clientX - drag.startX);
    if (-offset > drag.size * DRAWER_DRAG_CLOSE_RATIO || (-offset > 20 && drag.velocity > FLICK_VELOCITY_PX_MS)) {
      finishFromDrag();
      return;
    }
    settleBackOpen();
  };

  // ── 현재 프레임의 클래스·인라인 transform·스크림 opacity 계산 ──
  const isDragging = edgeActive || dragMotion.phase === "dragging";
  const isSettling = !edgeActive && (edgeSettle !== null || dragMotion.phase === "settling-open" || dragMotion.phase === "settling-close");
  const isLeavingState = leaving || edgeSettle === "close" || dragMotion.phase === "settling-close";

  let panelStyle: CSSProperties | undefined;
  let scrimStyle: CSSProperties | undefined;

  if (edgeActive) {
    const snap = getDrawerEdgeDrag();
    const width = panelRef.current?.offsetWidth || snap.width;
    const tx = Math.min(0, snap.openPx - width);
    panelStyle = { transform: `translate3d(${tx}px, 0, 0)` };
    scrimStyle = { opacity: snap.progress };
  } else if (edgeSettle === "open") {
    panelStyle = { transform: "translate3d(0px, 0, 0)" };
    scrimStyle = { opacity: 1 };
  } else if (edgeSettle === "close") {
    panelStyle = { transform: "translate3d(-100%, 0, 0)" };
    scrimStyle = { opacity: 0 };
  } else if (dragMotion.phase === "dragging") {
    // Preserve imperative DOM transform/opacity while dragging without React re-renders.
    panelStyle = undefined;
    scrimStyle = undefined;
  } else if (dragMotion.phase === "settling-open") {
    panelStyle = { transform: "translate3d(0px, 0, 0)" };
    scrimStyle = { opacity: 1 };
  } else if (dragMotion.phase === "settling-close") {
    panelStyle = { transform: direction === "left" ? "translate3d(-100%, 0, 0)" : "translate3d(0, 100%, 0)" };
    scrimStyle = { opacity: 0 };
  }

  const bottomDragHandlers = direction === "bottom" ? {
    onPointerDown: onBottomPointerDown,
    onPointerMove: onBottomPointerMove,
    onPointerUp: onBottomPointerUp,
    onPointerCancel: onBottomPointerUp,
  } : undefined;

  const drawerDragHandlers = direction === "left" ? {
    onPointerDown: onDrawerPointerDown,
    onPointerMove: onDrawerPointerMove,
    onPointerUp: onDrawerPointerUp,
    onPointerCancel: onDrawerPointerUp,
  } : undefined;

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div
        ref={scrimRef}
        className={`mobile-sheet-scrim${entered ? " is-entered" : ""}${isLeavingState ? " is-leaving" : ""}${isDragging ? " is-dragging" : ""}${isSettling ? " is-settling" : ""}`}
        data-sheet-direction={direction}
        style={scrimStyle}
        role="presentation"
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        className={`mobile-sheet${full ? " is-full" : ""}${entered ? " is-entered" : ""}${isLeavingState ? " is-leaving" : ""}${isDragging ? " is-dragging" : ""}${isSettling ? " is-settling" : ""}${className ? ` ${className}` : ""}`}
        data-sheet-direction={direction}
        style={panelStyle}
        role="dialog"
        data-host-surface="mobile-sheet"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : title ? titleId : labelledBy}
        aria-describedby={describedBy}
        {...drawerDragHandlers}
      >
        <div className="mobile-sheet-handle" {...bottomDragHandlers}><i /></div>
        {title ? (
          <div className={`mobile-sheet-title${direction === "bottom" && dismissible ? " is-draggable" : ""}`} {...bottomDragHandlers}>
            <span id={titleId}>{title}</span>
            <button type="button" className="mobile-sheet-close" disabled={!dismissible} onClick={finish} aria-label={t("mobile.sheet.close")}><MobileIcon name="x" size={20} /></button>
          </div>
        ) : null}
        <div className="mobile-sheet-body">{children}</div>
        {footer ? <div className="mobile-sheet-foot">{footer}</div> : null}
      </div>
    </PopupPortal>
  );
}
