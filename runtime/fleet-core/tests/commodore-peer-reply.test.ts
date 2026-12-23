import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import { createCommodoreManagementTools } from "../features/commodore/host/console-tools.js";
import { appendAdmiralDelegation, createCommodoreMessenger, type CommodoreMessageTurn } from "../features/commodore/host/messaging.js";
import { commodoreChatState, createCommodoreStore, type CommodoreStore } from "../features/commodore/host/store.js";
import { COALESCE_MS, createCommodoreSupervisor } from "../features/commodore/host/supervisor.js";
import { createAdmiralStore } from "../features/admiral/host/store.js";
import { createDelegationMonitor } from "../features/admiral/host/delegations.js";
import type { CommodoreWakeSink } from "../features/objectives/shared/commodore-board.js";
import type { ConsoleResidentOptions } from "../features/execution/host/agent/console-resident.js";

const GULL = "11111111-1111-4111-8111-111111111111";
const HERON = "22222222-2222-4222-8222-222222222222";

interface Turn {
  readonly who: string;
  readonly prompt: string;
  cancelled: boolean;
  call(tool: string, input: unknown): Promise<{ isError?: boolean }>;
  finish(failed?: boolean): Promise<void>;
}

const dirs: string[] = [];
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** 서로 연락하는 두 사령관. 턴은 시험이 끝낼 때까지 열려 있다. */
function harbor(route?: (id: string, objectiveId?: string, origin?: string, turn?: string) => string | undefined) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "peer-reply-")); dirs.push(root);
  const dirOf = (id: string) => { const dir = path.join(root, id); fs.mkdirSync(dir, { recursive: true }); return dir; };
  const turns: Turn[] = [];
  let store: CommodoreStore;
  const send = (from: string, input: Parameters<ReturnType<typeof createCommodoreMessenger>>[1], turn?: CommodoreMessageTurn) =>
    createCommodoreMessenger({ store, acceptsMessage: () => true, assertWritable: () => undefined })(from, input, turn);
  store = createCommodoreStore({ route, dirOf, theatersOf: () => [], theaterIdsOf: () => [], commodoreIds: () => [GULL, HERON], emit: () => undefined } as Parameters<typeof createCommodoreStore>[0]);
  store.setAlias(GULL, "Gull"); store.setAlias(HERON, "Heron");
  let board!: CommodoreWakeSink;
  const sources = new Map<string, string>();
  const start = () => createCommodoreSupervisor({
    store, cwd: dirOf, theaterIds: () => [], theater: () => null, emit: () => undefined,
    experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }),
    board: () => ({
      tools: () => [], objective: (commodoreId, id) => ({
        commodoreId, id, title: id, requestSource: sources.has(id)
          ? { kind: "admiral" as const, delegationId: sources.get(id)! } : { kind: "direct" as const },
      }),
      watch: (id, sink) => {
        if (id === GULL) board = sink;
        return { dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null,
          brief: (ids) => ({ text: ids.join(", "), acknowledge() {} }), attribute: (tool) => tool };
      },
    }),
    managementTools: (id, turn) => createCommodoreManagementTools({ stopping: turn.stopping, list: () => [], create: () => { throw new Error("unused"); }, message: (input) => send(id, input, turn) }),
    agent: { createSession: async (options: ConsoleResidentOptions) => {
      const tools = (options.tools?.custom ?? []).flatMap((group) => group.tools);
      const who = tools.some((tool) => tool.name === "commodores") && options.cwd.includes(GULL) ? "Gull" : "Heron";
      return {
        send: (input) => new Promise<void>((resolve) => {
          const turn: Turn = {
            who, prompt: String(input), cancelled: false,
            call: async (name, args) => await tools.find((tool) => tool.name === name)!.execute(args, { cwd: options.cwd }) as { isError?: boolean },
            finish: async (failed = false) => {
              options.onEvent?.(turn.cancelled ? { kind: "cancelled" } : { kind: "result", isError: failed, source: "message" });
              resolve();
              await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
            },
          };
          turns.push(turn);
        }),
        steer: () => false,
        cancel: () => { const turn = turns.findLast((item) => item.who === who)!; turn.cancelled = true; queueMicrotask(() => { void turn.finish(); }); },
        dispose: async () => undefined,
      };
    } },
  });
  let supervisor = start();
  const tick = () => vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
  const last = (who: string) => turns.findLast((turn) => turn.who === who)!;
  return {
    store, turns, tick, last, send, root, sources,
    consult: (objectiveId: string) => board.wake("consultation", { objectiveId, detail: objectiveId }),
    get supervisor() { return supervisor; },
    async restart() { await supervisor.dispose(); supervisor = start(); supervisor.sync("restart"); await tick(); },
    results: () => store.transcriptRead(GULL, { limit: 100 }).entries.flatMap((entry) => entry.kind === "result" ? [[entry.admiralDelegationId, entry.outcome, entry.delegationReport?.status]] : []),
    /** 갈매기가 위임을 받아 왜가리에게 묻고, 답을 기다린다고 보고한 뒤 턴을 끝낸다. */
    async askHeron(status: "working" | "completed" = "working") {
      const order = appendAdmiralDelegation(store, GULL, { text: "Write the apology from Heron's summary", delegationId: "d1" });
      await tick();
      expect((await last("Gull").call("commodores", { action: "message", to: HERON, text: "Two lines, please" })).isError).toBeFalsy();
      expect((await last("Gull").call("admiral_report", { status, summary: "Asked Heron" })).isError).toBeFalsy();
      await last("Gull").finish();
      await tick();
      return order.seq;
    },
    /** 모델이 무엇에 대한 답인지 적지 않고 답한다. */
    async heronAnswers(text = "Slow at 20:04, back at 21:40") {
      expect((await last("Heron").call("commodores", { action: "message", to: GULL, text })).isError).toBeFalsy();
      await last("Heron").finish();
      await tick();
    },
  };
}

