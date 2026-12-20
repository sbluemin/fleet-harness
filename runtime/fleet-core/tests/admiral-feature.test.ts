import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ADMIRAL_API_PATHS,
  ADMIRAL_BROWSER_SCOPE_ID,
  ADMIRAL_CHANNEL,
  type AdmiralEvent,
  type AdmiralStateView,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { COMMODORE_CHANNEL } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { DEFAULT_EXPERIMENT_SETTINGS, type ConsoleExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";
import { createAdmiralFeature, type AdmiralCommodorePort, type AdmiralObjectivesPort } from "../features/admiral/host/index.js";
import { createCommodoreRoutes } from "../features/commodore/host/routes.js";
import { createCommodoreStore } from "../features/commodore/host/store.js";
import type { ConsoleResidentAgentHost } from "../features/execution/host/agent/console-resident.js";
import type { ConsoleMcpTool } from "../features/execution/shared/tools.js";

const tempDirs: string[] = [];
afterEach(() => {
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

describe("experimental Admiral feature contract", () => {
  it("fails closed when experiments.admiral is false and allows direct commodore/message alongside Admiral when enabled", async () => {
    const dir = makeTempDir();
    const events = createEventBus();
    const harness = createHttpHarness();
    let experiments: ConsoleExperimentSettings = { ...DEFAULT_EXPERIMENT_SETTINGS, admiral: false };
    const expListeners = new Set<(settings: ConsoleExperimentSettings) => void>();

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
        host: {
          experiments: {
            read: () => experiments,
            subscribe: (fn) => { expListeners.add(fn); return () => expListeners.delete(fn); },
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
      events,
      experiments: {
        read: () => experiments,
        subscribe: (fn) => { expListeners.add(fn); return () => expListeners.delete(fn); },
      },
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

    // 1. Default off: Admiral routes return 403, direct commodore/message succeeds.
    harness.setBody({});
    await stateRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.state });
    expect(harness.writes.at(-1)).toEqual({ status: 403, body: { error: "admiral_disabled" } });

    harness.setBody({ commodoreId, text: "direct when admiral off" });
    await commodoreMessageRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: "/api/v1/commodore/message" });
    expect(harness.writes.at(-1)?.status).toBe(200);

    // 2. Enable Admiral: state route succeeds and direct commodore/message remains open alongside Admiral.
    experiments = { ...experiments, admiral: true };
    for (const fn of expListeners) fn(experiments);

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

    // 3. Unrelated Commodore protection stays intact: disabling Commodore still rejects direct commodore/message.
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
    const experiments: ConsoleExperimentSettings = { ...DEFAULT_EXPERIMENT_SETTINGS, admiral: true };
    const commodoreId = "22222222-2222-4222-8222-222222222222";
    const dispatchedMessages: { readonly commodoreId: string; readonly text: string; readonly seq: number }[] = [];
    let commodoreSeq = 10;
    let commodoreReplies: { readonly seq: number; readonly at: number; readonly kind: "text"; readonly text: string }[] = [];
    let openAsks: {
      readonly id: string;
      readonly reason: string;
      readonly questions: readonly { readonly id: string; readonly text: string; readonly options: readonly { readonly id: string; readonly label: string }[] }[];
    }[] = [];

    const commodoresPort: AdmiralCommodorePort = {
      listCommodores: () => [{
        commodoreId,
        alias: "Alpha",
        label: "Alpha",
        description: "Core backend specialist",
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
        capturedTools = options.tools?.custom?.[0]?.tools ?? [];
        return {
          send: async () => {
            const listTool = capturedTools.find((t) => t.name === "admiral_list_commodores")!;
            const delegateTool = capturedTools.find((t) => t.name === "admiral_delegate")!;
            const checkTool = capturedTools.find((t) => t.name === "admiral_check_delegation")!;
            const updateTool = capturedTools.find((t) => t.name === "admiral_update_delegation")!;

            const toolCtx = { cwd: dir };
            type ToolRes = { readonly isError?: boolean; readonly structuredContent?: unknown };
            options.onEvent?.({ kind: "tool-start", id: "c1", name: "admiral_list_commodores", input: {} });
            const listed = await listTool.execute({}, toolCtx) as ToolRes;
            options.onEvent?.({ kind: "tool-end", id: "c1", name: "admiral_list_commodores", isError: Boolean(listed.isError) });

            options.onEvent?.({ kind: "tool-start", id: "c2", name: "admiral_delegate", input: { commodoreId } });
            const delegated = await delegateTool.execute({ commodoreId, request: "Check backend status", summary: "Backend status check" }, toolCtx) as ToolRes;
            options.onEvent?.({ kind: "tool-end", id: "c2", name: "admiral_delegate", isError: Boolean(delegated.isError) });
            const delegationId = (delegated.structuredContent as { delegationId: string }).delegationId;

            // Simulate real Commodore reply arriving after dispatch.
            commodoreReplies = [{ seq: commodoreSeq + 1, at: Date.now(), kind: "text", text: "All backend checks green." }];
            const checked = await checkTool.execute({ delegationId }, toolCtx) as ToolRes;
            expect(checked.isError).toBe(false);

            await updateTool.execute({
              delegationId,
              status: "completed",
              summary: "Alpha confirmed all backend checks green.",
              evidence: [{ kind: "commodore_reply", label: "Alpha reply", commodoreId }],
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
      events,
      experiments: { read: () => experiments },
      http: harness.http,
      security: harness.security,
      commodores: commodoresPort,
      objectives: objectivesPort,
      agentHost: fakeAgentHost,
    });

    const msgRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.message)!;
    const coordRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.coordinates)!;
    const ackRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.acknowledge)!;

    harness.setBody({ model: "antigravity--gemini-4-helium", effort: "medium" });
    await coordRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.coordinates });
    expect(harness.writes.at(-1)?.status).toBe(200);

    harness.setBody({ text: "Please ask Alpha to check backend status", language: "en" });
    await msgRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.message });
    await admiral.runtime.waitForIdle();

    expect(dispatchedMessages).toHaveLength(1);
    expect(dispatchedMessages[0]?.commodoreId).toBe(commodoreId);

    const stateAfterTurn = admiral.runtime.stateView();
    expect(stateAfterTurn.star.state).toBe("complete");
    expect(stateAfterTurn.delegations).toHaveLength(1);
    expect(stateAfterTurn.delegations[0]?.status).toBe("completed");
    expect(stateAfterTurn.delegations[0]?.summary).toContain("Alpha confirmed");
    expect(stateAfterTurn.activity.length).toBeGreaterThanOrEqual(3);

    // Acknowledge settles star from complete -> idle.
    harness.setBody({});
    await ackRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.acknowledge });
    expect((harness.writes.at(-1)?.body as AdmiralStateView).star.state).toBe("idle");

    // Live commodore ask moves star to attention.
    const activeDelegation = admiral.store.createDelegation({
      commodoreId,
      commodoreAlias: "Alpha",
      request: "Second task",
      status: "working",
      commodoreMessageSeq: commodoreSeq + 5,
    });
    expect(admiral.runtime.stateView().star.state).toBe("working");
    events.publish(COMMODORE_CHANNEL, {
      op: "state",
      commodoreId,
      theaterIds: [],
      state: { asks: [{ id: "ask-1", reason: "Need deploy approval", settled: null, questions: [] }] },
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
      events: createEventBus(),
      experiments: { read: () => experiments },
      http: harness.http,
      security: harness.security,
      commodores: commodoresPort,
      objectives: objectivesPort,
      agentHost: fakeAgentHost,
    });
    const restoredState = restarted.runtime.stateView();
    expect(restoredState.coordinates).toEqual({ model: "antigravity--gemini-4-helium", effort: "medium" });
    expect(restoredState.delegations).toHaveLength(2);
    expect(restoredState.activity.length).toBeGreaterThanOrEqual(3);
    expect(restarted.store.transcriptRead().entries.some((entry) => entry.kind === "text" && entry.text.includes("Alpha confirmed"))).toBe(true);
    await restarted.dispose();
  });

  it("wires star voice prompt with OpenUI guide, rotates session on language change, attaches browser scope, reports context usage, and runs scheduled routines", async () => {
    const dir = makeTempDir();
    const events = createEventBus();
    const harness = createHttpHarness();
    const experiments: ConsoleExperimentSettings = { ...DEFAULT_EXPERIMENT_SETTINGS, admiral: true };

    const capturedSessions: {
      readonly systemPrompt: string;
      readonly browserScopeId?: string;
    }[] = [];
    const sentPrompts: string[] = [];
    let capturedTools: readonly ConsoleMcpTool[] = [];

    const fakeAgentHost: ConsoleResidentAgentHost = {
      createSession: async (options) => {
        capturedSessions.push({
          systemPrompt: options.systemPrompt,
          ...(options.tools?.browser?.scopeId ? { browserScopeId: options.tools.browser.scopeId } : {}),
        });
        capturedTools = options.tools?.custom?.[0]?.tools ?? [];
        return {
          send: async (input) => {
            sentPrompts.push(typeof input === "string" ? input : JSON.stringify(input));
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

    const admiral = createAdmiralFeature({
      consoleDataDir: dir,
      events,
      experiments: { read: () => experiments },
      http: harness.http,
      security: harness.security,
      commodores: {
        listCommodores: () => [],
        dispatchToCommodore: () => { throw new Error("unexpected"); },
        readCommodore: () => null,
        answerCommodoreAsk: () => { throw new Error("unexpected"); },
      },
      objectives: { listObjectives: () => [] },
      agentHost: fakeAgentHost,
    });

    const msgRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.message)!;
    const toggleRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.routineToggle)!;
    const removeRoute = admiral.routes.find((r) => r.path === ADMIRAL_API_PATHS.routineRemove)!;

    // 1. Korean turn: verifies star voice, OpenUI guide, browser scopeId, thinking/toolUseId transcript, and run.context.
    harness.setBody({ text: "안녕 제독", language: "ko" });
    await msgRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.message });
    await admiral.runtime.waitForIdle();
    // Allow async contextUsage() microtask to settle.
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(capturedSessions).toHaveLength(1);
    expect(capturedSessions[0]?.systemPrompt).toContain("# Character & Voice");
    expect(capturedSessions[0]?.systemPrompt).toContain("제독");
    expect(capturedSessions[0]?.systemPrompt).toContain("openui-lang");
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

    // Scheduled `once` routine fires automatically and wakes Admiral.
    const promptsBefore = sentPrompts.length;
    await upsertTool.execute({
      name: "Quick check",
      task: "Verify deployment health",
      schedule: { kind: "once", at: Date.now() + 25 },
    }, toolCtx);
    await new Promise((resolve) => setTimeout(resolve, 60));
    await admiral.runtime.waitForIdle();
    expect(sentPrompts.length).toBeGreaterThan(promptsBefore);
    expect(sentPrompts.at(-1)).toContain("Quick check");
    expect(sentPrompts.at(-1)).toContain("Verify deployment health");
    // One-shot routine is cleared after running.
    expect(admiral.runtime.stateView().routines).toHaveLength(0);

    await admiral.dispose();
  });
});
