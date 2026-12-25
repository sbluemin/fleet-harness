// @vitest-environment jsdom
import { API_CONTRACT_MAJOR, API_CONTRACT_MINOR } from "@fleet-console/protocol/api/contract";
import { describe, expect, it, vi } from "vitest";

import {
  ConnectionHaltedError,
  createConnection,
  type ManagedConnection,
} from "@fleet-console/screen/connection";
import { createMemoryDesktopBridge, resolveDesktopBridge } from "../bridge-client.js";
import { createAppOriginFetch } from "./app-fetch.js";
import { createConnectionSlot, DesktopSocketOpenError, RELAY_REQUEST_ID_HEADER } from "./connections.js";
import {
  bindDesktopWakeEvents,
  createDesktopConnectionTransport,
  DesktopTransportError,
  RELAY_ERROR_HEADER,
} from "./connection-transport.js";

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeSseResponse(chunks: readonly string[], options: { readonly holdOpen?: boolean } = {}): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      if (!options.holdOpen) controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("Desktop ConnectionTransport (shared createConnection seam)", () => {
  it("resolves real server 401 as Response, maps X-Fleet-Relay-Error and network failures to TransportError, and preserves AbortError", async () => {
    const fake = createMemoryDesktopBridge();
    const relayIds: string[] = [];
    const responses: Array<() => Promise<Response>> = [
      // 1) Server answered 401 with reason -> MUST resolve as Response (never rejected).
      async () => new Response(JSON.stringify({ reason: "reclaimed" }), { status: 401 }),
      // 2) Main relay refused due to pinned certificate fingerprint mismatch -> TransportError("pairing-needed").
      async () => new Response(null, { status: 502, headers: { [RELAY_ERROR_HEADER]: "pairing-needed" } }),
      // 3) Main relay unreachable -> TransportError("unreachable").
      async () => new Response(null, { status: 502, headers: { [RELAY_ERROR_HEADER]: "unreachable" } }),
      // 4) Network rejection / Response.error() -> TransportError("unreachable").
      async () => { throw new TypeError("Failed to fetch"); },
    ];

    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const relayId = new Headers(init?.headers).get(RELAY_REQUEST_ID_HEADER) ?? "";
      relayIds.push(relayId);
      const next = responses.shift();
      if (next) return next();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError"));
        }, { once: true });
      });
    });

    const handle = createDesktopConnectionTransport(
      fake.bridge,
      { id: "remote-1", kind: "remote", closed: false },
      { fetch: fetchMock },
    );

    try {
      const resp401 = await handle.transport.request("/api/v1/contract");
      expect(resp401.status).toBe(401);
      expect(await resp401.json()).toEqual({ reason: "reclaimed" });

      await expect(handle.transport.request("/api/v1/contract")).rejects.toSatisfy((err: unknown) => {
        return err instanceof DesktopTransportError && err.transport === "pairing-needed" && err.relayReason === "pairing-needed";
      });

      await expect(handle.transport.request("/api/v1/contract")).rejects.toSatisfy((err: unknown) => {
        return err instanceof DesktopTransportError && err.transport === "unreachable" && err.relayReason === "unreachable";
      });

      await expect(handle.transport.request("/api/v1/contract")).rejects.toSatisfy((err: unknown) => {
        return err instanceof DesktopTransportError && err.transport === "unreachable";
      });

      // 5) Caller abort cancels upstream relay and propagates AbortError (NOT TransportError).
      const abort = new AbortController();
      const pending = handle.transport.request("/api/v1/slow", { signal: abort.signal });
      const abortRelayId = relayIds.at(-1)!;
      abort.abort(new DOMException("User canceled", "AbortError"));
      await expect(pending).rejects.toSatisfy((err: unknown) => {
        return !(err instanceof DesktopTransportError) && String((err as { name?: unknown })?.name) === "AbortError";
      });
      expect(fake.canceledRelayIds).toContain(abortRelayId);
    } finally {
      handle.dispose();
    }
  });

  it("sets join to null for home server and maps all four JoinOutcome variants for remote servers", async () => {
    const fake = createMemoryDesktopBridge();
    const homeHandle = createDesktopConnectionTransport(fake.bridge, { id: "home", kind: "home", closed: false });
    expect(homeHandle.transport.join).toBeNull();
    expect(homeHandle.transport.mediaUrl("/api/v1/media/1")).toBe("/s/home/api/v1/media/1");
    homeHandle.dispose();

    const remoteHandle = createDesktopConnectionTransport(fake.bridge, { id: "remote-1", kind: "remote", closed: false });
    expect(remoteHandle.transport.join).not.toBeNull();
    try {
      fake.setNextJoinOutcome({ kind: "joined", access: "monitoring" });
      expect(await remoteHandle.transport.join!("session-lost")).toEqual({ kind: "joined", access: "monitoring" });

      fake.setNextJoinOutcome({ kind: "pairing-needed" });
      expect(await remoteHandle.transport.join!("session-lost")).toEqual({ kind: "pairing-needed" });

      fake.setNextJoinOutcome({ kind: "ended", reason: "reclaimed" });
      expect(await remoteHandle.transport.join!("session-lost")).toEqual({ kind: "ended", reason: "reclaimed" });

      fake.setNextJoinOutcome({ kind: "unreachable", retryAfterMs: 3000 });
      expect(await remoteHandle.transport.join!("session-lost")).toEqual({ kind: "unreachable", retryAfterMs: 3000 });

      // The cause reaches main unchanged, so main can refuse everything but a "reopen" join while closed.
      fake.setNextJoinOutcome({ kind: "joined", access: "full" });
      await remoteHandle.transport.join!("reopen");
      const joinCalls = fake.calls.filter((call) => call.action === "connections.join");
      expect(joinCalls.at(-2)?.args).toEqual({ id: "remote-1", cause: "session-lost" });
      expect(joinCalls.at(-1)?.args).toEqual({ id: "remote-1", cause: "reopen" });
    } finally {
      remoteHandle.dispose();
    }
  });

  it("opens bridged events WebSockets with pre-attach buffering, credit acks, and explicit close", async () => {
    const fake = createMemoryDesktopBridge();
    const handle = createDesktopConnectionTransport(
      fake.bridge,
      { id: "home", kind: "home", closed: false },
    );

    try {
      fake.setNextSocketOpenResult({ ok: true, socketId: "sock-ev-1", grant: {} });
      const opened = await handle.transport.openSocket("events", {});
      expect(fake.calls.filter((c) => c.action === "connections.socketOpen").at(-1)?.args).toEqual({
        id: "home",
        kind: "events",
        fields: {},
      });

      const frame = JSON.stringify({ event: "tick", data: 1 });
      fake.emitSocketMessage("sock-ev-1", frame);
      const received: string[] = [];
      opened.socket.onmessage = (ev) => received.push(String(ev.data));
      expect(received).toEqual([frame]);

      opened.socket.close(1000, "done");
      expect(fake.calls.some((c) => c.action === "connections.socketClose")).toBe(true);
    } finally {
      handle.dispose();
    }
  });

  it("maps openSocket 401 ticket to SocketOpenError(unreachable, unauthorized), buffers early frames, and persists only closedFlag.set(true)", async () => {
    const fake = createMemoryDesktopBridge();
    const handle = createDesktopConnectionTransport(
      fake.bridge,
      { id: "remote-1", kind: "remote", closed: false },
    );

    try {
      // ClosedFlag synchronous read/write: set(true) persists to main; set(false) updates local mirror only (main clears on reopen join).
      expect(handle.transport.closedFlag.get()).toBe(false);
      handle.transport.closedFlag.set(true);
      expect(handle.transport.closedFlag.get()).toBe(true);
      expect(fake.persistedClosed.get("remote-1")).toBe(true);
      expect(fake.calls.filter((c) => c.action === "connections.setClosed")).toHaveLength(1);

      handle.transport.closedFlag.set(false);
      expect(handle.transport.closedFlag.get()).toBe(false);
      // Still 1 setClosed call — set(false) is NOT sent to main (main clears on successful reopen join).
      expect(fake.calls.filter((c) => c.action === "connections.setClosed")).toHaveLength(1);

      // Ticket 401 -> SocketOpenError("unreachable", "unauthorized").
      fake.setNextSocketOpenResult({ ok: false, kind: "unreachable", code: "unauthorized" });
      await expect(handle.transport.openSocket("chat", {})).rejects.toSatisfy((err: unknown) => {
        return err instanceof DesktopSocketOpenError && err.kind === "unreachable" && err.code === "unauthorized";
      });

      // Open success + pre-attach FIFO frame & close buffering.
      fake.setNextSocketOpenResult({ ok: true, socketId: "sock-42", grant: { role: "control" } });
      const opened = await handle.transport.openSocket("chat", {});
      expect(opened.grant).toEqual({ role: "control" });
      fake.emitSocketMessage("sock-42", "hello");
      fake.emitSocketClosed("sock-42", 1000, "done");
      const seq: string[] = [];
      opened.socket.onmessage = (ev) => seq.push(`msg:${String(ev.data)}`);
      opened.socket.onclose = (ev) => seq.push(`close:${ev.code}`);
      expect(seq).toEqual(["msg:hello", "close:1000"]);
    } finally {
      handle.dispose();
    }
  });

  it("forwards bridge connections.wake and window online events to ManagedConnection.wake", () => {
    const fake = createMemoryDesktopBridge();
    const wakeLog: Array<{ id: string; reason: string }> = [];
    const makeManaged = (id: string): ManagedConnection => ({
      id,
      wake(reason: "online" | "resume") { wakeLog.push({ id, reason }); },
    } as unknown as ManagedConnection);
    const conns = [makeManaged("home"), makeManaged("remote-1")];
    const targetWin = new EventTarget() as unknown as Pick<Window, "addEventListener" | "removeEventListener"> & EventTarget;

    const unbind = bindDesktopWakeEvents(fake.bridge, () => conns, targetWin);
    try {
      fake.emitConnectionsWake({ reason: "resume" });
      fake.emitConnectionsWake({ reason: "online", id: "home" });
      targetWin.dispatchEvent(new Event("online"));
      expect(wakeLog).toEqual([
        { id: "home", reason: "resume" },
        { id: "remote-1", reason: "resume" },
        { id: "home", reason: "online" },
        { id: "home", reason: "online" },
        { id: "remote-1", reason: "online" },
      ]);
    } finally {
      unbind();
    }
  });
});

