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
import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import {
  missionTitle,
  PERSON_HOLD_TARGETS,
  type Objective,
  type ObjectiveCriterionProposal,
} from "@fleet-console/protocol/features/objectives/shared/types";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";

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
import type { CommodoreClientHost, CommodoreClientSnapshot } from "../../../../features/commodore/shared/contracts/client.js";
import { deriveObjectiveSignal } from "../../../../features/companion/client/companion-commodore-source.js";
import {
  commodoreBoard as objectivesCommodoreBoard,
  installCommodoreHost,
} from "../../../../features/objectives/client/board-commodore.js";
import type { ObjectivesClientDeps } from "../../../../features/objectives/client/deps.js";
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
import { ScreenRuntimeProvider, useActiveServerStore, useSlotValue } from "../runtime/screen-context.js";
import { bindScreenRuntimeHost } from "../runtime/screen-runtime.js";
import { createScreenStorage } from "../runtime/screen-storage.js";
import { bindActiveServerController, createActiveServerController } from "../runtime/server-bucket.js";
import { createServerStoreRegistry, type ServerStore } from "../runtime/server-store.js";

export type CompanionChatTheme = "dark" | "light";
export type CompanionChatLocale = "en" | "ko";

export interface CompanionChatAnchor {
  readonly x: number;
  readonly y: number;
  readonly width?: number;
  readonly height?: number;
}

export interface CompanionChatTarget {
  readonly open: boolean;
  readonly commodoreId: string | null;
  readonly displayLabel?: string | null;
  readonly anchor?: CompanionChatAnchor | null;
}

export interface CompanionChatOptions {
  readonly initialTarget: CompanionChatTarget;
  readonly initialTheme?: CompanionChatTheme;
  readonly initialLocale?: string;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null) => void) | null;
  readonly onSelectCommodore?: ((commodoreId: string, displayLabel: string | null) => void) | null;
}

export interface CompanionChatHandle extends ScreenHandle {
  setTarget(next: CompanionChatTarget): void;
  setTheme(theme: CompanionChatTheme): void;
  setLocale(locale: string): void;
}

interface CompanionUiSnapshot {
  readonly open: boolean;
  readonly commodoreId: string | null;
  readonly displayLabel: string | null;
  readonly selectionNonce: number;
  readonly theme: CompanionChatTheme;
  readonly locale: CompanionChatLocale;
  readonly connection: "connecting" | "live" | "offline";
  readonly objectiveDrawerOpen: boolean;
  readonly selectedObjectiveId: string | null;
}

