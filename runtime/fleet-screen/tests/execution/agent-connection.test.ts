import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  bindActiveServerForTest,
  bindTestStorage,
  createFakeServerConnection,
  type BoundTestStorage,
} from "../../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../../core/client/src/runtime/server-store.js";
import { applyRuntime, clearSessionActivity, startAgentConnection } from "../../features/execution/client/agent/connection.js";
import { applySessionUpdate, getAgentState, hydrateSessions, setAgentState } from "../../features/execution/client/agent/store.js";
import {
  applyObjectiveRemoved,
  getState as getConsoleState,
  hydrateObjectiveRecords,
  ownObjectiveRuntime,
  pruneRemovedCommodoreTheater,
  setActiveObjective,
  setObjectiveRuntime,
} from "../../core/client/src/integration/store.js";
import type { ClientObjectiveRuntimeCapability, ObjectiveRuntimeState } from "../../features/execution/shared/client-contract.js";

let testStorage: BoundTestStorage | null = null;
const cleanups: Array<() => void> = [];

beforeEach(() => {
  testStorage = bindTestStorage();
  setAgentState({ connection: "connecting", connectionError: null, agentClis: [], sessions: {} });
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  testStorage?.unbind();
  testStorage = null;
});

function createRuntimeSpy(): {
  readonly runtime: ClientObjectiveRuntimeCapability;
  readonly hydrations: Array<{ readonly state: string; readonly error?: string }>;
  readonly states: Map<string, ObjectiveRuntimeState>;
} {
  const hydrations: Array<{ readonly state: string; readonly error?: string }> = [];
  const states = new Map<string, ObjectiveRuntimeState>();
  const runtime: ClientObjectiveRuntimeCapability = {
    set(id, state) { states.set(id, state); },
    clear(id) { states.delete(id); },
    setHydration(state, error) { hydrations.push(error !== undefined ? { state, error } : { state }); },
  };
  return { runtime, hydrations, states };
}

