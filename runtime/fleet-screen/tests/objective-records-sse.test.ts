import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  applyObserverStatus: vi.fn(),
  applyObjectiveUpdate: vi.fn(),
  fetchObserverStatus: vi.fn(),
  fetchObjectiveRecords: vi.fn(),
  getState: vi.fn(),
  hydrateObjectiveRecords: vi.fn(),
  setConnectionState: vi.fn(),
}));

vi.mock("../core/client/src/integration/api.js", async (importOriginal) => ({
  ApiError: (await importOriginal<typeof import("../core/client/src/integration/api.js")>()).ApiError,
  fetchGroups: vi.fn(async () => null),
  fetchObserverStatus: mocks.fetchObserverStatus,
  fetchObjectiveRecords: mocks.fetchObjectiveRecords,
}));

vi.mock("../core/client/src/integration/store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/client/src/integration/store.js")>();
  return {
    ...actual,
    applyObserverStatus: mocks.applyObserverStatus,
    applyObjectiveUpdate: mocks.applyObjectiveUpdate,
    getState: mocks.getState,
    hydrateObjectiveRecords: mocks.hydrateObjectiveRecords,
    setConnectionState: mocks.setConnectionState,
  };
});

import {
  STREAM_RECONNECT_GRACE_MS,
  connectObjectiveRecordsSse,
  disconnectObjectiveRecordsSse,
  reconnectObjectiveRecordsSseNow,
  resetConsoleChannelsForTest,
  subscribeConsoleReconnect,
} from "../core/client/src/integration/objective-records-sse.js";
import { getState as readState, setState } from "../core/client/src/integration/store.js";
import { createFakeDeviceStorage, createFakeServerConnection, type FakeServerConnection } from "../core/client/src/runtime/fake-slots.js";
import { createScreenStorage, type ScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { createServerStore, type ServerStore } from "../core/client/src/runtime/server-store.js";
import { bindTransitionalServer } from "../core/client/src/runtime/transitional/index.js";

describe("objectives SSE over ServerConnection.events", () => {
  let conn: FakeServerConnection;
  let storage: ScreenStorage;
  let store: ServerStore;
  let unbind: () => void;

  beforeEach(async () => {
    const actual = await vi.importActual<typeof import("../core/client/src/integration/store.js")>("../core/client/src/integration/store.js");
    setState({ controlReclaimed: null });
    mocks.getState.mockImplementation(actual.getState);
    mocks.fetchObserverStatus.mockResolvedValue({ version: "test", updateAvailable: false });
    mocks.fetchObjectiveRecords.mockResolvedValue([]);

    conn = createFakeServerConnection({ id: "srv-sse", status: "open" });
    storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    store = createServerStore({ connection: conn, screenStorage: storage });
    unbind = bindTransitionalServer(store);
  });

  afterEach(() => {
    disconnectObjectiveRecordsSse();
    resetConsoleChannelsForTest();
    vi.useRealTimers();
    unbind();
    store.dispose();
    storage.dispose();
    setState({ controlReclaimed: null });
    mocks.applyObserverStatus.mockReset();
    mocks.applyObjectiveUpdate.mockReset();
    mocks.fetchObserverStatus.mockReset();
    mocks.fetchObjectiveRecords.mockReset();
    mocks.getState.mockReset();
    mocks.hydrateObjectiveRecords.mockReset();
    mocks.setConnectionState.mockReset();
  });

  it("adds Objectives created by another caller and updates them without duplicates or focus changes", async () => {
    const actual = await vi.importActual<typeof import("../core/client/src/integration/store.js")>("../core/client/src/integration/store.js");
    const previous = actual.getState();
    actual.setState({ objectiveRecords: [], activeObjectiveId: null });
    mocks.applyObjectiveUpdate.mockImplementation(actual.applyObjectiveUpdate);
    try {
      connectObjectiveRecordsSse();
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
      conn.emitEvent("/api/v1/objectives/events", "objective:changed", JSON.stringify({ objectiveRecord }));
      expect(actual.getState().objectiveRecords).toMatchObject([{ id: objectiveRecord.id, title: "External launch" }]);
      conn.emitEvent("/api/v1/objectives/events", "objective:changed", JSON.stringify({ objectiveRecord: { ...objectiveRecord, title: "Renamed" } }));
      expect(actual.getState().objectiveRecords).toMatchObject([{ id: objectiveRecord.id, title: "Renamed" }]);
      expect(actual.getState().objectiveRecords).toHaveLength(1);
      expect(actual.getState().activeObjectiveId).toBeNull();
    } finally {
      actual.setState({ objectiveRecords: previous.objectiveRecords, activeObjectiveId: previous.activeObjectiveId });
    }
  });

  it("re-reads observer status instead of trusting an update frame payload", async () => {
    const status = { version: "1.0.0", updateAvailable: true };
    mocks.getState.mockReturnValue({ controlReclaimed: null });
    mocks.fetchObserverStatus.mockResolvedValue(status);

    connectObjectiveRecordsSse();
    conn.emitEvent("/api/v1/objectives/events", "update:available", "{}");

    await vi.waitFor(() => expect(mocks.applyObserverStatus).toHaveBeenCalledWith(status));
    expect(mocks.fetchObserverStatus).toHaveBeenCalledWith(null);
  });

  it("does not hydrate or connect a delayed manual snapshot from a superseded generation", async () => {
    mocks.getState.mockReturnValue({ controlReclaimed: null });
    let resolveStale!: (objectiveRecords: readonly { readonly id: string }[]) => void;
    let resolveCurrent!: (objectiveRecords: readonly { readonly id: string }[]) => void;
    mocks.fetchObjectiveRecords
      .mockImplementationOnce(() => new Promise((resolve) => { resolveStale = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveCurrent = resolve; }));

    reconnectObjectiveRecordsSseNow();
    reconnectObjectiveRecordsSseNow();
    resolveCurrent([{ id: "current" }]);
    await vi.waitFor(() => expect(conn.openStreams.size).toBe(1));
    resolveStale([{ id: "stale" }]);
    await vi.waitFor(() => expect(mocks.hydrateObjectiveRecords).toHaveBeenCalledTimes(1));

    expect(mocks.hydrateObjectiveRecords).toHaveBeenCalledWith([{ id: "current" }]);
    expect(conn.openStreams.size).toBe(1);
  });

  it("keeps a live session-ended frame disconnected without reloading or reconnecting", () => {
    connectObjectiveRecordsSse();
    expect(conn.openStreams.size).toBe(1);
    conn.emitEvent("/api/v1/objectives/events", "control:reclaimed", JSON.stringify({ reason: "superseded" }));
    expect(readState().controlReclaimed).toBe("superseded");
    expect(conn.openStreams.size).toBe(0);
    reconnectObjectiveRecordsSseNow();
    connectObjectiveRecordsSse();
    expect(conn.openStreams.size).toBe(0);
  });

  it("keeps the stream alive across closed -> open recovery and closes it on disconnect", async () => {
    connectObjectiveRecordsSse();
    expect(conn.openStreams.size).toBe(1);

    conn.status.set("closed");
    expect(conn.openStreams.size).toBe(1);
    expect(conn.openStreams.get("/api/v1/objectives/events")?.state.get()).toBe("connecting");
    expect(mocks.setConnectionState).toHaveBeenCalledWith("offline");

    // Returning to open revives the surviving stream and refreshes snapshots
    conn.status.set("open");
    await vi.waitFor(() => expect(mocks.hydrateObjectiveRecords).toHaveBeenCalledTimes(1));
    expect(mocks.setConnectionState).toHaveBeenLastCalledWith("live");

    // Explicit disconnect (unmount / server switch) closes the stream
    disconnectObjectiveRecordsSse();
    expect(conn.openStreams.size).toBe(0);
  });

  it("keeps offline while the connection is halted, whichever of the stream and status changes arrives first", async () => {
    vi.useFakeTimers();
    const actual = await vi.importActual<typeof import("../core/client/src/integration/store.js")>("../core/client/src/integration/store.js");
    actual.setState({ connection: "connecting", connectionLostAt: null });
    mocks.setConnectionState.mockImplementation(actual.setConnectionState);

    connectObjectiveRecordsSse();
    expect(actual.getState().connection).toBe("live");
    const stream = conn.openStreams.get("/api/v1/objectives/events")!;

    // A 401 with a reason: the status may arrive before the stream reports "connecting". Force that order:
    // the stream reports a drop and then "connecting" again after the connection is already closed.
    conn.status.set("closed");
    expect(actual.getState().connection).toBe("offline");
    stream.state.set("closed");
    stream.state.set("connecting");
    await vi.advanceTimersByTimeAsync(STREAM_RECONNECT_GRACE_MS + 100);
    expect(actual.getState().connection).toBe("offline");

    for (const halted of ["unauthorized", "incompatible"] as const) {
      conn.status.set("open");
      stream.state.set("open");
      expect(actual.getState().connection).toBe("live");
      conn.status.set(halted);
      stream.state.set("closed");
      stream.state.set("connecting");
      await vi.advanceTimersByTimeAsync(STREAM_RECONNECT_GRACE_MS + 100);
      expect(actual.getState().connection).toBe("offline");
    }
  });

  it("suppresses transient connection state changes during a 200ms wake cycle and surfaces prolonged drops after grace", async () => {
    vi.useFakeTimers();
    const actual = await vi.importActual<typeof import("../core/client/src/integration/store.js")>("../core/client/src/integration/store.js");
    actual.setState({ connection: "connecting", connectionLostAt: null });
    mocks.setConnectionState.mockImplementation(actual.setConnectionState);

    connectObjectiveRecordsSse();
    expect(actual.getState().connection).toBe("live");
    mocks.setConnectionState.mockClear();

    const stream = conn.openStreams.get("/api/v1/objectives/events")!;
    stream.state.set("connecting");
    await vi.advanceTimersByTimeAsync(200);
    stream.state.set("open");
    expect(mocks.setConnectionState).not.toHaveBeenCalledWith("connecting");
    expect(mocks.setConnectionState).not.toHaveBeenCalledWith("offline");
    expect(actual.getState().connection).toBe("live");
    expect(actual.getState().connectionLostAt).toBeNull();

    // Prolonged drop (> STREAM_RECONNECT_GRACE_MS) surfaces the disconnect state
    stream.state.set("connecting");
    await vi.advanceTimersByTimeAsync(STREAM_RECONNECT_GRACE_MS + 100);
    expect(actual.getState().connection).toBe("connecting");
    expect(actual.getState().connectionLostAt).not.toBeNull();
  });

  it("notifies reconnect listeners and refreshes snapshots when the stream recovers after reconnecting", async () => {
    const onReconnect = vi.fn();
    const stop = subscribeConsoleReconnect(onReconnect);

    connectObjectiveRecordsSse();
    const stream = conn.openStreams.get("/api/v1/objectives/events")!;
    expect(onReconnect).not.toHaveBeenCalled();

    stream.state.set("connecting");
    stream.state.set("open");
    await vi.waitFor(() => expect(mocks.hydrateObjectiveRecords).toHaveBeenCalledTimes(1));
    expect(onReconnect).toHaveBeenCalledTimes(1);
    stop();
  });

  it("strictly replaces control holder snapshots and preserves them across stream loss", async () => {
    mocks.getState.mockReturnValue({ controlReclaimed: null });
    const actualState = await vi.importActual<typeof import("../core/client/src/integration/store.js")>("../core/client/src/integration/store.js");
    actualState.setState({ controlHolder: null, controlCurtainDismissed: false });

    connectObjectiveRecordsSse();
    const holder = { handle: "remote-a", device: "Kitchen iPad", openedAt: 42 };
    conn.emitEvent("/api/v1/objectives/events", "control:changed", JSON.stringify({ holder }));
    expect(actualState.getState().controlHolder).toEqual(holder);

    conn.emitEvent("/api/v1/objectives/events", "control:changed", JSON.stringify({ holder: { ...holder, extra: true } }));
    conn.emitEvent("/api/v1/objectives/events", "control:changed", "{not-json");
    expect(actualState.getState().controlHolder).toEqual(holder);

    conn.emitEvent("/api/v1/objectives/events", "control:changed", JSON.stringify({ holder: null }));
    expect(actualState.getState().controlHolder).toBeNull();
    conn.emitEvent("/api/v1/objectives/events", "control:changed", JSON.stringify({ holder }));

    conn.openStreams.get("/api/v1/objectives/events")?.state.set("closed");
    expect(actualState.getState().controlHolder).toEqual(holder);
    actualState.setState({ controlHolder: null, controlCurtainDismissed: false });
  });
});
