import {
  StrictMode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
  type RefObject,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { bindConsoleAreaElement, bindConsoleAreaPopupRoot } from "@fleet-console/ui/console-area";
import { setPopupLayerFallbackWarning } from "@fleet-console/ui/popup-layer";
import { MODEL_ROSTER_CHANGED_CHANNEL, type ModelRosterTarget } from "@fleet-console/protocol/features/models/shared/models";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import { ADMIRAL_API_PATHS } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { AdmiralTalk, AdmiralTalkEvent } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import type { AdmiralWaysPlacement, CompanionBounds, CompanionPlacementAnchor } from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

import "../styles/theme.css";
import "../styles/layout.css";
import "../styles/components.css";
import "../../../../features/commodore/client/commodore.css";
import "../../../../features/objectives/client/objectives.css";
import "../../../../features/quota/client/quota.css";
import "./companion-chat.css";

import type { DesktopCompanionMainWindowScreen, DeviceStorage, ScreenHandle, ScreenSlots, ServerEventStream } from "../../../../slots/index.js";
import { installCommodoreBoard } from "../../../../features/commodore/client/board.js";
import { installTaskforces, refreshTaskforces } from "../../../../features/commodore/client/taskforce/state.js";
import { connectWorldStoreEvents } from "../../../../features/the-world/client/world-store.js";
import { registerAdmiralContextRail } from "../../../../features/admiral/client/admiral-context-rail.js";
import { registerCommodoreContextRail } from "../../../../features/commodore/client/commodore-context-rail.js";
import { CommodoreCreateModal } from "../../../../features/commodore/client/commodore-create-modal.js";
import { installAdmiralState, readAdmiralSnapshot, useAdmiralSnapshot } from "../../../../features/admiral/client/admiral-state.js";
import { prewarmAdmiral3D } from "../../../../features/admiral/client/admiral-3d-renderer.js";
import type { AdmiralAvatarProps } from "../../../../features/admiral/client/admiral-avatar.js";
import { AdmiralDeck } from "../../../../features/admiral/client/deck/admiral-deck.js";
import { bindFlowWindow, closeCommandBoard, toggleCommandBoard, useCommandBoardOpen } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { OBJECTIVE_ARCHIVE_CHANGED_EVENT } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import { refreshObjectiveArchive } from "../integration/objective-archive.js";
import { matchesShortcutCommand } from "../integration/shortcut-bindings.js";
import { CompanionAdmiralChat, useQuickHeight } from "./companion-admiral.js";
import { pictureOf } from "./companion-partner-header.js";
import { avatarSpotIn, CompanionChatHop, type ChatAvatarHopPhase, type ChatHopStand } from "./companion-chat-hop.js";
import { CompanionKeyboardWays } from "./companion-keyboard-ways.js";
import { useCardMoves, useWidened } from "./companion-chat-card.js";
import { startsChatMove } from "./companion-chat-drag.js";
import { CompanionChatControls, type CompanionChatResize } from "./companion-chat-edges.js";
import { CompanionObjectiveMenu } from "./companion-objective-menu.js";
import { handleAdmiralChatEscape } from "./companion-chat-escape.js";
import { createAdmiralTalkStore, type AdmiralTalkStore } from "./companion-chat-target.js";
import { COMMODORE_SURFACE_ID, connectCommodoreConversation } from "../../../../features/commodore/client/commodore-conversation.js";
import { OPEN_MODELS_PAGE_EVENT } from "../../../../features/commodore/client/commodore-conversation-nav.js";
import {
  installCommodoreList,
  readCommodoreList,
  refreshCommodoreList,
  subscribeCommodoreList,
  waitForInflightCommodoreListRefresh,
} from "../../../../features/commodore/client/commodore-list.js";
import {
  loadModelRoster,
  readModelRoster,
  refreshModelRoster,
  rosterModelOptions,
  subscribeModelRoster,
} from "../../../../features/models/client/model-roster-store.js";
import {
  commodoreBoardOf,
  commodoreRevision,
  installCommodoreState,
  loadCommodore,
  noteCommodoreLanguage,
  openAsks,
  readCommodore,
  subscribeCommodore,
} from "../../../../features/commodore/client/commodore-state.js";
import type { CommodoreClientDeps } from "../../../../features/commodore/client/deps.js";
import type { CommodoreClientHost, CommodoreClientSnapshot } from "../../../../features/commodore/shared/contracts/client.js";
import {
  commodoreBoard as objectivesCommodoreBoard,
  installCommodoreHost,
} from "../../../../features/objectives/client/board-commodore.js";
import type { ObjectivesClientDeps } from "../../../../features/objectives/client/deps.js";
import { ObjectiveLinkOpenProvider } from "../../../../features/objectives/client/link-text.js";
import {
  finishedObjectives,
  installObjectiveState,
  readBoard,
} from "../../../../features/objectives/client/objectives-state.js";
import { objectivesClusterSource } from "../../../../features/objectives/client/clusters.js";
import { installLaunchRoster } from "../../../../features/objectives/client/launch-control.js";
import { registerObjectiveDetailOpener } from "../../../../features/objectives/client/unified-detail-nav.js";
import type { CommodoreBoardClient } from "../../../../features/objectives/shared/commodore-board-client.js";
import {
  AgentConversation,
  AgentDecisionCard,
} from "../../../../features/execution/client/agent/index.js";
import { startAgentConnection } from "../../../../features/execution/client/agent/connection.js";
import {
  bindGroupClusterSource,
  GroupClusterProvider,
  installGroupTimeline,
} from "../../../../features/execution/client/agent/chat/group-timeline-store.js";
import { registerObjectiveContextRail } from "../../../../features/execution/client/agent/chat/group/context-rail.js";
import { installObjectiveViewState } from "../../../../features/execution/client/objective-view-state.js";
import { ComposerTopEntriesProvider } from "../../../../features/execution/client/agent/chat/composer-top-entries.js";
import { OpenUIHttpsContext } from "../../../../features/execution/client/agent/openui-boundary.js";
import { installQuotaClient, quotaClient } from "../../../../features/quota/client/index.js";
import { notifyQuotaSummaryReconnect } from "../../../../features/quota/client/summary-store.js";
import { QuotaSignInHost } from "../../../../features/quota/client/sign-in-host.js";
import { createSettingsDocumentApi } from "../../../../features/settings/client/document-api.js";
import {
  applyExternalMotion,
  ensureDisplaySettingsLoaded,
  getGlobalSettingsStoreState,
  loadGlobalSettings,
  subscribe as subscribeGlobalSettings,
  useDeviceDisplaySettingsStore,
} from "../../../../features/settings/client/global-settings-store.js";
import "../../../../features/workspace/client/conversation/conversation.css";
import { publishConversationClusters } from "../../../../features/workspace/client/conversation/conversation-slots.js";
import {
  closeConversationSurface,
  getConversationSurface,
  openConversationSurface,
  subscribeConversationSurface,
} from "../../../../features/workspace/client/conversation/conversation-surface-store.js";
import { companionNavigation } from "./companion-navigation.js";
import type { CompanionChatEvents } from "./companion-notice-cards.js";
import { setDeviceLocale, useConsoleLocale } from "../i18n/index.js";
import { bindViewModeLayoutPolicy } from "../integration/view-mode-store.js";
import { UnifiedMediaViewerHost } from "../chrome/media-viewer/unified-media-viewer.js";
import { resetUnifiedViewer } from "../chrome/media-viewer/unified-media-viewer-store.js";
import { fetchObjectiveRecords } from "../integration/api.js";
import { bindConsoleRouteBase } from "../integration/console-location.js";
import { createClientCapabilities } from "../integration/http-capabilities.js";
import { observeStateMotion } from "../integration/state-motion.js";
import { FeatureRegistryProvider, partialFeatureRegistry } from "../integration/feature-registry-context.js";
import { readObjectiveSummaries } from "../integration/objective-summaries.js";
import { ScreenPopupLayerProvider } from "../integration/screen-popup-layer.js";
import {
  clearObjectiveRuntime,
  getState,
  hydrateServerObjectiveRecords,
  setActiveTheme,
  setObjectiveRuntime,
  setObjectiveRuntimeHydration,
  subscribe as subscribeConsoleStore,
} from "../integration/store.js";
import { getServerStorePresence } from "../runtime/server-presence.js";
import { ConversationPresenceSurface, ScreenRuntimeProvider, useActiveServerStore, useSlotValue } from "../runtime/screen-context.js";
import { bindScreenRuntimeHost } from "../runtime/screen-runtime.js";
import { createScreenStorage } from "../runtime/screen-storage.js";
import { bindActiveServerController, createActiveServerController } from "../runtime/server-bucket.js";
import { ConnectionSwitchedError, createServerStoreRegistry, type ServerStore } from "../runtime/server-store.js";
import { resetUnmigratedStoresForConnectionSwitch } from "../runtime/store-classification.js";

export type CompanionChatTheme = "dark" | "light";
export type CompanionChatLocale = "en" | "ko";

/** 콘솔 본 창에서 열 것. 비우면 그 서버의 콘솔만 연다. */
export interface CompanionMainWindowTarget {
  readonly connectionId?: string;
  readonly commodoreId?: string;
  readonly objectiveId?: string;
  readonly askId?: string;
  readonly screen?: DesktopCompanionMainWindowScreen;
}

export interface CompanionQuickSize {
  readonly height: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  /** 이 높이의 카드가 화면에 그려졌다. */
  readonly drawn: boolean;
  /** 카드 밖에 띄운 말풍선 각각의 자리(창 왼쪽 위 DIP). */
  readonly bubbles?: readonly CompanionBounds[];
  /** 움직임 중 출발·도착·사라지는 말풍선까지 포함한 표시 영역(창 왼쪽 위 DIP). */
  readonly bubbleVisuals?: readonly CompanionBounds[];
}

/** 콘솔 창에서 넘긴 플로우 열기·닫기 요청. `nonce`가 바뀔 때마다 적용한다. */
export interface CompanionFlowRequestTarget {
  readonly nonce: number;
  readonly action?: "open" | "leave";
  readonly connectionId?: string;
  readonly commodoreId?: string;
  readonly searchQuery?: string;
  readonly clearCommodoreFilter?: boolean;
  readonly whole?: boolean;
  readonly direct?: boolean;
}

/** 창을 가진 쪽이 정한 상태. */
export interface CompanionChatTarget {
  readonly talk: AdmiralTalk;
  readonly connectionId: string | null;
  /** 투명한 창 안에서 카드가 설 자리. */
  readonly card: CompanionBounds;
  /** 퀵 입력 카드 기준으로 제독이 서 있는 쪽. 말풍선 정렬과 꼬리 방향에 쓴다. */
  readonly quickSide?: "left" | "right" | "center";
  /** 퀵 입력이 닫히며 물러나는 중이다. */
  readonly quickClosing?: boolean;
  /** 접힌 퀵 입력의 카드가 제독 곁의 말과 이어지는 중이다. */
  readonly folding?: boolean;
  /** 키보드로 펴는 두 갈래가 설 자리. 퀵 입력일 때만 있다. */
  readonly ways?: AdmiralWaysPlacement | null;
  /** `card`가 여기서 잰 높이로 정해졌다. */
  readonly measured?: boolean;
  /** 작전 입안의 갑판이 설 자리. */
  readonly deck?: CompanionDeckPlace | null;
  /** 채팅 여닫기 아바타 이동 정보. */
  readonly hop?: CompanionChatHopPlace | null;
  /** 카드를 잠시 크게 펼칠 수 있거나(`can`) 펼쳐 두었다(`on`). */
  readonly enlarge?: "can" | "on" | null;
  /** 콘솔에서 보낸 플로우 요청. */
  readonly flowRequest?: CompanionFlowRequestTarget | null;
}

export interface CompanionChatHopPlace {
  readonly phase: ChatAvatarHopPhase;
  readonly seq: number;
  readonly area: CompanionBounds;
  readonly anchor: CompanionPlacementAnchor | null;
}

export interface CompanionChatHopEvent {
  readonly phase: "leaving" | "drawn" | "landed" | "gone";
  readonly seq: number;
}

export interface CompanionChatMoveEvent {
  readonly x: number;
  readonly y: number;
  readonly phase: "start" | "move" | "end";
  readonly dragging?: true;
}

/** 창은 작업 영역을 모두 덮는다. */
export interface CompanionDeckPlace {
  readonly area: CompanionBounds;
  readonly anchor: CompanionPlacementAnchor | null;
  readonly from?: CompanionBounds;
}

export interface CompanionDeckShape {
  /** 누를 수 있는 자리. 창 왼쪽 위에서 잰다. */
  readonly rects: readonly CompanionBounds[];
  readonly moving: boolean;
  readonly anchor?: CompanionPlacementAnchor;
  readonly dragging?: true;
  /** 갑판에 선 제독이 그려졌다. */
  readonly drawn?: true;
  readonly gone?: true;
}

type OpenMainWindow = (target: CompanionMainWindowTarget) => void;

export interface CompanionChatOptions {
  readonly initialTarget: CompanionChatTarget;
  /** CSS 한 픽셀이 창에서 차지하는 길이(DIP). */
  readonly getZoomFactor?: () => number;
  readonly initialTheme?: CompanionChatTheme;
  readonly initialLocale?: string;
  /** 이 창에서 일어난 일. 창을 가진 쪽이 공용 규칙을 돌려 `setTarget`으로 돌려준다. */
  readonly onTalk: (event: AdmiralTalkEvent) => void;
  /** 퀵 입력의 높이나, 카드 밖으로 편 목록이 넘친 만큼이 바뀌었다. */
  readonly onQuickSize?: (size: CompanionQuickSize) => void;
  /** 갑판의 모양이 바뀌었거나, 갑판째 옮겼거나, 다 내려갔다. */
  readonly onDeck?: (shape: CompanionDeckShape) => void;
  /** 카드의 변이나 모서리를 끌고 있다. */
  readonly onResize?: (resize: CompanionChatResize) => void;
  /** 카드를 끌어 옮기고 있다. */
  readonly onMove?: (move: CompanionChatMoveEvent) => void;
  /** 플로우를 보는 동안 카드를 키우거나 되돌린다. */
  readonly onEnlarge?: (on: boolean) => void;
  /** 채팅 여닫기 아바타 이동이 그려졌거나, 도착했거나, 돌아갔다. `leaving`은 떠 있던 제독이 선 자세로 돌아온 뒤에, `drawn`은 내린 뒤에 끝나는 약속을 돌려줄 수 있다. */
  readonly onChatHop?: (hop: CompanionChatHopEvent) => void | Promise<unknown>;
  /** 글을 받을 준비가 됐거나, 받을 입력창이 없다고 정해졌다. 창을 처음 보일 때다. 여러 번 불릴 수 있다. */
  readonly onReady?: () => void;
  /** 플로우 화면이 열리거나 닫힐 때 호스트에 알린다. */
  readonly onFlowOpenChange?: (open: boolean) => void;
  readonly onOpenMainWindow: OpenMainWindow;
  /** 다른 서버의 제독으로 옮겨 달라고 했다. 받은 쪽이 `setTarget`으로 바꾼다. 없으면 바꿀 길이 없으므로 서버 줄을 세우지 않는다. */
  readonly onSelectServer?: (connectionId: string) => void;
}

export interface CompanionChatHandle extends ScreenHandle {
  setTarget(next: CompanionChatTarget): void;
  setTheme(theme: CompanionChatTheme): void;
  setLocale(locale: string): void;
}

/** 별도 창 문서가 대상과 함께 들고 있는 것. */
interface CompanionWindowState {
  readonly card: CompanionBounds;
  readonly quickSide: "left" | "right" | "center";
  readonly quickClosing: boolean;
  readonly folding: boolean;
  readonly waysPlacement: AdmiralWaysPlacement | null;
  readonly measured: boolean;
  readonly deck: CompanionDeckPlace | null;
  readonly hop: CompanionChatHopPlace | null;
  readonly enlarge: "can" | "on" | null;
  readonly flowRequest: CompanionFlowRequestTarget | null;
  readonly theme: CompanionChatTheme;
  readonly locale: CompanionChatLocale;
  readonly connection: "connecting" | "live" | "offline";
}

type CompanionUiStore = AdmiralTalkStore<CompanionWindowState>;

function normalizeLocale(raw: string | undefined): CompanionChatLocale {
  return typeof raw === "string" && raw.toLowerCase().startsWith("ko") ? "ko" : "en";
}

interface CompanionSseHub {
  subscribe(channel: string, listener: (payload: unknown) => void): () => void;
  onReconnect(listener: () => void): () => void;
  /** 다른 서버를 보다가 전에 본 서버로 돌아와 연결됐다. 그동안의 소식은 다시 오지 않는다. */
  onReturn(listener: () => void): () => void;
  connect(store: ServerStore | null): void;
  dispose(): void;
}

/**
 * Lightweight realtime event consumer bound strictly to the home server's unified `events()`
 * stream. Delivers `commodore` channel frames and theater-change list refreshes directly to
 * `installCommodoreList` / `installCommodoreState` without polling unrelated main-window resources.
 */
function createCompanionSseHub(
  onConnectionState: (state: "connecting" | "live" | "offline") => void,
  options?: { readonly displayOnly?: boolean },
): CompanionSseHub {
  const channelListeners = new Map<string, Set<(payload: unknown) => void>>();
  const reconnectListeners = new Set<() => void>();
  const returnListeners = new Set<() => void>();
  const visited = new WeakSet<ServerStore>();
  let returning = false;
  let activeStore: ServerStore | null = null;
  let activeStream: ServerEventStream | null = null;
  let streamCleanups: Array<() => void> = [];
  let statusCleanup: (() => void) | null = null;
  let hasOpenedOnce = false;
  let needsReconnectNotify = false;
  let disposed = false;

  const attachedChannels = new Set<string>();

  const attachChannel = (channel: string): void => {
    if (!activeStream || attachedChannels.has(channel)) return;
    attachedChannels.add(channel);
    const stream = activeStream;
    const off = stream.on(channel, (rawData) => {
      if (disposed || activeStream !== stream) return;
      let payload: unknown;
      try {
        payload = JSON.parse(rawData);
      } catch {
        return;
      }
      for (const listener of [...(channelListeners.get(channel) ?? [])]) {
        try {
          listener(payload);
        } catch {
          /* isolate individual channel listener errors */
        }
      }
    });
    streamCleanups.push(off);
  };

  const closeStream = (): void => {
    for (const cleanup of streamCleanups) {
      try { cleanup(); } catch { /* ignore */ }
    }
    streamCleanups = [];
    attachedChannels.clear();
    if (activeStream) {
      try { activeStream.close(); } catch { /* ignore */ }
      activeStream = null;
    }
  };

  const openStreamFor = (store: ServerStore): void => {
    if (disposed || activeStore !== store || activeStream !== null) return;
    const connStatus = store.connection.status.get();
    if (connStatus !== "open" && connStatus !== "reconnecting") return;

    const stream = store.events();
    activeStream = stream;
    if (!options?.displayOnly) {
      streamCleanups.push(getServerStorePresence(store).attach(stream));
    }
    for (const channel of channelListeners.keys()) {
      attachChannel(channel);
    }

    if (!options?.displayOnly) {
      for (const ev of ["registered", "forgotten", "restored", "updated"] as const) {
        streamCleanups.push(
          stream.on(`theater:${ev}`, () => {
            if (disposed || activeStore !== store) return;
            void refreshCommodoreList(store).catch(() => undefined);
          }),
        );
      }
    }

    const syncStreamState = (): void => {
      if (disposed || activeStream !== stream) return;
      const state = stream.state.get();
      if (state === "open") {
        onConnectionState("live");
        if (needsReconnectNotify) {
          needsReconnectNotify = false;
          for (const listener of [...reconnectListeners]) {
            try { listener(); } catch { /* ignore */ }
          }
        } else if (returning) {
          // 바꾸는 순간 시작한 목록 읽기와 겹쳐 두 번 읽지 않도록, 전환이 끝난 뒤에 알린다.
          queueMicrotask(() => {
            if (disposed || activeStream !== stream) return;
            for (const listener of [...returnListeners]) {
              try { listener(); } catch { /* ignore */ }
            }
          });
        }
        returning = false;
        hasOpenedOnce = true;
        return;
      }
      if (state === "connecting") {
        if (hasOpenedOnce) needsReconnectNotify = true;
        onConnectionState("connecting");
        return;
      }
      if (hasOpenedOnce) needsReconnectNotify = true;
      onConnectionState("offline");
    };

    streamCleanups.push(stream.state.subscribe(syncStreamState));
    syncStreamState();
  };

  return {
    subscribe(channel, listener) {
      let set = channelListeners.get(channel);
      if (!set) {
        set = new Set();
        channelListeners.set(channel, set);
      }
      set.add(listener);
      attachChannel(channel);
      return () => {
        set?.delete(listener);
        if (set && set.size === 0) channelListeners.delete(channel);
      };
    },
    onReconnect(listener) {
      reconnectListeners.add(listener);
      return () => { reconnectListeners.delete(listener); };
    },
    onReturn(listener) {
      returnListeners.add(listener);
      return () => { returnListeners.delete(listener); };
    },
    connect(store) {
      if (disposed || store === activeStore) return;
      statusCleanup?.();
      statusCleanup = null;
      closeStream();
      activeStore = store;
      hasOpenedOnce = false;
      needsReconnectNotify = false;
      returning = store !== null && visited.has(store);
      if (store) visited.add(store);
      if (!store) {
        onConnectionState("offline");
        return;
      }
      const handleStatus = (): void => {
        if (disposed || activeStore !== store) return;
        const status = store.connection.status.get();
        if (status === "open" || status === "reconnecting") {
          openStreamFor(store);
        } else {
          if (hasOpenedOnce) needsReconnectNotify = true;
          closeStream();
          onConnectionState(status === "connecting" ? "connecting" : "offline");
        }
      };
      statusCleanup = store.subscribeStatus(() => handleStatus());
      handleStatus();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      statusCleanup?.();
      statusCleanup = null;
      closeStream();
      activeStore = null;
      channelListeners.clear();
      reconnectListeners.clear();
      returnListeners.clear();
    },
  };
}

function blurFocusedElement(container: HTMLElement | null): void {
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return;
  if (container === null || container.contains(active)) {
    active.blur();
  }
}

function applyCompanionChatTheme(theme: CompanionChatTheme, locale: CompanionChatLocale): void {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    document.documentElement.dataset.viewMode = "desktop";
    document.documentElement.lang = locale;
  }
  setActiveTheme(theme);
  noteCommodoreLanguage(locale);
}

