import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { useConsoleLocale, useT } from "../../../../core/client/src/i18n/index.js";
import type { CoreMessageKey } from "../../../../core/client/src/i18n/messages/index.js";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { CONVERSATION_REFERENCE_MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { resolveObjectiveActivity } from "../../../execution/client/objective-activity.js";
import { commodoreSectionLabel, useCommodoreList, useCommodoreSidebarLayout, useSidebarOrder } from "../../../commodore/client/commodore-list.js";
import { commodoreSidebarBuckets } from "../../../commodore/client/sidebar-sections.js";
import { messageCommodore, openAsks, readCommodore, subscribeCommodore } from "../../../commodore/client/commodore-state.js";
import { MAX_COMMODORE_REFERENCES } from "../../../commodore/client/commodore-reference-input.js";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type { CommodoreAsk } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { loadBoard, objectivesApi, useAllObjectives } from "../../../objectives/client/objectives-state.js";
import { livePersonHolds } from "../../../objectives/client/board-commodore.js";
import { openFollowups } from "../../../objectives/client/followups.js";
import type { Objective, ObjectivePersonHold } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ObjectiveCluster } from "../../../objectives/shared/objective-clusters.js";
import type { MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { useClusterIndex } from "../objective-clusters.js";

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
  readonly cardId: string;
  readonly commodoreId: string;
  readonly targetColumn: CommandBoardColumnId | null;
  readonly baselineRevision: string;
  readonly baselineLastResponseAt: number;
  readonly sawCommodoreTurn: boolean;
}

/** 일반 카드 이동 후 실제 사령관 전달 전 되돌리기(Undo)를 허용하는 클라이언트 지연 시간(ms). */
export const COMMAND_BOARD_MOVE_DELAY_MS = 4_000;

export interface CommandBoardScheduledMove {
  readonly cardId: string;
  readonly commodoreId: string;
  readonly title: string;
  readonly from: CommandBoardColumnId;
  readonly to: CommandBoardColumnId;
  readonly label: string;
  readonly prompt: string;
  readonly scheduledAt: number;
}

export interface CommandBoardMoveScheduler {
  readonly schedule: (
    move: CommandBoardScheduledMove,
    onExpire: (move: CommandBoardScheduledMove) => void,
  ) => void;
  readonly cancel: (cardId: string) => CommandBoardScheduledMove | null;
  readonly dispose: () => void;
  readonly snapshot: () => ReadonlyMap<string, CommandBoardScheduledMove>;
}

/**
 * 카드별 이동 지연 타이머를 관리한다.
 * - 같은 카드를 다시 옮기면 이전 타이머를 취소하고 최신 대상으로 교체한다.
 * - 서로 다른 카드는 독립 타이머로 동시 이동한다.
 * - 되돌리기(`cancel`)나 언마운트(`dispose`) 시 타이머를 즉시 해제해 네트워크 전달이 일어나지 않게 한다.
 */
export function createCommandBoardMoveScheduler(
  delayMs: number = COMMAND_BOARD_MOVE_DELAY_MS,
  onChange?: (moves: ReadonlyMap<string, CommandBoardScheduledMove>) => void,
): CommandBoardMoveScheduler {
  const entries = new Map<string, { readonly move: CommandBoardScheduledMove; readonly timer: ReturnType<typeof setTimeout> }>();
  let currentSnapshot: ReadonlyMap<string, CommandBoardScheduledMove> = new Map();

  const emit = () => {
    const next = new Map<string, CommandBoardScheduledMove>();
    for (const [id, entry] of entries) next.set(id, entry.move);
    currentSnapshot = next;
    onChange?.(currentSnapshot);
  };

  return {
    schedule(move, onExpire) {
      const existing = entries.get(move.cardId);
      if (existing) clearTimeout(existing.timer);
      const timer = setTimeout(() => {
        const active = entries.get(move.cardId);
        if (!active || active.timer !== timer) return;
        entries.delete(move.cardId);
        emit();
        onExpire(move);
      }, delayMs);
      entries.set(move.cardId, { move, timer });
      emit();
    },
    cancel(cardId) {
      const existing = entries.get(cardId);
      if (!existing) return null;
      clearTimeout(existing.timer);
      entries.delete(cardId);
      emit();
      return existing.move;
    },
    dispose() {
      if (entries.size === 0) return;
      for (const entry of entries.values()) clearTimeout(entry.timer);
      entries.clear();
      emit();
    },
    snapshot: () => currentSnapshot,
  };
}

