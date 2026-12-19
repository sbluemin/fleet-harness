// @vitest-environment jsdom
import { createFakeDeviceStorage, createFakeServerConnection } from "../core/client/src/runtime/fake-slots.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { getClientPresenceSurfaces, getServerStorePresence, getServerStorePresenceSurface } from "../core/client/src/runtime/server-presence.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";
import { describe, expect, it, vi } from "vitest";
import { API_CONTRACT_MAJOR } from "@fleet-console/protocol/api/contract";
import { PRESENCE_EVENTS, PRESENCE_TIMINGS } from "@fleet-console/protocol/foundation/presence/contract";
import { createConnection, createPresenceClient, type ConnectionTransport } from "../connection/index.js";
import type {
  PresenceClientFrame,
  ServerEventStream,
  SlotValue,
  SocketLike,
} from "../slots/index.js";

function createMutableSlot<T>(initial: T): SlotValue<T> & { set(next: T): void } {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next) {
      if (Object.is(value, next)) return;
      value = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

function createFakeTimers() {
  let nowMs = 1_000;
  let nextId = 1;
  const jobs = new Map<number, { at: number; handler: () => void }>();

  return {
    now: () => nowMs,
    timers: {
      setTimeout(handler: () => void, ms: number) {
        const id = nextId++;
        jobs.set(id, { at: nowMs + ms, handler });
        return id;
      },
      clearTimeout(handle: unknown) {
        jobs.delete(handle as number);
      },
    },
    advance(ms: number) {
      const target = nowMs + ms;
      while (true) {
        let earliest: { id: number; at: number; handler: () => void } | null = null;
        for (const [id, job] of jobs.entries()) {
          if (job.at <= target && (earliest === null || job.at < earliest.at)) {
            earliest = { id, ...job };
          }
        }
        if (earliest === null) break;
        nowMs = earliest.at;
        jobs.delete(earliest.id);
        earliest.handler();
      }
      nowMs = target;
    },
  };
}

function createFakeEventStream() {
  const state = createMutableSlot<"connecting" | "open" | "closed">("open");
  const listeners = new Map<string, Set<(data: string) => void>>();
  const sent: PresenceClientFrame[] = [];

  const stream: ServerEventStream = {
    state,
    on(event, listener) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    },
    sendPresence(frame) {
      sent.push(frame);
      return true;
    },
    close() {
      state.set("closed");
      listeners.clear();
    },
  };

  return {
    stream,
    state,
    sent,
    emit(event: string, data: unknown) {
      const raw = JSON.stringify(data);
      const set = listeners.get(event);
      if (!set) return;
      for (const listener of [...set]) listener(raw);
    },
  };
}

