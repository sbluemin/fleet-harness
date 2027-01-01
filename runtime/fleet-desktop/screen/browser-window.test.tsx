// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CHROME_BRIDGE_ACTIONS,
  DETACHED_WINDOW_CHROME_ACTIONS,
  type ChromeBridgeActionKey,
} from "../bridge/chrome.js";
import {
  BRIDGE_BOOTSTRAP_CHANNEL,
  BRIDGE_CALL_CHANNEL,
  BRIDGE_EVENT_CHANNEL,
  type DetachedWindowBootstrapData,
} from "../bridge/index.js";
import { createScreenPreloadApi, type PreloadIpcClient } from "../preload/api.js";
import {
  createDetachedChromeActionsAdapter,
  createInitialDetachedChromeSnapshot,
  createMemoryDetachedBrowserWindowBridge,
  DETACHED_PRELOAD_METHODS,
  DETACHED_PRELOAD_ON_TOPICS,
  mountDetachedBrowserWindow,
  resolveDetachedBrowserWindowBridge,
} from "./browser-window-entry.js";
import themeBootSource from "./public/theme-boot.js?raw";

function setMockRect(el: Element, rect: { x: number; y: number; width: number; height: number }): void {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      x: rect.x,
      y: rect.y,
      left: rect.x,
      top: rect.y,
      width: rect.width,
      height: rect.height,
      right: rect.x + rect.width,
      bottom: rect.y + rect.height,
      toJSON: () => rect,
    }),
  });
}

function createManualRafController() {
  let nextId = 1;
  const pending = new Map<number, FrameRequestCallback>();
  return {
    requestAnimationFrame(cb: FrameRequestCallback): number {
      const id = nextId++;
      pending.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number): void {
      pending.delete(id);
    },
    pendingCount(): number {
      return pending.size;
    },
    flushFrame(timestamp = 16): number {
      const entries = [...pending.entries()];
      pending.clear();
      for (const [, cb] of entries) cb(timestamp);
      return entries.length;
    },
  };
}

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).fleetDesktop;
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("lang");
  document.documentElement.removeAttribute("data-view-mode");
  document.documentElement.style.removeProperty("font-size");
  document.body.innerHTML = "";
});

