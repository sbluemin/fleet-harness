import { z } from "zod";
import { storedDecisionHeader } from "../../../commodore/host/schemas/questions.js";
import { taskforceIdSchema } from "../../../commodore/host/schemas/taskforce.js";
import {
  MAX_COMMODORE_WHY,
  MAX_CONSULTATION_TEXT,
  MAX_CONTEXT,
  MAX_CRITERIA,
  MAX_CRITERION_TEXT,
  MAX_DECISION_ANSWER,
  MAX_DECISION_DESCRIPTION,
  MAX_DECISION_LABEL,
  MAX_DECISION_OPTIONS,
  MAX_DECISION_QUESTION,
  MAX_DECISION_QUESTIONS,
  MAX_FOLLOWUP_BRIEF,
  MAX_FOLLOWUP_EVIDENCE,
  MAX_FOLLOWUP_EVIDENCE_TEXT,
  MAX_FOLLOWUP_IMPACT,
  MAX_FOLLOWUP_NOTE,
  MAX_FOLLOWUP_SUMMARY,
  MAX_FOLLOWUPS,
  MAX_MISSION_TEXT,
  MAX_MISSION_TITLE,
  MAX_MISSIONS,
  MAX_NOTE,
  MAX_OBJECTIVE_ACTIONS,
  MAX_PERSON_HOLD_REASON,
  MAX_PREREQUISITES,
  MAX_RECORD_LINE,
  MAX_RECORD_LINES,
  MAX_RETRO_PAIRS,
  MAX_RETRO_TEXT,
  MAX_ROLE,
  MAX_STEER_NOTICE_TEXT,
  MAX_STEER_NOTICES,
  MAX_SWARM_REPORT_FILES,
  MAX_TITLE,
  PERSON_HOLD_TARGETS,
  SWARM_REPORT_RECOMMENDATIONS,
  type CriterionProposalInput,
  type FollowupBodyInput,
  type FollowupReviseInput,
  type MemberPatchInput,
  type MissionAddInput,
  type MissionPatchInput,
  type ObjectiveRequestSource,
  type PatchObjectiveInput,
  type PlanInput,
} from "@fleet-console/protocol/features/objectives/shared/types";

/** 요청이 시작된 대화의 좌표 — 생성자·후속 파생 관계·현재 발언 권한과는 별개다. */
export const objectiveRequestSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("direct") }).strict(),
  z.object({ kind: z.literal("admiral"), delegationId: z.string().min(1).max(128) }).strict(),
  z.object({ kind: z.literal("taskforce"), taskforceId: taskforceIdSchema, seq: z.number().int().positive().safe().optional() }).strict(),
]);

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
export const storedSteerNoticesSchema = z.array(z.object({
  id: ids,
  at: z.number().finite(),
  by: objectiveActorSchema,
  text: z.string().trim().min(1).max(MAX_STEER_NOTICE_TEXT),
}).strict()).max(MAX_STEER_NOTICES);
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
  /** 지휘관 모델·강도 — 지휘관 Objective 에 쓴다. */
  launch: z.object({ model: z.string().max(128).optional(), effort: z.string().max(32).optional() }).strict().optional(),
}).strict();

export const memberLaunchSchema = z.object({ mode: z.literal("model"), model: z.string().trim().min(1).max(128), effort: z.string().max(32).optional() }).strict();
export const memberBriefSchema = z.string().max(300);
export const memberAddSchema = z.object({ role: z.string().trim().min(1).max(MAX_ROLE), brief: memberBriefSchema.optional(), launch: memberLaunchSchema.optional() }).strict();
export const memberPatchSchema = z.object({ role: memberAddSchema.shape.role.optional(), brief: memberBriefSchema.nullable().optional(), launch: memberLaunchSchema.nullable().optional() }).strict();
const nonemptyCriterionText = z.string().trim().min(1);
const criterionText = nonemptyCriterionText.max(MAX_CRITERION_TEXT);

