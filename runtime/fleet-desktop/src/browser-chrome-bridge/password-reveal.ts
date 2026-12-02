import { createHash, createHmac, randomBytes } from "node:crypto";
import { BROWSER_PASSWORD_SECRET_MAX_LENGTH } from "@fleet-console/protocol/desktop/browser-passwords";

import type { ChromeCssRect, ChromeSurfaceRef } from "../../bridge/chrome.js";
import type { PasswordPrompt } from "../browser-password-page.js";
import { surfaceRefKey } from "./surface-resolver.js";

/**
 * Isolated password-reveal overlay controller (Option B — selectable plaintext without screen-doc or URL exposure).
 *
 * Security invariants:
 * - Password plaintext NEVER enters the screen document, popup-layer document, or ANY URL/path/query.
 * - Plaintext is served ONLY in the HTTP response body of an unguessable 256-bit one-time route
 *   (`fleet-reveal://o/<64-hex-nonce>`) registered strictly on the dedicated in-memory isolated session
 *   (partition without `persist:` prefix — zero disk cache or partition directory on disk).
 * - The one-time handler deletes the secret from memory immediately upon serving once; any repeat
 *   request (`reload`, `goBack`, duplicate fetch) returns `404` with `Cache-Control: no-store`.
 * - Response headers enforce `Cache-Control: no-store, no-cache, must-revalidate, max-age=0` and a
 *   script-free SHA-256 style CSP (`script-src 'none'`, no `'unsafe-inline'`).
 * - The isolated view runs with `javascript: false`, `sandbox: true`, zero preload/IPC channels,
 *   navigation/popup/external-request lockdown, `user-select: text` ONLY on `.pw` for canary-parity
 *   drag-select & `Cmd/Ctrl+C` copy, and destroys its `WebContents` on hide so its renderer exits.
 * - All diagnostic callbacks redact `fleet-reveal:` URLs (`fleet-reveal:<redacted>`) and `data:` URLs
 *   (`data:<byteLength>B`) so neither the one-time nonce path nor plaintext ever reaches logs.
 */

/** Non-persistent memory-only partition — zero disk cache or cookie/session persistence. */
export const PASSWORD_REVEAL_PARTITION = "fleet-browser-password-reveal";

/** Dedicated custom scheme registered ONLY on the isolated in-memory reveal session. */
export const PASSWORD_REVEAL_SCHEME = "fleet-reveal";
export const PASSWORD_REVEAL_HOST = "o";
export const PASSWORD_REVEAL_ORIGIN = `${PASSWORD_REVEAL_SCHEME}://${PASSWORD_REVEAL_HOST}`;

const ONE_TIME_TOKEN_PATH_RE = /^\/([a-f0-9]{64})$/u;
const DEFAULT_TOKEN_TTL_MS = 10_000;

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

export interface BuiltPasswordRevealDocument {
  readonly html: string;
  readonly css: string;
  readonly cssHash: string;
  readonly csp: string;
}

export interface IssuedPasswordRevealToken {
  readonly token: string;
  readonly url: string;
}

export interface PasswordRevealProtocolSession {
  readonly protocol: {
    handle(scheme: string, handler: (request: Request) => Response | Promise<Response>): void;
    unhandle?(scheme: string): void;
  };
}

export interface PasswordRevealDocumentStore {
  /** Store an HTML-escaped reveal document in memory under a fresh 256-bit one-time URL. */
  issue(plaintext: string, style?: PasswordRevealStyle): IssuedPasswordRevealToken;
  /** Immediately delete an unconsumed token from memory. */
  revoke(token: string | null | undefined): void;
  /** Immediately delete every pending token from memory. */
  revokeAll(): void;
  /** True only while `url` corresponds to an unconsumed one-time token in this store. */
  isActiveTokenUrl(url: string): boolean;
  /** Current number of unconsumed tokens held in memory (0 after consume or revoke). */
  pendingCount(): number;
  /** Single-use HTTP handler: serves HTML body once with `no-store` + strict CSP, then returns 404. */
  handleRequest(request: Request): Response;
  /** Register the one-time protocol handler strictly on one isolated in-memory session. */
  attachToSession(isolatedSession: PasswordRevealProtocolSession): () => void;
}

