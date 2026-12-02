import { BROWSER_PASSWORD_SECRET_MAX_LENGTH } from "@fleet-console/protocol/desktop/browser-passwords";

import type { ChromeCssRect, ChromeSurfaceRef } from "../../bridge/chrome.js";
import type { PasswordPrompt } from "../browser-password-page.js";
import { surfaceRefKey } from "./surface-resolver.js";

/**
 * Isolated password-reveal overlay controller (lane design §6.1 item 2).
 *
 * Security invariants:
 * - Password plaintext NEVER enters the screen document or popup-layer document.
 * - Reveal text is rendered inside a dedicated ephemeral, scriptless, JS-disabled,
 *   channel-free view backed by a static `data:text/html` document with `script-src 'none'`.
 * - Every character of the plaintext is HTML-escaped; CSS color inputs are strictly validated.
 * - Stacking placement above the popup layer is delegated through `PasswordRevealOverlayMount`
 *   so the exact z-order adapts cleanly once the popup-layer implementation is finalized.
 */

/** Non-persistent memory-only partition — zero disk cache or cookie persistence. */
export const PASSWORD_REVEAL_PARTITION = "fleet-browser-password-reveal";

export const PASSWORD_REVEAL_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; img-src 'none'; font-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'";

export interface PasswordRevealWebPreferences {
  readonly sandbox: true;
  readonly contextIsolation: true;
  readonly nodeIntegration: false;
  readonly nodeIntegrationInWorker: false;
  readonly nodeIntegrationInSubFrames: false;
  readonly javascript: false;
  readonly webSecurity: true;
  readonly webviewTag: false;
  readonly allowRunningInsecureContent: false;
  readonly spellcheck: false;
  readonly navigateOnDragDrop: false;
  readonly backgroundThrottling: false;
  readonly partition: string;
}

export const PASSWORD_REVEAL_WEB_PREFERENCES: PasswordRevealWebPreferences = Object.freeze({
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  javascript: false,
  webSecurity: true,
  webviewTag: false,
  allowRunningInsecureContent: false,
  spellcheck: false,
  navigateOnDragDrop: false,
  backgroundThrottling: false,
  partition: PASSWORD_REVEAL_PARTITION,
});

export interface PasswordRevealStyle {
  readonly scheme?: "dark" | "light";
  readonly foreground?: string;
  readonly background?: string;
  readonly fontSizePx?: number;
}

export interface PasswordRevealDipBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Minimal view handle owned by main so unit tests run without Electron. */
export interface PasswordRevealViewHandle {
  loadUrl(url: string): Promise<void> | void;
  setBounds(bounds: PasswordRevealDipBounds): void;
  setZoomFactor?(zoom: number): void;
  setBackgroundColor?(color: string): void;
  close(): void;
  isDestroyed(): boolean;
}

/**
 * Host mounting seam placing the isolated password-reveal view above the popup layer.
 * Implemented by the host window once the popup-layer backend (child window vs top view) is finalized.
 */
export interface PasswordRevealOverlayMount {
  attach(windowId: string, view: PasswordRevealViewHandle, bounds: PasswordRevealDipBounds): void;
  updateBounds(windowId: string, view: PasswordRevealViewHandle, bounds: PasswordRevealDipBounds): void;
  detach(windowId: string, view: PasswordRevealViewHandle): void;
}

export interface PasswordRevealUpdateInput {
  readonly surface: ChromeSurfaceRef;
  readonly windowId: string;
  readonly promptId: string;
  readonly rect: ChromeCssRect | null;
  readonly prompt: PasswordPrompt | null;
  readonly zoom?: number;
  readonly viewportBounds?: PasswordRevealDipBounds | null;
  readonly style?: PasswordRevealStyle;
}

export interface PasswordRevealControllerDeps {
  readonly createView: (preferences: PasswordRevealWebPreferences) => PasswordRevealViewHandle;
  readonly mount: PasswordRevealOverlayMount;
}

export interface PasswordRevealController {
  /**
   * Show, reposition, or hide the isolated reveal view for one surface.
   * Returns `true` when the view is active, `false` when hidden or refused.
   * Never returns plaintext.
   */
  update(input: PasswordRevealUpdateInput): boolean;
  /** Reconcile active reveal view when `browserPasswordAgent`'s prompt changes or clears. */
  syncPrompt(surface: ChromeSurfaceRef, prompt: PasswordPrompt | null): void;
  clearForSurface(surface: ChromeSurfaceRef): void;
  clearForWindow(windowId: string): void;
  hasActive(surface: ChromeSurfaceRef): boolean;
  disposeAll(): void;
}

const SAFE_CSS_COLOR_RE =
  /^(?:transparent|#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla|oklch)\(\s*[0-9.%deg\s,/+-]{1,64}\))$/iu;

function escapeHtmlText(text: string): string {
  return text.replace(/[&<>"']/gu, (ch) => {
    switch (ch) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case '"': return "&quot;";
      case "'": return "&#39;";
      default: return ch;
    }
  });
}