export const criterionAddSchema = z.object({ text: criterionText }).strict();
export const criterionPatchSchema = z.object({ text: criterionText }).strict();
export const criterionProposalSchema = z.union([
  z.object({ text: criterionText }).strict(),
  z.object({ revise: z.union([z.number().int().min(1), ids]), text: criterionText }).strict(),
  z.object({ retire: z.union([z.number().int().min(1), ids]), reason: criterionText }).strict(),
  z.object({ recheck: z.union([z.number().int().min(1), ids]), reason: criterionText }).strict(),
]);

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
  criteria: z.array(criterionProposalSchema).max(MAX_CRITERIA).optional(),
}).strict();

/** 한 줄 본문 — 줄바꿈·제어 문자 없이. */
const oneLine = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\u0000-\u001f\u007f]+$/);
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
const MAX_RETROSPECTIVE_REFS = 3;
const retrospectiveRef = z.object({
  sourceObjectiveId: z.string().trim().min(1).max(128),
  handoffAt: z.number().int().nonnegative().max(8_640_000_000_000_000),
  index: z.number().int().nonnegative(),
}).strict();
export const storedRetrospectiveRefs = z.array(retrospectiveRef).max(MAX_RETROSPECTIVE_REFS);
export const retroRefsInput = z.array(retrospectiveRef.extend({
  // 밀리초보다 정밀한 시각은 Date.parse가 조용히 자른다. 광고에는 긴 정규식을 빼고 date-time만 남긴다.
  handoffAt: z.iso.datetime({ offset: true }).refine(value => Date.parse(value) >= 0 && !/\.\d{4}/.test(value)).meta({ pattern: undefined }),
})).max(MAX_RETROSPECTIVE_REFS).optional().describe("Clear matches on retrospectives page 1 only. Copy handoffAt and index.");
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

/** 저장된 자문 — 필드가 없으면 빈 기록이다. 모양이 어긋나면 다른 손상과 같이 파일을 비켜 둔다. */
export const storedConsultationsSchema = z.array(z.object({
  id: ids,
  question: z.string().min(1).max(MAX_CONSULTATION_TEXT),
  at: z.number(),
  by: z.literal("commander"),
  missionId: ids.optional(),
  reply: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("advice"), text: z.string().min(1).max(MAX_CONSULTATION_TEXT), at: z.number(), by: objectiveReviewerSchema }).strict(),
    z.object({ kind: z.literal("no-additional-advice"), at: z.number(), by: objectiveReviewerSchema }).strict(),
  ]).optional(),
  delivery: z.object({ state: z.enum(["pending", "sending", "submitted", "uncertain"]), at: z.number().optional() }).strict().optional(),
}).strict());

/** 저장된 Swarm 보고 — 모양이 어긋나면 다른 손상과 같이 파일을 비켜 둔다. */
export const storedSwarmReportSchema = z.object({
  at: z.number().finite(),
  by: objectiveActorSchema,
  summary: z.array(z.string().min(1).max(MAX_RECORD_LINE)).min(1).max(MAX_RECORD_LINES),
  files: z.array(z.string().min(1).max(1024)).max(MAX_SWARM_REPORT_FILES),
  recommendation: z.enum(SWARM_REPORT_RECOMMENDATIONS).optional(),
}).strict();

type AssertSame<SchemaOut, Protocol> = [SchemaOut] extends [Protocol]
  ? [Protocol] extends [SchemaOut] ? true : never
  : never;
const _objectiveSchemasMatchProtocol: readonly [
  AssertSame<z.output<typeof objectiveRequestSourceSchema>, ObjectiveRequestSource>,
  AssertSame<z.output<typeof criterionProposalSchema>, CriterionProposalInput>,
  AssertSame<z.output<typeof followupBodySchema>, FollowupBodyInput>,
  AssertSame<z.output<typeof followupReviseSchema>, FollowupReviseInput>,
  AssertSame<z.output<typeof patchObjectiveSchema>, PatchObjectiveInput>,
  AssertSame<z.output<typeof memberPatchSchema>, MemberPatchInput>,
  AssertSame<z.output<typeof missionAddSchema>, MissionAddInput>,
  AssertSame<z.output<typeof missionPatchSchema>, MissionPatchInput>,
  AssertSame<z.output<typeof planSchema>, PlanInput>,
] = [true, true, true, true, true, true, true, true, true];
void _objectiveSchemasMatchProtocol;
