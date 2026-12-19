/**
 * Desktop Companion chat window (`fleet-desktop://app/companion-chat.html`) least-privilege
 * bridge adapter, multi-connection relay slots (Home + Remote + WSL), and mount lifecycle.
 *
 * Security & privilege boundaries:
 * - Uses ONLY host-projected allowed connection IDs (`bootstrap.connections` / `stateChanged.connections`,
 *   falling back to `bootstrap.homeConnectionId`) over same-origin `/s/<connectionId>/api/v1/...`
 *   in `DESKTOP_SCREEN_PARTITION` (`persist:fleet-desktop-screen`), plus the `events` socket. Only validated
 *   presence frames may be sent on that socket.
 * - Requires no `shell.*` or general socket-send actions and writes NO persistent device/global settings.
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
} from "@fleet-console/screen/connection";
import {
  mountCompanionChat as defaultMountCompanionChat,
  type CompanionChatAnchor,
  type CompanionChatHandle,
  type CompanionChatOpenMode,
  type CompanionChatOptions,
  type CompanionChatTarget,
  type CompanionChatTheme,
  type CompanionConnectionKind,
  type CompanionConnectionMeta,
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

import {
  isValidConnectionId,
  type BridgeSocketClosedEvent,
  type BridgeSocketMessageEvent,
  type BridgeSocketOpenResult,
} from "../bridge/connections.js";
import type { ConversationPosition } from "@fleet-console/protocol/desktop/companion-resume";
import { parseConversationPosition } from "../bridge/companion.js";
import { bridgeRejectionError, type CompanionOpenMainWindowInput } from "../bridge/index.js";
import {
  createBridgeSocketByteTransport,
  openBufferedBridgeSocket,
  type BridgeSocketClientLike,
  type SocketByteTransport,
} from "./slots/connection-transport.js";
import { createSlotValue } from "./slots/slot-value.js";

export type CompanionChatPlatform = "darwin" | "win32" | "unknown";

export interface CompanionConnectionDescriptor {
  readonly id: string;
  readonly kind: CompanionConnectionKind;
  readonly label: string;
}

export interface CompanionChatBootstrapData {
  readonly schemaVersion: 1;
  readonly document: "companion-chat";
  readonly platform: CompanionChatPlatform;
  readonly locale: string;
  readonly theme: CompanionChatTheme;
  readonly enabled: boolean;
  readonly mainWindowVisible: boolean;
  readonly homeConnectionId: string | null;
  readonly connections?: readonly CompanionConnectionDescriptor[];
  readonly open: boolean;
  readonly commodoreId: string | null;
  readonly taskforceId?: string;
  readonly connectionId?: string | null;
  readonly anchor: CompanionChatAnchor | null;
  readonly displayLabel: string | null;
  readonly openAsk?: boolean;
  readonly openMode?: CompanionChatOpenMode;
  readonly targetId?: string;
  readonly readingPosition?: ConversationPosition;
}

export interface CompanionChatTargetChangedEvent {
  readonly open: boolean;
  readonly commodoreId: string | null;
  readonly taskforceId?: string;
  readonly connectionId?: string | null;
  readonly anchor?: CompanionChatAnchor | null;
  readonly displayLabel?: string | null;
  readonly openAsk?: boolean;
  readonly openMode?: CompanionChatOpenMode;
  readonly targetId?: string;
  readonly readingPosition?: ConversationPosition;
}

export interface CompanionChatStateChangedEvent {
  readonly homeConnectionId?: string | null;
  readonly connections?: readonly CompanionConnectionDescriptor[];
}

export interface CompanionChatBridgeClient {
  readonly bootstrap: CompanionChatBootstrapData;
  readonly companion: {
    closeChat(): Promise<{ readonly ok: true }>;
    readonly openMainWindow?: (args?: {
      readonly draftText?: string;
      readonly draftObjectiveId?: string;
      readonly draftReferences?: CompanionOpenMainWindowInput["draftReferences"];
      readonly connectionId?: string | null;
      readonly commodoreId?: string | null;
      readonly objectiveId?: string | null;
      readonly surface?: "models";
      readonly section?: "pool" | "providers";
    }) => Promise<{ readonly ok: true; readonly draftAccepted?: boolean }>;
    readonly openExternal?: (args: { readonly url: string }) => Promise<unknown>;
    readonly selectCommodore?: (args: {
      readonly commodoreId: string;
      readonly connectionId?: string | null;
      readonly displayLabel?: string | null;
      readonly openAsk?: boolean;
      readonly openMode?: CompanionChatOpenMode;
    }) => Promise<unknown>;
    readonly cycleAttention?: () => Promise<{ readonly ok: true }>;
  };
  readonly connections?: {
    readonly socketOpen: (args: {
      readonly id: string;
      readonly kind: "events";
      readonly fields: Readonly<Record<string, string>>;
    }) => Promise<BridgeSocketOpenResult>;
    readonly socketSendPresence?: BridgeSocketClientLike["connections"]["socketSend"];
    readonly socketAck: (args: { readonly socketId: string; readonly bytes: number }) => Promise<unknown>;
    readonly socketClose: (args: { readonly socketId: string; readonly code?: number; readonly reason?: string }) => Promise<unknown>;
  };
  readonly on: {
    companionChatTargetChanged(listener: (payload: CompanionChatTargetChangedEvent) => void): () => void;
    companionThemeChanged(listener: (payload: { readonly theme: CompanionChatTheme }) => void): () => void;
    companionLocaleChanged(listener: (payload: { readonly locale: string }) => void): () => void;
    readonly companionStateChanged?: (listener: (payload: CompanionChatStateChangedEvent) => void) => () => void;
    readonly connectionsSocketMessage?: (listener: (payload: BridgeSocketMessageEvent) => void) => () => void;
    readonly connectionsSocketClosed?: (listener: (payload: BridgeSocketClosedEvent) => void) => () => void;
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
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/gu;
const MAX_CONNECTION_LABEL_LEN = 120;

const DEFAULT_HOME_LABELS = new Set<string>([
  "This computer",
  "이 컴퓨터",
  "macOS local",
  "macOS 로컬",
  "Windows native",
  "Windows 자체",
]);

function defaultHomeLabel(_platform: CompanionChatPlatform, locale: string): string {
  const ko = locale.toLowerCase().startsWith("ko");
  return ko ? "이 컴퓨터" : "This computer";
}

function sanitizeConnectionLabel(raw: unknown, fallback: string, localizeDefault = false): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw.replace(CONTROL_CHARS_RE, "").trim().slice(0, MAX_CONNECTION_LABEL_LEN);
  if (cleaned.length === 0) return fallback;
  if (localizeDefault && DEFAULT_HOME_LABELS.has(cleaned)) return fallback;
  return cleaned;
}

function normalizeConnections(
  rawConnections: unknown,
  homeConnectionId: string | null,
  platform: CompanionChatPlatform,
  locale: string,
): readonly CompanionConnectionDescriptor[] {
  const result: CompanionConnectionDescriptor[] = [];
  const seen = new Set<string>();
  if (Array.isArray(rawConnections)) {
    for (const item of rawConnections) {
      if (typeof item !== "object" || item === null) continue;
      const rec = item as Record<string, unknown>;
      if (!isValidConnectionId(rec.id)) continue;
      if (seen.has(rec.id)) continue;
      const kind: CompanionConnectionKind =
        rec.kind === "home" || rec.kind === "remote" || rec.kind === "wsl"
          ? rec.kind
          : (rec.id === homeConnectionId ? "home" : "remote");
      const fallback = kind === "home" ? defaultHomeLabel(platform, locale) : rec.id;
      seen.add(rec.id);
      result.push({
        id: rec.id,
        kind,
        label: sanitizeConnectionLabel(rec.label, fallback, kind === "home"),
      });
    }
  }
  if (result.length === 0 && homeConnectionId !== null && isValidConnectionId(homeConnectionId)) {
    result.push({
      id: homeConnectionId,
      kind: "home",
      label: defaultHomeLabel(platform, locale),
    });
  }
  return result;
}

function assertContractPath(path: string): void {
  if (!path.startsWith(CONTRACT_PATH_PREFIX) || path.includes("..") || path.includes("\\")) {
    throw new Error(`Invalid contract path for companion home relay: ${path}`);
  }
}

function buildHomeRelayUrl(connectionId: string, contractPath: string): string {
  assertContractPath(contractPath);
  if (!isValidConnectionId(connectionId)) {
    throw new Error(`Invalid homeConnectionId for companion relay: ${connectionId}`);
  }
  return `/s/${encodeURIComponent(connectionId)}${contractPath}`;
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

function normalizeOpenMode(raw: unknown): CompanionChatOpenMode | undefined {
  return raw === "chat" || raw === "ask" || raw === "approvals" || raw === "objectives"
    ? raw
    : undefined;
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
  const connections = Array.isArray(rec.connections)
    ? normalizeConnections(rec.connections, homeConnectionId, platform, locale)
    : undefined;
  const commodoreId = typeof rec.commodoreId === "string" && COMMODORE_UUID_RE.test(rec.commodoreId.trim())
    ? rec.commodoreId.trim()
    : null;
  const connectionId = isValidConnectionId(rec.connectionId) ? rec.connectionId : null;
  const displayLabel = typeof rec.displayLabel === "string" && rec.displayLabel.trim().length > 0
    ? rec.displayLabel.trim()
    : null;
  const taskforceId = !commodoreId && connectionId && typeof rec.taskforceId === "string" && COMMODORE_UUID_RE.test(rec.taskforceId)
    ? rec.taskforceId : null;
  const openMode = normalizeOpenMode(rec.openMode);
  const readingPosition = connectionId && parseConversationPosition(rec.readingPosition);
  return {
    schemaVersion: 1,
    document: "companion-chat",
    platform,
    locale,
    theme,
    enabled: rec.enabled === true,
    mainWindowVisible: rec.mainWindowVisible === true,
    homeConnectionId,
    ...(connections !== undefined ? { connections } : {}),
    open: rec.open === true,
    commodoreId,
    ...(taskforceId ? { taskforceId } : {}),
    ...(connectionId !== null ? { connectionId } : {}),
    anchor: normalizeAnchor(rec.anchor),
    displayLabel,
    ...(rec.openAsk === true ? { openAsk: true } : {}),
    ...(openMode !== undefined ? { openMode } : {}),
    ...(readingPosition ? { readingPosition } : {}),
    ...(typeof rec.targetId === "string" ? { targetId: rec.targetId } : {}),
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
  const taskforceId = !commodoreId && connectionId && typeof rec.taskforceId === "string" && COMMODORE_UUID_RE.test(rec.taskforceId)
    ? rec.taskforceId : null;
  const openMode = normalizeOpenMode(rec.openMode);
  const readingPosition = connectionId && parseConversationPosition(rec.readingPosition);
  return {
    open: rec.open === true && (commodoreId !== null || taskforceId !== null),
    commodoreId,
    ...(taskforceId ? { taskforceId } : {}),
    connectionId,
    anchor: normalizeAnchor(rec.anchor),
    displayLabel,
    ...(rec.openAsk === true ? { openAsk: true } : {}),
    ...(openMode !== undefined ? { openMode } : {}),
    ...(readingPosition ? { readingPosition } : {}),
    ...(typeof rec.targetId === "string" ? { targetId: rec.targetId } : {}),
  };
}

export interface MemoryCompanionChatBridge {
  readonly bridge: CompanionChatBridgeClient;
  readonly closeCalls: number;
  readonly cycleAttentionCalls: number;
  readonly openMainWindowCalls: ReadonlyArray<{
    readonly connectionId?: string | null;
    readonly commodoreId?: string | null;
    readonly objectiveId?: string | null;
    readonly surface?: "models";
    readonly section?: "pool" | "providers";
  }>;
  readonly openExternalCalls: ReadonlyArray<{ readonly url: string }>;
  readonly selectCommodoreCalls: ReadonlyArray<{
    readonly commodoreId: string;
    readonly connectionId?: string | null;
    readonly displayLabel?: string | null;
    readonly openAsk?: boolean;
    readonly openMode?: CompanionChatOpenMode;
  }>;
  emitTargetChanged(payload: CompanionChatTargetChangedEvent): void;
  emitThemeChanged(theme: CompanionChatTheme): void;
  emitLocaleChanged(locale: string): void;
  emitStateChanged(payload: CompanionChatStateChangedEvent): void;
}

export function createMemoryCompanionChatBridge(
  overrides: Partial<CompanionChatBootstrapData> = {},
  options: {
    readonly includeOpenMainWindow?: boolean;
    readonly includeOpenExternal?: boolean;
    readonly includeSelectCommodore?: boolean;
    readonly includeCycleAttention?: boolean;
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
    ...(overrides.connections !== undefined ? { connections: overrides.connections } : {}),
    open: overrides.open ?? false,
    commodoreId: overrides.commodoreId ?? null,
    ...(overrides.connectionId !== undefined ? { connectionId: overrides.connectionId } : {}),
    anchor: overrides.anchor ?? null,
    displayLabel: overrides.displayLabel ?? null,
    ...(overrides.readingPosition ? { readingPosition: overrides.readingPosition } : {}),
    ...(overrides.targetId ? { targetId: overrides.targetId } : {}),
    ...(overrides.openAsk !== undefined ? { openAsk: overrides.openAsk } : {}),
    ...(overrides.openMode !== undefined ? { openMode: overrides.openMode } : {}),
  };

  let closeCalls = 0;
  let cycleAttentionCalls = 0;
  const openMainWindowCalls: Array<{
    readonly connectionId?: string | null;
    readonly commodoreId?: string | null;
    readonly objectiveId?: string | null;
  }> = [];
  const openExternalCalls: Array<{ readonly url: string }> = [];
  const selectCommodoreCalls: Array<{
    readonly commodoreId: string;
    readonly connectionId?: string | null;
    readonly displayLabel?: string | null;
    readonly openAsk?: boolean;
    readonly openMode?: CompanionChatOpenMode;
  }> = [];
  const targetListeners = new Set<(payload: CompanionChatTargetChangedEvent) => void>();
  const themeListeners = new Set<(payload: { readonly theme: CompanionChatTheme }) => void>();
  const localeListeners = new Set<(payload: { readonly locale: string }) => void>();
  const stateListeners = new Set<(payload: CompanionChatStateChangedEvent) => void>();

  const companion: CompanionChatBridgeClient["companion"] = {
    async closeChat() {
      closeCalls += 1;
      return { ok: true };
    },
    ...(options.includeOpenMainWindow !== false
      ? {
          async openMainWindow(args?: {
            readonly connectionId?: string | null;
            readonly commodoreId?: string | null;
            readonly objectiveId?: string | null;
            readonly surface?: "models";
            readonly section?: "pool" | "providers";
          }) {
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
          async selectCommodore(args: {
            readonly commodoreId: string;
            readonly connectionId?: string | null;
            readonly displayLabel?: string | null;
            readonly openAsk?: boolean;
            readonly openMode?: CompanionChatOpenMode;
          }) {
            selectCommodoreCalls.push(args);
            return { ok: true };
          },
        }
      : {}),
    ...(options.includeCycleAttention !== false
      ? {
          async cycleAttention() {
            cycleAttentionCalls += 1;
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
      companionStateChanged(listener) {
        stateListeners.add(listener);
        return () => { stateListeners.delete(listener); };
      },
    },
  };

  return {
    bridge,
    get closeCalls() {
      return closeCalls;
    },
    get cycleAttentionCalls() {
      return cycleAttentionCalls;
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
    emitStateChanged(payload) {
      for (const listener of [...stateListeners]) listener(payload);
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
  const rawConnections = (typeof record.connections === "object" && record.connections !== null
    ? record.connections
    : null) as Record<string, unknown> | null;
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
    ? rawCompanion.openMainWindow as CompanionChatBridgeClient["companion"]["openMainWindow"]
    : undefined;

  const openExternalFn = typeof rawCompanion.openExternal === "function"
    ? (rawCompanion.openExternal as (args: { readonly url: string }) => Promise<unknown>)
    : undefined;

  const selectCommodoreFn = typeof rawCompanion.selectCommodore === "function"
    ? (rawCompanion.selectCommodore as (args: {
        readonly commodoreId: string;
        readonly connectionId?: string | null;
        readonly displayLabel?: string | null;
        readonly openAsk?: boolean;
        readonly openMode?: CompanionChatOpenMode;
      }) => Promise<unknown>)
    : undefined;

  const cycleAttentionFn = typeof rawCompanion.cycleAttention === "function"
    ? (rawCompanion.cycleAttention as () => Promise<{ readonly ok: true }>)
    : undefined;

  const stateChangedFn = typeof rawOn.companionStateChanged === "function"
    ? (rawOn.companionStateChanged as (listener: (payload: CompanionChatStateChangedEvent) => void) => () => void)
    : undefined;
  const socketMessageFn = typeof rawOn.connectionsSocketMessage === "function"
    ? (rawOn.connectionsSocketMessage as (listener: (payload: BridgeSocketMessageEvent) => void) => () => void)
    : undefined;
  const socketClosedFn = typeof rawOn.connectionsSocketClosed === "function"
    ? (rawOn.connectionsSocketClosed as (listener: (payload: BridgeSocketClosedEvent) => void) => () => void)
    : undefined;

  const connectionsApi =
    rawConnections
    && typeof rawConnections.socketOpen === "function"
    && typeof rawConnections.socketAck === "function"
    && typeof rawConnections.socketClose === "function"
      ? {
          socketOpen: (args: {
            readonly id: string;
            readonly kind: "events";
            readonly fields: Readonly<Record<string, string>>;
          }) => (rawConnections.socketOpen as (input: unknown) => Promise<BridgeSocketOpenResult>)(args),
          socketSendPresence: typeof rawConnections.socketSendPresence === "function"
            ? rawConnections.socketSendPresence as BridgeSocketClientLike["connections"]["socketSend"]
            : undefined,
          socketAck: (args: { readonly socketId: string; readonly bytes: number }) =>
            (rawConnections.socketAck as (input: unknown) => Promise<unknown>)(args),
          socketClose: (args: { readonly socketId: string; readonly code?: number; readonly reason?: string }) =>
            (rawConnections.socketClose as (input: unknown) => Promise<unknown>)(args),
        }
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
      ...(cycleAttentionFn ? { cycleAttention: () => cycleAttentionFn() } : {}),
    },
    ...(connectionsApi ? { connections: connectionsApi } : {}),
    on: {
      companionChatTargetChanged: subscribeTopic<CompanionChatTargetChangedEvent>("companionChatTargetChanged"),
      companionThemeChanged: subscribeTopic<{ readonly theme: CompanionChatTheme }>("companionThemeChanged"),
      companionLocaleChanged: subscribeTopic<{ readonly locale: string }>("companionLocaleChanged"),
      ...(stateChangedFn ? { companionStateChanged: (listener) => stateChangedFn(listener) } : {}),
      ...(socketMessageFn ? { connectionsSocketMessage: (listener) => socketMessageFn(listener) } : {}),
      ...(socketClosedFn ? { connectionsSocketClosed: (listener) => socketClosedFn(listener) } : {}),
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
  readonly socketByteTransport?: SocketByteTransport;
  readonly requiredMinor?: number;
  readonly reconnectBaseMs?: number;
  readonly reconnectMaxMs?: number;
  readonly timers?: CreateConnectionOptions["timers"];
  readonly targetWindow?: Pick<Window, "addEventListener" | "removeEventListener"> | null;
}

/**
 * Direct same-origin `/s/<homeConnectionId>/api/v1/...` HTTP transport plus presence-capable
 * `events` WebSocket relay for Companion chat connections.
 */
