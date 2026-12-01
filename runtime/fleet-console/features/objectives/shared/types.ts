import { MAX_DECISION_QUESTIONS, MAX_DECISION_OPTIONS, MAX_DECISION_QUESTION, MAX_DECISION_LABEL, MAX_DECISION_DESCRIPTION, MAX_DECISION_ANSWER, MAX_SHORT_INPUT, MAX_DECISION_QUESTION_INPUT, MAX_DECISION_HEADER_INPUT, MAX_DECISION_ANSWER_INPUT, decisionQuestionSchema, type DecisionQuestionInput, decisionAnswersSchema, type DecisionAnswersInput, storedDecisionHeader, ownAnswer } from "../../commodore/shared/contracts/questions.js";
export { MAX_DECISION_QUESTIONS, MAX_DECISION_OPTIONS, MAX_DECISION_QUESTION, MAX_DECISION_LABEL, MAX_DECISION_DESCRIPTION, MAX_DECISION_ANSWER, MAX_SHORT_INPUT, MAX_DECISION_QUESTION_INPUT, MAX_DECISION_HEADER_INPUT, MAX_DECISION_ANSWER_INPUT, decisionQuestionSchema, type DecisionQuestionInput, decisionAnswersSchema, type DecisionAnswersInput, storedDecisionHeader, ownAnswer } from "../../commodore/shared/contracts/questions.js";
import { z } from "zod";
import { taskforceIdSchema } from "../../commodore/shared/contracts/taskforce.js";

/** 요청이 시작된 대화의 좌표 — 생성자·후속 파생 관계·현재 발언 권한과는 별개다. */
export const objectiveRequestSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("direct") }).strict(),
  z.object({ kind: z.literal("taskforce"), taskforceId: taskforceIdSchema, seq: z.number().int().positive().safe().optional() }).strict(),
]);
export type ObjectiveRequestSource = z.output<typeof objectiveRequestSourceSchema>;
import type { ConsoleCoordinatesFailureCause, ConsoleTurnFailure } from "../../execution/shared/control.js";
import type { RuntimeId } from "../../execution/shared/role-model.js";
import { objectiveEffortSchema, objectiveModelSchema, roleModelId } from "./model-choice.js";

/** 살아 있는 구성원의 직전 실패와 표시 횟수. acknowledge는 inbox만 해소한다. */
export interface ObjectiveMemberFailure extends ConsoleTurnFailure {
  readonly consecutiveFailures: number;
  readonly acknowledged?: true;
  /** 지휘관 통지가 전달되지 않았다. 호스트의 오류 코드와 메시지는 자르거나 요약하지 않는다. */
  readonly notificationFailure?: { readonly code: string; readonly message: string };
}

/**
 * 배정된 열린 임무가 있는 구성원의 턴이 실패 결말 없이 닫혔는데, 그 턴에서 결과까지 닿은 세션 간 메시지가 하나도 없다.
 * 실패 턴이 아니므로 실패 통지가 울리지 않는 자리다. 다음 턴이 메시지를 남기거나 지휘관이 그 구성원에게 다시 말하면 거둔다.
 */
export interface ObjectiveMemberUnreported {
  /** 그 턴이 닫힌 것을 본 시각(ms). */
  readonly at: number;
  /** 그 턴의 최종 응답 원문(SDK result). 자르거나 요약하지 않는다. 모델이 글을 남기지 않았으면 없다. */
  readonly lastMessage?: string;
  /**
   * 왜 끝내지 못했는지 — 사유를 판정한 출처가 채우는 칸이다(예: Gateway 의 한도 소진 판정). `code` 는 `[a-z_]` 어휘,
   * `detail` 은 그 출처의 원문이다. 판정한 출처가 없으면 null 이고, 화면과 통지는 사유 없이 사실만 말한다.
   */
  readonly reason: { readonly code: string; readonly detail?: string } | null;
  readonly acknowledged?: true;
  /** 지휘관 통지가 전달되지 않았다. 호스트의 오류 코드와 메시지는 자르거나 요약하지 않는다. */
  readonly notificationFailure?: { readonly code: string; readonly message: string };
}
import type { ObjectiveResult, StoredEvidence } from "./results.js";
export type { ObjectiveResult, PrObservation } from "./results.js";

/**
 * 목표 도메인 — 저장 모양과 화면 모양을 가른다.
 *
 * 목표는 Objective 없이 레코드로 태어난다. 첫 기동 전 제목·그룹·시각·프리셋은 `pending` 에 두고, 개시·구상에서
 * 같은 id 의 지휘관 Objective 을 세운 뒤 `pending` 을 없앤다. 기존 지휘관과 따로 만든 Agent Objective 은 Objective
 * 값에서 화면을 만든다. 모든 임무와 기준이 끝나면 인계 대기이고, 그때 남긴 인계 기록이 있어야 검토 대기다 — 둘 다
 * 저장된 상태가 아니라 임무·기준·인계 기록에서 계산한다.
 */

export const MAX_TITLE = 120;
export const MAX_NOTE = 20_000;
/**
 * 목표 하나의 임무 수 상한 — 사람이 50으로 정했다(그 전 40). 2026-11 실측 범위 안이다: 보드·목표 팝업은 200개까지 버티고,
 * 실제 큰 목표의 임무 길이로 잰 지휘관 보드 읽기(objective_read)는 40개 약 0.6만, 100개 약 1.4만 토큰으로 MCP 도구 출력 기본 한도(2.5만) 안이다.
 */
export const MAX_MISSIONS = 50;
/** 임무 하나의 선행 수 상한 — 한 임무가 나머지 모든 임무를 기다릴 수 있으므로 임무 수 상한과 같다. */
export const MAX_PREREQUISITES = MAX_MISSIONS;
/** 목표 하나의 구성원(명단) 수 상한 — 임무 수와 뜻이 다르다. 임무 여럿을 한 구성원이 맡는다. */
export const MAX_MEMBERS = 40;
/** 구성원 역할 이름의 길이 상한(글자 수). */
export const MAX_ROLE = 40;
export const MAX_MISSION_TEXT = 200;
/** 임무 이름 — 보드에 서는 짧은 이름. 이름이 없는 임무는 상세(text) 앞부분을 이 길이로 줄여 이름으로 쓴다. */
export const MAX_MISSION_TITLE = 30;

/** 보드에 서는 임무 이름 — 이름이 있으면 그대로, 없으면 상세의 앞 MAX_MISSION_TITLE 자(코드포인트)를 줄여 쓴다. 저장값은 바꾸지 않는다. */
export function missionTitle(mission: { readonly title?: string; readonly text: string }): string {
  if (mission.title) return mission.title;
  const chars = Array.from(mission.text.trim());
  return chars.length > MAX_MISSION_TITLE ? `${chars.slice(0, MAX_MISSION_TITLE).join("").trimEnd()}…` : chars.join("");
}
/** 달성 기준 — 목표가 이루어졌다고 말할 조건. 개수와 길이, 충족 근거 한 줄의 길이. */
export const MAX_CRITERIA = 20;
export const MAX_CRITERION_TEXT = 300;
export const MAX_EVIDENCE = 300;
/** 사람이 지휘관에게 덧붙이는 말(구상·개시·스티어링) — 받는 상한과 프롬프트에 인용하는 상한이 같다. */
export const MAX_CONTEXT = 2000;
/** 임무 기록 한 건의 줄 — 첫 줄이 결론, 나머지는 근거·남은 것. 산문을 한 줄에 몰아넣지 못하게 줄마다 길이를 묶는다. */
export const MAX_RECORD_LINES = 3;
export const MAX_RECORD_LINE = 160;
/** 한 임무에 남기는 기록 수 — 오래된 것부터 밀려난다. */
export const MAX_RECORDS = 20;
/**
 * 후속 후보 — 진행 중 범위 밖에서 찾은 결함·개선점. 지휘관만 올리고, 사람이 완료하며 고른 것만 새 휴면 목표가 된다.
 * 활성(open + 진행 중 selected) 수·본문 길이·근거 수는 저장 무결성을 위한 상한이다.
 */
export const MAX_FOLLOWUPS = 5;
export const MAX_FOLLOWUP_SUMMARY = 160;
/** 사용자 영향 한 줄 — 사용자가 무엇을 다르게 겪는지. */
export const MAX_FOLLOWUP_IMPACT = 160;
export const MAX_FOLLOWUP_BRIEF = 4000;
export const MAX_FOLLOWUP_EVIDENCE = 5;
export const MAX_FOLLOWUP_EVIDENCE_TEXT = 300;
export const MAX_FOLLOWUP_NOTE = 200;
/** 인계 회고 — 잘한 점·아쉬운 점 각각 이만큼의 쌍, 쌍의 칸마다 이 길이까지. */
export const MAX_RETRO_PAIRS = 3;
export const MAX_RETRO_TEXT = 100;
/** 폐기 흔적(제목·요약만) — 지휘관이 같은 후보를 다시 올리지 않게 남긴다. 넘치면 오래된 흔적부터 정리한다. */
export const MAX_FOLLOWUP_DISCARDED = 20;
/** 보존하는 완료 배치 — 넘치면 가장 오래된 종결 배치를 누계로 접는다. 진행 중 배치는 접지 않는다. */
export const MAX_FOLLOWUP_BATCHES = 50;
/**
 * 결정 요청 — 지휘관이 사람에게 묻는 질문 묶음. 요청당 질문 수, 질문당 선택지 수(0 또는 2 이상), 문구 길이는 저장 제한이다.
 * 사람의 답은 받는 상한만 두고 자르지 않는다(지휘관에게도 원문 그대로 간다).
 */

/** 행위 귀속 — 권한은 이 값이 아니라 호스트 호출자와 도메인 경계가 정한다. */
export type ObjectiveActor = "human" | "commander"
  /** `why` — 사령관이 그 보드 쓰기에 단 한 줄 근거(사람이 사령관 기록 곁에서 읽는다). 옛 기록과 사람의 행위에는 없다. */
  | { readonly kind: "commodore"; readonly commodoreId: string; readonly why?: string }
  | { readonly kind: "objectiveRecord"; readonly objectiveId: string; readonly title: string | null };
