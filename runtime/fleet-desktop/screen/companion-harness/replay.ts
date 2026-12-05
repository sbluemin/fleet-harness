import type { CompanionPointerChangedPayload } from "../companion-overlay.js";

export interface ReplayPointerPoint {
  readonly x: number;
  readonly y: number;
}

export interface ReplayPointerExitOptions {
  /** Mounted overlay host element (`mountCompanionOverlayDocument` root or its `<canvas>`). */
  readonly target: HTMLElement;
  /** Fake bridge emitter wired to `bridge.on.companionPointerChanged` (PR #2916 macOS cursor sync). */
  readonly emitPointerChanged: (payload: CompanionPointerChangedPayload) => void;
  /** Overlay-local DIP coordinate (e.g. actor B's `hitX`, `hitY`) held by the host cursor. */
  readonly point: ReplayPointerPoint;
}

export interface ReplayEventStep {
  readonly kind: "bridge" | "dom";
  readonly target: "companion.pointerChanged" | "canvas" | "documentElement" | "window";
  readonly type: string;
  readonly relatedTarget: null;
}

export interface ReplayPointerExitResult {
  readonly point: ReplayPointerPoint;
  readonly steps: readonly ReplayEventStep[];
}

function resolveCanvasTarget(target: HTMLElement): HTMLElement {
  if (target.tagName.toUpperCase() === "CANVAS") return target;
  return target.querySelector<HTMLCanvasElement>("canvas") ?? target;
}

function resolveClientPoint(canvas: HTMLElement, point: ReplayPointerPoint | undefined): ReplayPointerPoint {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return { x: 0, y: 0 };
  }
  const rect = canvas.getBoundingClientRect();
  return {
    x: rect.left + point.x,
    y: rect.top + point.y,
  };
}

function createPointerLikeEvent(
  win: (Window & typeof globalThis) | null,
  type: "pointerout" | "pointerleave",
  init: {
    readonly bubbles: boolean;
    readonly cancelable: boolean;
    readonly clientX: number;
    readonly clientY: number;
  },
): Event {
  const PointerCtor = win?.PointerEvent ?? win?.MouseEvent ?? MouseEvent;
  return new PointerCtor(type, {
    bubbles: init.bubbles,
    cancelable: init.cancelable,
    clientX: init.clientX,
    clientY: init.clientY,
    relatedTarget: null,
    ...(PointerCtor === win?.PointerEvent ? { pointerId: 1, pointerType: "mouse" } : {}),
  });
}

function createMouseLikeEvent(
  win: (Window & typeof globalThis) | null,
  type: "mouseout" | "mouseleave",
  init: {
    readonly bubbles: boolean;
    readonly cancelable: boolean;
    readonly clientX: number;
    readonly clientY: number;
  },
): Event {
  const MouseCtor = win?.MouseEvent ?? MouseEvent;
  return new MouseCtor(type, {
    bubbles: init.bubbles,
    cancelable: init.cancelable,
    clientX: init.clientX,
    clientY: init.clientY,
    relatedTarget: null,
  });
}

function createBlurEvent(win: (Window & typeof globalThis) | null): Event {
  const FocusCtor = win?.FocusEvent ?? win?.Event ?? Event;
  if (FocusCtor === (win?.FocusEvent ?? globalThis.FocusEvent)) {
    return new (FocusCtor as typeof FocusEvent)("blur", {
      bubbles: false,
      cancelable: false,
      relatedTarget: null,
    });
  }
  return new FocusCtor("blur", { bubbles: false, cancelable: false });
}

/**
 * Dispatches the exact DOM window-exit signals emitted when macOS toggles click-through on an
 * inactive companion overlay (`relatedTarget: null`, no bubbling on leave/blur):
 * canvas `pointerout` -> `pointerleave` -> `mouseout` -> `mouseleave`,
 * `document.documentElement` `mouseleave` (`onDocumentLeave`), and `window` `blur` (`onWindowBlur`).
 */
export function dispatchWindowPointerExitSignals(
  target: HTMLElement,
  point?: ReplayPointerPoint,
): readonly ReplayEventStep[] {
  const canvas = resolveCanvasTarget(target);
  const doc = canvas.ownerDocument;
  const win = doc.defaultView;
  const client = resolveClientPoint(canvas, point);
  const steps: ReplayEventStep[] = [];

  canvas.dispatchEvent(
    createPointerLikeEvent(win, "pointerout", {
      bubbles: true,
      cancelable: true,
      clientX: client.x,
      clientY: client.y,
    }),
  );
  steps.push({ kind: "dom", target: "canvas", type: "pointerout", relatedTarget: null });

  canvas.dispatchEvent(
    createPointerLikeEvent(win, "pointerleave", {
      bubbles: false,
      cancelable: false,
      clientX: client.x,
      clientY: client.y,
    }),
  );
  steps.push({ kind: "dom", target: "canvas", type: "pointerleave", relatedTarget: null });

  canvas.dispatchEvent(
    createMouseLikeEvent(win, "mouseout", {
      bubbles: true,
      cancelable: true,
      clientX: client.x,
      clientY: client.y,
    }),
  );
  steps.push({ kind: "dom", target: "canvas", type: "mouseout", relatedTarget: null });

  canvas.dispatchEvent(
    createMouseLikeEvent(win, "mouseleave", {
      bubbles: false,
      cancelable: false,
      clientX: client.x,
      clientY: client.y,
    }),
  );
  steps.push({ kind: "dom", target: "canvas", type: "mouseleave", relatedTarget: null });

  const docEl = doc.documentElement;
  if (docEl && docEl !== canvas) {
    docEl.dispatchEvent(
      createMouseLikeEvent(win, "mouseleave", {
        bubbles: false,
        cancelable: false,
        clientX: client.x,
        clientY: client.y,
      }),
    );
    steps.push({ kind: "dom", target: "documentElement", type: "mouseleave", relatedTarget: null });
  }

  if (win) {
    win.dispatchEvent(createBlurEvent(win));
    steps.push({ kind: "dom", target: "window", type: "blur", relatedTarget: null });
  }

  return steps;
}

/**
 * Replays the PR #2916 macOS click-through toggle sequence through the real overlay bridge and DOM:
 * 1. Emits `companion.pointerChanged({ inside: true, x, y })` so the overlay holds external pointer
 *    authority over the actor body and unlocks click-through (`passthrough: false`).
 * 2. Dispatches the spurious OS window-exit DOM signals (`mouseleave` on `document.documentElement`
 *    and `blur` on `window`, plus canvas exit events with `relatedTarget: null`) while the external
 *    cursor stays stationary inside the overlay.
 */
export function replayPointerExit(options: ReplayPointerExitOptions): ReplayPointerExitResult {
  const { target, emitPointerChanged, point } = options;
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new RangeError(`replayPointerExit requires finite point coordinates, received (${point.x}, ${point.y}).`);
  }

  const normalizedPoint: ReplayPointerPoint = { x: point.x, y: point.y };
  emitPointerChanged({ inside: true, x: normalizedPoint.x, y: normalizedPoint.y });

  const bridgeStep: ReplayEventStep = {
    kind: "bridge",
    target: "companion.pointerChanged",
    type: "companion.pointerChanged:inside",
    relatedTarget: null,
  };
  const domSteps = dispatchWindowPointerExitSignals(target, normalizedPoint);

  return {
    point: normalizedPoint,
    steps: [bridgeStep, ...domSteps],
  };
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
