import "@fleet-console/screen/theme.css";
import "./companion-overlay.css";

import {
  isCompanionAppearanceInvalidationKind,
  sanitizeWorldCommodoreGifts,
  type CompanionAppearanceInvalidationKind,
  type WorldCommodoreGifts,
} from "@fleet-console/protocol/features/workspace/shared/avatars";
import {
  COMPANION_ADMIRAL_ACTOR_ID,
  COMPANION_BOTTOM_SAFE_MARGIN_PX,
  DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  computeSafeRoamBounds,
  mountCompanionOverlay,
  resolveCompanionRoomAnchor,
  type Companion3dRuntimeHandle,
  type CompanionActorPerfEntry,
  type CompanionActorPositionChange,
  type CompanionAnchorPoint,
  type CompanionBehaviorPreferences,
  type CompanionBehaviorPreferencesPatch,
  type CompanionChatOpenMode,
  type CompanionConnectionDescriptor,
  type CompanionDisplayDescriptor,
  type CompanionHostTransport,
  type CompanionOverlayMountHandle,
  type CompanionRoamConfig,
  type CompanionSavedActorPosition,
  type CompanionWorkArea,
} from "@fleet-console/screen/companion";

import type { CompanionRoomAnchorReply, CompanionRoomAnchorRequest } from "../bridge/companion.js";
import type {
  BridgeSocketClosedEvent,
  BridgeSocketMessageEvent,
  BridgeSocketOpenResult,
} from "../bridge/connections.js";
import {
  createBridgeSocketByteTransport,
  DesktopSocketOpenError,
  openBufferedBridgeSocket,
  type BridgeSocketClientLike,
} from "./slots/connection-transport.js";

const MAX_NEARBY_ANCHORS = 32;
const SUMMON_RETRIES = 18;
const SETTINGS_WAIT_RETRIES = 6;

export interface CompanionOverlayBootstrapData {
  readonly document: "companion-overlay";
  readonly platform: "darwin" | "win32" | "unknown";
  readonly locale: string;
  readonly theme: "dark" | "light";
  readonly enabled: boolean;
  readonly snoozed?: boolean | undefined;
  readonly paused?: boolean | undefined;
  readonly mainWindowVisible: boolean;
  readonly homeConnectionId: string | null;
  readonly connections?: readonly CompanionConnectionDescriptor[] | undefined;
  readonly displays?: readonly CompanionDisplayDescriptor[] | undefined;
  readonly workArea: CompanionWorkArea;
  readonly chatOpen: boolean;
  readonly selectedCommodoreId: string | null;
  readonly selectedAdmiral?: boolean | undefined;
  readonly selectedConnectionId?: string | null | undefined;
  readonly overlayVisible?: boolean | undefined;
  readonly commodoreGifts?: WorldCommodoreGifts | undefined;
  readonly actorPositions?: Readonly<Record<string, CompanionSavedActorPosition>> | undefined;
  readonly preferences?: CompanionBehaviorPreferences | undefined;
  readonly batteryStillActive?: boolean | undefined;
}

export interface CompanionStateChangedPayload {
  readonly enabled: boolean;
  readonly snoozed?: boolean | undefined;
  readonly paused?: boolean | undefined;
  readonly overlayVisible: boolean;
  readonly mainWindowVisible: boolean;
  readonly homeConnectionId: string | null;
  readonly connections?: readonly CompanionConnectionDescriptor[] | undefined;
  readonly displays?: readonly CompanionDisplayDescriptor[] | undefined;
  readonly chatOpen: boolean;
  readonly selectedCommodoreId: string | null;
  readonly selectedAdmiral?: boolean | undefined;
  readonly selectedConnectionId?: string | null | undefined;
  readonly preferences?: CompanionBehaviorPreferences | undefined;
  readonly batteryStillActive?: boolean | undefined;
}

export interface CompanionDisplayChangedPayload {
  readonly workArea: CompanionWorkArea;
  readonly displays?: readonly CompanionDisplayDescriptor[] | undefined;
}

