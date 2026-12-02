// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";

import {
  CHROME_BRIDGE_ACTIONS,
  DETACHED_WINDOW_CHROME_ACTIONS,
  type ChromeBridgeActionKey,
} from "../bridge/chrome.js";
import {
  createDetachedChromeActionsAdapter,
  createInitialDetachedChromeSnapshot,
  createMemoryDetachedBrowserWindowBridge,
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

    // Preload resolver recognizes the detached window bridge cleanly.
    const resolved = resolveDetachedBrowserWindowBridge();
    expect(resolved.mode).toBe("preload");
    expect(resolved.bridge).toBe(fake.bridge);
  });

  it("enforces DETACHED_WINDOW_CHROME_ACTIONS strictly and rejects disallowed chrome.detach", async () => {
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

    // Disallowed action (`chrome.detach`) must reject without touching the underlying bridge.
    await expect(actions.detach({ surface })).rejects.toThrow("bridge_rejected:unauthorized_frame");
    expect(fake.calls).toEqual([]);

    // Allowed action (`chrome.reattach`) forwards cleanly.
    await actions.reattach({ surface });
    expect(fake.calls).toEqual([{ action: "chrome.reattach", args: { surface } }]);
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

      // Reattach button triggers chrome.reattach (never chrome.detach).
      const detachBtn = host.querySelector(".fc-detach") as HTMLButtonElement | null;
      expect(detachBtn).not.toBeNull();
      expect(detachBtn!.textContent).toBe("↙");
      await act(async () => {
        detachBtn!.click();
      });
      expect(fake.calls.some((c) => c.action === "chrome.reattach")).toBe(true);
      expect(fake.calls.some((c) => c.action === "chrome.detach")).toBe(false);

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
});
