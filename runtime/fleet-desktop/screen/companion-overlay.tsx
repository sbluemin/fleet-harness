import "@fleet-console/screen/theme.css";
import "./companion-overlay.css";
import { readAdmiralTalk, type AdmiralTalk, type AdmiralTalkEvent } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import type { CompanionBounds } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import { watchOverlayShape } from "./companion-overlay-shape.js";
import {
  isAdmiralOnDeck,
  showsAdmiral,
  type CompanionCommodoreRef,
  type CompanionOutCommodore,
  type CompanionDeskState,
  type CompanionDeskToggleInput,
  type CompanionPointerInput,
  type CompanionSetCommodoreOutInput,
} from "../bridge/companion.js";
import { createCommodoreCrew } from "./companion-overlay-commodores.js";

import {
  isCompanionAppearanceInvalidationKind,
  type CompanionAppearanceInvalidationKind,
} from "@fleet-console/protocol/features/commodore/shared/avatars";
import {
  DEFAULT_CONSOLE_MOTION_LEVEL,
  isConsoleMotionLevel,
  type ConsoleMotionLevel,
} from "@fleet-console/protocol/features/settings/shared/motion";
import {
  mountCompanionOverlay,
  observeStateMotion,
  setCompanionListUnread,
  type Companion3dRuntimeHandle,
  type CompanionBehaviorPreferences,
  type CompanionBehaviorPreferencesPatch,
  type CompanionAnchorPoint,
  type CompanionConnectionDescriptor,
  type CompanionDisplayDescriptor,
  type CompanionHostTransport,
  type CompanionOverlayMountHandle,
  type CompanionRoamConfig,
  type CompanionSavedPosition,
  type CompanionSeatFlight,
  type CompanionWorkArea,
} from "@fleet-console/screen/companion";
import { releaseFailedResponse } from "@fleet-console/screen/connection";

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

/** 메인 프로세스가 직접 여는 600ms보다 먼저 제독의 자리를 알려 준다. */
const SUMMON_WAIT_MS = 480;
const SUMMON_POLL_MS = 80;
/** 돌아다니는 제독의 실제 화면 자리를 메인 프로세스에 알리는 최소 간격(ms). */
const ANCHOR_REPORT_THROTTLE_MS = 80;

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
  readonly serverConnectionId?: string | null | undefined;
  readonly connections?: readonly CompanionConnectionDescriptor[] | undefined;
  readonly displays?: readonly CompanionDisplayDescriptor[] | undefined;
  readonly workArea: CompanionWorkArea;
  readonly chatOpen: boolean;
  readonly chatPlanning?: boolean | undefined;
  readonly chatAvatarHeld?: boolean | undefined;
  readonly chatInFront?: boolean | undefined;
  readonly avatarFlight?: CompanionSeatFlight | undefined;
  readonly talk?: AdmiralTalk | undefined;
  readonly overlayVisible?: boolean | undefined;
  readonly position?: CompanionSavedPosition | undefined;
  readonly preferences?: CompanionBehaviorPreferences | undefined;
  readonly motion?: ConsoleMotionLevel | undefined;
  readonly batteryStillActive?: boolean | undefined;
  readonly shortcut?: { readonly accelerator: string; readonly status: string } | undefined;
  readonly commodores?: readonly CompanionOutCommodore[] | undefined;
  readonly desk?: CompanionDeskState | undefined;
  /** 전체 채팅에 읽지 않은 말이 있다. 「목록」에 점을 찍는다. */
  readonly feedUnread?: true | undefined;
  readonly consoleObstacle?: CompanionBounds | undefined;
}