export type ObjectiveReviewer = Exclude<ObjectiveActor, "commander">;
export const MAX_OBJECTIVE_ACTIONS = 200;
export type ObjectiveActionKind = "edit" | "criteria-approved" | "criteria-rejected" | "hand-off" | "complete" | "reopen" | "followup-selected" | "followup-discarded" | "extend" | "steer" | "mission-reopened" | "plan" | "commence" | "decision";
/** 사라지는 제안·완료 표시도 행위 기록에는 남는다. 오래된 본문은 접고 누계는 보존한다. */
export interface ObjectiveAction {
  readonly id: string;
  readonly at: number;
  readonly by: ObjectiveActor;
  readonly kind: ObjectiveActionKind;
  readonly kinds?: readonly ObjectiveEditKind[];
  readonly targetId?: string;
  readonly proposal?: ObjectiveCriterionProposal;
  readonly handoff?: StoredHandoff;
}
export interface ObjectiveMemberHistoryEntry {
  readonly id: string;
  readonly at: number;
  readonly kind: "joined" | "left";
  readonly memberId: string;
  readonly name: string;
  readonly number: number;
}

export interface ObjectiveEdits {
  readonly at: number;
  readonly kinds: readonly ObjectiveEditKind[];
  /** 옛 기록의 생략은 human이다. 여러 주체의 편집을 하나의 주체로 덮지 않는다. */
  readonly actors?: readonly ObjectiveActor[];
}
export interface ObjectiveCompletion { readonly at: number; readonly by?: ObjectiveActor }

export type MemberLaunch = { readonly mode: "model"; readonly model: string; readonly effort?: string };

/** 모델·강도 한 쌍 — 강도가 없으면 그 모델의 기본이다. */
export interface MemberPreset {
  readonly model?: string;
  readonly effort?: string;
}

/**
 * 개시한 구성원의 「이번 턴 뒤」 예약 — 일하는 동안 고른 모델이다. 세션 좌표(payload)는 고치지 않았다(미리 고치면 패널이 옛 프로세스를
 * 새 모델로 말한다). from 은 예약할 때의 실행값, was 는 예약 전의 선택(없으면 선택 없음)이라 취소하면 그리로 돌아간다. failed 는 이 모델로
 * 바꾸지 못했다는 표시다(세션 좌표는 실행값 그대로다).
 */
export interface MemberNext {
  readonly model: string;
  readonly effort?: string;
  readonly from: MemberPreset;
  readonly was?: MemberLaunch;
  readonly failed?: string;
  /** 실패의 원 예외 — 자식이 좌표 변경을 거절하며 던진 것 그대로다. 자르거나 요약하지 않는다. 원 예외가 없는 실패에는 없다. */
  readonly cause?: ConsoleCoordinatesFailureCause;
  /**
   * 누가 그 턴 뒤를 기다리는가. host 는 떠 있는 채팅 — 호스트가 메모리에 들고 그 턴이 닫히는 경계에서 자식에 적용하며, 세션 좌표도 그때
   * 호스트가 고친다. 정산은 호스트 좌표를 다시 읽어서 한다: 예약이 남았으면 아직, 비었고 실행값이 이 값이면 적용됨, 비었는데 실행값이
   * 다르면 적용되지 않음(버림·실패·사람의 취소). plugin 은 떠 있는 터미널 — 플러그인의 감시자가 유휴를 보면 재웠다 이 좌표로 깨운다.
   * 없으면 「다음 재개」 시절의 옛 기록이다(세션 좌표를 이미 바꿔 두었다) — 기동 때 적용으로 거둔다.
   */
  readonly held?: "host" | "plugin";
}

/** 턴 뒤 예약이 적용되지 않은 채 사라졌다 — 실패 표시의 사유 코드다. */
export const COORDINATES_NOT_APPLIED = "coordinates_not_applied";

/** 정산에 쓰는 호스트 좌표 — 떠 있는 채팅의 실행값과 경계를 기다리는 예약. 떠 있는 채팅이 아니면 null 이다. */
export interface HostCoordinates {
  readonly model: string;
  readonly effort: string | null;
  readonly pending: { readonly model: string; readonly effort: string | null } | null;
  /** 자식이 마지막으로 거절한 좌표와 원 예외. */
  readonly refused?: { readonly model: string; readonly effort: string | null; readonly cause: ConsoleCoordinatesFailureCause };
}

export function projectRoleCoordinates(value: HostCoordinates & { readonly runtime?: RuntimeId }): HostCoordinates {
  const { runtime, ...coordinates } = value;
  return {
    ...coordinates,
    model: roleModelId(value.model, runtime),
    pending: value.pending ? { ...value.pending, model: roleModelId(value.pending.model, runtime) } : null,
    ...(value.refused ? { refused: { ...value.refused, model: roleModelId(value.refused.model, runtime) } } : {}),
  };
}
const samePair = (a: MemberPreset, b: MemberPreset) => roleModelId(a.model ?? "") === roleModelId(b.model ?? "") && (a.effort ?? "") === (b.effort ?? "");

/**
 * 호스트가 든 예약의 지금 결말 — 떠 있는 채팅의 호스트 좌표로 가른다. 호스트 좌표가 없으면(그새 잠들었거나 터미널로 바뀜) 메모리의
 * 예약이 사라진 것이라 이 함수로 가르지 않는다 — 감시자가 지금 상태에 맞게 다시 건다.
 */
export function heldNextOutcome(next: Pick<MemberNext, "model" | "effort">, host: HostCoordinates): "pending" | "applied" | "not_applied" {
  const target = { model: next.model, ...(next.effort ? { effort: next.effort } : {}) };
  if (host.pending && samePair({ model: host.pending.model, ...(host.pending.effort ? { effort: host.pending.effort } : {}) }, target)) return "pending";
  return samePair({ model: host.model, ...(host.effort ? { effort: host.effort } : {}) }, target) ? "applied" : "not_applied";
}

/**
 * 적용되지 않은 호스트 예약의 사유 — 자식이 바로 이 좌표를 거절했으면 그 원 예외와 함께 coordinates_apply_failed, 다른 까닭(버림·문맥 초과·
 * 사람의 취소)으로 사라졌으면 coordinates_not_applied. 행과 감시자가 같은 판정을 쓴다.
 */
export function notAppliedFailure(next: Pick<MemberNext, "model" | "effort">, host: HostCoordinates): { readonly failed: string; readonly cause?: ConsoleCoordinatesFailureCause } {
  const refused = host.refused;
  if (refused && heldNextOutcome(next, { model: refused.model, effort: refused.effort, pending: null }) === "applied") return { failed: "coordinates_apply_failed", cause: refused.cause };
  return { failed: COORDINATES_NOT_APPLIED };
}

export interface StoredMember {
  readonly id: string;
  readonly role: string;
  readonly brief?: string;
  readonly launch?: MemberLaunch;
  /** 기동 선택의 편집 권한 — launch 없이 새로 추가하면 commander, 명시한 사람 선택은 human. 출처 없는 옛 저장분은 human으로 보호한다. */
  readonly launchBy?: "human" | "commander";
  /** 옛 저장값의 참고 모델 — launch로 승격하지 않고 기존 라우팅 판단에만 싣는다. 새 편성은 launch를 쓴다. */
  readonly proposal?: MemberProposal;
  readonly by: ObjectiveActor;
  readonly next?: MemberNext;
  /** 공개 관측의 직전 실패와 연속 횟수 — 재시작 뒤에도 명단·inbox 에 남는다. 정상 턴이 거두고, 재발주는 inbox 만 해소한다. */
  readonly failure?: ObjectiveMemberFailure;
  /** 실패 없이 닫힌 무보고 턴 — 다음 보고나 재발주가 거둔다. */
  readonly unreported?: ObjectiveMemberUnreported;
  /** 마지막으로 정산한 턴의 좌표 — 재시작 뒤 같은 턴을 다시 알리지 않는다. 화면에 싣지 않는다. */
  readonly settledTurn?: SettledTurn;
  /** 구성원이 마지막으로 메시지를 전달한 턴을 본 시각(ms) — 배정 뒤 보고 빚을 가른다. 화면에 싣지 않는다. */
  readonly deliveredAt?: number;
  /** 지휘관의 세션 간 메시지가 이 구성원에게 마지막으로 닿은 시각(ms). 본문은 남기지 않는다. 화면에는 임무 행의 발주 흔적으로만 선다. */
  readonly dispatchedAt?: number;
  /** 그 발주 뒤 구성원이 일을 집어 든(턴을 연) 것을 처음 본 시각(ms). */
  readonly receivedAt?: number;
  /** 무보고 통지를 이미 보낸 보고 기대(배정·발주 시각) — 같은 기대에는 한 번만 알린다. 화면에 싣지 않는다. */
  readonly unreportedNoticeFor?: number;
}

/** 정산한 턴의 좌표 — 프로세스 세대와 그 세대 안의 턴 revision. */
export interface SettledTurn {
  readonly generation?: string;
  readonly revision: number;
}

export interface ObjectiveMember extends Omit<StoredMember, "launch" | "launchBy" | "next" | "settledTurn" | "deliveredAt" | "dispatchedAt" | "receivedAt" | "unreportedNoticeFor"> {
  /** 고른 모델·강도. null 은 라우팅 — 소집이 Gateway에 묻고, 고른 값은 launch에 남기지 않는다. */
  readonly launch: MemberLaunch | null;
  /** 저장된 허용. 키 없음은 false. */
  readonly sessionName: string | null;
  /** 지금 프로세스의 실행값 — 세션 좌표다. */
  readonly model?: string;
  readonly effort?: string;
  /**
   * 떠 있는 동안 고른 모델을 곧바로(유휴) 또는 이번 턴 뒤(작업 중) 바꾼다 — 채팅은 호스트가, 터미널은 재웠다 깨워서. 호스트가 그 능력을
   * 내놓지 않으면 false. 휴면 여부는 화면이 구성원의 지금 활동으로 가른다.
   */
  readonly switchesLive: boolean;
  /** 이번 턴 뒤에 바뀔 값 — 실패했으면 failed 에 사유 코드이고 실행값은 그대로다. */
  readonly next: { readonly model: string; readonly effort?: string; readonly failed: string | null; readonly cause?: ConsoleCoordinatesFailureCause } | null;
  /** 공개 세션 관측의 실패 결말. */
  readonly outcome?: "failed";
  readonly failure?: ObjectiveMemberFailure;
  /** 실패 없이 닫힌 턴이 아무 보고도 남기지 못했다. */
  readonly unreported?: ObjectiveMemberUnreported;
  /** 떠 있는 세션이 init 에서 광고한 도구에 역할 서버의 보고 도구(message)가 없다 — 표시만 하고 발주·기동은 막지 않는다. 목록을 모르면 없다. */
  readonly noReportTool?: true;
}

