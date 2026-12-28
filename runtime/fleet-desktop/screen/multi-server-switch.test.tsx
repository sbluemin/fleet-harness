// @vitest-environment jsdom
import { API_CONTRACT_MAJOR, API_CONTRACT_MINOR } from "@fleet-console/protocol/api/contract";
import { encodeConsoleEventFrame } from "@fleet-console/protocol/foundation/events/contract";
import { DEFAULT_FONTS } from "@fleet-console/protocol/features/settings/shared/fonts";
import { flushSync } from "react-dom";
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

interface HarnessCommodore {
  readonly id: string;
  readonly name: string;
}

/**
 * `roster` gives a server commodores in its console roster and commodore list, so the unified Desktop sidebar draws
 * their rows (the supported way to switch to another machine). `remoteAccess` lets Settings show Remote Access.
 */
function createMultiServerFetchHarness(
  initialServers: Record<string, Partial<ServerMockBehavior>>,
  options: {
    readonly roster?: Record<string, readonly HarnessCommodore[]>;
    readonly remoteAccess?: boolean;
    readonly globalSettings?: Record<string, Record<string, unknown>>;
  } = {},
) {
  const behaviors = new Map<string, ServerMockBehavior>();
  for (const [id, partial] of Object.entries(initialServers)) {
    behaviors.set(id, {
      contractStatus: partial.contractStatus ?? 200,
      contractBody: partial.contractBody ?? {
        contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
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
        contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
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

    const jsonResponse = (body: unknown) => Promise.resolve(
      new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    const roster = options.roster?.[connectionId] ?? [];
    if (apiPath === "/api/v1/desktop/unified-sidebar") {
      return jsonResponse(method === "GET" ? { v: 1, layout: null } : { ok: true });
    }
    if (apiPath === "/api/v1/console-roster") {
      return jsonResponse({
        v: 1,
        more: 0,
        sections: [],
        commodores: roster.map((c) => ({ id: c.id, name: c.name, run: "quiet", preview: `Ready on ${connectionId}`, look: { base: 1, tone: "teal" }, commanders: [] })),
      });
    }
    if (apiPath === "/api/v1/commodore/list") {
      return jsonResponse({
        commodores: roster.map((c) => ({ commodoreId: c.id, alias: c.name, theaters: [], run: { phase: "idle", totals: { actions: 0 } }, openAskCount: 0 })),
        order: roster.map((c) => c.id),
        layout: { sections: [], unsectioned: roster.map((c) => c.id) },
      });
    }

    if (options.remoteAccess && apiPath === "/api/v1/access-links") {
      return jsonResponse({
        listener: { listening: false, origin: null, lastError: null },
        publicReachability: "unverified",
        rejectedJoins: { count: 0, lastAt: null },
        fingerprint: null,
        links: [],
        devices: [],
        interfaces: [],
      });
    }

    if (apiPath === "/api/v1/settings/global") {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            theme: "dark",
            language: "en",
            uiFontFamily: "system",
            codeFontFamily: "system",
            ...(options.remoteAccess ? {
              consolePortMode: "dynamic",
              consoleStaticPort: null,
              seenFeatureTours: ["commissioning", "taskforce"],
              remoteAccess: {
                enabled: false,
                publicEndpointEnabled: false,
                listenAddress: "",
                advertisedHost: "",
                listenPort: { mode: "auto", value: 52000 },
                advertisedPort: { mode: "auto", value: 52000 },
                acknowledgment: null,
              },
            } : {}),
            ...(options.globalSettings?.[connectionId] ?? {}),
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
          contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
          server: { id: `srv-${id}`, version: "1.325.0-test" },
          capabilities: [],
        },
      };
      behaviors.set(id, { ...prev, ...next });
    },
  };
}

/** Open another machine by its commodore row in the unified sidebar — the supported switch to a machine that has commodores. */
function clickCommodoreRow(root: HTMLElement, commodoreId: string): void {
  const row = root.querySelector<HTMLButtonElement>(`[data-commodore-id="${commodoreId}"] .side-bar-theater-activate`);
  if (!row) throw new Error(`Commodore row ${commodoreId} is missing`);
  row.click();
}

/** Settings -> Remote Access -> "Connect to other consoles" rows (slot servers). Opens Settings from the app menu when needed. */
async function remoteHostRows(root: HTMLElement): Promise<HTMLLIElement[]> {
  if (!document.querySelector(".settings-modal")) {
    const settings = appMenu(root).querySelector<HTMLButtonElement>(".sidebar-emblem-settings button");
    if (!settings) throw new Error("Settings item is missing from the app menu");
    await act(async () => { settings.click(); await flush(20); });
  }
  const tab = document.querySelector<HTMLButtonElement>('.settings-modal [role="tab"][id$="-tab-connectivity"]');
  if (!tab) throw new Error("Remote Access settings tab is missing");
  if (tab.getAttribute("aria-selected") !== "true") await act(async () => { tab.click(); await flush(20); });
  await waitUntil(() => document.querySelectorAll('.remote-subtab[role="tab"]').length === 2, 2_000, "Remote Access subtabs");
  const connect = document.querySelectorAll<HTMLButtonElement>('.remote-subtab[role="tab"]')[1]!;
  if (connect.getAttribute("aria-selected") !== "true") await act(async () => { connect.click(); await flush(20); });
  return [...document.querySelectorAll<HTMLLIElement>('[data-remote-card="hosts"] .remote-host.is-slot-server')];
}

/** Open (or reconnect and open) a remote console from Settings -> Remote Access, then close Settings. */
async function openRemoteFromSettings(root: HTMLElement, connectionId: string): Promise<void> {
  const row = (await remoteHostRows(root)).find((item) => item.dataset.serverId === connectionId);
  const open = row?.querySelector<HTMLButtonElement>(".remote-host-open");
  if (!open) throw new Error(`Remote Access Open for ${connectionId} is missing`);
  await act(async () => { open.click(); await flush(20); });
  await closeSettings();
}

async function closeSettings(): Promise<void> {
  const close = document.querySelector<HTMLButtonElement>(".settings-modal-close");
  if (close) await act(async () => { close.click(); await flush(20); });
}

function appMenu(root: HTMLElement): HTMLElement {
  const trigger = root.querySelector<HTMLButtonElement>('button.sidebar-emblem[aria-haspopup="menu"]');
  if (!trigger) throw new Error("App menu button is missing");
  if (trigger.getAttribute("aria-expanded") !== "true") act(() => flushSync(() => trigger.click()));
  return root.querySelector<HTMLElement>('#sidebar-emblem-menu[role="menu"]')!;
}

function findActiveSidebar(root: HTMLElement, label: string): HTMLElement | null {
  const aside = root.querySelector<HTMLElement>("aside.objective-records-side-bar[data-active-server-label]");
  if (aside?.dataset.activeServerLabel === label) return aside;
  return null;
}

function getServerStatus(runtime: ReturnType<typeof createDesktopScreenSlots>, label: string) {
  return runtime.slots.connections.all.get().find(connection => connection.label.get() === label)?.status.get();
}

function isServerActive(root: HTMLElement, label: string): boolean {
  return findActiveSidebar(root, label) !== null;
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

  // The app menu no longer lists consoles (Help and Settings only). A stopped WSL with no commodores appears in
  // ScreenMachineNotices with Start/Manage buttons, and nothing starts or restarts it on its own.
  it("surfaces a registered stopped WSL without commodores in ScreenMachineNotices while keeping it out of the app menu and never auto-starting it", async () => {
    const id = "wsl-ubuntu";
    const fake = createMemoryDesktopBridge({ bootstrap: {
      locale: "en", platform: "win32",
      // It was the server used last. Off, it is not the first one shown.
      storage: { entries: { "fleet-console.locale": "en", "fleet-console.active-connection": id }, maxBytes: 5 * 1024 * 1024 },
      connections: { homeId: "home", preferredId: "home", all: [
        { id: "home", kind: "home", label: "Home", closed: false },
        { id, kind: "remote", accessPath: "wsl", requiresJoin: false, label: "Ubuntu", closed: false },
      ] },
    } });
    const harness = createMultiServerFetchHarness({ [id]: { contractStatus: 503 } });
    globalThis.fetch = harness.fetchMock as unknown as typeof globalThis.fetch;
    const desktop = createDesktopScreenSlots(fake.bridge);
    let screen!: ReturnType<typeof mountScreen>;
    try {
      await act(async () => { screen = mountScreen(rootEl, desktop.slots); });
      await waitUntil(() => isServerActive(rootEl, "Home"));
      await act(async () => { 
        fake.emitManagedTargets(["home", id]);
        fake.emitManagedDetails(id, {
          target: id, label: "Ubuntu", home: false, version: null, management: "this-desktop", path: "wsl", lifecycle: "stopped", phase: null, phaseStartedAt: null, revision: 1,
          unmanage: "allowed", actions: ["start"], installing: false, updating: false, takeover: false, removable: true, failure: null, unverified: false, maintenance: null, move: null, moveProgress: null,
        });
       });
      await act(async () => { await flush(50); });
      const menu = appMenu(rootEl);
      expect(menu.querySelector(".sidebar-emblem-menu-head-text")?.textContent).toContain("Home");
      expect(menu.querySelector('[data-action="manage-console"]')).not.toBeNull();
      expect(menu.querySelector('[data-action="return-home"]')).toBeNull();
      expect(menu.querySelectorAll('[role="menuitemradio"]')).toHaveLength(0);
      expect(menu.textContent).not.toMatch(/Ubuntu|Start|Restart/);
      const notice = rootEl.querySelector<HTMLLIElement>(`.unified-machine-notice[data-server-id="${id}"]`);
      expect(notice).not.toBeNull();
      expect(notice?.querySelector('[data-action="managed-start"]')).not.toBeNull();
      expect(notice?.querySelector('[data-action="machine-card"]')).not.toBeNull();
      expect(rootEl.querySelector(`[data-server-id="${id}"] .unified-machine-chip`)).toBeNull();
      expect(fake.calls.filter((call) => call.action === "shell.managedRun")).toEqual([]);
      expect(isServerActive(rootEl, "Home")).toBe(true);
    } finally {
      await act(async () => { screen?.unmount(); });
      desktop.dispose();
    }
  });

  // Allow the five full screen switches and recovery to finish on busy CI workers.
  // Keep the individual connection and UI deadlines below.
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
    }, {
      roster: { home: [{ id: "c-home", name: "Mac Boss" }], "remote-a": [{ id: "c-studio", name: "Studio Boss" }] },
      remoteAccess: true,
      globalSettings: {
        home: {
          theme: "dark",
          language: "en",
          fonts: { ...DEFAULT_FONTS, ui: { ...DEFAULT_FONTS.ui, size: 14 } },
          shortcuts: {},
        },
        "remote-a": {
          theme: "light",
          language: "ko",
          fonts: { ...DEFAULT_FONTS, ui: { ...DEFAULT_FONTS.ui, size: 18 } },
          shortcuts: { commandPalette: ["Mod+Shift+K"] },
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
      // Wait for all 3 concurrent connections to settle into their respective statuses.
      await waitUntil(() => (
        getServerStatus(slotsHandle, "This Mac") === "open"
        && getServerStatus(slotsHandle, "Studio Remote") === "open"
        && getServerStatus(slotsHandle, "Legacy Remote") === "incompatible"
      ), 4_000, "all 3 servers settled");

      // Attach a live background event listener on `home`'s shared events WebSocket
      // to verify the Desktop connection slot keeps the left server's events socket alive across switches.
      const homeConn = slotsHandle.slots.connections.all.get().find((c) => c.id === "home")!;
      const bgEvents: string[] = [];
      const bgStream = homeConn.events();
      const unsubBg = bgStream.on("ping", (data) => bgEvents.push(data));
      await waitUntil(() => bgStream.state.get() === "open", 2_000, "home shared events WS open");
      const homeSocketOpenIdx = fake.calls.findIndex(
        (c) =>
          c.action === "connections.socketOpen"
          && (c.args as { readonly id?: string; readonly kind?: string }).id === "home"
          && (c.args as { readonly id?: string; readonly kind?: string }).kind === "events",
      );
      expect(homeSocketOpenIdx).toBeGreaterThanOrEqual(0);
      const homeEventsSocketId = `sock-${
        fake.calls
          .slice(0, homeSocketOpenIdx + 1)
          .filter((c) => c.action === "connections.socketOpen")
          .length
      }`;

      // Plant document-reload marker and perform 5 alternating switches (home <-> remote-a).
      const marker = "doc-marker-no-reload-criterion5";
      (window as { __vfyDocMarker?: string }).__vfyDocMarker = marker;
      const hrefBefore = window.location.href;
      const rootBefore = document.getElementById("app");

      // Each switch opens the other machine's commodore row, the sidebar's supported path between machines.
      const switchSequence = [["Studio Remote", "c-studio"], ["This Mac", "c-home"], ["Studio Remote", "c-studio"], ["This Mac", "c-home"], ["Studio Remote", "c-studio"]] as const;
      await waitUntil(() => rootEl.querySelector('[data-commodore-id="c-studio"] .side-bar-theater-activate') !== null, 4_000, "remote commodore row");
      for (const [targetLabel, commodoreId] of switchSequence) {
        await waitUntil(() => rootEl.querySelector(`[data-commodore-id="${commodoreId}"] .side-bar-theater-activate`) !== null, 4_000, `${commodoreId} row`);
        await act(async () => {
          clickCommodoreRow(rootEl, commodoreId);
          await flush(20);
        });
        await waitUntil(() => isServerActive(rootEl, targetLabel), 2_000, `${targetLabel} active`);
        expect(getServerStatus(slotsHandle, "This Mac")).toBe("open");
        expect(getServerStatus(slotsHandle, "Studio Remote")).toBe("open");
        expect(getServerStatus(slotsHandle, "Legacy Remote")).toBe("incompatible");
        // Device display preferences remain single-owned by home across every switch.
        expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
        expect(document.documentElement.style.getPropertyValue("--font-ui-size")).toBe("14px");
        expect(document.documentElement.lang).toBe("en");
      }

      // Never asks any server for device system fonts (Contract §6.5).
      for (const reqs of harness.requestsByServer.values()) {
        expect(reqs.filter((r) => r.path === "/api/v1/system-fonts")).toHaveLength(0);
      }

      // Zero document reload across all 5 switches.
      expect((window as { __vfyDocMarker?: string }).__vfyDocMarker).toBe(marker);
      expect(window.location.href).toBe(hrefBefore);
      expect(document.getElementById("app")).toBe(rootBefore);

      // While viewing `remote-a`, `home`'s pre-switch events WebSocket stays alive and delivers live events without reconnects.
      expect(
        fake.calls.some(
          (c) =>
            c.action === "connections.socketClose"
            && (c.args as { readonly socketId?: string }).socketId === homeEventsSocketId,
        ),
      ).toBe(false);
      await act(async () => {
        fake.emitSocketMessage(homeEventsSocketId, encodeConsoleEventFrame("ping", "alive-while-away"));
        await flush(20);
      });
      expect(bgEvents).toEqual(['"alive-while-away"']);
      expect(
        fake.calls.filter(
          (c) =>
            c.action === "connections.socketOpen"
            && (c.args as { readonly id?: string; readonly kind?: string }).id === "home"
            && (c.args as { readonly id?: string; readonly kind?: string }).kind === "events",
        ),
      ).toHaveLength(1);
      expect(harness.sseStreams).toHaveLength(0);

      // Select incompatible `remote-b` from Settings -> Remote Access (it has no commodore row): shows incompatible card ONLY on `remote-b`, peers stay open.
      await openRemoteFromSettings(rootEl, "remote-b");
      expect(rootEl.querySelector('[data-screen-state="incompatible"]')).not.toBeNull();
      expect(getServerStatus(slotsHandle, "This Mac")).toBe("open");
      expect(getServerStatus(slotsHandle, "Studio Remote")).toBe("open");

      // Upgrade `remote-b` server to the current contract and click "Check again" (reopen without app restart).
      harness.setServerBehavior("remote-b", {
        contractStatus: 200,
        contractBody: {
          contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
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
        () => getServerStatus(slotsHandle, "Legacy Remote") === "open" && isServerActive(rootEl, "Legacy Remote"),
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
  }, 20_000);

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
          contract: { major: API_CONTRACT_MAJOR + 1, minor: 0 },
          server: { id: "srv-future", version: "2.0.0" },
          capabilities: [],
        },
      },
    }, { remoteAccess: true });
    globalThis.fetch = harness.fetchMock as unknown as typeof globalThis.fetch;

    const slotsHandle = createDesktopScreenSlots(fake.bridge);
    let screenHandle!: ReturnType<typeof mountScreen>;
    await act(async () => {
      screenHandle = mountScreen(rootEl, slotsHandle.slots);
    });

    try {
      await waitUntil(() => (
        getServerStatus(slotsHandle, "Home Mac") === "open"
        && getServerStatus(slotsHandle, "Closed Server") === "closed"
        && getServerStatus(slotsHandle, "Revoked Server") === "unauthorized"
        && getServerStatus(slotsHandle, "Future Server") === "incompatible"
      ), 4_000, "all 4 server states settled");

      // Zero requests ever went to `remote-closed` while closed.
      expect(harness.requestsByServer.get("remote-closed") ?? []).toHaveLength(0);

      // Selecting `remote-future` from Settings -> Remote Access shows incompatible screen with update-app & check-again actions; home remains open.
      await openRemoteFromSettings(rootEl, "remote-future");
      await waitUntil(() => rootEl.querySelector('[data-screen-state="incompatible"]') !== null, 2_000, "incompatible screen");
      expect(getServerStatus(slotsHandle, "Home Mac")).toBe("open");
      expect(getServerStatus(slotsHandle, "Closed Server")).toBe("closed");

      // Local shell and unified sidebar stay active on incompatible non-home server: open the closed server directly from ScreenMachineNotices and reconnect from its scoped stage card.
      expect(rootEl.querySelector(".screen-stop-overlay")).toBeNull();
      const closedOpenBtn = rootEl.querySelector<HTMLButtonElement>('.unified-machine-notice[data-server-id="remote-closed"] [data-action="open-server"]');
      expect(closedOpenBtn).not.toBeNull();
      await act(async () => { closedOpenBtn!.click(); await flush(20); });
      expect(harness.requestsByServer.get("remote-closed") ?? []).toHaveLength(0);
      expect(getServerStatus(slotsHandle, "Future Server")).toBe("incompatible");
      const reconnectBtn = rootEl.querySelector<HTMLButtonElement>('[data-screen-state="closed"] .screen-server-btn.is-primary')!;
      expect(reconnectBtn).not.toBeNull();
      await act(async () => {
        reconnectBtn.click();
      });
      await waitUntil(() => getServerStatus(slotsHandle, "Closed Server") === "open", 3_000, "remote-closed reopened");
      expect(fake.calls.some((c) => c.action === "connections.join" && (c.args as { id: string; cause: string }).id === "remote-closed" && (c.args as { cause: string }).cause === "reopen")).toBe(true);
      expect(getServerStatus(slotsHandle, "Home Mac")).toBe("open");

      // The unauthorized server, selected from Settings -> Remote Access, offers re-pair without disturbing the other connections.
      await openRemoteFromSettings(rootEl, "remote-unauth");
      await waitUntil(() => rootEl.querySelector('[data-screen-state="unauthorized"] .screen-server-add-form') !== null, 2_000, "unauthorized screen");
      expect(getServerStatus(slotsHandle, "Closed Server")).toBe("open");
      // Return to `Home Mac` through the scoped stage card's "Return to this computer" button.
      const returnHomeBtn = rootEl.querySelector<HTMLButtonElement>('[data-screen-state="unauthorized"] .screen-server-btn[data-server-id="home"]');
      expect(returnHomeBtn).not.toBeNull();
      await act(async () => { returnHomeBtn!.click(); await flush(20); });
      expect(isServerActive(rootEl, "Home Mac")).toBe(true);
      const unauthConnBefore = slotsHandle.slots.connections.all.get().find((c) => c.id === "remote-unauth")!;
      unauthPaired = true;
      fake.setNextAddResult({ ok: true, id: "remote-unauth", repaired: true });
      let repairResult: unknown;
      await act(async () => {
        repairResult = await slotsHandle.slots.connections.manage!.add("fleet://join?token=fresh-pair");
      });
      expect(repairResult).toEqual({ ok: true, id: "remote-unauth" });
      await waitUntil(() => getServerStatus(slotsHandle, "Revoked Server") === "open", 3_000, "remote-unauth re-paired");
      expect(slotsHandle.slots.connections.all.get().find((c) => c.id === "remote-unauth")).toBe(unauthConnBefore);
      expect(getServerStatus(slotsHandle, "Home Mac")).toBe("open");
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
    }, { remoteAccess: true });
    globalThis.fetch = harness.fetchMock as unknown as typeof globalThis.fetch;

    const slotsHandle = createDesktopScreenSlots(fake.bridge);
    let screenHandle!: ReturnType<typeof mountScreen>;
    await act(async () => {
      screenHandle = mountScreen(rootEl, slotsHandle.slots);
    });

    try {
      await waitUntil(
        () =>
          getServerStatus(slotsHandle, "Home Mac") === "open"
          && getServerStatus(slotsHandle, "Old Server") === "incompatible",
        4_000,
        "initial 2 servers settled",
      );

      // 1. Main `connections.wake({ reason: "online", id: "remote-old" })` re-probes and transitions to open (Contract §5).
      harness.setServerBehavior("remote-old", {
        contractStatus: 200,
        contractBody: {
          contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
          server: { id: "srv-remote-old", version: "1.326.0" },
          capabilities: [],
        },
      });
      await act(async () => {
        fake.emitConnectionsWake({ reason: "online", id: "remote-old" });
      });
      await waitUntil(() => getServerStatus(slotsHandle, "Old Server") === "open", 3_000, "remote-old woke to open");

      // 2. Rename updates sidebar server section reactively while keeping the same ServerConnection object identity.
      const oldConn = slotsHandle.slots.connections.all.get().find((c) => c.id === "remote-old")!;
      await act(async () => {
        await slotsHandle.slots.connections.manage!.rename("remote-old", "Upgraded Studio");
        await flush(20);
      });
      expect(getServerStatus(slotsHandle, "Upgraded Studio")).toBe("open");
      expect(slotsHandle.slots.connections.all.get().find((c) => c.id === "remote-old")).toBe(oldConn);

      // Settings -> Remote Access lists the renamed console under its new name.
      const remoteOldRow = () => document.querySelector<HTMLLIElement>('[data-remote-card="hosts"] .remote-host.is-slot-server[data-server-id="remote-old"]');
      await remoteHostRows(rootEl);
      expect(remoteOldRow()?.querySelector<HTMLInputElement>("input.remote-host-name")?.value).toBe("Upgraded Studio");

      // 3. Open the shared events WebSocket on `remote-old`, then forget `remote-old` -> closes socket, drops section, removes `c:remote-old:*`, keeps `home` open.
      const oldStream = oldConn.events();
      await waitUntil(() => oldStream.state.get() === "open", 2_000, "remote-old events WS open");
      const oldOpenCount = fake.calls.filter((c) => c.action === "connections.socketOpen").length;
      const oldSocketId = `sock-${oldOpenCount}`;
      const homeConnBefore = slotsHandle.slots.connections.all.get().find((c) => c.id === "home")!;

      await act(async () => {
        await slotsHandle.slots.connections.manage!.forget("remote-old");
        await flush(20);
      });
      expect(remoteOldRow()).toBeNull();
      await closeSettings();
      expect(
        fake.calls.some(
          (c) =>
            c.action === "connections.socketClose"
            && (c.args as { readonly socketId?: string }).socketId === oldSocketId,
        ),
      ).toBe(true);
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

  // Single shared events WebSocket per server: both per-server objective records and
  // active-server agent updates share one `kind: "events"` socket per server, never opening SSE.
  it("keeps one shared events WebSocket per server across A -> B -> A switches without opening SSE", async () => {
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
    }, { roster: { home: [{ id: "c-home", name: "Mac Boss" }], "remote-a": [{ id: "c-studio", name: "Studio Boss" }] } });
    globalThis.fetch = harness.fetchMock as unknown as typeof globalThis.fetch;

    const slotsHandle = createDesktopScreenSlots(fake.bridge);
    let screenHandle!: ReturnType<typeof mountScreen>;
    await act(async () => {
      screenHandle = mountScreen(rootEl, slotsHandle.slots);
    });
    const eventSocketOpensFor = (id: string) =>
      fake.calls.filter(
        (c) =>
          c.action === "connections.socketOpen"
          && (c.args as { readonly id?: string; readonly kind?: string }).id === id
          && (c.args as { readonly id?: string; readonly kind?: string }).kind === "events",
      );
    try {
      await waitUntil(
        () =>
          getServerStatus(slotsHandle, "This Mac") === "open"
          && getServerStatus(slotsHandle, "Studio Remote") === "open"
          && eventSocketOpensFor("home").length === 1,
        4_000,
        "home shared events WS opened by fleet-screen",
      );

      // Switch A -> B (`home` -> `remote-a`): `home` keeps its single events socket open while `remote-a` has 1.
      await waitUntil(() => rootEl.querySelector('[data-commodore-id="c-studio"] .side-bar-theater-activate') !== null, 4_000, "remote commodore row");
      await act(async () => {
        clickCommodoreRow(rootEl, "c-studio");
        await flush(30);
      });
      await waitUntil(
        () => isServerActive(rootEl, "Studio Remote") && eventSocketOpensFor("remote-a").length === 1,
        4_000,
        "remote-a shared events WS active after A -> B switch",
      );
      expect(eventSocketOpensFor("home")).toHaveLength(1);
      expect(eventSocketOpensFor("remote-a")).toHaveLength(1);

      // Switch B -> A (`remote-a` -> `home`): both servers retain their single shared events socket with zero reconnects and zero SSE.
      await waitUntil(() => rootEl.querySelector('[data-commodore-id="c-home"] .side-bar-theater-activate') !== null, 4_000, "home commodore row");
      await act(async () => {
        clickCommodoreRow(rootEl, "c-home");
        await flush(30);
      });
      await waitUntil(() => isServerActive(rootEl, "This Mac"), 4_000, "home active again after B -> A switch");
      expect(eventSocketOpensFor("home")).toHaveLength(1);
      expect(eventSocketOpensFor("remote-a")).toHaveLength(1);
      expect(harness.sseStreams).toHaveLength(0);
    } finally {
      await act(async () => {
        screenHandle.unmount();
      });
      slotsHandle.dispose();
    }
  });
});