describe("a peer's answer to a delegated Commodore", () => {
  it("continues the delegation it was asked for, so the finished work reaches the Admiral", async () => {
    const bay = harbor();
    await bay.askHeron();
    await bay.heronAnswers();
    const turn = bay.last("Gull");
    expect(turn.prompt).toContain("back at 21:40");
    expect(turn.prompt).toContain("Write the apology from Heron's summary");
    expect((await turn.call("admiral_report", { status: "completed", summary: "Apology written" })).isError).toBeFalsy();
    await turn.finish();
    expect(bay.results()).toEqual([["d1", "ok", "working"], ["d1", "ok", "completed"]]);
    expect(bay.store.pendingReceived(GULL)).toEqual([]);
    // 끝난 위임은 뒤에 온 말로 다시 열리지 않는다.
    bay.send(HERON, { to: GULL, text: "One more thing", replyTo: bay.store.transcriptRead(GULL, { limit: 100 }).entries.flatMap((entry) => entry.kind === "sent" ? [entry.messageId] : [])[0]! });
    await bay.tick();
    expect((await bay.last("Gull").call("admiral_report", { status: "completed", summary: "Again" })).isError).toBe(true);
    await bay.last("Gull").finish();
    expect(bay.results().at(-1)).toEqual([undefined, "ok", undefined]);
    await bay.supervisor.dispose();
  });

  it("keeps the person's words and unrelated mail out of the delegation's turn", async () => {
    const bay = harbor();
    await bay.askHeron();
    const answer = bay.last("Heron");
    // 답보다 먼저 온 다른 연락과 사람 말이 같은 줄에 선다.
    bay.send(HERON, { to: GULL, text: "Unrelated: the pier is closed" });
    expect((await answer.call("commodores", { action: "message", to: GULL, text: "Slow at 20:04" })).isError).toBeFalsy();
    bay.store.transcriptAppend(GULL, { kind: "message", text: "Hello from the person" });
    await answer.finish();
    await bay.tick();
    const mixed = bay.last("Gull");
    expect(mixed.prompt).toContain("Hello from the person");
    expect(mixed.prompt).toContain("the pier is closed");
    expect(mixed.prompt).not.toContain("Slow at 20:04");
    expect((await mixed.call("admiral_report", { status: "completed", summary: "?" })).isError).toBe(true);
    await mixed.finish();
    await bay.tick();
    expect(bay.last("Gull").prompt).toContain("Slow at 20:04");
    expect(bay.last("Gull").prompt).not.toContain("the pier is closed");
    expect((await bay.last("Gull").call("admiral_report", { status: "completed", summary: "Done" })).isError).toBeFalsy();
    await bay.last("Gull").finish();
    await bay.supervisor.dispose();
  });

  it("does not revive a delegation the person took back", async () => {
    const waiting = harbor();
    const order = await waiting.askHeron();
    expect(waiting.supervisor.recallDelegation(GULL, "d1", order)).toBe("none");
    await waiting.heronAnswers();
    expect((await waiting.last("Gull").call("admiral_report", { status: "completed", summary: "?" })).isError).toBe(true);
    await waiting.last("Gull").finish();
    await waiting.supervisor.dispose();

    // 거둔 뒤 다시 켜도 그 뜻은 남는다.
    const restarted = harbor();
    const again = await restarted.askHeron();
    restarted.supervisor.recallDelegation(GULL, "d1", again);
    await restarted.last("Heron").finish();
    await restarted.restart();
    const question = restarted.store.transcriptRead(GULL, { limit: 100 }).entries.flatMap((entry) => entry.kind === "sent" ? [entry.messageId] : [])[0]!;
    restarted.send(HERON, { to: GULL, text: "Slow at 20:04", replyTo: question });
    await restarted.tick();
    expect(restarted.last("Gull").prompt).toContain("Slow at 20:04");
    expect(restarted.last("Gull").prompt).not.toContain("Write the apology");
    expect((await restarted.last("Gull").call("admiral_report", { status: "completed", summary: "?" })).isError).toBe(true);
    await restarted.last("Gull").finish();
    await restarted.supervisor.dispose();

    const running = harbor();
    const seq = await running.askHeron();
    await running.heronAnswers();
    const turns = running.turns.length;
    expect(running.supervisor.recallDelegation(GULL, "d1", seq)).toBe("running");
    await running.tick();
    expect(running.last("Gull").cancelled).toBe(true);
    // 거둔 일의 답이 보통 연락으로 되살아나 이어 돌지 않는다.
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(running.turns).toHaveLength(turns);
    expect(running.store.pendingReceived(GULL)).toEqual([]);
    await running.supervisor.dispose();
  });

  it("tries the same delegation again when the turn that received the answer fails", async () => {
    const bay = harbor();
    await bay.askHeron();
    await bay.heronAnswers();
    await bay.last("Gull").finish(true);
    await vi.advanceTimersByTimeAsync(60_000);
    const retry = bay.last("Gull");
    expect(retry.prompt).toContain("back at 21:40");
    expect((await retry.call("admiral_report", { status: "completed", summary: "Done" })).isError).toBeFalsy();
    await retry.finish();
    expect(bay.results()).toEqual([["d1", "ok", "working"], ["d1", "error", undefined], ["d1", "ok", "completed"]]);
    await bay.supervisor.dispose();
  });
});

