// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import { bindTestStorage, createFakeScreenSlots, createFakeServerConnection } from "../../../core/client/src/runtime/fake-slots.js";
import { bindScreenSlotsForTest } from "../../../core/client/src/runtime/screen-runtime.js";
import { bindActiveServerController, createActiveServerController } from "../../../core/client/src/runtime/server-bucket.js";
import { createServerStoreRegistry } from "../../../core/client/src/runtime/server-store.js";
import { GlobalPluginsEntry, GlobalPluginsHost, safePluginAuthUrl } from "./commodore-plugins.js";
import { installCommodoreState } from "./commodore-state.js";
import type { CommodoreClientDeps } from "./deps.js";
import { installGlobalPlugins } from "./global-plugins.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let mountNode: HTMLDivElement | null = null;
let popupHost: HTMLDivElement | null = null;
const cleanups: Array<() => void> = [];

function cleanupMount(): void {
  act(() => root?.unmount());
  mountNode?.remove();
  popupHost?.remove();
  root = null;
  mountNode = null;
  popupHost = null;
  while (cleanups.length > 0) cleanups.pop()?.();
  vi.restoreAllMocks();
}

afterEach(cleanupMount);

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function mountPluginsAuthHost(options: {
  readonly appVersion: string | null;
  readonly layout: "auto" | "compact" | "wide";
  readonly startResponse: () => { readonly authUrl?: string; readonly view: unknown };
}) {
  const testStorage = bindTestStorage();
  cleanups.push(() => testStorage.unbind());

  const conn = createFakeServerConnection({
    id: "srv-plugin-auth",
    kind: "home",
    status: "open",
    onRequest: (path) => {
      if (path.endsWith("/commodore/marketplaces/list")) {
        return Response.json({
          marketplaces: [{ name: "official", enabled: true, pluginCount: 1 }],
          plugins: [{ id: "oauth-demo@official", name: "oauth-demo", displayName: "OAuth Demo", marketplace: "official", description: "Demo" }],
        });
      }
      if (path.endsWith("/commodore/plugins/global/list")) {
        return Response.json({ plugins: ["oauth-demo@official"], objectiveExcluded: [], installedBy: {} });
      }
      if (path.endsWith("/commodore/plugins/auth/status")) {
        return Response.json({
          checked: true,
          plugins: [{
            pluginId: "oauth-demo@official",
            servers: [{ server: "mcp", mode: "oauth", state: "needs-auth" }],
          }],
        });
      }
      if (path.endsWith("/commodore/plugins/auth/action")) {
        return Response.json(options.startResponse());
      }
      return Response.json({});
    },
  });

  const fake = createFakeScreenSlots({
    connections: [conn],
    appVersion: options.appVersion,
    layout: options.layout,
  });
  const openExternal = vi.spyOn(fake.slots.shell, "openExternal");
  cleanups.push(bindScreenSlotsForTest(fake.slots));

  const registry = createServerStoreRegistry({
    connections: fake.slots.connections,
    screenStorage: testStorage.storage,
  });
  const controller = createActiveServerController(registry);
  const unbindController = bindActiveServerController(controller);
  cleanups.push(() => {
    unbindController();
    controller.dispose();
    registry.disposeAll();
  });

  const consoleEvents = {
    subscribe: () => () => {},
    onReconnect: () => () => {},
  };
  cleanups.push(installCommodoreState({
    api: {
      fetch: (path: string, init?: RequestInit) => conn.request(path, init),
      url: (path: string) => path,
    },
    consoleEvents,
    consoleState: {
      subscribe: () => () => {},
      getConnection: () => "live",
    },
    experiments: {
      read: () => ({ commodore: true }),
      subscribe: () => () => {},
    },
  } as unknown as CommodoreClientDeps));
  popupHost = document.createElement("div");
  document.body.append(popupHost);
  fake.popups.root.set(popupHost);

  mountNode = document.createElement("div");
  document.body.append(mountNode);
  root = createRoot(mountNode);

  act(() => {
    cleanups.push(installGlobalPlugins(consoleEvents));
    root!.render(
      <PopupLayerProvider slot={fake.slots.popups} screenRoot={mountNode}>
        <div className="is-compact">
          <GlobalPluginsEntry />
        </div>
        <GlobalPluginsHost />
      </PopupLayerProvider>,
    );
  });

  return { openExternal, hostContainer: popupHost };
}

