import { API_CONTRACT_MAJOR, API_CONTRACT_MINOR } from "@fleet-console/protocol/api/contract";
import type {
  ConnectionTransport,
  RawSocket,
  TransportError,
} from "@fleet-console/screen/connection";
import type { ScreenSlots, ServerAddResult, SocketOpenError } from "@fleet-console/screen/slots";
import { createFakeScreenSlots } from "@fleet-console/screen/testing";
import { describe, expect, it } from "vitest";
import { type MobileBridgeWindow, type NativeLinkResult } from "../bridge.js";
import { createMobileDeviceStorage } from "../device-storage.js";
import { createMobileEntryRuntime } from "../mobile-runtime.js";
import {
  createMobileServerManagement,
  createMobileServerTransport,
} from "../mobile-transport.js";
import { createMultiplexedEventClient } from "../multiplexed-events.js";
import { createMobileServerRuntime } from "../server-runtime.js";

function createFakeWindow(initialServers?: unknown): {
  win: MobileBridgeWindow;
  dispatch(type: string, detail?: unknown): void;
} {
  const listeners = new Map<string, Set<(event: Event) => void>>();
  const win: MobileBridgeWindow = {
    fleetAppearance: { postMessage: () => undefined },
    __fleetMobileServers: initialServers,
    location: { host: "127.44.55.66:45678", protocol: "https:", origin: "https://127.44.55.66:45678" },
    addEventListener(type, listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };
  return {
    win,
    dispatch(type, detail) {
      const ev = { type, detail } as unknown as Event;
      for (const listener of [...(listeners.get(type) ?? [])]) {
        listener(ev);
      }
    },
  };
}

describe("createMobileServerTransport", () => {
  it("relays server responses including 401/404, translates gateway errors, and preserves caller abort errors", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    let nextHandler: (url: string, init?: RequestInit) => Promise<Response> = async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 });

    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? "GET" });
      return nextHandler(url, init);
    };

    const eventClient = createMultiplexedEventClient({ fetch: fakeFetch });
    const transport = createMobileServerTransport({
      serverId: "srv-1",
      initiallyClosed: false,
      eventClient,
      fetch: fakeFetch,
      locationHost: () => "127.10.20.30:40000",
    });

    // Server 401 and 404 pass through untouched (never rejected)
    nextHandler = async () => new Response(JSON.stringify({ error: "unauthorized", reason: "reclaimed" }), { status: 401 });
    const r401 = await transport.request("/api/v1/status");
    expect(r401.status).toBe(401);
    expect(calls.at(-1)?.url).toBe("/s/srv-1/api/v1/status");

    nextHandler = async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    const r404 = await transport.request("/api/v1/contract");
    expect(r404.status).toBe(404);

    // Gateway errors reject with TransportError
    const expectTransportError = async (expected: TransportError["transport"]) => {
      let err: unknown = null;
      try {
        await transport.request("/api/v1/status");
      } catch (caught) {
        err = caught;
      }
      expect(err).toBeInstanceOf(Error);
      expect((err as TransportError).transport).toBe(expected);
    };

    for (const gwCode of ["pin_mismatch", "unpaired"]) {
      nextHandler = async () =>
        new Response(JSON.stringify({ error: { code: gwCode } }), {
          status: gwCode === "unpaired" ? 401 : 502,
          headers: { "X-Fleet-Gateway-Error": gwCode },
        });
      await expectTransportError("pairing-needed");
    }

    for (const gwCode of ["unreachable", "busy", "unknown_server", "closed"]) {
      nextHandler = async () =>
        new Response(JSON.stringify({ error: { code: gwCode } }), {
          status: 502,
          headers: { "X-Fleet-Gateway-Error": gwCode },
        });
      await expectTransportError("unreachable");
    }

    // Network rejection -> TransportError("unreachable")
    nextHandler = async () => { throw new TypeError("Failed to fetch"); };
    await expectTransportError("unreachable");

    // Caller AbortSignal abort -> rejects with abort error AS-IS (NOT wrapped in TransportError!)
    const ac = new AbortController();
    const abortReason = new DOMException("caller cancelled", "AbortError");
    ac.abort(abortReason);
    let abortCaught: unknown = null;
    try {
      await transport.request("/api/v1/status", { signal: ac.signal });
    } catch (caught) {
      abortCaught = caught;
    }
    expect(abortCaught).toBe(abortReason);
    expect((abortCaught as { transport?: unknown }).transport).toBeUndefined();

    // In-flight abort thrown by fetch also passes through as-is
    const ac2 = new AbortController();
    nextHandler = async () => {
      ac2.abort();
      throw new DOMException("Aborted", "AbortError");
    };
    let inFlightAbort: unknown = null;
    try {
      await transport.request("/api/v1/status", { signal: ac2.signal });
    } catch (caught) {
      inFlightAbort = caught;
    }
    expect((inFlightAbort as Error).name).toBe("AbortError");
    expect((inFlightAbort as { transport?: unknown }).transport).toBeUndefined();

    expect(transport.mediaUrl("/api/v1/files/1")).toBe("/s/srv-1/api/v1/files/1");
    expect(transport.socketPrimitives.webSocketUrl("/api/v1/agent/ws?ticket=t")).toBe(
      "wss://127.10.20.30:40000/s/srv-1/api/v1/agent/ws?ticket=t",
    );

    eventClient.dispose();
  });

  it("routes join strictly by cause alone (never by local closed state) and maps every JoinOutcome including 204 access:null", async () => {
    const endpoints: string[] = [];
    let nextBody: unknown = { ok: true, access: null };

    const fakeFetch: typeof globalThis.fetch = async (input) => {
      endpoints.push(String(input));
      return new Response(JSON.stringify(nextBody), { status: 200 });
    };

    const eventClient = createMultiplexedEventClient({ fetch: fakeFetch });

    // Start with initiallyClosed = true to prove `open` and `session-lost` STILL route to `/attach`, not `/reopen`!
    const closedTransport = createMobileServerTransport({
      serverId: "srv-c",
      initiallyClosed: true,
      eventClient,
      fetch: fakeFetch,
    });

    // 1. cause "open" -> /attach (even while closedFlag is true)
    nextBody = { ok: false, reason: "closed" };
    expect(await closedTransport.join("open")).toEqual({ kind: "ended", reason: "closed" });
    expect(endpoints.at(-1)).toBe("/app/v1/servers/srv-c/attach");

    // 2. cause "session-lost" -> /attach (even while closedFlag is true)
    expect(await closedTransport.join("session-lost")).toEqual({ kind: "ended", reason: "closed" });
    expect(endpoints.at(-1)).toBe("/app/v1/servers/srv-c/attach");

    // 3. cause "reopen" -> /reopen (and 204 bodyless join yields access: null, NEVER "full"!)
    nextBody = { ok: true, access: null };
    expect(await closedTransport.join("reopen")).toEqual({ kind: "joined", access: null });
    expect(endpoints.at(-1)).toBe("/app/v1/servers/srv-c/reopen");

    // 4. Even when closedFlag is false, cause "reopen" STILL routes to /reopen and "open"/"session-lost" route to /attach
    nextBody = { ok: true, access: "monitoring" };
    expect(await closedTransport.join("reopen")).toEqual({ kind: "joined", access: "monitoring" });
    expect(endpoints.at(-1)).toBe("/app/v1/servers/srv-c/reopen");

    nextBody = { ok: true, access: "full" };
    expect(await closedTransport.join("open")).toEqual({ kind: "joined", access: "full" });
    expect(endpoints.at(-1)).toBe("/app/v1/servers/srv-c/attach");

    // 5. Server 401 reason forwarded as serverReason -> ended
    nextBody = { ok: false, reason: "unauthorized", serverReason: "owner_revoked" };
    expect(await closedTransport.join("session-lost")).toEqual({ kind: "ended", reason: "owner_revoked" });

    // 6. Pairing-needed failure codes (spec §4.3 exact table)
    for (const reason of ["unauthorized", "host_mismatch", "pin_mismatch"]) {
      nextBody = { ok: false, reason };
      expect(await closedTransport.join("open")).toEqual({ kind: "pairing-needed" });
    }

    // 7. Unreachable / rate-limit failure codes with retryAfterSeconds -> retryAfterMs
    nextBody = { ok: false, reason: "too_many_attempts", retryAfterSeconds: 12 };
    expect(await closedTransport.join("open")).toEqual({ kind: "unreachable", retryAfterMs: 12000 });

    nextBody = { ok: false, reason: "unreachable" };
    expect(await closedTransport.join("open")).toEqual({ kind: "unreachable", retryAfterMs: null });

    eventClient.dispose();
  });

  it("sends POST /close only on closedFlag.set(true), never on set(false), and maps gateway ticket refusals", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    let ticketGwError: string | null = null;

    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? "GET" });
      if (ticketGwError) {
        return new Response(JSON.stringify({ error: { code: ticketGwError } }), {
          status: 502,
          headers: { "X-Fleet-Gateway-Error": ticketGwError },
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const eventClient = createMultiplexedEventClient({ fetch: fakeFetch });
    const transport = createMobileServerTransport({
      serverId: "srv-flag",
      initiallyClosed: false,
      eventClient,
      fetch: fakeFetch,
      locationHost: () => "127.0.0.1:44444",
    });

    expect(transport.closedFlag.get()).toBe(false);
    transport.closedFlag.set(false);
    expect(calls).toHaveLength(0);

    transport.closedFlag.set(true);
    expect(transport.closedFlag.get()).toBe(true);
    expect(calls).toEqual([{ url: "/app/v1/servers/srv-flag/close", method: "POST" }]);

    transport.closedFlag.set(false);
    expect(transport.closedFlag.get()).toBe(false);
    expect(calls).toHaveLength(1); // set(false) MUST NOT call native!

    // Ticket primitive maps gateway pin_mismatch / unpaired -> SocketOpenError("unreachable", "unauthorized")
    for (const gwErr of ["pin_mismatch", "unpaired"]) {
      ticketGwError = gwErr;
      let err: unknown = null;
      try {
        await transport.socketPrimitives.requestTicket("/api/v1/agent/ticket", {});
      } catch (caught) {
        err = caught;
      }
      expect((err as SocketOpenError).kind).toBe("unreachable");
      expect((err as SocketOpenError).code).toBe("unauthorized");
    }

    ticketGwError = "busy";
    let busyErr: unknown = null;
    try {
      await transport.socketPrimitives.requestTicket("/api/v1/agent/ticket", {});
    } catch (caught) {
      busyErr = caught;
    }
    expect((busyErr as SocketOpenError).kind).toBe("unreachable");
    expect((busyErr as SocketOpenError).code).toBe("busy");

    eventClient.dispose();
  });

  it("wires openSocket through shared openTicketedSocket with relay URL, grant filtering, pre-handler buffering, and error mapping", async () => {
    const ticketCalls: Array<{ url: string; body: unknown }> = [];
    const openedUrls: string[] = [];
    const createdSockets: Array<RawSocket & { emitOpen(): void; emitMessage(data: unknown): void }> = [];

    let nextTicketResponse: () => Response = () =>
      new Response(JSON.stringify({ ticket: "tk-1", ttlMs: 10_000, sessionId: "sess-1" }), { status: 200 });

    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      ticketCalls.push({ url: String(input), body });
      return nextTicketResponse();
    };

    const createFakeSocket = (url: string): RawSocket => {
      openedUrls.push(url);
      const sock = {
        binaryType: "blob",
        readyState: 0,
        onopen: null as RawSocket["onopen"],
        onmessage: null as RawSocket["onmessage"],
        onclose: null as RawSocket["onclose"],
        onerror: null as RawSocket["onerror"],
        send() {},
        close() {
          sock.readyState = 3;
        },
        emitOpen() {
          sock.readyState = 1;
          sock.onopen?.({});
        },
        emitMessage(data: unknown) {
          sock.onmessage?.({ data });
        },
      };
      createdSockets.push(sock);
      return sock;
    };

    const eventClient = createMultiplexedEventClient({ fetch: fakeFetch });
    const transport = createMobileServerTransport({
      serverId: "srv-ws",
      initiallyClosed: false,
      eventClient,
      fetch: fakeFetch,
      locationHost: () => "127.10.20.30:40000",
      createWebSocket: createFakeSocket,
    });

    // 1. Chat socket: ticket POST -> wss relay upgrade -> early frames buffered before onmessage attaches
    const firstChatPromise = transport.openSocket("chat", { sessionId: "sess-1" });
    await new Promise((r) => setTimeout(r, 0));
    expect(ticketCalls[0]).toEqual({
      url: "/s/srv-ws/api/v1/agent/ticket",
      body: { sessionId: "sess-1", channel: "chat" },
    });
    expect(openedUrls[0]).toBe("wss://127.10.20.30:40000/s/srv-ws/api/v1/agent/ws?ticket=tk-1");
    createdSockets[0]!.emitOpen();
    createdSockets[0]!.emitMessage("early-banner");
    const firstOpened = await firstChatPromise;
    expect(firstOpened.grant).toEqual({ sessionId: "sess-1" });
    const received: unknown[] = [];
    firstOpened.socket.onmessage = (ev) => received.push(ev.data);
    expect(received).toEqual(["early-banner"]);

    // 2. Chat socket adds channel: "chat" and upgrades via /s/<id>/api/v1/agent/ws
    nextTicketResponse = () =>
      new Response(JSON.stringify({ ticket: "tk-chat", ttlMs: 10_000, cursor: 42 }), { status: 200 });
    const chatPromise = transport.openSocket("chat", { conversationId: "conv-1" });
    await new Promise((r) => setTimeout(r, 0));
    expect(ticketCalls[1]).toEqual({
      url: "/s/srv-ws/api/v1/agent/ticket",
      body: { conversationId: "conv-1", channel: "chat" },
    });
    expect(openedUrls[1]).toBe("wss://127.10.20.30:40000/s/srv-ws/api/v1/agent/ws?ticket=tk-chat");
    createdSockets[1]!.emitOpen();
    const chatOpened = await chatPromise;
    expect(chatOpened.grant).toEqual({ cursor: 42 });

    // 2b. Remote stream socket uses dedicated viewer ticket & WS path without chat channel injection
    nextTicketResponse = () =>
      new Response(JSON.stringify({ ticket: "tk-stream", ttlMs: 10_000, role: "viewer" }), { status: 200 });
    const streamPromise = transport.openSocket("remote-stream", {});
    await new Promise((r) => setTimeout(r, 0));
    expect(ticketCalls[2]).toEqual({
      url: "/s/srv-ws/api/v1/remote-stream/ticket",
      body: {},
    });
    expect(openedUrls[2]).toBe("wss://127.10.20.30:40000/s/srv-ws/api/v1/remote-stream/ws?ticket=tk-stream");
    createdSockets[2]!.emitOpen();
    const streamOpened = await streamPromise;
    expect(streamOpened.grant).toEqual({ role: "viewer" });

    // 3. Server 401 -> unreachable/unauthorized; server 403 -> refused; gateway pin_mismatch -> unreachable/unauthorized
    nextTicketResponse = () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
    await expect(transport.openSocket("chat", {})).rejects.toMatchObject({
      kind: "unreachable",
      code: "unauthorized",
    });

    nextTicketResponse = () => new Response(JSON.stringify({ error: "read_only" }), { status: 403 });
    await expect(transport.openSocket("chat", {})).rejects.toMatchObject({
      kind: "refused",
      code: "read_only",
    });

    nextTicketResponse = () =>
      new Response(JSON.stringify({ error: { code: "pin_mismatch" } }), {
        status: 502,
        headers: { "X-Fleet-Gateway-Error": "pin_mismatch" },
      });
    await expect(transport.openSocket("chat", {})).rejects.toMatchObject({
      kind: "unreachable",
      code: "unauthorized",
    });

    eventClient.dispose();
  });
});

