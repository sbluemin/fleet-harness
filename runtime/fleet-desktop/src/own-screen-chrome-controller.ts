import {
  DESKTOP_BROWSER_VIEWER_EVENT,
  DESKTOP_BROWSER_VIEWER_EVENTS_PATH,
  DESKTOP_BROWSER_VIEWER_PATH,
  isDesktopBrowserViewerSnapshot,
  type DesktopBrowserChrome,
  type DesktopBrowserSurface,
  type DesktopBrowserViewerSnapshot,
  type ViewerCaptureQuality,
} from "@fleet-console/protocol/desktop";
import {
  REMOTE_STREAM_PROTOCOL_VERSION,
  type RemoteStreamCapabilities,
  type RemoteStreamControlMessage,
  type RemoteStreamQuality,
} from "@fleet-console/protocol/foundation/remote-stream/contract";
import { encodeRemoteStreamPacket } from "@fleet-console/protocol/foundation/remote-stream/wire";

import {
  type ChromeBridgeActionName,
  type ChromeBridgeTopic,
  type ChromeCssRect,
  type ChromeInfoNotice,
  type ChromeLang,
  type ChromePresenceSendInput,
  type ChromeRemoteStreamControlInput,
  type ChromeSnapshot,
  type ChromeSuggestSettings,
  type ChromeSurfaceMode,
  type ChromeSurfaceRef,
  type ChromeTabsOrientation,
  type ChromeViewportPanInput,
} from "../bridge/chrome.js";
import { DESKTOP_APP_ORIGIN, type DesktopRelayHandler } from "./app-scheme.js";
import {
  createChromeBridgeHandlers,
  createChromeBridgeTranslator,
  createChromeSnapshotPublisher,
  createRemoteFrameHub,
  navigationFailureMessageKey,
  projectChromeSnapshot,
  surfaceRefKey,
  type ChromeAttachmentEventPayload,
  type ChromeAttachmentResultInput,
  type ChromeBridgeDispatcherBundle,
  type ChromeBridgeWireHandlerMap,
  type ChromeConsoleRequestInit,
  type ChromeRemoteFilePickResult,
  type ChromeServerIdentityRedaction,
  type ChromeSnapshotCutouts,
  type ChromeSurfaceKind,
  type ChromeSurfaceResolver,
  type ChromeSurfaceUiPatch,
  type RemoteFrameHub,
  type ResolvedChromeSurface,
} from "./browser-chrome-bridge/index.js";
import type { ManagedBrowserChrome } from "./browser-views.js";
import type { PasswordPrompt } from "./browser-password-page.js";
import { createBrowserSpaceView, type BrowserSpaceView } from "./browser-spaces.js";
import type { ManagedStreamWebSocket, RemoteViewerStreamOpenResult } from "./connection-socket-relay.js";
import { normalizeConsoleOrigin as normalizeAnyConsoleOrigin } from "./console-links.js";
import { createDesktopEventStream, type DesktopEventStream } from "./desktop-event-stream.js";
import type { PageSlotController } from "./page-slot-controller.js";

/**
 * Unified `--own-screen` Fleet Browser chrome & remote shell controller.
 *
 * Drives the SAME React `BrowserChrome` (+ `RemoteFrameStage`) across all 3 operating modes
 * (`managed`, `remote-control`, `view-only`) and both presentations (main pane + detached
 * `browser-window.html`), with:
 * - zero chrome coordinate math (all bounds flow through `pages.setBounds` / `popups.setSlots`),
 * - zero injected legacy chrome documents or console-message IPC,
 * - strict per-window / per-surface isolation on `chrome.snapshot` and `/chrome-frames/...`,
 * - zero password plaintext or raw server origin/host/port/fingerprint leakage.
 */

const MAX_VIEWER_SSE_BUFFER_CHARS = 16 * 1024 * 1024;
const VIEWER_BROWSER_ID = "global";

export interface OwnScreenChromeStripPrefs {
  readonly pinned: boolean;
  readonly orientation: ChromeTabsOrientation;
  readonly autoExpand: boolean;
}

export interface OwnScreenChromeStripStore {
  load(): OwnScreenChromeStripPrefs | null;
  save(prefs: OwnScreenChromeStripPrefs): void;
}

export interface OwnScreenChromeViewerQualityStore {
  load(): ViewerCaptureQuality;
  save(quality: ViewerCaptureQuality): void;
}

export interface OwnScreenChromeConnectionInfo {
  readonly connectionId: string;
  readonly managed: boolean;
  /** Main-process-only server origin used for SSE/frame/REST transport (never exposed to renderer). */
  readonly origin: string | null;
  readonly serverIdentity?: ChromeServerIdentityRedaction | null;
}

export interface OwnScreenChromeWindowMetrics {
  readonly zoom: number;
  readonly cutouts: ChromeSnapshotCutouts | null;
}

export interface OwnScreenChromeControllerDeps {
  readonly platform: string;
  readonly lang: () => ChromeLang;
  readonly pageSlots: Pick<
    PageSlotController<any>,
    | "getPresentation"
    | "getSurfaceWindowId"
    | "openDetachedWindow"
    | "reattachToPane"
  >;
  readonly getConnectionInfo: (connectionId: string) => OwnScreenChromeConnectionInfo | null;
  /** Authenticated Console fetch for a locally managed connection (includes lock token & owner headers). */
  readonly fetchManagedConsole: (
    connectionId: string,
    contractPath: string,
    init?: ChromeConsoleRequestInit,
  ) => Promise<Response>;
  /**
   * Authenticated HTTP/SSE fetch for an unmanaged/remote connection (cookie session + TLS pin,
   * zero managed lock token). Accepts standard `(input, init)` so `createDesktopEventStream`
   * reuses the exact connection relay transport.
   */
  readonly createRemoteFetch: (connectionId: string) => typeof fetch;
  /**
   * D1 common viewer WebSocket opener (`/api/v1/remote-stream/ticket` + `/api/v1/remote-stream/ws`)
   * scoped strictly to one allowed browser `tabId` on a remote/unmanaged connection.
   */
  readonly openRemoteStreamSocket?: (params: {
    readonly connectionId: string;
    readonly channel: "browser";
    readonly targetId: string;
    readonly onMessage: (data: Uint8Array | string) => void;
    readonly onClose: (event: { readonly code: number; readonly reason: string }) => void;
  }) => Promise<RemoteViewerStreamOpenResult>;
  readonly getWindowMetrics: (windowId: string) => OwnScreenChromeWindowMetrics;
  readonly emitHostRequest: (payload: {
    readonly connectionId: string;
    readonly surfaceId: string;
    readonly action: "show" | "hide";
  }) => void;
  readonly emitAttachment: (payload: ChromeAttachmentEventPayload) => void;
  readonly openExternal: (url: string) => void;
  readonly stripStore?: OwnScreenChromeStripStore;
  readonly viewerQualityStore?: OwnScreenChromeViewerQualityStore;
  readonly pickRemoteFiles?: (options: { readonly multiple: boolean }) => Promise<ChromeRemoteFilePickResult>;
  readonly runLocalPasswordAction?: (
    surface: ChromeSurfaceRef,
    action: "password-pick" | "password-save" | "password-dismiss" | "password-never",
    username?: string,
    origin?: string,
  ) => Promise<void>;
  readonly setPasswordReveal?: (
    surface: ChromeSurfaceRef,
    windowId: string,
    promptId: string,
    rect: ChromeCssRect | null,
  ) => void;
  readonly hidePasswordRevealForSurface?: (surface: ChromeSurfaceRef) => void;
  /** Notify managed browser host (`browserHost.relaySurface`) when a managed surface closes. */
  readonly onManagedSurfaceClosed?: (surface: ChromeSurfaceRef, leaseId: string) => void;
  /** Notify main-process page-slot layout when a managed surface pans a 1:1 fixed viewport. */
  readonly onViewportPanChanged?: (surface: ChromeSurfaceRef, x: number, y: number) => void;
  /** Forward offset mouse/wheel input from a panned 1:1 viewport overlay to the active native view. */
  readonly onViewportPanInput?: (surface: ChromeSurfaceRef, input: Omit<ChromeViewportPanInput, "surface">) => void;
  readonly setTimeout?: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimeout?: (timer: unknown) => void;
  /**
   * D1 원격 브라우저 뷰어가 렌더러의 첫 능력(`capabilities`) 보고를 기다리는 최대 시간(기본 1.5초).
   * 만료 시까지 보고가 없으면 JPEG 전용 능력(`codecs: []`)으로 확정해 구독을 시작한다.
   */
  readonly remoteStreamCapabilityTimeoutMs?: number;
  /** Optional detached-window presence relay hooks (`chrome.setPresenceActive` / `chrome.sendPresence`). */
  readonly setPresenceActive?: (input: {
    readonly surface: ChromeSurfaceRef;
    readonly active: boolean;
    readonly windowId: string;
  }) => Promise<{ readonly ok: true }> | { readonly ok: true };
  readonly sendPresence?: (input: {
    readonly windowId: string;
    readonly payload: ChromePresenceSendInput;
  }) => Promise<{ readonly ok: boolean }> | { readonly ok: boolean };
  readonly log?: (message: string) => void;
}