async function openPaletteAndClickSignIn(hostContainer: HTMLElement): Promise<void> {
  await flush();
  const pill = mountNode!.querySelector<HTMLButtonElement>(".commodore-plugins-nav");
  expect(pill).not.toBeNull();
  await act(async () => {
    pill!.click();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  await flush();
  const startButton = hostContainer.querySelector<HTMLButtonElement>(".commodore-auth-btn");
  expect(startButton).not.toBeNull();
  await act(async () => {
    startButton!.click();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  await flush();
}

describe("commodore MCP OAuth authUrl defense-in-depth (Relay Rule 6)", () => {
  it("allows https and non-app-origin loopback http, while rejecting relative paths, dangerous schemes, non-loopback http, credentials, and app-origin URLs", () => {
    expect(safePluginAuthUrl("https://accounts.example.com/oauth/authorize?state=1", "http://localhost:4173")).toBe(
      "https://accounts.example.com/oauth/authorize?state=1",
    );
    expect(safePluginAuthUrl("http://127.0.0.1:9876/oauth/authorize", "http://localhost:4173")).toBe(
      "http://127.0.0.1:9876/oauth/authorize",
    );
    expect(safePluginAuthUrl("http://[::1]:9876/oauth/authorize", "https://console.example")).toBe(
      "http://[::1]:9876/oauth/authorize",
    );

    const rejected = [
      "/s/home/api/v1/status",
      "/_multi/diagnostics",
      "//evil.example/oauth",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "http://evil.example/oauth/authorize",
      "https://user:pass@accounts.example.com/oauth",
      "http://localhost:4173/s/home/api/v1/status",
      "http://127.0.0.1:4173/s/home/api/v1/status",
      "https://console.example/console/",
      "",
      "   ",
      null,
      undefined,
    ];
    for (const candidate of rejected) {
      const origin = typeof candidate === "string" && candidate.startsWith("https://console.example")
        ? "https://console.example"
        : "http://localhost:4173";
      expect(safePluginAuthUrl(candidate, origin), `must reject ${String(candidate)}`).toBeNull();
    }
  });

  it("closes the pre-opened blank tab, refuses navigation, and alerts the user when web startAuth receives an unsafe authUrl", async () => {
    const unsafeUrls = [
      "/s/home/api/v1/status",
      "javascript:alert(1)",
      `${window.location.origin}/s/home/api/v1/status`,
    ];

    for (const badUrl of unsafeUrls) {
      const close = vi.fn();
      const locationState = { href: "about:blank" };
      const placeholder = { closed: false, opener: window, location: locationState, close } as unknown as Window;
      const openSpy = vi.spyOn(window, "open").mockReturnValue(placeholder);

      const { openExternal, hostContainer } = mountPluginsAuthHost({
        appVersion: null,
        layout: "auto",
        startResponse: () => ({
          authUrl: badUrl,
          view: {
            checked: true,
            plugins: [{
              pluginId: "oauth-demo@official",
              servers: [{ server: "mcp", mode: "oauth", state: "pending", authUrl: badUrl }],
            }],
          },
        }),
      });

      await openPaletteAndClickSignIn(hostContainer);

      // Only the initial blank placeholder tab was opened, then immediately closed without navigation.
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(openSpy).toHaveBeenCalledWith("", "_blank");
      expect(close).toHaveBeenCalledTimes(1);
      expect(locationState.href).toBe("about:blank");
      expect(openExternal).not.toHaveBeenCalled();

      // Failure notice is displayed and no reopen button is rendered for the unsafe authUrl.
      const alert = hostContainer.querySelector<HTMLElement>('[role="alert"]');
      expect(alert).not.toBeNull();
      expect(alert!.textContent?.trim().length).toBeGreaterThan(0);
      expect(hostContainer.querySelector(".commodore-plugins-text.is-go")).toBeNull();

      cleanupMount();
    }
  });

  it("navigates the pre-opened tab on valid https authUrl in web mode and enforces the same gate in native desktop/mobile shells", async () => {
    // 1) Web mode valid https -> navigates pre-opened placeholder without closing it
    const close = vi.fn();
    const locationState = { href: "about:blank" };
    const placeholder = { closed: false, opener: window, location: locationState, close } as unknown as Window;
    vi.spyOn(window, "open").mockReturnValue(placeholder);

    const web = mountPluginsAuthHost({
      appVersion: null,
      layout: "auto",
      startResponse: () => ({
        authUrl: "https://auth.example.com/oauth?state=ok",
        view: {
          checked: true,
          plugins: [{
            pluginId: "oauth-demo@official",
            servers: [{ server: "mcp", mode: "oauth", state: "pending", authUrl: "https://auth.example.com/oauth?state=ok" }],
          }],
        },
      }),
    });
    await openPaletteAndClickSignIn(web.hostContainer);
    expect(close).not.toHaveBeenCalled();
    expect(placeholder.opener).toBeNull();
    expect(locationState.href).toBe("https://auth.example.com/oauth?state=ok");
    expect(web.hostContainer.querySelector('[role="alert"]')).toBeNull();

    cleanupMount();

    // 2) Desktop native shell (wide + appVersion) rejects unsafe URL before shell.openExternal
    const desktop = mountPluginsAuthHost({
      appVersion: "0.49.2",
      layout: "wide",
      startResponse: () => ({
        authUrl: "http://evil.example/oauth",
        view: {
          checked: true,
          plugins: [{
            pluginId: "oauth-demo@official",
            servers: [{ server: "mcp", mode: "oauth", state: "pending", authUrl: "http://evil.example/oauth" }],
          }],
        },
      }),
    });
    await openPaletteAndClickSignIn(desktop.hostContainer);
    expect(desktop.openExternal).not.toHaveBeenCalled();
    expect(desktop.hostContainer.querySelector('[role="alert"]')).not.toBeNull();

    cleanupMount();

    // 3) Mobile native shell (compact + appVersion) rejects unsafe URL and shows no Open in browser button
    const mobile = mountPluginsAuthHost({
      appVersion: "0.11.0",
      layout: "compact",
      startResponse: () => ({
        authUrl: "javascript:alert(1)",
        view: {
          checked: true,
          plugins: [{
            pluginId: "oauth-demo@official",
            servers: [{ server: "mcp", mode: "oauth", state: "pending", authUrl: "javascript:alert(1)" }],
          }],
        },
      }),
    });
    await openPaletteAndClickSignIn(mobile.hostContainer);
    expect(mobile.openExternal).not.toHaveBeenCalled();
    expect(mobile.hostContainer.querySelector(".commodore-plugins-text.is-go")).toBeNull();
    expect(mobile.hostContainer.querySelector('[role="alert"]')).not.toBeNull();
  });
});
