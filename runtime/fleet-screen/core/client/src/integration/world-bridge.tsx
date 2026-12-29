import { objectiveProgress } from "@fleet-console/protocol/features/objectives/shared/types";
import { readObjectiveLaunch } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type { ConsoleLocale, LocalizedText } from "@fleet-console/i18n";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useConsoleState } from "../hooks/use-store.js";
import { useOptionalActiveServerStore } from "../runtime/screen-context.js";
import { subscribeServerRouteSwitch } from "../runtime/server-route.js";
import { createServerBucket, getActiveServer, requestServer } from "../runtime/server-bucket.js";
import { getFleetLead, useFleetLead } from "../runtime/fleet-lead.js";
import { ServerScope } from "../runtime/server-scope.js";
import type { ServerStore } from "../runtime/server-store.js";
import { isServerLive } from "../runtime/server-watch.js";
import { serverOfObjective, standOn } from "./fleet-machines.js";
import {
  MachineStage, readFleetCommodores, readFleetObjectiveRecords, reachableMachines,
  subscribeEveryMachine, subscribeFleetCommodores, subscribeWorldMachines, worldMachines,
} from "./world-fleet.js";
import type { ObjectiveRecord } from "./types.js";

import type { AdmiralTranscriptEntry } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { referencePlainText } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { AdmiralActivityPanel } from "../../../../features/admiral/client/admiral-activity-panel.js";
import { AdmiralConversationBody } from "../../../../features/admiral/client/admiral-conversation.js";
import { formatAdmiralAttentionReason, getAdmiralT } from "../../../../features/admiral/client/i18n.js";
import {
  AdmiralNavigationContext,
  type AdmiralNavigationOverrides,
} from "../../../../features/admiral/client/admiral-nav-context.js";
import { useAdmiralOpenUIPort } from "../../../../features/admiral/client/openui-ports.js";
import {
  ADMIRAL_SURFACE_ID,
  acknowledgeAdmiral,
  answerAdmiralAsk,
  focusAdmiralAsk,
  loadAdmiralState,
  loadAdmiralTranscript,
  openAdmiralConversation,
  openAdmiralPlanning,
  readAdmiralSnapshot,
  sendAdmiralMessage,
  useAdmiralSnapshot,
  type AdmiralLiveStream,
} from "../../../../features/admiral/client/admiral-state.js";
import { CommodoreAskCard } from "../../../../features/commodore/client/commodore-ask.js";
import { actionFailureWord, actionWord, errorWord, failureWord, reasonWord } from "../../../../features/commodore/client/commodore-chat.js";
import { CommodoreChatPane } from "../../../../features/commodore/client/commodore-chat-pane.js";
import { CliFailureCard } from "../../../../features/commodore/client/commodore-cli-status.js";
import {
  CommodoreContextRailNavigationContext,
  type CommodoreContextRailNavigation,
} from "../../../../features/commodore/client/commodore-context-rail.js";
import { ShareStackHost } from "../../../../foundation/share-card/index.js";
import {
  CommodoreBrowserReturnStrip,
  CommodoreBrowserTabPreviews,
  CommodoreComputerScreenShare,
  COMMODORE_SURFACE_ID,
  clearCommodoreAskFocus,
  isCommodoreConversationActive,
  openCommodoreConversation,
  openCommodoreTheaterSettings,
  requestCommodoreAskFocus,
  useCommodoreAskFocus,
} from "../../../../features/commodore/client/commodore-conversation.js";
import { selectBrowserSpaceForCommodore } from "../../../../features/browser/client/browser-surface.js";
import { PanelFadeSwitch, usePanelFadeLeaving } from "../../../../features/commodore/client/panel-fade.js";
import { clearObjectiveDetailReturn } from "../../../../features/commodore/client/commodore-objective-panel-store.js";
import type { AgentConversationProps } from "../../../../features/execution/shared/chat-renderer.js";
import { readCommodoreList, serverOfCommodore, setZoneCommodore } from "../../../../features/commodore/client/commodore-list.js";
import { requestCommodoreCreate } from "../../../../features/commodore/client/commodore-create-modal.js";
import {
  CommodoreDescription,
  fillCommodoreComposerDraft,
  hasCommodoreComposerDraft,
  subscribeCommodoreComposerDraft,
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
  commodoreLanguage,
  commodoreLiveRevision,
  consolidateCommodoreMemory,
  loadCommodore,
  loadCommodoreMemory,
  loadTranscript,
  openAsks,
  readCommodore,
  readCommodoreMemory,
  removeCommodoreRoutine,
  retryCommodore,
  skipCommodoreFailed,
  stopCommodore,
  subscribeCommodoreLive,
  toggleCommodoreRoutine,
  transcriptNeeded,
  useCommodore,
  useCommodoreOnline,
} from "../../../../features/commodore/client/commodore-state.js";
import {
  formatCommodoreStepLabel,
  resolveCommodoreStatus,
} from "../../../../features/the-world/shared/commodore-status-projection.js";
import { getT as getCommodoreT } from "../../../../features/commodore/client/i18n/index.js";
import type { MemoryEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import type { CommodoreLiveEvent, CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import {
  readObjectivePanelState,
  subscribeObjectivePanel,
} from "../../../../features/commodore/client/commodore-objective-panel-store.js";
import { normalizeWorldObjectiveId } from "../../../../features/the-world/shared/world-theater-aggregation.js";
import {
  projectWorldAdmiralActor,
  readWorldAdmiralSnapshot,
} from "../../../../features/admiral/shared/admiral-actor.js";
import { useCommodoreOpenUIPort } from "../../../../features/commodore/client/openui-ports.js";
import { BrowserActivityLines } from "../../../../features/browser/client/browser-activity.js";
import { browserHandoffsOf, subscribeBrowserHandoffsOf, useBrowserHandoffs } from "../../../../features/browser/client/browser-surface.js";
import { useAllObjectiveUseRequests, type ObjectiveUseRequest } from "../../../../features/computer-use/client/computer-screen-share.js";
import { OpenUINavigationContext, OpenUIPluginBoundary } from "../../../../features/execution/client/agent/openui-boundary.js";
import { StreamedMarkdown } from "../../../../features/execution/client/agent/streamed-markdown.js";
import type { OpenUIOpenPort } from "@fleet-console/markdown/openui";
import { suspendTheWorld } from "../../../../features/the-world/client/world-store.js";
import { stopAgentChatTurn } from "../../../../features/execution/client/agent/api.js";
import { getAgentState, getSessionStep, getSessionStepDetail, subscribe as subscribeAgent, subscribeAllSessionSteps } from "../../../../features/execution/client/agent/store.js";
import { CommanderFlowConversation } from "../../../../features/execution/client/agent/chat/group/commander-flow.js";
import { DecisionCard, UseRequestGroupCard } from "../../../../features/execution/client/agent/chat/group/group-cards.js";
import { fillGroupComposerDraft, GroupComposer } from "../../../../features/execution/client/agent/chat/group/group-composer.js";
import { useLocalizedSnapshot } from "../../../../features/execution/client/agent/chat/group/speaker-mark.js";
import { demandGroupTimeline, useGroupClusters, useGroupTimeline, useGroupTimelines } from "../../../../features/execution/client/agent/chat/group-timeline-store.js";
import { ApprovalBrowserHandoffCard, ApprovalDiff, LifeRing } from "../../../../features/execution/client/approval/cards.js";
import { ApprovalCard } from "../../../../features/execution/client/approval/panel.js";
import {
  answerApproval,
  approvalItems,
  approvalOpen,
  approvalTick,
  closeApprovalList,
  openApprovalList,
  subscribeApprovals,
  toggleApprovalList,
} from "../../../../features/execution/client/approval/store.js";
import { getServerConsoleState, getState as getConsoleState, subscribeServerConsoleState } from "./store.js";
import type { ConversationSpeaker, GroupTimelineEntry } from "../../../../features/execution/shared/conversation/types.js";
import { followupsJudgeable, isObjectiveStarted, livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import type { Objective, PersonHoldTarget } from "@fleet-console/protocol/features/objectives/shared/types";
import { bandReason } from "../../../../features/objectives/client/board-actions.js";
import { resultFileUrl, sealedVideoUrl } from "../../../../features/objectives/client/file-urls.js";
import { newBatchId, openFollowups, readBatches, readHistory } from "../../../../features/objectives/client/followups.js";
import { FollowupBatchResults, FollowupDiscardButton } from "../../../../features/objectives/client/followups-view.js";
import { getT as getObjectivesT } from "../../../../features/objectives/client/i18n/index.js";
import {
  applyObjectiveResponse,
  ensureFinishedObjectives,
  findAnyObjective,
  findFinishedObjective,
  finishedObjectives,
  finishedObjectivesLoading,
  finishedObjectivesRevision,
  listedObjectiveSummaries,
  loadObjective,
  objectivesApi,
  post,
  readAllObjectives,
  subscribeFinishedObjectivesStore,
  subscribeObjectiveOrFinished,
} from "../../../../features/objectives/client/objectives-state.js";
import { openFreshConversation } from "../../../../features/objectives/client/fresh-conversation.js";
import { openCommanderConversation } from "../../../../features/workspace/client/commander-tab/commander-navigation.js";
import { openObjectiveDetail } from "../../../../features/objectives/client/unified-detail-nav.js";
import { EvidenceTextContent, safeExternalResultUrl } from "../../../../features/objectives/client/result-content.js";
import type {
  WorldConversationInitialIntent,
  WorldObjectiveLiveSummary,
  WorldOpenCommodoreInboxRequest,
  WorldOpenObjectiveDetailRequest,
} from "../../../../features/the-world/client/deps.js";
import type { ObjectiveClusterSource } from "../../../../features/objectives/shared/objective-clusters.js";
import {
  THE_WORLD_METRICS_PATH,
  type WorldMetricsResponse,
  type WorldTheaterMetrics,
} from "@fleet-console/protocol/features/the-world/shared/world-metrics-contract";
import {
  WORLD_ADMIRAL_ACTOR_ID,
  type WorldActorConversationState,
  WorldActorSpec,
  WorldAdmiralDelegatedAskSummary,
  WorldAdmiralDelegationBeamSignal,
  WorldAdmiralLiveState,
  WorldApprovalDecision,
  WorldChatFeedEntry,
  WorldCommandBoardSummary,
  WorldCommodoreMemoryState,
  WorldDeliverableArtifactItem,
  WorldDeliverableEvidenceItem,
  WorldDeliverablePrItem,
  WorldFollowupAdoptResult,
  WorldMemoryConsolidationResult,
  WorldMissionItem,
  WorldOpenFollowupItem,
  WorldQuestApprovalSummary,
  WorldQuestAskSummary,
  WorldQuestBoardData,
  WorldQuestMissionSummary,
  WorldRoutineOutcome,
  WorldRoutineTranscriptSignal,
  WorldTaskforceLedgerEvent,
  WorldTaskforceLiveSnapshot,
  WorldTaskforceSummary,
  WorldTrophyFollowupBatchGroup,
  WorldTrophyHallData,
  WorldTrophyObjectiveItem,
  WorldTrophyVillageRollup,
} from "../../../../features/the-world/shared/world-types.js";
import { worldTheaterId } from "../../../../features/the-world/shared/world-types.js";
import { getWorldT } from "../../../../features/the-world/client/i18n/index.js";
import {
  openTaskforce,
  requestTaskforceCreate,
  requestTaskforceDelete,
  TASKFORCE_SURFACE_ID,
  TaskforceBody,
} from "../../../../features/commodore/client/taskforce/taskforce.js";
import { canJoinRoomOn, readRoomCommodores, taskforceCreateServer } from "../../../../features/commodore/client/taskforce/room-members.js";
import {
  loadTaskforce,
  readTaskforce,
  readTaskforces,
  subscribeTaskforces,
  wasTaskforceRemoved,
} from "../../../../features/commodore/client/taskforce/state.js";
import { CommandBoardCardSheet } from "../../../../features/workspace/client/command-board/command-board-card-sheet.js";
import { useCommandBoardCounts } from "../../../../features/workspace/client/command-board/command-board-data.js";
import {
  clearCommandBoardWorldReturn,
  openCommandBoard,
} from "../../../../features/workspace/client/command-board/command-board-store.js";
import { closeStageView } from "../../../../features/workspace/client/conversation/stage-view-store.js";
import { ContextRailHost } from "../../../../features/workspace/client/conversation/context-rail/rail.js";
import { contextRailExtraFlyoutId, revealContextExtra, setContextFlyout } from "../../../../features/workspace/client/conversation/context-rail/store.js";
import { ConversationDockHost } from "../../../../features/workspace/client/conversation/conversation-dock-height.js";
import { resolveTheaterInboxAddress } from "../../../../features/workspace/client/theater-contributions.js";
import {
  clearTheaterInboxReturnCallback,
  openTheaterInbox,
  setTheaterInboxReturnCallback,
} from "../../../../features/workspace/client/theater-inbox/store.js";
import type { ContextRailScope } from "../../../../features/workspace/shared/context-rail.js";
import type { TheaterContribution } from "../../../../features/workspace/shared/surface-contracts.js";

/**
 * 코어 조립 계층에서 `features/the-world`로 넘기는 실시간 대화·시스템 로그·인월드 패널 브리지.
 *
 * 사령관(Commodore) 기록·라이브 스트리밍·질문·설정·목표·루틴·기억과
 * 목표(Objective) 그룹 타임라인·보드 패널을 더 월드 안에서 콘솔 이탈 없이 직접 소비할 수 있게 투영한다.
 */

const MAX_GLOBAL_FEED = 180;

function activeLocale(): ConsoleLocale {
  const lang = commodoreLanguage();
  if (lang === "ko" || lang === "en") return lang;
  if (typeof document !== "undefined" && document.documentElement.lang.startsWith("en")) return "en";
  return "ko";
}

function projectCommodoreEntries(
  actor: WorldActorSpec,
  entries: readonly CommodoreTranscriptEntry[],
  live: readonly CommodoreLiveEvent[],
  locale: ConsoleLocale,
): readonly WorldChatFeedEntry[] {
  const t = getCommodoreT(locale);
  const wt = getWorldT(locale);
  const isEn = locale === "en";
  const out: WorldChatFeedEntry[] = [];
  const baseActor = {
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    actorTone: actor.tone,
  } as const;

  const openUIOrigin = actor.commodoreId ? { kind: "commodore" as const, id: actor.commodoreId } : undefined;

  for (const entry of entries) {
    switch (entry.kind) {
      case "wake": {
        const reasons = entry.reasons.map((r) => reasonWord(t, r)).filter(Boolean).join(" · ");
        out.push({
          id: `${actor.id}:seq:${entry.seq}`,
          at: entry.at,
          channel: "system",
          kind: "system-wake",
          ...baseActor,
          badge: isEn ? "Watcher Wake" : "감시자 깨우기",
          text: reasons || (isEn ? "Autonomous turn started" : "자율 턴 시작"),
        });
        break;
      }
      case "message": {
        out.push({
          id: `${actor.id}:seq:${entry.seq}`,
          at: entry.at,
          channel: "chat",
          kind: "player",
          ...baseActor,
          targetName: actor.name,
          text: entry.text,
        });
        break;
      }
      case "text": {
        const trimmed = entry.text.trim();
        if (!trimmed) break;
        out.push({
          id: `${actor.id}:seq:${entry.seq}`,
          at: entry.at,
          channel: "chat",
          kind: "speech",
          openUIOrigin,
          ...baseActor,
          text: trimmed,
        });
        break;
      }
      case "sent": {
        out.push({
          id: `${actor.id}:seq:${entry.seq}`,
          at: entry.at,
          channel: "chat",
          kind: "peer",
          ...baseActor,
          targetName: entry.to.alias,
          badge: isEn ? "Commodore Relay" : "사령관 연락",
          text: entry.text,
          failed: !entry.ok,
          ...(entry.error ? { detail: errorWord(t, entry.error) } : {}),
        });
        break;
      }
      case "received": {
        out.push({
          id: `${actor.id}:seq:${entry.seq}`,
          at: entry.at,
          channel: "chat",
          kind: "peer",
          ...baseActor,
          actorName: entry.from.alias,
          targetName: actor.name,
          badge: isEn ? "Incoming Relay" : "수신 전언",
          text: entry.text,
        });
        break;
      }
      case "tool": {
        const actionLabel = entry.action ? actionWord(t, entry.action) : entry.name;
        const targetLabel = entry.title ?? entry.alias ?? entry.summary ?? "";
        const isPlanLike = entry.action === "plan" || entry.action === "commence";
        out.push({
          id: `${actor.id}:seq:${entry.seq}`,
          at: entry.at,
          channel: isPlanLike ? "system" : "action",
          kind: isPlanLike ? "system-wake" : "action",
          ...baseActor,
          badge: actionLabel,
          text: targetLabel || actionLabel,
          failed: entry.ok === false,
          ...(entry.error ? { detail: errorWord(t, entry.error) } : {}),
        });
        break;
      }
      case "ask": {
        const firstQ = entry.questions[0]?.text ?? "";
        out.push({
          id: `${actor.id}:seq:${entry.seq}`,
          at: entry.at,
          channel: "chat",
          kind: "ask",
          ...baseActor,
          badge: wt("theWorld.state.decision"),
          text: firstQ ? `${entry.reason} — ${firstQ}` : entry.reason,
          askId: entry.askId,
        });
        break;
      }
      case "ask-answered": {
        const summary = entry.answers
          .map((a) => [...a.selected, a.text.trim()].filter(Boolean).join(" · "))
          .filter(Boolean)
          .join(" / ");
        out.push({
          id: `${actor.id}:seq:${entry.seq}`,
          at: entry.at,
          channel: "chat",
          kind: "player",
          ...baseActor,
          targetName: actor.name,
          badge: isEn ? "Answer Sent" : "질문 답변",
          text: summary || (isEn ? "Answered" : "답변 완료"),
        });
        break;
      }
      case "result": {
        if (entry.outcome === "error") {
          out.push({
            id: `${actor.id}:seq:${entry.seq}`,
            at: entry.at,
            channel: "system",
            kind: "system-error",
            ...baseActor,
            badge: isEn ? "Turn Error" : "턴 오류",
            text: failureWord(t, entry.error, entry.detail),
            failed: true,
          });
        }
        break;
      }
      case "session":
      case "compacted": {
        // 더 월드에서는 턴 원장·비용·세션 생명주기·문맥 압축 같은 내부 원장 기록을 노출하지 않는다.
        break;
      }
      case "error": {
        out.push({
          id: `${actor.id}:seq:${entry.seq}`,
          at: entry.at,
          channel: "system",
          kind: "system-error",
          ...baseActor,
          badge: isEn ? "System Error" : "시스템 오류",
          text: failureWord(t, entry.code, entry.detail),
          failed: true,
        });
        break;
      }
      case "skipped": {
        out.push({
          id: `${actor.id}:seq:${entry.seq}`,
          at: entry.at,
          channel: "system",
          kind: "system-error",
          ...baseActor,
          badge: isEn ? "Delivery Deferred" : "전달 보류",
          text: failureWord(t, entry.code, entry.detail),
          failed: true,
        });
        break;
      }
      default:
        break;
    }
  }

  const lastAt = entries.at(-1)?.at ?? Date.now();
  live.forEach((ev, idx) => {
    if (ev.kind === "text-delta") {
      const trimmed = ev.text.trim();
      if (!trimmed) return;
      out.push({
        id: `${actor.id}:live:text:${idx}`,
        at: lastAt + 1 + idx,
        channel: "chat",
        kind: "speech",
        openUIOrigin,
        ...baseActor,
        text: trimmed,
        streaming: true,
      });
    } else if (ev.kind === "tool-start") {
      out.push({
        id: `${actor.id}:live:tool:${idx}`,
        at: lastAt + 1 + idx,
        channel: "action",
        kind: "action",
        ...baseActor,
        badge: formatCommodoreStepLabel(null, locale),
        text: ev.name,
        streaming: true,
      });
    }
  });

  return out;
}

function readLocalized(value: LocalizedText, locale: ConsoleLocale): string {
  return typeof value === "function" ? value(locale) : value;
}

function resolveGroupActorName(
  speaker: { readonly kind?: string | undefined; readonly name?: string | undefined } | undefined,
  matched: WorldActorSpec,
): string {
  const raw = speaker?.name?.trim() ?? "";
  if (speaker?.kind === "commander" && matched.role === "commander" && matched.name.trim()) {
    return matched.name;
  }
  if (!raw || ((raw === "지휘관" || raw === "Commander") && matched.role === "commander" && matched.name.trim())) {
    return matched.name;
  }
  return raw;
}

function projectGroupEntries(
  rootActorsByObjectiveId: ReadonlyMap<string, WorldActorSpec>,
  fallbackActor: WorldActorSpec,
  entries: readonly GroupTimelineEntry[],
  locale: ConsoleLocale,
): readonly WorldChatFeedEntry[] {
  const wt = getWorldT(locale);
  const isEn = locale === "en";
  const admiralName = wt("theWorld.chat.admiralSender");
  const out: WorldChatFeedEntry[] = [];
  let fallbackClock = Date.now() - entries.length * 1000;
  for (const entry of entries) {
    fallbackClock += 1000;
    const at = entry.at ?? fallbackClock;
    switch (entry.kind) {
      case "message": {
        const trimmed = entry.text.trim();
        if (!trimmed) break;
        const speakerObjId = entry.speaker.objectiveId ?? entry.objectiveId;
        const matched = (speakerObjId ? rootActorsByObjectiveId.get(speakerObjId) : undefined) ?? fallbackActor;
        const isHuman = entry.speaker.kind === "human";
        const ownerCommodoreName = matched.ownerCommodoreName ?? fallbackActor.ownerCommodoreName;
        const objectiveTitle = matched.objectiveTitle ?? fallbackActor.objectiveTitle;
        const recipientMatched = (entry.recipient?.objectiveId
          ? rootActorsByObjectiveId.get(entry.recipient.objectiveId)
          : undefined) ?? matched;
        const targetName = isHuman
          ? resolveGroupActorName(entry.recipient, recipientMatched)
          : undefined;
        out.push({
          id: `obj:${fallbackActor.rootObjectiveId ?? fallbackActor.id}:${entry.id}`,
          at,
          channel: "chat",
          kind: isHuman ? "player" : "speech",
          openUIOrigin: (entry.speaker.kind === "commander" || entry.speaker.kind === "commodore") && fallbackActor.rootObjectiveId
            ? { kind: "objective", id: fallbackActor.rootObjectiveId } : undefined,
          actorId: matched.id,
          actorName: isHuman ? admiralName : resolveGroupActorName(entry.speaker, matched),
          actorRole: matched.role,
          actorTone: matched.tone,
          ...(ownerCommodoreName ? { ownerCommodoreName } : {}),
          executionMode: matched.executionMode ?? fallbackActor.executionMode,
          ...(objectiveTitle ? { objectiveTitle } : {}),
          ...(targetName ? { targetName } : {}),
          text: trimmed,
          streaming: entry.streaming,
        });
        break;
      }
      case "delegation": {
        const senderActor = (entry.sender.objectiveId ? rootActorsByObjectiveId.get(entry.sender.objectiveId) : undefined) ?? fallbackActor;
        const recipientNames = entry.recipients.map((r) => r.name).filter(Boolean).join(", ");
        const ownerCommodoreName = senderActor.ownerCommodoreName ?? fallbackActor.ownerCommodoreName;
        const objectiveTitle = senderActor.objectiveTitle ?? fallbackActor.objectiveTitle;
        out.push({
          id: `obj:${fallbackActor.rootObjectiveId ?? fallbackActor.id}:${entry.id}`,
          at,
          channel: "action",
          kind: "peer",
          actorId: senderActor.id,
          actorName: resolveGroupActorName(entry.sender, senderActor),
          actorRole: senderActor.role,
          actorTone: senderActor.tone,
          ...(ownerCommodoreName ? { ownerCommodoreName } : {}),
          executionMode: senderActor.executionMode ?? fallbackActor.executionMode,
          ...(objectiveTitle ? { objectiveTitle } : {}),
          targetName: recipientNames || undefined,
          badge: entry.received
            ? (isEn ? "Report Received" : "보고 수신")
            : (isEn ? "Mission Delegated" : "임무 전달"),
          text: entry.text.trim() || entry.result,
          failed: entry.ok === false,
        });
        break;
      }
      case "board-action": {
        const speakerActor = (entry.speaker.objectiveId ? rootActorsByObjectiveId.get(entry.speaker.objectiveId) : undefined) ?? fallbackActor;
        const actionText = readLocalized(entry.action, locale);
        const targetText = entry.target?.label ? readLocalized(entry.target.label, locale) : "";
        const ownerCommodoreName = speakerActor.ownerCommodoreName ?? fallbackActor.ownerCommodoreName;
        const objectiveTitle = speakerActor.objectiveTitle ?? fallbackActor.objectiveTitle;
        out.push({
          id: `obj:${fallbackActor.rootObjectiveId ?? fallbackActor.id}:${entry.id}`,
          at,
          channel: "system",
          kind: "system-wake",
          actorId: speakerActor.id,
          actorName: resolveGroupActorName(entry.speaker, speakerActor),
          actorRole: speakerActor.role,
          actorTone: speakerActor.tone,
          ...(ownerCommodoreName ? { ownerCommodoreName } : {}),
          executionMode: speakerActor.executionMode ?? fallbackActor.executionMode,
          ...(objectiveTitle ? { objectiveTitle } : {}),
          badge: actionText,
          text: [targetText, entry.text.trim()].filter(Boolean).join(" — ") || actionText,
          failed: entry.status?.failed,
        });
        break;
      }
      case "plugin-notice": {
        const recActor = (entry.recipient.objectiveId ? rootActorsByObjectiveId.get(entry.recipient.objectiveId) : undefined) ?? fallbackActor;
        const ownerCommodoreName = recActor.ownerCommodoreName ?? fallbackActor.ownerCommodoreName;
        const objectiveTitle = recActor.objectiveTitle ?? fallbackActor.objectiveTitle;
        out.push({
          id: `obj:${fallbackActor.rootObjectiveId ?? fallbackActor.id}:${entry.id}`,
          at,
          channel: "system",
          kind: "system-wake",
          actorId: recActor.id,
          actorName: recActor.name,
          actorRole: recActor.role,
          actorTone: recActor.tone,
          ...(ownerCommodoreName ? { ownerCommodoreName } : {}),
          executionMode: recActor.executionMode ?? fallbackActor.executionMode,
          ...(objectiveTitle ? { objectiveTitle } : {}),
          badge: isEn ? "Watcher Notice" : "감시자 알림",
          text: entry.text.trim(),
        });
        break;
      }
      case "member-joined":
      case "member-left": {
        const memActor = (entry.speaker.objectiveId ? rootActorsByObjectiveId.get(entry.speaker.objectiveId) : undefined) ?? fallbackActor;
        const ownerCommodoreName = memActor.ownerCommodoreName ?? fallbackActor.ownerCommodoreName;
        const objectiveTitle = memActor.objectiveTitle ?? fallbackActor.objectiveTitle;
        out.push({
          id: `obj:${fallbackActor.rootObjectiveId ?? fallbackActor.id}:${entry.id}`,
          at,
          channel: "system",
          kind: "system-info",
          actorId: memActor.id,
          actorName: entry.speaker.name || memActor.name,
          actorRole: "member",
          actorTone: memActor.tone,
          ...(ownerCommodoreName ? { ownerCommodoreName } : {}),
          executionMode: memActor.executionMode ?? fallbackActor.executionMode,
          ...(objectiveTitle ? { objectiveTitle } : {}),
          badge: entry.kind === "member-joined"
            ? (isEn ? "Member Joined" : "구성원 합류")
            : (isEn ? "Member Left" : "구성원 퇴장"),
          text: entry.kind === "member-joined"
            ? (isEn ? `${entry.speaker.name} joined the camp.` : `${entry.speaker.name} 구성원이 캠프에 합류했습니다.`)
            : (isEn ? `${entry.speaker.name} completed the mission and departed.` : `${entry.speaker.name} 구성원이 임무를 마치고 자리를 비웠습니다.`),
        });
        break;
      }
      case "decision-answer": {
        const text = entry.answers
          .map((a) => `${a.question} → ${a.declined ? (isEn ? "Deferred" : "보류") : a.answer}`)
          .join(" / ");
        const ownerCommodoreName = fallbackActor.ownerCommodoreName;
        const objectiveTitle = fallbackActor.objectiveTitle;
        out.push({
          id: `obj:${fallbackActor.rootObjectiveId ?? fallbackActor.id}:${entry.id}`,
          at,
          channel: "chat",
          kind: "player",
          actorId: fallbackActor.id,
          actorName: admiralName,
          actorRole: fallbackActor.role,
          actorTone: fallbackActor.tone,
          ...(ownerCommodoreName ? { ownerCommodoreName } : {}),
          executionMode: fallbackActor.executionMode,
          ...(objectiveTitle ? { objectiveTitle } : {}),
          targetName: fallbackActor.name,
          badge: isEn ? "Decision Reply" : "결정 응답",
          text,
        });
        break;
      }
    }
  }
  return out;
}

/** 그 사령관이 사는 머신. 모르면 화면의 서버를 쓴다. */
const homeOf = (commodoreId: string): ServerStore | undefined => serverOfCommodore(commodoreId) ?? undefined;
const objectiveHome = (objectiveId: string): ServerStore | undefined => serverOfObjective(objectiveId) ?? undefined;
/** 함대가 없는 단독 시험에서는 화면의 서버 하나로 읽는다. */
const machinesToRead = (): readonly (ServerStore | undefined)[] => {
  const machines = reachableMachines();
  return machines.length > 0 ? machines : [undefined];
};

export function ensureCommodoreTranscript(commodoreId: string): void {
  if (!commodoreId) return;
  const server = homeOf(commodoreId);
  if (readCommodore(commodoreId, server).view === null) {
    void loadCommodore(commodoreId, false, server);
  }
  if (transcriptNeeded(commodoreId, server)) {
    void loadTranscript(commodoreId, { server });
  }
}

export function ensureObjectiveTimeline(rootObjectiveId: string): void {
  demandGroupTimeline(rootObjectiveId);
}

// ─── Theater 발전도 지표 스토어 (더 월드 오픈 시에만 온디맨드 조회, 서버별 `core:world-metrics` 분리) ──

export const WORLD_METRICS_RETAIN_KEY = "core:world-metrics";

interface WorldMetricsBucket {
  map: Readonly<Record<string, WorldTheaterMetrics>>;
  fetchedAt: number;
  loading: boolean;
  inFlight: Promise<void> | null;
}

function createWorldMetricsBucket(): WorldMetricsBucket {
  return { map: {}, fetchedAt: 0, loading: false, inFlight: null };
}

const CLIENT_METRICS_TTL_MS = 45_000;
const worldMetricsBuckets = createServerBucket<WorldMetricsBucket>({
  key: WORLD_METRICS_RETAIN_KEY,
  create: createWorldMetricsBucket,
  dispose: (bucket) => {
    bucket.map = {};
    bucket.fetchedAt = 0;
    bucket.loading = false;
    bucket.inFlight = null;
  },
});
const theaterMetricsListeners = new Set<() => void>();

function getWorldMetricsBucket(targetStore?: ServerStore | null): WorldMetricsBucket {
  return worldMetricsBuckets.current(targetStore);
}

function emitTheaterMetrics(): void {
  for (const listener of [...theaterMetricsListeners]) listener();
}

export function notifyWorldBridgeActiveServerChanged(): void {
  emitTheaterMetrics();
}

function sameTheaterMetrics(
  prev: Readonly<Record<string, WorldTheaterMetrics>>,
  next: Readonly<Record<string, WorldTheaterMetrics>>,
): boolean {
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) return false;
  for (const key of nextKeys) {
    const a = prev[key];
    const b = next[key];
    if (!a || !b) return false;
    if (
      a.status !== b.status
      || a.fileCount !== b.fileCount
      || a.dirCount !== b.dirCount
      || a.totalEntries !== b.totalEntries
      || a.truncated !== b.truncated
    ) {
      return false;
    }
  }
  return true;
}

let fleetMetrics: { readonly maps: readonly unknown[]; readonly value: Readonly<Record<string, WorldTheaterMetrics>> } = { maps: [], value: {} };

/** 서버를 주지 않으면 월드에 선 머신 전부의 것이다. 폴더 이름은 머신끼리 겹치지 않게 `worldTheaterId`로 바꾼다. */
export function readTheaterMetrics(targetStore?: ServerStore | null): Readonly<Record<string, WorldTheaterMetrics>> {
  const machines = targetStore === undefined ? worldMachines() : [];
  if (machines.length <= 1) return getWorldMetricsBucket(targetStore ?? machines[0]).map;
  const maps = machines.flatMap((server) => [server, getWorldMetricsBucket(server).map]);
  if (maps.length !== fleetMetrics.maps.length || maps.some((map, index) => map !== fleetMetrics.maps[index])) {
    fleetMetrics = {
      maps,
      value: Object.fromEntries(machines.flatMap((server, index) => Object.entries(getWorldMetricsBucket(server).map)
        .map(([id, metrics]) => [worldTheaterId(id, index === 0 ? undefined : { id: server.id, label: "", offline: false }), metrics]))),
    };
  }
  return fleetMetrics.value;
}

export function isTheaterMetricsLoading(targetStore?: ServerStore | null): boolean {
  return targetStore === undefined ? machinesToRead().some((server) => getWorldMetricsBucket(server).loading) : getWorldMetricsBucket(targetStore).loading;
}

export function subscribeTheaterMetrics(listener: () => void): () => void {
  theaterMetricsListeners.add(listener);
  const offSwitch = subscribeServerRouteSwitch(listener);
  const offMachines = subscribeWorldMachines(listener);
  return () => {
    theaterMetricsListeners.delete(listener);
    offSwitch();
    offMachines();
  };
}

/** 서버를 주지 않으면 월드에 선 머신 전부를 읽는다. */
export function ensureTheaterMetrics(options?: { readonly refresh?: boolean }, targetStore?: ServerStore): Promise<void> {
  const machines = targetStore ? [] : reachableMachines();
  if (machines.length > 1) return Promise.all(machines.map((server) => ensureTheaterMetrics(options, server))).then(() => undefined);
  const originStore = targetStore ?? machines[0] ?? worldMetricsBuckets.activeServer();
  const bucket = getWorldMetricsBucket(originStore);
  const refresh = options?.refresh === true;
  if (!refresh && bucket.fetchedAt > 0 && Date.now() - bucket.fetchedAt < CLIENT_METRICS_TTL_MS) {
    return Promise.resolve();
  }
  if (bucket.inFlight) return bucket.inFlight;

  bucket.loading = true;
  if (isServerLive(originStore)) emitTheaterMetrics();

  const url = refresh ? `${THE_WORLD_METRICS_PATH}?refresh=1` : THE_WORLD_METRICS_PATH;
  const run = async (): Promise<void> => {
    try {
      const response = await requestServer(url, { method: "GET", headers: { Accept: "application/json" } }, originStore);
      if (!response.ok) return;
      const body = await response.json() as Partial<WorldMetricsResponse> | null;
      const incoming = body?.metrics;
      if (incoming && typeof incoming === "object" && !Array.isArray(incoming)) {
        bucket.fetchedAt = Date.now();
        if (!sameTheaterMetrics(bucket.map, incoming)) {
          bucket.map = incoming;
        }
      }
    } catch {
      // 오프라인·일시 오류 시 기존 스냅샷 유지
    } finally {
      bucket.loading = false;
      bucket.inFlight = null;
      if (isServerLive(originStore)) emitTheaterMetrics();
    }
  };
  bucket.inFlight = run();
  return bucket.inFlight;
}

const RAW_ERROR_CODE_RE = /^[a-z][a-z0-9_-]*$/;

/**
 * 내부 오류 코드(`agent_signed_out`·`admiral_turn_failed`·#3713 위임 실패 코드 등)를
 * 콘솔·제독의 기존 안내 문구로 변환한다. 이미 읽을 수 있는 문장은 그대로 둔다.
 */
export function formatWorldErrorReason(
  code: string | null | undefined,
  detail?: string | null | undefined,
  localeOverride?: ConsoleLocale,
): string | null {
  const locale = localeOverride ?? activeLocale();
  const ct = getCommodoreT(locale);
  const rawCode = code?.trim() || undefined;
  const rawDetail = detail?.trim() || undefined;
  if (!rawCode && !rawDetail) return null;

  const translateSingle = (token: string): string | null => {
    const admiralFormatted = formatAdmiralAttentionReason(token, locale);
    if (admiralFormatted && admiralFormatted !== token) return admiralFormatted;
    if (!RAW_ERROR_CODE_RE.test(token)) return token;
    return null;
  };

  if (rawCode === "admiral_turn_failed" || rawCode === "turn_failed") {
    if (rawDetail && rawDetail !== rawCode) {
      const formattedDetail = translateSingle(rawDetail);
      if (formattedDetail) return formattedDetail;
    }
    return formatAdmiralAttentionReason(rawCode, locale) ?? failureWord(ct, rawCode, rawDetail);
  }

  if (rawCode) {
    const formattedCode = translateSingle(rawCode);
    if (formattedCode) return formattedCode;
  }
  if (rawDetail) {
    const formattedDetail = translateSingle(rawDetail);
    if (formattedDetail) return formattedDetail;
  }
  return failureWord(ct, rawCode, rawDetail);
}

function projectAdmiralEntries(
  entries: readonly AdmiralTranscriptEntry[],
  live: AdmiralLiveStream,
  actorTone: IdentityTone,
  locale: ConsoleLocale,
): readonly WorldChatFeedEntry[] {
  const wt = getWorldT(locale);
  const at = getAdmiralT(locale);
  const isEn = locale === "en";
  const admiralLabel = wt("theWorld.admiral.chipLabel");
  const baseActor = {
    actorId: WORLD_ADMIRAL_ACTOR_ID,
    actorName: admiralLabel,
    actorRole: "commodore" as const,
    actorTone,
  };
  const openUIOrigin = { kind: "admiral" as const, id: ADMIRAL_SURFACE_ID };
  const out: WorldChatFeedEntry[] = [];

  for (const entry of entries) {
    switch (entry.kind) {
      case "message": {
        const trimmed = referencePlainText(entry.text, entry.references?.map(({ id, title }) => ({ id, label: title }))).trim();
        if (!trimmed) break;
        out.push({
          id: `admiral:seq:${entry.seq}`,
          at: entry.at,
          channel: "chat",
          kind: "player",
          ...baseActor,
          targetName: admiralLabel,
          text: trimmed,
        });
        break;
      }
      case "text": {
        if (entry.reportDelegationIds?.length) break;
        const trimmed = entry.text.trim();
        if (!trimmed) break;
        out.push({
          id: `admiral:seq:${entry.seq}`,
          at: entry.at,
          channel: "chat",
          kind: "speech",
          openUIOrigin,
          ...baseActor,
          text: trimmed,
        });
        break;
      }
      case "result": {
        if (entry.outcome === "error") {
          const text = formatWorldErrorReason(entry.error, entry.detail, locale)
            ?? at("admiral.conversation.errorPrefix");
          out.push({
            id: `admiral:seq:${entry.seq}`,
            at: entry.at,
            channel: "chat",
            kind: "system-error",
            ...baseActor,
            badge: isEn ? "Turn Error" : "턴 오류",
            text,
            failed: true,
          });
        } else if (entry.outcome === "cancelled") {
          out.push({
            id: `admiral:seq:${entry.seq}`,
            at: entry.at,
            channel: "chat",
            kind: "system-info",
            ...baseActor,
            badge: isEn ? "Stopped" : "중지됨",
            text: at("admiral.conversation.turnCancelled"),
          });
        }
        break;
      }
      default:
        break;
    }
  }

  const liveText = !live.reportDelegationIds?.length && !live.planId ? live.text.trim() : "";
  if (liveText) {
    const lastAt = entries.at(-1)?.at ?? Date.now();
    out.push({
      id: "admiral:live:text",
      at: Math.max(Date.now(), lastAt + 1),
      channel: "chat",
      kind: "speech",
      openUIOrigin,
      ...baseActor,
      text: liveText,
      streaming: true,
    });
  }

  return out;
}

function subscribeFleetCommodoresLive(listener: () => void): () => void {
  const offActive = subscribeCommodoreLive(listener);
  const off = subscribeEveryMachine((server) => subscribeCommodoreLive(listener, server), listener);
  return () => { offActive(); off(); };
}

interface CommodoreFeedCacheEntry {
  readonly actor: WorldActorSpec;
  readonly entries: readonly CommodoreTranscriptEntry[];
  readonly live: readonly CommodoreLiveEvent[];
  readonly locale: ConsoleLocale;
  readonly projected: readonly WorldChatFeedEntry[];
}

interface GroupFeedCacheEntry {
  readonly commander: WorldActorSpec;
  readonly entries: readonly GroupTimelineEntry[];
  readonly locale: ConsoleLocale;
  readonly projected: readonly WorldChatFeedEntry[];
}

interface AdmiralFeedCacheEntry {
  readonly entries: readonly AdmiralTranscriptEntry[];
  readonly live: AdmiralLiveStream;
  readonly tone: IdentityTone;
  readonly locale: ConsoleLocale;
  readonly projected: readonly WorldChatFeedEntry[];
}

export function useWorldChatFeed(actors: readonly WorldActorSpec[]): readonly WorldChatFeedEntry[] {
  // 월드 안의 서버는 언제나 대표다. 함대가 바뀔 때만 비운다.
  const activeServerKey = useOptionalActiveServerStore()?.id ?? "__standalone__";
  const commodoreRev = useSyncExternalStore(subscribeFleetCommodoresLive, commodoreLiveRevision, commodoreLiveRevision);
  const admiralSnap = useAdmiralSnapshot();
  const admiralEnabled = admiralSnap.installed;
  const locale = activeLocale();

  const attemptedAdmiralTranscriptEpochRef = useRef<number | null>(null);
  useEffect(() => {
    if (!admiralEnabled) {
      attemptedAdmiralTranscriptEpochRef.current = null;
      return;
    }
    if (admiralSnap.transcriptLoaded) {
      attemptedAdmiralTranscriptEpochRef.current = admiralSnap.connectionEpoch;
      return;
    }
    if (attemptedAdmiralTranscriptEpochRef.current === admiralSnap.connectionEpoch) return;
    attemptedAdmiralTranscriptEpochRef.current = admiralSnap.connectionEpoch;
    void loadAdmiralTranscript();
  }, [admiralEnabled, admiralSnap.connectionEpoch, admiralSnap.transcriptLoaded]);

  const rootIds = useMemo(() => {
    const ids = new Set<string>();
    for (const actor of actors) {
      if (actor.rootObjectiveId) ids.add(actor.rootObjectiveId);
    }
    return [...ids];
  }, [actors]);

  const groupTimelines = useGroupTimelines(rootIds);
  const prevServerKeyRef = useRef(activeServerKey);
  const commodoreCacheRef = useRef<Map<string, CommodoreFeedCacheEntry>>(new Map());
  const groupCacheRef = useRef<Map<string, GroupFeedCacheEntry>>(new Map());
  const admiralCacheRef = useRef<AdmiralFeedCacheEntry | null>(null);
  const lastFeedRef = useRef<{
    readonly actors: readonly WorldActorSpec[];
    readonly locale: ConsoleLocale;
    readonly groupTimelines: typeof groupTimelines;
    readonly admiralEnabled: boolean;
    readonly admiralTranscript: readonly AdmiralTranscriptEntry[];
    readonly admiralLive: AdmiralLiveStream;
    readonly admiralTone: IdentityTone;
    readonly signatures: readonly (readonly [string, readonly CommodoreTranscriptEntry[], readonly CommodoreLiveEvent[]])[];
    readonly result: readonly WorldChatFeedEntry[];
  } | null>(null);
  if (prevServerKeyRef.current !== activeServerKey) {
    prevServerKeyRef.current = activeServerKey;
    commodoreCacheRef.current.clear();
    groupCacheRef.current.clear();
    admiralCacheRef.current = null;
    lastFeedRef.current = null;
  }

  return useMemo(() => {
    // 1. 사령관별 (entries, live) 참조 시그니처 수집 — 변경이 전혀 없으면 이전 피드 참조를 그대로 재사용한다.
    const nextSignatures: Array<readonly [string, readonly CommodoreTranscriptEntry[], readonly CommodoreLiveEvent[]]> = [];
    for (const actor of actors) {
      if (actor.role !== "commodore" || !actor.commodoreId) continue;
      const snap = readCommodore(actor.commodoreId, homeOf(actor.commodoreId));
      nextSignatures.push([actor.commodoreId, snap.entries, snap.live]);
    }

    const admiralTone = admiralSnap.style.tone;
    const prevFeed = lastFeedRef.current;
    if (
      prevFeed
      && prevFeed.actors === actors
      && prevFeed.locale === locale
      && prevFeed.groupTimelines === groupTimelines
      && prevFeed.admiralEnabled === admiralEnabled
      && (!admiralEnabled || (
        prevFeed.admiralTranscript === admiralSnap.transcript
        && prevFeed.admiralLive === admiralSnap.live
        && prevFeed.admiralTone === admiralTone
      ))
      && prevFeed.signatures.length === nextSignatures.length
      && prevFeed.signatures.every((sig, idx) => {
        const cur = nextSignatures[idx]!;
        return sig[0] === cur[0] && sig[1] === cur[1] && sig[2] === cur[2];
      })
    ) {
      return prevFeed.result;
    }

    const combined: WorldChatFeedEntry[] = [];
    const actorsByObjectiveId = new Map<string, WorldActorSpec>();
    for (const actor of actors) {
      if (actor.objectiveId) actorsByObjectiveId.set(actor.objectiveId, actor);
    }

    const commCache = commodoreCacheRef.current;
    const activeCommIds = new Set<string>();
    for (const actor of actors) {
      if (actor.role !== "commodore" || !actor.commodoreId) continue;
      activeCommIds.add(actor.commodoreId);
      const snap = readCommodore(actor.commodoreId, homeOf(actor.commodoreId));
      const cached = commCache.get(actor.commodoreId);
      if (
        cached
        && cached.actor === actor
        && cached.entries === snap.entries
        && cached.live === snap.live
        && cached.locale === locale
      ) {
        combined.push(...cached.projected);
      } else {
        const recentEntries = snap.entries.slice(-45);
        const projected = projectCommodoreEntries(actor, recentEntries, snap.live, locale);
        commCache.set(actor.commodoreId, {
          actor,
          entries: snap.entries,
          live: snap.live,
          locale,
          projected,
        });
        combined.push(...projected);
      }
    }
    for (const key of commCache.keys()) {
      if (!activeCommIds.has(key)) commCache.delete(key);
    }

    const grpCache = groupCacheRef.current;
    const activeRootIds = new Set<string>();
    for (const [rootId, timeline] of groupTimelines.entries()) {
      const commanderActor = actors.find((a) => a.role === "commander" && a.rootObjectiveId === rootId)
        ?? actors.find((a) => a.rootObjectiveId === rootId);
      if (!commanderActor) continue;
      activeRootIds.add(rootId);
      const cached = grpCache.get(rootId);
      if (
        cached
        && cached.commander === commanderActor
        && cached.entries === timeline.entries
        && cached.locale === locale
      ) {
        combined.push(...cached.projected);
      } else {
        const recent = timeline.entries.slice(-40);
        const projected = projectGroupEntries(actorsByObjectiveId, commanderActor, recent, locale);
        grpCache.set(rootId, {
          commander: commanderActor,
          entries: timeline.entries,
          locale,
          projected,
        });
        combined.push(...projected);
      }
    }
    for (const key of grpCache.keys()) {
      if (!activeRootIds.has(key)) grpCache.delete(key);
    }

    if (admiralEnabled) {
      const cached = admiralCacheRef.current;
      if (
        cached
        && cached.entries === admiralSnap.transcript
        && cached.live === admiralSnap.live
        && cached.tone === admiralTone
        && cached.locale === locale
      ) {
        combined.push(...cached.projected);
      } else {
        // 입안에서 오간 말은 갑판이 사령관의 말까지 함께 보인다. 여기서는 제독과 사람의 말만 남아 앞뒤가 끊긴다.
        const recent = admiralSnap.transcript.filter((entry) => !("planId" in entry && entry.planId)).slice(-45);
        const projected = projectAdmiralEntries(recent, admiralSnap.live, admiralTone, locale);
        admiralCacheRef.current = {
          entries: admiralSnap.transcript,
          live: admiralSnap.live,
          tone: admiralTone,
          locale,
          projected,
        };
        combined.push(...projected);
      }
    } else {
      admiralCacheRef.current = null;
    }

    combined.sort((a, b) => a.at - b.at);
    const result = combined.length > MAX_GLOBAL_FEED ? combined.slice(-MAX_GLOBAL_FEED) : combined;
    lastFeedRef.current = {
      actors,
      locale,
      groupTimelines,
      admiralEnabled,
      admiralTranscript: admiralSnap.transcript,
      admiralLive: admiralSnap.live,
      admiralTone,
      signatures: nextSignatures,
      result,
    };
    return result;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- commodoreRev가 readCommodore() 스냅샷 변화를 알린다.
  }, [actors, admiralEnabled, admiralSnap.live, admiralSnap.style.tone, admiralSnap.transcript, commodoreRev, groupTimelines, locale]);
}

type OriginBoundaryProps = { readonly id: string; readonly language: ConsoleLocale; readonly children: ReactNode };

function WorldLinkBoundary({ port, server, language, children }: Omit<OriginBoundaryProps, "id"> & { readonly port?: OpenUIOpenPort | undefined; readonly server?: ServerStore | undefined }) {
  const navigation = useMemo<OpenUIOpenPort | undefined>(() => port && ({
    ...port,
    open: (target, at) => {
      if (!port.accepts(target)) return;
      clearCommandBoardWorldReturn();
      standOn(server ?? null);
      port.open(target, at);
      suspendTheWorld();
    },
  }), [port, server]);
  return <OpenUIPluginBoundary port={navigation} language={language}>{children}</OpenUIPluginBoundary>;
}

function CommodoreFeedBoundary({ id, ...props }: OriginBoundaryProps) {
  const port = useCommodoreOpenUIPort(id, undefined, openCommodoreConversation);
  return <WorldLinkBoundary {...props} port={port} server={homeOf(id)} />;
}

function ObjectiveFeedBoundary({ id, ...props }: OriginBoundaryProps) {
  const clusters = useGroupClusters();
  const port = clusters.find((cluster) => cluster.conversation?.objectiveId === id)?.conversation?.openUIOpen;
  return <WorldLinkBoundary {...props} port={port} server={objectiveHome(id)} />;
}

function AdmiralFeedBoundary({ id: _id, language, children }: OriginBoundaryProps) {
  const port = useAdmiralOpenUIPort(language, null);
  return <WorldLinkBoundary language={language} port={port}>{children}</WorldLinkBoundary>;
}

/** 혼합 피드는 읽기 전용이다. 열기 포트는 현재 선택이 아니라 원본 대화에서 얻는다. */
export function renderChatMarkdown(entry: WorldChatFeedEntry, language: ConsoleLocale): ReactNode {
  const origin = entry.openUIOrigin;
  const body = <StreamedMarkdown text={entry.text} streaming={!!entry.streaming} preserveStreamingDom language={language}
    className="markdown-body the-world-chat-md" siteLinks={entry.kind !== "player"} openui={!!origin} />;
  if (!origin || !/openui/i.test(entry.text)) return body;
  const Boundary = origin.kind === "commodore"
    ? CommodoreFeedBoundary
    : origin.kind === "admiral"
      ? AdmiralFeedBoundary
      : ObjectiveFeedBoundary;
  return <Boundary id={origin.id} language={language}>{body}</Boundary>;
}

export function useActorConversation(actor: WorldActorSpec): WorldActorConversationState {
  const isCommodore = actor.role === "commodore" && Boolean(actor.commodoreId);
  const commodoreId = isCommodore ? actor.commodoreId! : null;
  const rootObjectiveId = !isCommodore ? (actor.rootObjectiveId ?? actor.objectiveId ?? null) : null;
  const locale = activeLocale();

  const comm = useCommodore(commodoreId);
  const group = useGroupTimeline(rootObjectiveId);

  useEffect(() => {
    if (commodoreId) ensureCommodoreTranscript(commodoreId);
  }, [commodoreId]);

  const loadOlder = useCallback(() => {
    if (commodoreId && comm.hasMore) {
      void loadTranscript(commodoreId, { older: true });
    }
  }, [commodoreId, comm.hasMore]);

  const stopTurn = useMemo(
    () => (commodoreId ? () => stopCommodore(commodoreId) : undefined),
    [commodoreId],
  );
  const retryTurn = useMemo(
    () => (commodoreId ? () => retryCommodore(commodoreId) : undefined),
    [commodoreId],
  );
  const skipFailed = useMemo(
    () => (commodoreId ? () => skipCommodoreFailed(commodoreId) : undefined),
    [commodoreId],
  );

  return useMemo<WorldActorConversationState>(() => {
    const wt = getWorldT(locale);
    if (isCommodore && commodoreId) {
      const entries = projectCommodoreEntries(actor, comm.entries, comm.live, locale);
      const openAsksCount = openAsks(commodoreId).length;
      const status = resolveCommodoreStatus({ run: comm.view?.run, openAsksCount });
      const working = status.isRunning;
      const stepLabel = working ? formatCommodoreStepLabel(status.step, locale) : null;
      return {
        entries,
        loading: !comm.transcriptLoaded,
        working,
        stepLabel,
        hasOlder: comm.hasMore,
        loadOlder,
        stopTurn,
        retryTurn,
        skipFailed,
        openAsksCount,
      };
    }

    const byObj = new Map<string, WorldActorSpec>();
    if (actor.objectiveId) byObj.set(actor.objectiveId, actor);
    const allEntries = projectGroupEntries(byObj, actor, group.entries, locale);
    const filtered = actor.role === "member" && actor.objectiveId
      ? allEntries.filter((entry) => entry.actorId === actor.id || entry.kind === "player" || entry.kind === "peer")
      : allEntries;
    const working = group.working.length > 0;

    return {
      entries: filtered,
      loading: group.loading,
      working,
      stepLabel: working
        ? `${group.working.map((w) => w.name).join(", ")} · ${wt("theWorld.state.running")}`
        : null,
      hasOlder: false,
      loadOlder: () => undefined,
      openAsksCount: 0,
    };
  }, [
    actor,
    comm.entries,
    comm.hasMore,
    comm.live,
    comm.transcriptLoaded,
    comm.view,
    commodoreId,
    group.entries,
    group.loading,
    group.working,
    isCommodore,
    loadOlder,
    locale,
    retryTurn,
    skipFailed,
    stopTurn,
  ]);
}

function WorldCommodoreAsksView({
  commodoreId,
  askId,
  onAnswered,
}: {
  readonly commodoreId: string;
  readonly askId?: string | undefined;
  readonly onAnswered?: ((askId: string) => void) | undefined;
}) {
  const locale = activeLocale();
  const t = getCommodoreT(locale);
  const { view } = useCommodore(commodoreId);
  const asks = useMemo(() => {
    const unsettled = (view?.state.asks ?? []).filter((ask) => !ask.settled);
    return askId ? unsettled.filter((ask) => ask.id === askId) : unsettled;
  }, [askId, view?.state.asks]);
  if (asks.length === 0) return null;
  return (
    <div className="the-world-asks-stack">
      {asks.map((ask) => (
        <CommodoreAskCard
          key={ask.id}
          ask={ask}
          theaterId={commodoreId}
          t={t}
          language={locale}
          {...(onAnswered ? { onAnswered } : {})}
        />
      ))}
    </div>
  );
}

function WorldRealChatHost({
  role,
  railScope,
  railNav,
  children,
}: {
  readonly role: string;
  readonly railScope: ContextRailScope;
  readonly railNav?: CommodoreContextRailNavigation | undefined;
  readonly children: ReactNode;
}) {
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null);

  const content = (
    <ContextRailHost scope={railScope}>
      {children}
    </ContextRailHost>
  );
  return (
    <div
      ref={setHostEl}
      className="the-world-real-chat-host"
      data-role={role}
    >
      <ConversationDockHost.Provider value={hostEl}>
        {railNav ? (
          <CommodoreContextRailNavigationContext.Provider value={railNav}>
            {content}
          </CommodoreContextRailNavigationContext.Provider>
        ) : content}
      </ConversationDockHost.Provider>
    </div>
  );
}

function WorldCommodoreConversationHost({
  commodoreId,
  initialIntent = null,
  onOpenObjective,
  onOpenCommodore,
  onClose,
}: {
  readonly commodoreId: string;
  readonly initialIntent?: WorldConversationInitialIntent | undefined;
  readonly onOpenObjective: (objectiveId: string) => void;
  readonly onOpenCommodore?: ((commodoreId: string) => void) | undefined;
  readonly onClose: () => void;
}) {
  const locale = activeLocale();
  const ct = getCommodoreT(locale);
  const { view } = useCommodore(commodoreId);
  const failureScopeKey = `${commodoreId}\0${initialIntent ?? ""}`;
  const [failureState, setFailureState] = useState<{ readonly key: string; readonly message: string | null }>({
    key: failureScopeKey,
    message: null,
  });
  const [mapFailureState, setMapFailureState] = useState<{ readonly key: string; readonly message: string | null }>({
    key: failureScopeKey,
    message: null,
  });
  const failure = failureState.key === failureScopeKey ? failureState.message : null;
  const mapFailure = mapFailureState.key === failureScopeKey ? mapFailureState.message : null;
  const setFailure = useCallback(
    (next: string | null) => setFailureState({ key: failureScopeKey, message: next }),
    [failureScopeKey],
  );
  const setMapFailure = useCallback(
    (next: string | null) => setMapFailureState({ key: failureScopeKey, message: next }),
    [failureScopeKey],
  );

  const mapMode = useCommodoreMapMode(commodoreId);
  const editRequest = useCommodoreMapEditRequest(commodoreId);
  const requestedAsk = useCommodoreAskFocus(commodoreId, "world");

  // 떠나는 화면은 페이드가 끝날 때까지 남으므로, 공용 상태는 떠나는 순간 새 화면에 넘긴다.
  const leaving = usePanelFadeLeaving() === true;
  useEffect(() => {
    if (leaving) return;
    ensureCommodoreTranscript(commodoreId);
    setCommodoreMapMode(commodoreId, initialIntent === "map" ? "map" : "chat");
    if (initialIntent === "goals") {
      setContextFlyout(contextRailExtraFlyoutId("goals"));
    } else {
      setContextFlyout(null);
    }
    return () => {
      setContextFlyout(null);
    };
  }, [commodoreId, initialIntent, leaving]);

  useEffect(() => {
    if (!requestedAsk || leaving) return;
    setCommodoreMapMode(commodoreId, "chat");
    setContextFlyout(null);
  }, [commodoreId, leaving, requestedAsk]);

  const openUIOpen = useCommodoreOpenUIPort(commodoreId, onOpenObjective, onOpenCommodore);
  const openBoardAction = useMemo<AgentConversationProps["openBoardAction"]>(() => ({
    label: ct("commodore.trail.open"),
    open: (entry) => {
      if (entry.objectiveId) onOpenObjective(entry.objectiveId);
    },
  }), [ct, onOpenObjective]);

  const failMap = useCallback((error: unknown) => setMapFailure(actionFailureWord(ct, error)), [ct]);
  const clearMapFailure = useCallback(() => setMapFailure(null), []);
  const requestMapReview = useCallback((entry: MemoryEntry) => {
    fillCommodoreComposerDraft(commodoreId, formatMemoryReviewDraft(ct, entry), { preserveExisting: true });
    setCommodoreMapMode(commodoreId, "chat");
  }, [commodoreId, ct]);

  const railScope = useMemo<ContextRailScope>(
    () => ({ kind: "surface", surfaceId: COMMODORE_SURFACE_ID, params: { commodoreId } }),
    [commodoreId],
  );
  const railNav = useMemo<CommodoreContextRailNavigation>(() => ({
    onOpenObjective,
    onOpenCommandBoard: (targetCommodoreId) => {
      openCommandBoard(targetCommodoreId ? { commodoreId: targetCommodoreId } : { clearCommodoreFilter: true });
      suspendTheWorld();
    },
  }), [onOpenObjective]);

  const mapScreen = mapMode === "map" && view ? (
    <CommodoreMapScreen
      t={ct}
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
            t={ct}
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
      onOpenObjective={onOpenObjective}
      onExit={() => setCommodoreMapMode(commodoreId, "chat")}
    />
  ) : null;

  return (
    <WorldRealChatHost
      role="commodore"
      railScope={railScope}
      railNav={railNav}
    >
      <div className="world-commodore-chat-body">
        <CommodoreChatPane
          commodoreId={commodoreId}
          language={locale}
          readOnly={false}
          boardAsk={requestedAsk}
          onBack={() => {
            clearCommodoreAskFocus("world");
            onClose();
          }}
          onOpenReportObjective={onOpenObjective}
          openBoardAction={openBoardAction}
          openUIOpen={openUIOpen}
          inlineWorking
          composerTopEntries
          composerSettings
          failure={failure}
          onFailureChange={setFailure}
          alternateBody={mapScreen}
          beforeLog={mapMode === "chat" ? <CommodoreBrowserReturnStrip commodoreId={commodoreId} /> : null}
          afterLog={mapMode === "chat" ? (
            <ShareStackHost language={locale}>
              <CommodoreComputerScreenShare commodoreId={commodoreId} language={locale} />
              <CommodoreBrowserTabPreviews commodoreId={commodoreId} language={locale} />
            </ShareStackHost>
          ) : null}
        />
      </div>
    </WorldRealChatHost>
  );
}

function stopObjectiveParticipant(speaker: ConversationSpeaker): Promise<void> {
  return speaker.objectiveId ? stopAgentChatTurn(speaker.objectiveId, undefined, objectiveHome(speaker.objectiveId) ?? getActiveServer()) : Promise.resolve();
}

function useWorldGroupUseRequests(rootObjectiveId: string): readonly ObjectiveUseRequest[] {
  const state = useConsoleState();
  const requests = useAllObjectiveUseRequests();
  return useMemo(() => {
    const ids = new Set([
      rootObjectiveId,
      ...state.nestedObjectiveRecords
        .filter((record) => record.parentObjectiveId === rootObjectiveId)
        .map((record) => record.id),
    ]);
    return requests.filter((request) => ids.has(request.objectiveId));
  }, [rootObjectiveId, state.nestedObjectiveRecords, requests]);
}

function WorldObjectiveConversationHost({
  actor,
  rootObjectiveId,
  initialFocusObjectiveId = null,
  initialIntent = null,
  onOpenObjective,
  onOpenCommodore,
  onClose,
}: {
  readonly actor: WorldActorSpec;
  readonly rootObjectiveId: string;
  readonly initialFocusObjectiveId?: string | null | undefined;
  readonly initialIntent?: WorldConversationInitialIntent | undefined;
  readonly onOpenObjective: (objectiveId: string) => void;
  readonly onOpenCommodore?: ((commodoreId: string) => void) | undefined;
  readonly onClose: () => void;
}) {
  const locale = activeLocale();
  const cliT = getCommodoreT(locale);
  const worldT = getWorldT(locale);
  const consoleState = useConsoleState();
  const rawSnapshot = useGroupTimeline(rootObjectiveId);
  const snapshot = useLocalizedSnapshot(rawSnapshot, locale);
  const clusters = useGroupClusters();
  const useRequests = useWorldGroupUseRequests(rootObjectiveId);
  const [answered, setAnswered] = useState<readonly string[]>([]);
  const hasLiveRecord = useMemo(
    () => consoleState.objectiveRecords.some((record) => record.id === rootObjectiveId),
    [consoleState.objectiveRecords, rootObjectiveId],
  );
  const defaultView: "detail" | "chat" = !hasLiveRecord || initialIntent === "goals" ? "detail" : "chat";
  const [viewState, setViewState] = useState<{
    readonly key: string;
    readonly mode: "detail" | "chat";
  }>(() => ({
    key: `${rootObjectiveId}\0${initialIntent ?? ""}`,
    mode: defaultView,
  }));
  const viewKey = `${rootObjectiveId}\0${initialIntent ?? ""}`;
  const [tabbed, setTabbed] = useState(false);
  const effectiveView: "detail" | "chat" = !hasLiveRecord
    ? "detail"
    : viewState.key === viewKey
      ? viewState.mode
      : defaultView;

  const leaving = usePanelFadeLeaving();
  // 사령관 서랍 안에서 탭으로 상세를 열 때도 같은 페이드로 나타난다.
  const tabFade = leaving !== null && tabbed;
  useEffect(() => {
    if (leaving) return;
    void loadObjective(rootObjectiveId).catch(() => undefined);
    if (hasLiveRecord) {
      ensureObjectiveTimeline(rootObjectiveId);
    }
    setAnswered([]);
    setContextFlyout(null);
    return () => {
      setContextFlyout(null);
    };
  }, [hasLiveRecord, leaving, rootObjectiveId]);

  const conversation = useMemo(
    () => clusters.find((cluster) => cluster.conversation?.objectiveId === rootObjectiveId)?.conversation ?? null,
    [clusters, rootObjectiveId],
  );
  const actions = conversation?.actions ?? null;
  const commander = useMemo(
    () => snapshot.participants.find((participant) => participant.speaker.kind === "commander")?.speaker ?? null,
    [snapshot.participants],
  );
  const decision = snapshot.decision && !answered.includes(snapshot.decision.id) ? snapshot.decision : null;

  const resendCliFailure = useCallback(() => {
    if (!actions || !snapshot.cliFailurePrompt) return;
    void actions.send({ kind: "commander" }, snapshot.cliFailurePrompt).catch(() => undefined);
  }, [actions, snapshot.cliFailurePrompt]);

  const sendOpenUI = useCallback((text: string, speaker: ConversationSpeaker) => {
    void actions?.send({ kind: speaker.kind === "commodore" ? "commodore" : "commander" }, text).catch(() => undefined);
  }, [actions]);

  const draftOpenUI = useCallback((text: string) => {
    fillGroupComposerDraft(rootObjectiveId, text);
  }, [rootObjectiveId]);

  const baseOpenUIOpen = conversation?.openUIOpen ?? null;
  const worldOpenUIOpen = useMemo<OpenUIOpenPort | null>(() => {
    if (!baseOpenUIOpen) return null;
    return {
      accepts: baseOpenUIOpen.accepts,
      resolve: baseOpenUIOpen.resolve,
      open: (target, origin) => {
        if (target.kind === "objective") {
          onOpenObjective(target.id);
          return;
        }
        if (target.kind === "commodore" && onOpenCommodore) {
          onOpenCommodore(target.id);
          return;
        }
        baseOpenUIOpen.open(target, origin);
      },
    };
  }, [baseOpenUIOpen, onOpenObjective, onOpenCommodore]);

  const resolveRecord = useCallback((objectiveId: string, isMember: boolean): ObjectiveRecord => {
    const found = consoleState.objectiveRecords.find((record) => record.id === objectiveId)
      ?? consoleState.nestedObjectiveRecords.find((record) => record.id === objectiveId);
    if (found) return found;
    const boardObjective = findAnyObjective(rootObjectiveId);
    const participant = snapshot.participants.find((item) => item.speaker.objectiveId === objectiveId);
    return {
      id: objectiveId,
      commodoreId: boardObjective?.commodoreId ?? actor.commodoreId ?? "",
      theaterId: boardObjective?.theaterId ?? "",
      title: participant?.speaker.name ?? boardObjective?.title ?? actor.name,
      ...(isMember ? { parentObjectiveId: rootObjectiveId } : {}),
      ts: { createdAt: 0, updatedAt: 0 },
    };
  }, [consoleState.objectiveRecords, consoleState.nestedObjectiveRecords, rootObjectiveId, snapshot.participants, actor.commodoreId, actor.name]);

  const bodyObjectiveId = initialFocusObjectiveId ?? rootObjectiveId;
  const railScope = useMemo<ContextRailScope>(
    () => ({ kind: "objective", objectiveId: rootObjectiveId, bodyObjectiveId }),
    [rootObjectiveId, bodyObjectiveId],
  );

  const rootRecord = useMemo(() => resolveRecord(rootObjectiveId, false), [resolveRecord, rootObjectiveId]);
  const rootModel = readObjectiveLaunch(rootRecord).model;
  const cards = (
    <>
      {decision ? (
        <DecisionCard
          decision={decision}
          actions={actions}
          asker={commander}
          language={locale}
          onAnswered={(id) => setAnswered((current) => (current.includes(id) ? current : [...current, id]))}
        />
      ) : null}
      {useRequests.map((request) => <UseRequestGroupCard key={request.id} request={request} />)}
      {snapshot.cliFailure ? (
        <CliFailureCard
          t={cliT}
          cause={snapshot.cliFailure}
          {...(rootModel ? { model: rootModel } : {})}
          canResend={Boolean(actions && snapshot.cliFailurePrompt)}
          onResend={resendCliFailure}
        />
      ) : null}
    </>
  );

  const composer = (
    <GroupComposer
      key={rootObjectiveId}
      rootObjectiveId={rootObjectiveId}
      snapshot={snapshot}
      actions={actions}
      language={locale}
      cliFailure={snapshot.cliFailure ?? null}
      onStopOne={stopObjectiveParticipant}
    />
  );

  const resolvedCommodoreId = useMemo(
    () => actor.commodoreId
      ?? findAnyObjective(rootObjectiveId)?.commodoreId
      ?? consoleState.objectiveRecords.find((record) => record.id === rootObjectiveId)?.commodoreId
      ?? null,
    [actor.commodoreId, consoleState.objectiveRecords, rootObjectiveId],
  );
  const handleSelectRelatedObjective = useCallback((nextId: string) => {
    onOpenObjective(nextId);
    return true;
  }, [onOpenObjective]);
  const handleOpenOwnerCommodore = useMemo(
    () => (onOpenCommodore && resolvedCommodoreId ? () => onOpenCommodore(resolvedCommodoreId) : undefined),
    [onOpenCommodore, resolvedCommodoreId],
  );

  return (
    <WorldRealChatHost
      role={actor.role === "commodore" ? "commander" : actor.role}
      railScope={railScope}
    >
      <div className="world-objective-view-shell">
        {hasLiveRecord ? (
          <div
            className="world-objective-view-tabs"
            role="tablist"
            aria-label={worldT("theWorld.drawer.objectiveViewAria")}
            data-testid="world-objective-view-tabs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={effectiveView === "detail"}
              className={`world-objective-view-tab${effectiveView === "detail" ? " is-active" : ""}`}
              data-testid="world-objective-tab-detail"
              onClick={() => {
                setTabbed(true);
                setViewState({ key: viewKey, mode: "detail" });
              }}
            >
              {worldT("theWorld.drawer.objectiveTabDetail")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveView === "chat"}
              className={`world-objective-view-tab${effectiveView === "chat" ? " is-active" : ""}`}
              data-testid="world-objective-tab-chat"
              onClick={() => setViewState({ key: viewKey, mode: "chat" })}
            >
              {worldT("theWorld.drawer.objectiveTabChat")}
            </button>
          </div>
        ) : null}
        {effectiveView === "detail" ? (
          <div
            key="detail"
            className={`world-objective-detail-body${tabFade ? " panel-fade" : ""}`}
            data-enter={tabFade ? "" : undefined}
            data-testid="world-objective-quest-detail"
            data-objective-id={rootObjectiveId}
          >
            <CommandBoardCardSheet
              key={rootObjectiveId}
              objectiveId={rootObjectiveId}
              language={locale === "ko" ? "ko" : "en"}
              hideBack
              hideWorldShortcut
              resolveTimeline
              onClose={onClose}
              onOpenObjective={null}
              onOpenCommodore={handleOpenOwnerCommodore}
              onSelectObjective={handleSelectRelatedObjective}
            />
          </div>
        ) : (
          <div className="world-objective-flow-body">
            <OpenUINavigationContext.Provider value={worldOpenUIOpen}>
              <CommanderFlowConversation
                snapshot={snapshot}
                language={locale}
                variant="canvas"
                awaitingCheckpoint={Boolean(decision) || useRequests.length > 0}
                cards={cards}
                composer={composer}
                browserNotice={<BrowserActivityLines objectiveId={rootObjectiveId} />}
                {...(actions ? { onOpenUISend: sendOpenUI, onOpenUIDraft: draftOpenUI } : {})}
              />
            </OpenUINavigationContext.Provider>
          </div>
        )}
      </div>
    </WorldRealChatHost>
  );
}

export function useObjectiveSummaryInWorld(objectiveId: string | null) {
  const consoleState = useConsoleState();
  const server = objectiveId ? objectiveHome(objectiveId) : undefined;
  const boardObjective = useSyncExternalStore(
    subscribeObjectiveOrFinished,
    () => (objectiveId ? findAnyObjective(objectiveId, server) : null),
    () => null,
  );
  if (!objectiveId) return null;
  return boardObjective
    ?? (server ? getServerConsoleState(server).objectiveRecords.find((record) => record.id === objectiveId) : undefined)
    ?? consoleState.objectiveRecords.find((record) => record.id === objectiveId)
    ?? consoleState.nestedObjectiveRecords.find((record) => record.id === objectiveId)
    ?? null;
}

export function resolveObjectiveCommodoreIdInWorld(objectiveId: string): string | null {
  const server = objectiveHome(objectiveId);
  const boardObjective = findAnyObjective(objectiveId, server);
  if (boardObjective?.commodoreId) return boardObjective.commodoreId;
  const state = server ? getServerConsoleState(server) : getConsoleState();
  return state.objectiveRecords.find((record) => record.id === objectiveId)?.commodoreId
    ?? state.nestedObjectiveRecords.find((record) => record.id === objectiveId)?.commodoreId
    ?? null;
}

type ActorConversationProps = Parameters<typeof renderActorBody>[0];

/** 대화는 그 사령관이 사는 머신에서 연다. 화면의 서버만 옮겨 가고 월드는 그대로다. */
export function renderActorConversation(props: ActorConversationProps): ReactNode {
  const objectiveId = props.inspectedObjectiveId ?? props.actor.rootObjectiveId ?? props.actor.objectiveId ?? null;
  const server = (props.actor.commodoreId ? serverOfCommodore(props.actor.commodoreId) : null) ?? (objectiveId ? serverOfObjective(objectiveId) : null);
  return <MachineStage key={server?.id ?? ""} server={server}>{renderActorBody(props)}</MachineStage>;
}

function renderActorBody(props: {
  readonly actor: WorldActorSpec;
  readonly inspectedObjectiveId?: string | null | undefined;
  readonly initialIntent?: WorldConversationInitialIntent | undefined;
  readonly onOpenObjective: (objectiveId: string) => void;
  readonly onOpenCommodore?: ((commodoreId: string) => void) | undefined;
  readonly onClose: () => void;
}): ReactNode {
  // 사령관 드로어 안에서 목표를 클릭해 드릴다운한 경우: 콘솔과 동일한 목표 상세·지휘관 플로우로 전환한다.
  // 두 화면은 콘솔 목표 패널과 같은 페이드로 오간다.
  if (props.actor.role === "commodore" && (props.inspectedObjectiveId || props.actor.commodoreId)) {
    return (
      <PanelFadeSwitch key={props.actor.id}>
        {props.inspectedObjectiveId ? (
          <WorldObjectiveConversationHost
            key={props.inspectedObjectiveId}
            actor={props.actor}
            rootObjectiveId={props.inspectedObjectiveId}
            initialIntent={props.initialIntent}
            onOpenObjective={props.onOpenObjective}
            onOpenCommodore={props.onOpenCommodore}
            onClose={props.onClose}
          />
        ) : props.actor.commodoreId ? (
          <WorldCommodoreConversationHost
            key={props.actor.commodoreId}
            commodoreId={props.actor.commodoreId}
            initialIntent={props.initialIntent}
            onOpenObjective={props.onOpenObjective}
            onOpenCommodore={props.onOpenCommodore}
            onClose={props.onClose}
          />
        ) : null}
      </PanelFadeSwitch>
    );
  }
  const rootObjectiveId = props.inspectedObjectiveId ?? props.actor.rootObjectiveId ?? props.actor.objectiveId ?? null;
  if (rootObjectiveId) {
    const memberObjectiveId = props.actor.role === "member" && props.actor.objectiveId && props.actor.objectiveId !== rootObjectiveId
      ? props.actor.objectiveId
      : null;
    return (
      <WorldObjectiveConversationHost
        key={`${rootObjectiveId}:${memberObjectiveId ?? ""}`}
        actor={props.actor}
        rootObjectiveId={rootObjectiveId}
        initialFocusObjectiveId={memberObjectiveId}
        initialIntent={props.initialIntent}
        onOpenObjective={props.onOpenObjective}
        onOpenCommodore={props.onOpenCommodore}
        onClose={props.onClose}
      />
    );
  }
  return (
    <div className="the-world-panel-empty">
      {props.actor.summaryLines.map((line, i) => (
        <p key={i}>• {line}</p>
      ))}
    </div>
  );
}

export function renderCommodoreAsks(
  commodoreId: string,
  askId?: string,
  onAnswered?: (askId: string) => void,
): ReactNode {
  return (
    <ServerScope server={serverOfCommodore(commodoreId)}>
      <WorldCommodoreAsksView commodoreId={commodoreId} askId={askId} onAnswered={onAnswered} />
    </ServerScope>
  );
}

/** 머신마다 읽은 배열을 하나로 잇는다. 어느 머신의 것도 바뀌지 않았으면 같은 배열을 돌려준다. */
function joinMachines<T>(read: (server: ServerStore | undefined) => readonly T[]): () => readonly T[] {
  let parts: readonly (readonly T[])[] = [];
  let joined: readonly T[] = [];
  return () => {
    const next = machinesToRead().map(read);
    if (next.length === 1) return next[0]!;
    if (next.length !== parts.length || next.some((part, index) => part !== parts[index])) {
      parts = next;
      joined = next.flat();
    }
    return joined;
  };
}
const readFleetObjectives = joinMachines((server) => readAllObjectives(server));
const readFleetSummaries = joinMachines((server) => listedObjectiveSummaries(server));
function subscribeFleetObjectives(listener: () => void): () => void {
  const off = subscribeObjectiveOrFinished(listener);
  const offMachines = subscribeWorldMachines(listener);
  return () => { off(); offMachines(); };
}

export function useWorldObjectiveSnapshots(): Readonly<Record<string, WorldObjectiveLiveSummary>> {
  const objectives = useSyncExternalStore(subscribeFleetObjectives, readFleetObjectives, readFleetObjectives);
  const summaries = useSyncExternalStore(subscribeFleetObjectives, readFleetSummaries, readFleetSummaries);
  return useMemo(() => {
    const byId = new Map(summaries.map((item) => [item.id, item]));
    const out: Record<string, WorldObjectiveLiveSummary> = {};
    for (const objective of objectives) {
      if (objective.removed) continue;
      const { done: doneMissions, total: totalMissions } = objectiveProgress(objective);
      const pendingCriteria = objective.criteriaProposals.length;
      const summary = byId.get(objective.id);
      const started = isObjectiveStarted(objective, summary?.ownActivity ?? summary?.activity);
      const status: WorldObjectiveLiveSummary["status"] = objective.done
        ? "done"
        : objective.awaitingReview || livePersonHold(objective, "review")
          ? "review"
          : pendingCriteria > 0 || livePersonHold(objective, "criteria")
            ? "criteria"
            : started
              ? "active"
              : "fresh";
      out[objective.id] = { status, doneMissions, totalMissions, pendingCriteria };
    }
    return out;
  }, [objectives, summaries]);
}

export function openCreateCommodore(): void {
  requestCommodoreCreate();
}

export function openApprovals(): void {
  openApprovalList();
}

export function closeApprovals(): void {
  closeApprovalList();
}

export function toggleApprovals(): void {
  toggleApprovalList();
}

export function isApprovalsOpen(): boolean {
  return approvalOpen();
}

export function subscribeApprovalsOpen(listener: () => void): () => void {
  return subscribeApprovals(listener);
}

export function getSessionWorkStep(sessionId: string): {
  readonly working: boolean;
  readonly step: string | null;
  readonly detail: string | null;
} {
  const machines = machinesToRead();
  const server = machines.find((candidate) => getAgentState(candidate).sessions[sessionId] !== undefined) ?? machines[0];
  const session = getAgentState(server).sessions[sessionId];
  return {
    working: session?.modelActivity === "working",
    step: getSessionStep(sessionId, server) ?? null,
    detail: getSessionStepDetail(sessionId, server) ?? null,
  };
}

export function subscribeSessionWorkSteps(listener: () => void): () => void {
  const offSteps = subscribeAllSessionSteps(listener);
  const offAgent = subscribeAgent(listener);
  return () => {
    offSteps();
    offAgent();
  };
}

/** 그 승인을 청한 머신. */
function approvalHome(approvalId: string): ServerStore | undefined {
  const spaceId = approvalId.startsWith("browser:") ? approvalId.slice("browser:".length) : null;
  return reachableMachines().find((server) => spaceId !== null
    ? browserHandoffsOf(server).some((handoff) => handoff.spaceId === spaceId)
    : approvalItems(server).some((item) => item.id === approvalId));
}

export function answerApprovalInWorld(id: string, decision: WorldApprovalDecision): Promise<void> {
  return answerApproval(id, decision, approvalHome(id));
}

function WorldSharedBrowserHandoffCard({
  spaceId,
  actions,
  onOpenBrowserTab,
  onAnswered,
}: {
  readonly spaceId: string;
  readonly actions?: ReactNode | undefined;
  readonly onOpenBrowserTab?: (() => void) | undefined;
  readonly onAnswered?: (() => void) | undefined;
}) {
  const handoffs = useBrowserHandoffs();
  const handoff = handoffs.find((candidate) => candidate.spaceId === spaceId) ?? null;
  const hasTimer = handoff?.expiresAt !== undefined;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!hasTimer) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasTimer]);
  if (!handoff) return null;
  return (
    <ApprovalBrowserHandoffCard
      handoff={handoff}
      now={now}
      {...(onOpenBrowserTab ? { onOpenTab: onOpenBrowserTab } : {})}
      {...(actions !== undefined ? { actions } : {})}
      {...(onAnswered ? { onReturned: onAnswered } : {})}
    />
  );
}