const CONTRACT_OK = {
  contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
  server: { id: "srv-remote", version: "1.325.0-dev" },
  capabilities: ["objectives", "browser"],
};

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Desktop ConnectionTransport + real createConnection + ConnectionSlot integration", () => {
  it("delivers all three JoinCause values ('open', 'session-lost', 'reopen') to main and persists only closed=true", async () => {
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        connections: {
          all: [{
            id: "remote-1",
            kind: "remote",
            label: "Remote One",
            status: "connecting",
            closed: false,
            contract: null,
            access: "full",
          }],
          homeId: null,
          preferredId: "remote-1",
        },
      },
    });

    let expireNextDataRequest = false;
    let reclaimNextDataRequest = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      if (url.endsWith("/api/v1/contract")) {
        return makeJsonResponse(CONTRACT_OK, 200);
      }
      if (url.endsWith("/api/v1/data")) {
        if (expireNextDataRequest) {
          expireNextDataRequest = false;
          return makeJsonResponse({ error: "session_expired" }, 401);
        }
        if (reclaimNextDataRequest) {
          reclaimNextDataRequest = false;
          return makeJsonResponse({ reason: "reclaimed" }, 401);
        }
        return makeJsonResponse({ ok: true }, 200);
      }
      return makeJsonResponse({ ok: true }, 200);
    });

    const { slot, dispose } = createConnectionSlot(fake.bridge, { fetch: fetchMock });
    try {
      const conn = slot.all.get()[0]!;
      await flushMicrotasks();

      // 1) Initial creation calls join("open") -> GET /api/v1/contract -> open.
      expect(conn.status.get()).toBe("open");
      expect(conn.access.get()).toBe("full");
      expect(fake.calls.filter((c) => c.action === "connections.join").map((c) => c.args)).toEqual([
        { id: "remote-1", cause: "open" },
      ]);

      // 2) Unreasoned 401 calls join("session-lost") once and replays the request transparently.
      expireNextDataRequest = true;
      const replayed = await conn.request("/api/v1/data");
      expect(replayed.status).toBe(200);
      expect(conn.status.get()).toBe("open");
      expect(fake.calls.filter((c) => c.action === "connections.join").map((c) => c.args)).toEqual([
        { id: "remote-1", cause: "open" },
        { id: "remote-1", cause: "session-lost" },
      ]);

      // 3) Reasoned 401 transitions to closed and persists closed=true to main; reopen() sends join("reopen")
      //    and never sends setClosed(false) (main clears closed atomically before resolving joined).
      reclaimNextDataRequest = true;
      const reclaimed = await conn.request("/api/v1/data");
      expect(reclaimed.status).toBe(401);
      expect(conn.status.get()).toBe("closed");
      expect(fake.persistedClosed.get("remote-1")).toBe(true);
      expect(fake.calls.filter((c) => c.action === "connections.setClosed").map((c) => c.args)).toEqual([
        { id: "remote-1", closed: true },
      ]);

      conn.reopen();
      await flushMicrotasks();
      expect(conn.status.get()).toBe("open");
      expect(fake.persistedClosed.get("remote-1")).toBe(false);
      expect(fake.calls.filter((c) => c.action === "connections.join").map((c) => c.args)).toEqual([
        { id: "remote-1", cause: "open" },
        { id: "remote-1", cause: "session-lost" },
        { id: "remote-1", cause: "reopen" },
      ]);
      // Still only the single setClosed(true) call; setClosed(false) is never sent.
      expect(fake.calls.filter((c) => c.action === "connections.setClosed")).toHaveLength(1);
    } finally {
      dispose();
    }
  });

  it("never calls join when started closed, and transitions to closed if main refuses a non-reopen join with ended(closed)", async () => {
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        connections: {
          all: [{
            id: "remote-closed",
            kind: "remote",
            label: "Closed Box",
            status: "closed",
            closed: true,
            contract: null,
            access: null,
          }],
          homeId: null,
          preferredId: "remote-closed",
        },
      },
    });
    const fetchMock = vi.fn(async () => makeJsonResponse(CONTRACT_OK, 200));

    const { slot, dispose } = createConnectionSlot(fake.bridge, { fetch: fetchMock });
    try {
      const conn = slot.all.get()[0]!;
      await flushMicrotasks();
      expect(conn.status.get()).toBe("closed");
      expect(fake.calls.filter((c) => c.action === "connections.join")).toHaveLength(0);
      expect(fetchMock).toHaveBeenCalledTimes(0);
      await expect(conn.request("/api/v1/status")).rejects.toBeInstanceOf(ConnectionHaltedError);
    } finally {
      dispose();
    }

    // Main already holds persistedClosed=true when a renderer creates a non-closed handle (e.g., race):
    // main refuses join("open") with { kind: "ended", reason: "closed" } -> createConnection settles to closed,
    // then explicit reopen() sends join("reopen") and recovers to open.
    const fakeRace = createMemoryDesktopBridge({
      bootstrap: {
        connections: {
          all: [{
            id: "remote-race",
            kind: "remote",
            label: "Race Box",
            status: "connecting",
            closed: false,
            contract: null,
            access: "full",
          }],
          homeId: null,
          preferredId: "remote-race",
        },
      },
    });
    fakeRace.setPersistedClosed("remote-race", true);

    const transportHandle = createDesktopConnectionTransport(
      fakeRace.bridge,
      { id: "remote-race", kind: "remote", closed: false },
      { fetch: fetchMock },
    );
    const managed = createConnection(transportHandle.transport, {
      id: "remote-race",
      kind: "remote",
      label: { get: () => "Race Box", subscribe: () => () => {} },
      detail: { get: () => null, subscribe: () => () => {} },
      mark: { get: () => null, subscribe: () => () => {} },
    });
    try {
      await flushMicrotasks();
      expect(managed.status.get()).toBe("closed");
      expect(fakeRace.calls.filter((c) => c.action === "connections.join").map((c) => c.args)).toEqual([
        { id: "remote-race", cause: "open" },
      ]);

      managed.reopen();
      await flushMicrotasks();
      expect(managed.status.get()).toBe("open");
      expect(fakeRace.calls.filter((c) => c.action === "connections.join").map((c) => c.args)).toEqual([
        { id: "remote-race", cause: "open" },
        { id: "remote-race", cause: "reopen" },
      ]);
    } finally {
      managed.dispose();
      transportHandle.dispose();
    }
  });

  it("propagates caller-aborted requests without changing connection status or probing /api/v1/contract", async () => {
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        connections: {
          all: [{
            id: "remote-abort",
            kind: "remote",
            label: "Remote Abort",
            status: "connecting",
            closed: false,
            contract: null,
            access: "full",
          }],
          homeId: null,
          preferredId: "remote-abort",
        },
      },
    });

    let contractCalls = 0;
    const relayIds: string[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url.endsWith("/api/v1/contract")) {
        contractCalls += 1;
        return Promise.resolve(makeJsonResponse(CONTRACT_OK, 200));
      }
      relayIds.push(new Headers(init?.headers).get(RELAY_REQUEST_ID_HEADER) ?? "");
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError"));
        }, { once: true });
      });
    });

    const { slot, dispose } = createConnectionSlot(fake.bridge, { fetch: fetchMock });
    try {
      const conn = slot.all.get()[0]!;
      await flushMicrotasks();
      expect(conn.status.get()).toBe("open");
      expect(contractCalls).toBe(1);

      const statusTransitions: string[] = [];
      conn.status.subscribe(() => statusTransitions.push(conn.status.get()));

      // Pre-aborted signal: rejects immediately, zero fetch, zero status change, zero contract probe.
      const pre = new AbortController();
      const preReason = new DOMException("Pre canceled", "AbortError");
      pre.abort(preReason);
      await expect(conn.request("/api/v1/slow", { signal: pre.signal })).rejects.toBe(preReason);

      // Mid-flight abort: cancels relay in main, rejects with caller reason, zero status change, zero contract probe.
      const mid = new AbortController();
      const midReason = new DOMException("Mid canceled", "AbortError");
      const pending = conn.request("/api/v1/slow", { signal: mid.signal });
      const activeRelayId = relayIds.at(-1)!;
      mid.abort(midReason);
      await expect(pending).rejects.toBe(midReason);

      await flushMicrotasks();
      expect(fake.canceledRelayIds).toContain(activeRelayId);
      expect(conn.status.get()).toBe("open");
      expect(statusTransitions).toEqual([]);
      expect(contractCalls).toBe(1);
    } finally {
      dispose();
    }
  });

  it("calls paired() when manage.add re-pairs an existing unauthorized connection and wake() on bridge wake push", async () => {
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        connections: {
          all: [{
            id: "remote-repair",
            kind: "remote",
            label: "Remote Repair",
            status: "connecting",
            closed: false,
            contract: null,
            access: "full",
          }],
          homeId: null,
          preferredId: "remote-repair",
        },
      },
    });
    // First join fails with pairing-needed -> connection enters unauthorized.
    fake.setNextJoinOutcome({ kind: "pairing-needed" });

    let serverOnline = true;
    const fetchMock = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      if (url.endsWith("/api/v1/contract")) {
        if (!serverOnline) {
          return new Response(null, { status: 502, headers: { [RELAY_ERROR_HEADER]: "unreachable" } });
        }
        return makeJsonResponse(CONTRACT_OK, 200);
      }
      return makeJsonResponse({ ok: true }, 200);
    });

    const { slot, dispose } = createConnectionSlot(fake.bridge, { fetch: fetchMock, reconnectBaseMs: 60_000 });
    try {
      const conn = slot.all.get()[0]!;
      await flushMicrotasks();
      expect(conn.status.get()).toBe("unauthorized");

      // Re-pairing returns the SAME existing id -> slot calls paired() -> same ServerConnection opens!
      fake.setNextAddResult({ ok: true, id: "remote-repair", repaired: true });
      const addRes = await slot.manage!.add("fleet://join?code=fresh");
      expect(addRes).toEqual({ ok: true, id: "remote-repair" });
      expect(Object.keys(addRes).sort()).toEqual(["id", "ok"]);

      // Failures carry only { ok: false, reason } plus optional retryAfterMs (zero extra fields).
      fake.setNextAddResult({ ok: false, reason: "too_many_attempts", retryAfterMs: 12_000 });
      const rateLimited = await slot.manage!.add("fleet://join?code=slow");
      expect(rateLimited).toEqual({ ok: false, reason: "too_many_attempts", retryAfterMs: 12_000 });
      expect(Object.keys(rateLimited).sort()).toEqual(["ok", "reason", "retryAfterMs"]);
      fake.setNextAddResult({ ok: false, reason: "paired_device_limit" });
      const limitErr = await slot.manage!.add("fleet://join?code=limit");
      expect(limitErr).toEqual({ ok: false, reason: "paired_device_limit" });
      expect(Object.keys(limitErr).sort()).toEqual(["ok", "reason"]);
      await flushMicrotasks();
      expect(slot.all.get()[0]).toBe(conn);
      expect(conn.status.get()).toBe("open");
      expect(fake.calls.filter((c) => c.action === "connections.join").map((c) => c.args)).toEqual([
        { id: "remote-repair", cause: "open" },
        { id: "remote-repair", cause: "open" },
      ]);

      // Drop server, trigger transport drop -> reconnecting, then recover immediately via bridge wake push.
      serverOnline = false;
      await expect(conn.request("/api/v1/contract")).rejects.toBeInstanceOf(DesktopTransportError);
      await flushMicrotasks();
      expect(conn.status.get()).toBe("reconnecting");

      serverOnline = true;
      fake.emitConnectionsWake({ reason: "resume" });
      await flushMicrotasks();
      expect(conn.status.get()).toBe("open");
    } finally {
      dispose();
    }
  });

  it("retries socket open once on ticket 401 (unreachable/unauthorized) and turns pairing-needed into unauthorized", async () => {
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        connections: {
          all: [{
            id: "remote-sock",
            kind: "remote",
            label: "Remote Sock",
            status: "connecting",
            closed: false,
            contract: null,
            access: "full",
          }],
          homeId: null,
          preferredId: "remote-sock",
        },
      },
    });

    const contractQueue: Array<() => Response> = [
      () => makeJsonResponse(CONTRACT_OK, 200), // initial open
      () => makeJsonResponse({ error: "unauthorized" }, 401), // probe after ticket 401 -> triggers join("session-lost")
      () => makeJsonResponse(CONTRACT_OK, 200), // probe after silent join -> open
      () => new Response(null, { status: 502, headers: { [RELAY_ERROR_HEADER]: "pairing-needed" } }), // fingerprint mismatch on 2nd socket failure
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      if (url.endsWith("/api/v1/contract")) {
        const next = contractQueue.shift();
        return next ? next() : makeJsonResponse(CONTRACT_OK, 200);
      }
      return makeJsonResponse({ ok: true }, 200);
    });

    const { slot, dispose } = createConnectionSlot(fake.bridge, { fetch: fetchMock });
    try {
      const conn = slot.all.get()[0]!;
      await flushMicrotasks();
      expect(conn.status.get()).toBe("open");

      // Case 1: ticket 401 -> probe 401 -> join("session-lost") -> probe 200 -> retry socketOpen succeeds.
      fake.setNextSocketOpenResult({ ok: false, kind: "unreachable", code: "unauthorized" });
      const opened = await conn.socket("chat", {});
      expect(opened.grant).toEqual({ role: "control" });
      expect(conn.status.get()).toBe("open");
      expect(fake.calls.filter((c) => c.action === "connections.join").map((c) => c.args)).toEqual([
        { id: "remote-sock", cause: "open" },
        { id: "remote-sock", cause: "session-lost" },
      ]);
      opened.socket.close(1000, "done");

      // Case 2: ticket rejected due to cert mismatch -> probe gets X-Fleet-Relay-Error: pairing-needed
      //         -> connection transitions to unauthorized and socket rejects unavailable/unauthorized.
      fake.setNextSocketOpenResult({ ok: false, kind: "unreachable", code: "unauthorized" });
      await expect(conn.socket("chat", {})).rejects.toMatchObject({
        name: "SocketOpenError",
        kind: "unavailable",
        code: "unauthorized",
      });
      expect(conn.status.get()).toBe("unauthorized");
    } finally {
      dispose();
    }
  });

  it("delivers manage.onExternalAdd results per contract: latest-only pre-listener buffer, duplicate failures in order, success only after connections.all holds id, and re-pair triggers paired()", async () => {
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        connections: {
          all: [{ id: "remote-existing", kind: "remote", label: "Existing", status: "connecting", contract: null, access: null, closed: false, requiresJoin: true }],
          homeId: null,
          preferredId: "remote-existing",
        },
      },
    });
    let pairedNow = false;
    const origJoin = fake.bridge.connections.join!.bind(fake.bridge.connections);
    (fake.bridge.connections as { join: typeof origJoin }).join = async (input) => {
      if (!pairedNow) return { kind: "pairing-needed" };
      return { kind: "joined", access: "full" };
    };
    const fetchMock = vi.fn(async () => makeJsonResponse(CONTRACT_OK, 200));

    const { slot, dispose } = createConnectionSlot(fake.bridge, { fetch: fetchMock, reconnectBaseMs: 60_000 });
    try {
      const existingConn = slot.all.get()[0]!;
      await flushMicrotasks();
      expect(existingConn.status.get()).toBe("unauthorized");

      // 1. Two results arrive BEFORE any listener attaches -> only the LATEST one is kept and delivered ONCE.
      fake.emitExternalAdd({ ok: false, reason: "pairing_target_invalid" });
      fake.emitExternalAdd({ ok: false, reason: "approval_canceled" });

      const seen1: Array<{ readonly result: unknown; readonly inAll: boolean }> = [];
      const unsub1 = slot.manage.onExternalAdd((result) => {
        seen1.push({
          result,
          inAll: result.ok ? slot.all.get().some((c) => c.id === result.id) : false,
        });
      });
      expect(seen1).toEqual([
        { result: { ok: false, reason: "approval_canceled" }, inAll: false },
      ]);

      // A second listener attached next does NOT see the already-consumed buffered result.
      const seen2: unknown[] = [];
      const unsub2 = slot.manage.onExternalAdd((r) => seen2.push(r));
      expect(seen2).toEqual([]);
      unsub2();

      // 2. Identical consecutive failures fire twice in completion order with retryAfterMs preserved.
      fake.emitExternalAdd({ ok: false, reason: "too_many_attempts", retryAfterMs: 5_000 });
      fake.emitExternalAdd({ ok: false, reason: "too_many_attempts", retryAfterMs: 5_000 });
      expect(seen1.slice(1).map((x) => x.result)).toEqual([
        { ok: false, reason: "too_many_attempts", retryAfterMs: 5_000 },
        { ok: false, reason: "too_many_attempts", retryAfterMs: 5_000 },
      ]);

      // 3. Success arriving before connections.all has the id is held until connectionsChanged inserts id!
      const countBeforeNew = seen1.length;
      fake.emitExternalAdd({ ok: true, id: "remote-brand-new" });
      expect(seen1).toHaveLength(countBeforeNew);
      fake.setConnections([
        { id: "remote-existing", kind: "remote", label: "Existing", status: "connecting", contract: null, access: null, closed: false, requiresJoin: true },
        { id: "remote-brand-new", kind: "remote", label: "Brand New", status: "connecting", contract: null, access: null, closed: false, requiresJoin: true },
      ]);
      expect(seen1).toHaveLength(countBeforeNew + 1);
      expect(seen1.at(-1)).toEqual({
        result: { ok: true, id: "remote-brand-new" },
        inAll: true,
      });

      // 4. Re-pair via OS external link on an unauthorized connection calls paired() -> transitions back to open!
      pairedNow = true;
      fake.emitExternalAdd({ ok: true, id: "remote-existing" });
      expect(seen1.at(-1)).toEqual({
        result: { ok: true, id: "remote-existing" },
        inAll: true,
      });
      await flushMicrotasks();
      expect(existingConn.status.get()).toBe("open");

      unsub1();
    } finally {
      dispose();
    }
  });

  it("sanitizes out-of-contract failure reasons on manage.add and onExternalAdd, and merges partial connections preload", async () => {
    const fake = createMemoryDesktopBridge();
    const fetchMock = vi.fn(async () => makeJsonResponse(CONTRACT_OK, 200));
    const { slot, dispose } = createConnectionSlot(fake.bridge, { fetch: fetchMock });
    try {
      const seenExternal: unknown[] = [];
      const unsub = slot.manage.onExternalAdd((res) => seenExternal.push(res));

      // Out-of-contract server string collapses to "unreachable" and strips retryAfterMs.
      fake.setNextAddResult({ ok: false, reason: "internal_sql_error_10.0.0.1", retryAfterMs: 4_000 });
      expect(await slot.manage.add("fleet://join?token=abc")).toEqual({ ok: false, reason: "unreachable" });

      // retryAfterMs is kept only for too_many_attempts and busy.
      fake.setNextAddResult({ ok: false, reason: "remote_link_rejected", retryAfterMs: 2_000 });
      expect(await slot.manage.add("fleet://join?token=abc")).toEqual({ ok: false, reason: "remote_link_rejected" });
      fake.setNextAddResult({ ok: false, reason: "busy", retryAfterMs: 1_500 });
      expect(await slot.manage.add("fleet://join?token=abc")).toEqual({ ok: false, reason: "busy", retryAfterMs: 1_500 });

      // Same allowlist applies to OS-initiated externalAdd events.
      fake.emitExternalAdd({ ok: false, reason: "raw_upstream_exception", retryAfterMs: 9_000 });
      expect(seenExternal).toEqual([{ ok: false, reason: "unreachable" }]);
      unsub();
    } finally {
      dispose();
    }

    // Partial preload for `connections` resolves as `preload-partial` with zero fake fill-in:
    // real methods forward to preload, and missing methods reject with `bridge_unavailable:*`.
    const realAdd = vi.fn(async () => ({ ok: true as const, id: "remote-real" }));
    const resolved = resolveDesktopBridge({
      fleetDesktop: {
        bootstrap: fake.bridge.bootstrap,
        connections: { add: realAdd },
        on: {
          connectionsChanged: () => () => {},
          connectionsExternalAdd: () => () => {},
        },
      },
    });
    expect(resolved.mode).toBe("preload");
    expect(resolved.fake).toBeUndefined();
    expect("fake" in resolved).toBe(false);
    expect(resolved.domainSources.connections).toBe("preload-partial");
    expect(resolved.missingMethods).not.toContain("connections.add");
    expect(resolved.missingMethods).toContain("connections.join");
    expect(await resolved.bridge.connections.add({ accessLink: "fleet://join?x=1" })).toEqual({
      ok: true,
      id: "remote-real",
    });
    expect(realAdd).toHaveBeenCalledTimes(1);
    await expect(resolved.bridge.connections.join({ id: "home", cause: "open" })).rejects.toThrow(
      /bridge_unavailable:connections\.join/u,
    );
  });

  it("coalesces socketAck across 50 MiB of 1 KiB frames within budget and recovers 100% of credits after forced rate-limit rejections", async () => {
    vi.useFakeTimers();
    try {
      const fake = createMemoryDesktopBridge();
      const TOTAL_BYTES = 50 * 1024 * 1024;
      const FRAME_BYTES = 1024;
      const TOTAL_FRAMES = TOTAL_BYTES / FRAME_BYTES; // 51,200 frames
      let ackCalls = 0;
      let ackRejectedCalls = 0;
      let totalAckedBytes = 0;
      let forcedRejectsRemaining = 5;

      const wrappedBridge = {
        ...fake.bridge,
        connections: {
          ...fake.bridge.connections,
          socketAck: vi.fn(async (input: { readonly socketId: string; readonly bytes: number }) => {
            ackCalls += 1;
            if (forcedRejectsRemaining > 0 && ackCalls % 17 === 0) {
              forcedRejectsRemaining -= 1;
              ackRejectedCalls += 1;
              throw new Error("bridge_rejected:rate_limited");
            }
            totalAckedBytes += input.bytes;
            return { ok: true as const };
          }),
        },
      };

      fake.setNextSocketOpenResult({ ok: true, socketId: "sock-50m", grant: {} });
      const handle = createDesktopConnectionTransport(
        wrappedBridge,
        { id: "home", kind: "home", closed: false },
      );
      try {
        const opened = await handle.transport.openSocket("chat", { objectiveId: "obj-1" });
        let deliveredBytes = 0;
        opened.socket.onmessage = (ev) => {
          deliveredBytes += ev.data instanceof ArrayBuffer ? ev.data.byteLength : String(ev.data).length;
        };

        const chunk = new Uint8Array(FRAME_BYTES);
        // Simulate a fast 50 MiB stream in 1 KiB frames (64 frames per 2ms tick -> ~1.6s total)
        for (let offset = 0; offset < TOTAL_FRAMES; offset += 64) {
          for (let j = 0; j < 64 && offset + j < TOTAL_FRAMES; j += 1) {
            fake.emitSocketMessage("sock-50m", chunk);
          }
          await vi.advanceTimersByTimeAsync(2);
        }
        // Let any remaining tail timer and rate-limit retry backoff drain completely.
        await vi.advanceTimersByTimeAsync(1_000);

        expect(deliveredBytes).toBe(TOTAL_BYTES);
        expect(totalAckedBytes).toBe(TOTAL_BYTES);
        expect(ackRejectedCalls).toBe(5);
        // 50 MiB coalesced at >=128 KiB/ack stays well inside the 240 + 120/s socketAck budget (~400 calls, not 51,200).
        expect(ackCalls).toBeLessThanOrEqual(420);
      } finally {
        handle.dispose();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves FIFO order, retries rate-limited socketSend/socketClose/cancelRelay/setClosed with zero loss, and fails closed when send retries exhaust", async () => {
    vi.useFakeTimers();
    try {
      const fake = createMemoryDesktopBridge();
      const receivedSends: Array<string | Uint8Array> = [];
      let failNextSendCount = 3;
      let failAllSends = false;
      let failNextCloseCount = 2;
      let failNextCancelCount = 2;
      let failNextSetClosedCount = 2;
      const canceledIds: string[] = [];
      let setClosedSuccess = 0;
      let socketCloseSuccess = 0;

      const wrappedBridge = {
        ...fake.bridge,
        connections: {
          ...fake.bridge.connections,
          socketSend: vi.fn(async (input: { readonly socketId: string; readonly data: string | Uint8Array }) => {
            if (failAllSends) {
              throw new Error("bridge_rejected:rate_limited");
            }
            if (failNextSendCount > 0) {
              failNextSendCount -= 1;
              throw new Error("bridge_rejected:rate_limited");
            }
            receivedSends.push(input.data);
            return { ok: true };
          }),
          socketClose: vi.fn(async () => {
            if (failNextCloseCount > 0) {
              failNextCloseCount -= 1;
              throw new Error("bridge_rejected:rate_limited");
            }
            socketCloseSuccess += 1;
            return { ok: true as const };
          }),
          cancelRelay: vi.fn(async (input: { readonly relayId: string }) => {
            if (failNextCancelCount > 0) {
              failNextCancelCount -= 1;
              throw new Error("bridge_rejected:rate_limited");
            }
            canceledIds.push(input.relayId);
            return { ok: true as const };
          }),
          setClosed: vi.fn(async () => {
            if (failNextSetClosedCount > 0) {
              failNextSetClosedCount -= 1;
              throw new Error("bridge_rejected:rate_limited");
            }
            setClosedSuccess += 1;
            return { ok: true as const };
          }),
        },
      };

      const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError"));
          }, { once: true });
        });
      });

      const handle = createDesktopConnectionTransport(
        wrappedBridge,
        { id: "remote-1", kind: "remote", closed: false },
        { fetch: fetchMock },
      );

      try {
        // 1) setClosed(true) retries after rate-limit rejections until persisted.
        handle.transport.closedFlag.set(true);
        await vi.advanceTimersByTimeAsync(500);
        expect(setClosedSuccess).toBe(1);

        // 2) cancelRelay retries after rate-limit rejections so 0 relays leak.
        const ac = new AbortController();
        const reqPromise = handle.transport.request("/api/v1/slow", { signal: ac.signal });
        ac.abort(new DOMException("cancel", "AbortError"));
        await expect(reqPromise).rejects.toThrow();
        await vi.advanceTimersByTimeAsync(500);
        expect(canceledIds).toHaveLength(1);

        // 3) socketSend: strict FIFO order across string and binary frames without coalescing.
        fake.setNextSocketOpenResult({ ok: true, socketId: "sock-fifo", grant: {} });
        const opened = await handle.transport.openSocket("chat", { objectiveId: "obj-1" });
        const enc = new TextEncoder();
        opened.socket.send(enc.encode("A")); // head (in-flight, fails 3 times before succeeding)
        opened.socket.send(enc.encode("B"));
        opened.socket.send(enc.encode("C"));
        opened.socket.send(JSON.stringify({ type: "ping" }));
        opened.socket.send(enc.encode("D"));
        await vi.advanceTimersByTimeAsync(1_000);

        const dec = new TextDecoder();
        const decodedFrames = receivedSends.map((item) => (typeof item === "string" ? `STR:${item}` : `BIN:${dec.decode(item)}`));
        expect(decodedFrames).toEqual([
          "BIN:A",
          "BIN:B",
          "BIN:C",
          `STR:${JSON.stringify({ type: "ping" })}`,
          "BIN:D",
        ]);

        // 4) socketClose retries after rate-limit rejection.
        opened.socket.close(1000, "done");
        await vi.advanceTimersByTimeAsync(500);
        expect(socketCloseSuccess).toBe(1);

        // 5) Persistent socketSend rejection fails closed (onerror + onclose 1011, zero silent loss).
        failAllSends = true;
        fake.setNextSocketOpenResult({ ok: true, socketId: "sock-fail", grant: {} });
        const openedFail = await handle.transport.openSocket("chat", { objectiveId: "obj-1" });
        let errorCount = 0;
        let closedEvent: { code: number; reason: string } | null = null;
        openedFail.socket.onerror = () => { errorCount += 1; };
        openedFail.socket.onclose = (ev) => { closedEvent = ev; };
        openedFail.socket.send(enc.encode("MUST_NOT_DROP_SILENTLY"));
        await vi.advanceTimersByTimeAsync(5_000);
        expect(errorCount).toBe(1);
        expect(closedEvent).toEqual({ code: 1011, reason: "socket_send_failed" });
      } finally {
        handle.dispose();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("forwards optional BridgeConnectionRecord.machineId onto ServerConnection and stays backward-compatible when omitted", () => {
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        connections: {
          all: [
            { id: "home", machineId: "home", kind: "home", label: "Home", closed: true, requiresJoin: false },
            { id: "wsl-7f49db58-abcd", machineId: "7f49db58-abcd", kind: "remote", label: "Ubuntu", closed: true, requiresJoin: false },
            { id: "legacy-no-machine-id", kind: "remote", label: "Old Runtime", closed: true, requiresJoin: true },
          ],
          homeId: "home",
          preferredId: "home",
        },
      },
    });
    const fetchMock = vi.fn(async () => makeJsonResponse(CONTRACT_OK, 200));
    const { slot, dispose } = createConnectionSlot(fake.bridge, { fetch: fetchMock });
    try {
      const byId = new Map(slot.all.get().map((conn) => [conn.id, conn]));
      expect(byId.get("home")?.machineId).toBe("home");
      expect(byId.get("wsl-7f49db58-abcd")?.machineId).toBe("7f49db58-abcd");
      expect(byId.get("legacy-no-machine-id")?.machineId).toBeUndefined();
    } finally {
      dispose();
    }
  });

  it("unsubscribes preload socketMessage/socketClosed listeners on quiet close and remote close even without onclose", async () => {
    const fake = createMemoryDesktopBridge();
    let activeMsgListeners = 0;
    let activeCloseListeners = 0;
    const origOnMsg = fake.bridge.on.socketMessage;
    const origOnClose = fake.bridge.on.socketClosed;
    const trackedBridge = {
      ...fake.bridge,
      on: {
        ...fake.bridge.on,
        socketMessage(listener: Parameters<typeof origOnMsg>[0]) {
          activeMsgListeners += 1;
          const unsub = origOnMsg(listener);
          let removed = false;
          return () => {
            if (removed) return;
            removed = true;
            activeMsgListeners -= 1;
            unsub();
          };
        },
        socketClosed(listener: Parameters<typeof origOnClose>[0]) {
          activeCloseListeners += 1;
          const unsub = origOnClose(listener);
          let removed = false;
          return () => {
            if (removed) return;
            removed = true;
            activeCloseListeners -= 1;
            unsub();
          };
        },
      },
    };

    const handle = createDesktopConnectionTransport(
      trackedBridge,
      { id: "home", kind: "home", closed: false },
    );
    try {
      // 1) Quiet close without assigning onclose/onmessage releases both bridge listeners immediately.
      fake.setNextSocketOpenResult({ ok: true, socketId: "sock-quiet-1", grant: {} });
      const s1 = await handle.transport.openSocket("chat", {});
      expect(activeMsgListeners).toBe(1);
      expect(activeCloseListeners).toBe(1);
      fake.emitSocketMessage("sock-quiet-1", "buffered-before-close");
      s1.socket.close(1000, "quiet_close");
      expect(activeMsgListeners).toBe(0);
      expect(activeCloseListeners).toBe(0);

      // 2) Remote close without assigning onclose releases both bridge listeners while preserving pre-attach buffering.
      fake.setNextSocketOpenResult({ ok: true, socketId: "sock-remote-2", grant: {} });
      const s2 = await handle.transport.openSocket("chat", {});
      expect(activeMsgListeners).toBe(1);
      expect(activeCloseListeners).toBe(1);
      fake.emitSocketMessage("sock-remote-2", "early-frame");
      fake.emitSocketClosed("sock-remote-2", 1000, "remote_done");
      expect(activeMsgListeners).toBe(0);
      expect(activeCloseListeners).toBe(0);

      // Pre-attach FIFO delivery still works if caller later attaches handlers.
      const delivered: string[] = [];
      s2.socket.onmessage = (ev) => delivered.push(`msg:${String(ev.data)}`);
      s2.socket.onclose = (ev) => delivered.push(`close:${ev.code}`);
      expect(delivered).toEqual(["msg:early-frame", "close:1000"]);
    } finally {
      handle.dispose();
    }
  });

  it("handles pre-resolve socketClosed without TDZ error and disposes sockets opened after transport dispose (M18)", async () => {
    const fake = createMemoryDesktopBridge();
    let activeMsgListeners = 0;
    let activeCloseListeners = 0;
    const closedSocketIds: string[] = [];
    let resolveOpen!: (res: { ok: true; socketId: string; grant: Record<string, string> }) => void;

    const origOnMsg = fake.bridge.on.socketMessage;
    const origOnClose = fake.bridge.on.socketClosed;
    const trackedBridge = {
      ...fake.bridge,
      connections: {
        ...fake.bridge.connections,
        socketOpen: () => new Promise<{ readonly ok: true; readonly socketId: string; readonly grant: Readonly<Record<string, string>> }>((resolve) => { resolveOpen = resolve; }),
        socketClose: async (input: { readonly socketId: string }) => {
          closedSocketIds.push(input.socketId);
          return { ok: true as const };
        },
      },
      on: {
        ...fake.bridge.on,
        socketMessage(cb: Parameters<typeof origOnMsg>[0]) {
          activeMsgListeners += 1;
          const unsub = origOnMsg(cb);
          let removed = false;
          return () => {
            if (removed) return;
            removed = true;
            activeMsgListeners -= 1;
            unsub();
          };
        },
        socketClosed(cb: Parameters<typeof origOnClose>[0]) {
          activeCloseListeners += 1;
          const unsub = origOnClose(cb);
          let removed = false;
          return () => {
            if (removed) return;
            removed = true;
            activeCloseListeners -= 1;
            unsub();
          };
        },
      },
    };

    // 1) socketClosed arrives before socketOpen resolves -> no TDZ ReferenceError, listeners = 0, close delivered.
    const handle1 = createDesktopConnectionTransport(trackedBridge, { id: "home", kind: "home", closed: false });
    try {
      const openPromise = handle1.transport.openSocket("chat", {});
      fake.emitSocketClosed("sock-early-close", 1006, "early_drop");
      resolveOpen({ ok: true, socketId: "sock-early-close", grant: {} });
      const opened = await openPromise;
      expect(activeMsgListeners).toBe(0);
      expect(activeCloseListeners).toBe(0);
      let closedCode: number | null = null;
      opened.socket.onclose = (ev) => { closedCode = ev.code; };
      expect(closedCode).toBe(1006);
    } finally {
      handle1.dispose();
    }

    // 2) transport.dispose() called while socketOpen is in flight -> closes & disposes socket on resolution, 0 listeners leaked.
    const handle2 = createDesktopConnectionTransport(trackedBridge, { id: "home", kind: "home", closed: false });
    const pendingOpen = handle2.transport.openSocket("chat", {});
    expect(activeMsgListeners).toBe(1);
    expect(activeCloseListeners).toBe(1);
    handle2.dispose();
    resolveOpen({ ok: true, socketId: "sock-late-open", grant: {} });
    await expect(pendingOpen).rejects.toThrow("transport_disposed");
    expect(activeMsgListeners).toBe(0);
    expect(activeCloseListeners).toBe(0);
    expect(closedSocketIds).toContain("sock-late-open");
  });

  it("serializes Blob and FormData bodies to ArrayBuffer only in WKWebView while passing native bodies through on WebView2", async () => {
    const fake = createMemoryDesktopBridge();
    const seen: Array<{ readonly url: string; readonly contentType: string | null; readonly body: unknown }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        contentType: new Headers(init?.headers).get("content-type"),
        body: init?.body,
      });
      return new Response(JSON.stringify({ id: "att-1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const handle = createDesktopConnectionTransport(
      fake.bridge,
      { id: "home", kind: "home", closed: false },
      { fetch: fetchMock },
    );

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const blob = new Blob([pngBytes], { type: "image/png" });
    const form = new FormData();
    form.append("field", "value");
    form.append("file", blob, "shot.png");

    try {
      // 1) In WKWebView (`data-fleet-webview="webkit"`), Blob and FormData serialize to ArrayBuffer.
      document.documentElement.dataset.fleetWebview = "webkit";
      await handle.transport.request("/api/v1/agent/attachments", {
        method: "POST",
        body: blob,
      });
      expect(seen[0]?.contentType).toBe("image/png");
      expect(seen[0]?.body).toBeInstanceOf(ArrayBuffer);
      expect(new Uint8Array(seen[0]!.body as ArrayBuffer)).toEqual(pngBytes);

      await handle.transport.request("/api/v1/agent/attachments", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: blob,
      });
      expect(seen[1]?.contentType).toBe("application/octet-stream");
      expect(seen[1]?.body).toBeInstanceOf(ArrayBuffer);

      await handle.transport.request("/api/v1/agent/attachments", {
        method: "POST",
        body: form,
      });
      expect(seen[2]?.contentType).toMatch(/^multipart\/form-data;\s*boundary=/iu);
      expect(seen[2]?.body).toBeInstanceOf(ArrayBuffer);
      const multipartText = new TextDecoder().decode(seen[2]!.body as ArrayBuffer);
      expect(multipartText).toContain('name="field"');
      expect(multipartText).toContain("value");
      expect(multipartText).toContain('filename="shot.png"');

      // 2) Outside WKWebView (Windows WebView2 / Chromium), Blob and FormData pass through untouched.
      delete document.documentElement.dataset.fleetWebview;
      await handle.transport.request("/api/v1/agent/attachments", {
        method: "POST",
        body: blob,
      });
      expect(seen[3]?.body).toBe(blob);

      await handle.transport.request("/api/v1/agent/attachments", {
        method: "POST",
        body: form,
      });
      expect(seen[4]?.body).toBe(form);
    } finally {
      delete document.documentElement.dataset.fleetWebview;
      handle.dispose();
    }

    // Direct window.fetch wrapper converts app-origin Blob/FormData but leaves cross-origin Blob untouched.
    const wrapped = createAppOriginFetch(fetchMock, () => "fleet-desktop://app/index.html");
    const directBlob = new Blob(["hello"], { type: "text/plain" });
    await wrapped("/s/home/api/v1/agent/attachments", { method: "POST", body: directBlob });
    expect(seen[5]?.body).toBeInstanceOf(ArrayBuffer);
    expect(seen[5]?.contentType).toBe("text/plain");

    await wrapped("https://example.com/upload", { method: "POST", body: directBlob });
    expect(seen[6]?.body).toBe(directBlob);
  });
});