export interface OwnScreenChromeController {
  /** Wire-name handler map (`chrome.*`) plugging directly into `OwnScreenController` / `screen-bridge`. */
  readonly byActionName: ChromeBridgeWireHandlerMap;
  /** Underlying handler bundle (for tests and direct inspection). */
  readonly bundle: ChromeBridgeDispatcherBundle;
  /** Remote frame hub serving `GET fleet-desktop://app/chrome-frames/...`. */
  readonly remoteFrames: RemoteFrameHub;
  /** App-scheme handler for `/chrome-frames/...` on BOTH main and detached sessions. */
  handleChromeFramesRequest(
    request: Request,
    options?: { readonly allowedWindowId?: string; readonly disallowedWindowId?: string },
  ): Response;
  /** Register main screen document target for `chrome.snapshot` delivery. */
  attachMainWindow(
    windowId: string,
    send: (topic: ChromeBridgeTopic, snapshot: ChromeSnapshot) => void,
  ): () => void;
  /** Register a detached browser window document target for its single bound surface. */
  attachDetachedWindow(
    windowId: string,
    surface: ChromeSurfaceRef,
    send: (topic: ChromeBridgeTopic, snapshot: ChromeSnapshot) => void,
  ): () => void;
  /** Sync surface lifecycle after `pages.attach`, `pages.detach`, detach/reattach, or OS close. */
  syncSurfacePresentation(surface: ChromeSurfaceRef): void;
  /** Update managed browser snapshot pushed by `browserHost` / `browser-views.ts`. */
  applyManagedSurface(
    surface: ChromeSurfaceRef,
    desktopSurface: DesktopBrowserSurface | null,
    chrome: ManagedBrowserChrome | null,
    origin: string | null,
  ): void;
  /** Clear managed browser projection when `browserHost` conceals a surface. */
  concealManagedSurface(surface: ChromeSurfaceRef): void;
  /** Surface a main-frame load failure (`did-fail-load`, excluding user cancel -3) in the existing notice toast. */
  notifyManagedNavigationFailed(
    surface: ChromeSurfaceRef,
    info: { readonly errorCode: number; readonly errorDescription: string; readonly url: string },
  ): void;
  /** Clear a previous navigation-failure notice once the surface navigates to a normal document. */
  clearManagedNavigationFailure(surface: ChromeSurfaceRef): void;
  /** Update local managed password prompt (`PasswordSavePrompt | PasswordPickPrompt | null`). */
  updateManagedPasswordPrompt(surface: ChromeSurfaceRef, prompt: PasswordPrompt | null): void;
  /** Handle `pages.selectSpace` from the screen document. */
  handleSelectSpace(surface: ChromeSurfaceRef, spaceId: string): void;
  /** Handle `pages.attachmentResult` from the screen document. */
  handleAttachmentResult(input: ChromeAttachmentResultInput): boolean;
  /** Update forwarded Console shortcuts so `RemoteFrameStage` guards them cleanly. */
  setForwardedShortcuts(chords: readonly string[]): void;
  /** Re-project active surfaces owned by `windowId` after resize/zoom/cutouts changes. */
  notifyWindowMetricsChanged(windowId: string): void;
  /** Re-project all active surfaces after locale changes. */
  notifyLocaleChanged(): void;
  /** Read the most recently projected snapshot for a surface (used to seed detached window bootstrap). */
  getLatestSnapshot(surface: ChromeSurfaceRef): ChromeSnapshot | null;
  /** Stop remote streams for a closed or forgotten connection. */
  closeConnection(connectionId: string): void;
  dispose(): void;
}

/**
 * Adapts `ConnectionRelay.handler` into a standard `typeof fetch` for one `connectionId`,
 * preserving TLS fingerprint pinning and cookie-jar isolation with zero lock-token headers.
 */
export function createRelayBackedRemoteFetch(
  connectionId: string,
  relayHandler: DesktopRelayHandler,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
    const parsed = new URL(rawUrl);
    const contractPath = parsed.pathname;
    const search = parsed.search;
    const syntheticUrl = `${DESKTOP_APP_ORIGIN}/s/${encodeURIComponent(connectionId)}${contractPath}${search}`;
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => {
        headers.set(key, value);
      });
    }
    // Never forward managed lock/owner credentials over a remote cookie session.
    headers.delete("authorization");
    headers.delete("x-fleet-desktop-owner");

    const requestInit: RequestInit = {
      method: init?.method ?? (input instanceof Request ? input.method : "GET"),
      headers,
      ...(init?.body !== undefined ? { body: init.body } : {}),
      ...(init?.signal ? { signal: init.signal } : {}),
    };
    const request = new Request(syntheticUrl, requestInit);
    return relayHandler(request, { connectionId, contractPath, search });
  }) as typeof fetch;
}

export interface OwnScreenManagedConsoleRecord {
  readonly id: string;
  readonly managedKey: string | null;
  readonly origin: string | null;
}

export interface OwnScreenManagedConsoleFetcherDeps<TManaged = unknown> {
  readonly getConnection: (connectionId: string) => OwnScreenManagedConsoleRecord | null;
  readonly getManagedConnection: (origin: string) => Promise<TManaged | null>;
  readonly buildHeaders: (origin: string, managed: TManaged | null) => Record<string, string>;
  readonly fetch: typeof fetch;
}

/**
 * Credential-boundary guard for managed Console REST calls from `OwnScreenChromeController`.
 *
 * Refuses any record without a non-null `managedKey` BEFORE resolving managed credentials or
 * invoking `shellNetwork.fetch`, ensuring remote/unmanaged connections can never bypass
 * fingerprint-pinned `ConnectionRelay`.
 */
export function createOwnScreenManagedConsoleFetcher<TManaged = unknown>(
  deps: OwnScreenManagedConsoleFetcherDeps<TManaged>,
): (connectionId: string, contractPath: string, init?: ChromeConsoleRequestInit) => Promise<Response> {
  return async (connectionId, contractPath, init) => {
    const rec = deps.getConnection(connectionId);
    if (!rec || rec.managedKey === null) {
      throw new Error("managed_connection_required");
    }
    if (!rec.origin) {
      throw new Error("managed_connection_offline");
    }
    const managed = await deps.getManagedConnection(rec.origin);
    const headers = deps.buildHeaders(rec.origin, managed);
    return deps.fetch(`${rec.origin}${contractPath}`, {
      method: init?.method ?? "GET",
      headers,
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      ...(init?.signal ? { signal: init.signal } : {}),
    });
  };
}

