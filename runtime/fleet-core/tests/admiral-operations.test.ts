import { CONSOLE_DATA_FILES } from "@fleet-console/protocol/lifecycle/console-data";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { duplexPair } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  ADMIRAL_API_PATHS,
  delegationHeadline,
  formatDelegationBrief,
  type AdmiralDelegation,
  type AdmiralEvent,
  type AdmiralRecallResult,
  type AdmiralStateView,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { COMMODORE_CHANNEL, type CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { OBJECTIVE_CHANNEL } from "@fleet-console/protocol/features/objectives/shared/types";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import { createAdmiralMailbox } from "../features/commodore/host/admiral-query.js";
import { createCommodoreManagementTools } from "../features/commodore/host/console-tools.js";
import { createDeckSpeech, DECK_BUSY_MS, DECK_LINE_MS } from "../features/commodore/host/deck-speech.js";
import { appendAdmiralDelegation } from "../features/commodore/host/messaging.js";
import { createCommodoreStore } from "../features/commodore/host/store.js";
import { COALESCE_MS, createCommodoreSupervisor } from "../features/commodore/host/supervisor.js";
import type { ConsoleIsolatedOptions, ConsoleResidentOptions } from "../features/execution/host/agent/console-resident.js";
import type { MachineLinks } from "../features/remote-access/host/machines.js";
import { createAdmiralFeature, createAdmiralFleet, createFleetServe, type AdmiralCommodorePort, type AdmiralObjectiveDetail } from "../features/admiral/host/index.js";
import { CLOSING_TURN_GRACE_MS } from "../features/admiral/host/delegations.js";
import type { DelegateInput, DelegateResult } from "../features/admiral/host/operations.js";
import { COUNCIL_LIMITS } from "../features/admiral/host/plan-council.js";
import { departedText, launchedText } from "../features/admiral/host/plan-words.js";
import type { ConsoleMcpTool } from "../features/execution/shared/tools.js";

const task = { title: "Login", description: "Make sign-in reliable", emoji: "🔐" };
const names = { gull: "Gull", tern: "Tern", heron: "Heron" } as const;
type Bird = keyof typeof names;

const dirs: string[] = [];
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** 받는 쪽 기록까지 흉내 내는 제독. `script`의 한 칸이 제독의 한 턴이다. */
function harbor(dir = fs.mkdtempSync(path.join(os.tmpdir(), "admiral-ops-")), port: Partial<AdmiralCommodorePort> = {}, links?: MachineLinks) {
  if (!dirs.includes(dir)) dirs.push(dir);
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const published: AdmiralEvent[] = [];
  const events = {
    registerSseChannel: () => () => undefined,
    publish: (channel: string, payload: unknown) => {
      if (channel === "admiral") published.push(payload as AdmiralEvent);
      for (const listener of listeners.get(channel) ?? []) listener(payload);
    },
    subscribe: (channel: string, listener: (payload: unknown) => void) => {
      const set = listeners.get(channel) ?? new Set();
      listeners.set(channel, set.add(listener));
      return () => { set.delete(listener); };
    },
  };
  const roster = new Set<Bird>(Object.keys(names) as Bird[]);
  const labels: Record<Bird, string> = { ...names };
  const refusing = new Set<Bird>();
  const sent: { to: Bird; text: string; id: string }[] = [];
  const logs = new Map<string, CommodoreTranscriptEntry[]>();
  const objectives: AdmiralObjectiveDetail[] = [];
  const openAsks: { id: string; admiralDelegationId: string; reason: string; questions: [] }[] = [];
  let seq = 0;
  const commodores: AdmiralCommodorePort = {
    listCommodores: () => [...roster].map((id) => ({ commodoreId: id, label: labels[id], phase: "idle" as const, acceptsMessage: true, openAsks: [], theaters: [] })),
    dispatchToCommodore: (id, text, delegationId) => {
      if (refusing.has(id as Bird)) throw new Error("commodore_unavailable");
      sent.push({ to: id as Bird, text, id: delegationId });
      return { commodoreId: id, commodoreAlias: names[id as Bird], seq: ++seq, at: Date.now() };
    },
    readCommodore: (id, options) => ({
      commodoreId: id, alias: names[id as Bird], phase: "idle", acceptsMessage: true, openAsks, theaters: [],
      entries: options?.stateOnly ? [] : (logs.get(options?.delegationId ?? "") ?? []) as never,
    }),
    answerCommodoreAsk: () => { throw new Error("unknown_ask"); },
    deliveredSeq: (_target, id) => { const at = sent.findIndex((row) => row.id === id); return at < 0 ? null : at + 1; },
    ...port,
  };
  /** 글을 돌려주면 그 턴의 답이 된다. */
  const script: ((prompt: string) => void | string | Promise<void | string>)[] = [];
  const prompts: string[] = [];
  let tools: readonly ConsoleMcpTool[] = [];
  let cancelTurn: (() => void) | undefined;
  const writes: { status: number; body: unknown }[] = [];
  let body: unknown = {};
  let steering = false;
  const steered: string[] = [];
  const ownObjectives = { listObjectives: () => objectives };
  const start = (finishInitialPause?: () => void) => createAdmiralFeature({
    ...(finishInitialPause ? { finishInitialPause } : {}),
    consoleDataDir: dir, sendReceiptsFile: path.join(dir, CONSOLE_DATA_FILES.admiralSendReceipts), events,
    ...(links ? createAdmiralFleet({ dataDir: path.join(dir, "admiral"), machines: links, commodores, objectives: ownObjectives }) : { commodores, objectives: ownObjectives }),
    http: { writeJson: (_res, status, value) => { writes.push({ status, body: value }); }, readJsonBody: async <T>() => body as T, securityHeaders: () => ({}) },
    security: { validateHost: () => true, isTerminalAuthorized: () => true, isLockAuthorized: () => true, isWriteAdmitted: () => true, expectedOrigin: () => "http://127.0.0.1" },
    agentHost: {
      createSession: async (options) => {
        tools = options.tools?.custom?.[0]?.tools ?? [];
        return {
          send: async (input) => {
            const prompt = typeof input === "string" ? input : JSON.stringify(input);
            prompts.push(prompt);
            const cancelled = new Promise<"cancelled">((resolve) => { cancelTurn = () => resolve("cancelled"); });
            const outcome = await Promise.race([cancelled, Promise.resolve(script.shift()?.(prompt)).then((text) => ({ text }))]);
            if (outcome === "cancelled") { options.onEvent?.({ kind: "cancelled" }); return; }
            // 건네받고도 읽지 못한 말은 턴이 끝날 때 돌려준다.
            for (const id of steered.splice(0)) options.onEvent?.({ kind: "input-cancelled", id });
            for (const text of (outcome.text ?? "Aye.").split(/(?<=@@f)/u)) options.onEvent?.({ kind: "text", text });
            options.onEvent?.({ kind: "result", isError: false, source: "message" });
          },
          steer: (_input, id) => { if (steering) steered.push(id); return steering; },
          cancel: () => cancelTurn?.(),
          dispose: async () => undefined,
        };
      },
    },
  });
  let host = start();
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const post = async <T = AdmiralStateView>(name: keyof typeof ADMIRAL_API_PATHS, input: unknown): Promise<{ status: number; body: T }> => {
    body = input;
    const pathname = ADMIRAL_API_PATHS[name];
    await host.routes.find((route) => route.path === pathname)!.handler({
      req: { method: "POST", headers: {}, url: "/" } as unknown as http.IncomingMessage, res: {} as http.ServerResponse, pathname,
    });
    return writes.at(-1)! as { status: number; body: T };
  };
  return {
    dir, script, prompts, sent, roster, labels, refusing, published, post, settle, events, objectives,
    /** 그 위임에 열린 질문. 비우면 답한 것이다. */
    asks(id: string, reason?: string) {
      openAsks.splice(0, openAsks.length, ...(reason ? [{ id: `ask-${id}`, admiralDelegationId: id, reason, questions: [] as [] }] : []));
      events.publish(COMMODORE_CHANNEL, { op: "state", change: "asks", commodoreId: host.store.getDelegation(id)!.commodoreId });
    },
    /** 그 위임으로 사령관이 남긴 기록 한 줄. */
    log(id: string, entry: object) {
      const row = { seq: ++seq + 1_000, at: Date.now(), admiralDelegationId: id, ...entry } as CommodoreTranscriptEntry;
      logs.set(id, [...(logs.get(id) ?? []), row]);
      events.publish(COMMODORE_CHANNEL, { op: "transcript", commodoreId: host.store.getDelegation(id)!.commodoreId, entry: row });
    },
    get host() { return host; },
    state: () => host.runtime.stateView(),
    /** 도는 턴이 이어 온 말을 건네받게 한다. */
    steer(on: boolean) { steering = on; },
    /** 사람 말 하나와, 그 턴에서 제독이 할 일. */
    async say(text: string, act?: (prompt: string) => void | Promise<void>, plan?: true) {
      // 턴 안의 단언 실패는 런타임이 턴 오류로 삼킨다. 붙들었다가 밖에서 다시 던진다.
      let failure: unknown;
      let acted = false;
      script.push(async (prompt) => { acted = true; try { await act?.(prompt); } catch (error) { failure = error; } });
      host.runtime.sendMessage(text, "en", undefined, [], plan);
      await host.runtime.waitForIdle();
      if (failure) throw failure;
      expect(acted).toBe(true);
    },
    async decide(id: string, approve: boolean) {
      let result;
      script.push(async () => { result = await this.tool("admiral_delegate", { approvalId: id, ...(!approve ? { drop: true } : {}) }); });
      expect((await post("approval", { id, approve })).status).toBe(200);
      await host.runtime.waitForIdle();
      expect(result).toMatchObject({ isError: false });
    },
    delegate: (input: DelegateInput): DelegateResult => host.runtime.delegate(input),
    tool: async (name: string, input: unknown) => await tools.find((tool) => tool.name === name)!.execute(input, { cwd: dir }) as { isError?: boolean; structuredContent: Record<string, unknown> },
    /** 에이전트 앞단의 MCP 관문이 도구보다 먼저 하는 검사. 여기서 막히면 도구가 쓰임을 알려 줄 수 없다. */
    admits: (name: string, input: unknown) => z.fromJSONSchema(tools.find((tool) => tool.name === name)!.inputSchema as Parameters<typeof z.fromJSONSchema>[0]).safeParse(input).success,
    /** 사령관이 그 위임을 끝냈다고 알린다. `text`는 그 턴에 쓴 글이다. */
    report(id: string, outcome: "completed" | "blocked" | "failed" | "cancelled", { summary = "Done", text = "" } = {}) {
      const turnId = `turn-${++seq}`;
      if (text) this.log(id, { kind: "text", turnId, text });
      this.log(id, {
        kind: "result", turnId,
        ...(outcome === "completed" || outcome === "blocked" ? { outcome: "ok", delegationReport: { status: outcome, summary } }
          : outcome === "failed" ? { outcome: "error", error: "build broke" } : { outcome: "cancelled" }),
      });
    },
    async restart(whileDown?: () => void, finishInitialPause?: () => void) {
      await host.dispose();
      whileDown?.();
      host = start(finishInitialPause);
      await settle();
    },
  };
}
type Harbor = ReturnType<typeof harbor>;

const brief = (goal: string, extra?: { context?: string; personWords?: string; constraints?: string }) => ({
  goal,
  context: extra?.context ?? "Login reliability",
  ...(extra?.personWords ? { personWords: extra.personWords } : {}),
  ...(extra?.constraints ? { constraints: extra.constraints } : {}),
});
const briefText = (goal: string) => formatDelegationBrief(brief(goal));
const ship = (commodoreId: Bird, goal: string, wave = 1) => ({ op: "add" as const, commodoreId, goal, why: `${names[commodoreId]} knows it`, wave });
const code = (run: () => unknown): string => { try { run(); return "ok"; } catch (error) { return (error as Error).message; } };
const last = <T>(items: readonly T[]): T => items.at(-1)!;
const byGoal = (bay: Harbor, goal: string): AdmiralDelegation => bay.host.store.listDelegations().find((item) => delegationHeadline(item.request, item.fields) === goal)!;

describe("Admiral approval gate", () => {
  it("holds a person's delegation until a later message or the card approves it, and sends it exactly once", async () => {
    const bay = harbor();
    await bay.settle();
    let approvalId = "";
    await bay.say("Fix login", () => {
      const held = bay.delegate({ task, delegations: [{ commodoreId: "gull", ...brief("Fix the login bug") }] });
      approvalId = "approvalId" in held ? held.approvalId : "";
      expect(code(() => bay.delegate({ approvalId }))).toBe("person_reply_required");
    });
    expect(bay.sent).toEqual([]);
    expect(bay.state()).toMatchObject({
      delegations: [], star: { state: "attention", attentionCount: 1 },
      approvals: [{ id: approvalId, title: "Login", items: [{ commodoreId: "gull", alias: "Gull", request: briefText("Fix the login bug"), fields: brief("Fix the login bug") }] }],
    });
    // 새 사건을 모르는 화면은 기존 사건으로 바뀐 별을 받는다.
    expect(bay.published.slice(bay.published.findIndex((event) => event.op === "approvals"), 99).some((event) => event.op === "tasks" && event.star.attentionCount === 1)).toBe(true);

    await bay.restart();
    await bay.say("Yes, go", (prompt) => {
      expect(prompt).toContain(approvalId);
      expect(bay.delegate({ approvalId })).toMatchObject({ delegations: [{ commodoreId: "gull", status: "queued" }] });
      expect(code(() => bay.delegate({ approvalId }))).toBe("unknown_approval");
    });
    expect((await bay.post("approval", { id: approvalId, approve: true })).status).toBe(404);
    expect(bay.sent).toEqual([expect.objectContaining({ to: "gull", text: briefText("Fix the login bug") })]);
    expect(bay.state().approvals).toEqual([]);

    // 대상이 사라진 승인은 하나도 보내지 않고 남는다. 거절하면 치운다.
    await bay.say("Add two more", () => {
      bay.delegate({ task: { ...task, title: "More" }, delegations: [{ commodoreId: "tern", ...brief("A") }, { commodoreId: "heron", ...brief("B") }] });
    });
    const { id } = last(bay.state().approvals!);
    bay.roster.delete("heron");
    expect(await bay.post("approval", { id, approve: true })).toMatchObject({ status: 404, body: { error: "unknown_commodore", commodoreId: "heron" } });
    expect(bay.sent).toHaveLength(1);
    await bay.decide(id, false);
    expect(bay.state().approvals).toEqual([]);

    // 전권 위임은 묻지 않는다.
    expect((await bay.post("command", { mode: "full" })).body.command).toBe("full");
    await bay.say("Just do it", () => { bay.delegate({ task: { ...task, title: "Now" }, delegations: [{ commodoreId: "tern", ...brief("C") }] }); });
    expect(last(bay.sent).text).toBe(briefText("C"));
  });

  it("queues only the clicked decision, even across competing replies, and restores unprocessed cards", async () => {
    const bay = harbor();
    await bay.settle();
    await bay.say("Two requests", () => {
      for (const goal of ["A", "B"]) bay.delegate({ task, delegations: [{ commodoreId: "gull", ...brief(goal) }] });
    });
    const [first, second] = bay.state().approvals!.map((row) => row.id);
    const click = (approve = true) => bay.post("approval", { id: second, approve });
    const call = (approvalId: string, drop = false) => bay.tool("admiral_delegate", { approvalId, ...(drop ? { drop: true } : {}) });
    // 다른 턴이 끝나기 전 두 기기에서 같은 카드에 답한다.
    let finish!: () => void;
    bay.script.push(() => new Promise<void>((resolve) => { finish = resolve; }));
    bay.host.runtime.sendMessage("Status?");
    await bay.settle();
    expect((await click()).body.approvals).toMatchObject([{ id: first }]);
    expect((await click()).status).toBe(200);
    expect((await click(false)).status).toBe(409);
    expect((await call(second!)).isError).toBe(true);
    expect(bay.sent).toEqual([]);
    const errors: boolean[] = [];
    bay.script.push(async () => {
      for (const result of [await call(first!), await call(second!, true),
        await bay.tool("admiral_delegate", { operation: task, delegations: [{ commodoreId: "tern", ...brief("C") }] }),
        await call(second!), await call(second!)]) errors.push(!!result.isError);
    });
    finish();
    await bay.host.runtime.waitForIdle();
    expect(errors).toEqual([true, true, true, false, true]);
    expect(last(bay.prompts)).toContain(second);
    expect(last(bay.prompts)).not.toContain(first);
    expect(bay.sent.map((item) => item.text)).toEqual([briefText("B")]);

    // 도구를 부르지 않고 끝내도 성공이 아니다. 재시작 후 카드를 다시 눌러 거절할 수 있다.
    await bay.post("approval", { id: first, approve: true });
    await bay.host.runtime.waitForIdle();
    expect(bay.state()).toMatchObject({ run: { phase: "error" }, approvals: [{ id: first }] });
    await bay.restart();
    await bay.decide(first!, false);
    expect(bay.state().approvals).toEqual([]);
    expect(bay.sent).toHaveLength(1);
  });

  it("lets a newer chat refusal supersede an unconsumed button approval", async () => {
    const bay = harbor();
    await bay.settle();
    await bay.say("Fix login", () => { bay.delegate({ task, delegations: [{ commodoreId: "gull", ...brief("Fix") }] }); });
    const { id } = last(bay.state().approvals!);
    let resume!: () => void;
    let stale;
    bay.script.push(async () => {
      await new Promise<void>((resolve) => { resume = resolve; });
      stale = await bay.tool("admiral_delegate", { approvalId: id });
    });
    await bay.post("approval", { id, approve: true });
    await bay.settle();
    bay.script.push(async () => { await bay.tool("admiral_delegate", { approvalId: id, drop: true }); });
    bay.host.runtime.sendMessage("Actually no");
    resume();
    await bay.host.runtime.waitForIdle();
    expect(stale).toMatchObject({ isError: true });
    expect(bay.state().approvals).toEqual([]);
    expect(bay.sent).toEqual([]);
  });

  it("carries button decisions into intervening chat without losing unrelated approvals", async () => {
    const bay = harbor();
    await bay.settle();
    await bay.say("Two requests", () => {
      for (const goal of ["A", "B"]) bay.delegate({ task, delegations: [{ commodoreId: "gull", ...brief(goal) }] });
    });
    const [a, b] = bay.state().approvals!.map((row) => row.id);
    let finish!: () => void;
    bay.script.push(() => new Promise<void>((resolve) => { finish = resolve; }));
    bay.host.runtime.sendMessage("Status?");
    await bay.settle();
    for (const id of [a, b]) await bay.post("approval", { id, approve: true });
    bay.script.push(async () => {
      await bay.tool("admiral_delegate", { approvalId: a, drop: true });
      await bay.tool("admiral_delegate", { approvalId: b });
    });
    bay.host.runtime.sendMessage("Cancel A only. Also check the tests.");
    finish();
    await bay.host.runtime.waitForIdle();
    for (const id of [a, b]) expect(last(bay.prompts)).toContain(id);
    expect(bay.sent.map((row) => row.text)).toEqual([briefText("B")]);
    expect(bay.state().approvals).toEqual([]);
  });

  it("lets the person refuse or approve in words through the tool, only after the request was made", async () => {
    const bay = harbor();
    await bay.settle();
    const call = (input: unknown) => bay.tool("admiral_delegate", input);
    const request = { operation: task, delegations: [{ commodoreId: "gull", ...brief("Fix the login bug") }] };
    let approvalId = "";
    await bay.say("Fix login", async () => {
      // 스키마를 읽지 않는 모델도 오류 한 번으로 맞는 이름을 안다.
      const expected = (await call({ operation: task, delegations: [{ commodoreId: "gull", message: "Fix the login bug" }] })).structuredContent.expected as string;
      expect(expected).toContain("goal(<=500, 1st line <=80), context(<=300)");
      expect(expected).toContain("personWords(<=300, exact final deciding words; omit only if none)");
      expect(expected).toContain("followUp(<=300)");
      approvalId = (await call(request)).structuredContent.approvalId as string;
      expect(await call({ approvalId, drop: true })).toMatchObject({ isError: true, structuredContent: { error: "person_reply_required" } });
    });
    // 거절이 아닌 말이 왔다는 것만으로는 치워지지 않는다.
    await bay.say("Hold on a second");
    expect(bay.state()).toMatchObject({ star: { state: "attention", attentionCount: 1 }, approvals: [{ id: approvalId }] });

    const before = bay.published.length;
    await bay.say("No, don't do that", async () => {
      for (const mixed of [{ approvalId, drop: true, ...request }, { ...request, drop: true }, { drop: true }]) {
        expect(await call(mixed)).toMatchObject({ isError: true, structuredContent: { error: "invalid_arguments" } });
      }
      expect(await call({ approvalId, drop: true })).toMatchObject({ isError: false, structuredContent: { approvalId, status: "dropped" } });
      expect((await call({ approvalId })).structuredContent.error).toBe("unknown_approval");
    });
    // 카드의 거절과 같다: 아무것도 나가지 않고, 별이 풀리고, 두 사건이 모두 나가고, 재시작해도 돌아오지 않는다.
    const after = bay.published.slice(before);
    for (const op of ["approvals", "tasks"] as const) expect(after.some((event) => event.op === op && event.star.attentionCount === 0)).toBe(true);
    expect((await bay.post("approval", { id: approvalId, approve: true })).status).toBe(404);
    await bay.restart();
    expect(bay.state()).toMatchObject({ delegations: [], approvals: [], star: { attentionCount: 0 } });
    expect(bay.sent).toEqual([]);

    await bay.say("Fix login after all", async () => { approvalId = (await call(request)).structuredContent.approvalId as string; });
    await bay.say("Yes, go", async () => {
      expect(await call({ approvalId })).toMatchObject({ isError: false, structuredContent: { delegations: [{ commodoreId: "gull", status: "queued" }] } });
    });
    expect(bay.sent).toEqual([expect.objectContaining({ to: "gull", text: briefText("Fix the login bug") })]);
  });

  it("keeps the older card out of reach while Admiral revises it, and brings it back if Admiral leaves it", async () => {
    const bay = harbor();
    await bay.settle();
    const ask = (goal: string, commodoreId: Bird = "gull") => bay.delegate({ task, delegations: [{ commodoreId, ...brief(goal) }] });
    const cards = () => bay.state().approvals!.map((row) => delegationHeadline(row.items[0]!.request, row.items[0]!.fields));
    const ids: string[] = [];
    const hold = (goal: string, commodoreId?: Bird) => { const held = ask(goal, commodoreId); ids.push("approvalId" in held ? held.approvalId : ""); };
    // 한 말에서 나온 두 요청은 같은 상대여도 서로 다른 일이다.
    await bay.say("Look at the logs and tidy the docs", () => { hold("Read the logs"); hold("Tidy the docs"); });
    expect(cards()).toEqual(["Read the logs", "Tidy the docs"]);
    await bay.decide(ids.pop()!, false);

    await bay.say("Read the alerts too", async () => {
      hold("Read the logs and the alerts");
      expect(cards()).toEqual(["Read the logs and the alerts"]);
      expect(bay.state().star.attentionCount).toBe(1);
      expect(await bay.post("approval", { id: ids[0], approve: true })).toMatchObject({ status: 409, body: { error: "approval_being_revised" } });
      expect(code(() => bay.delegate({ approvalId: ids[0]! }))).toBe("approval_being_revised");
      bay.delegate({ approvalId: ids[0]!, drop: true });
    });
    // 두 장이 함께 보인 사건은 하나도 나가지 않았다.
    expect(bay.published.some((event) => event.op === "approvals" && event.approvals.some((row) => row.id === ids[0]) && event.approvals.some((row) => row.id === ids[1]))).toBe(false);
    expect(cards()).toEqual(["Read the logs and the alerts"]);

    // 치우지 않고 턴을 마치면 앞 요청도 조용히 사라지지 않는다.
    await bay.say("And the metrics", () => { hold("Read the logs, alerts and metrics"); expect(cards()).toHaveLength(1); });
    expect(cards()).toEqual(["Read the logs and the alerts", "Read the logs, alerts and metrics"]);
    expect(last(bay.published.filter((event) => event.op === "approvals"))).toMatchObject({ approvals: [{ id: ids[1] }, { id: ids[2] }], star: { attentionCount: 2 } });
    await bay.decide(ids[1]!, false);

    // 받는 사령관을 바꿔 다시 청해도 옛 카드와 함께 나갈 수 없다.
    await bay.say("Give it to Tern instead", async () => {
      hold("Read the logs, alerts and metrics", "tern");
      expect(bay.state().approvals).toMatchObject([{ id: ids[3], items: [{ commodoreId: "tern" }] }]);
      expect(await bay.post("approval", { id: ids[2], approve: true })).toMatchObject({ status: 409, body: { error: "approval_being_revised" } });
      bay.delegate({ approvalId: ids[2]!, drop: true });
    });
    expect(bay.state().approvals!.map((row) => row.id)).toEqual([ids[3]]);

    // 작전도 받는 이도 다른 별개의 일이면 그 턴 동안만 가려졌다가 돌아오고, 둘 다 보낼 수 있다.
    await bay.say("Separately, have Heron tidy the docs", () => {
      const other = bay.delegate({ task: { ...task, title: "Docs" }, delegations: [{ commodoreId: "heron", ...brief("Tidy the docs") }] });
      ids.push("approvalId" in other ? other.approvalId : "");
      expect(bay.state().approvals!.map((row) => row.id)).toEqual([ids[4]]);
    });
    expect(bay.state().approvals!.map((row) => row.id)).toEqual([ids[3], ids[4]]);
    for (const id of ids.slice(3)) await bay.decide(id, true);
    expect(bay.sent.map(({ to, text }) => [to, delegationHeadline(text)])).toEqual([["tern", "Read the logs, alerts and metrics"], ["heron", "Tidy the docs"]]);
  });

  it("steers unfinished work without asking again, and only the same Commodore's in the same operation on the person's word", async () => {
    const bay = harbor();
    await bay.settle();
    await bay.post("command", { mode: "full" });
    await bay.say("Fix login", () => { bay.delegate({ task, delegations: [{ commodoreId: "gull", ...brief("Center the tabs") }] }); });
    await bay.post("command", { mode: "ask" });
    // 대화를 비워도 끝나지 않은 일에는 이을 수 있다.
    await bay.host.runtime.clear();
    const [first] = bay.host.store.listDelegations();
    const change = { task: { id: first!.taskId }, delegations: [{ commodoreId: "gull", followUp: "Keep the tabs left" }] };
    const fullChange = { task: { id: first!.taskId }, delegations: [{ commodoreId: "gull", ...brief("Keep the tabs left") }] };
    await bay.say("Keep them left after all", () => {
      expect(bay.delegate(change)).toMatchObject({ taskId: first!.taskId, delegations: [{ status: "queued" }] });
      const held = { status: "awaiting_approval" };
      expect(code(() => bay.delegate({ ...change, task: { ...task, title: "New" } }))).toBe("follow_up_not_allowed");
      expect(bay.delegate({ ...fullChange, task: { ...task, title: "New" } })).toMatchObject(held);
      expect(bay.delegate({ ...change, delegations: [...change.delegations, { commodoreId: "tern", ...brief("Help") }] })).toMatchObject(held);
      // 같은 상대에게 갈 말이 승인을 기다리면 앞질러 나가지 않는다.
      expect(bay.delegate(change)).toMatchObject(held);
    });
    expect(bay.sent.map(({ to, text }) => [to, delegationHeadline(text)])).toEqual([["gull", "Center the tabs"], ["gull", "Keep the tabs left"]]);
    for (const { id } of bay.state().approvals!) await bay.decide(id, false);

    // 사람 말로 시작하지 않은 턴과 끝난 일은 면제하지 않는다.
    expect(bay.delegate(change)).toMatchObject({ status: "awaiting_approval" });
    await bay.decide(last(bay.state().approvals!).id, false);
    for (const { id } of [...bay.sent]) bay.report(id, "completed");
    await bay.host.runtime.waitForIdle();
    await bay.say("And make them bold", () => {
      expect(code(() => bay.delegate(change))).toBe("follow_up_not_allowed");
      expect(bay.delegate(fullChange)).toMatchObject({ status: "awaiting_approval" });
    });
    expect(bay.sent).toHaveLength(2);
  });

  it("keeps a steered delegation in its Theater and asks before it reaches a newcomer to the TaskForce", async () => {
    const theaters = [{ theaterId: "first", label: "First" }, { theaterId: "second", label: "Second" }];
    const members = [{ commodoreId: "gull", label: "Gull" }];
    const bay = harbor(undefined, {
      listCommodores: () => [{ commodoreId: "gull", label: "Gull", phase: "idle", acceptsMessage: true, openAsks: [], theaters }],
      listTaskforces: () => [{ taskforceId: "room", name: "Room", topic: "", members, chainPaused: false, judging: [], lastSeq: 0 }] as never,
      dispatchToTaskforce: () => ({ taskforceId: "room", taskforceName: "Room", memberIds: members.map((row) => row.commodoreId), seq: 1, at: 1 }) as never,
      readTaskforce: () => ({
        taskforceId: "room", name: "Room", topic: "", judging: [], chain: null, lastSeq: 1, entries: [],
        members: members.map((row) => ({ ...row, inRoom: true, phase: "turn", acceptsMessage: true, readSeq: 0 })),
      }) as never,
    });
    await bay.settle();
    await bay.post("command", { mode: "full" });
    await bay.say("Start", () => { bay.delegate({ task, delegations: [{ commodoreId: "gull", theaterId: "second", ...brief("A") }, { taskforceId: "room", ...brief("B") }] }); });
    await bay.post("command", { mode: "ask" });
    const id = bay.host.store.listTasks()[0]!.id;
    await bay.say("Change both", () => {
      bay.delegate({ task: { id }, delegations: [{ commodoreId: "gull", followUp: "A2" }, { taskforceId: "room", followUp: "B2" }] });
      expect(bay.host.store.listDelegations().find((row) => row.request === "A2")).toMatchObject({ theaterId: "second" });
      members.push({ commodoreId: "tern", label: "Tern" });
      expect(bay.delegate({ task: { id }, delegations: [{ taskforceId: "room", followUp: "B3" }] })).toMatchObject({ status: "awaiting_approval" });
    });
    expect(bay.host.store.listDelegations().map((row) => delegationHeadline(row.request, row.fields)).sort()).toEqual(["A", "A2", "B", "B2"]);
  });

  it("re-sends a failed delegation verbatim only when the person spoke after it failed", async () => {
    const bay = harbor();
    await bay.settle();
    await bay.post("command", { mode: "full" });
    const order = brief("Rebuild login\n" + "Rebuild ".repeat(55).trim(), { context: "Build failed earlier", constraints: "Tests pass ".repeat(35).trim() });
    const request = formatDelegationBrief(order);
    await bay.say("Build", () => { bay.delegate({ task, delegations: [{ commodoreId: "gull", ...order }] }); });
    await bay.post("command", { mode: "ask" });
    const { id } = bay.sent[0]!;
    await bay.say("Status?", () => {
      bay.report(id, "failed");
      expect(bay.delegate({ delegations: [{ retryOf: id }] })).toMatchObject({ status: "awaiting_approval" });
    });
    expect(bay.sent).toHaveLength(1);
    await bay.say("Try it again", async () => {
      expect(await bay.tool("admiral_delegate", { delegations: [{ commodoreId: "gull", ...brief("No operation") }] })).toMatchObject({ isError: true, structuredContent: { error: "invalid_operation" } });
      expect(await bay.tool("admiral_delegate", { delegations: [{ retryOf: id, commodoreId: "gull" }] })).toMatchObject({ isError: true, structuredContent: { error: "invalid_retry" } });
      expect(bay.delegate({ task: { id: bay.host.store.getDelegation(id)!.taskId }, delegations: [{ retryOf: id, commodoreId: "gull", followUp: "Something else" }] })).toMatchObject({ status: "awaiting_approval" });
      expect(await bay.tool("admiral_delegate", { delegations: [{ retryOf: id }] })).toMatchObject({ isError: false, structuredContent: { delegations: [{ status: "queued" }] } });
    });
    expect(bay.sent.map((row) => row.text)).toEqual([request, request]);
  });
});

describe("Admiral operation planning", () => {
  it("edits the plan only on its stage, as whole batches, and undoes them across a restart", async () => {
    const bay = harbor();
    await bay.settle();
    const revise = async (input: unknown) => {
      const { isError, structuredContent } = await bay.tool("admiral_plan", input);
      return isError ? structuredContent.error : structuredContent;
    };
    await bay.say("Make sign-in better", async () => {
      expect(await revise({ name: "Clear Harbor", edits: [ship("gull", "Login"), ship("tern", "Event prep")], options: [{ label: "Later", edits: [{ op: "hold", commodoreId: "tern" }] }] }))
        .toMatchObject({ ships: [{ shipId: "s1" }, { shipId: "s2" }] });
      expect(code(() => bay.delegate({ task, delegations: [{ commodoreId: "gull", ...brief("Now") }] }))).toBe("plan_turn");
      expect(await revise({ edits: [ship("heron", "Docs"), { ...ship("heron", "Copy"), why: " " }] })).toBe("why_required");
      expect(await revise({ edits: [{ op: "add", commodoreId: "ghost", goal: "x", why: "y" }] })).toBe("unknown_commodore");
      expect(await revise({ options: [{ label: "Later", edits: [{ op: "later", shipId: "s1" }] }] })).toBe("invalid_arguments");
    }, true);
    const drafted = bay.state().planning!;
    expect(drafted).toMatchObject({ name: "Clear Harbor", aim: "Make sign-in better", rev: 1, moves: [], ships: [{ id: "s1" }, { id: "s2" }] });
    expect(bay.host.store.transcriptRead().entries.filter((entry) => "planId" in entry && entry.planId === drafted.id).map((entry) => entry.kind)).toEqual(["message", "text"]);

    await bay.say("Drop Tern, bring Heron for docs", async () => { await revise({ edits: [{ op: "drop", shipId: "s2" }, ship("heron", "Docs", 2)] }); }, true);
    await bay.say("From the world", async () => {
      expect(await revise({ edits: [{ op: "drop", shipId: "s1" }] })).toBe("plan_read_only");
      expect(await revise({})).toMatchObject({ plan: { name: "Clear Harbor" } });
    });
    const changed = bay.state().planning!;
    expect(changed).toMatchObject({ rev: 2, ships: [{ id: "s1" }, { id: "s3", wave: 2 }], aside: [{ id: "s2", goal: "Event prep" }], moves: [{ by: "admiral" }] });

    // 배 카드의 편집은 사람이 본 편성에만 적용한다.
    expect(await bay.post("planEdit", { planId: changed.id, rev: 1, edit: { op: "recall", shipId: "s2" } })).toMatchObject({ status: 409, body: { error: "plan_changed", rev: 2 } });
    expect((await bay.post("planEdit", { planId: changed.id, rev: 2, edit: { op: "recall", shipId: "s2" } })).body.planning).toMatchObject({ rev: 3, aside: [] });
    await bay.restart();
    expect((await bay.post("planUndo", { planId: changed.id })).body.planning).toMatchObject({ rev: 4, ships: changed.ships, aside: changed.aside });
    expect((await bay.post("planUndo", { planId: changed.id, moveId: changed.moves[0]!.id })).body.planning).toMatchObject({ rev: 5, ships: drafted.ships, moves: [] });
    expect((await bay.post("planUndo", { planId: changed.id })).status).toBe(409);

    // 보류한 배를 또 내리면 곁에도 남지 않는다. 되돌리면 보류한 채로 돌아온다.
    await bay.say("Hold Tern", async () => { await revise({ edits: [{ op: "hold", shipId: "s2" }] }); }, true);
    await bay.say("Remove Tern", async () => { expect(await revise({ edits: [{ op: "drop", shipId: "s2" }] })).toMatchObject({ aside: [] }); }, true);
    expect((await bay.post("planUndo", { planId: changed.id })).body.planning).toMatchObject({ ships: [{ id: "s1" }], aside: [{ id: "s2" }] });
  });

  it("calls the plan off only when the person asks, from the stage or the chat, and leaves launched work alone", async () => {
    const bay = harbor();
    await bay.settle();
    const cancel = async () => (await bay.tool("admiral_plan", { cancel: true })).structuredContent;
    const draft = async (goal: string) => {
      await bay.say(goal, () => { bay.host.runtime.revisePlan({ edits: [ship("gull", goal)] }); }, true);
      return bay.state().planning!;
    };
    const sailed = await draft("Login");
    const { taskId } = (await bay.post<{ taskId: string }>("planLaunch", { planId: sailed.id, rev: sailed.rev })).body;
    await bay.host.runtime.waitForIdle();

    // 무대에서 한 말. 답은 대화에 남고, 그사이 보낸 말도 잃지 않는다.
    const first = await draft("Docs");
    await bay.say("Cancel this operation", async () => {
      bay.host.runtime.sendMessage("Then what is left?", "en", undefined, [], true);
      expect(await cancel()).toEqual({ cancelled: true });
      expect(await cancel()).toMatchObject({ error: "unknown_plan" });
    }, true);
    expect(last(bay.prompts)).toContain("Then what is left?");
    expect(bay.state().planning).toBeUndefined();
    expect(bay.host.store.transcriptRead().entries.findLast((entry) => entry.kind === "text")).not.toHaveProperty("planId");
    await bay.restart();
    expect(bay.state().planning).toBeUndefined();

    // 대화에서 한 말. 그 턴이 본 적 없는 새 입안은 건드리지 않는다.
    const second = await draft("Events");
    expect(second.id).not.toBe(first.id);
    await bay.say("Cancel the plan", async () => {
      expect((await bay.post("planClose", { planId: second.id })).status).toBe(200);
      bay.host.runtime.sendMessage("Start over", "en", undefined, [], true);
      expect(await cancel()).toMatchObject({ error: "unknown_plan" });
    });
    expect(bay.state().planning).toMatchObject({ aim: "Start over" });
    // 도는 턴에 건넸다가 읽히지 않고 돌아온 말도 잃지 않는다.
    bay.steer(true);
    await bay.say("Cancel the plan", async () => {
      bay.host.runtime.sendMessage("And after that?", "en", undefined, [], true);
      expect(await cancel()).toEqual({ cancelled: true });
    }, true);
    bay.steer(false);
    expect(last(bay.prompts)).toContain("And after that?");
    expect(bay.state().planning).toBeUndefined();
    await draft("Harbor");
    await bay.say("Cancel the plan", async () => { expect(await cancel()).toEqual({ cancelled: true }); });
    expect(bay.state().planning).toBeUndefined();
    expect(bay.host.store.getTask(taskId)).toMatchObject({ status: "active" });
    expect(bay.sent.map((row) => row.to)).toEqual(["gull"]);
  });

  it("takes a Commodore by exact name, keeps only the id, and names the crew when a reference is wrong", async () => {
    const asked: string[] = [];
    const bay = harbor(undefined, {
      askCommodore: (commodoreId) => ({ commodoreId, commodoreAlias: "Heron" }), connectQueryInbox: () => () => undefined,
      speakOnDeck: (commodoreId) => { asked.push(commodoreId); return new Promise(() => undefined); },
    });
    await bay.settle();
    const call = async (name: string, input: unknown) => (await bay.tool(name, input)).structuredContent;
    await bay.say("Plan it", async () => {
      // 번호에서 한 글자가 빠지면 짐작해 맞추지 않고, 쓸 수 있는 이름을 알려 준다.
      const typo = { names: ["Gull", "Tern", "Heron"], error: "unknown_commodore" };
      expect(await call("admiral_plan", { edits: [{ ...ship("tern", "Login"), commodoreId: "ter" }] })).toMatchObject({ ...typo, commodoreId: "ter", edit: 0 });
      expect(await call("admiral_plan", { edits: [{ ...ship("tern", "Login"), commodoreId: "tern gull" }] })).toMatchObject(typo);
      expect(await call("admiral_plan", {
        edits: [{ ...ship("tern", "Login"), commodoreId: " Tern " }], options: [{ label: "Add Heron", edits: [{ ...ship("heron", "Docs", 2), commodoreId: "Heron" }] }],
      })).toMatchObject({ ships: [{ commodoreId: "tern" }] });
      expect(await call("admiral_ask_commodore", { commodoreId: "Heron", question: "Ready?" })).toMatchObject({ error: "not_on_deck" });
      expect(await call("admiral_ask_commodore", { commodoreId: "Tern", question: "How long?" })).toMatchObject({ status: "asked" });
      expect(await call("admiral_ask_commodore", { commodoreId: "hero", question: "How long?" })).toMatchObject(typo);
    }, true);
    expect(asked).toEqual(["tern"]);

    // 그사이 이름이 서로 바뀌어도 짜 둔 편성과 제안은 처음 고른 사령관을 가리킨다.
    Object.assign(bay.labels, { tern: "Heron", heron: "Tern" });
    const plan = bay.state().planning!;
    const picked = (await bay.post("planEdit", { planId: plan.id, rev: plan.rev, edit: { op: "option", proposalId: plan.proposal!.id, optionId: "o1" } })).body.planning!;
    expect(picked.ships.map((row) => row.commodoreId)).toEqual(["tern", "heron"]);
    const { taskId } = (await bay.post<{ taskId: string }>("planLaunch", { planId: plan.id, rev: picked.rev })).body;
    expect(bay.sent.map((row) => row.to)).toEqual(["tern"]);

    await bay.host.runtime.waitForIdle();
    await bay.say("Send the next one, and read Gull", async () => {
      expect(await call("admiral_delegate", { operation: { id: taskId }, delegations: [{ commodoreId: "Tern", goal: "Write docs\n- Docs, shorter" }] })).toMatchObject({ status: "awaiting_approval", ships: [{ shipId: "s2" }] });
      expect(await call("admiral_delegate", { operation: task, delegations: [{ commodoreId: "gul", ...brief("Look") }] })).toMatchObject({ error: "unknown_commodore", index: 0, names: ["Gull", "Heron", "Tern"] });
      expect(await call("admiral_read_commodore", { commodoreId: "Gull" })).toMatchObject({ commodoreId: "gull" });
      expect(await call("admiral_list_commodores", { commodoreId: "gul" })).toMatchObject({ error: "unknown_commodore" });
    });
    // 승인을 기다리는 동안 이름이 바뀌어도 승인한 상대에게 간다. 이름이 겹치면 번호와 함께 되묻는다.
    Object.assign(bay.labels, { tern: "Gull", heron: "Lark" });
    await bay.decide(bay.state().approvals![0]!.id, true);
    expect(last(bay.sent).to).toBe("heron");
    await bay.say("Ask Gull", async () => {
      expect(await call("admiral_read_commodore", { commodoreId: "Gull" })).toMatchObject({
        error: "ambiguous_commodore", matches: [{ commodoreId: "gull", name: "Gull" }, { commodoreId: "tern", name: "Gull" }],
      });
    });
  });

  it("takes a proposed answer once: roster, the person's words and Admiral's next planning turn", async () => {
    const bay = harbor();
    await bay.settle();
    await bay.say("Ship it", async () => {
      await bay.tool("admiral_plan", { edits: [ship("gull", "Login")], options: [{ label: "Add Tern", edits: [ship("tern", "Tests")] }, { label: "Leave it" }] });
    }, true);
    // 물어 둔 것이 아직 유효하면 사람이 편성을 고쳐도 새 편성으로 다시 묻는다.
    const { id, rev } = bay.state().planning!;
    expect((await bay.post("planEdit", { planId: id, rev, edit: { op: "wave", shipId: "s1", wave: 3 } })).body.planning?.proposal?.options[0]?.ships).toHaveLength(2);
    const plan = bay.state().planning!;
    const [add] = plan.proposal!.options;
    expect(add!.ships).toHaveLength(2);
    expect(plan.ships).toHaveLength(1);
    const pick = { planId: plan.id, rev: plan.rev, edit: { op: "option", proposalId: plan.proposal!.id, optionId: add!.id } };
    const taken = (await bay.post("planEdit", pick)).body.planning!;
    expect(taken.ships).toEqual(add!.ships);
    expect(taken.proposal).toBeUndefined();
    expect(await bay.post("planEdit", pick)).toMatchObject({ status: 409, body: { error: "proposal_expired" } });
    await bay.host.runtime.waitForIdle();
    expect(last(bay.prompts)).toContain("Add Tern");
    expect(bay.host.store.transcriptRead().entries).toContainEqual(expect.objectContaining({ kind: "message", text: "Add Tern", planId: plan.id }));
  });

  it("lets Commodores talk on deck within one round per word of the person, then wakes Admiral once", async () => {
    const calls: { id: string; turn: Parameters<NonNullable<AdmiralCommodorePort["speakOnDeck"]>>[1]; say: (text: string) => void; fail: (code: string) => void; signal: AbortSignal }[] = [];
    const bay = harbor(undefined, {
      askCommodore: (commodoreId) => ({ commodoreId, commodoreAlias: commodoreId }), connectQueryInbox: () => () => undefined,
      speakOnDeck: (id, turn, signal) => new Promise((resolve, reject) => { calls.push({ id, turn, signal, say: resolve, fail: (code) => reject(new Error(code)) }); }),
    });
    await bay.settle();
    const talk = () => bay.state().planning!.talk.map((line) => [line.by === "commodore" ? line.commodoreId : line.by, line.status ?? line.text, ...(line.to ? [line.to] : [])]);
    const ask = async (commodoreId: string) => (await bay.tool("admiral_ask_commodore", { commodoreId, question: "First?" })).structuredContent;
    const answer = async (text: string) => { last(calls).say(text); await bay.settle(); };

    await bay.say("Ship it", async () => {
      await bay.tool("admiral_plan", { edits: [ship("gull", "Login"), ship("tern", "Tests", 2)] });
      expect(await ask("gull")).toEqual({ status: "asked" });
    }, true);
    expect(bay.state().planning).toMatchObject({ talking: true });
    expect(bay.prompts).toHaveLength(1);
    // 지목한 사령관은 앞말을 듣고 이어 말한다. 명단에 없는 이름은 지목으로 보지 않고, 그 줄은 어느 쪽이든 보이지 않는다.
    await answer("Login first.\nto: Tern");
    expect(last(calls)).toMatchObject({ id: "tern", turn: { from: "Gull", ask: "Login first.", next: ["Gull"] } });
    expect(last(calls).turn.said.map((line) => line.text)).toEqual(["Ship it", "Aye.", "Login first."]);
    let refused: unknown;
    bay.script.push(async () => { refused = await ask("tern"); });
    await answer("Then I test.\nto: Puffin");
    await bay.host.runtime.waitForIdle();
    expect(bay.prompts).toHaveLength(2);
    expect(last(bay.prompts)).toContain("Then I test.");
    expect(refused).toMatchObject({ error: "round_over" });
    expect(bay.state().planning).not.toHaveProperty("talking");
    expect(talk()).toEqual([["person", "Ship it"], ["admiral", "Aye."], ["gull", "Login first.", "tern"], ["tern", "Then I test."], ["admiral", "Aye."]]);

    // 서로 끝없이 넘겨도 한 사령관은 두 번까지다. 넘친 지목은 제독이 이어받는다.
    const plan = bay.state().planning!;
    const say = (text: string, commodoreId = "gull") => bay.post("planSay", { planId: plan.id, commodoreId, text });
    expect(await say("Hello", "heron")).toMatchObject({ status: 409, body: { error: "not_on_deck" } });
    expect((await say("How long?")).body.planning).toMatchObject({ talking: true });
    const from = calls.length;
    for (const to of ["Tern", "Gull", "Tern", "Gull"]) await answer(`Over to you.\nto: ${to}`);
    await bay.host.runtime.waitForIdle();
    expect(calls.slice(from - 1).map((call) => call.id)).toEqual(["gull", "tern", "gull", "tern"]);
    expect(last(bay.prompts)).toContain("limit of one talk");
    expect(bay.host.store.transcriptRead().entries).toContainEqual(expect.objectContaining({ kind: "message", text: "How long?", planId: plan.id }));

    // 사람이 끼어들면 하던 말은 자리도 남기지 않고, 제독을 따로 깨우지 않는다.
    await say("And you?");
    const cut = last(calls);
    const before = bay.prompts.length;
    await bay.say("Never mind", undefined, true);
    expect(cut.signal.aborted).toBe(true);
    cut.say("Too late");
    await bay.settle();
    await bay.host.runtime.waitForIdle();
    expect(bay.prompts).toHaveLength(before + 1);
    expect(JSON.stringify(talk())).not.toMatch(/thinking|Too late/);

    // 사람이 부른 배는 맡을 일이 정해질 때까지 떠나지 못한다. 답하지 못해도 제독이 이어받는다.
    const called = (await bay.post("planEdit", { planId: plan.id, rev: bay.state().planning!.rev, edit: { op: "add", commodoreId: "heron" } })).body.planning!;
    expect(last(called.ships)).toMatchObject({ commodoreId: "heron", goalOpen: true });
    expect(await bay.post("planLaunch", { planId: plan.id, rev: called.rev })).toMatchObject({ status: 409, body: { error: "plan_goal_open" } });
    bay.script.push(async () => { await bay.tool("admiral_plan", { edits: [{ op: "set", shipId: last(called.ships).id, goal: "Docs" }] }); });
    last(calls).fail("commodore_slow");
    await bay.settle();
    await bay.host.runtime.waitForIdle();
    expect(talk()).toContainEqual(["heron", "failed"]);
    expect(last(bay.state().planning!.ships)).not.toHaveProperty("goalOpen");

    // 콘솔이 꺼지면 하던 말은 답하지 못한 것으로 닫히고 스스로 다시 돌지 않는다. 개시하면 도는 말도 거둔다.
    await say("Still there?");
    await bay.restart();
    expect(bay.state().planning).not.toHaveProperty("talking");
    expect(last(talk())).toEqual(["gull", "failed"]);
    // 말이 따로 저장되기 전의 입안은 대화 기록과 사령관의 세 줄 답을 말로 옮긴다.
    await bay.restart(() => {
      const file = path.join(bay.dir, "admiral/plan.json");
      const saved = JSON.parse(fs.readFileSync(file, "utf8"));
      delete saved.record.plan.talk;
      saved.record.plan.consults = [{ id: "q1", commodoreId: "tern", question: "How?", status: "answered", at: Date.now() + 1, approach: "Test first.", fallback: "Retry.", check: "Green." }];
      fs.writeFileSync(file, JSON.stringify(saved));
    });
    expect(bay.state().planning!.consults).toEqual([]);
    expect(talk()[0]).toEqual(["person", "Ship it"]);
    expect(last(talk())).toEqual(["tern", "Test first. Retry. Green."]);
    await say("Last word?");
    expect((await bay.post("planLaunch", { planId: plan.id, rev: bay.state().planning!.rev })).status).toBe(200);
    expect(last(calls).signal.aborted).toBe(true);
  });

  it("tells the person who left, and hands each Commodore only what was said with them on deck", async () => {
    const lines: Partial<Record<string, string>> = { gull: "Address box first.", tern: "I test on a phone.", heron: "I wait." };
    const bay = harbor(undefined, {
      askCommodore: (commodoreId) => ({ commodoreId, commodoreAlias: commodoreId }), connectQueryInbox: () => () => undefined,
      speakOnDeck: async (id) => lines[id]!,
      // 평소 세션으로 말한 사령관은 이미 안다.
      recallsDeck: (id) => id === "heron",
    });
    await bay.settle();
    await bay.say("Ship it", async () => {
      await bay.tool("admiral_plan", { name: "Smooth pay", edits: [ship("gull", "Login"), ship("heron", "Docs"), ship("tern", "Tests", 2), ship("gull", "Polish", 3)] });
    }, true);
    const plan = bay.state().planning!;
    for (const [id, text] of [["gull", "Where first?"], ["heron", "Ready?"], ["tern", "On what?"]] as const) {
      await bay.post("planSay", { planId: plan.id, commodoreId: id, text });
      await bay.settle();
      await bay.host.runtime.waitForIdle();
    }
    const input = { planId: plan.id, rev: bay.state().planning!.rev };
    await bay.post("planLaunch", input);
    const { taskId } = (await bay.post<{ taskId: string }>("planLaunch", input)).body;
    const notices = () => bay.host.store.transcriptRead().entries.filter((entry) => entry.kind === "text" && entry.launched);
    expect(notices()).toEqual([expect.objectContaining({ text: "“Smooth pay” is under way. Gull and Heron left first. Tern follows once wave 1 is done. The remaining work starts as each wave before it finishes." })]);
    expect(notices()[0]).not.toHaveProperty("turnId");
    expect(launchedText("막힘없는 결제", departedText([["보리", "마루"], ["단풍"], ["솔"]], "ko"), "ko")).toBe("〈막힘없는 결제〉 작전을 개시했어요. 보리와 마루가 먼저 떠났어요. 단풍은 1진이 끝나면, 솔은 2진이 끝나면 떠나요.");
    const [toGull, toHeron] = bay.sent.map((row) => row.text);
    expect(toGull).toContain("Said with you while planning");
    expect(toGull).toContain("- Person: Where first?\n- You: Address box first.");
    expect(toGull).not.toContain("phone");
    expect(toHeron).not.toContain("while planning");
    // 다음 진의 것은 다시 떠도 남는다. 다른 사령관에게 넘기면 남의 말이므로 싣지 않는다.
    await bay.restart();
    expect(notices()).toHaveLength(1);
    await bay.say("Give the tests to Heron now", () => {
      const held = bay.delegate({ task: { id: taskId }, delegations: [{ shipId: "s3", commodoreId: "heron" }] });
      expect(held).toMatchObject({ status: "awaiting_approval" });
    });
    const [approval] = bay.state().approvals!;
    expect(approval!.items[0]!.request).not.toContain("phone");
    await bay.decide(approval!.id, false);
    for (const goal of ["Login", "Docs"]) bay.report(byGoal(bay, goal).id, "completed");
    expect(last(bay.sent)).toMatchObject({ to: "tern", text: expect.stringContaining("- You: I test on a phone.") });
    bay.report(byGoal(bay, "Tests").id, "completed");
    expect(last(bay.sent).text).toContain("Polish");
    expect(last(bay.sent).text).not.toContain("while planning");
  });

  it("closes a talk that runs too long and tells Admiral who never answered", async () => {
    const signals: AbortSignal[] = [];
    const bay = harbor(undefined, {
      askCommodore: (commodoreId) => ({ commodoreId, commodoreAlias: commodoreId }), connectQueryInbox: () => () => undefined,
      speakOnDeck: (_id, _turn, signal) => { signals.push(signal); return new Promise(() => undefined); },
    });
    await bay.settle();
    await bay.say("Ship it", async () => {
      await bay.tool("admiral_plan", { edits: [ship("gull", "Login")] });
      await bay.tool("admiral_ask_commodore", { commodoreId: "gull", question: "First?" });
    }, true);
    await vi.advanceTimersByTimeAsync(COUNCIL_LIMITS.roundMs - 1);
    expect(bay.state().planning).toMatchObject({ talking: true });
    await vi.advanceTimersByTimeAsync(1);
    await bay.host.runtime.waitForIdle();
    expect(signals[0]!.aborted).toBe(true);
    expect(bay.state().planning).not.toHaveProperty("talking");
    expect(bay.state().planning!.talk).toContainEqual(expect.objectContaining({ commodoreId: "gull", status: "failed" }));
    expect(last(bay.prompts)).toMatch(/limit of one talk[^]*commodore_slow/u);
  });

  it("closes a talk at once when the Commodore spoken to is already deleted", async () => {
    const bay = harbor(undefined, {
      askCommodore: (commodoreId) => ({ commodoreId, commodoreAlias: commodoreId }), connectQueryInbox: () => () => undefined,
      speakOnDeck: () => { throw new Error("unknown_commodore"); },
    });
    await bay.settle();
    await bay.say("Ship it", () => { bay.host.runtime.revisePlan({ edits: [ship("gull", "Login")] }); }, true);
    await bay.post("planSay", { planId: bay.state().planning!.id, commodoreId: "gull", text: "Where first?" });
    await bay.settle();
    await bay.host.runtime.waitForIdle();
    expect(bay.state().planning).not.toHaveProperty("talking");
    expect(bay.state().planning!.talk).toContainEqual(expect.objectContaining({ commodoreId: "gull", status: "failed" }));
    expect(last(bay.prompts)).toContain("unknown_commodore");
  });

  it("launches what the person saw while Admiral is mid-sentence, without dropping other queued work", async () => {
    const bay = harbor();
    await bay.settle();
    await bay.say("Ship it", () => { bay.host.runtime.revisePlan({ edits: [ship("gull", "Login")] }); }, true);
    const plan = bay.state().planning!;
    bay.script.push(() => new Promise(() => undefined));
    bay.host.runtime.sendMessage("One more thought", "en", undefined, [], true);
    await bay.settle();
    bay.host.runtime.sendMessage("Queued on the stage", "en", undefined, [], true);
    bay.host.runtime.sendMessage("From my phone", "en");
    expect(await bay.post("planLaunch", { planId: plan.id, rev: plan.rev - 1 })).toMatchObject({ status: 409, body: { error: "plan_changed" } });
    expect(bay.sent).toEqual([]);
    const launched = await bay.post<{ taskId: string; state: AdmiralStateView }>("planLaunch", { planId: plan.id, rev: plan.rev });
    const again = await bay.post<{ taskId: string }>("planLaunch", { planId: plan.id, rev: plan.rev });
    expect(again.body.taskId).toBe(launched.body.taskId);
    expect(bay.sent.map((row) => row.to)).toEqual(["gull"]);
    expect(launched.body.state.planning).toBeUndefined();
    await bay.host.runtime.waitForIdle();
    expect(last(bay.prompts)).toContain("From my phone");
    expect(bay.prompts.some((prompt) => prompt.includes("Queued on the stage"))).toBe(false);
  });
});

describe("Admiral operation waves", () => {
  const launch = async (bay: Harbor, ships = [ship("gull", "One"), ship("gull", "Uno"), ship("tern", "Two", 2), ship("heron", "Three", 3)]) => {
    await bay.settle();
    await bay.say("Three waves", () => { bay.host.runtime.revisePlan({ name: "Tide", edits: ships }); }, true);
    const plan = bay.state().planning!;
    return (await bay.post<{ taskId: string }>("planLaunch", { planId: plan.id, rev: plan.rev })).body.taskId;
  };

  it("sends each wave once after the one before it, holds on failure, and lets the person move on", async () => {
    const bay = harbor();
    const taskId = await launch(bay);
    expect(bay.sent.map((row) => delegationHeadline(row.text))).toEqual(["One", "Uno"]);
    expect(bay.host.store.getTask(taskId)).toMatchObject({ status: "active", emoji: "⚓", upcoming: [{ goal: "Two" }, { goal: "Three" }] });

    // 같은 사령관의 다른 배가 끝나도 막힌 배를 대신하지 않는다.
    bay.report(byGoal(bay, "One").id, "failed");
    bay.report(byGoal(bay, "Uno").id, "completed");
    expect(bay.sent).toHaveLength(2);
    expect(bay.host.store.getTask(taskId)).toMatchObject({ status: "attention", hold: { reason: "build broke" } });
    expect(bay.host.store.pendingReports().map(({ delegation }) => delegation.id)).toContain(byGoal(bay, "One").id);

    await bay.restart();
    expect(bay.sent).toHaveLength(2);
    expect((await bay.post("advance", { taskId })).status).toBe(200);
    expect(await bay.post("advance", { taskId })).toMatchObject({ status: 409, body: { error: "operation_not_held" } });
    expect(bay.sent.map((row) => row.to)).toEqual(["gull", "gull", "tern"]);

    // 꺼져 있는 동안 끝난 앞 진도 이어서 보낸다. 3진은 사람이 넘긴 실패를 다시 기다리지 않는다.
    const two = byGoal(bay, "Two").id;
    await bay.restart(() => bay.report(two, "completed"));
    expect(bay.sent.map((row) => row.to)).toEqual(["gull", "gull", "tern", "heron"]);
    expect(bay.host.store.getTask(taskId)?.upcoming).toBeUndefined();
  });

  it("carries what earlier waves actually reported into the next orders, and says so when there is nothing", async () => {
    const bay = harbor();
    const taskId = await launch(bay, [ship("gull", "Find the cause"), ship("heron", "Check alerts"), ship("tern", "Write the notice", 2), ship("gull", "Post it", 3)]);
    const analysis = `The session store ran out of connections. See /Users/me/report.md. ${"detail ".repeat(3_000)}`;
    bay.report(byGoal(bay, "Find the cause").id, "completed", { summary: "Cause found", text: analysis });
    bay.report(byGoal(bay, "Check alerts").id, "failed");
    expect((await bay.post("advance", { taskId })).status).toBe(200);
    const notice = last(bay.sent).text;
    expect(notice.startsWith("# Goal\nWrite the notice")).toBe(true);
    expect(notice).toContain("[Gull · Find the cause] completed\nCause found");
    expect(notice).toContain("The session store ran out of connections. See /Users/me/report.md.");
    expect(notice).toContain("cut here for length");
    expect(notice).toContain("[Heron · Check alerts] failed — build broke\nNo result was reported.");
    expect(notice.length).toBeLessThan(13_000);
    // 원장과 화면의 요약에는 위임 글만 남고 첫 줄 제목에 Goal이 나오지 않는다.
    const { id, request } = byGoal(bay, "Write the notice");
    expect(request).not.toContain("session store");
    expect(bay.host.store.transcriptRead().entries.findLast((entry) => entry.kind === "delegation" && entry.delegationId === id)).toMatchObject({ summary: "Write the notice" });

    // 저절로 떠나는 진과, 그대로 다시 맡기는 배에도 그때의 보고가 실린다.
    bay.report(id, "completed", { summary: "Three sentences" });
    expect(last(bay.sent)).toMatchObject({ to: "gull", text: expect.stringContaining("[Tern · Write the notice] completed\nThree sentences") });
    const post = last(bay.sent).id;
    bay.report(post, "failed");
    await bay.say("Try that again", () => { bay.delegate({ delegations: [{ retryOf: post }] }); });
    expect(bay.sent).toHaveLength(5);
    expect(last(bay.sent).text).toContain("[Tern · Write the notice] completed\nThree sentences");
  });

  it("sends a waiting ship once when the person asks for it in words while the first wave is unfinished", async () => {
    const bay = harbor();
    const ships = [ship("gull", "Find the cause"), ship("tern", "Write the notice", 2)];
    // 모델이 글을 바꿔 새 위임처럼 맡겨도 그 배의 일이다. 내용이 바뀌었으니 승인을 받는다.
    const first = await launch(bay, ships);
    const lead = byGoal(bay, "Find the cause").id;
    bay.report(lead, "blocked", { summary: "Which day?" });
    await bay.say("That is enough, send the next wave", async (prompt) => {
      expect(prompt).toContain('"shipId":"s2","to":"Tern"');
      expect(await bay.tool("admiral_delegate", { operation: { id: first }, delegations: [{ commodoreId: "tern", goal: "Write the notice\n- Please draft a short notice" }] }))
        .toMatchObject({ isError: false, structuredContent: { status: "awaiting_approval", ships: [{ shipId: "s2" }] } });
    });
    // 고친 요청이 승인을 기다리는 동안 앞 진이 끝나도 옛 편성으로 먼저 떠나지 않는다.
    bay.report(lead, "completed");
    expect(bay.sent).toHaveLength(1);
    await bay.decide(bay.state().approvals![0]!.id, true);
    expect(bay.host.store.getTask(first)?.upcoming).toBeUndefined();
    await bay.restart();
    expect(bay.sent.map((row) => row.to)).toEqual(["gull", "tern"]);
    bay.report(last(bay.sent).id, "completed");
    expect(bay.host.store.getTask(first)?.status).toBe("completed");

    // 편성 그대로면 승인 없이 떠나고, 앞 진은 답을 기다리는 채로 남는다.
    const second = await launch(bay, ships);
    const waiting = last(bay.sent).id;
    bay.report(waiting, "blocked", { summary: "Which day?" });
    await bay.say("Good enough, send the next one", async () => {
      expect(await bay.tool("admiral_manage_operation", { action: "advance" })).toMatchObject({ isError: false, structuredContent: { operationId: second, ships: [{ shipId: "s2" }] } });
      expect(await bay.tool("admiral_manage_operation", { action: "advance" })).toMatchObject({ isError: true, structuredContent: { error: "no_waiting_wave" } });
      expect(await bay.tool("admiral_delegate", { operation: { id: second }, delegations: [{ shipId: "s2" }] })).toMatchObject({ isError: true, structuredContent: { error: "ship_not_waiting" } });
    });
    expect(bay.state().approvals).toEqual([]);
    expect(last(bay.sent).text).toContain("waiting for an answer — Which day?");
    expect(bay.host.store.getDelegation(waiting)).toMatchObject({ status: "waiting_input", needsAttention: true });
    bay.report(waiting, "completed");
    expect(bay.sent.map((row) => row.to)).toEqual(["gull", "tern", "gull", "tern"]);
  });

  it("lets one ship leave early and keeps the rest of its wave, later waves and unrelated work in order", async () => {
    const bay = harbor();
    const taskId = await launch(bay, [ship("gull", "One"), ship("tern", "Two", 2), ship("heron", "Dos", 2), ship("gull", "Three", 3)]);
    const other = { ...task, title: "Unrelated" };
    await bay.say("Send Tern now, and have Heron look at something else", async () => {
      expect(await bay.tool("admiral_delegate", { delegations: [{ shipId: "s2" }] })).toMatchObject({ isError: false, structuredContent: { delegations: [{ commodoreId: "tern" }] } });
      // 다른 작전으로 맡기면 기다리는 배의 일인지 밝히게 한다. 다른 일이라고 하면 배는 그대로 기다린다.
      expect(await bay.tool("admiral_delegate", { operation: other, delegations: [{ commodoreId: "heron", ...brief("Something else") }] }))
        .toMatchObject({ isError: true, structuredContent: { error: "ship_waiting", waiting: [{ operationId: taskId, shipId: "s3" }], ifThatWork: { operation: { id: taskId }, delegations: [{ shipId: "s3" }] } } });
      expect(bay.delegate({ task: other, delegations: [{ commodoreId: "heron", ...brief("Something else"), separate: true }] })).toMatchObject({ status: "awaiting_approval" });
    });
    expect(bay.host.store.getTask(taskId)?.upcoming?.map((row) => row.goal)).toEqual(["Dos", "Three"]);
    // 먼저 떠난 같은 진의 배를 기다리지 않고, 3진은 2진 둘을 모두 기다린다.
    bay.report(byGoal(bay, "One").id, "completed");
    expect(bay.sent.map((row) => row.to)).toEqual(["gull", "tern", "heron"]);
    bay.report(byGoal(bay, "Dos").id, "completed");
    expect(bay.sent).toHaveLength(3);
    bay.report(byGoal(bay, "Two").id, "completed");
    expect(bay.sent.map((row) => row.to)).toEqual(["gull", "tern", "heron", "gull"]);
  });

  it("asks the person when a ship that left early stopped for lack of a result that has now arrived, and passes it on once", async () => {
    const bay = harbor();
    const taskId = await launch(bay, [ship("gull", "Price the refunds"), ship("tern", "Write the notice", 2)]);
    // 결과 보고를 끈 수준에서도 사람이 정할 일은 알린다.
    bay.host.store.setReportLevel("attention_only");
    const lead = byGoal(bay, "Price the refunds").id;
    const reports = () => bay.prompts.filter((prompt) => prompt.startsWith("[Automatic delegation report"));
    bay.asks(lead, "Which month?");
    await vi.advanceTimersByTimeAsync(20_000);
    let notice = "";
    await bay.say("Good enough, send the next wave", async () => {
      await bay.tool("admiral_manage_operation", { action: "advance" });
      notice = last(bay.sent).id;
      // 막히기 전에 한 말은 다시 보내라는 승인이 아니다.
      bay.report(notice, "blocked", { summary: "No result to write from" });
      expect(bay.delegate({ delegations: [{ retryOf: notice }] })).toMatchObject({ status: "awaiting_approval" });
    });
    await bay.decide(bay.state().approvals![0]!.id, false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(reports().some((prompt) => prompt.includes('"stranded"'))).toBe(false);

    bay.asks(lead);
    bay.report(lead, "completed", { summary: "Refunds come to 300" });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(last(reports())).toContain(`"stranded":[{"delegationId":"${notice}","to":"Tern"`);
    expect(last(reports())).toContain("do not resume by themselves");
    // 서버가 저절로 다시 보내지는 않는다.
    expect(bay.sent).toHaveLength(2);

    await bay.say("Yes, pass it on", async (prompt) => {
      expect(prompt).toContain(notice);
      expect(await bay.tool("admiral_delegate", { delegations: [{ retryOf: notice }] })).toMatchObject({ isError: false, structuredContent: { delegations: [{ commodoreId: "tern", status: "queued" }] } });
      expect(await bay.tool("admiral_delegate", { delegations: [{ retryOf: notice }] })).toMatchObject({ isError: true, structuredContent: { error: "already_retried" } });
    });
    expect(bay.state().approvals).toEqual([]);
    expect(last(bay.sent)).toMatchObject({ to: "tern", text: expect.stringMatching(/^# Goal\nWrite the notice[^]*\[Gull · Price the refunds\] completed\nRefunds come to 300/u) });
    await bay.restart();
    bay.report(last(bay.sent).id, "completed");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(bay.sent.map((row) => row.to)).toEqual(["gull", "tern", "tern"]);
    expect(bay.host.store.getTask(taskId)?.status).toBe("completed");
  });

  it("takes the answer when the person had the objective folded, and still stops when it was folded without one", async () => {
    const bay = harbor();
    await launch(bay, [ship("gull", "Find the cause"), ship("tern", "Write the notice", 2)]);
    const board: { status: "open" | "archived"; archived: boolean } & Omit<AdmiralObjectiveDetail, "status" | "archived"> = {
      objectiveId: "cause", commodoreId: "gull", title: "Cause", status: "open", archived: false, commenced: false, missionsDone: 0, missionsTotal: 0, criteriaTotal: 0, criteriaMet: 0, updatedAt: 1,
    };
    bay.objectives.push(board);
    const fold = (archived: boolean) => {
      Object.assign(board, { status: archived ? "archived" : "open", archived });
      bay.events.publish(OBJECTIVE_CHANNEL, { op: "upsert", commodoreId: "gull", objectiveId: "cause", objective: { id: "cause", archived } });
    };
    const lead = byGoal(bay, "Find the cause");
    bay.log(lead.id, { kind: "tool", name: "objective", action: "add", ok: true, objectiveId: "cause" });
    bay.report(lead.id, "blocked", { summary: "No model to run it" });
    // 목표가 열려 있으면 아직 일하는 중일 수 있다. 그대로 다시 맡겨도 승인을 받는다.
    await bay.say("Try again", () => { expect(bay.delegate({ delegations: [{ retryOf: lead.id }] })).toMatchObject({ status: "awaiting_approval" }); });
    await bay.post("command", { mode: "full" });
    const again = async (note: string) => {
      let id = "";
      await bay.say(note, () => {
        const sent = bay.delegate({ task: { id: lead.taskId }, delegations: [{ commodoreId: "gull", followUp: note, retryOf: last(bay.sent).id }] });
        id = "taskId" in sent ? sent.delegations[0]!.delegationId : "";
      });
      bay.log(id, { kind: "wake", reasons: [] });
      return id;
    };
    // 접는 순간에는 아직 답하는 중이다. 답 없이 턴이 끝나면 지금처럼 멈춘다.
    const silent = await again("Fold the objective");
    fold(true);
    expect(bay.host.store.getDelegation(silent)).toMatchObject({ status: "working", needsAttention: false });
    bay.log(silent, { kind: "result", outcome: "ok" });
    expect(bay.host.store.getDelegation(silent)).toMatchObject({ status: "failed", attentionReason: "objective_archived" });
    expect(bay.host.store.getTask(lead.taskId)?.hold).toMatchObject({ reason: "objective_archived" });

    fold(false);
    const answered = await again("Fold the objective and just read the table");
    fold(true);
    expect(bay.host.store.getTask(lead.taskId)?.hold).toBeUndefined();
    bay.report(answered, "completed", { summary: "Connections ran out at 8 pm" });
    expect(bay.host.store.getDelegation(answered)).toMatchObject({ status: "completed", summary: "Connections ran out at 8 pm", needsAttention: false });
    expect(last(bay.sent)).toMatchObject({ to: "tern", text: expect.stringContaining("Connections ran out at 8 pm") });
  });

  it("finishes a launch interrupted between the ledger and delivery without sending anything twice", async () => {
    const bay = harbor();
    const taskId = await launch(bay);
    const file = path.join(bay.dir, "admiral/tasks.json");
    const [first, second] = [byGoal(bay, "One").id, byGoal(bay, "Uno").id];
    await bay.host.dispose();
    const ledger = JSON.parse(fs.readFileSync(file, "utf8")) as { tracking: Record<string, object>; delegations: { id: string; commodoreMessageSeq?: number }[] };
    for (const id of [first, second]) ledger.tracking[id] = { delivery: "pending" };
    for (const row of ledger.delegations) delete row.commodoreMessageSeq;
    fs.writeFileSync(file, JSON.stringify(ledger));
    bay.sent.splice(bay.sent.findIndex((row) => row.id === second), 1);
    await bay.restart();
    expect(bay.sent.map((row) => row.id)).toEqual([first, second]);
    expect(bay.host.store.getTask(taskId)?.status).toBe("active");
  });

  it("pauses an opted-out Admiral before any delivery, report or routine and preserves individual restarts", async () => {
    const bay = harbor();
    const taskId = await launch(bay);
    const [first, second] = bay.sent.map((row) => row.id);
    const store = bay.host.store;
    const once = store.upsertRoutine({ name: "Once", task: "Check", schedule: { kind: "once", at: Date.now() + 1000 } }, "person");
    const repeat = store.upsertRoutine({ name: "Repeat", task: "Check", schedule: { kind: "every", minutes: 30 } }, "person");
    const prompts = bay.prompts.length;
    bay.sent.pop();
    await bay.restart(() => {
      const file = path.join(bay.dir, "admiral/tasks.json");
      const ledger = JSON.parse(fs.readFileSync(file, "utf8"));
      ledger.tasks.push({ id: "invalid" });
      for (const row of ledger.delegations) {
        delete row.commodoreMessageSeq;
        ledger.tracking[row.id] = { delivery: "pending" };
      }
      fs.writeFileSync(file, JSON.stringify(ledger));
    }, () => {});
    await bay.restart();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(bay.prompts).toHaveLength(prompts);
    expect(bay.sent.map((row) => row.id)).toEqual([first]);
    expect(bay.host.store.getDelegation(first!)).toMatchObject({ commodoreMessageSeq: 1 });
    expect(bay.host.store.getDelegation(second!)).toMatchObject({ status: "failed", attentionReason: "admiral_delivery_paused" });
    expect(bay.state().run.routineNextRuns).toEqual({});
    await bay.say("Retry Uno", () => {
      bay.delegate({ task: { id: taskId }, delegations: [{ retryOf: second! }] });
    });
    expect(bay.sent).toHaveLength(2);
    bay.report(first!, "completed");
    bay.report(last(bay.sent).id, "completed");
    expect(bay.host.store.getTask(taskId)?.hold?.reason).toBe("admiral_wave_paused");
    expect((await bay.post("advance", { taskId })).status).toBe(200);
    await bay.post("routineToggle", { routineId: repeat.id, enabled: true });
    await bay.restart();
    expect(bay.sent).toHaveLength(3);
    bay.report(byGoal(bay, "Two").id, "completed");
    expect(bay.sent).toHaveLength(4);
    expect(last(bay.sent).text).toContain("Three");
    expect(bay.state().run.routineNextRuns).toEqual({ [repeat.id]: expect.any(Number) });
    expect(bay.state().routines.find((item) => item.id === once.id)?.enabled).toBe(false);
    const resumed = await bay.post("routineToggle", { routineId: once.id, enabled: true });
    expect(resumed.body.routines.map((item) => item.id)).toEqual([repeat.id]);
    await bay.host.runtime.waitForIdle();
    expect(bay.prompts.filter((prompt) => prompt.includes("[scheduled routine wake] Once"))).toHaveLength(1);
    await bay.host.dispose();
  });

  it("records missed updates without waking Admiral or exposing private replies, then reports new events normally", async () => {
    let inbox!: Parameters<NonNullable<AdmiralCommodorePort["connectQueryInbox"]>>[0];
    let queryId = "";
    const bay = harbor(undefined, {
      askCommodore: (commodoreId, query) => {
        queryId = query.queryId;
        return { commodoreId, commodoreAlias: "Gull" };
      },
      connectQueryInbox: (next) => { inbox = next; return () => {}; },
    });
    await launch(bay);
    const before = bay.prompts.length;
    await bay.restart(() => {
      bay.report(bay.sent[0]!.id, "completed", { summary: "Old result" });
      fs.writeFileSync(path.join(bay.dir, "admiral/commodore-questions.json"), JSON.stringify({
        version: 1, questions: [{
          id: "q", commodoreId: "gull", commodoreAlias: "Gull", status: "answered", answer: "private detail",
          askedAt: Date.now(), settledAt: Date.now(), expiresAt: Date.now() + 1000,
        }],
      }));
    }, () => {});
    const transcript = bay.host.store.transcriptRead().entries;
    expect(JSON.stringify(transcript)).not.toContain("private detail");
    expect(transcript.at(-2)).toMatchObject({ kind: "text", text: expect.stringContaining("Old result") });
    expect(transcript.at(-1)).toMatchObject({ kind: "text", text: expect.stringContaining("Gull") });
    await bay.restart();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(bay.prompts).toHaveLength(before);
    expect(bay.host.store.transcriptRead().entries).toEqual(transcript);
    await bay.say("Ask again", async () => {
      await bay.tool("admiral_ask_commodore", { commodoreId: "gull", question: "Ready?" });
    });
    inbox.reply({ commodoreId: "gull", queryId, text: "Fresh answer", tools: [] });
    await bay.host.runtime.waitForIdle();
    expect(last(bay.prompts)).toContain("Fresh answer");
    bay.report(bay.sent[1]!.id, "completed", { summary: "New result" });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(last(bay.prompts)).toContain("New result");
    await bay.host.dispose();
  });

  it("answers a question in one place, telling the person what was wrong and who never replied", async () => {
    let inbox!: Parameters<NonNullable<AdmiralCommodorePort["connectQueryInbox"]>>[0];
    const asked: { to: string; id: string; question: string }[] = [];
    const bay = harbor(undefined, {
      askCommodore: (to, { queryId, question }) => { asked.push({ to, id: queryId, question }); return { commodoreId: to, commodoreAlias: names[to as Bird] }; },
      connectQueryInbox: (next) => { inbox = next; return () => undefined; },
    });
    await bay.settle();
    const ask = (input: object) => bay.tool("admiral_ask_commodore", input);
    const rows = () => bay.host.store.transcriptRead({ limit: 100 }).entries;
    const texts = () => rows().flatMap((entry) => entry.kind === "text" ? [entry] : []);
    const reply = async (at: number, text: string | null, answer: string) => {
      bay.script.push(() => answer);
      const { to, id } = asked[at]!;
      if (text === null) inbox.failed({ commodoreId: to, queryId: id, code: "commodore_no_reply", tools: [] });
      else inbox.reply({ commodoreId: to, queryId: id, text, tools: [] });
      await bay.host.runtime.waitForIdle();
    };
    await bay.say("Why late?", async () => {
      await ask({ commodoreId: "gull", question: "Was mail late?" });
      await ask({ commodoreId: "tern", question: "Is /Users/me/site/page.tsx slow?" });
    });
    // 이어 물은 말은 새로 보내지 않고 기다리는 질문에 잇는다.
    await bay.say("Only work mail?", async () => {
      expect((await ask({ queryId: asked[0]!.id })).structuredContent).toMatchObject({ status: "pending" });
      expect((await ask({ queryId: "none" })).structuredContent).toMatchObject({ error: "unknown_query" });
      expect((await ask({ commodoreId: "gull" })).structuredContent).toMatchObject({ error: "invalid_arguments" });
    });
    expect(asked.map(({ to }) => to)).toEqual(["gull", "tern"]);
    const [first, second] = rows().filter((entry) => entry.kind === "message").map((entry) => entry.seq);
    expect(rows().flatMap((entry) => entry.kind === "question" ? [[entry.commodoreAlias, entry.messageSeq, !!entry.joined]] : []))
      .toEqual([["Gull", first, false], ["Tern", first, false], ["Gull", second, true]]);
    expect(texts().map((entry) => entry.messageSeq)).toEqual([first, second]);

    // 먼저 온 답부터 전한다. 바로잡은 말은 떼어 저장하고, 쓰는 동안에도 보이지 않는다.
    await reply(0, "On time", 'Work mail was refused.\n@@fix {"before":"Aye.","after":"It was on time."}\n@@fix {"before":"Never said","after":"Pages are fine."}');
    const one = last(texts());
    expect(one).toMatchObject({
      text: "Work mail was refused.\n\nPages are fine.",
      answer: { questionIds: [asked[0]!.id], asked: [{ seq: first, text: "Why late?" }, { seq: second, text: "Only work mail?" }], fixes: [{ before: "Aye.", after: "It was on time." }] },
    });
    expect(one.answer).not.toHaveProperty("replaces");
    expect(JSON.stringify(bay.published.filter((event) => event.op === "live"))).not.toContain("@@f");

    // 다음 결말은 같은 답을 대신하고, 앞서 바로잡은 말을 잇는다. 못 받은 질문은 한 번만 스스로 다시 묻는다.
    bay.script.push(async () => { await ask({ commodoreId: "tern", question: "Third page?" }); return "Mail is fine. Asking again about the page."; });
    inbox.failed({ commodoreId: "tern", queryId: asked[1]!.id, code: "commodore_no_reply", tools: [] });
    await bay.host.runtime.waitForIdle();
    expect(last(texts())).toMatchObject({ answer: { questionIds: [asked[1]!.id], failedIds: [asked[1]!.id], replaces: one.seq, fixes: [{ before: "Aye." }] } });
    expect(last(rows().filter((entry) => entry.kind === "question"))).toMatchObject({ questionId: asked[2]!.id, retryOf: asked[1]!.id });
    let refused: unknown;
    bay.script.push(async () => { refused = (await ask({ commodoreId: "tern", question: "Third?" })).structuredContent; return "Still unknown."; });
    inbox.failed({ commodoreId: "tern", queryId: asked[2]!.id, code: "commodore_no_reply", tools: [] });
    await bay.host.runtime.waitForIdle();
    expect(refused).toMatchObject({ error: "already_retried" });
    expect(last(bay.prompts)).toContain("Do not retry.");

    // 사람은 언제든 다시 물을 수 있고, 두 번 눌러도 한 번만 묻는다. 서버를 다시 켜도 이어진다.
    await bay.restart();
    expect((await bay.post("retryQuestion", { questionId: asked[2]!.id })).status).toBe(200);
    await bay.post("retryQuestion", { questionId: asked[2]!.id });
    expect(asked).toHaveLength(4);
    expect((await bay.post("retryQuestion", { questionId: "none" })).status).toBe(404);
    await reply(3, "Fast", "All good.");
    // 새 세션에는 질문과 답만 준다. 지난 대화를 옮겨 싣지 않으니 앞 답을 대신하지도 않는다.
    expect(last(bay.prompts)).toContain("Fast");
    for (const shown of ["Why late?", "Only work mail?", "Aye.", "Work mail was refused", "Replace your earlier", "@@fix"]) expect(last(bay.prompts)).not.toContain(shown);
    expect(last(texts())).toMatchObject({ text: "All good.", answer: { questionIds: [asked[3]!.id], asked: [{ seq: first }, { seq: second }] } });
    expect(last(texts()).answer).not.toHaveProperty("replaces");
    // 원문은 서버의 질문 원장에만 있고, 다시 물을 때 그대로 보낸다.
    expect(asked[3]).toMatchObject({ question: "Third page?" });
    expect(JSON.stringify([rows(), bay.published])).not.toContain("/Users/me");
    await bay.host.dispose();
  });

  it("keeps an answer the person already has when a later one cannot be relayed", async () => {
    let inbox!: Parameters<NonNullable<AdmiralCommodorePort["connectQueryInbox"]>>[0];
    const asked: { to: string; id: string }[] = [];
    const bay = harbor(undefined, {
      askCommodore: (to, { queryId }) => { asked.push({ to, id: queryId }); return { commodoreId: to, commodoreAlias: names[to as Bird] }; },
      connectQueryInbox: (next) => { inbox = next; return () => undefined; },
    });
    await bay.settle();
    await bay.say("Why late?", async () => {
      for (const commodoreId of ["gull", "tern"]) await bay.tool("admiral_ask_commodore", { commodoreId, question: "Late?" });
    });
    bay.script.push(() => "Mail was fine.");
    inbox.reply({ commodoreId: "gull", queryId: asked[0]!.id, text: "Fine", tools: [] });
    await bay.host.runtime.waitForIdle();
    // 제독이 끝내 글을 쓰지 못한다.
    for (let at = 0; at < 3; at++) bay.script.push(() => " ");
    inbox.reply({ commodoreId: "tern", queryId: asked[1]!.id, text: "Fine too", tools: [] });
    for (let at = 0; at < 3; at++) { await bay.host.runtime.waitForIdle(); await vi.advanceTimersByTimeAsync(30_000); }
    await bay.host.runtime.waitForIdle();
    const texts = bay.host.store.transcriptRead({ limit: 100 }).entries.filter((entry) => entry.kind === "text");
    expect(texts.at(-2)).toMatchObject({ text: "Mail was fine." });
    expect(texts.at(-1)).toMatchObject({ answer: { failedIds: [asked[1]!.id] } });
    expect(texts.at(-1)!.answer).not.toHaveProperty("replaces");
    // 물을 자리가 꽉 찼으면 서버 오류가 아니라 지금은 안 된다고 답한다.
    await bay.say("More", async () => { for (let at = 0; at < 4; at++) await bay.tool("admiral_ask_commodore", { commodoreId: "gull", question: `Q${at}` }); });
    expect(await bay.post("retryQuestion", { questionId: asked[1]!.id })).toMatchObject({ status: 409, body: { error: "too_many_pending_questions" } });
    await bay.host.dispose();
  });

  it("keeps a person's retry apart from the turn it lands in", async () => {
    let inbox!: Parameters<NonNullable<AdmiralCommodorePort["connectQueryInbox"]>>[0];
    const asked: { to: string; id: string }[] = [];
    const bay = harbor(undefined, {
      askCommodore: (to, { queryId }) => { asked.push({ to, id: queryId }); return { commodoreId: to, commodoreAlias: names[to as Bird] }; },
      connectQueryInbox: (next) => { inbox = next; return () => undefined; },
    });
    await bay.settle();
    const lose = async (at: number) => {
      inbox.failed({ commodoreId: asked[at]!.to, queryId: asked[at]!.id, code: "commodore_no_reply", tools: [] });
      await bay.host.runtime.waitForIdle();
    };
    const retry = (at: number) => bay.post("retryQuestion", { questionId: asked[at]!.id });
    await bay.say("Old words", async () => {
      for (const commodoreId of ["gull", "tern"]) await bay.tool("admiral_ask_commodore", { commodoreId, question: "Late?" });
    });
    await lose(0);
    await lose(1);

    // 새 세션에서 다른 말을 하는 동안 눌러도 옛 말은 그 세션이 아는 말이 되지 않는다.
    await bay.restart();
    await bay.say("New words", async () => { expect((await retry(0)).status).toBe(200); });
    const again = last(bay.host.store.transcriptRead({ limit: 100 }).entries.filter((entry) => entry.kind === "question"));
    expect(again).toMatchObject({ retryOf: asked[0]!.id });
    expect(again).not.toHaveProperty("turnId");
    // 답을 전하는 턴이 도는 동안 눌러도 그 답을 전한 것으로 치지 않는다.
    bay.script.push(async () => { await retry(1); return " "; }, () => "It was on time.");
    inbox.reply({ commodoreId: "gull", queryId: asked[2]!.id, text: "On time", tools: [] });
    await bay.host.runtime.waitForIdle();
    expect(last(bay.prompts)).toContain("On time");
    expect(last(bay.prompts)).not.toContain("Old words");
    await vi.advanceTimersByTimeAsync(30_000);
    await bay.host.runtime.waitForIdle();
    expect(bay.host.store.transcriptRead({ limit: 100 }).entries).toContainEqual(expect.objectContaining({ kind: "text", text: "It was on time." }));
    expect(asked).toHaveLength(4);
    await bay.host.dispose();
  });

  it("sets a broken ledger aside and accepts new work without replaying it on restart", async () => {
    const bay = harbor();
    const dir = path.join(bay.dir, "admiral");
    const finish = vi.fn();
    await bay.restart(() => fs.writeFileSync(path.join(dir, "tasks.json"), "{"), finish);
    expect(finish).toHaveBeenCalledOnce();
    const backup = fs.readdirSync(dir).find((file) => file.startsWith("tasks.json.broken-"));
    expect(fs.readFileSync(path.join(dir, backup!), "utf8")).toBe("{");
    expect(bay.prompts).toHaveLength(0);
    await launch(bay, [ship("gull", "New work")]);
    expect(bay.sent).toHaveLength(1);
    await bay.restart();
    expect(bay.sent).toHaveLength(1);
    expect(bay.prompts).toHaveLength(1);
    await bay.host.dispose();
  });

  it("keeps the rest of a wave sailing when one ship cannot be reached", async () => {
    const bay = harbor();
    bay.refusing.add("gull");
    await bay.settle();
    await bay.say("Go", () => { bay.host.runtime.revisePlan({ edits: [ship("gull", "One"), ship("tern", "Two")] }); }, true);
    const plan = bay.state().planning!;
    await bay.post("planLaunch", { planId: plan.id, rev: plan.rev });
    expect(byGoal(bay, "One")).toMatchObject({ status: "failed", attentionReason: "commodore_unavailable" });
    expect(byGoal(bay, "Two")).toMatchObject({ status: "queued" });
  });

  it("recalls an operation: later waves never leave and late results cannot revive it", async () => {
    const bay = harbor();
    const taskId = await launch(bay);
    bay.report(byGoal(bay, "One").id, "failed");
    const { status, body } = await bay.post<AdmiralRecallResult>("recall", { taskId });
    expect({ status, body }).toEqual({ status: 200, body: { cancelled: 0, stopped: 0, posted: [], objectives: [] } });
    bay.report(byGoal(bay, "Uno").id, "completed");
    await bay.restart();
    expect(bay.host.store.getTask(taskId)).toMatchObject({ status: "cancelled" });
    expect(bay.host.store.getTask(taskId)?.upcoming).toBeUndefined();
    expect(byGoal(bay, "One")).toMatchObject({ status: "cancelled", needsAttention: false, openAsks: [], evidence: [{ kind: "note", label: "build broke" }] });
    expect(byGoal(bay, "Uno").status).toBe("cancelled");
    expect(bay.sent).toHaveLength(2);
    expect(bay.host.store.pendingReports()).toEqual([]);
  });

  it("completes the delegation an errand came from, whichever turn finishes it", async () => {
    const commodoreDir = fs.mkdtempSync(path.join(os.tmpdir(), "admiral-errand-"));
    dirs.push(commodoreDir);
    let bay!: Harbor;
    const open = () => createCommodoreStore({
      dirOf: () => commodoreDir, theatersOf: () => [], theaterIdsOf: () => [], emit: (event) => bay?.events.publish(COMMODORE_CHANNEL, event),
    });
    let store = open();
    store.setAlias("gull", "Gull");
    bay = harbor(undefined, {
      dispatchToCommodore: (id, text, delegationId) => {
        const { seq, at } = store.transcriptAppend("gull", { kind: "message", text, admiralDelegationId: delegationId });
        return { commodoreId: id, commodoreAlias: "Gull", seq, at };
      },
      readCommodore: (id, options) => ({
        commodoreId: id, alias: "Gull", phase: "idle", acceptsMessage: true, openAsks: [], theaters: [],
        errandOpen: !!store.read("gull")!.errands?.some((row) => row.admiralDelegationId === options?.delegationId),
        entries: options?.stateOnly ? [] : store.delegationEntries("gull", options!.delegationId!, options!.afterSeq ?? 0) as never,
      }),
    });
    const turn = (id: string, act: () => void, report?: "working" | "completed") => {
      const meta = { admiralDelegationId: id, turnId: `t-${id}-${Math.random()}` };
      store.transcriptAppend("gull", { kind: "wake", ...meta, reasons: ["message"] });
      act();
      store.transcriptAppend("gull", { kind: "result", ...meta, outcome: "ok", ...(report ? { delegationReport: { status: report, summary: `${report} report` } } : {}) });
    };
    const errand = (id: string, title: string) => store.errandSave("gull", { title, next: "Merge", link: "https://example.com/pull/1" }, undefined, id).id;
    const row = (goal: string) => byGoal(bay, goal);
    const goals = ["Restarted", "Mixed", "Same turn", "Recalled", "With objective"];
    const tasks: Record<string, string> = {};
    for (const goal of goals) tasks[goal] = await launch(bay, [ship("gull", goal)]);
    const ids = Object.fromEntries(goals.map((goal) => [goal, row(goal).id])) as Record<string, string>;
    const errands: Record<string, string> = {};
    for (const goal of goals) turn(ids[goal]!, () => { errands[goal] = errand(ids[goal]!, `${goal} PR`); }, "working");
    let second = "";
    turn(ids.Mixed!, () => { second = errand(ids.Mixed!, "Second PR"); }, "working");
    expect(goals.map((goal) => row(goal).status)).toEqual(goals.map(() => "working"));

    // 재기동한 뒤 위임이 없는 턴에서 끝내도 그 위임이 끝난다. 고쳐 적어도 출처를 지킨다.
    store.errandSave("gull", { title: "Restarted PR", next: "Merge now" }, errands.Restarted);
    await bay.restart(() => { store = open(); });
    store.errandDone("gull", errands.Restarted!);
    expect(row("Restarted")).toMatchObject({ status: "completed", latestReply: expect.stringContaining("Restarted PR") });
    // 다른 위임의 턴에서 끝낸 일은 그 턴의 위임이 아니라 출처 위임에 간다. 남은 하던 일이 있으면 아직이다.
    turn(ids["Same turn"]!, () => { store.errandDone("gull", errands.Mixed!); }, "working");
    expect(row("Mixed").status).toBe("working");
    turn(ids["Same turn"]!, () => { store.errandDone("gull", second); }, "working");
    expect([row("Mixed").status, row("Same turn").status]).toEqual(["completed", "working"]);
    // 자기 턴에서 보고 없이 끝내도 끝난 것이고, 직접 보고했으면 그 보고를 따른다.
    turn(ids["Same turn"]!, () => { store.errandDone("gull", errands["Same turn"]!); }, "working");
    expect(row("Same turn").status).toBe("working");
    let last = "";
    turn(ids["Same turn"]!, () => { store.errandDone("gull", errand(ids["Same turn"]!, "Next PR")); last = errand(ids["Same turn"]!, "Last PR"); });
    expect(row("Same turn").status).toBe("working");
    turn(ids["Same turn"]!, () => { store.errandDone("gull", last); });
    expect(row("Same turn")).toMatchObject({ status: "completed" });
    // 맡은 목표가 끝나도 하던 일이 남았으면 기다린다.
    const board = { objectiveId: "obj", commodoreId: "gull", title: "Board", status: "open", archived: false, commenced: true, missionsDone: 1, missionsTotal: 1, criteriaTotal: 0, criteriaMet: 0, updatedAt: Date.now() } as { -readonly [K in keyof AdmiralObjectiveDetail]: AdmiralObjectiveDetail[K] };
    bay.objectives.push(board);
    store.transcriptAppend("gull", { kind: "tool", admiralDelegationId: ids["With objective"]!, turnId: "t-add", name: "objective_manage", action: "add", ok: true, objectiveId: "obj" });
    board.status = "done";
    bay.events.publish(OBJECTIVE_CHANNEL, { op: "upsert", commodoreId: "gull", objectiveId: "obj" });
    expect(row("With objective").status).toBe("working");
    store.errandDone("gull", errands["With objective"]!);
    expect(row("With objective").status).toBe("completed");
    // 거둔 위임은 되살아나지 않는다.
    await bay.post<AdmiralRecallResult>("recall", { taskId: tasks.Recalled });
    store.errandDone("gull", errands.Recalled!);
    expect(row("Recalled").status).toBe("cancelled");
  });

  it("waits for the Commodore's objective-closing turn and carries only objective-linked closing text, without waiting forever", async () => {
    const commodoreDir = fs.mkdtempSync(path.join(os.tmpdir(), "admiral-closing-"));
    dirs.push(commodoreDir);
    const commodoreStore = createCommodoreStore({
      dirOf: () => commodoreDir, theatersOf: () => [], theaterIdsOf: () => [], emit: () => undefined,
    });
    commodoreStore.setAlias("gull", "Gull");
    const phases: Record<Bird, "idle" | "turn" | "error" | "off"> = { gull: "idle", tern: "idle", heron: "idle" };
    const bay = harbor(undefined, {
      readCommodore: (id, options) => ({
        commodoreId: id, alias: names[id as Bird], phase: phases[id as Bird], acceptsMessage: true, openAsks: [], theaters: [],
        entries: options?.stateOnly ? [] : (options?.delegationId && id === "gull"
          ? commodoreStore.delegationEntries("gull", options.delegationId, options.afterSeq ?? 0)
          : []) as never,
      }),
      readObjectiveClosing: (id, objectiveIds, options) =>
        id === "gull" ? commodoreStore.objectiveClosingReplies("gull", objectiveIds, options) : { replies: {}, settled: [] },
    });

    const startWave1 = async (objId: string, goal: string) => {
      const taskId = await launch(bay, [ship("gull", goal), ship("tern", "Write notice", 2)]);
      const lead = byGoal(bay, goal);
      const board: { status: "open" | "done"; completion?: AdmiralObjectiveDetail["completion"]; latestRecord?: readonly string[] } & Omit<AdmiralObjectiveDetail, "status" | "completion" | "latestRecord"> = {
        objectiveId: objId, commodoreId: "gull", title: goal, status: "open", archived: false, commenced: true,
        missionsDone: 1, missionsTotal: 1, criteriaTotal: 0, criteriaMet: 0, updatedAt: Date.now(),
        latestRecord: ["Saved full report to analysis.md"],
      };
      bay.objectives.push(board);
      const t1 = `t_open_${objId}`;
      commodoreStore.transcriptAppend("gull", { kind: "message", admiralDelegationId: lead.id, text: goal });
      commodoreStore.transcriptAppend("gull", { kind: "wake", admiralDelegationId: lead.id, turnId: t1, reasons: ["message"] });
      const addEntry = commodoreStore.transcriptAppend("gull", { kind: "tool", admiralDelegationId: lead.id, turnId: t1, name: "objective_manage", action: "add", ok: true, objectiveId: objId });
      bay.events.publish(COMMODORE_CHANNEL, { op: "transcript", commodoreId: "gull", entry: addEntry });
      commodoreStore.transcriptAppend("gull", { kind: "text", admiralDelegationId: lead.id, turnId: t1, text: "admiral_report recorded (working)." });
      const resEntry = commodoreStore.transcriptAppend("gull", { kind: "result", admiralDelegationId: lead.id, turnId: t1, outcome: "ok", delegationReport: { status: "working", summary: "Started objective; will report when done." } });
      bay.events.publish(COMMODORE_CHANNEL, { op: "transcript", commodoreId: "gull", entry: resEntry });
      return { taskId, lead, board };
    };

    // 1. 정상 완료: 사령관 마무리 턴을 기다린 뒤 목표 연결 글만 싣고, 낡은 working 안내는 뺀다.
    const normal = await startWave1("obj-normal", "Analyze login delay");
    phases.gull = "turn";
    const closeTurn = "t_close_normal";
    commodoreStore.transcriptAppend("gull", { kind: "wake", turnId: closeTurn, source: "wake", threadObjectiveId: "obj-normal", reasons: ["settled:1"] });
    commodoreStore.transcriptAppend("gull", { kind: "wake-scope", turnId: closeTurn, woke: [{ id: "obj-normal", codes: ["settled"] }] });
    normal.board.status = "done";
    normal.board.completion = { at: Date.now(), by: "commodore" };
    bay.events.publish(OBJECTIVE_CHANNEL, { op: "upsert", commodoreId: "gull", objectiveId: "obj-normal" });
    // 마무리 턴이 끝나기 전에는 2진이 떠나지 않는다.
    expect(bay.sent.filter((row) => row.to === "tern")).toHaveLength(0);
    expect(bay.host.store.getDelegation(normal.lead.id)?.status).toBe("working");

    commodoreStore.transcriptAppend("gull", { kind: "text", turnId: closeTurn, source: "wake", threadObjectiveId: "obj-normal", text: "Pre-complete chatter should stay out." });
    commodoreStore.transcriptAppend("gull", { kind: "tool", turnId: closeTurn, source: "wake", threadObjectiveId: "obj-normal", name: "objective_review", action: "complete", ok: true, objectiveId: "obj-normal" });
    commodoreStore.transcriptAppend("gull", {
      kind: "text", turnId: closeTurn, source: "wake", threadObjectiveId: "obj-normal",
      text: "Direct cause: session store hit 200 connection cap at 20:00 (312 rejections at 20:11, recovered 21:40).",
      report: { blockId: "b1", objectives: [{ id: "obj-normal", title: "Analyze login delay", state: "complete" }] },
    });
    const closeResult = commodoreStore.transcriptAppend("gull", { kind: "result", turnId: closeTurn, source: "wake", threadObjectiveId: "obj-normal", outcome: "ok" });
    phases.gull = "idle";
    bay.events.publish(COMMODORE_CHANNEL, { op: "transcript", commodoreId: "gull", entry: closeResult });
    expect(bay.sent.filter((row) => row.to === "tern")).toHaveLength(1);
    const wave2Text = last(bay.sent).text;
    expect(wave2Text).toContain("session store hit 200 connection cap at 20:00");
    expect(wave2Text).not.toContain("Pre-complete chatter");
    expect(wave2Text).not.toContain("Started objective; will report when done.");
    expect(wave2Text).not.toContain("admiral_report recorded");
    expect(bay.host.store.getDelegation(normal.lead.id)?.latestReply).toContain("session store hit 200 connection cap");

    // 2. 사람이 완료한 목표는 사령관이 다른 턴을 돌고 있어도 기다리지 않고 즉시 2진을 보낸다.
    const humanDone = await startWave1("obj-human", "Check alerts");
    phases.gull = "turn";
    humanDone.board.status = "done";
    humanDone.board.completion = { at: Date.now(), by: "human" };
    bay.events.publish(OBJECTIVE_CHANNEL, { op: "upsert", commodoreId: "gull", objectiveId: "obj-human" });
    expect(bay.sent.filter((row) => row.to === "tern")).toHaveLength(2);
    phases.gull = "idle";

    // 3. 사령관 마무리 턴이 실패하면 영영 기다리지 않고 즉시 목표 기록만으로 2진을 보낸다.
    const failedTurn = await startWave1("obj-fail", "Check cache");
    phases.gull = "turn";
    const failTurnId = "t_close_fail";
    commodoreStore.transcriptAppend("gull", { kind: "wake", turnId: failTurnId, source: "wake", threadObjectiveId: "obj-fail", reasons: ["settled:1"] });
    failedTurn.board.status = "done";
    failedTurn.board.completion = { at: Date.now(), by: "commodore" };
    bay.events.publish(OBJECTIVE_CHANNEL, { op: "upsert", commodoreId: "gull", objectiveId: "obj-fail" });
    expect(bay.sent.filter((row) => row.to === "tern")).toHaveLength(2);
    commodoreStore.transcriptAppend("gull", { kind: "tool", turnId: failTurnId, name: "objective_review", action: "complete", ok: true, objectiveId: "obj-fail" });
    commodoreStore.transcriptAppend("gull", { kind: "text", turnId: failTurnId, text: "Partial crashed output" });
    const failRes = commodoreStore.transcriptAppend("gull", { kind: "result", turnId: failTurnId, outcome: "error", error: "cli_exited" });
    phases.gull = "error";
    bay.events.publish(COMMODORE_CHANNEL, { op: "transcript", commodoreId: "gull", entry: failRes });
    expect(bay.sent.filter((row) => row.to === "tern")).toHaveLength(3);
    expect(last(bay.sent).text).toContain("Saved full report to analysis.md");
    expect(last(bay.sent).text).not.toContain("Partial crashed output");
    phases.gull = "idle";

    // 4. 사령관 턴이 오래 걸려도 상한(CLOSING_TURN_GRACE_MS)이 지나면 2진이 떠난다.
    const slowTurn = await startWave1("obj-slow", "Check storage");
    phases.gull = "turn";
    slowTurn.board.status = "done";
    slowTurn.board.completion = { at: Date.now(), by: "commodore" };
    bay.events.publish(OBJECTIVE_CHANNEL, { op: "upsert", commodoreId: "gull", objectiveId: "obj-slow" });
    expect(bay.sent.filter((row) => row.to === "tern")).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(CLOSING_TURN_GRACE_MS - 1_000);
    expect(bay.sent.filter((row) => row.to === "tern")).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(bay.sent.filter((row) => row.to === "tern")).toHaveLength(4);
    phases.gull = "idle";

    // 5. 무관한 발언 차단: 혼합 턴, 사람 턴, 메일/루틴 깨움, 다른 목표와 섞인 글은 싣지 않고, 분리된 보고는 해당 목표 글만 싣는다.
    const tMixed = "t_mixed";
    commodoreStore.transcriptAppend("gull", { kind: "wake", turnId: tMixed, source: "mixed", reasons: ["settled:1", "message"] });
    commodoreStore.transcriptAppend("gull", { kind: "tool", turnId: tMixed, name: "objective_review", action: "complete", ok: true, objectiveId: "obj-mixed" });
    commodoreStore.transcriptAppend("gull", { kind: "text", turnId: tMixed, text: "Private chat + done", report: { blockId: "bm", objectives: [{ id: "obj-mixed", title: "M", state: "complete" }] } });
    commodoreStore.transcriptAppend("gull", { kind: "result", turnId: tMixed, outcome: "ok" });
    expect(commodoreStore.objectiveClosingReplies("gull", ["obj-mixed"])).toEqual({ replies: {}, settled: ["obj-mixed"] });

    const tSteered = "t_steered";
    commodoreStore.transcriptAppend("gull", { kind: "wake", turnId: tSteered, source: "wake", threadObjectiveId: "obj-steered", reasons: ["settled:1"] });
    commodoreStore.transcriptAppend("gull", { kind: "delivered", seqs: [999] });
    commodoreStore.transcriptAppend("gull", { kind: "tool", turnId: tSteered, name: "objective_review", action: "complete", ok: true, objectiveId: "obj-steered" });
    commodoreStore.transcriptAppend("gull", { kind: "text", turnId: tSteered, text: "Answered steered person msg", report: { blockId: "bs", objectives: [{ id: "obj-steered", title: "S", state: "complete" }] } });
    commodoreStore.transcriptAppend("gull", { kind: "result", turnId: tSteered, outcome: "ok" });
    expect(commodoreStore.objectiveClosingReplies("gull", ["obj-steered"])).toEqual({ replies: {}, settled: ["obj-steered"] });

    const tTwoUnsep = "t_two_unsep";
    commodoreStore.transcriptAppend("gull", { kind: "wake", turnId: tTwoUnsep, source: "wake", reasons: ["settled:2"] });
    commodoreStore.transcriptAppend("gull", { kind: "wake-scope", turnId: tTwoUnsep, woke: [{ id: "obj-a", codes: ["settled"] }, { id: "obj-other", codes: ["settled"] }] });
    commodoreStore.transcriptAppend("gull", { kind: "tool", turnId: tTwoUnsep, name: "objective_review", action: "complete", ok: true, objectiveId: "obj-a" });
    commodoreStore.transcriptAppend("gull", { kind: "text", turnId: tTwoUnsep, text: "Combined summary of A and Other", report: { blockId: "bu", objectives: [{ id: "obj-a", title: "A", state: "complete" }] } });
    commodoreStore.transcriptAppend("gull", { kind: "result", turnId: tTwoUnsep, outcome: "ok" });
    expect(commodoreStore.objectiveClosingReplies("gull", ["obj-a"])).toEqual({ replies: {}, settled: ["obj-a"] });

    const tTwoSep = "t_two_sep";
    commodoreStore.transcriptAppend("gull", { kind: "wake", turnId: tTwoSep, source: "wake", reasons: ["settled:2"] });
    commodoreStore.transcriptAppend("gull", { kind: "wake-scope", turnId: tTwoSep, woke: [{ id: "obj-b", codes: ["settled"] }, { id: "obj-other2", codes: ["settled"] }] });
    commodoreStore.transcriptAppend("gull", { kind: "tool", turnId: tTwoSep, name: "objective_review", action: "complete", ok: true, objectiveId: "obj-b" });
    commodoreStore.transcriptAppend("gull", { kind: "text", turnId: tTwoSep, text: "Only B conclusion", report: { blockId: "bb", objectives: [{ id: "obj-b", title: "B", state: "complete" }] } });
    commodoreStore.transcriptAppend("gull", { kind: "text", turnId: tTwoSep, text: "Unrelated Other2 secret", report: { blockId: "bo", objectives: [{ id: "obj-other2", title: "O2" }] } });
    commodoreStore.transcriptAppend("gull", { kind: "result", turnId: tTwoSep, outcome: "ok" });
    expect(commodoreStore.objectiveClosingReplies("gull", ["obj-b"])).toEqual({ replies: { "obj-b": "Only B conclusion" }, settled: ["obj-b"] });
  });

  it("preserves send-once, recall, and restart recovery while waiting for a Commodore's objective-closing turn", async () => {
    const commodoreDir = fs.mkdtempSync(path.join(os.tmpdir(), "admiral-closing-recovery-"));
    dirs.push(commodoreDir);
    const commodoreStore = createCommodoreStore({
      dirOf: () => commodoreDir, theatersOf: () => [], theaterIdsOf: () => [], emit: () => undefined,
    });
    commodoreStore.setAlias("gull", "Gull");
    const phases: Record<Bird, "idle" | "turn"> = { gull: "idle", tern: "idle", heron: "idle" };
    const bay = harbor(undefined, {
      readCommodore: (id, options) => ({
        commodoreId: id, alias: names[id as Bird], phase: phases[id as Bird], acceptsMessage: true, openAsks: [], theaters: [],
        entries: options?.stateOnly ? [] : (options?.delegationId && id === "gull"
          ? commodoreStore.delegationEntries("gull", options.delegationId, options.afterSeq ?? 0)
          : []) as never,
      }),
      readObjectiveClosing: (id, objectiveIds, options) =>
        id === "gull" ? commodoreStore.objectiveClosingReplies("gull", objectiveIds, options) : { replies: {}, settled: [] },
    });
    const prep = async (objId: string, goal: string) => {
      const taskId = await launch(bay, [ship("gull", goal), ship("tern", "Follow up", 2)]);
      const lead = byGoal(bay, goal);
      const board: { status: "open" | "done"; completion?: AdmiralObjectiveDetail["completion"] } & Omit<AdmiralObjectiveDetail, "status" | "completion"> = {
        objectiveId: objId, commodoreId: "gull", title: goal, status: "open", archived: false, commenced: true,
        missionsDone: 1, missionsTotal: 1, criteriaTotal: 0, criteriaMet: 0, updatedAt: Date.now(),
      };
      bay.objectives.push(board);
      const t1 = `t_open_${objId}`;
      commodoreStore.transcriptAppend("gull", { kind: "message", admiralDelegationId: lead.id, text: goal });
      commodoreStore.transcriptAppend("gull", { kind: "wake", admiralDelegationId: lead.id, turnId: t1, reasons: ["message"] });
      const addEntry = commodoreStore.transcriptAppend("gull", { kind: "tool", admiralDelegationId: lead.id, turnId: t1, name: "objective_manage", action: "add", ok: true, objectiveId: objId });
      bay.events.publish(COMMODORE_CHANNEL, { op: "transcript", commodoreId: "gull", entry: addEntry });
      const resEntry = commodoreStore.transcriptAppend("gull", { kind: "result", admiralDelegationId: lead.id, turnId: t1, outcome: "ok", delegationReport: { status: "working", summary: "Working" } });
      bay.events.publish(COMMODORE_CHANNEL, { op: "transcript", commodoreId: "gull", entry: resEntry });
      phases.gull = "turn";
      board.status = "done";
      board.completion = { at: Date.now(), by: "commodore" };
      bay.events.publish(OBJECTIVE_CHANNEL, { op: "upsert", commodoreId: "gull", objectiveId: objId });
      expect(bay.host.store.getDelegation(lead.id)).toMatchObject({ status: "working", objectives: [{ objectiveId: objId, status: "done" }] });
      return { taskId, lead };
    };

    // 1. 대기 중 사람이 말로 다음 진을 먼저 보내도 한 번만 나간다.
    const early = await prep("obj-early", "Early wave");
    expect(bay.sent.filter((row) => row.to === "tern")).toHaveLength(0);
    await bay.say("Send the next wave now", async () => {
      expect(await bay.tool("admiral_manage_operation", { action: "advance", operationId: early.taskId })).toMatchObject({ isError: false });
    });
    expect(bay.sent.filter((row) => row.to === "tern")).toHaveLength(1);
    phases.gull = "idle";
    bay.events.publish(COMMODORE_CHANNEL, { op: "run", commodoreId: "gull", theaterIds: [], run: { phase: "idle", totals: { sessions: 1, costUsd: 0, actions: 0 } } });
    expect(bay.sent.filter((row) => row.to === "tern")).toHaveLength(1);

    // 2. 대기 중 거둬들이면 다음 진이 나가지 않고, 뒤늦은 턴 종료도 작전을 되살리지 못한다.
    const recalled = await prep("obj-recall", "Recalled wave");
    expect((await bay.post("recall", { taskId: recalled.taskId })).status).toBe(200);
    phases.gull = "idle";
    bay.events.publish(COMMODORE_CHANNEL, { op: "run", commodoreId: "gull", theaterIds: [], run: { phase: "idle", totals: { sessions: 1, costUsd: 0, actions: 0 } } });
    await vi.advanceTimersByTimeAsync(CLOSING_TURN_GRACE_MS + 1_000);
    expect(bay.sent.filter((row) => row.to === "tern")).toHaveLength(1);
    expect(bay.host.store.getTask(recalled.taskId)?.status).toBe("cancelled");

    // 3. 대기 중 재시작하면 유휴 상태로 돌아온 뒤 다음 진이 한 번만 떠난다.
    const restarted = await prep("obj-restart", "Restarted wave");
    expect(bay.sent.filter((row) => row.to === "tern")).toHaveLength(1);
    await bay.restart(() => { phases.gull = "idle"; });
    expect(bay.sent.filter((row) => row.to === "tern")).toHaveLength(2);
    expect(bay.host.store.getTask(restarted.taskId)?.upcoming).toBeUndefined();
  });

  it("recalls in words on the same path as the button, only when the person says so and the operation is clear", async () => {
    const withdrawn: string[] = [];
    const bay = harbor(undefined, { recallDelegation: (_commodoreId, id) => { withdrawn.push(id); return "running"; } });
    const manage = (input: unknown) => bay.tool("admiral_manage_operation", input);
    const taskId = await launch(bay);
    expect(await manage({ action: "recall", operationId: taskId })).toMatchObject({ isError: true, structuredContent: { error: "person_request_required" } });
    await bay.say("Call them back", async () => {
      // 스키마를 읽지 않는 모델이 실제로 부른 모양이다. 관문을 지나 쓰임을 돌려받아야 한다.
      for (const guess of [{}, { action: "help" }]) {
        expect(bay.admits("admiral_manage_operation", guess)).toBe(true);
        expect(await manage(guess)).toMatchObject({ isError: true, structuredContent: { error: "invalid_arguments", expected: expect.stringContaining('{action:"recall", operationId}') } });
      }
      expect(await manage({ action: "cancel" })).toMatchObject({
        isError: false, structuredContent: { operationId: taskId, status: "cancelled", recalled: ["Gull"], stopped: 2, next: expect.not.stringMatching(/cancelled|posted|objectives/u) },
      });
      expect(await manage({ action: "recall", operationId: taskId })).toMatchObject({ isError: true, structuredContent: { error: "nothing_to_recall", status: "cancelled" } });
    });
    expect(withdrawn.sort()).toEqual([byGoal(bay, "One").id, byGoal(bay, "Uno").id].sort());
    bay.report(byGoal(bay, "One").id, "completed");
    expect(bay.host.store.getTask(taskId)).toMatchObject({ status: "cancelled" });
    expect(bay.sent).toHaveLength(2);

    const [first, second] = [await launch(bay, [ship("tern", "East")]), await launch(bay, [ship("heron", "West")])];
    await bay.say("Call it back", async () => {
      const refused = await manage({ action: "recall" });
      expect(refused).toMatchObject({ isError: true, structuredContent: { error: "which_operation" } });
      expect((refused.structuredContent.operations as { operationId: string }[]).map((row) => row.operationId).sort()).toEqual([first, second].sort());
    });
    expect(withdrawn).toHaveLength(2);
  });
});

/** 실제 감독자. 모델의 턴이 언제 끝나고 세션이 언제 열리는지만 시험이 정한다. */
function quarterdeck(dir = fs.mkdtempSync(path.join(os.tmpdir(), "admiral-ops-")), emit: (event: unknown) => void = () => undefined) {
  if (!dirs.includes(dir)) dirs.push(dir);
  const store = createCommodoreStore({ dirOf: () => dir, theatersOf: () => [], theaterIdsOf: () => [], emit });
  store.setAlias("gull", "Gull");
  const turns: { prompt: string; finish: () => void; /** 모델이 오류로 끝낸다. `dead`면 세션도 함께 죽는다. */ fail: (dead?: boolean) => void; cancelled: boolean }[] = [];
  let gate: Promise<void> | undefined;
  let tools: readonly ConsoleMcpTool[] = [];
  const supervisor = createCommodoreSupervisor({
    store, cwd: () => dir, theaterIds: () => [], theater: () => null, emit: () => undefined,
    experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }),
    board: () => ({
      tools: () => [], objective: () => null,
      watch: () => ({ dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }),
    }),
    managementTools: (id, turn) => createCommodoreManagementTools({
      stopping: turn.stopping, list: () => [], create: () => { throw new Error("unexpected"); },
      message: (input) => {
        if (input.to !== "admiral") throw new Error("unexpected recipient");
        return mailbox.reply(id, input);
      },
    }),
    agent: { createSession: async (options: ConsoleResidentOptions) => {
      await gate;
      tools = options.tools?.custom?.flatMap((group) => group.tools) ?? [];
      return {
        send: (input) => new Promise<void>((resolve) => {
          const turn = { prompt: String(input), cancelled: false, finish: () => {
            options.onEvent?.(turn.cancelled ? { kind: "cancelled" } : { kind: "result", isError: false, source: "message" });
            resolve();
          }, fail: (dead?: boolean) => {
            options.onEvent?.({ kind: "result", isError: true, source: "message" });
            if (dead) options.onEvent?.({ kind: "session-ended" });
            resolve();
          } };
          turns.push(turn);
        }),
        steer: () => false,
        cancel: () => { const turn = turns.at(-1)!; turn.cancelled = true; queueMicrotask(turn.finish); },
        dispose: async () => { await gate; },
      };
    } },
  });
  const mailbox = createAdmiralMailbox({
    store, assertWritable: () => undefined, acceptsMessage: (id) => supervisor.acceptsMessage(id),
    enqueue: (id, request) => supervisor.enqueueAdmiralQuery(id, request),
    cancel: (id, queryId) => supervisor.cancelAdmiralQuery(id, queryId),
  });
  return {
    dir, store, supervisor, turns, mailbox,
    use: (name: string, input: unknown) => tools.find((tool) => tool.name === name)!.execute(input, { cwd: dir }) as Promise<{ isError?: boolean; structuredContent: Record<string, unknown> }>,
    tick: () => vi.advanceTimersByTimeAsync(COALESCE_MS + 1),
    delegate: (id: string) => appendAdmiralDelegation(store, "gull", { text: `order ${id}`, delegationId: id }).seq,
    say: (text: string) => store.transcriptAppend("gull", { kind: "message", text }),
    hold: () => { let open!: () => void; gate = new Promise((resolve) => { open = resolve; }); return open; },
  };
}

describe("Commodore speech on deck", () => {
  const speech = (deck: ReturnType<typeof quarterdeck>, model: string) => {
    const isolated: { prompt: string; options: ConsoleIsolatedOptions; settle: (error?: string) => void; cancelled: boolean; disposed: boolean }[] = [];
    const costs: number[] = [];
    const host = createDeckSpeech({
      coordinates: async () => ({ model }),
      profile: () => ({
        name: "Gull", theaters: [], memoryIndex: "", objectives: [], transcript: deck.store.transcriptRead("gull", { limit: 50 }).entries, memories: deck.store.memory.list("gull"),
      }),
      ask: (id, query, own) => { deck.mailbox.ask(id, query, own); }, cancelAsk: (id, queryId) => deck.mailbox.cancel(id, queryId),
      addCost: (_id, cost) => { costs.push(cost); },
      isolatedAgent: { createSession: async (options) => {
        const row = { prompt: "", options, cancelled: false, disposed: false, settle: (_error?: string) => undefined as void };
        isolated.push(row);
        return {
          send: (input: unknown) => new Promise<void>((resolve) => {
            row.prompt = String(input);
            row.settle = (error) => {
              if (!error && !row.cancelled) options.onEvent?.({ kind: "text", text: "Address box first." });
              options.onEvent?.(row.cancelled ? { kind: "cancelled" } : { kind: "result", isError: !!error, source: "message", ...(error ? { detail: error } : {}), usage: { costUsd: 0.01 } } as never);
              resolve();
            };
          }),
          cancel: () => { row.cancelled = true; queueMicrotask(() => row.settle()); },
          dispose: async () => { row.disposed = true; },
        } as never;
      } },
    });
    return { ...host, isolated, costs };
  };
  const turn = (over: object = {}) => ({ planId: "p1", plan: "{}", said: [], from: "Admiral", ask: "Why does E42 happen?", next: ["Tern"], language: "en" as const, ...over });
  const code = (spoken: Promise<string>) => spoken.then(() => "ok", (error: Error) => error.message);

  it("answers from a throwaway session that carries the memories and 1:1 talk nearest the question, and stops it at once", async () => {
    const deck = quarterdeck();
    const save = (slug: string, title: string, how: string) => deck.store.memory.save("gull", { branch: "domain", topic: "pay", slug, title, description: title, why: "Seen before", how });
    save("e42", "E42 error", "The postcode box was empty.");
    for (const slug of ["refund", "coupon", "alarm", "batch"]) save(slug, `About ${slug}`, `Rule for ${slug}.`);
    deck.store.transcriptAppend("gull", { kind: "message", text: "Cleared by the person" });
    deck.store.transcriptClear("gull");
    deck.store.transcriptAppend("gull", { kind: "message", text: "Ninth from last" });
    for (let line = 0; line < 7; line += 1) deck.store.transcriptAppend("gull", { kind: "message", text: `Note ${line}` });
    deck.store.transcriptAppend("gull", { kind: "message", text: "Leave Friday alone" });
    const { speakOnDeck, isolated, costs, inOwnContext } = speech(deck, "claude-sonnet");
    // A short follow-up leans on what a Commodore last said, not on Admiral closing the talk after it.
    const said = [
      { id: "l1", by: "commodore", speaker: "Gull", text: "The coupon comes first." },
      { id: "l2", by: "admiral", speaker: "Admiral", text: "The refund stays as planned." },
      { id: "l3", by: "person", speaker: "The person", text: turn().ask },
    ];
    const spoken = speakOnDeck("gull", turn({ said }), new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(isolated[0]!.prompt).toContain("postcode box was empty");
    expect(isolated[0]!.prompt.match(/Rule for \w+/gu)).toEqual(["Rule for coupon"]);
    expect(isolated[0]!.prompt).toContain("The person: Leave Friday alone");
    expect(isolated[0]!.prompt).not.toMatch(/Cleared by the person|Ninth from last/u);
    expect(isolated[0]!.options).toMatchObject({ autoMemoryEnabled: false, tools: { builtins: [], custom: [] } });
    isolated[0]!.settle();
    expect(await spoken).toBe("Address box first.");
    expect(costs).toEqual([0.01]);
    expect(inOwnContext("gull", "p1")).toBe(false);

    const stop = new AbortController();
    const cut = code(speakOnDeck("gull", turn(), stop.signal));
    await vi.advanceTimersByTimeAsync(0);
    stop.abort();
    expect(await cut).toBe("deck_stopped");
    const slow = code(speakOnDeck("gull", turn(), new AbortController().signal));
    await vi.advanceTimersByTimeAsync(DECK_LINE_MS);
    expect(await slow).toBe("commodore_slow");
    expect(isolated.every((row) => row.disposed)).toBe(true);
    await deck.supervisor.dispose();
  });

  it("lets a Codex Commodore only read and answer, after the person's own 1:1, and moves on when it stays busy", async () => {
    const deck = quarterdeck();
    const said = speech(deck, "codex--gpt-6.3-astra");
    let bay!: Harbor;
    bay = harbor(undefined, {
      askCommodore: (id, query) => deck.mailbox.ask(id, query), connectQueryInbox: (inbox) => deck.mailbox.connect(inbox),
      speakOnDeck: said.speakOnDeck, leaveDeck: said.forget, recallsDeck: said.inOwnContext,
    });
    await bay.settle();
    await bay.say("Ship it", async () => { await bay.tool("admiral_plan", { edits: [ship("gull", "Login")] }); }, true);
    const { id: planId } = bay.state().planning!;
    const ask = async (text: string) => { await bay.post("planSay", { planId, commodoreId: "gull", text }); await bay.settle(); };
    const talk = () => bay.state().planning!.talk.filter((line) => line.by === "commodore").map((line) => line.status ?? line.text);
    const reply = async (text: string) => {
      const replyTo = /"replyTo":"([^"]+)"/u.exec(last(deck.turns).prompt)![1]!;
      return deck.use("commodores", { action: "message", to: "admiral", replyTo, text });
    };

    await ask("Why does it stop?");
    await deck.tick();
    expect(last(deck.turns).prompt).toContain("On deck · read-only");
    expect(said.isolated).toEqual([]);
    // 쓰는 도구는 코드가 거절하고, 제독에게 보내는 답만 통과한다.
    expect(await deck.use("commodores", { action: "create", alias: "New", theaterIds: [] })).toMatchObject({ isError: true, structuredContent: { error: "read_only_turn" } });
    expect(await deck.use("commodores", { action: "message", to: "tern", text: "Do it" })).toMatchObject({ isError: true, structuredContent: { error: "read_only_turn" } });
    expect(await reply("The address box.")).toMatchObject({ isError: false });
    last(deck.turns).finish();
    await deck.tick();
    await bay.host.runtime.waitForIdle();
    expect(talk()).toEqual(["The address box."]);

    // 사람의 1:1이 도는 동안에는 기다리고, 오래 비지 않으면 그 사령관 없이 이어 간다.
    deck.say("from the person");
    await deck.tick();
    expect(last(deck.turns).prompt).toContain("from the person");
    await ask("And now?");
    const running = deck.turns.length;
    await vi.advanceTimersByTimeAsync(DECK_BUSY_MS);
    await bay.host.runtime.waitForIdle();
    expect(talk()).toEqual(["The address box.", "failed"]);
    expect(last(bay.prompts)).toContain("commodore_busy");
    last(deck.turns).finish();
    await deck.tick();
    expect(deck.turns).toHaveLength(running);

    // 말하는 도중 사람의 말이 오면 끊지 않고 답한 뒤 그 말부터 받는다. 개시는 사람만 하고, 이미 아는 말은 위임 글에 되풀이하지 않는다.
    await ask("Once more?");
    await deck.tick();
    expect(last(deck.turns).prompt).toContain("Once more?");
    expect(last(deck.turns).prompt).not.toContain("Why does it stop?");
    expect(bay.sent).toEqual([]);
    expect((await bay.post("planLaunch", { planId, rev: bay.state().planning!.rev })).status).toBe(200);
    expect(last(deck.turns).cancelled).toBe(true);
    expect(await reply("Too late")).toMatchObject({ isError: true });
    expect(bay.sent).toHaveLength(1);
    expect(bay.sent[0]!.text).not.toContain("address box");
    await deck.tick();
    await deck.supervisor.dispose();
  });
});

describe("Commodore delegation recall", () => {
  it("stops only the recalled delegation's turn and keeps the Commodore's other work moving", async () => {
    const deck = quarterdeck();
    const [first, second] = [deck.delegate("d1"), deck.delegate("d2")];
    await deck.tick();
    expect(deck.turns.map((turn) => turn.prompt.includes("order d1"))).toEqual([true]);
    deck.say("from the person");
    // 줄에 있던 것은 빠지고, 다른 일로 도는 턴은 건드리지 않는다.
    expect(deck.supervisor.recallDelegation("gull", "d2", second)).toBe("queued");
    expect(deck.turns[0]!.cancelled).toBe(false);
    deck.store.askAdd("gull", { reason: "Which?", objective: null, questions: [{ text: "Which?", options: [] }], turnMeta: { admiralDelegationId: "d1" } });
    for (const id of ["d1", "d3"]) deck.store.errandSave("gull", { title: `Finish ${id}`, next: "Continue" }, undefined, id);
    expect(deck.supervisor.recallDelegation("gull", "d1", first)).toBe("running");
    expect(deck.store.read("gull")?.asks?.[0]?.settled?.outcome).toBe("withdrawn");
    // 거둔 일이 적어 둔 하던 일은 새 세션이 잇지 않게 함께 지운다.
    expect(deck.store.read("gull")?.errands?.map((errand) => errand.title)).toEqual(["Finish d3"]);
    await deck.tick();
    // 새 사건이 없어도 기다리던 사람 말이 이어진다.
    expect(deck.turns).toHaveLength(2);
    expect(deck.turns[1]!.prompt).toContain("from the person");
    expect(deck.turns[1]!.prompt).not.toMatch(/> order d[12]/);
    // 세션에 남은 옛 요청을 잇지 않게 거뒀다고 알린다. 성공한 턴 하나면 그친다.
    expect(deck.turns[1]!.prompt).toContain('canceled "order d1"');
    expect(deck.supervisor.recallDelegation("gull", "d1", first)).toBe("none");
    expect(deck.turns[1]!.cancelled).toBe(false);
    deck.turns[1]!.finish();
    await deck.tick();
    expect(deck.turns).toHaveLength(2);
    deck.say("again");
    await deck.tick();
    expect(deck.turns[2]!.prompt).not.toContain("canceled");
    await deck.supervisor.dispose();
  });

  it("tells the session about recalled work whose turn had ended, but not about finished or undelivered work", async () => {
    const deck = quarterdeck();
    const [waiting, finished] = [deck.delegate("d1"), deck.delegate("d2")];
    await deck.tick();
    // 턴은 끝났지만 위임은 끝나지 않았다(동료의 답이나 백그라운드 작업을 기다린다).
    deck.turns[0]!.finish();
    await deck.tick();
    await deck.use("admiral_report", { status: "completed", summary: "Done" });
    const unsent = deck.delegate("d3");
    // 다른 일로 도는 턴 중에 거둔다. 그 턴은 이 말을 듣지 못했으므로 성공해도 지우지 않는다.
    expect(deck.supervisor.recallDelegation("gull", "d1", waiting)).toBe("none");
    expect(deck.supervisor.recallDelegation("gull", "d3", unsent)).toBe("queued");
    deck.turns[1]!.finish();
    await deck.tick();
    expect(deck.supervisor.recallDelegation("gull", "d2", finished)).toBe("none");
    deck.say("from the person");
    await deck.tick();
    expect(deck.turns).toHaveLength(3);
    expect(deck.turns[2]!.prompt.match(/canceled "order d\d"/g)).toEqual(['canceled "order d1"']);
    await deck.supervisor.dispose();
  });

  it("runs work once when it is handed over again while the Commodore waits to retry it", async () => {
    const bays: Harbor[] = [];
    const deck = quarterdeck(undefined, (event) => bays[0]?.events.publish(COMMODORE_CHANNEL, event));
    let reachable = true;
    const bay = harbor(undefined, {
      dispatchToCommodore: (commodoreId, text, delegationId) => {
        if (!reachable) throw new Error("commodore_unavailable");
        return { commodoreId, commodoreAlias: "Gull", seq: appendAdmiralDelegation(deck.store, "gull", { text, delegationId }).seq, at: Date.now() };
      },
      readCommodore: (commodoreId, options) => ({
        commodoreId, alias: "Gull", phase: "idle", acceptsMessage: true, openAsks: [], theaters: [],
        entries: (options?.delegationId ? deck.store.delegationEntries("gull", options.delegationId, options.afterSeq ?? 0) : []) as never,
      }),
      recallDelegation: (id, delegationId, seq) => deck.supervisor.recallDelegation(id, delegationId, seq),
    });
    bays.push(bay);
    await bay.settle();
    await bay.post("command", { mode: "full" });
    const orders = () => deck.turns.filter((turn) => turn.prompt.includes("Write the notice")).length;
    await bay.say("Notice", () => { bay.delegate({ task, delegations: [{ commodoreId: "gull", ...brief("Write the notice") }] }); });
    await deck.tick();
    deck.turns[0]!.fail();
    await deck.tick();
    const first = byGoal(bay, "Write the notice");
    expect(first.status).toBe("failed");
    expect(deck.supervisor.status("gull")?.phase).toBe("retrying");
    await bay.settle();

    // 보내지 못했으면 처음 위임의 재시도가 그대로 남는다.
    reachable = false;
    await bay.say("Again", () => { expect(code(() => bay.delegate({ delegations: [{ retryOf: first.id }] }))).toBe("commodore_unavailable"); });
    expect(deck.supervisor.status("gull")?.phase).toBe("retrying");
    expect(bay.host.store.getDelegation(first.id)).toMatchObject({ status: "failed", needsAttention: true });

    reachable = true;
    await vi.advanceTimersByTimeAsync(5_000);
    const reports = bay.prompts.length;
    await bay.say("Again, please", () => { bay.delegate({ delegations: [{ retryOf: first.id }] }); });
    const second = last(bay.host.store.listDelegations().filter((item) => item.retryOf === first.id));
    expect(bay.state()).toMatchObject({ star: { state: "working", attentionCount: 0 }, tasks: [{ status: "active" }] });
    expect(bay.host.store.getDelegation(first.id)).toMatchObject({ status: "cancelled", needsAttention: false });
    await bay.say("And again", () => { expect(code(() => bay.delegate({ delegations: [{ retryOf: first.id }] }))).toBe("already_retried"); });
    // 예약된 재시도를 기다리지 않고 바로, 한 번만 돈다.
    await deck.tick();
    expect(orders()).toBe(2);
    deck.turns[1]!.finish();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(orders()).toBe(2);
    expect(bay.host.store.getDelegation(second.id)?.status).not.toBe("queued");
    expect(bay.prompts.slice(reports).filter((prompt) => prompt.includes(`"delegationId":"${first.id}"`))).toEqual([]);
    await deck.supervisor.dispose();
  });

  it("never delivers a delegation recalled while its session opens, waits for a retry, or was left by a shutdown", async () => {
    const deck = quarterdeck();
    const open = deck.hold();
    const opening = deck.delegate("d1");
    await deck.tick();
    const next = deck.delegate("d2");
    expect(deck.supervisor.recallDelegation("gull", "d1", opening)).toBe("queued");
    open();
    await deck.tick();
    const orders = () => deck.turns.map((turn) => /order (d\d)/.exec(turn.prompt)?.[1]);
    expect(orders()).toEqual(["d2"]);

    // 실패해 재시도를 기다리던 것을 거두면 뒤의 일이 곧바로 이어진다.
    deck.turns[0]!.fail();
    await deck.tick();
    expect(deck.supervisor.status("gull")?.phase).toBe("retrying");
    const dying = deck.delegate("d4");
    expect(deck.supervisor.recallDelegation("gull", "d2", next)).toBe("queued");
    await deck.tick();
    expect(orders()).toEqual(["d2", "d4"]);

    // 턴은 죽었지만 아직 정산 중일 때 거둬도 줄로 돌아가지 않는다.
    const closed = deck.hold();
    deck.turns[1]!.fail(true);
    await vi.advanceTimersByTimeAsync(0);
    deck.supervisor.recallDelegation("gull", "d4", dying);
    closed();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(orders()).toEqual(["d2", "d4"]);
    expect(deck.supervisor.status("gull")?.phase).toBe("idle");

    const left = deck.delegate("d3");
    await deck.supervisor.dispose();

    const later = quarterdeck(deck.dir);
    expect(later.supervisor.recallDelegation("gull", "d3", left)).toBe("queued");
    later.supervisor.sync("restart");
    await later.tick();
    expect(later.turns).toEqual([]);
    await later.supervisor.dispose();
  });
});

it("opens records from before operations and sets a broken plan file aside instead of losing it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "admiral-ops-"));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, "admiral"));
  const old = { id: "task_old", ...task, sourceMessageSeqs: [1], createdAt: 1, updatedAt: 2 };
  const row = { id: "old", taskId: "task_old", commodoreId: "gull", commodoreAlias: "Gull", request: "Old", status: "working", needsAttention: false, commodoreMessageSeq: 1, createdAt: 1, updatedAt: 2 };
  fs.writeFileSync(path.join(dir, "admiral/state.json"), JSON.stringify({ version: 1, language: "en", clearedThrough: 0 }));
  fs.writeFileSync(path.join(dir, "admiral/tasks.json"), JSON.stringify({ version: 1, tasks: [old], delegations: [row], tracking: {} }));
  fs.writeFileSync(path.join(dir, "admiral/plan.json"), "{ not json");
  const bay = harbor(dir);
  await bay.settle();
  expect(bay.state()).toMatchObject({ command: "ask", approvals: [], tasks: [{ id: "task_old", status: "active" }], delegations: [{ id: "old", status: "working" }] });
  expect(bay.state().planning).toBeUndefined();
  await bay.say("Start planning", undefined, true);
  expect(bay.state().planning).toBeDefined();
  const kept = fs.readdirSync(path.join(dir, "admiral")).find((name) => name.startsWith("plan.json.broken-"))!;
  expect(fs.readFileSync(path.join(dir, "admiral", kept), "utf8")).toBe("{ not json");
});

describe("Admiral structured brief (3 fields + Person's words) and plan limits", () => {
  it("enforces field limits at once, governs followUp/retry/ship overrides, and extracts headlines without Goal", async () => {
    const bay = harbor();
    await bay.settle();

    // 1. Multiple over-limit fields + over-80 first line of goal are reported together with lengths and limits.
    await bay.say("Send big brief", async () => {
      const over = await bay.tool("admiral_delegate", {
        operation: task,
        delegations: [{
          commodoreId: "gull",
          goal: "a".repeat(85) + "\n" + "x".repeat(430),
          context: "b".repeat(310),
          personWords: "p".repeat(310),
          constraints: "e".repeat(405),
        }],
      });
      expect(over.isError).toBe(true);
      const issues = over.structuredContent.issues as { path: string; length?: number; limit?: number; message?: string }[];
      expect(issues).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: "delegations.0.goal", limit: 500 }),
        expect.objectContaining({ path: "delegations.0.goal", message: "first line must be <=80 chars" }),
        expect.objectContaining({ path: "delegations.0.context", length: 310, limit: 300 }),
        expect.objectContaining({ path: "delegations.0.personWords", length: 310, limit: 300 }),
        expect.objectContaining({ path: "delegations.0.constraints", length: 405, limit: 400 }),
      ]));
      // Mixing brief fields with followUp is rejected; followUp on a new operation is rejected.
      expect(await bay.tool("admiral_delegate", {
        operation: task,
        delegations: [{ commodoreId: "gull", ...brief("Mix"), followUp: "extra" }],
      })).toMatchObject({ isError: true, structuredContent: { error: "invalid_arguments" } });
      expect(await bay.tool("admiral_delegate", {
        operation: task,
        delegations: [{ commodoreId: "gull", followUp: "bypass brief fields" }],
      })).toMatchObject({ isError: true, structuredContent: { error: "follow_up_not_allowed" } });
    });

    // 2. Empty optional personWords/constraints are omitted including their headings; multi-line goal keeps first line as headline.
    await bay.post("command", { mode: "full" });
    let opId = "";
    await bay.say("Start op", async () => {
      const res = await bay.tool("admiral_delegate", {
        operation: task,
        delegations: [
          { commodoreId: "gull", goal: "Fix auth\n- Patch token refresh", context: "Users see 401", personWords: "  ", constraints: "" },
          { commodoreId: "tern", goal: "Audit logs\n- Check auth logs", context: "Users see 401", personWords: "로그인 오류만 먼저 봐줘" },
        ],
      });
      expect(res.isError).toBe(false);
      opId = res.structuredContent.operationId as string;
    });
    expect(bay.sent[0]!.text).toBe("# Goal\nFix auth\n- Patch token refresh\n\n# Context\nUsers see 401");
    expect(bay.sent[0]!.text).not.toContain("Person's words");
    expect(bay.sent[0]!.text).not.toContain("Constraints");
    expect(bay.sent[1]!.text).toContain("# Person's words\n로그인 오류만 먼저 봐줘");
    expect(delegationHeadline(bay.sent[0]!.text, bay.host.store.getDelegation(bay.sent[0]!.id)?.fields)).toBe("Fix auth");
    expect(delegationHeadline("# Goal\nSaved heading only\n- sub item\n\n# Context\nBg")).toBe("Saved heading only");
    expect(delegationHeadline("# 목표\n한글 제목\n- 세부\n\n# 배경\n맥락")).toBe("한글 제목");
    expect(delegationHeadline("목표: 인라인 제목")).toBe("인라인 제목");
    expect(formatDelegationBrief({ goal: "로그인 점검", context: "응답 지연", personWords: "원인만 먼저 봐줘", constraints: "코드 수정 금지" }, "ko")).toBe(
      "# 목표\n로그인 점검\n\n# 배경\n응답 지연\n\n# 사람 원문\n원인만 먼저 봐줘\n\n# 제약\n코드 수정 금지",
    );

    // 3. followUp is allowed for a completed Commodore in an open operation (goes to approval since steered is false),
    //    but rejected for a newcomer in that operation.
    await bay.post("command", { mode: "ask" });
    const gullId = bay.sent[0]!.id;
    bay.report(gullId, "completed");
    await bay.say("One more thing for Gull", async () => {
      expect(await bay.tool("admiral_delegate", {
        operation: { id: opId },
        delegations: [{ commodoreId: "gull", followUp: "Also verify mobile cookies" }],
      })).toMatchObject({ isError: false, structuredContent: { status: "awaiting_approval" } });
      expect(await bay.tool("admiral_delegate", {
        operation: { id: opId },
        delegations: [{ commodoreId: "heron", followUp: "First time for Heron" }],
      })).toMatchObject({ isError: true, structuredContent: { error: "follow_up_not_allowed" } });
    });
    await bay.decide(last(bay.state().approvals!).id, false);

    // 4. retryOf + followUp appends a paragraph; retryOf + brief fields replaces.
    const ternId = bay.sent[1]!.id;
    bay.report(ternId, "failed");
    await bay.say("Retry with note and replacement", async () => {
      const appended = await bay.tool("admiral_delegate", {
        operation: { id: opId },
        delegations: [{ retryOf: ternId, followUp: "Use staging endpoint" }],
      });
      expect(appended).toMatchObject({ isError: false, structuredContent: { status: "awaiting_approval" } });
      expect(last(bay.state().approvals!).items[0]!.request).toBe(`${bay.sent[1]!.text}\n\nUse staging endpoint`);
      await bay.tool("admiral_delegate", { approvalId: appended.structuredContent.approvalId, drop: true });

      const replaced = await bay.tool("admiral_delegate", {
        operation: { id: opId },
        delegations: [{ retryOf: ternId, goal: "New audit\n- Inspect prod logs", context: "Retry cleanly", constraints: "Read only" }],
      });
      expect(replaced).toMatchObject({ isError: false, structuredContent: { status: "awaiting_approval" } });
      expect(last(bay.state().approvals!).items[0]!.request).toContain("# Goal\nNew audit\n- Inspect prod logs");
      expect(last(bay.state().approvals!).items[0]!.request).toContain("# Constraints\nRead only");
    });
  });

  it("preserves ship items verbatim under Goal, checks touched plan limits, rejects invalid options early, and never blocks saved launches", async () => {
    const bay = harbor();
    await bay.settle();

    await bay.say("Plan", async () => {
      await bay.tool("admiral_plan", {
        name: "Harbor",
        aim: "Short aim",
        win: "Zero errors",
        due: "Friday",
        edits: [
          { op: "add", commodoreId: "gull", goal: "Ship A", items: ["Step 1: build API", "Step 2: verify green CI"], personWords: "그대로 진행해 줘", constraints: "No breaking schema changes", fallback: "Escalate", why: "Expert", wave: 1 },
          { op: "add", commodoreId: "tern", goal: "Ship B", items: ["Verify logs"], constraints: "Check latency", why: "QA", wave: 2 },
        ],
      });
      // Context combined > 300 rejected.
      const ctxOver = await bay.tool("admiral_plan", { aim: "a".repeat(180), win: "w".repeat(140) });
      expect(ctxOver).toMatchObject({ isError: true, structuredContent: { error: "plan_text_too_long", violations: [expect.objectContaining({ field: "context", limit: 300 })] } });
      // Goal combined (goal + items) > 500 rejected.
      const goalOver = await bay.tool("admiral_plan", { edits: [{ op: "set", shipId: "s1", items: ["x".repeat(260), "y".repeat(260)] }] });
      expect(goalOver).toMatchObject({ isError: true, structuredContent: { error: "plan_text_too_long", violations: [expect.objectContaining({ field: "goal", limit: 500 })] } });
      // Constraints combined (constraints + due + fallback) > 400 reports ALL offending ships when due changes.
      await bay.tool("admiral_plan", {
        edits: [
          { op: "set", shipId: "s1", constraints: "c".repeat(180), fallback: "f".repeat(170) },
          { op: "set", shipId: "s2", constraints: "d".repeat(180), fallback: "g".repeat(170) },
        ],
      });
      const dueOver = await bay.tool("admiral_plan", { due: "t".repeat(60) });
      expect(dueOver.isError).toBe(true);
      expect(dueOver.structuredContent).toMatchObject({
        error: "plan_text_too_long",
        violations: expect.arrayContaining([
          expect.objectContaining({ field: "constraints", shipId: "s1", limit: 400 }),
          expect.objectContaining({ field: "constraints", shipId: "s2", limit: 400 }),
        ]),
      });
      // Options violating limits are rejected when creating options, not when clicked.
      const optOver = await bay.tool("admiral_plan", {
        options: [{ label: "Over", edits: [{ op: "set", shipId: "s1", items: ["z".repeat(260), "w".repeat(260)] }] }],
      });
      expect(optOver).toMatchObject({ isError: true, structuredContent: { error: "plan_text_too_long", violations: [expect.objectContaining({ field: "goal", option: 0 })] } });
    }, true);

    // Launch wave 1: ship items appear verbatim in exact order under # Goal; excludes why; includes win, personWords, constraints, due & fallback.
    const plan = bay.state().planning!;
    const launched = await bay.post<{ taskId: string }>("planLaunch", { planId: plan.id, rev: plan.rev });
    expect(launched.status).toBe(200);
    const wave1 = bay.sent[0]!.text;
    expect(wave1).toBe([
      "# Goal\nShip A\n- Step 1: build API\n- Step 2: verify green CI",
      "# Context\nHarbor — Short aim\nSuccess: Zero errors",
      "# Person's words\n그대로 진행해 줘",
      "# Constraints\n" + "c".repeat(180) + "\nDue: Friday\nIf blocked: " + "f".repeat(170),
    ].join("\n\n"));
    expect(wave1).not.toContain("Expert");

    // Partial shipId override merges onto ship s2's values and requires approval.
    await bay.say("Adjust ship 2 constraints", async () => {
      const partial = await bay.tool("admiral_delegate", {
        operation: { id: launched.body.taskId },
        delegations: [{ shipId: "s2", constraints: "Check logs and metrics" }],
      });
      expect(partial).toMatchObject({ isError: false, structuredContent: { status: "awaiting_approval", ships: [{ shipId: "s2" }] } });
      const card = last(bay.state().approvals!).items[0]!;
      expect(card.fields).toMatchObject({ goal: "Ship B\n- Verify logs", constraints: "Check logs and metrics" });
      expect(card.fields?.context).toContain("Success: Zero errors");
    });

    // Already-saved plan exceeding new limits still allows editing unrelated fields and launching.
    await bay.say("New legacy plan", undefined, true);
    const planFile = path.join(bay.dir, "admiral", "plan.json");
    const saved = JSON.parse(fs.readFileSync(planFile, "utf8"));
    saved.record.plan.ships = [{ id: "s1", commodoreId: "gull", goal: "g".repeat(120), items: ["x".repeat(300), "y".repeat(300)], why: "Legacy", wave: 1, fallback: "f".repeat(450) }];
    fs.writeFileSync(planFile, JSON.stringify(saved));
    await bay.restart();
    await bay.say("Rename only", async () => {
      expect(await bay.tool("admiral_plan", { name: "Renamed" })).toMatchObject({ isError: false });
    }, true);
    const legacyPlan = bay.state().planning!;
    expect((await bay.post("planLaunch", { planId: legacyPlan.id, rev: legacyPlan.rev })).status).toBe(200);
  });

  it("routes followUp to an active wave-1 Commodore without boarding their waiting wave-2 ship", async () => {
    const bay = harbor();
    await bay.settle();
    await bay.say("Plan two waves", async () => {
      await bay.tool("admiral_plan", {
        name: "API rollout",
        aim: "Build then verify",
        edits: [
          { op: "add", commodoreId: "gull", goal: "Build API", items: ["Implement endpoint"], why: "API owner", wave: 1 },
          { op: "add", commodoreId: "gull", goal: "Verify API in wave 2", items: ["Run load test"], why: "API owner", wave: 2 },
          { op: "add", commodoreId: "tern", goal: "Write release note", items: ["Draft note"], why: "Docs owner", wave: 2 },
        ],
      });
    }, true);
    const plan = bay.state().planning!;
    const launched = await bay.post<{ taskId: string }>("planLaunch", { planId: plan.id, rev: plan.rev });
    expect(launched.status).toBe(200);
    const opId = launched.body.taskId;
    expect(bay.sent).toHaveLength(1);
    expect(bay.host.store.waves(opId)?.upcoming.map((s) => `${s.id}:${s.commodoreId}`)).toEqual(["s2:gull", "s3:tern"]);

    await bay.say("Add one line to Gull's wave 1 work", async () => {
      // Without separate:true, followUp goes straight to active wave-1 Gull while wave-2 s2 stays waiting.
      const steered = await bay.tool("admiral_delegate", {
        operation: { id: opId },
        delegations: [{ commodoreId: "gull", followUp: "Also log p99 latency" }],
      });
      expect(steered).toMatchObject({ isError: false, structuredContent: { operationId: opId, delegations: [{ commodoreId: "gull", status: "queued" }] } });
      expect(steered.structuredContent.ships).toBeUndefined();

      // Explicit shipId + followUp is still rejected.
      expect(await bay.tool("admiral_delegate", {
        operation: { id: opId },
        delegations: [{ shipId: "s2", followUp: "Cannot follow up a waiting ship" }],
      })).toMatchObject({ isError: true, structuredContent: { error: "follow_up_not_allowed" } });

      // Target with no sent delegation yet (Tern is only waiting in wave 2) is still rejected.
      expect(await bay.tool("admiral_delegate", {
        operation: { id: opId },
        delegations: [{ commodoreId: "tern", followUp: "Too early for Tern" }],
      })).toMatchObject({ isError: true, structuredContent: { error: "follow_up_not_allowed" } });
    });

    expect(bay.sent).toHaveLength(2);
    expect(last(bay.sent)).toMatchObject({ to: "gull", text: "Also log p99 latency" });
    expect(bay.host.store.waves(opId)?.upcoming.map((s) => s.id)).toEqual(["s2", "s3"]);
  });
});

