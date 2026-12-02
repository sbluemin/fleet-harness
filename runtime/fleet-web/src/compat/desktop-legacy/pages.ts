import type { PageSlot, PageSurface, SlotValue } from "@fleet-console/screen/slots";

import { createSlotValue } from "../../web-connection.js";

export const DESKTOP_BROWSER_SURFACE_CAPABILITY = "browser-surface-spaces";
export const DESKTOP_BROWSER_VIEWER_CAPABILITY = "browser-viewer-shell";
export const DESKTOP_BROWSER_REMOTE_CONTROL_CAPABILITY = "browser-remote-control";

const BROWSER_GLOBAL_ID = "global";
const BROWSER_GLOBAL_STATE_PATH = "/api/v1/browser/objectives/global/state";
const BROWSER_GLOBAL_SURFACE_PATH = "/api/v1/browser/objectives/global/surface";
const BROWSER_AVAILABILITY_PATH = "/api/v1/browser";
const BROWSER_SHORTCUTS_PATH = "/api/v1/browser/shortcuts";
const DESKTOP_WINDOW_COMMAND_PATH = "/api/v1/desktop/window/command";
const DEFAULT_SHORTCUTS_DEBOUNCE_MS = 200;

export interface LegacyBrowserSurface {
  readonly id: string;
  readonly mode: "pane" | "window";
}

export interface CreateDesktopLegacyPageSlotOptions {
  readonly connectionId: string;
  readonly isLoopback: boolean;
  readonly fetch: typeof globalThis.fetch;
  readonly document: Document | null;
  readonly getCapabilities: () => readonly string[];
  readonly hasCapabilitiesSnapshot: () => boolean;
  readonly onPaneStateChange: (paneOpen: boolean) => void;
  readonly shortcutsDebounceMs?: number;
  readonly autoFetch?: boolean;
}

