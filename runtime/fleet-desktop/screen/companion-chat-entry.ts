/**
 * Desktop Companion chat window (`fleet-desktop://app/companion-chat.html`) least-privilege
 * bridge adapter, direct home-relay connection slot, and mount lifecycle.
 *
 * Security & privilege boundaries:
 * - Uses ONLY `bootstrap.homeConnectionId` over same-origin `/s/<homeConnectionId>/api/v1/...`
 *   in `DESKTOP_SCREEN_PARTITION` (`persist:fleet-desktop-screen`), including existing SSE
 *   `/api/v1/objectives/events`.
 * - Requires ZERO `connections.*` or `shell.*` IPC calls and writes NO persistent device/global settings.
 * - Preload resolver NEVER falls back to an in-memory fake when `window.fleetDesktop` exists.
 * - Recovers initial selection from `bootstrap` even if the first target event fired before mount.
 */

import {
  createConnection,
  createSocketOpenError,
  createTransportError,
  type ConnectionTransport,
  type CreateConnectionOptions,
  type ManagedConnection,
  type TransportEventStream,
} from "@fleet-console/screen/connection";
import {
  mountCompanionChat as defaultMountCompanionChat,
  type CompanionChatAnchor,
  type CompanionChatHandle,
  type CompanionChatOptions,
  type CompanionChatTarget,
  type CompanionChatTheme,
} from "@fleet-console/screen/companion-chat";
import type {
  ConnectionSlot,
  DeviceStorage,
  FontSlot,
  PopupLayerSlot,
  ScreenSlots,
  ServerConnection,
  ShellSlot,
} from "@fleet-console/screen/slots";

import { isValidConnectionId } from "../bridge/connections.js";
import { bridgeRejectionError } from "../bridge/index.js";
import { createSlotValue } from "./slots/slot-value.js";

export type CompanionChatPlatform = "darwin" | "win32" | "unknown";

export interface CompanionChatBootstrapData {
  readonly schemaVersion: 1;
  readonly document: "companion-chat";
  readonly platform: CompanionChatPlatform;
  readonly locale: string;
  readonly theme: CompanionChatTheme;
  readonly enabled: boolean;
  readonly mainWindowVisible: boolean;
  readonly homeConnectionId: string | null;
  readonly open: boolean;
  readonly commodoreId: string | null;
  readonly anchor: CompanionChatAnchor | null;
  readonly displayLabel: string | null;
}

export interface CompanionChatTargetChangedEvent {
  readonly open: boolean;
  readonly commodoreId: string | null;
  readonly connectionId?: string | null;
  readonly anchor?: CompanionChatAnchor | null;
  readonly displayLabel?: string | null;
}

export interface CompanionChatBridgeClient {
  readonly bootstrap: CompanionChatBootstrapData;
  readonly companion: {
    closeChat(): Promise<{ readonly ok: true }>;
    readonly openMainWindow?: (args?: { readonly commodoreId?: string | null; readonly objectiveId?: string | null }) => Promise<{ readonly ok: true }>;
    readonly openExternal?: (args: { readonly url: string }) => Promise<unknown>;
    readonly selectCommodore?: (args: { readonly commodoreId: string; readonly displayLabel?: string | null }) => Promise<unknown>;
  };
  readonly on: {
    companionChatTargetChanged(listener: (payload: CompanionChatTargetChangedEvent) => void): () => void;
    companionThemeChanged(listener: (payload: { readonly theme: CompanionChatTheme }) => void): () => void;
    companionLocaleChanged(listener: (payload: { readonly locale: string }) => void): () => void;
  };
}

export type CompanionChatBridgeApi = CompanionChatBridgeClient;

export interface ResolvedCompanionChatBridge {
  readonly mode: "preload" | "memory-fallback";
  readonly bridge: CompanionChatBridgeClient;
  readonly missingMethods: readonly string[];
  readonly missingTopics: readonly string[];
}

export const COMPANION_CHAT_REQUIRED_METHODS = ["companion.closeChat"] as const;
export const COMPANION_CHAT_REQUIRED_TOPICS = [
  "on.companionChatTargetChanged",
  "on.companionThemeChanged",
  "on.companionLocaleChanged",
] as const;