describe("Commodores on another machine of the fleet", () => {
  /** 다른 머신의 코어. 사령관 기록은 연결과 관계없이 남는다. */
  function outpost(label = "Osprey") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "admiral-far-"));
    dirs.push(dir);
    const listeners = new Set<(payload: unknown) => void>();
    const log: CommodoreTranscriptEntry[] = [];
    const recalled: string[] = [];
    let resolveOwner: Parameters<NonNullable<AdmiralCommodorePort["connectDelegations"]>>[0] = () => undefined;
    let seq = 0;
    let onReceipt = () => undefined as void;
    const append = (entry: object) => { log.push({ seq: ++seq, at: Date.now(), ...entry } as CommodoreTranscriptEntry); for (const listener of listeners) listener({ op: "transcript", commodoreId: "far" }); };
    const commodores: AdmiralCommodorePort = {
      listCommodores: () => [{ commodoreId: "far", label, phase: "idle", acceptsMessage: true, openAsks: [], theaters: [] }],
      dispatchToCommodore: (commodoreId, text, admiralDelegationId) => { append({ kind: "message", text, admiralDelegationId }); onReceipt(); return { commodoreId, commodoreAlias: label, seq, at: Date.now() }; },
      readCommodore: (commodoreId, options) => ({
        commodoreId, alias: label, phase: "idle", acceptsMessage: true, openAsks: [], theaters: [],
        entries: log.filter((entry) => entry.seq > (options?.afterSeq ?? 0) && "admiralDelegationId" in entry && entry.admiralDelegationId === options?.delegationId) as never,
      }),
      answerCommodoreAsk: () => { throw new Error("unknown_ask"); },
      deliveredSeq: (_target, id) => log.find((entry) => entry.kind === "message" && entry.admiralDelegationId === id)?.seq ?? null,
      recallDelegation: (_commodoreId, id) => { recalled.push(id); return "running"; },
      connectDelegations: (resolve) => { resolveOwner = resolve; return () => undefined; },
    };
    const serve = createFleetServe({ dataDir: dir, commodores, objectives: { listObjectives: () => [] }, events: { subscribe: (_channel, listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; } } });
    let state: "on" | "off" = "on";
    let cut = () => undefined as void;
    const changed = new Set<() => void>();
    const links: MachineLinks = {
      list: () => [{ id: "m1", name: "build", kind: "ssh", state }],
      async open() {
        const [near, far] = duplexPair();
        // 데스크톱이 업그레이드를 끝낸 뒤의 소켓이다.
        const [desktop, core] = duplexPair();
        serve.handleUpgrade({ headers: { upgrade: "fleet-link" } } as http.IncomingMessage, core, Buffer.alloc(0));
        desktop.once("data", (head: Buffer) => { desktop.unshift(head.subarray(head.indexOf("\r\n\r\n") + 4)); far.pipe(desktop).pipe(far); });
        cut = () => { far.destroy(); desktop.destroy(); near.destroy(); };
        return { link: near };
      },
      subscribe: (listener) => { changed.add(listener); return () => { changed.delete(listener); }; },
    };
    return {
      onReceipt: (act: () => void) => { onReceipt = () => { onReceipt = () => undefined; act(); }; },
      links, log, recalled, owner: (turn: string) => resolveOwner("far", undefined, undefined, turn),
      messages: () => log.filter((entry) => entry.kind === "message"),
      say: (id: string, text: string) => append({ kind: "text", text, admiralDelegationId: id }),
      read: (options: object) => commodores.readCommodore("far", options),
      finish: (id: string, summary: string) => append({ kind: "result", turnId: `t-${id}`, outcome: "ok", admiralDelegationId: id, delegationReport: { status: "completed", summary } }),
      connect(on: boolean) { state = on ? "on" : "off"; if (!on) cut(); for (const listener of changed) listener(); },
    };
  }
  const order = (commodoreId: string) => ({ operation: task, delegations: [{ commodoreId, goal: "Fix the login", context: "It fails" }] });
  const sail = () => vi.advanceTimersByTimeAsync(6_000);

  it("delegates once and reports once, however the connection breaks", async () => {
    const far = outpost();
    const h = harbor(undefined, {}, far.links);
    h.host.runtime.setCommand("full");
    await sail();
    await h.say("Who is there?", async () => {
      expect((await h.tool("admiral_list_commodores", {})).structuredContent.commodores).toEqual(expect.arrayContaining([
        expect.objectContaining({ commodoreId: "gull", machine: "local" }), expect.objectContaining({ commodoreId: "far", machine: "SSH build" }),
      ]));
    });

    // 그 머신은 일을 받았지만 받았다는 답이 돌아오기 전에 끊긴다.
    let id = "";
    await h.say("Fix it over there", async () => {
      far.onReceipt(() => far.connect(false));
      const { delegations } = (await h.tool("admiral_delegate", order("far"))).structuredContent as { delegations: { delegationId: string; status: string; error?: string }[] };
      expect(delegations).toMatchObject([{ status: "queued", error: "machine_disconnected", machine: "SSH build", next: expect.stringContaining("Do not resend") }]);
      id = delegations[0]!.delegationId;
    });
    expect(far.messages()).toHaveLength(1);
    expect(h.host.store.getDelegation(id)).toMatchObject({ status: "queued", machine: { id: "m1", name: "build" } });

    // 끊긴 동안: 새 일은 바로 거절하고, 이미 맡은 일은 그 머신에서 끝난다.
    await h.say("And this too", async () => {
      expect((await h.tool("admiral_delegate", order("far"))).structuredContent).toMatchObject({ error: "machine_disconnected", machine: "SSH build" });
    });
    far.finish(id, "Login fixed");
    await sail();
    expect(h.host.store.getDelegation(id)!.status).toBe("queued");
    const told = () => h.host.store.transcriptRead({ limit: 100 }).entries.filter((entry) => entry.kind === "text" && entry.reportDelegationIds?.includes(id));
    expect(told()).toHaveLength(0);

    far.connect(true);
    await sail();
    await sail();
    expect(far.messages()).toHaveLength(1);
    expect(h.host.store.getDelegation(id)).toMatchObject({ status: "completed", latestReply: "Login fixed" });
    expect(told()).toHaveLength(1);
    far.connect(false);
    far.connect(true);
    await sail();
    await sail();
    expect(told()).toHaveLength(1);
    await h.host.dispose();
  });

  it("keeps the work over a restart of the home Console and recalls it once connected", async () => {
    const far = outpost("Gull");
    const h = harbor(undefined, {}, far.links);
    h.host.runtime.setCommand("full");
    await sail();
    let id = "";
    await h.say("Fix it over there", async () => {
      // 두 머신에 같은 이름이 있으면 이름만으로 고르지 않는다.
      expect((await h.tool("admiral_delegate", order("Gull"))).structuredContent).toMatchObject({ error: "ambiguous_commodore", matches: [{ machine: "local" }, { name: "Gull (SSH build)", machine: "SSH build" }] });
      const { delegations } = (await h.tool("admiral_delegate", order("far"))).structuredContent as { delegations: { delegationId: string }[] };
      id = delegations[0]!.delegationId;
    });
    await sail();
    expect(h.host.store.getDelegation(id)).toMatchObject({ commodoreAlias: "Gull (SSH build)", commodoreMessageSeq: 1 });
    // 그 머신은 끊겨도 이 턴의 주인을 안다.
    expect(far.owner(id)).toBe(id);
    far.connect(false);
    expect(far.owner(id)).toBe(id);

    await h.restart();
    await sail();
    expect(h.host.store.getDelegation(id)!.status).toBe("queued");
    expect(h.state().commodores.find((row) => row.commodoreId === "far")).toMatchObject({ phase: "off", machine: { name: "build" } });
    let recall: unknown;
    await h.say("Never mind", async () => { recall = (await h.tool("admiral_manage_operation", { action: "recall" })).structuredContent; });
    expect(recall).toMatchObject({ disconnected: ["SSH build"] });
    expect(far.recalled).toEqual([]);
    far.connect(true);
    await sail();
    expect(far.recalled).toEqual([id]);
    expect(far.owner(id)).toBeUndefined();
    expect(h.host.store.getDelegation(id)!.status).toBe("cancelled");
    await h.host.dispose();
  });

  it("repeats only what changed of a long log, and all of it to a home Console that cannot take changes", async () => {
    const far = outpost();
    const options = { delegationId: "d1", afterSeq: 0 };
    const reads = [["readCommodore", "far", options]] as const;
    let traffic = "";
    const open: MachineLinks["open"] = async (id) => {
      const opened = await far.links.open(id);
      if ("link" in opened) opened.link.on("data", (chunk: Buffer) => { traffic += chunk; });
      return opened;
    };
    const fleet = createAdmiralFleet({
      dataDir: fs.mkdtempSync(path.join(dirs[0]!, "home-")), machines: { ...far.links, open }, objectives: { listObjectives: () => [] },
      commodores: { listCommodores: () => [], readCommodore: () => null, dispatchToCommodore: () => { throw new Error("local"); }, answerCommodoreAsk: () => { throw new Error("local"); } },
    });
    fleet.commodores.fleet!.connect({ watch: () => ({ routes: [], reads }), changed: () => undefined, machinesChanged: () => undefined });
    const same = async () => { await sail(); expect(fleet.commodores.readCommodore("far", options)).toEqual(far.read(options)); };
    for (let index = 0; index < 50; index += 1) far.say("d1", `line-${index}.`);
    await same();

    traffic = "";
    far.say("d1", "line-50.");
    await same();
    expect(traffic).toContain("line-50.");
    expect(traffic).not.toContain("line-49.");

    // 지난 줄이 바뀌거나 빠져도 머신의 기록과 같다.
    traffic = "";
    far.log[10] = { ...far.log[10]!, text: "edited." } as CommodoreTranscriptEntry;
    far.log.splice(0, 5);
    far.say("d1", "line-51.");
    await same();
    expect(traffic).toContain("edited.");
    expect(traffic).not.toContain("line-49.");
    far.connect(false);
    far.log.splice(0, 5);
    far.say("d1", "line-52.");
    far.connect(true);
    await same();
    fleet.dispose();

    // v1.387.0의 본체는 달라진 것만 받을 줄 모르고, 그렇다고 말하지도 않는다.
    traffic = "";
    const old = await open("m1");
    if (!("link" in old)) throw new Error("refused");
    old.link.write(`${JSON.stringify({ t: "hello", at: Date.now(), routes: [], reads })}\n`);
    await vi.advanceTimersByTimeAsync(1_000);
    far.say("d1", "line-53.");
    await vi.advanceTimersByTimeAsync(1_000);
    const states = traffic.trim().split("\n").map((row) => JSON.parse(row) as { t: string; state: { reads: unknown; patches?: unknown } });
    expect(states.map((row) => row.t)).toEqual(["hello", "state"]);
    expect(states[1]!.state).toEqual({ reads: [[JSON.stringify(reads[0]), far.read(options)]] });
    old.link.destroy();
  });
});
