/**
 * Admiral (1급 개인 에이전트 실험 기능) 공유 프로토콜 계약.
 *
 * 브라우저·데스크톱·코어가 같은 상태·위임 원장·실시간 사건·별 4상태 어휘를 쓴다.
 * Node 전용 API나 원시 파일시스템 경로는 절대 싣지 않는다.
 */

import type { AgentEffort } from "../../models/shared/models.js";
import {
  MAX_ROUTINES,
  type CommodoreContextDetail,
  type CommodoreMessageReference,
  type CommodoreRoutine,
  type RoutineInput,
  type RoutineSchedule,
  type RoutineUpdate,
} from "../../commodore/shared/contracts/types.js";

export const ADMIRAL_CHANNEL = "admiral" as const;
export const FLEET_ADMIRAL_TOOL_GROUP = "fleet-admiral" as const;
export const ADMIRAL_BROWSER_SCOPE_ID = "admiral:primary" as const;
export const MAX_ADMIRAL_ROUTINES = MAX_ROUTINES;

export type AdmiralRoutineSchedule = RoutineSchedule;
export type AdmiralRoutineInput = RoutineInput;
export type AdmiralRoutineUpdate = RoutineUpdate;
export type AdmiralRoutine = CommodoreRoutine;
export type AdmiralContextDetail = CommodoreContextDetail;

export const ADMIRAL_API_PATHS = {
  state: "/api/v1/admiral/state",
  transcript: "/api/v1/admiral/transcript",
  message: "/api/v1/admiral/message",
  answerAsk: "/api/v1/admiral/answer-ask",
  coordinates: "/api/v1/admiral/coordinates",
  stop: "/api/v1/admiral/stop",
  clear: "/api/v1/admiral/clear",
  acknowledge: "/api/v1/admiral/acknowledge",
  routineToggle: "/api/v1/admiral/routine-toggle",
  routineRemove: "/api/v1/admiral/routine-remove",
} as const;

export const MAX_ADMIRAL_TRANSCRIPT_TEXT = 16_000;
export const MAX_ADMIRAL_TRANSCRIPT_DETAIL = 400;
export const MAX_ADMIRAL_TRANSCRIPT_PAGE = 100;
export const MAX_ADMIRAL_DELEGATIONS = 200;
export const MAX_ADMIRAL_ACTIVITY = 200;

export type AdmiralSpeedChoice = "standard" | "fast" | "ultrafast";

export interface AdmiralCoordinates {
  readonly model: string;
  readonly effort: AgentEffort;
  readonly speed?: AdmiralSpeedChoice;
}

export const ADMIRAL_DEFAULT_COORDINATES: AdmiralCoordinates = Object.freeze({
  model: "opus[1m]",
  effort: "high",
});

/**
 * 상단 별 모티프 4상태.
 * - `idle`: 대기
 * - `working`: Admiral 자체 턴 또는 위임된 사령관 작업 진행 중
 * - `complete`: 최근 응답·위임이 완료되었고 아직 확인 전
 * - `attention`: 오류, 사령관 질문 대기(ask), 또는 사람 확인이 필요한 위임이 있음
 */
export type AdmiralStarState = "idle" | "working" | "complete" | "attention";

export interface AdmiralStarStatus {
  readonly state: AdmiralStarState;
  readonly reason?: string;
  readonly activeDelegations: number;
  readonly attentionCount: number;
  readonly updatedAt: number;
}

export type AdmiralRunPhase = "off" | "idle" | "turn" | "error";

export interface AdmiralRunTotals {
  readonly sessions: number;
  readonly costUsd: number;
  readonly actions: number;
  readonly delegations: number;
}

export const EMPTY_ADMIRAL_RUN_TOTALS: AdmiralRunTotals = Object.freeze({
  sessions: 0,
  costUsd: 0,
  actions: 0,
  delegations: 0,
});

export interface AdmiralRunStatus {
  readonly phase: AdmiralRunPhase;
  readonly step?: string | null;
  readonly error?: string;
  readonly detail?: string;
  readonly routineTimeZone?: string;
  readonly routineNextRuns?: Readonly<Record<string, number>>;
  readonly context?: {
    readonly window: number;
    readonly inputTokens: number;
    readonly compactAt?: number;
    readonly detail?: AdmiralContextDetail;
  };
  readonly session?: {
    readonly model: string;
    readonly effort?: string;
  };
  readonly totals: AdmiralRunTotals;
}