const RELAY_ERROR_HEADER = "X-Fleet-Relay-Error";
const CONTRACT_PATH_PREFIX = "/api/v1/";
const COMMODORE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function assertContractPath(path: string): void {
  if (!path.startsWith(CONTRACT_PATH_PREFIX) || path.includes("..") || path.includes("\\")) {
    throw new Error(`Invalid contract path for companion home relay: ${path}`);
  }
}

function buildHomeRelayUrl(homeConnectionId: string, contractPath: string): string {
  assertContractPath(contractPath);
  if (!isValidConnectionId(homeConnectionId)) {
    throw new Error(`Invalid homeConnectionId for companion relay: ${homeConnectionId}`);
  }
  return `/s/${encodeURIComponent(homeConnectionId)}${contractPath}`;
}

function parseRelayErrorHeader(response: Response): string | null {
  const raw = response.headers.get(RELAY_ERROR_HEADER);
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeAnchor(raw: unknown): CompanionChatAnchor | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.x !== "number" || !Number.isFinite(record.x)) return null;
  if (typeof record.y !== "number" || !Number.isFinite(record.y)) return null;
  const width = typeof record.width === "number" && Number.isFinite(record.width) ? record.width : undefined;
  const height = typeof record.height === "number" && Number.isFinite(record.height) ? record.height : undefined;
  return {
    x: record.x,
    y: record.y,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}

function normalizeBootstrap(raw: unknown): CompanionChatBootstrapData {
  const rec = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const platform: CompanionChatPlatform =
    rec.platform === "darwin" || rec.platform === "win32"
      ? rec.platform
      : "unknown";
  const locale = typeof rec.locale === "string" && rec.locale.trim().length > 0 ? rec.locale : "en";
  const theme: CompanionChatTheme = rec.theme === "light" ? "light" : "dark";
  const homeConnectionId = isValidConnectionId(rec.homeConnectionId) ? rec.homeConnectionId : null;
  const commodoreId = typeof rec.commodoreId === "string" && COMMODORE_UUID_RE.test(rec.commodoreId.trim())
    ? rec.commodoreId.trim()
    : null;
  const displayLabel = typeof rec.displayLabel === "string" && rec.displayLabel.trim().length > 0
    ? rec.displayLabel.trim()
    : null;
  return {
    schemaVersion: 1,
    document: "companion-chat",
    platform,
    locale,
    theme,
    enabled: rec.enabled === true,
    mainWindowVisible: rec.mainWindowVisible === true,
    homeConnectionId,
    open: rec.open === true,
    commodoreId,
    anchor: normalizeAnchor(rec.anchor),
    displayLabel,
  };
}

function normalizeTargetPayload(raw: unknown): CompanionChatTargetChangedEvent {
  const rec = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const commodoreId = typeof rec.commodoreId === "string" && COMMODORE_UUID_RE.test(rec.commodoreId.trim())
    ? rec.commodoreId.trim()
    : null;
  const connectionId = isValidConnectionId(rec.connectionId) ? rec.connectionId : null;
  const displayLabel = typeof rec.displayLabel === "string" && rec.displayLabel.trim().length > 0
    ? rec.displayLabel.trim()
    : null;
  return {
    open: rec.open === true && commodoreId !== null,
    commodoreId,
    connectionId,
    anchor: normalizeAnchor(rec.anchor),
    displayLabel,
  };
}

export interface MemoryCompanionChatBridge {
  readonly bridge: CompanionChatBridgeClient;
  readonly closeCalls: number;
  readonly openMainWindowCalls: ReadonlyArray<{ readonly commodoreId?: string | null }>;
  readonly openExternalCalls: ReadonlyArray<{ readonly url: string }>;
  readonly selectCommodoreCalls: ReadonlyArray<{ readonly commodoreId: string; readonly displayLabel?: string | null }>;
  emitTargetChanged(payload: CompanionChatTargetChangedEvent): void;
  emitThemeChanged(theme: CompanionChatTheme): void;
  emitLocaleChanged(locale: string): void;
}

