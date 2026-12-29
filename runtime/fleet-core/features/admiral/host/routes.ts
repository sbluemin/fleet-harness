import { createSendReceipts, ReceiptConflict, receiptQuery } from "../../execution/host/send-receipts.js";
import { SEND_RECEIPT_PATH } from "@fleet-console/protocol/features/execution/shared/send-receipt";
import type http from "node:http";
import { MAX_COMMODORE_MESSAGE_IMAGES } from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";
import { messageReferencesSchema } from "../../commodore/host/message-references.js";
import { computerReferenceAllowed } from "../../execution/host/composer-tools.js";
import { resolveAdmiralMessage, type AdmiralReferencePorts } from "./references.js";
import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";
import type { HttpPort, HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import {
  ADMIRAL_API_PATHS,
  ADMIRAL_REPORT_LEVELS,
  IDENTITY_TONES,
  type AdmiralStylePatch,
  type AdmiralTaskHistoryPage,
  isTaskVisibleByDefault,
  MAX_ADMIRAL_TRANSCRIPT_PAGE,
  MAX_ADMIRAL_TRANSCRIPT_TEXT,
  WORLD_ADMIRAL_CAPES,
  WORLD_ADMIRAL_HATS,
  WORLD_ADMIRAL_TRAILS,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { requiredWorldStamps } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { AGENT_EFFORTS } from "@fleet-console/protocol/features/models/shared/models";
import { isExperimentModelId } from "@fleet-console/protocol/features/settings/shared/experiments";
import { z } from "zod";
import { decisionAnswersSchema } from "../../commodore/host/schemas/questions.js";
import { isClearedTask } from "./memory-search.js";
import { searchAdmiralTasks } from "./tasks.js";
import { AdmiralRefusal } from "./refusal.js";
import type { AdmiralRuntime } from "./runtime.js";
import type { AdmiralStore } from "./store.js";

export interface AdmiralRoute {
  readonly path: string;
  readonly handler: RouteHandler;
  readonly catalog: readonly ApiCatalogEntry[];
}

export interface AdmiralRoutesDeps extends AdmiralReferencePorts {
  readonly worldStampCount?: (() => number) | undefined;
  readonly sendReceiptsFile: string;
  readonly store: AdmiralStore;
  readonly runtime: AdmiralRuntime;
  readonly http: HttpPort;
  readonly security: HttpSecurityPort;
}

const languageSchema = z.enum(["en", "ko"]).optional();

const stateSchema = z.object({ language: languageSchema }).strict();
const transcriptSchema = z.object({
  reportsOnly: z.boolean().optional(),
  taskId: z.string().min(1).max(128).optional(),
  limit: z.number().int().min(1).max(MAX_ADMIRAL_TRANSCRIPT_PAGE).optional(),
  before: z.number().int().min(1).optional(),
}).strict();
const messageSchema = z.object({
  receiptKey: z.uuid().optional(),
  references: messageReferencesSchema.optional(),
  attachmentIds: z.array(z.uuid()).max(MAX_COMMODORE_MESSAGE_IMAGES).optional(),
  reportRef: z.object({
    seq: z.number().int().positive(),
    delegationId: z.string().min(1).max(128),
  }).strict().optional(),
  text: z.string().trim().min(1).max(MAX_ADMIRAL_TRANSCRIPT_TEXT),
  language: languageSchema,
  plan: z.literal(true).optional(),
}).strict();
const idSchema = z.string().min(1).max(128);
const taskIdSchema = z.object({ taskId: idSchema }).strict();
const planEditSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), commodoreId: idSchema.optional(), taskforceId: idSchema.optional() }).strict(),
  z.object({ op: z.literal("drop"), shipId: idSchema }).strict(),
  z.object({ op: z.literal("hold"), shipId: idSchema }).strict(),
  z.object({ op: z.literal("recall"), shipId: idSchema }).strict(),
  z.object({ op: z.literal("wave"), shipId: idSchema, wave: z.number().int().min(1).max(99) }).strict(),
  z.object({ op: z.literal("assign"), shipId: idSchema, commodoreId: idSchema.optional(), taskforceId: idSchema.optional() }).strict(),
  z.object({ op: z.literal("option"), proposalId: idSchema, optionId: idSchema }).strict(),
]);
/** 갑판에서 사령관 한 명에게 하는 말. */
const MAX_DECK_WORDS = 2_000;
const revSchema = z.number().int().nonnegative();
const coordinatesSchema = z.object({
  model: z.string().refine(isExperimentModelId).nullable(),
  effort: z.enum(AGENT_EFFORTS).nullable(),
  speed: z.enum(["standard", "fast", "ultrafast"]).optional(),
}).strict();
const routineToggleSchema = z.object({
  routineId: z.string().min(1).max(128),
  enabled: z.boolean(),
}).strict();
const routineRemoveSchema = z.object({
  routineId: z.string().min(1).max(128),
}).strict();
const styleUpdateSchema = z.object({
  tone: z.enum(IDENTITY_TONES).optional(),
  hat: z.enum(WORLD_ADMIRAL_HATS).optional(),
  cape: z.enum(WORLD_ADMIRAL_CAPES).optional(),
  trail: z.enum(WORLD_ADMIRAL_TRAILS).optional(),
  ifUnset: z.boolean().optional(),
}).strict().refine(
  (data) => data.tone !== undefined || data.hat !== undefined || data.cape !== undefined || data.trail !== undefined,
  { message: "at least one style field is required" },
);
const emptySchema = z.object({}).strict();