export type AdmiralDelegationStatus =
  | "queued"
  | "working"
  | "waiting_input"
  | "completed"
  | "failed"
  | "cancelled";

export interface AdmiralDelegationEvidence {
  readonly kind: "objective" | "commodore_reply" | "note";
  readonly label: string;
  readonly commodoreId?: string;
  readonly objectiveId?: string;
  readonly detail?: string;
}

export interface AdmiralOpenAsk {
  readonly id: string;
  readonly reason: string;
  readonly objectiveId?: string | null;
  readonly questions: readonly {
    readonly id: string;
    readonly header?: string;
    readonly text: string;
    readonly multiSelect?: boolean;
    readonly options: readonly { readonly id: string; readonly label: string; readonly description?: string }[];
  }[];
}

export interface AdmiralAskAnswer {
  readonly delegationId: string;
  readonly askId: string;
  readonly answers: readonly { readonly questionId: string; readonly selectedOptionIds: readonly string[]; readonly text: string }[];
}

export const ADMIRAL_TASK_RECENT_MS = 24 * 60 * 60 * 1000;

export interface AdmiralTaskMetadata {
  readonly title: string;
  readonly description: string;
  readonly emoji: string;
}

/** 실제 위임 원장에서 계산한다. 정리는 작업 취소와 독립적이다. */
export interface AdmiralTask extends AdmiralTaskMetadata {
  readonly id: string;
  readonly delegationIds: readonly string[];
  readonly sourceMessageSeqs: readonly number[];
  readonly status: "active" | "attention" | "completed" | "cancelled";
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly completedAt?: number;
  readonly archivedAt?: number;
}

export function isTaskVisibleByDefault(task: AdmiralTask, now: number): boolean {
  if (task.status === "active" || task.status === "attention") return true;
  return task.archivedAt === undefined && (task.completedAt === undefined || now < task.completedAt + ADMIRAL_TASK_RECENT_MS);
}

export interface AdmiralDelegation {
  readonly taskId: string;
  /** 명시적으로 다시 맡긴 건만 연결한다. 성공한 재시도는 원래 실패 이력을 바꾸지 않는다. */
  readonly retryOf?: string;
  readonly recoveredBy?: string;
  /** 명시적으로 연결한 목표 전체. 구버전의 단일 목표 필드는 첫 항목을 가리킨다. */
  readonly objectives?: readonly AdmiralCommodoreObjectiveSummary[];
  readonly openAsks?: readonly AdmiralOpenAsk[];
  readonly id: string;
  readonly commodoreId: string;
  readonly commodoreAlias: string;
  readonly theaterId?: string;
  readonly theaterLabel?: string;
  readonly objectiveId?: string;
  readonly objectiveTitle?: string;
  readonly objectiveLinkSource?: "explicit" | "legacy";
  readonly request: string;
  readonly status: AdmiralDelegationStatus;
  readonly needsAttention: boolean;
  readonly attentionReason?: string;
  readonly summary?: string;
  readonly latestReply?: string;
  readonly latestReplyAt?: number;
  readonly evidence?: readonly AdmiralDelegationEvidence[];
  readonly sourceMessageSeq?: number;
  readonly sourceTurnId?: string;
  readonly transcriptSeq?: number;
  readonly commodoreMessageSeq?: number;
  readonly lastCheckedSeq?: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly completedAt?: number;
}

export type AdmiralActivityKind =
  | "turn_started"
  | "turn_completed"
  | "turn_error"
  | "delegation_created"
  | "delegation_updated"
  | "delegation_completed"
  | "delegation_attention"
  | "commodore_reply"
  | "commodore_ask"
  | "objective_update";

export interface AdmiralActivityItem {
  readonly id: string;
  readonly kind: AdmiralActivityKind;
  readonly at: number;
  readonly title: string;
  readonly detail?: string;
  readonly commodoreId?: string;
  readonly commodoreAlias?: string;
  readonly delegationId?: string;
  readonly objectiveId?: string;
  readonly objectiveTitle?: string;
  readonly status?: AdmiralDelegationStatus;
  readonly needsAttention?: boolean;
}