interface CompanionUiStore {
  get(): CompanionUiSnapshot;
  subscribe(listener: () => void): () => void;
  setTarget(next: CompanionChatTarget): void;
  setTheme(theme: CompanionChatTheme): void;
  setLocale(locale: string): void;
  setConnection(next: "connecting" | "live" | "offline"): void;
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

function normalizeDisplayLabel(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function createCompanionUiStore(initial: {
  readonly target: CompanionChatTarget;
  readonly theme: CompanionChatTheme;
  readonly locale: CompanionChatLocale;
}): CompanionUiStore {
  const initialId = normalizeCommodoreId(initial.target.commodoreId);
  let snapshot: CompanionUiSnapshot = {
    open: initial.target.open && initialId !== null,
    commodoreId: initialId,
    displayLabel: normalizeDisplayLabel(initial.target.displayLabel),
    selectionNonce: initial.target.open && initialId !== null ? 1 : 0,
    theme: initial.theme,
    locale: initial.locale,
    connection: "connecting",
    objectiveDrawerOpen: false,
    selectedObjectiveId: null,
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
      const nextLabel = normalizeDisplayLabel(next.displayLabel);
      // Every open selection bumps selectionNonce so re-clicking the same commodore still focuses the composer.
      const nextNonce = nextOpen ? snapshot.selectionNonce + 1 : snapshot.selectionNonce;
      const commodoreChanged = snapshot.commodoreId !== nextId || !nextOpen;
      const nextDrawerOpen = commodoreChanged ? false : snapshot.objectiveDrawerOpen;
      const nextSelectedObjectiveId = commodoreChanged ? null : snapshot.selectedObjectiveId;
      if (
        snapshot.open === nextOpen
        && snapshot.commodoreId === nextId
        && snapshot.displayLabel === nextLabel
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
        displayLabel: nextLabel,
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
  readonly commodoreId: string;
  readonly label: string;
  readonly statusText: string;
  readonly statusTone: "idle" | "live" | "warn" | "error";
  readonly mongleState: ReturnType<typeof resolveCommodoreStatus>["mongleState"];
  readonly needsAttention: boolean;
}

function useSwitcherRosterRevision(): number {
  const revRef = useRef(0);
  const subscribe = useCallback((onStoreChange: () => void) => {
    const bump = (): void => {
      revRef.current += 1;
      onStoreChange();
    };
    const offList = subscribeCommodoreList(bump);
    const offState = subscribeCommodore(bump);
    const offBoard = subscribeObjective(bump);
    return () => {
      offList();
      offState();
      offBoard();
    };
  }, []);
  return useSyncExternalStore(subscribe, () => revRef.current, () => revRef.current);
}

function buildSwitcherItems(locale: CompanionChatLocale): readonly SwitcherCommodoreItem[] {
  const t = getCommodoreT(locale);
  const list = readCommodoreList();
  const items: SwitcherCommodoreItem[] = list.map((row) => {
    const view = readCommodore(row.commodoreId).view;
    const run = view?.run ?? row.run;
    const openAsksCount = openAsks(row.commodoreId).length;
    const objectiveSignal = deriveObjectiveSignal(readBoard(row.commodoreId).objectives);
    const resolved = resolveCommodoreStatus({
      run,
      openAsksCount,
      hasActiveObjective: objectiveSignal.hasActiveObjective,
      hasObjectiveAttention: objectiveSignal.hasObjectiveAttention,
      objectiveWorkStep: objectiveSignal.objectiveWorkStep,
    });
    let statusText = formatCommodoreStatusLabel(resolved, locale);
    let statusTone: "idle" | "live" | "warn" | "error" = "idle";
    if (resolved.kind === "decision") {
      statusTone = "warn";
    } else if (resolved.kind === "running") {
      statusTone = "live";
    } else if (resolved.kind === "error") {
      statusText = run?.reason ? errorWord(t, run.reason) : statusText;
      statusTone = resolved.isRetrying ? "warn" : "error";
    }
    const label = view?.state.alias?.trim() || row.alias?.trim() || row.label?.trim() || row.commodoreId;
    return {
      commodoreId: row.commodoreId,
      label,
      statusText,
      statusTone,
      mongleState: resolved.mongleState,
      needsAttention: resolved.needsAttention,
    };
  });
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
  commodoreId,
  title,
  mongleState,
  statusText,
  statusTone,
  locale,
  onSelectCommodore,
}: {
  readonly commodoreId: string;
  readonly title: string;
  readonly mongleState: ReturnType<typeof resolveCommodoreStatus>["mongleState"];
  readonly statusText: string;
  readonly statusTone: "idle" | "live" | "warn" | "error";
  readonly locale: CompanionChatLocale;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null) => void;
}) {
  useSwitcherRosterRevision();
  const strings = companionStrings(locale);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const items = buildSwitcherItems(locale);
  const canSwitch = items.length > 1;
  const otherAttentionCount = items.filter(
    (item) => item.commodoreId !== commodoreId && item.needsAttention,
  ).length;

  useEffect(() => {
    setOpen(false);
  }, [commodoreId]);

  useEffect(() => {
    if (!open || typeof document === "undefined" || typeof window === "undefined") return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && rootRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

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
          <h1 className="companion-chat-name" data-companion-chat-title="">{title}</h1>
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
        onClick={() => setOpen((prev) => !prev)}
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
            <h1 className="companion-chat-name" data-companion-chat-title="">{title}</h1>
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
          {items.map((item) => {
            const isCurrent = item.commodoreId === commodoreId;
            return (
              <button
                key={item.commodoreId}
                type="button"
                role="option"
                aria-selected={isCurrent}
                className={`companion-chat-switcher-item${isCurrent ? " is-current" : ""}${item.needsAttention ? " is-attention" : ""}`}
                data-companion-switcher-item={item.commodoreId}
                data-needs-attention={item.needsAttention ? "true" : "false"}
                onClick={() => {
                  setOpen(false);
                  if (!isCurrent) {
                    onSelectCommodore(item.commodoreId, item.label);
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
                  <span className="companion-chat-switcher-item-name">{item.label}</span>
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

function CompanionObjectiveDetail({
  commodoreId,
  objectiveId,
  locale,
  openExternal,
  onBack,
  onClose,
  onOpenMainWindow,
}: {
  readonly commodoreId: string;
  readonly objectiveId: string;
  readonly locale: CompanionChatLocale;
  readonly openExternal: (url: string) => void;
  readonly onBack: () => void;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null) => void) | null;
}) {
  const strings = companionStrings(locale);
  const readObj = useCallback(() => findAnyObjective(objectiveId), [objectiveId]);
  const objective = useSyncExternalStore(subscribeObjectiveOrFinished, readObj, readObj);
  const [loading, setLoading] = useState(objective === null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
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
              onClick={() => onOpenMainWindow(objective.commodoreId || commodoreId, objective.id)}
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

        {!objective.done && objective.awaitingReview ? (
          <section className="companion-objective-section" data-companion-objective-review="true">
            <h3 className="companion-objective-section-title">{strings.objectivesReviewHeading}</h3>
            {reviewBlocked ? (
              <p className="companion-objective-note">{strings.objectivesReviewBlocked}</p>
            ) : null}
            <div className="companion-objective-btn-row">
              <button
                type="button"
                className="companion-objective-btn is-primary"
                data-companion-objective-complete="true"
                disabled={busy || reviewBlocked}
                onClick={() => guarded(() => runCompanionObjectivePost(objective.id, locale, "/objective/complete", {}))}
              >
                {strings.objectivesComplete}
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
                  <div key={result.id} className="companion-objective-result-static">
                    <span className="companion-objective-result-label">{result.label || result.name}</span>
                    {result.note ? <span className="companion-objective-result-note">{result.note}</span> : null}
                  </div>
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
  commodoreId,
  selectedObjectiveId,
  locale,
  openExternal,
  onSelectObjective,
  onClose,
  onOpenMainWindow,
}: {
  readonly commodoreId: string;
  readonly selectedObjectiveId: string | null;
  readonly locale: CompanionChatLocale;
  readonly openExternal: (url: string) => void;
  readonly onSelectObjective: (objectiveId: string | null) => void;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null) => void) | null;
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
  commodoreId,
  displayLabel,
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
  readonly commodoreId: string;
  readonly displayLabel: string | null;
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
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null) => void) | null;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null) => void;
}) {
  const t = getCommodoreT(locale);
  const strings = companionStrings(locale);
  const { view } = useCommodore(commodoreId);
  const objectiveBoard = useObjectiveBoard(commodoreId);
  const hasView = view !== null;

  const handleOpenUICommodore = useCallback((targetCommodoreId: string) => {
    const listed = readCommodoreList().find((row) => row.commodoreId === targetCommodoreId);
    const label = listed?.alias?.trim() || listed?.label?.trim() || null;
    onSelectCommodore(targetCommodoreId, label);
  }, [onSelectCommodore]);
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
  }, [commodoreId, selectionNonce, serverStatus, hasView]);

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
        const openAsksCount = (paneState.view?.state.asks ?? []).filter((ask) => ask && !ask.settled).length;
        const objectiveSignal = deriveObjectiveSignal(objectiveBoard.objectives);
        const resolvedStatus = resolveCommodoreStatus({
          run,
          openAsksCount,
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
                commodoreId={commodoreId}
                title={paneState.title}
                mongleState={resolvedStatus.mongleState}
                statusText={statusText}
                statusTone={statusTone}
                locale={locale}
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
                    onClick={() => onOpenMainWindow(commodoreId, selectedObjectiveId)}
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
              {conversationNode}
              {objectiveDrawerOpen ? (
                <CompanionObjectiveDrawer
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
  openExternal,
  onClose,
  onOpenMainWindow,
  onSelectCommodore,
}: {
  readonly uiStore: CompanionUiStore;
  readonly sseHub: CompanionSseHub;
  readonly openExternal: (url: string) => void;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null) => void) | null;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null) => void;
}) {
  const ui = useSyncExternalStore(uiStore.subscribe, uiStore.get, uiStore.get);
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
  }, [activeServer, sseHub]);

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
      if (event.key !== "Escape") return;
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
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
  }, [ui.open, uiStore, handleClose]);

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
          onClick={handleShellClick}
        >
          {activeServer ? (
            <CompanionServerBody
              store={activeServer}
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
                onClick={() => onOpenMainWindow(ui.commodoreId)}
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
  readonly ui: CompanionUiSnapshot;
  readonly containerRef: { readonly current: HTMLElement | null };
  readonly openExternal: (url: string) => void;
  readonly onToggleObjectiveDrawer: () => void;
  readonly onSelectObjective: (objectiveId: string | null) => void;
  readonly onCloseObjectiveDrawer: () => void;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null) => void) | null;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null) => void;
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
                onClick={() => onOpenMainWindow(ui.commodoreId)}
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