it("immediately exposes an excluded delegation's open question in chat and accepts its answer there", async () => {
  const bay = harbor((...args) => ledger.delegationFor(...args));
  const ledger = createAdmiralStore({ consoleDataDir: bay.root, refreshAskRoutes: (id) => bay.store.refreshAskRoutes(id) });
  const order = ledger.createDelegation({ task: { title: "Pier", description: "Pick a berth", emoji: "⚓" },
    commodoreId: GULL, commodoreAlias: "Gull", request: "Pick a berth" });
  bay.supervisor.sync();
  const { ask } = bay.store.askAdd(GULL, { objective: null, reason: "Choose", questions: [{ text: "Which berth?", options: [] }],
    turnMeta: { admiralDelegationId: order.id } });
  const visible = () => commodoreChatState(bay.store.read(GULL)!).asks?.map((item) => item.id);
  expect(visible()).toEqual([]);
  ledger.updateTask(order.taskId, {}, { ids: [order.id] });
  await Promise.resolve();
  expect(visible()).toEqual([ask.id]);
  bay.store.askAnswer(GULL, ask.id, [{ questionId: ask.questions[0]!.id, selectedOptionIds: [], text: "South" }]);
  await bay.tick();
  const reply = bay.last("Gull");
  expect(reply.prompt).toContain("answered");
  await reply.call("ask", { action: "list" });
  await reply.finish();
  expect(bay.results()).toEqual([[undefined, "ok", undefined]]);
  await bay.supervisor.dispose();
});

