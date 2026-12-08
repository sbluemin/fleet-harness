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
import { MODEL_ROSTER_CHANGED_CHANNEL, type ModelRosterTarget } from "@fleet-console/protocol/features/ai-gateway/shared/models";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type { MemoryEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import type { CommodoreAsk, CommodoreStateView } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import type { SharedFolderEntry, SharedFolderList } from "@fleet-console/protocol/features/objectives/shared/shared-folder";
import {
  missionReady,
  missionTitle,
  PERSON_HOLD_TARGETS,
  type Objective,
  type ObjectiveCriterionProposal,
  type ObjectiveMission,
  type ObjectiveResult,
  type PersonHoldTarget,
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
import "../../../../features/quota/client/quota.css";
import "./companion-chat.css";

import type { DesktopCompanionMainWindowScreen, DeviceStorage, ScreenHandle, ScreenSlots, ServerEventStream } from "../../../../slots/index.js";
import { installCommodoreBoard, subscribeObjective } from "../../../../features/commodore/client/board.js";
import { CommodoreAvatar } from "../../../../features/commodore/client/commodore-avatar.js";
import { actionFailureWord, errorWord } from "../../../../features/commodore/client/commodore-chat.js";
import { CommodoreChatPane } from "../../../../features/commodore/client/commodore-chat-pane.js";
import { focusCommodoreComposer } from "../../../../features/commodore/client/commodore-composer-bridge.js";
import { registerCommodoreContextRail } from "../../../../features/commodore/client/commodore-context-rail.js";
import {
  COMMODORE_SURFACE_ID,
  CommodoreProfileFooter,
  connectCommodoreConversation,
} from "../../../../features/commodore/client/commodore-conversation.js";
import { OPEN_MODELS_PAGE_EVENT } from "../../../../features/commodore/client/commodore-conversation-nav.js";
import {
  CommodoreClearButton,
  CommodoreDescription,
  fillCommodoreComposerDraft,
} from "../../../../features/commodore/client/commodore-inbox-section.js";
import {
  requestCommodoreMapEdit,
  setCommodoreMapMode,
  useCommodoreMapEditRequest,
  useCommodoreMapMode,
} from "../../../../features/commodore/client/commodore-map/map-mode.js";
import { formatMemoryReviewDraft, mapPanelFacts } from "../../../../features/commodore/client/commodore-map/map-panel.js";
import { CommodoreMapScreen } from "../../../../features/commodore/client/commodore-map/map-view.js";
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
} from "../../../../features/ai-gateway/client/model-roster-store.js";
import {
  answerCommodoreAsk,
  commodoreBoardOf,
  commodoreRevision,
  installCommodoreState,
  loadCommodore,
  loadTranscript,
  noteCommodoreLanguage,
  openAsks,
  readCommodore,
  renameCommodore,
  retryCommodore,
  retryCommodoreNewSession,
  skipCommodoreFailed,
  stopCommodore,
  subscribeCommodore,
  transcriptNeeded,
  useCommodore,
} from "../../../../features/commodore/client/commodore-state.js";
import {
  installTaskforces,
  loadTaskforce,
  refreshTaskforces,
  useTaskforce,
  useTaskforces,
} from "../../../../features/commodore/client/taskforce/state.js";
import {
  TASKFORCE_SURFACE_ID,
  TaskforceBody,
  TaskforceCreateDialog,
} from "../../../../features/commodore/client/taskforce/taskforce.js";
import type { CommodoreClientDeps, CommodoreTasksListProps } from "../../../../features/commodore/client/deps.js";
import { getT as getCommodoreT } from "../../../../features/commodore/client/i18n/index.js";
import { useCommodoreOpenUIPort } from "../../../../features/commodore/client/openui-ports.js";
import { fetchCommodores } from "../../../../features/commodore/client/theaters-api.js";
import type { CommodoreClientHost, CommodoreClientSnapshot } from "../../../../features/commodore/shared/contracts/client.js";
import { deriveObjectiveSignal } from "../../../../features/companion/client/companion-commodore-source.js";
import {
  commodoreBoard as objectivesCommodoreBoard,
  installCommodoreHost,
} from "../../../../features/objectives/client/board-commodore.js";
import { objectiveConversationActions } from "../../../../features/objectives/client/conversation-actions.js";
import type { ObjectivesClientDeps } from "../../../../features/objectives/client/deps.js";
import { resultFileUrl, sharedFileUrl, sharedListUrl } from "../../../../features/objectives/client/file-urls.js";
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
import { objectivesClusterSource } from "../../../../features/objectives/client/clusters.js";
import { bytesLabel, EvidenceTextContent, SharedFileTextContent } from "../../../../features/objectives/client/result-content.js";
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
import { stopAgentChatTurn } from "../../../../features/execution/client/agent/api.js";
import { readChatJournalEvent, type AgentChatCoordinatePair, type AgentChatJournalEvent } from "../../../../features/execution/client/agent/chat/chat-events.js";
import { createChatSocketSession } from "../../../../features/execution/client/agent/chat/chat-store.js";
import { CommanderFlowConversation } from "../../../../features/execution/client/agent/chat/group/commander-flow.js";
import { registerObjectiveContextRail } from "../../../../features/execution/client/agent/chat/group/context-rail.js";
import { GroupComposer } from "../../../../features/execution/client/agent/chat/group/group-composer.js";
import {
  bindGroupClusterSource,
  demandGroupTimeline,
  GroupClusterProvider,
  useGroupTimeline,
} from "../../../../features/execution/client/agent/chat/group-timeline-store.js";
import { OpenUIHttpsContext } from "../../../../features/execution/client/agent/openui-boundary.js";
import { answerApproval, type ApprovalItem } from "../../../../features/execution/client/approval/store.js";
import { ObjectiveNameMark } from "../../../../features/execution/client/components/objective-name-mark.js";
import {
  fetchObjectiveArchive,
  restoreObjectiveCluster,
  type ObjectiveDescription,
} from "../../../../features/execution/client/objective-records.js";
import type {
  AgentChatTranscriptEntry,
  AgentChatTranscriptEvent,
} from "../../../../features/execution/shared/chat-renderer.js";
import { installQuotaClient } from "../../../../features/quota/client/index.js";
import { QuotaSignInHost } from "../../../../features/quota/client/sign-in-host.js";
import { createSettingsDocumentApi } from "../../../../features/settings/client/document-api.js";
import {
  ensureDisplaySettingsLoaded,
  getGlobalSettingsStoreState,
  loadGlobalSettings,
  subscribe as subscribeGlobalSettings,
} from "../../../../features/settings/client/global-settings-store.js";
import { ContextRailHost } from "../../../../features/workspace/client/conversation/context-rail/rail.js";
import { setContextFlyout } from "../../../../features/workspace/client/conversation/context-rail/store.js";
import { ConversationDockHost } from "../../../../features/workspace/client/conversation/conversation-dock-height.js";
import { publishConversationClusters } from "../../../../features/workspace/client/conversation/conversation-slots.js";
import {
  closeConversationSurface,
  getConversationSurface,
  openConversationSurface,
  subscribeConversationSurface,
} from "../../../../features/workspace/client/conversation/conversation-surface-store.js";
import {
  ClusterRowProgressRing,
  COMPACT_STATUS_CHIP_KEY,
  CompactObjectiveStatusChip,
  compactObjectiveTone,
} from "../../../../features/workspace/client/sidebar/side-bar-cluster-row.js";
import { setDeviceLocale, useConsoleLocale, useT } from "../i18n/index.js";
import { fetchObjectiveRecords } from "../integration/api.js";
import { bindConsoleRouteBase } from "../integration/console-location.js";
import { createClientCapabilities } from "../integration/http-capabilities.js";
import { ScreenPopupLayerProvider } from "../integration/screen-popup-layer.js";
import { hydrateServerObjectiveRecords, setActiveTheme } from "../integration/store.js";
import { bindViewModeLayoutPolicy } from "../integration/view-mode-store.js";
import { createLayoutPolicyStore } from "../runtime/layout-policy.js";
import { ScreenRuntimeProvider, useActiveServerStore, useScreenRuntime, useSlotValue } from "../runtime/screen-context.js";
import { bindScreenRuntimeHost } from "../runtime/screen-runtime.js";
import { createScreenStorage } from "../runtime/screen-storage.js";
import { bindActiveServerController, createActiveServerController } from "../runtime/server-bucket.js";
import { createServerStoreRegistry, type ServerStore } from "../runtime/server-store.js";

export type CompanionChatTheme = "dark" | "light";
export type CompanionChatLocale = "en" | "ko";
export type CompanionChatPlatform = "darwin" | "win32" | "unknown";
export type CompanionConnectionKind = "home" | "remote" | "wsl";
export type CompanionChatOpenMode = "chat" | "ask" | "approvals" | "objectives" | "queue" | "taskforce";

export interface CompanionMarkTaskforceSeenInput {
  readonly connectionId?: string | null;
  readonly taskforceId: string;
  readonly seenSeq?: number;
}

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
  readonly openMode?: CompanionChatOpenMode;
}

export interface CompanionChatOptions {
  readonly initialTarget: CompanionChatTarget;
  readonly initialTheme?: CompanionChatTheme;
  readonly initialLocale?: string;
  readonly platform?: CompanionChatPlatform;
  readonly connectionMetaById?: Readonly<Record<string, CompanionConnectionMeta>>;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null, connectionId?: string | null, screen?: DesktopCompanionMainWindowScreen) => void) | null;
  readonly onSelectCommodore?: ((commodoreId: string, displayLabel: string | null, connectionId?: string | null) => void) | null;
  readonly onCycleAttention?: (() => void) | null;
  readonly onOpenAttentionQueue?: (() => void) | null;
  readonly onMarkTaskforceSeen?: ((input: CompanionMarkTaskforceSeenInput) => void) | null;
  readonly initialSeenTaskforceSeq?: Readonly<Record<string, number>>;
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
  readonly openMode: CompanionChatOpenMode;
  readonly selectionNonce: number;
  readonly theme: CompanionChatTheme;
  readonly locale: CompanionChatLocale;
  readonly connection: "connecting" | "live" | "offline";
  readonly objectiveDrawerOpen: boolean;
  readonly selectedObjectiveId: string | null;
  readonly attentionQueueOpen: boolean;
  readonly taskforceDrawerOpen: boolean;
  readonly selectedTaskforceId: string | null;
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
  openAttentionQueue(): void;
  closeAttentionQueue(): void;
  toggleAttentionQueue(): void;
  openTaskforceDrawer(taskforceId?: string | null): void;
  closeTaskforceDrawer(): void;
  toggleTaskforceDrawer(): void;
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

function normalizeOpenMode(raw: CompanionChatOpenMode | undefined, openAsk: boolean | undefined): CompanionChatOpenMode {
  if (raw === "chat" || raw === "ask" || raw === "approvals" || raw === "objectives" || raw === "queue" || raw === "taskforce") {
    return raw;
  }
  return openAsk === true ? "ask" : "chat";
}

function isColdStandaloneMode(mode: CompanionChatOpenMode): boolean {
  return mode === "queue" || mode === "taskforce";
}

