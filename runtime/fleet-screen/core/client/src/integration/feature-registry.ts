import { createSettingsDocumentApi } from "../../../../features/settings/client/document-api.js";
import { createObjectivesClient, objectivesCommodoreBoard } from "../../../../features/objectives/client/index.js";
import { createCommodoreClient } from "../../../../features/commodore/client/index.js";
import { createAdmiralClient } from "../../../../features/admiral/client/index.js";
import { consoleExecution, installConsoleExecution } from "./execution.js";
import type { ClientFeatureDescriptor } from "../../../../features/workbench/shared/feature-surfaces.js";
import type { PaneDescriptor } from "../../../../features/workbench/shared/pane.js";
import type { TheaterContribution } from "../../../../features/workbench/shared/surface-contracts.js";
import {
  FeatureRegistryProvider,
  combineClusterSources,
  conversationSurfaceInboxSectionId,
  objectiveRecordClusterId,
  useProvidedFeatureRegistry,
  type FeatureRegistry,
  type ResolvedConversationSurface,
  type ResolvedRailEntry,
} from "./feature-registry-context.js";
import { quotaClient, installQuotaClient } from "../../../../features/quota/client/index.js";
import { TasksCommanderList } from "../../../../features/objectives/client/commanders/commander-tasks-list.js";
import { openCommanderConversation } from "../../../../features/objectives/client/commanders/commander-navigation.js";
import { currentAvatarFuzz } from "../../../../features/character/portrait/mongle-renderer.js";
import { setZoneCommodore } from "../../../../features/commodore/client/commodore-list.js";
import { findAnyObjective } from "../../../../features/objectives/client/objectives-state.js";
import { fleetFeedFeature, installFleetFeed } from "../../../../features/fleet-feed/client/surface.js";
import { TASKFORCE_SURFACE_ID } from "../../../../features/commodore/client/taskforce/taskforce.js";
import { getDisplaySettingsStoreState } from "../../../../features/settings/client/global-settings-store.js";
import { createTheWorldClient } from "../../../../features/the-world/client/index.js";
import { onWorldExitToConsole } from "../../../../features/the-world/client/world-store.js";
import {
  clearCommandBoardWorldReturn,
  restoreCommandBoardFromWorld,
  suspendCommandBoardForWorld,
} from "../../../../features/flow/client/command-board-store.js";
import { getConversationSubject } from "../../../../features/workbench/client/conversation/conversation-slots.js";
import { getConversationSurface } from "../../../../features/workbench/client/conversation/conversation-surface-store.js";
import { closeStageView } from "../../../../features/workbench/client/conversation/stage-view-store.js";
import { getConversationMachine } from "../runtime/conversation-machine.js";
import { findServer, getFleetLead } from "../runtime/fleet.js";
import { getScreenSlots } from "../runtime/screen-runtime.js";
import { keepFleetRosters } from "./fleet-machines.js";
import { createFleetClusters, createFleetCommodoreHost, createWorldFleetPort, homeOfObjective, installWorldFleet, readFleetCommodores, readFleetObjectiveRecords, readFleetObjectiveRuntime, sendToWorldCommodore, sendToWorldObjective, subscribeFleetCommodores, subscribeFleetObjectiveRecords } from "./world-fleet.js";
import { getServerConsoleState } from "./store.js";
import { getViewedCommodoreId } from "./viewed-theater.js";
import { MobileCommodoreSessions, useMobileCommodoreAttentionCount } from "../chrome/mobile/mobile-commodore-sessions.js";
import { openCommodoreDeleteSheet, openCommodoreLookSheet } from "../chrome/mobile/mobile-sheet-host.js";

export {
  FeatureRegistryProvider,
  combineClusterSources,
  conversationSurfaceInboxSectionId,
  objectiveRecordClusterId,
  type FeatureRegistry,
  type ResolvedConversationSurface,
  type ResolvedRailEntry,
};

let built: FeatureRegistry | null = null;
/** 처음 쓸 때 만든다. 기능끼리 서로 가져와도 모듈을 읽는 순서에 걸리지 않는다. */
const builtInRegistry = (): FeatureRegistry => built ??= createFeatureRegistry([quotaClient]);

export async function loadFeatureRegistry(): Promise<FeatureRegistry> {
  return builtInRegistry();
}

export function useFeatureRegistry(): FeatureRegistry {
  return useProvidedFeatureRegistry() ?? builtInRegistry();
}