function parseExternalHttpUrl(rawHref: string | null | undefined): string | null {
  if (typeof rawHref !== "string" || rawHref.trim().length === 0) return null;
  try {
    const parsed = new URL(rawHref, typeof window !== "undefined" ? window.location.href : "https://localhost/");
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function companionStrings(locale: CompanionChatLocale) {
  return locale === "ko"
    ? {
        disconnectedTitle: "Fleet Console 연결이 닫혀 있습니다",
        disconnectedBody: "다시 연결하거나 메인 창을 열어 상태를 확인하세요.",
        reconnectLabel: "다시 연결",
        chatRegionLabel: "컴패니언 제독 채팅",
      }
    : {
        disconnectedTitle: "Fleet Console connection is closed",
        disconnectedBody: "Reconnect or open the main window to check its status.",
        reconnectLabel: "Reconnect",
        chatRegionLabel: "Companion Admiral chat",
      };
}

function CompanionDecisionCard(props: ComponentProps<typeof AgentDecisionCard>) {
  const commodoreId = props.commodoreId;
  // commodore-person-inbox's DecisionCard header already renders "Open objective" when the ask's
  // objective is present on the board or finished list. Strip the duplicate inner decision.open button.
  const hasHeaderOpenButton = Boolean(
    props.decision.open
    && commodoreId
    && (() => {
      const ask = openAsks(commodoreId).find((candidate) => candidate.id === props.decision.id);
      if (!ask?.objectiveId) return false;
      if (readBoard(commodoreId).objectives.some((obj) => obj.id === ask.objectiveId)) return true;
      return finishedObjectives(commodoreId).some((obj) => obj.id === ask.objectiveId);
    })(),
  );
  const decision = hasHeaderOpenButton ? { ...props.decision, open: undefined } : props.decision;
  return <AgentDecisionCard {...props} scrollQuestions decision={decision} />;
}

/** 카드 밖으로 펼치는 것들. 창은 이만큼을 더 누를 수 있게 둔다. */
const BESIDE = ".companion-admiral-ways[data-open]";
const OVERFLOWING = `.fc-unified-deck, .fc-composer-menu, .console-area-popup-root > *, ${BESIDE}`;

const actualSize = (): number => 1;

/** macOS는 창의 바깥 폭을 크기 알림보다 60ms쯤 늦게 바꾸고, 바꿨다고 알리지 않는다. */
const OUTER_WIDTH_LATE_MS = 200;

function subscribeWindowSize(notify: () => void): () => void {
  let late = 0;
  const onResize = (): void => {
    notify();
    window.clearTimeout(late);
    late = window.setTimeout(notify, OUTER_WIDTH_LATE_MS);
  };
  window.addEventListener("resize", onResize);
  return () => {
    window.clearTimeout(late);
    window.removeEventListener("resize", onResize);
  };
}

/** 콘솔 줌. 갑판의 창은 폭을 알고 있으니, 바깥 폭이 아직 옛것이면 그 폭으로 다시 잰다. */
function useZoomFactor(measure: () => number, windowWidth: number | null): number {
  const measured = useSyncExternalStore(subscribeWindowSize, measure);
  const settled = useRef(measured);
  useEffect(() => {
    const timer = window.setTimeout(() => { settled.current = measured; }, OUTER_WIDTH_LATE_MS * 2);
    return () => window.clearTimeout(timer);
  }, [measured]);
  if (windowWidth === null || window.outerWidth <= 0) return measured;
  const filled = measured * windowWidth / window.outerWidth;
  return Math.abs(filled - settled.current) < Math.abs(measured - settled.current) ? filled : measured;
}

function useQuickOverflow(
  shellRef: RefObject<HTMLElement | null>,
  active: boolean,
  height: number,
  zoom: number,
  placed: boolean,
  onSize: ((size: CompanionQuickSize) => void) | undefined,
): void {
  useEffect(() => {
    const shell = shellRef.current;
    if (!active || !shell || !onSize) return undefined;
    let told = "";
    let frame = 0;
    let drawn = false;
    const measure = (): void => {
      frame = 0;
      const card = shell.getBoundingClientRect();
      let top = 0;
      let right = 0;
      let bottom = 0;
      let left = 0;
      for (const element of shell.parentElement!.querySelectorAll(OVERFLOWING)) {
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        top = Math.max(top, card.top - box.top);
        bottom = Math.max(bottom, box.bottom - card.bottom);
        if (!element.matches(BESIDE)) continue;
        right = Math.max(right, box.right - card.right);
        left = Math.max(left, card.left - box.left);
      }
      const toDipRect = (left: number, top: number, right: number, bottom: number): CompanionBounds | null => {
        if (right <= left || bottom <= top) return null;
        const x = Math.max(0, Math.floor(left * zoom));
        const y = Math.max(0, Math.floor(top * zoom));
        return {
          x,
          y,
          width: Math.max(1, Math.ceil(right * zoom) - x),
          height: Math.max(1, Math.ceil(bottom * zoom) - y),
        };
      };
      const readTranslateY = (el: HTMLElement): number => {
        const raw = window.getComputedStyle(el).transform;
        if (!raw || raw === "none") return 0;
        if (typeof DOMMatrixReadOnly === "function") {
          try {
            const v = new DOMMatrixReadOnly(raw).m42;
            return Number.isFinite(v) ? v : 0;
          } catch {
            return 0;
          }
        }
        return 0;
      };
      const bubbles: CompanionBounds[] = [];
      const bubbleVisuals: CompanionBounds[] = [];
      let hasTransientVisual = false;
      const stack = shell.querySelector<HTMLElement>("[data-testid='companion-quick-bubbles']");
      const stackRect = stack?.getBoundingClientRect() ?? null;
      const stackShiftY = stack ? readTranslateY(stack) : 0;
      const stackRestingLeft = stackRect ? stackRect.left : 0;
      const stackRestingTop = stackRect ? stackRect.top - stackShiftY : 0;

      for (const bubble of shell.querySelectorAll<HTMLElement>("[data-companion-quick-hit]:not([data-exiting])")) {
        const currentBox = bubble.getBoundingClientRect();
        if (currentBox.width === 0 || currentBox.height === 0) continue;
        // 변환 전 도착 자리(resting)를 클릭 영역으로 삼고, 움직이는 중에는 출발·도착 자리를 모두 표시 영역에 넣어 잘림을 막는다.
        const resting = stackRect && bubble.offsetWidth > 0 && bubble.offsetHeight > 0
          ? toDipRect(
              stackRestingLeft + bubble.offsetLeft,
              stackRestingTop + bubble.offsetTop,
              stackRestingLeft + bubble.offsetLeft + bubble.offsetWidth,
              stackRestingTop + bubble.offsetTop + bubble.offsetHeight,
            )
          : toDipRect(currentBox.left, currentBox.top, currentBox.right, currentBox.bottom);
        const current = toDipRect(currentBox.left, currentBox.top, currentBox.right, currentBox.bottom);
        if (resting) {
          bubbles.push(resting);
          bubbleVisuals.push(resting);
        }
        if (current && resting && (
          Math.abs(current.x - resting.x) > 1
          || Math.abs(current.y - resting.y) > 1
          || Math.abs(current.width - resting.width) > 1
          || Math.abs(current.height - resting.height) > 1
        )) {
          hasTransientVisual = true;
          bubbleVisuals.push(current);
        }
      }
      for (const ghost of shell.querySelectorAll<HTMLElement>(".companion-quick-bubble[data-exiting='true']")) {
        const box = ghost.getBoundingClientRect();
        const rect = toDipRect(box.left, box.top - 16, box.right, box.bottom + 16);
        if (rect) {
          hasTransientVisual = true;
          bubbleVisuals.push(rect);
        }
      }
      // Windows는 창 모양 밖의 그림도 자른다. 질문을 펴고 접는 중에는 말풍선이 지나갈
      // 범위를 미리 확보하되, 클릭은 지금 보이는 말풍선에서만 받는다.
      const travel = Number(shell.querySelector<HTMLElement>("[data-quick-question-travel]")?.dataset.quickQuestionTravel);
      if (travel > 0 && stackRect && bubbles.length > 0) {
        const sweep = toDipRect(card.left, Math.min(card.top, stackRect.top) - travel,
          card.right, Math.max(card.bottom, stackRect.bottom) + travel);
        if (sweep) {
          hasTransientVisual = true;
          bubbleVisuals.push(sweep);
        }
      }
      const size: CompanionQuickSize = {
        height,
        top: Math.ceil(top * zoom),
        right: Math.ceil(right * zoom),
        bottom: Math.ceil(bottom * zoom),
        left: Math.ceil(left * zoom),
        drawn,
        ...(bubbles.length > 0 ? { bubbles } : {}),
        ...(hasTransientVisual && bubbleVisuals.length > 0 ? { bubbleVisuals } : {}),
      };
      const key = JSON.stringify(size);
      if (key === told) return;
      told = key;
      onSize(size);
    };
    const later = (): void => { frame ||= requestAnimationFrame(measure); };
    // 두 번째 그리기에 왔으면 제자리에 선 카드가 화면에 올랐다.
    let drawing = placed ? requestAnimationFrame(() => {
      drawing = requestAnimationFrame(() => {
        drawn = true;
        measure();
      });
    }) : 0;
    const changes = new MutationObserver(later);
    changes.observe(shell.parentElement!, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class", "style", "data-open", "data-exiting", "data-placement", "data-side", "data-quick-question-travel"],
    });
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(later);
    sizes?.observe(shell);
    const bubbleStack = shell.querySelector<HTMLElement>("[data-testid='companion-quick-bubbles']");
    if (bubbleStack) sizes?.observe(bubbleStack);
    shell.addEventListener("animationend", later, true);
    shell.addEventListener("transitionend", later, true);
    shell.addEventListener("fleet-quick-bubbles-settled", later, true);
    measure();
    return () => {
      changes.disconnect();
      sizes?.disconnect();
      shell.removeEventListener("animationend", later, true);
      shell.removeEventListener("transitionend", later, true);
      shell.removeEventListener("fleet-quick-bubbles-settled", later, true);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(drawing);
    };
  }, [active, height, zoom, onSize, placed, shellRef]);
}

const scaled = <T extends { readonly x: number; readonly y: number }>(box: T, zoom: number): T =>
  Object.fromEntries(Object.entries(box).map(([key, value]) => [key, typeof value === "number" ? value / zoom : value])) as T;

/** 이 창에는 모델 페이지가 없으므로 메인 창이 이 서버의 모델 페이지를 연다. 모델 칩의 「라우팅 풀 열기」와 갑판의 로그인이 쓴다. */
function useModelsInMainWindow(connectionId: string, onOpenMainWindow: OpenMainWindow): void {
  useEffect(() => {
    const onOpenModels = (event: Event): void => {
      const section = (event as CustomEvent<{ readonly section?: unknown } | null>).detail?.section;
      onOpenMainWindow({
        connectionId,
        screen: { surface: "models", ...(section === "pool" || section === "providers" ? { section } : {}) },
      });
    };
    window.addEventListener(OPEN_MODELS_PAGE_EVENT, onOpenModels);
    return () => window.removeEventListener(OPEN_MODELS_PAGE_EVENT, onOpenModels);
  }, [onOpenMainWindow, connectionId]);
}

/** 갑판과 제독, 자리를 옮기는 사령관처럼 그림자 폭보다 멀리 가는 움직임인가. */
const travels = (animation: Animation): boolean => "animationName" in animation
  ? animation.animationName === "admiral-deck-leave"
  : !("transitionProperty" in animation) || /^(?:left|top|width|height)$/u.test(String(animation.transitionProperty));

/** 작전 입안의 갑판. 창은 갑판이 닿을 자리 전체라, 그려진 곳만 누를 수 있게 모양을 알린다. */
function CompanionDeck({ store, place, open, theme, locale, zoom, popupRoot, standRef, onTalk, onDeck, onReady, onGone, onOpenMainWindow }: {
  readonly store: ServerStore;
  readonly place: CompanionDeckPlace;
  readonly open: boolean;
  readonly theme: CompanionChatTheme;
  readonly locale: CompanionChatLocale;
  readonly zoom: number;
  readonly popupRoot: RefObject<HTMLElement | null>;
  /** 갑판이 걷힐 때 선 제독의 모습을 남긴다. 채팅을 여는 비행이 이어받는다. */
  readonly standRef: RefObject<ChatHopStand | null>;
  readonly onTalk: (event: AdmiralTalkEvent) => void;
  readonly onDeck: ((shape: CompanionDeckShape) => void) | undefined;
  readonly onReady: (() => void) | undefined;
  readonly onGone: () => void;
  readonly onOpenMainWindow: OpenMainWindow;
}) {
  useModelsInMainWindow(store.id, onOpenMainWindow);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  useLayoutEffect(() => {
    const root = rootRef.current;
    return () => {
      // 접히며 닫힌 갑판의 제독은 이미 바탕화면으로 돌아갔다.
      if (!openRef.current) return;
      const star = root?.querySelector(".admiral-deck-star .admiral-avatar");
      const spot = star && root ? avatarSpotIn(star, root) : null;
      const picture = star && root ? pictureOf(star, root.ownerDocument) : null;
      standRef.current = spot && picture ? { picture, spot } : null;
    };
  }, [standRef]);
  const rects = useCallback((): CompanionBounds[] => {
    const found = [
      ...rootRef.current?.querySelectorAll<HTMLElement>(`[data-admiral-deck-hit], ${OVERFLOWING}`) ?? [],
      ...popupRoot.current?.children ?? [],
    ];
    return found.flatMap((element) => {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return [];
      const x = Math.max(0, Math.floor(box.left * zoom));
      const y = Math.max(0, Math.floor(box.top * zoom));
      return [{ x, y, width: Math.max(1, Math.ceil(box.right * zoom) - x), height: Math.max(1, Math.ceil(box.bottom * zoom) - y) }];
    });
  }, [popupRoot, zoom]);
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !open || !onDeck) return undefined;
    let told = "";
    let frame = 0;
    let quiet = 0;
    const measure = (): void => {
      frame = 0;
      // 숨쉬는 움직임은 끝나지 않는다. 끝나는 것만 다 멈출 때까지 다시 잰다.
      const settling = root.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running" && Number.isFinite(animation.effect?.getComputedTiming().endTime));
      // 말하며 까딱이는 것까지 세면 말이 오갈 때마다 화면 전체가 클릭을 막는다. 멀리 가는 움직임만 센다.
      const moving = settling.some(travels);
      const drawn = root.querySelector(".admiral-deck-star [data-star-frames], .admiral-deck-star [data-star-renderer=\"fallback\"]") !== null;
      const shape = { rects: rects(), moving, ...(drawn ? { drawn: true as const } : {}) };
      const key = JSON.stringify(shape);
      if (key !== told) {
        told = key;
        onDeck(shape);
      }
      window.clearTimeout(quiet);
      if (settling.length > 0 || !drawn) quiet = window.setTimeout(later, 60);
    };
    const later = (): void => { frame ||= requestAnimationFrame(measure); };
    const changes = new MutationObserver(later);
    changes.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "data-open", "data-drag", "data-sail", "data-admiral-deck-hit"] });
    const sizes = new ResizeObserver(later);
    sizes.observe(root);
    for (const element of root.querySelectorAll("[data-admiral-deck-hit]")) sizes.observe(element);
    root.addEventListener("scroll", later, true);
    measure();
    return () => {
      changes.disconnect();
      sizes.disconnect();
      root.removeEventListener("scroll", later, true);
      window.clearTimeout(quiet);
      cancelAnimationFrame(frame);
    };
  }, [onDeck, open, place, rects]);
  useEffect(() => { if (open) onReady?.(); }, [onReady, open]);
  const status = useSlotValue(store.connection.status);
  const lost = status === "closed" || status === "unauthorized" || status === "incompatible";
  useEffect(() => { if (open && lost) onTalk({ type: "planning", on: false }); }, [lost, onTalk, open]);
  const deck = useMemo(() => ({
    area: { width: place.area.width / zoom, height: place.area.height / zoom },
    anchor: place.anchor && scaled(place.anchor, zoom),
    from: place.from && scaled(place.from, zoom),
  }), [place, zoom]);
  const { x: screenX, y: screenY } = place.area;
  const onScreen = useMemo(() => ({ x: screenX, y: screenY, scale: zoom }), [screenX, screenY, zoom]);
  return (
    <div ref={rootRef} className="companion-deck">
      <AdmiralDeck
        {...deck}
        language={locale}
        tone={theme}
        open={open}
        onTalk={onTalk}
        onGone={onGone}
        onOpenFlow={() => onTalk({ type: "flow" })}
        onOpenConsole={() => onOpenMainWindow({})}
        onScreen={onScreen}
        onMove={onDeck && ((anchor, dragging) => onDeck({ rects: rects(), moving: true, ...(dragging ? { dragging: true } : {}), anchor: { ...place.anchor, x: Math.round(anchor.x * zoom), y: Math.round(anchor.y * zoom) } }))}
      />
    </div>
  );
}

