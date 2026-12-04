import {
  POPUP_LAYER_SLOT_DEFAULT_Z,
  POPUP_LAYER_SLOT_IDS,
  buildPopupSlotUrl,
  type BridgePopupSlotInputMode,
  type BridgePopupSlotRect,
  type PopupLayerSlotId,
} from "../../bridge/popups.js";
import type {
  BridgePopupRect,
  DesktopBootstrapData,
  DesktopBridgeClient,
} from "../bridge-client.js";
import type { PopupLayerSlot, SlotValue } from "./contract.js";
import { createSlotValue, type MutableSlotValue } from "./slot-value.js";

/** Narrowed bridge slice required by the popup layer backend (satisfied by both main screen and detached window bridges). */
export interface PopupLayerBridgeSlice {
  readonly bootstrap: {
    readonly popupLayer: DesktopBootstrapData["popupLayer"];
  };
  readonly popups: DesktopBridgeClient["popups"];
}

export interface ChromePopupSlotTarget {
  readonly slot: PopupLayerSlotId;
  readonly root: SlotValue<HTMLElement | null>;
  readonly getOffset: () => { readonly x: number; readonly y: number };
}

/**
 * Multi-slot Chrome popup pool (`E-chrome-split` / `view-pool`).
 * Keeps Chrome's 4 slots (`primary`, `guard`, `toast`, `rail`) on a single `popups.setSlots`
 * rect-list channel, separate from Screen's `PopupLayerSlot.hold()`/`show()` lifetime.
 */
export interface ChromePopupPool {
  readonly mode: "view-pool" | "fallback";
  getSlot(slot: PopupLayerSlotId): ChromePopupSlotTarget;
  setSlotRect(
    slot: PopupLayerSlotId,
    rect: BridgePopupRect | null,
    options?: {
      readonly zIndex?: number;
      readonly inputMode?: BridgePopupSlotInputMode;
      readonly hitRect?: BridgePopupRect | null;
    },
  ): void;
  getSlotOffset(slot: PopupLayerSlotId): { readonly x: number; readonly y: number };
  getActiveSlots(): readonly BridgePopupSlotRect[];
  getScreenHoldCount(): number;
}

export interface ScreenPopupPlacementInput {
  readonly preferredSize: { readonly width: number; readonly height: number };
  readonly anchorRect?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null;
  readonly consoleAreaRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly marginPx?: number;
}

export type ScreenPopupPlacement = "inline" | "popup-layer";

/**
 * Contract §6.3 Rule 1 open-time placement check:
 * returns `"inline"` when a screen popup fits inside the Console area without clipping into
 * the native browser page column, and `"popup-layer"` when it overflows and must escalate
 * onto `PopupLayerSlot` (`primary`) above the page view.
 */
export function decideScreenPopupLayerPlacement(input: ScreenPopupPlacementInput): ScreenPopupPlacement {
  const { preferredSize, anchorRect, consoleAreaRect } = input;
  const margin = input.marginPx ?? 16;
  if (
    !Number.isFinite(consoleAreaRect.width)
    || !Number.isFinite(consoleAreaRect.height)
    || consoleAreaRect.width <= 0
    || consoleAreaRect.height <= 0
  ) {
    return "inline";
  }
  if (
    preferredSize.width + margin * 2 > consoleAreaRect.width
    || preferredSize.height + margin * 2 > consoleAreaRect.height
  ) {
    return "popup-layer";
  }
  if (anchorRect) {
    const areaLeft = consoleAreaRect.x + margin;
    const areaRight = consoleAreaRect.x + consoleAreaRect.width - margin;
    const areaTop = consoleAreaRect.y + margin;
    const areaBottom = consoleAreaRect.y + consoleAreaRect.height - margin;

    const fitsRight = anchorRect.x >= areaLeft && anchorRect.x + preferredSize.width <= areaRight;
    const fitsLeft = anchorRect.x + anchorRect.width <= areaRight
      && anchorRect.x + anchorRect.width - preferredSize.width >= areaLeft;
    const fitsBelow = anchorRect.y + anchorRect.height + preferredSize.height <= areaBottom;
    const fitsAbove = anchorRect.y - preferredSize.height >= areaTop;

    if ((!fitsRight && !fitsLeft) || (!fitsBelow && !fitsAbove)) {
      return "popup-layer";
    }
  }
  return "inline";
}

export interface ViewPoolPopupBackendOptions {
  readonly screenDocument?: Document;
  readonly openWindow?: (url: string, target?: string, features?: string) => Window | null;
  readonly origin?: string;
  readonly readyTimeoutMs?: number;
  readonly getViewportSize?: () => { readonly width: number; readonly height: number };
}

/**
 * Swappable backend for the Desktop popup layer (Contract §6.3).
 * - `child-window`: opens `fleet-desktop://app/popup.html` via `window.open` so main's
 *   `setWindowOpenHandler` mounts it in the same renderer process, letting React portal
 *   directly into `popupWin.document` while mirroring screen stylesheets & `:root` theme state.
 * - `same-document`: in-document fallback used when `popupLayer.mode === "same-document"`,
 *   in unit tests, or if main refuses/has not yet wired `window.open` for `popup.html`.
 */
export interface PopupLayerBackend {
  readonly root: SlotValue<HTMLElement | null>;
  readonly chromePool?: ChromePopupPool | null;
  syncCounts(holdCount: number, showCount: number): void;
  /** Manually re-sync `document.adoptedStyleSheets` if a caller mutates them dynamically. */
  syncAdoptedStyleSheets?(): void;
  dispose(): void;
}

export const POPUP_LAYER_ROOT_ID = "fleet-popup-root";
export const POPUP_LAYER_DOC_CLASS = "fleet-popup-doc";
export const POPUP_LAYER_BODY_CLASS = "fleet-popup-body";
const MIRROR_ANCHOR_SELECTOR = 'meta[name="fleet-popup-mirror-anchor"], link[href$="/popup.css"]';
const ROOT_ATTRIBUTES_NOT_MIRRORED = new Set(["class", "style", "data-modal-open"]);