export interface CompanionChatTargetChangedPayload {
  readonly admiral?: boolean;
  readonly open: boolean;
  readonly commodoreId: string | null;
  readonly connectionId: string | null;
  readonly anchor?: { readonly x: number; readonly y: number } | null | undefined;
  readonly displayLabel?: string | null | undefined;
  readonly openAsk?: boolean | undefined;
}

export interface CompanionSummonRequestedPayload {
  readonly lastCommodoreId: string | null;
  readonly lastConnectionId?: string | null | undefined;
  readonly cycle?: boolean | undefined;
  readonly excludeCommodoreId?: string | null | undefined;
  readonly excludeConnectionId?: string | null | undefined;
}

export interface CompanionLayoutCommandPayload {
  readonly command: "gather-to-edge" | "reset-positions";
}

export type CompanionPointerChangedPayload =
  | { readonly inside: true; readonly x: number; readonly y: number }
  | { readonly inside: false };

export interface CompanionOverlayBridgeApi {
  readonly bootstrap: CompanionOverlayBootstrapData;
  readonly companion: {
    readonly setPointerPassthrough: (args: { readonly passthrough: boolean }) => Promise<unknown>;
    readonly openMainWindow?: (args: { connectionId: string; commodoreId?: string; surface?: "admiral" }) => Promise<unknown>;
    readonly selectCommodore: (args: {
      readonly commodoreId: string | null;
      readonly taskforceId?: string;
      readonly admiral?: boolean;
      readonly connectionId?: string | undefined;
      readonly anchor: { readonly x: number; readonly y: number };
      readonly nearbyAnchors?: readonly CompanionAnchorPoint[] | undefined;
      readonly displayLabel?: string | undefined;
      readonly openAsk?: boolean | undefined;
      readonly openMode?: CompanionChatOpenMode | undefined;
      readonly targetId?: string | undefined;
    }) => Promise<unknown>;
    readonly resolveRoomAnchor?: (args: CompanionRoomAnchorReply) => Promise<unknown>;
    readonly saveActorPosition?: ((args: CompanionActorPositionChange) => Promise<unknown>) | undefined;
    readonly setSnoozed?: ((args: { readonly snoozed: boolean }) => Promise<unknown>) | undefined;
    readonly gatherToEdge?: ((args?: Record<string, never>) => Promise<unknown>) | undefined;
    readonly resetPositions?: ((args?: Record<string, never>) => Promise<unknown>) | undefined;
    readonly setPreferences?: ((args: CompanionBehaviorPreferencesPatch) => Promise<unknown>) | undefined;
    readonly selectDisplay?: ((args: { readonly displayId: number }) => Promise<unknown>) | undefined;
  };
  readonly connections?: {
    readonly socketOpen: (args: {
      readonly id: string;
      readonly kind: "events";
      readonly fields: Readonly<Record<string, string>>;
    }) => Promise<BridgeSocketOpenResult>;
    readonly socketAck: (args: { readonly socketId: string; readonly bytes: number }) => Promise<unknown>;
    readonly socketClose: (args: { readonly socketId: string; readonly code?: number; readonly reason?: string }) => Promise<unknown>;
  } | undefined;
  readonly on: {
    readonly companionStateChanged?: ((listener: (payload: CompanionStateChangedPayload) => void) => () => void) | undefined;
    readonly companionDisplayChanged?: ((listener: (payload: CompanionDisplayChangedPayload) => void) => () => void) | undefined;
    readonly companionChatTargetChanged?: ((listener: (payload: CompanionChatTargetChangedPayload) => void) => () => void) | undefined;
    readonly companionThemeChanged?: ((listener: (payload: { readonly theme: "dark" | "light" } | "dark" | "light") => void) => () => void) | undefined;
    readonly companionLocaleChanged?: ((listener: (payload: { readonly locale: string } | string) => void) => () => void) | undefined;
    readonly companionCommodoreGiftsChanged?: ((listener: (payload: { readonly commodoreGifts: WorldCommodoreGifts }) => void) => () => void) | undefined;
    readonly companionAppearanceInvalidated?: ((listener: (payload: { readonly kind: CompanionAppearanceInvalidationKind }) => void) => () => void) | undefined;
    readonly companionPointerChanged?: ((listener: (payload: CompanionPointerChangedPayload) => void) => () => void) | undefined;
    readonly companionRoomAnchorRequested?: (listener: (payload: CompanionRoomAnchorRequest) => void) => () => void;
    readonly companionSummonRequested?: ((listener: (payload: CompanionSummonRequestedPayload) => void) => () => void) | undefined;
    readonly companionLayoutCommand?: ((listener: (payload: CompanionLayoutCommandPayload) => void) => () => void) | undefined;
    readonly companionPreferencesChanged?: ((listener: (payload: { readonly preferences: CompanionBehaviorPreferences; readonly batteryStillActive?: boolean }) => void) => () => void) | undefined;
    readonly companionPowerPaused?: ((listener: (payload: { readonly paused: boolean }) => void) => () => void) | undefined;
    readonly connectionsSocketMessage?: ((listener: (payload: BridgeSocketMessageEvent) => void) => () => void) | undefined;
    readonly connectionsSocketClosed?: ((listener: (payload: BridgeSocketClosedEvent) => void) => () => void) | undefined;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isCompanionOverlayBridge(value: unknown): value is CompanionOverlayBridgeApi {
  if (!isRecord(value)) return false;
  const bootstrap = value.bootstrap;
  const companion = value.companion;
  const on = value.on;
  if (!isRecord(bootstrap) || bootstrap.document !== "companion-overlay") return false;
  if (!isRecord(companion)) return false;
  if (typeof companion.setPointerPassthrough !== "function") return false;
  if (typeof companion.selectCommodore !== "function") return false;
  return isRecord(on);
}

function normalizeTheme(payload: unknown): "dark" | "light" | null {
  if (payload === "dark" || payload === "light") return payload;
  if (isRecord(payload) && (payload.theme === "dark" || payload.theme === "light")) {
    return payload.theme;
  }
  return null;
}

function normalizeLocale(payload: unknown): string | null {
  if (typeof payload === "string" && payload.trim().length > 0) return payload.trim();
  if (isRecord(payload) && typeof payload.locale === "string" && payload.locale.trim().length > 0) {
    return payload.locale.trim();
  }
  return null;
}

function normalizeWorkArea(raw: Partial<CompanionWorkArea> | undefined): CompanionWorkArea {
  const fallbackW = typeof window !== "undefined" ? Math.max(120, Math.round(window.innerWidth || 1280)) : 1280;
  const fallbackH = typeof window !== "undefined" ? Math.max(120, Math.round(window.innerHeight || 720)) : 720;
  const fallbackScale = typeof window !== "undefined" && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  return {
    x: typeof raw?.x === "number" && Number.isFinite(raw.x) ? Math.round(raw.x) : 0,
    y: typeof raw?.y === "number" && Number.isFinite(raw.y) ? Math.round(raw.y) : 0,
    width: typeof raw?.width === "number" && Number.isFinite(raw.width) && raw.width > 0 ? Math.round(raw.width) : fallbackW,
    height: typeof raw?.height === "number" && Number.isFinite(raw.height) && raw.height > 0 ? Math.round(raw.height) : fallbackH,
    scaleFactor: typeof raw?.scaleFactor === "number" && Number.isFinite(raw.scaleFactor) && raw.scaleFactor > 0 ? raw.scaleFactor : fallbackScale,
  };
}

function applyDocumentMeta(theme: "dark" | "light", locale: string): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-theme", theme);
  document.documentElement.setAttribute("lang", locale);
}

function actorMatchesTarget(
  actor: CompanionActorPerfEntry,
  commodoreId: string | null | undefined,
  connectionId: string | null | undefined,
): boolean {
  if (!commodoreId || actor.commodoreId !== commodoreId) return false;
  if (connectionId && actor.connectionId !== connectionId) return false;
  return true;
}

function isAttentionActor(actor: CompanionActorPerfEntry): boolean {
  return actor.askCount > 0 || (actor.approvalCount ?? 0) > 0 || actor.needsAttention;
}

export function selectSummonTargetActor(
  entries: readonly CompanionActorPerfEntry[],
  payload: CompanionSummonRequestedPayload,
): CompanionActorPerfEntry | null {
  if (entries.length === 0) return null;

  if (payload.cycle === true) {
    const attention = entries.filter(isAttentionActor);
    const pool = attention.length > 0 ? attention : entries;
    const excludedIdx = pool.findIndex((actor) =>
      actorMatchesTarget(actor, payload.excludeCommodoreId, payload.excludeConnectionId),
    );
    if (excludedIdx >= 0 && pool.length > 1) {
      return pool[(excludedIdx + 1) % pool.length]!;
    }
    const nonExcluded = pool.find(
      (actor) => !actorMatchesTarget(actor, payload.excludeCommodoreId, payload.excludeConnectionId),
    );
    return nonExcluded ?? pool[0] ?? null;
  }

  return (
    entries.find(actor => actor.commodoreId === COMPANION_ADMIRAL_ACTOR_ID && actor.connectionKind === "home")
    ?? entries.find(actor => actor.commodoreId === COMPANION_ADMIRAL_ACTOR_ID)
    ?? entries.find(actor => actorMatchesTarget(actor, payload.lastCommodoreId, payload.lastConnectionId))
    ?? entries.find((actor) => actor.askCount > 0)
    ?? entries.find((actor) => (actor.approvalCount ?? 0) > 0)
    ?? entries.find((actor) => actor.needsAttention)
    ?? entries[0]
    ?? null
  );
}

export function resolveCompanionOverlayBridge(): CompanionOverlayBridgeApi {
  const raw = (window as unknown as { readonly fleetDesktop?: unknown }).fleetDesktop;
  if (!isCompanionOverlayBridge(raw)) {
    throw new Error("Companion overlay preload bridge (window.fleetDesktop) is unavailable or invalid.");
  }
  return raw;
}

export function buildDesktopHomeRelayUrl(connectionId: string, contractPath: string): string {
  const normalizedPath = contractPath.startsWith("/") ? contractPath : `/${contractPath}`;
  return `/s/${encodeURIComponent(connectionId)}${normalizedPath}`;
}

export function createDesktopHomeRelayTransport(
  bridge?: Pick<CompanionOverlayBridgeApi, "connections" | "on">,
  fetchImpl: typeof globalThis.fetch = window.fetch.bind(window),
): CompanionHostTransport {
  const socketClient: BridgeSocketClientLike | null =
    bridge?.connections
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
            socketAck: bridge.connections.socketAck,
            socketClose: bridge.connections.socketClose,
          },
          on: {
            socketMessage: bridge.on.connectionsSocketMessage,
            socketClosed: bridge.on.connectionsSocketClosed,
          },
        }
      : null;
  const socketTransport = socketClient ? createBridgeSocketByteTransport(socketClient) : null;

  return {
    request(connectionId, contractPath, init) {
      return fetchImpl(buildDesktopHomeRelayUrl(connectionId, contractPath), init);
    },
    async openEventsSocket(connectionId) {
      if (!socketTransport) {
        throw new DesktopSocketOpenError("unavailable", "companion_overlay_events_socket_unavailable");
      }
      const opened = await openBufferedBridgeSocket(socketTransport, connectionId, "events", {});
      return opened.socket;
    },
  };
}

