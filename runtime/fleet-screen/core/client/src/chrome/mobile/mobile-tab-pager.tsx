import { useCallback, useContext, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

import { MobileBarActiveContext } from "./mobile-bar-context.js";
import { isMobileChoiceOpen } from "./mobile-choice-store.js";
import {
  MOBILE_EDGE_GUARD_PX,
  MOBILE_MOTION_MS,
  canScrollHorizontallyInDirection,
  isMobileReducedMotion,
} from "./mobile-motion.js";
import { getMobileSheetStack } from "./mobile-store.js";

export type PrimaryTabIndex = 0 | 1 | 2;

const SLOP_PX = 10;
const COMMIT_RATIO = 0.22;
const FLICK_VELOCITY_PX_PER_MS = 0.35;
const MIN_FLICK_DISTANCE_PX = 16;
const SNAP_BACK_MS = 220;

interface DragSession {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly startTarget: EventTarget | null;
  readonly width: number;
  readonly startTab: PrimaryTabIndex;
  readonly initialOffsetPx: number;
  lock: "pending" | "horizontal" | "vertical";
  lastX: number;
  lastTime: number;
  velocityX: number;
  appliedPx: number;
  neighborTab: PrimaryTabIndex | null;
}

function rubberBand(overshoot: number, width: number): number {
  const abs = Math.abs(overshoot);
  const damped = (abs * 0.24) / (1 + abs / Math.max(120, width * 0.6));
  return Math.sign(overshoot) * Math.min(64, damped);
}

function readTrackOffsetPx(track: HTMLElement, activeTab: PrimaryTabIndex, width: number): number {
  if (width <= 0 || typeof window === "undefined") return 0;
  const raw = window.getComputedStyle(track).transform;
  if (!raw || raw === "none") return 0;
  try {
    const matrix = new DOMMatrixReadOnly(raw);
    const restingPx = -activeTab * width;
    const diff = matrix.m41 - restingPx;
    return Number.isFinite(diff) ? diff : 0;
  } catch {
    return 0;
  }
}

function trackTransform(tab: PrimaryTabIndex, offsetPx = 0): string {
  const basePct = -(tab * (100 / 3));
  return offsetPx === 0
    ? `translate3d(${basePct}%, 0, 0)`
    : `translate3d(calc(${basePct}% + ${offsetPx.toFixed(2)}px), 0, 0)`;
}

/**
 * 3-tab horizontal pager for MobileShell primary tabs (Home · Conversation · More).
 *
 * - Keeps the bottom tab bar fixed while sliding only the body in tab order.
 * - Supports interactive 1:1 finger-following swipe, short-drag cancel/snap-back,
 *   both-end rubber-band resistance, vertical-scroll / horizontal-content / edge-back /
 *   drawer conflict prevention, and mid-flight tap/swipe interruption.
 */
export function MobileTabPager({
  activeTab,
  covered,
  swipeEnabled,
  onSelectTab,
  onDragProgress,
  onDragTargetChange,
  panes,
}: {
  readonly activeTab: PrimaryTabIndex;
  readonly covered: boolean;
  readonly swipeEnabled: boolean;
  readonly onSelectTab: (tab: PrimaryTabIndex) => boolean | void;
  readonly onDragProgress?: (progress: number | null) => void;
  readonly onDragTargetChange?: (neighbor: PrimaryTabIndex | null) => void;
  readonly panes: readonly [ReactNode, ReactNode, ReactNode];
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragSession | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const neighborClearTimerRef = useRef<number | null>(null);
  const animTimerRef = useRef<number | null>(null);
  const transitioningRef = useRef(false);
  const rectCacheRef = useRef<{ width: number; left: number; right: number } | null>(null);
  const prevTabRef = useRef<PrimaryTabIndex>(activeTab);
  const hasMountedRef = useRef(false);

  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const swipeEnabledRef = useRef(swipeEnabled);
  swipeEnabledRef.current = swipeEnabled;
  const onSelectTabRef = useRef(onSelectTab);
  onSelectTabRef.current = onSelectTab;
  const onDragProgressRef = useRef(onDragProgress);
  onDragProgressRef.current = onDragProgress;
  const onDragTargetChangeRef = useRef(onDragTargetChange);
  onDragTargetChangeRef.current = onDragTargetChange;

  const scheduleClearNeighbor = useCallback(() => {
    if (neighborClearTimerRef.current !== null) {
      window.clearTimeout(neighborClearTimerRef.current);
    }
    neighborClearTimerRef.current = window.setTimeout(() => {
      neighborClearTimerRef.current = null;
      onDragTargetChangeRef.current?.(null);
    }, MOBILE_MOTION_MS.tab + 40);
  }, []);

  const armClickSuppress = useCallback(() => {
    suppressClickRef.current = true;
    if (suppressTimerRef.current !== null) window.clearTimeout(suppressTimerRef.current);
    suppressTimerRef.current = window.setTimeout(() => {
      suppressTimerRef.current = null;
      suppressClickRef.current = false;
    }, 320);
  }, []);

  const armTrackAnimating = useCallback((durationMs: number) => {
    const track = trackRef.current;
    if (!track) return;
    if (animTimerRef.current !== null) window.clearTimeout(animTimerRef.current);
    if (durationMs <= 0) {
      transitioningRef.current = false;
      track.classList.remove("is-animating");
      animTimerRef.current = null;
      return;
    }
    transitioningRef.current = true;
    track.classList.add("is-animating");
    animTimerRef.current = window.setTimeout(() => {
      animTimerRef.current = null;
      transitioningRef.current = false;
      trackRef.current?.classList.remove("is-animating");
    }, durationMs + 40);
  }, []);

  // Synchronize track transform whenever `activeTab` changes (tap or swipe commit).
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const prevTab = prevTabRef.current;
    prevTabRef.current = activeTab;
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      track.style.transition = "none";
      track.style.transform = trackTransform(activeTab, 0);
      return;
    }
    if (dragRef.current?.lock === "horizontal") return;
    if (prevTab !== activeTab) {
      const reduced = isMobileReducedMotion();
      armTrackAnimating(reduced ? 0 : MOBILE_MOTION_MS.tab);
      track.style.transition = reduced
        ? "none"
        : `transform ${MOBILE_MOTION_MS.tab}ms cubic-bezier(0.22, 1, 0.36, 1)`;
      track.style.transform = trackTransform(activeTab, 0);
    }
  }, [activeTab, armTrackAnimating]);

  // Clean up any in-flight drag if the pager gets covered (sheet/detail/settings/server switch).
  useEffect(() => {
    if (!covered) return;
    const session = dragRef.current;
    if (session) {
      dragRef.current = null;
      onDragProgressRef.current?.(null);
      onDragTargetChangeRef.current?.(null);
      const track = trackRef.current;
      if (track) {
        track.style.transition = "none";
        track.style.transform = trackTransform(activeTabRef.current, 0);
      }
    }
  }, [covered]);

  useEffect(() => () => {
    if (suppressTimerRef.current !== null) window.clearTimeout(suppressTimerRef.current);
    if (neighborClearTimerRef.current !== null) window.clearTimeout(neighborClearTimerRef.current);
    if (animTimerRef.current !== null) window.clearTimeout(animTimerRef.current);
  }, []);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const invalidateRect = () => { rectCacheRef.current = null; };
    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(invalidateRect) : null;
    resizeObserver?.observe(viewport);

    // Prevent iOS WKWebView horizontal rubber-banding once horizontal tab swipe is locked.
    // Attached only during an active pointer drag so normal taps & vertical scrolls stay compositor-only.
    const onTouchMove = (event: TouchEvent) => {
      if (dragRef.current?.lock === "horizontal" && event.cancelable) {
        event.preventDefault();
      }
    };

    const detachMoveListeners = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerCancel);
      viewport.removeEventListener("touchmove", onTouchMove);
    };

    const finishDrag = (cancelled: boolean) => {
      const session = dragRef.current;
      dragRef.current = null;
      detachMoveListeners();
      if (!session || session.lock !== "horizontal") return;

      armClickSuppress();
      const track = trackRef.current;
      const { startTab, width, appliedPx, velocityX } = session;
      const distanceCommit = Math.abs(appliedPx) >= width * COMMIT_RATIO;
      const velocityCommit = Math.abs(velocityX) >= FLICK_VELOCITY_PX_PER_MS
        && Math.sign(velocityX) === Math.sign(appliedPx)
        && Math.abs(appliedPx) >= MIN_FLICK_DISTANCE_PX;

      let nextTab: PrimaryTabIndex = startTab;
      if (!cancelled && (distanceCommit || velocityCommit)) {
        if (appliedPx < 0 && startTab < 2) nextTab = (startTab + 1) as PrimaryTabIndex;
        else if (appliedPx > 0 && startTab > 0) nextTab = (startTab - 1) as PrimaryTabIndex;
      }

      onDragProgressRef.current?.(null);
      const reduced = isMobileReducedMotion();
      let settledTab: PrimaryTabIndex = startTab;
      if (nextTab !== startTab) {
        const accepted = onSelectTabRef.current(nextTab);
        settledTab = accepted === false ? startTab : nextTab;
      }
      const duration = reduced ? 0 : (settledTab === startTab ? SNAP_BACK_MS : MOBILE_MOTION_MS.tab);
      if (track) {
        armTrackAnimating(duration);
        track.style.transition = duration === 0
          ? "none"
          : `transform ${duration}ms cubic-bezier(0.22, 1, 0.36, 1)`;
        // Force style commit from the finger-released offset before transitioning to target.
        void track.getBoundingClientRect();
        track.style.transform = trackTransform(settledTab, 0);
      }
      scheduleClearNeighbor();
    };

    const onPointerMove = (event: PointerEvent) => {
      const session = dragRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      const dx = event.clientX - session.startX;
      const dy = event.clientY - session.startY;

      if (session.lock === "pending") {
        if (Math.hypot(dx, dy) < SLOP_PX) return;
        if (Math.abs(dy) >= Math.abs(dx) * 0.85) {
          session.lock = "vertical";
          dragRef.current = null;
          detachMoveListeners();
          return;
        }
        if (canScrollHorizontallyInDirection(session.startTarget, viewport, dx)) {
          session.lock = "vertical";
          dragRef.current = null;
          detachMoveListeners();
          return;
        }
        session.lock = "horizontal";
        if (neighborClearTimerRef.current !== null) {
          window.clearTimeout(neighborClearTimerRef.current);
          neighborClearTimerRef.current = null;
        }
        const track = trackRef.current;
        if (track) {
          track.classList.add("is-animating");
          track.style.transition = "none";
        }
      }

      if (session.lock !== "horizontal") return;

      const now = event.timeStamp || performance.now();
      const dt = Math.max(1, now - session.lastTime);
      const instVelocity = (event.clientX - session.lastX) / dt;
      session.velocityX = session.velocityX * 0.45 + instVelocity * 0.55;
      session.lastX = event.clientX;
      session.lastTime = now;

      const raw = dx + session.initialOffsetPx;
      const maxRight = session.startTab > 0 ? session.width : 0;
      const maxLeft = session.startTab < 2 ? -session.width : 0;
      let applied = raw;
      if (raw > maxRight) applied = maxRight + rubberBand(raw - maxRight, session.width);
      else if (raw < maxLeft) applied = maxLeft + rubberBand(raw - maxLeft, session.width);
      session.appliedPx = applied;

      const desiredNeighbor: PrimaryTabIndex | null = applied < -4 && session.startTab < 2
        ? (session.startTab + 1) as PrimaryTabIndex
        : applied > 4 && session.startTab > 0
          ? (session.startTab - 1) as PrimaryTabIndex
          : null;
      if (desiredNeighbor !== session.neighborTab) {
        session.neighborTab = desiredNeighbor;
        onDragTargetChangeRef.current?.(desiredNeighbor);
      }

      const track = trackRef.current;
      if (track) {
        track.style.transform = trackTransform(session.startTab, applied);
      }
      const progress = Math.max(0, Math.min(2, session.startTab - applied / Math.max(1, session.width)));
      onDragProgressRef.current?.(progress);
    };

    const onPointerEnd = (event: PointerEvent) => {
      if (dragRef.current?.pointerId !== event.pointerId) return;
      finishDrag(false);
    };

    const onPointerCancel = (event: PointerEvent) => {
      if (dragRef.current?.pointerId !== event.pointerId) return;
      finishDrag(true);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (!swipeEnabledRef.current) return;
      if (dragRef.current !== null) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (event.isPrimary === false) return;
      // Fast O(1) guards before touching DOM or layout.
      if (getMobileSheetStack().length > 0 || isMobileChoiceOpen()) return;
      const frame = viewport.closest(".mobile-frame");
      if (frame?.hasAttribute("data-soft-keyboard")) return;

      let cached = rectCacheRef.current;
      if (!cached || cached.width <= 0) {
        const rect = viewport.getBoundingClientRect();
        if (rect.width <= 0) return;
        cached = { width: rect.width, left: rect.left, right: rect.right };
        rectCacheRef.current = cached;
      }
      // Preserve left edge for drawer edge-open & OS back, and right edge for Android edge-back.
      const edgeLeft = Math.max(MOBILE_EDGE_GUARD_PX, cached.left + MOBILE_EDGE_GUARD_PX);
      const edgeRight = Math.min(window.innerWidth - MOBILE_EDGE_GUARD_PX, cached.right - MOBILE_EDGE_GUARD_PX);
      if (event.clientX < edgeLeft || event.clientX > edgeRight) return;
      if (document.querySelector('[aria-modal="true"]:not([hidden])')) return;

      const track = trackRef.current;
      const startTab = activeTabRef.current;
      // Only read computed transform if a tab transition is actively in flight (avoids sync style recalc on taps).
      const initialOffsetPx = track && transitioningRef.current ? readTrackOffsetPx(track, startTab, cached.width) : 0;
      const now = event.timeStamp || performance.now();

      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startTarget: event.target,
        width: cached.width,
        startTab,
        initialOffsetPx,
        lock: "pending",
        lastX: event.clientX,
        lastTime: now,
        velocityX: 0,
        appliedPx: initialOffsetPx,
        neighborTab: null,
      };
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerEnd);
      window.addEventListener("pointercancel", onPointerCancel);
      viewport.addEventListener("touchmove", onTouchMove, { passive: false });
    };

    // Suppress accidental tap activation on elements beneath a completed horizontal swipe.
    const onClickCapture = (event: MouseEvent) => {
      if (!suppressClickRef.current) return;
      suppressClickRef.current = false;
      event.preventDefault();
      event.stopPropagation();
    };

    viewport.addEventListener("pointerdown", onPointerDown);
    viewport.addEventListener("click", onClickCapture, true);
    return () => {
      resizeObserver?.disconnect();
      detachMoveListeners();
      viewport.removeEventListener("pointerdown", onPointerDown);
      viewport.removeEventListener("click", onClickCapture, true);
    };
  }, [armClickSuppress, armTrackAnimating, scheduleClearNeighbor]);

  const ancestorBarActive = useContext(MobileBarActiveContext);

  return (
    <div
      ref={viewportRef}
      className={`mobile-tab-viewport${covered ? " is-covered" : ""}`}
      data-active-tab={activeTab}
    >
      <div
        ref={trackRef}
        className="mobile-tab-track"
        style={{ transform: trackTransform(activeTab, 0) }}
      >
        {([0, 1, 2] as const).map((index) => {
          const isActive = !covered && activeTab === index;
          return (
            <div
              key={index}
              className="mobile-tab-pane"
              data-tab-index={index}
              aria-hidden={!isActive || undefined}
              inert={!isActive ? true : undefined}
            >
              <MobileBarActiveContext.Provider value={ancestorBarActive && isActive}>
                {panes[index]}
              </MobileBarActiveContext.Provider>
            </div>
          );
        })}
      </div>
    </div>
  );
}