describe("startAgentConnection stream lifecycle", () => {
  it("drives connecting/live and hydration over serverEvents, resyncs on reconnect, and drops ConnectionSwitchedError silently", async () => {
    let stateCalls = 0;
    let sessionCalls = 0;
    let holdSecondResync: ((res: Response) => void) | null = null;

    const connA = createFakeServerConnection({
      id: "srv-a",
      kind: "home",
      status: "open",
      onRequest: (path) => {
        if (path === "/api/v1/agent/state") {
          stateCalls += 1;
          if (stateCalls === 3) {
            return new Promise<Response>((resolve) => { holdSecondResync = resolve; });
          }
          return new Response(JSON.stringify({ agentClis: [] }), { status: 200 });
        }
        if (path === "/api/v1/agent/sessions") {
          sessionCalls += 1;
          return new Response(JSON.stringify({ sessions: [] }), { status: 200 });
        }
        return new Response(null, { status: 404 });
      },
    });
    const storeA = createServerStore({ connection: connA, screenStorage: testStorage!.storage });
    const unbindA = bindActiveServerForTest(storeA);
    cleanups.push(() => { unbindA(); storeA.dispose(); });

    const { runtime, hydrations, states } = createRuntimeSpy();
    const notifications = { emit: vi.fn(), dismiss: vi.fn() };
    const dispose = startAgentConnection({
      objectiveRecords: { getObjectiveRecords: () => [], subscribe: () => () => {} } as never,
      notifications,
      runtime,
      refreshObjectiveRecords: vi.fn(),
    });
    cleanups.push(dispose);

    // 1) Initial open opens one SSE stream and resyncs snapshots -> live + ready.
    expect(connA.openStreams.size).toBe(1);
    const stream = connA.openStreams.get("/api/v1/agent/events");
    expect(stream).toBeDefined();
    await vi.waitFor(() => {
      expect(getAgentState().connection).toBe("live");
    });
    expect(getAgentState().connectionError).toBeNull();
    expect(hydrations.at(-1)).toEqual({ state: "ready" });
    expect(stateCalls).toBe(1);
    expect(sessionCalls).toBe(1);

    // 2) Named SSE events update sessions/runtime and drop idle_prompt attention.
    const liveSession = {
      sessionId: "op-1",
      cwdLabel: "repo",
      status: "live",
      turnState: "running",
      createdAt: 100,
    };
    connA.emitEvent("/api/v1/agent/events", "session:updated", JSON.stringify({ session: liveSession }));
    expect(states.get("op-1")).toMatchObject({ lifecycle: "live", activity: "running" });

    connA.emitEvent("/api/v1/agent/events", "session:attention", JSON.stringify({ session: liveSession, reason: "idle_prompt" }));
    expect(states.get("op-1")).toMatchObject({ lifecycle: "live", activity: "running" });

    connA.emitEvent("/api/v1/agent/events", "session:attention", JSON.stringify({ session: liveSession, reason: "permission_prompt" }));
    expect(states.get("op-1")).toMatchObject({ lifecycle: "live", activity: "awaiting" });

    // 3) Stream drop -> connecting + degraded; stream reconnect -> resyncs snapshots over the SAME stream -> live + ready.
    stream!.state.set("connecting");
    expect(getAgentState().connection).toBe("connecting");
    expect(hydrations.at(-1)).toEqual({ state: "degraded" });

    stream!.state.set("open");
    await vi.waitFor(() => expect(stateCalls).toBe(2));
    await vi.waitFor(() => expect(getAgentState().connection).toBe("live"));
    expect(connA.openStreams.size).toBe(1);
    expect(hydrations.at(-1)).toEqual({ state: "ready" });

    // 4) Switching active server while resync is in flight discards ConnectionSwitchedError without leaking connectionError.
    stream!.state.set("connecting");
    stream!.state.set("open");
    await vi.waitFor(() => expect(holdSecondResync).not.toBeNull());
    const hydrationsBeforeSwitch = hydrations.length;

    const connB = createFakeServerConnection({
      id: "srv-b",
      kind: "remote",
      status: "open",
      onRequest: (path) => {
        if (path === "/api/v1/agent/state") return new Response(JSON.stringify({ agentClis: [] }), { status: 200 });
        if (path === "/api/v1/agent/sessions") return new Response(JSON.stringify({ sessions: [] }), { status: 200 });
        return new Response(null, { status: 404 });
      },
    });
    const storeB = createServerStore({ connection: connB, screenStorage: testStorage!.storage });
    const unbindB = bindActiveServerForTest(storeB);
    cleanups.push(() => { unbindB(); storeB.dispose(); });

    holdSecondResync!(new Response(JSON.stringify({ agentClis: [] }), { status: 200 }));
    await Promise.resolve();
    await Promise.resolve();
    expect(getAgentState().connectionError).toBeNull();
    expect(hydrations.slice(hydrationsBeforeSwitch).every((entry) => entry.error === undefined)).toBe(true);
    expect(connA.openStreams.size).toBe(0);

    dispose();
  });

  it("reopens /api/v1/agent/events across A -> B -> A within the 2-stream budget and stays silent on closed servers until open", async () => {
    const makeAgentServer = (id: string, kind: "home" | "remote", status: "open" | "closed", sessionId: string) => {
      let stateCalls = 0;
      let sessionCalls = 0;
      const conn = createFakeServerConnection({
        id,
        kind,
        status,
        onRequest: (path) => {
          if (path === "/api/v1/agent/state") {
            stateCalls += 1;
            return new Response(JSON.stringify({ agentClis: [] }), { status: 200 });
          }
          if (path === "/api/v1/agent/sessions") {
            sessionCalls += 1;
            return new Response(JSON.stringify({
              sessions: [{
                sessionId,
                cwdLabel: id,
                status: "live",
                turnState: "idle",
                createdAt: 100,
              }],
            }), { status: 200 });
          }
          return new Response(null, { status: 404 });
        },
      });
      const store = createServerStore({ connection: conn, screenStorage: testStorage!.storage });
      cleanups.push(() => store.dispose());
      return {
        conn,
        store,
        get stateCalls() { return stateCalls; },
        get sessionCalls() { return sessionCalls; },
      };
    };

    const serverA = makeAgentServer("srv-a", "home", "open", "op-alpha");
    const serverB = makeAgentServer("srv-b", "remote", "open", "op-beta");
    const serverClosed = makeAgentServer("srv-closed", "remote", "closed", "op-closed");

    // Simulate background /api/v1/objectives/events already occupying slot 1 of the 2-stream budget on A & B.
    const objStreamA = serverA.store.events("/api/v1/objectives/events");
    const objStreamB = serverB.store.events("/api/v1/objectives/events");
    cleanups.push(() => { objStreamA.close(); objStreamB.close(); });

    let unbind = bindActiveServerForTest(serverA.store);
    cleanups.push(() => unbind());

    const { runtime, states } = createRuntimeSpy();
    const notifications = { emit: vi.fn(), dismiss: vi.fn() };
    const dispose = startAgentConnection({
      objectiveRecords: { getObjectiveRecords: () => [] } as never,
      notifications,
      runtime,
      refreshObjectiveRecords: vi.fn(),
    });
    cleanups.push(dispose);

    // 1. On Server A: 2 streams open (objectives/events + agent/events), snapshots synced.
    expect(serverA.conn.openStreams.has("/api/v1/agent/events")).toBe(true);
    expect(serverA.conn.openStreams.size).toBe(2);
    expect(serverB.conn.openStreams.has("/api/v1/agent/events")).toBe(false);
    expect(serverB.conn.openStreams.size).toBe(1);
    await vi.waitFor(() => expect(getAgentState().connection).toBe("live"));
    expect(getAgentState().sessions["op-alpha"]).toBeDefined();

    // 2. Switch A -> B via bindTransitionalServer (subscribeTransitionalServer "switch"):
    //    A closes agent/events (1 stream left), B opens agent/events (2 streams total) and resyncs.
    unbind();
    unbind = bindActiveServerForTest(serverB.store);

    expect(serverA.conn.openStreams.has("/api/v1/agent/events")).toBe(false);
    expect(serverA.conn.openStreams.size).toBe(1);
    expect(serverB.conn.openStreams.has("/api/v1/agent/events")).toBe(true);
    expect(serverB.conn.openStreams.size).toBe(2);
    await vi.waitFor(() => expect(serverB.sessionCalls).toBe(1));
    await vi.waitFor(() => expect(getAgentState().connection).toBe("live"));

    serverB.conn.emitEvent("/api/v1/agent/events", "session:attention", JSON.stringify({
      session: { sessionId: "op-beta", cwdLabel: "srv-b", status: "live", turnState: "running", createdAt: 200 },
      reason: "permission_prompt",
    }));
    expect(states.get("op-beta")).toMatchObject({ lifecycle: "live", activity: "awaiting" });

    // 3. Switch B -> A: B closes agent/events (1 stream left), A REOPENS agent/events (2 streams total) and receives live events again!
    unbind();
    unbind = bindActiveServerForTest(serverA.store);

    expect(serverB.conn.openStreams.has("/api/v1/agent/events")).toBe(false);
    expect(serverB.conn.openStreams.size).toBe(1);
    expect(serverA.conn.openStreams.has("/api/v1/agent/events")).toBe(true);
    expect(serverA.conn.openStreams.size).toBe(2);
    await vi.waitFor(() => expect(serverA.sessionCalls).toBe(2));
    await vi.waitFor(() => expect(getAgentState().connection).toBe("live"));

    serverA.conn.emitEvent("/api/v1/agent/events", "session:attention", JSON.stringify({
      session: { sessionId: "op-alpha", cwdLabel: "srv-a", status: "live", turnState: "running", createdAt: 300 },
      reason: "permission_prompt",
    }));
    expect(states.get("op-alpha")).toMatchObject({ lifecycle: "live", activity: "awaiting" });

    // 4. Switch A -> Closed Server C: 0 SSE opens and 0 HTTP calls while closed; opens automatically on "reopened" when status becomes open.
    unbind();
    unbind = bindActiveServerForTest(serverClosed.store);

    expect(serverA.conn.openStreams.has("/api/v1/agent/events")).toBe(false);
    expect(serverClosed.conn.openStreams.size).toBe(0);
    expect(serverClosed.stateCalls).toBe(0);
    expect(serverClosed.sessionCalls).toBe(0);

    serverClosed.conn.status.set("open");
    expect(serverClosed.conn.openStreams.has("/api/v1/agent/events")).toBe(true);
    await vi.waitFor(() => expect(serverClosed.sessionCalls).toBe(1));
    await vi.waitFor(() => expect(getAgentState().connection).toBe("live"));

    dispose();
  });

  it("prunes objectiveRecordRuntime, nestedBodySelection, agent turnState, and lastActivityBucket when objectives or sessions disappear", () => {
    const conn = createFakeServerConnection({ id: "srv-m5", kind: "home", status: "open" });
    const store = createServerStore({ connection: conn, screenStorage: testStorage!.storage });
    cleanups.push(() => store.dispose());
    const unbind = bindActiveServerForTest(store);
    cleanups.push(unbind);

    hydrateObjectiveRecords([
      {
        id: "root-1",
        type: "agent",
        commodoreId: "cmd-1",
        theaterId: "th-1",
        title: "Root 1",
        ts: { createdAt: 1, updatedAt: 1 },
        sessions: [{ id: "child-1", type: "agent", ts: { createdAt: 1, updatedAt: 1 } }],
      },
      {
        id: "root-2",
        type: "agent",
        commodoreId: "cmd-2",
        theaterId: "th-2",
        title: "Root 2",
        ts: { createdAt: 2, updatedAt: 2 },
      },
      {
        id: "root-3",
        type: "agent",
        commodoreId: "cmd-3",
        theaterId: "th-3",
        title: "Root 3",
        ts: { createdAt: 3, updatedAt: 3 },
      },
    ]);
    setObjectiveRuntime("root-1", { lifecycle: "live", activity: "running" });
    setObjectiveRuntime("child-1", { lifecycle: "live", activity: "running" });
    setObjectiveRuntime("root-2", { lifecycle: "live", activity: "idle" });
    setObjectiveRuntime("root-3", { lifecycle: "live", activity: "idle" });
    setActiveObjective("child-1");
    expect(getConsoleState().nestedBodySelection["root-1"]).toBe("child-1");

    // 1. Removing root-1 prunes root-1 and child-1 from raw & derived runtime + nestedBodySelection.
    applyObjectiveRemoved("root-1");
    expect(ownObjectiveRuntime()["root-1"]).toBeUndefined();
    expect(ownObjectiveRuntime()["child-1"]).toBeUndefined();
    expect(getConsoleState().objectiveRecordRuntime["root-1"]).toBeUndefined();
    expect(getConsoleState().objectiveRecordRuntime["child-1"]).toBeUndefined();
    expect(getConsoleState().nestedBodySelection["root-1"]).toBeUndefined();

    // 2. Pruning a removed commodore theater clears its objectives from runtime.
    pruneRemovedCommodoreTheater("cmd-2", "th-2");
    expect(ownObjectiveRuntime()["root-2"]).toBeUndefined();
    expect(getConsoleState().objectiveRecordRuntime["root-2"]).toBeUndefined();

    // 3. Re-hydration prunes disappeared objectives while keeping surviving ones.
    hydrateObjectiveRecords([]);
    expect(ownObjectiveRuntime()["root-3"]).toBeUndefined();
    expect(getConsoleState().objectiveRecordRuntime["root-3"]).toBeUndefined();

    // 4. hydrateSessions prunes stale turnState keys and clearSessionActivity clears lastActivityBucket.
    applySessionUpdate({ sessionId: "stale-sess", cwdLabel: "x", status: "live", turnState: "running", createdAt: 1, resumeAvailable: false }, store);
    expect(getAgentState(store).turnState["stale-sess"]).toBe("running");
    hydrateSessions([{ sessionId: "live-sess", cwdLabel: "y", status: "live", turnState: "ended", createdAt: 2, resumeAvailable: false }], store);
    expect(getAgentState(store).turnState["stale-sess"]).toBeUndefined();
    expect(getAgentState(store).turnState["live-sess"]).toBe("ended");

    const { runtime } = createRuntimeSpy();
    const notifications = { emit: vi.fn(), dismiss: vi.fn() };
    applyRuntime({ objectiveRecords: { getObjectiveRecords: () => [] } as never, notifications, runtime, refreshObjectiveRecords: vi.fn() }, "ephemeral-1", { lifecycle: "live", activity: "running" }, store);
    expect(store.getRetained<Map<string, unknown>>("execution:agent-connection")?.has("ephemeral-1")).toBe(true);
    clearSessionActivity("ephemeral-1", store);
    expect(store.getRetained<Map<string, unknown>>("execution:agent-connection")?.has("ephemeral-1")).toBe(false);
  });
});
