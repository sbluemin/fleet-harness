import { objectiveProgress } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { SwarmGlyph } from "../../objectives/client/swarm-glyph.js";
import { type ReactNode, type RefObject, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import {
  compareTasksNewestFirst,
  isTaskVisibleByDefault,
  type AdmiralCommodoreObjectiveSummary,
  type AdmiralDelegation,
  type AdmiralDelegationStatus,
  type AdmiralOpenAsk,
  type AdmiralPlanShip,
  type AdmiralTask,
  type AdmiralTranscriptEntry,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { commodoreAvatarKey, type MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { useConsoleState } from "../../../core/client/src/hooks/use-store.js";
import { getT as getConsoleT } from "../../../core/client/src/i18n/index.js";
import { linkAdmiralReport } from "./admiral-report-reply.js";
import { useLiveObjectiveRows } from "../../commodore/client/use-live-objective-rows.js";
import { CommandBoardCardSheet } from "../../workspace/client/command-board/command-board-card-sheet.js";
import { movePanelTitle, PanelFadeSwitch, panelSheetTitle } from "../../commodore/client/panel-fade.js";
import {
  findAnyObjective,
  findFinishedObjective,
  finishedObjectivesRevision,
  subscribeFinishedObjectivesStore,
  useAllObjectives,
} from "../../objectives/client/objectives-state.js";
import { KeyedAvatar } from "../../workspace/client/avatars.js";
import { getContextRailState, setContextFlyout } from "../../workspace/client/conversation/context-rail/store.js";
import {
  ClusterRowProgressRing,
  CompactObjectiveStatusChip,
  SideBarClusterRow,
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
import { prefersReducedMotion } from "../../commodore/client/motion.js";
import { ADMIRAL_ACTIVITY_PANEL_WIDTH_KEY } from "../../../core/client/src/runtime/screen-storage.js";
import { useAdmiralDrawerMode } from "./admiral-panel-layout.js";
import { ObjectiveSectionFold, ObjectiveStatusSection } from "../../commodore/client/objective-status-section.js";
import { admiralAccent } from "./admiral-accent.js";
import { useAdmiralNavigation } from "./admiral-nav-context.js";
import {
  ADMIRAL_CONNECTION_CHANGED,
  acknowledgeAdmiral,
  closeAdmiralRailDrawer,
  fetchAdmiralTaskHistory,
  focusAdmiralAsk,
  focusAdmiralReport,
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
import { useAdmiralOperationAdvance } from "./admiral-operation-hold.js";
import { formatAdmiralAttentionReason, formatAdmiralRelativeTime, getAdmiralT, type AdmiralLanguage } from "./i18n.js";
import { admiralReportLines, admiralSummaryLine, admiralSummaryLines } from "./admiral-summary-line.js";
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
  readonly executionMode?: ExecutionMode | undefined;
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

function resolveObjectiveSummary(
  base: {
    readonly executionMode?: ExecutionMode | undefined;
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
    const { done: missionsDone, total: missionsTotal } = objectiveProgress({ ...live, missions: Array.isArray(live.missions) ? live.missions : [] });
    const status: "open" | "done" | "archived" = live.done
      ? "done"
      : live.archived
        ? "archived"
        : "open";
    return {
      objectiveId: base.objectiveId,
      ...(ownerId ? { commodoreId: ownerId } : {}),
      executionMode: live.executionMode,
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
    executionMode: summary?.executionMode ?? base.executionMode,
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

interface TaskRow {
  readonly task: AdmiralTask;
  readonly branches: readonly TaskCommodoreBranch[];
  readonly visibleByDefault: boolean;
  readonly attention: boolean;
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
  const summary = admiralReportLines(latest?.summary, language);
  const lines = summary.length > 0 ? summary : admiralReportLines(latest?.latestReply, language);
  return lines.find((line) => /병합|머지|변경\s*없|\bmerged?\b|\bno changes?\b/i.test(line))
    ?? (lines.join(" · ") || getAdmiralT(language)("admiral.rail.taskStatus.completed"));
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

/** 목표 제목과 상태만 적은 이유. 줄에 이미 상태가 있어 다른 설명이 있으면 그쪽을 쓴다. */
const isObjectiveStateReason = (reason: string | null) => /(?:^| · )(?:stopped|failed)$/u.test(reason?.trim() ?? "");

/** 목표를 멈춘 것은 실패가 아니다. 서버는 그 이유를 `제목 · stopped`로 적는다. */
const isStoppedReason = (reason: string | null) => /(?:^| · )stopped$/u.test(reason?.trim() ?? "");

function taskStatusLabel({ task, branches, attention }: TaskRow, language: AdmiralLanguage): string {
  const t = getAdmiralT(language);
  if (attention) {
    if (branches.some((branch) => branch.openAsks.length > 0)) return t("admiral.rail.status.needsAnswer");
    const failed = branches.filter((branch) => !branch.allExcluded && !branch.recovered && branch.status === "failed");
    if (failed.some((branch) => !isStoppedReason(branch.attentionReason))) return t("admiral.status.failed");
    return failed.length > 0 || task.hold ? t("admiral.rail.status.paused") : t("admiral.rail.section.attention");
  }
  if (task.status === "completed") return t("admiral.status.completed");
  if (task.status === "cancelled") return t("admiral.status.cancelled");
  return t(task.status === "closed" ? "admiral.rail.status.closed" : "admiral.status.working");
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
                text={<><SwarmGlyph mode={objective.executionMode} />{title}</>}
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

const ChatGlyph = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.5 3.5h11V11H8l-3 2.5V11H2.5z" />
  </svg>
);

function objectiveRowTitle(listEl: HTMLElement | null, objectiveId: string): HTMLElement | null {
  for (const item of listEl?.querySelectorAll<HTMLElement>("[data-admiral-objective-item]") ?? []) {
    if (item.dataset.admiralObjectiveItem === objectiveId) return item.querySelector<HTMLElement>(".side-bar-cluster-row-head");
  }
  return null;
}

/** 작전의 가장 최근 보고. 전문은 채팅에만 두고 여기서는 그 자리와 첫 줄만 쓴다. */
interface TaskReport {
  readonly seq: number;
  readonly text: string;
  readonly at: number;
  readonly delegationId: string;
  /** 여러 작전을 묶은 보고. 첫 줄이 다른 작전 이야기일 수 있어 요약으로 쓰지 않는다. */
  readonly shared: boolean;
}

function reportTime(at: number, language: AdmiralLanguage, now: number): string {
  return new Date(at).toDateString() === new Date(now).toDateString()
    ? new Intl.DateTimeFormat(language, { hour: "numeric", minute: "2-digit" }).format(at)
    : formatAdmiralRelativeTime(at, language, now);
}

function markQuery(text: string, needle: string): ReactNode {
  const at = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (at < 0) return text;
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + needle.length)}</mark>{text.slice(at + needle.length)}</>;
}

const FOLD_FOLLOW_MS = 340;

/**
 * 하나를 펼치면 앞서 펼친 것이 접힌다. 그 높이만큼 목록이 밀려도 누른 줄은 제자리에 두고, 펼친 내용이 아래로 넘치면 마저 보인다.
 * 사람이 그 사이 스크롤하면 멈춘다.
 */
function followFold(list: HTMLElement, head: HTMLElement, opening: boolean): () => void {
  const top = head.getBoundingClientRect().top;
  const until = performance.now() + FOLD_FOLLOW_MS;
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    list.removeEventListener("wheel", stop);
    list.removeEventListener("touchmove", stop);
  };
  const tick = () => {
    list.scrollTop += head.getBoundingClientRect().top - top;
    if (performance.now() < until) {
      frame = requestAnimationFrame(tick);
      return;
    }
    stop();
    const row = head.closest("[data-admiral-task-item]")?.getBoundingClientRect();
    if (!opening || !row) return;
    const view = list.getBoundingClientRect();
    const hidden = Math.min(row.bottom - view.bottom + 8, row.top - view.top);
    if (hidden > 1) list.scrollBy({ top: hidden, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  };
  list.addEventListener("wheel", stop, { passive: true });
  list.addEventListener("touchmove", stop, { passive: true });
  frame = requestAnimationFrame(tick);
  return stop;
}

function AdvanceWaveAction({ task, language }: { readonly task: AdmiralTask; readonly language: AdmiralLanguage }) {
  const t = getAdmiralT(language);
  const { busy, error, advance } = useAdmiralOperationAdvance({ task, language });
  return (
    <>
      <button
        type="button"
        className="admiral-task-decide-btn"
        data-testid={`admiral-advance-btn-${task.id}`}
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={() => void advance()}
      >
        {t("admiral.rail.holdAdvance")}
      </button>
      {error ? <p className="admiral-task-need-error" role="alert">{error}</p> : null}
    </>
  );
}

/**
 * 제독 우측 활동 패널.
 * `state.tasks` 단일 기준으로 요청(태스크) → 사령관 → 목표(또는 직접 처리 결과) 계층을 표시한다.
 * 작전은 제목·상태·시간 한 줄로 접혀 있고 누른 자리에서 하나씩 펼쳐진다. 정할 것과 단추는 접혀 있어도 보인다.
 * 기본 목록은 24시간 지난 완료·취소 및 정리된 태스크를 숨기고, 검색 시 전체 기록을 노출한다.
 */
export function AdmiralActivityPanel({ language, embeddedOpen, onEmbeddedClose }: AdmiralActivityPanelProps) {
  const t = getAdmiralT(language);
  const nav = useAdmiralNavigation();
  const isEmbedded = embeddedOpen !== undefined;
  const snap = useAdmiralSnapshot();
  const state = snap.state;
  const consoleState = useConsoleState();
  const liveObjectiveRowsById = useLiveObjectiveRows(consoleState);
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
  const { isDrawer: isDrawerViewportRaw, dockStageWidth, areaWidth } = useAdmiralDrawerMode();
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
  const listCloseRef = useRef<HTMLButtonElement | null>(null);
  const sheetCloseRef = useRef<HTMLButtonElement | null>(null);
  const embeddedSurfaceRef = useRef<HTMLDivElement | null>(null);
  const shownObjectiveRef = useRef<string | null>(null);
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
  /** 펼친 작전은 하나뿐이다. */
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const stopFollowRef = useRef<(() => void) | null>(null);
  const [revealedTaskId, setRevealedTaskId] = useState<string | null>(null);
  /** 기본 목록에서 내려간 작전을 대화의 멘션에서 열 때 서버에서 읽은 것. */
  const [revealedPast, setRevealedPast] = useState<{ readonly task: AdmiralTask; readonly delegations: readonly AdmiralDelegation[] } | null>(null);
  const [expandedObjectiveId, setExpandedObjectiveId] = useState<string | null>(null);
  const [recallingTaskId, setRecallingTaskId] = useState<string | null>(null);
  const [recallFailedTaskId, setRecallFailedTaskId] = useState<string | null>(null);
  const listScrollTopRef = useRef(0);
  const lastObjectiveRowRef = useRef<string | null>(null);

  // 켜둔 화면에서도 완료·취소 24시간 경과 시 자동으로 목록을 갱신한다.
  const tasks = state?.tasks ?? [];
  const [expiryTick, setExpiryTick] = useState(0);
  const now = Date.now();
  useEffect(() => {
    const nextExpiryMs = nextAdmiralTaskExpiryDelayMs(tasks);
    if (nextExpiryMs === null) return;
    const timer = window.setTimeout(() => setExpiryTick((v) => v + 1), nextExpiryMs);
    return () => window.clearTimeout(timer);
  }, [tasks, expiryTick]);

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
    setOpenTaskId(null);
    setRevealedTaskId(null);
    setExpandedObjectiveId(null);
    listScrollTopRef.current = 0;
    lastObjectiveRowRef.current = null;
  }, [snap.connectionEpoch]);

  useEffect(() => { setRevealedPast(null); }, [snap.connectionEpoch, clearedThrough]);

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
    for (const item of revealedPast?.delegations ?? []) map.set(item.id, item);
    for (const item of historySearchDelegations) map.set(item.id, item);
    for (const item of delegations) map.set(item.id, item);
    return map;
  }, [delegations, historySearchDelegations, revealedPast]);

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

  const buildRow = useCallback((task: AdmiralTask, visibleByDefault: boolean): TaskRow => {
    const branches = buildTaskCommodoreBranches(
      task,
      delegationsById,
      commodoreObjectiveMap,
      liveObjectivesById,
    );
    const attention = isAttentionTask(task, branches);
    return {
      task,
      branches,
      visibleByDefault,
      attention,
    };
  }, [delegationsById, commodoreObjectiveMap, liveObjectivesById]);

  const taskRows = useMemo(() => {
    void finishedRevision;
    void expiryTick;
    const at = Date.now();
    return tasks.map((task) => buildRow(task, isTaskVisibleByDefault(task, at)));
  }, [tasks, buildRow, finishedRevision, expiryTick]);
  const taskRowsRef = useRef(taskRows);
  taskRowsRef.current = taskRows;

  const taskHead = (taskId: string) => [...listContainerRef.current?.querySelectorAll<HTMLElement>("[data-admiral-task-item]") ?? []]
    .find((item) => item.dataset.admiralTaskItem === taskId)
    ?.querySelector<HTMLButtonElement>(".admiral-task-head");

  const follow = (head: HTMLElement, opening: boolean) => {
    stopFollowRef.current?.();
    stopFollowRef.current = listContainerRef.current && followFold(listContainerRef.current, head, opening);
  };
  useEffect(() => () => stopFollowRef.current?.(), []);

  const toggleTask = (taskId: string, head: HTMLElement) => {
    const opening = openTaskId !== taskId;
    setOpenTaskId(opening ? taskId : null);
    follow(head, opening);
  };

  // 대화 위임 링크 등으로 특정 태스크 노출이 요청되면 검색·필터·해당 섹션 접힘을 풀고 그 자리에서 펼친다.
  useEffect(() => {
    if (snap.railOpenRequestNonce === prevRailOpenNonceRef.current) return;
    prevRailOpenNonceRef.current = snap.railOpenRequestNonce;
    const targetId = snap.revealTaskId;
    if (!targetId) return;
    setExpandedObjectiveId(null);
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
    setRevealedTaskId(targetId);
    setOpenTaskId(targetId);
    let frame = 0;
    const show = () => {
      frame = window.requestAnimationFrame(() => {
        const head = taskHead(targetId);
        if (!head) return;
        head.scrollIntoView?.({ block: "nearest" });
        head.focus({ preventScroll: true });
        follow(head, true);
      });
    };
    if (targetRow) show();
    else {
      let live = true;
      void fetchAdmiralTaskHistory({ query: targetId }).then((page) => {
        const task = page?.tasks.find((item) => item.id === targetId);
        if (!live || !page || !task) return;
        setRevealedPast({ task, delegations: page.delegations });
        show();
      }, () => {});
      return () => {
        live = false;
        window.cancelAnimationFrame(frame);
      };
    }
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

  // 검색할 때만 대화에서 원 요청과 제외 요청을 한 번에 찾는다.
  const matchingSourceSeqs = useMemo(() => {
    const matching = new Set<number>();
    if (!normalizedQuery) return matching;
    for (const entry of snap.transcript) {
      if (entry.kind === "message" && entry.seq > clearedThrough && entry.text.toLowerCase().includes(normalizedQuery)) {
        matching.add(entry.seq);
      }
    }
    return matching;
  }, [snap.transcript, clearedThrough, normalizedQuery]);

  /** 맞지 않으면 null, 접힌 줄에 보이는 글에 맞으면 "", 펼쳐야 보이는 곳에 맞으면 그 줄. */
  const queryMatch = useCallback((row: TaskRow): string | null => {
    if (!normalizedQuery) return "";
    const has = (text: string | null | undefined) => text?.toLowerCase().includes(normalizedQuery) === true;
    const { task, branches } = row;
    if (has(task.title) || task.emoji.includes(trimmedQuery)) return "";
    if (task.hold && (has(task.hold.reason) || has(formatAdmiralAttentionReason(task.hold.reason, language)))) return "";
    if (branches.some((branch) => branch.openAsks[0]?.ask.questions.some((q) => has(q.text)))) return "";
    if (has(task.description)) return task.description;
    for (const branch of branches) {
      if (has(branch.commodoreAlias)) return t("admiral.rail.match.owner", { name: branch.commodoreAlias });
      const objective = branch.objectives.find((obj) => has(obj.title));
      if (objective?.title) return t("admiral.rail.match.objective", { title: objective.title });
      const reason = formatAdmiralAttentionReason(branch.attentionReason, language);
      if (has(reason) || has(branch.attentionReason)) return reason;
      for (const text of [branch.directSummary, branch.latestReply]) {
        if (has(text)) return admiralSummaryLines(text, language).find(has) ?? "";
      }
      const ask = branch.openAsks.find(({ ask }) => has(ask.reason) || ask.questions.some((q) => has(q.text)))?.ask;
      if (ask) return ask.questions.find((q) => has(q.text))?.text ?? ask.reason;
    }
    const ship = task.upcoming?.find((item) => has(item.goal) || has(crewNameById.get(item.commodoreId ?? item.taskforceId ?? "")));
    if (ship) return `${crewNameById.get(ship.commodoreId ?? ship.taskforceId ?? "") ?? ""} · ${ship.goal}`;
    const inRequest = task.sourceMessageSeqs.some((seq) => matchingSourceSeqs.has(seq))
      || task.delegationIds.some((id) => matchingSourceSeqs.has(delegationsById.get(id)?.excludedByMessageSeq ?? -1));
    return inRequest ? t("admiral.rail.match.request") : null;
  }, [normalizedQuery, trimmedQuery, language, t, crewNameById, matchingSourceSeqs, delegationsById]);

  const pastRow = useMemo(
    () => (revealedPast && !localTaskIds.has(revealedPast.task.id) ? buildRow(revealedPast.task, false) : null),
    [revealedPast, localTaskIds, buildRow],
  );

  const candidateRows = useMemo(
    () => (isSearching
      ? [...taskRows.filter((row) => queryMatch(row) !== null), ...historySearchRows]
      : [...taskRows.filter((row) => row.visibleByDefault || row.task.id === revealedTaskId), ...(pastRow ? [pastRow] : [])]
    ).sort((a, b) => compareTasksNewestFirst(a.task, b.task)),
    [taskRows, historySearchRows, isSearching, queryMatch, revealedTaskId, pastRow],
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

  /** 채팅을 덮는 서랍이면 걷는다. 나란히 선 패널은 그대로 둔다. */
  const uncoverChat = useCallback(() => {
    if (isEmbedded) onEmbeddedClose?.();
    else if (isDrawerViewport) closeAdmiralRailDrawer();
  }, [isDrawerViewport, isEmbedded, onEmbeddedClose]);

  const handleDecideAsk = useCallback((delegationId: string, askId: string) => {
    uncoverChat();
    focusAdmiralAsk(delegationId, askId);
  }, [uncoverChat]);

  const handleViewReport = useCallback((seq: number) => {
    uncoverChat();
    focusAdmiralReport(seq);
  }, [uncoverChat]);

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
    const list = listContainerRef.current;
    if (expandedObjectiveId) {
      shownObjectiveRef.current = expandedObjectiveId;
      if (list) listScrollTopRef.current = list.scrollTop;
      if (lastObjectiveRowRef.current === expandedObjectiveId) {
        movePanelTitle(objectiveRowTitle(list, expandedObjectiveId), panelSheetTitle(embeddedSurfaceRef.current, false));
      }
      return;
    }
    if (list) list.scrollTop = listScrollTopRef.current;
    if (lastObjectiveRowRef.current) {
      const targetId = lastObjectiveRowRef.current;
      lastObjectiveRowRef.current = null;
      if (targetId === shownObjectiveRef.current) {
        movePanelTitle(panelSheetTitle(embeddedSurfaceRef.current, true), objectiveRowTitle(list, targetId));
      }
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

  const handleEscape = useCallback((event: globalThis.KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (expandedObjectiveId !== null) {
      setExpandedObjectiveId(null);
      return;
    }
    if (isEmbedded) {
      onEmbeddedClose?.();
      return;
    }
    setAdmiralRailOpen(false, isDrawerViewport);
  }, [expandedObjectiveId, isDrawerViewport, isEmbedded, onEmbeddedClose]);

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

  const taskByDelegation = useMemo(() => {
    const map = new Map<string, string>();
    for (const task of [...(revealedPast ? [revealedPast.task] : []), ...historySearchTasks, ...tasks]) {
      for (const id of task.delegationIds) map.set(id, task.id);
    }
    return map;
  }, [revealedPast, historySearchTasks, tasks]);

  const reportByTask = useMemo(() => {
    const map = new Map<string, TaskReport>();
    const add = (entry: AdmiralTranscriptEntry) => {
      if (entry.kind !== "text" || entry.planId || !entry.reportDelegationIds?.length || !entry.text.trim()) return;
      const owners = new Map<string, string>();
      for (const id of entry.reportDelegationIds) {
        const taskId = taskByDelegation.get(id);
        if (taskId && !owners.has(taskId)) owners.set(taskId, id);
      }
      for (const [taskId, delegationId] of owners) {
        map.set(taskId, { seq: entry.seq, text: entry.text, at: entry.at, delegationId, shared: owners.size > 1 });
      }
    };
    // 대화에서 더 불러온 구간은 별도로 조회한 보고와 겹친다.
    const first = snap.transcript[0]?.seq ?? Infinity;
    for (const entry of snap.olderReports ?? []) if (entry.seq < first) add(entry);
    for (const entry of snap.transcript) add(entry);
    return map;
  }, [snap.olderReports, snap.transcript, taskByDelegation]);

  const renderTaskItem = (row: TaskRow) => {
    const { task, branches, attention, visibleByDefault } = row;
    const isArchivedMatch = !visibleByDefault;
    const open = openTaskId === task.id;
    const statusLabel = taskStatusLabel(row, language);
    const dotClass = taskDotClass(task, attention, branches);
    const report = reportByTask.get(task.id);
    const reportLines = report && !report.shared ? admiralReportLines(report.text, language) : [];
    const timeText = formatAdmiralRelativeTime(task.completedAt ?? task.updatedAt, language, now);
    const metaLabel = isArchivedMatch
      ? `${t("admiral.rail.archivedTag")} · ${timeText}`
      : timeText;
    const upcomingCount = task.upcoming?.length ?? 0;
    const canRecall = task.archivedAt === undefined && (task.status === "active" || task.status === "attention" || upcomingCount > 0);
    const upcomingWaves = groupUpcomingWaves(task.upcoming);
    const matchNote = isSearching ? queryMatch(row) : null;
    const foldId = `${sectionIdBase}-task-${task.id}`;

    const asks = branches.flatMap((branch) => branch.openAsks);
    const firstAsk = asks[0];
    const reasons = branches.flatMap((branch) => branch.attentionReason ?? []);
    const attentionReason = reasons.find((reason) => !isObjectiveStateReason(reason));
    const branchSummary = branches
      .map((branch) => admiralReportLines(branch.directSummary ?? branch.latestReply, language).join(" "))
      .find(Boolean);

    // 접혀 있어도 정할 것과 그 단추는 보인다.
    const needs: { readonly key: string; readonly text: string; readonly action: ReactNode }[] = [];
    if (firstAsk) {
      const question = firstAsk.ask.questions[0]?.text || formatAdmiralAttentionReason(firstAsk.ask.reason, language) || firstAsk.ask.reason;
      needs.push({
        key: firstAsk.ask.id,
        text: asks.length > 1 ? `${question} · ${t("admiral.rail.moreAsks", { n: asks.length - 1 })}` : question,
        action: (
          <button
            type="button"
            className="admiral-task-decide-btn"
            data-testid={`admiral-task-decide-${firstAsk.ask.id}`}
            onClick={() => handleDecideAsk(firstAsk.delegationId, firstAsk.ask.id)}
          >
            {t("admiral.rail.action.decideShort")}
          </button>
        ),
      });
    }
    if (task.hold) {
      const reason = formatAdmiralAttentionReason(task.hold.reason, language) ?? task.hold.reason;
      needs.push({
        key: "hold",
        text: upcomingCount > 0 ? `${reason} · ${t("admiral.rail.upcomingBadge", { n: upcomingCount })}` : reason,
        action: <AdvanceWaveAction task={task} language={language} />,
      });
    }
    // 정할 것 자리에 쓴 글은 요약에서 되풀이하지 않는다.
    const lead = attention && needs.length === 0
      ? reportLines[0]
        || formatAdmiralAttentionReason(attentionReason, language)
        || branchSummary
        || formatAdmiralAttentionReason(reasons[0], language)
        || task.description
      : null;
    const summary = [
      reportLines.slice(lead ? 1 : 0).join(" "),
      task.status === "completed" && !attention ? taskConclusion(branches, language) : branchSummary,
      task.description,
    ].find((text) => text && text !== lead);
    if (lead) {
      needs.push({
        key: "reply",
        text: lead,
        action: report ? (
          <button
            type="button"
            className="admiral-task-decide-btn"
            data-testid={`admiral-task-reply-${task.id}`}
            onClick={() => linkAdmiralReport({ seq: report.seq, delegationId: report.delegationId, title: task.title }, uncoverChat)}
          >
            {t("admiral.rail.action.replyInChat")}
          </button>
        ) : null,
      });
    }

    return (
      <div
        key={task.id}
        className={`admiral-task-group${open ? " is-open" : ""}${attention ? " is-attention" : ""}${isArchivedMatch ? " is-archived" : ""}`}
        data-admiral-task-item={task.id}
        data-task-status={task.status}
      >
        <button
          type="button"
          className="admiral-task-head"
          data-testid="admiral-task-row"
          aria-expanded={open}
          aria-controls={foldId}
          title={open ? undefined : [task.title, statusLabel, metaLabel].join(" · ")}
          onClick={(event) => toggleTask(task.id, event.currentTarget)}
        >
          <span className="admiral-task-emoji-wrap" aria-hidden="true">
            <span className="admiral-task-emoji">{task.emoji}</span>
            <span className={`admiral-task-status-pin admiral-rail-status-dot ${dotClass}`} />
          </span>
          <span className="admiral-task-title">{markQuery(task.title, normalizedQuery)}</span>
          <span className={`admiral-task-status ${dotClass}`}>{statusLabel}</span>
          <span className="admiral-task-time">{metaLabel}</span>
          <span className="commodore-objective-panel-chevron" aria-hidden="true">
            <RowChevronGlyph />
          </span>
        </button>
        {needs.map((need) => (
          <div key={need.key} className="admiral-task-need">
            <p title={open ? undefined : need.text}>{markQuery(need.text, normalizedQuery)}</p>
            {need.action}
          </div>
        ))}
        {matchNote ? <p className="admiral-task-match">{markQuery(matchNote, normalizedQuery)}</p> : null}

        <ObjectiveSectionFold id={foldId} open={open}>
          <section className="admiral-task-info" aria-label={task.title}>
            {summary ? <p className="admiral-task-summary">{summary}</p> : null}
            {report ? (
              <button
                type="button"
                className="admiral-task-report-link"
                data-testid={`admiral-task-report-${task.id}`}
                onClick={() => handleViewReport(report.seq)}
              >
                <ChatGlyph />
                {t("admiral.rail.action.viewReport", { time: reportTime(report.at, language, now) })}
              </button>
            ) : null}
            {branches.length > 0 && <h4>{t("admiral.rail.ownersHeading")}</h4>}
            <ul className="admiral-task-owners" aria-label={t("admiral.rail.delegationsHeading")}>
              {branches.map((branch) => {
                const branchAsk = branch.openAsks.find((ask) => ask !== firstAsk);
                const directPreview = branch.allExcluded
                  ? t("admiral.status.excluded")
                  : branch.objectives.length === 0 && branches.length > 1
                    ? (admiralSummaryLine(branch.attentionReason, language)
                      || admiralSummaryLine(branch.directSummary, language)
                      || admiralSummaryLine(branch.latestReply, language)
                      || delegationStatusLabel(branch.status, language))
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
                            uncoverChat();
                            openTaskforce(branch.taskforceId);
                          } else if (nav?.openCommodore) {
                            nav.openCommodore(branch.commodoreId);
                          } else {
                            uncoverChat();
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

                      {branchAsk ? (
                        <button
                          type="button"
                          className="admiral-task-decide-btn"
                          data-testid={`admiral-task-decide-${branchAsk.ask.id}`}
                          onClick={() => handleDecideAsk(branchAsk.delegationId, branchAsk.ask.id)}
                        >
                          {t("admiral.rail.action.decideShort")}
                        </button>
                      ) : directPreview ? (
                        <span className="admiral-task-direct-preview" title={directPreview}>{directPreview}</span>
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
        </ObjectiveSectionFold>
      </div>
    );
  };

  // 목록과 상세의 닫기 버튼은 함께 교차하므로 각자 두고, 패널 셸에는 지금 보이는 쪽을 알린다.
  useLayoutEffect(() => {
    closeButtonRef.current = detailOpen ? sheetCloseRef.current : listCloseRef.current;
  });
  const closeButton = (ref: RefObject<HTMLButtonElement | null>) => (
    <button
      ref={ref}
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
    const owner = expandedObjectiveId && findAnyObjective(expandedObjectiveId)?.commodoreId;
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
      widthKey={ADMIRAL_ACTIVITY_PANEL_WIDTH_KEY}
      testId="admiral-activity-panel"
      renderBody={() => (
        <div ref={embeddedSurfaceRef} className="commodore-objective-panel-stage admiral-activity-stage">
          <div className="commodore-objective-panel-search-wrap admiral-activity-search panel-fade" inert={detailOpen} data-hidden={detailOpen}>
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
              {closeButton(listCloseRef)}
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

          <div className="commodore-objective-panel-stage panel-fade" data-hidden={detailOpen}>
            <div ref={listContainerRef} className="commodore-objective-panel-list admiral-pane" inert={detailOpen}>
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
                        {attentionRows.map(renderTaskItem)}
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
                        {activeRows.map(renderTaskItem)}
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
          </div>
          <PanelFadeSwitch key={snap.connectionEpoch} className="commodore-objective-panel-detail">
            {expandedObjectiveId ? (
              <CommandBoardCardSheet
                key={expandedObjectiveId}
                objectiveId={expandedObjectiveId}
                accent={admiralAccent}
                closing={!railVisible}
                language={language}
                hideWorldShortcut={isEmbedded}
                backLabel={t("admiral.rail.backAria")}
                autoFocusClose={detailAutoFocus.active}
                onClose={handleBackToList}
                headerAction={closeButton(sheetCloseRef)}
                resolveTimeline={!nav}
                onOpenCommodore={nav ? undefined : handleOpenSheetCommodore}
                onOpenObjective={nav ? null : undefined}
                onSelectObjective={handleSelectRelatedObjective}
              />
            ) : null}
          </PanelFadeSwitch>
        </div>
      )}
    />
  );
}