export function createMemoryCompanionChatBridge(
  overrides: Partial<CompanionChatBootstrapData> = {},
  options: {
    readonly includeOpenMainWindow?: boolean;
    readonly includeOpenExternal?: boolean;
    readonly includeSelectCommodore?: boolean;
  } = {},
): MemoryCompanionChatBridge {
  const bootstrap: CompanionChatBootstrapData = {
    schemaVersion: 1,
    document: "companion-chat",
    platform: overrides.platform ?? "darwin",
    locale: overrides.locale ?? "en",
    theme: overrides.theme ?? "dark",
    enabled: overrides.enabled ?? true,
    mainWindowVisible: overrides.mainWindowVisible ?? false,
    homeConnectionId: overrides.homeConnectionId !== undefined ? overrides.homeConnectionId : "home",
    open: overrides.open ?? false,
    commodoreId: overrides.commodoreId ?? null,
    anchor: overrides.anchor ?? null,
    displayLabel: overrides.displayLabel ?? null,
  };

  let closeCalls = 0;
  const openMainWindowCalls: Array<{ readonly commodoreId?: string | null }> = [];
  const openExternalCalls: Array<{ readonly url: string }> = [];
  const selectCommodoreCalls: Array<{ readonly commodoreId: string; readonly displayLabel?: string | null }> = [];
  const targetListeners = new Set<(payload: CompanionChatTargetChangedEvent) => void>();
  const themeListeners = new Set<(payload: { readonly theme: CompanionChatTheme }) => void>();
  const localeListeners = new Set<(payload: { readonly locale: string }) => void>();

  const companion: CompanionChatBridgeClient["companion"] = {
    async closeChat() {
      closeCalls += 1;
      return { ok: true };
    },
    ...(options.includeOpenMainWindow !== false
      ? {
          async openMainWindow(args?: { readonly commodoreId?: string | null }) {
            openMainWindowCalls.push(args ?? {});
            return { ok: true };
          },
        }
      : {}),
    ...(options.includeOpenExternal !== false
      ? {
          async openExternal(args: { readonly url: string }) {
            openExternalCalls.push(args);
            return { ok: true };
          },
        }
      : {}),
    ...(options.includeSelectCommodore !== false
      ? {
          async selectCommodore(args: { readonly commodoreId: string; readonly displayLabel?: string | null }) {
            selectCommodoreCalls.push(args);
            return { ok: true };
          },
        }
      : {}),
  };

  const bridge: CompanionChatBridgeClient = {
    bootstrap,
    companion,
    on: {
      companionChatTargetChanged(listener) {
        targetListeners.add(listener);
        return () => { targetListeners.delete(listener); };
      },
      companionThemeChanged(listener) {
        themeListeners.add(listener);
        return () => { themeListeners.delete(listener); };
      },
      companionLocaleChanged(listener) {
        localeListeners.add(listener);
        return () => { localeListeners.delete(listener); };
      },
    },
  };

  return {
    bridge,
    get closeCalls() {
      return closeCalls;
    },
    openMainWindowCalls,
    openExternalCalls,
    selectCommodoreCalls,
    emitTargetChanged(payload) {
      for (const listener of [...targetListeners]) listener(payload);
    },
    emitThemeChanged(theme) {
      for (const listener of [...themeListeners]) listener({ theme });
    },
    emitLocaleChanged(locale) {
      for (const listener of [...localeListeners]) listener({ locale });
    },
  };
}

/**
 * Resolves `window.fleetDesktop` for `companion-chat.html`.
 * When `window.fleetDesktop` exists (real Electron preload), missing methods/topics NEVER
 * silently fall back to an in-memory fake.
 */