  if (status === "connecting" && readCommodore(ui.commodoreId).view === null) {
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
      key={ui.commodoreId}
      commodoreId={ui.commodoreId}
      displayLabel={ui.displayLabel}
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
  });

  const sseHub = createCompanionSseHub((next) => {
    uiStore.setConnection(next);
  });

  const cleanups: Array<() => void> = [];
  cleanups.push(() => sseHub.dispose());
  cleanups.push(() => activeServerController.dispose());
  cleanups.push(bindActiveServerController(activeServerController));
  cleanups.push(bindScreenRuntimeHost({ slots, storage }));
  setPopupLayerFallbackWarning(true);
  cleanups.push(() => setPopupLayerFallbackWarning(false));
  cleanups.push(bindConsoleRouteBase(slots.shell.routeBase));
  cleanups.push(bindViewModeLayoutPolicy(slots.shell.layout));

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

  const handleSelectCommodore = (commodoreId: string, displayLabel: string | null): void => {
    uiStore.setTarget({
      open: true,
      commodoreId,
      displayLabel,
    });
    options.onSelectCommodore?.(commodoreId, displayLabel);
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
    open(commodoreId) {
      if (options.onOpenMainWindow) {
        options.onOpenMainWindow(commodoreId);
        return true;
      }
      handleSelectCommodore(commodoreId, null);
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
        handleSelectCommodore(existing.commodoreId, null);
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
            openExternal={(url) => slots.shell.openExternal(url)}
            onClose={options.onClose}
            onOpenMainWindow={options.onOpenMainWindow ?? null}
            onSelectCommodore={handleSelectCommodore}
          />
        </ScreenPopupLayerProvider>
      </ScreenRuntimeProvider>
    </StrictMode>,
  );

  let unmounted = false;
  return {
    setTarget(next: CompanionChatTarget): void {
      if (unmounted) return;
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
