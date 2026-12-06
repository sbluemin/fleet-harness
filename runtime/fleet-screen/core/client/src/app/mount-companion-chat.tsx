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
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { bindConsoleAreaElement, bindConsoleAreaPopupRoot } from "@fleet-console/ui/console-area";
import { setPopupLayerFallbackWarning } from "@fleet-console/ui/popup-layer";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import {
  missionTitle,
  PERSON_HOLD_TARGETS,
  type Objective,
  type ObjectiveCriterionProposal,
  type ObjectiveResult,
} from "@fleet-console/protocol/features/objectives/shared/types";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import {
  APPROVAL_CHANNEL,
  APPROVAL_LIST_ROUTE,
  APPROVAL_NOTICE_CHANNEL,
  type ApprovalDecision,
  type ApprovalRequestView,
  type ApprovalSnapshot,
} from "@fleet-console/protocol/foundation/approval/contract";

import "../styles/theme.css";
import "../styles/layout.css";
import "../styles/components.css";
import "../../../../features/commodore/client/commodore.css";
import "../../../../features/objectives/client/objectives.css";
import "./companion-chat.css";

import type { DeviceStorage, ScreenHandle, ScreenSlots, ServerEventStream } from "../../../../slots/index.js";
import { installCommodoreBoard, subscribeObjective } from "../../../../features/commodore/client/board.js";
import { CommodoreAvatar } from "../../../../features/commodore/client/commodore-avatar.js";
import { errorWord } from "../../../../features/commodore/client/commodore-chat.js";
import { CommodoreChatPane } from "../../../../features/commodore/client/commodore-chat-pane.js";
import { focusCommodoreComposer } from "../../../../features/commodore/client/commodore-composer-bridge.js";
import {
  installCommodoreList,
  readCommodoreList,
  refreshCommodoreList,
  subscribeCommodoreList,
  waitForInflightCommodoreListRefresh,
} from "../../../../features/commodore/client/commodore-list.js";
import {
  commodoreBoardOf,
  commodoreRevision,
  installCommodoreState,
  loadCommodore,
  loadTranscript,
  noteCommodoreLanguage,
  openAsks,
  readCommodore,
  subscribeCommodore,
  transcriptNeeded,
  useCommodore,
} from "../../../../features/commodore/client/commodore-state.js";
import type { CommodoreClientDeps } from "../../../../features/commodore/client/deps.js";
import { getT as getCommodoreT } from "../../../../features/commodore/client/i18n/index.js";
import { useCommodoreOpenUIPort } from "../../../../features/commodore/client/openui-ports.js";
import { fetchCommodores } from "../../../../features/commodore/client/theaters-api.js";
import type { CommodoreClientHost, CommodoreClientSnapshot } from "../../../../features/commodore/shared/contracts/client.js";
import { deriveObjectiveSignal } from "../../../../features/companion/client/companion-commodore-source.js";
import {
  commodoreBoard as objectivesCommodoreBoard,
  installCommodoreHost,
} from "../../../../features/objectives/client/board-commodore.js";
import type { ObjectivesClientDeps } from "../../../../features/objectives/client/deps.js";
import { resultFileUrl } from "../../../../features/objectives/client/file-urls.js";
import {
  isFollowupSelectable,
  newBatchId,
  openFollowups,
} from "../../../../features/objectives/client/followups.js";
import { getT as getObjectivesT } from "../../../../features/objectives/client/i18n/index.js";
import { ObjectiveLinkOpenProvider } from "../../../../features/objectives/client/link-text.js";
import {
  applyObjectiveResponse,
  findAnyObjective,
  finishedObjectives,
  installObjectiveState,
  loadFinishedObjectives,
  loadObjective,
  objectivesApi,
  post,
  readBoard,
  returnPersonHold,
  subscribeObjectiveOrFinished,
  useObjectiveBoard,
} from "../../../../features/objectives/client/objectives-state.js";
import { bytesLabel, EvidenceTextContent } from "../../../../features/objectives/client/result-content.js";
import { Retrospective } from "../../../../features/objectives/client/retrospective.js";
import type { CommodoreBoardClient } from "../../../../features/objectives/shared/commodore-board-client.js";
import {
  formatCommodoreStatusLabel,
  resolveCommodoreStatus,
} from "../../../../features/the-world/shared/commodore-status-projection.js";
import {
  AgentChatTranscript,
  AgentConversation,
  AgentDecisionCard,
  AgentLedger,
} from "../../../../features/execution/client/agent/index.js";
import { OpenUIHttpsContext } from "../../../../features/execution/client/agent/openui-boundary.js";
import { answerApproval, type ApprovalItem } from "../../../../features/execution/client/approval/store.js";
import {
  closeConversationSurface,
  getConversationSurface,
  openConversationSurface,
  subscribeConversationSurface,
} from "../../../../features/workspace/client/conversation/conversation-surface-store.js";
import { bindConsoleRouteBase } from "../integration/console-location.js";
import { createClientCapabilities } from "../integration/http-capabilities.js";
import { ScreenPopupLayerProvider } from "../integration/screen-popup-layer.js";
import { setActiveTheme } from "../integration/store.js";
import { bindViewModeLayoutPolicy } from "../integration/view-mode-store.js";
import { createLayoutPolicyStore } from "../runtime/layout-policy.js";
import { ScreenRuntimeProvider, useActiveServerStore, useScreenRuntime, useSlotValue } from "../runtime/screen-context.js";
import { bindScreenRuntimeHost } from "../runtime/screen-runtime.js";
import { createScreenStorage } from "../runtime/screen-storage.js";
import { bindActiveServerController, createActiveServerController } from "../runtime/server-bucket.js";
import { createServerStoreRegistry, type ServerStore } from "../runtime/server-store.js";

export type CompanionChatTheme = "dark" | "light";
export type CompanionChatLocale = "en" | "ko";
export type CompanionConnectionKind = "home" | "remote" | "wsl";

export interface CompanionConnectionMeta {
  readonly kind: CompanionConnectionKind;
  readonly label: string;
}

export interface CompanionChatAnchor {
  readonly x: number;
  readonly y: number;
  readonly width?: number;
  readonly height?: number;
}

export interface CompanionChatTarget {
  readonly open: boolean;
  readonly commodoreId: string | null;
  readonly connectionId?: string | null;
  readonly displayLabel?: string | null;
  readonly anchor?: CompanionChatAnchor | null;
  readonly openAsk?: boolean;
}

export interface CompanionChatOptions {
  readonly initialTarget: CompanionChatTarget;
  readonly initialTheme?: CompanionChatTheme;
  readonly initialLocale?: string;
  readonly connectionMetaById?: Readonly<Record<string, CompanionConnectionMeta>>;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null, connectionId?: string | null) => void) | null;
  readonly onSelectCommodore?: ((commodoreId: string, displayLabel: string | null, connectionId?: string | null) => void) | null;
  readonly onCycleAttention?: (() => void) | null;
}

export interface CompanionChatHandle extends ScreenHandle {
  setTarget(next: CompanionChatTarget): void;
  setTheme(theme: CompanionChatTheme): void;
  setLocale(locale: string): void;
  setConnectionMeta?(meta: Readonly<Record<string, CompanionConnectionMeta>>): void;
}

interface CompanionUiSnapshot {
  readonly open: boolean;
  readonly commodoreId: string | null;
  readonly connectionId: string | null;
  readonly displayLabel: string | null;
  readonly openAsk: boolean;
  readonly selectionNonce: number;
  readonly theme: CompanionChatTheme;
  readonly locale: CompanionChatLocale;
  readonly connection: "connecting" | "live" | "offline";
  readonly objectiveDrawerOpen: boolean;
  readonly selectedObjectiveId: string | null;
  readonly connectionMetaById: Readonly<Record<string, CompanionConnectionMeta>>;
}

interface CompanionUiStore {
  get(): CompanionUiSnapshot;
  subscribe(listener: () => void): () => void;
  setTarget(next: CompanionChatTarget): void;
  setTheme(theme: CompanionChatTheme): void;
  setLocale(locale: string): void;
  setConnection(next: "connecting" | "live" | "offline"): void;
  setConnectionMeta(meta: Readonly<Record<string, CompanionConnectionMeta>>): void;
  openObjectiveDrawer(objectiveId?: string | null): void;
  closeObjectiveDrawer(): void;
  toggleObjectiveDrawer(): void;
}

const COMMODORE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function normalizeLocale(raw: string | undefined): CompanionChatLocale {
  return typeof raw === "string" && raw.toLowerCase().startsWith("ko") ? "ko" : "en";
}

function normalizeCommodoreId(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return COMMODORE_UUID_RE.test(trimmed) ? trimmed : null;
}

function normalizeConnectionId(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeDisplayLabel(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function createCompanionUiStore(initial: {
  readonly target: CompanionChatTarget;
  readonly theme: CompanionChatTheme;
  readonly locale: CompanionChatLocale;
  readonly connectionMetaById?: Readonly<Record<string, CompanionConnectionMeta>>;
}): CompanionUiStore {
  const initialId = normalizeCommodoreId(initial.target.commodoreId);
  const initialConnId = normalizeConnectionId(initial.target.connectionId);
  const initialOpen = initial.target.open && initialId !== null;
  let snapshot: CompanionUiSnapshot = {
    open: initialOpen,
    commodoreId: initialId,
    connectionId: initialConnId,
    displayLabel: normalizeDisplayLabel(initial.target.displayLabel),
    openAsk: initialOpen && initial.target.openAsk === true,
    selectionNonce: initialOpen ? 1 : 0,
    theme: initial.theme,
    locale: initial.locale,
    connection: "connecting",
    objectiveDrawerOpen: false,
    selectedObjectiveId: null,
    connectionMetaById: initial.connectionMetaById ?? {},
  };
  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const listener of [...listeners]) listener();
  };

  return {
    get: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setTarget(next) {
      const nextId = normalizeCommodoreId(next.commodoreId);
      const nextOpen = next.open && nextId !== null;
      const nextConnId = next.connectionId !== undefined
        ? normalizeConnectionId(next.connectionId)
        : (nextOpen ? snapshot.connectionId : null);
      const nextLabel = normalizeDisplayLabel(next.displayLabel);
      const nextOpenAsk = nextOpen && next.openAsk === true;
      // Every open selection bumps selectionNonce so re-clicking the same commodore still focuses the composer.
      const nextNonce = nextOpen ? snapshot.selectionNonce + 1 : snapshot.selectionNonce;
      const commodoreChanged = snapshot.commodoreId !== nextId || snapshot.connectionId !== nextConnId || !nextOpen;
      const nextDrawerOpen = commodoreChanged ? false : snapshot.objectiveDrawerOpen;
      const nextSelectedObjectiveId = commodoreChanged ? null : snapshot.selectedObjectiveId;
      if (
        snapshot.open === nextOpen
        && snapshot.commodoreId === nextId
        && snapshot.connectionId === nextConnId
        && snapshot.displayLabel === nextLabel
        && snapshot.openAsk === nextOpenAsk
        && snapshot.selectionNonce === nextNonce
        && snapshot.objectiveDrawerOpen === nextDrawerOpen
        && snapshot.selectedObjectiveId === nextSelectedObjectiveId
      ) {
        return;
      }
      snapshot = {
        ...snapshot,
        open: nextOpen,
        commodoreId: nextId,
        connectionId: nextConnId,
        displayLabel: nextLabel,
        openAsk: nextOpenAsk,
        selectionNonce: nextNonce,
        objectiveDrawerOpen: nextDrawerOpen,
        selectedObjectiveId: nextSelectedObjectiveId,
      };
      emit();
    },
    setTheme(theme) {
      if (snapshot.theme === theme) return;
      snapshot = { ...snapshot, theme };
      emit();
    },
    setLocale(locale) {
      const normalized = normalizeLocale(locale);
      if (snapshot.locale === normalized) return;
      snapshot = { ...snapshot, locale: normalized };
      emit();
    },
    setConnection(connection) {
      if (snapshot.connection === connection) return;
      snapshot = { ...snapshot, connection };
      emit();
    },
    setConnectionMeta(meta) {
      snapshot = { ...snapshot, connectionMetaById: meta };
      emit();
    },
    openObjectiveDrawer(objectiveId) {
      const normalized = typeof objectiveId === "string" && objectiveId.trim().length > 0 ? objectiveId.trim() : null;
      if (snapshot.objectiveDrawerOpen && snapshot.selectedObjectiveId === normalized) return;
      snapshot = {
        ...snapshot,
        objectiveDrawerOpen: true,
        selectedObjectiveId: normalized,
      };
      emit();
    },
    closeObjectiveDrawer() {
      if (!snapshot.objectiveDrawerOpen && snapshot.selectedObjectiveId === null) return;
      snapshot = {
        ...snapshot,
        objectiveDrawerOpen: false,
        selectedObjectiveId: null,
      };
      emit();
    },
    toggleObjectiveDrawer() {
      if (snapshot.objectiveDrawerOpen) {
        snapshot = {
          ...snapshot,
          objectiveDrawerOpen: false,
          selectedObjectiveId: null,
        };
      } else {
        snapshot = {
          ...snapshot,
          objectiveDrawerOpen: true,
        };
      }
      emit();
    },
  };
}

