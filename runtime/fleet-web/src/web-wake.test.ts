import { API_CONTRACT_MAJOR, API_CONTRACT_MINOR } from "@fleet-console/protocol/api/contract";
import { EVENTS_TICKET_PATH } from "@fleet-console/protocol/foundation/events/contract";
import type { ConnectionStatus } from "@fleet-console/screen/slots";
import { describe, expect, it, vi } from "vitest";

const API_CONTRACT_PATH = "/api/v1/contract";

import { createSlotValue, type BrowserWebSocketLike } from "./web-connection.js";
import { createWebSlots } from "./web-slots.js";
import {
  DEFAULT_MIN_HIDDEN_MS_FOR_OPEN_RESUME,
  DEFAULT_WAKE_BURST_COALESCE_MS,
  DEFAULT_WAKE_OPEN_COOLDOWN_MS,
  DEFAULT_WAKE_RECONNECT_COOLDOWN_MS,
  installWebConnectionWake,
  type WebWakeDocument,
  type WebWakeWindow,
} from "./web-wake.js";

function createFakeEventTarget() {
  const listeners = new Map<string, Set<() => void>>();
  return {
    addEventListener(type: string, listener: () => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: () => void) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: string) {
      for (const listener of [...(listeners.get(type) ?? [])]) {
        listener();
      }
    },
    listenerCount(type: string): number {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

class FakeWebSocket implements BrowserWebSocketLike {
  readonly url: string;
  binaryType = "blob";
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readyState = 0;
  closed = false;

  constructor(url: string) {
    this.url = url;
  }

  send(): void {}
  close(code = 1000, reason = ""): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
}

async function flushMicrotasks(turns = 24): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe("installWebConnectionWake", () => {
  it("suppresses brief tab switches while open, wakes on long hidden return or online, and coalesces simultaneous bursts", () => {
    let clock = 100_000;
    const winTarget = createFakeEventTarget();
    const docTarget = createFakeEventTarget();
    let visibilityState = "visible";

    const win: WebWakeWindow = winTarget;
    const doc: WebWakeDocument = {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: docTarget.addEventListener,
      removeEventListener: docTarget.removeEventListener,
    };

    const status = createSlotValue<ConnectionStatus>("open");
    const wakes: Array<"online" | "resume"> = [];
    const dispose = installWebConnectionWake(
      {
        status,
        wake(reason) {
          wakes.push(reason);
        },
      },
      { window: win, document: doc, now: () => clock },
    );

    // Brief tab switch (3s < 15s) while open must NOT tear down healthy streams.
    visibilityState = "hidden";
    docTarget.dispatch("visibilitychange");
    clock += 3_000;
    visibilityState = "visible";
    docTarget.dispatch("visibilitychange");
    expect(wakes).toEqual([]);

    // Long hidden stay (>= 15s, e.g. sleep/lid-close) wakes open connection with "resume".
    visibilityState = "hidden";
    docTarget.dispatch("visibilitychange");
    clock += DEFAULT_MIN_HIDDEN_MS_FOR_OPEN_RESUME;
    visibilityState = "visible";
    docTarget.dispatch("visibilitychange");
    expect(wakes).toEqual(["resume"]);

    // Simultaneous `online` within burstCoalesceMs (1s) coalesces into the same wake.
    clock += DEFAULT_WAKE_BURST_COALESCE_MS - 1;
    winTarget.dispatch("online");
    expect(wakes).toEqual(["resume"]);

    // Rapid `online` within openCooldownMs (5s) is suppressed; after cooldown it fires.
    clock += DEFAULT_WAKE_OPEN_COOLDOWN_MS - DEFAULT_WAKE_BURST_COALESCE_MS;
    winTarget.dispatch("online");
    expect(wakes).toEqual(["resume"]);

    clock += 1;
    winTarget.dispatch("online");
    expect(wakes).toEqual(["resume", "online"]);

    // Halted closed/unauthorized states do nothing and consume no cooldown.
    status.set("closed");
    clock += 10_000;
    winTarget.dispatch("online");
    status.set("unauthorized");
    visibilityState = "hidden";
    docTarget.dispatch("visibilitychange");
    clock += 20_000;
    visibilityState = "visible";
    docTarget.dispatch("visibilitychange");
    expect(wakes).toEqual(["resume", "online"]);

    // Incompatible DOES wake on brief return (single event-driven contract re-check).
    status.set("incompatible");
    visibilityState = "hidden";
    docTarget.dispatch("visibilitychange");
    clock += 500;
    visibilityState = "visible";
    docTarget.dispatch("visibilitychange");
    expect(wakes).toEqual(["resume", "online", "resume"]);

    dispose();
    expect(winTarget.listenerCount("online")).toBe(0);
    expect(docTarget.listenerCount("visibilitychange")).toBe(0);
  });

  it("rate-limits reconnecting wakes below the remote join failure budget while still allowing a genuine online event after offline resume", () => {
    let clock = 50_000;
    const winTarget = createFakeEventTarget();
    const docTarget = createFakeEventTarget();
    let visibilityState = "visible";

    const doc: WebWakeDocument = {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: docTarget.addEventListener,
      removeEventListener: docTarget.removeEventListener,
    };

    const status = createSlotValue<ConnectionStatus>("reconnecting");
    const wakes: Array<"online" | "resume"> = [];
    const dispose = installWebConnectionWake(
      {
        status,
        wake(reason) {
          wakes.push(reason);
        },
      },
      { window: winTarget, document: doc, now: () => clock },
    );

    // First brief tab return in reconnecting wakes immediately (no 15s wait).
    visibilityState = "hidden";
    docTarget.dispatch("visibilitychange");
    clock += 500;
    visibilityState = "visible";
    docTarget.dispatch("visibilitychange");
    expect(wakes).toEqual(["resume"]);

    // Rapid tab-switching spam for 60s stays strictly below 10 wakes/min (<= 8s spacing → max 7 more).
    for (let i = 0; i < 30; i += 1) {
      clock += 2_000;
      visibilityState = "hidden";
      docTarget.dispatch("visibilitychange");
      visibilityState = "visible";
      docTarget.dispatch("visibilitychange");
    }
    expect(wakes.length).toBeLessThanOrEqual(8);
    expect(wakes.every((r) => r === "resume")).toBe(true);

    // Genuine `online` event > 1s after an offline `resume` fires immediately, then obeys reconnectCooldownMs.
    const countBeforeOnline = wakes.length;
    clock += DEFAULT_WAKE_BURST_COALESCE_MS + 500;
    winTarget.dispatch("online");
    expect(wakes.length).toBe(countBeforeOnline + 1);
    expect(wakes.at(-1)).toBe("online");

    clock += DEFAULT_WAKE_RECONNECT_COOLDOWN_MS - 1_000;
    winTarget.dispatch("online");
    expect(wakes.length).toBe(countBeforeOnline + 1);

    // Returning to `open` resets reconnect cooldown so the next outage wakes right away.
    status.set("open");
    status.set("reconnecting");
    clock += DEFAULT_WAKE_BURST_COALESCE_MS;
    winTarget.dispatch("online");
    expect(wakes.length).toBe(countBeforeOnline + 2);

    dispose();
  });

  it("wires wake into createWebSlots and detaches listeners on dispose()", async () => {
    let clock = 200_000;
    const winTarget = createFakeEventTarget();
    const docTarget = createFakeEventTarget();
    const sockets: FakeWebSocket[] = [];
    let contractRequests = 0;

    const handle = createWebSlots({
      document: {
        visibilityState: "visible",
        documentElement: { lang: "en", setAttribute() {} },
        addEventListener: docTarget.addEventListener,
        removeEventListener: docTarget.removeEventListener,
      } as unknown as Document,
      window: winTarget,
      wake: { now: () => clock },
      connection: {
        isLoopback: true,
        fetch: async (input) => {
          const url = String(input);
          if (url === API_CONTRACT_PATH) {
            contractRequests += 1;
            return new Response(
              JSON.stringify({
                contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
                server: { id: "srv-1", version: "1.324.0" },
                capabilities: [],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (url === EVENTS_TICKET_PATH) {
            return new Response(
              JSON.stringify({ ticket: `tk-${sockets.length + 1}`, ttlMs: 10_000, role: "events" }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
        createWebSocket: (url) => {
          const ws = new FakeWebSocket(url);
          sockets.push(ws);
          return ws;
        },
      },
    });

    await flushMicrotasks();
    expect(handle.connection.status.get()).toBe("open");
    expect(contractRequests).toBe(1);
    expect(winTarget.listenerCount("online")).toBe(1);
    expect(docTarget.listenerCount("visibilitychange")).toBe(1);

    const stream = handle.connection.events();
    await vi.waitFor(() => {
      expect(sockets).toHaveLength(1);
    });
    sockets[0]?.emitOpen();
    await flushMicrotasks();
    expect(stream.state.get()).toBe("open");

    // `online` triggers wake("online") → contract check + events WS recycle without delay.
    winTarget.dispatch("online");
    await vi.waitFor(() => {
      expect(contractRequests).toBe(2);
      expect(sockets[0]?.closed).toBe(true);
      expect(sockets).toHaveLength(2);
    });
    sockets[1]?.emitOpen();
    await flushMicrotasks();
    expect(stream.state.get()).toBe("open");

    handle.dispose();
    expect(winTarget.listenerCount("online")).toBe(0);
    expect(docTarget.listenerCount("visibilitychange")).toBe(0);

    clock += 60_000;
    winTarget.dispatch("online");
    await flushMicrotasks();
    expect(contractRequests).toBe(2);
  });
});