export function resolveCompanionChatBridge(
  hostWindow?: { readonly fleetDesktop?: unknown },
): ResolvedCompanionChatBridge {
  const target = hostWindow ?? (typeof window !== "undefined" ? (window as unknown as { readonly fleetDesktop?: unknown }) : {});
  const raw = target.fleetDesktop;
  if (raw === undefined || raw === null) {
    return {
      mode: "memory-fallback",
      bridge: createMemoryCompanionChatBridge().bridge,
      missingMethods: [],
      missingTopics: [],
    };
  }

  const record = (typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const bootstrap = normalizeBootstrap(record.bootstrap);
  const rawCompanion = (typeof record.companion === "object" && record.companion !== null
    ? record.companion
    : {}) as Record<string, unknown>;
  const rawOn = (typeof record.on === "object" && record.on !== null
    ? record.on
    : {}) as Record<string, unknown>;

  const missingMethods: string[] = [];
  const missingTopics: string[] = [];

  const closeChatFn = typeof rawCompanion.closeChat === "function"
    ? (rawCompanion.closeChat as () => Promise<{ readonly ok: true }>)
    : null;
  if (!closeChatFn) {
    missingMethods.push("companion.closeChat");
  }

  const openMainWindowFn = typeof rawCompanion.openMainWindow === "function"
    ? (rawCompanion.openMainWindow as (args?: { readonly commodoreId?: string | null; readonly objectiveId?: string | null }) => Promise<{ readonly ok: true }>)
    : undefined;

  const openExternalFn = typeof rawCompanion.openExternal === "function"
    ? (rawCompanion.openExternal as (args: { readonly url: string }) => Promise<unknown>)
    : undefined;

  const selectCommodoreFn = typeof rawCompanion.selectCommodore === "function"
    ? (rawCompanion.selectCommodore as (args: { readonly commodoreId: string; readonly displayLabel?: string | null }) => Promise<unknown>)
    : undefined;

  const subscribeTopic = <T,>(
    methodName: "companionChatTargetChanged" | "companionThemeChanged" | "companionLocaleChanged",
  ): ((listener: (payload: T) => void) => () => void) => {
    const fn = rawOn[methodName];
    if (typeof fn === "function") {
      return (listener) => (fn as (cb: (payload: T) => void) => () => void)(listener);
    }
    missingTopics.push(`on.${methodName}`);
    return () => () => undefined;
  };

  const bridge: CompanionChatBridgeClient = {
    bootstrap,
    companion: {
      closeChat: closeChatFn
        ? () => closeChatFn()
        : () => Promise.reject(bridgeRejectionError("unknown_action")),
      ...(openMainWindowFn ? { openMainWindow: (args) => openMainWindowFn(args) } : {}),
      ...(openExternalFn ? { openExternal: (args) => openExternalFn(args) } : {}),
      ...(selectCommodoreFn ? { selectCommodore: (args) => selectCommodoreFn(args) } : {}),
    },
    on: {
      companionChatTargetChanged: subscribeTopic<CompanionChatTargetChangedEvent>("companionChatTargetChanged"),
      companionThemeChanged: subscribeTopic<{ readonly theme: CompanionChatTheme }>("companionThemeChanged"),
      companionLocaleChanged: subscribeTopic<{ readonly locale: string }>("companionLocaleChanged"),
    },
  };

  return {
    mode: "preload",
    bridge,
    missingMethods,
    missingTopics,
  };
}

export interface CompanionHomeRelayOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly requiredMinor?: number;
  readonly reconnectBaseMs?: number;
  readonly reconnectMaxMs?: number;
  readonly timers?: CreateConnectionOptions["timers"];
  readonly targetWindow?: Pick<Window, "addEventListener" | "removeEventListener"> | null;
}

/**
 * Direct same-origin `/s/<homeConnectionId>/api/v1/...` HTTP + SSE transport for the home server.
 * Performs ZERO IPC calls (`connections.*` / `shell.*` are not accessed or required).
 */
