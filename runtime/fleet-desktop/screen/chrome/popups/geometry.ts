/**
 * Viewport-relative geometry helpers for chrome overlays rendered inside `PopupLayerSlot.root`.
 *
 * Per Contract §6.3 rule 2, the popup layer is congruent with the screen viewport (same origin
 * and CSS pixel size), so `element.getBoundingClientRect()` can be applied directly without
 * coordinate conversion. Always queries `element.ownerDocument.defaultView` (never global `window`).
 */

import { useEffect, useState, type RefObject } from "react";

export interface ViewportRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function readViewportRect(element: HTMLElement | null): ViewportRect | null {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

function sameRect(a: ViewportRect | null, b: ViewportRect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    Math.abs(a.x - b.x) < 0.5
    && Math.abs(a.y - b.y) < 0.5
    && Math.abs(a.width - b.width) < 0.5
    && Math.abs(a.height - b.height) < 0.5
  );
}

/**
 * Tracks an element's viewport CSS rectangle while `active` is true.
 * Updates on ResizeObserver, owner window resize, scroll, and whenever `revision` changes.
 */
export function useViewportRect(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  revision?: string | number | boolean,
): ViewportRect | null {
  const [rect, setRect] = useState<ViewportRect | null>(null);

  useEffect(() => {
    if (!active) return;
    const element = ref.current;
    if (!element) {
      setRect(null);
      return;
    }

    const update = (): void => {
      const next = readViewportRect(ref.current);
      setRect((prev) => (sameRect(prev, next) ? prev : next));
    };

    update();
    const win = element.ownerDocument.defaultView;
    const onGeometry = (): void => update();
    win?.addEventListener("resize", onGeometry);
    win?.addEventListener("scroll", onGeometry, true);

    let observer: ResizeObserver | null = null;
    const ResizeCtor = win?.ResizeObserver ?? (typeof ResizeObserver === "function" ? ResizeObserver : null);
    if (ResizeCtor) {
      observer = new ResizeCtor(onGeometry);
      observer.observe(element);
    }

    return () => {
      win?.removeEventListener("resize", onGeometry);
      win?.removeEventListener("scroll", onGeometry, true);
      observer?.disconnect();
    };
  }, [ref, active, revision]);

  return active ? rect : null;
}

/** Clamps a floating box inside the owner viewport with a safety margin. */
export function clampToViewport(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8,
): { readonly left: number; readonly top: number } {
  const maxLeft = Math.max(margin, viewportWidth - width - margin);
  const maxTop = Math.max(margin, viewportHeight - height - margin);
  return {
    left: Math.max(margin, Math.min(x, maxLeft)),
    top: Math.max(margin, Math.min(y, maxTop)),
  };
}
