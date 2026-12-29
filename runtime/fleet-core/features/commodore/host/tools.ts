import { objectiveDelegation } from "../../objectives/shared/commodore-board.js";
import type { ObjectiveRequestSource } from "@fleet-console/protocol/features/objectives/shared/types";
import { nextRoutineAt } from "../../execution/host/agent/resident-routines.js";

import type { ConsoleMcpTool } from "../../execution/shared/tools.js";
import { defineConsoleTool } from "../../execution/shared/actions.js";
import { z } from "zod";

import { MAX_DECISION_QUESTIONS, ownAnswer } from "@fleet-console/protocol/features/commodore/shared/contracts/questions";
import { decisionQuestionSchema } from "./schemas/questions.js";
import { commodoreSessionToolName, ERRAND_TOOL } from "@fleet-console/protocol/features/commodore/shared/tool-names";
import { errandView } from "./prompt.js";
import { parseFail, refuse, text } from "./tool-results.js";
import { MAX_MEMORY_BODY, MAX_MEMORY_DESCRIPTION, MAX_MEMORY_LINKS, MAX_MEMORY_SOURCES, MAX_MEMORY_TITLE, memoryBranchSchema, memoryRefSchema, type MemoryEntry, type MemorySource } from "./memory.js";
import { memorySearchInputSchema, searchCommodoreLedger, type MemorySearchTaskforce } from "./memory-search.js";

export type { MemorySearchTaskforce as CommodoreTaskforceLedger };
import { safeErrorCode, TaskforceStoreError } from "./errors.js";
import { MAX_TASKFORCE_MEMBERS, MAX_TASKFORCE_POST_TEXT, MAX_TASKFORCE_TEXT, RECOMMENDED_TASKFORCE_POST_TEXT, TASKFORCE_ID } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { createTaskforceRefRegistry, TASKFORCE_MEMBER_SHORT_REF, TASKFORCE_SHORT_REF, toTaskforceToolRoomView, toolChain, type TaskforceRefRegistry } from "./taskforce-refs.js";
import { askAnswerLines, type CommodoreStore } from "./store.js";
import type { CommodoreDescriptionProposals } from "./description-proposals.js";
import type { MemoryConsolidationRequestResult } from "./memory-consolidation-types.js";
import { MEMORY_STALE_MS } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import { MAX_ASK_REASON, MAX_DESCRIPTION, type CommodoreAsk, type CommodoreDelegationReport, type CommodoreTranscriptTurnMeta } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { delegationReportSchema, errandInputSchema, routineScheduleSchema } from "./schemas/types.js";

/**
 * 사령관 전용 도구 — `fleet-commodore` 묶음으로 사령관 세션에만 실린다. 다른 세션에는 없다.
 *
 * 기본 도구는 여덟이다: description·memory·conversation·ask·routines·errand·taskforce와
 * 사령관 연락·생성의 commodores(console-tools). 바꾸는 일은 같은 도구의
 * action 입력으로 고른다. 되돌리기 어려운 일(memory 지움)은 그 입력에 밝힌다.
 * 설명은 여기서만 읽힌다(시스템 프롬프트·깨움 턴에 싣지 않는다). Theater 는 Agent SDK 내장 도구(Bash·Glob·Grep·Read)로
 * 직접 다룬다.
 */
/** 사령관·항목 id — 라우트(`host/routes.ts`)와 같은 경계(1..128). */
const ids = z.string().min(1).max(128);

export interface CommodoreToolTheater { readonly theaterId: string; readonly label: string; readonly root: string | null }

export interface CommodoreToolsOptions {
  readonly cwd?: string;
  readonly commodoreId: string;
  readonly theaterRoot: string;
  readonly store: CommodoreStore;
  /** 이 Theater 의 목표 — 질문이 가리킬 목표를 확인한다. 없으면 목표를 가리키는 질문을 받지 않는다. */
  readonly objective?: (objectiveId: string) => { readonly id: string; readonly title: string; readonly requestSource?: ObjectiveRequestSource | null } | null;
  readonly now?: () => number;
  /**
   * 속한 TaskForce 원장 — 판단 턴의 말하기와 conversation의 읽기에 닿는다.
   * 없으면 TF 도구를 거절한다(판단 런타임이 없는 호스트).
   */
  readonly taskforce?: MemorySearchTaskforce;
  /** 세션 단위 TaskForce·성원 짧은 참조 레지스트리. 생략하면 도구 묶음 수명에 묶인 인스턴스를 만든다. */
  readonly taskforceRefs?: TaskforceRefRegistry;
  /**
   * 설명 변경 제안. 있으면 제안·목록 도구가 붙는다. 승인·거절은 여기서 없다 — 사람은 라우트로만 답한다.
   * 기억은 제안이 아니다. memory save 가 그대로 쓴다.
   */
  readonly proposals?: CommodoreDescriptionProposals;
  /** 사령관 대화 턴 안에서 수동 메모리 정리를 다음 유휴 작업으로 예약한다. 없으면 거절한다. */
  readonly requestMemoryConsolidation?: () => MemoryConsolidationRequestResult;
  /** 지금 도는 턴의 기원·목표 패널 귀속 메타 — `ask` 기록 줄에 싣는다. */
  readonly onDelegationReport?: (report: CommodoreDelegationReport) => void;
  readonly turnMeta?: () => CommodoreTranscriptTurnMeta | undefined;
}