describe("createMobileServerManagement & createMobileServerRuntime", () => {
  it("handles add, forget (purging c:<id>: local storage), rename, and async scanAccessLink", async () => {
    const { win, dispatch } = createFakeWindow();
    const storage = createMobileDeviceStorage({
      initialValues: { "c:srv-1:rail": "1", "c:srv-2:rail": "2", "fleet-console.ui": "3" },
      postMessage: () => undefined,
    });

    let scanPollCount = 0;
    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url === "/app/v1/servers" && init?.method === "POST") {
        return new Response(JSON.stringify({ ok: true, id: "srv-new" }), { status: 200 });
      }
      if (url === "/app/v1/servers/srv-1" && init?.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      if (url === "/app/v1/servers/srv-2/label" && init?.method === "PUT") {
        return new Response(null, { status: 204 });
      }
      if (url === "/app/v1/scan" && init?.method === "POST") {
        return new Response(JSON.stringify({ request: "req-7" }), { status: 202 });
      }
      if (url === "/app/v1/scan/req-7" && init?.method === "GET") {
        scanPollCount += 1;
        if (scanPollCount === 1) return new Response(null, { status: 204 });
        return new Response(JSON.stringify({ accessLink: "fleet://join?code=abc" }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    };

    const bundle = createMobileServerManagement({
      win,
      fetch: fakeFetch,
      onServerForgotten: (id) => storage.removeByPrefixLocal(`c:${id}:`),
    });

    expect(await bundle.manage.add("fleet://join?code=xyz")).toEqual({ ok: true, id: "srv-new" });
    await bundle.manage.forget("srv-1");
    expect(storage.get("c:srv-1:rail")).toBeNull();
    expect(storage.get("c:srv-2:rail")).toBe("2");
    expect(storage.get("fleet-console.ui")).toBe("3");

    await bundle.manage.rename("srv-2", "Renamed");

    // Async QR scan: immediate poll after pendingScans.set returns 204, then resolves on fleet-mobile-call -> 200
    const scanPromise = bundle.manage.scanAccessLink!();
    await new Promise((r) => setTimeout(r, 0));
    dispatch("fleet-mobile-call", { request: "other-req" });
    dispatch("fleet-mobile-call", { request: "req-7" }); // 200 ready
    expect(await scanPromise).toBe("fleet://join?code=abc");

    // Race case: fleet-mobile-call arrives BEFORE POST /app/v1/scan resolves (before pendingScans.set).
    // The immediate GET right after pendingScans.set must catch the 200 result without hanging!
    let resolveEarlyPost!: (res: Response) => void;
    const raceBundle = createMobileServerManagement({
      win,
      fetch: async (input, init) => {
        const url = String(input);
        if (url === "/app/v1/scan" && init?.method === "POST") {
          return await new Promise<Response>((resolve) => {
            resolveEarlyPost = resolve;
          });
        }
        if (url === "/app/v1/scan/req-early" && init?.method === "GET") {
          return new Response(JSON.stringify({ accessLink: "fleet://join?code=early" }), { status: 200 });
        }
        return new Response(null, { status: 404 });
      },
    });
    const earlyScanPromise = raceBundle.manage.scanAccessLink!();
    await new Promise((r) => setTimeout(r, 0));
    // Event fires BEFORE POST /app/v1/scan has returned!
    dispatch("fleet-mobile-call", { request: "req-early" });
    resolveEarlyPost(new Response(JSON.stringify({ request: "req-early" }), { status: 202 }));
    expect(await earlyScanPromise).toBe("fleet://join?code=early");

    raceBundle.dispose();
    bundle.dispose();
  });

  it("wires real createConnection directly, preserves identity, calls paired(), and deduplicates online wakes within 1s", async () => {
    const { win, dispatch } = createFakeWindow({
      v: 1,
      preferred: "srv-2",
      servers: [
        { id: "srv-1", label: "Alpha", letters: "A", tone: "teal", state: "unpaired" },
        { id: "srv-2", label: "Beta", letters: "B", tone: "indigo", state: "ready" },
        { id: "srv-3", label: "Gamma", letters: "G", tone: "rose", state: "closed" },
      ],
    });

    const attachCallsById = new Map<string, number>();
    const contractCallsById = new Map<string, number>();
    let srv1PairedNow = false;
    let srv2CompatibleNow = false;
    let fakeNow = 10_000;
    const wakes: string[] = [];
    const pairedIds: string[] = [];

    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url === "/app/v1/servers" && init?.method === "POST") {
        srv1PairedNow = true;
        return new Response(JSON.stringify({ ok: true, id: "srv-1" }), { status: 200 });
      }
      const attachMatch = /^\/app\/v1\/servers\/([^/]+)\/attach$/.exec(url);
      if (attachMatch && init?.method === "POST") {
        const id = attachMatch[1]!;
        attachCallsById.set(id, (attachCallsById.get(id) ?? 0) + 1);
        if (id === "srv-1" && !srv1PairedNow) {
          return new Response(JSON.stringify({ ok: false, reason: "unauthorized" }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, access: id === "srv-2" && !srv2CompatibleNow ? null : "full" }), { status: 200 });
      }
      const contractMatch = /^\/s\/([^/]+)\/api\/v1\/contract$/.exec(url);
      if (contractMatch) {
        const id = contractMatch[1]!;
        contractCallsById.set(id, (contractCallsById.get(id) ?? 0) + 1);
        if (id === "srv-2" && !srv2CompatibleNow) {
          return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
        }
        return new Response(
          JSON.stringify({
            contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
            server: { id: `server-${id}`, version: "1.324.0" },
            capabilities: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(null, { status: 204 });
    };

    const runtime = createMobileServerRuntime({
      win,
      fetch: fakeFetch,
      now: () => fakeNow,
      onWake: (r) => wakes.push(r),
      onPaired: (id) => pairedIds.push(id),
    });

    await new Promise((r) => setTimeout(r, 20));

    expect(runtime.preferred).toBe("srv-2");
    expect(runtime.connectionSlot.home).toBeNull();
    const initialConns = runtime.connectionSlot.all.get();
    expect(initialConns.map((c) => c.id)).toEqual(["srv-1", "srv-2", "srv-3"]);
    expect(initialConns[0]!.detail.get()).toBeNull();
    expect(initialConns[0]!.status.get()).toBe("unauthorized");
    expect(initialConns[1]!.status.get()).toBe("incompatible");
    expect(initialConns[2]!.status.get()).toBe("closed");

    // 1. Online wake deduplication: native fleet-mobile-lifecycle "online" + window "online" within 1s fires ONCE!
    dispatch("fleet-mobile-lifecycle", { type: "online" });
    fakeNow += 250;
    dispatch("online");
    expect(wakes).toEqual(["online"]);
    // After 1000ms elapses, a subsequent "online" wakes again.
    fakeNow += 1_000;
    dispatch("online");
    expect(wakes).toEqual(["online", "online"]);
    await new Promise((r) => setTimeout(r, 20));

    // 2. Resume wakes ALL connections regardless of status -> incompatible srv-2 re-checks and opens!
    srv2CompatibleNow = true;
    const srv2ContractsBefore = contractCallsById.get("srv-2") ?? 0;
    dispatch("fleet-mobile-lifecycle", { type: "resume" });
    await new Promise((r) => setTimeout(r, 20));
    expect(wakes).toEqual(["online", "online", "resume"]);
    expect((contractCallsById.get("srv-2") ?? 0) > srv2ContractsBefore).toBe(true);
    expect(initialConns[1]!.status.get()).toBe("open");

    // 3. manage.add returning existing srv-1 id calls paired() -> real createConnection transitions unauthorized -> open!
    await runtime.manage.add("fleet://join?code=repaired");
    await new Promise((r) => setTimeout(r, 20));
    expect(pairedIds).toEqual(["srv-1"]);
    expect(initialConns[0]!.status.get()).toBe("open");

    // 4. fleet-mobile-servers preserves existing connection identity, updates label/mark,
    //    fires paired() on unpaired -> ready, and disposes removed servers
    dispatch("fleet-mobile-servers", {
      v: 1,
      preferred: "srv-1", // preferred is read once at mount so runtime.preferred stays "srv-2"
      servers: [
        { id: "srv-1", label: "Alpha New", letters: "A", tone: "teal", state: "ready" },
        { id: "srv-2", label: "Beta Renamed", letters: "B", tone: "indigo", state: "ready" },
      ],
    });
    const nextConns = runtime.connectionSlot.all.get();
    expect(nextConns).toHaveLength(2);
    expect(nextConns[0]).toBe(initialConns[0]);
    expect(nextConns[1]).toBe(initialConns[1]);
    expect(nextConns[0]!.label.get()).toBe("Alpha New");
    expect(nextConns[1]!.label.get()).toBe("Beta Renamed");
    expect(pairedIds).toEqual(["srv-1", "srv-1"]);
    expect(runtime.preferred).toBe("srv-2");

    runtime.dispose();
  });

  it("matches @fleet-console/screen/slots, connection, and testing fake-slots types", () => {
    const { win } = createFakeWindow();
    const entry = createMobileEntryRuntime({ win, doc: null });
    const fake = createFakeScreenSlots({ routeBase: "/console", layout: "compact", home: null });

    // Compile-time + runtime contract compatibility between real mobile slots and screen fake-slots
    const realSlots: ScreenSlots = entry.slots;
    const fakeSlots: ScreenSlots = fake.slots;
    const transport: ConnectionTransport = createMobileServerTransport({
      serverId: "srv-type",
      initiallyClosed: false,
      eventClient: entry.serverRuntime.eventClient,
    });

    expect(realSlots.shell.routeBase).toBe(fakeSlots.shell.routeBase);
    expect(realSlots.shell.layout).toBe(fakeSlots.shell.layout);
    expect(realSlots.connections.home).toBeNull();
    expect(realSlots.pages).toBeNull();
    expect(realSlots.updates).toBeNull();
    expect(typeof transport.request).toBe("function");
    expect(typeof transport.join).toBe("function");
    expect(typeof transport.openEvents).toBe("function");
    expect(typeof transport.openSocket).toBe("function");
    expect(typeof transport.mediaUrl).toBe("function");

    entry.dispose();
  });

  it("delivers consecutive identical fleet-mobile-link-result failures and invokes paired() on pin_mismatch recovery even when native state stayed ready", async () => {
    const { win, dispatch } = createFakeWindow({
      v: 1,
      preferred: "srv-pin",
      servers: [
        // Native state stays "ready" because pairing cookie still exists, yet TLS pin rotated!
        { id: "srv-pin", label: "Pinned", letters: "P", tone: "cerulean", state: "ready" },
      ],
    });

    let pinRotated = true;
    const pairedIds: string[] = [];
    const seenResults: NativeLinkResult[] = [];

    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url === "/app/v1/servers/srv-pin/attach" && init?.method === "POST") {
        if (pinRotated) {
          return new Response(JSON.stringify({ ok: false, reason: "pin_mismatch" }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, access: "full" }), { status: 200 });
      }
      if (url === "/s/srv-pin/api/v1/contract") {
        return new Response(
          JSON.stringify({
            contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
            server: { id: "server-pin", version: "1.324.0" },
            capabilities: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(null, { status: 204 });
    };

    const runtime = createMobileServerRuntime({
      win,
      fetch: fakeFetch,
      onPaired: (id) => pairedIds.push(id),
    });
    const unsub = runtime.onLinkResult((r) => seenResults.push(r));

    await new Promise((r) => setTimeout(r, 20));
    const conn = runtime.connectionSlot.all.get()[0]!;
    expect(conn.status.get()).toBe("unauthorized");

    // Two identical consecutive failures with distinct seq MUST both deliver to subscribers.
    dispatch("fleet-mobile-link-result", { v: 1, ok: false, reason: "remote_link_rejected", seq: 1 });
    dispatch("fleet-mobile-link-result", { v: 1, ok: false, reason: "remote_link_rejected", seq: 2 });
    dispatch("fleet-mobile-link-result", { v: 1, ok: false, reason: "too_many_attempts", retryAfterSeconds: 30, seq: 3 });
    // Malformed payloads (missing seq, invalid version) are ignored.
    dispatch("fleet-mobile-link-result", { v: 1, ok: false, reason: "remote_link_rejected" });
    dispatch("fleet-mobile-link-result", { v: 2, ok: true, id: "srv-pin", seq: 4 });

    expect(seenResults).toEqual([
      { v: 1, ok: false, reason: "remote_link_rejected", seq: 1 },
      { v: 1, ok: false, reason: "remote_link_rejected", seq: 2 },
      { v: 1, ok: false, reason: "too_many_attempts", retryAfterSeconds: 30, seq: 3 },
    ]);

    // Deep-link re-pairing succeeds -> native state stayed "ready" (no unpaired->ready edge),
    // yet `fleet-mobile-link-result` { ok:true, id:"srv-pin" } triggers `paired()` and recovers to `open`!
    pinRotated = false;
    dispatch("fleet-mobile-servers", {
      v: 1,
      preferred: "srv-pin",
      servers: [{ id: "srv-pin", label: "Pinned", letters: "P", tone: "cerulean", state: "ready" }],
    });
    dispatch("fleet-mobile-link-result", { v: 1, ok: true, id: "srv-pin", seq: 4 });
    await new Promise((r) => setTimeout(r, 20));

    expect(pairedIds).toEqual(["srv-pin"]);
    expect(conn.status.get()).toBe("open");
    expect(seenResults.at(-1)).toEqual({ v: 1, ok: true, id: "srv-pin", seq: 4 });

    unsub();
    runtime.dispose();
  });

  it("wires manage.onExternalAdd (ordering, duplicate failures, single pre-subscribe buffer, post-connections.all success, bounded defer) and manage.add retryAfterMs", async () => {
    const { win, dispatch } = createFakeWindow({
      v: 1,
      preferred: "srv-existing",
      servers: [
        { id: "srv-existing", label: "Existing", letters: "E", tone: "teal", state: "ready" },
      ],
    });

    let nextAddResponse: () => Response = () =>
      new Response(JSON.stringify({ ok: false, reason: "too_many_attempts", retryAfterSeconds: 45 }), { status: 200 });

    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url === "/app/v1/servers" && init?.method === "POST") {
        return nextAddResponse();
      }
      if (/^\/app\/v1\/servers\/[^/]+\/attach$/.test(url)) {
        return new Response(JSON.stringify({ ok: false, reason: "unreachable" }), { status: 200 });
      }
      return new Response(null, { status: 204 });
    };

    const runtime = createMobileServerRuntime({ win, fetch: fakeFetch });
    const onExternalAdd = runtime.connectionSlot.manage?.onExternalAdd;
    expect(typeof onExternalAdd).toBe("function");

    // 1. manage.add() maps retryAfterSeconds -> retryAfterMs ONLY for too_many_attempts & busy.
    expect(await runtime.manage.add("fleet://join?code=rate")).toEqual({
      ok: false,
      reason: "too_many_attempts",
      retryAfterMs: 45_000,
    });
    nextAddResponse = () =>
      new Response(JSON.stringify({ ok: false, reason: "busy", retryAfterSeconds: 12 }), { status: 200 });
    expect(await runtime.manage.add("fleet://join?code=busy")).toEqual({
      ok: false,
      reason: "busy",
      retryAfterMs: 12_000,
    });
    nextAddResponse = () =>
      new Response(JSON.stringify({ ok: false, reason: "remote_link_rejected", retryAfterSeconds: 30 }), { status: 200 });
    const rejectedRes = await runtime.manage.add("fleet://join?code=old");
    expect(rejectedRes).toEqual({ ok: false, reason: "remote_link_rejected" });
    expect("retryAfterMs" in rejectedRes).toBe(false);

    // 2. Pre-subscribe buffer keeps ONLY the latest ready result and delivers it once to the next subscriber.
    dispatch("fleet-mobile-link-result", { v: 1, ok: false, reason: "unreachable", seq: 1 });
    dispatch("fleet-mobile-link-result", { v: 1, ok: false, reason: "too_many_attempts", retryAfterSeconds: 15, seq: 2 });

    const firstSeen: ServerAddResult[] = [];
    const unsub1 = onExternalAdd!((r) => firstSeen.push(r));
    expect(firstSeen).toEqual([{ ok: false, reason: "too_many_attempts", retryAfterMs: 15_000 }]);
    // Ensure seq/v/retryAfterSeconds never leak onto ServerAddResult.
    expect(Object.keys(firstSeen[0]!).sort()).toEqual(["ok", "reason", "retryAfterMs"]);

    // Second subscriber does NOT replay the already-consumed pre-subscribe buffer.
    const secondSeen: ServerAddResult[] = [];
    const unsub2 = onExternalAdd!((r) => secondSeen.push(r));
    expect(secondSeen).toEqual([]);
    unsub2();

    // 3. Ordering + same failure twice consecutively both deliver; non-rate-limit omits retryAfterMs.
    firstSeen.length = 0;
    dispatch("fleet-mobile-link-result", { v: 1, ok: false, reason: "remote_link_rejected", seq: 3 });
    dispatch("fleet-mobile-link-result", { v: 1, ok: false, reason: "remote_link_rejected", seq: 4 });
    dispatch("fleet-mobile-link-result", { v: 1, ok: false, reason: "busy", retryAfterSeconds: 7, seq: 5 });
    dispatch("fleet-mobile-link-result", { v: 1, ok: true, id: "srv-existing", seq: 6 });

    expect(firstSeen).toEqual([
      { ok: false, reason: "remote_link_rejected" },
      { ok: false, reason: "remote_link_rejected" },
      { ok: false, reason: "busy", retryAfterMs: 7_000 },
      { ok: true, id: "srv-existing" },
    ]);
    expect(Object.keys(firstSeen[3]!).sort()).toEqual(["id", "ok"]);

    // 4. Success arriving BEFORE connections.all holds id is deferred until fleet-mobile-servers includes it.
    firstSeen.length = 0;
    const seenIdsInAllAtDelivery: string[][] = [];
    const unsubCheck = onExternalAdd!((r) => {
      if (r.ok) {
        seenIdsInAllAtDelivery.push(runtime.connectionSlot.all.get().map((c) => c.id));
      }
    });

    dispatch("fleet-mobile-link-result", { v: 1, ok: true, id: "srv-late", seq: 7 });
    // Not in connections.all yet -> must NOT have fired!
    expect(firstSeen).toEqual([]);
    expect(seenIdsInAllAtDelivery).toEqual([]);

    // Now servers snapshot arrives with srv-late -> connections.all updates first, then deferred success fires.
    dispatch("fleet-mobile-servers", {
      v: 1,
      preferred: "srv-existing",
      servers: [
        { id: "srv-existing", label: "Existing", letters: "E", tone: "teal", state: "ready" },
        { id: "srv-late", label: "Late", letters: "L", tone: "plum", state: "ready" },
      ],
    });
    expect(firstSeen).toEqual([{ ok: true, id: "srv-late" }]);
    expect(seenIdsInAllAtDelivery).toEqual([["srv-existing", "srv-late"]]);

    // 5. Deferred success missing from the very next servers snapshot (e.g. forgotten right away)
    //    is dropped immediately; even if the same id appears in a later snapshot, no stale notice fires.
    firstSeen.length = 0;
    dispatch("fleet-mobile-link-result", { v: 1, ok: true, id: "srv-gone", seq: 8 });
    expect(firstSeen).toEqual([]);
    dispatch("fleet-mobile-servers", {
      v: 1,
      preferred: "srv-existing",
      servers: [
        { id: "srv-existing", label: "Existing", letters: "E", tone: "teal", state: "ready" },
      ],
    });
    expect(firstSeen).toEqual([]);
    dispatch("fleet-mobile-servers", {
      v: 1,
      preferred: "srv-existing",
      servers: [
        { id: "srv-existing", label: "Existing", letters: "E", tone: "teal", state: "ready" },
        { id: "srv-gone", label: "Reappeared", letters: "R", tone: "rose", state: "ready" },
      ],
    });
    expect(firstSeen).toEqual([]);

    // 6. Bounded deferred queue evicts oldest when > MAX_DEFERRED_EXTERNAL_ADDS (8) unknown ids arrive.
    firstSeen.length = 0;
    for (let i = 0; i < 10; i += 1) {
      dispatch("fleet-mobile-link-result", { v: 1, ok: true, id: `srv-cap-${i}`, seq: 100 + i });
    }
    expect(firstSeen).toEqual([]);
    dispatch("fleet-mobile-servers", {
      v: 1,
      preferred: "srv-existing",
      servers: [
        { id: "srv-existing", label: "Existing", letters: "E", tone: "teal", state: "ready" },
        ...Array.from({ length: 10 }, (_, i) => ({
          id: `srv-cap-${i}`,
          label: `Cap ${i}`,
          letters: "C",
          tone: "amber",
          state: "ready",
        })),
      ],
    });
    // Oldest 2 (srv-cap-0, srv-cap-1) evicted; remaining 8 delivered in order.
    expect(firstSeen).toEqual(Array.from({ length: 8 }, (_, i) => ({ ok: true, id: `srv-cap-${i + 2}` })));

    unsubCheck();
    unsub1();
    runtime.dispose();
  });
});
