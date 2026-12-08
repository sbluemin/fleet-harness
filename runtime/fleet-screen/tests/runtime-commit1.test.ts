import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LEGACY_SERVER_STORAGE_MIGRATED_KEY,
  isLegacyServerStorageKey,
  migrateLegacyServerStorage,
} from "@fleet-console/screen/storage";
import {
  bindActiveServerForTest,
  bindTestStorage,
  createFakeDeviceStorage,
  createFakeScreenSlots,
  createFakeServerConnection,
  createFakeSocket,
  createSocketOpenError,
} from "../core/client/src/runtime/fake-slots.js";
import { requestServer } from "../core/client/src/runtime/server-bucket.js";
import { NoActiveConnectionError } from "../core/client/src/runtime/server-store.js";
import {
  BROWSER_COLUMN_WIDTH_KEY,
  ConnectionClosedError,
  ConnectionUnavailableError,
  EventStreamLimitError,
  MonitoringReadOnlyError,
  ScreenStorageNotBoundError,
  createLayoutPolicyStore,
  createScreenStorage,
  createServerStore,
  createServerStoreRegistry,
  getScreenStorage,
  isConnectionClosedError,
  isConnectionStoppedError,
  isSocketOpenError,
  primaryModifierLabel,
  resolveServerMark,
  serverStorageKey,
  usesAppleCommandKey,
  usesWindowsSelectionCopy,
} from "../index.js";