it("uses the live assignment when work changes hands, falling back to chat after recall or shutdown", async () => {
  let enabled = true;
  const bay = harbor((...args) => enabled ? ledger.delegationFor(...args) : undefined);
  const ledger = createAdmiralStore({ consoleDataDir: bay.root });
  const row = { objectiveId: "pier", title: "Pier", commodoreId: GULL, status: "open" as const, missionsDone: 0, missionsTotal: 1, updatedAt: Date.now() };
  const assignment = { commodoreId: GULL, commodoreAlias: "Gull", request: "Pick a berth", objectives: [row] };
  const original = ledger.createDelegation({ ...assignment, task: { title: "Pier", description: "Pick a berth", emoji: "⚓" } });
  const task = { id: original.taskId };
  bay.sources.set("pier", original.id);
  bay.supervisor.sync();
  const decide = async (expected?: string, beforeTurn?: () => void, message = false) => {
    if (message && expected) appendAdmiralDelegation(bay.store, GULL, { text: "Continue", delegationId: expected });
    else bay.consult("pier");
    beforeTurn?.();
    await bay.tick();
    const turn = bay.last("Gull");
    await turn.call("ask", { action: "send", objectiveId: "pier", reason: "Choose", questions: [{ header: "Berth", text: "Which berth?", options: [{ label: "North" }, { label: "South" }] }] });
    await turn.finish();
    const ask = bay.store.read(GULL)!.asks!.at(-1)!;
    expect.soft(ask.admiralDelegationId).toBe(expected);
    bay.store.askAnswer(GULL, ask.id, [{ questionId: ask.questions[0]!.id, selectedOptionIds: [], text: "North" }]);
    await bay.tick();
    await bay.last("Gull").call("ask", { action: "list" });
    await bay.last("Gull").finish();
    expect.soft(bay.results().slice(-2).map(([id]) => id)).toEqual([expected, expected]);
  };
  ledger.updateDelegation(original.id, { status: "completed" });
  await decide();
  const next = ledger.createDelegation({ ...assignment, task });
  await decide(next.id);
  const retry = ledger.createDelegation({ ...assignment, task, retryOf: next.id });
  ledger.replaceRetried(retry.id);
  await decide(retry.id, undefined, true);
  ledger.recallTask(task.id);
  await decide();
  const resumed = ledger.createDelegation({ ...assignment, task });
  bay.sources.delete("pier");
  await decide(resumed.id, undefined, true);
  bay.sources.set("pier", resumed.id);
  await decide(undefined, () => { enabled = false; });
  enabled = true;
  const { ask } = bay.store.askAdd(GULL, {
    objective: null, reason: "Choose", questions: [{ text: "Which berth?", options: [] }],
    turnMeta: { admiralDelegationId: resumed.id },
  });
  enabled = false;
  bay.supervisor.sync();
  expect(bay.store.read(GULL)?.asks?.find((item) => item.id === ask.id)?.admiralDelegationId).toBeUndefined();
  await bay.supervisor.dispose();
});