const CHAT_CROSS_PX = 8;
const CHAT_CROSS_AGAIN_MS = 250;

function CompanionChatApp({
  getZoomFactor = actualSize,
  uiStore,
  sseHub,
  openExternal,
  onQuickSize,
  onDeck,
  onResize,
  onMove,
  onEnlarge,
  onChatHop,
  onReady,
  onFlowOpenChange,
  onOpenMainWindow,
  onSelectServer,
}: {
  readonly getZoomFactor: CompanionChatOptions["getZoomFactor"];
  readonly uiStore: CompanionUiStore;
  readonly sseHub: CompanionSseHub;
  readonly openExternal: (url: string) => void;
  readonly onQuickSize: ((size: CompanionQuickSize) => void) | undefined;
  readonly onDeck: ((shape: CompanionDeckShape) => void) | undefined;
  readonly onResize: ((resize: CompanionChatResize) => void) | undefined;
  readonly onMove: ((move: CompanionChatMoveEvent) => void) | undefined;
  readonly onEnlarge: ((on: boolean) => void) | undefined;
  readonly onChatHop: ((hop: CompanionChatHopEvent) => void | Promise<unknown>) | undefined;
  readonly onReady: (() => void) | undefined;
  readonly onFlowOpenChange: ((open: boolean) => void) | undefined;
  readonly onOpenMainWindow: OpenMainWindow;
  readonly onSelectServer: ((connectionId: string) => void) | undefined;
}) {
  const ui = useSyncExternalStore(uiStore.subscribe, uiStore.get, uiStore.get);
  const open = ui.form !== "away";
  const hopPlace = ui.hop;
  const admiralSnap = useAdmiralSnapshot();
  const lastAdmiralFaceRef = useRef<AdmiralAvatarProps>({ state: "idle", activity: null, attentionTone: "warn" });
  if (admiralSnap.state) {
    lastAdmiralFaceRef.current = {
      state: admiralSnap.state.star.state,
      activity: admiralSnap.state.run.step ?? null,
      attentionTone: admiralSnap.state.run.phase === "error" || admiralSnap.state.star.reason === "admiral_turn_error" ? "coral" : "warn",
    };
  }
  const displaySettings = useDeviceDisplaySettingsStore();
  const lightMotion = displaySettings.state?.lightMotion === true;
  const lowerUnfocusedFrameRate = displaySettings.state?.lowerUnfocusedFrameRate !== false;
  useEffect(() => observeStateMotion({ reduceMotion: lightMotion, lowerUnfocusedFrameRate }), [lightMotion, lowerUnfocusedFrameRate]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (lightMotion) root.dataset.reduceMotion = "on";
    else delete root.dataset.reduceMotion;
    return () => { delete root.dataset.reduceMotion; };
  }, [lightMotion]);
  const consoleLocale = useConsoleLocale();
  const locale: CompanionChatLocale = consoleLocale === "ko" ? "ko" : ui.locale;
  const activeServer = useActiveServerStore();
  const shellRef = useRef<HTMLDivElement | null>(null);
  const popupRootRef = useRef<HTMLDivElement | null>(null);
  const standRef = useRef<ChatHopStand | null>(null);
  const consoleAreaReleaseRef = useRef<(() => void) | null>(null);
  const popupRootReleaseRef = useRef<(() => void) | null>(null);
  const strings = companionStrings(locale);
  const quick = ui.form === "quick";
  /** 접히는 갑판은 다 내려갈 때까지 남는다. 그때의 자리를 쓴다. */
  const decking = ui.form === "deck";
  const [deckPlace, setDeckPlace] = useState<{ readonly server: ServerStore; readonly place: CompanionDeckPlace } | null>(null);
  if (decking && ui.deck && activeServer && deckPlace?.place !== ui.deck) setDeckPlace({ server: activeServer, place: ui.deck });
  else if (!decking && open && deckPlace) setDeckPlace(null);
  /** 닫히는 채팅은 제독 아바타가 돌아갈 때까지 흐려지며 제자리에 남는다. */
  const isTargetActive = activeServer !== null && (!ui.connectionId || activeServer.id === ui.connectionId);
  const [heldChat, setHeldChat] = useState<{ readonly server: ServerStore; readonly talk: AdmiralTalk; readonly card: CompanionBounds } | null>(null);
  const closingChat = !open && hopPlace?.phase === "close" && heldChat !== null;
  if (open && ui.form === "chat" && isTargetActive && activeServer) {
    const liveTalk: AdmiralTalk = {
      form: ui.form,
      words: ui.words,
      ways: ui.ways,
      openAsk: ui.openAsk,
      openPlan: ui.openPlan,
      openFlow: ui.openFlow,
      openComposer: ui.openComposer,
      notice: ui.notice,
      selectionNonce: ui.selectionNonce,
    };
    if (!heldChat || heldChat.server !== activeServer || heldChat.talk.selectionNonce !== liveTalk.selectionNonce || heldChat.talk.form !== liveTalk.form || heldChat.card !== ui.card) {
      setHeldChat({ server: activeServer, talk: liveTalk, card: ui.card });
    }
  } else if (heldChat && !open && (!hopPlace || hopPlace.phase !== "close")) {
    setHeldChat(null);
  }
  /** 닫히거나 제독 곁의 말로 이어지는 퀵 입력은 전환이 끝날 때까지 제자리에 남는다. */
  const [heldQuick, setHeldQuick] = useState<{
    readonly server: ServerStore;
    readonly talk: AdmiralTalk;
    readonly card: CompanionBounds;
    readonly side: "left" | "right" | "center";
  } | null>(null);
  const closingQuick = !open && ui.quickClosing && heldQuick !== null;
  const foldingQuick = !open && ui.folding && heldQuick !== null;
  if (open && ui.form === "quick" && isTargetActive && activeServer) {
    const liveTalk: AdmiralTalk = {
      form: ui.form,
      words: ui.words,
      ways: ui.ways,
      openAsk: ui.openAsk,
      openPlan: ui.openPlan,
      openFlow: ui.openFlow,
      openComposer: ui.openComposer,
      notice: ui.notice,
      selectionNonce: ui.selectionNonce,
    };
    if (
      !heldQuick
      || heldQuick.server !== activeServer
      || heldQuick.talk.selectionNonce !== liveTalk.selectionNonce
      || heldQuick.card !== ui.card
      || heldQuick.side !== ui.quickSide
    ) {
      setHeldQuick({ server: activeServer, talk: liveTalk, card: ui.card, side: ui.quickSide });
    }
  } else if (heldQuick && !open && !ui.quickClosing && !ui.folding) {
    setHeldQuick(null);
  }
  useLayoutEffect(() => {
    if (ui.form === "chat") return;
    standRef.current?.picture.remove();
    standRef.current = null;
  }, [ui.form]);
  // 창이 모두 물러난 뒤에 플로우를 접는다. 먼저 접으면 흐려지는 동안 대화가 비친다.
  const chatGone = ui.form !== "chat" && !closingChat;
  useEffect(() => { if (chatGone) closeCommandBoard(activeServer); }, [activeServer, chatGone]);
  // 다른 서버로 옮겼다 돌아오면 대화부터 보인다.
  useEffect(() => () => { if (activeServer) closeCommandBoard(activeServer); }, [activeServer]);
  const activeServerRef = useRef(activeServer);
  activeServerRef.current = activeServer;
  useEffect(() => bindFlowWindow({
    canShow: () => {
      const status = activeServerRef.current?.connection.status.get();
      return status === "open" || status === "reconnecting";
    },
    isShown: () => uiStore.get().form === "chat",
    show: () => { if (uiStore.get().form !== "chat") uiStore.send({ type: "flow" }); },
    close: () => uiStore.send({ type: "close" }),
  }), [uiStore]);
  // 크게 펼친 것은 플로우를 보는 동안뿐이다. 닫히는 창은 보던 크기 그대로 흐려진다.
  const flowOpen = useCommandBoardOpen() && ui.form === "chat";
  const enlargedChat = ui.enlarge === "on" && ui.form === "chat" && !flowOpen;
  useEffect(() => { if (enlargedChat) onEnlarge?.(false); }, [enlargedChat, onEnlarge]);
  useEffect(() => { onFlowOpenChange?.(flowOpen); }, [flowOpen, onFlowOpenChange]);
  const [quickHeight, setQuickHeight] = useState(0);
  if (!quick && quickHeight !== 0) setQuickHeight(0);
  // 카드와 단축키 메뉴의 자리는 창 기준(DIP), 화면에서 잰 높이와 넘침은 CSS px다.
  // 손잡이는 처음부터 화면 좌표(screenX/Y)의 차이를 보내므로 다시 환산하지 않는다.
  const zoom = useZoomFactor(getZoomFactor, deckPlace?.place.area.width ?? hopPlace?.area.width ?? null);
  const heightDip = Math.ceil(quickHeight * zoom);
  useQuickOverflow(shellRef, quick && heightDip > 0, heightDip, zoom, ui.measured && ui.card.height === heightDip, onQuickSize);
  const placed = open && (!quick || (quickHeight > 0 && ui.measured));
  // 갑판일 때는 껍데기가 창 전체다. 그 자리로, 또는 그 자리에서 미끄러지면 갑판과 카드가 화면 밖에서 날아온다.
  const moves = useCardMoves(placed && deckPlace === null, zoom);
  const widened = useWidened(ui.form);
  const [resizing, setResizing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const handleResize = (resize: CompanionChatResize): void => {
    setResizing(resize.phase !== "end");
    onResize?.(resize);
  };
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const hopPlaceRef = useRef(hopPlace);
  hopPlaceRef.current = hopPlace;
  const handleShellPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const shell = shellRef.current;
    const move = onMoveRef.current;
    if (!shell || !move || event.button !== 0 || uiStore.get().form !== "chat") return;
    if (!startsChatMove(event)) return;
    const { pointerId } = event;
    const readCursor = (ev: Pick<globalThis.PointerEvent, "clientX" | "clientY" | "screenX" | "screenY" | "pointerType">) => {
      const area = hopPlaceRef.current?.area;
      const scale = zoomRef.current;
      return area && ev.pointerType !== "touch"
        ? { x: (ev.screenX - area.x) / scale, y: (ev.screenY - area.y) / scale }
        : { x: ev.clientX, y: ev.clientY };
    };
    const startCursor = readCursor(event);
    const startCard = uiStore.get().card;
    const scale0 = zoomRef.current;
    const offsetX = startCursor.x - startCard.x / scale0;
    const offsetY = startCursor.y - startCard.y / scale0;
    let moved = false;
    let askedAt = 0;
    let latestX = startCard.x;
    let latestY = startCard.y;
    const onPointerMove = (next: globalThis.PointerEvent): void => {
      if (next.pointerId !== pointerId) return;
      if (next.buttons === 0) {
        onPointerUp(next);
        return;
      }
      const cursor = readCursor(next);
      if (!moved && Math.hypot(cursor.x - startCursor.x, cursor.y - startCursor.y) < 4) return;
      if (!moved) {
        moved = true;
        setDragging(true);
        move({ x: startCard.x, y: startCard.y, phase: "start" });
      }
      const curScale = zoomRef.current;
      latestX = Math.round((cursor.x - offsetX) * curScale);
      latestY = Math.round((cursor.y - offsetY) * curScale);
      const area = hopPlaceRef.current?.area;
      const areaW = area ? area.width / curScale : window.innerWidth;
      const areaH = area ? area.height / curScale : window.innerHeight;
      const pastEdge = next.pointerType !== "touch"
        && Math.max(-cursor.x, cursor.x - areaW, -cursor.y, cursor.y - areaH) >= CHAT_CROSS_PX;
      const canCross = pastEdge && next.timeStamp - askedAt >= CHAT_CROSS_AGAIN_MS;
      if (canCross) askedAt = next.timeStamp;
      move({ x: latestX, y: latestY, phase: "move", ...(canCross ? { dragging: true as const } : {}) });
    };
    const onPointerUp = (next: globalThis.PointerEvent): void => {
      if (next.pointerId !== pointerId) return;
      shell.removeEventListener("pointermove", onPointerMove);
      shell.removeEventListener("pointerup", onPointerUp);
      shell.removeEventListener("pointercancel", onPointerUp);
      shell.removeEventListener("lostpointercapture", onPointerUp);
      if (moved) {
        setDragging(false);
        move({ x: latestX, y: latestY, phase: "end" });
      }
    };
    try { shell.setPointerCapture(pointerId); } catch { /* 합성 이벤트 */ }
    shell.addEventListener("pointermove", onPointerMove);
    shell.addEventListener("pointerup", onPointerUp);
    shell.addEventListener("pointercancel", onPointerUp);
    shell.addEventListener("lostpointercapture", onPointerUp);
  }, [uiStore]);

  const bindShellRef = useCallback((node: HTMLDivElement | null) => {
    shellRef.current = node;
    consoleAreaReleaseRef.current?.();
    consoleAreaReleaseRef.current = node ? bindConsoleAreaElement(node) : null;
  }, []);

  const bindPopupRootRef = useCallback((node: HTMLDivElement | null) => {
    popupRootRef.current = node;
    popupRootReleaseRef.current?.();
    popupRootReleaseRef.current = node ? bindConsoleAreaPopupRoot(node) : null;
  }, []);

  useEffect(() => () => {
    consoleAreaReleaseRef.current?.();
    consoleAreaReleaseRef.current = null;
    popupRootReleaseRef.current?.();
    popupRootReleaseRef.current = null;
  }, []);

  useEffect(() => {
    sseHub.connect(activeServer);
  }, [activeServer, sseHub]);

  // Apply theme & locale synchronously before paint so light/dark switches never flash.
  useLayoutEffect(() => {
    applyCompanionChatTheme(ui.theme, ui.locale);
  }, [ui.theme, ui.locale]);

  useEffect(() => {
    if (open) return;
    resetUnifiedViewer();
    closeConversationSurface();
    blurFocusedElement(shellRef.current);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      // 콘솔의 ⌘B와 같은 단축키로 이 창의 플로우를 여닫는다. 갑판에서는 듣지 않는다.
      if (!event.defaultPrevented && uiStore.get().form !== "deck" && matchesShortcutCommand(event, "console.command-board")) {
        event.preventDefault();
        if (!event.repeat) toggleCommandBoard();
        return;
      }
      // 두 갈래만 접히고 입력창은 남을 수 있다. 초점은 정말 닫힌 뒤에 거둔다.
      handleAdmiralChatEscape(event, shellRef.current, popupRootRef.current, () => uiStore.send({ type: "close" }));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, uiStore]);

  useEffect(() => {
    // 창이 뜨기 전에 초점을 받은 입력칸은 입력기에 이어지지 않아 첫 글자의 조합이 시작되지 않는다. 창이 초점을 가진 뒤에 다시 준다.
    let composingEl: EventTarget | null = null;
    const onCompositionStart = (event: CompositionEvent): void => { composingEl = event.target; };
    const onCompositionEnd = (event: CompositionEvent): void => { if (composingEl === event.target) composingEl = null; };
    const onFocusOut = (event: FocusEvent): void => { if (composingEl === event.target) composingEl = null; };
    const onWindowFocus = (): void => {
      const input = document.activeElement;
      if (!(input instanceof HTMLElement) || !input.isContentEditable) return;
      // 조합 중에 선택 범위를 거두고 초점을 뺐다 다시 주면 조합이 끊기고 커서가 맨 앞으로 튄다.
      if (composingEl === input) return;
      // 창보다 먼저 놓인 커서는 맨 앞에 있다. 입력칸이 떠나며 그 자리를 기억하지 않게 거둔다.
      window.getSelection()?.removeAllRanges();
      input.blur();
      input.focus({ preventScroll: true });
    };
    document.addEventListener("compositionstart", onCompositionStart, true);
    document.addEventListener("compositionend", onCompositionEnd, true);
    document.addEventListener("focusout", onFocusOut, true);
    window.addEventListener("focus", onWindowFocus);
    return () => {
      document.removeEventListener("compositionstart", onCompositionStart, true);
      document.removeEventListener("compositionend", onCompositionEnd, true);
      document.removeEventListener("focusout", onFocusOut, true);
      window.removeEventListener("focus", onWindowFocus);
    };
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    // 카드 둘레의 그림자는 이 창에 있지만 사람에게는 바깥이다.
    const onPointerDown = (event: PointerEvent): void => {
      const { target } = event;
      if (uiStore.get().form === "deck") {
        // 갑판 둘레의 투명한 자리는 바깥이다.
        if (target instanceof Element && !target.closest(".admiral-deck, .console-area-popup-root > *, .commodore-create-modal, [role='dialog']")) uiStore.send({ type: "outside" });
        return;
      }
      if (target instanceof Element && target !== shellRef.current && target.contains(shellRef.current)) uiStore.send({ type: "outside" });
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open, uiStore]);

  const handleShellClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest("a[href]");
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const externalUrl = parseExternalHttpUrl(anchor.getAttribute("href"));
    if (!externalUrl) return;
    event.preventDefault();
    openExternal(externalUrl);
  }, [openExternal]);

  const handleObjectiveLinkOpen = useCallback((href: string) => {
    const externalUrl = parseExternalHttpUrl(href);
    if (!externalUrl) return false;
    openExternal(externalUrl);
    return true;
  }, [openExternal]);

  const handleOpenUIHttps = useCallback((url: string) => {
    const externalUrl = parseExternalHttpUrl(url);
    if (!externalUrl) return false;
    openExternal(externalUrl);
    return true;
  }, [openExternal]);

  useEffect(() => {
    if (open && !isTargetActive) onReady?.();
  }, [isTargetActive, onReady, open]);

  const holdingQuick = closingQuick || foldingQuick;
  const cardShown = open || closingChat || holdingQuick;
  const shownCard = closingChat && heldChat ? heldChat.card : holdingQuick && heldQuick ? heldQuick.card : ui.card;
  const shownForm = deckPlace ? "deck" : closingChat ? "chat" : holdingQuick ? "quick" : ui.form;
  const hopRequest = useMemo(() => ({
    phase: hopPlace?.phase ?? "idle" as const,
    seq: hopPlace?.seq ?? 0,
    anchor: hopPlace?.anchor ? scaled(hopPlace.anchor, zoom) : null,
    reducedMotion: lightMotion,
  }), [hopPlace, lightMotion, zoom]);

  return (
    <OpenUIHttpsContext.Provider value={handleOpenUIHttps}>
      <ObjectiveLinkOpenProvider value={handleObjectiveLinkOpen}>
        <div
          ref={bindShellRef}
          className="companion-chat-shell companion-chat-card console-area"
          style={deckPlace ? { inset: 0 } : {
            left: shownCard.x / zoom,
            top: shownCard.y / zoom,
            width: shownCard.width / zoom,
            height: shownCard.height / zoom,
          }}
          data-placed={(placed || closingChat || holdingQuick) || undefined}
          data-moves={(moves && !closingChat && !holdingQuick) || undefined}
          data-quick-closing={closingQuick ? "true" : undefined}
          data-widened={widened}
          data-gesture={resizing ? "resize" : dragging ? "move" : undefined}
          data-pointer-move={onMove ? "true" : undefined}
          inert={(closingChat || holdingQuick) || undefined}
          role="region"
          aria-label={strings.chatRegionLabel}
          data-companion-chat-root="true"
          data-open={cardShown ? "true" : "false"}
          data-form={shownForm}
          data-connection-id={activeServer?.id ?? ui.connectionId ?? ""}
          onPointerDown={handleShellPointerDown}
          onClick={handleShellClick}
        >
          <ConversationPresenceSurface.Provider value={open && isTargetActive ? "companion" : null}>
            {((open && !decking) || closingChat || holdingQuick) && (closingChat && heldChat ? (
              <CompanionServerBody
                store={heldChat.server}
                theme={ui.theme}
                locale={locale}
                talk={heldChat.talk}
                onTalk={uiStore.send}
                onQuickHeight={undefined}
                events={sseHub}
                onReady={undefined}
                onOpenMainWindow={onOpenMainWindow}
                onSelectServer={onSelectServer}
                enlarge={ui.enlarge}
                onEnlarge={onEnlarge}
              />
            ) : holdingQuick && heldQuick ? (
              <CompanionServerBody
                store={heldQuick.server}
                theme={ui.theme}
                locale={locale}
                talk={heldQuick.talk}
                onTalk={uiStore.send}
                onQuickHeight={undefined}
                events={sseHub}
                onReady={undefined}
                onOpenMainWindow={onOpenMainWindow}
                onSelectServer={onSelectServer}
                enlarge={null}
                onEnlarge={undefined}
                admiralSide={heldQuick.side}
                quickClosing
              />
            ) : isTargetActive ? (
              <CompanionServerBody
                store={activeServer}
                theme={ui.theme}
                locale={locale}
                talk={ui}
                flowRequest={ui.flowRequest}
                onTalk={uiStore.send}
                onQuickHeight={setQuickHeight}
                events={sseHub}
                onReady={onReady}
                onOpenMainWindow={onOpenMainWindow}
                onSelectServer={onSelectServer}
                enlarge={ui.enlarge}
                onEnlarge={onEnlarge}
                admiralSide={ui.quickSide}
              />
            ) : (
              <CompanionChatNotice state="no-connection" onQuickHeight={quick ? setQuickHeight : undefined}>
                <p className="companion-chat-empty-title">{strings.disconnectedTitle}</p>
                <p className="companion-chat-empty-body">{strings.disconnectedBody}</p>
              </CompanionChatNotice>
            ))}
          </ConversationPresenceSurface.Provider>
          {deckPlace ? (
            <ConversationPresenceSurface.Provider value={decking ? "companion" : null}>
              <CompanionDeck
                key={deckPlace.server.id}
                store={deckPlace.server}
                place={deckPlace.place}
                open={decking}
                theme={ui.theme}
                locale={locale}
                zoom={zoom}
                popupRoot={popupRootRef}
                standRef={standRef}
                onTalk={uiStore.send}
                onDeck={onDeck}
                onReady={onReady}
                onGone={() => {
                  setDeckPlace(null);
                  onDeck?.({ rects: [], moving: false, gone: true });
                }}
                onOpenMainWindow={onOpenMainWindow}
              />
            </ConversationPresenceSurface.Provider>
          ) : null}
          {activeServer ? (
            // 보관이 끝나기 전에 서버를 바꾸면 그 되돌리기가 새 서버에 서지 않게 서버마다 따로 세운다.
            <CompanionObjectiveMenu
              key={activeServer.id}
              server={activeServer}
              open={ui.form === "chat" && isTargetActive}
              onOpenObjective={(commodoreId, objectiveId) => companionNavigation()?.openObjective(objectiveId, commodoreId)}
              onOpenArchive={() => onOpenMainWindow({ connectionId: activeServer.id, screen: { surface: "archive" } })}
            />
          ) : null}
          <QuotaSignInHost />
          <CommodoreCreateModal />
          <UnifiedMediaViewerHost language={locale} />
          <div className="console-area-popup-root" ref={bindPopupRootRef} />
          {ui.form === "chat" && !closingChat ? <CompanionChatControls language={locale} onClose={() => uiStore.send({ type: "close" })} onResize={handleResize} /> : null}
        </div>
        {deckPlace === null && hopPlace ? (
          <CompanionChatHop
            shellRef={shellRef}
            request={hopRequest}
            admiralFace={lastAdmiralFaceRef.current}
            standRef={standRef}
            acrossWindows
            onLeaving={() => onChatHop?.({ phase: "leaving", seq: hopPlace.seq })}
            onDrawn={() => onChatHop?.({ phase: "drawn", seq: hopPlace.seq })}
            onLanded={() => onChatHop?.({ phase: "landed", seq: hopPlace.seq })}
            onGone={() => {
              const goneSeq = hopPlace.seq;
              onChatHop?.({ phase: "gone", seq: goneSeq });
              // 오버레이 제독이 다시 그려질 한 프레임을 벌어 닫기 직후 빈 순간을 막는다.
              window.requestAnimationFrame(() => {
                if (uiStore.get().form !== "chat" && hopPlaceRef.current?.phase !== "open") setHeldChat(null);
              });
            }}
          />
        ) : null}
        {quick && placed && ui.waysPlacement && activeServer ? (
          <CompanionKeyboardWays
            placement={{ ...ui.waysPlacement, x: ui.waysPlacement.x / zoom, y: ui.waysPlacement.y / zoom }}
            locale={locale}
            onTalk={uiStore.send}
            onOpenConsole={() => onOpenMainWindow({})}
          />
        ) : null}
      </ObjectiveLinkOpenProvider>
    </OpenUIHttpsContext.Provider>
  );
}