export function createCompanionHomeRelayTransport(
  homeConnectionId: string,
  options: Pick<CompanionHomeRelayOptions, "fetch" | "socketByteTransport" | "targetWindow"> = {},
): { readonly transport: ConnectionTransport; readonly dispose: () => void } {
  if (!isValidConnectionId(homeConnectionId)) {
    throw new Error(`Invalid homeConnectionId: ${homeConnectionId}`);
  }
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const socketTransport = options.socketByteTransport ?? null;
  const activeAborts = new Set<() => void>();
  const activeSocketCloses = new Set<() => void>();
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

  const openSocket: ConnectionTransport["openSocket"] = async (kind, fields) => {
    if (kind !== "events" || Object.keys(fields).length > 0) {
      throw createSocketOpenError("refused", "companion_chat_events_only");
    }
    if (!socketTransport) {
      throw createSocketOpenError("unavailable", "companion_chat_sockets_disabled");
    }
    return openBufferedBridgeSocket(socketTransport, homeConnectionId, "events", {}, {
      isDisposed: () => disposed,
      activeSocketCloses,
    });
  };

  const mediaUrl = (path: string): string => buildHomeRelayUrl(homeConnectionId, path);

  const cancelAll = (): void => {
    for (const abortFn of [...activeAborts]) abortFn();
    activeAborts.clear();
    for (const closeSock of [...activeSocketCloses]) closeSock();
    activeSocketCloses.clear();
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

function createCompanionRelayConnection(
  descriptor: CompanionConnectionDescriptor,
  options: CompanionHomeRelayOptions = {},
): {
  readonly connection: ManagedConnection;
  readonly setLabel: (nextLabel: string) => void;
  readonly dispose: () => void;
} {
  const label = createSlotValue<string>(descriptor.label);
  const detail = createSlotValue<string | null>(descriptor.kind === "wsl" ? "WSL" : null);
  const mark = createSlotValue<null>(null);

  const transportHandle = createCompanionHomeRelayTransport(descriptor.id, {
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.socketByteTransport ? { socketByteTransport: options.socketByteTransport } : {}),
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
    id: descriptor.id,
    machineId: descriptor.kind === "home" ? "home" : descriptor.id,
    kind: descriptor.kind === "home" ? "home" : "remote",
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
    setLabel(nextLabel: string) {
      label.set(nextLabel);
    },
    dispose() {
      win?.removeEventListener("online", onOnline);
      win?.removeEventListener("pagehide", onPageHide);
      connection.dispose();
      transportHandle.dispose();
    },
  };
}

export function createCompanionHomeRelayConnection(
  homeConnectionId: string,
  platform: CompanionChatPlatform,
  locale: string,
  options: CompanionHomeRelayOptions = {},
): { readonly connection: ManagedConnection; readonly dispose: () => void } {
  const created = createCompanionRelayConnection(
    {
      id: homeConnectionId,
      kind: "home",
      label: defaultHomeLabel(platform, locale),
    },
    options,
  );
  return {
    connection: created.connection,
    dispose: created.dispose,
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

export interface CompanionChatSlotsHandle {
  readonly slots: ScreenSlots;
  syncConnections(
    rawConnections: readonly CompanionConnectionDescriptor[] | undefined,
    homeConnectionId: string | null,
  ): Readonly<Record<string, CompanionConnectionMeta>>;
  setLocale(nextLocale: string): Readonly<Record<string, CompanionConnectionMeta>>;
  isAllowedConnectionId(connectionId: string | null | undefined): boolean;
  getConnectionMetaById(): Readonly<Record<string, CompanionConnectionMeta>>;
  dispose(): void;
}

export function createCompanionChatSlots(
  bootstrap: CompanionChatBootstrapData,
  options: CompanionChatSlotsOptions = {},
): CompanionChatSlotsHandle {
  const handlesById = new Map<
    string,
    {
      descriptor: CompanionConnectionDescriptor;
      readonly relay: ReturnType<typeof createCompanionRelayConnection>;
    }
  >();
  const state: { homeConnection: ServerConnection | null } = { homeConnection: null };
  let currentMetaById: Record<string, CompanionConnectionMeta> = {};
  let currentLocale = bootstrap.locale;
  let lastRawConnections: readonly CompanionConnectionDescriptor[] | undefined = bootstrap.connections;
  let lastHomeConnectionId: string | null = bootstrap.homeConnectionId;
  const all = createSlotValue<readonly ServerConnection[]>([]);

  const applyDescriptors = (
    descriptors: readonly CompanionConnectionDescriptor[],
    homeId: string | null,
  ): Readonly<Record<string, CompanionConnectionMeta>> => {
    const nextIds = new Set(descriptors.map((d) => d.id));
    for (const [id, entry] of [...handlesById.entries()]) {
      if (!nextIds.has(id)) {
        handlesById.delete(id);
        entry.relay.dispose();
      }
    }

    const ordered: ServerConnection[] = [];
    const nextMeta: Record<string, CompanionConnectionMeta> = {};
    let nextHome: ServerConnection | null = null;

    for (const descriptor of descriptors) {
      let entry = handlesById.get(descriptor.id);
      if (!entry) {
        const relay = createCompanionRelayConnection(descriptor, options);
        entry = { descriptor, relay };
        handlesById.set(descriptor.id, entry);
      } else {
        entry.descriptor = descriptor;
        entry.relay.setLabel(descriptor.label);
      }
      ordered.push(entry.relay.connection);
      nextMeta[descriptor.id] = { kind: descriptor.kind, label: descriptor.label };
      if (descriptor.kind === "home" || (homeId !== null && descriptor.id === homeId)) {
        nextHome = entry.relay.connection;
      }
    }

    state.homeConnection = nextHome;
    currentMetaById = nextMeta;
    all.set(ordered);
    return currentMetaById;
  };

  const initialDescriptors = normalizeConnections(
    bootstrap.connections,
    bootstrap.homeConnectionId,
    bootstrap.platform,
    bootstrap.locale,
  );
  applyDescriptors(initialDescriptors, bootstrap.homeConnectionId);

  const initialPreferred =
    (bootstrap.connectionId && handlesById.has(bootstrap.connectionId) ? bootstrap.connectionId : null)
    ?? state.homeConnection?.id
    ?? all.get()[0]?.id
    ?? null;

  const connections: ConnectionSlot = {
    all,
    get home() {
      return state.homeConnection;
    },
    manage: null,
    preferred: initialPreferred,
  };

  const insets = createSlotValue({ top: 0, right: 0, bottom: 0, left: 0 });
  const shell: ShellSlot = {
    appVersion: null,
    routeBase: "",
    signalReady: null,
    setLocale: () => undefined,
    insets,
    setAppearance: () => undefined,
    storage: createVolatileDeviceStorage(),
    openExternal: (url) => {
      options.openExternal?.(url);
    },
    window: null,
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
    syncConnections(rawConnections, homeConnectionId) {
      lastRawConnections = rawConnections;
      lastHomeConnectionId = homeConnectionId;
      const normalized = normalizeConnections(
        rawConnections,
        homeConnectionId,
        bootstrap.platform,
        currentLocale,
      );
      return applyDescriptors(normalized, homeConnectionId);
    },
    setLocale(nextLocale) {
      currentLocale = nextLocale;
      const normalized = normalizeConnections(
        lastRawConnections,
        lastHomeConnectionId,
        bootstrap.platform,
        currentLocale,
      );
      return applyDescriptors(normalized, lastHomeConnectionId);
    },
    isAllowedConnectionId(connectionId) {
      return typeof connectionId === "string" && isValidConnectionId(connectionId) && handlesById.has(connectionId);
    },
    getConnectionMetaById() {
      return currentMetaById;
    },
    dispose() {
      for (const entry of handlesById.values()) {
        entry.relay.dispose();
      }
      handlesById.clear();
      state.homeConnection = null;
      currentMetaById = {};
      all.set([]);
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
  let currentHomeConnectionId = bootstrap.homeConnectionId;
  applyCompanionDocumentTheme(bootstrap.theme);
  const socketClient: BridgeSocketClientLike | null =
    bridge.connections
    && typeof bridge.connections.socketOpen === "function"
    && typeof bridge.connections.socketAck === "function"
    && typeof bridge.connections.socketClose === "function"
    && typeof bridge.on.connectionsSocketMessage === "function"
    && typeof bridge.on.connectionsSocketClosed === "function"
      ? {
          connections: {
            socketOpen: (input) => bridge.connections!.socketOpen({
              id: input.id,
              kind: "events",
              fields: input.fields,
            }),
            socketSend: bridge.connections.socketSendPresence,
            socketAck: bridge.connections.socketAck,
            socketClose: bridge.connections.socketClose,
          },
          on: {
            socketMessage: bridge.on.connectionsSocketMessage,
            socketClosed: bridge.on.connectionsSocketClosed,
          },
        }
      : null;
  const socketByteTransport =
    options.socketByteTransport
    ?? (socketClient ? createBridgeSocketByteTransport(socketClient) : undefined);

  const slotsHandle = createCompanionChatSlots(bootstrap, {
    ...options,
    ...(socketByteTransport ? { socketByteTransport } : {}),
    openExternal: (url) => {
      void bridge.companion.openExternal?.({ url })?.catch(() => undefined);
    },
  });
  const mountFn = options.mountCompanionChat ?? defaultMountCompanionChat;

  // Recover initial selection from bootstrap even if the first target event fired before mount.
  let initialCommodoreId = bootstrap.commodoreId;
  let initialConnectionId = bootstrap.connectionId ?? null;
  if (!bootstrap.taskforceId && initialCommodoreId === null && bootstrap.open && typeof window !== "undefined") {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = params.get("commodoreId");
    if (fromQuery && COMMODORE_UUID_RE.test(fromQuery.trim())) {
      initialCommodoreId = fromQuery.trim();
    }
    const connQuery = params.get("connectionId");
    if (initialConnectionId === null && connQuery && slotsHandle.isAllowedConnectionId(connQuery)) {
      initialConnectionId = connQuery;
    }
  }
  if (initialConnectionId !== null && !slotsHandle.isAllowedConnectionId(initialConnectionId)) {
    initialConnectionId = currentHomeConnectionId;
  }

  const initialOpenMode = normalizeOpenMode(bootstrap.openMode);
  const initialTarget: CompanionChatTarget = {
    open: bootstrap.open && (initialCommodoreId !== null || (!!bootstrap.taskforceId && initialConnectionId === bootstrap.connectionId)),
    ...(bootstrap.taskforceId ? { taskforceId: bootstrap.taskforceId } : {}),
    commodoreId: initialCommodoreId,
    ...(initialConnectionId !== null ? { connectionId: initialConnectionId } : {}),
    displayLabel: bootstrap.displayLabel,
    anchor: bootstrap.anchor,
    ...(bootstrap.readingPosition && initialConnectionId === bootstrap.connectionId ? { readingPosition: bootstrap.readingPosition } : {}),
    ...(bootstrap.targetId ? { targetId: bootstrap.targetId } : {}),
    ...(bootstrap.openAsk === true ? { openAsk: true } : {}),
    ...(initialOpenMode !== undefined ? { openMode: initialOpenMode } : {}),
  };

  const openMainWindow: NonNullable<CompanionChatOptions["onOpenMainWindow"]> | null = typeof bridge.companion.openMainWindow === "function"
    ? (commodoreId, objectiveId, connectionId, screen, draft, askId) => {
        const allowed = connectionId && slotsHandle.isAllowedConnectionId(connectionId);
        if (askId && (!allowed || !commodoreId || objectiveId || screen || draft)) return;
        if (draft && (!allowed || !commodoreId || (objectiveId ?? undefined) !== draft.objectiveId || screen)) return;
        const args: CompanionOpenMainWindowInput = {
          ...(allowed ? { connectionId } : {}),
          ...(commodoreId ? { commodoreId } : {}),
          ...(objectiveId ? { objectiveId } : {}),
          ...(askId ? { askId } : {}),
          ...screen,
          ...(draft ? { draftText: draft.text } : {}),
          ...(draft?.objectiveId ? { draftObjectiveId: draft.objectiveId } : {}),
          ...(draft?.references?.length ? { draftReferences: draft.references } : {}),
        };
        void bridge.companion.openMainWindow?.(args).then((result) => {
          if (result.draftAccepted === true) draft?.accepted();
        }).catch(() => undefined);
      }
    : null;

  const selectCommodore = typeof bridge.companion.selectCommodore === "function"
    ? (commodoreId: string, displayLabel: string | null, connectionId?: string | null): void => {
        const validConnectionId = connectionId && slotsHandle.isAllowedConnectionId(connectionId)
          ? connectionId
          : undefined;
        void bridge.companion.selectCommodore?.({
          commodoreId,
          ...(validConnectionId !== undefined ? { connectionId: validConnectionId } : {}),
          ...(displayLabel !== null ? { displayLabel } : {}),
        })?.catch(() => undefined);
      }
    : null;

  const cycleAttention = typeof bridge.companion.cycleAttention === "function"
    ? (): void => {
        void bridge.companion.cycleAttention?.().catch(() => undefined);
      }
    : null;

  const handle = mountFn(rootEl, slotsHandle.slots, {
    initialTarget,
    initialTheme: bootstrap.theme,
    initialLocale: bootstrap.locale,
    platform: bootstrap.platform,
    connectionMetaById: slotsHandle.getConnectionMetaById(),
    onClose: () => {
      void bridge.companion.closeChat().catch(() => undefined);
    },
    ...(openMainWindow ? { onOpenMainWindow: openMainWindow } : {}),
    ...(selectCommodore ? { onSelectCommodore: selectCommodore } : {}),
    ...(cycleAttention ? { onCycleAttention: cycleAttention } : {}),
  });

  const unsubTarget = bridge.on.companionChatTargetChanged((rawPayload) => {
    const next = normalizeTargetPayload(rawPayload);
    // Enforce host-projected allowed connections boundary (Home + approved Remote/WSL only).
    if (next.open && next.connectionId !== null && !slotsHandle.isAllowedConnectionId(next.connectionId)) {
      return;
    }
    handle.setTarget({
      open: next.open,
      commodoreId: next.commodoreId,
      ...(next.taskforceId ? { taskforceId: next.taskforceId } : {}),
      ...(next.connectionId !== null && next.connectionId !== undefined ? { connectionId: next.connectionId } : {}),
      displayLabel: next.displayLabel ?? null,
      anchor: next.anchor ?? null,
      ...(next.readingPosition ? { readingPosition: next.readingPosition } : {}),
      ...(next.targetId ? { targetId: next.targetId } : {}),
      ...(next.openAsk === true ? { openAsk: true } : {}),
      ...(next.openMode !== undefined ? { openMode: next.openMode } : {}),
    });
  });

  const unsubState = bridge.on.companionStateChanged?.((payload) => {
    if (!payload || typeof payload !== "object") return;
    if (payload.homeConnectionId !== undefined) {
      currentHomeConnectionId = isValidConnectionId(payload.homeConnectionId) ? payload.homeConnectionId : null;
    }
    if (payload.connections !== undefined || payload.homeConnectionId !== undefined) {
      const nextMeta = slotsHandle.syncConnections(payload.connections, currentHomeConnectionId);
      handle.setConnectionMeta?.(nextMeta);
    }
  });

  const unsubTheme = bridge.on.companionThemeChanged((payload) => {
    if (payload && (payload.theme === "dark" || payload.theme === "light")) {
      applyCompanionDocumentTheme(payload.theme);
      handle.setTheme(payload.theme);
    }
  });

  const unsubLocale = bridge.on.companionLocaleChanged((payload) => {
    if (payload && typeof payload.locale === "string" && payload.locale.trim().length > 0) {
      const nextMeta = slotsHandle.setLocale(payload.locale);
      handle.setConnectionMeta?.(nextMeta);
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
      const nextMeta = slotsHandle.setLocale(locale);
      handle.setConnectionMeta?.(nextMeta);
      handle.setLocale(locale);
    },
    setConnectionMeta(meta) {
      if (unmounted) return;
      handle.setConnectionMeta?.(meta);
    },
    unmount() {
      if (unmounted) return;
      unmounted = true;
      unsubTarget();
      unsubState?.();
      unsubTheme();
      unsubLocale();
      handle.unmount();
      slotsHandle.dispose();
    },
  };
}