/** 지휘관·구성원 메시지 본문 상한. 사령관 연락과 같은 크기이고, 목표 저장이 그 상한을 소유한다. */
export const MAX_OBJECTIVE_MESSAGE_TEXT = 16_000;
/** 자문 질문·답 본문 상한. 개수 제한이나 주제 분류는 두지 않는다. */
export const MAX_CONSULTATION_TEXT = 4_000;

export type ObjectiveMessageDelivery = "steered" | "next_turn" | "woke" | "held";

export type ObjectiveMessageParty = { readonly kind: "commander" } | { readonly kind: "member"; readonly memberId: string };

/** Console이 소유하는 지휘관·구성원 메시지. 채팅 표시·발주·보고 시각의 원천이다. 세션 이름은 주소가 아니다. */
export interface ObjectiveMessage {
  readonly messageId: string;
  readonly at: number;
  readonly from: ObjectiveMessageParty;
  readonly to: ObjectiveMessageParty;
  readonly text: string;
  readonly replyTo?: string;
  readonly attachments?: readonly { readonly id: string }[];
  readonly delivery: ObjectiveMessageDelivery;
}

/**
 * 메모에 붙인 이미지 — 파일은 그 목표의 디렉터리 안 `attachments/<attachmentId>.<확장자>` 에 있다. 브라우저에 가는 항목에는
 * 경로를 싣지 않는다(파일은 id 로 받아 온다). 절대 경로는 지휘관의 도구 응답에만 실린다.
 */
export interface ObjectiveAttachment {
  readonly id: string;
  /** 「이미지 n」의 n — 붙인 순서로 늘고, 지워도 다른 번호가 밀리지 않는다(메모가 번호로 가리킨다). */
  readonly n: number;
  readonly name: string;
  readonly type: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  readonly bytes: number;
  readonly width?: number;
  readonly height?: number;
  readonly at: number;
}

/** 지휘관에게 알릴 만한 사람의 편집 — 일정·모델 같은 지휘관의 일과 무관한 값은 넣지 않는다. */
export type ObjectiveEditKind = "title" | "note" | "missions" | "lineup" | "members" | "member" | "criteria" | "decision";

// ═══ 저장 모양 (목표마다 objective.json) ═════════════════════════════════════

/** 선행 하나 — 선행 임무 id 와, 있으면 그 선행을 둔 이유 한 줄. 사람이 이은 간선은 "human". */
export interface StoredEdge {
  readonly id: string;
  readonly why?: string;
}

/** 임무 기록 — 지휘관이 이 임무를 완료로 표시할 때마다 한 건. 남기는 것은 늘 그 목표의 지휘관이고, 종류(처음·다시)는 위치로 안다. */
export interface StoredRecord {
  readonly id: string;
  readonly at: number;
  /** 1–3줄. 첫 줄이 결론. */
  readonly lines: readonly string[];
}

export interface StoredMission {
  readonly id: string;
  /** 보드에 서는 짧은 이름. 없으면 text 앞부분이 이름을 대신한다(missionTitle). */
  readonly title?: string;
  /** 임무의 상세 — 무엇을 할지. */
  readonly text: string;
  readonly done?: true;
  readonly prerequisites: readonly StoredEdge[];
  /** 담당 구성원 id — 없으면 지휘관 직접. */
  readonly member?: string;
  /** 사람이 담당을 직접 정했다(지휘관 직접 지정도 포함) — 도구가 덮지 않는다. */
  readonly memberBy?: ObjectiveActor;
  /** 담당이 정해진 시각. 무보고 간격은 이 시각과 마지막 보드 변경 중 늦은 쪽부터 센다. */
  readonly assignmentTs?: number;
  /** 이 침묵 시작 시각으로 지휘관에게 이미 알렸으면 그 시각. 보드에는 보이지 않는다. */
  readonly quietWokenFor?: number;
  /**
   * 미분류 — 사람이 더했고 아직 아무도 선행을 정하지 않은 임무. 준비되지 않으며, 지휘관이 선행을 정하거나
   * 사람이 편성에서 간선·「순서대로」·「병렬」로 직접 정하면 풀린다.
   */
  readonly unplaced?: true;
  /** 사람이 더한 임무 — 배치 뒤에도 구상이 교체하지 않는다. */
  readonly by?: ObjectiveActor;
  readonly records?: readonly StoredRecord[];
  /** 사람이 읽은 기록 수 — 이보다 많으면 안 읽은 기록이 있다. */
  readonly seen?: number;
}

/** 승인된 달성 기준. `met` 은 지휘관이 스스로 따져 충족이라고 판단한 근거 한 줄이다. */
export interface StoredCriterion {
  readonly id: string;
  readonly text: string;
  readonly by: ObjectiveActor;
  readonly met?: string;
}

export interface ObjectiveCriterionProposal {
  readonly id: string;
  readonly kind: "add" | "revise" | "retire" | "recheck";
  readonly target?: string;
  readonly text?: string;
  readonly reason?: string;
  readonly annotation?: string;
  readonly annotationBy?: ObjectiveActor;
}

/**
 * 후속 근거 — 발견 위치. 경로는 Theater 루트 기준 상대 경로만 받는다(절대·`~`·`..` 거절). `command` 의 text 는 지휘관이
 * 쓴 재현 명령 원문이라 브리핑과 같은 본문 경계를 따른다.
 */
export type FollowupEvidence =
  | { readonly kind: "file"; readonly path: string; readonly line?: number; readonly note?: string }
  | { readonly kind: "command"; readonly text: string; readonly note?: string }
  | { readonly kind: "artifact"; readonly path: string; readonly note?: string };

/**
 * 후속 후보 본문 — 새 목표의 제목·브리핑이 되고, 요약·사용자 영향·근거는 고르는 사람과 새 지휘관이 읽는다.
 * 기준은 새 목표의 지휘관이 계획 단계에서 제안한다. fromMission 은 발견한 이 목표의 임무 id 다(그 뒤 임무가 지워지면 가리킬 곳이 없을 수 있다).
 */
export interface FollowupBody {
  readonly title: string;
  readonly summary: string;
  readonly userImpact: string;
  readonly fromMission: string;
  readonly brief: string;
  readonly evidence: readonly FollowupEvidence[];
}

/**
 * 저장된 후보. open 은 지휘관이 고치거나 거둘 수 있고, selected 는 배치에 동결돼 잠기며, discarded 는 사람이 버린 흔적이다
 * (제목·요약만 남는다). 생성이 끝나면(created·deleted) 후보는 목록에서 빠지고 배치 기록에만 남는다.
 */
export interface StoredFollowup extends FollowupBody {
  readonly id: string;
  readonly rev: number;
  readonly state: "open" | "selected" | "discarded";
  readonly at: number;
  readonly updatedAt: number;
  readonly batchId?: string;
  /** 사람이 버린 시각 — 버리는 것은 늘 사람이다. */
  readonly discardedAt?: number;
  readonly discardedBy?: ObjectiveActor;
}

/**
 * 배치 항목의 생성 상태. confirming 은 결과를 확정하지 못한 상태(호스트 조회 불가·저장 실패 등)로, 실패와 다르다 — 같은 키의
 * 재조회만 허용한다. failed 는 호스트가 이 키로 만든 Objective 이 없음을 확정한 실패라 같은 키로 다시 만들 수 있다.
 */
export type FollowupItemState = "creating" | "confirming" | "created" | "failed" | "deleted" | "abandoned";

/** 배치 항목 — 고른 순간의 동결본과 그 생성 결과. 재시도는 같은 스냅샷·같은 키만 쓴다. */
export interface StoredFollowupItem {
  readonly candidateId: string;
  readonly rev: number;
  readonly snapshot: FollowupBody;
  readonly state: FollowupItemState;
  readonly objectiveId?: string;
  readonly error?: string;
  readonly attempts: number;
  readonly settledAt?: number;
}

/** 완료 한 번에 고른 후보 묶음 — 원본 목표에 남는 영속 생성 기록. id 는 화면이 만든 멱등 키다. */
export interface StoredFollowupBatch {
  readonly by?: ObjectiveActor;
  readonly id: string;
  readonly at: number;
  /** 고른 순간 동결한 기동 조건 — 원본의 그룹·알림 언어. 재시도도 이 값을 쓴다. */
  readonly launch: { readonly groupId: string | null; readonly language: "en" | "ko" };
  readonly items: readonly StoredFollowupItem[];
}

export interface FollowupHistory {
  readonly batches: number;
  readonly created: number;
  readonly deleted: number;
  readonly abandoned: number;
}

/** 후속으로 태어난 목표의 출처 — 원본 목표와 후보. 근거는 새 지휘관이 읽는다. */
export interface StoredOrigin {
  readonly objectiveId: string;
  readonly candidateId: string;
  readonly batchId: string;
  /** 고른 후보의 사용자 영향 한 줄 — 새 지휘관과 사람이 출처와 함께 읽는다. */
  readonly userImpact: string;
  readonly evidence: readonly FollowupEvidence[];
}

/**
 * 인계 회고 — 지휘관이 구성원들의 회고와 자신의 회고를 종합한 것. 잘한 점은 {point, because}, 아쉬운 점은 {point, ifOnly}
 * 쌍으로 각 1–3쌍이다. because·ifOnly 는 지침·스킬·도구·접근을 향하고, 목표의 맥락 없이 따로 읽힌다.
 */
export interface Retrospective {
  readonly wentWell: readonly { readonly point: string; readonly because: string }[];
  readonly fellShort: readonly { readonly point: string; readonly ifOnly: string }[];
}

/**
 * 인계 기록 — 인계 대기의 목표를 검토 대기로 넘긴 주체와 시각. 지휘관이 넘기면 회고가 함께 있고, 사람이 넘기면 없다.
 * 모든 임무와 기준이 끝난 동안에만 유효하다: 그 조건이 깨지는 변경(임무 추가·재개, 기준 표시 해제 등)은 기록도 거둔다.
 */
export type StoredHandoff =
  | { readonly by: "commander"; readonly at: number; readonly retrospective: Retrospective }
  | { readonly by: ObjectiveReviewer; readonly at: number };

/** 확장 회차 — 시작 때의 보드 가리킴과 직전 회차의 인계·회고는 이후 편집으로 지우지 않는다. */
export interface ObjectiveExtension {
  readonly by?: ObjectiveActor;
  readonly n: number;
  readonly at: number;
  readonly context: string;
  readonly missionIds: readonly string[];
  readonly criterionIds: readonly string[];
  readonly previousHandoff: StoredHandoff | null;
}

/** 처음 생긴 확장 회차 — 시작 스냅샷에 없는 항목이 그 회차에서 더해졌다. */
export const extensionOf = (extensions: readonly ObjectiveExtension[], id: string, kind: "mission" | "criterion"): number | null =>
  extensions.findLast((round) => !(kind === "mission" ? round.missionIds : round.criterionIds).includes(id))?.n ?? null;

