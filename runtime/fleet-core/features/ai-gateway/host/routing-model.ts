import { randomUUID } from "node:crypto";
import { findClaudeGatewayModel, withCodexExecutionSlotEnv, type CodexTurnBinder } from "@fleet-console/ai-gateway";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createClaudeGatewaySdk, type ClaudeGatewaySdk, type ClaudeProcessSpawner } from "@fleet-console/agent-runtime/claude";
import { catalogModelRuntime, claudeGatewayModelPolicy, difficultyQuestionId, gatewayProviderDefault, type ProviderStatusMap, type RoutingChoice, type RoutingDifficultyQuestion } from "@fleet-console/ai-gateway";
import { clampRosterEffort, findRosterRow, isAgentEffort, rosterRowEfforts } from "@fleet-console/protocol/features/ai-gateway/shared/models";
import { buildModelRoster, canonicalGatewayModelId, rosterWireModelId } from "./model-roster.js";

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

interface LiveSession {
  readonly wireModel: string;
  readonly sessionId: string;
  readonly scratch: string;
  /** 이어서 성공한 턴 수. 이번 턴 번호는 여기에 1을 더한 값이다. */
  turn: number;
  abort: AbortController | null;
  /** 보관·종료가 이 세션만 버리라고 표시한다. 키 자체는 다음 판단이 다시 연다. */
  discard?: DisposeReason;
  sdk?: ClaudeGatewaySdk;
}

interface Slot {
  tail: Promise<void>;
  session: LiveSession | null;
  /** Console 종료만 이 키를 더 막는다. 보관은 세션을 버릴 뿐 키를 닫지 않는다. */
  shutdown: boolean;
}

const slots = new Map<string, Slot>();

function slotOf(objectiveId: string): Slot {
  let slot = slots.get(objectiveId);
  if (!slot) {
    slot = { tail: Promise.resolve(), session: null, shutdown: false };
    slots.set(objectiveId, slot);
  }
  return slot;
}

function enqueue<T>(objectiveId: string, run: (slot: Slot) => Promise<T>): Promise<T> {
  const slot = slotOf(objectiveId);
  const task = slot.tail.then(() => run(slot));
  slot.tail = task.then(() => undefined, () => undefined);
  return task;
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

function failureReason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const line = text.split("\n")[0] ?? "routing judgment failed";
  return line.length > 180 ? line.slice(0, 180) : line;
}

function abortReason(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  return new Error(typeof reason === "string" && reason ? reason : "Routing judgment aborted");
}

/** 프로세스와 임시 홈을 걷는다. 세션이 없으면 로그를 남기지 않는다. 턴이 이미 같은 폐기를 적었으면 다시 적지 않는다. */
async function destroy(slot: Slot, reason: DisposeReason, silent = false): Promise<void> {
  const session = slot.session;
  slot.session = null;
  if (!session) return;
  session.abort?.abort();
  await session.sdk?.dispose().catch(() => undefined);
  session.sdk = undefined;
  await rm(session.scratch, { recursive: true, force: true });
  if (silent) return;
  logJudge({
    event: "judge_result", ok: false, reason: null, model: session.wireModel, effort: null, tasks: null,
    session: "resumed", turn: session.turn > 0 ? session.turn : null, disposeReason: reason,
  });
}

/**
 * 목표 보관. 그 세션의 진행 중 턴을 끊고 프로세스와 임시 홈만 버린다.
 * 키는 닫지 않는다. 복원 뒤의 다음 판단이 새 세션을 만든다.
 */
export function releaseRoutingSession(objectiveId: string): Promise<void> {
  if (!OBJECTIVE_ID.test(objectiveId)) return Promise.resolve();
  const slot = slots.get(objectiveId);
  const target = slot?.session;
  if (!slot || !target) return Promise.resolve();
  target.discard = "archive";
  target.abort?.abort();
  return enqueue(objectiveId, async (current) => {
    if (current.session === target) await destroy(current, "archive");
  });
}

