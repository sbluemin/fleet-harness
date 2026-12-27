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
  type CompanionChatHandle,
  type CompanionChatOptions,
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

import {
  isValidConnectionId,
  type BridgeSocketClosedEvent,
  type BridgeSocketMessageEvent,
  type BridgeSocketOpenResult,
} from "../bridge/connections.js";
import {
  ADMIRAL_TALK_AWAY,
  readAdmiralTalk,
  type AdmiralTalk,
  type AdmiralTalkEvent,
} from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import type { AdmiralWaysPlacement, CompanionBounds } from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";
import type { CompanionChatHopInput, CompanionChatHopTarget, CompanionConnectionDescriptor, CompanionConnectionKind, CompanionDeckInput, CompanionDeckTarget, CompanionEnlargeChatInput, CompanionFlowRequest, CompanionMoveChatInput, CompanionPickedImages, CompanionQuickSizeInput, CompanionResizeChatInput } from "../bridge/companion.js";
import { bridgeRejectionError, type CompanionOpenMainWindowInput } from "../bridge/index.js";
import {
  createBridgeSocketByteTransport,
  openBufferedBridgeSocket,
  type BridgeSocketClientLike,
  type SocketByteTransport,
} from "./slots/connection-transport.js";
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
  readonly connections?: readonly CompanionConnectionDescriptor[];
  readonly talk: AdmiralTalk;
  readonly connectionId: string | null;
  readonly card: CompanionBounds;
  readonly quickSide?: "left" | "right" | "center";
  readonly quickClosing?: true;
  readonly flowRequest?: CompanionFlowRequest;
}

export interface CompanionChatTargetChangedEvent {
  readonly talk: AdmiralTalk;
  readonly connectionId: string | null;
  readonly card: CompanionBounds;
  readonly quickSide?: "left" | "right" | "center";
  readonly quickClosing?: true;
  readonly ways?: AdmiralWaysPlacement;
  readonly folding?: true;
  readonly measured?: true;
  readonly deck?: CompanionDeckTarget;
  readonly hop?: CompanionChatHopTarget;
  readonly enlarge?: "can" | "on";
  readonly flowRequest?: CompanionFlowRequest;
}

export interface CompanionChatStateChangedEvent {
  readonly homeConnectionId?: string | null;
  readonly connections?: readonly CompanionConnectionDescriptor[];
}

