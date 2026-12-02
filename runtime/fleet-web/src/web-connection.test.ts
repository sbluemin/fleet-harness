import { describe, expect, it } from "vitest";

import {
  createWebConnection,
  WEB_API_CONTRACT_PATH,
  WebConnectionClosedError,
  type BrowserWebSocketLike,
  type ClosedFlagStore,
  type EventSourceLike,
} from "./web-connection.js";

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
  it("transitions connecting → open on contract 200 and connecting → incompatible on 404/mismatch without opening streams or sockets", async () => {
    const conn = createWebConnection({
      autoStart: false,
      isLoopback: true,
      fetch: async (input) => {
        if (String(input) === WEB_API_CONTRACT_PATH) return jsonResponse(VALID_CONTRACT);
        if (String(input) === "/api/v1/status") return jsonResponse({ name: "Studio Mac", version: "1.324.0" });
        return new Response(null, { status: 404 });
      },
    });
    expect(conn.id).toBe("home");
    expect(conn.kind).toBe("home");
    expect(conn.status.get()).toBe("connecting");
    expect(conn.access.get()).toBe("full");
    expect(conn.detail.get()).toBeNull();
    expect(conn.mediaUrl("/api/v1/avatars/a.png")).toBe("/api/v1/avatars/a.png");

    await conn.start();
    expect(conn.status.get()).toBe("open");
    expect(conn.contract.get()).toEqual(VALID_CONTRACT);

    const statusRes = await conn.request("/api/v1/status");
    expect(statusRes.status).toBe(200);
    expect(conn.label.get()).toBe("Studio Mac");
    conn.dispose();

    const incompatSources: FakeEventSource[] = [];
    const incompatSockets: FakeWebSocket[] = [];
    let fetchCallsAfter404 = 0;
    let contractDone = false;
    const oldServer = createWebConnection({
      autoStart: false,
      isLoopback: true,
      createEventSource: (url) => {
        const es = new FakeEventSource(url);
        incompatSources.push(es);
        return es;
      },
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        incompatSockets.push(ws);
        return ws;
      },
      fetch: async () => {
        if (contractDone) fetchCallsAfter404 += 1;
        return new Response(null, { status: 404 });
      },
    });
    await oldServer.start();
    contractDone = true;
    expect(oldServer.status.get()).toBe("incompatible");
    expect(oldServer.contract.get()).toBeNull();

    const blockedStream = oldServer.events("/api/v1/objectives/events");
    expect(blockedStream.state.get()).toBe("closed");
    expect(incompatSources).toHaveLength(0);
    await expect(oldServer.socket("terminal", { cli: "claude" })).rejects.toMatchObject({
      name: "SocketOpenError",
      kind: "unavailable",
      code: "incompatible",
    });
    expect(incompatSockets).toHaveLength(0);
    expect(fetchCallsAfter404).toBe(0);
    oldServer.dispose();

    const futureMajor = createWebConnection({
      autoStart: false,
      isLoopback: true,
      fetch: async () => jsonResponse({ ...VALID_CONTRACT, contract: { major: 2, minor: 0 } }),
    });
    await futureMajor.start();
    expect(futureMajor.status.get()).toBe("incompatible");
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
          expect(init?.method).toBe("POST");
          expect(init?.body).toBe("{}");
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
    expect(conn.status.get()).toBe("open");
    expect(conn.access.get()).toBeNull();
    conn.status.subscribe(() => observedStatuses.push(conn.status.get()));

    const [resA, resB] = await Promise.all([
      conn.request("/api/v1/objectives/records"),
      conn.request("/api/v1/objectives/records"),
    ]);
    expect(joinCalls).toBe(1);
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    expect(conn.status.get()).toBe("open");
    expect(observedStatuses).toEqual([]);
    expect(conn.access.get()).toBe("monitoring");

    const forbidden = await conn.request("/api/v1/settings", { method: "PUT", body: "{}" });
    expect(forbidden.status).toBe(403);
    expect(joinCalls).toBe(1);
    expect(conn.status.get()).toBe("open");
    conn.dispose();
  });

  it("transitions to unauthorized on join 401/403 and reconnecting on join 429/503", async () => {
    const unauthorizedConn = createWebConnection({
      autoStart: false,
      isLoopback: false,
      closedStorage: null,
      fetch: async () => jsonResponse({ error: "unauthorized" }, 401),
    });
    await unauthorizedConn.start();
    expect(unauthorizedConn.status.get()).toBe("unauthorized");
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
    expect(reconnectingConn.status.get()).toBe("reconnecting");
    reconnectingConn.dispose();
  });

  it("moves any 401 carrying a reason (such as pre-1.0 superseded) directly to closed without auto-rejoining", async () => {
    let joinCalls = 0;
    const conn = createWebConnection({
      autoStart: false,
      isLoopback: false,
      closedStorage: null,
      fetch: async (input) => {
        const path = String(input);
        if (path === WEB_API_CONTRACT_PATH) return jsonResponse(VALID_CONTRACT);
        if (path === "/api/v1/join") {
          joinCalls += 1;
          return jsonResponse({ access: "full" }, 200);
        }
        if (path === "/api/v1/objectives/records") {
          return jsonResponse({ error: "unauthorized", reason: "superseded" }, 401);
        }
        return new Response(null, { status: 404 });
      },
    });

    await conn.start();
    expect(conn.status.get()).toBe("open");

    const res = await conn.request("/api/v1/objectives/records");
    expect(res.status).toBe(401);
    expect(joinCalls).toBe(0);
    expect(conn.status.get()).toBe("closed");
    conn.dispose();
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
    expect(conn.status.get()).toBe("open");
    conn.reopen();
    expect(conn.status.get()).toBe("open");

    const stream = conn.events("/api/v1/objectives/events");
    sources[0]?.emitOpen();
    expect(stream.state.get()).toBe("open");

    const res = await conn.request("/api/v1/objectives/records");
    expect(res.status).toBe(401);
    expect(conn.status.get()).toBe("closed");
    expect(sources[0]?.closeCalls).toBe(1);
    expect(stream.state.get()).toBe("closed");
    expect(closedStore.map.size).toBe(1);

    allowServer = false;
    await expect(conn.request("/api/v1/status")).rejects.toBeInstanceOf(WebConnectionClosedError);
    const closedStream = conn.events("/api/v1/agent/events");
    expect(closedStream.state.get()).toBe("closed");
    expect(sources).toHaveLength(1);
    await expect(conn.socket("chat", { objectiveId: "obj-1" })).rejects.toMatchObject({
      name: "SocketOpenError",
      kind: "unavailable",
      code: "closed",
    });
    expect(fetchCountWhileClosed).toBe(0);

    allowServer = true;
    const transitions: string[] = [];
    conn.status.subscribe(() => transitions.push(conn.status.get()));
    conn.reopen();
    expect(conn.status.get()).toBe("connecting");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(conn.status.get()).toBe("open");
    expect(transitions).toEqual(["connecting", "open"]);
    expect(conn.access.get()).toBe("full");
    expect(closedStore.map.size).toBe(0);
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
    expect(contractHits).toBe(1);

    const stream1 = conn.events("/api/v1/objectives/events");
    const stream2 = conn.events("/api/v1/agent/events");
    expect(sources).toHaveLength(2);

    const received: string[] = [];
    const unsub = stream1.on("objective:changed", (data) => received.push(data));
    sources[0]?.emitOpen();
    sources[1]?.emitOpen();
    expect(stream1.state.get()).toBe("open");
    expect(stream2.state.get()).toBe("open");

    sources[0]?.emitEvent("objective:changed", "{\"id\":\"o1\"}");
    expect(received).toEqual(["{\"id\":\"o1\"}"]);

    sources[0]?.emitEvent("control:reclaimed", "{\"reason\":\"reclaimed\"}");
    expect(conn.status.get()).toBe("open");

    stream2.close();
    stream2.close();
    expect(sources[1]?.closeCalls).toBe(1);
    expect(stream2.state.get()).toBe("closed");

    sources[0]?.emitError();
    expect(sources[0]?.closeCalls).toBe(1);
    expect(stream1.state.get()).toBe("connecting");
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(contractHits).toBe(2);
    expect(sources).toHaveLength(3);
    sources[2]?.emitOpen();
    expect(stream1.state.get()).toBe("open");
    sources[2]?.emitEvent("objective:changed", "{\"id\":\"o2\"}");
    expect(received).toEqual(["{\"id\":\"o1\"}", "{\"id\":\"o2\"}"]);

    unsub();
    stream1.close();
    expect(sources[2]?.closeCalls).toBe(1);
    expect(stream1.state.get()).toBe("closed");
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

    const termPromise = conn.socket("terminal", { cli: "claude", commodoreId: "cmd-1", theaterId: "th-1" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.url).toBe("wss://console.local:443/api/v1/terminal/ws?ticket=tk-term-1");
    expect(sockets[0]?.binaryType).toBe("arraybuffer");
    sockets[0]?.emitOpen();

    const replayBytes = new Uint8Array([1, 2, 3]).buffer;
    sockets[0]?.emitMessage(replayBytes);
    sockets[0]?.emitMessage("{\"type\":\"replay_end\"}");
    sockets[0]?.emitClose(4001, "terminal_closed");

    const opened = await termPromise;
    expect(opened.grant).toEqual({
      role: "control",
      generation: 1700000000001,
      cli: "claude",
      commodoreId: "cmd-1",
      theaterId: "th-1",
    });
    expect("ticket" in opened.grant).toBe(false);
    expect("ttlMs" in opened.grant).toBe(false);

    const deliveryOrder: string[] = [];
    opened.socket.onclose = (ev) => deliveryOrder.push(`close:${ev.code}:${ev.reason}`);
    opened.socket.onmessage = (ev) => {
      deliveryOrder.push(typeof ev.data === "string" ? `text:${ev.data}` : `bin:${ev.data.byteLength}`);
    };
    expect(deliveryOrder).toEqual([
      "bin:3",
      "text:{\"type\":\"replay_end\"}",
      "close:4001:terminal_closed",
    ]);

    nextTicketResponse = () => jsonResponse({ ticket: "tk-chat-1", ttlMs: 10_000, role: "control" });
    const chatPromise = conn.socket("chat", { objectiveId: "obj-9" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    sockets[1]?.emitOpen();
    const chatOpened = await chatPromise;
    expect(ticketBodies[1]).toEqual({ path: "/api/v1/agent/ticket", body: { objectiveId: "obj-9", channel: "chat" } });
    expect(chatOpened.grant).toEqual({ role: "control" });

    nextTicketResponse = () => jsonResponse({ error: "chat_not_active" }, 409);
    await expect(conn.socket("chat", { objectiveId: "obj-9" })).rejects.toMatchObject({
      name: "SocketOpenError",
      kind: "refused",
      code: "chat_not_active",
    });

    nextTicketResponse = () => jsonResponse({ error: "console_starting" }, 503);
    await expect(conn.socket("terminal", { cli: "claude" })).rejects.toMatchObject({
      name: "SocketOpenError",
      kind: "unreachable",
      code: "console_starting",
    });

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
    expect(rejoinDone).toBe(true);
    expect(afterRejoin.grant).toEqual({ role: "control" });
    conn401.dispose();

    nextTicketResponse = () => jsonResponse({ ticket: "tk-drop", ttlMs: 10_000, role: "control" });
    const dropPromise = conn.socket("chat", { objectiveId: "obj-9" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    sockets[sockets.length - 1]?.emitClose(1006, "");
    await expect(dropPromise).rejects.toMatchObject({
      name: "SocketOpenError",
      kind: "unreachable",
      code: null,
    });

    conn.dispose();
  });
});