function WorldSharedRegularApprovalCard({
  approvalId,
  actions,
  onAnswered,
}: {
  readonly approvalId: string;
  readonly actions?: ReactNode | undefined;
  readonly onAnswered?: (() => void) | undefined;
}) {
  const server = useOptionalActiveServerStore() ?? undefined;
  const readItems = useCallback(() => approvalItems(server), [server]);
  const items = useSyncExternalStore(subscribeApprovals, readItems, readItems);
  const item = items.find((candidate) => candidate.id === approvalId) ?? null;
  if (!item) return null;
  return <ApprovalCard item={item} actions={actions} {...(onAnswered ? { onAnswered } : {})} />;
}

function WorldSharedApprovalCard({
  approvalId,
  actions,
  onOpenBrowserTab,
  onAnswered,
}: {
  readonly approvalId: string;
  readonly actions?: ReactNode | undefined;
  readonly onOpenBrowserTab?: (() => void) | undefined;
  readonly onAnswered?: (() => void) | undefined;
}) {
  if (approvalId.startsWith("browser:")) {
    return (
      <WorldSharedBrowserHandoffCard
        key={approvalId}
        spaceId={approvalId.slice("browser:".length)}
        actions={actions}
        onOpenBrowserTab={onOpenBrowserTab}
        onAnswered={onAnswered}
      />
    );
  }
  return (
    <WorldSharedRegularApprovalCard
      key={approvalId}
      approvalId={approvalId}
      actions={actions}
      onAnswered={onAnswered}
    />
  );
}

