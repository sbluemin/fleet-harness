import { sameObjectiveLaunchSource } from "../../objectives/shared/records/launch-source.js";
import { randomUUID } from "node:crypto";
import { sanitizeLaunchPrompt } from "@fleet-console/agent-runtime/fleet";
import type { ObjectiveRecord } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type { ConsoleCaller, ConsoleActionInput, ConsoleActionResult, ConsoleActivity, ConsoleCoordinates, ConsoleCoordinatesResult, ConsoleObjectiveObservation, ConsoleTranscriptPage, ConsoleTurnEnd } from "@fleet-console/protocol/features/execution/shared/control";
import { z } from "zod";

const callerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("objectiveRecord"), objectiveId: z.string().min(1).max(128) }).strict(),
  z.object({ kind: z.literal("plugin"), pluginId: z.string().min(1).max(128) }).strict(),
]);
const sameCaller = (a: ConsoleCaller, b: ConsoleCaller) => a.kind === "objectiveRecord" && b.kind === "objectiveRecord"
  ? a.objectiveId === b.objectiveId : a.kind === "plugin" && b.kind === "plugin" && a.pluginId === b.pluginId;
const actionObjectSchema = z.object({
  kind: z.enum(["launch", "send", "interrupt"]),
  commodoreId: z.string().min(1).max(128).optional(),
  theaterId: z.string().min(1).max(128).optional(), objectiveId: z.string().min(1).max(128).optional(),
  // send 는 첨부가 있으면 빈 문면도 받는다(자식은 첨부 지시 줄만 받는다). 그 밖의 빈 문면은 아래 `empty_prompt`가 거절한다.
  text: z.string().max(32_000).optional(), model: z.string().max(200).optional(), effort: z.string().max(32).optional(),
  modelSpeed: z.object({ model: z.string().min(1).max(200), speed: z.enum(["standard", "fast", "ultrafast"]) }).strict().optional(),
  liveOnly: z.boolean().optional(), closing: z.boolean().optional(),
  humanInput: z.object({ id: z.uuid(), targetObjectiveId: z.string().min(1).max(128).optional(), copy: z.boolean().optional(), act: z.enum(["start", "plan", "steer"]).optional(), author: z.literal("commodore").optional() }).strict().optional(),
  // send 전용 — 사람이 올린 첨부 id(실행 기능의 런치 첨부). 입력창 상한보다 넉넉한 입력 경계만 둔다; 해석·소유 검사는 전달이 한다.
  attachmentIds: z.array(z.string().min(1).max(128)).min(1).max(16).optional(),
  display: z.string().max(32_000).optional(), displayFormat: z.enum(["markdown", "text"]).optional(),
  rosterSpeaker: z.object({ objectiveId: z.string().min(1).max(128), title: z.string().trim().min(1).max(80) }).strict().optional(),
  title: z.string().trim().min(1).max(120).optional(),
  sessionName: z.string().trim().min(1).max(64).regex(/^[^\r\n\t\u0000-\u001f]+$/).optional(),
  disableAutoMemory: z.boolean().optional(), disableUserQuestions: z.boolean().optional(), dormant: z.boolean().optional(),
  parentObjectiveId: z.string().min(1).max(128).optional(),
  childSessionId: z.uuid().optional(),
  newObjectiveId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/).optional(),
}).strict();
export const actionSchema = actionObjectSchema.superRefine((value, ctx) => {
  // launch 는 첫 프롬프트 없이도 선다 — 시스템 지침만 싣고 다른 세션의 메시지를 기다리는 담당 세션이 그렇다.
  if (value.kind === "launch" ? !value.theaterId || value.objectiveId : !value.objectiveId || value.theaterId || (value.kind === "send" && value.text === undefined)) ctx.addIssue({ code: "custom", message: "invalid_action_target" });
  if (value.kind !== "launch" && (value.commodoreId || value.model || value.effort || value.modelSpeed || value.title || value.sessionName || value.disableAutoMemory !== undefined || value.disableUserQuestions || value.dormant !== undefined || value.parentObjectiveId !== undefined || value.childSessionId !== undefined || value.newObjectiveId !== undefined)) ctx.addIssue({ code: "custom", message: "invalid_launch_option" });
  if (value.kind !== "send" && (value.liveOnly !== undefined || value.humanInput !== undefined || value.attachmentIds !== undefined || value.rosterSpeaker !== undefined)) ctx.addIssue({ code: "custom", message: "invalid_send_option" });
  if ((value.parentObjectiveId === undefined) !== (value.childSessionId === undefined)) ctx.addIssue({ code: "custom", message: "invalid_launch_option" });
  if (value.childSessionId && (value.newObjectiveId || value.title)) ctx.addIssue({ code: "custom", message: "invalid_launch_option" });
  if (value.kind === "launch" && value.dormant && (value.text !== undefined || value.display !== undefined || value.displayFormat !== undefined)) ctx.addIssue({ code: "custom", message: "invalid_launch_option" });
  if (value.kind !== "interrupt" && value.closing !== undefined) ctx.addIssue({ code: "custom", message: "invalid_interrupt" });
  if (value.kind === "interrupt" && (value.text || value.display !== undefined || value.displayFormat)) ctx.addIssue({ code: "custom", message: "invalid_interrupt" });
  if (value.text !== undefined && !sanitizeLaunchPrompt(value.text) && !(value.kind === "send" && value.attachmentIds?.length)) ctx.addIssue({ code: "custom", message: "empty_prompt" });
});
// 직접 보낸 사람 입력에만 실시간 연결 키를 받는다. 동작 자체의 모양에는 없다.
const requestSchema = actionSchema.safeExtend({ clientSendId: z.uuid().optional() }).refine(
  (input) => !input.clientSendId || (input.kind === "send" && input.humanInput && !input.humanInput.author && !input.humanInput.act),
  { message: "invalid_human_origin" },
);
export class ConsoleControlError extends Error {
  constructor(readonly code: string) { super(code); }
}

