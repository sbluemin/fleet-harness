import { useSyncExternalStore } from "react";

import { createListenerSet } from "../../integration/listener-set.js";

/**
 * Shared mobile motion constants, reduced-motion detection, gesture scroll-conflict
 * arbitration, and live edge-drag bridge for the left navigation drawer.
 */
export const MOBILE_MOTION_MS = {
  tab: 250,
  push: 260,
  pop: 230,
  sheetIn: 260,
  sheetOut: 210,
  drawer: 240,
  popupIn: 200,
  popupOut: 150,
  menuIn: 150,
  menuOut: 110,
  toastIn: 200,
  toastOut: 160,
  reducedFade: 60,
} as const;

export const MOBILE_EDGE_GUARD_PX = 32;

/**
 * Returns true when either the OS requests reduced motion or the user enabled
 * Fleet's light-motion preference (`data-reduce-motion="on"` on `<html>`).
 */
export function isMobileReducedMotion(): boolean {
  if (typeof document !== "undefined" && document.documentElement.dataset.reduceMotion === "on") {
    return true;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  return false;
}

/**
 * Returns true if any ancestor between `target` and `boundary` should own a
 * horizontal drag of `deltaX` (e.g. horizontal scroller with remaining room in
 * that direction, range slider, map canvas, or `[data-swipe-ignore]`).
 */
export function canScrollHorizontallyInDirection(
  target: EventTarget | null,
  boundary: HTMLElement | null,
  deltaX: number,
): boolean {
  if (!(target instanceof Element) || deltaX === 0) return false;
  let node: Element | null = target;
  while (node && node !== boundary) {
    if (node instanceof HTMLElement) {
      if (node.hasAttribute("data-swipe-ignore") || node.dataset.swipeIgnore !== undefined) {
        return true;
      }
      if (node.tagName === "INPUT") {
        const input = node as HTMLInputElement;
        if (input.type === "range" || input.type === "color") return true;
      }
      if (node.tagName === "CANVAS" || node.classList.contains("cm-map-canvas")) {
        return true;
      }
      const style = window.getComputedStyle(node);
      const overflowX = style.overflowX;
      if ((overflowX === "auto" || overflowX === "scroll") && node.scrollWidth > node.clientWidth + 1) {
        const maxScrollLeft = node.scrollWidth - node.clientWidth;
        if (deltaX > 0 && node.scrollLeft > 1) return true;
        if (deltaX < 0 && node.scrollLeft < maxScrollLeft - 1) return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

// ── Left drawer finger-following edge-open bridge ─────────────────────────

export interface DrawerEdgeDragSnapshot {
  /** True while the user is actively dragging the drawer open from the left edge. */
  readonly active: boolean;
  /** Visible pixels of the drawer from the left edge (0 = fully hidden, width = fully open). */
  readonly openPx: number;
  /** Assumed drawer width in px during the edge drag. */
  readonly width: number;
  /** Normalized progress in [0, 1]. */
  readonly progress: number;
  /** Set briefly after release so the drawer smoothly settles to open or closed. */
  readonly settle: "open" | "close" | null;
}

const IDLE_DRAWER_DRAG: DrawerEdgeDragSnapshot = {
  active: false,
  openPx: 0,
  width: 320,
  progress: 0,
  settle: null,
};

const drawerDragListeners = createListenerSet();
let drawerDragState: DrawerEdgeDragSnapshot = IDLE_DRAWER_DRAG;

export function getDrawerEdgeDrag(): DrawerEdgeDragSnapshot {
  return drawerDragState;
}

export function subscribeDrawerEdgeDrag(listener: () => void): () => void {
  return drawerDragListeners.subscribe(listener);
}

export function useDrawerEdgeDrag(): DrawerEdgeDragSnapshot {
  return useSyncExternalStore(
    drawerDragListeners.subscribe,
    getDrawerEdgeDrag,
    () => IDLE_DRAWER_DRAG,
  );
}

export function beginDrawerEdgeDrag(width: number, openPx: number): void {
  const safeWidth = Math.max(200, width);
  const clamped = Math.max(0, Math.min(safeWidth, openPx));
  drawerDragState = {
    active: true,
    openPx: clamped,
    width: safeWidth,
    progress: clamped / safeWidth,
    settle: null,
  };
  drawerDragListeners.emit();
}

export function updateDrawerEdgeDrag(openPx: number): void {
  if (!drawerDragState.active) return;
  const clamped = Math.max(0, Math.min(drawerDragState.width, openPx));
  if (Math.abs(clamped - drawerDragState.openPx) < 0.5) return;
  drawerDragState = {
    ...drawerDragState,
    openPx: clamped,
    progress: clamped / drawerDragState.width,
  };
  drawerDragListeners.emit();
}

export function finishDrawerEdgeDrag(settle: "open" | "close"): void {
  if (!drawerDragState.active && drawerDragState.settle === null) return;
  drawerDragState = {
    ...drawerDragState,
    active: false,
    openPx: settle === "open" ? drawerDragState.width : 0,
    progress: settle === "open" ? 1 : 0,
    settle,
  };
  drawerDragListeners.emit();
}

export function clearDrawerEdgeDrag(): void {
  if (drawerDragState === IDLE_DRAWER_DRAG) return;
  drawerDragState = IDLE_DRAWER_DRAG;
  drawerDragListeners.emit();
}

/**
 * Clones an unmounting screen DOM subtree into a static, inert visual ghost so it
 * can play its slide-out exit animation without keeping React effects, back-layers,
 * or duplicate element IDs alive. Returns a cancel function that removes the ghost
 * immediately (used on rapid re-entry or server switch).
 */
export function spawnFrozenExitGhost(
  container: HTMLElement | null,
  source: HTMLElement | null,
  className: string,
  durationMs: number,
): () => void {
  if (!container || !source || typeof document === "undefined") return () => undefined;
  const reduced = isMobileReducedMotion();
  const effectiveDuration = reduced ? MOBILE_MOTION_MS.reducedFade : durationMs;
  if (effectiveDuration <= 0) return () => undefined;

  const scrollPositions: Array<{ readonly el: HTMLElement; readonly top: number; readonly left: number }> = [];
  // Only inspect block container tags that can host a scrollable area; skip inline/SVG leaves.
  const candidates = source.querySelectorAll("section, main, div, ul, ol, aside, nav");
  for (let i = 0; i < candidates.length; i += 1) {
    const el = candidates[i];
    if (el instanceof HTMLElement && el.childElementCount > 0 && (el.scrollTop > 0 || el.scrollLeft > 0)) {
      const idx = scrollPositions.length;
      el.setAttribute("data-ghost-scroll", String(idx));
      scrollPositions.push({ el, top: el.scrollTop, left: el.scrollLeft });
    }
  }
  const rootScrollTop = source.scrollTop;
  const rootScrollLeft = source.scrollLeft;

  const ghost = source.cloneNode(true) as HTMLElement;
  for (let i = 0; i < scrollPositions.length; i += 1) {
    scrollPositions[i]?.el.removeAttribute("data-ghost-scroll");
  }
  ghost.removeAttribute("id");
  const idEls = ghost.querySelectorAll("[id]");
  for (let i = 0; i < idEls.length; i += 1) {
    idEls[i]?.removeAttribute("id");
  }
  ghost.className = className;
  ghost.style.contain = "strict";
  ghost.setAttribute("aria-hidden", "true");
  ghost.setAttribute("inert", "");
  ghost.setAttribute("data-exit-ghost", "true");

  container.appendChild(ghost);
  if (rootScrollTop > 0) ghost.scrollTop = rootScrollTop;
  if (rootScrollLeft > 0) ghost.scrollLeft = rootScrollLeft;
  if (scrollPositions.length > 0) {
    const ghostScrolled = ghost.querySelectorAll("[data-ghost-scroll]");
    for (let i = 0; i < ghostScrolled.length; i += 1) {
      const target = ghostScrolled[i];
      if (!(target instanceof HTMLElement)) continue;
      const idx = Number(target.getAttribute("data-ghost-scroll"));
      target.removeAttribute("data-ghost-scroll");
      const pos = scrollPositions[idx];
      if (pos) {
        target.scrollTop = pos.top;
        target.scrollLeft = pos.left;
      }
    }
  }

  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    window.clearTimeout(timer);
    ghost.removeEventListener("animationend", onEnd);
    ghost.remove();
  };
  const onEnd = (event: AnimationEvent) => {
    if (event.target === ghost) remove();
  };
  ghost.addEventListener("animationend", onEnd);
  const timer = window.setTimeout(remove, effectiveDuration + 60);
  return remove;
}
