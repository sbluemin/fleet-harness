import { describe, expect, it, vi } from "vitest";

import {
  DESKTOP_BROWSER_VIEWER_EVENT,
  type DesktopBrowserChrome,
  type DesktopBrowserViewerSnapshot,
  type ViewerCaptureQuality,
} from "@fleet-console/protocol/desktop";
import {
  REMOTE_STREAM_ENVELOPE_HEADER_BYTES,
  REMOTE_STREAM_PROTOCOL_VERSION,
  negotiateRemoteStreamTarget,
  type RemoteStreamPacket,
} from "@fleet-console/protocol/foundation/remote-stream/contract";
import {
  decodeRemoteStreamPacket,
  encodeRemoteStreamPacket,
} from "@fleet-console/protocol/foundation/remote-stream/wire";
import {
  CHROME_REMOTE_STREAM_CONTENT_TYPE,
  type ChromeSnapshot,
  type ChromeSurfaceRef,
} from "../bridge/chrome.js";
import type { DesktopRelayHandler } from "../src/app-scheme.js";
import {
  createOwnScreenChromeController,
  createRelayBackedRemoteFetch,
  type OwnScreenChromeConnectionInfo,
} from "../src/own-screen-chrome-controller.js";
import { createPageSlotController } from "../src/page-slot-controller.js";
import { createPopupLayerPool, createPopupLayerPoolRegistry } from "../src/popup-layer-pool.js";

const REMOTE_ORIGIN = "https://remote-lab.example:44443";
const REMOTE_SURFACE: ChromeSurfaceRef = { connectionId: "conn-remote-1", surfaceId: "global" };
const MANAGED_SURFACE: ChromeSurfaceRef = { connectionId: "home", surfaceId: "global" };
const PAGE_MAIN_CALLER = { sender: {}, role: "main" as const, windowId: "main", surface: null };
const CHROME_MAIN_CALLER = { kind: "screen" as const, windowId: "main" };

function stubPageHost(width = 1440, height = 900) {
  return {
    isDestroyed: () => false,
    contentBounds: () => ({ x: 0, y: 0, width, height }),
    scale: () => 1,
    present: () => {},
    park: () => {},
    remove: () => {},
    reclaimFocus: () => {},
  };
}

function sampleChrome(over: Partial<DesktopBrowserChrome> = {}): DesktopBrowserChrome {
  return {
    browserId: "global",
    spaces: [
      {
        id: "default",
        kind: "default",
        label: "",
        driving: false,
        agentTabIds: [],
        viewportPreset: "responsive",
        control: "user",
      },
    ],
    tabs: [
      {
        id: "tab-1",
        spaceId: "default",
        url: "https://example.com/path",
        title: "Example",
        favicon: null,
        loading: false,
        canGoBack: true,
        canGoForward: false,
      },
      {
        id: "tab-2",
        spaceId: "default",
        url: "https://example.com/second",
        title: "Second",
        favicon: null,
        loading: false,
        canGoBack: false,
        canGoForward: false,
      },
    ],
    activeTabId: "tab-1",
    viewport: { preset: "responsive", width: 1280, height: 800, setBy: null },
    driving: false,
    profile: null,
    defaultProfile: null,
    available: true,
    reason: null,
    ...over,
  };
}

function viewerSnapshot(
  remoteControl: boolean | undefined,
  status: DesktopBrowserViewerSnapshot["executionHost"]["status"] = "connected",
): DesktopBrowserViewerSnapshot {
  return {
    chrome: sampleChrome(),
    executionHost: {
      managed: false,
      connected: status === "connected",
      status,
      hostLabel: "work-mac",
      platform: "darwin",
      accessPath: "loopback",
    },
    ...(remoteControl === undefined ? {} : { remoteControl }),
    passwordPrompt: {
      kind: "save-prompt",
      id: "password-tab-1",
      tabId: "tab-1",
      origin: "https://example.com",
      username: "ada",
      mode: "save",
    },
  };
}

