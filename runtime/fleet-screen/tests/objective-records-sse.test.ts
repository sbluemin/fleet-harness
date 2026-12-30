import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  applyServerObserverStatus: vi.fn(),
  applyServerObjectiveUpdate: vi.fn(),
  fetchObserverStatus: vi.fn(),
  fetchObjectiveRecords: vi.fn(),
  getServerConsoleState: vi.fn(),
  hydrateServerObjectiveRecords: vi.fn(),
  setServerConnectionState: vi.fn(),
}));

vi.mock("../core/client/src/integration/api.js", async (importOriginal) => ({
  ApiError: (await importOriginal<typeof import("../core/client/src/integration/api.js")>()).ApiError,
  fetchObserverStatus: mocks.fetchObserverStatus,
  fetchObjectiveRecords: mocks.fetchObjectiveRecords,
}));

vi.mock("../core/client/src/integration/store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/client/src/integration/store.js")>();
  return {
    ...actual,
    applyServerObserverStatus: mocks.applyServerObserverStatus,
    applyServerObjectiveUpdate: mocks.applyServerObjectiveUpdate,
    getServerConsoleState: mocks.getServerConsoleState,
    hydrateServerObjectiveRecords: mocks.hydrateServerObjectiveRecords,
    setServerConnectionState: mocks.setServerConnectionState,
  };
});

