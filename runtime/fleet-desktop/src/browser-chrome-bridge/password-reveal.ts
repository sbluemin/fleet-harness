import { createHmac, randomBytes } from "node:crypto";
import { BROWSER_PASSWORD_SECRET_MAX_LENGTH } from "@fleet-console/protocol/desktop/browser-passwords";

import type { ChromeCssRect, ChromeSurfaceRef } from "../../bridge/chrome.js";
import type { PasswordPrompt } from "../browser-password-page.js";
import { surfaceRefKey } from "./surface-resolver.js";

/**
 * Isolated password-reveal overlay controller (lane design §6.1 item 2).
 *
 * Security invariants:
 * - Password plaintext NEVER enters the screen document, popup-layer document, or ANY URL.
 * - The isolated view loads only a constant, secret-free static skeleton document with
 *   `javascript: false`, `style-src 'none'`, `script-src 'none'`, and zero channels/scripts.
 * - Plaintext is injected strictly through `webContents.insertCSS` (`cssOrigin: "author"`) as a
 *   CSS-hex-escaped `.pw::after { content: "..."; }` rule (empirically verified in Electron 43:
 *   renders with `javascript: false` and `style-src 'none'`, and `removeInsertedCSS` clears it).
 * - Main does not retain an extra plaintext copy in `contentDigest` (stores only an ephemeral
 *   per-controller HMAC-SHA256 digest used for change detection).
 * - Any URL logged by the lockdown layer redacts `data:` URLs to `data:<byteLength>B`.
 */

/** Non-persistent memory-only partition — zero disk cache or cookie persistence. */
export const PASSWORD_REVEAL_PARTITION = "fleet-browser-password-reveal";

export const PASSWORD_REVEAL_CSP =
  "default-src 'none'; style-src 'none'; script-src 'none'; connect-src 'none'; img-src 'none'; font-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'";

/** Constant, secret-free static skeleton document loaded into the isolated reveal view. */
export const PASSWORD_REVEAL_DOCUMENT_HTML =
  `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PASSWORD_REVEAL_CSP}"><span class="pw"></span>`;

/** Constant URL loaded by the reveal view — contains zero password plaintext. */
export const PASSWORD_REVEAL_DOCUMENT_URL =
  `data:text/html;charset=utf-8,${encodeURIComponent(PASSWORD_REVEAL_DOCUMENT_HTML)}`;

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
  insertCss(css: string, options?: { readonly cssOrigin?: "author" | "user" }): Promise<string> | string;
  removeInsertedCss?(key: string): Promise<void> | void;
  setBounds(bounds: PasswordRevealDipBounds): void;
  setZoomFactor?(zoom: number): void;
  setBackgroundColor?(color: string): void;
  close(): void;
  isDestroyed(): boolean;
}

/**
 * Host mounting seam placing the isolated password-reveal view above the popup layer.
 * Implemented by the host window once the popup-layer backend is finalized.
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

/**
 * Format a URL safely for diagnostic logging:
 * - `data:` URLs are redacted to `data:<byteLength>B` so payload content can never reach logs.
 * - Other URLs retain only origin or scheme (no path, query, fragment, or credentials).
 */
export function redactUrlForLog(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (/^data:/iu.test(trimmed)) {
    return `data:${Buffer.byteLength(rawUrl, "utf8")}B`;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.origin !== "null" ? parsed.origin : parsed.protocol;
  } catch {
    return "invalid_url";
  }
}

/**
 * Escape plaintext for inclusion inside a double-quoted CSS string (`content: "..."`).
 * Only a small safe ASCII subset passes verbatim; every other character (quotes, backslashes,
 * braces, parens, semicolons, slashes, control chars, non-ASCII) is encoded as a CSS Syntax
 * Level 3 hex escape (`\<hex> `) so CSS breakout or `url(...)` injection is impossible.
 */