function createTestHarness(options: {
  readonly connections: ReadonlyMap<string, OwnScreenChromeConnectionInfo>;
  readonly remoteFetch?: (connectionId: string) => typeof fetch;
  readonly openRemoteStreamSocket?: Parameters<typeof createOwnScreenChromeController>[0]["openRemoteStreamSocket"];
  readonly managedFetch?: (connectionId: string, path: string, init?: { readonly method?: string; readonly body?: unknown }) => Promise<Response>;
  readonly viewerQualityStore?: { load(): ViewerCaptureQuality; save(q: ViewerCaptureQuality): void };
  readonly onManagedSurfaceClosed?: (surface: ChromeSurfaceRef, leaseId: string) => void;
  readonly setTimeout?: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimeout?: (timer: unknown) => void;
  readonly remoteStreamCapabilityTimeoutMs?: number;
}) {
  const popupPools = createPopupLayerPoolRegistry<object>();
  const detachedWindows = new Map<string, { destroyed: boolean; onClosed: () => void }>();
  const snapshotsByWindow = new Map<string, ChromeSnapshot[]>();
  const detachedCleanup = new Map<string, () => void>();
  let chromeCtrl!: ReturnType<typeof createOwnScreenChromeController>;

  const pageSlots = createPageSlotController<object>({
    popupPools,
    getMainWindow: () => ({
      windowId: "main",
      pageHost: stubPageHost(1440, 900),
      getContentBounds: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
      getZoomFactor: () => 1,
      isDestroyed: () => false,
    }),
    events: {
      emitViewportChanged: () => {},
      emitPresentationChanged: () => {},
      emitHostRequest: () => {},
      emitAttachment: () => {},
    },
    createDetachedWindow: ({ windowId, surface, onClosed }) => {
      const state = { destroyed: false, onClosed };
      detachedWindows.set(windowId, state);
      const detachChrome = chromeCtrl.attachDetachedWindow(windowId, surface, (_topic, snap) => {
        const list = snapshotsByWindow.get(windowId) ?? [];
        list.push(snap);
        snapshotsByWindow.set(windowId, list);
      });
      detachedCleanup.set(windowId, detachChrome);
      return {
        windowId,
        window: {
          isDestroyed: () => state.destroyed,
          isMinimized: () => false,
          isMaximized: () => false,
          isFullScreen: () => false,
          minimize: () => {},
          maximize: () => {},
          unmaximize: () => {},
          restore: () => {},
          show: () => {},
          focus: () => {},
          close: () => {
            if (state.destroyed) return;
            state.destroyed = true;
            detachChrome();
            onClosed();
          },
        },
        pageHost: stubPageHost(1200, 800),
        popupPool: createPopupLayerPool<object>({
          windowId,
          openerContents: {
            mainFrame: { url: "fleet-desktop://app/browser-window.html" },
            isDestroyed: () => state.destroyed,
            getZoomFactor: () => 1,
          },
          getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
          createSlotView: (slot, opts) => ({
            view: { slot },
            webContents: opts.webContents!,
            setBounds: () => {},
            setVisible: () => {},
            setBackgroundColor: () => {},
          }),
          setPopupPool: () => {},
        }),
        getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
        getZoomFactor: () => 1,
        detachBridge: () => {
          detachChrome();
        },
        closeDocument: () => {
          state.destroyed = true;
        },
      };
    },
    onSurfaceChanged: (surface) => {
      chromeCtrl.syncSurfacePresentation(surface);
    },
    onDetachedWindowClosed: (_windowId, surface) => {
      chromeCtrl.syncSurfacePresentation(surface);
    },
  });

  chromeCtrl = createOwnScreenChromeController({
    platform: "darwin",
    lang: () => "en",
    pageSlots,
    getConnectionInfo: (id) => options.connections.get(id) ?? null,
    fetchManagedConsole: options.managedFetch
      ? (connectionId, contractPath, init) => options.managedFetch!(connectionId, contractPath, init)
      : async () => new Response("{}", { status: 200 }),
    createRemoteFetch: options.remoteFetch ?? (() => (async () => new Response("{}", { status: 200 })) as typeof fetch),
    ...(options.openRemoteStreamSocket ? { openRemoteStreamSocket: options.openRemoteStreamSocket } : {}),
    getWindowMetrics: () => ({ zoom: 1, cutouts: null }),
    emitHostRequest: () => {},
    emitAttachment: () => {},
    openExternal: () => {},
    ...(options.viewerQualityStore ? { viewerQualityStore: options.viewerQualityStore } : {}),
    ...(options.onManagedSurfaceClosed ? { onManagedSurfaceClosed: options.onManagedSurfaceClosed } : {}),
    ...(options.setTimeout ? { setTimeout: options.setTimeout } : {}),
    ...(options.clearTimeout ? { clearTimeout: options.clearTimeout } : {}),
    ...(options.remoteStreamCapabilityTimeoutMs !== undefined
      ? { remoteStreamCapabilityTimeoutMs: options.remoteStreamCapabilityTimeoutMs }
      : {}),
  });

  const detachMain = chromeCtrl.attachMainWindow("main", (_topic, snap) => {
    const list = snapshotsByWindow.get("main") ?? [];
    list.push(snap);
    snapshotsByWindow.set("main", list);
  });

  return {
    pageSlots,
    chromeCtrl,
    snapshotsByWindow,
    latestFor: (windowId: string) => snapshotsByWindow.get(windowId)?.at(-1) ?? null,
    dispose: () => {
      detachMain();
      for (const cleanup of detachedCleanup.values()) cleanup();
      chromeCtrl.dispose();
      pageSlots.dispose();
    },
  };
}

