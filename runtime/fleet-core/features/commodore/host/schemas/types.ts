import { z } from "zod";
import { tabReferenceSchema, toolReferenceSchema } from "../../../execution/host/composer-tools.js";
import { isExperimentModelId } from "@fleet-console/protocol/features/settings/shared/experiments";
import { normalizeCommodoreAlias } from "@fleet-console/protocol/features/commodore/shared/alias";
import { WORLD_ADMIRAL_HATS } from "@fleet-console/protocol/features/commodore/shared/avatars";
import {
  MAX_COMMODORE_WORLD_DISTRICTS,
  MAX_DISTRICT_NOTE_LEN,
  MAX_WORLD_DISTRICT_KEY_LEN,
  MAX_WORLD_VILLAGE_SEAT,
  WORLD_VILLAGE_BIOMES,
  WORLD_VILLAGE_EMBLEMS,
  WORLD_VILLAGE_LANDMARKS,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import {
  MAX_DECISION_ANSWER,
  MAX_DECISION_DESCRIPTION,
  MAX_DECISION_LABEL,
  MAX_DECISION_OPTIONS,
  MAX_DECISION_QUESTION,
  MAX_DECISION_QUESTIONS,
} from "@fleet-console/protocol/features/commodore/shared/contracts/questions";
import { storedDecisionHeader } from "./questions.js";
import { MAX_COMMODORE_MESSAGE_IMAGES } from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";
import {
  COMMODORE_EFFORTS,
  COMMODORE_REPORT_OBJECTIVE_STATES,
  MAX_ADMIRAL_QUERY_TRAIL,
  MAX_ASK_REASON,
  MAX_COMMODORE_REFERENCES,
  MAX_DESCRIPTION,
  MAX_EARLIER_REPORTS,
  MAX_KEPT_ASKS,
  MAX_ERRANDS,
  MAX_ROUTINES,
  MAX_SCOPE_ITEMS,
  MAX_TRANSCRIPT_DETAIL,
  MAX_TRANSCRIPT_PAGE,
  MAX_TRANSCRIPT_TEXT,
  type CommodoreAsk,
  type CommodoreDescription,
  type CommodoreErrand,
  type CommodoreRoutine,
  type CommodoreState,
  type CommodoreTranscriptEntry,
  type RoutineInput,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";

const ids = z.string().min(1).max(128);
const effort = z.enum(COMMODORE_EFFORTS);
const modelId = z.string().refine(isExperimentModelId, "invalid_model");

const routineTimestamp = z.number().int().nonnegative().max(8_640_000_000_000_000);
export const routineScheduleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("daily"), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), days: z.array(z.number().int().min(0).max(6)).min(1).max(7).refine((days) => new Set(days).size === days.length) }).strict(),
  z.object({ kind: z.literal("every"), minutes: z.number().int().min(30).max(1440) }).strict(),
  z.object({ kind: z.literal("once"), at: routineTimestamp }).strict(),
]);
export const routineInputSchema = z.object({ name: z.string().trim().min(1).max(60), task: z.string().trim().min(1).max(1000), schedule: routineScheduleSchema }).strict();
export const errandInputSchema = z.object({
  title: z.string().trim().min(1).max(80),
  next: z.string().trim().min(1).max(300),
  // 화면이 그대로 여는 주소다 — http(s)만 받는다.
  link: z.string().trim().max(500).regex(/^https?:\/\/\S+$/).optional(),
}).strict();
const commodoreErrandSchema = errandInputSchema.extend({ id: ids, admiralDelegationId: ids.optional() }).strict();
export const commodoreRoutineSchema = routineInputSchema.extend({
  id: ids, enabled: z.boolean(), pausedBy: z.literal("person").optional(),
  createdAt: routineTimestamp, updatedAt: routineTimestamp, lastRunAt: routineTimestamp.optional(),
}).strict();

