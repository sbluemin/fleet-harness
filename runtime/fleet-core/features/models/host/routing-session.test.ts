import { existsSync } from "node:fs";
import os from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeEvent, RuntimeModelSelection, RuntimeTurn } from "@fleet-console/agent-runtime/canonical";
import {
  chooseRoutingModels,
  parseRoutingAssignRequest,
  releaseAllRoutingSessions,
  releaseRoutingSession,
  routingAssignmentSignal,
  type OpenRoutingJudge,
} from "./routing-model.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const D = "44444444-4444-4444-8444-444444444444";
const NEON = "antigravity--gemini-4-neon";

const difficulty = {
  instructions: ["Rate the task."],
  criteria: { low: "given", medium: "local", high: "design", xhigh: "open" },
};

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

const valid = async () => JSON.stringify({ t0: "c0", t0_difficulty: "low" });

/** 판정 런타임 하나당 열린 대화 하나. 지난 턴의 답과 중간 텍스트가 같은 스트림에 섞여도 이번 턴의 끝만 읽어야 한다. */
function harness(answer: (turn: RuntimeTurn) => Promise<string> = valid) {
  const turns: RuntimeTurn[] = [];
  const configure = vi.fn(async (_selection: RuntimeModelSelection) => {});
  const close = vi.fn(async () => {});
  let revision = 1;
  const openJudge = vi.fn<OpenRoutingJudge>(async () => {
    const mine: RuntimeTurn[] = [];
    return {
      id: { runtime: "antigravity", id: "native" }, capabilities: {},
      configure, close, async interrupt() {}, async respondToPermission() {},
      async send(turn) { turns.push(turn); mine.push(turn); },
      events: (async function* (): AsyncGenerator<RuntimeEvent> {
        let sequence = 0;
        while (true) {
          const turn = mine.at(-1)!;
          const stale = JSON.stringify({ t0: "c0", t0_difficulty: "medium" });
          yield { sequence: ++sequence, kind: "turn-ended", turnId: "previous", result: { status: "success", answer: stale } };
          yield { sequence: ++sequence, kind: "text", turnId: turn.id, text: stale };
          yield { sequence: ++sequence, kind: "turn-ended", turnId: turn.id, result: { status: "success", answer: await answer(turn) } };
        }
      })(),
    };
  });
  const input = (objectiveId: string, model = "opus[1m]", effort = "high") => ({
    objectiveId, judge: { model, effort },
    instructions: ["Role: assign."],
    state: { marker: objectiveId, secret: "SECRET-PROMPT-BODY" },
    criteria: { c0: "opus[1m]" }, difficulty, tasks: ["t0"],
    openJudge, readRevision: () => revision,
  });
  const choose = (...args: Parameters<typeof input>) => chooseRoutingModels(input(...args));
  return { turns, configure, close, openJudge, input, choose, switchAccount: () => { revision += 1; } };
}