export interface AdmiralCommodoreObjectiveSummary {
  readonly objectiveId: string;
  readonly title: string;
  readonly status: "open" | "done" | "archived";
  readonly missionsDone: number;
  readonly missionsTotal: number;
  readonly updatedAt: number;
}

export interface AdmiralCommodoreSummary {
  readonly commodoreId: string;
  readonly alias?: string;
  readonly label: string;
  readonly description?: string;
  readonly phase: "off" | "idle" | "turn" | "retrying" | "error";
  readonly step?: string | null;
  readonly openAsks: number;
  readonly activeDelegationCount: number;
  readonly needsAttention: boolean;
  readonly theaters: readonly { readonly theaterId: string; readonly label: string }[];
  readonly objectives: readonly AdmiralCommodoreObjectiveSummary[];
}

export type AdmiralTranscriptEntry =
  | { readonly seq: number; readonly at: number; readonly kind: "message"; readonly text: string; readonly references?: readonly CommodoreMessageReference[]; readonly turnId?: string }
  | { readonly seq: number; readonly at: number; readonly kind: "text"; readonly reportDelegationIds?: readonly string[]; readonly text: string; readonly turnId?: string }
  | { readonly seq: number; readonly at: number; readonly kind: "thinking"; readonly text: string; readonly turnId?: string }
  | { readonly seq: number; readonly at: number; readonly kind: "tool"; readonly name: string; readonly detail?: string; readonly ok?: boolean; readonly error?: string; readonly toolUseId?: string; readonly turnId?: string }
  | { readonly seq: number; readonly at: number; readonly kind: "delegation"; readonly delegationId: string; readonly commodoreId: string; readonly commodoreAlias: string; readonly status: AdmiralDelegationStatus; readonly summary: string; readonly objectiveId?: string; readonly turnId?: string }
  | { readonly seq: number; readonly at: number; readonly kind: "result"; readonly outcome: "ok" | "error" | "cancelled"; readonly error?: string; readonly detail?: string; readonly costUsd?: number; readonly inputTokens?: number; readonly outputTokens?: number; readonly turnId?: string }
  | { readonly seq: number; readonly at: number; readonly kind: "clear" };

export type AdmiralTranscriptInput =
  | { readonly kind: "message"; readonly text: string; readonly references?: readonly CommodoreMessageReference[]; readonly turnId?: string }
  | { readonly kind: "text"; readonly reportDelegationIds?: readonly string[]; readonly text: string; readonly turnId?: string }
  | { readonly kind: "thinking"; readonly text: string; readonly turnId?: string }
  | { readonly kind: "tool"; readonly name: string; readonly detail?: string; readonly ok?: boolean; readonly error?: string; readonly toolUseId?: string; readonly turnId?: string }
  | { readonly kind: "delegation"; readonly delegationId: string; readonly commodoreId: string; readonly commodoreAlias: string; readonly status: AdmiralDelegationStatus; readonly summary: string; readonly objectiveId?: string; readonly turnId?: string }
  | { readonly kind: "result"; readonly outcome: "ok" | "error" | "cancelled"; readonly error?: string; readonly detail?: string; readonly costUsd?: number; readonly inputTokens?: number; readonly outputTokens?: number; readonly turnId?: string }
  | { readonly kind: "clear" };

export interface AdmiralTranscriptPage {
  readonly entries: readonly AdmiralTranscriptEntry[];
  readonly hasMore: boolean;
  readonly clearedThrough: number;
}

export type AdmiralLiveEvent =
  | { readonly kind: "text-delta"; readonly reportDelegationIds?: readonly string[]; readonly text: string; readonly turnId?: string }
  | { readonly kind: "thinking-delta"; readonly text: string; readonly turnId?: string }
  | { readonly kind: "tool-start"; readonly name: string; readonly toolUseId?: string; readonly detail?: string; readonly turnId?: string }
  | { readonly kind: "tool-end"; readonly name: string; readonly ok: boolean; readonly toolUseId?: string; readonly turnId?: string };