describe("own-screen remote browser shell", () => {
  it("relays remote-control actions through relay fetch without managed headers and serializes input batches", async () => {
    const seen: Array<{ contractPath: string; search: string; headers: Headers; body: string }> = [];
    let releaseFirstInput!: () => void;
    let secondInputArrived = false;

    const relayHandler: DesktopRelayHandler = async (request, target) => {
      const body = request.method === "GET" ? "" : await request.text();
      seen.push({
        contractPath: target.contractPath,
        search: target.search,
        headers: new Headers(request.headers),
        body,
      });
      if (target.contractPath === "/api/v1/browser/viewer/stream") {
        return new Response("not found", { status: 404 });
      }
      if (target.contractPath === "/api/v1/browser/viewer/chrome") {
        return new Response(JSON.stringify(viewerSnapshot(true)), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (target.contractPath.includes("/events") || target.contractPath.includes("/frame")) {
        return new Promise<Response>((_resolve, reject) => {
          const abort = () => reject(new DOMException("aborted", "AbortError"));
          if (request.signal.aborted) abort();
          else request.signal.addEventListener("abort", abort, { once: true });
        });
      }
      if (target.contractPath.endsWith("/input")) {
        const parsed = JSON.parse(body) as { seq: number };
        if (parsed.seq === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstInput = resolve;
          });
        } else {
          secondInputArrived = true;
        }
      }
      return new Response("{}", { status: 200 });
    };

    const relayFetch = createRelayBackedRemoteFetch("conn-remote-1", relayHandler);
    // Direct check: managed credentials are stripped before crossing the relay handler.
    await relayFetch(`${REMOTE_ORIGIN}/api/v1/browser/objectives/global/ping`, {
      method: "POST",
      headers: {
        Authorization: "Bearer leaked-lock-token",
        "X-Fleet-Desktop-Owner": "owner-secret",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(seen[0]?.headers.get("authorization")).toBeNull();
    expect(seen[0]?.headers.get("x-fleet-desktop-owner")).toBeNull();

    const harness = createTestHarness({
      connections: new Map([
        [
          "conn-remote-1",
          {
            connectionId: "conn-remote-1",
            managed: false,
            origin: REMOTE_ORIGIN,
            serverIdentity: {
              origin: REMOTE_ORIGIN,
              host: "remote-lab.example",
              port: 44443,
              fingerprint: "AA".repeat(32),
              displayLabel: "Remote Lab",
            },
          },
        ],
      ]),
      remoteFetch: (id) => createRelayBackedRemoteFetch(id, relayHandler),
    });

    try {
      harness.pageSlots.attach(
        { connectionId: "conn-remote-1", surfaceId: "global", bounds: { x: 0, y: 0, width: 800, height: 600 } },
        PAGE_MAIN_CALLER,
      );
      await vi.waitFor(() => {
        expect(harness.latestFor("main")?.viewOnly?.control).toBe(true);
      });
      const snap = harness.latestFor("main")!;
      expect(snap.viewOnly?.passwordPrompt).toEqual({
        kind: "save-prompt",
        id: "password-tab-1",
        tabId: "tab-1",
        origin: "https://example.com",
        username: "ada",
        mode: "save",
      });
      expect(JSON.stringify(snap)).not.toContain("remote-lab.example");
      expect(JSON.stringify(snap)).not.toContain("44443");

      await harness.chromeCtrl.byActionName["chrome.navigate"](
        { surface: REMOTE_SURFACE, url: "https://example.com/next" },
        CHROME_MAIN_CALLER,
      );
      await harness.chromeCtrl.byActionName["chrome.answerPasswordPrompt"](
        { surface: REMOTE_SURFACE, decision: "save", promptId: "password-tab-1", tabId: "tab-1" },
        CHROME_MAIN_CALLER,
      );

      const navCall = seen.find((c) => c.contractPath === "/api/v1/browser/objectives/global/navigate");
      const pwCall = seen.find((c) => c.contractPath === "/api/v1/browser/objectives/global/password-action");
      expect(JSON.parse(navCall!.body)).toEqual({ url: "https://example.com/next", spaceId: "default" });
      expect(navCall!.headers.get("authorization")).toBeNull();
      expect(JSON.parse(pwCall!.body)).toEqual({ promptId: "password-tab-1", tabId: "tab-1", action: "save" });

      // Serialized remote input batches: seq=2 must wait until seq=1 finishes.
      const p1 = harness.chromeCtrl.byActionName["chrome.sendRemoteInput"](
        {
          surface: REMOTE_SURFACE,
          tabId: "tab-1",
          seq: 1,
          events: [{ kind: "mouse", type: "down", x: 10, y: 20, button: "left", modifiers: { alt: false, ctrl: false, meta: false, shift: false } }],
        },
        CHROME_MAIN_CALLER,
      );
      const p2 = harness.chromeCtrl.byActionName["chrome.sendRemoteInput"](
        {
          surface: REMOTE_SURFACE,
          tabId: "tab-1",
          seq: 2,
          events: [{ kind: "mouse", type: "up", x: 10, y: 20, button: "left", modifiers: { alt: false, ctrl: false, meta: false, shift: false } }],
        },
        CHROME_MAIN_CALLER,
      );
      await vi.waitFor(() => {
        expect(releaseFirstInput).toBeTypeOf("function");
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(secondInputArrived).toBe(false);
      releaseFirstInput();
      await Promise.all([p1, p2]);
      expect(secondInputArrived).toBe(true);
    } finally {
      harness.dispose();
    }
  });

  it("drops writes in view-only mode, allows local tab switching, and restarts frame stream on quality change", async () => {
    const requests: string[] = [];
    const savedQuality: ViewerCaptureQuality[] = [];
    const upstreamMessages: RemoteStreamPacket[] = [];
    const openedTabs: string[] = [];

    const harness = createTestHarness({
      connections: new Map([
        ["conn-remote-1", { connectionId: "conn-remote-1", managed: false, origin: REMOTE_ORIGIN }],
      ]),
      viewerQualityStore: {
        load: () => "balanced",
        save: (q) => {
          savedQuality.push(q);
        },
      },
      remoteFetch: () =>
        (async (input: string | URL | Request, init?: RequestInit) => {
          const href = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          requests.push(href);
          if (href.includes("/viewer/chrome") && !href.includes("/events")) {
            return new Response(JSON.stringify(viewerSnapshot(false)), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (href.includes("/events") || href.includes("/frame")) {
            return new Promise<Response>((_resolve, reject) => {
              const abort = () => reject(new DOMException("aborted", "AbortError"));
              if (init?.signal?.aborted) abort();
              else init?.signal?.addEventListener("abort", abort, { once: true });
            });
          }
          return new Response("{}", { status: 200 });
        }) as typeof fetch,
      openRemoteStreamSocket: async ({ targetId }) => {
        openedTabs.push(targetId);
        let open = true;
        return {
          ok: true,
          socket: {
            send(data) {
              if (!open || typeof data === "string") return false;
              const decoded = decodeRemoteStreamPacket(data);
              if (decoded.ok) upstreamMessages.push(decoded.packet);
              return true;
            },
            close() {
              open = false;
            },
            isOpen: () => open,
          },
        };
      },
    });

    try {
      harness.pageSlots.attach(
        { connectionId: "conn-remote-1", surfaceId: "global", bounds: { x: 0, y: 0, width: 800, height: 600 } },
        PAGE_MAIN_CALLER,
      );
      await vi.waitFor(() => {
        expect(harness.latestFor("main")?.chrome?.activeTabId).toBe("tab-1");
      });
      // D1 viewer must NOT subscribe with temporary empty codecs before renderer confirms capabilities.
      expect(openedTabs).toEqual([]);

      await harness.chromeCtrl.byActionName["chrome.remoteStreamControl"](
        {
          surface: REMOTE_SURFACE,
          tabId: "tab-1",
          action: "capabilities",
          capabilities: { codecs: ["h264"], jpeg: true },
        },
        CHROME_MAIN_CALLER,
      );
      await vi.waitFor(() => {
        expect(
          upstreamMessages.some(
            (pkt) =>
              pkt.kind === "control"
              && pkt.message.type === "subscribe"
              && pkt.message.targetId === "tab-1"
              && pkt.message.quality === "balanced",
          ),
        ).toBe(true);
      });
      const firstHello = upstreamMessages.find((pkt) => pkt.kind === "control" && pkt.message.type === "hello");
      const firstViewerCaps =
        firstHello?.kind === "control" && firstHello.message.type === "hello"
          ? firstHello.message.capabilities
          : { codecs: [], jpeg: true };
      expect(firstViewerCaps).toEqual({ codecs: ["h264"], jpeg: true });
      // Real hub negotiation with confirmed D1 capabilities picks H.264 on first subscribe (no JPEG lock).
      expect(
        negotiateRemoteStreamTarget(
          { codecs: ["h264"], jpeg: true },
          [{ capabilities: firstViewerCaps, quality: "balanced" }],
        ),
      ).toEqual({ mode: "h264" });
      expect(harness.latestFor("main")?.viewOnly?.control).toBeUndefined();

      // View-only drops write actions silently without hitting remote REST routes.
      await harness.chromeCtrl.byActionName["chrome.navigate"](
        { surface: REMOTE_SURFACE, url: "https://example.com/nope" },
        CHROME_MAIN_CALLER,
      );
      await harness.chromeCtrl.byActionName["chrome.setViewport"](
        { surface: REMOTE_SURFACE, preset: "responsive", width: 500, height: 850 },
        CHROME_MAIN_CALLER,
      );
      expect(requests.some((u) => u.includes("/navigate") || u.includes("/viewport"))).toBe(false);

      // Local tab switching updates viewedTabId without writing to the remote server.
      await harness.chromeCtrl.byActionName["chrome.selectTab"](
        { surface: REMOTE_SURFACE, tabId: "tab-2" },
        CHROME_MAIN_CALLER,
      );
      expect(harness.latestFor("main")?.chrome?.activeTabId).toBe("tab-2");
      expect(requests.some((u) => u.includes("/tabs/"))).toBe(false);
      await vi.waitFor(() => {
        expect(openedTabs).toContain("tab-2");
      });

      // Quality change persists preference and forwards set-quality=high on tab-2's WS.
      await harness.chromeCtrl.byActionName["chrome.setViewerQuality"](
        { surface: REMOTE_SURFACE, quality: "high" },
        CHROME_MAIN_CALLER,
      );
      await vi.waitFor(() => {
        expect(
          upstreamMessages.some(
            (pkt) =>
              pkt.kind === "control"
              && pkt.message.type === "set-quality"
              && pkt.message.targetId === "tab-2"
              && pkt.message.quality === "high",
          ),
        ).toBe(true);
      });
      expect(savedQuality).toEqual(["high"]);
    } finally {
      harness.dispose();
    }
  });

  it("subscribes to the new tab while the previous tab's socket open is pending", async () => {
    let finishFirst!: () => void;
    const firstPending = new Promise<void>((resolve) => { finishFirst = resolve; });
    const opened: string[] = [];
    const subscribed: string[] = [];
    const closed: string[] = [];
    const harness = createTestHarness({
      connections: new Map([[REMOTE_SURFACE.connectionId, { ...REMOTE_SURFACE, managed: false, origin: REMOTE_ORIGIN }]]),
      remoteFetch: () => async (input) => String(input).includes("/events")
        ? new Response(new ReadableStream(), { headers: { "Content-Type": "text/event-stream" } })
        : Response.json(viewerSnapshot(false)),
      openRemoteStreamSocket: async ({ targetId }) => {
        opened.push(targetId);
        if (targetId === "tab-1") await firstPending;
        return { ok: true, socket: {
          isOpen: () => !closed.includes(targetId),
          close: () => { closed.push(targetId); },
          send: (bytes) => {
            if (typeof bytes === "string") return false;
            const packet = decodeRemoteStreamPacket(bytes);
            if (packet.ok && packet.packet.kind === "control" && packet.packet.message.type === "subscribe") {
              subscribed.push(packet.packet.message.targetId);
            }
            return true;
          },
        } };
      },
    });
    try {
      harness.pageSlots.attach({ ...REMOTE_SURFACE, bounds: { x: 0, y: 0, width: 800, height: 600 } }, PAGE_MAIN_CALLER);
      await vi.waitFor(() => expect(harness.latestFor("main")?.chrome?.activeTabId).toBe("tab-1"));
      await harness.chromeCtrl.byActionName["chrome.remoteStreamControl"]({ surface: REMOTE_SURFACE, tabId: "tab-1", action: "capabilities", capabilities: { codecs: ["h264"], jpeg: true } }, CHROME_MAIN_CALLER);
      expect(opened).toEqual(["tab-1"]);
      await harness.chromeCtrl.byActionName["chrome.selectTab"]({ surface: REMOTE_SURFACE, tabId: "tab-2" }, CHROME_MAIN_CALLER);
      await vi.waitFor(() => expect(subscribed).toEqual(["tab-2"]));
      finishFirst();
      await vi.waitFor(() => expect(closed).toEqual(["tab-1"]));
      expect(subscribed).toEqual(["tab-2"]);
    } finally {
      finishFirst();
      harness.dispose();
    }
  });

  it("sends clearRemoteFit on surface close but not when remote control disconnects via SSE", async () => {
    const viewports: Array<Record<string, unknown>> = [];
    let pushSse: ((body: DesktopBrowserViewerSnapshot) => void) | null = null;

    const makeFetch = () =>
      (async (input: string | URL | Request, init?: RequestInit) => {
        const href = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (href.includes("/viewer/stream")) return new Response("not found", { status: 404 });
        if (href.includes("/frame")) {
          return new Promise<Response>((_resolve, reject) => {
            const abort = () => reject(new DOMException("aborted", "AbortError"));
            if (init?.signal?.aborted) abort();
            else init?.signal?.addEventListener("abort", abort, { once: true });
          });
        }
        if (href.includes("/viewer/chrome") && !href.includes("/events")) {
          return new Response(JSON.stringify(viewerSnapshot(true)), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (href.includes("/events")) {
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                pushSse = (body) => {
                  controller.enqueue(
                    new TextEncoder().encode(`event: ${DESKTOP_BROWSER_VIEWER_EVENT}\ndata: ${JSON.stringify(body)}\n\n`),
                  );
                };
              },
            }),
            { status: 200, headers: { "Content-Type": "text/event-stream" } },
          );
        }
        if (href.includes("/viewport")) {
          viewports.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        }
        return new Response("{}", { status: 200 });
      }) as typeof fetch;

    // 1. Close while controlling -> sends clearRemoteFit: true.
    const h1 = createTestHarness({
      connections: new Map([
        ["conn-remote-1", { connectionId: "conn-remote-1", managed: false, origin: REMOTE_ORIGIN }],
      ]),
      remoteFetch: makeFetch,
    });
    try {
      h1.pageSlots.attach(
        { connectionId: "conn-remote-1", surfaceId: "global", bounds: { x: 0, y: 0, width: 640, height: 480 } },
        PAGE_MAIN_CALLER,
      );
      await vi.waitFor(() => {
        expect(h1.latestFor("main")?.viewOnly?.control).toBe(true);
      });
      await h1.chromeCtrl.byActionName["chrome.setViewport"](
        { surface: REMOTE_SURFACE, preset: "responsive", width: 500, height: 850 },
        CHROME_MAIN_CALLER,
      );
      expect(viewports).toEqual([{ preset: "responsive", width: 500, height: 850, spaceId: "default" }]);

      h1.pageSlots.detach({ connectionId: "conn-remote-1", surfaceId: "global" }, PAGE_MAIN_CALLER);
      await vi.waitFor(() => {
        expect(viewports.some((v) => v.clearRemoteFit === true && v.spaceId === "default")).toBe(true);
      });
    } finally {
      h1.dispose();
    }

    // 2. Execution host disconnects via SSE -> does NOT send clearRemoteFit (server owns drop).
    viewports.length = 0;
    pushSse = null;
    const h2 = createTestHarness({
      connections: new Map([
        ["conn-remote-1", { connectionId: "conn-remote-1", managed: false, origin: REMOTE_ORIGIN }],
      ]),
      remoteFetch: makeFetch,
    });
    try {
      h2.pageSlots.attach(
        { connectionId: "conn-remote-1", surfaceId: "global", bounds: { x: 0, y: 0, width: 640, height: 480 } },
        PAGE_MAIN_CALLER,
      );
      await vi.waitFor(() => {
        expect(h2.latestFor("main")?.viewOnly?.control).toBe(true);
        expect(pushSse).not.toBeNull();
      });
      await h2.chromeCtrl.byActionName["chrome.setViewport"](
        { surface: REMOTE_SURFACE, preset: "responsive", width: 500, height: 850 },
        CHROME_MAIN_CALLER,
      );
      pushSse!(viewerSnapshot(false, "manager_disconnected"));
      await vi.waitFor(() => {
        expect(h2.latestFor("main")?.viewOnly?.status).toBe("manager_disconnected");
      });
      expect(viewports.filter((v) => v.clearRemoteFit === true)).toHaveLength(0);
    } finally {
      h2.dispose();
    }
  });

  it("drives detached remote browser windows on the same controller and enforces cross-window 403 on /chrome-frames", async () => {
    const sampleJpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
    const encodedState = encodeRemoteStreamPacket({
      kind: "control",
      message: {
        type: "stream-state",
        channel: "browser",
        targetId: "tab-1",
        streamEpoch: 1,
        mode: "jpeg",
        status: "fallback",
        reason: "viewer-fallback",
      },
    });
    const encodedFrame = encodeRemoteStreamPacket({
      kind: "jpeg",
      header: {
        channel: "browser",
        targetId: "tab-1",
        streamEpoch: 1,
        seq: 1,
        capturedAtMs: Date.now(),
        width: 320,
        height: 200,
        cssWidth: 320,
        cssHeight: 200,
      },
      data: sampleJpeg,
    });
    const sentUpstream: RemoteStreamPacket[] = [];

    const harness = createTestHarness({
      connections: new Map([
        ["conn-remote-1", { connectionId: "conn-remote-1", managed: false, origin: REMOTE_ORIGIN }],
        ["home", { connectionId: "home", managed: true, origin: "http://127.0.0.1:41234" }],
      ]),
      remoteFetch: () =>
        (async (input: string | URL | Request, init?: RequestInit) => {
          const href = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (href.includes("/viewer/chrome") && !href.includes("/events")) {
            return new Response(JSON.stringify(viewerSnapshot(false)), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          return new Promise<Response>((_resolve, reject) => {
            const abort = () => reject(new DOMException("aborted", "AbortError"));
            if (init?.signal?.aborted) abort();
            else init?.signal?.addEventListener("abort", abort, { once: true });
          });
        }) as typeof fetch,
      openRemoteStreamSocket: async ({ targetId, onMessage }) => {
        let open = true;
        queueMicrotask(() => {
          if (!open || targetId !== "tab-1") return;
          onMessage(encodedState);
          onMessage(encodedFrame);
        });
        return {
          ok: true,
          socket: {
            send(data) {
              if (!open || typeof data === "string") return false;
              const decoded = decodeRemoteStreamPacket(data);
              if (decoded.ok) sentUpstream.push(decoded.packet);
              return true;
            },
            close() {
              open = false;
            },
            isOpen: () => open,
          },
        };
      },
    });

    try {
      harness.pageSlots.attach(
        { connectionId: "conn-remote-1", surfaceId: "global", bounds: { x: 0, y: 0, width: 800, height: 600 } },
        PAGE_MAIN_CALLER,
      );
      await vi.waitFor(() => {
        expect(harness.latestFor("main")?.chrome?.activeTabId).toBe("tab-1");
      });

      // Detach remote surface -> detached window receives mode:"window" snapshot.
      await harness.chromeCtrl.byActionName["chrome.detach"]({ surface: REMOTE_SURFACE }, CHROME_MAIN_CALLER);
      const detachedWinId = harness.pageSlots.getSurfaceWindowId(REMOTE_SURFACE);
      expect(detachedWinId).toBeTruthy();
      expect(detachedWinId).not.toBe("main");
      await vi.waitFor(() => {
        expect(harness.latestFor(detachedWinId!)?.mode).toBe("window");
        expect(harness.latestFor(detachedWinId!)?.viewOnly?.status).toBe("connected");
      });

      const detCaller = { kind: "detached-window" as const, windowId: detachedWinId!, surface: REMOTE_SURFACE };
      // Confirm D1 viewer capabilities from the detached window before issuing stream controls.
      await harness.chromeCtrl.byActionName["chrome.remoteStreamControl"](
        {
          surface: REMOTE_SURFACE,
          tabId: "tab-1",
          action: "capabilities",
          capabilities: { codecs: ["h264"], jpeg: true },
        },
        detCaller,
      );
      await vi.waitFor(() => {
        expect(
          sentUpstream.some(
            (pkt) => pkt.kind === "control" && pkt.message.type === "subscribe" && pkt.message.targetId === "tab-1",
          ),
        ).toBe(true);
      });
      // Enum control forwards request-keyframe on the allowed active tab only (ignores other tabs).
      await harness.chromeCtrl.byActionName["chrome.remoteStreamControl"](
        { surface: REMOTE_SURFACE, tabId: "tab-1", action: "request-keyframe", reason: "decoder-recovery" },
        detCaller,
      );
      await harness.chromeCtrl.byActionName["chrome.remoteStreamControl"](
        { surface: REMOTE_SURFACE, tabId: "tab-2", action: "request-keyframe", reason: "decoder-recovery" },
        detCaller,
      );
      expect(
        sentUpstream.some(
          (pkt) =>
            pkt.kind === "control"
            && pkt.message.type === "request-keyframe"
            && pkt.message.targetId === "tab-1",
        ),
      ).toBe(true);
      expect(
        sentUpstream.some(
          (pkt) =>
            pkt.kind === "control"
            && pkt.message.type === "request-keyframe"
            && pkt.message.targetId === "tab-2",
        ),
      ).toBe(false);

      // Issue ticket for detached window; detached session succeeds (200), main session gets 403!
      const ticket = (await harness.chromeCtrl.byActionName["chrome.openRemoteFrames"](
        { surface: REMOTE_SURFACE, tabId: "tab-1" },
        detCaller,
      )) as { readonly ticket: string };
      expect(ticket?.ticket).toBeTruthy();
      // Requesting a ticket for a non-active tab is rejected (null).
      expect(
        await harness.chromeCtrl.byActionName["chrome.openRemoteFrames"](
          { surface: REMOTE_SURFACE, tabId: "tab-2" },
          detCaller,
        ),
      ).toBeNull();

      const url = `fleet-desktop://app/chrome-frames/conn-remote-1/global?tabId=tab-1&ticket=${encodeURIComponent(ticket.ticket)}`;
      const crossWinResp = harness.chromeCtrl.handleChromeFramesRequest(new Request(url), {
        allowedWindowId: "main",
      });
      expect(crossWinResp.status).toBe(403);

      // Fresh ticket for detached session returns D1 FRS1 binary stream (200).
      const ticket2 = (await harness.chromeCtrl.byActionName["chrome.openRemoteFrames"](
        { surface: REMOTE_SURFACE, tabId: "tab-1" },
        detCaller,
      )) as { readonly ticket: string };
      const okUrl = `fleet-desktop://app/chrome-frames/conn-remote-1/global?tabId=tab-1&ticket=${encodeURIComponent(ticket2.ticket)}`;
      const okResp = harness.chromeCtrl.handleChromeFramesRequest(new Request(okUrl), {
        disallowedWindowId: "main",
      });
      expect(okResp.status).toBe(200);
      expect(okResp.headers.get("content-type")).toBe(CHROME_REMOTE_STREAM_CONTENT_TYPE);
      const reader = okResp.body!.getReader();
      const first = await reader.read();
      const second = await reader.read();
      await reader.cancel();
      expect(first.value?.byteLength).toBeGreaterThanOrEqual(REMOTE_STREAM_ENVELOPE_HEADER_BYTES);
      expect(second.value?.byteLength).toBeGreaterThanOrEqual(REMOTE_STREAM_ENVELOPE_HEADER_BYTES + sampleJpeg.byteLength);
      const decodedFirst = decodeRemoteStreamPacket(first.value!);
      const decodedSecond = decodeRemoteStreamPacket(second.value!);
      expect(decodedFirst.ok && decodedFirst.packet.kind === "control" && decodedFirst.packet.message.type).toBe("stream-state");
      expect(decodedSecond.ok && decodedSecond.packet.kind).toBe("jpeg");
      expect(
        sentUpstream.some(
          (pkt) =>
            pkt.kind === "control"
            && pkt.message.type === "hello"
            && pkt.message.version === REMOTE_STREAM_PROTOCOL_VERSION,
        ),
      ).toBe(true);
    } finally {
      harness.dispose();
    }
  });

  it("synchronizes managed server surface leases across attach, detach, and close", async () => {
    const leaseCalls: Array<{ path: string; body: unknown }> = [];
    const closedLeases: Array<{ surface: ChromeSurfaceRef; leaseId: string }> = [];

    const harness = createTestHarness({
      connections: new Map([
        ["home", { connectionId: "home", managed: true, origin: "http://127.0.0.1:41234" }],
      ]),
      managedFetch: async (_connId, contractPath, init) => {
        leaseCalls.push({ path: contractPath, body: init?.body });
        if (contractPath.endsWith("/surface")) {
          return new Response(
            JSON.stringify({ surface: { id: "lease-home-1", browserId: "global", mode: "pane" } }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("{}", { status: 200 });
      },
      onManagedSurfaceClosed: (surface, leaseId) => {
        closedLeases.push({ surface, leaseId });
      },
    });

    try {
      harness.pageSlots.attach(
        { connectionId: "home", surfaceId: "global", bounds: { x: 0, y: 0, width: 640, height: 480 } },
        PAGE_MAIN_CALLER,
      );
      await vi.waitFor(() => {
        expect(leaseCalls).toContainEqual({
          path: "/api/v1/browser/objectives/global/surface",
          body: { action: "open", mode: "pane" },
        });
      });

      await harness.chromeCtrl.byActionName["chrome.detach"]({ surface: MANAGED_SURFACE }, CHROME_MAIN_CALLER);
      await vi.waitFor(() => {
        expect(leaseCalls).toContainEqual({
          path: "/api/v1/browser/objectives/global/surface",
          body: { action: "mode", id: "lease-home-1", mode: "window" },
        });
      });

      harness.pageSlots.closeWindow({ connectionId: "home", surfaceId: "global" }, PAGE_MAIN_CALLER);
      await vi.waitFor(() => {
        expect(leaseCalls).toContainEqual({
          path: "/api/v1/browser/objectives/global/surface",
          body: { action: "close", id: "lease-home-1" },
        });
      });
      expect(closedLeases).toEqual([{ surface: MANAGED_SURFACE, leaseId: "lease-home-1" }]);
    } finally {
      harness.dispose();
    }
  });

  it("D1 viewer falls back to JPEG subscribe after capability wait timeout and cancels pending timer on dispose", async () => {
    const runD1TimeoutCase = async (disposeBeforeTimeout: boolean) => {
      const timers: Array<{ readonly id: number; readonly delayMs: number; readonly cb: () => void; cancelled: boolean }> = [];
      let nextId = 1;
      const openedTabs: string[] = [];
      const sentUpstream: RemoteStreamPacket[] = [];

      const harness = createTestHarness({
        connections: new Map([
          ["conn-remote-1", { connectionId: "conn-remote-1", managed: false, origin: REMOTE_ORIGIN }],
        ]),
        remoteStreamCapabilityTimeoutMs: 1_500,
        setTimeout: (cb, delayMs) => {
          const entry = { id: nextId++, delayMs, cb, cancelled: false };
          timers.push(entry);
          return entry.id;
        },
        clearTimeout: (handle) => {
          const found = timers.find((t) => t.id === handle);
          if (found) found.cancelled = true;
        },
        remoteFetch: () =>
          (async (input: string | URL | Request, init?: RequestInit) => {
            const href = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
            if (href.includes("/viewer/chrome") && !href.includes("/events")) {
              return new Response(JSON.stringify(viewerSnapshot(false)), {
                status: 200,
                headers: { "Content-Type": "application/json" },
              });
            }
            return new Promise<Response>((_resolve, reject) => {
              const abort = () => reject(new DOMException("aborted", "AbortError"));
              if (init?.signal?.aborted) abort();
              else init?.signal?.addEventListener("abort", abort, { once: true });
            });
          }) as typeof fetch,
        openRemoteStreamSocket: async ({ targetId }) => {
          openedTabs.push(targetId);
          let open = true;
          return {
            ok: true,
            socket: {
              send(data) {
                if (!open || typeof data === "string") return false;
                const decoded = decodeRemoteStreamPacket(data);
                if (decoded.ok) sentUpstream.push(decoded.packet);
                return true;
              },
              close() {
                open = false;
              },
              isOpen: () => open,
            },
          };
        },
      });

      try {
        harness.pageSlots.attach(
          { connectionId: "conn-remote-1", surfaceId: "global", bounds: { x: 0, y: 0, width: 800, height: 600 } },
          PAGE_MAIN_CALLER,
        );
        await vi.waitFor(() => {
          expect(harness.latestFor("main")?.chrome?.activeTabId).toBe("tab-1");
          expect(timers.filter((t) => !t.cancelled && t.delayMs === 1_500)).toHaveLength(1);
        });
        expect(openedTabs).toEqual([]);
        const capTimer = timers.find((t) => !t.cancelled && t.delayMs === 1_500)!;

        if (disposeBeforeTimeout) {
          harness.dispose();
          expect(capTimer.cancelled).toBe(true);
          capTimer.cb();
          expect(openedTabs).toEqual([]);
          return { openedTabs, sentUpstream };
        }

        capTimer.cb();
        await vi.waitFor(() => {
          expect(openedTabs).toEqual(["tab-1"]);
          expect(sentUpstream.some((p) => p.kind === "control" && p.message.type === "subscribe")).toBe(true);
        });
        return { openedTabs, sentUpstream };
      } finally {
        harness.dispose();
      }
    };

    const timedOut = await runD1TimeoutCase(false);
    const fallbackHello = timedOut.sentUpstream.find((p) => p.kind === "control" && p.message.type === "hello");
    expect(fallbackHello?.kind === "control" && fallbackHello.message.type === "hello" ? fallbackHello.message.capabilities : null).toEqual({
      codecs: [],
      jpeg: true,
      maxWidth: 1920,
      maxHeight: 1080,
    });

    const disposedEarly = await runD1TimeoutCase(true);
    expect(disposedEarly.openedTabs).toEqual([]);
    expect(disposedEarly.sentUpstream).toHaveLength(0);
  });
});
