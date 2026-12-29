/**
 * Admiral (1급 개인 에이전트 실험 기능) 공유 프로토콜 계약.
 *
 * 브라우저·데스크톱·코어가 같은 상태·위임 원장·실시간 사건·별 4상태 어휘를 쓴다.
 * Node 전용 API나 원시 파일시스템 경로는 절대 싣지 않는다.
 */

import type { ExecutionMode } from "../../objectives/shared/execution-mode.js";
import type { AgentEffort } from "../../models/shared/models.js";
import {
  IDENTITY_TONES,
  isIdentityTone,
  type IdentityTone,
} from "../../commodore/shared/identity-tones.js";
import {
  WORLD_ADMIRAL_HATS,
  isWorldAdmiralHat,
  type WorldAdmiralHat,
} from "../../commodore/shared/avatars.js";
import {
  MAX_ROUTINES,
  type CommodoreContextDetail,
  type CommodoreMessageReference,
  type CommodoreRoutine,
  type RoutineInput,
  type RoutineSchedule,
  type RoutineUpdate,
} from "../../commodore/shared/contracts/types.js";

export { IDENTITY_TONES, isIdentityTone, WORLD_ADMIRAL_HATS, isWorldAdmiralHat };
export type { IdentityTone, WorldAdmiralHat };

export const WORLD_ADMIRAL_CAPES = ["starlight", "hero", "forest", "aurora", "none"] as const;
export type WorldAdmiralCape = (typeof WORLD_ADMIRAL_CAPES)[number];

export const WORLD_ADMIRAL_TRAILS = ["stardust", "sakura", "rainbow", "none"] as const;
export type WorldAdmiralTrail = (typeof WORLD_ADMIRAL_TRAILS)[number];

export function isWorldAdmiralCape(value: unknown): value is WorldAdmiralCape {
  return (
    value === "starlight"
    || value === "hero"
    || value === "forest"
    || value === "aurora"
    || value === "none"
  );
}

export function isWorldAdmiralTrail(value: unknown): value is WorldAdmiralTrail {
  return (
    value === "stardust"
    || value === "sakura"
    || value === "rainbow"
    || value === "none"
  );
}

/** 더 월드와 콘솔 제독 아바타가 `admiral/state.json`에서 함께 읽고 쓰는 제독 외형 설정. */
export interface AdmiralStyle {
  readonly tone: IdentityTone;
  readonly hat: WorldAdmiralHat;
  readonly cape: WorldAdmiralCape;
  readonly trail: WorldAdmiralTrail;
}

export type AdmiralStylePatch = Partial<AdmiralStyle>;

export const ADMIRAL_STYLE_LEGACY_STORAGE_KEY = "fleet.theWorld.admiralStyle.v2" as const;

export const DEFAULT_ADMIRAL_STYLE: AdmiralStyle = Object.freeze({
  tone: "amber",
  hat: "admiral",
  cape: "starlight",
  trail: "stardust",
});

export function sanitizeAdmiralStyle(
  raw: unknown,
  fallback: AdmiralStyle = DEFAULT_ADMIRAL_STYLE,
): AdmiralStyle {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return fallback;
  }
  const record = raw as Record<string, unknown>;
  return {
    tone: isIdentityTone(record.tone) ? record.tone : fallback.tone,
    hat: isWorldAdmiralHat(record.hat) ? record.hat : fallback.hat,
    cape: isWorldAdmiralCape(record.cape) ? record.cape : fallback.cape,
    trail: isWorldAdmiralTrail(record.trail) ? record.trail : fallback.trail,
  };
}

export function areAdmiralStylesEqual(a: AdmiralStyle, b: AdmiralStyle): boolean {
  return a.tone === b.tone && a.hat === b.hat && a.cape === b.cape && a.trail === b.trail;
}

export interface AdmiralStyleResponse {
  readonly style: AdmiralStyle;
  /** `state.json`에 스타일이 명시적으로 저장되었는지 여부(1회 localStorage 이관 판별용). */
  readonly persisted: boolean;
  readonly updatedAt: number;
}

export const ADMIRAL_CHANNEL = "admiral" as const;
export const FLEET_ADMIRAL_TOOL_GROUP = "fleet-admiral" as const;
export const ADMIRAL_BROWSER_SCOPE_ID = "admiral:primary" as const;
export const MAX_ADMIRAL_ROUTINES = MAX_ROUTINES;

export type AdmiralRoutineSchedule = RoutineSchedule;
export type AdmiralRoutineInput = RoutineInput;
export type AdmiralRoutineUpdate = RoutineUpdate;
export type AdmiralRoutine = CommodoreRoutine & { readonly pausedOnPromotion?: true | undefined };
export type AdmiralContextDetail = CommodoreContextDetail;