function createCompanionUiStore(initial: {
  readonly target: CompanionChatTarget;
  readonly theme: CompanionChatTheme;
  readonly locale: CompanionChatLocale;
  readonly connectionMetaById?: Readonly<Record<string, CompanionConnectionMeta>>;
}): CompanionUiStore {
  const initialId = normalizeCommodoreId(initial.target.commodoreId);
  const initialConnId = normalizeConnectionId(initial.target.connectionId);
  const initialMode = normalizeOpenMode(initial.target.openMode, initial.target.openAsk);
  const initialOpen = initial.target.open && (initialId !== null || isColdStandaloneMode(initialMode));
  let snapshot: CompanionUiSnapshot = {
    open: initialOpen,
    commodoreId: initialId,
    connectionId: initialConnId,
    displayLabel: normalizeDisplayLabel(initial.target.displayLabel),
    openAsk: initialOpen && (initialMode === "ask" || initial.target.openAsk === true),
    openMode: initialOpen ? initialMode : "chat",
    selectionNonce: initialOpen ? 1 : 0,
    theme: initial.theme,
    locale: initial.locale,
    connection: "connecting",
    objectiveDrawerOpen: initialOpen && initialMode === "objectives",
    selectedObjectiveId: null,
    attentionQueueOpen: initialOpen && initialMode === "queue",
    taskforceDrawerOpen: initialOpen && initialMode === "taskforce",
    selectedTaskforceId: null,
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
      const nextMode = normalizeOpenMode(next.openMode, next.openAsk);
      const rawNextId = normalizeCommodoreId(next.commodoreId);
      const nextId = rawNextId ?? (next.open && isColdStandaloneMode(nextMode) ? snapshot.commodoreId : null);
      const nextOpen = next.open && (nextId !== null || isColdStandaloneMode(nextMode));
      const nextConnId = next.connectionId !== undefined
        ? normalizeConnectionId(next.connectionId)
        : (nextOpen ? snapshot.connectionId : null);
      const nextLabel = normalizeDisplayLabel(next.displayLabel) ?? (nextOpen && isColdStandaloneMode(nextMode) && rawNextId === null ? snapshot.displayLabel : null);
      const nextOpenAsk = nextOpen && (nextMode === "ask" || next.openAsk === true);
      const nextNonce = nextOpen ? snapshot.selectionNonce + 1 : snapshot.selectionNonce;
      const commodoreChanged = snapshot.commodoreId !== nextId || snapshot.connectionId !== nextConnId || !nextOpen;
      let nextDrawerOpen = commodoreChanged ? false : snapshot.objectiveDrawerOpen;
      let nextSelectedObjectiveId = commodoreChanged ? null : snapshot.selectedObjectiveId;
      let nextQueueOpen = commodoreChanged ? false : snapshot.attentionQueueOpen;
      let nextTaskforceOpen = commodoreChanged ? false : snapshot.taskforceDrawerOpen;
      let nextSelectedTaskforceId = commodoreChanged ? null : snapshot.selectedTaskforceId;
      if (nextOpen) {
        if (nextMode === "objectives") {
          nextDrawerOpen = true;
          nextQueueOpen = false;
          nextTaskforceOpen = false;
        } else if (nextMode === "queue") {
          nextQueueOpen = true;
          nextDrawerOpen = false;
          nextTaskforceOpen = false;
        } else if (nextMode === "taskforce") {
          nextTaskforceOpen = true;
          nextDrawerOpen = false;
          nextQueueOpen = false;
        } else if (nextMode === "ask" || nextMode === "approvals") {
          nextDrawerOpen = false;
          nextQueueOpen = false;
          nextTaskforceOpen = false;
        }
      } else {
        nextDrawerOpen = false;
        nextSelectedObjectiveId = null;
        nextQueueOpen = false;
        nextTaskforceOpen = false;
        nextSelectedTaskforceId = null;
      }
      if (
        snapshot.open === nextOpen
        && snapshot.commodoreId === nextId
        && snapshot.connectionId === nextConnId
        && snapshot.displayLabel === nextLabel
        && snapshot.openAsk === nextOpenAsk
        && snapshot.openMode === (nextOpen ? nextMode : "chat")
        && snapshot.selectionNonce === nextNonce
        && snapshot.objectiveDrawerOpen === nextDrawerOpen
        && snapshot.selectedObjectiveId === nextSelectedObjectiveId
        && snapshot.attentionQueueOpen === nextQueueOpen
        && snapshot.taskforceDrawerOpen === nextTaskforceOpen
        && snapshot.selectedTaskforceId === nextSelectedTaskforceId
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
        openMode: nextOpen ? nextMode : "chat",
        selectionNonce: nextNonce,
        objectiveDrawerOpen: nextDrawerOpen,
        selectedObjectiveId: nextSelectedObjectiveId,
        attentionQueueOpen: nextQueueOpen,
        taskforceDrawerOpen: nextTaskforceOpen,
        selectedTaskforceId: nextSelectedTaskforceId,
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
      if (snapshot.objectiveDrawerOpen && !snapshot.attentionQueueOpen && !snapshot.taskforceDrawerOpen && snapshot.selectedObjectiveId === normalized) return;
      snapshot = {
        ...snapshot,
        objectiveDrawerOpen: true,
        attentionQueueOpen: false,
        taskforceDrawerOpen: false,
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
          attentionQueueOpen: false,
          taskforceDrawerOpen: false,
        };
      }
      emit();
    },
    openAttentionQueue() {
      if (snapshot.attentionQueueOpen && !snapshot.objectiveDrawerOpen && !snapshot.taskforceDrawerOpen) return;
      snapshot = {
        ...snapshot,
        attentionQueueOpen: true,
        objectiveDrawerOpen: false,
        taskforceDrawerOpen: false,
      };
      emit();
    },
    closeAttentionQueue() {
      if (!snapshot.attentionQueueOpen) return;
      snapshot = {
        ...snapshot,
        attentionQueueOpen: false,
      };
      emit();
    },
    toggleAttentionQueue() {
      if (snapshot.attentionQueueOpen) {
        snapshot = {
          ...snapshot,
          attentionQueueOpen: false,
        };
      } else {
        snapshot = {
          ...snapshot,
          attentionQueueOpen: true,
          objectiveDrawerOpen: false,
          taskforceDrawerOpen: false,
        };
      }
      emit();
    },
    openTaskforceDrawer(taskforceId) {
      const normalized = typeof taskforceId === "string" && taskforceId.trim().length > 0 ? taskforceId.trim() : null;
      if (snapshot.taskforceDrawerOpen && !snapshot.objectiveDrawerOpen && !snapshot.attentionQueueOpen && snapshot.selectedTaskforceId === normalized) return;
      snapshot = {
        ...snapshot,
        taskforceDrawerOpen: true,
        objectiveDrawerOpen: false,
        attentionQueueOpen: false,
        selectedTaskforceId: normalized,
      };
      emit();
    },
    closeTaskforceDrawer() {
      if (!snapshot.taskforceDrawerOpen && snapshot.selectedTaskforceId === null) return;
      snapshot = {
        ...snapshot,
        taskforceDrawerOpen: false,
        selectedTaskforceId: null,
      };
      emit();
    },
    toggleTaskforceDrawer() {
      if (snapshot.taskforceDrawerOpen) {
        snapshot = {
          ...snapshot,
          taskforceDrawerOpen: false,
          selectedTaskforceId: null,
        };
      } else {
        snapshot = {
          ...snapshot,
          taskforceDrawerOpen: true,
          objectiveDrawerOpen: false,
          attentionQueueOpen: false,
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
  hasListFor(connectionId: string): boolean;
  listFor(connectionId: string): readonly ConsoleCommodoreSummary[];
  viewFor(connectionId: string, commodoreId: string): CommodoreStateView | null;
  asksFor(connectionId: string, commodoreId: string): readonly CommodoreAsk[];
  hasObjectivesFor(connectionId: string, commodoreId: string): boolean;
  objectivesFor(connectionId: string, commodoreId: string): readonly Objective[];
  fetchFor(store: ServerStore | null): void;
  fetchCommodoreState(store: ServerStore | null, commodoreId: string): void;
  fetchObjectivesFor(store: ServerStore | null, commodoreId: string): void;
  applyCommodoreEvent(store: ServerStore, payload: unknown): void;
  applyObjectiveEvent(store: ServerStore, payload: unknown): void;
  removeAskLocally(connectionId: string, commodoreId: string, askId: string): void;
  applyObjectiveLocally(connectionId: string, objective: Objective): void;
  clearServer(connectionId: string): void;
  dispose(): void;
}

const EMPTY_ROSTER: readonly ConsoleCommodoreSummary[] = [];
const EMPTY_ASKS: readonly CommodoreAsk[] = [];
const EMPTY_OBJECTIVES: readonly Objective[] = [];

function createCompanionMultiServerRosterStore(): CompanionMultiServerRosterStore {
  const byServer = new Map<string, readonly ConsoleCommodoreSummary[]>();
  const viewsByKey = new Map<string, CommodoreStateView>();
  const objectivesByKey = new Map<string, readonly Objective[]>();
  const generations = new Map<string, number>();
  const listeners = new Set<() => void>();
  let disposed = false;

  const emit = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const keyOf = (connectionId: string, commodoreId: string): string => `${connectionId}::${commodoreId}`;

  const fetchCommodoreState = (store: ServerStore | null, commodoreId: string): void => {
    if (disposed || !store || !commodoreId) return;
    const status = store.connection.status.get();
    if (status !== "open" && status !== "reconnecting") return;
    const connId = store.id;
    void store
      .request("/api/v1/commodore/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commodoreId }),
      })
      .then(async (response) => {
        if (disposed || !response.ok) return;
        const payload = (await response.json()) as Partial<CommodoreStateView> | null;
        if (disposed || !payload || typeof payload !== "object" || !payload.state) return;
        viewsByKey.set(keyOf(connId, commodoreId), payload as CommodoreStateView);
        emit();
      })
      .catch(() => undefined);
  };

  const fetchObjectivesFor = (store: ServerStore | null, commodoreId: string): void => {
    if (disposed || !store || !commodoreId) return;
    const status = store.connection.status.get();
    if (status !== "open" && status !== "reconnecting") return;
    const connId = store.id;
    void store
      .request("/api/v1/objectives/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commodoreId }),
      })
      .then(async (response) => {
        if (disposed || !response.ok) return;
        const payload = (await response.json()) as { readonly objectives?: readonly Objective[] } | null;
        if (disposed || !payload || !Array.isArray(payload.objectives)) return;
        objectivesByKey.set(
          keyOf(connId, commodoreId),
          payload.objectives.filter((obj) => obj && !obj.archived && !obj.removed),
        );
        emit();
      })
      .catch(() => undefined);
  };

  const applyObjectiveLocally = (connectionId: string, objective: Objective): void => {
    if (disposed || !objective?.id || !objective?.commodoreId) return;
    const key = keyOf(connectionId, objective.commodoreId);
    const current = objectivesByKey.get(key) ?? EMPTY_OBJECTIVES;
    if (objective.archived || objective.removed) {
      objectivesByKey.set(key, current.filter((item) => item.id !== objective.id));
    } else {
      const exists = current.some((item) => item.id === objective.id);
      objectivesByKey.set(
        key,
        exists
          ? current.map((item) => (item.id === objective.id ? objective : item))
          : [objective, ...current],
      );
    }
    emit();
  };

  const fetchFor = (store: ServerStore | null): void => {
    if (disposed || !store) return;
    const status = store.connection.status.get();
    if (status !== "open" && status !== "reconnecting") return;
    const connId = store.id;
    const gen = (generations.get(connId) ?? 0) + 1;
    generations.set(connId, gen);
    void fetchCommodores(undefined, store)
      .then((res) => {
        if (disposed || generations.get(connId) !== gen) return;
        const rows = Array.isArray(res?.commodores) ? res.commodores : [];
        byServer.set(connId, rows);
        emit();
        for (const row of rows) {
          fetchCommodoreState(store, row.commodoreId);
          fetchObjectivesFor(store, row.commodoreId);
        }
      })
      .catch(() => undefined);
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    hasListFor(connectionId) {
      return byServer.has(connectionId);
    },
    listFor(connectionId) {
      return byServer.get(connectionId) ?? EMPTY_ROSTER;
    },
    viewFor(connectionId, commodoreId) {
      return viewsByKey.get(keyOf(connectionId, commodoreId)) ?? null;
    },
    asksFor(connectionId, commodoreId) {
      const view = viewsByKey.get(keyOf(connectionId, commodoreId));
      const asks = view?.state.asks;
      if (!asks || asks.length === 0) return EMPTY_ASKS;
      return asks.filter((ask) => ask && !ask.settled);
    },
    hasObjectivesFor(connectionId, commodoreId) {
      return objectivesByKey.has(keyOf(connectionId, commodoreId));
    },
    objectivesFor(connectionId, commodoreId) {
      return objectivesByKey.get(keyOf(connectionId, commodoreId)) ?? EMPTY_OBJECTIVES;
    },
    fetchFor,
    fetchCommodoreState,
    fetchObjectivesFor,
    applyCommodoreEvent(store, payload) {
      if (disposed || !payload || typeof payload !== "object") return;
      const rec = payload as Record<string, unknown>;
      const commodoreId = typeof rec.commodoreId === "string" && rec.commodoreId.trim().length > 0
        ? rec.commodoreId.trim()
        : null;
      if (rec.op === "removed" && commodoreId) {
        viewsByKey.delete(keyOf(store.id, commodoreId));
        objectivesByKey.delete(keyOf(store.id, commodoreId));
        const current = byServer.get(store.id);
        if (current) {
          byServer.set(store.id, current.filter((row) => row.commodoreId !== commodoreId));
        }
        emit();
        return;
      }
      if (rec.view && typeof rec.view === "object" && "state" in rec.view && commodoreId) {
        viewsByKey.set(keyOf(store.id, commodoreId), rec.view as CommodoreStateView);
        emit();
        return;
      }
      if (commodoreId) {
        fetchCommodoreState(store, commodoreId);
      } else {
        fetchFor(store);
      }
    },
    applyObjectiveEvent(store, payload) {
      if (disposed || !payload || typeof payload !== "object") return;
      const rec = payload as Record<string, unknown>;
      const obj = (rec.objective && typeof rec.objective === "object" ? rec.objective : rec) as Partial<Objective>;
      if (typeof obj.id === "string" && typeof obj.commodoreId === "string") {
        applyObjectiveLocally(store.id, obj as Objective);
      }
    },
    removeAskLocally(connectionId, commodoreId, askId) {
      const key = keyOf(connectionId, commodoreId);
      const view = viewsByKey.get(key);
      if (!view?.state.asks) return;
      const nextAsks = view.state.asks.map((ask) =>
        ask.id === askId
          ? { ...ask, settled: { at: Date.now(), by: "human" as const, outcome: "answered" as const } }
          : ask,
      );
      viewsByKey.set(key, {
        ...view,
        state: { ...view.state, asks: nextAsks },
        asks: { ...view.asks, open: nextAsks.filter((a) => !a.settled).length },
      });
      emit();
    },
    applyObjectiveLocally,
    clearServer(connectionId) {
      byServer.delete(connectionId);
      generations.delete(connectionId);
      const prefix = `${connectionId}::`;
      for (const key of [...viewsByKey.keys()]) {
        if (key.startsWith(prefix)) viewsByKey.delete(key);
      }
      for (const key of [...objectivesByKey.keys()]) {
        if (key.startsWith(prefix)) objectivesByKey.delete(key);
      }
      emit();
    },
    dispose() {
      disposed = true;
      byServer.clear();
      viewsByKey.clear();
      objectivesByKey.clear();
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

function formatShortcuts(platform: CompanionChatPlatform = "unknown") {
  if (platform === "darwin") {
    return {
      queue: "⌥⇧A",
      submit: "⌘+Enter",
      search: "⌘F",
      jump: "⌘K",
    } as const;
  }
  return {
    queue: "Alt+Shift+A",
    submit: "Ctrl+Enter",
    search: "Ctrl+F",
    jump: "Ctrl+K",
  } as const;
}

function companionStrings(locale: CompanionChatLocale, platform: CompanionChatPlatform = "unknown") {
  const keys = formatShortcuts(platform);
  if (locale === "ko") {
    return {
      closeLabel: "대화 닫기",
      openConsoleLabel: "콘솔 열기",
      objectivesLabel: "목표",
      objectivesDrawerLabel: "목표 현황",
      objectivesBackLabel: "목록",
      objectivesBackToChatLabel: "사령관 대화로",
      objectivesCloseLabel: "목표 닫기",
      objectivesEmpty: "진행 중인 목표가 아직 없어요.",
      objectivesLoading: "목표를 불러오는 중…",
      objectivesNotFound: "목표를 찾을 수 없어요.",
      objectivesOpenInConsole: "콘솔에서 열기",
      objectivesCompletedHeading: "완료됨",
      objectivesShowMoreDone: (n: number) => `완료된 목표 ${n}건 더 보기`,
      objectivesSearchPlaceholder: "목표 검색…",
      objectivesSearchEmpty: "일치하는 목표가 없어요.",
      objectivesRenameTitle: "제목 수정",
      objectivesRenameSave: "저장",
      objectivesArchiveAction: "보관",
      objectivesLedgerAction: "원장",
      objectivesRestoreAction: "복원",
      objectivesFilterActive: "진행·완료",
      objectivesFilterArchived: "보관됨",
      objectivesArchivedEmpty: "보관된 목표가 없어요.",
      objectivesArchivedLoading: "보관 목록을 불러오는 중…",
      objectivesHandOffAction: "검토로 넘기기",
      objectivesMissionsHeading: "임무",
      objectivesCriteriaHeading: "달성 기준",
      objectivesProposalsHeading: "기준 제안",
      objectivesProposalNotePlaceholder: "제안 메모 추가…",
      objectivesProposalNoteSave: "메모 저장",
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
      objectivesPlanRequestAction: "계획 요청",
      objectivesPlanContextPlaceholder: "계획 수립 시 참고할 지시 (선택)…",
      objectivesPlanRequestSubmit: "계획 요청 보내기",
      objectivesExtendAction: "범위 넓히기 · 피드백",
      objectivesExtendPlaceholder: "수정 요청이나 추가 범위를 입력하세요…",
      objectivesExtendSubmit: "연장 요청",
      objectivesCancel: "취소",
      objectivesFollowupsHeading: "후속 후보",
      objectivesFollowupsSelected: (count: number) => `${count}건 선택됨 (완료 시 생성)`,
      objectivesFollowupAdopt: "채택",
      objectivesFollowupDiscard: "기각",
      objectivesRetroHeading: "회고",
      objectivesEvidenceBack: "목표로",
      objectivesEvidenceLabel: "증거",
      briefSectionTitle: "브리프 · 기준",
      briefNoteLabel: "목표 브리프",
      briefNotePlaceholder: "목표 배경과 요구사항을 입력하세요…",
      briefSave: "브리프 저장",
      criteriaAddPlaceholder: "새 달성 기준 추가…",
      criteriaAddBtn: "추가",
      criteriaEditBtn: "수정",
      criteriaSaveBtn: "저장",
      criteriaCancelBtn: "취소",
      criteriaRemoveBtn: "삭제",
      sharedSectionTitle: "공유 문서",
      sharedEmpty: "공유 문서가 아직 없어요.",
      sharedLoading: "문서를 불러오는 중…",
      sharedLoadError: "문서를 불러오지 못했어요.",
      sharedBackToGoal: "목표로",
      sharedBinaryNotice: "텍스트 또는 이미지 파일만 미리볼 수 있어요.",
      sharedCopyAll: "복사",
      sharedCopied: "복사됨",
      sharedLoadMore: "이어 읽기",
      approvalsHeading: (count: number) => `승인 대기 ${count}건`,
      approvalsExpand: "펼치기",
      approvalsCollapse: "접기",
      approvalsOpenQueue: "결재함",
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
      objectivesControlsHeading: "진행 제어",
      objectivesStopAction: "목표 중단",
      objectivesSteerPlaceholder: "지휘관에게 한 줄 조향 지시…",
      objectivesSteerSubmit: "조향 전송",
      objectivesConsultsHeading: "상담 대기",
      objectivesConsultPlaceholder: "상담 답변 입력…",
      objectivesConsultSubmit: "답변 보내기",
      objectivesMissionRunning: "진행 중",
      objectivesMissionReady: "준비됨",
      objectivesMissionWaiting: "대기",
      objectivesMissionDone: "완료",
      objectivesMissionNoRecords: "아직 완료 기록이 없어요.",
      objectivesNewAction: "+ 새 목표",
      objectivesNewHeading: "새 목표 만들기",
      objectivesNewTheaterLabel: "전구",
      objectivesNewTitlePlaceholder: "목표 제목을 입력하세요…",
      objectivesNewBriefPlaceholder: "간단한 브리프 (선택)…",
      objectivesNewSubmit: "생성 및 열기",
      objectivesNewNoTheater: "연결된 전구(Theater)가 없어요.",
      errorBannerTitle: "사령관 응답 오류",
      errorBannerRetrying: "응답 재시도 중",
      errorRetryAction: "지금 다시 시도",
      errorRetryNewSessionAction: "새 세션으로 다시 시도",
      errorSkipFailedAction: "실패한 메시지 건너뛰기",
      commodoreStopAction: "중단",
      switcherSearchPlaceholder: `사령관, 목표, 단체방 또는 서버 검색 (${keys.jump})…`,
      switcherSearchEmpty: "일치하는 항목이 없어요.",
      switcherObjectivesHeading: "목표",
      switcherTaskforcesHeading: "단체방",
      switcherFilterAll: "전체",
      switcherFilterApprovals: (n: number) => `승인 대기 ${n}`,
      switcherFilterAttention: "확인 필요",
      switcherFilterWorking: "작업 중",
      switcherPrevLabel: "이전 사령관",
      switcherNextLabel: "다음 사령관",
      profileButtonLabel: "사령관 프로필 및 관리",
      profileAliasLabel: "별칭",
      profileAliasSave: "이름 저장",
      searchPlaceholder: `대화 검색 (${keys.search})…`,
      searchPrevLabel: "이전 결과",
      searchNextLabel: "다음 결과",
      searchCloseLabel: "검색 닫기",
      searchNoMatches: "0/0",
      taskforceLabel: "단체방",
      taskforceNewLabel: "+ 새 단체방",
      taskforceCloseLabel: "단체방 닫기",
      taskforceBackLabel: "목록",
      taskforceEmpty: "참여 중인 단체방이 없어요.",
      taskforceMembersCount: (n: number) => `${n}명`,
      taskforceSpeaking: "발언 중…",
      switcherBadgeAsk: (n: number) => `? ${n}`,
      switcherBadgeObjective: (n: number) => `! ${n}`,
      switcherBadgeApproval: (n: number) => `승인 ${n}`,
      switcherBadgeError: "×",
      queueLabel: "결재함",
      queueShortcutHint: keys.queue,
      queueDrawerHeading: "통합 결재함",
      queueCloseLabel: "결재함 닫기",
      queuePrevLabel: "이전",
      queueNextLabel: "다음",
      queueKindApproval: "도구 승인",
      queueKindAsk: "질문 ?",
      queueKindObjective: "목표 검토",
      queueKindConsult: "목표 상담",
      queueKindError: "오류 ×",
      queueKindHold: (target: PersonHoldTarget) => (
        target === "criteria" ? "기준 보류" : target === "review" ? "검토 보류" : "후속 보류"
      ),
      queueKeyHint: `J/K 이동 · 1~9 선택 · ${keys.submit} 전송`,
      queueOpenCommodore: "사령관 채팅",
      queueOpenObjective: "목표 열기",
      queueAnswerSubmit: "답변 전송",
      queueAnswerPlaceholder: "직접 입력…",
      queueHandOff: "검토로 넘기기",
      queueDoneTitle: "모든 결재 항목을 처리했어요",
      queueDoneBody: "홈·Remote·WSL 서버에 남은 미결 질문·승인·목표 검토가 없습니다.",
      queueBackToChat: "채팅으로 돌아가기",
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
    objectivesBackToChatLabel: "Back to chat",
    objectivesCloseLabel: "Close goals",
    objectivesEmpty: "No objectives yet.",
    objectivesLoading: "Loading objective…",
    objectivesNotFound: "Objective not found.",
    objectivesOpenInConsole: "Open in Console",
    objectivesCompletedHeading: "Completed",
    objectivesShowMoreDone: (n: number) => `Show ${n} more completed`,
    objectivesSearchPlaceholder: "Search objectives…",
    objectivesSearchEmpty: "No matching objectives.",
    objectivesRenameTitle: "Rename title",
    objectivesRenameSave: "Save",
    objectivesArchiveAction: "Archive",
    objectivesLedgerAction: "Ledger",
    objectivesRestoreAction: "Restore",
    objectivesFilterActive: "Active & done",
    objectivesFilterArchived: "Archived",
    objectivesArchivedEmpty: "No archived objectives.",
    objectivesArchivedLoading: "Loading archived objectives…",
    objectivesHandOffAction: "Hand off",
    objectivesMissionsHeading: "Missions",
    objectivesCriteriaHeading: "Criteria",
    objectivesProposalsHeading: "Criteria proposals",
    objectivesProposalNotePlaceholder: "Add proposal note…",
    objectivesProposalNoteSave: "Save note",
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
    objectivesPlanRequestAction: "Request plan",
    objectivesPlanContextPlaceholder: "Optional guidance for planning…",
    objectivesPlanRequestSubmit: "Send plan request",
    objectivesExtendAction: "Extend / feedback",
    objectivesExtendPlaceholder: "Describe follow-up changes or feedback…",
    objectivesExtendSubmit: "Send extension",
    objectivesCancel: "Cancel",
    objectivesFollowupsHeading: "Follow-up candidates",
    objectivesFollowupsSelected: (count: number) => `${count} selected (created on complete)`,
    objectivesFollowupAdopt: "Adopt",
    objectivesFollowupDiscard: "Discard",
    objectivesRetroHeading: "Retrospective",
    objectivesEvidenceBack: "Back to goal",
    objectivesEvidenceLabel: "Evidence",
    briefSectionTitle: "Brief & criteria",
    briefNoteLabel: "Goal brief",
    briefNotePlaceholder: "Describe goal context and requirements…",
    briefSave: "Save brief",
    criteriaAddPlaceholder: "Add a success criterion…",
    criteriaAddBtn: "Add",
    criteriaEditBtn: "Edit",
    criteriaSaveBtn: "Save",
    criteriaCancelBtn: "Cancel",
    criteriaRemoveBtn: "Remove",
    sharedSectionTitle: "Shared files",
    sharedEmpty: "No shared files yet.",
    sharedLoading: "Loading file…",
    sharedLoadError: "Could not load shared file.",
    sharedBackToGoal: "Back to goal",
    sharedBinaryNotice: "Only text or image files can be previewed inline.",
    sharedCopyAll: "Copy",
    sharedCopied: "Copied",
    sharedLoadMore: "Load more",
    approvalsHeading: (count: number) => `${count} pending approval${count === 1 ? "" : "s"}`,
    approvalsExpand: "Expand",
    approvalsCollapse: "Collapse",
    approvalsOpenQueue: "Queue",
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
    objectivesControlsHeading: "Active controls",
    objectivesStopAction: "Stop goal",
    objectivesSteerPlaceholder: "Send a one-line steer to the Commander…",
    objectivesSteerSubmit: "Steer",
    objectivesConsultsHeading: "Pending consultations",
    objectivesConsultPlaceholder: "Write a reply…",
    objectivesConsultSubmit: "Send reply",
    objectivesMissionRunning: "Running",
    objectivesMissionReady: "Ready",
    objectivesMissionWaiting: "Waiting",
    objectivesMissionDone: "Done",
    objectivesMissionNoRecords: "No completion records yet.",
    objectivesNewAction: "+ New goal",
    objectivesNewHeading: "Create new goal",
    objectivesNewTheaterLabel: "Theater",
    objectivesNewTitlePlaceholder: "Goal title…",
    objectivesNewBriefPlaceholder: "Short brief (optional)…",
    objectivesNewSubmit: "Create & open",
    objectivesNewNoTheater: "No available Theater for this Commodore.",
    errorBannerTitle: "Commodore error",
    errorBannerRetrying: "Retrying turn",
    errorRetryAction: "Retry now",
    errorRetryNewSessionAction: "Retry new session",
    errorSkipFailedAction: "Skip failed message",
    commodoreStopAction: "Stop",
    switcherSearchPlaceholder: `Filter by Commodore, goal, room, or server (${keys.jump})…`,
    switcherSearchEmpty: "No matching items.",
    switcherObjectivesHeading: "Objectives",
    switcherTaskforcesHeading: "Taskforces",
    switcherFilterAll: "All",
    switcherFilterApprovals: (n: number) => `Approvals ${n}`,
    switcherFilterAttention: "Needs input",
    switcherFilterWorking: "Working",
    switcherPrevLabel: "Previous Commodore",
    switcherNextLabel: "Next Commodore",
    profileButtonLabel: "Commodore profile & actions",
    profileAliasLabel: "Alias",
    profileAliasSave: "Save name",
    searchPlaceholder: `Search conversation (${keys.search})…`,
    searchPrevLabel: "Previous match",
    searchNextLabel: "Next match",
    searchCloseLabel: "Close search",
    searchNoMatches: "0/0",
    taskforceLabel: "Rooms",
    taskforceNewLabel: "+ New room",
    taskforceCloseLabel: "Close rooms",
    taskforceBackLabel: "List",
    taskforceEmpty: "No taskforce rooms yet.",
    taskforceMembersCount: (n: number) => `${n} members`,
    taskforceSpeaking: "Speaking…",
    switcherBadgeAsk: (n: number) => `? ${n}`,
    switcherBadgeObjective: (n: number) => `! ${n}`,
    switcherBadgeApproval: (n: number) => `Apr ${n}`,
    switcherBadgeError: "×",
    queueLabel: "Queue",
    queueShortcutHint: keys.queue,
    queueDrawerHeading: "Attention Queue",
    queueCloseLabel: "Close queue",
    queuePrevLabel: "Prev",
    queueNextLabel: "Next",
    queueKindApproval: "Approval",
    queueKindAsk: "Question ?",
    queueKindObjective: "Goal review",
    queueKindConsult: "Consultation",
    queueKindError: "Error ×",
    queueKindHold: (target: PersonHoldTarget) => (
      target === "criteria" ? "Criteria hold" : target === "review" ? "Review hold" : "Follow-up hold"
    ),
    queueKeyHint: `J/K nav · 1-9 pick · ${keys.submit} submit`,
    queueOpenCommodore: "Open chat",
    queueOpenObjective: "Open goal",
    queueAnswerSubmit: "Send answer",
    queueAnswerPlaceholder: "Write an answer…",
    queueHandOff: "Hand off",
    queueDoneTitle: "All caught up",
    queueDoneBody: "No pending questions, approvals, or goal reviews across Home, Remote, or WSL servers.",
    queueBackToChat: "Back to chat",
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
  readonly askCount: number;
  readonly approvalCount: number;
  readonly objectiveAttentionCount: number;
  readonly hasError: boolean;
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
    const offActive = runtime.servers.activeId.subscribe(bump);
    return () => {
      offList();
      offState();
      offBoard();
      offApprovals();
      offRoster();
      offServers();
      offActive();
    };
  }, [approvalStore, rosterStore, runtime.servers.all, runtime.servers.activeId]);
  return useSyncExternalStore(subscribe, () => revRef.current, () => revRef.current);
}

function readServerCommodoreList(
  store: ServerStore,
  isActiveServer: boolean,
  rosterStore: CompanionMultiServerRosterStore,
): readonly ConsoleCommodoreSummary[] {
  const liveList = readCommodoreList(store);
  const bgList = rosterStore.listFor(store.id);
  if (isActiveServer) {
    return liveList.length > 0 ? liveList : bgList;
  }
  return rosterStore.hasListFor(store.id) ? bgList : liveList;
}

function readServerCommodoreSnapshot(
  store: ServerStore,
  commodoreId: string,
  isActiveServer: boolean,
  rosterStore: CompanionMultiServerRosterStore,
): {
  readonly view: CommodoreStateView | null;
  readonly asks: readonly CommodoreAsk[];
  readonly objectives: readonly Objective[];
} {
  const liveView = readCommodore(commodoreId, store).view;
  const bgView = rosterStore.viewFor(store.id, commodoreId);
  const view = isActiveServer ? (liveView ?? bgView) : (bgView ?? liveView);
  const asks = isActiveServer
    ? (liveView ? openAsks(commodoreId, store) : rosterStore.asksFor(store.id, commodoreId))
    : (bgView
      ? rosterStore.asksFor(store.id, commodoreId)
      : (liveView ? openAsks(commodoreId, store) : EMPTY_ASKS));
  const liveBoard = readBoard(commodoreId, store);
  const objectives = isActiveServer
    ? ((liveBoard.loaded || liveBoard.objectives.length > 0)
      ? liveBoard.objectives
      : rosterStore.objectivesFor(store.id, commodoreId))
    : (rosterStore.hasObjectivesFor(store.id, commodoreId)
      ? rosterStore.objectivesFor(store.id, commodoreId)
      : liveBoard.objectives);
  return { view, asks, objectives };
}

function buildSwitcherItems(
  servers: readonly ServerStore[],
  activeServerId: string | null,
  connectionMetaById: Readonly<Record<string, CompanionConnectionMeta>>,
  approvalStore: CompanionApprovalStore,
  rosterStore: CompanionMultiServerRosterStore,
  locale: CompanionChatLocale,
): readonly SwitcherCommodoreItem[] {
  const t = getCommodoreT(locale);
  const items: SwitcherCommodoreItem[] = [];
  for (const store of servers) {
    const isActiveServer = activeServerId !== null && store.id === activeServerId;
    const meta = resolveConnectionMeta(store, connectionMetaById);
    const list = readServerCommodoreList(store, isActiveServer, rosterStore);
    const serverApprovals = approvalStore.itemsFor(store.id);
    for (const row of list) {
      const { view, asks, objectives: boardObjectives } = readServerCommodoreSnapshot(
        store,
        row.commodoreId,
        isActiveServer,
        rosterStore,
      );
      const run = view?.run ?? row.run;
      const openAsksCount = asks.length;
      const objectiveSignal = deriveObjectiveSignal(boardObjectives);
      const objectiveIds = new Set(boardObjectives.map((obj) => obj.id));
      const approvalCount = serverApprovals.filter(
        (approval) => itemMatchesCommodore(approval, row.commodoreId, objectiveIds),
      ).length;
      const hasApprovalAttention = approvalCount > 0;
      const objectiveAttentionCount = boardObjectives.filter((obj) => {
        if (obj.removed || obj.archived || obj.done) return false;
        const hasProposals = Array.isArray(obj.criteriaProposals) && obj.criteriaProposals.length > 0;
        const hasConsults = Array.isArray(obj.consultations) && obj.consultations.some((c) => !c.reply);
        const hasHold = Array.isArray(obj.personHolds)
          && PERSON_HOLD_TARGETS.some((target) => livePersonHold(obj, target) !== null);
        return hasProposals || obj.awaitingReview || obj.awaitingHandoff || hasHold || hasConsults;
      }).length;
      const resolved = resolveCommodoreStatus({
        run,
        openAsksCount,
        hasActiveObjective: objectiveSignal.hasActiveObjective,
        hasObjectiveAttention: objectiveSignal.hasObjectiveAttention || objectiveAttentionCount > 0,
        objectiveWorkStep: objectiveSignal.objectiveWorkStep,
      });
      const hasError = resolved.isError;
      let statusText = formatCommodoreStatusLabel(resolved, locale);
      let statusTone: "idle" | "live" | "warn" | "error" = "idle";
      if (hasApprovalAttention && resolved.kind !== "decision") {
        statusText = companionStrings(locale).approvalsHeading(approvalCount);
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
        needsAttention: resolved.needsAttention || hasApprovalAttention || objectiveAttentionCount > 0,
        askCount: openAsksCount,
        approvalCount,
        objectiveAttentionCount,
        hasError,
      });
    }
  }
  const attention: SwitcherCommodoreItem[] = [];
  const normal: SwitcherCommodoreItem[] = [];
  for (const item of items) {
    if (item.needsAttention) attention.push(item);
    else normal.push(item);
  }
  return [...attention, ...normal];
}

type SwitcherFilterMode = "all" | "approvals" | "attention" | "working";

function CompanionProfilePopover({
  commodoreId,
  title,
  view,
  locale,
  open,
  onClose,
}: {
  readonly commodoreId: string;
  readonly title: string;
  readonly view: CommodoreStateView | null;
  readonly locale: CompanionChatLocale;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const t = getCommodoreT(locale);
  const strings = companionStrings(locale);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [aliasDraft, setAliasDraft] = useState(title);
  const [savingAlias, setSavingAlias] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    setAliasDraft(view?.state.alias?.trim() || title);
    setFailure(null);
  }, [commodoreId, view?.state.alias, title, open]);

  useEffect(() => {
    if (!open || typeof document === "undefined" || typeof window === "undefined") return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && popoverRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest("[data-companion-profile-trigger]")) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={popoverRef}
      className="companion-profile-popover"
      role="dialog"
      aria-label={strings.profileButtonLabel}
      data-companion-profile-popover="true"
      data-modal-open="true"
    >
      <form
        className="companion-profile-alias-form"
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = aliasDraft.trim();
          if (!trimmed || savingAlias) return;
          setSavingAlias(true);
          setFailure(null);
          void renameCommodore(commodoreId, trimmed)
            .catch((err) => setFailure(actionFailureWord(t, err)))
            .finally(() => setSavingAlias(false));
        }}
      >
        <input
          type="text"
          className="companion-inline-input"
          data-companion-profile-alias-input="true"
          aria-label={strings.profileAliasLabel}
          value={aliasDraft}
          disabled={savingAlias}
          onChange={(event) => setAliasDraft(event.target.value)}
        />
        <button
          type="submit"
          className="companion-objective-btn is-primary"
          data-companion-profile-alias-save="true"
          disabled={savingAlias || !aliasDraft.trim() || aliasDraft.trim() === (view?.state.alias?.trim() || title)}
        >
          {strings.profileAliasSave}
        </button>
      </form>
      {failure ? <p className="companion-objective-error" role="alert">{failure}</p> : null}
      {view ? (
        <div className="companion-profile-desc-wrap">
          <CommodoreDescription
            key={commodoreId}
            t={t}
            commodoreId={commodoreId}
            description={view.state.description}
            onFail={(err) => setFailure(actionFailureWord(t, err))}
            onClear={() => setFailure(null)}
          />
        </div>
      ) : null}
      <CommodoreProfileFooter commodoreId={commodoreId} language={locale} onClose={onClose} />
      <div className="companion-profile-clear-row">
        <CommodoreClearButton
          t={t}
          theaterId={commodoreId}
          variant="caption"
          onFail={(err) => setFailure(actionFailureWord(t, err))}
          onClear={() => setFailure(null)}
        />
      </div>
    </div>
  );
}

function CompanionInlineSearchBar({
  open,
  locale,
  platform,
  scopeRef,
  onClose,
}: {
  readonly open: boolean;
  readonly locale: CompanionChatLocale;
  readonly platform: CompanionChatPlatform;
  readonly scopeRef: { readonly current: HTMLElement | null };
  readonly onClose: () => void;
}) {
  const strings = companionStrings(locale, platform);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [matchCount, setMatchCount] = useState(0);
  const [currentIdx, setCurrentIdx] = useState(0);
  const matchesRef = useRef<HTMLElement[]>([]);

  const clearHighlights = useCallback(() => {
    for (const el of matchesRef.current) {
      el.removeAttribute("data-companion-search-hit");
    }
    matchesRef.current = [];
  }, []);

  const applySearch = useCallback((raw: string, nextIndex = 0) => {
    clearHighlights();
    const q = raw.trim().toLowerCase();
    const root = scopeRef.current;
    if (!q || !root) {
      setMatchCount(0);
      setCurrentIdx(0);
      return;
    }
    const candidates = root.querySelectorAll<HTMLElement>(
      '[role="log"] [data-entry-id], [role="log"] .group-msg, [role="log"] .group-note, [role="log"] .group-delegation, [role="log"] .agent-chat-turn, [role="log"] article',
    );
    const hits: HTMLElement[] = [];
    for (const el of candidates) {
      if (el.textContent?.toLowerCase().includes(q)) {
        hits.push(el);
      }
    }
    matchesRef.current = hits;
    setMatchCount(hits.length);
    if (hits.length === 0) {
      setCurrentIdx(0);
      return;
    }
    const clamped = ((nextIndex % hits.length) + hits.length) % hits.length;
    setCurrentIdx(clamped);
    for (let i = 0; i < hits.length; i += 1) {
      hits[i]!.setAttribute("data-companion-search-hit", i === clamped ? "current" : "match");
    }
    if (typeof hits[clamped]?.scrollIntoView === "function") {
      hits[clamped]!.scrollIntoView({ block: "nearest" });
    }
  }, [clearHighlights, scopeRef]);

  useEffect(() => {
    if (!open) {
      clearHighlights();
      setQuery("");
      setMatchCount(0);
      setCurrentIdx(0);
      return;
    }
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, [open, clearHighlights]);

  useEffect(() => () => clearHighlights(), [clearHighlights]);

  const jump = useCallback((delta: number) => {
    if (matchesRef.current.length === 0) return;
    applySearch(query, currentIdx + delta);
  }, [applySearch, query, currentIdx]);

  if (!open) return null;

  return (
    <div
      className="companion-search-bar"
      role="search"
      data-companion-search-bar="true"
      data-modal-open="true"
    >
      <input
        ref={inputRef}
        type="search"
        className="companion-search-input"
        data-companion-search-input="true"
        value={query}
        placeholder={strings.searchPlaceholder}
        aria-label={strings.searchPlaceholder}
        onChange={(event) => {
          const next = event.target.value;
          setQuery(next);
          applySearch(next, 0);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
            return;
          }
          if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            jump(event.shiftKey ? -1 : 1);
          }
        }}
      />
      <span className="companion-search-count" data-companion-search-count="true">
        {matchCount > 0 ? `${currentIdx + 1}/${matchCount}` : strings.searchNoMatches}
      </span>
      <button
        type="button"
        className="companion-search-btn"
        data-companion-search-prev="true"
        aria-label={strings.searchPrevLabel}
        disabled={matchCount === 0}
        onClick={() => jump(-1)}
      >
        ↑
      </button>
      <button
        type="button"
        className="companion-search-btn"
        data-companion-search-next="true"
        aria-label={strings.searchNextLabel}
        disabled={matchCount === 0}
        onClick={() => jump(1)}
      >
        ↓
      </button>
      <button
        type="button"
        className="companion-search-btn"
        data-companion-search-close="true"
        aria-label={strings.searchCloseLabel}
        onClick={onClose}
      >
        ×
      </button>
    </div>
  );
}