describe("createPresenceClient", () => {
  it("stays unsupported on legacy servers and gates outbound activity/pointer", () => {
    const fake = createFakeEventStream();
    const clock = createFakeTimers();
    const client = createPresenceClient({
      stream: fake.stream,
      now: clock.now,
      timers: clock.timers,
    });

    expect(client.isSupported()).toBe(false);
    expect(client.getSnapshot()).toEqual({ supported: false, selfId: null, devices: [] });
    expect(client.setActivity({ surface: "flow", target: "board:b1", mode: "viewing" })).toBe(false);
    expect(client.canSendPointer("board:b1")).toBe(false);
    expect(fake.sent).toHaveLength(0);

    client.dispose();
  });

  it("shares outbound seq across activity, cursor, and click and never notifies device list on cursor/click", () => {
    const fake = createFakeEventStream();
    const clock = createFakeTimers();
    const client = createPresenceClient({
      stream: fake.stream,
      now: clock.now,
      timers: clock.timers,
    });
    const listChanges = vi.fn();
    const cursors: unknown[] = [];
    const clicks: unknown[] = [];
    client.subscribe(listChanges);
    client.subscribeCursor((ev) => cursors.push(ev));
    client.subscribeClick((ev) => clicks.push(ev));

    fake.emit(PRESENCE_EVENTS.devices, {
      v: 1,
      rev: 1,
      selfId: "d1",
      devices: [
        { id: "d1", name: "Desktop", kind: "desktop", state: "online" },
        { id: "w1", name: "Browser", kind: "browser", state: "online" },
      ],
    });
    expect(listChanges).toHaveBeenCalledTimes(1);

    fake.emit(PRESENCE_EVENTS.audience, {
      v: 1,
      surface: "flow",
      target: "board:b1",
      enabled: true,
    });
    expect(client.canSendPointer("board:b1")).toBe(true);

    expect(client.setActivity({ surface: "flow", target: "board:b1", mode: "viewing" })).toBe(true);
    expect(client.sendCursor({
      surface: "flow",
      target: "board:b1",
      anchor: "card:c1",
      point: { u: 0.4, v: 0.6 },
      visible: true,
    })).toBe(true);
    expect(client.sendClick({
      surface: "flow",
      target: "board:b1",
      anchor: "card:c1",
      point: { u: 0.4, v: 0.6 },
    })).toBe(true);
    expect(client.sendCursorHidden("flow", "board:b1")).toBe(true);

    expect(fake.sent.map((f) => [f.event, f.data.seq])).toEqual([
      [PRESENCE_EVENTS.activity, 1],
      [PRESENCE_EVENTS.cursor, 2],
      [PRESENCE_EVENTS.click, 3],
      [PRESENCE_EVENTS.cursor, 4],
    ]);

    // Inbound cursor/click never trigger device list notifications.
    fake.emit(PRESENCE_EVENTS.cursor, {
      v: 1,
      deviceId: "w1",
      seq: 1,
      surface: "flow",
      target: "board:b1",
      anchor: "card:c1",
      point: { u: 0.2, v: 0.3 },
      visible: true,
    });
    fake.emit(PRESENCE_EVENTS.click, {
      v: 1,
      deviceId: "w1",
      seq: 2,
      surface: "flow",
      target: "board:b1",
      anchor: "card:c1",
      point: { u: 0.2, v: 0.3 },
    });
    expect(cursors).toHaveLength(1);
    expect(clicks).toHaveLength(1);
    expect(listChanges).toHaveBeenCalledTimes(1);

    // Reclaiming representative-window ownership allows re-emitting the same activity.
    client.setSender(false);
    client.setSender(true);
    clock.advance(1_100);
    expect(client.setActivity({ surface: "flow", target: "board:b1", mode: "viewing" })).toBe(true);
    expect(fake.sent).toHaveLength(5);
    expect(fake.sent[4]).toEqual({
      event: PRESENCE_EVENTS.activity,
      data: { v: 1, seq: 5, surface: "flow", target: "board:b1", mode: "viewing" },
    });

    client.dispose();
  });

  it("reverts editing activity to viewing after 5s without input and respects mobile away flicker delay", () => {
    const fake = createFakeEventStream();
    const clock = createFakeTimers();
    const client = createPresenceClient({
      stream: fake.stream,
      now: clock.now,
      timers: clock.timers,
    });

    fake.emit(PRESENCE_EVENTS.devices, {
      v: 1,
      rev: 1,
      selfId: "d1",
      devices: [
        { id: "d1", name: "Desktop", kind: "desktop", state: "online" },
        { id: "m1", name: "iPhone", kind: "ios", state: "online" },
      ],
    });

    // Editing auto-reverts to viewing after 5s idle.
    expect(client.notifyEditingInput("flow", "objective:obj1")).toBe(true);
    clock.advance(PRESENCE_TIMINGS.editingIdleResetMs - 1);
    expect(fake.sent).toHaveLength(1);
    clock.advance(1);
    expect(fake.sent).toHaveLength(2);
    expect(fake.sent[1]).toEqual({
      event: PRESENCE_EVENTS.activity,
      data: { v: 1, seq: 2, surface: "flow", target: "objective:obj1", mode: "viewing" },
    });

    // Mobile away transition is delayed by mobileAwayDelayMs.
    fake.emit(PRESENCE_EVENTS.devices, {
      v: 1,
      rev: 2,
      selfId: "d1",
      devices: [
        { id: "d1", name: "Desktop", kind: "desktop", state: "online" },
        { id: "m1", name: "iPhone", kind: "ios", state: "away" },
      ],
    });
    expect(client.getSnapshot().devices.find((d) => d.id === "m1")?.state).toBe("online");
    clock.advance(PRESENCE_TIMINGS.mobileAwayDebounceMs);
    expect(client.getSnapshot().devices.find((d) => d.id === "m1")?.state).toBe("away");

    // Removal/revocation applies immediately with no delay.
    fake.emit(PRESENCE_EVENTS.devices, {
      v: 1,
      rev: 3,
      selfId: "d1",
      devices: [
        { id: "d1", name: "Desktop", kind: "desktop", state: "online" },
        { id: "m1", name: "iPhone", kind: "ios", state: "online" },
      ],
    });
    fake.emit(PRESENCE_EVENTS.devices, {
      v: 1,
      rev: 4,
      selfId: "d1",
      devices: [
        { id: "d1", name: "Desktop", kind: "desktop", state: "online" },
        { id: "m1", name: "iPhone", kind: "ios", state: "away" },
      ],
    });
    fake.emit(PRESENCE_EVENTS.devices, {
      v: 1,
      rev: 5,
      selfId: "d1",
      devices: [
        { id: "d1", name: "Desktop", kind: "desktop", state: "online" },
      ],
    });
    expect(client.getSnapshot().devices.find((d) => d.id === "m1")).toBeUndefined();

    client.dispose();
  });

  it("replays latest presence:devices on late subscribe and validates sendPresence frames in createConnection", async () => {
    const sentRaw: string[] = [];
    const socket: SocketLike = {
      readyState: 1,
      onmessage: null,
      onclose: null,
      onerror: null,
      send(data) {
        if (typeof data === "string") sentRaw.push(data);
      },
      close() {
        socket.onclose?.({ code: 1000, reason: "" });
      },
    };

    const transport: ConnectionTransport = {
      async request() {
        return new Response(
          JSON.stringify({ contract: { major: API_CONTRACT_MAJOR, minor: 1 }, server: { id: "s1", version: "1.0.0" }, capabilities: [] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
      join: null,
      async openSocket() {
        return { socket, grant: {} };
      },
      mediaUrl: (path) => path,
      closedFlag: { get: () => false, set: () => undefined },
    };

    const conn = createConnection(transport, {
      id: "home",
      kind: "home",
      label: createMutableSlot("Home"),
      detail: createMutableSlot(null),
      mark: createMutableSlot(null),
    });

    await new Promise<void>((resolve) => {
      const check = () => {
        if (conn.status.get() === "open") resolve();
      };
      conn.status.subscribe(check);
      check();
    });

    const firstStream = conn.events();
    await Promise.resolve();
    await Promise.resolve();

    // Server sends initial presence:devices before the late subscriber attaches.
    socket.onmessage?.({
      data: JSON.stringify({
        event: PRESENCE_EVENTS.devices,
        data: {
          v: 1,
          rev: 1,
          selfId: "w1",
          devices: [{ id: "w1", name: "Browser", kind: "browser", state: "online" }],
        },
      }),
    });

    // Late subscriber receives the cached initial list immediately.
    const lateStream = conn.events();
    const received: string[] = [];
    lateStream.on(PRESENCE_EVENTS.devices, (data) => received.push(data));
    expect(received).toHaveLength(1);
    expect(JSON.parse(received[0]!)).toMatchObject({ rev: 1, selfId: "w1" });

    // Unknown event / forbidden field rejected by sendPresence.
    expect(
      lateStream.sendPresence?.({ event: "arbitrary:event", data: {} } as unknown as PresenceClientFrame),
    ).toBe(false);
    expect(
      lateStream.sendPresence?.({
        event: PRESENCE_EVENTS.activity,
        data: { v: 1, seq: 1, surface: "flow", target: "board:b1", mode: "viewing", text: "secret" },
      } as unknown as PresenceClientFrame),
    ).toBe(false);
    expect(sentRaw).toHaveLength(0);

    // Valid presence frame passes through.
    expect(
      lateStream.sendPresence?.({
        event: PRESENCE_EVENTS.activity,
        data: { v: 1, seq: 1, surface: "flow", target: "board:b1", mode: "viewing" },
      }),
    ).toBe(true);
    expect(sentRaw).toHaveLength(1);

    lateStream.close();
    firstStream.close();
    conn.dispose();
  });
});

function connectStore(id: string) {
  const store = createServerStore({
    connection: createFakeServerConnection({ id }),
    screenStorage: createScreenStorage({ backend: createFakeDeviceStorage() }),
  });
  const wire = createFakeEventStream();
  getServerStorePresence(store).attach(wire.stream);
  wire.emit(PRESENCE_EVENTS.devices, {
    v: 1, rev: 1, selfId: "d1",
    devices: [
      { id: "d1", name: "Desktop 1", kind: "desktop", state: "online" },
      { id: "w1", name: "Browser 1", kind: "browser", state: "online" },
    ],
  });
  return { ...wire, store, layer: getServerStorePresenceSurface(store, document) };
}

describe("shared presence surface", () => {
  it("shares a layer across panels, restores the last live target and releases the overlay", () => {
    vi.useFakeTimers();
    const { store, layer, emit, sent } = connectStore("home");
    const root = document.body.appendChild(document.createElement("div"));
    const detailRoot = root.appendChild(document.createElement("div"));
    const section = detailRoot.appendChild(document.createElement("div"));
    const target = "objective:b";
    const view = { surface: "flow", target } as const;
    const peer = { v: 1, deviceId: "w1", ...view };
    const point = { anchor: "section:brief", point: { u: 0.5, v: 0.5 } };
    const rect = vi.spyOn(section, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => section });
    try {
      const chat = layer.registerTarget({ surface: "flow", target: "conv:commander:a", element: root });
      const other = getServerStorePresenceSurface(store, document);
      expect(other).toBe(layer);
      expect(getClientPresenceSurfaces(getServerStorePresence(store)).get(document)).toBe(layer);
      const detail = other.registerTarget({ ...view, element: detailRoot });
      detail.registerAnchor({ element: section, anchor: point.anchor });
      section.dispatchEvent(new Event("pointermove", { bubbles: true }));
      section.click();
      expect(sent).toHaveLength(0);
      chat.activate();
      expect(sent.at(-1)?.data.target).toBe("conv:commander:a");
      vi.advanceTimersByTime(600);
      detail.activate();
      chat.setMode("editing");
      emit(PRESENCE_EVENTS.activity, { ...peer, seq: 1, mode: "viewing" });
      emit(PRESENCE_EVENTS.audience, { v: 1, ...view, enabled: true });
      section.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1, clientX: 50, clientY: 50 }));
      vi.advanceTimersByTime(1100);
      expect(sent.map(f => [f.event, f.data.target])).toEqual([
        [PRESENCE_EVENTS.activity, "conv:commander:a"],
        [PRESENCE_EVENTS.activity, target],
        [PRESENCE_EVENTS.click, target],
      ]);
      emit(PRESENCE_EVENTS.cursor, { ...peer, ...point, seq: 2, visible: true });
      emit(PRESENCE_EVENTS.click, { ...peer, ...point, seq: 3 });
      expect(layer.getStats()).toMatchObject({ activeCursors: 1, activeRipples: 1 });
      emit(PRESENCE_EVENTS.cursor, { ...peer, seq: 4, visible: false });
      expect(layer.getStats().activeCursors).toBe(1);
      vi.advanceTimersByTime(500);
      expect(layer.getStats()).toMatchObject({ activeCursors: 0, activeRipples: 1 });
      vi.advanceTimersByTime(300);
      expect(layer.getStats()).toMatchObject({ activeCursors: 0, activeRipples: 0, hasScheduledFrame: false });
      // Switching live panels releases input immediately. The old mark may finish only
      // while its anchor still projects to the same visible position.
      emit(PRESENCE_EVENTS.cursor, { ...peer, ...point, seq: 5, visible: true });
      vi.advanceTimersByTime(160);
      chat.activate();
      vi.advanceTimersByTime(64);
      expect(layer.getStats()).toMatchObject({ registeredAnchors: 0, outgoingListeners: 0, activeCursors: 1 });
      rect.mockReturnValue(new DOMRect(0, 20, 100, 100));
      vi.advanceTimersByTime(16);
      expect(layer.getStats()).toMatchObject({ activeCursors: 0, hasScheduledFrame: false });
      detail.activate();
      vi.advanceTimersByTime(1100);
      detail.dispose();
      expect(sent.at(-1)?.data).toMatchObject({ target: "conv:commander:a", mode: "viewing" });
      const reopened = layer.registerTarget({ ...view, element: detailRoot });
      reopened.activate("editing");
      detail.activate();
      detail.dispose();
      vi.advanceTimersByTime(1100);
      expect(sent.at(-1)?.data).toMatchObject({ target, mode: "editing" });
      reopened.dispose();
      vi.advanceTimersByTime(1000);
      chat.dispose();
      expect(sent.at(-1)?.data).toMatchObject({ target: null, mode: "idle" });
      expect(document.querySelector("[data-presence-overlay]")).toBeNull();
      expect(layer.getStats()).toMatchObject({ registeredAnchors: 0, outgoingListeners: 0, hasScheduledFrame: false });
    } finally {
      store.dispose();
      root.remove();
      Reflect.deleteProperty(document, "elementFromPoint");
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it("isolates servers and prevents a blurred or released document overwriting the new window", () => {
    vi.useFakeTimers();
    const first = connectStore("first");
    const other = connectStore("other");
    const frame = document.body.appendChild(document.createElement("iframe"));
    const doc = frame.contentDocument!;
    const detached = getServerStorePresenceSurface(first.store, doc);
    const tab = { surface: "browser", target: "tab:t1:1", element: document.body } as const;
    try {
      expect(detached).not.toBe(first.layer);
      expect(other.layer).not.toBe(first.layer);
      const main = first.layer.registerTarget(tab);
      const next = detached.registerTarget({ ...tab, element: doc.body });
      main.activate();
      main.setMode("dragging");
      main.activate("editing"); // Third transition is pending behind the two-per-second limit.
      window.dispatchEvent(new Event("blur"));
      vi.advanceTimersByTime(6000);
      expect(first.sent.map(f => f.data)).toMatchObject([{ mode: "viewing" }, { mode: "dragging" }, { mode: "idle" }]);
      main.activate();
      next.activate("editing");
      main.dispose();
      main.setMode("viewing");
      window.dispatchEvent(new Event("blur"));
      vi.advanceTimersByTime(1500);
      expect(first.sent.at(-1)?.data).toMatchObject({ target: tab.target, mode: "editing" });
      expect(other.sent).toHaveLength(0);
      next.dispose();
      expect(first.sent.at(-1)?.data).toMatchObject({ target: null, mode: "idle" });
    } finally {
      first.store.dispose();
      other.store.dispose();
      frame.remove();
      vi.useRealTimers();
    }
  });
});