export function renderApprovalCardInWorld(props: {
  readonly approvalId: string;
  readonly actions?: ReactNode | undefined;
  readonly onOpenBrowserTab?: (() => void) | undefined;
  readonly onAnswered?: (() => void) | undefined;
}): ReactNode {
  return (
    <ServerScope server={approvalHome(props.approvalId) ?? null}>
      <WorldSharedApprovalCard
        approvalId={props.approvalId}
        actions={props.actions}
        onOpenBrowserTab={props.onOpenBrowserTab}
        onAnswered={props.onAnswered}
      />
    </ServerScope>
  );
}

export function renderApprovalDiff(props: {
  readonly now: string | null;
  readonly after: string | null;
  readonly nowLabel: string;
  readonly afterLabel: string;
  readonly none: string;
}): ReactNode {
  return (
    <ApprovalDiff
      now={props.now}
      after={props.after}
      nowLabel={props.nowLabel}
      afterLabel={props.afterLabel}
      none={props.none}
    />
  );
}

export function renderApprovalLifeRing(props: {
  readonly seconds?: number | undefined;
  readonly total?: number | undefined;
}): ReactNode {
  return <LifeRing seconds={props.seconds} total={props.total} />;
}

const readFleetTaskforces = joinMachines((server) => readTaskforces(server));
function subscribeFleetTaskforces(listener: () => void): () => void {
  const offActive = subscribeTaskforces(listener);
  const off = subscribeEveryMachine((server) => subscribeTaskforces(listener, server), listener);
  return () => { offActive(); off(); };
}
/** 원탁이 놓인 콘솔. 구성원은 함대의 어느 머신에나 산다. */
const taskforceHome = (taskforceId: string): ServerStore | undefined =>
  worldMachines().find((server) => readTaskforces(server).some((row) => row.id === taskforceId));