export interface DecisionOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

/** 결정 요청의 질문 하나 — 선택지가 없으면 사람이 직접 쓴다(선택지가 있어도 직접 쓸 수 있다). 임무·구성원은 맥락 가리킴이다. */
export interface DecisionQuestion {
  readonly id: string;
  /** 칩으로 서는 짧은 머리말 — 머리말이 생기기 전에 올린 요청에는 없다. */
  readonly header?: string;
  readonly text: string;
  readonly options: readonly DecisionOption[];
  readonly multiSelect: boolean;
  readonly missionId?: string;
  readonly memberId?: string;
}

/** 목표의 현재 결정 요청 — 목표마다 하나. 새 요청은 전체를 대체하고, 답·철회·사람의 보드 편집이 정리한다. */
export interface DecisionRequest {
  readonly id: string;
  readonly questions: readonly DecisionQuestion[];
  readonly createdAt: number;
}

export interface DecisionAnswer {
  readonly questionId: string;
  readonly selectedOptionIds: readonly string[];
  readonly text: string;
}

/**
 * 결정 — 보드에 남은 답 하나. 옛 기록은 사람이 결정 요청에 보낸 답이고, 요청이 없어도 사령관이 기록·갱신한다.
 * 질문과 선택지는 남긴 순간의 사본이라 요청이 사라져도 읽힌다. `declined` — 사람이 그 요청 전체를 「결정 안 함」으로 닫은 옛 표시.
 */
export interface Decision {
  readonly by?: ObjectiveActor;
  readonly id: string;
  /** 옛 결정 요청에 묶인 기록. 요청 없이 남긴 결정에는 없다. */
  readonly requestId?: string;
  /** 옛 결정 요청의 질문. 요청 없이 남긴 결정에는 없다. */
  readonly questionId?: string;
  /** 이 결정을 남기거나 고친 자문. 자문과 무관하면 없다. */
  readonly consultId?: string;
  /** 사령관이 기존 결정을 고친 시각. 처음 남긴 시각은 `at` 이다. */
  readonly updatedAt?: number;
  readonly question: { readonly header?: string; readonly text: string; readonly options: readonly DecisionOption[]; readonly multiSelect: boolean };
  readonly answer: { readonly selectedOptionIds: readonly string[]; readonly text: string };
  readonly declined?: true;
  readonly at: number;
  readonly missionId?: string;
  readonly memberId?: string;
}


/**
 * 자문 하나 — 결정 요청과 따로 둔다. 질문 본문이 출처 원문이고, 작성자·시각은 호스트가 적는다.
 * 답 상태(없음·의견·추가 의견 없음)와 전달 상태(대기·전달됨)는 다른 축이다. 같은 자문에 답을 다시 쓰지 않는다.
 */
export interface StoredConsultation {
  readonly id: string;
  readonly question: string;
  readonly at: number;
  readonly by: "commander";
  readonly missionId?: string;
  readonly reply?: StoredConsultationReply;
  /**
   * 알림 시도. pending은 아직 시도 전(재개 가능), sending은 전송 직전 claim, submitted는 send가 접수된 것
   * (모델이 읽거나 채택했다는 뜻이 아니다), uncertain은 결과가 불명해 자동 재전송하지 않는다.
   */
  readonly delivery?: { readonly state: "pending" | "sending" | "submitted" | "uncertain"; readonly at?: number };
}
/** 화면·보드가 읽는 자문. */
export type ConsultationDeliveryState = "pending" | "sending" | "submitted" | "uncertain";
export interface ObjectiveConsultation {
  readonly id: string;
  readonly question: string;
  readonly at: number;
  readonly by: "commander";
  readonly missionId?: string;
  readonly reply?: StoredConsultationReply;
  readonly delivery?: ConsultationDeliveryState;
}
export type StoredConsultationReply =
  | { readonly kind: "advice"; readonly text: string; readonly at: number; readonly by: Extract<ObjectiveActor, { kind: "commodore" }> }
  | { readonly kind: "no-additional-advice"; readonly at: number; readonly by: Extract<ObjectiveActor, { kind: "commodore" }> };

/** 지휘관에게 보내는 중인 답 — 전달이 끝나야 결정이 된다. 기동이 끊겨 남으면 전달 결과를 모르는 상태다. `declined` 는 「결정 안 함」 닫기다. */
export interface DecisionDelivery {
  readonly by?: ObjectiveActor;
  readonly requestId: string;
  readonly answers: readonly DecisionAnswer[];
  readonly declined?: true;
  readonly at: number;
}

/**
 * 사람에게 넘긴 항목 — 사령관이 운영하는 목표에 올라온 대기 항목을 사령관이 사유와 함께 사람 몫으로 넘긴 것. 대상마다 하나다.
 * 넘긴 동안 그 항목은 사람이 답할 차례이고 사령관의 답·완료는 거절된다. 결정 요청은 넘긴 그 요청(`requestId`)에만 걸린다.
 * 항목이 사람의 처리 없이 사라지면(철회·대체·보드 편집) 넘김도 함께 사라지고, 사람이 처리하거나 돌려주면 `settled` 로 남아
 * 사령관을 한 번 깨운다. 같은 대상의 새 넘김이 끝난 넘김을 갈아 끼운다.
 */
export const PERSON_HOLD_TARGETS = ["criteria", "review", "followup"] as const;
export type PersonHoldTarget = (typeof PERSON_HOLD_TARGETS)[number];
export const MAX_PERSON_HOLD_REASON = 300;
export interface StoredPersonHold {
  readonly target: PersonHoldTarget;
  readonly requestId?: string;
  readonly reason: string;
  readonly at: number;
  readonly by: Extract<ObjectiveActor, { kind: "commodore" }>;
  /** 끝난 넘김 — 사람 쪽이 그 항목을 처리했거나(answered) 사령관에게 돌려줬다(returned). */
  readonly settled?: { readonly at: number; readonly by: ObjectiveReviewer; readonly outcome: "answered" | "returned" };
}

/** 세션에 고정한 모델 속도 — 그 모델 id에만 묶인다. `standard`도 명시값이다. */
export interface ObjectiveModelSpeed { readonly model: string; readonly speed: "standard" | "fast" | "ultrafast" }

/** 저장된 값의 모델 속도. 모양이 다르면 명시가 없는 것이다. 옛 `fast` 불리언은 Fast·일반으로 읽는다. */
export function readObjectiveModelSpeed(value: unknown): ObjectiveModelSpeed | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { model, speed, fast } = value as Record<string, unknown>;
  if (typeof model !== "string" || model.length === 0) return undefined;
  if (speed === "standard" || speed === "fast" || speed === "ultrafast") return { model, speed };
  if (typeof fast === "boolean") return { model, speed: fast ? "fast" : "standard" };
  return undefined;
}

export interface PendingCommander {
  /** 생성 시 고정하는 자동 메모리 정책. 옛 레코드의 생략은 기존 설정을 보존한다. */
  readonly disableAutoMemory?: boolean;
  /** 사람이 사령관 설정에서 그 지휘관 모델에 고른 속도. 그 모델 요청에만 AI Gateway 설정보다 앞선다. */
  readonly modelSpeed?: ObjectiveModelSpeed;
  readonly commodoreId: string;
  readonly cwd: string;
  readonly theaterId: string;
  readonly theaterIdExplicit?: true;
  readonly title: string;
  readonly groupId: string | null;
  readonly createdAt: number;
  readonly sessionName: string;
  readonly model?: string;
  readonly effort?: string;
}