export interface OwnScreenManagedOriginRouterDeps {
  readonly listConnections: () => readonly OwnScreenManagedConsoleRecord[];
  readonly getDefaultSurfaceId: (connectionId: string) => string;
  readonly onSurfacePrompt: (surface: ChromeSurfaceRef, prompt: PasswordPrompt | null) => void;
  /** Optional detached-window presence relay hooks (`chrome.setPresenceActive` / `chrome.sendPresence`). */
  readonly setPresenceActive?: (input: {
    readonly surface: ChromeSurfaceRef;
    readonly active: boolean;
    readonly windowId: string;
  }) => Promise<{ readonly ok: true }> | { readonly ok: true };
  readonly sendPresence?: (input: {
    readonly windowId: string;
    readonly payload: ChromePresenceSendInput;
  }) => Promise<{ readonly ok: boolean }> | { readonly ok: boolean };
  readonly log?: (message: string) => void;
}

export interface OwnScreenManagedOriginRouter {
  /**
   * Resolve a managed Console origin to its matching registered managed surface (`home`, WSL, etc.).
   * Returns `null` (and logs one line) when no registered managed record matches — never falls back to `home`.
   */
  resolveSurfaceForOrigin(origin: string | null): ChromeSurfaceRef | null;
  /** Record which managed Console origin owns a native browser `viewId`. */
  bindViewOrigin(viewId: string, origin: string): void;
  unbindViewOrigin(viewId: string, origin: string): void;
  /** Route a local password prompt strictly to the managed surface owning `prompt.viewId` (never fallback). */
  syncPasswordPrompt(prompt: PasswordPrompt | null): ChromeSurfaceRef | null;
  /** Return `prompt` only when it is currently bound to `surface`, otherwise `null`. */
  promptForSurface(surface: ChromeSurfaceRef, prompt: PasswordPrompt | null): PasswordPrompt | null;
  clear(): void;
}

export function createOwnScreenManagedOriginRouter(
  deps: OwnScreenManagedOriginRouterDeps,
): OwnScreenManagedOriginRouter {
  const log = deps.log ?? (() => {});
  const viewOrigins = new Map<string, string>();
  let boundPromptSurface: ChromeSurfaceRef | null = null;
  let boundPromptViewId: string | null = null;

  const sameSurface = (a: ChromeSurfaceRef, b: ChromeSurfaceRef): boolean =>
    a.connectionId === b.connectionId && a.surfaceId === b.surfaceId;

  const resolveSurfaceForOrigin = (origin: string | null): ChromeSurfaceRef | null => {
    if (!origin) return null;
    const match = deps.listConnections().find((entry) => entry.managedKey !== null && entry.origin === origin);
    if (!match) {
      log("own-screen ignored managed browser state for unmatched origin");
      return null;
    }
    return { connectionId: match.id, surfaceId: deps.getDefaultSurfaceId(match.id) };
  };

  return {
    resolveSurfaceForOrigin,

    bindViewOrigin(viewId, origin) {
      viewOrigins.set(viewId, origin);
    },

    unbindViewOrigin(viewId, origin) {
      if (viewOrigins.get(viewId) === origin) {
        viewOrigins.delete(viewId);
      }
    },

    syncPasswordPrompt(prompt) {
      if (prompt === null) {
        if (boundPromptSurface) {
          const prev = boundPromptSurface;
          boundPromptSurface = null;
          boundPromptViewId = null;
          deps.onSurfacePrompt(prev, null);
        }
        return null;
      }
      const origin = viewOrigins.get(prompt.viewId) ?? null;
      const target = resolveSurfaceForOrigin(origin);
      if (boundPromptSurface && (!target || !sameSurface(boundPromptSurface, target))) {
        const prev = boundPromptSurface;
        boundPromptSurface = null;
        boundPromptViewId = null;
        deps.onSurfacePrompt(prev, null);
      }
      if (!target) {
        log(`own-screen ignored password prompt for unmatched managed view id=${prompt.viewId}`);
        return null;
      }
      boundPromptSurface = target;
      boundPromptViewId = prompt.viewId;
      deps.onSurfacePrompt(target, prompt);
      return target;
    },

    promptForSurface(surface, prompt) {
      if (
        !prompt
        || !boundPromptSurface
        || boundPromptViewId !== prompt.viewId
        || !sameSurface(boundPromptSurface, surface)
      ) {
        return null;
      }
      return prompt;
    },

    clear() {
      viewOrigins.clear();
      boundPromptSurface = null;
      boundPromptViewId = null;
    },
  };
}

interface RemoteBrowserStreamClient {
  watch(tabId: string, quality: ViewerCaptureQuality): void;
  unwatch(): void;
  handleControl(input: ChromeRemoteStreamControlInput): void;
  requestBackpressureKeyframe(tabId: string): void;
  stop(): void;
}

interface RemoteSessionState {
  readonly fetchImpl: typeof fetch;
  readonly eventStream: DesktopEventStream;
  readonly frameStream: RemoteBrowserStreamClient;
  origin: string;
  snapshot: DesktopBrowserViewerSnapshot | null;
  viewedTabId: string | null;
  remoteActiveTabId: string | null | undefined;
  active: boolean;
}

const REMOTE_STREAM_RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000] as const;
const DEFAULT_D1_CAPABILITY_PROBE_WAIT_MS = 1_500;
const FALLBACK_D1_VIEWER_CAPABILITIES: RemoteStreamCapabilities = {
  codecs: [],
  jpeg: true,
  maxWidth: 1920,
  maxHeight: 1080,
};

function toRemoteStreamQuality(quality: ViewerCaptureQuality): RemoteStreamQuality {
  return quality;
}