function findMirrorAnchor(popupDoc: Document): Node | null {
  return popupDoc.head?.querySelector(MIRROR_ANCHOR_SELECTOR) ?? null;
}

function insertMirroredNode(popupDoc: Document, node: Node): void {
  const head = popupDoc.head;
  if (!head) return;
  const anchor = findMirrorAnchor(popupDoc);
  if (anchor && anchor.parentNode === head) {
    head.insertBefore(node, anchor);
  } else {
    head.appendChild(node);
  }
}

function isMirroredHeadStyleNode(node: Node): node is HTMLLinkElement | HTMLStyleElement {
  if (node.nodeType !== 1) return false;
  const tag = (node as Element).tagName.toUpperCase();
  if (tag === "STYLE") return true;
  if (tag === "LINK") {
    const rel = ((node as HTMLLinkElement).getAttribute("rel") ?? "").toLowerCase();
    return rel.split(/\s+/u).includes("stylesheet");
  }
  return false;
}

function createMirroredStyleElement(source: HTMLLinkElement | HTMLStyleElement, popupDoc: Document): HTMLElement {
  if (source.tagName.toUpperCase() === "STYLE") {
    const clone = popupDoc.createElement("style");
    clone.setAttribute("data-fleet-mirrored-style", "true");
    if (source.media) clone.media = source.media;
    clone.textContent = source.textContent ?? "";
    return clone;
  }
  const linkSource = source as HTMLLinkElement;
  const clone = popupDoc.createElement("link");
  clone.setAttribute("data-fleet-mirrored-style", "true");
  clone.rel = "stylesheet";
  const href = linkSource.href || linkSource.getAttribute("href") || "";
  if (href) clone.href = href;
  if (linkSource.media) clone.media = linkSource.media;
  if (linkSource.crossOrigin) clone.crossOrigin = linkSource.crossOrigin;
  clone.disabled = linkSource.disabled;
  return clone;
}

function updateMirroredStyleElement(source: HTMLLinkElement | HTMLStyleElement, mirror: HTMLElement): void {
  if (source.tagName.toUpperCase() === "STYLE" && mirror.tagName.toUpperCase() === "STYLE") {
    const nextText = source.textContent ?? "";
    if (mirror.textContent !== nextText) mirror.textContent = nextText;
    if ((mirror as HTMLStyleElement).media !== source.media) {
      (mirror as HTMLStyleElement).media = source.media;
    }
    return;
  }
  if (source.tagName.toUpperCase() === "LINK" && mirror.tagName.toUpperCase() === "LINK") {
    const linkSource = source as HTMLLinkElement;
    const linkMirror = mirror as HTMLLinkElement;
    const href = linkSource.href || linkSource.getAttribute("href") || "";
    if (href && linkMirror.href !== href) linkMirror.href = href;
    if (linkMirror.media !== linkSource.media) linkMirror.media = linkSource.media;
    if (linkMirror.disabled !== linkSource.disabled) linkMirror.disabled = linkSource.disabled;
  }
}

/**
 * Mirrors all `<link rel="stylesheet">`, `<style>`, and `adoptedStyleSheets` from the screen
 * document into the popup-layer document, keeping dynamically added, mutated, and removed
 * stylesheets in sync while preserving `popup.css` at the end of `<head>`.
 */
export function mirrorScreenStylesToPopup(
  screenDoc: Document,
  popupDoc: Document,
): { readonly syncAdopted: () => void; readonly dispose: () => void } {
  const mirroredBySource = new Map<HTMLLinkElement | HTMLStyleElement, HTMLElement>();
  const adoptedFallbackNodes: HTMLStyleElement[] = [];

  const syncHeadNodes = (): void => {
    const screenHead = screenDoc.head;
    if (!screenHead || !popupDoc.head) return;

    const currentSources = new Set<HTMLLinkElement | HTMLStyleElement>();
    for (const child of Array.from(screenHead.children)) {
      if (!isMirroredHeadStyleNode(child)) continue;
      currentSources.add(child);
      const existing = mirroredBySource.get(child);
      if (existing) {
        updateMirroredStyleElement(child, existing);
      } else {
        const clone = createMirroredStyleElement(child, popupDoc);
        mirroredBySource.set(child, clone);
        insertMirroredNode(popupDoc, clone);
      }
    }

    for (const [source, mirror] of [...mirroredBySource.entries()]) {
      if (!currentSources.has(source)) {
        mirror.remove();
        mirroredBySource.delete(source);
      }
    }
  };

  const syncAdopted = (): void => {
    for (const node of adoptedFallbackNodes.splice(0, adoptedFallbackNodes.length)) {
      node.remove();
    }
    const sheets = screenDoc.adoptedStyleSheets;
    if (!sheets || sheets.length === 0) {
      try {
        if ("adoptedStyleSheets" in popupDoc) popupDoc.adoptedStyleSheets = [];
      } catch {
        // jsdom or read-only adoptedStyleSheets
      }
      return;
    }

    const popupWin = popupDoc.defaultView;
    const SheetCtor = popupWin?.CSSStyleSheet;
    if (SheetCtor && "adoptedStyleSheets" in popupDoc) {
      try {
        const copies: CSSStyleSheet[] = [];
        for (const sheet of sheets) {
          const cssText = Array.from(sheet.cssRules).map((r) => r.cssText).join("\n");
          const copy = new SheetCtor();
          if (typeof copy.replaceSync !== "function") throw new Error("no_replaceSync");
          copy.replaceSync(cssText);
          copies.push(copy);
        }
        popupDoc.adoptedStyleSheets = copies;
        return;
      } catch {
        // Fall through to <style> element mirror when constructable stylesheets are unavailable.
      }
    }

    for (const sheet of sheets) {
      try {
        const cssText = Array.from(sheet.cssRules).map((r) => r.cssText).join("\n");
        const styleEl = popupDoc.createElement("style");
        styleEl.setAttribute("data-fleet-mirrored-adopted", "true");
        styleEl.textContent = cssText;
        insertMirroredNode(popupDoc, styleEl);
        adoptedFallbackNodes.push(styleEl);
      } catch {
        // Ignore unreadable stylesheet.
      }
    }
  };

  syncHeadNodes();
  syncAdopted();

  const observer = typeof MutationObserver !== "undefined" && screenDoc.head
    ? new MutationObserver(() => {
      syncHeadNodes();
    })
    : null;
  if (observer && screenDoc.head) {
    observer.observe(screenDoc.head, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["href", "rel", "media", "disabled"],
    });
  }

  return {
    syncAdopted,
    dispose() {
      observer?.disconnect();
      for (const mirror of mirroredBySource.values()) mirror.remove();
      mirroredBySource.clear();
      for (const node of adoptedFallbackNodes.splice(0, adoptedFallbackNodes.length)) {
        node.remove();
      }
    },
  };
}

