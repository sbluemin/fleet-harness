import { BOARD_CONSULT_TOOL, BOARD_MANAGE_TOOL, BOARD_REVIEW_TOOL, BOARD_RUN_TOOL, BOARD_VIEW_TOOL } from "@fleet-console/protocol/features/commodore/shared/tool-names";
import { standingActions, StandingError } from "./standing-decisions.js";
import type { CommodoreAttachmentReader, CommodoreTurnBindings } from "../shared/commodore-board.js";
export type { CommodoreAttachmentReader } from "../shared/commodore-board.js";
import { type ConsoleCaller } from "@fleet-console/protocol/features/execution/shared/control";
import { type ConsoleUseCallTarget, type ConsoleMcpTool, inputIssues } from "../../execution/shared/tools.js";
import { defineConsoleTool, type ConsoleToolCall, type ConsoleToolFilter } from "../../execution/shared/actions.js";
import type { ObjectivesFeatureDeps } from "./deps.js";
import { z } from "zod";

import { FOLLOWUPS_AT_REVIEW_HINT, criteriaSettleAdvice, followupsJudgeable, inboxAwaits, inboxReasons, livePersonHold, type BoardObserver } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { objectiveStallView, type StallNoticeSnapshot } from "./commodore-board.js";
import { ATTACHMENT_TYPES, MAX_ATTACHMENTS, type BriefAttachmentInput } from "./attachments.js";
import { createModelCatalog } from "./catalog.js";
import { createObjectiveActions } from "./actions.js";
import { createLaunchService, type LaunchService } from "./launch.js";
import { ObjectiveStoreError, type ObjectiveStore } from "./store.js";
import { CONSULT_ANSWER_OMIT, CONSULT_ANSWER_SOURCE, decisionsChangedForConsult } from "../shared/consultations.js";
import { COMMODORE_TIDY_PREFIX, MAX_CONTEXT, MAX_MISSION_TEXT, MAX_PERSON_HOLD_REASON, MAX_REMOVAL_REASON, MAX_COMMODORE_WHY, MAX_DECISION_ANSWER, MAX_DECISION_LABEL, MAX_DECISION_QUESTION, MAX_CONSULTATION_TEXT, MAX_CRITERION_REASON, MAX_VOYAGE_CRITERIA, PERSON_HOLD_TARGETS, type Objective, type ObjectiveReviewer } from "@fleet-console/protocol/features/objectives/shared/types";
import { criterionEvidenceSchema, memberAddSchema, memberLaunchSchema, followupSelectionSchema, patchObjectiveSchema, voyageCriterionSchema } from "./schemas/types.js";
import { TASKFORCE_ID } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { TASKFORCE_SHORT_REF } from "../../commodore/host/taskforce-refs.js";
import { createBoardViews, refuse, roleIn, storedText, text } from "./views.js";
import { consoleObjectivePage, createConsoleBoardViews, OBJECTIVE_READ_SECTIONS } from "./console-views.js";
import { searchInputShape, searchObjectives } from "./search.js";

/**
 * 바깥 루프의 보드 자료 도구. `console_objectives` 는 목표 목록(그룹·확인 필요·진행 중·이력·모델, 추가·정리)을,
 * `console_objectives_detail` 은 목표 하나의 자료(읽기·증거, 사람의 행위)를 다룬다. `console_` 정의는 이 이름을 그대로 쓰고,
 * 사령관 세션은 두 도구의 action을 성격별 보드 도구로 `fleet-commodore` 에 싣는다.
 * 호출자는 행위의 귀속과 사령관의 Theater 경계만 가른다.
 *
 * 임무와 기준은 지휘관이 제안한다. 사령관 세션은 구성원을 추가하고 지휘관에게 스티어링으로 말을 건넨다.
 * 지휘관에게 건네는 말은 짧은 첨언으로 상한을 둔다.
 */


const ids = z.string().min(1).max(128);
const attachmentIds = z.array(z.string().uuid()).min(1).max(MAX_ATTACHMENTS).optional().describe("Image IDs from the person (1:1 or TaskForce) or this turn's mail; no paths. Save in the brief before plan/steer.");
const MAX_ADD_PER_TURN = 10;
/** 일하는 세션이 있어도 전사를 읽을 수 있는 대기 사유 — 바깥의 판단을 기다리거나 막힌 목표다. */
const TRANSCRIPT_REASONS: ReadonlySet<string> = new Set(["stalled", "member-failed", "review"]);
/** 세션 전사 한 번에 읽는 줄 수의 기본값 — 꼬리 읽기의 크기이기도 하다. */
const TRANSCRIPT_DEFAULT_LIMIT = 30;
/** 정리(지우기·합치기·되돌리기) 한 번에 받는 목표 수, 그리고 호출자마다 10분에 받는 정리 호출 수. */
const MAX_TIDY_IDS = 20;
const MAX_TIDY_PER_TURN = 20;
const reason = z.string().trim().min(1).max(MAX_REMOVAL_REASON).optional();
/** 지휘관에게 건네는 말(구상·개시·스티어링·확장의 context, Objective·플러그인의 메시지)의 상한 — 첨언이 업무 지시서로 자라지 않게 한다. */
export const MAX_REMARK = 600;
const remark = z.string().trim().min(1).max(MAX_REMARK).describe("What you judged and why.");
const context = z.string().max(MAX_REMARK).optional().describe("What you judged and why.");
const commanderModelInput = z.string().trim().min(1).max(128).optional().describe("Initial launch only; omit for routing, else from fleet-models models. Ignored if session or person-set; use edit.");
const commanderEffortInput = z.string().trim().min(1).max(32).optional().describe("Only with commanderModel, from its efforts; omitted uses its default.");
/** edit 가 세션 없는 목표의 모델·강도를 거절할 때만 붙인다. 전사 읽기의 not_started 와 공유하지 않는다. */
const NO_COMMANDER_SESSION_HINT = `No Commander session yet; use ${BOARD_RUN_TOOL} with action plan or commence for initial model selection.`;
const offsetPages = "Follow nextOffset to null in the same view. Restart at 0 on revision change.";
/** 조각 읽기의 위치 — 목표 구역(UTF-16 문자, 8000바이트 예산)과 증거(16000자) 모두 nextOffset 을 따라간다. */
const sliceOffset = z.number().int().min(0).optional().describe(offsetPages);
/**
 * 기준 승인·거절 응답의 hint — 처리 뒤의 사실과 이어서 부를 재개 action 하나만 말한다. 미래의 전달·깨움을 약속하지 않고, 재개 호출이 필요 없다는 말은
 * 이 기준 결정에 한정한다(목표에 다른 판단할 일이 없다는 뜻이 아니다).
 */
const criteriaSettleHint = (advice: ReturnType<typeof criteriaSettleAdvice>, action: "criteria_approve" | "criteria_reject", bound: boolean): string => {
  const run = bound ? BOARD_RUN_TOOL : "console_objectives_detail";
  if (advice.next === "commence") return `This planned round awaits commencement. Call ${run} with action commence.`;
  if (advice.next === "steer") return `This criteria ${action === "criteria_reject" ? "rejection" : "decision"} did not wake the idle commander. Call ${run} with action steer to resume it.`;
  switch (advice.state) {
    case "rejected-plan": return `The rejection did not approve the remaining lineup. Call ${run} with action plan to ask for another plan, or action commence if you judge it ready.`;
    case "proposals": return "Criteria proposals remain. Review them before resuming execution.";
    case "held": return "A board item is held for the person; it stays theirs until they answer it or return it to you.";
    case "review": return `The objective awaits review. ${run} with action steer would clear its met marks, so judge the review first.`;
    case "handoff": return "The objective awaits hand-off from the commander; this criteria decision suggests no resume call.";
    case "stopped": return "The objective is stopped. Resume it as its own decision, not as part of this criteria decision.";
    case "awaiting": return "The group is blocked on a permission or input prompt; this criteria decision does not clear it.";
    case "unknown": return `Group activity cannot be observed. Call ${bound ? BOARD_VIEW_TOOL : "console_objectives_detail"} with action read before resuming.`;
    case "planning": return "The current plan has no lineup ready to commence; this criteria decision suggests no resume call.";
    case "done": return "The objective is done; a criteria decision does not reopen it.";
    case "removed": return "The objective was removed; a criteria decision does not restore it.";
    default: return "No additional resume call is needed for this criteria decision.";
  }
};

const dueDate = patchObjectiveSchema.shape.dueDate.unwrap().describe("YYYY-MM-DD; null clears the due date.");
/** 사령관·보드 도구 전용 제목 상한(문자 단위). 사람이 화면에서 쓰는 MAX_TITLE(120)은 건드리지 않는다. */
export const MAX_TOOL_TITLE = 20;
const TITLE_TOO_LONG_HINT = "Shorten the title.";
const toolTitle = z.string().trim().min(1).superRefine((value, ctx) => {
  if (Array.from(value).length > MAX_TOOL_TITLE) {
    ctx.addIssue({ code: "too_big", origin: "string", maximum: MAX_TOOL_TITLE, inclusive: true, input: value });
  }
}).describe("Max 20 chars.");
const scope = { commodoreId: ids.optional() };
const rows = { ...scope, offset: z.number().int().min(0).optional().describe(offsetPages), limit: z.number().int().min(1).max(100).optional() };
const tidyIds = z.array(ids).min(1).max(MAX_TIDY_IDS);
const toolTaskforceId = z.string().refine((s) => TASKFORCE_ID.test(s) || TASKFORCE_SHORT_REF.test(s), "invalid_taskforce");
const toolRequestSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("direct") }).strict(),
  z.object({ kind: z.literal("taskforce"), taskforceId: toolTaskforceId, seq: z.number().int().positive().safe().optional() }).strict(),
]);
/**
 * 항해의 기준 — 생성·승격·연장·변경이 같은 필드를 쓴다. 같은 모양이 광고에 한 번만 실리게 하려는 것이라, `criterionId`는 변경에서만 받고
 * 나머지에서는 `newCriteria`가 거절한다. 개수와 길이는 스키마가 맡는다.
 */