/**
 * Objective 단위 `consoleUse` 허용 표식 — 서버가 쓰고 게이트가 읽는다.
 */
export function readConsoleUseFlag(payload: Record<string, unknown> | undefined): { readonly enabled: true; readonly language: "en" | "ko" } | null {
  const value = payload?.consoleUse;
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.enabled !== true) return null;
  return { enabled: true, language: record.language === "ko" ? "ko" : "en" };
}
const fail = (code: string): never => { throw new ConsoleControlError(code); };
/** 전달 뒤 턴이 끝났다는 소식이 끝내 오지 않은 동작을 진행 중 목록에서 내리는 시한. */
const INFLIGHT_LIMIT_MS = 24 * 60 * 60_000;

export interface ConsoleExecutionAdapter {
  observe(objectiveId: string): ConsoleObjectiveObservation | null;
  execute(input: ConsoleActionInput, assertCurrent: () => void, settled: (outcome: "completed" | "succeeded" | "failed" | "interrupted" | "undelivered" | "unknown") => void, caller: ConsoleCaller): Promise<{ readonly objectiveId: string; readonly delivery: "queued" | "confirmed" | "requested" }>;
  /** 떠 있는 채팅의 모델·강도 변경 — 채팅 화면의 라우트와 같은 검증·같은 세션 메서드를 지난다. 소유는 여기서 이미 따졌다. */
  coordinates?(objectiveId: string, input: { readonly model: string; readonly effort: string | null }): Promise<ConsoleCoordinatesResult>;
  readCoordinates?(objectiveId: string): ConsoleCoordinates | null;
  /** 명시적으로 채팅의 SDK 주소를 준비한다. 관측은 이 포트를 호출하지 않는다. */
  prepareChat?(objectiveId: string): Promise<void>;
  unstartedPreset?(objectiveId: string, input: { readonly model: string; readonly effort: string | null }, owned: boolean): Promise<ConsoleCoordinatesResult>;
  /** 떠 있는 채팅 세션이 init 에서 광고한 도구 이름. 모르면 null. */
  advertisedTools?(objectiveId: string): readonly string[] | null;
  /** 전사 한 쪽. 소유는 여기서 이미 따졌다. */
  transcript?(objectiveId: string, input: { readonly cursor?: string; readonly limit: number; readonly tail?: boolean }, signal?: AbortSignal): Promise<ConsoleTranscriptPage | { readonly error: string }>;
  markNextOpenFresh?(objectiveId: string): void;
  isNextOpenFresh?(objectiveId: string): boolean;
  consumeFreshNotice?(objectiveId: string): boolean;
  readonly handlesOpeningNotice?: boolean;
  disposeChat?(objectiveId: string, options?: { readonly ifIdle?: boolean; readonly clearResume?: boolean }): Promise<void>;
}
export interface ConsoleControlDeps {
  readonly objectiveRecords: () => readonly ObjectiveRecord[];
  readonly resolveObjective?: (id: string) => ObjectiveRecord | null;
  readonly theaters: (commodoreId: string) => readonly { readonly id: string; readonly name: string }[];
  readonly pluginAvailable?: (pluginId: string) => boolean;
  readonly now?: () => number;
}
/**
 * 진행 중인 동작 — 메모리에만 있다. 접수에서 턴의 종료(또는 전달 실패)까지만 살고 영속하지 않는다.
 * 같은 ID의 기동 합류가 이 목록만 본다.
 */
