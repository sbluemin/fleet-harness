import { randomUUID } from "node:crypto";
import { findClaudeGatewayModel, withCodexExecutionSlotEnv, type CodexTurnBinder } from "@fleet-console/ai-gateway";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RuntimeEvent, RuntimeSession } from "@fleet-console/agent-runtime/canonical";
import { createClaudeGatewaySdk, type ClaudeProcessSpawner } from "@fleet-console/agent-runtime/claude";
import { catalogModelRuntime, claudeGatewayModelPolicy, difficultyQuestionId, runtimeNativeModel, type ProviderStatusMap, type RoutingChoice, type RoutingDifficultyQuestion } from "@fleet-console/ai-gateway";
import { canonicalModelId, clampRosterEffort, findRosterRow, isAgentEffort, rosterRowEfforts, type AgentEffort } from "@fleet-console/protocol/features/ai-gateway/shared/models";
import { buildModelRoster, rosterWireModelId } from "./model-roster.js";

/** 목표 id. 세션 맵의 키이며 경로로 쓰지 않는다. */
const OBJECTIVE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function routingObjectiveId(value: unknown): string | undefined {
  return typeof value === "string" && OBJECTIVE_ID.test(value) ? value : undefined;
}

export interface RoutingAssignment {
  readonly model: string;
  readonly effort?: string;
}

export interface RoutingAssignRequest {
  readonly objectiveId: string;
  readonly judge: RoutingAssignment;
  readonly commander?: RoutingAssignment;
  readonly items: { key: string; prompt: string }[];
}

/**
 * `routing-assign` 본문. 목표 id가 없으면 세션을 만들 자리가 없으므로 거절한다.
 * 지휘관 배정은 선택이다 — 있으면 확정된 모델·강도만 남긴다.
 */
export function parseRoutingAssignRequest(body: unknown): RoutingAssignRequest | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as { objectiveId?: unknown; judge?: unknown; commander?: unknown; items?: unknown };
  const objectiveId = routingObjectiveId(record.objectiveId);
  if (!objectiveId) return undefined;
  const judge = readAssignment(record.judge);
  if (!judge) return undefined;
  const commander = record.commander === undefined ? undefined : readAssignment(record.commander);
  if (record.commander !== undefined && !commander) return undefined;
  if (!Array.isArray(record.items) || record.items.length < 1 || record.items.length > 20) return undefined;
  const seen = new Set<string>();
  let total = 0;
  const items: { key: string; prompt: string }[] = [];
  for (const item of record.items) {
    if (!item || typeof item !== "object") return undefined;
    const { key, prompt } = item as { key?: unknown; prompt?: unknown };
    if (typeof key !== "string" || !/^[A-Za-z0-9._:-]{1,64}$/.test(key) || seen.has(key)
      || typeof prompt !== "string" || !prompt.trim() || prompt.length > 16_384) return undefined;
    total += prompt.length;
    if (total > 131_072) return undefined;
    seen.add(key);
    items.push({ key, prompt });
  }
  return { objectiveId, judge, ...(commander ? { commander } : {}), items };
}

function readAssignment(value: unknown): RoutingAssignment | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { model, effort } = value as { model?: unknown; effort?: unknown };
  if (typeof model !== "string" || !model.trim() || model.length > 512) return undefined;
  if (effort !== undefined && (typeof effort !== "string" || effort.length > 32)) return undefined;
  return { model, ...(typeof effort === "string" && effort ? { effort } : {}) };
}

type DisposeReason = "model_change" | "failure" | "archive" | "shutdown";

export type OpenAntigravityJudge = (options: {
  readonly model: string;
  readonly effort?: string;
  readonly cwd: string;
  readonly instructions: string;
  readonly signal: AbortSignal;
}) => Promise<RuntimeSession>;

interface LiveSession {
  readonly scratch: string;
  turn: number;
  /** Claude는 매 턴 SDK를 다시 열고, agy는 연결과 단일 소비자 스트림을 함께 이어 쓴다. */
  readonly sessionId: string;
  native?: { readonly runtime: RuntimeSession; readonly events: AsyncIterator<RuntimeEvent>; effort?: string };
}

interface Slot {
  readonly model: string;
  readonly lifetime: AbortController;
  tail: Promise<void>;
  session: LiveSession | null;
  discard?: DisposeReason;
}

const slots = new Map<string, Slot>();
let shutdown: Promise<void> | undefined;

function enqueue<T>(slot: Slot, run: () => Promise<T>): Promise<T> {
  const task = slot.tail.then(run);
  slot.tail = task.then(() => undefined, () => undefined);
  return task;
}