function createFeatureRegistry(plugins: readonly ClientFeatureDescriptor[]): FeatureRegistry {
  const admiral = createAdmiralClient();
  const commodore = createCommodoreClient(objectivesCommodoreBoard);
  const objectives = createObjectivesClient(commodore.host);
  const baseProviders: readonly ClientFeatureDescriptor[] = [consoleExecution, commodore.plugin, fleetFeedFeature, ...plugins, objectives.surface];
  const objectiveRecordClusters = combineClusterSources(
    baseProviders.flatMap((plugin) => (plugin.objectiveRecordClusters ? [{ pluginId: plugin.id ?? "core", source: plugin.objectiveRecordClusters }] : [])),
  );
  let resolvedTheaterContributions: readonly TheaterContribution[] = [];
  const fleetClusters = createFleetClusters(objectiveRecordClusters);
  const activeObjectiveId = (): string | null => getServerConsoleState(getConversationMachine()).activeObjectiveId;
  const theWorld = createTheWorldClient({
    fleet: createWorldFleetPort(fleetClusters),
    commodore: createFleetCommodoreHost(commodore.host),
    readCommodores: readFleetCommodores,
    subscribeCommodores: subscribeFleetCommodores,
    clusters: fleetClusters,
    readObjectiveRecords: readFleetObjectiveRecords,
    readOwnObjectiveRuntime: readFleetObjectiveRuntime,
    subscribeObjectiveRecords: subscribeFleetObjectiveRecords,
    getViewedCommodoreId,
    getActiveObjectiveId: activeObjectiveId,
    getViewedObjectiveId: () => {
      const surface = getConversationSurface();
      if (surface !== null) {
        return typeof surface.params.objectiveId === "string" ? surface.params.objectiveId : null;
      }
      return activeObjectiveId() ?? getConversationSubject()?.id ?? null;
    },
    getActiveTaskforceId: () => {
      const surface = getConversationSurface();
      return surface?.surfaceId === TASKFORCE_SURFACE_ID && typeof surface.params.taskforceId === "string"
        ? surface.params.taskforceId
        : null;
    },
    // 더 월드는 GPU를 적극 쓰는 3D 모드이므로 콘솔의 '움직임 — 절약' 설정 영향을 받지 않는다.
    // 대신 OS 접근성 설정(prefers-reduced-motion)만 반영해 카메라 공전·추격·워프 등 모든 소비자에서 접근성을 일관 보존한다.
    isReducedMotion: () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    isLowerUnfocusedFrameRate: () => getDisplaySettingsStoreState().state?.motion !== "smooth",
    getAvatarFuzz: currentAvatarFuzz,
    openCommodoreInConsole: (commodoreId, options) => {
      clearCommandBoardWorldReturn();
      commodore.host.open(commodoreId, options);
    },
    openObjectiveInConsole: (commodoreId, objectiveId) => {
      clearCommandBoardWorldReturn();
      const server = homeOfObjective(objectiveId);
      const resolvedCommodoreId =
        commodoreId
        || findAnyObjective(objectiveId, server)?.commodoreId
        || getServerConsoleState(server).objectiveRecords.find((record) => record.id === objectiveId)?.commodoreId
        || "";
      if (resolvedCommodoreId) setZoneCommodore(resolvedCommodoreId);
      openCommanderConversation(resolvedCommodoreId, objectiveId);
    },
    sendMessageToCommodore: (commodoreId, text) => sendToWorldCommodore(commodore.host, commodoreId, text),
    sendMessageToObjective: sendToWorldObjective,
    closeCommandBoard: () => { suspendCommandBoardForWorld(); closeStageView(); },
    getAssetHost: () => {
      const home = getScreenSlots()?.connections.home;
      const server = home ? findServer(home.id) : null;
      return server?.isOpen() ? server : getFleetLead();
    },
    loadBridge: async () => {
      const bridge = await import("./world-bridge.js");
      return {
        ensureCommodoreTranscript: bridge.ensureCommodoreTranscript,
        ensureObjectiveTimeline: bridge.ensureObjectiveTimeline,
        readTheaterMetrics: bridge.readTheaterMetrics,
        subscribeTheaterMetrics: bridge.subscribeTheaterMetrics,
        isTheaterMetricsLoading: bridge.isTheaterMetricsLoading,
        ensureTheaterMetrics: bridge.ensureTheaterMetrics,
        useWorldChatFeed: bridge.useWorldChatFeed,
        renderChatMarkdown: bridge.renderChatMarkdown,
        useWorldQuestBoard: bridge.createUseWorldQuestBoard(fleetClusters),
        openCreateCommodore: bridge.openCreateCommodore,
        openApprovals: bridge.openApprovals,
        closeApprovals: bridge.closeApprovals,
        toggleApprovals: bridge.toggleApprovals,
        isApprovalsOpen: bridge.isApprovalsOpen,
        subscribeApprovalsOpen: bridge.subscribeApprovalsOpen,
        getSessionWorkStep: bridge.getSessionWorkStep,
        subscribeSessionWorkSteps: bridge.subscribeSessionWorkSteps,
        answerApproval: bridge.answerApprovalInWorld,
        renderApprovalCard: bridge.renderApprovalCardInWorld,
        renderApprovalDiff: bridge.renderApprovalDiff,
        renderApprovalLifeRing: bridge.renderApprovalLifeRing,
        useWorldTaskforces: bridge.useWorldTaskforces,
        useWorldTaskforceLive: bridge.useWorldTaskforceLive,
        renderTaskforceConversation: bridge.renderTaskforceConversation,
        deleteTaskforceInConsole: bridge.deleteTaskforceInConsole,
        openTaskforceInConsole: bridge.openTaskforceInConsole,
        openCreateTaskforce: bridge.openCreateTaskforce,
        syncSelectedCommodoreInConsole: bridge.syncSelectedCommodoreInConsole,
        syncSelectedTaskforceInConsole: bridge.syncSelectedTaskforceInConsole,
        syncSelectedObjectiveInWorld: bridge.syncSelectedObjectiveInWorld,
        useWorldCommandBoardCounts: bridge.useWorldCommandBoardCounts,
        openCommandBoardInConsole: bridge.openCommandBoardInConsole,
        openObjectiveDetailInConsole: bridge.openObjectiveDetailInConsole,
        clearObjectiveDetailReturn: bridge.clearObjectiveDetailReturnInWorld,
        openCommodoreInboxInConsole: bridge.createOpenCommodoreInboxInConsole(() => resolvedTheaterContributions),
        clearCommodoreInboxReturn: bridge.clearCommodoreInboxReturnInWorld,
        focusCommodoreAsk: bridge.focusCommodoreAskInWorld,
        clearCommodoreAskFocus: bridge.clearCommodoreAskFocusInWorld,
        useCommodoreOnline: bridge.useCommodoreOnlineInWorld,
        useWorldObjectiveSnapshots: bridge.useWorldObjectiveSnapshots,
        useObjectiveReadWatermarks: bridge.useObjectiveReadWatermarks,
        readTrophyVillageRollups: bridge.readTrophyVillageRollups,
        subscribeTrophyObjectives: bridge.subscribeTrophyObjectives,
        ensureFinishedObjectivesForCommodores: bridge.ensureFinishedObjectivesForCommodores,
        adoptObjectiveFollowup: bridge.adoptObjectiveFollowupInWorld,
        discardObjectiveFollowup: bridge.discardObjectiveFollowupInWorld,
        retryObjectiveFollowup: bridge.retryObjectiveFollowupInWorld,
        renderFollowupDiscardButton: bridge.renderFollowupDiscardButtonInWorld,
        renderFollowupBatchResults: bridge.renderFollowupBatchResultsInWorld,
        renderEvidencePreview: bridge.renderEvidencePreviewInWorld,
        toggleCommodoreRoutine: bridge.toggleCommodoreRoutineInWorld,
        removeCommodoreRoutine: bridge.removeCommodoreRoutineInWorld,
        getCommodoreRoutineSignal: bridge.getCommodoreRoutineSignal,
        useAllCommodoreMemories: bridge.useAllCommodoreMemoriesInWorld,
        refreshCommodoreMemories: bridge.refreshCommodoreMemoriesInWorld,
        consolidateCommodoreMemory: bridge.consolidateCommodoreMemoryInWorld,
        fillCommodoreChatDraft: bridge.fillCommodoreChatDraftInWorld,
        hasCommodoreChatDraft: bridge.hasCommodoreChatDraftInWorld,
        subscribeCommodoreChatDraft: bridge.subscribeCommodoreChatDraftInWorld,
        renderActorConversation: bridge.renderActorConversation,
        useObjectiveSummary: bridge.useObjectiveSummaryInWorld,
        resolveObjectiveCommodoreId: bridge.resolveObjectiveCommodoreIdInWorld,
        renderCommodoreAsks: bridge.renderCommodoreAsks,
        useWorldAdmiralLive: bridge.useWorldAdmiralLive,
        renderAdmiralConversation: bridge.renderAdmiralConversation,
        sendMessageToAdmiral: bridge.sendMessageToAdmiralInWorld,
        answerAdmiralDelegatedAsk: bridge.answerAdmiralDelegatedAskInWorld,
        focusAdmiralDelegatedAsk: bridge.focusAdmiralDelegatedAskInWorld,
        acknowledgeAdmiral: bridge.acknowledgeAdmiralInWorld,
        openAdmiralInConsole: bridge.openAdmiralInConsole,
        formatErrorReason: bridge.formatWorldErrorReason,
      };
    },
  });
  const providers: readonly ClientFeatureDescriptor[] = [...baseProviders, theWorld.descriptor];
  // id는 기능 id를 붙이지 않고 그대로 쓴다. 겹치면 먼저 등록된 쪽이 이기고 아래 경고로 드러난다.
  const railEntryIds = new Set<string>();
  const railEntries: ResolvedRailEntry[] = [];
  const paneIds = new Set<string>();
  const panes: PaneDescriptor[] = [];
  for (const plugin of providers) {
    for (const entry of plugin.railEntries ?? []) {
      if (railEntryIds.has(entry.id)) {
        console.warn(`Skipping rail entry with duplicate id: ${entry.id}`);
        continue;
      }
      railEntryIds.add(entry.id);
      railEntries.push({ ...entry, pluginId: plugin.id ?? "core" });
    }
    for (const pane of plugin.panes ?? []) {
      if (paneIds.has(pane.id)) {
        console.warn(`Skipping pane with duplicate id: ${pane.id}`);
        continue;
      }
      paneIds.add(pane.id);
      panes.push(pane);
    }
  }
  resolvedTheaterContributions = providers.flatMap((plugin) => (plugin.theaterContributions ?? []).map((descriptor) => ({
    ...descriptor,
    id: `${plugin.id}:${descriptor.id}`,
  })));
  return {
    install(deps) {
      const cleanups = [
        onWorldExitToConsole(() => { restoreCommandBoardFromWorld(); }),
        keepFleetRosters(),
        installWorldFleet(async (server) => (await import("./world-bridge.js")).ensureMachineMetrics(server)),
        installConsoleExecution(deps),
        admiral.install({ models: deps.models }),
        commodore.install({ chat: deps.chat, rail: deps.rail, consoleEvents: deps.consoleEvents, consoleState: deps.consoleState, models: deps.models, conversation: deps.conversation, theaterInbox: deps.theaterInbox, objectiveRecords: deps.objectiveRecords, navigate: deps.navigate, mobileSessions: { List: MobileCommodoreSessions, useAttentionCount: useMobileCommodoreAttentionCount }, mobileActions: { delete: openCommodoreDeleteSheet, editLook: ({ commodoreId, label, alias }) => openCommodoreLookSheet(commodoreId, label, alias) }, tasksList: { List: TasksCommanderList }, worldRoundtable: { openTaskforce: theWorld.enterTaskforceRoundtable } }),
        objectives.install({ consoleState: deps.consoleState, objectiveRecords: deps.objectiveRecords, rail: deps.rail, conversation: deps.conversation }),
        installFleetFeed({ conversation: deps.conversation }),
        installQuotaClient({ settings: createSettingsDocumentApi("/api/v1/settings/quota") }),
      ];
      return () => { for (const cleanup of cleanups.reverse()) cleanup(); };
    },
    objectives,
    theWorld,
    commodore: commodore.host,
    providers,
    persistentComponents: providers.flatMap((plugin) => plugin.persistentComponents ?? []),
    conversationSurfaces: providers.flatMap((plugin) => (plugin.conversationSurfaces ?? []).map((descriptor) => ({ ...descriptor, pluginId: plugin.id ?? undefined }))),
    objectiveRecordKinds: providers.flatMap((plugin) => plugin.objectiveRecordKinds ?? []),
    settingsSections: providers.flatMap((plugin) => plugin.settingsSections ?? []),
    notificationKinds: providers.flatMap((plugin) => plugin.notificationKinds ?? []),
    railEntries,
    panes,
    sidebarTopEntries: [theWorld.descriptor, ...baseProviders].flatMap((plugin) => (plugin.sidebarTopEntries ?? []).map((descriptor) => ({ ...descriptor, id: `${plugin.id}:${descriptor.id}` }))),
    stageViews: providers.flatMap((plugin) => plugin.stageViews ?? []),
    composerTopEntries: providers.flatMap((plugin) => (plugin.composerTopEntries ?? []).map((descriptor) => ({ ...descriptor, id: `${plugin.id}:${descriptor.id}` }))),
    theaterContributions: resolvedTheaterContributions,
    theaterInboxSections: providers.flatMap((plugin) => (plugin.theaterInboxSections ?? []).map((descriptor) => ({
      ...descriptor,
      id: `${plugin.id}:${descriptor.id}`,
    }))),
    objectiveRecordClusters,
  };
}
