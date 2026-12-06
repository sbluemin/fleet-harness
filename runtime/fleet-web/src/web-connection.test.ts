import { API_CONTRACT_MAJOR, API_CONTRACT_MINOR } from "@fleet-console/protocol/api/contract";
import { describe, expect, it } from "vitest";

import {
  createWebConnection,
  createWebTransport,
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
  contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
  server: { id: "srv-web-1", version: "1.324.0" },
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

async function flushTurns(): Promise<void> {
  for (let i = 0; i < 32; i += 1) await Promise.resolve();
}

describe("createWebTransport and createWebConnection (web adapter)", () => {
  it("sets join to null on loopback, translates remote POST /api/v1/join outcomes, and keeps mediaUrl relative", async () => {
    const loopbackTransport = createWebTransport({
      isLoopback: true,
      fetch: async () => jsonResponse({ ok: true }),
    });
    expect(loopbackTransport.join).toBeNull();
    expect(loopbackTransport.closedFlag.get()).toBe(false);

    // mediaUrl must stay a same-origin relative path (never absolute http(s) or protocol-relative //).
    const media = loopbackTransport.mediaUrl("/api/v1/avatars/u1.png");
    expect(media).toBe("/api/v1/avatars/u1.png");
    expect(media.startsWith("//")).toBe(false);
    expect(/^https?:/iu.test(media)).toBe(false);

    const joinReplies: Array<() => Response | Promise<Response>> = [
      () => jsonResponse({ access: "full" }, 200),
      () => jsonResponse({ access: "monitoring" }, 200),
      () => new Response(null, { status: 204 }),
      () => jsonResponse({ access: "unknown_value" }, 200),
      () => jsonResponse({ error: "unauthorized" }, 401),
      () => jsonResponse({ error: "forbidden" }, 403),
      () => jsonResponse({ error: "host_mismatch" }, 403),
      () => jsonResponse({ error: "unauthorized", reason: "reclaimed" }, 401),
      () => jsonResponse({ error: "too_many_attempts" }, 429, { "retry-after": "12" }),
      () => jsonResponse({ error: "console_starting" }, 503),
      () => Promise.reject(new TypeError("Failed to fetch")),
    ];

    const joinBodies: Array<{ readonly method?: string; readonly body?: unknown }> = [];
    const remoteTransport = createWebTransport({
      isLoopback: false,
      closedStorage: null,
      fetch: async (_input, init) => {
        joinBodies.push({ method: init?.method, body: init?.body });
        return await joinReplies.shift()!();
      },
    });
    expect(remoteTransport.join).not.toBeNull();

    expect(await remoteTransport.join!("session-lost")).toEqual({ kind: "joined", access: "full" });
    expect(await remoteTransport.join!("session-lost")).toEqual({ kind: "joined", access: "monitoring" });
    expect(await remoteTransport.join!("session-lost")).toEqual({ kind: "joined", access: null });
    expect(await remoteTransport.join!("session-lost")).toEqual({ kind: "joined", access: null });
    expect(await remoteTransport.join!("session-lost")).toEqual({ kind: "pairing-needed" });
    expect(await remoteTransport.join!("session-lost")).toEqual({ kind: "pairing-needed" });
    expect(await remoteTransport.join!("session-lost")).toEqual({ kind: "pairing-needed" });
    expect(await remoteTransport.join!("session-lost")).toEqual({ kind: "ended", reason: "reclaimed" });
    expect(await remoteTransport.join!("session-lost")).toEqual({ kind: "unreachable", retryAfterMs: 12_000 });
    expect(await remoteTransport.join!("session-lost")).toEqual({ kind: "unreachable", retryAfterMs: null });
    expect(await remoteTransport.join!("reopen")).toEqual({ kind: "unreachable", retryAfterMs: null });
    expect(joinBodies[0]).toEqual({ method: "POST", body: "{}" });
  });

  it("wraps EventSource as a non-reconnecting TransportEventStream that closes immediately on error", () => {
    const sources: FakeEventSource[] = [];
    const transport = createWebTransport({
      isLoopback: true,
      createEventSource: (url) => {
        const es = new FakeEventSource(url);
        sources.push(es);
        return es;
      },
      fetch: async () => jsonResponse({ ok: true }),
    });

    const stream = transport.openEvents("/api/v1/objectives/events");
    expect(sources).toHaveLength(1);
    expect(sources[0]?.url).toBe("/api/v1/objectives/events");

    // Pre-setter open is delivered once `onopen` is assigned.
    sources[0]?.emitOpen();
    let opens = 0;
    stream.onopen = () => { opens += 1; };
    expect(opens).toBe(1);

    const events: string[] = [];
    stream.on("objective:changed", (data) => events.push(data));
    sources[0]?.emitEvent("objective:changed", "{\"id\":\"1\"}");
    expect(events).toEqual(["{\"id\":\"1\"}"]);

    // On error, closes EventSource immediately and reports error at most once.
    let errors = 0;
    stream.onerror = () => { errors += 1; };
    sources[0]?.emitError();
    sources[0]?.emitError();
    expect(sources[0]?.closeCalls).toBe(1);
    expect(errors).toBe(1);

    // After close(), no callbacks ever fire.
    stream.close();
    stream.close();
    sources[0]?.emitEvent("objective:changed", "{\"id\":\"2\"}");
    expect(events).toEqual(["{\"id\":\"1\"}"]);

    // Pre-setter error (failed before `onerror` is assigned) is delivered once on assignment.
    const stream2 = transport.openEvents("/api/v1/agent/events");
    sources[1]?.emitError();
    expect(sources[1]?.closeCalls).toBe(1);
    let lateErrors = 0;
    stream2.onerror = () => { lateErrors += 1; };
    expect(lateErrors).toBe(1);
    stream2.close();
  });

  it("issues tickets, upgrades WebSocket with buffered pre-handler frames/close, and maps ticket refusals to SocketOpenError", async () => {
    const sockets: FakeWebSocket[] = [];
    const ticketCalls: Array<{ readonly path: string; readonly body: unknown }> = [];
    let nextTicket: () => Response = () => jsonResponse({
      ticket: "tk-term-1",
      ttlMs: 10_000,
      role: "control",
      generation: 42,
      cli: "claude",
      commodoreId: "cmd-1",
      theaterId: "th-1",
    });

    const transport = createWebTransport({
      isLoopback: true,
      location: { protocol: "https:", host: "console.local:443", hostname: "console.local" },
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      fetch: async (input, init) => {
        ticketCalls.push({ path: String(input), body: JSON.parse(String(init?.body ?? "{}")) });
        return nextTicket();
      },
    });

    const chatPromise = transport.openSocket("chat", { objectiveId: "obj-7" });
    await flushTurns();
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.url).toBe("wss://console.local:443/api/v1/agent/ws?ticket=tk-term-1");
    expect(sockets[0]?.binaryType).toBe("arraybuffer");
    sockets[0]?.emitOpen();

    // Frames and close arriving before the screen assigns handlers are buffered in order.
    sockets[0]?.emitMessage(new Uint8Array([9, 8, 7]).buffer);
    sockets[0]?.emitMessage("{\"type\":\"replay_end\"}");
    sockets[0]?.emitClose(4001, "chat_closed");

    const opened = await chatPromise;
    expect(ticketCalls[0]).toEqual({ path: "/api/v1/agent/ticket", body: { objectiveId: "obj-7", channel: "chat" } });
    expect(opened.grant).toEqual({
      role: "control",
      generation: 42,
      cli: "claude",
      commodoreId: "cmd-1",
      theaterId: "th-1",
    });
    expect("ticket" in opened.grant).toBe(false);
    expect("ttlMs" in opened.grant).toBe(false);

    const delivered: string[] = [];
    opened.socket.onclose = (ev) => delivered.push(`close:${ev.code}:${ev.reason}`);
    opened.socket.onmessage = (ev) => {
      delivered.push(typeof ev.data === "string" ? `text:${ev.data}` : `bin:${ev.data.byteLength}`);
    };
    expect(delivered).toEqual(["bin:3", "text:{\"type\":\"replay_end\"}", "close:4001:chat_closed"]);

    nextTicket = () => jsonResponse({ ticket: "tk-chat", ttlMs: 10_000, role: "control" });
    const chatPromise2 = transport.openSocket("chat", { objectiveId: "obj-8" });
    await flushTurns();
    sockets[1]?.emitOpen();
    const chat = await chatPromise2;
    expect(ticketCalls[1]).toEqual({ path: "/api/v1/agent/ticket", body: { objectiveId: "obj-8", channel: "chat" } });
    expect(chat.grant).toEqual({ role: "control" });

    // Closed-enum "remote-stream" uses the dedicated viewer ticket & WS paths without chat fields.
    nextTicket = () => jsonResponse({ ticket: "tk-stream", ttlMs: 10_000, role: "viewer" });
    const streamPromise = transport.openSocket("remote-stream", {});
    await flushTurns();
    expect(sockets[2]?.url).toBe("wss://console.local:443/api/v1/remote-stream/ws?ticket=tk-stream");
    expect(ticketCalls[2]).toEqual({ path: "/api/v1/remote-stream/ticket", body: {} });
    sockets[2]?.emitOpen();
    const streamOpened = await streamPromise;
    expect(streamOpened.grant).toEqual({ role: "viewer" });

    // Ticket 401 maps to unreachable + "unauthorized" for createConnection's single retry.
    nextTicket = () => jsonResponse({ error: "unauthorized" }, 401);
    await expect(transport.openSocket("chat", { objectiveId: "obj-7" })).rejects.toMatchObject({
      name: "SocketOpenError",
      kind: "unreachable",
      code: "unauthorized",
    });

    nextTicket = () => jsonResponse({ error: "monitoring_read_only" }, 403);
    await expect(transport.openSocket("chat", { objectiveId: "obj-7" })).rejects.toMatchObject({
      kind: "refused",
      code: "monitoring_read_only",
    });

    nextTicket = () => jsonResponse({ error: "console_starting" }, 503);
    await expect(transport.openSocket("chat", { objectiveId: "obj-7" })).rejects.toMatchObject({
      kind: "unreachable",
      code: "console_starting",
    });

    nextTicket = () => jsonResponse({ ticket: "tk-drop", ttlMs: 10_000, role: "control" });
    const dropPromise = transport.openSocket("chat", { objectiveId: "obj-7" });
    await flushTurns();
    sockets[sockets.length - 1]?.emitClose(1006, "");
    await expect(dropPromise).rejects.toMatchObject({ kind: "unreachable", code: null });
  });

  it("persists the closed flag in localStorage and updates label from GET /api/v1/status via createWebConnection", async () => {
    const store = createMemoryClosedStore();
    const conn = createWebConnection({
      id: "remote",
      kind: "remote",
      isLoopback: false,
      closedStorage: store,
      fetch: async (input) => {
        const path = String(input);
        if (path === "/api/v1/join") return jsonResponse({ access: "full" }, 200);
        if (path === "/api/v1/contract") return jsonResponse(VALID_CONTRACT, 200);
        if (path === "/api/v1/status") return jsonResponse({ name: "Studio Mac", version: "1.324.0" }, 200);
        if (path === "/api/v1/objectives/records") {
          return jsonResponse({ error: "unauthorized", reason: "reclaimed" }, 401);
        }
        return new Response(null, { status: 404 });
      },
    });

    await flushTurns();
    expect(conn.status.get()).toBe("open");
    expect(conn.access.get()).toBe("full");

    await conn.request("/api/v1/status");
    expect(conn.label.get()).toBe("Studio Mac");

    await conn.request("/api/v1/objectives/records");
    expect(conn.status.get()).toBe("closed");
    expect(store.map.size).toBe(1);

    // Reloading with persisted closed flag starts immediately closed without contacting the server.
    let hitsWhileClosed = 0;
    const reloaded = createWebConnection({
      id: "remote",
      kind: "remote",
      isLoopback: false,
      closedStorage: store,
      fetch: async () => {
        hitsWhileClosed += 1;
        return jsonResponse({ ok: true });
      },
    });
    await flushTurns();
    expect(reloaded.status.get()).toBe("closed");
    expect(hitsWhileClosed).toBe(0);

    conn.dispose();
    reloaded.dispose();
  });
});
