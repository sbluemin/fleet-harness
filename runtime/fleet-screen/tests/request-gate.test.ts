import { afterEach, describe, expect, it, vi } from "vitest";
import {
  REQUEST_GATE_BACKGROUND_LIMIT,
  REQUEST_GATE_FIRST_PAINT_MAX_MS,
  REQUEST_GATE_FIRST_PAINT_QUIET_MS,
  REQUEST_GATE_TOTAL_BUDGET,
} from "../core/client/src/runtime/request-gate.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import {
  ConnectionClosedError,
  EventStreamLimitError,
  MAX_EVENT_STREAMS_PER_CONNECTION,
  createServerStore,
  createServerStoreRegistry,
  isConnectionClosedError,
} from "../core/client/src/runtime/server-store.js";
import {
  createFakeDeviceStorage,
  createFakeScreenSlots,
  createFakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function okJson(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("RequestGate & ServerStoreRegistry request ordering (M1-가)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("exports the fixed contract constants from request-order.md", () => {
    expect(REQUEST_GATE_TOTAL_BUDGET).toBe(5);
    expect(REQUEST_GATE_BACKGROUND_LIMIT).toBe(2);
    expect(REQUEST_GATE_FIRST_PAINT_QUIET_MS).toBe(150);
    expect(REQUEST_GATE_FIRST_PAINT_MAX_MS).toBe(4_000);
  });

  it("① holds 0 background GET/HEAD and 0 background events() during active first-paint + 150ms quiet window, then opens in order", async () => {
    vi.useFakeTimers();
    const pendingA = new Map<string, Deferred<Response>>();
    const startedLog: string[] = [];

    const connA = createFakeServerConnection({
      id: "srv-a",
      kind: "home",
      onRequest: (path) => {
        startedLog.push(`A:${path}`);
        const d = createDeferred<Response>();
        pendingA.set(path, d);
        return d.promise;
      },
    });
    const connB = createFakeServerConnection({
      id: "srv-b",
      kind: "remote",
      onRequest: (path) => {
        startedLog.push(`B:${path}`);
        return okJson({ server: "B", path });
      },
    });
    const connC = createFakeServerConnection({
      id: "srv-c",
      kind: "remote",
      onRequest: (path) => {
        startedLog.push(`C:${path}`);
        return okJson({ server: "C", path });
      },
    });

    const storage = createScreenStorage({ backend: createFakeDeviceStorage(), coalesceMs: 0 });
    const bundle = createFakeScreenSlots({ connections: [connA, connB, connC], home: connA });
    const registry = createServerStoreRegistry({ connections: bundle.slots.connections, screenStorage: storage });

    const storeA = registry.get("srv-a")!;
    const storeB = registry.get("srv-b")!;
    const storeC = registry.get("srv-c")!;

    expect(registry.activeId.get()).toBe("srv-a");
    expect(registry.requestGate.isFirstPaintActive()).toBe(true);

    // Active server starts first-paint requests; background servers queue GET/HEAD + events().
    const a1 = storeA.request("/api/v1/boot-1");
    const bGet = storeB.request("/api/v1/summary");
    const cHead = storeC.request("/api/v1/ping", { method: "HEAD" });

    const receivedB: string[] = [];
    const streamB = storeB.events("/api/v1/objectives/events");
    streamB.on("snapshot", (data) => receivedB.push(data));
    const streamB2 = storeB.events("/api/v1/agent/events");
    // Stream cap per connection (2) applies even while deferred!
    expect(() => storeB.events("/api/v1/third")).toThrow(EventStreamLimitError);
    expect(MAX_EVENT_STREAMS_PER_CONNECTION).toBe(2);
    // Closing a deferred stream before first-paint ends cancels opening it altogether.
    streamB2.close();

    const streamC = storeC.events("/api/v1/objectives/events");

    // During active in-flight: 0 background requests and 0 background events opened.
    expect(connA.requests.map((r) => r.path)).toEqual(["/api/v1/boot-1"]);
    expect(connB.requests).toHaveLength(0);
    expect(connC.requests).toHaveLength(0);
    expect(connB.openStreams.size).toBe(0);
    expect(connC.openStreams.size).toBe(0);
    expect(streamB.state.get()).toBe("connecting");

    // Active finishes boot-1 -> starts 150ms quiet timer.
    pendingA.get("/api/v1/boot-1")!.resolve(okJson({ ok: true }));
    await a1;

    await vi.advanceTimersByTimeAsync(100);
    expect(connB.requests).toHaveLength(0);
    expect(connC.requests).toHaveLength(0);
    expect(connB.openStreams.size).toBe(0);

    // Another active request arrives before 150ms elapses -> resets quiet timer!
    const a2 = storeA.request("/api/v1/boot-2");
    await vi.advanceTimersByTimeAsync(100);
    expect(connB.requests).toHaveLength(0);
    expect(connC.requests).toHaveLength(0);
    expect(connB.openStreams.size).toBe(0);

    pendingA.get("/api/v1/boot-2")!.resolve(okJson({ ok: true }));
    await a2;

    // 149ms quiet -> still 0 background activity.
    await vi.advanceTimersByTimeAsync(149);
    expect(connB.requests).toHaveLength(0);
    expect(connC.requests).toHaveLength(0);
    expect(connB.openStreams.size).toBe(0);
    expect(connC.openStreams.size).toBe(0);

    // 150ms quiet reached -> first-paint window ends, background events & requests open.
    await vi.advanceTimersByTimeAsync(1);
    expect(registry.requestGate.isFirstPaintActive()).toBe(false);
    await Promise.all([bGet, cHead]);

    expect(connB.requests.map((r) => r.path)).toEqual(["/api/v1/summary"]);
    expect(connC.requests.map((r) => r.path)).toEqual(["/api/v1/ping"]);
    // streamB opened & forwards events/state; cancelled streamB2 never opened!
    expect([...connB.openStreams.keys()]).toEqual(["/api/v1/objectives/events"]);
    expect([...connC.openStreams.keys()]).toEqual(["/api/v1/objectives/events"]);
    expect(streamB.state.get()).toBe("open");
    connB.emitEvent("/api/v1/objectives/events", "snapshot", "payload-1");
    expect(receivedB).toEqual(["payload-1"]);

    streamB.close();
    streamC.close();
    registry.disposeAll();
    storage.dispose();
  });

  it("② caps background concurrency at 2 and total at 5, uses per-server FIFO + cross-server round-robin, and never cancels in-flight back requests", async () => {
    vi.useFakeTimers();
    let inFlightFront = 0;
    let inFlightBack = 0;
    let maxBackConcurrent = 0;
    let maxTotalWhenBackStarts = 0;
    const backStartOrder: string[] = [];
    const deferredByKey = new Map<string, Deferred<Response>>();

    const makeConn = (id: string, kind: "home" | "remote") => createFakeServerConnection({
      id,
      kind,
      onRequest: (path) => {
        const key = `${id}:${path}`;
        const d = createDeferred<Response>();
        deferredByKey.set(key, d);
        if (id === "srv-a") {
          inFlightFront += 1;
          d.promise.finally(() => { inFlightFront -= 1; });
        } else {
          backStartOrder.push(key);
          inFlightBack += 1;
          maxBackConcurrent = Math.max(maxBackConcurrent, inFlightBack);
          maxTotalWhenBackStarts = Math.max(maxTotalWhenBackStarts, inFlightFront + inFlightBack);
          d.promise.finally(() => { inFlightBack -= 1; });
        }
        return d.promise;
      },
    });

    const connA = makeConn("srv-a", "home");
    const connB = makeConn("srv-b", "remote");
    const connC = makeConn("srv-c", "remote");
    const storage = createScreenStorage({ backend: createFakeDeviceStorage(), coalesceMs: 0 });
    const bundle = createFakeScreenSlots({ connections: [connA, connB, connC], home: connA });
    const registry = createServerStoreRegistry({ connections: bundle.slots.connections, screenStorage: storage });

    const storeA = registry.get("srv-a")!;
    const storeB = registry.get("srv-b")!;
    const storeC = registry.get("srv-c")!;

    // Queue 3 GETs on B and 3 GETs on C while first-paint is active, then end the 150ms quiet window.
    const b1 = storeB.request("/b1");
    const b2 = storeB.request("/b2");
    const b3 = storeB.request("/b3");
    const c1 = storeC.request("/c1");
    const c2 = storeC.request("/c2");
    const c3 = storeC.request("/c3");

    expect(backStartOrder).toEqual([]);
    await vi.advanceTimersByTimeAsync(REQUEST_GATE_FIRST_PAINT_QUIET_MS);
    expect(registry.requestGate.isFirstPaintActive()).toBe(false);

    // Starts at most 2 background requests: round-robin picks B:/b1 and C:/c1 (neither server starves the other)!
    expect(backStartOrder).toEqual(["srv-b:/b1", "srv-c:/c1"]);
    expect(inFlightBack).toBe(2);

    // Burst 4 front requests on active A -> total is now 4 + 2 = 6; already-started back requests are NOT aborted!
    const aReqs = [
      storeA.request("/a1"),
      storeA.request("/a2"),
      storeA.request("/a3"),
      storeA.request("/a4"),
    ];
    expect(inFlightFront).toBe(4);
    expect(connB.requests[0]!.init?.signal?.aborted).toBe(false);
    expect(connC.requests[0]!.init?.signal?.aborted).toBe(false);

    // Finishing B:/b1 leaves total = 4 + 1 = 5 -> STILL at total budget 5, so NO new back request may start!
    deferredByKey.get("srv-b:/b1")!.resolve(okJson({ ok: 1 }));
    await b1;
    expect(backStartOrder).toEqual(["srv-b:/b1", "srv-c:/c1"]);

    // Finishing C:/c1 leaves total = 4 + 0 = 4 < 5 -> exactly ONE new back request starts (B:/b2, round-robin)!
    deferredByKey.get("srv-c:/c1")!.resolve(okJson({ ok: 1 }));
    await c1;
    expect(backStartOrder).toEqual(["srv-b:/b1", "srv-c:/c1", "srv-b:/b2"]);
    expect(inFlightFront + inFlightBack).toBe(5);

    // Finish all 4 front requests -> C:/c2 starts (2nd back slot opens).
    for (const p of ["/a1", "/a2", "/a3", "/a4"]) {
      deferredByKey.get(`srv-a:${p}`)!.resolve(okJson({ ok: 1 }));
    }
    await Promise.all(aReqs);
    expect(backStartOrder).toEqual(["srv-b:/b1", "srv-c:/c1", "srv-b:/b2", "srv-c:/c2"]);

    // Drain remaining B:/b2 -> B:/b3, C:/c2 -> C:/c3.
    deferredByKey.get("srv-b:/b2")!.resolve(okJson({ ok: 1 }));
    await b2;
    expect(backStartOrder).toEqual(["srv-b:/b1", "srv-c:/c1", "srv-b:/b2", "srv-c:/c2", "srv-b:/b3"]);

    deferredByKey.get("srv-c:/c2")!.resolve(okJson({ ok: 1 }));
    await c2;
    expect(backStartOrder).toEqual([
      "srv-b:/b1",
      "srv-c:/c1",
      "srv-b:/b2",
      "srv-c:/c2",
      "srv-b:/b3",
      "srv-c:/c3",
    ]);

    deferredByKey.get("srv-b:/b3")!.resolve(okJson({ ok: 1 }));
    deferredByKey.get("srv-c:/c3")!.resolve(okJson({ ok: 1 }));
    await Promise.all([b3, c3]);

    expect(maxBackConcurrent).toBeLessThanOrEqual(REQUEST_GATE_BACKGROUND_LIMIT);
    expect(maxTotalWhenBackStarts).toBeLessThanOrEqual(REQUEST_GATE_TOTAL_BUDGET);

    registry.disposeAll();
    storage.dispose();
  });

  it("③ promotes the newly selected server's queued requests and deferred events immediately in FIFO order and pauses others", async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    const pending = new Map<string, Deferred<Response>>();

    const makeConn = (id: string, kind: "home" | "remote") => createFakeServerConnection({
      id,
      kind,
      onRequest: (path) => {
        order.push(`${id}:${path}`);
        const d = createDeferred<Response>();
        pending.set(`${id}:${path}`, d);
        return d.promise;
      },
    });

    const connA = makeConn("srv-a", "home");
    const connB = makeConn("srv-b", "remote");
    const connC = makeConn("srv-c", "remote");
    const storage = createScreenStorage({ backend: createFakeDeviceStorage(), coalesceMs: 0 });
    const bundle = createFakeScreenSlots({ connections: [connA, connB, connC], home: connA });
    const registry = createServerStoreRegistry({ connections: bundle.slots.connections, screenStorage: storage });

    const storeA = registry.get("srv-a")!;
    const storeB = registry.get("srv-b")!;
    const storeC = registry.get("srv-c")!;

    // During A's first-paint window, B and C enqueue GETs + events.
    const a1 = storeA.request("/a1");
    const b1 = storeB.request("/b1");
    const b2 = storeB.request("/b2");
    const b3 = storeB.request("/b3");
    const c1 = storeC.request("/c1");
    const streamB = storeB.events("/api/v1/objectives/events");
    const streamC = storeC.events("/api/v1/objectives/events");

    expect(order).toEqual(["srv-a:/a1"]);
    expect(connB.openStreams.size).toBe(0);
    expect(connC.openStreams.size).toBe(0);

    // Switch active server to B -> ALL of B's queued requests + deferred stream launch immediately in FIFO order!
    registry.select("srv-b");
    expect(registry.requestGate.isFirstPaintActive()).toBe(true);
    expect(order).toEqual(["srv-a:/a1", "srv-b:/b1", "srv-b:/b2", "srv-b:/b3"]);
    expect(connB.openStreams.has("/api/v1/objectives/events")).toBe(true);
    // C and newly queued A requests stay held during B's fresh first-paint window.
    const a2 = storeA.request("/a2");
    expect(connC.requests).toHaveLength(0);
    expect(connC.openStreams.size).toBe(0);
    expect(order).not.toContain("srv-a:/a2");

    // Settle A:/a1 and B's promoted requests -> 150ms quiet after B finishes unlocks C and A:/a2.
    pending.get("srv-a:/a1")!.resolve(okJson({ ok: 1 }));
    pending.get("srv-b:/b1")!.resolve(okJson({ ok: 1 }));
    pending.get("srv-b:/b2")!.resolve(okJson({ ok: 1 }));
    pending.get("srv-b:/b3")!.resolve(okJson({ ok: 1 }));
    await Promise.all([a1, b1, b2, b3]);

    await vi.advanceTimersByTimeAsync(149);
    expect(connC.requests).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);

    expect(connC.openStreams.has("/api/v1/objectives/events")).toBe(true);
    expect(order).toContain("srv-c:/c1");
    expect(order).toContain("srv-a:/a2");
    pending.get("srv-c:/c1")!.resolve(okJson({ ok: 1 }));
    pending.get("srv-a:/a2")!.resolve(okJson({ ok: 1 }));
    await Promise.all([c1, a2]);

    streamB.close();
    streamC.close();
    registry.disposeAll();
    storage.dispose();
  });

  it("④ ends the first-paint window unconditionally at 4,000ms even if an active request hangs", async () => {
    vi.useFakeTimers();
    const hanging = createDeferred<Response>();

    const connA = createFakeServerConnection({
      id: "srv-a",
      kind: "home",
      onRequest: () => hanging.promise,
    });
    const connB = createFakeServerConnection({ id: "srv-b", kind: "remote" });

    const storage = createScreenStorage({ backend: createFakeDeviceStorage(), coalesceMs: 0 });
    const bundle = createFakeScreenSlots({ connections: [connA, connB], home: connA });
    const registry = createServerStoreRegistry({ connections: bundle.slots.connections, screenStorage: storage });

    const aHang = registry.get("srv-a")!.request("/api/v1/hang");
    const bGet = registry.get("srv-b")!.request("/api/v1/summary");
    const bStream = registry.get("srv-b")!.events("/api/v1/objectives/events");

    await vi.advanceTimersByTimeAsync(REQUEST_GATE_FIRST_PAINT_MAX_MS - 1);
    expect(registry.requestGate.isFirstPaintActive()).toBe(true);
    expect(connB.requests).toHaveLength(0);
    expect(connB.openStreams.size).toBe(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(registry.requestGate.isFirstPaintActive()).toBe(false);
    await bGet;
    expect(connB.requests.map((r) => r.path)).toEqual(["/api/v1/summary"]);
    expect(connB.openStreams.has("/api/v1/objectives/events")).toBe(true);

    hanging.resolve(okJson({ ok: true }));
    await aHang;
    bStream.close();
    registry.disposeAll();
    storage.dispose();
  });

  it("⑤ dispatches non-GET/HEAD mutations and sockets immediately on any server even during first-paint", async () => {
    vi.useFakeTimers();
    const pendingA = createDeferred<Response>();
    const connA = createFakeServerConnection({ id: "srv-a", kind: "home", onRequest: () => pendingA.promise });
    const connB = createFakeServerConnection({ id: "srv-b", kind: "remote" });

    const storage = createScreenStorage({ backend: createFakeDeviceStorage(), coalesceMs: 0 });
    const bundle = createFakeScreenSlots({ connections: [connA, connB], home: connA });
    const registry = createServerStoreRegistry({ connections: bundle.slots.connections, screenStorage: storage });

    const storeA = registry.get("srv-a")!;
    const storeB = registry.get("srv-b")!;

    const aBoot = storeA.request("/api/v1/boot");
    const bQueuedGet = storeB.request("/api/v1/summary");
    const bPost = storeB.request("/api/v1/action", { method: "POST" });
    const bPatch = storeB.request("/api/v1/item", { method: "patch" });
    const bDelete = storeB.request("/api/v1/item", { method: "DELETE" });
    const bSocket = storeB.socket("chat", { objectiveId: "obj-1" });

    await Promise.all([bPost, bPatch, bDelete, bSocket]);
    // Mutations & sockets bypassed the gate immediately while B's GET remained queued.
    expect(connB.requests.map((r) => `${r.init?.method}:${r.path}`)).toEqual([
      "POST:/api/v1/action",
      "patch:/api/v1/item",
      "DELETE:/api/v1/item",
    ]);
    expect(connB.sockets).toHaveLength(1);

    pendingA.resolve(okJson({ ok: true }));
    await aBoot;
    await vi.advanceTimersByTimeAsync(REQUEST_GATE_FIRST_PAINT_QUIET_MS);
    await bQueuedGet;
    expect(connB.requests.map((r) => r.path)).toContain("/api/v1/summary");

    registry.disposeAll();
    storage.dispose();
  });

  it("⑥ rejects aborted queued requests with AbortError and closed/removed server queues with ConnectionClosedError without hitting the connection", async () => {
    vi.useFakeTimers();
    const pendingA = createDeferred<Response>();
    const connA = createFakeServerConnection({ id: "srv-a", kind: "home", onRequest: () => pendingA.promise });
    const connB = createFakeServerConnection({ id: "srv-b", kind: "remote" });
    const connC = createFakeServerConnection({ id: "srv-c", kind: "remote" });

    const storage = createScreenStorage({ backend: createFakeDeviceStorage(), coalesceMs: 0 });
    const bundle = createFakeScreenSlots({ connections: [connA, connB, connC], home: connA });
    const registry = createServerStoreRegistry({ connections: bundle.slots.connections, screenStorage: storage });

    const aBoot = registry.get("srv-a")!.request("/api/v1/boot");
    const storeB = registry.get("srv-b")!;
    const storeC = registry.get("srv-c")!;

    // 1) Caller aborts signal while queued -> AbortError, connection never called.
    const abortCtrl = new AbortController();
    const bAborted = storeB.request("/api/v1/aborted", { signal: abortCtrl.signal });
    const bStillQueued = storeB.request("/api/v1/closed-next");
    abortCtrl.abort();
    await expect(bAborted).rejects.toMatchObject({ name: "AbortError" });
    expect(connB.requests).toHaveLength(0);

    // 2) Server B becomes closed while queued -> ConnectionClosedError, connection never called.
    connB.status.set("closed");
    let closedErr: unknown = null;
    try { await bStillQueued; } catch (error) { closedErr = error; }
    expect(isConnectionClosedError(closedErr)).toBe(true);
    expect(closedErr).toBeInstanceOf(ConnectionClosedError);
    expect(connB.requests).toHaveLength(0);

    // 3) Server C removed from connections.all while requests & deferred stream queued -> cleaned up without touching connection.
    const cQueued = storeC.request("/api/v1/forgotten");
    const cStream = storeC.events("/api/v1/objectives/events");
    bundle.connections.all.set([connA, connB]);

    let forgottenErr: unknown = null;
    try { await cQueued; } catch (error) { forgottenErr = error; }
    expect(isConnectionClosedError(forgottenErr)).toBe(true);
    expect(cStream.state.get()).toBe("closed");
    expect(connC.requests).toHaveLength(0);
    expect(connC.openStreams.size).toBe(0);

    pendingA.resolve(okJson({ ok: true }));
    await aBoot;
    registry.disposeAll();
    storage.dispose();
  });

  it("⑦ single-server invariance: dispatches requests and events synchronously with 0ms delay and identical order vs ungated store", async () => {
    vi.useFakeTimers();

    const runBurst = async (gated: boolean) => {
      const dispatchLog: Array<{ readonly t: number; readonly kind: string; readonly label: string }> = [];
      const conn = createFakeServerConnection({
        id: "srv-solo",
        kind: "home",
        onRequest: (path, init) => {
          dispatchLog.push({ t: Date.now(), kind: "http", label: `${init?.method ?? "GET"}:${path}` });
          return okJson({ path });
        },
      });
      const origEvents = conn.events.bind(conn);
      conn.events = (path: string) => {
        dispatchLog.push({ t: Date.now(), kind: "sse", label: path });
        return origEvents(path);
      };

      const storage = createScreenStorage({ backend: createFakeDeviceStorage(), coalesceMs: 0 });
      const bundle = createFakeScreenSlots({ connections: [conn], home: conn });
      const registry = gated
        ? createServerStoreRegistry({ connections: bundle.slots.connections, screenStorage: storage })
        : null;
      const store = gated
        ? registry!.getActive()!
        : createServerStore({ connection: conn, screenStorage: storage });

      const startTime = Date.now();
      const s1 = store.events("/api/v1/objectives/events");
      const reqs = [
        store.request("/api/v1/settings/global"),
        store.request("/api/v1/objectives/records"),
        store.request("/api/v1/objectives/records/archive"),
        store.request("/api/v1/commodore/list"),
        store.request("/api/v1/status"),
        store.request("/api/v1/updates/progress"),
        store.request("/api/v1/updates/release-notes?locale=ko"),
        store.request("/api/v1/ping", { method: "HEAD" }),
        store.request("/api/v1/action", { method: "POST" }),
      ];

      // All 10 dispatches (1 SSE + 9 HTTP, well above total budget 5!) happened SYNCHRONOUSLY before awaiting or advancing timers.
      expect(dispatchLog).toHaveLength(10);
      expect(dispatchLog.every((entry) => entry.t === startTime)).toBe(true);

      await Promise.all(reqs);
      s1.close();
      if (registry) registry.disposeAll();
      else store.dispose();
      storage.dispose();
      return dispatchLog;
    };

    const ungated = await runBurst(false);
    const gated = await runBurst(true);
    expect(gated).toEqual(ungated);
  });
});