function safeCssColor(raw: string | undefined, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  return SAFE_CSS_COLOR_RE.test(trimmed) ? trimmed : fallback;
}

function safeFontSizePx(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 12;
  return Math.min(28, Math.max(9, Math.round(raw * 10) / 10));
}

/**
 * Build a static, scriptless HTML document displaying only the escaped plaintext password.
 * Contains zero `<script>` tags, zero event handlers, zero interactive elements, and strict CSP.
 */
export function buildPasswordRevealHtml(plaintext: string, style: PasswordRevealStyle = {}): string {
  const scheme = style.scheme === "light" ? "light" : "dark";
  const fg = safeCssColor(style.foreground, scheme === "light" ? "#1c1c1e" : "#f5f5f7");
  const bg = safeCssColor(style.background, "transparent");
  const fontSize = safeFontSizePx(style.fontSizePx);
  const bounded = plaintext.slice(0, BROWSER_PASSWORD_SECRET_MAX_LENGTH);
  const escaped = escapeHtmlText(bounded);

  return [
    "<!doctype html>",
    `<meta charset="utf-8">`,
    `<meta http-equiv="Content-Security-Policy" content="${PASSWORD_REVEAL_CSP}">`,
    `<meta name="color-scheme" content="${scheme}">`,
    "<style>",
    `html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:${bg};color:${fg};}`,
    `body{display:flex;align-items:center;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:${fontSize}px;line-height:1.25;user-select:none;-webkit-user-select:none;}`,
    `.pw{display:block;width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;letter-spacing:0.02em;}`,
    "</style>",
    `<body><span class="pw">${escaped}</span></body>`,
  ].join("");
}