export function useWorldTaskforces(): readonly WorldTaskforceSummary[] {
  const list = useSyncExternalStore(subscribeFleetTaskforces, readFleetTaskforces, readFleetTaskforces);
  return useMemo<readonly WorldTaskforceSummary[]>(
    () =>
      list.map((tf) => ({
        id: tf.id,
        name: tf.name,
        topic: tf.topic,
        memberCommodoreIds: [...tf.members],
        judgingCount: tf.chainPaused ? 0 : tf.judging.length,
        chainPaused: tf.chainPaused === true,
        previewText: tf.preview?.text ?? null,
      })),
    [list],
  );
}

export function useWorldTaskforceLive(taskforceId: string | null): WorldTaskforceLiveSnapshot | null {
  const id = taskforceId ?? "";
  const server = id ? taskforceHome(id) : undefined;
  const readSnapshot = useCallback(() => readTaskforce(id, server), [id, server]);
  const snapshot = useSyncExternalStore(subscribeFleetTaskforces, readSnapshot, readSnapshot);
  const summaries = useSyncExternalStore(subscribeFleetTaskforces, readFleetTaskforces, readFleetTaskforces);

  useEffect(() => {
    if (id) void loadTaskforce(id, false, server);
  }, [id, server]);

  return useMemo<WorldTaskforceLiveSnapshot | null>(() => {
    if (!id) return null;
    const summary = summaries.find((row) => row.id === id) ?? null;
    const removed = wasTaskforceRemoved(id, server);
    const recentEntries: readonly WorldTaskforceLedgerEvent[] = snapshot.entries.slice(-16).map((entry) => ({
      seq: entry.seq,
      at: entry.at,
      speakerKind: entry.speaker.kind,
      ...(entry.speaker.kind === "commodore" ? { commodoreId: entry.speaker.commodoreId } : {}),
      ...(entry.speaker.kind === "system" ? { systemCode: entry.speaker.code } : {}),
      text: entry.text,
      mentions: entry.mentions,
      actionCount: entry.actions?.length ?? 0,
    }));
    const chainPaused = snapshot.state?.chain.paused ?? (summary?.chainPaused === true);
    const judgingCommodoreIds = chainPaused
      ? []
      : (snapshot.judging.length > 0 ? snapshot.judging : (summary?.judging ?? []));
    return {
      id,
      name: snapshot.state?.name ?? summary?.name ?? "",
      topic: snapshot.state?.topic ?? summary?.topic ?? "",
      memberCommodoreIds: snapshot.state?.members ?? summary?.members ?? [],
      judgingCommodoreIds,
      chainPaused,
      chainCount: snapshot.state?.chain.count ?? 0,
      loaded: snapshot.loaded,
      error: snapshot.error,
      removed,
      latestEntry: recentEntries.at(-1) ?? null,
      recentEntries,
    };
  }, [id, server, snapshot, summaries]);
}