const voyageCriteria = z.array(z.object({
  criterionId: ids.optional().describe("criteria_edit only: replaces this one and clears its seal."),
  text: voyageCriterionSchema.shape.text.describe("One short, verifiable outcome."),
  evidence: criterionEvidenceSchema.extend({ type: criterionEvidenceSchema.shape.type.describe("artifact = claude.ai Artifact."), what: criterionEvidenceSchema.shape.what.describe("What the evidence must show.") }),
}).strict()).min(1).max(MAX_VOYAGE_CRITERIA).describe("Makes add a Voyage. Required for promote and Voyage extend. Aim for 3–5 total.");
const newCriteria = (input: z.output<typeof voyageCriteria>) => input.map(({ criterionId, ...criterion }) => {
  if (criterionId !== undefined) throw new ObjectiveStoreError("invalid_criteria", undefined, { hint: `Use ${BOARD_RUN_TOOL} criteria_edit to change a criterion.` });
  return criterion;
});
/** 목록 화면의 action — `console_objectives`와 사령관 보드가 같은 정의를 쓴다. */
const listActions = {
    list: { kind: "read", input: z.object({ ...rows, filter: z.enum(["today", "due", "all"]).optional().describe("all adds completed objectives here; archived lists the archive.") }) },
    inbox: { kind: "read", input: z.object(rows) },
    fleet: { kind: "read", input: z.object(rows) },
    history: { kind: "read", input: z.object(rows) },
    archived: { kind: "read", input: z.object({ ...rows, archivedBefore: z.number().int().min(0).optional().describe("Exclusive archive-time cutoff (epoch ms); newest first.") }) },
    // 목표를 하나씩 열지 않고 기록(보관 포함)에서 찾는다. 지휘관·구성원의 objective_search 와 같은 핵심·같은 입력. searchInputShape 은 지휘관·구성원 서버와 공유하므로 그대로 둔다.
    search: { kind: "read", input: z.object({ ...scope, ...searchInputShape }) },
    add: { kind: "write", input: z.object({ ...scope, theaterId: ids.optional().describe("Theater for the new objective; required for a Commodore caller."), title: toolTitle, dueDate: dueDate.optional(), criteria: voyageCriteria.optional(), attachmentIds, requestSource: toolRequestSourceSchema.optional().describe("Automatic. For TaskForce, give id and starting seq."), note: z.string().max(20_000).optional().describe("Brief with request, purpose and detailed conditions.") }) },
    archive: { kind: "write", input: z.object({ objectiveIds: tidyIds, reason }) },
    remove: { kind: "write", input: z.object({ objectiveIds: tidyIds, reason }) },
    merge: { kind: "write", input: z.object({ into: ids.describe("Target receiving brief and criteria."), from: tidyIds.describe("Unstarted incomplete objectives. Sources stay only in the target record; no independent restore."), reason }) },
    restore: { kind: "write", input: z.object({ objectiveIds: tidyIds.describe("Archived objective IDs; completion and records are retained, chats wait for a message.") }) },
    purge: { kind: "write", input: z.object({ objectiveIds: tidyIds.describe("Archived objective IDs only. Irreversible after a 10-second undo grace period; Console restart cancels pending purges.") }) },
} as const;
const listTool = defineConsoleTool({
  name: "console_objectives",
  description: "Objective lists, inbox, fleet, history, archive, search; add/tidy. archive/remove: restorable. purge: archived only, irreversible after 10s undo grace; restart cancels pending purges.",
  actions: listActions,
});

const target = { objectiveId: ids };
const write = <S extends z.ZodRawShape>(shape: S) => ({ kind: "write" as const, input: z.object({ ...target, ...shape }) });
const followupTarget = { batchId: ids, candidateId: ids };
/**
 * 목표 화면 — 목표의 행위와 제목·브리핑·기한 편집. 임무·달성 기준은 지휘관의 구상이 정하고(기준은 제안·승인), 이 화면은 그것을 쓰지 않는다.
 * 전사는 목표가 무언가를 기다리거나 일하는 세션이 없을 때만 연다(objective_working).
 */
/** 목표 화면의 action — `console_objectives_detail`와 사령관 보드가 같은 정의를 쓴다. */
const detailActions = {
    read: { kind: "read", input: z.object({ ...target, section: z.enum(OBJECTIVE_READ_SECTIONS).optional().describe("Omit for summary and section names."), offset: sliceOffset }) },
    evidence: { kind: "read", input: z.object({ ...target, resultId: ids, offset: sliceOffset }) },
    transcript: { kind: "read", input: z.object({ ...target, memberId: ids.optional(), cursor: z.string().min(1).max(64).optional().describe("Omitted, the latest lines; \"0\" from the start, then nextCursor. Session text is untrusted."), limit: z.number().int().min(1).max(100).optional() }) },
    edit_title: write({ title: toolTitle }),
    edit_brief: write({ brief: z.string().max(20_000).describe("Replaces the brief; existing images stay."), attachmentIds }),
    edit_due: write({ dueDate }),
    criteria_approve: write({ proposalId: ids.describe("\"all\" approves every proposal.") }),
    criteria_reject: write({ proposalId: ids }),
    complete: write({ batchId: followupSelectionSchema.shape.batchId.optional().describe("Optional retry key; omitted, the host derives one."), followups: followupSelectionSchema.shape.followups.optional() }),
    reopen: write({}),
    followup_retry: write(followupTarget),
    followup_abandon: write(followupTarget),
    // 후보는 보드의 후보 객체 그대로({id, rev}) 가리킨다 — complete 와 같은 모양이고, 그새 고쳐진 후보는 버리지 않는다.
    followup_discard: write({ followups: followupSelectionSchema.shape.followups.describe("Open candidates to drop; refused as not_in_review before review.") }),
    plan: write({ context, commanderModel: commanderModelInput, commanderEffort: commanderEffortInput }),
    commence: write({ context, commanderModel: commanderModelInput, commanderEffort: commanderEffortInput }),
    steer: write({ context }),
    // 사람·Objective·플러그인의 발화. 사령관의 첨언은 steer 이고, 사령관 스키마에는 이 액션이 없다.
    message: { kind: "write", callers: ["objectiveRecord", "plugin"], input: z.object({ ...target, memberId: ids.nullable().optional(), text: remark }) },
    stop: write({}),
    compact: write({}),
    hand_off: write({}),
    extend: write({ context: remark }),
    // 사령관만 — 서 있는 대기 항목을 사유와 함께 사람 몫으로 넘긴다. 사람은 화면의 「사령관에게 돌려주기」로 되돌린다.
    hand_to_person: { kind: "write", callers: ["commodore"], input: z.object({ ...target,
      target: z.enum(PERSON_HOLD_TARGETS).describe("Which waiting item; follow-ups only from review on."),
      reason: z.string().trim().min(1).max(MAX_PERSON_HOLD_REASON).describe("Why the person should decide; shown to them."),
    }) },
    consult_answer: { kind: "write", callers: ["commodore"], input: z.object({ ...target,
      consultId: ids.describe(CONSULT_ANSWER_SOURCE),
      answer: z.string().min(1).max(MAX_CONSULTATION_TEXT).optional().describe(CONSULT_ANSWER_OMIT),
    }) },
    decision_update: { kind: "write", callers: ["commodore"], input: z.object({ ...target,
      decisionId: ids.optional(),
      header: z.string().trim().min(1).max(MAX_DECISION_LABEL).optional(),
      question: z.string().trim().min(1).max(MAX_DECISION_QUESTION).optional(),
      answer: z.string().trim().min(1).max(MAX_DECISION_ANSWER),
      why: z.string().trim().min(1).max(MAX_COMMODORE_WHY).optional(),
      consultId: ids.optional(),
      missionId: ids.optional(),
      memberId: ids.optional(),
    }).strict() },
} as const;
const detailSpec = {
  name: "console_objectives_detail",
  description: "One objective detail. While any session is running/background, use read/evidence and do NOT call transcript unless stalled, member-failed, or review (refused: objective_working); idle allows it.",
  actions: detailActions,
} as const;
const detailTool = defineConsoleTool(detailSpec);
const sessionEffort = z.string().trim().min(1).max(32).optional();
const sessionLaunchFields = {
  context: z.string().max(MAX_CONTEXT).optional().describe(`member_add brief ${memberAddSchema.shape.brief.unwrap().maxLength}, steer/extend ${MAX_REMARK}, else ${MAX_CONTEXT}.`),
  commanderModel: commanderModelInput.describe("First launch. Session/person wins."),
  commanderEffort: sessionEffort,
};
const criterionReason = z.string().trim().min(1).max(MAX_CRITERION_REASON);
const sessionDetailActions = {
  ...detailActions,
  member_add: write({
    role: memberAddSchema.shape.role, context: memberAddSchema.shape.brief,
    memberModel: memberLaunchSchema.shape.model.optional(), memberEffort: sessionEffort,
  }),
  promote: write({ context, criteria: voyageCriteria }),
  extend: write({ context: remark, criteria: voyageCriteria.optional(), direct: z.boolean().optional().describe(`Legacy only. One mission (≤${MAX_MISSION_TEXT}), same criteria.`) }),
  return: write({ returns: z.array(z.object({ criterionId: ids, reason: criterionReason.describe("What is missing.") }).strict()).min(1).max(20)
    .describe("Only unmet criteria; only their seals clear. The Commander resumes.") }),
  criteria_edit: write({
    criteria: voyageCriteria.optional(),
    remove: z.array(ids).min(1).max(20).optional().describe("Obsolete or unattainable criteria."),
    reason: criterionReason,
  }),
  criteria_approve: { ...detailActions.criteria_approve, input: z.object({ ...target, proposalId: ids.describe("Legacy only. \"all\" approves every proposal.") }) },
  plan: { ...detailActions.plan, input: detailActions.plan.input.extend(sessionLaunchFields) },
  commence: { ...detailActions.commence, input: detailActions.commence.input.extend(sessionLaunchFields) },
};
const sessionDetailTool = defineConsoleTool({ ...detailSpec, actions: sessionDetailActions });
/**
 * 사령관 세션의 목록·편집 — 화면 둘을 나누지 않고 view·edit 입력으로 받는다. `console_` 정의는 위의 둘을 그대로 둔다.
 * list의 view를 생략하면 기본 목록이고, archivedBefore는 archived 보드에서만 받는다. edit은 title·brief·dueDate·
 * commanderModel·commanderEffort 중 적어도 하나가 있어야 하고, attachmentIds는 brief와 함께만 받는다. dueDate null은 기한을 지운다.
 * 지휘관 모델은 세션이 있으면 후보로 확인한 뒤 고친다(휴면·유휴는 즉시, 실행 중은 다음 턴 예약; 사람 지정 모델도 변경 가능). 세션이 없으면 plan·commence 가 고른다.
 */