export interface CompanionStateChangedPayload {
  readonly enabled: boolean;
  readonly snoozed?: boolean | undefined;
  readonly paused?: boolean | undefined;
  readonly overlayVisible: boolean;
  readonly mainWindowVisible: boolean;
  readonly homeConnectionId: string | null;
  readonly serverConnectionId?: string | null | undefined;
  readonly connections?: readonly CompanionConnectionDescriptor[] | undefined;
  readonly displays?: readonly CompanionDisplayDescriptor[] | undefined;
  readonly chatOpen: boolean;
  readonly chatPlanning?: boolean | undefined;
  readonly chatAvatarHeld?: boolean | undefined;
  readonly chatInFront?: boolean | undefined;
  readonly avatarFlight?: CompanionSeatFlight | undefined;
  readonly preferences?: CompanionBehaviorPreferences | undefined;
  readonly motion?: ConsoleMotionLevel | undefined;
  readonly batteryStillActive?: boolean | undefined;
  readonly shortcut?: { readonly accelerator: string; readonly status: string } | undefined;
  readonly commodores?: readonly CompanionOutCommodore[] | undefined;
  readonly desk?: CompanionDeskState | undefined;
  /** 전체 채팅에 읽지 않은 말이 있다. 「목록」에 점을 찍는다. */
  readonly feedUnread?: true | undefined;
  readonly consoleObstacle?: CompanionBounds | undefined;
}

export interface CompanionDisplayChangedPayload {
  readonly workArea: CompanionWorkArea;
  readonly displays?: readonly CompanionDisplayDescriptor[] | undefined;
}

export interface CompanionChatTargetChangedPayload {
  readonly talk: AdmiralTalk;
  readonly quickTalk?: AdmiralTalk | undefined;
  readonly quickBounds?: CompanionBounds | undefined;
  readonly quickOccupied?: CompanionBounds | undefined;
  readonly commodore?: CompanionCommodoreRef | undefined;
  readonly admiralWords?: AdmiralTalk["words"] | undefined;
  readonly commodoreWords?: readonly (CompanionCommodoreRef & { readonly words: NonNullable<AdmiralTalk["words"]> })[] | undefined;
  readonly deck?: { readonly anchor: CompanionAnchorPoint | null; readonly placed?: true } | undefined;
  readonly folding?: true | undefined;
}

export type CompanionPointerChangedPayload =
  | { readonly inside: true; readonly x: number; readonly y: number }
  | { readonly inside: false };