export function createCompanionHomeRelayTransport(
  homeConnectionId: string,
  options: Pick<CompanionHomeRelayOptions, "fetch" | "targetWindow"> = {},
): { readonly transport: ConnectionTransport; readonly dispose: () => void } {
  if (!isValidConnectionId(homeConnectionId)) {
    throw new Error(`Invalid homeConnectionId: ${homeConnectionId}`);
  }
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const activeAborts = new Set<() => void>();
  const activeStreams = new Set<() => void>();
  let disposed = false;

  const closedFlag = {
    get: () => false,
    set: () => undefined,
  };

  const request = async (path: string, init?: RequestInit): Promise<Response> => {
    const url = buildHomeRelayUrl(homeConnectionId, path);
    const signal = init?.signal;
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
    }
    const controller = new AbortController();
    const abortNow = (): void => {
      if (!controller.signal.aborted) {
        controller.abort(
          signal?.aborted ? signal.reason : new DOMException("The operation was aborted.", "AbortError"),
        );
      }
    };
    signal?.addEventListener("abort", abortNow, { once: true });
    activeAborts.add(abortNow);

    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...init,
        signal: controller.signal,
      });
    } catch (err) {
      if (signal?.aborted) throw signal.reason ?? err;
      if (controller.signal.aborted) throw controller.signal.reason ?? err;
      throw createTransportError("unreachable", "Companion home relay request failed");
    } finally {
      signal?.removeEventListener("abort", abortNow);
      activeAborts.delete(abortNow);
    }

    const relayErr = parseRelayErrorHeader(response);
    if (relayErr !== null) {
      if (relayErr === "pairing-needed") {
        throw createTransportError("pairing-needed", `Companion home relay: ${relayErr}`);
      }
      throw createTransportError("unreachable", `Companion home relay: ${relayErr}`);
    }
    if (response.type === "error") {
      throw createTransportError("unreachable", "Companion home relay network error");
    }
    return response;
  };

  const openEvents = (path: string): TransportEventStream => {
    const url = buildHomeRelayUrl(homeConnectionId, path);
    let closed = false;
    let opened = false;
    let openDelivered = false;
    let errored = false;
    let errorDelivered = false;

    let onopenHandler: (() => void) | null = null;
    let onerrorHandler: (() => void) | null = null;
    const listenersByEvent = new Map<string, Set<(data: string) => void>>();

    const controller = new AbortController();
    let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

    const emitOpen = (): void => {
      if (closed || opened) return;
      opened = true;
      if (onopenHandler && !openDelivered) {
        openDelivered = true;
        onopenHandler();
      }
    };

    const emitError = (): void => {
      if (closed || errored) return;
      errored = true;
      if (onerrorHandler && !errorDelivered) {
        errorDelivered = true;
        onerrorHandler();
      }
    };

    const close = (): void => {
      if (closed) return;
      closed = true;
      activeStreams.delete(close);
      listenersByEvent.clear();
      onopenHandler = null;
      onerrorHandler = null;
      const readerToCancel = activeReader;
      activeReader = null;
      if (readerToCancel) {
        void readerToCancel.cancel().catch(() => undefined);
      }
      if (!controller.signal.aborted) {
        controller.abort();
      }
    };

    activeStreams.add(close);

    void (async () => {
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      try {
        const response = await fetchImpl(url, {
          method: "GET",
          headers: { Accept: "text/event-stream" },
          signal: controller.signal,
        });
        if (closed) return;
        const relayErr = parseRelayErrorHeader(response);
        if (relayErr !== null || !response.ok || !response.body) {
          emitError();
          return;
        }
        emitOpen();

        reader = response.body.getReader();
        activeReader = reader;
        const decoder = new TextDecoder();
        let buffer = "";
        let eventName = "message";
        let dataLines: string[] = [];

        const flushFrame = (): void => {
          if (dataLines.length === 0) {
            eventName = "message";
            return;
          }
          const payload = dataLines.join("\n");
          const name = eventName || "message";
          eventName = "message";
          dataLines = [];
          if (closed) return;
          const set = listenersByEvent.get(name);
          if (!set) return;
          for (const listener of [...set]) {
            if (closed) break;
            listener(payload);
          }
        };

        for (;;) {
          const { value, done } = await reader.read();
          if (closed || controller.signal.aborted) break;
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/u);
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (line.length === 0) {
              flushFrame();
            } else if (!line.startsWith(":")) {
              const colon = line.indexOf(":");
              const field = colon === -1 ? line : line.slice(0, colon);
              const rawVal = colon === -1 ? "" : line.slice(colon + 1);
              const val = rawVal.startsWith(" ") ? rawVal.slice(1) : rawVal;
              if (field === "event") eventName = val;
              else if (field === "data") dataLines.push(val);
            }
          }
        }
        if (!closed && buffer.length === 0) {
          flushFrame();
        }
        if (!closed) {
          emitError();
        }
      } catch {
        if (!closed) {
          emitError();
        }
      } finally {
        if (activeReader === reader) activeReader = null;
        if (reader) {
          try { await reader.cancel(); } catch { /* ignore */ }
        }
      }
    })();

    return {
      get onopen() {
        return onopenHandler;
      },
      set onopen(fn) {
        onopenHandler = fn;
        if (fn && !closed && opened && !openDelivered) {
          openDelivered = true;
          fn();
        }
      },
      get onerror() {
        return onerrorHandler;
      },
      set onerror(fn) {
        onerrorHandler = fn;
        if (fn && !closed && errored && !errorDelivered) {
          errorDelivered = true;
          fn();
        }
      },
      on(event, listener) {
        if (closed) return () => undefined;
        let set = listenersByEvent.get(event);
        if (!set) {
          set = new Set();
          listenersByEvent.set(event, set);
        }
        set.add(listener);
        return () => {
          set?.delete(listener);
          if (set && set.size === 0) listenersByEvent.delete(event);
        };
      },
      close,
    };
  };

  const openSocket = (): Promise<never> =>
    Promise.reject(createSocketOpenError("unavailable", "companion_chat_sockets_disabled"));

  const mediaUrl = (path: string): string => buildHomeRelayUrl(homeConnectionId, path);

  const cancelAll = (): void => {
    for (const abortFn of [...activeAborts]) abortFn();
    activeAborts.clear();
    for (const closeStream of [...activeStreams]) closeStream();
    activeStreams.clear();
  };

  const win = options.targetWindow !== undefined
    ? options.targetWindow
    : typeof window !== "undefined" ? window : null;
  const onPageHide = (): void => { cancelAll(); };
  win?.addEventListener("pagehide", onPageHide);

  return {
    transport: {
      request,
      join: null,
      openEvents,
      openSocket,
      mediaUrl,
      closedFlag,
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      win?.removeEventListener("pagehide", onPageHide);
      cancelAll();
    },
  };
}