describe("fleet-screen Commit 1 runtime contracts", () => {
  afterEach(() => {
    vi.useRealTimers();
    bindActiveServerForTest(null);
  });

  it("halts closed connections silently without contacting the server and recovers only on user reopen()", async () => {
    const conn = createFakeServerConnection({ id: "srv-a", status: "closed", autoOpenOnReopen: false });
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const store = createServerStore({ connection: conn, screenStorage: storage });

    const closedErr = await store.request("/api/v1/status").catch((err: unknown) => err);
    expect(closedErr).toBeInstanceOf(ConnectionClosedError);
    expect(isConnectionClosedError(closedErr)).toBe(true);
    const closedSockErr = await store.socket("chat", { objectiveId: "obj-1" }).catch((err: unknown) => err);
    expect(isSocketOpenError(closedSockErr)).toBe(true);
    if (isSocketOpenError(closedSockErr)) {
      expect(closedSockErr.kind).toBe("unavailable");
      expect(closedSockErr.code).toBe("closed");
    }
    // Decision (connection-lifetime.md): event streams survive stopped statuses in "connecting" and auto-resume on "open".
    const stream = store.events("/api/v1/objectives/events");
    expect(stream.state.get()).toBe("connecting");
    expect(conn.requests).toHaveLength(0);
    expect(conn.sockets).toHaveLength(0);
    expect(conn.openStreams.size).toBe(1);
    expect(conn.reopenCalls).toBe(0);

    const statusLog: string[] = [];
    const offStatus = store.subscribeStatus((next) => statusLog.push(next));

    store.reopenByUser();
    expect(conn.reopenCalls).toBe(1);
    expect(conn.status.get()).toBe("connecting");

    conn.status.set("open");
    expect(stream.state.get()).toBe("open");
    expect(statusLog).toEqual(["connecting", "open"]);
    const agentStream = store.events("/api/v1/agent/events");
    expect(agentStream.state.get()).toBe("open");
    // Contract v0.22: at most 2 open event streams per connection (surviving streams count); closing one frees its slot
    expect(() => store.events("/api/v1/extra/events")).toThrow(EventStreamLimitError);
    agentStream.close();
    const reopenedAgent = store.events("/api/v1/agent/events");
    expect(reopenedAgent.state.get()).toBe("open");
    const openedSock = await store.socket("chat", { objectiveId: "obj-1" });
    expect(openedSock.socket.readyState).toBe(1);
    const res = await store.request("/api/v1/status");
    expect(res.status).toBe(200);
    expect(conn.requests).toHaveLength(1);

    // open -> closed: requests fail & sockets close, while event streams survive ("connecting") and resume on open
    conn.status.set("closed");
    expect(openedSock.socket.readyState).toBe(3);
    expect(stream.state.get()).toBe("connecting");
    expect(reopenedAgent.state.get()).toBe("connecting");
    expect(conn.openStreams.size).toBe(2);
    await expect(store.request("/api/v1/objectives/records")).rejects.toBeInstanceOf(ConnectionClosedError);
    expect(conn.requests).toHaveLength(1);

    // Return to open: surviving streams reopen and receive events without caller re-subscribing
    const received: string[] = [];
    stream.on("objective:changed", (data) => received.push(data));
    conn.status.set("open");
    expect(stream.state.get()).toBe("open");
    conn.emitEvent("/api/v1/objectives/events", "objective:changed", '{"ok":true}');
    expect(received).toEqual(['{"ok":true}']);

    // dispose() DOES close surviving streams
    offStatus();
    store.dispose();
    expect(stream.state.get()).toBe("closed");
    expect(reopenedAgent.state.get()).toBe("closed");
    expect(conn.openStreams.size).toBe(0);
    storage.dispose();
  });

  it("preserves retained per-server state across unauthorized -> re-pair -> open, blocks stopped requests, and drops pending writes on forget", async () => {
    vi.useFakeTimers();
    const conn = createFakeServerConnection({ id: "srv-remote", kind: "remote", label: "Lab Mac", status: "open" });
    const bundle = createFakeScreenSlots({ connections: [conn], home: null });
    const storage = createScreenStorage({ backend: bundle.storage });
    const registry = createServerStoreRegistry({ connections: bundle.slots.connections, screenStorage: storage });

    const store = registry.get("srv-remote")!;
    const disposed = vi.fn();
    const draft = store.retain("draft", () => ({ text: "unsent message", scrollTop: 420 }), disposed);

    conn.status.set("unauthorized");
    expect(registry.get("srv-remote")).toBe(store);
    expect(store.getRetained("draft")).toBe(draft);
    expect(disposed).not.toHaveBeenCalled();
    const unauthErr = await store.request("/api/v1/status").catch((err: unknown) => err);
    expect(unauthErr).toBeInstanceOf(ConnectionUnavailableError);
    expect(isConnectionStoppedError(unauthErr)).toBe(true);
    expect(conn.requests).toHaveLength(0);

    // Re-pairing keeps the same connection id and brings status back through connecting -> open
    conn.status.set("connecting");
    conn.status.set("open");
    expect(registry.get("srv-remote")).toBe(store);
    expect(store.getRetained<{ text: string; scrollTop: number }>("draft")).toEqual({
      text: "unsent message",
      scrollTop: 420,
    });
    expect(disposed).not.toHaveBeenCalled();

    // Buffer a write for srv-remote, then forget it before the 250ms coalesce window flushes
    store.storage.set("fleet-console.rail.activePanelId", "objectives");
    const writesBeforeForget = bundle.storage.writes.length;

    // Forgetting removes the connection from connections.all, disposes its store, and drops pending c:<id>: writes
    bundle.connections.all.set([]);
    expect(registry.get("srv-remote")).toBeNull();
    expect(disposed).toHaveBeenCalledWith(draft);
    vi.advanceTimersByTime(500);
    expect(bundle.storage.writes.slice(writesBeforeForget).filter((w) => w.key.startsWith("c:srv-remote:"))).toHaveLength(0);

    registry.disposeAll();
    storage.dispose();
  });

  it("handles 403 monitoring_read_only centrally without altering connection status", async () => {
    const onMonitoringReadOnly = vi.fn();
    const conn = createFakeServerConnection({
      id: "srv-mon",
      kind: "remote",
      access: "monitoring",
      onRequest: (path) => {
        if (path === "/api/v1/objectives/records") {
          return new Response(JSON.stringify({ error: "monitoring_read_only" }), {
            status: 403,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ error: "other_forbidden" }), { status: 403 });
      },
    });
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const store = createServerStore({ connection: conn, screenStorage: storage, onMonitoringReadOnly });

    expect(store.isReadOnly()).toBe(true);
    await expect(store.request("/api/v1/objectives/records", { method: "POST" })).rejects.toBeInstanceOf(MonitoringReadOnlyError);
    expect(conn.status.get()).toBe("open");
    expect(onMonitoringReadOnly).toHaveBeenCalledTimes(1);
    expect(onMonitoringReadOnly).toHaveBeenCalledWith({ connectionId: "srv-mon", path: "/api/v1/objectives/records" });

    // Non-monitoring 403 passes through untouched
    const other = await store.request("/api/v1/other", { method: "POST" });
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({ error: "other_forbidden" });
    expect(onMonitoringReadOnly).toHaveBeenCalledTimes(1);

    store.dispose();
    storage.dispose();
  });

  it("converts a 401 response into a status-guided stopped error when the runtime transitions status away from open", async () => {
    const connClosed = createFakeServerConnection({
      id: "srv-401-closed",
      onRequest: () => {
        connClosed.status.set("closed");
        return new Response(JSON.stringify({ error: "unauthorized", reason: "reclaimed" }), { status: 401 });
      },
    });
    const connUnauth = createFakeServerConnection({
      id: "srv-401-unauth",
      onRequest: () => {
        connUnauth.status.set("unauthorized");
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      },
    });
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const storeClosed = createServerStore({ connection: connClosed, screenStorage: storage });
    const storeUnauth = createServerStore({ connection: connUnauth, screenStorage: storage });

    const errClosed = await storeClosed.request("/api/v1/status").catch((err: unknown) => err);
    expect(errClosed).toBeInstanceOf(ConnectionClosedError);
    expect(isConnectionStoppedError(errClosed)).toBe(true);

    const errUnauth = await storeUnauth.request("/api/v1/status").catch((err: unknown) => err);
    expect(errUnauth).toBeInstanceOf(ConnectionUnavailableError);
    expect(isConnectionStoppedError(errUnauth)).toBe(true);

    storeClosed.dispose();
    storeUnauth.dispose();
    storage.dispose();
  });

  it("pins in-flight requestServer calls to their originating server across switch and preserves Socket v0.24 buffering", async () => {
    let resolvePending!: (response: Response) => void;
    const connA = createFakeServerConnection({
      id: "srv-a",
      onRequest: () => new Promise<Response>((resolve) => { resolvePending = resolve; }),
    });
    const connB = createFakeServerConnection({ id: "srv-b" });
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const storeA = createServerStore({ connection: connA, screenStorage: storage });
    const storeB = createServerStore({ connection: connB, screenStorage: storage });

    await expect(requestServer("/api/v1/status")).rejects.toBeInstanceOf(NoActiveConnectionError);

    bindActiveServerForTest(storeA);
    const inFlight = requestServer("/api/v1/objectives/records");
    const streamA = storeA.events("/api/v1/objectives/events");
    expect(streamA.state.get()).toBe("open");

    // Switch active server before Server A responds: A's stream stays owned by A, B receives only B's requests
    bindActiveServerForTest(storeB);
    expect(streamA.state.get()).toBe("open");
    streamA.close();
    expect(streamA.state.get()).toBe("closed");
    expect(connA.openStreams.size).toBe(0);

    resolvePending(new Response(JSON.stringify({ from: "alpha" }), { status: 200 }));
    const resA = await inFlight;
    expect(await resA.json()).toEqual({ from: "alpha" });
    expect(connA.requests).toHaveLength(1);

    const resB = await requestServer("/api/v1/status");
    expect(resB.status).toBe(200);
    expect(connB.requests).toHaveLength(1);

    // Socket v0.24: grant pass-through, pre-attach binary/text frame + close buffering, and refusal errors
    const preBufferedSock = createFakeSocket();
    const binaryChunk = new Uint8Array([0x1b, 0x5b, 0x48]).buffer;
    const connC = createFakeServerConnection({
      id: "srv-c",
      onSocket: (_kind, fields) => {
        if (fields.objectiveId === "o1") throw createSocketOpenError("refused", "chat_not_active");
        preBufferedSock.receive(binaryChunk);
        preBufferedSock.receive(JSON.stringify({ type: "input", held: true }));
        preBufferedSock.triggerClose(1000, "eof");
        return { socket: preBufferedSock, grant: { role: "control", generation: 1001, cli: "claude", commodoreId: "c1", theaterId: "t1" } };
      },
    });
    const storeC = createServerStore({ connection: connC, screenStorage: storage });
    const opened = await storeC.socket("chat", { objectiveId: "obj-1" });
    expect(opened.grant).toEqual({ role: "control", generation: 1001, cli: "claude", commodoreId: "c1", theaterId: "t1" });
    const received: Array<string | ArrayBuffer> = [];
    let closedEvt: { readonly code: number; readonly reason: string } | null = null;
    opened.socket.onmessage = (e) => received.push(e.data);
    opened.socket.onclose = (e) => { closedEvt = e; };
    expect(received).toHaveLength(2);
    expect(received[0]).toBeInstanceOf(ArrayBuffer);
    expect(received[1]).toBe(JSON.stringify({ type: "input", held: true }));
    expect(closedEvt).toEqual({ code: 1000, reason: "eof" });

    const refused = await storeC.socket("chat", { objectiveId: "o1" }).catch((err: unknown) => err);
    expect(isSocketOpenError(refused) && refused.kind === "refused" && refused.code === "chat_not_active").toBe(true);

    storeA.dispose();
    storeB.dispose();
    storeC.dispose();
    storage.dispose();
  });

  it("coalesces writes per key (250ms), flushes on pointerup/hidden, copies legacy home keys once, and swallows cap errors", () => {
    vi.useFakeTimers();
    const winListeners = new Map<string, Set<EventListener>>();
    const docListeners = new Map<string, Set<EventListener>>();
    let visibilityState: DocumentVisibilityState = "visible";

    const fakeWindow = {
      addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        if (typeof fn !== "function") return;
        let set = winListeners.get(type);
        if (!set) { set = new Set(); winListeners.set(type, set); }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        if (typeof fn === "function") winListeners.get(type)?.delete(fn);
      },
    } as unknown as Pick<Window, "addEventListener" | "removeEventListener">;

    const fakeDoc = {
      get visibilityState() { return visibilityState; },
      addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        if (typeof fn !== "function") return;
        let set = docListeners.get(type);
        if (!set) { set = new Set(); docListeners.set(type, set); }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        if (typeof fn === "function") docListeners.get(type)?.delete(fn);
      },
    } as unknown as Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">;

    const backend = createFakeDeviceStorage(
      { "fleet-console.rail.activePanelId": "objectives" },
      { maxValueBytes: 32 },
    );
    const storage = createScreenStorage({
      backend,
      sessionBackend: createFakeDeviceStorage(),
      windowTarget: fakeWindow,
      documentTarget: fakeDoc,
    });

    // Rapid divider drag writes coalesce into 1 backend write per 250ms while memory reads stay fresh
    storage.device.set(BROWSER_COLUMN_WIDTH_KEY, "500");
    storage.device.set(BROWSER_COLUMN_WIDTH_KEY, "520");
    storage.device.set(BROWSER_COLUMN_WIDTH_KEY, "568");
    expect(storage.device.get(BROWSER_COLUMN_WIDTH_KEY)).toBe("568");
    expect(backend.writes).toHaveLength(0);

    vi.advanceTimersByTime(250);
    expect(backend.writes).toEqual([{ key: BROWSER_COLUMN_WIDTH_KEY, value: "568" }]);

    // pointerup flushes immediately before 250ms elapses
    storage.device.set(BROWSER_COLUMN_WIDTH_KEY, "600");
    for (const fn of winListeners.get("pointerup") ?? []) fn(new Event("pointerup"));
    expect(backend.writes).toHaveLength(2);
    expect(backend.writes[1]).toEqual({ key: BROWSER_COLUMN_WIDTH_KEY, value: "600" });

    // Home server lazily copies legacy unprefixed key once without removing the legacy key; remote does not
    const homeStore = storage.forServer("home-1", true);
    const remoteStore = storage.forServer("rem-1", false);
    expect(remoteStore.get("fleet-console.rail.activePanelId")).toBeNull();
    expect(homeStore.get("fleet-console.rail.activePanelId")).toBe("objectives");

    // visibilitychange -> hidden flushes the copied key
    visibilityState = "hidden";
    for (const fn of docListeners.get("visibilitychange") ?? []) fn(new Event("visibilitychange"));
    expect(backend.map.get(serverStorageKey("home-1", "fleet-console.rail.activePanelId"))).toBe("objectives");
    expect(backend.map.get("fleet-console.rail.activePanelId")).toBe("objectives");

    // Oversized write throws inside backend, is swallowed, and stays readable in memory
    const oversized = "x".repeat(64);
    expect(() => {
      storage.device.set("fleet-console.large", oversized);
      storage.flush();
    }).not.toThrow();
    expect(storage.device.get("fleet-console.large")).toBe(oversized);
    expect(backend.map.has("fleet-console.large")).toBe(false);

    storage.dispose();
  });

  it("syncs cross-tab localStorage updates via storage events without overwriting pending writes", () => {
    vi.useFakeTimers();
    const winListeners = new Map<string, Set<EventListener>>();
    const fakeLocalArea = {} as Storage;
    const fakeWindow = {
      addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        if (typeof fn !== "function") return;
        let set = winListeners.get(type);
        if (!set) { set = new Set(); winListeners.set(type, set); }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        if (typeof fn === "function") winListeners.get(type)?.delete(fn);
      },
    } as unknown as Pick<Window, "addEventListener" | "removeEventListener">;

    const storage = createScreenStorage({
      backend: null,
      sessionBackend: createFakeDeviceStorage(),
      windowTarget: fakeWindow,
      documentTarget: null,
      localStorageArea: fakeLocalArea,
    });

    const notified = vi.fn();
    const unsub = storage.device.subscribe(BROWSER_COLUMN_WIDTH_KEY, notified);
    expect(storage.device.get(BROWSER_COLUMN_WIDTH_KEY)).toBeNull();

    // Cross-tab change updates cached read and fires key subscriber
    for (const fn of winListeners.get("storage") ?? []) {
      fn({ key: BROWSER_COLUMN_WIDTH_KEY, newValue: "640", storageArea: fakeLocalArea } as unknown as Event);
    }
    expect(storage.device.get(BROWSER_COLUMN_WIDTH_KEY)).toBe("640");
    expect(notified).toHaveBeenCalledTimes(1);

    // Local pending write is NOT overwritten by a concurrent cross-tab event
    storage.device.set(BROWSER_COLUMN_WIDTH_KEY, "700");
    for (const fn of winListeners.get("storage") ?? []) {
      fn({ key: BROWSER_COLUMN_WIDTH_KEY, newValue: "500", storageArea: fakeLocalArea } as unknown as Event);
    }
    expect(storage.device.get(BROWSER_COLUMN_WIDTH_KEY)).toBe("700");

    // Different storageArea is ignored
    for (const fn of winListeners.get("storage") ?? []) {
      fn({ key: "other.key", newValue: "ignored", storageArea: {} as Storage } as unknown as Event);
    }
    expect(storage.device.get("other.key")).toBeNull();

    unsub();
    storage.dispose();
    expect(winListeners.get("storage")?.size ?? 0).toBe(0);
  });

  it("resolves layout policy without UA sniffing and falls back server mark deterministically", () => {
    const wide = createLayoutPolicyStore("wide", null);
    wide.__setViewportNarrowForTests(true);
    expect(wide.get().effective).toBe("desktop");

    const compact = createLayoutPolicyStore("compact", null);
    compact.__setViewportNarrowForTests(false);
    expect(compact.get().effective).toBe("mobile");

    const auto = createLayoutPolicyStore("auto", null);
    expect(auto.get().effective).toBe("desktop");
    auto.__setViewportNarrowForTests(true);
    expect(auto.get().effective).toBe("mobile");

    const withMark = createFakeServerConnection({ id: "s1", label: "Workstation", mark: { letters: "WS", tone: "teal" } });
    expect(resolveServerMark(withMark)).toEqual({ letters: "WS", tone: "teal" });

    const withoutMark = createFakeServerConnection({ id: "s2", label: "Studio Mac", mark: null });
    const derived = resolveServerMark(withoutMark);
    expect(derived.letters).toBe("SM");
    expect(resolveServerMark(withoutMark)).toEqual(derived);

    expect(usesAppleCommandKey({ platform: "MacIntel" })).toBe(true);
    expect(primaryModifierLabel({ platform: "MacIntel" })).toBe("⌘");
    expect(usesWindowsSelectionCopy({ platform: "Win32" })).toBe(true);
    expect(primaryModifierLabel({ platform: "Win32" })).toBe("Ctrl");
    expect(usesAppleCommandKey({ platform: "Linux x86_64" })).toBe(false);
    expect(usesWindowsSelectionCopy({ platform: "Linux x86_64" })).toBe(false);

    const bundle = createFakeScreenSlots();
    const releaseHold = bundle.slots.popups.hold();
    const releaseShow = bundle.slots.popups.show();
    expect(bundle.popups.getHoldCount()).toBe(1);
    expect(bundle.popups.getShowCount()).toBe(1);
    releaseShow();
    releaseShow();
    expect(bundle.popups.getHoldCount()).toBe(1);
    expect(bundle.popups.getShowCount()).toBe(0);
    releaseHold();
    expect(bundle.popups.getHoldCount()).toBe(0);

    bundle.slots.shell.setLocale("ko");
    expect(bundle.shell.locales).toEqual(["ko"]);

    wide.dispose();
    compact.dispose();
    auto.dispose();
  });

  it("allows user reopenByUser() from both closed and incompatible, and throws when transitional storage is accessed before binding", () => {
    const conn = createFakeServerConnection({ id: "srv-incompat", status: "incompatible", autoOpenOnReopen: false });
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const store = createServerStore({ connection: conn, screenStorage: storage });

    store.reopenByUser();
    expect(conn.reopenCalls).toBe(1);
    expect(conn.status.get()).toBe("connecting");

    // No-op in connecting, open, reconnecting, unauthorized
    store.reopenByUser();
    conn.status.set("open");
    store.reopenByUser();
    conn.status.set("reconnecting");
    store.reopenByUser();
    conn.status.set("unauthorized");
    store.reopenByUser();
    expect(conn.reopenCalls).toBe(1);

    // Works again from closed
    conn.status.set("closed");
    store.reopenByUser();
    expect(conn.reopenCalls).toBe(2);
    expect(conn.status.get()).toBe("connecting");

    // Screen storage throws before bindTestStorage / mountScreen
    expect(() => getScreenStorage()).toThrow(ScreenStorageNotBoundError);
    const bound = bindTestStorage({ initial: { "fleet-console.locale": "ko" } });
    expect(getScreenStorage().device.get("fleet-console.locale")).toBe("ko");
    bound.unbind();
    expect(() => getScreenStorage()).toThrow(ScreenStorageNotBoundError);

    store.dispose();
    storage.dispose();
  });

  it("migrateLegacyServerStorage copies unprefixed per-server keys once without overwriting existing scoped values or copying device keys", () => {
    const backing = new Map<string, string>([
      // Device keys (must NOT be copied to c:<id>:)
      ["fleet-console.locale", "ko"],
      ["fleet-console.theme-hint", "dark"],
      [BROWSER_COLUMN_WIDTH_KEY, "560"],
      // Unprefixed server keys (static + dynamic prefixes)
      ["fleet.mobile.commodore", "cmd-42"],
      ["fleet-console.rail.activePanelId", "objectives"],
      ["fleet-console.update.seen", "1.320.0"],
      ["fleet-console.canvas.theater-1", "{\"objectiveRecordOrder\":[\"a\",\"b\"]}"],
      // Retired conversation sidebar keys (must NOT be copied)
      ["fleet-console.conversation.lastPanel", "taskforce-overview"],
      ["fleet-console.conversation.taskforce.lastTab", "taskforce-overview"],
      // Pre-existing scoped value (must NOT be overwritten!)
      [serverStorageKey("rem-mobile", "fleet-console.rail.activePanelId"), "files"],
    ]);
    const fakeWebStorage: Storage = {
      get length() { return backing.size; },
      clear() { backing.clear(); },
      getItem(key: string) { return backing.get(key) ?? null; },
      key(index: number) { return [...backing.keys()][index] ?? null; },
      removeItem(key: string) { backing.delete(key); },
      setItem(key: string, value: string) { backing.set(key, value); },
    };

    expect(isLegacyServerStorageKey("fleet.mobile.commodore")).toBe(true);
    expect(isLegacyServerStorageKey("fleet-console.canvas.theater-1")).toBe(true);
    expect(isLegacyServerStorageKey("fleet-console.locale")).toBe(false);
    expect(isLegacyServerStorageKey("fleet-console.conversation.lastPanel")).toBe(false);
    expect(isLegacyServerStorageKey("fleet-console.conversation.taskforce.lastTab")).toBe(false);
    expect(isLegacyServerStorageKey("c:rem-mobile:fleet.mobile.commodore")).toBe(false);

    const first = migrateLegacyServerStorage("rem-mobile", { storage: fakeWebStorage });
    expect(first.skipped).toBe(false);
    expect(first.migratedKeys).toEqual(expect.arrayContaining([
      "fleet.mobile.commodore",
      "fleet-console.update.seen",
      "fleet-console.canvas.theater-1",
    ]));
    expect(first.migratedKeys).not.toContain("fleet-console.conversation.lastPanel");
    expect(first.migratedKeys).not.toContain("fleet-console.conversation.taskforce.lastTab");
    // Existing scoped value was NOT overwritten, and legacy unprefixed keys were NOT deleted
    expect(backing.get(serverStorageKey("rem-mobile", "fleet-console.rail.activePanelId"))).toBe("files");
    expect(backing.get(serverStorageKey("rem-mobile", "fleet.mobile.commodore"))).toBe("cmd-42");
    expect(backing.get(serverStorageKey("rem-mobile", "fleet-console.canvas.theater-1"))).toBe("{\"objectiveRecordOrder\":[\"a\",\"b\"]}");
    expect(backing.has(serverStorageKey("rem-mobile", "fleet-console.conversation.lastPanel"))).toBe(false);
    expect(backing.has(serverStorageKey("rem-mobile", "fleet-console.conversation.taskforce.lastTab"))).toBe(false);
    expect(backing.get("fleet.mobile.commodore")).toBe("cmd-42");
    // Device keys were NOT copied into server scope
    expect(backing.has(serverStorageKey("rem-mobile", "fleet-console.locale"))).toBe(false);
    expect(backing.has(serverStorageKey("rem-mobile", BROWSER_COLUMN_WIDTH_KEY))).toBe(false);
    // One-time marker written
    expect(backing.get(serverStorageKey("rem-mobile", LEGACY_SERVER_STORAGE_MIGRATED_KEY))).toBe("1");

    // Second call is a one-time no-op even if the user later deletes a migrated key
    backing.delete(serverStorageKey("rem-mobile", "fleet.mobile.commodore"));
    const second = migrateLegacyServerStorage("rem-mobile", { storage: fakeWebStorage });
    expect(second).toEqual({ skipped: true, migratedKeys: [] });
    expect(backing.has(serverStorageKey("rem-mobile", "fleet.mobile.commodore"))).toBe(false);
  });

  it("evicts locally and remotely closed sockets immediately from ServerStore tracking without waiting for next open", async () => {
    const closeCalls: string[] = [];
    const makeTrackedSocket = (tag: string, stayClosingOnLocalClose = false) => {
      const sock = createFakeSocket();
      let readyState: 0 | 1 | 2 | 3 = 1;
      let onclose: typeof sock.onclose = null;
      return {
        sock: {
          send: sock.send.bind(sock),
          close: () => {
            closeCalls.push(tag);
            readyState = stayClosingOnLocalClose ? 2 : 3;
          },
          get onmessage() { return sock.onmessage; },
          set onmessage(fn) { sock.onmessage = fn; },
          get onclose() { return onclose; },
          set onclose(fn) { onclose = fn; },
          get onerror() { return sock.onerror; },
          set onerror(fn) { sock.onerror = fn; },
          get readyState() { return readyState; },
        },
        triggerRemoteClose() {
          readyState = 3;
          onclose?.({ code: 1000, reason: "remote" });
        },
      };
    };

    const s1 = makeTrackedSocket("local-quiet", true);
    const s2 = makeTrackedSocket("remote-closed", false);
    const s3 = makeTrackedSocket("still-open", false);
    const queue = [s1.sock, s2.sock, s3.sock];
    const conn = createFakeServerConnection({
      id: "srv-evict",
      onSocket: () => ({ socket: queue.shift()! as never, grant: {} }),
    });
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const store = createServerStore({ connection: conn, screenStorage: storage });

    const opened1 = await store.socket("remote-stream", {});
    const opened2 = await store.socket("chat", { objectiveId: "o2" });
    await store.socket("chat", { objectiveId: "o3" });

    // Local quiet close (readyState stays 2 as on Desktop bridge quiet close) evicts s1 immediately.
    opened1.socket.close();
    expect(closeCalls).toEqual(["local-quiet"]);

    // Remote close fires user onclose and evicts s2 immediately.
    let remoteClosed = false;
    opened2.socket.onclose = () => { remoteClosed = true; };
    s2.triggerRemoteClose();
    expect(remoteClosed).toBe(true);

    // Disposing the store must only close s3 (s1 and s2 were already evicted).
    closeCalls.length = 0;
    store.dispose();
    expect(closeCalls).toEqual(["still-open"]);
    storage.dispose();
  });
});