export const commodoreDescriptionSchema = z.object({
  text: z.string().max(MAX_DESCRIPTION),
  /** 본문이 바뀔 때마다 1 씩 오른다. 사령관은 rev 로 "지난번 이후 바뀌었는가" 를 안다. */
  rev: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
}).strict();

const askOption = z.object({ id: ids, label: z.string().min(1).max(MAX_DECISION_LABEL), description: z.string().max(MAX_DECISION_DESCRIPTION).optional() }).strict();
// 머리말은 생기기 전에 물은 질문에는 없다 — 그 질문도 그대로 읽는다.
const askQuestion = z.object({ id: ids, previousAskId: ids.nullable().optional(), header: storedDecisionHeader.optional(), text: z.string().min(1).max(MAX_DECISION_QUESTION), options: z.array(askOption).max(MAX_DECISION_OPTIONS), multiSelect: z.boolean() }).strict();
const askAnswer = z.object({ questionId: ids, selectedOptionIds: z.array(ids).max(MAX_DECISION_OPTIONS), text: z.string().max(MAX_DECISION_ANSWER) }).strict();
export const commodoreAskSchema = z.object({
  admiralDelegationId: ids.optional(),
  taskforceId: ids.optional(),
  id: ids,
  at: z.number().int().nonnegative(),
  reason: z.string().min(1).max(MAX_ASK_REASON),
  /** 이 질문이 가리키는 목표 — 같은 Theater 의 목표. 매이지 않은 질문은 null. */
  objectiveId: ids.nullable(),
  blockingMissionId: ids.optional(),
  questions: z.array(askQuestion).min(1).max(MAX_DECISION_QUESTIONS),
  /** 끝난 질문 — 사람이 답했거나(answered, 답 포함) 사령관이 거뒀다(withdrawn). */
  settled: z.object({
    at: z.number().int().nonnegative(),
    by: z.enum(["human", "commodore"]),
    outcome: z.enum(["answered", "withdrawn"]),
    answers: z.array(askAnswer).min(1).max(MAX_DECISION_QUESTIONS).optional(),
  }).strict().optional(),
  /** 사령관이 `asks` 도구로 답을 읽은 시각 — 읽지 않은 답은 자율 운영이 다시 켜질 때 다시 깨운다. */
  readAt: z.number().int().nonnegative().optional(),
}).strict();

const worldDistrictKey = z.string().min(1).max(MAX_WORLD_DISTRICT_KEY_LEN);
const worldDistrictStyleVariant = z.union([z.literal(0), z.literal(1), z.literal(2)]);

export const commodoreWorldSchema = z.object({
  giftHat: z.enum(WORLD_ADMIRAL_HATS).nullable().optional(),
  villageBiome: z.enum(WORLD_VILLAGE_BIOMES).nullable().optional(),
  villageLandmark: z.enum(WORLD_VILLAGE_LANDMARKS).nullable().optional(),
  villageEmblem: z.enum(WORLD_VILLAGE_EMBLEMS).nullable().optional(),
  districtStyle: z.record(worldDistrictKey, worldDistrictStyleVariant)
    .refine((rec) => Object.keys(rec).length <= MAX_COMMODORE_WORLD_DISTRICTS, "too_many_districts")
    .optional(),
  districtNote: z.record(worldDistrictKey, z.string().min(1).max(MAX_DISTRICT_NOTE_LEN))
    .refine((rec) => Object.keys(rec).length <= MAX_COMMODORE_WORLD_DISTRICTS, "too_many_districts")
    .optional(),
  villageSeat: z.number().int().min(0).max(MAX_WORLD_VILLAGE_SEAT).optional(),
}).strict();

