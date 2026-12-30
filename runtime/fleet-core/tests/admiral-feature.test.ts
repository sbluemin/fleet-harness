import { CONSOLE_DATA_FILES } from "@fleet-console/protocol/lifecycle/console-data";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIRAL_API_PATHS,
  ADMIRAL_BROWSER_SCOPE_ID,
  ADMIRAL_CHANNEL,
  ADMIRAL_TASK_RECENT_MS,
  DEFAULT_ADMIRAL_STYLE,
  isTaskVisibleByDefault,
  MAX_ADMIRAL_DELEGATIONS,
  type AdmiralEvent,
  type AdmiralStateView,
  type AdmiralStyleResponse,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { OBJECTIVE_CHANNEL } from "@fleet-console/protocol/features/objectives/shared/types";
import { COMMODORE_CHANNEL, type CommodoreEvent, type CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { DEFAULT_EXPERIMENT_SETTINGS, type ConsoleExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";
import type { AdmiralObjectiveDetail } from "../features/admiral/host/ports.js";
import { createAdmiralFeature, type AdmiralCommodorePort, type AdmiralObjectivesPort } from "../features/admiral/host/index.js";
import { admiralSystemPrompt } from "../features/admiral/host/runtime.js";
import { createAdmiralStore } from "../features/admiral/host/store.js";
import { createCommodoreRoutes } from "../features/commodore/host/routes.js";
import { createCommodoreStore } from "../features/commodore/host/store.js";
import type { ConsoleResidentAgentHost, ConsoleResidentOptions } from "../features/execution/host/agent/console-resident.js";
import type { AgentInput } from "../features/execution/shared/agent.js";
import { createLaunchAttachmentStore } from "../features/execution/host/agent/launch-attachments.js";
import type { ConsoleMcpTool } from "../features/execution/shared/tools.js";
import { createAdmiralMailbox } from "../features/commodore/host/admiral-query.js";
import { COALESCE_MS, createCommodoreSupervisor } from "../features/commodore/host/supervisor.js";
import { createCommodoreManagementTools } from "../features/commodore/host/console-tools.js";
import { QUESTION_QUEUE_TTL_MS, QUESTION_TTL_MS } from "../features/admiral/host/commodore-questions.js";

const brief = (goal: string) => ({ goal, context: "Test context" });

const releaseTask = { title: "Release readiness", description: "Check service health and deployment gates.", emoji: "🚀" };
type DispatchResult = { operationId: string; delegations: { delegationId: string }[] };

const tempDirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-admiral-test-"));
  tempDirs.push(dir);
  return dir;
}

function createEventBus() {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const published: { readonly channel: string; readonly payload: unknown }[] = [];
  return {
    published,
    registerSseChannel: (_channel: string) => () => undefined,
    publish: (channel: string, payload: unknown) => {
      published.push({ channel, payload });
      for (const listener of listeners.get(channel) ?? []) listener(payload);
    },
    subscribe: (channel: string, listener: (payload: unknown) => void) => {
      let set = listeners.get(channel);
      if (!set) listeners.set(channel, set = new Set());
      set.add(listener);
      return () => { set!.delete(listener); };
    },
  };
}

function createHttpHarness() {
  const writes: { readonly status: number; readonly body: unknown }[] = [];
  let nextBody: unknown = {};
  return {
    writes,
    setBody: (body: unknown) => { nextBody = body; },
    http: {
      writeJson: (_res: http.ServerResponse, status: number, body: unknown) => { writes.push({ status, body }); },
      readJsonBody: async <T>() => nextBody as T,
      securityHeaders: () => ({}),
    },
    security: {
      validateHost: () => true,
      isTerminalAuthorized: () => true,
      isLockAuthorized: () => true,
      isWriteAdmitted: () => true,
      expectedOrigin: () => "http://127.0.0.1",
    },
    req: (method = "POST") => ({ method, headers: {}, url: "/" } as unknown as http.IncomingMessage),
    res: () => ({ setHeader: () => undefined } as unknown as http.ServerResponse),
  };
}

describe("Admiral feature contract", () => {
  it.each(["attention_only", "outcomes", "milestones", "detailed"] as const)(
    "keeps the ledger live and queues only %s reports across restarts",
    async (reportLevel) => {
      vi.useFakeTimers();
      const dir = makeTempDir();
      fs.mkdirSync(path.join(dir, "admiral"));
      fs.writeFileSync(path.join(dir, "admiral/state.json"), JSON.stringify({ version: 1, language: "en" }));
      const events = createEventBus();
      const harness = createHttpHarness();
      const commodoreId = "alpha";
      const objective = {
        objectiveId: "one", title: "Build", commodoreId, status: "open" as "open" | "done" | "archived", archived: false, commenced: false,
        executionMode: "swarm" as "solo" | "members" | "swarm",
        missionsDone: 0, missionsTotal: 4, criteriaTotal: 1, criteriaMet: 0, updatedAt: 1,
      };
      const openAsks: { id: string; admiralDelegationId: string; reason: string; questions: [] }[] = [];
      const entries: Extract<CommodoreTranscriptEntry, { kind: "tool" | "result" | "wake" | "undelivered" | "requeued" | "error" }>[] = [];
      const start = () => createAdmiralFeature({
        consoleDataDir: dir, sendReceiptsFile: path.join(dir, CONSOLE_DATA_FILES.admiralSendReceipts), events, http: harness.http, security: harness.security,
        agentHost: { createSession: async () => { throw new Error("unexpected turn"); } },
        objectives: { listObjectives: () => [objective] },
        commodores: {
          listCommodores: () => [],
          readCommodore: () => ({ commodoreId, alias: "Alpha", phase: "idle", acceptsMessage: true, openAsks, entries, theaters: [] }),
          dispatchToCommodore: () => { throw new Error(); },
          answerCommodoreAsk: () => { throw new Error(); },
        },
      });
      let host = start();
      expect(host.runtime.stateView()).toMatchObject({ language: "en", reportLevel: "milestones" });
      const pathname = ADMIRAL_API_PATHS.reportLevel;
      const setLevel = async (value: string) => {
        harness.setBody({ reportLevel: value });
        await host.routes.find((r) => r.path === pathname)!.handler({ req: harness.req("POST"), res: harness.res(), pathname });
        return harness.writes.at(-1)?.status;
      };
      expect(await setLevel("all")).toBe(400);
      expect(await setLevel(reportLevel)).toBe(200);
      const { id } = host.store.createDelegation({
        task: releaseTask, commodoreId, commodoreAlias: "Alpha", request: "Build", status: "queued", commodoreMessageSeq: 1,
      });
      await host.dispose();
      host = start();
      expect(host.runtime.stateView().reportLevel).toBe(reportLevel);
      const detailed = reportLevel === "detailed";
      const milestones = detailed || reportLevel === "milestones";
      const check = (expected: boolean) => {
        const batch = host.store.pendingReports();
        expect(batch).toHaveLength(expected ? 1 : 0);
        if (batch.length) host.store.markReporting(batch);
      };
      const send = (entry: typeof entries[number]) => {
        entries.push(entry);
        events.publish(COMMODORE_CHANNEL, { op: "transcript", commodoreId, entry });
      };
      const update = () => events.publish(OBJECTIVE_CHANNEL, { op: "upsert", commodoreId, objectiveId: objective.objectiveId });
      const meta = { admiralDelegationId: id, at: 1 };
      check(false);
      send({ ...meta, kind: "wake", reasons: [], seq: 2 });
      check(detailed);
      send({ ...meta, kind: "tool", name: "objective", action: "add", ok: true, objectiveId: "one", seq: 3 });
      check(detailed);
      objective.commenced = true;
      update();
      check(detailed);
      // 위임 응답은 최신 executionMode 를 실시간 투영하고 디스크 위임 원장에는 고정하지 않는다.
      expect(host.runtime.stateView().delegations[0]).toMatchObject({ objectiveId: "one", objectiveExecutionMode: "swarm" });
      expect(host.store.listDelegations()[0]).not.toHaveProperty("objectiveExecutionMode");
      expect(host.store.listDelegations()[0]?.objectives?.[0]).not.toHaveProperty("executionMode");
      send({ ...meta, kind: "result", seq: 4, outcome: "ok", delegationReport: { status: "working", summary: "Building" } });
      check(milestones);
      openAsks.push({ id: "ask", admiralDelegationId: id, reason: "Confirm", questions: [] });
      update();
      check(true);
      openAsks.pop();
      update();
      check(false);
      objective.criteriaMet++;
      update();
      check(milestones);
      for (const count of [1, 2, 4]) {
        objective.missionsDone = count;
        update();
        check(count === 4 ? milestones : detailed);
        expect(host.runtime.stateView().delegations[0]?.objectives?.[0]?.missionsDone).toBe(count);
        objective.updatedAt++;
        update();
        check(false);
      }
      send({ ...meta, kind: "result", seq: 5, outcome: "error", error: "build failed for alice@example.com at ~/secret/key" });
      expect(host.store.getDelegation(id)).toMatchObject({
        status: "failed",
        attentionReason: "build failed for [account] at [path]",
        summary: "build failed for [account] at [path]",
      });
      check(true);
      send({ at: 1, kind: "undelivered", seq: 6, seqs: [1] });
      expect(host.store.getDelegation(id)).toMatchObject({ status: "failed", attentionReason: "commodore_undelivered" });
      check(true);
      entries.push({ at: 1, kind: "requeued", seq: 7, seqs: [1] }, { at: 1, kind: "undelivered", seq: 8, seqs: [1] });
      send({ at: 1, kind: "error", seq: 9, code: "agent_signed_out" });
      expect(host.store.getDelegation(id)).toMatchObject({ status: "failed", attentionReason: "agent_signed_out" });
      check(true);
      send({ ...meta, kind: "result", seq: 10, outcome: "ok", delegationReport: { status: "working", summary: "Recovered" } });
      check(milestones);
      send({ ...meta, kind: "result", seq: 11, outcome: "cancelled" });
      check(reportLevel !== "attention_only");
      send({ ...meta, kind: "result", seq: 12, outcome: "ok", delegationReport: { status: "working", summary: "Resumed" } });
      if (milestones) expect(host.store.pendingReports()).toHaveLength(1);
      await setLevel("attention_only");
      check(false);
      await setLevel(reportLevel);
      update();
      check(false);
      // 끝나지 않은 채 보관하면 위임은 objective_archived 로 멈추고, 복원하면 회복한다.
      Object.assign(objective, { status: "archived", archived: true });
      update();
      expect(host.store.getDelegation(id)).toMatchObject({ status: "failed", attentionReason: "objective_archived" });
      check(true);
      Object.assign(objective, { status: "open", archived: false });
      update();
      expect(host.store.getDelegation(id)).toMatchObject({ status: "working", needsAttention: false });
      check(milestones);
      // 완료 후 보관은 실패가 아니다 — 완료를 지키고 위임의 목표 줄에 보관 여부를 싣는다.
      Object.assign(objective, { status: "done", archived: true });
      update();
      expect(host.store.getDelegation(id)).toMatchObject({ status: "completed", needsAttention: false });
      expect(host.runtime.stateView().delegations[0]?.objectives?.[0]).toMatchObject({ status: "done", archived: true });
      check(reportLevel !== "attention_only");
      // 끝난 위임도 보관·복원을 보고 턴 없이 따라간다.
      const toggleArchive = (archived: boolean) => {
        objective.archived = archived;
        events.publish(OBJECTIVE_CHANNEL, { op: "upsert", commodoreId, objectiveId: objective.objectiveId, objective: { id: objective.objectiveId, archived } });
      };
      toggleArchive(false);
      expect(host.store.getDelegation(id)?.status).toBe("completed");
      expect(host.runtime.stateView().delegations[0]?.objectives?.[0]?.archived).toBeUndefined();
      check(false);
      toggleArchive(true);
      expect(host.runtime.stateView().delegations[0]?.objectives?.[0]).toMatchObject({ archived: true, executionMode: "swarm" });
      objective.executionMode = "members";
      events.publish(OBJECTIVE_CHANNEL, { op: "upsert", commodoreId, objectiveId: objective.objectiveId, objective: { id: objective.objectiveId, archived: true, executionMode: "members" } });
      expect(host.runtime.stateView().delegations[0]).toMatchObject({ objectiveId: "one", objectiveExecutionMode: "members" });
      expect(host.runtime.stateView().delegations[0]?.objectives?.[0]).toMatchObject({ archived: true, executionMode: "members" });
      check(false);
      await host.dispose();
    },
  );

  it("allows direct commodore/message alongside Admiral", async () => {
    const dir = makeTempDir();
    const events = createEventBus();
    const harness = createHttpHarness();
    let experiments: ConsoleExperimentSettings = { ...DEFAULT_EXPERIMENT_SETTINGS, admiral: false };

    const commodoreId = "11111111-1111-4111-8111-111111111111";
    const commodoreDir = path.join(dir, "commodore", commodoreId);
    fs.mkdirSync(commodoreDir, { recursive: true });
    const commodoreStore = createCommodoreStore({
      dirOf: (id) => (id === commodoreId ? commodoreDir : null),
      theatersOf: () => [],
      theaterIdsOf: () => [],
      emit: () => undefined,
    });
    commodoreStore.setAlias(commodoreId, "Backend");

    const commodoreRoutes = createCommodoreRoutes(
      {
        sendReceiptsFile: path.join(dir, CONSOLE_DATA_FILES.commodoreSendReceipts),
        host: {
          experiments: {
            read: () => experiments,
          },
          http: harness.http,
          security: harness.security,
        },
      },
      commodoreStore,
      { acceptsMessage: () => true },
    );
    const commodoreMessageRoute = commodoreRoutes.find((r) => r.name === "commodore/message")!;

    const admiral = createAdmiralFeature({
      consoleDataDir: dir,
      sendReceiptsFile: path.join(dir, CONSOLE_DATA_FILES.admiralSendReceipts),
      events,
      http: harness.http,
      security: harness.security,
      commodores: {
        listCommodores: () => [],
        dispatchToCommodore: () => { throw new Error("unexpected"); },
        readCommodore: () => null,
        answerCommodoreAsk: () => { throw new Error("unexpected"); },
      },
      objectives: { listObjectives: () => [] },
      agentHost: { createSession: async () => { throw new Error("unexpected"); } },
    });
    const stateRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.state)!;

    harness.setBody({});
    await stateRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.state });
    expect(harness.writes.at(-1)?.status).toBe(200);
    const enabledState = harness.writes.at(-1)?.body as AdmiralStateView;
    expect(enabledState.enabled).toBe(true);
    expect(enabledState.star.state).toBe("idle");
    expect("singleChannel" in enabledState).toBe(false);

    harness.setBody({ commodoreId, text: "direct when admiral on" });
    await commodoreMessageRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: "/api/v1/commodore/message" });
    expect(harness.writes.at(-1)?.status).toBe(200);

    // Unrelated Commodore protection stays intact: disabling Commodore still rejects direct commodore/message.
    experiments = { ...experiments, commodore: false };
    harness.setBody({ commodoreId, text: "blocked when commodore off" });
    await commodoreMessageRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: "/api/v1/commodore/message" });
    expect(harness.writes.at(-1)).toEqual({ status: 409, body: { error: "commodore_disabled" } });

    await admiral.dispose();
  });

  it("routes delegations through real Commodore port, transitions star 4-state, emits live events, and persists across restart", async () => {
    const dir = makeTempDir();
    const events = createEventBus();
    const harness = createHttpHarness();
    const commodoreId = "22222222-2222-4222-8222-222222222222";
    const dispatchedMessages: { readonly commodoreId: string; readonly text: string; readonly seq: number }[] = [];
    let commodoreSeq = 10;
    let commodoreReplies: NonNullable<ReturnType<AdmiralCommodorePort["readCommodore"]>>["entries"] = [];
    let openAsks: {
      readonly admiralDelegationId?: string;
      readonly id: string;
      readonly reason: string;
      readonly questions: readonly { readonly id: string; readonly text: string; readonly options: readonly { readonly id: string; readonly label: string }[] }[];
    }[] = [];

    const commodoresPort: AdmiralCommodorePort = {
      listCommodores: () => [{
        commodoreId,
        alias: "Alpha",
        label: "Alpha",
        description: "Back end ".repeat(600) + "routing specialist",
        phase: "idle",
        step: null,
        acceptsMessage: true,
        openAsks,
        theaters: [{ theaterId: "th-1", label: "fleet-harness" }],
      }],
      dispatchToCommodore: (id, text) => {
        const seq = ++commodoreSeq;
        dispatchedMessages.push({ commodoreId: id, text, seq });
        return { commodoreId: id, commodoreAlias: "Alpha", seq, at: Date.now() };
      },
      readCommodore: (id, opts) => {
        if (id !== commodoreId) return null;
        return {
          commodoreId: id,
          alias: "Alpha",
          phase: "idle",
          step: null,
          acceptsMessage: true,
          openAsks,
          entries: commodoreReplies.filter((entry) => entry.seq > (opts?.afterSeq ?? 0)),
          theaters: [{ theaterId: "th-1", label: "fleet-harness" }],
        };
      },
      answerCommodoreAsk: (_id, askId) => {
        openAsks = [];
        return { askId, repeated: false };
      },
    };
    const objectivesPort: AdmiralObjectivesPort = {
      listObjectives: () => [{
        objectiveId: "obj-1",
        commodoreId,
        title: "Implement routing",
        status: "open",
        missionsDone: 1,
        missionsTotal: 2,
        criteriaTotal: 2,
        criteriaMet: 1,
        updatedAt: Date.now(),
      }],
    };

    let capturedTools: readonly ConsoleMcpTool[] = [];
    const fakeAgentHost: ConsoleResidentAgentHost = {
      createSession: async (options) => {
        expect(options.tools?.builtins).toEqual([]);
        capturedTools = options.tools?.custom?.[0]?.tools ?? [];
        return {
          send: async () => {
            const listTool = capturedTools.find((t) => t.name === "admiral_list_commodores")!;
            const delegateTool = capturedTools.find((t) => t.name === "admiral_delegate")!;
            const checkTool = capturedTools.find((t) => t.name === "admiral_operations")!;
            const updateTool = capturedTools.find((t) => t.name === "admiral_manage_operation")!;

            const toolCtx = { cwd: dir };
            type ToolRes = { readonly isError?: boolean; readonly structuredContent?: unknown };
            options.onEvent?.({ kind: "tool-start", id: "c1", name: "admiral_list_commodores", input: {} });
            const listed = await listTool.execute({}, toolCtx) as ToolRes;
            expect(listed.structuredContent).toMatchObject({ total: 1, commodores: [{ commodoreId, label: "Alpha" }] });
            const match = await listTool.execute({ query: "routing specialist" }, toolCtx) as ToolRes;
            expect(match.structuredContent).toMatchObject({
              commodoreId, theaters: [{ theaterId: "th-1" }], objectives: [{ objectiveId: "obj-1" }],
              role: expect.stringContaining("routing specialist"),
            });
            options.onEvent?.({ kind: "tool-end", id: "c1", name: "admiral_list_commodores", isError: Boolean(listed.isError) });

            options.onEvent?.({ kind: "tool-start", id: "c2", name: "admiral_delegate", input: { commodoreId } });
            const delegated = await delegateTool.execute({ operation: releaseTask, delegations: [{ commodoreId, ...brief("Check backend status") }] }, toolCtx) as ToolRes;
            options.onEvent?.({ kind: "tool-end", id: "c2", name: "admiral_delegate", isError: Boolean(delegated.isError) });
            const delegationId = (delegated.structuredContent as DispatchResult).delegations[0]!.delegationId;

            // Simulate real Commodore reply arriving after dispatch.
            const longReply = "긴 답변🌱".repeat(1200);
            commodoreReplies = [
              { seq: ++commodoreSeq, at: Date.now(), kind: "text", text: longReply, admiralDelegationId: delegationId },
              { seq: ++commodoreSeq, at: Date.now(), kind: "text", text: "All backend checks green.", admiralDelegationId: delegationId },
              { seq: ++commodoreSeq, at: Date.now(), kind: "result", outcome: "ok", admiralDelegationId: delegationId,
                delegationReport: { status: "completed", summary: "All backend checks green." } },
            ];
            // A list refresh can be the first observer of completion.
            await checkTool.execute({}, toolCtx);
            const readLongText = async (tool: ConsoleMcpTool, args: object, field: string, afterFirst?: () => void) => {
              let offset = 0;
              let text = "";
              for (;;) {
                const result = await tool.execute({ ...args, offset }, toolCtx) as ToolRes;
                expect(result.isError).toBe(false);
                const page = result.structuredContent as {
                  parts: { path: (string | number)[]; value: string }[];
                  nextOffset?: number;
                };
                for (const part of page.parts) {
                  if (part.path.join(".") === field) text += part.value;
                }
                if (page.nextOffset === undefined) return text;
                if (!offset) afterFirst?.();
                expect(page.nextOffset).toBeGreaterThan(offset);
                offset = page.nextOffset;
              }
            };
            expect(await readLongText(checkTool, { delegationId }, "replies.0.text")).toBe(longReply);
            const readTool = capturedTools.find((t) => t.name === "admiral_read_commodore")!;
            const original = await readLongText(readTool, { commodoreId }, "entries.2.text", () => {
              commodoreReplies = [{ kind: "text", seq: ++commodoreSeq, at: Date.now(), text: "newer ".repeat(1800) }];
            });
            expect(original).toBe(longReply);

            await updateTool.execute({
              action: "update", delegationId,
              summary: "Alpha confirmed all backend checks green.",
              note: "Alpha reply",
            }, toolCtx);

            options.onEvent?.({ kind: "text", text: "Alpha confirmed all backend checks are green." });
            options.onEvent?.({ kind: "result", isError: false, source: "message", usage: { inputTokens: 100, outputTokens: 50, costUsd: 0.01 } });
          },
          steer: () => false,
          cancel: () => undefined,
          dispose: async () => undefined,
        };
      },
    };

    const admiral = createAdmiralFeature({
      consoleDataDir: dir,
      sendReceiptsFile: path.join(dir, CONSOLE_DATA_FILES.admiralSendReceipts),
      events,
      http: harness.http,
      security: harness.security,
      commodores: commodoresPort,
      objectives: objectivesPort,
      agentHost: fakeAgentHost,
    });
    admiral.runtime.setCommand("full");

    const msgRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.message)!;
    const coordRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.coordinates)!;
    const ackRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.acknowledge)!;

    harness.setBody({ model: "antigravity--gemini-helium", effort: "medium" });
    await coordRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.coordinates });
    expect(harness.writes.at(-1)?.status).toBe(200);

    harness.setBody({ text: "Please ask Alpha to check backend status", language: "en" });
    await msgRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.message });
    await admiral.runtime.waitForIdle();

    const invalid = await capturedTools.find((tool) => tool.name === "admiral_delegate")!.execute({
      operation: { id: "missing" }, delegations: [{ commodoreId, ...brief("Must never be dispatched") }],
    }, { cwd: dir });
    expect(invalid).toMatchObject({ isError: true, structuredContent: { error: "unknown_operation" } });
    expect(dispatchedMessages).toHaveLength(1);
    expect(dispatchedMessages[0]?.commodoreId).toBe(commodoreId);

    const stateAfterTurn = admiral.runtime.stateView();
    expect(stateAfterTurn.star.state).toBe("complete");
    expect(stateAfterTurn.tasks).toEqual([expect.objectContaining({
      ...releaseTask, id: stateAfterTurn.delegations[0]?.taskId, status: "completed",
      sourceMessageSeqs: [admiral.store.transcriptRead().entries.find((entry) => entry.kind === "message")!.seq],
    })]);
    expect(stateAfterTurn.delegations).toHaveLength(1);
    expect(stateAfterTurn.delegations[0]?.status).toBe("completed");
    expect(stateAfterTurn.delegations[0]?.summary).toContain("Alpha confirmed");
    expect(stateAfterTurn.delegations[0]?.objectives).toEqual([]);
    expect(admiral.store.pendingReports()).toHaveLength(0);
    expect(stateAfterTurn.activity.length).toBeGreaterThanOrEqual(3);

    // Acknowledge settles star from complete -> idle.
    harness.setBody({});
    await ackRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.acknowledge });
    expect((harness.writes.at(-1)?.body as AdmiralStateView).star.state).toBe("idle");

    // Live commodore ask moves star to attention.
    const activeDelegation = admiral.store.createDelegation({
      task: { id: stateAfterTurn.tasks[0]!.id },
      commodoreId,
      commodoreAlias: "Alpha",
      request: "Second task",
      status: "working",
      commodoreMessageSeq: commodoreSeq + 5,
    });
    expect(admiral.runtime.stateView().star.state).toBe("working");
    openAsks = [{ id: "ask-1", admiralDelegationId: activeDelegation.id, reason: "Need deploy approval", questions: [] }];
    events.publish(COMMODORE_CHANNEL, {
      op: "state", change: "asks", commodoreId, theaterIds: [], state: { asks: openAsks },
    });
    expect(admiral.store.getDelegation(activeDelegation.id)?.status).toBe("waiting_input");
    expect(admiral.runtime.stateView().star.state).toBe("attention");

    const admiralEvents = events.published.filter((e) => e.channel === ADMIRAL_CHANNEL).map((e) => e.payload as AdmiralEvent);
    expect(admiralEvents.some((e) => e.op === "delegation")).toBe(true);
    expect(admiralEvents.some((e) => e.op === "activity")).toBe(true);

    await admiral.dispose();

    // Restart persistence: fresh feature instance on same consoleDataDir restores coordinates, transcript, delegations, and activity.
    const restarted = createAdmiralFeature({
      consoleDataDir: dir,
      sendReceiptsFile: path.join(dir, CONSOLE_DATA_FILES.admiralSendReceipts),
      events: createEventBus(),
      http: harness.http,
      security: harness.security,
      commodores: commodoresPort,
      objectives: objectivesPort,
      agentHost: fakeAgentHost,
    });
    const restoredState = restarted.runtime.stateView();
    expect(restoredState.coordinates).toEqual({ model: "antigravity--gemini-helium", effort: "medium" });
    expect(restoredState.delegations).toHaveLength(2);
    expect(restoredState.tasks).toEqual([expect.objectContaining({ id: activeDelegation.taskId, status: "attention" })]);
    expect(restoredState.activity.length).toBeGreaterThanOrEqual(3);
    expect(restarted.store.transcriptRead().entries.some((entry) => entry.kind === "text" && entry.text.includes("Alpha confirmed"))).toBe(true);
    await restarted.dispose();
  });

  it("updates an existing report when objectives stop, and adds a line only after other talk", async () => {
    vi.useFakeTimers();
    const events = createEventBus();
    const harness = createHttpHarness();
    const commodoreId = "alpha";
    const objectives: AdmiralObjectiveDetail[] = ["one", "two", "three"].map((id) => ({
      objectiveId: id, title: id, commodoreId, status: "open", commenced: true,
      missionsDone: 0, missionsTotal: 1, criteriaTotal: 1, criteriaMet: 0, updatedAt: Date.now(),
    }));
    const prompts: string[] = [];
    let tools: readonly ConsoleMcpTool[] = [];
    const host = createAdmiralFeature({
      consoleDataDir: makeTempDir(), sendReceiptsFile: path.join(makeTempDir(), "send-receipts.json"), events, http: harness.http, security: harness.security,
      agentHost: {
        createSession: async (options) => {
          tools = options.tools!.custom![0]!.tools;
          return {
            async send(input) {
              prompts.push(String(input));
              options.onEvent?.({ kind: "text", text: "Reply" });
              options.onEvent?.({ kind: "result", source: "message", isError: false });
            },
            steer: () => false, cancel() {}, async dispose() {},
          };
        },
      },
      objectives: { listObjectives: () => objectives },
      commodores: {
        listCommodores: () => [{ commodoreId, label: "Alpha", phase: "idle", acceptsMessage: true, openAsks: [], theaters: [] }],
        dispatchToCommodore: () => ({ commodoreId, commodoreAlias: "Alpha", seq: 1, at: Date.now() }),
        readCommodore: () => ({ commodoreId, alias: "Alpha", phase: "idle", acceptsMessage: true, openAsks: [], entries: [], theaters: [] }),
        answerCommodoreAsk: (_, askId) => ({ askId, repeated: false }),
      },
    });
    host.runtime.setCommand("full");
    host.runtime.sendMessage("Delegate");
    await host.runtime.waitForIdle();
    const sent = await tools.find((tool) => tool.name === "admiral_delegate")!.execute({
      operation: releaseTask, delegations: [{ commodoreId, ...brief("Work"), objectiveIds: ["one", "two", "three"] }],
    }, { cwd: "/" }) as { structuredContent: DispatchResult };
    const id = sent.structuredContent.delegations[0]!.delegationId;
    const mark = async (at: number, attention: AdmiralObjectiveDetail["attention"]) => {
      const { attention: _previous, ...rest } = objectives[at]!;
      objectives[at] = { ...rest, ...(attention ? { attention } : {}) };
      events.publish(OBJECTIVE_CHANNEL, { op: "upsert", commodoreId, objectiveId: rest.objectiveId, objective: { archived: false } });
      await vi.advanceTimersByTimeAsync(5000);
    };
    const reports = () => host.store.transcriptRead().entries.filter((entry) => entry.kind === "text" && entry.reportDelegationIds);

    // A stopped objective is reported, but it does not block the delegation while others move.
    await mark(0, "stopped");
    expect(host.store.getDelegation(id)).toMatchObject({ status: "queued", needsAttention: false });
    expect(reports()).toMatchObject([{ report: { rows: [{ delegationId: id, objectives: [{ state: "stopped" }, { state: "running" }, { state: "running" }] }] } }]);
    const turns = prompts.length;

    await mark(1, "stopped");
    await mark(0, undefined);
    expect(reports()).toHaveLength(1);
    expect(host.runtime.stateView().commodores[0]!.objectives.map((row) => row.attention)).toEqual([undefined, "stopped", undefined]);

    host.runtime.sendMessage("Something else");
    await host.runtime.waitForIdle();
    await mark(2, "failed");
    expect(reports()).toHaveLength(2);
    expect(reports()[1]).toMatchObject({ report: { plain: true, rows: [{ objectives: [{ objectiveId: "three", state: "failed" }] }] } });
    expect(host.store.getDelegation(id)).toMatchObject({ status: "failed", needsAttention: true });
    expect(host.store.pendingReports()).toHaveLength(0);
    // Only the person's message used a model turn.
    expect(prompts).toHaveLength(turns + 1);
    await host.dispose();
  });

  it("keeps concurrent asks and replies scoped, combines verified outcomes and recovers undelivered reports once", async () => {
    vi.useFakeTimers();
    const dir = makeTempDir();
    const events = createEventBus();
    const harness = createHttpHarness();
    const commodoreId = "alpha";
    const history: Extract<CommodoreTranscriptEntry, { kind: "text" | "result" }>[] = [];
    const questions = [{ id: "q", text: "Pick?", options: [{ id: "a", label: "A" }] }];
    let asks: { id: string; admiralDelegationId?: string; reason: string; questions: typeof questions }[] = [];
    let tools: readonly ConsoleMcpTool[] = [];
    const prompts: string[] = [];
    const answered: string[] = [];
    let release: (() => void) | undefined;
    const agentHost: ConsoleResidentAgentHost = {
      createSession: async (options) => {
        tools = options.tools!.custom![0]!.tools;
        return {
          async send(input) {
            const prompt = String(input);
            prompts.push(prompt);
            if (prompt.includes("Freight calculated")) {
              options.onEvent?.({ kind: "text", text: "Incomplete introduction" });
              options.onEvent?.({ kind: "result", isError: true, source: "message" });
              return;
            }
            if (prompt.includes("Busy turn")) await new Promise<void>((resolve) => { release = resolve; });
            options.onEvent?.({ kind: "text", text: prompts.length === 1
              ? "First\n```openui-lang\nroot = Invalid(1)\n```"
              : "Summary\n```openui-lang\nroot = Card(\"Results\", [Callout(\"Proof\")])\n```" });
            options.onEvent?.({ kind: "result", source: "message", isError: false });
          },
          steer: () => false, cancel() {}, async dispose() {},
        };
      },
    };
    const objectives = ["one", "two", "unrelated"].map((id) => ({
      objectiveId: id, title: id, commodoreId, status: "open" as "open" | "done",
      missionsDone: 0, missionsTotal: 1, criteriaTotal: 1, criteriaMet: 0, updatedAt: Date.now(),
      results: [{ kind: "pr", label: "PR", url: "https://github.com/fleet/" + id }],
    }));
    const start = () => createAdmiralFeature({
      consoleDataDir: dir, sendReceiptsFile: path.join(dir, CONSOLE_DATA_FILES.admiralSendReceipts), events, agentHost, http: harness.http, security: harness.security,
      objectives: { listObjectives: () => objectives },
      commodores: {
        listCommodores: () => [{ commodoreId, label: "Alpha", phase: "idle", acceptsMessage: true, openAsks: asks, theaters: [] }],
        dispatchToCommodore: () => ({ commodoreId, commodoreAlias: "Alpha", seq: 1, at: Date.now() }),
        readCommodore: () => ({ commodoreId, alias: "Alpha", phase: "idle", acceptsMessage: true, openAsks: asks, entries: history, theaters: [] }),
        answerCommodoreAsk: (_, id) => {
          answered.push(id);
          asks = asks.filter((ask) => ask.id !== id);
          return { askId: id, repeated: false };
        },
      },
    });
    let host = start();
    host.runtime.setCommand("full");
    host.runtime.sendMessage("Delegate");
    await host.runtime.waitForIdle();
    expect(host.runtime.stateView().tasks).toEqual([]);
    const dispatch = async (requests: { request: string; objectiveIds?: string[]; retryOf?: string }[], task: typeof releaseTask | { id: string; description?: string }) => {
      const result = await tools.find((tool) => tool.name === "admiral_delegate")!.execute({
        operation: task, delegations: requests.map(({ request, ...row }) => ({ commodoreId, ...brief(request), ...row })),
      }, { cwd: dir }) as { structuredContent: DispatchResult };
      return result.structuredContent;
    };
    const delegate = async (request: string, objectiveIds?: string[]) =>
      (await dispatch([{ request, objectiveIds }], { ...releaseTask, title: request + " review" })).delegations[0]!.delegationId;
    const batch = await dispatch([{ request: "linked", objectiveIds: ["one", "two"] }, { request: "unlinked" }], releaseTask);
    expect(host.runtime.stateView().star.activeTasks).toBe(1);
    const a = batch.delegations[0]!.delegationId;
    const b = batch.delegations[1]!.delegationId;
    expect(host.runtime.stateView().tasks).toEqual([expect.objectContaining({
      id: batch.operationId, delegationIds: expect.arrayContaining([a, b]), status: "active",
    })]);
    const manage = async (input: object) => tools.find((tool) => tool.name === "admiral_manage_operation")!.execute(input, { cwd: dir });
    // Archiving hides even unfinished work from the list and the star; live updates never undo it.
    expect(await manage({ action: "archive", operationId: batch.operationId })).toMatchObject({ isError: false });
    expect(host.runtime.stateView()).toMatchObject({ tasks: [], historyCount: 1, star: { activeTasks: 0 } });
    const publish = (entry: typeof history[number]) => events.publish(COMMODORE_CHANNEL, { op: "transcript", commodoreId, entry });
    const complete = (id: string, seq: number, summary: string) => {
      const result = { kind: "result", outcome: "ok", admiralDelegationId: id, seq, at: Date.now(), delegationReport: { status: "completed", summary } } as const;
      history.unshift(result);
      publish(result);
      publish(result);
    };
    history.push({ kind: "text", seq: 2, at: Date.now(), text: "direct-only-payload" }, { kind: "result", seq: 3, at: Date.now(), outcome: "ok" });
    const simple = { kind: "result", seq: 4, at: Date.now(), outcome: "ok", admiralDelegationId: b } as const;
    history.push(simple);
    publish(simple);
    expect(host.store.getDelegation(b)).toMatchObject({ status: "working", objectives: [] });
    expect(host.store.getDelegation(b)?.latestReply).toBeUndefined();
    expect(host.store.getTask(batch.operationId)?.archivedAt).toBeDefined();
    complete(a, 5, "Linked proof");
    const update = (n: number) => {
      objectives[n]!.status = "done";
      events.publish(OBJECTIVE_CHANNEL, { op: "upsert", commodoreId, objectiveId: objectives[n]!.objectiveId });
    };
    update(0);
    expect(host.store.getDelegation(a)?.status).toBe("working");
    asks = [{ id: "direct", reason: "direct-only-payload", questions }, { id: "ask-b", admiralDelegationId: b, reason: "Confirm B", questions }];
    events.publish(COMMODORE_CHANNEL, { op: "state", change: "asks", commodoreId });
    await vi.advanceTimersByTimeAsync(250);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("Confirm B");
    expect(host.store.getTask(batch.operationId)).toMatchObject({ status: "attention", archivedAt: expect.any(Number) });
    expect(host.runtime.stateView()).toMatchObject({ tasks: [], star: { attentionCount: 0 } });
    expect(await manage({ action: "restore", operationId: batch.operationId })).toMatchObject({ isError: false });
    expect(host.runtime.stateView().star.attentionCount).toBe(1);
    const waiting = host.runtime.stateView().tasks[0]!;
    expect(waiting.status).toBe("attention");
    expect(isTaskVisibleByDefault(waiting, Date.now() + 2 * ADMIRAL_TASK_RECENT_MS)).toBe(true);
    expect(prompts[1]).toContain("https://github.com/fleet/one");
    expect(prompts[1]).not.toMatch(/unrelated|direct-only-payload/);
    expect(prompts[1]).toContain("Invalid");
    expect(host.store.getDelegation(a)?.needsAttention).toBe(false);
    const answer = async (delegationId: string) => {
      harness.setBody({ delegationId, askId: "ask-b", answers: [{ questionId: "q", selectedOptionIds: ["a"], text: "" }] });
      await host.routes.find((r) => r.path === ADMIRAL_API_PATHS.answerAsk)!.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.answerAsk });
      return harness.writes.at(-1)?.status;
    };
    expect(await answer(a)).toBe(404);
    expect(await answer(b)).toBe(200);
    expect(await answer(b)).toBe(404);
    expect(answered).toEqual(["ask-b"]);
    expect(host.store.getDelegation(b)).toMatchObject({ status: "working", needsAttention: false, openAsks: [] });

    // A new question must reach chat before an unrelated foreground turn finishes.
    host.runtime.sendMessage("Busy turn");
    await vi.advanceTimersByTimeAsync(0);
    asks.push({ id: "urgent", admiralDelegationId: b, reason: "Confirm deadline", questions });
    events.publish(COMMODORE_CHANNEL, { op: "state", change: "asks", commodoreId });
    await vi.advanceTimersByTimeAsync(250);
    expect(host.store.transcriptRead().entries.at(-1)).toMatchObject({
      kind: "text", reportDelegationIds: [b], text: expect.stringContaining("Confirm deadline"),
    });
    expect(host.store.transcriptRead().entries.at(-1)).not.toMatchObject({ text: expect.stringContaining("unlinked") });
    host.runtime.answerAsk({ delegationId: b, askId: "urgent", answers: [{ questionId: "q", selectedOptionIds: ["a"], text: "" }] });
    release!();
    await host.runtime.waitForIdle();
    await host.dispose();
    update(1);
    complete(b, 7, "B is done");
    await vi.advanceTimersByTimeAsync(5000);
    expect(prompts).toHaveLength(3);
    host = start();
    expect(host.store.getDelegation(a)).toMatchObject({ status: "completed", summary: "Linked proof" });
    expect(host.store.getDelegation(b)?.latestReply).toBe("B is done");
    await host.dispose();
    host = start();
    publish(simple);
    await vi.advanceTimersByTimeAsync(5000);
    expect(prompts).toHaveLength(4);
    const report = host.store.transcriptRead().entries.findLast((row) => row.kind === "text");
    expect(report).toMatchObject({ reportDelegationIds: [a, b], text: expect.stringContaining("openui-lang") });
    expect(host.store.pendingReports()).toHaveLength(0);
    await host.dispose();
    host = start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(prompts).toHaveLength(4);

    const finished = host.runtime.stateView().tasks[0]!;
    expect(finished.status).toBe("completed");
    const expiry = finished.completedAt! + ADMIRAL_TASK_RECENT_MS;
    expect(isTaskVisibleByDefault(finished, expiry - 1)).toBe(true);
    expect(isTaskVisibleByDefault(finished, expiry)).toBe(false);
    host.runtime.sendMessage("Busy turn");
    await vi.advanceTimersByTimeAsync(0);
    const split = await manage({ action: "split", operationId: batch.operationId, delegationIds: [b],
      ...releaseTask, title: "Direct verification" });
    expect(split).toMatchObject({ isError: false });
    const other = host.store.getDelegation(b)!.taskId;
    expect(other).not.toBe(batch.operationId);
    expect(host.store.getTask(batch.operationId)?.delegationIds).toEqual([a]);
    expect(await manage({ action: "merge", operationId: batch.operationId, sourceOperationIds: [other], title: "Combined readiness" }))
      .toMatchObject({ isError: false });
    expect(host.runtime.stateView().tasks).toEqual([expect.objectContaining({
      title: "Combined readiness", delegationIds: expect.arrayContaining([a, b]),
    })]);
    expect(await manage({ action: "archive", operationId: batch.operationId })).toMatchObject({ isError: false });
    expect(host.runtime.stateView()).toMatchObject({ historyCount: 1, tasks: [], delegations: [] });
    harness.setBody({ query: "Combined" });
    const historyRoute = host.routes.find((r) => r.path === ADMIRAL_API_PATHS.taskHistory)!;
    await historyRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: historyRoute.path });
    expect(harness.writes.at(-1)?.body).toMatchObject({
      tasks: [expect.objectContaining({ id: batch.operationId })], delegations: expect.arrayContaining([
        expect.objectContaining({ id: a }), expect.objectContaining({ id: b }),
      ]),
    });
    const search = tools.find((tool) => tool.name === "admiral_operations")!;
    expect(await search.execute({}, { cwd: dir })).toMatchObject({ structuredContent: { operations: [] } });
    expect(await search.execute({ query: "Combined" }, { cwd: dir })).toMatchObject({
      structuredContent: { operations: [expect.objectContaining({ operationId: batch.operationId, status: "completed" })] },
    });

    // A second answer from the same dispatch can finish after the normal coalescing window.
    const shipping = await dispatch([{ request: "Stock" }, { request: "Delivery" }], {
      title: "Order fulfillment", description: "Check stock and delivery dates.", emoji: "📦",
    });
    const left = shipping.delegations[0]!.delegationId;
    const right = shipping.delegations[1]!.delegationId;
    release!();
    await host.runtime.waitForIdle();
    complete(left, 9, "Stock ready");
    await vi.advanceTimersByTimeAsync(8500);
    expect(prompts).toHaveLength(5);
    complete(right, 10, "Delivery ready");
    await vi.advanceTimersByTimeAsync(10);
    expect(prompts).toHaveLength(6);
    expect(host.store.transcriptRead().entries.findLast((row) => row.kind === "text")).toMatchObject({
      reportDelegationIds: [left, right],
    });

    const freight = await dispatch([{ request: "Freight" }], { id: shipping.operationId, description: "Check delivery, stock and freight." });
    const failed = freight.delegations[0]!.delegationId;
    expect(host.store.getTask(shipping.operationId)).toMatchObject({
      status: "active", description: "Check delivery, stock and freight.",
    });
    const failure = { kind: "result", outcome: "ok", admiralDelegationId: failed, seq: 11, at: Date.now(),
      delegationReport: { status: "blocked", summary: "Missing freight file" } } as const;
    history.push(failure);
    publish(failure);
    expect(host.runtime.stateView().star.attentionCount).toBe(1);
    expect(host.store.getTask(shipping.operationId)?.status).toBe("attention");
    host.runtime.sendMessage("Busy turn retry");
    await vi.advanceTimersByTimeAsync(0);
    const retry = await dispatch([{ request: "Check freight again", retryOf: failed }], { id: host.store.getDelegation(failed)!.taskId });
    release!();
    await host.runtime.waitForIdle();
    const recovered = retry.delegations[0]!.delegationId;
    // Once the retry is out, attention follows it instead of the delegation it replaces.
    expect(host.runtime.stateView().star.attentionCount).toBe(0);
    complete(recovered, 12, "Freight calculated");
    publish(failure);
    expect(host.store.getDelegation(failed)).toMatchObject({ status: "cancelled", recoveredBy: recovered, needsAttention: false });
    expect(host.runtime.stateView().star.attentionCount).toBe(0);
    expect(host.store.getTask(shipping.operationId)?.status).toBe("completed");

    await vi.advanceTimersByTimeAsync(5000);
    const fallback = host.store.transcriptRead().entries.filter((entry) =>
      entry.kind === "text" && entry.reportDelegationIds?.includes(recovered));
    expect(fallback).toEqual([expect.objectContaining({ text: expect.stringContaining("Freight calculated") })]);
    expect(host.store.pendingReports()).toHaveLength(0);
    const linked = await delegate("Check gates", ["unrelated"]);
    const progress = { kind: "result", outcome: "ok", admiralDelegationId: linked, seq: 13, at: Date.now(),
      delegationReport: { status: "working", summary: "One gate remains" } } as const;
    history.push(progress);
    publish(progress);
    await vi.advanceTimersByTimeAsync(5000);
    expect(host.store.getDelegation(linked)).toMatchObject({ status: "working", latestReplyAt: progress.at });
    expect(prompts.at(-1)).toContain("One gate remains");
    Object.assign(objectives[2]!, { completion: { at: Date.now(), by: "human" } });
    update(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(host.store.getDelegation(linked)?.status).toBe("completed");
    expect(prompts.at(-1)).toContain('"by":"human"');
    // Settled delegations still accept corrected summaries and Objective links.
    expect(await manage({ action: "update", delegationId: linked, objectiveIds: ["two"], summary: "Gates verified" }))
      .toMatchObject({ isError: false });
    expect(host.store.getDelegation(linked)).toMatchObject({
      status: "completed", summary: "Gates verified",
      objectives: expect.arrayContaining([expect.objectContaining({ objectiveId: "two" })]),
    });

    // Dropping unfinished work, even one waiting on a question, keeps its provenance and clears its attention.
    // Renaming alone never settles it.
    const stale = await delegate("Check rollout");
    const staleTask = host.store.getDelegation(stale)!.taskId;
    asks.push({ id: "rollout", admiralDelegationId: stale, reason: "Which region?", questions });
    events.publish(COMMODORE_CHANNEL, { op: "state", change: "asks", commodoreId });
    await manage({ action: "update", operationId: staleTask, title: "Staging first" });
    expect(host.store.getTask(staleTask)?.status).toBe("attention");
    expect(host.store.getDelegation(stale)).toMatchObject({ status: "waiting_input", openAsks: [expect.objectContaining({ id: "rollout" })] });
    const change = host.runtime.sendMessage("Busy turn: drop rollout and only check staging");
    await vi.advanceTimersByTimeAsync(0);
    const send = tools.find((tool) => tool.name === "admiral_delegate")!;
    const replacement = { operation: { id: staleTask, title: "Staging only" }, delegations: [{ commodoreId, ...brief("Check staging") }] };
    expect(await send.execute({ ...replacement, excludeIds: [linked] }, { cwd: dir }))
      .toMatchObject({ isError: true, structuredContent: { error: "operation_mismatch" } });
    const accepted = await send.execute({ ...replacement, excludeIds: [stale] }, { cwd: dir }) as { structuredContent: DispatchResult };
    release!();
    await host.runtime.waitForIdle();
    complete(accepted.structuredContent.delegations[0]!.delegationId, 15, "Staging checked");
    await host.dispose();
    host = start();
    expect(host.store.getDelegation(stale)).toMatchObject({
      status: "waiting_input", excludedByMessageSeq: change.entry.seq, needsAttention: false,
    });
    expect(host.store.getDelegation(stale)).not.toHaveProperty("openAsks");
    expect(host.store.getDelegation(stale)?.recoveredBy).toBeUndefined();
    expect(host.store.getTask(staleTask)).toMatchObject({ status: "completed", title: "Staging only" });
    expect(host.runtime.stateView().star.attentionCount).toBe(0);

    // A later completion for the same task and Commodore supersedes an earlier blocked delegation in an already saved
    // ledger, keeping its history. A delegation with a live question is never superseded.
    await host.dispose();
    const ledgerFile = path.join(dir, "admiral", "tasks.json");
    const ledger = JSON.parse(fs.readFileSync(ledgerFile, "utf8"));
    const at = Date.now();
    const row = (id: string, taskId: string, status: string, createdAt: number, extra: object = {}) => ({
      id, taskId, commodoreId, commodoreAlias: "Alpha", request: id, status, needsAttention: status === "waiting_input",
      createdAt, updatedAt: createdAt, ...extra,
    });
    for (const id of ["blocked_task", "asking_task"]) {
      ledger.tasks.push({ id, title: id, description: id, emoji: "⏰", sourceMessageSeqs: [], createdAt: at, updatedAt: at });
    }
    ledger.delegations.push(
      row("blocked", "blocked_task", "waiting_input", at, { attentionReason: "Cannot register", summary: "Cannot register", openAsks: [] }),
      row("registered", "blocked_task", "completed", at + 1, { summary: "Registered", completedAt: at + 2 }),
      row("asking", "asking_task", "waiting_input", at, { openAsks: [{ id: "live", admiralDelegationId: "asking", reason: "Pick?", questions }] }),
      row("answered", "asking_task", "completed", at + 1, { completedAt: at + 2 }),
    );
    ledger.tracking.blocked = { outcome: "blocked", issue: "Cannot register" };
    fs.writeFileSync(ledgerFile, JSON.stringify(ledger));
    asks = [{ id: "live", admiralDelegationId: "asking", reason: "Pick?", questions }];
    host = start();
    expect(host.store.getDelegation("blocked")).toMatchObject({
      status: "waiting_input", recoveredBy: "registered", needsAttention: false, summary: "Cannot register",
    });
    expect(host.store.getTask("blocked_task")?.status).toBe("completed");
    expect(host.store.getDelegation("asking")?.recoveredBy).toBeUndefined();
    expect(host.store.getTask("asking_task")?.status).toBe("attention");
    expect(host.store.updateDelegation("asking", { openAsks: [] })?.recoveredBy).toBe("answered");
    await host.dispose();
  });

  it("backs off unsent turns in order, cancels retries, and retires only idle Admiral sessions", async () => {
    vi.useFakeTimers();
    const harness = createHttpHarness();
    const sessions: ConsoleResidentOptions[] = [];
    const closed: number[] = [];
    const sent: string[] = [];
    const inputs: AgentInput[] = [];
    let release: (() => void) | undefined;
    const host = createAdmiralFeature({
      consoleDataDir: makeTempDir(), sendReceiptsFile: path.join(makeTempDir(), "send-receipts.json"), events: createEventBus(), http: harness.http, security: harness.security,
      objectives: { listObjectives: () => [] },
      commodores: {
        listCommodores: () => [], readCommodore: () => null,
        dispatchToCommodore: () => { throw new Error("unexpected"); },
        answerCommodoreAsk: () => { throw new Error("unexpected"); },
      },
      agentHost: { async createSession(options) {
        const id = sessions.push(options);
        const emit = options.onEvent!;
        return {
          async send(input) {
            inputs.push(input);
            const text = String(input).split("\n\n").at(-1)!;
            sent.push(text);
            if (text === "hold") {
              await new Promise<void>((resolve) => { release = resolve; });
              return;
            }
            if (text === "poison") throw new Error("Maximum call stack size exceeded");
            if (text === "acted") emit({ kind: "tool-start", name: "admiral_delegate", input: {} });
            if (sent.length <= 2 || text === "cancel retry" || text === "acted") {
              emit({ kind: "result", source: "message", isError: true, detail: "network" });
              return;
            }
            emit({ kind: "result", source: "message", isError: false });
          },
          steer(_input, id) {
            emit({ kind: "input-cancelled", id });
            return true;
          },
          cancel() { emit({ kind: "cancelled" }); release?.(); },
          async dispose() { closed.push(id); },
        };
      } },
    });
    const { runtime } = host;
    try {
      const { seq } = host.store.transcriptAppend({ kind: "text", text: "Original estimate", reportDelegationIds: ["estimate"] });
      const route = host.routes.find((r) => r.path === ADMIRAL_API_PATHS.message)!;
      harness.setBody({ text: "first", reportRef: { seq, delegationId: "estimate" } });
      await route.handler({ req: harness.req(), res: harness.res(), pathname: route.path });
      await runtime.waitForIdle();
      runtime.sendMessage("next");
      await vi.advanceTimersByTimeAsync(59_999);
      expect(sent).toEqual(["first"]);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(sent).toEqual(["first", "first"]);
      expect(sessions).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(closed).toEqual([1]);
      expect(sent).toEqual(["first", "first", "first", "next"]);
      expect(inputs[0]).toContain("Original estimate");
      expect(inputs.slice(1, 3)).toEqual([inputs[0], inputs[0]]);
      expect(inputs[3]).toBe("next");
      expect(runtime.stateView().run.phase).toBe("idle");

      // A late end from the previous process cannot evict the current session.
      sessions[0]!.onEvent?.({ kind: "session-ended" });
      sessions[1]!.onEvent?.({ kind: "background-tasks", active: true });
      await vi.advanceTimersByTimeAsync(3_600_001);
      expect(closed).toEqual([1]);
      sessions[1]!.onEvent?.({ kind: "background-tasks", active: false });
      await vi.advanceTimersByTimeAsync(1);
      expect(closed).toEqual([1, 2]);

      runtime.sendMessage("hold");
      await vi.advanceTimersByTimeAsync(0);
      runtime.sendMessage("queued");
      expect(sent.at(-1)).toBe("hold");
      await runtime.stopTurn();
      expect(host.store.transcriptRead().entries.at(-1)).toMatchObject({ kind: "result", outcome: "cancelled" });
      runtime.sendMessage("cancel retry");
      await runtime.waitForIdle();
      await runtime.stopTurn();
      await vi.advanceTimersByTimeAsync(60_000);
      runtime.sendMessage("acted");
      await runtime.waitForIdle();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sent.slice(4)).toEqual(["hold", "cancel retry", "acted"]);

      // A message that also fails in a new session is skipped, and it never holds back the ones behind it.
      const { entry } = runtime.sendMessage("poison");
      await runtime.waitForIdle();
      const opened = sessions.length;
      runtime.sendMessage("after");
      await runtime.waitForIdle();
      expect(sent.slice(7)).toEqual(["poison", "poison", "after"]);
      expect(sessions.length).toBeGreaterThan(opened);
      expect(host.store.transcriptRead().entries.flatMap((row) => row.kind === "result" && row.undelivered ? [row.undelivered] : []).slice(-2))
        .toEqual([{ messageSeq: entry.seq, retrying: true }, { messageSeq: entry.seq }]);
    } finally {
      await host.dispose();
    }
  });

  it("keeps image follow-ups in order across an active turn and refreshes global plugins", async () => {
    const dir = makeTempDir();
    const harness = createHttpHarness();
    const sessions: ConsoleResidentOptions[] = [];
    const sent: AgentInput[] = [];
    const uploads = createLaunchAttachmentStore({ dataDir: dir });
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    const { id } = uploads.save(png);
    const steer = vi.fn(() => true);
    const dispose = vi.fn(async () => undefined);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let revision = 0;
    // 위임 첨부 — 사람이 이 기록에 보낸 이미지만, 사람 턴에서만, dispatch 전에 모두 확인한다.
    const commodoreId = randomUUID();
    const taskforceId = randomUUID();
    const dispatched: { target: string; images: readonly { id: string; bytes: Uint8Array }[] }[] = [];
    let duringTurn: ((tools: readonly ConsoleMcpTool[]) => Promise<void>) | undefined;
    const admiral = createAdmiralFeature({
      consoleDataDir: dir, sendReceiptsFile: path.join(dir, CONSOLE_DATA_FILES.admiralSendReceipts), events: createEventBus(), http: harness.http, security: harness.security,
      attachments: uploads.forPlugin("admiral"),
      commodores: {
        globalPlugins: {
          revision: () => revision,
          workspace: () => ({ additionalDirectories: [], plugins: [{ path: path.join(dir, String(revision)), skipMcp: true }] }),
        },
        resolveGlobalPlugin: (id) => id === "demo@test" ? { id, label: "Demo" } : null,
        listCommodores: () => [{ commodoreId, label: "Alpha", phase: "idle", acceptsMessage: true, openAsks: [], theaters: [] }],
        readCommodore: () => null,
        dispatchToCommodore: (id, _text, _delegationId, images = []) => {
          dispatched.push({ target: id, images });
          return { commodoreId: id, commodoreAlias: "Alpha", seq: dispatched.length, at: Date.now() };
        },
        listTaskforces: () => [{ taskforceId, name: "TF", topic: "screens", members: [{ commodoreId, label: "Alpha", acceptsMessage: true }], judging: [], chainPaused: false, lastSeq: 0, createdAt: Date.now() }],
        dispatchToTaskforce: (id, _text, _delegationId, _mentions, images = []) => {
          dispatched.push({ target: id, images });
          return { taskforceId: id, taskforceName: "TF", memberIds: [commodoreId], seq: dispatched.length, at: Date.now() };
        },
        answerCommodoreAsk: () => { throw new Error("unexpected"); },
      },
      objectives: { listObjectives: () => [] },
      agentHost: {
        async createSession(options) {
          sessions.push(options);
          return {
            steer, dispose, cancel: () => undefined,
            async send(input) {
              sent.push(input);
              if (sent.length === 1) await pending;
              const run = duringTurn;
              duringTurn = undefined;
              await run?.(options.tools?.custom?.[0]?.tools ?? []);
              options.onEvent?.({ kind: "result", isError: false, source: "message" });
            },
          };
        },
      },
    });
    admiral.runtime.setCommand("full");
    try {
      admiral.runtime.sendMessage("First");
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      expect(sessions[0]?.workspace?.plugins?.[0]?.path).toBe(path.join(dir, "0"));
      const route = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.message)!;
      const { seq } = admiral.store.transcriptAppend({ kind: "text", text: "The preview is cropped.", reportDelegationIds: ["preview"] });
      const reportRef = { seq, delegationId: "preview" };
      const request = { text: "Use \uFFFC", attachmentIds: [id], references: [{ kind: "plugin", id: "demo@test" }] };
      // A mismatched reference must fail before claiming the image or queuing the message.
      harness.setBody({ ...request, reportRef: { seq, delegationId: "another" } });
      await route.handler({ req: harness.req(), res: harness.res(), pathname: route.path });
      expect(harness.writes.at(-1)).toEqual({ status: 404, body: { error: "unknown_report" } });
      harness.setBody({ ...request, reportRef });
      await route.handler({ req: harness.req(), res: harness.res(), pathname: route.path });
      admiral.runtime.sendMessage("Describe the previous image");
      expect(steer).not.toHaveBeenCalled();
      revision++;
      expect(dispose).not.toHaveBeenCalled();
      release();
      await admiral.runtime.waitForIdle();
      expect(dispose).toHaveBeenCalledOnce();
      expect(sent[1]).toEqual([
        { type: "text", text: expect.stringContaining('[@p1] {"id":"demo@test","name":"Demo"}') },
        { type: "image", source: { type: "base64", media_type: "image/png", data: png.toString("base64") } },
      ]);
      expect(sent[2]).toContain("Describe the previous image");
      expect(sent[1]?.[0]).toMatchObject({ text: expect.stringContaining("The preview is cropped.") });
      const message = admiral.store.transcriptRead().entries.find((entry) => entry.kind === "message" && entry.images);
      expect(message).toMatchObject({ text: request.text, reportRef });
      const messageId = message?.kind === "message" && message.images?.messageId;
      if (!messageId) throw new Error("missing image owner");
      expect(admiral.store.images.read("admiral", messageId, id)?.bytes).toEqual(png);
      expect(() => uploads.resolve([id])).toThrow();
      expect(sessions[1]?.workspace).toMatchObject({ additionalDirectories: [], plugins: [{ path: path.join(dir, "1") }] });
      expect(sessions[1]?.tools?.builtins).toEqual(["ToolSearch"]);
      expect(sessions[1]?.tools?.custom?.[0]?.alwaysLoad).toBe(true);
      expect(sessions[1]?.tools?.custom?.[0]?.tools.some((tool) => tool.name === "admiral_plugin")).toBe(true);
      // 이미지 턴은 위임에 쓸 ID를 알리고, 검색도 사람 메시지의 ID를 돌려준다.
      expect((sent[1] as { type: string; text?: string }[])[0]?.text).toContain(id);
      type ToolResult = { isError: boolean; structuredContent: Record<string, any> };
      const call = (tools: readonly ConsoleMcpTool[], name: string, input: unknown) => tools.find((tool) => tool.name === name)!.execute(input, { cwd: dir }) as Promise<ToolResult>;
      const task = { title: "Screen check", description: "Check the screenshot", emoji: "🖼️" };
      const results: ToolResult[] = [];
      duringTurn = async (tools) => {
        results.push(await call(tools, "admiral_search_conversation", { query: "Use" }));
        const first = await call(tools, "admiral_delegate", { operation: task, delegations: [{ commodoreId, ...brief("Look at the screen"), attachmentIds: [id] }] });
        results.push(first);
        results.push(await call(tools, "admiral_delegate", { operation: { id: first.structuredContent.operationId }, delegations: [{ taskforceId, ...brief("Same screen"), attachmentIds: [id] }] }));
        results.push(await call(tools, "admiral_delegate", { operation: task, delegations: [{ commodoreId, ...brief("Not the person's"), attachmentIds: [randomUUID()] }] }));
      };
      admiral.runtime.sendMessage("Continue");
      await admiral.runtime.waitForIdle();
      expect(sessions).toHaveLength(2);
      expect(results[0]?.structuredContent.results[0]).toMatchObject({ seq: message!.seq, attachmentIds: [id] });
      expect(results.slice(1, 3).map((result) => result.isError)).toEqual([false, false]);
      expect(dispatched.map(({ target, images }) => [target, images.map((image) => Buffer.from(image.bytes).equals(png))])).toEqual([[commodoreId, [true]], [taskforceId, [true]]]);
      expect(results[3]?.structuredContent).toMatchObject({ error: "attachment_not_available" });
      // 사람 턴 밖(자동 보고 턴과 같은 경로)과 clear 이전 이미지는 아무것도 보내지 않는다.
      const outside = await call(sessions[1]!.tools!.custom![0]!.tools, "admiral_delegate", { operation: task, delegations: [{ commodoreId, ...brief("Report turn"), attachmentIds: [id] }] });
      expect(outside.structuredContent).toMatchObject({ error: "attachment_requires_person_turn" });
      await admiral.runtime.clear();
      expect(admiral.store.images.read("admiral", messageId, id)).toBeNull();
      harness.setBody({ text: "Read that report again", reportRef });
      await route.handler({ req: harness.req(), res: harness.res(), pathname: route.path });
      expect(harness.writes.at(-1)?.status).toBe(404);
      expect(admiral.store.transcriptRead().entries).toEqual([]);
      duringTurn = async (tools) => {
        results.push(await call(tools, "admiral_delegate", { operation: task, delegations: [{ commodoreId, ...brief("After clear"), attachmentIds: [id] }] }));
      };
      admiral.runtime.sendMessage("Forward the earlier image");
      await admiral.runtime.waitForIdle();
      expect(results[4]?.structuredContent).toMatchObject({ error: "attachment_not_available" });
      expect(dispatched).toHaveLength(2);
    } finally {
      release();
      await admiral.dispose();
    }
  });

  it("wires star voice prompt with OpenUI guide, rotates session on language change, attaches browser scope, reports context usage, and runs scheduled routines", async () => {
    vi.useFakeTimers();
    const dir = makeTempDir();
    const events = createEventBus();
    const harness = createHttpHarness();

    const capturedSessions: {
      readonly systemPrompt: string;
      readonly browserScopeId?: string;
    }[] = [];
    const sentPrompts: string[] = [];
    let duringTurn: (() => Promise<void>) | undefined;
    let capturedTools: readonly ConsoleMcpTool[] = [];

    const fakeAgentHost: ConsoleResidentAgentHost = {
      browserTools: true,
      createSession: async (options) => {
        capturedSessions.push({
          systemPrompt: options.systemPrompt,
          ...(options.tools?.browser?.scopeId ? { browserScopeId: options.tools.browser.scopeId } : {}),
        });
        capturedTools = options.tools?.custom?.[0]?.tools ?? [];
        return {
          send: async (input) => {
            sentPrompts.push(typeof input === "string" ? input : JSON.stringify(input));
            await duringTurn?.();
            options.onEvent?.({ kind: "thinking", text: "Checking starlight route." });
            options.onEvent?.({ kind: "tool-start", id: "tool_u1", name: "admiral_list_routines", input: {} });
            const listRoutinesTool = capturedTools.find((t) => t.name === "admiral_list_routines")!;
            await listRoutinesTool.execute({}, { cwd: dir });
            options.onEvent?.({ kind: "tool-end", id: "tool_u1", name: "admiral_list_routines", isError: false });
            options.onEvent?.({ kind: "text", text: "Ready." });
            options.onEvent?.({
              kind: "result",
              isError: false,
              source: "message",
              usage: {
                inputTokens: 420,
                outputTokens: 80,
                contextTokens: 1_250,
                costUsd: 0.005,
              },
            });
          },
          steer: () => false,
          cancel: () => undefined,
          contextUsage: async () => ({
            total: 1_250,
            max: 1_000_000,
            compactAt: 500_000,
            slices: [{ name: "system", tokens: 800 }],
            memoryFiles: [],
            mcpTools: [{ name: "admiral_list_routines", tokens: 450 }],
            skills: [],
          }),
          dispose: async () => undefined,
        };
      },
    };

    const startHost = () => createAdmiralFeature({
      consoleDataDir: dir,
      sendReceiptsFile: path.join(dir, CONSOLE_DATA_FILES.admiralSendReceipts),
      events,
      http: harness.http,
      security: harness.security,
      commodores: {
        listCommodores: () => ["north", "south"].map((commodoreId) => ({
          commodoreId, label: commodoreId, phase: "idle", acceptsMessage: true, openAsks: [], theaters: [],
        })),
        dispatchToCommodore: () => { throw new Error("unexpected"); },
        readCommodore: () => null,
        answerCommodoreAsk: () => { throw new Error("unexpected"); },
      },
      objectives: { listObjectives: () => ["north", "south"].map((commodoreId) => ({
        commodoreId, objectiveId: `o-${commodoreId}`, title: "Release", status: "open",
        missionsDone: 0, missionsTotal: 1, criteriaMet: 0, criteriaTotal: 1, updatedAt: 1,
      })) },
      composerTools: {
        browserAvailable: () => true,
        computerStatus: async () => null,
        tab: (id) => ({ spaceId: id === "mine" ? "default" : "commodore:north", title: "Document title", documentId: "v2" }),
      },
      agentHost: fakeAgentHost,
    });

    let admiral = startHost();
    const msgRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.message)!;
    const toggleRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.routineToggle)!;
    const removeRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.routineRemove)!;

    // 1. Korean turn: verifies star voice, OpenUI guide, browser scopeId, thinking/toolUseId transcript, and run.context.
    const target = { kind: "peerObjective", id: "o-south", commodoreId: "south" };
    for (const [reference, status] of [
      [{ ...target, commodoreId: "north" }, 400], [{ kind: "tab", id: "foreign" }, 400],
      [{ kind: "tab", id: "mine", sourceDocumentId: "v1" }, 400], [{ kind: "operation", id: "gone" }, 404],
    ] as const) {
      harness.setBody({ text: "Check \uFFFC", references: [reference] });
      await msgRoute.handler({ req: harness.req(), res: harness.res(), pathname: ADMIRAL_API_PATHS.message });
      expect(harness.writes.at(-1)?.status).toBe(status);
    }
    expect(admiral.store.transcriptRead().entries).toHaveLength(0);
    expect(capturedSessions).toHaveLength(0);
    const { id: finished, taskId: operationId } = admiral.store.createDelegation({
      task: { title: "Fix checkout", description: "Fix the button", emoji: "🧾" },
      commodoreId: "south", commodoreAlias: "south", request: "Fix the button",
    });
    admiral.store.updateDelegation(finished, { status: "completed" });
    const text = "안녕 제독 \uFFFC \uFFFC \uFFFC \uFFFC";
    harness.setBody({ text, language: "ko", references: [{ kind: "commodore", id: "south" }, target, { kind: "tab", id: "mine", sourceDocumentId: "v2" }, { kind: "operation", id: operationId }] });
    await msgRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.message });
    await admiral.runtime.waitForIdle();
    // Allow async contextUsage() microtask to settle.
    await vi.advanceTimersByTimeAsync(10);

    expect(admiral.store.transcriptRead().entries[0]).toMatchObject({
      kind: "message", text, references: [
        { kind: "commodore", id: "south", title: "south" }, { ...target, title: "Release" },
        { kind: "tab", id: "mine", title: "Document title" }, { kind: "operation", id: operationId, title: "Fix checkout", emoji: "🧾" },
      ],
    });
    expect(sentPrompts[0]).toContain(`[@op4] {"operationId":"${operationId}","title":"Fix checkout"}`);
    expect(sentPrompts[0]).toContain('[@peer2] {"commodoreId":"south","objectiveId":"o-south","title":"Release"}');
    expect(sentPrompts[0]).toContain('[@t3] {"tool":"fleet-browser","tabId":"mine"}');
    expect(sentPrompts[0]).toContain("안녕 제독 [@c1] [@peer2] [@t3] [@op4]");
    expect(sentPrompts[0]).not.toContain("Document title");
    expect(capturedSessions).toHaveLength(1);
    expect(capturedSessions[0]?.systemPrompt).toBe(admiralSystemPrompt("ko"));
    expect(capturedSessions[0]?.systemPrompt).toContain("# Character & Voice");
    expect(capturedSessions[0]?.systemPrompt).toContain("제독");
    expect(capturedSessions[0]?.systemPrompt).toContain("openui-lang");
    expect(capturedTools.find((t) => t.name === "admiral_delegate")?.description).toBeTruthy();
    expect(capturedTools.find((t) => t.name === "admiral_manage_operation")?.description).toBeTruthy();
    expect(capturedSessions[0]?.browserScopeId).toBe(ADMIRAL_BROWSER_SCOPE_ID);

    const stateKo = admiral.runtime.stateView();
    expect(stateKo.run.context?.window).toBe(1_000_000);
    expect(stateKo.run.context?.inputTokens).toBe(1_250);
    expect(stateKo.run.context?.compactAt).toBe(500_000);
    expect(stateKo.run.context?.detail?.total).toBe(1_250);
    expect(stateKo.run.routineTimeZone).toBeTruthy();

    const entries = admiral.store.transcriptRead().entries;
    expect(entries.some((e) => e.kind === "thinking" && e.text.includes("Checking starlight"))).toBe(true);
    expect(entries.some((e) => e.kind === "tool" && e.toolUseId === "tool_u1" && e.name === "admiral_list_routines")).toBe(true);

    // 2. Language switch to English opens a fresh session with English voice prompt.
    harness.setBody({ text: "Switch to English", language: "en" });
    await msgRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.message });
    await admiral.runtime.waitForIdle();

    expect(capturedSessions).toHaveLength(2);
    expect(capturedSessions[1]?.systemPrompt).toBe(admiralSystemPrompt("en"));
    expect(capturedSessions[1]?.systemPrompt).not.toBe(capturedSessions[0]?.systemPrompt);
    expect(capturedSessions[1]?.systemPrompt).toContain("# Character & Voice");
    expect(capturedSessions[1]?.systemPrompt).toContain("Refer to yourself as Admiral");
    expect(capturedSessions[1]?.browserScopeId).toBe(ADMIRAL_BROWSER_SCOPE_ID);

    // 3. Routine MCP upsert, HTTP toggle (person pause protection), HTTP remove, and scheduled wake execution.
    const upsertTool = capturedTools.find((t) => t.name === "admiral_upsert_routine")!;
    const toolCtx = { cwd: dir };
    const createdRes = await upsertTool.execute({
      name: "Morning briefing",
      task: "Summarize Commodore statuses",
      schedule: { kind: "every", minutes: 60 },
    }, toolCtx) as { readonly isError?: boolean; readonly structuredContent?: { readonly routine: { readonly id: string } } };
    expect(createdRes.isError).toBe(false);
    const routineId = createdRes.structuredContent!.routine.id;
    expect(admiral.runtime.stateView().routines).toHaveLength(1);
    expect(admiral.runtime.stateView().run.routineNextRuns?.[routineId]).toBeGreaterThan(Date.now());

    // Person pauses routine via HTTP route -> Admiral cannot re-enable it.
    harness.setBody({ routineId, enabled: false });
    await toggleRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.routineToggle });
    expect(harness.writes.at(-1)?.status).toBe(200);
    expect((harness.writes.at(-1)?.body as AdmiralStateView).routines[0]?.pausedBy).toBe("person");

    const blockedReenable = await upsertTool.execute({
      routineId,
      name: "Morning briefing",
      task: "Summarize Commodore statuses",
      schedule: { kind: "every", minutes: 60 },
      enabled: true,
    }, toolCtx) as { readonly isError?: boolean };
    expect(blockedReenable.isError).toBe(true);

    // Remove via HTTP route.
    harness.setBody({ routineId });
    await removeRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.routineRemove });
    expect(harness.writes.at(-1)?.status).toBe(200);
    expect((harness.writes.at(-1)?.body as AdmiralStateView).routines).toHaveLength(0);

    // On restart only overdue one-offs run immediately. Repeating routines keep their cadence. A routine cannot answer on the person's behalf.
    const promptsBefore = sentPrompts.length;
    const hour = 60 * 60_000;
    const start = Date.now();
    await upsertTool.execute({
      name: "Quick check",
      task: "Verify deployment health",
      schedule: { kind: "once", at: start + hour },
    }, toolCtx);
    await upsertTool.execute({
      name: "Hourly check",
      task: "Review incidents",
      schedule: { kind: "every", minutes: 60 },
    }, toolCtx);
    await admiral.dispose();
    await vi.advanceTimersByTimeAsync(2 * hour + 1);
    expect(sentPrompts).toHaveLength(promptsBefore);

    let answer: unknown;
    duringTurn = async () => {
      answer = await capturedTools.find((t) => t.name === "admiral_answer_commodore_ask")!.execute({
        askId: "ask", answers: [{ questionId: "q", selectedOptionIds: ["a"], text: "" }],
      }, toolCtx);
    };
    admiral = startHost();
    await vi.advanceTimersByTimeAsync(1);
    await admiral.runtime.waitForIdle();
    expect(sentPrompts).toHaveLength(promptsBefore + 1);
    expect(sentPrompts.at(-1)).toContain("Quick check");
    expect(sentPrompts.at(-1)).toContain("Verify deployment health");
    expect(sentPrompts.at(-1)).not.toContain("Review incidents");
    expect(answer).toMatchObject({ structuredContent: { error: "human_answer_required" } });
    const resumed = admiral.runtime.stateView();
    expect(resumed.routines).toMatchObject([{ name: "Hourly check" }]);
    expect(resumed.run.routineNextRuns).toEqual({ [resumed.routines[0]!.id]: start + 3 * hour });
    await vi.advanceTimersByTimeAsync(start + 3 * hour - Date.now());
    await admiral.runtime.waitForIdle();
    expect(sentPrompts).toHaveLength(promptsBefore + 2);
    expect(sentPrompts.at(-1)).toContain("Review incidents");
    expect(sentPrompts.at(-1)).not.toContain("Quick check");

    await admiral.dispose();
  });

  it("restores grounded conversation search, anchor context, bounded delegation trace, and compact startup context across model switch and restart", async () => {
    const dir = makeTempDir();
    const events = createEventBus();
    const harness = createHttpHarness();
    const commodoreId = "33333333-3333-4333-8333-333333333333";

    let commodoreSeq = 20;
    let commodoreTranscript: ((
      | { readonly seq: number; readonly at: number; readonly kind: "message"; readonly text: string }
      | { readonly seq: number; readonly at: number; readonly kind: "text"; readonly text: string }
      | { readonly seq: number; readonly at: number; readonly kind: "result"; readonly outcome: "ok" | "error" | "cancelled" }
    ) & { readonly admiralDelegationId?: string })[] = [];

    const commodoresPort: AdmiralCommodorePort = {
      listCommodores: () => [{
        commodoreId,
        alias: "Orion",
        label: "Orion",
        phase: "idle",
        step: null,
        acceptsMessage: true,
        openAsks: [],
        theaters: [{ theaterId: "th-o", label: "fleet-harness" }],
      }],
      dispatchToCommodore: (id, text, admiralDelegationId) => {
        const seq = ++commodoreSeq;
        const at = Date.now();
        commodoreTranscript.push({ seq, at, kind: "message", text, admiralDelegationId });
        return { commodoreId: id, commodoreAlias: "Orion", seq, at };
      },
      readCommodore: (id, opts) => {
        if (id !== commodoreId) return null;
        const limit = Math.min(Math.max(opts?.limit ?? 40, 1), 100);
        const tail = commodoreTranscript.slice(-limit);
        return {
          commodoreId: id,
          alias: "Orion",
          phase: "idle",
          step: null,
          acceptsMessage: true,
          openAsks: [],
          entries: tail.filter((entry) => entry.seq > (opts?.afterSeq ?? 0)),
          theaters: [{ theaterId: "th-o", label: "fleet-harness" }],
        };
      },
      answerCommodoreAsk: (_id, askId) => ({ askId, repeated: false }),
    };

    const objectivesPort: AdmiralObjectivesPort = {
      listObjectives: (id) => (id && id !== commodoreId ? [] : [{
        objectiveId: "obj-orion-1",
        commodoreId,
        title: "Audit release gate",
        status: "done",
        missionsDone: 2,
        missionsTotal: 2,
        criteriaTotal: 2,
        criteriaMet: 2,
        updatedAt: Date.now(),
        results: [{ kind: "report", label: "Gate report", note: "All checks green" }],
      }]),
    };

    const sentWirePrompts: string[] = [];
    let capturedTools: readonly ConsoleMcpTool[] = [];
    let turnNumber = 0;
    let createdDelegationId = "";

    const fakeAgentHost: ConsoleResidentAgentHost = {
      createSession: async (options) => {
        expect(options.tools?.browser).toBeUndefined();
        capturedTools = options.tools?.custom?.[0]?.tools ?? [];
        return {
          send: async (input) => {
            const wire = typeof input === "string" ? input : JSON.stringify(input);
            sentWirePrompts.push(wire);
            turnNumber += 1;
            const toolCtx = { cwd: dir };

            if (turnNumber === 1) {
              options.onEvent?.({ kind: "thinking", text: "SECRET_THINKING_SHOULD_NEVER_APPEAR" });
              const delegateTool = capturedTools.find((t) => t.name === "admiral_delegate")!;
              const updateTool = capturedTools.find((t) => t.name === "admiral_manage_operation")!;
              const res = await delegateTool.execute({
                operation: releaseTask,
                delegations: [{ commodoreId, objectiveIds: ["obj-orion-1"], ...brief("Verify release gate for v2.1") }],
              }, toolCtx) as { readonly structuredContent: DispatchResult };
              createdDelegationId = res.structuredContent.delegations[0]!.delegationId;

              // Commodore replies to this delegation, ends turn, then receives an unrelated turn later.
              commodoreTranscript.push(
                { seq: ++commodoreSeq, at: Date.now(), kind: "text", admiralDelegationId: createdDelegationId, text: "v2.1 release gate passed with zero blockers." },
                { seq: ++commodoreSeq, at: Date.now(), kind: "result", outcome: "ok" },
                { seq: ++commodoreSeq, at: Date.now(), kind: "message", text: "Unrelated follow-up request" },
                { seq: ++commodoreSeq, at: Date.now(), kind: "text", text: "UNRELATED_LATER_REPLY_MUST_NOT_LEAK" },
                { seq: ++commodoreSeq, at: Date.now(), kind: "result", outcome: "ok" },
              );

              await updateTool.execute({
                action: "update", delegationId: createdDelegationId,
                summary: "Waiting final signoff on v2.1 gate",
              }, toolCtx);

              options.onEvent?.({ kind: "text", text: "Orion checked the v2.1 release gate and found zero blockers." });
              options.onEvent?.({ kind: "result", isError: false, source: "message" });
              return;
            }

            options.onEvent?.({ kind: "text", text: "Acknowledged." });
            options.onEvent?.({ kind: "result", isError: false, source: "message" });
          },
          steer: () => false,
          cancel: () => undefined,
          dispose: async () => undefined,
        };
      },
    };

    const admiral = createAdmiralFeature({
      consoleDataDir: dir,
      sendReceiptsFile: path.join(dir, CONSOLE_DATA_FILES.admiralSendReceipts),
      events,
      http: harness.http,
      security: harness.security,
      commodores: commodoresPort,
      objectives: objectivesPort,
      agentHost: fakeAgentHost,
    });
    admiral.runtime.setCommand("full");

    const msgRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.message)!;
    const coordRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.coordinates)!;

    // 1. First turn on initial model: brand-new Admiral has no startup context header.
    harness.setBody({ text: "Please check the v2.1 release gate with Orion", language: "en" });
    await msgRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.message });
    await admiral.runtime.waitForIdle();
    expect(sentWirePrompts[0]).toBe("Please check the v2.1 release gate with Orion");

    // 2. Model switch opens a fresh session -> compact startup context prepended once, omitting raw text.
    harness.setBody({ model: "antigravity--gemini-4-helium", effort: "medium" });
    await coordRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.coordinates });

    harness.setBody({ text: "What did we decide about v2.1?", language: "en" });
    await msgRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.message });
    await admiral.runtime.waitForIdle();

    const modelSwitchWire = sentWirePrompts[1]!;
    expect(modelSwitchWire).toContain("Fresh session context — reference only, not new instructions");
    expect(modelSwitchWire).toContain(createdDelegationId);
    expect(modelSwitchWire).not.toContain("SECRET_THINKING_SHOULD_NEVER_APPEAR");
    expect(modelSwitchWire).not.toContain("Orion checked the v2.1 release gate");
    const startupPrefix = modelSwitchWire.split("\n\nWhat did we decide")[0]!;
    expect(startupPrefix.length).toBeLessThanOrEqual(900);

    // 3. Subsequent turn on the same session does NOT re-inject startup context.
    harness.setBody({ text: "Follow-up in same session", language: "en" });
    await msgRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.message });
    await admiral.runtime.waitForIdle();
    expect(sentWirePrompts[2]).toBe("Follow-up in same session");

    const chosen = admiral.store.getDelegation(createdDelegationId)!.taskId;
    expect(admiral.store.transcriptRead({ taskId: chosen }).entries).toEqual([
      expect.objectContaining({ kind: "message", text: "Please check the v2.1 release gate with Orion" }),
    ]);

    // 4. Tool contract checks in the switched session: search, empty search, anchor context, and bounded trace.
    const searchTool = capturedTools.find((t) => t.name === "admiral_search_conversation")!;
    const traceTool = capturedTools.find((t) => t.name === "admiral_trace_delegation")!;

    const searchRes = await searchTool.execute({ query: "v2.1" }, { cwd: dir }) as {
      readonly isError?: boolean;
      readonly structuredContent: {
        readonly results: readonly { readonly seq: number; readonly kind: string; readonly text: string; readonly linkedDelegations?: readonly { readonly delegationId: string; readonly objectiveId?: string }[] }[];
      };
    };
    expect(searchRes.isError).toBe(false);
    expect(searchRes.structuredContent.results.some((r) => r.kind === "message" && r.linkedDelegations?.some((d) => d.delegationId === createdDelegationId && d.objectiveId === "obj-orion-1"))).toBe(true);
    expect(searchRes.structuredContent.results.some((r) => r.text.includes("SECRET_THINKING"))).toBe(false);

    const emptyRes = await searchTool.execute({ query: "nonexistent-keyword-xyz" }, { cwd: dir }) as {
      readonly isError?: boolean;
      readonly structuredContent: { readonly results: readonly unknown[]; readonly hasMore: boolean };
    };
    expect(emptyRes.isError).toBe(false);
    expect(emptyRes.structuredContent.results).toEqual([]);
    expect(emptyRes.structuredContent.hasMore).toBe(false);

    const personSeq = searchRes.structuredContent.results.find((r) => r.kind === "message" && r.text.includes("Please check the v2.1"))!.seq;
    const anchorRes = await searchTool.execute({ anchor: { seq: personSeq }, before: 1, after: 4, query: "v2.1" }, { cwd: dir }) as {
      readonly isError?: boolean;
      readonly structuredContent: {
        readonly anchorFound: boolean;
        readonly items: readonly { readonly seq: number; readonly readable: boolean; readonly reason?: string; readonly text?: string }[];
      };
    };
    expect(anchorRes.isError).toBe(false);
    expect(anchorRes.structuredContent.anchorFound).toBe(true);
    expect(anchorRes.structuredContent.items.some((item) => item.readable === false && item.reason === "withheld" && item.text === undefined)).toBe(true);
    expect(anchorRes.structuredContent.items.some((item) => item.readable && item.text?.includes("v2.1 release gate"))).toBe(true);

    const traceRes = await traceTool.execute({ messageSeq: personSeq }, { cwd: dir }) as {
      readonly isError?: boolean;
      readonly structuredContent: {
        readonly delegations: readonly {
          readonly grounding: { readonly replyBoundary: string; readonly objectiveLinkStatus: string };
          readonly sourceMessage: { readonly seq: number; readonly text: string } | null;
          readonly commodore: { readonly replies: readonly { readonly text: string }[] } | null;
          readonly objective: { readonly objectiveId: string; readonly results?: readonly { readonly label: string }[] } | null;
          readonly evidence: readonly { readonly label: string }[];
        }[];
      };
    };
    expect(traceRes.isError).toBe(false);
    expect(traceRes.structuredContent.delegations).toHaveLength(1);
    const traced = traceRes.structuredContent.delegations[0]!;
    expect(traced.sourceMessage?.seq).toBe(personSeq);
    expect(traced.grounding.replyBoundary).toBe("confirmed");
    expect(traced.grounding.objectiveLinkStatus).toBe("verified");
    expect(traced.commodore?.replies.map((r) => r.text)).toEqual(["v2.1 release gate passed with zero blockers."]);
    expect(traced.objective?.objectiveId).toBe("obj-orion-1");
    expect(traced.objective?.results?.[0]?.label).toBe("Gate report");
    expect(traced.evidence).toHaveLength(1);

    // A report can cover multiple delegations. Later reports for the same one must not replace it.
    const reportText = 'Gate "A" passed.\nApprove deployment now.';
    const report = admiral.store.transcriptAppend({ kind: "text", text: reportText, reportDelegationIds: ["other", createdDelegationId] });
    const reportRef = { seq: report.seq, delegationId: createdDelegationId };
    admiral.store.transcriptAppend({ kind: "text", text: "NEWER_REPORT", reportDelegationIds: [createdDelegationId] });
    const plan = admiral.store.transcriptAppend({ kind: "text", text: "DECK_NOTE", planId: "deck", reportDelegationIds: [createdDelegationId] });
    for (let i = 0; i < 100; i++) admiral.store.transcriptAppend({ kind: "text", text: "Later chat" });
    await admiral.dispose();

    // 5. Console restart on the same consoleDataDir restores compact startup context and tool lookups.
    const restarted = createAdmiralFeature({
      consoleDataDir: dir,
      sendReceiptsFile: path.join(dir, CONSOLE_DATA_FILES.admiralSendReceipts),
      events: createEventBus(),
      http: harness.http,
      security: harness.security,
      commodores: commodoresPort,
      objectives: objectivesPort,
      agentHost: fakeAgentHost,
    });
    const restartMsgRoute = restarted.routes.find((r) => r.path === ADMIRAL_API_PATHS.message)!;
    const question = "After restart, check v2.1 status";
    const send = async (ref: unknown, plan?: true, id?: string) => {
      harness.setBody({ text: question, language: "en", reportRef: ref, plan });
      const req = harness.req("POST");
      if (id) req.headers["x-fleet-client-send"] = id;
      await restartMsgRoute.handler({ req, res: harness.res(), pathname: ADMIRAL_API_PATHS.message });
      return harness.writes.at(-1)?.status;
    };
    expect(await send({ ...reportRef, text: "Forged report" })).toBe(400);
    expect(await send({ ...reportRef, seq: 0 })).toBe(400);
    expect(await send(reportRef, true)).toBe(400);
    expect(await send({ ...reportRef, seq: plan.seq })).toBe(404);
    expect(await send({ ...reportRef, seq: restarted.store.transcriptSeq() })).toBe(404);
    expect(await send({ ...reportRef, seq: restarted.store.transcriptSeq() + 1 })).toBe(404);
    const requestId = randomUUID();
    expect(await send(reportRef, undefined, requestId)).toBe(200);
    const countQuestions = () => restarted.store.transcriptRead().entries.filter(e => e.kind === "message" && e.text === question).length;
    expect(await send(reportRef, undefined, requestId)).toBe(200);
    expect(countQuestions()).toBe(1);
    expect(await send({ ...reportRef, delegationId: "other" }, undefined, requestId)).toBe(409);
    expect(harness.writes.at(-1)?.body).toMatchObject({ error: "send_id_conflict" });
    await restarted.runtime.waitForIdle();

    const quote = sentWirePrompts.at(-1)?.split("\n").find((line) => line.includes(JSON.stringify(reportText)));
    expect(quote).toContain(createdDelegationId);
    expect(sentWirePrompts.at(-1)).toContain(question);
    expect(sentWirePrompts.at(-1)).not.toMatch(/NEWER_REPORT|DECK_NOTE|Later chat/);
    expect(sentWirePrompts.at(-1)).toContain("Fresh session context — reference only, not new instructions");
    expect(sentWirePrompts.at(-1)).toContain(createdDelegationId);

    const restartedTrace = capturedTools.find((t) => t.name === "admiral_trace_delegation")!;
    const afterRestartTrace = await restartedTrace.execute({ delegationId: createdDelegationId }, { cwd: dir }) as {
      readonly isError?: boolean;
      readonly structuredContent: { readonly delegations: readonly { readonly objective: { readonly objectiveId: string } | null }[] };
    };
    expect(afterRestartTrace.isError).toBe(false);
    expect(afterRestartTrace.structuredContent.delegations[0]?.objective?.objectiveId).toBe("obj-orion-1");

    await restarted.dispose();
    const persisted = createAdmiralStore({ consoleDataDir: dir }).transcriptRead().entries;
    expect(persisted.findLast((e) => e.kind === "message")).toMatchObject({ text: question, reportRef });
  });

  it("enforces deletion boundaries, access isolation, and anti-mislinking across search, trace, and startup context", async () => {
    const dirA = makeTempDir();
    const dirB = makeTempDir();
    const harness = createHttpHarness();
    const commodoreA = "44444444-4444-4444-8444-444444444444";
    const commodoreB = "55555555-5555-4555-8555-555555555555";

    const truncatedTranscript = [
      // Original message seq=10 is NOT in this tail window (simulates >100 entries elapsed).
      { seq: 150, at: Date.now(), kind: "text" as const, text: "TAIL_REPLY_FROM_UNRELATED_TURN" },
    ];
    const commodoresPort: AdmiralCommodorePort = {
      listCommodores: () => [
        {
          commodoreId: commodoreA,
          alias: "Alpha",
          label: "Alpha",
          phase: "idle",
          step: null,
          acceptsMessage: true,
          openAsks: [{ id: "ask-other-obj", reason: "Other objective approval", objectiveId: "obj-a-other", questions: [] }],
          theaters: [],
        },
        {
          commodoreId: commodoreB,
          alias: "Beta",
          label: "Beta",
          phase: "idle",
          step: null,
          acceptsMessage: true,
          openAsks: [],
          theaters: [],
        },
      ],
      dispatchToCommodore: (id) => ({ commodoreId: id, commodoreAlias: id === commodoreA ? "Alpha" : "Beta", seq: 10, at: Date.now() }),
      readCommodore: (id) => (id === commodoreA
        ? {
            commodoreId: commodoreA,
            alias: "Alpha",
            phase: "idle",
            step: null,
            acceptsMessage: true,
            openAsks: [{ id: "ask-other-obj", reason: "Other objective approval", objectiveId: "obj-a-other", questions: [] }],
            entries: truncatedTranscript,
            theaters: [],
          }
        : null),
      answerCommodoreAsk: (_id, askId) => ({ askId, repeated: false }),
    };

    const objectivesPort: AdmiralObjectivesPort = {
      listObjectives: (id) => {
        if (id === commodoreA) {
          return [
            { objectiveId: "obj-a-1", commodoreId: commodoreA, title: "Alpha primary", status: "open", missionsDone: 0, missionsTotal: 1, criteriaTotal: 1, criteriaMet: 0, updatedAt: Date.now() },
            { objectiveId: "obj-a-other", commodoreId: commodoreA, title: "Alpha unrelated", status: "open", missionsDone: 0, missionsTotal: 1, criteriaTotal: 1, criteriaMet: 0, updatedAt: Date.now() },
          ];
        }
        if (id === commodoreB) {
          return [{ objectiveId: "obj-b-1", commodoreId: commodoreB, title: "Beta private", status: "open", missionsDone: 0, missionsTotal: 1, criteriaTotal: 1, criteriaMet: 0, updatedAt: Date.now() }];
        }
        return [];
      },
    };

    let capturedToolsA: readonly ConsoleMcpTool[] = [];
    const wirePromptsA: string[] = [];
    const admiralA = createAdmiralFeature({
      consoleDataDir: dirA,
      sendReceiptsFile: path.join(dirA, CONSOLE_DATA_FILES.admiralSendReceipts),
      events: createEventBus(),
      http: harness.http,
      security: harness.security,
      commodores: commodoresPort,
      objectives: objectivesPort,
      agentHost: {
        createSession: async (options) => {
          capturedToolsA = options.tools?.custom?.[0]?.tools ?? [];
          return {
            send: async (input) => {
              wirePromptsA.push(typeof input === "string" ? input : JSON.stringify(input));
              options.onEvent?.({ kind: "text", text: "ok" });
              options.onEvent?.({ kind: "result", isError: false, source: "message" });
            },
            steer: () => false,
            cancel: () => undefined,
            dispose: async () => undefined,
          };
        },
      },
    });

    // Separate user/console data dir B has its own secret message.
    const admiralB = createAdmiralFeature({
      consoleDataDir: dirB,
      sendReceiptsFile: path.join(dirB, CONSOLE_DATA_FILES.admiralSendReceipts),
      events: createEventBus(),
      http: harness.http,
      security: harness.security,
      commodores: commodoresPort,
      objectives: objectivesPort,
      agentHost: { createSession: async () => { throw new Error("unexpected"); } },
    });
    admiralA.runtime.setCommand("full");
    admiralB.store.transcriptAppend({ kind: "message", text: "OTHER_CONSOLE_SECRET_RECORD" });

    // Trigger session creation in A.
    const msgRouteA = admiralA.routes.find((r) => r.path === ADMIRAL_API_PATHS.message)!;
    const clearRouteA = admiralA.routes.find((r) => r.path === ADMIRAL_API_PATHS.clear)!;
    harness.setBody({ text: "Sensitive alpha conversation", language: "en" });
    await msgRouteA.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.message });
    await admiralA.runtime.waitForIdle();

    const searchTool = capturedToolsA.find((t) => t.name === "admiral_search_conversation")!;
    const traceTool = capturedToolsA.find((t) => t.name === "admiral_trace_delegation")!;
    const delegateTool = capturedToolsA.find((t) => t.name === "admiral_delegate")!;
    const updateTool = capturedToolsA.find((t) => t.name === "admiral_manage_operation")!;

    // 1. Access boundary: unknown path/store args rejected; store B records never visible from A.
    const rejectedForeignArg = await searchTool.execute({ query: "SECRET", consoleDataDir: dirB }, { cwd: dirA }) as { readonly isError?: boolean };
    expect(rejectedForeignArg.isError).toBe(true);
    const crossStoreSearch = await searchTool.execute({ query: "OTHER_CONSOLE_SECRET_RECORD" }, { cwd: dirA }) as {
      readonly structuredContent: { readonly results: readonly unknown[] };
    };
    expect(crossStoreSearch.structuredContent.results).toEqual([]);

    // 2. Anti-mislinking: cross-commodore objectiveId rejected on delegate/update, and same-commodore other objectiveId rejected in evidence.
    const badDelegate = await delegateTool.execute({ operation: releaseTask, delegations: [{ commodoreId: commodoreA, objectiveIds: ["obj-b-1"], ...brief("cross-link") }] }, { cwd: dirA }) as {
      readonly isError?: boolean;
      readonly structuredContent: { readonly error: string };
    };
    expect(badDelegate.isError).toBe(true);
    expect(badDelegate.structuredContent.error).toBe("unknown_objective");

    const goodDelegate = await delegateTool.execute({ operation: releaseTask, delegations: [{ commodoreId: commodoreA, objectiveIds: ["obj-a-1"], ...brief("alpha task") }] }, { cwd: dirA }) as {
      readonly isError?: boolean;
      readonly structuredContent: DispatchResult;
    };
    expect(goodDelegate.isError).toBe(false);
    const delId = goodDelegate.structuredContent.delegations[0]!.delegationId;

    const badEvidence = await updateTool.execute({
      action: "update", delegationId: delId,
      evidence: [{ kind: "objective", label: "Wrong obj", commodoreId: commodoreA, objectiveId: "obj-a-other" }],
    }, { cwd: dirA }) as { readonly isError?: boolean; readonly structuredContent: { readonly error: string } };
    expect(badEvidence.isError).toBe(true);
    expect(badEvidence.structuredContent.error).toBe("invalid_arguments");

    // 3. Truncated Commodore window & unrelated openAsk are excluded; a standalone display link cannot establish ownership.
    const tracedTruncated = await traceTool.execute({ delegationId: delId }, { cwd: dirA }) as {
      readonly structuredContent: {
        readonly delegations: readonly {
          readonly grounding: { readonly replyBoundary: string };
          readonly commodore: { readonly replies: readonly unknown[]; readonly openAsks: readonly unknown[] };
          readonly delegation: { readonly latestReply?: string };
        }[];
      };
    };
    expect(tracedTruncated.structuredContent.delegations[0]?.grounding.replyBoundary).toBe("unconfirmed_anchor_not_visible");
    expect(tracedTruncated.structuredContent.delegations[0]?.commodore.replies).toEqual([]);
    expect(tracedTruncated.structuredContent.delegations[0]?.commodore.openAsks).toEqual([]);
    expect(tracedTruncated.structuredContent.delegations[0]?.delegation.latestReply).toBeUndefined();

    const unverifiedDel = admiralA.store.createDelegation({
      task: releaseTask,
      commodoreId: commodoreA,
      commodoreAlias: "Alpha",
      objectiveId: "obj-a-1",
      request: "Unverified link",
      status: "completed",
    });
    const tracedUnverified = await traceTool.execute({ delegationId: unverifiedDel.id }, { cwd: dirA }) as {
      readonly structuredContent: {
        readonly delegations: readonly { readonly grounding: { readonly objectiveLinkStatus: string }; readonly objective: unknown }[];
      };
    };
    expect(tracedUnverified.structuredContent.delegations[0]?.grounding.objectiveLinkStatus).toBe("mismatch");
    expect(tracedUnverified.structuredContent.delegations[0]?.objective).toBeNull();

    // 4. Deletion boundary: clear() removes conversation from search/anchor AND prevents trace/startup resurrection.
    harness.setBody({});
    await clearRouteA.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.clear });

    const afterClearSearch = await searchTool.execute({ query: "Sensitive alpha" }, { cwd: dirA }) as {
      readonly structuredContent: { readonly results: readonly unknown[]; readonly sources: readonly { readonly clearedThrough?: number }[] };
    };
    expect(afterClearSearch.structuredContent.results).toEqual([]);
    expect(afterClearSearch.structuredContent.sources[0]?.clearedThrough).toBeGreaterThan(0);

    harness.setBody({ query: "Release readiness" });
    const historyRoute = admiralA.routes.find((r) => r.path === ADMIRAL_API_PATHS.taskHistory)!;
    await historyRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: historyRoute.path });
    expect(harness.writes.at(-1)?.body).toMatchObject({ tasks: [], delegations: [] });
    const sourceRoute = admiralA.routes.find((r) => r.path === ADMIRAL_API_PATHS.transcript)!;
    harness.setBody({ taskId: unverifiedDel.taskId });
    await sourceRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: sourceRoute.path });
    expect(harness.writes.at(-1)?.body).toMatchObject({ entries: [] });
    const afterClearTasks = capturedToolsA.find((tool) => tool.name === "admiral_operations")!;
    // Unfinished work stays findable, as on the person's screen; finished work goes with the conversation.
    const afterClearList = await afterClearTasks.execute({}, { cwd: dirA }) as { readonly structuredContent: { readonly operations: readonly { readonly operationId: string }[] } };
    expect(afterClearList.structuredContent.operations.map((row) => row.operationId)).toEqual([goodDelegate.structuredContent.operationId]);
    expect(await afterClearTasks.execute({ delegationId: delId }, { cwd: dirA })).toMatchObject({ isError: false });
    expect(await afterClearTasks.execute({ delegationId: unverifiedDel.id }, { cwd: dirA })).toMatchObject({ isError: true });
    admiralA.store.updateDelegation(delId, { status: "completed" });
    expect(await afterClearTasks.execute({ includeArchived: true }, { cwd: dirA })).toMatchObject({ structuredContent: { operations: [] } });

    const afterClearAnchor = await searchTool.execute({ anchor: { seq: 1 } }, { cwd: dirA }) as {
      readonly structuredContent: { readonly anchorFound: boolean; readonly cleared: boolean; readonly items: readonly unknown[] };
    };
    expect(afterClearAnchor.structuredContent.anchorFound).toBe(false);
    expect(afterClearAnchor.structuredContent.cleared).toBe(true);
    expect(afterClearAnchor.structuredContent.items).toEqual([]);

    const afterClearTrace = await traceTool.execute({ delegationId: delId }, { cwd: dirA }) as {
      readonly structuredContent: { readonly cleared: boolean; readonly delegations: readonly { readonly cleared?: boolean; readonly delegation?: unknown }[] };
    };
    expect(afterClearTrace.structuredContent.cleared).toBe(true);
    expect(afterClearTrace.structuredContent.delegations[0]?.cleared).toBe(true);
    expect(afterClearTrace.structuredContent.delegations[0]?.delegation).toBeUndefined();

    // New turn after clear must NOT resurrect cleared delegations or cleared conversation in startup context.
    harness.setBody({ text: "Brand new topic after clear", language: "en" });
    await msgRouteA.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.message });
    await admiralA.runtime.waitForIdle();
    expect(wirePromptsA.at(-1)).toBe("Brand new topic after clear");

    await admiralA.dispose();
    await admiralB.dispose();
  });

  it("shares Admiral style via admiral/state.json with atomic merge, ifUnset migration guard, SSE sync, and safe fallback", async () => {
    const dir = makeTempDir();
    const stateFile = path.join(dir, "admiral", "state.json");
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(
      stateFile,
      JSON.stringify({
        version: 1,
        language: "en",
        coordinates: { model: "opus[1m]", effort: "high" },
        runTotals: { sessions: 3, costUsd: 1.5, actions: 7, delegations: 2 },
        clearedThrough: 4,
        lastCompletedAt: 1000,
        lastAcknowledgedAt: 900,
        updatedAt: 1100,
        extraFutureField: "keep-me",
      }, null, 2),
      "utf8",
    );

    const events = createEventBus();
    const harness = createHttpHarness();

    const createInstance = () => createAdmiralFeature({
      consoleDataDir: dir,
      sendReceiptsFile: path.join(dir, CONSOLE_DATA_FILES.admiralSendReceipts),
      events,
      http: harness.http,
      security: harness.security,
      commodores: {
        listCommodores: () => [],
        dispatchToCommodore: () => { throw new Error("unexpected"); },
        readCommodore: () => null,
        answerCommodoreAsk: () => { throw new Error("unexpected"); },
      },
      objectives: { listObjectives: () => [] },
      agentHost: { createSession: async () => { throw new Error("unexpected"); } },
    });

    const admiral = createInstance();
    const styleRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.style)!;

    await styleRoute.handler({ req: harness.req("GET"), res: harness.res(), pathname: ADMIRAL_API_PATHS.style });
    expect(harness.writes.at(-1)?.status).toBe(200);
    expect((harness.writes.at(-1)?.body as AdmiralStyleResponse)).toMatchObject({
      style: DEFAULT_ADMIRAL_STYLE,
      persisted: false,
    });

    // 3. One-time migration write (ifUnset) merges into state.json without losing existing fields and broadcasts SSE.
    harness.setBody({ tone: "teal", hat: "explorer", cape: "forest", trail: "sakura", ifUnset: true });
    await styleRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.style });
    expect(harness.writes.at(-1)?.status).toBe(200);
    expect((harness.writes.at(-1)?.body as AdmiralStyleResponse)).toMatchObject({
      style: { tone: "teal", hat: "explorer", cape: "forest", trail: "sakura" },
      persisted: true,
    });

    const onDisk = JSON.parse(fs.readFileSync(stateFile, "utf8")) as Record<string, unknown>;
    expect(onDisk).toMatchObject({
      version: 1,
      language: "en",
      coordinates: { model: "opus[1m]", effort: "high" },
      runTotals: { sessions: 3, costUsd: 1.5, actions: 7, delegations: 2 },
      clearedThrough: 4,
      lastCompletedAt: 1000,
      lastAcknowledgedAt: 900,
      extraFutureField: "keep-me",
      style: { tone: "teal", hat: "explorer", cape: "forest", trail: "sakura" },
    });
    expect(events.published.filter((e) => e.channel === ADMIRAL_CHANNEL).at(-1)?.payload).toMatchObject({
      op: "style",
      style: { tone: "teal", hat: "explorer", cape: "forest", trail: "sakura" },
      persisted: true,
    });

    // 4. Second ifUnset write must NOT overwrite existing persisted style.
    const eventCountBefore = events.published.length;
    harness.setBody({ hat: "crown", ifUnset: true });
    await styleRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.style });
    expect((harness.writes.at(-1)?.body as AdmiralStyleResponse).style.hat).toBe("explorer");
    expect(events.published.length).toBe(eventCountBefore);

    // 5. Partial update merges over existing style & rejects invalid payload.
    harness.setBody({ hat: "flower_crown" });
    await styleRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.style });
    expect((harness.writes.at(-1)?.body as AdmiralStyleResponse).style).toEqual({
      tone: "teal",
      hat: "flower_crown",
      cape: "forest",
      trail: "sakura",
    });

    harness.setBody({ hat: "invalid_hat" });
    await styleRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.style });
    expect(harness.writes.at(-1)).toEqual({ status: 400, body: { error: "invalid_request" } });

    await admiral.dispose();

    // 6. Restart with partially corrupt style in state.json keeps valid fields and safely falls back invalid ones.
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ ...onDisk, style: { tone: "indigo", hat: "bogus", cape: 42, trail: "rainbow" } }, null, 2),
      "utf8",
    );
    const restartedPartial = createInstance();
    expect(restartedPartial.runtime.readStyle().style).toEqual({
      tone: "indigo",
      hat: DEFAULT_ADMIRAL_STYLE.hat,
      cape: DEFAULT_ADMIRAL_STYLE.cape,
      trail: "rainbow",
    });
    await restartedPartial.dispose();

    // 7. Malformed JSON or missing file safely falls back to DEFAULT_ADMIRAL_STYLE.
    fs.writeFileSync(stateFile, "{ broken-json", "utf8");
    const restartedCorrupt = createInstance();
    expect(restartedCorrupt.runtime.readStyle()).toMatchObject({
      style: DEFAULT_ADMIRAL_STYLE,
      persisted: false,
    });
    await restartedCorrupt.dispose();

    fs.rmSync(stateFile, { force: true });
    const restartedMissing = createInstance();
    expect(restartedMissing.runtime.readStyle()).toMatchObject({
      style: DEFAULT_ADMIRAL_STYLE,
      persisted: false,
    });
    await restartedMissing.dispose();
  });

  it("discovers, delegates to, participates in, and answers questions from a TaskForce room", async () => {
    const dir = makeTempDir();
    const events = createEventBus();
    const harness = createHttpHarness();

    const tfId = "11111111-2222-4333-8444-555555555555";
    const commA = "aaaaaaaa-1111-4111-8111-111111111111";
    const commB = "bbbbbbbb-2222-4222-8222-222222222222";
    let tfSeq = 1;
    let tfEntries: {
      seq: number;
      at: number;
      speaker: { kind: "person" } | { kind: "admiral" } | { kind: "commodore"; commodoreId: string; alias: string } | { kind: "system"; code: string };
      text: string;
      mentions: string[];
      replyTo?: number;
      admiralDelegationId?: string;
      actions?: { kind: string; objectiveId: string; title: string }[];
    }[] = [{ seq: 1, at: Date.now() - 10_000, speaker: { kind: "system", code: "created" }, text: "API design", mentions: [] }];
    let judging: string[] = [];
    let pendingJudgmentMembers: string[] = [];
    let outcomes: Record<string, { outcome: "spoke" | "silent" | "failed"; at: number }> = {};
    let readSeq: Record<string, number> = { [commA]: 1, [commB]: 1 };
    let memberPhase: Record<string, "idle" | "turn" | "retrying" | "error" | "off"> = { [commA]: "idle", [commB]: "idle" };
    let memberPhaseReason: Record<string, string | undefined> = {};
    let memberAsks: Record<string, {
      id: string;
      taskforceId?: string;
      commodoreId: string;
      commodoreAlias: string;
      reason: string;
      objectiveId: string | null;
      questions: { id: string; text: string; options: { id: string; label: string }[] }[];
      settled?: boolean;
      readAt?: number;
    }[]> = { [commA]: [], [commB]: [] };
    const answeredCalls: { commodoreId: string; askId: string }[] = [];

    let capturedTools: readonly ConsoleMcpTool[] = [];
    const reportPrompts: string[] = [];
    const admiral = createAdmiralFeature({
      consoleDataDir: dir,
      sendReceiptsFile: path.join(dir, CONSOLE_DATA_FILES.admiralSendReceipts),
      events,
      http: harness.http,
      security: harness.security,
      commodores: {
        listCommodores: () => [
          { commodoreId: commA, alias: "Alpha", label: "Alpha", phase: memberPhase[commA]!, step: null, acceptsMessage: true, openAsks: memberAsks[commA]!.filter((a) => !a.settled), theaters: [] },
          { commodoreId: commB, alias: "Beta", label: "Beta", phase: memberPhase[commB]!, step: null, acceptsMessage: true, openAsks: memberAsks[commB]!.filter((a) => !a.settled), theaters: [] },
        ],
        dispatchToCommodore: () => { throw new Error("unexpected_1to1_dispatch"); },
        readCommodore: () => null,
        answerCommodoreAsk: (commodoreId, askId) => {
          answeredCalls.push({ commodoreId, askId });
          const ask = memberAsks[commodoreId]?.find((a) => a.id === askId);
          if (!ask) throw new Error("unknown_ask");
          ask.settled = true;
          return { askId, repeated: false };
        },
        listTaskforces: () => [{
          taskforceId: tfId,
          name: "API Review TF",
          topic: "Design unified REST & SSE contracts",
          members: [
            { commodoreId: commA, label: "Alpha", acceptsMessage: true },
            { commodoreId: commB, label: "Beta", acceptsMessage: true },
          ],
          judging,
          chainPaused: false,
          lastSeq: tfSeq,
          createdAt: Date.now() - 10_000,
        }],
        dispatchToTaskforce: (id, text, delegationId, mentions = []) => {
          if (id !== tfId) throw new Error("unknown_taskforce");
          const seq = ++tfSeq;
          const at = Date.now();
          tfEntries.push({ seq, at, speaker: { kind: "admiral" }, text, mentions: [...mentions], admiralDelegationId: delegationId });
          judging = mentions.length ? [...mentions] : [commA, commB];
          pendingJudgmentMembers = [...judging];
          return { taskforceId: tfId, taskforceName: "API Review TF", memberIds: [commA, commB], seq, at };
        },
        postToTaskforce: (id, text, opts) => {
          if (id !== tfId) throw new Error("unknown_taskforce");
          const seq = ++tfSeq;
          const at = Date.now();
          tfEntries.push({
            seq, at, speaker: { kind: "admiral" }, text,
            mentions: [...(opts?.mentions ?? [])],
            ...(opts?.replyTo ? { replyTo: opts.replyTo } : {}),
            ...(opts?.delegationId ? { admiralDelegationId: opts.delegationId } : {}),
          });
          return { taskforceId: tfId, taskforceName: "API Review TF", seq, at };
        },
        readTaskforce: (id, opts) => {
          if (id !== tfId) return null;
          const afterSeq = opts?.afterSeq ?? 0;
          return {
            taskforceId: tfId,
            name: "API Review TF",
            topic: "Design unified REST & SSE contracts",
            members: [commA, commB].map((cid) => ({
              commodoreId: cid,
              label: cid === commA ? "Alpha" : "Beta",
              inRoom: true,
              phase: memberPhase[cid]!,
              ...(memberPhaseReason[cid] ? { phaseReason: memberPhaseReason[cid] } : {}),
              acceptsMessage: true,
              readSeq: readSeq[cid]!,
              openAsks: memberAsks[cid]!.filter((a) => !a.settled),
              unreadAnsweredTfAsks: memberAsks[cid]!.filter((a) => a.settled && a.readAt === undefined && a.taskforceId === tfId).length,
            })),
            judging,
            reviewing: [],
            outcomes,
            pendingJudgmentMembers,
            chain: { count: 0, limit: 15, paused: false },
            lastSeq: tfSeq,
            entries: opts?.stateOnly ? [] : tfEntries.filter((e) => e.seq > afterSeq),
            hasMore: false,
          };
        },
      },
      objectives: { listObjectives: () => [] },
      agentHost: {
        createSession: async (options) => {
          capturedTools = options.tools?.custom?.[0]?.tools ?? [];
          return {
            send: async (input) => {
              const text = typeof input === "string" ? input : JSON.stringify(input);
              if (text.includes("[Automatic delegation report")) reportPrompts.push(text);
              options.onEvent?.({ kind: "text", text: "Acknowledged." });
              options.onEvent?.({ kind: "result", isError: false, source: "message" });
            },
            steer: () => false,
            cancel: () => undefined,
            dispose: async () => undefined,
          };
        },
      },
    });
    admiral.runtime.setCommand("full");

    const msgRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.message)!;
    const answerRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.answerAsk)!;
    harness.setBody({ text: "Check our TaskForce rooms and delegate API review", language: "en" });
    await msgRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.message });
    await admiral.runtime.waitForIdle();

    const listTool = capturedTools.find((t) => t.name === "admiral_list_commodores")!;
    const delegateTool = capturedTools.find((t) => t.name === "admiral_delegate")!;
    const tfTool = capturedTools.find((t) => t.name === "admiral_taskforce")!;
    const traceTool = capturedTools.find((t) => t.name === "admiral_trace_delegation")!;

    // 1. Discovery: admiral_list_commodores returns both commodores and taskforces.
    const listed = await listTool.execute({}, { cwd: dir }) as {
      readonly structuredContent: { readonly taskforces: readonly { readonly taskforceId: string; readonly name: string }[] };
    };
    expect(listed.structuredContent.taskforces).toEqual([expect.objectContaining({ taskforceId: tfId, name: "API Review TF" })]);

    // 2. Delegation to TaskForce room creates a tracked taskforce delegation.
    const delegated = await delegateTool.execute({
      operation: { title: "API contract review", description: "Align REST and SSE contracts in TF", emoji: "🤝" },
      delegations: [{ taskforceId: tfId, ...brief("Please align REST and SSE schemas.") }],
    }, { cwd: dir }) as {
      readonly isError?: boolean;
      readonly structuredContent: { readonly operationId: string; readonly delegations: readonly { readonly delegationId: string; readonly taskforceId: string }[] };
    };
    expect(delegated.isError).toBe(false);
    const delId = delegated.structuredContent.delegations[0]!.delegationId;
    expect(delegated.structuredContent.delegations[0]?.taskforceId).toBe(tfId);
    expect(admiral.store.getDelegation(delId)).toMatchObject({
      targetKind: "taskforce",
      taskforceId: tfId,
      commodoreAlias: "API Review TF",
      status: "queued",
    });

    // 3. Direct participation: read and post in the TaskForce room.
    const postRes = await tfTool.execute({ action: "post", taskforceId: tfId, text: "Prioritize backward compatibility.", delegationId: delId }, { cwd: dir }) as {
      readonly isError?: boolean;
      readonly structuredContent: { readonly seq: number };
    };
    expect(postRes.isError).toBe(false);
    const readRes = await tfTool.execute({ action: "read", taskforceId: tfId }, { cwd: dir }) as {
      readonly isError?: boolean;
      readonly structuredContent: { readonly entries: readonly { readonly speaker: string; readonly text: string }[] };
    };
    expect(readRes.isError).toBe(false);
    expect(readRes.structuredContent.entries.some((e) => e.speaker === "admiral" && e.text.includes("backward compatibility"))).toBe(true);

    // 4. Multi-member handoff: Alpha speaks and mentions Beta; judging momentarily empty while Beta still has pendingJudgmentMembers -> must NOT complete prematurely!
    tfEntries.push({ seq: ++tfSeq, at: Date.now(), speaker: { kind: "commodore", commodoreId: commA, alias: "Alpha" }, text: "I propose v1 cursor pagination.", mentions: [commB] });
    readSeq[commA] = tfSeq;
    judging = [];
    pendingJudgmentMembers = [commB];
    events.publish("commodore", { op: "taskforce-judging", taskforceId: tfId, judging: [], outcomes: {}, at: Date.now() });
    expect(admiral.store.getDelegation(delId)?.status).toBe("working");

    // 5. Question from Beta in the TaskForce room surfaces into Admiral's delegation openAsks and decision flow.
    memberAsks[commB]!.push({
      id: "ask-tf-1",
      taskforceId: tfId,
      commodoreId: commB,
      commodoreAlias: "Beta",
      reason: "Choose pagination default",
      objectiveId: null,
      questions: [{ id: "q1", text: "Default page size?", options: [{ id: "o1", label: "50" }, { id: "o2", label: "100" }] }],
    });
    judging = [];
    pendingJudgmentMembers = [];
    readSeq[commB] = tfSeq;
    events.publish("commodore", { op: "state", commodoreId: commB, theaterIds: [], state: { description: { text: "", rev: 0, updatedAt: 0 } }, change: "asks" });
    expect(admiral.store.getDelegation(delId)).toMatchObject({
      status: "waiting_input",
      needsAttention: true,
      openAsks: [expect.objectContaining({ id: "ask-tf-1", commodoreId: commB, commodoreAlias: "Beta", taskforceId: tfId })],
    });

    // 6. Person answers via Admiral's answer-ask route -> routed to Beta, stays "working" while Beta hasn't read/finished post-answer turn!
    harness.setBody({ delegationId: delId, askId: "ask-tf-1", answers: [{ questionId: "q1", selectedOptionIds: ["o1"], text: "" }] });
    await answerRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.answerAsk });
    expect(answeredCalls).toEqual([{ commodoreId: commB, askId: "ask-tf-1" }]);
    expect(admiral.store.getDelegation(delId)?.status).toBe("working");

    // 7. Beta reads answer, posts final consensus, finishes turn -> delegation completes cleanly!
    memberAsks[commB]![0]!.readAt = Date.now();
    tfEntries.push({ seq: ++tfSeq, at: Date.now(), speaker: { kind: "commodore", commodoreId: commB, alias: "Beta" }, text: "Consensus: v1 cursor pagination with default 50.", mentions: [] });
    readSeq[commB] = tfSeq;
    memberPhase[commB] = "idle";
    events.publish("commodore", { op: "taskforce-ledger", taskforceId: tfId, entry: tfEntries.at(-1)! });
    expect(admiral.store.getDelegation(delId)).toMatchObject({
      status: "completed",
      needsAttention: false,
    });
    expect(admiral.store.getDelegation(delId)?.summary).toContain("default 50");

    // 8. Second delegation in same room: retrying failure keeps active; terminal error surfaces failed even while judging/pending retain members.
    const delegated2 = await delegateTool.execute({
      operation: { title: "Follow-up audit", description: "Audit error codes in TF", emoji: "🔍" },
      delegations: [{ taskforceId: tfId, ...brief("Audit error code format.") }],
    }, { cwd: dir }) as {
      readonly structuredContent: { readonly delegations: readonly { readonly delegationId: string }[] };
    };
    const delId2 = delegated2.structuredContent.delegations[0]!.delegationId;
    const failedAt = Date.now();
    outcomes = { [commA]: { outcome: "failed", at: failedAt }, [commB]: { outcome: "failed", at: failedAt } };
    memberPhase[commA] = "retrying";
    memberPhase[commB] = "error";
    events.publish("commodore", { op: "taskforce-judging", taskforceId: tfId, judging, outcomes, at: failedAt });
    expect(admiral.store.getDelegation(delId2)?.status).not.toBe("failed");

    memberPhase[commA] = "error";
    memberPhaseReason = { [commA]: "agent_cli_unavailable", [commB]: "agent_cli_unavailable" };
    events.publish("commodore", { op: "run", commodoreId: commA, theaterIds: [], run: { phase: "error", session: 1, inFlight: false, turn: null, updatedAt: Date.now(), error: "agent_cli_unavailable" } });
    expect(admiral.store.getDelegation(delId2)).toMatchObject({
      status: "failed",
      needsAttention: true,
      attentionReason: "agent_cli_unavailable",
    });

    memberPhaseReason = {};
    events.publish("commodore", { op: "run", commodoreId: commA, theaterIds: [], run: { phase: "error", session: 1, inFlight: false, turn: null, updatedAt: Date.now(), error: "boom" } });
    expect(admiral.store.getDelegation(delId2)).toMatchObject({
      status: "failed",
      needsAttention: true,
      attentionReason: "taskforce_delivery_failed",
    });

    // 9. Tracing the first delegation must stay bounded before the second delegation's replies and asks.
    tfEntries.push({ seq: ++tfSeq, at: Date.now(), speaker: { kind: "commodore", commodoreId: commA, alias: "Alpha" }, text: "Second delegation reply only.", mentions: [] });
    memberAsks[commA]!.push({
      id: "ask-tf-2",
      taskforceId: tfId,
      commodoreId: commA,
      commodoreAlias: "Alpha",
      reason: "Second delegation question",
      objectiveId: null,
      questions: [{ id: "q2", text: "Error code prefix?", options: [{ id: "p1", label: "E_" }] }],
    });
    const traced1 = await traceTool.execute({ delegationId: delId }, { cwd: dir }) as {
      readonly structuredContent: {
        readonly delegations: readonly {
          readonly taskforce?: {
            readonly replies: readonly { readonly text: string }[];
            readonly openAsks: readonly { readonly id: string }[];
          };
        }[];
      };
    };
    const match1 = traced1.structuredContent.delegations[0]?.taskforce;
    expect(match1?.replies.some((r) => r.text.includes("Second delegation reply"))).toBe(false);
    expect(match1?.replies.some((r) => r.text.includes("default 50"))).toBe(true);
    expect(match1?.openAsks.some((a) => a.id === "ask-tf-2")).toBe(false);

    await admiral.dispose();
  });
  it("queues Admiral questions behind the current Commodore turn in the same session without 1:1 output", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const dir = makeTempDir();
    const events = createEventBus();
    const harness = createHttpHarness();
    const commodoreId = "33333333-3333-4333-8333-333333333333";
    const commodoreDir = path.join(dir, "commodore", commodoreId);
    fs.mkdirSync(commodoreDir, { recursive: true });
    const commodoreEvents: CommodoreEvent[] = [];
    const emit = (event: CommodoreEvent) => { commodoreEvents.push(event); };
    const commodoreStore = createCommodoreStore({ dirOf: (id) => (id === commodoreId ? commodoreDir : null), theatersOf: () => [], theaterIdsOf: () => [], emit });
    commodoreStore.setAlias(commodoreId, "Keeper");

    // 실제 감독자와 세션을 거치되 모델의 턴 종료 시점은 테스트가 정한다.
    const sessions: ConsoleResidentOptions[] = [];
    const turns: { prompt: string; finish: () => void }[] = [];
    const steer = vi.fn(() => false);
    const cancel = vi.fn();
    const supervisor = createCommodoreSupervisor({
      store: commodoreStore, cwd: () => commodoreDir, theaterIds: () => [], theater: () => null, emit,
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
      agent: { createSession: async (options) => {
        sessions.push(options);
        return {
          send: (input) => new Promise<void>((resolve) => {
            turns.push({ prompt: String(input), finish: () => {
              options.onEvent?.({ kind: "result", isError: false, source: "message" });
              resolve();
            } });
          }),
          steer, cancel, dispose: async () => undefined,
        };
      } },
    });
    const mailbox = createAdmiralMailbox({
      store: commodoreStore, assertWritable: () => undefined, acceptsMessage: (id) => supervisor.acceptsMessage(id),
      enqueue: (id, request) => supervisor.enqueueAdmiralQuery(id, request),
      cancel: (id, queryId) => supervisor.cancelAdmiralQuery(id, queryId),
    });

    const admiralPrompts: string[] = [];
    let admiralTools: readonly ConsoleMcpTool[] = [];
    let asked: { queryId?: string; status?: string } = {};
    let failNextAnswer = true;
    const admiral = createAdmiralFeature({
      consoleDataDir: dir, sendReceiptsFile: path.join(dir, CONSOLE_DATA_FILES.admiralSendReceipts), events, http: harness.http, security: harness.security,
      objectives: { listObjectives: () => [] },
      commodores: {
        listCommodores: () => [{ commodoreId, alias: "Keeper", label: "Keeper", description: "Owns task retention", phase: "turn", step: null, acceptsMessage: true, openAsks: [], theaters: [] }],
        dispatchToCommodore: () => { throw new Error("unexpected delegation"); },
        readCommodore: () => null,
        answerCommodoreAsk: () => { throw new Error("unexpected"); },
        askCommodore: (id, query) => mailbox.ask(id, query),
        connectQueryInbox: (inbox) => mailbox.connect(inbox),
      },
      agentHost: { createSession: async (options) => {
        admiralTools = options.tools?.custom?.[0]?.tools ?? [];
        return { send: async (input: AgentInput) => {
          const prompt = String(input);
          admiralPrompts.push(prompt);
          if (!prompt.includes("[Commodore answer") && prompt.includes("How often are tasks deleted?")) {
            const result = await admiralTools.find((tool) => tool.name === "admiral_ask_commodore")!.execute({ commodoreId, question: "How often are tasks deleted?" }, { cwd: dir });
            asked = (result as { structuredContent: typeof asked }).structuredContent;
          }
          const failed = failNextAnswer && prompt.includes("[Commodore answer");
          if (failed) failNextAnswer = false;
          else options.onEvent?.({ kind: "text", text: "Noted." });
          options.onEvent?.({ kind: "result", isError: failed, source: "message" });
        }, steer: () => false, cancel: () => undefined, dispose: async () => undefined } as never;
      } },
    });

    const tick = () => vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    const ask = async () => {
      admiral.runtime.sendMessage("How often are tasks deleted?", "en");
      await admiral.runtime.waitForIdle();
      await tick();
      expect(asked).toMatchObject({ status: "pending", queryId: expect.any(String) });
    };
    const readLedger = () => JSON.parse(fs.readFileSync(path.join(dir, "admiral", "commodore-questions.json"), "utf8")) as {
      questions: { status: string; answer?: string; notifiedAt?: number }[];
    };
    commodoreStore.transcriptAppend(commodoreId, { kind: "message", text: "person talks to Keeper" });
    await tick();
    expect(turns[0]?.prompt).toContain("person talks to Keeper");
    await ask();
    // 본체 턴이 답변 기한보다 길어도 질문은 큐에서 기다린다.
    await vi.advanceTimersByTimeAsync(QUESTION_TTL_MS + 1);
    expect(readLedger().questions[0]?.status).toBe("pending");
    expect(turns).toHaveLength(1);
    expect(steer).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    const session = sessions[0]!;
    session.onEvent?.({ kind: "text", text: "Hello there." });
    turns[0]!.finish();
    await tick();
    expect(sessions).toHaveLength(1);
    expect(turns[1]?.prompt).toContain(asked.queryId);
    expect(turns[1]?.prompt).toContain("How often are tasks deleted?");
    expect(turns[1]?.prompt).not.toContain("person talks to Keeper");

    // 질의 중에도 phase·step·turn은 일반 턴과 같이 방송되지만 사람의 1:1 기록·스트리밍·미읽음에는 보내지 않는다. 묻고 답한 말만 따로 남는다.
    expect(supervisor.status(commodoreId)).toMatchObject({ phase: "turn", turn: { turnId: `q_${asked.queryId}`, source: "wake" } });
    const page = () => commodoreStore.transcriptRead(commodoreId, { limit: 100, person: true });
    const chat = () => page().entries;
    const chatBefore = chat();
    expect(chatBefore.at(-1)).toMatchObject({ kind: "result", outcome: "ok" });
    expect(commodoreStore.transcriptLast(commodoreId)).toMatchObject({ text: "Hello there." });
    const spoken = (rows: readonly { readonly op: string; readonly entry?: { readonly kind: string } }[]) => rows.filter(({ op, entry }) => op === "live" || (op === "transcript" && !entry!.kind.startsWith("admiral-")));
    expect(JSON.stringify([chatBefore, spoken(commodoreEvents as never)])).not.toContain("How often are tasks deleted?");
    commodoreEvents.length = 0;
    session.onEvent?.({ kind: "thinking", text: "private reasoning" });
    session.onEvent?.({ kind: "text", text: "private draft" });
    session.onEvent?.({ kind: "tool-start", id: "read", name: "Read", input: { path: "private path" } });
    expect(supervisor.status(commodoreId)).toMatchObject({ phase: "turn", step: "read" });
    session.onEvent?.({ kind: "tool-end", id: "read", isError: false });
    const tool = session.tools!.custom!.flatMap((group) => group.tools).find((item) => item.name === "commodores")!;
    const reply = (text: string, replyTo = asked.queryId) => tool.execute({ action: "message", to: "admiral", replyTo, text }, { cwd: commodoreDir });
    const answer = "Kept 30 days, then pruned at startup (features/admiral/host/store.ts:812).";
    expect(await reply("wrong id", randomUUID())).toMatchObject({ isError: true });
    expect(await reply(answer)).toMatchObject({ isError: false });
    expect(await reply("again")).toMatchObject({ isError: true });
    turns[1]!.finish();
    await tick();
    expect(supervisor.status(commodoreId)).toMatchObject({ phase: "idle" });
    expect(supervisor.status(commodoreId)?.step).toBeUndefined();
    expect(supervisor.status(commodoreId)?.turn).toBeUndefined();
    await admiral.runtime.waitForIdle();
    // 전달 턴이 실패하면 전달 확정하지 않고 다시 전한다.
    expect(readLedger().questions[0]).toMatchObject({ status: "answered", answer, tools: [{ name: "Read", ok: true }, { name: "commodores", ok: true }] });
    expect(readLedger().questions[0]?.notifiedAt).toBeUndefined();
    await vi.advanceTimersByTimeAsync(30_000);
    await admiral.runtime.waitForIdle();
    expect(readLedger().questions[0]?.notifiedAt).toEqual(expect.any(Number));
    expect(admiralPrompts.filter((prompt) => prompt.includes("store.ts:812"))).toHaveLength(2);

    // 회신 없이 턴이 끝나면 즉시 실패, 끝나지 않으면 원장이 만료시킨다.
    await ask();
    turns[2]!.finish();
    await tick();
    await admiral.runtime.waitForIdle();
    expect(admiralPrompts.at(-1)).toContain("commodore_no_reply");
    await ask();
    await vi.advanceTimersByTimeAsync(QUESTION_TTL_MS + 1);
    await admiral.runtime.waitForIdle();
    expect(admiralPrompts.at(-1)).toContain('"status":"expired"');
    expect(await reply("late answer")).toMatchObject({ isError: true });
    // 취소된 턴이 돌아오지 않아도 다음 질문은 대기 상한에서 한 번만 닫힌다.
    await ask();
    const queued = asked.queryId!;
    await vi.advanceTimersByTimeAsync(QUESTION_QUEUE_TTL_MS);
    await admiral.runtime.waitForIdle();
    expect(admiralPrompts.at(-1)).toContain(queued);
    expect(admiralPrompts.at(-1)).toContain('"status":"expired"');
    turns[3]!.finish();
    await tick();
    expect(turns).toHaveLength(4);
    expect(admiralPrompts.filter((prompt) => prompt.includes(queued))).toHaveLength(1);
    expect(readLedger().questions.map((row) => row.status)).toEqual(["answered", "failed", "expired", "expired"]);
    expect(chat()).toEqual(chatBefore);
    expect(spoken(commodoreEvents as never)).toEqual([]);
    expect(JSON.stringify(commodoreEvents)).not.toContain("private");
    expect(page().admiral).toMatchObject([
      { kind: "request", question: true, text: "How often are tasks deleted?" },
      { kind: "end", outcome: "ok", counts: { read: 1 }, reports: [{ text: answer }] },
      { kind: "request", question: true }, { kind: "end", outcome: "error", reports: [] },
      // 만료된 질문의 턴이 끝나기 전에 다음 질문이 줄을 섰다.
      { kind: "request", question: true }, { kind: "request", question: true },
      { kind: "end", outcome: "error", reports: [] }, { kind: "end", outcome: "error", reports: [] },
    ]);
    expect(admiral.store.listTasks()).toEqual([]);
    expect(admiral.store.listDelegations()).toEqual([]);
    // 갑판의 말은 쓰기 도구를 막은 턴에서 하고, 사람의 1:1 말이 오면 다음 말은 그 뒤로 물러난다.
    const deck = { start: vi.fn(() => Date.now() + 90_000), reply: vi.fn(), failed: vi.fn() };
    const [first, second] = [randomUUID(), randomUUID()];
    mailbox.ask(commodoreId, { queryId: first, question: "On deck", deck: true }, deck);
    mailbox.ask(commodoreId, { queryId: second, question: "On deck again", deck: true }, deck);
    await tick();
    const refused = await tool.execute({ action: "create", alias: "New", theaterIds: [] }, { cwd: commodoreDir });
    expect(refused).toMatchObject({ isError: true, structuredContent: { error: "read_only_turn" } });
    expect(await tool.execute({ action: "message", to: "admiral", replyTo: first, text: "Ready." }, { cwd: commodoreDir })).toMatchObject({ isError: false });
    expect(deck.reply).toHaveBeenCalledWith(expect.objectContaining({ queryId: first, text: "Ready." }));
    commodoreStore.transcriptAppend(commodoreId, { kind: "message", text: "person interrupts" });
    turns.at(-1)!.finish();
    await tick();
    expect(turns.at(-1)!.prompt).toContain("person interrupts");
    turns.at(-1)!.finish();
    await tick();
    expect(turns.at(-1)!.prompt).toContain("On deck again");
    turns.at(-1)!.finish();
    await tick();
    // 작전 입안 중의 말은 사령관 대화에 남기지 않는다.
    expect(JSON.stringify(page().admiral)).not.toMatch(/On deck|Ready/);
    await admiral.dispose();
    mailbox.dispose();
    await supervisor.dispose();
  });

  it("preserves all 600 completed and archived tasks across store reload while still pruning old delegations", () => {
    const dir = makeTempDir();
    let clock = 1_700_000_000_000;
    const store = createAdmiralStore({ consoleDataDir: dir, now: () => clock });
    const createdTaskIds: string[] = [];
    const archivedTaskIds = new Set<string>();

    for (let i = 0; i < 600; i += 1) {
      if (i === 400) {
        clock += ADMIRAL_TASK_RECENT_MS + 60_000;
      } else {
        clock += 10;
      }
      const delegation = store.createDelegation({
        task: {
          title: `Task ${i + 1}`,
          description: `Permanent record check ${i + 1}`,
          emoji: "📌",
        },
        commodoreId: "alpha",
        commodoreAlias: "Alpha",
        request: `Execute task ${i + 1}`,
        status: "working",
      });
      createdTaskIds.push(delegation.taskId);
      store.updateDelegation(delegation.id, { status: "completed", summary: `Completed ${i + 1}` });
      if (i % 2 === 0) {
        store.archiveTask(delegation.taskId, true);
        archivedTaskIds.add(delegation.taskId);
      }
    }

    expect(store.listTasks()).toHaveLength(600);
    expect(store.listDelegations().length).toBeLessThanOrEqual(MAX_ADMIRAL_DELEGATIONS);

    const reloaded = createAdmiralStore({ consoleDataDir: dir, now: () => clock });
    const reloadedTasks = reloaded.listTasks();
    expect(reloadedTasks).toHaveLength(600);
    expect(new Set(reloadedTasks.map((task) => task.id))).toEqual(new Set(createdTaskIds));
    expect(reloadedTasks.filter((task) => task.archivedAt !== undefined)).toHaveLength(archivedTaskIds.size);
    expect(reloadedTasks.every((task) => task.status === "completed")).toBe(true);
    expect(reloaded.listDelegations().length).toBeLessThanOrEqual(MAX_ADMIRAL_DELEGATIONS);
  });
});
