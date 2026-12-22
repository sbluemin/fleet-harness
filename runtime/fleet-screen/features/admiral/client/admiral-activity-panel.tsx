import { type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import {
  compareTasksNewestFirst,
  isTaskVisibleByDefault,
  type AdmiralCommodoreObjectiveSummary,
  type AdmiralDelegation,
  type AdmiralDelegationStatus,
  type AdmiralOpenAsk,
  type AdmiralPlanShip,
  type AdmiralStarStatus,
  type AdmiralTask,
  type AdmiralTranscriptEntry,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { commodoreAvatarKey, type MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { useConsoleState } from "../../../core/client/src/hooks/use-store.js";
import { getT as getConsoleT } from "../../../core/client/src/i18n/index.js";
import { AdmiralAutoReportHeader } from "./admiral-conversation.js";
import { OpenUIEntityAvatarContext, OpenUIPluginBoundary } from "../../execution/client/agent/openui-boundary.js";
import { renderAdmiralOpenUIEntityAvatar, useAdmiralOpenUIPort } from "./openui-ports.js";
import { StreamedMarkdown } from "../../execution/client/agent/streamed-markdown.js";
import { stripMarkdownToPlainText } from "../../execution/client/agent/chat/group/commander-flow-virtual.js";
import { resolveObjectiveActivity, resolveObjectiveMarkVisual } from "../../execution/client/objective-activity.js";
import { getIdleArrivalIds, subscribeIdleArrival } from "../../execution/client/objective-marks.js";
import { CommandBoardCardSheet } from "../../workspace/client/command-board/command-board-card-sheet.js";
import { prefersReducedMotion } from "../../commodore/client/motion.js";
import {
  findAnyObjective,
  findFinishedObjective,
  finishedObjectivesRevision,
  subscribeFinishedObjectivesStore,
  useAllObjectives,
} from "../../objectives/client/objectives-state.js";
import { KeyedAvatar } from "../../workspace/client/avatars.js";
import { getContextRailState, setContextFlyout } from "../../workspace/client/conversation/context-rail/store.js";
import { commanderObjectiveId, useClusterIndex } from "../../workspace/client/objective-clusters.js";
import {
  ClusterRowProgressRing,
  CompactObjectiveStatusChip,
  SideBarClusterRow,
  type SideBarEntry,
  type SideBarRowItem,
} from "../../workspace/client/sidebar/side-bar-cluster-row.js";
import { COMPACT_STATUS_CHIP_KEY, objectiveSummaryChipTone } from "../../objectives/client/objective-status-chip.js";
import { SidebarToolUseTitle } from "../../workspace/client/sidebar/tool-use-title.js";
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
  ADMIRAL_CONNECTION_CHANGED,
  acknowledgeAdmiral,
  advanceAdmiralOperation,
  closeAdmiralRailDrawer,
  fetchAdmiralTaskHistory,
  focusAdmiralAsk,
  hasUnacknowledgedTasks,
  isAdmiralRailVisible,
  nextAdmiralTaskExpiryDelayMs,
  recallAdmiralOperation,
  setAdmiralActivitySectionCollapsed,
  setAdmiralRailOpen,
  toggleAdmiralActivitySectionCollapsed,
  useAdmiralSnapshot,
  type AdmiralActivitySectionKey,
} from "./admiral-state.js";
import { formatAdmiralAttentionReason, formatAdmiralRelativeTime, getAdmiralT, plainAdmiralText, type AdmiralLanguage } from "./i18n.js";
import { delegationObjectives, delegationRecoveryStatus } from "./openui-ports.js";

export interface AdmiralActivityPanelProps {
  readonly language: AdmiralLanguage;
  /** 호스트 드로어(예: 더 월드 좌측 `WorldPanelModal`) 내부 슬라이드 오버레이로 임베드될 때의 열림 상태. */
  readonly embeddedOpen?: boolean | undefined;
  /** 임베드 모드에서 닫기/드릴다운/결정 포커스 시 호스트 슬라이드를 닫기 위한 콜백. */
  readonly onEmbeddedClose?: (() => void) | undefined;
}

type ActivityFilter = "all" | "attention" | "active" | "recent";
type ActivitySectionKey = AdmiralActivitySectionKey;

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

function isExcludedDelegation(delegation: AdmiralDelegation): boolean {
  return delegation.excludedAt !== undefined;
}

function isAttentionDelegation(delegation: AdmiralDelegation): boolean {
  // 나중 위임의 완료로 대체된 위임은 이력일 뿐 확인 대상이 아니다.
  if (isExcludedDelegation(delegation) || delegation.recoveredBy) return false;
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
  /** 보관 여부 — 작업 상태와 독립이다. 완료 후 보관해도 `status` 는 `done` 으로 남는다. */
  readonly archived?: boolean;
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
  /** 대체된 위임이 모두 명시적 재시도로 복구됐으면 재시도 성공, 아니면 대체됨으로 표시한다. */
  readonly retried: boolean;
  readonly allExcluded: boolean;
  readonly needsAttention: boolean;
  readonly attentionReason: string | null;
  readonly openAsks: readonly TaskOpenAskRef[];
  readonly objectives: readonly ResolvedTaskObjective[];
  readonly directSummary: string | null;
  readonly latestReply: string | null;
  readonly results: readonly TaskDelegationResult[];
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
    readonly archived?: boolean;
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
      ...(live.archived ? { archived: true } : {}),
      missionsDone,
      missionsTotal,
      updatedAt: Math.max(base.updatedAt ?? 0, summary?.updatedAt ?? 0),
    };
  }
  const status = summary?.status ?? base.status ?? "open";
  const archived = summary ? summary.archived === true : base.archived === true;
  const missionsTotal = summary?.missionsTotal ?? base.missionsTotal ?? 0;
  const missionsDone = summary?.missionsDone ?? base.missionsDone ?? 0;
  return {
    objectiveId: base.objectiveId,
    ...(ownerId ? { commodoreId: ownerId } : {}),
    title: summary?.title?.trim() || base.title || null,
    status,
    ...(archived ? { archived: true } : {}),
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
      d.recoveredBy ? "completed" : d.status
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

      if (!excluded && !delegation.recoveredBy) {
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
        const dedupKey = `${excluded ? "ex" : delegation.recoveredBy ? "rec" : "in"}\u0000${delegation.excludedByMessageSeq ?? ""}\u0000${summaryCandidate ?? ""}\u0000${replyCandidate ?? ""}\u0000${delAttentionReason ?? ""}`;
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
    }

    // 최신 결과를 먼저 보이고, 대체된 위임의 결과는 뒤로 보낸다.
    results.sort((a, b) => Number(a.recovered) - Number(b.recovered) || b.at - a.at);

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
      retried: list.filter((d) => d.recoveredBy).every((d) =>
        delegationRecoveryStatus(d, (id) => delegationsById.get(id)) === "recovered"),
      allExcluded,
      needsAttention: needsAttention || openAsks.length > 0,
      attentionReason,
      openAsks,
      objectives: [...objectivesById.values()],
      directSummary,
      latestReply,
      results,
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

function groupUpcomingWaves(
  upcoming: readonly AdmiralPlanShip[] | undefined,
): readonly (readonly [number, readonly AdmiralPlanShip[]])[] {
  if (!upcoming || upcoming.length === 0) return [];
  const byWave = new Map<number, AdmiralPlanShip[]>();
  for (const ship of upcoming) {
    const wave = Math.max(1, ship.wave);
    const list = byWave.get(wave);
    if (list) list.push(ship);
    else byWave.set(wave, [ship]);
  }
  return [...byWave.entries()].sort((a, b) => a[0] - b[0]);
}

function isAttentionTask(task: AdmiralTask, branches: readonly TaskCommodoreBranch[]): boolean {
  if (task.status === "attention" || task.hold) return true;
  return branches.some((branch) => branch.needsAttention || branch.openAsks.length > 0);
}

// 위임 결과의 실제 문구를 사용한다. PR 링크나 작업 제목만으로 병합을 추정하지 않는다.
function taskConclusion(branches: readonly TaskCommodoreBranch[], language: AdmiralLanguage): string {
  const latest = branches.flatMap((branch) => branch.results)
    .filter((result) => !result.excluded && !result.recovered && result.status === "completed")
    .sort((a, b) => b.at - a.at)[0];
  const report = latest?.summary || latest?.latestReply || "";
  const lines = stripMarkdownToPlainText(plainAdmiralText(report, language))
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
  const tone = objectiveSummaryChipTone(objective);
  const chipLabel = consoleT(COMPACT_STATUS_CHIP_KEY[tone]);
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

// 접는 도중에 높이가 갑자기 줄지 않도록 전환이 끝난 뒤 본문을 제거한다.
function ActivityDisclosure({ label, children, more = false }: {
  label: ReactNode;
  children: ReactNode;
  more?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const id = useId();
  return (
    <div className={more ? "admiral-earlier" : "admiral-task-report"}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => {
        setMounted(!open || !prefersReducedMotion());
        setOpen(!open);
      }}>
        {label}
        <span className="commodore-objective-panel-chevron" aria-hidden="true"><RowChevronGlyph /></span>
      </button>
      <div id={id} className="admiral-disclosure" inert={!open} onTransitionEnd={event => {
        if (!open && event.target === event.currentTarget && event.propertyName === "grid-template-rows") {
          setMounted(false);
        }
      }}>
        <div>{mounted && children}</div>
      </div>
    </div>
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
  const openUIOpen = useAdmiralOpenUIPort(language, nav);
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
  const embeddedSurfaceRef = useRef<HTMLDivElement | null>(null);
  const sectionIdBase = useId();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [filterOpen, setFilterOpen] = useState(false);
  const [searchSectionOverrides, setSearchSectionOverrides] = useState<Readonly<Partial<Record<ActivitySectionKey, boolean>>>>({});
  const [historySearchTasks, setHistorySearchTasks] = useState<readonly AdmiralTask[]>([]);
  const [historySearchDelegations, setHistorySearchDelegations] = useState<readonly AdmiralDelegation[]>([]);
  const [historyNextOffset, setHistoryNextOffset] = useState<number | undefined>(undefined);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoadingMore, setHistoryLoadingMore] = useState(false);
  const searchSeqRef = useRef(0);
  const prevConnectionEpochRef = useRef(snap.connectionEpoch);
  const prevRailOpenNonceRef = useRef(snap.railOpenRequestNonce);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const [selection, setSelection] = useState<{ id: string; leaving: boolean } | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  const [revealedTaskId, setRevealedTaskId] = useState<string | null>(null);
  const [expandedObjectiveId, setExpandedObjectiveId] = useState<string | null>(null);
  const [leavingObjectiveId, setLeavingObjectiveId] = useState<string | null>(null);
  const [advancingTaskId, setAdvancingTaskId] = useState<string | null>(null);
  const [advanceErrorByTask, setAdvanceErrorByTask] = useState<Readonly<Record<string, string>>>({});
  const [recallingTaskId, setRecallingTaskId] = useState<string | null>(null);
  const [recallFailedTaskId, setRecallFailedTaskId] = useState<string | null>(null);
  const listScrollTopRef = useRef(0);
  const lastObjectiveRowRef = useRef<string | null>(null);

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

  useEffect(() => {
    if (!isSearching) {
      setSearchSectionOverrides({});
    }
  }, [isSearching]);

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
    setSelection(null);
    setRevealedTaskId(null);
    setExpandedObjectiveId(null);
    setLeavingObjectiveId(null);
    listScrollTopRef.current = 0;
    lastObjectiveRowRef.current = null;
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
    for (const item of delegations) map.set(item.id, item);
    return map;
  }, [delegations, historySearchDelegations]);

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

  const crewNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of state?.commodores ?? []) {
      map.set(c.commodoreId, c.alias || c.label);
    }
    for (const tf of state?.taskforces ?? []) {
      map.set(tf.taskforceId, tf.name);
    }
    return map;
  }, [state?.commodores, state?.taskforces]);

  const handleAdvanceWave = useCallback(async (taskId: string) => {
    if (advancingTaskId) return;
    setAdvancingTaskId(taskId);
    setAdvanceErrorByTask((prev) => {
      if (!(taskId in prev)) return prev;
      const next = { ...prev };
      delete next[taskId];
      return next;
    });
    try {
      const res = await advanceAdmiralOperation(taskId);
      if (!res.ok) {
        const msg = res.error === "operation_not_held"
          ? t("admiral.rail.holdNotHeld")
          : t("admiral.rail.holdAdvanceFailed");
        setAdvanceErrorByTask((prev) => ({ ...prev, [taskId]: msg }));
      }
    } finally {
      setAdvancingTaskId(null);
    }
  }, [advancingTaskId, t]);

  const handleRecallFromPanel = useCallback(async (taskId: string) => {
    if (recallingTaskId) return;
    setRecallingTaskId(taskId);
    setRecallFailedTaskId(null);
    try {
      const res = await recallAdmiralOperation(taskId);
      if (!res.ok && res.error !== ADMIRAL_CONNECTION_CHANGED) setRecallFailedTaskId(taskId);
    } finally {
      setRecallingTaskId(null);
    }
  }, [recallingTaskId]);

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
  const taskRowsRef = useRef(taskRows);
  taskRowsRef.current = taskRows;

  // 대화 위임 링크 등으로 특정 태스크 노출이 요청되면 검색·필터·해당 섹션 접힘을 풀어 태스크를 보여 준다.
  useEffect(() => {
    if (snap.railOpenRequestNonce === prevRailOpenNonceRef.current) return;
    prevRailOpenNonceRef.current = snap.railOpenRequestNonce;
    const targetId = snap.revealTaskId;
    if (!targetId) return;
    setExpandedObjectiveId(null);
    setLeavingObjectiveId(null);
    setQuery("");
    setFilter("all");
    setSearchSectionOverrides({});
    const targetRow = taskRowsRef.current.find((row) => row.task.id === targetId);
    if (targetRow) {
      const targetSection: ActivitySectionKey = targetRow.attention
        ? "attention"
        : targetRow.task.status === "active"
          ? "active"
          : "recent";
      setAdmiralActivitySectionCollapsed(targetSection, false);
    } else {
      setAdmiralActivitySectionCollapsed("attention", false);
      setAdmiralActivitySectionCollapsed("active", false);
      setAdmiralActivitySectionCollapsed("recent", false);
    }
    setSelection(null);
    setRevealedTaskId(targetId);
    const frame = window.requestAnimationFrame(() => {
      const items = listContainerRef.current?.querySelectorAll("[data-admiral-task-item]") ?? [];
      for (const el of items) {
        if (el.getAttribute("data-admiral-task-item") === targetId) {
          const head = el.querySelector<HTMLButtonElement>(".admiral-task-head");
          if (head) {
            head.scrollIntoView?.({ block: "nearest" });
            origin.current = head;
            setSelection({ id: targetId, leaving: false });
          }
          break;
        }
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [snap.railOpenRequestNonce, snap.revealTaskId]);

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

  const matchesQuery = useCallback((row: (typeof taskRows)[number]): boolean => {
    if (!normalizedQuery) return true;
    const { task, branches, sourceMessages } = row;
    if (task.title.toLowerCase().includes(normalizedQuery)) return true;
    if (task.description.toLowerCase().includes(normalizedQuery)) return true;
    if (task.emoji.includes(trimmedQuery)) return true;
    if (task.hold) {
      if (task.hold.reason.toLowerCase().includes(normalizedQuery)) return true;
      if (formatAdmiralAttentionReason(task.hold.reason, language)?.toLowerCase().includes(normalizedQuery)) return true;
    }
    if (task.upcoming?.some((ship) =>
      ship.goal.toLowerCase().includes(normalizedQuery)
      || (crewNameById.get(ship.commodoreId ?? ship.taskforceId ?? "") ?? "").toLowerCase().includes(normalizedQuery),
    )) return true;
    for (const msg of sourceMessages) {
      if (msg.kind === "resolved" && msg.text.toLowerCase().includes(normalizedQuery)) return true;
    }
    for (const branch of branches) {
      if (branch.commodoreAlias.toLowerCase().includes(normalizedQuery)) return true;
      if (branch.directSummary?.toLowerCase().includes(normalizedQuery)) return true;
      if (branch.latestReply?.toLowerCase().includes(normalizedQuery)) return true;
      if (branch.attentionReason?.toLowerCase().includes(normalizedQuery)) return true;
      if (formatAdmiralAttentionReason(branch.attentionReason, language)?.toLowerCase().includes(normalizedQuery)) return true;
      if (branch.objectives.some((obj) => obj.title?.toLowerCase().includes(normalizedQuery))) return true;
      if (branch.openAsks.some(({ ask }) =>
        ask.reason.toLowerCase().includes(normalizedQuery)
        || ask.questions.some((q) => q.text.toLowerCase().includes(normalizedQuery)),
      )) return true;
    }
    return false;
  }, [normalizedQuery, trimmedQuery, language, crewNameById]);

  const candidateRows = useMemo(
    () => (isSearching
      ? [...taskRows.filter(matchesQuery), ...historySearchRows]
      : taskRows.filter((row) => row.visibleByDefault || row.task.id === revealedTaskId)
    ).sort((a, b) => compareTasksNewestFirst(a.task, b.task)),
    [taskRows, historySearchRows, isSearching, matchesQuery, revealedTaskId],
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

  const handleDecideAsk = useCallback((delegationId: string, askId: string) => {
    if (isEmbedded) onEmbeddedClose?.();
    else if (isDrawerViewport) closeAdmiralRailDrawer();
    focusAdmiralAsk(delegationId, askId);
  }, [isDrawerViewport, isEmbedded, onEmbeddedClose]);

  const handleOpenObjective = useCallback((objectiveId: string) => {
    lastObjectiveRowRef.current = objectiveId;
    setExpandedObjectiveId(objectiveId);
  }, []);

  const handleBackToList = useCallback(() => {
    setExpandedObjectiveId(null);
  }, []);

  const handleSelectRelatedObjective = useCallback((targetId: string) => {
    setExpandedObjectiveId(targetId);
    return true;
  }, []);

  // 닫힐 때만 이전 목표 상세 DOM을 슬라이드가 끝날 때까지 보존한다.
  useLayoutEffect(() => {
    if (expandedObjectiveId || !railVisible || prefersReducedMotion()) {
      setLeavingObjectiveId(expandedObjectiveId);
      return;
    }
    const timer = window.setTimeout(() => setLeavingObjectiveId(null), 350);
    return () => window.clearTimeout(timer);
  }, [expandedObjectiveId, railVisible]);

  const shownObjectiveId = expandedObjectiveId ?? leavingObjectiveId;
  const detailOpen = expandedObjectiveId !== null;

  const [detailAutoFocus, setDetailAutoFocus] = useState<{
    readonly expandedId: string | null;
    readonly active: boolean;
  }>(() => ({ expandedId: expandedObjectiveId, active: false }));
  if (
    detailAutoFocus.expandedId !== expandedObjectiveId
    || (!railVisible && detailAutoFocus.active)
  ) {
    setDetailAutoFocus({
      expandedId: expandedObjectiveId,
      active: railVisible && expandedObjectiveId !== null,
    });
  }

  // 목록으로 돌아올 때 직전 스크롤 위치와 클릭한 목표 행 초점을 복원한다.
  useLayoutEffect(() => {
    const list = detailRef.current;
    if (expandedObjectiveId) {
      if (list) listScrollTopRef.current = list.scrollTop;
      return;
    }
    if (list) list.scrollTop = listScrollTopRef.current;
    if (lastObjectiveRowRef.current) {
      const targetId = lastObjectiveRowRef.current;
      lastObjectiveRowRef.current = null;
      const items = list?.querySelectorAll<HTMLElement>("[data-admiral-objective-item]") ?? [];
      for (const item of items) {
        if (item.dataset.admiralObjectiveItem === targetId) {
          (item.querySelector<HTMLElement>(".side-bar-cluster-row-main") ?? item).focus({ preventScroll: true });
          break;
        }
      }
    }
  }, [expandedObjectiveId]);

  const handleClose = useCallback(() => {
    if (isEmbedded) {
      onEmbeddedClose?.();
      return;
    }
    setAdmiralRailOpen(false, isDrawerViewport);
  }, [isDrawerViewport, isEmbedded, onEmbeddedClose]);

  const selected = selection && (taskRows.find(row => row.task.id === selection.id)
    ?? historySearchRows.find(row => row.task.id === selection.id));
  const focused = !!selected && !selection?.leaving;
  const leaveTask = useCallback(() => {
    setSelection(prev => !prev || prefersReducedMotion() ? null : { ...prev, leaving: true });
  }, []);

  // 목록과 상세의 스크롤을 분리해 검색어와 펼친 보고, 목록 위치를 유지한다.
  useLayoutEffect(() => {
    const head = origin.current;
    if (!head) return;
    const detail = detailRef.current;
    if (focused && detail) detail.scrollTop = 0;
    (focused ? backRef.current : head)?.focus({ preventScroll: true });
    const title = detail?.querySelector<HTMLElement>(".admiral-task-head");
    if (title && head.isConnected && typeof head.getAnimations === "function" && !prefersReducedMotion()) {
      const from = focused ? head : title;
      const to = focused ? title : head;
      const start = from.getBoundingClientRect().top;
      for (const element of [from, to]) {
        for (const motion of element.getAnimations()) {
          if (motion.id === "activity-title") motion.cancel();
        }
      }
      const end = to.getBoundingClientRect().top;
      for (const element of [from, to]) {
        const top = element.getBoundingClientRect().top;
        element.animate([start, end].map(y => ({ transform: `translateY(${y - top}px)` })),
          { id: "activity-title", duration: 440, easing: "cubic-bezier(.35,0,.15,1)" });
      }
    }
    if (!focused) origin.current = null;
  }, [focused]);

  const handleEscape = useCallback((event: globalThis.KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (expandedObjectiveId !== null) {
      setExpandedObjectiveId(null);
      return;
    }
    if (focused) return leaveTask();
    if (isEmbedded) {
      onEmbeddedClose?.();
      return;
    }
    setAdmiralRailOpen(false, isDrawerViewport);
  }, [expandedObjectiveId, focused, leaveTask, isDrawerViewport, isEmbedded, onEmbeddedClose]);

  usePopupDismiss({
    open: isEmbedded && railVisible,
    surfaceRef: embeddedSurfaceRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason !== "escape") return;
      if (getContextRailState().flyout !== null) {
        setContextFlyout(null);
        return;
      }
      if (event instanceof KeyboardEvent) {
        handleEscape(event);
        return;
      }
      if (expandedObjectiveId !== null) {
        setExpandedObjectiveId(null);
        return;
      }
      if (focused) {
        leaveTask();
        return;
      }
      onEmbeddedClose?.();
    },
  });

  const isSectionOpen = useCallback((section: ActivitySectionKey): boolean => (
    isSearching
      ? !(searchSectionOverrides[section] ?? false)
      : !snap.activitySectionCollapsed[section]
  ), [isSearching, searchSectionOverrides, snap.activitySectionCollapsed]);

  const toggleSection = useCallback((section: ActivitySectionKey) => {
    if (isSearching) {
      setSearchSectionOverrides((prev) => ({ ...prev, [section]: !(prev[section] ?? false) }));
      return;
    }
    toggleAdmiralActivitySectionCollapsed(section);
  }, [isSearching]);

  const filterLabel = (option: ActivityFilter) => (
    option === "all"
      ? t("admiral.rail.filterAll")
      : option === "attention"
        ? t("admiral.rail.filterAttention")
        : option === "active"
          ? t("admiral.rail.filterActive")
          : t(isSearching ? "admiral.rail.finished" : "admiral.rail.filterRecent")
  );

  const reportsByTask = useMemo(() => {
    type Report = { id: string; seq?: number; text: string; at: number; ids: readonly string[]; streaming: boolean };
    const map = new Map<string, Report[]>();
    const taskByDelegation = new Map<string, string>();
    for (const task of [...historySearchTasks, ...tasks]) {
      for (const id of task.delegationIds) taskByDelegation.set(id, task.id);
    }
    // 여러 태스크의 위임을 묶은 보고는 각 태스크에 한 번씩, 해당 위임 링크만 붙인다.
    const add = (report: Report) => {
      const byTask = new Map<string, string[]>();
      for (const id of new Set(report.ids)) {
        const taskId = taskByDelegation.get(id);
        if (!taskId) continue;
        const ids = byTask.get(taskId) ?? [];
        ids.push(id);
        byTask.set(taskId, ids);
      }
      for (const [taskId, ids] of byTask) {
        const reports = map.get(taskId) ?? [];
        reports.push({ ...report, ids });
        map.set(taskId, reports);
      }
    };
    // 대화에서 더 불러온 구간은 별도로 조회한 보고와 겹친다.
    const first = snap.transcript[0]?.seq ?? Infinity;
    const older = snap.olderReports?.filter(entry => entry.seq < first) ?? [];
    let liveRecorded = false;
    for (const entry of [...older, ...snap.transcript]) {
      if (entry.kind !== "text" || !entry.reportDelegationIds?.length || !entry.text.trim()) continue;
      if (entry.turnId && entry.turnId === snap.live.turnId) liveRecorded = true;
      add({ id: entry.turnId ?? String(entry.seq), seq: entry.seq, text: entry.text, at: entry.at, ids: entry.reportDelegationIds, streaming: false });
    }
    if (!liveRecorded && snap.live.text && snap.live.reportDelegationIds?.length) {
      add({ id: snap.live.turnId ?? "live", text: snap.live.text, at: 0, ids: snap.live.reportDelegationIds, streaming: true });
    }
    for (const reports of map.values()) reports.reverse();
    return map;
  }, [snap.olderReports, snap.transcript, snap.live.turnId, snap.live.text, snap.live.reportDelegationIds, historySearchTasks, tasks]);

  const historyComplete = snap.olderReports !== null;
  const renderTaskItem = (row: (typeof taskRows)[number], collapsed = true) => {
    const { task, branches, attention, visibleByDefault } = row;
    const isArchivedMatch = !visibleByDefault;
    const dotClass = taskDotClass(task, attention, branches);
    const reports = reportsByTask.get(task.id) ?? [];
    const conclusion = reports.length === 0 && collapsed && task.status === "completed" && !attention
      ? taskConclusion(branches, language)
      : null;
    const holdReasonText = task.hold
      ? (formatAdmiralAttentionReason(task.hold.reason, language) ?? task.hold.reason)
      : null;
    const upcomingCount = task.upcoming?.length ?? 0;
    const subtext = holdReasonText
      ? `${t("admiral.rail.holdTitle")} · ${holdReasonText}`
      : upcomingCount > 0 && collapsed
        ? `${t("admiral.rail.upcomingBadge", { n: upcomingCount })}${task.description ? ` · ${task.description}` : ""}`
        : (conclusion ?? task.description);
    const timeText = formatAdmiralRelativeTime(task.completedAt ?? task.updatedAt, language, now);
    const metaLabel = isArchivedMatch
      ? `${t("admiral.rail.archivedTag")} · ${timeText}`
      : timeText;
    const canRecall = task.archivedAt === undefined && (task.status === "active" || task.status === "attention" || upcomingCount > 0);
    const upcomingWaves = groupUpcomingWaves(task.upcoming);

    const renderReport = (report: (typeof reports)[number], index: number) => {
      const preview = stripMarkdownToPlainText(report.text.split("```")[0] ?? "").trim();
      const number = reports.length - index;
      return (
        // 최신 보고는 스트림의 펼침 상태를 잇고 같은 턴의 이전 본문들은 개별 기록으로 구분한다.
        <ActivityDisclosure key={index === 0 ? report.id : report.seq} label={(
          <>
            <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M8 3 10 9 16 11 10 13 8 19 6 13 1 11 6 9Z M15 1v6m-3-3h6"/>
            </svg>
            <strong>{report.streaming ? t("admiral.conversation.reportStreaming")
              : !historyComplete ? t("admiral.conversation.reportBadge")
              : language === "ko" ? `보고 ${number}` : `Report ${number}`}</strong>
            <span>{preview || task.title}</span>
            <time>{report.at ? formatAdmiralRelativeTime(report.at, language, now) : ""}</time>
          </>
        )}>
          <div className="admiral-task-report-body">
            <AdmiralAutoReportHeader delegationIds={report.ids} delegationsById={delegationsById}
              taskforces={state?.taskforces} streaming={report.streaming} receivedAt={undefined} language={language} />
            <OpenUIPluginBoundary port={openUIOpen} language={language}>
              <OpenUIEntityAvatarContext.Provider value={renderAdmiralOpenUIEntityAvatar}>
                <StreamedMarkdown text={report.text} streaming={report.streaming} preserveStreamingDom
                  className="agent-chat-answer-body markdown-body group-chat-md" language={language} siteLinks openui />
              </OpenUIEntityAvatarContext.Provider>
            </OpenUIPluginBoundary>
          </div>
        </ActivityDisclosure>
      );
    };
    return (
      <div
        key={task.id}
        className={`admiral-task-group${attention ? " is-attention" : ""}${isArchivedMatch ? " is-archived" : ""}`}
        data-admiral-task-item={task.id}
        data-task-status={task.status}
      >
        <button
          type="button"
          className="admiral-task-head"
          data-testid="admiral-task-row"
          aria-expanded={!collapsed}
          title={collapsed && subtext ? `${task.title} · ${subtext} · ${metaLabel}` : undefined}
          onClick={event => {
            if (!collapsed) return leaveTask();
            origin.current = event.currentTarget;
            setSelection({ id: task.id, leaving: false });
          }}
        >
          <span className="admiral-task-emoji-wrap" aria-hidden="true">
            <span className="admiral-task-emoji">{task.emoji}</span>
            <span className={`admiral-task-status-pin admiral-rail-status-dot ${dotClass}`} />
          </span>
          <span className="admiral-task-head-text">
            <span className="admiral-task-title-line">
              <span className="admiral-task-title">{task.title}</span>
              <span className="admiral-task-time">{metaLabel}</span>
            </span>
            {collapsed && subtext ? (
              <span className="admiral-task-desc">{subtext}</span>
            ) : null}
          </span>
          <span className="commodore-objective-panel-chevron" aria-hidden="true">
            <RowChevronGlyph />
          </span>
        </button>

        {!collapsed && (
          <section className="admiral-task-info">
            <h4>{t("admiral.rail.operationDetails")}</h4>
            <p>{task.description}</p>
            {task.hold ? (
              <div className="admiral-operation-hold" data-testid="admiral-operation-hold">
                <div className="admiral-operation-hold-copy">
                  <strong>{t("admiral.rail.holdTitle")}</strong>
                  <p>{holdReasonText}</p>
                  {advanceErrorByTask[task.id] ? (
                    <p className="admiral-operation-hold-error" role="alert">{advanceErrorByTask[task.id]}</p>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="admiral-operation-advance-btn"
                  data-testid={`admiral-advance-btn-${task.id}`}
                  disabled={advancingTaskId !== null}
                  aria-busy={advancingTaskId === task.id || undefined}
                  onClick={() => void handleAdvanceWave(task.id)}
                >
                  {t("admiral.rail.holdAdvance")}
                </button>
              </div>
            ) : null}
            {branches.length > 0 && <h4>{language === "ko" ? "담당 사령관과 목표" : "Commodores and objectives"}</h4>}
          <ul className="admiral-task-owners" aria-label={t("admiral.rail.delegationsHeading")}>
            {branches.map((branch) => {
              const firstAsk = branch.openAsks[0];
              const directPreview = branch.objectives.length === 0
                ? (branch.allExcluded
                  ? t("admiral.status.excluded")
                  : (formatAdmiralAttentionReason(branch.attentionReason, language)
                    || formatAdmiralAttentionReason(branch.directSummary, language)
                    || formatAdmiralAttentionReason(branch.latestReply, language)
                    || delegationStatusLabel(branch.status, language)))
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
                        if (branch.targetKind === "taskforce" && branch.taskforceId) {
                          if (nav?.openTaskforce) {
                            nav.openTaskforce(branch.taskforceId);
                            return;
                          }
                          if (isEmbedded) onEmbeddedClose?.();
                          else if (isDrawerViewport) closeAdmiralRailDrawer();
                          openTaskforce(branch.taskforceId);
                        } else if (nav?.openCommodore) {
                          nav.openCommodore(branch.commodoreId);
                        } else {
                          if (isEmbedded) onEmbeddedClose?.();
                          else if (isDrawerViewport) closeAdmiralRailDrawer();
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
                      <span
                        className="admiral-task-direct-preview"
                        title={stripMarkdownToPlainText(directPreview)}
                      >
                        {stripMarkdownToPlainText(directPreview)}
                      </span>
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
                            onOpen={() => handleOpenObjective(objective.objectiveId)}
                          />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
            {upcomingWaves.length > 0 ? (
              <div className="admiral-operation-upcoming" data-testid="admiral-operation-upcoming">
                <h4>{t("admiral.rail.upcomingHeading")}</h4>
                {upcomingWaves.map(([wave, ships]) => (
                  <div key={wave} className="admiral-operation-upcoming-wave">
                    <span className="admiral-operation-upcoming-label">
                      {t("admiral.rail.upcomingWave", { wave })}
                    </span>
                    <ul className="admiral-operation-upcoming-list">
                      {ships.map((ship) => {
                        const targetId = ship.commodoreId ?? ship.taskforceId ?? ship.id;
                        const targetName = crewNameById.get(targetId) ?? targetId;
                        return (
                          <li key={ship.id} className="admiral-operation-upcoming-item">
                            <strong>{targetName}</strong>
                            <span>{ship.goal}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            ) : null}
            {canRecall ? (
              <div className="admiral-operation-actions">
                {recallFailedTaskId === task.id ? (
                  <p className="admiral-operation-recall-error" role="alert">{t("admiral.recall.failed")}</p>
                ) : null}
                <button
                  type="button"
                  className="admiral-operation-recall-btn"
                  data-testid={`admiral-panel-recall-btn-${task.id}`}
                  disabled={recallingTaskId !== null}
                  aria-busy={recallingTaskId === task.id || undefined}
                  onClick={() => void handleRecallFromPanel(task.id)}
                >
                  {t("admiral.rail.recallOperation")}
                </button>
              </div>
            ) : null}
          </section>
        )}
        {reports[0] && renderReport(reports[0], 0)}
        {reports.length > 1 && (
          <ActivityDisclosure more label={
            <>
              {!historyComplete ? (language === "ko" ? "이전 보고" : "Earlier reports")
                : language === "ko" ? `이전 보고 ${reports.length - 1}건` : `${reports.length - 1} earlier reports`}
              <span className="admiral-more-action">
                <span>{language === "ko" ? "더보기" : "Show"}</span>
                <span>{language === "ko" ? "접기" : "Hide"}</span>
              </span>
            </>
          }>
            {reports.slice(1).map((report, index) => renderReport(report, index + 1))}
          </ActivityDisclosure>
        )}
      </div>
    );
  };

  const closeButton = (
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
  );

  const handleOpenSheetCommodore = () => {
    const owner = shownObjectiveId && findAnyObjective(shownObjectiveId)?.commodoreId;
    if (!owner) return;
    if (isDrawerViewport) closeAdmiralRailDrawer();
    openCommodoreConversation(owner);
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
        <div ref={embeddedSurfaceRef} className="commodore-objective-panel-stage admiral-activity-stage">
          <div className="commodore-objective-panel-search-wrap admiral-activity-search" inert={detailOpen}>
            <div className="commodore-objective-panel-top-row">
              <div className="admiral-navigation">
                <button type="button" className="admiral-all" ref={backRef} inert={!focused} onClick={leaveTask}>
                  <RowChevronGlyph />{language === "ko" ? "전체 작전" : "All operations"}
                </button>
                <div className="commodore-objective-panel-search" inert={focused}>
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
              </div>
              {!detailOpen && closeButton}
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
            <div ref={listContainerRef} className="commodore-objective-panel-list admiral-pane" inert={detailOpen || focused} data-hidden={focused}>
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
                        open={isSectionOpen("attention")}
                        onToggle={() => toggleSection("attention")}
                      >
                        {attentionRows.map(row => renderTaskItem(row))}
                      </ObjectiveStatusSection>
                    ) : null}

                    {showActive && activeRows.length > 0 ? (
                      <ObjectiveStatusSection
                        section="active"
                        idBase={sectionIdBase}
                        label={`${t("admiral.rail.section.active")} (${activeRows.length})`}
                        open={isSectionOpen("active")}
                        onToggle={() => toggleSection("active")}
                      >
                        {activeRows.map(row => renderTaskItem(row))}
                      </ObjectiveStatusSection>
                    ) : null}

                    {showRecent && recentRows.length > 0 ? (
                      <ObjectiveStatusSection
                        section="recent"
                        idBase={sectionIdBase}
                        label={`${t(isSearching ? "admiral.rail.finished" : "admiral.rail.section.recent")} (${recentRows.length})`}
                        action={!isSearching && isSectionOpen("recent") && state && hasUnacknowledgedTasks(state) ? (
                          <button
                            type="button"
                            className="admiral-task-acknowledge"
                            onClick={() => void acknowledgeAdmiral()}
                          >
                            {t("admiral.rail.acknowledgeAll")}
                          </button>
                        ) : null}
                        open={isSectionOpen("recent")}
                        onToggle={() => toggleSection("recent")}
                      >
                        {recentRows.map(row => renderTaskItem(row))}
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
            <div ref={detailRef} className="commodore-objective-panel-list admiral-pane"
              inert={detailOpen || !focused} data-hidden={!focused}
              onTransitionEnd={event => {
                if (event.target === event.currentTarget && event.propertyName === "opacity" && selection?.leaving) {
                  setSelection(null);
                }
              }}>
              <div className="commodore-objective-panel-list-content">
                {selected && renderTaskItem(selected, false)}
              </div>
            </div>
          </div>
          <div
            className="commodore-objective-panel-detail"
            inert={!detailOpen}
            onTransitionEnd={(event) => {
              if (!detailOpen && event.target === event.currentTarget && event.propertyName === "transform") {
                setLeavingObjectiveId(null);
              }
            }}
          >
            {shownObjectiveId ? (
              <CommandBoardCardSheet
                key={shownObjectiveId}
                objectiveId={shownObjectiveId}
                accent={admiralAccent}
                closing={!railVisible || !detailOpen}
                language={language}
                hideWorldShortcut={isEmbedded}
                backLabel={t("admiral.rail.backAria")}
                autoFocusClose={detailAutoFocus.active}
                onClose={handleBackToList}
                headerAction={detailOpen ? closeButton : undefined}
                resolveTimeline={!nav}
                onOpenCommodore={nav ? undefined : handleOpenSheetCommodore}
                onOpenObjective={nav ? null : undefined}
                onSelectObjective={handleSelectRelatedObjective}
              />
            ) : null}
          </div>
        </div>
      )}
    />
  );
}
