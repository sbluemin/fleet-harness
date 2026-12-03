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
  fetchGroups: vi.fn(async () => null),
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
  cancelPendingSwitchGlobalReconnect,
  connectObjectiveRecordsSse,
  disconnectObjectiveRecordsSse,
  ensureServerSseConnected,
  notifySseActiveServerChanged,
  reconnectObjectiveRecordsSseNow,
  resetConsoleChannelsForTest,
  subscribeConsoleChannel,
  subscribeConsoleReconnect,
  subscribeServerConsoleChannel,
  subscribeServerConsoleReconnect,
} from "../core/client/src/integration/objective-records-sse.js";
import { getServerConsoleState as readServerState, getState as readState, subscribe, subscribeServerConsoleState } from "../core/client/src/integration/store.js";
import { bindActiveServerForTest, createFakeDeviceStorage, createFakeServerConnection, type FakeServerConnection } from "../core/client/src/runtime/fake-slots.js";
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
    unbind = bindActiveServerForTest(store);
  });

  afterEach(() => {
    disconnectObjectiveRecordsSse();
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
    const previous = actual.getState();
    actual.setState({ objectiveRecords: [], activeObjectiveId: null });
    mocks.applyServerObjectiveUpdate.mockImplementation(actual.applyServerObjectiveUpdate);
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
    mocks.fetchObserverStatus.mockResolvedValue(status);

    connectObjectiveRecordsSse();
    conn.emitEvent("/api/v1/objectives/events", "update:available", "{}");

    await vi.waitFor(() => expect(mocks.applyServerObserverStatus).toHaveBeenCalledWith(store, status));
    expect(mocks.fetchObserverStatus).toHaveBeenCalledWith(null, undefined, store);
  });

  it("does not hydrate or connect a delayed manual snapshot from a superseded generation", async () => {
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
    await vi.waitFor(() => expect(mocks.hydrateServerObjectiveRecords).toHaveBeenCalledTimes(1));

    expect(mocks.hydrateServerObjectiveRecords).toHaveBeenCalledWith(store, [{ id: "current" }]);
    expect(conn.openStreams.size).toBe(1);
  });

  it("ignores legacy control:changed and control:reclaimed SSE frames without closing the stream or marking offline (contract v0.46 §7.1/§8)", async () => {
    const actual = await vi.importActual<typeof import("../core/client/src/integration/store.js")>("../core/client/src/integration/store.js");
    mocks.applyServerObjectiveUpdate.mockImplementation(actual.applyServerObjectiveUpdate);
    mocks.setServerConnectionState.mockImplementation(actual.setServerConnectionState);

    connectObjectiveRecordsSse();
    expect(conn.openStreams.size).toBe(1);
    expect(actual.getState().connection).toBe("live");
    mocks.setServerConnectionState.mockClear();

    conn.emitEvent("/api/v1/objectives/events", "control:changed", JSON.stringify({
      holder: { handle: "remote-a", device: "Kitchen iPad", openedAt: 42 },
    }));
    conn.emitEvent("/api/v1/objectives/events", "control:changed", JSON.stringify({ holder: null }));
    conn.emitEvent("/api/v1/objectives/events", "control:reclaimed", JSON.stringify({ reason: "reclaimed" }));
    conn.emitEvent("/api/v1/objectives/events", "control:reclaimed", JSON.stringify({ reason: "superseded" }));

    expect(conn.openStreams.size).toBe(1);
    expect(actual.getState().connection).toBe("live");
    expect(mocks.setServerConnectionState).not.toHaveBeenCalledWith(store, "offline");

    // Stream remains live and delivers subsequent events normally.
    conn.emitEvent("/api/v1/objectives/events", "objective:changed", JSON.stringify({
      objectiveRecord: {
        id: "after-legacy-control-frames",
        commodoreId: "c-1",
        theaterId: "t-1",
        title: "Still Live",
        ts: { createdAt: 1, updatedAt: 1 },
      },
    }));
    expect(actual.getState().objectiveRecords.map((r) => r.id)).toContain("after-legacy-control-frames");
  });

  it("keeps the stream alive across closed -> open recovery and closes it on disconnect", async () => {
    connectObjectiveRecordsSse();
    expect(conn.openStreams.size).toBe(1);

    conn.status.set("closed");
    expect(conn.openStreams.size).toBe(1);
    expect(conn.openStreams.get("/api/v1/objectives/events")?.state.get()).toBe("connecting");
    expect(mocks.setServerConnectionState).toHaveBeenCalledWith(store, "offline");

    // Returning to open revives the surviving stream and refreshes snapshots
    conn.status.set("open");
    await vi.waitFor(() => expect(mocks.hydrateServerObjectiveRecords).toHaveBeenCalledTimes(1));
    expect(mocks.setServerConnectionState).toHaveBeenLastCalledWith(store, "live");

    // Explicit disconnect (unmount / server switch) closes the stream
    disconnectObjectiveRecordsSse();
    expect(conn.openStreams.size).toBe(0);
  });

  it("keeps offline while the connection is halted, whichever of the stream and status changes arrives first", async () => {
    vi.useFakeTimers();
    const actual = await vi.importActual<typeof import("../core/client/src/integration/store.js")>("../core/client/src/integration/store.js");
    actual.setState({ connection: "connecting", connectionLostAt: null });
    mocks.setServerConnectionState.mockImplementation(actual.setServerConnectionState);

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
    mocks.setServerConnectionState.mockImplementation(actual.setServerConnectionState);

    connectObjectiveRecordsSse();
    expect(actual.getState().connection).toBe("live");
    mocks.setServerConnectionState.mockClear();

    const stream = conn.openStreams.get("/api/v1/objectives/events")!;
    stream.state.set("connecting");
    await vi.advanceTimersByTimeAsync(200);
    stream.state.set("open");
    expect(mocks.setServerConnectionState).not.toHaveBeenCalledWith(store, "connecting");
    expect(mocks.setServerConnectionState).not.toHaveBeenCalledWith(store, "offline");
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
    await vi.waitFor(() => expect(mocks.hydrateServerObjectiveRecords).toHaveBeenCalledTimes(1));
    expect(onReconnect).toHaveBeenCalledTimes(1);
    stop();
  });

  it("delivers inactive server SSE frames directly to that server's bucket without going through getTransitionalServer()", async () => {
    const actual = await vi.importActual<typeof import("../core/client/src/integration/store.js")>("../core/client/src/integration/store.js");
    mocks.applyServerObjectiveUpdate.mockImplementation(actual.applyServerObjectiveUpdate);
    mocks.setServerConnectionState.mockImplementation(actual.setServerConnectionState);

    const connB = createFakeServerConnection({ id: "srv-sse-b", status: "open" });
    const storeB = createServerStore({ connection: connB, screenStorage: storage });

    const activeNotified = vi.fn();
    const listenerA = vi.fn();
    const listenerB = vi.fn();
    const globalChannel = vi.fn();
    const serverChannelA = vi.fn();
    const serverChannelB = vi.fn();

    const offActive = subscribe(activeNotified);
    const offA = subscribeServerConsoleState(store, listenerA);
    const offB = subscribeServerConsoleState(storeB, listenerB);
    const offGlobalCh = subscribeConsoleChannel("attention:ping", globalChannel);
    const offChA = subscribeServerConsoleChannel(store, "attention:ping", serverChannelA);
    const offChB = subscribeServerConsoleChannel(storeB, "attention:ping", serverChannelB);

    try {
      connectObjectiveRecordsSse();
      // Switch global binding to storeB -> store is now inactive while its SSE stream stays open
      const unbindB = bindActiveServerForTest(storeB);
      connectObjectiveRecordsSse();
      activeNotified.mockClear();
      listenerA.mockClear();
      listenerB.mockClear();

      // Emit frames on inactive server A
      conn.emitEvent("/api/v1/objectives/events", "objective:changed", JSON.stringify({
        objectiveRecord: {
          id: "bg-obj-a",
          commodoreId: "c-a",
          theaterId: "t-a",
          title: "Background A",
          ts: { createdAt: 1, updatedAt: 1 },
        },
      }));
      conn.emitEvent("/api/v1/objectives/events", "group:changed", JSON.stringify({
        group: {
          id: "bg-grp-a",
          commodoreId: "c-a",
          theaterId: "t-a",
          name: "Group A",
          color: "teal",
          order: 0,
          createdAt: 1,
        },
      }));
      conn.emitEvent("/api/v1/objectives/events", "attention:ping", JSON.stringify({ count: 3 }));

      expect(readServerState(store).objectiveRecords.map((r) => r.id)).toEqual(["bg-obj-a"]);
      expect(readServerState(store).groups.map((g) => g.id)).toEqual(["bg-grp-a"]);
      expect(listenerA).toHaveBeenCalled();
      expect(serverChannelA).toHaveBeenCalledWith({ count: 3 });

      // Active server B and global subscribers must remain completely untouched
      expect(readServerState(storeB).objectiveRecords).toEqual([]);
      expect(readServerState(storeB).groups).toEqual([]);
      expect(activeNotified).not.toHaveBeenCalled();
      expect(listenerB).not.toHaveBeenCalled();
      expect(globalChannel).not.toHaveBeenCalled();
      expect(serverChannelB).not.toHaveBeenCalled();

      // Even with NO active server bound at all (getTransitionalServer() === null), frames still land only in store's bucket
      unbindB();
      const unbindNull = bindActiveServerForTest(null);
      try {
        conn.emitEvent("/api/v1/objectives/events", "objective:changed", JSON.stringify({
          objectiveRecord: {
            id: "bg-obj-a-2",
            commodoreId: "c-a",
            theaterId: "t-a",
            title: "Background A While Null",
            ts: { createdAt: 2, updatedAt: 2 },
          },
        }));
        expect(readServerState(store).objectiveRecords.map((r) => r.id)).toEqual(["bg-obj-a", "bg-obj-a-2"]);
        expect(readState().objectiveRecords).toEqual([]);
      } finally {
        unbindNull();
      }
    } finally {
      offActive();
      offA();
      offB();
      offGlobalCh();
      offChA();
      offChB();
      disconnectObjectiveRecordsSse(storeB);
      storeB.dispose();
    }
  });

  it("defers switch global reconnect after next paint with exact call counts (0/1/1/1/1), cancels on rapid switch/unmount, and flushes deferred snapshots on connecting->open", async () => {
    vi.useFakeTimers();
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      rafQueue[id - 1] = () => undefined;
    });
    const flushNextPaint = async () => {
      const pending = rafQueue.splice(0, rafQueue.length);
      for (const cb of pending) cb(0);
      await vi.advanceTimersByTimeAsync(0);
    };

    const connB = createFakeServerConnection({ id: "srv-sse-normal-b", status: "open" });
    const storeB = createServerStore({ connection: connB, screenStorage: storage });
    const connClosed = createFakeServerConnection({ id: "srv-sse-halted-c", status: "closed" });
    const storeClosed = createServerStore({ connection: connClosed, screenStorage: storage });

    const onGlobalReconnect = vi.fn();
    const onServerBReconnect = vi.fn();
    const stopGlobal = subscribeConsoleReconnect(onGlobalReconnect);
    const stopServerB = subscribeServerConsoleReconnect(storeB, onServerBReconnect);

    let unbindActive: (() => void) | null = null;
    try {
      // 1) Initial mount: 0 global reconnect notifications (even after paint)
      connectObjectiveRecordsSse();
      notifySseActiveServerChanged(store, { switched: false });
      await flushNextPaint();
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);

      // 2) Cold first switch A -> open B: existing global listeners fire 1x after paint, while a per-server
      //    listener registered during B's mount/boot (between switch and paint) receives 0 calls on this cold switch,
      //    then receives 1 call on revisit switch.
      unbindActive = bindActiveServerForTest(storeB);
      notifySseActiveServerChanged(storeB, { switched: true });
      ensureServerSseConnected(storeB);
      const onColdMountedStoreB = vi.fn();
      const stopColdMountedStoreB = subscribeConsoleReconnect(onColdMountedStoreB);
      try {
        expect(onGlobalReconnect).toHaveBeenCalledTimes(0);
        await flushNextPaint();
        expect(onGlobalReconnect).toHaveBeenCalledTimes(1);
        expect(onColdMountedStoreB).toHaveBeenCalledTimes(0);
        expect(onServerBReconnect).toHaveBeenCalledTimes(0);

        // Revisit switch B -> A -> B: now already-registered B listener receives 1 call after paint.
        unbindActive();
        unbindActive = bindActiveServerForTest(store);
        notifySseActiveServerChanged(store, { switched: true });
        await flushNextPaint();
        onColdMountedStoreB.mockClear();
        onGlobalReconnect.mockClear();

        unbindActive();
        unbindActive = bindActiveServerForTest(storeB);
        notifySseActiveServerChanged(storeB, { switched: true });
        expect(onColdMountedStoreB).toHaveBeenCalledTimes(0);
        await flushNextPaint();
        expect(onGlobalReconnect).toHaveBeenCalledTimes(1);
        expect(onColdMountedStoreB).toHaveBeenCalledTimes(1);
      } finally {
        stopColdMountedStoreB();
      }

      // 3) Rapid switch B -> A -> B before A paints: A's deferred notification is dropped; only B fires once after paint
      onGlobalReconnect.mockClear();
      unbindActive();
      unbindActive = bindActiveServerForTest(store);
      notifySseActiveServerChanged(store, { switched: true });
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);

      unbindActive();
      unbindActive = bindActiveServerForTest(storeB);
      notifySseActiveServerChanged(storeB, { switched: true });
      await flushNextPaint();
      expect(onGlobalReconnect).toHaveBeenCalledTimes(1);

      // 4) Unmount / cancelPendingSwitchGlobalReconnect before paint cancels pending notification completely
      onGlobalReconnect.mockClear();
      unbindActive();
      unbindActive = bindActiveServerForTest(store);
      notifySseActiveServerChanged(store, { switched: true });
      cancelPendingSwitchGlobalReconnect();
      await flushNextPaint();
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);

      // 5) Background reconnect on inactive B -> return switch to B (open): 0 during bg reconnect, 0 before paint, 1 after paint
      onGlobalReconnect.mockClear();
      mocks.hydrateServerObjectiveRecords.mockClear();
      const streamB = connB.openStreams.get("/api/v1/objectives/events")!;
      streamB.state.set("connecting");
      streamB.state.set("open");
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);
      expect(onServerBReconnect).toHaveBeenCalledTimes(1);
      expect(mocks.hydrateServerObjectiveRecords).toHaveBeenCalledTimes(0);

      unbindActive();
      unbindActive = bindActiveServerForTest(storeB);
      notifySseActiveServerChanged(storeB, { switched: true });
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);
      await flushNextPaint();
      await vi.waitFor(() => expect(mocks.hydrateServerObjectiveRecords).toHaveBeenCalledTimes(1));
      expect(onGlobalReconnect).toHaveBeenCalledTimes(1);
      expect(onServerBReconnect).toHaveBeenCalledTimes(1);

      // 6) Reachability case: inactive B bg-reconnects (needsSnapshotRefreshOnActivate=true), then connection status
      //    transitions to "connecting" while stream stays "open", switch A -> B, then status transitions to "open":
      //    must flush deferred snapshots + observer status + archive + global reconnect via one path (1x, zero skip).
      unbindActive();
      unbindActive = bindActiveServerForTest(store);
      notifySseActiveServerChanged(store, { switched: true });
      await flushNextPaint();
      onGlobalReconnect.mockClear();
      mocks.hydrateServerObjectiveRecords.mockClear();
      mocks.fetchObserverStatus.mockClear();

      streamB.state.set("connecting");
      streamB.state.set("open");
      expect(mocks.hydrateServerObjectiveRecords).toHaveBeenCalledTimes(0);

      // status -> connecting while stream stays open (does NOT set needsReconnectNotify)
      connB.status.set("connecting");
      unbindActive();
      unbindActive = bindActiveServerForTest(storeB);
      notifySseActiveServerChanged(storeB, { switched: true });
      await flushNextPaint();
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);
      expect(mocks.hydrateServerObjectiveRecords).toHaveBeenCalledTimes(0);

      // status -> open flushes deferred snapshots, observer status, and global reconnect once
      connB.status.set("open");
      await vi.waitFor(() => expect(mocks.hydrateServerObjectiveRecords).toHaveBeenCalledTimes(1));
      expect(mocks.fetchObserverStatus).toHaveBeenCalledTimes(1);
      expect(onGlobalReconnect).toHaveBeenCalledTimes(1);

      // 7) Active reconnect remains synchronous (not deferred) and cancels any pending deferred switch notification
      onGlobalReconnect.mockClear();
      notifySseActiveServerChanged(storeB, { switched: true });
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);
      streamB.state.set("connecting");
      streamB.state.set("open");
      expect(onGlobalReconnect).toHaveBeenCalledTimes(1);
      await flushNextPaint();
      expect(onGlobalReconnect).toHaveBeenCalledTimes(1);

      // 8) Mid-frame drop: switching to open B, status drops to "connecting" before paint fires -> promoted to pending and fires 1x on open
      onGlobalReconnect.mockClear();
      notifySseActiveServerChanged(storeB, { switched: true });
      connB.status.set("connecting");
      await flushNextPaint();
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);
      connB.status.set("open");
      expect(onGlobalReconnect).toHaveBeenCalledTimes(1);

      // 9) Switch to halted server C: 0 notifications & 0 stream open while halted, then 1 notification on first open
      onGlobalReconnect.mockClear();
      unbindActive();
      unbindActive = bindActiveServerForTest(storeClosed);
      notifySseActiveServerChanged(storeClosed, { switched: true });
      ensureServerSseConnected(storeClosed);
      await flushNextPaint();
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);
      expect(connClosed.openStreams.size).toBe(0);

      connClosed.status.set("open");
      ensureServerSseConnected(storeClosed);
      expect(onGlobalReconnect).toHaveBeenCalledTimes(1);
      ensureServerSseConnected(storeClosed);
      await flushNextPaint();
      expect(onGlobalReconnect).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      unbindActive?.();
      stopGlobal();
      stopServerB();
      disconnectObjectiveRecordsSse(storeB);
      disconnectObjectiveRecordsSse(storeClosed);
      storeB.dispose();
      storeClosed.dispose();
    }
  });
});
