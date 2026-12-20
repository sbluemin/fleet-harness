import { z } from "zod";
import { MAX_COMPOSER_CONTEXT_REFERENCES } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import {
  DEFAULT_TASKFORCE_CHAIN_LIMIT,
  MAX_TASKFORCE_ACTIONS,
  MAX_TASKFORCE_IMAGES,
  MAX_TASKFORCE_LEDGER_PAGE,
  MAX_TASKFORCE_MEMBERS,
  MAX_TASKFORCE_NAME,
  MAX_TASKFORCE_TEXT,
  MAX_TASKFORCE_TOPIC,
  TASKFORCE_CHAIN_LIMITS,
  TASKFORCE_ID,
  TASKFORCE_SYSTEM_CODES,
  type TaskforceAction,
  type TaskforceChainLimit,
  type TaskforceCounts,
  type TaskforceCreateInput,
  type TaskforceImageMime,
  type TaskforceJudgingSnapshot,
  type TaskforceLedgerEntry,
  type TaskforceLedgerImage,
  type TaskforcePluginReference,
  type TaskforcePostInput,
  type TaskforceSpeaker,
  type TaskforceState,
  type TaskforceSystemCode,
  type TaskforceUpdateInput,
} from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { pluginIdSchema } from "./plugins.js";

export const taskforceIdSchema = z.string().regex(TASKFORCE_ID, "invalid_taskforce");

export const taskforceChainLimitSchema = z.union([z.literal(15), z.literal(25), z.null()]);
/** 저장된 상한 — 고를 수 없는 옛 값(고정 12 시절)이나 빠진 값은 기본값으로 읽는다. */
const storedChainLimitSchema = z.preprocess(
  (value) => (TASKFORCE_CHAIN_LIMITS as readonly unknown[]).includes(value) ? value : DEFAULT_TASKFORCE_CHAIN_LIMIT,
  taskforceChainLimitSchema,
);

const ids = z.string().min(1).max(128);
const memberId = z.string().regex(TASKFORCE_ID, "invalid_commodore");

export const taskforceSystemCodeSchema = z.enum(TASKFORCE_SYSTEM_CODES);

export const taskforceSpeakerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("person") }).strict(),
  z.object({ kind: z.literal("admiral") }).strict(),
  z.object({ kind: z.literal("commodore"), commodoreId: memberId }).strict(),
  z.object({ kind: z.literal("system"), code: taskforceSystemCodeSchema }).strict(),
]);

const taskforceImageMimeSchema = z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export const taskforceLedgerImageSchema = z.object({
  id: ids,
  mime: taskforceImageMimeSchema,
  name: z.string().min(1).max(128),
  size: z.number().int().nonnegative(),
}).strict();

export const taskforceActionSchema = z.object({
  kind: z.string().min(1).max(64),
  objectiveId: ids,
  title: z.string().max(200),
  missionId: ids.optional(),
}).strict();

/** TF는 공통 작전 구역이 없어 플러그인 참조만 허용한다(파일 참조 절대 금지). */
export const taskforcePluginReferenceSchema = z.object({
  kind: z.literal("plugin"),
  id: pluginIdSchema,
  label: z.string().trim().min(1).max(200),
}).strict();

export const taskforceLedgerEntrySchema = z.object({
  seq: z.number().int().nonnegative(),
  at: z.number().int().nonnegative(),
  speaker: taskforceSpeakerSchema,
  text: z.string().max(MAX_TASKFORCE_TEXT),
  mentions: z.array(memberId).max(MAX_TASKFORCE_MEMBERS).default([]),
  replyTo: z.number().int().nonnegative().optional(),
  supersedes: z.number().int().positive().optional(),
  respondingTo: z.number().int().positive().optional(),
  previousTopic: z.string().max(MAX_TASKFORCE_TOPIC).optional(),
  deferred: z.boolean().optional(),
  admiralDelegationId: ids.optional(),
  actions: z.array(taskforceActionSchema).max(MAX_TASKFORCE_ACTIONS).optional(),
  images: z.array(taskforceLedgerImageSchema).max(MAX_TASKFORCE_IMAGES).optional(),
  contextReferences: z.array(taskforcePluginReferenceSchema).max(MAX_COMPOSER_CONTEXT_REFERENCES).optional(),
}).strict();