export function createCompanionHomeRelayConnection(
  homeConnectionId: string,
  platform: CompanionChatPlatform,
  locale: string,
  options: CompanionHomeRelayOptions = {},
): { readonly connection: ManagedConnection; readonly dispose: () => void } {
  const ko = locale.toLowerCase().startsWith("ko");
  const labelText = platform === "win32"
    ? (ko ? "Windows 자체" : "Windows native")
    : platform === "darwin"
      ? (ko ? "macOS 로컬" : "macOS local")
      : "This computer";
  const label = createSlotValue<string>(labelText);
  const detail = createSlotValue<string | null>(null);
  const mark = createSlotValue<null>(null);

  const transportHandle = createCompanionHomeRelayTransport(homeConnectionId, {
    ...(options.fetch ? { fetch: options.fetch } : {}),
    targetWindow: null,
  });

  const reconnect =
    options.reconnectBaseMs !== undefined || options.reconnectMaxMs !== undefined
      ? {
          ...(options.reconnectBaseMs !== undefined ? { baseMs: options.reconnectBaseMs } : {}),
          ...(options.reconnectMaxMs !== undefined ? { maxMs: options.reconnectMaxMs } : {}),
        }
      : undefined;

  const connection = createConnection(transportHandle.transport, {
    id: homeConnectionId,
    machineId: "home",
    kind: "home",
    label,
    detail,
    mark,
    ...(options.requiredMinor !== undefined ? { requiredMinor: options.requiredMinor } : {}),
    ...(reconnect ? { reconnect } : {}),
    ...(options.timers ? { timers: options.timers } : {}),
  });

  const win = options.targetWindow !== undefined
    ? options.targetWindow
    : typeof window !== "undefined" ? window : null;
  const onOnline = (): void => { connection.wake("online"); };
  const onPageHide = (): void => {
    connection.dispose();
    transportHandle.dispose();
  };
  win?.addEventListener("online", onOnline);
  win?.addEventListener("pagehide", onPageHide);

  return {
    connection,
    dispose() {
      win?.removeEventListener("online", onOnline);
      win?.removeEventListener("pagehide", onPageHide);
      connection.dispose();
      transportHandle.dispose();
    },
  };
}