/** 목표 보드 상태·리비전 변화를 판별하는 스냅샷 키(고정 타이머 대신 실제 상태 갱신까지 대기 표시를 유지). */
export function objectiveRevisionFingerprint(item: CommandBoardCardItem): string {
  const { objective } = item;
  return [
    item.column,
    objective.boardUpdatedAt ?? item.updatedAt,
    objective.actions?.length ?? 0,
    objective.done?.at ?? 0,
    objective.commander.started ? 1 : 0,
    objective.awaitingReview ? 1 : 0,
    item.personHolds.length,
  ].join("|");
}

export function createPendingDispatch(
  item: CommandBoardCardItem,
  commodore: CommandBoardCommodore | null,
  targetColumn: CommandBoardColumnId | null,
): CommandBoardPendingDispatch {
  const phase = commodore?.summary.run.phase;
  return {
    cardId: item.id,
    commodoreId: item.commodoreId,
    targetColumn,
    baselineRevision: objectiveRevisionFingerprint(item),
    baselineLastResponseAt: commodore?.summary.lastResponse?.at ?? 0,
    sawCommodoreTurn: phase === "turn" || phase === "retrying",
  };
}

/** 사령관 run.phase 또는 목표 리비전 변화를 보고 대기 상태를 갱신하거나 종료(null)한다. */
export function reconcilePendingDispatch(
  entry: CommandBoardPendingDispatch,
  item: CommandBoardCardItem | undefined,
  commodore: CommandBoardCommodore | undefined,
): CommandBoardPendingDispatch | null {
  if (!item) return null;
  if (entry.targetColumn !== null && item.column === entry.targetColumn) return null;
  if (objectiveRevisionFingerprint(item) !== entry.baselineRevision) return null;
  const phase = commodore?.summary.run.phase;
  if (phase === "turn" || phase === "retrying") {
    return entry.sawCommodoreTurn ? entry : { ...entry, sawCommodoreTurn: true };
  }
  if (phase === "error") return null;
  if (entry.sawCommodoreTurn) return null;
  const lastResponseAt = commodore?.summary.lastResponse?.at ?? 0;
  if (lastResponseAt > entry.baselineLastResponseAt) return null;
  return entry;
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
}

export interface CommandBoardSectionBucket {
  readonly id: string | null | undefined;
  readonly name: string | null;
  readonly commodores: readonly CommandBoardCommodore[];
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
  readonly activityLine: string | null;
  readonly mongleState: MongleState;
  readonly objective: Objective;
  readonly cluster: ObjectiveCluster | null;
}

