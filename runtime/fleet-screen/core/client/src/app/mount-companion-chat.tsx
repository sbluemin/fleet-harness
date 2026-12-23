import {
  StrictMode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ComponentProps,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { bindConsoleAreaElement, bindConsoleAreaPopupRoot } from "@fleet-console/ui/console-area";
import { setPopupLayerFallbackWarning } from "@fleet-console/ui/popup-layer";
import { MODEL_ROSTER_CHANGED_CHANNEL, type ModelRosterTarget } from "@fleet-console/protocol/features/models/shared/models";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import { ADMIRAL_API_PATHS } from "@fleet-console/protocol/features/admiral/shared/contracts";

import "../styles/theme.css";
import "../styles/layout.css";
import "../styles/components.css";
import "../../../../features/commodore/client/commodore.css";
import "../../../../features/objectives/client/objectives.css";
import "../../../../features/quota/client/quota.css";
import "./companion-chat.css";

import type { DesktopCompanionMainWindowScreen, DeviceStorage, ScreenHandle, ScreenSlots, ServerEventStream } from "../../../../slots/index.js";
import { installCommodoreBoard } from "../../../../features/commodore/client/board.js";
import { installTaskforces } from "../../../../features/commodore/client/taskforce/state.js";
import { connectWorldStoreEvents } from "../../../../features/the-world/client/world-store.js";
import { registerAdmiralContextRail } from "../../../../features/admiral/client/admiral-context-rail.js";
import { CommodoreCreateModal } from "../../../../features/commodore/client/commodore-create-modal.js";
import { installAdmiralState, leaveAdmiralPlanStage, readAdmiralSnapshot } from "../../../../features/admiral/client/admiral-state.js";
import { CompanionAdmiralChat, type CompanionChatNotice } from "./companion-admiral.js";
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
import { registerObjectiveDetailOpener } from "../../../../features/objectives/client/unified-detail-nav.js";
import type { CommodoreBoardClient } from "../../../../features/objectives/shared/commodore-board-client.js";
import {
  AgentConversation,
  AgentDecisionCard,
} from "../../../../features/execution/client/agent/index.js";
import {
  bindGroupClusterSource,
  GroupClusterProvider,
} from "../../../../features/execution/client/agent/chat/group-timeline-store.js";
import { OpenUIHttpsContext } from "../../../../features/execution/client/agent/openui-boundary.js";
import { installQuotaClient } from "../../../../features/quota/client/index.js";
import { QuotaSignInHost } from "../../../../features/quota/client/sign-in-host.js";
import { createSettingsDocumentApi } from "../../../../features/settings/client/document-api.js";
import {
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
import type { CompanionChatEvents } from "./companion-notice-cards.js";
import { setDeviceLocale, useConsoleLocale } from "../i18n/index.js";
import { UnifiedMediaViewerHost } from "../chrome/media-viewer/unified-media-viewer.js";
import { resetUnifiedViewer } from "../chrome/media-viewer/unified-media-viewer-store.js";
import { fetchObjectiveRecords } from "../integration/api.js";
import { bindConsoleRouteBase } from "../integration/console-location.js";
import { createClientCapabilities } from "../integration/http-capabilities.js";
import { observeStateMotion } from "../integration/state-motion.js";
import { ScreenPopupLayerProvider } from "../integration/screen-popup-layer.js";
import { hydrateServerObjectiveRecords, setActiveTheme } from "../integration/store.js";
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
  readonly connectionId: string;
  readonly commodoreId?: string;
  readonly objectiveId?: string;
  readonly askId?: string;
  readonly screen?: DesktopCompanionMainWindowScreen;
}

type OpenMainWindow = (target: CompanionMainWindowTarget) => void;

export interface CompanionChatTarget {
  readonly open: boolean;
  readonly connectionId: string | null;
  /** 답을 기다리는 첫 질문으로 바로 간다. */
  readonly openAsk?: boolean;
  /** `chat`·`ask`는 알림이나 배지가 골라, 입안 무대가 떠 있으면 대화로 돌아온다. `plan`은 작전 입안을 고른 채 연다. */
  readonly openMode?: "chat" | "ask" | "plan";
  /** 바탕화면에서 고른 소식 하나로 바로 간다. 같은 `seq`는 한 번만 따른다. */
  readonly notice?: CompanionChatNotice & { readonly seq: number };
}

export interface CompanionChatOptions {
  readonly initialTarget: CompanionChatTarget;
  readonly initialTheme?: CompanionChatTheme;
  readonly initialLocale?: string;
  readonly onClose: () => void;
  /** 입안 무대가 떴거나 걷혔다. 창을 넓히고 되돌릴 때다. */
  readonly onPlanning?: (planning: boolean) => void;
  /** 글을 받을 준비가 됐거나, 받을 입력창이 없다고 정해졌다. 창을 처음 보일 때다. 여러 번 불릴 수 있다. */
  readonly onReady?: () => void;
  readonly onOpenMainWindow: OpenMainWindow;
  /** 다른 서버의 제독으로 옮겨 달라고 했다. 받은 쪽이 `setTarget`으로 바꾼다. 없으면 바꿀 길이 없으므로 서버 줄을 세우지 않는다. */
  readonly onSelectServer?: (connectionId: string) => void;
}

export interface CompanionChatHandle extends ScreenHandle {
  setTarget(next: CompanionChatTarget): void;
  setTheme(theme: CompanionChatTheme): void;
  setLocale(locale: string): void;
}

interface CompanionUiSnapshot {
  readonly open: boolean;
  readonly connectionId: string | null;
  readonly openAsk: boolean;
  readonly openPlan: boolean;
  /** 제독이나 단축키로 열어 바로 말을 걸 때다. 소식이나 메뉴로 고른 것이 있으면 거짓이다. */
  readonly openComposer: boolean;
  /** 아직 보여 주지 않은 소식. */
  readonly notice: CompanionChatNotice | null;
  readonly selectionNonce: number;
  readonly leaveStageNonce: number;
  readonly theme: CompanionChatTheme;
  readonly locale: CompanionChatLocale;
  readonly connection: "connecting" | "live" | "offline";
}

interface CompanionUiStore {
  get(): CompanionUiSnapshot;
  subscribe(listener: () => void): () => void;
  update(patch: Partial<CompanionUiSnapshot>): void;
  setTarget(next: CompanionChatTarget): void;
  /** 입안 무대가 떠 있는가. 화면을 다시 그릴 일은 아니다. */
  planning(): boolean;
  setPlanning(planning: boolean): void;
}

function leavesStage(target: CompanionChatTarget): boolean {
  return target.open && (target.openMode === "chat" || target.openMode === "ask");
}

function normalizeLocale(raw: string | undefined): CompanionChatLocale {
  return typeof raw === "string" && raw.toLowerCase().startsWith("ko") ? "ko" : "en";
}

function createCompanionUiStore(theme: CompanionChatTheme, locale: CompanionChatLocale): CompanionUiStore {
  let snapshot: CompanionUiSnapshot = {
    open: false,
    connectionId: null,
    openAsk: false,
    openPlan: false,
    openComposer: false,
    notice: null,
    selectionNonce: 0,
    leaveStageNonce: 0,
    theme,
    locale,
    connection: "connecting",
  };
  let planning = false;
  let noticeSeq: number | null = null;
  const listeners = new Set<() => void>();
  const update = (patch: Partial<CompanionUiSnapshot>): void => {
    const next = { ...snapshot, ...patch };
    if ((Object.keys(patch) as (keyof CompanionUiSnapshot)[]).every((key) => snapshot[key] === next[key])) return;
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    get: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update,
    planning: () => planning,
    setPlanning(next) { planning = next; },
    setTarget(next) {
      const notice = next.open ? next.notice : undefined;
      // 같은 대상을 다시 알린 것이면 이미 보여 준 소식으로 돌아가지 않는다.
      const repeated = notice !== undefined && notice.seq === noticeSeq;
      if (notice) noticeSeq = notice.seq;
      update({
        open: next.open,
        connectionId: next.connectionId,
        openAsk: next.open && !notice && next.openAsk === true,
        notice: repeated ? snapshot.notice : notice ? { kind: notice.kind, id: notice.id } : null,
        openPlan: next.open && next.openMode === "plan",
        openComposer: next.open && !next.openMode && !notice,
        // 같은 대상을 다시 눌러도 질문으로 다시 옮겨 가도록 여는 횟수를 센다.
        selectionNonce: snapshot.selectionNonce + (next.open ? 1 : 0),
        leaveStageNonce: snapshot.leaveStageNonce + (planning && leavesStage(next) ? 1 : 0),
      });
    },
  };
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
    streamCleanups.push(getServerStorePresence(store).attach(stream));
    for (const channel of channelListeners.keys()) {
      attachChannel(channel);
    }

    for (const ev of ["registered", "forgotten", "restored", "updated"] as const) {
      streamCleanups.push(
        stream.on(`theater:${ev}`, () => {
          if (disposed || activeStore !== store) return;
          void refreshCommodoreList(store).catch(() => undefined);
        }),
      );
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

function hasOpenPopupInside(popupRoot: HTMLElement | null): boolean {
  if (!popupRoot) return false;
  return popupRoot.childElementCount > 0;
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

function CompanionChatApp({
  uiStore,
  sseHub,
  openExternal,
  onClose,
  onPlanning,
  onReady,
  onOpenMainWindow,
  onSelectServer,
}: {
  readonly uiStore: CompanionUiStore;
  readonly sseHub: CompanionSseHub;
  readonly openExternal: (url: string) => void;
  readonly onClose: () => void;
  readonly onPlanning: (planning: boolean) => void;
  readonly onReady: (() => void) | undefined;
  readonly onOpenMainWindow: OpenMainWindow;
  readonly onSelectServer: ((connectionId: string) => void) | undefined;
}) {
  const ui = useSyncExternalStore(uiStore.subscribe, uiStore.get, uiStore.get);
  const displaySettings = useDeviceDisplaySettingsStore();
  const lightMotion = displaySettings.state?.lightMotion === true;
  const lowerUnfocusedFrameRate = displaySettings.state?.lowerUnfocusedFrameRate !== false;
  useEffect(() => observeStateMotion({ reduceMotion: lightMotion, lowerUnfocusedFrameRate }), [lightMotion, lowerUnfocusedFrameRate]);
  useEffect(() => {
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
  const consoleAreaReleaseRef = useRef<(() => void) | null>(null);
  const popupRootReleaseRef = useRef<(() => void) | null>(null);
  const strings = companionStrings(locale);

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
    if (ui.open) return;
    resetUnifiedViewer();
    closeConversationSurface();
    blurFocusedElement(shellRef.current);
  }, [ui.open]);

  useEffect(() => {
    if (!ui.open) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (hasOpenPopupInside(popupRootRef.current)) return;
      if (shellRef.current?.querySelector('[data-modal-open="true"], .context-rail-fly')) return;
      if (readAdmiralSnapshot().railDrawerOpen) return;
      // 입안하던 것을 실수로 닫지 않는다. '대화로'로 돌아온 뒤 닫는다.
      if (uiStore.planning()) return;
      event.preventDefault();
      blurFocusedElement(shellRef.current);
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ui.open, onClose, uiStore]);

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

  const forgetNotice = useCallback(() => uiStore.update({ notice: null }), [uiStore]);

  const isTargetActive = activeServer !== null && (!ui.connectionId || activeServer.id === ui.connectionId);
  useEffect(() => {
    if (ui.open && !isTargetActive) onReady?.();
  }, [isTargetActive, onReady, ui.open]);

  return (
    <OpenUIHttpsContext.Provider value={handleOpenUIHttps}>
      <ObjectiveLinkOpenProvider value={handleObjectiveLinkOpen}>
        <div
          ref={bindShellRef}
          className="companion-chat-shell console-area"
          role="region"
          aria-label={strings.chatRegionLabel}
          data-companion-chat-root="true"
          data-open={ui.open ? "true" : "false"}
          data-connection-id={activeServer?.id ?? ui.connectionId ?? ""}
          onClick={handleShellClick}
        >
          <ConversationPresenceSurface.Provider value={ui.open && isTargetActive ? "companion" : null}>
            {ui.open && (isTargetActive ? (
              <CompanionServerBody
                store={activeServer}
                locale={locale}
                askNonce={ui.openAsk ? ui.selectionNonce : 0}
                planNonce={ui.openPlan ? ui.selectionNonce : 0}
                composerNonce={ui.openComposer ? ui.selectionNonce : 0}
                leaveStageNonce={ui.leaveStageNonce}
                notice={ui.notice}
                onNoticeShown={forgetNotice}
                events={sseHub}
                onPlanning={onPlanning}
                onReady={onReady}
                onOpenMainWindow={onOpenMainWindow}
                onSelectServer={onSelectServer}
              />
            ) : (
              <section className="companion-chat-empty" data-companion-chat-state="no-connection">
                <p className="companion-chat-empty-title">{strings.disconnectedTitle}</p>
                <p className="companion-chat-empty-body">{strings.disconnectedBody}</p>
              </section>
            ))}
          </ConversationPresenceSurface.Provider>
          <QuotaSignInHost />
          <CommodoreCreateModal />
          <UnifiedMediaViewerHost language={locale} />
          <div className="console-area-popup-root" ref={bindPopupRootRef} />
        </div>
      </ObjectiveLinkOpenProvider>
    </OpenUIHttpsContext.Provider>
  );
}

function CompanionServerBody({
  store,
  locale,
  askNonce,
  planNonce,
  composerNonce,
  leaveStageNonce,
  notice,
  onNoticeShown,
  events,
  onPlanning,
  onReady,
  onOpenMainWindow,
  onSelectServer,
}: {
  readonly store: ServerStore;
  readonly locale: CompanionChatLocale;
  readonly askNonce: number;
  readonly planNonce: number;
  readonly composerNonce: number;
  readonly leaveStageNonce: number;
  readonly notice: CompanionChatNotice | null;
  readonly onNoticeShown: () => void;
  readonly events: CompanionChatEvents;
  readonly onPlanning: (planning: boolean) => void;
  readonly onReady: (() => void) | undefined;
  readonly onOpenMainWindow: OpenMainWindow;
  readonly onSelectServer: ((connectionId: string) => void) | undefined;
}) {
  const status = useSlotValue(store.connection.status);
  const strings = companionStrings(locale);
  const connectionId = store.id;

  // 모델 칩의 「라우팅 풀 열기」: 이 창에는 모델 페이지가 없으므로 메인 창이 이 서버의 모델 페이지를 연다.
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

  const navigation = useMemo(() => ({
    onPlanStage: onPlanning,
    openCommodore: (commodoreId: string, options?: { readonly askId?: string | undefined; readonly objectiveId?: string | undefined }) => {
      onOpenMainWindow({
        connectionId,
        commodoreId,
        ...(options?.objectiveId
          ? { objectiveId: options.objectiveId }
          : options?.askId ? { askId: options.askId } : {}),
      });
    },
    openObjective: (objectiveId: string, commodoreId?: string | null) => {
      onOpenMainWindow({ connectionId, objectiveId, ...(commodoreId ? { commodoreId } : {}) });
    },
    openTaskforce: (taskforceId: string) => {
      onOpenMainWindow({ connectionId, screen: { surface: "taskforce", taskforceId } });
    },
  }), [onOpenMainWindow, onPlanning, connectionId]);

  const unreachable = status === "closed" || status === "unauthorized" || status === "incompatible";
  useEffect(() => {
    if (unreachable) onReady?.();
  }, [onReady, unreachable]);

  if (unreachable) {
    return (
      <section className="companion-chat-empty" data-companion-chat-state={status}>
        <p className="companion-chat-empty-title">{strings.disconnectedTitle}</p>
        <p className="companion-chat-empty-body">{strings.disconnectedBody}</p>
        {status === "unauthorized" ? null : (
          <button type="button" className="companion-chat-action-btn" onClick={() => store.reopenByUser()}>
            {strings.reconnectLabel}
          </button>
        )}
      </section>
    );
  }

  return <CompanionAdmiralChat key={store.id} language={locale} askNonce={askNonce} planNonce={planNonce} composerNonce={composerNonce} leaveStageNonce={leaveStageNonce} notice={notice} onNoticeShown={onNoticeShown} server={store} events={events} onReady={onReady} onSelectServer={onSelectServer} navigation={navigation} />;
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

/**
 * Independent Desktop Companion chat mount (`@fleet-console/screen/companion-chat`).
 *
 * Mounts one server's Admiral conversation directly on that connection, without the main Fleet
 * Console window or settings writes. Commodores, objectives and taskforces open in the main window.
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
  const uiStore = createCompanionUiStore(initialTheme, initialLocale);
  const sseHub = createCompanionSseHub((connection) => {
    uiStore.update({ connection });
  });

  let installedFor: ServerStore | null = null;
  let releaseAdmiral: (() => void) | undefined;

  const switchActiveServer = (nextStore: ServerStore | null): void => {
    if (activeServerController.active() === nextStore) return;
    // Disconnecting SSE also emits a UI update. Suspend first so it cannot reinstall the old Admiral.
    activeServerController.suspendForSwitch();
    releaseAdmiral?.();
    releaseAdmiral = undefined;
    installedFor = null;
    sseHub.connect(null);
    resetUnmigratedStoresForConnectionSwitch();
    activeServerController.commitSwitch(nextStore);
    sseHub.connect(nextStore);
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
  uiStore.setTarget(options.initialTarget);

  const cleanups: Array<() => void> = [];
  cleanups.push(() => sseHub.dispose());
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

  const hydrateObjectiveRecordsForStore = (store: ServerStore): void => {
    void fetchObjectiveRecords(null, undefined, store)
      .then((records) => {
        hydrateServerObjectiveRecords(store, records);
      })
      .catch(() => undefined);
  };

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
      hydrateObjectiveRecordsForStore(store);
      void refreshCommodoreList(store).catch(() => undefined);
      void ensureDisplaySettingsLoaded().catch(() => undefined);
      void loadGlobalSettings(undefined, store).catch(() => undefined);
    };
    releaseServer = store.subscribeStatus(onStatus);
    onStatus();
  };
  cleanups.push(() => releaseServer?.());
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
      if (store) {
        hydrateObjectiveRecordsForStore(store);
        void loadGlobalSettings(undefined, store).catch(() => undefined);
      }
      void ensureDisplaySettingsLoaded().catch(() => undefined);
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

  // The Admiral's transcript and reconnect handlers live only while its chat is open.
  const syncAdmiral = (): void => {
    const ui = uiStore.get();
    const active = activeServerController.active();
    const store = ui.open && active && (!ui.connectionId || ui.connectionId === active.id) ? active : null;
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
      getConnection: () => uiStore.get().connection,
      subscribe: (listener) => uiStore.subscribe(listener),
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
        // 사령관 대화는 콘솔 본 창에서 연다.
        if (surfaceId === COMMODORE_SURFACE_ID) {
          return typeof params?.commodoreId === "string" && openInMainWindow({ commodoreId: params.commodoreId });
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
    open: (commodoreId) => openInMainWindow({ commodoreId }),
    language: () => uiStore.get().locale,
    conversationActive: () => uiStore.get().open,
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
    objectiveRecords: baseCaps.objectiveRecords,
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
    openObjective: (objectiveId) => { openInMainWindow({ objectiveId }); },
    openObjectiveFromCluster: (_theaterId, objectiveId) => { openInMainWindow({ objectiveId }); },
    revealObjective: ({ objectiveId }) => { openInMainWindow({ objectiveId }); },
  };

  cleanups.push(() => hostSnapshots.clear());
  cleanups.push(installCommodoreList(retainedEvents));
  cleanups.push(connectWorldStoreEvents(retainedEvents));
  cleanups.push(installCommodoreState(commodoreDeps));
  cleanups.push(installTaskforces(commodoreDeps));
  cleanups.push(connectCommodoreConversation(commodoreDeps.conversation));
  cleanups.push(installCommodoreHost(commodoreHost));
  cleanups.push(installObjectiveState(objectivesDeps, commodoreHost));
  cleanups.push(installCommodoreBoard(companionBoard));
  cleanups.push(installQuotaClient({
    api: baseCaps.api,
    settings: createSettingsDocumentApi("/api/v1/settings/quota"),
  }));
  bindGroupClusterSource(objectivesClusterSource);
  publishConversationClusters(objectivesClusterSource.get());
  cleanups.push(
    objectivesClusterSource.subscribe(() => {
      publishConversationClusters(objectivesClusterSource.get());
    }),
  );
  cleanups.push(registerAdmiralContextRail());
  cleanups.push(registerObjectiveDetailOpener(({ objectiveId, commodoreId }) => {
    openInMainWindow({ objectiveId, ...(commodoreId ? { commodoreId } : {}) });
  }));

  watchActiveServer();
  cleanups.push(serverRegistry.activeId.subscribe(watchActiveServer));

  const runtimeValue = {
    slots,
    storage,
    servers: serverRegistry,
    serverAccess: activeServerController,
  };

  const onPlanning = (planning: boolean): void => {
    uiStore.setPlanning(planning);
    options.onPlanning?.(planning);
  };

  let unmounted = false;
  const setTarget = (next: CompanionChatTarget): void => {
    if (unmounted) return;
    if (next.open) syncActiveServerForConnection(next.connectionId);
    // 새로 그린 화면이 무대를 한 번 더 띄우지 않도록 먼저 나온다.
    if (leavesStage(next) && uiStore.planning()) leaveAdmiralPlanStage();
    uiStore.setTarget(next);
  };

  const reactRoot: Root = createRoot(root);
  reactRoot.render(
    <StrictMode>
      <ScreenRuntimeProvider value={runtimeValue}>
        <GroupClusterProvider value={objectivesClusterSource}>
          <ScreenPopupLayerProvider screenRoot={root} target="console-area">
            <CompanionChatApp
              uiStore={uiStore}
              sseHub={sseHub}
              openExternal={(url) => slots.shell.openExternal(url)}
              onClose={options.onClose}
              onPlanning={onPlanning}
              onReady={options.onReady}
              onOpenMainWindow={options.onOpenMainWindow}
              onSelectServer={options.onSelectServer}
            />
          </ScreenPopupLayerProvider>
        </GroupClusterProvider>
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