interface SwitcherObjectiveItem {
  readonly key: string;
  readonly connectionId: string;
  readonly connectionKind: CompanionConnectionKind;
  readonly connectionLabel: string;
  readonly commodoreId: string;
  readonly commodoreLabel: string;
  readonly objective: Objective;
  readonly mark: "awaiting" | "running" | "idle";
  readonly tone: ReturnType<typeof compactObjectiveTone>;
  readonly needsAttention: boolean;
  readonly isWorking: boolean;
  readonly priority: number;
  readonly progress: { readonly done: number; readonly total: number } | null;
}

function buildSwitcherObjectives(
  servers: readonly ServerStore[],
  activeServerId: string | null,
  connectionMetaById: Readonly<Record<string, CompanionConnectionMeta>>,
  rosterStore: CompanionMultiServerRosterStore,
  locale: CompanionChatLocale,
): readonly SwitcherObjectiveItem[] {
  const strings = companionStrings(locale);
  const out: SwitcherObjectiveItem[] = [];
  const seen = new Set<string>();
  for (const store of servers) {
    const isActiveServer = activeServerId !== null && store.id === activeServerId;
    const meta = resolveConnectionMeta(store, connectionMetaById);
    const list = readServerCommodoreList(store, isActiveServer, rosterStore);
    for (const row of list) {
      const snapshot = readServerCommodoreSnapshot(store, row.commodoreId, isActiveServer, rosterStore);
      const commodoreLabel = snapshot.view?.state.alias?.trim() || row.alias?.trim() || row.label?.trim() || row.commodoreId;
      for (const obj of snapshot.objectives) {
        if (!obj || obj.removed || obj.archived || obj.done) continue;
        const key = `${store.id}::${obj.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const signal = deriveObjectiveSignal([obj]);
        const needsAttention = signal.hasObjectiveAttention;
        const isWorking = signal.hasActiveObjective;
        const badge = objectiveBadgeMeta(obj, strings);
        const mark: "awaiting" | "running" | "idle" = needsAttention ? "awaiting" : isWorking ? "running" : "idle";
        const rowGlyph = obj.awaitingReview || obj.awaitingHandoff ? "review" : mark;
        const tone = compactObjectiveTone(
          needsAttention ? { personTurnAt: obj.boardUpdatedAt ?? obj.createdAt } : null,
          rowGlyph,
        );
        const missions = Array.isArray(obj.missions) ? obj.missions : [];
        const progress = missions.length > 0
          ? { done: missions.filter((m) => m.done).length, total: missions.length }
          : null;
        out.push({
          key,
          connectionId: store.id,
          connectionKind: meta.kind,
          connectionLabel: meta.label,
          commodoreId: row.commodoreId,
          commodoreLabel,
          objective: obj,
          mark,
          tone,
          needsAttention,
          isWorking,
          priority: badge.priority,
          progress,
        });
      }
    }
  }
  out.sort((a, b) => (
    a.priority - b.priority
    || (b.objective.boardUpdatedAt ?? b.objective.createdAt) - (a.objective.boardUpdatedAt ?? a.objective.createdAt)
  ));
  return out;
}

function CompanionCommodoreSwitcher({
  connectionId,
  connectionMeta,
  connectionMetaById,
  approvalStore,
  rosterStore,
  commodoreId,
  title,
  view,
  mongleState,
  statusText,
  statusTone,
  locale,
  platform,
  chatOpen,
  onSelectCommodore,
  onOpenObjective,
  onSelectTaskforce,
}: {
  readonly connectionId: string;
  readonly connectionMeta: CompanionConnectionMeta;
  readonly connectionMetaById: Readonly<Record<string, CompanionConnectionMeta>>;
  readonly approvalStore: CompanionApprovalStore;
  readonly rosterStore: CompanionMultiServerRosterStore;
  readonly commodoreId: string;
  readonly title: string;
  readonly view: CommodoreStateView | null;
  readonly mongleState: ReturnType<typeof resolveCommodoreStatus>["mongleState"];
  readonly statusText: string;
  readonly statusTone: "idle" | "live" | "warn" | "error";
  readonly locale: CompanionChatLocale;
  readonly platform: CompanionChatPlatform;
  readonly chatOpen: boolean;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null, connectionId: string) => void;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string, connectionId: string) => void;
  readonly onSelectTaskforce: (taskforceId: string) => void;
}) {
  const runtime = useScreenRuntime();
  useSwitcherRosterRevision(approvalStore, rosterStore);
  const taskforces = useTaskforces();
  const t = useT();
  const strings = companionStrings(locale, platform);
  const [open, setOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<SwitcherFilterMode>("all");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const servers = runtime.servers.all.get();
  const activeServerId = runtime.serverAccess?.active()?.id ?? runtime.servers.activeId.get();
  const items = buildSwitcherItems(servers, activeServerId, connectionMetaById, approvalStore, rosterStore, locale);
  const objectives = buildSwitcherObjectives(servers, activeServerId, connectionMetaById, rosterStore, locale);
  const totalApprovalCount = useMemo(
    () => items.reduce((sum, item) => sum + item.approvalCount, 0),
    [items],
  );
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      if (filterMode === "approvals" && item.approvalCount <= 0) return false;
      if (filterMode === "attention" && !item.needsAttention) return false;
      if (filterMode === "working" && item.statusTone !== "live") return false;
      if (!normalizedQuery) return true;
      return (
        item.label.toLowerCase().includes(normalizedQuery)
        || item.connectionLabel.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [items, filterMode, normalizedQuery]);
  const filteredObjectives = useMemo(() => {
    if (filterMode === "approvals") return [];
    return objectives.filter((entry) => {
      if (filterMode === "attention" && !entry.needsAttention) return false;
      if (filterMode === "working" && !entry.isWorking) return false;
      if (!normalizedQuery) return entry.needsAttention || entry.isWorking;
      return (
        entry.objective.title.toLowerCase().includes(normalizedQuery)
        || entry.commodoreLabel.toLowerCase().includes(normalizedQuery)
        || entry.connectionLabel.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [objectives, filterMode, normalizedQuery]);
  const filteredTaskforces = useMemo(() => {
    if (filterMode === "approvals") return [];
    return taskforces.filter((tf) => {
      if (filterMode === "working" && tf.judging.length === 0) return false;
      if (filterMode === "attention" && tf.judging.length === 0) return false;
      if (!normalizedQuery) return true;
      return (
        tf.name.toLowerCase().includes(normalizedQuery)
        || tf.topic.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [taskforces, filterMode, normalizedQuery]);
  const totalSelectableCount = filteredItems.length + filteredObjectives.length + filteredTaskforces.length;
  const canSwitch = items.length > 1 || objectives.length > 0 || taskforces.length > 0;
  const currentKey = `${connectionId}::${commodoreId}`;
  const currentPosition = items.findIndex((item) => item.key === currentKey);
  const otherAttentionCount = items.filter(
    (item) => item.key !== currentKey && item.needsAttention,
  ).length;
  const headerBadge = formatConnectionBadge(connectionMeta, strings);

  useEffect(() => {
    setOpen(false);
    setProfileOpen(false);
    setSearchQuery("");
    setFilterMode("all");
  }, [commodoreId, connectionId]);

  const stepCommodore = useCallback((delta: number) => {
    if (items.length <= 1) return;
    const base = currentPosition >= 0 ? currentPosition : 0;
    const next = items[(base + delta + items.length) % items.length];
    if (next && next.key !== currentKey) {
      onSelectCommodore(next.commodoreId, next.label, next.connectionId);
    }
  }, [items, currentPosition, currentKey, onSelectCommodore]);

  const openMenu = useCallback(() => {
    setProfileOpen(false);
    setSearchQuery("");
    setFilterMode("all");
    const currentIdx = items.findIndex((item) => item.key === currentKey);
    setHighlightedIndex(currentIdx >= 0 ? currentIdx : 0);
    const activeSrv = runtime.serverAccess?.active();
    if (activeSrv) {
      void refreshTaskforces(activeSrv).catch(() => undefined);
    }
    setOpen(true);
  }, [items, currentKey, runtime]);

  useEffect(() => {
    if (!chatOpen || !canSwitch || typeof window === "undefined") return undefined;
    const onShortcut = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        event.stopPropagation();
        setOpen((prev) => {
          if (prev) {
            setSearchQuery("");
            triggerRef.current?.focus();
            return false;
          }
          setProfileOpen(false);
          setSearchQuery("");
          setFilterMode("all");
          const idx = items.findIndex((item) => item.key === currentKey);
          setHighlightedIndex(idx >= 0 ? idx : 0);
          const activeSrv = runtime.serverAccess?.active();
          if (activeSrv) {
            void refreshTaskforces(activeSrv).catch(() => undefined);
          }
          return true;
        });
      }
    };
    window.addEventListener("keydown", onShortcut, true);
    return () => window.removeEventListener("keydown", onShortcut, true);
  }, [chatOpen, canSwitch, items, currentKey, runtime]);

  useEffect(() => {
    if (!chatOpen) {
      setOpen(false);
      setProfileOpen(false);
      setContextFlyout(null);
    }
  }, [chatOpen]);

  useEffect(() => {
    if (!open) return;
    setHighlightedIndex((prev) => {
      if (totalSelectableCount === 0) return 0;
      return Math.max(0, Math.min(prev, totalSelectableCount - 1));
    });
  }, [open, totalSelectableCount]);

  useEffect(() => {
    if (!open) return;
    if (searchInputRef.current) {
      searchInputRef.current.focus({ preventScroll: true });
    }
  }, [open]);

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
        setSearchQuery("");
        triggerRef.current?.focus();
        return;
      }
      if (totalSelectableCount === 0) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        setHighlightedIndex((prev) => (prev + 1) % totalSelectableCount);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        setHighlightedIndex((prev) => (prev - 1 + totalSelectableCount) % totalSelectableCount);
        return;
      }
      if (event.key === "Home" && document.activeElement !== searchInputRef.current) {
        event.preventDefault();
        event.stopPropagation();
        setHighlightedIndex(0);
        return;
      }
      if (event.key === "End" && document.activeElement !== searchInputRef.current) {
        event.preventDefault();
        event.stopPropagation();
        setHighlightedIndex(totalSelectableCount - 1);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        setSearchQuery("");
        if (highlightedIndex < filteredItems.length) {
          const chosen = filteredItems[highlightedIndex] ?? filteredItems[0];
          if (chosen && chosen.key !== currentKey) {
            onSelectCommodore(chosen.commodoreId, chosen.label, chosen.connectionId);
          }
        } else if (highlightedIndex < filteredItems.length + filteredObjectives.length) {
          const objIdx = highlightedIndex - filteredItems.length;
          const chosenObj = filteredObjectives[objIdx] ?? filteredObjectives[0];
          if (chosenObj) {
            onOpenObjective(chosenObj.commodoreId, chosenObj.objective.id, chosenObj.connectionId);
          }
        } else {
          const tfIdx = highlightedIndex - filteredItems.length - filteredObjectives.length;
          const chosenTf = filteredTaskforces[tfIdx] ?? filteredTaskforces[0];
          if (chosenTf) {
            onSelectTaskforce(chosenTf.id);
          }
        }
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, filteredItems, filteredObjectives, filteredTaskforces, totalSelectableCount, highlightedIndex, currentKey, onSelectCommodore, onOpenObjective, onSelectTaskforce]);

  return (
    <div ref={rootRef} className="companion-chat-identity companion-chat-switcher">
      <button
        type="button"
        className={`companion-profile-avatar-btn${profileOpen ? " is-active" : ""}`}
        data-companion-profile-trigger="true"
        aria-haspopup="dialog"
        aria-expanded={profileOpen}
        aria-label={strings.profileButtonLabel}
        title={strings.profileButtonLabel}
        onClick={() => {
          setOpen(false);
          setContextFlyout(null);
          setProfileOpen((prev) => !prev);
        }}
      >
        <CommodoreAvatar
          commodoreId={commodoreId}
          state={mongleState}
          size={24}
          label={title}
          decorative
          figure
        />
      </button>
      {canSwitch ? (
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
      ) : (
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
      )}
      {items.length > 1 ? (
        <div className="companion-switcher-step-strip" data-companion-switcher-strip="true">
          <button
            type="button"
            className="companion-switcher-step-btn"
            data-companion-switcher-prev="true"
            aria-label={strings.switcherPrevLabel}
            onClick={() => stepCommodore(-1)}
          >
            ‹
          </button>
          <span className="companion-switcher-step-pos" data-companion-switcher-pos="true">
            {currentPosition >= 0 ? currentPosition + 1 : 1}/{items.length}
          </span>
          <button
            type="button"
            className="companion-switcher-step-btn"
            data-companion-switcher-next="true"
            aria-label={strings.switcherNextLabel}
            onClick={() => stepCommodore(1)}
          >
            ›
          </button>
        </div>
      ) : null}
      <CompanionProfilePopover
        commodoreId={commodoreId}
        title={title}
        view={view}
        locale={locale}
        open={profileOpen}
        onClose={() => setProfileOpen(false)}
      />
      {open ? (
        <div
          className="companion-chat-switcher-menu"
          role="listbox"
          aria-label={strings.switchCommodoreLabel}
          data-companion-switcher-menu="true"
          data-modal-open="true"
        >
          <div className="companion-chat-switcher-search-wrap">
            <input
              ref={searchInputRef}
              type="search"
              className="companion-chat-switcher-search"
              data-companion-switcher-search="true"
              value={searchQuery}
              placeholder={strings.switcherSearchPlaceholder}
              aria-label={strings.switcherSearchPlaceholder}
              onChange={(event) => {
                setSearchQuery(event.target.value);
                setHighlightedIndex(0);
              }}
            />
            <div className="companion-switcher-filters" role="group" data-companion-switcher-filters="true">
              <button
                type="button"
                className={`companion-switcher-filter-chip${filterMode === "all" ? " is-active" : ""}`}
                data-companion-switcher-filter="all"
                aria-pressed={filterMode === "all"}
                onClick={() => { setFilterMode("all"); setHighlightedIndex(0); }}
              >
                {strings.switcherFilterAll}
              </button>
              {totalApprovalCount > 0 ? (
                <button
                  type="button"
                  className={`companion-switcher-filter-chip${filterMode === "approvals" ? " is-active" : ""}`}
                  data-companion-switcher-filter="approvals"
                  aria-pressed={filterMode === "approvals"}
                  onClick={() => { setFilterMode("approvals"); setHighlightedIndex(0); }}
                >
                  {strings.switcherFilterApprovals(totalApprovalCount)}
                </button>
              ) : null}
              <button
                type="button"
                className={`companion-switcher-filter-chip${filterMode === "attention" ? " is-active" : ""}`}
                data-companion-switcher-filter="attention"
                aria-pressed={filterMode === "attention"}
                onClick={() => { setFilterMode("attention"); setHighlightedIndex(0); }}
              >
                {strings.switcherFilterAttention}
              </button>
              <button
                type="button"
                className={`companion-switcher-filter-chip${filterMode === "working" ? " is-active" : ""}`}
                data-companion-switcher-filter="working"
                aria-pressed={filterMode === "working"}
                onClick={() => { setFilterMode("working"); setHighlightedIndex(0); }}
              >
                {strings.switcherFilterWorking}
              </button>
            </div>
          </div>
          <div className="companion-chat-switcher-list">
            {filteredItems.length === 0 && filteredObjectives.length === 0 && filteredTaskforces.length === 0 ? (
              <p className="companion-chat-switcher-empty">{strings.switcherSearchEmpty}</p>
            ) : filteredItems.map((item, idx) => {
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
                    setSearchQuery("");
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
                      <span className="companion-chat-switcher-item-name" title={item.label}>{item.label}</span>
                      {itemBadge ? (
                        <span
                          className="companion-chat-server-badge"
                          data-companion-server-badge="switcher"
                          data-connection-kind={item.connectionKind}
                          title={item.connectionLabel}
                        >
                          {itemBadge}
                        </span>
                      ) : null}
                    </span>
                    <span className="companion-chat-switcher-item-status" data-tone={item.statusTone}>
                      {item.statusText}
                    </span>
                  </span>
                  <span className="companion-chat-switcher-badges">
                    {item.askCount > 0 ? (
                      <span
                        className="companion-chat-switcher-badge"
                        data-tone="warn"
                        data-badge-kind="ask"
                        title={strings.queueKindAsk}
                      >
                        {strings.switcherBadgeAsk(item.askCount)}
                      </span>
                    ) : null}
                    {item.approvalCount > 0 ? (
                      <span
                        className="companion-chat-switcher-badge"
                        data-tone="warn"
                        data-badge-kind="approval"
                        title={strings.queueKindApproval}
                      >
                        {strings.switcherBadgeApproval(item.approvalCount)}
                      </span>
                    ) : null}
                    {item.objectiveAttentionCount > 0 ? (
                      <span
                        className="companion-chat-switcher-badge"
                        data-tone="warn"
                        data-badge-kind="objective"
                        title={strings.queueKindObjective}
                      >
                        {strings.switcherBadgeObjective(item.objectiveAttentionCount)}
                      </span>
                    ) : null}
                    {item.hasError ? (
                      <span
                        className="companion-chat-switcher-badge"
                        data-tone="error"
                        data-badge-kind="error"
                        title={strings.errorBannerTitle}
                      >
                        {strings.switcherBadgeError}
                      </span>
                    ) : null}
                  </span>
                </button>
              );
            })}
            {filteredObjectives.length > 0 ? (
              <div className="companion-switcher-objectives-section" data-companion-switcher-objectives="true">
                <p className="companion-switcher-section-label">{strings.switcherObjectivesHeading}</p>
                {filteredObjectives.map((entry, objIdx) => {
                  const combinedIdx = filteredItems.length + objIdx;
                  const isHighlighted = combinedIdx === highlightedIndex;
                  const chipLabel = t(COMPACT_STATUS_CHIP_KEY[entry.tone]);
                  const objServerBadge = formatConnectionBadge(
                    { kind: entry.connectionKind, label: entry.connectionLabel },
                    strings,
                  );
                  return (
                    <button
                      key={entry.key}
                      type="button"
                      role="option"
                      aria-selected={false}
                      className={`companion-chat-switcher-item companion-switcher-objective-item${isHighlighted ? " is-highlighted" : ""}${entry.needsAttention ? " is-attention" : ""}`}
                      data-companion-switcher-objective={entry.objective.id}
                      data-connection-id={entry.connectionId}
                      onMouseEnter={() => setHighlightedIndex(combinedIdx)}
                      onClick={() => {
                        setOpen(false);
                        setSearchQuery("");
                        onOpenObjective(entry.commodoreId, entry.objective.id, entry.connectionId);
                      }}
                    >
                      <span className="companion-switcher-objective-mark" aria-hidden="true">
                        <ObjectiveNameMark
                          objectiveRecord={{ id: entry.objective.id }}
                          status={entry.mark}
                          size={20}
                          decorative
                        />
                      </span>
                      <span className="companion-chat-switcher-item-text">
                        <span className="companion-switcher-objective-title-row">
                          <CompactObjectiveStatusChip tone={entry.tone} label={chipLabel} />
                          <span className="companion-chat-switcher-item-name" title={entry.objective.title}>
                            {entry.objective.title}
                          </span>
                        </span>
                        <span className="companion-chat-switcher-item-status">
                          {entry.commodoreLabel}
                          {objServerBadge ? ` · ${objServerBadge}` : ""}
                        </span>
                      </span>
                      {entry.progress ? (
                        <span className="side-bar-cluster-row-progress-static companion-switcher-objective-progress" aria-hidden="true">
                          <ClusterRowProgressRing progress={entry.progress} />
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
            {filteredTaskforces.length > 0 ? (
              <div className="companion-switcher-taskforce-section" data-companion-switcher-taskforces="true">
                <p className="companion-switcher-section-label">{strings.switcherTaskforcesHeading}</p>
                {filteredTaskforces.map((tf, tfIdx) => {
                  const combinedIdx = filteredItems.length + filteredObjectives.length + tfIdx;
                  const isHighlighted = combinedIdx === highlightedIndex;
                  return (
                    <button
                      key={tf.id}
                      type="button"
                      role="option"
                      aria-selected={false}
                      className={`companion-chat-switcher-item${isHighlighted ? " is-highlighted" : ""}`}
                      data-companion-switcher-taskforce={tf.id}
                      onMouseEnter={() => setHighlightedIndex(combinedIdx)}
                      onClick={() => {
                        setOpen(false);
                        setSearchQuery("");
                        onSelectTaskforce(tf.id);
                      }}
                    >
                      <span className="companion-chat-switcher-item-text">
                        <span className="companion-chat-switcher-item-name-row">
                          <span className="companion-chat-switcher-item-name" title={tf.name}>{tf.name}</span>
                        </span>
                        {tf.preview?.text || tf.topic ? (
                          <span className="companion-chat-switcher-item-status">
                            {tf.preview?.text || tf.topic}
                          </span>
                        ) : null}
                      </span>
                      <span className="companion-chat-switcher-badges">
                        {tf.judging.length > 0 ? (
                          <span className="companion-chat-switcher-badge" data-tone="live">
                            ●
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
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
  focusNonce,
  onOpenQueue,
}: {
  readonly store: ServerStore;
  readonly commodoreId: string;
  readonly objectiveIds: ReadonlySet<string>;
  readonly approvalStore: CompanionApprovalStore;
  readonly locale: CompanionChatLocale;
  readonly focusNonce?: number;
  readonly onOpenQueue?: () => void;
}) {
  const strings = companionStrings(locale);
  useSyncExternalStore(approvalStore.subscribe, approvalStore.revision, approvalStore.revision);
  const allItems = approvalStore.itemsFor(store.id);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const bannerRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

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

  const isCollapsed = orderedItems.length >= 2 && !expanded;

  useEffect(() => {
    if (orderedItems.length < 2) {
      setExpanded(false);
    }
  }, [orderedItems.length]);

  useEffect(() => {
    if (!focusNonce || orderedItems.length === 0) return;
    if (orderedItems.length >= 2) {
      setExpanded(true);
    }
    if (listRef.current) {
      listRef.current.scrollTop = 0;
    }
    const firstBtn = bannerRef.current?.querySelector<HTMLButtonElement>("button[data-companion-approval-approve]");
    if (firstBtn) {
      firstBtn.focus({ preventScroll: false });
    } else {
      bannerRef.current?.focus({ preventScroll: false });
    }
  }, [focusNonce, orderedItems.length]);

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

  const firstSummary = orderedItems[0] ? approvalSummaryText(orderedItems[0], strings) : null;

  return (
    <div
      className={`companion-approval-host${orderedItems.length > 0 ? " has-items" : ""}`}
      data-companion-approval-host="true"
      data-pending-count={String(orderedItems.length)}
      data-collapsed={isCollapsed ? "true" : "false"}
    >
      <div className="approval-live" aria-live="polite">
        {orderedItems.length > 0 ? strings.approvalsHeading(orderedItems.length) : ""}
      </div>
      {orderedItems.length > 0 ? (
        <section
          ref={bannerRef}
          tabIndex={-1}
          className={`companion-approval-banner${isCollapsed ? " is-collapsed" : ""}`}
          aria-label={strings.approvalsHeading(orderedItems.length)}
        >
          <div className="companion-approval-head">
            <span className="companion-approval-title">{strings.approvalsHeading(orderedItems.length)}</span>
            {isCollapsed && firstSummary ? (
              <span className="companion-approval-summary-preview" title={firstSummary.title}>
                {firstSummary.title}
              </span>
            ) : null}
            {orderedItems.length >= 2 ? (
              <div className="companion-approval-head-actions">
                <button
                  type="button"
                  className="companion-objective-btn"
                  data-companion-approval-expand="true"
                  aria-expanded={!isCollapsed}
                  onClick={() => setExpanded((prev) => !prev)}
                >
                  {isCollapsed ? strings.approvalsExpand : strings.approvalsCollapse}
                </button>
                {onOpenQueue ? (
                  <button
                    type="button"
                    className="companion-objective-btn"
                    data-companion-approval-open-queue="true"
                    onClick={onOpenQueue}
                  >
                    {strings.approvalsOpenQueue}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
          {error ? <p className="companion-objective-error" role="alert">{error}</p> : null}
          {!isCollapsed ? (
            <div ref={listRef} className="companion-approval-list">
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
          ) : null}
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

function CompanionBriefCriteriaSection({
  objective,
  locale,
  busy,
  onPost,
}: {
  readonly objective: Objective;
  readonly locale: CompanionChatLocale;
  readonly busy: boolean;
  readonly onPost: (path: string, body: Readonly<Record<string, unknown>>) => Promise<void>;
}) {
  const strings = companionStrings(locale);
  const serverNote = objective.note ?? "";
  const [briefDraft, setBriefDraft] = useState(serverNote);
  const [briefDirty, setBriefDirty] = useState(false);
  const syncedObjectiveIdRef = useRef(objective.id);
  const [newCriterion, setNewCriterion] = useState("");
  const [editingCriterionId, setEditingCriterionId] = useState<string | null>(null);
  const [editingCriterionText, setEditingCriterionText] = useState("");

  useEffect(() => {
    if (syncedObjectiveIdRef.current !== objective.id) {
      syncedObjectiveIdRef.current = objective.id;
      setBriefDraft(serverNote);
      setBriefDirty(false);
      setNewCriterion("");
      setEditingCriterionId(null);
      setEditingCriterionText("");
      return;
    }
    if (!briefDirty) {
      setBriefDraft(serverNote);
    }
  }, [objective.id, serverNote, briefDirty]);

  const criteria = Array.isArray(objective.criteria) ? objective.criteria : [];
  const trimmedBrief = briefDraft.trim();
  const serverTrimmed = serverNote.trim();
  const canSaveBrief = !busy && trimmedBrief !== serverTrimmed;

  return (
    <section className="companion-objective-section" data-companion-brief-criteria="true">
      <h3 className="companion-objective-section-title">{strings.briefSectionTitle}</h3>
      <form
        className="companion-brief-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSaveBrief) return;
          void onPost("/objective/patch", { patch: { note: briefDraft } })
            .then(() => setBriefDirty(false))
            .catch(() => undefined);
        }}
      >
        <textarea
          className="companion-objective-extend-input"
          data-companion-brief-input="true"
          aria-label={strings.briefNoteLabel}
          rows={3}
          value={briefDraft}
          placeholder={strings.briefNotePlaceholder}
          disabled={busy}
          onChange={(event) => {
            setBriefDraft(event.target.value);
            setBriefDirty(event.target.value !== serverNote);
          }}
        />
        <div className="companion-objective-btn-row">
          <button
            type="submit"
            className="companion-objective-btn is-primary"
            data-companion-brief-save="true"
            disabled={!canSaveBrief}
          >
            {strings.briefSave}
          </button>
        </div>
      </form>

      <div className="companion-criteria-editor" data-companion-criteria-editor="true">
        {criteria.length > 0 ? (
          <ul className="companion-objective-list">
            {criteria.map((criterion) => {
              const isEditing = editingCriterionId === criterion.id;
              return (
                <li
                  key={criterion.id}
                  className={`companion-criteria-edit-row${criterion.met ? " is-done" : ""}`}
                  data-companion-criterion-item={criterion.id}
                >
                  {isEditing ? (
                    <form
                      className="companion-inline-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const trimmed = editingCriterionText.trim();
                        if (!trimmed || busy) return;
                        void onPost("/criterion/patch", { criterionId: criterion.id, patch: { text: trimmed } })
                          .then(() => {
                            setEditingCriterionId(null);
                            setEditingCriterionText("");
                          })
                          .catch(() => undefined);
                      }}
                    >
                      <input
                        type="text"
                        className="companion-inline-input"
                        data-companion-criterion-edit-input={criterion.id}
                        value={editingCriterionText}
                        disabled={busy}
                        onChange={(event) => setEditingCriterionText(event.target.value)}
                      />
                      <button
                        type="submit"
                        className="companion-objective-btn is-primary"
                        data-companion-criterion-edit-save={criterion.id}
                        disabled={busy || editingCriterionText.trim().length === 0}
                      >
                        {strings.criteriaSaveBtn}
                      </button>
                      <button
                        type="button"
                        className="companion-objective-btn"
                        disabled={busy}
                        onClick={() => {
                          setEditingCriterionId(null);
                          setEditingCriterionText("");
                        }}
                      >
                        {strings.criteriaCancelBtn}
                      </button>
                    </form>
                  ) : (
                    <>
                      <span className="companion-objective-check-mark" aria-hidden="true">
                        {criterion.met ? "✓" : "○"}
                      </span>
                      <span className="companion-objective-check-text">{criterion.text}</span>
                      <button
                        type="button"
                        className="companion-objective-btn"
                        data-companion-criterion-edit={criterion.id}
                        disabled={busy}
                        onClick={() => {
                          setEditingCriterionId(criterion.id);
                          setEditingCriterionText(criterion.text);
                        }}
                      >
                        {strings.criteriaEditBtn}
                      </button>
                      <button
                        type="button"
                        className="companion-objective-btn"
                        data-companion-criterion-remove={criterion.id}
                        disabled={busy}
                        onClick={() => {
                          void onPost("/criterion/remove", { criterionId: criterion.id }).catch(() => undefined);
                        }}
                      >
                        {strings.criteriaRemoveBtn}
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}

        <form
          className="companion-inline-form"
          onSubmit={(event) => {
            event.preventDefault();
            const trimmed = newCriterion.trim();
            if (!trimmed || busy) return;
            void onPost("/criterion/add", { criterion: { text: trimmed } })
              .then(() => setNewCriterion(""))
              .catch(() => undefined);
          }}
        >
          <input
            type="text"
            className="companion-inline-input"
            data-companion-criterion-add-input="true"
            value={newCriterion}
            placeholder={strings.criteriaAddPlaceholder}
            disabled={busy}
            onChange={(event) => setNewCriterion(event.target.value)}
          />
          <button
            type="submit"
            className="companion-objective-btn is-primary"
            data-companion-criterion-add-submit="true"
            disabled={busy || newCriterion.trim().length === 0}
          >
            {strings.criteriaAddBtn}
          </button>
        </form>
      </div>
    </section>
  );
}

function CompanionSharedFilesListSection({
  store,
  objectiveId,
  refreshKey,
  locale,
  onOpenFile,
}: {
  readonly store: ServerStore;
  readonly objectiveId: string;
  readonly refreshKey: number;
  readonly locale: CompanionChatLocale;
  readonly onOpenFile: (entry: SharedFolderEntry) => void;
}) {
  const strings = companionStrings(locale);
  const [entries, setEntries] = useState<readonly SharedFolderEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    void store
      .request(sharedListUrl(objectiveId), { method: "GET", signal: controller.signal })
      .then(async (response) => {
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setEntries([]);
          return;
        }
        const payload = (await response.json()) as Partial<SharedFolderList> | null;
        if (controller.signal.aborted) return;
        setEntries(Array.isArray(payload?.entries) ? payload.entries : []);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError(strings.sharedLoadError);
          setEntries([]);
        }
      });
    return () => controller.abort();
  }, [store, objectiveId, refreshKey, strings.sharedLoadError]);

  return (
    <section className="companion-objective-section" data-companion-shared-files="true">
      <h3 className="companion-objective-section-title">
        {strings.sharedSectionTitle}
        {entries && entries.length > 0 ? ` (${entries.length})` : ""}
      </h3>
      {error ? <p className="companion-objective-error" role="alert">{error}</p> : null}
      {entries === null ? (
        <p className="companion-objective-note">{strings.sharedLoading}</p>
      ) : entries.length === 0 ? (
        <p className="companion-objective-note">{strings.sharedEmpty}</p>
      ) : (
        <div className="companion-objective-results">
          {entries.map((entry) => (
            <button
              key={entry.path}
              type="button"
              className="companion-objective-result-link"
              data-companion-shared-file={entry.path}
              onClick={() => onOpenFile(entry)}
            >
              <span className="companion-objective-result-tag">{entry.kind.toUpperCase()}</span>
              <span className="companion-objective-result-label">{entry.path}</span>
              <span className="companion-objective-result-note">{bytesLabel(entry.bytes)}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function journalEventToTranscriptEntry(row: AgentChatJournalEvent): AgentChatTranscriptEntry | null {
  const ev = row.event;
  const at = row.at ?? ("at" in ev && typeof ev.at === "number" ? ev.at : undefined);
  const withAt = (event: AgentChatTranscriptEvent): AgentChatTranscriptEntry => (
    at !== undefined ? { event, at } : { event }
  );
  switch (ev.kind) {
    case "dispatch":
      return withAt({
        kind: "dispatch",
        text: ev.text,
        ...(ev.format ? { format: ev.format } : {}),
        ...(at !== undefined ? { at } : {}),
      });
    case "turn-inject":
      return withAt({
        kind: "turn-inject",
        text: ev.text,
        ...(ev.format ? { format: ev.format } : {}),
        ...(at !== undefined ? { at } : {}),
      });
    case "received":
      return withAt({
        kind: "received",
        id: ev.id,
        from: ev.from,
        text: ev.text,
        inTurn: ev.inTurn,
        ...(at !== undefined ? { at } : {}),
      });
    case "turn-start":
      return withAt({ kind: "turn-start", ...(at !== undefined ? { at } : {}) });
    case "text":
      return withAt({ kind: "text", text: ev.text });
    case "text-delta":
      return withAt({ kind: "text-delta", text: ev.text });
    case "tool-start":
      return withAt({ kind: "tool-start", id: ev.id, name: ev.name });
    case "tool":
      return withAt({
        kind: "tool",
        name: ev.name,
        detail: ev.detail,
        ...(ev.id ? { id: ev.id } : {}),
      });
    case "tool-result":
      return withAt({
        kind: "tool-result",
        id: ev.id,
        ok: ev.ok,
        summary: ev.summary,
      });
    case "turn-end":
      return withAt({
        kind: "turn-end",
        ok: ev.ok,
        ...(ev.durationMs !== undefined ? { durationMs: ev.durationMs } : {}),
        ...(ev.stopped !== undefined ? { stopped: ev.stopped } : {}),
      });
    case "error":
      return withAt({
        kind: "note",
        text: ev.code,
        tone: "warn",
        ...(at !== undefined ? { at } : {}),
      });
    case "command":
      return withAt({
        kind: "note",
        text: `/${ev.name}`,
        ...(at !== undefined ? { at } : {}),
      });
    default:
      return null;
  }
}

function CompanionObjectiveLedger({
  store,
  commodoreId,
  objective,
  ledgerObjectiveId,
  timeline,
  locale,
  platform,
  searchOpen,
  onCloseSearch,
  onBack,
}: {
  readonly store: ServerStore;
  readonly commodoreId: string;
  readonly objective: Objective;
  readonly ledgerObjectiveId: string;
  readonly timeline: ReturnType<typeof useGroupTimeline>;
  readonly locale: CompanionChatLocale;
  readonly platform: CompanionChatPlatform;
  readonly searchOpen: boolean;
  readonly onCloseSearch: () => void;
  readonly onBack: () => void;
}) {
  const ledgerRef = useRef<HTMLDivElement | null>(null);
  const [dockHostEl, setDockHostEl] = useState<HTMLDivElement | null>(null);
  const [historyEntries, setHistoryEntries] = useState<readonly AgentChatTranscriptEntry[]>([]);
  const [liveEntries, setLiveEntries] = useState<readonly AgentChatTranscriptEntry[]>([]);
  const [sessionCleared, setSessionCleared] = useState(false);
  const [coordinates, setCoordinates] = useState<AgentChatCoordinatePair | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let historyInvalidated = false;
    setHistoryEntries([]);
    setLiveEntries([]);
    setSessionCleared(false);
    setCoordinates(null);

    void store
      .request(`/api/v1/agent/sessions/${encodeURIComponent(ledgerObjectiveId)}/chat-history`, {
        method: "GET",
        signal: controller.signal,
      })
      .then(async (response) => {
        if (controller.signal.aborted || historyInvalidated || !response.ok) return;
        const payload = (await response.json().catch(() => null)) as { readonly entries?: unknown } | null;
        if (controller.signal.aborted || historyInvalidated || !Array.isArray(payload?.entries)) return;
        const parsed: AgentChatTranscriptEntry[] = [];
        let lastCoord: AgentChatCoordinatePair | null = null;
        for (const raw of payload.entries) {
          const row = readChatJournalEvent(typeof raw === "string" ? raw : JSON.stringify(raw));
          if (!row) continue;
          if (row.event.kind === "coordinates") {
            lastCoord = { model: row.event.model, effort: row.event.effort };
          }
          const mapped = journalEventToTranscriptEntry(row);
          if (mapped) parsed.push(mapped);
        }
        if (controller.signal.aborted || historyInvalidated) return;
        setHistoryEntries(parsed);
        if (lastCoord) setCoordinates((prev) => prev ?? lastCoord);
      })
      .catch(() => undefined);

    const session = createChatSocketSession({
      objectiveId: ledgerObjectiveId,
      serverStore: store,
      onConnection: (next) => {
        if (next === "open") {
          setLiveEntries([]);
        }
      },
      onEvent: (raw) => {
        const row = readChatJournalEvent(raw);
        if (!row) return;
        if (row.event.kind === "cleared") {
          historyInvalidated = true;
          controller.abort();
          setHistoryEntries([]);
          setLiveEntries([]);
          setCoordinates(null);
          setSessionCleared(true);
          return;
        }
        if (row.event.kind === "coordinates") {
          setCoordinates({ model: row.event.model, effort: row.event.effort });
          return;
        }
        const mapped = journalEventToTranscriptEntry(row);
        if (mapped) {
          setSessionCleared(false);
          setLiveEntries((prev) => [...prev, mapped]);
        }
      },
    });
    session.start();

    return () => {
      controller.abort();
      session.dispose();
    };
  }, [store, ledgerObjectiveId]);

  const fallbackEntries = useMemo<readonly AgentChatTranscriptEntry[]>(() => (
    timeline.entries.flatMap((entry): AgentChatTranscriptEntry[] => {
      if (entry.kind === "message" && entry.speaker.objectiveId === ledgerObjectiveId) {
        const ev: AgentChatTranscriptEvent = entry.speaker.kind === "human"
          ? { kind: "dispatch", text: entry.text, ...(entry.at != null ? { at: entry.at } : {}) }
          : { kind: "text", text: entry.text };
        return [{ event: ev, ...(entry.at != null ? { at: entry.at } : {}) }];
      }
      if (entry.kind === "delegation" && entry.sender.objectiveId === ledgerObjectiveId) {
        const toolId = entry.id;
        const out: AgentChatTranscriptEntry[] = [{
          event: { kind: "tool", id: toolId, name: "member_message", detail: entry.text },
          ...(entry.at != null ? { at: entry.at } : {}),
        }];
        if (entry.result || entry.ok !== undefined) {
          out.push({
            event: { kind: "tool-result", id: toolId, ok: entry.ok !== false, summary: entry.result },
            ...(entry.at != null ? { at: entry.at } : {}),
          });
        }
        return out;
      }
      if (entry.kind === "session-error" && entry.objectiveId === ledgerObjectiveId) {
        return [{
          event: { kind: "note", text: entry.code, tone: "warn", ...(entry.at != null ? { at: entry.at } : {}) },
          ...(entry.at != null ? { at: entry.at } : {}),
        }];
      }
      return [];
    })
  ), [timeline.entries, ledgerObjectiveId]);

  const entries = liveEntries.length > 0
    ? liveEntries
    : sessionCleared
      ? []
      : historyEntries.length > 0
        ? historyEntries
        : fallbackEntries;

  const participant = timeline.participants.find((p) => p.speaker.objectiveId === ledgerObjectiveId)?.speaker ?? {
    kind: (ledgerObjectiveId === objective.id ? "commander" : "member") as "commander" | "member",
    objectiveId: ledgerObjectiveId,
    name: objective.title,
  };

  return (
    <div
      ref={ledgerRef}
      className="companion-objective-drawer-body companion-objective-ledger-wrap"
      data-companion-objective-ledger={ledgerObjectiveId}
    >
      <CompanionInlineSearchBar
        open={searchOpen}
        locale={locale}
        platform={platform}
        scopeRef={ledgerRef}
        onClose={onCloseSearch}
      />
      <div ref={setDockHostEl} className="companion-conversation-dock-host">
        <ConversationDockHost.Provider value={dockHostEl}>
          <ContextRailHost scope={{ kind: "objective", objectiveId: objective.id, bodyObjectiveId: ledgerObjectiveId }} slot={null}>
            <AgentLedger
              speaker={participant}
              commodoreId={commodoreId}
              language={locale}
              onBack={onBack}
              entries={entries}
              coordinates={coordinates}
            />
          </ContextRailHost>
        </ConversationDockHost.Provider>
      </div>
    </div>
  );
}

function CompanionObjectiveDetail({
  store,
  commodoreId,
  objectiveId,
  locale,
  platform,
  searchOpen,
  onCloseSearch,
  openExternal,
  onBack,
  onClose,
  onOpenMainWindow,
}: {
  readonly store: ServerStore;
  readonly commodoreId: string;
  readonly objectiveId: string;
  readonly locale: CompanionChatLocale;
  readonly platform: CompanionChatPlatform;
  readonly searchOpen: boolean;
  readonly onCloseSearch: () => void;
  readonly openExternal: (url: string) => void;
  readonly onBack: () => void;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null, connectionId?: string | null, screen?: DesktopCompanionMainWindowScreen) => void) | null;
}) {
  const strings = companionStrings(locale, platform);
  const objectivesT = getObjectivesT(locale);
  const detailRef = useRef<HTMLDivElement | null>(null);
  const [detailDockHostEl, setDetailDockHostEl] = useState<HTMLDivElement | null>(null);
  const readObj = useCallback(() => findAnyObjective(objectiveId), [objectiveId]);
  const objective = useSyncExternalStore(subscribeObjectiveOrFinished, readObj, readObj);
  const timeline = useGroupTimeline(objectiveId);
  const [loading, setLoading] = useState(objective === null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewingEvidenceId, setViewingEvidenceId] = useState<string | null>(null);
  const [viewingSharedEntry, setViewingSharedEntry] = useState<SharedFolderEntry | null>(null);
  const [ledgerObjectiveId, setLedgerObjectiveId] = useState<string | null>(null);
  const [planFormOpen, setPlanFormOpen] = useState(false);
  const [planContext, setPlanContext] = useState("");
  const [extendOpen, setExtendOpen] = useState(false);
  const [extendText, setExtendText] = useState("");
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [proposalNotes, setProposalNotes] = useState<Readonly<Record<string, string>>>({});
  const [selectedFollowups, setSelectedFollowups] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedMissions, setExpandedMissions] = useState<ReadonlySet<string>>(() => new Set());
  const [steerText, setSteerText] = useState("");
  const [consultDrafts, setConsultDrafts] = useState<Readonly<Record<string, string>>>({});
  const [repliedConsults, setRepliedConsults] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    demandGroupTimeline(objectiveId);
  }, [objectiveId]);

  useEffect(() => {
    setError(null);
    setViewingEvidenceId(null);
    setViewingSharedEntry(null);
    setLedgerObjectiveId(null);
    setPlanFormOpen(false);
    setPlanContext("");
    setExtendOpen(false);
    setExtendText("");
    setEditingTitle(false);
    setTitleDraft("");
    setProposalNotes({});
    setSelectedFollowups(new Set());
    setExpandedMissions(new Set());
    setSteerText("");
    setConsultDrafts({});
    setRepliedConsults(new Set());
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

  const groupActions = useMemo(
    () => (objective ? objectiveConversationActions(objective) : null),
    [objective],
  );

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
  const canRequestPlan = !objective.done && !objective.awaitingReview && !objective.commenced;
  const canControlActive = !objective.done && !objective.awaitingReview && (objective.commenced || objective.commander?.started);
  const canStopActive = canControlActive && objective.stoppedAt === null;
  const canDirectHandOff = !objective.done && !objective.awaitingReview && Boolean(objective.commenced || objective.commander?.started);
  const unansweredConsults = (objective.consultations ?? []).filter((c) => c && !c.reply && !repliedConsults.has(c.id));
  const canExtend = Boolean(objective.awaitingReview || objective.done);
  const retroHandoff = objective.handoff ?? null;
  const sharedRefreshKey = (objective.boardUpdatedAt ?? 0) + results.length;

  const viewingEvidence = viewingEvidenceId
    ? results.find((entry): entry is EvidenceObjectiveResult => entry.kind === "evidence" && entry.id === viewingEvidenceId) ?? null
    : null;

  if (viewingSharedEntry) {
    const fileUrl = sharedFileUrl(objective.id, viewingSharedEntry.path);
    return (
      <div className="companion-objective-drawer-body" data-companion-shared-viewer={viewingSharedEntry.path}>
        <div className="companion-objective-subhead">
          <button
            type="button"
            className="companion-objective-nav-btn"
            data-companion-shared-back="true"
            onClick={() => setViewingSharedEntry(null)}
          >
            ← {strings.sharedBackToGoal}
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
            <h2 className="companion-objective-detail-title">{viewingSharedEntry.path}</h2>
            <span className="companion-objective-badge">{bytesLabel(viewingSharedEntry.bytes)}</span>
          </div>
          <div className="companion-evidence-body">
            {viewingSharedEntry.kind === "image" ? (
              <img
                className="companion-evidence-image"
                src={store.mediaUrl(fileUrl)}
                alt={viewingSharedEntry.path}
                draggable={false}
              />
            ) : viewingSharedEntry.kind === "text" ? (
              <SharedFileTextContent
                key={`${objective.id}:${viewingSharedEntry.path}:${viewingSharedEntry.modifiedAt}`}
                t={objectivesT}
                objectiveId={objective.id}
                entry={viewingSharedEntry}
                copyLabel={strings.sharedCopyAll}
                copiedLabel={strings.sharedCopied}
                loadMoreLabel={strings.sharedLoadMore}
              />
            ) : (
              <p className="companion-objective-note">{strings.sharedBinaryNotice}</p>
            )}
          </div>
        </div>
      </div>
    );
  }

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

  if (ledgerObjectiveId) {
    return (
      <CompanionObjectiveLedger
        store={store}
        commodoreId={commodoreId}
        objective={objective}
        ledgerObjectiveId={ledgerObjectiveId}
        timeline={timeline}
        locale={locale}
        platform={platform}
        searchOpen={searchOpen}
        onCloseSearch={onCloseSearch}
        onBack={() => setLedgerObjectiveId(null)}
      />
    );
  }

  const chosenFollowups = openFollowupCandidates.filter((candidate) => selectedFollowups.has(candidate.id));
  const hasLiveFlow = timeline.entries.length > 0;

  return (
    <div ref={detailRef} className="companion-objective-drawer-body" data-companion-objective-detail={objective.id}>
      <div className="companion-objective-subhead">
        <div className="companion-objective-subhead-actions">
          <button
            type="button"
            className="companion-objective-nav-btn"
            data-companion-objective-return-chat="true"
            onClick={onClose}
          >
            ← {strings.objectivesBackToChatLabel}
          </button>
          <button
            type="button"
            className="companion-objective-nav-btn"
            data-companion-objective-back="true"
            onClick={onBack}
          >
            {strings.objectivesBackLabel}
          </button>
        </div>
        <div className="companion-objective-subhead-actions">
          {(objective.commander?.started || objective.commenced || objective.done) ? (
            <button
              type="button"
              className="companion-objective-nav-btn"
              data-companion-objective-open-ledger={objective.id}
              onClick={() => setLedgerObjectiveId(objective.id)}
            >
              {strings.objectivesLedgerAction}
            </button>
          ) : null}
          {!objective.archived ? (
            <button
              type="button"
              className="companion-objective-nav-btn"
              data-companion-objective-archive="true"
              disabled={busy}
              onClick={() => guarded(async () => {
                await runCompanionObjectivePost(objective.id, locale, "/objective/archive", { restorable: true });
                void fetchObjectiveRecords(null, undefined, store)
                  .then((records) => hydrateServerObjectiveRecords(store, records))
                  .catch(() => undefined);
                onBack();
              })}
            >
              {strings.objectivesArchiveAction}
            </button>
          ) : (
            <button
              type="button"
              className="companion-objective-nav-btn"
              data-companion-objective-restore="true"
              disabled={busy}
              onClick={() => guarded(async () => {
                await restoreObjectiveCluster(objective.id, undefined, store);
                await loadObjective(objective.id).catch(() => undefined);
                void fetchObjectiveRecords(null, undefined, store)
                  .then((records) => hydrateServerObjectiveRecords(store, records))
                  .catch(() => undefined);
              })}
            >
              {strings.objectivesRestoreAction}
            </button>
          )}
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

      <CompanionInlineSearchBar
        open={searchOpen}
        locale={locale}
        platform={platform}
        scopeRef={detailRef}
        onClose={onCloseSearch}
      />

      <div ref={setDetailDockHostEl} className="companion-conversation-dock-host">
        <ConversationDockHost.Provider value={detailDockHostEl}>
          <ContextRailHost scope={{ kind: "objective", objectiveId: objective.id, bodyObjectiveId: objective.id }} slot={null}>
        <div className="companion-objective-detail-scroll">
          <div className="companion-objective-detail-head">
            {editingTitle ? (
              <form
                className="companion-inline-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  const trimmed = titleDraft.trim();
                  if (!trimmed || busy) return;
                  guarded(async () => {
                    await runCompanionObjectivePost(objective.id, locale, "/objective/patch", {
                      patch: { title: trimmed },
                    });
                    setEditingTitle(false);
                  });
                }}
              >
                <input
                  type="text"
                  className="companion-inline-input"
                  data-companion-objective-title-input="true"
                  value={titleDraft}
                  disabled={busy}
                  onChange={(event) => setTitleDraft(event.target.value)}
                />
                <button
                  type="submit"
                  className="companion-objective-btn is-primary"
                  data-companion-objective-title-save="true"
                  disabled={busy || titleDraft.trim().length === 0}
                >
                  {strings.objectivesRenameSave}
                </button>
                <button
                  type="button"
                  className="companion-objective-btn"
                  disabled={busy}
                  onClick={() => setEditingTitle(false)}
                >
                  {strings.objectivesCancel}
                </button>
              </form>
            ) : (
              <>
                <h2 className="companion-objective-detail-title">{objective.title}</h2>
                <button
                  type="button"
                  className="companion-objective-nav-btn"
                  data-companion-objective-rename="true"
                  disabled={busy}
                  onClick={() => {
                    setTitleDraft(objective.title);
                    setEditingTitle(true);
                  }}
                >
                  {strings.objectivesRenameTitle}
                </button>
                <span className="companion-objective-badge" data-tone={badge.tone}>{badge.label}</span>
              </>
            )}
          </div>

          {error ? (
            <p className="companion-objective-error" role="alert">{error}</p>
          ) : null}

          {hasLiveFlow ? (
            <section className="companion-objective-section companion-objective-flow-section" data-companion-objective-flow="true">
              <CommanderFlowConversation
                snapshot={timeline}
                language={locale}
                variant="thread"
                awaitingCheckpoint={Boolean(objective.awaitingReview || objective.awaitingHandoff)}
                onOpenLedger={(targetId) => setLedgerObjectiveId(targetId)}
                composer={canControlActive ? (
                  <GroupComposer
                    rootObjectiveId={objective.id}
                    snapshot={timeline}
                    actions={groupActions}
                    language={locale}
                    onStopOne={async (speaker) => {
                      if (speaker.objectiveId) {
                        await stopAgentChatTurn(speaker.objectiveId, undefined, store);
                      }
                    }}
                  />
                ) : null}
              />
            </section>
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
                  const noteDraft = proposalNotes[proposal.id] ?? proposal.annotation ?? "";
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
                      <form
                        className="companion-inline-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          if (busy || noteDraft === (proposal.annotation ?? "")) return;
                          guarded(() => runCompanionObjectivePost(objective.id, locale, "/criterion/annotate", {
                            proposalId: proposal.id,
                            annotation: noteDraft,
                          }));
                        }}
                      >
                        <input
                          type="text"
                          className="companion-inline-input"
                          data-companion-proposal-annotate={proposal.id}
                          value={noteDraft}
                          placeholder={strings.objectivesProposalNotePlaceholder}
                          disabled={busy}
                          onChange={(event) => setProposalNotes((prev) => ({ ...prev, [proposal.id]: event.target.value }))}
                        />
                        <button
                          type="submit"
                          className="companion-objective-btn"
                          data-companion-proposal-annotate-save={proposal.id}
                          disabled={busy || noteDraft === (proposal.annotation ?? "")}
                        >
                          {strings.objectivesProposalNoteSave}
                        </button>
                      </form>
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

        {canCommence || canRequestPlan ? (
          <section className="companion-objective-section" data-companion-objective-commence="true">
            <h3 className="companion-objective-section-title">{strings.objectivesCommenceHeading}</h3>
            <div className="companion-objective-btn-row">
              {canRequestPlan ? (
                <button
                  type="button"
                  className="companion-objective-btn"
                  data-companion-objective-plan-btn="true"
                  disabled={busy}
                  onClick={() => setPlanFormOpen((prev) => !prev)}
                >
                  {strings.objectivesPlanRequestAction}
                </button>
              ) : null}
              {canCommence ? (
                <button
                  type="button"
                  className="companion-objective-btn is-primary"
                  data-companion-objective-commence-btn="true"
                  disabled={busy}
                  onClick={() => guarded(() => runCompanionObjectivePost(objective.id, locale, "/commander/start", {}))}
                >
                  {strings.objectivesCommenceAction}
                </button>
              ) : null}
            </div>
            {canRequestPlan && planFormOpen ? (
              <form
                className="companion-inline-form companion-plan-form"
                data-companion-objective-plan-form="true"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (busy) return;
                  const trimmed = planContext.trim();
                  guarded(async () => {
                    await runCompanionObjectivePost(
                      objective.id,
                      locale,
                      "/plan/request",
                      trimmed.length > 0 ? { context: trimmed } : {},
                    );
                    setPlanContext("");
                    setPlanFormOpen(false);
                  });
                }}
              >
                <input
                  type="text"
                  className="companion-inline-input"
                  data-companion-objective-plan-context="true"
                  value={planContext}
                  placeholder={strings.objectivesPlanContextPlaceholder}
                  disabled={busy}
                  onChange={(event) => setPlanContext(event.target.value)}
                />
                <button
                  type="submit"
                  className="companion-objective-btn is-primary"
                  data-companion-objective-plan-submit="true"
                  disabled={busy}
                >
                  {strings.objectivesPlanRequestSubmit}
                </button>
              </form>
            ) : null}
          </section>
        ) : null}

        {canControlActive ? (
          <section className="companion-objective-section" data-companion-objective-controls="true">
            <div className="companion-objective-section-head">
              <h3 className="companion-objective-section-title">{strings.objectivesControlsHeading}</h3>
              <div className="companion-objective-btn-row">
                {canDirectHandOff ? (
                  <button
                    type="button"
                    className="companion-objective-btn"
                    data-companion-objective-handoff="true"
                    disabled={busy}
                    onClick={() => guarded(() => runCompanionObjectivePost(objective.id, locale, "/objective/hand-off", {}))}
                  >
                    {strings.objectivesHandOffAction}
                  </button>
                ) : null}
                {canStopActive ? (
                  <button
                    type="button"
                    className="companion-objective-btn is-danger"
                    data-companion-objective-stop="true"
                    disabled={busy}
                    onClick={() => guarded(() => runCompanionObjectivePost(objective.id, locale, "/commander/stop", {}))}
                  >
                    {strings.objectivesStopAction}
                  </button>
                ) : null}
              </div>
            </div>
            <form
              className="companion-inline-form"
              onSubmit={(event) => {
                event.preventDefault();
                const trimmed = steerText.trim();
                if (!trimmed || busy) return;
                guarded(async () => {
                  await runCompanionObjectivePost(objective.id, locale, "/commander/steer", {
                    context: trimmed,
                  });
                  setSteerText("");
                });
              }}
            >
              <input
                type="text"
                className="companion-inline-input"
                data-companion-objective-steer-input="true"
                value={steerText}
                placeholder={strings.objectivesSteerPlaceholder}
                disabled={busy}
                onChange={(event) => setSteerText(event.target.value)}
              />
              <button
                type="submit"
                className="companion-objective-btn is-primary"
                data-companion-objective-steer-submit="true"
                disabled={busy || steerText.trim().length === 0}
              >
                {strings.objectivesSteerSubmit}
              </button>
            </form>
          </section>
        ) : null}

        {unansweredConsults.length > 0 ? (
          <section className="companion-objective-section" data-companion-objective-consults="true">
            <h3 className="companion-objective-section-title">
              {strings.objectivesConsultsHeading} ({unansweredConsults.length})
            </h3>
            <div className="companion-objective-proposals">
              {unansweredConsults.map((consult) => {
                const draft = consultDrafts[consult.id] ?? "";
                return (
                  <div
                    key={consult.id}
                    className="companion-objective-proposal-card"
                    data-companion-consult-item={consult.id}
                  >
                    <p className="companion-objective-proposal-text">{consult.question}</p>
                    <form
                      className="companion-inline-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const trimmed = draft.trim();
                        if (!trimmed || busy) return;
                        guarded(async () => {
                          await runCompanionObjectivePost(objective.id, locale, "/consult/answer", {
                            consultId: consult.id,
                            answer: trimmed,
                          });
                          setConsultDrafts((prev) => {
                            const next = { ...prev };
                            delete next[consult.id];
                            return next;
                          });
                          setRepliedConsults((prev) => new Set([...prev, consult.id]));
                        });
                      }}
                    >
                      <input
                        type="text"
                        className="companion-inline-input"
                        data-companion-consult-input={consult.id}
                        value={draft}
                        placeholder={strings.objectivesConsultPlaceholder}
                        disabled={busy}
                        onChange={(event) =>
                          setConsultDrafts((prev) => ({ ...prev, [consult.id]: event.target.value }))
                        }
                      />
                      <button
                        type="submit"
                        className="companion-objective-btn is-primary"
                        data-companion-consult-submit={consult.id}
                        disabled={busy || draft.trim().length === 0}
                      >
                        {strings.objectivesConsultSubmit}
                      </button>
                    </form>
                  </div>
                );
              })}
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
                    <span className="companion-objective-followup-actions">
                      <button
                        type="button"
                        className="companion-objective-btn is-primary"
                        data-companion-followup-adopt={candidate.id}
                        disabled={busy}
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          guarded(() => runCompanionObjectivePost(objective.id, locale, "/followup/adopt", {
                            batchId: newBatchId(),
                            followups: [{ id: candidate.id, rev: candidate.rev }],
                          }));
                        }}
                      >
                        {strings.objectivesFollowupAdopt}
                      </button>
                      <button
                        type="button"
                        className="companion-objective-btn"
                        data-companion-followup-discard={candidate.id}
                        disabled={busy}
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          guarded(() => runCompanionObjectivePost(objective.id, locale, "/followup/discard", {
                            candidateId: candidate.id,
                          }));
                        }}
                      >
                        {strings.objectivesFollowupDiscard}
                      </button>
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
              {missions.map((mission: ObjectiveMission) => {
                const role = mission.member ? memberRoleById.get(mission.member) : null;
                const isReady = !mission.done && missionReady(missions, mission);
                const missionState: "done" | "running" | "ready" | "waiting" = mission.done
                  ? "done"
                  : !isReady
                    ? "waiting"
                    : mission.dispatch || (objective.commenced && objective.stoppedAt === null && mission.member !== null)
                      ? "running"
                      : "ready";
                const missionStateLabel =
                  missionState === "done"
                    ? strings.objectivesMissionDone
                    : missionState === "running"
                      ? strings.objectivesMissionRunning
                      : missionState === "ready"
                        ? strings.objectivesMissionReady
                        : strings.objectivesMissionWaiting;
                const records = Array.isArray(mission.records) ? mission.records : [];
                const expanded = expandedMissions.has(mission.id);
                return (
                  <li
                    key={mission.id}
                    className={`companion-mission-item${mission.done ? " is-done" : ""}`}
                    data-companion-mission-item={mission.id}
                    data-mission-state={missionState}
                  >
                    <button
                      type="button"
                      className={`companion-mission-toggle companion-objective-check-row${mission.done ? " is-done" : ""}`}
                      data-companion-mission-toggle={mission.id}
                      aria-expanded={expanded}
                      onClick={() => {
                        setExpandedMissions((prev) => {
                          const next = new Set(prev);
                          if (next.has(mission.id)) next.delete(mission.id);
                          else next.add(mission.id);
                          return next;
                        });
                      }}
                    >
                      <span className="companion-objective-check-mark" aria-hidden="true">
                        {mission.done ? "✓" : missionState === "running" ? "●" : "○"}
                      </span>
                      <span className="companion-objective-check-text">{missionTitle(mission)}</span>
                      <span className="companion-mission-status-pill" data-state={missionState}>
                        {missionStateLabel}
                      </span>
                      {role ? <span className="companion-objective-check-meta">{role}</span> : null}
                    </button>
                    {expanded ? (
                      <div className="companion-mission-records" data-companion-mission-records={mission.id}>
                        {mission.text && mission.text !== missionTitle(mission) ? (
                          <p className="companion-mission-record-line">{mission.text}</p>
                        ) : null}
                        {records.length > 0 ? (
                          records.map((record) => (
                            <div key={record.id}>
                              {record.lines.map((line: string, lineIdx: number) => (
                                <p key={`${record.id}:${lineIdx}`} className="companion-mission-record-line">
                                  {line}
                                </p>
                              ))}
                            </div>
                          ))
                        ) : (
                          <p className="companion-mission-record-line">{strings.objectivesMissionNoRecords}</p>
                        )}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        <CompanionBriefCriteriaSection
          objective={objective}
          locale={locale}
          busy={busy}
          onPost={(path, body) =>
            new Promise<void>((resolve, reject) => {
              if (busy) {
                resolve();
                return;
              }
              setBusy(true);
              setError(null);
              void runCompanionObjectivePost(objective.id, locale, path, body)
                .then(() => resolve())
                .catch((err) => {
                  setError(strings.objectivesActionFailed);
                  reject(err);
                })
                .finally(() => setBusy(false));
            })}
        />

        <CompanionSharedFilesListSection
          store={store}
          objectiveId={objective.id}
          refreshKey={sharedRefreshKey}
          locale={locale}
          onOpenFile={(entry) => setViewingSharedEntry(entry)}
        />
      </div>
          </ContextRailHost>
        </ConversationDockHost.Provider>
      </div>
    </div>
  );
}

function CompanionObjectivesListBody({
  store,
  commodoreId,
  locale,
  showNewHeader = false,
  newOpenExternal,
  onNewOpenChange,
  onSelectObjective,
}: {
  readonly store: ServerStore;
  readonly commodoreId: string;
  readonly locale: CompanionChatLocale;
  readonly showNewHeader?: boolean;
  readonly newOpenExternal?: boolean;
  readonly onNewOpenChange?: (open: boolean) => void;
  readonly onSelectObjective: (objectiveId: string) => void;
}) {
  const strings = companionStrings(locale);
  const board = useObjectiveBoard(commodoreId);
  const readFinished = useCallback(() => {
    const list = finishedObjectives(commodoreId);
    return list.length > 0 ? list : EMPTY_OBJECTIVES;
  }, [commodoreId]);
  const finished = useSyncExternalStore(subscribeObjectiveOrFinished, readFinished, readFinished);
  const [localNewOpen, setLocalNewOpen] = useState(false);
  const newOpen = newOpenExternal !== undefined ? newOpenExternal : localNewOpen;
  const setNewOpen = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === "function" ? next(newOpen) : next;
    if (onNewOpenChange) onNewOpenChange(resolved);
    else setLocalNewOpen(resolved);
  }, [newOpen, onNewOpenChange]);
  const [newTitle, setNewTitle] = useState("");
  const [newBrief, setNewBrief] = useState("");
  const [newTheaterId, setNewTheaterId] = useState<string>("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [showAllDone, setShowAllDone] = useState(false);
  const [listFilter, setListFilter] = useState<"active" | "archived">("active");
  const [archivedEntries, setArchivedEntries] = useState<readonly ObjectiveDescription[] | null>(null);
  const [archivedLoading, setArchivedLoading] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  useEffect(() => {
    setSearchQuery("");
    setShowAllDone(false);
    setListFilter("active");
    setArchivedEntries(null);
    setRestoreError(null);
  }, [commodoreId]);

  useEffect(() => {
    if (listFilter !== "archived") return undefined;
    const controller = new AbortController();
    setArchivedLoading(true);
    setRestoreError(null);
    void fetchObjectiveArchive(undefined, controller.signal, store)
      .then((snapshot) => {
        if (controller.signal.aborted) return;
        const owned = snapshot.entries.filter(
          (entry) => entry && entry.objectiveRecord && entry.objectiveRecord.commodoreId === commodoreId && !entry.objectiveRecord.parentObjectiveId,
        );
        setArchivedEntries(owned);
      })
      .catch(() => {
        if (!controller.signal.aborted) setArchivedEntries([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setArchivedLoading(false);
      });
    return () => controller.abort();
  }, [listFilter, store, commodoreId]);

  const handleRestoreArchived = useCallback(async (objectiveId: string) => {
    if (restoringId !== null) return;
    setRestoringId(objectiveId);
    setRestoreError(null);
    try {
      await restoreObjectiveCluster(objectiveId, undefined, store);
      await loadObjective(objectiveId).catch(() => undefined);
      void fetchObjectiveRecords(null, undefined, store)
        .then((records) => hydrateServerObjectiveRecords(store, records))
        .catch(() => undefined);
      setArchivedEntries((prev) => (prev ? prev.filter((e) => e.objectiveRecord.id !== objectiveId) : prev));
    } catch {
      setRestoreError(strings.objectivesActionFailed);
    } finally {
      setRestoringId(null);
    }
  }, [restoringId, store, strings.objectivesActionFailed]);

  const availableTheaters = useMemo(() => {
    const owner = readCommodoreList(store).find((row) => row.commodoreId === commodoreId);
    const list = (owner?.theaters ?? []).filter((th) => th.status === "available");
    if (list.length > 0) return list;
    const viewTheaterIds = readCommodore(commodoreId, store).view?.theaterIds ?? [];
    return viewTheaterIds.map((id) => ({ theaterId: id, label: id, status: "available" as const }));
  }, [store, commodoreId, board.objectives]);

  useEffect(() => {
    loadFinishedObjectives(commodoreId);
  }, [commodoreId]);

  useEffect(() => {
    if (availableTheaters.length > 0 && !availableTheaters.some((th) => th.theaterId === newTheaterId)) {
      setNewTheaterId(availableTheaters[0]!.theaterId);
    }
  }, [availableTheaters, newTheaterId]);

  const handleCreateObjective = useCallback(async () => {
    const title = newTitle.trim();
    const theaterId = newTheaterId || availableTheaters[0]?.theaterId || "";
    if (!title || !theaterId || creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const response = await store.request("/api/v1/objectives/records", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          commodoreId,
          theaterId,
          type: "agent",
          pluginId: null,
          title,
        }),
      });
      if (!response.ok) throw new Error(`http_${response.status}`);
      const payload = (await response.json()) as { readonly objectiveRecord?: { readonly id?: string } } | null;
      const createdId = payload?.objectiveRecord?.id;
      if (typeof createdId !== "string" || createdId.trim().length === 0) {
        throw new Error("missing_objective_id");
      }
      const brief = newBrief.trim();
      if (brief.length > 0) {
        await runCompanionObjectivePost(createdId, locale, "/objective/patch", {
          patch: { note: brief },
        }).catch(() => undefined);
      }
      await loadObjective(createdId).catch(() => undefined);
      void fetchObjectiveRecords(null, undefined, store)
        .then((records) => hydrateServerObjectiveRecords(store, records))
        .catch(() => undefined);
      setNewTitle("");
      setNewBrief("");
      setNewOpen(false);
      onSelectObjective(createdId);
    } catch {
      setCreateError(strings.objectivesActionFailed);
    } finally {
      setCreating(false);
    }
  }, [newTitle, newBrief, newTheaterId, availableTheaters, creating, store, commodoreId, locale, onSelectObjective, setNewOpen, strings.objectivesActionFailed]);

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const sortedObjectives = useMemo(() => {
    const seen = new Set<string>();
    const active: Objective[] = [];
    const done: Objective[] = [];
    for (const obj of [...board.objectives, ...finished]) {
      if (!obj || obj.removed || obj.archived || seen.has(obj.id)) continue;
      seen.add(obj.id);
      if (normalizedSearch) {
        const hay = `${obj.title} ${obj.note ?? ""}`.toLowerCase();
        if (!hay.includes(normalizedSearch)) continue;
      }
      if (obj.done) done.push(obj);
      else active.push(obj);
    }
    active.sort((a, b) => {
      const pa = objectiveBadgeMeta(a, strings).priority;
      const pb = objectiveBadgeMeta(b, strings).priority;
      return pa - pb || (b.boardUpdatedAt ?? b.createdAt) - (a.boardUpdatedAt ?? a.createdAt);
    });
    done.sort((a, b) => (b.done?.at ?? b.createdAt) - (a.done?.at ?? a.createdAt));
    return { active, done };
  }, [board.objectives, finished, normalizedSearch, strings]);
  const visibleDone = showAllDone || normalizedSearch.length > 0 ? sortedObjectives.done : sortedObjectives.done.slice(0, 5);
  const hiddenDoneCount = Math.max(0, sortedObjectives.done.length - visibleDone.length);
  const visibleArchived = useMemo(() => {
    const byId = new Map<string, { readonly id: string; readonly title: string; readonly done: boolean }>();
    for (const entry of archivedEntries ?? []) {
      const rec = entry.objectiveRecord;
      if (!rec || rec.commodoreId !== commodoreId) continue;
      byId.set(rec.id, { id: rec.id, title: rec.title, done: false });
    }
    for (const obj of finished) {
      if (!obj || obj.removed || !obj.archived) continue;
      byId.set(obj.id, { id: obj.id, title: obj.title, done: Boolean(obj.done) });
    }
    const list = [...byId.values()];
    if (!normalizedSearch) return list;
    return list.filter((item) => item.title.toLowerCase().includes(normalizedSearch));
  }, [archivedEntries, finished, commodoreId, normalizedSearch]);

  return (
    <div className={showNewHeader ? "companion-rail-goals-list" : "companion-objective-detail-scroll"}>
      <div className="companion-objective-search-wrap companion-rail-goals-toolbar">
        <input
          type="search"
          className="companion-inline-input"
          data-companion-objective-search="true"
          value={searchQuery}
          placeholder={strings.objectivesSearchPlaceholder}
          aria-label={strings.objectivesSearchPlaceholder}
          onChange={(event) => setSearchQuery(event.target.value)}
        />
        {showNewHeader ? (
          <button
            type="button"
            className="companion-objective-nav-btn"
            data-companion-objective-new-toggle="true"
            aria-expanded={newOpen}
            onClick={() => {
              setCreateError(null);
              setNewOpen((prev) => !prev);
            }}
          >
            {strings.objectivesNewAction}
          </button>
        ) : null}
      </div>
      <div className="companion-objective-archive-filters" role="group" data-companion-objective-filters="true">
        <button
          type="button"
          className={`companion-switcher-filter-chip${listFilter === "active" ? " is-active" : ""}`}
          data-companion-objective-filter="active"
          aria-pressed={listFilter === "active"}
          onClick={() => setListFilter("active")}
        >
          {strings.objectivesFilterActive}
        </button>
        <button
          type="button"
          className={`companion-switcher-filter-chip${listFilter === "archived" ? " is-active" : ""}`}
          data-companion-objective-filter="archived"
          aria-pressed={listFilter === "archived"}
          onClick={() => setListFilter("archived")}
        >
          {strings.objectivesFilterArchived}
        </button>
      </div>
      {newOpen ? (
        <form
          className="companion-objective-new-form"
          data-companion-objective-new-form="true"
          onSubmit={(event) => {
            event.preventDefault();
            void handleCreateObjective();
          }}
        >
          <h3 className="companion-objective-section-title">{strings.objectivesNewHeading}</h3>
          {createError ? <p className="companion-objective-error" role="alert">{createError}</p> : null}
          {availableTheaters.length === 0 ? (
            <p className="companion-objective-note">{strings.objectivesNewNoTheater}</p>
          ) : (
            <>
              {availableTheaters.length > 1 ? (
                <div
                  className="companion-objective-btn-row"
                  role="radiogroup"
                  aria-label={strings.objectivesNewTheaterLabel}
                  data-companion-objective-new-theaters="true"
                >
                  {availableTheaters.map((th) => {
                    const selected = th.theaterId === newTheaterId;
                    return (
                      <button
                        key={th.theaterId}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={`companion-objective-btn${selected ? " is-primary" : ""}`}
                        data-companion-objective-new-theater={th.theaterId}
                        disabled={creating}
                        onClick={() => setNewTheaterId(th.theaterId)}
                      >
                        {th.label}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="companion-objective-note">
                  {strings.objectivesNewTheaterLabel}: {availableTheaters[0]!.label}
                </p>
              )}
              <input
                type="text"
                className="companion-inline-input"
                data-companion-objective-new-title="true"
                value={newTitle}
                placeholder={strings.objectivesNewTitlePlaceholder}
                disabled={creating}
                onChange={(event) => setNewTitle(event.target.value)}
              />
              <input
                type="text"
                className="companion-inline-input"
                data-companion-objective-new-brief="true"
                value={newBrief}
                placeholder={strings.objectivesNewBriefPlaceholder}
                disabled={creating}
                onChange={(event) => setNewBrief(event.target.value)}
              />
              <div className="companion-objective-btn-row">
                <button
                  type="submit"
                  className="companion-objective-btn is-primary"
                  data-companion-objective-new-submit="true"
                  disabled={creating || newTitle.trim().length === 0}
                >
                  {strings.objectivesNewSubmit}
                </button>
                <button
                  type="button"
                  className="companion-objective-btn"
                  disabled={creating}
                  onClick={() => setNewOpen(false)}
                >
                  {strings.objectivesCancel}
                </button>
              </div>
            </>
          )}
        </form>
      ) : null}
      {listFilter === "archived" ? (
        <div className="companion-objective-items" data-companion-archived-objectives="true">
          {restoreError ? <p className="companion-objective-error" role="alert">{restoreError}</p> : null}
          {archivedLoading && visibleArchived.length === 0 ? (
            <p className="companion-objective-empty">{strings.objectivesArchivedLoading}</p>
          ) : visibleArchived.length === 0 ? (
            <p className="companion-objective-empty">{strings.objectivesArchivedEmpty}</p>
          ) : visibleArchived.map((item) => {
            const isRestoring = restoringId === item.id;
            return (
              <div
                key={item.id}
                className="companion-objective-archived-row"
                data-companion-archived-item={item.id}
              >
                <div className="companion-objective-archived-copy">
                  <span className="companion-objective-item-title">{item.title}</span>
                  {item.done ? (
                    <span className="companion-objective-item-meta">{strings.objectivesStatusDone}</span>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="companion-objective-btn is-primary"
                  data-companion-objective-restore={item.id}
                  disabled={restoringId !== null}
                  onClick={() => void handleRestoreArchived(item.id)}
                >
                  {isRestoring ? "…" : strings.objectivesRestoreAction}
                </button>
              </div>
            );
          })}
        </div>
      ) : sortedObjectives.active.length === 0 && sortedObjectives.done.length === 0 ? (
        <p className="companion-objective-empty">
          {normalizedSearch ? strings.objectivesSearchEmpty : strings.objectivesEmpty}
        </p>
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
          {visibleDone.length > 0 ? (
            <div className="companion-objective-done-group">
              <p className="companion-objective-group-label">{strings.objectivesCompletedHeading}</p>
              <div className="companion-objective-items">
                {visibleDone.map((obj) => (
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
              {hiddenDoneCount > 0 ? (
                <button
                  type="button"
                  className="companion-objective-btn companion-objective-show-more"
                  data-companion-objective-show-more="true"
                  onClick={() => setShowAllDone(true)}
                >
                  {strings.objectivesShowMoreDone(hiddenDoneCount)}
                </button>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

function CompanionContextRailGoalsList({ commodoreId, onSelect }: CommodoreTasksListProps) {
  const activeServer = useActiveServerStore();
  const locale: CompanionChatLocale = useConsoleLocale() === "ko" ? "ko" : "en";
  if (!activeServer) return null;
  return (
    <CompanionObjectivesListBody
      store={activeServer}
      commodoreId={commodoreId}
      locale={locale}
      showNewHeader
      onSelectObjective={(objectiveId) => {
        onSelect?.({ objectiveId, open: undefined, hasRecord: true });
      }}
    />
  );
}

function CompanionObjectiveDrawer({
  store,
  commodoreId,
  selectedObjectiveId,
  locale,
  platform,
  searchOpen,
  onCloseSearch,
  openExternal,
  onSelectObjective,
  onClose,
  onOpenMainWindow,
}: {
  readonly store: ServerStore;
  readonly commodoreId: string;
  readonly selectedObjectiveId: string | null;
  readonly locale: CompanionChatLocale;
  readonly platform: CompanionChatPlatform;
  readonly searchOpen: boolean;
  readonly onCloseSearch: () => void;
  readonly openExternal: (url: string) => void;
  readonly onSelectObjective: (objectiveId: string | null) => void;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null, connectionId?: string | null, screen?: DesktopCompanionMainWindowScreen) => void) | null;
}) {
  const strings = companionStrings(locale, platform);
  const [newOpen, setNewOpen] = useState(false);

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
          platform={platform}
          searchOpen={searchOpen}
          onCloseSearch={onCloseSearch}
          openExternal={openExternal}
          onBack={() => onSelectObjective(null)}
          onClose={onClose}
          onOpenMainWindow={onOpenMainWindow}
        />
      ) : (
        <div className="companion-objective-drawer-body">
          <div className="companion-objective-subhead">
            <h2 className="companion-objective-drawer-heading">{strings.objectivesDrawerLabel}</h2>
            <div className="companion-objective-subhead-actions">
              <button
                type="button"
                className="companion-objective-nav-btn"
                data-companion-objective-new-toggle="true"
                aria-expanded={newOpen}
                onClick={() => setNewOpen((prev) => !prev)}
              >
                {strings.objectivesNewAction}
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
          </div>
          <CompanionObjectivesListBody
            store={store}
            commodoreId={commodoreId}
            locale={locale}
            newOpenExternal={newOpen}
            onNewOpenChange={setNewOpen}
            onSelectObjective={(objectiveId) => onSelectObjective(objectiveId)}
          />
        </div>
      )}
    </aside>
  );
}

type AttentionQueueEntry =
  | {
      readonly key: string;
      readonly kind: "approval";
      readonly store: ServerStore;
      readonly connectionMeta: CompanionConnectionMeta;
      readonly commodoreId: string | null;
      readonly commodoreLabel: string | null;
      readonly item: ApprovalItem;
    }
  | {
      readonly key: string;
      readonly kind: "ask";
      readonly store: ServerStore;
      readonly connectionMeta: CompanionConnectionMeta;
      readonly commodoreId: string;
      readonly commodoreLabel: string;
      readonly ask: CommodoreAsk;
    }
  | {
      readonly key: string;
      readonly kind: "error";
      readonly store: ServerStore;
      readonly connectionMeta: CompanionConnectionMeta;
      readonly commodoreId: string;
      readonly commodoreLabel: string;
      readonly reason: string | null;
      readonly isRetrying: boolean;
      readonly hasFailedMessage: boolean;
    }
  | {
      readonly key: string;
      readonly kind: "objective";
      readonly store: ServerStore;
      readonly connectionMeta: CompanionConnectionMeta;
      readonly commodoreId: string;
      readonly commodoreLabel: string;
      readonly objective: Objective;
      readonly subKind: "proposals" | "review" | "handoff" | "consult" | "personHold";
      readonly consultId?: string;
      readonly holdTarget?: PersonHoldTarget;
      readonly holdReason?: string;
    };

function buildAttentionQueueItems(
  servers: readonly ServerStore[],
  activeServerId: string | null,
  connectionMetaById: Readonly<Record<string, CompanionConnectionMeta>>,
  approvalStore: CompanionApprovalStore,
  rosterStore: CompanionMultiServerRosterStore,
): readonly AttentionQueueEntry[] {
  const entries: AttentionQueueEntry[] = [];
  for (const store of servers) {
    const isActiveServer = activeServerId !== null && store.id === activeServerId;
    const meta = resolveConnectionMeta(store, connectionMetaById);
    const list = readServerCommodoreList(store, isActiveServer, rosterStore);
    const labelByCommodore = new Map<string, string>();
    const objectiveIdsByCommodore = new Map<string, Set<string>>();
    const snapshotsByCommodore = new Map<string, ReturnType<typeof readServerCommodoreSnapshot>>();

    for (const row of list) {
      const snapshot = readServerCommodoreSnapshot(store, row.commodoreId, isActiveServer, rosterStore);
      snapshotsByCommodore.set(row.commodoreId, snapshot);
      const label = snapshot.view?.state.alias?.trim() || row.alias?.trim() || row.label?.trim() || row.commodoreId;
      labelByCommodore.set(row.commodoreId, label);
      objectiveIdsByCommodore.set(row.commodoreId, new Set(snapshot.objectives.map((o) => o.id)));
    }

    const approvals = approvalStore.itemsFor(store.id);
    for (const item of approvals) {
      let matchedCommodoreId: string | null = null;
      for (const [cid, objIds] of objectiveIdsByCommodore.entries()) {
        if (itemMatchesCommodore(item, cid, objIds)) {
          matchedCommodoreId = cid;
          break;
        }
      }
      entries.push({
        key: `approval::${store.id}::${item.id}`,
        kind: "approval",
        store,
        connectionMeta: meta,
        commodoreId: matchedCommodoreId,
        commodoreLabel: matchedCommodoreId ? (labelByCommodore.get(matchedCommodoreId) ?? matchedCommodoreId) : null,
        item,
      });
    }

    for (const row of list) {
      const snapshot = snapshotsByCommodore.get(row.commodoreId)!;
      const label = labelByCommodore.get(row.commodoreId) ?? row.commodoreId;
      const run = snapshot.view?.run ?? row.run;
      if (run?.phase === "error" || run?.phase === "retrying") {
        const failedMsg = snapshot.view?.run?.failedMessage ?? run.failedMessage;
        const errorSig = [
          run.phase,
          run.reason ?? "",
          run.nextWakeAt ?? "",
          failedMsg ? `${failedMsg.seq}:${failedMsg.code}` : "",
          run.totals?.session ?? "",
          run.totals?.actions ?? "",
        ].join("|");
        entries.push({
          key: `error::${store.id}::${row.commodoreId}::${errorSig}`,
          kind: "error",
          store,
          connectionMeta: meta,
          commodoreId: row.commodoreId,
          commodoreLabel: label,
          reason: run.reason ?? null,
          isRetrying: run.phase === "retrying",
          hasFailedMessage: Boolean(failedMsg),
        });
      }

      for (const ask of snapshot.asks) {
        if (!ask || ask.settled) continue;
        entries.push({
          key: `ask::${store.id}::${row.commodoreId}::${ask.id}`,
          kind: "ask",
          store,
          connectionMeta: meta,
          commodoreId: row.commodoreId,
          commodoreLabel: label,
          ask,
        });
      }

      for (const obj of snapshot.objectives) {
        if (!obj || obj.removed || obj.archived || obj.done) continue;
        const proposals = Array.isArray(obj.criteriaProposals) ? obj.criteriaProposals : [];
        const consults = (obj.consultations ?? []).filter((c) => c && !c.reply);
        // D1: Queue each attention kind independently (no if/else if dropping subsequent items).
        if (proposals.length > 0) {
          entries.push({
            key: `obj::${store.id}::${obj.id}::proposals`,
            kind: "objective",
            store,
            connectionMeta: meta,
            commodoreId: row.commodoreId,
            commodoreLabel: label,
            objective: obj,
            subKind: "proposals",
          });
        }
        if (obj.awaitingReview) {
          entries.push({
            key: `obj::${store.id}::${obj.id}::review`,
            kind: "objective",
            store,
            connectionMeta: meta,
            commodoreId: row.commodoreId,
            commodoreLabel: label,
            objective: obj,
            subKind: "review",
          });
        }
        if (obj.awaitingHandoff) {
          entries.push({
            key: `obj::${store.id}::${obj.id}::handoff`,
            kind: "objective",
            store,
            connectionMeta: meta,
            commodoreId: row.commodoreId,
            commodoreLabel: label,
            objective: obj,
            subKind: "handoff",
          });
        }
        for (const consult of consults) {
          entries.push({
            key: `obj::${store.id}::${obj.id}::consult::${consult.id}`,
            kind: "objective",
            store,
            connectionMeta: meta,
            commodoreId: row.commodoreId,
            commodoreLabel: label,
            objective: obj,
            subKind: "consult",
            consultId: consult.id,
          });
        }
        for (const holdTarget of PERSON_HOLD_TARGETS) {
          const hold = livePersonHold(obj, holdTarget);
          if (!hold) continue;
          entries.push({
            key: `obj::${store.id}::${obj.id}::hold::${holdTarget}`,
            kind: "objective",
            store,
            connectionMeta: meta,
            commodoreId: row.commodoreId,
            commodoreLabel: label,
            objective: obj,
            subKind: "personHold",
            holdTarget,
            holdReason: hold.reason,
          });
        }
      }
    }
  }
  return entries;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

async function postServerJson<T>(
  store: ServerStore,
  path: string,
  body: Record<string, unknown>,
): Promise<T> {
  const response = await store.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok) {
    throw new Error(payload?.error ?? `http_${response.status}`);
  }
  return payload as T;
}

function CompanionAttentionQueue({
  connectionMetaById,
  approvalStore,
  rosterStore,
  locale,
  platform,
  onClose,
  onSelectCommodore,
  onOpenObjective,
}: {
  readonly connectionMetaById: Readonly<Record<string, CompanionConnectionMeta>>;
  readonly approvalStore: CompanionApprovalStore;
  readonly rosterStore: CompanionMultiServerRosterStore;
  readonly locale: CompanionChatLocale;
  readonly platform: CompanionChatPlatform;
  readonly onClose: () => void;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null, connectionId: string) => void;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string, connectionId: string) => void;
}) {
  const runtime = useScreenRuntime();
  useSwitcherRosterRevision(approvalStore, rosterStore);
  const strings = companionStrings(locale, platform);
  const commodoreT = getCommodoreT(locale);
  const servers = runtime.servers.all.get();
  const activeServerId = runtime.serverAccess?.active()?.id ?? runtime.servers.activeId.get();
  const entries = buildAttentionQueueItems(servers, activeServerId, connectionMetaById, approvalStore, rosterStore);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [resolvedKeys, setResolvedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [askSelections, setAskSelections] = useState<Readonly<Record<string, readonly string[]>>>({});
  const [askTexts, setAskTexts] = useState<Readonly<Record<string, string>>>({});
  const [consultText, setConsultText] = useState("");

  const visibleEntries = useMemo(
    () => entries.filter((entry) => !resolvedKeys.has(entry.key)),
    [entries, resolvedKeys],
  );

  const currentIndex = useMemo(() => {
    if (visibleEntries.length === 0) return -1;
    if (!selectedKey) return 0;
    const found = visibleEntries.findIndex((entry) => entry.key === selectedKey);
    return found >= 0 ? found : 0;
  }, [visibleEntries, selectedKey]);

  const current = currentIndex >= 0 ? visibleEntries[currentIndex]! : null;

  useEffect(() => {
    setResolvedKeys((prev) => {
      if (prev.size === 0) return prev;
      const present = new Set(entries.map((entry) => entry.key));
      let changed = false;
      const next = new Set<string>();
      for (const key of prev) {
        if (present.has(key)) next.add(key);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [entries]);

  useEffect(() => {
    setError(null);
    setAskSelections({});
    setAskTexts({});
    setConsultText("");
  }, [current?.key]);

  const advanceAfterResolve = useCallback((resolvedEntryKey: string) => {
    const idx = visibleEntries.findIndex((e) => e.key === resolvedEntryKey);
    const remaining = visibleEntries.filter((e) => e.key !== resolvedEntryKey);
    const nextEntry = remaining.length > 0 ? remaining[Math.min(Math.max(0, idx), remaining.length - 1)]! : null;
    setResolvedKeys((prev) => new Set([...prev, resolvedEntryKey]));
    setSelectedKey(nextEntry?.key ?? null);
    if (remaining.length === 0) {
      onClose();
    }
  }, [visibleEntries, onClose]);

  const runAction = useCallback((entryKey: string, work: () => Promise<void>) => {
    if (busyKey !== null) return;
    setBusyKey(entryKey);
    setError(null);
    void work()
      .then(() => {
        advanceAfterResolve(entryKey);
      })
      .catch(() => {
        setError(strings.objectivesActionFailed);
      })
      .finally(() => {
        setBusyKey(null);
      });
  }, [busyKey, advanceAfterResolve, strings.objectivesActionFailed]);

  const applyServerObjective = useCallback(
    (store: ServerStore, obj: Objective | undefined) => {
      if (!obj) return;
      if (store.id === runtime.serverAccess?.active()?.id) {
        applyObjectiveResponse(obj);
      } else {
        rosterStore.applyObjectiveLocally(store.id, obj);
      }
    },
    [runtime.serverAccess, rosterStore],
  );

  const runCommodoreRecovery = useCallback(
    (
      entry: Extract<AttentionQueueEntry, { kind: "error" }>,
      action: "retry" | "retry-new-session" | "skip-failed",
    ) => {
      runAction(entry.key, async () => {
        const isActive = entry.store.id === runtime.serverAccess?.active()?.id;
        if (isActive) {
          if (action === "retry") await retryCommodore(entry.commodoreId);
          else if (action === "retry-new-session") await retryCommodoreNewSession(entry.commodoreId);
          else await skipCommodoreFailed(entry.commodoreId);
        } else {
          await postServerJson(entry.store, `/api/v1/commodore/${action}`, {
            commodoreId: entry.commodoreId,
            language: locale,
          });
          rosterStore.fetchFor(entry.store);
        }
      });
    },
    [locale, rosterStore, runAction, runtime.serverAccess],
  );

  const submitCurrentAction = useCallback(() => {
    if (!current || busyKey !== null) return;
    if (current.kind === "approval") {
      runAction(current.key, async () => {
        await answerApproval(current.item.id, "approve", current.store);
        approvalStore.removeItem(current.store.id, current.item.id);
        approvalStore.fetchFor(current.store);
      });
      return;
    }
    if (current.kind === "error") {
      runCommodoreRecovery(current, "retry");
      return;
    }
    if (current.kind === "ask") {
      const canSubmit = current.ask.questions.length > 0
        && current.ask.questions.every(
          (q) => (askSelections[q.id]?.length ?? 0) > 0 || (askTexts[q.id] ?? "").trim().length > 0,
        );
      if (!canSubmit) return;
      runAction(current.key, async () => {
        const answers = current.ask.questions.map((q) => ({
          questionId: q.id,
          selectedOptionIds: askSelections[q.id] ?? [],
          text: (askTexts[q.id] ?? "").trim(),
        }));
        if (current.store.id === runtime.serverAccess?.active()?.id) {
          await answerCommodoreAsk(current.commodoreId, current.ask.id, answers);
        } else {
          await postServerJson(current.store, "/api/v1/commodore/ask/answer", {
            commodoreId: current.commodoreId,
            askId: current.ask.id,
            answers,
            language: locale,
          });
          rosterStore.removeAskLocally(current.store.id, current.commodoreId, current.ask.id);
        }
      });
      return;
    }
    if (current.kind === "objective") {
      const obj = current.objective;
      if (current.subKind === "proposals") {
        runAction(current.key, async () => {
          const res = await postServerJson<{ objective?: Objective }>(
            current.store,
            "/api/v1/objectives/criterion/approve-all",
            { objectiveId: obj.id, language: locale },
          );
          applyServerObjective(current.store, res?.objective);
        });
      } else if (current.subKind === "review") {
        runAction(current.key, async () => {
          const res = await postServerJson<{ objective?: Objective }>(
            current.store,
            "/api/v1/objectives/objective/complete",
            { objectiveId: obj.id, language: locale },
          );
          applyServerObjective(current.store, res?.objective);
        });
      } else if (current.subKind === "handoff") {
        runAction(current.key, async () => {
          const res = await postServerJson<{ objective?: Objective }>(
            current.store,
            "/api/v1/objectives/objective/hand-off",
            { objectiveId: obj.id, language: locale },
          );
          applyServerObjective(current.store, res?.objective);
        });
      } else if (current.subKind === "consult") {
        const consult = (obj.consultations ?? []).find((c) => c && !c.reply && (!current.consultId || c.id === current.consultId)) ?? null;
        const trimmed = consultText.trim();
        if (!consult || !trimmed) return;
        runAction(current.key, async () => {
          const res = await postServerJson<{ objective?: Objective; consultId?: string }>(
            current.store,
            "/api/v1/objectives/consult/answer",
            { objectiveId: obj.id, consultId: consult.id, answer: trimmed, language: locale },
          );
          applyServerObjective(current.store, res?.objective);
        });
      } else if (current.subKind === "personHold" && current.holdTarget) {
        const holdTarget = current.holdTarget;
        runAction(current.key, async () => {
          const res = await postServerJson<{ objective?: Objective }>(
            current.store,
            "/api/v1/objectives/objective/person-hold/return",
            { objectiveId: obj.id, target: holdTarget, language: locale },
          );
          applyServerObjective(current.store, res?.objective);
        });
      }
    }
  }, [
    applyServerObjective,
    approvalStore,
    askSelections,
    askTexts,
    busyKey,
    consultText,
    current,
    locale,
    rosterStore,
    runAction,
    runCommodoreRecovery,
    runtime.serverAccess,
  ]);

  // D1: Keyboard batch handling — J/K navigation, 1-9 option pick, Cmd/Ctrl+Enter submit.
  useEffect(() => {
    if (typeof window === "undefined" || visibleEntries.length === 0) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        submitCurrentAction();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableElement(event.target)) return;
      const lower = event.key.toLowerCase();
      if (lower === "j") {
        if (visibleEntries.length <= 1) return;
        event.preventDefault();
        const nextIdx = (currentIndex + 1) % visibleEntries.length;
        setSelectedKey(visibleEntries[nextIdx]!.key);
        return;
      }
      if (lower === "k") {
        if (visibleEntries.length <= 1) return;
        event.preventDefault();
        const prevIdx = (currentIndex - 1 + visibleEntries.length) % visibleEntries.length;
        setSelectedKey(visibleEntries[prevIdx]!.key);
        return;
      }
      if (/^[1-9]$/u.test(event.key) && current?.kind === "ask") {
        const optionIdx = Number(event.key) - 1;
        const targetQuestion = current.ask.questions.find(
          (q) => q.options.length > optionIdx && (askSelections[q.id]?.length ?? 0) === 0,
        ) ?? current.ask.questions.find((q) => q.options.length > optionIdx);
        if (!targetQuestion) return;
        const opt = targetQuestion.options[optionIdx];
        if (!opt) return;
        event.preventDefault();
        setAskSelections((prev) => {
          const cur = prev[targetQuestion.id] ?? [];
          const next = targetQuestion.multiSelect
            ? (cur.includes(opt.id) ? cur.filter((id) => id !== opt.id) : [...cur, opt.id])
            : [opt.id];
          return { ...prev, [targetQuestion.id]: next };
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [askSelections, current, currentIndex, submitCurrentAction, visibleEntries]);

  const badgeFor = (entry: AttentionQueueEntry): string => {
    if (entry.kind === "approval") return strings.queueKindApproval;
    if (entry.kind === "ask") return strings.queueKindAsk;
    if (entry.kind === "error") return strings.queueKindError;
    if (entry.subKind === "consult") return strings.queueKindConsult;
    if (entry.subKind === "personHold" && entry.holdTarget) return strings.queueKindHold(entry.holdTarget);
    return strings.queueKindObjective;
  };

  const summaryTitleFor = (entry: AttentionQueueEntry): string => {
    if (entry.kind === "approval") return approvalSummaryText(entry.item, strings).title;
    if (entry.kind === "ask") return entry.ask.questions[0]?.text ?? strings.queueKindAsk;
    if (entry.kind === "error") return entry.reason ? errorWord(commodoreT, entry.reason) : strings.errorBannerTitle;
    return entry.objective.title;
  };

  const sourceLabelFor = (entry: AttentionQueueEntry): string => {
    const parts: string[] = [];
    if (entry.commodoreLabel) parts.push(entry.commodoreLabel);
    const serverLabel = entry.connectionMeta.label.trim();
    if (serverLabel) parts.push(serverLabel);
    return parts.join(" · ");
  };

  return (
    <aside
      id="companion-attention-queue"
      className="companion-queue-drawer"
      aria-label={strings.queueDrawerHeading}
      data-companion-attention-queue="true"
      data-pending-count={String(visibleEntries.length)}
    >
      <div className="companion-objective-subhead">
        <h2 className="companion-objective-drawer-heading">
          {strings.queueDrawerHeading} ({visibleEntries.length})
        </h2>
        <button
          type="button"
          className="companion-chat-head-btn is-close"
          data-companion-queue-close="true"
          aria-label={strings.queueCloseLabel}
          title={strings.queueCloseLabel}
          onClick={onClose}
        >
          ×
        </button>
      </div>

      {visibleEntries.length === 0 || !current ? (
        <div className="companion-queue-done" data-companion-queue-empty="true">
          <p className="companion-chat-empty-title">{strings.queueDoneTitle}</p>
          <p className="companion-chat-empty-body">{strings.queueDoneBody}</p>
          <button
            type="button"
            className="companion-chat-action-btn"
            onClick={onClose}
          >
            {strings.queueBackToChat}
          </button>
        </div>
      ) : (
        <>
          <div className="companion-queue-nav">
            <span data-companion-queue-progress="true">
              {currentIndex + 1} / {visibleEntries.length}
            </span>
            <div className="companion-objective-btn-row">
              <button
                type="button"
                className="companion-objective-btn"
                disabled={visibleEntries.length <= 1}
                onClick={() => {
                  const prevIdx = (currentIndex - 1 + visibleEntries.length) % visibleEntries.length;
                  setSelectedKey(visibleEntries[prevIdx]!.key);
                }}
              >
                {strings.queuePrevLabel}
              </button>
              <button
                type="button"
                className="companion-objective-btn"
                disabled={visibleEntries.length <= 1}
                onClick={() => {
                  const nextIdx = (currentIndex + 1) % visibleEntries.length;
                  setSelectedKey(visibleEntries[nextIdx]!.key);
                }}
              >
                {strings.queueNextLabel}
              </button>
            </div>
          </div>

          <div className="companion-objective-detail-scroll">
            {error ? <p className="companion-objective-error" role="alert">{error}</p> : null}

            <article
              className="companion-queue-card"
              data-companion-queue-current={current.key}
              data-queue-kind={current.kind}
            >
              <div className="companion-queue-card-meta">
                <span className="companion-queue-kind-pill">{badgeFor(current)}</span>
                {current.commodoreLabel ? (
                  <span className="companion-objective-badge">{current.commodoreLabel}</span>
                ) : null}
                {formatConnectionBadge(current.connectionMeta, strings) ? (
                  <span
                    className="companion-chat-server-badge"
                    data-connection-kind={current.connectionMeta.kind}
                    title={current.connectionMeta.label}
                  >
                    {formatConnectionBadge(current.connectionMeta, strings)}
                  </span>
                ) : null}
              </div>

              {current.kind === "approval" ? (() => {
                const summary = approvalSummaryText(current.item, strings);
                const isBusy = busyKey === current.key;
                return (
                  <>
                    <strong className="companion-approval-card-title">{summary.title}</strong>
                    {summary.detail ? <p className="companion-approval-card-detail">{summary.detail}</p> : null}
                    <div className="companion-objective-btn-row">
                      <button
                        type="button"
                        className="companion-objective-btn is-primary"
                        data-companion-queue-approve="true"
                        disabled={isBusy}
                        onClick={() => runAction(current.key, async () => {
                          await answerApproval(current.item.id, "approve", current.store);
                          approvalStore.removeItem(current.store.id, current.item.id);
                          approvalStore.fetchFor(current.store);
                        })}
                      >
                        {strings.approvalsApprove}
                      </button>
                      <button
                        type="button"
                        className="companion-objective-btn"
                        data-companion-queue-reject="true"
                        disabled={isBusy}
                        onClick={() => runAction(current.key, async () => {
                          await answerApproval(current.item.id, "reject", current.store);
                          approvalStore.removeItem(current.store.id, current.item.id);
                          approvalStore.fetchFor(current.store);
                        })}
                      >
                        {strings.approvalsReject}
                      </button>
                      {current.commodoreId ? (
                        <button
                          type="button"
                          className="companion-objective-btn"
                          onClick={() => {
                            onClose();
                            onSelectCommodore(current.commodoreId!, current.commodoreLabel, current.store.id);
                          }}
                        >
                          {strings.queueOpenCommodore}
                        </button>
                      ) : null}
                    </div>
                  </>
                );
              })() : null}

              {current.kind === "ask" ? (() => {
                const isBusy = busyKey === current.key;
                const canSubmit = current.ask.questions.length > 0
                  && current.ask.questions.every(
                    (q) => (askSelections[q.id]?.length ?? 0) > 0 || (askTexts[q.id] ?? "").trim().length > 0,
                  );
                return (
                  <form
                    className="companion-queue-options"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (!canSubmit || isBusy) return;
                      runAction(current.key, async () => {
                        const answers = current.ask.questions.map((q) => ({
                          questionId: q.id,
                          selectedOptionIds: askSelections[q.id] ?? [],
                          text: (askTexts[q.id] ?? "").trim(),
                        }));
                        if (current.store.id === runtime.serverAccess?.active()?.id) {
                          await answerCommodoreAsk(current.commodoreId, current.ask.id, answers);
                        } else {
                          await postServerJson(current.store, "/api/v1/commodore/ask/answer", {
                            commodoreId: current.commodoreId,
                            askId: current.ask.id,
                            answers,
                            language: locale,
                          });
                          rosterStore.removeAskLocally(current.store.id, current.commodoreId, current.ask.id);
                        }
                      });
                    }}
                  >
                    {current.ask.questions.map((question) => {
                      const picked = askSelections[question.id] ?? [];
                      return (
                        <div key={question.id} className="companion-queue-options">
                          <strong className="companion-approval-card-title">{question.text}</strong>
                          {question.options.length > 0 ? (
                            <div className="companion-queue-options">
                              {question.options.map((opt) => {
                                const isSelected = picked.includes(opt.id);
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    className={`companion-queue-option${isSelected ? " is-selected" : ""}`}
                                    data-companion-queue-option={opt.id}
                                    disabled={isBusy}
                                    onClick={() => {
                                      setAskSelections((prev) => {
                                        const cur = prev[question.id] ?? [];
                                        const next = question.multiSelect
                                          ? (cur.includes(opt.id) ? cur.filter((id) => id !== opt.id) : [...cur, opt.id])
                                          : [opt.id];
                                        return { ...prev, [question.id]: next };
                                      });
                                    }}
                                  >
                                    <span>{opt.label}</span>
                                    {opt.description ? (
                                      <span className="companion-objective-followup-sub">{opt.description}</span>
                                    ) : null}
                                  </button>
                                );
                              })}
                            </div>
                          ) : null}
                          <input
                            type="text"
                            className="companion-inline-input"
                            data-companion-queue-ask-input="true"
                            data-companion-queue-ask-question={question.id}
                            aria-label={question.text}
                            value={askTexts[question.id] ?? ""}
                            placeholder={strings.queueAnswerPlaceholder}
                            disabled={isBusy}
                            onChange={(event) => {
                              const nextValue = event.target.value;
                              setAskTexts((prev) => ({ ...prev, [question.id]: nextValue }));
                            }}
                          />
                        </div>
                      );
                    })}
                    <div className="companion-objective-btn-row">
                      <button
                        type="submit"
                        className="companion-objective-btn is-primary"
                        data-companion-queue-ask-submit="true"
                        disabled={isBusy || !canSubmit}
                      >
                        {strings.queueAnswerSubmit}
                      </button>
                      <button
                        type="button"
                        className="companion-objective-btn"
                        onClick={() => {
                          onClose();
                          onSelectCommodore(current.commodoreId, current.commodoreLabel, current.store.id);
                        }}
                      >
                        {strings.queueOpenCommodore}
                      </button>
                    </div>
                  </form>
                );
              })() : null}

              {current.kind === "error" ? (() => {
                const isBusy = busyKey === current.key;
                return (
                  <>
                    <strong className="companion-approval-card-title">
                      {current.isRetrying ? strings.errorBannerRetrying : strings.errorBannerTitle}
                    </strong>
                    <p className="companion-approval-card-detail">
                      {current.reason ? errorWord(commodoreT, current.reason) : strings.errorBannerTitle}
                    </p>
                    <div className="companion-objective-btn-row">
                      <button
                        type="button"
                        className="companion-objective-btn is-primary"
                        data-companion-queue-error-retry="true"
                        disabled={isBusy}
                        onClick={() => runCommodoreRecovery(current, "retry")}
                      >
                        {strings.errorRetryAction}
                      </button>
                      <button
                        type="button"
                        className="companion-objective-btn"
                        data-companion-queue-error-new-session="true"
                        disabled={isBusy}
                        onClick={() => runCommodoreRecovery(current, "retry-new-session")}
                      >
                        {strings.errorRetryNewSessionAction}
                      </button>
                      {current.hasFailedMessage ? (
                        <button
                          type="button"
                          className="companion-objective-btn"
                          data-companion-queue-error-skip="true"
                          disabled={isBusy}
                          onClick={() => runCommodoreRecovery(current, "skip-failed")}
                        >
                          {strings.errorSkipFailedAction}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="companion-objective-btn"
                        onClick={() => {
                          onClose();
                          onSelectCommodore(current.commodoreId, current.commodoreLabel, current.store.id);
                        }}
                      >
                        {strings.queueOpenCommodore}
                      </button>
                    </div>
                  </>
                );
              })() : null}

              {current.kind === "objective" ? (() => {
                const isBusy = busyKey === current.key;
                const obj = current.objective;
                const consult = (obj.consultations ?? []).find(
                  (c) => c && !c.reply && (!current.consultId || c.id === current.consultId),
                ) ?? null;
                return (
                  <>
                    <strong className="companion-approval-card-title">{obj.title}</strong>
                    {current.subKind === "proposals" ? (
                      <p className="companion-approval-card-detail">
                        {strings.objectivesStatusCriteria(obj.criteriaProposals.length)}
                      </p>
                    ) : null}
                    {current.subKind === "personHold" && current.holdReason ? (
                      <p className="companion-approval-card-detail">{current.holdReason}</p>
                    ) : null}
                    {current.subKind === "consult" && consult ? (
                      <>
                        <p className="companion-approval-card-detail">{consult.question}</p>
                        <form
                          className="companion-inline-form"
                          onSubmit={(event) => {
                            event.preventDefault();
                            const trimmed = consultText.trim();
                            if (!trimmed || isBusy) return;
                            runAction(current.key, async () => {
                              const res = await postServerJson<{ objective?: Objective; consultId?: string }>(
                                current.store,
                                "/api/v1/objectives/consult/answer",
                                { objectiveId: obj.id, consultId: consult.id, answer: trimmed, language: locale },
                              );
                              applyServerObjective(current.store, res?.objective);
                            });
                          }}
                        >
                          <input
                            type="text"
                            className="companion-inline-input"
                            data-companion-queue-consult-input="true"
                            value={consultText}
                            placeholder={strings.objectivesConsultPlaceholder}
                            disabled={isBusy}
                            onChange={(event) => setConsultText(event.target.value)}
                          />
                          <button
                            type="submit"
                            className="companion-objective-btn is-primary"
                            data-companion-queue-consult-submit="true"
                            disabled={isBusy || consultText.trim().length === 0}
                          >
                            {strings.objectivesConsultSubmit}
                          </button>
                        </form>
                      </>
                    ) : null}
                    <div className="companion-objective-btn-row">
                      {current.subKind === "proposals" ? (
                        <button
                          type="button"
                          className="companion-objective-btn is-primary"
                          data-companion-queue-approve-proposals="true"
                          disabled={isBusy}
                          onClick={() => runAction(current.key, async () => {
                            const res = await postServerJson<{ objective?: Objective }>(
                              current.store,
                              "/api/v1/objectives/criterion/approve-all",
                              { objectiveId: obj.id, language: locale },
                            );
                            if (res?.objective) {
                              if (current.store.id === runtime.serverAccess?.active()?.id) {
                                applyObjectiveResponse(res.objective);
                              } else {
                                rosterStore.applyObjectiveLocally(current.store.id, res.objective);
                              }
                            }
                          })}
                        >
                          {strings.objectivesApproveAll}
                        </button>
                      ) : null}
                      {current.subKind === "review" ? (
                        <button
                          type="button"
                          className="companion-objective-btn is-primary"
                          data-companion-queue-complete="true"
                          disabled={isBusy}
                          onClick={() => runAction(current.key, async () => {
                            const res = await postServerJson<{ objective?: Objective }>(
                              current.store,
                              "/api/v1/objectives/objective/complete",
                              { objectiveId: obj.id, language: locale },
                            );
                            if (res?.objective) {
                              if (current.store.id === runtime.serverAccess?.active()?.id) {
                                applyObjectiveResponse(res.objective);
                              } else {
                                rosterStore.applyObjectiveLocally(current.store.id, res.objective);
                              }
                            }
                          })}
                        >
                          {strings.objectivesComplete}
                        </button>
                      ) : null}
                      {current.subKind === "handoff" ? (
                        <button
                          type="button"
                          className="companion-objective-btn is-primary"
                          data-companion-queue-handoff="true"
                          disabled={isBusy}
                          onClick={() => runAction(current.key, async () => {
                            const res = await postServerJson<{ objective?: Objective }>(
                              current.store,
                              "/api/v1/objectives/objective/hand-off",
                              { objectiveId: obj.id, language: locale },
                            );
                            applyServerObjective(current.store, res?.objective);
                          })}
                        >
                          {strings.queueHandOff}
                        </button>
                      ) : null}
                      {current.subKind === "personHold" && current.holdTarget ? (
                        <button
                          type="button"
                          className="companion-objective-btn is-primary"
                          data-companion-queue-hold-return={current.holdTarget}
                          disabled={isBusy}
                          onClick={() => {
                            const target = current.holdTarget!;
                            runAction(current.key, async () => {
                              const res = await postServerJson<{ objective?: Objective }>(
                                current.store,
                                "/api/v1/objectives/objective/person-hold/return",
                                { objectiveId: obj.id, target, language: locale },
                              );
                              applyServerObjective(current.store, res?.objective);
                            });
                          }}
                        >
                          {strings.objectivesGiveBack}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="companion-objective-btn"
                        data-companion-queue-open-objective="true"
                        onClick={() => onOpenObjective(current.commodoreId, obj.id, current.store.id)}
                      >
                        {strings.queueOpenObjective}
                      </button>
                    </div>
                  </>
                );
              })() : null}
            </article>

            {visibleEntries.length > 1 ? (
              <div className="companion-queue-list-mini" data-companion-queue-list="true">
                {visibleEntries.map((entry) => {
                  const isCurrent = entry.key === current.key;
                  const sourceLabel = sourceLabelFor(entry);
                  return (
                    <button
                      key={entry.key}
                      type="button"
                      className={`companion-queue-mini-item${isCurrent ? " is-current" : ""}`}
                      data-companion-queue-item={entry.key}
                      onClick={() => setSelectedKey(entry.key)}
                    >
                      <span className="companion-queue-mini-copy">
                        <span className="companion-objective-item-title">{summaryTitleFor(entry)}</span>
                        {sourceLabel ? (
                          <span className="companion-queue-mini-source" data-companion-queue-source="true">
                            {sourceLabel}
                          </span>
                        ) : null}
                      </span>
                      <span className="companion-queue-kind-pill" data-tone={entry.kind === "error" ? "error" : undefined}>
                        {badgeFor(entry)}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
            <p className="companion-queue-key-hint" data-companion-queue-key-hint="true">
              {strings.queueKeyHint}
            </p>
          </div>
        </>
      )}
    </aside>
  );
}

function CompanionTaskforceSurface({
  activeServer,
  selectedTaskforceId,
  seenSeqByKey,
  locale,
  platform,
  searchOpen,
  onCloseSearch,
  onSelectTaskforce,
  onMarkSeen,
  onOpenCommodore,
  onOpenObjective,
  onClose,
}: {
  readonly activeServer: ServerStore | null;
  readonly selectedTaskforceId: string | null;
  readonly seenSeqByKey: Readonly<Record<string, number>>;
  readonly locale: CompanionChatLocale;
  readonly platform: CompanionChatPlatform;
  readonly searchOpen: boolean;
  readonly onCloseSearch: () => void;
  readonly onSelectTaskforce: (taskforceId: string | null) => void;
  readonly onMarkSeen: (connectionId: string | null, taskforceId: string, seq: number) => void;
  readonly onOpenCommodore: (commodoreId: string) => void;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string) => void;
  readonly onClose: () => void;
}) {
  const strings = companionStrings(locale, platform);
  const taskforces = useTaskforces();
  const thread = useTaskforce(selectedTaskforceId ?? "");
  const [createOpen, setCreateOpen] = useState(false);
  const [dockHostEl, setDockHostEl] = useState<HTMLDivElement | null>(null);
  const surfaceRef = useRef<HTMLElement | null>(null);
  const connId = activeServer?.id ?? null;

  useEffect(() => {
    void refreshTaskforces(activeServer).catch(() => undefined);
  }, [activeServer]);

  useEffect(() => {
    if (!selectedTaskforceId) return;
    void loadTaskforce(selectedTaskforceId, false, activeServer).catch(() => undefined);
  }, [selectedTaskforceId, activeServer]);

  const activeSummary = selectedTaskforceId
    ? taskforces.find((row) => row.id === selectedTaskforceId) ?? null
    : null;
  const maxSeq = useMemo(() => {
    let best = activeSummary?.lastSeq ?? 0;
    for (const entry of thread.entries) {
      if (entry.seq > best) best = entry.seq;
    }
    return best;
  }, [activeSummary?.lastSeq, thread.entries]);

  useEffect(() => {
    if (!selectedTaskforceId) return;
    onMarkSeen(connId, selectedTaskforceId, maxSeq);
  }, [connId, selectedTaskforceId, maxSeq, onMarkSeen]);

  const railScope = useMemo(
    () => selectedTaskforceId ? ({
      kind: "surface" as const,
      surfaceId: TASKFORCE_SURFACE_ID,
      params: {
        taskforceId: selectedTaskforceId,
        onOpenCommodore: (cid: string) => {
          onClose();
          onOpenCommodore(cid);
        },
        onOpenObjective: (ownerCid: string, objId: string) => {
          onClose();
          onOpenObjective(ownerCid, objId);
        },
      },
    }) : null,
    [selectedTaskforceId, onClose, onOpenCommodore, onOpenObjective],
  );

  return (
    <aside
      ref={surfaceRef}
      id="companion-taskforce-drawer"
      className="companion-taskforce-drawer"
      aria-label={strings.taskforceLabel}
      data-companion-taskforce-drawer="true"
    >
      <div className="companion-objective-subhead">
        {selectedTaskforceId ? (
          <button
            type="button"
            className="companion-objective-nav-btn"
            data-companion-taskforce-back="true"
            onClick={() => onSelectTaskforce(null)}
          >
            ← {strings.taskforceBackLabel}
          </button>
        ) : (
          <h2 className="companion-objective-drawer-heading">{strings.taskforceLabel}</h2>
        )}
        {selectedTaskforceId ? (
          <span className="companion-taskforce-room-title">
            {thread.state?.name ?? activeSummary?.name ?? selectedTaskforceId}
          </span>
        ) : null}
        <div className="companion-objective-subhead-actions">
          <button
            type="button"
            className="companion-objective-nav-btn"
            data-companion-taskforce-new="true"
            onClick={() => setCreateOpen(true)}
          >
            {strings.taskforceNewLabel}
          </button>
          <button
            type="button"
            className="companion-chat-head-btn is-close"
            data-companion-taskforce-close="true"
            aria-label={strings.taskforceCloseLabel}
            title={strings.taskforceCloseLabel}
            onClick={onClose}
          >
            ×
          </button>
        </div>
      </div>

      {selectedTaskforceId && railScope ? (
        <div className="companion-taskforce-thread-wrap" data-companion-taskforce-thread={selectedTaskforceId}>
          <CompanionInlineSearchBar
            open={searchOpen}
            locale={locale}
            platform={platform}
            scopeRef={surfaceRef}
            onClose={onCloseSearch}
          />
          <div ref={setDockHostEl} className="companion-conversation-dock-host">
            <ConversationDockHost.Provider value={dockHostEl}>
              <ContextRailHost scope={railScope} slot={null}>
                <div className="conversation-body is-surface companion-taskforce-shared-body">
                  <TaskforceBody
                    key={selectedTaskforceId}
                    id={selectedTaskforceId}
                    language={locale}
                    onOpenObjective={(ownerCid, objId) => {
                      onClose();
                      onOpenObjective(ownerCid, objId);
                    }}
                  />
                </div>
              </ContextRailHost>
            </ConversationDockHost.Provider>
          </div>
        </div>
      ) : (
        <div className="companion-objective-detail-scroll">
          {taskforces.length === 0 ? (
            <p className="companion-objective-empty">{strings.taskforceEmpty}</p>
          ) : (
            <div className="companion-objective-items" data-companion-taskforce-list="true">
              {taskforces.map((tf) => {
                const scopedKey = `${connId ?? ""}::${tf.id}`;
                const seenSeq = seenSeqByKey[scopedKey] ?? 0;
                const hasUnread = tf.lastSeq > seenSeq;
                const isJudging = tf.judging.length > 0;
                return (
                  <button
                    key={tf.id}
                    type="button"
                    className={`companion-objective-item${hasUnread ? " is-unread" : ""}`}
                    data-companion-taskforce-item={tf.id}
                    data-unread={hasUnread ? "true" : "false"}
                    onClick={() => onSelectTaskforce(tf.id)}
                  >
                    <div className="companion-objective-item-top">
                      <span className="companion-objective-item-title">{tf.name}</span>
                      <span className="companion-objective-badge" data-tone={isJudging ? "live" : hasUnread ? "warn" : "idle"}>
                        {isJudging ? strings.taskforceSpeaking : strings.taskforceMembersCount(tf.members.length)}
                      </span>
                    </div>
                    {tf.preview?.text || tf.topic ? (
                      <span className="companion-objective-item-meta">
                        {tf.preview?.text || tf.topic}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {createOpen ? (
        <TaskforceCreateDialog
          onCreated={(createdId) => {
            setCreateOpen(false);
            onSelectTaskforce(createdId);
          }}
          onClose={() => setCreateOpen(false)}
        />
      ) : null}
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
  openMode,
  chatOpen,
  selectionNonce,
  locale,
  platform,
  searchOpen,
  onCloseSearch,
  connection,
  serverStatus,
  objectiveDrawerOpen,
  selectedObjectiveId,
  attentionQueueOpen,
  taskforceDrawerOpen,
  hasTaskforceActivity,
  containerRef,
  openExternal,
  onToggleAttentionQueue,
  onToggleTaskforceDrawer,
  onSelectTaskforce,
  onSelectObjective,
  onOpenObjective,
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
  readonly openMode: CompanionChatOpenMode;
  readonly chatOpen: boolean;
  readonly selectionNonce: number;
  readonly locale: CompanionChatLocale;
  readonly platform: CompanionChatPlatform;
  readonly searchOpen: boolean;
  readonly onCloseSearch: () => void;
  readonly connection: "connecting" | "live" | "offline";
  readonly serverStatus: string;
  readonly objectiveDrawerOpen: boolean;
  readonly selectedObjectiveId: string | null;
  readonly attentionQueueOpen: boolean;
  readonly taskforceDrawerOpen: boolean;
  readonly hasTaskforceActivity: boolean;
  readonly containerRef: { readonly current: HTMLElement | null };
  readonly openExternal: (url: string) => void;
  readonly onToggleAttentionQueue: () => void;
  readonly onToggleTaskforceDrawer: () => void;
  readonly onSelectTaskforce: (taskforceId: string) => void;
  readonly onSelectObjective: (objectiveId: string | null) => void;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string, connectionId: string) => void;
  readonly onCloseObjectiveDrawer: () => void;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null, connectionId?: string | null, screen?: DesktopCompanionMainWindowScreen) => void) | null;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null, connectionId: string) => void;
}) {
  const runtime = useScreenRuntime();
  useSwitcherRosterRevision(approvalStore, rosterStore);
  const t = getCommodoreT(locale);
  const strings = companionStrings(locale, platform);
  const { view } = useCommodore(commodoreId);
  const objectiveBoard = useObjectiveBoard(commodoreId);
  const hasView = view !== null;
  const openAsksCount = (view?.state.asks ?? []).filter((ask) => ask && !ask.settled).length;
  const objectiveIds = useMemo(
    () => new Set(objectiveBoard.objectives.map((obj) => obj.id)),
    [objectiveBoard.objectives],
  );
  const connectionMeta = resolveConnectionMeta(store, connectionMetaById);
  // 「설정」 카드의 「모델에서 담기」 — 컴패니언 창에는 모델 페이지가 없으므로 메인 창이 이 서버의 모델 페이지를 연다.
  useEffect(() => {
    if (!onOpenMainWindow) return undefined;
    const onOpenModels = (event: Event) => {
      const section = (event as CustomEvent<{ readonly section?: unknown } | null>).detail?.section;
      onOpenMainWindow(null, null, store.id, { surface: "models", ...(section === "pool" || section === "providers" ? { section } : {}) });
    };
    window.addEventListener(OPEN_MODELS_PAGE_EVENT, onOpenModels);
    return () => window.removeEventListener(OPEN_MODELS_PAGE_EVENT, onOpenModels);
  }, [onOpenMainWindow, store.id]);
  const consumedOpenAskNonceRef = useRef(-1);
  const [commodoreActionBusy, setCommodoreActionBusy] = useState(false);
  const [composerFailure, setComposerFailure] = useState<string | null>(null);
  const [dockHostEl, setDockHostEl] = useState<HTMLDivElement | null>(null);
  const mapMode = useCommodoreMapMode(commodoreId);
  const editRequest = useCommodoreMapEditRequest(commodoreId);
  const [mapFailure, setMapFailure] = useState<string | null>(null);
  const activeServerId = runtime.serverAccess?.active()?.id ?? runtime.servers.activeId.get();
  const queueTotalCount = buildAttentionQueueItems(
    runtime.servers.all.get(),
    activeServerId,
    connectionMetaById,
    approvalStore,
    rosterStore,
  ).length;
  const approvalsFocusNonce = openMode === "approvals" ? selectionNonce : 0;

  useEffect(() => {
    setComposerFailure(null);
    setMapFailure(null);
    setCommodoreMapMode(commodoreId, "chat");
  }, [commodoreId]);

  const handleOpenUICommodore = useCallback((targetCommodoreId: string) => {
    const listed = readCommodoreList(store).find((row) => row.commodoreId === targetCommodoreId);
    const label = listed?.alias?.trim() || listed?.label?.trim() || null;
    onSelectCommodore(targetCommodoreId, label, store.id);
  }, [onSelectCommodore, store]);
  const handleOpenUIObjective = useCallback((objectiveId: string) => {
    onSelectObjective(objectiveId);
  }, [onSelectObjective]);
  const openUIOpen = useCommodoreOpenUIPort(commodoreId, handleOpenUIObjective, handleOpenUICommodore);
  const openBoardAction = useMemo(() => ({
    label: t("commodore.trail.open"),
    open: (entry: { readonly objectiveId: string }) => {
      if (entry.objectiveId && !entry.objectiveId.startsWith("commodore:")) {
        onSelectObjective(entry.objectiveId);
      }
    },
  }), [t, onSelectObjective]);

  const failMap = useCallback((err: unknown) => setMapFailure(actionFailureWord(t, err)), [t]);
  const clearMapFailure = useCallback(() => setMapFailure(null), []);
  const requestMapReview = useCallback((entry: MemoryEntry) => {
    fillCommodoreComposerDraft(commodoreId, formatMemoryReviewDraft(t, entry), { preserveExisting: true });
    setCommodoreMapMode(commodoreId, "chat");
  }, [commodoreId, t]);

  const railScope = useMemo(
    () => ({
      kind: "surface" as const,
      surfaceId: COMMODORE_SURFACE_ID,
      params: {
        commodoreId,
        readOnly: false,
        hideCommandBoard: true,
        alwaysRenderTasksList: true,
        onOpenObjective: (_ownerCid: string, objId: string) => onSelectObjective(objId),
      },
    }),
    [commodoreId, onSelectObjective],
  );

  const mapScreen = mapMode === "map" && view ? (
    <CommodoreMapScreen
      t={t}
      commodoreId={commodoreId}
      state={view.state}
      facts={mapPanelFacts(view.run, view.defaults.model)}
      floatingPanel
      onQuickEdit={(target) => { clearMapFailure(); requestCommodoreMapEdit(commodoreId, target); }}
      onPanelClear={clearMapFailure}
      editors={() => ({
        description: (
          <CommodoreDescription
            key={commodoreId}
            t={t}
            commodoreId={commodoreId}
            description={view.state.description}
            {...(editRequest?.target === "desc" ? { autoEditKey: editRequest.nonce } : {})}
            onFail={failMap}
            onClear={clearMapFailure}
          />
        ),
      })}
      failureLine={mapFailure ? <p className="objectives-commodore-failure" role="alert">{mapFailure}</p> : null}
      onRequestReview={requestMapReview}
      onOpenObjective={(objId) => onSelectObjective(objId)}
      onExit={() => setCommodoreMapMode(commodoreId, "chat")}
    />
  ) : null;

  useEffect(() => {
    if (!chatOpen) {
      setComposerSettingsOpen(false);
    }
  }, [chatOpen]);

  useEffect(() => {
    if (!chatOpen) return;
    if (serverStatus !== "open" && serverStatus !== "reconnecting") return;
    void loadCommodore(commodoreId, !hasView);
    if (transcriptNeeded(commodoreId)) {
      void loadTranscript(commodoreId);
    }
  }, [chatOpen, commodoreId, selectionNonce, serverStatus, hasView, store]);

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
      if (typeof line.scrollIntoView === "function") {
        line.scrollIntoView({ block: "nearest" });
      }
      toggleBtn.focus({ preventScroll: false });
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
    if (!chatOpen) return undefined;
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
  }, [chatOpen, commodoreId, selectionNonce, containerRef]);

  // When OS focuses the companion chat window, place focus in the composer unless user already focused a control inside.
  useEffect(() => {
    if (!chatOpen || typeof window === "undefined") return undefined;
    const onWindowFocus = (): void => {
      const active = document.activeElement;
      if (!active || active === document.body || active === document.documentElement) {
        focusComposerElement(commodoreId, containerRef.current);
      }
    };
    window.addEventListener("focus", onWindowFocus);
    return () => window.removeEventListener("focus", onWindowFocus);
  }, [chatOpen, commodoreId, containerRef]);

  return (
    <CommodoreChatPane
      commodoreId={commodoreId}
      language={locale}
      displayLabel={displayLabel}
      autoLoad={false}
      openBoardAction={openBoardAction}
      openUIOpen={openUIOpen}
      Conversation={AgentConversation}
      Ledger={AgentLedger}
      failure={composerFailure}
      onFailureChange={setComposerFailure}
      alternateBody={mapScreen}
      inlineWorking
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
                view={paneState.view}
                mongleState={resolvedStatus.mongleState}
                statusText={statusText}
                statusTone={statusTone}
                locale={locale}
                platform={platform}
                chatOpen={chatOpen}
                onSelectCommodore={onSelectCommodore}
                onOpenObjective={onOpenObjective}
                onSelectTaskforce={onSelectTaskforce}
              />
              <div className="companion-chat-actions">
                {run?.phase === "turn" ? (
                  <button
                    type="button"
                    className="companion-chat-head-btn is-icon companion-chat-stop-btn"
                    data-companion-commodore-stop="true"
                    aria-label={strings.commodoreStopAction}
                    title={strings.commodoreStopAction}
                    disabled={commodoreActionBusy}
                    onClick={() => {
                      if (commodoreActionBusy) return;
                      setCommodoreActionBusy(true);
                      void stopCommodore(commodoreId)
                        .catch(() => undefined)
                        .finally(() => setCommodoreActionBusy(false));
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                      <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" />
                    </svg>
                  </button>
                ) : null}
                <button
                  type="button"
                  className={`companion-chat-head-btn is-icon companion-chat-queue-btn${attentionQueueOpen ? " is-active" : ""}${queueTotalCount > 0 ? " has-items" : ""}`}
                  data-companion-queue-toggle="true"
                  data-queue-count={String(queueTotalCount)}
                  aria-expanded={attentionQueueOpen}
                  aria-controls="companion-attention-queue"
                  aria-label={`${strings.queueLabel} (${strings.queueShortcutHint})`}
                  title={`${strings.queueLabel} (${strings.queueShortcutHint})`}
                  onClick={onToggleAttentionQueue}
                >
                  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M2.5 9.5h3l1.2 1.8h2.6l1.2-1.8h3" />
                    <path d="M3.3 4.2 2.5 9.5v2.8a1.2 1.2 0 0 0 1.2 1.2h8.6a1.2 1.2 0 0 0 1.2-1.2V9.5l-.8-5.3a1.2 1.2 0 0 0-1.2-1H4.5a1.2 1.2 0 0 0-1.2 1Z" />
                  </svg>
                  {queueTotalCount > 0 ? (
                    <span className="companion-chat-head-count">{queueTotalCount}</span>
                  ) : null}
                </button>
                <button
                  type="button"
                  className={`companion-chat-head-btn is-icon companion-chat-taskforce-btn${taskforceDrawerOpen ? " is-active" : ""}`}
                  data-companion-taskforce-toggle="true"
                  aria-expanded={taskforceDrawerOpen}
                  aria-controls="companion-taskforce-drawer"
                  aria-label={strings.taskforceLabel}
                  title={strings.taskforceLabel}
                  onClick={onToggleTaskforceDrawer}
                >
                  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="6.2" cy="5.5" r="2.2" />
                    <path d="M2.2 12.8c.4-2.3 1.9-3.5 4-3.5s3.6 1.2 4 3.5" />
                    <path d="M10.5 4.2a1.9 1.9 0 0 1 0 3.6" />
                    <path d="M11.8 9.6c1.2.4 1.9 1.3 2.1 2.7" />
                  </svg>
                  {hasTaskforceActivity ? (
                    <span className="companion-chat-attention-dot" aria-hidden="true" />
                  ) : null}
                </button>
                {onOpenMainWindow ? (
                  <button
                    type="button"
                    className="companion-chat-head-btn is-icon"
                    data-companion-chat-open-main="true"
                    aria-label={strings.openConsoleLabel}
                    title={strings.openConsoleLabel}
                    onClick={() => onOpenMainWindow(commodoreId, selectedObjectiveId, store.id)}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M6.5 3.5H3.8a1.3 1.3 0 0 0-1.3 1.3v7.4a1.3 1.3 0 0 0 1.3 1.3h7.4a1.3 1.3 0 0 0 1.3-1.3V9.5" />
                      <path d="M9.5 2.5h4v4" />
                      <path d="M7.5 8.5 13.5 2.5" />
                    </svg>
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
              <CompanionInlineSearchBar
                open={searchOpen && !objectiveDrawerOpen && !taskforceDrawerOpen && !attentionQueueOpen}
                locale={locale}
                platform={platform}
                scopeRef={containerRef}
                onClose={onCloseSearch}
              />
              <CompanionApprovalHost
                store={store}
                commodoreId={commodoreId}
                objectiveIds={objectiveIds}
                approvalStore={approvalStore}
                locale={locale}
                focusNonce={approvalsFocusNonce}
                onOpenQueue={onToggleAttentionQueue}
              />
              <div ref={setDockHostEl} className="companion-conversation-dock-host">
                <ConversationDockHost.Provider value={dockHostEl}>
                  <ContextRailHost scope={railScope} slot={null} hidden={mapMode === "map"}>
                    <div className="conversation-body is-surface companion-commodore-shared-body">
                      {conversationNode}
                    </div>
                  </ContextRailHost>
                </ConversationDockHost.Provider>
              </div>
              {objectiveDrawerOpen ? (
                <CompanionObjectiveDrawer
                  store={store}
                  commodoreId={commodoreId}
                  selectedObjectiveId={selectedObjectiveId}
                  locale={locale}
                  platform={platform}
                  searchOpen={searchOpen && !attentionQueueOpen && !taskforceDrawerOpen}
                  onCloseSearch={onCloseSearch}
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
  platform,
  openExternal,
  onClose,
  onOpenMainWindow,
  onSelectCommodore,
  onCycleAttention,
  onOpenAttentionQueue,
  onMarkTaskforceSeen,
  initialSeenTaskforceSeq,
}: {
  readonly uiStore: CompanionUiStore;
  readonly sseHub: CompanionSseHub;
  readonly approvalStore: CompanionApprovalStore;
  readonly rosterStore: CompanionMultiServerRosterStore;
  readonly platform: CompanionChatPlatform;
  readonly openExternal: (url: string) => void;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null, connectionId?: string | null, screen?: DesktopCompanionMainWindowScreen) => void) | null;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null, connectionId?: string | null) => void;
  readonly onCycleAttention?: (() => void) | null;
  readonly onOpenAttentionQueue?: (() => void) | null;
  readonly onMarkTaskforceSeen?: ((input: CompanionMarkTaskforceSeenInput) => void) | null;
  readonly initialSeenTaskforceSeq?: Readonly<Record<string, number>>;
}) {
  const ui = useSyncExternalStore(uiStore.subscribe, uiStore.get, uiStore.get);
  const consoleLocale = useConsoleLocale();
  const effectiveLocale: CompanionChatLocale = consoleLocale === "ko" ? "ko" : ui.locale;
  const runtime = useScreenRuntime();
  const activeServer = useActiveServerStore();
  const taskforces = useTaskforces();
  const [seenTaskforceSeq, setSeenTaskforceSeq] = useState<Readonly<Record<string, number>>>(() => ({
    ...(initialSeenTaskforceSeq ?? {}),
  }));
  const [searchOpen, setSearchOpen] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const popupRootRef = useRef<HTMLDivElement | null>(null);
  const consoleAreaReleaseRef = useRef<(() => void) | null>(null);
  const popupRootReleaseRef = useRef<(() => void) | null>(null);
  const strings = companionStrings(effectiveLocale, platform);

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
    if (activeServer && ui.open) {
      approvalStore.fetchFor(activeServer);
      void refreshTaskforces(activeServer).catch(() => undefined);
    }
  }, [activeServer, sseHub, approvalStore, ui.open]);

  // Apply theme & locale synchronously before paint so light/dark switches never flash.
  useLayoutEffect(() => {
    applyCompanionChatTheme(ui.theme, ui.locale);
  }, [ui.theme, ui.locale]);

  useEffect(() => {
    if (!ui.open) {
      setSearchOpen(false);
    }
    if (!ui.open || (ui.commodoreId === null && !ui.attentionQueueOpen && !ui.taskforceDrawerOpen)) {
      closeConversationSurface();
      blurFocusedElement(shellRef.current);
    }
  }, [ui.open, ui.commodoreId, ui.attentionQueueOpen, ui.taskforceDrawerOpen]);

  const handleClose = useCallback(() => {
    blurFocusedElement(shellRef.current);
    onClose();
  }, [onClose]);

  useEffect(() => {
    setSearchOpen(false);
  }, [ui.open, ui.commodoreId, ui.attentionQueueOpen, ui.taskforceDrawerOpen, ui.selectedTaskforceId, ui.objectiveDrawerOpen, ui.selectedObjectiveId]);

  useEffect(() => {
    if (!ui.open || typeof window === "undefined") return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && (event.code === "KeyA" || event.key.toLowerCase() === "a")) {
        event.preventDefault();
        event.stopPropagation();
        const wasOpen = uiStore.get().attentionQueueOpen;
        uiStore.toggleAttentionQueue();
        if (!wasOpen) {
          onOpenAttentionQueue?.();
        }
        return;
      }
      if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && (event.code === "KeyN" || event.key.toLowerCase() === "n")) {
        event.preventDefault();
        event.stopPropagation();
        const snap = uiStore.get();
        const currentConnId = activeServer?.id ?? snap.connectionId;
        const currentKey = currentConnId && snap.commodoreId ? `${currentConnId}::${snap.commodoreId}` : null;
        const activeServerId = activeServer?.id ?? runtime.servers.activeId.get();
        const allItems = buildSwitcherItems(runtime.servers.all.get(), activeServerId, snap.connectionMetaById, approvalStore, rosterStore, snap.locale);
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
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        event.stopPropagation();
        const snap = uiStore.get();
        const canSearch = !snap.attentionQueueOpen
          && (
            (!snap.objectiveDrawerOpen && !snap.taskforceDrawerOpen && snap.commodoreId !== null)
            || (snap.objectiveDrawerOpen && snap.selectedObjectiveId !== null)
            || (snap.taskforceDrawerOpen && snap.selectedTaskforceId !== null)
          );
        if (canSearch) {
          setSearchOpen(true);
        }
        return;
      }
      if (event.key !== "Escape") return;
      if (hasOpenPopupInside(popupRootRef.current)) return;
      if (shellRef.current?.querySelector('[data-modal-open="true"]')) return;
      if (searchOpen) {
        event.preventDefault();
        setSearchOpen(false);
        return;
      }
      event.preventDefault();
      if (uiStore.get().attentionQueueOpen) {
        if (uiStore.get().commodoreId === null) handleClose();
        else uiStore.closeAttentionQueue();
        return;
      }
      if (uiStore.get().taskforceDrawerOpen) {
        if (uiStore.get().commodoreId === null) handleClose();
        else uiStore.closeTaskforceDrawer();
        return;
      }
      if (uiStore.get().objectiveDrawerOpen) {
        uiStore.closeObjectiveDrawer();
        return;
      }
      handleClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ui.open, uiStore, activeServer, runtime.servers.all, approvalStore, rosterStore, onSelectCommodore, onCycleAttention, onOpenAttentionQueue, handleClose, searchOpen]);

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

  const handleToggleAttentionQueue = useCallback(() => {
    uiStore.toggleAttentionQueue();
  }, [uiStore]);

  const handleCloseAttentionQueue = useCallback(() => {
    if (uiStore.get().commodoreId === null) {
      handleClose();
      return;
    }
    uiStore.closeAttentionQueue();
  }, [uiStore, handleClose]);

  const handleToggleTaskforceDrawer = useCallback(() => {
    uiStore.toggleTaskforceDrawer();
  }, [uiStore]);

  const handleCloseTaskforceDrawer = useCallback(() => {
    if (uiStore.get().commodoreId === null) {
      handleClose();
      return;
    }
    uiStore.closeTaskforceDrawer();
  }, [uiStore, handleClose]);

  const handleSelectTaskforce = useCallback((taskforceId: string | null) => {
    uiStore.openTaskforceDrawer(taskforceId);
  }, [uiStore]);

  const handleMarkTaskforceSeen = useCallback((connectionId: string | null, taskforceId: string, seq: number) => {
    const scopedKey = `${connectionId ?? ""}::${taskforceId}`;
    setSeenTaskforceSeq((prev) => {
      if ((prev[scopedKey] ?? 0) >= seq) return prev;
      return { ...prev, [scopedKey]: seq };
    });
    onMarkTaskforceSeen?.({ connectionId, taskforceId, seenSeq: seq });
  }, [onMarkTaskforceSeen]);

  const activeConnId = activeServer?.id ?? ui.connectionId ?? "";
  const hasTaskforceActivity = useMemo(
    () => taskforces.some((tf) => {
      const scopedKey = `${activeConnId}::${tf.id}`;
      return tf.judging.length > 0 || tf.lastSeq > (seenTaskforceSeq[scopedKey] ?? 0);
    }),
    [taskforces, seenTaskforceSeq, activeConnId],
  );

  const handleOpenObjectiveFromQueue = useCallback((targetCommodoreId: string, objectiveId: string, connectionId: string) => {
    const snap = uiStore.get();
    if (snap.commodoreId !== targetCommodoreId || (activeServer?.id ?? snap.connectionId) !== connectionId) {
      onSelectCommodore(targetCommodoreId, null, connectionId);
    }
    uiStore.openObjectiveDrawer(objectiveId);
  }, [uiStore, activeServer, onSelectCommodore]);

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
          data-open-mode={ui.openMode}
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
              locale={effectiveLocale}
              platform={platform}
              searchOpen={searchOpen}
              onCloseSearch={() => setSearchOpen(false)}
              containerRef={shellRef}
              openExternal={openExternal}
              onToggleAttentionQueue={handleToggleAttentionQueue}
              onToggleTaskforceDrawer={handleToggleTaskforceDrawer}
              onSelectTaskforce={handleSelectTaskforce}
              hasTaskforceActivity={hasTaskforceActivity}
              onSelectObjective={handleSelectObjective}
              onOpenObjective={handleOpenObjectiveFromQueue}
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
          {ui.open && ui.attentionQueueOpen ? (
            <CompanionAttentionQueue
              connectionMetaById={ui.connectionMetaById}
              approvalStore={approvalStore}
              rosterStore={rosterStore}
              locale={effectiveLocale}
              platform={platform}
              onClose={handleCloseAttentionQueue}
              onSelectCommodore={(cid, label, connId) => onSelectCommodore(cid, label, connId)}
              onOpenObjective={handleOpenObjectiveFromQueue}
            />
          ) : null}
          {ui.open && ui.taskforceDrawerOpen ? (
            <CompanionTaskforceSurface
              activeServer={activeServer}
              selectedTaskforceId={ui.selectedTaskforceId}
              seenSeqByKey={seenTaskforceSeq}
              locale={effectiveLocale}
              platform={platform}
              searchOpen={searchOpen}
              onCloseSearch={() => setSearchOpen(false)}
              onSelectTaskforce={handleSelectTaskforce}
              onMarkSeen={handleMarkTaskforceSeen}
              onOpenCommodore={(cid) => onSelectCommodore(cid, null, activeServer?.id ?? ui.connectionId)}
              onOpenObjective={(ownerCid, objId) => handleOpenObjectiveFromQueue(ownerCid, objId, activeServer?.id ?? ui.connectionId ?? "")}
              onClose={handleCloseTaskforceDrawer}
            />
          ) : null}
          <QuotaSignInHost />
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
  locale,
  platform,
  searchOpen,
  onCloseSearch,
  containerRef,
  openExternal,
  onToggleAttentionQueue,
  onToggleTaskforceDrawer,
  onSelectTaskforce,
  hasTaskforceActivity,
  onSelectObjective,
  onOpenObjective,
  onCloseObjectiveDrawer,
  onClose,
  onOpenMainWindow,
  onSelectCommodore,
}: {
  readonly store: ServerStore;
  readonly approvalStore: CompanionApprovalStore;
  readonly rosterStore: CompanionMultiServerRosterStore;
  readonly ui: CompanionUiSnapshot;
  readonly locale: CompanionChatLocale;
  readonly platform: CompanionChatPlatform;
  readonly searchOpen: boolean;
  readonly onCloseSearch: () => void;
  readonly containerRef: { readonly current: HTMLElement | null };
  readonly openExternal: (url: string) => void;
  readonly onToggleAttentionQueue: () => void;
  readonly onToggleTaskforceDrawer: () => void;
  readonly onSelectTaskforce: (taskforceId: string) => void;
  readonly hasTaskforceActivity: boolean;
  readonly onSelectObjective: (objectiveId: string | null) => void;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string, connectionId: string) => void;
  readonly onCloseObjectiveDrawer: () => void;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null, objectiveId?: string | null, connectionId?: string | null, screen?: DesktopCompanionMainWindowScreen) => void) | null;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null, connectionId?: string | null) => void;
}) {
  const status = useSlotValue(store.connection.status);
  const strings = companionStrings(locale);
  // Keep the active commodore conversation mounted across hide/show cycles of the hidden chat window
  // so repeated open/close does not churn ~450 DOM nodes and React non-delegated listeners (P1).
  const retainedRef = useRef<{ readonly serverId: string; readonly commodoreId: string; readonly displayLabel: string | null } | null>(null);
  if (ui.open && ui.commodoreId !== null) {
    retainedRef.current = { serverId: store.id, commodoreId: ui.commodoreId, displayLabel: ui.displayLabel };
  } else if (retainedRef.current !== null && retainedRef.current.serverId !== store.id) {
    retainedRef.current = null;
  }
  const effectiveCommodoreId = ui.open && ui.commodoreId !== null
    ? ui.commodoreId
    : (retainedRef.current?.commodoreId ?? null);
  const effectiveDisplayLabel = ui.open && ui.commodoreId !== null
    ? ui.displayLabel
    : (retainedRef.current?.displayLabel ?? null);

  if (effectiveCommodoreId === null) {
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

  if (status === "connecting" && readCommodore(effectiveCommodoreId, store).view === null) {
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
      key={`${store.id}::${effectiveCommodoreId}`}
      store={store}
      connectionMetaById={ui.connectionMetaById}
      approvalStore={approvalStore}
      rosterStore={rosterStore}
      commodoreId={effectiveCommodoreId}
      displayLabel={effectiveDisplayLabel}
      openAsk={ui.openAsk}
      openMode={ui.openMode}
      chatOpen={ui.open}
      selectionNonce={ui.selectionNonce}
      locale={locale}
      platform={platform}
      searchOpen={searchOpen}
      onCloseSearch={onCloseSearch}
      connection={ui.connection}
      serverStatus={status}
      objectiveDrawerOpen={ui.objectiveDrawerOpen}
      selectedObjectiveId={ui.selectedObjectiveId}
      attentionQueueOpen={ui.attentionQueueOpen}
      taskforceDrawerOpen={ui.taskforceDrawerOpen}
      hasTaskforceActivity={hasTaskforceActivity}
      containerRef={containerRef}
      openExternal={openExternal}
      onToggleAttentionQueue={onToggleAttentionQueue}
      onToggleTaskforceDrawer={onToggleTaskforceDrawer}
      onSelectTaskforce={onSelectTaskforce}
      onSelectObjective={onSelectObjective}
      onOpenObjective={onOpenObjective}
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

  // Hydrate commodore lists and approvals across all allowed servers and maintain lightweight
  // background SSE streams for inactive Remote/WSL servers (D2 / BUG-2 fix).
  const watchedStoreCleanups = new Map<string, () => void>();
  const backgroundSseCleanups = new Map<string, () => void>();

  const attachBackgroundSse = (store: ServerStore): (() => void) => {
    let stream: ServerEventStream | null = null;
    let streamOffs: Array<() => void> = [];
    let closed = false;

    const closeStream = (): void => {
      for (const off of streamOffs) {
        try { off(); } catch { /* ignore */ }
      }
      streamOffs = [];
      if (stream) {
        try { stream.close(); } catch { /* ignore */ }
        stream = null;
      }
    };

    const ensureStream = (): void => {
      if (closed) return;
      const status = store.connection.status.get();
      if (status !== "open" && status !== "reconnecting") {
        closeStream();
        return;
      }
      if (stream) return;
      const nextStream = store.connection.events("/api/v1/objectives/events");
      stream = nextStream;

      const onJson = (channel: string, handler: (payload: unknown) => void): void => {
        streamOffs.push(
          nextStream.on(channel, (rawData) => {
            if (closed || stream !== nextStream) return;
            try {
              handler(JSON.parse(rawData));
            } catch {
              /* ignore malformed frames */
            }
          }),
        );
      };

      onJson("commodore", (payload) => rosterStore.applyCommodoreEvent(store, payload));
      onJson("objectives:objective", (payload) => rosterStore.applyObjectiveEvent(store, payload));
      onJson(APPROVAL_CHANNEL, (payload) => approvalStore.applySnapshotFor(store.id, payload));
      streamOffs.push(
        nextStream.on(APPROVAL_NOTICE_CHANNEL, () => {
          if (!closed && stream === nextStream) approvalStore.fetchFor(store);
        }),
      );
      for (const ev of ["registered", "forgotten", "restored", "updated"] as const) {
        streamOffs.push(
          nextStream.on(`theater:${ev}`, () => {
            if (!closed && stream === nextStream) rosterStore.fetchFor(store);
          }),
        );
      }
    };

    const offStatus = store.subscribeStatus(() => ensureStream());
    ensureStream();

    return () => {
      closed = true;
      offStatus();
      closeStream();
    };
  };

  let lastActiveServerId: string | null = null;
  const syncBackgroundSse = (): void => {
    const stores = serverRegistry.all.get();
    const activeId = activeServerController.active()?.id ?? serverRegistry.activeId.get();
    const prevActiveId = lastActiveServerId;
    lastActiveServerId = activeId;
    const desiredBgIds = new Set(stores.filter((s) => s.id !== activeId).map((s) => s.id));
    for (const [id, cleanup] of [...backgroundSseCleanups.entries()]) {
      if (!desiredBgIds.has(id)) {
        cleanup();
        backgroundSseCleanups.delete(id);
      }
    }
    for (const store of stores) {
      if (store.id === activeId) continue;
      if (backgroundSseCleanups.has(store.id)) continue;
      backgroundSseCleanups.set(store.id, attachBackgroundSse(store));
      if (prevActiveId !== null && prevActiveId === store.id) {
        rosterStore.fetchFor(store);
        approvalStore.fetchFor(store);
      }
    }
  };

  const hydrateObjectiveRecordsForStore = (store: ServerStore): void => {
    void fetchObjectiveRecords(null, undefined, store)
      .then((records) => {
        hydrateServerObjectiveRecords(store, records);
      })
      .catch(() => undefined);
  };

  const syncWatchedServers = (): void => {
    const stores = serverRegistry.all.get();
    const present = new Set(stores.map((s) => s.id));
    for (const [id, off] of [...watchedStoreCleanups.entries()]) {
      if (!present.has(id)) {
        off();
        watchedStoreCleanups.delete(id);
        rosterStore.clearServer(id);
      }
    }
    for (const store of stores) {
      if (watchedStoreCleanups.has(store.id)) continue;
      const onStatus = (): void => {
        if (store.connection.status.get() === "open") {
          void refreshCommodoreList(store).catch(() => undefined);
          rosterStore.fetchFor(store);
          approvalStore.fetchFor(store);
          hydrateObjectiveRecordsForStore(store);
          void ensureDisplaySettingsLoaded().catch(() => undefined);
          void loadGlobalSettings(undefined, store).catch(() => undefined);
        }
      };
      const off = store.subscribeStatus(() => onStatus());
      watchedStoreCleanups.set(store.id, off);
      onStatus();
    }
    syncBackgroundSse();
  };
  cleanups.push(() => {
    for (const cleanup of backgroundSseCleanups.values()) cleanup();
    backgroundSseCleanups.clear();
    for (const off of watchedStoreCleanups.values()) off();
    watchedStoreCleanups.clear();
  });
  cleanups.push(serverRegistry.all.subscribe(syncWatchedServers));
  cleanups.push(serverRegistry.activeId.subscribe(syncBackgroundSse));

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
        approvalStore.fetchFor(store);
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

  const baseCaps = createClientCapabilities(() => undefined, activeServerController);
  const consoleEvents = {
    subscribe: (channel: string, onEvent: (payload: unknown) => void) => sseHub.subscribe(channel, onEvent),
    onReconnect: (listener: () => void) => sseHub.onReconnect(listener),
  };

  const companionModels = {
    read: (target: ModelRosterTarget) => readModelRoster(target),
    load: (target: ModelRosterTarget) => loadModelRoster(target),
    subscribe: (listener: () => void) => subscribeModelRoster(listener),
    refresh: () => refreshModelRoster(),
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
          const targetId = typeof params?.commodoreId === "string" && params.commodoreId.trim().length > 0
            ? params.commodoreId.trim()
            : null;
          if (targetId) {
            const activeConnId = activeServerController.active()?.id ?? uiStore.get().connectionId;
            const listed = readCommodoreList().find((row) => row.commodoreId === targetId);
            const label = listed?.alias?.trim() || listed?.label?.trim() || null;
            handleSelectCommodore(targetId, label, activeConnId);
          }
        }
        return openConversationSurface(surfaceId, params);
      },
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
    tasksList: { List: CompanionContextRailGoalsList },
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
    models: companionModels,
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
  cleanups.push(connectCommodoreConversation(commodoreDeps.conversation));
  cleanups.push(installTaskforces(commodoreDeps));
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
  cleanups.push(registerCommodoreContextRail());
  cleanups.push(registerObjectiveContextRail());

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
        <GroupClusterProvider value={objectivesClusterSource}>
          <ScreenPopupLayerProvider screenRoot={root} target="console-area">
            <CompanionChatApp
              uiStore={uiStore}
              sseHub={sseHub}
              approvalStore={approvalStore}
              rosterStore={rosterStore}
              platform={options.platform ?? "unknown"}
              openExternal={(url) => slots.shell.openExternal(url)}
              onClose={options.onClose}
              onOpenMainWindow={options.onOpenMainWindow ?? null}
              onSelectCommodore={handleSelectCommodore}
              onCycleAttention={options.onCycleAttention ?? null}
              onOpenAttentionQueue={options.onOpenAttentionQueue ?? null}
              onMarkTaskforceSeen={options.onMarkTaskforceSeen ?? null}
              {...(options.initialSeenTaskforceSeq ? { initialSeenTaskforceSeq: options.initialSeenTaskforceSeq } : {})}
            />
          </ScreenPopupLayerProvider>
        </GroupClusterProvider>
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
      const normalized = normalizeLocale(locale);
      setDeviceLocale(normalized, storage);
      uiStore.setLocale(normalized);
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
