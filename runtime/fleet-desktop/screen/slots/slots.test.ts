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
import { createPageSlot } from "./pages.js";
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
      slot.storage!.set("fleet-console.side-width", "560");
      expect(slot.storage!.get("fleet-console.side-width")).toBe("560");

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
      await fake.bridge.companion.openMainWindow({ commodoreId: "comm-1", objectiveId: "obj-42" });
      expect(seen).toEqual([
        [null, null, "home", { surface: "models", section: "pool" }],
        [null, null, "lab", { surface: "admiral" }],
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

  it("opens and closes a browser window and relays attachments", () => {
    const fake = createMemoryDesktopBridge();
    const { slot, dispose } = createPageSlot(fake.bridge);
    const surfaceB = { connectionId: "home", surfaceId: "s2" };
    try {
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

      slot.openWindow(surfaceB);
      expect(slot.presentation(surfaceB).get()).toBe("detached");

      slot.selectSpace(surfaceB, "space-9");
      slot.setForwardedShortcuts(["Mod+K"]);
      expect(fake.forwardedShortcuts).toEqual([["Mod+K"]]);

      slot.closeWindow(surfaceB);
      expect(slot.presentation(surfaceB).get()).toBe("none");
    } finally {
      dispose();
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

  it("retries latest popups.setSlots, and popups.setState on the next frame after a rate-limit rejection", async () => {
    const fake = createMemoryDesktopBridge();
    let rejectNextSetState = true;
    let rejectNextSetSlots = true;
    const setStateObserved: Array<{ holdCount: number; showCount: number }> = [];
    const setSlotsObserved: Array<number> = [];

    const wrappedBridge = {
      ...fake.bridge,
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