export interface CommandBoardOpenAsk {
  readonly id: string;
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly objectiveId: string | null;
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

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/** 목표를 4열(시작 전 · 진행 중 · 검토 대기 · 완료) 중 하나로 분류한다. */
export function classifyObjectiveColumn(objective: Objective, cluster: ObjectiveCluster | null, hasLiveRecord: boolean): CommandBoardColumnId {
  if (objective.done !== null) return "done";
  const holds = livePersonHolds(objective);
  if (objective.awaitingReview || cluster?.row?.glyph === "review" || holds.length > 0 || cluster?.row?.personTurnAt !== undefined) {
    return "review";
  }
  const hasSession = objective.hasSession === true || hasLiveRecord;
  if (!objective.commander.started && !hasSession) return "fresh";
  return "active";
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

/** 검토 대기함·단일 배지 기준에 해당하는 목표(`review ∪ overdue`, 완료 제외)를 1목표=1건으로 추려 보드 정렬 순으로 돌려준다. */
export function selectTriageItems(items: readonly CommandBoardCardItem[]): readonly CommandBoardCardItem[] {
  const seen = new Set<string>();
  const out: CommandBoardCardItem[] = [];
  for (const item of items) {
    if (item.column !== "review" && !(item.column !== "done" && item.due?.overdue === true)) continue;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out.sort(compareCards);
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

export function formatShortDueDate(iso: string): string {
  const parts = iso.split("-");
  if (parts.length !== 3) return iso;
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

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

/** 사령관 목록의 보드를 모두 적재하고, 4열 지휘판에 필요한 모든 사령관·목표를 단일 스냅샷으로 엮는다. */
export function useCommandBoardData(hydrate = true): {
  readonly commodores: readonly CommandBoardCommodore[];
  readonly sectionBuckets: readonly CommandBoardSectionBucket[];
  readonly items: readonly CommandBoardCardItem[];
  readonly openAsks: readonly CommandBoardOpenAsk[];
  readonly counts: CommandBoardCounts;
} {
  const t = useT();
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const rawCommodores = useCommodoreList();
  const sidebarOrder = useSidebarOrder();
  const sidebarLayout = useCommodoreSidebarLayout();
  const objectives = useAllObjectives();
  const clusterIndex = useClusterIndex();
  const consoleState = useConsoleState();
  const contextServer = useOptionalActiveServerStore();

  // 지휘판이 열리면 모든 사령관의 보드를 한 번씩 적재해 시작 전·완료 목표가 빠지지 않게 한다.
  useEffect(() => {
    if (!hydrate) return;
    const api = objectivesApi();
    if (!api) return;
    for (const row of rawCommodores) {
      void loadBoard(api, row.commodoreId);
    }
  }, [hydrate, rawCommodores]);

  const commodores = useMemo<readonly CommandBoardCommodore[]>(() => {
    const rank = (id: string) => {
      const index = sidebarOrder.indexOf(id);
      return index === -1 ? sidebarOrder.length : index;
    };
    const sectionNameMap = new Map(sidebarLayout.sections.map((section) => [section.id, section.name]));
    const fallbackName = t("sidebar.commodore.fallback");
    return [...rawCommodores]
      .sort((left, right) => rank(left.commodoreId) - rank(right.commodoreId))
      .map((row) => {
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
        };
      });
  }, [rawCommodores, sidebarLayout, sidebarOrder, t]);

  const sectionBuckets = useMemo<readonly CommandBoardSectionBucket[]>(() => {
    const rawBuckets = commodoreSidebarBuckets(sidebarLayout, commodores, (item) => item.id);
    const sectionNameMap = new Map(sidebarLayout.sections.map((section) => [section.id, section.name]));
    return rawBuckets.map((bucket) => ({
      id: bucket.id,
      name: bucket.id === undefined ? null : bucket.id === null ? t("sidebar.commodoreSection.none") : sectionNameMap.get(bucket.id) ?? null,
      commodores: bucket.rows,
    }));
  }, [commodores, sidebarLayout, t]);

  const items = useMemo<readonly CommandBoardCardItem[]>(() => {
    const commodoreIds = new Set(commodores.map((c) => c.id));
    const recordsById = new Map(consoleState.objectiveRecords.map((record) => [record.id, record]));
    const clusterByObjectiveId = new Map<string, ObjectiveCluster>();
    for (const cluster of clusterIndex.clusters) {
      const key = cluster.root ?? cluster.avatarObjectiveId;
      if (key) clusterByObjectiveId.set(key, cluster);
    }
    const today = todayIso();
    const out: CommandBoardCardItem[] = [];

    for (const objective of objectives) {
      if (!commodoreIds.has(objective.commodoreId)) continue;
      const cluster = clusterByObjectiveId.get(objective.id) ?? null;
      const record = recordsById.get(objective.id) ?? null;
      const column = classifyObjectiveColumn(objective, cluster, record !== null);
      const doneMissions = objective.missions.filter((mission) => mission.done).length;
      const totalMissions = objective.missions.length;
      const overdue = column !== "done" && !!objective.dueDate && objective.dueDate < today;
      const due = column !== "done" && objective.dueDate ? { date: objective.dueDate, overdue } : null;

      const holds = livePersonHolds(objective);
      const followups = openFollowups(objective).length;
      let reviewNote: string | null = null;
      if (column === "review") {
        if (holds.length > 0 && holds[0]?.reason) reviewNote = holds[0].reason;
        else if (followups > 0) reviewNote = language === "ko" ? `검토 대기 · 후속 후보 ${followups}건` : `Awaiting review · ${followups} follow-ups`;
        else reviewNote = t("commanderTab.status.review");
      }

      const recordActivity = record ? resolveObjectiveActivity(record, consoleState.objectiveRecordRuntime) : null;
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

      const needsAttention = column === "review" || overdue || recordActivity === "awaiting" || objective.awaitingHandoff;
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
        activityLine,
        mongleState,
        objective,
        cluster,
      });
    }

    return out.sort(compareCards);
  }, [clusterIndex.clusters, commodores, consoleState.objectiveRecordRuntime, consoleState.objectiveRecords, language, objectives, t]);

  const readOpenAsksSignature = useCallback((): string => {
    if (commodores.length === 0) return "";
    const server = contextServer ?? undefined;
    let sig = "";
    for (let i = 0; i < commodores.length; i += 1) {
      const commodoreId = commodores[i]!.id;
      const asks = openAsks(commodoreId, server);
      if (asks.length === 0) continue;
      const servedObjectives = readCommodore(commodoreId, server).view?.asks.objectives;
      sig += `${commodoreId}:`;
      for (let j = 0; j < asks.length; j += 1) {
        const ask = asks[j]!;
        const servedTitle = ask.objectiveId ? servedObjectives?.[ask.objectiveId]?.title ?? "" : "";
        sig += `${ask.id}@${ask.at}@${ask.questions.length}@${ask.questions[0]?.text ?? ""}@${ask.reason}@${ask.objectiveId ?? ""}@${servedTitle},`;
      }
      sig += "|";
    }
    return sig;
  }, [commodores, contextServer]);

  const openAsksSignature = useSyncExternalStore(subscribeCommodore, readOpenAsksSignature, readOpenAsksSignature);

  const openAsksList = useMemo<readonly CommandBoardOpenAsk[]>(() => {
    if (commodores.length === 0) return EMPTY_OPEN_ASKS;
    const server = contextServer ?? undefined;
    const objectiveTitleById = new Map<string, string>();
    for (const objective of objectives) {
      objectiveTitleById.set(objective.id, objective.title);
    }
    const out: CommandBoardOpenAsk[] = [];
    for (const commodore of commodores) {
      const asks = openAsks(commodore.id, server);
      if (asks.length === 0) continue;
      const servedObjectives = readCommodore(commodore.id, server).view?.asks.objectives;
      const ordered = asks.length > 1 ? [...asks].sort((left, right) => left.at - right.at) : asks;
      for (const ask of ordered) {
        if (ask.settled) continue;
        const objectiveTitle = ask.objectiveId
          ? objectiveTitleById.get(ask.objectiveId) ?? servedObjectives?.[ask.objectiveId]?.title ?? null
          : null;
        const firstQuestion = ask.questions[0]?.text?.trim() ?? "";
        const reason = ask.reason.trim();
        out.push({
          id: ask.id,
          commodoreId: commodore.id,
          commodoreName: commodore.name,
          objectiveId: ask.objectiveId,
          objectiveTitle,
          text: firstQuestion || reason,
          reason,
          questionCount: ask.questions.length,
          createdAt: ask.at,
          ask,
        });
      }
    }
    return out.length > 0 ? out : EMPTY_OPEN_ASKS;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- openAsksSignature tracks openAsks store updates without re-rendering on streaming deltas.
  }, [commodores, contextServer, objectives, openAsksSignature]);

  const counts = useMemo<CommandBoardCounts>(
    () => computeCommandBoardCounts(items, openAsksList),
    [items, openAsksList],
  );

  return { commodores, sectionBuckets, items, openAsks: openAsksList, counts };
}

/** 좌측 사이드바 고정 행이 쓰는 가벼운 카운트 요약(별도 강제 fetch 없이 로드된 보드 상태를 구독). */
export function useCommandBoardCounts(): CommandBoardCounts {
  return useCommandBoardData(false).counts;
}

/** 단일 목표를 @참조로 붙여 소유 사령관에게 지시를 전송한다. */
export async function dispatchObjectivePrompt(commodoreId: string, objectiveId: string, rawText: string): Promise<void> {
  const clean = rawText.split(CONVERSATION_REFERENCE_MARK).join("").trim();
  if (!clean) throw new Error("empty_prompt");
  await messageCommodore(commodoreId, `${CONVERSATION_REFERENCE_MARK} ${clean}`, undefined, [objectiveId]);
}

/** 완료 목표 여러 건을 사령관별로 묶어 참조 상한(MAX_COMMODORE_REFERENCES) 단위로 정리 지시를 전송한다. */
export async function dispatchBatchDonePrompt(items: readonly CommandBoardCardItem[], rawText: string): Promise<number> {
  const clean = rawText.split(CONVERSATION_REFERENCE_MARK).join("").trim();
  if (!clean) throw new Error("empty_prompt");
  const byCommodore = new Map<string, CommandBoardCardItem[]>();
  for (const item of items) {
    const list = byCommodore.get(item.commodoreId) ?? [];
    list.push(item);
    byCommodore.set(item.commodoreId, list);
  }
  for (const [commodoreId, group] of byCommodore) {
    for (let offset = 0; offset < group.length; offset += MAX_COMMODORE_REFERENCES) {
      const chunk = group.slice(offset, offset + MAX_COMMODORE_REFERENCES);
      const marks = chunk.map(() => CONVERSATION_REFERENCE_MARK).join(" ");
      await messageCommodore(commodoreId, `${marks} ${clean}`, undefined, chunk.map((item) => item.id));
    }
  }
  return byCommodore.size;
}
