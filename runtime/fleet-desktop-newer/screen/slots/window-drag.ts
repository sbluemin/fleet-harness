/**
 * WKWebView window drag-region handler (W1).
 *
 * WebKit ignores `-webkit-app-region` / `app-region`, so `vite.screen.config.ts` emits a matching
 * inherited CSS custom property `--fleet-app-region: drag | no-drag` alongside every `app-region`
 * declaration. On primary-button `mousedown`:
 * - Buttons, inputs, links, and floating surfaces (`[role="dialog"]`, `[role="menu"]`, popovers)
 *   never initiate dragging.
 * - Direct hits with computed `--fleet-app-region: drag` initiate dragging (or toggle maximize on
 *   double click).
 * - Transparent `pointer-events: none` drag strips (`.conversation-pill-row`,
 *   `.the-world-desktop-drag-strip`, etc.) are checked geometrically when the click falls through
 *   to the underlying surface inside the same visual container, preserving mouse-wheel scrolling.
 * - Modal scrims without `no-drag` (e.g. `.settings-modal-scrim`) over a top drag strip defer drag
 *   start until the pointer moves >= 4px so a single click still dismisses the modal while dragging
 *   moves the window.
 */

export const APP_REGION_CSS_VAR = "--fleet-app-region";
const SCRIM_DRAG_THRESHOLD_PX = 4;

const INTERACTIVE_SELECTOR = [
  "button",
  "a[href]",
  "input",
  "select",
  "textarea",
  "label",
  '[contenteditable]:not([contenteditable="false"])',
  '[role="button"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="switch"]',
  '[role="slider"]',
  '[role="combobox"]',
  '[role="textbox"]',
  "[data-no-window-drag]",
].join(", ");

const FLOATING_SURFACE_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  ".anchored-popover",
  ".context-rail-fly",
].join(", ");

const PASSTHROUGH_DRAG_STRIP_SELECTOR = [
  ".conversation-band",
  ".conversation-pill-row",
  ".command-board-shell-bar",
  ".side-bar-top-strip",
  ".right-rail-panel-header .conversation-panel-toolbar",
  ".the-world-desktop-drag-strip",
  ".companion-chat-pill-row",
].join(", ");

const STRIP_CONTAINER_SELECTOR = [
  ".conversation-column",
  ".conversation-stage",
  ".the-world-root",
  ".console-shell",
  ".companion-chat-body",
].join(", ");

export interface WindowDragOptions {
  readonly startDrag: () => void;
  readonly toggleMaximize?: () => void;
  readonly doc?: Document;
}

type DragHitKind = "none" | "direct" | "scrim";

function readAppRegion(el: Element, win: Window): "drag" | "no-drag" | "" {
  const value = win.getComputedStyle(el).getPropertyValue(APP_REGION_CSS_VAR).trim().toLowerCase();
  if (value === "drag" || value === "no-drag") return value;
  return "";
}