import {
  STREAM_RECONNECT_GRACE_MS,
  catchUpServer,
  ensureServerSseConnected,
  reconnectServerNow,
  resetConsoleChannelsForTest,
  subscribeLiveConsoleChannel,
  subscribeLiveConsoleReconnect,
  subscribeServerConsoleChannel,
} from "../core/client/src/integration/objective-records-sse.js";
import { getServerConsoleState as readServerState, subscribeServerConsoleState } from "../core/client/src/integration/store.js";
import { bindFleetForTest, createFakeDeviceStorage, createFakeServerConnection, type FakeServerConnection } from "../core/client/src/runtime/fake-slots.js";
import { createScreenStorage, type ScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { createServerStore, type ServerStore } from "../core/client/src/runtime/server-store.js";

describe("objectives SSE over ServerConnection.events", () => {
  let conn: FakeServerConnection;
  let storage: ScreenStorage;
  let store: ServerStore;
  let unbind: () => void;

  beforeEach(async () => {
    const actual = await vi.importActual<typeof import("../core/client/src/integration/store.js")>("../core/client/src/integration/store.js");
    mocks.getServerConsoleState.mockImplementation(actual.getServerConsoleState);
    mocks.fetchObserverStatus.mockResolvedValue({ version: "test", updateAvailable: false });
    mocks.fetchObjectiveRecords.mockResolvedValue([]);

    conn = createFakeServerConnection({ id: "srv-sse", status: "open" });
    storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    store = createServerStore({ connection: conn, screenStorage: storage });
    unbind = bindFleetForTest(store);
  });

  afterEach(() => {
    resetConsoleChannelsForTest();
    vi.useRealTimers();
    unbind();
    store.dispose();
    storage.dispose();
    mocks.applyServerObserverStatus.mockReset();
    mocks.applyServerObjectiveUpdate.mockReset();
    mocks.fetchObserverStatus.mockReset();
    mocks.fetchObjectiveRecords.mockReset();
    mocks.getServerConsoleState.mockReset();
    mocks.hydrateServerObjectiveRecords.mockReset();
    mocks.setServerConnectionState.mockReset();
  });

  it("adds Objectives created by another caller and updates them without duplicates or focus changes", async () => {
    const actual = await vi.importActual<typeof import("../core/client/src/integration/store.js")>("../core/client/src/integration/store.js");
    const previous = actual.getServerConsoleState(store);
    actual.setServerConsoleState(store, { objectiveRecords: [], activeObjectiveId: null });
    mocks.applyServerObjectiveUpdate.mockImplementation(actual.applyServerObjectiveUpdate);
    try {
      ensureServerSseConnected(store);
      const objectiveRecord = {
        id: "external-objectiveRecord",
        commodoreId: "c-1",
        theaterId: "theater-1",
        type: "agent",
        pluginId: null,
        title: "External launch",
        geometry: null,
        ts: { createdAt: 1, updatedAt: 1 },
      };
      conn.emitEvent("objective:changed", JSON.stringify({ objectiveRecord }));
      expect(actual.getServerConsoleState(store).objectiveRecords).toMatchObject([{ id: objectiveRecord.id, title: "External launch" }]);
      conn.emitEvent("objective:changed", JSON.stringify({ objectiveRecord: { ...objectiveRecord, title: "Renamed" } }));
      expect(actual.getServerConsoleState(store).objectiveRecords).toMatchObject([{ id: objectiveRecord.id, title: "Renamed" }]);
      expect(actual.getServerConsoleState(store).objectiveRecords).toHaveLength(1);
      expect(actual.getServerConsoleState(store).activeObjectiveId).toBeNull();
    } finally {
      actual.setServerConsoleState(store, { objectiveRecords: previous.objectiveRecords, activeObjectiveId: previous.activeObjectiveId });
    }
  });

  it("re-reads observer status instead of trusting an update frame payload", async () => {
    const status = { version: "1.0.0", updateAvailable: true };
    mocks.fetchObserverStatus.mockResolvedValue(status);

    ensureServerSseConnected(store);
    conn.emitEvent("update:available", "{}");

    await vi.waitFor(() => expect(mocks.applyServerObserverStatus).toHaveBeenCalledWith(store, status));
    expect(mocks.fetchObserverStatus).toHaveBeenCalledWith(null, undefined, store);
  });

  it("does not hydrate or connect a delayed manual snapshot from a superseded generation", async () => {
    let resolveStale!: (objectiveRecords: readonly { readonly id: string }[]) => void;
    let resolveCurrent!: (objectiveRecords: readonly { readonly id: string }[]) => void;
    mocks.fetchObjectiveRecords
      .mockImplementationOnce(() => new Promise((resolve) => { resolveStale = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveCurrent = resolve; }));

    reconnectServerNow(store);
    reconnectServerNow(store);
    resolveCurrent([{ id: "current" }]);
    await vi.waitFor(() => expect(conn.openStreams.size).toBe(1));
    resolveStale([{ id: "stale" }]);
    await vi.waitFor(() => expect(mocks.hydrateServerObjectiveRecords).toHaveBeenCalledTimes(1));

    expect(mocks.hydrateServerObjectiveRecords).toHaveBeenCalledWith(store, [{ id: "current" }]);
    expect(conn.openStreams.size).toBe(1);
  });

  it("ignores legacy control:changed and control:reclaimed SSE frames without closing the stream or marking offline (contract v0.46 §7.1/§8)", async () => {
    const actual = await vi.importActual<typeof import("../core/client/src/integration/store.js")>("../core/client/src/integration/store.js");
    mocks.applyServerObjectiveUpdate.mockImplementation(actual.applyServerObjectiveUpdate);
    mocks.setServerConnectionState.mockImplementation(actual.setServerConnectionState);

    ensureServerSseConnected(store);
    expect(conn.openStreams.size).toBe(1);
    expect(actual.getServerConsoleState(store).connection).toBe("live");
    mocks.setServerConnectionState.mockClear();

    conn.emitEvent("control:changed", JSON.stringify({
      holder: { handle: "remote-a", device: "Kitchen iPad", openedAt: 42 },
    }));
    conn.emitEvent("control:changed", JSON.stringify({ holder: null }));
    conn.emitEvent("control:reclaimed", JSON.stringify({ reason: "reclaimed" }));
    conn.emitEvent("control:reclaimed", JSON.stringify({ reason: "superseded" }));

    expect(conn.openStreams.size).toBe(1);
    expect(actual.getServerConsoleState(store).connection).toBe("live");
    expect(mocks.setServerConnectionState).not.toHaveBeenCalledWith(store, "offline");

    // Stream remains live and delivers subsequent events normally.
    conn.emitEvent("objective:changed", JSON.stringify({
      objectiveRecord: {
        id: "after-legacy-control-frames",
        commodoreId: "c-1",
        theaterId: "t-1",
        title: "Still Live",
        ts: { createdAt: 1, updatedAt: 1 },
      },
    }));
    expect(actual.getServerConsoleState(store).objectiveRecords.map((r) => r.id)).toContain("after-legacy-control-frames");
  });

  it("keeps the stream alive across closed -> open recovery and closes it when the server is dropped", async () => {
    ensureServerSseConnected(store);
    expect(conn.openStreams.size).toBe(1);

    conn.status.set("closed");
    expect(conn.openStreams.size).toBe(1);
    expect([...conn.openStreams][0]?.state.get()).toBe("connecting");
    expect(mocks.setServerConnectionState).toHaveBeenCalledWith(store, "offline");

    // Returning to open revives the surviving stream and refreshes snapshots
    conn.status.set("open");
    await vi.waitFor(() => expect(mocks.hydrateServerObjectiveRecords).toHaveBeenCalledTimes(1));
    expect(mocks.setServerConnectionState).toHaveBeenLastCalledWith(store, "live");

    // Leaving the list or unmounting closes the stream
    store.dispose();
    expect(conn.openStreams.size).toBe(0);
  });

  it("keeps offline while the connection is halted, whichever of the stream and status changes arrives first", async () => {
    vi.useFakeTimers();
    const actual = await vi.importActual<typeof import("../core/client/src/integration/store.js")>("../core/client/src/integration/store.js");
    actual.setServerConsoleState(store, { connection: "connecting", connectionLostAt: null });
    mocks.setServerConnectionState.mockImplementation(actual.setServerConnectionState);

    ensureServerSseConnected(store);
    expect(actual.getServerConsoleState(store).connection).toBe("live");
    const stream = [...conn.openStreams][0]!;

    // A 401 with a reason: the status may arrive before the stream reports "connecting". Force that order:
    // the stream reports a drop and then "connecting" again after the connection is already closed.
    conn.status.set("closed");
    expect(actual.getServerConsoleState(store).connection).toBe("offline");
    stream.state.set("closed");
    stream.state.set("connecting");
    await vi.advanceTimersByTimeAsync(STREAM_RECONNECT_GRACE_MS + 100);
    expect(actual.getServerConsoleState(store).connection).toBe("offline");

    for (const halted of ["unauthorized", "incompatible"] as const) {
      conn.status.set("open");
      stream.state.set("open");
      expect(actual.getServerConsoleState(store).connection).toBe("live");
      conn.status.set(halted);
      stream.state.set("closed");
      stream.state.set("connecting");
      await vi.advanceTimersByTimeAsync(STREAM_RECONNECT_GRACE_MS + 100);
      expect(actual.getServerConsoleState(store).connection).toBe("offline");
    }
  });

  it("suppresses transient connection state changes during a 200ms wake cycle and surfaces prolonged drops after grace", async () => {
    vi.useFakeTimers();
    const actual = await vi.importActual<typeof import("../core/client/src/integration/store.js")>("../core/client/src/integration/store.js");
    actual.setServerConsoleState(store, { connection: "connecting", connectionLostAt: null });
    mocks.setServerConnectionState.mockImplementation(actual.setServerConnectionState);

    ensureServerSseConnected(store);
    expect(actual.getServerConsoleState(store).connection).toBe("live");
    mocks.setServerConnectionState.mockClear();

    const stream = [...conn.openStreams][0]!;
    stream.state.set("connecting");
    await vi.advanceTimersByTimeAsync(200);
    stream.state.set("open");
    expect(mocks.setServerConnectionState).not.toHaveBeenCalledWith(store, "connecting");
    expect(mocks.setServerConnectionState).not.toHaveBeenCalledWith(store, "offline");
    expect(actual.getServerConsoleState(store).connection).toBe("live");
    expect(actual.getServerConsoleState(store).connectionLostAt).toBeNull();

    // Prolonged drop (> STREAM_RECONNECT_GRACE_MS) surfaces the disconnect state
    stream.state.set("connecting");
    await vi.advanceTimersByTimeAsync(STREAM_RECONNECT_GRACE_MS + 100);
    expect(actual.getServerConsoleState(store).connection).toBe("connecting");
    expect(actual.getServerConsoleState(store).connectionLostAt).not.toBeNull();
  });

  it("notifies reconnect listeners and refreshes snapshots when the stream recovers after reconnecting", async () => {
    const onReconnect = vi.fn();
    const stop = subscribeLiveConsoleReconnect(onReconnect);

    ensureServerSseConnected(store);
    const stream = [...conn.openStreams][0]!;
    expect(onReconnect).not.toHaveBeenCalled();

    stream.state.set("connecting");
    stream.state.set("open");
    await vi.waitFor(() => expect(mocks.hydrateServerObjectiveRecords).toHaveBeenCalledTimes(1));
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(onReconnect).toHaveBeenCalledWith(store);
    stop();
  });

  it("delivers every fleet machine's frames to that machine only, and re-reads another fleet on return", async () => {
    const actual = await vi.importActual<typeof import("../core/client/src/integration/store.js")>("../core/client/src/integration/store.js");
    mocks.applyServerObjectiveUpdate.mockImplementation(actual.applyServerObjectiveUpdate);
    const connB = createFakeServerConnection({ id: "srv-sse-b", kind: "remote", fleetId: "srv-sse", status: "open" });
    const storeB = createServerStore({ connection: connB, screenStorage: storage });
    unbind();
    unbind = bindFleetForTest([store, storeB]);

    const listenerA = vi.fn();
    const listenerB = vi.fn();
    const live = vi.fn();
    const serverChannelA = vi.fn();
    const onReconnect = vi.fn();
    const offs = [
      subscribeServerConsoleState(store, listenerA),
      subscribeServerConsoleState(storeB, listenerB),
      subscribeLiveConsoleChannel("attention:ping", live),
      subscribeServerConsoleChannel(store, "attention:ping", serverChannelA),
      subscribeLiveConsoleReconnect(onReconnect),
    ];
    try {
      ensureServerSseConnected(store);
      ensureServerSseConnected(storeB);
      listenerA.mockClear();
      listenerB.mockClear();
      connB.emitEvent("objective:changed", JSON.stringify({
        objectiveRecord: { id: "obj-b", commodoreId: "c-b", theaterId: "t-b", title: "B", ts: { createdAt: 1, updatedAt: 1 } },
      }));
      connB.emitEvent("attention:ping", JSON.stringify({ count: 3 }));

      expect(readServerState(storeB).objectiveRecords.map((record) => record.id)).toEqual(["obj-b"]);
      expect(readServerState(store).objectiveRecords).toEqual([]);
      expect(listenerB).toHaveBeenCalled();
      expect(listenerA).not.toHaveBeenCalled();
      expect(live).toHaveBeenCalledExactlyOnceWith({ count: 3 }, storeB);
      expect(serverChannelA).not.toHaveBeenCalled();

      // Another fleet is on screen: shared listeners stay quiet until it is opened again.
      unbind();
      unbind = bindFleetForTest(store);
      connB.emitEvent("attention:ping", JSON.stringify({ count: 4 }));
      expect(live).toHaveBeenCalledTimes(1);
      unbind();
      unbind = bindFleetForTest([store, storeB]);
      catchUpServer(storeB);
      expect(onReconnect).toHaveBeenCalledExactlyOnceWith(storeB);
      await vi.waitFor(() => expect(mocks.hydrateServerObjectiveRecords).toHaveBeenCalledWith(storeB, []));
    } finally {
      for (const off of offs) off();
      storeB.dispose();
    }
  });
});
