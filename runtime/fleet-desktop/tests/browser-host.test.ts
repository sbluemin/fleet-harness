import { EventEmitter } from "node:events";

import { DESKTOP_BROWSER_EVENT, DESKTOP_BROWSER_EVENTS_PATH, DESKTOP_BROWSER_OWNER_HEADER, DESKTOP_BROWSER_PATH, DESKTOP_BROWSER_RELAY_PATH, type DesktopBrowserRelay, type DesktopBrowserSnapshot } from "@fleet-console/protocol/desktop";
import type { WebContentsView } from "electron";
import { describe, expect, it, vi } from "vitest";

import { shellPublishHeaders, type ManagedBrowserConnection } from "../src/browser-connection.js";
import { createManagedBrowserHost } from "../src/browser-host.js";
import { createDesktopBrowserViews, type BrowserSurfaceHost, type PageHost } from "../src/browser-views.js";

const HOME = "http://127.0.0.1:4310";
const WSL = "http://127.0.0.1:4311";
const REMOTE = "https://100.84.12.7:6768";

function snapshot(id: string): DesktopBrowserSnapshot {
  return {
    generation: 1,
    epoch: id,
    views: [{ id, objectiveId: "op-1", partition: `fleet-browser-${id}`, profile: null, visible: true, url: "about:blank" }],
    commands: [],
    surface: { id: `surface-${id}`, browserId: "global", mode: "window" },
  };
}