interface CompanionApprovalStore {
  subscribe(listener: () => void): () => void;
  revision(): number;
  itemsFor(connectionId: string | null | undefined): readonly ApprovalItem[];
  fetchFor(store: ServerStore | null): void;
  applySnapshotFor(connectionId: string, payload: unknown): void;
  removeItem(connectionId: string, id: string): void;
  dispose(): void;
}

function parseApprovalItem(value: unknown): ApprovalItem | null {
  if (!value || typeof value !== "object") return null;
  const rec = value as Partial<ApprovalRequestView>;
  if (typeof rec.id !== "string" || typeof rec.type !== "string" || rec.status !== "pending") return null;
  if (typeof rec.createdAt !== "number") return null;
  const payload = rec.payload && typeof rec.payload === "object" && !Array.isArray(rec.payload)
    ? (rec.payload as Readonly<Record<string, unknown>>)
    : {};
  return {
    id: rec.id,
    type: rec.type,
    createdAt: rec.createdAt,
    ...(typeof rec.expiresAt === "number" ? { expiresAt: rec.expiresAt } : {}),
    payload,
  };
}

const EMPTY_APPROVALS: readonly ApprovalItem[] = [];

function createCompanionApprovalStore(): CompanionApprovalStore {
  const byServer = new Map<string, readonly ApprovalItem[]>();
  const generations = new Map<string, number>();
  const listeners = new Set<() => void>();
  let rev = 0;
  let disposed = false;

  const emit = (): void => {
    rev += 1;
    for (const listener of [...listeners]) listener();
  };

  const applySnapshotFor = (connectionId: string, payload: unknown): void => {
    if (disposed) return;
    const requests = payload && typeof payload === "object" ? (payload as Partial<ApprovalSnapshot>).requests : undefined;
    const next = Array.isArray(requests)
      ? requests.flatMap((entry) => {
          const parsed = parseApprovalItem(entry);
          return parsed ? [parsed] : [];
        })
      : [];
    byServer.set(connectionId, next);
    emit();
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    revision: () => rev,
    itemsFor(connectionId) {
      if (!connectionId) return EMPTY_APPROVALS;
      return byServer.get(connectionId) ?? EMPTY_APPROVALS;
    },
    fetchFor(store) {
      if (disposed || !store) return;
      const status = store.connection.status.get();
      if (status !== "open" && status !== "reconnecting") return;
      const connId = store.id;
      const gen = (generations.get(connId) ?? 0) + 1;
      generations.set(connId, gen);
      void store
        .request(`/api/v1/${APPROVAL_LIST_ROUTE}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        })
        .then(async (response) => {
          if (disposed || !response.ok || generations.get(connId) !== gen) return;
          const payload = await response.json();
          if (disposed || generations.get(connId) !== gen) return;
          applySnapshotFor(connId, payload);
        })
        .catch(() => undefined);
    },
    applySnapshotFor,
    removeItem(connectionId, id) {
      const current = byServer.get(connectionId);
      if (!current || !current.some((item) => item.id === id)) return;
      byServer.set(connectionId, current.filter((item) => item.id !== id));
      emit();
    },
    dispose() {
      disposed = true;
      byServer.clear();
      generations.clear();
      listeners.clear();
    },
  };
}

interface CompanionMultiServerRosterStore {
  subscribe(listener: () => void): () => void;
  listFor(connectionId: string): readonly ConsoleCommodoreSummary[];
  fetchFor(store: ServerStore | null): void;
  dispose(): void;
}

const EMPTY_ROSTER: readonly ConsoleCommodoreSummary[] = [];

function createCompanionMultiServerRosterStore(): CompanionMultiServerRosterStore {
  const byServer = new Map<string, readonly ConsoleCommodoreSummary[]>();
  const generations = new Map<string, number>();
  const listeners = new Set<() => void>();
  let disposed = false;

  const emit = (): void => {
    for (const listener of [...listeners]) listener();
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    listFor(connectionId) {
      return byServer.get(connectionId) ?? EMPTY_ROSTER;
    },
    fetchFor(store) {
      if (disposed || !store) return;
      const status = store.connection.status.get();
      if (status !== "open" && status !== "reconnecting") return;
      const connId = store.id;
      const gen = (generations.get(connId) ?? 0) + 1;
      generations.set(connId, gen);
      void fetchCommodores(undefined, store)
        .then((res) => {
          if (disposed || generations.get(connId) !== gen) return;
          byServer.set(connId, Array.isArray(res?.commodores) ? res.commodores : []);
          emit();
        })
        .catch(() => undefined);
    },
    dispose() {
      disposed = true;
      byServer.clear();
      generations.clear();
      listeners.clear();
    },
  };
}

interface CompanionSseHub {
  subscribe(channel: string, listener: (payload: unknown) => void): () => void;
  onReconnect(listener: () => void): () => void;
  connect(store: ServerStore | null): void;
  dispose(): void;
}

/**
 * Lightweight SSE consumer bound strictly to the home server's existing `/api/v1/objectives/events`
 * stream. Delivers `commodore` channel frames and theater-change list refreshes directly to
 * `installCommodoreList` / `installCommodoreState` without polling unrelated main-window resources.
 */
function createCompanionSseHub(
  onConnectionState: (state: "connecting" | "live" | "offline") => void,
): CompanionSseHub {
  const channelListeners = new Map<string, Set<(payload: unknown) => void>>();
  const reconnectListeners = new Set<() => void>();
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

    const stream = store.events("/api/v1/objectives/events");
    activeStream = stream;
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
        }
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
    connect(store) {
      if (disposed || store === activeStore) return;
      statusCleanup?.();
      statusCleanup = null;
      closeStream();
      activeStore = store;
      hasOpenedOnce = false;
      needsReconnectNotify = false;
      if (!store) {
        onConnectionState("offline");
        return;
      }
      const handleStatus = (): void => {
        if (disposed || activeStore !== store) return;
        const status = store.connection.status.get();
        if (status === "open" || status === "reconnecting") {
          openStreamFor(store);
          if (status === "open") {
            void refreshCommodoreList(store).catch(() => undefined);
          }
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

function focusComposerElement(commodoreId: string, container: HTMLElement | null): boolean {
  if (focusCommodoreComposer(commodoreId)) return true;
  const editable = container?.querySelector<HTMLElement>('.objectives-commodore-composer-input[contenteditable="true"], textarea, input[type="text"]');
  if (editable && !editable.hasAttribute("disabled")) {
    editable.focus({ preventScroll: true });
    return true;
  }
  return false;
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
  if (locale === "ko") {
    return {
      closeLabel: "대화 닫기",
      openConsoleLabel: "콘솔 열기",
      objectivesLabel: "목표",
      objectivesDrawerLabel: "목표 현황",
      objectivesBackLabel: "목록",
      objectivesCloseLabel: "목표 닫기",
      objectivesEmpty: "진행 중인 목표가 아직 없어요.",
      objectivesLoading: "목표를 불러오는 중…",
      objectivesNotFound: "목표를 찾을 수 없어요.",
      objectivesOpenInConsole: "콘솔에서 열기",
      objectivesCompletedHeading: "완료됨",
      objectivesMissionsHeading: "임무",
      objectivesCriteriaHeading: "달성 기준",
      objectivesProposalsHeading: "기준 제안",
      objectivesReviewHeading: "검토 대기",
      objectivesResultsHeading: "결과 · PR",
      objectivesApprove: "승인",
      objectivesReject: "거절",
      objectivesApproveAll: "모두 승인",
      objectivesComplete: "완료 승인",
      objectivesGiveBack: "사령관에게 돌려주기",
      objectivesReviewBlocked: "기준 제안을 먼저 처리하세요.",
      objectivesCommenceHeading: "계획 승인 · 착수",
      objectivesCommenceAction: "계획 승인 및 착수",
      objectivesExtendAction: "범위 넓히기 · 피드백",
      objectivesExtendPlaceholder: "수정 요청이나 추가 범위를 입력하세요…",
      objectivesExtendSubmit: "연장 요청",
      objectivesCancel: "취소",
      objectivesFollowupsHeading: "후속 후보",
      objectivesFollowupsSelected: (count: number) => `${count}건 선택됨 (완료 시 생성)`,
      objectivesRetroHeading: "회고",
      objectivesEvidenceBack: "목표로",
      objectivesEvidenceLabel: "증거",
      approvalsHeading: (count: number) => `승인 대기 ${count}건`,
      approvalsApprove: "승인",
      approvalsReject: "거절",
      approvalsComputerUse: "컴퓨터 사용 승인",
      approvalsDescription: "사령관 소개 변경 승인",
      approvalsToolDefault: "도구 실행 승인",
      approvalsFailed: "승인 응답을 처리하지 못했어요.",
      connectionBadgeRemote: "Remote",
      connectionBadgeWsl: "WSL",
      objectivesStatusCriteria: (count: number) => `기준 제안 ${count}`,
      objectivesStatusReview: "검토 대기",
      objectivesStatusHandoff: "인계 대기",
      objectivesStatusAttention: "확인 필요",
      objectivesStatusActive: "진행 중",
      objectivesStatusDone: "완료",
      objectivesStatusDraft: "시작 전",
      objectivesMissionSummary: (done: number, total: number) => `임무 ${done}/${total}`,
      objectivesCriteriaSummary: (met: number, total: number) => `기준 ${met}/${total}`,
      objectivesResultSummary: (count: number) => `결과 ${count}`,
      objectivesProposalKind: (kind: ObjectiveCriterionProposal["kind"]) => (
        kind === "add" ? "추가" : kind === "revise" ? "수정" : kind === "retire" ? "제거" : "재확인"
      ),
      objectivesActionFailed: "요청을 처리하지 못했어요.",
      switchCommodoreLabel: "사령관 전환",
      otherAttentionLabel: (count: number) => `확인 대기 사령관 ${count}명`,
      waitingTitle: "사령관을 선택하세요",
      waitingBody: "바탕화면의 3D 사령관을 클릭하면 이 창에서 바로 대화할 수 있습니다.",
      connectingTitle: "로컬 Fleet Console에 연결하는 중…",
      connectingBody: "연결이 열리면 선택한 사령관과의 대화가 자동으로 이어집니다.",
      disconnectedTitle: "로컬 Fleet Console 연결이 닫혀 있습니다",
      disconnectedBody: "다시 연결하거나 메인 창을 열어 상태를 확인하세요.",
      reconnectLabel: "다시 연결",
      statusConnecting: "연결 중…",
      statusOffline: "오프라인",
      statusWorking: "응답 중…",
      statusReady: "대화 가능",
      chatRegionLabel: "컴패니언 사령관 채팅",
    } as const;
  }
  return {
    closeLabel: "Close chat",
    openConsoleLabel: "Open Console",
    objectivesLabel: "Goals",
    objectivesDrawerLabel: "Objectives",
    objectivesBackLabel: "List",
    objectivesCloseLabel: "Close goals",
    objectivesEmpty: "No objectives yet.",
    objectivesLoading: "Loading objective…",
    objectivesNotFound: "Objective not found.",
    objectivesOpenInConsole: "Open in Console",
    objectivesCompletedHeading: "Completed",
    objectivesMissionsHeading: "Missions",
    objectivesCriteriaHeading: "Criteria",
    objectivesProposalsHeading: "Criteria proposals",
    objectivesReviewHeading: "Ready for review",
    objectivesResultsHeading: "Results & PRs",
    objectivesApprove: "Approve",
    objectivesReject: "Reject",
    objectivesApproveAll: "Approve all",
    objectivesComplete: "Complete",
    objectivesGiveBack: "Give back",
    objectivesReviewBlocked: "Resolve criteria proposals first.",
    objectivesCommenceHeading: "Plan approval",
    objectivesCommenceAction: "Approve & commence",
    objectivesExtendAction: "Extend / feedback",
    objectivesExtendPlaceholder: "Describe follow-up changes or feedback…",
    objectivesExtendSubmit: "Send extension",
    objectivesCancel: "Cancel",
    objectivesFollowupsHeading: "Follow-up candidates",
    objectivesFollowupsSelected: (count: number) => `${count} selected (created on complete)`,
    objectivesRetroHeading: "Retrospective",
    objectivesEvidenceBack: "Back to goal",
    objectivesEvidenceLabel: "Evidence",
    approvalsHeading: (count: number) => `${count} pending approval${count === 1 ? "" : "s"}`,
    approvalsApprove: "Approve",
    approvalsReject: "Reject",
    approvalsComputerUse: "Computer use approval",
    approvalsDescription: "Description update approval",
    approvalsToolDefault: "Tool execution approval",
    approvalsFailed: "Could not submit approval decision.",
    connectionBadgeRemote: "Remote",
    connectionBadgeWsl: "WSL",
    objectivesStatusCriteria: (count: number) => `${count} criteria`,
    objectivesStatusReview: "Review",
    objectivesStatusHandoff: "Handoff",
    objectivesStatusAttention: "Needs input",
    objectivesStatusActive: "Active",
    objectivesStatusDone: "Done",
    objectivesStatusDraft: "Draft",
    objectivesMissionSummary: (done: number, total: number) => `${done}/${total} missions`,
    objectivesCriteriaSummary: (met: number, total: number) => `${met}/${total} criteria`,
    objectivesResultSummary: (count: number) => `${count} result${count === 1 ? "" : "s"}`,
    objectivesProposalKind: (kind: ObjectiveCriterionProposal["kind"]) => (
      kind === "add" ? "Add" : kind === "revise" ? "Revise" : kind === "retire" ? "Retire" : "Recheck"
    ),
    objectivesActionFailed: "Could not complete action.",
    switchCommodoreLabel: "Switch Commodore",
    otherAttentionLabel: (count: number) => `${count} other Commodore${count === 1 ? "" : "s"} needing attention`,
    waitingTitle: "Select a Commodore",
    waitingBody: "Click a 3D Commodore on your desktop to chat here.",
    connectingTitle: "Connecting to local Fleet Console…",
    connectingBody: "Your conversation with the selected Commodore will resume once connected.",
    disconnectedTitle: "Local Fleet Console connection is closed",
    disconnectedBody: "Reconnect or open the main window to check its status.",
    reconnectLabel: "Reconnect",
    statusConnecting: "Connecting…",
    statusOffline: "Offline",
    statusWorking: "Working…",
    statusReady: "Ready",
    chatRegionLabel: "Companion Commodore chat",
  } as const;
}

interface SwitcherCommodoreItem {
  readonly key: string;
  readonly connectionId: string;
  readonly connectionKind: CompanionConnectionKind;
  readonly connectionLabel: string;
  readonly commodoreId: string;
  readonly label: string;
  readonly statusText: string;
  readonly statusTone: "idle" | "live" | "warn" | "error";
  readonly mongleState: ReturnType<typeof resolveCommodoreStatus>["mongleState"];
  readonly needsAttention: boolean;
}

function resolveConnectionMeta(
  store: ServerStore,
  connectionMetaById: Readonly<Record<string, CompanionConnectionMeta>>,
): CompanionConnectionMeta {
  const fromMeta = connectionMetaById[store.id];
  if (fromMeta) return fromMeta;
  const detail = store.connection.detail.get();
  const kind: CompanionConnectionKind = store.connection.kind === "home"
    ? "home"
    : (detail?.toUpperCase() === "WSL" ? "wsl" : "remote");
  return {
    kind,
    label: store.connection.label.get() || store.id,
  };
}

function formatConnectionBadge(
  meta: CompanionConnectionMeta,
  strings: ReturnType<typeof companionStrings>,
): string | null {
  if (meta.kind === "home") return null;
  if (meta.kind === "wsl") {
    return meta.label.toLowerCase().includes("wsl")
      ? meta.label
      : `${strings.connectionBadgeWsl} · ${meta.label}`;
  }
  return meta.label || strings.connectionBadgeRemote;
}

function itemMatchesCommodore(
  item: ApprovalItem,
  commodoreId: string,
  objectiveIds: ReadonlySet<string>,
): boolean {
  const payload = item.payload;
  if (payload.targetId === commodoreId || payload.proposerId === commodoreId || payload.commodoreId === commodoreId) {
    return true;
  }
  if (typeof payload.objectiveId === "string" && objectiveIds.has(payload.objectiveId)) {
    return true;
  }
  return false;
}

function useSwitcherRosterRevision(
  approvalStore: CompanionApprovalStore,
  rosterStore: CompanionMultiServerRosterStore,
): number {
  const runtime = useScreenRuntime();
  const revRef = useRef(0);
  const subscribe = useCallback((onStoreChange: () => void) => {
    const bump = (): void => {
      revRef.current += 1;
      onStoreChange();
    };
    const offList = subscribeCommodoreList(bump);
    const offState = subscribeCommodore(bump);
    const offBoard = subscribeObjective(bump);
    const offApprovals = approvalStore.subscribe(bump);
    const offRoster = rosterStore.subscribe(bump);
    const offServers = runtime.servers.all.subscribe(bump);
    return () => {
      offList();
      offState();
      offBoard();
      offApprovals();
      offRoster();
      offServers();
    };
  }, [approvalStore, rosterStore, runtime.servers.all]);
  return useSyncExternalStore(subscribe, () => revRef.current, () => revRef.current);
}

function buildSwitcherItems(
  servers: readonly ServerStore[],
  connectionMetaById: Readonly<Record<string, CompanionConnectionMeta>>,
  approvalStore: CompanionApprovalStore,
  rosterStore: CompanionMultiServerRosterStore,
  locale: CompanionChatLocale,
): readonly SwitcherCommodoreItem[] {
  const t = getCommodoreT(locale);
  const items: SwitcherCommodoreItem[] = [];
  for (const store of servers) {
    const meta = resolveConnectionMeta(store, connectionMetaById);
    const liveList = readCommodoreList(store);
    const list = liveList.length > 0 ? liveList : rosterStore.listFor(store.id);
    const serverApprovals = approvalStore.itemsFor(store.id);
    for (const row of list) {
      const view = readCommodore(row.commodoreId, store).view;
      const run = view?.run ?? row.run;
      const openAsksCount = openAsks(row.commodoreId, store).length;
      const boardObjectives = readBoard(row.commodoreId, store).objectives;
      const objectiveSignal = deriveObjectiveSignal(boardObjectives);
      const objectiveIds = new Set(boardObjectives.map((obj) => obj.id));
      const hasApprovalAttention = serverApprovals.some(
        (approval) => itemMatchesCommodore(approval, row.commodoreId, objectiveIds),
      );
      const resolved = resolveCommodoreStatus({
        run,
        openAsksCount,
        hasActiveObjective: objectiveSignal.hasActiveObjective,
        hasObjectiveAttention: objectiveSignal.hasObjectiveAttention,
        objectiveWorkStep: objectiveSignal.objectiveWorkStep,
      });
      let statusText = formatCommodoreStatusLabel(resolved, locale);
      let statusTone: "idle" | "live" | "warn" | "error" = "idle";
      if (hasApprovalAttention && resolved.kind !== "decision") {
        statusText = companionStrings(locale).approvalsHeading(
          serverApprovals.filter((a) => itemMatchesCommodore(a, row.commodoreId, objectiveIds)).length,
        );
        statusTone = "warn";
      } else if (resolved.kind === "decision") {
        statusTone = "warn";
      } else if (resolved.kind === "running") {
        statusTone = "live";
      } else if (resolved.kind === "error") {
        statusText = run?.reason ? errorWord(t, run.reason) : statusText;
        statusTone = resolved.isRetrying ? "warn" : "error";
      }
      const label = view?.state.alias?.trim() || row.alias?.trim() || row.label?.trim() || row.commodoreId;
      items.push({
        key: `${store.id}::${row.commodoreId}`,
        connectionId: store.id,
        connectionKind: meta.kind,
        connectionLabel: meta.label,
        commodoreId: row.commodoreId,
        label,
        statusText,
        statusTone,
        mongleState: resolved.mongleState,
        needsAttention: resolved.needsAttention || hasApprovalAttention,
      });
    }
  }
  // Prioritize commodores needing attention at the top while preserving original order within each group.
  const attention: SwitcherCommodoreItem[] = [];
  const normal: SwitcherCommodoreItem[] = [];
  for (const item of items) {
    if (item.needsAttention) attention.push(item);
    else normal.push(item);
  }
  return [...attention, ...normal];
}

function CompanionCommodoreSwitcher({
  connectionId,
  connectionMeta,
  connectionMetaById,
  approvalStore,
  rosterStore,
  commodoreId,
  title,
  mongleState,
  statusText,
  statusTone,
  locale,
  chatOpen,
  onSelectCommodore,
}: {
  readonly connectionId: string;
  readonly connectionMeta: CompanionConnectionMeta;
  readonly connectionMetaById: Readonly<Record<string, CompanionConnectionMeta>>;
  readonly approvalStore: CompanionApprovalStore;
  readonly rosterStore: CompanionMultiServerRosterStore;
  readonly commodoreId: string;
  readonly title: string;
  readonly mongleState: ReturnType<typeof resolveCommodoreStatus>["mongleState"];
  readonly statusText: string;
  readonly statusTone: "idle" | "live" | "warn" | "error";
  readonly locale: CompanionChatLocale;
  readonly chatOpen: boolean;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null, connectionId: string) => void;
}) {
  const runtime = useScreenRuntime();
  useSwitcherRosterRevision(approvalStore, rosterStore);
  const strings = companionStrings(locale);
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const servers = runtime.servers.all.get();
  const items = buildSwitcherItems(servers, connectionMetaById, approvalStore, rosterStore, locale);
  const canSwitch = items.length > 1;
  const currentKey = `${connectionId}::${commodoreId}`;
  const otherAttentionCount = items.filter(
    (item) => item.key !== currentKey && item.needsAttention,
  ).length;
  const headerBadge = formatConnectionBadge(connectionMeta, strings);

  useEffect(() => {
    setOpen(false);
  }, [commodoreId, connectionId]);

  const openMenu = useCallback(() => {
    const currentIdx = items.findIndex((item) => item.key === currentKey);
    setHighlightedIndex(currentIdx >= 0 ? currentIdx : 0);
    setOpen(true);
  }, [items, currentKey]);

  // D3: Cmd/Ctrl+K toggles the commodore switcher quickly when chat is open.
  useEffect(() => {
    if (!chatOpen || !canSwitch || typeof window === "undefined") return undefined;
    const onShortcut = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        event.stopPropagation();
        setOpen((prev) => {
          if (prev) {
            triggerRef.current?.focus();
            return false;
          }
          const idx = items.findIndex((item) => item.key === currentKey);
          setHighlightedIndex(idx >= 0 ? idx : 0);
          return true;
        });
      }
    };
    window.addEventListener("keydown", onShortcut, true);
    return () => window.removeEventListener("keydown", onShortcut, true);
  }, [chatOpen, canSwitch, items, currentKey]);

  useEffect(() => {
    if (!open) return;
    const bounded = Math.max(0, Math.min(highlightedIndex, Math.max(0, items.length - 1)));
    itemRefs.current[bounded]?.focus({ preventScroll: true });
  }, [open, highlightedIndex, items.length]);

  useEffect(() => {
    if (!open || typeof document === "undefined" || typeof window === "undefined") return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && rootRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (items.length === 0) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        setHighlightedIndex((prev) => (prev + 1) % items.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        setHighlightedIndex((prev) => (prev - 1 + items.length) % items.length);
        return;
      }
      if (event.key === "Home") {
        event.preventDefault();
        event.stopPropagation();
        setHighlightedIndex(0);
        return;
      }
      if (event.key === "End") {
        event.preventDefault();
        event.stopPropagation();
        setHighlightedIndex(items.length - 1);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        const chosen = items[highlightedIndex];
        setOpen(false);
        if (chosen && chosen.key !== currentKey) {
          onSelectCommodore(chosen.commodoreId, chosen.label, chosen.connectionId);
        }
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, items, highlightedIndex, currentKey, onSelectCommodore]);

  if (!canSwitch) {
    return (
      <div className="companion-chat-identity">
        <CommodoreAvatar
          commodoreId={commodoreId}
          state={mongleState}
          size={24}
          label={title}
          decorative
          figure
        />
        <div className="companion-chat-titles">
          <div className="companion-chat-name-row">
            <h1 className="companion-chat-name" data-companion-chat-title="" title={title}>{title}</h1>
            {headerBadge ? (
              <span
                className="companion-chat-server-badge"
                data-companion-server-badge="header"
                data-connection-kind={connectionMeta.kind}
                title={headerBadge}
              >
                {headerBadge}
              </span>
            ) : null}
          </div>
          <p className="companion-chat-status" data-tone={statusTone}>{statusText}</p>
        </div>
      </div>
    );
  }

  return (
    <div ref={rootRef} className="companion-chat-identity companion-chat-switcher">
      <button
        ref={triggerRef}
        type="button"
        className="companion-chat-switcher-trigger"
        data-companion-switcher-trigger="true"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={strings.switchCommodoreLabel}
        onClick={() => (open ? setOpen(false) : openMenu())}
      >
        <CommodoreAvatar
          commodoreId={commodoreId}
          state={mongleState}
          size={24}
          label={title}
          decorative
          figure
        />
        <div className="companion-chat-titles">
          <div className="companion-chat-name-row">
            <h1 className="companion-chat-name" data-companion-chat-title="" title={title}>{title}</h1>
            {headerBadge ? (
              <span
                className="companion-chat-server-badge"
                data-companion-server-badge="header"
                data-connection-kind={connectionMeta.kind}
                title={headerBadge}
              >
                {headerBadge}
              </span>
            ) : null}
            <svg
              className="companion-chat-switcher-caret"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M4.25 6.25L8 10L11.75 6.25"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            {otherAttentionCount > 0 ? (
              <span
                className="companion-chat-attention-dot"
                data-companion-switcher-attention="true"
                aria-label={strings.otherAttentionLabel(otherAttentionCount)}
                title={strings.otherAttentionLabel(otherAttentionCount)}
              />
            ) : null}
          </div>
          <p className="companion-chat-status" data-tone={statusTone}>{statusText}</p>
        </div>
      </button>
      {open ? (
        <div
          className="companion-chat-switcher-menu"
          role="listbox"
          aria-label={strings.switchCommodoreLabel}
          data-companion-switcher-menu="true"
        >
          {items.map((item, idx) => {
            const isCurrent = item.key === currentKey;
            const isHighlighted = idx === highlightedIndex;
            const itemBadge = formatConnectionBadge(
              { kind: item.connectionKind, label: item.connectionLabel },
              strings,
            );
            return (
              <button
                key={item.key}
                ref={(el) => { itemRefs.current[idx] = el; }}
                type="button"
                role="option"
                aria-selected={isCurrent}
                className={`companion-chat-switcher-item${isCurrent ? " is-current" : ""}${isHighlighted ? " is-highlighted" : ""}${item.needsAttention ? " is-attention" : ""}`}
                data-companion-switcher-item={item.commodoreId}
                data-connection-id={item.connectionId}
                data-needs-attention={item.needsAttention ? "true" : "false"}
                onMouseEnter={() => setHighlightedIndex(idx)}
                onClick={() => {
                  setOpen(false);
                  if (!isCurrent) {
                    onSelectCommodore(item.commodoreId, item.label, item.connectionId);
                  }
                }}
              >
                <CommodoreAvatar
                  commodoreId={item.commodoreId}
                  state={item.mongleState}
                  size={20}
                  label={item.label}
                  decorative
                  figure
                />
                <span className="companion-chat-switcher-item-text">
                  <span className="companion-chat-switcher-item-name-row">
                    <span className="companion-chat-switcher-item-name">{item.label}</span>
                    {itemBadge ? (
                      <span
                        className="companion-chat-server-badge"
                        data-companion-server-badge="switcher"
                        data-connection-kind={item.connectionKind}
                        title={itemBadge}
                      >
                        {itemBadge}
                      </span>
                    ) : null}
                  </span>
                  <span className="companion-chat-switcher-item-status" data-tone={item.statusTone}>
                    {item.statusText}
                  </span>
                </span>
                {item.needsAttention ? (
                  <span className="companion-chat-attention-dot" aria-hidden="true" />
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function approvalSummaryText(
  item: ApprovalItem,
  strings: ReturnType<typeof companionStrings>,
): { readonly title: string; readonly detail: string | null } {
  const payload = item.payload;
  const pickStr = (...keys: readonly string[]): string | null => {
    for (const key of keys) {
      const val = payload[key];
      if (typeof val === "string" && val.trim().length > 0) return val.trim();
    }
    return null;
  };
  if (item.type === "computer.use") {
    return {
      title: strings.approvalsComputerUse,
      detail: pickStr("summary", "action", "reason", "objectiveId"),
    };
  }
  if (item.type === "commodore.description") {
    return {
      title: strings.approvalsDescription,
      detail: pickStr("text", "summary"),
    };
  }
  const toolName = pickStr("toolName", "tool", "name");
  return {
    title: toolName ? `${strings.approvalsToolDefault} · ${toolName}` : strings.approvalsToolDefault,
    detail: pickStr("summary", "command", "reason", "text"),
  };
}

function CompanionApprovalHost({
  store,
  commodoreId,
  objectiveIds,
  approvalStore,
  locale,
}: {
  readonly store: ServerStore;
  readonly commodoreId: string;
  readonly objectiveIds: ReadonlySet<string>;
  readonly approvalStore: CompanionApprovalStore;
  readonly locale: CompanionChatLocale;
}) {
  const strings = companionStrings(locale);
  useSyncExternalStore(approvalStore.subscribe, approvalStore.revision, approvalStore.revision);
  const allItems = approvalStore.itemsFor(store.id);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const orderedItems = useMemo(() => {
    if (allItems.length === 0) return allItems;
    const matched: ApprovalItem[] = [];
    const others: ApprovalItem[] = [];
    for (const item of allItems) {
      if (itemMatchesCommodore(item, commodoreId, objectiveIds)) matched.push(item);
      else others.push(item);
    }
    return [...matched, ...others];
  }, [allItems, commodoreId, objectiveIds]);

  const decide = useCallback((item: ApprovalItem, decision: ApprovalDecision) => {
    if (busyId !== null) return;
    setBusyId(item.id);
    setError(null);
    void answerApproval(item.id, decision, store)
      .then(() => {
        approvalStore.removeItem(store.id, item.id);
        approvalStore.fetchFor(store);
      })
      .catch(() => setError(strings.approvalsFailed))
      .finally(() => setBusyId(null));
  }, [busyId, store, approvalStore, strings.approvalsFailed]);

  return (
    <div
      className={`companion-approval-host${orderedItems.length > 0 ? " has-items" : ""}`}
      data-companion-approval-host="true"
      data-pending-count={String(orderedItems.length)}
    >
      <div className="approval-live" aria-live="polite">
        {orderedItems.length > 0 ? strings.approvalsHeading(orderedItems.length) : ""}
      </div>
      {orderedItems.length > 0 ? (
        <section className="companion-approval-banner" aria-label={strings.approvalsHeading(orderedItems.length)}>
          <div className="companion-approval-head">
            <span className="companion-approval-title">{strings.approvalsHeading(orderedItems.length)}</span>
          </div>
          {error ? <p className="companion-objective-error" role="alert">{error}</p> : null}
          <div className="companion-approval-list">
            {orderedItems.map((item) => {
              const summary = approvalSummaryText(item, strings);
              const isBusy = busyId === item.id;
              return (
                <article
                  key={item.id}
                  className="companion-approval-card"
                  data-companion-approval-item={item.id}
                  data-approval-type={item.type}
                >
                  <div className="companion-approval-card-copy">
                    <strong className="companion-approval-card-title">{summary.title}</strong>
                    {summary.detail ? (
                      <p className="companion-approval-card-detail">{summary.detail}</p>
                    ) : null}
                  </div>
                  <div className="companion-objective-btn-row">
                    <button
                      type="button"
                      className="companion-objective-btn is-primary"
                      data-companion-approval-approve={item.id}
                      disabled={isBusy}
                      onClick={() => decide(item, "approve")}
                    >
                      {strings.approvalsApprove}
                    </button>
                    <button
                      type="button"
                      className="companion-objective-btn"
                      data-companion-approval-reject={item.id}
                      disabled={isBusy}
                      onClick={() => decide(item, "reject")}
                    >
                      {strings.approvalsReject}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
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
  return <AgentDecisionCard {...props} decision={decision} />;
}

interface ObjectiveBadgeMeta {
  readonly label: string;
  readonly tone: "warn" | "live" | "good" | "idle";
  readonly priority: number;
}

function objectiveBadgeMeta(
  objective: Objective,
  strings: ReturnType<typeof companionStrings>,
): ObjectiveBadgeMeta {
  const hasHold = Array.isArray(objective.personHolds)
    && PERSON_HOLD_TARGETS.some((target) => livePersonHold(objective, target) !== null);
  const proposalsCount = Array.isArray(objective.criteriaProposals) ? objective.criteriaProposals.length : 0;
  if (!objective.done && proposalsCount > 0) {
    return { label: strings.objectivesStatusCriteria(proposalsCount), tone: "warn", priority: 0 };
  }
  if (!objective.done && objective.awaitingReview) {
    return { label: strings.objectivesStatusReview, tone: "warn", priority: 1 };
  }
  if (!objective.done && objective.awaitingHandoff) {
    return { label: strings.objectivesStatusHandoff, tone: "warn", priority: 2 };
  }
  if (hasHold) {
    return { label: strings.objectivesStatusAttention, tone: "warn", priority: 3 };
  }
  if (!objective.done && objective.stoppedAt === null && (objective.commenced || objective.commander?.started)) {
    return { label: strings.objectivesStatusActive, tone: "live", priority: 4 };
  }
  if (objective.done) {
    return { label: strings.objectivesStatusDone, tone: "good", priority: 6 };
  }
  return { label: strings.objectivesStatusDraft, tone: "idle", priority: 5 };
}

async function runCompanionObjectivePost(
  objectiveId: string,
  locale: CompanionChatLocale,
  path: string,
  body: Record<string, unknown>,
): Promise<void> {
  const api = objectivesApi();
  if (!api) throw new Error("objectives_unavailable");
  const result = await post<{ objective?: Objective }>(api, path, { objectiveId, language: locale, ...body });
  if (result?.objective) applyObjectiveResponse(result.objective);
}

type EvidenceObjectiveResult = Extract<ObjectiveResult, { kind: "evidence" }>;

function evidenceTag(result: EvidenceObjectiveResult): string {
  if (result.mediaType !== "text/plain") return "IMG";
  const ext = result.name.includes(".") ? result.name.slice(result.name.lastIndexOf(".") + 1).toUpperCase().slice(0, 4) : "TXT";
  return ext || "TXT";
}

function CompanionObjectiveDetail({
  store,
  commodoreId,
  objectiveId,
  locale,
  openExternal,
  onBack,
  onClose,
  onOpenMainWindow,
}: {
  readonly store: ServerStore;
  readonly commodoreId: string;
  readonly objectiveId: string;
  readonly locale: CompanionChatLocale;
  readonly openExternal: (url: string) => void;
  readonly onBack: () => void;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null, connectionId?: string | null) => void) | null;
}) {
  const strings = companionStrings(locale);
  const objectivesT = getObjectivesT(locale);
  const readObj = useCallback(() => findAnyObjective(objectiveId), [objectiveId]);
  const objective = useSyncExternalStore(subscribeObjectiveOrFinished, readObj, readObj);
  const [loading, setLoading] = useState(objective === null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewingEvidenceId, setViewingEvidenceId] = useState<string | null>(null);
  const [extendOpen, setExtendOpen] = useState(false);
  const [extendText, setExtendText] = useState("");
  const [selectedFollowups, setSelectedFollowups] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    setError(null);
    setViewingEvidenceId(null);
    setExtendOpen(false);
    setExtendText("");
    setSelectedFollowups(new Set());
    if (findAnyObjective(objectiveId)) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void loadObjective(objectiveId)
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [objectiveId]);

  const guarded = useCallback((work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void work()
      .catch(() => setError(strings.objectivesActionFailed))
      .finally(() => setBusy(false));
  }, [busy, strings.objectivesActionFailed]);

  if (!objective) {
    return (
      <div className="companion-objective-drawer-body">
        <div className="companion-objective-subhead">
          <button type="button" className="companion-objective-nav-btn" onClick={onBack}>
            ← {strings.objectivesBackLabel}
          </button>
          <button
            type="button"
            className="companion-chat-head-btn is-close"
            aria-label={strings.objectivesCloseLabel}
            title={strings.objectivesCloseLabel}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <p className="companion-objective-empty">
          {loading ? strings.objectivesLoading : strings.objectivesNotFound}
        </p>
      </div>
    );
  }

  const badge = objectiveBadgeMeta(objective, strings);
  const proposals = !objective.done && Array.isArray(objective.criteriaProposals) ? objective.criteriaProposals : [];
  const hasCriteriaHold = livePersonHold(objective, "criteria") !== null;
  const hasReviewHold = livePersonHold(objective, "review") !== null;
  const reviewBlocked = proposals.length > 0;
  const missions = Array.isArray(objective.missions) ? objective.missions : [];
  const criteria = Array.isArray(objective.criteria) ? objective.criteria : [];
  const results = Array.isArray(objective.results) ? objective.results : [];
  const memberRoleById = new Map((objective.members ?? []).map((member) => [member.id, member.role]));
  const openFollowupCandidates = openFollowups(objective);
  const followupSelectable = isFollowupSelectable(objective);
  const canCommence = !objective.done && !objective.awaitingReview && objective.stoppedAt === null && (!objective.commenced || objective.planning);
  const canExtend = Boolean(objective.awaitingReview || objective.done);
  const retroHandoff = objective.handoff ?? null;

  const viewingEvidence = viewingEvidenceId
    ? results.find((entry): entry is EvidenceObjectiveResult => entry.kind === "evidence" && entry.id === viewingEvidenceId) ?? null
    : null;

  if (viewingEvidence) {
    const fileUrl = resultFileUrl(objective.id, viewingEvidence);
    const isText = viewingEvidence.mediaType === "text/plain";
    const metaParts = [
      viewingEvidence.name,
      bytesLabel(viewingEvidence.bytes),
      ...(viewingEvidence.width && viewingEvidence.height ? [`${viewingEvidence.width}×${viewingEvidence.height}`] : []),
    ];
    return (
      <div className="companion-objective-drawer-body" data-companion-evidence-viewer={viewingEvidence.id}>
        <div className="companion-objective-subhead">
          <button
            type="button"
            className="companion-objective-nav-btn"
            data-companion-evidence-back="true"
            onClick={() => setViewingEvidenceId(null)}
          >
            ← {strings.objectivesEvidenceBack}
          </button>
          <button
            type="button"
            className="companion-chat-head-btn is-close"
            aria-label={strings.objectivesCloseLabel}
            title={strings.objectivesCloseLabel}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="companion-objective-detail-scroll">
          <div className="companion-objective-detail-head">
            <h2 className="companion-objective-detail-title">{viewingEvidence.label || viewingEvidence.name}</h2>
            <span className="companion-objective-badge">{evidenceTag(viewingEvidence)}</span>
          </div>
          <p className="companion-objective-note">{metaParts.join(" · ")}</p>
          {viewingEvidence.note ? (
            <p className="companion-objective-note">{viewingEvidence.note}</p>
          ) : null}
          <div className="companion-evidence-body">
            {isText ? (
              <EvidenceTextContent
                key={`${viewingEvidence.id}:${viewingEvidence.evidenceId}`}
                t={objectivesT}
                src={fileUrl}
                name={viewingEvidence.name}
              />
            ) : (
              <img
                className="companion-evidence-image"
                src={store.mediaUrl(fileUrl)}
                alt={viewingEvidence.label || viewingEvidence.name}
                draggable={false}
              />
            )}
          </div>
        </div>
      </div>
    );
  }

  const chosenFollowups = openFollowupCandidates.filter((candidate) => selectedFollowups.has(candidate.id));

  return (
    <div className="companion-objective-drawer-body" data-companion-objective-detail={objective.id}>
      <div className="companion-objective-subhead">
        <button
          type="button"
          className="companion-objective-nav-btn"
          data-companion-objective-back="true"
          onClick={onBack}
        >
          ← {strings.objectivesBackLabel}
        </button>
        <div className="companion-objective-subhead-actions">
          {onOpenMainWindow ? (
            <button
              type="button"
              className="companion-objective-nav-btn"
              data-companion-objective-open-console="true"
              onClick={() => onOpenMainWindow(objective.commodoreId || commodoreId, objective.id, store.id)}
            >
              {strings.objectivesOpenInConsole}
            </button>
          ) : null}
          <button
            type="button"
            className="companion-chat-head-btn is-close"
            aria-label={strings.objectivesCloseLabel}
            title={strings.objectivesCloseLabel}
            onClick={onClose}
          >
            ×
          </button>
        </div>
      </div>

      <div className="companion-objective-detail-scroll">
        <div className="companion-objective-detail-head">
          <h2 className="companion-objective-detail-title">{objective.title}</h2>
          <span className="companion-objective-badge" data-tone={badge.tone}>{badge.label}</span>
        </div>

        {error ? (
          <p className="companion-objective-error" role="alert">{error}</p>
        ) : null}

        {proposals.length > 0 ? (
          <section className="companion-objective-section" data-companion-objective-proposals="true">
            <div className="companion-objective-section-head">
              <h3 className="companion-objective-section-title">{strings.objectivesProposalsHeading}</h3>
              {proposals.length > 1 ? (
                <button
                  type="button"
                  className="companion-objective-btn is-primary"
                  data-companion-proposal-approve-all="true"
                  disabled={busy}
                  onClick={() => guarded(() => runCompanionObjectivePost(objective.id, locale, "/criterion/approve-all", {}))}
                >
                  {strings.objectivesApproveAll}
                </button>
              ) : null}
            </div>
            <div className="companion-objective-proposals">
              {proposals.map((proposal) => {
                const target = proposal.target
                  ? criteria.find((criterion) => criterion.id === proposal.target) ?? null
                  : null;
                const displayText = proposal.kind === "retire" || proposal.kind === "recheck"
                  ? (target?.text ?? proposal.text ?? "")
                  : (proposal.text ?? target?.text ?? "");
                return (
                  <div key={proposal.id} className="companion-objective-proposal-card" data-proposal-id={proposal.id}>
                    <div className="companion-objective-proposal-meta">
                      <span className="companion-objective-proposal-kind">{strings.objectivesProposalKind(proposal.kind)}</span>
                    </div>
                    {proposal.kind === "revise" && target ? (
                      <p className="companion-objective-proposal-del"><del>{target.text}</del></p>
                    ) : null}
                    <p className="companion-objective-proposal-text">{displayText}</p>
                    {proposal.reason ? (
                      <p className="companion-objective-proposal-reason">{proposal.reason}</p>
                    ) : null}
                    <div className="companion-objective-btn-row">
                      <button
                        type="button"
                        className="companion-objective-btn is-primary"
                        data-companion-proposal-approve={proposal.id}
                        disabled={busy}
                        onClick={() => guarded(() => runCompanionObjectivePost(objective.id, locale, "/criterion/approve", { proposalId: proposal.id }))}
                      >
                        {strings.objectivesApprove}
                      </button>
                      <button
                        type="button"
                        className="companion-objective-btn"
                        data-companion-proposal-reject={proposal.id}
                        disabled={busy}
                        onClick={() => guarded(() => runCompanionObjectivePost(objective.id, locale, "/criterion/reject", { proposalId: proposal.id }))}
                      >
                        {strings.objectivesReject}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            {hasCriteriaHold ? (
              <div className="companion-objective-btn-row">
                <button
                  type="button"
                  className="companion-objective-btn"
                  disabled={busy}
                  onClick={() => guarded(() => returnPersonHold(objective.id, "criteria"))}
                >
                  {strings.objectivesGiveBack}
                </button>
              </div>
            ) : null}
          </section>
        ) : null}

        {canCommence ? (
          <section className="companion-objective-section" data-companion-objective-commence="true">
            <h3 className="companion-objective-section-title">{strings.objectivesCommenceHeading}</h3>
            <div className="companion-objective-btn-row">
              <button
                type="button"
                className="companion-objective-btn is-primary"
                data-companion-objective-commence-btn="true"
                disabled={busy}
                onClick={() => guarded(() => runCompanionObjectivePost(objective.id, locale, "/commander/start", {}))}
              >
                {strings.objectivesCommenceAction}
              </button>
            </div>
          </section>
        ) : null}

        {!objective.done && objective.awaitingReview ? (
          <section className="companion-objective-section" data-companion-objective-review="true">
            <h3 className="companion-objective-section-title">{strings.objectivesReviewHeading}</h3>
            {reviewBlocked ? (
              <p className="companion-objective-note">{strings.objectivesReviewBlocked}</p>
            ) : null}
            {followupSelectable && chosenFollowups.length > 0 ? (
              <p className="companion-objective-note">{strings.objectivesFollowupsSelected(chosenFollowups.length)}</p>
            ) : null}
            <div className="companion-objective-btn-row">
              <button
                type="button"
                className="companion-objective-btn is-primary"
                data-companion-objective-complete="true"
                disabled={busy || reviewBlocked}
                onClick={() => guarded(() => {
                  const body = followupSelectable && chosenFollowups.length > 0
                    ? {
                        batchId: newBatchId(),
                        followups: chosenFollowups.map((candidate) => ({ id: candidate.id, rev: candidate.rev })),
                      }
                    : {};
                  return runCompanionObjectivePost(objective.id, locale, "/objective/complete", body);
                })}
              >
                {strings.objectivesComplete}
              </button>
              <button
                type="button"
                className="companion-objective-btn"
                data-companion-objective-extend-toggle="true"
                disabled={busy}
                onClick={() => setExtendOpen((prev) => !prev)}
              >
                {strings.objectivesExtendAction}
              </button>
              {hasReviewHold ? (
                <button
                  type="button"
                  className="companion-objective-btn"
                  disabled={busy}
                  onClick={() => guarded(() => returnPersonHold(objective.id, "review"))}
                >
                  {strings.objectivesGiveBack}
                </button>
              ) : null}
            </div>
          </section>
        ) : null}

        {objective.done && canExtend ? (
          <section className="companion-objective-section">
            <div className="companion-objective-btn-row">
              <button
                type="button"
                className="companion-objective-btn"
                data-companion-objective-extend-toggle="true"
                disabled={busy}
                onClick={() => setExtendOpen((prev) => !prev)}
              >
                {strings.objectivesExtendAction}
              </button>
            </div>
          </section>
        ) : null}

        {canExtend && extendOpen ? (
          <section className="companion-objective-section" data-companion-objective-extend-form="true">
            <textarea
              className="companion-objective-extend-input"
              rows={3}
              value={extendText}
              placeholder={strings.objectivesExtendPlaceholder}
              disabled={busy}
              onChange={(event) => setExtendText(event.target.value)}
            />
            <div className="companion-objective-btn-row">
              <button
                type="button"
                className="companion-objective-btn is-primary"
                data-companion-objective-extend-submit="true"
                disabled={busy || extendText.trim().length === 0}
                onClick={() => guarded(async () => {
                  await runCompanionObjectivePost(objective.id, locale, "/objective/extend", {
                    context: extendText.trim(),
                  });
                  setExtendText("");
                  setExtendOpen(false);
                })}
              >
                {strings.objectivesExtendSubmit}
              </button>
              <button
                type="button"
                className="companion-objective-btn"
                disabled={busy}
                onClick={() => setExtendOpen(false)}
              >
                {strings.objectivesCancel}
              </button>
            </div>
          </section>
        ) : null}

        {openFollowupCandidates.length > 0 ? (
          <section className="companion-objective-section" data-companion-objective-followups="true">
            <h3 className="companion-objective-section-title">
              {strings.objectivesFollowupsHeading} ({openFollowupCandidates.length})
            </h3>
            <div className="companion-objective-followups">
              {openFollowupCandidates.map((candidate) => {
                const checked = selectedFollowups.has(candidate.id);
                return (
                  <label
                    key={candidate.id}
                    className={`companion-objective-followup-item${checked ? " is-selected" : ""}`}
                    data-companion-followup-item={candidate.id}
                  >
                    {followupSelectable ? (
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={busy}
                        onChange={(event) => {
                          const isChecked = event.target.checked;
                          setSelectedFollowups((prev) => {
                            const next = new Set(prev);
                            if (isChecked) next.add(candidate.id);
                            else next.delete(candidate.id);
                            return next;
                          });
                        }}
                      />
                    ) : null}
                    <span className="companion-objective-followup-copy">
                      <span className="companion-objective-followup-title">{candidate.title}</span>
                      {candidate.userImpact || candidate.summary ? (
                        <span className="companion-objective-followup-sub">
                          {candidate.userImpact || candidate.summary}
                        </span>
                      ) : null}
                    </span>
                  </label>
                );
              })}
            </div>
          </section>
        ) : null}

        {retroHandoff ? (
          <section className="companion-objective-section" data-companion-objective-retro="true">
            <h3 className="companion-objective-section-title">{strings.objectivesRetroHeading}</h3>
            <div className="companion-objective-retro">
              <Retrospective
                t={objectivesT}
                by={retroHandoff.by}
                good={retroHandoff.retrospective?.wentWell.map((pair) => ({ text: pair.point, aside: pair.because })) ?? []}
                regret={retroHandoff.retrospective?.fellShort.map((pair) => ({ text: pair.point, aside: pair.ifOnly })) ?? []}
              />
            </div>
          </section>
        ) : null}

        {results.length > 0 ? (
          <section className="companion-objective-section" data-companion-objective-results="true">
            <h3 className="companion-objective-section-title">{strings.objectivesResultsHeading}</h3>
            <div className="companion-objective-results">
              {results.map((result) => {
                if (result.kind === "pr") {
                  const prTitle = result.label || result.observation.title || `${result.owner}/${result.repo}#${result.number}`;
                  const prState = result.observation.state;
                  return (
                    <button
                      key={result.id}
                      type="button"
                      className="companion-objective-result-link"
                      data-companion-result-link="true"
                      onClick={() => {
                        const safe = parseExternalHttpUrl(result.url);
                        if (safe) openExternal(safe);
                      }}
                    >
                      <span className="companion-objective-result-tag">PR #{result.number}</span>
                      <span className="companion-objective-result-label">{prTitle}</span>
                      {prState === "open" || prState === "merged" || prState === "closed" ? (
                        <span className="companion-objective-result-state" data-state={prState}>{prState}</span>
                      ) : null}
                    </button>
                  );
                }
                if (result.kind === "artifact") {
                  return (
                    <button
                      key={result.id}
                      type="button"
                      className="companion-objective-result-link"
                      data-companion-result-link="true"
                      onClick={() => {
                        const safe = parseExternalHttpUrl(result.url);
                        if (safe) openExternal(safe);
                      }}
                    >
                      <span className="companion-objective-result-label">{result.label || result.url}</span>
                    </button>
                  );
                }
                return (
                  <button
                    key={result.id}
                    type="button"
                    className="companion-objective-result-link"
                    data-companion-result-evidence={result.id}
                    onClick={() => setViewingEvidenceId(result.id)}
                  >
                    <span className="companion-objective-result-tag">{evidenceTag(result)}</span>
                    <span className="companion-objective-result-label">{result.label || result.name}</span>
                    <span className="companion-objective-result-note">{bytesLabel(result.bytes)}</span>
                  </button>
                );
              })}
            </div>
          </section>
        ) : null}

        {missions.length > 0 ? (
          <section className="companion-objective-section" data-companion-objective-missions="true">
            <h3 className="companion-objective-section-title">
              {strings.objectivesMissionsHeading} ({missions.filter((m) => m.done).length}/{missions.length})
            </h3>
            <ul className="companion-objective-list">
              {missions.map((mission) => {
                const role = mission.member ? memberRoleById.get(mission.member) : null;
                return (
                  <li key={mission.id} className={`companion-objective-check-row${mission.done ? " is-done" : ""}`}>
                    <span className="companion-objective-check-mark" aria-hidden="true">
                      {mission.done ? "✓" : "○"}
                    </span>
                    <span className="companion-objective-check-text">{missionTitle(mission)}</span>
                    {role ? <span className="companion-objective-check-meta">{role}</span> : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        {criteria.length > 0 ? (
          <section className="companion-objective-section" data-companion-objective-criteria="true">
            <h3 className="companion-objective-section-title">
              {strings.objectivesCriteriaHeading} ({criteria.filter((c) => Boolean(c.met)).length}/{criteria.length})
            </h3>
            <ul className="companion-objective-list">
              {criteria.map((criterion) => (
                <li key={criterion.id} className={`companion-objective-check-row${criterion.met ? " is-done" : ""}`}>
                  <span className="companion-objective-check-mark" aria-hidden="true">
                    {criterion.met ? "✓" : "○"}
                  </span>
                  <span className="companion-objective-check-text">{criterion.text}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}

function CompanionObjectiveDrawer({
  store,
  commodoreId,
  selectedObjectiveId,
  locale,
  openExternal,
  onSelectObjective,
  onClose,
  onOpenMainWindow,
}: {
  readonly store: ServerStore;
  readonly commodoreId: string;
  readonly selectedObjectiveId: string | null;
  readonly locale: CompanionChatLocale;
  readonly openExternal: (url: string) => void;
  readonly onSelectObjective: (objectiveId: string | null) => void;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null, connectionId?: string | null) => void) | null;
}) {
  const strings = companionStrings(locale);
  const board = useObjectiveBoard(commodoreId);
  const readFinished = useCallback(() => finishedObjectives(commodoreId), [commodoreId]);
  const finished = useSyncExternalStore(subscribeObjectiveOrFinished, readFinished, readFinished);

  useEffect(() => {
    loadFinishedObjectives(commodoreId);
  }, [commodoreId]);

  const sortedObjectives = useMemo(() => {
    const seen = new Set<string>();
    const active: Objective[] = [];
    const done: Objective[] = [];
    for (const obj of [...board.objectives, ...finished]) {
      if (!obj || obj.removed || obj.archived || seen.has(obj.id)) continue;
      seen.add(obj.id);
      if (obj.done) done.push(obj);
      else active.push(obj);
    }
    active.sort((a, b) => {
      const pa = objectiveBadgeMeta(a, strings).priority;
      const pb = objectiveBadgeMeta(b, strings).priority;
      return pa - pb || (b.boardUpdatedAt ?? b.createdAt) - (a.boardUpdatedAt ?? a.createdAt);
    });
    done.sort((a, b) => (b.done?.at ?? b.createdAt) - (a.done?.at ?? a.createdAt));
    return { active, done: done.slice(0, 5) };
  }, [board.objectives, finished, strings]);

  return (
    <aside
      id="companion-objective-drawer"
      className="companion-objective-drawer"
      aria-label={strings.objectivesDrawerLabel}
      data-companion-objective-drawer="true"
    >
      {selectedObjectiveId ? (
        <CompanionObjectiveDetail
          store={store}
          commodoreId={commodoreId}
          objectiveId={selectedObjectiveId}
          locale={locale}
          openExternal={openExternal}
          onBack={() => onSelectObjective(null)}
          onClose={onClose}
          onOpenMainWindow={onOpenMainWindow}
        />
      ) : (
        <div className="companion-objective-drawer-body">
          <div className="companion-objective-subhead">
            <h2 className="companion-objective-drawer-heading">{strings.objectivesDrawerLabel}</h2>
            <button
              type="button"
              className="companion-chat-head-btn is-close"
              aria-label={strings.objectivesCloseLabel}
              title={strings.objectivesCloseLabel}
              onClick={onClose}
            >
              ×
            </button>
          </div>
          <div className="companion-objective-detail-scroll">
            {sortedObjectives.active.length === 0 && sortedObjectives.done.length === 0 ? (
              <p className="companion-objective-empty">{strings.objectivesEmpty}</p>
            ) : (
              <>
                {sortedObjectives.active.length > 0 ? (
                  <div className="companion-objective-items">
                    {sortedObjectives.active.map((obj) => {
                      const badge = objectiveBadgeMeta(obj, strings);
                      const missions = Array.isArray(obj.missions) ? obj.missions : [];
                      const missionsDone = missions.filter((m) => m.done).length;
                      const criteria = Array.isArray(obj.criteria) ? obj.criteria : [];
                      const criteriaMet = criteria.filter((c) => Boolean(c.met)).length;
                      const resultsCount = Array.isArray(obj.results) ? obj.results.length : 0;
                      const parts: string[] = [];
                      if (missions.length > 0) parts.push(strings.objectivesMissionSummary(missionsDone, missions.length));
                      if (criteria.length > 0) parts.push(strings.objectivesCriteriaSummary(criteriaMet, criteria.length));
                      if (resultsCount > 0) parts.push(strings.objectivesResultSummary(resultsCount));
                      return (
                        <button
                          key={obj.id}
                          type="button"
                          className="companion-objective-item"
                          data-companion-objective-item={obj.id}
                          onClick={() => onSelectObjective(obj.id)}
                        >
                          <div className="companion-objective-item-top">
                            <span className="companion-objective-item-title">{obj.title}</span>
                            <span className="companion-objective-badge" data-tone={badge.tone}>{badge.label}</span>
                          </div>
                          {parts.length > 0 ? (
                            <span className="companion-objective-item-meta">{parts.join(" · ")}</span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                {sortedObjectives.done.length > 0 ? (
                  <div className="companion-objective-done-group">
                    <p className="companion-objective-group-label">{strings.objectivesCompletedHeading}</p>
                    <div className="companion-objective-items">
                      {sortedObjectives.done.map((obj) => (
                        <button
                          key={obj.id}
                          type="button"
                          className="companion-objective-item is-done"
                          data-companion-objective-item={obj.id}
                          onClick={() => onSelectObjective(obj.id)}
                        >
                          <div className="companion-objective-item-top">
                            <span className="companion-objective-item-title">{obj.title}</span>
                            <span className="companion-objective-badge" data-tone="good">{strings.objectivesStatusDone}</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}

function CompanionCommodoreConversation({
  store,
  connectionMetaById,
  approvalStore,
  rosterStore,
  commodoreId,
  displayLabel,
  openAsk,
  chatOpen,
  selectionNonce,
  locale,
  connection,
  serverStatus,
  objectiveDrawerOpen,
  selectedObjectiveId,
  containerRef,
  openExternal,
  onToggleObjectiveDrawer,
  onSelectObjective,
  onCloseObjectiveDrawer,
  onClose,
  onOpenMainWindow,
  onSelectCommodore,
}: {
  readonly store: ServerStore;
  readonly connectionMetaById: Readonly<Record<string, CompanionConnectionMeta>>;
  readonly approvalStore: CompanionApprovalStore;
  readonly rosterStore: CompanionMultiServerRosterStore;
  readonly commodoreId: string;
  readonly displayLabel: string | null;
  readonly openAsk: boolean;
  readonly chatOpen: boolean;
  readonly selectionNonce: number;
  readonly locale: CompanionChatLocale;
  readonly connection: "connecting" | "live" | "offline";
  readonly serverStatus: string;
  readonly objectiveDrawerOpen: boolean;
  readonly selectedObjectiveId: string | null;
  readonly containerRef: { readonly current: HTMLElement | null };
  readonly openExternal: (url: string) => void;
  readonly onToggleObjectiveDrawer: () => void;
  readonly onSelectObjective: (objectiveId: string | null) => void;
  readonly onCloseObjectiveDrawer: () => void;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null, connectionId?: string | null) => void) | null;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null, connectionId: string) => void;
}) {
  const t = getCommodoreT(locale);
  const strings = companionStrings(locale);
  const { view } = useCommodore(commodoreId);
  const objectiveBoard = useObjectiveBoard(commodoreId);
  const hasView = view !== null;
  const openAsksCount = (view?.state.asks ?? []).filter((ask) => ask && !ask.settled).length;
  const objectiveIds = useMemo(
    () => new Set(objectiveBoard.objectives.map((obj) => obj.id)),
    [objectiveBoard.objectives],
  );
  const connectionMeta = resolveConnectionMeta(store, connectionMetaById);
  const consumedOpenAskNonceRef = useRef(-1);

  const handleOpenUICommodore = useCallback((targetCommodoreId: string) => {
    const listed = readCommodoreList(store).find((row) => row.commodoreId === targetCommodoreId);
    const label = listed?.alias?.trim() || listed?.label?.trim() || null;
    onSelectCommodore(targetCommodoreId, label, store.id);
  }, [onSelectCommodore, store]);
  const handleOpenUIObjective = useCallback((objectiveId: string) => {
    onSelectObjective(objectiveId);
  }, [onSelectObjective]);
  const openUIOpen = useCommodoreOpenUIPort(commodoreId, handleOpenUIObjective, handleOpenUICommodore);

  useEffect(() => {
    if (serverStatus !== "open" && serverStatus !== "reconnecting") return;
    void loadCommodore(commodoreId, !hasView);
    if (transcriptNeeded(commodoreId)) {
      void loadTranscript(commodoreId);
    }
  }, [commodoreId, selectionNonce, serverStatus, hasView, store]);

  // D1: When opened with `openAsk: true` (e.g. clicking a `?` badge mongle), immediately expand the Ask bar
  // so options are visible without requiring a second click on the collapsed 1-line dock.
  useEffect(() => {
    if (!openAsk || openAsksCount <= 0 || consumedOpenAskNonceRef.current === selectionNonce) return;
    const root = containerRef.current;
    if (!root) return;
    const expandAsk = (): boolean => {
      const line = root.querySelector<HTMLElement>(".commodore-decision-line");
      if (!line) return false;
      const kindEl = line.querySelector<HTMLElement>(".commodore-decision-kind");
      if (kindEl && !kindEl.classList.contains("is-ask")) {
        const nextBtn = line.querySelector<HTMLButtonElement>(".commodore-decision-nav button:last-of-type");
        if (nextBtn && !nextBtn.disabled) {
          nextBtn.click();
          return false;
        }
      }
      const toggleBtn = line.querySelector<HTMLButtonElement>("button.commodore-decision-title");
      if (!toggleBtn) return false;
      if (toggleBtn.getAttribute("aria-expanded") !== "true") {
        toggleBtn.click();
      }
      consumedOpenAskNonceRef.current = selectionNonce;
      return true;
    };
    if (expandAsk()) return;
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (expandAsk() || attempts >= 8) {
        window.clearInterval(timer);
      }
    }, 24);
    return () => window.clearInterval(timer);
  }, [commodoreId, selectionNonce, openAsk, openAsksCount, containerRef]);

  // Synchronize conversation surface selection so CommodoreComposer's built-in focus & active checks work identically.
  useLayoutEffect(() => {
    openConversationSurface("commodore", {
      commodoreId,
      readOnly: false,
      focusComposer: true,
    });
    const raf = typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
      ? window.requestAnimationFrame(() => {
        focusComposerElement(commodoreId, containerRef.current);
      })
      : null;
    if (raf === null) {
      focusComposerElement(commodoreId, containerRef.current);
    }
    return () => {
      if (raf !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(raf);
      }
    };
  }, [commodoreId, selectionNonce, containerRef]);

  // When OS focuses the companion chat window, place focus in the composer unless user already focused a control inside.
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const onWindowFocus = (): void => {
      const active = document.activeElement;
      if (!active || active === document.body || active === document.documentElement) {
        focusComposerElement(commodoreId, containerRef.current);
      }
    };
    window.addEventListener("focus", onWindowFocus);
    return () => window.removeEventListener("focus", onWindowFocus);
  }, [commodoreId, containerRef]);

  return (
    <CommodoreChatPane
      commodoreId={commodoreId}
      language={locale}
      displayLabel={displayLabel}
      autoLoad={false}
      openUIOpen={openUIOpen}
      Conversation={AgentConversation}
      Ledger={AgentLedger}
      renderFrame={(conversationNode, paneState) => {
        const run = paneState.view?.run;
        const paneOpenAsksCount = (paneState.view?.state.asks ?? []).filter((ask) => ask && !ask.settled).length;
        const objectiveSignal = deriveObjectiveSignal(objectiveBoard.objectives);
        const resolvedStatus = resolveCommodoreStatus({
          run,
          openAsksCount: paneOpenAsksCount,
          hasActiveObjective: objectiveSignal.hasActiveObjective,
          hasObjectiveAttention: objectiveSignal.hasObjectiveAttention,
          objectiveWorkStep: objectiveSignal.objectiveWorkStep,
        });
        const openObjectiveCount = objectiveBoard.objectives.filter(
          (obj) => !obj.removed && !obj.archived && !obj.done,
        ).length;

        let statusText: string = formatCommodoreStatusLabel(resolvedStatus, locale);
        let statusTone: "idle" | "live" | "warn" | "error" = "idle";
        if (connection === "connecting" || serverStatus === "connecting") {
          statusText = strings.statusConnecting;
        } else if (connection === "offline" || serverStatus === "closed") {
          statusText = strings.statusOffline;
          statusTone = "warn";
        } else if (resolvedStatus.kind === "decision") {
          statusTone = "warn";
        } else if (resolvedStatus.kind === "running") {
          statusTone = "live";
        } else if (resolvedStatus.kind === "error") {
          statusText = run?.reason ? errorWord(t, run.reason) : statusText;
          statusTone = resolvedStatus.isRetrying ? "warn" : "error";
        }

        return (
          <>
            <header className="companion-chat-head">
              <CompanionCommodoreSwitcher
                connectionId={store.id}
                connectionMeta={connectionMeta}
                connectionMetaById={connectionMetaById}
                approvalStore={approvalStore}
                rosterStore={rosterStore}
                commodoreId={commodoreId}
                title={paneState.title}
                mongleState={resolvedStatus.mongleState}
                statusText={statusText}
                statusTone={statusTone}
                locale={locale}
                chatOpen={chatOpen}
                onSelectCommodore={onSelectCommodore}
              />
              <div className="companion-chat-actions">
                <button
                  type="button"
                  className={`companion-chat-head-btn companion-chat-objectives-btn${objectiveDrawerOpen ? " is-active" : ""}`}
                  data-companion-objectives-toggle="true"
                  aria-expanded={objectiveDrawerOpen}
                  aria-controls="companion-objective-drawer"
                  onClick={onToggleObjectiveDrawer}
                >
                  <span>{strings.objectivesLabel}</span>
                  {openObjectiveCount > 0 ? (
                    <span className="companion-chat-head-count">{openObjectiveCount}</span>
                  ) : null}
                  {objectiveSignal.hasObjectiveAttention ? (
                    <span className="companion-chat-attention-dot" aria-hidden="true" />
                  ) : null}
                </button>
                {onOpenMainWindow ? (
                  <button
                    type="button"
                    className="companion-chat-head-btn"
                    data-companion-chat-open-main="true"
                    onClick={() => onOpenMainWindow(commodoreId, selectedObjectiveId, store.id)}
                  >
                    {strings.openConsoleLabel}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="companion-chat-head-btn is-close"
                  data-companion-chat-close="true"
                  aria-label={strings.closeLabel}
                  title={strings.closeLabel}
                  onClick={onClose}
                >
                  ×
                </button>
              </div>
            </header>
            <div className="companion-chat-body">
              <CompanionApprovalHost
                store={store}
                commodoreId={commodoreId}
                objectiveIds={objectiveIds}
                approvalStore={approvalStore}
                locale={locale}
              />
              {conversationNode}
              {objectiveDrawerOpen ? (
                <CompanionObjectiveDrawer
                  store={store}
                  commodoreId={commodoreId}
                  selectedObjectiveId={selectedObjectiveId}
                  locale={locale}
                  openExternal={openExternal}
                  onSelectObjective={onSelectObjective}
                  onClose={onCloseObjectiveDrawer}
                  onOpenMainWindow={onOpenMainWindow}
                />
              ) : null}
            </div>
          </>
        );
      }}
    />
  );
}

function CompanionChatApp({
  uiStore,
  sseHub,
  approvalStore,
  rosterStore,
  openExternal,
  onClose,
  onOpenMainWindow,
  onSelectCommodore,
  onCycleAttention,
}: {
  readonly uiStore: CompanionUiStore;
  readonly sseHub: CompanionSseHub;
  readonly approvalStore: CompanionApprovalStore;
  readonly rosterStore: CompanionMultiServerRosterStore;
  readonly openExternal: (url: string) => void;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null, connectionId?: string | null) => void) | null;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null, connectionId?: string | null) => void;
  readonly onCycleAttention?: (() => void) | null;
}) {
  const ui = useSyncExternalStore(uiStore.subscribe, uiStore.get, uiStore.get);
  const runtime = useScreenRuntime();
  const activeServer = useActiveServerStore();
  const shellRef = useRef<HTMLDivElement | null>(null);
  const popupRootRef = useRef<HTMLDivElement | null>(null);
  const consoleAreaReleaseRef = useRef<(() => void) | null>(null);
  const popupRootReleaseRef = useRef<(() => void) | null>(null);
  const strings = companionStrings(ui.locale);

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
    if (activeServer) {
      approvalStore.fetchFor(activeServer);
    }
  }, [activeServer, sseHub, approvalStore]);

  // Apply theme & locale synchronously before paint so light/dark switches never flash.
  useLayoutEffect(() => {
    applyCompanionChatTheme(ui.theme, ui.locale);
  }, [ui.theme, ui.locale]);

  // Release focus whenever chat closes or clears target so the hidden window never steals input.
  useEffect(() => {
    if (!ui.open || ui.commodoreId === null) {
      closeConversationSurface();
      blurFocusedElement(shellRef.current);
    }
  }, [ui.open, ui.commodoreId]);

  const handleClose = useCallback(() => {
    blurFocusedElement(shellRef.current);
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!ui.open || typeof window === "undefined") return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      // D3: Alt+Shift+N cycles to the next attention-needing commodore across allowed servers.
      if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && (event.code === "KeyN" || event.key.toLowerCase() === "n")) {
        event.preventDefault();
        event.stopPropagation();
        const snap = uiStore.get();
        const currentConnId = activeServer?.id ?? snap.connectionId;
        const currentKey = currentConnId && snap.commodoreId ? `${currentConnId}::${snap.commodoreId}` : null;
        const allItems = buildSwitcherItems(runtime.servers.all.get(), snap.connectionMetaById, approvalStore, rosterStore, snap.locale);
        const attentionItems = allItems.filter((item) => item.needsAttention);
        if (attentionItems.length > 0) {
          const currentIndex = currentKey ? attentionItems.findIndex((item) => item.key === currentKey) : -1;
          const nextItem = currentIndex >= 0
            ? attentionItems[(currentIndex + 1) % attentionItems.length]!
            : attentionItems[0]!;
          if (nextItem.key !== currentKey) {
            onSelectCommodore(nextItem.commodoreId, nextItem.label, nextItem.connectionId);
            return;
          }
        }
        onCycleAttention?.();
        return;
      }
      if (event.key !== "Escape") return;
      if (hasOpenPopupInside(popupRootRef.current)) return;
      event.preventDefault();
      if (uiStore.get().objectiveDrawerOpen) {
        uiStore.closeObjectiveDrawer();
        return;
      }
      handleClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ui.open, uiStore, activeServer, runtime.servers.all, approvalStore, rosterStore, onSelectCommodore, onCycleAttention, handleClose]);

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

  const handleToggleObjectiveDrawer = useCallback(() => {
    uiStore.toggleObjectiveDrawer();
  }, [uiStore]);

  const handleSelectObjective = useCallback((objectiveId: string | null) => {
    uiStore.openObjectiveDrawer(objectiveId);
  }, [uiStore]);

  const handleCloseObjectiveDrawer = useCallback(() => {
    uiStore.closeObjectiveDrawer();
  }, [uiStore]);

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
          data-commodore-id={ui.commodoreId ?? ""}
          data-connection-id={activeServer?.id ?? ui.connectionId ?? ""}
          onClick={handleShellClick}
        >
          {activeServer ? (
            <CompanionServerBody
              store={activeServer}
              approvalStore={approvalStore}
              rosterStore={rosterStore}
              ui={ui}
              containerRef={shellRef}
              openExternal={openExternal}
              onToggleObjectiveDrawer={handleToggleObjectiveDrawer}
              onSelectObjective={handleSelectObjective}
              onCloseObjectiveDrawer={handleCloseObjectiveDrawer}
              onClose={handleClose}
              onOpenMainWindow={onOpenMainWindow}
              onSelectCommodore={onSelectCommodore}
            />
          ) : (
        <>
          <header className="companion-chat-head">
            <div className="companion-chat-identity">
              <div className="companion-chat-titles">
                <h1 className="companion-chat-name">{ui.displayLabel ?? strings.disconnectedTitle}</h1>
              </div>
            </div>
            <div className="companion-chat-actions">
              <button
                type="button"
                className="companion-chat-head-btn is-close"
                data-companion-chat-close="true"
                aria-label={strings.closeLabel}
                title={strings.closeLabel}
                onClick={handleClose}
              >
                ×
              </button>
            </div>
          </header>
          <section className="companion-chat-empty" data-companion-chat-state="no-connection">
            <p className="companion-chat-empty-title">{strings.disconnectedTitle}</p>
            <p className="companion-chat-empty-body">{strings.disconnectedBody}</p>
            {onOpenMainWindow ? (
              <button
                type="button"
                className="companion-chat-action-btn"
                onClick={() => onOpenMainWindow(ui.commodoreId, null, ui.connectionId)}
              >
                {strings.openConsoleLabel}
              </button>
            ) : null}
          </section>
        </>
      )}
        <div className="console-area-popup-root" ref={bindPopupRootRef} />
      </div>
    </ObjectiveLinkOpenProvider>
    </OpenUIHttpsContext.Provider>
  );
}

function CompanionServerBody({
  store,
  approvalStore,
  rosterStore,
  ui,
  containerRef,
  openExternal,
  onToggleObjectiveDrawer,
  onSelectObjective,
  onCloseObjectiveDrawer,
  onClose,
  onOpenMainWindow,
  onSelectCommodore,
}: {
  readonly store: ServerStore;
  readonly approvalStore: CompanionApprovalStore;
  readonly rosterStore: CompanionMultiServerRosterStore;
  readonly ui: CompanionUiSnapshot;
  readonly containerRef: { readonly current: HTMLElement | null };
  readonly openExternal: (url: string) => void;
  readonly onToggleObjectiveDrawer: () => void;
  readonly onSelectObjective: (objectiveId: string | null) => void;
  readonly onCloseObjectiveDrawer: () => void;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null, connectionId?: string | null) => void) | null;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null, connectionId?: string | null) => void;
}) {
  const status = useSlotValue(store.connection.status);
  const strings = companionStrings(ui.locale);

  if (!ui.open || ui.commodoreId === null) {
    return (
      <>
        <header className="companion-chat-head">
          <div className="companion-chat-identity">
            <div className="companion-chat-titles">
              <h1 className="companion-chat-name">{strings.waitingTitle}</h1>
            </div>
          </div>
          <div className="companion-chat-actions">
            <button
              type="button"
              className="companion-chat-head-btn is-close"
              data-companion-chat-close="true"
              aria-label={strings.closeLabel}
              title={strings.closeLabel}
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </header>
        <section className="companion-chat-empty" data-companion-chat-state="idle">
          <p className="companion-chat-empty-title">{strings.waitingTitle}</p>
          <p className="companion-chat-empty-body">{strings.waitingBody}</p>
        </section>
      </>
    );
  }

  if (status === "closed" || status === "unauthorized" || status === "incompatible") {
    return (
      <>
        <header className="companion-chat-head">
          <div className="companion-chat-identity">
            <div className="companion-chat-titles">
              <h1 className="companion-chat-name">{ui.displayLabel ?? strings.disconnectedTitle}</h1>
              <p className="companion-chat-status" data-tone="warn">{strings.statusOffline}</p>
            </div>
          </div>
          <div className="companion-chat-actions">
            {onOpenMainWindow ? (
              <button
                type="button"
                className="companion-chat-head-btn"
                data-companion-chat-open-main="true"
                onClick={() => onOpenMainWindow(ui.commodoreId, null, store.id)}
              >
                {strings.openConsoleLabel}
              </button>
            ) : null}
            <button
              type="button"
              className="companion-chat-head-btn is-close"
              data-companion-chat-close="true"
              aria-label={strings.closeLabel}
              title={strings.closeLabel}
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </header>
        <section className="companion-chat-empty" data-companion-chat-state={status}>
          <p className="companion-chat-empty-title">{strings.disconnectedTitle}</p>
          <p className="companion-chat-empty-body">{strings.disconnectedBody}</p>
          {status === "closed" || status === "incompatible" ? (
            <button
              type="button"
              className="companion-chat-action-btn"
              onClick={() => store.reopenByUser()}
            >
              {strings.reconnectLabel}
            </button>
          ) : null}
        </section>
      </>
    );
  }

  if (status === "connecting" && readCommodore(ui.commodoreId, store).view === null) {
    return (
      <>
        <header className="companion-chat-head">
          <div className="companion-chat-identity">
            <div className="companion-chat-titles">
              <h1 className="companion-chat-name">{ui.displayLabel ?? strings.connectingTitle}</h1>
              <p className="companion-chat-status">{strings.statusConnecting}</p>
            </div>
          </div>
          <div className="companion-chat-actions">
            <button
              type="button"
              className="companion-chat-head-btn is-close"
              data-companion-chat-close="true"
              aria-label={strings.closeLabel}
              title={strings.closeLabel}
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </header>
        <section className="companion-chat-empty" data-companion-chat-state="connecting">
          <p className="companion-chat-empty-title">{strings.connectingTitle}</p>
          <p className="companion-chat-empty-body">{strings.connectingBody}</p>
        </section>
      </>
    );
  }

  return (
    <CompanionCommodoreConversation
      key={`${store.id}::${ui.commodoreId}`}
      store={store}
      connectionMetaById={ui.connectionMetaById}
      approvalStore={approvalStore}
      rosterStore={rosterStore}
      commodoreId={ui.commodoreId}
      displayLabel={ui.displayLabel}
      openAsk={ui.openAsk}
      chatOpen={ui.open}
      selectionNonce={ui.selectionNonce}
      locale={ui.locale}
      connection={ui.connection}
      serverStatus={status}
      objectiveDrawerOpen={ui.objectiveDrawerOpen}
      selectedObjectiveId={ui.selectedObjectiveId}
      containerRef={containerRef}
      openExternal={openExternal}
      onToggleObjectiveDrawer={onToggleObjectiveDrawer}
      onSelectObjective={onSelectObjective}
      onCloseObjectiveDrawer={onCloseObjectiveDrawer}
      onClose={onClose}
      onOpenMainWindow={onOpenMainWindow}
      onSelectCommodore={onSelectCommodore}
    />
  );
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
 * Reuses the existing Commodore conversation path (`commodore-state`, `commodore-list`,
 * `AgentConversation`, `CommodoreComposer`, `/api/v1/objectives/events` SSE) directly against the
 * home server connection without requiring the main Fleet Console window or settings writes.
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
  const layoutPolicy = createLayoutPolicyStore(slots.shell.layout);
  const serverRegistry = createServerStoreRegistry({
    connections: slots.connections,
    screenStorage: storage,
  });
  const activeServerController = createActiveServerController(serverRegistry);

  const initialTheme: CompanionChatTheme = options.initialTheme === "light" ? "light" : "dark";
  const initialLocale: CompanionChatLocale = normalizeLocale(options.initialLocale);
  const uiStore = createCompanionUiStore({
    target: options.initialTarget,
    theme: initialTheme,
    locale: initialLocale,
    ...(options.connectionMetaById ? { connectionMetaById: options.connectionMetaById } : {}),
  });

  const sseHub = createCompanionSseHub((next) => {
    uiStore.setConnection(next);
  });
  const approvalStore = createCompanionApprovalStore();
  const rosterStore = createCompanionMultiServerRosterStore();

  const syncActiveServerForConnection = (requestedConnectionId: string | null | undefined): void => {
    const normalized = normalizeConnectionId(requestedConnectionId);
    const targetId = (normalized && serverRegistry.get(normalized) ? normalized : null)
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
    if (activeServerController.active() !== nextStore) {
      activeServerController.commitSwitch(nextStore);
    }
  };

  syncActiveServerForConnection(options.initialTarget.connectionId);

  const cleanups: Array<() => void> = [];
  cleanups.push(() => rosterStore.dispose());
  cleanups.push(() => approvalStore.dispose());
  cleanups.push(() => sseHub.dispose());
  cleanups.push(() => activeServerController.dispose());
  cleanups.push(bindActiveServerController(activeServerController));
  cleanups.push(bindScreenRuntimeHost({ slots, storage }));
  setPopupLayerFallbackWarning(true);
  cleanups.push(() => setPopupLayerFallbackWarning(false));
  cleanups.push(bindConsoleRouteBase(slots.shell.routeBase));
  cleanups.push(bindViewModeLayoutPolicy(slots.shell.layout));

  // Keep activeServerController synced when serverRegistry falls back on connection removal.
  cleanups.push(
    serverRegistry.activeId.subscribe(() => {
      const next = serverRegistry.getActive();
      if (activeServerController.active() !== next) {
        activeServerController.commitSwitch(next);
      }
    }),
  );

  // Hydrate commodore lists and approvals across all allowed servers for the multi-server switcher.
  const watchedStoreCleanups = new Map<string, () => void>();
  const syncWatchedServers = (): void => {
    const stores = serverRegistry.all.get();
    const present = new Set(stores.map((s) => s.id));
    for (const [id, off] of [...watchedStoreCleanups.entries()]) {
      if (!present.has(id)) {
        off();
        watchedStoreCleanups.delete(id);
      }
    }
    for (const store of stores) {
      if (watchedStoreCleanups.has(store.id)) continue;
      const onStatus = (): void => {
        if (store.connection.status.get() === "open") {
          void refreshCommodoreList(store).catch(() => undefined);
          rosterStore.fetchFor(store);
          approvalStore.fetchFor(store);
        }
      };
      const off = store.subscribeStatus(() => onStatus());
      watchedStoreCleanups.set(store.id, off);
      onStatus();
    }
  };
  cleanups.push(() => {
    for (const off of watchedStoreCleanups.values()) off();
    watchedStoreCleanups.clear();
  });
  cleanups.push(serverRegistry.all.subscribe(syncWatchedServers));

  // Subscribe to APPROVAL_CHANNEL and APPROVAL_NOTICE_CHANNEL on the active server SSE hub.
  cleanups.push(
    sseHub.subscribe(APPROVAL_CHANNEL, (payload) => {
      const store = activeServerController.active();
      if (store) approvalStore.applySnapshotFor(store.id, payload);
    }),
  );
  cleanups.push(
    sseHub.subscribe(APPROVAL_NOTICE_CHANNEL, () => {
      const store = activeServerController.active();
      if (store) approvalStore.fetchFor(store);
    }),
  );
  cleanups.push(
    sseHub.onReconnect(() => {
      const store = activeServerController.active();
      if (store) approvalStore.fetchFor(store);
    }),
  );

  // Apply initial theme and language synchronously before first paint.
  applyCompanionChatTheme(initialTheme, initialLocale);

  const baseCaps = createClientCapabilities(() => undefined, activeServerController);
  const consoleEvents = {
    subscribe: (channel: string, onEvent: (payload: unknown) => void) => sseHub.subscribe(channel, onEvent),
    onReconnect: (listener: () => void) => sseHub.onReconnect(listener),
  };

  const commodoreDeps: CommodoreClientDeps = {
    api: baseCaps.api,
    chat: {
      Transcript: AgentChatTranscript,
      Conversation: AgentConversation,
      DecisionCard: CompanionDecisionCard,
      Ledger: AgentLedger,
    },
    rail: baseCaps.rail,
    consoleEvents,
    consoleState: {
      ...baseCaps.consoleState,
      getTheaters: () => readCommodoreList().flatMap((owner) =>
        owner.theaters
          .filter((theater) => theater.status === "available")
          .map((theater) => ({ id: theater.theaterId, label: theater.label }))),
      getViewedCommodoreId: () => uiStore.get().commodoreId,
      getConnection: () => uiStore.get().connection,
      subscribe: (listener) => uiStore.subscribe(listener),
    },
    experiments: {
      read: () => DEFAULT_EXPERIMENT_SETTINGS,
      subscribe: () => () => undefined,
      update: async () => false,
      saving: () => false,
      modelOptions: async () => [],
    },
    models: baseCaps.models,
    composer: baseCaps.composer,
    conversation: {
      isActive: () => true,
      subscribe: subscribeConversationSurface,
      open: (surfaceId, params) => openConversationSurface(surfaceId, params),
      close: (surfaceId) => closeConversationSurface(surfaceId),
      current: () => {
        const selection = getConversationSurface();
        return selection ? { surfaceId: selection.surfaceId, params: selection.params } : null;
      },
      subjectObjectiveId: () => null,
      ledgerObjectiveId: () => null,
      openLedger: () => undefined,
      subscribeLedger: () => () => undefined,
    },
    objectiveRecords: baseCaps.objectiveRecords,
    navigate: baseCaps.navigate,
  };

  const handleSelectCommodore = (
    commodoreId: string,
    displayLabel: string | null,
    connectionId?: string | null,
  ): void => {
    const resolvedConnId = normalizeConnectionId(connectionId)
      ?? activeServerController.active()?.id
      ?? uiStore.get().connectionId
      ?? slots.connections.home?.id
      ?? null;
    syncActiveServerForConnection(resolvedConnId);
    uiStore.setTarget({
      open: true,
      commodoreId,
      connectionId: resolvedConnId,
      displayLabel,
    });
    options.onSelectCommodore?.(commodoreId, displayLabel, resolvedConnId);
  };

  const hostSnapshots = new Map<
    string,
    { readonly serverId: string | null; readonly revision: number; readonly value: CommodoreClientSnapshot }
  >();
  const commodoreHost: CommodoreClientHost = {
    read(commodoreId) {
      const serverId = activeServerController.active()?.id ?? null;
      const revision = commodoreRevision();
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
    ids: () => {
      const current = uiStore.get().commodoreId;
      const listed = readCommodoreList().map((row) => row.commodoreId);
      return current && !listed.includes(current) ? [current, ...listed] : listed;
    },
    waitForListRefresh: () => waitForInflightCommodoreListRefresh(),
    revision: commodoreRevision,
    load: (commodoreId) => loadCommodore(commodoreId),
    // Fix 5: Switch commodore inside companion chat instead of forcing the main Console window open.
    open(commodoreId) {
      const activeConnId = activeServerController.active()?.id ?? uiStore.get().connectionId;
      const listed = readCommodoreList().find((row) => row.commodoreId === commodoreId);
      const label = listed?.alias?.trim() || listed?.label?.trim() || null;
      handleSelectCommodore(commodoreId, label, activeConnId);
      return true;
    },
    language: () => uiStore.get().locale,
    conversationActive: () => uiStore.get().open,
    subscribeConversation: (listener) => uiStore.subscribe(listener),
  };

  const objectivesDeps: ObjectivesClientDeps = {
    api: baseCaps.api,
    consoleEvents,
    consoleState: commodoreDeps.consoleState,
    objectiveRecords: baseCaps.objectiveRecords,
    preferences: baseCaps.preferences,
    runtime: baseCaps.runtime,
    rail: baseCaps.rail,
    conversation: commodoreDeps.conversation,
    models: baseCaps.models,
    navigate: baseCaps.navigate,
    navigation: baseCaps.navigation,
    composer: baseCaps.composer,
    surfaces: baseCaps.surfaces,
    notifications: baseCaps.notifications,
  };

  const openObjectiveInDrawer = (objectiveId?: string | null): void => {
    const normalizedId = typeof objectiveId === "string" && objectiveId.trim().length > 0 ? objectiveId.trim() : null;
    if (normalizedId) {
      const existing = findAnyObjective(normalizedId);
      if (existing && existing.commodoreId !== uiStore.get().commodoreId) {
        handleSelectCommodore(existing.commodoreId, null, activeServerController.active()?.id ?? uiStore.get().connectionId);
      }
      uiStore.openObjectiveDrawer(normalizedId);
      if (!existing) {
        void loadObjective(normalizedId).catch(() => undefined);
      }
      return;
    }
    uiStore.openObjectiveDrawer(null);
  };
  const companionBoard: CommodoreBoardClient = {
    ...objectivesCommodoreBoard,
    openObjective: (objectiveId) => openObjectiveInDrawer(objectiveId),
    openObjectiveFromCluster: (_theaterId, objectiveId) => openObjectiveInDrawer(objectiveId),
    openObjectiveOnPhone: (objectiveId) => openObjectiveInDrawer(objectiveId),
    revealObjective: ({ objectiveId }) => openObjectiveInDrawer(objectiveId),
  };

  cleanups.push(() => hostSnapshots.clear());
  cleanups.push(installCommodoreList(consoleEvents));
  cleanups.push(installCommodoreState(commodoreDeps));
  cleanups.push(installCommodoreHost(commodoreHost));
  cleanups.push(installObjectiveState(objectivesDeps, commodoreHost));
  cleanups.push(installCommodoreBoard(companionBoard));

  syncWatchedServers();

  const runtimeValue = {
    slots,
    storage,
    servers: serverRegistry,
    serverAccess: activeServerController,
    layout: layoutPolicy,
  };

  const reactRoot: Root = createRoot(root);
  reactRoot.render(
    <StrictMode>
      <ScreenRuntimeProvider value={runtimeValue}>
        <ScreenPopupLayerProvider screenRoot={root} target="console-area">
          <CompanionChatApp
            uiStore={uiStore}
            sseHub={sseHub}
            approvalStore={approvalStore}
            rosterStore={rosterStore}
            openExternal={(url) => slots.shell.openExternal(url)}
            onClose={options.onClose}
            onOpenMainWindow={options.onOpenMainWindow ?? null}
            onSelectCommodore={handleSelectCommodore}
            onCycleAttention={options.onCycleAttention ?? null}
          />
        </ScreenPopupLayerProvider>
      </ScreenRuntimeProvider>
    </StrictMode>,
  );

  let unmounted = false;
  return {
    setTarget(next: CompanionChatTarget): void {
      if (unmounted) return;
      if (next.open && next.connectionId !== undefined) {
        syncActiveServerForConnection(next.connectionId);
      }
      uiStore.setTarget(next);
    },
    setTheme(theme: CompanionChatTheme): void {
      if (unmounted) return;
      uiStore.setTheme(theme === "light" ? "light" : "dark");
    },
    setLocale(locale: string): void {
      if (unmounted) return;
      uiStore.setLocale(locale);
    },
    setConnectionMeta(meta: Readonly<Record<string, CompanionConnectionMeta>>): void {
      if (unmounted) return;
      uiStore.setConnectionMeta(meta);
    },
    unmount(): void {
      if (unmounted) return;
      unmounted = true;
      closeConversationSurface();
      reactRoot.unmount();
      for (let i = cleanups.length - 1; i >= 0; i -= 1) {
        try { cleanups[i]!(); } catch { /* ignore */ }
      }
      serverRegistry.disposeAll();
      layoutPolicy.dispose();
      storage.dispose();
    },
  };
}
