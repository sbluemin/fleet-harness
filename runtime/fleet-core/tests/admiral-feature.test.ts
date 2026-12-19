import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ADMIRAL_API_PATHS,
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
  it("fails closed when experiments.admiral is false and enforces single-channel on commodore/message when enabled", async () => {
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

    // 2. Enable Admiral: state route succeeds and direct commodore/message is blocked with 409 admiral_single_channel.
    experiments = { ...experiments, admiral: true };
    for (const fn of expListeners) fn(experiments);

    harness.setBody({});
    await stateRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: ADMIRAL_API_PATHS.state });
    expect(harness.writes.at(-1)?.status).toBe(200);
    expect((harness.writes.at(-1)?.body as AdmiralStateView).singleChannel).toBe(true);
    expect((harness.writes.at(-1)?.body as AdmiralStateView).star.state).toBe("idle");

    harness.setBody({ commodoreId, text: "blocked direct message" });
    await commodoreMessageRoute.handler({ req: harness.req("POST"), res: harness.res(), pathname: "/api/v1/commodore/message" });
    expect(harness.writes.at(-1)).toEqual({ status: 409, body: { error: "admiral_single_channel" } });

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
});