export interface CompanionOverlayDocumentHandle {
  readonly mount: CompanionOverlayMountHandle;
  dispose(): void;
}

export interface MountCompanionOverlayDocumentOptions {
  readonly transport?: CompanionHostTransport | undefined;
  readonly initialRoamDelayMs?: number | undefined;
  readonly roamConfig?: CompanionRoamConfig | undefined;
  readonly onRuntimeReady?: ((runtime: Companion3dRuntimeHandle | null) => void) | undefined;
}

export function mountCompanionOverlayDocument(
  rootEl: HTMLElement,
  bridge: CompanionOverlayBridgeApi,
  options: MountCompanionOverlayDocumentOptions = {},
): CompanionOverlayDocumentHandle {
  const { bootstrap } = bridge;
  const transport = options.transport ?? createDesktopHomeRelayTransport(bridge);
  const initialTheme: "dark" | "light" = bootstrap.theme === "light" ? "light" : "dark";
  const initialLocale = typeof bootstrap.locale === "string" && bootstrap.locale.length > 0 ? bootstrap.locale : "ko";
  const initialVisible = typeof bootstrap.overlayVisible === "boolean"
    ? bootstrap.enabled && bootstrap.overlayVisible && bootstrap.snoozed !== true
    : bootstrap.enabled && bootstrap.snoozed !== true;
  const initialSelectedId = bootstrap.chatOpen
    ? (bootstrap.selectedAdmiral ? COMPANION_ADMIRAL_ACTOR_ID : bootstrap.selectedCommodoreId)
    : null;
  const initialSelectedConnectionId = bootstrap.chatOpen ? (bootstrap.selectedConnectionId ?? bootstrap.homeConnectionId) : null;
  const initialCommodoreGifts = sanitizeWorldCommodoreGifts(bootstrap.commodoreGifts);

  applyDocumentMeta(initialTheme, initialLocale);

  // 초기 상태는 빈 영역 클릭 통과(passthrough: true)로 동기화한다.
  void bridge.companion.setPointerPassthrough({ passthrough: true }).catch(() => {});

  let runtimeRef: Companion3dRuntimeHandle | null = null;
  let summonRetryTimer: ReturnType<typeof setTimeout> | null = null;

  const tryFulfillSummon = (payload: CompanionSummonRequestedPayload, remainingRetries: number): void => {
    if (summonRetryTimer !== null) {
      clearTimeout(summonRetryTimer);
      summonRetryTimer = null;
    }
    const stats = runtimeRef?.getPerfStats();
    const entries = stats?.actors ?? [];
    // 숨긴 제독도 소환 대상이다. 최초 설정 조회 중에는 먼저 도착한 원격 서버가 홈을 앞서지 않게 한다.
    // 메인 창의 600ms 폴백 전에 응답한 서버 중에서 결정한다.
    const admiral = payload.cycle ? null : mount.getSummonAdmiral(remainingRetries > SUMMON_RETRIES - SETTINGS_WAIT_RETRIES);
    if (remainingRetries > 0 && (admiral === undefined || (!admiral && entries.length === 0))) {
      summonRetryTimer = setTimeout(() => {
        summonRetryTimer = null;
        tryFulfillSummon(payload, remainingRetries - 1);
      }, 80);
      return;
    }
    const visible = admiral
      ? entries.find(actor => actorMatchesTarget(actor, admiral.commodoreId, admiral.connectionId))
      : selectSummonTargetActor(entries, payload);
    const chosen = admiral ?? visible;
    if (!chosen) return;
    const nearbyAnchors: CompanionAnchorPoint[] = [];
    for (let i = 0; i < entries.length; i += 1) {
      const other = entries[i]!;
      if (other.connectionId === chosen.connectionId && other.commodoreId === chosen.commodoreId) continue;
      nearbyAnchors.push({ x: Math.round(other.hitX), y: Math.round(other.hitY) });
      if (nearbyAnchors.length >= MAX_NEARBY_ANCHORS) break;
    }
    const bounds = computeSafeRoamBounds(workArea.width, workArea.height,
      stats?.behaviorPreferences?.bottomSafeMarginEnabled ? COMPANION_BOTTOM_SAFE_MARGIN_PX : 0);
    const isAdmiral = chosen.commodoreId === COMPANION_ADMIRAL_ACTOR_ID;
    void bridge.companion.selectCommodore({
      ...(isAdmiral ? { commodoreId: null, admiral: true, openMode: chosen.askCount > 0 ? "ask" : "chat" }
        : { commodoreId: chosen.commodoreId }),
      connectionId: chosen.connectionId,
      anchor: visible
        ? { x: Math.round(visible.hitX), y: Math.round(visible.hitY) }
        : { x: Math.round(workArea.width / 2), y: Math.round(bounds.maxY - bounds.hitRadiusPx) },
      nearbyAnchors,
      displayLabel: chosen.name,
      openAsk: chosen.askCount > 0,
    }).catch(() => {});
  };

  let workArea = normalizeWorkArea(bootstrap.workArea);
  const roomStorage = {
    getItem: (key: string) => window.localStorage.getItem(key),
    setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
  };
  const mount = mountCompanionOverlay(
    rootEl,
    {
      homeConnectionId: bootstrap.homeConnectionId,
      connections: bootstrap.connections,
      displays: bootstrap.displays,
      workArea,
      visible: initialVisible,
      paused: bootstrap.paused === true,
      theme: initialTheme,
      locale: initialLocale,
      selectedCommodoreId: initialSelectedId,
      selectedConnectionId: initialSelectedConnectionId,
      commodoreGifts: initialCommodoreGifts,
      actorPositions: bootstrap.actorPositions,
      behaviorPreferences: bootstrap.preferences ?? DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
      batteryStillActive: bootstrap.batteryStillActive === true,
    },
    {
      transport,
      initialRoamDelayMs: options.initialRoamDelayMs,
      roamConfig: options.roamConfig,
      onRuntimeReady: (runtime) => {
        runtimeRef = runtime;
        options.onRuntimeReady?.(runtime);
      },
      callbacks: {
        onPointerPassthroughChange(passthrough) {
          void bridge.companion.setPointerPassthrough({ passthrough }).catch(() => {});
        },
        onOpenConsole: bridge.companion.openMainWindow
          ? (connectionId, commodoreId, admiral) => {
              void bridge.companion.openMainWindow?.(admiral
                ? { connectionId, surface: "admiral" }
                : { connectionId, commodoreId }).catch(() => {});
            }
          : undefined,
        roomStorage,
        onSelectRoom(selection) {
          void bridge.companion.selectCommodore({ ...selection, commodoreId: null }).catch(() => {});
        },
        onSelectCommodore(selection) {
          void bridge.companion.selectCommodore({
            ...(selection.admiral
              ? { commodoreId: null, admiral: true }
              : { commodoreId: selection.commodoreId }),
            connectionId: selection.connectionId,
            anchor: { x: selection.anchor.x, y: selection.anchor.y },
            nearbyAnchors: selection.nearbyAnchors,
            displayLabel: selection.displayLabel,
            openAsk: selection.openAsk,
            ...(selection.targetId ? { targetId: selection.targetId } : {}),
            ...(selection.openMode !== undefined ? { openMode: selection.openMode } : {}),
          }).catch(() => {});
        },
        onActorPositionChange(change) {
          void bridge.companion.saveActorPosition?.({
            commodoreId: change.commodoreId,
            connectionId: change.connectionId,
            xRatio: change.xRatio,
            yRatio: change.yRatio,
            snappedEdge: change.snappedEdge,
            ...(change.pinned !== undefined ? { pinned: change.pinned } : {}),
          }).catch(() => {});
        },
        ...(typeof bridge.companion.setSnoozed === "function"
          ? {
              onSnooze() {
                void bridge.companion.setSnoozed?.({ snoozed: true }).catch(() => {});
              },
            }
          : {}),
        onGatherToEdge() {
          void bridge.companion.gatherToEdge?.({}).catch(() => {});
        },
        onResetPositions() {
          void bridge.companion.resetPositions?.({}).catch(() => {});
        },
        ...(typeof bridge.companion.setPreferences === "function"
          ? {
              onPreferencesChange(patch) {
                void bridge.companion.setPreferences?.(patch).catch(() => {});
              },
            }
          : {}),
        ...(typeof bridge.companion.selectDisplay === "function"
          ? {
              onSelectDisplay(displayId) {
                void bridge.companion.selectDisplay?.({ displayId }).catch(() => {});
              },
            }
          : {}),
      },
    },
  );

  const cleanups: Array<() => void> = [];

  if (typeof bridge.on.companionStateChanged === "function") {
    cleanups.push(
      bridge.on.companionStateChanged((payload) => {
        mount.update({
          visible: payload.enabled && payload.overlayVisible && payload.snoozed !== true,
          ...(typeof payload.paused === "boolean" ? { paused: payload.paused } : {}),
          homeConnectionId: payload.homeConnectionId,
          ...(payload.connections !== undefined ? { connections: payload.connections } : {}),
          ...(payload.displays !== undefined ? { displays: payload.displays } : {}),
          selectedCommodoreId: payload.chatOpen
            ? (payload.selectedAdmiral ? COMPANION_ADMIRAL_ACTOR_ID : payload.selectedCommodoreId)
            : null,
          selectedConnectionId: payload.chatOpen ? (payload.selectedConnectionId ?? payload.homeConnectionId) : null,
          ...(payload.preferences !== undefined ? { behaviorPreferences: payload.preferences } : {}),
          ...(typeof payload.batteryStillActive === "boolean" ? { batteryStillActive: payload.batteryStillActive } : {}),
        });
      }),
    );
  }

  if (typeof bridge.on.companionDisplayChanged === "function") {
    cleanups.push(
      bridge.on.companionDisplayChanged((payload) => {
        workArea = normalizeWorkArea(payload.workArea);
        mount.update({
          workArea,
          ...(payload.displays !== undefined ? { displays: payload.displays } : {}),
        });
      }),
    );
  }

  if (typeof bridge.on.companionPowerPaused === "function") {
    cleanups.push(
      bridge.on.companionPowerPaused((payload) => {
        if (!isRecord(payload) || typeof payload.paused !== "boolean") return;
        mount.update({ paused: payload.paused });
      }),
    );
  }

  if (bridge.on.companionRoomAnchorRequested) {
    cleanups.push(bridge.on.companionRoomAnchorRequested((request) => {
      const anchor = resolveCompanionRoomAnchor(workArea, roomStorage, request);
      void bridge.companion.resolveRoomAnchor?.({ ...request, anchor }).catch(() => {});
    }));
  }

  if (typeof bridge.on.companionChatTargetChanged === "function") {
    cleanups.push(
      bridge.on.companionChatTargetChanged((payload) => {
        mount.update({
          selectedCommodoreId: payload.open ? (payload.admiral ? COMPANION_ADMIRAL_ACTOR_ID : payload.commodoreId) : null,
          selectedConnectionId: payload.open ? payload.connectionId : null,
        });
      }),
    );
  }

  if (typeof bridge.on.companionThemeChanged === "function") {
    cleanups.push(
      bridge.on.companionThemeChanged((payload) => {
        const nextTheme = normalizeTheme(payload);
        if (!nextTheme) return;
        if (typeof document !== "undefined") {
          document.documentElement.setAttribute("data-theme", nextTheme);
        }
        mount.update({ theme: nextTheme });
      }),
    );
  }

  if (typeof bridge.on.companionLocaleChanged === "function") {
    cleanups.push(
      bridge.on.companionLocaleChanged((payload) => {
        const nextLocale = normalizeLocale(payload);
        if (!nextLocale) return;
        if (typeof document !== "undefined") {
          document.documentElement.setAttribute("lang", nextLocale);
        }
        mount.update({ locale: nextLocale });
      }),
    );
  }

  if (typeof bridge.on.companionCommodoreGiftsChanged === "function") {
    cleanups.push(
      bridge.on.companionCommodoreGiftsChanged((payload) => {
        const nextGifts = sanitizeWorldCommodoreGifts(isRecord(payload) ? payload.commodoreGifts : undefined);
        mount.update({ commodoreGifts: nextGifts });
      }),
    );
  }

  if (typeof bridge.on.companionAppearanceInvalidated === "function") {
    cleanups.push(
      bridge.on.companionAppearanceInvalidated((payload) => {
        if (!isRecord(payload) || !isCompanionAppearanceInvalidationKind(payload.kind)) return;
        mount.invalidateAppearance(payload.kind);
      }),
    );
  }

  if (typeof bridge.on.companionPointerChanged === "function") {
    cleanups.push(
      bridge.on.companionPointerChanged((payload) => {
        if (
          isRecord(payload)
          && payload.inside === true
          && typeof payload.x === "number"
          && typeof payload.y === "number"
        ) {
          mount.syncExternalPointer({ x: payload.x, y: payload.y });
        } else {
          mount.syncExternalPointer(null);
          // Windows sends a hover reset when the chat gains or loses focus.
          // A stationary pointer over a table gets no new pointerenter.
          if (bootstrap.platform === "win32" && rootEl.querySelector("[data-companion-room]:hover")) {
            runtimeRef?.setBadgeHovering(true);
          }
        }
      }),
    );
  }

  if (typeof bridge.on.companionSummonRequested === "function") {
    cleanups.push(
      bridge.on.companionSummonRequested((payload) => {
        const normalized: CompanionSummonRequestedPayload = isRecord(payload)
          ? {
              lastCommodoreId: typeof payload.lastCommodoreId === "string" ? payload.lastCommodoreId : null,
              lastConnectionId: typeof payload.lastConnectionId === "string" ? payload.lastConnectionId : null,
              cycle: payload.cycle === true,
              excludeCommodoreId: typeof payload.excludeCommodoreId === "string" ? payload.excludeCommodoreId : null,
              excludeConnectionId: typeof payload.excludeConnectionId === "string" ? payload.excludeConnectionId : null,
            }
          : { lastCommodoreId: null };
        tryFulfillSummon(normalized, SUMMON_RETRIES);
      }),
    );
  }

  if (typeof bridge.on.companionLayoutCommand === "function") {
    cleanups.push(
      bridge.on.companionLayoutCommand((payload) => {
        if (!isRecord(payload)) return;
        if (payload.command === "gather-to-edge") {
          mount.gatherToEdge();
        } else if (payload.command === "reset-positions") {
          mount.resetPositions();
        }
      }),
    );
  }

  if (typeof bridge.on.companionPreferencesChanged === "function") {
    cleanups.push(
      bridge.on.companionPreferencesChanged((payload) => {
        if (!isRecord(payload) || !isRecord(payload.preferences)) return;
        mount.update({
          behaviorPreferences: payload.preferences as unknown as CompanionBehaviorPreferences,
          ...(typeof payload.batteryStillActive === "boolean" ? { batteryStillActive: payload.batteryStillActive } : {}),
        });
      }),
    );
  }

  let disposed = false;

  return {
    mount,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (summonRetryTimer !== null) {
        clearTimeout(summonRetryTimer);
        summonRetryTimer = null;
      }
      runtimeRef = null;
      for (const off of cleanups) {
        try { off(); } catch { /* ignore */ }
      }
      cleanups.length = 0;
      mount.unmount();
    },
  };
}

function bootCompanionOverlay(): void {
  if (typeof document === "undefined") return;
  const rootEl = document.getElementById("app");
  if (!rootEl) return;
  const bridge = resolveCompanionOverlayBridge();
  const handle = mountCompanionOverlayDocument(rootEl, bridge);
  window.addEventListener(
    "pagehide",
    () => {
      handle.dispose();
    },
    { once: true },
  );
}

// 단위 테스트가 모듈을 import할 때는 #app이 없으므로 자동 부팅이 실행되지 않는다.
if (typeof window !== "undefined" && typeof document !== "undefined" && document.getElementById("app") !== null) {
  bootCompanionOverlay();
}