export interface CompanionOverlayBridgeApi {
  readonly bootstrap: CompanionOverlayBootstrapData;
  readonly companion: {
    readonly setPointerPassthrough: (args: CompanionPointerInput) => Promise<unknown>;
    readonly talk: (args: { readonly event: AdmiralTalkEvent; readonly connectionId: string; readonly commodoreId?: string; readonly anchor?: CompanionAnchorPoint }) => Promise<unknown>;
    readonly setCommodoreOut?: ((args: CompanionSetCommodoreOutInput) => Promise<unknown>) | undefined;
    readonly toggleDesk?: ((args: CompanionDeskToggleInput) => Promise<unknown>) | undefined;
    readonly wordsShown?: (() => Promise<unknown>) | undefined;
    readonly openLink?: ((args: { readonly url: string }) => Promise<unknown>) | undefined;
    readonly pointerPressed?: (() => Promise<{ readonly pressed: boolean }>) | undefined;
    readonly savePosition?: ((args: CompanionSavedPosition & { readonly anchor?: CompanionAnchorPoint; readonly commodore?: CompanionCommodoreRef }) => Promise<unknown>) | undefined;
    readonly setSnoozed?: ((args: { readonly snoozed: boolean }) => Promise<unknown>) | undefined;
    readonly resetPosition?: ((args?: Record<string, never>) => Promise<unknown>) | undefined;
    readonly setPreferences?: ((args: CompanionBehaviorPreferencesPatch) => Promise<unknown>) | undefined;
    readonly setMotion?: ((args: { readonly motion: ConsoleMotionLevel }) => Promise<unknown>) | undefined;
    readonly selectDisplay?: ((args: { readonly displayId: number }) => Promise<unknown>) | undefined;
    readonly dragToDisplay?: ((args: { readonly displayId: number }) => Promise<unknown>) | undefined;
    readonly avatarFlight?: ((args: { readonly seq: number; readonly phase: "drawn" | "landed"; readonly commodore?: CompanionCommodoreRef }) => Promise<unknown>) | undefined;
    readonly displayDrawn?: (() => Promise<unknown>) | undefined;
    readonly reportAnchor?: ((args: { readonly anchor: CompanionAnchorPoint | null }) => Promise<unknown>) | undefined;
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
    readonly companionAppearanceInvalidated?: ((listener: (payload: { readonly kind: CompanionAppearanceInvalidationKind; readonly connectionId?: string }) => void) => () => void) | undefined;
    readonly companionPointerChanged?: ((listener: (payload: CompanionPointerChangedPayload) => void) => () => void) | undefined;
    readonly companionSummonRequested?: ((listener: (request?: { readonly openMode?: "plan" }) => void) => () => void) | undefined;
    readonly companionPositionReset?: ((listener: () => void) => () => void) | undefined;
    readonly companionPreferencesChanged?: ((listener: (payload: { readonly preferences: CompanionBehaviorPreferences; readonly batteryStillActive?: boolean }) => void) => () => void) | undefined;
    readonly companionMotionChanged?: ((listener: (payload: { readonly motion: ConsoleMotionLevel }) => void) => () => void) | undefined;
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
  if (typeof companion.talk !== "function") return false;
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
    async request(connectionId, contractPath, init) {
      return releaseFailedResponse(await fetchImpl(buildDesktopHomeRelayUrl(connectionId, contractPath), init));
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

/** 아직 그려지지 않았거나, 다른 앱을 쓰느라 제독이 두고 나온 채팅은 제독에게 없는 것과 같다. */
function isChatBehind(state: { readonly chatOpen: boolean; readonly chatInFront?: boolean | undefined }): boolean {
  return state.chatOpen && state.chatInFront === false;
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
  let currentMotion: ConsoleMotionLevel = isConsoleMotionLevel(bootstrap.motion) ? bootstrap.motion : DEFAULT_CONSOLE_MOTION_LEVEL;
  const initialVisible = showsAdmiral({ ...bootstrap, overlayVisible: bootstrap.overlayVisible !== false });
  applyDocumentMeta(initialTheme, initialLocale);
  let stopMotionObserver: (() => void) | null = null;
  const syncDocumentMotion = (nextMotion: ConsoleMotionLevel): void => {
    stopMotionObserver?.();
    if (typeof document !== "undefined") {
      if (nextMotion === "light") document.documentElement.dataset.reduceMotion = "on";
      else delete document.documentElement.dataset.reduceMotion;
      stopMotionObserver = observeStateMotion({ motion: nextMotion });
    }
  };
  syncDocumentMotion(currentMotion);

  // Windows는 처음부터 빈 창을 통과시키고 모양이 올 때만 입력을 바꾼다.
  if (bootstrap.platform !== "win32") void bridge.companion.setPointerPassthrough({ passthrough: true }).catch(() => {});

  let runtimeRef: Companion3dRuntimeHandle | null = null;
  let chatBehind = isChatBehind(bootstrap);
  let summonRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let lastDrawnAnchor: CompanionAnchorPoint | null = null;
  let lastReportedAnchor: CompanionAnchorPoint | null = null;
  let anchorReportTimer: ReturnType<typeof setTimeout> | null = null;
  let lastAnchorReportAt = 0;
  /** 물러나기 전에 마지막으로 서 있던 자리. */
  let admiralStood: { readonly x: number; readonly y: number } | null = null;

  const sameReportedAnchor = (a: CompanionAnchorPoint | null, b: CompanionAnchorPoint | null): boolean => {
    if (a === b) return true;
    if (!a || !b) return false;
    return a.x === b.x && a.y === b.y && a.actorSize === b.actorSize;
  };
  const flushAnchor = (next: CompanionAnchorPoint | null): void => {
    if (anchorReportTimer !== null) {
      clearTimeout(anchorReportTimer);
      anchorReportTimer = null;
    }
    if (sameReportedAnchor(lastReportedAnchor, next)) return;
    lastReportedAnchor = next;
    lastAnchorReportAt = Date.now();
    void bridge.companion.reportAnchor?.({ anchor: next }).catch(() => {});
  };
  const reportLiveAnchor = (next: CompanionAnchorPoint | null): void => {
    lastDrawnAnchor = next;
    if (next === null || lastReportedAnchor === null || next.actorSize !== lastReportedAnchor.actorSize) {
      flushAnchor(next);
      return;
    }
    if (Math.abs(next.x - lastReportedAnchor.x) < 2 && Math.abs(next.y - lastReportedAnchor.y) < 2) {
      return;
    }
    const elapsed = Date.now() - lastAnchorReportAt;
    if (elapsed >= ANCHOR_REPORT_THROTTLE_MS) {
      flushAnchor(next);
      return;
    }
    if (anchorReportTimer === null) {
      anchorReportTimer = setTimeout(() => {
        anchorReportTimer = null;
        flushAnchor(lastDrawnAnchor);
      }, ANCHOR_REPORT_THROTTLE_MS - elapsed);
    }
  };

  let talk = readAdmiralTalk(bootstrap.talk);
  /** 퀵 입력이 꺼낸 사령관의 것이다. 제독에게는 접힌 것과 같다. */
  let speaksWithCommodore = false;
  let quickBounds: CompanionBounds | null = null;
  /** 아직 그려지지 않은 퀵 입력은 제독에게 접힌 것과 같다. */
  const shownTalk = (): AdmiralTalk => chatBehind && !speaksWithCommodore ? { ...talk, form: "away" } : talk;
  let flight: CompanionSeatFlight | null = bootstrap.avatarFlight ?? null;
  /** 채팅과 오가는 동안에는 선 자세를 지키고, 나와 있으면 채팅이 닫힌 것처럼 지낸다. */
  const destination = (): AdmiralTalk["form"] => flight ? "chat" : chatBehind && talk.form === "chat" ? "away" : talk.form;

  /** 단축키는 제독이 어디 서 있는지 모른다. 여기서 실제로 그려진 자리를 붙여 넘긴다. */
  const summonAtAdmiral = (openMode?: "plan", waitMs = SUMMON_WAIT_MS): void => {
    if (summonRetryTimer !== null) clearTimeout(summonRetryTimer);
    summonRetryTimer = null;
    // 대체 시간 초과 등으로 이미 창이 열렸으면 늦은 소환 응답으로 상태를 다시 토글하지 않는다.
    if (talk.form !== "away") return;
    const source = mount.getSource();
    if (waitMs > 0 && source?.isSettled() !== true) {
      summonRetryTimer = setTimeout(() => summonAtAdmiral(openMode, waitMs - SUMMON_POLL_MS), SUMMON_POLL_MS);
      return;
    }
    const admiral = source?.getAdmiral();
    if (!admiral) return;
    const drawn = runtimeRef?.getPerfStats().admiral;
    // 실제로 그려진 자리가 있을 때만 앵커를 넘긴다. 기본 자리로 대신하면 엉뚱한 곳에서 뛰어 둘로 보인다.
    const anchor: CompanionAnchorPoint | undefined = lastDrawnAnchor
      ?? (drawn ? { x: Math.round(drawn.hitX), y: Math.round(drawn.hitY), actorSize: drawn.actorSizePx } : undefined);
    void bridge.companion.talk({
      event: openMode ? { type: "chat", mode: openMode } : { type: "summon" },
      connectionId: admiral.connectionId,
      ...(anchor ? { anchor } : {}),
    }).catch(() => {});
  };

  let workArea = normalizeWorkArea(bootstrap.workArea);
  const { setSnoozed, setPreferences, setMotion, selectDisplay, dragToDisplay } = bridge.companion;
  let passes = true;
  /** 제독이나 꺼낸 사령관 가운데 하나라도 커서를 받으면 창이 받는다. */
  const holders = new Set<string>();
  const setPassthrough = (who: string, passthrough: boolean): void => {
    if (passthrough) holders.delete(who);
    else holders.add(who);
    const next = holders.size === 0;
    if (next === passes) return;
    passes = next;
    if (!shape) void bridge.companion.setPointerPassthrough({ passthrough: next }).catch(() => {});
  };
  setCompanionListUnread(bootstrap.feedUnread === true);
  let crewRef: ReturnType<typeof createCommodoreCrew> | null = null;
  const shape = bootstrap.platform === "win32"
    ? watchOverlayShape(rootEl.parentElement ?? rootEl, () => workArea, (rects) => bridge.companion.setPointerPassthrough({ passthrough: passes, shape: rects }))
    : null;
  const mount = mountCompanionOverlay(
    rootEl,
    {
      homeConnectionId: bootstrap.homeConnectionId,
      serverConnectionId: bootstrap.serverConnectionId,
      connections: bootstrap.connections,
      displays: bootstrap.displays,
      workArea,
      visible: initialVisible,
      onDeck: isAdmiralOnDeck(bootstrap),
      paused: bootstrap.paused === true,
      theme: initialTheme,
      locale: initialLocale,
      talk: shownTalk(),
      destination: destination(),
      flight,
      initialPosition: bootstrap.position,
      behaviorPreferences: bootstrap.preferences,
      motion: currentMotion,
      batteryStillActive: bootstrap.batteryStillActive === true,
    },
    {
      transport,
      initialRoamDelayMs: options.initialRoamDelayMs,
      roamConfig: { keepOut: () => crewRef?.spots() ?? [], keepOutWalksOnly: true, glideFromFirm: true, ...options.roamConfig },
      onServerMotionChanged: (nextMotion) => applyMotion(nextMotion),
      onActorHitChange: (hit) => {
        shape?.onActorHitChange(hit);
        if (!hit) {
          reportLiveAnchor(null);
          return;
        }
        const actorSize = runtimeRef?.getPerfStats().admiral?.actorSizePx;
        reportLiveAnchor({
          x: Math.round(hit.hitX),
          y: Math.round(hit.restY ?? hit.hitY),
          ...(actorSize !== undefined ? { actorSize } : {}),
        });
      },
      onRuntimeReady: (runtime) => {
        runtimeRef = runtime;
        options.onRuntimeReady?.(runtime);
      },
      callbacks: {
        onPointerPassthroughChange(passthrough) {
          setPassthrough("admiral", passthrough);
        },
        onTalk(event, { connectionId, anchor }) {
          void bridge.companion.talk({ event, connectionId, anchor }).catch(() => {});
        },
        onChip(id, { connectionId, anchor }) {
          if (id === "list") void bridge.companion.toggleDesk?.({ part: "left" }).catch(() => {});
          else void bridge.companion.talk({ event: { type: id }, connectionId, anchor }).catch(() => {});
        },
        onSidePanel: bridge.companion.toggleDesk && (() => { void bridge.companion.toggleDesk!({ part: "work" }).catch(() => {}); }),
        onOpenLink: bridge.companion.openLink && ((url) => { void bridge.companion.openLink!({ url }).catch(() => {}); }),
        onWordsShown() {
          void bridge.companion.wordsShown?.().catch(() => {});
        },
        isPointerPressed: bridge.companion.pointerPressed && (async () => (await bridge.companion.pointerPressed!()).pressed),
        onPositionChange(position, anchor) {
          void bridge.companion.savePosition?.({ ...position, anchor }).catch(() => {});
        },
        onDragToDisplay: dragToDisplay && ((displayId) => dragToDisplay({ displayId })),
        onSeatFlight(step) {
          void bridge.companion.avatarFlight?.(step).catch(() => {});
        },
        onDisplayDrawn() {
          void bridge.companion.displayDrawn?.().catch(() => {});
        },
        onResetPosition() {
          void bridge.companion.resetPosition?.({}).catch(() => {});
        },
        onSnooze: setSnoozed && (() => {
          void setSnoozed({ snoozed: true }).catch(() => {});
        }),
        onPreferencesChange: setPreferences && ((patch) => {
          void setPreferences(patch).catch(() => {});
        }),
        onMotionChange: setMotion && ((nextMotion) => {
          applyMotion(nextMotion);
          void setMotion({ motion: nextMotion }).catch(() => {});
        }),
        onSelectDisplay: selectDisplay && ((displayId) => {
          void selectDisplay({ displayId }).catch(() => {});
        }),
      },
    },
  );

  const crew = createCommodoreCrew({
    host: rootEl.parentElement ?? rootEl,
    bridge: bridge.companion,
    transport,
    bootstrap,
    theme: initialTheme,
    locale: initialLocale,
    motion: currentMotion,
    onMotionChange: (nextMotion) => {
      applyMotion(nextMotion);
      void setMotion?.({ motion: nextMotion }).catch(() => {});
    },
    setPassthrough,
    onActorHitChange: (who, hit) => shape?.onActorHitChange(hit, who),
    admiralSpot: () => lastDrawnAnchor && {
      ...(mount.getStandingPoint() ?? lastDrawnAnchor),
      size: lastDrawnAnchor.actorSize ?? 45,
      chip: mount.getChipHeight(),
    },
  });
  crewRef = crew;

  const applyMotion = (nextMotion: ConsoleMotionLevel): void => {
    if (nextMotion === currentMotion) return;
    currentMotion = nextMotion;
    syncDocumentMotion(nextMotion);
    crew.update({ motion: nextMotion });
    mount.update({ motion: nextMotion });
  };

  const cleanups: Array<() => void> = [];

  if (typeof bridge.on.companionStateChanged === "function") {
    cleanups.push(
      bridge.on.companionStateChanged((payload) => {
        chatBehind = isChatBehind(payload);
        setCompanionListUnread(payload.feedUnread === true);
        crew.followState(payload, chatBehind);
        flight = payload.avatarFlight ?? null;
        admiralStood = mount.getStandingPoint() ?? lastDrawnAnchor ?? admiralStood;
        const { covered, ...deskState } = crew.admiralDesk(admiralStood);
        mount.update({
          visible: showsAdmiral(payload),
          onDeck: isAdmiralOnDeck(payload) || covered && !flight,
          ...(typeof payload.paused === "boolean" ? { paused: payload.paused } : {}),
          homeConnectionId: payload.homeConnectionId,
          serverConnectionId: payload.serverConnectionId,
          ...(payload.connections !== undefined ? { connections: payload.connections } : {}),
          ...(payload.displays !== undefined ? { displays: payload.displays } : {}),
          ...deskState,
          talk: shownTalk(),
          destination: destination(),
          flight,
          ...(payload.preferences !== undefined ? { behaviorPreferences: payload.preferences } : {}),
          ...(isConsoleMotionLevel(payload.motion) ? { motion: payload.motion } : {}),
          ...(typeof payload.batteryStillActive === "boolean" ? { batteryStillActive: payload.batteryStillActive } : {}),
        });
        if (isConsoleMotionLevel(payload.motion)) applyMotion(payload.motion);
      }),
    );
  }

  if (typeof bridge.on.companionDisplayChanged === "function") {
    cleanups.push(
      bridge.on.companionDisplayChanged((payload) => {
        workArea = normalizeWorkArea(payload.workArea);
        crew.update({ workArea, ...(payload.displays !== undefined ? { displays: payload.displays } : {}) });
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
        crew.update({ paused: payload.paused });
        mount.update({ paused: payload.paused });
      }),
    );
  }

  if (typeof bridge.on.companionChatTargetChanged === "function") {
    cleanups.push(
      bridge.on.companionChatTargetChanged((payload) => {
        crew.followTalk(payload);
        const activeTalk = payload.quickTalk ?? payload.talk;
        speaksWithCommodore = payload.commodore !== undefined;
        talk = readAdmiralTalk(speaksWithCommodore ? { words: payload.admiralWords } : activeTalk);
        quickBounds = speaksWithCommodore ? null : payload.quickBounds ?? null;
        mount.update({
          talk: shownTalk(),
          destination: destination(),
          quickBounds,
          quickOccupied: speaksWithCommodore ? null : payload.quickOccupied ?? null,
          folding: !speaksWithCommodore && payload.folding === true,
          placed: payload.deck?.placed ? payload.deck.anchor : null,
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
        crew.update({ theme: nextTheme });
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
        crew.update({ locale: nextLocale });
        mount.update({ locale: nextLocale });
      }),
    );
  }

  if (typeof bridge.on.companionAppearanceInvalidated === "function") {
    cleanups.push(
      bridge.on.companionAppearanceInvalidated((payload) => {
        if (!isRecord(payload) || !isCompanionAppearanceInvalidationKind(payload.kind)) return;
        const connectionId = typeof payload.connectionId === "string" && payload.connectionId.length > 0 ? payload.connectionId : undefined;
        crew.invalidateAppearance(payload.kind, connectionId);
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
          crew.syncExternalPointer({ x: payload.x, y: payload.y });
          mount.syncExternalPointer({ x: payload.x, y: payload.y });
        } else {
          crew.syncExternalPointer(null);
          mount.syncExternalPointer(null);
        }
      }),
    );
  }

  if (typeof bridge.on.companionSummonRequested === "function") {
    cleanups.push(bridge.on.companionSummonRequested((request) => summonAtAdmiral(request?.openMode)));
  }

  if (typeof bridge.on.companionPositionReset === "function") {
    cleanups.push(bridge.on.companionPositionReset(() => mount.resetPosition()));
  }

  if (typeof bridge.on.companionPreferencesChanged === "function") {
    cleanups.push(
      bridge.on.companionPreferencesChanged((payload) => {
        if (!isRecord(payload) || !isRecord(payload.preferences)) return;
        const prefs = payload.preferences as unknown as CompanionBehaviorPreferences;
        crew.update({
          behaviorPreferences: prefs,
          ...(typeof payload.batteryStillActive === "boolean" ? { batteryStillActive: payload.batteryStillActive } : {}),
        });
        mount.update({
          behaviorPreferences: prefs,
          ...(typeof payload.batteryStillActive === "boolean" ? { batteryStillActive: payload.batteryStillActive } : {}),
        });
      }),
    );
  }

  if (typeof bridge.on.companionMotionChanged === "function") {
    cleanups.push(
      bridge.on.companionMotionChanged((payload) => {
        if (isRecord(payload) && isConsoleMotionLevel(payload.motion)) applyMotion(payload.motion);
      }),
    );
  }

  let disposed = false;

  return {
    mount,
    dispose() {
      if (disposed) return;
      disposed = true;
      stopMotionObserver?.();
      stopMotionObserver = null;
      if (typeof document !== "undefined") delete document.documentElement.dataset.reduceMotion;
      if (summonRetryTimer !== null) {
        clearTimeout(summonRetryTimer);
        summonRetryTimer = null;
      }
      if (anchorReportTimer !== null) {
        clearTimeout(anchorReportTimer);
        anchorReportTimer = null;
      }
      lastDrawnAnchor = null;
      lastReportedAnchor = null;
      runtimeRef = null;
      for (const off of cleanups) {
        try { off(); } catch { /* ignore */ }
      }
      cleanups.length = 0;
      crew.dispose();
      shape?.dispose();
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
