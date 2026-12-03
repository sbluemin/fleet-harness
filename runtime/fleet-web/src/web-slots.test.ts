import { SCREEN_BUNDLED_FONTS } from "@fleet-console/screen/fonts";
import { describe, expect, it } from "vitest";

import { detectWebShell } from "./detect-shell.js";
import { createWebSlots, isSafeExternalUrl } from "./web-slots.js";

function createMinimalDocument() {
  const attrs = new Map<string, string>();
  const children: Array<{ readonly tagName: string; readonly attrs: Map<string, string>; removed: boolean }> = [];
  const docElement = {
    lang: "en",
    setAttribute(name: string, value: string) {
      attrs.set(name, value);
    },
    getAttribute(name: string) {
      return attrs.get(name) ?? null;
    },
  };
  const body = {
    appendChild(node: { readonly tagName: string; readonly attrs: Map<string, string>; removed: boolean }) {
      children.push(node);
      return node;
    },
  };
  const doc = {
    documentElement: docElement,
    body,
    createElement(tagName: string) {
      const nodeAttrs = new Map<string, string>();
      const el = {
        tagName: tagName.toUpperCase(),
        attrs: nodeAttrs,
        removed: false,
        setAttribute(name: string, value: string) {
          nodeAttrs.set(name, value);
        },
        getAttribute(name: string) {
          return nodeAttrs.get(name) ?? null;
        },
        remove() {
          el.removed = true;
        },
        getContext() {
          return {
            font: "",
            measureText(text: string) {
              const isMono = this.font.includes("Mono");
              return { width: isMono ? text.length * 10 : text === "WWWWWWWWWW" ? 160 : 50 };
            },
          };
        },
      };
      return el;
    },
  };
  return { doc: doc as unknown as Document, docElement, children };
}