/** 판단을 생략하는 배치도 모델 전환을 알린다. 선행 세대의 취소는 규칙 폴백·배정 기록까지 막는다. */
export function routingAssignmentSignal(objectiveId: string, judge: RoutingAssignment, signal: AbortSignal): AbortSignal {
  if (!OBJECTIVE_ID.test(objectiveId)) throw new Error("Routing objective is invalid");
  if (signal.aborted) return signal;
  if (shutdown) return AbortSignal.abort(new Error("Routing session disposed"));
  const model = canonicalModelId(judge.model);
  let slot = slots.get(objectiveId);
  if (!slot || slot.model !== model || slot.discard) {
    if (slot) retire(slot, "model_change");
    slot = { model, lifetime: new AbortController(), tail: slot?.tail ?? Promise.resolve(), session: null };
    slots.set(objectiveId, slot);
  }
  return AbortSignal.any([signal, slot.lifetime.signal]);
}

function logJudge(fields: {
  readonly event: "judge_request" | "judge_result";
  readonly model?: string | null;
  readonly effort?: string | null;
  readonly tasks?: number | null;
  readonly session: "created" | "resumed" | null;
  readonly turn: number | null;
  readonly disposeReason: DisposeReason | null;
  readonly ok?: boolean;
  readonly reason?: string | null;
}): void {
  process.stderr.write(`[fleet-routing-model] ${JSON.stringify({ ts: new Date().toISOString(), ...fields })}\n`);
}

async function destroy(slot: Slot, reason: DisposeReason, silent = false): Promise<void> {
  const session = slot.session;
  slot.session = null;
  if (!session) return;
  await session.native?.runtime.close().catch(() => undefined);
  await rm(session.scratch, { recursive: true, force: true });
  if (silent) return;
  logJudge({
    event: "judge_result", ok: false, reason: null, model: slot.model, effort: null, tasks: null,
    session: "resumed", turn: session.turn > 0 ? session.turn : null, disposeReason: reason,
  });
}

/** 세션 생성 전·대기 중인 요청도 즉시 무효화하고, 닫기까지 이전 세대의 큐에서 마친다. */
function retire(slot: Slot, reason: DisposeReason): Promise<void> {
  if (!slot.discard) {
    slot.discard = reason;
    slot.lifetime.abort(new Error("Routing session disposed"));
    void enqueue(slot, () => destroy(slot, reason));
  }
  return slot.tail;
}

export async function releaseRoutingSession(objectiveId: string): Promise<void> {
  const slot = slots.get(objectiveId);
  if (!slot) return;
  await retire(slot, "archive");
  if (slots.get(objectiveId) === slot) slots.delete(objectiveId);
}

export function releaseAllRoutingSessions(): Promise<void> {
  return shutdown ??= Promise.all([...slots.values()].map(slot => retire(slot, "shutdown"))).then(() => {
    slots.clear();
    shutdown = undefined;
  });
}

interface RoutingModelTurn {
  readonly objectiveId: string;
  readonly baseUrl: string;
  readonly judge: RoutingAssignment;
  readonly instructions: readonly string[];
  readonly state: unknown;
  readonly criteria: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly spawnProcess: ClaudeProcessSpawner;
  readonly readProviderStatuses?: () => ProviderStatusMap | undefined;
  readonly resolveExecutable?: () => Promise<string | undefined>;
  readonly createSdk?: typeof createClaudeGatewaySdk;
  readonly openAntigravity?: OpenAntigravityJudge;
  readonly schema: {
    readonly type: "object";
    readonly properties: Readonly<Record<string, { readonly type: "string"; readonly enum: readonly string[] }>>;
    readonly required: readonly string[];
    readonly additionalProperties: false;
  };
}

/** 판단 SDK 하나가 논리 턴 하나다. 큐에서 실제로 차례가 왔을 때만 선택을 고정한다. */
function routingSdk(turns: CodexTurnBinder, create = createClaudeGatewaySdk): typeof createClaudeGatewaySdk {
  return async (options) => {
    if (findClaudeGatewayModel(options.models[0] ?? "")?.provider !== "codex") return create(options);
    const slot = turns.issueSlot();
    try {
      if (!await slot.beginTurn()) throw new Error("Routing session disposed");
      const sdk = await create({ ...options, env: withCodexExecutionSlotEnv(options.env ?? process.env, slot.token) });
      return {
        ...sdk,
        async dispose() {
          slot.revoke();
          await sdk.dispose();
        },
      };
    } catch (error) {
      slot.revoke();
      throw error;
    }
  };
}

function withDifficulty(instructions: readonly string[], difficulty: RoutingDifficultyQuestion, field: string): readonly string[] {
  return [...instructions, `Difficulty (answer in ${field}):`, ...difficulty.instructions,
    ...Object.entries(difficulty.criteria).map(([level, text]) => `${level}: ${text}`)];
}

