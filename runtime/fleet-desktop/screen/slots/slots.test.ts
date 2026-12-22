// @vitest-environment jsdom
import { API_CONTRACT_MAJOR, API_CONTRACT_MINOR } from "@fleet-console/protocol/api/contract";
import { encodeConsoleEventFrame } from "@fleet-console/protocol/foundation/events/contract";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectionHaltedError } from "@fleet-console/screen/connection";
import {
  createFakeDeviceStorage,
  createFakeScreenSlots,
  createFakeServerConnection,
  createFakeSocket,
  createSocketOpenError,
} from "@fleet-console/screen/testing";

import {
  createMemoryDesktopBridge,
  type BridgeConnectionRecord,
  type BridgePageBounds,
} from "../bridge-client.js";
import indexHtmlSource from "../index.html?raw";
import themeBootSource from "../public/theme-boot.js?raw";
import {
  createConnectionSlot,
  DesktopSocketOpenError,
  RELAY_REQUEST_ID_HEADER,
} from "./connections.js";
import { createDesktopScreenSlots } from "./index.js";
import { createPageSlot, type MountBrowserChromeFn } from "./pages.js";
import { createPopupLayerSlot } from "./popups.js";
import { createShellSlot, DESKTOP_ROUTE_BASE } from "./shell.js";
import { createFontSlot } from "./fonts.js";
import { createUpdateSlot } from "./updates.js";

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeStreamingSseResponse(chunks: readonly string[], options: { readonly holdOpen?: boolean } = {}): {
  readonly response: Response;
  push(chunk: string): void;
  close(): void;
} {
  const encoder = new TextEncoder();
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      if (!options.holdOpen) {
        closed = true;
        controller.close();
      }
    },
    cancel() {
      closed = true;
    },
  });
  return {
    response: new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    }),
    push(chunk) {
      if (!closed && controllerRef) controllerRef.enqueue(encoder.encode(chunk));
    },
    close() {
      if (!closed && controllerRef) {
        closed = true;
        controllerRef.close();
      }
    },
  };
}

const VALID_TEST_CONTRACT = {
  contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
  server: { id: "srv-test", version: "1.325.0-dev" },
  capabilities: ["objectives", "browser"],
};

