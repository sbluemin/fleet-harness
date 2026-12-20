import {
  sanitizeWorldCommodoreGifts,
  type CompanionAppearanceInvalidationKind,
  type WorldCommodoreGifts,
} from "@fleet-console/protocol/features/workspace/shared/avatars";
import {
  DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  type CompanionAnchorPoint,
  type CompanionBehaviorPreferences,
  type CompanionChatOpenMode,
  type CompanionConnectionDescriptor,
  type CompanionDisplayDescriptor,
  type CompanionSavedActorPosition,
  type CompanionWorkArea,
} from "@fleet-console/screen/companion";

import type {
  CompanionChatTargetChangedPayload,
  CompanionDisplayChangedPayload,
  CompanionLayoutCommandPayload,
  CompanionOverlayBootstrapData,
  CompanionOverlayBridgeApi,
  CompanionPointerChangedPayload,
  CompanionStateChangedPayload,
  CompanionSummonRequestedPayload,
} from "../companion-overlay";

export interface HarnessSelectionRecord {
  readonly seq: number;
  readonly commodoreId: string | null;
  readonly taskforceId?: string;
  readonly admiral?: boolean;
  readonly connectionId?: string | undefined;
  readonly displayLabel: string;
  readonly anchor: { readonly x: number; readonly y: number };
  readonly nearbyAnchors?: readonly CompanionAnchorPoint[] | undefined;
  readonly openAsk?: boolean | undefined;
  readonly targetId?: string | undefined;
  readonly openMode?: CompanionChatOpenMode | undefined;
  readonly at: number;
}

export interface HarnessBridgeSnapshot {
  readonly lastConsoleTarget: { connectionId: string; commodoreId?: string; surface?: "admiral" } | null;
  readonly selectionRequests: readonly HarnessSelectionRecord[];
  readonly selectionCount: number;
  readonly lastSelectedCommodoreId: string | null;
  readonly selectedCommodoreId: string | null;
  readonly chatAnchor: {
    readonly commodoreId: string;
    readonly displayLabel: string;
    readonly x: number;
    readonly y: number;
  } | null;
  readonly pointerPassthrough: boolean;
  readonly lastExternalPointer: CompanionPointerChangedPayload | null;
  readonly commodoreGifts: WorldCommodoreGifts;
  readonly actorPositions: Readonly<Record<string, CompanionSavedActorPosition>>;
  readonly preferences: CompanionBehaviorPreferences;
  readonly displays: readonly CompanionDisplayDescriptor[];
  readonly powerPaused: boolean;
}

export interface HarnessBridgeOptions {
  readonly workArea: CompanionWorkArea;
  readonly theme: "dark" | "light";
  readonly locale: string;
  readonly homeConnectionId?: string | undefined;
  readonly connections?: readonly CompanionConnectionDescriptor[] | undefined;
  readonly displays?: readonly CompanionDisplayDescriptor[] | undefined;
}

export interface HarnessBridgeController {
  readonly bridge: CompanionOverlayBridgeApi;
  readonly emitPointerChanged: (payload: CompanionPointerChangedPayload) => void;
  summon(): void;
  emitDisplayChanged(workArea: CompanionWorkArea, displays?: readonly CompanionDisplayDescriptor[]): void;
  emitPowerPaused(paused: boolean): void;
  emitThemeChanged(theme: "dark" | "light"): void;
  emitLocaleChanged(locale: string): void;
  emitChatTargetChanged(payload: CompanionChatTargetChangedPayload): void;
  emitStateChanged(payload: CompanionStateChangedPayload): void;
  emitCommodoreGiftsChanged(commodoreGifts: WorldCommodoreGifts): void;
  emitAppearanceInvalidated(kind: CompanionAppearanceInvalidationKind): void;
  emitLayoutCommand(command: CompanionLayoutCommandPayload["command"]): void;
  getSnapshot(): HarnessBridgeSnapshot;
  subscribeSnapshot(listener: (snapshot: HarnessBridgeSnapshot) => void): () => void;
  resetRecords(): void;
}

const DEFAULT_HOME_CONNECTION_ID = "companion-harness-local";
const DEFAULT_HARNESS_DISPLAYS: readonly CompanionDisplayDescriptor[] = [
  { id: 1, label: "Display 1 (Primary)", active: true },
  { id: 2, label: "Display 2 (External)", active: false },
];

