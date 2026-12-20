import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  isTaskVisibleByDefault,
  type AdmiralActivityItem,
  type AdmiralCommodoreObjectiveSummary,
  type AdmiralDelegation,
  type AdmiralDelegationEvidence,
  type AdmiralDelegationStatus,
  type AdmiralOpenAsk,
  type AdmiralStarStatus,
  type AdmiralTask,
  type AdmiralTranscriptEntry,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { commodoreAvatarKey, type MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { useConsoleState } from "../../../core/client/src/hooks/use-store.js";
import { getT as getConsoleT } from "../../../core/client/src/i18n/index.js";
import { stripMarkdownToPlainText } from "../../execution/client/agent/chat/group/commander-flow-virtual.js";
import { resolveObjectiveActivity, resolveObjectiveMarkVisual } from "../../execution/client/objective-activity.js";
import { getIdleArrivalIds, subscribeIdleArrival } from "../../execution/client/objective-marks.js";
import { openObjectiveDetail } from "../../objectives/client/unified-detail-nav.js";
import {
  findFinishedObjective,
  finishedObjectivesRevision,
  subscribeFinishedObjectivesStore,
  useAllObjectives,
} from "../../objectives/client/objectives-state.js";
import { KeyedAvatar } from "../../workspace/client/avatars.js";
import { commanderObjectiveId, useClusterIndex } from "../../workspace/client/objective-clusters.js";
import {
  ClusterRowProgressRing,
  COMPACT_STATUS_CHIP_KEY,
  CompactObjectiveStatusChip,
  SideBarClusterRow,
  type CompactObjectiveTone,
  type SideBarEntry,
  type SideBarRowItem,
} from "../../workspace/client/sidebar/side-bar-cluster-row.js";
import { SidebarToolUseTitle } from "../../workspace/client/sidebar/tool-use-title.js";
import {
  CommandBoardSheetFrame,
  FoldSection,
} from "../../workspace/client/command-board/command-board-card-sheet.js";
import { BriefMarkdown } from "@fleet-console/markdown/brief";
import { openCommodoreConversation } from "../../commodore/client/commodore-conversation-nav.js";
import { openTaskforce, TaskforceStack } from "../../commodore/client/taskforce/taskforce.js";
import { useTaskforces } from "../../commodore/client/taskforce/state.js";
import {
  CloseGlyph,
  FilterGlyph,
  ObjectivePanelShell,
  SearchGlyph,
} from "../../commodore/client/commodore-objective-panel.js";
import { useObjectivePanelDrawerMode } from "../../commodore/client/commodore-objective-panel-store.js";
import { ObjectiveStatusSection } from "../../commodore/client/objective-status-section.js";
import { admiralAccent } from "./admiral-accent.js";
import { useAdmiralNavigation } from "./admiral-nav-context.js";
import {
  acknowledgeAdmiral,
  cacheAdmiralHistoryEntry,
  hasUnacknowledgedTasks,
  toggleAdmiralTaskExpanded,
  closeAdmiralRailDrawer,
  fetchAdmiralTaskHistory,
  focusAdmiralAsk,
  isAdmiralRailVisible,
  fetchAdmiralTaskSources,
  nextAdmiralTaskExpiryDelayMs,
  openAdmiralRailOverview,
  openAdmiralTaskDetail,
  setAdmiralRailOpen,
  setAdmiralSteerQuote,
  useAdmiralSnapshot,
} from "./admiral-state.js";
import { formatAdmiralRelativeTime, getAdmiralT, type AdmiralLanguage } from "./i18n.js";
import { delegationObjectives } from "./openui-ports.js";

export interface AdmiralActivityPanelProps {
  readonly language: AdmiralLanguage;
  /** 호스트 드로어(예: 더 월드 좌측 `WorldPanelModal`) 내부 슬라이드 오버레이로 임베드될 때의 열림 상태. */
  readonly embeddedOpen?: boolean | undefined;
  /** 임베드 모드에서 닫기/드릴다운/결정 포커스 시 호스트 슬라이드를 닫기 위한 콜백. */
  readonly onEmbeddedClose?: (() => void) | undefined;
}

type ActivityFilter = "all" | "attention" | "active" | "recent";
type ActivitySectionKey = "attention" | "active" | "recent";

export function resolveStarStatusPhrase(
  star: AdmiralStarStatus | undefined,
  runPhase: string | undefined,
  language: AdmiralLanguage,
): string {
  const t = getAdmiralT(language);
  const state = star?.state ?? "idle";
  if (state === "attention") {
    if (star?.reason === "admiral_turn_error") return t("admiral.star.attentionError");
    const count = Math.max(1, star?.attentionCount ?? 1);
    return t("admiral.star.attention", { n: count });
  }
  if (state === "working") {
    const active = star?.activeTasks ?? 0;
    if (active > 1) return t("admiral.star.workingTasks", { n: active });
    if (active === 1) return t("admiral.star.workingSingle");
    if (runPhase === "turn") return t("admiral.star.working");
    return t("admiral.star.workingSynthesizing");
  }
  if (state === "complete") {
    return t("admiral.star.complete");
  }
  return t("admiral.star.idle");
}

function delegationStatusLabel(status: AdmiralDelegationStatus, language: AdmiralLanguage): string {
  const t = getAdmiralT(language);
  switch (status) {
    case "queued": return t("admiral.status.queued");
    case "working": return t("admiral.status.working");
    case "waiting_input": return t("admiral.status.waiting_input");
    case "completed": return t("admiral.status.completed");
    case "failed": return t("admiral.status.failed");
    case "cancelled": return t("admiral.status.cancelled");
  }
}

function attentionLabel(reason: string | null, language: AdmiralLanguage) {
  const t = getAdmiralT(language);
  switch (reason) {
    case "commodore_unavailable": return t("admiral.rail.commodoreUnavailable");
    case "taskforce_unavailable": return t("admiral.rail.taskforceUnavailable");
    case "taskforce_chain_paused": return t("admiral.rail.taskforceChainPaused");
    case "taskforce_delivery_failed": return t("admiral.rail.taskforceDeliveryFailed");
    case "objective_unavailable": return t("admiral.rail.objectiveUnavailable");
    case "objective_archived": return t("admiral.rail.objectiveArchived");
    case "commodore_turn_failed": return t("admiral.rail.turnFailed");
    case "commodore_undelivered": return t("admiral.rail.undelivered");
    default: return reason;
  }
}

function taskStatusLabel(task: AdmiralTask, language: AdmiralLanguage): string {
  const t = getAdmiralT(language);
  return t(`admiral.rail.taskStatus.${task.status}`);
}

function isExcludedDelegation(delegation: AdmiralDelegation): boolean {
  return delegation.excludedAt !== undefined;
}

function isAttentionDelegation(delegation: AdmiralDelegation): boolean {
  if (isExcludedDelegation(delegation)) return false;
  return delegation.needsAttention
    || delegation.status === "waiting_input"
    || (delegation.status === "failed" && !delegation.recoveredBy)
    || (delegation.openAsks?.length ?? 0) > 0;
}

const DELEGATION_STATUS_RANK: Readonly<Record<AdmiralDelegationStatus, number>> = {
  waiting_input: 5,
  failed: 4,
  working: 3,
  queued: 2,
  completed: 0,
  cancelled: 1,
};

type LiveObjective = ReturnType<typeof useAllObjectives>[number];

export interface ResolvedTaskObjective {
  readonly objectiveId: string;
  readonly commodoreId?: string;
  readonly title: string | null;
  readonly status: "open" | "done" | "archived";
  readonly missionsDone: number;
  readonly missionsTotal: number;
  readonly updatedAt: number;
}

export interface TaskOpenAskRef {
  readonly delegationId: string;
  readonly commodoreId: string;
  readonly commodoreAlias: string;
  readonly taskforceName?: string;
  readonly ask: AdmiralOpenAsk;
}

export interface TaskDelegationResult {
  readonly delegationId: string;
  readonly summary: string | null;
  readonly latestReply: string | null;
  readonly attentionReason: string | null;
  readonly status: AdmiralDelegationStatus;
  readonly recovered: boolean;
  readonly excluded: boolean;
  readonly excludedAt?: number;
  readonly excludedByMessageSeq?: number;
  readonly hasObjectives: boolean;
  readonly at: number;
}

export interface TaskCommodoreBranch {
  readonly targetKind: "commodore" | "taskforce";
  readonly taskforceId?: string;
  readonly taskforceMemberIds?: readonly string[];
  readonly commodoreId: string;
  readonly commodoreAlias: string;
  readonly delegations: readonly AdmiralDelegation[];
  readonly status: AdmiralDelegationStatus;
  readonly recovered: boolean;
  readonly allExcluded: boolean;
  readonly needsAttention: boolean;
  readonly attentionReason: string | null;
  readonly openAsks: readonly TaskOpenAskRef[];
  readonly objectives: readonly ResolvedTaskObjective[];
  readonly directSummary: string | null;
  readonly latestReply: string | null;
  readonly results: readonly TaskDelegationResult[];
  readonly evidence: readonly AdmiralDelegationEvidence[];
}

export type ResolvedSourceMessage =
  | { readonly seq: number; readonly kind: "resolved"; readonly text: string; readonly at: number }
  | { readonly seq: number; readonly kind: "cleared" }
  | { readonly seq: number; readonly kind: "unloaded" };

function resolveObjectiveSummary(
  base: {
    readonly objectiveId: string;
    readonly commodoreId?: string;
    readonly title: string | null;
    readonly status?: "open" | "done" | "archived";
    readonly missionsDone?: number;
    readonly missionsTotal?: number;
    readonly updatedAt?: number;
  },
  commodoreObjectiveMap: ReadonlyMap<string, AdmiralCommodoreObjectiveSummary>,
  liveObjectivesById: ReadonlyMap<string, LiveObjective>,
): ResolvedTaskObjective {
  const live = liveObjectivesById.get(base.objectiveId) ?? findFinishedObjective(base.objectiveId);
  const summary = commodoreObjectiveMap.get(base.objectiveId);
  const ownerId = live?.commodoreId ?? base.commodoreId ?? summary?.commodoreId;
  if (live) {
    const missionsTotal = Array.isArray(live.missions) ? live.missions.length : 0;
    const missionsDone = Array.isArray(live.missions) ? live.missions.filter((m) => Boolean(m.done)).length : 0;
    const status: "open" | "done" | "archived" = live.done
      ? "done"
      : live.archived
        ? "archived"
        : "open";
    return {
      objectiveId: base.objectiveId,
      ...(ownerId ? { commodoreId: ownerId } : {}),
      title: live.title?.trim() || base.title || summary?.title?.trim() || null,
      status,
      missionsDone,
      missionsTotal,
      updatedAt: Math.max(base.updatedAt ?? 0, summary?.updatedAt ?? 0),
    };
  }
  const status = summary?.status ?? base.status ?? "open";
  const missionsTotal = summary?.missionsTotal ?? base.missionsTotal ?? 0;
  const missionsDone = summary?.missionsDone ?? base.missionsDone ?? 0;
  return {
    objectiveId: base.objectiveId,
    ...(ownerId ? { commodoreId: ownerId } : {}),
    title: summary?.title?.trim() || base.title || null,
    status,
    missionsDone,
    missionsTotal,
    updatedAt: Math.max(base.updatedAt ?? 0, summary?.updatedAt ?? 0),
  };
}

/**
 * 태스크의 `delegationIds`를 기준으로 사령관별 분기를 조립한다.
 * 동일 사령관 아래 여러 위임이 같은 목표를 가리켜도 `objectiveId` 단위로 중복을 제거하고
 * 라이브 목표 진행률을 반영한다.
 */
export function buildTaskCommodoreBranches(
  task: AdmiralTask,
  delegationsById: ReadonlyMap<string, AdmiralDelegation>,
  commodoreObjectiveMap: ReadonlyMap<string, AdmiralCommodoreObjectiveSummary>,
  liveObjectivesById: ReadonlyMap<string, LiveObjective>,
): readonly TaskCommodoreBranch[] {
  const grouped = new Map<string, AdmiralDelegation[]>();
  const seenDelegations = new Set<string>();
  for (const delegationId of task.delegationIds) {
    if (seenDelegations.has(delegationId)) continue;
    seenDelegations.add(delegationId);
    const delegation = delegationsById.get(delegationId);
    if (!delegation) continue;
    const list = grouped.get(delegation.commodoreId);
    if (list) list.push(delegation);
    else grouped.set(delegation.commodoreId, [delegation]);
  }

  const branches: TaskCommodoreBranch[] = [];
  for (const [commodoreId, list] of grouped) {
    const first = list[0]!;
    const activeList = list.filter((d) => !isExcludedDelegation(d));
    const allExcluded = activeList.length === 0;
    const effectiveStatusOf = (d: AdmiralDelegation): AdmiralDelegationStatus => (
      d.status === "failed" && d.recoveredBy ? "completed" : d.status
    );
    let status: AdmiralDelegationStatus = allExcluded ? "cancelled" : effectiveStatusOf(activeList[0]!);
    let recovered = !allExcluded && Boolean(activeList[0]!.recoveredBy);
    let needsAttention = false;
    let attentionReason: string | null = null;
    let directSummary: string | null = null;
    let directSummaryAt = -1;
    let latestReply: string | null = null;
    let latestReplyAt = -1;

    const askSeen = new Set<string>();
    const openAsks: TaskOpenAskRef[] = [];
    const objectivesById = new Map<string, ResolvedTaskObjective>();
    const evidenceSeen = new Set<string>();
    const evidence: AdmiralDelegationEvidence[] = [];
    const results: TaskDelegationResult[] = [];
    const seenResultCopy = new Set<string>();

    for (const delegation of list) {
      const excluded = isExcludedDelegation(delegation);
      const effectiveStatus = effectiveStatusOf(delegation);

      if (!excluded) {
        if (DELEGATION_STATUS_RANK[effectiveStatus] > DELEGATION_STATUS_RANK[status]) {
          status = effectiveStatus;
        }
        if (delegation.recoveredBy) recovered = true;
        if (isAttentionDelegation(delegation)) {
          needsAttention = true;
          if (!attentionReason && delegation.attentionReason?.trim()) {
            attentionReason = delegation.attentionReason.trim();
          }
        }

        for (const ask of delegation.openAsks ?? []) {
          if (askSeen.has(ask.id)) continue;
          askSeen.add(ask.id);
          openAsks.push({
            delegationId: delegation.id,
            commodoreId: ask.commodoreId ?? delegation.commodoreId,
            commodoreAlias: ask.commodoreAlias ?? delegation.commodoreAlias,
            ...(delegation.targetKind === "taskforce" ? { taskforceName: delegation.taskforceName ?? delegation.commodoreAlias } : {}),
            ask,
          });
        }
      }

      const delObjectives = delegationObjectives(delegation);
      for (const obj of delObjectives) {
        const resolved = resolveObjectiveSummary(obj, commodoreObjectiveMap, liveObjectivesById);
        const existing = objectivesById.get(obj.objectiveId);
        if (!existing || resolved.updatedAt >= existing.updatedAt) {
          objectivesById.set(obj.objectiveId, {
            ...resolved,
            title: resolved.title ?? existing?.title ?? null,
          });
        }
      }

      const summaryCandidate = delegation.summary?.trim() || null;
      const summaryTs = delegation.completedAt ?? delegation.updatedAt;
      const replyCandidate = delegation.latestReply?.trim() || null;
      const replyTs = delegation.latestReplyAt ?? delegation.updatedAt;

      if (!excluded) {
        if (summaryCandidate && summaryTs >= directSummaryAt) {
          directSummary = summaryCandidate;
          directSummaryAt = summaryTs;
        }
        if (replyCandidate && replyTs >= latestReplyAt) {
          latestReply = replyCandidate;
          latestReplyAt = replyTs;
        }
      }

      const delAttentionReason = delegation.attentionReason?.trim() || null;
      if (excluded || summaryCandidate || replyCandidate || delAttentionReason) {
        const dedupKey = `${excluded ? "ex" : "in"}\u0000${delegation.excludedByMessageSeq ?? ""}\u0000${summaryCandidate ?? ""}\u0000${replyCandidate ?? ""}\u0000${delAttentionReason ?? ""}`;
        if (!seenResultCopy.has(dedupKey)) {
          seenResultCopy.add(dedupKey);
          results.push({
            delegationId: delegation.id,
            summary: summaryCandidate,
            latestReply: replyCandidate && replyCandidate !== summaryCandidate ? replyCandidate : null,
            attentionReason: delAttentionReason,
            status: effectiveStatus,
            recovered: Boolean(delegation.recoveredBy),
            excluded,
            ...(delegation.excludedAt !== undefined ? { excludedAt: delegation.excludedAt } : {}),
            ...(delegation.excludedByMessageSeq !== undefined ? { excludedByMessageSeq: delegation.excludedByMessageSeq } : {}),
            hasObjectives: delObjectives.length > 0,
            at: summaryTs,
          });
        }
      }

      for (const ev of delegation.evidence ?? []) {
        const key = `${ev.kind}:${ev.objectiveId ?? ""}:${ev.commodoreId ?? ""}:${ev.label}:${ev.detail ?? ""}`;
        if (evidenceSeen.has(key)) continue;
        evidenceSeen.add(key);
        evidence.push(ev);
      }
    }

    const isTaskforce = first.targetKind === "taskforce" && Boolean(first.taskforceId);
    const taskforceMemberIds = list.find((d) => d.taskforceMemberIds?.length)?.taskforceMemberIds;
    branches.push({
      targetKind: isTaskforce ? "taskforce" : "commodore",
      ...(isTaskforce && first.taskforceId ? { taskforceId: first.taskforceId } : {}),
      ...(taskforceMemberIds ? { taskforceMemberIds } : {}),
      commodoreId,
      commodoreAlias: isTaskforce ? (first.taskforceName ?? first.commodoreAlias) : first.commodoreAlias,
      delegations: list,
      status,
      recovered,
      allExcluded,
      needsAttention: needsAttention || openAsks.length > 0,
      attentionReason,
      openAsks,
      objectives: [...objectivesById.values()],
      directSummary,
      latestReply,
      results,
      evidence,
    });
  }

  return branches;
}

export function resolveTaskSourceMessages(
  sourceMessageSeqs: readonly number[],
  transcript: readonly AdmiralTranscriptEntry[],
  clearedThrough: number,
): readonly ResolvedSourceMessage[] {
  const uniqueSeqs = [...new Set(sourceMessageSeqs)].sort((a, b) => a - b);
  const bySeq = new Map<number, Extract<AdmiralTranscriptEntry, { readonly kind: "message" }>>();
  for (const entry of transcript) {
    if (entry.kind === "message" && entry.seq > clearedThrough) {
      bySeq.set(entry.seq, entry);
    }
  }
  return uniqueSeqs.map((seq) => {
    if (seq <= clearedThrough) {
      return { seq, kind: "cleared" } as const;
    }
    const found = bySeq.get(seq);
    if (found) {
      return { seq, kind: "resolved", text: found.text, at: found.at } as const;
    }
    return { seq, kind: "unloaded" } as const;
  });
}

function isAttentionTask(task: AdmiralTask, branches: readonly TaskCommodoreBranch[]): boolean {
  if (task.status === "attention") return true;
  return branches.some((branch) => branch.needsAttention || branch.openAsks.length > 0);
}

// 위임 결과의 실제 문구를 사용한다. PR 링크나 작업 제목만으로 병합을 추정하지 않는다.
function taskConclusion(branches: readonly TaskCommodoreBranch[], language: AdmiralLanguage): string {
  const latest = branches.flatMap((branch) => branch.results)
    .filter((result) => !result.excluded && !result.recovered && result.status === "completed")
    .sort((a, b) => b.at - a.at)[0];
  const report = latest?.summary || latest?.latestReply || "";
  const lines = stripMarkdownToPlainText(report)
    .split(/\n| · /).map((line) => line.trim()).filter(Boolean);
  return lines.find((line) => /병합|머지|변경\s*없|\bmerged?\b|\bno changes?\b/i.test(line))
    ?? lines[0] ?? getAdmiralT(language)("admiral.rail.taskStatus.completed");
}

function taskDotClass(task: AdmiralTask, attention: boolean, branches: readonly TaskCommodoreBranch[]): string {
  if (attention) {
    const hasFailed = branches.some((b) => !b.allExcluded && b.status === "failed" && !b.recovered);
    return hasFailed ? "is-failed" : "is-attention";
  }
  if (task.status === "completed") return "is-complete";
  if (task.status === "cancelled" || task.status === "closed") return "is-cancelled";
  return "is-working";
}

function branchMongleState(branch: TaskCommodoreBranch): MongleState {
  if (branch.allExcluded || branch.status === "cancelled") return "ended";
  if (branch.status === "failed" && !branch.recovered) return "error";
  if (branch.needsAttention || branch.openAsks.length > 0 || branch.status === "waiting_input") return "decision";
  if (branch.status === "working" || branch.status === "queued") return "running";
  return "idle";
}

function fallbackObjectiveTone(status: ResolvedTaskObjective["status"]): CompactObjectiveTone {
  if (status === "done") return "done";
  if (status === "archived") return "idle";
  return "running";
}

/**
 * 제독 활동 트리·상세 시트의 목표 한 줄.
 * 좌측 사이드바 컴팩트 목표 행(`SideBarClusterRow`, `compactObjective`, `showCommanderAvatar={false}`)과
 * 같은 형식(상태 칩 · 제목/도구 사용 표시 · 우측 분수 + 원형 진행 링)을 유지하며,
 * 라이브 클러스터가 없는 완료·보관·과거 기록 목표에서도 같은 부품과 레이아웃으로 표현한다.
 */
function AdmiralCompactObjectiveRow({
  objective,
  liveItem,
  language,
  onOpen,
}: {
  readonly objective: ResolvedTaskObjective;
  readonly liveItem: SideBarRowItem | null;
  readonly language: AdmiralLanguage;
  readonly onOpen: () => void;
}) {
  const admiralT = getAdmiralT(language);
  const consoleT = getConsoleT(language);
  const handleFocus = useCallback(() => {
    onOpen();
  }, [onOpen]);

  if (liveItem) {
    return (
      <ol className="admiral-objective-row-list side-bar-group-chips">
        <SideBarClusterRow
          item={liveItem}
          selected={false}
          showCommanderAvatar={false}
          compactObjective
          onFocus={handleFocus}
        />
      </ol>
    );
  }

  const title = objective.title || admiralT("admiral.rail.action.openObjective");
  const tone = fallbackObjectiveTone(objective.status);
  const chipLabel = objective.status === "archived"
    ? admiralT("admiral.rail.objectiveChip.archived")
    : consoleT(COMPACT_STATUS_CHIP_KEY[tone]);
  const progress = objective.missionsTotal > 0
    ? { done: objective.missionsDone, total: objective.missionsTotal }
    : null;
  const ariaLabel = [
    title,
    chipLabel,
    progress ? `${progress.done}/${progress.total}` : "",
  ].filter(Boolean).join(", ");

  return (
    <ol className="admiral-objective-row-list side-bar-group-chips">
      <li
        className="side-bar-cluster-row side-bar-cluster-row--conversation side-bar-cluster-row--compact-objective"
        data-cluster-row-id={objective.objectiveId}
        data-compact-tone={tone}
        onClick={(event) => {
          if ((event.target as Element).closest("button, input, a")) return;
          onOpen();
        }}
      >
        <button
          type="button"
          className="side-bar-cluster-row-main"
          aria-label={ariaLabel}
          onClick={onOpen}
        >
          <span className="side-bar-cluster-row-head">
            <CompactObjectiveStatusChip tone={tone} label={chipLabel} />
            <span className="side-bar-cluster-row-title-slot">
              <SidebarToolUseTitle
                text={title}
                toolUsing={false}
                titleClassName="side-bar-cluster-row-title"
              />
            </span>
          </span>
        </button>
        <span className="side-bar-cluster-row-aside" aria-hidden="true">
          {progress ? (
            <span className="side-bar-cluster-row-progress-static">
              <ClusterRowProgressRing progress={progress} />
            </span>
          ) : null}
        </span>
      </li>
    </ol>
  );
}

function activityLabel(item: AdmiralActivityItem, language: AdmiralLanguage) {
  const t = getAdmiralT(language);
  switch (item.kind) {
    case "delegation_created": return t("admiral.rail.delegated");
    case "commodore_reply": return t("admiral.rail.replied");
    case "commodore_ask": return t("admiral.status.waiting_input");
    case "objective_update": return t("admiral.rail.objectiveUpdated");
    case "turn_started": return t("admiral.status.working");
    case "turn_completed":
    case "delegation_completed": return t("admiral.status.completed");
    case "turn_error": return t("admiral.status.failed");
    default: return item.status ? delegationStatusLabel(item.status, language)
      : t(item.kind === "delegation_attention" ? "admiral.rail.taskStatus.attention" : "admiral.rail.updated");
  }
}

function activityTitle(item: AdmiralActivityItem, language: AdmiralLanguage) {
  const name = item.kind === "objective_update" ? item.objectiveTitle : item.commodoreAlias;
  return [name, activityLabel(item, language)].filter(Boolean).join(" · ");
}

interface MergedActivityRow extends AdmiralActivityItem {
  readonly count: number;
}

function mergeRepeatedActivity(items: readonly AdmiralActivityItem[]): readonly MergedActivityRow[] {
  const merged: MergedActivityRow[] = [];
  for (const item of items) {
    const prev = merged.at(-1);
    const repeated = prev && prev.kind === item.kind && prev.status === item.status
      && prev.delegationId === item.delegationId && prev.objectiveId === item.objectiveId
      && prev.commodoreId === item.commodoreId && prev.title === item.title;
    if (repeated) merged.pop();
    merged.push({ ...item, count: repeated ? prev.count + 1 : 1 });
  }
  return merged;
}

/** 근거에는 목표 결과와 최근 응답의 앞 400자가 다시 들어온다. 원본과 제외 이력은 보존한다. */
function branchDetail(branch: TaskCommodoreBranch, description: string) {
  const titles = branch.objectives.flatMap((obj) => obj.title ? [obj.title] : []);
  const singleTitle = branch.objectives.length === 1 ? titles[0] : null;
  const seen = new Set([description.trim(), ...titles, ...branch.openAsks.flatMap(({ ask }) => [ask.reason, ask.questions[0]?.text])]);
  function unique(text: string | null) {
    if (!text || seen.has(text)) return null;
    seen.add(text);
    return text;
  }
  const attentionReason = unique(branch.attentionReason);
  const results = branch.results.flatMap((result) => {
    if (result.excluded) return [result];
    // 여러 목표의 결과는 각각 어느 목표에 속하는지 알 수 있도록 제목을 유지한다.
    const summary = unique(singleTitle && result.summary?.startsWith(singleTitle + " · ")
      ? result.summary.slice(singleTitle.length + 3) : result.summary);
    const latestReply = unique(result.latestReply);
    const reason = unique(result.attentionReason);
    return summary || latestReply || reason ? [{ ...result, summary, latestReply, attentionReason: reason }] : [];
  });

  const objectiveIds = new Set(branch.objectives.map((obj) => obj.objectiveId));
  const copy = branch.results.flatMap((r) => [r.summary, r.latestReply]).filter((text): text is string => !!text);
  const parts = copy.flatMap((text) => text.split(/\n| · /));
  const replyPreviews = new Set(copy.map((text) => text.slice(0, 400).trim()));
  const evidence = branch.evidence.flatMap((ev) => {
    const target = ev.commodoreId ?? branch.commodoreId;
    const linked = ev.objectiveId
      ? objectiveIds.has(ev.objectiveId)
      : (Boolean(ev.taskforceId) && ev.taskforceId === branch.taskforceId) || target === branch.commodoreId;
    if (ev.objectiveId) objectiveIds.add(ev.objectiveId);
    let detail = ev.detail?.trim();
    if (ev.kind === "objective" && detail) {
      // 목표 요약은 제목·기록·결과 순서, 근거는 상태·결과·기록 순서다.
      const fields = detail.replace(/^(?:open|done|archived)(?: · |$)/, "").split(" · ");
      detail = fields.filter((field, i) => {
        if (parts.includes(field) || titles.includes(field)) return false;
        const clipped = ev.detail?.length === 400 && i === fields.length - 1;
        return !clipped || !parts.some((part) => part.startsWith(field));
      }).join(" · ");
    }
    if (ev.kind === "commodore_reply" && detail) {
      const replyDetail = detail;
      if (replyPreviews.has(replyDetail) || copy.some((text) => text.includes(replyDetail))) detail = "";
    }
    const label = !linked ? ev.label : ev.kind === "note" ? unique(ev.label) : null;
    const body = unique(detail || null);
    return label || body ? [{ ...ev, label, detail: body, linked, target }] : [];
  });
  return { attentionReason, results, evidence };
}

const ActivityTabGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 8.5h2.7l1.6-4.2 2.4 7.4 1.7-3.2H14" />
  </svg>
);

const RowChevronGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m6 4.2 4 3.8-4 3.8" />
  </svg>
);

const SourceQuoteGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 4.5h10v7H6.5L3 13.5v-9Z" />
  </svg>
);

const TimelineGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="8" cy="8" r="5.5" />
    <path d="M8 5v3l2.2 1.3" />
  </svg>
);

const ObjectiveGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="8" cy="8" r="5.5" />
    <circle cx="8" cy="8" r="2.2" />
  </svg>
);

const AskGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="8" cy="8" r="5.5" />
    <path d="M8 5.2v3.3M8 11h.01" />
  </svg>
);

function ReplyGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="9 14 4 9 9 4" />
      <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
    </svg>
  );
}

function ExternalGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6.5 3.5h6v6M12.5 3.5 5.5 10.5M3.5 6.5v6h6" />
    </svg>
  );
}

function AdmiralTaskDetailSheet({
  task,
  branches,
  liveObjectiveRowsById,
  sourceMessages,
  timeline,
  language,
  onClose,
  onOpenObjective,
  onSteerTask,
  onSteerDelegation,
  onDecide,
}: {
  readonly task: AdmiralTask;
  readonly branches: readonly TaskCommodoreBranch[];
  readonly liveObjectiveRowsById: ReadonlyMap<string, SideBarRowItem>;
  readonly sourceMessages: readonly ResolvedSourceMessage[];
  readonly timeline: readonly MergedActivityRow[];
  readonly language: AdmiralLanguage;
  readonly onClose: () => void;
  readonly onOpenObjective: (objectiveId: string, commodoreId: string) => void;
  readonly onSteerTask: () => void;
  readonly onSteerDelegation: (delegation: AdmiralDelegation) => void;
  readonly onDecide: (delegationId: string, askId: string) => void;
}) {
  const t = getAdmiralT(language);
  const nav = useAdmiralNavigation();
  const [sectionsOpen, setSectionsOpen] = useState<Readonly<Record<string, boolean>>>({
    asks: true,
    delegations: true,
    source: false,
    timeline: false,
  });
  const toggleSection = (key: string) => {
    setSectionsOpen((prev) => ({ ...prev, [key]: !(prev[key] ?? true) }));
  };

  const allAsks = useMemo(
    () => branches.flatMap((branch) => branch.openAsks),
    [branches],
  );
  const totalObjectives = useMemo(
    () => branches.reduce((acc, branch) => acc + branch.objectives.length, 0),
    [branches],
  );
  const noneLabel = language === "ko" ? "없음" : "None";
  const statusText = taskStatusLabel(task, language);
  const commodoreBranchCount = branches.filter((b) => b.targetKind !== "taskforce").length;
  const taskforceBranchCount = branches.filter((b) => b.targetKind === "taskforce").length;
  const commodoreText = commodoreBranchCount === 1
    ? t("admiral.rail.commodoreCountOne")
    : commodoreBranchCount > 1
      ? t("admiral.rail.commodoreCount", { n: commodoreBranchCount })
      : null;
  const taskforceText = taskforceBranchCount === 1
    ? t("admiral.rail.taskforceCountOne")
    : taskforceBranchCount > 1
      ? t("admiral.rail.taskforceCount", { n: taskforceBranchCount })
      : null;
  const metaParts = [
    statusText,
    task.archivedAt !== undefined ? t("admiral.rail.archivedTag") : null,
    commodoreText,
    taskforceText,
    totalObjectives === 1 ? t("admiral.rail.objectiveCountOne")
      : totalObjectives > 0 ? t("admiral.rail.objectiveCount", { n: totalObjectives }) : null,
    formatAdmiralRelativeTime(task.completedAt ?? task.updatedAt, language),
  ].filter(Boolean);

  // 원문만 별도로 읽어 대화의 스크롤 위치와 이전 페이지 커서를 유지한다.
  const [sources, setSources] = useState<readonly AdmiralTranscriptEntry[]>([]);
  const [more, setMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const loadSources = async () => {
    setLoading(true);
    setError(false);
    try {
      const page = await fetchAdmiralTaskSources(task.id, sources[0]?.seq);
      setSources((items) => [...page.entries, ...items]);
      setMore(page.hasMore);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  };
  const retrieved = new Map(sources.map((item) => [item.seq, item]));
  const hasClearedSource = sourceMessages.some((item) => item.kind === "cleared");
  const hasUnloadedSource = sourceMessages.some((item) => item.kind === "unloaded" && !retrieved.has(item.seq));
  const resolvedSources = sourceMessages.flatMap((item) => {
    if (item.kind === "resolved") return [item];
    const entry = retrieved.get(item.seq);
    return item.kind === "unloaded" && entry?.kind === "message"
      ? [{ seq: entry.seq, text: entry.text, at: entry.at }] : [];
  });
  const excludedSourceSeqs = useMemo(() => {
    const set = new Set<number>();
    for (const branch of branches) {
      for (const res of branch.results) {
        if (res.excluded && res.excludedByMessageSeq !== undefined) {
          set.add(res.excludedByMessageSeq);
        }
      }
    }
    return set;
  }, [branches]);
  const sourceList = useRef<HTMLDivElement>(null);
  const [sourceTarget, setSourceTarget] = useState<number | null>(null);
  const revealSourceSeq = (seq: number) => {
    setSourceTarget(seq);
    setSectionsOpen((prev) => ({ ...prev, source: true }));
    const missing = sourceMessages.some((item) => item.seq === seq && item.kind === "unloaded" && !retrieved.has(seq));
    if (missing && more && !loading) {
      void loadSources();
    }
  };
  useEffect(() => {
    if (sourceTarget === null || !sectionsOpen.source || loading) return;
    const frame = window.requestAnimationFrame(() => {
      const source = sourceList.current?.querySelector(`[data-source-seq="${sourceTarget}"]`);
      (source ?? sourceList.current)?.scrollIntoView?.({ block: "nearest" });
      if (source) setSourceTarget(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [sourceTarget, sectionsOpen.source, loading]);

  return (
    <CommandBoardSheetFrame
      sheetId={`task:${task.id}`}
      detailHost="admiral"
      title={`${task.emoji} ${task.title}`.trim()}
      backLabel={t("admiral.rail.backAria")}
      backTitle={t("admiral.rail.backAria")}
      onClose={onClose}
      testId="admiral-activity-detail"
      topbarActions={(
        <div className="admiral-detail-topbar-actions">
          <button
            type="button"
            className="command-board-link-btn"
            data-testid="admiral-detail-steer-btn"
            title={t("admiral.rail.action.steer")}
            onClick={onSteerTask}
          >
            <ReplyGlyph />
            <span>{t("admiral.rail.action.adjustTask")}</span>
          </button>
        </div>
      )}
    >
      <div className="command-board-sheet-body">
        <div className="command-board-sheet-columns" data-detail-scroll="">
          <aside className="command-board-sheet-context">
            <div className="command-board-sheet-summary">
              <div className="command-board-sheet-context-head">
                <span className="command-board-sheet-context-meta">
                  {metaParts.join(" · ")}
                </span>
              </div>
            </div>
          </aside>

          <div className="command-board-sheet-main admiral-detail-main">
            {task.description.trim() && task.description.trim() !== task.title.trim() ? (
              <BriefMarkdown
                text={task.description}
                role="group"
                aria-label={t("admiral.rail.summaryHeading")}
                className="admiral-detail-summary"
                data-testid="admiral-task-summary-text"
              />
            ) : null}

            {allAsks.length > 0 ? (
              <FoldSection
                section="asks"
                glyph={<AskGlyph />}
                title={t("admiral.rail.asksHeading")}
                meta={<span className="command-board-sheet-sec-meta">{allAsks.length}</span>}
                empty={false}
                noneLabel={noneLabel}
                open={sectionsOpen.asks ?? true}
                onToggle={() => toggleSection("asks")}
              >
                <ul className="admiral-sheet-list" data-testid="admiral-detail-asks-list">
                  {allAsks.map(({ delegationId, commodoreAlias, taskforceName, ask }) => (
                    <li key={`${delegationId}:${ask.id}`} className="admiral-sheet-item">
                      <div className="admiral-sheet-item-head">
                        <div className="admiral-sheet-ask">
                          <span>{taskforceName ? `${taskforceName} · ${commodoreAlias}` : commodoreAlias}</span>
                          <BriefMarkdown text={ask.questions[0]?.text || ask.reason} />
                        </div>
                        <button
                          type="button"
                          className="admiral-sheet-item-action"
                          data-testid={`admiral-detail-ask-decide-${ask.id}`}
                          onClick={() => onDecide(delegationId, ask.id)}
                        >
                          {t("admiral.rail.action.decide")}
                        </button>
                      </div>
                      {ask.reason && ask.reason !== ask.questions[0]?.text ? (
                        <BriefMarkdown className="admiral-sheet-item-meta" text={ask.reason} />
                      ) : null}
                    </li>
                  ))}
                </ul>
              </FoldSection>
            ) : null}

            {branches.length > 0 ? (
              <FoldSection
                section="delegations"
                glyph={<ObjectiveGlyph />}
                title={t("admiral.rail.delegationsHeading")}
                empty={false}
                noneLabel={noneLabel}
                open={sectionsOpen.delegations ?? true}
                onToggle={() => toggleSection("delegations")}
              >
                <ul className="admiral-sheet-list" data-testid="admiral-detail-delegations-list">
                  {branches.map((branch) => {
                    const { attentionReason, results, evidence } = branchDetail(branch, task.description);
                    const primaryDelegation = branch.delegations[0]!;
                    const branchStatusText = branch.allExcluded
                      ? t("admiral.status.excluded")
                      : branch.recovered && branch.status === "completed"
                        ? t("admiral.status.recovered")
                        : delegationStatusLabel(branch.status, language);
                    return (
                      <li
                        key={branch.commodoreId}
                        className="admiral-sheet-item admiral-sheet-branch"
                        data-admiral-branch-commodore={branch.commodoreId}
                      >
                        <div className="admiral-sheet-item-head">
                          <button
                            type="button"
                            className="admiral-sheet-branch-name admiral-sheet-identity"
                            data-testid="admiral-drilldown-link"
                            title={branch.targetKind === "taskforce" ? t("admiral.rail.action.openTaskforce") : t("admiral.rail.action.openCommodore")}
                            onClick={() => {
                              if (branch.targetKind === "taskforce" && branch.taskforceId) {
                                if (nav?.openTaskforce) nav.openTaskforce(branch.taskforceId);
                                else openTaskforce(branch.taskforceId);
                              } else if (nav?.openCommodore) {
                                nav.openCommodore(branch.commodoreId);
                              } else {
                                openCommodoreConversation(branch.commodoreId);
                              }
                            }}
                          >
                            {branch.targetKind === "taskforce" && branch.taskforceMemberIds?.length ? (
                              <TaskforceStack members={branch.taskforceMemberIds} size={22} />
                            ) : (
                              <KeyedAvatar
                                avatarKey={commodoreAvatarKey(branch.commodoreId)}
                                role="commodore"
                                state={branchMongleState(branch)}
                                size={22}
                                label={branch.commodoreAlias}
                                decorative
                                className="admiral-sheet-branch-avatar"
                              />
                            )}
                            <span className="admiral-sheet-item-title">{branch.commodoreAlias}</span>
                            <span className="admiral-sheet-branch-status">{branchStatusText}</span>
                          </button>
                          <button
                            type="button"
                            className="admiral-sheet-item-action"
                            onClick={() => onSteerDelegation(primaryDelegation)}
                          >
                            {t("admiral.rail.action.steerShort")}
                          </button>
                        </div>

                        {attentionReason ? (
                          <BriefMarkdown
                            className="admiral-sheet-item-meta admiral-sheet-attention-copy"
                            text={attentionLabel(attentionReason, language)!}
                          />
                        ) : null}

                        {branch.objectives.length > 0 ? (
                          <ul className="admiral-sheet-sublist" data-testid="admiral-detail-objectives-list">
                            {branch.objectives.map((objective) => (
                              <li
                                key={objective.objectiveId}
                                className="admiral-sheet-subitem"
                                data-admiral-objective-item={objective.objectiveId}
                              >
                                <AdmiralCompactObjectiveRow
                                  objective={objective}
                                  liveItem={liveObjectiveRowsById.get(objective.objectiveId) ?? null}
                                  language={language}
                                  onOpen={() => onOpenObjective(objective.objectiveId, objective.commodoreId ?? branch.commodoreId)}
                                />
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="admiral-sheet-item-meta">
                            {t("admiral.rail.directResult")}
                          </p>
                        )}

                        {results.length > 0 ? (
                          <div className="admiral-sheet-results" data-testid="admiral-branch-results">
                            {results.map((res) => (
                              <div
                                key={res.delegationId}
                                className={`admiral-sheet-result-entry${res.excluded ? " is-excluded" : ""}`}
                                data-delegation-excluded={res.excluded ? "true" : undefined}
                              >
                                {res.excluded ? (
                                  <div className="admiral-sheet-excluded-row">
                                    <span className="admiral-sheet-excluded-tag" data-testid="admiral-excluded-badge">
                                      {t("admiral.status.excluded")}
                                    </span>
                                    {res.excludedByMessageSeq !== undefined ? (
                                      <button
                                        type="button"
                                        className="admiral-sheet-item-action"
                                        data-testid={`admiral-excluded-source-link-${res.excludedByMessageSeq}`}
                                        onClick={() => revealSourceSeq(res.excludedByMessageSeq!)}
                                      >
                                        {t("admiral.rail.excludedSourceLink")}
                                      </button>
                                    ) : null}
                                  </div>
                                ) : null}
                                {res.attentionReason ? (
                                  <BriefMarkdown
                                    className={`admiral-sheet-item-meta${res.excluded ? "" : " admiral-sheet-attention-copy"}`}
                                    text={attentionLabel(res.attentionReason, language)!}
                                  />
                                ) : null}
                                {res.summary ? (
                                  <BriefMarkdown className={res.excluded ? "admiral-sheet-item-meta" : "admiral-sheet-branch-copy"} text={res.summary} />
                                ) : null}
                                {res.latestReply ? <BriefMarkdown className="admiral-sheet-item-meta" text={res.latestReply} /> : null}
                              </div>
                            ))}
                          </div>
                        ) : null}

                        {evidence.map((ev, idx) => (
                          <div key={`${ev.kind}-${idx}`} className="admiral-sheet-item-meta">
                            {ev.label && (ev.linked ? <BriefMarkdown text={ev.label} /> : (
                              <button
                                type="button"
                                className="admiral-sheet-item-action admiral-evidence-link"
                                data-testid="admiral-drilldown-link"
                                onClick={() => ev.objectiveId
                                  ? onOpenObjective(ev.objectiveId, ev.target)
                                  : nav?.openCommodore
                                    ? nav.openCommodore(ev.target)
                                    : openCommodoreConversation(ev.target)}
                              >
                                {ev.label}
                                <ExternalGlyph />
                              </button>
                            ))}
                            {ev.detail && <BriefMarkdown text={ev.detail} />}
                          </div>
                        ))}
                      </li>
                    );
                  })}
                </ul>
              </FoldSection>
            ) : null}

            {sourceMessages.length > 0 ? (
              <FoldSection
                section="source"
                glyph={<SourceQuoteGlyph />}
                title={t("admiral.rail.sourceRequestHeading")}
                meta={resolvedSources.length > 0 ? <span className="command-board-sheet-sec-meta">{resolvedSources.length}</span> : undefined}
                empty={false}
                noneLabel={noneLabel}
                open={sectionsOpen.source ?? false}
                onToggle={() => toggleSection("source")}
              >
                <div ref={sourceList} className="admiral-source-list" data-testid="admiral-task-source-requests">
                  {resolvedSources.map((msg) => (
                    <blockquote
                      key={msg.seq}
                      id={`admiral-source-seq-${msg.seq}`}
                      data-source-seq={msg.seq}
                      className="admiral-source-quote"
                    >
                      <p className="admiral-source-quote-text">{msg.text}</p>
                      <footer className="admiral-source-quote-meta">
                        {excludedSourceSeqs.has(msg.seq)
                          ? `${t("admiral.status.excluded")} · ${formatAdmiralRelativeTime(msg.at, language)}`
                          : formatAdmiralRelativeTime(msg.at, language)}
                      </footer>
                    </blockquote>
                  ))}
                  {hasClearedSource ? (
                    <p className="admiral-sheet-item-meta" data-testid="admiral-source-cleared-note">
                      {t("admiral.rail.sourceRequestCleared")}
                    </p>
                  ) : null}
                  {hasUnloadedSource ? (
                    <div className="admiral-source-unloaded">
                      {!more || error ? <p className="admiral-sheet-item-meta">{t("admiral.rail.sourceRequestUnavailable")}</p> : null}
                      {more ? (
                        <button
                          type="button"
                          className="admiral-sheet-item-action"
                          disabled={loading}
                          onClick={() => void loadSources()}
                        >
                          {loading ? t("admiral.conversation.loadingOlder") : t("admiral.rail.sourceRequestLoadOlder")}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </FoldSection>
            ) : null}

            {timeline.length > 0 ? (
              <FoldSection
                section="timeline"
                glyph={<TimelineGlyph />}
                title={t("admiral.rail.timelineHeading")}
                meta={<span className="command-board-sheet-sec-meta">{timeline.length}</span>}
                empty={false}
                noneLabel={noneLabel}
                open={sectionsOpen.timeline ?? false}
                onToggle={() => toggleSection("timeline")}
              >
                <ol className="admiral-timeline-list">
                  {timeline.map((row) => (
                    <li key={row.id} className="admiral-timeline-row">
                      <span className="admiral-timeline-dot" aria-hidden="true" />
                      <div className="admiral-timeline-body">
                        <div className="admiral-timeline-head">
                          <span className="admiral-timeline-title">{activityTitle(row, language)}</span>
                          <span className="admiral-timeline-time">
                            {formatAdmiralRelativeTime(row.at, language)}
                            {row.count > 1 ? ` ${t("admiral.rail.repeatCount", { n: row.count })}` : ""}
                          </span>
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              </FoldSection>
            ) : null}
          </div>
        </div>
      </div>
    </CommandBoardSheetFrame>
  );
}

/**
 * 제독 우측 활동 패널.
 * `state.tasks` 단일 기준으로 요청(태스크) → 사령관 → 목표(또는 직접 처리 결과) 계층을 표시한다.
 * 기본 목록은 24시간 지난 완료·취소 및 정리된 태스크를 숨기고, 검색 시 전체 기록을 노출한다.
 */
export function AdmiralActivityPanel({ language, embeddedOpen, onEmbeddedClose }: AdmiralActivityPanelProps) {
  const t = getAdmiralT(language);
  const nav = useAdmiralNavigation();
  const isEmbedded = embeddedOpen !== undefined;
  const snap = useAdmiralSnapshot();
  const state = snap.state;
  const consoleState = useConsoleState();
  const clusterIndex = useClusterIndex();
  const idleArrivalIds = useSyncExternalStore(subscribeIdleArrival, getIdleArrivalIds, getIdleArrivalIds);
  const liveTaskforces = useTaskforces();
  const taskforceMembersById = useMemo(
    () => new Map(liveTaskforces.map((tf) => [tf.id, tf.members] as const)),
    [liveTaskforces],
  );
  const allLiveObjectives = useAllObjectives();
  const finishedRevision = useSyncExternalStore(
    subscribeFinishedObjectivesStore,
    finishedObjectivesRevision,
    () => 0,
  );
  const { isDrawer: isDrawerViewportRaw, dockStageWidth, areaWidth } = useObjectivePanelDrawerMode();
  const isDrawerViewport = isEmbedded ? true : isDrawerViewportRaw;
  const railVisible = isEmbedded ? embeddedOpen : isAdmiralRailVisible(snap, isDrawerViewportRaw);
  const prevDrawerViewportRef = useRef(isDrawerViewport);
  useEffect(() => {
    const wasDrawer = prevDrawerViewportRef.current;
    prevDrawerViewportRef.current = isDrawerViewport;
    if (wasDrawer && !isDrawerViewport) {
      closeAdmiralRailDrawer();
    }
  }, [isDrawerViewport]);

  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const sectionIdBase = useId();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [filterOpen, setFilterOpen] = useState(false);
  const [sectionOpenState, setSectionOpenState] = useState<Readonly<Record<ActivitySectionKey, boolean>>>({
    attention: true,
    active: true,
    recent: true,
  });
  const [historySearchTasks, setHistorySearchTasks] = useState<readonly AdmiralTask[]>([]);
  const [historySearchDelegations, setHistorySearchDelegations] = useState<readonly AdmiralDelegation[]>([]);
  const [historyNextOffset, setHistoryNextOffset] = useState<number | undefined>(undefined);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoadingMore, setHistoryLoadingMore] = useState(false);
  const searchSeqRef = useRef(0);
  const prevConnectionEpochRef = useRef(snap.connectionEpoch);

  // 켜둔 화면에서도 완료·취소 24시간 경과 시 자동으로 목록을 갱신한다.
  const tasks = state?.tasks ?? [];
  const [expiryTick, setExpiryTick] = useState(0);
  const now = Date.now();
  const nextExpiryMs = nextAdmiralTaskExpiryDelayMs(tasks, now);
  useEffect(() => {
    if (nextExpiryMs === null) return;
    const timer = window.setTimeout(() => setExpiryTick((v) => v + 1), nextExpiryMs);
    return () => window.clearTimeout(timer);
  }, [nextExpiryMs]);

  const delegations = state?.delegations ?? [];
  const clearedThrough = state?.clearedThrough ?? 0;
  const trimmedQuery = query.trim();
  const isSearching = trimmedQuery.length > 0;
  const normalizedQuery = trimmedQuery.toLowerCase();

  // 연결 전환 시 검색어·원격 과거 검색 결과와 진행 중 요청을 모두 초기화한다.
  useEffect(() => {
    if (prevConnectionEpochRef.current === snap.connectionEpoch) return;
    prevConnectionEpochRef.current = snap.connectionEpoch;
    searchSeqRef.current += 1;
    setQuery("");
    setHistorySearchTasks([]);
    setHistorySearchDelegations([]);
    setHistoryNextOffset(undefined);
    setHistoryLoading(false);
    setHistoryLoadingMore(false);
  }, [snap.connectionEpoch]);

  // 검색어 입력 시 디바운스 후 서버 과거 기록(200건 밖 포함)을 조회한다. 응답 역전·clear·연결 전환 유출을 차단한다.
  useEffect(() => {
    const seq = ++searchSeqRef.current;
    const epoch = snap.connectionEpoch;
    if (!trimmedQuery) {
      setHistorySearchTasks([]);
      setHistorySearchDelegations([]);
      setHistoryNextOffset(undefined);
      setHistoryLoading(false);
      setHistoryLoadingMore(false);
      return;
    }
    setHistoryLoading(true);
    setHistoryLoadingMore(false);
    const timer = window.setTimeout(() => {
      void fetchAdmiralTaskHistory({ query: trimmedQuery, offset: 0 })
        .then((page) => {
          if (seq !== searchSeqRef.current || epoch !== snap.connectionEpoch) return;
          setHistorySearchTasks(page?.tasks ?? []);
          setHistorySearchDelegations(page?.delegations ?? []);
          setHistoryNextOffset(page?.nextOffset);
          setHistoryLoading(false);
        })
        .catch(() => {
          if (seq !== searchSeqRef.current || epoch !== snap.connectionEpoch) return;
          setHistorySearchTasks([]);
          setHistorySearchDelegations([]);
          setHistoryNextOffset(undefined);
          setHistoryLoading(false);
        });
    }, 220);
    return () => {
      window.clearTimeout(timer);
      searchSeqRef.current += 1;
    };
  }, [trimmedQuery, snap.connectionEpoch, clearedThrough]);

  const handleLoadMoreHistory = useCallback(() => {
    if (!trimmedQuery || historyNextOffset === undefined || historyLoading || historyLoadingMore) return;
    const seq = searchSeqRef.current;
    const epoch = snap.connectionEpoch;
    const offset = historyNextOffset;
    setHistoryLoadingMore(true);
    void fetchAdmiralTaskHistory({ query: trimmedQuery, offset })
      .then((page) => {
        if (seq !== searchSeqRef.current || epoch !== snap.connectionEpoch) return;
        if (page) {
          setHistorySearchTasks((prev) => {
            const seen = new Set(prev.map((item) => item.id));
            const appended = page.tasks.filter((item) => !seen.has(item.id));
            return appended.length > 0 ? [...prev, ...appended] : prev;
          });
          setHistorySearchDelegations((prev) => {
            const map = new Map(prev.map((item) => [item.id, item] as const));
            for (const item of page.delegations) map.set(item.id, item);
            return [...map.values()];
          });
          setHistoryNextOffset(page.nextOffset);
        } else {
          setHistoryNextOffset(undefined);
        }
        setHistoryLoadingMore(false);
      })
      .catch(() => {
        if (seq !== searchSeqRef.current || epoch !== snap.connectionEpoch) return;
        setHistoryLoadingMore(false);
      });
  }, [trimmedQuery, historyNextOffset, historyLoading, historyLoadingMore, snap.connectionEpoch]);

  const delegationsById = useMemo(() => {
    const map = new Map<string, AdmiralDelegation>();
    for (const item of historySearchDelegations) map.set(item.id, item);
    for (const item of snap.historyDelegations) map.set(item.id, item);
    for (const item of delegations) map.set(item.id, item);
    return map;
  }, [delegations, snap.historyDelegations, historySearchDelegations]);

  const commodoreObjectiveMap = useMemo(() => {
    const map = new Map<string, AdmiralCommodoreObjectiveSummary>();
    for (const commodore of state?.commodores ?? []) {
      for (const obj of commodore.objectives) {
        const prev = map.get(obj.objectiveId);
        if (!prev || obj.updatedAt >= prev.updatedAt) {
          map.set(obj.objectiveId, obj);
        }
      }
    }
    return map;
  }, [state?.commodores]);

  const liveObjectivesById = useMemo(
    () => new Map(allLiveObjectives.map((obj) => [obj.id, obj] as const)),
    [allLiveObjectives],
  );

  const liveObjectiveRowsById = useMemo(() => {
    const entryById = new Map<string, SideBarEntry>();
    for (const objectiveRecord of consoleState.objectiveRecords) {
      const activity = resolveObjectiveActivity(objectiveRecord, consoleState.objectiveRecordRuntime);
      entryById.set(objectiveRecord.id, {
        objectiveRecord,
        active: false,
        notificationCount: consoleState.objectiveRecordNotifications[objectiveRecord.id] ? 1 : 0,
        status: activity,
        mark: resolveObjectiveMarkVisual({ activity, objectiveId: objectiveRecord.id, idleArrivalIds }),
      });
    }
    const map = new Map<string, SideBarRowItem>();
    for (const layout of clusterIndex.rows) {
      const row = layout.cluster.row;
      if (!row || row.commodore) continue;
      const objectiveId = commanderObjectiveId(layout.cluster);
      if (!objectiveId || map.has(objectiveId)) continue;
      const fold = row.fold.flatMap((id) => {
        const entry = entryById.get(id);
        return entry ? [entry] : [];
      });
      const anchor = (layout.cluster.root !== undefined ? entryById.get(layout.cluster.root) : undefined) ?? fold[0] ?? null;
      map.set(objectiveId, { layout, row, anchor, fold });
    }
    return map;
  }, [
    clusterIndex,
    consoleState.objectiveRecords,
    consoleState.objectiveRecordNotifications,
    consoleState.objectiveRecordRuntime,
    idleArrivalIds,
  ]);

  const buildRow = useCallback((task: AdmiralTask, visibleByDefaultOverride?: boolean) => {
    const branches = buildTaskCommodoreBranches(
      task,
      delegationsById,
      commodoreObjectiveMap,
      liveObjectivesById,
    );
    const sourceSeqs = [...task.sourceMessageSeqs];
    for (const delegationId of task.delegationIds) {
      const excludedSeq = delegationsById.get(delegationId)?.excludedByMessageSeq;
      if (excludedSeq !== undefined) sourceSeqs.push(excludedSeq);
    }
    const sourceMessages = resolveTaskSourceMessages(
      sourceSeqs,
      snap.transcript,
      clearedThrough,
    );
    const visibleByDefault = visibleByDefaultOverride ?? isTaskVisibleByDefault(task, now);
    const attention = isAttentionTask(task, branches);
    return {
      task,
      branches,
      sourceMessages,
      visibleByDefault,
      attention,
    };
  }, [delegationsById, commodoreObjectiveMap, liveObjectivesById, snap.transcript, clearedThrough, now]);

  const taskRows = useMemo(() => {
    void finishedRevision;
    void expiryTick;
    return tasks.map((task) => buildRow(task));
  }, [tasks, buildRow, finishedRevision, expiryTick]);

  const localTaskIds = useMemo(
    () => new Set(tasks.map((task) => task.id)),
    [tasks],
  );

  const historySearchRows = useMemo(() => {
    void finishedRevision;
    if (!isSearching) return [];
    const seen = new Set(localTaskIds);
    const out: ReturnType<typeof buildRow>[] = [];
    for (const task of historySearchTasks) {
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      out.push(buildRow(task, false));
    }
    return out;
  }, [isSearching, historySearchTasks, localTaskIds, buildRow, finishedRevision]);

  const cachedHistoryRows = useMemo(() => {
    void finishedRevision;
    const seen = new Set(localTaskIds);
    const out: ReturnType<typeof buildRow>[] = [];
    for (const task of snap.historyTasks) {
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      out.push(buildRow(task, false));
    }
    return out;
  }, [snap.historyTasks, localTaskIds, buildRow, finishedRevision]);

  const matchesQuery = useCallback((row: (typeof taskRows)[number]): boolean => {
    if (!normalizedQuery) return true;
    const { task, branches, sourceMessages } = row;
    if (task.title.toLowerCase().includes(normalizedQuery)) return true;
    if (task.description.toLowerCase().includes(normalizedQuery)) return true;
    if (task.emoji.includes(trimmedQuery)) return true;
    for (const msg of sourceMessages) {
      if (msg.kind === "resolved" && msg.text.toLowerCase().includes(normalizedQuery)) return true;
    }
    for (const branch of branches) {
      if (branch.commodoreAlias.toLowerCase().includes(normalizedQuery)) return true;
      if (branch.directSummary?.toLowerCase().includes(normalizedQuery)) return true;
      if (branch.latestReply?.toLowerCase().includes(normalizedQuery)) return true;
      if (branch.attentionReason?.toLowerCase().includes(normalizedQuery)) return true;
      if (branch.objectives.some((obj) => obj.title?.toLowerCase().includes(normalizedQuery))) return true;
      if (branch.openAsks.some(({ ask }) =>
        ask.reason.toLowerCase().includes(normalizedQuery)
        || ask.questions.some((q) => q.text.toLowerCase().includes(normalizedQuery)),
      )) return true;
    }
    return false;
  }, [normalizedQuery, trimmedQuery]);

  const candidateRows = useMemo(
    () => (isSearching
      ? [...taskRows.filter(matchesQuery), ...historySearchRows]
      : taskRows.filter((row) => row.visibleByDefault)),
    [taskRows, historySearchRows, isSearching, matchesQuery],
  );

  const localHiddenCount = useMemo(
    () => taskRows.filter((row) => !row.visibleByDefault).length,
    [taskRows],
  );
  const hiddenArchiveCount = localHiddenCount + (state?.historyCount ?? 0);

  const attentionRows = useMemo(
    () => candidateRows.filter((row) => row.attention),
    [candidateRows],
  );
  const activeRows = useMemo(
    () => candidateRows.filter((row) => !row.attention && row.task.status === "active"),
    [candidateRows],
  );
  const recentRows = useMemo(
    () => candidateRows.filter((row) =>
      !row.attention && (row.task.status === "completed" || row.task.status === "cancelled" || row.task.status === "closed"),
    ),
    [candidateRows],
  );

  const showAttention = filter === "all" || filter === "attention";
  const showActive = filter === "all" || filter === "active";
  const showRecent = filter === "all" || filter === "recent";
  const visibleCount = (showAttention ? attentionRows.length : 0)
    + (showActive ? activeRows.length : 0)
    + (showRecent ? recentRows.length : 0);
  const baseTotalCount = isSearching ? candidateRows.length : (taskRows.length - localHiddenCount);

  const detailTaskId = snap.railView.kind === "task" ? snap.railView.taskId : null;
  const selectedRow = detailTaskId !== null
    ? (taskRows.find((row) => row.task.id === detailTaskId)
      ?? historySearchRows.find((row) => row.task.id === detailTaskId)
      ?? cachedHistoryRows.find((row) => row.task.id === detailTaskId)
      ?? null)
    : null;
  const detailOpen = selectedRow !== null;

  const detailTimeline = useMemo(() => {
    if (!selectedRow || !state) return [];
    const delegationIds = new Set(selectedRow.task.delegationIds);
    const objectiveIds = new Set(
      selectedRow.branches.flatMap((branch) => branch.objectives.map((obj) => obj.objectiveId)),
    );
    const matching = state.activity
      .filter((item) =>
        (item.delegationId !== undefined && delegationIds.has(item.delegationId))
        || (item.objectiveId !== undefined && objectiveIds.has(item.objectiveId)),
      )
      .slice()
      .reverse();
    return mergeRepeatedActivity(matching);
  }, [selectedRow, state]);

  const attachSteerTaskQuote = useCallback((task: AdmiralTask) => {
    if (isEmbedded) onEmbeddedClose?.();
    else if (isDrawerViewport) closeAdmiralRailDrawer();
    setAdmiralSteerQuote({
      label: `${task.emoji} ${task.title}`.trim(),
      taskId: task.id,
    });
  }, [isDrawerViewport, isEmbedded, onEmbeddedClose]);

  const attachSteerDelegationQuote = useCallback((task: AdmiralTask, delegation: AdmiralDelegation) => {
    if (isEmbedded) onEmbeddedClose?.();
    else if (isDrawerViewport) closeAdmiralRailDrawer();
    setAdmiralSteerQuote({
      label: `${delegation.commodoreAlias} · ${task.title}`,
      taskId: task.id,
      commodoreId: delegation.commodoreId,
      commodoreAlias: delegation.commodoreAlias,
      ...(delegation.objectiveId ? { objectiveId: delegation.objectiveId } : {}),
      delegationId: delegation.id,
    });
  }, [isDrawerViewport, isEmbedded, onEmbeddedClose]);

  const handleDecideAsk = useCallback((delegationId: string, askId: string) => {
    if (isEmbedded) onEmbeddedClose?.();
    else if (isDrawerViewport) closeAdmiralRailDrawer();
    focusAdmiralAsk(delegationId, askId);
  }, [isDrawerViewport, isEmbedded, onEmbeddedClose]);

  const handleOpenTaskRow = useCallback((row: (typeof taskRows)[number]) => {
    if (!localTaskIds.has(row.task.id)) {
      const rowDelegations = row.task.delegationIds
        .map((id) => delegationsById.get(id))
        .filter((item): item is AdmiralDelegation => item !== undefined);
      cacheAdmiralHistoryEntry(row.task, rowDelegations);
    }
    openAdmiralTaskDetail(row.task.id, isDrawerViewport);
  }, [localTaskIds, delegationsById, isDrawerViewport]);

  const handleOpenObjective = useCallback((objectiveId: string, commodoreId: string) => {
    if (isEmbedded) onEmbeddedClose?.();
    else if (isDrawerViewport) closeAdmiralRailDrawer();
    if (nav?.openObjective) nav.openObjective(objectiveId, commodoreId);
    else openObjectiveDetail({ objectiveId, commodoreId });
  }, [isDrawerViewport, isEmbedded, nav, onEmbeddedClose]);

  const handleClose = useCallback(() => {
    if (isEmbedded) {
      onEmbeddedClose?.();
      return;
    }
    setAdmiralRailOpen(false, isDrawerViewport);
  }, [isDrawerViewport, isEmbedded, onEmbeddedClose]);

  const handleEscape = useCallback((event: globalThis.KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (detailOpen) {
      openAdmiralRailOverview(isDrawerViewport);
      return;
    }
    if (isEmbedded) {
      onEmbeddedClose?.();
      return;
    }
    setAdmiralRailOpen(false, isDrawerViewport);
  }, [detailOpen, isDrawerViewport, isEmbedded, onEmbeddedClose]);

  const toggleSection = useCallback((section: ActivitySectionKey) => {
    setSectionOpenState((prev) => ({ ...prev, [section]: !prev[section] }));
  }, []);

  const filterLabel = (option: ActivityFilter) => (
    option === "all"
      ? t("admiral.rail.filterAll")
      : option === "attention"
        ? t("admiral.rail.filterAttention")
        : option === "active"
          ? t("admiral.rail.filterActive")
          : t(isSearching ? "admiral.rail.finished" : "admiral.rail.filterRecent")
  );

  const renderTaskItem = (row: (typeof taskRows)[number]) => {
    const { task, branches, attention, visibleByDefault } = row;
    const isArchivedMatch = !visibleByDefault;
    const dotClass = taskDotClass(task, attention, branches);
    const foldable = task.status === "completed" && !attention
      && (task.completedAt ?? task.updatedAt) <= (state?.lastAcknowledgedAt ?? 0);
    const collapsed = foldable && !snap.expandedTaskIds.has(task.id);
    const conclusion = collapsed ? taskConclusion(branches, language) : null;
    const timeText = formatAdmiralRelativeTime(task.completedAt ?? task.updatedAt, language, now);
    const metaLabel = isArchivedMatch
      ? `${t("admiral.rail.archivedTag")} · ${timeText}`
      : timeText;

    return (
      <div
        key={task.id}
        className={`admiral-task-group${attention ? " is-attention" : ""}${isArchivedMatch ? " is-archived" : ""}`}
        data-admiral-task-item={task.id}
        data-task-status={task.status}
      >
        <div className="admiral-task-heading">
          <button
            type="button"
            className="admiral-task-head"
            data-testid="admiral-task-row"
            aria-expanded={foldable ? !collapsed : undefined}
            title={collapsed ? `${task.title} · ${conclusion} · ${metaLabel}` : undefined}
            onClick={() => foldable ? toggleAdmiralTaskExpanded(task.id) : handleOpenTaskRow(row)}
          >
            <span className="admiral-task-emoji-wrap" aria-hidden="true">
              <span className="admiral-task-emoji">{task.emoji}</span>
              <span className={`admiral-task-status-pin admiral-rail-status-dot ${dotClass}`} />
            </span>
            <span className="admiral-task-head-text">
              <span className="admiral-task-title-line">
                <span className="admiral-task-title">{task.title}</span>
                {collapsed ? (
                  <span className="admiral-task-conclusion">{conclusion}</span>
                ) : (
                  <span className="admiral-task-time">{metaLabel}</span>
                )}
              </span>
              {!collapsed && task.description ? (
                <span className="admiral-task-desc">{task.description}</span>
              ) : null}
            </span>
            <span className="commodore-objective-panel-chevron" aria-hidden="true">
              <RowChevronGlyph />
            </span>
          </button>
          {foldable && !collapsed ? (
            <button
              type="button"
              className="admiral-task-detail-link"
              aria-label={t("admiral.rail.viewDetails", { title: task.title })}
              title={t("admiral.rail.viewDetails", { title: task.title })}
              onClick={() => handleOpenTaskRow(row)}
            >
              {t("admiral.rail.details")}
            </button>
          ) : null}
        </div>

        {!collapsed && branches.length > 0 ? (
          <ul className="admiral-task-tree" aria-label={t("admiral.rail.delegationsHeading")}>
            {branches.map((branch) => {
              const firstAsk = branch.openAsks[0];
              const directPreview = branch.objectives.length === 0
                ? (branch.allExcluded
                  ? t("admiral.status.excluded")
                  : (attentionLabel(branch.attentionReason, language) || branch.directSummary || branch.latestReply || delegationStatusLabel(branch.status, language)))
                : null;
              return (
                <li
                  key={branch.commodoreId}
                  className="admiral-task-branch"
                  data-admiral-branch-commodore={branch.commodoreId}
                >
                  <div className="admiral-task-commodore-row">
                    <button
                      type="button"
                      className="admiral-task-commodore-link"
                      onClick={() => {
                        if (isEmbedded) onEmbeddedClose?.();
                        else if (isDrawerViewport) closeAdmiralRailDrawer();
                        if (branch.targetKind === "taskforce" && branch.taskforceId) {
                          if (nav?.openTaskforce) nav.openTaskforce(branch.taskforceId);
                          else openTaskforce(branch.taskforceId);
                        } else if (nav?.openCommodore) {
                          nav.openCommodore(branch.commodoreId);
                        } else {
                          openCommodoreConversation(branch.commodoreId);
                        }
                      }}
                    >
                      {branch.targetKind === "taskforce" ? (
                        <TaskforceStack
                          members={branch.taskforceMemberIds ?? (branch.taskforceId ? taskforceMembersById.get(branch.taskforceId) : undefined) ?? []}
                          size={22}
                        />
                      ) : (
                        <KeyedAvatar
                          avatarKey={commodoreAvatarKey(branch.commodoreId)}
                          role="commodore"
                          state={branchMongleState(branch)}
                          size={22}
                          label={branch.commodoreAlias}
                          decorative
                          className="admiral-task-commodore-avatar"
                        />
                      )}
                      <span className="admiral-task-commodore-name">{branch.commodoreAlias}</span>
                    </button>

                    {firstAsk ? (
                      <button
                        type="button"
                        className="admiral-task-decide-btn"
                        data-testid={`admiral-task-decide-${firstAsk.ask.id}`}
                        onClick={() => handleDecideAsk(firstAsk.delegationId, firstAsk.ask.id)}
                      >
                        {t("admiral.rail.action.decideShort")}
                      </button>
                    ) : directPreview ? (
                      <button
                        type="button"
                        className="admiral-task-direct-preview"
                        onClick={() => openAdmiralTaskDetail(task.id, isDrawerViewport, branch.delegations[0]?.id)}
                      >
                        {stripMarkdownToPlainText(directPreview)}
                      </button>
                    ) : null}
                  </div>

                  {branch.objectives.length > 0 ? (
                    <ul className="admiral-task-objectives">
                      {branch.objectives.map((objective) => (
                        <li
                          key={objective.objectiveId}
                          className="admiral-task-objective-item"
                          data-admiral-objective-item={objective.objectiveId}
                        >
                          <AdmiralCompactObjectiveRow
                            objective={objective}
                            liveItem={liveObjectiveRowsById.get(objective.objectiveId) ?? null}
                            language={language}
                            onOpen={() => handleOpenObjective(objective.objectiveId, objective.commodoreId ?? branch.commodoreId)}
                          />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    );
  };

  return (
    <ObjectivePanelShell
      contextKey="admiral"
      visible={railVisible}
      isDrawerViewport={isDrawerViewport}
      dockStageWidth={dockStageWidth}
      areaWidth={areaWidth}
      language={language}
      accent={admiralAccent}
      panelMode={detailOpen ? "detail" : "list"}
      closeButtonRef={closeButtonRef}
      onCloseDrawer={handleClose}
      onEscape={handleEscape}
      tab={{
        id: "activity",
        label: t("admiral.rail.title"),
        icon: <ActivityTabGlyph />,
        tabsAriaLabel: t("admiral.rail.tabsAria"),
      }}
      returnFocusSelector='[data-edge-chip="activity"]'
      testId="admiral-activity-panel"
      renderBody={() => (
        <>
          <div className="commodore-objective-panel-search-wrap admiral-activity-search">
            <div className="commodore-objective-panel-top-row">
              <div className="commodore-objective-panel-search">
                <span className="commodore-objective-panel-search-icon" aria-hidden="true"><SearchGlyph /></span>
                <input
                  type="search"
                  className="commodore-objective-panel-search-input"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t("admiral.rail.searchPlaceholder")}
                  aria-label={t("admiral.rail.searchPlaceholder")}
                  data-testid="admiral-activity-search"
                />
                <button
                  type="button"
                  className={`commodore-objective-panel-filter-btn${filter !== "all" || filterOpen ? " is-active" : ""}`}
                  data-filter-active={filter !== "all" ? filter : undefined}
                  aria-label={t("admiral.rail.filterAria")}
                  aria-pressed={filterOpen || filter !== "all"}
                  title={t("admiral.rail.filterAria")}
                  onClick={() => setFilterOpen((prev) => !prev)}
                >
                  <FilterGlyph />
                  {filter !== "all" ? <span className="commodore-objective-panel-filter-dot" aria-hidden="true" /> : null}
                </button>
              </div>
              <button
                ref={closeButtonRef}
                type="button"
                className="commodore-objective-panel-close-btn"
                data-objective-panel-close=""
                aria-label={t("admiral.rail.closeAria")}
                title={t("admiral.rail.closeAria")}
                onClick={handleClose}
              >
                <CloseGlyph />
              </button>
            </div>
            {filterOpen ? (
              <div className="commodore-objective-panel-filters" role="group" aria-label={t("admiral.rail.filterAria")}>
                {(["all", "attention", "active", "recent"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={`commodore-objective-panel-filter-chip${filter === option ? " is-active" : ""}`}
                    aria-pressed={filter === option}
                    onClick={() => setFilter(option)}
                  >
                    {filterLabel(option)}
                  </button>
                ))}
              </div>
            ) : filter !== "all" ? (
              <div className="commodore-objective-panel-active-filter">
                <button
                  type="button"
                  className="commodore-objective-panel-active-filter-chip"
                  data-active-filter-chip={filter}
                  aria-label={`${filterLabel(filter)} · ${t("admiral.rail.clearFilter")}`}
                  onClick={() => setFilter("all")}
                >
                  <span>{t("admiral.rail.activeFilterSummary", { filter: filterLabel(filter), shown: visibleCount, total: baseTotalCount })}</span>
                  <span className="commodore-objective-panel-active-filter-x" aria-hidden="true"><CloseGlyph /></span>
                </button>
              </div>
            ) : null}
          </div>

          <div className="commodore-objective-panel-stage">
            <div className="commodore-objective-panel-list" inert={detailOpen}>
              <div className="commodore-objective-panel-list-content">
                {visibleCount === 0 ? (
                  <div className="admiral-panel-empty-wrap">
                    <p className="commodore-objective-panel-empty">
                      {isSearching && historyLoading
                        ? t("admiral.rail.searchingHistory")
                        : isSearching || filter !== "all"
                          ? t("admiral.rail.emptyFiltered")
                          : t("admiral.rail.empty")}
                    </p>
                  </div>
                ) : (
                  <>
                    {showAttention && attentionRows.length > 0 ? (
                      <ObjectiveStatusSection
                        section="attention"
                        idBase={sectionIdBase}
                        label={`${t("admiral.rail.section.attention")} (${attentionRows.length})`}
                        open={sectionOpenState.attention}
                        onToggle={() => toggleSection("attention")}
                      >
                        {attentionRows.map(renderTaskItem)}
                      </ObjectiveStatusSection>
                    ) : null}

                    {showActive && activeRows.length > 0 ? (
                      <ObjectiveStatusSection
                        section="active"
                        idBase={sectionIdBase}
                        label={`${t("admiral.rail.section.active")} (${activeRows.length})`}
                        open={sectionOpenState.active}
                        onToggle={() => toggleSection("active")}
                      >
                        {activeRows.map(renderTaskItem)}
                      </ObjectiveStatusSection>
                    ) : null}

                    {showRecent && recentRows.length > 0 ? (
                      <ObjectiveStatusSection
                        section="recent"
                        idBase={sectionIdBase}
                        label={`${t(isSearching ? "admiral.rail.finished" : "admiral.rail.section.recent")} (${recentRows.length})`}
                        action={!isSearching && sectionOpenState.recent && state && hasUnacknowledgedTasks(state) ? (
                          <button
                            type="button"
                            className="admiral-task-acknowledge"
                            onClick={() => void acknowledgeAdmiral()}
                          >
                            {t("admiral.rail.acknowledgeAll")}
                          </button>
                        ) : null}
                        open={sectionOpenState.recent}
                        onToggle={() => toggleSection("recent")}
                      >
                        {recentRows.map(renderTaskItem)}
                      </ObjectiveStatusSection>
                    ) : null}
                  </>
                )}

                {isSearching && historyNextOffset !== undefined ? (
                  <div className="admiral-older-footer" data-testid="admiral-history-more-footer">
                    <button
                      type="button"
                      className="admiral-history-search-btn"
                      data-testid="admiral-history-load-more"
                      disabled={historyLoadingMore}
                      onClick={handleLoadMoreHistory}
                    >
                      {historyLoadingMore ? t("admiral.rail.loadingMore") : t("admiral.rail.loadMore")}
                    </button>
                  </div>
                ) : null}

                {!isSearching && hiddenArchiveCount > 0 ? (
                  <div className="admiral-older-footer" data-testid="admiral-older-footer">
                    <span className="admiral-older-footer-note">
                      {t("admiral.rail.olderHint", { n: hiddenArchiveCount })}
                    </span>
                  </div>
                ) : null}
              </div>
            </div>

            <div className="commodore-objective-panel-detail" inert={!detailOpen}>
              {selectedRow ? (
                <AdmiralTaskDetailSheet
                  key={`${snap.connectionEpoch}:${clearedThrough}:${selectedRow.task.id}`}
                  task={selectedRow.task}
                  branches={selectedRow.branches}
                  liveObjectiveRowsById={liveObjectiveRowsById}
                  sourceMessages={selectedRow.sourceMessages}
                  timeline={detailTimeline}
                  language={language}
                  onClose={() => openAdmiralRailOverview(isDrawerViewport)}
                  onOpenObjective={handleOpenObjective}
                  onSteerTask={() => attachSteerTaskQuote(selectedRow.task)}
                  onSteerDelegation={(delegation) => attachSteerDelegationQuote(selectedRow.task, delegation)}
                  onDecide={handleDecideAsk}
                />
              ) : null}
            </div>
          </div>
        </>
      )}
    />
  );
}