export function escapePasswordRevealCssString(plaintext: string): string {
  const bounded = plaintext.slice(0, BROWSER_PASSWORD_SECRET_MAX_LENGTH);
  let out = "";
  for (const ch of bounded) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0) {
      out += "\\fffd ";
      continue;
    }
    if (
      (cp >= 0x30 && cp <= 0x39)
      || (cp >= 0x41 && cp <= 0x5a)
      || (cp >= 0x61 && cp <= 0x7a)
      || ch === " "
      || ch === "-"
      || ch === "_"
      || ch === "."
      || ch === "!"
      || ch === "?"
    ) {
      out += ch;
    } else {
      out += `\\${cp.toString(16)} `;
    }
  }
  return out;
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
 * Build the injected stylesheet that renders the CSS-escaped plaintext via `.pw::after`.
 * Color and font size inputs are strictly validated; plaintext never enters any URL or script.
 */
export function buildPasswordRevealCss(plaintext: string, style: PasswordRevealStyle = {}): string {
  const scheme = style.scheme === "light" ? "light" : "dark";
  const fg = safeCssColor(style.foreground, scheme === "light" ? "#1c1c1e" : "#f5f5f7");
  const bg = safeCssColor(style.background, "transparent");
  const fontSize = safeFontSizePx(style.fontSizePx);
  const escaped = escapePasswordRevealCssString(plaintext);

  return [
    `html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:${bg};color:${fg};color-scheme:${scheme};}`,
    `body{display:flex;align-items:center;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:${fontSize}px;line-height:1.25;user-select:none;-webkit-user-select:none;}`,
    `.pw{display:block;width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;letter-spacing:0.02em;}`,
    `.pw::after{content:"${escaped}";}`,
  ].join("");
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
  on(
    event: "will-navigate" | "will-attach-webview",
    listener: (event: { preventDefault(): void }) => void,
  ): void;
  on(
    event: "did-fail-load",
    listener: (event: unknown, errorCode: number, errorDescription: string, validatedURL: string) => void,
  ): void;
  loadURL(url: string): Promise<void>;
  insertCSS(css: string, options?: { readonly cssOrigin?: "author" | "user" }): Promise<string>;
  removeInsertedCSS(key: string): Promise<void>;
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

export interface LockedPasswordRevealViewOptions {
  /** Receives redacted URL (`data:<N>B` or origin/scheme only) when a request is blocked. */
  readonly onBlockedRequest?: (redactedUrl: string) => void;
  /** Receives load failure details with redacted URL (`data:<N>B` or origin/scheme only). */
  readonly onLoadFailed?: (info: { readonly errorCode: number; readonly description: string; readonly url: string }) => void;
}

const lockedSessions = new WeakSet<object>();

/**
 * Wrap an Electron `WebContentsView` factory with full lockdown:
 * denies popups, navigation, webviews, permissions, and every request other than the exact
 * secret-free skeleton URL (`PASSWORD_REVEAL_DOCUMENT_URL`) and `about:blank`.
 * Any diagnostic callback receives strictly redacted URLs (`data:<N>B`).
 */
export function createLockedPasswordRevealViewFactory(
  constructView: (preferences: PasswordRevealWebPreferences) => ElectronLikeWebContentsView,
  options: LockedPasswordRevealViewOptions = {},
): (preferences: PasswordRevealWebPreferences) => PasswordRevealViewHandle {
  return (preferences) => {
    const view = constructView(preferences);
    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
      options.onLoadFailed?.({
        errorCode,
        description: errorDescription,
        url: redactUrlForLog(typeof validatedURL === "string" ? validatedURL : ""),
      });
    });

    if (!lockedSessions.has(contents.session)) {
      lockedSessions.add(contents.session);
      contents.session.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
      contents.session.setPermissionCheckHandler(() => false);
      contents.session.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
        const allowed = details.url === "about:blank" || details.url === PASSWORD_REVEAL_DOCUMENT_URL;
        if (!allowed) {
          options.onBlockedRequest?.(redactUrlForLog(details.url));
        }
        callback({ cancel: !allowed });
      });
    }

    view.setBackgroundColor("#00000000");

    return {
      loadUrl: (url) => contents.loadURL(url),
      insertCss: (css, cssOptions) => contents.insertCSS(css, cssOptions),
      removeInsertedCss: (key) => contents.removeInsertedCSS(key),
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
  /** Ephemeral HMAC-SHA256 digest of `(promptId, password, style)` — holds zero plaintext. */
  contentDigest: string;
  boundsKey: string;
  zoom: number;
  loaded: boolean;
  loadReady: Promise<void> | null;
  renderSeq: number;
  cssKey: string | null;
  disposed: boolean;
}

