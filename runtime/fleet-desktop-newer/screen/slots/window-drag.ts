/**
 * WKWebView window drag-region handler (W1).
 *
 * WebKit ignores `-webkit-app-region` / `app-region`, so `vite.screen.config.ts` emits a matching
 * inherited CSS custom property `--fleet-app-region: drag | no-drag` alongside every `app-region`
 * declaration. On primary-button `mousedown`:
 * - Buttons, inputs, links, and floating surfaces (`[role="dialog"]`, `[role="menu"]`, popovers,
 *   popup layer) never initiate dragging.
 * - Direct hits with computed `--fleet-app-region: drag` initiate dragging (or toggle maximize on
 *   double click).
 * - Transparent `pointer-events: none` drag strips (`.conversation-pill-row`,
 *   `.the-world-desktop-drag-strip`, etc.) are checked geometrically when the click falls through
 *   to the underlying surface inside the same visual container, preserving mouse-wheel scrolling.
 */

export const APP_REGION_CSS_VAR = "--fleet-app-region";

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
  "[data-popup-mode]",
  "#fleet-desktop-popup-layer",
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

function readAppRegion(el: Element, win: Window): "drag" | "no-drag" | "" {
  const value = win.getComputedStyle(el).getPropertyValue(APP_REGION_CSS_VAR).trim().toLowerCase();
  if (value === "drag" || value === "no-drag") return value;
  return "";
}

function pointInRect(x: number, y: number, rect: DOMRect): boolean {
  return rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

export function isWindowDragHit(event: MouseEvent, doc: Document): boolean {
  const win = doc.defaultView;
  if (!win) return false;
  const rawTarget = event.target;
  const targetEl = rawTarget instanceof Element
    ? rawTarget
    : rawTarget instanceof Node
      ? rawTarget.parentElement
      : null;
  if (!targetEl) return false;

  if (targetEl.closest(INTERACTIVE_SELECTOR) || targetEl.closest(FLOATING_SURFACE_SELECTOR)) {
    return false;
  }

  const direct = readAppRegion(targetEl, win);
  if (direct === "no-drag") return false;
  if (direct === "drag") return true;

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
      return true;
    }
  }

  return false;
}

export function installWindowDragRegion(options: WindowDragOptions): () => void {
  const doc = options.doc ?? (typeof document !== "undefined" ? document : null);
  if (!doc) return () => {};

  const onMouseDown = (event: MouseEvent): void => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (!isWindowDragHit(event, doc)) return;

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

  doc.addEventListener("mousedown", onMouseDown);
  return () => {
    doc.removeEventListener("mousedown", onMouseDown);
  };
}