function makeContractResponse(): Response {
  return new Response(JSON.stringify(VALID_TEST_CONTRACT), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("ConnectionSlot", () => {
  it("preserves ServerConnection identity across updates, keeps detail/mark null, and wires manage", async () => {
    const fake = createMemoryDesktopBridge();
    const fetchMock = vi.fn(async () => makeContractResponse());
    const { slot, dispose } = createConnectionSlot(fake.bridge, { fetch: fetchMock });
    try {
      const initialAll = slot.all.get();
      expect(initialAll).toHaveLength(1);
      const home = slot.home!;
      expect(home).toBe(initialAll[0]);
      expect(home.detail.get()).toBeNull();
      expect(home.mark.get()).toBeNull();
      expect(slot.preferred).toBe("home");

      let labelChanges = 0;
      const offLabel = home.label.subscribe(() => {
        labelChanges += 1;
      });
      await slot.manage!.rename("home", "My Home");
      expect(slot.all.get()[0]).toBe(home);
      expect(home.label.get()).toBe("My Home");
      expect(labelChanges).toBe(1);
      offLabel();

      const added = await slot.manage!.add("fleet://join?code=abc");
      expect(added.ok).toBe(true);
      if (!added.ok) return;
      expect(slot.all.get()).toHaveLength(2);
      expect(slot.all.get()[0]).toBe(home);

      await slot.manage!.forget(added.id);
      expect(slot.all.get()).toHaveLength(1);
      expect(slot.all.get()[0]).toBe(home);
    } finally {
      dispose();
    }
  });

  it("blocks closed connection request, events, and socket without upstream contact and supports reopen()", async () => {
    const closedRecord: BridgeConnectionRecord = {
      id: "remote-closed",
      kind: "remote",
      label: "Closed Remote",
      status: "closed",
      closed: true,
      contract: null,
      access: null,
    };
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        connections: {
          all: [closedRecord],
          homeId: null,
          preferredId: "remote-closed",
        },
      },
    });
    const fetchMock = vi.fn(async () => makeContractResponse());
    const { slot, dispose } = createConnectionSlot(fake.bridge, { fetch: fetchMock });
    try {
      const conn = slot.all.get()[0]!;
      await flushMicrotasks();

      // Closed at creation: zero join and zero upstream fetch.
      expect(conn.status.get()).toBe("closed");
      expect(fake.calls.filter((c) => c.action === "connections.join")).toHaveLength(0);
      expect(fetchMock).toHaveBeenCalledTimes(0);

      // request() rejects immediately with ConnectionHaltedError without touching fetch.
      await expect(conn.request("/api/v1/contract")).rejects.toBeInstanceOf(ConnectionHaltedError);
      expect(fetchMock).toHaveBeenCalledTimes(0);

      // events() on a halted connection stays "connecting" and opens no events socket until the connection is open
      // (shared connection: event streams survive halted states). A caller close while halted stays closed.
      const stream = conn.events();
      expect(stream.state.get()).toBe("connecting");
      expect(fetchMock).toHaveBeenCalledTimes(0);
      expect(fake.calls.filter((c) => c.action === "connections.socketOpen")).toHaveLength(0);
      stream.close();
      expect(stream.state.get()).toBe("closed");
      expect(fetchMock).toHaveBeenCalledTimes(0);

      // socket() rejects with SocketOpenError(unavailable, "closed") without touching bridge.socketOpen.
      await expect(conn.socket("chat", {})).rejects.toMatchObject({
        name: "SocketOpenError",
        kind: "unavailable",
        code: "closed",
      });
      expect(fake.calls.filter((c) => c.action === "connections.socketOpen")).toHaveLength(0);

      // reopen() sends join("reopen") -> GET /api/v1/contract -> transitions connecting -> open, and is a no-op once open.
      const observedStatuses: string[] = [];
      conn.status.subscribe(() => observedStatuses.push(conn.status.get()));
      conn.reopen();
      await flushMicrotasks();
      expect(observedStatuses).toEqual(["connecting", "open"]);
      expect(fake.calls.filter((c) => c.action === "connections.join").map((c) => c.args)).toEqual([
        { id: "remote-closed", cause: "reopen" },
      ]);

      const callsBeforeNoop = fake.calls.length;
      conn.reopen();
      expect(fake.calls.length).toBe(callsBeforeNoop);
    } finally {
      dispose();
    }
  });

  it("sends explicit cancelRelay on every stream, request-abort, terminal-status, forget, dispose, and pagehide path", async () => {
    const remote: BridgeConnectionRecord = {
      id: "remote-1",
      kind: "remote",
      label: "Remote 1",
      status: "open",
      contract: null,
      access: "full",
    };
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        connections: {
          all: [
            {
              id: "home",
              kind: "home",
              label: "This device",
              status: "open",
              contract: null,
              access: "full",
            },
            remote,
          ],
          homeId: "home",
          preferredId: "home",
        },
      },
    });

    const relayIdsSeen: string[] = [];
    const pendingFetches: Array<{ readonly relayId: string; readonly reject: (reason?: unknown) => void }> = [];
    const openStreams: Array<ReturnType<typeof makeStreamingSseResponse>> = [];

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers);
      const relayId = headers.get(RELAY_REQUEST_ID_HEADER) ?? "";
      const url = String(input);

      if (url.endsWith("/api/v1/contract")) {
        return Promise.resolve(makeContractResponse());
      }
      if (url.endsWith("/api/v1/reclaim")) {
        return Promise.resolve(new Response(JSON.stringify({ reason: "reclaimed" }), { status: 401 }));
      }
      relayIdsSeen.push(relayId);

      if (url.includes("/api/v1/events/open")) {
        const sse = makeStreamingSseResponse(["event: ping\ndata: hello\n\n"], { holdOpen: true });
        openStreams.push(sse);
        return Promise.resolve(sse.response);
      }
      if (url.includes("/api/v1/events/eof")) {
        const sse = makeStreamingSseResponse(["data: once\n\n"], { holdOpen: false });
        return Promise.resolve(sse.response);
      }
      // Hang pending request / connecting SSE until aborted.
      return new Promise<Response>((_resolve, reject) => {
        pendingFetches.push({ relayId, reject });
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        }, { once: true });
      });
    });

    const targetWin = new EventTarget() as unknown as Pick<Window, "addEventListener" | "removeEventListener"> & EventTarget;
    const { slot, dispose } = createConnectionSlot(fake.bridge, {
      fetch: fetchMock,
      reconnectBaseMs: 5_000,
      targetWindow: targetWin,
    });

    const homeConn = slot.all.get()[0]!;
    const remoteConn = slot.all.get()[1]!;
    // Wait for initial openConnection (join + GET /api/v1/contract) to settle both connections to "open".
    await flushMicrotasks();
    expect(homeConn.status.get()).toBe("open");
    expect(remoteConn.status.get()).toBe("open");

    // 1) Pre-aborted request signal never touches fetch or cancelRelay and never changes status.
    const preAborted = new AbortController();
    preAborted.abort(new DOMException("Pre-aborted", "AbortError"));
    await expect(homeConn.request("/api/v1/pre", { signal: preAborted.signal })).rejects.toThrow("Pre-aborted");
    expect(relayIdsSeen).toHaveLength(0);
    expect(homeConn.status.get()).toBe("open");

    // 2) Mid-flight request abort triggers cancelRelay with exact relayId and keeps status open.
    const reqAbort = new AbortController();
    const reqPromise = homeConn.request("/api/v1/slow", { signal: reqAbort.signal });
    const reqRelayId = relayIdsSeen[0]!;
    reqAbort.abort();
    await expect(reqPromise).rejects.toThrow();
    expect(fake.canceledRelayIds).toContain(reqRelayId);
    expect(homeConn.status.get()).toBe("open");

    const lastClosedSocketIds = (): string[] =>
      fake.calls
        .filter((c) => c.action === "connections.socketClose")
        .map((c) => (c.args as { readonly socketId?: string }).socketId ?? "");
    const openedEventSocketIds = (): string[] =>
      fake.calls
        .filter((c) => c.action === "connections.socketOpen" && (c.args as { readonly kind?: string }).kind === "events")
        .map((_, idx) => `sock-${idx + 1}`);

    // 3) ServerEventStream.close() while open receives WS event frames then closes the events socket.
    const received: string[] = [];
    const openStream = homeConn.events();
    openStream.on("ping", (data) => received.push(data));
    await flushMicrotasks();
    expect(openStream.state.get()).toBe("open");
    const openSockId = openedEventSocketIds().at(-1)!;
    fake.emitSocketMessage(openSockId, encodeConsoleEventFrame("ping", "hello"));
    expect(received).toEqual(['"hello"']);
    openStream.close();
    expect(openStream.state.get()).toBe("closed");
    expect(lastClosedSocketIds()).toContain(openSockId);

    // 4) Remote unexpected WS close transitions to reconnecting and close() during backoff stops retry.
    const eofStream = homeConn.events();
    await flushMicrotasks();
    const eofSockId = openedEventSocketIds().at(-1)!;
    fake.emitSocketClosed(eofSockId, 1006, "");
    await flushMicrotasks();
    expect(eofStream.state.get()).toBe("connecting");
    eofStream.close();

    // 5) Connection entering a halted status ("closed" via reasoned 401) closes its active events socket. The stream
    //    itself survives as "connecting" until the connection is open again; closing it here keeps it closed after reopen.
    const terminalStream = remoteConn.events();
    await flushMicrotasks();
    const terminalSockId = openedEventSocketIds().at(-1)!;
    await remoteConn.request("/api/v1/reclaim");
    expect(remoteConn.status.get()).toBe("closed");
    expect(terminalStream.state.get()).toBe("connecting");
    expect(lastClosedSocketIds()).toContain(terminalSockId);
    terminalStream.close();
    expect(terminalStream.state.get()).toBe("closed");

    // Reopen remoteConn so forget can cancel both active events socket and in-flight request.
    remoteConn.reopen();
    await flushMicrotasks();
    expect(remoteConn.status.get()).toBe("open");

    // 6) Connection removed via forget closes both active events socket and in-flight request.
    const forgetStream = remoteConn.events();
    const forgetReqPromise = remoteConn.request("/api/v1/inflight");
    const forgetReqRelayId = relayIdsSeen.at(-1)!;
    await flushMicrotasks();
    const forgetSockId = openedEventSocketIds().at(-1)!;
    await slot.manage!.forget("remote-1");
    await expect(forgetReqPromise).rejects.toThrow();
    expect(forgetStream.state.get()).toBe("closed");
    expect(lastClosedSocketIds()).toContain(forgetSockId);
    expect(fake.canceledRelayIds).toContain(forgetReqRelayId);

    // 7) pagehide closes active events sockets and cancels in-flight requests.
    const pageHideStream = homeConn.events();
    const pageHideReqPromise = homeConn.request("/api/v1/pagehide");
    const pageHideReqRelayId = relayIdsSeen.at(-1)!;
    await flushMicrotasks();
    const pageHideSockId = openedEventSocketIds().at(-1)!;
    targetWin.dispatchEvent(new Event("pagehide"));
    await expect(pageHideReqPromise).rejects.toThrow();
    expect(lastClosedSocketIds()).toContain(pageHideSockId);
    expect(fake.canceledRelayIds).toContain(pageHideReqRelayId);
    pageHideStream.close();

    // 8) dispose() on a fresh slot closes any remaining active events sockets.
    dispose();
    const { slot: slot2, dispose: dispose2 } = createConnectionSlot(fake.bridge, {
      fetch: fetchMock,
      reconnectBaseMs: 5_000,
      targetWindow: targetWin,
    });
    await flushMicrotasks();
    const disposeStream = slot2.home!.events();
    await flushMicrotasks();
    const disposeSockId = openedEventSocketIds().at(-1)!;
    dispose2();
    expect(disposeStream.state.get()).toBe("closed");
    expect(lastClosedSocketIds()).toContain(disposeSockId);
  });

  it("buffers early socket frames (incl. pre-resolve IPC race) and close in FIFO order before handlers attach, and surfaces SocketOpenError", async () => {
    const fake = createMemoryDesktopBridge();
    const { slot, dispose } = createConnectionSlot(fake.bridge);
    try {
      const home = slot.home!;

      // Inject a frame emitted BEFORE socketOpen resolves (simulates main IPC race)
      // plus another binary frame and close arriving after resolve but before handlers attach.
      const origSocketOpen = fake.bridge.connections.socketOpen;
      fake.bridge.connections.socketOpen = async (input) => {
        const res = await origSocketOpen(input);
        if (res.ok) {
          // Emitted synchronously right before socketOpen Promise returns to caller.
          fake.emitSocketMessage(res.socketId, "early-text-1");
        }
        return res;
      };

      const opened = await home.socket("chat", { objectiveId: "obj-1" });
      expect(opened.grant).toEqual({ role: "control" });
      expect("ticket" in opened.grant).toBe(false);
      expect("ttlMs" in opened.grant).toBe(false);

      // Push binary frame + close while onmessage/onclose are still null.
      fake.emitSocketMessage("sock-1", new Uint8Array([1, 2, 3, 4]));
      fake.emitSocketClosed("sock-1", 1000, "eof");

      // Credit ack must be held back while frames are still buffered.
      expect(fake.ackedSocketBytes).toHaveLength(0);

      const timeline: string[] = [];
      // Attach onclose FIRST — must NOT fire until buffered messages drain!
      opened.socket.onclose = (ev) => {
        timeline.push(`close:${ev.code}:${ev.reason}`);
      };
      expect(timeline).toEqual([]);

      opened.socket.onmessage = (ev) => {
        if (typeof ev.data === "string") {
          timeline.push(`text:${ev.data}`);
        } else {
          expect(ev.data).toBeInstanceOf(ArrayBuffer);
          timeline.push(`bin:${Array.from(new Uint8Array(ev.data)).join(",")}`);
        }
      };

      expect(timeline).toEqual(["text:early-text-1", "bin:1,2,3,4", "close:1000:eof"]);
      expect(fake.ackedSocketBytes).toEqual([{ socketId: "sock-1", bytes: 16 }]);

      // Monitoring connection refuses socket with SocketOpenError("refused", "monitoring_read_only").
      fake.setConnections([
        {
          id: "home",
          kind: "home",
          label: "Home",
          status: "open",
          contract: null,
          access: "monitoring",
        },
      ], "home");
      await expect(home.socket("chat", {})).rejects.toSatisfy((err: unknown) => {
        return err instanceof DesktopSocketOpenError && err.kind === "refused" && err.code === "monitoring_read_only";
      });
    } finally {
      dispose();
    }
  });
});

