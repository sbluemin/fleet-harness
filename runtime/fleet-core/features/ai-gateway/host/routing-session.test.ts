import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeEvent, RuntimeModelSelection, RuntimeTurn } from "@fleet-console/agent-runtime/canonical";
import type { ClaudeProcessSpawner } from "@fleet-console/agent-runtime/claude";
import {
  chooseRoutingModels,
  parseRoutingAssignRequest,
  releaseAllRoutingSessions,
  releaseRoutingSession,
  routingAssignmentSignal,
  type OpenAntigravityJudge,
} from "./routing-model.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const D = "44444444-4444-4444-8444-444444444444";

const difficulty = {
  instructions: ["Rate the task."],
  criteria: { low: "given", medium: "local", high: "design", xhigh: "open" },
};

interface SeenTurn {
  readonly sessionId?: string;
  readonly resume?: string;
  readonly persistSession?: boolean;
  readonly maxTurns?: number;
  readonly prompt: string;
  readonly homeKind: string;
  readonly configDir: string;
}

const spawnProcess = (() => { throw new Error("spawn"); }) as ClaudeProcessSpawner;
const originalWrite = process.stderr.write.bind(process.stderr);
let releaseHold = (): void => {};

function linesOf(chunks: readonly string[]): Array<Record<string, unknown>> {
  return chunks.flatMap((chunk) => chunk.split("\n").flatMap((line) => {
    const marker = "[fleet-routing-model] ";
    const at = line.indexOf(marker);
    if (at < 0) return [];
    return [JSON.parse(line.slice(at + marker.length)) as Record<string, unknown>];
  }));
}

afterEach(async () => {
  releaseHold();
  process.stderr.write = originalWrite;
  await releaseAllRoutingSessions();
});

function watchStderr(): string[] {
  const chunks: string[] = [];
  process.stderr.write = ((chunk: string | Uint8Array) => {
    chunks.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  return chunks;
}

function harness(options?: { readonly fail?: () => boolean; readonly holdFirst?: boolean }) {
  const turns: SeenTurn[] = [];
  let entered = 0;
  const hold = options?.holdFirst === true
    ? new Promise<void>((resolve) => { releaseHold = resolve; })
    : null;
  const createSdk = vi.fn(async (sdkOptions: { home?: { kind?: string; configDir?: string } }) => ({
    async startTurn(turn: { sessionId?: string; resume?: string; persistSession?: boolean; maxTurns?: number; prompt: string }) {
      entered += 1;
      turns.push({
        sessionId: turn.sessionId, resume: turn.resume, persistSession: turn.persistSession, maxTurns: turn.maxTurns, prompt: turn.prompt,
        homeKind: sdkOptions.home?.kind ?? "", configDir: sdkOptions.home?.configDir ?? "",
      });
      if (hold && entered === 1) await hold;
      if (options?.fail?.()) throw new Error("judge broke: SECRET-PROMPT-BODY");
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: "result" as const, subtype: "success" as const, structured_output: { t0: "c0", t0_difficulty: "low" } };
        },
        close() {},
      };
    },
    async dispose() {},
  }));
  const request = (objectiveId: string, model = "opus[1m]", effort = "high") => ({
    objectiveId, baseUrl: "http://127.0.0.1:9/ai-gateway", judge: { model, effort },
    instructions: ["Role: assign."],
    state: { marker: objectiveId, secret: "SECRET-PROMPT-BODY" },
    criteria: { c0: "opus[1m]" }, difficulty, tasks: ["t0"], spawnProcess,
    createSdk: createSdk as never,
  });
  const choose = (...args: Parameters<typeof request>) => chooseRoutingModels(request(...args));
  return { turns, choose, request, createSdk };
}

const NEON = "antigravity--gemini-4-neon";

function nativeHarness(answer: (turn: RuntimeTurn) => Promise<string>) {
  const { request, createSdk } = harness();
  const turns: RuntimeTurn[] = [];
  const configure = vi.fn(async (_selection: RuntimeModelSelection) => {});
  const close = vi.fn(async () => {});
  const openAntigravity = vi.fn<OpenAntigravityJudge>(async (): ReturnType<OpenAntigravityJudge> => ({
    id: { runtime: "antigravity", id: "native" }, capabilities: {},
    configure, close, async interrupt() {}, async respondToPermission() {},
    async send(turn) { turns.push(turn); },
    events: (async function* (): AsyncGenerator<RuntimeEvent> {
      let sequence = 0;
      while (true) {
        const turn = turns.at(-1)!;
        const stale = JSON.stringify({ t0: "c0", t0_difficulty: "medium" });
        yield { sequence: ++sequence, kind: "turn-ended", turnId: "previous", result: { status: "success", answer: stale } };
        yield { sequence: ++sequence, kind: "text", turnId: turn.id, text: stale };
        yield { sequence: ++sequence, kind: "turn-ended", turnId: turn.id, result: { status: "success", answer: await answer(turn) } };
      }
    })(),
  }));
  return { turns, configure, close, createSdk, input: { ...request(A, NEON, "low"), openAntigravity } };
}

