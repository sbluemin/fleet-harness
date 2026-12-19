/**
 * Renderer-side `RemoteFrameSource` consuming main's D1 app-scheme `FRS1` binary stream
 * (`fleet-desktop://app/chrome-frames/<connectionId>/<surfaceId>?tabId=<tabId>&ticket=<ticket>`).
 *
 * Pure DOM/Fetch renderer code (Contract R4): imports ONLY non-Node `@fleet-console/protocol`,
 * the pure `@fleet-console/screen/remote-stream` leaf, `../../bridge/chrome.js`, and `./remote-input.js`.
 * Never knows the remote server's origin/host/port or opens generic sockets in detached windows.
 *
 * Restores individual 16-byte-prefixed `FRS1` packets from arbitrary ReadableStream chunks
 * (handling split prefixes and multiple packets per read) and feeds the exact same shared
 * `RemoteStreamTargetSession` state machine and `<canvas>` renderer used by Computer Use.
 */

import type {
  RemoteStreamCapabilities,
  RemoteStreamFallbackReason,
  RemoteStreamKeyframeReason,
  RemoteStreamVideoCodec,
} from "@fleet-console/protocol/foundation/remote-stream/contract";
import {
  createRemoteStreamPacketSplitter,
  createRemoteStreamTargetSession,
  detectRemoteStreamCapabilities,
  type RemoteStreamRendererDeps,
  type RemoteStreamTargetSession,
} from "@fleet-console/screen/remote-stream";

import type { ChromeBridgeClient, ChromeRemoteFrameTicket, ChromeSurfaceRef } from "../../bridge/chrome.js";
import type { RemoteFramePacket, RemoteFrameSource } from "./remote-input.js";

export const CHROME_FRAME_STREAM_PATH_PREFIX = "/chrome-frames/";
export const CHROME_REMOTE_STREAM_CONTENT_TYPE = "application/x-fleet-remote-stream";
export const CHROME_REMOTE_FRAME_TAB_HEADER = "x-fleet-frame-tab-id";

const RETRY_BASE_MS = 250;
const RETRY_MAX_MS = 4_000;

export type ChromeRemoteStreamControlInput =
  | {
      readonly surface: ChromeSurfaceRef;
      readonly tabId: string;
      readonly action: "capabilities";
      readonly capabilities: RemoteStreamCapabilities;
    }
  | {
      readonly surface: ChromeSurfaceRef;
      readonly tabId: string;
      readonly action: "request-keyframe";
      readonly reason: RemoteStreamKeyframeReason;
    }
  | {
      readonly surface: ChromeSurfaceRef;
      readonly tabId: string;
      readonly action: "fallback-request";
      readonly reason: RemoteStreamFallbackReason;
      readonly codec?: RemoteStreamVideoCodec;
    };

export type ChromeRemoteStreamControlFn = (input: ChromeRemoteStreamControlInput) => Promise<void>;

/** Extract `chrome.remoteStreamControl` when exposed by the Desktop bridge without duplicating bridge declarations. */
export function resolveChromeRemoteStreamControl(
  actions: ChromeBridgeClient,
): ChromeRemoteStreamControlFn | undefined {
  const candidate = (actions as ChromeBridgeClient & { readonly remoteStreamControl?: ChromeRemoteStreamControlFn })
    .remoteStreamControl;
  return typeof candidate === "function" ? (input) => candidate(input) : undefined;
}

export function buildChromeFrameStreamPath(
  surface: ChromeSurfaceRef,
  tabId: string,
  ticket: string,
): string {
  return `${CHROME_FRAME_STREAM_PATH_PREFIX}${encodeURIComponent(surface.connectionId)}/${encodeURIComponent(surface.surfaceId)}?tabId=${encodeURIComponent(tabId)}&ticket=${encodeURIComponent(ticket)}`;
}

export interface AppSchemeRemoteFrameSourceOptions {
  readonly surface: ChromeSurfaceRef;
  /** Bridge action (`chrome.openRemoteFrames`) minting a single-use local ticket per open. */
  readonly openRemoteFrames: (input: {
    readonly surface: ChromeSurfaceRef;
    readonly tabId: string;
  }) => Promise<ChromeRemoteFrameTicket | null>;
  /** Enumerated bridge control action (`chrome.remoteStreamControl`) for capabilities/keyframe/fallback. */
  readonly remoteStreamControl?: ChromeRemoteStreamControlFn;
  /** Optional base URL prepended to the path (defaults to `""` for same-origin `fleet-desktop://app`). */
  readonly baseUrl?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly capabilities?: RemoteStreamCapabilities;
  readonly rendererDeps?: RemoteStreamRendererDeps;
  readonly maxPacketBytes?: number;
  readonly setTimeout?: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimeout?: (timer: unknown) => void;
}

