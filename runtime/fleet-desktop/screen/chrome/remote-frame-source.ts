/**
 * Renderer-side `RemoteFrameSource` consuming main's app-scheme binary frame stream
 * (`fleet-desktop://app/chrome-frames/<connectionId>/<surfaceId>?tabId=<tabId>&ticket=<ticket>`).
 *
 * Pure DOM/Fetch renderer code (Contract R4): imports ONLY `@fleet-console/protocol/desktop/browser-remote`,
 * `../../bridge/chrome.js`, and `./remote-input.js`. Never knows the remote server's origin/host/port.
 * Requests a fresh single-use ticket via `openRemoteFrames` (`chrome.openRemoteFrames`) before every open.
 */

import {
  REMOTE_FRAME_STREAM_CONTENT_TYPE,
  createRemoteBrowserFrameDecoder,
  type RemoteBrowserDecodedFrame,
} from "@fleet-console/protocol/desktop/browser-remote";

import type { ChromeRemoteFrameTicket, ChromeSurfaceRef } from "../../bridge/chrome.js";
import type { RemoteFramePacket, RemoteFrameSource } from "./remote-input.js";

export const CHROME_FRAME_STREAM_PATH_PREFIX = "/chrome-frames/";
const DEFAULT_MAX_FRAME_BYTES = 4 * 1024 * 1024;
const RETRY_BASE_MS = 250;
const RETRY_MAX_MS = 4_000;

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
  /** Optional base URL prepended to the path (defaults to `""` for same-origin `fleet-desktop://app`). */
  readonly baseUrl?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly createObjectUrl?: (blob: Blob) => string;
  readonly revokeObjectUrl?: (url: string) => void;
  readonly maxFrameBytes?: number;
  readonly setTimeout?: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimeout?: (timer: unknown) => void;
}

export interface AppSchemeRemoteFrameSource extends RemoteFrameSource {
  readonly getCurrent: () => RemoteFramePacket | null;
  /** Switch streaming to the currently active remote tab (`null` pauses and clears the frame). */
  setActiveTab(tabId: string | null): void;
  /** Abort any in-flight stream and revoke the active `blob:` object URL. */
  dispose(): void;
}

export function createAppSchemeRemoteFrameSource(
  options: AppSchemeRemoteFrameSourceOptions,
): AppSchemeRemoteFrameSource {
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const createUrl = options.createObjectUrl ?? ((blob: Blob) => URL.createObjectURL(blob));
  const revokeUrl = options.revokeObjectUrl ?? ((url: string) => URL.revokeObjectURL(url));
  const maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
  const schedule = options.setTimeout ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const cancel = options.clearTimeout ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const baseUrl = (options.baseUrl ?? "").replace(/\/+$/u, "");

  const listeners = new Set<(frame: RemoteFramePacket | null) => void>();
  let currentTabId: string | null = null;
  let currentPacket: RemoteFramePacket | null = null;
  let currentObjectUrl: string | null = null;
  let activeController: AbortController | null = null;
  let retryTimer: unknown = null;
  let disposed = false;

  const clearRetryTimer = (): void => {
    if (retryTimer !== null) {
      cancel(retryTimer);
      retryTimer = null;
    }
  };

  const emit = (next: RemoteFramePacket | null): void => {
    currentPacket = next;
    for (const listener of [...listeners]) {
      listener(next);
    }
  };

  const revokeCurrentUrl = (): void => {
    if (currentObjectUrl !== null) {
      const stale = currentObjectUrl;
      currentObjectUrl = null;
      try {
        revokeUrl(stale);
      } catch {
        /* Object URL already revoked. */
      }
    }
  };

  const stopStream = (clearPacket: boolean): void => {
    clearRetryTimer();
    const prev = activeController;
    activeController = null;
    prev?.abort();
    if (clearPacket) {
      revokeCurrentUrl();
      if (currentPacket !== null) emit(null);
    }
  };

  const pause = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const handle = schedule(() => {
        if (retryTimer === handle) retryTimer = null;
        resolve();
      }, ms);
      retryTimer = handle;
      signal.addEventListener(
        "abort",
        () => {
          clearRetryTimer();
          resolve();
        },
        { once: true },
      );
    });

  const publishDecoded = (tabId: string, decoded: RemoteBrowserDecodedFrame): void => {
    const copy = new Uint8Array(decoded.jpeg.byteLength);
    copy.set(decoded.jpeg);
    const nextUrl = createUrl(new Blob([copy], { type: "image/jpeg" }));
    const prevUrl = currentObjectUrl;
    currentObjectUrl = nextUrl;
    emit({
      tabId,
      src: nextUrl,
      meta: decoded.cssWidth > 0 && decoded.cssHeight > 0
        ? { cssWidth: decoded.cssWidth, cssHeight: decoded.cssHeight }
        : null,
    });
    if (prevUrl !== null && prevUrl !== nextUrl) {
      try {
        revokeUrl(prevUrl);
      } catch {
        /* Ignore already-revoked object URLs. */
      }
    }
  };

  const runLoop = async (tabId: string, controller: AbortController): Promise<void> => {
    const alive = (): boolean => !disposed && activeController === controller && !controller.signal.aborted;
    let lastSeq = 0;
    let retry = 0;

    while (alive()) {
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
        if (!response.ok || !response.body || !contentType.startsWith(REMOTE_FRAME_STREAM_CONTENT_TYPE)) {
          if (response.status === 400 || response.status === 403 || response.status === 404) {
            return;
          }
          retry += 1;
          await pause(Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(4, retry)), controller.signal);
          continue;
        }

        retry = 0;
        let newestInChunk: RemoteBrowserDecodedFrame | null = null;
        const feed = createRemoteBrowserFrameDecoder((frame) => {
          if (!Number.isFinite(frame.seq) || frame.seq <= lastSeq) return;
          lastSeq = frame.seq;
          newestInChunk = frame;
        }, maxFrameBytes);

        const reader = response.body.getReader();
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
            newestInChunk = null;
            try {
              feed(new Uint8Array(next.value.buffer, next.value.byteOffset, next.value.byteLength));
            } catch {
              break;
            }
            if (newestInChunk !== null) {
              publishDecoded(tabId, newestInChunk);
            }
          }
        } finally {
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

    setActiveTab(tabId) {
      if (disposed || tabId === currentTabId) return;
      currentTabId = tabId;
      stopStream(true);
      ensureRunning();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      currentTabId = null;
      stopStream(true);
      listeners.clear();
    },
  };
}