export const commodoreStateSchema = z.object({
  /** 사람이 지정한 사령관 이름. Theater 연결과는 독립된 UUID의 속성이다. */
  alias: z.string().refine((value) => normalizeCommodoreAlias(value) === value).optional(),
  description: commodoreDescriptionSchema,
  /** Theater 별 모델·강도. 없으면 실험 기능 행의 기본 좌표. 다음 턴부터 적용된다. */
  model: modelId.optional(),
  effort: effort.optional(),
  /** 사람이 사령관 모델 선택기에서 고른 속도(일반·Fast·Ultrafast). Fast 지원 모델에만 둔다. 없으면 Model catalog 설정을 따른다. */
  speed: z.enum(["standard", "fast", "ultrafast"]).optional(),
  /** 옛 저장값 — Fast 불리언. 읽을 때만 보존하고 `speed`가 정본이다. */
  fast: z.boolean().optional(),
  /**
   * 사람이 정한, 사령관이 만드는 목표(직접 추가·후속 선택)의 지휘관 모델·강도. 없으면 라우팅이다(사령관이 넘긴 모델이 없으면 Model catalog가 고른다). 강도는 모델 행의 사다리에서
   * 고르므로 낱말만 검사한다(보드의 지휘관 프리셋과 같은 경계).
   */
  commanderModel: z.string().trim().min(1).max(128).optional(),
  commanderEffort: z.string().trim().min(1).max(32).optional(),
  /** 그 지휘관 모델의 속도(일반·Fast·Ultrafast) — 사령관이 지휘관 모델을 생략해 이 설정을 쓸 때만 실행에 실린다. 속도 지원 모델에만 둔다. */
  commanderSpeed: z.enum(["standard", "fast", "ultrafast"]).optional(),
  /** 옛 저장값 — 지휘관 모델의 Fast 불리언. 읽을 때만 보존하고 `commanderSpeed`가 정본이다. */
  commanderFast: z.boolean().optional(),
  routines: z.array(commodoreRoutineSchema).max(MAX_ROUTINES).optional(),
  /** 사람이 지운 루틴은 깨우지 않고 다음 성공한 턴에 알린다. */
  routineNotices: z.array(z.object({ id: ids, name: z.string().max(60) }).strict()).optional(),
  errands: z.array(commodoreErrandSchema).max(MAX_ERRANDS).optional(),
  /** 하던 일이 남은 채 사람이 턴을 멈췄다. 다음 턴이 설 때까지 재기동이 하던 일로 깨우지 않는다. */
  errandsHeld: z.literal(true).optional(),
  /** Clear가 지운 마지막 seq. 파일 삭제와 재시작·재연결 사이에도 옛 기록을 되살리지 않는 영속 경계. */
  transcriptClearedThrough: z.number().int().nonnegative().optional(),
  /** Clear가 지운 시각(epoch ms). 보드 자문 기록에서 비우기 전 자문 줄만 사령관 대화 화면에서 숨기는 영속 경계. */
  transcriptClearedAt: z.number().int().nonnegative().optional(),
  /** 사람이 이 Theater 를 보는 언어 — 서랍의 요청이 남긴다. 사령관 기록의 언어이고, 없으면 목표의 언어·영어 순이다. */
  language: z.enum(["en", "ko"]).optional(),
  /** 사람에게 묻는 질문 — 서 있는 것과 최근에 끝난 것. */
  asks: z.array(commodoreAskSchema).max(MAX_KEPT_ASKS).optional(),
  /** 누적 운영 셈 — 세션 번호(교대·재시작마다 1 씩), 누적 비용, 보드에 쓴 행위 수. 감독자가 올린다. */
  run: z.object({
    session: z.number().int().nonnegative(),
    costUsd: z.number().nonnegative(),
    actions: z.number().int().nonnegative(),
  }).strict().optional(),
  /** 더 월드 공유 외형 상태(선물 모자 등). 기존 `commodoreEntitySchema` 호환을 유지하는 선택 필드다. */
  world: commodoreWorldSchema.optional(),
}).strict();