function routeErrorStatus(code: string): number {
  if (["one_target_required", "invalid_arguments", "ship_set_aside", "plan_text_too_long", "invalid_request", "invalid_routine", "invalid_answers", "invalid_context_reference", "objective_owner_mismatch"].includes(code)) return 400;
  if (code === "attachment_not_found" || code === "unknown_report") return 404;
  if (code === "attachment_limit" || code === "attachment_budget_exceeded") return 413;
  if (code === "attachments_unavailable" || code === "admiral_stopping") return 409;
  if (code === "admiral_disabled") return 403;
  if (["unknown_question", "unknown_plan", "unknown_ship", "unknown_move", "unknown_approval", "unknown_task", "unknown_operation", "unknown_theater", "unknown_routine", "unknown_delegation", "unknown_ask", "unknown_commodore", "unknown_taskforce", "unknown_objective", "plugin_not_found"].includes(code)) return 404;
  if (["too_many_pending_questions", "commodore_questions_unavailable", "plan_changed", "proposal_expired", "plan_empty", "plan_goal_open", "not_on_deck", "already_on_deck", "nothing_to_undo", "operation_not_held", "ship_not_waiting", "approval_being_revised", "machine_disconnected", "approval_pending", "invalid_retry", "already_retried", "invalid_scope_change", "delegation_limit",
    "attachment_not_available", "commodore_unavailable", "taskforce_empty", "taskforce_unavailable", "ask_withdrawn", "ask_already_answered", "routine_paused_by_person", "routine_limit", "routine_name_taken"].includes(code)) return 409;
  return 500;
}