/** 같은 턴에 바로잡을 수 있게 거절 사유를 돌려준다 — TaskforceStoreError의 details가 힌트를 싣는다. */
const fail = (error: unknown) => {
  const code = error instanceof Error ? error.message : "commodore_failed";
  const details = error instanceof TaskforceStoreError ? error.details ?? {} : {};
  return refuse(safeErrorCode(code), details);
};

const rename = (tool: ConsoleMcpTool): ConsoleMcpTool => {
  const name = commodoreSessionToolName(tool.name);
  return name === tool.name ? tool : { ...tool, name };
};

export function createCommodoreTools(options: CommodoreToolsOptions): readonly ConsoleMcpTool[] {
  const now = options.now ?? Date.now;
  const caller = { caller: "commodore" } as const;
  const state = () => {
    const current = options.store.read(options.commodoreId);
    if (!current) throw new Error("theater_unavailable");
    return current;
  };

  const openCount = () => (state().asks ?? []).filter((ask) => !ask.settled).length;
  /** 질문 한 건 — 선택지는 이름으로, 답은 질문마다 고른 이름·직접 쓴 말·내 의견 표시로. */
  const askView = (ask: CommodoreAsk) => ({
    askId: ask.id, at: stamp(ask.at), reason: ask.reason, objectiveId: ask.objectiveId,
    ...(ask.blockingMissionId ? { blockingMissionId: ask.blockingMissionId } : {}),
    state: ask.settled?.outcome ?? "open",
    questions: ask.questions.map((question) => ({
      ...(question.previousAskId !== undefined ? { previousAskId: question.previousAskId } : {}),
      ...(question.header ? { header: question.header } : {}),
      text: question.text, options: question.options.map((option) => option.label), multiSelect: question.multiSelect,
      ...(question.options.some((option) => option.description) ? { optionDescriptions: question.options.map((option) => option.description ?? "") } : {}),
    })),
    ...(ask.settled ? { settledAt: stamp(ask.settled.at) } : {}),
    // 답 줄은 저장된 답의 순서다 — 내 의견(선택지를 모두 버리고 쓴 말) 표시는 같은 답에서 판정한다.
    ...(ask.settled?.outcome === "answered" ? { answers: askAnswerLines(ask).map((line, index) => {
      const answer = ask.settled!.answers![index]!;
      const question = ask.questions.find((entry) => entry.id === answer.questionId);
      return { ...line, ...(question && ownAnswer(question, answer) ? { own: true } : {}) };
    }) } : {}),
  });

  const memoryView = (entry: MemoryEntry) => ({
    ref: entry.ref, title: entry.title, description: entry.description,
    updated: stamp(entry.updated), verified: stamp(entry.verified),
    ...(now() - entry.verified > MEMORY_STALE_MS ? { stale: true } : {}),
  });
  const branchField = memoryBranchSchema.describe("Reuse a branch or create a short lowercase domain key.");
  const memoryFields = {
    title: z.string().trim().min(1).max(MAX_MEMORY_TITLE),
    description: z.string().trim().min(1).max(MAX_MEMORY_DESCRIPTION),
    why: z.string().trim().min(1).max(MAX_MEMORY_BODY).describe(`≤${MAX_MEMORY_BODY} chars`),
    how: z.string().trim().min(1).max(MAX_MEMORY_BODY).describe(`≤${MAX_MEMORY_BODY} chars. No ## headings`),
    sourceObjectiveIds: z.array(ids).max(MAX_MEMORY_SOURCES).describe("This Theater's objectives."),
    links: z.array(memoryRefSchema).max(MAX_MEMORY_LINKS).describe("Related entries by ref."),
  };

  const proposals = options.proposals;
  const taskforceRefs = options.taskforceRefs
    ?? (options.taskforce ? createTaskforceRefRegistry({ commodoreId: options.commodoreId, store: options.store, taskforce: options.taskforce }) : undefined);

  const memorySpec = defineConsoleTool({
    name: "console_memory",
    description: "Private durable facts absent from other records. Recheck before use. Commanders need relevant context in remarks. No secrets.",
    actions: {
      list: { kind: "read", callers: ["commodore"], input: z.object({ branch: branchField.optional(), topic: z.string().trim().min(1).max(40).optional().describe("Filter by exact topic.") }) },
      view: { kind: "read", callers: ["commodore"], input: z.object({ ref: memoryRefSchema.describe("Entry ref (branch/topic/slug). stale marks entries needing a recheck.") }) },
      save: { kind: "write", callers: ["commodore"], input: z.object({ branch: branchField, topic: z.string().min(1).max(40).describe("Group name, as written."), slug: z.string().min(1).max(64).describe("Lowercase-hyphen name, unique in its topic; no secrets."), ...memoryFields, sourceObjectiveIds: memoryFields.sourceObjectiveIds.optional(), links: memoryFields.links.optional() }) },
      update: { kind: "write", callers: ["commodore"], input: z.object({ ref: memoryRefSchema.describe("Entry ref to change; alone records a recheck."), title: memoryFields.title.optional(), description: memoryFields.description.optional(), why: memoryFields.why.optional(), how: memoryFields.how.optional(), sourceObjectiveIds: memoryFields.sourceObjectiveIds.optional(), links: memoryFields.links.optional() }) },
      delete: { kind: "write", callers: ["commodore"], input: z.object({ ref: memoryRefSchema.describe("Entry ref to delete."), reason: z.string().trim().min(1).max(200).describe("Why it no longer applies. Deletion is permanent.") }) },
      consolidate: { kind: "write", callers: ["commodore"], input: z.object({}) },
    },
  });
  const memory: ConsoleMcpTool = rename(memorySpec.plugin({
    execute: async (raw) => {
      const parsed = memorySpec.parse(raw, caller);
      if (!parsed.ok) return parseFail(parsed);
      try {
        const call = parsed.call;
        if (call.action === "list") {
          const filter = call.branch !== undefined || call.topic !== undefined
            ? { ...(call.branch !== undefined ? { branch: call.branch } : {}), ...(call.topic !== undefined ? { topic: call.topic } : {}) }
            : undefined;
          return text({ entries: options.store.memory.list(options.commodoreId, filter).map(memoryView) });
        }
        if (call.action === "view") {
          const { entry } = options.store.memory.inspect(options.commodoreId, call.ref);
          return text({
            ...memoryView(entry),
            why: entry.why,
            how: entry.how,
            sources: entry.sources,
            links: entry.links,
            created: stamp(entry.created),
          });
        }
        let sources: MemorySource[] | undefined;
        if ((call.action === "save" || call.action === "update") && call.sourceObjectiveIds) {
          sources = [];
          let stored: readonly MemorySource[] | undefined;
          for (const objectiveId of new Set(call.sourceObjectiveIds)) {
            const objective = options.objective?.(objectiveId);
            if (objective) {
              sources.push({ objectiveId: objective.id, title: objective.title });
              continue;
            }
            // 보드에서 사라진 목표는 이 항목에 이미 저장된 출처만 그대로 유지한다.
            if (call.action === "update") stored ??= options.store.memory.read(options.commodoreId, call.ref).sources;
            const source = stored?.find((item) => item.objectiveId === objectiveId);
            if (!source) return refuse("unknown_objective", { objectiveId });
            sources.push(source);
          }
        }
        if (call.action === "save") {
          const { branch, topic, slug, title, description, why, how, links } = call;
          const entry = options.store.memory.save(options.commodoreId, { branch, topic, slug, title, description, why, how, ...(sources ? { sources } : {}), ...(links ? { links } : {}) });
          return text(memoryView(entry));
        }
        if (call.action === "update") {
          const { action: _dispatched, ref, sourceObjectiveIds: _ids, ...fields } = call;
          const { entry, change } = options.store.memory.update(options.commodoreId, ref, { ...fields, ...(sources ? { sources } : {}) });
          return text({ ...memoryView(entry), change });
        }
        if (call.action === "consolidate") {
          if (!options.requestMemoryConsolidation) throw new Error("memory_consolidation_unavailable");
          return text(options.requestMemoryConsolidation());
        }
        options.store.memory.remove(options.commodoreId, call.ref);
        return text({ ref: call.ref, deleted: true });
      } catch (error) { return fail(error); }
    },
  }, caller));

  const searchShape = memorySearchInputSchema.shape;
  const anchorSchema = z.object({ source: ids, seq: z.number().int().nonnegative() }).strict();
  const conversationSpec = defineConsoleTool({
    name: "console_conversation",
    description: "Search newest first. For full text use around with the hit's source.id and seq. Includes image attachmentIds.",
    actions: {
      search: { kind: "read", callers: ["commodore"], input: z.object({ target: searchShape.target.describe("Default all."), taskforceId: searchShape.taskforceId, query: searchShape.query.describe("Literal case-insensitive substring. Omit for recent entries; in around results it only marks matches."), since: searchShape.since.describe("Entries at or after this epoch-ms time."), until: searchShape.until.describe("Entries at or before this epoch-ms time."), speaker: searchShape.speaker, limit: searchShape.limit.describe("Default 20; follow nextCursor."), cursor: searchShape.cursor.describe("Next page token. Never combine with a scan token."), scan: searchShape.scan.describe("Older entries only. Use nextScan if you need earlier history. Never combine with cursor.") }) },
      around: { kind: "read", callers: ["commodore"], input: z.object({ anchor: anchorSchema.describe("Hit's seq and source.id ('own' for 1:1)."), before: searchShape.before.describe("Default 5."), after: searchShape.after.describe("Default 5."), query: searchShape.query.describe("Literal case-insensitive substring. Omit for recent entries; in around results it only marks matches.") }) },
    },
  });
  const conversation: ConsoleMcpTool = rename(conversationSpec.plugin({
    execute: async (raw) => {
      const parsed = conversationSpec.parse(raw, caller);
      if (!parsed.ok) return parseFail(parsed);
      try {
        const call = parsed.call;
        if (call.action === "search") {
          let taskforceId = call.taskforceId;
          if (taskforceId !== undefined && call.target !== "own" && TASKFORCE_SHORT_REF.test(taskforceId)) {
            if (!options.taskforce || !taskforceRefs) throw new Error("taskforce_unavailable");
            taskforceId = taskforceRefs.resolveRoomOrThrow(taskforceId);
          }
          const entry = searchCommodoreLedger(options.commodoreId, state().alias ?? null,
            { ...(call.target !== undefined ? { target: call.target } : {}), ...(taskforceId !== undefined ? { taskforceId } : {}), ...(call.query !== undefined ? { query: call.query } : {}), ...(call.since !== undefined ? { since: call.since } : {}), ...(call.until !== undefined ? { until: call.until } : {}), ...(call.speaker !== undefined ? { speaker: call.speaker } : {}), ...(call.limit !== undefined ? { limit: call.limit } : {}), ...(call.cursor !== undefined ? { cursor: call.cursor } : {}), ...(call.scan !== undefined ? { scan: call.scan } : {}) },
            { store: options.store, ...(options.taskforce ? { taskforce: options.taskforce } : {}) });
          return text(entry);
        }
        let anchor = call.anchor;
        if (TASKFORCE_SHORT_REF.test(anchor.source)) {
          if (!options.taskforce || !taskforceRefs) throw new Error("taskforce_unavailable");
          anchor = { ...anchor, source: taskforceRefs.resolveRoomOrThrow(anchor.source) };
        }
        const entry = searchCommodoreLedger(options.commodoreId, state().alias ?? null,
          { anchor, ...(call.before !== undefined ? { before: call.before } : {}), ...(call.after !== undefined ? { after: call.after } : {}), ...(call.query !== undefined ? { query: call.query } : {}) },
          { store: options.store, ...(options.taskforce ? { taskforce: options.taskforce } : {}) });
        return text(entry);
      } catch (error) { return fail(error); }
    },
  }, caller));

  const descriptionSpec = defineConsoleTool({
    name: "console_description",
    description: proposals
      ? "Your role and purpose, with revision. Use propose to update your own description immediately; changing another Commodore's requires the person's approval."
      : "Your role and purpose, with revision. Read only.",
    actions: {
      read: { kind: "read", callers: ["commodore"], input: z.object({}) },
      propose: { kind: "write", callers: ["commodore"], input: z.object({ targetId: ids.describe("Commodore id. For another Commodore, replaces any pending proposal for that target."), text: z.string().max(MAX_DESCRIPTION).describe("Full replacement description.") }) },
      proposals: { kind: "read", callers: ["commodore"], input: z.object({}) },
      withdraw: { kind: "write", callers: ["commodore"], input: z.object({ id: z.string().uuid().describe("Proposal id from proposals; only your own.") }) },
    },
  });
  const description: ConsoleMcpTool = rename(descriptionSpec.plugin({
    execute: async (raw) => {
      const parsed = descriptionSpec.parse(raw, caller);
      if (!parsed.ok) return parseFail(parsed);
      try {
        const call = parsed.call;
        if (call.action === "read") {
          const { description: current } = state();
          return text({ text: current.text, rev: current.rev, updatedAt: stamp(current.updatedAt) });
        }
        if (!proposals) throw new Error("proposal_unavailable");
        if (call.action === "propose") {
          const proposed = proposals.propose(call.targetId, call.text);
          if (proposed.kind === "applied") {
            return text({ targetId: proposed.targetId, status: "applied", rev: proposed.description.rev, updatedAt: stamp(proposed.description.updatedAt) });
          }
          return text({ id: proposed.request.id, targetId: call.targetId, status: proposed.request.status, createdAt: stamp(proposed.request.createdAt) });
        }
        if (call.action === "proposals") {
          return text({
            proposals: proposals.list().map((proposed) => {
              const payload = proposed.payload as { targetId: string; text: string };
              return { id: proposed.id, targetId: payload.targetId, text: payload.text, status: proposed.status, createdAt: stamp(proposed.createdAt) };
            }),
          });
        }
        const withdrawn = proposals.withdraw(call.id);
        return text({ id: withdrawn.id, status: withdrawn.status, ...(withdrawn.reason ? { reason: withdrawn.reason } : {}) });
      } catch (error) { return fail(error); }
    },
  }, caller));

  // 사람에게 묻기 — 보드 항목이 아닌 물음. 사령관은 출처를 가리키고 답은 사람만 보낸다.
  const askSpec = defineConsoleTool({
    name: "console_ask",
    description: "Ask the person about a decision outside waiting board items. For an objective, inspect its mission graph and list prior answers before asking. List marks answers read.",
    actions: {
      send: { kind: "write", callers: ["commodore"], input: z.object({
        questions: z.array(decisionQuestionSchema.omit({ missionId: true, memberId: true }).extend({
          previousAskId: ids.nullable().optional().describe("Same objective and identical question, meaning and choices: cite the answered askId. Set null if unsure or conflicting."),
        })).min(1).max(MAX_DECISION_QUESTIONS).describe("Free-text answers are always available."),
        reason: z.string().trim().min(1).max(MAX_ASK_REASON).describe("One short line in the person's language explaining what is waiting for their answer and why."),
        objectiveId: ids.optional(),
        blockingMissionId: ids.optional().describe("Exact missionId of this objective's unfinished prerequisite blocked on this answer. Omit if unclear."),
      }) },
      withdraw: { kind: "write", callers: ["commodore"], input: z.object({ askId: ids.describe("Open question id to withdraw.") }) },
      list: { kind: "read", callers: ["commodore"], input: z.object({ limit: z.number().int().min(1).max(20).optional().describe("Default 20; reading marks answers read.") }) },
    },
  });
  const ask: ConsoleMcpTool = rename(askSpec.plugin({
    execute: async (raw) => {
      const parsed = askSpec.parse(raw, caller);
      if (!parsed.ok) return parseFail(parsed);
      try {
        const call = parsed.call;
        if (call.action === "send") {
          const objective = call.objectiveId ? options.objective?.(call.objectiveId) ?? null : null;
          if (call.objectiveId && !objective) throw new Error("unknown_objective");
          const turn = options.turnMeta?.();
          const owner = turn?.taskforceId ? undefined
            : options.store.route(options.commodoreId, objective?.id, objectiveDelegation(objective), turn?.admiralDelegationId);
          const turnMeta = { ...turn, admiralDelegationId: owner };
          const { ask: created, reused } = options.store.askAdd(options.commodoreId, {
            questions: call.questions, reason: call.reason,
            ...(call.blockingMissionId ? { blockingMissionId: call.blockingMissionId } : {}),
            objective: objective ? { id: objective.id, title: objective.title } : null,
            turnMeta,
          });
          return text({ askId: created.id, reused, open: openCount() });
        }
        if (call.action === "withdraw") {
          const owner = options.turnMeta?.()?.admiralDelegationId;
          if (!state().asks?.some((ask) => ask.id === call.askId && ask.admiralDelegationId === owner)) return refuse("unknown_ask");
          const { withdrawn } = options.store.askWithdraw(options.commodoreId, call.askId);
          return text({ askId: call.askId, withdrawn, open: openCount() });
        }
        const delegationId = options.turnMeta?.()?.admiralDelegationId;
        const asks = [...(state().asks ?? [])].reverse()
          .filter((ask) => ask.admiralDelegationId === delegationId)
          .slice(0, call.limit ?? 20);
        const answered = asks.filter((entry) => entry.settled?.outcome === "answered" && entry.readAt === undefined).map((entry) => entry.id);
        // 위임 후속 턴은 성공한 뒤에만 해당 답을 소비한다. 종료·실패 중이면 다음 기동이 다시 전달한다.
        if (!delegationId && answered.length) options.store.askRead(options.commodoreId, answered);
        return text({ asks: asks.map(askView), open: openCount() });
      } catch (error) { return fail(error); }
    },
  }, caller));

  const routineFields = {
    name: z.string().trim().min(1).max(60).describe("Unique name (maximum 20 routines)."),
    task: z.string().trim().min(1).max(1000),
    schedule: routineScheduleSchema.describe("Daily local HH:mm, every 30-1440 min, or once (epoch-ms)."),
  };
  const routinesSpec = defineConsoleTool({
    name: "console_routines",
    description: "Schedules and next run. Use routines for periodic checks. Intel sources do not push updates.",
    actions: {
      list: { kind: "read", callers: ["commodore"], input: z.object({}) },
      add: { kind: "write", callers: ["commodore"], input: z.object(routineFields) },
      update: { kind: "write", callers: ["commodore"], input: z.object({ routineId: ids, name: routineFields.name.optional(), task: routineFields.task.optional(), schedule: routineFields.schedule.optional(), enabled: z.boolean().optional().describe("Person-paused routines cannot be enabled; do not bypass by removing or recreating.") }) },
      remove: { kind: "write", callers: ["commodore"], input: z.object({ routineId: ids, reason: z.string().trim().min(1).max(200) }) },
    },
  });
  const routines: ConsoleMcpTool = rename(routinesSpec.plugin({
    execute: async (raw) => {
      const parsed = routinesSpec.parse(raw, caller);
      if (!parsed.ok) return parseFail(parsed);
      try {
        const call = parsed.call;
        if (call.action === "list") return text({ routines: (state().routines ?? []).map((routine) => ({ ...routine, nextRunAt: nextRoutineAt(routine, now()) })) });
        if (call.action === "add") return text(options.store.routineAdd(options.commodoreId, { name: call.name, task: call.task, schedule: call.schedule }));
        if (call.action === "update") {
          const { action: _dispatched, routineId, ...input } = call;
          return text({ routines: options.store.routineUpdate(options.commodoreId, routineId, input, "commodore").routines });
        }
        return text({ routines: options.store.routineRemove(options.commodoreId, call.routineId, "commodore").routines });
      } catch (error) { return fail(error); }
    },
  }, caller));

  // 하던 일 — 목록은 새 세션 첫 턴에만 실린다. 압축된 세션은 list 로 다시 본다.
  const errandSpec = defineConsoleTool({
    name: `console_${ERRAND_TOOL}`,
    description: "Your own direct work still unfinished when you reply, such as a PR awaiting checks. You resume it after a restart. Use an objective if it needs steps or criteria.",
    actions: {
      save: { kind: "write", callers: ["commodore"], input: errandInputSchema.extend({ errandId: ids.optional().describe("To update."), next: errandInputSchema.shape.next.describe("Next step.") }) },
      done: { kind: "write", callers: ["commodore"], input: z.object({ errandId: ids }) },
      list: { kind: "read", callers: ["commodore"], input: z.object({}) },
    },
  });
  const errand: ConsoleMcpTool = rename(errandSpec.plugin({
    execute: async (raw) => {
      const parsed = errandSpec.parse(raw, caller);
      if (!parsed.ok) return parseFail(parsed);
      try {
        const call = parsed.call;
        if (call.action === "save") {
          const { action: _dispatched, errandId, ...input } = call;
          return text({ errandId: options.store.errandSave(options.commodoreId, input, errandId, options.turnMeta?.()?.admiralDelegationId).id });
        }
        if (call.action === "done") options.store.errandDone(options.commodoreId, call.errandId);
        return text({ errands: (state().errands ?? []).map(errandView) });
      } catch (error) { return fail(error); }
    },
  }, caller));

  // TaskForce — 판단 턴의 말하기와 현재 소속 TF·성원 조회는 이 도구로 한다. 침묵(호출 없음)은 흔적을 남기지 않는다.
  // 말은 공유 원장에만 닿고 1:1 기록에는 절대 쓰지 않는다.
  // UUID 정규식은 스키마에 광고하지 않고 입력 검증에서만 확인해 도구 정의 입력량을 줄인다.
  const taskforceRefOrId = z.string().refine(
    (value) => TASKFORCE_ID.test(value) || TASKFORCE_SHORT_REF.test(value),
    "unknown_taskforce",
  );
  const memberRefOrId = z.string().refine(
    (value) => TASKFORCE_ID.test(value) || TASKFORCE_MEMBER_SHORT_REF.test(value),
    "invalid_request",
  );
  const taskforceSpec = defineConsoleTool({
    name: "console_taskforce",
    description: "Read or post in joined TaskForces.",
    actions: {
      list: {
        kind: "read",
        callers: ["commodore"],
        input: z.object({}),
      },
      read: {
        kind: "read",
        callers: ["commodore"],
        input: z.object({
          taskforceId: taskforceRefOrId.describe("TaskForce ref or id."),
        }),
      },
      post: {
        kind: "write",
        callers: ["commodore"],
        input: z.object({
          taskforceId: taskforceRefOrId.describe("TaskForce ref or id."),
          text: z.string().trim().min(1).max(MAX_TASKFORCE_TEXT).describe(`Shared with the room (≤${MAX_TASKFORCE_POST_TEXT} chars).`),
          to: z.union([
            z.literal("none"),
            z.array(memberRefOrId).min(1).max(MAX_TASKFORCE_MEMBERS),
          ]).describe('Fellow member refs/ids to wake, or "none" to post quietly.'),
          replyTo: z.number().int().positive().optional().describe("Seq answered; woken recipients also receive that entry in full."),
        }),
      },
    },
  });
  const taskforce: ConsoleMcpTool = rename(taskforceSpec.plugin({
    execute: async (raw) => {
      const parsed = taskforceSpec.parse(raw, caller);
      if (!parsed.ok) return parseFail(parsed);
      const call = parsed.call;
      const unknownHint = "Check the exact TaskForce id against the TaskForce context or tools; never guess or shorten it.";
      const toHint = 'Use "none" or an array of exact fellow member ids from the TaskForce context or tools.';
      const staleRoomHint = "TaskForce ref expired or changed; use a current ref from taskforces.";
      const staleMemberHint = "Member ref expired or belongs to another TaskForce; use a current ref from taskforce.members.";
      try {
        const ledger = options.taskforce;
        if (!ledger || !taskforceRefs) throw new Error("taskforce_unavailable");
        if (call.action === "list") {
          const joined = ledger.list().filter((entry) => entry.members.includes(options.commodoreId));
          return text({
            taskforces: joined.map((entry) => {
              const current = typeof ledger.read === "function" ? ledger.read(entry.id) : null;
              const bound = taskforceRefs.bindRoom(current ?? { id: entry.id, name: entry.name, members: entry.members });
              return {
                ...toTaskforceToolRoomView(bound),
                topic: current?.topic ?? entry.topic,
                lastSeq: current?.lastSeq ?? entry.lastSeq,
                ...(current ? { chain: toolChain(current.chain, bound), readThrough: current.readSeq[options.commodoreId] ?? 0 } : {}),
              };
            }),
          });
        }
        if (call.action === "read") {
          let current;
          if (TASKFORCE_SHORT_REF.test(call.taskforceId)) {
            const resolved = taskforceRefs.resolveRoom(call.taskforceId);
            if (!resolved.ok) {
              throw new TaskforceStoreError(resolved.error, undefined, {
                hint: resolved.error === "stale_taskforce_ref" ? staleRoomHint : unknownHint,
                taskforces: resolved.taskforces,
              });
            }
            current = resolved.kind === "ref" ? resolved.state : ledger.read(resolved.taskforceId);
          } else {
            current = ledger.read(call.taskforceId);
          }
          if (!current || !current.members.includes(options.commodoreId)) {
            throw new TaskforceStoreError("unknown_taskforce", undefined, { hint: unknownHint });
          }
          const bound = taskforceRefs.bindRoom(current);
          return text({
            ...toTaskforceToolRoomView(bound),
            topic: current.topic,
            chain: toolChain(current.chain, bound),
            lastSeq: current.lastSeq,
            readThrough: current.readSeq[options.commodoreId] ?? 0,
          });
        }
        if (call.text.length > MAX_TASKFORCE_POST_TEXT) throw new TaskforceStoreError("taskforce_post_too_long", undefined, { limit: MAX_TASKFORCE_POST_TEXT, length: call.text.length, hint: `Shorten to the conclusion and what the others must judge (about ${RECOMMENDED_TASKFORCE_POST_TEXT} characters); move long reasoning to the objective brief or a document and link it.` });
        let resolvedTaskforceId = call.taskforceId;
        let roomState = null;
        if (TASKFORCE_SHORT_REF.test(call.taskforceId)) {
          const resolved = taskforceRefs.resolveRoom(call.taskforceId);
          if (!resolved.ok) {
            throw new TaskforceStoreError(resolved.error, undefined, {
              hint: resolved.error === "stale_taskforce_ref" ? staleRoomHint : unknownHint,
              taskforces: resolved.taskforces,
            });
          }
          resolvedTaskforceId = resolved.taskforceId;
          roomState = resolved.kind === "ref" ? resolved.state : (typeof ledger.read === "function" ? ledger.read(resolvedTaskforceId) : null);
        } else if (typeof ledger.read === "function") {
          roomState = ledger.read(resolvedTaskforceId);
          if (!roomState) throw new TaskforceStoreError("unknown_taskforce", undefined, { hint: unknownHint });
        }
        const resolvedTo: string[] = [];
        if (call.to !== "none") {
          for (const target of [...new Set(call.to)]) {
            if (TASKFORCE_MEMBER_SHORT_REF.test(target)) {
              if (!roomState || !roomState.members.includes(options.commodoreId)) {
                throw new TaskforceStoreError("unknown_taskforce", undefined, { hint: unknownHint, taskforces: taskforceRefs.refreshJoinedRooms() });
              }
              const resolvedMember = taskforceRefs.resolveMember(resolvedTaskforceId, target, roomState);
              if (!resolvedMember.ok) {
                throw new TaskforceStoreError(resolvedMember.error, undefined, {
                  ref: target,
                  hint: staleMemberHint,
                  taskforce: resolvedMember.taskforce,
                });
              }
              resolvedTo.push(resolvedMember.commodoreId);
            } else {
              if (roomState && !roomState.members.includes(target)) {
                throw new TaskforceStoreError("invalid_request", undefined, { hint: toHint });
              }
              resolvedTo.push(target);
            }
          }
        }
        const rawTo = [...new Set(resolvedTo)];
        if (rawTo.length > 0 && rawTo.every((id) => id === options.commodoreId)) {
          throw new TaskforceStoreError("invalid_request", undefined, { hint: toHint });
        }
        const mentions = rawTo.filter((id) => id !== options.commodoreId);
        try {
          const posted = await ledger.append(resolvedTaskforceId, {
            speaker: { kind: "commodore", commodoreId: options.commodoreId },
            text: call.text,
            mentions,
            ...(call.replyTo !== undefined ? { replyTo: call.replyTo } : {}),
          });
          return text({ taskforceId: call.taskforceId, ...("queued" in posted ? { queued: true } : { seq: posted.entry.seq }) });
        } catch (error) {
          // 원래 TF 깨움이 아닌 목표 후속 턴도 같은 도구를 쓴다 — 좌표를 확인하되 현재 권한 검사를 우회하지 않는다.
          if (error instanceof TaskforceStoreError && error.code === "unknown_taskforce") throw new TaskforceStoreError(error.code, undefined, { hint: unknownHint });
          if (error instanceof TaskforceStoreError && error.code === "invalid_request" && call.replyTo === undefined) {
            throw new TaskforceStoreError(error.code, undefined, { hint: toHint });
          }
          throw error;
        }
      } catch (error) { return fail(error); }
    },
  }, caller));

  const tools = [description, memory, conversation, ask, routines, errand, taskforce];
  if (options.onDelegationReport) {
    const { $schema: _drop, ...inputSchema } = z.toJSONSchema(delegationReportSchema, { target: "draft-7" });
    tools.push({
      name: "admiral_report",
      description: "For an active Admiral delegation. Include exactly the related Objective IDs. Report completion only after delivery and closing finished Objectives.",
      inputSchema,
      async execute(raw) {
        if (!options.turnMeta?.()?.admiralDelegationId) return refuse("no_active_delegation");
        const parsed = delegationReportSchema.safeParse(raw);
        if (!parsed.success) return refuse("invalid_report");
        if (parsed.data.objectiveIds?.some((id) => !options.objective?.(id))) return refuse("unknown_objective");
        options.onDelegationReport?.(parsed.data);
        return text({ recorded: true });
      },
    });
  }
  return tools;
}

const stamp = (ms: number) => new Date(ms).toISOString();