function isThenable<T>(value: T | Promise<T>): value is Promise<T> {
  return typeof value === "object" && value !== null && "then" in value && typeof (value as Promise<T>).then === "function";
}

function settleQuietly(maybePromise: Promise<unknown> | unknown): void {
  if (isThenable(maybePromise)) {
    void maybePromise.catch(() => undefined);
  }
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
  /** Ephemeral per-controller HMAC key so `contentDigest` never stores or reveals plaintext. */
  const digestSecret = randomBytes(32);

  const computeContentDigest = (promptId: string, password: string, style: PasswordRevealStyle): string => {
    const hmac = createHmac("sha256", digestSecret);
    hmac.update(promptId);
    hmac.update("\0");
    hmac.update(password);
    hmac.update("\0");
    hmac.update(style.scheme ?? "dark");
    hmac.update("\0");
    hmac.update(style.foreground ?? "");
    hmac.update("\0");
    hmac.update(style.background ?? "");
    hmac.update("\0");
    hmac.update(String(style.fontSizePx ?? 12));
    return hmac.digest("hex");
  };

  const removeCssKey = (view: PasswordRevealViewHandle, key: string | null): void => {
    if (!key || view.isDestroyed() || !view.removeInsertedCss) return;
    try {
      settleQuietly(view.removeInsertedCss(key));
    } catch {
      /* View already closing. */
    }
  };

  const applyCss = (entry: ActiveRevealEntry, seq: number, css: string): void => {
    const run = (): void => {
      if (entry.disposed || entry.renderSeq !== seq || entry.view.isDestroyed()) return;
      const previousKey = entry.cssKey;
      entry.cssKey = null;
      removeCssKey(entry.view, previousKey);
      let inserted: Promise<string> | string;
      try {
        inserted = entry.view.insertCss(css, { cssOrigin: "author" });
      } catch {
        return;
      }
      if (isThenable(inserted)) {
        void inserted.then(
          (key) => {
            if (entry.disposed || entry.renderSeq !== seq || entry.view.isDestroyed()) {
              removeCssKey(entry.view, key);
              return;
            }
            entry.cssKey = key;
          },
          () => undefined,
        );
      } else {
        entry.cssKey = inserted;
      }
    };

    if (entry.loaded || !entry.loadReady) {
      run();
      return;
    }
    void entry.loadReady.then(run, () => undefined);
  };

  const teardownKey = (key: string): void => {
    const entry = active.get(key);
    if (!entry) return;
    entry.disposed = true;
    entry.renderSeq += 1;
    active.delete(key);
    try {
      deps.mount.detach(entry.windowId, entry.view);
    } catch {
      /* Host window may already be closing. */
    }
    if (!entry.view.isDestroyed()) {
      const staleKey = entry.cssKey;
      entry.cssKey = null;
      removeCssKey(entry.view, staleKey);
      try {
        settleQuietly(entry.view.loadUrl("about:blank"));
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
      const contentDigest = computeContentDigest(input.promptId, input.prompt.password, style);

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
        if (existing.contentDigest !== contentDigest) {
          existing.contentDigest = contentDigest;
          existing.renderSeq += 1;
          applyCss(existing, existing.renderSeq, buildPasswordRevealCss(input.prompt.password, style));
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

      const entry: ActiveRevealEntry = {
        windowId: input.windowId,
        promptId: input.promptId,
        view,
        contentDigest,
        boundsKey,
        zoom,
        loaded: false,
        loadReady: null,
        renderSeq: 1,
        cssKey: null,
        disposed: false,
      };

      const loadResult = view.loadUrl(PASSWORD_REVEAL_DOCUMENT_URL);
      if (isThenable(loadResult)) {
        entry.loadReady = loadResult.then(
          () => { entry.loaded = true; },
          () => { entry.loaded = false; },
        );
      } else {
        entry.loaded = true;
      }

      deps.mount.attach(input.windowId, view, bounds);
      active.set(key, entry);
      applyCss(entry, entry.renderSeq, buildPasswordRevealCss(input.prompt.password, style));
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
