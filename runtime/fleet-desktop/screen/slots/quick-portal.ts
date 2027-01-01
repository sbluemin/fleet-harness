import {
  mirrorScreenRootToPopup,
  mirrorScreenStylesToPopup,
  POPUP_LAYER_BODY_CLASS,
  POPUP_LAYER_DOC_CLASS,
  POPUP_LAYER_ROOT_ID,
} from "./popups.js";
import type { SlotValue } from "./contract.js";
import { createSlotValue } from "./slot-value.js";

const DEFAULT_QUICK_SLOT_PATH = "/popup.html?slot=quick";
const QUICK_SLOT_WINDOW_NAME = "fleet-companion-quick";
const DEFAULT_READY_TIMEOUT_MS = 5_000;
const READY_POLL_INTERVAL_MS = 10;

export interface QuickPortalSlotOptions {
  readonly screenDocument?: Document;
  readonly openWindow?: (url: string, target?: string, features?: string) => Window | null;
  readonly slotUrl?: string;
  readonly readyTimeoutMs?: number;
  readonly onDocumentReady?: (popupDoc: Document) => (() => void) | void;
}

export interface QuickPortalSlot {
  readonly root: SlotValue<HTMLElement | null>;
  ensure(): void;
  warmUp(): void;
  dispose(): void;
}

function defaultQuickSlotUrl(screenDoc: Document): string | null {
  const origin = screenDoc.defaultView?.location?.origin;
  if (origin && origin !== "null" && origin.startsWith("fleet-desktop://")) {
    return `${origin}${DEFAULT_QUICK_SLOT_PATH}`;
  }
  return null;
}

function isQuickWindowDocumentReady(d: Document | null | undefined): d is Document {
  if (!d || !d.head || !d.body) return false;
  if (d.readyState !== "complete" && d.readyState !== "interactive") return false;
  // Real Chromium/Electron `window.open(url)` synchronously returns a transient `about:blank`
  // document before `popup.html?slot=quick` commits. Wait for the committed popup document so
  // mirrored styles, `#fleet-popup-root`, and `pagehide` listeners survive navigation.
  const href = d.URL || d.location?.href || "";
  const isTransientBlank = href === "about:blank" && d.getElementById(POPUP_LAYER_ROOT_ID) === null;
  return !isTransientBlank;
}

function ensureQuickRootElement(popupDoc: Document): HTMLElement {
  if (popupDoc.documentElement) {
    popupDoc.documentElement.classList.add(POPUP_LAYER_DOC_CLASS);
  }
  if (popupDoc.body) {
    popupDoc.body.classList.add(POPUP_LAYER_BODY_CLASS);
  }
  const existing = popupDoc.getElementById(POPUP_LAYER_ROOT_ID);
  if (existing) return existing;
  const created = popupDoc.createElement("div");
  created.id = POPUP_LAYER_ROOT_ID;
  (popupDoc.body ?? popupDoc.documentElement).appendChild(created);
  return created;
}

/**
 * 콘솔 창이 열려 있는 동안 투명 퀵 입력 패널(`quickPanel`)에 붙는 같은 렌더러 자식 문서 포털.
 * `popup.html?slot=quick`을 한 번 열어 스타일과 `:root` 테마를 미러링하고, `#fleet-popup-root`를 슬롯으로 내보낸다.
 */
export function createQuickPortalSlot(options: QuickPortalSlotOptions = {}): QuickPortalSlot {
  const screenDoc = options.screenDocument ?? (typeof document !== "undefined" ? document : null);
  const root = createSlotValue<HTMLElement | null>(null);
  let childWin: Window | null = null;
  let styleMirror: { readonly dispose: () => void } | null = null;
  let rootMirror: { readonly dispose: () => void } | null = null;
  let docCleanup: (() => void) | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let warmTimer: ReturnType<typeof setTimeout> | null = null;
  let opening = false;
  let disposed = false;

  const clearTimers = (): void => {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (warmTimer !== null) {
      clearTimeout(warmTimer);
      warmTimer = null;
    }
  };

  const cleanupMirrors = (): void => {
    try { docCleanup?.(); } catch { /* ignore */ }
    docCleanup = null;
    try { styleMirror?.dispose(); } catch { /* ignore */ }
    styleMirror = null;
    try { rootMirror?.dispose(); } catch { /* ignore */ }
    rootMirror = null;
  };

  const attachReady = (win: Window, popupDoc: Document): void => {
    if (disposed || !screenDoc || childWin !== win || win.closed) return;
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    cleanupMirrors();
    const mountRoot = ensureQuickRootElement(popupDoc);
    styleMirror = mirrorScreenStylesToPopup(screenDoc, popupDoc);
    rootMirror = mirrorScreenRootToPopup(screenDoc, popupDoc);
    const release = options.onDocumentReady?.(popupDoc);
    docCleanup = typeof release === "function" ? release : null;
    opening = false;
    try {
      win.addEventListener("pagehide", () => {
        if (childWin !== win) return;
        cleanupMirrors();
        childWin = null;
        opening = false;
        root.set(null);
      }, { once: true });
    } catch {
      // 무시
    }
    root.set(mountRoot);
  };

  const ensure = (): void => {
    if (disposed || !screenDoc) return;
    if (childWin && !childWin.closed && root.get() !== null) return;
    if (opening) return;
    const url = options.slotUrl ?? defaultQuickSlotUrl(screenDoc);
    if (!url) return;
    const opener = options.openWindow ?? screenDoc.defaultView?.open?.bind(screenDoc.defaultView);
    if (typeof opener !== "function") return;
    opening = true;
    let opened: Window | null = null;
    try {
      opened = opener(url, QUICK_SLOT_WINDOW_NAME);
    } catch {
      opened = null;
    }
    if (!opened) {
      opening = false;
      return;
    }
    childWin = opened;
    const tryReady = (): boolean => {
      if (disposed || childWin !== opened || opened.closed) return true;
      try {
        const popupDoc = opened.document;
        if (isQuickWindowDocumentReady(popupDoc)) {
          attachReady(opened, popupDoc);
          return true;
        }
      } catch {
        // Still navigating into fleet-desktop://app/popup.html?slot=quick
      }
      return false;
    };
    if (tryReady()) return;
    const deadline = Date.now() + Math.max(200, Math.round(options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS));
    const poll = (): void => {
      pollTimer = null;
      if (disposed || childWin !== opened) {
        opening = false;
        return;
      }
      if (tryReady()) return;
      if (Date.now() >= deadline) {
        opening = false;
        return;
      }
      pollTimer = setTimeout(poll, READY_POLL_INTERVAL_MS);
    };
    pollTimer = setTimeout(poll, READY_POLL_INTERVAL_MS);
  };

  const warmUp = (): void => {
    if (disposed || warmTimer !== null || (childWin && !childWin.closed)) return;
    warmTimer = setTimeout(() => {
      warmTimer = null;
      ensure();
    }, 150);
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    clearTimers();
    cleanupMirrors();
    opening = false;
    root.set(null);
    const win = childWin;
    childWin = null;
    if (win && !win.closed) {
      try { win.close(); } catch { /* ignore */ }
    }
  };

  return { root, ensure, warmUp, dispose };
}