/** 말 수 — 사람이 `person`, 사령관이 `commodore`. system 항목은 세지 않는다. */
export const taskforceCountsSchema = z.object({
  person: z.number().int().nonnegative(),
  commodore: z.number().int().nonnegative(),
}).strict();

/**
 * 판단 스냅샷 — 지금 판단 중인 성원(`judging`)과 성원별 마지막 결과(`outcomes`).
 * `outcomes`는 판단이 끝난 성원만 든다: 말했으면 `spoke`, 말 없이 턴을 끝냈으면
 * `silent`, 턴이 오류·취소로 끝나 항목이 다시 줄을 섰으면 `failed`. 휘발성이라
 * 재시작하면 비어 있을 수 있다.
 */
export const taskforceJudgingSnapshotSchema = z.object({
  judging: z.array(memberId).max(MAX_TASKFORCE_MEMBERS),
  reviewing: z.array(memberId).max(MAX_TASKFORCE_MEMBERS).optional(),
  outcomes: z.record(z.string(), z.object({ outcome: z.enum(["spoke", "silent", "failed"]), at: z.number().int().nonnegative() }).strict()).default({}),
  at: z.number().int().nonnegative(),
}).strict();

export const taskforceStateSchema = z.object({
  id: taskforceIdSchema,
  name: z.string().trim().min(1).max(MAX_TASKFORCE_NAME),
  topic: z.string().trim().min(1).max(MAX_TASKFORCE_TOPIC),
  members: z.array(memberId).max(MAX_TASKFORCE_MEMBERS),
  createdAt: z.number().int().nonnegative(),
  readSeq: z.record(z.string(), z.number().int().nonnegative()),
  chain: z.object({
    count: z.number().int().nonnegative(),
    limit: storedChainLimitSchema,
    paused: z.boolean(),
    pause: z.object({ seq: z.number().int().positive(), targets: z.array(memberId).max(MAX_TASKFORCE_MEMBERS) }).strict().optional(),
  }).strict(),
  lastSeq: z.number().int().nonnegative(),
  /** 말 수 — 없는 옛 state.json은 읽을 때 0으로 둔다(그 전 말은 세지 않는다). */
  counts: taskforceCountsSchema.default({ person: 0, commodore: 0 }),
  /** 판단 스냅샷 — 런타임이 남긴 마지막 모습. 읽을 때만 쓰고 판단은 사건으로 따라간다. */
  judging: taskforceJudgingSnapshotSchema.optional(),
}).strict();

const uniqueMembers = (members: readonly string[]): boolean => new Set(members).size === members.length;

export const taskforceReadSchema = z.object({
  taskforceId: taskforceIdSchema,
  limit: z.number().int().min(1).max(MAX_TASKFORCE_LEDGER_PAGE).optional(),
  before: z.number().int().nonnegative().optional(),
}).strict();

const taskforcePostImageSchema = z.object({
  name: z.string().trim().min(1).max(128),
  mime: taskforceImageMimeSchema,
  dataBase64: z.string().min(1).max(16 * 1024 * 1024),
}).strict();

export const taskforcePostSchema = z.object({
  taskforceId: taskforceIdSchema,
  text: z.string().trim().min(1).max(MAX_TASKFORCE_TEXT),
  mentions: z.array(memberId).max(MAX_TASKFORCE_MEMBERS).optional(),
  replyTo: z.number().int().nonnegative().optional(),
  supersedes: z.number().int().positive().optional(),
  images: z.array(taskforcePostImageSchema).max(MAX_TASKFORCE_IMAGES).optional(),
  contextReferences: z.array(taskforcePluginReferenceSchema).max(MAX_COMPOSER_CONTEXT_REFERENCES).optional(),
}).strict();

