import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createWebConnection,
  WEB_API_CONTRACT_PATH,
  WebConnectionClosedError,
  type BrowserWebSocketLike,
  type ClosedFlagStore,
  type EventSourceLike,
} from "./web-connection.ts";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

const VALID_CONTRACT = {
  contract: { major: 1, minor: 0 },
  server: { id: "srv-home-1", version: "1.324.0" },
  capabilities: ["browser"],
};

class FakeEventSource implements EventSourceLike {
  readonly url: string;
  onopen: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readyState = 0;
  closeCalls = 0;
  private readonly listeners = new Map<string, Set<(event: { readonly data?: unknown }) => void>>();

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: string, listener: (event: { readonly data?: unknown }) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  close(): void {
    this.closeCalls += 1;
    this.readyState = 2;
  }

  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  emitEvent(type: string, data: string): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const listener of [...set]) listener({ data });
  }

  emitError(): void {
    this.onerror?.({});
  }
}

class FakeWebSocket implements BrowserWebSocketLike {
  readonly url: string;
  binaryType = "blob";
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly sent: Array<string | ArrayBufferLike | ArrayBufferView> = [];
  closeCalls: Array<{ readonly code?: number; readonly reason?: string }> = [];

  constructor(url: string) {
    this.url = url;
  }

  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) });
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code: code ?? 1000, reason: reason ?? "" });
  }

  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  emitMessage(data: unknown): void {
    this.onmessage?.({ data });
  }

  emitClose(code: number, reason = ""): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }

  emitError(): void {
    this.onerror?.({});
  }
}

function createMemoryClosedStore(): ClosedFlagStore & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: (key) => { map.delete(key); },
  };
}

