import { describe, expect, it } from "vitest";
import {
  type EventSourceLike,
  createMultiplexedEventClient,
} from "../multiplexed-events.js";

class FakeEventSource implements EventSourceLike {
  readonly url: string;
  onerror: ((event: Event) => void) | null = null;
  closed = false;
  private readonly listeners = new Map<string, Set<(event: MessageEvent<string>) => void>>();

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  close(): void {
    this.closed = true;
  }

  emit(type: string, payload: unknown): void {
    const data = typeof payload === "string" ? payload : JSON.stringify(payload);
    const ev = { data } as MessageEvent<string>;
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(ev);
    }
  }

  triggerError(): void {
    this.onerror?.({ type: "error" } as Event);
  }
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("createMultiplexedEventClient", () => {
  it("demuxes multiple server channels over one EventSource, handles late onopen/onerror, and replays early frames", async () => {
    const createdSources: FakeEventSource[] = [];
    const fetchCalls: Array<{ url: string; method: string; body?: string }> = [];
    let nextCh = 1;
    let resolveDelayedPost: ((res: Response) => void) | null = null;

    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : undefined;
      fetchCalls.push({ url, method, ...(body !== undefined ? { body } : {}) });
      if (method === "POST" && url.endsWith("/channels")) {
        const ch = String(nextCh++);
        if (ch === "2") {
          return await new Promise<Response>((resolve) => {
            resolveDelayedPost = resolve;
          });
        }
        return new Response(JSON.stringify({ channel: ch }), { status: 200 });
      }
      return new Response(null, { status: 204 });
    };

    const client = createMultiplexedEventClient({
      fetch: fakeFetch,
      createEventSource: (url) => {
        const es = new FakeEventSource(url);
        createdSources.push(es);
        return es;
      },
    });

    // Opening two channels across two servers creates only ONE EventSource
    const s1 = client.openChannel("srv-a", "/api/v1/objectives/events");
    const s2 = client.openChannel("srv-b", "/api/v1/desktop/theme/events");
    expect(createdSources).toHaveLength(1);
    expect(createdSources[0]!.url).toBe("/app/v1/events");

    const es1 = createdSources[0]!;
    es1.emit("hello", { stream: "st-1" });
    await flushMicrotasks();

    // Channel 1 opened (`o` arrives BEFORE `onopen` is assigned -> late delivery!)
    es1.emit("o", { c: "1", status: 200 });
    let s1Opened = 0;
    s1.onopen = () => { s1Opened += 1; };
    expect(s1Opened).toBe(1);

    // Channel 2 receives early `o` and `e` BEFORE its POST /channels response resolves
    const s2Events: string[] = [];
    let s2Opened = 0;
    s2.onopen = () => { s2Opened += 1; };
    s2.on("theme", (d) => s2Events.push(d));
    es1.emit("o", { c: "2", status: 200 });
    es1.emit("e", { c: "2", e: "theme", d: "{\"mode\":\"dark\"}" });
    resolveDelayedPost!(new Response(JSON.stringify({ channel: "2" }), { status: 200 }));
    await flushMicrotasks();
    expect(s2Opened).toBe(1);
    expect(s2Events).toEqual(["{\"mode\":\"dark\"}"]);

    // Named and default ("message") event routing stays isolated per channel
    const s1Default: string[] = [];
    s1.on("message", (d) => s1Default.push(d));
    es1.emit("e", { c: "1", d: "hello-a" });
    es1.emit("e", { c: "2", e: "theme", d: "{\"mode\":\"light\"}" });
    expect(s1Default).toEqual(["hello-a"]);
    expect(s2Events).toEqual(["{\"mode\":\"dark\"}", "{\"mode\":\"light\"}"]);

    // Channel 1 fails via `x` BEFORE `onerror` is set -> late onerror fires ONCE
    es1.emit("x", { c: "1", status: 401, gw: null, reason: "reclaimed" });
    let s1Errors = 0;
    s1.onerror = () => { s1Errors += 1; };
    expect(s1Errors).toBe(1);
    // Assigning another handler or receiving extra frames does not fire again
    s1.onerror = () => { s1Errors += 1; };
    expect(s1Errors).toBe(1);

    // Closing channel 2 sends DELETE and silences subsequent callbacks
    let s2Errors = 0;
    s2.onerror = () => { s2Errors += 1; };
    s2.close();
    s2.close(); // idempotent
    es1.emit("e", { c: "2", e: "theme", d: "ignored" });
    es1.emit("x", { c: "2", status: 500, gw: null, reason: null });
    expect(s2Errors).toBe(0);
    expect(s2Events).toHaveLength(2);
    expect(fetchCalls.filter((c) => c.method === "DELETE")).toEqual([
      { url: "/app/v1/events/st-1/channels/2", method: "DELETE" },
    ]);

    client.dispose();
  });

  it("closes broken EventSource immediately without auto-reconnect, fails active channels once, and opens a fresh stream on next openChannel", async () => {
    const createdSources: FakeEventSource[] = [];
    let chSeq = 10;

    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (init?.method === "POST" && url.endsWith("/channels")) {
        return new Response(JSON.stringify({ channel: String(chSeq++) }), { status: 200 });
      }
      return new Response(null, { status: 204 });
    };

    const client = createMultiplexedEventClient({
      fetch: fakeFetch,
      createEventSource: (url) => {
        const es = new FakeEventSource(url);
        createdSources.push(es);
        return es;
      },
    });

    const a = client.openChannel("srv-a", "/api/v1/a");
    const b = client.openChannel("srv-b", "/api/v1/b");
    let aErrors = 0;
    let bErrors = 0;
    a.onerror = () => { aErrors += 1; };
    b.onerror = () => { bErrors += 1; };

    const es1 = createdSources[0]!;
    es1.emit("hello", { stream: "st-first" });
    await flushMicrotasks();

    // Stream drop closes es1 immediately and notifies every live channel ONCE
    es1.triggerError();
    expect(es1.closed).toBe(true);
    expect(client.hasActiveStream()).toBe(false);
    expect(aErrors).toBe(1);
    expect(bErrors).toBe(1);
    es1.triggerError(); // repeated error is ignored
    expect(aErrors).toBe(1);
    expect(bErrors).toBe(1);
    expect(createdSources).toHaveLength(1); // NEVER auto-reconnected!

    // Next openChannel lazily creates a fresh EventSource
    const c = client.openChannel("srv-a", "/api/v1/a");
    expect(createdSources).toHaveLength(2);
    const es2 = createdSources[1]!;
    es2.emit("hello", { stream: "st-second" });
    await flushMicrotasks();
    let cOpened = 0;
    c.onopen = () => { cOpened += 1; };
    es2.emit("o", { c: "12", status: 200 });
    expect(cOpened).toBe(1);

    client.dispose();
  });

  it("sends DELETE if channel is closed while POST /channels is still in flight and fails invalid paths without opening EventSource", async () => {
    const createdSources: FakeEventSource[] = [];
    const deleted: string[] = [];
    let resolvePost!: (res: Response) => void;

    const client = createMultiplexedEventClient({
      fetch: async (input, init) => {
        const url = String(input);
        if (init?.method === "POST") {
          return await new Promise<Response>((r) => { resolvePost = r; });
        }
        if (init?.method === "DELETE") {
          deleted.push(url);
        }
        return new Response(null, { status: 204 });
      },
      createEventSource: (url) => {
        const es = new FakeEventSource(url);
        createdSources.push(es);
        return es;
      },
    });

    // Invalid path outside /api/v1/ fails immediately without opening EventSource
    const bad = client.openChannel("srv-a", "/console/");
    let badErr = 0;
    bad.onerror = () => { badErr += 1; };
    expect(badErr).toBe(1);
    expect(createdSources).toHaveLength(0);

    // Closing while POST is in flight cleans up on the gateway once POST resolves
    const ch = client.openChannel("srv-a", "/api/v1/events");
    createdSources[0]!.emit("hello", { stream: "st-race" });
    await flushMicrotasks();
    ch.close();
    resolvePost(new Response(JSON.stringify({ channel: "99" }), { status: 200 }));
    await flushMicrotasks();
    expect(deleted).toEqual(["/app/v1/events/st-race/channels/99"]);

    client.dispose();
  });

  it("delivers named heartbeat events to channel heartbeat listeners and ignores hub keepalive/non-channel events", async () => {
    const createdSources: FakeEventSource[] = [];
    const client = createMultiplexedEventClient({
      fetch: async (_input, init) => {
        if (init?.method === "POST") {
          return new Response(JSON.stringify({ channel: "hb-1" }), { status: 200 });
        }
        return new Response(null, { status: 204 });
      },
      createEventSource: (url) => {
        const es = new FakeEventSource(url);
        createdSources.push(es);
        return es;
      },
    });

    const ch = client.openChannel("srv-a", "/api/v1/agent/events");
    const heartbeats: string[] = [];
    const messages: string[] = [];
    ch.on("heartbeat", (data) => heartbeats.push(data));
    ch.on("message", (data) => messages.push(data));

    const es = createdSources[0]!;
    es.emit("hello", { stream: "st-hb" });
    await flushMicrotasks();

    es.emit("o", { c: "hb-1", status: 200 });
    // (가) Upstream `event: heartbeat` + `data: {}` arrives as `e` frame with e:"heartbeat", d:"{}"
    es.emit("e", { c: "hb-1", e: "heartbeat", d: "{}" });
    // (나) Hub keepalive / unknown SSE event types never reach channel listeners
    es.emit("keepalive", "");
    es.emit("message", ":keepalive");

    expect(heartbeats).toEqual(["{}"]);
    expect(messages).toEqual([]);

    client.dispose();
  });
});