describe("objective routing sessions", () => {
  it("rejects a routing request that has no objective id and keeps a confirmed commander assignment", () => {
    expect(parseRoutingAssignRequest({ judge: { model: "opus[1m]" }, items: [{ key: "a", prompt: "work" }] })).toBeUndefined();
    expect(parseRoutingAssignRequest({
      objectiveId: A, judge: { model: "opus[1m]", effort: "high" },
      commander: { model: "sonnet[1m]", effort: "low" }, items: [{ key: "m1", prompt: "work" }],
    })).toMatchObject({ objectiveId: A, commander: { model: "sonnet[1m]", effort: "low" } });
  });

  it("resumes one objective in order and lets another objective run beside it", async () => {
    const chunks = watchStderr();
    const { turns, choose } = harness({ holdFirst: true });
    const first = choose(A);
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    const second = choose(A, "opus[1m]", "low");
    const other = choose(B);
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(turns).toHaveLength(2);
    releaseHold();
    await Promise.all([first, second, other]);
    const follow = turns.filter((turn) => turn.prompt.includes(A));
    const beside = turns.filter((turn) => turn.prompt.includes(B));
    expect(follow).toHaveLength(2);
    expect(beside).toHaveLength(1);
    expect(follow[0]).toMatchObject({ persistSession: true, maxTurns: 1, homeKind: "persistent", resume: undefined });
    expect(follow[0]!.sessionId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(follow[1]).toMatchObject({ persistSession: true, resume: follow[0]!.sessionId });
    expect(follow[1]!.sessionId).toBeUndefined();
    expect(follow[0]!.configDir).toBe(follow[1]!.configDir);
    expect(path.basename(follow[0]!.configDir)).toBe("claude");
    expect(follow[0]!.configDir.startsWith(os.tmpdir())).toBe(true);
    expect(beside[0]!.sessionId).toBeTruthy();
    expect(beside[0]!.sessionId).not.toBe(follow[0]!.sessionId);
    expect(beside[0]!.configDir).not.toBe(follow[0]!.configDir);
    const events = linesOf(chunks);
    expect(events.filter((event) => event.event === "judge_request" && event.session === "created")).toHaveLength(2);
    expect(events.some((event) => event.event === "judge_request" && event.session === "resumed" && event.turn === 2)).toBe(true);
    expect(chunks.join("")).not.toContain("SECRET-PROMPT-BODY");
  });

  it("opens a new session when the commodore model changes or the judgment fails", async () => {
    const chunks = watchStderr();
    let fail = false;
    const { turns, choose } = harness({ fail: () => fail });
    await choose(C);
    const firstHome = path.dirname(turns[0]!.configDir);
    await choose(C, "sonnet[1m]", "high");
    expect(existsSync(firstHome)).toBe(false);
    expect(turns[1]!.sessionId).toBeTruthy();
    expect(turns[1]!.sessionId).not.toBe(turns[0]!.sessionId);
    expect(turns[1]!.resume).toBeUndefined();
    fail = true;
    await expect(choose(C, "sonnet[1m]", "high")).rejects.toThrow("Routing judgment failed");
    const failedHome = path.dirname(turns[2]!.configDir);
    expect(existsSync(failedHome)).toBe(false);
    fail = false;
    await choose(C, "sonnet[1m]", "high");
    expect(turns[3]!.sessionId).toBeTruthy();
    expect(turns[3]!.resume).toBeUndefined();
    expect(turns[3]!.sessionId).not.toBe(turns[1]!.sessionId);
    const events = linesOf(chunks);
    expect(events.some((event) => event.disposeReason === "model_change")).toBe(true);
    expect(events.some((event) => event.disposeReason === "failure" && event.ok === false)).toBe(true);
    expect(chunks.join("")).not.toContain("SECRET-PROMPT-BODY");
  });

  it("uses one native judge for single and batch requests, resetting effort and validating the current schema", async () => {
    const answers = [
      { t0: "c1", t0_difficulty: "low" },
      { t0: "c0", t0_difficulty: "high", t1: "c1", t1_difficulty: "low" },
    ];
    const { input, turns, configure, close, createSdk } = nativeHarness(async () => JSON.stringify(answers.shift()));
    const first = await chooseRoutingModels({
      ...input, judge: { model: `claude-gateway--${NEON}[1m]`, effort: "low" }, criteria: { ...input.criteria, c1: NEON },
    });
    expect(first).toEqual({ t0: { seat: "c1", difficulty: "low" } });
    const state = { tasks: [{ id: "t0", prompt: "new" }, { id: "t1", prompt: "next" }] };
    const batch = await chooseRoutingModels({ ...input, judge: { model: NEON }, state, tasks: ["t0", "t1"] });
    expect(batch).toEqual({ t0: { seat: "c0", difficulty: "high" } });
    expect(input.openAntigravity).toHaveBeenCalledTimes(1);
    expect(input.openAntigravity).toHaveBeenCalledWith(expect.objectContaining({ model: NEON, effort: "low" }));
    expect(configure).toHaveBeenCalledWith({ model: NEON, effort: "high" });
    expect(turns[1]!.id).not.toBe(turns[0]!.id);
    expect(JSON.parse(String(turns[1]!.content))).toEqual({
      state, candidates: input.criteria,
      schema: expect.objectContaining({
        required: ["t0", "t0_difficulty", "t1", "t1_difficulty"],
        properties: expect.objectContaining({ t1: { type: "string", enum: ["c0"] } }),
      }),
    });
    expect(close).toHaveBeenCalledOnce();
    expect(createSdk).not.toHaveBeenCalled();
  });

  it("discards invalid native replies and reports failures without leaking the answer or invoking Claude", async () => {
    const chunks = watchStderr();
    const { input, close, createSdk } = nativeHarness(async () => "SECRET-PROMPT-BODY is not JSON");
    await expect(chooseRoutingModels(input)).rejects.toThrow(/^Routing judgment failed$/);
    expect(close).toHaveBeenCalledOnce();
    expect(existsSync(input.openAntigravity.mock.calls[0]![0].cwd)).toBe(false);
    input.openAntigravity.mockRejectedValueOnce(new Error("SECRET-PROMPT-BODY"));
    await expect(chooseRoutingModels(input)).rejects.toThrow(/^Routing judgment failed$/);
    expect(chunks.join("")).not.toContain("SECRET-PROMPT-BODY");
    expect(createSdk).not.toHaveBeenCalled();
  });

  it("invalidates running and queued judgments even when the new model needs no AI judgment", async () => {
    const hold = new Promise<void>(resolve => { releaseHold = resolve; });
    const { input, turns, close } = nativeHarness(async () => {
      await hold;
      return JSON.stringify({ t0: "c0", t0_difficulty: "low" });
    });
    const signal = routingAssignmentSignal(A, input.judge, new AbortController().signal);
    const pending = Promise.allSettled([chooseRoutingModels({ ...input, signal }), chooseRoutingModels({ ...input, signal })]);
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    const next = routingAssignmentSignal(A, { model: "opus[1m]" }, new AbortController().signal);
    expect(signal.aborted).toBe(true);
    expect(next.aborted).toBe(false);
    releaseHold();
    expect((await pending).map(result => result.status)).toEqual(["rejected", "rejected"]);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.signal?.aborted).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(existsSync(input.openAntigravity.mock.calls[0]![0].cwd)).toBe(false);
  });

  it("closes a session that finishes opening after a caller cancellation, without sending a turn", async () => {
    const { input, turns, close } = nativeHarness(async () => "{}");
    const open = input.openAntigravity.getMockImplementation()!;
    const controller = new AbortController();
    input.openAntigravity.mockImplementationOnce(async options => {
      controller.abort();
      return open(options);
    });
    await expect(chooseRoutingModels({ ...input, signal: controller.signal })).rejects.toThrow();
    expect(input.openAntigravity.mock.calls[0]![0].signal.aborted).toBe(true);
    expect(turns).toHaveLength(0);
    expect(close).toHaveBeenCalledOnce();
  });

  it("removes the temp home on archive and on shutdown", async () => {
    const chunks = watchStderr();
    const archived = harness();
    await archived.choose(D);
    const archivedHome = path.dirname(archived.turns[0]!.configDir);
    await releaseRoutingSession(D);
    expect(existsSync(archivedHome)).toBe(false);
    await archived.choose(D);
    expect(archived.turns[1]!.sessionId).toBeTruthy();
    expect(archived.turns[1]!.sessionId).not.toBe(archived.turns[0]!.sessionId);
    expect(archived.turns[1]!.resume).toBeUndefined();
    expect(existsSync(path.dirname(archived.turns[1]!.configDir))).toBe(true);
    const live = harness();
    await live.choose(A);
    const liveHome = path.dirname(live.turns[0]!.configDir);
    await releaseAllRoutingSessions();
    expect(existsSync(liveHome)).toBe(false);
    const events = linesOf(chunks);
    expect(events.some((event) => event.disposeReason === "archive")).toBe(true);
    expect(events.some((event) => event.disposeReason === "shutdown")).toBe(true);
    expect(chunks.join("")).not.toContain("SECRET-PROMPT-BODY");
  });
});