export function buildPasswordRevealDataUrl(plaintext: string, style: PasswordRevealStyle = {}): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(buildPasswordRevealHtml(plaintext, style))}`;
}

/** Convert viewport-relative CSS px rect into DIP bounds, clamped inside optional host bounds. */
export function computePasswordRevealDipBounds(
  rect: ChromeCssRect,
  zoom = 1,
  viewportBounds?: PasswordRevealDipBounds | null,
): PasswordRevealDipBounds {
  const z = Number.isFinite(zoom) && zoom >= 0.25 && zoom <= 5 ? zoom : 1;
  let x = Math.round(rect.x * z);
  let y = Math.round(rect.y * z);
  let width = Math.max(1, Math.round(rect.width * z));
  let height = Math.max(1, Math.round(rect.height * z));

  if (viewportBounds && viewportBounds.width > 0 && viewportBounds.height > 0) {
    const minX = Math.round(viewportBounds.x);
    const minY = Math.round(viewportBounds.y);
    const maxRight = minX + Math.max(1, Math.round(viewportBounds.width));
    const maxBottom = minY + Math.max(1, Math.round(viewportBounds.height));
    x = Math.min(maxRight - 1, Math.max(minX, x));
    y = Math.min(maxBottom - 1, Math.max(minY, y));
    width = Math.max(1, Math.min(width, maxRight - x));
    height = Math.max(1, Math.min(height, maxBottom - y));
  }

  return { x, y, width, height };
}

/** Narrow structural interface matching Electron `WebContentsView` for locked-down creation. */
export interface ElectronLikeWebContents {
  setWindowOpenHandler(handler: () => { action: "deny" }): void;
  on(event: "will-navigate" | "will-attach-webview", listener: (event: { preventDefault(): void }) => void): void;
  loadURL(url: string): Promise<void>;
  setZoomFactor(factor: number): void;
  close(): void;
  isDestroyed(): boolean;
  readonly session: {
    setPermissionRequestHandler(handler: (webContents: unknown, permission: string, callback: (allow: boolean) => void) => void): void;
    setPermissionCheckHandler(handler: () => boolean): void;
    webRequest: {
      onBeforeRequest(
        filter: { readonly urls: readonly string[] },
        listener: (details: { readonly url: string }, callback: (response: { cancel?: boolean }) => void) => void,
      ): void;
    };
  };
}

export interface ElectronLikeWebContentsView {
  readonly webContents: ElectronLikeWebContents;
  setBounds(bounds: PasswordRevealDipBounds): void;
  setBackgroundColor(color: string): void;
}

const lockedSessions = new WeakSet<object>();

/**
 * Wrap an Electron `WebContentsView` factory with full lockdown:
 * denies popups, navigation, webviews, permissions, and every non-`data:` network request.
 */
export function createLockedPasswordRevealViewFactory(
  constructView: (preferences: PasswordRevealWebPreferences) => ElectronLikeWebContentsView,
): (preferences: PasswordRevealWebPreferences) => PasswordRevealViewHandle {
  return (preferences) => {
    const view = constructView(preferences);
    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.on("will-attach-webview", (event) => event.preventDefault());

    if (!lockedSessions.has(contents.session)) {
      lockedSessions.add(contents.session);
      contents.session.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
      contents.session.setPermissionCheckHandler(() => false);
      contents.session.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
        const allowed = details.url === "about:blank" || details.url.startsWith("data:text/html;charset=utf-8,");
        callback({ cancel: !allowed });
      });
    }

    view.setBackgroundColor("#00000000");

    return {
      loadUrl: (url) => contents.loadURL(url),
      setBounds: (bounds) => view.setBounds(bounds),
      setZoomFactor: (z) => contents.setZoomFactor(z),
      setBackgroundColor: (color) => view.setBackgroundColor(color),
      close: () => {
        if (!contents.isDestroyed()) contents.close();
      },
      isDestroyed: () => contents.isDestroyed(),
    };
  };
}

interface ActiveRevealEntry {
  readonly windowId: string;
  readonly promptId: string;
  readonly view: PasswordRevealViewHandle;
  contentKey: string;
  boundsKey: string;
  zoom: number;
}

function promptMatchesId(prompt: PasswordPrompt | null, promptId: string): prompt is Extract<PasswordPrompt, { kind: "save-prompt" }> {
  return (
    prompt !== null
    && prompt.kind === "save-prompt"
    && prompt.password.length > 0
    && `password-${prompt.viewId}` === promptId
  );
}

export function createPasswordRevealController(deps: PasswordRevealControllerDeps): PasswordRevealController {
  const active = new Map<string, ActiveRevealEntry>();

  const teardownKey = (key: string): void => {
    const entry = active.get(key);
    if (!entry) return;
    active.delete(key);
    try {
      deps.mount.detach(entry.windowId, entry.view);
    } catch {
      /* Host window may already be closing. */
    }
    if (!entry.view.isDestroyed()) {
      try {
        void entry.view.loadUrl("about:blank");
      } catch {
        /* Ignore wipe failures on closing view. */
      }
      try {
        entry.view.close();
      } catch {
        /* Already closed. */
      }
    }
  };

  return {
    update(input) {
      const key = surfaceRefKey(input.surface);
      if (input.rect === null || !promptMatchesId(input.prompt, input.promptId)) {
        teardownKey(key);
        return false;
      }

      const zoom = Number.isFinite(input.zoom ?? 1) && (input.zoom ?? 1) >= 0.25 && (input.zoom ?? 1) <= 5
        ? (input.zoom ?? 1)
        : 1;
      const bounds = computePasswordRevealDipBounds(input.rect, zoom, input.viewportBounds);
      const boundsKey = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
      const style = input.style ?? {};
      const contentKey = JSON.stringify([
        input.promptId,
        input.prompt.password,
        style.scheme ?? "dark",
        style.foreground ?? "",
        style.background ?? "",
        style.fontSizePx ?? 12,
      ]);

      const existing = active.get(key);
      if (
        existing
        && !existing.view.isDestroyed()
        && existing.windowId === input.windowId
        && existing.promptId === input.promptId
      ) {
        if (existing.zoom !== zoom) {
          existing.zoom = zoom;
          existing.view.setZoomFactor?.(zoom);
        }
        if (existing.contentKey !== contentKey) {
          existing.contentKey = contentKey;
          void existing.view.loadUrl(buildPasswordRevealDataUrl(input.prompt.password, style));
        }
        if (existing.boundsKey !== boundsKey) {
          existing.boundsKey = boundsKey;
          existing.view.setBounds(bounds);
          deps.mount.updateBounds(input.windowId, existing.view, bounds);
        }
        return true;
      }

      teardownKey(key);
      const view = deps.createView(PASSWORD_REVEAL_WEB_PREFERENCES);
      view.setZoomFactor?.(zoom);
      view.setBounds(bounds);
      void view.loadUrl(buildPasswordRevealDataUrl(input.prompt.password, style));
      deps.mount.attach(input.windowId, view, bounds);
      active.set(key, {
        windowId: input.windowId,
        promptId: input.promptId,
        view,
        contentKey,
        boundsKey,
        zoom,
      });
      return true;
    },

    syncPrompt(surface, prompt) {
      const key = surfaceRefKey(surface);
      const entry = active.get(key);
      if (!entry) return;
      if (!promptMatchesId(prompt, entry.promptId)) {
        teardownKey(key);
      }
    },

    clearForSurface(surface) {
      teardownKey(surfaceRefKey(surface));
    },

    clearForWindow(windowId) {
      for (const [key, entry] of [...active]) {
        if (entry.windowId === windowId) teardownKey(key);
      }
    },

    hasActive(surface) {
      const entry = active.get(surfaceRefKey(surface));
      return entry !== undefined && !entry.view.isDestroyed();
    },

    disposeAll() {
      for (const key of [...active.keys()]) {
        teardownKey(key);
      }
    },
  };
}
