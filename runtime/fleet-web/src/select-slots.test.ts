import { describe, expect, it } from "vitest";

import { detectDesktopPlatform, detectWebShell } from "./detect-shell.js";
import { selectWebSlots } from "./select-slots.js";

const noopFetch = async () => new Response(null, { status: 404 });

describe("selectWebSlots", () => {
  it("selects web, desktop-legacy (per platform), or mobile-legacy exclusively from User-Agent", () => {
    expect(detectDesktopPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Electron/43.1.0")).toBe("darwin");
    expect(detectDesktopPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/43.1.0")).toBe("win32");
    expect(detectDesktopPlatform("Mozilla/5.0 (X11; Linux x86_64) Electron/43.1.0")).toBe("linux");

    const web = selectWebSlots({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/136.0.0.0 Safari/537.36",
      web: { document: null, window: null, connection: { isLoopback: true, fetch: noopFetch } },
    });
    expect(web.kind).toBe("web");
    expect(web.slots.shell.layout).toBe("auto");
    expect(web.slots.shell.routeBase).toBe("/console");
    expect(web.slots.pages).toBeNull();
    web.dispose();

    const desktop = selectWebSlots({
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/136.0.0.0 Electron/43.1.0 Safari/537.36",
      desktopLegacy: {
        document: null,
        window: null,
        autoFetch: false,
        connection: { isLoopback: true, fetch: noopFetch },
      },
    });
    expect(desktop.kind).toBe("desktop-legacy");
    expect(desktop.slots.shell.layout).toBe("wide");
    expect(desktop.slots.shell.routeBase).toBe("/console");
    expect(desktop.slots.shell.window?.titleBar?.setBackdropTransparent).not.toBeNull();
    expect(desktop.slots.pages).not.toBeNull();
    desktop.dispose();

    const mobile = selectWebSlots({
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 FleetMobile/0.1.0",
      mobileLegacy: {
        document: null,
        window: null,
        connection: { fetch: noopFetch, closedStorage: null },
      },
    });
    expect(mobile.kind).toBe("mobile-legacy");
    expect(detectWebShell("FleetMobile/0.1.0")).toBe("mobile-legacy");
    expect(mobile.slots.shell.layout).toBe("compact");
    expect(mobile.slots.shell.routeBase).toBe("/console");
    expect(mobile.slots.connections.home).toBeNull();
    expect(mobile.slots.pages).toBeNull();
    mobile.dispose();
  });
});