/**
 * Mirrors `:root` theme attributes (`data-theme`, `data-view-mode`, etc.), classes,
 * `lang`, `dir`, and root font-size / CSS custom properties from the screen document into
 * the popup-layer document (always preserving `fleet-popup-doc` class and omitting `data-modal-open`).
 */
export function mirrorScreenRootToPopup(
  screenDoc: Document,
  popupDoc: Document,
): { readonly sync: () => void; readonly dispose: () => void } {
  const mirroredAttrNames = new Set<string>();
  const mirroredCustomProps = new Set<string>();

  const sync = (): void => {
    const src = screenDoc.documentElement;
    const dst = popupDoc.documentElement;
    if (!src || !dst) return;

    // 1) Mirror attributes (lang, dir, data-theme, data-view-mode, other data-* except data-modal-open).
    const nextAttrs = new Set<string>();
    for (const attr of Array.from(src.attributes)) {
      if (ROOT_ATTRIBUTES_NOT_MIRRORED.has(attr.name)) continue;
      if (attr.name === "lang" || attr.name === "dir" || attr.name.startsWith("data-")) {
        nextAttrs.add(attr.name);
        if (dst.getAttribute(attr.name) !== attr.value) {
          dst.setAttribute(attr.name, attr.value);
        }
      }
    }
    for (const prev of [...mirroredAttrNames]) {
      if (!nextAttrs.has(prev)) {
        dst.removeAttribute(prev);
      }
    }
    mirroredAttrNames.clear();
    for (const name of nextAttrs) mirroredAttrNames.add(name);

    // 2) Mirror class list while keeping POPUP_LAYER_DOC_CLASS.
    const nextClasses = new Set<string>([POPUP_LAYER_DOC_CLASS]);
    for (const cls of Array.from(src.classList)) {
      nextClasses.add(cls);
    }
    dst.className = [...nextClasses].join(" ");

    // 3) Mirror root fontSize and CSS custom properties (--*).
    const nextFontSize = src.style.fontSize;
    if (dst.style.fontSize !== nextFontSize) {
      dst.style.fontSize = nextFontSize;
    }
    const nextCustomProps = new Set<string>();
    for (let i = 0; i < src.style.length; i += 1) {
      const prop = src.style[i];
      if (!prop || !prop.startsWith("--")) continue;
      nextCustomProps.add(prop);
      const val = src.style.getPropertyValue(prop);
      if (dst.style.getPropertyValue(prop) !== val) {
        dst.style.setProperty(prop, val);
      }
    }
    for (const prevProp of [...mirroredCustomProps]) {
      if (!nextCustomProps.has(prevProp)) {
        dst.style.removeProperty(prevProp);
      }
    }
    mirroredCustomProps.clear();
    for (const prop of nextCustomProps) mirroredCustomProps.add(prop);
  };

  sync();

  const observer = typeof MutationObserver !== "undefined" && screenDoc.documentElement
    ? new MutationObserver(() => sync())
    : null;
  if (observer && screenDoc.documentElement) {
    observer.observe(screenDoc.documentElement, { attributes: true });
  }

  return {
    sync,
    dispose() {
      observer?.disconnect();
    },
  };
}

export function createSameDocumentPopupBackend(
  doc: Document = document,
): PopupLayerBackend {
  const container = doc.createElement("div");
  container.id = "fleet-desktop-popup-layer";
  container.setAttribute("data-popup-layer-mode", "same-document");
  container.setAttribute("data-hold-count", "0");
  container.setAttribute("data-show-count", "0");
  container.className = "fleet-popup-layer";
  doc.body.appendChild(container);

  const root = createSlotValue<HTMLElement | null>(container);

  return {
    root,
    syncCounts(holdCount, showCount) {
      container.setAttribute("data-hold-count", String(holdCount));
      container.setAttribute("data-show-count", String(showCount));
      container.classList.toggle("is-holding", holdCount > 0);
      container.classList.toggle("is-showing", holdCount === 0 && showCount > 0);
    },
    dispose() {
      root.set(null);
      container.remove();
    },
  };
}

export interface ChildWindowPopupBackendOptions {
  readonly screenDocument?: Document;
  readonly layerUrl?: string;
  readonly openWindow?: (url: string, target: string) => Window | null;
  readonly readyTimeoutMs?: number;
  readonly fallbackToSameDocument?: boolean;
}