describe("ShellSlot, DeviceStorage, and theme-boot.js", () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).fleetDesktop;
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("data-view-mode");
    document.documentElement.removeAttribute("lang");
  });

  it("supports sync storage get/set, throws QuotaExceededError over cap, clears c:<id>: prefix on forget, and retires legacy keys", async () => {
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        connections: {
          all: [
            { id: "home", kind: "home", label: "Home", status: "open", contract: null, access: "full" },
            { id: "remote-1", kind: "remote", label: "Remote 1", status: "open", contract: null, access: "full" },
          ],
          homeId: "home",
          preferredId: "home",
        },
        storage: {
          maxBytes: 128,
          entries: {
            "fleet-console.theme-hint": "dark",
            "fleet-console.glass-hint": "true",
            "c:remote-1:draft": "hello",
          },
        },
      },
    });
    const { slot, retireLegacyKeys, dispose } = createShellSlot(fake.bridge);
    try {
      expect(slot.storage!.get("fleet-console.theme-hint")).toBe("dark");
      slot.storage!.set("fleet-console.browser.columnWidth", "560");
      expect(slot.storage!.get("fleet-console.browser.columnWidth")).toBe("560");

      const callsBeforeQuota = fake.calls.length;
      expect(() => slot.storage!.set("fleet-console.huge", "x".repeat(200))).toThrow(/quota/iu);
      expect(slot.storage!.get("fleet-console.huge")).toBeNull();
      expect(fake.calls.length).toBe(callsBeforeQuota);

      retireLegacyKeys();
      expect(slot.storage!.get("fleet-console.glass-hint")).toBeNull();
      expect(slot.storage!.get("fleet-console.theme-hint")).toBe("dark");

      await fake.bridge.connections.forget({ id: "remote-1" });
      expect(slot.storage!.get("c:remote-1:draft")).toBeNull();
    } finally {
      dispose();
    }
  });

  it("applies theme-boot.js synchronously from window.fleetDesktop.bootstrap.storage.entries", () => {
    (window as unknown as Record<string, unknown>).fleetDesktop = {
      bootstrap: {
        locale: "ko",
        storage: {
          maxBytes: 1024,
          entries: {
            "fleet-console.theme-hint": "whites",
          },
        },
      },
    };
    const runBoot = new Function(themeBootSource);
    runBoot();
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.viewMode).toBe("desktop");
    expect(document.documentElement.lang).toBe("ko");

    // Legacy "instrument" resolves to dark.
    (window as unknown as Record<string, unknown>).fleetDesktop = {
      bootstrap: {
        locale: "en",
        storage: {
          maxBytes: 1024,
          entries: {
            "fleet-console.theme-hint": "instrument",
          },
        },
      },
    };
    runBoot();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.lang).toBe("en");
  });

  it("tracks window state / cutouts reactively and clears captureWindow reservation on failure", async () => {
    const fake = createMemoryDesktopBridge();
    const getDisplayMedia = vi.fn(async (): Promise<MediaStream> => {
      throw new DOMException("Denied", "NotAllowedError");
    });
    const { slot, dispose } = createShellSlot(fake.bridge, { getDisplayMedia });
    try {
      let stateCount = 0;
      slot.window!.state.subscribe(() => { stateCount += 1; });
      fake.emitWindowState({ fullscreen: true, maximized: false, focused: true });
      expect(stateCount).toBe(1);
      expect(slot.window!.state.get().fullscreen).toBe(true);

      const res = await slot.managed!.captureWindow!("home", "win-1");
      expect(res).toEqual({ ok: false, reason: "screen-recording-permission" });
      expect(fake.calls.some((c) => c.action === "shell.managedPrepareCapture")).toBe(true);
      expect(fake.calls.some((c) => c.action === "shell.managedClearCapture")).toBe(true);

      // Concurrent captureWindow calls serialize prepare -> getDisplayMedia so reservations never collide.
      let releaseFirst!: () => void;
      const firstHeld = new Promise<void>((resolve) => { releaseFirst = resolve; });
      const order: string[] = [];
      getDisplayMedia.mockImplementationOnce(async () => {
        order.push("media-1:start");
        await firstHeld;
        order.push("media-1:end");
        return {} as MediaStream;
      }).mockImplementationOnce(async () => {
        order.push("media-2");
        return {} as MediaStream;
      });
      const offset = fake.calls.length;
      const reservations = () => fake.calls.slice(offset).filter((c) => c.action === "shell.managedPrepareCapture").map((c) => c.args);
      const p1 = slot.managed!.captureWindow!("home", "win-a");
      const p2 = slot.managed!.captureWindow!("home", "win-b");
      await vi.waitFor(() => expect(order).toEqual(["media-1:start"]));
      expect(reservations()).toEqual([
        { target: "home", windowId: "win-a" },
      ]);
      releaseFirst();
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.ok).toBe(true);
      expect(r2.ok).toBe(true);
      expect(order).toEqual(["media-1:start", "media-1:end", "media-2"]);
      expect(reservations()).toEqual([
        { target: "home", windowId: "win-a" },
        { target: "home", windowId: "win-b" },
      ]);
    } finally {
      dispose();
    }
  });
});

describe("ShellSlot companion focus", () => {
  it("forwards a companion's Models-page request to the main screen as a screen target, separate from commodore focus", async () => {
    const fake = createMemoryDesktopBridge();
    const { slot, dispose } = createShellSlot(fake.bridge, {});
    const seen: unknown[][] = [];
    const off = slot.companion!.onFocusCommodore!((...args) => { seen.push(args); });
    try {
      await fake.bridge.companion.openMainWindow({ connectionId: "home", surface: "models", section: "pool" });
      await fake.bridge.companion.openMainWindow({ connectionId: "lab", surface: "admiral" });
      await fake.bridge.companion.openMainWindow({ connectionId: "lab", surface: "admiral", planning: "1-2-3-4" });
      await fake.bridge.companion.openMainWindow({ commodoreId: "comm-1", objectiveId: "obj-42" });
      expect(seen).toEqual([
        [null, null, "home", { surface: "models", section: "pool" }],
        [null, null, "lab", { surface: "admiral" }],
        [null, null, "lab", { surface: "admiral", planning: "1-2-3-4" }],
        ["comm-1", "obj-42", null, null],
      ]);
    } finally {
      off();
      dispose();
    }
  });
});