export function createAdmiralRoutes(deps: AdmiralRoutesDeps): readonly AdmiralRoute[] {
  const receipts = createSendReceipts(deps.sendReceiptsFile, "admiral");
  const post = <S extends z.ZodTypeAny>(
    routePath: string,
    summary: string,
    schema: S,
    run: (body: z.output<S>, req: http.IncomingMessage) => Promise<unknown> | unknown,
  ): AdmiralRoute => {
    const handler: RouteHandler = async ({ req, res, pathname }) => {
      if (pathname !== routePath) return false;
      if (req.method !== "POST") {
        deps.http.writeJson(res, 405, { error: "method_not_allowed" });
        return true;
      }
      if (!deps.security.isTerminalAuthorized(req)) {
        deps.http.writeJson(res, 401, { error: "unauthorized" });
        return true;
      }
      const raw = await deps.http.readJsonBody<unknown>(req);
      const parsed = schema.safeParse(raw ?? {});
      if (!parsed.success) {
        deps.http.writeJson(res, 400, { error: "invalid_request" });
        return true;
      }
      try {
        const result = routePath === ADMIRAL_API_PATHS.message || routePath === ADMIRAL_API_PATHS.planSay
          ? await receipts.send(req, routePath, parsed.data, () => run(parsed.data, req),
              error => error instanceof Error && routeErrorStatus(error.message) < 500)
          : await run(parsed.data, req);
        deps.http.writeJson(res, 200, result ?? { ok: true });
      } catch (error) {
        const code = error instanceof Error ? error.message : "admiral_failed";
        const status = error instanceof ReceiptConflict ? 409 : routeErrorStatus(code);
        deps.http.writeJson(res, status, status === 500 ? { error: "admiral_failed" }
          : { ...(error instanceof AdmiralRefusal ? error.details : {}), error: code });
      }
      return true;
    };
    return {
      path: routePath,
      handler,
      catalog: [
        {
          method: "POST",
          path: routePath,
          summary,
          category: "Admiral",
          gate: "origin-write",
          transport: "http",
        },
      ],
    };
  };

  const imageQuery = z.object({ messageId: z.uuid(), attachmentId: z.uuid() }).strict();
  const path = ADMIRAL_API_PATHS.attachment;
  const stylePath = ADMIRAL_API_PATHS.style;
  return [
    {
      path: stylePath,
      catalog: [
        { method: "GET", path: stylePath, summary: "Read shared Admiral avatar style persisted in admiral/state.json.", category: "Admiral", gate: "origin-strict", transport: "http" },
        { method: "POST", path: stylePath, summary: "Update shared Admiral avatar style in admiral/state.json and broadcast live SSE sync.", category: "Admiral", gate: "origin-write", transport: "http" },
      ],
      handler: async ({ req, res, pathname }) => {
        if (pathname !== stylePath) return false;
        const reject = (status: number, error: string) => {
          deps.http.writeJson(res, status, { error });
          return true;
        };
        if (req.method !== "GET" && req.method !== "POST") return reject(405, "method_not_allowed");
        if (!deps.security.isTerminalAuthorized(req)) return reject(401, "unauthorized");
        if (req.method === "GET") {
          deps.http.writeJson(res, 200, deps.runtime.readStyle());
          return true;
        }
        const raw = await deps.http.readJsonBody<unknown>(req);
        const parsed = styleUpdateSchema.safeParse(raw ?? {});
        if (!parsed.success) return reject(400, "invalid_request");
        const { ifUnset, tone, hat, cape, trail } = parsed.data;
        // 기존 이관과 다른 칸을 바꾸는 동안은 이미 착용한 보상을 유지한다.
        if (!ifUnset && deps.worldStampCount) {
          const current = deps.runtime.readStyle().style;
          const count = deps.worldStampCount();
          if ((hat && hat !== current.hat && requiredWorldStamps(hat) > count)
            || (cape && cape !== current.cape && requiredWorldStamps(cape) > count)
            || (trail && trail !== current.trail && requiredWorldStamps(trail) > count)) {
            return reject(409, "collection_locked");
          }
        }
        const patch: AdmiralStylePatch = {
          ...(tone !== undefined ? { tone } : {}),
          ...(hat !== undefined ? { hat } : {}),
          ...(cape !== undefined ? { cape } : {}),
          ...(trail !== undefined ? { trail } : {}),
        };
        try {
          deps.http.writeJson(res, 200, deps.runtime.setStyle(patch, ifUnset ? { ifUnset: true } : undefined));
        } catch (error) {
          const code = error instanceof Error ? error.message : "admiral_failed";
          const status = routeErrorStatus(code);
          deps.http.writeJson(res, status, { error: status === 500 ? "admiral_failed" : code });
        }
        return true;
      },
    },
    {
      path,
      catalog: [{ method: "GET", path, summary: "Read a preserved Admiral message image.", category: "Admiral", gate: "origin-strict", transport: "http" }],
      handler: ({ req, res, pathname }) => {
        if (pathname !== path) return false;
        const reject = (status: number, error: string) => {
          deps.http.writeJson(res, status, { error });
          return true;
        };
        if (req.method !== "GET") return reject(405, "method_not_allowed");
        if (!deps.security.isTerminalAuthorized(req)) return reject(401, "unauthorized");
        const query = imageQuery.safeParse(Object.fromEntries(new URL(req.url ?? "/", "http://localhost").searchParams));
        if (!query.success) return reject(400, "invalid_request");
        const image = deps.store.images.read("admiral", query.data.messageId, query.data.attachmentId);
        if (!image) return reject(404, "attachment_not_found");
        res.writeHead(200, { "Content-Type": image.mime, "Content-Length": image.bytes.byteLength, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
        res.end(image.bytes);
        return true;
      },
    },
    post(
      ADMIRAL_API_PATHS.state,
      "Read Admiral state, star 4-state, delegation ledger, activity rail, and Commodore sidebar summaries.",
      stateSchema,
      ({ language }) => {
        if (language) deps.runtime.setLanguage(language);
        return deps.runtime.stateView();
      },
    ),
    post(
      ADMIRAL_API_PATHS.taskHistory,
      "Search settled Admiral tasks outside the active list.",
      z.union([
        z.object({ query: z.string().trim().min(1).max(200), offset: z.number().int().nonnegative().optional() }).strict(),
        z.object({ delegationId: z.string().min(1).max(128) }).strict(),
      ]),
      (input): AdmiralTaskHistoryPage => {
        const state = deps.store.readState();
        const delegations = deps.store.listDelegations();
        const byId = new Map(delegations.map((item) => [item.id, item]));
        const now = Date.now();
        const history = deps.store.listTasks().filter((task) =>
          !isTaskVisibleByDefault(task, now) && !isClearedTask(task, byId, state));
        const matches = "query" in input
          ? searchAdmiralTasks(history, delegations, input.query)
          : history.filter((task) => task.delegationIds.includes(input.delegationId));
        const offset = "query" in input ? input.offset ?? 0 : 0;
        const tasks = matches.slice(offset, offset + 20);
        const ids = new Set(tasks.flatMap((item) => item.delegationIds));
        const next = offset + tasks.length;
        return {
          tasks,
          delegations: deps.runtime.projectDelegations(delegations.filter((item) => ids.has(item.id))),
          ...(next < matches.length ? { nextOffset: next } : {}),
        };
      },
    ),
    post(
      ADMIRAL_API_PATHS.transcript,
      "Read paginated persistent Admiral conversation transcript.",
      transcriptSchema,
      (query) => deps.store.transcriptRead(query),
    ),
    post(`/api/v1/admiral/${SEND_RECEIPT_PATH}`, "Reserve or check one Admiral message without delivering it.", receiptQuery, receipts.query),
    post(
      ADMIRAL_API_PATHS.message,
      "Send the person's message to Admiral with an optional report reference, images and inline references to operations, Commodores, their Objectives, installed plugins, tools or default-space tabs.",
      messageSchema,
      async ({ text, language, references = [], attachmentIds, plan, reportRef }, req) => {
        if (references.some((ref) => typeof ref !== "string" && ref.kind === "tool" && ref.id === "computer")) {
          if (!await computerReferenceAllowed(deps.composerTools, req)) throw new Error("invalid_context_reference");
        }
        const message = resolveAdmiralMessage(deps, text, references);
        return deps.runtime.sendMessage(message.text, language, message.references, attachmentIds, plan, reportRef);
      },
    ),
    post(
      ADMIRAL_API_PATHS.answerAsk,
      "Answer exactly one live question linked to an Admiral delegation.",
      z.object({
        delegationId: z.string().min(1).max(128),
        askId: z.string().min(1).max(128),
        answers: decisionAnswersSchema.shape.answers,
      }).strict(),
      (input) => deps.runtime.answerAsk(input),
    ),
    post(
      ADMIRAL_API_PATHS.reportLevel,
      "Set Admiral's automatic delegation report level.",
      z.object({ reportLevel: z.enum(ADMIRAL_REPORT_LEVELS) }).strict(),
      ({ reportLevel }) => deps.runtime.setReportLevel(reportLevel),
    ),
    post(
      ADMIRAL_API_PATHS.coordinates,
      "Set or clear Admiral's model and effort coordinates.",
      coordinatesSchema,
      ({ model, effort, speed }) => {
        if ((model === null) !== (effort === null) || (model === null && speed !== undefined)) {
          throw new Error("invalid_request");
        }
        return deps.runtime.setCoordinates(
          model !== null && effort !== null ? { model, effort, ...(speed !== undefined ? { speed } : {}) } : null,
        );
      },
    ),
    post(
      ADMIRAL_API_PATHS.stop,
      "Stop Admiral's active turn without clearing transcript or delegations.",
      emptySchema,
      () => deps.runtime.stopTurn(),
    ),
    post(
      ADMIRAL_API_PATHS.clear,
      "Clear Admiral's conversation transcript and reset the live session context.",
      emptySchema,
      () => deps.runtime.clear(),
    ),
    post(
      ADMIRAL_API_PATHS.acknowledge,
      "Acknowledge Admiral's complete star state so it settles back to idle.",
      emptySchema,
      () => deps.runtime.acknowledge(),
    ),
    post(
      ADMIRAL_API_PATHS.routineToggle,
      "Enable or pause an Admiral routine as the person.",
      routineToggleSchema,
      ({ routineId, enabled }) => deps.runtime.toggleRoutine(routineId, enabled),
    ),
    post(
      ADMIRAL_API_PATHS.routineRemove,
      "Remove an Admiral routine as the person.",
      routineRemoveSchema,
      ({ routineId }) => deps.runtime.removeRoutine(routineId),
    ),
    post(
      ADMIRAL_API_PATHS.command,
      "Switch between asking before new delegations and full command.",
      z.object({ mode: z.enum(["ask", "full"]) }).strict(),
      ({ mode }) => deps.runtime.setCommand(mode),
    ),
    post(
      ADMIRAL_API_PATHS.approval,
      "Give Admiral the person's approval or refusal of a held delegation.",
      z.object({ id: idSchema, approve: z.boolean() }).strict(),
      ({ id, approve }) => deps.runtime.settleApproval(id, approve),
    ),
    post(
      ADMIRAL_API_PATHS.planEdit,
      "Edit the operation being planned, or take one of the proposed options.",
      z.object({ planId: idSchema, rev: revSchema, edit: planEditSchema }).strict(),
      (input) => deps.runtime.editPlan(input),
    ),
    post(
      ADMIRAL_API_PATHS.planSay,
      "Say something to one Commodore on the planning deck as the person. Stops any talk under way.",
      z.object({ receiptKey: z.uuid().optional(), planId: idSchema, commodoreId: idSchema, text: z.string().trim().min(1).max(MAX_DECK_WORDS), language: languageSchema }).strict(),
      ({ receiptKey: _key, ...input }) => deps.runtime.sayOnDeck(input),
    ),
    post(
      ADMIRAL_API_PATHS.planUndo,
      "Return the plan to before its last or a chosen move.",
      z.object({ planId: idSchema, moveId: idSchema.optional() }).strict(),
      (input) => deps.runtime.undoPlan(input),
    ),
    post(
      ADMIRAL_API_PATHS.planLaunch,
      "Launch the planned operation as the person. Refused when the plan changed since the given rev.",
      z.object({ planId: idSchema, rev: revSchema }).strict(),
      (input) => deps.runtime.launchPlan(input),
    ),
    post(
      ADMIRAL_API_PATHS.planClose,
      "Cancel the operation being planned without launching it.",
      z.object({ planId: idSchema }).strict(),
      ({ planId }) => deps.runtime.closePlan(planId),
    ),
    post(
      ADMIRAL_API_PATHS.retryQuestion,
      "Ask a Commodore again after a question went unanswered, as the person.",
      z.object({ questionId: idSchema }).strict(),
      ({ questionId }) => deps.runtime.retryQuestion(questionId),
    ),
    post(
      ADMIRAL_API_PATHS.advance,
      "Send the next wave of a paused operation.",
      taskIdSchema,
      ({ taskId }) => deps.runtime.advance(taskId),
    ),
    post(
      ADMIRAL_API_PATHS.recall,
      "Recall an operation: cancel undelivered work, stop only its own turns and drop later waves.",
      taskIdSchema,
      ({ taskId }) => deps.runtime.recall(taskId),
    ),
  ];
}
