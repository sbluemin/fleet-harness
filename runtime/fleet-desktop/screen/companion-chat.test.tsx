// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CompanionChatHandle, CompanionChatTarget, ScreenSlots, ScreenWindowHost } from "@fleet-console/screen/slots";
import { ADMIRAL_TALK_AWAY } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";

import {
  COMPANION_CHAT_REQUIRED_METHODS,
  COMPANION_CHAT_REQUIRED_TOPICS,
  createCompanionHomeRelayTransport,
  createMemoryCompanionChatBridge,
  mountDesktopCompanionChat,
  resolveCompanionChatBridge,
  type CompanionChatBootstrapData,
} from "./companion-chat-entry.js";
import { createScreenPreloadApi } from "../preload/api.js";
import themeBootSource from "./public/theme-boot.js?raw";

const CHAT = { ...ADMIRAL_TALK_AWAY, form: "chat" } as const;
const CHAT_ASK = { ...CHAT, openAsk: true } as const;
const CARD = { x: 28, y: 22, width: 460, height: 620 } as const;
const MOVED_CARD = { x: 28, y: 60, width: 530, height: 485 } as const;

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
      talk: CHAT,
      connectionId: "home",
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
    expect(resolved.bridge.bootstrap.connectionId).toBe("home");

    // Partial/malformed preload NEVER falls back to an in-memory fake.
    const partial = resolveCompanionChatBridge({
      fleetDesktop: {
        bootstrap: fake.bridge.bootstrap,
      },
    });
    expect(partial.mode).toBe("preload");
    expect(partial.missingMethods).toEqual([...COMPANION_CHAT_REQUIRED_METHODS]);
    expect(partial.missingTopics).toEqual([...COMPANION_CHAT_REQUIRED_TOPICS]);
    await expect(partial.bridge.companion.talk({ event: { type: "close" } })).rejects.toThrow("bridge_rejected:unknown_action");
  });

  it("routes HTTP directly over /s/<homeConnectionId>/api/v1/... with zero IPC and blocks invalid paths", async () => {
    const requestedUrls: string[] = [];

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
      await expect(handle.transport.openSocket("remote-stream", {})).rejects.toThrow(
        "companion_chat_socket_refused",
      );
      await expect(handle.transport.openSocket("events", {})).rejects.toThrow(
        "companion_chat_sockets_disabled",
      );
    } finally {
      handle.dispose();
    }

    // Verify receive-only `events` WebSocket relay when a socket byte transport is attached.
    const socketHandlers: { onMessage: ((data: string | ArrayBuffer, byteLength: number) => void) | null } = {
      onMessage: null,
    };
    const openedKinds: string[] = [];
    const ackedBytes: number[] = [];
    let closedCount = 0;
    const wsHandle = createCompanionHomeRelayTransport("home", {
      fetch: mockFetch,
      targetWindow: null,
      socketByteTransport: {
        async open(connectionId, kind, fields, handlers) {
          openedKinds.push(`${connectionId}:${kind}:${JSON.stringify(fields)}`);
          socketHandlers.onMessage = handlers.onMessage;
          return {
            ok: true,
            handle: {
              grant: {},
              send() {},
              ack(bytes) { ackedBytes.push(bytes); },
              close() { closedCount += 1; },
              dispose() {},
            },
          };
        },
      },
    });
    try {
      const opened = await wsHandle.transport.openSocket("events", {});
      expect(openedKinds).toEqual(['home:events:{}']);
      const received: string[] = [];
      opened.socket.onmessage = (ev) => received.push(String(ev.data));
      const frame = JSON.stringify({ event: "commodore", data: { op: "live", commodoreId: "111" } });
      socketHandlers.onMessage?.(frame, frame.length);
      expect(received).toEqual([frame]);
      expect(ackedBytes.reduce((sum, n) => sum + n, 0)).toBe(frame.length);
      opened.socket.close(1000, "done");
      expect(closedCount).toBe(1);

      // A Commander's conversation in this window listens to that one goal.
      await wsHandle.transport.openSocket("chat", { objectiveId: "x" });
      expect(openedKinds.at(-1)).toBe('home:chat:{"objectiveId":"x"}');
      await expect(wsHandle.transport.openSocket("chat", {})).rejects.toThrow("companion_chat_socket_refused");
    } finally {
      wsHandle.dispose();
    }
  });

  it("recovers initial target from bootstrap, forwards subsequent events, enforces homeConnectionId, and wires close and external links", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);

    const bootstrapOverrides: Partial<CompanionChatBootstrapData> = {
      homeConnectionId: "home",
      talk: CHAT,
      connectionId: "home",
      card: CARD,
      theme: "dark",
      locale: "en",
    };
    const fake = createMemoryCompanionChatBridge(bootstrapOverrides);

    const captured: { options: ScreenWindowHost | null; openExternal: ((url: string) => void) | null } = {
      options: null,
      openExternal: null,
    };
    const targetUpdates: CompanionChatTarget[] = [];
    const themeUpdates: Array<"dark" | "light"> = [];
    const localeUpdates: string[] = [];
    let unmounted = false;

    const mockMount = vi.fn(
      (_el: HTMLElement, slots: { readonly shell: { readonly openExternal: (url: string) => void } }, options: ScreenWindowHost): CompanionChatHandle => {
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
      mountScreen: mockMount,
      fetch: vi.fn(async () => new Response("{}", { status: 503 })) as unknown as typeof globalThis.fetch,
      targetWindow: null,
    });

    // V1: initial bootstrap theme is applied synchronously to documentElement.
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");

    // Initial selection is recovered from bootstrap even before any companionChatTargetChanged arrives.
    expect(captured.options?.initialTarget).toEqual({ talk: CHAT, connectionId: "home", card: CARD });
    expect(captured.options?.initialTheme).toBe("dark");
    expect(captured.options?.initialLocale).toBe("en");

    // Non-home connectionId target events are rejected (strict homeConnectionId-only boundary).
    fake.emitTargetChanged({ talk: CHAT, connectionId: "remote-server-99", card: MOVED_CARD });
    expect(targetUpdates).toEqual([]);

    // Valid home target change updates the mounted screen.
    fake.emitTargetChanged({ talk: CHAT_ASK, connectionId: "home", card: MOVED_CARD });
    expect(targetUpdates).toEqual([{ talk: CHAT_ASK, connectionId: "home", card: MOVED_CARD }]);

    fake.emitThemeChanged("light");
    fake.emitLocaleChanged("ko");
    expect(themeUpdates).toEqual(["light"]);
    expect(localeUpdates).toEqual(["ko"]);
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");

    // Close and openExternal delegate to companion IPC.
    captured.options?.onTalk({ type: "close" });
    captured.openExternal?.("https://example.com/pr/1");
    expect(fake.talkEvents).toEqual([{ type: "close" }]);
    expect(fake.openExternalCalls).toEqual([{ url: "https://example.com/pr/1" }]);

    handle.unmount();
    expect(unmounted).toBe(true);
  });

  it("follows the approved connections, opens only their Admirals, and localizes the home label", async () => {
    const root = document.createElement("div");
    const fake = createMemoryCompanionChatBridge({
      platform: "win32",
      locale: "en",
      homeConnectionId: "home",
      connections: [
        { id: "home", kind: "home", label: "Windows native" },
        { id: "wsl-ubuntu", kind: "wsl", label: "Ubuntu" },
      ],
      talk: CHAT_ASK,
      connectionId: "wsl-ubuntu",
      card: CARD,
    });
    let slots!: ScreenSlots;
    let options!: ScreenWindowHost;
    const targets: CompanionChatTarget[] = [];
    const handle = mountDesktopCompanionChat(root, fake.bridge, {
      mountScreen: (_el, nextSlots, nextOptions) => {
        slots = nextSlots;
        options = nextOptions;
        return {
          setTarget: (next) => { targets.push(next); },
          setTheme: () => undefined,
          setLocale: () => undefined,
          unmount: () => undefined,
        };
      },
      fetch: vi.fn(async () => new Response("{}", { status: 503 })) as unknown as typeof globalThis.fetch,
      targetWindow: null,
    });
    const labels = (): string[] => slots.connections.all.get().map((c) => c.label.get());

    expect(options.initialTarget).toEqual({ talk: CHAT_ASK, connectionId: "wsl-ubuntu", card: CARD });
    expect(labels()).toEqual(["This computer", "Ubuntu"]);
    fake.emitTargetChanged({ talk: CHAT, connectionId: "remote-lab", card: CARD });
    expect(targets).toEqual([]);

    fake.emitStateChanged({
      homeConnectionId: "home",
      connections: [
        { id: "home", kind: "home", label: "Windows native" },
        { id: "remote-lab", kind: "remote", label: "Lab Server" },
      ],
    });
    fake.emitTargetChanged({ talk: CHAT, connectionId: "remote-lab", card: CARD });
    expect(targets).toEqual([{ talk: CHAT, connectionId: "remote-lab", card: CARD }]);
    fake.emitLocaleChanged("ko");
    expect(labels()).toEqual(["이 컴퓨터", "Lab Server"]);

    // A stale chip for a removed server cannot route a chat to that server.
    options.onSelectServer?.("wsl-ubuntu");
    expect(fake.talkEvents).toEqual([]);
    options.onSelectServer?.("remote-lab");
    expect(fake.talkEvents).toEqual([{ type: "chat" }]);
    handle.unmount();
  });

  it("switches servers from the chip through the surface the real preload exposes", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    Element.prototype.scrollIntoView ??= () => undefined;
    const invoke = vi.fn(async (..._args: [string, string, unknown]) => ({ ok: true }));
    const preload = createScreenPreloadApi({
      sendSync: () => ({
        schemaVersion: 1, document: "companion-chat", platform: "darwin", locale: "en", theme: "dark", enabled: true,
        mainWindowVisible: false, homeConnectionId: "home", talk: CHAT, connectionId: "home", card: CARD,
        connections: [{ id: "home", kind: "home", label: "Home" }, { id: "lab", kind: "remote", label: "Lab" }],
      }),
      invoke,
      on: vi.fn(),
    }) as unknown as { readonly companion: Record<string, unknown> };
    const fetch = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/api/v1/contract")
      ? new Response(JSON.stringify({ api: { major: 1, minor: 999 } }), { status: 200, headers: { "Content-Type": "application/json" } })
      : new Response("{}", { status: 404 })) as unknown as typeof globalThis.fetch;
    const mount = (fleetDesktop: unknown) => {
      const root = document.body.appendChild(document.createElement("div"));
      const handle = mountDesktopCompanionChat(root, resolveCompanionChatBridge({ fleetDesktop }).bridge, { fetch, targetWindow: null });
      return { handle, chip: () => root.querySelector<HTMLElement>('[data-companion-server="lab"]') };
    };

    window.history.replaceState(null, "", "/companion-chat.html");
    const real = mount(preload);
    try {
      // The first real mount loads the shared screen and feature registry on demand.
      await vi.waitFor(() => expect(real.chip()).toBeTruthy(), { timeout: 5_000 });
      real.chip()!.click();
      expect(invoke.mock.calls.filter(([, action]) => action === "companion.talk").map(([, , args]) => args)).toEqual([{ event: { type: "chat" }, connectionId: "lab" }]);
      real.handle.setTarget({ talk: CHAT, connectionId: "lab", card: CARD });
      await vi.waitFor(() => expect(document.querySelector('[data-companion-server="lab"][aria-pressed="true"]')).toBeTruthy(), { timeout: 5_000 });
      // Main checks the caller document on every IPC, even after a server switch.
      expect(window.location.pathname).toBe("/companion-chat.html");
    } finally {
      real.handle.unmount();
      vi.unstubAllGlobals();
    }
  }, 12_000);
});
