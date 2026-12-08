// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CompanionChatHandle, CompanionChatOptions, CompanionChatTarget } from "@fleet-console/screen/companion-chat";

import {
  COMPANION_CHAT_REQUIRED_METHODS,
  COMPANION_CHAT_REQUIRED_TOPICS,
  createCompanionHomeRelayTransport,
  createMemoryCompanionChatBridge,
  mountDesktopCompanionChat,
  resolveCompanionChatBridge,
  type CompanionChatBootstrapData,
} from "./companion-chat-entry.js";
import themeBootSource from "./public/theme-boot.js?raw";

const COMMODORE_A = "11111111-1111-4111-8111-111111111111";
const COMMODORE_B = "22222222-2222-4222-8222-222222222222";

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).fleetDesktop;
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("lang");
  document.documentElement.removeAttribute("data-view-mode");
  document.body.innerHTML = "";
});

describe("Desktop Companion chat entry (companion-chat.html)", () => {
  it("paints theme and locale synchronously via theme-boot.js and resolves least-privilege preload without connections/shell domains", async () => {
    const fake = createMemoryCompanionChatBridge({
      locale: "ko",
      theme: "light",
      homeConnectionId: "home",
      open: true,
      commodoreId: COMMODORE_A,
      displayLabel: "보리",
    });
    (window as unknown as Record<string, unknown>).fleetDesktop = fake.bridge;

    new Function(themeBootSource)();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(document.documentElement.getAttribute("lang")).toBe("ko");
    expect(document.documentElement.getAttribute("data-view-mode")).toBe("desktop");

    // Preload surface contains ONLY bootstrap, companion, and on (no connections or shell domains).
    expect(Object.keys(fake.bridge).sort()).toEqual(["bootstrap", "companion", "on"]);

    const resolved = resolveCompanionChatBridge();
    expect(resolved.mode).toBe("preload");
    expect(resolved.missingMethods).toEqual([]);
    expect(resolved.missingTopics).toEqual([]);
    expect(resolved.bridge.bootstrap.document).toBe("companion-chat");
    expect(resolved.bridge.bootstrap.homeConnectionId).toBe("home");
    expect(resolved.bridge.bootstrap.commodoreId).toBe(COMMODORE_A);

    // Partial/malformed preload NEVER falls back to an in-memory fake.
    const partial = resolveCompanionChatBridge({
      fleetDesktop: {
        bootstrap: fake.bridge.bootstrap,
      },
    });
    expect(partial.mode).toBe("preload");
    expect(partial.missingMethods).toEqual([...COMPANION_CHAT_REQUIRED_METHODS]);
    expect(partial.missingTopics).toEqual([...COMPANION_CHAT_REQUIRED_TOPICS]);
    await expect(partial.bridge.companion.closeChat()).rejects.toThrow("bridge_rejected:unknown_action");
  });

  it("routes HTTP and SSE directly over /s/<homeConnectionId>/api/v1/... with zero IPC and blocks invalid paths", async () => {
    const requestedUrls: string[] = [];
    const encoder = new TextEncoder();

    const mockFetch = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);

      if (url === "/s/home/api/v1/commodore/state") {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "/s/home/api/v1/relay-fail") {
        return new Response("Bad Gateway", {
          status: 502,
          headers: { "X-Fleet-Relay-Error": "unreachable" },
        });
      }
      if (url === "/s/home/api/v1/objectives/events") {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(": keepalive\n\nevent: commodore\n"));
            controller.enqueue(encoder.encode('data: {"op":"live","commodoreId":"111"}\n\n'));
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof globalThis.fetch;

    const handle = createCompanionHomeRelayTransport("home", {
      fetch: mockFetch,
      targetWindow: null,
    });

    try {
      const res = await handle.transport.request("/api/v1/commodore/state", { method: "POST" });
      expect(res.status).toBe(200);
      expect(requestedUrls[0]).toBe("/s/home/api/v1/commodore/state");

      expect(handle.transport.mediaUrl("/api/v1/commodore/attachment?id=1")).toBe(
        "/s/home/api/v1/commodore/attachment?id=1",
      );

      await expect(handle.transport.request("/etc/passwd")).rejects.toThrow("Invalid contract path");
      await expect(handle.transport.request("/api/v1/relay-fail")).rejects.toThrow("Companion home relay: unreachable");
      await expect(handle.transport.openSocket("chat", { objectiveId: "x" })).rejects.toThrow(
        "companion_chat_sockets_disabled",
      );

      // Verify SSE frame parsing over /s/home/api/v1/objectives/events.
      const received: string[] = [];
      const sse = handle.transport.openEvents("/api/v1/objectives/events");
      await new Promise<void>((resolve) => {
        sse.on("commodore", (data) => {
          received.push(data);
          resolve();
        });
      });
      expect(received).toEqual(['{"op":"live","commodoreId":"111"}']);
      sse.close();
    } finally {
      handle.dispose();
    }
  });

  it("recovers initial target from bootstrap, forwards subsequent events, enforces homeConnectionId, and wires close/openMainWindow", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);

    const bootstrapOverrides: Partial<CompanionChatBootstrapData> = {
      homeConnectionId: "home",
      open: true,
      commodoreId: COMMODORE_A,
      displayLabel: "Alpha",
      theme: "dark",
      locale: "en",
      anchor: { x: 240, y: 180 },
    };
    const fake = createMemoryCompanionChatBridge(bootstrapOverrides);

    const captured: { options: CompanionChatOptions | null; openExternal: ((url: string) => void) | null } = {
      options: null,
      openExternal: null,
    };
    const targetUpdates: CompanionChatTarget[] = [];
    const themeUpdates: Array<"dark" | "light"> = [];
    const localeUpdates: string[] = [];
    let unmounted = false;

    const mockMount = vi.fn(
      (_el: HTMLElement, slots: { readonly shell: { readonly openExternal: (url: string) => void } }, options: CompanionChatOptions): CompanionChatHandle => {
        expect(slots).toBeTruthy();
        captured.options = options;
        captured.openExternal = slots.shell.openExternal;
        return {
          setTarget: (next) => { targetUpdates.push(next); },
          setTheme: (theme) => { themeUpdates.push(theme); },
          setLocale: (locale) => { localeUpdates.push(locale); },
          unmount: () => { unmounted = true; },
        };
      },
    );

    const handle = mountDesktopCompanionChat(root, fake.bridge, {
      mountCompanionChat: mockMount,
      fetch: vi.fn(async () => new Response("{}", { status: 503 })) as unknown as typeof globalThis.fetch,
      targetWindow: null,
    });

    // V1: initial bootstrap theme is applied synchronously to documentElement.
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");

    // Initial selection is recovered from bootstrap even before any companionChatTargetChanged arrives.
    expect(captured.options?.initialTarget).toEqual({
      open: true,
      commodoreId: COMMODORE_A,
      displayLabel: "Alpha",
      anchor: { x: 240, y: 180 },
    });
    expect(captured.options?.initialTheme).toBe("dark");
    expect(captured.options?.initialLocale).toBe("en");

    // Non-home connectionId target events are rejected (strict homeConnectionId-only boundary).
    fake.emitTargetChanged({
      open: true,
      commodoreId: COMMODORE_B,
      connectionId: "remote-server-99",
      displayLabel: "Remote Beta",
    });
    expect(targetUpdates).toEqual([]);

    // Valid home target change updates the mounted screen.
    fake.emitTargetChanged({
      open: true,
      commodoreId: COMMODORE_B,
      connectionId: "home",
      displayLabel: "Beta",
      anchor: { x: 400, y: 220 },
    });
    expect(targetUpdates).toEqual([
      {
        open: true,
        commodoreId: COMMODORE_B,
        connectionId: "home",
        displayLabel: "Beta",
        anchor: { x: 400, y: 220 },
      },
    ]);

    fake.emitThemeChanged("light");
    fake.emitLocaleChanged("ko");
    expect(themeUpdates).toEqual(["light"]);
    expect(localeUpdates).toEqual(["ko"]);
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");

    // Close, optional openMainWindow, openExternal, and selectCommodore delegate to companion IPC.
    captured.options?.onClose();
    captured.options?.onOpenMainWindow?.(COMMODORE_B);
    captured.openExternal?.("https://example.com/pr/1");
    captured.options?.onSelectCommodore?.(COMMODORE_B, "Beta");
    expect(fake.closeCalls).toBe(1);
    expect(fake.openMainWindowCalls).toEqual([{ commodoreId: COMMODORE_B }]);
    expect(fake.openExternalCalls).toEqual([{ url: "https://example.com/pr/1" }]);
    expect(fake.selectCommodoreCalls).toEqual([{ commodoreId: COMMODORE_B, displayLabel: "Beta" }]);

    handle.unmount();
    expect(unmounted).toBe(true);
  });

  it("maintains dynamic multi-connection slots (Home + Remote + WSL), enforces allowlist, and forwards connectionId/openAsk/cycleAttention", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);

    const fake = createMemoryCompanionChatBridge({
      homeConnectionId: "home",
      connections: [
        { id: "home", kind: "home", label: "macOS local" },
        { id: "wsl-ubuntu", kind: "wsl", label: "Ubuntu" },
      ],
      open: true,
      commodoreId: COMMODORE_A,
      connectionId: "wsl-ubuntu",
      displayLabel: "WSL Alpha",
      openAsk: true,
    });

    const captured: {
      slots: { readonly connections: { readonly all: { get(): readonly { readonly id: string }[] } } } | null;
      options: CompanionChatOptions | null;
    } = { slots: null, options: null };
    const targetUpdates: CompanionChatTarget[] = [];
    const metaUpdates: Array<Record<string, unknown>> = [];

    const mockMount = vi.fn(
      (_el: HTMLElement, slots: { readonly connections: { readonly all: { get(): readonly { readonly id: string }[] } } }, options: CompanionChatOptions): CompanionChatHandle => {
        captured.slots = slots;
        captured.options = options;
        return {
          setTarget: (next) => { targetUpdates.push(next); },
          setTheme: () => undefined,
          setLocale: () => undefined,
          setConnectionMeta: (meta) => { metaUpdates.push(meta); },
          unmount: () => undefined,
        };
      },
    );

    const handle = mountDesktopCompanionChat(root, fake.bridge, {
      mountCompanionChat: mockMount,
      fetch: vi.fn(async () => new Response("{}", { status: 503 })) as unknown as typeof globalThis.fetch,
      targetWindow: null,
    });

    expect(captured.slots?.connections.all.get().map((c) => c.id)).toEqual(["home", "wsl-ubuntu"]);
    expect(captured.options?.initialTarget).toEqual({
      open: true,
      commodoreId: COMMODORE_A,
      connectionId: "wsl-ubuntu",
      displayLabel: "WSL Alpha",
      anchor: null,
      openAsk: true,
    });
    expect(captured.options?.platform).toBe("darwin");
    expect(captured.options?.connectionMetaById).toEqual({
      home: { kind: "home", label: "This computer" },
      "wsl-ubuntu": { kind: "wsl", label: "Ubuntu" },
    });

    // Unapproved connectionId is still rejected.
    fake.emitTargetChanged({
      open: true,
      commodoreId: COMMODORE_B,
      connectionId: "unapproved-remote",
      displayLabel: "Blocked",
    });
    expect(targetUpdates).toEqual([]);

    // Dynamic stateChanged adds a newly approved remote connection and updates metadata.
    fake.emitStateChanged({
      homeConnectionId: "home",
      connections: [
        { id: "home", kind: "home", label: "macOS local" },
        { id: "wsl-ubuntu", kind: "wsl", label: "Ubuntu" },
        { id: "remote-lab", kind: "remote", label: "Lab Server" },
      ],
    });
    expect(captured.slots?.connections.all.get().map((c) => c.id)).toEqual(["home", "wsl-ubuntu", "remote-lab"]);
    expect(metaUpdates).toHaveLength(1);

    // Target change to newly approved remote server with openAsk=true is accepted.
    fake.emitTargetChanged({
      open: true,
      commodoreId: COMMODORE_B,
      connectionId: "remote-lab",
      displayLabel: "Lab Beta",
      openAsk: true,
    });
    expect(targetUpdates).toEqual([
      {
        open: true,
        commodoreId: COMMODORE_B,
        connectionId: "remote-lab",
        displayLabel: "Lab Beta",
        anchor: null,
        openAsk: true,
      },
    ]);

    // Callbacks forward connectionId and cycleAttention to bridge IPC.
    captured.options?.onSelectCommodore?.(COMMODORE_B, "Lab Beta", "remote-lab");
    captured.options?.onOpenMainWindow?.(COMMODORE_B, "obj-1", "remote-lab");
    // The Settings card's 「Add in Models」 asks the main window for the Models page (pool tab) on that connection.
    captured.options?.onOpenMainWindow?.(null, null, "remote-lab", { surface: "models", section: "pool" });
    captured.options?.onCycleAttention?.();
    expect(fake.selectCommodoreCalls).toEqual([
      { commodoreId: COMMODORE_B, connectionId: "remote-lab", displayLabel: "Lab Beta" },
    ]);
    expect(fake.openMainWindowCalls).toEqual([
      { connectionId: "remote-lab", commodoreId: COMMODORE_B, objectiveId: "obj-1" },
      { connectionId: "remote-lab", surface: "models", section: "pool" },
    ]);
    expect(fake.cycleAttentionCalls).toBe(1);

    // Phase 4: openMode ("objectives", "approvals", "queue" even without commodoreId) and openAttentionQueue forward cleanly.
    fake.emitTargetChanged({
      open: true,
      commodoreId: COMMODORE_B,
      connectionId: "remote-lab",
      displayLabel: "Lab Beta",
      openMode: "objectives",
    });
    fake.emitTargetChanged({
      open: true,
      commodoreId: null,
      openMode: "queue",
    });
    expect(targetUpdates.slice(-2)).toEqual([
      {
        open: true,
        commodoreId: COMMODORE_B,
        connectionId: "remote-lab",
        displayLabel: "Lab Beta",
        anchor: null,
        openMode: "objectives",
      },
      {
        open: true,
        commodoreId: null,
        displayLabel: null,
        anchor: null,
        openMode: "queue",
      },
    ]);
    captured.options?.onOpenAttentionQueue?.();
    expect(fake.openAttentionQueueCalls).toBe(1);
    captured.options?.onMarkTaskforceSeen?.({ connectionId: "remote-lab", taskforceId: "tf-1", seenSeq: 4 });
    expect(fake.markTaskforceSeenCalls).toEqual([{ connectionId: "remote-lab", taskforceId: "tf-1", seenSeq: 4 }]);

    // Phase 5: openMode === "taskforce" forwards even with commodoreId === null, and locale en->ko re-localizes default home label.
    fake.emitTargetChanged({
      open: true,
      commodoreId: null,
      openMode: "taskforce",
    });
    expect(targetUpdates.at(-1)).toEqual({
      open: true,
      commodoreId: null,
      displayLabel: null,
      anchor: null,
      openMode: "taskforce",
    });

    const metaCountBeforeLocale = metaUpdates.length;
    fake.emitLocaleChanged("ko");
    expect(metaUpdates.length).toBe(metaCountBeforeLocale + 1);
    expect(metaUpdates.at(-1)?.home).toEqual({ kind: "home", label: "이 컴퓨터" });

    handle.setLocale("en");
    expect(metaUpdates.at(-1)?.home).toEqual({ kind: "home", label: "This computer" });

    handle.unmount();
  });

  it("unifies win32 home label to '이 컴퓨터' / 'This computer' and allows cold taskforce bootstrap", () => {
    const root = document.createElement("div");
    const fake = createMemoryCompanionChatBridge({
      platform: "win32",
      locale: "en",
      open: true,
      commodoreId: null,
      openMode: "taskforce",
      homeConnectionId: "home",
      connections: [{ id: "home", kind: "home", label: "Windows native" }],
    });

    const captured: {
      options: CompanionChatOptions | null;
    } = { options: null };
    const metaUpdates: Array<Readonly<Record<string, unknown>>> = [];
    const mockMount = vi.fn(
      (_root: HTMLElement, _slots: unknown, options: CompanionChatOptions): CompanionChatHandle => {
        captured.options = options;
        return {
          setTarget: () => undefined,
          setTheme: () => undefined,
          setLocale: () => undefined,
          setConnectionMeta: (meta) => { metaUpdates.push(meta); },
          unmount: () => undefined,
        };
      },
    );

    const handle = mountDesktopCompanionChat(root, fake.bridge, {
      mountCompanionChat: mockMount,
      fetch: vi.fn(async () => new Response("{}", { status: 503 })) as unknown as typeof globalThis.fetch,
      targetWindow: null,
    });

    expect(captured.options?.initialTarget.open).toBe(true);
    expect(captured.options?.initialTarget.openMode).toBe("taskforce");
    expect(captured.options?.connectionMetaById?.home).toEqual({ kind: "home", label: "This computer" });

    fake.emitLocaleChanged("ko");
    expect(metaUpdates.at(-1)?.home).toEqual({ kind: "home", label: "이 컴퓨터" });

    handle.unmount();
  });
});