/** 대화를 보일 수 없을 때의 안내. 퀵 입력에서도 담긴 만큼의 높이로 선다. */
function CompanionChatNotice({ state, onQuickHeight, children }: {
  readonly state: string;
  readonly onQuickHeight: ((height: number) => void) | undefined;
  readonly children: ReactNode;
}) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  useQuickHeight(element, onQuickHeight);
  return <section ref={setElement} className="companion-chat-empty" data-companion-chat-state={state}>{children}</section>;
}

function CompanionServerBody({
  store,
  theme,
  locale,
  talk,
  flowRequest,
  onTalk,
  onQuickHeight,
  events,
  onReady,
  onOpenMainWindow,
  onSelectServer,
  enlarge,
  onEnlarge,
  admiralSide,
  quickClosing,
}: {
  readonly store: ServerStore;
  readonly theme: CompanionChatTheme;
  readonly locale: CompanionChatLocale;
  readonly talk: AdmiralTalk;
  readonly flowRequest?: CompanionFlowRequestTarget | null;
  readonly onTalk: (event: AdmiralTalkEvent) => void;
  readonly onQuickHeight: ((height: number) => void) | undefined;
  readonly events: CompanionChatEvents;
  readonly onReady: (() => void) | undefined;
  readonly onOpenMainWindow: OpenMainWindow;
  readonly onSelectServer: ((connectionId: string) => void) | undefined;
  readonly enlarge: "can" | "on" | null;
  readonly onEnlarge: ((on: boolean) => void) | undefined;
  readonly admiralSide?: "left" | "right" | "center" | undefined;
  readonly quickClosing?: boolean | undefined;
}) {
  const status = useSlotValue(store.connection.status);
  const strings = companionStrings(locale);
  const connectionId = store.id;

  useModelsInMainWindow(connectionId, onOpenMainWindow);

  const openObjectiveInConsole = useCallback((objectiveId: string, commodoreId: string | null): void => {
    onOpenMainWindow({ connectionId, objectiveId, ...(commodoreId ? { commodoreId } : {}) });
  }, [onOpenMainWindow, connectionId]);
  // 플로우와 지휘관의 대화는 이 창 안에 선다. 보관함만 콘솔 본 창에서 연다.
  const flowOpen = useCommandBoardOpen() && talk.form === "chat";
  // 보관 수는 플로우의 머리 줄에만 보인다. 보는 동안만 읽고 따라간다.
  useEffect(() => {
    if (!flowOpen) return undefined;
    void refreshObjectiveArchive(store);
    const offs = [
      events.subscribe(OBJECTIVE_ARCHIVE_CHANGED_EVENT, () => void refreshObjectiveArchive(store)),
      events.onReconnect(() => void refreshObjectiveArchive(store)),
    ];
    return () => { for (const off of offs) off(); };
  }, [events, flowOpen, store]);
  const flowNavigation = useMemo(() => ({
    openArchive: () => onOpenMainWindow({ connectionId, screen: { surface: "archive" } }),
    enlarge: enlarge && onEnlarge ? { on: enlarge === "on", toggle: () => onEnlarge(enlarge !== "on") } : undefined,
  }), [connectionId, enlarge, onEnlarge, onOpenMainWindow]);

  const openConsole = useCallback(() => {
    onTalk({ type: "console" });
    onOpenMainWindow({});
  }, [onOpenMainWindow, onTalk]);

  const unreachable = status === "closed" || status === "unauthorized" || status === "incompatible";
  useEffect(() => {
    if (unreachable) onReady?.();
  }, [onReady, unreachable]);

  if (unreachable) {
    return (
      <CompanionChatNotice state={status} onQuickHeight={talk.form === "quick" ? onQuickHeight : undefined}>
        <p className="companion-chat-empty-title">{strings.disconnectedTitle}</p>
        <p className="companion-chat-empty-body">{strings.disconnectedBody}</p>
        {status === "unauthorized" ? null : (
          <button type="button" className="companion-chat-action-btn" onClick={() => store.reopenByUser()}>
            {strings.reconnectLabel}
          </button>
        )}
      </CompanionChatNotice>
    );
  }

  return <CompanionAdmiralChat key={store.id} language={locale} theme={theme} talk={talk} flowRequest={flowRequest} onTalk={onTalk} onQuickHeight={onQuickHeight} server={store} events={events} onReady={onReady} onSelectServer={onSelectServer} flowNavigation={flowNavigation} onOpenObjectiveInConsole={openObjectiveInConsole} onOpenConsole={openConsole} admiralSide={admiralSide} quickClosing={quickClosing} />;
}