export interface AppSchemeRemoteFrameSource extends RemoteFrameSource {
  readonly getCurrent: () => RemoteFramePacket | null;
  readonly getSession: () => RemoteStreamTargetSession;
  /** Switch streaming to the currently active remote tab (`null` pauses and clears the surface). */
  setActiveTab(tabId: string | null): void;
  /** Abort any in-flight stream and dispose the shared receiver session and decoder. */
  dispose(): void;
}

export function createAppSchemeRemoteFrameSource(
  options: AppSchemeRemoteFrameSourceOptions,
): AppSchemeRemoteFrameSource {
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const schedule = options.setTimeout ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const cancel = options.clearTimeout ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const baseUrl = (options.baseUrl ?? "").replace(/\/+$/u, "");

  const listeners = new Set<(frame: RemoteFramePacket | null) => void>();
  let currentTabId: string | null = null;
  let currentPacket: RemoteFramePacket | null = null;
  let activeController: AbortController | null = null;
  let retryTimer: unknown = null;
  let disposed = false;

  let resolvedCapabilities: RemoteStreamCapabilities | null = options.capabilities ?? null;
  let capabilitiesPromise: Promise<RemoteStreamCapabilities> | null = null;

  const initialCaps: RemoteStreamCapabilities = resolvedCapabilities ?? (
    typeof (globalThis as { VideoDecoder?: unknown }).VideoDecoder === "function"
      ? { codecs: ["h264", "vp9"] as const, jpeg: true }
      : { codecs: [] as const, jpeg: true }
  );

  const session = createRemoteStreamTargetSession({
    capabilities: initialCaps,
    ...(options.rendererDeps ? { rendererDeps: options.rendererDeps } : {}),
    sendControl(message) {
      if (disposed || !options.remoteStreamControl) return;
      if (message.type === "request-keyframe") {
        void options
          .remoteStreamControl({
            surface: options.surface,
            tabId: message.targetId,
            action: "request-keyframe",
            reason: message.reason,
          })
          .catch(() => undefined);
      } else if (message.type === "fallback-request") {
        void options
          .remoteStreamControl({
            surface: options.surface,
            tabId: message.targetId,
            action: "fallback-request",
            reason: message.reason,
            ...(message.codec !== undefined ? { codec: message.codec } : {}),
          })
          .catch(() => undefined);
      }
    },
  });

  const emit = (next: RemoteFramePacket | null): void => {
    currentPacket = next;
    for (const listener of [...listeners]) {
      listener(next);
    }
  };

  let lastEmittedCssWidth = 0;
  let lastEmittedCssHeight = 0;
  let lastEmittedFrameWidth = 0;
  let lastEmittedFrameHeight = 0;

  const unsubscribeSession = session.subscribe((snapshot) => {
    if (disposed) return;
    const tabId = currentTabId;
    const matchesCurrent =
      tabId !== null
      && snapshot.hasFrame
      && snapshot.lastFrame !== null
      && snapshot.target?.channel === "browser"
      && snapshot.target.targetId === tabId;

    if (matchesCurrent) {
      const frame = snapshot.lastFrame!;
      const frameWidth = frame.width;
      const frameHeight = frame.height;
      const cssWidth = frame.cssWidth ?? frame.width;
      const cssHeight = frame.cssHeight ?? frame.height;
      if (
        currentPacket !== null
        && currentPacket.tabId === tabId
        && cssWidth === lastEmittedCssWidth
        && cssHeight === lastEmittedCssHeight
        && frameWidth === lastEmittedFrameWidth
        && frameHeight === lastEmittedFrameHeight
      ) {
        return;
      }
      lastEmittedCssWidth = cssWidth;
      lastEmittedCssHeight = cssHeight;
      lastEmittedFrameWidth = frameWidth;
      lastEmittedFrameHeight = frameHeight;
      emit({
        tabId,
        src: null,
        meta: cssWidth > 0 && cssHeight > 0 ? { cssWidth, cssHeight } : null,
      });
    } else if (currentPacket !== null) {
      lastEmittedCssWidth = 0;
      lastEmittedCssHeight = 0;
      lastEmittedFrameWidth = 0;
      lastEmittedFrameHeight = 0;
      emit(null);
    }
  });

  const clearRetryTimer = (): void => {
    if (retryTimer !== null) {
      cancel(retryTimer);
      retryTimer = null;
    }
  };

  const stopStream = (clearPacket: boolean): void => {
    clearRetryTimer();
    const prev = activeController;
    activeController = null;
    prev?.abort();
    if (clearPacket) {
      lastEmittedCssWidth = 0;
      lastEmittedCssHeight = 0;
      if (currentPacket !== null) emit(null);
    }
  };

  const pause = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const onAbort = (): void => {
        clearRetryTimer();
        resolve();
      };
      const handle = schedule(() => {
        if (retryTimer === handle) retryTimer = null;
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      retryTimer = handle;
      signal.addEventListener("abort", onAbort, { once: true });
    });

  const getCapabilities = (): Promise<RemoteStreamCapabilities> => {
    if (resolvedCapabilities !== null) return Promise.resolve(resolvedCapabilities);
    if (capabilitiesPromise === null) {
      capabilitiesPromise = detectRemoteStreamCapabilities(options.rendererDeps).then((detected) => {
        resolvedCapabilities = detected;
        return detected;
      });
    }
    return capabilitiesPromise;
  };

  const runLoop = async (tabId: string, controller: AbortController): Promise<void> => {
    const alive = (): boolean => !disposed && activeController === controller && !controller.signal.aborted;
    let retry = 0;
    let needsReconnectResume = false;

    const caps = await getCapabilities();
    if (!alive()) return;
    session.updateCapabilities(caps);
    session.subscribeTarget({ channel: "browser", targetId: tabId });

    while (alive()) {
      if (options.remoteStreamControl) {
        try {
          await options.remoteStreamControl({
            surface: options.surface,
            tabId,
            action: "capabilities",
            capabilities: caps,
          });
        } catch {
          /* Best-effort capability announcement; stream open proceeds. */
        }
        if (!alive()) return;
      }

      let issued: ChromeRemoteFrameTicket | null;
      try {
        issued = await options.openRemoteFrames({ surface: options.surface, tabId });
      } catch {
        if (!alive()) return;
        retry += 1;
        await pause(Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(4, retry)), controller.signal);
        continue;
      }
      if (!alive()) return;
      if (!issued || !issued.ticket) {
        session.revoke("target-closed");
        return;
      }

      const url = `${baseUrl}${buildChromeFrameStreamPath(options.surface, tabId, issued.ticket)}`;
      try {
        const response = await fetchImpl(url, {
          method: "GET",
          signal: controller.signal,
          cache: "no-store",
        });
        if (!alive()) return;

        const contentType = response.headers.get("content-type") ?? "";
        const responseTabId = response.headers.get(CHROME_REMOTE_FRAME_TAB_HEADER);
        if (responseTabId !== null && responseTabId.length > 0 && responseTabId !== tabId) {
          await response.body?.cancel().catch(() => undefined);
          session.revoke("target-closed");
          return;
        }
        if (!response.ok || !response.body || !contentType.startsWith(CHROME_REMOTE_STREAM_CONTENT_TYPE)) {
          await response.body?.cancel().catch(() => undefined);
          if (response.status === 400 || response.status === 403 || response.status === 404) {
            session.revoke(response.status === 403 ? "unauthorized" : "target-closed");
            return;
          }
          retry += 1;
          await pause(Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(4, retry)), controller.signal);
          continue;
        }

        retry = 0;
        if (needsReconnectResume) {
          needsReconnectResume = false;
          session.handleTransportConnected();
        }

        const feed = createRemoteStreamPacketSplitter(
          (packet) => {
            if (!alive()) return;
            session.handlePacket(packet);
          },
          options.maxPacketBytes !== undefined ? { maxPacketBytes: options.maxPacketBytes } : undefined,
        );

        const reader = response.body.getReader();
        const onAbort = (): void => {
          void reader.cancel().catch(() => undefined);
        };
        controller.signal.addEventListener("abort", onAbort, { once: true });
        if (controller.signal.aborted) onAbort();
        try {
          for (;;) {
            if (!alive()) {
              await reader.cancel().catch(() => undefined);
              return;
            }
            const next = await reader.read();
            if (!alive()) {
              await reader.cancel().catch(() => undefined);
              return;
            }
            if (next.done) break;
            try {
              feed(new Uint8Array(next.value.buffer, next.value.byteOffset, next.value.byteLength));
            } catch {
              await reader.cancel().catch(() => undefined);
              break;
            }
          }
        } finally {
          controller.signal.removeEventListener("abort", onAbort);
          try {
            reader.releaseLock();
          } catch {
            /* Reader lock already released. */
          }
        }
      } catch {
        if (!alive()) return;
      }

      if (!alive()) return;
      needsReconnectResume = true;
      session.handleTransportDisconnected();
      retry += 1;
      await pause(Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(4, retry)), controller.signal);
    }
  };

  const ensureRunning = (): void => {
    if (disposed || currentTabId === null || listeners.size === 0) return;
    if (activeController !== null) return;
    const controller = new AbortController();
    activeController = controller;
    void runLoop(currentTabId, controller);
  };

  return {
    subscribe(listener) {
      if (disposed) return () => {};
      listeners.add(listener);
      ensureRunning();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stopStream(false);
        }
      };
    },

    getCurrent() {
      return currentPacket;
    },

    getSession() {
      return session;
    },

    setActiveTab(tabId) {
      if (disposed || tabId === currentTabId) return;
      currentTabId = tabId;
      stopStream(true);
      if (tabId === null) {
        session.unsubscribeTarget();
      } else {
        session.subscribeTarget({ channel: "browser", targetId: tabId });
        ensureRunning();
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      currentTabId = null;
      stopStream(true);
      unsubscribeSession();
      session.dispose();
      listeners.clear();
    },
  };
}
