import type { ConsoleLocale, LocalizedText } from "@fleet-console/i18n";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useOptionalActiveServerStore } from "../runtime/screen-context.js";
import { subscribeServerRouteSwitch } from "../runtime/server-route.js";
import { createServerBucket, getActiveServer, requestServer } from "../runtime/server-bucket.js";
import type { ServerStore } from "../runtime/server-store.js";

import { CommodoreAskCard } from "../../../../features/commodore/client/commodore-ask.js";
import { actionWord, errorWord, failureWord, reasonWord } from "../../../../features/commodore/client/commodore-chat.js";
import { CommodoreChatPane } from "../../../../features/commodore/client/commodore-chat-pane.js";
import { CommodoreComposerSettings } from "../../../../features/commodore/client/commodore-composer-settings.js";
import { openCommodoreConversation } from "../../../../features/commodore/client/commodore-conversation.js";
import type { AgentConversationProps } from "../../../../features/execution/shared/chat-renderer.js";
import { readCommodoreList, setZoneCommodore, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { requestCommodoreCreate } from "../../../../features/commodore/client/commodore-create-modal.js";
import {
  CommodoreDescription,
  CommodoreSettings,
  fillCommodoreComposerDraft,
  hasCommodoreComposerDraft,
  subscribeCommodoreComposerDraft,
} from "../../../../features/commodore/client/commodore-inbox-section.js";
import { setCommodoreMapMode } from "../../../../features/commodore/client/commodore-map/map-mode.js";
import { MEMORY_BRANCH_LABEL, useCommodoreMemoryTree } from "../../../../features/commodore/client/commodore-memory.js";
import { CommodoreRoutines } from "../../../../features/commodore/client/commodore-routines.js";
import {
  commodoreLanguage,
  commodoreRevision,
  consolidateCommodoreMemory,
  loadCommodore,
  loadCommodoreMemory,
  loadTranscript,
  openAsks,
  readCommodore,
  removeCommodoreRoutine,
  renameCommodore,
  retryCommodore,
  skipCommodoreFailed,
  stopCommodore,
  subscribeCommodore,
  toggleCommodoreRoutine,
  transcriptNeeded,
  useAllCommodoreMemories,
  useCommodore,
} from "../../../../features/commodore/client/commodore-state.js";
import { getT as getCommodoreT } from "../../../../features/commodore/client/i18n/index.js";
import type { CommodoreLiveEvent, CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import {
  formatCommodoreStatusLabel,
  formatCommodoreStepLabel,
  resolveCommodoreStatus,
  type ResolvedCommodoreStatus,
} from "../../../../features/the-world/shared/commodore-status-projection.js";
import { useCommodoreOpenUIPort } from "../../../../features/commodore/client/openui-ports.js";
import { OpenUIPluginBoundary } from "../../../../features/execution/client/agent/openui-boundary.js";
import { StreamedMarkdown } from "../../../../features/execution/client/agent/streamed-markdown.js";
import type { OpenUIOpenPort } from "@fleet-console/markdown/openui";
import { exitTheWorld } from "../../../../features/the-world/client/world-store.js";
import { stopAgentChatTurn } from "../../../../features/execution/client/agent/api.js";
import { getAgentState, getSessionStep, getSessionStepDetail, subscribe as subscribeAgent, subscribeAllSessionSteps } from "../../../../features/execution/client/agent/store.js";
import { DecisionCard } from "../../../../features/execution/client/agent/chat/group/group-cards.js";
import { GroupComposer } from "../../../../features/execution/client/agent/chat/group/group-composer.js";
import { GroupConversation } from "../../../../features/execution/client/agent/chat/group/group-conversation.js";
import { useLocalizedSnapshot } from "../../../../features/execution/client/agent/chat/group/speaker-mark.js";
import { demandGroupTimeline, useGroupClusters, useGroupTimeline, useGroupTimelines } from "../../../../features/execution/client/agent/chat/group-timeline-store.js";
import { ApprovalDiff, LifeRing } from "../../../../features/execution/client/approval/cards.js";
import { answerApproval, approvalItems, approvalTick, openApprovalList, subscribeApprovals } from "../../../../features/execution/client/approval/store.js";
import { getState as getConsoleState } from "./store.js";
import type { ConversationSpeaker, GroupTimelineEntry } from "../../../../features/execution/shared/conversation/types.js";
import { followupsJudgeable, livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { missionTitle, type Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { bandReason, objectiveBoardActions } from "../../../../features/objectives/client/board-actions.js";
import { resultFileUrl } from "../../../../features/objectives/client/file-urls.js";
import { discardedFollowups, isFollowupSelectable, newBatchId, openFollowups, steeredEdits } from "../../../../features/objectives/client/followups.js";
import { FollowupCandidateList, FollowupDiscardedTrace } from "../../../../features/objectives/client/followups-view.js";
import { getT as getObjectivesT } from "../../../../features/objectives/client/i18n/index.js";
import { LinkText } from "../../../../features/objectives/client/link-text.js";
import { CommanderRowPanel } from "../../../../features/objectives/client/objectives-panel.js";
import {
  applyObjectiveResponse,
  ensureFinishedObjectives,
  extendObjective,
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
  returnPersonHold,
  subscribeFinishedObjectivesStore,
  subscribeObjective,
  subscribeObjectiveOrFinished,
} from "../../../../features/objectives/client/objectives-state.js";
import { openObjectiveConversation } from "../../../../features/objectives/client/fresh-conversation.js";
import { EvidenceTextContent, safeExternalResultUrl } from "../../../../features/objectives/client/result-content.js";
import type { WorldObjectiveLiveSummary } from "../../../../features/the-world/client/deps.js";
import type { ObjectiveClusterSource } from "../../../../features/objectives/shared/objective-clusters.js";
import {
  THE_WORLD_METRICS_PATH,
  type WorldMetricsResponse,
  type WorldTheaterMetrics,
} from "@fleet-console/protocol/features/the-world/shared/world-metrics-contract";
import type {
  WorldActorConversationState,
  WorldActorPanelMode,
  WorldActorSpec,
  WorldApprovalDecision,
  WorldChatFeedEntry,
  WorldCommandBoardSummary,
  WorldCommodoreMemoryState,
  WorldDeliverableArtifactItem,
  WorldDeliverableEvidenceItem,
  WorldDeliverablePrItem,
  WorldDistrictSpec,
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
  WorldTrophyHallData,
  WorldTrophyObjectiveItem,
  WorldTrophyVillageRollup,
} from "../../../../features/the-world/shared/world-types.js";
import { getWorldT, type TheWorldMessageKey } from "../../../../features/the-world/client/i18n/index.js";
import { WorldIcon } from "../../../../features/the-world/client/surfaces/world-icons.js";
import {
  openTaskforce,
  requestTaskforceCreate,
  requestTaskforceDelete,
  TaskforceBody,
  TaskforceDetails,
} from "../../../../features/commodore/client/taskforce/taskforce.js";
import {
  loadTaskforce,
  useTaskforce,
  useTaskforces,
  wasTaskforceRemoved,
} from "../../../../features/commodore/client/taskforce/state.js";
import { useCommandBoardCounts } from "../../../../features/workspace/client/command-board/command-board-data.js";
import { closeCommandBoard, openCommandBoard } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { useCommanderRows } from "../../../../features/workspace/client/commander-tab/commander-rows.js";
import { TasksCommanderList } from "../../../../features/workspace/client/commander-tab/commander-tasks-list.js";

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

export function ensureCommodoreTranscript(commodoreId: string): void {
  if (!commodoreId) return;
  if (readCommodore(commodoreId).view === null) {
    void loadCommodore(commodoreId);
  }
  if (transcriptNeeded(commodoreId)) {
    void loadTranscript(commodoreId);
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

export function readTheaterMetrics(targetStore?: ServerStore | null): Readonly<Record<string, WorldTheaterMetrics>> {
  return getWorldMetricsBucket(targetStore).map;
}

export function isTheaterMetricsLoading(targetStore?: ServerStore | null): boolean {
  return getWorldMetricsBucket(targetStore).loading;
}

export function subscribeTheaterMetrics(listener: () => void): () => void {
  theaterMetricsListeners.add(listener);
  const offSwitch = subscribeServerRouteSwitch(listener);
  return () => {
    theaterMetricsListeners.delete(listener);
    offSwitch();
  };
}

export function ensureTheaterMetrics(options?: { readonly refresh?: boolean }): Promise<void> {
  const originStore = worldMetricsBuckets.activeServer();
  const bucket = getWorldMetricsBucket(originStore);
  const refresh = options?.refresh === true;
  if (!refresh && bucket.fetchedAt > 0 && Date.now() - bucket.fetchedAt < CLIENT_METRICS_TTL_MS) {
    return Promise.resolve();
  }
  if (bucket.inFlight) return bucket.inFlight;

  bucket.loading = true;
  if (originStore === worldMetricsBuckets.activeServer()) emitTheaterMetrics();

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
      if (originStore === worldMetricsBuckets.activeServer()) emitTheaterMetrics();
    }
  };
  bucket.inFlight = run();
  return bucket.inFlight;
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

export function useWorldChatFeed(actors: readonly WorldActorSpec[]): readonly WorldChatFeedEntry[] {
  const activeServerKey = useOptionalActiveServerStore()?.id ?? "__standalone__";
  const commodoreRev = useSyncExternalStore(subscribeCommodore, commodoreRevision, commodoreRevision);
  const locale = activeLocale();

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
  const lastFeedRef = useRef<{
    readonly actors: readonly WorldActorSpec[];
    readonly locale: ConsoleLocale;
    readonly groupTimelines: typeof groupTimelines;
    readonly signatures: readonly (readonly [string, readonly CommodoreTranscriptEntry[], readonly CommodoreLiveEvent[]])[];
    readonly result: readonly WorldChatFeedEntry[];
  } | null>(null);
  if (prevServerKeyRef.current !== activeServerKey) {
    prevServerKeyRef.current = activeServerKey;
    commodoreCacheRef.current.clear();
    groupCacheRef.current.clear();
    lastFeedRef.current = null;
  }

  return useMemo(() => {
    // 1. 사령관별 (entries, live) 참조 시그니처 수집 — 변경이 전혀 없으면 이전 피드 참조를 그대로 재사용한다.
    const nextSignatures: Array<readonly [string, readonly CommodoreTranscriptEntry[], readonly CommodoreLiveEvent[]]> = [];
    for (const actor of actors) {
      if (actor.role !== "commodore" || !actor.commodoreId) continue;
      const snap = readCommodore(actor.commodoreId);
      nextSignatures.push([actor.commodoreId, snap.entries, snap.live]);
    }

    const prevFeed = lastFeedRef.current;
    if (
      prevFeed
      && prevFeed.actors === actors
      && prevFeed.locale === locale
      && prevFeed.groupTimelines === groupTimelines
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
      const snap = readCommodore(actor.commodoreId);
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

    combined.sort((a, b) => a.at - b.at);
    const result = combined.length > MAX_GLOBAL_FEED ? combined.slice(-MAX_GLOBAL_FEED) : combined;
    lastFeedRef.current = {
      actors,
      locale,
      groupTimelines,
      signatures: nextSignatures,
      result,
    };
    return result;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- commodoreRev가 readCommodore() 스냅샷 변화를 알린다.
  }, [actors, commodoreRev, groupTimelines, locale]);
}

type OriginBoundaryProps = { readonly id: string; readonly language: ConsoleLocale; readonly children: ReactNode };

function WorldLinkBoundary({ port, language, children }: Omit<OriginBoundaryProps, "id"> & { readonly port?: OpenUIOpenPort | undefined }) {
  const navigation = useMemo<OpenUIOpenPort | undefined>(() => port && ({
    ...port,
    open: (target, at) => {
      if (!port.accepts(target)) return;
      port.open(target, at);
      exitTheWorld({ reducedMotion: true });
    },
  }), [port]);
  return <OpenUIPluginBoundary port={navigation} language={language}>{children}</OpenUIPluginBoundary>;
}

function CommodoreFeedBoundary({ id, ...props }: OriginBoundaryProps) {
  const port = useCommodoreOpenUIPort(id, undefined, openCommodoreConversation);
  return <WorldLinkBoundary {...props} port={port} />;
}

function ObjectiveFeedBoundary({ id, ...props }: OriginBoundaryProps) {
  const clusters = useGroupClusters();
  const port = clusters.find((cluster) => cluster.conversation?.objectiveId === id)?.conversation?.openUIOpen;
  return <WorldLinkBoundary {...props} port={port} />;
}

/** 혼합 피드는 원장처럼 읽기 전용이다. 열기 포트는 현재 선택이 아니라 원본 대화에서 얻는다. */
export function renderChatMarkdown(entry: WorldChatFeedEntry, language: ConsoleLocale): ReactNode {
  const origin = entry.openUIOrigin;
  const body = <StreamedMarkdown text={entry.text} streaming={!!entry.streaming} preserveStreamingDom language={language}
    className="markdown-body the-world-chat-md" siteLinks={entry.kind !== "player"} openui={!!origin} />;
  if (!origin || !/openui/i.test(entry.text)) return body;
  const Boundary = origin.kind === "commodore" ? CommodoreFeedBoundary : ObjectiveFeedBoundary;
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

function WorldCommodoreAsksView({ commodoreId }: { readonly commodoreId: string }) {
  const locale = activeLocale();
  const t = getCommodoreT(locale);
  const { view } = useCommodore(commodoreId);
  const asks = useMemo(() => (view?.state.asks ?? []).filter((ask) => !ask.settled), [view?.state.asks]);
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
        />
      ))}
    </div>
  );
}

function WorldCommodoreConversationHost({
  commodoreId,
  onOpenObjective,
  onClose,
}: {
  readonly commodoreId: string;
  readonly onOpenObjective: (objectiveId: string) => void;
  readonly onClose: () => void;
}) {
  const locale = activeLocale();
  const ct = getCommodoreT(locale);
  const { view } = useCommodore(commodoreId);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [ledgerOpen, setLedgerOpen] = useState(false);

  useEffect(() => {
    ensureCommodoreTranscript(commodoreId);
    setCommodoreMapMode(commodoreId, "chat");
    setSettingsOpen(false);
    setFailure(null);
    setLedgerOpen(false);
  }, [commodoreId]);

  const openUIOpen = useCommodoreOpenUIPort(commodoreId, onOpenObjective);
  const openBoardAction = useMemo<AgentConversationProps["openBoardAction"]>(() => ({
    label: ct("commodore.trail.open"),
    open: (entry) => {
      if (entry.objectiveId && !entry.objectiveId.startsWith("commodore:")) {
        onOpenObjective(entry.objectiveId);
      }
    },
  }), [ct, onOpenObjective]);

  const topSettings = view ? (
    <CommodoreComposerSettings
      t={ct}
      commodoreId={commodoreId}
      view={view}
      onFail={(error) => setFailure(errorWord(ct, error instanceof Error ? error.message : String(error)))}
      onClear={() => setFailure(null)}
      onOpenChange={setSettingsOpen}
    />
  ) : null;

  return (
    <div className="the-world-real-chat-host" data-role="commodore">
      <CommodoreChatPane
        commodoreId={commodoreId}
        language={locale}
        readOnly={false}
        onBack={onClose}
        openBoardAction={openBoardAction}
        openUIOpen={openUIOpen}
        composerTopEnd={topSettings}
        composerTopEntries
        ledgerOpen={ledgerOpen}
        onLedgerOpenChange={setLedgerOpen}
        failure={failure}
        onFailureChange={setFailure}
        dataSettingsOpen={settingsOpen}
      />
    </div>
  );
}

function stopObjectiveParticipant(speaker: ConversationSpeaker): Promise<void> {
  return speaker.objectiveId ? stopAgentChatTurn(speaker.objectiveId) : Promise.resolve();
}

function WorldObjectiveConversationHost({
  actor,
  rootObjectiveId,
  onOpenObjective,
}: {
  readonly actor: WorldActorSpec;
  readonly rootObjectiveId: string;
  readonly onOpenObjective: (objectiveId: string) => void;
}) {
  const locale = activeLocale();
  const rawSnapshot = useGroupTimeline(rootObjectiveId);
  const snapshot = useLocalizedSnapshot(rawSnapshot, locale);
  const clusters = useGroupClusters();
  const [answered, setAnswered] = useState<readonly string[]>([]);

  useEffect(() => {
    ensureObjectiveTimeline(rootObjectiveId);
    setAnswered([]);
  }, [rootObjectiveId]);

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

  const sendOpenUI = useCallback((text: string, speaker: ConversationSpeaker) => {
    void actions?.send({ kind: speaker.kind === "commodore" ? "commodore" : "commander" }, text).catch(() => undefined);
  }, [actions]);

  const handleOpenBoardAction = useCallback((request: { readonly objectiveId: string }) => {
    if (request.objectiveId) onOpenObjective(request.objectiveId);
  }, [onOpenObjective]);

  const cards = decision ? (
    <DecisionCard
      decision={decision}
      actions={actions}
      asker={commander}
      language={locale}
      onAnswered={(id) => setAnswered((current) => (current.includes(id) ? current : [...current, id]))}
    />
  ) : null;

  return (
    <div className="the-world-real-chat-host" data-role={actor.role}>
      <GroupConversation
        snapshot={snapshot}
        language={locale}
        fold
        cards={cards}
        onOpenCommodoreRecord={handleOpenBoardAction}
        {...(actions ? { onOpenUISend: sendOpenUI } : {})}
        composer={(
          <GroupComposer
            key={rootObjectiveId}
            rootObjectiveId={rootObjectiveId}
            snapshot={snapshot}
            actions={actions}
            language={locale}
            cliFailure={snapshot.cliFailure ?? null}
            onStopOne={stopObjectiveParticipant}
          />
        )}
      />
    </div>
  );
}

export function renderActorConversation(props: {
  readonly actor: WorldActorSpec;
  readonly onOpenObjective: (objectiveId: string) => void;
  readonly onClose: () => void;
}): ReactNode {
  if (props.actor.role === "commodore" && props.actor.commodoreId) {
    return (
      <WorldCommodoreConversationHost
        key={props.actor.commodoreId}
        commodoreId={props.actor.commodoreId}
        onOpenObjective={props.onOpenObjective}
        onClose={props.onClose}
      />
    );
  }
  const rootObjectiveId = props.actor.rootObjectiveId ?? props.actor.objectiveId ?? null;
  if (rootObjectiveId) {
    return (
      <WorldObjectiveConversationHost
        key={rootObjectiveId}
        actor={props.actor}
        rootObjectiveId={rootObjectiveId}
        onOpenObjective={props.onOpenObjective}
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

function WorldCommodoreMemorySection({ commodoreId }: { readonly commodoreId: string }) {
  const locale = activeLocale();
  const t = getCommodoreT(locale);
  const wt = getWorldT(locale);
  const [query, setQuery] = useState("");
  const { memory, branches } = useCommodoreMemoryTree(commodoreId, query);

  useEffect(() => {
    void loadCommodoreMemory(commodoreId);
  }, [commodoreId]);

  return (
    <section
      className="the-world-panel-card"
      data-empty={branches.length === 0 ? "true" : "false"}
    >
      <div className="the-world-panel-card-head">
        <h4 className="the-world-panel-title-row">
          <WorldIcon name="memory" size={15} tone="plum" />
          <span>{wt("theWorld.bridge.memoryHeading", { count: memory.entries.length })}</span>
        </h4>
        {memory.entries.length > 0 ? (
          <input
            type="search"
            className="the-world-input the-world-panel-search"
            value={query}
            placeholder={wt("theWorld.panel.memorySearchPlaceholder")}
            onChange={(e) => setQuery(e.target.value)}
          />
        ) : null}
      </div>
      {branches.length === 0 ? (
        <p className="the-world-panel-empty">
          {wt("theWorld.bridge.memoryEmpty")}
        </p>
      ) : (
        <div className="the-world-memory-list">
          {branches.map((group) => (
            <div key={group.branch} className="the-world-memory-branch">
              <div className="the-world-memory-branch-title">
                {t(MEMORY_BRANCH_LABEL[group.branch])} ({group.count})
              </div>
              {group.topics.map((topic) => (
                <div key={topic.topic} className="the-world-memory-topic">
                  {topic.entries.map((entry, idx) => (
                    <div key={`${entry.branch}:${entry.topic}:${entry.title}:${idx}`} className="the-world-memory-entry">
                      <strong>{entry.title}</strong>
                      <span>{entry.description}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function WorldCommodoreGoalsCard({
  commodoreId,
  heading,
  locale,
  onOpenObjective,
  onAssignInChat,
}: {
  readonly commodoreId: string;
  readonly heading: string;
  readonly locale: ConsoleLocale;
  readonly onOpenObjective: (objectiveId: string) => void;
  readonly onAssignInChat?: (() => void) | undefined;
}) {
  const wt = getWorldT(locale);
  const { sorted } = useCommanderRows(commodoreId, null);

  if (sorted.length === 0) {
    return (
      <section className="the-world-panel-card" data-empty="true">
        <div className="the-world-panel-card-head">
          <h4 className="the-world-panel-subtitle the-world-panel-title-row">
            <WorldIcon name="questMap" size={14} tone="moss" />
            <span>{heading}</span>
          </h4>
          {onAssignInChat ? (
            <button
              type="button"
              className="the-world-btn"
              onClick={onAssignInChat}
            >
              <WorldIcon name="chat" size={12} tone="amber" />
              <span>{wt("theWorld.bridge.assignInChat")}</span>
            </button>
          ) : null}
        </div>
        <p className="the-world-panel-empty">
          {wt("theWorld.bridge.goalsEmpty")}
        </p>
      </section>
    );
  }

  return (
    <section className="the-world-panel-card" data-empty="false">
      <TasksCommanderList
        commodoreId={commodoreId}
        selectedId={null}
        heading={heading}
        onSelect={({ objectiveId }) => {
          if (objectiveId) onOpenObjective(objectiveId);
        }}
      />
    </section>
  );
}

function WorldCommodorePanelBody({
  commodoreId,
  tab,
  resolvedStatus,
  onOpenObjective,
  onRequestRoutine,
  onOpenRoutineBoard,
  onJumpToDistrict,
  districts,
}: {
  readonly commodoreId: string;
  readonly tab: WorldActorPanelMode;
  readonly resolvedStatus?: ResolvedCommodoreStatus | undefined;
  readonly onOpenObjective: (objectiveId: string) => void;
  readonly onRequestRoutine?: (() => void) | undefined;
  readonly onOpenRoutineBoard?: ((commodoreId: string) => void) | undefined;
  readonly onJumpToDistrict?: ((theaterId: string) => void) | undefined;
  readonly districts?: readonly WorldDistrictSpec[] | undefined;
}) {
  const locale = activeLocale();
  const t = getCommodoreT(locale);
  const wt = getWorldT(locale);
  const { view } = useCommodore(commodoreId);
  const [failure, setFailure] = useState<string | null>(null);
  const [aliasDraft, setAliasDraft] = useState("");
  const [aliasBusy, setAliasBusy] = useState(false);

  useEffect(() => {
    ensureCommodoreTranscript(commodoreId);
  }, [commodoreId]);

  useEffect(() => {
    setAliasDraft(view?.state.alias ?? "");
  }, [view?.state.alias]);

  const onFail = useCallback((error: unknown) => {
    setFailure(failureWord(t, error instanceof Error ? error.message : String(error)));
  }, [t]);
  const onClear = useCallback(() => setFailure(null), []);

  if (!view) {
    return (
      <div className="the-world-panel-empty">
        {wt("theWorld.bridge.loading")}
      </div>
    );
  }

  const run = view.run;
  const routines = view.state.routines ?? [];
  const ctxPct = run.context && run.context.window > 0
    ? Math.min(100, Math.round((run.context.inputTokens / run.context.window) * 100))
    : null;

  return (
    <div className="the-world-console-host">
      {failure ? (
        <div className="the-world-dialogue-feedback is-error" role="alert">
          {failure}
        </div>
      ) : null}

      {tab === "goals" ? (
        <div className="the-world-panel-stack">
          <WorldCommodoreGoalsCard
            commodoreId={commodoreId}
            heading={t("commodore.tasks.goals")}
            locale={locale}
            onOpenObjective={onOpenObjective}
            onAssignInChat={onRequestRoutine}
          />
          <section
            className="the-world-panel-card"
            data-empty={routines.length === 0 ? "true" : "false"}
          >
            <div className="the-world-panel-card-head">
              <h4 className="the-world-panel-subtitle the-world-panel-title-row">
                <WorldIcon name="routine" size={14} tone="amber" />
                <span>{t("commodore.tasks.routines")}</span>
              </h4>
              {onOpenRoutineBoard ? (
                <button
                  type="button"
                  className="the-world-btn"
                  data-routine-board-link="drawer"
                  aria-label={wt("theWorld.bridge.openRoutineBoardAria")}
                  onClick={() => onOpenRoutineBoard(commodoreId)}
                >
                  <WorldIcon name="windmill" size={12} tone="amber" />
                  <span>{wt("theWorld.bridge.openRoutineBoard")}</span>
                </button>
              ) : routines.length === 0 && onRequestRoutine ? (
                <button
                  type="button"
                  className="the-world-btn"
                  onClick={onRequestRoutine}
                >
                  <WorldIcon name="chat" size={12} tone="amber" />
                  <span>{wt("theWorld.bridge.setupRoutineInChat")}</span>
                </button>
              ) : null}
            </div>
            <CommodoreRoutines commodoreId={commodoreId} language={locale} />
          </section>
        </div>
      ) : null}

      {tab === "info" ? (
        <div className="the-world-panel-stack">
          <section className="the-world-drawer-stats">
            <span className="the-world-drawer-stat">
              <span className="the-world-drawer-stat-label">{wt("theWorld.bridge.statPhase")}</span>
              <strong
                className="the-world-drawer-stat-value"
                data-testid="world-drawer-profile-status"
              >
                {formatCommodoreStatusLabel(
                  resolvedStatus ?? resolveCommodoreStatus({ run, openAsksCount: openAsks(commodoreId).length }),
                  locale,
                )}
              </strong>
            </span>
            <span className="the-world-drawer-stat">
              <span className="the-world-drawer-stat-label">{wt("theWorld.bridge.statSessions")}</span>
              <strong className="the-world-drawer-stat-value">{run.totals.session} · {run.totals.actions}</strong>
            </span>
            <span className="the-world-drawer-stat">
              <span className="the-world-drawer-stat-label">{wt("theWorld.bridge.statCost")}</span>
              <strong className="the-world-drawer-stat-value">${run.totals.costUsd.toFixed(3)}</strong>
            </span>
            {ctxPct !== null ? (
              <span className="the-world-drawer-stat">
                <span className="the-world-drawer-stat-label">{wt("theWorld.bridge.statContext")}</span>
                <strong className="the-world-drawer-stat-value">{ctxPct}%</strong>
              </span>
            ) : null}
          </section>

          <section
            className="the-world-panel-card"
            data-empty={view.state.description.text.trim().length === 0 ? "true" : "false"}
          >
            <CommodoreDescription
              key={commodoreId}
              t={t}
              commodoreId={commodoreId}
              description={view.state.description}
              onFail={onFail}
              onClear={onClear}
            />
          </section>

          <WorldCommodoreMemorySection commodoreId={commodoreId} />
        </div>
      ) : null}

      {tab === "settings" ? (
        <div className="the-world-panel-stack">
          <section className="the-world-panel-card">
            <div className="the-world-alias-row">
              <label className="the-world-stat-label" htmlFor={`world-alias-${commodoreId}`}>
                {wt("theWorld.bridge.aliasLabel")}
              </label>
              <div className="the-world-dialogue-composer">
                <input
                  id={`world-alias-${commodoreId}`}
                  type="text"
                  className="the-world-input"
                  value={aliasDraft}
                  data-world-draft-clean={aliasDraft.trim() === (view.state.alias ?? "") ? "true" : undefined}
                  placeholder={wt("theWorld.panel.aliasPlaceholder")}
                  onChange={(e) => setAliasDraft(e.target.value)}
                />
                <button
                  type="button"
                  className="the-world-primary-action"
                  disabled={aliasBusy || aliasDraft.trim() === (view.state.alias ?? "")}
                  onClick={() => {
                    setAliasBusy(true);
                    onClear();
                    void renameCommodore(commodoreId, aliasDraft.trim())
                      .catch(onFail)
                      .finally(() => setAliasBusy(false));
                  }}
                >
                  {wt("theWorld.bridge.saveBtn")}
                </button>
              </div>
            </div>
          </section>

          {districts && districts.length > 0 ? (
            <section className="the-world-panel-card">
              <div className="the-world-panel-card-head">
                <h4 className="the-world-panel-subtitle the-world-panel-title-row">
                  <WorldIcon name="mapOverview" size={14} tone="teal" />
                  <span>{wt("theWorld.bridge.districtsHeading", { count: districts.length })}</span>
                </h4>
                <span className="the-world-stat-label">
                  {wt("theWorld.bridge.clickToWarp")}
                </span>
              </div>
              <div className="the-world-drawer-districts">
                {districts.map((district) => (
                  <button
                    key={district.id}
                    type="button"
                    className="the-world-drawer-district-chip"
                    data-tone={district.tone}
                    aria-label={wt("theWorld.district.teleportAria", { name: district.label })}
                    onClick={() => onJumpToDistrict?.(district.theaterId)}
                  >
                    <span className="the-world-drawer-district-name">{district.label}</span>
                    <span className="the-world-drawer-district-tier">
                      {wt("theWorld.tier.badge", { tier: district.tier })}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          <section className="the-world-panel-card">
            <CommodoreSettings
              t={t}
              language={locale}
              theaterId={commodoreId}
              view={view}
              onFail={onFail}
              onClear={onClear}
            />
          </section>
        </div>
      ) : null}
    </div>
  );
}

export function renderCommodorePanel(props: {
  readonly commodoreId: string;
  readonly tab: WorldActorPanelMode;
  readonly resolvedStatus?: ResolvedCommodoreStatus | undefined;
  readonly onOpenObjective: (objectiveId: string) => void;
  readonly onRequestRoutine?: (() => void) | undefined;
  readonly onOpenRoutineBoard?: ((commodoreId: string) => void) | undefined;
  readonly onJumpToDistrict?: ((theaterId: string) => void) | undefined;
  readonly districts?: readonly WorldDistrictSpec[] | undefined;
}): ReactNode {
  return <WorldCommodorePanelBody {...props} />;
}

export function renderCommodoreAsks(commodoreId: string): ReactNode {
  return <WorldCommodoreAsksView commodoreId={commodoreId} />;
}

type LiveObjectiveStatusTone = "done" | "review" | "criteria" | "attention" | "running" | "fresh";

function normalizeActivity(activity: string | undefined): string {
  if (!activity) return "closed";
  return activity === "background" ? "running" : activity;
}

function resolveObjectiveLiveStatus(
  objective: Objective,
  summaryById: ReadonlyMap<string, { readonly activity?: string; readonly ownActivity?: string }>,
  wt: ReturnType<typeof getWorldT>,
): {
  readonly tone: LiveObjectiveStatusTone;
  readonly label: string;
  readonly working: boolean;
} {
  const commanderSummary = summaryById.get(objective.id);
  const commanderAct = normalizeActivity(commanderSummary ? (commanderSummary.ownActivity ?? commanderSummary.activity) : undefined);
  const commanderStep = getSessionWorkStep(objective.id);
  const memberActs = objective.members.map((member) => {
    const act = member.sessionName !== null ? normalizeActivity(summaryById.get(member.id)?.activity) : "closed";
    const step = member.sessionName !== null ? getSessionWorkStep(member.id) : { working: false, step: null, detail: null };
    return { act, working: act === "running" || step.working };
  });
  const working = !objective.done && (
    commanderAct === "running"
    || commanderStep.working
    || memberActs.some((entry) => entry.working)
  );
  const awaiting = !objective.done && (
    commanderAct === "awaiting"
    || memberActs.some((entry) => entry.act === "awaiting")
  );
  if (objective.done) {
    return { tone: "done", label: wt("theWorld.ops.statusDone"), working: false };
  }
  if (objective.awaitingReview || livePersonHold(objective, "review")) {
    return { tone: "review", label: wt("theWorld.ops.statusReview"), working };
  }
  if (objective.criteriaProposals.length > 0 || livePersonHold(objective, "criteria")) {
    return { tone: "criteria", label: wt("theWorld.ops.statusCriteria"), working };
  }
  if (objective.awaitingHandoff) {
    return { tone: "review", label: wt("theWorld.ops.statusHandoff"), working };
  }
  if (awaiting) {
    return { tone: "attention", label: wt("theWorld.ops.statusAttention"), working };
  }
  const hasLiveSession = Boolean(commanderSummary) || objective.commander.started || objective.hasSession === true || working;
  if (hasLiveSession) {
    return { tone: "running", label: wt("theWorld.ops.statusRunning"), working };
  }
  return { tone: "fresh", label: wt("theWorld.ops.statusFresh"), working: false };
}

export function useWorldObjectiveSnapshots(): Readonly<Record<string, WorldObjectiveLiveSummary>> {
  const objectives = useSyncExternalStore(
    subscribeObjectiveOrFinished,
    () => readAllObjectives(),
    () => readAllObjectives(),
  );
  const summaries = useSyncExternalStore(
    subscribeObjective,
    listedObjectiveSummaries,
    listedObjectiveSummaries,
  );
  return useMemo(() => {
    const byId = new Map(summaries.map((item) => [item.id, item]));
    const out: Record<string, WorldObjectiveLiveSummary> = {};
    for (const objective of objectives) {
      if (objective.removed) continue;
      const doneMissions = objective.missions.filter((m) => m.done).length;
      const totalMissions = objective.missions.length;
      const pendingCriteria = objective.criteriaProposals.length;
      const hasSession = objective.commander.started || objective.hasSession === true || byId.has(objective.id);
      const status: WorldObjectiveLiveSummary["status"] = objective.done
        ? "done"
        : objective.awaitingReview || livePersonHold(objective, "review")
          ? "review"
          : pendingCriteria > 0 || livePersonHold(objective, "criteria")
            ? "criteria"
            : hasSession
              ? "active"
              : "fresh";
      out[objective.id] = { status, doneMissions, totalMissions, pendingCriteria };
    }
    return out;
  }, [objectives, summaries]);
}

async function postObjectiveAction(
  objectiveId: string,
  language: ConsoleLocale,
  path: string,
  body: Record<string, unknown> = {},
): Promise<void> {
  const api = objectivesApi();
  if (!api) throw new Error("objectives_unavailable");
  const result = await post<{ objective?: Objective }>(api, path, { objectiveId, language, ...body });
  if (result?.objective) applyObjectiveResponse(result.objective);
  else void loadObjective(objectiveId).catch(() => undefined);
}

function WorldObjectiveActionBar({
  objective,
  language,
  working,
}: {
  readonly objective: Objective;
  readonly language: ConsoleLocale;
  readonly working: boolean;
}) {
  const t = getObjectivesT(language);
  const wt = getWorldT(language);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedActionId, setExpandedActionId] = useState<string | null>(null);
  const [contextText, setContextText] = useState("");
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectText, setRejectText] = useState("");
  const [noteProposalId, setNoteProposalId] = useState<string | null>(null);
  const [followupPicks, setFollowupPicks] = useState<ReadonlyMap<string, number>>(new Map());
  const [followupOpenId, setFollowupOpenId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setBusyId(null);
    setExpandedActionId(null);
    setContextText("");
    setRejectOpen(false);
    setRejectText("");
    setNoteProposalId(null);
    setFollowupPicks(new Map());
    setFollowupOpenId(null);
    setNotice(null);
  }, [objective.id]);

  if (objective.removed) return null;

  const reviewHold = livePersonHold(objective, "review");
  const criteriaHold = livePersonHold(objective, "criteria");
  const proposals = objective.criteriaProposals;
  const showCriteriaCard = !objective.done && (proposals.length > 0 || Boolean(criteriaHold));
  const showReviewCard = !objective.done && (objective.awaitingReview || Boolean(reviewHold));

  const runGuarded = async (actionKey: string, task: () => Promise<void>) => {
    if (busyId) return;
    setBusyId(actionKey);
    setNotice(null);
    try {
      await task();
    } catch (error) {
      setNotice(wt("theWorld.ops.actionError", { reason: bandReason(t, error) }));
    } finally {
      setBusyId(null);
    }
  };

  const board = objectiveBoardActions(objective);
  const boardActions = [...board.suggestions, ...(board.more ?? [])];
  const expandedAction = expandedActionId
    ? boardActions.find((item) => item.id === expandedActionId) ?? null
    : null;

  const runBoardAction = async (actionId: string, context = "") => {
    await runGuarded(`board:${actionId}`, async () => {
      const result = await board.run(actionId, context);
      if (result.outcome === "failed") {
        setNotice(result.notice ? readLocalized(result.notice.text, language) : wt("theWorld.ops.actionError", { reason: "unknown" }));
      } else {
        setExpandedActionId(null);
        setContextText("");
        void loadObjective(objective.id).catch(() => undefined);
      }
    });
  };

  const candidates = openFollowups(objective);
  const followupSelectable = isFollowupSelectable(objective);
  const chosenFollowups = candidates.filter((candidate) => followupPicks.get(candidate.id) === candidate.rev);
  const reviewBlocked = proposals.length > 0 || steeredEdits(objective);

  const showBoardBar = !showReviewCard && (boardActions.length > 0 || working || Boolean(board.note));
  if (!showCriteriaCard && !showReviewCard && !showBoardBar && !notice) return null;

  return (
    <div className="the-world-objective-review-slot" data-testid="world-ops-action-bar">
      {showCriteriaCard ? (
        <section className="the-world-ops-action-card is-criteria" data-testid="world-ops-criteria-card">
          <div className="the-world-ops-action-card-head">
            <span className="the-world-ops-action-card-title">
              <WorldIcon name="inspect" size={13} tone="amber" />
              <span>{wt("theWorld.ops.criteriaPendingHeading", { count: proposals.length })}</span>
            </span>
            {proposals.length > 1 ? (
              <button
                type="button"
                className="the-world-objective-review-btn is-primary"
                data-world-ops-action="criteria-approve-all"
                disabled={busyId !== null}
                aria-busy={busyId === "criteria:approve-all" || undefined}
                onClick={() => {
                  void runGuarded("criteria:approve-all", () =>
                    postObjectiveAction(objective.id, language, "/criterion/approve-all"),
                  );
                }}
              >
                {t("objectives.criteria.approveAll")}
              </button>
            ) : null}
          </div>
          {criteriaHold?.reason ? (
            <p className="the-world-ops-action-card-sub">{criteriaHold.reason}</p>
          ) : null}
          <div className="the-world-ops-proposal-list">
            {proposals.map((proposal) => {
              const targetIdx = proposal.target
                ? objective.criteria.findIndex((criterion) => criterion.id === proposal.target)
                : -1;
              const target = targetIdx >= 0 ? objective.criteria[targetIdx]! : null;
              const n = targetIdx + 1;
              const kindLabel = proposal.kind === "add"
                ? t("objectives.proposal.add")
                : t(
                  proposal.kind === "revise"
                    ? "objectives.proposal.revise"
                    : proposal.kind === "recheck"
                      ? "objectives.proposal.recheck"
                      : "objectives.proposal.retire",
                  { n },
                );
              return (
                <div
                  key={proposal.id}
                  className="the-world-ops-proposal-row"
                  data-proposal-id={proposal.id}
                  role="group"
                  aria-label={kindLabel}
                >
                  <div className="the-world-ops-proposal-body">
                    <span className="the-world-ops-proposal-kind">{kindLabel}</span>
                    {proposal.kind === "revise" && target ? (
                      <del className="the-world-ops-proposal-del"><LinkText text={target.text} /></del>
                    ) : null}
                    <p className="the-world-ops-proposal-text">
                      {proposal.kind === "retire" ? (
                        <del><LinkText text={target?.text ?? ""} /></del>
                      ) : proposal.kind === "recheck" ? (
                        <LinkText text={target?.text ?? ""} />
                      ) : (
                        <LinkText text={proposal.text ?? ""} />
                      )}
                    </p>
                    {proposal.reason && (proposal.kind === "retire" || proposal.kind === "recheck") ? (
                      <p className="the-world-ops-proposal-reason">
                        <LinkText text={t("objectives.proposal.reason", { reason: proposal.reason })} />
                      </p>
                    ) : null}
                  </div>
                  <div className="the-world-ops-proposal-acts">
                    <button
                      type="button"
                      className="the-world-objective-review-btn is-primary"
                      data-world-ops-action="criteria-approve"
                      disabled={busyId !== null}
                      aria-busy={busyId === `criteria:approve:${proposal.id}` || undefined}
                      onClick={() => {
                        void runGuarded(`criteria:approve:${proposal.id}`, () =>
                          postObjectiveAction(objective.id, language, "/criterion/approve", { proposalId: proposal.id }),
                        );
                      }}
                    >
                      {t("objectives.proposal.approve")}
                    </button>
                    <button
                      type="button"
                      className="the-world-objective-review-btn"
                      data-world-ops-action="criteria-reject"
                      disabled={busyId !== null}
                      aria-busy={busyId === `criteria:reject:${proposal.id}` || undefined}
                      onClick={() => {
                        void runGuarded(`criteria:reject:${proposal.id}`, () =>
                          postObjectiveAction(objective.id, language, "/criterion/reject", { proposalId: proposal.id }),
                        );
                      }}
                    >
                      {t("objectives.proposal.reject")}
                    </button>
                    <button
                      type="button"
                      className="the-world-objective-review-btn"
                      disabled={busyId !== null}
                      aria-expanded={noteProposalId === proposal.id}
                      onClick={() => setNoteProposalId((cur) => (cur === proposal.id ? null : proposal.id))}
                    >
                      {t(proposal.annotation ? "objectives.proposal.annotateEdit" : "objectives.proposal.annotate")}
                    </button>
                  </div>
                  {noteProposalId === proposal.id ? (
                    <textarea
                      className="the-world-objective-review-input"
                      rows={2}
                      maxLength={300}
                      defaultValue={proposal.annotation ?? ""}
                      aria-label={t("objectives.proposal.annotationAria")}
                      onKeyDown={(event) => event.stopPropagation()}
                      onBlur={(event) => {
                        const value = event.target.value.trim();
                        if (value !== (proposal.annotation ?? "")) {
                          void runGuarded(`criteria:annotate:${proposal.id}`, () =>
                            postObjectiveAction(objective.id, language, "/criterion/annotate", {
                              proposalId: proposal.id,
                              annotation: value,
                            }),
                          );
                        }
                      }}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
          {criteriaHold ? (
            <div className="the-world-ops-action-card-foot">
              <button
                type="button"
                className="the-world-objective-review-btn"
                data-world-ops-action="criteria-return"
                disabled={busyId !== null}
                onClick={() => {
                  void runGuarded("criteria:return", () => returnPersonHold(objective.id, "criteria"));
                }}
              >
                {t("objectives.decision.giveBack")}
              </button>
            </div>
          ) : null}
        </section>
      ) : null}

      {showReviewCard ? (
        <section className="the-world-ops-action-card is-review" data-testid="world-ops-review-card">
          <div className="the-world-ops-action-card-head">
            <span className="the-world-ops-action-card-title">
              <WorldIcon name="trophy" size={13} tone="moss" />
              <span>{wt("theWorld.ops.reviewHeading")}</span>
            </span>
          </div>
          <p className="the-world-ops-action-card-sub">
            {reviewBlocked
              ? t(proposals.length > 0 ? "objectives.followup.bodyGated" : "objectives.followup.bodyEdited")
              : reviewHold?.reason
                ? reviewHold.reason
                : objective.criteria.length > 0
                  ? t("objectives.review.subCriteria")
                  : t("objectives.review.sub")}
          </p>
          {followupSelectable && candidates.length > 0 ? (
            <div className="the-world-ops-followups">
              <FollowupCandidateList
                candidates={candidates}
                selectable
                rowDiscard={false}
                selection={new Set(chosenFollowups.map((candidate) => candidate.id))}
                t={t}
                idPrefix={`world-ops-review-${objective.id}`}
                openId={followupOpenId}
                onOpenChange={setFollowupOpenId}
                onToggleCheck={(candidateId, checked) => {
                  const rev = candidates.find((candidate) => candidate.id === candidateId)?.rev ?? 1;
                  setFollowupPicks((current) => {
                    const next = new Map(current);
                    if (checked) next.set(candidateId, rev);
                    else next.delete(candidateId);
                    return next;
                  });
                }}
              />
              <FollowupDiscardedTrace discarded={discardedFollowups(objective)} t={t} />
            </div>
          ) : null}
          <div className="the-world-objective-review-actions">
            <button
              type="button"
              className="the-world-objective-review-btn is-primary"
              data-world-ops-action="review-accept"
              disabled={busyId !== null || reviewBlocked}
              aria-busy={busyId === "review:accept" || undefined}
              onClick={() => {
                if (reviewBlocked) return;
                void runGuarded("review:accept", async () => {
                  if (!followupSelectable || chosenFollowups.length === 0) {
                    await postObjectiveAction(objective.id, language, "/objective/complete");
                  } else {
                    await postObjectiveAction(objective.id, language, "/objective/complete", {
                      batchId: newBatchId(),
                      followups: chosenFollowups.map(({ id, rev }) => ({ id, rev })),
                    });
                  }
                  setFollowupPicks(new Map());
                });
              }}
            >
              {wt("theWorld.ops.reviewAccept")}
            </button>
            <button
              type="button"
              className={`the-world-objective-review-btn is-reject${rejectOpen ? " is-active" : ""}`}
              data-world-ops-action="review-reject"
              aria-expanded={rejectOpen}
              disabled={busyId !== null}
              onClick={() => setRejectOpen((prev) => !prev)}
            >
              {wt("theWorld.ops.reviewReject")}
            </button>
            {reviewHold ? (
              <button
                type="button"
                className="the-world-objective-review-btn"
                data-world-ops-action="review-return"
                disabled={busyId !== null}
                onClick={() => {
                  void runGuarded("review:return", () => returnPersonHold(objective.id, "review"));
                }}
              >
                {t("objectives.decision.giveBack")}
              </button>
            ) : null}
          </div>
          {rejectOpen ? (
            <form
              className="the-world-objective-review-form"
              data-testid="world-ops-reject-form"
              onSubmit={(event) => {
                event.preventDefault();
                const trimmed = rejectText.trim();
                if (!trimmed) return;
                void runGuarded("review:reject", async () => {
                  await extendObjective(objective.id, language, trimmed);
                  setRejectOpen(false);
                  setRejectText("");
                });
              }}
            >
              <textarea
                className="the-world-objective-review-input"
                data-testid="world-ops-reject-input"
                rows={2}
                maxLength={2000}
                value={rejectText}
                placeholder={wt("theWorld.ops.reviewRejectPlaceholder")}
                onKeyDown={(event) => event.stopPropagation()}
                onChange={(event) => setRejectText(event.target.value)}
              />
              <div className="the-world-objective-review-form-foot">
                <button
                  type="button"
                  className="the-world-objective-review-btn"
                  disabled={busyId !== null}
                  onClick={() => {
                    setRejectOpen(false);
                    setRejectText("");
                  }}
                >
                  {t("objectives.panel.close")}
                </button>
                <button
                  type="submit"
                  className="the-world-objective-review-btn is-primary"
                  data-testid="world-ops-reject-submit"
                  disabled={busyId !== null || !rejectText.trim()}
                >
                  {wt("theWorld.ops.reviewRejectSubmit")}
                </button>
              </div>
            </form>
          ) : null}
        </section>
      ) : null}

      {showBoardBar ? (
        <div className="the-world-objective-review-bar" data-testid="world-ops-board-bar">
          {board.note ? (
            <span className="the-world-objective-review-sub">
              {readLocalized(board.note.text, language)}
            </span>
          ) : null}
          <div className="the-world-objective-review-actions">
            {boardActions.map((action) => {
              const label = readLocalized(action.label, language);
              const isPrimary = action.emphasis === "review" || action.emphasis === "primary";
              const needsInput = Boolean(action.context?.required);
              return (
                <button
                  key={action.id}
                  type="button"
                  className={`the-world-objective-review-btn${isPrimary ? " is-primary" : ""}`}
                  data-world-ops-action={`board-${action.id}`}
                  disabled={busyId !== null || Boolean(action.unavailable)}
                  aria-busy={busyId === `board:${action.id}` || undefined}
                  title={action.unavailable ? readLocalized(action.unavailable, language) : undefined}
                  onClick={() => {
                    if (needsInput) {
                      setExpandedActionId((cur) => (cur === action.id ? null : action.id));
                      return;
                    }
                    void runBoardAction(action.id);
                  }}
                >
                  {label}
                </button>
              );
            })}
            {working ? (
              <button
                type="button"
                className="the-world-objective-review-btn is-reject"
                data-world-ops-action="board-stop"
                disabled={busyId !== null}
                aria-busy={busyId === "board:stop" || undefined}
                onClick={() => {
                  void runGuarded("board:stop", () =>
                    postObjectiveAction(objective.id, language, "/commander/stop"),
                  );
                }}
              >
                {wt("theWorld.ops.stopBtn")}
              </button>
            ) : null}
          </div>
          {expandedAction?.context ? (
            <form
              className="the-world-objective-review-form"
              onSubmit={(event) => {
                event.preventDefault();
                const trimmed = contextText.trim();
                if (expandedAction.context?.required && !trimmed) return;
                void runBoardAction(expandedAction.id, trimmed);
              }}
            >
              <textarea
                className="the-world-objective-review-input"
                rows={2}
                maxLength={expandedAction.context.maxLength}
                value={contextText}
                placeholder={readLocalized(expandedAction.context.placeholder, language)}
                onKeyDown={(event) => event.stopPropagation()}
                onChange={(event) => setContextText(event.target.value)}
              />
              <div className="the-world-objective-review-form-foot">
                <button
                  type="button"
                  className="the-world-objective-review-btn"
                  disabled={busyId !== null}
                  onClick={() => {
                    setExpandedActionId(null);
                    setContextText("");
                  }}
                >
                  {t("objectives.panel.close")}
                </button>
                <button
                  type="submit"
                  className="the-world-objective-review-btn is-primary"
                  disabled={busyId !== null || (expandedAction.context.required && !contextText.trim())}
                >
                  {readLocalized(expandedAction.label, language)}
                </button>
              </div>
            </form>
          ) : null}
        </div>
      ) : null}

      {notice ? (
        <p className="the-world-objective-review-error" role="alert">
          {notice}
        </p>
      ) : null}
    </div>
  );
}

function WorldObjectiveLiveOverview({
  objective,
  language,
  summaryById,
}: {
  readonly objective: Objective;
  readonly language: ConsoleLocale;
  readonly summaryById: ReadonlyMap<string, { readonly activity?: string; readonly ownActivity?: string }>;
}) {
  const wt = getWorldT(language);
  const t = getObjectivesT(language);
  const doneMissions = objective.missions.filter((m) => m.done).length;
  const totalMissions = objective.missions.length;
  const pct = totalMissions > 0
    ? Math.round((doneMissions / totalMissions) * 100)
    : objective.done ? 100 : 0;
  const metCriteria = objective.criteria.filter((c) => Boolean(c.met)).length;
  const totalCriteria = objective.criteria.length;
  const memberRoleById = useMemo(
    () => new Map(objective.members.map((m) => [m.id, m.role])),
    [objective.members],
  );
  const missionDoneById = useMemo(
    () => new Set(objective.missions.filter((m) => m.done).map((m) => m.id)),
    [objective.missions],
  );

  const crewRows = useMemo(() => {
    const resolveMemberStatus = (
      id: string,
      hasSession: boolean,
      ownOnly: boolean,
    ): { readonly tone: "working" | "awaiting" | "idle" | "ended" | "standby"; readonly label: string; readonly detail: string | null } => {
      const rec = summaryById.get(id);
      const act = normalizeActivity(rec ? (ownOnly ? (rec.ownActivity ?? rec.activity) : rec.activity) : undefined);
      const step = getSessionWorkStep(id);
      if (act === "running" || step.working) {
        return {
          tone: "working",
          label: wt("theWorld.ops.crewWorking"),
          detail: step.detail ?? (step.step ? formatCommodoreStepLabel(step.step, language) : null),
        };
      }
      if (act === "awaiting") {
        return { tone: "awaiting", label: wt("theWorld.ops.crewAwaiting"), detail: null };
      }
      if (act === "idle") {
        return { tone: "idle", label: wt("theWorld.ops.crewIdle"), detail: null };
      }
      if (act === "ended" || (hasSession && act === "closed")) {
        return { tone: "ended", label: wt("theWorld.ops.crewEnded"), detail: null };
      }
      return { tone: "standby", label: wt("theWorld.ops.crewUnstarted"), detail: null };
    };

    const commanderHasSession = objective.commander.started || objective.hasSession === true || summaryById.has(objective.id);
    const list: Array<{
      readonly id: string;
      readonly role: string;
      readonly isCommander: boolean;
      readonly tone: "working" | "awaiting" | "idle" | "ended" | "standby";
      readonly label: string;
      readonly detail: string | null;
    }> = [
      {
        id: objective.id,
        role: wt("theWorld.ops.commanderRole"),
        isCommander: true,
        ...resolveMemberStatus(objective.id, commanderHasSession, true),
      },
      ...objective.members.map((member) => ({
        id: member.id,
        role: member.role,
        isCommander: false,
        ...resolveMemberStatus(member.id, member.sessionName !== null, false),
      })),
    ];
    return list;
  }, [language, objective, summaryById, wt]);

  const activeCrewCount = crewRows.filter((row) => row.tone === "working").length;

  return (
    <div className="the-world-ops-overview" data-testid="world-ops-live-overview">
      {/* 1. 실시간 진행률 및 핵심 지표 */}
      <section className="the-world-ops-summary-card">
        <div className="the-world-ops-progress-head">
          <span className="the-world-ops-section-title">{wt("theWorld.ops.progressLabel")}</span>
          <span className="the-world-ops-progress-val">
            {doneMissions}/{totalMissions} ({pct}%)
          </span>
        </div>
        <div className="the-world-ops-progress-track" aria-hidden="true">
          <span className="the-world-ops-progress-fill" style={{ width: `${pct}%` }} />
        </div>
        <div className="the-world-ops-stat-row">
          <span className="the-world-ops-stat-chip">
            <span>{wt("theWorld.ops.criteriaStat")}</span>
            <strong>
              {objective.criteriaProposals.length > 0
                ? `${metCriteria}/${totalCriteria} (+${objective.criteriaProposals.length})`
                : `${metCriteria}/${totalCriteria}`}
            </strong>
          </span>
          <span className="the-world-ops-stat-chip">
            <span>{wt("theWorld.ops.crewStat")}</span>
            <strong>{activeCrewCount > 0 ? `${activeCrewCount}/${crewRows.length}` : `${crewRows.length}`}</strong>
          </span>
        </div>
      </section>

      {/* 2. 미션 체크리스트 */}
      <section className="the-world-ops-section" data-testid="world-ops-missions">
        <div className="the-world-ops-section-head">
          <h4 className="the-world-ops-section-title">{wt("theWorld.ops.missionsHeading")}</h4>
          <span className="the-world-ops-section-count">{doneMissions}/{totalMissions}</span>
        </div>
        {objective.missions.length === 0 ? (
          <p className="the-world-ops-empty">{wt("theWorld.ops.missionsEmpty")}</p>
        ) : (
          <ul className="the-world-ops-mission-list">
            {objective.missions.map((mission, idx) => {
              const ownerId = mission.member ?? objective.id;
              const ownerRole = mission.member
                ? (memberRoleById.get(mission.member) ?? wt("theWorld.ops.commanderRole"))
                : wt("theWorld.ops.commanderRole");
              const ownerRec = summaryById.get(ownerId);
              const ownerRunning = !mission.done && (
                normalizeActivity(ownerRec?.activity) === "running" || getSessionWorkStep(ownerId).working
              );
              const hasIncompletePrereq = !mission.done
                && mission.prerequisites.some((preId) => !missionDoneById.has(preId));
              const isUnplacedOnly = !mission.done && Boolean(mission.unplaced) && !hasIncompletePrereq;
              const stateKind = mission.done
                ? "done"
                : hasIncompletePrereq
                  ? "blocked"
                  : isUnplacedOnly
                    ? "unplaced"
                    : ownerRunning
                      ? "running"
                      : "ready";
              const stateText = stateKind === "done"
                ? wt("theWorld.ops.missionDone")
                : stateKind === "blocked"
                  ? wt("theWorld.ops.missionBlocked")
                  : stateKind === "unplaced"
                    ? wt("theWorld.ops.missionUnplaced")
                    : stateKind === "running"
                      ? wt("theWorld.ops.missionRunning")
                      : wt("theWorld.ops.missionReady");
              const lastLine = mission.records?.at(-1)?.lines?.[0] ?? null;
              return (
                <li key={mission.id} className={`the-world-ops-mission-item is-${stateKind}`}>
                  <span className="the-world-ops-mission-num" aria-hidden="true">
                    {mission.done ? "✓" : idx + 1}
                  </span>
                  <div className="the-world-ops-mission-body">
                    <div className="the-world-ops-mission-top">
                      <span className="the-world-ops-mission-title">{missionTitle(mission)}</span>
                      <span className={`the-world-ops-mission-badge is-${stateKind}`}>{stateText}</span>
                    </div>
                    <div className="the-world-ops-mission-meta">
                      <span className="the-world-ops-mission-owner">{ownerRole}</span>
                      {lastLine ? <span className="the-world-ops-mission-record">{lastLine}</span> : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* 3. 구성원 실시간 작업 상태 */}
      <section className="the-world-ops-section" data-testid="world-ops-crew">
        <div className="the-world-ops-section-head">
          <h4 className="the-world-ops-section-title">{wt("theWorld.ops.crewHeading")}</h4>
          <span className="the-world-ops-section-count">{crewRows.length}</span>
        </div>
        <ul className="the-world-ops-crew-list">
          {crewRows.map((row) => (
            <li key={row.id} className={`the-world-ops-crew-item is-${row.tone}`}>
              <div className="the-world-ops-crew-top">
                <span className="the-world-ops-crew-role">{row.role}</span>
                <span className={`the-world-ops-crew-badge is-${row.tone}`}>
                  <span className="the-world-ops-crew-dot" aria-hidden="true" />
                  <span>{row.label}</span>
                </span>
              </div>
              {row.detail ? (
                <p className="the-world-ops-crew-detail">{row.detail}</p>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      {/* 4. 성공 기준 */}
      <section className="the-world-ops-section" data-testid="world-ops-criteria">
        <div className="the-world-ops-section-head">
          <h4 className="the-world-ops-section-title">{wt("theWorld.ops.criteriaHeading")}</h4>
          <span className="the-world-ops-section-count">{metCriteria}/{totalCriteria}</span>
        </div>
        {objective.criteria.length === 0 ? (
          <p className="the-world-ops-empty">{wt("theWorld.ops.criteriaEmpty")}</p>
        ) : (
          <ul className="the-world-ops-criteria-list">
            {objective.criteria.map((criterion, idx) => (
              <li key={criterion.id} className={`the-world-ops-criterion-item${criterion.met ? " is-met" : ""}`}>
                <span className="the-world-ops-criterion-num" aria-hidden="true">
                  {criterion.met ? "✓" : idx + 1}
                </span>
                <div className="the-world-ops-criterion-body">
                  <span className="the-world-ops-criterion-text">{criterion.text}</span>
                  {criterion.met ? (
                    <span className="the-world-ops-criterion-evidence">{criterion.met}</span>
                  ) : null}
                </div>
                <span className={`the-world-ops-criterion-state${criterion.met ? " is-met" : ""}`}>
                  {t(criterion.met ? "objectives.criteria.met" : "objectives.criteria.unchecked")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 5. 브리핑 요약 (내용이 있을 때만 은은하게 표시) */}
      {objective.note.trim().length > 0 ? (
        <section className="the-world-ops-section" data-testid="world-ops-brief">
          <div className="the-world-ops-section-head">
            <h4 className="the-world-ops-section-title">{wt("theWorld.ops.briefHeading")}</h4>
          </div>
          <p className="the-world-ops-brief-text">{objective.note.trim()}</p>
        </section>
      ) : null}
    </div>
  );
}

function WorldObjectiveDetailView(props: {
  readonly commodoreId: string;
  readonly objectiveId: string;
  readonly tab: "live" | "goal" | "crew";
  readonly onSwitchTab: (tab: "live" | "goal" | "crew") => void;
  readonly onOpenObjective: (objectiveId: string) => void;
}) {
  const locale = activeLocale();
  const t = getObjectivesT(locale);
  const wt = getWorldT(locale);
  const objective = useSyncExternalStore(
    subscribeObjectiveOrFinished,
    () => findAnyObjective(props.objectiveId),
    () => null,
  );
  const summaries = useSyncExternalStore(
    subscribeObjective,
    listedObjectiveSummaries,
    listedObjectiveSummaries,
  );
  // 지휘관·구성원 실시간 도구 작업 단계 변화 구독
  useSyncExternalStore(
    subscribeSessionWorkSteps,
    () => {
      const ids = objective ? [objective.id, ...objective.members.map((m) => m.id)] : [props.objectiveId];
      return ids
        .map((id) => {
          const step = getSessionWorkStep(id);
          return `${id}:${step.working ? 1 : 0}:${step.step ?? ""}:${step.detail ?? ""}`;
        })
        .join("|");
    },
    () => "",
  );

  useEffect(() => {
    void loadObjective(props.objectiveId).catch(() => undefined);
  }, [props.objectiveId]);

  const summaryById = useMemo(
    () => new Map(summaries.map((item) => [item.id, item])),
    [summaries],
  );
  const liveStatus = objective ? resolveObjectiveLiveStatus(objective, summaryById, wt) : null;

  return (
    <div className="the-world-console-host the-world-objective-detail-host" data-testid="world-ops-drawer">
      {objective && liveStatus ? (
        <header className="the-world-objective-header">
          <div className="the-world-objective-title-row">
            <h3 className="the-world-objective-title">{objective.title}</h3>
            <span
              className={`the-world-objective-status-pill is-${liveStatus.tone}`}
              data-testid="world-ops-status-pill"
              data-status-tone={liveStatus.tone}
            >
              {liveStatus.label}
            </span>
          </div>
          <div className="the-world-objective-subtabs" role="tablist" aria-label={t("objectives.tabs.aria")}>
            <button
              type="button"
              role="tab"
              aria-selected={props.tab === "live"}
              className={`the-world-objective-subtab${props.tab === "live" ? " is-active" : ""}`}
              onClick={() => props.onSwitchTab("live")}
            >
              {wt("theWorld.ops.tabLive")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={props.tab === "goal"}
              className={`the-world-objective-subtab${props.tab === "goal" ? " is-active" : ""}`}
              onClick={() => props.onSwitchTab("goal")}
            >
              {t("objectives.tabs.goal")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={props.tab === "crew"}
              className={`the-world-objective-subtab${props.tab === "crew" ? " is-active" : ""}`}
              onClick={() => props.onSwitchTab("crew")}
            >
              {t("objectives.missions.title")}
            </button>
          </div>
        </header>
      ) : null}
      {objective && liveStatus ? (
        <WorldObjectiveActionBar
          objective={objective}
          language={locale}
          working={liveStatus.working}
        />
      ) : null}
      {props.tab === "live" && objective ? (
        <WorldObjectiveLiveOverview
          objective={objective}
          language={locale}
          summaryById={summaryById}
        />
      ) : (
        <CommanderRowPanel
          commodoreId={props.commodoreId}
          objectiveId={props.objectiveId}
          language={locale}
          tab={props.tab === "crew" ? "crew" : "goal"}
          onGlyphTab={(nextTab) => props.onSwitchTab(nextTab)}
          onOpenObjective={props.onOpenObjective}
        />
      )}
    </div>
  );
}

export function renderObjectivePanel(props: {
  readonly commodoreId: string;
  readonly objectiveId: string;
  readonly tab: "live" | "goal" | "crew";
  readonly onSwitchTab: (tab: "live" | "goal" | "crew") => void;
  readonly onOpenObjective: (objectiveId: string) => void;
}): ReactNode {
  return <WorldObjectiveDetailView {...props} />;
}

export function openCreateCommodore(): void {
  requestCommodoreCreate();
}

export function openApprovals(): void {
  openApprovalList();
}

export function getSessionWorkStep(sessionId: string): {
  readonly working: boolean;
  readonly step: string | null;
  readonly detail: string | null;
} {
  const session = getAgentState().sessions[sessionId];
  return {
    working: session?.modelActivity === "working",
    step: getSessionStep(sessionId) ?? null,
    detail: getSessionStepDetail(sessionId) ?? null,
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

export function answerApprovalInWorld(id: string, decision: WorldApprovalDecision): Promise<void> {
  return answerApproval(id, decision);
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

export function useWorldTaskforces(): readonly WorldTaskforceSummary[] {
  const list = useTaskforces();
  return useMemo<readonly WorldTaskforceSummary[]>(
    () =>
      list.map((tf) => ({
        id: tf.id,
        name: tf.name,
        topic: tf.topic,
        memberCommodoreIds: [...tf.members],
        judgingCount: tf.judging.length,
        previewText: tf.preview?.text ?? null,
      })),
    [list],
  );
}

export function useWorldTaskforceLive(taskforceId: string | null): WorldTaskforceLiveSnapshot | null {
  const id = taskforceId ?? "";
  const snapshot = useTaskforce(id);
  const summaries = useTaskforces();

  useEffect(() => {
    if (id) void loadTaskforce(id);
  }, [id]);

  return useMemo<WorldTaskforceLiveSnapshot | null>(() => {
    if (!id) return null;
    const summary = summaries.find((row) => row.id === id) ?? null;
    const removed = wasTaskforceRemoved(id);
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
    return {
      id,
      name: snapshot.state?.name ?? summary?.name ?? "",
      topic: snapshot.state?.topic ?? summary?.topic ?? "",
      memberCommodoreIds: snapshot.state?.members ?? summary?.members ?? [],
      judgingCommodoreIds: snapshot.judging.length > 0 ? snapshot.judging : (summary?.judging ?? []),
      chainPaused: snapshot.state?.chain.paused ?? false,
      chainCount: snapshot.state?.chain.count ?? 0,
      loaded: snapshot.loaded,
      error: snapshot.error,
      removed,
      latestEntry: recentEntries.at(-1) ?? null,
      recentEntries,
    };
  }, [id, snapshot, summaries]);
}

export function renderTaskforceConversation(props: {
  readonly taskforceId: string;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string) => void;
}): ReactNode {
  const locale = activeLocale() === "ko" ? "ko" : "en";
  return (
    <div className="the-world-console-host the-world-taskforce-host">
      <TaskforceBody
        key={props.taskforceId}
        id={props.taskforceId}
        language={locale}
        onOpenObjective={props.onOpenObjective}
      />
    </div>
  );
}

export function renderTaskforceDetails(props: {
  readonly taskforceId: string;
  readonly tab: "overview" | "actions";
  readonly onOpenCommodore: (commodoreId: string) => void;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string) => void;
}): ReactNode {
  const locale = activeLocale() === "ko" ? "ko" : "en";
  return (
    <div className="the-world-console-host the-world-taskforce-details-host">
      <TaskforceDetails
        key={`${props.taskforceId}:${props.tab}`}
        id={props.taskforceId}
        tab={props.tab}
        language={locale}
        onOpenCommodore={props.onOpenCommodore}
        onOpenObjective={props.onOpenObjective}
      />
    </div>
  );
}

export function deleteTaskforceInConsole(taskforceId: string): void {
  requestTaskforceDelete(taskforceId);
}

export function openTaskforceInConsole(taskforceId: string): void {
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
  requestTaskforceCreate({
    ...options,
    appearance: "world-light",
  });
}

export function syncSelectedCommodoreInConsole(commodoreId: string): void {
  if (!commodoreId) return;
  setZoneCommodore(commodoreId);
  openCommodoreConversation(commodoreId);
}

export function syncSelectedObjectiveInConsole(commodoreId: string | null, objectiveId: string): void {
  if (!objectiveId) return;
  if (commodoreId) setZoneCommodore(commodoreId);
  const existing = findAnyObjective(objectiveId) ?? findFinishedObjective(objectiveId);
  const theaterId = existing?.theaterId ?? "";
  openObjectiveConversation(objectiveId, theaterId);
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
  openCommandBoard(commodoreId ? { commodoreId } : undefined);
}

export function closeCommandBoardInConsole(): void {
  closeCommandBoard();
}

export function toggleCommodoreRoutineInWorld(
  commodoreId: string,
  routineId: string,
  enabled: boolean,
): Promise<void> {
  return toggleCommodoreRoutine(commodoreId, routineId, enabled);
}

export function removeCommodoreRoutineInWorld(
  commodoreId: string,
  routineId: string,
): Promise<void> {
  return removeCommodoreRoutine(commodoreId, routineId);
}

export function useAllCommodoreMemoriesInWorld(
  commodoreIds: readonly string[],
  options?: { readonly enabled?: boolean },
): Readonly<Record<string, WorldCommodoreMemoryState>> {
  return useAllCommodoreMemories(commodoreIds, options?.enabled ?? true);
}

export async function refreshCommodoreMemoriesInWorld(
  commodoreIds: readonly string[],
): Promise<void> {
  const uniqueIds = [...new Set(commodoreIds.filter((id) => id.length > 0))];
  await Promise.allSettled(uniqueIds.map((id) => loadCommodoreMemory(id)));
}

export function consolidateCommodoreMemoryInWorld(
  commodoreId: string,
): Promise<WorldMemoryConsolidationResult> {
  return consolidateCommodoreMemory(commodoreId);
}

export function fillCommodoreChatDraftInWorld(
  commodoreId: string,
  text: string,
  options?: { readonly preserveExisting?: boolean | undefined },
): void {
  if (!commodoreId || !text) return;
  fillCommodoreComposerDraft(commodoreId, text, {
    preserveExisting: options?.preserveExisting ?? true,
  });
}

export function hasCommodoreChatDraftInWorld(commodoreId: string): boolean {
  if (!commodoreId) return false;
  return hasCommodoreComposerDraft(commodoreId);
}

export function subscribeCommodoreChatDraftInWorld(
  commodoreId: string,
  listener: () => void,
): () => void {
  if (!commodoreId) return () => undefined;
  return subscribeCommodoreComposerDraft(commodoreId, listener);
}

/**
 * 이미 메모리에 로드된 사령관 기록에서 `wake:routine` / `result` 신호만 비파괴로 읽는다.
 * 네트워크 요청을 발생시키지 않으며, 기록이 아직 없거나 루틴 깨움 이력이 없으면 `null`을 돌려준다.
 */
export function getCommodoreRoutineSignal(commodoreId: string): WorldRoutineTranscriptSignal | null {
  const entries = readCommodore(commodoreId).entries;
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
    if (id) ensureFinishedObjectives(id);
  }
}

export function subscribeTrophyObjectives(listener: () => void): () => void {
  return subscribeObjectiveOrFinished(listener);
}

function collectAllVisibleObjectives(): readonly Objective[] {
  const byId = new Map<string, Objective>();
  for (const obj of readAllObjectives()) {
    if (!obj.removed) byId.set(obj.id, obj);
  }
  for (const row of readCommodoreList()) {
    if (!row.commodoreId) continue;
    for (const obj of finishedObjectives(row.commodoreId)) {
      if (!obj.removed) byId.set(obj.id, obj);
    }
  }
  return [...byId.values()];
}

export function readTrophyVillageRollups(): Readonly<Record<string, WorldTrophyVillageRollup>> {
  const counts = new Map<string, {
    completedCount: number;
    prCount: number;
    mergedPrCount: number;
    openPrCount: number;
    evidenceCount: number;
    openFollowupCount: number;
  }>();
  for (const obj of collectAllVisibleObjectives()) {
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
  const out: Record<string, WorldTrophyVillageRollup> = {};
  for (const [commodoreId, c] of counts) {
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

export async function adoptObjectiveFollowupInWorld(
  objectiveId: string,
  candidateId: string,
  rev: number,
  language: ConsoleLocale,
): Promise<WorldFollowupAdoptResult> {
  const originatingStore = getActiveServer();
  const api = objectivesApi();
  if (!api) return { ok: false, error: "objectives_unavailable" };
  try {
    const batchId = newBatchId();
    const result = await post<{ objective?: Objective }>(api, "/followup/adopt", {
      objectiveId,
      language,
      batchId,
      followups: [{ id: candidateId, rev }],
    });
    let createdObjectiveId: string | null = null;
    if (result?.objective) {
      applyObjectiveResponse(result.objective, originatingStore);
      const batch = result.objective.followupBatches.find((b) => b.id === batchId);
      const item = batch?.items.find((i) => i.candidateId === candidateId);
      createdObjectiveId = item?.objectiveId ?? null;
    } else if (getActiveServer() === originatingStore) {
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
  const originatingStore = getActiveServer();
  const api = objectivesApi();
  if (!api) return { ok: false, error: "objectives_unavailable" };
  try {
    const result = await post<{ objective?: Objective }>(api, "/followup/discard", {
      objectiveId,
      candidateId,
      language,
    });
    if (result?.objective) applyObjectiveResponse(result.objective, originatingStore);
    else if (getActiveServer() === originatingStore) void loadObjective(objectiveId, originatingStore).catch(() => undefined);
    return { ok: true };
  } catch (failure: unknown) {
    return { ok: false, error: bandReason(getObjectivesT(language), failure) };
  }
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
    <EvidenceTextContent
      key={`${props.objectiveId}:${props.resultId}:${props.evidenceId}:${props.plain ? "plain" : "fmt"}`}
      t={getObjectivesT(props.language)}
      src={resultFileUrl(props.objectiveId, { id: props.resultId, evidenceId: props.evidenceId })}
      name={props.fileName}
      plain={props.plain}
    />
  );
}

/**
 * 제독 퀘스트 게시판 데이터 훅 생성기.
 *
 * - 사령관별 열린 질문(`openAsks`)은 굵은 시그니처 키로 구독해 LLM 스트리밍 중 리렌더를 차단한다.
 * - 전역 승인 대기 목록(`approvalItems`) 및 목표 클러스터(`review`·`active`·`completed`)와
 *   완료/보관 목표의 PR·봉인 증거·열린 후속 안건(`trophyHall`)을 통합 집계한다.
 */
export function createUseWorldQuestBoard(clustersSource: ObjectiveClusterSource) {
  return function useWorldQuestBoard(
    actors: readonly WorldActorSpec[],
    _missions?: readonly WorldMissionItem[],
  ): WorldQuestBoardData {
    const activeServer = useOptionalActiveServerStore();
    const readAsksKey = useCallback((): string => {
      let key = "";
      for (let i = 0; i < actors.length; i += 1) {
        const actor = actors[i]!;
        if (actor.role !== "commodore" || !actor.commodoreId) continue;
        const asks = openAsks(actor.commodoreId);
        if (asks.length === 0) continue;
        key += `${actor.commodoreId}:`;
        for (let j = 0; j < asks.length; j += 1) {
          key += `${asks[j]!.id}@${asks[j]!.at},`;
        }
        key += "|";
      }
      return key;
    }, [actors]);

    const asksKey = useSyncExternalStore(subscribeCommodore, readAsksKey, readAsksKey);
    const approvalVer = useSyncExternalStore(subscribeApprovals, approvalTick, approvalTick);
    const commodoreList = useSyncExternalStore(subscribeCommodoreList, readCommodoreList, readCommodoreList);
    const clusters = useSyncExternalStore(clustersSource.subscribe, clustersSource.get, clustersSource.get);
    const liveObjectives = useSyncExternalStore(subscribeObjective, readAllObjectives, readAllObjectives);
    const readFinishedSnapshotKey = useCallback((): string => {
      let loadingCount = 0;
      for (const row of commodoreList) {
        if (row.commodoreId && finishedObjectivesLoading(row.commodoreId)) {
          loadingCount += 1;
        }
      }
      return `${finishedObjectivesRevision()}:${loadingCount}`;
    }, [commodoreList]);
    const finishedKey = useSyncExternalStore(
      subscribeFinishedObjectivesStore,
      readFinishedSnapshotKey,
      readFinishedSnapshotKey,
    );

    // `commodore.description` 승인 대기 시 대상 사령관의 현재 설명을 Diff에 채우기 위해 온디맨드 로드한다.
    const readApprovalDescKey = useCallback((): string => {
      const items = approvalItems();
      let key = "";
      for (const item of items) {
        if (item.type !== "commodore.description") continue;
        const targetId = typeof item.payload.targetId === "string" ? item.payload.targetId : "";
        if (!targetId) continue;
        const text = readCommodore(targetId).view?.state.description.text ?? "";
        key += `${targetId}:${text.length}:${text.slice(0, 24)}|`;
      }
      return key;
    }, []);
    const approvalDescKey = useSyncExternalStore(subscribeCommodore, readApprovalDescKey, readApprovalDescKey);

    useEffect(() => {
      for (const row of commodoreList) {
        if (row.commodoreId && readCommodore(row.commodoreId).view === null) {
          void loadCommodore(row.commodoreId);
        }
        if (row.commodoreId) {
          ensureFinishedObjectives(row.commodoreId);
        }
      }
    }, [commodoreList]);

    useEffect(() => {
      const items = approvalItems();
      for (const item of items) {
        if (item.type !== "commodore.description") continue;
        const targetId = typeof item.payload.targetId === "string" ? item.payload.targetId : "";
        if (targetId && readCommodore(targetId).view === null) {
          void loadCommodore(targetId);
        }
      }
    }, [approvalVer]);

    return useMemo<WorldQuestBoardData>(() => {
      const commodoreActorById = new Map<string, WorldActorSpec>();
      const asks: WorldQuestAskSummary[] = [];

      for (const actor of actors) {
        if (actor.role !== "commodore" || !actor.commodoreId) continue;
        commodoreActorById.set(actor.commodoreId, actor);
        for (const ask of openAsks(actor.commodoreId)) {
          asks.push({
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
      asks.sort((a, b) => b.at - a.at);

      const resolveCommodoreName = (id: string): string => {
        const listed = commodoreList.find((row) => row.commodoreId === id);
        if (listed?.alias) return listed.alias;
        if (listed?.label) return listed.label;
        const actor = commodoreActorById.get(id);
        if (actor) return actor.name;
        return id ? id.slice(0, 8) : "";
      };

      const objectiveRecords = getConsoleState().objectiveRecords;
      const rawApprovals = approvalItems();
      const pendingApprovals: WorldQuestApprovalSummary[] = rawApprovals.map((item) => {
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
            ?? (commodoreId ? commodoreActorById.get(commodoreId) : undefined);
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
          const currentText = targetId ? (readCommodore(targetId).view?.state.description.text ?? null) : null;
          const proposerName = proposerId ? resolveCommodoreName(proposerId) : null;
          const targetName = targetId ? resolveCommodoreName(targetId) : null;
          const matchedActor =
            (targetId ? commodoreActorById.get(targetId) : undefined)
            ?? (proposerId ? commodoreActorById.get(proposerId) : undefined);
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

      const reviewMissions: WorldQuestMissionSummary[] = [];
      const activeMissions: WorldQuestMissionSummary[] = [];
      const dormantMissions: WorldQuestMissionSummary[] = [];
      const completedMissions: WorldQuestMissionSummary[] = [];

      // 사령관별·극장별 표시명 조회 맵(원시 파일 경로 금지, label만 사용)
      const theaterLabelById = new Map<string, string>();
      for (const row of commodoreList) {
        for (const th of row.theaters) {
          if (th.theaterId && th.label && !theaterLabelById.has(th.theaterId)) {
            theaterLabelById.set(th.theaterId, th.label);
          }
        }
      }

      // 살아 있는 목표 + 완료/보관 목표를 id 기준으로 중복 제거해 수집한다.
      const objectiveById = new Map<string, Objective>();
      for (const obj of liveObjectives) {
        if (!obj.removed) objectiveById.set(obj.id, obj);
      }
      let anyFinishedLoading = false;
      for (const row of commodoreList) {
        if (!row.commodoreId) continue;
        if (finishedObjectivesLoading(row.commodoreId)) anyFinishedLoading = true;
        for (const obj of finishedObjectives(row.commodoreId)) {
          if (!obj.removed) objectiveById.set(obj.id, obj);
        }
      }

      const resolveMediaUrl = (path: string): string =>
        (activeServer ?? getActiveServer())?.mediaUrl(path) ?? path;

      const trophyObjectives: WorldTrophyObjectiveItem[] = [];
      const allPrs: WorldDeliverablePrItem[] = [];
      const allEvidences: WorldDeliverableEvidenceItem[] = [];
      const allArtifacts: WorldDeliverableArtifactItem[] = [];
      const allOpenFollowups: WorldOpenFollowupItem[] = [];
      const rollupMap = new Map<string, {
        completedCount: number;
        prCount: number;
        mergedPrCount: number;
        openPrCount: number;
        evidenceCount: number;
        openFollowupCount: number;
      }>();
      const deliverableStatsByObjectiveId = new Map<string, {
        theaterId: string;
        theaterLabel: string;
        prCount: number;
        mergedPrCount: number;
        openPrCount: number;
        evidenceCount: number;
        openFollowupCount: number;
      }>();

      for (const obj of objectiveById.values()) {
        const ownerActor = commodoreActorById.get(obj.commodoreId);
        const commodoreName = ownerActor?.name ?? resolveCommodoreName(obj.commodoreId);
        const commodoreTone = ownerActor?.tone ?? "moss";
        const theaterLabel = theaterLabelById.get(obj.theaterId) ?? (obj.theaterId ? obj.theaterId.slice(0, 8) : "");

        const prs: WorldDeliverablePrItem[] = [];
        const evidences: WorldDeliverableEvidenceItem[] = [];
        const artifacts: WorldDeliverableArtifactItem[] = [];

        for (const res of obj.results) {
          if (res.kind === "pr") {
            const safeUrl = safeExternalResultUrl(res.url) ?? "";
            const prItem: WorldDeliverablePrItem = {
              id: res.id,
              objectiveId: obj.id,
              objectiveTitle: obj.title,
              commodoreId: obj.commodoreId,
              commodoreActorId: ownerActor?.id ?? null,
              commodoreName,
              commodoreTone,
              theaterId: obj.theaterId,
              theaterLabel,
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
          } else if (res.kind === "evidence") {
            const isImage = res.mediaType !== "text/plain";
            const isMarkdown = res.mediaType === "text/plain" && /\.(md|markdown)$/i.test(res.name);
            const evItem: WorldDeliverableEvidenceItem = {
              id: res.id,
              evidenceId: res.evidenceId,
              objectiveId: obj.id,
              objectiveTitle: obj.title,
              commodoreId: obj.commodoreId,
              commodoreActorId: ownerActor?.id ?? null,
              commodoreName,
              commodoreTone,
              theaterId: obj.theaterId,
              theaterLabel,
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
              mediaUrl: resolveMediaUrl(resultFileUrl(obj.id, res)),
            };
            evidences.push(evItem);
            allEvidences.push(evItem);
          } else if (res.kind === "artifact") {
            const safeUrl = safeExternalResultUrl(res.url) ?? "";
            const artItem: WorldDeliverableArtifactItem = {
              id: res.id,
              objectiveId: obj.id,
              objectiveTitle: obj.title,
              commodoreId: obj.commodoreId,
              commodoreActorId: ownerActor?.id ?? null,
              commodoreName,
              commodoreTone,
              theaterId: obj.theaterId,
              theaterLabel,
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
          objectiveTitle: obj.title,
          objectiveDone: Boolean(obj.done),
          objectiveAwaitingReview: obj.awaitingReview,
          canAdopt: canAdoptObjective,
          commodoreId: obj.commodoreId,
          commodoreActorId: ownerActor?.id ?? null,
          commodoreName,
          commodoreTone,
          theaterId: obj.theaterId,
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

        const mergedPrCount = prs.filter((p) => p.state === "merged").length;
        const openPrCount = prs.filter((p) => p.state === "open").length;
        deliverableStatsByObjectiveId.set(obj.id, {
          theaterId: obj.theaterId,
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
        if (Boolean(obj.done)) {
          const progressDone = obj.missions.filter((m) => m.done).length;
          const progressTotal = obj.missions.length;
          const rawRetro = obj.handoff?.retrospective ?? null;
          trophyObjectives.push({
            objectiveId: obj.id,
            title: obj.title,
            commodoreId: obj.commodoreId,
            commodoreActorId: ownerActor?.id ?? null,
            commodoreName,
            commodoreTone,
            theaterId: obj.theaterId,
            theaterLabel,
            doneAt: obj.done?.at ?? null,
            activityAt: obj.done?.at ?? obj.boardUpdatedAt ?? obj.createdAt,
            archived: obj.archived === true,
            done: Boolean(obj.done),
            awaitingReview: obj.awaitingReview,
            progressDone,
            progressTotal,
            prs,
            evidences,
            artifacts,
            openFollowups: objOpenFollowups,
            retrospective: rawRetro
              ? { wentWell: rawRetro.wentWell, fellShort: rawRetro.fellShort }
              : null,
          });
        }
      }

      trophyObjectives.sort((a, b) => (b.doneAt ?? b.activityAt) - (a.doneAt ?? a.activityAt));
      allPrs.sort((a, b) => b.addedAt - a.addedAt);
      allEvidences.sort((a, b) => b.capturedAt - a.capturedAt);
      allArtifacts.sort((a, b) => b.addedAt - a.addedAt);
      allOpenFollowups.sort((a, b) => b.updatedAt - a.updatedAt);

      const byCommodoreId: Record<string, WorldTrophyVillageRollup> = {};
      for (const [commodoreId, c] of rollupMap) {
        byCommodoreId[commodoreId] = {
          ...c,
          hasTrophyContent:
            c.completedCount > 0
            || c.prCount > 0
            || c.evidenceCount > 0
            || c.openFollowupCount > 0,
        };
      }

      const trophyHall: WorldTrophyHallData = {
        loading: anyFinishedLoading,
        objectives: trophyObjectives,
        prs: allPrs,
        evidences: allEvidences,
        artifacts: allArtifacts,
        openFollowups: allOpenFollowups,
        byCommodoreId,
        totalCompletedCount: trophyObjectives.filter((o) => o.done).length,
        totalPrCount: allPrs.length,
        totalMergedPrCount: allPrs.filter((p) => p.state === "merged").length,
        totalEvidenceCount: allEvidences.length,
        totalOpenFollowupCount: allOpenFollowups.length,
      };

      const resolveObjectiveId = (cluster: (typeof clusters)[number]): string | null => {
        const raw = cluster.root
          ?? cluster.avatarObjectiveId
          ?? (cluster.row?.fold && cluster.row.fold.length > 0 ? cluster.row.fold[0] : undefined)
          ?? (cluster.id.startsWith("objective:") ? cluster.id : undefined);
        if (!raw) return null;
        return raw.startsWith("objective:") ? raw.slice("objective:".length) : raw;
      };

      const seenCompletedObjectiveIds = new Set<string>();
      for (const cluster of clusters) {
        if (cluster.row?.commodore) continue;
        const ownerActor = cluster.commodoreId ? commodoreActorById.get(cluster.commodoreId) : undefined;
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
          title: cluster.title,
          commodoreId: cluster.commodoreId ?? null,
          commodoreActorId: ownerActor?.id ?? null,
          commodoreName: ownerActor?.name ?? getWorldT(activeLocale())("theWorld.role.commodore"),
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

      // 보관된 완료 목표(`/finished`)도 완료 보고 목록에 통합해 일보·우체통·전과관이 일관되게 소비하도록 한다.
      for (const item of trophyObjectives) {
        if (!item.done || seenCompletedObjectiveIds.has(item.objectiveId)) continue;
        seenCompletedObjectiveIds.add(item.objectiveId);
        completedMissions.push({
          id: `objective:${item.objectiveId}`,
          objectiveId: item.objectiveId,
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
          prCount: item.prs.length,
          mergedPrCount: item.prs.filter((p) => p.state === "merged").length,
          openPrCount: item.prs.filter((p) => p.state === "open").length,
          evidenceCount: item.evidences.length,
          openFollowupCount: item.openFollowups.length,
        });
      }

      reviewMissions.sort((a, b) => b.activityAt - a.activityAt);
      activeMissions.sort((a, b) => b.activityAt - a.activityAt);
      dormantMissions.sort((a, b) => b.activityAt - a.activityAt);
      completedMissions.sort((a, b) => (b.doneAt ?? b.activityAt) - (a.doneAt ?? a.activityAt));

      const cappedCompleted = completedMissions.length > 30 ? completedMissions.slice(0, 30) : completedMissions;
      const totalUrgentCount = asks.length + pendingApprovals.length + reviewMissions.length;

      return {
        asks,
        pendingApprovalsCount: pendingApprovals.length,
        pendingApprovals,
        reviewMissions,
        activeMissions,
        dormantMissions,
        completedMissions: cappedCompleted,
        totalUrgentCount,
        trophyHall,
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- asksKey·approvalVer·approvalDescKey·finishedKey가 외부 스토어 변화를 반영한다.
    }, [actors, activeServer, asksKey, approvalVer, approvalDescKey, commodoreList, clusters, liveObjectives, finishedKey]);
  };
}