export interface StoredObjective {
  /** 아직 지휘관 Objective 이 없다 — 첫 기동 때 제거한다. */
  readonly pending?: true;
  readonly title?: string;
  readonly commodoreId?: string;
  readonly cwd?: string;
  readonly theaterId?: string;
  /** 문서 최상위에만 둔다. 옛 버전은 이 키를 모르고 보존한다. cwd 해시가 아니다. */
  readonly placementTheaterId?: string;
  /** 메모리 전용. 문서·API·레코드로 나가지 않는다. */
  readonly theaterIdExplicit?: true;
  readonly groupId?: string | null;
  readonly ts?: { readonly createdAt: number; readonly updatedAt: number };
  readonly session?: Readonly<Record<string, unknown>>;
  /** 목표 id — 지휘관이 태어나면 그 Objective id 이기도 하다. */
  readonly id: string;
  /**
   * 보드 자리 — 유한 실수 하나. 보드는 이 값의 오름차순이고 동률은 만든 시각으로 가른다. 옮기면 이웃 사이의 중간값을
   * 받으므로 그 목표의 파일 한 건만 바뀐다(중간값이 더 나오지 않을 때만 전체를 정수로 다시 번호 붙인다).
   */
  readonly rank: number;
  readonly note: string;
  /** 구상에 함께 주는 맥락 — 지휘관이 임무를 짤 때 읽는 사람의 프롬프트. */
  readonly planRequest?: string;
  readonly planRequestBy?: ObjectiveActor;
  /** 구상 중 — 지휘관이 임무·메모만 짜는 국면. 시작·중지·완료가 끝낸다. */
  readonly planning?: true;
  /** 사람의 명시적인 구상 요청에서만 켜고, 스티어링·개시·중지·완료에서 끈다. */
  readonly criteriaOpen?: true;
  readonly attachments?: readonly ObjectiveAttachment[];
  /** 지휘관이 붙인 결과물 — 브리핑 입력·임무 기록·완료 조건과 별개다. */
  readonly results?: readonly ObjectiveResult[];
  /** 서버 전용 bytes manifest. 브라우저에는 results의 공개 metadata만 보낸다. */
  readonly evidence?: readonly StoredEvidence[];
  readonly dueDate?: string;
  readonly today?: true;
  /** 에이전트가 도구로 더한 목표 — 기존 Objective ID 또는 Theater의 사령관. 사람이 만든 목표에는 없다. */
  readonly addedBy?: string | Extract<ObjectiveActor, { kind: "commodore" }>;
  /** 없으면 출처 미상인 기존 목표다. 읽으면서 추정하거나 채우지 않는다. */
  readonly requestSource?: ObjectiveRequestSource;
  /** 마지막으로 개시한 손 — 행위 기록이 접혀도 남는다. 개시 출처를 기록하기 전의 옛 레코드에는 없다(누가 개시했는지 모른다). */
  readonly commencedBy?: ObjectiveActor;
  /**
   * 지휘관이 마지막으로 읽은 뒤 사람이 바꾼 것 — 「시작」·「스티어링」이 지휘관에게 한 줄로 알리고 다시 읽게 한다.
   * 지휘관이 이 항목을 읽거나 알림이 나가면 지워진다.
   */
  readonly edited?: ObjectiveEdits;
  readonly actions?: readonly ObjectiveAction[];
  /** 지휘관·구성원 메시지 로그. 본문이 원천이고 세션 관측으로 다시 추정하지 않는다. */
  readonly messages?: readonly ObjectiveMessage[];
  /** 이 세션들에게는 SendMessage가 없어졌다는 안내를 이미 한 번 실었다. */
  readonly channelTold?: readonly string[];
  /** 새 명부 변경부터 기록한다. 옛 명부의 합류 시각은 추측하지 않는다. */
  readonly memberHistory?: readonly ObjectiveMemberHistoryEntry[];
  readonly actionCounts?: Readonly<Partial<Record<ObjectiveActionKind, number>>>;
  /** 마지막 도메인 변경. 조회·관측 갱신은 시각을 미루지 않는다. */
  readonly boardUpdatedAt?: number;
  /** 마지막 stop 시각 — 그 뒤로는 보고를 기대하지 않는다. 지시를 다시 보내는 행위가 거둔다(signals.ts expectsReport). 보드 변경 시각을 미루지 않는다. */
  readonly stoppedAt?: number;
  /** 목표 완료 — 옛 레코드에서 by 생략은 사람의 완료다. */
  readonly done?: ObjectiveCompletion;
  /**
   * Core 요청 접수 전 중단을 복구하는 내부 의도. UI 상태나 구성원별 세대가 아니다. 새로 쓰는 의도는 "ensure-active"뿐이다 —
   * "archive"는 완료가 보관하던 옛 버전의 잔여로, 디스크 호환을 위해 받되 적용하지 않고 승인만 한다.
   */
  readonly lifecycleIntent?: { readonly requestId: string; readonly action: "archive" | "ensure-active"; readonly extensionContext?: string; readonly by?: ObjectiveActor };
  readonly extensions?: readonly ObjectiveExtension[];
  /** 확장 회차의 옛 기준 보존 정책 — 인계·완료로 끝나며, 일반 재구상은 다시 켜지 않는다. */
  readonly extensionActive?: true;
  /** 인계 기록 — 있으면 인계 대기를 지나 검토 대기다. */
  readonly handoff?: StoredHandoff;
  readonly criteria?: readonly StoredCriterion[];
  readonly criteriaProposals?: readonly ObjectiveCriterionProposal[];
  readonly members?: readonly StoredMember[];
  readonly followups?: readonly StoredFollowup[];
  readonly followupBatches?: readonly StoredFollowupBatch[];
  readonly followupHistory?: FollowupHistory;
  readonly origin?: StoredOrigin;
  readonly decisionRequest?: DecisionRequest;
  /** 결정 요청이 쓰이거나 정리되거나, 사람이 그 전제를 바꿀 때마다 오른다 — 지휘관의 늦은 요청이 새 보드를 덮지 않게 한다. */
  readonly decisionRequestRevision?: number;
  /** 자문 기록. 없는 옛 목표는 빈 기록이다. 결정 요청 정리로 지우지 않는다. */
  readonly consultations?: readonly StoredConsultation[];
  readonly decisionDelivery?: DecisionDelivery;
  readonly decisions?: readonly Decision[];
  /** 사람에게 넘긴 항목 — 대상마다 하나. 옛 판은 모르는 필드라 그대로 둔다. */
  readonly personHolds?: readonly StoredPersonHold[];
  /**
   * 레코드 판 표지 — 새 레코드는 늘 true 로 쓴다. 이 필드가 없는 옛 레코드는 개시 여부를 기동 흔적으로 읽는다.
   * 옛 판이 false 로 남긴 레코드도 목표로 읽고, 다음 편집 때 true 로 고쳐 쓴다. 에이전트 Objective 은 모두 목표다.
   */
  readonly enlisted?: boolean;
  /** 개시했다 — 구상만 한 목표는 아직 시작 전이다. */
  readonly commenced?: true;
  /** 옛 판의 「개시 전 라우팅 결과 확인」 끔 — 확인은 이제 늘 거친다. 읽지 않고 다음 저장 때 지운다. */
  readonly routingConfirm?: false;
  /** 옛 정리 레코드의 이관 대기 표시. 보관 확정 뒤 archivedRemoval로 옮기며 기간으로 지우지 않는다. */
  readonly removed?: StoredRemoval;
  /** 옛 정리 표시의 이관 기록 — 보관 위치와는 별개이며 만료로 지우지 않는다. */
  readonly archivedRemoval?: StoredRemoval;
  /** 이 목표로 합쳐 온 목표의 출처와 원본 기록. 새 병합 원본은 독립 복원하지 않는다. */
  readonly merged?: readonly StoredMerge[];
  readonly missions: readonly StoredMission[];
}

export interface StoredRemoval {
  readonly at: number;
  /** 지운 에이전트 Objective — 없으면 사람이 보드에서 지웠다. */
  readonly by?: string;
  /** 지운 때의 그 Objective 제목 — Objective 이 사라져도 보드가 누가 지웠는지 말한다. */
  readonly byTitle?: string;
  /** 에이전트가 댄 이유 한 줄. */
  readonly reason?: string;
  readonly mergedInto?: string;
}

/** 옛 정리 DTO의 호환 시각에만 쓰는 값 — 자동 삭제는 하지 않는다. */
export const REMOVED_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
/** 사령관이 정리한 기록의 행위자 id 머리 — `commodore:<commodoreId>`. 보기에서 commodore: true 로 풀린다. */
export const COMMODORE_TIDY_PREFIX = "commodore:";
export const MAX_REMOVAL_REASON = 300;
/** 사령관 보드 쓰기의 한 줄 근거 상한 — 곁 칸에서 두 줄 안에 읽히는 길이. */
export const MAX_COMMODORE_WHY = 100;

export interface StoredMerge {
  readonly sourceId: string;
  readonly title: string;
  readonly at: number;
  readonly by: string;
  readonly byTitle?: string;
  /** 받은 목표의 브리핑 끝에 덧붙인 구간 그대로 — 되돌릴 때 이 구간을 찾아 걷어 낸다. */
  readonly noteBlock: string;
  /** 새 병합은 원본 레코드를 여기 보존하고 독립 목표는 거둔다. 옛 병합에는 없다. */
  readonly source?: StoredObjective;
  /** 옮겨 온 기준의 id — 받은 목표에 이미 같은 문장이 있던 기준은 옮기지 않아 여기 없다. */
  readonly criteriaIds: readonly string[];
}

/**
 * 저장 구조 — Theater 의 목표 폴더는 목표마다 디렉터리 하나다.
 *
 * ```
 * workspaces/<프로젝트>/objectives/<objectiveId>/objective.json
 * workspaces/<프로젝트>/objectives/<objectiveId>/attachments/<attachmentId>.<확장자>
 * ```
 *
 * `objective.json` 은 `StoredObjective` 그대로이고, 디렉터리 이름은 그 안의 `objectiveId` 와 같아야 한다(어긋나거나 깨진
 * 파일은 `objective.json.broken-<ts>` 로 비켜 두고 그 목표만 빈 목표로 본다). 목표 목록은 이 폴더를 한 번 읽어 올린다.
 */
export const OBJECTIVE_FILE = "objective.json";

// ═══ 화면 모양 (서버가 Objective 과 합쳐 만든다) ═══════════════════════════

export interface MissionRecord {
  readonly id: string;
  readonly at: number;
  /** 처음 완료인지, 기록이 이미 있는 임무를 다시 완료한 것인지 — 위치에서 나온다. */
  readonly kind: "done" | "redone";
  readonly lines: readonly string[];
}

export interface ObjectiveMission {
  readonly id: string;
  /** 저장된 이름. 화면은 missionTitle 로 이름 없는 임무까지 읽는다. */
  readonly title?: string;
  readonly text: string;
  readonly done: boolean;
  /** 선행 임무 id. 전부 완료돼야 이 임무가 준비된다. */
  readonly prerequisites: readonly string[];
  /** 선행마다 붙는 이유 한 줄(선행 id → why). */
  readonly why: Readonly<Record<string, string>>;
  readonly member: string | null;
  readonly memberBy?: ObjectiveActor;
  /** 담당이 정해진 시각. 무보고 간격은 이 시각과 마지막 보드 변경 중 늦은 쪽부터 센다. */
  readonly assignmentTs?: number;
  readonly unplaced?: true;
  readonly by?: ObjectiveActor;
  /** 담당 Objective — 위임했을 때만. */
  readonly objectiveId: string | null;
  /** 담당 세션 이름·모델·강도 — 담당 Objective 에서 읽는다. */
  readonly sessionName: string | null;
  readonly model?: string;
  readonly effort?: string;
  readonly records: readonly MissionRecord[];
  readonly seen: number;
  /** 발주·수신 흔적 — 배정 뒤 지휘관의 말이 담당에게 닿았을 때만(signals.ts missionDispatch). 본문은 없다. */
  readonly dispatch?: MissionDispatch;
}

/** 발주가 담당에게 닿은 시각과, 그 뒤 담당이 일을 집어 든 시각(아직이면 null). */
export interface MissionDispatch {
  readonly at: number;
  readonly receivedAt: number | null;
}

export interface ObjectiveCriterion {
  readonly id: string;
  readonly text: string;
  readonly by: ObjectiveActor;
  /** 충족 근거 — 지휘관이 충족으로 표시했을 때만. */
  readonly met?: string;
}