function WorldTaskforceConversationHost({
  taskforceId,
  onOpenCommodore,
  onOpenObjective,
}: {
  readonly taskforceId: string;
  readonly onOpenCommodore: (commodoreId: string) => void;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string) => void;
}) {
  const locale = activeLocale() === "ko" ? "ko" : "en";

  useEffect(() => {
    setContextFlyout(null);
    return () => {
      setContextFlyout(null);
    };
  }, [taskforceId]);

  const railScope = useMemo<ContextRailScope>(
    () => ({
      kind: "surface",
      surfaceId: TASKFORCE_SURFACE_ID,
      params: {
        taskforceId,
        onOpenCommodore,
      },
    }),
    [taskforceId, onOpenCommodore],
  );

  return (
    <WorldRealChatHost role="taskforce" railScope={railScope}>
      <TaskforceBody
        key={taskforceId}
        id={taskforceId}
        language={locale}
        onOpenReportDetail={onOpenObjective}
        onOpenBoardAction={onOpenObjective}
      />
    </WorldRealChatHost>
  );
}

export function renderTaskforceConversation(props: {
  readonly taskforceId: string;
  readonly onOpenCommodore: (commodoreId: string) => void;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string) => void;
}): ReactNode {
  const server = taskforceHome(props.taskforceId) ?? null;
  return (
    <MachineStage key={server?.id ?? ""} server={server}>
      <WorldTaskforceConversationHost
        key={props.taskforceId}
        taskforceId={props.taskforceId}
        onOpenCommodore={props.onOpenCommodore}
        onOpenObjective={props.onOpenObjective}
      />
    </MachineStage>
  );
}

export function deleteTaskforceInConsole(taskforceId: string): void {
  standOn(taskforceHome(taskforceId) ?? null);
  requestTaskforceDelete(taskforceId);
}

// ─── 단일 제독(`playerRig` = 제독) 인월드 브리지 ────────────────────────────

const EMPTY_ADMIRAL_LIVE_STATE: WorldAdmiralLiveState = Object.freeze({
  enabled: false,
  starState: "idle",
  starReason: null,
  hasError: false,
  activeTasks: 0,
  working: false,
  openAsksCount: 0,
  openAsksByCommodoreId: Object.freeze({}),
  openAsks: Object.freeze([]),
  workingCommodoreIds: Object.freeze([]),
  latestBeam: null,
});

let admiralBeamNonceCounter = 0;

export function useWorldAdmiralLive(): WorldAdmiralLiveState {
  const snap = useAdmiralSnapshot();
  const enabled = snap.installed;
  const locale = activeLocale();

  const attemptedLoadEpochRef = useRef<number | null>(null);
  useEffect(() => {
    if (!enabled) {
      attemptedLoadEpochRef.current = null;
      return;
    }
    if (snap.loaded) {
      attemptedLoadEpochRef.current = snap.connectionEpoch;
      return;
    }
    if (snap.loading || attemptedLoadEpochRef.current === snap.connectionEpoch) return;
    attemptedLoadEpochRef.current = snap.connectionEpoch;
    void loadAdmiralState(locale);
  }, [enabled, locale, snap.connectionEpoch, snap.loaded, snap.loading]);

  const seenRef = useRef<{
    initialized: boolean;
    epoch: number;
    delegations: Set<string>;
    completed: Set<string>;
    asks: Set<string>;
    latestBeam: WorldAdmiralDelegationBeamSignal | null;
  }>({
    initialized: false,
    epoch: -1,
    delegations: new Set(),
    completed: new Set(),
    asks: new Set(),
    latestBeam: null,
  });

  return useMemo<WorldAdmiralLiveState>(() => {
    if (!enabled) return EMPTY_ADMIRAL_LIVE_STATE;
    const state = snap.state;
    const delegations = state?.delegations ?? [];
    const openAsks: WorldAdmiralDelegatedAskSummary[] = [];
    const openAsksByCommodoreId: Record<string, number> = {};
    const workingCommodoreSet = new Set<string>();
    const seenAskKeys = new Set<string>();

    for (const delegation of delegations) {
      if (delegation.excludedAt !== undefined) continue;
      if (delegation.status === "working" || delegation.status === "queued") {
        if (delegation.commodoreId) workingCommodoreSet.add(delegation.commodoreId);
      }
      for (const ask of delegation.openAsks ?? []) {
        const key = `${delegation.id}:${ask.id}`;
        if (seenAskKeys.has(key)) continue;
        seenAskKeys.add(key);
        const commodoreId = ask.commodoreId ?? delegation.commodoreId;
        const commodoreName = ask.commodoreAlias ?? delegation.commodoreAlias;
        if (commodoreId) {
          openAsksByCommodoreId[commodoreId] = (openAsksByCommodoreId[commodoreId] ?? 0) + 1;
        }
        const singleQuestion = ask.questions.length === 1 && !ask.questions[0]!.multiSelect
          ? ask.questions[0]!
          : null;
        const options = singleQuestion && singleQuestion.options.length > 0
          ? singleQuestion.options.map((opt) => opt.label)
          : undefined;
        openAsks.push({
          delegationId: delegation.id,
          askId: ask.id,
          commodoreId,
          commodoreName,
          ...(ask.objectiveId ?? delegation.objectiveId
            ? { objectiveId: ask.objectiveId ?? delegation.objectiveId }
            : {}),
          title: ask.reason || ask.questions[0]?.header || ask.questions[0]?.text || commodoreName,
          question: ask.questions[0]?.text || ask.reason,
          ...(options ? { options } : {}),
          allowCustom: true,
        });
      }
    }

    const tracker = seenRef.current;
    if (tracker.epoch !== snap.connectionEpoch) {
      tracker.initialized = false;
      tracker.epoch = snap.connectionEpoch;
      tracker.delegations = new Set();
      tracker.completed = new Set();
      tracker.asks = new Set();
      tracker.latestBeam = null;
    }

    if (state) {
      if (!tracker.initialized) {
        for (const delegation of delegations) {
          tracker.delegations.add(delegation.id);
          if (delegation.status === "completed") tracker.completed.add(delegation.id);
        }
        for (const key of seenAskKeys) tracker.asks.add(key);
        tracker.initialized = true;
      } else {
        let nextBeam: WorldAdmiralDelegationBeamSignal | null = null;
        for (const delegation of delegations) {
          if (delegation.excludedAt !== undefined) continue;
          if (!tracker.delegations.has(delegation.id)) {
            tracker.delegations.add(delegation.id);
            if (delegation.commodoreId) {
              admiralBeamNonceCounter += 1;
              nextBeam = {
                nonce: admiralBeamNonceCounter,
                delegationId: delegation.id,
                commodoreId: delegation.commodoreId,
                kind: "delegate",
                label: delegation.commodoreAlias,
              };
            }
          } else if (delegation.status === "completed" && !tracker.completed.has(delegation.id)) {
            tracker.completed.add(delegation.id);
            if (delegation.commodoreId) {
              admiralBeamNonceCounter += 1;
              nextBeam = {
                nonce: admiralBeamNonceCounter,
                delegationId: delegation.id,
                commodoreId: delegation.commodoreId,
                kind: "report",
                label: delegation.commodoreAlias,
              };
            }
          }
        }
        for (const ask of openAsks) {
          const key = `${ask.delegationId}:${ask.askId}`;
          if (!tracker.asks.has(key)) {
            tracker.asks.add(key);
            if (ask.commodoreId) {
              admiralBeamNonceCounter += 1;
              nextBeam = {
                nonce: admiralBeamNonceCounter,
                delegationId: ask.delegationId,
                commodoreId: ask.commodoreId,
                kind: "ask",
                label: ask.commodoreName,
              };
            }
          }
        }
        if (nextBeam) tracker.latestBeam = nextBeam;
        const liveDelegationIds = new Set(delegations.map((delegation) => delegation.id));
        for (const id of tracker.delegations) {
          if (!liveDelegationIds.has(id)) tracker.delegations.delete(id);
        }
        for (const id of tracker.completed) {
          if (!liveDelegationIds.has(id)) tracker.completed.delete(id);
        }
        for (const key of tracker.asks) {
          if (!seenAskKeys.has(key)) tracker.asks.delete(key);
        }
      }
    }

    const sharedAdmiralActor = projectWorldAdmiralActor(readWorldAdmiralSnapshot(state));
    const starState = sharedAdmiralActor.admiralStarState;
    const starReason = state?.star.reason ?? null;
    const hasError = starReason === "admiral_turn_error" || Boolean(snap.error);
    const activeTasks = state?.star.activeTasks
      ?? (state?.tasks.filter((task) => task.status === "active").length ?? 0);
    const working = state?.run.phase === "turn" || starState === "working";

    return {
      enabled: true,
      starState,
      activity: sharedAdmiralActor.activity,
      starReason,
      hasError,
      activeTasks,
      working,
      openAsksCount: openAsks.length,
      openAsksByCommodoreId,
      openAsks,
      workingCommodoreIds: [...workingCommodoreSet],
      latestBeam: tracker.latestBeam,
    };
  }, [enabled, snap.connectionEpoch, snap.error, snap.state]);
}

function WorldAdmiralConversationHost({
  activityOpen,
  onToggleActivity,
  onSetActivityOpen,
  onCloseActivity,
  onOpenCommodore,
  onOpenObjective,
  onOpenTaskforce,
  onClose,
}: {
  readonly activityOpen: boolean;
  readonly onToggleActivity: () => void;
  readonly onSetActivityOpen?: ((open: boolean) => void) | undefined;
  readonly onCloseActivity: () => void;
  readonly onOpenCommodore: (
    commodoreId: string,
    options?: { readonly askId?: string | undefined; readonly objectiveId?: string | undefined },
  ) => void;
  readonly onOpenObjective: (objectiveId: string, commodoreId?: string | null) => void;
  readonly onOpenTaskforce?: ((taskforceId: string) => void) | undefined;
  readonly onClose: () => void;
}) {
  const locale = activeLocale();
  const snap = useAdmiralSnapshot();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const slideRef = useRef<HTMLDivElement | null>(null);

  const releaseSlideFocus = useCallback((returnToChip: boolean) => {
    const slide = slideRef.current;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    if (!slide || !(active instanceof HTMLElement) || !slide.contains(active)) return;
    if (returnToChip) {
      const chip = hostRef.current
        ?.closest(".the-world-real-chat-host")
        ?.querySelector<HTMLElement>('[data-edge-chip="activity"]');
      if (chip) {
        chip.focus({ preventScroll: true });
        return;
      }
    }
    active.blur();
  }, []);

  const handleCloseActivity = useCallback(() => {
    releaseSlideFocus(true);
    onCloseActivity();
  }, [onCloseActivity, releaseSlideFocus]);

  const handleToggleActivity = useCallback(() => {
    if (activityOpen) {
      releaseSlideFocus(true);
    }
    onToggleActivity();
  }, [activityOpen, onToggleActivity, releaseSlideFocus]);

  const handleSetActivityOpen = useCallback((open: boolean) => {
    if (!open) {
      releaseSlideFocus(true);
    }
    if (onSetActivityOpen) {
      onSetActivityOpen(open);
      return;
    }
    if (open !== activityOpen) {
      onToggleActivity();
    }
  }, [activityOpen, onSetActivityOpen, onToggleActivity, releaseSlideFocus]);

  useEffect(() => {
    setContextFlyout(null);
    return () => {
      setContextFlyout(null);
    };
  }, []);

  // 외부 상태 변경으로 슬라이드가 닫힐 때도 숨겨진 패널 안 초점이 남지 않도록 정리한다.
  useEffect(() => {
    if (!activityOpen) {
      releaseSlideFocus(false);
    }
  }, [activityOpen, releaseSlideFocus]);

  // 대화 본문 내 위임 스트립·자동 보고에서 활동 패널 열기를 요청하면 닫혀 있던 활동 슬라이드를 연다.
  const prevRailOpenNonceRef = useRef(snap.railOpenRequestNonce);
  useEffect(() => {
    if (snap.railOpenRequestNonce === prevRailOpenNonceRef.current) return;
    prevRailOpenNonceRef.current = snap.railOpenRequestNonce;
    if (!activityOpen) {
      handleSetActivityOpen(true);
    }
  }, [activityOpen, handleSetActivityOpen, snap.railOpenRequestNonce]);

  const railScope = useMemo<ContextRailScope>(
    () => ({
      kind: "surface",
      surfaceId: ADMIRAL_SURFACE_ID,
      params: {},
    }),
    [],
  );

  const navOverrides = useMemo<AdmiralNavigationOverrides>(
    () => ({
      openCommodore: onOpenCommodore,
      openObjective: onOpenObjective,
      ...(onOpenTaskforce ? { openTaskforce: onOpenTaskforce } : {}),
      // 갑판은 월드 위의 제독에게서 열린다. 같은 말이 두 곳에 보이지 않게 지휘실은 닫는다.
      openPlanning: () => {
        openAdmiralPlanning();
        onClose();
      },
      activityPanel: {
        open: activityOpen,
        toggle: handleToggleActivity,
        setOpen: handleSetActivityOpen,
      },
    }),
    [activityOpen, handleSetActivityOpen, handleToggleActivity, onClose, onOpenCommodore, onOpenObjective, onOpenTaskforce],
  );

  return (
    <AdmiralNavigationContext.Provider value={navOverrides}>
      <WorldRealChatHost role="admiral" railScope={railScope}>
        <div ref={hostRef} className="the-world-admiral-host" data-world-overlay="" data-activity-open={activityOpen ? "true" : "false"}>
          <AdmiralConversationBody language={locale} />
          {activityOpen ? (
            <div
              className="the-world-admiral-activity-backdrop"
              onClick={handleCloseActivity}
              aria-hidden="true"
            />
          ) : null}
          <div
            ref={slideRef}
            className="the-world-admiral-activity-slide"
            data-open={activityOpen ? "true" : "false"}
            inert={!activityOpen}
          >
            <AdmiralActivityPanel
              language={locale}
              embeddedOpen={activityOpen}
              onEmbeddedClose={handleCloseActivity}
            />
          </div>
        </div>
      </WorldRealChatHost>
    </AdmiralNavigationContext.Provider>
  );
}

export function renderAdmiralConversation(props: {
  readonly activityOpen: boolean;
  readonly onToggleActivity: () => void;
  readonly onSetActivityOpen?: ((open: boolean) => void) | undefined;
  readonly onCloseActivity: () => void;
  readonly onOpenCommodore: (
    commodoreId: string,
    options?: { readonly askId?: string | undefined; readonly objectiveId?: string | undefined },
  ) => void;
  readonly onOpenObjective: (objectiveId: string, commodoreId?: string | null) => void;
  readonly onOpenTaskforce?: ((taskforceId: string) => void) | undefined;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <WorldAdmiralConversationHost
      activityOpen={props.activityOpen}
      onToggleActivity={props.onToggleActivity}
      onSetActivityOpen={props.onSetActivityOpen}
      onCloseActivity={props.onCloseActivity}
      onOpenCommodore={props.onOpenCommodore}
      onOpenObjective={props.onOpenObjective}
      onOpenTaskforce={props.onOpenTaskforce}
      onClose={props.onClose}
    />
  );
}

export async function sendMessageToAdmiralInWorld(text: string): Promise<{ readonly ok: boolean; readonly error?: string | undefined }> {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, error: "empty" };
  try {
    const locale = activeLocale();
    const ok = await sendAdmiralMessage(trimmed, locale);
    if (ok) return { ok: true };
    const rawError = readAdmiralSnapshot().error ?? "send_failed";
    return { ok: false, error: formatWorldErrorReason(rawError, undefined, locale) ?? rawError };
  } catch (err) {
    const rawError = err instanceof Error ? err.message : String(err);
    return { ok: false, error: formatWorldErrorReason(rawError) ?? rawError };
  }
}