/**
 * 배치 판단. 스키마의 필수 속성은 태스크 id `t0`…`tN-1`(후보 키 enum)과 그 난이도 필드다.
 * 좌석이 빠지거나 후보가 아닌 값은 결과에서 빼 호출자가 그 항목만 fallback하게 한다.
 * 구조화 결과 자체가 없으면 한 건 경로와 같이 던진다.
 */
export async function chooseRoutingModels(input: Omit<RoutingModelTurn, "schema"> & {
  readonly difficulty: RoutingDifficultyQuestion;
  readonly codexTurns?: CodexTurnBinder;
  readonly tasks: readonly string[];
}): Promise<Record<string, RoutingChoice>> {
  const keys = Object.keys(input.criteria);
  const levels = Object.keys(input.difficulty.criteria);
  const fields = input.tasks.flatMap(id => [id, difficultyQuestionId(id)]);
  const signal = routingAssignmentSignal(input.objectiveId, input.judge, input.signal ?? new AbortController().signal);
  signal.throwIfAborted();
  const slot = slots.get(input.objectiveId)!;
  const record = await enqueue(slot, () => runQueuedTurn(slot, signal, {
    ...input,
    ...(input.codexTurns ? { createSdk: routingSdk(input.codexTurns, input.createSdk) } : {}),
    instructions: withDifficulty(input.instructions, input.difficulty, "each task's <id>_difficulty field"),
    schema: {
      type: "object",
      properties: Object.fromEntries(input.tasks.flatMap(id => [
        [id, { type: "string" as const, enum: keys }],
        [difficultyQuestionId(id), { type: "string" as const, enum: levels }],
      ])),
      required: fields,
      additionalProperties: false,
    },
  }));
  signal.throwIfAborted();
  const choices: Record<string, RoutingChoice> = {};
  for (const id of input.tasks) {
    const value = record[id];
    const difficulty = record[difficultyQuestionId(id)];
    if (typeof value === "string" && Object.hasOwn(input.criteria, value)) {
      choices[id] = { seat: value, ...(typeof difficulty === "string" && levels.includes(difficulty) ? { difficulty } : {}) };
    }
  }
  return choices;
}

function routingProviderStatuses(read: (() => ProviderStatusMap | undefined) | undefined): ProviderStatusMap | undefined {
  if (!read) return undefined;
  try { return read(); } catch { return undefined; }
}

/** agy는 구조화 출력과 턴 제한을 받지 않는다. 같은 스트림에서 이번 입력의 최종 답만 읽는다. */
async function antigravityTurn(session: LiveSession, input: RoutingModelTurn, model: string, effort: string | undefined, signal: AbortSignal): Promise<unknown> {
  if (!session.native) {
    if (!input.openAntigravity) throw new Error("Routing judge unavailable");
    const runtime = await input.openAntigravity({
      model, ...(effort ? { effort } : {}), cwd: session.scratch, signal,
      instructions: [...input.instructions, "Return only a JSON object matching the current request's schema. No markdown or explanation."].join("\n\n"),
    });
    session.native = { runtime, events: runtime.events[Symbol.asyncIterator](), effort };
  }
  const native = session.native;
  signal.throwIfAborted();
  // configure에는 signal 인자가 없다. 취소 시 대기를 끝내고 바깥 실패 경로가 연결을 닫는다.
  const run = async () => {
    if (native.effort !== effort) {
      if (!native.runtime.configure) throw new Error("Routing effort change unavailable");
      await native.runtime.configure({ model, effort: effort ?? null });
      native.effort = effort;
    }
    signal.throwIfAborted();
    const id = randomUUID();
    await native.runtime.send({
      id, signal, content: JSON.stringify({ state: input.state, candidates: input.criteria, schema: input.schema }),
    });
    while (!signal.aborted) {
      const event = await native.events.next();
      if (event.done || event.value.kind === "session-ended") break;
      if (event.value.kind !== "turn-ended" || event.value.turnId !== id) continue;
      const result = event.value.result;
      if (result.status !== "success" || !result.answer) break;
      return JSON.parse(result.answer) as unknown;
    }
    throw new Error("Routing model returned no result");
  };
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(new Error("Routing judgment aborted"));
    signal.addEventListener("abort", abort, { once: true });
  });
  try { return await Promise.race([run(), cancelled]); }
  finally { signal.removeEventListener("abort", abort); }
}

