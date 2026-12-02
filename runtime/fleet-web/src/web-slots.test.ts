import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { detectWebShell } from "./detect-shell.ts";
import { createWebSlots, WEB_BUNDLED_FONTS } from "./web-slots.ts";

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
              // Treat fonts containing "Mono" as monospace in this fake canvas context.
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
        autoStart: false,
        isLoopback: true,
        fetch: async () => new Response(null, { status: 404 }),
      },
    });

    const { slots } = handle;
    assert.equal(slots.connections.home?.id, "home");
    assert.deepEqual(slots.connections.all.get(), [slots.connections.home]);
    assert.equal(slots.connections.manage, null);
    assert.equal(slots.connections.preferred, null);

    assert.equal(slots.shell.appVersion, null);
    assert.equal(slots.shell.layout, "auto");
    assert.equal(slots.shell.storage, null);
    assert.equal(slots.shell.systemBars, null);
    assert.equal(slots.shell.preferences, null);
    assert.equal(slots.shell.window, null);
    assert.equal(slots.shell.back, null);
    assert.equal(slots.shell.managed, null);
    assert.deepEqual(slots.shell.insets.get(), { top: 0, right: 0, bottom: 0, left: 0 });

    assert.equal(slots.pages, null);
    assert.equal(slots.updates, null);
    assert.deepEqual(slots.fonts.bundled, WEB_BUNDLED_FONTS);
    assert.equal(slots.fonts.scale.get(), 1);

    // setLocale updates <html lang>, signalReady stamps <html data-fleet-console-ready>
    slots.shell.setLocale("ko");
    assert.equal(docElement.lang, "ko");
    assert.equal(docElement.getAttribute("data-fleet-console-ready"), null);
    slots.shell.signalReady?.();
    assert.equal(docElement.getAttribute("data-fleet-console-ready"), "");

    // openExternal allows http(s) and rejects javascript:
    slots.shell.openExternal("https://example.com/docs");
    slots.shell.openExternal("javascript:alert(1)");
    assert.deepEqual(openedUrls, [["https://example.com/docs", "_blank", "noopener,noreferrer"]]);

    // In-document popup layer + independent idempotent hold/show refcounts
    assert.equal(children.length, 1);
    assert.equal(slots.popups.root.get() !== null, true);
    const releaseHold1 = slots.popups.hold();
    const releaseHold2 = slots.popups.hold();
    const releaseShow1 = slots.popups.show();
    assert.deepEqual(handle.getPopupCounts(), { hold: 2, show: 1 });
    releaseHold1();
    releaseHold1(); // idempotent
    assert.deepEqual(handle.getPopupCounts(), { hold: 1, show: 1 });
    releaseShow1();
    releaseHold2();
    assert.deepEqual(handle.getPopupCounts(), { hold: 0, show: 0 });

    // Local device font deduplication & monospace classification
    const deviceFonts = await slots.fonts.listDeviceFonts();
    assert.deepEqual(deviceFonts, [
      { family: "Inter", monospace: false },
      { family: "JetBrains Mono", monospace: true },
    ]);

    handle.dispose();
    assert.equal(slots.popups.root.get(), null);
    assert.equal(children[0]?.removed, true);
  });

  it("returns null from listDeviceFonts when unsupported or denied and classifies legacy shells by User-Agent", async () => {
    const handle = createWebSlots({
      document: null,
      window: {
        async queryLocalFonts() {
          throw new Error("Permission denied");
        },
      },
      connection: { autoStart: false, isLoopback: true, fetch: async () => new Response(null, { status: 404 }) },
    });
    assert.equal(await handle.slots.fonts.listDeviceFonts(), null);
    handle.dispose();

    assert.equal(detectWebShell("Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 FleetMobile/0.1.0"), "mobile-legacy");
    assert.equal(detectWebShell("Mozilla/5.0 (Macintosh) Chrome/136.0.0.0 Electron/43.1.0 Safari/537.36"), "desktop-legacy");
    assert.equal(detectWebShell("Mozilla/5.0 (Macintosh) Chrome/136.0.0.0 Safari/537.36"), "web");
  });
});
