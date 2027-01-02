import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  bindTestStorage,
  createFakeServerConnection,
  type BoundTestStorage,
} from "../../core/client/src/runtime/fake-slots.js";
import { bindFleetForTest } from "../../core/client/src/runtime/fleet.js";
import { createServerStore } from "../../core/client/src/runtime/server-store.js";
import { applyRuntime, clearSessionActivity, startAgentConnection } from "../../features/execution/client/agent/connection.js";
import { applySessionUpdate, getAgentState, hydrateSessions } from "../../features/execution/client/agent/store.js";
import {
  applyServerObjectiveRemoved,
  getServerConsoleState,
  hydrateServerObjectiveRecords,
  ownObjectiveRuntime,
  setActiveObjective,
  setObjectiveRuntime,
} from "../../core/client/src/integration/store.js";

let testStorage: BoundTestStorage | null = null;
const cleanups: Array<() => void> = [];

beforeEach(() => {
  testStorage = bindTestStorage();
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  testStorage?.unbind();
  testStorage = null;
});

function agentServer(id: string, options: { readonly kind?: "home" | "remote"; readonly status?: "open" | "closed"; readonly sessionId?: string } = {}) {
  const calls = { state: 0, sessions: 0 };
  const conn = createFakeServerConnection({
    id,
    kind: options.kind ?? "home",
    ...(options.kind === "remote" ? { accessPath: "ssh" as const } : {}),
    status: options.status ?? "open",
    onRequest: (path) => {
      if (path === "/api/v1/agent/state") {
        calls.state += 1;
        return new Response(JSON.stringify({ agentClis: [] }), { status: 200 });
      }
      if (path === "/api/v1/agent/sessions") {
        calls.sessions += 1;
        const sessions = options.sessionId ? [{ sessionId: options.sessionId, cwdLabel: id, status: "live", turnState: "idle", createdAt: 100 }] : [];
        return new Response(JSON.stringify({ sessions }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    },
  });
  const store = createServerStore({ connection: conn, screenStorage: testStorage!.storage });
  cleanups.push(() => store.dispose());
  return { conn, store, calls, hydration: () => getServerConsoleState(store).objectiveRecordRuntimeHydration };
}

const attention = (sessionId: string, reason: string) => JSON.stringify({
  session: { sessionId, cwdLabel: "repo", status: "live", turnState: "running", createdAt: 200 },
  reason,
});

describe("startAgentConnection stream lifecycle", () => {
  it("drives connecting/live and hydration over serverEvents and resyncs on reconnect", async () => {
    const { conn, store, calls, hydration } = agentServer("srv-a");
    cleanups.push(bindFleetForTest(store));
    const dispose = startAgentConnection();
    cleanups.push(dispose);

    // 1) Initial open opens one event stream handle and resyncs snapshots -> live + ready.
    expect(conn.openStreams.size).toBe(1);
    const [stream] = [...conn.openStreams];
    await vi.waitFor(() => expect(getAgentState(store).connection).toBe("live"));
    expect(getAgentState(store).connectionError).toBeNull();
    expect(hydration()).toBe("ready");
    expect(calls).toEqual({ state: 1, sessions: 1 });

    // 2) Named console events update sessions/runtime and drop idle_prompt attention.
    conn.emitEvent("session:updated", JSON.stringify({ session: { sessionId: "op-1", cwdLabel: "repo", status: "live", turnState: "running", createdAt: 100 } }));
    expect(ownObjectiveRuntime(store)["op-1"]).toMatchObject({ lifecycle: "live", activity: "running" });
    conn.emitEvent("session:attention", attention("op-1", "idle_prompt"));
    expect(ownObjectiveRuntime(store)["op-1"]).toMatchObject({ lifecycle: "live", activity: "running" });
    conn.emitEvent("session:attention", attention("op-1", "permission_prompt"));
    expect(ownObjectiveRuntime(store)["op-1"]).toMatchObject({ lifecycle: "live", activity: "awaiting" });

    // 3) Stream drop -> connecting + degraded; stream reconnect -> resyncs snapshots over the SAME stream -> live + ready.
    stream!.state.set("connecting");
    expect(getAgentState(store).connection).toBe("connecting");
    expect(hydration()).toBe("degraded");
    stream!.state.set("open");
    await vi.waitFor(() => expect(calls.state).toBe(2));
    await vi.waitFor(() => expect(getAgentState(store).connection).toBe("live"));
    expect(conn.openStreams.size).toBe(1);
    expect(hydration()).toBe("ready");

    dispose();
    expect(conn.openStreams.size).toBe(0);
  });

  it("follows every machine of the fleet at once, keeps their sessions apart, and stays silent on a closed machine until it opens", async () => {
    const lead = agentServer("srv-a", { sessionId: "op-alpha" });
    const other = agentServer("srv-b", { kind: "remote", sessionId: "op-beta" });
    const closed = agentServer("srv-closed", { kind: "remote", status: "closed", sessionId: "op-closed" });
    cleanups.push(bindFleetForTest([lead.store, other.store, closed.store]));
    cleanups.push(startAgentConnection());

    await vi.waitFor(() => expect(getAgentState(lead.store).connection).toBe("live"));
    await vi.waitFor(() => expect(getAgentState(other.store).connection).toBe("live"));
    expect(Object.keys(getAgentState(lead.store).sessions)).toEqual(["op-alpha"]);
    expect(Object.keys(getAgentState(other.store).sessions)).toEqual(["op-beta"]);

    other.conn.emitEvent("session:attention", attention("op-beta", "permission_prompt"));
    expect(ownObjectiveRuntime(other.store)["op-beta"]).toMatchObject({ lifecycle: "live", activity: "awaiting" });
    expect(ownObjectiveRuntime(lead.store)["op-beta"]).toBeUndefined();

    expect(closed.conn.openStreams.size).toBe(0);
    expect(closed.calls).toEqual({ state: 0, sessions: 0 });
    closed.conn.status.set("open");
    await vi.waitFor(() => expect(getAgentState(closed.store).connection).toBe("live"));
    expect(closed.calls.sessions).toBe(1);
  });

  it("prunes objectiveRecordRuntime, nestedBodySelection, agent turnState, and lastActivityBucket when objectives or sessions disappear", () => {
    const conn = createFakeServerConnection({ id: "srv-m5", kind: "home", status: "open" });
    const store = createServerStore({ connection: conn, screenStorage: testStorage!.storage });
    cleanups.push(() => store.dispose());
    cleanups.push(bindFleetForTest(store));

    hydrateServerObjectiveRecords(store, [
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
    expect(getServerConsoleState(store).nestedBodySelection["root-1"]).toBe("child-1");

    // 1. Removing root-1 prunes root-1 and child-1 from raw & derived runtime + nestedBodySelection.
    applyServerObjectiveRemoved(store, "root-1");
    expect(ownObjectiveRuntime(store)["root-1"]).toBeUndefined();
    expect(ownObjectiveRuntime(store)["child-1"]).toBeUndefined();
    expect(getServerConsoleState(store).objectiveRecordRuntime["root-1"]).toBeUndefined();
    expect(getServerConsoleState(store).objectiveRecordRuntime["child-1"]).toBeUndefined();
    expect(getServerConsoleState(store).nestedBodySelection["root-1"]).toBeUndefined();

    // 2. Re-hydration prunes disappeared objectives while keeping surviving ones.
    hydrateServerObjectiveRecords(store, getServerConsoleState(store).objectiveRecords.filter((record) => record.id === "root-3"));
    expect(ownObjectiveRuntime(store)["root-2"]).toBeUndefined();
    expect(getServerConsoleState(store).objectiveRecordRuntime["root-2"]).toBeUndefined();
    expect(ownObjectiveRuntime(store)["root-3"]).toBeDefined();
    hydrateServerObjectiveRecords(store, []);
    expect(ownObjectiveRuntime(store)["root-3"]).toBeUndefined();
    expect(getServerConsoleState(store).objectiveRecordRuntime["root-3"]).toBeUndefined();

    // 3. hydrateSessions prunes stale turnState keys and clearSessionActivity clears lastActivityBucket.
    applySessionUpdate({ sessionId: "stale-sess", cwdLabel: "x", status: "live", turnState: "running", createdAt: 1 }, store);
    expect(getAgentState(store).turnState["stale-sess"]).toBe("running");
    hydrateSessions([{ sessionId: "live-sess", cwdLabel: "y", status: "live", turnState: "ended", createdAt: 2 }], store);
    expect(getAgentState(store).turnState["stale-sess"]).toBeUndefined();
    expect(getAgentState(store).turnState["live-sess"]).toBe("ended");

    applyRuntime("ephemeral-1", { lifecycle: "live", activity: "running" }, store);
    expect(store.getRetained<Map<string, unknown>>("execution:agent-connection")?.has("ephemeral-1")).toBe(true);
    clearSessionActivity("ephemeral-1", store);
    expect(store.getRetained<Map<string, unknown>>("execution:agent-connection")?.has("ephemeral-1")).toBe(false);
  });
});