function createTopic<T>() {
  const listeners = new Set<(payload: T) => void>();
  return {
    subscribe(listener: (payload: T) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit(payload: T): void {
      for (const listener of [...listeners]) {
        listener(payload);
      }
    },
  };
}

export function createHarnessBridge(options: HarnessBridgeOptions): HarnessBridgeController {
  const homeConnectionId = options.homeConnectionId ?? DEFAULT_HOME_CONNECTION_ID;

  const stateChanged = createTopic<CompanionStateChangedPayload>();
  const displayChanged = createTopic<CompanionDisplayChangedPayload>();
  const chatTargetChanged = createTopic<CompanionChatTargetChangedPayload>();
  const themeChanged = createTopic<{ readonly theme: "dark" | "light" } | "dark" | "light">();
  const localeChanged = createTopic<{ readonly locale: string } | string>();
  const commodoreGiftsChanged = createTopic<{ readonly commodoreGifts: WorldCommodoreGifts }>();
  const appearanceInvalidated = createTopic<{ readonly kind: CompanionAppearanceInvalidationKind }>();
  const pointerChanged = createTopic<CompanionPointerChangedPayload>();
  const summonRequested = createTopic<CompanionSummonRequestedPayload>();
  const layoutCommand = createTopic<CompanionLayoutCommandPayload>();
  const preferencesChanged = createTopic<{ readonly preferences: CompanionBehaviorPreferences }>();
  const powerPausedTopic = createTopic<{ readonly paused: boolean }>();

  const snapshotListeners = new Set<(snapshot: HarnessBridgeSnapshot) => void>();

  let lastConsoleTarget: HarnessBridgeSnapshot["lastConsoleTarget"] = null;
  let selectionRequests: HarnessSelectionRecord[] = [];
  let selectedCommodoreId: string | null = null;
  let chatAnchor: HarnessBridgeSnapshot["chatAnchor"] = null;
  let pointerPassthrough = true;
  let lastExternalPointer: CompanionPointerChangedPayload | null = null;
  let commodoreGifts: WorldCommodoreGifts = {};
  let actorPositions: Readonly<Record<string, CompanionSavedActorPosition>> = {};
  let preferences: CompanionBehaviorPreferences = { ...DEFAULT_COMPANION_BEHAVIOR_PREFERENCES };
  let displays: readonly CompanionDisplayDescriptor[] = options.displays ?? DEFAULT_HARNESS_DISPLAYS;
  let currentWorkArea: CompanionWorkArea = { ...options.workArea };
  let powerPaused = false;

  const getSnapshot = (): HarnessBridgeSnapshot => ({
    lastConsoleTarget,
    selectionRequests: [...selectionRequests],
    selectionCount: selectionRequests.length,
    lastSelectedCommodoreId:
      selectionRequests.length > 0 ? selectionRequests[selectionRequests.length - 1]!.commodoreId : null,
    selectedCommodoreId,
    chatAnchor,
    pointerPassthrough,
    lastExternalPointer,
    commodoreGifts,
    actorPositions,
    preferences,
    displays,
    powerPaused,
  });

  const notifySnapshot = (): void => {
    const snap = getSnapshot();
    for (const listener of [...snapshotListeners]) {
      listener(snap);
    }
  };

  const bootstrap: CompanionOverlayBootstrapData = {
    document: "companion-overlay",
    platform: "darwin",
    locale: options.locale,
    theme: options.theme,
    enabled: true,
    mainWindowVisible: false,
    homeConnectionId,
    connections: options.connections,
    displays,
    paused: powerPaused,
    workArea: { ...options.workArea },
    chatOpen: false,
    selectedCommodoreId: null,
    overlayVisible: true,
    commodoreGifts,
    preferences,
  };

  const emitChatTargetChanged = (payload: CompanionChatTargetChangedPayload): void => {
    selectedCommodoreId = payload.open ? payload.commodoreId : null;
    if (payload.open && payload.commodoreId && payload.anchor) {
      chatAnchor = {
        commodoreId: payload.commodoreId,
        displayLabel: payload.displayLabel ?? payload.commodoreId,
        x: Math.round(payload.anchor.x),
        y: Math.round(payload.anchor.y),
      };
    } else {
      chatAnchor = null;
    }
    chatTargetChanged.emit(payload);
    notifySnapshot();
  };

  const emitPointerChanged = (payload: CompanionPointerChangedPayload): void => {
    lastExternalPointer = payload;
    pointerChanged.emit(payload);
    notifySnapshot();
  };

  const bridge: CompanionOverlayBridgeApi = {
    bootstrap,
    companion: {
      async setPointerPassthrough(args) {
        const next = Boolean(args.passthrough);
        if (pointerPassthrough !== next) {
          pointerPassthrough = next;
          notifySnapshot();
        }
        return { ok: true, passthrough: next };
      },
      async openMainWindow(args) {
        lastConsoleTarget = args;
        notifySnapshot();
        return { ok: true };
      },
      async selectCommodore(args) {
        const seq = selectionRequests.length + 1;
        const connId = args.connectionId ?? homeConnectionId;
        const record: HarnessSelectionRecord = {
          seq,
          commodoreId: args.commodoreId,
          ...(args.admiral ? { admiral: true } : {}),
          connectionId: connId,
          ...(args.taskforceId ? { taskforceId: args.taskforceId } : {}),
          displayLabel: args.displayLabel ?? args.commodoreId ?? "",
          anchor: {
            x: Math.round(args.anchor.x),
            y: Math.round(args.anchor.y),
          },
          nearbyAnchors: args.nearbyAnchors,
          openAsk: args.openAsk,
          openMode: args.openMode,
          targetId: args.targetId,
          at: Date.now(),
        };
        selectionRequests = [...selectionRequests, record];
        emitChatTargetChanged({
          open: true,
          commodoreId: args.commodoreId,
          ...(args.admiral ? { admiral: true } : {}),
          connectionId: connId,
          anchor: record.anchor,
          displayLabel: record.displayLabel,
          openAsk: args.openAsk,
        });
        return { ok: true, record };
      },
      async saveActorPosition(args) {
        const key = args.connectionId && args.connectionId !== homeConnectionId
          ? `${args.connectionId}::${args.commodoreId}`
          : args.commodoreId;
        actorPositions = {
          ...actorPositions,
          [key]: {
            xRatio: args.xRatio,
            yRatio: args.yRatio,
            snappedEdge: args.snappedEdge,
            ...(args.pinned !== undefined ? { pinned: args.pinned } : {}),
          },
        };
        notifySnapshot();
        return { ok: true };
      },
      async gatherToEdge() {
        layoutCommand.emit({ command: "gather-to-edge" });
        return { ok: true };
      },
      async resetPositions() {
        actorPositions = {};
        notifySnapshot();
        layoutCommand.emit({ command: "reset-positions" });
        return { ok: true };
      },
      async setPreferences(patch) {
        preferences = { ...preferences, ...patch };
        preferencesChanged.emit({ preferences });
        notifySnapshot();
        return { ok: true, preferences };
      },
      async selectDisplay(args) {
        if (!displays.some((d) => d.id === args.displayId)) return { ok: true };
        displays = displays.map((d) => ({ ...d, active: d.id === args.displayId }));
        displayChanged.emit({ workArea: { ...currentWorkArea }, displays });
        notifySnapshot();
        return { ok: true };
      },
    },
    on: {
      companionSummonRequested: summonRequested.subscribe,
      companionStateChanged: stateChanged.subscribe,
      companionDisplayChanged: displayChanged.subscribe,
      companionChatTargetChanged: chatTargetChanged.subscribe,
      companionThemeChanged: themeChanged.subscribe,
      companionLocaleChanged: localeChanged.subscribe,
      companionCommodoreGiftsChanged: commodoreGiftsChanged.subscribe,
      companionAppearanceInvalidated: appearanceInvalidated.subscribe,
      companionPointerChanged: pointerChanged.subscribe,
      companionLayoutCommand: layoutCommand.subscribe,
      companionPreferencesChanged: preferencesChanged.subscribe,
      companionPowerPaused: powerPausedTopic.subscribe,
    },
  };

  return {
    bridge,
    emitPointerChanged,
    emitDisplayChanged(workArea, nextDisplays) {
      currentWorkArea = { ...workArea };
      if (nextDisplays !== undefined) {
        displays = nextDisplays;
      }
      displayChanged.emit({ workArea: { ...workArea }, displays });
      notifySnapshot();
    },
    emitPowerPaused(paused) {
      powerPaused = paused;
      powerPausedTopic.emit({ paused });
      notifySnapshot();
    },
    emitThemeChanged(theme) {
      themeChanged.emit({ theme });
    },
    emitLocaleChanged(locale) {
      localeChanged.emit({ locale });
    },
    summon() { summonRequested.emit({ lastCommodoreId: getSnapshot().lastSelectedCommodoreId }); },
    emitChatTargetChanged,
    emitStateChanged(payload) {
      selectedCommodoreId = payload.chatOpen ? payload.selectedCommodoreId : null;
      if (!payload.chatOpen) {
        chatAnchor = null;
      }
      stateChanged.emit(payload);
      notifySnapshot();
    },
    emitCommodoreGiftsChanged(nextGifts) {
      const sanitized = sanitizeWorldCommodoreGifts(nextGifts);
      commodoreGifts = sanitized;
      commodoreGiftsChanged.emit({ commodoreGifts: sanitized });
      notifySnapshot();
    },
    emitAppearanceInvalidated(kind) {
      appearanceInvalidated.emit({ kind });
    },
    emitLayoutCommand(command) {
      if (command === "reset-positions") {
        actorPositions = {};
        notifySnapshot();
      }
      layoutCommand.emit({ command });
    },
    getSnapshot,
    subscribeSnapshot(listener) {
      snapshotListeners.add(listener);
      return () => {
        snapshotListeners.delete(listener);
      };
    },
    resetRecords() {
      lastConsoleTarget = null;
      selectionRequests = [];
      selectedCommodoreId = null;
      chatAnchor = null;
      pointerPassthrough = true;
      lastExternalPointer = null;
      commodoreGifts = {};
      actorPositions = {};
      preferences = { ...DEFAULT_COMPANION_BEHAVIOR_PREFERENCES };
      displays = options.displays ?? DEFAULT_HARNESS_DISPLAYS;
      powerPaused = false;
      commodoreGiftsChanged.emit({ commodoreGifts: {} });
      preferencesChanged.emit({ preferences });
      powerPausedTopic.emit({ paused: false });
      notifySnapshot();
    },
  };
}