/**
 * Write-free storage backend for independent companion chat documents: reads fall through to
 * any initial read-only `source` snapshot, while all runtime writes stay inside a per-mount
 * memory map and never touch `slots.shell.storage`, `localStorage`, or `sessionStorage`.
 */
function createWriteFreeStorageBackend(source: DeviceStorage | null): DeviceStorage {
  const overlay = new Map<string, string | null>();
  return {
    get(key: string): string | null {
      if (overlay.has(key)) return overlay.get(key) ?? null;
      if (!source) return null;
      try {
        return source.get(key);
      } catch {
        return null;
      }
    },
    set(key: string, value: string | null): void {
      overlay.set(key, value);
    },
  };
}

const companionRegistry = partialFeatureRegistry({ objectiveRecordClusters: objectivesClusterSource });

/** 목표 목록, 상태, @참조, 태스크포스 활동은 레지스트리에서, 대화는 `GroupClusterProvider`에서 같은 목표를 읽는다. */
function CompanionObjectivesProvider({ children }: { readonly children: ReactNode }) {
  return (
    <FeatureRegistryProvider value={companionRegistry}>
      <GroupClusterProvider value={objectivesClusterSource}>{children}</GroupClusterProvider>
    </FeatureRegistryProvider>
  );
}

/**
 * Independent Desktop Companion chat mount (`@fleet-console/screen/companion-chat`).
 *
 * Mounts one server's Admiral conversation directly on that connection, without the main Fleet
 * Console window or settings writes. Commodores, objectives and taskforces open in this window.
 */