export interface CompanionChatBridgeClient {
  readonly bootstrap: CompanionChatBootstrapData;
  readonly companion: {
    talk(args: { readonly event: AdmiralTalkEvent; readonly connectionId?: string }): Promise<unknown>;
    readonly setQuickSize?: (args: CompanionQuickSizeInput) => Promise<unknown>;
    readonly setDeck?: (args: CompanionDeckInput) => Promise<unknown>;
    readonly resizeChat?: (args: CompanionResizeChatInput) => Promise<unknown>;
    readonly moveChat?: (args: CompanionMoveChatInput) => Promise<unknown>;
    readonly enlargeChat?: (args: CompanionEnlargeChatInput) => Promise<unknown>;
    readonly chatHop?: (args: CompanionChatHopInput) => Promise<unknown>;
    readonly pickImages?: () => Promise<CompanionPickedImages>;
    readonly chatReady?: () => Promise<unknown>;
    readonly reportFlowOpen?: (args: { readonly open: boolean }) => Promise<unknown>;
    readonly openMainWindow?: (args?: CompanionOpenMainWindowInput) => Promise<{ readonly ok: true }>;
    readonly openExternal?: (args: { readonly url: string }) => Promise<unknown>;
  };
  readonly connections?: {
    readonly socketOpen: (args: {
      readonly id: string;
      readonly kind: "events" | "chat";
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

export interface ResolvedCompanionChatBridge {
  readonly mode: "preload" | "memory-fallback";
  readonly bridge: CompanionChatBridgeClient;
  readonly missingMethods: readonly string[];
  readonly missingTopics: readonly string[];
}

export const COMPANION_CHAT_REQUIRED_METHODS = ["companion.talk"] as const;
export const COMPANION_CHAT_REQUIRED_TOPICS = [
  "on.companionChatTargetChanged",
  "on.companionThemeChanged",
  "on.companionLocaleChanged",
] as const;

const RELAY_ERROR_HEADER = "X-Fleet-Relay-Error";
const CONTRACT_PATH_PREFIX = "/api/v1/";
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
    ...normalizeTargetPayload(rec),
  };
}

function normalizeCard(raw: unknown): CompanionBounds {
  const rec = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const read = (value: unknown): number => typeof value === "number" && Number.isFinite(value) ? value : 0;
  return { x: read(rec.x), y: read(rec.y), width: read(rec.width), height: read(rec.height) };
}

function normalizeFlowRequest(raw: unknown): CompanionFlowRequest | null {
  if (typeof raw !== "object" || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.nonce !== "number" || !Number.isSafeInteger(rec.nonce) || rec.nonce < 0) return null;
  const action = rec.action === "leave" ? "leave" : "open";
  return {
    nonce: rec.nonce,
    action,
    ...(isValidConnectionId(rec.connectionId) ? { connectionId: rec.connectionId } : {}),
    ...(typeof rec.commodoreId === "string" && rec.commodoreId.length > 0 ? { commodoreId: rec.commodoreId } : {}),
    ...(typeof rec.searchQuery === "string" ? { searchQuery: rec.searchQuery } : {}),
    ...(typeof rec.clearCommodoreFilter === "boolean" ? { clearCommodoreFilter: rec.clearCommodoreFilter } : {}),
    ...(typeof rec.whole === "boolean" ? { whole: rec.whole } : {}),
    ...(typeof rec.direct === "boolean" ? { direct: rec.direct } : {}),
  };
}

function normalizeTargetPayload(raw: unknown): CompanionChatTargetChangedEvent {
  const rec = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const ways = normalizeWays(rec.ways);
  const deck = normalizeDeck(rec.deck);
  const hop = normalizeHop(rec.hop);
  const flowRequest = normalizeFlowRequest(rec.flowRequest);
  const quickSide = rec.quickSide === "left" || rec.quickSide === "right" || rec.quickSide === "center" ? rec.quickSide : undefined;
  return {
    talk: readAdmiralTalk(rec.talk),
    connectionId: isValidConnectionId(rec.connectionId) ? rec.connectionId : null,
    card: normalizeCard(rec.card),
    ...(quickSide ? { quickSide } : {}),
    ...(rec.quickClosing === true ? { quickClosing: true as const } : {}),
    ...(rec.measured === true ? { measured: true as const } : {}),
    ...(rec.folding === true ? { folding: true as const } : {}),
    ...(ways ? { ways } : {}),
    ...(deck ? { deck } : {}),
    ...(hop ? { hop } : {}),
    ...(rec.enlarge === "can" || rec.enlarge === "on" ? { enlarge: rec.enlarge } : {}),
    ...(flowRequest ? { flowRequest } : {}),
  };
}

function normalizeHop(raw: unknown): CompanionChatHopTarget | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { phase, seq, area, anchor } = raw as Partial<Record<keyof CompanionChatHopTarget, unknown>>;
  if (phase !== "idle" && phase !== "open" && phase !== "close") return null;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) return null;
  const size = normalizeCard(area);
  if (size.width <= 0 || size.height <= 0) return null;
  const at = typeof anchor === "object" && anchor !== null ? anchor as Record<string, unknown> : null;
  return {
    phase,
    seq,
    area: size,
    anchor: at && typeof at.x === "number" && typeof at.y === "number"
      ? { x: at.x, y: at.y, ...(typeof at.actorSize === "number" ? { actorSize: at.actorSize } : {}) }
      : null,
  };
}

function normalizeDeck(raw: unknown): CompanionDeckTarget | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { area, anchor, from } = raw as Partial<Record<keyof CompanionDeckTarget, unknown>>;
  const size = normalizeCard(area);
  if (size.width <= 0 || size.height <= 0) return null;
  const at = typeof anchor === "object" && anchor !== null ? anchor as Record<string, unknown> : null;
  return {
    area: size,
    anchor: at && typeof at.x === "number" && typeof at.y === "number"
      ? { x: at.x, y: at.y, ...(typeof at.actorSize === "number" ? { actorSize: at.actorSize } : {}) }
      : null,
    ...(from !== undefined ? { from: normalizeCard(from) } : {}),
  };
}

function normalizeWays(raw: unknown): AdmiralWaysPlacement | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { side, x, y } = raw as Record<string, unknown>;
  return (side === "below" || side === "left" || side === "right") && typeof x === "number" && typeof y === "number" ? { side, x, y } : null;
}

