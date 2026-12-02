import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  bindTestStorage,
  createFakeServerConnection,
  type BoundTestStorage,
} from "../../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../../core/client/src/runtime/server-store.js";
import { bindTransitionalServer } from "../../core/client/src/runtime/transitional/index.js";
import { startAgentConnection } from "../../features/execution/client/agent/connection.js";
import { getAgentState, setAgentState } from "../../features/execution/client/agent/store.js";
import type { ClientObjectiveRuntimeCapability, ObjectiveRuntimeState } from "@fleet-console/protocol/features/execution/shared/client-contract";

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
    const unbindA = bindTransitionalServer(storeA);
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
      terminalSessionId: "op-1",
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

    const connB = createFakeServerConnection({ id: "srv-b", kind: "remote", status: "open" });
    const storeB = createServerStore({ connection: connB, screenStorage: testStorage!.storage });
    const unbindB = bindTransitionalServer(storeB);
    cleanups.push(() => { unbindB(); storeB.dispose(); });

    holdSecondResync!(new Response(JSON.stringify({ agentClis: [] }), { status: 200 }));
    await Promise.resolve();
    await Promise.resolve();
    expect(getAgentState().connectionError).toBeNull();
    expect(hydrations.slice(hydrationsBeforeSwitch).every((entry) => entry.error === undefined)).toBe(true);
    expect(connA.openStreams.size).toBe(0);

    dispose();
  });
});