export interface Objective {
  readonly commodoreId: string;
  /** Commander Objective의 보관 위치에서 파생한다. active 휴면과 구별한다. */
  readonly archived?: boolean;
  /** Objective 없는 목표는 보관 대신 영구 삭제된다. */
  readonly hasSession?: boolean;
  /** 지휘관 Objective id. */
  readonly id: string;
  readonly theaterId: string;
  readonly groupId: string | null;
  readonly title: string;
  readonly createdAt: number;
  /** 지휘관 세션 — 이름·모델·강도·한 번이라도 깨었는지는 지휘관 Objective 에서 읽는다. */
  readonly commander: { readonly sessionName: string | null; readonly model?: string; readonly effort?: string; readonly started: boolean; readonly outcome?: "failed" };
  readonly note: string;
  readonly attachments: readonly ObjectiveAttachment[];
  readonly results: readonly ObjectiveResult[];
  readonly planRequest?: string;
  readonly planRequestBy?: ObjectiveActor;
  readonly planning: boolean;
  readonly criteriaOpen: boolean;
  readonly edited?: ObjectiveEdits;
  readonly actions?: readonly ObjectiveAction[];
  /** 새 명부 변경부터 기록한다. 옛 명부의 합류 시각은 추측하지 않는다. */
  readonly memberHistory?: readonly ObjectiveMemberHistoryEntry[];
  readonly actionCounts?: Readonly<Partial<Record<ObjectiveActionKind, number>>>;
  /** 마지막 도메인 변경. 조회·관측 갱신은 시각을 미루지 않는다. */
  readonly boardUpdatedAt?: number;
  /** 마지막 stop 시각 — 지시를 다시 보내면 null 로 돌아간다. 멈춘 사실은 보드에 그대로 보인다. */
  readonly stoppedAt: number | null;
  readonly dueDate: string | null;
  readonly today: boolean;
  readonly addedBy: { readonly objectiveId: string; readonly title: string | null } | Extract<ObjectiveActor, { kind: "commodore" }> | null;
  readonly requestSource: ObjectiveRequestSource | null;
  readonly done: ObjectiveCompletion | null;
  /** 인계 대기 — 끝나지 않은 목표의 모든 임무와 모든 달성 기준이 끝났고 인계 기록이 없다. 계산한 값이다. */
  readonly awaitingHandoff: boolean;
  /** 검토 대기 — 같은 조건에 인계 기록이 있다. 계산한 값이며 인계 대기와 동시에 참이 되지 않는다. 완료는 사람이 누른다. */
  readonly awaitingReview: boolean;
  /** 인계 기록 — 검토 대기와 완료된 목표에 남는다. 사람이 넘겼으면 retrospective 가 null. */
  readonly handoff: ObjectiveHandoff | null;
  readonly extensions: readonly ObjectiveExtension[];
  readonly extensionActive: boolean;
  readonly criteria: readonly ObjectiveCriterion[];
  readonly criteriaProposals: readonly ObjectiveCriterionProposal[];
  readonly members: readonly ObjectiveMember[];
  readonly missions: readonly ObjectiveMission[];
  /** 후속 후보 — open·selected·discarded. discarded 는 제목·요약만. */
  readonly followups: readonly ObjectiveFollowup[];
  /** 완료 때 고른 묶음과 생성 결과(영속). */
  readonly followupBatches: readonly ObjectiveFollowupBatch[];
  readonly followupHistory: FollowupHistory | null;
  /** 이 목표가 후속으로 태어났다면 원본과 후보. 원본이 사라졌으면 title 은 null. */
  readonly origin: { readonly objectiveId: string; readonly title: string | null; readonly candidateId: string; readonly userImpact: string; readonly evidence: readonly ObjectiveFollowupEvidenceView[] } | null;
  /** 자문 — 없으면 빈 목록. 답과 전달 상태를 함께 읽되 승인 절차는 아니다. 내부 noticeId는 없다. */
  readonly consultations: readonly ObjectiveConsultation[];
  readonly decisions: readonly Decision[];
  /**
   * 사람에게 넘긴 항목 — 대상마다 하나. `settled` 가 null 이고 항목이 아직 서 있으면 사람이 답할 차례다(`livePersonHold`).
   * 끝난 넘김(settled)은 같은 대상의 다음 넘김까지 남는다.
   */
  readonly personHolds: readonly ObjectivePersonHold[];
  readonly recorded?: boolean;
  /** 개시했다 — 목록의 「진행 중」 구역. 구상만 했거나 보드에서 막 만든 목표는 「시작 전」이다. */
  readonly commenced: boolean;
  /** 마지막으로 개시한 손. 개시 출처를 기록하기 전에 개시한 목표에는 없다 — 「모름」이지 사람이 아니다. */
  readonly commencedBy?: ObjectiveActor;
  /** 에이전트가 지웠거나 다른 목표로 합쳤다 — 보드의 보통 구역에서 빠지고, 사람이 되돌릴 수 있다. */
  readonly removed: {
    readonly at: number;
    /** 영구 삭제되는 때. */
    readonly expiresAt: number;
    /** 지운 에이전트 — null 이면 사람이 지웠다. */
    readonly by: TidiedBy | null;
    readonly reason: string | null;
    readonly mergedInto: { readonly id: string; readonly title: string | null } | null;
  } | null;
  /** 이 목표로 합쳐 온 목표 — criteriaIds 는 옮겨 온 기준이다. 원본이 영구 삭제됐으면 restorable 이 false. */
  readonly merged: readonly { readonly sourceId: string; readonly title: string; readonly at: number; readonly by: TidiedBy; readonly criteriaIds: readonly string[]; readonly restorable: boolean }[];
}

/** 넘긴 항목의 화면 모양 — 저장 모양에 빈 값을 채운다. */
export interface ObjectivePersonHold {
  readonly target: PersonHoldTarget;
  readonly requestId: string | null;
  readonly reason: string;
  readonly at: number;
  readonly by: Extract<ObjectiveActor, { kind: "commodore" }>;
  readonly settled: StoredPersonHold["settled"] | null;
}

/** 정리한 손 — 에이전트 Objective 또는 사령관(commodore: true). */
export interface TidiedBy { readonly objectiveId: string; readonly title: string | null; readonly commodore?: true }

/** 보드에서 만든 목표의 지휘관 기본 설정 — 목록은 이와 다를 때만 시작 전 목표의 예정 설정을 보인다. */
export const COMMANDER_PRESET = { model: "opus[1m]", effort: "high" } as const;

export interface ObjectiveHandoff {
  readonly by: StoredHandoff["by"];
  readonly at: number;
  readonly retrospective: Retrospective | null;
}

export interface ObjectiveFollowupEvidenceView {
  readonly kind: FollowupEvidence["kind"];
  readonly path: string | null;
  readonly line: number | null;
  readonly text: string | null;
  readonly note: string | null;
}

export interface ObjectiveFollowup {
  readonly id: string;
  readonly rev: number;
  readonly state: StoredFollowup["state"];
  readonly title: string;
  readonly summary: string;
  readonly userImpact: string;
  /** 발견한 임무 id — 그 임무가 지워졌으면 목록에 없을 수 있다. 폐기 흔적에도 남는다. */
  readonly fromMission: string;
  readonly brief: string;
  readonly evidence: readonly ObjectiveFollowupEvidenceView[];
  readonly at: number;
  readonly updatedAt: number;
  readonly batchId: string | null;
  readonly discarded: { readonly at: number; readonly by: ObjectiveActor } | null;
}

export interface ObjectiveFollowupBatch {
  readonly by?: ObjectiveActor;
  readonly id: string;
  readonly at: number;
  readonly items: readonly {
    readonly candidateId: string;
    readonly rev: number;
    readonly snapshot: { readonly title: string; readonly summary: string; readonly userImpact: string; readonly fromMission: string; readonly brief: string; readonly evidence: readonly ObjectiveFollowupEvidenceView[] };
    readonly state: FollowupItemState;
    readonly objectiveId: string | null;
    readonly error: string | null;
    readonly attempts: number;
    readonly settledAt: number | null;
  }[];
}

/** 근거의 화면 모양 — 종류별 필드를 한 모양으로 편다. 경로는 저장 때 이미 Theater 상대로 검사됐다. */
export const evidenceView = (evidence: FollowupEvidence): ObjectiveFollowupEvidenceView => ({
  kind: evidence.kind,
  path: evidence.kind === "command" ? null : evidence.path,
  line: evidence.kind === "file" ? evidence.line ?? null : null,
  text: evidence.kind === "command" ? evidence.text : null,
  note: evidence.note ?? null,
});
/** 끝난 배치 항목 — 더는 바뀌지 않는다(failed·confirming 은 재시도·재조회가 남았다). */
export const followupSettled = (state: FollowupItemState): boolean => state === "created" || state === "deleted" || state === "abandoned";

export const latestRecord = (mission: { readonly records: readonly MissionRecord[] }): MissionRecord | null => mission.records.at(-1) ?? null;
export const unseenRecords = (mission: { readonly records: readonly MissionRecord[]; readonly seen: number }): number => Math.max(0, mission.records.length - mission.seen);

/**
 * 지휘관의 요약을 기록의 줄로 — 빈 줄은 버리고, 1–3줄이며 줄마다 160자 이하여야 한다. 맞지 않으면 null(도구가 거절한다).
 */
export function recordLines(summary: readonly string[]): readonly string[] | null {
  const lines = summary.map((line) => line.trim().replace(/^[·•*-]\s+/, "")).filter(Boolean);
  if (lines.length === 0 || lines.length > MAX_RECORD_LINES) return null;
  return lines.every((line) => line.length <= MAX_RECORD_LINE) ? lines : null;
}

/** 할 일이 끝났다 — 임무가 하나 이상 있고 모두 끝났으며, 기준 제안이 없고 달성 기준이 모두 충족으로 표시됐다. 완료 여부는 보지 않는다. */
export function settled(objective: Pick<StoredObjective, "missions" | "criteria" | "criteriaProposals">): boolean {
  if (objective.missions.length === 0 || objective.criteriaProposals?.length) return false;
  return objective.missions.every((mission) => mission.done) && (objective.criteria ?? []).every((criterion) => !!criterion.met);
}

type ReviewShape = Pick<StoredObjective, "done" | "missions" | "criteria" | "criteriaProposals" | "handoff" | "planning" | "extensionActive">;
/** 인계 대기 — 끝나지 않은 목표의 할 일이 끝났고, 아직 아무도 검토로 넘기지 않았다. */
export const awaitingHandoff = (objective: ReviewShape): boolean => !objective.done && !(objective.planning && objective.extensionActive) && !objective.handoff && settled(objective);
/** 검토 대기 — 끝나지 않은 목표의 할 일이 끝났고 인계 기록이 있다. */
export const awaitingReview = (objective: ReviewShape): boolean => !objective.done && !!objective.handoff && settled(objective);

/**
 * 인계 기록의 유효성 — 기록은 할 일이 끝난 동안에만 뜻이 있다. 끝나지 않은 목표에서 그 조건이 깨졌으면 기록을 거둔다
 * (완료된 목표는 그대로 둔다). 기준 표시를 지우는 기존 규칙이 곧 인계 기록을 거두는 규칙이 된다.
 */
export function withValidHandoff<T extends ReviewShape>(objective: T): T {
  if (!objective.handoff || objective.done || settled(objective)) return objective;
  const { handoff: _handoff, ...rest } = objective;
  return rest as T;
}

