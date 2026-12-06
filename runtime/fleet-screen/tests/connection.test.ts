import { API_CONTRACT_MAJOR, API_CONTRACT_PATH } from "@fleet-console/protocol/api/contract";
import { describe, expect, it, vi } from "vitest";

import {
  ConnectionHaltedError,
  createConnection,
  createSocketOpenError,
  createTransportError,
  REQUIRED_API_MINOR,
  type JoinCause,
  type JoinOutcome,
} from "../connection/index.js";
import { createSingleFlightJoinQueue } from "../connection/create-connection.js";
import {
  createFakeConnectionTimers,
  createFakeConnectionTransport,
  createFakeTransportSocket,
  createJsonResponse,
  DEFAULT_CONNECTION_TEST_CONTRACT,
  flushMicrotasks,
} from "../connection/testing.js";
import type { SlotValue } from "../slots/index.js";

function staticSlot<T>(value: T): SlotValue<T> {
  return { get: () => value, subscribe: () => () => undefined };
}

function defaultOptions(
  timers: ReturnType<typeof createFakeConnectionTimers>,
  overrides: Partial<Parameters<typeof createConnection>[1]> = {},
): Parameters<typeof createConnection>[1] {
  return {
    id: "srv-remote",
    kind: "remote",
    label: staticSlot("Remote Box"),
    detail: staticSlot(null),
    mark: staticSlot({ letters: "RB", tone: "teal" }),
    reconnect: { baseMs: 1_000, maxMs: 5_000 },
    timers: timers.timers,
    ...overrides,
  };
}