/** Minimal view handle owned by main so unit tests run without Electron. */
export interface PasswordRevealViewHandle {
  loadUrl(url: string): Promise<void> | void;
  clearHistory?(): void;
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
  readonly store?: PasswordRevealDocumentStore;
}

export interface PasswordRevealController {
  /** One-time in-memory document store bound to this controller. */
  readonly store: PasswordRevealDocumentStore;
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
 * - `fleet-reveal:` one-time URLs are redacted completely to `fleet-reveal:<redacted>` so the
 *   one-time nonce path never reaches logs or crash reports.
 * - `data:` URLs are redacted to `data:<byteLength>B` so payload content never reaches logs.
 * - Other URLs retain only origin or scheme (no path, query, fragment, or credentials).
 */
export function redactUrlForLog(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (/^fleet-reveal:/iu.test(trimmed)) {
    return `${PASSWORD_REVEAL_SCHEME}:<redacted>`;
  }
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

/** Escape arbitrary password text so HTML injection is impossible inside `<span class="pw">`. */
export function escapePasswordRevealHtml(plaintext: string): string {
  const bounded = plaintext.slice(0, BROWSER_PASSWORD_SECRET_MAX_LENGTH);
  let out = "";
  for (const ch of bounded) {
    switch (ch) {
      case "&":
        out += "&amp;";
        break;
      case "<":
        out += "&lt;";
        break;
      case ">":
        out += "&gt;";
        break;
      case '"':
        out += "&quot;";
        break;
      case "'":
        out += "&#39;";
        break;
      case "\u0000":
        out += "\uFFFD";
        break;
      default:
        out += ch;
        break;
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
 * Build the static one-time HTML document and matching SHA-256 style CSP.
 * Only `.pw` text has `user-select: text` so users can drag-select and copy (`Cmd/Ctrl+C`)
 * exactly like canary while script execution and external loads remain completely blocked.
 */
export function buildPasswordRevealDocument(
  plaintext: string,
  style: PasswordRevealStyle = {},
): BuiltPasswordRevealDocument {
  const scheme = style.scheme === "light" ? "light" : "dark";
  const fg = safeCssColor(style.foreground, scheme === "light" ? "#1c1c1e" : "#f5f5f7");
  const bg = safeCssColor(style.background, "transparent");
  const fontSize = safeFontSizePx(style.fontSizePx);
  const css = [
    `html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:${bg};color:${fg};color-scheme:${scheme};user-select:none;-webkit-user-select:none;}`,
    `body{display:flex;align-items:center;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:${fontSize}px;line-height:1.25;}`,
    `.pw{display:block;width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;letter-spacing:0.02em;user-select:text;-webkit-user-select:text;cursor:text;}`,
  ].join("");
  const cssHash = createHash("sha256").update(css, "utf8").digest("base64");
  const csp =
    `default-src 'none'; script-src 'none'; style-src 'sha256-${cssHash}'; connect-src 'none'; img-src 'none'; font-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  const escapedText = escapePasswordRevealHtml(plaintext);
  const html = `<!doctype html><meta charset="utf-8"><style>${css}</style><span class="pw">${escapedText}</span>`;
  return { html, css, cssHash, csp };
}

function parseTokenFromRevealUrl(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== `${PASSWORD_REVEAL_SCHEME}:`
    || parsed.hostname !== PASSWORD_REVEAL_HOST
    || parsed.search !== ""
    || parsed.hash !== ""
  ) {
    return null;
  }
  const match = ONE_TIME_TOKEN_PATH_RE.exec(parsed.pathname);
  return match ? match[1]! : null;
}

interface PendingRevealDocument {
  readonly doc: BuiltPasswordRevealDocument;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * In-memory one-time document store for Option B password reveal.
 * Every issued URL is unguessable (256-bit random hex), contains zero plaintext, is deleted on first
 * read (returning 404 thereafter), and expires automatically if never read.
 */
export function createPasswordRevealDocumentStore(options: { readonly ttlMs?: number } = {}): PasswordRevealDocumentStore {
  const ttlMs = typeof options.ttlMs === "number" && options.ttlMs > 0 ? options.ttlMs : DEFAULT_TOKEN_TTL_MS;
  const pending = new Map<string, PendingRevealDocument>();
  const attachedSessions = new WeakSet<object>();

  const revoke = (token: string | null | undefined): void => {
    if (!token) return;
    const entry = pending.get(token);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(token);
  };

  const revokeAll = (): void => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
    }
    pending.clear();
  };

  const handleRequest = (request: Request): Response => {
    if (request.method.toUpperCase() !== "GET") {
      return new Response("", {
        status: 405,
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    const token = parseTokenFromRevealUrl(request.url);
    if (!token) {
      return new Response("", {
        status: 404,
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    const entry = pending.get(token);
    if (!entry) {
      return new Response("", {
        status: 404,
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    // Single-use atomic consumption: delete from memory BEFORE returning the response body.
    clearTimeout(entry.timer);
    pending.delete(token);
    return new Response(entry.doc.html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
        "Pragma": "no-cache",
        "Expires": "0",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": entry.doc.csp,
      },
    });
  };

  return {
    issue(plaintext, style) {
      const token = randomBytes(32).toString("hex");
      const doc = buildPasswordRevealDocument(plaintext, style);
      const timer = setTimeout(() => {
        pending.delete(token);
      }, ttlMs);
      timer.unref?.();
      pending.set(token, { doc, timer });
      return {
        token,
        url: `${PASSWORD_REVEAL_ORIGIN}/${token}`,
      };
    },

    revoke,
    revokeAll,

    isActiveTokenUrl(url) {
      const token = parseTokenFromRevealUrl(url);
      return token !== null && pending.has(token);
    },

    pendingCount() {
      return pending.size;
    },

    handleRequest,

    attachToSession(isolatedSession) {
      if (!attachedSessions.has(isolatedSession)) {
        attachedSessions.add(isolatedSession);
        isolatedSession.protocol.handle(PASSWORD_REVEAL_SCHEME, (request) => handleRequest(request));
      }
      return () => {
        attachedSessions.delete(isolatedSession);
        try {
          isolatedSession.protocol.unhandle?.(PASSWORD_REVEAL_SCHEME);
        } catch {
          /* Session already torn down. */
        }
      };
    },
  };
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

export interface ElectronLikeInputEvent {
  readonly type?: string;
  readonly key?: string;
  readonly code?: string;
  readonly control?: boolean;
  readonly meta?: boolean;
  readonly alt?: boolean;
}

/** Return true for reload or history-navigation key chords that must be blocked in the reveal view. */
export function isBlockedRevealShortcut(input: ElectronLikeInputEvent): boolean {
  if (input.type !== "keyDown") return false;
  const key = (input.key ?? "").toLowerCase();
  const cmdOrCtrl = Boolean(input.meta || input.control);
  if (key === "f5" || key === "browserrefresh" || key === "browserback" || key === "browserforward") {
    return true;
  }
  if (cmdOrCtrl && (key === "r" || key === "[" || key === "]")) {
    return true;
  }
  if (input.alt && (key === "arrowleft" || key === "arrowright")) {
    return true;
  }
  return false;
}

/** Narrow structural interface matching Electron `WebContentsView` for locked-down creation. */
export interface ElectronLikeWebContents {
  setWindowOpenHandler(handler: () => { action: "deny" }): void;
  on(
    event: "will-navigate" | "will-attach-webview",
    listener: (event: { preventDefault(): void }) => void,
  ): void;
  on(
    event: "before-input-event",
    listener: (event: { preventDefault(): void }, input: ElectronLikeInputEvent) => void,
  ): void;
  on(event: "did-finish-load", listener: () => void): void;
  on(
    event: "did-fail-load",
    listener: (event: unknown, errorCode: number, errorDescription: string, validatedURL: string) => void,
  ): void;
  loadURL(url: string): Promise<void>;
  navigationHistory?: { clear(): void };
  clearHistory?(): void;
  setZoomFactor(factor: number): void;
  close(): void;
  isDestroyed(): boolean;
  readonly session: PasswordRevealProtocolSession & {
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
  /** Receives strictly redacted URL (`fleet-reveal:<redacted>`, `data:<N>B`, or origin) when blocked. */
  readonly onBlockedRequest?: (redactedUrl: string) => void;
  /** Receives load failure details with strictly redacted URL. */
  readonly onLoadFailed?: (info: { readonly errorCode: number; readonly description: string; readonly url: string }) => void;
}

const lockedSessions = new WeakSet<object>();

/**
 * Wrap an Electron `WebContentsView` factory with full Option B lockdown:
 * - Attaches the one-time `fleet-reveal://` protocol handler ONLY to this isolated in-memory session.
 * - Rejects any partition name prefixed with `persist:` so disk storage can never be enabled.
 * - Denies popups, navigation, webviews, reload/history shortcuts, permissions, and every request
 *   outside the isolated `fleet-reveal://o/` origin or `about:blank` (while the protocol handler
 *   serves each token once with 200 and returns 404 + `no-store` on any reload/back/replay).
 * - Clears navigation history on every load and on teardown; closes `WebContents` on hide so its
 *   renderer exits and plaintext does not linger in memory.
 */
export function createLockedPasswordRevealViewFactory(
  constructView: (preferences: PasswordRevealWebPreferences) => ElectronLikeWebContentsView,
  store: PasswordRevealDocumentStore,
  options: LockedPasswordRevealViewOptions = {},
): (preferences: PasswordRevealWebPreferences) => PasswordRevealViewHandle {
  return (preferences) => {
    if (preferences.partition.startsWith("persist:")) {
      throw new Error("password_reveal_partition_must_be_memory_only");
    }
    const view = constructView(preferences);
    const contents = view.webContents;
    const clearHistory = (): void => {
      if (contents.isDestroyed()) return;
      try {
        if (contents.navigationHistory) {
          contents.navigationHistory.clear();
        } else {
          contents.clearHistory?.();
        }
      } catch {
        /* Ignore history clear errors on teardown. */
      }
    };

    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.on("before-input-event", (event, input) => {
      if (isBlockedRevealShortcut(input)) {
        event.preventDefault();
      }
    });
    contents.on("did-finish-load", () => {
      clearHistory();
    });
    contents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
      options.onLoadFailed?.({
        errorCode,
        description: errorDescription,
        url: redactUrlForLog(typeof validatedURL === "string" ? validatedURL : ""),
      });
    });

    if (!lockedSessions.has(contents.session)) {
      lockedSessions.add(contents.session);
      store.attachToSession(contents.session);
      contents.session.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
      contents.session.setPermissionCheckHandler(() => false);
      contents.session.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
        // Allow `about:blank` and `fleet-reveal://o/...` to reach the isolated one-time protocol handler
        // (which serves 200 once and 404 with `no-store` on reload/back/replay); cancel everything else.
        const allowed = details.url === "about:blank" || details.url.startsWith(`${PASSWORD_REVEAL_ORIGIN}/`);
        if (!allowed) {
          options.onBlockedRequest?.(redactUrlForLog(details.url));
        }
        callback({ cancel: !allowed });
      });
    }

    view.setBackgroundColor("#00000000");

    return {
      loadUrl: (url) => contents.loadURL(url),
      clearHistory,
      setBounds: (bounds) => view.setBounds(bounds),
      setZoomFactor: (z) => contents.setZoomFactor(z),
      setBackgroundColor: (color) => view.setBackgroundColor(color),
      close: () => {
        clearHistory();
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
  activeToken: string | null;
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
  const store = deps.store ?? createPasswordRevealDocumentStore();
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

  const loadOneTimeSecret = (entry: ActiveRevealEntry, password: string, style: PasswordRevealStyle): void => {
    store.revoke(entry.activeToken);
    const issued = store.issue(password, style);
    entry.activeToken = issued.token;
    settleQuietly(entry.view.loadUrl(issued.url));
  };

  const teardownKey = (key: string): void => {
    const entry = active.get(key);
    if (!entry) return;
    entry.disposed = true;
    active.delete(key);
    store.revoke(entry.activeToken);
    entry.activeToken = null;
    try {
      deps.mount.detach(entry.windowId, entry.view);
    } catch {
      /* Host window may already be closing. */
    }
    if (!entry.view.isDestroyed()) {
      try {
        entry.view.clearHistory?.();
      } catch {
        /* Ignore clear errors on closing view. */
      }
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
    store,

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
          loadOneTimeSecret(existing, input.prompt.password, style);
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
        activeToken: null,
        disposed: false,
      };

      loadOneTimeSecret(entry, input.prompt.password, style);
      deps.mount.attach(input.windowId, view, bounds);
      active.set(key, entry);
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
      store.revokeAll();
    },
  };
}