function defaultLayerUrl(bridge: PopupLayerBridgeSlice, screenDoc: Document): string {
  if (bridge.bootstrap.popupLayer.layerUrl) return bridge.bootstrap.popupLayer.layerUrl;
  const origin = screenDoc.defaultView?.location?.origin;
  if (origin && origin !== "null" && origin.startsWith("fleet-desktop://")) {
    return `${origin}/popup.html`;
  }
  return "/popup.html";
}

function ensurePopupRootElement(popupDoc: Document): HTMLElement {
  if (popupDoc.documentElement) {
    popupDoc.documentElement.classList.add(POPUP_LAYER_DOC_CLASS);
  }
  if (popupDoc.body) {
    popupDoc.body.classList.add(POPUP_LAYER_BODY_CLASS);
  }
  let rootEl = popupDoc.getElementById(POPUP_LAYER_ROOT_ID);
  if (!rootEl) {
    rootEl = popupDoc.createElement("div");
    rootEl.id = POPUP_LAYER_ROOT_ID;
    rootEl.className = "fleet-popup-root";
    rootEl.setAttribute("data-popup-layer-mode", "child-window");
    popupDoc.body?.appendChild(rootEl);
  }
  return rootEl;
}

/**
 * Two-document Desktop popup-layer backend (`screen/popup.html` opened via `window.open` so
 * main's `setWindowOpenHandler` mounts it in the same renderer process with direct DOM access).
 * Falls back cleanly to `createSameDocumentPopupBackend` if `window.open` is unavailable or refused.
 */
export function createChildWindowPopupBackend(
  bridge: PopupLayerBridgeSlice,
  options: ChildWindowPopupBackendOptions = {},
): PopupLayerBackend {
  const screenDoc = options.screenDocument ?? document;
  const screenWin = screenDoc.defaultView;
  const openWin = options.openWindow
    ?? (screenWin && typeof screenWin.open === "function"
      ? (url: string, target: string) => screenWin.open(url, target)
      : null);
  const url = options.layerUrl ?? defaultLayerUrl(bridge, screenDoc);
  const timeoutMs = options.readyTimeoutMs ?? 5_000;
  const allowFallback = options.fallbackToSameDocument !== false;

  const root = createSlotValue<HTMLElement | null>(null);
  let disposed = false;
  let currentHoldCount = 0;
  let currentShowCount = 0;
  let fallbackBackend: PopupLayerBackend | null = null;
  let popupWin: Window | null = null;
  let popupRootEl: HTMLElement | null = null;
  let styleMirror: { readonly syncAdopted: () => void; readonly dispose: () => void } | null = null;
  let rootMirror: { readonly sync: () => void; readonly dispose: () => void } | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;

  const activateFallback = (): void => {
    if (disposed || !allowFallback || fallbackBackend) return;
    const fb = createSameDocumentPopupBackend(screenDoc);
    fallbackBackend = fb;
    fb.syncCounts(currentHoldCount, currentShowCount);
    root.set(fb.root.get());
  };

  const attachToPopupDocument = (win: Window): void => {
    if (disposed) return;
    const popupDoc = win.document;
    const container = ensurePopupRootElement(popupDoc);
    popupRootEl = container;
    container.setAttribute("data-hold-count", String(currentHoldCount));
    container.setAttribute("data-show-count", String(currentShowCount));

    styleMirror = mirrorScreenStylesToPopup(screenDoc, popupDoc);
    rootMirror = mirrorScreenRootToPopup(screenDoc, popupDoc);

    root.set(container);
  };

  let opened: Window | null = null;
  if (openWin) {
    try {
      opened = openWin(url, "fleet-popup-layer");
    } catch {
      opened = null;
    }
  }

  if (!opened) {
    activateFallback();
  } else {
    popupWin = opened;
    const tryReady = (): boolean => {
      if (disposed || !popupWin) return true;
      try {
        const d = popupWin.document;
        if (isPopupWindowDocumentReady(d)) {
          attachToPopupDocument(popupWin);
          return true;
        }
      } catch {
        // Still navigating into fleet-desktop://app/popup.html
      }
      return false;
    };

    if (!tryReady()) {
      const deadline = Date.now() + timeoutMs;
      const poll = (): void => {
        pollTimer = null;
        if (disposed) return;
        if (tryReady()) return;
        if (Date.now() >= deadline) {
          try {
            if (popupWin && !popupWin.closed) popupWin.close();
          } catch { /* ignore */ }
          popupWin = null;
          activateFallback();
          return;
        }
        pollTimer = setTimeout(poll, 10);
      };
      pollTimer = setTimeout(poll, 10);
    }
  }

  return {
    root,
    syncCounts(holdCount, showCount) {
      currentHoldCount = holdCount;
      currentShowCount = showCount;
      if (fallbackBackend) {
        fallbackBackend.syncCounts(holdCount, showCount);
        return;
      }
      if (popupRootEl) {
        popupRootEl.setAttribute("data-hold-count", String(holdCount));
        popupRootEl.setAttribute("data-show-count", String(showCount));
      }
    },
    syncAdoptedStyleSheets() {
      styleMirror?.syncAdopted();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (pollTimer !== null) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      styleMirror?.dispose();
      styleMirror = null;
      rootMirror?.dispose();
      rootMirror = null;
      popupRootEl = null;
      if (fallbackBackend) {
        fallbackBackend.dispose();
        fallbackBackend = null;
      }
      root.set(null);
      if (popupWin) {
        try {
          if (!popupWin.closed) popupWin.close();
        } catch { /* ignore */ }
        popupWin = null;
      }
    },
  };
}

function isPopupWindowDocumentReady(d: Document | null | undefined): d is Document {
  if (!d || !d.body) return false;
  if (d.readyState !== "complete" && d.readyState !== "interactive") return false;
  // Real Chromium/Electron `window.open(url)` synchronously returns an initial `about:blank`
  // document (`readyState === "complete"`, empty `<body>`) before `popup.html` commits.
  // Attaching to that transient document loses the portal root and mirrored styles as soon as
  // `popup.html` replaces it. Wait until either the document navigates off `about:blank` or
  // `#fleet-popup-root` is already present (e.g. jsdom iframe fixtures).
  const href = d.URL || d.location?.href || "";
  const isTransientBlank = href === "about:blank" && d.getElementById(POPUP_LAYER_ROOT_ID) === null;
  return !isTransientBlank;
}