function pointInRect(x: number, y: number, rect: DOMRect): boolean {
  return rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

function resolveTargetElement(rawTarget: EventTarget | null): Element | null {
  if (rawTarget instanceof Element) return rawTarget;
  if (rawTarget instanceof Node) return rawTarget.parentElement;
  return null;
}

function isModalScrimElement(el: Element): boolean {
  if (!el.closest("#fleet-desktop-popup-layer, [data-popup-mode]")) return false;
  return el.matches('[class*="scrim"], [data-popup-mode]') || el.querySelector('[role="dialog"], [role="alertdialog"]') !== null;
}

function classifyWindowDragHit(event: MouseEvent, doc: Document): DragHitKind {
  const win = doc.defaultView;
  if (!win) return "none";
  const targetEl = resolveTargetElement(event.target);
  if (!targetEl) return "none";

  if (targetEl.closest(INTERACTIVE_SELECTOR) || targetEl.closest(FLOATING_SURFACE_SELECTOR)) {
    return "none";
  }

  const direct = readAppRegion(targetEl, win);
  if (direct === "no-drag") return "none";
  if (direct === "drag") return "direct";

  const onPopupLayer = targetEl.closest("#fleet-desktop-popup-layer, [data-popup-mode]") !== null;
  const onScrim = onPopupLayer && isModalScrimElement(targetEl);
  if (onPopupLayer && !onScrim) {
    return "none";
  }

  // Transparent `pointer-events: none` strips (e.g. `.conversation-pill-row`, `.the-world-desktop-drag-strip`)
  // let wheel events scroll the underlying surface while still acting as window drag regions in Electron.
  const strips = doc.querySelectorAll<HTMLElement>(PASSTHROUGH_DRAG_STRIP_SELECTOR);
  for (const strip of strips) {
    const style = win.getComputedStyle(strip);
    if (style.display === "none" || style.visibility === "hidden") continue;
    if (style.getPropertyValue(APP_REGION_CSS_VAR).trim().toLowerCase() !== "drag") continue;
    if (!pointInRect(event.clientX, event.clientY, strip.getBoundingClientRect())) continue;
    const container = strip.closest(STRIP_CONTAINER_SELECTOR) ?? strip.parentElement;
    if (container && container.contains(targetEl)) {
      return "direct";
    }
    if (onScrim) {
      return "scrim";
    }
  }

  return "none";
}

export function isWindowDragHit(event: MouseEvent, doc: Document): boolean {
  return classifyWindowDragHit(event, doc) !== "none";
}

export function installWindowDragRegion(options: WindowDragOptions): () => void {
  const doc = options.doc ?? (typeof document !== "undefined" ? document : null);
  if (!doc) return () => {};

  let replayingScrimDismiss = false;
  let cancelPendingScrimDrag: (() => void) | null = null;

  const onPointerDownCapture = (event: PointerEvent): void => {
    if (replayingScrimDismiss) return;
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (classifyWindowDragHit(event, doc) !== "scrim") return;

    // Hold modal outside-pointer dismiss until we know whether this gesture is a drag or a click.
    event.stopImmediatePropagation();
    cancelPendingScrimDrag?.();

    const startX = event.clientX;
    const startY = event.clientY;
    const pointerId = event.pointerId;
    const target = event.target;
    let moved = false;

    const cleanup = (): void => {
      doc.removeEventListener("pointermove", onMove, true);
      doc.removeEventListener("pointerup", onUp, true);
      doc.removeEventListener("pointercancel", onCancel, true);
      if (cancelPendingScrimDrag === cleanup) cancelPendingScrimDrag = null;
    };

    const onMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return;
      if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < SCRIM_DRAG_THRESHOLD_PX) return;
      moved = true;
      cleanup();
      options.startDrag();
    };

    const onUp = (upEvent: PointerEvent): void => {
      if (upEvent.pointerId !== pointerId) return;
      cleanup();
      if (moved) return;
      if (upEvent.detail >= 2 && options.toggleMaximize) {
        upEvent.preventDefault();
        options.toggleMaximize();
        return;
      }
      if (target instanceof EventTarget && typeof PointerEvent === "function") {
        replayingScrimDismiss = true;
        try {
          target.dispatchEvent(
            new PointerEvent("pointerdown", {
              bubbles: true,
              cancelable: true,
              composed: true,
              button: 0,
              buttons: 1,
              clientX: startX,
              clientY: startY,
              pointerId,
              pointerType: event.pointerType,
            }),
          );
        } finally {
          replayingScrimDismiss = false;
        }
      }
    };

    const onCancel = (cancelEvent: PointerEvent): void => {
      if (cancelEvent.pointerId !== pointerId) return;
      cleanup();
    };

    cancelPendingScrimDrag = cleanup;
    doc.addEventListener("pointermove", onMove, true);
    doc.addEventListener("pointerup", onUp, true);
    doc.addEventListener("pointercancel", onCancel, true);
  };

  const onMouseDown = (event: MouseEvent): void => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (classifyWindowDragHit(event, doc) !== "direct") return;

    if (event.detail >= 2) {
      if (options.toggleMaximize) {
        event.preventDefault();
        options.toggleMaximize();
      }
      return;
    }
    if (event.detail === 1) {
      event.preventDefault();
      options.startDrag();
    }
  };

  doc.addEventListener("pointerdown", onPointerDownCapture, true);
  doc.addEventListener("mousedown", onMouseDown);
  return () => {
    cancelPendingScrimDrag?.();
    doc.removeEventListener("pointerdown", onPointerDownCapture, true);
    doc.removeEventListener("mousedown", onMouseDown);
  };
}