describe("createWebSlots and detectWebShell", () => {
  it("provides web defaults across all six slots, wires setLocale/signalReady, and tracks popup hold/show counts independently", async () => {
    const { doc, docElement, children } = createMinimalDocument();
    const openedUrls: Array<readonly [string, string, string]> = [];

    const handle = createWebSlots({
      document: doc,
      window: {
        location: { origin: "http://127.0.0.1:41234" },
        open(url, target, features) {
          openedUrls.push([String(url), String(target), String(features)]);
        },
        async queryLocalFonts() {
          return [
            { family: "Inter" },
            { family: "Inter" },
            { family: "JetBrains Mono" },
          ];
        },
      },
      connection: {
        isLoopback: true,
        fetch: async () => new Response(null, { status: 404 }),
      },
    });

    const { slots } = handle;
    expect(slots.connections.home?.id).toBe("home");
    expect(slots.connections.all.get()).toEqual([slots.connections.home]);
    expect(slots.connections.manage).toBeNull();
    expect(slots.connections.preferred).toBeNull();

    expect(slots.shell.appVersion).toBeNull();
    expect(slots.shell.routeBase).toBe("/console");
    expect(slots.shell.layout).toBe("auto");
    expect(slots.shell.storage).toBeNull();
    expect(slots.shell.systemBars).toBeNull();
    expect(slots.shell.preferences).toBeNull();
    expect(slots.shell.window).toBeNull();
    expect(slots.shell.back).toBeNull();
    expect(slots.shell.managed).toBeNull();
    expect(slots.shell.insets.get()).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });

    expect(slots.pages).toBeNull();
    expect(slots.updates).toBeNull();
    expect(slots.fonts.bundled).toEqual(SCREEN_BUNDLED_FONTS);
    expect(slots.fonts.scale.get()).toBe(1);
    expect(slots.fonts.deviceFonts.get()).toBe("prompt");

    // Screen owns <html lang>; web setLocale is a no-op on documentElement.lang.
    slots.shell.setLocale("ko");
    expect(docElement.lang).toBe("en");
    expect(docElement.getAttribute("data-fleet-console-ready")).toBeNull();
    slots.shell.signalReady?.();
    expect(docElement.getAttribute("data-fleet-console-ready")).toBe("");

    slots.shell.openExternal("https://example.com/docs");
    slots.shell.openExternal("https://example.com/s/public-share");
    slots.shell.openExternal("javascript:alert(1)");
    slots.shell.openExternal("/s/home/api/v1/status");
    slots.shell.openExternal("settings?section=experiments");
    slots.shell.openExternal("//evil.example/path");
    slots.shell.openExternal("http://127.0.0.1:41234/s/home/api/v1/status");
    slots.shell.openExternal("http://127.0.0.1:41234/%73/home/api/v1/status");
    slots.shell.openExternal("http://127.0.0.1:41234/api/v1/status");
    slots.shell.openExternal("http://127.0.0.1:41234/_control/status");
    slots.shell.openExternal("http://127.0.0.1:41234/app/v1/servers");
    expect(openedUrls).toEqual([
      ["https://example.com/docs", "_blank", "noopener,noreferrer"],
      ["https://example.com/s/public-share", "_blank", "noopener,noreferrer"],
    ]);

    expect(isSafeExternalUrl("https://github.com/sbluemin/fleet-harness", { appOrigin: "http://127.0.0.1:41234" })).toBe(true);
    expect(isSafeExternalUrl("http://example.com/docs", { appOrigin: "http://127.0.0.1:41234" })).toBe(true);
    expect(isSafeExternalUrl("/s/home/api/v1/status", { appOrigin: "http://127.0.0.1:41234" })).toBe(false);
    expect(isSafeExternalUrl("relative/path", { appOrigin: "http://127.0.0.1:41234" })).toBe(false);
    expect(isSafeExternalUrl("//example.com/path", { appOrigin: "http://127.0.0.1:41234" })).toBe(false);
    expect(isSafeExternalUrl("javascript:alert(1)", { appOrigin: "http://127.0.0.1:41234" })).toBe(false);
    expect(isSafeExternalUrl("data:text/html,<h1>x</h1>", { appOrigin: "http://127.0.0.1:41234" })).toBe(false);
    expect(isSafeExternalUrl("http://127.0.0.1:41234/s/home/api/v1/status", { appOrigin: "http://127.0.0.1:41234" })).toBe(false);
    expect(isSafeExternalUrl("http://127.0.0.1:41234/s", { appOrigin: "http://127.0.0.1:41234" })).toBe(false);
    expect(isSafeExternalUrl("http://127.0.0.1:41234/_internal/diagnostics", { appOrigin: "http://127.0.0.1:41234" })).toBe(false);
    expect(isSafeExternalUrl("http://127.0.0.1:41234/custom-ctl/x", {
      appOrigin: "http://127.0.0.1:41234",
      blockedSameOriginPrefixes: ["/custom-ctl"],
    })).toBe(false);

    expect(children).toHaveLength(1);
    expect(slots.popups.root.get()).not.toBeNull();
    const releaseHold1 = slots.popups.hold();
    const releaseHold2 = slots.popups.hold();
    const releaseShow1 = slots.popups.show();
    expect(handle.getPopupCounts()).toEqual({ hold: 2, show: 1 });
    releaseHold1();
    releaseHold1();
    expect(handle.getPopupCounts()).toEqual({ hold: 1, show: 1 });
    releaseShow1();
    releaseHold2();
    expect(handle.getPopupCounts()).toEqual({ hold: 0, show: 0 });

    const deviceFonts = await slots.fonts.listDeviceFonts();
    expect(deviceFonts).toEqual([
      { family: "Inter", monospace: false },
      { family: "JetBrains Mono", monospace: true },
    ]);

    handle.dispose();
    expect(slots.popups.root.get()).toBeNull();
    expect(children[0]?.removed).toBe(true);
  });

  it("tracks FontSlot.deviceFonts via Permissions API change, focus/visibility, and post-listDeviceFonts recheck", async () => {
    const winListeners = new Map<string, Set<() => void>>();
    const docListeners = new Map<string, Set<() => void>>();
    const statusListeners = new Set<() => void>();
    let visibilityState = "visible";
    let permState: "prompt" | "granted" | "denied" = "prompt";
    let queryCount = 0;

    const permStatus = {
      get state() {
        return permState;
      },
      addEventListener(_type: "change", listener: () => void) {
        statusListeners.add(listener);
      },
      removeEventListener(_type: "change", listener: () => void) {
        statusListeners.delete(listener);
      },
    };

    let shouldThrowOnList = false;
    const initialQueryDeferred: { resolve: ((status: typeof permStatus) => void) | null } = { resolve: null };
    const handle = createWebSlots({
      document: {
        get visibilityState() {
          return visibilityState;
        },
        documentElement: { lang: "en", setAttribute() {} },
        addEventListener(type: string, listener: () => void) {
          let set = docListeners.get(type);
          if (!set) {
            set = new Set();
            docListeners.set(type, set);
          }
          set.add(listener);
        },
        removeEventListener(type: string, listener: () => void) {
          docListeners.get(type)?.delete(listener);
        },
      } as unknown as Document,
      window: {
        addEventListener(type: string, listener: () => void) {
          let set = winListeners.get(type);
          if (!set) {
            set = new Set();
            winListeners.set(type, set);
          }
          set.add(listener);
        },
        removeEventListener(type: string, listener: () => void) {
          winListeners.get(type)?.delete(listener);
        },
        async queryLocalFonts() {
          if (shouldThrowOnList) {
            permState = "denied";
            throw new Error("NotAllowedError");
          }
          permState = "granted";
          return [{ family: "Inter" }];
        },
      },
      permissions: {
        query() {
          queryCount += 1;
          if (queryCount === 1) {
            return new Promise((resolve) => {
              initialQueryDeferred.resolve = resolve;
            });
          }
          return Promise.resolve(permStatus);
        },
      },
      connection: { isLoopback: true, fetch: async () => new Response(null, { status: 404 }) },
    });

    // Before the first permissions.query resolves, deviceFonts stays "unavailable" to avoid flashing a button.
    expect(handle.slots.fonts.deviceFonts.get()).toBe("unavailable");
    expect(queryCount).toBe(1);
    initialQueryDeferred.resolve?.(permStatus);
    await Promise.resolve();
    await Promise.resolve();
    expect(handle.slots.fonts.deviceFonts.get()).toBe("prompt");
    expect(queryCount).toBe(1);

    // PermissionStatus.change updates deviceFonts reactively.
    const transitions: string[] = [];
    handle.slots.fonts.deviceFonts.subscribe(() => transitions.push(handle.slots.fonts.deviceFonts.get()));
    permState = "granted";
    for (const cb of [...statusListeners]) cb();
    expect(handle.slots.fonts.deviceFonts.get()).toBe("granted");
    expect(transitions).toEqual(["granted"]);

    // Focus re-queries permissions even when browser omits `change`.
    permState = "prompt";
    for (const cb of [...(winListeners.get("focus") ?? [])]) cb();
    await Promise.resolve();
    await Promise.resolve();
    expect(handle.slots.fonts.deviceFonts.get()).toBe("prompt");

    // Visibility return re-queries permissions too.
    permState = "granted";
    visibilityState = "visible";
    for (const cb of [...(docListeners.get("visibilitychange") ?? [])]) cb();
    await Promise.resolve();
    await Promise.resolve();
    expect(handle.slots.fonts.deviceFonts.get()).toBe("granted");

    // listDeviceFonts() rechecks permissions on completion even without a `change` event.
    shouldThrowOnList = true;
    const deniedList = await handle.slots.fonts.listDeviceFonts();
    await Promise.resolve();
    await Promise.resolve();
    expect(deniedList).toBeNull();
    expect(handle.slots.fonts.deviceFonts.get()).toBe("denied");

    // Unknown permission name (query throws) stays "unavailable" before rejection, then falls back to "prompt".
    const unknownPermDeferred: { reject: ((reason?: unknown) => void) | null } = { reject: null };
    const unknownPerm = createWebSlots({
      document: null,
      window: {
        async queryLocalFonts() {
          return [{ family: "Inter" }];
        },
      },
      permissions: {
        query() {
          return new Promise((_resolve, reject) => {
            unknownPermDeferred.reject = reject;
          });
        },
      },
      connection: { isLoopback: true, fetch: async () => new Response(null, { status: 404 }) },
    });
    expect(unknownPerm.slots.fonts.deviceFonts.get()).toBe("unavailable");
    unknownPermDeferred.reject?.(new TypeError("Unknown permission name"));
    await Promise.resolve();
    await Promise.resolve();
    expect(unknownPerm.slots.fonts.deviceFonts.get()).toBe("prompt");
    unknownPerm.dispose();

    // Missing queryLocalFonts reports "unavailable".
    const unsupported = createWebSlots({
      document: null,
      window: {},
      permissions: null,
      connection: { isLoopback: true, fetch: async () => new Response(null, { status: 404 }) },
    });
    expect(unsupported.slots.fonts.deviceFonts.get()).toBe("unavailable");
    unsupported.dispose();

    handle.dispose();
    expect(statusListeners.size).toBe(0);
    expect(winListeners.get("focus")?.size ?? 0).toBe(0);
    expect(docListeners.get("visibilitychange")?.size ?? 0).toBe(0);
  });

  it("returns null from listDeviceFonts when unsupported or denied and classifies legacy shells by User-Agent", async () => {
    const handle = createWebSlots({
      document: null,
      window: {
        async queryLocalFonts() {
          throw new Error("Permission denied");
        },
      },
      connection: { isLoopback: true, fetch: async () => new Response(null, { status: 404 }) },
    });
    expect(await handle.slots.fonts.listDeviceFonts()).toBeNull();
    handle.dispose();

    expect(detectWebShell("Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 FleetMobile/0.1.0")).toBe("mobile-legacy");
    expect(detectWebShell("Mozilla/5.0 (Macintosh) Chrome/136.0.0.0 Electron/43.1.0 Safari/537.36")).toBe("desktop-legacy");
    expect(detectWebShell("Mozilla/5.0 (Macintosh) Chrome/136.0.0.0 Safari/537.36")).toBe("web");
  });
});