const peer = z.object({ id: ids, alias: z.string().max(200) }).strict();
const referenceTitle = z.string().max(200);
const messageReference = z.union([
  z.object({ id: z.string().min(1).max(1024), title: referenceTitle, kind: z.enum(["commodore", "taskforce", "plugin", "file"]).optional(), path: z.string().min(1).max(1024).optional() }).strict(),
  z.object({ kind: z.literal("peerObjective"), id: ids, commodoreId: ids, title: referenceTitle }).strict(),
  z.object({ kind: z.literal("operation"), id: ids, emoji: z.string().min(1).max(16), title: referenceTitle }).strict(),
  toolReferenceSchema.extend({ title: referenceTitle }),
  tabReferenceSchema.extend({ title: referenceTitle }),
]);
const transcriptBase = { seq: z.number().int().nonnegative(), at: z.number().int().nonnegative() };
const turnSource = z.enum(["human", "wake", "mixed"]);
export const delegationReportSchema = z.object({
  status: z.enum(["completed", "working", "blocked", "failed"]),
  summary: z.string().trim().min(1).max(2000),
  objectiveIds: z.array(ids).max(20).optional(),
}).strict();
const transcriptTurnMeta = { admiralDelegationId: ids.optional(), taskforceId: ids.optional(), turnId: ids.optional(), source: turnSource.optional(), threadObjectiveId: ids.optional() };
const text = z.string().max(MAX_TRANSCRIPT_TEXT);
const scopeItem = z.object({ id: z.string().min(1).max(128), operator: z.enum(["commodore", "human"]).optional(), codes: z.array(z.string().max(32)).max(32) }).strict();
const reportObjectiveState = z.enum(COMMODORE_REPORT_OBJECTIVE_STATES);
const reportObjective = z.object({ id: ids, title: z.string().min(1).max(200), state: reportObjectiveState.optional() }).strict();
const archivedObjective = z.object({ id: ids, title: z.string().min(1).max(200) }).strict();
export const commodoreTranscriptEntrySchema = z.discriminatedUnion("kind", [
  z.object({ ...transcriptBase, ...transcriptTurnMeta, kind: z.literal("wake"), reasons: z.array(z.string().max(200)).max(32) }).strict(),
  z.object({ ...transcriptBase, ...transcriptTurnMeta, kind: z.literal("wake-scope"), woke: z.array(scopeItem).max(MAX_SCOPE_ITEMS), wokeMore: z.number().int().positive().optional(), held: z.array(scopeItem).max(MAX_SCOPE_ITEMS).optional(), heldMore: z.number().int().positive().optional() }).strict(),
  z.object({ ...transcriptBase, ...transcriptTurnMeta, kind: z.literal("text"), text,
    report: z.object({
      blockId: ids,
      objectives: z.array(reportObjective).min(1).max(MAX_SCOPE_ITEMS),
    }).strict().optional(),
  }).strict(),
  z.object({ ...transcriptBase, ...transcriptTurnMeta, kind: z.literal("thinking"), text }).strict(),
  // 보드 행위는 action·objectiveId·title 로 서랍이 「목표 X 를 완료」 한 줄로 그린다 — 도구 인자 전체는 싣지 않는다.
  // 거절은 코드 한 낱말만(`error`) — 도구 결과의 나머지(입력·힌트)는 싣지 않는다.
  z.object({ ...transcriptBase, ...transcriptTurnMeta, kind: z.literal("read-media"), id: z.string().uuid(), recording: z.literal(true).optional() }).strict(),
  z.object({ ...transcriptBase, ...transcriptTurnMeta, kind: z.literal("tool"), name: z.string().max(128), summary: z.string().max(1_000).optional(), ok: z.boolean().optional(), action: z.string().max(64).optional(), objectiveId: z.string().max(128).optional(), title: z.string().max(200).optional(), archived: z.array(archivedObjective).min(1).max(MAX_SCOPE_ITEMS).optional(), restored: z.array(archivedObjective).min(1).max(MAX_SCOPE_ITEMS).optional(), deletedCount: z.number().int().positive().optional(), commodoreId: ids.optional(), alias: z.string().max(200).optional(), error: z.string().max(64).optional() }).strict(),
  z.object({ ...transcriptBase, ...transcriptTurnMeta, kind: z.literal("result"), delegationReport: delegationReportSchema.optional(), earlierReports: z.array(delegationReportSchema.extend({ at: z.number().int().nonnegative() }).strict()).max(MAX_EARLIER_REPORTS).optional(), outcome: z.enum(["ok", "error", "cancelled"]), costUsd: z.number().nonnegative().optional(), inputTokens: z.number().int().nonnegative().optional(), outputTokens: z.number().int().nonnegative().optional(), error: z.string().max(200).optional(), detail: z.string().max(MAX_TRANSCRIPT_DETAIL).optional() }).strict(),
  z.object({ ...transcriptBase, kind: z.literal("session"), event: z.enum(["opened", "resumed", "replaced", "restarted", "stopped"]), reason: z.string().max(200).optional(), model: z.string().min(1).max(200).optional(), effort: z.string().min(1).max(32).optional() }).strict(),
  // 압축 — 이 낱말을 모르는 옛 판은 깨진 줄처럼 건너뛴다.
  z.object({ ...transcriptBase, kind: z.literal("compacted"), trigger: z.enum(["auto", "manual"]), preTokens: z.number().int().nonnegative(), postTokens: z.number().int().nonnegative().optional() }).strict(),
  z.object({ ...transcriptBase, kind: z.literal("message"), admiralDelegationId: ids.optional(), text, messageId: ids.optional(), attachments: z.array(z.object({ id: ids, preview: z.literal(true).optional() }).strict()).max(MAX_COMMODORE_MESSAGE_IMAGES).optional(), imageBytes: z.number().int().nonnegative().optional(), objective: z.object({ id: ids, title: z.string().max(200) }).strict().optional(), threadObjectiveId: ids.optional(),
    // 본문 속 참조 — 이 낱말을 모르는 옛 판은 이 줄을 깨진 줄처럼 건너뛴다. `kind: "file"`·`path`는 레거시 저장 기록 읽기 호환 전용이다.
    references: z.array(messageReference).min(1).max(MAX_COMMODORE_REFERENCES).optional() }).strict(),
  z.object({ ...transcriptBase, kind: z.literal("sent"), messageId: ids, to: peer, text, replyTo: ids.optional(), ok: z.boolean(), error: z.string().max(64).optional(), attachments: z.array(z.object({ id: ids, preview: z.literal(true).optional() }).strict()).max(MAX_COMMODORE_MESSAGE_IMAGES).optional(), imageBytes: z.number().int().nonnegative().optional() }).strict(),
  z.object({ ...transcriptBase, kind: z.literal("received"), messageId: ids, from: peer, text, replyTo: ids.optional(), attachments: z.array(z.object({ id: ids, preview: z.literal(true).optional() }).strict()).max(MAX_COMMODORE_MESSAGE_IMAGES).optional(), imageBytes: z.number().int().nonnegative().optional() }).strict(),
  z.object({ ...transcriptBase, kind: z.literal("received-read"), seqs: z.array(z.number().int().nonnegative()).min(1).max(MAX_TRANSCRIPT_PAGE) }).strict(),
  z.object({ ...transcriptBase, kind: z.literal("skipped"), admiralDelegationId: ids.optional(), seqs: z.array(z.number().int().nonnegative()).min(1).max(MAX_TRANSCRIPT_PAGE), code: z.string().max(64), detail: z.string().max(MAX_TRANSCRIPT_DETAIL).optional() }).strict(),
  z.object({ ...transcriptBase, kind: z.literal("delegation-report"), admiralDelegationId: ids, delegationReport: delegationReportSchema }).strict(),
  z.object({ ...transcriptBase, kind: z.literal("admiral-question"), queryId: ids, text }).strict(),
  z.object({ ...transcriptBase, kind: z.literal("admiral-answer"), queryId: ids, text: text.optional(), error: z.string().max(64).optional(), tools: z.array(z.string().max(128)).max(MAX_ADMIRAL_QUERY_TRAIL).optional() }).strict(),
  z.object({ ...transcriptBase, kind: z.literal("mention-result"), messageSeq: z.number().int().nonnegative(), unrelayed: z.array(peer).max(MAX_COMMODORE_REFERENCES) }).strict(),
  // 기록은 덧붙이기만 한다 — 지난 message 줄을 고쳐 쓰지 않고 이 줄이 가리킨다. 이 낱말을 모르는 옛 판은 깨진 줄처럼 건너뛴다.
  z.object({ ...transcriptBase, kind: z.literal("undelivered"), seqs: z.array(z.number().int().nonnegative()).min(1).max(MAX_TRANSCRIPT_PAGE) }).strict(),
  z.object({ ...transcriptBase, kind: z.literal("delivered"), seqs: z.array(z.number().int().nonnegative()).min(1).max(MAX_TRANSCRIPT_PAGE) }).strict(),
  z.object({ ...transcriptBase, kind: z.literal("requeued"), seqs: z.array(z.number().int().nonnegative()).min(1).max(MAX_TRANSCRIPT_PAGE) }).strict(),
  // 이 낱말을 모르는 옛 판은 깨진 줄처럼 건너뛴다.
  z.object({ ...transcriptBase, kind: z.literal("unheard"), codes: z.array(z.string().max(32)).min(1).max(32), objectiveIds: z.array(z.string().min(1).max(128)).min(1).max(MAX_SCOPE_ITEMS).optional(), all: z.literal(true).optional() }).strict(),
  z.object({ ...transcriptBase, kind: z.literal("error"), admiralDelegationId: ids.optional(), code: z.string().max(64), retryAt: z.number().int().nonnegative().optional(), detail: z.string().max(MAX_TRANSCRIPT_DETAIL).optional() }).strict(),
  // 질문과 답 — 이 낱말을 모르는 옛 판은 깨진 줄처럼 건너뛴다.
  z.object({ ...transcriptBase, ...transcriptTurnMeta, kind: z.literal("ask"), askId: ids, reason: z.string().max(MAX_ASK_REASON),
    questions: z.array(z.object({ text: z.string().max(MAX_DECISION_QUESTION), options: z.array(z.string().max(MAX_DECISION_LABEL)).max(MAX_DECISION_OPTIONS), multiSelect: z.boolean() }).strict()).min(1).max(MAX_DECISION_QUESTIONS),
    objective: z.object({ id: ids, title: z.string().max(200) }).strict().optional() }).strict(),
  z.object({ ...transcriptBase, kind: z.literal("ask-answered"), admiralDelegationId: ids.optional(), askId: ids,
    answers: z.array(z.object({ question: z.string().max(MAX_DECISION_QUESTION), selected: z.array(z.string().max(MAX_DECISION_LABEL)).max(MAX_DECISION_OPTIONS), text: z.string().max(MAX_DECISION_ANSWER) }).strict()).min(1).max(MAX_DECISION_QUESTIONS) }).strict(),
]);

type AssertSame<SchemaOut, Protocol> = [SchemaOut] extends [Protocol]
  ? [Protocol] extends [SchemaOut] ? true : never
  : never;
type DeepReadonly<T> = T extends readonly (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;
const _commodoreSchemasMatchProtocol: readonly [
  AssertSame<z.output<typeof routineInputSchema>, RoutineInput>,
  AssertSame<z.output<typeof commodoreRoutineSchema>, CommodoreRoutine>,
  AssertSame<z.output<typeof commodoreErrandSchema>, CommodoreErrand>,
  AssertSame<z.output<typeof commodoreDescriptionSchema>, CommodoreDescription>,
  AssertSame<z.output<typeof commodoreAskSchema>, CommodoreAsk>,
  AssertSame<z.output<typeof commodoreStateSchema>, CommodoreState>,
  AssertSame<DeepReadonly<z.output<typeof commodoreTranscriptEntrySchema>>, CommodoreTranscriptEntry>,
] = [true, true, true, true, true, true, true];
void _commodoreSchemasMatchProtocol;