export function mountCompanionChat(
  root: HTMLElement,
  slots: ScreenSlots,
  options: CompanionChatOptions,
): CompanionChatHandle {
  const storage = createScreenStorage({
    backend: createWriteFreeStorageBackend(slots.shell.storage),
    sessionBackend: createWriteFreeStorageBackend(null),
  });
  const serverRegistry = createServerStoreRegistry({
    connections: slots.connections,
    screenStorage: storage,
  });
  const activeServerController = createActiveServerController(serverRegistry);

  const initialTheme: CompanionChatTheme = options.initialTheme === "light" ? "light" : "dark";
  const initialLocale: CompanionChatLocale = normalizeLocale(options.initialLocale);
  const uiStore: CompanionUiStore = createAdmiralTalkStore<CompanionWindowState>({
    theme: initialTheme,
    locale: initialLocale,
    connection: "connecting",
    card: options.initialTarget.card,
    quickSide: options.initialTarget.quickSide ?? "left",
    quickClosing: options.initialTarget.quickClosing === true,
    folding: options.initialTarget.folding === true,
    waysPlacement: options.initialTarget.ways ?? null,
    measured: options.initialTarget.measured === true,
    deck: options.initialTarget.deck ?? null,
    hop: options.initialTarget.hop ?? null,
    enlarge: options.initialTarget.enlarge ?? null,
    flowRequest: options.initialTarget.flowRequest ?? null,
  }, options.onTalk);
  const sseHub = createCompanionSseHub((connection) => {
    uiStore.update({ connection });
  });
  // 원격/WSL 서버를 보는 동안에도 기기 표시 설정(가벼운 모션 등)의 소유자인 홈 서버 소식을 단일 경로로 이어받는다.
  const homeDisplaySseHub = createCompanionSseHub(() => undefined, { displayOnly: true });

  const resolveDisplayOwner = (): ServerStore | null => {
    const homeId = slots.connections.home?.id ?? null;
    if (homeId !== null) {
      const homeStore = serverRegistry.get(homeId);
      if (homeStore) return homeStore;
    }
    return activeServerController.active();
  };

  const syncHomeDisplayStream = (): void => {
    const homeId = slots.connections.home?.id ?? null;
    const homeStore = homeId !== null ? serverRegistry.get(homeId) : null;
    const active = activeServerController.active();
    homeDisplaySseHub.connect(homeStore && homeStore !== active ? homeStore : null);
  };

  let installedFor: ServerStore | null = null;
  let releaseAdmiral: (() => void) | undefined;
  let quotaInstalledFor: ServerStore | null = null;
  let releaseQuota: (() => void) | undefined;

  const switchActiveServer = (nextStore: ServerStore | null): void => {
    if (activeServerController.active() === nextStore) return;
    // Disconnecting SSE also emits a UI update. Suspend first so it cannot reinstall the old Admiral.
    activeServerController.suspendForSwitch();
    releaseAdmiral?.();
    releaseAdmiral = undefined;
    installedFor = null;
    releaseQuota?.();
    releaseQuota = undefined;
    quotaInstalledFor = null;
    sseHub.connect(null);
    resetUnmigratedStoresForConnectionSwitch();
    activeServerController.commitSwitch(nextStore);
    sseHub.connect(nextStore);
    syncHomeDisplayStream();
  };

  const syncActiveServerForConnection = (requestedConnectionId: string | null | undefined): void => {
    const targetId = (requestedConnectionId && serverRegistry.get(requestedConnectionId) ? requestedConnectionId : null)
      ?? slots.connections.home?.id
      ?? serverRegistry.activeId.get()
      ?? serverRegistry.all.get()[0]?.id
      ?? null;
    if (!targetId) return;
    const nextStore = serverRegistry.get(targetId);
    if (!nextStore) return;
    if (serverRegistry.activeId.get() !== targetId) {
      serverRegistry.select(targetId);
    }
    switchActiveServer(nextStore);
  };

  syncActiveServerForConnection(options.initialTarget.connectionId);
  syncHomeDisplayStream();
  uiStore.follow(options.initialTarget);

  const cleanups: Array<() => void> = [];
  cleanups.push(() => sseHub.dispose());
  cleanups.push(() => homeDisplaySseHub.dispose());
  cleanups.push(() => activeServerController.dispose());
  cleanups.push(bindActiveServerController(activeServerController));
  cleanups.push(bindScreenRuntimeHost({ slots, storage }));
  setPopupLayerFallbackWarning(true);
  cleanups.push(() => setPopupLayerFallbackWarning(false));
  cleanups.push(bindConsoleRouteBase(slots.shell.routeBase));

  // Keep activeServerController synced when serverRegistry falls back on connection removal.
  cleanups.push(
    serverRegistry.activeId.subscribe(() => {
      switchActiveServer(serverRegistry.getActive());
    }),
  );
  cleanups.push(
    serverRegistry.all.subscribe(() => {
      syncHomeDisplayStream();
    }),
  );

  const hydrateObjectiveRecordsForStore = (store: ServerStore): void => {
    void fetchObjectiveRecords(null, undefined, store)
      .then((records) => {
        hydrateServerObjectiveRecords(store, records);
      })
      .catch(() => undefined);
  };

  const syncQuotaClient = (store: ServerStore | null, force = false): void => {
    if (!store || store.connection.status.get() !== "open") return;
    if (!force && quotaInstalledFor === store) return;
    releaseQuota?.();
    quotaInstalledFor = store;
    releaseQuota = installQuotaClient({
      api: baseCaps.api,
      settings: createSettingsDocumentApi("/api/v1/settings/quota"),
    });
  };
  cleanups.push(() => {
    releaseQuota?.();
    releaseQuota = undefined;
    quotaInstalledFor = null;
  });

  // Only the server whose Admiral is on screen is read. The overlay follows the other servers.
  let releaseServer: (() => void) | undefined;
  const watchActiveServer = (): void => {
    releaseServer?.();
    const store = activeServerController.active();
    if (!store) {
      releaseServer = undefined;
      return;
    }
    const onStatus = (): void => {
      if (store.connection.status.get() !== "open") return;
      syncQuotaClient(store);
      hydrateObjectiveRecordsForStore(store);
      void refreshCommodoreList(store).catch(() => undefined);
      void refreshTaskforces(store).catch(() => undefined);
      void ensureDisplaySettingsLoaded().catch(() => undefined);
      void loadGlobalSettings(undefined, store).catch(() => undefined);
    };
    releaseServer = store.subscribeStatus(onStatus);
    onStatus();
  };
  cleanups.push(() => releaseServer?.());
  const handleExternalMotion = (payload: unknown, sourceStore: ServerStore | null): void => {
    const owner = resolveDisplayOwner();
    if (!owner || sourceStore !== owner) return;
    applyExternalMotion(payload, owner);
    if (!getGlobalSettingsStoreState(owner).state) {
      void loadGlobalSettings(undefined, owner).catch(() => undefined);
    }
  };
  cleanups.push(sseHub.subscribe("settings:motion", (payload) => {
    handleExternalMotion(payload, activeServerController.active());
  }));
  cleanups.push(homeDisplaySseHub.subscribe("settings:motion", (payload) => {
    handleExternalMotion(payload, resolveDisplayOwner());
  }));
  cleanups.push(homeDisplaySseHub.onReconnect(() => {
    const owner = resolveDisplayOwner();
    if (owner) void loadGlobalSettings(undefined, owner).catch(() => undefined);
  }));
  cleanups.push(sseHub.subscribe("settings:experiments", () => {
    const store = activeServerController.active();
    if (store) void loadGlobalSettings(undefined, store);
  }));
  cleanups.push(
    sseHub.subscribe(MODEL_ROSTER_CHANGED_CHANNEL, () => {
      refreshModelRoster();
    }),
  );
  for (const channel of ["objectives:objective", "objective:archived", "objective:restored"] as const) {
    cleanups.push(
      sseHub.subscribe(channel, () => {
        const store = activeServerController.active();
        if (store) hydrateObjectiveRecordsForStore(store);
      }),
    );
  }
  cleanups.push(
    sseHub.onReconnect(() => {
      const store = activeServerController.active();
      const owner = resolveDisplayOwner();
      if (store) {
        syncQuotaClient(store, true);
        notifyQuotaSummaryReconnect();
        hydrateObjectiveRecordsForStore(store);
        void loadGlobalSettings(undefined, store).catch(() => undefined);
      }
      if (owner && owner !== store) {
        void loadGlobalSettings(undefined, owner).catch(() => undefined);
      } else {
        void ensureDisplaySettingsLoaded().catch(() => undefined);
      }
      refreshModelRoster();
    }),
  );

  // Apply initial theme and language synchronously before first paint.
  setDeviceLocale(initialLocale, storage);
  applyCompanionChatTheme(initialTheme, initialLocale);

  // 서버 설정을 읽으면 그 서버 콘솔의 테마가 문서에 적힌다. 이 창은 데스크톱의 테마를 따른다.
  cleanups.push(subscribeGlobalSettings(() => {
    const { theme, locale } = uiStore.get();
    if (document.documentElement.dataset.theme !== theme) applyCompanionChatTheme(theme, locale);
  }));

  const baseCaps = createClientCapabilities(() => undefined, activeServerController);
  const consoleEvents = {
    subscribe: (channel: string, onEvent: (payload: unknown) => void) => sseHub.subscribe(channel, onEvent),
    onReconnect: (listener: () => void) => sseHub.onReconnect(listener),
  };
  // 사령관과 목표는 서버마다 읽은 것을 남겨 둔다. 돌아왔을 때도 다시 읽어야 그동안의 질문과 검토가 보인다.
  // 제독, 승인, 설정은 서버를 바꿀 때마다 처음부터 읽으므로 여기에 넣지 않는다.
  const retainedEvents = {
    subscribe: consoleEvents.subscribe,
    onReconnect: (listener: () => void) => {
      const offs = [sseHub.onReconnect(listener), sseHub.onReturn(listener)];
      return () => { for (const off of offs) off(); };
    },
  };

  const companionModels = {
    read: (target: ModelRosterTarget) => readModelRoster(target),
    load: (target: ModelRosterTarget) => loadModelRoster(target),
    subscribe: (listener: () => void) => subscribeModelRoster(listener),
    refresh: () => refreshModelRoster(),
  };

  // The Admiral's transcript and reconnect handlers live only while its chat is open or an answer stands beside it.
  const syncAdmiral = (): void => {
    const ui = uiStore.get();
    const active = activeServerController.active();
    const store = (ui.form !== "away" || ui.words !== null || ui.hop?.phase === "close" || ui.quickClosing || ui.folding) && active && (!ui.connectionId || ui.connectionId === active.id) ? active : null;
    if (store === installedFor) return;
    releaseAdmiral?.();
    releaseAdmiral = undefined;
    installedFor = store;
    if (!store) return;
    const epoch = readAdmiralSnapshot().connectionEpoch;
    releaseAdmiral = installAdmiralState({
      api: {
        ...baseCaps.api,
        async fetch(path, init) {
          if (activeServerController.active() !== store || epoch !== readAdmiralSnapshot().connectionEpoch) throw new Error("admiral_disabled");
          const response = await baseCaps.api.fetch(path, init);
          // A message that arrived must be reported as sent even after a switch, or its text would be sent again.
          if (`/api/v1${path}` === ADMIRAL_API_PATHS.message) return response;
          // The relay can deliver headers before the body. Check the epoch after both arrive.
          const body = response.body && await response.arrayBuffer();
          if (epoch !== readAdmiralSnapshot().connectionEpoch) throw new Error("admiral_disabled");
          return new Response(body, response);
        },
      },
      consoleEvents,
      models: companionModels,
    });
  };
  cleanups.push(() => releaseAdmiral?.());
  cleanups.push(uiStore.subscribe(syncAdmiral));
  cleanups.push(serverRegistry.activeId.subscribe(syncAdmiral));
  syncAdmiral();

  const openInMainWindow = (target: Omit<CompanionMainWindowTarget, "connectionId">): boolean => {
    const connectionId = activeServerController.active()?.id;
    if (!connectionId) return false;
    options.onOpenMainWindow({ connectionId, ...target });
    return true;
  };

  /** 대화가 선 이 창에서 연다. 제독을 쓸 수 없는 서버이거나 아직 모르는 상대일 때만 콘솔 본 창을 연다. */
  const openObjective = (objectiveId: string): void => {
    const here = companionNavigation();
    if (here) here.openObjective(objectiveId);
    else openInMainWindow({ objectiveId });
  };
  const openCommodore = (commodoreId: string): boolean =>
    companionNavigation()?.openCommodore(commodoreId) === true || openInMainWindow({ commodoreId });

  const commodoreDeps: CommodoreClientDeps = {
    api: baseCaps.api,
    chat: {
      Conversation: AgentConversation,
      DecisionCard: CompanionDecisionCard,
    },
    rail: baseCaps.rail,
    consoleEvents: retainedEvents,
    consoleState: {
      ...baseCaps.consoleState,
      getTheaters: () => readCommodoreList().flatMap((owner) =>
        owner.theaters
          .filter((theater) => theater.status === "available")
          .map((theater) => ({ id: theater.theaterId, label: theater.label }))),
      getViewedCommodoreId: () => null,
      getObjectiveRecords: readObjectiveSummaries,
      getObjectiveRuntimeHydration: () => getState().objectiveRecordRuntimeHydration,
      getConnection: () => uiStore.get().connection,
      subscribe: (listener) => {
        const offs = [uiStore.subscribe(listener), subscribeConsoleStore(listener)];
        return () => { for (const off of offs) off(); };
      },
    },
    experiments: {
      read: () => getGlobalSettingsStoreState().state?.experiments ?? DEFAULT_EXPERIMENT_SETTINGS,
      subscribe: (listener) => subscribeGlobalSettings(listener),
      update: async () => false,
      saving: () => false,
      modelOptions: async () => rosterModelOptions(await loadModelRoster("agent")),
    },
    models: companionModels,
    composer: baseCaps.composer,
    conversation: {
      isActive: () => true,
      subscribe: subscribeConversationSurface,
      open: (surfaceId, params) => {
        if (surfaceId === COMMODORE_SURFACE_ID) {
          return typeof params?.commodoreId === "string" && openCommodore(params.commodoreId);
        }
        return openConversationSurface(surfaceId, params);
      },
      close: (surfaceId) => closeConversationSurface(surfaceId),
      current: () => {
        const selection = getConversationSurface();
        return selection ? { surfaceId: selection.surfaceId, params: selection.params } : null;
      },
      subjectObjectiveId: () => null,
    },
    objectiveRecords: baseCaps.objectiveRecords,
    navigate: baseCaps.navigate,
  };

  const hostSnapshots = new Map<
    string,
    { readonly serverId: string | null; readonly revision: number; readonly value: CommodoreClientSnapshot }
  >();
  let lastSnapshotServerId: string | null = null;
  let lastSnapshotRevision = -1;
  const commodoreHost: CommodoreClientHost = {
    read(commodoreId) {
      const serverId = activeServerController.active()?.id ?? null;
      const revision = commodoreRevision();
      if (serverId !== lastSnapshotServerId || revision !== lastSnapshotRevision) {
        hostSnapshots.clear();
        lastSnapshotServerId = serverId;
        lastSnapshotRevision = revision;
      }
      const hit = hostSnapshots.get(commodoreId);
      if (hit?.revision === revision && hit.serverId === serverId) return hit.value;
      const view = readCommodore(commodoreId).view;
      const value: CommodoreClientSnapshot = {
        commodoreId: view?.commodoreId ?? commodoreId,
        ...commodoreBoardOf(commodoreId),
        view,
        asks: openAsks(commodoreId),
      };
      hostSnapshots.set(commodoreId, { serverId, revision, value });
      return value;
    },
    subscribe: (listener) => {
      const offState = subscribeCommodore(listener);
      const offList = subscribeCommodoreList(listener);
      return () => {
        offState();
        offList();
      };
    },
    ids: () => readCommodoreList().map((row) => row.commodoreId),
    waitForListRefresh: () => waitForInflightCommodoreListRefresh(),
    revision: commodoreRevision,
    load: (commodoreId) => loadCommodore(commodoreId),
    open: openCommodore,
    language: () => uiStore.get().locale,
    conversationActive: () => uiStore.get().form !== "away",
    subscribeConversation: (listener) => uiStore.subscribe(listener),
  };

  const objectivesDeps: ObjectivesClientDeps = {
    api: {
      ...baseCaps.api,
      // 답의 결과로 온 목표는 그때 보고 있는 서버의 목록에 들어간다. 서버를 바꾼 뒤 온 것은 버리고, 돌아오면 새로 읽는다.
      async fetch(path, init) {
        const server = activeServerController.active();
        const response = await baseCaps.api.fetch(path, init);
        const body = response.body && await response.arrayBuffer();
        if (activeServerController.active() !== server) throw new ConnectionSwitchedError(server?.id ?? "");
        return new Response(body, response);
      },
    },
    consoleEvents: retainedEvents,
    consoleState: commodoreDeps.consoleState,
    // 콘솔이 가운데로 옮기는 곳에서 이 창의 대화를 바꾼다.
    objectiveRecords: { ...baseCaps.objectiveRecords, focus: openObjective },
    preferences: baseCaps.preferences,
    runtime: baseCaps.runtime,
    rail: baseCaps.rail,
    conversation: commodoreDeps.conversation,
    models: companionModels,
    navigate: baseCaps.navigate,
    navigation: baseCaps.navigation,
    composer: baseCaps.composer,
    surfaces: baseCaps.surfaces,
    notifications: baseCaps.notifications,
  };

  const companionBoard: CommodoreBoardClient = {
    ...objectivesCommodoreBoard,
    openObjective,
    openObjectiveFromCluster: (_theaterId, objectiveId) => { if (objectiveId) openObjective(objectiveId); },
    revealObjective: ({ objectiveId }) => openObjective(objectiveId),
  };

  cleanups.push(() => hostSnapshots.clear());
  cleanups.push(bindViewModeLayoutPolicy("wide"));
  cleanups.push(installCommodoreList(retainedEvents));
  cleanups.push(connectWorldStoreEvents(retainedEvents));
  cleanups.push(installCommodoreState(commodoreDeps));
  cleanups.push(installTaskforces(commodoreDeps));
  cleanups.push(connectCommodoreConversation(commodoreDeps.conversation));
  cleanups.push(installCommodoreHost(commodoreHost));
  cleanups.push(installObjectiveState(objectivesDeps, commodoreHost));
  cleanups.push(installLaunchRoster(companionModels));
  // 목표가 일하는지, 답을 기다리는지는 세션 소식이 말한다. 콘솔과 같은 연결이 활성 서버 하나만 듣는다. 알림은 제독 곁의 말이 맡아 여기서 내지 않는다.
  setObjectiveRuntimeHydration("pending");
  cleanups.push(startAgentConnection({
    objectiveRecords: baseCaps.objectiveRecords,
    notifications: baseCaps.notifications,
    runtime: { set: setObjectiveRuntime, clear: clearObjectiveRuntime, setHydration: setObjectiveRuntimeHydration },
    refreshObjectiveRecords: baseCaps.api.resync,
  }));
  // 지휘관 대화의 말풍선과 입력창. 이 창에서 연 목표의 것만 읽는다.
  cleanups.push(installObjectiveViewState(commodoreDeps.consoleState));
  cleanups.push(installGroupTimeline({ experiments: commodoreDeps.experiments, conversation: commodoreDeps.conversation }));
  cleanups.push(installCommodoreBoard(companionBoard));
  bindGroupClusterSource(objectivesClusterSource);
  publishConversationClusters(objectivesClusterSource.get());
  cleanups.push(
    objectivesClusterSource.subscribe(() => {
      publishConversationClusters(objectivesClusterSource.get());
    }),
  );
  cleanups.push(registerAdmiralContextRail());
  cleanups.push(registerCommodoreContextRail());
  cleanups.push(registerObjectiveContextRail());
  cleanups.push(registerObjectiveDetailOpener((request) => {
    const here = companionNavigation();
    if (here) here.openObjectiveDetail(request);
    else openInMainWindow({ objectiveId: request.objectiveId, ...(request.commodoreId ? { commodoreId: request.commodoreId } : {}) });
  }));

  watchActiveServer();
  cleanups.push(serverRegistry.activeId.subscribe(watchActiveServer));

  const runtimeValue = {
    slots,
    storage,
    servers: serverRegistry,
    serverAccess: activeServerController,
  };

  let unmounted = false;
  const setTarget = (next: CompanionChatTarget): void => {
    if (unmounted) return;
    if (next.talk.form !== "away") syncActiveServerForConnection(next.connectionId);
    uiStore.update({
      card: next.card,
      quickSide: next.quickSide ?? uiStore.get().quickSide,
      quickClosing: next.quickClosing === true,
      folding: next.folding === true,
      waysPlacement: next.ways ?? null,
      measured: next.measured === true,
      deck: next.deck ?? null,
      hop: next.hop ?? null,
      enlarge: next.enlarge ?? null,
      flowRequest: next.flowRequest ?? null,
    });
    uiStore.follow(next);
  };

  const companionComposerTopEntries = (quotaClient.composerTopEntries ?? []).map((descriptor) => ({
    ...descriptor,
    id: `${quotaClient.id}:${descriptor.id}`,
  }));

  // 숨긴 채 미리 만들어 둔 채팅 창에서 3D 셰이더·GPU 파이프라인을 1회 예열해 첫 열기 대기 시간을 줄인다.
  if (typeof window !== "undefined") {
    const prewarmTimer = window.setTimeout(() => {
      if (!unmounted) prewarmAdmiral3D();
    }, 0);
    cleanups.push(() => window.clearTimeout(prewarmTimer));
  }

  const reactRoot: Root = createRoot(root);
  reactRoot.render(
    <StrictMode>
      <ScreenRuntimeProvider value={runtimeValue}>
        <ComposerTopEntriesProvider value={companionComposerTopEntries}>
          <CompanionObjectivesProvider>
            <ScreenPopupLayerProvider screenRoot={root} target="console-area">
              <CompanionChatApp
                getZoomFactor={options.getZoomFactor}
                uiStore={uiStore}
                sseHub={sseHub}
                openExternal={(url) => slots.shell.openExternal(url)}
                onQuickSize={options.onQuickSize}
                onDeck={options.onDeck}
                onResize={options.onResize}
                onMove={options.onMove}
                onEnlarge={options.onEnlarge}
                onChatHop={options.onChatHop}
                onReady={options.onReady}
                onFlowOpenChange={options.onFlowOpenChange}
                onOpenMainWindow={options.onOpenMainWindow}
                onSelectServer={options.onSelectServer}
              />
            </ScreenPopupLayerProvider>
          </CompanionObjectivesProvider>
        </ComposerTopEntriesProvider>
      </ScreenRuntimeProvider>
    </StrictMode>,
  );

  return {
    setTarget,
    setTheme(theme: CompanionChatTheme): void {
      if (unmounted) return;
      uiStore.update({ theme });
    },
    setLocale(locale: string): void {
      if (unmounted) return;
      const normalized = normalizeLocale(locale);
      setDeviceLocale(normalized, storage);
      uiStore.update({ locale: normalized });
    },
    unmount(): void {
      if (unmounted) return;
      unmounted = true;
      resetUnifiedViewer();
      closeConversationSurface();
      reactRoot.unmount();
      for (let i = cleanups.length - 1; i >= 0; i -= 1) {
        try { cleanups[i]!(); } catch { /* ignore */ }
      }
      serverRegistry.disposeAll();
      storage.dispose();
    },
  };
}