describe("managed browser host across console switches", () => {
  it("keeps home and WSL windows independent and never sends their tokens to a remote Console", async () => {
    const lifetimes = new Map<string, DesktopBrowserSnapshot>([[HOME, snapshot("home")], [WSL, snapshot("wsl")]]);
    const relays: { origin: string; body: DesktopBrowserRelay; headers: Headers }[] = [];
    const requests: string[] = [];
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(String(input));
      requests.push(url.origin + url.pathname);
      const headers = new Headers(init?.headers);
      if (url.pathname === DESKTOP_BROWSER_RELAY_PATH) {
        relays.push({ origin: url.origin, body: JSON.parse(String(init?.body)) as DesktopBrowserRelay, headers });
        return new Response(null, { status: 204 });
      }
      if (url.pathname === DESKTOP_BROWSER_PATH) return Response.json(lifetimes.get(url.origin));
      if (url.pathname === DESKTOP_BROWSER_EVENTS_PATH) {
        const lifetime = lifetimes.get(url.origin);
        const frame = new TextEncoder().encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`);
        return new Response(new ReadableStream<Uint8Array>({ start: (controller) => { controller.enqueue(frame); } }));
      }
      return new Response(null, { status: 404 });
    });
    const created: { id: string; closed: boolean }[] = [];
    const shell: PageHost = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 1, reclaimFocus: vi.fn() };
    const applied = new Map<string, string | null>();
    const visible = new Set([HOME, WSL]);
    const windows = new Map([HOME, WSL].map((origin) => [origin, { ...shell, present: vi.fn() }]));
    const displayFor = (origin: string): BrowserSurfaceHost => ({
      apply(surface) { applied.set(origin, surface?.id ?? null); },
      target: () => visible.has(origin) ? { host: windows.get(origin)!, page: { x: 12, y: 12, width: 640, height: 480 } } : null,
      lastPage: () => null,
      inputLocked: () => false,
      refresh() {},
      dispose() {},
    });
    const fakeView = (): WebContentsView => {
      const record = { id: "", closed: false };
      created.push(record);
      const contents = Object.assign(new EventEmitter(), {
        session: { webRequest: { onBeforeSendHeaders: () => {}, onHeadersReceived: () => {} } },
        debugger: Object.assign(new EventEmitter(), { attach: () => {}, detach: () => {}, isAttached: () => true, sendCommand: () => Promise.resolve({}) }),
        setWindowOpenHandler: () => {}, loadURL: async () => {}, isFocused: () => false, isDestroyed: () => record.closed,
        close: () => { record.closed = true; },
      });
      return { webContents: contents, setBorderRadius: () => {}, setBounds: vi.fn(), setVisible: () => {} } as unknown as WebContentsView;
    };
    const connections: ManagedBrowserConnection[] = [
      { key: "home", origin: HOME, token: "home-token", ownerId: "owner-1", accessPath: "loopback" },
      { key: "wsl:one", origin: WSL, token: "wsl-token", ownerId: "owner-1", accessPath: "wsl" },
    ];
    const host = createManagedBrowserHost({
      displayFor,
      createSession: (connection, surface) => createDesktopBrowserViews({
        shell: () => shell,
        consoleContents: () => null,
        surface,
        createView: () => { const view = fakeView(); created.at(-1)!.id = connection.key; return view; },
        product: () => "Chrome/150.0",
        userAgent: () => "Mozilla/5.0",
        auth: () => ({ token: connection.token, ownerId: connection.ownerId }),
        hostLabel: () => "desk",
        platform: "win32",
        ...(connection.accessPath === "ssh" ? {} : { accessPath: connection.accessPath }),
        fetch: fetch as typeof globalThis.fetch,
      }),
    });

    await host.sync(connections);
    await vi.waitFor(() => expect(created.map((entry) => entry.id).sort()).toEqual(["home", "wsl:one"]));
    expect(created.every((entry) => !entry.closed)).toBe(true);
    expect(applied).toEqual(new Map([[HOME, "surface-home"], [WSL, "surface-wsl"]]));
    const homeView = windows.get(HOME)!.present.mock.calls.at(-1)?.[0];
    const wslView = windows.get(WSL)!.present.mock.calls.at(-1)?.[0];
    expect(homeView).toBeDefined();
    expect(wslView).toBeDefined();
    expect(homeView).not.toBe(wslView);
    expect(requests.some((url) => url.startsWith(REMOTE))).toBe(false);
    const hello = (origin: string) => relays.find((relay) => relay.origin === origin && relay.body.hello);
    expect(hello(HOME)?.body.hello).toMatchObject({ accessPath: "loopback", hostLabel: "desk", platform: "win32" });
    expect(hello(WSL)?.body.hello).toMatchObject({ accessPath: "wsl" });
    expect(hello(HOME)?.headers.get("authorization")).toBe("Bearer home-token");
    expect(hello(WSL)?.headers.get("authorization")).toBe("Bearer wsl-token");
    expect(hello(HOME)?.headers.get(DESKTOP_BROWSER_OWNER_HEADER)).toBe("owner-1");
    vi.mocked(shell.park).mockClear();
    visible.delete(HOME);
    host.places();
    expect(shell.park).toHaveBeenCalledWith(homeView);
    expect(shell.park).not.toHaveBeenCalledWith(wslView);
    expect(created.every((entry) => !entry.closed)).toBe(true);
    expect(requests.some((url) => url.startsWith(REMOTE))).toBe(false);
    expect(relays.some((relay) => relay.body.surface?.status === "closed")).toBe(false);

    visible.add(HOME);
    host.places();
    expect(windows.get(HOME)!.present.mock.calls.at(-1)?.[0]).toBe(homeView);
    expect(shellPublishHeaders(REMOTE, connections[0]!)).not.toHaveProperty("Authorization");
    expect(shellPublishHeaders(HOME, connections[0]!).Authorization).toBe("Bearer home-token");
    expect(shellPublishHeaders(WSL, connections[0]!)).not.toHaveProperty("Authorization");

    host.stopAll();
    expect(created.every((entry) => entry.closed)).toBe(true);
  });

  it("drops a session that finishes starting after the host was stopped", async () => {
    let started = false;
    let release: () => void = () => {};
    const stopped: string[] = [];
    const host = createManagedBrowserHost({
      displayFor: () => null,
      createSession: (connection) => ({
        start: () => { started = true; return new Promise<void>((resolve) => { release = () => resolve(); }); },
        stop: () => { stopped.push(connection.key); },
        refresh() {},
        places() {},
        relaySurface() {},
        attachShortcutSource() {},
      }),
    });
    const connection: ManagedBrowserConnection = { key: "home", origin: HOME, token: "home-token", ownerId: "owner-1", accessPath: "loopback" };
    const pending = host.sync([connection]);
    await vi.waitFor(() => expect(started).toBe(true));
    host.stopAll();
    release();
    await pending;
    expect(stopped).toEqual(["home"]);
  });
});