/** Console 종료. 진행 중인 턴을 끊고 남은 임시 홈을 모두 지운다. */
export async function releaseAllRoutingSessions(): Promise<void> {
  const ids = [...slots.keys()];
  for (const id of ids) {
    const slot = slots.get(id);
    if (!slot) continue;
    slot.shutdown = true;
    if (slot.session) {
      slot.session.discard = "shutdown";
      slot.session.abort?.abort();
    }
  }
  await Promise.all(ids.map(async (id) => {
    const slot = slots.get(id);
    if (!slot) return;
    await enqueue(id, async (current) => {
      if (current.session?.discard === "shutdown") await destroy(current, "shutdown");
      if (slots.get(id) === current) slots.delete(id);
    });
  }));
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
export async function chooseRoutingModels(input: {
  readonly objectiveId: string;
  readonly baseUrl: string;
  readonly judge: RoutingAssignment;
  readonly instructions: readonly string[];
  readonly state: unknown;
  readonly criteria: Readonly<Record<string, string>>;
  readonly difficulty: RoutingDifficultyQuestion;
  readonly codexTurns?: CodexTurnBinder;
  readonly tasks: readonly string[];
  readonly signal?: AbortSignal;
  readonly spawnProcess: ClaudeProcessSpawner;
  readonly readProviderStatuses?: () => ProviderStatusMap | undefined;
  readonly resolveExecutable?: () => Promise<string | undefined>;
  readonly createSdk?: typeof createClaudeGatewaySdk;
}): Promise<Record<string, RoutingChoice>> {
  const keys = Object.keys(input.criteria);
  const levels = Object.keys(input.difficulty.criteria);
  const fields = input.tasks.flatMap(id => [id, difficultyQuestionId(id)]);
  const parsed = await runRoutingModelTurn({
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
  });
  if (!parsed || typeof parsed !== "object") throw new Error("Invalid routing model choice");
  const record = parsed as Record<string, unknown>;
  const choices: Record<string, RoutingChoice> = {};
  for (const id of input.tasks) {
    const value = record[id];
    const difficulty = record[difficultyQuestionId(id)];
    if (typeof value === "string" && Object.hasOwn(input.criteria, value)) {
      choices[id] = { seat: value, ...(typeof difficulty === "string" ? { difficulty } : {}) };
    }
  }
  return choices;
}

function routingProviderStatuses(read: (() => ProviderStatusMap | undefined) | undefined): ProviderStatusMap | undefined {
  if (!read) return undefined;
  try { return read(); } catch { return undefined; }
}

async function runRoutingModelTurn(input: RoutingModelTurn): Promise<unknown> {
  if (!OBJECTIVE_ID.test(input.objectiveId)) throw new Error("Routing objective is invalid");
  const judge = gatewayServedJudge(input.judge);
  return enqueue(input.objectiveId, (slot) => runQueuedTurn(slot, judge === input.judge ? input : { ...input, judge }));
}

/**
 * 판정은 Claude SDK 자식이 Gateway로 판정 모델을 부르는 일이다. 사령관 모델이 자기 런타임으로 도는 공급자(Antigravity)의 것이면
 * Gateway가 그 모델을 서빙하지 않으므로, 카탈로그가 선언한 claude 공급자의 기본 모델이 그 모델의 기본 강도로 판정한다.
 * 그 밖의 사령관 모델(Claude·다른 Gateway 공급자)은 그대로 판정한다.
 */
function gatewayServedJudge(judge: RoutingAssignment): RoutingAssignment {
  if (catalogModelRuntime(judge.model) === "claude") return judge;
  return { model: canonicalGatewayModelId(gatewayProviderDefault("claude")) };
}

async function runQueuedTurn(slot: Slot, input: RoutingModelTurn): Promise<unknown> {
  // 큐에서 기다리는 동안 끊긴 요청은 세션을 시작하지도, 버리지도 않는다.
  if (slot.shutdown) throw new Error("Routing session disposed");
  if (input.signal?.aborted) throw abortReason(input.signal);
  const pendingDiscard = slot.session?.discard;
  if (pendingDiscard) await destroy(slot, pendingDiscard);
  if (slot.shutdown) throw new Error("Routing session disposed");
  if (input.signal?.aborted) throw abortReason(input.signal);
  const roster = buildModelRoster("agent", routingProviderStatuses(input.readProviderStatuses));
  const row = findRosterRow(roster, input.judge.model);
  if (!row) {
    const existing = slot.session;
    logJudge({
      event: "judge_result", ok: false, reason: "Routing judge model is unavailable", model: input.judge.model, effort: null,
      tasks: input.schema.required.length / 2, session: existing ? "resumed" : null, turn: existing ? existing.turn + 1 : null,
      disposeReason: existing ? "failure" : null,
    });
    if (existing) await destroy(slot, "failure", true);
    throw new Error("Routing judge model is unavailable");
  }
  const wireModel = rosterWireModelId(row.launch.model ?? row.id);
  const rung = input.judge.effort === undefined ? undefined : clampRosterEffort(rosterRowEfforts(row), input.judge.effort);
  const effort = isAgentEffort(rung) ? rung : undefined;
  if (slot.session && slot.session.wireModel !== wireModel) await destroy(slot, "model_change");
  if (slot.shutdown) throw new Error("Routing session disposed");
  if (input.signal?.aborted) throw abortReason(input.signal);
  let created = false;
  if (!slot.session) {
    const scratch = await mkdtemp(path.join(tmpdir(), "fleet-routing-"));
    const configDir = path.join(scratch, "claude");
    await mkdir(configDir, { recursive: true });
    if (slot.shutdown || input.signal?.aborted) {
      await rm(scratch, { recursive: true, force: true });
      if (slot.shutdown) throw new Error("Routing session disposed");
      throw abortReason(input.signal!);
    }
    slot.session = { wireModel, sessionId: randomUUID(), scratch, turn: 0, abort: null };
    created = true;
  }
  const session = slot.session;
  const turn = session.turn + 1;
  const resumed = !created;
  logJudge({
    event: "judge_request", model: input.judge.model, effort: effort ?? null, tasks: input.schema.required.length / 2,
    session: created ? "created" : "resumed", turn, disposeReason: null,
  });
  const controller = new AbortController();
  session.abort = controller;
  const abort = () => controller.abort(input.signal?.reason);
  if (input.signal?.aborted) abort();
  else input.signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error("Routing model timed out")), 30_000);
  let failed: unknown;
  try {
    const executablePath = await input.resolveExecutable?.();
    const sdk = await (input.createSdk ?? createClaudeGatewaySdk)({
      modelPolicy: claudeGatewayModelPolicy,
      baseUrl: input.baseUrl,
      models: [wireModel],
      home: { kind: "persistent", configDir: path.join(session.scratch, "claude") },
      settingSources: [],
      allowAmbientMcpServers: false,
      spawnProcess: input.spawnProcess,
      ...(executablePath === undefined ? {} : { executablePath }),
    });
    session.sdk = sdk;
    if (controller.signal.aborted || slot.shutdown || session.discard) throw controller.signal.reason ?? new Error("Routing session disposed");
    const run = await sdk.startTurn({
      model: wireModel, ...(effort ? { effort } : {}), cwd: session.scratch,
      systemPrompt: { mode: "replace", text: input.instructions.join("\n\n") },
      prompt: JSON.stringify({ state: input.state, candidates: input.criteria }),
      outputFormat: { type: "json_schema", schema: input.schema },
      tools: [], persistSession: true, maxTurns: 1, permissionMode: "dontAsk", abortController: controller,
      ...(resumed ? { resume: session.sessionId } : { sessionId: session.sessionId }),
    });
    let parsed: unknown;
    for await (const message of run) {
      if (message.type === "result" && message.subtype === "success") parsed = message.structured_output;
    }
    if (controller.signal.aborted || slot.shutdown || session.discard) throw controller.signal.reason ?? new Error("Routing session disposed");
    if (parsed === undefined) throw new Error("Routing model returned no structured result");
    const record = parsed as Record<string, unknown>;
    if (!record || typeof record !== "object") throw new Error("Invalid routing model choice");
    const valid = input.schema.required.every(key => typeof record[key] === "string"
      && input.schema.properties[key]?.enum.includes(record[key] as string));
    logJudge({
      event: "judge_result", ok: valid, reason: valid ? null : "partial or invalid routing model choice",
      model: input.judge.model, effort: effort ?? null, tasks: input.schema.required.length / 2,
      session: created ? "created" : "resumed", turn, disposeReason: null,
    });
    if (!session.discard && !slot.shutdown && slot.session === session) session.turn = turn;
    return parsed;
  } catch (error) {
    failed = error;
    logJudge({
      event: "judge_result", ok: false, reason: failureReason(error),
      model: input.judge.model, effort: effort ?? null, tasks: input.schema.required.length / 2,
      session: created ? "created" : "resumed", turn, disposeReason: session.discard ?? "failure",
    });
    throw error;
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", abort);
    await session.sdk?.dispose().catch(() => undefined);
    if (session.sdk) session.sdk = undefined;
    session.abort = null;
    if (slot.session === session && (failed !== undefined || session.discard)) {
      await destroy(slot, session.discard ?? "failure", failed !== undefined);
    }
  }
}