export const ADMIRAL_REPORT_LEVELS = ["attention_only", "outcomes", "milestones", "detailed"] as const;
export type AdmiralReportLevel = typeof ADMIRAL_REPORT_LEVELS[number];
export const ADMIRAL_DEFAULT_REPORT_LEVEL: AdmiralReportLevel = "milestones";

export const ADMIRAL_API_PATHS = {
  state: "/api/v1/admiral/state",
  style: "/api/v1/admiral/style",
  taskHistory: "/api/v1/admiral/task-history",
  transcript: "/api/v1/admiral/transcript",
  message: "/api/v1/admiral/message",
  attachment: "/api/v1/admiral/attachment",
  answerAsk: "/api/v1/admiral/answer-ask",
  reportLevel: "/api/v1/admiral/report-level",
  coordinates: "/api/v1/admiral/coordinates",
  stop: "/api/v1/admiral/stop",
  clear: "/api/v1/admiral/clear",
  acknowledge: "/api/v1/admiral/acknowledge",
  routineToggle: "/api/v1/admiral/routine-toggle",
  routineRemove: "/api/v1/admiral/routine-remove",
  command: "/api/v1/admiral/command",
  approval: "/api/v1/admiral/approval",
  planEdit: "/api/v1/admiral/plan-edit",
  planSay: "/api/v1/admiral/plan-say",
  planUndo: "/api/v1/admiral/plan-undo",
  planLaunch: "/api/v1/admiral/plan-launch",
  planClose: "/api/v1/admiral/plan-close",
  retryQuestion: "/api/v1/admiral/retry-question",
  advance: "/api/v1/admiral/advance",
  recall: "/api/v1/admiral/recall",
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
  readonly activeTasks: number;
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
  /** 지금 턴이 답하는 사람 메시지. 도는 중에 건넨 말을 턴이 받으면 그 말로 바뀐다. */
  readonly messageSeq?: number;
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
  readonly taskforceId?: string;
  readonly objectiveId?: string;
  readonly detail?: string;
}