describe("createWebConnection", () => {
  it("transitions connecting → open on compatible contract and connecting → incompatible on 404 or major mismatch", async () => {
    const conn = createWebConnection({
      autoStart: false,
      isLoopback: true,
      fetch: async (input) => {
        if (String(input) === WEB_API_CONTRACT_PATH) return jsonResponse(VALID_CONTRACT);
        if (String(input) === "/api/v1/status") return jsonResponse({ name: "Studio Mac", version: "1.324.0" });
        return new Response(null, { status: 404 });
      },
    });
    assert.equal(conn.id, "home");
    assert.equal(conn.kind, "home");
    assert.equal(conn.status.get(), "connecting");
    assert.equal(conn.access.get(), "full");
    assert.equal(conn.detail.get(), null);
    assert.equal(conn.mediaUrl("/api/v1/avatars/a.png"), "/api/v1/avatars/a.png");

    await conn.start();
    assert.equal(conn.status.get(), "open");
    assert.deepEqual(conn.contract.get(), VALID_CONTRACT);

    const statusRes = await conn.request("/api/v1/status");
    assert.equal(statusRes.status, 200);
    assert.equal(conn.label.get(), "Studio Mac");
    conn.dispose();

    const oldServer = createWebConnection({
      autoStart: false,
      isLoopback: true,
      fetch: async () => new Response(null, { status: 404 }),
    });
    await oldServer.start();
    assert.equal(oldServer.status.get(), "incompatible");
    assert.equal(oldServer.contract.get(), null);
    oldServer.dispose();

    const futureMajor = createWebConnection({
      autoStart: false,
      isLoopback: true,
      fetch: async () => jsonResponse({ ...VALID_CONTRACT, contract: { major: 2, minor: 0 } }),
    });
    await futureMajor.start();
    assert.equal(futureMajor.status.get(), "incompatible");
    futureMajor.dispose();
  });

  it("coalesces concurrent 401s into one silent POST /api/v1/join, replays once, and preserves open status on 403 monitoring_read_only", async () => {
    let joinCalls = 0;
    let sessionAlive = false;
    const observedStatuses: string[] = [];

    const conn = createWebConnection({
      autoStart: false,
      isLoopback: false,
      closedStorage: null,
      fetch: async (input, init) => {
        const path = String(input);
        if (path === WEB_API_CONTRACT_PATH) return jsonResponse(VALID_CONTRACT);
        if (path === "/api/v1/join") {
          joinCalls += 1;
          assert.equal(init?.method, "POST");
          assert.equal(init?.body, "{}");
          sessionAlive = true;
          return jsonResponse({ access: "monitoring" }, 200);
        }
        if (path === "/api/v1/objectives/records") {
          if (!sessionAlive) return jsonResponse({ error: "unauthorized" }, 401);
          return jsonResponse({ objectiveRecords: [] }, 200);
        }
        if (path === "/api/v1/settings") {
          return jsonResponse({ error: "monitoring_read_only" }, 403);
        }
        return new Response(null, { status: 404 });
      },
    });

    await conn.start();
    assert.equal(conn.status.get(), "open");
    assert.equal(conn.access.get(), null);
    conn.status.subscribe(() => observedStatuses.push(conn.status.get()));

    const [resA, resB] = await Promise.all([
      conn.request("/api/v1/objectives/records"),
      conn.request("/api/v1/objectives/records"),
    ]);
    assert.equal(joinCalls, 1, "concurrent 401s must coalesce into one join request");
    assert.equal(resA.status, 200);
    assert.equal(resB.status, 200);
    assert.equal(conn.status.get(), "open");
    assert.deepEqual(observedStatuses, [], "silent rejoin must not flicker connection status");
    assert.equal(conn.access.get(), "monitoring");

    const forbidden = await conn.request("/api/v1/settings", { method: "PUT", body: "{}" });
    assert.equal(forbidden.status, 403);
    assert.equal(joinCalls, 1, "403 monitoring_read_only must not trigger join");
    assert.equal(conn.status.get(), "open");
    conn.dispose();
  });

  it("transitions to unauthorized on join 401/403 and reconnecting on join 429/503", async () => {
    const unauthorizedConn = createWebConnection({
      autoStart: false,
      isLoopback: false,
      closedStorage: null,
      fetch: async (input) => {
        if (String(input) === "/api/v1/join") return jsonResponse({ error: "unauthorized" }, 401);
        return jsonResponse({ error: "unauthorized" }, 401);
      },
    });
    await unauthorizedConn.start();
    assert.equal(unauthorizedConn.status.get(), "unauthorized");
    unauthorizedConn.dispose();

    const reconnectingConn = createWebConnection({
      autoStart: false,
      isLoopback: false,
      closedStorage: null,
      reconnectBaseMs: 60_000,
      fetch: async (input) => {
        if (String(input) === "/api/v1/join") {
          return jsonResponse({ error: "too_many_attempts" }, 429, { "retry-after": "30" });
        }
        return jsonResponse({ error: "unauthorized" }, 401);
      },
    });
    await reconnectingConn.start();
    assert.equal(reconnectingConn.status.get(), "reconnecting");
    reconnectingConn.dispose();
  });

  it("halts closed connections on 401 reason=reclaimed without touching the server and recovers only on reopen()", async () => {
    const sources: FakeEventSource[] = [];
    const closedStore = createMemoryClosedStore();
    let allowServer = true;
    let fetchCountWhileClosed = 0;

    const conn = createWebConnection({
      autoStart: false,
      isLoopback: false,
      closedStorage: closedStore,
      createEventSource: (url) => {
        const es = new FakeEventSource(url);
        sources.push(es);
        return es;
      },
      fetch: async (input) => {
        const path = String(input);
        if (!allowServer) {
          fetchCountWhileClosed += 1;
          return jsonResponse({ error: "unexpected" }, 500);
        }
        if (path === WEB_API_CONTRACT_PATH) return jsonResponse(VALID_CONTRACT);
        if (path === "/api/v1/join") return jsonResponse({ access: "full" }, 200);
        if (path === "/api/v1/objectives/records") {
          return jsonResponse({ error: "unauthorized", reason: "reclaimed" }, 401);
        }
        return new Response(null, { status: 404 });
      },
    });

    await conn.start();
    assert.equal(conn.status.get(), "open");
    // reopen() is a no-op outside closed status
    conn.reopen();
    assert.equal(conn.status.get(), "open");

    const stream = conn.events("/api/v1/objectives/events");
    sources[0]?.emitOpen();
    assert.equal(stream.state.get(), "open");

    const res = await conn.request("/api/v1/objectives/records");
    assert.equal(res.status, 401);
    assert.equal(conn.status.get(), "closed");
    assert.equal(sources[0]?.closeCalls, 1, "transition to closed must close active EventSource");
    assert.equal(stream.state.get(), "closed");
    assert.equal(closedStore.map.size, 1);

    allowServer = false;
    await assert.rejects(() => conn.request("/api/v1/status"), WebConnectionClosedError);
    const closedStream = conn.events("/api/v1/agent/events");
    assert.equal(closedStream.state.get(), "closed");
    assert.equal(sources.length, 1, "events() on closed connection must not open EventSource");
    await assert.rejects(
      () => conn.socket("chat", { objectiveId: "obj-1" }),
      (err: unknown) => err instanceof Error && (err as { kind?: unknown; code?: unknown }).kind === "unavailable" && (err as { code?: unknown }).code === "closed",
    );
    assert.equal(fetchCountWhileClosed, 0, "closed connection must never contact the server");

    // Reopen recovers through connecting → join → contract → open
    allowServer = true;
    const transitions: string[] = [];
    conn.status.subscribe(() => transitions.push(conn.status.get()));
    conn.reopen();
    assert.equal(conn.status.get(), "connecting");
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(conn.status.get(), "open");
    assert.deepEqual(transitions, ["connecting", "open"]);
    assert.equal(conn.access.get(), "full");
    assert.equal(closedStore.map.size, 0);
    conn.dispose();
  });

  it("closes EventSource reliably on stream.close(), ignores SSE control:reclaimed for status, and probes /api/v1/contract once on drop", async () => {
    const sources: FakeEventSource[] = [];
    let contractHits = 0;

    const conn = createWebConnection({
      autoStart: false,
      isLoopback: true,
      reconnectBaseMs: 5,
      reconnectMaxMs: 20,
      createEventSource: (url) => {
        const es = new FakeEventSource(url);
        sources.push(es);
        return es;
      },
      fetch: async (input) => {
        if (String(input) === WEB_API_CONTRACT_PATH) {
          contractHits += 1;
          return jsonResponse(VALID_CONTRACT);
        }
        return new Response(null, { status: 404 });
      },
    });

    await conn.start();
    assert.equal(contractHits, 1);

    const stream1 = conn.events("/api/v1/objectives/events");
    const stream2 = conn.events("/api/v1/agent/events");
    assert.equal(sources.length, 2);

    const received: string[] = [];
    const unsub = stream1.on("objective:changed", (data) => received.push(data));
    sources[0]?.emitOpen();
    sources[1]?.emitOpen();
    assert.equal(stream1.state.get(), "open");
    assert.equal(stream2.state.get(), "open");

    sources[0]?.emitEvent("objective:changed", "{\"id\":\"o1\"}");
    assert.deepEqual(received, ["{\"id\":\"o1\"}"]);

    // SSE control:reclaimed must NOT alter HTTP-governed connection status
    sources[0]?.emitEvent("control:reclaimed", "{\"reason\":\"reclaimed\"}");
    assert.equal(conn.status.get(), "open");

    // Closing stream2 immediately closes its EventSource (6-connection per-server budget)
    stream2.close();
    stream2.close(); // idempotent
    assert.equal(sources[1]?.closeCalls, 1);
    assert.equal(stream2.state.get(), "closed");

    // Stream1 drop closes broken EventSource, probes /api/v1/contract once, and reopens with listeners intact
    sources[0]?.emitError();
    assert.equal(sources[0]?.closeCalls, 1);
    assert.equal(stream1.state.get(), "connecting");
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(contractHits, 2, "drop must trigger exactly one GET /api/v1/contract probe");
    assert.equal(sources.length, 3);
    sources[2]?.emitOpen();
    assert.equal(stream1.state.get(), "open");
    sources[2]?.emitEvent("objective:changed", "{\"id\":\"o2\"}");
    assert.deepEqual(received, ["{\"id\":\"o1\"}", "{\"id\":\"o2\"}"]);

    unsub();
    stream1.close();
    assert.equal(sources[2]?.closeCalls, 1);
    assert.equal(stream1.state.get(), "closed");
    conn.dispose();
  });

  it("opens terminal/chat sockets with grant, buffers pre-handler frames and close in order, and classifies SocketOpenError kinds", async () => {
    const sockets: FakeWebSocket[] = [];
    const ticketBodies: Array<{ readonly path: string; readonly body: unknown }> = [];
    let nextTicketResponse: () => Response = () => jsonResponse({
      ticket: "tk-term-1",
      ttlMs: 10_000,
      role: "control",
      generation: 1700000000001,
      cli: "claude",
      commodoreId: "cmd-1",
      theaterId: "th-1",
    });

    const conn = createWebConnection({
      autoStart: false,
      isLoopback: true,
      location: { protocol: "https:", host: "console.local:443", hostname: "console.local" },
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      fetch: async (input, init) => {
        const path = String(input);
        if (path === WEB_API_CONTRACT_PATH) return jsonResponse(VALID_CONTRACT);
        if (path === "/api/v1/standalone-cli/ticket" || path === "/api/v1/agent/ticket") {
          ticketBodies.push({ path, body: JSON.parse(String(init?.body ?? "{}")) });
          return nextTicketResponse();
        }
        return new Response(null, { status: 404 });
      },
    });

    await conn.start();

    // 1. Terminal socket + pre-handler frame & close buffering (even when onclose is attached first)
    const termPromise = conn.socket("terminal", { cli: "claude", commodoreId: "cmd-1", theaterId: "th-1" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(sockets.length, 1);
    assert.equal(sockets[0]?.url, "wss://console.local:443/api/v1/terminal/ws?ticket=tk-term-1");
    assert.equal(sockets[0]?.binaryType, "arraybuffer");
    sockets[0]?.emitOpen();

    // Frames + close arrive immediately after open, BEFORE screen attaches handlers
    const replayBytes = new Uint8Array([1, 2, 3]).buffer;
    sockets[0]?.emitMessage(replayBytes);
    sockets[0]?.emitMessage("{\"type\":\"replay_end\"}");
    sockets[0]?.emitClose(4001, "terminal_closed");

    const opened = await termPromise;
    assert.deepEqual(opened.grant, {
      role: "control",
      generation: 1700000000001,
      cli: "claude",
      commodoreId: "cmd-1",
      theaterId: "th-1",
    });
    assert.equal("ticket" in opened.grant, false);
    assert.equal("ttlMs" in opened.grant, false);

    const deliveryOrder: string[] = [];
    opened.socket.onclose = (ev) => deliveryOrder.push(`close:${ev.code}:${ev.reason}`);
    opened.socket.onmessage = (ev) => {
      deliveryOrder.push(typeof ev.data === "string" ? `text:${ev.data}` : `bin:${ev.data.byteLength}`);
    };
    assert.deepEqual(deliveryOrder, [
      "bin:3",
      "text:{\"type\":\"replay_end\"}",
      "close:4001:terminal_closed",
    ]);

    // 2. Chat socket automatically injects channel: "chat"
    nextTicketResponse = () => jsonResponse({ ticket: "tk-chat-1", ttlMs: 10_000, role: "control" });
    const chatPromise = conn.socket("chat", { objectiveId: "obj-9" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    sockets[1]?.emitOpen();
    const chatOpened = await chatPromise;
    assert.deepEqual(ticketBodies[1], { path: "/api/v1/agent/ticket", body: { objectiveId: "obj-9", channel: "chat" } });
    assert.deepEqual(chatOpened.grant, { role: "control" });

    // 3. Ticket refused (409) → kind: "refused"
    nextTicketResponse = () => jsonResponse({ error: "chat_not_active" }, 409);
    await assert.rejects(
      () => conn.socket("chat", { objectiveId: "obj-9" }),
      (err: unknown) => err instanceof Error && (err as { kind?: unknown; code?: unknown }).kind === "refused" && (err as { code?: unknown }).code === "chat_not_active",
    );

    // 4. Ticket 503 → kind: "unreachable"
    nextTicketResponse = () => jsonResponse({ error: "console_starting" }, 503);
    await assert.rejects(
      () => conn.socket("terminal", { cli: "claude" }),
      (err: unknown) => err instanceof Error && (err as { kind?: unknown; code?: unknown }).kind === "unreachable" && (err as { code?: unknown }).code === "console_starting",
    );

    // 5. Ticket 401 is handled via silent rejoin (not surfaced as refused)
    let rejoinDone = false;
    let ticket401Once = true;
    const conn401 = createWebConnection({
      autoStart: false,
      isLoopback: false,
      closedStorage: null,
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      fetch: async (input) => {
        const path = String(input);
        if (path === WEB_API_CONTRACT_PATH) return jsonResponse(VALID_CONTRACT);
        if (path === "/api/v1/join") {
          rejoinDone = true;
          return jsonResponse({ access: "full" }, 200);
        }
        if (path === "/api/v1/agent/ticket") {
          if (ticket401Once) {
            ticket401Once = false;
            return jsonResponse({ error: "unauthorized" }, 401);
          }
          return jsonResponse({ ticket: "tk-after-rejoin", ttlMs: 10_000, role: "control" });
        }
        return new Response(null, { status: 404 });
      },
    });
    await conn401.start();
    const afterRejoinPromise = conn401.socket("chat", { objectiveId: "obj-10" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    sockets[sockets.length - 1]?.emitOpen();
    const afterRejoin = await afterRejoinPromise;
    assert.equal(rejoinDone, true);
    assert.deepEqual(afterRejoin.grant, { role: "control" });
    conn401.dispose();

    // 6. Upgrade drop before open → kind: "unreachable"
    nextTicketResponse = () => jsonResponse({ ticket: "tk-drop", ttlMs: 10_000, role: "control" });
    const dropPromise = conn.socket("chat", { objectiveId: "obj-9" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    sockets[sockets.length - 1]?.emitClose(1006, "");
    await assert.rejects(
      () => dropPromise,
      (err: unknown) => err instanceof Error && (err as { kind?: unknown; code?: unknown }).kind === "unreachable" && (err as { code?: unknown }).code === null,
    );

    conn.dispose();
  });
});