export interface DesktopLegacyPageSlotHandle {
  readonly slot: PageSlot;
  /** 공유 `/api/v1/objectives/events` 스트림에서 받은 `browser:state` 이벤트 처리. */
  handleBrowserStateEvent(rawData: string): void;
  /** 공유 `/api/v1/objectives/events` 스트림에서 받은 `browser:attach` 이벤트 처리. */
  handleBrowserAttachEvent(rawData: string): void;
  /** 공유 `/api/v1/objectives/events` 스트림에서 받은 `browser:availability` 이벤트 처리(원격 뷰어용). */
  handleBrowserAvailabilityEvent(rawData: string): void;
  /** 셸 능력이 갱신되었을 때 원격 투영 재계산. */
  refreshCapabilities(): void;
  /** 원격 연결이 `open`이 된 뒤 초기 조회가 아직 성공하지 않았으면 1회 재시도한다. */
  retryInitialFetchIfNeeded(): void;
  dispose(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseLegacySurface(value: unknown): LegacyBrowserSurface | null {
  if (!isRecord(value)) return null;
  const { id, mode } = value;
  if (typeof id !== "string" || id.length === 0) return null;
  if (mode !== "pane" && mode !== "window") return null;
  return { id, mode };
}

function sameLegacySurface(left: LegacyBrowserSurface | null, right: LegacyBrowserSurface | null): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return left.id === right.id && left.mode === right.mode;
}

function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> | null {
  if (base64.length === 0) return null;
  try {
    if (typeof globalThis.atob === "function") {
      const binary = globalThis.atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    }
    if (typeof Buffer !== "undefined") {
      const buf = Buffer.from(base64, "base64");
      const bytes = new Uint8Array(buf.length);
      bytes.set(buf);
      return bytes;
    }
    return null;
  } catch {
    return null;
  }
}

export function hasRemoteBrowserViewerCapability(capabilities: readonly string[]): boolean {
  return capabilities.includes(DESKTOP_BROWSER_VIEWER_CAPABILITY)
    || capabilities.includes(DESKTOP_BROWSER_REMOTE_CONTROL_CAPABILITY);
}

/**
 * 옛 Desktop 셸(`desktop-v0.33.0`~`v0.49.2`)용 `PageSlot` 호환 구현(계약 6.4·9절).
 *
 * - 홈 셸의 `pane`과 `window` 모두 `presentation: "detached"`로 투영해 이중 폭 축소를 막는다.
 * - `attach()`가 돌려주는 `detach`는 반드시 no-op이다(규칙 5 호스트 접기가 방금 연 칸을 닫지 않게).
 * - 원격 셸의 `toggle-browser-viewer`는 멱등이 아니므로 `attach()` 전에 `GET /api/v1/browser`의 `viewerOpen === false`를 확인한다.
 * - 별도 `EventSource`를 열지 않고 공유 `/api/v1/objectives/events` 스트림의 이벤트를 탭해 받는다.
 */
export function createDesktopLegacyPageSlot(
  options: CreateDesktopLegacyPageSlotOptions,
): DesktopLegacyPageSlotHandle {
  const {
    connectionId,
    isLoopback,
    fetch: fetchImpl,
    document: doc,
    getCapabilities,
    hasCapabilitiesSnapshot,
    onPaneStateChange,
  } = options;
  const shortcutsDebounceMs = options.shortcutsDebounceMs ?? DEFAULT_SHORTCUTS_DEBOUNCE_MS;

  const defaultSurface: PageSurface = { connectionId, surfaceId: BROWSER_GLOBAL_ID };
  const presentation = createSlotValue<"attached" | "detached" | "none">("none");
  const nonePresentation: SlotValue<"attached" | "detached" | "none"> = createSlotValue("none");
  const viewport = createSlotValue<{ readonly width: number; readonly height: number } | null>(null);

  const hostRequestListeners = new Set<
    (request: { readonly surface: PageSurface; readonly action: "show" | "hide" }) => void
  >();
  const attachmentListeners = new Set<
    (attachment: { readonly surface: PageSurface; readonly kind: "screenshot" | "annotation"; readonly image: Blob }) => boolean
  >();

  let disposed = false;
  let rawSurface: LegacyBrowserSurface | null = null;
  let remoteViewerOpen = false;
  let receivedStreamState = false;
  let initialFetchSucceeded = false;
  let paneMarked = false;

  const abortController = new AbortController();

  // 단축키 동기화 상태(디바운스 + 중복 억제 + 포그라운드 복귀 재시도)
  let pendingShortcuts: readonly string[] | null = null;
  let shortcutsTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSentShortcutsKey = "";
  let lastShortcutsOk = false;

  function isTargetSurface(surface: PageSurface): boolean {
    return surface.connectionId === connectionId && surface.surfaceId === BROWSER_GLOBAL_ID;
  }

  function syncDomPaneMarker(paneOpen: boolean): void {
    if (paneMarked === paneOpen) return;
    paneMarked = paneOpen;
    if (doc?.documentElement) {
      if (paneOpen) doc.documentElement.setAttribute("data-browser-pane", "true");
      else doc.documentElement.removeAttribute("data-browser-pane");
    }
    onPaneStateChange(paneOpen);
  }

  function emitHostHide(): void {
    if (disposed) return;
    for (const listener of [...hostRequestListeners]) {
      listener({ surface: defaultSurface, action: "hide" });
    }
  }

  function scheduleHostHide(): void {
    queueMicrotask(() => {
      emitHostHide();
    });
  }

  function applyHomeSurface(next: LegacyBrowserSurface | null, fromExternalStream: boolean): void {
    if (disposed) return;
    const previous = rawSurface;
    if (sameLegacySurface(previous, next)) return;
    rawSurface = next;
    syncDomPaneMarker(next?.mode === "pane");
    presentation.set(next === null ? "none" : "detached");
    if (fromExternalStream && previous !== null && next === null) {
      emitHostHide();
    }
  }

  function syncRemotePresentation(): void {
    if (disposed || isLoopback) return;
    const capable = hasRemoteBrowserViewerCapability(getCapabilities());
    presentation.set(capable && remoteViewerOpen ? "detached" : "none");
  }

  function canOpenHomeSurface(): boolean {
    if (!hasCapabilitiesSnapshot()) return true;
    return getCapabilities().includes(DESKTOP_BROWSER_SURFACE_CAPABILITY);
  }

  async function postSurfaceAction(
    action: "open" | "close" | "focus" | "mode",
    id?: string,
    mode?: "pane" | "window",
  ): Promise<boolean> {
    if (disposed) return false;
    try {
      const response = await fetchImpl(BROWSER_GLOBAL_SURFACE_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id, mode }),
        signal: abortController.signal,
      });
      if (!response.ok || disposed) return false;
      const body: unknown = await response.json();
      if (isRecord(body) && "surface" in body) {
        const parsed = parseLegacySurface(body.surface);
        applyHomeSurface(parsed, false);
        return parsed !== null;
      }
      return false;
    } catch {
      // 옛 셸 통신 실패는 조용히 무시하고 다음 SSE/사용자 동작으로 복구한다.
      return false;
    }
  }

  async function postWindowCommand(payload: Readonly<Record<string, string>>): Promise<boolean> {
    if (disposed) return false;
    try {
      const response = await fetchImpl(DESKTOP_WINDOW_COMMAND_PATH, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: abortController.signal,
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  async function queryRemoteViewerOpen(): Promise<boolean | null> {
    if (disposed) return null;
    try {
      const response = await fetchImpl(BROWSER_AVAILABILITY_PATH, {
        method: "GET",
        signal: abortController.signal,
      });
      if (!response.ok || disposed) return null;
      const body: unknown = await response.json();
      if (!isRecord(body)) return null;
      initialFetchSucceeded = true;
      const open = body.viewerOpen === true;
      remoteViewerOpen = open;
      syncRemotePresentation();
      return open;
    } catch {
      return null;
    }
  }

  async function sendShortcutsNow(shortcuts: readonly string[]): Promise<void> {
    if (disposed) return;
    const key = JSON.stringify(shortcuts);
    if (key === lastSentShortcutsKey && lastShortcutsOk) return;
    lastSentShortcutsKey = key;
    try {
      const response = await fetchImpl(BROWSER_SHORTCUTS_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shortcuts }),
        signal: abortController.signal,
      });
      lastShortcutsOk = response.ok;
    } catch {
      lastShortcutsOk = false;
    }
  }

  const onVisibilityChange = (): void => {
    if (disposed || doc?.visibilityState !== "visible") return;
    if (lastShortcutsOk || lastSentShortcutsKey === "") return;
    try {
      const parsed: unknown = JSON.parse(lastSentShortcutsKey);
      if (Array.isArray(parsed) && parsed.every((item): item is string => typeof item === "string")) {
        lastSentShortcutsKey = "";
        void sendShortcutsNow(parsed);
      }
    } catch {
      // ignore malformed cached key
    }
  };

  doc?.addEventListener?.("visibilitychange", onVisibilityChange);

  function fetchInitialState(): void {
    if (disposed) return;
    if (isLoopback) {
      void fetchImpl(BROWSER_GLOBAL_STATE_PATH, {
        method: "GET",
        signal: abortController.signal,
      })
        .then(async (response) => {
          if (!response.ok || disposed || receivedStreamState) return;
          initialFetchSucceeded = true;
          const body: unknown = await response.json();
          if (isRecord(body) && !receivedStreamState) {
            applyHomeSurface(parseLegacySurface(body.surface), false);
          }
        })
        .catch(() => undefined);
    } else {
      void queryRemoteViewerOpen();
    }
  }

  // 초기 상태 1회 조회(core가 GET /api/v1/browser/objectives/global/state 유지 확인)
  if (options.autoFetch !== false) {
    fetchInitialState();
  }

  const slot: PageSlot = {
    attach(surface: PageSurface, _host: HTMLElement): () => void {
      if (disposed || !isTargetSurface(surface)) return () => undefined;
      if (isLoopback) {
        if (rawSurface === null) {
          if (!canOpenHomeSurface()) {
            scheduleHostHide();
            return () => undefined;
          }
          void postSurfaceAction("open", undefined, "pane").then((opened) => {
            if (!opened && !disposed && rawSurface === null) {
              emitHostHide();
            }
          });
        } else if (rawSurface.mode === "window") {
          void postSurfaceAction("mode", rawSurface.id, "pane");
        }
        // 이미 pane이면 추가 요청 없음. 반환 detach는 반드시 no-op(규칙 5 호스트 접기 보호).
        return () => undefined;
      }

      // 원격 Desktop: toggle-browser-viewer는 비멱등 토글이므로 viewerOpen === false일 때만 보낸다.
      if (!hasRemoteBrowserViewerCapability(getCapabilities())) {
        scheduleHostHide();
        return () => undefined;
      }
      void queryRemoteViewerOpen().then((open) => {
        if (disposed) return;
        if (open === null) {
          emitHostHide();
          return;
        }
        if (open === true) return;
        void postWindowCommand({ command: "toggle-browser-viewer" }).then((ok) => {
          if (disposed) return;
          if (ok) {
            remoteViewerOpen = true;
            syncRemotePresentation();
          } else {
            emitHostHide();
          }
        });
      });
      return () => undefined;
    },

    viewport,

    selectSpace(surface: PageSurface, spaceId: string): void {
      if (disposed || !isTargetSurface(surface)) return;
      const trimmed = spaceId.trim();
      if (trimmed.length === 0) return;
      void postWindowCommand({ command: "select-browser-space", spaceId: trimmed });
    },

    presentation(surface: PageSurface): SlotValue<"attached" | "detached" | "none"> {
      return isTargetSurface(surface) ? presentation : nonePresentation;
    },

    closeWindow(surface: PageSurface): void {
      if (disposed || !isTargetSurface(surface) || presentation.get() !== "detached") return;
      if (isLoopback) {
        if (rawSurface === null) return;
        void postSurfaceAction("close", rawSurface.id);
        return;
      }

      // 원격 Desktop: 비멱등 `toggle-browser-viewer`이므로 실제로 열려 있을 때(`viewerOpen === true`)만 닫는다.
      if (!hasRemoteBrowserViewerCapability(getCapabilities())) return;
      void queryRemoteViewerOpen().then((open) => {
        if (disposed || open !== true) return;
        void postWindowCommand({ command: "toggle-browser-viewer" }).then((ok) => {
          if (ok && !disposed) {
            remoteViewerOpen = false;
            syncRemotePresentation();
          }
        });
      });
    },

    focusWindow(surface: PageSurface): void {
      if (disposed || !isTargetSurface(surface)) return;
      if (isLoopback) {
        // 옛 `pane`은 이미 같은 창에 떠 있는 칸이므로 "앞으로 가져오기"는 no-op(열린 칸을 닫지 않는다).
        if (rawSurface === null || rawSurface.mode !== "window") return;
        void postSurfaceAction("focus", rawSurface.id);
        return;
      }
      // 원격 옛 Desktop은 비멱등 `toggle-browser-viewer`만 있으므로 `focusWindow`는 no-op(열린 뷰어를 닫지 않는다).
    },

    onHostRequest(
      listener: (request: { readonly surface: PageSurface; readonly action: "show" | "hide" }) => void,
    ): () => void {
      hostRequestListeners.add(listener);
      return () => {
        hostRequestListeners.delete(listener);
      };
    },

    onAttachment(
      listener: (attachment: {
        readonly surface: PageSurface;
        readonly kind: "screenshot" | "annotation";
        readonly image: Blob;
      }) => boolean,
    ): () => void {
      attachmentListeners.add(listener);
      return () => {
        attachmentListeners.delete(listener);
      };
    },

    setForwardedShortcuts(chords: readonly string[]): void {
      if (disposed) return;
      const deduped = [...new Set(chords)];
      pendingShortcuts = deduped;
      if (shortcutsTimer !== null) {
        clearTimeout(shortcutsTimer);
        shortcutsTimer = null;
      }
      if (shortcutsDebounceMs <= 0) {
        const next = pendingShortcuts;
        pendingShortcuts = null;
        void sendShortcutsNow(next);
        return;
      }
      shortcutsTimer = setTimeout(() => {
        shortcutsTimer = null;
        if (disposed || pendingShortcuts === null) return;
        const next = pendingShortcuts;
        pendingShortcuts = null;
        void sendShortcutsNow(next);
      }, shortcutsDebounceMs);
    },
  };

  return {
    slot,

    handleBrowserStateEvent(rawData: string): void {
      if (disposed || !isLoopback) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawData);
      } catch {
        return;
      }
      if (!isRecord(parsed) || parsed.browserId !== BROWSER_GLOBAL_ID) return;
      receivedStreamState = true;
      applyHomeSurface(parseLegacySurface(parsed.surface), true);
    },

    handleBrowserAttachEvent(rawData: string): void {
      if (disposed) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawData);
      } catch {
        return;
      }
      if (!isRecord(parsed)) return;
      const kind = parsed.kind === "annotation" ? "annotation" : parsed.kind === "screenshot" ? "screenshot" : null;
      if (kind === null || parsed.mime !== "image/png" || typeof parsed.data !== "string") return;
      const bytes = decodeBase64ToBytes(parsed.data);
      if (bytes === null) return;
      const image = new Blob([bytes], { type: "image/png" });
      for (const listener of [...attachmentListeners]) {
        if (listener({ surface: defaultSurface, kind, image })) break;
      }
    },

    handleBrowserAvailabilityEvent(rawData: string): void {
      if (disposed || isLoopback) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawData);
      } catch {
        return;
      }
      if (!isRecord(parsed) || typeof parsed.viewerOpen !== "boolean") return;
      remoteViewerOpen = parsed.viewerOpen;
      syncRemotePresentation();
    },

    refreshCapabilities(): void {
      syncRemotePresentation();
    },

    retryInitialFetchIfNeeded(): void {
      if (disposed || initialFetchSucceeded || receivedStreamState) return;
      fetchInitialState();
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      abortController.abort();
      if (shortcutsTimer !== null) {
        clearTimeout(shortcutsTimer);
        shortcutsTimer = null;
      }
      doc?.removeEventListener?.("visibilitychange", onVisibilityChange);
      syncDomPaneMarker(false);
      hostRequestListeners.clear();
      attachmentListeners.clear();
    },
  };
}
