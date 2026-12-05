import type { CompanionPointerChangedPayload } from "../companion-overlay.js";

export interface ReplayPointerPoint {
  readonly x: number;
  readonly y: number;
}

export interface ReplayPointerExitOptions {
  /** Mounted overlay host element (`mountCompanionOverlayDocument` root or its `<canvas>`). */
  readonly target: HTMLElement;
  /** Fake bridge emitter wired to `bridge.on.companionPointerChanged`. */
  readonly emitPointerChanged: (payload: CompanionPointerChangedPayload) => void;
  /** Overlay-local DIP coordinate (e.g. actor B's `hitX`, `hitY`) held by the host cursor. */
  readonly point: ReplayPointerPoint;
}

export interface ReplayEventStep {
  readonly kind: "bridge" | "dom";
  readonly target: "companion.pointerChanged" | "documentElement" | "window";
  readonly type: string;
  readonly relatedTarget: null;
}

export interface ReplayPointerExitResult {
  readonly point: ReplayPointerPoint;
  readonly steps: readonly ReplayEventStep[];
}

/**
 * Representative replay of the PR #2916 product handler sequence:
 * 1. Emits `companion.pointerChanged({ inside: true, x, y })` so the overlay holds external pointer
 *    tracking over the target coordinate.
 * 2. Dispatches the two DOM exit signals listened to by `CompanionOverlayStage`:
 *    `document.documentElement` `mouseleave` (`onDocumentLeave`) and `window` `blur` (`onWindowBlur`),
 *    both with `bubbles: false`, `cancelable: false`, `relatedTarget: null`.
 */
export function replayPointerExit(options: ReplayPointerExitOptions): ReplayPointerExitResult {
  const { target, emitPointerChanged, point } = options;
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new RangeError(`replayPointerExit requires finite point coordinates, received (${point.x}, ${point.y}).`);
  }

  const normalizedPoint: ReplayPointerPoint = { x: point.x, y: point.y };
  const canvas = target.tagName.toUpperCase() === "CANVAS"
    ? target
    : (target.querySelector<HTMLCanvasElement>("canvas") ?? target);
  const rect = canvas.getBoundingClientRect();
  const clientX = rect.left + normalizedPoint.x * rect.width / Math.max(1, canvas.clientWidth);
  const clientY = rect.top + normalizedPoint.y * rect.height / Math.max(1, canvas.clientHeight);
  const doc = canvas.ownerDocument;
  const win = doc.defaultView;
  const steps: ReplayEventStep[] = [];

  emitPointerChanged({ inside: true, x: normalizedPoint.x, y: normalizedPoint.y });
  steps.push({
    kind: "bridge",
    target: "companion.pointerChanged",
    type: "inside",
    relatedTarget: null,
  });

  if (doc.documentElement) {
    doc.documentElement.dispatchEvent(
      new MouseEvent("mouseleave", {
        bubbles: false,
        cancelable: false,
        clientX,
        clientY,
        relatedTarget: null,
      }),
    );
    steps.push({ kind: "dom", target: "documentElement", type: "mouseleave", relatedTarget: null });
  }

  if (win) {
    win.dispatchEvent(
      new FocusEvent("blur", {
        bubbles: false,
        cancelable: false,
        relatedTarget: null,
      }),
    );
    steps.push({ kind: "dom", target: "window", type: "blur", relatedTarget: null });
  }

  return { point: normalizedPoint, steps };
}

/**
 * Emits a genuine host external pointer exit (`companion.pointerChanged({ inside: false })`)
 * so the overlay restores click-through and returns to DOM-only leave handling.
 */
export function replayExternalPointerExit(
  emitPointerChanged: (payload: CompanionPointerChangedPayload) => void,
): void {
  emitPointerChanged({ inside: false });
}