async function runQueuedTurn(slot: Slot, signal: AbortSignal, input: RoutingModelTurn): Promise<Record<string, unknown>> {
  // 큐에서 기다리는 동안 끊긴 요청은 세션을 시작하지도, 버리지도 않는다.
  signal.throwIfAborted();
  const roster = buildModelRoster("agent", routingProviderStatuses(input.readProviderStatuses));
  const row = findRosterRow(roster, input.judge.model);
  if (!row) {
    const existing = slot.session;
    logJudge({
      event: "judge_result", ok: false, reason: "Routing judge model is unavailable", model: null, effort: null,
      tasks: input.schema.required.length / 2, session: existing ? "resumed" : null, turn: existing ? existing.turn + 1 : null,
      disposeReason: existing ? "failure" : null,
    });
    if (existing) await destroy(slot, "failure", true);
    throw new Error("Routing judge model is unavailable");
  }
  const model = row.launch.model ?? row.id;
  const runtime = catalogModelRuntime(model);
  const rung = input.judge.effort === undefined ? undefined : clampRosterEffort(rosterRowEfforts(row), input.judge.effort);
  const requested = isAgentEffort(rung) ? rung : undefined;
  const effort = runtime === "antigravity" ? runtimeNativeModel(model, requested)?.effort : requested;
  const fields = {
    model, effort: effort ?? null, tasks: input.schema.required.length / 2,
    session: slot.session ? "resumed" as const : "created" as const, turn: (slot.session?.turn ?? 0) + 1,
  };
  logJudge({ event: "judge_request", ...fields, disposeReason: null });
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  // 판단 시한은 배치 취소와 달리 코드 규칙으로 물러선다.
  const timer = setTimeout(abort, 30_000);
  try {
    if (!slot.session) {
      const scratch = await mkdtemp(path.join(tmpdir(), "fleet-routing-"));
      slot.session = { sessionId: randomUUID(), scratch, turn: 0 };
    }
    controller.signal.throwIfAborted();
    const parsed = runtime === "antigravity"
      ? await antigravityTurn(slot.session, input, model, effort, controller.signal)
      : await gatewayTurn(slot.session, input, rosterWireModelId(model), requested, controller);
    controller.signal.throwIfAborted();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid routing model choice");
    const record = parsed as Record<string, unknown>;
    if (runtime === "antigravity" && Object.keys(record).some(key => !Object.hasOwn(input.schema.properties, key))) {
      throw new Error("Unexpected routing model field");
    }
    const valid = input.schema.required.every(key => typeof record[key] === "string"
      && input.schema.properties[key]?.enum.includes(record[key] as string));
    // agy의 자유 형식 답이 일부만 맞으면 유효한 자리만 쓰고, 다음 판단에 잘못된 답을 남기지 않는다.
    const discard = runtime === "antigravity" && !valid;
    if (discard) await destroy(slot, "failure", true);
    else slot.session.turn = fields.turn;
    controller.signal.throwIfAborted();
    logJudge({
      event: "judge_result", ...fields, ok: valid, reason: valid ? null : "partial or invalid routing model choice",
      disposeReason: discard ? "failure" : null,
    });
    return record;
  } catch {
    // JSON.parse와 런타임 오류에는 응답·프롬프트가 섞일 수 있다. 로그와 배치의 because 모두 고정 문구만 쓴다.
    const reason = signal.aborted ? "Routing judgment aborted" : controller.signal.aborted ? "Routing model timed out" : "Routing judgment failed";
    const disposeReason = slot.discard ?? "failure";
    logJudge({ event: "judge_result", ...fields, ok: false, reason, disposeReason });
    await destroy(slot, disposeReason, true);
    throw new Error(reason);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

async function gatewayTurn(session: LiveSession, input: RoutingModelTurn, wireModel: string, effort: AgentEffort | undefined, controller: AbortController): Promise<unknown> {
  const configDir = path.join(session.scratch, "claude");
  if (!session.turn) await mkdir(configDir, { recursive: true });
  const executablePath = await input.resolveExecutable?.();
  controller.signal.throwIfAborted();
  const sdk = await (input.createSdk ?? createClaudeGatewaySdk)({
    modelPolicy: claudeGatewayModelPolicy,
    baseUrl: input.baseUrl,
    models: [wireModel],
    home: { kind: "persistent", configDir },
    settingSources: [],
    allowAmbientMcpServers: false,
    spawnProcess: input.spawnProcess,
    ...(executablePath === undefined ? {} : { executablePath }),
  });
  try {
    controller.signal.throwIfAborted();
    const run = await sdk.startTurn({
      model: wireModel, ...(effort ? { effort } : {}), cwd: session.scratch,
      systemPrompt: { mode: "replace", text: input.instructions.join("\n\n") },
      prompt: JSON.stringify({ state: input.state, candidates: input.criteria }),
      outputFormat: { type: "json_schema", schema: input.schema },
      tools: [], persistSession: true, maxTurns: 1, permissionMode: "dontAsk", abortController: controller,
      ...(session.turn > 0 ? { resume: session.sessionId } : { sessionId: session.sessionId }),
    });
    let parsed: unknown;
    for await (const message of run) {
      if (message.type === "result" && message.subtype === "success") parsed = message.structured_output;
    }
    return parsed;
  } finally {
    await sdk.dispose().catch(() => undefined);
  }
}
