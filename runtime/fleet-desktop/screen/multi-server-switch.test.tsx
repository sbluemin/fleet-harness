// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mountScreen } from "@fleet-console/screen";
import { createMemoryDesktopBridge, type BridgeConnectionRecord } from "./bridge-client.js";
import { RELAY_REQUEST_ID_HEADER } from "./slots/connections.js";
import { createDesktopScreenSlots } from "./slots/index.js";

function flush(ms = 25): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate: () => boolean, timeoutMs = 4_000, label = "condition"): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await act(async () => {
      await flush(15);
    });
  }
  throw new Error(`Timed out waiting for ${label}`);
}

interface MockSseHandle {
  readonly connectionId: string;
  readonly path: string;
  readonly relayId: string;
  readonly push: (chunk: string) => void;
  readonly close: () => void;
  readonly isClosed: () => boolean;
}

interface ServerMockBehavior {
  contractStatus: number;
  contractBody: Record<string, unknown>;
}

function createMultiServerFetchHarness(initialServers: Record<string, Partial<ServerMockBehavior>>) {
  const behaviors = new Map<string, ServerMockBehavior>();
  for (const [id, partial] of Object.entries(initialServers)) {
    behaviors.set(id, {
      contractStatus: partial.contractStatus ?? 200,
      contractBody: partial.contractBody ?? {
        contract: { major: 1, minor: 0 },
        server: { id: `srv-${id}`, version: "1.325.0-test" },
        capabilities: [],
      },
    });
  }

  const encoder = new TextEncoder();
  const requestsByServer = new Map<string, Array<{ readonly path: string; readonly method: string; readonly relayId: string }>>();
  const sseStreams: MockSseHandle[] = [];
  const unscopedGlobalFetches: string[] = [];

  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === "string"
      ? input
      : input instanceof URL
        ? input.pathname + input.search
        : input.url;
    const urlPath = rawUrl.startsWith("http://") || rawUrl.startsWith("https://") || rawUrl.startsWith("fleet-desktop://")
      ? new URL(rawUrl).pathname
      : rawUrl.split("?")[0] ?? rawUrl;

    const match = /^\/s\/([^/]+)(\/api\/v1\/.*)$/u.exec(urlPath);
    if (!match) {
      unscopedGlobalFetches.push(urlPath);
      return Promise.resolve(new Response(JSON.stringify({ error: "not_found" }), { status: 404 }));
    }

    const connectionId = match[1]!;
    const apiPath = match[2]!;
    const method = (init?.method ?? "GET").toUpperCase();
    const relayId = new Headers(init?.headers).get(RELAY_REQUEST_ID_HEADER) ?? "";

    const list = requestsByServer.get(connectionId) ?? [];
    list.push({ path: apiPath, method, relayId });
    requestsByServer.set(connectionId, list);

    const server = behaviors.get(connectionId) ?? {
      contractStatus: 200,
      contractBody: {
        contract: { major: 1, minor: 0 },
        server: { id: `srv-${connectionId}`, version: "1.325.0-test" },
        capabilities: [],
      },
    };

    if (apiPath === "/api/v1/contract") {
      return Promise.resolve(
        new Response(JSON.stringify(server.contractBody), {
          status: server.contractStatus,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }

    if (apiPath === "/api/v1/settings/global") {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            theme: "dark",
            language: "en",
            uiFontFamily: "system",
            codeFontFamily: "system",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (apiPath.endsWith("/events") || new Headers(init?.headers).get("accept") === "text/event-stream") {
      let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
      let closed = false;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controllerRef = controller;
          controller.enqueue(encoder.encode("event: heartbeat\ndata: {}\n\n"));
        },
        cancel() {
          closed = true;
          controllerRef = null;
        },
      });
      init?.signal?.addEventListener(
        "abort",
        () => {
          if (closed) return;
          closed = true;
          try {
            controllerRef?.close();
          } catch {
            // already closed
          }
          controllerRef = null;
        },
        { once: true },
      );
      const handle: MockSseHandle = {
        connectionId,
        path: apiPath,
        relayId,
        push(chunk: string) {
          if (closed || !controllerRef) return;
          controllerRef.enqueue(encoder.encode(chunk));
        },
        close() {
          if (closed) return;
          closed = true;
          try {
            controllerRef?.close();
          } catch {
            // ignore
          }
          controllerRef = null;
        },
        isClosed: () => closed,
      };
      sseStreams.push(handle);
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      );
    }

    // Boot snapshot / feature read endpoints return empty well-formed JSON payloads.
    return Promise.resolve(
      new Response(
        JSON.stringify({
          ok: true,
          objectiveRecords: [],
          items: [],
          records: [],
          groups: [],
          commodores: [],
          theaters: [],
          marketplaces: [],
          plugins: [],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );
  });

  return {
    fetchMock,
    behaviors,
    requestsByServer,
    sseStreams,
    unscopedGlobalFetches,
    setServerBehavior(id: string, next: Partial<ServerMockBehavior>) {
      const prev = behaviors.get(id) ?? {
        contractStatus: 200,
        contractBody: {
          contract: { major: 1, minor: 0 },
          server: { id: `srv-${id}`, version: "1.325.0-test" },
          capabilities: [],
        },
      };
      behaviors.set(id, { ...prev, ...next });
    },
  };
}

function findServerNotice(root: HTMLElement, label: string): HTMLElement | null {
  for (const notice of root.querySelectorAll<HTMLElement>(".unified-machine-notice")) {
    if (notice.querySelector("b")?.textContent?.trim() === label) {
      return notice;
    }
  }
  return null;
}

function findActiveSidebar(root: HTMLElement, label: string): HTMLElement | null {
  const aside = root.querySelector<HTMLElement>("aside.objective-records-side-bar[data-active-server-label]");
  if (aside?.dataset.activeServerLabel === label) return aside;
  return null;
}

function findStoppedSwitchBtn(root: HTMLElement, label: string): HTMLButtonElement | null {
  for (const btn of root.querySelectorAll<HTMLButtonElement>(".screen-status-switch-btn")) {
    if (btn.querySelector(".screen-status-switch-label")?.textContent?.trim() === label) {
      return btn;
    }
  }
  return null;
}

function getServerStatus(root: HTMLElement, label: string): string | null {
  const notice = findServerNotice(root, label);
  if (notice) {
    return notice.dataset.connectionStatus ?? null;
  }
  const activeSidebar = findActiveSidebar(root, label);
  if (activeSidebar) {
    return activeSidebar.dataset.activeServerStatus ?? null;
  }
  return findStoppedSwitchBtn(root, label)?.dataset.status ?? null;
}

function isServerActive(root: HTMLElement, label: string): boolean {
  return findActiveSidebar(root, label) !== null;
}

function clickServerSwitch(root: HTMLElement, label: string): void {
  const notice = findServerNotice(root, label);
  const btn = notice?.querySelector<HTMLButtonElement>("[data-server-switch]")
    ?? findStoppedSwitchBtn(root, label);
  expect(btn, `Server switch button for "${label}" should be present`).not.toBeNull();
  btn!.click();
}

describe("Desktop real mountScreen multi-server concurrent connections and zero-reload switching", () => {
  const originalFetch = globalThis.fetch;
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalMatchMedia = window.matchMedia;
  const originalScrollIntoView = Element.prototype.scrollIntoView;
  const originalGetAnimations = document.getAnimations;
  const originalActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  let rootEl: HTMLDivElement;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    rootEl = document.createElement("div");
    rootEl.id = "app";
    document.body.innerHTML = "";
    document.body.appendChild(rootEl);

    if (typeof globalThis.ResizeObserver === "undefined") {
      globalThis.ResizeObserver = class MockResizeObserver {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      };
    }
    if (typeof window.matchMedia !== "function") {
      window.matchMedia = (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      });
    }
    if (typeof document.getAnimations !== "function") {
      document.getAnimations = () => [];
    }
    Element.prototype.scrollIntoView = () => {};
  });

  afterEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originalActEnv;
    globalThis.fetch = originalFetch;
    globalThis.ResizeObserver = originalResizeObserver;
    window.matchMedia = originalMatchMedia;
    Element.prototype.scrollIntoView = originalScrollIntoView;
    document.getAnimations = originalGetAnimations;
    delete (window as { __vfyDocMarker?: string }).__vfyDocMarker;
    document.body.innerHTML = "";
  });

  it("offers Start for a registered stopped WSL server, not restart or a first commodore", async () => {
    const id = "wsl-ubuntu";
    const fake = createMemoryDesktopBridge({ bootstrap: {
      locale: "en", platform: "win32",
      connections: { homeId: "home", preferredId: "home", all: [
        { id: "home", kind: "home", label: "Home", closed: false },
        { id, kind: "remote", requiresJoin: false, label: "Ubuntu", closed: false },
      ] },
    } });
    const harness = createMultiServerFetchHarness({ [id]: { contractStatus: 503 } });
    globalThis.fetch = harness.fetchMock as unknown as typeof globalThis.fetch;
    const desktop = createDesktopScreenSlots(fake.bridge);
    let screen!: ReturnType<typeof mountScreen>;
    try {
      await act(async () => { screen = mountScreen(rootEl, desktop.slots); });
      await waitUntil(() => !!findServerNotice(rootEl, "Ubuntu"));
      await act(async () => {
        await fake.bridge.shell.managedWslAdd({ distro: "Ubuntu" });
        clickServerSwitch(rootEl, "Ubuntu");
        await flush();
      });
      expect(isServerActive(rootEl, "Ubuntu")).toBe(true);
      expect(rootEl.querySelector("[data-server-section]")).toBeNull();
      const notice = () => findServerNotice(rootEl, "Ubuntu")!;
      const items = () => [...notice().querySelectorAll<HTMLButtonElement>(".unified-machine-notice-actions button")];
      const actions = () => items().map(button => button.textContent?.trim());
      expect.soft(notice().dataset.lifecycle).toBe("stopped");
      expect.soft(notice().querySelector("p")?.textContent?.toLowerCase()).toContain("stopped");
      expect.soft(rootEl.querySelector(".side-bar-starter-primary")).toBeNull();
      expect.soft(actions()).not.toContain("Restart");
      expect.soft(actions()).not.toContain("Stop");
      expect(actions()).toContain("Start");
      await act(async () => { items().find(button => button.textContent === "Start")!.click(); });
      expect(fake.calls).toContainEqual(expect.objectContaining({ action: "shell.managedRun", args: { target: id, action: "start" } }));
      // Running management state, same unavailable transport: no longer stopped.
      expect(notice().dataset.lifecycle).not.toBe("stopped");
      expect(notice().querySelector("p")?.textContent?.toLowerCase()).not.toContain("stopped");
      expect(actions()).toEqual(expect.arrayContaining(["Restart", "Stop"]));
      expect(actions()).not.toContain("Start");
    } finally {
      await act(async () => { screen?.unmount(); });
      desktop.dispose();
    }
  });

  it("attaches 3 concurrent servers, switches without reloading the document, isolates incompatible server, and recovers via Check again", async () => {
    const records: BridgeConnectionRecord[] = [
      { id: "home", kind: "home", label: "This Mac", closed: false, requiresJoin: false },
      { id: "remote-a", kind: "remote", label: "Studio Remote", closed: false, requiresJoin: true },
      { id: "remote-b", kind: "remote", label: "Legacy Remote", closed: false, requiresJoin: true },
    ];
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        connections: { all: records, homeId: "home", preferredId: "home" },
      },
    });
    const harness = createMultiServerFetchHarness({
      home: { contractStatus: 200 },
      "remote-a": { contractStatus: 200 },
      "remote-b": { contractStatus: 404, contractBody: { error: "not_found" } },
    });
    globalThis.fetch = harness.fetchMock as unknown as typeof globalThis.fetch;

    const slotsHandle = createDesktopScreenSlots(fake.bridge);
    let screenHandle!: ReturnType<typeof mountScreen>;
    await act(async () => {
      screenHandle = mountScreen(rootEl, slotsHandle.slots);
    });

    try {
      // Wait for all 3 concurrent connections to settle into their respective statuses.
      await waitUntil(() => (
        getServerStatus(rootEl, "This Mac") === "open"
        && getServerStatus(rootEl, "Studio Remote") === "open"
        && getServerStatus(rootEl, "Legacy Remote") === "incompatible"
      ), 4_000, "all 3 servers settled");

      // Attach a live background event stream on `home` (distinct from fleet-screen's own feature streams)
      // to verify the Desktop connection slot keeps the left server's stream alive across switches.
      const homeConn = slotsHandle.slots.connections.all.get().find((c) => c.id === "home")!;
      const bgEvents: string[] = [];
      const bgStream = homeConn.events("/api/v1/bg-keepalive/events");
      const unsubBg = bgStream.on("ping", (data) => bgEvents.push(data));
      await waitUntil(() => bgStream.state.get() === "open", 2_000, "home background SSE open");
      const homeBgSse = harness.sseStreams.find((s) => s.connectionId === "home" && s.path === "/api/v1/bg-keepalive/events")!;
      expect(homeBgSse).toBeDefined();

      // Plant document-reload marker and perform 5 alternating switches (home <-> remote-a).
      const marker = "doc-marker-no-reload-criterion5";
      (window as { __vfyDocMarker?: string }).__vfyDocMarker = marker;
      const hrefBefore = window.location.href;
      const rootBefore = document.getElementById("app");

      const switchSequence = ["Studio Remote", "This Mac", "Studio Remote", "This Mac", "Studio Remote"];
      for (const targetLabel of switchSequence) {
        await act(async () => {
          clickServerSwitch(rootEl, targetLabel);
          await flush(20);
        });
        expect(isServerActive(rootEl, targetLabel)).toBe(true);
        expect(getServerStatus(rootEl, "This Mac")).toBe("open");
        expect(getServerStatus(rootEl, "Studio Remote")).toBe("open");
        expect(getServerStatus(rootEl, "Legacy Remote")).toBe("incompatible");
      }

      // Zero document reload across all 5 switches.
      expect((window as { __vfyDocMarker?: string }).__vfyDocMarker).toBe(marker);
      expect(window.location.href).toBe(hrefBefore);
      expect(document.getElementById("app")).toBe(rootBefore);

      // While viewing `remote-a`, `home`'s pre-switch stream stays alive and delivers live events without reconnects.
      expect(homeBgSse.isClosed()).toBe(false);
      await act(async () => {
        homeBgSse.push("event: ping\ndata: alive-while-away\n\n");
        await flush(20);
      });
      expect(bgEvents).toEqual(["alive-while-away"]);
      expect(
        harness.sseStreams.filter((s) => s.connectionId === "home" && s.path === "/api/v1/bg-keepalive/events"),
      ).toHaveLength(1);

      // Select incompatible `remote-b`: shows incompatible card ONLY on `remote-b`, peers stay open.
      await act(async () => {
        clickServerSwitch(rootEl, "Legacy Remote");
        await flush(20);
      });
      expect(rootEl.querySelector('[data-screen-state="incompatible"]')).not.toBeNull();
      expect(getServerStatus(rootEl, "This Mac")).toBe("open");
      expect(getServerStatus(rootEl, "Studio Remote")).toBe("open");

      // Upgrade `remote-b` server to contract 1.0 and click "Check again" (reopen without app restart).
      harness.setServerBehavior("remote-b", {
        contractStatus: 200,
        contractBody: {
          contract: { major: 1, minor: 0 },
          server: { id: "srv-remote-b", version: "1.326.0" },
          capabilities: [],
        },
      });
      const checkAgainBtn = rootEl.querySelector<HTMLButtonElement>('[data-action="check-again"]')!;
      expect(checkAgainBtn).not.toBeNull();
      await act(async () => {
        checkAgainBtn.click();
      });
      await waitUntil(
        () => getServerStatus(rootEl, "Legacy Remote") === "open" && isServerActive(rootEl, "Legacy Remote"),
        3_000,
        "remote-b recovered to open",
      );
      expect(rootEl.querySelector('[data-screen-state="incompatible"]')).toBeNull();

      // Zero origins, hosts, ports, fingerprints, or session cookies in rendered DOM.
      const domText = rootEl.innerHTML;
      expect(domText).not.toMatch(/127\.0\.0\.1|localhost:\d+|fleet_console_session_|fleet_console_pairing_|Bearer\s+/u);

      unsubBg();
      bgStream.close();
    } finally {
      await act(async () => {
        screenHandle.unmount();
      });
      slotsHandle.dispose();
    }
  });

  it("isolates closed, unauthorized, and server-too-new states per server and recovers closed/unauthorized without disturbing home", async () => {
    const records: BridgeConnectionRecord[] = [
      { id: "home", kind: "home", label: "Home Mac", closed: false, requiresJoin: false },
      { id: "remote-closed", kind: "remote", label: "Closed Server", closed: true, requiresJoin: true },
      { id: "remote-unauth", kind: "remote", label: "Revoked Server", closed: false, requiresJoin: true },
      { id: "remote-future", kind: "remote", label: "Future Server", closed: false, requiresJoin: true },
    ];
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        connections: { all: records, homeId: "home", preferredId: "home" },
      },
    });
    let unauthPaired = false;
    const origJoin = fake.bridge.connections.join!.bind(fake.bridge.connections);
    (fake.bridge.connections as { join: typeof origJoin }).join = async (input) => {
      if (input.id === "remote-unauth" && !unauthPaired) {
        return { kind: "pairing-needed" };
      }
      return origJoin(input);
    };

    const harness = createMultiServerFetchHarness({
      home: { contractStatus: 200 },
      "remote-closed": { contractStatus: 200 },
      "remote-unauth": { contractStatus: 200 },
      "remote-future": {
        contractStatus: 200,
        contractBody: {
          contract: { major: 2, minor: 0 },
          server: { id: "srv-future", version: "2.0.0" },
          capabilities: [],
        },
      },
    });
    globalThis.fetch = harness.fetchMock as unknown as typeof globalThis.fetch;

    const slotsHandle = createDesktopScreenSlots(fake.bridge);
    let screenHandle!: ReturnType<typeof mountScreen>;
    await act(async () => {
      screenHandle = mountScreen(rootEl, slotsHandle.slots);
    });

    try {
      await waitUntil(() => (
        getServerStatus(rootEl, "Home Mac") === "open"
        && getServerStatus(rootEl, "Closed Server") === "closed"
        && getServerStatus(rootEl, "Revoked Server") === "unauthorized"
        && getServerStatus(rootEl, "Future Server") === "incompatible"
      ), 4_000, "all 4 server states settled");

      // Zero requests ever went to `remote-closed` while closed.
      expect(harness.requestsByServer.get("remote-closed") ?? []).toHaveLength(0);

      // Selecting `remote-future` shows incompatible screen with update-app & check-again actions; home remains open.
      await act(async () => {
        clickServerSwitch(rootEl, "Future Server");
        await flush(20);
      });
      expect(rootEl.querySelector('[data-screen-state="incompatible"]')).not.toBeNull();
      expect(getServerStatus(rootEl, "Home Mac")).toBe("open");

      // Return to `Home Mac` via the stopped-screen switcher, then click Reconnect directly inside `Closed Server`'s sidebar section.
      await act(async () => {
        clickServerSwitch(rootEl, "Home Mac");
        await flush(20);
      });
      expect(isServerActive(rootEl, "Home Mac")).toBe(true);

      const reconnectBtn = findServerNotice(rootEl, "Closed Server")!
        .querySelector<HTMLButtonElement>('[data-server-action="reconnect"]')!;
      expect(reconnectBtn).not.toBeNull();
      await act(async () => {
        reconnectBtn.click();
      });
      await waitUntil(() => getServerStatus(rootEl, "Closed Server") === "open", 3_000, "remote-closed reopened");
      expect(fake.calls.some((c) => c.action === "connections.join" && (c.args as { id: string; cause: string }).id === "remote-closed" && (c.args as { cause: string }).cause === "reopen")).toBe(true);
      expect(getServerStatus(rootEl, "Home Mac")).toBe("open");

      // Unauthorized server exposes its re-pair action in the sidebar; re-pairing via manage.add (same id)
      // preserves ServerConnection identity and recovers to open without disturbing home.
      expect(
        findServerNotice(rootEl, "Revoked Server")!.querySelector<HTMLButtonElement>('[data-server-action="repair"]'),
      ).not.toBeNull();
      const unauthConnBefore = slotsHandle.slots.connections.all.get().find((c) => c.id === "remote-unauth")!;
      unauthPaired = true;
      fake.setNextAddResult({ ok: true, id: "remote-unauth", repaired: true });
      let repairResult: unknown;
      await act(async () => {
        repairResult = await slotsHandle.slots.connections.manage!.add("fleet://join?token=fresh-pair");
      });
      expect(repairResult).toEqual({ ok: true, id: "remote-unauth" });
      await waitUntil(() => getServerStatus(rootEl, "Revoked Server") === "open", 3_000, "remote-unauth re-paired");
      expect(slotsHandle.slots.connections.all.get().find((c) => c.id === "remote-unauth")).toBe(unauthConnBefore);
      expect(getServerStatus(rootEl, "Home Mac")).toBe("open");
    } finally {
      await act(async () => {
        screenHandle.unmount();
      });
      slotsHandle.dispose();
    }
  });

  it("handles live add, rename, forget (with cancelRelay + storage cleanup), and wake recovery on incompatible server", async () => {
    const records: BridgeConnectionRecord[] = [
      { id: "home", kind: "home", label: "Home Mac", closed: false, requiresJoin: false },
      { id: "remote-old", kind: "remote", label: "Old Server", closed: false, requiresJoin: true },
    ];
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        connections: { all: records, homeId: "home", preferredId: "home" },
        storage: { entries: { "c:remote-old:pane": "420", "fleet-console.theme-hint": "dark" }, maxBytes: 5 * 1024 * 1024 },
      },
    });
    const harness = createMultiServerFetchHarness({
      home: { contractStatus: 200 },
      "remote-old": { contractStatus: 404, contractBody: { error: "not_found" } },
    });
    globalThis.fetch = harness.fetchMock as unknown as typeof globalThis.fetch;

    const slotsHandle = createDesktopScreenSlots(fake.bridge);
    let screenHandle!: ReturnType<typeof mountScreen>;
    await act(async () => {
      screenHandle = mountScreen(rootEl, slotsHandle.slots);
    });

    try {
      await waitUntil(
        () =>
          getServerStatus(rootEl, "Home Mac") === "open"
          && getServerStatus(rootEl, "Old Server") === "incompatible",
        4_000,
        "initial 2 servers settled",
      );

      // 1. Main `connections.wake({ reason: "online", id: "remote-old" })` re-probes and transitions to open (Contract §5).
      harness.setServerBehavior("remote-old", {
        contractStatus: 200,
        contractBody: {
          contract: { major: 1, minor: 0 },
          server: { id: "srv-remote-old", version: "1.326.0" },
          capabilities: [],
        },
      });
      await act(async () => {
        fake.emitConnectionsWake({ reason: "online", id: "remote-old" });
      });
      await waitUntil(() => getServerStatus(rootEl, "Old Server") === "open", 3_000, "remote-old woke to open");

      // 2. Rename updates sidebar server section reactively while keeping the same ServerConnection object identity.
      const oldConn = slotsHandle.slots.connections.all.get().find((c) => c.id === "remote-old")!;
      await act(async () => {
        await slotsHandle.slots.connections.manage!.rename("remote-old", "Upgraded Studio");
        await flush(20);
      });
      expect(getServerStatus(rootEl, "Upgraded Studio")).toBe("open");
      expect(slotsHandle.slots.connections.all.get().find((c) => c.id === "remote-old")).toBe(oldConn);

      // 3. Open an SSE stream on `remote-old`, then forget `remote-old` -> cancels relay, drops section, removes `c:remote-old:*`, keeps `home` open.
      const oldStream = oldConn.events("/api/v1/agent/events");
      await waitUntil(() => oldStream.state.get() === "open", 2_000, "remote-old SSE open");
      const oldSseHandle = harness.sseStreams.find((s) => s.connectionId === "remote-old" && s.path === "/api/v1/agent/events")!;
      const homeConnBefore = slotsHandle.slots.connections.all.get().find((c) => c.id === "home")!;

      await act(async () => {
        await slotsHandle.slots.connections.manage!.forget("remote-old");
        await flush(20);
      });
      expect(findServerNotice(rootEl, "Upgraded Studio")).toBeNull();
      expect(fake.canceledRelayIds).toContain(oldSseHandle.relayId);
      expect(slotsHandle.slots.shell.storage!.get("c:remote-old:pane")).toBeNull();
      expect(slotsHandle.slots.shell.storage!.get("fleet-console.theme-hint")).toBe("dark");
      expect(slotsHandle.slots.connections.all.get().find((c) => c.id === "home")).toBe(homeConnBefore);
      expect(homeConnBefore.status.get()).toBe("open");
      // Unified Desktop sidebar never renders server headers and drops the forgotten server's notice.
      expect(rootEl.querySelector("[data-server-section]")).toBeNull();
      expect(rootEl.querySelector('.unified-machine-notice[data-server-id="remote-old"]')).toBeNull();
    } finally {
      await act(async () => {
        screenHandle.unmount();
      });
      slotsHandle.dispose();
    }
  });

  // Restored after screen-web hand-overs 13-14 (per-server `core:sse` retention and
  // active-server resubscription; since hand-over 16 the server-bucket accessor replaces the
  // removed transitional runtime):
  // - `/api/v1/objectives/events` is owned per-server via `ServerStore.retain("core:sse")` and
  //   stays open on departed servers across switches (1-stream-per-connection budget).
  // - `/api/v1/agent/events` follows the active server via `subscribeActiveServer`
  //   (`runtime/fleet-screen/core/client/src/runtime/server-bucket.ts`), opens on the target
  //   server on A -> B, and is open again on A after B -> A.
  it("keeps fleet-screen's per-server /api/v1/objectives/events open across switches and reopens /api/v1/agent/events across A -> B -> A", async () => {
    const records: BridgeConnectionRecord[] = [
      { id: "home", kind: "home", label: "This Mac", closed: false, requiresJoin: false },
      { id: "remote-a", kind: "remote", label: "Studio Remote", closed: false, requiresJoin: true },
    ];
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        connections: { all: records, homeId: "home", preferredId: "home" },
      },
    });
    const harness = createMultiServerFetchHarness({
      home: { contractStatus: 200 },
      "remote-a": { contractStatus: 200 },
    });
    globalThis.fetch = harness.fetchMock as unknown as typeof globalThis.fetch;

    const slotsHandle = createDesktopScreenSlots(fake.bridge);
    let screenHandle!: ReturnType<typeof mountScreen>;
    await act(async () => {
      screenHandle = mountScreen(rootEl, slotsHandle.slots);
    });
    try {
      await waitUntil(
        () =>
          getServerStatus(rootEl, "This Mac") === "open"
          && getServerStatus(rootEl, "Studio Remote") === "open"
          && harness.sseStreams.some((s) => s.connectionId === "home" && s.path === "/api/v1/objectives/events" && !s.isClosed())
          && harness.sseStreams.some((s) => s.connectionId === "home" && s.path === "/api/v1/agent/events" && !s.isClosed()),
        4_000,
        "home objectives & agent SSE opened by fleet-screen",
      );
      const homeObjectivesSse = harness.sseStreams.find(
        (s) => s.connectionId === "home" && s.path === "/api/v1/objectives/events",
      )!;

      // Switch A -> B (`home` -> `remote-a`): `home` keeps its per-server `/api/v1/objectives/events` open while `remote-a` opens both streams.
      await act(async () => {
        clickServerSwitch(rootEl, "Studio Remote");
        await flush(30);
      });
      await waitUntil(
        () =>
          isServerActive(rootEl, "Studio Remote")
          && harness.sseStreams.some((s) => s.connectionId === "remote-a" && s.path === "/api/v1/objectives/events" && !s.isClosed())
          && harness.sseStreams.some((s) => s.connectionId === "remote-a" && s.path === "/api/v1/agent/events" && !s.isClosed()),
        4_000,
        "remote-a objectives & agent SSE opened after A -> B switch",
      );
      const remoteObjectivesSse = harness.sseStreams.find(
        (s) => s.connectionId === "remote-a" && s.path === "/api/v1/objectives/events",
      )!;
      expect(homeObjectivesSse.isClosed()).toBe(false);
      expect(
        harness.sseStreams.filter((s) => s.connectionId === "home" && s.path === "/api/v1/objectives/events"),
      ).toHaveLength(1);

      // Switch B -> A (`remote-a` -> `home`): both servers retain their `/api/v1/objectives/events` stream without reconnect,
      // and `home` reopens `/api/v1/agent/events`.
      await act(async () => {
        clickServerSwitch(rootEl, "This Mac");
        await flush(30);
      });
      await waitUntil(
        () =>
          isServerActive(rootEl, "This Mac")
          && harness.sseStreams.some((s) => s.connectionId === "home" && s.path === "/api/v1/agent/events" && !s.isClosed()),
        4_000,
        "home agent SSE reopened after B -> A switch",
      );
      expect(homeObjectivesSse.isClosed()).toBe(false);
      expect(remoteObjectivesSse.isClosed()).toBe(false);
      expect(
        harness.sseStreams.filter((s) => s.connectionId === "home" && s.path === "/api/v1/objectives/events"),
      ).toHaveLength(1);
      expect(
        harness.sseStreams.filter((s) => s.connectionId === "remote-a" && s.path === "/api/v1/objectives/events"),
      ).toHaveLength(1);
    } finally {
      await act(async () => {
        screenHandle.unmount();
      });
      slotsHandle.dispose();
    }
  });
});
