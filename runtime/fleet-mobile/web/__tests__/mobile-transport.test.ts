import type {
  ConnectionTransport,
  CreateConnection,
  ManagedConnection,
  TransportError,
} from "@fleet-console/screen/connection";
import type { ScreenSlots, SocketOpenError } from "@fleet-console/screen/slots";
import { createFakeScreenSlots, createFakeServerConnection } from "@fleet-console/screen/testing";
import { describe, expect, it } from "vitest";
import type { MobileBridgeWindow } from "../bridge.js";
import { createMobileDeviceStorage } from "../device-storage.js";
import { createMobileEntryRuntime } from "../main.js";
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
    expect(transport.socketPrimitives.webSocketUrl("/api/v1/terminal/ws?ticket=t")).toBe(
      "wss://127.10.20.30:40000/s/srv-1/api/v1/terminal/ws?ticket=t",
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

    // 6. Pairing-needed failure codes
    for (const reason of ["unauthorized", "forbidden", "host_mismatch", "pin_mismatch"]) {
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
        await transport.socketPrimitives.requestTicket("/api/v1/standalone-cli/ticket", {});
      } catch (caught) {
        err = caught;
      }
      expect((err as SocketOpenError).kind).toBe("unreachable");
      expect((err as SocketOpenError).code).toBe("unauthorized");
    }

    ticketGwError = "busy";
    let busyErr: unknown = null;
    try {
      await transport.socketPrimitives.requestTicket("/api/v1/standalone-cli/ticket", {});
    } catch (caught) {
      busyErr = caught;
    }
    expect((busyErr as SocketOpenError).kind).toBe("unreachable");
    expect((busyErr as SocketOpenError).code).toBe("busy");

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

    // Async QR scan waits for matching fleet-mobile-call, ignores 204 pending, resolves on 200
    const scanPromise = bundle.manage.scanAccessLink!();
    await new Promise((r) => setTimeout(r, 0));
    dispatch("fleet-mobile-call", { request: "other-req" });
    dispatch("fleet-mobile-call", { request: "req-7" }); // 204 pending
    await new Promise((r) => setTimeout(r, 0));
    dispatch("fleet-mobile-call", { request: "req-7" }); // 200 ready
    expect(await scanPromise).toBe("fleet://join?code=abc");

    bundle.dispose();
  });

  it("preserves connection identity across server updates, calls paired() on re-pairing, and wakes ALL connections on lifecycle events regardless of status", async () => {
    const { win, dispatch } = createFakeWindow({
      v: 1,
      preferred: "srv-2",
      servers: [
        { id: "srv-1", label: "Alpha", letters: "A", tone: "teal", state: "unpaired" },
        { id: "srv-2", label: "Beta", letters: "B", tone: "indigo", state: "ready" },
        { id: "srv-3", label: "Gamma", letters: "G", tone: "rose", state: "closed" },
      ],
    });

    const wakesById = new Map<string, string[]>();
    const pairedById = new Map<string, number>();
    const disposedIds: string[] = [];

    // Mock createConnection returning ManagedConnections with distinct statuses (unauthorized, incompatible, closed)
    const statusById: Record<string, "unauthorized" | "incompatible" | "closed"> = {
      "srv-1": "unauthorized",
      "srv-2": "incompatible",
      "srv-3": "closed",
    };

    const mockCreateConnection: CreateConnection = (_transport, opts): ManagedConnection => {
      const base = createFakeServerConnection({
        id: opts.id,
        kind: opts.kind,
        label: opts.label.get(),
        detail: opts.detail.get(),
        mark: opts.mark.get(),
        status: statusById[opts.id] ?? "incompatible",
      });
      return {
        ...base,
        label: opts.label,
        detail: opts.detail,
        mark: opts.mark,
        wake(reason) {
          const list = wakesById.get(opts.id) ?? [];
          list.push(reason);
          wakesById.set(opts.id, list);
        },
        paired() {
          pairedById.set(opts.id, (pairedById.get(opts.id) ?? 0) + 1);
        },
        dispose() {
          disposedIds.push(opts.id);
        },
      };
    };

    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      if (String(input) === "/app/v1/servers" && init?.method === "POST") {
        // Re-pairing existing srv-1 via manage.add returns existing id
        return new Response(JSON.stringify({ ok: true, id: "srv-1" }), { status: 200 });
      }
      return new Response(null, { status: 204 });
    };

    const runtime = createMobileServerRuntime({
      win,
      fetch: fakeFetch,
      createConnection: mockCreateConnection,
    });

    expect(runtime.preferred).toBe("srv-2");
    expect(runtime.connectionSlot.home).toBeNull();
    const initialConns = runtime.connectionSlot.all.get();
    expect(initialConns.map((c) => c.id)).toEqual(["srv-1", "srv-2", "srv-3"]);
    expect(initialConns[0]!.detail.get()).toBeNull();

    // 1. fleet-mobile-lifecycle "resume" & "online" MUST call wake() on ALL connections regardless of status!
    dispatch("fleet-mobile-lifecycle", { type: "resume" });
    dispatch("fleet-mobile-lifecycle", { type: "online" });
    expect(wakesById.get("srv-1")).toEqual(["resume", "online"]);
    expect(wakesById.get("srv-2")).toEqual(["resume", "online"]);
    expect(wakesById.get("srv-3")).toEqual(["resume", "online"]);

    // Browser window "online" event also wakes every connection
    dispatch("online");
    expect(wakesById.get("srv-2")).toEqual(["resume", "online", "online"]);

    // 2. manage.add returning an existing id calls paired() on that connection
    await runtime.manage.add("fleet://join?code=repaired");
    expect(pairedById.get("srv-1")).toBe(1);

    // 3. fleet-mobile-servers preserves existing connection identity, updates label/mark,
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
    expect(nextConns[0]).toBe(initialConns[0]); // exact same connection object!
    expect(nextConns[1]).toBe(initialConns[1]);
    expect(nextConns[0]!.label.get()).toBe("Alpha New");
    expect(nextConns[1]!.label.get()).toBe("Beta Renamed");
    expect(pairedById.get("srv-1")).toBe(2); // fired on unpaired -> ready transition too!
    expect(disposedIds).toEqual(["srv-3"]);
    expect(runtime.preferred).toBe("srv-2");

    runtime.dispose();
    expect(disposedIds).toEqual(["srv-3", "srv-1", "srv-2"]);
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
});