/** 기준의 충족 표시를 모두 거둔다 — 새 작업이 생기면 앞선 판단은 옛 보드에 대한 것이다. */
export function withoutMet<T extends Pick<StoredObjective, "criteria" | "extensions" | "extensionActive">>(objective: T): T {
  // 확장 시작 때 있던 기준은 사람이 승인한 recheck만 충족을 푼다. 이번 회차의 새 기준은 기존 무효화 규칙을 따른다.
  const kept = new Set(objective.extensionActive ? objective.extensions?.at(-1)?.criterionIds ?? [] : []);
  if (!objective.criteria?.some((criterion) => criterion.met && !kept.has(criterion.id))) return objective;
  return { ...objective, criteria: objective.criteria.map((criterion) => kept.has(criterion.id) ? criterion : (({ met: _met, ...rest }) => rest)(criterion)) };
}

// ═══ 편성(의존 그래프) ═══════════════════════════════════════════════════════

/** 그래프 계산이 보는 임무의 최소 모양 — 저장 임무와 화면 임무 모두 이 모양으로 읽힌다. */
export interface GraphMission {
  readonly id: string;
  readonly done?: boolean;
  readonly prerequisites: readonly string[];
  readonly unplaced?: true;
}

export const graphOf = (missions: readonly StoredMission[]): readonly GraphMission[] => missions.map((mission) => ({ id: mission.id, done: !!mission.done, prerequisites: mission.prerequisites.map((edge) => edge.id), ...(mission.unplaced ? { unplaced: true as const } : {}) }));

/** 준비 — 미분류 임무는 자리가 정해질 때까지 준비되지 않는다. 선행 없는 임무가 곧 「병렬」로 읽히는 것을 막는다. */
export function missionReady(missions: readonly GraphMission[], mission: GraphMission): boolean {
  if (mission.unplaced) return false;
  return mission.prerequisites.every((id) => missions.find((candidate) => candidate.id === id)?.done ?? true);
}

/** 지휘관의 모드 — 라벨이 아니라 매번 그래프에서 계산한다. */
export type CommanderMode = "direct" | "coordinate" | "mixed";

export function commanderMode(missions: readonly { readonly done?: boolean; readonly member?: string | null }[]): CommanderMode {
  const open = missions.filter((mission) => !mission.done);
  if (open.length === 0) return "direct";
  const assigned = open.filter((mission) => mission.member).length;
  if (assigned === 0) return "direct";
  return assigned === open.length ? "coordinate" : "mixed";
}

/** 간선 추가가 순환을 만드는지 — `from` 이 `to` 의 후손이면 순환. */
export function wouldCycle(missions: readonly GraphMission[], from: string, to: string): boolean {
  if (from === to) return true;
  const byId = new Map(missions.map((mission) => [mission.id, mission]));
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const current = stack.pop()!;
    if (current === to) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const parent of byId.get(current)?.prerequisites ?? []) stack.push(parent);
  }
  return false;
}

/** 편성에 아직 자리가 없는 임무 — 사람이 선행 없이 더했고 끝나지 않았다. 그래프의 「미분류」 칸과 목록 맨 아래에 선다. */
export const isLoose = (mission: GraphMission): boolean => !!mission.unplaced && !mission.done;

/**
 * 편성 열 — 가장 긴 선행 사슬의 길이(선행 없음 = 0). 그래프의 열 배치와 임무 순서가 같은 값을 쓴다.
 */
export function missionDepths(missions: readonly GraphMission[]): Map<string, number> {
  const byId = new Map(missions.map((mission) => [mission.id, mission]));
  const depth = new Map<string, number>();
  const depthOf = (id: string, seen: Set<string>): number => {
    const cached = depth.get(id);
    if (cached !== undefined) return cached;
    if (seen.has(id)) return 0;
    seen.add(id);
    const mission = byId.get(id);
    const value = mission && mission.prerequisites.length ? Math.max(...mission.prerequisites.map((parent) => (byId.has(parent) ? depthOf(parent, seen) + 1 : 0))) : 0;
    depth.set(id, value);
    return value;
  };
  for (const mission of missions) if (!isLoose(mission)) depthOf(mission.id, new Set());
  return depth;
}

/**
 * 편성 순 — 목록·번호·지휘관 도구의 index·담당 세션 이름이 모두 이 순서를 쓴다.
 * 열(깊이)이 앞선 임무가 먼저, 같은 열이면 지금 순서를 지킨다. 미분류 임무는 지금 순서대로 맨 아래.
 * 이미 편성 순이면 같은 배열을 돌려준다.
 */
export function lineupOrder<S extends StoredMission>(missions: readonly S[]): readonly S[] {
  const graph = graphOf(missions);
  const depth = missionDepths(graph);
  const at = new Map(missions.map((mission, index) => [mission.id, index]));
  const rank = (mission: S, index: number) => (isLoose(graph[index]!) ? Number.MAX_SAFE_INTEGER : depth.get(mission.id) ?? 0);
  const ranked = missions.map((mission, index) => ({ mission, rank: rank(mission, index) }));
  const sorted = [...ranked].sort((a, b) => a.rank - b.rank || at.get(a.mission.id)! - at.get(b.mission.id)!).map((entry) => entry.mission);
  return sorted.every((mission, index) => mission === missions[index]) ? missions : sorted;
}

export function hasCycle(missions: readonly GraphMission[]): boolean {
  const byId = new Map(missions.map((mission) => [mission.id, mission]));
  const state = new Map<string, 1 | 2>();
  const visit = (id: string): boolean => {
    const mark = state.get(id);
    if (mark === 1) return true;
    if (mark === 2) return false;
    state.set(id, 1);
    for (const parent of byId.get(id)?.prerequisites ?? []) if (byId.has(parent) && visit(parent)) return true;
    state.set(id, 2);
    return false;
  };
  return missions.some((mission) => visit(mission.id));
}

// ═══ wire schemas ═════════════════════════════════════════════════════════════

const ids = z.string().min(1).max(128);
export const objectiveReviewerSchema = z.union([
  z.literal("human"),
  z.object({ kind: z.literal("commodore"), commodoreId: ids, why: z.string().max(MAX_COMMODORE_WHY).optional() }).strict(),
  z.object({ kind: z.literal("objectiveRecord"), objectiveId: ids, title: z.string().nullable() }).strict(),
]);
export const objectiveActorSchema = z.union([objectiveReviewerSchema, z.literal("commander")]);
/** 저장된 넘김 하나 — 어긋난 항목은 목표를 격리하지 않고 그 항목만 버린다(넘김이 없던 것과 같다). */
export const storedPersonHoldSchema = z.object({
  target: z.enum(PERSON_HOLD_TARGETS), requestId: ids.optional(), reason: z.string().min(1).max(MAX_PERSON_HOLD_REASON), at: z.number().finite(),
  by: z.object({ kind: z.literal("commodore"), commodoreId: ids, why: z.string().max(MAX_COMMODORE_WHY).optional() }).strict(),
  settled: z.object({ at: z.number().finite(), by: objectiveReviewerSchema, outcome: z.enum(["answered", "returned"]) }).strict().optional(),
}).strict();
export const objectiveMemberHistorySchema = z.array(z.object({
  id: ids, at: z.number().finite(), kind: z.enum(["joined", "left"]), memberId: ids,
  name: z.string().max(40), number: z.number().int().min(1),
}).strict()).max(MAX_OBJECTIVE_ACTIONS);
export const objectiveActionSchema = z.object({
  id: ids, at: z.number().finite(), by: objectiveActorSchema,
  kind: z.enum(["edit", "criteria-approved", "criteria-rejected", "hand-off", "complete", "reopen", "followup-selected", "followup-discarded", "extend", "steer", "mission-reopened", "plan", "commence", "decision"]),
  kinds: z.array(z.enum(["title", "note", "missions", "lineup", "members", "member", "criteria", "decision"])).optional(),
  targetId: ids.optional(),
  handoff: z.lazy(() => storedHandoffSchema).optional(),
  proposal: z.object({ id: ids, kind: z.enum(["add", "revise", "retire", "recheck"]), target: ids.optional(), text: z.string().optional(), reason: z.string().optional(), annotation: z.string().optional(), annotationBy: objectiveActorSchema.optional() }).strict().optional(),
}).strict();
const title = z.string().trim().min(1).max(MAX_TITLE);
const note = z.string().max(MAX_NOTE);
export const missionTextSchema = z.string().trim().min(1).max(MAX_MISSION_TEXT);
export const missionTitleSchema = z.string().trim().min(1).max(MAX_MISSION_TITLE);
const dueDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();

export const patchObjectiveSchema = z.object({
  title: title.optional(),
  note: note.optional(),
  planRequest: z.string().max(MAX_CONTEXT).optional(),
  dueDate: dueDate.optional(),
  today: z.boolean().optional(),
  groupId: ids.nullable().optional(),
  /** 지휘관 모델·강도 — 지휘관 Objective 에 쓴다. */
  launch: z.object({ model: objectiveModelSchema.optional(), effort: objectiveEffortSchema.or(z.literal("")).optional() }).strict().optional(),
}).strict();

export const memberLaunchSchema = z.object({ mode: z.literal("model"), model: objectiveModelSchema, effort: objectiveEffortSchema.or(z.literal("")).optional() }).strict();
export interface MemberProposal { readonly model: string; readonly effort?: string }
export const memberAddSchema = z.object({ role: z.string().trim().min(1).max(MAX_ROLE), brief: z.string().max(300).optional(), launch: memberLaunchSchema.optional() }).strict();
export const memberPatchSchema = z.object({ role: memberAddSchema.shape.role.optional(), brief: z.string().max(300).nullable().optional(), launch: memberLaunchSchema.nullable().optional() }).strict();
const criterionText = z.string().trim().min(1).max(MAX_CRITERION_TEXT);

export const criterionAddSchema = z.object({ text: criterionText }).strict();
export const criterionPatchSchema = z.object({ text: criterionText }).strict();
export const criterionProposalSchema = z.union([
  z.object({ text: criterionText }).strict(),
  z.object({ revise: z.union([z.number().int().min(1), ids]), text: criterionText }).strict(),
  z.object({ retire: z.union([z.number().int().min(1), ids]), reason: criterionText }).strict(),
  z.object({ recheck: z.union([z.number().int().min(1), ids]), reason: criterionText }).strict(),
]);
export type CriterionProposalInput = z.output<typeof criterionProposalSchema>;