export const taskforceCreateSchema = z.object({
  name: z.string().trim().min(1).max(MAX_TASKFORCE_NAME),
  topic: z.string().trim().min(1).max(MAX_TASKFORCE_TOPIC),
  members: z.array(memberId).min(2).max(MAX_TASKFORCE_MEMBERS).refine(uniqueMembers, "duplicate_members"),
  initialQuestion: taskforcePostSchema.pick({ text: true, mentions: true }).optional(),
}).strict().refine(({ members, initialQuestion }) =>
  (initialQuestion?.mentions ?? []).every((id) => members.includes(id)), "invalid_recipient");

export const taskforceUpdateSchema = z.object({
  taskforceId: taskforceIdSchema,
  name: z.string().trim().min(1).max(MAX_TASKFORCE_NAME).optional(),
  topic: z.string().trim().min(1).max(MAX_TASKFORCE_TOPIC).optional(),
  chainLimit: taskforceChainLimitSchema.optional(),
}).strict().refine((value) => value.name !== undefined || value.topic !== undefined || value.chainLimit !== undefined, "empty_update");

export const taskforceMembersAddSchema = z.object({
  taskforceId: taskforceIdSchema,
  commodoreIds: z.array(memberId).min(1).max(MAX_TASKFORCE_MEMBERS).refine(uniqueMembers, "duplicate_members"),
}).strict();

export const taskforceMembersRemoveSchema = z.object({
  taskforceId: taskforceIdSchema,
  commodoreId: memberId,
}).strict();

export const taskforceIdOnlySchema = z.object({ taskforceId: taskforceIdSchema }).strict();
export const taskforceContinueSchema = taskforceIdOnlySchema.extend({ pauseSeq: z.number().int().positive().optional() });

export const taskforceImageQuerySchema = z.object({
  taskforceId: taskforceIdSchema,
  seq: z.coerce.number().int().nonnegative(),
  imageId: ids,
}).strict();

type AssertSame<SchemaOut, Protocol> = [SchemaOut] extends [Protocol]
  ? [Protocol] extends [SchemaOut] ? true : never
  : never;
const _taskforceSchemasMatchProtocol: readonly [
  AssertSame<z.output<typeof taskforceChainLimitSchema>, TaskforceChainLimit>,
  AssertSame<z.output<typeof taskforceSystemCodeSchema>, TaskforceSystemCode>,
  AssertSame<z.output<typeof taskforceSpeakerSchema>, TaskforceSpeaker>,
  AssertSame<z.output<typeof taskforceImageMimeSchema>, TaskforceImageMime>,
  AssertSame<z.output<typeof taskforceLedgerImageSchema>, TaskforceLedgerImage>,
  AssertSame<z.output<typeof taskforceActionSchema>, TaskforceAction>,
  AssertSame<z.output<typeof taskforcePluginReferenceSchema>, TaskforcePluginReference>,
  AssertSame<z.output<typeof taskforceLedgerEntrySchema>, TaskforceLedgerEntry>,
  AssertSame<z.output<typeof taskforceCountsSchema>, TaskforceCounts>,
  AssertSame<z.output<typeof taskforceJudgingSnapshotSchema>, TaskforceJudgingSnapshot>,
  AssertSame<z.output<typeof taskforceStateSchema>, TaskforceState>,
  AssertSame<z.output<typeof taskforceCreateSchema>, TaskforceCreateInput>,
  AssertSame<z.output<typeof taskforcePostSchema>, TaskforcePostInput>,
  AssertSame<z.output<typeof taskforceUpdateSchema>, TaskforceUpdateInput>,
] = [true, true, true, true, true, true, true, true, true, true, true, true, true, true];
void _taskforceSchemasMatchProtocol;