describe("PopupLayerSlot, PageSlot, FontSlot, and UpdateSlot", () => {
  it("counts hold() and show() independently with idempotent release", () => {
    const fake = createMemoryDesktopBridge();
    const { slot, getCounts, dispose } = createPopupLayerSlot(fake.bridge);
    try {
      expect(slot.root.get()).not.toBeNull();
      const releaseHold = slot.hold();
      const releaseShow = slot.show();
      expect(getCounts()).toEqual({ holdCount: 1, showCount: 1 });

      releaseHold();
      releaseHold(); // idempotent
      expect(getCounts()).toEqual({ holdCount: 0, showCount: 1 });

      releaseShow();
      expect(getCounts()).toEqual({ holdCount: 0, showCount: 0 });
      const setStateCalls = fake.calls.filter((c) => c.action === "popups.setState");
      expect(setStateCalls.map((c) => c.args)).toEqual([
        { holdCount: 1, showCount: 0 },
        { holdCount: 1, showCount: 1 },
        { holdCount: 0, showCount: 1 },
        { holdCount: 0, showCount: 0 },
      ]);
    } finally {
      dispose();
    }
  });

  it("observes pageArea size and position changes, emits coalesced pages.setBounds, enforces 1-surface-per-host, and relays attachments", () => {
    const fake = createMemoryDesktopBridge();
    const resizeCallbacks: Array<() => void> = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    class FakeResizeObserver {
      private cb: () => void;
      constructor(cb: ResizeObserverCallback) {
        this.cb = () => cb([], this as unknown as ResizeObserver);
        resizeCallbacks.push(this.cb);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;

    const rafQueue: FrameRequestCallback[] = [];
    const flushRaf = (): void => {
      const pending = rafQueue.splice(0, rafQueue.length);
      for (const cb of pending) cb(16);
    };

    let currentRect: BridgePageBounds = { x: 10, y: 20, width: 400, height: 300 };
    const mountChrome: MountBrowserChromeFn = (host, deps) => {
      const area = host.ownerDocument.createElement("div");
      area.getBoundingClientRect = () => ({
        left: currentRect.x,
        top: currentRect.y,
        width: currentRect.width,
        height: currentRect.height,
        right: currentRect.x + currentRect.width,
        bottom: currentRect.y + currentRect.height,
        x: currentRect.x,
        y: currentRect.y,
        toJSON: () => ({}),
      });
      host.appendChild(area);
      deps.onPageAreaElement(area);
      return {
        unmount: () => {
          deps.onPageAreaElement(null);
          area.remove();
        },
      };
    };

    const host = document.createElement("div");
    document.body.appendChild(host);

    const { slot, dispose } = createPageSlot(fake.bridge, {
      mountBrowserChrome: mountChrome,
      requestAnimationFrame: (cb) => {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      cancelAnimationFrame: () => {},
    });

    try {
      const surfaceA = { connectionId: "home", surfaceId: "s1" };
      const detachA = slot.attach(surfaceA, host);

      const attachCall = fake.calls.find((c) => c.action === "pages.attach");
      expect(attachCall?.args).toEqual({
        connectionId: "home",
        surfaceId: "s1",
        bounds: { x: 10, y: 20, width: 400, height: 300 },
      });

      // Trigger size + position shift inside one frame -> coalesced into one setBounds.
      currentRect = { x: 48, y: 64, width: 520, height: 360 };
      for (const cb of resizeCallbacks) cb();
      window.dispatchEvent(new Event("resize"));
      flushRaf();

      const boundsCalls = fake.calls.filter((c) => c.action === "pages.setBounds");
      expect(boundsCalls).toHaveLength(1);
      expect(boundsCalls[0]?.args).toEqual({
        connectionId: "home",
        surfaceId: "s1",
        bounds: { x: 48, y: 64, width: 520, height: 360 },
      });

      // Attaching surfaceB onto the same host detaches surfaceA first.
      const surfaceB = { connectionId: "home", surfaceId: "s2" };
      const detachB = slot.attach(surfaceB, host);
      expect(fake.calls.some((c) => c.action === "pages.detach" && (c.args as { surfaceId: string }).surfaceId === "s1")).toBe(true);

      // Attachment delivery converts PNG bytes to Blob and sends acceptance back.
      let receivedBlob: Blob | null = null;
      slot.onAttachment((att) => {
        receivedBlob = att.image;
        return true;
      });
      fake.emitAttachment({
        requestId: "att-1",
        connectionId: "home",
        surfaceId: "s2",
        kind: "screenshot",
        pngBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      });
      expect(receivedBlob).toBeInstanceOf(Blob);
      expect((receivedBlob as unknown as Blob).type).toBe("image/png");
      expect(fake.attachmentReplies).toEqual([{ requestId: "att-1", accepted: true }]);

      // Host request, presentation, selectSpace, forwarded shortcuts.
      const hostReqs: string[] = [];
      slot.onHostRequest((req) => hostReqs.push(`${req.action}:${req.surface.surfaceId}`));
      fake.emitHostRequest({ connectionId: "home", surfaceId: "s2", action: "hide" });
      expect(hostReqs).toEqual(["hide:s2"]);

      fake.emitPresentation({ connectionId: "home", surfaceId: "s2", presentation: "detached" });
      expect(slot.presentation(surfaceB).get()).toBe("detached");

      slot.selectSpace(surfaceB, "space-9");
      slot.setForwardedShortcuts(["Mod+K"]);
      expect(fake.forwardedShortcuts).toEqual([["Mod+K"]]);

      detachA(); // already detached -> no-op
      detachB();
    } finally {
      dispose();
      host.remove();
      globalThis.ResizeObserver = OriginalResizeObserver;
    }
  });

  it("enumerates device fonts via window.queryLocalFonts() (returning null when unavailable) and wires updates", async () => {
    const fake = createMemoryDesktopBridge();
    const mockWin = {
      document,
      queryLocalFonts: vi.fn(async () => [
        { family: "Zed Mono" },
        { family: ".HiddenSystem" },
        { family: "Inter" },
        { family: "Inter" },
      ]),
    };

    // Inject queryLocalFonts onto window.
    (window as unknown as { queryLocalFonts?: typeof mockWin.queryLocalFonts }).queryLocalFonts = mockWin.queryLocalFonts;
    const fontSlot1 = createFontSlot(fake.bridge);
    try {
      expect(fontSlot1.deviceFonts.get()).toBe("granted");
      const list = await fontSlot1.slot.listDeviceFonts();
      expect(list?.map((f) => f.family)).toEqual(["Inter", "Zed Mono"]);
    } finally {
      fontSlot1.dispose();
      delete (window as unknown as { queryLocalFonts?: unknown }).queryLocalFonts;
    }

    // Without queryLocalFonts, reports unavailable and returns null (no fake bridge fallback).
    const fontSlot2 = createFontSlot(fake.bridge);
    try {
      expect(fontSlot2.deviceFonts.get()).toBe("unavailable");
      expect(await fontSlot2.slot.listDeviceFonts()).toBeNull();
    } finally {
      fontSlot2.dispose();
    }

    // UpdateSlot disabled -> null; enabled -> reactive state.
    const disabledFake = createMemoryDesktopBridge({
      bootstrap: { updates: { enabled: false, state: { phase: "idle" } } },
    });
    const disabledUpdates = createUpdateSlot(disabledFake.bridge);
    expect(disabledUpdates.slot).toBeNull();
    disabledUpdates.dispose();

    const enabledUpdates = createUpdateSlot(fake.bridge);
    try {
      expect(enabledUpdates.slot).not.toBeNull();
      await enabledUpdates.slot!.check();
      expect(fake.calls.some((c) => c.action === "updates.check")).toBe(true);
      fake.emitUpdateState({ phase: "available", version: "0.50.0" });
      expect(enabledUpdates.slot!.state.get()).toEqual({ phase: "available", version: "0.50.0" });
      await enabledUpdates.slot!.download!();
      expect(enabledUpdates.slot!.state.get()).toEqual({ phase: "ready", version: "0.50.0" });
      await enabledUpdates.slot!.install();
      expect(fake.calls.some((c) => c.action === "updates.install")).toBe(true);
    } finally {
      enabledUpdates.dispose();
    }

    // Composite assembly check.
    const assembled = createDesktopScreenSlots(fake.bridge);
    expect(assembled.slots.connections.home?.id).toBe("home");
    assembled.dispose();
  });

  it("mounts real React screen/chrome mountBrowserChrome on pages.attach, observes [data-fc-page-area], and passes the popup slot through", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const fake = createMemoryDesktopBridge();
    const popups = createPopupLayerSlot(fake.bridge);
    const resizeCallbacks: Array<() => void> = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    class FakeResizeObserver {
      private cb: () => void;
      constructor(cb: ResizeObserverCallback) {
        this.cb = () => cb([], this as unknown as ResizeObserver);
        resizeCallbacks.push(this.cb);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;

    const host = document.createElement("div");
    host.getBoundingClientRect = () => new DOMRect(20, 30, 800, 600);
    document.body.appendChild(host);
    let present!: (element: Element) => void;
    vi.stubGlobal("PerformanceObserver", class {
      static supportedEntryTypes = ["element"];
      constructor(callback: (list: { getEntries(): unknown[] }) => void) {
        present = (element) => callback({ getEntries: () => [{ identifier: element.getAttribute("elementtiming"), element }] });
      }
      observe() {}
      disconnect() {}
    });
    const { slot, dispose } = createPageSlot(fake.bridge, {
      popups: popups.slot,
      requestAnimationFrame: (cb) => {
        cb(16);
        return 1;
      },
      cancelAnimationFrame: () => {},
    });

    try {
      let detach: (() => void) | null = null;
      await act(async () => {
        detach = slot.attach({ connectionId: "home", surfaceId: "primary" }, host);
        // React hasn't committed the page area yet; the host also contains the address bar and tabs.
        expect(fake.calls.find((c) => c.action === "pages.attach")?.args).toEqual({
          connectionId: "home", surfaceId: "primary", bounds: null,
        });
        await flushMicrotasks();
      });

      const pageArea = host.querySelector("[data-fc-page-area='true']") as HTMLElement | null;
      expect(pageArea).not.toBeNull();
      expect(host.querySelector(".fc-chrome")).not.toBeNull();

      // Update mocked pageArea rect and trigger ResizeObserver -> pages.setBounds fires with real element bounds.
      pageArea!.getBoundingClientRect = () => ({
        left: 72,
        top: 90,
        width: 640,
        height: 480,
        right: 712,
        bottom: 570,
        x: 72,
        y: 90,
        toJSON: () => ({}),
      });
      for (const cb of resizeCallbacks) cb();

      const chromeGlyph = host.querySelector(".fc-close-view")!;
      present(chromeGlyph.cloneNode(true) as Element); // Not this attachment's painted chrome.
      expect(fake.calls.filter((c) => c.action === "pages.setBounds")).toHaveLength(0);
      present(chromeGlyph);
      const setBoundsCalls = fake.calls.filter((c) => c.action === "pages.setBounds");
      expect(setBoundsCalls.at(-1)?.args).toEqual({
        connectionId: "home",
        surfaceId: "primary",
        bounds: { x: 72, y: 90, width: 640, height: 480 },
      });

      // The chrome receives the contract's PopupLayerSlot directly: hold() is counted on the slot itself.
      const release = popups.slot.hold();
      expect(popups.getCounts()).toEqual({ holdCount: 1, showCount: 0 });
      release();
      expect(popups.getCounts()).toEqual({ holdCount: 0, showCount: 0 });

      // Contract v0.46: PageSlot.closeWindow forwards to pages.closeWindow
      slot.closeWindow({ connectionId: "home", surfaceId: "primary" });
      expect(fake.calls.some((c) => c.action === "pages.closeWindow")).toBe(true);

      await act(async () => {
        detach?.();
      });
      expect(host.querySelector(".fc-chrome")).toBeNull();
    } finally {
      dispose();
      popups.dispose();
      host.remove();
      globalThis.ResizeObserver = OriginalResizeObserver;
      vi.unstubAllGlobals();
    }
  });
});

describe("Conformance against @fleet-console/screen/testing reference doubles", () => {
  it("matches SocketOpenError kinds (refused, unreachable, unavailable) and OpenedSocket grant shape", async () => {
    const scenarios: readonly {
      readonly label: string;
      readonly kind: "refused" | "unreachable" | "unavailable";
      readonly code: string | null;
    }[] = [
      { label: "refused", kind: "refused", code: "monitoring_read_only" },
      { label: "unreachable", kind: "unreachable", code: "busy" },
      { label: "unavailable", kind: "unavailable", code: "closed" },
    ];

    for (const scenario of scenarios) {
      // Reference behavior from @fleet-console/screen/testing
      const refConn = createFakeServerConnection({
        status: scenario.kind === "unavailable" ? "closed" : "open",
        onSocket: () => {
          throw createSocketOpenError(scenario.kind, scenario.code);
        },
      });
      let refErr: { name: string; kind: string; code: string | null } | null = null;
      try {
        await refConn.socket("chat", {});
      } catch (err) {
        const e = err as { name: string; kind: string; code: string | null };
        refErr = { name: e.name, kind: e.kind, code: e.code };
      }

      // Desktop slot behavior backed by memory fake bridge
      const fake = createMemoryDesktopBridge({
        bootstrap: {
          connections: {
            all: [{
              id: "home",
              kind: "home",
              label: "Home",
              status: scenario.kind === "unavailable" ? "closed" : "open",
              contract: null,
              access: "full",
            }],
            homeId: "home",
            preferredId: "home",
          },
        },
      });
      if (scenario.kind !== "unavailable") {
        fake.setNextSocketOpenResult({ ok: false, kind: scenario.kind, code: scenario.code });
      }
      const { slot, dispose } = createConnectionSlot(fake.bridge);
      let desktopErr: { name: string; kind: string; code: string | null } | null = null;
      try {
        await slot.home!.socket("chat", {});
      } catch (err) {
        const e = err as { name: string; kind: string; code: string | null };
        desktopErr = { name: e.name, kind: e.kind, code: e.code };
      } finally {
        dispose();
      }

      expect(desktopErr, `scenario=${scenario.label}`).toEqual(refErr);
    }

    // Success case: OpenedSocket { socket, grant } with readyState === 1 and no ticket/ttlMs.
    const refOpened = await createFakeServerConnection().socket("chat", { objectiveId: "obj-1" });
    const fake = createMemoryDesktopBridge();
    const { slot, dispose } = createConnectionSlot(fake.bridge);
    try {
      const desktopOpened = await slot.home!.socket("chat", { objectiveId: "obj-1" });
      expect(desktopOpened.socket.readyState).toBe(refOpened.socket.readyState);
      expect(desktopOpened.grant.role).toBe(refOpened.grant.role);
      expect("ticket" in desktopOpened.grant).toBe(false);
      expect("ttlMs" in desktopOpened.grant).toBe(false);
    } finally {
      dispose();
    }
  });

  it("matches pre-attach SocketLike frame and close FIFO buffering", async () => {
    const drainSocket = (sock: {
      onmessage: ((ev: { readonly data: string | ArrayBuffer }) => void) | null;
      onclose: ((ev: { readonly code: number; readonly reason: string }) => void) | null;
    }): string[] => {
      const events: string[] = [];
      sock.onmessage = (ev) => {
        if (typeof ev.data === "string") events.push(`text:${ev.data}`);
        else events.push(`bin:${Array.from(new Uint8Array(ev.data)).join(",")}`);
      };
      sock.onclose = (ev) => {
        events.push(`close:${ev.code}:${ev.reason}`);
      };
      return events;
    };

    // Reference FakeSocketLike
    const refSock = createFakeSocket();
    refSock.receive("frame-1");
    refSock.receive(new Uint8Array([9, 8, 7]).buffer);
    refSock.triggerClose(1000, "done");
    const refEvents = drainSocket(refSock);

    // Desktop SocketLike
    const fake = createMemoryDesktopBridge();
    const { slot, dispose } = createConnectionSlot(fake.bridge);
    try {
      const opened = await slot.home!.socket("chat", {});
      fake.emitSocketMessage("sock-1", "frame-1");
      fake.emitSocketMessage("sock-1", new Uint8Array([9, 8, 7]));
      fake.emitSocketClosed("sock-1", 1000, "done");
      const desktopEvents = drainSocket(opened.socket);
      expect(desktopEvents).toEqual(refEvents);
      expect(opened.socket.readyState).toBe(refSock.readyState);
    } finally {
      dispose();
    }
  });

  it("matches PopupLayerSlot independent hold/show counting and DeviceStorage quota behavior", () => {
    // Popup hold/show counting comparison
    const runPopupSequence = (
      popups: { hold(): () => void; show(): () => void },
      readCounts: () => { holdCount: number; showCount: number },
    ): Array<{ holdCount: number; showCount: number }> => {
      const trace: Array<{ holdCount: number; showCount: number }> = [readCounts()];
      const h1 = popups.hold();
      trace.push(readCounts());
      const s1 = popups.show();
      const s2 = popups.show();
      trace.push(readCounts());
      h1();
      h1(); // idempotent double release
      trace.push(readCounts());
      s1();
      s2();
      trace.push(readCounts());
      return trace;
    };

    const refBundle = createFakeScreenSlots();
    const refTrace = runPopupSequence(refBundle.slots.popups, () => ({
      holdCount: refBundle.popups.getHoldCount(),
      showCount: refBundle.popups.getShowCount(),
    }));

    const fake = createMemoryDesktopBridge();
    const desktopPopups = createPopupLayerSlot(fake.bridge);
    try {
      const desktopTrace = runPopupSequence(desktopPopups.slot, () => ({ ...desktopPopups.getCounts() }));
      expect(desktopTrace).toEqual(refTrace);
    } finally {
      desktopPopups.dispose();
    }

    // DeviceStorage sync read/write/delete & quota rejection comparison
    const refStorage = createFakeDeviceStorage({ init: "1" }, { maxTotalBytes: 64 });
    const fakeStorageBridge = createMemoryDesktopBridge({
      bootstrap: { storage: { maxBytes: 64, entries: { init: "1" } } },
    });
    const desktopShell = createShellSlot(fakeStorageBridge.bridge);
    try {
      const desktopStorage = desktopShell.slot.storage!;
      expect(desktopStorage.get("init")).toBe(refStorage.get("init"));
      refStorage.set("k", "val");
      desktopStorage.set("k", "val");
      expect(desktopStorage.get("k")).toBe(refStorage.get("k"));

      let refThrew = false;
      try { refStorage.set("big", "a".repeat(100)); } catch { refThrew = true; }
      let desktopThrew = false;
      try { desktopStorage.set("big", "a".repeat(100)); } catch { desktopThrew = true; }
      expect(desktopThrew).toBe(refThrew);
      expect(desktopStorage.get("big")).toBe(refStorage.get("big"));

      refStorage.set("k", null);
      desktopStorage.set("k", null);
      expect(desktopStorage.get("k")).toBe(refStorage.get("k"));
    } finally {
      desktopShell.dispose();
    }
  });

  it("pauses SSE retries during reconnecting, resumes on wake -> open, and delivers onclose-only sockets on a microtask (web-connection parity)", async () => {
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        connections: {
          all: [{
            id: "home",
            kind: "home",
            label: "Home",
            status: "connecting",
            contract: null,
            access: "full",
          }],
          homeId: "home",
          preferredId: "home",
        },
      },
    });
    let serverReachable = false;
    let sseFetchCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/v1/contract")) {
        if (!serverReachable) {
          throw new TypeError("Failed to fetch");
        }
        return makeContractResponse();
      }
      sseFetchCount += 1;
      return makeStreamingSseResponse(["data: ready\n\n"], { holdOpen: true }).response;
    });
    const { slot, dispose } = createConnectionSlot(fake.bridge, { fetch: fetchMock, reconnectBaseMs: 60_000 });
    try {
      const home = slot.home!;
      const stream = home.events();
      await flushMicrotasks();
      // Initial contract probe failed -> status === "reconnecting" -> no futile events socketOpen is issued.
      expect(home.status.get()).toBe("reconnecting");
      expect(stream.state.get()).toBe("connecting");
      expect(fake.calls.filter((c) => c.action === "connections.socketOpen")).toHaveLength(0);

      // Once server becomes reachable and main emits wake("online"), status -> "open" and the events socket opens immediately.
      serverReachable = true;
      fake.emitConnectionsWake({ reason: "online", id: "home" });
      await flushMicrotasks();
      expect(home.status.get()).toBe("open");
      expect(fake.calls.filter((c) => c.action === "connections.socketOpen")).toHaveLength(1);
      expect(stream.state.get()).toBe("open");
      stream.close();

      // Caller sets ONLY onclose (never onmessage) after an early frame + close arrived -> microtask fallback delivers onclose.
      const opened = await home.socket("chat", {});
      fake.emitSocketMessage("sock-2", "unread-early");
      fake.emitSocketClosed("sock-2", 1000, "peer_done");
      const closedEvents: Array<{ code: number; reason: string }> = [];
      opened.socket.onclose = (ev) => closedEvents.push(ev);
      expect(closedEvents).toHaveLength(0);
      await flushMicrotasks();
      expect(closedEvents).toEqual([{ code: 1000, reason: "peer_done" }]);
    } finally {
      dispose();
    }
  });

  it("tracks BrowserColumn host lifecycle and multi-frame divider drag without frame lag", async () => {
    const fake = createMemoryDesktopBridge();
    const assembled = createDesktopScreenSlots(fake.bridge, {
      pages: {
        mountBrowserChrome: (host, deps) => {
          const area = host.ownerDocument.createElement("div");
          area.getBoundingClientRect = () => {
            const width = Number.parseInt(host.style.width || "560", 10);
            const left = 1280 - width;
            return {
              left,
              top: 52,
              width,
              height: 748,
              right: 1280,
              bottom: 800,
              x: left,
              y: 52,
              toJSON: () => ({}),
            };
          };
          host.appendChild(area);
          deps.onPageAreaElement(area);
          return {
            unmount: () => {
              deps.onPageAreaElement(null);
              area.remove();
            },
          };
        },
        requestAnimationFrame: (cb) => {
          rafQueue.push(cb);
          return rafQueue.length;
        },
        cancelAnimationFrame: () => {},
      },
    });
    const rafQueue: FrameRequestCallback[] = [];
    const flushFrame = (): void => {
      const pending = rafQueue.splice(0, rafQueue.length);
      for (const cb of pending) cb(16);
    };

    const surface = { connectionId: "home", surfaceId: "global" };
    const host = document.createElement("div");
    host.style.width = "560px";
    document.body.appendChild(host);

    const detachRef: { current: (() => void) | null } = { current: null };
    const unsubHostReq = assembled.slots.pages!.onHostRequest((req) => {
      if (req.action === "show" && !detachRef.current) {
        detachRef.current = assembled.slots.pages!.attach(req.surface, host);
      } else if (req.action === "hide" && detachRef.current) {
        detachRef.current();
        detachRef.current = null;
      }
    });

    try {
      // 1) Main asks to show surface -> BrowserColumn attaches host.
      fake.emitHostRequest({ connectionId: "home", surfaceId: "global", action: "show" });
      expect(detachRef.current).not.toBeNull();
      expect(fake.calls.find((c) => c.action === "pages.attach")?.args).toEqual({
        connectionId: "home",
        surfaceId: "global",
        bounds: { x: 720, y: 52, width: 560, height: 748 },
      });

      // 2) Divider drags across 3 consecutive animation frames: host.style.width changes each frame,
      //    and pages.setBounds tracks every frame with zero dropped or delayed frames.
      const dragWidths = [520, 480, 440];
      for (const nextWidth of dragWidths) {
        host.style.width = `${nextWidth}px`;
        await flushMicrotasks(); // allow MutationObserver on style attribute to queue rAF
        flushFrame();
      }
      const boundsAfterDrag = fake.calls
        .filter((c) => c.action === "pages.setBounds")
        .map((c) => (c.args as { bounds: BridgePageBounds }).bounds);
      expect(boundsAfterDrag).toEqual([
        { x: 760, y: 52, width: 520, height: 748 },
        { x: 800, y: 52, width: 480, height: 748 },
        { x: 840, y: 52, width: 440, height: 748 },
      ]);

      // 3) Column width persists in device storage under fleet-console.browser.columnWidth.
      assembled.slots.shell.storage!.set("fleet-console.browser.columnWidth", "440");
      expect(assembled.slots.shell.storage!.get("fleet-console.browser.columnWidth")).toBe("440");

      // 4) Detaching into a window flips presentation -> "detached"; column collapses and detaches.
      let sawDetached = false;
      const offPres = assembled.slots.pages!.presentation(surface).subscribe(() => {
        if (assembled.slots.pages!.presentation(surface).get() === "detached") {
          sawDetached = true;
          detachRef.current?.();
          detachRef.current = null;
        }
      });
      fake.emitPresentation({ connectionId: "home", surfaceId: "global", presentation: "detached" });
      offPres();
      expect(sawDetached).toBe(true);
      expect(fake.calls.some((c) => c.action === "pages.detach")).toBe(true);
    } finally {
      unsubHostReq();
      detachRef.current?.();
      host.remove();
      assembled.dispose();
    }
  });

  it("tracks every frame of a 200ms sibling CSS transition (0 DOM mutations, 0 host resizes), emits 0 IPCs at rest, pauses while hidden, and keeps 0px divider-drag gap", async () => {
    const fake = createMemoryDesktopBridge();
    const originalRO = globalThis.ResizeObserver;
    const resizeCallbacks: Array<() => void> = [];
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCallbacks.push(() => cb([], this as unknown as ResizeObserver));
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;

    // Controlled rAF queue so we can step each ~16.67ms frame deterministically across a 200ms transition.
    let nextRafId = 1;
    const rafPending = new Map<number, FrameRequestCallback>();
    const canceledIds: number[] = [];
    const customRaf = (cb: FrameRequestCallback): number => {
      const id = nextRafId++;
      rafPending.set(id, cb);
      return id;
    };
    const customCancelRaf = (id: number): void => {
      canceledIds.push(id);
      rafPending.delete(id);
    };
    const stepFrame = (timestampMs: number): void => {
      const batch = [...rafPending.entries()];
      rafPending.clear();
      for (const [, cb] of batch) cb(timestampMs);
    };

    // Layout model: sibling sidebar collapses from 280px -> 48px over 200ms CSS transition (12 frames).
    // The browser column host keeps constant size (width=560, height=748), so ONLY `left` (x) shifts!
    let hostLeft = 720;
    let hostWidth = 560;
    const sibling = document.createElement("aside");
    sibling.className = "sidebar is-expanded";
    const host = document.createElement("div");
    document.body.append(sibling, host);

    const makeAreaRect = (): DOMRect => ({
      left: hostLeft,
      top: 52,
      width: hostWidth,
      height: 748,
      right: hostLeft + hostWidth,
      bottom: 800,
      x: hostLeft,
      y: 52,
      toJSON: () => ({}),
    });

    // Reference baseline: the old observer-only strategy (MutationObserver on document.body + ResizeObserver + resize/scroll).
    const observerOnlySent: BridgePageBounds[] = [];
    let observerOnlyLast: BridgePageBounds = { x: hostLeft, y: 52, width: hostWidth, height: 748 };
    let observerOnlyPending = false;
    const observerOnlySchedule = (): void => {
      if (observerOnlyPending) return;
      observerOnlyPending = true;
      customRaf(() => {
        observerOnlyPending = false;
        const r = makeAreaRect();
        const next = { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
        if (next.x !== observerOnlyLast.x || next.width !== observerOnlyLast.width) {
          observerOnlyLast = next;
          observerOnlySent.push(next);
        }
      });
    };
    const baselineMo = new MutationObserver(() => observerOnlySchedule());
    baselineMo.observe(document.body, { attributes: true, attributeFilter: ["style", "class"], subtree: true, childList: true });

    const { slot, dispose } = createPageSlot(fake.bridge, {
      mountBrowserChrome: (mountHost, deps) => {
        const area = mountHost.ownerDocument.createElement("div");
        area.getBoundingClientRect = makeAreaRect;
        mountHost.appendChild(area);
        deps.onPageAreaElement(area);
        return {
          unmount: () => {
            deps.onPageAreaElement(null);
            area.remove();
          },
        };
      },
      requestAnimationFrame: customRaf,
      cancelAnimationFrame: customCancelRaf,
    });

    const surface = { connectionId: "home", surfaceId: "css-transition" };
    const detach = slot.attach(surface, host);

    try {
      // Initial attach sent x=720, width=560 and scheduled frame 1.
      expect(fake.calls.find((c) => c.action === "pages.attach")?.args).toEqual({
        connectionId: "home",
        surfaceId: "css-transition",
        bounds: { x: 720, y: 52, width: 560, height: 748 },
      });
      expect(rafPending.size).toBe(1);

      // t=0ms: sibling class toggles ONCE to start a 200ms CSS width transition (280px -> 48px, delta = -232px).
      sibling.className = "sidebar is-collapsed";
      await flushMicrotasks();

      // Step 12 frames (16.67ms * 12 = 200ms). Zero DOM mutations and zero ResizeObserver callbacks occur during frames 1..12!
      const expectedFrameXs: number[] = [];
      for (let frame = 1; frame <= 12; frame += 1) {
        const t = frame / 12;
        hostLeft = Math.round(720 - 232 * t);
        expectedFrameXs.push(hostLeft);
        stepFrame(frame * (200 / 12));
      }

      const rafModeBounds = fake.calls
        .filter((c) => c.action === "pages.setBounds")
        .map((c) => (c.args as { bounds: BridgePageBounds }).bounds);

      // Side-by-side verdict:
      // - Observer-only baseline caught at most frame 1 (triggered by the initial class toggle) and missed frames 2..12,
      //   leaving the native view stranded >200px away from the final x=488!
      expect(observerOnlySent.length).toBeLessThanOrEqual(1);
      expect(observerOnlyLast.x).toBeGreaterThan(680);

      // - Per-frame rAF-while-visible emitted ALL 12 frames with exact x coordinates and 0px final error!
      expect(rafModeBounds.map((b) => b.x)).toEqual(expectedFrameXs);
      expect(rafModeBounds.at(-1)).toEqual({ x: 488, y: 52, width: 560, height: 748 });

      // At rest: 10 stationary frames emit ZERO additional pages.setBounds IPCs.
      const countAtRest = fake.calls.filter((c) => c.action === "pages.setBounds").length;
      for (let i = 1; i <= 10; i += 1) {
        stepFrame(200 + i * 16.67);
      }
      expect(fake.calls.filter((c) => c.action === "pages.setBounds")).toHaveLength(countAtRest);

      // Visibility pause: hiding the document cancels the active rAF handle (0 frames scheduled while hidden).
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
      expect(rafPending.size).toBe(0);
      expect(canceledIds.length).toBeGreaterThan(0);

      // Visibility resume: restoring visibility re-measures immediately and restarts the rAF loop.
      hostLeft = 460;
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      document.dispatchEvent(new Event("visibilitychange"));
      expect(rafPending.size).toBe(1);
      expect(
        (fake.calls.filter((c) => c.action === "pages.setBounds").at(-1)?.args as { bounds: BridgePageBounds }).bounds.x,
      ).toBe(460);

      // Divider drag 0px gap: same-frame ResizeObserver catches width updates immediately (even before next rAF),
      // and the subsequent rAF deduplicates with zero extra IPC.
      const countBeforeDrag = fake.calls.filter((c) => c.action === "pages.setBounds").length;
      hostWidth = 610;
      hostLeft = 410;
      for (const cb of resizeCallbacks) cb();
      expect(fake.calls.filter((c) => c.action === "pages.setBounds")).toHaveLength(countBeforeDrag + 1);
      expect(
        (fake.calls.filter((c) => c.action === "pages.setBounds").at(-1)?.args as { bounds: BridgePageBounds }).bounds,
      ).toEqual({ x: 410, y: 52, width: 610, height: 748 });
      stepFrame(400);
      expect(fake.calls.filter((c) => c.action === "pages.setBounds")).toHaveLength(countBeforeDrag + 1);

      // Horizontal dock slide alignment: during data-browser-panel-motion="true", ResizeObserver queues
      // frame N's bounds for the next rAF so the native WebContentsView moves after frame N paints, not ahead of it.
      const countBeforeSlide = fake.calls.filter((c) => c.action === "pages.setBounds").length;
      document.documentElement.dataset.browserPanelMotion = "true";
      hostLeft = 520;
      for (const cb of resizeCallbacks) cb();
      expect(fake.calls.filter((c) => c.action === "pages.setBounds")).toHaveLength(countBeforeSlide);
      stepFrame(416.67);
      expect(fake.calls.filter((c) => c.action === "pages.setBounds")).toHaveLength(countBeforeSlide + 1);
      expect(fake.calls.filter((c) => c.action === "pages.setBounds").at(-1)?.args).toEqual({
        connectionId: "home",
        surfaceId: "css-transition",
        bounds: { x: 520, y: 52, width: 610, height: 748 },
        sliding: true,
      });
      delete document.documentElement.dataset.browserPanelMotion;
      stepFrame(433.34);
      expect(fake.calls.filter((c) => c.action === "pages.setBounds")).toHaveLength(countBeforeSlide + 2);
      expect(fake.calls.filter((c) => c.action === "pages.setBounds").at(-1)?.args).toEqual({
        connectionId: "home",
        surfaceId: "css-transition",
        bounds: { x: 520, y: 52, width: 610, height: 748 },
      });

      // Detach stops the rAF loop immediately.
      detach();
      expect(rafPending.size).toBe(0);
    } finally {
      delete document.documentElement.dataset.browserPanelMotion;
      baselineMo.disconnect();
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      detach();
      dispose();
      sibling.remove();
      host.remove();
      globalThis.ResizeObserver = originalRO;
    }
  });

  it("matches @fleet-console/ui/popup-layer passive-to-hold keyboard elevation handoff and Contract v0.30 deep-route assets", () => {
    const fake = createMemoryDesktopBridge();
    const popups = createPopupLayerSlot(fake.bridge);
    try {
      // Passive toast raises show() -> Tab enters toast (elevates via hold() while show stays active)
      // -> Tab steps to a second passive toast (acquires next hold() BEFORE releasing previous so holdCount never dips to 0)
      // -> exit drops holdCount back to 0 while showCount stays 1 -> toast closes.
      const releaseShow = popups.slot.show();
      const holdToast1 = popups.slot.hold();
      const holdToast2 = popups.slot.hold();
      holdToast1();
      holdToast2();
      releaseShow();

      const setStates = fake.calls
        .filter((c) => c.action === "popups.setState")
        .map((c) => c.args);
      expect(setStates).toEqual([
        { holdCount: 0, showCount: 1 },
        { holdCount: 1, showCount: 1 },
        { holdCount: 2, showCount: 1 },
        { holdCount: 1, showCount: 1 },
        { holdCount: 0, showCount: 1 },
        { holdCount: 0, showCount: 0 },
      ]);
      expect(popups.slot.root.get()?.ownerDocument).toBe(document);
    } finally {
      popups.dispose();
    }

    // Contract v0.30: Desktop routeBase is "" and screen/index.html uses root-absolute asset URLs.
    expect(DESKTOP_ROUTE_BASE).toBe("");
    for (const match of indexHtmlSource.matchAll(/(?:src|href)="([^"]+)"/gu)) {
      expect(match[1]?.startsWith("/"), `Expected root-absolute URL, got ${match[1]}`).toBe(true);
    }
  });

  it("retries latest pages.setBounds, popups.setSlots, and popups.setState on the next frame after a rate-limit rejection", async () => {
    const fake = createMemoryDesktopBridge();
    let rejectNextSetBounds = true;
    let rejectNextSetState = true;
    let rejectNextSetSlots = true;
    const setBoundsObserved: Array<{ width: number; height: number }> = [];
    const setStateObserved: Array<{ holdCount: number; showCount: number }> = [];
    const setSlotsObserved: Array<number> = [];

    const wrappedBridge = {
      ...fake.bridge,
      pages: {
        ...fake.bridge.pages,
        setBounds: vi.fn(async (input: { readonly bounds: { readonly width: number; readonly height: number } }) => {
          if (rejectNextSetBounds) {
            rejectNextSetBounds = false;
            throw new Error("bridge_rejected:rate_limited");
          }
          setBoundsObserved.push({ width: input.bounds.width, height: input.bounds.height });
          return { ok: true as const };
        }),
      },
      popups: {
        ...fake.bridge.popups,
        setSlots: vi.fn(async (input: { readonly slots: readonly { readonly slot: string; readonly rect: { readonly width: number } | null }[] }) => {
          if (rejectNextSetSlots) {
            rejectNextSetSlots = false;
            throw new Error("bridge_rejected:rate_limited");
          }
          const toast = input.slots.find((s) => s.slot === "toast");
          setSlotsObserved.push(toast?.rect?.width ?? 0);
          return { ok: true as const };
        }),
        setState: vi.fn(async (input: { readonly holdCount: number; readonly showCount: number }) => {
          if (rejectNextSetState) {
            rejectNextSetState = false;
            throw new Error("bridge_rejected:rate_limited");
          }
          setStateObserved.push({ holdCount: input.holdCount, showCount: input.showCount });
          return { ok: true as const };
        }),
      },
    };

    // 1) pages.setBounds: rejected update resets lastSentBounds and resends latest bounds on the next frame.
    let currentWidth = 640;
    const rafQueue: FrameRequestCallback[] = [];
    const host = document.createElement("div");
    const area = document.createElement("div");
    area.setAttribute("data-fc-page-area", "true");
    area.getBoundingClientRect = () =>
      ({ left: 10, top: 20, width: currentWidth, height: 480, right: 10 + currentWidth, bottom: 500, x: 10, y: 20, toJSON: () => ({}) }) as DOMRect;
    host.appendChild(area);
    document.body.appendChild(host);
    const pageSlot = createPageSlot(wrappedBridge, {
      requestAnimationFrame: (cb) => {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      cancelAnimationFrame: () => {},
      mountBrowserChrome: (_container, ctx) => {
        ctx.onPageAreaElement(area);
        return { unmount: () => {} };
      },
    });
    const detach = pageSlot.slot.attach(
      { connectionId: "home", surfaceId: "default" },
      host,
    );
    try {
      // Trigger first bounds change -> rejected by rate limit -> next animation frame resends latest width (720).
      currentWidth = 680;
      rafQueue.shift()?.(16);
      await Promise.resolve();
      currentWidth = 720;
      rafQueue.shift()?.(32);
      await Promise.resolve();
      expect(setBoundsObserved).toEqual([{ width: 720, height: 480 }]);
    } finally {
      detach();
      host.remove();
      pageSlot.dispose();
    }

    // 2) popups.setSlots + popups.setState: rejected updates retry with latest values on the next frame.
    const viewPoolBridge = {
      ...wrappedBridge,
      bootstrap: {
        ...wrappedBridge.bootstrap,
        popupLayer: { mode: "view-pool" as const, slots: ["primary", "guard", "toast", "rail"] as const },
      },
    };
    const popups = createPopupLayerSlot(viewPoolBridge, {
      viewPoolOptions: {
        openWindow: () => null, // falls back to same-document while still reconciling bridge.popups.setSlots
      },
    });
    try {
      // First setSlotRect call is rejected; updating to 360 before retry ensures latest width (360) is delivered.
      popups.chromePool?.setSlotRect("toast", { x: 10, y: 10, width: 320, height: 48 }, { zIndex: 200, inputMode: "passive" });
      popups.chromePool?.setSlotRect("toast", { x: 10, y: 10, width: 360, height: 48 }, { zIndex: 200, inputMode: "passive" });
      const release = popups.slot.hold();
      await new Promise((r) => setTimeout(r, 60));
      expect(setSlotsObserved.at(-1)).toBe(360);
      expect(setStateObserved).toEqual([{ holdCount: 1, showCount: 0 }]);
      release();
    } finally {
      popups.dispose();
    }
  });

  it("buffers the latest shell.openBrowserHandoff in ShellSlot until the screen subscribes", () => {
    const fake = createMemoryDesktopBridge();
    const { slot, dispose } = createShellSlot(fake.bridge);
    try {
      const commodoreId = "11111111-2222-3333-4444-555555555555";
      const objectiveId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
      fake.emitBrowserOpenHandoff({ connectionId: "c1", commodoreId: "00000000-0000-0000-0000-000000000001" });
      fake.emitBrowserOpenHandoff({ connectionId: "c2", commodoreId, objectiveId });

      const delivered: Array<{ readonly connectionId?: string | null; readonly commodoreId?: string; readonly objectiveId?: string }> = [];
      const unsub = slot.onBrowserOpenHandoff?.((payload) => delivered.push(payload));
      expect(delivered).toEqual([{ connectionId: "c2", commodoreId, objectiveId }]);

      fake.emitBrowserOpenHandoff({ connectionId: null, commodoreId });
      expect(delivered).toEqual([
        { connectionId: "c2", commodoreId, objectiveId },
        { connectionId: null, commodoreId },
      ]);
      unsub?.();
    } finally {
      dispose();
    }
  });
});