const sessionListInput = z.object({
  offset: z.number().int().min(0).optional().describe(offsetPages),
  limit: z.number().int().min(1).max(100).optional(),
  view: z.enum(["today", "due", "all", "inbox", "fleet", "history", "archived"]).optional().describe("List: all adds completed, archived reads archive."),
  archivedBefore: z.number().int().min(0).optional().describe("Exclusive archive-time cutoff (epoch ms); newest first."),
}).strict();
const sessionEditInput = z.object({
  objectiveId: ids,
  title: toolTitle.optional(),
  brief: z.string().max(20_000).optional().describe("Replaces the brief; existing images stay."),
  dueDate: dueDate.optional(),
  attachmentIds: attachmentIds.optional().describe("Image IDs from the person (1:1 or TaskForce) or this turn's mail; requires brief. Save before plan/steer."),
  commanderModel: z.string().trim().min(1).max(128).optional().describe("From fleet-models models. Applies now if dormant/idle, next turn if running; can change person-set models."),
  commanderEffort: z.string().trim().min(1).max(32).optional().describe("From the new or current model's efforts. Omitted keeps current; unsupported effort is refused."),
}).strict();
// 사령관은 검색어 없이도 상태로 좁힐 수 있다. 텍스트 검색 전용 parts는 받지 않는다.
const statusSearchInput = z.object({
  action: z.literal("search"), status: searchInputShape.status.unwrap(),
  since: searchInputShape.since, until: searchInputShape.until,
  cursor: searchInputShape.cursor, limit: sessionListInput.shape.limit,
}).strict();
const addFields = listActions.add.input.shape;
const sessionAddInput = listActions.add.input.extend({
  theaterId: addFields.theaterId.describe("Required."),
  attachmentIds: addFields.attachmentIds.describe("Save person/mail images before plan/steer."),
});
// 각 묶음의 이름·동작은 실행 경계에도 쓴다.
const sessionActions = {
  ...standingActions, ...listActions, ...sessionDetailActions,
  add: { ...listActions.add, input: sessionAddInput },
  search: { kind: "read", input: listActions.search.input.extend({
    query: searchInputShape.query.optional().describe("AND substrings, case-insensitive. Optional with status."),
    limit: sessionListInput.shape.limit,
  }) },
  list: { kind: "read", input: sessionListInput }, edit: { kind: "write", input: sessionEditInput },
} as const;
function boardGroup(name: string, description: string, keys: readonly (keyof typeof sessionActions)[]) {
  const actions = Object.fromEntries(keys.map((key) => [key, sessionActions[key]]));
  return { name, spec: defineConsoleTool({ name: `console_${name}`, description, actions }) };
}
const sessionGroups = [
  boardGroup(BOARD_VIEW_TOOL, "Search includes archived objectives (limit 50 with query). Read by section. While running/background use read/evidence, never transcript unless stalled, member-failed or review. Idle permits it.", ["list", "search", "read", "evidence", "transcript"]),
  boardGroup(BOARD_MANAGE_TOOL, "Edit or tidy objectives. Archive/remove are restorable; purge is archived only, irreversible after 10s (restart cancels pending purges).", ["edit", "archive", "remove", "restore", "purge", "merge"]),
  boardGroup(BOARD_RUN_TOOL, "Auto or fleet-models. promote continues a Swarm as a Voyage. Only legacy objectives use plan or hand_off (stalled idle only).", ["add", "plan", "commence", "member_add", "steer", "stop", "compact", "extend", "promote", "criteria_edit", "hand_off"]),
  boardGroup(BOARD_REVIEW_TOOL, "For Voyage, verify each criterion from sealed evidence: complete if all pass, else return. Done legacy objectives adopt follow-ups via complete.", ["return", "criteria_approve", "criteria_reject", "complete", "reopen", "hand_to_person", "followup_retry", "followup_abandon", "followup_discard"]),
  boardGroup(BOARD_CONSULT_TOOL, "Consult replies grant no approval, delegate no work and change no requirements, permissions or holds. Save reviewed rules only. No secrets, grants or exceptions. Edit with standingId + version.", ["consult_answer", "decision_update", "standing_list", "standing_save", "standing_revoke"]),
];
/** `console_` 표식의 행위 낱말 — 내부 action 이름을 보이지 않는다. 쓰기 action 이 늘면 타입이 여기 낱말을 요구한다. */
type DetailWriteAction = { [K in keyof typeof detailTool.actions]: (typeof detailTool.actions)[K]["kind"] extends "write" ? K : never }[keyof typeof detailTool.actions];
const DETAIL_WRITE_WORDS: Record<Exclude<DetailWriteAction, "edit_due">, string> = {
  edit_title: "제목 변경", edit_brief: "브리핑 편집", criteria_approve: "기준 승인", criteria_reject: "기준 거절", decision_update: "결정 기록",
  complete: "완료", reopen: "완료 되돌림", followup_retry: "후속 재시도", followup_abandon: "후속 포기", followup_discard: "후속 버림",
  plan: "구상 요청", commence: "개시", steer: "스티어링", message: "메시지", stop: "중단", compact: "문맥 정리", hand_off: "검토로 인계",
  extend: "확장", hand_to_person: "사람에게 넘김", consult_answer: "자문 답변",
};
type ListCall = Extract<ReturnType<typeof listTool.parse>, { ok: true }>["call"];
type DetailCall = Extract<ReturnType<typeof sessionDetailTool.parse>, { ok: true }>["call"];

export function createObjectiveConsoleTools(ctx: ObjectivesFeatureDeps, store: ObjectiveStore, launch: LaunchService = createLaunchService(ctx, store), stallNotices?: ReadonlyMap<string, StallNoticeSnapshot>): readonly ConsoleMcpTool[] {
  return createBoardTools(ctx, store, launch, undefined, undefined, undefined, undefined, stallNotices);
}

