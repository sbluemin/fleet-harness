import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import { useConsoleLocale, useT } from "../../../../core/client/src/i18n/index.js";
import type { CoreMessageKey } from "../../../../core/client/src/i18n/messages/index.js";
import { useFleetLead } from "../../../../core/client/src/runtime/fleet-lead.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { CONVERSATION_REFERENCE_MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { resolveObjectiveActivity } from "../../../execution/client/objective-activity.js";
import { commodoreSectionLabel } from "../../../commodore/client/commodore-list.js";
import { commodoreSidebarBuckets } from "../../../commodore/client/sidebar-sections.js";
import { type CommodoreMessageReceipt, messageCommodore, openAsks, readCommodore } from "../../../commodore/client/commodore-state.js";
import { outgoingReference, type CommodoreReferenceValue } from "../../../commodore/client/commodore-reference-input.js";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type { CommodoreAsk } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { ensureFinishedObjectives, finishedObjectives, finishedObjectivesRevision, loadBoard, objectivesApi, subscribeFinishedObjectivesStore } from "../../../objectives/client/objectives-state.js";
import { memberRunState } from "../../../objectives/client/member-run-state.js";
import { livePersonHolds } from "../../../objectives/client/board-commodore.js";
import { myTurnItems } from "../../../objectives/client/my-turn.js";
import { openFollowups } from "../../../objectives/client/followups.js";
import { formatShortDueDate, isDueDateOverdue, useLocalTodayIso } from "../../../objectives/client/local-date.js";
import { isObjectiveStarted, type ObjectiveStartActivity } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { objectiveProgress, missionTitle, type Objective, type ObjectiveMission, type ObjectivePersonHold, type PersonHoldTarget } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ObjectiveCluster } from "../../../objectives/shared/objective-clusters.js";
import type { MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { conversationDecisionText } from "./command-board-conversation.js";
import { messageDelivery } from "../../../execution/client/composer-primitives/message-delivery.js";
import { getActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import { cardDraftKey, reconcileCommandBoardMoves } from "./command-board-store.js";
import { subscribeFlowAsks, useFlowFleetWatch, useFlowMachines, useFlowOrder, useFlowRosters, type FlowMachine } from "./command-board-fleet.js";

export type CommandBoardColumnId = "fresh" | "active" | "review" | "done";

export const COMMAND_BOARD_COLUMNS: readonly {
  readonly id: CommandBoardColumnId;
  readonly labelKey: CoreMessageKey;
  readonly descKey: CoreMessageKey;
}[] = [
  { id: "fresh", labelKey: "commandBoard.col.fresh", descKey: "commandBoard.col.freshDesc" },
  { id: "active", labelKey: "commandBoard.col.active", descKey: "commandBoard.col.activeDesc" },
  { id: "review", labelKey: "commandBoard.col.review", descKey: "commandBoard.col.reviewDesc" },
  { id: "done", labelKey: "commandBoard.col.done", descKey: "commandBoard.col.doneDesc" },
];

export interface CommandBoardPreset {
  readonly id: string;
  readonly labelKey: CoreMessageKey;
  readonly promptKey: CoreMessageKey;
}

/** 사람 차례(personHold) 판단 대상에 대응하는 i18n 라벨 키를 반환한다. */
export function decisionLabelKey(target: PersonHoldTarget) {
  return `commandBoard.decision.${target}` as const;
}

/** 컬럼별 의도 프리셋 — 구상·개시 같은 내부 절차 대신 결과·의도만 전달하면 사령관이 자율 수행한다. */
export const COMMAND_BOARD_PRESETS: Readonly<Record<CommandBoardColumnId, readonly CommandBoardPreset[]>> = {
  fresh: [
    { id: "start", labelKey: "commandBoard.preset.fresh.start", promptKey: "commandBoard.preset.fresh.startPrompt" },
    { id: "reschedule", labelKey: "commandBoard.preset.fresh.reschedule", promptKey: "commandBoard.preset.fresh.reschedulePrompt" },
    { id: "hold", labelKey: "commandBoard.preset.fresh.hold", promptKey: "commandBoard.preset.fresh.holdPrompt" },
  ],
  active: [
    { id: "check", labelKey: "commandBoard.preset.active.check", promptKey: "commandBoard.preset.active.checkPrompt" },
    { id: "steer", labelKey: "commandBoard.preset.active.steer", promptKey: "commandBoard.preset.active.steerPrompt" },
    { id: "wrap", labelKey: "commandBoard.preset.active.wrap", promptKey: "commandBoard.preset.active.wrapPrompt" },
  ],
  review: [
    { id: "complete", labelKey: "commandBoard.preset.review.complete", promptKey: "commandBoard.preset.review.completePrompt" },
    { id: "revise", labelKey: "commandBoard.preset.review.revise", promptKey: "commandBoard.preset.review.revisePrompt" },
  ],
  done: [
    { id: "followup", labelKey: "commandBoard.preset.done.followup", promptKey: "commandBoard.preset.done.followupPrompt" },
    { id: "archive", labelKey: "commandBoard.preset.done.archive", promptKey: "commandBoard.preset.done.archivePrompt" },
  ],
};

/** 카드 상태에 맞는 프리셋 목록을 돌려준다. 검토 대기 중 사람 차례(personHold)가 있으면 완료 프리셋을 대상별 판단 프리셋으로 치환한다. */
export function commandBoardPresets(item: CommandBoardCardItem) {
  const base = COMMAND_BOARD_PRESETS[item.column];
  const decisions =
    item.column === "review"
      ? item.personHolds.map(({ target }) => ({ id: `decision-${target}`, target, labelKey: decisionLabelKey(target) } as const))
      : [];
  if (decisions.length === 0) return base as readonly (CommandBoardPreset | (typeof decisions)[number])[];
  return base.flatMap<CommandBoardPreset | (typeof decisions)[number]>((preset) =>
    preset.id === "complete" ? decisions : [preset],
  );
}

/** 프리셋 문구가 `": "`로 끝나면 사용자가 내용을 덧붙여야 하는 추가 입력형, 아니면 그대로 보내도 되는 완결형이다. */
export function isCommandBoardPresetComplete(prompt: string): boolean {
  return !prompt.endsWith(": ");
}

export type CommandBoardMoveRule =
  | { readonly allowed: true; readonly labelKey: CoreMessageKey; readonly promptKey: CoreMessageKey }
  | { readonly allowed: false; readonly reasonKey: CoreMessageKey };

const MOVE_RULES: Readonly<Record<string, CommandBoardMoveRule>> = {
  "fresh->active": { allowed: true, labelKey: "commandBoard.move.freshToActive.label", promptKey: "commandBoard.move.freshToActive.prompt" },
  "active->review": { allowed: true, labelKey: "commandBoard.move.activeToReview.label", promptKey: "commandBoard.move.activeToReview.prompt" },
  "review->done": { allowed: true, labelKey: "commandBoard.move.reviewToDone.label", promptKey: "commandBoard.move.reviewToDone.prompt" },
  "review->active": { allowed: true, labelKey: "commandBoard.move.reviewToActive.label", promptKey: "commandBoard.move.reviewToActive.prompt" },
  "done->active": { allowed: true, labelKey: "commandBoard.move.doneToActive.label", promptKey: "commandBoard.move.doneToActive.prompt" },
  "active->fresh": { allowed: false, reasonKey: "commandBoard.move.blocked.activeToFresh" },
  "fresh->done": { allowed: false, reasonKey: "commandBoard.move.blocked.freshToDone" },
  "fresh->review": { allowed: false, reasonKey: "commandBoard.move.blocked.freshToReview" },
  "done->fresh": { allowed: false, reasonKey: "commandBoard.move.blocked.doneToFresh" },
  "done->review": { allowed: false, reasonKey: "commandBoard.move.blocked.doneToReview" },
};

/** 드래그 또는 키보드 이동 요청이 사령관 지시로 전환 가능한지 판정한다(낙관 이동 없이 실제 실행 계약을 지킨다). */
export function resolveCommandBoardMove(from: CommandBoardColumnId, to: CommandBoardColumnId): CommandBoardMoveRule | null {
  if (from === to) return null;
  return MOVE_RULES[`${from}->${to}`] ?? null;
}

export interface CommandBoardMoveOption {
  readonly to: CommandBoardColumnId;
  readonly labelKey: CoreMessageKey;
  readonly promptKey: CoreMessageKey;
}

/** 현재 열에서 사령관 지시로 옮길 수 있는 대상 열 목록을 보드 열 순서대로 돌려준다. */
export function availableCommandBoardMoves(from: CommandBoardColumnId): readonly CommandBoardMoveOption[] {
  const out: CommandBoardMoveOption[] = [];
  for (const col of COMMAND_BOARD_COLUMNS) {
    if (col.id === from) continue;
    const rule = resolveCommandBoardMove(from, col.id);
    if (rule?.allowed) out.push({ to: col.id, labelKey: rule.labelKey, promptKey: rule.promptKey });
  }
  return out;
}

/** 키보드 좌/우 한 칸 이동 시 인접 열을 계산한다(경계 밖이면 null). */
export function resolveCommandBoardStepTarget(
  from: CommandBoardColumnId,
  direction: "prev" | "next",
): CommandBoardColumnId | null {
  const index = COMMAND_BOARD_COLUMNS.findIndex((col) => col.id === from);
  if (index === -1) return null;
  const nextIndex = direction === "next" ? index + 1 : index - 1;
  return COMMAND_BOARD_COLUMNS[nextIndex]?.id ?? null;
}

export interface CommandBoardPendingDispatch {
  readonly fromColumn: CommandBoardColumnId;
  readonly targetColumn: CommandBoardColumnId | null;
  readonly acceptedAt: number | null;
  readonly receipt?: CommodoreMessageReceipt | undefined;
}

export function createPendingDispatch(
  item: CommandBoardCardItem,
  targetColumn: CommandBoardColumnId | null,
): CommandBoardPendingDispatch {
  return {
    fromColumn: item.column,
    targetColumn,
    acceptedAt: null,
  };
}

export interface CommandBoardCommodore {
  readonly id: string;
  readonly name: string;
  readonly sectionId: string | null;
  readonly sectionName: string | null;
  readonly autonomous: boolean;
  readonly running: boolean;
  readonly theaterPath: string | null;
  readonly summary: ConsoleCommodoreSummary;
  /** 이 사령관이 사는 머신. 말과 조작은 모두 여기로 간다. */
  readonly server: ServerStore | null;
  /** 대표가 아닌 머신에 산다. 이름 옆에 머신 표시가 선다. */
  readonly away: boolean;
  /** 그 머신과 이어지지 않았다. */
  readonly off: boolean;
}

export interface CommandBoardSectionBucket {
  readonly id: string | null | undefined;
  readonly name: string | null;
  readonly commodores: readonly CommandBoardCommodore[];
}

function cardConversationSummary(
  objective: Pick<Objective, "consultations" | "actions" | "actionCounts" | "decisions">,
  language: "en" | "ko",
) {
  const consultations = objective.consultations.length;
  const steers = objective.actionCounts?.steer ?? objective.actions?.filter((action) => action.kind === "steer").length ?? 0;
  const decisions = objective.decisions.length;
  if (!consultations && !steers && !decisions) return null;

  let latest: Objective["decisions"][number] | undefined;
  for (const decision of objective.decisions) {
    if (!latest || (decision.updatedAt ?? decision.at) >= (latest.updatedAt ?? latest.at)) latest = decision;
  }
  return { consultations, steers, decisions, latestTitle: latest ? conversationDecisionText(latest, language).title : null };
}

export interface CommandBoardCardItem {
  readonly id: string;
  readonly commodoreId: string;
  readonly title: string;
  readonly note: string;
  readonly column: CommandBoardColumnId;
  readonly due: { readonly date: string; readonly overdue: boolean } | null;
  readonly progress: { readonly done: number; readonly total: number } | null;
  readonly doneAt: number | null;
  readonly updatedAt: number;
  readonly hasSession: boolean;
  readonly needsAttention: boolean;
  readonly reviewNote: string | null;
  readonly personHolds: readonly ObjectivePersonHold[];
  readonly memberIssues?: readonly { member: Objective["members"][number]; status: "failed" | "requested" }[];
  readonly conversationSummary: ReturnType<typeof cardConversationSummary>;
  readonly activityLine: string | null;
  readonly mongleState: MongleState;
  readonly objective: Objective;
  readonly cluster: ObjectiveCluster | null;
  /** 이 목표가 사는 머신. */
  readonly server: ServerStore | null;
}

export interface CommandBoardOpenAsk {
  readonly id: string;
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly objectiveId: string | null;
  readonly executionMode?: ExecutionMode | undefined;
  readonly objectiveTitle: string | null;
  readonly text: string;
  readonly reason: string;
  readonly questionCount: number;
  readonly createdAt: number;
  readonly ask: CommodoreAsk;
}

export interface CommandBoardOpenAskFilter {
  readonly selectedCommodores?: ReadonlySet<string>;
  readonly searchQuery?: string;
  readonly onlyDue?: boolean;
  readonly onlyOverdue?: boolean;
}

export interface CommandBoardCounts {
  readonly fresh: number;
  readonly active: number;
  readonly review: number;
  readonly done: number;
  readonly overdue: number;
  readonly totalOpen: number;
  readonly asks: number;
  readonly triageObjectives: number;
  readonly attention: number;
}

const EMPTY_OPEN_ASKS: readonly CommandBoardOpenAsk[] = [];
const NO_ASKS: readonly CommodoreAsk[] = [];

/** 목표를 4열(시작 전 · 진행 중 · 검토 대기 · 완료) 중 하나로 분류한다. */
export function classifyObjectiveColumn(
  objective: Objective,
  cluster: ObjectiveCluster | null,
  liveActivity?: ObjectiveStartActivity,
): CommandBoardColumnId {
  if (objective.done !== null) return "done";
  const holds = livePersonHolds(objective);
  if (objective.awaitingReview || cluster?.row?.glyph === "review" || holds.length > 0 || cluster?.row?.personTurnAt !== undefined) {
    return "review";
  }
  if (!isObjectiveStarted(objective, liveActivity)) return "fresh";
  return "active";
}

export function latestCompletedMissionTitle(missions: readonly ObjectiveMission[]): string | null {
  let latest: ObjectiveMission | null = null;
  let latestAt = -Infinity;
  for (const mission of missions) {
    if (!mission.done) continue;
    for (const record of mission.records) {
      if (record.at > latestAt) {
        latestAt = record.at;
        latest = mission;
      }
    }
  }
  return latest ? missionTitle(latest) : null;
}

function compareCards(a: CommandBoardCardItem, b: CommandBoardCardItem): number {
  if (a.column === "done" && b.column === "done") {
    return (b.doneAt ?? b.updatedAt) - (a.doneAt ?? a.updatedAt);
  }
  const aOverdue = a.due?.overdue === true;
  const bOverdue = b.due?.overdue === true;
  if (aOverdue !== bOverdue) return aOverdue ? -1 : 1;
  if (a.due && b.due && a.due.date !== b.due.date) return a.due.date.localeCompare(b.due.date);
  if (a.due && !b.due) return -1;
  if (!a.due && b.due) return 1;
  return b.updatedAt - a.updatedAt;
}

/** 검토 대기함·단일 배지 기준에 해당하는 목표(`사람에게 넘긴 판단 ∪ review ∪ overdue`)를 1목표=1건으로 추려 보드 정렬 순으로 돌려준다. */
export function selectTriageItems(items: readonly CommandBoardCardItem[]): readonly CommandBoardCardItem[] {
  const seen = new Set<string>();
  const out: CommandBoardCardItem[] = [];
  for (const item of items) {
    if (item.column !== "review" && !(item.column !== "done" && item.due?.overdue) && !item.personHolds?.length) continue;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out.sort((a, b) => Number(b.personHolds.length > 0) - Number(a.personHolds.length > 0) || compareCards(a, b));
}

/** 검토 대기함 필터와 동일한 조건으로 열린 사령관 질문을 거른다 — 기한 필터가 켜져 있으면 빈 배열을 돌려 독 배지와 본문 합계를 일치시킨다. */
export function selectTriageOpenAsks(
  asks: readonly CommandBoardOpenAsk[],
  filter?: CommandBoardOpenAskFilter,
): readonly CommandBoardOpenAsk[] {
  if (asks.length === 0) return EMPTY_OPEN_ASKS;
  if (filter?.onlyDue || filter?.onlyOverdue) return EMPTY_OPEN_ASKS;
  const selected = filter?.selectedCommodores;
  const hasCommodoreFilter = selected !== undefined && selected.size > 0;
  const query = filter?.searchQuery?.trim().toLowerCase() ?? "";
  if (!hasCommodoreFilter && !query) return asks;
  return asks.filter((item) => {
    if (hasCommodoreFilter && !selected.has(item.commodoreId)) return false;
    if (!query) return true;
    if (item.text.toLowerCase().includes(query)) return true;
    if (item.reason.toLowerCase().includes(query)) return true;
    if (item.commodoreName.toLowerCase().includes(query)) return true;
    if (item.objectiveTitle && item.objectiveTitle.toLowerCase().includes(query)) return true;
    return item.ask.questions.some((question) => question.text.toLowerCase().includes(query));
  });
}

/** 보드 열 카운트와 통합 확인 필요 수(`attention = triageObjectives + asks`)를 단일 기준으로 계산한다. */
export function computeCommandBoardCounts(
  items: readonly CommandBoardCardItem[],
  asksList: readonly CommandBoardOpenAsk[],
): CommandBoardCounts {
  let fresh = 0;
  let active = 0;
  let review = 0;
  let done = 0;
  let overdue = 0;
  for (const item of items) {
    if (item.objective.archived) continue;
    if (item.column === "fresh") fresh += 1;
    else if (item.column === "active") active += 1;
    else if (item.column === "review") review += 1;
    else done += 1;
    if (item.column !== "done" && item.due?.overdue) overdue += 1;
  }
  const triageObjectives = selectTriageItems(items).length;
  const asks = asksList.length;
  return {
    fresh,
    active,
    review,
    done,
    overdue,
    totalOpen: fresh + active + review,
    asks,
    triageObjectives,
    attention: triageObjectives + asks,
  };
}

export { formatShortDueDate };

export function formatRelativeTime(timestamp: number, language: "en" | "ko"): string {
  const diffMs = Math.max(0, Date.now() - timestamp);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return language === "ko" ? "방금" : "Just now";
  if (mins < 60) return language === "ko" ? `${mins}분 전` : `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return language === "ko" ? `${hours}시간 전` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return language === "ko" ? `${days}일 전` : `${days}d ago`;
}

export function formatDoneStamp(timestamp: number, language: "en" | "ko"): string {
  const date = new Date(timestamp);
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  if (sameDay) {
    const time = date.toLocaleTimeString(language === "ko" ? "ko-KR" : "en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
    return language === "ko" ? `오늘 ${time}` : `Today ${time}`;
  }
  return formatRelativeTime(timestamp, language);
}

export interface CommandBoardData {
  readonly commodores: readonly CommandBoardCommodore[];
  readonly sectionBuckets: readonly CommandBoardSectionBucket[];
  readonly items: readonly CommandBoardCardItem[];
  readonly openAsks: readonly CommandBoardOpenAsk[];
  readonly personObjectiveIds: ReadonlySet<string>;
  readonly counts: CommandBoardCounts;
  /** 이어지지 않아 목표를 거둔 머신. */
  readonly offMachines: readonly ServerStore[];
}

interface HeldCards {
  readonly inputs: readonly unknown[];
  readonly cards: readonly CommandBoardCardItem[];
}

interface CardContext {
  readonly t: ReturnType<typeof useT>;
  readonly language: "en" | "ko";
  readonly today: string;
}

/** 머신 하나의 목표를 카드로 엮는다. 목표의 기록과 묶음은 그 머신의 것만 본다. */
function machineCards(machine: FlowMachine, decisions: readonly Objective[], commodoreIds: ReadonlySet<string>, { t, language, today }: CardContext): readonly CommandBoardCardItem[] {
  const { records, clusters, roster: { server } } = machine;
  const recordsById = new Map([...records.objectiveRecords, ...records.nestedObjectiveRecords].map((record) => [record.id, record]));
  const clusterByObjectiveId = new Map<string, ObjectiveCluster>();
  for (const cluster of clusters) {
    const key = cluster.root ?? cluster.avatarObjectiveId;
    if (key) clusterByObjectiveId.set(key, cluster);
  }
  const listed = new Set(machine.objectives.map((item) => item.id));
  const objectives = decisions.length ? [...machine.objectives, ...decisions.filter((item) => !listed.has(item.id))] : machine.objectives;
  const out: CommandBoardCardItem[] = [];

  for (const objective of objectives) {
    if (!commodoreIds.has(objective.commodoreId)) continue;
    const cluster = clusterByObjectiveId.get(objective.id) ?? null;
    const record = recordsById.get(objective.id) ?? null;
    const recordActivity = record ? resolveObjectiveActivity(record, records.objectiveRecordRuntime) : null;
    const column = classifyObjectiveColumn(objective, cluster, recordActivity);
    const { done: doneMissions, total: totalMissions } = objectiveProgress(objective);
    const overdue = isDueDateOverdue(objective.dueDate, column === "done", today);
    const due = column !== "done" && objective.dueDate ? { date: objective.dueDate, overdue } : null;

    const holds = livePersonHolds(objective);
    const followups = openFollowups(objective).length;
    let reviewNote: string | null = null;
    if (column === "review") {
      if (holds.length > 0 && holds[0]?.reason) reviewNote = holds[0].reason;
      else if (followups > 0) reviewNote = language === "ko" ? `검토 대기 · 후속 후보 ${followups}건` : `Awaiting review · ${followups} follow-ups`;
      else reviewNote = t("commanderTab.status.review");
    }

    let mongleState: MongleState = "idle";
    let activityLine: string | null = null;
    if (column === "fresh") {
      mongleState = "fresh";
    } else if (column === "done") {
      mongleState = "done";
    } else if (column === "review") {
      mongleState = "review";
    } else {
      if (recordActivity === "awaiting") {
        mongleState = "awaiting";
        activityLine = t("commanderTab.status.awaiting");
      } else if (recordActivity === "running") {
        mongleState = "running";
        activityLine = t("cluster.picker.activity.running");
      } else if (objective.awaitingHandoff) {
        mongleState = "idle";
        activityLine = language === "ko" ? "임무 완료 · 인계 대기" : "Missions done · awaiting hand-off";
      } else {
        mongleState = "idle";
        activityLine = t("cluster.picker.activity.idle");
      }
    }

    const memberIssues = column !== "active" ? [] : (objective.members ?? []).flatMap((member) => {
      const record = member.sessionName ? recordsById.get(member.id) : undefined;
      const status = memberRunState(objective, member, record ? resolveObjectiveActivity(record, records.objectiveRecordRuntime) : "closed");
      return status === "failed" || status === "requested" ? [{ member, status } as const] : [];
    });
    const needsAttention = memberIssues.some(({ status }) => status === "failed") || holds.length > 0 || column === "review" || overdue || recordActivity === "awaiting" || objective.awaitingHandoff;
    out.push({
      id: objective.id,
      commodoreId: objective.commodoreId,
      title: objective.title,
      note: objective.note.trim(),
      column,
      due,
      progress: totalMissions > 0 ? { done: doneMissions, total: totalMissions } : null,
      doneAt: objective.done?.at ?? null,
      updatedAt: objective.boardUpdatedAt ?? objective.createdAt,
      hasSession: objective.hasSession === true || record !== null,
      needsAttention,
      reviewNote,
      personHolds: holds,
      memberIssues,
      conversationSummary: cardConversationSummary(objective, language),
      activityLine,
      mongleState,
      objective,
      cluster,
      server,
    });
  }
  return out;
}

const NO_FINISHED: readonly Objective[] = [];

/** 함대의 모든 머신에서 사령관 목록의 보드를 적재하고, 4열 지휘판에 필요한 모든 사령관·목표를 단일 스냅샷으로 엮는다. */
export function useCommandBoardData(hydrate = true): CommandBoardData {
  const t = useT();
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  useFlowFleetWatch(hydrate);
  const machines = useFlowMachines();
  const rosters = useFlowRosters(machines);
  const { order: sidebarOrder, layout: sidebarLayout } = useFlowOrder(rosters);
  const lead = useFleetLead();
  const today = useLocalTodayIso();

  // 통째로 옮긴 콘솔처럼 같은 사령관이 두 머신에 있으면 앞 머신의 것 하나만 선다. 월드와 같은 규칙이다.
  const owned = useMemo(() => {
    const seen = new Set<string>();
    return rosters.map((roster) => {
      const commodores = roster.commodores.filter((row) => !seen.has(row.commodoreId));
      for (const row of commodores) seen.add(row.commodoreId);
      return { ...roster, commodores };
    });
  }, [rosters]);

  // 사령관 결정 목록처럼 완료 뒤에도 사람이 선택할 후속이 남을 수 있다.
  const readFinishedRevision = () => rosters.map(({ server }) => finishedObjectivesRevision(server ?? undefined)).join();
  const finishedRevision = useSyncExternalStore(subscribeFinishedObjectivesStore, readFinishedRevision, readFinishedRevision);
  const decided = useMemo(() => owned.map(({ server, off, commodores }) => {
    if (off) return NO_FINISHED;
    const decisions = commodores.flatMap(({ commodoreId }) =>
      finishedObjectives(commodoreId, server ?? undefined).filter((item) => livePersonHolds(item).length > 0),
    );
    return decisions.length ? decisions : NO_FINISHED;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- finishedRevision tracks the per-owner finished lists.
  }), [finishedRevision, owned]);

  // 지휘판이 열리면 모든 사령관의 보드를 한 번씩 적재해 시작 전·완료 목표가 빠지지 않게 한다.
  useEffect(() => {
    if (!hydrate) return;
    const api = objectivesApi();
    if (!api) return;
    for (const { server: home, off, commodores } of owned) {
      if (off) continue;
      const server = home ?? undefined;
      for (const row of commodores) {
        void loadBoard(api, row.commodoreId, false, server);
        ensureFinishedObjectives(row.commodoreId, server);
      }
    }
  }, [hydrate, owned]);

  const commodores = useMemo<readonly CommandBoardCommodore[]>(() => {
    const ranks = new Map(sidebarOrder.map((id, index) => [id, index]));
    const rank = (id: string) => ranks.get(id) ?? sidebarOrder.length;
    const sectionNameMap = new Map(sidebarLayout.sections.map((section) => [section.id, section.name]));
    const fallbackName = t("sidebar.commodore.fallback");
    return owned.flatMap((roster) => roster.commodores.map((row) => ({ row, roster })))
      .sort((left, right) => rank(left.row.commodoreId) - rank(right.row.commodoreId))
      .map(({ row, roster }) => {
        const sectionId = sidebarLayout.membership[row.commodoreId] ?? null;
        const firstTheater = row.theaters.find((theater) => theater.status === "available") ?? row.theaters[0] ?? null;
        return {
          id: row.commodoreId,
          name: commodoreSectionLabel(row, fallbackName),
          sectionId,
          sectionName: sectionId ? sectionNameMap.get(sectionId) ?? null : null,
          autonomous: row.active,
          running: row.run.phase === "turn",
          theaterPath: firstTheater?.label ?? null,
          summary: row,
          server: roster.server,
          away: !roster.lead,
          off: roster.off,
        };
      });
  }, [owned, sidebarLayout, sidebarOrder, t]);

  const sectionBuckets = useMemo<readonly CommandBoardSectionBucket[]>(() => {
    const rawBuckets = commodoreSidebarBuckets(sidebarLayout, commodores, (item) => item.id);
    const sectionNameMap = new Map(sidebarLayout.sections.map((section) => [section.id, section.name]));
    return rawBuckets.map((bucket) => ({
      id: bucket.id,
      name: bucket.id === undefined ? null : bucket.id === null ? t("sidebar.commodoreSection.none") : sectionNameMap.get(bucket.id) ?? null,
      commodores: bucket.rows,
    }));
  }, [commodores, sidebarLayout, t]);

  // 한 머신의 턴이 바뀌어도 다른 머신의 카드는 다시 엮지 않는다.
  const cardMemo = useRef(new Map<ServerStore | null, HeldCards>());
  const items = useMemo<readonly CommandBoardCardItem[]>(() => {
    const kept = cardMemo.current;
    const next = new Map<ServerStore | null, HeldCards>();
    owned.forEach(({ server, commodores: rows }, index) => {
      const machine = machines[index]!;
      const { objectives, clusters, records } = machine;
      const ids = rows.map((row) => row.commodoreId);
      const inputs = [objectives, clusters, records.objectiveRecords, records.nestedObjectiveRecords, records.objectiveRecordRuntime, decided[index], ids.join(), t, language, today];
      const held = kept.get(server);
      next.set(server, held && inputs.every((input, at) => input === held.inputs[at]) ? held : { inputs, cards: machineCards(machine, decided[index]!, new Set(ids), { t, language, today }) });
    });
    cardMemo.current = next;
    return [...next.values()].flatMap(({ cards }) => cards).sort(compareCards);
  }, [decided, language, machines, owned, t, today]);

  useEffect(() => {
    if (!hydrate) reconcileCommandBoardMoves(items, lead ?? undefined);
  }, [hydrate, items, lead]);

  const readOpenAsksSignature = useCallback((): string => {
    let sig = "";
    for (const { id: commodoreId, server: home, off } of commodores) {
      const server = home ?? undefined;
      const asks = off ? NO_ASKS : openAsks(commodoreId, server);
      if (asks.length === 0) continue;
      const servedObjectives = readCommodore(commodoreId, server).view?.asks.objectives;
      sig += `${commodoreId}:`;
      for (let j = 0; j < asks.length; j += 1) {
        const ask = asks[j]!;
        const servedTitle = ask.objectiveId ? servedObjectives?.[ask.objectiveId]?.title ?? "" : "";
        sig += `${ask.id}@${ask.at}@${ask.questions.length}@${ask.questions[0]?.text ?? ""}@${ask.reason}@${ask.objectiveId ?? ""}@${servedTitle}@${ask.objectiveId ? servedObjectives?.[ask.objectiveId]?.executionMode ?? "" : ""},`;
      }
      sig += "|";
    }
    return sig;
  }, [commodores]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- 머신이 늘거나 화면의 서버가 바뀌면 다시 구독한다.
  const subscribeAsks = useCallback(subscribeFlowAsks, [rosters]);
  const openAsksSignature = useSyncExternalStore(subscribeAsks, readOpenAsksSignature, readOpenAsksSignature);

  const { openAsksList, personObjectiveIds } = useMemo(() => {
    const sources = commodores.map((comm) => ({
      commodoreId: comm.id,
      name: comm.name,
      server: comm.server ?? undefined,
      active: comm.autonomous,
      asks: comm.off ? NO_ASKS : openAsks(comm.id, comm.server ?? undefined),
      objectives: [] as Objective[],
    }));
    const byOwner = new Map(sources.map((source) => [source.commodoreId, source]));
    const objectiveById = new Map<string, Objective>();
    for (const { objective } of items) {
      byOwner.get(objective.commodoreId)?.objectives.push(objective);
      objectiveById.set(objective.id, objective);
    }
    const personObjectiveIds = new Set<string>();
    const out: CommandBoardOpenAsk[] = [];
    for (const item of myTurnItems(sources)) {
      if (item.kind !== "ask") {
        personObjectiveIds.add(item.objective.id);
        continue;
      }
      const { ask, commodoreId } = item;
      const owner = byOwner.get(commodoreId)!;
      const linked = ask.objectiveId
        ? objectiveById.get(ask.objectiveId) ?? readCommodore(commodoreId, owner.server).view?.asks.objectives?.[ask.objectiveId]
        : null;
      const reason = ask.reason.trim();
      out.push({
        id: ask.id,
        commodoreId,
        commodoreName: owner.name,
        objectiveId: ask.objectiveId,
        objectiveTitle: linked?.title ?? null,
        executionMode: linked?.executionMode,
        text: ask.questions[0]?.text?.trim() || reason,
        reason,
        questionCount: ask.questions.length,
        createdAt: ask.at,
        ask,
      });
    }
    return { openAsksList: out.length > 0 ? out : EMPTY_OPEN_ASKS, personObjectiveIds };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- openAsksSignature tracks openAsks store updates without re-rendering on streaming deltas.
  }, [commodores, items, openAsksSignature]);

  const counts = useMemo<CommandBoardCounts>(
    () => computeCommandBoardCounts(items, openAsksList),
    [items, openAsksList],
  );
  const offMachines = useMemo(() => rosters.flatMap(({ server, off, commodores: rows }) => server && off && rows.length > 0 ? [server] : []), [rosters]);

  return { commodores, sectionBuckets, items, openAsks: openAsksList, personObjectiveIds, counts, offMachines };
}

/** 모바일 도구와 더 월드가 쓰는 가벼운 카운트 요약(별도 강제 fetch 없이 로드된 보드 상태를 구독). `watch`면 보이는 동안 함대의 다른 머신도 받아 함께 센다. */
export function useCommandBoardCounts(watch = false): CommandBoardCounts {
  useFlowFleetWatch(watch);
  return useCommandBoardData(false).counts;
}

/** 현재 목표는 첫 참조이자 대화 귀속이다. 나머지는 본문에 삽입한 순서를 유지한다. */
export async function dispatchObjectivePrompt(commodoreId: string, objectiveId: string, prompt: string | CommodoreReferenceValue, server: ServerStore | null = getActiveServer()) {
  const { text, references } = typeof prompt === "string" ? { text: prompt, references: [] } : prompt;
  const clean = (references.length ? text : text.replaceAll(CONVERSATION_REFERENCE_MARK, "")).trim();
  if (!clean) throw new Error("empty_prompt");
  return messageCommodore(commodoreId, `${CONVERSATION_REFERENCE_MARK} ${clean}`, undefined,
    [objectiveId, ...references.map(outgoingReference)], {
      threadObjectiveId: objectiveId,
      delivery: typeof prompt === "string" ? undefined : messageDelivery(server, cardDraftKey(commodoreId, objectiveId)),
      ...(server ? { server } : {}),
    });
}

/** 사령관별 확인 문구와 실제 발송 대상이 같도록, 멘션 대신 제목을 세 개까지만 표시한다. */
export function batchDoneTargets(items: readonly CommandBoardCardItem[], t: ReturnType<typeof useT>) {
  const groups = new Map<string, { readonly server: ServerStore | null; readonly titles: string[] }>();
  for (const item of items) {
    const group = groups.get(item.commodoreId) ?? { server: item.server, titles: [] };
    group.titles.push(item.title.replaceAll(CONVERSATION_REFERENCE_MARK, "").replace(/\s+/g, " "));
    groups.set(item.commodoreId, group);
  }
  return Array.from(groups, ([commodoreId, { server, titles }]) => {
    const shown = titles.slice(0, 3);
    const more = titles.length - shown.length;
    const summary = shown.join(", ") + (more ? ` ${t("commandBoard.sheet.moreCount", { n: more })}` : "");
    return { commodoreId, server, summary };
  });
}

export async function dispatchBatchDonePrompt(targets: ReturnType<typeof batchDoneTargets>, rawText: string): Promise<number> {
  const clean = rawText.replaceAll(CONVERSATION_REFERENCE_MARK, "").trim();
  if (!clean) throw new Error("empty_prompt");
  for (const { commodoreId, server, summary } of targets) {
    await messageCommodore(commodoreId, `${clean}\n${summary}`, undefined, undefined, server ? { server } : undefined);
  }
  return targets.length;
}