export async function answerAdmiralDelegatedAskInWorld(
  delegationId: string,
  askId: string,
  answer: {
    readonly selected?: readonly string[] | undefined;
    readonly text?: string | undefined;
    readonly custom?: string | undefined;
  },
): Promise<{ readonly ok: boolean; readonly error?: string | undefined }> {
  try {
    const delegations = readAdmiralSnapshot().state?.delegations ?? [];
    const delegation = delegations.find((item) => item.id === delegationId);
    const ask = delegation?.openAsks?.find((item) => item.id === askId);
    const firstQuestion = ask?.questions[0];
    const questionId = firstQuestion?.id ?? "q1";
    const selectedOptionIds: string[] = [];
    for (const token of answer.selected ?? []) {
      const matched = firstQuestion?.options.find((opt) => opt.id === token || opt.label === token);
      selectedOptionIds.push(matched ? matched.id : token);
    }
    const text = (answer.custom ?? answer.text ?? "").trim();
    await answerAdmiralAsk({
      delegationId,
      askId,
      answers: [{
        questionId,
        selectedOptionIds,
        text,
      }],
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function focusAdmiralDelegatedAskInWorld(delegationId: string, askId: string): void {
  focusAdmiralAsk(delegationId, askId);
}

export function acknowledgeAdmiralInWorld(): Promise<void> {
  return acknowledgeAdmiral();
}

export function openAdmiralInConsole(): void {
  clearCommandBoardWorldReturn();
  closeStageView();
  suspendTheWorld();
  openAdmiralConversation();
}

export function openTaskforceInConsole(taskforceId: string): void {
  clearCommandBoardWorldReturn();
  standOn(taskforceHome(taskforceId) ?? null);
  openTaskforce(taskforceId);
}

export function openCreateTaskforce(options?: {
  readonly preselectedMembers?: readonly string[] | undefined;
  readonly initialName?: string | undefined;
  readonly initialTopic?: string | undefined;
  readonly memberGroups?: readonly {
    readonly id: string;
    readonly label: string;
    readonly memberIds: readonly string[];
    readonly meta?: string | undefined;
  }[] | undefined;
  readonly memberGroupsLabel?: string | undefined;
  readonly onCreated?: ((taskforceId: string) => void) | undefined;
}): void {
  // 원탁은 함대 콘솔에 놓이고 어느 머신의 사령관이든 앉는다. 옛 버전 머신의 사령관은 그 머신의 원탁에만 앉는다.
  const server = taskforceCreateServer(options?.preselectedMembers?.[0] ? serverOfCommodore(options.preselectedMembers[0]) : getActiveServer());
  standOn(server);
  const here = (commodoreId: string) => readRoomCommodores().some((row) => row.commodoreId === commodoreId && canJoinRoomOn(server, row));
  requestTaskforceCreate({
    ...options,
    ...(options?.preselectedMembers ? { preselectedMembers: options.preselectedMembers.filter(here) } : {}),
    ...(options?.memberGroups ? { memberGroups: options.memberGroups.filter((group) => group.memberIds.every(here)) } : {}),
    appearance: "world-light",
  });
}

export function syncSelectedCommodoreInConsole(commodoreId: string, askId?: string): void {
  if (!commodoreId) return;
  standOn(serverOfCommodore(commodoreId));
  setZoneCommodore(commodoreId);
  openCommodoreConversation(commodoreId, askId ? { askId } : {});
}

export function syncSelectedTaskforceInConsole(taskforceId: string): void {
  if (!taskforceId) return;
  standOn(taskforceHome(taskforceId) ?? null);
  openTaskforce(taskforceId, { focusComposer: false });
}

export function syncSelectedObjectiveInWorld(commodoreId: string, objectiveId: string): void {
  if (!objectiveId) return;
  standOn(serverOfObjective(objectiveId) ?? serverOfCommodore(commodoreId));
  if (commodoreId) setZoneCommodore(commodoreId);
  openCommanderConversation(commodoreId, objectiveId);
}

export function syncSelectedObjectiveInConsole(commodoreId: string | null, objectiveId: string): void {
  if (!objectiveId) return;
  const existing = findAnyObjective(objectiveId) ?? findFinishedObjective(objectiveId);
  const state = getConsoleState();
  const matchedRecord = state.objectiveRecords.find(
    (item) => item.id === objectiveId && (!commodoreId || item.commodoreId === commodoreId),
  );
  const resolvedCommodoreId =
    commodoreId
    || existing?.commodoreId
    || matchedRecord?.commodoreId
    || "";
  if (resolvedCommodoreId) setZoneCommodore(resolvedCommodoreId);
  clearCommandBoardWorldReturn();
  suspendTheWorld();
  if (matchedRecord) {
    openCommanderConversation(resolvedCommodoreId, objectiveId);
    return;
  }
  closeStageView();
  const theaterId = existing?.theaterId ?? "";
  openFreshConversation(objectiveId, theaterId || undefined, resolvedCommodoreId || undefined);
}

const EMPTY_OBJECTIVE_READ_WATERMARKS: ReadonlyMap<string, number> = new Map();

export function useObjectiveReadWatermarks(): ReadonlyMap<string, number> {
  const commodoreList = useSyncExternalStore(subscribeFleetCommodores, readFleetCommodores, readFleetCommodores);
  const readWatermarkKey = useCallback((): string => {
    const merged = new Map<string, number>();
    for (const row of commodoreList) {
      if (!row.commodoreId) continue;
      const watermarks = readObjectivePanelState(row.commodoreId).readWatermarks;
      if (watermarks.size === 0) continue;
      for (const [objectiveId, at] of watermarks) {
        if (at <= 0) continue;
        const normalizedId = normalizeWorldObjectiveId(objectiveId);
        const prev = merged.get(normalizedId) ?? 0;
        if (at > prev) merged.set(normalizedId, at);
      }
    }
    if (merged.size === 0) return "";
    return [...merged.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, at]) => `${id}=${at}`)
      .join("|");
  }, [commodoreList]);
  const watermarkKey = useSyncExternalStore(subscribeObjectivePanel, readWatermarkKey, readWatermarkKey);

  return useMemo<ReadonlyMap<string, number>>(() => {
    if (!watermarkKey) return EMPTY_OBJECTIVE_READ_WATERMARKS;
    const map = new Map<string, number>();
    for (const entry of watermarkKey.split("|")) {
      const sep = entry.lastIndexOf("=");
      if (sep <= 0) continue;
      const id = entry.slice(0, sep);
      const at = Number(entry.slice(sep + 1));
      if (id && Number.isFinite(at) && at > 0) {
        map.set(id, at);
      }
    }
    return map;
  }, [watermarkKey]);
}

export function useWorldCommandBoardCounts(): WorldCommandBoardSummary {
  const counts = useCommandBoardCounts();
  return useMemo<WorldCommandBoardSummary>(
    () => ({
      totalOpen: counts.totalOpen,
      fresh: counts.fresh,
      active: counts.active,
      review: counts.review,
      done: counts.done,
      overdue: counts.overdue,
    }),
    [counts.active, counts.done, counts.fresh, counts.overdue, counts.review, counts.totalOpen],
  );
}

export function openCommandBoardInConsole(commodoreId?: string): void {
  if (commodoreId) standOn(serverOfCommodore(commodoreId));
  openCommandBoard(commodoreId ? { commodoreId } : undefined);
}

export function openObjectiveDetailInConsole(request: WorldOpenObjectiveDetailRequest): void {
  clearCommandBoardWorldReturn();
  standOn(serverOfObjective(request.objectiveId) ?? (request.commodoreId ? serverOfCommodore(request.commodoreId) : null));
  closeStageView();
  const live = findAnyObjective(request.objectiveId);
  const commodoreId = request.commodoreId ?? live?.commodoreId ?? undefined;
  let section = request.section;
  let decisionTarget: PersonHoldTarget | undefined;

  if (request.intent === "review") {
    if (live && !live.removed) {
      if (livePersonHold(live, "review")) {
        decisionTarget = "review";
      } else if (livePersonHold(live, "criteria")) {
        section = section ?? "criteria";
        decisionTarget = "criteria";
      } else if (livePersonHold(live, "followup")) {
        section = section ?? "followup";
        decisionTarget = "followup";
      } else if ((live.criteriaProposals?.length ?? 0) > 0) {
        section = section ?? "criteria";
      } else {
        decisionTarget = "review";
      }
    } else {
      decisionTarget = "review";
    }
  } else if (request.intent === "followup") {
    section = section ?? "followup";
    if (live && !live.removed && livePersonHold(live, "followup")) {
      decisionTarget = "followup";
    }
  } else if (request.intent === "results") {
    section = section ?? "evidence";
  }

  openObjectiveDetail({
    objectiveId: request.objectiveId,
    ...(commodoreId ? { commodoreId } : {}),
    ...(request.missionId ? { missionId: request.missionId } : {}),
    ...(section ? { section } : {}),
    ...(decisionTarget ? { decisionTarget } : {}),
    ...(request.onReturn ? { onReturn: request.onReturn } : {}),
  });
  suspendTheWorld();
}

export function clearObjectiveDetailReturnInWorld(): void {
  clearObjectiveDetailReturn();
}

export function createOpenCommodoreInboxInConsole(
  getTheaterContributions: () => readonly TheaterContribution[],
): (request: WorldOpenCommodoreInboxRequest) => void {
  return (request) => {
    clearCommandBoardWorldReturn();
    standOn(serverOfCommodore(request.commodoreId));
    closeStageView();
    const address = resolveTheaterInboxAddress(getTheaterContributions(), request.commodoreId, request.pageId);
    setZoneCommodore(request.commodoreId);
    selectBrowserSpaceForCommodore(request.commodoreId);

    const registerReturn = () => {
      if (request.onReturn) {
        setTheaterInboxReturnCallback({
          theaterId: request.commodoreId,
          pageId: request.pageId,
          onReturn: request.onReturn,
        });
      } else {
        clearTheaterInboxReturnCallback();
      }
    };

    if (isCommodoreConversationActive() && openCommodoreConversation(request.commodoreId)) {
      setCommodoreMapMode(request.commodoreId, "chat");
      registerReturn();
      if (request.pageId === "routines") {
        revealContextExtra("routines");
      } else {
        openCommodoreTheaterSettings(request.commodoreId, "theaters");
      }
      suspendTheWorld();
      return;
    }

    registerReturn();
    openTheaterInbox({ theaterId: request.commodoreId, ...address, returnFocus: null });
    suspendTheWorld();
  };
}

export function clearCommodoreInboxReturnInWorld(): void {
  clearTheaterInboxReturnCallback();
}

export function focusCommodoreAskInWorld(commodoreId: string, askId: string): void {
  requestCommodoreAskFocus(commodoreId, askId, "world");
}

export function clearCommodoreAskFocusInWorld(): void {
  clearCommodoreAskFocus("world");
}

/** 월드는 대표에 묶여 있으므로 대표의 연결을 본다. 끊긴 머신의 사령관은 따로 표시한다. */
export function useCommodoreOnlineInWorld(): boolean {
  const lead = useFleetLead();
  const online = useCommodoreOnline();
  const readLead = () => (lead ? getServerConsoleState(lead).connection === "live" : null);
  return useSyncExternalStore((listener) => (lead ? subscribeServerConsoleState(lead, listener) : () => undefined), readLead, readLead) ?? online;
}

export function toggleCommodoreRoutineInWorld(
  commodoreId: string,
  routineId: string,
  enabled: boolean,
): Promise<void> {
  return toggleCommodoreRoutine(commodoreId, routineId, enabled, homeOf(commodoreId));
}

export function removeCommodoreRoutineInWorld(
  commodoreId: string,
  routineId: string,
): Promise<void> {
  return removeCommodoreRoutine(commodoreId, routineId, homeOf(commodoreId));
}

export function useAllCommodoreMemoriesInWorld(
  commodoreIds: readonly string[],
  options?: { readonly enabled?: boolean },
): Readonly<Record<string, WorldCommodoreMemoryState>> {
  const enabled = options?.enabled ?? true;
  const idsKey = commodoreIds.join("\0");
  const machines = useSyncExternalStore(subscribeFleetCommodores, readFleetCommodores, readFleetCommodores);
  useEffect(() => {
    if (!enabled) return;
    for (const id of commodoreIds) if (id && !readCommodoreMemory(id, homeOf(id)).loaded) void loadCommodoreMemory(id, homeOf(id));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- idsKey가 commodoreIds를, machines가 사는 머신을 대표한다.
  }, [enabled, idsKey, machines]);
  const last = useRef<Readonly<Record<string, WorldCommodoreMemoryState>>>({});
  const read = () => {
    const ids = commodoreIds.filter(Boolean);
    if (Object.keys(last.current).length !== ids.length || ids.some((id) => last.current[id] !== readCommodoreMemory(id, homeOf(id)))) {
      last.current = Object.fromEntries(ids.map((id) => [id, readCommodoreMemory(id, homeOf(id))]));
    }
    return last.current;
  };
  return useSyncExternalStore(subscribeFleetCommodoresLive, read, read);
}

export async function refreshCommodoreMemoriesInWorld(
  commodoreIds: readonly string[],
): Promise<void> {
  const uniqueIds = [...new Set(commodoreIds.filter((id) => id.length > 0))];
  await Promise.allSettled(uniqueIds.map((id) => loadCommodoreMemory(id, homeOf(id))));
}

export function consolidateCommodoreMemoryInWorld(
  commodoreId: string,
): Promise<WorldMemoryConsolidationResult> {
  return consolidateCommodoreMemory(commodoreId, homeOf(commodoreId));
}

export function fillCommodoreChatDraftInWorld(
  commodoreId: string,
  text: string,
  options?: { readonly preserveExisting?: boolean | undefined },
): void {
  if (!commodoreId || !text) return;
  fillCommodoreComposerDraft(commodoreId, text, {
    preserveExisting: options?.preserveExisting ?? true,
    server: homeOf(commodoreId),
  });
}

export function hasCommodoreChatDraftInWorld(commodoreId: string): boolean {
  if (!commodoreId) return false;
  return hasCommodoreComposerDraft(commodoreId, homeOf(commodoreId));
}

export function subscribeCommodoreChatDraftInWorld(
  commodoreId: string,
  listener: () => void,
): () => void {
  if (!commodoreId) return () => undefined;
  return subscribeCommodoreComposerDraft(commodoreId, listener, homeOf(commodoreId));
}

/**
 * 이미 메모리에 로드된 사령관 기록에서 `wake:routine` / `result` 신호만 비파괴로 읽는다.
 * 네트워크 요청을 발생시키지 않으며, 기록이 아직 없거나 루틴 깨움 이력이 없으면 `null`을 돌려준다.
 */
export function getCommodoreRoutineSignal(commodoreId: string): WorldRoutineTranscriptSignal | null {
  const entries = readCommodore(commodoreId, homeOf(commodoreId)).entries;
  if (!entries || entries.length === 0) return null;
  let inRoutineTurn = false;
  let lastRoutineWakeAt: number | null = null;
  let lastRoutineOutcome: WorldRoutineOutcome = null;
  let lastRoutineResultAt: number | null = null;
  let lastRoutineError: string | undefined;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (entry.kind === "wake") {
      const hasRoutine = entry.reasons.some((r) => r === "routine" || r.startsWith("routine:"));
      if (hasRoutine) {
        inRoutineTurn = true;
        lastRoutineWakeAt = entry.at;
      } else {
        inRoutineTurn = false;
      }
    } else if (entry.kind === "result") {
      if (inRoutineTurn) {
        lastRoutineOutcome = entry.outcome;
        lastRoutineResultAt = entry.at;
        lastRoutineError = entry.error;
        inRoutineTurn = false;
      }
    }
  }

  if (lastRoutineWakeAt === null) return null;
  return {
    lastRoutineWakeAt,
    activeRoutineTurn: inRoutineTurn,
    lastRoutineOutcome,
    lastRoutineResultAt,
    ...(lastRoutineError ? { lastRoutineError } : {}),
  };
}

/**
 * 완료·보관 목표를 기존 공개 `/finished` API로 1회 수화한다.
 */
export function ensureFinishedObjectivesForCommodores(commodoreIds: readonly string[]): void {
  for (const id of commodoreIds) {
    if (id) ensureFinishedObjectives(id, homeOf(id));
  }
}

export function subscribeTrophyObjectives(listener: () => void): () => void {
  return subscribeFleetObjectives(listener);
}

interface MutableRollupCounts {
  completedCount: number;
  prCount: number;
  mergedPrCount: number;
  openPrCount: number;
  evidenceCount: number;
  openFollowupCount: number;
}

interface DeliverableStats {
  readonly theaterId: string;
  readonly theaterLabel: string;
  readonly prCount: number;
  readonly mergedPrCount: number;
  readonly openPrCount: number;
  readonly evidenceCount: number;
  readonly openFollowupCount: number;
}

interface TrophyRollupCacheEntry {
  finishedRev: number;
  commodoreListRef: ReturnType<typeof readCommodoreList> | null;
  finishedCounts: Map<string, MutableRollupCounts>;
  finishedObjectiveIds: Set<string>;
  combinedLiveRef: readonly Objective[] | null;
  combinedResult: Readonly<Record<string, WorldTrophyVillageRollup>>;
}

function createTrophyRollupCacheEntry(): TrophyRollupCacheEntry {
  return {
    finishedRev: -1,
    commodoreListRef: null,
    finishedCounts: new Map(),
    finishedObjectiveIds: new Set(),
    combinedLiveRef: null,
    combinedResult: {},
  };
}

// 파생 집계 전용 메모 캐시 — ServerStore 인스턴스별로 격리하며 별도 도메인 스토어를 추가하지 않는다.
const trophyRollupCacheByServer = new WeakMap<ServerStore, TrophyRollupCacheEntry>();
const defaultTrophyRollupCache = createTrophyRollupCacheEntry();

function getTrophyRollupCacheEntry(server: ServerStore | null): TrophyRollupCacheEntry {
  if (!server) return defaultTrophyRollupCache;
  let entry = trophyRollupCacheByServer.get(server);
  if (!entry) {
    entry = createTrophyRollupCacheEntry();
    trophyRollupCacheByServer.set(server, entry);
  }
  return entry;
}

function accumulateRollupCounts(counts: Map<string, MutableRollupCounts>, obj: Objective): void {
  let entry = counts.get(obj.commodoreId);
  if (!entry) {
    entry = {
      completedCount: 0,
      prCount: 0,
      mergedPrCount: 0,
      openPrCount: 0,
      evidenceCount: 0,
      openFollowupCount: 0,
    };
    counts.set(obj.commodoreId, entry);
  }
  if (obj.done) entry.completedCount += 1;
  for (const res of obj.results) {
    if (res.kind === "pr") {
      entry.prCount += 1;
      if (res.observation.state === "merged") entry.mergedPrCount += 1;
      else if (res.observation.state === "open") entry.openPrCount += 1;
    } else if (res.kind === "evidence") {
      entry.evidenceCount += 1;
    }
  }
  entry.openFollowupCount += openFollowups(obj).length;
}

/** 끊긴 머신의 마을도 이미 세운 기념비를 지킨다. */
export function readTrophyVillageRollups(): Readonly<Record<string, WorldTrophyVillageRollup>> {
  const machines = worldMachines();
  return machines.length > 1 ? Object.assign({}, ...machines.map(readMachineRollups)) : readMachineRollups(machines[0] ?? getActiveServer());
}

function readMachineRollups(server: ServerStore | null): Readonly<Record<string, WorldTrophyVillageRollup>> {
  const cache = getTrophyRollupCacheEntry(server);
  const liveObjectives = readAllObjectives(server);
  const commodoreList = readCommodoreList(server);
  const finishedRev = finishedObjectivesRevision(server);

  if (
    cache.finishedRev === finishedRev
    && cache.commodoreListRef === commodoreList
    && cache.combinedLiveRef === liveObjectives
  ) {
    return cache.combinedResult;
  }

  // 보관된 `/finished` 목표 수백 건은 finishedRevision·사령관 목록이 바뀔 때만 재집계한다.
  if (cache.finishedRev !== finishedRev || cache.commodoreListRef !== commodoreList) {
    const finishedById = new Map<string, Objective>();
    for (const row of commodoreList) {
      if (!row.commodoreId) continue;
      for (const obj of finishedObjectives(row.commodoreId, server)) {
        if (!obj.removed) finishedById.set(obj.id, obj);
      }
    }
    const nextFinishedCounts = new Map<string, MutableRollupCounts>();
    const nextFinishedIds = new Set<string>();
    for (const obj of finishedById.values()) {
      nextFinishedIds.add(obj.id);
      accumulateRollupCounts(nextFinishedCounts, obj);
    }
    cache.finishedCounts = nextFinishedCounts;
    cache.finishedObjectiveIds = nextFinishedIds;
    cache.finishedRev = finishedRev;
    cache.commodoreListRef = commodoreList;
  }

  const mergedCounts = new Map<string, MutableRollupCounts>();
  for (const [commodoreId, c] of cache.finishedCounts) {
    mergedCounts.set(commodoreId, { ...c });
  }
  for (const obj of liveObjectives) {
    if (obj.removed || cache.finishedObjectiveIds.has(obj.id)) continue;
    accumulateRollupCounts(mergedCounts, obj);
  }

  const out: Record<string, WorldTrophyVillageRollup> = {};
  for (const [commodoreId, c] of mergedCounts) {
    out[commodoreId] = {
      ...c,
      hasTrophyContent:
        c.completedCount > 0
        || c.prCount > 0
        || c.evidenceCount > 0
        || c.openFollowupCount > 0,
    };
  }
  cache.combinedLiveRef = liveObjectives;
  cache.combinedResult = out;
  return out;
}

export async function adoptObjectiveFollowupInWorld(
  objectiveId: string,
  candidateId: string,
  rev: number,
  language: ConsoleLocale,
): Promise<WorldFollowupAdoptResult> {
  const originatingStore = objectiveHome(objectiveId) ?? getActiveServer();
  const api = objectivesApi(originatingStore);
  if (!api) return { ok: false, error: "objectives_unavailable" };
  try {
    const batchId = newBatchId();
    const result = await post<{ objective?: Objective }>(api, "/followup/adopt", {
      objectiveId,
      language,
      batchId,
      followups: [{ id: candidateId, rev }],
    }, undefined, originatingStore);
    let createdObjectiveId: string | null = null;
    if (result?.objective) {
      applyObjectiveResponse(result.objective, originatingStore);
      const batch = result.objective.followupBatches.find((b) => b.id === batchId);
      const item = batch?.items.find((i) => i.candidateId === candidateId);
      createdObjectiveId = item?.objectiveId ?? null;
    } else if (isServerLive(originatingStore)) {
      void loadObjective(objectiveId, originatingStore).catch(() => undefined);
    }
    return { ok: true, createdObjectiveId };
  } catch (failure: unknown) {
    return { ok: false, error: bandReason(getObjectivesT(language), failure) };
  }
}

export async function discardObjectiveFollowupInWorld(
  objectiveId: string,
  candidateId: string,
  language: ConsoleLocale,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const originatingStore = objectiveHome(objectiveId) ?? getActiveServer();
  const api = objectivesApi(originatingStore);
  if (!api) return { ok: false, error: "objectives_unavailable" };
  try {
    const result = await post<{ objective?: Objective }>(api, "/followup/discard", {
      objectiveId,
      candidateId,
      language,
    }, undefined, originatingStore);
    if (result?.objective) applyObjectiveResponse(result.objective, originatingStore);
    else if (isServerLive(originatingStore)) void loadObjective(objectiveId, originatingStore).catch(() => undefined);
    return { ok: true };
  } catch (failure: unknown) {
    return { ok: false, error: bandReason(getObjectivesT(language), failure) };
  }
}

export async function retryObjectiveFollowupInWorld(
  objectiveId: string,
  batchId: string,
  candidateId: string,
  language: ConsoleLocale,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const originatingStore = objectiveHome(objectiveId) ?? getActiveServer();
  const api = objectivesApi(originatingStore);
  if (!api) return { ok: false, error: "objectives_unavailable" };
  try {
    const result = await post<{ objective?: Objective }>(api, "/followup/retry", {
      objectiveId,
      batchId,
      candidateId,
      language,
    }, undefined, originatingStore);
    if (result?.objective) applyObjectiveResponse(result.objective, originatingStore);
    else if (isServerLive(originatingStore)) void loadObjective(objectiveId, originatingStore).catch(() => undefined);
    return { ok: true };
  } catch (failure: unknown) {
    return { ok: false, error: bandReason(getObjectivesT(language), failure) };
  }
}

export function renderFollowupDiscardButtonInWorld(props: {
  readonly candidateId: string;
  readonly title: string;
  readonly language: ConsoleLocale;
  readonly disabled?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly className?: string | undefined;
  readonly onDiscard: () => void;
}): ReactNode {
  return (
    <FollowupDiscardButton
      candidateId={props.candidateId}
      t={getObjectivesT(props.language)}
      disabled={props.disabled}
      busy={props.busy}
      className={props.className}
      itemTitle={props.title}
      onDiscard={() => props.onDiscard()}
    />
  );
}

function WorldObjectiveFollowupBatches({
  objectiveId,
  language,
  onRetry,
  onOpenObjective,
  getOpenTargetOpenerKey,
}: {
  readonly objectiveId: string;
  readonly language: ConsoleLocale;
  readonly onRetry: (batchId: string, candidateId: string) => void;
  readonly onOpenObjective: (objectiveId: string) => void;
  readonly getOpenTargetOpenerKey?: ((targetObjectiveId: string) => string | undefined) | undefined;
}) {
  const read = useCallback(() => findAnyObjective(objectiveId, objectiveHome(objectiveId)), [objectiveId]);
  const objective = useSyncExternalStore(subscribeObjectiveOrFinished, read, read);
  const batches = useMemo(() => (objective ? readBatches(objective) : []), [objective]);
  const history = useMemo(() => (objective ? readHistory(objective) : null), [objective]);
  if (batches.length === 0 && !history) return null;
  return (
    <FollowupBatchResults
      batches={batches}
      leftover={[]}
      historyTotal={history}
      language={language}
      t={getObjectivesT(language)}
      onRetry={onRetry}
      onOpenObjective={onOpenObjective}
      getOpenTargetOpenerKey={getOpenTargetOpenerKey}
    />
  );
}

export function renderFollowupBatchResultsInWorld(props: {
  readonly objectiveId: string;
  readonly language: ConsoleLocale;
  readonly onRetry: (batchId: string, candidateId: string) => void;
  readonly onOpenObjective: (objectiveId: string) => void;
  readonly getOpenTargetOpenerKey?: ((targetObjectiveId: string) => string | undefined) | undefined;
}): ReactNode {
  return (
    <WorldObjectiveFollowupBatches
      key={props.objectiveId}
      objectiveId={props.objectiveId}
      language={props.language}
      onRetry={props.onRetry}
      onOpenObjective={props.onOpenObjective}
      getOpenTargetOpenerKey={props.getOpenTargetOpenerKey}
    />
  );
}

export function renderEvidencePreviewInWorld(props: {
  readonly objectiveId: string;
  readonly resultId: string;
  readonly evidenceId: string;
  readonly fileName: string;
  readonly language: ConsoleLocale;
  readonly plain?: boolean | undefined;
}): ReactNode {
  return (
    <ServerScope server={serverOfObjective(props.objectiveId)}>
      <EvidenceTextContent
        key={`${props.objectiveId}:${props.resultId}:${props.evidenceId}:${props.plain ? "plain" : "fmt"}`}
        t={getObjectivesT(props.language)}
        src={resultFileUrl(props.objectiveId, { id: props.resultId, evidenceId: props.evidenceId })}
        name={props.fileName}
        plain={props.plain}
      />
    </ServerScope>
  );
}

interface QuestBoardCommodoreMeta {
  readonly commodoreActorById: ReadonlyMap<string, WorldActorSpec>;
  readonly commodoreNameById: ReadonlyMap<string, string>;
  readonly theaterLabelById: ReadonlyMap<string, string>;
  /** 월드 안의 폴더 이름. */
  readonly theaterIdOf: (commodoreId: string, theaterId: string) => string;
  readonly resolveMediaUrl: (path: string, commodoreId: string) => string;
}

interface CompiledTrophyCollection {
  readonly ids: ReadonlySet<string>;
  readonly objectives: readonly WorldTrophyObjectiveItem[];
  readonly prs: readonly WorldDeliverablePrItem[];
  readonly evidences: readonly WorldDeliverableEvidenceItem[];
  readonly artifacts: readonly WorldDeliverableArtifactItem[];
  readonly openFollowups: readonly WorldOpenFollowupItem[];
  readonly followupBatchGroups: readonly WorldTrophyFollowupBatchGroup[];
  readonly rollupMap: ReadonlyMap<string, MutableRollupCounts>;
  readonly deliverableStats: ReadonlyMap<string, DeliverableStats>;
  readonly mergedPrCount: number;
}

function resolveCommodoreMetaName(meta: QuestBoardCommodoreMeta, commodoreId: string): string {
  return (
    meta.commodoreActorById.get(commodoreId)?.name
    ?? meta.commodoreNameById.get(commodoreId)
    ?? (commodoreId ? commodoreId.slice(0, 8) : "")
  );
}

function compileTrophyObjectives(
  objectives: Iterable<Objective>,
  meta: QuestBoardCommodoreMeta,
): CompiledTrophyCollection {
  const ids = new Set<string>();
  const trophyObjectives: WorldTrophyObjectiveItem[] = [];
  const allPrs: WorldDeliverablePrItem[] = [];
  const allEvidences: WorldDeliverableEvidenceItem[] = [];
  const allArtifacts: WorldDeliverableArtifactItem[] = [];
  const allOpenFollowups: WorldOpenFollowupItem[] = [];
  const allFollowupBatchGroups: WorldTrophyFollowupBatchGroup[] = [];
  const rollupMap = new Map<string, MutableRollupCounts>();
  const deliverableStats = new Map<string, DeliverableStats>();
  let totalMergedPrCount = 0;

  for (const obj of objectives) {
    ids.add(obj.id);
    const ownerActor = meta.commodoreActorById.get(obj.commodoreId);
    const commodoreName = resolveCommodoreMetaName(meta, obj.commodoreId);
    const commodoreTone = ownerActor?.tone ?? "moss";
    const theaterId = obj.theaterId && meta.theaterIdOf(obj.commodoreId, obj.theaterId);
    const theaterLabel = meta.theaterLabelById.get(theaterId) ?? (obj.theaterId ? obj.theaterId.slice(0, 8) : "");

    const objectiveMeta = {
      objectiveId: obj.id,
      executionMode: obj.executionMode,
      objectiveTitle: obj.title,
      commodoreId: obj.commodoreId,
      commodoreActorId: ownerActor?.id ?? null,
      commodoreName,
      commodoreTone,
      theaterId,
      theaterLabel,
    };
    const prs: WorldDeliverablePrItem[] = [];
    const evidences: WorldDeliverableEvidenceItem[] = [];
    const artifacts: WorldDeliverableArtifactItem[] = [];
    let mergedPrCount = 0;
    let openPrCount = 0;

    for (const res of obj.results) {
      if (res.kind === "pr") {
        const safeUrl = safeExternalResultUrl(res.url) ?? "";
        const prItem: WorldDeliverablePrItem = {
          id: res.id,
          ...objectiveMeta,
          owner: res.owner,
          repo: res.repo,
          number: res.number,
          url: safeUrl,
          label: res.label ?? null,
          title: res.observation.title ?? null,
          note: res.note ?? null,
          state: res.observation.state,
          errorCode: res.observation.state === "error" ? res.observation.error.code : null,
          stale: res.observation.stale,
          checkedAt: res.observation.checkedAt,
          addedAt: res.createdAt,
        };
        prs.push(prItem);
        allPrs.push(prItem);
        if (res.observation.state === "merged") {
          mergedPrCount += 1;
          totalMergedPrCount += 1;
        } else if (res.observation.state === "open") {
          openPrCount += 1;
        }
      } else if (res.kind === "evidence") {
        const isImage = res.mediaType !== "text/plain";
        const isMarkdown = res.mediaType === "text/plain" && /\.(md|markdown)$/i.test(res.name);
        const evItem: WorldDeliverableEvidenceItem = {
          id: res.id,
          evidenceId: res.evidenceId,
          ...objectiveMeta,
          name: res.name,
          label: res.label ?? null,
          note: res.note ?? null,
          mediaType: res.mediaType,
          isImage,
          isMarkdown,
          bytes: res.bytes,
          width: res.width,
          height: res.height,
          capturedAt: res.capturedAt,
          addedAt: res.createdAt,
          mediaUrl: meta.resolveMediaUrl(resultFileUrl(obj.id, res), obj.commodoreId),
        };
        evidences.push(evItem);
        allEvidences.push(evItem);
      } else if (res.kind === "artifact") {
        const safeUrl = safeExternalResultUrl(res.url) ?? "";
        const artItem: WorldDeliverableArtifactItem = {
          id: res.id,
          ...objectiveMeta,
          url: safeUrl,
          label: res.label ?? null,
          note: res.note ?? null,
          addedAt: res.createdAt,
        };
        artifacts.push(artItem);
        allArtifacts.push(artItem);
      }
    }

    // 서버 `POST /api/v1/objectives/followup/adopt`는 완료(`done`)·검토 대기(`awaitingReview`) 모두에서 채택을 허용한다.
    const canAdoptObjective = followupsJudgeable(obj);
    const objOpenFollowups: WorldOpenFollowupItem[] = openFollowups(obj).map((fu) => ({
      id: fu.id,
      rev: fu.rev,
      objectiveId: obj.id,
      executionMode: obj.executionMode,
      objectiveTitle: obj.title,
      objectiveDone: Boolean(obj.done),
      objectiveAwaitingReview: obj.awaitingReview,
      canAdopt: canAdoptObjective,
      commodoreId: obj.commodoreId,
      commodoreActorId: ownerActor?.id ?? null,
      commodoreName,
      commodoreTone,
      theaterId,
      theaterLabel,
      title: fu.title,
      summary: fu.summary,
      userImpact: fu.userImpact,
      brief: fu.brief,
      evidenceCount: fu.evidence.length,
      evidence: fu.evidence.map((ev) => ({
        kind: ev.kind,
        path: ev.path,
        line: ev.line,
        text: ev.text,
        note: ev.note,
      })),
      at: fu.at,
      updatedAt: fu.updatedAt,
    }));
    for (const fu of objOpenFollowups) allOpenFollowups.push(fu);

    const objBatches = readBatches(obj);
    const objHistory = readHistory(obj);
    if (objBatches.length > 0 || (objHistory && objHistory.batches > 0)) {
      const batchItems = objBatches.flatMap((batch) =>
        batch.items.map((item) => ({
          candidateId: item.candidateId,
          title: item.snapshot.title,
          summary: item.snapshot.summary,
          userImpact: item.snapshot.userImpact,
          state: item.state,
          objectiveId: item.objectiveId,
          error: item.error,
        })),
      );
      let latestAt = obj.boardUpdatedAt ?? obj.createdAt;
      for (const batch of objBatches) {
        if (batch.at > latestAt) latestAt = batch.at;
      }
      allFollowupBatchGroups.push({
        ...objectiveMeta,
        latestAt,
        itemCount: batchItems.length,
        items: batchItems,
        historyBatchCount: objHistory?.batches ?? 0,
      });
    }

    deliverableStats.set(obj.id, {
      theaterId,
      theaterLabel,
      prCount: prs.length,
      mergedPrCount,
      openPrCount,
      evidenceCount: evidences.length,
      openFollowupCount: objOpenFollowups.length,
    });

    let rollup = rollupMap.get(obj.commodoreId);
    if (!rollup) {
      rollup = {
        completedCount: 0,
        prCount: 0,
        mergedPrCount: 0,
        openPrCount: 0,
        evidenceCount: 0,
        openFollowupCount: 0,
      };
      rollupMap.set(obj.commodoreId, rollup);
    }
    if (obj.done) rollup.completedCount += 1;
    rollup.prCount += prs.length;
    rollup.mergedPrCount += mergedPrCount;
    rollup.openPrCount += openPrCount;
    rollup.evidenceCount += evidences.length;
    rollup.openFollowupCount += objOpenFollowups.length;

    // 완료·보관 목표 목록에는 실제로 완료된 목표만 포함해 함대 일보·우체통 수치와 일치시킨다.
    // 검토 대기(미완료) 목표의 열린 후속 안건·결과물은 위의 각 섹션 컬렉션에 독립 수집된다.
    // 항해가 봉인한 동영상은 결과물 목록이 아니라 기준에 있다.
    for (const video of obj.executionMode === "voyage" ? obj.criteria.flatMap((criterion) => criterion.seal?.videos ?? []) : []) {
      const item: WorldDeliverableEvidenceItem = {
        id: video.id, evidenceId: video.id, objectiveId: obj.id, executionMode: obj.executionMode, objectiveTitle: obj.title,
        commodoreId: obj.commodoreId, commodoreActorId: ownerActor?.id ?? null, commodoreName, commodoreTone, theaterId, theaterLabel,
        name: video.name, label: video.label ?? null, note: null, mediaType: video.mediaType, isImage: false, isMarkdown: false,
        bytes: video.bytes, capturedAt: video.capturedAt, addedAt: video.capturedAt, mediaUrl: meta.resolveMediaUrl(sealedVideoUrl(obj.id, video.id), obj.commodoreId),
      };
      evidences.push(item);
      allEvidences.push(item);
    }

    if (Boolean(obj.done)) {
      const progress = objectiveProgress(obj);
      trophyObjectives.push({
        objectiveId: obj.id,
        executionMode: obj.executionMode,
        title: obj.title,
        commodoreId: obj.commodoreId,
        commodoreActorId: ownerActor?.id ?? null,
        commodoreName,
        commodoreTone,
        theaterId,
        theaterLabel,
        doneAt: obj.done?.at ?? null,
        activityAt: obj.done?.at ?? obj.boardUpdatedAt ?? obj.createdAt,
        archived: obj.archived === true,
        done: Boolean(obj.done),
        awaitingReview: obj.awaitingReview,
        progressDone: progress.done,
        progressTotal: progress.total,
        prs,
        evidences,
        artifacts,
        openFollowups: objOpenFollowups,
      });
    }
  }

  trophyObjectives.sort((a, b) => (b.doneAt ?? b.activityAt) - (a.doneAt ?? a.activityAt));
  allPrs.sort((a, b) => b.addedAt - a.addedAt);
  allEvidences.sort((a, b) => b.capturedAt - a.capturedAt);
  allArtifacts.sort((a, b) => b.addedAt - a.addedAt);
  allOpenFollowups.sort((a, b) => b.updatedAt - a.updatedAt);
  allFollowupBatchGroups.sort((a, b) => b.latestAt - a.latestAt);

  return {
    ids,
    objectives: trophyObjectives,
    prs: allPrs,
    evidences: allEvidences,
    artifacts: allArtifacts,
    openFollowups: allOpenFollowups,
    followupBatchGroups: allFollowupBatchGroups,
    rollupMap,
    deliverableStats,
    mergedPrCount: totalMergedPrCount,
  };
}

function buildLiveTrophySignature(objectives: readonly Objective[]): string {
  if (objectives.length === 0) return "";
  let sig = "";
  for (let i = 0; i < objectives.length; i += 1) {
    const obj = objectives[i]!;
    const doneAt = obj.done?.at ?? 0;
    const isDone = Boolean(obj.done);
    const hasResults = obj.results.length > 0;
    const fups = openFollowups(obj);
    const batches = readBatches(obj);
    const history = readHistory(obj);
    if (!isDone && !hasResults && fups.length === 0 && batches.length === 0 && !history) continue;
    let mDone = 0;
    if (isDone) {
      for (const m of obj.missions) if (m.done) mDone += 1;
    }
    sig += `${obj.id}|${obj.commodoreId}|${obj.theaterId}|${obj.title}|${obj.executionMode ?? ""}|${doneAt}|${obj.boardUpdatedAt}|${obj.createdAt}|${obj.archived ? 1 : 0}|${obj.awaitingReview ? 1 : 0}|${mDone}/${obj.missions.length}|`;
    for (const res of obj.results) {
      if (res.kind === "pr") {
        const errCode = res.observation.state === "error" ? res.observation.error.code : "";
        sig += `p:${res.id}:${res.url}:${res.owner}/${res.repo}#${res.number}:${res.label ?? ""}:${res.note ?? ""}:${res.observation.state}:${res.observation.title ?? ""}:${errCode}:${res.observation.stale ? 1 : 0}:${res.observation.checkedAt ?? 0}:${res.createdAt};`;
      } else if (res.kind === "evidence") {
        sig += `e:${res.id}:${res.evidenceId}:${res.name}:${res.label ?? ""}:${res.note ?? ""}:${res.mediaType}:${res.bytes}:${res.width ?? 0}x${res.height ?? 0}:${res.capturedAt}:${res.createdAt};`;
      } else {
        sig += `a:${res.id}:${res.url}:${res.label ?? ""}:${res.note ?? ""}:${res.createdAt};`;
      }
    }
    if (fups.length > 0) {
      sig += `j:${followupsJudgeable(obj) ? 1 : 0}:`;
      for (const fu of fups) {
        sig += `f:${fu.id}:${fu.rev}:${fu.title}:${fu.summary}:${fu.userImpact}:${fu.brief}:${fu.at}:${fu.updatedAt}:`;
        for (const ev of fu.evidence) {
          sig += `${ev.kind}/${ev.path ?? ""}/${ev.line ?? ""}/${ev.text ?? ""}/${ev.note ?? ""};`;
        }
      }
    }
    if (batches.length > 0) {
      for (const batch of batches) {
        sig += `b:${batch.id}:${batch.at}:`;
        for (const item of batch.items) {
          sig += `i:${item.candidateId}:${item.rev}:${item.state}:${item.objectiveId ?? ""}:${item.error ?? ""}:${item.attempts}:${item.settledAt ?? 0}:${item.snapshot.title};`;
        }
      }
    }
    if (history) {
      sig += `h:${history.batches}/${history.created}/${history.deleted}/${history.abandoned};`;
    }
    sig += "\n";
  }
  return sig;
}

function toRollupRecord(
  map: ReadonlyMap<string, MutableRollupCounts>,
): Record<string, WorldTrophyVillageRollup> {
  const out: Record<string, WorldTrophyVillageRollup> = {};
  for (const [commodoreId, c] of map) {
    out[commodoreId] = {
      ...c,
      hasTrophyContent:
        c.completedCount > 0
        || c.prCount > 0
        || c.evidenceCount > 0
        || c.openFollowupCount > 0,
    };
  }
  return out;
}

/**
 * 제독 퀘스트 게시판 데이터 훅 생성기.
 *
 * - 사령관별 열린 질문(`openAsks`)은 굵은 시그니처 키로 구독해 LLM 스트리밍 중 리렌더를 차단한다.
 * - 보관 완료 목표(`/finished`) 집계와 실시간 상태(질문·승인·클러스터·라이브 목표)의 메모 경계를 분리해,
 *   스트리밍·승인·진행 중 목표 갱신마다 수백 건의 완료 목표가 재순회·재정렬되지 않도록 한다.
 */
const readFleetApprovals = joinMachines((server) => approvalItems(server));
const readFleetHandoffs = joinMachines((server) => (server ? browserHandoffsOf(server) : []));
const subscribeFleetHandoffs = (listener: () => void): (() => void) => subscribeEveryMachine((server) => subscribeBrowserHandoffsOf(server, listener), listener);

export function createUseWorldQuestBoard(clustersSource: ObjectiveClusterSource) {
  return function useWorldQuestBoard(
    actors: readonly WorldActorSpec[],
    _missions?: readonly WorldMissionItem[],
  ): WorldQuestBoardData {
    const readAsksKey = useCallback((): string => {
      let key = "";
      for (let i = 0; i < actors.length; i += 1) {
        const actor = actors[i]!;
        if (actor.role !== "commodore" || !actor.commodoreId) continue;
        const asks = actor.offlineMachine ? [] : openAsks(actor.commodoreId, homeOf(actor.commodoreId));
        if (asks.length === 0) continue;
        key += `${actor.commodoreId}:`;
        for (let j = 0; j < asks.length; j += 1) {
          key += `${asks[j]!.id}@${asks[j]!.at},`;
        }
        key += "|";
      }
      return key;
    }, [actors]);

    const asksKey = useSyncExternalStore(subscribeFleetCommodoresLive, readAsksKey, readAsksKey);
    const approvalVer = useSyncExternalStore(subscribeApprovals, approvalTick, approvalTick);
    const browserHandoffs = useSyncExternalStore(subscribeFleetHandoffs, readFleetHandoffs, readFleetHandoffs);
    const commodoreList = useSyncExternalStore(subscribeFleetCommodores, readFleetCommodores, readFleetCommodores);
    const clusters = useSyncExternalStore(clustersSource.subscribe, clustersSource.get, clustersSource.get);
    const liveObjectives = useSyncExternalStore(subscribeFleetObjectives, readFleetObjectives, readFleetObjectives);
    const readFinishedSnapshotKey = useCallback((): string => {
      let loadingCount = 0;
      for (const row of commodoreList) {
        if (row.commodoreId && finishedObjectivesLoading(row.commodoreId, homeOf(row.commodoreId))) {
          loadingCount += 1;
        }
      }
      return `${machinesToRead().map((server) => finishedObjectivesRevision(server)).join(",")}:${loadingCount}`;
    }, [commodoreList]);
    const finishedKey = useSyncExternalStore(
      subscribeFinishedObjectivesStore,
      readFinishedSnapshotKey,
      readFinishedSnapshotKey,
    );

    // `commodore.description` 승인 대기 시 대상 사령관의 현재 설명을 Diff에 채우기 위해 온디맨드 로드한다.
    const readApprovalDescKey = useCallback((): string => {
      const items = readFleetApprovals();
      let key = "";
      for (const item of items) {
        if (item.type !== "commodore.description") continue;
        const targetId = typeof item.payload.targetId === "string" ? item.payload.targetId : "";
        if (!targetId) continue;
        const text = readCommodore(targetId, homeOf(targetId)).view?.state.description.text ?? "";
        key += `${targetId}:${text.length}:${text.slice(0, 24)}|`;
      }
      return key;
    }, []);
    const approvalDescKey = useSyncExternalStore(subscribeFleetCommodoresLive, readApprovalDescKey, readApprovalDescKey);

    useEffect(() => {
      for (const row of commodoreList) {
        if (row.machine?.offline) continue;
        const server = homeOf(row.commodoreId);
        if (row.commodoreId && readCommodore(row.commodoreId, server).view === null) {
          void loadCommodore(row.commodoreId, false, server);
        }
        if (row.commodoreId) {
          ensureFinishedObjectives(row.commodoreId, server);
        }
      }
    }, [commodoreList]);

    useEffect(() => {
      const items = readFleetApprovals();
      for (const item of items) {
        if (item.type !== "commodore.description") continue;
        const targetId = typeof item.payload.targetId === "string" ? item.payload.targetId : "";
        if (targetId && readCommodore(targetId, homeOf(targetId)).view === null) {
          void loadCommodore(targetId, false, homeOf(targetId));
        }
      }
    }, [approvalVer]);

    // 1. 사령관·극장 정체성 메타데이터(3D 위치·활동 변화와 무관하게 고정 참조 유지)
    let metaSig = "";
    for (let i = 0; i < actors.length; i += 1) {
      const actor = actors[i]!;
      if (actor.role !== "commodore" || !actor.commodoreId) continue;
      metaSig += `a:${actor.commodoreId}:${actor.id}:${actor.name}:${actor.tone}:${actor.offlineMachine ?? ""}|`;
    }
    for (let i = 0; i < commodoreList.length; i += 1) {
      const row = commodoreList[i]!;
      metaSig += `c:${row.machine?.id ?? ""}:${row.commodoreId}:${row.alias ?? ""}:${row.label ?? ""}:`;
      for (let j = 0; j < row.theaters.length; j += 1) {
        const th = row.theaters[j]!;
        metaSig += `${th.theaterId}=${th.label ?? ""},`;
      }
      metaSig += "|";
    }
    const stableMeta = useMemo<QuestBoardCommodoreMeta>(() => {
      const commodoreActorById = new Map<string, WorldActorSpec>();
      for (const actor of actors) {
        if (actor.role === "commodore" && actor.commodoreId) {
          commodoreActorById.set(actor.commodoreId, actor);
        }
      }
      const commodoreNameById = new Map<string, string>();
      const theaterLabelById = new Map<string, string>();
      for (const row of commodoreList) {
        if (row.commodoreId) {
          const name = row.alias || row.label;
          if (name) commodoreNameById.set(row.commodoreId, name);
        }
        for (const th of row.theaters) {
          const theaterId = th.theaterId && worldTheaterId(th.theaterId, row.machine);
          if (theaterId && th.label && !theaterLabelById.has(theaterId)) {
            theaterLabelById.set(theaterId, th.label);
          }
        }
      }
      const machineById = new Map(commodoreList.map((row) => [row.commodoreId, row.machine]));
      const resolveMediaUrl = (path: string, commodoreId: string): string =>
        (homeOf(commodoreId) ?? getFleetLead())?.mediaUrl(path) ?? path;
      return {
        commodoreActorById,
        commodoreNameById,
        theaterLabelById,
        theaterIdOf: (commodoreId, theaterId) => worldTheaterId(theaterId, machineById.get(commodoreId)),
        resolveMediaUrl,
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- metaSig가 actors·commodoreList의 정체성 필드 변화만 추적한다.
    }, [metaSig]);

    // 2. 보관된 완료 목표(`/finished`) 인덱스 — finishedKey·정체성 메타 변경 시에만 재계산
    const finishedIndex = useMemo<{
      readonly loading: boolean;
      readonly compiled: CompiledTrophyCollection;
      readonly byCommodoreId: Readonly<Record<string, WorldTrophyVillageRollup>>;
    }>(() => {
      const finishedById = new Map<string, Objective>();
      let anyFinishedLoading = false;
      for (const row of commodoreList) {
        if (!row.commodoreId) continue;
        if (finishedObjectivesLoading(row.commodoreId, homeOf(row.commodoreId))) anyFinishedLoading = true;
        for (const obj of finishedObjectives(row.commodoreId, homeOf(row.commodoreId))) {
          if (!obj.removed) finishedById.set(obj.id, obj);
        }
      }
      const compiled = compileTrophyObjectives(finishedById.values(), stableMeta);
      return {
        loading: anyFinishedLoading,
        compiled,
        byCommodoreId: toRollupRecord(compiled.rollupMap),
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- finishedKey가 finishedObjectives 저장소 리비전과 로딩 상태를 반영한다.
    }, [finishedKey, stableMeta]);

    // 3. 살아 있는 목표의 전과 기여만 분리 집계해, 라이브 스트리밍·진행 틱 중 전과관 참조를 유지한다.
    const liveCandidates = useMemo(() => {
      const out: Objective[] = [];
      for (const obj of liveObjectives) {
        if (!obj.removed && !finishedIndex.compiled.ids.has(obj.id)) {
          out.push(obj);
        }
      }
      return out;
    }, [liveObjectives, finishedIndex]);

    const liveTrophySig = useMemo(() => buildLiveTrophySignature(liveCandidates), [liveCandidates]);

    const trophyBundle = useMemo<{
      readonly trophyHall: WorldTrophyHallData;
      readonly deliverableStatsByObjectiveId: ReadonlyMap<string, DeliverableStats>;
    }>(() => {
      const base = finishedIndex.compiled;
      if (liveTrophySig.length === 0) {
        return {
          trophyHall: {
            loading: finishedIndex.loading,
            objectives: base.objectives,
            prs: base.prs,
            evidences: base.evidences,
            artifacts: base.artifacts,
            openFollowups: base.openFollowups,
            followupBatchGroups: base.followupBatchGroups,
            byCommodoreId: finishedIndex.byCommodoreId,
            totalCompletedCount: base.objectives.length,
            totalPrCount: base.prs.length,
            totalMergedPrCount: base.mergedPrCount,
            totalEvidenceCount: base.evidences.length,
            totalOpenFollowupCount: base.openFollowups.length,
          },
          deliverableStatsByObjectiveId: base.deliverableStats,
        };
      }

      const liveCompiled = compileTrophyObjectives(liveCandidates, stableMeta);
      const objectives = liveCompiled.objectives.length === 0
        ? base.objectives
        : [...liveCompiled.objectives, ...base.objectives].sort(
            (a, b) => (b.doneAt ?? b.activityAt) - (a.doneAt ?? a.activityAt),
          );
      const prs = liveCompiled.prs.length === 0
        ? base.prs
        : [...liveCompiled.prs, ...base.prs].sort((a, b) => b.addedAt - a.addedAt);
      const evidences = liveCompiled.evidences.length === 0
        ? base.evidences
        : [...liveCompiled.evidences, ...base.evidences].sort((a, b) => b.capturedAt - a.capturedAt);
      const artifacts = liveCompiled.artifacts.length === 0
        ? base.artifacts
        : [...liveCompiled.artifacts, ...base.artifacts].sort((a, b) => b.addedAt - a.addedAt);
      const openFollowupItems = liveCompiled.openFollowups.length === 0
        ? base.openFollowups
        : [...liveCompiled.openFollowups, ...base.openFollowups].sort((a, b) => b.updatedAt - a.updatedAt);
      const followupBatchGroups = liveCompiled.followupBatchGroups.length === 0
        ? base.followupBatchGroups
        : [...liveCompiled.followupBatchGroups, ...base.followupBatchGroups].sort((a, b) => b.latestAt - a.latestAt);

      let byCommodoreId: Readonly<Record<string, WorldTrophyVillageRollup>> = finishedIndex.byCommodoreId;
      if (liveCompiled.rollupMap.size > 0) {
        const mergedRollup = new Map<string, MutableRollupCounts>();
        for (const [cid, c] of base.rollupMap) mergedRollup.set(cid, { ...c });
        for (const [cid, c] of liveCompiled.rollupMap) {
          const existing = mergedRollup.get(cid);
          if (existing) {
            existing.completedCount += c.completedCount;
            existing.prCount += c.prCount;
            existing.mergedPrCount += c.mergedPrCount;
            existing.openPrCount += c.openPrCount;
            existing.evidenceCount += c.evidenceCount;
            existing.openFollowupCount += c.openFollowupCount;
          } else {
            mergedRollup.set(cid, { ...c });
          }
        }
        byCommodoreId = toRollupRecord(mergedRollup);
      }

      let deliverableStatsByObjectiveId: ReadonlyMap<string, DeliverableStats> = base.deliverableStats;
      if (liveCompiled.deliverableStats.size > 0) {
        const mergedStats = new Map<string, DeliverableStats>(base.deliverableStats);
        for (const [oid, stats] of liveCompiled.deliverableStats) mergedStats.set(oid, stats);
        deliverableStatsByObjectiveId = mergedStats;
      }

      return {
        trophyHall: {
          loading: finishedIndex.loading,
          objectives,
          prs,
          evidences,
          artifacts,
          openFollowups: openFollowupItems,
          followupBatchGroups,
          byCommodoreId,
          totalCompletedCount: objectives.length,
          totalPrCount: prs.length,
          totalMergedPrCount: base.mergedPrCount + liveCompiled.mergedPrCount,
          totalEvidenceCount: evidences.length,
          totalOpenFollowupCount: openFollowupItems.length,
        },
        deliverableStatsByObjectiveId,
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- liveTrophySig가 liveCandidates의 전과 관련 필드 변경만 추적한다.
    }, [finishedIndex, liveTrophySig, stableMeta]);

    // 4. 사령관 열린 질문 메모
    const asks = useMemo<readonly WorldQuestAskSummary[]>(() => {
      const list: WorldQuestAskSummary[] = [];
      for (const actor of stableMeta.commodoreActorById.values()) {
        if (!actor.commodoreId) continue;
        for (const ask of actor.offlineMachine ? [] : openAsks(actor.commodoreId, homeOf(actor.commodoreId))) {
          list.push({
            id: `${actor.commodoreId}:${ask.id}`,
            askId: ask.id,
            commodoreId: actor.commodoreId,
            commodoreActorId: actor.id,
            commodoreName: actor.name,
            commodoreTone: actor.tone,
            reason: ask.reason,
            firstQuestion: ask.questions[0]?.text ?? "",
            questionCount: ask.questions.length,
            at: ask.at,
            objectiveId: ask.objectiveId,
          });
        }
      }
      list.sort((a, b) => b.at - a.at);
      return list;
      // eslint-disable-next-line react-hooks/exhaustive-deps -- asksKey가 openAsks 저장소 변경을 반영한다.
    }, [stableMeta, asksKey]);

    // 5. 승인 + 브라우저 인계 통합 대기 목록 메모 (콘솔 ApprovalList·ApprovalSidebarEntry와 동일 큐·정렬)
    const pendingApprovals = useMemo<readonly WorldQuestApprovalSummary[]>(() => {
      const objectiveRecords = readFleetObjectiveRecords();
      const rawApprovals = readFleetApprovals();

      const handoffSummaries: WorldQuestApprovalSummary[] = browserHandoffs.map((handoff) => {
        const matchedActor = handoff.commodoreId
          ? stableMeta.commodoreActorById.get(handoff.commodoreId)
          : undefined;
        return {
          id: `browser:${handoff.spaceId}`,
          type: "browser.handoff",
          createdAt: handoff.requestedAt ?? 0,
          ...(handoff.expiresAt !== undefined ? { expiresAt: handoff.expiresAt } : {}),
          actorId: matchedActor?.id ?? null,
          commodoreId: handoff.commodoreId,
          subjectName: handoff.actor || handoff.spaceLabel || handoff.tabTitle || null,
          browserSpaceId: handoff.spaceId,
          browserTabId: handoff.tabId ?? null,
          browserTabTitle: handoff.tabTitle ?? null,
          browserReason: handoff.reason,
        };
      });

      const approvalSummaries: WorldQuestApprovalSummary[] = rawApprovals.map((item) => {
        if (item.type === "computer.use") {
          const objectiveId = typeof item.payload.objectiveId === "string" ? item.payload.objectiveId : null;
          const tools = Array.isArray(item.payload.tools)
            ? item.payload.tools.filter((v): v is string => typeof v === "string" && v.length > 0)
            : [];
          const requestedByIds = Array.isArray(item.payload.requestedBy)
            ? item.payload.requestedBy.filter((v): v is string => typeof v === "string" && v.length > 0)
            : [];
          const record = objectiveId ? objectiveRecords.find((r) => r.id === objectiveId) : undefined;
          const commodoreId = record?.commodoreId ?? null;
          const matchedActor =
            (objectiveId ? actors.find((a) => a.objectiveId === objectiveId || a.rootObjectiveId === objectiveId) : undefined)
            ?? (commodoreId ? stableMeta.commodoreActorById.get(commodoreId) : undefined);
          const requestedBy = requestedByIds.map((rid) => {
            const found = actors.find((a) => a.objectiveId === rid || a.rootObjectiveId === rid);
            if (found) return found.name;
            const rec = objectiveRecords.find((r) => r.id === rid);
            return rec?.title || rid.slice(0, 8);
          });
          return {
            id: item.id,
            type: item.type,
            createdAt: item.createdAt,
            ...(item.expiresAt !== undefined ? { expiresAt: item.expiresAt } : {}),
            actorId: matchedActor?.id ?? null,
            commodoreId,
            objectiveId,
            subjectName: record?.title ?? matchedActor?.name ?? null,
            tools,
            requestedBy,
          };
        }
        if (item.type === "commodore.description") {
          const proposerId = typeof item.payload.proposerId === "string" ? item.payload.proposerId : null;
          const targetId = typeof item.payload.targetId === "string" ? item.payload.targetId : null;
          const proposedText = typeof item.payload.text === "string" ? item.payload.text : null;
          const currentText = targetId ? (readCommodore(targetId, homeOf(targetId)).view?.state.description.text ?? null) : null;
          const proposerName = proposerId ? resolveCommodoreMetaName(stableMeta, proposerId) : null;
          const targetName = targetId ? resolveCommodoreMetaName(stableMeta, targetId) : null;
          const matchedActor =
            (targetId ? stableMeta.commodoreActorById.get(targetId) : undefined)
            ?? (proposerId ? stableMeta.commodoreActorById.get(proposerId) : undefined);
          return {
            id: item.id,
            type: item.type,
            createdAt: item.createdAt,
            ...(item.expiresAt !== undefined ? { expiresAt: item.expiresAt } : {}),
            actorId: matchedActor?.id ?? null,
            commodoreId: targetId ?? proposerId ?? null,
            subjectName: targetName ?? proposerName ?? null,
            proposerId,
            proposerName,
            targetId,
            targetName,
            currentText,
            proposedText,
            replaced: item.payload.replaced === true,
          };
        }
        return {
          id: item.id,
          type: item.type,
          createdAt: item.createdAt,
          ...(item.expiresAt !== undefined ? { expiresAt: item.expiresAt } : {}),
        };
      });

      const isUrgent = (entry: WorldQuestApprovalSummary) =>
        entry.type === "browser.handoff"
        || (entry.type === "computer.use" && entry.expiresAt !== undefined);
      const urgent = [...handoffSummaries, ...approvalSummaries.filter(isUrgent)].sort((a, b) => {
        const expA = a.expiresAt ?? Number.POSITIVE_INFINITY;
        const expB = b.expiresAt ?? Number.POSITIVE_INFINITY;
        if (expA !== expB) return expA - expB;
        if (a.type !== b.type) return a.type === "browser.handoff" ? -1 : 1;
        return a.createdAt - b.createdAt;
      });
      const waiting = approvalSummaries
        .filter((entry) => !isUrgent(entry))
        .sort((a, b) => a.createdAt - b.createdAt);
      return [...urgent, ...waiting];
      // eslint-disable-next-line react-hooks/exhaustive-deps -- approvalVer·approvalDescKey·browserHandoffs가 승인·인계 저장소 변화를 반영한다.
    }, [actors, stableMeta, approvalVer, approvalDescKey, browserHandoffs]);

    // 6. 진행·검토·대기·최근 완료(상한 30건) 작전 버킷 메모
    const missionBuckets = useMemo(() => {
      const reviewMissions: WorldQuestMissionSummary[] = [];
      const activeMissions: WorldQuestMissionSummary[] = [];
      const dormantMissions: WorldQuestMissionSummary[] = [];
      const completedMissions: WorldQuestMissionSummary[] = [];
      const fallbackCommodoreLabel = getWorldT(activeLocale())("theWorld.role.commodore");
      const { deliverableStatsByObjectiveId, trophyHall } = trophyBundle;

      const resolveObjectiveId = (cluster: (typeof clusters)[number]): string | null => {
        const raw = cluster.root
          ?? cluster.avatarObjectiveId
          ?? (cluster.row?.fold && cluster.row.fold.length > 0 ? cluster.row.fold[0] : undefined)
          ?? (cluster.id.startsWith("objectives:") || cluster.id.startsWith("objective:") ? cluster.id : undefined);
        if (!raw) return null;
        if (raw.startsWith("objectives:")) return raw.slice("objectives:".length);
        return raw.startsWith("objective:") ? raw.slice("objective:".length) : raw;
      };

      const seenCompletedObjectiveIds = new Set<string>();
      for (const cluster of clusters) {
        if (cluster.row?.commodore) continue;
        const ownerActor = cluster.commodoreId ? stableMeta.commodoreActorById.get(cluster.commodoreId) : undefined;
        const isDone = cluster.row?.glyph === "done";
        const personWaiting = !isDone && (
          cluster.row?.glyph === "review"
          || cluster.row?.personTurnAt !== undefined
          || cluster.members.some((m) => !m.pending && (m.awaitingInput === true || m.progress === "awaiting"))
        );
        const isDormant = !isDone && !personWaiting && cluster.row?.glyph === "fresh";
        const progressTotal = cluster.row?.progress?.total ?? cluster.members.length;
        const progressDone = cluster.row?.progress?.done ?? cluster.members.filter((m) => m.progress === "done").length;
        const objectiveId = resolveObjectiveId(cluster);
        const dStats = objectiveId ? deliverableStatsByObjectiveId.get(objectiveId) : undefined;

        const summary: WorldQuestMissionSummary = {
          id: cluster.id,
          objectiveId,
          executionMode: cluster.executionMode,
          title: cluster.title,
          commodoreId: cluster.commodoreId ?? null,
          commodoreActorId: ownerActor?.id ?? null,
          commodoreName: ownerActor?.name ?? fallbackCommodoreLabel,
          commodoreTone: ownerActor?.tone ?? "moss",
          ...(dStats ? {
            theaterId: dStats.theaterId,
            theaterLabel: dStats.theaterLabel,
            prCount: dStats.prCount,
            mergedPrCount: dStats.mergedPrCount,
            openPrCount: dStats.openPrCount,
            evidenceCount: dStats.evidenceCount,
            openFollowupCount: dStats.openFollowupCount,
          } : {}),
          status: isDone ? "completed" : personWaiting ? "review" : isDormant ? "dormant" : "active",
          progressDone,
          progressTotal,
          personWaiting,
          activityAt: cluster.row?.activityAt ?? cluster.row?.createdAt ?? 0,
          doneAt: isDone ? (cluster.row?.doneAt ?? cluster.row?.activityAt ?? null) : null,
        };

        if (isDone) {
          if (objectiveId) seenCompletedObjectiveIds.add(objectiveId);
          completedMissions.push(summary);
        } else if (personWaiting) reviewMissions.push(summary);
        else if (isDormant) dormantMissions.push(summary);
        else activeMissions.push(summary);
      }

      // 보관된 완료 목표(`/finished`)는 이미 최신순 정렬되어 있으므로 상위 30건까지만 병합한다.
      let addedFinished = 0;
      for (const item of trophyHall.objectives) {
        if (!item.done || seenCompletedObjectiveIds.has(item.objectiveId)) continue;
        seenCompletedObjectiveIds.add(item.objectiveId);
        const dStats = deliverableStatsByObjectiveId.get(item.objectiveId);
        completedMissions.push({
          id: `objective:${item.objectiveId}`,
          objectiveId: item.objectiveId,
          executionMode: item.executionMode,
          title: item.title,
          commodoreId: item.commodoreId,
          commodoreActorId: item.commodoreActorId,
          commodoreName: item.commodoreName,
          commodoreTone: item.commodoreTone,
          theaterId: item.theaterId,
          theaterLabel: item.theaterLabel,
          status: "completed",
          progressDone: item.progressDone,
          progressTotal: item.progressTotal,
          personWaiting: false,
          activityAt: item.activityAt,
          doneAt: item.doneAt,
          prCount: dStats?.prCount ?? item.prs.length,
          mergedPrCount: dStats?.mergedPrCount ?? 0,
          openPrCount: dStats?.openPrCount ?? 0,
          evidenceCount: dStats?.evidenceCount ?? item.evidences.length,
          openFollowupCount: dStats?.openFollowupCount ?? item.openFollowups.length,
        });
        addedFinished += 1;
        if (addedFinished >= 30) break;
      }

      reviewMissions.sort((a, b) => b.activityAt - a.activityAt);
      activeMissions.sort((a, b) => b.activityAt - a.activityAt);
      dormantMissions.sort((a, b) => b.activityAt - a.activityAt);
      completedMissions.sort((a, b) => (b.doneAt ?? b.activityAt) - (a.doneAt ?? a.activityAt));

      const cappedCompleted = completedMissions.length > 30 ? completedMissions.slice(0, 30) : completedMissions;
      return {
        reviewMissions,
        activeMissions,
        dormantMissions,
        completedMissions: cappedCompleted,
      };
    }, [clusters, stableMeta, trophyBundle]);

    return useMemo<WorldQuestBoardData>(
      () => ({
        asks,
        pendingApprovalsCount: pendingApprovals.length,
        pendingApprovals,
        reviewMissions: missionBuckets.reviewMissions,
        activeMissions: missionBuckets.activeMissions,
        dormantMissions: missionBuckets.dormantMissions,
        completedMissions: missionBuckets.completedMissions,
        totalUrgentCount: asks.length + pendingApprovals.length + missionBuckets.reviewMissions.length,
        trophyHall: trophyBundle.trophyHall,
      }),
      [asks, pendingApprovals, missionBuckets, trophyBundle.trophyHall],
    );
  };
}