export interface AdmiralOpenAsk {
  readonly id: string;
  readonly reason: string;
  readonly objectiveId?: string | null;
  /** 태스크포스 방 위임처럼 여러 사령관이 질문할 수 있을 때 실제 질문한 사령관. */
  readonly commodoreId?: string;
  readonly commodoreAlias?: string;
  readonly taskforceId?: string;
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

/**
 * `ask`: 평소 대화. 새 위임은 사람이 승인한 뒤에 나간다.
 * `full`: 전권 위임. 묻지 않고 나간다. 사령관의 질문은 두 모드 모두 사람에게 간다.
 */
export type AdmiralCommandMode = "ask" | "full";

/** 작전의 배 한 척. 목표 하나를 맡을 사령관 또는 태스크포스 하나를 싣는다. */
export interface AdmiralPlanShip {
  readonly id: string;
  /** `commodoreId` 와 `taskforceId` 중 하나만 있다. */
  readonly commodoreId?: string;
  readonly taskforceId?: string;
  readonly theaterId?: string;
  readonly goal: string;
  /** 사람이 방금 불러 맡을 일을 아직 정하지 않았다. 정하기 전에는 개시할 수 없다. */
  readonly goalOpen?: true;
  /** `aside`에만 있다. 보류한 배는 갑판 끝에 남고, 뺀 배는 일지에서 다시 부른다. */
  readonly how?: "hold" | "drop";
  readonly items: readonly string[];
  /** 판단에 필요한 사람 원문 인용(선택). */
  readonly personWords?: string;
  /** 지킬 조건과 완료 확인 방법(선택). */
  readonly constraints?: string;
  /** 이 사령관을 부른 이유. 비울 수 없다. */
  readonly why: string;
  /** 1부터 센다. 앞 진이 모두 끝나야 다음 진이 떠난다. */
  readonly wave: number;
  readonly fallback?: string;
}

export const DELEGATION_FIELD_KEYS = ["goal", "context", "personWords", "constraints"] as const;
export type AdmiralDelegationFieldKey = (typeof DELEGATION_FIELD_KEYS)[number];

export const DELEGATION_FIELD_TITLES: Readonly<Record<"en" | "ko", Readonly<Record<AdmiralDelegationFieldKey, string>>>> = Object.freeze({
  en: Object.freeze({
    goal: "Goal",
    context: "Context",
    personWords: "Person's words",
    constraints: "Constraints",
  }),
  ko: Object.freeze({
    goal: "목표",
    context: "배경",
    personWords: "사람 원문",
    constraints: "제약",
  }),
});

export function delegationFieldTitle(key: AdmiralDelegationFieldKey, language: "en" | "ko"): string {
  return DELEGATION_FIELD_TITLES[language][key];
}

export const DELEGATION_FIELD_LIMITS = Object.freeze({
  goalHeadline: 80,
  goal: 500,
  context: 300,
  personWords: 300,
  constraints: 400,
  followUp: 300,
});

export interface AdmiralDelegationFields {
  readonly goal: string;
  readonly context: string;
  readonly personWords?: string;
  readonly constraints?: string;
}

/** 대화와 작전 입안이 함께 쓰는 위임 글 조립 함수. 빈 선택 칸은 제목까지 생략한다. */
export function formatDelegationBrief(fields: AdmiralDelegationFields, language: "en" | "ko" = "en"): string {
  const sections: string[] = [];
  for (const key of DELEGATION_FIELD_KEYS) {
    const value = fields[key]?.trim();
    if (!value) continue;
    sections.push(`# ${delegationFieldTitle(key, language)}\n${value}`);
  }
  return sections.join("\n\n");
}

export function buildShipGoal(goal: string, items: readonly string[]): string {
  const head = goal.trim();
  const list = items.map((item) => item.trim()).filter(Boolean).map((item) => `- ${item}`).join("\n");
  return [head, list].filter(Boolean).join("\n");
}

export function buildShipContext(
  operation: { readonly name?: string | undefined; readonly title?: string | undefined; readonly aim?: string | undefined; readonly win?: string | undefined },
  language: "en" | "ko",
): string {
  const title = (operation.name ?? operation.title ?? "").trim();
  const aim = (operation.aim ?? "").trim();
  const win = (operation.win ?? "").trim();
  const head = [title, aim && aim !== title ? aim : ""].filter(Boolean).join(" — ");
  const winLine = win ? `${language === "ko" ? "성공 모습" : "Success"}: ${win}` : "";
  return [head, winLine].filter(Boolean).join("\n");
}

export function buildShipConstraints(
  input: { readonly due?: string | undefined; readonly fallback?: string | undefined; readonly constraints?: string | undefined },
  language: "en" | "ko",
): string | undefined {
  const constraints = input.constraints?.trim();
  const due = input.due?.trim();
  const fallback = input.fallback?.trim();
  const parts = [
    constraints || "",
    due ? `${language === "ko" ? "기한" : "Due"}: ${due}` : "",
    fallback ? `${language === "ko" ? "막히면" : "If blocked"}: ${fallback}` : "",
  ].filter(Boolean);
  return parts.length ? parts.join("\n") : undefined;
}

export function buildShipDelegationFields(
  ship: Pick<AdmiralPlanShip, "goal" | "items" | "personWords" | "constraints" | "fallback">,
  operation: { readonly name?: string | undefined; readonly title?: string | undefined; readonly aim?: string | undefined; readonly due?: string | undefined; readonly win?: string | undefined },
  language: "en" | "ko",
): AdmiralDelegationFields {
  const goal = buildShipGoal(ship.goal, ship.items);
  const context = buildShipContext(operation, language) || ship.goal.trim();
  const personWords = ship.personWords?.trim() || undefined;
  const constraints = buildShipConstraints({ due: operation.due, fallback: ship.fallback, constraints: ship.constraints }, language);
  return {
    goal,
    context,
    ...(personWords ? { personWords } : {}),
    ...(constraints ? { constraints } : {}),
  };
}

const GOAL_HEADING_ONLY = /^(?:#{1,6}\s*)?(?:goal|목표)\s*:?\s*$/iu;
const GOAL_HEADING_INLINE = /^(?:#{1,6}\s*)?(?:goal|목표)\s*:\s*(.+)$/iu;

/** 첫 줄을 일 이름으로 쓰는 자리에 `Goal`·`목표` 제목이 나오지 않게 본문 첫 줄을 뽑는다. */
export function delegationHeadline(request: string, fields?: Pick<AdmiralDelegationFields, "goal">): string {
  const fromFields = fields?.goal?.trim().split(/\r?\n/u, 1)[0]?.trim();
  if (fromFields) return fromFields;
  const lines = request.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return "";
  const first = lines[0]!;
  const inline = GOAL_HEADING_INLINE.exec(first);
  if (inline?.[1]) return inline[1].trim();
  if (GOAL_HEADING_ONLY.test(first)) return lines[1] ?? "";
  return first;
}

export interface AdmiralPlanMove {
  readonly id: string;
  readonly at: number;
  readonly by: "person" | "admiral";
  readonly text: string;
}

export interface AdmiralPlanOption {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  /** 이 답을 고르면 될 편성. 화면이 고르기 전에 미리 보여 준다. */
  readonly ships?: readonly AdmiralPlanShip[];
}

/** 입안에서 오간 말 한마디. 사람, 제독, 사령관이 같은 줄에 남는다. */
export interface AdmiralPlanLine {
  readonly id: string;
  readonly at: number;
  readonly by: "person" | "admiral" | "commodore";
  /** 말한 사령관. `by`가 `commodore`일 때만 있다. */
  readonly commodoreId?: string;
  /** 받는 사령관. 사람이 직접 말했거나 사령관이 다음 사람을 지목했을 때 있다. */
  readonly to?: string;
  readonly text: string;
  /** `thinking`은 아직 말하기 전, `failed`는 답하지 못했다. 둘 다 `text`가 비어 있다. */
  readonly status?: "thinking" | "failed";
}

/** 입안 중인 작전. 한 번에 하나이며, 사람이 개시하기 전에는 위임이 아니다. */
export interface AdmiralPlan {
  readonly id: string;
  /** 편성이 바뀔 때마다 오른다. 개시는 사람이 본 `rev` 로만 받는다. */
  readonly rev: number;
  readonly name: string;
  readonly aim: string;
  readonly due?: string;
  readonly win?: string;
  readonly ships: readonly AdmiralPlanShip[];
  /** 보류하거나 내린 배. 다시 부르면 그대로 돌아온다. */
  readonly aside: readonly AdmiralPlanShip[];
  readonly moves: readonly AdmiralPlanMove[];
  /** `question`은 사람이 정할 것 하나다. */
  readonly proposal?: { readonly id: string; readonly question?: string; readonly options: readonly AdmiralPlanOption[] };
  readonly talk: readonly AdmiralPlanLine[];
  /** 사령관들이 이야기하는 중이다. 사람이 말하면 바로 멈춘다. */
  readonly talking?: true;
  /** 1.374 이하의 앱이 읽는 자리. 늘 비어 있다. */
  readonly consults: readonly never[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type AdmiralPlanEdit =
  | { readonly op: "add"; readonly commodoreId?: string; readonly taskforceId?: string }
  | { readonly op: "drop"; readonly shipId: string }
  | { readonly op: "hold"; readonly shipId: string }
  | { readonly op: "recall"; readonly shipId: string }
  | { readonly op: "wave"; readonly shipId: string; readonly wave: number }
  | { readonly op: "assign"; readonly shipId: string; readonly commodoreId?: string; readonly taskforceId?: string }
  | { readonly op: "option"; readonly proposalId: string; readonly optionId: string };

/** 사람의 승인을 기다리는 위임 묶음. 승인하면 저장된 내용 그대로 나간다. 그 전에는 위임 원장에 없다. */
export interface AdmiralApproval extends AdmiralTaskMetadata {
  readonly id: string;
  readonly at: number;
  /** 이미 있는 작전에 더하는 위임이면 그 작전. */
  readonly taskId?: string;
  readonly items: readonly {
    readonly commodoreId?: string;
    readonly taskforceId?: string;
    readonly alias: string;
    readonly request: string;
    readonly fields?: AdmiralDelegationFields;
  }[];
}

export interface AdmiralRecallResult {
  /** 전달 전에 취소한 위임 수. */
  readonly cancelled: number;
  /** 일하던 턴을 멈춘 위임 수. */
  readonly stopped: number;
  /** 방에 이미 올라가 되물릴 수 없는 태스크포스 이름. */
  readonly posted: readonly string[];
  /** 이미 만들어져 그대로 남는 목표. */
  readonly objectives: readonly AdmiralCommodoreObjectiveSummary[];
  /** 끊겨 있어 다시 이어질 때 멈출 머신의 이름. */
  readonly disconnected?: readonly string[];
}

/** 실제 위임 원장에서 계산한다. 정리는 작업 취소와 독립적이다. */
export interface AdmiralTask extends AdmiralTaskMetadata {
  readonly id: string;
  readonly delegationIds: readonly string[];
  readonly sourceMessageSeqs: readonly number[];
  readonly status: "active" | "attention" | "completed" | "cancelled" | "closed";
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly completedAt?: number;
  readonly archivedAt?: number;
  /** 개시했지만 아직 떠나지 않은 다음 진. 남아 있으면 앞 진이 끝나도 `completed` 가 아니다. */
  readonly upcoming?: readonly AdmiralPlanShip[];
  /** 앞 진이 막혀 다음 진을 멈춘 이유. 상태는 `attention` 이다. */
  readonly hold?: { readonly reason: string; readonly at: number };
}

/** 보관한 태스크는 상태와 관계없이 기본 목록에서 내려간다. 실행은 계속된다. */
export function isTaskVisibleByDefault(task: AdmiralTask, now: number): boolean {
  if (task.archivedAt !== undefined) return false;
  if (task.status === "active" || task.status === "attention") return true;
  return task.completedAt === undefined || now < task.completedAt + ADMIRAL_TASK_RECENT_MS;
}

/** 새 보고가 와도 자리가 바뀌지 않게 만든 시각 내림차순으로 세우고, 같으면 id로 고정한다. */
export function compareTasksNewestFirst(
  a: Pick<AdmiralTask, "createdAt" | "id">,
  b: Pick<AdmiralTask, "createdAt" | "id">,
): number {
  return b.createdAt - a.createdAt || a.id.localeCompare(b.id);
}

/** 함대의 다른 머신. 이 콘솔의 사령관에는 없다. */
export interface AdmiralMachineRef {
  readonly id: string;
  readonly kind: "ssh" | "wsl";
  readonly name: string;
}

export interface AdmiralMachine extends AdmiralMachineRef {
  /** `outdated`: 켜져 있지만 제독이 닿을 수 없는 옛 버전이다. */
  readonly state: "on" | "off" | "outdated";
}

export interface AdmiralDelegation {
  /** 맡긴 상대가 있는 머신. 이 콘솔이면 없다. */
  readonly machine?: AdmiralMachineRef;
  readonly taskId: string;
  /** 명시적으로 다시 맡긴 건만 연결한다. 성공한 재시도는 원래 실패 이력을 바꾸지 않는다. */
  readonly retryOf?: string;
  readonly recoveredBy?: string;
  /** 위임 이력은 남기고 범위에서 제외한 사람 메시지를 가리킨다. 사람 턴이 아니면 없다. */
  readonly excludedByMessageSeq?: number;
  readonly excludedAt?: number;
  /** 명시적으로 연결한 목표 전체. 첫 항목을 대화의 대표 링크로 쓴다. */
  readonly objectives?: readonly AdmiralCommodoreObjectiveSummary[];
  readonly openAsks?: readonly AdmiralOpenAsk[];
  readonly id: string;
  /** 생략 시 기존 1:1 사령관 위임("commodore"). */
  readonly targetKind?: "commodore" | "taskforce";
  readonly taskforceId?: string;
  readonly taskforceName?: string;
  readonly taskforceMessageSeq?: number;
  readonly taskforceMentions?: readonly string[];
  readonly taskforceMemberIds?: readonly string[];
  readonly commodoreId: string;
  readonly commodoreAlias: string;
  readonly theaterId?: string;
  readonly theaterLabel?: string;
  readonly objectiveId?: string;
  readonly objectiveTitle?: string;
  /** 단일 위임의 최신 목표 수행 방식 — 응답 투영 시 실시간 계산하며 위임 원장에 고정 저장하지 않는다. */
  readonly objectiveExecutionMode?: ExecutionMode;
  readonly request: string;
  readonly fields?: AdmiralDelegationFields;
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
  readonly taskforceId?: string;
  readonly delegationId?: string;
  readonly objectiveId?: string;
  readonly objectiveTitle?: string;
  readonly status?: AdmiralDelegationStatus;
  readonly needsAttention?: boolean;
}

export interface AdmiralCommodoreObjectiveSummary {
  readonly objectiveId: string;
  readonly commodoreId?: string;
  readonly title: string;
  /** 작업 상태. 완료가 보관보다 앞서므로 `archived` 는 끝나지 않은 채 보관된 목표에만 선다(옛 스냅샷 호환). */
  readonly status: "open" | "done" | "archived";
  /** 보관 여부 — 작업 상태와 독립이다. 완료 후 보관한 목표도 `status: "done"` 과 함께 싣고, 복원하면 빠진다. */
  readonly archived?: boolean;
  readonly commenced?: boolean;
  /** 열린 목표가 나아가지 않는 까닭. 사람이 멈춘 것(`stopped`)은 실패가 아니다. */
  readonly attention?: "failed" | "stopped" | "review";
  readonly executionMode?: ExecutionMode;
  readonly missionsDone: number;
  readonly missionsTotal: number;
  readonly updatedAt: number;
}

/** 채팅의 목표·작전 줄이 보여 주는 상태. */
export type AdmiralLineState = "queued" | "running" | "stopped" | "failed" | "waiting" | "done" | "archived" | "cancelled";

export function admiralObjectiveState(row: Pick<AdmiralCommodoreObjectiveSummary, "status" | "archived" | "commenced" | "attention">): AdmiralLineState {
  if (row.archived || row.status === "archived") return "archived";
  if (row.status === "done") return "done";
  if (row.attention) return row.attention === "review" ? "waiting" : row.attention;
  return row.commenced === false ? "queued" : "running";
}

/**
 * 위임 한 건의 상태. 원장은 사람이 남은 목표를 모두 멈추거나 끝나기 전에 보관한 위임도 막힌 것(`failed`)으로 두지만
 * 여기서는 남은 목표의 상태로 읽는다.
 * 목표가 실패했으면 사람이 볼 일이라 `waiting`이고, 목표 없이 막힌 위임만 `failed`다. `objectives`는 지금의 목표다.
 */
export function admiralDelegationState(
  item: Pick<AdmiralDelegation, "status" | "needsAttention" | "attentionReason" | "openAsks">,
  objectives: readonly AdmiralLineState[],
): AdmiralLineState {
  if (item.status === "cancelled") return "cancelled";
  if (item.status === "completed") return objectives.length && objectives.every((state) => state === "archived") ? "archived" : "done";
  if (item.openAsks?.length || item.status === "waiting_input") return "waiting";
  if (objectives.includes("failed")) return "waiting";
  if (item.status === "failed") {
    if (item.attentionReason !== "objective_archived" && !item.attentionReason?.endsWith(" · stopped")) return "failed";
    const left = objectives.filter((state) => state !== "archived");
    return left.length === 0 ? "archived" : left.find((state) => state === "running" || state === "queued") ?? left.find((state) => state === "stopped") ?? "done";
  }
  if (item.needsAttention) return "waiting";
  return item.status === "queued" && !objectives.includes("running") ? "queued" : "running";
}

/** 보고가 전한 목표 한 줄. 지금 상태는 화면이 상태에서 읽고, `state`에는 보고할 때를 남긴다. */
export interface AdmiralReportObjective {
  readonly objectiveId: string;
  readonly commodoreId?: string;
  readonly title: string;
  readonly state: AdmiralLineState;
  /** 끝난 목표가 남긴 한 문장. */
  readonly note?: string;
}

/** 보고가 전한 위임 하나. 작전과 받는 이, 그때의 상태를 남긴다. */
export interface AdmiralReportRow {
  readonly delegationId: string;
  readonly taskId: string;
  readonly commodoreId: string;
  readonly alias: string;
  readonly taskforceId?: string;
  readonly state: AdmiralLineState;
  readonly objectives: readonly AdmiralReportObjective[];
  /** 서버가 대신 적은 보고의 본문. 질문이 있으면 그 질문이다. */
  readonly body?: string;
}

/** 자동 보고. `plain`이면 제독이 쓴 글이 아니라 원장을 그대로 옮긴 것이라, 화면은 글 대신 줄과 `body`를 보인다. */
export interface AdmiralReport {
  readonly rows: readonly AdmiralReportRow[];
  readonly plain?: true;
}

/** 작전을 개시했다는 알림의 작전과, 이름을 뺀 나머지 말. */
export interface AdmiralLaunch extends Pick<AdmiralTaskMetadata, "title" | "emoji"> {
  readonly taskId: string;
  readonly text: string;
}

export interface AdmiralCommodoreSummary {
  readonly machine?: AdmiralMachineRef;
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

export interface AdmiralTaskforceSummary {
  readonly machine?: AdmiralMachineRef;
  readonly taskforceId: string;
  readonly name: string;
  readonly topic: string;
  readonly members: readonly { readonly commodoreId: string; readonly label: string }[];
  readonly judgingCount: number;
  readonly chainPaused: boolean;
  readonly activeDelegationCount: number;
  readonly openAsks: number;
  readonly lastSeq: number;
}

export interface AdmiralMessageImages {
  readonly messageId: string;
  readonly attachmentIds: readonly string[];
  readonly preview: boolean;
}

/** 사람이 고른 보고의 대화 번호와 그 보고에서 되묻는 위임. 본문은 서버의 기록에서만 읽는다. */
export interface AdmiralReportRef {
  readonly seq: number;
  readonly delegationId: string;
}

/** 오류로 끝난 턴이 전하지 못한 사람의 말. `retrying`이면 곧 다시 보내고, 없으면 건너뛰고 다음 말로 넘어갔다. */
export interface AdmiralUndelivered {
  readonly messageSeq: number;
  readonly retrying?: true;
}

/** 제독이 앞서 사람에게 한 말 가운데 틀린 것과 맞는 말. */
export interface AdmiralAnswerFix {
  readonly before: string;
  readonly after: string;
}

/**
 * 사령관의 답을 받아 제독이 합쳐 쓴 답. 어느 말의 어느 질문에 답하는지는 서버가 채운다.
 * `failedIds`는 답을 받지 못한 질문이다. 모두 여기에 있으면 첫 답을 대신하지 못한다.
 */
export interface AdmiralAnswer {
  readonly questionIds: readonly string[];
  readonly failedIds?: readonly string[];
  /** 이 답이 풀어 주는 사람의 말. 그 말을 아직 불러오지 않은 화면도 인용할 수 있게 앞부분을 함께 둔다. */
  readonly asked: readonly { readonly seq: number; readonly text: string }[];
  /** 같은 말에 앞서 쓴 합친 답의 번호. */
  readonly replaces?: number;
  readonly fixes?: readonly AdmiralAnswerFix[];
}

/** 제독이 사람의 말 때문에 사령관에게 물은 질문. */
export interface AdmiralQuestionEntry {
  readonly questionId: string;
  readonly commodoreId: string;
  readonly commodoreAlias: string;
  readonly question: string;
  readonly messageSeq: number;
  /** 새로 묻지 않고 앞서 보낸 질문에 이 말을 이었다. */
  readonly joined?: true;
  /** 답을 받지 못해 다시 물은 앞 질문. */
  readonly retryOf?: string;
}

export type AdmiralTranscriptEntry =
  | { readonly seq: number; readonly at: number; readonly kind: "message"; readonly planId?: string; readonly text: string; readonly images?: AdmiralMessageImages; readonly references?: readonly CommodoreMessageReference[]; readonly reportRef?: AdmiralReportRef; readonly turnId?: string }
  | ({ readonly seq: number; readonly at: number; readonly kind: "question"; readonly turnId?: string } & AdmiralQuestionEntry)
  | { readonly seq: number; readonly at: number; readonly kind: "text"; readonly planId?: string; /** 이 글이 답하는 사람의 말. */ readonly messageSeq?: number; readonly answer?: AdmiralAnswer; /** 작전을 개시했다는 알림이다. */ readonly launched?: true; readonly launch?: AdmiralLaunch; readonly reportDelegationIds?: readonly string[]; readonly report?: AdmiralReport; readonly text: string; readonly turnId?: string }
  | { readonly seq: number; readonly at: number; readonly kind: "thinking"; readonly text: string; readonly turnId?: string }
  | { readonly seq: number; readonly at: number; readonly kind: "tool"; readonly name: string; readonly detail?: string; readonly ok?: boolean; readonly error?: string; readonly toolUseId?: string; readonly turnId?: string }
  | { readonly seq: number; readonly at: number; readonly kind: "delegation"; readonly delegationId: string; readonly commodoreId: string; readonly commodoreAlias: string; readonly taskforceId?: string; readonly status: AdmiralDelegationStatus; readonly summary: string; readonly objectiveId?: string; readonly turnId?: string }
  | { readonly seq: number; readonly at: number; readonly kind: "result"; readonly outcome: "ok" | "error" | "cancelled"; readonly error?: string; readonly detail?: string; readonly costUsd?: number; readonly inputTokens?: number; readonly outputTokens?: number; readonly undelivered?: AdmiralUndelivered; readonly turnId?: string }
  | { readonly seq: number; readonly at: number; readonly kind: "clear" };

export type AdmiralTranscriptInput =
  | { readonly kind: "message"; readonly planId?: string; readonly text: string; readonly images?: AdmiralMessageImages; readonly references?: readonly CommodoreMessageReference[]; readonly reportRef?: AdmiralReportRef; readonly turnId?: string }
  | ({ readonly kind: "question"; readonly turnId?: string } & AdmiralQuestionEntry)
  | { readonly kind: "text"; readonly planId?: string; /** 이 글이 답하는 사람의 말. */ readonly messageSeq?: number; readonly answer?: AdmiralAnswer; /** 작전을 개시했다는 알림이다. */ readonly launched?: true; readonly launch?: AdmiralLaunch; readonly reportDelegationIds?: readonly string[]; readonly report?: AdmiralReport; readonly text: string; readonly turnId?: string }
  | { readonly kind: "thinking"; readonly text: string; readonly turnId?: string }
  | { readonly kind: "tool"; readonly name: string; readonly detail?: string; readonly ok?: boolean; readonly error?: string; readonly toolUseId?: string; readonly turnId?: string }
  | { readonly kind: "delegation"; readonly delegationId: string; readonly commodoreId: string; readonly commodoreAlias: string; readonly taskforceId?: string; readonly status: AdmiralDelegationStatus; readonly summary: string; readonly objectiveId?: string; readonly turnId?: string }
  | { readonly kind: "result"; readonly outcome: "ok" | "error" | "cancelled"; readonly error?: string; readonly detail?: string; readonly costUsd?: number; readonly inputTokens?: number; readonly outputTokens?: number; readonly undelivered?: AdmiralUndelivered; readonly turnId?: string }
  | { readonly kind: "clear" };

export interface AdmiralTranscriptPage {
  readonly entries: readonly AdmiralTranscriptEntry[];
  readonly hasMore: boolean;
  readonly clearedThrough: number;
}

export type AdmiralLiveEvent =
  | { readonly kind: "text-delta"; readonly planId?: string; readonly answer?: AdmiralAnswer; readonly reportDelegationIds?: readonly string[]; readonly text: string; readonly turnId?: string }
  | { readonly kind: "thinking-delta"; readonly text: string; readonly turnId?: string }
  | { readonly kind: "tool-start"; readonly name: string; readonly toolUseId?: string; readonly detail?: string; readonly turnId?: string }
  | { readonly kind: "tool-end"; readonly name: string; readonly ok: boolean; readonly toolUseId?: string; readonly turnId?: string };

export interface AdmiralTaskHistoryPage {
  readonly tasks: readonly AdmiralTask[];
  readonly delegations: readonly AdmiralDelegation[];
  readonly nextOffset?: number;
}

export interface AdmiralStateView {
  readonly reportLevel: AdmiralReportLevel;
  readonly lastAcknowledgedAt: number;
  readonly historyCount: number;
  readonly enabled: boolean;
  readonly language: "en" | "ko";
  readonly coordinates: AdmiralCoordinates | null;
  readonly defaults: AdmiralCoordinates;
  readonly style?: AdmiralStyle;
  readonly stylePersisted?: boolean;
  readonly star: AdmiralStarStatus;
  readonly run: AdmiralRunStatus;
  readonly routines: readonly AdmiralRoutine[];
  readonly tasks: readonly AdmiralTask[];
  readonly delegations: readonly AdmiralDelegation[];
  readonly activity: readonly AdmiralActivityItem[];
  readonly commodores: readonly AdmiralCommodoreSummary[];
  readonly taskforces?: readonly AdmiralTaskforceSummary[];
  /** 함대의 다른 머신. 하나도 없으면 없다. */
  readonly machines?: readonly AdmiralMachine[];
  /** 없으면 `ask`. */
  readonly command?: AdmiralCommandMode;
  readonly planning?: AdmiralPlan;
  readonly approvals?: readonly AdmiralApproval[];
  readonly clearedThrough: number;
  readonly updatedAt: number;
}

export type AdmiralEvent =
  | { readonly op: "tasks"; readonly historyCount: number; readonly tasks: readonly AdmiralTask[]; readonly star: AdmiralStarStatus }
  | { readonly op: "state"; readonly state: AdmiralStateView }
  | { readonly op: "style"; readonly style: AdmiralStyle; readonly persisted: boolean; readonly updatedAt: number }
  | { readonly op: "transcript"; readonly entry: AdmiralTranscriptEntry; readonly retainedFromSeq?: number; readonly lastAcknowledgedAt?: number }
  | { readonly op: "live"; readonly event: AdmiralLiveEvent }
  | { readonly op: "run"; readonly run: AdmiralRunStatus; readonly star: AdmiralStarStatus }
  | { readonly op: "delegation"; readonly delegation: AdmiralDelegation; readonly star: AdmiralStarStatus }
  | { readonly op: "activity"; readonly item: AdmiralActivityItem; readonly star: AdmiralStarStatus }
  | { readonly op: "plan"; readonly plan: AdmiralPlan | null }
  /** 새 사건을 모르는 화면도 바뀐 `star` 를 받도록 같은 때에 `tasks` 도 보낸다. */
  | { readonly op: "approvals"; readonly approvals: readonly AdmiralApproval[]; readonly star: AdmiralStarStatus }
  | { readonly op: "cleared"; readonly clearedThrough: number; readonly star: AdmiralStarStatus };

/** 여러 사령관에게 맡긴 요청도 활동 목록과 같은 단위로 한 번만 센다. */
export function deriveAdmiralStarState(input: {
  readonly runPhase: AdmiralRunPhase;
  readonly tasks: readonly AdmiralTask[];
  /** 사람의 승인을 기다리는 위임 묶음 수. */
  readonly approvals?: number;
  readonly lastCompletedAt: number;
  readonly lastAcknowledgedAt: number;
  readonly now: number;
}): AdmiralStarStatus {
  const failed = input.runPhase === "error";
  let attentionCount = (failed ? 1 : 0) + (input.approvals ?? 0);
  let activeTasks = 0;
  let latestComplete = input.lastCompletedAt;
  for (const task of input.tasks) {
    // 보관한 태스크는 주의·진행 표시를 울리지 않는다.
    const shown = task.archivedAt === undefined;
    if (shown && task.status === "attention") attentionCount++;
    if (shown && task.status === "active") activeTasks++;
    if (task.status === "completed") latestComplete = Math.max(latestComplete, task.completedAt ?? 0);
  }
  const counts = { activeTasks, attentionCount, updatedAt: input.now };
  if (attentionCount) {
    return { ...counts, state: "attention", reason: failed ? "admiral_turn_error" : "task_attention" };
  }
  if (input.runPhase === "turn" || activeTasks) {
    return { ...counts, state: "working", reason: input.runPhase === "turn" ? "admiral_turn" : "task_in_progress" };
  }
  return latestComplete > input.lastAcknowledgedAt
    ? { ...counts, state: "complete", reason: "response_ready" }
    : { ...counts, state: "idle" };
}