/**
 * macOS는 창에 붙은 고르기 창을 띄우면 투명한 창 전체를 회색으로 덮는다. 입력칸이 부르는 고르기 창을 창에 붙지 않은 것으로 바꾼다.
 * 고른 뒤의 일은 입력칸이 원래 하던 그대로다.
 */
function replaceImagePicker(pick: () => Promise<CompanionPickedImages>): () => void {
  const onClick = (event: MouseEvent): void => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== "file") return;
    event.preventDefault();
    void pick().then(({ files }) => {
      if (files.length === 0) {
        input.dispatchEvent(new Event("cancel", { bubbles: true }));
        return;
      }
      const chosen = new DataTransfer();
      for (const { name, type, data } of files) chosen.items.add(new File([data as Uint8Array<ArrayBuffer>], name, { type }));
      input.files = chosen.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }).catch(() => undefined);
  };
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}

export interface MemoryCompanionChatBridge {
  readonly bridge: CompanionChatBridgeClient;
  readonly talkEvents: readonly AdmiralTalkEvent[];
  readonly openMainWindowCalls: ReadonlyArray<CompanionOpenMainWindowInput>;
  readonly openExternalCalls: ReadonlyArray<{ readonly url: string }>;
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
    talk: overrides.talk ?? ADMIRAL_TALK_AWAY,
    connectionId: overrides.connectionId ?? null,
    card: overrides.card ?? { x: 0, y: 0, width: 460, height: 620 },
  };

  const talkEvents: AdmiralTalkEvent[] = [];
  const openMainWindowCalls: Array<CompanionOpenMainWindowInput> = [];
  const openExternalCalls: Array<{ readonly url: string }> = [];
  const targetListeners = new Set<(payload: CompanionChatTargetChangedEvent) => void>();
  const themeListeners = new Set<(payload: { readonly theme: CompanionChatTheme }) => void>();
  const localeListeners = new Set<(payload: { readonly locale: string }) => void>();
  const stateListeners = new Set<(payload: CompanionChatStateChangedEvent) => void>();

  const companion: CompanionChatBridgeClient["companion"] = {
    async talk({ event }) {
      talkEvents.push(event);
      return { ok: true };
    },
    ...(options.includeOpenMainWindow !== false
      ? {
          async openMainWindow(args?: CompanionOpenMainWindowInput) {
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
    talkEvents,
    openMainWindowCalls,
    openExternalCalls,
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

  const talkFn = typeof rawCompanion.talk === "function"
    ? rawCompanion.talk as CompanionChatBridgeClient["companion"]["talk"]
    : null;
  if (!talkFn) {
    missingMethods.push("companion.talk");
  }

  const openMainWindowFn = typeof rawCompanion.openMainWindow === "function"
    ? rawCompanion.openMainWindow as CompanionChatBridgeClient["companion"]["openMainWindow"]
    : undefined;

  const setQuickSizeFn = typeof rawCompanion.setQuickSize === "function"
    ? rawCompanion.setQuickSize as CompanionChatBridgeClient["companion"]["setQuickSize"]
    : undefined;
  const setDeckFn = typeof rawCompanion.setDeck === "function"
    ? rawCompanion.setDeck as CompanionChatBridgeClient["companion"]["setDeck"]
    : undefined;
  const resizeChatFn = typeof rawCompanion.resizeChat === "function"
    ? rawCompanion.resizeChat as CompanionChatBridgeClient["companion"]["resizeChat"]
    : undefined;
  const moveChatFn = typeof rawCompanion.moveChat === "function"
    ? rawCompanion.moveChat as CompanionChatBridgeClient["companion"]["moveChat"]
    : undefined;
  const enlargeChatFn = typeof rawCompanion.enlargeChat === "function"
    ? rawCompanion.enlargeChat as CompanionChatBridgeClient["companion"]["enlargeChat"]
    : undefined;
  const chatHopFn = typeof rawCompanion.chatHop === "function"
    ? rawCompanion.chatHop as CompanionChatBridgeClient["companion"]["chatHop"]
    : undefined;

  const pickImagesFn = typeof rawCompanion.pickImages === "function"
    ? rawCompanion.pickImages as () => Promise<CompanionPickedImages>
    : undefined;
  const chatReadyFn = typeof rawCompanion.chatReady === "function"
    ? rawCompanion.chatReady as () => Promise<unknown>
    : undefined;

  const openExternalFn = typeof rawCompanion.openExternal === "function"
    ? (rawCompanion.openExternal as (args: { readonly url: string }) => Promise<unknown>)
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
            readonly kind: "events" | "chat";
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
      talk: talkFn
        ? (args) => talkFn(args)
        : () => Promise.reject(bridgeRejectionError("unknown_action")),
      ...(setQuickSizeFn ? { setQuickSize: (args) => setQuickSizeFn(args) } : {}),
      ...(setDeckFn ? { setDeck: (args) => setDeckFn(args) } : {}),
      ...(resizeChatFn ? { resizeChat: (args) => resizeChatFn(args) } : {}),
      ...(moveChatFn ? { moveChat: (args) => moveChatFn(args) } : {}),
      ...(enlargeChatFn ? { enlargeChat: (args) => enlargeChatFn(args) } : {}),
      ...(chatHopFn ? { chatHop: (args) => chatHopFn(args) } : {}),
      ...(pickImagesFn ? { pickImages: () => pickImagesFn() } : {}),
      ...(chatReadyFn ? { chatReady: () => chatReadyFn() } : {}),
      ...(openMainWindowFn ? { openMainWindow: (args) => openMainWindowFn(args) } : {}),
      ...(openExternalFn ? { openExternal: (args) => openExternalFn(args) } : {}),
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
    // 알림과, 이 창에서 연 지휘관 대화 하나를 받기만 한다. 보내는 것은 HTTP로 간다.
    const names = Object.keys(fields);
    if (kind === "events" ? names.length > 0 : kind !== "chat" || names.length !== 1 || !fields.objectiveId) {
      throw createSocketOpenError("refused", "companion_chat_socket_refused");
    }
    if (!socketTransport) {
      throw createSocketOpenError("unavailable", "companion_chat_sockets_disabled");
    }
    return openBufferedBridgeSocket(socketTransport, homeConnectionId, kind, fields, {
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

function applyCompanionDocumentTheme(theme: CompanionChatTheme): void {
  if (typeof document === "undefined") return;
  const resolved: CompanionChatTheme = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
}

export interface CompanionChatSlotsHandle {
  readonly slots: ScreenSlots;
  syncConnections(
    rawConnections: readonly CompanionConnectionDescriptor[] | undefined,
    homeConnectionId: string | null,
  ): void;
  setLocale(nextLocale: string): void;
  isAllowedConnectionId(connectionId: string | null | undefined): boolean;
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
  let currentLocale = bootstrap.locale;
  let lastRawConnections: readonly CompanionConnectionDescriptor[] | undefined = bootstrap.connections;
  let lastHomeConnectionId: string | null = bootstrap.homeConnectionId;
  const all = createSlotValue<readonly ServerConnection[]>([]);

  const applyDescriptors = (
    descriptors: readonly CompanionConnectionDescriptor[],
    homeId: string | null,
  ): void => {
    const nextIds = new Set(descriptors.map((d) => d.id));
    for (const [id, entry] of [...handlesById.entries()]) {
      if (!nextIds.has(id)) {
        handlesById.delete(id);
        entry.relay.dispose();
      }
    }

    const ordered: ServerConnection[] = [];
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
      if (descriptor.kind === "home" || (homeId !== null && descriptor.id === homeId)) {
        nextHome = entry.relay.connection;
      }
    }

    state.homeConnection = nextHome;
    all.set(ordered);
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
      applyDescriptors(normalized, homeConnectionId);
    },
    setLocale(nextLocale) {
      currentLocale = nextLocale;
      const normalized = normalizeConnections(
        lastRawConnections,
        lastHomeConnectionId,
        bootstrap.platform,
        currentLocale,
      );
      applyDescriptors(normalized, lastHomeConnectionId);
    },
    isAllowedConnectionId(connectionId) {
      return typeof connectionId === "string" && isValidConnectionId(connectionId) && handlesById.has(connectionId);
    },
    dispose() {
      for (const entry of handlesById.values()) {
        entry.relay.dispose();
      }
      handlesById.clear();
      state.homeConnection = null;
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
              kind: input.kind === "chat" ? "chat" : "events",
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
  const { pickImages } = bridge.companion;
  const releasePicker = pickImages && bootstrap.platform === "darwin" ? replaceImagePicker(pickImages) : undefined;
  const mountFn = options.mountCompanionChat ?? defaultMountCompanionChat;
  const { setQuickSize, setDeck, resizeChat, moveChat, enlargeChat, chatHop } = bridge.companion;

  /** 호스트가 알려 준 연결이 아니면 대상으로 삼지 않는다. */
  const toTarget = ({ talk, connectionId, card, quickSide, quickClosing, folding, ways, measured, deck, hop, enlarge, flowRequest }: CompanionChatTargetChangedEvent) => {
    const allowed = slotsHandle.isAllowedConnectionId(connectionId);
    return {
      talk: allowed ? talk : { ...talk, notice: null },
      connectionId: allowed ? connectionId : currentHomeConnectionId,
      card,
      ...(quickSide ? { quickSide } : {}),
      ...(quickClosing ? { quickClosing } : {}),
      ...(folding ? { folding } : {}),
      ...(ways ? { ways } : {}),
      ...(measured ? { measured } : {}),
      ...(deck ? { deck } : {}),
      ...(hop ? { hop } : {}),
      ...(enlarge ? { enlarge } : {}),
      ...(allowed && flowRequest ? { flowRequest } : {}),
    };
  };

  const handle = mountFn(rootEl, slotsHandle.slots, {
    initialTarget: toTarget(bootstrap),
    // 프레임 없는 창의 바깥 폭은 DIP, 같은 폭을 채운 뷰포트는 CSS px다.
    // devicePixelRatio에는 모니터 배율까지 들어 있어 콘솔 줌만 따로 잰다.
    getZoomFactor: () => {
      const width = window.visualViewport?.width;
      return width && window.outerWidth > 0 ? window.outerWidth / width : 1;
    },
    initialTheme: bootstrap.theme,
    initialLocale: bootstrap.locale,
    onTalk: (event) => {
      void bridge.companion.talk({ event }).catch(() => undefined);
    },
    ...(setQuickSize ? { onQuickSize: (size: CompanionQuickSizeInput) => { void setQuickSize(size).catch(() => undefined); } } : {}),
    ...(setDeck ? { onDeck: (input: CompanionDeckInput) => { void setDeck(input).catch(() => undefined); } } : {}),
    ...(resizeChat ? { onResize: (resize: CompanionResizeChatInput) => { void resizeChat(resize).catch(() => undefined); } } : {}),
    ...(moveChat ? { onMove: (move: CompanionMoveChatInput) => { void moveChat(move).catch(() => undefined); } } : {}),
    ...(enlargeChat ? { onEnlarge: (on: boolean) => { void enlargeChat({ on }).catch(() => undefined); } } : {}),
    ...(chatHop ? { onChatHop: (hop: CompanionChatHopInput) => chatHop(hop).catch(() => undefined) } : {}),
    onReady: () => {
      void bridge.companion.chatReady?.().catch(() => undefined);
    },
    ...(bridge.companion.reportFlowOpen ? {
      onFlowOpenChange: (open: boolean) => {
        void bridge.companion.reportFlowOpen?.({ open }).catch(() => undefined);
      },
    } : {}),
    onSelectServer: (connectionId: string) => {
      if (slotsHandle.isAllowedConnectionId(connectionId)) void bridge.companion.talk({ event: { type: "chat" }, connectionId }).catch(() => undefined);
    },
    onOpenMainWindow: ({ screen, ...target }) => {
      if (target.connectionId !== undefined && !slotsHandle.isAllowedConnectionId(target.connectionId)) return;
      void bridge.companion.openMainWindow?.({ ...target, ...screen }).catch(() => undefined);
    },
  });

  const unsubTarget = bridge.on.companionChatTargetChanged((rawPayload) => {
    const next = normalizeTargetPayload(rawPayload);
    if (next.talk.form !== "away" && next.connectionId !== null && !slotsHandle.isAllowedConnectionId(next.connectionId)) return;
    handle.setTarget(toTarget(next));
  });

  const unsubState = bridge.on.companionStateChanged?.((payload) => {
    if (!payload || typeof payload !== "object") return;
    if (payload.homeConnectionId !== undefined) {
      currentHomeConnectionId = isValidConnectionId(payload.homeConnectionId) ? payload.homeConnectionId : null;
    }
    if (payload.connections !== undefined || payload.homeConnectionId !== undefined) {
      slotsHandle.syncConnections(payload.connections, currentHomeConnectionId);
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
      slotsHandle.setLocale(payload.locale);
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
      slotsHandle.setLocale(locale);
      handle.setLocale(locale);
    },
    unmount() {
      if (unmounted) return;
      unmounted = true;
      unsubTarget();
      unsubState?.();
      unsubTheme();
      unsubLocale();
      releasePicker?.();
      handle.unmount();
      slotsHandle.dispose();
    },
  };
}