describe("createConnection (contract sections 5, 6.1, 7.1, 7.2)", () => {
  it("opens remote connections with join('open') then GET /api/v1/contract, preserves display slots, and delegates mediaUrl verbatim", async () => {
    const timers = createFakeConnectionTimers();
    const order: string[] = [];
    const transport = createFakeConnectionTransport({
      onJoin: (cause) => {
        order.push(`join:${cause}`);
        return { kind: "joined", access: "monitoring" };
      },
      onRequest: (path) => {
        order.push(`request:${path}`);
        if (path === API_CONTRACT_PATH) return createJsonResponse(DEFAULT_CONNECTION_TEST_CONTRACT);
        if (path === "/api/v1/status") return createJsonResponse({ name: "Renamed On Server", version: "1.324.0" });
        return createJsonResponse({ ok: true });
      },
      mediaUrl: (path) => `/s/srv-remote${path}`,
    });

    const conn = createConnection(transport, defaultOptions(timers));
    expect(conn.status.get()).toBe("connecting");
    expect(conn.access.get()).toBeNull();
    expect(conn.label.get()).toBe("Remote Box");
    expect(conn.detail.get()).toBeNull();
    expect(conn.mark.get()).toEqual({ letters: "RB", tone: "teal" });

    await flushMicrotasks();
    expect(order).toEqual(["join:open", `request:${API_CONTRACT_PATH}`]);
    expect(conn.status.get()).toBe("open");
    expect(conn.access.get()).toBe("monitoring");
    expect(conn.contract.get()).toEqual(DEFAULT_CONNECTION_TEST_CONTRACT);

    // Reading /api/v1/status never mutates the runtime-owned label slot in shared code.
    const statusRes = await conn.request("/api/v1/status");
    expect(statusRes.status).toBe(200);
    expect(conn.label.get()).toBe("Remote Box");

    expect(conn.mediaUrl("/api/v1/avatars/a.png")).toBe("/s/srv-remote/api/v1/avatars/a.png");
    expect(transport.mediaUrlCalls).toEqual(["/api/v1/avatars/a.png"]);
    expect(() => conn.mediaUrl("https://other.example/api/v1/a")).toThrow();
    expect(() => conn.mediaUrl("/not-contract")).toThrow();
    conn.dispose();
  });

  it("opens home connections (join === null) directly with access='full' and never joins on 401", async () => {
    const timers = createFakeConnectionTimers();
    const transport = createFakeConnectionTransport({ home: true });

    const conn = createConnection(transport, defaultOptions(timers, { id: "home", kind: "home" }));
    expect(conn.access.get()).toBe("full");

    await flushMicrotasks();
    expect(conn.status.get()).toBe("open");
    expect(transport.requests.map((r) => r.path)).toEqual([API_CONTRACT_PATH]);

    transport.enqueueRequestFor("/api/v1/objectives/records", createJsonResponse({ error: "unauthorized" }, 401));
    const res = await conn.request("/api/v1/objectives/records");
    expect(res.status).toBe(401);
    expect(transport.joins).toHaveLength(0);
    expect(conn.status.get()).toBe("open");
    conn.dispose();
  });

  it("keeps access null when join returns access=null and marks 404 contract as incompatible with zero streams or sockets afterwards", async () => {
    const timers = createFakeConnectionTimers();
    const transport = createFakeConnectionTransport({
      onJoin: () => ({ kind: "joined", access: null }),
      onRequest: (path) => {
        if (path === API_CONTRACT_PATH) return new Response(null, { status: 404 });
        return createJsonResponse({ ok: true });
      },
    });

    const conn = createConnection(transport, defaultOptions(timers));
    // Stream requested during connecting must not open before contract succeeds.
    const earlyStream = conn.events("/api/v1/objectives/events");
    expect(transport.eventStreams).toHaveLength(0);

    await flushMicrotasks();
    expect(conn.access.get()).toBeNull();
    expect(conn.status.get()).toBe("incompatible");
    expect(conn.contract.get()).toBeNull();
    expect(earlyStream.state.get()).toBe("connecting");
    expect(transport.eventStreams).toHaveLength(0);

    const requestCountAtIncompat = transport.requests.length;
    const blockedStream = conn.events("/api/v1/agent/events");
    expect(blockedStream.state.get()).toBe("connecting");
    expect(transport.eventStreams).toHaveLength(0);

    await expect(conn.socket("chat", { objectiveId: "obj-1" })).rejects.toMatchObject({
      name: "SocketOpenError",
      kind: "unavailable",
      code: "incompatible",
    });
    expect(transport.socketCalls).toHaveLength(0);

    await expect(conn.request("/api/v1/status")).rejects.toBeInstanceOf(ConnectionHaltedError);
    expect(transport.requests.length).toBe(requestCountAtIncompat);
    conn.dispose();
  });

  it("marks major or requiredMinor mismatch as incompatible", async () => {
    const timers = createFakeConnectionTimers();
    const transport = createFakeConnectionTransport({
      home: true,
      onRequest: () => createJsonResponse({
        ...DEFAULT_CONNECTION_TEST_CONTRACT,
        contract: { major: API_CONTRACT_MAJOR, minor: 1 },
      }),
    });

    const conn = createConnection(transport, defaultOptions(timers, { id: "home", kind: "home", requiredMinor: 2 }));
    await flushMicrotasks();
    expect(conn.status.get()).toBe("incompatible");
    expect(conn.contract.get()?.contract).toEqual({ major: API_CONTRACT_MAJOR, minor: 1 });
    conn.dispose();

    expect(REQUIRED_API_MINOR).toBe(0);

    // A version 1 server answers discovery but only upgrades the retired socket URL.
    const oldTransport = createFakeConnectionTransport({
      onRequest: () => createJsonResponse({ ...DEFAULT_CONNECTION_TEST_CONTRACT, contract: { major: 1, minor: 0 } }),
    });
    const oldConn = createConnection(oldTransport, defaultOptions(timers));
    await flushMicrotasks();
    expect(oldConn.status.get()).toBe("incompatible");
    await expect(oldConn.socket("chat", { objectiveId: "obj-1" })).rejects.toMatchObject({ code: "incompatible" });
    expect(oldTransport.socketCalls).toHaveLength(0);
    oldConn.dispose();

    const futureTransport = createFakeConnectionTransport({
      home: true,
      onRequest: () => createJsonResponse({
        ...DEFAULT_CONNECTION_TEST_CONTRACT,
        contract: { major: API_CONTRACT_MAJOR + 1, minor: 0 },
      }),
    });
    const futureConn = createConnection(futureTransport, defaultOptions(timers, { id: "home", kind: "home" }));
    await flushMicrotasks();
    expect(futureConn.status.get()).toBe("incompatible");
    futureConn.dispose();

    // Non-contract 200 (e.g. proxy/captive-portal HTML) is treated as unreachable (reconnecting), not incompatible.
    const htmlTransport = createFakeConnectionTransport({
      home: true,
      onRequest: () => new Response("<html><body>Proxy Sign-In</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    });
    const htmlConn = createConnection(htmlTransport, defaultOptions(timers, { id: "home", kind: "home" }));
    await flushMicrotasks();
    expect(htmlConn.status.get()).toBe("reconnecting");
    expect(htmlConn.contract.get()).toBeNull();
    expect(timers.pendingCount()).toBe(1);
    htmlConn.dispose();
  });

  it("coalesces concurrent unreasoned 401s into one silent join('session-lost') without changing open status", async () => {
    const timers = createFakeConnectionTimers();
    let sessionAlive = true;
    const transport = createFakeConnectionTransport({
      onJoin: () => {
        sessionAlive = true;
        return { kind: "joined", access: "full" };
      },
      onRequest: (path) => {
        if (path === API_CONTRACT_PATH) return createJsonResponse(DEFAULT_CONNECTION_TEST_CONTRACT);
        if (!sessionAlive) return createJsonResponse({ error: "unauthorized" }, 401);
        return createJsonResponse({ path });
      },
    });

    const conn = createConnection(transport, defaultOptions(timers));
    await flushMicrotasks();
    expect(conn.status.get()).toBe("open");
    expect(transport.joins).toEqual([{ cause: "open" }]);

    const transitions: string[] = [];
    conn.status.subscribe(() => transitions.push(conn.status.get()));

    sessionAlive = false;
    const [a, b, c] = await Promise.all([
      conn.request("/api/v1/objectives/records"),
      conn.request("/api/v1/theaters"),
      conn.request("/api/v1/settings"),
    ]);

    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect(transport.joins).toEqual([{ cause: "open" }, { cause: "session-lost" }]);
    expect(transitions).toEqual([]);
    expect(conn.status.get()).toBe("open");
    conn.dispose();
  });

  it("does not join a second time when a 401 immediately follows a join, moving to reconnecting instead", async () => {
    const timers = createFakeConnectionTimers();
    const transport = createFakeConnectionTransport();
    const conn = createConnection(transport, defaultOptions(timers));
    await flushMicrotasks();
    expect(conn.status.get()).toBe("open");

    // First attempt gets unreasoned 401 → 1 join → replay STILL gets unreasoned 401 → no 2nd join, reconnecting.
    transport.enqueueRequestFor("/api/v1/objectives/records", createJsonResponse({ error: "unauthorized" }, 401));
    transport.enqueueRequestFor("/api/v1/objectives/records", createJsonResponse({ error: "unauthorized" }, 401));

    const res = await conn.request("/api/v1/objectives/records");
    expect(res.status).toBe(401);
    expect(transport.joins).toEqual([{ cause: "open" }, { cause: "session-lost" }]);
    expect(conn.status.get()).toBe("reconnecting");
    expect(timers.pendingCount()).toBe(1);
    conn.dispose();

    // Also on initial open: join('open') succeeds → immediate contract 401 without reason → no 2nd join, reconnecting.
    const transport2 = createFakeConnectionTransport();
    transport2.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse({ error: "unauthorized" }, 401));
    const conn2 = createConnection(transport2, defaultOptions(timers));
    await flushMicrotasks();
    expect(transport2.joins).toEqual([{ cause: "open" }]);
    expect(conn2.status.get()).toBe("reconnecting");
    conn2.dispose();
  });

  it("closes on any 401 carrying a reason, sets closedFlag(true), and halts all streams and sockets without joining", async () => {
    const timers = createFakeConnectionTimers();
    for (const reason of ["reclaimed", "superseded", "custom_future_reason"]) {
      const transport = createFakeConnectionTransport();
      const conn = createConnection(transport, defaultOptions(timers));
      await flushMicrotasks();
      expect(conn.status.get()).toBe("open");

      const stream = conn.events("/api/v1/objectives/events");
      transport.eventStreams[0]?.emitOpen();
      const openedSocket = await conn.socket("chat", { objectiveId: "obj-1" });
      expect(openedSocket.socket.readyState).toBe(1);

      const joinsBefore = transport.joins.length;
      transport.enqueueRequestFor("/api/v1/objectives/records", createJsonResponse({ error: "unauthorized", reason }, 401));
      const res = await conn.request("/api/v1/objectives/records");

      expect(res.status).toBe(401);
      expect(conn.status.get()).toBe("closed");
      expect(transport.joins.length).toBe(joinsBefore);
      expect(transport.closedFlag.value).toBe(true);
      expect(transport.closedFlag.writes).toEqual([true]);
      expect(stream.state.get()).toBe("connecting");
      expect(transport.openEventStreams()).toHaveLength(0);
      expect(openedSocket.socket.readyState).toBe(3);
      conn.dispose();
    }
  });

  it("starts immediately closed with zero requests and zero joins when closedFlag is true, and recovers only via reopen() with join('reopen')", async () => {
    const timers = createFakeConnectionTimers();
    const transport = createFakeConnectionTransport({ initialClosed: true });

    const conn = createConnection(transport, defaultOptions(timers));
    await flushMicrotasks();

    expect(conn.status.get()).toBe("closed");
    expect(transport.closedFlag.getCalls).toBe(1);
    expect(transport.requests).toHaveLength(0);
    expect(transport.joins).toHaveLength(0);

    await expect(conn.request("/api/v1/status")).rejects.toBeInstanceOf(ConnectionHaltedError);
    const closedTimeStream = conn.events("/api/v1/objectives/events");
    expect(closedTimeStream.state.get()).toBe("connecting");
    closedTimeStream.close();
    await expect(conn.socket("chat", { objectiveId: "obj-1" })).rejects.toMatchObject({
      kind: "unavailable",
      code: "closed",
    });
    expect(transport.requests).toHaveLength(0);
    expect(transport.joins).toHaveLength(0);
    expect(transport.eventStreams).toHaveLength(0);
    expect(transport.socketCalls).toHaveLength(0);

    // Failed reopen join must NOT call closedFlag.set(false), and retry must still use cause="reopen".
    transport.enqueueJoin({ kind: "unreachable", retryAfterMs: 2_000 });
    transport.enqueueJoin({ kind: "joined", access: "full" });

    const transitions: string[] = [];
    conn.status.subscribe(() => transitions.push(conn.status.get()));

    conn.reopen();
    expect(conn.status.get()).toBe("connecting");
    await flushMicrotasks();

    expect(conn.status.get()).toBe("reconnecting");
    expect(transport.joins).toEqual([{ cause: "reopen" }]);
    expect(transport.closedFlag.writes).toEqual([]);
    expect(timers.pendingDelays()).toEqual([2_000]);

    await timers.advanceBy(2_000);
    expect(transport.joins).toEqual([{ cause: "reopen" }, { cause: "reopen" }]);
    expect(transport.closedFlag.writes).toEqual([false]);
    expect(transport.closedFlag.value).toBe(false);
    expect(conn.status.get()).toBe("open");
    expect(conn.access.get()).toBe("full");
    expect(transitions).toEqual(["connecting", "reconnecting", "open"]);

    // Subsequent automatic rejoin uses "session-lost", not "reopen".
    transport.enqueueRequestFor("/api/v1/objectives/records", createJsonResponse({ error: "unauthorized" }, 401));
    transport.enqueueRequestFor("/api/v1/objectives/records", createJsonResponse({ ok: true }, 200));
    const afterReopen = await conn.request("/api/v1/objectives/records");
    expect(afterReopen.status).toBe(200);
    expect(transport.joins).toEqual([{ cause: "reopen" }, { cause: "reopen" }, { cause: "session-lost" }]);

    // reopen() is a no-op when not closed.
    conn.reopen();
    expect(conn.status.get()).toBe("open");
    conn.dispose();
  });

  it("handles join returning ended as closed with closedFlag.set(true)", async () => {
    const timers = createFakeConnectionTimers();
    const transport = createFakeConnectionTransport({
      onJoin: () => ({ kind: "ended", reason: "reclaimed" }),
    });

    const conn = createConnection(transport, defaultOptions(timers));
    await flushMicrotasks();
    expect(conn.status.get()).toBe("closed");
    expect(transport.closedFlag.writes).toEqual([true]);
    conn.dispose();
  });

  it("transitions to unauthorized on all three pairing-needed paths and ignores caller-aborted requests", async () => {
    const timers = createFakeConnectionTimers();

    // Path 1: join returns { kind: "pairing-needed" } (401/403 on join or cert mismatch on join).
    const t1 = createFakeConnectionTransport({
      onJoin: () => ({ kind: "pairing-needed" }),
    });
    const c1 = createConnection(t1, defaultOptions(timers));
    await flushMicrotasks();
    expect(c1.status.get()).toBe("unauthorized");
    expect(t1.closedFlag.writes).toEqual([]);
    c1.dispose();

    // Path 2: GET /api/v1/contract rejects with TransportError("pairing-needed").
    const t2 = createFakeConnectionTransport({
      onRequest: () => {
        throw createTransportError("pairing-needed", "fingerprint mismatch");
      },
    });
    const c2 = createConnection(t2, defaultOptions(timers));
    await flushMicrotasks();
    expect(c2.status.get()).toBe("unauthorized");
    c2.dispose();

    // Path 3: normal conn.request rejects with TransportError("pairing-needed") (cert mismatch or missing credential).
    const t3 = createFakeConnectionTransport();
    const c3 = createConnection(t3, defaultOptions(timers));
    await flushMicrotasks();
    expect(c3.status.get()).toBe("open");

    const stream = c3.events("/api/v1/objectives/events");
    t3.eventStreams[0]?.emitOpen();

    // Caller-aborted fetch must not mark the connection as reconnecting or schedule any retry timer.
    const ac = new AbortController();
    ac.abort();
    t3.enqueueRequestFor("/api/v1/objectives/records", () => {
      throw new DOMException("Aborted", "AbortError");
    });
    await expect(c3.request("/api/v1/objectives/records", { signal: ac.signal })).rejects.toThrow();
    expect(c3.status.get()).toBe("open");
    expect(timers.pendingCount()).toBe(0);

    t3.enqueueRequestFor("/api/v1/objectives/records", () => {
      throw createTransportError("pairing-needed", "no credential");
    });
    await expect(c3.request("/api/v1/objectives/records")).rejects.toMatchObject({ transport: "pairing-needed" });
    expect(c3.status.get()).toBe("unauthorized");
    expect(stream.state.get()).toBe("connecting");
    expect(t3.openEventStreams()).toHaveLength(0);

    // paired() recovers from unauthorized through connecting → join('open') → contract → open, and is a no-op elsewhere.
    const pairedTransitions: string[] = [];
    c3.status.subscribe(() => pairedTransitions.push(c3.status.get()));
    c3.paired();
    expect(c3.status.get()).toBe("connecting");
    await flushMicrotasks();
    expect(c3.status.get()).toBe("open");
    expect(pairedTransitions).toEqual(["connecting", "open"]);
    expect(t3.joins).toEqual([{ cause: "open" }, { cause: "open" }]);

    // paired() is a no-op when already open (and also when closed).
    c3.paired();
    await flushMicrotasks();
    expect(t3.joins).toEqual([{ cause: "open" }, { cause: "open" }]);
    c3.dispose();

    const tClosedPaired = createFakeConnectionTransport({ initialClosed: true });
    const cClosedPaired = createConnection(tClosedPaired, defaultOptions(timers));
    cClosedPaired.paired();
    await flushMicrotasks();
    expect(cClosedPaired.status.get()).toBe("closed");
    expect(tClosedPaired.joins).toHaveLength(0);
    cClosedPaired.dispose();
  });

  it("respects Retry-After from 429/503 on both join and contract probes, overriding reconnect bounds", async () => {
    const timers = createFakeConnectionTimers();
    const transport = createFakeConnectionTransport();
    // retryAfterMs (7_500) exceeds maxMs (5_000) and must win over both bounds.
    transport.enqueueJoin({ kind: "unreachable", retryAfterMs: 7_500 });
    transport.enqueueJoin({ kind: "joined", access: "full" });
    transport.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse({ error: "busy" }, 503, { "retry-after": "4" }));
    transport.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse(DEFAULT_CONNECTION_TEST_CONTRACT, 200));

    const conn = createConnection(transport, defaultOptions(timers, { reconnect: { baseMs: 1_000, maxMs: 5_000 } }));
    await flushMicrotasks();
    expect(conn.status.get()).toBe("reconnecting");
    expect(timers.pendingDelays()).toEqual([7_500]);

    await timers.advanceBy(7_499);
    expect(transport.joins).toHaveLength(1);
    expect(conn.status.get()).toBe("reconnecting");

    await timers.advanceBy(1);
    // Join succeeded, then contract returned 503 with Retry-After: 4 → 4_000ms timer.
    expect(transport.joins).toHaveLength(2);
    expect(conn.status.get()).toBe("reconnecting");
    expect(timers.pendingDelays()).toEqual([4_000]);

    await timers.advanceBy(4_000);
    expect(conn.status.get()).toBe("open");
    expect(timers.pendingCount()).toBe(0);
    conn.dispose();

    // Also test non-TransportError rejection → unreachable + exponential backoff capped at maxMs.
    const tBackoff = createFakeConnectionTransport({
      home: true,
      onRequest: () => {
        throw new Error("socket hang up");
      },
    });
    const cBackoff = createConnection(
      tBackoff,
      defaultOptions(timers, { id: "home", kind: "home", reconnect: { baseMs: 1_000, maxMs: 3_000 } }),
    );
    await flushMicrotasks();
    expect(cBackoff.status.get()).toBe("reconnecting");
    expect(timers.pendingDelays()).toEqual([1_000]);

    await timers.advanceBy(1_000);
    expect(timers.pendingDelays()).toEqual([2_000]);

    await timers.advanceBy(2_000);
    expect(timers.pendingDelays()).toEqual([3_000]);

    await timers.advanceBy(3_000);
    expect(timers.pendingDelays()).toEqual([3_000]);
    cBackoff.dispose();
  });

  it("passes 403 monitoring_read_only through unchanged without joining or changing status", async () => {
    const timers = createFakeConnectionTimers();
    const transport = createFakeConnectionTransport({
      onJoin: () => ({ kind: "joined", access: "monitoring" }),
    });
    const conn = createConnection(transport, defaultOptions(timers));
    await flushMicrotasks();
    expect(conn.status.get()).toBe("open");
    expect(conn.access.get()).toBe("monitoring");

    transport.enqueueRequestFor("/api/v1/settings", createJsonResponse({ error: "monitoring_read_only" }, 403));
    const res = await conn.request("/api/v1/settings", { method: "PUT", body: "{}" });
    expect(res.status).toBe(403);
    expect(conn.status.get()).toBe("open");
    expect(transport.joins).toHaveLength(1);

    transport.enqueueSocket(() => {
      throw createSocketOpenError("refused", "monitoring_read_only");
    });
    await expect(conn.socket("chat", { objectiveId: "obj-1" })).rejects.toMatchObject({
      kind: "refused",
      code: "monitoring_read_only",
    });
    expect(conn.status.get()).toBe("open");
    expect(transport.socketCalls).toHaveLength(1);
    expect(transport.joins).toHaveLength(1);
    conn.dispose();
  });

  it("coalesces simultaneous drops of two event streams into one GET /api/v1/contract probe, ignores SSE control:reclaimed, and delivers pre-setter onopen", async () => {
    const timers = createFakeConnectionTimers();
    let contractProbes = 0;
    const transport = createFakeConnectionTransport({
      home: true,
      onRequest: (path) => {
        if (path === API_CONTRACT_PATH) {
          contractProbes += 1;
          return createJsonResponse(DEFAULT_CONNECTION_TEST_CONTRACT);
        }
        return createJsonResponse({ ok: true });
      },
    });

    const conn = createConnection(transport, defaultOptions(timers, { id: "home", kind: "home" }));
    await flushMicrotasks();
    expect(contractProbes).toBe(1);

    const stream1 = conn.events("/api/v1/objectives/events");
    const stream2 = conn.events("/api/v1/agent/events");
    expect(transport.eventStreams).toHaveLength(2);

    const received: string[] = [];
    stream1.on("objective:changed", (data) => received.push(data));
    transport.eventStreams[0]?.emitOpen();
    transport.eventStreams[1]?.emitOpen();
    expect(stream1.state.get()).toBe("open");
    expect(stream2.state.get()).toBe("open");

    // SSE control:reclaimed must never change connection status (section 7.1).
    transport.eventStreams[0]?.emitEvent("control:reclaimed", "{\"reason\":\"reclaimed\"}");
    expect(conn.status.get()).toBe("open");

    // Both streams drop at the same time → both close upstream immediately and share ONE contract probe.
    transport.eventStreams[0]?.emitError();
    transport.eventStreams[1]?.emitError();
    expect(transport.eventStreams[0]?.closed).toBe(true);
    expect(transport.eventStreams[1]?.closed).toBe(true);
    expect(stream1.state.get()).toBe("connecting");
    expect(stream2.state.get()).toBe("connecting");

    await flushMicrotasks();
    expect(contractProbes).toBe(2);

    await timers.advanceBy(1_000);
    expect(transport.eventStreams).toHaveLength(4);
    transport.eventStreams[2]?.emitOpen();
    transport.eventStreams[3]?.emitOpen();
    expect(stream1.state.get()).toBe("open");
    expect(stream2.state.get()).toBe("open");

    transport.eventStreams[2]?.emitEvent("objective:changed", "{\"id\":\"obj-2\"}");
    expect(received).toEqual(["{\"id\":\"obj-2\"}"]);

    stream1.close();
    stream1.close();
    expect(transport.eventStreams[2]?.closed).toBe(true);
    expect(stream1.state.get()).toBe("closed");
    conn.dispose();

    // Remote drop probe receiving unreasoned 401 on GET /api/v1/contract → join('session-lost') → 200 → reopens.
    // Also verify pre-setter onopen delivery and stream registered during `connecting`.
    const remoteTransport = createFakeConnectionTransport();
    const rawOpenEvents = remoteTransport.openEvents.bind(remoteTransport);
    remoteTransport.openEvents = (path: string) => {
      const s = rawOpenEvents(path);
      // Fire open synchronously before createConnection assigns `onopen`.
      (s as unknown as { emitOpen(): void }).emitOpen();
      return s;
    };
    const remoteConn = createConnection(remoteTransport, defaultOptions(timers));
    const deferredStream = remoteConn.events("/api/v1/objectives/events");
    expect(remoteTransport.eventStreams).toHaveLength(0);

    await flushMicrotasks();
    expect(remoteConn.status.get()).toBe("open");
    expect(remoteTransport.eventStreams).toHaveLength(1);
    expect(deferredStream.state.get()).toBe("open");

    remoteTransport.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse({ error: "unauthorized" }, 401));
    remoteTransport.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse(DEFAULT_CONNECTION_TEST_CONTRACT, 200));
    remoteTransport.eventStreams[0]?.emitError();
    await flushMicrotasks();
    expect(remoteTransport.joins).toEqual([{ cause: "open" }, { cause: "session-lost" }]);
    expect(remoteConn.status.get()).toBe("open");

    await timers.advanceBy(1_000);
    expect(remoteTransport.eventStreams).toHaveLength(2);
    expect(deferredStream.state.get()).toBe("open");
    remoteConn.dispose();

    // Pre-setter onerror (failure before `onerror` is assigned) must still fire once when assigned.
    const preErrTransport = createFakeConnectionTransport({ home: true });
    const baseOpen = preErrTransport.openEvents.bind(preErrTransport);
    let failFirst = true;
    preErrTransport.openEvents = (path: string) => {
      const s = baseOpen(path);
      if (failFirst) {
        failFirst = false;
        (s as unknown as { emitError(): void }).emitError();
      }
      return s;
    };
    const preErrConn = createConnection(preErrTransport, defaultOptions(timers, { id: "home", kind: "home" }));
    await flushMicrotasks();
    const preErrStream = preErrConn.events("/api/v1/objectives/events");
    expect(preErrTransport.eventStreams[0]?.closed).toBe(true);
    expect(preErrStream.state.get()).toBe("connecting");
    await flushMicrotasks();
    await timers.advanceBy(1_000);
    expect(preErrTransport.eventStreams).toHaveLength(2);
    preErrConn.dispose();
  });

  it("retries socket open once after ticket 401 (contract + join('session-lost')), passes persistent failure through, and never wraps the socket", async () => {
    const timers = createFakeConnectionTimers();
    const transport = createFakeConnectionTransport();
    const conn = createConnection(transport, defaultOptions(timers));
    await flushMicrotasks();
    expect(conn.status.get()).toBe("open");

    // Case 1: Ticket 401 → contract 401 → join('session-lost') → contract 200 → single retry succeeds.
    const expectedSocket = createFakeTransportSocket();
    transport.enqueueSocket(() => {
      throw createSocketOpenError("unreachable", "unauthorized");
    });
    transport.enqueueSocket(() => ({
      socket: expectedSocket,
      grant: { role: "control", cli: "claude", commodoreId: "c1", theaterId: "t1" },
    }));
    transport.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse({ error: "unauthorized" }, 401));
    transport.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse(DEFAULT_CONNECTION_TEST_CONTRACT, 200));

    const opened = await conn.socket("chat", { objectiveId: "obj-1" });
    // Shared layer does not wrap the transport's socket object.
    expect(opened.socket).toBe(expectedSocket);
    expect(opened.grant).toEqual({ role: "control", cli: "claude", commodoreId: "c1", theaterId: "t1" });
    expect(transport.socketCalls).toHaveLength(2);
    expect(transport.joins).toEqual([{ cause: "open" }, { cause: "session-lost" }]);

    // Case 2: Retry STILL gets ticket 401 → no 3rd attempt; error passes to screen.
    transport.enqueueSocket(() => {
      throw createSocketOpenError("unreachable", "unauthorized");
    });
    transport.enqueueSocket(() => {
      throw createSocketOpenError("unreachable", "unauthorized");
    });
    await expect(conn.socket("chat", { objectiveId: "obj-2" })).rejects.toMatchObject({
      kind: "unreachable",
      code: "unauthorized",
    });
    expect(transport.socketCalls).toHaveLength(4);

    // Case 3: Ticket not sent (cert mismatch / missing credential) reported as unreachable+unauthorized,
    // followed by contract TransportError("pairing-needed") → unauthorized, unavailable, NO retry.
    const tUnsent = createFakeConnectionTransport();
    const cUnsent = createConnection(tUnsent, defaultOptions(timers));
    await flushMicrotasks();
    tUnsent.enqueueSocket(() => {
      throw createSocketOpenError("unreachable", "unauthorized");
    });
    tUnsent.enqueueRequestFor(API_CONTRACT_PATH, () => {
      throw createTransportError("pairing-needed", "fingerprint mismatch");
    });
    await expect(cUnsent.socket("chat", { objectiveId: "obj-1" })).rejects.toMatchObject({
      kind: "unavailable",
      code: "unauthorized",
    });
    expect(cUnsent.status.get()).toBe("unauthorized");
    expect(tUnsent.socketCalls).toHaveLength(1);
    cUnsent.dispose();

    // Case 4: Ticket 401 followed by contract 401 reason=reclaimed → closed, unavailable, NO retry.
    transport.enqueueSocket(() => {
      throw createSocketOpenError("unreachable", "unauthorized");
    });
    transport.enqueueRequestFor(
      API_CONTRACT_PATH,
      createJsonResponse({ error: "unauthorized", reason: "reclaimed" }, 401),
    );
    await expect(conn.socket("chat", { objectiveId: "obj-3" })).rejects.toMatchObject({
      kind: "unavailable",
      code: "closed",
    });
    expect(conn.status.get()).toBe("closed");
    expect(transport.socketCalls).toHaveLength(5);
    expect(expectedSocket.readyState).toBe(3);
    conn.dispose();
  });

  it("probes GET /api/v1/contract on an unreachable request before changing status and recovers early when a request succeeds while reconnecting", async () => {
    const timers = createFakeConnectionTimers();
    const transport = createFakeConnectionTransport({ home: true });
    const conn = createConnection(transport, defaultOptions(timers, { id: "home", kind: "home" }));
    await flushMicrotasks();
    expect(conn.status.get()).toBe("open");

    // 1. One request fails unreachable, but coalesced contract probe answers 200 → never flashes reconnecting.
    const transitions: string[] = [];
    conn.status.subscribe(() => transitions.push(conn.status.get()));

    transport.enqueueRequestFor("/api/v1/upload", () => {
      throw createTransportError("unreachable", "reset by peer");
    });
    transport.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse(DEFAULT_CONNECTION_TEST_CONTRACT, 200));

    await expect(conn.request("/api/v1/upload")).rejects.toMatchObject({ transport: "unreachable" });
    await flushMicrotasks();
    expect(transitions).toEqual([]);
    expect(conn.status.get()).toBe("open");
    expect(timers.pendingCount()).toBe(0);

    // 2. Request fails unreachable AND follow-up contract probe fails unreachable → transitions to reconnecting.
    transport.enqueueRequestFor("/api/v1/upload", () => {
      throw createTransportError("unreachable", "offline");
    });
    transport.enqueueRequestFor(API_CONTRACT_PATH, () => {
      throw createTransportError("unreachable", "offline");
    });

    await expect(conn.request("/api/v1/upload")).rejects.toMatchObject({ transport: "unreachable" });
    await flushMicrotasks();
    expect(transitions).toEqual(["reconnecting"]);
    expect(conn.status.get()).toBe("reconnecting");
    expect(timers.pendingCount()).toBe(1);

    // 3. While reconnecting, a non-401 HTTP answer triggers immediate recovery without waiting out the backoff timer.
    transport.enqueueRequestFor("/api/v1/status", createJsonResponse({ ok: true }, 200));
    transport.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse(DEFAULT_CONNECTION_TEST_CONTRACT, 200));
    const res = await conn.request("/api/v1/status");
    expect(res.status).toBe(200);
    await flushMicrotasks();
    expect(conn.status.get()).toBe("open");
    expect(timers.pendingCount()).toBe(0);
    conn.dispose();
  });

  it("handles wake() in reconnecting, open, and all three halted states", async () => {
    const timers = createFakeConnectionTimers();

    // 1. reconnecting: wake cancels backoff timer and retries immediately.
    const tRecon = createFakeConnectionTransport();
    tRecon.enqueueJoin({ kind: "unreachable", retryAfterMs: 30_000 });
    tRecon.enqueueJoin({ kind: "joined", access: "full" });
    const cRecon = createConnection(tRecon, defaultOptions(timers));
    await flushMicrotasks();
    expect(cRecon.status.get()).toBe("reconnecting");
    expect(timers.pendingDelays()).toEqual([30_000]);

    cRecon.wake("online");
    await flushMicrotasks();
    expect(cRecon.status.get()).toBe("open");
    expect(timers.pendingCount()).toBe(0);

    // 2. open: wake probes contract once and recycles open streams (back-to-back resume + online coalesce).
    const stream = cRecon.events("/api/v1/objectives/events");
    tRecon.eventStreams[0]?.emitOpen();
    expect(stream.state.get()).toBe("open");
    const contractBefore = tRecon.requests.filter((r) => r.path === API_CONTRACT_PATH).length;

    cRecon.wake("resume");
    cRecon.wake("online");
    expect(tRecon.eventStreams[0]?.closed).toBe(true);
    await flushMicrotasks();
    const contractAfter = tRecon.requests.filter((r) => r.path === API_CONTRACT_PATH).length;
    expect(contractAfter).toBe(contractBefore + 1);
    expect(tRecon.eventStreams).toHaveLength(2);
    tRecon.eventStreams[1]?.emitOpen();
    expect(stream.state.get()).toBe("open");
    cRecon.dispose();

    // 3. closed and unauthorized: wake is a strict no-op.
    const tClosed = createFakeConnectionTransport({ initialClosed: true });
    const cClosed = createConnection(tClosed, defaultOptions(timers));
    cClosed.wake("online");
    cClosed.wake("resume");
    await flushMicrotasks();
    expect(tClosed.requests).toHaveLength(0);
    expect(tClosed.joins).toHaveLength(0);
    cClosed.dispose();

    const tUnauth = createFakeConnectionTransport({ onJoin: () => ({ kind: "pairing-needed" }) });
    const cUnauth = createConnection(tUnauth, defaultOptions(timers));
    await flushMicrotasks();
    expect(cUnauth.status.get()).toBe("unauthorized");
    cUnauth.wake("online");
    await flushMicrotasks();
    expect(tUnauth.joins).toHaveLength(1);
    expect(tUnauth.requests).toHaveLength(0);
    cUnauth.dispose();
  });

  it("re-checks incompatible on wake() and reopen() across 200, unreasoned 401, persistent 404, and unreachable without timers", async () => {
    const timers = createFakeConnectionTimers();

    // 1. wake() on incompatible → server updated (200 compatible) → opens from start (join('open') + contract) → open.
    const tWake200 = createFakeConnectionTransport();
    tWake200.enqueueJoin({ kind: "joined", access: null });
    tWake200.enqueueRequestFor(API_CONTRACT_PATH, new Response(null, { status: 404 }));
    const cWake200 = createConnection(tWake200, defaultOptions(timers));
    await flushMicrotasks();
    expect(cWake200.status.get()).toBe("incompatible");
    expect(cWake200.access.get()).toBeNull();

    tWake200.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse(DEFAULT_CONNECTION_TEST_CONTRACT, 200));
    tWake200.enqueueJoin({ kind: "joined", access: "full" });
    tWake200.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse(DEFAULT_CONNECTION_TEST_CONTRACT, 200));
    cWake200.wake("online");
    await flushMicrotasks();
    expect(cWake200.status.get()).toBe("open");
    expect(cWake200.access.get()).toBe("full");
    expect(tWake200.joins).toEqual([{ cause: "open" }, { cause: "open" }]);
    cWake200.dispose();

    // 2. wake() on incompatible → server updated & restarted (unreasoned 401) → opens from start → open.
    const tWake401 = createFakeConnectionTransport();
    tWake401.enqueueJoin({ kind: "joined", access: null });
    tWake401.enqueueRequestFor(API_CONTRACT_PATH, new Response(null, { status: 404 }));
    const cWake401 = createConnection(tWake401, defaultOptions(timers));
    await flushMicrotasks();
    expect(cWake401.status.get()).toBe("incompatible");

    tWake401.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse({ error: "unauthorized" }, 401));
    tWake401.enqueueJoin({ kind: "joined", access: "monitoring" });
    tWake401.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse(DEFAULT_CONNECTION_TEST_CONTRACT, 200));
    cWake401.wake("resume");
    await flushMicrotasks();
    expect(cWake401.status.get()).toBe("open");
    expect(cWake401.access.get()).toBe("monitoring");
    expect(tWake401.joins).toEqual([{ cause: "open" }, { cause: "open" }]);
    cWake401.dispose();

    // 3. reopen() on incompatible → server updated (200 compatible) → open (home server opens in 1 contract request).
    const tReopen200 = createFakeConnectionTransport({ home: true });
    tReopen200.enqueueRequestFor(API_CONTRACT_PATH, new Response(null, { status: 404 }));
    const cReopen200 = createConnection(tReopen200, defaultOptions(timers, { id: "home", kind: "home" }));
    await flushMicrotasks();
    expect(cReopen200.status.get()).toBe("incompatible");

    tReopen200.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse(DEFAULT_CONNECTION_TEST_CONTRACT, 200));
    cReopen200.reopen();
    await flushMicrotasks();
    expect(cReopen200.status.get()).toBe("open");
    expect(tReopen200.requests.filter((r) => r.path === API_CONTRACT_PATH)).toHaveLength(2);
    cReopen200.dispose();

    // 4. reopen() on incompatible → server updated & restarted (unreasoned 401) → join('open') → contract → open.
    const tReopen401 = createFakeConnectionTransport();
    tReopen401.enqueueJoin({ kind: "joined", access: null });
    tReopen401.enqueueRequestFor(API_CONTRACT_PATH, new Response(null, { status: 404 }));
    const cReopen401 = createConnection(tReopen401, defaultOptions(timers));
    await flushMicrotasks();
    expect(cReopen401.status.get()).toBe("incompatible");

    tReopen401.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse({ error: "unauthorized" }, 401));
    tReopen401.enqueueJoin({ kind: "joined", access: "full" });
    tReopen401.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse(DEFAULT_CONNECTION_TEST_CONTRACT, 200));
    cReopen401.reopen();
    await flushMicrotasks();
    expect(cReopen401.status.get()).toBe("open");
    expect(cReopen401.access.get()).toBe("full");
    expect(tReopen401.joins).toEqual([{ cause: "open" }, { cause: "open" }]);
    cReopen401.dispose();

    // 5. Still 404 → stays incompatible with exactly one probe per event, 0 timers; unreachable → stays incompatible, 0 timers.
    const tStay = createFakeConnectionTransport({ home: true });
    tStay.enqueueRequestFor(API_CONTRACT_PATH, new Response(null, { status: 404 }));
    const cStay = createConnection(tStay, defaultOptions(timers, { id: "home", kind: "home" }));
    await flushMicrotasks();
    expect(cStay.status.get()).toBe("incompatible");
    expect(tStay.requests).toHaveLength(1);

    tStay.enqueueRequestFor(API_CONTRACT_PATH, new Response(null, { status: 404 }));
    cStay.wake("resume");
    await flushMicrotasks();
    expect(cStay.status.get()).toBe("incompatible");
    expect(tStay.requests).toHaveLength(2);
    expect(timers.pendingCount()).toBe(0);

    tStay.enqueueRequestFor(API_CONTRACT_PATH, () => {
      throw createTransportError("unreachable", "offline");
    });
    cStay.reopen();
    await flushMicrotasks();
    expect(cStay.status.get()).toBe("incompatible");
    expect(tStay.requests).toHaveLength(3);
    expect(timers.pendingCount()).toBe(0);

    // 6. pairing-needed on incompatible re-check → unauthorized; 401 with reason → closed.
    tStay.enqueueRequestFor(API_CONTRACT_PATH, () => {
      throw createTransportError("pairing-needed", "cert changed");
    });
    cStay.wake("online");
    await flushMicrotasks();
    expect(cStay.status.get()).toBe("unauthorized");
    cStay.dispose();

    const tStayClosed = createFakeConnectionTransport();
    tStayClosed.enqueueJoin({ kind: "joined", access: null });
    tStayClosed.enqueueRequestFor(API_CONTRACT_PATH, new Response(null, { status: 404 }));
    const cStayClosed = createConnection(tStayClosed, defaultOptions(timers));
    await flushMicrotasks();
    expect(cStayClosed.status.get()).toBe("incompatible");

    tStayClosed.enqueueRequestFor(
      API_CONTRACT_PATH,
      createJsonResponse({ error: "unauthorized", reason: "reclaimed" }, 401),
    );
    cStayClosed.reopen();
    await flushMicrotasks();
    expect(cStayClosed.status.get()).toBe("closed");
    expect(tStayClosed.closedFlag.value).toBe(true);
    cStayClosed.dispose();
  });

  it("does not coalesce open/reopen onto an in-flight join with a different cause and never runs concurrent joins", async () => {
    function createOverlapTrackingTransport() {
      let activeJoins = 0;
      let overlaps = 0;
      const queuedSteps: Array<(cause: JoinCause) => JoinOutcome | Promise<JoinOutcome>> = [];
      const transport = createFakeConnectionTransport({
        async onJoin(cause) {
          activeJoins += 1;
          if (activeJoins > 1) overlaps += 1;
          try {
            const next = queuedSteps.shift();
            if (next) return await next(cause);
            return { kind: "joined", access: "full" };
          } finally {
            activeJoins -= 1;
          }
        },
      });
      return {
        transport,
        enqueueStep(step: (cause: JoinCause) => JoinOutcome | Promise<JoinOutcome>) {
          queuedSteps.push(step);
        },
        getOverlaps: () => overlaps,
        getActiveJoins: () => activeJoins,
      };
    }

    // 1. Held session-lost join → reasoned 401 (closed) → reopen() → held join resolves unreachable
    //    → reopen join runs next (never overlapping), then closedFlag.set(false) + contract → open.
    const timers = createFakeConnectionTimers();
    const case1 = createOverlapTrackingTransport();
    const conn1 = createConnection(case1.transport, defaultOptions(timers));
    await flushMicrotasks();
    expect(conn1.status.get()).toBe("open");
    expect(case1.transport.joins.map((j) => j.cause)).toEqual(["open"]);

    let releaseHeldJoin1!: (outcome: JoinOutcome) => void;
    case1.enqueueStep(() => new Promise<JoinOutcome>((resolve) => {
      releaseHeldJoin1 = resolve;
    }));
    case1.transport.enqueueRequestFor("/api/v1/status", createJsonResponse({ error: "unauthorized" }, 401));
    const req1 = conn1.request("/api/v1/status");
    await flushMicrotasks();
    expect(case1.transport.joins.map((j) => j.cause)).toEqual(["open", "session-lost"]);
    expect(case1.getActiveJoins()).toBe(1);

    // Reasoned 401 closes the connection while session-lost is still in flight.
    case1.transport.enqueueRequestFor(
      "/api/v1/objectives",
      createJsonResponse({ error: "unauthorized", reason: "reclaimed" }, 401),
    );
    await conn1.request("/api/v1/objectives");
    expect(conn1.status.get()).toBe("closed");
    expect(case1.transport.closedFlag.writes).toEqual([true]);

    // Person clicks reopen while session-lost is still in flight: must wait, never overlap.
    const contractCountBeforeReopen1 = case1.transport.requests.filter((r) => r.path === API_CONTRACT_PATH).length;
    conn1.reopen();
    await flushMicrotasks();
    expect(conn1.status.get()).toBe("connecting");
    expect(case1.transport.joins.map((j) => j.cause)).toEqual(["open", "session-lost"]);
    expect(case1.getOverlaps()).toBe(0);

    // Held session-lost ends unreachable: must NOT overwrite reopen cause; reopen join runs next.
    releaseHeldJoin1({ kind: "unreachable", retryAfterMs: null });
    await flushMicrotasks();
    await req1;
    expect(case1.transport.joins.map((j) => j.cause)).toEqual(["open", "session-lost", "reopen"]);
    expect(case1.transport.closedFlag.writes).toEqual([true, false]);
    expect(case1.transport.requests.filter((r) => r.path === API_CONTRACT_PATH).length).toBe(
      contractCountBeforeReopen1 + 1,
    );
    expect(conn1.status.get()).toBe("open");
    expect(case1.getOverlaps()).toBe(0);
    conn1.dispose();

    // 2. Same order, except held session-lost join resolves joined:
    //    must NOT lift closedFlag on session-lost; reopen join still runs and lifts closedFlag only after.
    const case2 = createOverlapTrackingTransport();
    const conn2 = createConnection(case2.transport, defaultOptions(timers));
    await flushMicrotasks();
    expect(conn2.status.get()).toBe("open");

    let releaseHeldJoin2!: (outcome: JoinOutcome) => void;
    let releaseReopenJoin2!: (outcome: JoinOutcome) => void;
    case2.enqueueStep(() => new Promise<JoinOutcome>((resolve) => {
      releaseHeldJoin2 = resolve;
    }));
    case2.enqueueStep(() => new Promise<JoinOutcome>((resolve) => {
      releaseReopenJoin2 = resolve;
    }));
    case2.transport.enqueueRequestFor("/api/v1/status", createJsonResponse({ error: "unauthorized" }, 401));
    const req2 = conn2.request("/api/v1/status");
    await flushMicrotasks();
    expect(case2.transport.joins.map((j) => j.cause)).toEqual(["open", "session-lost"]);

    case2.transport.enqueueRequestFor(
      "/api/v1/objectives",
      createJsonResponse({ error: "unauthorized", reason: "reclaimed" }, 401),
    );
    await conn2.request("/api/v1/objectives");
    expect(conn2.status.get()).toBe("closed");
    expect(case2.transport.closedFlag.writes).toEqual([true]);

    conn2.reopen();
    await flushMicrotasks();
    expect(conn2.status.get()).toBe("connecting");

    // Held session-lost resolves joined: closedFlag MUST remain true until reopen itself joins.
    releaseHeldJoin2({ kind: "joined", access: "full" });
    await flushMicrotasks();
    await req2;
    expect(case2.transport.joins.map((j) => j.cause)).toEqual(["open", "session-lost", "reopen"]);
    expect(case2.transport.closedFlag.writes).toEqual([true]);
    expect(conn2.status.get()).toBe("connecting");
    expect(case2.getOverlaps()).toBe(0);

    releaseReopenJoin2({ kind: "joined", access: "monitoring" });
    await flushMicrotasks();
    expect(case2.transport.closedFlag.writes).toEqual([true, false]);
    expect(conn2.access.get()).toBe("monitoring");
    expect(conn2.status.get()).toBe("open");
    expect(case2.getOverlaps()).toBe(0);
    conn2.dispose();

    // 3. Same rule for "open" after paired(): held session-lost join → unauthorized → paired()
    //    → waits for held join, then sends fresh "open" join (zero overlap).
    const case3 = createOverlapTrackingTransport();
    const conn3 = createConnection(case3.transport, defaultOptions(timers));
    await flushMicrotasks();
    expect(conn3.status.get()).toBe("open");

    let releaseHeldJoin3!: (outcome: JoinOutcome) => void;
    case3.enqueueStep(() => new Promise<JoinOutcome>((resolve) => {
      releaseHeldJoin3 = resolve;
    }));
    case3.transport.enqueueRequestFor("/api/v1/status", createJsonResponse({ error: "unauthorized" }, 401));
    const req3 = conn3.request("/api/v1/status");
    await flushMicrotasks();
    expect(case3.transport.joins.map((j) => j.cause)).toEqual(["open", "session-lost"]);

    case3.transport.enqueueRequestFor("/api/v1/objectives", () => {
      throw createTransportError("pairing-needed", "unpaired");
    });
    await expect(conn3.request("/api/v1/objectives")).rejects.toThrow();
    expect(conn3.status.get()).toBe("unauthorized");

    conn3.paired();
    await flushMicrotasks();
    expect(conn3.status.get()).toBe("connecting");
    expect(case3.transport.joins.map((j) => j.cause)).toEqual(["open", "session-lost"]);

    // Even if the stale session-lost ends pairing-needed, the fresh paired() open join still runs.
    releaseHeldJoin3({ kind: "pairing-needed" });
    await flushMicrotasks();
    await req3;
    expect(case3.transport.joins.map((j) => j.cause)).toEqual(["open", "session-lost", "open"]);
    expect(conn3.status.get()).toBe("open");
    expect(case3.getOverlaps()).toBe(0);
    conn3.dispose();

    // 4. Reverse direction: a session-lost 401 during an in-flight "reopen" join coalesces onto it,
    //    and if that "reopen" join ends unreachable, the retry still uses "reopen" (never downgraded).
    const case4 = createOverlapTrackingTransport();
    case4.transport.closedFlag.set(true);
    // Use a transport created already closed so reopen() initiates the in-flight reopen join.
    const case4Closed = createFakeConnectionTransport({
      initialClosed: true,
      async onJoin(cause) {
        return await case4.transport.join!(cause);
      },
    });
    const conn4 = createConnection(case4Closed, defaultOptions(timers, { reconnect: { baseMs: 1_000, maxMs: 4_000 } }));
    expect(conn4.status.get()).toBe("closed");

    let releaseReopen4!: (outcome: JoinOutcome) => void;
    case4.enqueueStep(() => new Promise<JoinOutcome>((resolve) => {
      releaseReopen4 = resolve;
    }));
    conn4.reopen();
    await flushMicrotasks();
    expect(conn4.status.get()).toBe("connecting");
    expect(case4Closed.joins.map((j) => j.cause)).toEqual(["reopen"]);

    // Request 401 arrives while reopen is in flight: rides on the active reopen join (no extra join).
    case4Closed.enqueueRequestFor("/api/v1/status", createJsonResponse({ error: "unauthorized" }, 401));
    const req4 = conn4.request("/api/v1/status");
    await flushMicrotasks();
    expect(case4Closed.joins.map((j) => j.cause)).toEqual(["reopen"]);

    releaseReopen4({ kind: "unreachable", retryAfterMs: null });
    await flushMicrotasks();
    await req4;
    expect(conn4.status.get()).toBe("reconnecting");
    expect(case4Closed.closedFlag.writes).toEqual([]);

    // Timer retry must still send "reopen", lifting closedFlag only once it succeeds.
    await timers.advanceBy(1_000);
    expect(case4Closed.joins.map((j) => j.cause)).toEqual(["reopen", "reopen"]);
    expect(case4Closed.closedFlag.writes).toEqual([false]);
    expect(conn4.status.get()).toBe("open");
    expect(case4.getOverlaps()).toBe(0);
    conn4.dispose();
  });

  it("keeps event streams alive across halted states (closed, unauthorized, incompatible) and closes them only on stream.close() or dispose()", async () => {
    const timers = createFakeConnectionTimers();

    // 1. closed → reopen → open (both pre-halt stream and stream created while closed)
    const tClosed = createFakeConnectionTransport();
    const cClosed = createConnection(tClosed, defaultOptions(timers));
    await flushMicrotasks();
    expect(cClosed.status.get()).toBe("open");

    const receivedBeforeClosed: string[] = [];
    const preStream = cClosed.events("/api/v1/objectives/events");
    preStream.on("objective:changed", (data) => receivedBeforeClosed.push(data));
    tClosed.eventStreams[0]?.emitOpen();
    expect(preStream.state.get()).toBe("open");
    tClosed.eventStreams[0]?.emitEvent("objective:changed", "{\"seq\":1}");
    expect(receivedBeforeClosed).toEqual(["{\"seq\":1}"]);

    // Enter closed via reasoned 401: upstream transport closes (0 open), stream stays "connecting" (not "closed").
    tClosed.enqueueRequestFor(
      "/api/v1/status",
      createJsonResponse({ error: "unauthorized", reason: "reclaimed" }, 401),
    );
    await cClosed.request("/api/v1/status");
    expect(cClosed.status.get()).toBe("closed");
    expect(preStream.state.get()).toBe("connecting");
    expect(tClosed.openEventStreams()).toHaveLength(0);

    // Stream created while halted also stays live ("connecting") with 0 upstream opens until `open`.
    const receivedDuringClosed: string[] = [];
    const haltedStream = cClosed.events("/api/v1/agent/events");
    haltedStream.on("agent:chunk", (data) => receivedDuringClosed.push(data));
    expect(haltedStream.state.get()).toBe("connecting");
    expect(tClosed.openEventStreams()).toHaveLength(0);

    // A stream explicitly closed by caller while halted stays permanently closed even after reopen.
    const callerClosedStream = cClosed.events("/api/v1/objectives/events");
    callerClosedStream.close();
    expect(callerClosedStream.state.get()).toBe("closed");

    cClosed.reopen();
    await flushMicrotasks();
    expect(cClosed.status.get()).toBe("open");
    expect(tClosed.openEventStreams()).toHaveLength(2);
    const [reopenedPre, openedHalted] = tClosed.openEventStreams();
    reopenedPre?.emitOpen();
    openedHalted?.emitOpen();
    expect(preStream.state.get()).toBe("open");
    expect(haltedStream.state.get()).toBe("open");
    expect(callerClosedStream.state.get()).toBe("closed");

    reopenedPre?.emitEvent("objective:changed", "{\"seq\":2}");
    openedHalted?.emitEvent("agent:chunk", "{\"seq\":10}");
    expect(receivedBeforeClosed).toEqual(["{\"seq\":1}", "{\"seq\":2}"]);
    expect(receivedDuringClosed).toEqual(["{\"seq\":10}"]);
    cClosed.dispose();
    expect(preStream.state.get()).toBe("closed");
    expect(haltedStream.state.get()).toBe("closed");

    // 2. unauthorized → paired() → open
    const tUnauth = createFakeConnectionTransport();
    const cUnauth = createConnection(tUnauth, defaultOptions(timers));
    await flushMicrotasks();

    const unauthEvents: string[] = [];
    const unauthStream = cUnauth.events("/api/v1/objectives/events");
    unauthStream.on("objective:changed", (data) => unauthEvents.push(data));
    tUnauth.eventStreams[0]?.emitOpen();

    tUnauth.enqueueRequestFor("/api/v1/status", () => {
      throw createTransportError("pairing-needed", "unpaired");
    });
    await expect(cUnauth.request("/api/v1/status")).rejects.toThrow();
    expect(cUnauth.status.get()).toBe("unauthorized");
    expect(unauthStream.state.get()).toBe("connecting");
    expect(tUnauth.openEventStreams()).toHaveLength(0);

    const unauthLateEvents: string[] = [];
    const unauthLateStream = cUnauth.events("/api/v1/agent/events");
    unauthLateStream.on("agent:chunk", (data) => unauthLateEvents.push(data));
    expect(unauthLateStream.state.get()).toBe("connecting");
    expect(tUnauth.openEventStreams()).toHaveLength(0);

    cUnauth.paired();
    await flushMicrotasks();
    expect(cUnauth.status.get()).toBe("open");
    expect(tUnauth.openEventStreams()).toHaveLength(2);
    for (const s of tUnauth.openEventStreams()) s.emitOpen();
    tUnauth.openEventStreams()[0]?.emitEvent("objective:changed", "{\"after\":\"paired\"}");
    tUnauth.openEventStreams()[1]?.emitEvent("agent:chunk", "{\"after\":\"paired\"}");
    expect(unauthEvents).toEqual(["{\"after\":\"paired\"}"]);
    expect(unauthLateEvents).toEqual(["{\"after\":\"paired\"}"]);
    cUnauth.dispose();

    // 3. incompatible → wake() → open (stream opened before incompatible AND stream created while incompatible)
    const tIncompat = createFakeConnectionTransport({ home: true });
    tIncompat.enqueueRequestFor(API_CONTRACT_PATH, new Response(null, { status: 404 }));
    const cIncompat = createConnection(tIncompat, defaultOptions(timers, { id: "home", kind: "home" }));
    const earlyIncompatEvents: string[] = [];
    const earlyIncompatStream = cIncompat.events("/api/v1/objectives/events");
    earlyIncompatStream.on("objective:changed", (data) => earlyIncompatEvents.push(data));
    await flushMicrotasks();
    expect(cIncompat.status.get()).toBe("incompatible");
    expect(earlyIncompatStream.state.get()).toBe("connecting");
    expect(tIncompat.openEventStreams()).toHaveLength(0);

    const lateIncompatEvents: string[] = [];
    const lateIncompatStream = cIncompat.events("/api/v1/agent/events");
    lateIncompatStream.on("agent:chunk", (data) => lateIncompatEvents.push(data));
    expect(lateIncompatStream.state.get()).toBe("connecting");
    expect(tIncompat.openEventStreams()).toHaveLength(0);

    // Server updates and now serves a compatible contract; wake() recovers to open and both streams open.
    tIncompat.enqueueRequestFor(API_CONTRACT_PATH, createJsonResponse(DEFAULT_CONNECTION_TEST_CONTRACT, 200));
    cIncompat.wake("online");
    await flushMicrotasks();
    expect(cIncompat.status.get()).toBe("open");
    expect(tIncompat.openEventStreams()).toHaveLength(2);
    for (const s of tIncompat.openEventStreams()) s.emitOpen();
    tIncompat.openEventStreams()[0]?.emitEvent("objective:changed", "{\"after\":\"upgrade\"}");
    tIncompat.openEventStreams()[1]?.emitEvent("agent:chunk", "{\"after\":\"upgrade\"}");
    expect(earlyIncompatEvents).toEqual(["{\"after\":\"upgrade\"}"]);
    expect(lateIncompatEvents).toEqual(["{\"after\":\"upgrade\"}"]);

    // dispose() while halted permanently closes surviving streams.
    tIncompat.enqueueRequestFor(API_CONTRACT_PATH, new Response(null, { status: 404 }));
    tIncompat.openEventStreams()[0]?.emitError();
    await flushMicrotasks();
    expect(cIncompat.status.get()).toBe("incompatible");
    expect(earlyIncompatStream.state.get()).toBe("connecting");
    expect(tIncompat.openEventStreams()).toHaveLength(0);

    cIncompat.dispose();
    expect(earlyIncompatStream.state.get()).toBe("closed");
    expect(lateIncompatStream.state.get()).toBe("closed");
    expect(cIncompat.events("/api/v1/objectives/events").state.get()).toBe("closed");
  });

  it("runs wake contract check and stream reopening with zero timer delay (no 1s backoff wait)", async () => {
    const timers = createFakeConnectionTimers();
    const transport = createFakeConnectionTransport();
    const conn = createConnection(transport, defaultOptions(timers, { reconnect: { baseMs: 1_000, maxMs: 10_000 } }));
    await flushMicrotasks();
    expect(conn.status.get()).toBe("open");
    expect(timers.now()).toBe(0);
    expect(timers.pendingCount()).toBe(0);

    const stream = conn.events("/api/v1/objectives/events");
    transport.eventStreams[0]?.emitOpen();
    expect(stream.state.get()).toBe("open");

    // 1. Healthy open stream: wake("resume") checks contract and reopens stream immediately with 0 timer waits.
    const contractsBeforeWake1 = transport.requests.filter((r) => r.path === API_CONTRACT_PATH).length;
    conn.wake("resume");
    expect(timers.pendingCount()).toBe(0);
    await flushMicrotasks();
    expect(transport.requests.filter((r) => r.path === API_CONTRACT_PATH).length).toBe(contractsBeforeWake1 + 1);
    expect(timers.pendingCount()).toBe(0);
    expect(timers.now()).toBe(0);
    expect(transport.eventStreams).toHaveLength(2);
    expect(transport.openEventStreams()).toHaveLength(1);
    transport.eventStreams[1]?.emitOpen();
    expect(stream.state.get()).toBe("open");

    // 2. Stream currently waiting on a 1s retry timer after an error: wake("resume") clears the wait and reopens immediately.
    transport.eventStreams[1]?.emitError();
    await flushMicrotasks();
    expect(timers.pendingCount()).toBe(1);
    expect(timers.pendingDelays()).toEqual([1_000]);

    const contractsBeforeWake2 = transport.requests.filter((r) => r.path === API_CONTRACT_PATH).length;
    conn.wake("resume");
    expect(timers.pendingCount()).toBe(0);
    await flushMicrotasks();
    expect(transport.requests.filter((r) => r.path === API_CONTRACT_PATH).length).toBe(contractsBeforeWake2 + 1);
    expect(timers.pendingCount()).toBe(0);
    expect(timers.now()).toBe(0);
    expect(transport.eventStreams).toHaveLength(3);
    expect(transport.openEventStreams()).toHaveLength(1);
    transport.eventStreams[2]?.emitOpen();
    expect(stream.state.get()).toBe("open");

    // 3. Connection in reconnecting with a pending backoff timer: wake("online") recovers and reopens stream immediately.
    transport.enqueueRequestFor(API_CONTRACT_PATH, () => {
      throw createTransportError("unreachable", "offline");
    });
    transport.eventStreams[2]?.emitError();
    await flushMicrotasks();
    expect(conn.status.get()).toBe("reconnecting");
    expect(timers.pendingCount()).toBe(1);
    expect(timers.pendingDelays()).toEqual([1_000]);

    conn.wake("online");
    expect(timers.pendingCount()).toBe(0);
    await flushMicrotasks();
    expect(conn.status.get()).toBe("open");
    expect(timers.pendingCount()).toBe(0);
    expect(timers.now()).toBe(0);
    expect(transport.eventStreams).toHaveLength(4);
    expect(transport.openEventStreams()).toHaveLength(1);
    transport.eventStreams[3]?.emitOpen();
    expect(stream.state.get()).toBe("open");
    conn.dispose();
  });

  it("arms 75s freshness watch only after observing heartbeat, grants 1.5s grace on delayed timers, drops via onerror path, and coalesces with wake", async () => {
    const timers = createFakeConnectionTimers();

    // 1. Stream that never emits `heartbeat` (e.g. comment-only keepalive) is never armed or dropped.
    const tNoHb = createFakeConnectionTransport({ home: true });
    const cNoHb = createConnection(tNoHb, defaultOptions(timers, { id: "home", kind: "home" }));
    await flushMicrotasks();
    const sNoHb = cNoHb.events("/api/v1/agent/events");
    tNoHb.eventStreams[0]?.emitOpen();
    expect(timers.pendingCount()).toBe(0);
    await timers.advanceBy(300_000);
    expect(sNoHb.state.get()).toBe("open");
    expect(tNoHb.eventStreams).toHaveLength(1);
    expect(tNoHb.requests.filter((r) => r.path === API_CONTRACT_PATH)).toHaveLength(1);
    cNoHb.dispose();

    // 2. Heartbeating stream stays open with 0 extra contract probes; 75s of silence drops through the same onerror path.
    const tHb = createFakeConnectionTransport({ home: true });
    const cHb = createConnection(tHb, defaultOptions(timers, { id: "home", kind: "home", reconnect: { baseMs: 1_000, maxMs: 10_000 } }));
    await flushMicrotasks();
    const sHb = cHb.events("/api/v1/objectives/events");
    sHb.on("objective:changed", () => undefined);
    tHb.eventStreams[0]?.emitOpen();
    expect(timers.pendingCount()).toBe(0);

    // Periodic 30s heartbeats keep the stream open indefinitely with zero extra HTTP requests.
    for (let i = 0; i < 4; i += 1) {
      tHb.eventStreams[0]?.emitEvent("heartbeat", "{}");
      await timers.advanceBy(30_000);
      expect(sHb.state.get()).toBe("open");
    }
    expect(tHb.requests.filter((r) => r.path === API_CONTRACT_PATH)).toHaveLength(1);
    expect(tHb.eventStreams).toHaveLength(1);

    // Advance remaining 45s without any frame (75s total since last heartbeat) → drops via onerror path.
    await timers.advanceBy(45_000);
    expect(tHb.eventStreams[0]?.closed).toBe(true);
    expect(sHb.state.get()).toBe("connecting");
    expect(tHb.requests.filter((r) => r.path === API_CONTRACT_PATH)).toHaveLength(2);
    // Reopens after baseMs (1s), matching the exact onerror path.
    await timers.advanceBy(1_000);
    expect(tHb.eventStreams).toHaveLength(2);
    tHb.eventStreams[1]?.emitOpen();
    expect(sHb.state.get()).toBe("open");

    // 3. Delayed/throttled timer (wall clock jumps > 1.5s past due) gets a 1.5s grace window instead of immediate drop.
    let fakeWall = 1_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => fakeWall);
    try {
      tHb.eventStreams[1]?.emitEvent("heartbeat", "{}");
      // Simulate laptop sleep: wall clock jumps 10 minutes ahead when the 75s timer fires.
      fakeWall += 600_000;
      await timers.advanceBy(75_000);
      expect(tHb.eventStreams[1]?.closed).toBe(false);
      expect(sHb.state.get()).toBe("open");
      expect(timers.pendingDelays()).toEqual([1_500]);

      // A buffered frame arriving during the 1.5s grace window keeps the stream alive!
      fakeWall += 500;
      tHb.eventStreams[1]?.emitEvent("objective:changed", "{\"id\":\"live\"}");
      fakeWall += 1_000;
      await timers.advanceBy(1_500);
      expect(tHb.eventStreams[1]?.closed).toBe(false);
      expect(sHb.state.get()).toBe("open");
      expect(tHb.requests.filter((r) => r.path === API_CONTRACT_PATH)).toHaveLength(2);

      // Conversely, if NO frame arrives during a delayed wakeup's 1.5s grace window, it drops after 1.5s.
      tHb.eventStreams[1]?.emitEvent("heartbeat", "{}");
      fakeWall += 600_000;
      await timers.advanceBy(75_000);
      expect(tHb.eventStreams[1]?.closed).toBe(false);
      expect(timers.pendingDelays()).toEqual([1_500]);

      fakeWall += 1_500;
      await timers.advanceBy(1_500);
      expect(tHb.eventStreams[1]?.closed).toBe(true);
      expect(tHb.requests.filter((r) => r.path === API_CONTRACT_PATH)).toHaveLength(3);
      await timers.advanceBy(1_000);
      expect(tHb.eventStreams).toHaveLength(3);
      tHb.eventStreams[2]?.emitOpen();

      // 4. Overlap with wake("resume"): whether wake fires right before or during stale drop, only 1 contract check runs.
      tHb.eventStreams[2]?.emitEvent("heartbeat", "{}");
      let releaseContract!: (res: Response) => void;
      tHb.enqueueRequestFor(
        API_CONTRACT_PATH,
        () => new Promise<Response>((resolve) => {
          releaseContract = resolve;
        }),
      );
      const contractsBeforeOverlap = tHb.requests.filter((r) => r.path === API_CONTRACT_PATH).length;
      fakeWall += 75_000;
      await timers.advanceBy(75_000);
      expect(tHb.requests.filter((r) => r.path === API_CONTRACT_PATH)).toHaveLength(contractsBeforeOverlap + 1);

      // wake("resume") arrives while the stale-drop contract probe is still in flight → coalesced into the SAME 1 probe.
      cHb.wake("resume");
      await flushMicrotasks();
      expect(tHb.requests.filter((r) => r.path === API_CONTRACT_PATH)).toHaveLength(contractsBeforeOverlap + 1);

      releaseContract(createJsonResponse(DEFAULT_CONNECTION_TEST_CONTRACT, 200));
      await flushMicrotasks();
      expect(tHb.requests.filter((r) => r.path === API_CONTRACT_PATH)).toHaveLength(contractsBeforeOverlap + 1);
      expect(tHb.openEventStreams()).toHaveLength(1);
    } finally {
      nowSpy.mockRestore();
    }

    cHb.dispose();
    expect(timers.pendingCount()).toBe(0);
  });

  it("leaves zero timers, zero open streams, and zero open sockets after dispose()", async () => {
    const timers = createFakeConnectionTimers();
    const transport = createFakeConnectionTransport();
    const conn = createConnection(transport, defaultOptions(timers));
    await flushMicrotasks();
    expect(conn.status.get()).toBe("open");

    const stream1 = conn.events("/api/v1/objectives/events");
    const stream2 = conn.events("/api/v1/agent/events");
    transport.eventStreams[0]?.emitOpen();
    transport.eventStreams[1]?.emitOpen();
    const sock = await conn.socket("chat", { objectiveId: "obj-1" });

    // Trigger a pending retry timer on stream1 and a pending reconnect timer.
    transport.eventStreams[0]?.emitError();
    await flushMicrotasks();
    expect(timers.pendingCount()).toBe(1);

    conn.dispose();
    expect(timers.pendingCount()).toBe(0);
    expect(transport.openEventStreams()).toHaveLength(0);
    expect(stream1.state.get()).toBe("closed");
    expect(stream2.state.get()).toBe("closed");
    expect(sock.socket.readyState).toBe(3);

    // Post-dispose calls never touch the transport.
    const reqsAfter = transport.requests.length;
    const joinsAfter = transport.joins.length;
    conn.wake("online");
    conn.reopen();
    await expect(conn.request("/api/v1/status")).rejects.toBeInstanceOf(ConnectionHaltedError);
    expect(conn.events("/api/v1/objectives/events").state.get()).toBe("closed");
    await expect(conn.socket("chat", { objectiveId: "obj-1" })).rejects.toMatchObject({
      kind: "unavailable",
      code: "closed",
    });
    expect(transport.requests.length).toBe(reqsAfter);
    expect(transport.joins.length).toBe(joinsAfter);
  });

  it("serializes same-epoch session-lost -> open -> reopen waiters in sequence order without mutual deadlock", async () => {
    let epoch = 0;
    let activeAttempts = 0;
    let maxConcurrent = 0;
    const started: JoinCause[] = [];
    const resolvers: Array<(value: string) => void> = [];

    const queue = createSingleFlightJoinQueue<string>({
      getEpoch: () => epoch,
      isCancelled: (callerEpoch) => callerEpoch !== epoch,
      cancelledResult: "cancelled",
      startAttempt: (cause) => {
        started.push(cause);
        activeAttempts += 1;
        maxConcurrent = Math.max(maxConcurrent, activeAttempts);
        return new Promise<string>((resolve) => {
          resolvers.push((result) => {
            activeAttempts -= 1;
            resolve(result);
          });
        });
      },
    });

    // Exact sequence that previously deadlocked: in-flight session-lost, then open, then reopen in one epoch.
    const sessionLost = queue.enqueue("session-lost");
    const open = queue.enqueue("open");
    const reopen = queue.enqueue("reopen");
    // Coalesce checks while both strong joins are queued behind session-lost.
    const openCoalesced = queue.enqueue("open");
    const reopenCoalesced = queue.enqueue("reopen");
    const sessionLostCoalesced = queue.enqueue("session-lost");

    expect(openCoalesced).toBe(open);
    expect(reopenCoalesced).toBe(reopen);
    expect(sessionLostCoalesced).toBe(open);
    expect(started).toEqual(["session-lost"]);
    expect(queue.isBusy()).toBe(true);

    // 1. session-lost finishes -> open runs next (reopen still waits behind open, never deadlocks).
    resolvers[0]!("ok:session-lost");
    await expect(sessionLost).resolves.toBe("ok:session-lost");
    await flushMicrotasks();
    expect(started).toEqual(["session-lost", "open"]);
    expect(maxConcurrent).toBe(1);

    // 2. open finishes -> reopen runs next.
    resolvers[1]!("ok:open");
    await expect(open).resolves.toBe("ok:open");
    await expect(sessionLostCoalesced).resolves.toBe("ok:open");
    await flushMicrotasks();
    expect(started).toEqual(["session-lost", "open", "reopen"]);
    expect(maxConcurrent).toBe(1);

    // 3. reopen finishes -> queue drains cleanly.
    resolvers[2]!("ok:reopen");
    await expect(reopen).resolves.toBe("ok:reopen");
    await flushMicrotasks();
    expect(queue.isBusy()).toBe(false);

    // 4. Epoch advance cancels queued earlier-epoch waiters without starting stale attempts,
    //    while a new-epoch waiter queued behind them still drains and executes once in-flight finishes.
    const staleInFlight = queue.enqueue("session-lost");
    const staleOpen = queue.enqueue("open");
    epoch += 1;
    const freshReopen = queue.enqueue("reopen");
    expect(started).toEqual(["session-lost", "open", "reopen", "session-lost"]);

    resolvers[3]!("ok:stale");
    await expect(staleInFlight).resolves.toBe("ok:stale");
    await expect(staleOpen).resolves.toBe("cancelled");
    await flushMicrotasks();
    expect(started).toEqual(["session-lost", "open", "reopen", "session-lost", "reopen"]);
    expect(maxConcurrent).toBe(1);

    resolvers[4]!("ok:fresh-reopen");
    await expect(freshReopen).resolves.toBe("ok:fresh-reopen");
    expect(queue.isBusy()).toBe(false);
  });
});