function createVolatileDeviceStorage(): DeviceStorage {
  const map = new Map<string, string>();
  return {
    get: (key) => map.get(key) ?? null,
    set: (key, value) => {
      if (value === null) map.delete(key);
      else map.set(key, value);
    },
  };
}

function createNoopPopupLayerSlot(): PopupLayerSlot {
  const root = createSlotValue<HTMLElement | null>(null);
  return {
    root,
    hold: () => () => undefined,
    show: () => () => undefined,
  };
}

export interface CompanionChatSlotsOptions extends CompanionHomeRelayOptions {
  readonly openExternal?: (url: string) => void;
}

const COMPANION_THEME_FALLBACK_BG: Readonly<Record<CompanionChatTheme, string>> = {
  dark: "#121212",
  light: "#fcfcfc",
};

function applyCompanionDocumentTheme(theme: CompanionChatTheme): void {
  if (typeof document === "undefined") return;
  const resolved: CompanionChatTheme = theme === "light" ? "light" : "dark";
  const bg = `var(--canvas-abyss, ${COMPANION_THEME_FALLBACK_BG[resolved]})`;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
  document.documentElement.style.backgroundColor = bg;
  if (document.body) {
    document.body.style.backgroundColor = bg;
  }
}

export function createCompanionChatSlots(
  bootstrap: CompanionChatBootstrapData,
  options: CompanionChatSlotsOptions = {},
): { readonly slots: ScreenSlots; readonly dispose: () => void } {
  const homeHandle = bootstrap.homeConnectionId !== null && isValidConnectionId(bootstrap.homeConnectionId)
    ? createCompanionHomeRelayConnection(bootstrap.homeConnectionId, bootstrap.platform, bootstrap.locale, options)
    : null;

  const list: readonly ServerConnection[] = homeHandle ? [homeHandle.connection] : [];
  const all = createSlotValue<readonly ServerConnection[]>(list);
  const connections: ConnectionSlot = {
    all,
    home: homeHandle?.connection ?? null,
    manage: null,
    preferred: homeHandle?.connection.id ?? null,
  };

  const insets = createSlotValue({ top: 0, right: 0, bottom: 0, left: 0 });
  const shell: ShellSlot = {
    appVersion: null,
    layout: "wide",
    routeBase: "",
    signalReady: null,
    setLocale: () => undefined,
    insets,
    setAppearance: () => undefined,
    systemBars: null,
    preferences: null,
    storage: createVolatileDeviceStorage(),
    openExternal: (url) => {
      options.openExternal?.(url);
    },
    window: null,
    back: null,
    managed: null,
  };

  const fonts: FontSlot = {
    deviceFonts: createSlotValue<"granted" | "prompt" | "denied" | "unavailable">("unavailable"),
    listDeviceFonts: async () => null,
    bundled: [],
    scale: createSlotValue<number>(1),
  };

  const slots: ScreenSlots = {
    connections,
    shell,
    popups: createNoopPopupLayerSlot(),
    pages: null,
    fonts,
    updates: null,
  };

  return {
    slots,
    dispose() {
      homeHandle?.dispose();
    },
  };
}

export interface MountDesktopCompanionChatOptions extends CompanionHomeRelayOptions {
  readonly mountCompanionChat?: (
    root: HTMLElement,
    slots: ScreenSlots,
    options: CompanionChatOptions,
  ) => CompanionChatHandle;
}