function createRemoteBrowserStreamClient(params: {
  readonly connectionId: string;
  readonly surface: ChromeSurfaceRef;
  readonly openSocket?: OwnScreenChromeControllerDeps["openRemoteStreamSocket"];
  readonly onPacket: (tabId: string, packet: Uint8Array) => void;
  readonly onClearTab: (tabId: string) => void;
  readonly setTimeout: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
  readonly capabilityProbeTimeoutMs?: number;
  readonly log: (message: string) => void;
}): RemoteBrowserStreamClient {
  const capabilityProbeTimeoutMs = params.capabilityProbeTimeoutMs ?? DEFAULT_D1_CAPABILITY_PROBE_WAIT_MS;
  let disposed = false;
  let watchedTabId: string | null = null;
  let currentQuality: RemoteStreamQuality = "balanced";
  // `null`은 렌더러 능력 probe 전 미확정 상태(실제 비지원 `codecs: []`과 구분해 첫 subscribe의 잘못된 JPEG 잠금을 막는다).
  let capabilities: RemoteStreamCapabilities | null = null;
  let sentCapabilitiesJson: string | null = null;
  let socket: ManagedStreamWebSocket | null = null;
  // An obsolete tab's pending upgrade must neither block nor clear the current tab's attempt.
  let openingGeneration: number | null = null;
  let generation = 0;
  let reconnectAttempt = 0;
  let reconnectTimer: unknown = null;
  let capabilityWaitTimer: unknown = null;

  const clearReconnect = (): void => {
    if (reconnectTimer !== null) {
      params.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const clearCapabilityWait = (): void => {
    if (capabilityWaitTimer !== null) {
      params.clearTimeout(capabilityWaitTimer);
      capabilityWaitTimer = null;
    }
  };

  const armCapabilityWait = (tabId: string, capturedGen: number): void => {
    if (disposed || capabilities !== null || generation !== capturedGen || watchedTabId !== tabId || !params.openSocket) {
      return;
    }
    clearCapabilityWait();
    capabilityWaitTimer = params.setTimeout(() => {
      capabilityWaitTimer = null;
      if (disposed || capabilities !== null || generation !== capturedGen || watchedTabId !== tabId) {
        return;
      }
      capabilities = FALLBACK_D1_VIEWER_CAPABILITIES;
      params.log(`remote browser stream capability wait timed out tab=${tabId}; falling back to jpeg-only subscribe`);
      void connect(tabId, capturedGen);
    }, capabilityProbeTimeoutMs);
  };

  const sendControl = (ws: ManagedStreamWebSocket | null, message: RemoteStreamControlMessage): boolean => {
    if (!ws?.isOpen()) return false;
    try {
      return ws.send(encodeRemoteStreamPacket({ kind: "control", message }));
    } catch {
      return false;
    }
  };

  const closeCurrentSocket = (sendUnsubscribe: boolean): void => {
    const activeSocket = socket;
    socket = null;
    sentCapabilitiesJson = null;
    if (!activeSocket) return;
    if (sendUnsubscribe && watchedTabId && activeSocket.isOpen()) {
      sendControl(activeSocket, {
        type: "unsubscribe",
        channel: "browser",
        targetId: watchedTabId,
      });
    }
    activeSocket.close(1000, "stream_stopped");
  };

  const scheduleReconnect = (tabId: string, capturedGen: number): void => {
    if (disposed || generation !== capturedGen || watchedTabId !== tabId || !params.openSocket) return;
    clearReconnect();
    const delay = REMOTE_STREAM_RECONNECT_DELAYS_MS[
      Math.min(reconnectAttempt, REMOTE_STREAM_RECONNECT_DELAYS_MS.length - 1)
    ]!;
    reconnectAttempt += 1;
    reconnectTimer = params.setTimeout(() => {
      reconnectTimer = null;
      if (disposed || generation !== capturedGen || watchedTabId !== tabId) return;
      void connect(tabId, capturedGen);
    }, delay);
  };

  const connect = async (tabId: string, capturedGen: number): Promise<void> => {
    if (disposed || capabilities === null || openingGeneration === capturedGen || generation !== capturedGen || watchedTabId !== tabId || !params.openSocket) {
      return;
    }
    openingGeneration = capturedGen;
    let result: RemoteViewerStreamOpenResult;
    try {
      result = await params.openSocket({
        connectionId: params.connectionId,
        channel: "browser",
        targetId: tabId,
        onMessage: (data) => {
          if (disposed || generation !== capturedGen || watchedTabId !== tabId) return;
          if (typeof data === "string") return;
          params.onPacket(tabId, data);
        },
        onClose: () => {
          if (generation !== capturedGen) return;
          socket = null;
          sentCapabilitiesJson = null;
          // End the old local stream too: a new publisher can restart its wire epoch at 1.
          params.onClearTab(tabId);
          scheduleReconnect(tabId, capturedGen);
        },
      });
    } catch (error) {
      params.log(`remote browser stream open failed tab=${tabId}: ${error instanceof Error ? error.message : "unknown"}`);
      scheduleReconnect(tabId, capturedGen);
      return;
    } finally {
      if (openingGeneration === capturedGen) openingGeneration = null;
    }

    if (!result.ok) {
      if (result.code === "unauthorized" || result.code === "closed" || result.code === "unknown_connection") {
        return;
      }
      scheduleReconnect(tabId, capturedGen);
      return;
    }

    if (disposed || generation !== capturedGen || watchedTabId !== tabId) {
      result.socket.close(1000, "superseded");
      return;
    }

    socket = result.socket;
    reconnectAttempt = 0;
    const capSnapshot = capabilities ?? FALLBACK_D1_VIEWER_CAPABILITIES;
    sentCapabilitiesJson = JSON.stringify(capSnapshot);
    sendControl(socket, {
      type: "hello",
      version: REMOTE_STREAM_PROTOCOL_VERSION,
      capabilities: capSnapshot,
    });
    sendControl(socket, {
      type: "subscribe",
      channel: "browser",
      targetId: tabId,
      quality: currentQuality,
    });
  };

  const reopenForActiveTab = (): void => {
    if (disposed || !watchedTabId || !params.openSocket) return;
    const tabId = watchedTabId;
    generation += 1;
    const nextGen = generation;
    clearReconnect();
    clearCapabilityWait();
    closeCurrentSocket(true);
    reconnectAttempt = 0;
    if (capabilities !== null) {
      void connect(tabId, nextGen);
    } else {
      armCapabilityWait(tabId, nextGen);
    }
  };

  return {
    watch(tabId, quality) {
      if (disposed) return;
      const mappedQuality = toRemoteStreamQuality(quality);
      if (watchedTabId === tabId) {
        if (currentQuality !== mappedQuality) {
          currentQuality = mappedQuality;
          if (socket?.isOpen()) {
            sendControl(socket, {
              type: "set-quality",
              channel: "browser",
              targetId: tabId,
              quality: currentQuality,
            });
          }
        }
        return;
      }

      const prevTabId = watchedTabId;
      watchedTabId = tabId;
      currentQuality = mappedQuality;
      generation += 1;
      const nextGen = generation;
      clearReconnect();
      clearCapabilityWait();
      closeCurrentSocket(true);
      if (prevTabId !== null) {
        params.onClearTab(prevTabId);
      }
      reconnectAttempt = 0;
      if (capabilities !== null) {
        void connect(tabId, nextGen);
      } else {
        armCapabilityWait(tabId, nextGen);
      }
    },

    unwatch() {
      const prevTabId = watchedTabId;
      watchedTabId = null;
      generation += 1;
      clearReconnect();
      clearCapabilityWait();
      closeCurrentSocket(false);
      if (prevTabId !== null) {
        params.onClearTab(prevTabId);
      }
    },

    handleControl(input) {
      if (disposed) return;
      if (input.action === "capabilities") {
        const nextJson = JSON.stringify(input.capabilities);
        const wasUnprobed = capabilities === null;
        capabilities = input.capabilities;
        clearCapabilityWait();
        if (watchedTabId === input.tabId) {
          if (socket?.isOpen() && sentCapabilitiesJson !== nextJson) {
            // Confirmed capabilities changed after an existing open (e.g., timeout fallback before late report):
            // reopen upstream WS without clearing the local /chrome-frames/ stream.
            reopenForActiveTab();
          } else if (wasUnprobed && !socket && openingGeneration !== generation && params.openSocket && reconnectTimer === null) {
            void connect(input.tabId, generation);
          }
        }
        return;
      }

      if (watchedTabId !== input.tabId || !socket?.isOpen()) {
        return;
      }
      if (input.action === "request-keyframe") {
        sendControl(socket, {
          type: "request-keyframe",
          channel: "browser",
          targetId: input.tabId,
          reason: input.reason,
        });
        return;
      }
      if (input.action === "fallback-request") {
        sendControl(socket, {
          type: "fallback-request",
          channel: "browser",
          targetId: input.tabId,
          mode: "jpeg",
          reason: input.reason,
          ...(input.codec !== undefined ? { codec: input.codec } : {}),
        });
      }
    },

    requestBackpressureKeyframe(tabId) {
      if (disposed || watchedTabId !== tabId || !socket?.isOpen()) return;
      sendControl(socket, {
        type: "request-keyframe",
        channel: "browser",
        targetId: tabId,
        reason: "backpressure",
      });
    },

    stop() {
      if (disposed) return;
      disposed = true;
      const prevTabId = watchedTabId;
      watchedTabId = null;
      generation += 1;
      clearReconnect();
      clearCapabilityWait();
      closeCurrentSocket(false);
      if (prevTabId !== null) {
        params.onClearTab(prevTabId);
      }
    },
  };
}

interface SurfaceEntry {
  readonly ref: ChromeSurfaceRef;
  readonly key: string;
  readonly spaces: BrowserSpaceView;
  mode: ChromeSurfaceMode;
  browserId: string;
  managedChrome: ManagedBrowserChrome | null;
  managedOrigin: string | null;
  managedSurfaceLeaseId: string | null;
  managedSurfaceLeaseMode: "pane" | "window" | null;
  managedSurfaceLeaseSyncInFlight: boolean;
  localPasswordPrompt: PasswordPrompt | null;
  remote: RemoteSessionState | null;
  pinned: boolean;
  orientation: ChromeTabsOrientation;
  autoExpand: boolean;
  busy: boolean;
  notice: string | null;
  noticeFromNavError: boolean;
  info: ChromeInfoNotice | null;
  suggest: ChromeSuggestSettings | null;
  draft: string | null;
  viewerQuality: ViewerCaptureQuality;
}

export function createOwnScreenChromeController(
  deps: OwnScreenChromeControllerDeps,
): OwnScreenChromeController {
  const log = deps.log ?? (() => {});
  const surfaces = new Map<string, SurfaceEntry>();
  /** 표면이 닫혀 있거나 스냅샷 도착 전에 요청된 사령관 스페이스 선택을 기억해 열림·스냅샷 시 적용한다. */
  const pendingSelectedSpaces = new Map<string, string>();
  const remoteFrames = createRemoteFrameHub({
    onSubscriberBackpressure: (surface, tabId) => {
      const entry = surfaces.get(surfaceRefKey(surface));
      if (entry?.remote?.active) {
        entry.remote.frameStream.requestBackpressureKeyframe(tabId);
      }
    },
  });
  const publisher = createChromeSnapshotPublisher();
  let forwardedShortcuts: readonly string[] = [];
  let disposed = false;

  const loadStripPrefs = (): OwnScreenChromeStripPrefs =>
    deps.stripStore?.load() ?? { pinned: false, orientation: "vertical", autoExpand: true };

  const loadViewerQuality = (): ViewerCaptureQuality =>
    deps.viewerQualityStore?.load() ?? "balanced";

  const isRemoteControllable = (remote: RemoteSessionState | null): boolean =>
    Boolean(
      remote
      && remote.active
      && remote.snapshot?.remoteControl === true
      && remote.snapshot.executionHost.status === "connected",
    );

  const surfaceKindOf = (entry: SurfaceEntry): ChromeSurfaceKind => {
    const conn = deps.getConnectionInfo(entry.ref.connectionId);
    if (conn?.managed === true) {
      return "managed";
    }
    return isRemoteControllable(entry.remote) ? "remote-control" : "view-only";
  };

  const derivedChromeFor = (entry: SurfaceEntry): DesktopBrowserChrome | null => {
    if (entry.remote) {
      const remoteChrome = entry.remote.snapshot?.chrome ?? null;
      if (!remoteChrome) return null;
      if (isRemoteControllable(entry.remote)) {
        entry.remote.remoteActiveTabId = remoteChrome.activeTabId;
        entry.remote.viewedTabId = remoteChrome.activeTabId;
        return remoteChrome;
      }
      if (remoteChrome.activeTabId !== entry.remote.remoteActiveTabId) {
        entry.remote.remoteActiveTabId = remoteChrome.activeTabId;
        if (remoteChrome.activeTabId !== null) {
          entry.remote.viewedTabId = remoteChrome.activeTabId;
        }
      }
      if (
        entry.remote.viewedTabId !== null
        && !remoteChrome.tabs.some((tab) => tab.id === entry.remote!.viewedTabId)
      ) {
        entry.remote.viewedTabId = null;
      }
      return { ...remoteChrome, activeTabId: entry.remote.viewedTabId };
    }
    return entry.managedChrome;
  };

  const syncRemoteFrameWatch = (entry: SurfaceEntry): void => {
    const remote = entry.remote;
    if (!remote) return;
    const presentation = deps.pageSlots.getPresentation(entry.ref);
    const visible = presentation === "attached" || presentation === "detached";
    const wantTabId =
      visible && remote.active && remote.snapshot?.executionHost.status === "connected"
        ? remote.viewedTabId
        : null;
    if (wantTabId !== null) {
      remote.frameStream.watch(wantTabId, entry.viewerQuality);
    } else {
      remote.frameStream.unwatch();
    }
  };

  const clearRemoteFitIfControllable = (entry: SurfaceEntry): void => {
    const remote = entry.remote;
    if (!remote || !isRemoteControllable(remote)) return;
    const chrome = remote.snapshot?.chrome ?? null;
    const spaceId = chrome?.tabs.find((item) => item.id === chrome.activeTabId)?.spaceId;
    const browserId = chrome?.browserId ?? entry.browserId ?? VIEWER_BROWSER_ID;
    void remote
      .fetchImpl(`${remote.origin}/api/v1/browser/objectives/${encodeURIComponent(browserId)}/viewport`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ clearRemoteFit: true, ...(spaceId ? { spaceId } : {}) }),
      })
      .catch(() => undefined);
  };

  const stopRemoteSession = (entry: SurfaceEntry, clearFit: boolean): void => {
    const remote = entry.remote;
    if (!remote) return;
    if (clearFit) clearRemoteFitIfControllable(entry);
    remote.active = false;
    remote.eventStream.stop();
    remote.frameStream.stop();
    entry.remote = null;
    remoteFrames.clearSurface(entry.ref);
  };

  const ensureSurface = (ref: ChromeSurfaceRef): SurfaceEntry => {
    const key = surfaceRefKey(ref);
    let entry = surfaces.get(key);
    if (!entry) {
      const strip = loadStripPrefs();
      entry = {
        ref: { connectionId: ref.connectionId, surfaceId: ref.surfaceId },
        key,
        spaces: createBrowserSpaceView(),
        mode: deps.pageSlots.getPresentation(ref) === "detached" ? "window" : "pane",
        browserId: VIEWER_BROWSER_ID,
        managedChrome: null,
        managedOrigin: null,
        managedSurfaceLeaseId: null,
        managedSurfaceLeaseMode: null,
        managedSurfaceLeaseSyncInFlight: false,
        localPasswordPrompt: null,
        remote: null,
        pinned: strip.pinned,
        orientation: strip.orientation,
        autoExpand: strip.autoExpand,
        busy: false,
        notice: null,
        noticeFromNavError: false,
        info: null,
        suggest: null,
        draft: null,
        viewerQuality: loadViewerQuality(),
      };
      surfaces.set(key, entry);
    }
    return entry;
  };

  const publishEntry = (entry: SurfaceEntry): void => {
    if (disposed) return;
    const windowId = deps.pageSlots.getSurfaceWindowId(entry.ref);
    if (!windowId) return;
    const presentation = deps.pageSlots.getPresentation(entry.ref);
    entry.mode = presentation === "detached" ? "window" : "pane";

    const chrome = derivedChromeFor(entry);
    const spaceRequest = entry.spaces.observe(chrome);
    if (spaceRequest && entry.remote && !isRemoteControllable(entry.remote)) {
      entry.remote.viewedTabId = spaceRequest.kind === "select" ? spaceRequest.tabId : null;
    }

    const pendingSpaceId = pendingSelectedSpaces.get(entry.key);
    if (pendingSpaceId !== undefined && chrome && chrome.spaces.some((space) => space.id === pendingSpaceId)) {
      pendingSelectedSpaces.delete(entry.key);
      const caller =
        presentation === "detached"
          ? ({ kind: "detached-window", windowId, surface: entry.ref } as const)
          : ({ kind: "screen", windowId } as const);
      void bundle.handlers.selectSpace({ surface: entry.ref, spaceId: pendingSpaceId }, caller);
      return;
    }

    const effectiveChrome = derivedChromeFor(entry);
    if (effectiveChrome?.browserId) {
      entry.browserId = effectiveChrome.browserId;
    }

    const conn = deps.getConnectionInfo(entry.ref.connectionId);
    const metrics = deps.getWindowMetrics(windowId);

    let viewerSnapshot: DesktopBrowserViewerSnapshot | null = entry.remote?.snapshot ?? null;
    if (!viewerSnapshot && entry.remote) {
      viewerSnapshot = {
        chrome: null,
        executionHost: {
          managed: false,
          connected: false,
          status: "connected",
          hostLabel: "",
          platform:
            deps.platform === "darwin" || deps.platform === "win32"
              ? deps.platform
              : null,
          accessPath: null,
        },
      };
    }
    if (viewerSnapshot && forwardedShortcuts.length > 0 && isRemoteControllable(entry.remote)) {
      const mergedShortcuts = Array.from(
        new Set([...(viewerSnapshot.shortcuts ?? []), ...forwardedShortcuts]),
      );
      viewerSnapshot = { ...viewerSnapshot, shortcuts: mergedShortcuts };
    }

    const projected = projectChromeSnapshot({
      surface: entry.ref,
      lang: deps.lang(),
      platform: deps.platform,
      mode: entry.mode,
      chrome: effectiveChrome,
      spaceId: entry.spaces.current(),
      pinned: entry.pinned,
      orientation: entry.orientation,
      autoExpand: entry.autoExpand,
      zoom: metrics.zoom,
      cutouts: metrics.cutouts,
      busy: entry.busy,
      notice: entry.notice,
      info: entry.info,
      suggest: entry.suggest,
      captureAvailable: true,
      importUnavailable: deps.platform === "win32" || surfaceKindOf(entry) !== "managed",
      draft: entry.draft,
      localPasswordPrompt: surfaceKindOf(entry) === "managed" ? entry.localPasswordPrompt : null,
      viewerSnapshot: surfaceKindOf(entry) === "managed" ? null : viewerSnapshot,
      viewerQuality: entry.viewerQuality,
      serverIdentity: conn?.serverIdentity ?? (conn?.origin ? { origin: conn.origin } : null),
    });

    const incomplete = !entry.remote && entry.managedChrome?.incomplete === true;
    publisher.publish(windowId, incomplete ? { ...projected, incomplete: true } : projected);
    syncRemoteFrameWatch(entry);
  };

  const syncManagedSurfaceLease = (entry: SurfaceEntry): void => {
    if (disposed) return;
    const conn = deps.getConnectionInfo(entry.ref.connectionId);
    if (!conn || !conn.managed || !conn.origin) return;
    const presentation = deps.pageSlots.getPresentation(entry.ref);
    const surfacePath = `/api/v1/browser/objectives/${encodeURIComponent(entry.browserId)}/surface`;

    if (presentation === "attached" || presentation === "detached") {
      const wantMode: "pane" | "window" = presentation === "detached" ? "window" : "pane";
      if (entry.managedSurfaceLeaseId === null) {
        if (entry.managedSurfaceLeaseSyncInFlight) return;
        entry.managedSurfaceLeaseSyncInFlight = true;
        void deps
          .fetchManagedConsole(entry.ref.connectionId, surfacePath, {
            method: "POST",
            body: { action: "open", mode: wantMode },
          })
          .then(async (res) => {
            if (!res.ok) return;
            try {
              const json = (await res.json()) as {
                readonly surface?: { readonly id?: unknown; readonly mode?: unknown } | null;
              };
              const lease = json?.surface;
              if (lease && typeof lease.id === "string" && lease.id.length > 0) {
                entry.managedSurfaceLeaseId = lease.id;
                entry.managedSurfaceLeaseMode =
                  lease.mode === "window" || lease.mode === "pane" ? lease.mode : wantMode;
              }
            } catch {
              /* non-JSON response */
            }
          })
          .catch((error: unknown) => {
            log(`own-screen managed surface open failed: ${error instanceof Error ? error.message : "unknown"}`);
          })
          .finally(() => {
            entry.managedSurfaceLeaseSyncInFlight = false;
            if (disposed) return;
            const latestPresentation = deps.pageSlots.getPresentation(entry.ref);
            const latestMode = latestPresentation === "detached" ? "window" : latestPresentation === "attached" ? "pane" : null;
            if (latestMode === null && entry.managedSurfaceLeaseId !== null) {
              syncManagedSurfaceLease(entry);
            } else if (
              latestMode !== null
              && entry.managedSurfaceLeaseId !== null
              && entry.managedSurfaceLeaseMode !== latestMode
            ) {
              syncManagedSurfaceLease(entry);
            }
          });
      } else if (entry.managedSurfaceLeaseMode !== wantMode && !entry.managedSurfaceLeaseSyncInFlight) {
        const leaseId = entry.managedSurfaceLeaseId;
        entry.managedSurfaceLeaseMode = wantMode;
        void deps
          .fetchManagedConsole(entry.ref.connectionId, surfacePath, {
            method: "POST",
            body: { action: "mode", id: leaseId, mode: wantMode },
          })
          .catch((error: unknown) => {
            log(`own-screen managed surface mode sync failed: ${error instanceof Error ? error.message : "unknown"}`);
          });
      }
      return;
    }

    // presentation === "none" -> close managed server surface lease so Console marks views inactive/parked.
    if (entry.managedSurfaceLeaseId !== null) {
      const leaseId = entry.managedSurfaceLeaseId;
      entry.managedSurfaceLeaseId = null;
      entry.managedSurfaceLeaseMode = null;
      deps.onManagedSurfaceClosed?.(entry.ref, leaseId);
      void deps
        .fetchManagedConsole(entry.ref.connectionId, surfacePath, {
          method: "POST",
          body: { action: "close", id: leaseId },
        })
        .catch(() => {
          /* best-effort surface lease close */
        });
    }
  };

  const startRemoteSessionIfNeeded = (entry: SurfaceEntry): void => {
    const conn = deps.getConnectionInfo(entry.ref.connectionId);
    if (!conn || conn.managed || !conn.origin) return;
    if (entry.remote && entry.remote.active && entry.remote.origin === conn.origin) {
      syncRemoteFrameWatch(entry);
      return;
    }
    if (entry.remote) {
      stopRemoteSession(entry, false);
    }

    const remoteFetch = deps.createRemoteFetch(entry.ref.connectionId);
    const origin = conn.origin;
    const frameStream = createRemoteBrowserStreamClient({
      connectionId: entry.ref.connectionId,
      surface: entry.ref,
      openSocket: deps.openRemoteStreamSocket,
      onPacket: (tabId, packet) => {
        if (disposed || !entry.remote?.active || entry.remote.viewedTabId !== tabId) return;
        remoteFrames.pushPacket(entry.ref, tabId, packet);
      },
      onClearTab: (tabId) => {
        remoteFrames.clearTab(entry.ref, tabId);
      },
      setTimeout: deps.setTimeout ?? ((cb, ms) => setTimeout(cb, ms)),
      clearTimeout: deps.clearTimeout ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)),
      ...(deps.remoteStreamCapabilityTimeoutMs !== undefined
        ? { capabilityProbeTimeoutMs: deps.remoteStreamCapabilityTimeoutMs }
        : {}),
      log,
    });

    const eventStream = createDesktopEventStream<DesktopBrowserViewerSnapshot>({
      snapshotPath: DESKTOP_BROWSER_VIEWER_PATH,
      eventsPath: DESKTOP_BROWSER_VIEWER_EVENTS_PATH,
      eventName: DESKTOP_BROWSER_VIEWER_EVENT,
      parseSnapshot: (value) => (isDesktopBrowserViewerSnapshot(value) ? value : null),
      apply: (next) => {
        if (disposed || !entry.remote || !entry.remote.active) return;
        entry.remote.snapshot = next;
        publishEntry(entry);
      },
      maxFrameChars: MAX_VIEWER_SSE_BUFFER_CHARS,
      normalizeOrigin: (value) => normalizeAnyConsoleOrigin(value, "desktop_browser_viewer_origin_invalid"),
      fetch: remoteFetch,
    });

    entry.remote = {
      fetchImpl: remoteFetch,
      eventStream,
      frameStream,
      origin,
      snapshot: null,
      viewedTabId: null,
      remoteActiveTabId: undefined,
      active: true,
    };

    void eventStream.start(origin).catch((error: unknown) => {
      log(`own-screen remote viewer stream failed: ${error instanceof Error ? error.message : "unknown"}`);
    });
  };

  const resolver: ChromeSurfaceResolver = {
    find(ref): ResolvedChromeSurface | null {
      const entry = surfaces.get(surfaceRefKey(ref));
      if (!entry) return null;
      const windowId = deps.pageSlots.getSurfaceWindowId(ref);
      if (!windowId) return null;
      const presentation = deps.pageSlots.getPresentation(ref);
      const mode: ChromeSurfaceMode = presentation === "detached" ? "window" : "pane";
      entry.mode = mode;
      const kind = surfaceKindOf(entry);
      const chrome = derivedChromeFor(entry);
      const latest = publisher.getLatest(ref);
      const activeTabUrl =
        chrome?.tabs.find((tab) => tab.id === chrome.activeTabId)?.url ?? null;

      return {
        ref: entry.ref,
        windowId,
        kind,
        mode,
        browserId: chrome?.browserId ?? entry.browserId,
        chrome,
        spaceId: entry.spaces.current(),
        control: latest?.control ?? null,
        activeTabUrl,
        chooseSpace(spaceId) {
          pendingSelectedSpaces.delete(entry.key);
          const request = entry.spaces.choose(spaceId, derivedChromeFor(entry));
          publishEntry(entry);
          return request;
        },
        selectViewOnlyTab(tabId) {
          if (!entry.remote || isRemoteControllable(entry.remote)) return;
          const valid =
            tabId !== null && (entry.remote.snapshot?.chrome?.tabs.some((tab) => tab.id === tabId) ?? false)
              ? tabId
              : null;
          entry.remote.viewedTabId = valid;
          publishEntry(entry);
        },
        patchUi(change: ChromeSurfaceUiPatch) {
          let stripChanged = false;
          if (change.pinned !== undefined && change.pinned !== entry.pinned) {
            entry.pinned = change.pinned;
            stripChanged = true;
          }
          if (change.orientation !== undefined && change.orientation !== entry.orientation) {
            entry.orientation = change.orientation;
            stripChanged = true;
          }
          if (change.autoExpand !== undefined && change.autoExpand !== entry.autoExpand) {
            entry.autoExpand = change.autoExpand;
            stripChanged = true;
          }
          if (stripChanged) {
            deps.stripStore?.save({
              pinned: entry.pinned,
              orientation: entry.orientation,
              autoExpand: entry.autoExpand,
            });
          }
          if (change.busy !== undefined) entry.busy = change.busy;
          if (change.draft !== undefined) entry.draft = change.draft;
          if (change.suggest !== undefined) entry.suggest = change.suggest;
          publishEntry(entry);
        },
        notify(text, notifyKind, action) {
          entry.noticeFromNavError = false;
          if (text === null) {
            entry.notice = null;
            entry.info = null;
          } else if (notifyKind === "info") {
            entry.notice = null;
            entry.info = action ? { text, action } : { text };
          } else {
            entry.info = null;
            entry.notice = text;
          }
          publishEntry(entry);
        },
        getSuggestSettings: () => entry.suggest,
        setViewerQuality(quality) {
          if (entry.viewerQuality === quality) return;
          entry.viewerQuality = quality;
          deps.viewerQualityStore?.save(quality);
          publishEntry(entry);
        },
        setViewportPan(x, y) {
          if (kind !== "managed") return;
          deps.onViewportPanChanged?.(entry.ref, x, y);
        },
        sendViewportPanInput(input) {
          if (kind !== "managed") return;
          deps.onViewportPanInput?.(entry.ref, input);
        },
        detachToWindow() {
          deps.hidePasswordRevealForSurface?.(entry.ref);
          const opened = deps.pageSlots.openDetachedWindow(entry.ref);
          if (opened.ok) {
            entry.mode = "window";
            publishEntry(entry);
          }
        },
        reattachToPane() {
          deps.hidePasswordRevealForSurface?.(entry.ref);
          deps.pageSlots.reattachToPane(entry.ref);
          entry.mode = "pane";
          publishEntry(entry);
        },
        getLocalPasswordPrompt: () => (kind === "managed" ? entry.localPasswordPrompt : null),
        runLocalPasswordAction:
          kind === "managed" && deps.runLocalPasswordAction
            ? (action, username, origin) => deps.runLocalPasswordAction!(entry.ref, action, username, origin)
            : undefined,
        setPasswordReveal:
          kind === "managed" && deps.setPasswordReveal
            ? (promptId, rect) => deps.setPasswordReveal!(entry.ref, windowId, promptId, rect)
            : undefined,
        issueRemoteFrameTicket:
          kind !== "managed"
            ? ({ tabId, windowId: ticketWindowId }) => {
              const remote = entry.remote;
              if (!remote || !remote.active || remote.viewedTabId !== tabId) {
                return null;
              }
              return remoteFrames.issueTicket({ surface: entry.ref, tabId, windowId: ticketWindowId });
            }
            : undefined,
        sendRemoteStreamControl:
          kind !== "managed"
            ? (input) => {
              const remote = entry.remote;
              if (!remote || !remote.active || remote.viewedTabId !== input.tabId) {
                return;
              }
              remote.frameStream.handleControl(input);
            }
            : undefined,
        fetchConsole: async (contractPath, init) => {
          if (kind === "managed") {
            return deps.fetchManagedConsole(entry.ref.connectionId, contractPath, init);
          }
          const remote = entry.remote;
          if (!remote) {
            throw new Error("remote_surface_disconnected");
          }
          const method = init?.method ?? "GET";
          const headers: Record<string, string> = { Accept: "application/json" };
          let body: string | undefined;
          if (init?.body !== undefined) {
            headers["Content-Type"] = "application/json";
            body = JSON.stringify(init.body);
          }
          return remote.fetchImpl(`${remote.origin}${contractPath}`, {
            method,
            credentials: "include",
            headers,
            ...(body !== undefined ? { body } : {}),
            ...(init?.signal ? { signal: init.signal } : {}),
          });
        },
        pickRemoteFiles: kind === "remote-control" ? deps.pickRemoteFiles : undefined,
        openExternal: (url) => deps.openExternal(url),
      };
    },
  };

  // `PageSlotController` is the sole authority for `pages.presentationChanged` and
  // `reattachToPane`'s `pages.hostRequest("show")`, so chrome handlers only emit `hide`
  // host requests and attachments (preventing duplicate presentation/show events).
  const bundle = createChromeBridgeHandlers({
    resolver,
    pageEvents: {
      emitPresentationChanged() {
        // Owned by `PageSlotController` (`openDetachedWindow` / `reattachToPane` / OS close).
      },
      emitHostRequest(payload) {
        if (payload.action === "hide") {
          deps.emitHostRequest(payload);
        }
      },
      emitAttachment(payload) {
        deps.emitAttachment(payload);
      },
    },
    lang: deps.lang,
    issueRemoteFrameTicket: ({ surface, tabId, windowId }) =>
      remoteFrames.issueTicket({ surface, tabId, windowId }),
    ...(deps.setPresenceActive ? { setPresenceActive: deps.setPresenceActive } : {}),
    ...(deps.sendPresence ? { sendPresence: deps.sendPresence } : {}),
    log,
  });

  const handleChromeFramesRequest = (
    request: Request,
    options?: { readonly allowedWindowId?: string; readonly disallowedWindowId?: string },
  ): Response =>
    remoteFrames.handleRequest(request, ({ surface, tabId, windowId }) => {
      if (options?.allowedWindowId !== undefined && windowId !== options.allowedWindowId) {
        return { ok: false, status: 403 };
      }
      if (options?.disallowedWindowId !== undefined && windowId === options.disallowedWindowId) {
        return { ok: false, status: 403 };
      }
      const entry = surfaces.get(surfaceRefKey(surface));
      if (!entry) return { ok: false, status: 404 };
      if (surfaceKindOf(entry) === "managed") return { ok: false, status: 403 };
      if (!entry.remote || !entry.remote.active || entry.remote.viewedTabId !== tabId) {
        return { ok: false, status: 403 };
      }
      const ownerWindowId = deps.pageSlots.getSurfaceWindowId(surface);
      if (!ownerWindowId || ownerWindowId !== windowId) {
        return { ok: false, status: 403 };
      }
      return { ok: true, windowId };
    });

  return {
    byActionName: bundle.byActionName,
    bundle,
    remoteFrames,
    handleChromeFramesRequest,

    attachMainWindow(windowId, send) {
      const unregister = publisher.registerTarget({ kind: "screen", windowId, send });
      return () => {
        unregister();
        remoteFrames.closeWindow(windowId);
      };
    },

    attachDetachedWindow(windowId, surface, send) {
      const unregister = publisher.registerTarget({
        kind: "detached-window",
        windowId,
        surface,
        send,
      });
      const existing = surfaces.get(surfaceRefKey(surface));
      if (existing) {
        publishEntry(existing);
      }
      return () => {
        unregister();
        remoteFrames.closeWindow(windowId);
      };
    },

    syncSurfacePresentation(surface) {
      if (disposed) return;
      const presentation = deps.pageSlots.getPresentation(surface);
      const key = surfaceRefKey(surface);
      if (presentation === "none") {
        const existing = surfaces.get(key);
        if (existing) {
          deps.hidePasswordRevealForSurface?.(existing.ref);
          stopRemoteSession(existing, true);
          syncManagedSurfaceLease(existing);
          publisher.removeSurface(existing.ref);
          if (existing.managedChrome === null && existing.managedSurfaceLeaseId === null) {
            bundle.clearSurface(existing.ref);
            surfaces.delete(key);
          }
        }
        return;
      }

      const entry = ensureSurface(surface);
      entry.mode = presentation === "detached" ? "window" : "pane";
      const conn = deps.getConnectionInfo(surface.connectionId);
      if (conn && !conn.managed) {
        startRemoteSessionIfNeeded(entry);
      } else if (conn?.managed) {
        syncManagedSurfaceLease(entry);
      }
      publishEntry(entry);
    },

    applyManagedSurface(surface, desktopSurface, chrome, origin) {
      if (disposed) return;
      const conn = deps.getConnectionInfo(surface.connectionId);
      if (conn?.managed !== true) {
        log(`own-screen ignored managed surface snapshot for non-managed connection id=${surface.connectionId}`);
        return;
      }
      const entry = ensureSurface(surface);
      if (entry.remote) {
        stopRemoteSession(entry, false);
      }
      entry.managedChrome = chrome;
      entry.managedOrigin = origin;
      entry.managedSurfaceLeaseId = desktopSurface?.id ?? null;
      entry.managedSurfaceLeaseMode = desktopSurface?.mode ?? null;
      if (desktopSurface?.browserId) {
        entry.browserId = desktopSurface.browserId;
      } else if (chrome?.browserId) {
        entry.browserId = chrome.browserId;
      }
      if (desktopSurface === null && deps.pageSlots.getPresentation(surface) !== "none") {
        syncManagedSurfaceLease(entry);
      }
      publishEntry(entry);
    },

    concealManagedSurface(surface) {
      const entry = surfaces.get(surfaceRefKey(surface));
      if (!entry) return;
      deps.hidePasswordRevealForSurface?.(entry.ref);
      entry.managedChrome = null;
      entry.managedOrigin = null;
      entry.managedSurfaceLeaseId = null;
      entry.managedSurfaceLeaseMode = null;
      entry.localPasswordPrompt = null;
      entry.noticeFromNavError = false;
      publisher.removeSurface(entry.ref);
    },

    notifyManagedNavigationFailed(surface, info) {
      if (disposed) return;
      const entry = surfaces.get(surfaceRefKey(surface));
      if (!entry) return;
      const messageKey = navigationFailureMessageKey(info.errorDescription, info.errorCode);
      if (messageKey === null) return;
      const text = createChromeBridgeTranslator(deps.lang())(messageKey);
      if (entry.notice === text) {
        entry.noticeFromNavError = true;
        return;
      }
      entry.info = null;
      entry.notice = text;
      entry.noticeFromNavError = true;
      publishEntry(entry);
    },

    clearManagedNavigationFailure(surface) {
      if (disposed) return;
      const entry = surfaces.get(surfaceRefKey(surface));
      if (!entry || !entry.noticeFromNavError) return;
      entry.noticeFromNavError = false;
      if (entry.notice !== null) {
        entry.notice = null;
        publishEntry(entry);
      }
    },

    updateManagedPasswordPrompt(surface, prompt) {
      if (disposed) return;
      const entry = ensureSurface(surface);
      entry.localPasswordPrompt = prompt;
      publishEntry(entry);
    },

    handleSelectSpace(surface, spaceId) {
      if (disposed) return;
      const key = surfaceRefKey(surface);
      pendingSelectedSpaces.set(key, spaceId);
      const entry = surfaces.get(key);
      if (!entry) return;
      const windowId = deps.pageSlots.getSurfaceWindowId(surface);
      if (!windowId) return;
      const chrome = derivedChromeFor(entry);
      if (!chrome || !chrome.spaces.some((space) => space.id === spaceId)) return;
      pendingSelectedSpaces.delete(key);
      const presentation = deps.pageSlots.getPresentation(surface);
      const caller =
        presentation === "detached"
          ? ({ kind: "detached-window", windowId, surface } as const)
          : ({ kind: "screen", windowId } as const);
      void bundle.handlers.selectSpace({ surface, spaceId }, caller);
    },

    handleAttachmentResult(input) {
      return bundle.attachments.resolveResult(input);
    },

    setForwardedShortcuts(chords) {
      forwardedShortcuts = [...chords];
      for (const entry of surfaces.values()) {
        if (entry.remote && isRemoteControllable(entry.remote)) {
          publishEntry(entry);
        }
      }
    },

    notifyWindowMetricsChanged(windowId) {
      if (disposed) return;
      for (const entry of surfaces.values()) {
        if (deps.pageSlots.getSurfaceWindowId(entry.ref) === windowId) {
          publishEntry(entry);
        }
      }
    },

    notifyLocaleChanged() {
      if (disposed) return;
      for (const entry of surfaces.values()) {
        if (deps.pageSlots.getSurfaceWindowId(entry.ref)) {
          publishEntry(entry);
        }
      }
    },

    getLatestSnapshot(surface) {
      return publisher.getLatest(surface);
    },

    closeConnection(connectionId) {
      bundle.closeConnection(connectionId);
      const keyPrefix = `${connectionId}\0`;
      for (const key of [...pendingSelectedSpaces.keys()]) {
        if (key.startsWith(keyPrefix)) pendingSelectedSpaces.delete(key);
      }
      for (const [key, entry] of [...surfaces]) {
        if (entry.ref.connectionId !== connectionId) continue;
        deps.hidePasswordRevealForSurface?.(entry.ref);
        stopRemoteSession(entry, true);
        publisher.removeSurface(entry.ref);
        surfaces.delete(key);
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      pendingSelectedSpaces.clear();
      for (const entry of surfaces.values()) {
        deps.hidePasswordRevealForSurface?.(entry.ref);
        stopRemoteSession(entry, true);
      }
      surfaces.clear();
      bundle.dispose();
      publisher.dispose();
      remoteFrames.dispose();
    },
  };
}

export type _OwnScreenChromeActionNameCheck = ChromeBridgeActionName;