function resolvePopupPoolOrigin(screenDoc: Document, explicitOrigin?: string): string {
  if (explicitOrigin && explicitOrigin.length > 0) return explicitOrigin;
  const loc = screenDoc.defaultView?.location;
  if (loc && loc.protocol === "fleet-desktop:" && loc.host) {
    return `${loc.protocol}//${loc.host}`;
  }
  return "fleet-desktop://app";
}

function clampRectToViewportCss(
  rect: BridgePopupRect,
  vw: number,
  vh: number,
): BridgePopupRect | null {
  if (
    !Number.isFinite(rect.x)
    || !Number.isFinite(rect.y)
    || !Number.isFinite(rect.width)
    || !Number.isFinite(rect.height)
    || rect.width <= 0
    || rect.height <= 0
  ) {
    return null;
  }
  const maxW = Math.max(1, Math.round(vw));
  const maxH = Math.max(1, Math.round(vh));
  const x1 = Math.max(0, Math.min(maxW, Math.round(rect.x)));
  const y1 = Math.max(0, Math.min(maxH, Math.round(rect.y)));
  const x2 = Math.max(0, Math.min(maxW, Math.round(rect.x + rect.width)));
  const y2 = Math.max(0, Math.min(maxH, Math.round(rect.y + rect.height)));
  const width = x2 - x1;
  const height = y2 - y1;
  if (width < 1 || height < 1) return null;
  return { x: x1, y: y1, width, height };
}

function measureSlotContentUnionRect(
  rootEl: HTMLElement | null,
  offset: { readonly x: number; readonly y: number },
  vw: number,
  vh: number,
): BridgePopupRect | null {
  if (!rootEl) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const candidates = rootEl.querySelectorAll<HTMLElement>("[data-popup-layer-content], [role='dialog'], [role='alertdialog'], [role='status'], [role='alert'], [role='menu'], [role='listbox']");
  const elements = candidates.length > 0 ? Array.from(candidates) : Array.from(rootEl.children).filter((n): n is HTMLElement => n instanceof HTMLElement);
  for (const el of elements) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    minX = Math.min(minX, r.left + offset.x);
    minY = Math.min(minY, r.top + offset.y);
    maxX = Math.max(maxX, r.right + offset.x);
    maxY = Math.max(maxY, r.bottom + offset.y);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return clampRectToViewportCss(
    { x: minX - 8, y: minY - 8, width: maxX - minX + 16, height: maxY - minY + 16 },
    vw,
    vh,
  );
}

/**
 * 4-slot `E-chrome-split` (`view-pool`) popup layer backend.
 *
 * - Pre-opens the 4 fixed slots (`primary`, `guard`, `toast`, `rail`) via
 *   `window.open("fleet-desktop://app/popup.html?slot=<id>")` so main wraps Chromium's
 *   opener-bound `WebContents` into transparent views sharing the screen renderer process.
 * - Mirrors screen stylesheets (`@fleet-console/screen/theme.css` `<link>`/`<style>`/`adoptedStyleSheets`)
 *   and `:root` theme attributes live into every slot document — zero copied theme tokens.
 * - Exposes `PopupLayerSlot.root` on the `primary` slot's `#fleet-popup-root`, keeping Screen
 *   `hold()`/`show()` escalation separate from Chrome's pane-bounded `chromePool.setSlotRect(...)`.
 * - Falls back cleanly to a same-document container when `window.open` returns `null` (e.g., jsdom).
 */