interface InFlight {
  readonly caller: ConsoleCaller;
  readonly input: ConsoleActionInput;
  readonly canDeliver?: () => boolean;
  readonly onUndelivered?: () => void;
  readonly expiresAt: number;
  updatedAt: number;
  objectiveId?: string;
  result?: Promise<ConsoleActionResult>;
}

export function createConsoleControl(deps: ConsoleControlDeps) {
  const now = deps.now ?? Date.now;
  const turnEndListeners = new Set<{ caller: ConsoleCaller; listener: (event: ConsoleTurnEnd) => void }>();
  let adapter: ConsoleExecutionAdapter | null = null;
  let disposed = false;
  const inflight = new Map<string, InFlight>();
  const pendingFreshSessions = new Set<string>();
  const pendingNoticeSessions = new Set<string>();
  // 대상이 사라졌거나 끝났다는 소식이 끝내 오지 않은 동작은 진행 중에서 내린다.
  const timer = setInterval(() => {
    for (const [id, action] of inflight) {
      if ((action.objectiveId && !node(action.objectiveId)) || now() - action.updatedAt > INFLIGHT_LIMIT_MS) inflight.delete(id);
    }
  }, 1_000);
  timer.unref();

  function node(id: string) { return deps.resolveObjective?.(id) ?? deps.objectiveRecords().find((op) => op.id === id); }
  function callerAvailable(caller: ConsoleCaller) { return caller.kind === "objectiveRecord" ? !!node(caller.objectiveId) : deps.pluginAvailable?.(caller.pluginId) === true; }
  /**
   * 소유자가 아직 `consoleUse` 를 허용받고 있는가. 존재(`callerAvailable`)와 다른 축이다 — 살아 있는
   * Objective이 허용만 거둔 경우가 있고, 그때 사용자가 할 일도 다르다.
   *
   * 플러그인 소유자는 Objective 토글이 없다. 살아 있는 도구 호출은 연결의 `enabled`(플러그인 grant)가
   * 막고 존재는 `pluginAvailable`이 지킨다.
   */
  function callerAuthorized(caller: ConsoleCaller) {
    if (caller.kind !== "objectiveRecord") return true;
    const objectiveRecord = node(caller.objectiveId);
    return !!objectiveRecord && readConsoleUseFlag(objectiveRecord) !== null;
  }
  function observe(id: string) { return adapter?.observe(id) ?? null; }
  function validTarget(input: ConsoleActionInput, theaterId?: string, commodoreId?: string) {
    if (input.kind === "launch") {
      if (!input.commodoreId) fail("commodore_required");
      if (commodoreId && input.commodoreId !== commodoreId) fail("commodore_scope_mismatch");
      if ((!input.newObjectiveId && !input.parentObjectiveId && !deps.theaters(input.commodoreId!).some((t) => t.id === input.theaterId)) || (theaterId && theaterId !== input.theaterId)) fail("unknown_theater");
    } else {
      const op = node(input.objectiveId!);
      if (!op || (theaterId && op.theaterId !== theaterId) || (commodoreId && op.commodoreId !== commodoreId)) return fail("unknown_objectiveRecord");
      const observation = observe(op.id);
      if (input.kind === "interrupt" && (observation?.activity === "idle" || observation?.activity === "ended")) fail("nothing_to_interrupt");
      if (!observation?.supportedActions.includes(input.kind)) fail("capability_unavailable");
    }
  }
  /**
   * 동작을 접수하고 전달을 시작한다. 검증 실패는 즉시 던지고, 전달의 성패는 돌려준 Promise 가 말한다.
   * 결과는 어디에도 남지 않는다 — 같은 입력을 다시 보내면 다시 실행된다. 지정 ID의 기동은 진행 중인 요청에만 합류한다.
   */
  function accept(caller: ConsoleCaller, raw: ConsoleActionInput, canDeliver?: () => boolean, onUndelivered?: () => void): Promise<ConsoleActionResult> {
    if (disposed) fail("console_unavailable");
    if (!callerAvailable(caller)) fail("caller_unavailable");
    if (!callerAuthorized(caller)) fail("console_use_not_authorized");
    const input = requestSchema.parse(raw);
    if (input.kind === "launch" && caller.kind === "objectiveRecord") {
      const owner = node(caller.objectiveId)?.commodoreId;
      if (!owner) fail("caller_unavailable");
      if (input.commodoreId && input.commodoreId !== owner) fail("commodore_scope_mismatch");
      input.commodoreId = owner;
    }
    validTarget(input);
    if (input.humanInput && caller.kind !== "plugin") fail("invalid_human_origin");
    // 첨부는 사람이 이 브라우저에서 올린 파일이다 — 사람 입력을 대행하는 신뢰된 플러그인 send 만 싣는다.
    if (input.attachmentIds && !input.humanInput) fail("invalid_human_origin");
    if ((input.newObjectiveId || input.childSessionId) && caller.kind !== "plugin") fail("invalid_launch_option");
    if (input.childSessionId) {
      const pending = [...inflight.values()].find((entry) => entry.input.childSessionId === input.childSessionId);
      if (pending) {
        if (pending.input.parentObjectiveId !== input.parentObjectiveId || !sameCaller(pending.caller, caller)) fail("objectiveRecord_id_taken");
        return pending.result!;
      }
    }
    if (input.newObjectiveId) {
      const pending = [...inflight.values()].find((entry) => entry.input.newObjectiveId === input.newObjectiveId && !entry.objectiveId);
      if (pending) {
        if (!sameCaller(pending.caller, caller) || pending.input.commodoreId !== input.commodoreId) fail("objectiveRecord_id_taken");
        return pending.result!;
      }
    }
    const id = randomUUID();
    const entry: InFlight = { caller, input, ...(canDeliver ? { canDeliver } : {}), ...(onUndelivered ? { onUndelivered } : {}), expiresAt: now() + 15 * 60_000, updatedAt: now() };
    inflight.set(id, entry);
    entry.result = Promise.resolve().then(() => dispatch(id, entry));
    return entry.result;
  }
  function request(caller: ConsoleCaller, input: ConsoleActionInput, canDeliver?: () => boolean, onUndelivered?: () => void): Promise<ConsoleActionResult> {
    try { return accept(caller, input, canDeliver, onUndelivered); }
    catch (error) { return Promise.reject(error instanceof ConsoleControlError ? error : new ConsoleControlError(code(error))); }
  }
  async function dispatch(id: string, entry: InFlight): Promise<ConsoleActionResult> {
    const assertCurrent = () => {
      if (disposed) fail("control_paused");
      if (entry.expiresAt <= now()) fail("request_expired");
      if (!callerAvailable(entry.caller)) fail("caller_unavailable");
      if (!callerAuthorized(entry.caller)) fail("console_use_not_authorized");
      if (entry.canDeliver && !entry.canDeliver()) fail("delivery_superseded");
    };
    // 턴이 끝나면 진행 중 목록에서 내린다. 전달 전에 끝났다고 알려 오는 동작(재개·중단)도 있다.
    const settled = (outcome: Parameters<Parameters<ConsoleExecutionAdapter["execute"]>[2]>[0]) => { inflight.delete(id); if (outcome === "undelivered") entry.onUndelivered?.(); };
    try {
      if (!adapter) fail("capability_unavailable");
      assertCurrent();
      validTarget(entry.input);
      const result = await adapter!.execute(entry.input, assertCurrent, settled, entry.caller);
      entry.objectiveId = result.objectiveId;
      entry.updatedAt = now();
      return { objectiveId: result.objectiveId, delivery: result.delivery };
    } catch (error) {
      inflight.delete(id);
      throw new ConsoleControlError(code(error));
    }
  }
  /**
   * 떠 있는 채팅의 모델·강도를 바꾼다. 돈이 드는 살아 있는 프로세스를 바꾸므로 그 플러그인이 띄운 Objective(또는 그 자식)만 받는다 —
   * 자식 지우기와 같은 소유 규칙(`launchedBy`)이다. 검증과 적용은 실행 어댑터가 채팅 화면의 라우트와 같은 길로 한다.
   */
  async function coordinates(caller: ConsoleCaller, objectiveId: string, input: { readonly model: string; readonly effort: string | null }): Promise<ConsoleCoordinatesResult> {
    const op = node(objectiveId);
    if (!op) return { ok: false, error: "unknown_objectiveRecord" };
    if (!launchedByPlugin(caller, op)) return { ok: false, error: "forbidden" };
    if (!adapter?.coordinates) return { ok: false, error: "chat_not_active" };
    return adapter.coordinates(objectiveId, input);
  }
  /** 그 플러그인이 띄운 Objective(또는 그 자식)인가 — 살아 있는 세션을 바꾸거나 전사를 읽는 문의 소유 규칙. */
  function launchedByPlugin(caller: ConsoleCaller, op: ObjectiveRecord): boolean {
    const owners = [op, ...(op.parentObjectiveId ? [node(op.parentObjectiveId)] : [])];
    return owners.some((candidate) => {
      const by = candidate?.launchedBy;
      return caller.kind === "plugin" && sameObjectiveLaunchSource(by, caller);
    });
  }
  /**
   * 전사 한 쪽 — 줄과 마스킹. 세션의 말은 민감한 상태라 좌표 바꾸기와 같은 소유 규칙을 지난다:
   * 그 플러그인이 띄운 Objective(또는 그 자식)만.
   */
  async function transcript(caller: ConsoleCaller, objectiveId: string, input: { readonly cursor?: string; readonly limit: number; readonly tail?: boolean }, signal?: AbortSignal): Promise<ConsoleTranscriptPage | { readonly error: string }> {
    const op = node(objectiveId);
    if (!op) return { error: "unknown_objectiveRecord" };
    if (!launchedByPlugin(caller, op)) return { error: "forbidden" };
    if (!adapter?.transcript) return { error: "capability_unavailable" };
    return adapter.transcript(objectiveId, { ...input, limit: Math.max(1, Math.min(200, input.limit)) }, signal);
  }
  function code(error: unknown) { return error instanceof ConsoleControlError ? error.code : error instanceof z.ZodError ? "invalid_arguments" : "execution_unavailable"; }
  return {
    attach(value: ConsoleExecutionAdapter) {
      if (adapter) throw new Error("Console execution already attached");
      adapter = value;
      for (const id of pendingFreshSessions) value.markNextOpenFresh?.(id);
      pendingFreshSessions.clear();
      pendingNoticeSessions.clear();
      return () => { if (adapter === value) adapter = null; };
    },
    observe, request,
    subscribeTurnEnds(caller: ConsoleCaller, listener: (event: ConsoleTurnEnd) => void) {
      const entry = { caller, listener };
      turnEndListeners.add(entry);
      return () => { turnEndListeners.delete(entry); };
    },
    reportTurnEnd(objectiveId: string, output: ConsoleObjectiveObservation["output"]) {
      if (disposed) return;
      const op = node(objectiveId);
      if (!op) return;
      const generation = observe(objectiveId)?.generation;
      const event: ConsoleTurnEnd = { objectiveId, ...(generation ? { generation } : {}), output };
      for (const entry of turnEndListeners) {
        if (!launchedByPlugin(entry.caller, op)) continue;
        try { entry.listener(event); } catch { /* 한 소비자의 실패가 다른 소비자나 턴 정산을 막지 않는다. */ }
      }
    },
    coordinates, transcript,
    async unstartedPreset(caller: ConsoleCaller, objectiveId: string, input: { readonly model: string; readonly effort: string | null }): Promise<ConsoleCoordinatesResult> {
      const op = node(objectiveId);
      if (!op) return { ok: false, error: "unknown_objectiveRecord" };
      if (caller.kind !== "plugin") return { ok: false, error: "forbidden" };
      if (!adapter?.unstartedPreset) return { ok: false, error: "chat_not_active" };
      return adapter.unstartedPreset(objectiveId, input, launchedByPlugin(caller, op));
    },
    async prepareChat(caller: ConsoleCaller, objectiveId: string): Promise<void> {
      const op = node(objectiveId);
      if (!op) return fail("unknown_objectiveRecord");
      if (!launchedByPlugin(caller, op)) return fail("forbidden");
      if (!adapter?.prepareChat) return fail("capability_unavailable");
      await adapter.prepareChat(objectiveId);
    },
    readCoordinates(objectiveId: string): ConsoleCoordinates | null { return adapter?.readCoordinates?.(objectiveId) ?? null; },
    /** 광고한 도구 목록 — 그 플러그인이 띄운 Objective(또는 그 자식)만. 남의 세션이거나 모르면 null. */
    advertisedTools(caller: ConsoleCaller, objectiveId: string): readonly string[] | null {
      const op = node(objectiveId);
      if (!op || !launchedByPlugin(caller, op)) return null;
      return adapter?.advertisedTools?.(objectiveId) ?? null;
    },
    markNextOpenFresh(objectiveId: string): void {
      if (adapter) adapter.markNextOpenFresh?.(objectiveId);
      else {
        pendingFreshSessions.add(objectiveId);
        pendingNoticeSessions.add(objectiveId);
      }
    },
    isNextOpenFresh(objectiveId: string): boolean {
      if (adapter) return adapter.isNextOpenFresh?.(objectiveId) ?? false;
      return pendingNoticeSessions.has(objectiveId);
    },
    consumeFreshNotice(objectiveId: string): boolean {
      if (adapter) return adapter.consumeFreshNotice?.(objectiveId) ?? false;
      const had = pendingNoticeSessions.has(objectiveId);
      pendingNoticeSessions.delete(objectiveId);
      return had;
    },
    get handlesOpeningNotice(): boolean { return adapter?.handlesOpeningNotice === true; },
    async disposeChat(objectiveId: string, options?: { readonly ifIdle?: boolean; readonly clearResume?: boolean }): Promise<void> { await adapter?.disposeChat?.(objectiveId, options); },
    dispose() { disposed = true; clearInterval(timer); turnEndListeners.clear(); adapter = null; },
  };
}
export type ConsoleControl = ReturnType<typeof createConsoleControl>;