export function mountDesktopCompanionChat(
  rootEl: HTMLElement,
  bridge: CompanionChatBridgeClient,
  options: MountDesktopCompanionChatOptions = {},
): CompanionChatHandle {
  const { bootstrap } = bridge;
  applyCompanionDocumentTheme(bootstrap.theme);
  const slotsHandle = createCompanionChatSlots(bootstrap, {
    ...options,
    openExternal: (url) => {
      void bridge.companion.openExternal?.({ url })?.catch(() => undefined);
    },
  });
  const mountFn = options.mountCompanionChat ?? defaultMountCompanionChat;

  // Recover initial selection from bootstrap even if the first target event fired before mount.
  let initialCommodoreId = bootstrap.commodoreId;
  if (initialCommodoreId === null && bootstrap.open && typeof window !== "undefined") {
    const fromQuery = new URLSearchParams(window.location.search).get("commodoreId");
    if (fromQuery && COMMODORE_UUID_RE.test(fromQuery.trim())) {
      initialCommodoreId = fromQuery.trim();
    }
  }

  const initialTarget: CompanionChatTarget = {
    open: bootstrap.open && initialCommodoreId !== null,
    commodoreId: initialCommodoreId,
    displayLabel: bootstrap.displayLabel,
    anchor: bootstrap.anchor,
  };

  const openMainWindow = typeof bridge.companion.openMainWindow === "function"
    ? (commodoreId: string | null, objectiveId?: string | null): void => {
        const args: { commodoreId?: string; objectiveId?: string } = {};
        if (commodoreId) args.commodoreId = commodoreId;
        if (objectiveId) args.objectiveId = objectiveId;
        void bridge.companion.openMainWindow?.(args).catch(() => undefined);
      }
    : null;

  const selectCommodore = typeof bridge.companion.selectCommodore === "function"
    ? (commodoreId: string, displayLabel: string | null): void => {
        void bridge.companion.selectCommodore?.({
          commodoreId,
          ...(displayLabel !== null ? { displayLabel } : {}),
        })?.catch(() => undefined);
      }
    : null;

  const handle = mountFn(rootEl, slotsHandle.slots, {
    initialTarget,
    initialTheme: bootstrap.theme,
    initialLocale: bootstrap.locale,
    onClose: () => {
      void bridge.companion.closeChat().catch(() => undefined);
    },
    ...(openMainWindow ? { onOpenMainWindow: openMainWindow } : {}),
    ...(selectCommodore ? { onSelectCommodore: selectCommodore } : {}),
  });

  const unsubTarget = bridge.on.companionChatTargetChanged((rawPayload) => {
    const next = normalizeTargetPayload(rawPayload);
    // Strict home-only enforcement: ignore target events aimed at any non-home connectionId.
    if (
      next.open
      && next.connectionId !== null
      && bootstrap.homeConnectionId !== null
      && next.connectionId !== bootstrap.homeConnectionId
    ) {
      return;
    }
    handle.setTarget({
      open: next.open,
      commodoreId: next.commodoreId,
      displayLabel: next.displayLabel ?? null,
      anchor: next.anchor ?? null,
    });
  });

  const unsubTheme = bridge.on.companionThemeChanged((payload) => {
    if (payload && (payload.theme === "dark" || payload.theme === "light")) {
      applyCompanionDocumentTheme(payload.theme);
      handle.setTheme(payload.theme);
    }
  });

  const unsubLocale = bridge.on.companionLocaleChanged((payload) => {
    if (payload && typeof payload.locale === "string" && payload.locale.trim().length > 0) {
      handle.setLocale(payload.locale);
    }
  });

  let unmounted = false;
  return {
    setTarget(next) {
      if (unmounted) return;
      handle.setTarget(next);
    },
    setTheme(theme) {
      if (unmounted) return;
      applyCompanionDocumentTheme(theme);
      handle.setTheme(theme);
    },
    setLocale(locale) {
      if (unmounted) return;
      handle.setLocale(locale);
    },
    unmount() {
      if (unmounted) return;
      unmounted = true;
      unsubTarget();
      unsubTheme();
      unsubLocale();
      handle.unmount();
      slotsHandle.dispose();
    },
  };
}