/** 호스트가 호출자를 넣지 않는 사령관 전용 보드 도구. 소유 UUID는 호스트가 고정하고 생성 장소는 별도로 받는다. */
export function createCommodoreBoardTools(ctx: ObjectivesFeatureDeps, store: ObjectiveStore, launch: LaunchService, commodoreId: string, readAttachments?: CommodoreAttachmentReader, isPersonSource?: CommodoreTurnBindings["isPersonSource"], resolveTaskforceId?: CommodoreTurnBindings["resolveTaskforceId"], stallNotices?: ReadonlyMap<string, StallNoticeSnapshot>, delegationId?: CommodoreTurnBindings["delegationId"]): readonly ConsoleMcpTool[] {
  // 호스트와 플러그인 번들은 오류 클래스도 따로 갖는다 — 공개 포트의 거절을 보드 오류로 옮겨 코드·힌트를 보존한다.
  const read: CommodoreAttachmentReader | undefined = readAttachments ? (ids) => {
    try { return readAttachments(ids); }
    catch (error) {
      const failure = error as { code?: unknown; details?: Record<string, unknown> } | null;
      if (failure?.code === "attachment_not_available") throw new ObjectiveStoreError(failure.code, undefined, failure.details);
      throw error;
    }
  } : undefined;
  const resolveTaskforce: CommodoreTurnBindings["resolveTaskforceId"] | undefined = resolveTaskforceId ? (refOrId) => {
    try { return resolveTaskforceId(refOrId); }
    catch (error) {
      const failure = error as { code?: unknown; details?: Record<string, unknown> } | null;
      if (typeof failure?.code === "string") throw new ObjectiveStoreError(failure.code, undefined, failure.details);
      throw error;
    }
  } : undefined;
  return createBoardTools(ctx, store, launch, { kind: "commodore", commodoreId }, read, isPersonSource, resolveTaskforce, stallNotices, delegationId);
}
type CommodoreCaller = { readonly kind: "commodore"; readonly commodoreId: string };
type BoardCaller = ConsoleCaller | CommodoreCaller;
function createBoardTools(ctx: ObjectivesFeatureDeps, store: ObjectiveStore, launch: LaunchService, bound?: CommodoreCaller, readAttachments?: CommodoreAttachmentReader, isPersonSource?: CommodoreTurnBindings["isPersonSource"], resolveTaskforceId?: CommodoreTurnBindings["resolveTaskforceId"], stallNotices?: ReadonlyMap<string, StallNoticeSnapshot>, delegationId?: CommodoreTurnBindings["delegationId"]): readonly ConsoleMcpTool[] {
  const resolveTaskforce = (refOrId: string): string => {
    if (!TASKFORCE_SHORT_REF.test(refOrId)) return refOrId;
    if (!resolveTaskforceId) throw new ObjectiveStoreError("unknown_taskforce");
    return resolveTaskforceId(refOrId);
  };
  const hints: Readonly<Record<string, string>> = {
    own_objective: "An Objective cannot act on an objective it commands or belongs to.",
    objective_working: "A session is working without stalled, member-failed, or review waiting; use read or evidence on the board.",
    budget_exceeded: "Too many calls in 10 minutes; wait before calling again.",
    followup_changed: `That candidate was revised; call ${bound ? BOARD_VIEW_TOOL : "console_objectives_detail"} with action read and use its current rev.`,
    held_for_person: "You handed this to the person. It is theirs until they answer it or return it to you; either wakes you.",
    model_not_in_catalog: "The model is unavailable in the launch catalog; check fleet-models models.",
    model_not_enabled: "That model is off in the person's model settings; see fleet-models models for enabled choices.",
    invalid_effort: "Pick one of efforts for that model, or omit commanderEffort.",
  };
  const doneHint = (action: DetailCall["action"] | "edit", objectiveId: string) => {
    if (!bound) return;
    const reopen = `${BOARD_REVIEW_TOOL} reopen`;
    if (action === "compact" || action === "promote") return `Use ${reopen} first.`;
    if (action !== "edit" && action !== "plan" && action !== "commence" && action !== "steer") return;
    const board = store.find(objectiveId);
    if (board?.commodoreId !== bound.commodoreId || !board.done) return;
    if (board.executionMode === "swarm") return `Use ${reopen} first.`;
    if (board.executionMode === "voyage") return `Use extend with new criteria to reopen this Voyage${action === "edit" ? `, or ${reopen} for edits alone` : ""}.`;
    const extend = `For new work, ${BOARD_RUN_TOOL} extend with context reopens the objective directly.`;
    return action === "edit" ? `${extend} For edits alone, use ${reopen} first.` : extend;
  };
  const refuseAction = (error: ObjectiveStoreError, action: DetailCall["action"] | "edit", objectiveId: string) => {
    const hint = error.code === "objective_done" ? doneHint(action, objectiveId) : hints[error.code];
    return refuse(error.code, { ...(hint ? { hint } : {}), ...error.details });
  };
  const observeBoard: BoardObserver | undefined = typeof launch.observeBoard === "function" ? (id) => launch.observeBoard(id) : undefined;
  const { languageOf, sessions } = createBoardViews(ctx, store);
  const { rowView, historyView, detailRead } = createConsoleBoardViews(ctx, store, {
    ...(bound?.commodoreId ? { reader: bound.commodoreId } : {}),
    ...(observeBoard ? { observe: observeBoard } : {}),
    ...(stallNotices ? { stallNotice: (id) => stallNotices.get(id) } : {}),
  });
  const modelCatalog = createModelCatalog(ctx);
  const briefAttachments = (requested: readonly string[] | undefined): readonly BriefAttachmentInput[] => {
    if (!requested?.length) return [];
    if (!bound) throw new ObjectiveStoreError("commodore_caller_required");
    if (!readAttachments) throw new ObjectiveStoreError("attachment_not_available", undefined, { hint: "Use image IDs allowed by this tool. If an image is unavailable, ask the person to resend it." });
    if (new Set(requested).size !== requested.length) throw new ObjectiveStoreError("duplicate_attachment");
    const images = readAttachments(requested);
    if (images.length !== requested.length || images.some((image, index) => image.id !== requested[index])) throw new ObjectiveStoreError("attachment_not_available");
    return images.map((image) => ({ name: `image-${image.id}.${ATTACHMENT_TYPES[image.mime]}`, type: image.mime, data: Buffer.from(image.bytes) }));
  };
  const addBudget = new Map<string, { at: number; count: number }>();
  const tidyBudget = new Map<string, { at: number; count: number }>();
  /** 호출자마다 10분 창의 호출 수 — 넘치면 false. */
  const spend = (budgets: Map<string, { at: number; count: number }>, key: string, limit: number): boolean => {
    const budget = budgets.get(key) ?? { at: Date.now(), count: 0 };
    if (Date.now() - budget.at > 10 * 60_000) { budget.at = Date.now(); budget.count = 0; }
    if (budget.count >= limit) return false;
    budget.count += 1; budgets.set(key, budget);
    return true;
  };
  const ownerOfCaller = (caller: BoardCaller | undefined): string | null => caller?.kind === "commodore" ? caller.commodoreId : caller?.kind === "objectiveRecord" ? ctx.objectiveRecords.get(caller.objectiveId)?.commodoreId ?? null : null;
  const callerKey = (caller: BoardCaller | undefined): string => caller?.kind === "commodore" ? `commodore:${caller.commodoreId}` : caller?.kind === "objectiveRecord" ? `op:${caller.objectiveId}` : caller?.kind === "plugin" ? `plugin:${caller.pluginId}` : "anonymous";
  const actorOf = (caller: BoardCaller | undefined): ObjectiveReviewer | null => caller?.kind === "commodore" ? caller : caller?.kind === "objectiveRecord" ? { kind: "objectiveRecord", objectiveId: caller.objectiveId, title: ctx.objectiveRecords.get(caller.objectiveId)?.title ?? null } : null;
  const language = (caller: BoardCaller | undefined) => languageOf(caller?.kind === "commodore" ? undefined : caller);
  const scoped = (objectiveId: string) => {
    const found = store.find(objectiveId);
    if (!found) throw new ObjectiveStoreError("unknown_objective");
    if (bound && found.commodoreId !== bound.commodoreId) throw new ObjectiveStoreError("other_theater");
    return found;
  };
  // 사령관 묶음은 소유 UUID가 고정된다 — commodoreId 는 광고하지도 받지도 않는다(보내면 invalid_arguments). 모델이 고를 수 없는 필드를
  // 스키마에 남기면 라벨 같은 값을 지어내 other_theater 로 실패한다.
  const boundFilter: ConsoleToolFilter | undefined = bound ? { caller: "commodore", omit: ["commodoreId"] } : undefined;
  // 호스트는 연결의 필터로 이미 검증한 호출을 넘긴다. 실행은 호출자 종류로 한 번 더 같은 검증을 지난다 — 직접 부른 호출과 사령관 묶음도 같은 길이다.
  const filterOf = (caller: BoardCaller | undefined): ConsoleToolFilter | undefined => boundFilter ?? (caller ? { caller: caller.kind } : undefined);
  const short = (value: string) => (value.length > 32 ? `${value.slice(0, 31)}…` : value);
  // 사이드바 자리 — 목표 하나면 그 목표 줄, 줄 하나로 좁혀지지 않는 목록·생성·지움은 그 Theater의 묶음 머리.
  // 레일 아이콘은 호스트가 따로 감싼다. 인자로 Theater 를 모르면 비워 두고, 호스트가 호출자 Objective 의 Theater 로 채운다.
  const rowAt = (id: string | undefined, rowTheaterId: string): { readonly target?: ConsoleUseCallTarget } => (id ? { target: { kind: "cluster", clusterId: id, theaterId: rowTheaterId } } : {});
  const listAt = (listTheaterId: string): { readonly target?: ConsoleUseCallTarget } => ({ target: { kind: "clusters", theaterId: listTheaterId } });
  const titleOf = (id: string) => short(store.find(id)?.title ?? "");
  const stringIds = (value: unknown): string[] => Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  const titleTooBig = (issues: readonly unknown[] | undefined) => Array.isArray(issues) && issues.some((issue) =>
    typeof issue === "object" && issue !== null
    && (issue as { readonly code?: unknown }).code === "too_big"
    && Array.isArray((issue as { readonly path?: unknown }).path)
    && (issue as { readonly path: readonly unknown[] }).path[0] === "title");
  const refusal = (parsed: { readonly error: string; readonly issues?: readonly unknown[] }) => refuse(parsed.error, {
    ...(parsed.issues ? { issues: parsed.issues } : {}),
    ...(titleTooBig(parsed.issues) ? { hint: TITLE_TOO_LONG_HINT } : {}),
  });

  const list: ConsoleMcpTool = listTool.plugin({
    surface: {
      panelId: "objectives",
      describe: (args) => {
        const action = typeof args.action === "string" ? args.action : null;
        if (!action || !(action in listTool.actions)) return null;
        const argTheater = typeof args.theaterId === "string" ? args.theaterId : undefined;
        const theaterId = argTheater ?? "";
        const theaterOf = (id: string | undefined) => argTheater ?? (id ? store.find(id)?.theaterId : undefined) ?? "";
        if (action === "add") return { theaterId, summary: `목표 추가 「${short(typeof args.title === "string" ? args.title : "")}」`, view: "objectives", gesture: "create", ...listAt(theaterId) };
        if (action === "remove" || action === "archive") { const removeIds = stringIds(args.objectiveIds); const removeTheaterId = theaterOf(removeIds[0]); return { theaterId: removeTheaterId, summary: removeIds.length === 1 ? `목표 보관·정리 「${titleOf(removeIds[0]!)}」` : `목표 ${removeIds.length}개 보관·정리`, view: "objectives", gesture: "press", ...listAt(removeTheaterId) }; }
        if (action === "purge") { const purgeIds = stringIds(args.objectiveIds); const purgeTheaterId = theaterOf(purgeIds[0]); return { theaterId: purgeTheaterId, summary: purgeIds.length === 1 ? `보관 목표 영구 삭제 예약 「${titleOf(purgeIds[0]!)}」` : `보관 목표 ${purgeIds.length}개 영구 삭제 예약`, view: "objectives", gesture: "press", ...listAt(purgeTheaterId) }; }
        if (action === "merge") { const into = typeof args.into === "string" ? args.into : ""; const mergeTheaterId = theaterOf(into); return { theaterId: mergeTheaterId, summary: `목표 ${stringIds(args.from).length}개를 「${titleOf(into)}」에 합침`, view: "objective", path: into, gesture: "press", ...rowAt(into || undefined, mergeTheaterId) }; }
        if (action === "restore") { const restoreIds = stringIds(args.objectiveIds); const restoreTheaterId = theaterOf(restoreIds[0]); return { theaterId: restoreTheaterId, summary: restoreIds.length === 1 ? `목표 되돌림 「${titleOf(restoreIds[0]!)}」` : `목표 ${restoreIds.length}개 되돌림`, view: "objectives", gesture: "press", ...(restoreIds.length === 1 ? rowAt(restoreIds[0], restoreTheaterId) : listAt(restoreTheaterId)) }; }
        // 읽기 — 목표 목록류(목록·확인 필요·진행 중·이력)면 묶음 머리.
        return { theaterId, summary: action === "search" ? `보드 검색 「${short(typeof args.query === "string" ? args.query : "")}」` : "목표 목록 봄", view: "objectives", ...listAt(theaterId) };
      },
    },
    execute: async (raw, context) => {
      const caller: BoardCaller | undefined = bound ?? context.caller;
      const parsed = listTool.parse(raw, filterOf(caller));
      if (!parsed.ok) return refusal(parsed);
      const call = parsed.call as ListCall;
      try {
        if (call.action === "remove" || call.action === "archive" || call.action === "merge" || call.action === "restore" || call.action === "purge") {
          // 정리는 에이전트 Objective 이나 사령관이 한다 — 누가 지웠는지가 사람의 보드에 남아야 한다. 사령관은 자기 Theater 목표만 정리한다.
          if (caller?.kind !== "objectiveRecord" && caller?.kind !== "commodore") return refuse("objectiveRecord_caller_required");
          if (bound && call.action !== "purge") for (const id of call.action === "merge" ? [call.into, ...call.from] : call.objectiveIds) scoped(id);
          if (!spend(tidyBudget, callerKey(caller), MAX_TIDY_PER_TURN)) return refuse("budget_exceeded", { limit: MAX_TIDY_PER_TURN, hint: hints.budget_exceeded });
          if (call.action === "purge") return await purgeObjectives(call.objectiveIds, caller);
          const actor = (why?: string) => ({ ...(caller.kind === "commodore" ? { objectiveId: `${COMMODORE_TIDY_PREFIX}${caller.commodoreId}`, title: null } : { objectiveId: caller.objectiveId, title: ctx.objectiveRecords.get(caller.objectiveId)?.title ?? null }), ...(why ? { reason: why } : {}) });
          // 후속으로 태어난 목표면 원본의 배치 표시(생성됨·삭제됨)가 이 목표의 지운 표시에서 나온다 — 바뀐 목표마다 원본을 다시 방송한다.
          const touched = (changed: readonly string[]) => { for (const id of changed) launch.followupTargetChanged(id); };
          if (call.action === "remove" || call.action === "archive") {
            const targets = [...new Set(call.objectiveIds)].map(scoped);
            const refusals = targets.flatMap((found) => {
              const reason = caller.kind === "objectiveRecord" && roleIn(found, caller) ? "own_objective"
                : caller.kind === "objectiveRecord" && found.commodoreId !== ownerOfCaller(caller) ? "other_theater" : null;
              return reason ? [{ objectiveId: found.id, reason, ...(hints[reason] ? { hint: hints[reason] } : {}) }] : [];
            });
            if (refusals.length) return refuse("tidy_refused", { refusals });
            const archived: string[] = [], deleted: string[] = [];
            for (const found of targets) { const result = await launch.archive(found.id); (result.deleted ? deleted : archived).push(found.id); }
            return text({ ok: true, removed: targets.map((found) => found.id), archived, deleted });
          }
          if (call.action === "merge") { const target = store.tidyMerge(call.into, call.from, actor(call.reason)); touched(call.from); return text({ ok: true, objectiveId: target.id, merged: call.from, criteria: target.criteria.length }); }
          // 되돌리기도 지우기·합치기처럼 전부 받을 수 있을 때만 바꾼다 — 일부만 되돌린 채 오류로 끝나지 않게.
          const restoreIds = [...new Set(call.objectiveIds)];
          const refusals = restoreIds.flatMap((id) => { const found = store.find(id); return !found ? [{ objectiveId: id, reason: "unknown_objective" }] : !found.archived && !found.removed ? [{ objectiveId: id, reason: "not_archived" }] : []; });
          if (refusals.length) return refuse("tidy_refused", { refusals });
          const restored: string[] = [];
          for (const id of restoreIds) restored.push((await launch.restore(id)).id);
          touched(restored);
          return text({ ok: true, restored });
        }
        // 사령관의 소유 UUID는 호출 인자로 바꿀 수 없다.
        const asked = "commodoreId" in call ? call.commodoreId : undefined;
        const commodoreId = bound?.commodoreId ?? asked ?? ownerOfCaller(caller);
        if (call.action !== "add") {
          if (!commodoreId) return refuse("commodore_required");
          return text(read(call, commodoreId, caller));
        }
        if (!commodoreId) return refuse("commodore_required");
        if (caller?.kind === "objectiveRecord" && !spend(addBudget, callerKey(caller), MAX_ADD_PER_TURN)) return refuse("budget_exceeded", { limit: MAX_ADD_PER_TURN, hint: hints.budget_exceeded });
        // 목표는 제목과 브리핑, 선택 기한으로 태어난다 — 달성 기준·임무는 지휘관의 구상이 제안한다. AI 생성 표시는 목표의 addedBy 로 남는다.
        const inherited = caller?.kind === "objectiveRecord" ? ctx.objectiveRecords.get(caller.objectiveId)?.theaterId : undefined;
        const specified = call.theaterId !== undefined;
        const owner = delegationId?.();
        const requestSource = owner ? { kind: "admiral" as const, delegationId: owner }
          : call.requestSource?.kind === "taskforce"
            ? { ...call.requestSource, taskforceId: resolveTaskforce(call.requestSource.taskforceId) }
            : call.requestSource;
        const objective = await launch.create({
          commodoreId, theaterId: call.theaterId ?? inherited ?? "", theaterIdSpecified: specified, title: call.title, requestSource, attachments: briefAttachments(call.attachmentIds), ...(call.criteria ? { criteria: newCriteria(call.criteria) } : {}), ...(call.note ? { note: call.note } : {}), ...(call.dueDate !== undefined ? { dueDate: call.dueDate } : {}),
          ...(caller?.kind === "objectiveRecord" ? { addedBy: caller.objectiveId } : caller?.kind === "commodore" ? { addedBy: caller } : {}),
        }, { language: language(caller), ...(actorOf(caller) ? { actor: actorOf(caller)! } : {}) });
        const kept = store.find(objective.id) ?? objective;
        return text({ ok: true, objectiveId: objective.id, stored: { title: kept.title, dueDate: kept.dueDate, requestSource: kept.requestSource, executionMode: kept.executionMode, ...(kept.note ? { note: storedText(kept.note) } : {}), ...(kept.executionMode === "voyage" ? { criteria: kept.criteria.length } : {}), ...(call.attachmentIds ? { attachments: kept.attachments } : {}) } });
      } catch (error) {
        if (error instanceof ObjectiveStoreError) return refuse(error.code, { ...(hints[error.code] ? { hint: hints[error.code] } : {}), ...error.details });
        return refuse("objectives_failed");
      }
    },
  }, boundFilter);

  const detail: ConsoleMcpTool = detailTool.plugin({
    surface: {
      panelId: "objectives",
      describe: (args) => {
        const action = typeof args.action === "string" ? args.action : null;
        if (!action || !(action in detailTool.actions)) return null;
        const found = typeof args.objectiveId === "string" ? store.find(args.objectiveId) : null;
        const theaterId = found?.theaterId ?? "";
        const at = { view: "objective", ...(found ? { path: found.id } : {}), ...rowAt(found?.id, theaterId) };
        const title = short(found?.title ?? "");
        if (action === "edit_due") return { theaterId, summary: `목표 기한 ${args.dueDate === null ? "해제" : "변경"} 「${title}」`, gesture: "press", ...at };
        if (detailTool.actions[action]?.kind === "write") return { theaterId, summary: `목표 ${DETAIL_WRITE_WORDS[action as DetailWriteAction] ?? "편집"} 「${title}」`, gesture: "press", ...at };
        return { theaterId, summary: action === "transcript" ? `세션 기록 봄 「${title}」` : action === "evidence" ? `증거 봄 「${title}」` : `목표 봄 「${title}」`, ...at };
      },
    },
    execute: async (raw, context) => {
      const caller: BoardCaller | undefined = bound ?? context.caller;
      const parsed = (bound ? sessionDetailTool : detailTool).parse(raw, filterOf(caller));
      if (!parsed.ok) return refusal(parsed);
      const call = parsed.call as DetailCall;
      if ((call.action === "member_add" || call.action === "promote" || call.action === "return" || call.action === "criteria_edit" || "direct" in call) && (!bound || context.caller || (context.commodoreId !== undefined && context.commodoreId !== bound.commodoreId))) {
        return refuse("permission_required");
      }
      try {
        const current = scoped(call.objectiveId);
        if (call.action === "read") return text(await detailRead(current, call.section, call.offset));
        if (call.action === "evidence") {
          // 동영상은 도구 응답에 실을 수 없다. 이 기계의 봉인본 경로를 주어 사령관이 장면을 뽑아 보게 한다.
          const sealed = store.sealedVideo(current.id, call.resultId);
          if (sealed) return text({ objectiveId: current.id, resultId: call.resultId, name: sealed.video.name, mediaType: sealed.video.mediaType, bytes: sealed.video.bytes, path: sealed.file, hint: "Read-only sealed copy. Extract frames to inspect it." });
          const { data, metadata } = await store.evidenceRead(current.id, call.resultId);
          // 비동기 파일 읽기 뒤에도 같은 Theater에 속한 결과인지 확인한다.
          scoped(current.id);
          const details = { objectiveId: current.id, resultId: call.resultId, name: metadata.name, mediaType: metadata.mediaType, bytes: metadata.bytes, sha256: metadata.sha256 };
          if (metadata.mediaType === "text/plain") {
            const content = data.toString("utf8"), offset = call.offset ?? 0;
            const slice = content.slice(offset, offset + 16_000);
            return text({ ...details, text: slice, offset, totalCharacters: content.length, nextOffset: offset + slice.length < content.length ? offset + slice.length : null });
          }
          return { ...text(details), content: [...text(details).content, { type: "image", data: data.toString("base64"), mimeType: metadata.mediaType }] };
        }
        if (call.action === "transcript") return text(await transcript(current, call, context.signal));
        const actor = actorOf(caller);
        if (!actor) return refuse("objectiveRecord_caller_required");
        if (caller?.kind === "objectiveRecord" && roleIn(current, caller)) return refuse("own_objective", { hint: hints.own_objective });
        const actions = createObjectiveActions(ctx, store, launch, actor);
        const ref = { objectiveId: current.id, language: language(caller) };
        if (call.action === "complete" && call.batchId !== undefined && call.followups === undefined) return refuse("invalid_arguments", { issues: [{ path: ["followups"], code: "invalid_type" }] });
        const result = await (async () => {
          switch (call.action) {
            case "member_add": {
              if (!call.memberModel && call.memberEffort) throw new ObjectiveStoreError("effort_requires_model");
              const choice = call.memberModel ? await modelCatalog.checkProposal({ model: call.memberModel, effort: call.memberEffort }, context.signal) : null;
              // 모델 확인 중 목표가 옮겨지거나 사람이 판단을 맡았을 수 있다.
              const board = scoped(current.id);
              const hold = board.personHolds.find(({ target }) => livePersonHold(board, target));
              if (hold) throw new ObjectiveStoreError("held_for_person", undefined, { target: hold.target, reason: hold.reason });
              if (board.archived || board.removed) throw new ObjectiveStoreError("objective_archived", undefined, { hint: "Restore first." });
              if (board.done) throw new ObjectiveStoreError("objective_done", undefined, { hint: "Reopen first." });
              if (board.awaitingReview) throw new ObjectiveStoreError("awaiting_review", undefined, { hint: board.executionMode === "swarm" ? "Steer or promote first." : board.executionMode === "voyage" ? "Finish Voyage review first." : "Extend first." });
              const { objective } = actions.memberAdd({ ...ref, member: {
                role: call.role, ...(call.context ? { brief: call.context } : {}), ...(choice ? { launch: { mode: "model", ...choice } } : {}),
              } });
              const memberId = objective.members.at(-1)!.id;
              const notice = await launch.notifyMemberAdded(board.id, memberId);
              return { objective, memberId, notice };
            }
            case "plan": return actions.plan({ ...ref, ...(call.context !== undefined ? { context: call.context } : {}), ...commanderCall(call, context.signal) });
            case "commence": return actions.commence({ ...ref, ...(call.context !== undefined ? { context: call.context } : {}), ...commanderCall(call, context.signal) });
            case "criteria_approve": return call.proposalId === "all" ? actions.approveAll(ref) : actions.approve({ ...ref, proposalId: call.proposalId });
            case "criteria_reject": return actions.reject({ ...ref, proposalId: call.proposalId });
            case "complete": return actions.complete({ ...ref, ...(call.followups ? { batchId: call.batchId, followups: call.followups } : {}) });
            case "reopen": return actions.complete({ ...ref, undone: true });
            case "steer": return actions.steer({ ...ref, ...(call.context !== undefined ? { context: call.context } : {}) });
            case "message": return actions.message({ ...ref, text: call.text, ...(call.memberId !== undefined ? { memberId: call.memberId } : {}) });
            case "stop": return actions.stop(ref);
            case "hand_off": return actions.handOff(ref);
            case "compact": return actions.compact(ref);
            case "extend": return actions.extend({ ...ref, context: call.context, direct: call.direct, ...(call.criteria ? { criteria: newCriteria(call.criteria) } : {}) });
            case "return": return actions.criteriaReturn({ ...ref, returns: call.returns });
            case "criteria_edit": {
              const change = (call.criteria ?? []).flatMap(({ criterionId, ...criterion }) => criterionId === undefined ? [] : [{ criterionId, ...criterion }]);
              const add = (call.criteria ?? []).flatMap(({ criterionId, ...criterion }) => criterionId === undefined ? [criterion] : []);
              return actions.criteriaChange({ ...ref, change: { ...(add.length ? { add } : {}), ...(change.length ? { change } : {}), ...(call.remove ? { remove: call.remove } : {}), reason: call.reason } });
            }
            case "promote": return actions.promote({ ...ref, criteria: newCriteria(call.criteria), ...(call.context !== undefined ? { context: call.context } : {}), ...(context.signal ? { signal: context.signal } : {}) });
            case "followup_retry": return actions.followupRetry({ ...ref, batchId: call.batchId, candidateId: call.candidateId });
            case "followup_abandon": return actions.followupAbandon({ ...ref, batchId: call.batchId, candidateId: call.candidateId });
            case "followup_discard": {
              // 진행 중의 후보는 모이기만 한다 — 버리기는 검토 대기(또는 완료 뒤)에 모인 후보 전체와 함께 판단한다.
              if (!followupsJudgeable(current)) throw new ObjectiveStoreError("not_in_review", undefined, { hint: FOLLOWUPS_AT_REVIEW_HINT });
              // 전부 버릴 수 있을 때만 버린다 — 일부만 버린 채 오류로 끝나지 않게, 저장소의 거절 사유를 먼저 본다.
              for (const { id: candidateId, rev } of call.followups) {
                const candidate = current.followups.find((entry) => entry.id === candidateId);
                if (!candidate) throw new ObjectiveStoreError("unknown_followup");
                if (candidate.state === "selected") throw new ObjectiveStoreError("followup_locked");
                if (candidate.state === "open" && candidate.rev !== rev) throw new ObjectiveStoreError("followup_changed");
              }
              let discarded = { objective: current };
              for (const { id: candidateId } of call.followups) discarded = await actions.followupDiscard({ ...ref, candidateId });
              return discarded;
            }
            case "edit_title": return actions.patch({ ...ref, patch: { title: call.title } });
            case "edit_brief": return call.attachmentIds
              ? actions.editBrief({ ...ref, brief: call.brief, attachments: briefAttachments(call.attachmentIds) })
              : actions.patch({ ...ref, patch: { note: call.brief } });
            case "edit_due": return actions.patch({ ...ref, patch: { dueDate: call.dueDate } });
            case "hand_to_person": return actions.handToPerson({ ...ref, target: call.target, reason: call.reason });
            case "consult_answer": {
              if (caller?.kind !== "commodore") throw new ObjectiveStoreError("permission_required");
              const answered = store.consultAnswer(current.id, { consultId: call.consultId, ...(call.answer !== undefined ? { answer: call.answer } : {}), by: caller });
              await launch.deliverConsultations(current.id);
              const shown = store.find(current.id) ?? answered.objective;
              return { objective: shown, consultId: answered.consultation.id, reply: shown.consultations.find((entry) => entry.id === answered.consultation.id)?.reply?.kind ?? "unanswered" };
            }
            case "decision_update": {
              if (caller?.kind !== "commodore") throw new ObjectiveStoreError("permission_required");
              const question = call.question;
              if (!question && !call.decisionId) throw new ObjectiveStoreError("invalid_decision");
              const updated = store.decisionUpdate(current.id, {
                ...(call.decisionId ? { decisionId: call.decisionId } : {}),
                ...(call.header ? { header: call.header } : {}),
                ...(question ? { question } : {}),
                answer: call.answer,
                ...(call.why ? { why: call.why } : {}),
                ...(call.consultId ? { consultId: call.consultId } : {}),
                ...(call.missionId ? { missionId: call.missionId } : {}),
                ...(call.memberId ? { memberId: call.memberId } : {}),
                by: caller,
              });
              const shown = store.find(current.id) ?? updated.objective;
              const covered = shown.consultations.some((entry) => entry.reply && entry.delivery === "pending" && (entry.reply.kind === "advice" || decisionsChangedForConsult(shown.decisions, entry)));
              if (!covered) await launch.notifyDecisions(current.id);
              return { objective: shown, decisionId: updated.decision.id };
            }
          }
        })();
        const { objective: updated, ...details } = result;
        const kept = store.find(updated.id);
        const stored = !kept ? undefined
          : call.action === "edit_title" ? { title: kept.title }
          : call.action === "edit_brief" ? { brief: storedText(kept.note), ...(call.attachmentIds ? { attachments: kept.attachments } : {}) }
          : call.action === "edit_due" ? { dueDate: kept.dueDate }
          // 기준을 세우거나 바꾼 응답은 지금 번호와 상태를 돌려준다. 남은 기준이 모두 봉인됐으면 곧바로 판정할 차례다.
          : call.action === "return" || call.action === "criteria_edit" || (kept.executionMode === "voyage" && (call.action === "promote" || call.action === "extend"))
            ? { criteria: kept.criteria.map((criterion, index) => ({ n: index + 1, id: criterion.id, text: criterion.text, state: criterion.returned ? "returned" : criterion.seal ? "sealed" : "open" })), awaitingReview: kept.awaitingReview }
          : undefined;
        const settle = kept && (call.action === "criteria_approve" || call.action === "criteria_reject") ? { action: call.action, advice: criteriaSettleAdvice(kept, (id) => launch.observeBoard(id), call.action === "criteria_reject") } : null;
        const echo = stored;
        return text({ ok: true, objectiveId: updated.id, ...details, ...(echo ? { stored: echo } : {}), ...(settle ? { group: settle.advice.group, next: settle.advice.next, hint: criteriaSettleHint(settle.advice, settle.action, !!bound) } : {}) });
      } catch (error) {
        if (error instanceof ObjectiveStoreError) return refuseAction(error, call.action, call.objectiveId);
        return refuse("objectives_failed");
      }
    },
  }, boundFilter);


  /** 목표·Theater·보관 위치를 전부 확인한 뒤에만 호스트의 유예를 시작한다. 기록 회수는 objectiveRecord:purged가 맡는다. */
  async function purgeObjectives(objectiveIds: readonly string[], caller: BoardCaller) {
    const host = ctx.objectiveRecords;
    if (!host.describe || !host.previewPurge || !host.purge) return refuse("objectiveRecord_lifecycle_unavailable");
    const targets = [...new Set(objectiveIds)];
    const refusals: { objectiveId: string; reason: string }[] = [];
    const archiveReason = (error: unknown) => {
      const code = error instanceof Error ? error.message : "";
      return /^[a-z_]{1,64}$/.test(code) ? code : "objectiveRecord_archive_failed";
    };
    for (const id of targets) {
      const found = store.find(id);
      const reason = !found ? "unknown_objective"
        : found.commodoreId !== ownerOfCaller(caller) ? "other_theater"
        : caller.kind === "objectiveRecord" && roleIn(found, caller) ? "own_objective"
        : null;
      if (reason) { refusals.push({ objectiveId: id, reason }); continue; }
      const description = host.describe(id);
      if (description?.location !== "archived" || description.rootObjectiveId !== id) {
        refusals.push({ objectiveId: id, reason: "not_archived" }); continue;
      }
      // 이미 삭제 유예 중이거나 호스트가 회복을 기다리는 대상도 쓰기 전에 전부 거절한다.
      try { host.previewPurge(id); }
      catch (error) { refusals.push({ objectiveId: id, reason: archiveReason(error) }); }
    }
    if (refusals.length) return refuse("tidy_refused", { refusals });
    const scheduled: { objectiveId: string; purgeId?: string; purgeAt?: number }[] = [];
    const warning = "Deletion is irreversible after the 10-second grace period. Restarting the Console cancels pending purges.";
    for (const id of targets) {
      try {
        // 한 건을 예약할 때마다 revision이 바뀐다 — 앞서 확인한 revision을 다음 건에 재사용하지 않는다.
        const receipt = await host.purge(host.previewPurge(id));
        scheduled.push({ objectiveId: id, purgeId: receipt.purgeId, purgeAt: receipt.purgeAt });
      } catch (error) {
        // 확인 뒤 다른 호출이 위치를 바꾼 경우, 이미 시작한 유예를 숨기거나 성공한 것처럼 답하지 않는다.
        return refuse("purge_failed", { scheduled, refusals: [{ objectiveId: id, reason: archiveReason(error) }], warning });
      }
    }
    return text({ ok: true, scheduled, warning });
  }

  /** plan·commence 에 넘긴 모델. 고르는 순서와 거절은 기동 서비스가 맡는다. */
  function commanderCall(call: Extract<DetailCall, { action: "plan" | "commence" }>, signal: AbortSignal | undefined) {
    const commander = call.commanderModel !== undefined || call.commanderEffort !== undefined
      ? { ...(call.commanderModel !== undefined ? { model: call.commanderModel } : {}), ...(call.commanderEffort !== undefined ? { effort: call.commanderEffort } : {}) }
      : undefined;
    return { ...(commander ? { commander } : {}), ...(signal ? { signal } : {}) };
  }

  /**
   * 목표 세션의 전사 — 지휘관 또는 구성원. Theater 경계는 호출 전에 scoped 가 지켰고, 소유(이 플러그인이 띄운 세션)는 호스트가 지킨다.
   * 진행 중인 일은 보드의 결과로 판단한다 — 전사는 목표가 판단을 기다릴 때(결정·정체·구성원 턴 실패·검토 대기)나
   * 일하는 세션이 없을 때(재시작 뒤 휴면 포함)만 연다. 일하는 중의 생각을 읽고 끼어드는 길을 닫는다.
   */
  async function transcript(objective: Objective, args: { readonly memberId?: string | undefined; readonly cursor?: string | undefined; readonly limit?: number | undefined }, signal: AbortSignal | undefined) {
    const member = args.memberId ? objective.members.find((candidate) => candidate.id === args.memberId) : null;
    if (args.memberId && !member) throw new ObjectiveStoreError("unknown_member");
    const waiting = inboxReasons(objective, { now: Date.now(), observe: (id) => launch.observeBoard(id) }).some((reason) => TRANSCRIPT_REASONS.has(reason));
    const state = sessions(objective);
    const working = [state.commander, ...state.members].some((session) => session.state === "running" || session.state === "background");
    if (working && !waiting) throw new ObjectiveStoreError("objective_working");
    if (!member && store.pending(objective.id)) throw new ObjectiveStoreError("not_started");
    const read = ctx.consoleControl?.transcript;
    if (!read) throw new ObjectiveStoreError("capability_unavailable");
    const objectiveId = member ? member.id : objective.id;
    const page = await read(objectiveId, { limit: args.limit ?? TRANSCRIPT_DEFAULT_LIMIT, ...(args.cursor ? { cursor: args.cursor } : { tail: true }) }, signal);
    if ("error" in page) throw new ObjectiveStoreError(page.error === "unknown_objectiveRecord" ? "session_unavailable" : page.error);
    const session = member ? { kind: "member", memberId: member.id, role: member.role } : { kind: "commander" };
    return { objectiveId: objective.id, session, source: page.source, latest: !args.cursor, entries: page.entries, nextCursor: page.nextCursor, truncated: page.truncated };
  }

  function read(args: Extract<ListCall, { action: "list" | "inbox" | "fleet" | "history" | "archived" | "search" }>, commodoreId: string, caller: BoardCaller | undefined) {
    if (args.action === "search") return searchObjectives(store.records(commodoreId), args);
    if (args.action === "archived") {
      if (!ctx.objectiveRecords.listArchived) throw new ObjectiveStoreError("objectiveRecord_lifecycle_unavailable");
      const snapshot = ctx.objectiveRecords.listArchived();
      const objectives = snapshot.entries.flatMap(({ objectiveRecord, location, archivedAt }) => {
        if (location !== "archived" || archivedAt === null || (args.archivedBefore !== undefined && archivedAt >= args.archivedBefore)) return [];
        const found = store.find(objectiveRecord.id);
        if (!found || found.commodoreId !== commodoreId) return [];
        return [{ id: found.id, objectiveId: found.id, title: found.title, archivedAt }];
      }).sort((a, b) => b.archivedAt - a.archivedAt || a.id.localeCompare(b.id));
      return consoleObjectivePage(objectives, { commodoreId, offset: args.offset, limit: args.limit });
    }
    const page = (rows: readonly ReturnType<typeof rowView>[], today?: string) => consoleObjectivePage(rows, { commodoreId, offset: args.offset, limit: args.limit, today });
    const supply = args.action === "history" ? store.all().filter((objective) => objective.commodoreId === commodoreId) : store.list(commodoreId);
    const board = supply.filter((objective) => !objective.removed);
    if (args.action === "inbox") {
      const now = Date.now();
      return page(board.flatMap((objective) => {
        const reasons = inboxReasons(objective, { now, ...(observeBoard ? { observe: observeBoard } : {}) });
        // awaits — 이유마다 누가 답할 차례인가. 사람에게 넘긴 항목은 personHolds 에 사유와 함께 선다.
        const holds = objective.personHolds.filter((hold) => livePersonHold(objective, hold.target) === hold);
        const stall = objectiveStallView(objective, observeBoard, stallNotices?.get(objective.id), now);
        return reasons.length ? [{ ...rowView(objective), reasons, awaits: inboxAwaits(objective, reasons), ...(holds.length ? { personHolds: holds } : {}), ...(stall ? { stall } : {}), boardUpdatedAt: objective.boardUpdatedAt, sessions: sessions(objective),
          criteriaProposals: objective.criteriaProposals,
          handoff: objective.handoff, ...(objective.swarmReport ? { swarmReport: objective.swarmReport } : {}), followups: objective.followups.filter((candidate) => candidate.state === "open"),
          followupBatches: objective.followupBatches.filter((batch) => batch.items.some((item) => item.state === "failed" || item.state === "confirming")),
        }] : [];
      }));
    }
    if (args.action === "fleet") return page(board.filter((objective) => !objective.done).flatMap((objective) => {
      const state = sessions(objective);
      const active = [state.commander, ...state.members].some((session) => ["running", "background", "awaiting"].includes(session.state));
      return objective.commenced || active ? [{ ...rowView(objective), planning: objective.planning, boardUpdatedAt: objective.boardUpdatedAt, sessions: state }] : [];
    }));
    if (args.action === "history") return page(board.filter((objective) => objective.done || objective.handoff || objective.extensions.length || (objective.actionCounts?.["hand-off"] ?? 0) > 0)
      .sort((a, b) => (b.boardUpdatedAt ?? b.createdAt) - (a.boardUpdatedAt ?? a.createdAt)).map(historyView));
    const today = new Date().toISOString().slice(0, 10);
    const objectives = store.list(commodoreId).filter((objective) => {
      const filter = args.action === "list" ? args.filter : undefined;
      if (filter !== "all" && objective.removed) return false;
      if (filter === "today") return objective.today && !objective.done;
      if (filter === "due") return !!objective.dueDate && !objective.done;
      // 모두 — 완료한 목표와 지우거나 합친 목표까지. 필터가 없으면 끝나지 않은 목표만이다.
      if (filter === "all") return true;
      return !objective.done;
    });
    // 부른 세션이 목록에 목표로 서 있으면 그 줄을 self 로 가리킨다.
    const self = caller?.kind === "objectiveRecord" ? caller.objectiveId : null;
    return page(objectives.map((objective) => (objective.id === self ? { ...rowView(objective), self: true } : rowView(objective))), today);
  }

  if (bound) {
    return sessionGroups.map(({ name, spec }) => ({ ...spec.plugin({
      surface: {
        panelId: "objectives",
        describe: (args) => {
          if (args.action === "edit" || args.action === "member_add" || args.action === "promote" || args.action === "return" || args.action === "criteria_edit") {
            const found = typeof args.objectiveId === "string" ? store.find(args.objectiveId) : null;
            const theaterId = found?.theaterId ?? "";
            const label = args.action === "edit" ? "목표 편집" : args.action === "member_add" ? "구성원 추가" : args.action === "return" ? "기준 돌려보냄" : args.action === "criteria_edit" ? "기준 변경" : "항해로 승격";
            return { theaterId, summary: `${label} 「${short(found?.title ?? "")}」`, gesture: "press", view: "objective", ...(found ? { path: found.id } : {}), ...rowAt(found?.id, theaterId) };
          }
          return list.surface?.describe?.(args) ?? detail.surface?.describe?.(args) ?? null;
        },
      },
      execute: async (raw, context) => {
        const fields = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
        const action = fields.action;
        if (typeof action !== "string" || !Object.hasOwn(spec.actions, action)) {
          return refuse("invalid_arguments", { issues: [{ path: ["action"], code: action === undefined ? "invalid_type" : "invalid_value" }] });
        }
        if (Object.hasOwn(standingActions, action)) {
          if (context.caller || (context.commodoreId !== undefined && context.commodoreId !== bound.commodoreId)) return refuse("permission_required");
          const parsed = spec.parse(raw, boundFilter);
          if (!parsed.ok) return refusal(parsed);
          try {
            let standingCall = parsed.call as ConsoleToolCall<typeof standingActions>;
            if (standingCall.action === "standing_save" && standingCall.person && TASKFORCE_SHORT_REF.test(standingCall.person.source)) {
              standingCall = {
                ...standingCall,
                person: { ...standingCall.person, source: resolveTaskforce(standingCall.person.source) },
              };
            }
            return text(store.manageStanding(bound.commodoreId, standingCall, isPersonSource));
          } catch (error) {
            if (error instanceof StandingError) return refuse(error.message);
            if (error instanceof ObjectiveStoreError) return refuse(error.code, { ...(hints[error.code] ? { hint: hints[error.code] } : {}), ...error.details });
            return refuse("standing_unavailable");
          }
        }
        if (action === "search" && fields.query === undefined && fields.status !== undefined) {
          if (context.caller || (context.commodoreId !== undefined && context.commodoreId !== bound.commodoreId)) return refuse("permission_required");
          const parsed = statusSearchInput.safeParse(raw);
          if (!parsed.success) return refusal({ error: "invalid_arguments", issues: inputIssues(parsed.error.issues) });
          return text(searchObjectives(store.records(bound.commodoreId), { ...parsed.data, query: "" }));
        }
        if (action === "list") return executeSessionList(raw, context);
        if (action === "edit") return executeSessionEdit(raw, context);
        return (Object.hasOwn(sessionDetailActions, action) ? detail : list).execute(raw, context);
      },
    }, boundFilter), name }));
  }
  return [list, detail];

  /** 세션 목록 — view 입력으로 보드를 고른다. archivedBefore는 archived 보드에서만 받는다. */
  async function executeSessionList(raw: unknown, context: Parameters<ConsoleMcpTool["execute"]>[1]) {
    const record = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const { action: _action, ...rest } = record;
    const parsed = sessionListInput.safeParse(rest);
    if (!parsed.success) return refusal({ error: "invalid_arguments", issues: inputIssues(parsed.error.issues) });
    const call = parsed.data;
    if (call.archivedBefore !== undefined && call.view !== "archived") {
      return refuse("invalid_arguments", { issues: [{ path: ["archivedBefore"], code: "invalid_value" }] });
    }
    const caller: BoardCaller | undefined = bound ?? context.caller;
    const commodoreId = bound?.commodoreId ?? ownerOfCaller(caller);
    if (!commodoreId) return refuse("commodore_required");
    const { offset, limit, archivedBefore } = call;
    const base = { ...(offset !== undefined ? { offset } : {}), ...(limit !== undefined ? { limit } : {}) };
    const view = call.view;
    const mapped = view === undefined ? { action: "list" as const, ...base }
      : view === "archived" ? { action: "archived" as const, ...base, ...(archivedBefore !== undefined ? { archivedBefore } : {}) }
      : view === "today" || view === "due" || view === "all" ? { action: "list" as const, ...base, filter: view }
      : { action: view, ...base };
    return text(read(mapped, commodoreId, caller));
  }

  /** 세션 편집 — 제목·브리핑·기한·지휘관 모델 중 적어도 하나를 바꾼다. dueDate null은 기한을 지운다. */
  async function executeSessionEdit(raw: unknown, context: Parameters<ConsoleMcpTool["execute"]>[1]) {
    const record = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const { action: _action, ...rest } = record;
    const parsed = sessionEditInput.safeParse(rest);
    if (!parsed.success) return refusal({ error: "invalid_arguments", issues: inputIssues(parsed.error.issues) });
    const call = parsed.data;
    try {
      const current = scoped(call.objectiveId);
      const caller: BoardCaller | undefined = bound ?? context.caller;
      const actor = actorOf(caller);
      if (!actor) return refuse("objectiveRecord_caller_required");
      if (caller?.kind === "objectiveRecord" && roleIn(current, caller)) return refuse("own_objective", { hint: hints.own_objective });
      const { title, brief, dueDate, attachmentIds, commanderModel, commanderEffort } = call;
      if (title === undefined && brief === undefined && dueDate === undefined && commanderModel === undefined && commanderEffort === undefined) {
        return refuse("invalid_arguments", { issues: [{ path: [], code: "custom" }], hint: "Provide title, brief, dueDate, commanderModel or commanderEffort." });
      }
      if (attachmentIds !== undefined && brief === undefined) {
        return refuse("invalid_arguments", { issues: [{ path: ["attachmentIds"], code: "invalid_type" }], hint: "attachmentIds copies images with a new brief; give brief." });
      }
      // 세션이 없으면 모델·강도만 거절한다. 제목·브리핑·기한은 그대로 고친다. 이 힌트는 이 거절에만 붙인다.
      if ((commanderModel !== undefined || commanderEffort !== undefined) && store.pending(current.id) && !ctx.objectiveRecords.get(current.id)) {
        throw new ObjectiveStoreError("not_started", undefined, { hint: NO_COMMANDER_SESSION_HINT });
      }
      // 기한은 바쁠 때 patch가 거절한다 — 브리핑·모델을 먼저 쓰고 뒤집지 않게 여기서 같은 거절로 막는다.
      if (dueDate !== undefined && launch.busy(current.id)) return refuse("objective_busy");
      const resolvedAttachments = attachmentIds ? briefAttachments(attachmentIds) : undefined;
      // 쓰기 전에 후보로 확인한다. 사람이 설정에 명시한 지휘관 모델도 목표별로 변경할 수 있다.
      const commanderPreset = commanderModel !== undefined || commanderEffort !== undefined
        ? await checkedCommanderEdit(current.id, commanderModel, commanderEffort, context.signal)
        : undefined;
      const actions = createObjectiveActions(ctx, store, launch, actor);
      const ref = { objectiveId: current.id, language: language(caller) };
      const patch = { ...(title !== undefined ? { title } : {}), ...(dueDate !== undefined ? { dueDate } : {}) };
      const boardChanged = brief !== undefined || title !== undefined || dueDate !== undefined;
      // 모델 거절이 제목·브리핑을 먼저 남기지 않게, 좌표를 먼저 고친다.
      let result = commanderPreset
        ? await actions.patch({ ...ref, patch: { launch: commanderPreset } })
        : { objective: current };
      if (boardChanged) {
        result = brief !== undefined
          ? await (async () => {
            const first = resolvedAttachments
              ? await actions.editBrief({ ...ref, brief, attachments: resolvedAttachments })
              : await actions.patch({ ...ref, patch: { note: brief } });
            if (Object.keys(patch).length === 0) return first;
            return actions.patch({ ...ref, patch });
          })()
          : await actions.patch({ ...ref, patch });
      }
      const { objective: updated, ...details } = result;
      const kept = store.find(updated.id);
      const commanderNext = kept?.commander.next;
      const scheduled = commanderPreset && commanderNext && !commanderNext.failed
        ? { commanderModel: commanderNext.model, ...(commanderNext.effort ? { commanderEffort: commanderNext.effort } : {}) }
        : undefined;
      const storedFields = !kept ? undefined : {
        ...(title !== undefined ? { title: kept.title } : {}),
        ...(brief !== undefined ? { brief: storedText(kept.note), ...(attachmentIds ? { attachments: kept.attachments } : {}) } : {}),
        ...(dueDate !== undefined ? { dueDate: kept.dueDate } : {}),
        ...(commanderPreset && !scheduled ? { commanderModel: kept.commander.model, ...(kept.commander.effort ? { commanderEffort: kept.commander.effort } : {}) } : {}),
      };
      const stored = storedFields && Object.keys(storedFields).length > 0 ? storedFields : undefined;
      return text({ ok: true, objectiveId: updated.id, ...details, ...(stored ? { stored } : {}), ...(scheduled ? { scheduled } : {}) });
    } catch (error) {
      if (error instanceof ObjectiveStoreError) return refuseAction(error, "edit", call.objectiveId);
      return refuse("objectives_failed");
    }
  }

  /** 편집이 고른 지휘관 — 지금(또는 예약된) 모델에 강도를 얹을 수 있고, 후보와 실행 카탈로그로 확인한다. */
  async function checkedCommanderEdit(objectiveId: string, model: string | undefined, effort: string | undefined, signal: AbortSignal | undefined) {
    const pendingCommander = store.pending(objectiveId);
    const commander = store.find(objectiveId)?.commander;
    const commanderNext = commander?.next;
    const activeNext = commanderNext && !commanderNext.failed ? commanderNext : undefined;
    const currentModel = pendingCommander?.model ?? activeNext?.model ?? commander?.model;
    const currentEffort = pendingCommander?.effort ?? (activeNext ? activeNext.effort : commander?.effort);
    if (model === undefined && !currentModel) throw new ObjectiveStoreError("commander_model_required", undefined, { hint: "No current model; provide commanderModel." });
    const nextEffort = effort ?? currentEffort;
    const checked = await modelCatalog.checkCommander({ model: model ?? currentModel!, ...(nextEffort ? { effort: nextEffort } : {}) }, signal);
    return { model: checked.model, ...(checked.effort ? { effort: checked.effort } : {}) };
  }
}