export interface AdmiralStateView {
  readonly enabled: boolean;
  readonly language: "en" | "ko";
  readonly coordinates: AdmiralCoordinates | null;
  readonly defaults: AdmiralCoordinates;
  readonly star: AdmiralStarStatus;
  readonly run: AdmiralRunStatus;
  readonly routines: readonly AdmiralRoutine[];
  readonly tasks: readonly AdmiralTask[];
  readonly delegations: readonly AdmiralDelegation[];
  readonly activity: readonly AdmiralActivityItem[];
  readonly commodores: readonly AdmiralCommodoreSummary[];
  readonly clearedThrough: number;
  readonly updatedAt: number;
}

export type AdmiralEvent =
  | { readonly op: "tasks"; readonly tasks: readonly AdmiralTask[]; readonly star: AdmiralStarStatus }
  | { readonly op: "state"; readonly state: AdmiralStateView }
  | { readonly op: "transcript"; readonly entry: AdmiralTranscriptEntry }
  | { readonly op: "live"; readonly event: AdmiralLiveEvent }
  | { readonly op: "run"; readonly run: AdmiralRunStatus; readonly star: AdmiralStarStatus }
  | { readonly op: "delegation"; readonly delegation: AdmiralDelegation; readonly star: AdmiralStarStatus }
  | { readonly op: "activity"; readonly item: AdmiralActivityItem; readonly star: AdmiralStarStatus }
  | { readonly op: "cleared"; readonly clearedThrough: number; readonly star: AdmiralStarStatus };

/**
 * 실행 상태·위임 원장·사령관 질문 상태를 바탕으로 별 4상태를 결정론적으로 산출한다.
 */
export function deriveAdmiralStarState(input: {
  readonly runPhase: AdmiralRunPhase;
  readonly runError?: string;
  readonly delegations: readonly Pick<AdmiralDelegation, "status" | "needsAttention" | "attentionReason" | "recoveredBy" | "updatedAt" | "completedAt">[];
  readonly commodoreOpenAsks?: number;
  readonly lastCompletedAt?: number;
  readonly lastAcknowledgedAt?: number;
  readonly now?: number;
}): AdmiralStarStatus {
  const now = input.now ?? Date.now();
  const activeDelegations = input.delegations.filter(
    (item) => item.status === "queued" || item.status === "working",
  ).length;
  const attentionDelegations = input.delegations.filter(
    (item) => item.needsAttention || item.status === "waiting_input" || (item.status === "failed" && !item.recoveredBy),
  );
  const openAsks = Math.max(0, input.commodoreOpenAsks ?? 0);
  const attentionCount = attentionDelegations.length + (input.runPhase === "error" ? 1 : 0) + (attentionDelegations.length === 0 && openAsks > 0 ? openAsks : 0);

  if (input.runPhase === "error") {
    return {
      state: "attention",
      reason: input.runError || "admiral_turn_error",
      activeDelegations,
      attentionCount: Math.max(1, attentionCount),
      updatedAt: now,
    };
  }
  if (attentionDelegations.length > 0) {
    return {
      state: "attention",
      reason: attentionDelegations[0]?.attentionReason ?? attentionDelegations[0]?.status,
      activeDelegations,
      attentionCount: Math.max(1, attentionCount),
      updatedAt: now,
    };
  }
  if (openAsks > 0) {
    return {
      state: "attention",
      reason: "commodore_ask_waiting",
      activeDelegations,
      attentionCount: openAsks,
      updatedAt: now,
    };
  }
  if (input.runPhase === "turn" || activeDelegations > 0) {
    return {
      state: "working",
      reason: input.runPhase === "turn" ? "admiral_turn" : "delegation_in_progress",
      activeDelegations,
      attentionCount: 0,
      updatedAt: now,
    };
  }
  const latestComplete = Math.max(
    input.lastCompletedAt ?? 0,
    ...input.delegations.map((item) => (item.status === "completed" ? (item.completedAt ?? item.updatedAt) : 0)),
  );
  if (latestComplete > 0 && latestComplete > (input.lastAcknowledgedAt ?? 0)) {
    return {
      state: "complete",
      reason: "response_ready",
      activeDelegations: 0,
      attentionCount: 0,
      updatedAt: now,
    };
  }
  return {
    state: "idle",
    activeDelegations: 0,
    attentionCount: 0,
    updatedAt: now,
  };
}