describe("Detached browser window entry (browser-window.html)", () => {
  it("paints theme and locale synchronously via theme-boot.js from detached window bootstrap", () => {
    const fake = createMemoryDetachedBrowserWindowBridge({
      locale: "ko",
      theme: "light",
      storage: { entries: { "fleet-console.theme-hint": "dark" } },
    });
    (window as unknown as Record<string, unknown>).fleetDesktop = fake.bridge;

    // Direct `bootstrap.theme` (synced from shell.setAppearance) wins for detached windows.
    new Function(themeBootSource)();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(document.documentElement.getAttribute("lang")).toBe("ko");
    expect(document.documentElement.getAttribute("data-view-mode")).toBe("desktop");

    // Preload resolver recognizes the detached window bridge cleanly with zero missing methods/topics.
    const resolved = resolveDetachedBrowserWindowBridge();
    expect(resolved.mode).toBe("preload");
    expect(resolved.missingMethods).toEqual([]);
    expect(resolved.missingTopics).toEqual([]);
    expect(resolved.bridge.bootstrap).toBe(fake.bridge.bootstrap);
  });

  it("maintains exact 1:1 parity with real detached preload/api.ts and never mixes fakes when preload exists", async () => {
    const detachedBootstrap: DetachedWindowBootstrapData = {
      schemaVersion: 1,
      document: "browser-window",
      platform: "darwin",
      surface: { connectionId: "home", surfaceId: "global" },
      locale: "en",
      theme: "dark",
      storage: { entries: {} },
      titleBar: { cutouts: { bandHeight: 52, leading: null, trailing: null } },
      fonts: { scale: 1 },
      popupLayer: { mode: "view-pool", slots: ["primary", "guard", "toast", "rail"] },
    };
    const invoked: Array<{ readonly channel: string; readonly action: string; readonly args: unknown }> = [];
    let eventHandler: ((_event: unknown, envelope: unknown) => void) | null = null;
    const ipc: PreloadIpcClient = {
      sendSync(channel) {
        expect(channel).toBe(BRIDGE_BOOTSTRAP_CHANNEL);
        return detachedBootstrap;
      },
      async invoke(channel, action, args) {
        invoked.push({ channel, action, args });
        return { ok: true };
      },
      on(channel, listener) {
        expect(channel).toBe(BRIDGE_EVENT_CHANNEL);
        eventHandler = listener;
      },
    };

    const preloadApi = createScreenPreloadApi(ipc) as unknown as Record<string, Record<string, unknown>>;
    expect(Object.keys(preloadApi).sort()).toEqual(["bootstrap", "chrome", "on", "pages", "popups", "window"]);
    for (const domain of Object.keys(DETACHED_PRELOAD_METHODS) as Array<keyof typeof DETACHED_PRELOAD_METHODS>) {
      expect(Object.keys(preloadApi[domain] ?? {}).sort()).toEqual([...DETACHED_PRELOAD_METHODS[domain]].sort());
    }
    expect(Object.keys(preloadApi.on ?? {}).sort()).toEqual([...DETACHED_PRELOAD_ON_TOPICS].sort());

    const resolved = resolveDetachedBrowserWindowBridge({ fleetDesktop: preloadApi });
    expect(resolved.mode).toBe("preload");
    expect(resolved.missingMethods).toEqual([]);
    expect(resolved.missingTopics).toEqual([]);
    const fakeDetached = createMemoryDetachedBrowserWindowBridge().bridge as unknown as Record<string, Record<string, unknown>>;
    expect(Object.keys(fakeDetached).sort()).toEqual(["bootstrap", "on", ...Object.keys(DETACHED_PRELOAD_METHODS)].sort());
    for (const [domain, methods] of Object.entries(DETACHED_PRELOAD_METHODS)) {
      expect(Object.keys(fakeDetached[domain] ?? {}).sort()).toEqual([...methods].sort());
    }
    expect(Object.keys(fakeDetached.on ?? {}).sort()).toEqual([...DETACHED_PRELOAD_ON_TOPICS].sort());
    await resolved.bridge.popups.setSlots({ slots: [] });
    expect(invoked.at(-1)).toEqual({ channel: BRIDGE_CALL_CHANNEL, action: "popups.setSlots", args: { slots: [] } });

    const receivedScale: number[] = [];
    const unsubScale = resolved.bridge.on.fontsScaleChanged(({ scale }) => receivedScale.push(scale));
    eventHandler!({}, { topic: "detached.fontsScaleChanged", payload: { scale: 1.25 } });
    expect(receivedScale).toEqual([1.25]);
    unsubScale();

    // Partial or malformed detached preload NEVER falls back to createMemoryDetachedBrowserWindowBridge().
    const emptyDetached = resolveDetachedBrowserWindowBridge({ fleetDesktop: { bootstrap: detachedBootstrap } });
    expect(emptyDetached.mode).toBe("preload");
    expect(emptyDetached.missingMethods).toContain("popups.setSlots");
    expect(emptyDetached.missingTopics).toEqual([...DETACHED_PRELOAD_ON_TOPICS]);
    await expect(emptyDetached.bridge.popups.setSlots({ slots: [] })).rejects.toThrow(/bridge_unavailable:popups\.setSlots/u);
    await expect(emptyDetached.bridge.window.close()).rejects.toThrow(/bridge_unavailable:window\.close/u);
    expect(() => resolveDetachedBrowserWindowBridge({ fleetDesktop: {} })).toThrow(/bridge_unavailable:bootstrap/u);
  });

  it("enforces DETACHED_WINDOW_CHROME_ACTIONS strictly", async () => {
    const fake = createMemoryDetachedBrowserWindowBridge();
    const actions = createDetachedChromeActionsAdapter(fake.bridge.chrome);
    const surface = fake.bridge.bootstrap.surface;

    // Verify the detached bridge object literally omits every disallowed action.
    for (const key of Object.keys(CHROME_BRIDGE_ACTIONS) as ChromeBridgeActionKey[]) {
      const allowed = DETACHED_WINDOW_CHROME_ACTIONS.has(CHROME_BRIDGE_ACTIONS[key].name);
      if (allowed) {
        expect(typeof (fake.bridge.chrome as Record<string, unknown>)[key]).toBe("function");
      } else {
        expect((fake.bridge.chrome as Record<string, unknown>)[key]).toBeUndefined();
      }
    }

    await actions.requestHide({ surface });
    expect(fake.calls).toEqual([{ action: "chrome.requestHide", args: { surface } }]);
  });

  it("mounts BrowserChrome in window mode, tracks pageArea bounds, window commands, and live theme/cutouts/locale/font updates", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const surface = { connectionId: "remote-1", surfaceId: "surf-main" };
    const fake = createMemoryDetachedBrowserWindowBridge({
      platform: "darwin",
      surface,
      locale: "en",
      theme: "dark",
      titleBar: {
        cutouts: {
          bandHeight: 52,
          leading: { width: 76, height: 28 },
          trailing: null,
        },
      },
      fonts: { scale: 1.1 },
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const rafCtrl = createManualRafController();

    let handle!: ReturnType<typeof mountDetachedBrowserWindow>;
    await act(async () => {
      handle = mountDetachedBrowserWindow(host, fake.bridge, {
        requestAnimationFrame: rafCtrl.requestAnimationFrame,
        cancelAnimationFrame: rafCtrl.cancelAnimationFrame,
      });
    });

    try {
      // 1) Root document state & window-mode BrowserChrome DOM.
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
      expect(document.documentElement.getAttribute("data-view-mode")).toBe("desktop");
      expect(document.documentElement.getAttribute("lang")).toBe("en");
      expect(document.documentElement.style.fontSize).toBe("110%");

      const chromeRoot = host.querySelector(".fc-chrome") as HTMLElement | null;
      expect(chromeRoot).not.toBeNull();
      expect(chromeRoot!.getAttribute("data-mode")).toBe("window");

      // Leading cutout spacer matches bootstrap (76px).
      const pads = Array.from(host.querySelectorAll(".fc-strip > .fc-pad")) as HTMLElement[];
      expect(pads[0]?.style.width).toBe("76px");

      // 2) PageArea bounds observation reports changes via pages.setBounds on rAF frames.
      const pageArea = host.querySelector('[data-fc-page-area="true"]') as HTMLElement | null;
      expect(pageArea).not.toBeNull();
      setMockRect(pageArea!, { x: 54, y: 52, width: 920, height: 680 });
      rafCtrl.flushFrame(16);
      const boundsCalls = () => fake.calls.filter((c) => c.action === "pages.setBounds");
      expect(boundsCalls().at(-1)?.args).toEqual({
        connectionId: "remote-1",
        surfaceId: "surf-main",
        bounds: { x: 54, y: 52, width: 920, height: 680 },
      });

      // Unchanged next frame does not duplicate pages.setBounds.
      const countBefore = boundsCalls().length;
      rafCtrl.flushFrame(32);
      expect(boundsCalls().length).toBe(countBefore);

      // Window resized / rail expanded shifts pageArea -> next rAF reports new bounds.
      setMockRect(pageArea!, { x: 237, y: 52, width: 737, height: 680 });
      rafCtrl.flushFrame(48);
      expect(boundsCalls().at(-1)?.args).toEqual({
        connectionId: "remote-1",
        surfaceId: "surf-main",
        bounds: { x: 237, y: 52, width: 737, height: 680 },
      });

      // 3) Live main pushes: themeChanged, titleBarCutoutsChanged, localeChanged, fontsScaleChanged.
      await act(async () => {
        fake.emitTheme("light");
        fake.emitCutouts({ bandHeight: 52, leading: null, trailing: { width: 138, height: 32 } });
        fake.emitLocale("ko");
        fake.emitFontsScale(1);
      });
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");
      expect(document.documentElement.getAttribute("lang")).toBe("ko");
      expect(document.documentElement.style.fontSize).toBe("");
      expect(chromeRoot!.getAttribute("lang")).toBe("ko");
      const updatedPads = Array.from(host.querySelectorAll(".fc-strip > .fc-pad")) as HTMLElement[];
      expect(updatedPads[0]?.style.width).toBe("0px");
      expect(updatedPads[1]?.style.width).toBe("138px");

      // 4) Snapshots for other surfaces are ignored; snapshots for this surface always stay mode="window".
      const otherSnapshot = {
        ...createInitialDetachedChromeSnapshot(fake.bridge.bootstrap),
        surface: { connectionId: "other-conn", surfaceId: "other-surf" },
        busy: true,
      };
      const ownSnapshot = {
        ...createInitialDetachedChromeSnapshot(fake.bridge.bootstrap),
        surface,
        mode: "pane" as const, // even if main accidentally sends "pane", detached window clamps to "window"
        lang: "ko" as const,
      };
      await act(async () => {
        fake.emitChromeSnapshot(otherSnapshot);
        fake.emitChromeSnapshot(ownSnapshot);
      });
      expect(chromeRoot!.getAttribute("data-mode")).toBe("window");

      // 5) Window commands forward directly to bridge.window.
      await handle.windowCommands.minimize();
      await handle.windowCommands.toggleMaximize();
      await handle.windowCommands.close();
      expect(fake.calls.map((c) => c.action).slice(-3)).toEqual([
        "shell.windowMinimize",
        "shell.windowToggleMaximize",
        "shell.windowClose",
      ]);
    } finally {
      await act(async () => {
        handle.unmount();
      });
      expect(rafCtrl.pendingCount()).toBe(0);
    }
  });

  it("keeps detached-window controls strictly before the Windows trailing cutout at narrow width and offers spaces through MoreMenu", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const surface = { connectionId: "home", surfaceId: "global" };
    const fake = createMemoryDetachedBrowserWindowBridge({
      platform: "win32",
      surface,
      locale: "en",
      theme: "dark",
      titleBar: {
        cutouts: {
          bandHeight: 52,
          leading: null,
          trailing: { width: 138, height: 52 },
        },
      },
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const rafCtrl = createManualRafController();
    const origGetRect = HTMLElement.prototype.getBoundingClientRect;
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("fc-strip")) {
        return {
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          width: 356,
          height: 52,
          right: 356,
          bottom: 52,
          toJSON: () => ({}),
        };
      }
      return origGetRect.call(this);
    });

    let handle!: ReturnType<typeof mountDetachedBrowserWindow>;
    try {
      await act(async () => {
        handle = mountDetachedBrowserWindow(host, fake.bridge, {
          requestAnimationFrame: rafCtrl.requestAnimationFrame,
          cancelAnimationFrame: rafCtrl.cancelAnimationFrame,
        });
      });

      const pads = Array.from(host.querySelectorAll(".fc-strip > .fc-pad")) as HTMLElement[];
      expect(pads[0]?.style.width).toBe("0px");
      expect(pads[1]?.style.width).toBe("138px");

      expect(host.querySelector(".fc-spaces-button")).toBeNull();
      const moreBtn = host.querySelector<HTMLButtonElement>(".fc-more-button");
      expect(moreBtn).not.toBeNull();

      await act(async () => {
        moreBtn!.click();
      });
      expect(document.querySelector('[data-fc-overflow-item="spaces"]')).not.toBeNull();
    } finally {
      rectSpy.mockRestore();
      await act(async () => {
        handle?.unmount();
      });
      host.remove();
      expect(rafCtrl.pendingCount()).toBe(0);
    }
  });

  it("wires getClientPresenceSurfaces into detached remote browser windows and cleans up on unmount", async () => {
    const surface = { connectionId: "remote-1", surfaceId: "global" };
    const fake = createMemoryDetachedBrowserWindowBridge({ surface });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const rafCtrl = createManualRafController();

    let handle!: ReturnType<typeof mountDetachedBrowserWindow>;
    try {
      await act(async () => {
        handle = mountDetachedBrowserWindow(host, fake.bridge, {
          requestAnimationFrame: rafCtrl.requestAnimationFrame,
          cancelAnimationFrame: rafCtrl.cancelAnimationFrame,
          remoteFrames: {
            subscribe: () => () => undefined,
            getCurrent: () => ({
              tabId: "tab-1",
              src: "data:image/jpeg;base64,/9j/4AAQ",
              meta: { cssWidth: 800, cssHeight: 600 },
            }),
          },
        });
      });

      // Local / non-remote initial snapshot never opens the presence relay.
      expect(fake.calls.some((c) => c.action === "chrome.setPresenceActive")).toBe(false);

      // Transitioning to a connected remote snapshot activates the surface-scoped presence relay.
      await act(async () => {
        fake.emitChromeSnapshot({
          ...createInitialDetachedChromeSnapshot(fake.bridge.bootstrap),
          viewOnly: {
            place: "Remote Host",
            status: "connected",
            control: true,
            shortcuts: [],
            passwordPrompt: null,
            selectPopup: null,
            fileChooser: null,
            permissionPrompts: [],
          },
          chrome: {
            browserId: "global",
            driving: false,
            profile: null,
            available: true,
            reason: null,
            activeTabId: "tab-1",
            tabs: [
              {
                id: "tab-1",
                spaceId: "default",
                url: "https://example.com/",
                title: "Example",
                favicon: null,
                loading: false,
                canGoBack: false,
                canGoForward: false,
                pageEpoch: 0,
                presenceMask: { pageEpoch: 0, state: "ready", regions: [] },
              },
            ],
            spaces: [
              {
                id: "default",
                kind: "default",
                label: "Default",
                control: "user",
                driving: false,
                agentTabIds: [],
                viewportPreset: "responsive",
                attention: null,
              },
            ],
            viewport: { preset: "responsive", width: 800, height: 600, setBy: null },
            defaultProfile: null,
          },
        });
      });

      expect(fake.calls).toContainEqual({
        action: "chrome.setPresenceActive",
        args: { surface, active: true },
      });

      // Receive open + presence:devices from the detached relay, then interact inside RemoteFrameStage.
      await act(async () => {
        fake.emitPresenceEvent({ surface, kind: "state", state: "open" });
        fake.emitPresenceEvent({
          surface,
          kind: "event",
          event: "presence:devices",
          data: JSON.stringify({
            v: 1,
            rev: 1,
            selfId: "dev-self",
            devices: [{ id: "dev-self", kind: "desktop", name: "Desktop 1", state: "online" }],
          }),
        });
      });

      const stage = host.querySelector<HTMLElement>(".fc-remote-stage");
      expect(stage).not.toBeNull();
      await act(async () => {
        stage!.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true, cancelable: true }));
      });

      expect(
        fake.calls.some(
          (c) =>
            c.action === "chrome.sendPresence"
            && (c.args as { event?: string; data?: { target?: string; mode?: string } }).event === "presence:activity"
            && (c.args as { event?: string; data?: { target?: string; mode?: string } }).data?.target === "tab:tab-1:0"
            && (c.args as { event?: string; data?: { target?: string; mode?: string } }).data?.mode === "editing",
        ),
      ).toBe(true);
    } finally {
      await act(async () => {
        handle?.unmount();
      });
      host.remove();
    }

    expect(fake.calls).toContainEqual({
      action: "chrome.setPresenceActive",
      args: { surface, active: false },
    });
  });

  it("handles detached chrome commands (focus-address, find-in-page, new-tab) and clears find highlights on Escape", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const surface = { connectionId: "home", surfaceId: "global" };
    const fake = createMemoryDetachedBrowserWindowBridge({
      platform: "win32",
      surface,
      locale: "en",
      theme: "dark",
      initialSnapshot: {
        ...createInitialDetachedChromeSnapshot(createMemoryDetachedBrowserWindowBridge({ surface }).bridge.bootstrap),
        chrome: {
          browserId: "global",
          available: true,
          profile: null,
          defaultProfile: null,
          driving: false,
          reason: null,
          viewport: { preset: "responsive", width: 0, height: 0, setBy: null },
          activeTabId: "tab-1",
          tabs: [
            {
              id: "tab-1",
              spaceId: "default",
              url: "https://example.com",
              title: "Example",
              favicon: null,
              loading: false,
              canGoBack: false,
              canGoForward: false,
            },
          ],
          spaces: [{ id: "default", kind: "default", label: "Default", driving: false, agentTabIds: [], viewportPreset: "responsive" }],
        },
      },
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const rafCtrl = createManualRafController();

    let handle!: ReturnType<typeof mountDetachedBrowserWindow>;
    try {
      await act(async () => {
        handle = mountDetachedBrowserWindow(host, fake.bridge, {
          requestAnimationFrame: rafCtrl.requestAnimationFrame,
          cancelAnimationFrame: rafCtrl.cancelAnimationFrame,
        });
      });

      // 1. focus-address focuses the URL input.
      await act(async () => {
        fake.emitChromeCommand({ surface, command: "focus-address" });
      });
      const urlInput = host.querySelector<HTMLInputElement>(".fc-url-input");
      expect(document.activeElement).toBe(urlInput);

      // 2. find-in-page opens the find bar, searches via chrome.findInPage, and Escape closes + stops.
      await act(async () => {
        fake.emitChromeCommand({ surface, command: "find-in-page" });
      });
      const findInput = host.querySelector<HTMLInputElement>(".fc-find-input");
      expect(findInput).not.toBeNull();
      expect(document.activeElement).toBe(findInput);

      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      await act(async () => {
        setter?.call(findInput, "hello");
        findInput!.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(fake.calls).toContainEqual({
        action: "chrome.findInPage",
        args: { surface, action: "find", text: "hello", forward: true, findNext: false },
      });

      await act(async () => {
        findInput!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
      expect(host.querySelector(".fc-find-bar")).toBeNull();
      expect(fake.calls).toContainEqual({
        action: "chrome.findInPage",
        args: { surface, action: "stop" },
      });

      // 3. new-tab invokes chrome.newTab for this surface.
      await act(async () => {
        fake.emitChromeCommand({ surface, command: "new-tab" });
      });
      expect(fake.calls).toContainEqual({
        action: "chrome.newTab",
        args: { surface },
      });
    } finally {
      await act(async () => {
        handle?.unmount();
      });
      host.remove();
    }
  });
});
