import type { DesktopBridgeClient } from "../bridge-client.js";
import type { PopupLayerSlot, SlotValue } from "./contract.js";
import { createSlotValue } from "./slot-value.js";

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

function defaultLayerUrl(bridge: DesktopBridgeClient, screenDoc: Document): string {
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

function isInteractivePopupElement(
  el: Element | null,
  popupDoc: Document,
  popupRoot: HTMLElement,
): boolean {
  if (!el) return false;
  if (el === popupDoc.documentElement || el === popupDoc.body || el === popupRoot) return false;
  const win = popupDoc.defaultView;
  if (!win || typeof win.getComputedStyle !== "function") return true;
  const pe = win.getComputedStyle(el).pointerEvents;
  return Boolean(pe && pe !== "none");
}

/**
 * Production Desktop popup-layer backend (`screen/popup.html` opened via `window.open` so
 * main's `setWindowOpenHandler` mounts it in the same renderer process with direct DOM access).
 * Falls back cleanly to `createSameDocumentPopupBackend` if `window.open` is unavailable or refused.
 */
export function createChildWindowPopupBackend(
  bridge: DesktopBridgeClient,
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
  let lastPassThroughIgnored = true;
  let fallbackBackend: PopupLayerBackend | null = null;
  let popupWin: Window | null = null;
  let popupRootEl: HTMLElement | null = null;
  let styleMirror: { readonly syncAdopted: () => void; readonly dispose: () => void } | null = null;
  let rootMirror: { readonly sync: () => void; readonly dispose: () => void } | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let cleanupPointerListeners: (() => void) | null = null;

  const updatePointerPassThrough = (ignore: boolean): void => {
    if (ignore === lastPassThroughIgnored) return;
    lastPassThroughIgnored = ignore;
    void bridge.popups.setPointerPassThrough?.({ ignore });
  };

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

    // Dynamic elementFromPoint pointer pass-through while showCount > 0 && holdCount === 0 (B-efp).
    const onMouseMove = (ev: MouseEvent): void => {
      if (disposed || currentHoldCount > 0 || currentShowCount <= 0) return;
      if (typeof popupDoc.elementFromPoint !== "function") return;
      const hit = popupDoc.elementFromPoint(ev.clientX, ev.clientY);
      const interactive = isInteractivePopupElement(hit, popupDoc, container);
      updatePointerPassThrough(!interactive);
    };
    const onMouseLeave = (): void => {
      if (disposed || currentHoldCount > 0 || currentShowCount <= 0) return;
      updatePointerPassThrough(true);
    };
    popupDoc.addEventListener("mousemove", onMouseMove, true);
    popupDoc.documentElement?.addEventListener("mouseleave", onMouseLeave);
    cleanupPointerListeners = () => {
      popupDoc.removeEventListener("mousemove", onMouseMove, true);
      popupDoc.documentElement?.removeEventListener("mouseleave", onMouseLeave);
    };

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
        if (d && (d.readyState === "complete" || d.readyState === "interactive") && d.body) {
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
      if (holdCount > 0) {
        lastPassThroughIgnored = false;
      } else if (showCount === 0) {
        lastPassThroughIgnored = true;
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
      cleanupPointerListeners?.();
      cleanupPointerListeners = null;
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

export interface PopupLayerSlotOptions {
  readonly backend?: PopupLayerBackend;
  readonly childWindowOptions?: ChildWindowPopupBackendOptions;
}

export function createPopupLayerSlot(
  bridge: DesktopBridgeClient,
  options: PopupLayerSlotOptions = {},
): {
  readonly slot: PopupLayerSlot;
  readonly getCounts: () => { readonly holdCount: number; readonly showCount: number };
  readonly dispose: () => void;
} {
  const backend = options.backend
    ?? (bridge.bootstrap.popupLayer.mode === "child-window"
      ? createChildWindowPopupBackend(bridge, options.childWindowOptions)
      : createSameDocumentPopupBackend());

  let holdCount = 0;
  let showCount = 0;

  const notify = (): void => {
    backend.syncCounts(holdCount, showCount);
    void bridge.popups.setState({ holdCount, showCount });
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
    getCounts: () => ({ holdCount, showCount }),
    dispose() {
      holdCount = 0;
      showCount = 0;
      backend.dispose();
    },
  };
}