export function createViewPoolPopupBackend(
  bridge: PopupLayerBridgeSlice,
  options: ViewPoolPopupBackendOptions = {},
): PopupLayerBackend & { readonly chromePool: ChromePopupPool } {
  const screenDoc = options.screenDocument ?? (typeof document !== "undefined" ? document : null);
  const screenWin = screenDoc?.defaultView ?? (typeof window !== "undefined" ? window : null);
  const openWindow = options.openWindow ?? (screenWin ? screenWin.open.bind(screenWin) : null);
  const timeoutMs = options.readyTimeoutMs ?? 5_000;
  const origin = screenDoc ? resolvePopupPoolOrigin(screenDoc, options.origin) : "fleet-desktop://app";

  interface SlotState {
    readonly slot: PopupLayerSlotId;
    readonly root: MutableSlotValue<HTMLElement | null>;
    win: Window | null;
    rootEl: HTMLElement | null;
    styleMirror: { readonly syncAdopted: () => void; readonly dispose: () => void } | null;
    rootMirror: { readonly dispose: () => void } | null;
    disposeCatcher: (() => void) | null;
    pollTimer: ReturnType<typeof setTimeout> | null;
    offset: { x: number; y: number };
    usingFallback: boolean;
  }

  const slotStates = new Map<PopupLayerSlotId, SlotState>();
  const chromeRects = new Map<
    PopupLayerSlotId,
    {
      readonly rect: BridgePopupRect;
      readonly zIndex: number;
      readonly inputMode: BridgePopupSlotInputMode;
      readonly hasHitRect: boolean;
      readonly hitRect: BridgePopupRect | null;
    }
  >();
  let screenHoldCount = 0;
  let screenShowCount = 0;
  let disposed = false;
  let lastSentSlotsJson = "";
  let slotsRetryFrameId: number | null = null;
  let slotsRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let currentActiveSlots: readonly BridgePopupSlotRect[] = [];
  let fallbackContainer: HTMLElement | null = null;

  const cancelScheduledSlotsRetry = (): void => {
    if (slotsRetryFrameId !== null && typeof screenWin?.cancelAnimationFrame === "function") {
      screenWin.cancelAnimationFrame(slotsRetryFrameId);
      slotsRetryFrameId = null;
    }
    if (slotsRetryTimer !== null) {
      clearTimeout(slotsRetryTimer);
      slotsRetryTimer = null;
    }
  };

  const scheduleSlotsRetry = (): void => {
    if (disposed || slotsRetryFrameId !== null || slotsRetryTimer !== null) return;
    if (typeof screenWin?.requestAnimationFrame === "function") {
      slotsRetryFrameId = screenWin.requestAnimationFrame(() => {
        slotsRetryFrameId = null;
        if (!disposed) reconcileSlots();
      });
      return;
    }
    slotsRetryTimer = setTimeout(() => {
      slotsRetryTimer = null;
      if (!disposed) reconcileSlots();
    }, 16);
  };

  const ensureFallbackContainer = (): HTMLElement | null => {
    if (!screenDoc) return null;
    if (fallbackContainer && fallbackContainer.isConnected) return fallbackContainer;
    const container = screenDoc.createElement("div");
    container.id = `${POPUP_LAYER_ROOT_ID}-pool-fallback`;
    container.setAttribute("data-popup-layer-mode", "same-document");
    container.style.position = "fixed";
    container.style.inset = "0";
    container.style.zIndex = "9999";
    container.style.pointerEvents = "none";
    (screenDoc.body ?? screenDoc.documentElement)?.appendChild(container);
    fallbackContainer = container;
    return container;
  };

  const readViewportSize = (): { readonly width: number; readonly height: number } => {
    if (options.getViewportSize) {
      const custom = options.getViewportSize();
      if (Number.isFinite(custom.width) && custom.width > 0 && Number.isFinite(custom.height) && custom.height > 0) {
        return { width: Math.round(custom.width), height: Math.round(custom.height) };
      }
    }
    const w = screenWin?.innerWidth ?? 0;
    const h = screenWin?.innerHeight ?? 0;
    return {
      width: Number.isFinite(w) && w > 0 ? Math.round(w) : 1200,
      height: Number.isFinite(h) && h > 0 ? Math.round(h) : 800,
    };
  };

  const applySlotCssOffset = (
    state: SlotState,
    rect: BridgePopupRect | null,
    vw: number,
    vh: number,
  ): void => {
    const offsetX = rect ? rect.x : 0;
    const offsetY = rect ? rect.y : 0;
    state.offset = { x: offsetX, y: offsetY };
    const el = state.rootEl;
    if (!el || state.usingFallback) return;
    el.setAttribute("data-slot-offset", "true");
    el.style.setProperty("--fleet-screen-width", `${vw}px`);
    el.style.setProperty("--fleet-screen-height", `${vh}px`);
    el.style.setProperty("--fleet-slot-offset-x", `${offsetX}px`);
    el.style.setProperty("--fleet-slot-offset-y", `${offsetY}px`);
  };

  const reconcileSlots = (): void => {
    if (disposed) return;
    const { width: vw, height: vh } = readViewportSize();
    const nextSlots: BridgePopupSlotRect[] = [];

    for (const slotId of POPUP_LAYER_SLOT_IDS) {
      const state = slotStates.get(slotId);
      if (!state) continue;
      let effectiveRect: BridgePopupRect | null = null;
      let zIndex: number = POPUP_LAYER_SLOT_DEFAULT_Z[slotId];
      let inputMode: BridgePopupSlotInputMode = slotId === "primary" ? "hold" : "passive";
      let hasHitRect = false;
      let effectiveHitRect: BridgePopupRect | null = null;

      if (slotId === "primary") {
        if (screenHoldCount > 0) {
          // Escalated screen modal/popup covers full host window above both Console and native page view.
          effectiveRect = { x: 0, y: 0, width: vw, height: vh };
          zIndex = POPUP_LAYER_SLOT_DEFAULT_Z.primary;
          inputMode = "hold";
        } else {
          const chromeEntry = chromeRects.get("primary");
          if (chromeEntry) {
            effectiveRect = clampRectToViewportCss(chromeEntry.rect, vw, vh);
            zIndex = chromeEntry.zIndex;
            inputMode = chromeEntry.inputMode;
          } else if (screenShowCount > 0) {
            effectiveRect =
              measureSlotContentUnionRect(state.rootEl, state.offset, vw, vh)
              ?? { x: 0, y: 0, width: vw, height: vh };
            zIndex = POPUP_LAYER_SLOT_DEFAULT_Z.primary;
            inputMode = "passive";
          }
        }
      } else {
        const chromeEntry = chromeRects.get(slotId);
        if (chromeEntry) {
          effectiveRect = clampRectToViewportCss(chromeEntry.rect, vw, vh);
          zIndex = slotId === "guard" ? POPUP_LAYER_SLOT_DEFAULT_Z.guard : chromeEntry.zIndex;
          inputMode = chromeEntry.inputMode;
          if (slotId === "toast" && inputMode === "passive" && chromeEntry.hasHitRect && effectiveRect !== null) {
            hasHitRect = true;
            effectiveHitRect = chromeEntry.hitRect
              ? clampRectToViewportCss(chromeEntry.hitRect, vw, vh)
              : null;
          }
        }
      }

      applySlotCssOffset(state, effectiveRect, vw, vh);
      nextSlots.push({
        slot: slotId,
        rect: effectiveRect,
        zIndex,
        inputMode,
        ...(hasHitRect ? { hitRect: effectiveHitRect } : {}),
      });
    }

    currentActiveSlots = nextSlots;
    const serialized = JSON.stringify(nextSlots);
    if (serialized !== lastSentSlotsJson) {
      lastSentSlotsJson = serialized;
      void bridge.popups.setSlots({ slots: nextSlots }).catch(() => {
        // 예산 거절 등으로 실패하면 다음 프레임에 최신 슬롯 배치를 다시 보낸다.
        if (!disposed && lastSentSlotsJson === serialized) {
          lastSentSlotsJson = "";
          scheduleSlotsRetry();
        }
      });
    }
  };

  const attachSlotFallback = (state: SlotState): void => {
    if (disposed || state.rootEl) return;
    state.usingFallback = true;
    const parent = ensureFallbackContainer();
    if (!parent || !screenDoc) return;
    const el = screenDoc.createElement("div");
    el.setAttribute("data-popup-slot", state.slot);
    el.setAttribute("data-popup-layer-mode", "same-document");
    el.style.position = "fixed";
    el.style.inset = "0";
    el.style.pointerEvents = "none";
    parent.appendChild(el);
    state.rootEl = el;
    state.root.set(el);
    reconcileSlots();
  };

  const attachSlotDocument = (state: SlotState, popupWin: Window): void => {
    if (disposed || !screenDoc) return;
    const popupDoc = popupWin.document;
    if (!popupDoc || !popupDoc.documentElement) return;
    popupDoc.documentElement.classList.add(POPUP_LAYER_DOC_CLASS);
    popupDoc.body?.classList.add(POPUP_LAYER_BODY_CLASS);
    let rootEl = popupDoc.getElementById(POPUP_LAYER_ROOT_ID);
    if (!rootEl) {
      rootEl = popupDoc.createElement("div");
      rootEl.id = POPUP_LAYER_ROOT_ID;
      (popupDoc.body ?? popupDoc.documentElement).appendChild(rootEl);
    }
    rootEl.setAttribute("data-popup-layer-mode", "view-pool");
    rootEl.setAttribute("data-popup-slot", state.slot);
    rootEl.setAttribute("data-slot-offset", "true");
    if (state.slot === "primary") {
      rootEl.setAttribute("data-hold-count", String(screenHoldCount));
      rootEl.setAttribute("data-show-count", String(screenShowCount));
    }

    state.styleMirror = mirrorScreenStylesToPopup(screenDoc, popupDoc);
    state.rootMirror = mirrorScreenRootToPopup(screenDoc, popupDoc);
    if (state.slot === "toast" && popupDoc.body) {
      // Transparent sibling behind `#fleet-popup-root` in `popup.html?slot=toast` (view-pool only).
      // Interactive action toasts sit above it; shadow-margin / non-action clicks hit this catcher
      // so the exact per-event OS modifiers reach main's pending `before-mouse-event` without
      // transmitting targets or coordinates.
      const catcher = popupDoc.createElement("div");
      catcher.setAttribute("data-toast-passthrough-catcher", "true");
      catcher.style.position = "fixed";
      catcher.style.inset = "0";
      catcher.style.zIndex = "0";
      catcher.style.background = "transparent";
      catcher.style.pointerEvents = "auto";
      catcher.style.userSelect = "none";
      const onPassThroughMouse = (event: MouseEvent): void => {
        if (event.target !== catcher) return;
        if ((event.type === "mousedown" || event.type === "mouseup") && (event.button < 0 || event.button > 2)) {
          return;
        }
        event.preventDefault();
        const type =
          event.type === "mousedown"
            ? "mouseDown"
            : event.type === "mouseup"
              ? "mouseUp"
              : "contextMenu";
        void bridge.popups.completeToastMouse?.({
          type,
          modifiers: {
            shift: event.shiftKey,
            control: event.ctrlKey,
            alt: event.altKey,
            meta: event.metaKey,
          },
        }).catch(() => undefined);
      };
      catcher.addEventListener("mousedown", onPassThroughMouse);
      catcher.addEventListener("mouseup", onPassThroughMouse);
      catcher.addEventListener("contextmenu", onPassThroughMouse);
      popupDoc.body.insertBefore(catcher, rootEl);
      state.disposeCatcher = () => {
        catcher.removeEventListener("mousedown", onPassThroughMouse);
        catcher.removeEventListener("mouseup", onPassThroughMouse);
        catcher.removeEventListener("contextmenu", onPassThroughMouse);
        catcher.remove();
      };
    }
    state.rootEl = rootEl;
    state.usingFallback = false;
    state.root.set(rootEl);
    reconcileSlots();
  };

  // Pre-open all 4 fixed slots immediately when the window loads (Judgment Condition #2).
  for (const slotId of POPUP_LAYER_SLOT_IDS) {
    const state: SlotState = {
      slot: slotId,
      root: createSlotValue<HTMLElement | null>(null),
      win: null,
      rootEl: null,
      styleMirror: null,
      rootMirror: null,
      disposeCatcher: null,
      pollTimer: null,
      offset: { x: 0, y: 0 },
      usingFallback: false,
    };
    slotStates.set(slotId, state);

    let opened: Window | null = null;
    if (openWindow && screenDoc) {
      try {
        opened = openWindow(buildPopupSlotUrl(origin, slotId), `fleet-popup-${slotId}`, "popup=yes,width=240,height=80");
      } catch {
        opened = null;
      }
    }

    if (!opened) {
      attachSlotFallback(state);
      continue;
    }

    state.win = opened;
    const tryReady = (): boolean => {
      if (disposed || !state.win) return true;
      try {
        const d = state.win.document;
        if (isPopupWindowDocumentReady(d)) {
          attachSlotDocument(state, state.win);
          return true;
        }
      } catch {
        // Still navigating into fleet-desktop://app/popup.html?slot=<id>
      }
      return false;
    };

    if (!tryReady()) {
      const deadline = Date.now() + timeoutMs;
      const poll = (): void => {
        state.pollTimer = null;
        if (disposed) return;
        if (tryReady()) return;
        if (Date.now() >= deadline) {
          try {
            if (state.win && !state.win.closed) state.win.close();
          } catch { /* ignore */ }
          state.win = null;
          attachSlotFallback(state);
          return;
        }
        state.pollTimer = setTimeout(poll, 10);
      };
      state.pollTimer = setTimeout(poll, 10);
    }
  }

  const onHostResize = (): void => {
    reconcileSlots();
  };
  screenWin?.addEventListener("resize", onHostResize);

  const primaryState = slotStates.get("primary")!;
  const chromePool: ChromePopupPool = {
    get mode(): "view-pool" | "fallback" {
      return primaryState.usingFallback ? "fallback" : "view-pool";
    },
    getSlot(slotId) {
      const state = slotStates.get(slotId)!;
      return {
        slot: slotId,
        root: state.root,
        getOffset: () => ({ x: state.offset.x, y: state.offset.y }),
      };
    },
    setSlotRect(slotId, rect, opts) {
      if (disposed) return;
      if (rect === null) {
        chromeRects.delete(slotId);
      } else {
        const inputMode = opts?.inputMode ?? (slotId === "primary" ? "hold" : "passive");
        const hasHitRect = slotId === "toast" && inputMode === "passive" && opts !== undefined && "hitRect" in opts && opts.hitRect !== undefined;
        chromeRects.set(slotId, {
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          zIndex: opts?.zIndex ?? POPUP_LAYER_SLOT_DEFAULT_Z[slotId],
          inputMode,
          hasHitRect,
          hitRect: hasHitRect && opts.hitRect
            ? { x: opts.hitRect.x, y: opts.hitRect.y, width: opts.hitRect.width, height: opts.hitRect.height }
            : null,
        });
      }
      reconcileSlots();
    },
    getSlotOffset(slotId) {
      const state = slotStates.get(slotId);
      return state ? { x: state.offset.x, y: state.offset.y } : { x: 0, y: 0 };
    },
    getActiveSlots() {
      return currentActiveSlots;
    },
    getScreenHoldCount() {
      return screenHoldCount;
    },
  };

  return {
    root: primaryState.root,
    chromePool,
    syncCounts(holdCount, showCount) {
      screenHoldCount = holdCount;
      screenShowCount = showCount;
      if (primaryState.rootEl) {
        primaryState.rootEl.setAttribute("data-hold-count", String(holdCount));
        primaryState.rootEl.setAttribute("data-show-count", String(showCount));
      }
      reconcileSlots();
    },
    syncAdoptedStyleSheets() {
      for (const state of slotStates.values()) {
        state.styleMirror?.syncAdopted();
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelScheduledSlotsRetry();
      screenWin?.removeEventListener("resize", onHostResize);
      chromeRects.clear();
      screenHoldCount = 0;
      screenShowCount = 0;
      for (const state of slotStates.values()) {
        if (state.pollTimer !== null) {
          clearTimeout(state.pollTimer);
          state.pollTimer = null;
        }
        state.styleMirror?.dispose();
        state.styleMirror = null;
        state.rootMirror?.dispose();
        state.rootMirror = null;
        state.disposeCatcher?.();
        state.disposeCatcher = null;
        state.rootEl = null;
        state.root.set(null);
        if (state.win) {
          try {
            if (!state.win.closed) state.win.close();
          } catch { /* ignore */ }
          state.win = null;
        }
      }
      if (fallbackContainer) {
        fallbackContainer.remove();
        fallbackContainer = null;
      }
    },
  };
}

export interface PopupLayerSlotOptions {
  readonly backend?: PopupLayerBackend;
  readonly childWindowOptions?: ChildWindowPopupBackendOptions;
  readonly viewPoolOptions?: ViewPoolPopupBackendOptions;
}

export function createPopupLayerSlot(
  bridge: PopupLayerBridgeSlice,
  options: PopupLayerSlotOptions = {},
): {
  readonly slot: PopupLayerSlot;
  readonly chromePool: ChromePopupPool | null;
  readonly getCounts: () => { readonly holdCount: number; readonly showCount: number };
  readonly dispose: () => void;
} {
  const backend = options.backend
    ?? (bridge.bootstrap.popupLayer.mode === "view-pool"
      ? createViewPoolPopupBackend(bridge, options.viewPoolOptions)
      : bridge.bootstrap.popupLayer.mode === "child-window"
        ? createChildWindowPopupBackend(bridge, options.childWindowOptions)
        : createSameDocumentPopupBackend());

  let holdCount = 0;
  let showCount = 0;
  let slotDisposed = false;
  let stateRetryTimer: ReturnType<typeof setTimeout> | null = null;

  const notify = (): void => {
    if (slotDisposed) return;
    backend.syncCounts(holdCount, showCount);
    const sentHold = holdCount;
    const sentShow = showCount;
    void bridge.popups.setState({ holdCount: sentHold, showCount: sentShow }).catch(() => {
      if (slotDisposed || holdCount !== sentHold || showCount !== sentShow || stateRetryTimer !== null) return;
      stateRetryTimer = setTimeout(() => {
        stateRetryTimer = null;
        if (!slotDisposed) notify();
      }, 16);
    });
  };

  const slot: PopupLayerSlot = {
    root: backend.root,
    hold() {
      holdCount += 1;
      notify();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holdCount = Math.max(0, holdCount - 1);
        notify();
      };
    },
    show() {
      showCount += 1;
      notify();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        showCount = Math.max(0, showCount - 1);
        notify();
      };
    },
  };

  return {
    slot,
    chromePool: backend.chromePool ?? null,
    getCounts: () => ({ holdCount, showCount }),
    dispose() {
      slotDisposed = true;
      if (stateRetryTimer !== null) {
        clearTimeout(stateRetryTimer);
        stateRetryTimer = null;
      }
      holdCount = 0;
      showCount = 0;
      backend.dispose();
    },
  };
}
