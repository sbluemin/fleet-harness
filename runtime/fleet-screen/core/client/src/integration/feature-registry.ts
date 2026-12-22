import { createSettingsDocumentApi } from "../../../../features/settings/client/document-api.js";
import { createObjectivesClient, objectivesCommodoreBoard } from "../../../../features/objectives/client/index.js";
import { createCommodoreClient } from "../../../../features/commodore/client/index.js";
import { ADMIRAL_SURFACE_ID, createAdmiralClient } from "../../../../features/admiral/client/index.js";
import { consoleExecution, installConsoleExecution } from "./execution.js";
import { useMemo } from "react";
import type { ExpandedSurfaceDescriptor } from "../../../../features/workspace/shared/expanded-surface.js";
import type { ClientFeatureDescriptor } from "../../../../features/workspace/shared/feature-surfaces.js";
import type { PaneDescriptor } from "../../../../features/workspace/shared/pane.js";
import type { RailPanelDescriptor } from "../../../../features/workspace/shared/rail.js";
import type { StageViewDescriptor, TheaterContribution } from "../../../../features/workspace/shared/surface-contracts.js";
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
import { TasksCommanderList } from "../../../../features/workspace/client/commander-tab/commander-tasks-list.js";
import { openCommanderConversation } from "../../../../features/workspace/client/commander-tab/commander-navigation.js";
import { currentAvatarFuzz } from "../../../../features/workspace/client/components/mongle-3d-renderer.js";
import { readCommodoreList, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { setZoneCommodore } from "../../../../features/commodore/client/commodore-list.js";
import { findAnyObjective } from "../../../../features/objectives/client/objectives-state.js";
import { TASKFORCE_SURFACE_ID } from "../../../../features/commodore/client/taskforce/taskforce.js";
import { getDisplaySettingsStoreState, getGlobalSettingsStoreState, subscribe as subscribeGlobalSettings } from "../../../../features/settings/client/global-settings-store.js";
import { createTheWorldClient } from "../../../../features/the-world/client/index.js";
import { onWorldExitToConsole, unloadAllTheWorlds } from "../../../../features/the-world/client/world-store.js";
import {
  clearCommandBoardWorldReturn,
  isCommandBoardOpen,
  restoreCommandBoardFromWorld,
  suspendCommandBoardForWorld,
} from "../../../../features/workspace/client/command-board/command-board-store.js";
import { getConversationSurface } from "../../../../features/workspace/client/conversation/conversation-surface-store.js";
import { closeStageView, getActiveStageViewId } from "../../../../features/workspace/client/conversation/stage-view-store.js";
import { getState, subscribe } from "./store.js";
import { getViewedCommodoreId } from "./viewed-theater.js";
import {
  isCompanionEntryGuidePending,
  markCompanionEntryGuideSeen,
  subscribeCompanionEntryGuide,
} from "../runtime/companion-entry-guide.js";
import { getScreenSlots, subscribeScreenRuntimeHost } from "../runtime/screen-runtime.js";
const builtInPlugins = [quotaClient];
import { expandedPaneSurface } from "../chrome/pane/expanded-pane-surface.js";

export {
  FeatureRegistryProvider,
  combineClusterSources,
  conversationSurfaceInboxSectionId,
  objectiveRecordClusterId,
  type FeatureRegistry,
  type ResolvedConversationSurface,
  type ResolvedRailEntry,
};

// 모듈 평가 때 createFeatureRegistry 가 돈다 — 그 안에서 읽는 상수는 이 줄보다 위에 있어야 한다(TDZ).
const EMPTY_FEATURE_REGISTRY: FeatureRegistry = createFeatureRegistry(builtInPlugins);

export async function loadFeatureRegistry(): Promise<FeatureRegistry> {
  return EMPTY_FEATURE_REGISTRY;
}

export function useFeatureRegistry(): FeatureRegistry {
  return useProvidedFeatureRegistry() ?? EMPTY_FEATURE_REGISTRY;
}

function createFeatureRegistry(plugins: readonly ClientFeatureDescriptor[]): FeatureRegistry {
  const admiral = createAdmiralClient();
  const commodore = createCommodoreClient(objectivesCommodoreBoard);
  const objectives = createObjectivesClient(commodore.host);
  const baseProviders: readonly ClientFeatureDescriptor[] = [consoleExecution, commodore.plugin, ...plugins, objectives.surface];
  const objectiveRecordClusters = combineClusterSources(
    baseProviders.flatMap((plugin) => (plugin.objectiveRecordClusters ? [{ pluginId: plugin.id ?? "core", source: plugin.objectiveRecordClusters }] : [])),
  );
  let resolvedTheaterContributions: readonly TheaterContribution[] = [];
  const theWorld = createTheWorldClient({
    isEnabled: () => getGlobalSettingsStoreState().state?.experiments.theWorld === true,
    subscribeEnabled: subscribeGlobalSettings,
    commodore: commodore.host,
    readCommodores: readCommodoreList,
    subscribeCommodores: subscribeCommodoreList,
    clusters: objectiveRecordClusters,
    readObjectiveRecords: () => getState().objectiveRecords,
    subscribeObjectiveRecords: subscribe,
    getViewedCommodoreId,
    getActiveObjectiveId: () => getState().activeObjectiveId,
    getViewedObjectiveId: () => {
      const surface = getConversationSurface();
      if (surface !== null) {
        return typeof surface.params.objectiveId === "string" ? surface.params.objectiveId : null;
      }
      return getState().activeObjectiveId;
    },
    getActiveTaskforceId: () => {
      const surface = getConversationSurface();
      return surface?.surfaceId === TASKFORCE_SURFACE_ID && typeof surface.params.taskforceId === "string"
        ? surface.params.taskforceId
        : null;
    },
    isAdmiralSelectedInConsole: () => {
      const surface = getConversationSurface();
      return !isCommandBoardOpen() && getActiveStageViewId() === null && surface?.surfaceId === ADMIRAL_SURFACE_ID;
    },
    // 더 월드는 GPU를 적극 쓰는 3D 모드이므로 콘솔의 '가벼운 모션(lightMotion)' 절전 설정 영향을 받지 않는다.
    // 대신 OS 접근성 설정(prefers-reduced-motion)만 반영해 카메라 공전·추격·워프 등 모든 소비자에서 접근성을 일관 보존한다.
    isReducedMotion: () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    isLowerUnfocusedFrameRate: () => getDisplaySettingsStoreState().state?.lowerUnfocusedFrameRate !== false,
    getAvatarFuzz: currentAvatarFuzz,
    openCommodoreInConsole: (commodoreId, options) => {
      clearCommandBoardWorldReturn();
      commodore.host.open(commodoreId, options);
    },
    openObjectiveInConsole: (commodoreId, objectiveId) => {
      clearCommandBoardWorldReturn();
      const resolvedCommodoreId =
        commodoreId
        || findAnyObjective(objectiveId)?.commodoreId
        || getState().objectiveRecords.find((record) => record.id === objectiveId)?.commodoreId
        || "";
      if (resolvedCommodoreId) setZoneCommodore(resolvedCommodoreId);
      openCommanderConversation(resolvedCommodoreId, objectiveId);
    },
    sendMessageToCommodore: async (commodoreId, text) => {
      if (!commodore.plugin.messageMentionTarget) return { ok: false, error: "unavailable" };
      try {
        if (commodore.host.read(commodoreId).view === null) {
          await commodore.host.load(commodoreId);
        }
        await commodore.plugin.messageMentionTarget(`commodore:${commodoreId}`, text);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    sendMessageToObjective: async (objectiveId, text) => {
      if (!consoleExecution.messageObjective) return { ok: false, error: "unavailable" };
      try {
        await consoleExecution.messageObjective(objectiveId, text);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    closeCommandBoard: () => { suspendCommandBoardForWorld(); closeStageView(); },
    desktopCompanion: {
      isEnabled: () =>
        getGlobalSettingsStoreState().state?.experiments.theWorld === true
        && getScreenSlots()?.shell.companion?.enabled.get() === true,
      subscribeEnabled: (listener) => {
        let unsubSlot: (() => void) | null = null;
        const bind = () => {
          unsubSlot?.();
          unsubSlot = getScreenSlots()?.shell.companion?.enabled.subscribe(listener) ?? null;
        };
        bind();
        const unsubSettings = subscribeGlobalSettings(listener);
        const unsubHost = subscribeScreenRuntimeHost(() => {
          bind();
          listener();
        });
        return () => {
          unsubSlot?.();
          unsubSlot = null;
          unsubSettings();
          unsubHost();
        };
      },
      enter: () => {
        if (getGlobalSettingsStoreState().state?.experiments.theWorld !== true) return;
        markCompanionEntryGuideSeen();
        unloadAllTheWorlds();
        getScreenSlots()?.shell.companion?.enter();
      },
      isEntryGuidePending: isCompanionEntryGuidePending,
      subscribeEntryGuidePending: subscribeCompanionEntryGuide,
      dismissEntryGuide: markCompanionEntryGuideSeen,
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
        useWorldQuestBoard: bridge.createUseWorldQuestBoard(objectiveRecordClusters),
        useActorConversation: bridge.useActorConversation,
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
        syncSelectedAdmiralInConsole: bridge.syncSelectedAdmiralInConsole,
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
        useObjectiveTitle: bridge.useObjectiveTitleInWorld,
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
  const providers: readonly ClientFeatureDescriptor[] = [admiral.descriptor, ...baseProviders, theWorld.descriptor];
  const railPanelIds = new Set<string>();
  const railPanels: RailPanelDescriptor[] = [];
  // 표면 id는 페인 저장소가 쓰는 주소다. rail 패널과 같은 규칙으로 접두 없이 두고
  // 선착순 중복 제거한다 — 접두를 붙이면 플러그인이 자기 지역 id로 부르는 open/close가
  // 승격된 id와 어긋나고, 능력이 플러그인별로 만들어지지 않는 한 그 간극을 메울 수 없다.
  // 대신 계약이 "콘솔 전체에서 유일"을 요구하고, 어긴 기여는 아래 경고로 드러난다.
  const expandedSurfaceIds = new Set<string>();
  const expandedSurfaces: ExpandedSurfaceDescriptor[] = [];
  for (const plugin of providers) {
    for (const surface of plugin.expandedSurfaces ?? []) {
      if (expandedSurfaceIds.has(surface.id)) {
        console.warn(`Skipping expanded surface with duplicate id: ${surface.id}`);
        continue;
      }
      expandedSurfaceIds.add(surface.id);
      expandedSurfaces.push(surface);
    }
  }
  for (const plugin of providers) {
    for (const panel of plugin.railPanels ?? []) {
      if (railPanelIds.has(panel.id)) {
        console.warn(`Skipping rail panel with duplicate id: ${panel.id}`);
        continue;
      }
      railPanelIds.add(panel.id);
      railPanels.push(panel);
    }
  }
  // 새 계약. 엔트리와 페인은 같은 이름공간 규칙을 따른다 — 접두 없이 선착순이며, 옛 패널과
  // id가 겹치면 여기 등록된 쪽이 이긴다(투영은 pane-registry가 그때 버린다).
  const stageViewIds = new Set<string>();
  const stageViews: StageViewDescriptor[] = [];
  for (const plugin of providers) {
    for (const view of plugin.stageViews ?? []) {
      if (stageViewIds.has(view.id)) {
        console.warn(`Skipping stage view with duplicate id: ${view.id}`);
        continue;
      }
      stageViewIds.add(view.id);
      stageViews.push(view);
    }
  }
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
        onWorldExitToConsole((server) => { restoreCommandBoardFromWorld(server); }),
        installConsoleExecution(deps),
        admiral.install({ api: deps.api, consoleEvents: deps.consoleEvents, models: deps.models, conversation: deps.conversation }),
        commodore.install({ chat: deps.chat, rail: deps.rail, api: deps.api, consoleEvents: deps.consoleEvents, consoleState: deps.consoleState, experiments: deps.experiments, models: deps.models, composer: deps.composer, conversation: deps.conversation, theaterInbox: deps.theaterInbox, objectiveRecords: deps.objectiveRecords, navigate: deps.navigate, tasksList: { List: TasksCommanderList }, worldRoundtable: { isEnabled: theWorld.isEnabled, subscribeEnabled: theWorld.subscribeEnabled, openTaskforce: theWorld.enterTaskforceRoundtable } }),
        objectives.install({ api: deps.api, consoleEvents: deps.consoleEvents, consoleState: deps.consoleState, objectiveRecords: deps.objectiveRecords, preferences: deps.preferences, runtime: deps.runtime, rail: deps.rail, conversation: deps.conversation, models: deps.models, navigate: deps.navigate, navigation: deps.navigation, composer: deps.composer, surfaces: deps.surfaces, notifications: deps.notifications, worldObjective: { isEnabled: theWorld.isEnabled, subscribeEnabled: theWorld.subscribeEnabled, openObjective: theWorld.enterObjectiveQuest } }),
        installQuotaClient({ api: deps.api, settings: createSettingsDocumentApi("/api/v1/settings/quota") }),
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
    railPanels,
    railEntries,
    panes,
    floatingWidgets: providers.flatMap((plugin) => (plugin.floatingWidgets ?? []).map((descriptor) => ({
      ...descriptor,
      id: `${plugin.id}:${descriptor.id}`,
    }))),
    commandBandEntries: providers.flatMap((plugin) => (plugin.commandBandEntries ?? []).map((descriptor) => ({
      ...descriptor,
      id: `${plugin.id}:${descriptor.id}`,
    }))),
    sidebarTopEntries: [admiral.descriptor, theWorld.descriptor, ...baseProviders].flatMap((plugin) => (plugin.sidebarTopEntries ?? []).map((descriptor) => ({ ...descriptor, id: `${plugin.id}:${descriptor.id}` }))),
    stageViews,
    sidebarFooterEntries: providers.flatMap((plugin) => (plugin.sidebarFooterEntries ?? []).map((descriptor) => ({ ...descriptor, id: `${plugin.id}:${descriptor.id}` }))),
    composerTopEntries: providers.flatMap((plugin) => (plugin.composerTopEntries ?? []).map((descriptor) => ({ ...descriptor, id: `${plugin.id}:${descriptor.id}` }))),
    expandedSurfaces,
    objectiveRecordCaptionContributions: providers.flatMap((plugin) => (plugin.objectiveRecordCaptionContributions ?? []).map((descriptor) => ({
      ...descriptor,
      id: `${plugin.id}:${descriptor.id}`,
    }))),
    theaterContributions: resolvedTheaterContributions,
    theaterInboxSections: providers.flatMap((plugin) => (plugin.theaterInboxSections ?? []).map((descriptor) => ({
      ...descriptor,
      id: `${plugin.id}:${descriptor.id}`,
    }))),
    archiveSections: providers.flatMap((plugin) => (plugin.archiveSections ?? []).map((descriptor) => ({
      ...descriptor,
      id: `${plugin.id}:${descriptor.id}`,
    }))),
    objectiveRecordClusters,
  };
}
/** 표면 id → 서술자. 레이어가 페인마다 조회하므로 배열이 아니라 맵으로 준다. */
export function useExpandedSurfaceDescriptors(): ReadonlyMap<string, ExpandedSurfaceDescriptor> {
  const { expandedSurfaces } = useFeatureRegistry();
  return useMemo(
    // 페인 호스트는 코어 기여다 — 어떤 detail 페인이든 확대할 수 있게 하는 공통 표면이라,
    // 플러그인마다 자기 확대 표면을 만들 필요를 없앤다.
    () => new Map([expandedPaneSurface, ...expandedSurfaces].map((descriptor) => [descriptor.id, descriptor])),
    [expandedSurfaces],
  );
}
