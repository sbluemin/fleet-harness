import { SCREEN_BUNDLED_FONTS } from "@fleet-console/screen/fonts";
import { describe, expect, it } from "vitest";

import { detectWebShell } from "./detect-shell.js";
import { createWebSlots } from "./web-slots.js";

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

    slots.shell.setLocale("ko");
    expect(docElement.lang).toBe("ko");
    expect(docElement.getAttribute("data-fleet-console-ready")).toBeNull();
    slots.shell.signalReady?.();
    expect(docElement.getAttribute("data-fleet-console-ready")).toBe("");

    slots.shell.openExternal("https://example.com/docs");
    slots.shell.openExternal("javascript:alert(1)");
    expect(openedUrls).toEqual([["https://example.com/docs", "_blank", "noopener,noreferrer"]]);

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