it("returns the decision from an objective wake to its Admiral operation, apart from direct work", async () => {
  const bay = harbor();
  const store = createAdmiralStore({ consoleDataDir: bay.root });
  const row = { objectiveId: "pier", title: "Pier", commodoreId: GULL, status: "open" as "open" | "done", missionsDone: 0, missionsTotal: 1, criteriaTotal: 0, criteriaMet: 0, updatedAt: Date.now() };
  const order = store.createDelegation({ task: { title: "Pier", description: "Choose a berth", emoji: "⚓" },
    commodoreId: GULL, commodoreAlias: "Gull", request: "Choose a berth", objectives: [row], status: "working" });
  const monitor = createDelegationMonitor({
    store, objectives: { listObjectives: () => [row] }, changed() {},
    commodores: {
      listCommodores: () => [], dispatchToCommodore: () => { throw new Error("unused"); },
      readCommodore: () => ({ commodoreId: GULL, alias: "Gull", phase: "idle", acceptsMessage: true, theaters: [],
        openAsks: (bay.store.read(GULL)?.asks ?? []).filter((ask) => !ask.settled),
        answerPending: bay.store.read(GULL)?.asks?.some((ask) => ask.settled?.outcome === "answered" && !ask.readAt),
        entries: bay.store.delegationEntries(GULL, order.id, 0).filter((entry) => entry.kind === "result" || entry.kind === "wake"),
      }),
      answerCommodoreAsk: (id, askId, answers) => ({ askId, repeated: bay.store.askAnswer(id, askId, answers).repeated }),
    },
  });
  bay.sources.set("pier", order.id);
  bay.supervisor.sync();
  bay.sources.set("dock", "other");
  bay.consult("pier");
  bay.consult("dock");
  bay.consult("direct");
  await bay.tick();
  const turn = bay.last("Gull");
  expect(turn.prompt).toContain("pier");
  expect(turn.prompt).not.toMatch(/dock|direct/);
  expect((await turn.call("ask", { action: "send", objectiveId: "pier", reason: "Choose", questions: [{ header: "Berth", text: "Which berth?", options: [{ label: "North" }, { label: "South" }] }] })).isError).toBeFalsy();
  await turn.finish();
  const other = bay.last("Gull");
  expect(other.prompt).toContain("dock");
  expect(other.prompt).not.toMatch(/pier|direct/);
  await other.finish();
  const direct = bay.last("Gull");
  expect(direct.prompt).toContain("direct");
  expect(direct.prompt).not.toMatch(/pier|dock/);
  await direct.finish();
  expect(bay.results().map(([id]) => id)).toEqual([order.id, "other", undefined]);
  const ask = monitor.refresh(order).openAsks[0]!;
  monitor.answer({ delegationId: order.id, askId: ask.id, answers: [{ questionId: ask.questions[0]!.id, selectedOptionIds: [], text: "North" }] });
  await bay.tick();
  // 답을 읽는 턴보다 목표 완료가 먼저 와도 위임을 닫거나 완료 소식을 두 번 내지 않는다.
  row.status = "done";
  expect(monitor.refresh(order, true).delegation.status).toBe("working");
  expect(store.tracking(order.id).pending).toBeUndefined();
  const reply = bay.last("Gull");
  expect(reply.prompt).toContain("answered");
  await reply.call("admiral_report", { status: "completed", summary: "North booked" });
  await reply.finish();
  expect(bay.results().at(-1)).toEqual([order.id, "ok", "completed"]);
  expect(bay.store.transcriptRead(GULL, { person: true }).entries.filter((entry) => entry.kind === "ask" || entry.kind === "ask-answered")).toEqual([]);
  expect(monitor.refresh(order).delegation).toMatchObject({ status: "completed", summary: "North booked" });
  const token = store.tracking(order.id).pending;
  expect(token).toBeTruthy();
  monitor.refresh(order);
  expect(store.tracking(order.id).pending).toBe(token);
  await bay.supervisor.dispose();
});