describe("objective routing sessions", () => {
  it("rejects a routing request that has no objective id and keeps a confirmed commander assignment", () => {
    expect(parseRoutingAssignRequest({ judge: { model: "opus[1m]" }, items: [{ key: "a", prompt: "work" }] })).toBeUndefined();
    expect(parseRoutingAssignRequest({
      objectiveId: A, judge: { model: "opus[1m]", effort: "high" },
      commander: { model: "sonnet[1m]", effort: "low" }, items: [{ key: "m1", prompt: "work" }],
    })).toMatchObject({ objectiveId: A, commander: { model: "sonnet[1m]", effort: "low" } });
  });

  it("keeps one live judge per objective in order and lets another objective run beside it", async () => {
    const chunks = watchStderr();
    const hold = new Promise<void>((resolve) => { releaseHold = resolve; });
    let entered = 0;
    const { turns, openJudge, configure, choose } = harness(async () => {
      if (++entered === 1) await hold;
      return valid();
    });
    const first = choose(A);
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    const second = choose(A, "opus[1m]", "low");
    const other = choose(B);
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    releaseHold();
    await Promise.all([first, second, other]);
    expect(turns.filter((turn) => String(turn.content).includes(A))).toHaveLength(2);
    expect(openJudge).toHaveBeenCalledTimes(2);
    const cwds = openJudge.mock.calls.map(([request]) => request.cwd);
    expect(cwds[0]).not.toBe(cwds[1]);
    expect(cwds.every((cwd) => cwd.startsWith(os.tmpdir()))).toBe(true);
    expect(configure).toHaveBeenCalledWith(expect.objectContaining({ effort: "low" }));
    const events = linesOf(chunks);
    expect(events.filter((event) => event.event === "judge_request" && event.session === "created")).toHaveLength(2);
    expect(events.some((event) => event.event === "judge_request" && event.session === "resumed" && event.turn === 2)).toBe(true);
    expect(chunks.join("")).not.toContain("SECRET-PROMPT-BODY");
  });

  it("opens a new judge when the commodore model, the account or the judgment fails", async () => {
    const chunks = watchStderr();
    let fail = false;
    const h = harness(async () => fail ? "SECRET-PROMPT-BODY is not JSON" : valid());
    await h.choose(C);
    await h.choose(C, "sonnet[1m]", "high");
    expect(existsSync(h.openJudge.mock.calls[0]![0].cwd)).toBe(false);
    h.switchAccount();
    await h.choose(C, "sonnet[1m]", "high");
    expect(h.openJudge).toHaveBeenCalledTimes(3);
    expect(existsSync(h.openJudge.mock.calls[1]![0].cwd)).toBe(false);
    fail = true;
    await expect(h.choose(C, "sonnet[1m]", "high")).rejects.toThrow(/^Routing judgment failed$/);
    expect(existsSync(h.openJudge.mock.calls[2]![0].cwd)).toBe(false);
    fail = false;
    h.openJudge.mockRejectedValueOnce(new Error("SECRET-PROMPT-BODY"));
    await expect(h.choose(C, "sonnet[1m]", "high")).rejects.toThrow(/^Routing judgment failed$/);
    await h.choose(C, "sonnet[1m]", "high");
    expect(h.openJudge).toHaveBeenCalledTimes(5);
    const events = linesOf(chunks);
    for (const reason of ["model_change", "account_change"]) expect(events.some((event) => event.disposeReason === reason)).toBe(true);
    expect(events.some((event) => event.disposeReason === "failure" && event.ok === false)).toBe(true);
    expect(chunks.join("")).not.toContain("SECRET-PROMPT-BODY");
  });

  it("uses one judge for single and batch requests, resetting effort and validating the current schema", async () => {
    const answers = [
      { t0: "c1", t0_difficulty: "low" },
      { t0: "c0", t0_difficulty: "high", t1: "c1", t1_difficulty: "low" },
    ];
    const { input, turns, configure, close, openJudge } = harness(async () => `\`\`\`json\n${JSON.stringify(answers.shift())}\n\`\`\``);
    const base = input(A, NEON, "low");
    const first = await chooseRoutingModels({ ...base, criteria: { ...base.criteria, c1: NEON } });
    expect(first).toEqual({ t0: { seat: "c1", difficulty: "low" } });
    const state = { tasks: [{ id: "t0", prompt: "new" }, { id: "t1", prompt: "next" }] };
    const batch = await chooseRoutingModels({ ...base, judge: { model: NEON }, state, tasks: ["t0", "t1"] });
    expect(batch).toEqual({ t0: { seat: "c0", difficulty: "high" } });
    expect(openJudge).toHaveBeenCalledTimes(1);
    expect(openJudge).toHaveBeenCalledWith(expect.objectContaining({ model: NEON, effort: "low" }));
    expect(configure).toHaveBeenCalledWith({ model: NEON, effort: "high" });
    expect(turns[1]!.id).not.toBe(turns[0]!.id);
    expect(JSON.parse(String(turns[1]!.content))).toEqual({
      state, candidates: base.criteria,
      schema: expect.objectContaining({
        required: ["t0", "t0_difficulty", "t1", "t1_difficulty"],
        properties: expect.objectContaining({ t1: { type: "string", enum: ["c0"] } }),
      }),
    });
    expect(close).toHaveBeenCalledOnce();
  });

  it("invalidates running and queued judgments even when the new model needs no AI judgment", async () => {
    const hold = new Promise<void>(resolve => { releaseHold = resolve; });
    const { input, turns, close, openJudge } = harness(async () => {
      await hold;
      return valid();
    });
    const base = input(A, NEON, "low");
    const signal = routingAssignmentSignal(A, base.judge, new AbortController().signal);
    const pending = Promise.allSettled([chooseRoutingModels({ ...base, signal }), chooseRoutingModels({ ...base, signal })]);
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    const next = routingAssignmentSignal(A, { model: "opus[1m]" }, new AbortController().signal);
    expect(signal.aborted).toBe(true);
    expect(next.aborted).toBe(false);
    releaseHold();
    expect((await pending).map(result => result.status)).toEqual(["rejected", "rejected"]);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.signal?.aborted).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(existsSync(openJudge.mock.calls[0]![0].cwd)).toBe(false);
  });

  it("closes a judge that finishes opening after a caller cancellation, without sending a turn", async () => {
    const { input, turns, close, openJudge } = harness();
    const open = openJudge.getMockImplementation()!;
    const controller = new AbortController();
    openJudge.mockImplementationOnce(async request => {
      controller.abort();
      return open(request);
    });
    await expect(chooseRoutingModels({ ...input(A), signal: controller.signal })).rejects.toThrow();
    expect(openJudge.mock.calls[0]![0].signal.aborted).toBe(true);
    expect(turns).toHaveLength(0);
    expect(close).toHaveBeenCalledOnce();
  });

  it("removes the temp folder on archive and on shutdown", async () => {
    const chunks = watchStderr();
    const archived = harness();
    await archived.choose(D);
    const archivedHome = archived.openJudge.mock.calls[0]![0].cwd;
    await releaseRoutingSession(D);
    expect(existsSync(archivedHome)).toBe(false);
    await archived.choose(D);
    expect(archived.openJudge).toHaveBeenCalledTimes(2);
    expect(existsSync(archived.openJudge.mock.calls[1]![0].cwd)).toBe(true);
    const live = harness();
    await live.choose(A);
    const liveHome = live.openJudge.mock.calls[0]![0].cwd;
    await releaseAllRoutingSessions();
    expect(existsSync(liveHome)).toBe(false);
    const events = linesOf(chunks);
    expect(events.some((event) => event.disposeReason === "archive")).toBe(true);
    expect(events.some((event) => event.disposeReason === "shutdown")).toBe(true);
    expect(chunks.join("")).not.toContain("SECRET-PROMPT-BODY");
  });
});