export const missionAddSchema = z.object({ title: missionTitleSchema.optional(), text: missionTextSchema, prerequisites: z.array(ids).max(MAX_PREREQUISITES).optional(), why: z.record(ids, z.string().max(300)).optional(), member: ids.nullable().optional() }).strict();
export const missionPatchSchema = z.object({
  /** null 이면 이름을 지워 상세 앞부분으로 돌아간다. */
  title: missionTitleSchema.nullable().optional(),
  text: missionTextSchema.optional(),
  done: z.boolean().optional(),
  prerequisites: z.array(ids).max(MAX_PREREQUISITES).optional(),
  why: z.record(ids, z.string().max(300)).optional(),
  /** null 이면 지휘관 직접. */
  member: ids.nullable().optional(),
}).strict();

export const planSchema = z.object({
  // 생략하면 기준만 제출한다. 빈 배열은 편성이 아니다.
  missions: z.array(z.object({
    title: missionTitleSchema.optional(),
    text: missionTextSchema,
    // n 은 이 plan 의 missions 안 1-based 번호, missionId 는 이미 있는(완료·배정된) 임무 — 새 임무가 기존 임무 뒤에 설 수 있다.
    prerequisites: z.array(z.object({ n: z.number().int().min(1).optional(), missionId: ids.optional(), why: z.string().max(300).optional() })).max(MAX_PREREQUISITES).optional(),
    /** 구성원 id 또는 역할 이름. 없으면 지휘관 직접. */
    member: ids.optional(),
  })).min(1).max(MAX_MISSIONS).optional(),
  /** 지휘관이 짠 구성원 — candidates로 확인한 모델을 launch에 저장한다. */
  members: z.array(memberAddSchema.pick({ role: true, brief: true, launch: true })).max(MAX_MEMBERS).optional(),
  criteria: z.array(criterionProposalSchema).max(MAX_CRITERIA).optional(),
}).strict();

/** 한 줄 본문 — 줄바꿈·제어 문자 없이. */
// This schema is sent to MCP clients. Two-digit hex escapes work in both ECMAScript and Rust regex.
const oneLine = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\x00-\x1f\x7f]+$/);
/**
 * Theater 루트 기준 상대 경로 — 어휘 검사만 한다(파일을 열지 않는다). 절대 경로·홈(`~`)·드라이브·역슬래시·`..` 구간은
 * 받지 않는다. 브라우저에 가는 근거에 이 기계의 경로가 실리지 않게 하는 경계다.
 */
export const relativePath = oneLine(MAX_FOLLOWUP_EVIDENCE_TEXT).refine((value) => !/^[/~\\]/.test(value) && !/^[A-Za-z]:/.test(value) && !value.includes("\\") && !value.split("/").some((segment) => segment === ".."), { message: "relative_path" });
const evidenceNote = oneLine(MAX_FOLLOWUP_NOTE).optional();
/** 회고의 한 칸 — 줄바꿈 없는 한 줄, 100자 이내. */
const retroText = oneLine(MAX_RETRO_TEXT);
export const retrospectiveSchema = z.object({
  wentWell: z.array(z.object({ point: retroText, because: retroText }).strict()).min(1).max(MAX_RETRO_PAIRS),
  fellShort: z.array(z.object({ point: retroText, ifOnly: retroText }).strict()).min(1).max(MAX_RETRO_PAIRS),
}).strict();
const storedHandoffSchema = z.union([
  z.object({ by: objectiveReviewerSchema, at: z.number().finite() }).strict(),
  z.object({ by: z.literal("commander"), at: z.number().finite(), retrospective: retrospectiveSchema }).strict(),
]);
/** 회차는 개수로 자르지 않는다 — 반복 확장의 번호와 이전 회고를 끝까지 보존한다. */
export const storedExtensionsSchema = z.array(z.object({
  by: objectiveActorSchema.optional(),
  n: z.number().int().positive(), at: z.number().finite(), context: z.string().trim().min(1).max(MAX_CONTEXT),
  missionIds: z.array(ids).max(MAX_MISSIONS), criterionIds: z.array(ids).max(MAX_CRITERIA),
  previousHandoff: storedHandoffSchema.nullable(),
}).strict()).refine((rounds) => rounds.every((round, index) => round.n === index + 1), { message: "extension_sequence" });

export const followupEvidenceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("file"), path: relativePath, line: z.number().int().min(1).optional(), note: evidenceNote }).strict(),
  z.object({ kind: z.literal("command"), text: oneLine(MAX_FOLLOWUP_EVIDENCE_TEXT), note: evidenceNote }).strict(),
  z.object({ kind: z.literal("artifact"), path: relativePath, note: evidenceNote }).strict(),
]);
/** 관찰할 수 있는 근거 — 줄 번호가 있는 파일, 또는 명령. */
export const observableEvidence = (evidence: FollowupEvidence): boolean => evidence.kind === "command" || (evidence.kind === "file" && evidence.line !== undefined);
const followupFields = {
  title,
  summary: oneLine(MAX_FOLLOWUP_SUMMARY),
  userImpact: oneLine(MAX_FOLLOWUP_IMPACT),
  fromMission: ids.describe("The mission it came from (missionId)."),
  brief: z.string().trim().min(1).max(MAX_FOLLOWUP_BRIEF),
  evidence: z.array(followupEvidenceSchema).min(1).max(MAX_FOLLOWUP_EVIDENCE),
};
export const followupBodySchema = z.object(followupFields).strict();
export const followupReviseSchema = z.object({ title: followupFields.title.optional(), summary: followupFields.summary.optional(), userImpact: followupFields.userImpact.optional(), fromMission: followupFields.fromMission.optional(), brief: followupFields.brief.optional(), evidence: followupFields.evidence.optional() }).strict();
/**
 * 진행 중 지휘관이 옛 스키마로 criteria 를 넣어도 그 키만 버린다. 다른 모르는 키는 strict 가 그대로 거절한다.
 * 광고 JSON 에는 criteria 가 없다. 그 스키마를 호스트가 fromJSONSchema 로 다시 검사하므로, add·revise 는
 * additionalProperties:false 이면 criteria 가 이 함수에 닿기 전에 거절된다.
 */
export const withoutLegacyCriteria = (value: unknown): unknown => {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.prototype.hasOwnProperty.call(value, "criteria")) return value;
  const { criteria: _criteria, ...rest } = value as Record<string, unknown>;
  return rest;
};
export type FollowupBodyInput = z.output<typeof followupBodySchema>;
export type FollowupReviseInput = z.output<typeof followupReviseSchema>;
/** 완료와 함께 고른 후보 — 화면이 본 rev 와 함께. batchId 는 화면이 주거나 호스트가 선택에서 유도한 멱등 키(UUID). */
export const followupSelectionSchema = z.object({
  batchId: z.string().uuid(),
  followups: z.array(z.object({ id: ids, rev: z.number().int().min(1) }).strict()).min(1).max(MAX_FOLLOWUPS),
});

const storedDecisionOption = z.object({ id: ids, label: z.string().min(1).max(MAX_DECISION_LABEL), description: z.string().max(MAX_DECISION_DESCRIPTION).optional() }).strict();
const storedDecisionAnswer = z.object({ questionId: ids, selectedOptionIds: z.array(ids).max(MAX_DECISION_OPTIONS), text: z.string().max(MAX_DECISION_ANSWER) }).strict();
/** 저장된 결정 필드 — 모양이 어긋난 파일은 다른 손상과 같이 비켜 둔다. */
export const storedDecisionFieldsSchema = z.object({
  decisionRequest: z.object({ id: ids, createdAt: z.number(), questions: z.array(z.object({ id: ids, header: storedDecisionHeader.optional(), text: z.string().min(1).max(MAX_DECISION_QUESTION), options: z.array(storedDecisionOption).max(MAX_DECISION_OPTIONS), multiSelect: z.boolean(), missionId: ids.optional(), memberId: ids.optional() }).strict()).min(1).max(MAX_DECISION_QUESTIONS) }).strict().optional(),
  decisionRequestRevision: z.number().int().min(0).optional(),
  decisionDelivery: z.object({ by: objectiveActorSchema.optional(), requestId: ids, at: z.number(), answers: z.array(storedDecisionAnswer).min(1).max(MAX_DECISION_QUESTIONS), declined: z.literal(true).optional() }).strict().optional(),
  decisions: z.array(z.object({ by: objectiveActorSchema.optional(), id: ids, requestId: ids.optional(), questionId: ids.optional(), consultId: ids.optional(), updatedAt: z.number().optional(), at: z.number(), missionId: ids.optional(), memberId: ids.optional(), declined: z.literal(true).optional(),
    question: z.object({ header: storedDecisionHeader.optional(), text: z.string().min(1).max(MAX_DECISION_QUESTION), options: z.array(storedDecisionOption).max(MAX_DECISION_OPTIONS), multiSelect: z.boolean() }).strict(),
    answer: storedDecisionAnswer.omit({ questionId: true }) }).strict()).optional(),
});

const storedCommodoreActor = z.object({ kind: z.literal("commodore"), commodoreId: ids, why: z.string().max(MAX_COMMODORE_WHY).optional() }).strict();
/** 저장된 자문 — 필드가 없으면 빈 기록이다. 모양이 어긋나면 다른 손상과 같이 파일을 비켜 둔다. */
export const storedConsultationsSchema = z.array(z.object({
  id: ids,
  question: z.string().min(1).max(MAX_CONSULTATION_TEXT),
  at: z.number(),
  by: z.literal("commander"),
  missionId: ids.optional(),
  reply: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("advice"), text: z.string().min(1).max(MAX_CONSULTATION_TEXT), at: z.number(), by: storedCommodoreActor }).strict(),
    z.object({ kind: z.literal("no-additional-advice"), at: z.number(), by: storedCommodoreActor }).strict(),
  ]).optional(),
  delivery: z.object({ state: z.enum(["pending", "sending", "submitted", "uncertain"]), at: z.number().optional() }).strict().optional(),
}).strict());

export type PatchObjectiveInput = z.output<typeof patchObjectiveSchema>;
export type MemberPatchInput = z.output<typeof memberPatchSchema>;
export type MissionAddInput = z.output<typeof missionAddSchema>;
export type MissionPatchInput = z.output<typeof missionPatchSchema>;
export type PlanInput = z.output<typeof planSchema>;

/** 브라우저와 구독자 양쪽으로 나가는 사건 프레임. */
export const OBJECTIVE_CHANNEL = "objectives:objective";

export interface ObjectiveEvent {
  readonly op: "upsert" | "remove";
  readonly commodoreId: string;
  readonly objectiveId: string;
  readonly objective?: Objective;
  /** 순서가 바뀌었을 때만 — 그 Theater 항목 id 의 새 순서 전체. 받는 쪽은 이 순서로 다시 줄 세운다. */
  readonly order?: readonly string[];
}
