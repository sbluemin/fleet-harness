// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import themeCssRaw from "@fleet-console/screen/theme.css?raw";
import type { ChromeBridgeClient, ChromeSnapshot } from "../../../bridge/chrome.js";
import {
  POPUP_LAYER_SLOT_DEFAULT_Z,
  POPUP_LAYER_SLOT_IDS,
  buildPopupSlotUrl,
  type BridgePopupRect,
  type BridgePopupSlotRect,
  type PopupLayerSlotId,
} from "../../../bridge/popups.js";
import { createMemoryDesktopBridge } from "../../bridge-client.js";
import popupCssRaw from "../../public/popup.css?raw";
import { RuntimeUiHost, createRuntimeUiController } from "../../runtime-ui/index.js";
import {
  POPUP_LAYER_DOC_CLASS,
  POPUP_LAYER_ROOT_ID,
  createPopupLayerSlot,
  decideScreenPopupLayerPlacement,
} from "../../slots/popups.js";
import { BrowserChrome } from "../BrowserChrome.js";
import chromeCssRaw from "../chrome.css?raw";
import { buildPreviewSnapshot, type PreviewOptions } from "../preview/fixtures.js";
import type { ChromeLocalModalRequest, ChromePopoverRequest } from "../types.js";
import type { PageDialogView } from "./PageDialogCard.js";

interface SlotIframeFixture {
  readonly openWindow: ReturnType<typeof vi.fn<(url: string, target?: string, features?: string) => Window | null>>;
  readonly slotDocs: Record<PopupLayerSlotId, Document>;
  readonly slotWins: Record<PopupLayerSlotId, Window>;
  readonly cleanup: () => void;
}

function createSlotPoolFixtures(
  slotInnerWidth = 240,
  slotInnerHeight = 80,
  options: { readonly includePopupCss?: boolean } = {},
): SlotIframeFixture {
  const iframes: HTMLIFrameElement[] = [];
  const slotDocs = {} as Record<PopupLayerSlotId, Document>;
  const slotWins = {} as Record<PopupLayerSlotId, Window>;

  for (const slotId of POPUP_LAYER_SLOT_IDS) {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    iframes.push(iframe);
    const win = iframe.contentWindow!;
    const doc = iframe.contentDocument!;
    doc.open();
    doc.write(`<!doctype html>
<html lang="en" class="${POPUP_LAYER_DOC_CLASS}" data-theme="dark" data-view-mode="desktop">
  <head>
    <meta charset="UTF-8" />
    <meta name="fleet-popup-mirror-anchor" content="before" />
    ${options.includePopupCss ? `<style data-fleet-popup-css="true">${popupCssRaw}</style>` : ""}
    <title>Slot ${slotId}</title>
  </head>
  <body class="fleet-popup-body">
    <div id="${POPUP_LAYER_ROOT_ID}" class="fleet-popup-root"></div>
  </body>
</html>`);
    doc.close();
    Object.defineProperty(win, "innerWidth", { configurable: true, value: slotInnerWidth });
    Object.defineProperty(win, "innerHeight", { configurable: true, value: slotInnerHeight });
    Object.defineProperty(win, "focus", { configurable: true, value: vi.fn() });
    slotDocs[slotId] = doc;
    slotWins[slotId] = win;
  }

  const openWindow = vi.fn((url: string, _target?: string, _features?: string): Window | null => {
    const parsed = new URL(url);
    const slot = parsed.searchParams.get("slot") as PopupLayerSlotId | null;
    if (slot && slot in slotWins) return slotWins[slot];
    return null;
  });

  return {
    openWindow,
    slotDocs,
    slotWins,
    cleanup() {
      for (const iframe of iframes) iframe.remove();
    },
  };
}

function makeDOMRect(r: { x: number; y: number; width: number; height: number }): DOMRect {
  return {
    x: r.x,
    y: r.y,
    left: r.x,
    top: r.y,
    right: r.x + r.width,
    bottom: r.y + r.height,
    width: r.width,
    height: r.height,
    toJSON: () => r,
  } as DOMRect;
}

function createMockActions(): ChromeBridgeClient & {
  readonly setPasswordRevealRect: ReturnType<typeof vi.fn>;
} {
  const make = () => vi.fn(async () => undefined);
  return {
    navigate: make(),
    newTab: make(),
    selectTab: make(),
    setTabAlias: make(),
    closeTab: make(),
    selectSpace: make(),
    setStripPrefs: make(),
    requestHide: make(),
    openExternal: make(),
    setDraft: make(),
    suggest: vi.fn(async () => ({
      suggestions: [{ value: "https://docs.fleet.dev", title: "Fleet Docs", favicon: null, history: true }],
      settings: { enabled: true, prompted: true, saving: false, failed: false },
    })),
    setSuggestEnabled: make(),
    captureScreenshot: vi.fn(async () => ({ data: "iVBORw0KGgo=", mime: "image/png" as const, width: 400, height: 300 })),
    annotateInspect: make(),
    deliverAttachment: vi.fn(async () => ({ delivered: true })),
    setViewport: make(),
    setViewportPan: make(),
    sendViewportPanInput: make(),
    setViewerQuality: make(),
    setProfile: make(),
    setDefaultProfile: make(),
    listImportSources: vi.fn(async () => ({
      available: true,
      reason: null,
      profiles: [{ id: "Default", name: "Default", account: "dev@fleet.test" }],
    })),
    importChromeProfile: make(),
    clearProfile: make(),
    answerPageDialog: make(),
    setControl: make(),
    sendRemoteInput: make(),
    answerSelectPopup: make(),
    answerPermission: make(),
    openFileChooser: make(),
    cancelFileChooser: make(),
    pickPassword: make(),
    answerPasswordPrompt: make(),
    setPasswordRevealRect: make(),
    openRemoteFrames: make(),
  } as unknown as ChromeBridgeClient & { readonly setPasswordRevealRect: ReturnType<typeof vi.fn> };
}

function rectsOverlap(a: BridgePopupRect, b: BridgePopupRect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function rectContainedIn(inner: BridgePopupRect, outer: BridgePopupRect): boolean {
  return (
    inner.x >= outer.x
    && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height
  );
}

function findSlot(slots: readonly BridgePopupSlotRect[], id: PopupLayerSlotId): BridgePopupSlotRect | undefined {
  return slots.find((s) => s.slot === id);
}

function stubChromeGeometry(
  container: HTMLElement,
  geometry: {
    readonly host: BridgePopupRect;
    readonly strip: BridgePopupRect;
    readonly rail: BridgePopupRect | null;
    readonly page: BridgePopupRect;
    readonly urlBox: BridgePopupRect;
  },
): () => void {
  const original = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (container.contains(this)) {
      if (this.classList.contains("fc-chrome")) return makeDOMRect(geometry.host);
      if (this.classList.contains("fc-strip")) return makeDOMRect(geometry.strip);
      if (this.classList.contains("fc-url") || this.classList.contains("fc-url-box")) return makeDOMRect(geometry.urlBox);
      if (this.classList.contains("fc-rail") && geometry.rail) return makeDOMRect(geometry.rail);
      if (this.classList.contains("fc-page-area") || this.classList.contains("fc-page-stage")) return makeDOMRect(geometry.page);
    }
    return original.call(this);
  });
  return () => {
    vi.restoreAllMocks();
  };
}

describe("E-chrome-split (view-pool) React chrome & screen popup integration", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
    vi.restoreAllMocks();
    document.documentElement.removeAttribute("data-modal-open");
    document.documentElement.removeAttribute("data-theme");
    document.head.innerHTML = "";
    document.body.innerHTML = "";
  });

  function createViewPoolRig(
    viewport = { width: 1200, height: 800 },
    options: { readonly includePopupCss?: boolean } = {},
  ) {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: viewport.width });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: viewport.height });
    const fake = createMemoryDesktopBridge({
      bootstrap: {
        popupLayer: {
          mode: "view-pool",
          slots: [...POPUP_LAYER_SLOT_IDS],
        },
      },
    });
    const fixtures = createSlotPoolFixtures(240, 80, options);
    const popupsHandle = createPopupLayerSlot(fake.bridge, {
      viewPoolOptions: {
        screenDocument: document,
        openWindow: (url, target, features) => fixtures.openWindow(url, target, features) as Window | null,
        origin: "fleet-desktop://app",
        getViewportSize: () => viewport,
      },
    });
    cleanups.push(() => {
      popupsHandle.dispose();
      fixtures.cleanup();
    });
    return { fake, fixtures, popupsHandle };
  }

  it("pre-opens 4 fixed slots via window.open, mirrors screen stylesheets and :root theme attributes into every slot (0 copied tokens), and binds PopupLayerSlot.root to primary", async () => {
    const themeStyle = document.createElement("style");
    themeStyle.textContent = ":root { --canvas-abyss: #111; }";
    document.head.appendChild(themeStyle);
    document.documentElement.setAttribute("data-theme", "dark");

    const { fixtures, popupsHandle } = createViewPoolRig();

    expect(fixtures.openWindow).toHaveBeenCalledTimes(4);
    for (const slotId of POPUP_LAYER_SLOT_IDS) {
      expect(fixtures.openWindow).toHaveBeenCalledWith(
        buildPopupSlotUrl("fleet-desktop://app", slotId),
        `fleet-popup-${slotId}`,
        expect.any(String),
      );
      const slotDoc = fixtures.slotDocs[slotId];
      expect(slotDoc.documentElement.getAttribute("data-theme")).toBe("dark");
      expect(slotDoc.head.querySelector('style[data-fleet-mirrored-style="true"]')?.textContent).toContain("--canvas-abyss: #111");
    }

    expect(popupsHandle.slot.root.get()).toBe(fixtures.slotDocs.primary.getElementById(POPUP_LAYER_ROOT_ID));
    expect(popupsHandle.chromePool?.mode).toBe("view-pool");

    // Live theme switch propagates to all 4 slots without copied theme tokens.
    document.documentElement.setAttribute("data-theme", "light");
    await act(async () => {
      await Promise.resolve();
    });
    for (const slotId of POPUP_LAYER_SLOT_IDS) {
      expect(fixtures.slotDocs[slotId].documentElement.getAttribute("data-theme")).toBe("light");
    }
  });

  describe("Chrome primary hold overlays", () => {
    interface LayoutCase {
      readonly name: string;
      readonly layout: PreviewOptions["layout"];
      readonly surfaceMode: PreviewOptions["surfaceMode"];
      readonly viewport: { readonly width: number; readonly height: number };
      readonly consoleArea: BridgePopupRect | null;
      readonly host: BridgePopupRect;
      readonly strip: BridgePopupRect;
      readonly rail: BridgePopupRect | null;
      readonly page: BridgePopupRect;
      readonly urlBox: BridgePopupRect;
    }

    const LAYOUT_CASES: readonly LayoutCase[] = [
      {
        name: "vertical-pane",
        layout: "vertical-collapsed",
        surfaceMode: "pane",
        viewport: { width: 1200, height: 800 },
        consoleArea: { x: 0, y: 0, width: 600, height: 800 },
        host: { x: 600, y: 0, width: 600, height: 800 },
        strip: { x: 600, y: 0, width: 600, height: 52 },
        rail: { x: 600, y: 52, width: 54, height: 748 },
        page: { x: 654, y: 52, width: 546, height: 748 },
        urlBox: { x: 700, y: 8, width: 320, height: 34 },
      },
      {
        name: "horizontal-pane",
        layout: "horizontal",
        surfaceMode: "pane",
        viewport: { width: 1200, height: 800 },
        consoleArea: { x: 0, y: 0, width: 600, height: 800 },
        host: { x: 600, y: 0, width: 600, height: 800 },
        strip: { x: 600, y: 38, width: 600, height: 48 },
        rail: null,
        page: { x: 600, y: 86, width: 600, height: 714 },
        urlBox: { x: 700, y: 45, width: 320, height: 34 },
      },
      {
        name: "detached-window",
        layout: "vertical-collapsed",
        surfaceMode: "window",
        viewport: { width: 900, height: 700 },
        consoleArea: null,
        host: { x: 0, y: 0, width: 900, height: 700 },
        strip: { x: 0, y: 0, width: 900, height: 52 },
        rail: { x: 0, y: 52, width: 54, height: 648 },
        page: { x: 54, y: 52, width: 846, height: 648 },
        urlBox: { x: 100, y: 8, width: 420, height: 34 },
      },
    ];

    interface OverlayScenario {
      readonly name: string;
      readonly scope: "below-strip" | "full-pane";
      readonly build: (base: ChromeSnapshot) => {
        readonly state: ChromeSnapshot;
        readonly initialPopover?: ChromePopoverRequest | null;
        readonly initialModal?: ChromeLocalModalRequest | null;
        readonly initialSuggestions?: readonly { value: string; title: string; favicon: string | null; history: boolean }[];
        readonly previewPromptDialog?: PageDialogView | null;
      };
    }

    const OVERLAY_SCENARIOS: readonly OverlayScenario[] = [
      {
        name: "menu",
        scope: "below-strip",
        build: (base) => ({ state: base, initialPopover: { kind: "menu" } }),
      },
      {
        name: "spaces",
        scope: "below-strip",
        build: (base) => ({ state: base, initialPopover: { kind: "spaces" } }),
      },
      {
        name: "tabs-menu",
        scope: "full-pane",
        build: (base) => ({ state: base, initialPopover: { kind: "tabs-menu", x: 640, y: 90 } }),
      },
      {
        name: "suggestions",
        scope: "below-strip",
        build: (base) => ({
          state: base,
          initialPopover: { kind: "suggestions", query: "fleet" },
          initialSuggestions: [{ value: "https://fleet.dev", title: "Fleet", favicon: null, history: true }],
        }),
      },
      {
        name: "switch-profile",
        scope: "below-strip",
        build: (base) => ({ state: base, initialModal: { kind: "switch-profile", profile: "default" } }),
      },
      {
        name: "clear-profile",
        scope: "below-strip",
        build: (base) => ({ state: base, initialModal: { kind: "clear-profile" } }),
      },
      {
        name: "import-chrome",
        scope: "below-strip",
        build: (base) => ({
          state: base,
          initialModal: {
            kind: "import-chrome",
            sources: { available: true, reason: null, profiles: [{ id: "Default", name: "Default", account: "a@b.dev" }] },
          },
        }),
      },
      {
        name: "annotate",
        scope: "below-strip",
        build: (base) => ({ state: base, initialModal: { kind: "annotate" } }),
      },
      {
        name: "password-save",
        scope: "below-strip",
        build: (base) => ({
          state: {
            ...base,
            passwordPrompt: {
              id: "pw-1",
              tabId: "tab-1",
              mode: "save",
              origin: "https://app.fleet.test",
              username: "dev@fleet.test",
              maskedLength: 10,
              hasPassword: true,
              canReveal: true,
            },
          },
        }),
      },
      {
        name: "password-picker",
        scope: "below-strip",
        build: (base) => ({
          state: {
            ...base,
            passwordPicker: {
              id: "pick-1",
              tabId: "tab-1",
              origin: "https://app.fleet.test",
              usernames: ["alice@fleet.test", "bob@fleet.test"],
            },
          },
        }),
      },
      {
        name: "page-dialog",
        scope: "below-strip",
        build: (base) => ({
          state: base,
          previewPromptDialog: {
            id: "dlg-1",
            type: "confirm",
            message: "Proceed?",
          },
        }),
      },
      {
        name: "remote-select",
        scope: "below-strip",
        build: (base) => ({
          state: {
            ...base,
            viewOnly: {
              place: "Remote Server",
              status: "connected",
              control: true,
              selectPopup: {
                id: "sel-1",
                tabId: "tab-1",
                rect: { x: 100, y: 120, width: 180, height: 32 },
                multiple: false,
                options: [
                  { index: 0, value: "one", label: "One", selected: true, disabled: false },
                  { index: 1, value: "two", label: "Two", selected: false, disabled: false },
                ],
              },
            },
          },
        }),
      },
      {
        name: "remote-file-chooser",
        scope: "below-strip",
        build: (base) => ({
          state: {
            ...base,
            viewOnly: {
              place: "Remote Server",
              status: "connected",
              control: true,
              fileChooser: {
                id: "fc-1",
                tabId: "tab-1",
                mode: "open",
                accept: [".png"],
                multiple: false,
                frameUrl: "https://app.fleet.test",
              },
            },
          },
        }),
      },
      {
        name: "remote-permission",
        scope: "below-strip",
        build: (base) => ({
          state: {
            ...base,
            viewOnly: {
              place: "Remote Server",
              status: "connected",
              control: true,
              permissionPrompts: [
                {
                  id: "perm-1",
                  tabId: "tab-1",
                  origin: "https://app.fleet.test",
                  permission: "notifications",
                },
              ],
            },
          },
        }),
      },
    ];

    const ZOOMS = [1.0, 1.5] as const;

    // Give each pool its own afterEach cleanup instead of retaining six sets of slot documents.
    for (const layoutCase of LAYOUT_CASES) {
      it.each(ZOOMS)(`keeps every overlay inside ${layoutCase.name} with zero Console overlap at zoom %s`, (zoom) => {
        const { fixtures, popupsHandle } = createViewPoolRig(layoutCase.viewport);
        const container = document.createElement("div");
        document.body.appendChild(container);
        const restoreRects = stubChromeGeometry(container, layoutCase);
        const root: Root = createRoot(container);
        const actions = createMockActions();

        try {
          for (const scenario of OVERLAY_SCENARIOS) {
            const baseSnap: ChromeSnapshot = {
              ...buildPreviewSnapshot({
                mode: "managed",
                layout: layoutCase.layout,
                scenario: "active",
                surfaceMode: layoutCase.surfaceMode,
                lang: "en",
                platform: "darwin",
                spaceId: "default",
                activeTabId: "tab-1",
              }),
              zoom,
            };
            const built = scenario.build(baseSnap);

            act(() => {
              root.render(
                <BrowserChrome
                  key={`${layoutCase.name}-${zoom}-${scenario.name}`}
                  state={built.state}
                  actions={actions}
                  popups={popupsHandle.slot}
                  chromePool={popupsHandle.chromePool}
                  onPageAreaElement={() => undefined}
                  initialPopover={built.initialPopover ?? null}
                  initialModal={built.initialModal ?? null}
                  initialSuggestions={built.initialSuggestions}
                  previewPromptDialog={built.previewPromptDialog ?? null}
                />,
              );
            });

            const primarySlot = findSlot(popupsHandle.chromePool!.getActiveSlots(), "primary");
            expect(primarySlot?.rect, `${layoutCase.name} z=${zoom} ${scenario.name} primary rect`).not.toBeNull();
            const rect = primarySlot!.rect!;

            // Must stay strictly inside the browser pane host rect.
            expect(
              rectContainedIn(rect, layoutCase.host),
              `${layoutCase.name} z=${zoom} ${scenario.name} rect=${JSON.stringify(rect)} inside host=${JSON.stringify(layoutCase.host)}`,
            ).toBe(true);

            // Zero overlap with Console area in split-pane layouts.
            if (layoutCase.consoleArea) {
              expect(
                rectsOverlap(rect, layoutCase.consoleArea),
                `${layoutCase.name} z=${zoom} ${scenario.name} must not overlap Console`,
              ).toBe(false);
            }

            // Below-strip overlays keep the address strip uncovered for 1-click access.
            if (scenario.scope === "below-strip") {
              expect(
                rect.y,
                `${layoutCase.name} z=${zoom} ${scenario.name} must sit below address strip`,
              ).toBeGreaterThanOrEqual(layoutCase.strip.y + layoutCase.strip.height);
            } else {
              expect(rect.y).toBe(layoutCase.host.y);
            }

            // Passive suggestions popover must not cover the vertical tab rail or block new-tab clicks.
            if (scenario.name === "suggestions") {
              expect(primarySlot!.inputMode).toBe("passive");
              if (layoutCase.rail) {
                expect(
                  rectsOverlap(rect, layoutCase.rail),
                  `${layoutCase.name} z=${zoom} suggestions rect=${JSON.stringify(rect)} must not overlap rail=${JSON.stringify(layoutCase.rail)}`,
                ).toBe(false);
              }
            }

            // Chrome holds MUST NOT escalate Screen's full-window `slots.popups.hold()`.
            expect(popupsHandle.getCounts().holdCount).toBe(0);

            // Overlay DOM renders inside the `primary` slot document.
            expect(fixtures.slotDocs.primary.querySelector(`[data-fc-popup="${scenario.name}"]`)).not.toBeNull();
          }
        } finally {
          act(() => root.unmount());
          restoreRects();
          container.remove();
        }
      });
    }
  });

  it("pre-expands rail and toast slots before paint and parks them only after CSS collapse transition ends", () => {
    const geometry = {
      host: { x: 600, y: 0, width: 600, height: 800 },
      strip: { x: 600, y: 0, width: 600, height: 52 },
      rail: { x: 600, y: 52, width: 54, height: 748 },
      page: { x: 654, y: 52, width: 546, height: 748 },
      urlBox: { x: 700, y: 8, width: 320, height: 34 },
    };
    const { fake, fixtures, popupsHandle } = createViewPoolRig({ width: 1200, height: 800 });
    const container = document.createElement("div");
    document.body.appendChild(container);
    stubChromeGeometry(container, geometry);

    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    const baseState = buildPreviewSnapshot({
      mode: "managed",
      layout: "vertical-collapsed",
      scenario: "active",
      surfaceMode: "pane",
      lang: "en",
      platform: "darwin",
      spaceId: "default",
      activeTabId: "tab-1",
    });
    const actions = createMockActions();

    // 1) Rail flyout pre-expand -> closing transition -> park after transitionend.
    act(() => {
      root.render(
        <BrowserChrome
          state={baseState}
          actions={actions}
          popups={popupsHandle.slot}
          chromePool={popupsHandle.chromePool}
          onPageAreaElement={() => undefined}
          initialPopover={{ kind: "rail-flyout" }}
        />,
      );
    });

    const railExpanded = findSlot(popupsHandle.chromePool!.getActiveSlots(), "rail");
    expect(railExpanded?.rect).toEqual({ x: 600, y: 52, width: 237, height: 748 });
    expect(railExpanded?.zIndex).toBe(POPUP_LAYER_SLOT_DEFAULT_Z.rail);
    const flyoutEl = fixtures.slotDocs.rail.querySelector<HTMLElement>(".fc-rail-flyout");
    expect(flyoutEl).not.toBeNull();
    expect(flyoutEl!.classList.contains("is-closing")).toBe(false);

    // Dismiss via Escape -> enters `.is-closing` while keeping `rail` view expanded (never flashed null!).
    const callsBeforeRailClose = fake.calls.filter((c) => c.action === "popups.setSlots").length;
    act(() => {
      fixtures.slotDocs.rail.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    const closingFlyoutEl = fixtures.slotDocs.rail.querySelector<HTMLElement>(".fc-rail-flyout");
    expect(closingFlyoutEl).not.toBeNull();
    expect(closingFlyoutEl!.classList.contains("is-closing")).toBe(true);
    expect(findSlot(popupsHandle.chromePool!.getActiveSlots(), "rail")?.rect).toEqual({
      x: 600,
      y: 52,
      width: 237,
      height: 748,
    });
    const callsDuringRailClose = fake.calls.filter((c) => c.action === "popups.setSlots").slice(callsBeforeRailClose);
    for (const c of callsDuringRailClose) {
      const payload = c.args as { readonly slots: readonly BridgePopupSlotRect[] };
      expect(findSlot(payload.slots, "rail")?.rect).not.toBeNull();
    }

    // Fire `transitionend` -> unmounts and parks `rail` slot to null.
    act(() => {
      closingFlyoutEl!.dispatchEvent(new Event("transitionend", { bubbles: true }));
    });
    expect(fixtures.slotDocs.rail.querySelector(".fc-rail-flyout")).toBeNull();
    expect(findSlot(popupsHandle.chromePool!.getActiveSlots(), "rail")?.rect).toBeNull();

    // 2) Toast pre-expand -> closing transition -> park after transitionend.
    act(() => {
      root.render(
        <BrowserChrome
          state={{ ...baseState, info: { text: "Saved to chat" } }}
          actions={actions}
          popups={popupsHandle.slot}
          chromePool={popupsHandle.chromePool}
          onPageAreaElement={() => undefined}
        />,
      );
    });

    const toastSlotOpen = findSlot(popupsHandle.chromePool!.getActiveSlots(), "toast");
    expect(toastSlotOpen?.rect).not.toBeNull();
    expect(toastSlotOpen?.zIndex).toBe(POPUP_LAYER_SLOT_DEFAULT_Z.toast);
    expect(toastSlotOpen?.hitRect).toBeNull();
    expect(rectContainedIn(toastSlotOpen!.rect!, geometry.page)).toBe(true);
    expect(rectsOverlap(toastSlotOpen!.rect!, geometry.strip)).toBe(false);
    expect(rectsOverlap(toastSlotOpen!.rect!, geometry.rail)).toBe(false);
    expect(fixtures.slotDocs.toast.querySelector(".fc-toast")).not.toBeNull();

    // Clear toast -> stays mounted with `.is-closing` and expanded rect until transitionend (never flashed null!).
    const callsBeforeToastClose = fake.calls.filter((c) => c.action === "popups.setSlots").length;
    act(() => {
      root.render(
        <BrowserChrome
          state={{ ...baseState, info: null }}
          actions={actions}
          popups={popupsHandle.slot}
          chromePool={popupsHandle.chromePool}
          onPageAreaElement={() => undefined}
        />,
      );
    });
    const closingToastEl = fixtures.slotDocs.toast.querySelector<HTMLElement>(".fc-toast");
    expect(closingToastEl).not.toBeNull();
    expect(closingToastEl!.classList.contains("is-closing")).toBe(true);
    expect(findSlot(popupsHandle.chromePool!.getActiveSlots(), "toast")?.rect).not.toBeNull();
    const callsDuringToastClose = fake.calls.filter((c) => c.action === "popups.setSlots").slice(callsBeforeToastClose);
    for (const c of callsDuringToastClose) {
      const payload = c.args as { readonly slots: readonly BridgePopupSlotRect[] };
      expect(findSlot(payload.slots, "toast")?.rect).not.toBeNull();
    }

    act(() => {
      closingToastEl!.dispatchEvent(new Event("transitionend", { bubbles: true }));
    });
    expect(fixtures.slotDocs.toast.querySelector(".fc-toast")).toBeNull();
    expect(findSlot(popupsHandle.chromePool!.getActiveSlots(), "toast")?.rect).toBeNull();

    // 3) Action toast slot encloses the visible pill without overlapping strip/rail, publishes exact pill hitRect,
    //    and drops hitRect to null while keeping the slot expanded during `.is-closing`.
    const measuredPill = { x: 768, y: 58, width: 318, height: 26 };
    const toastWin = fixtures.slotWins.toast as unknown as { HTMLElement: typeof HTMLElement };
    const origToastRect = toastWin.HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(toastWin.HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("fc-toast")) {
        const off = popupsHandle.chromePool!.getSlotOffset("toast");
        return makeDOMRect({
          x: measuredPill.x - off.x,
          y: measuredPill.y - off.y,
          width: measuredPill.width,
          height: measuredPill.height,
        });
      }
      return origToastRect.call(this);
    });

    act(() => {
      root.render(
        <BrowserChrome
          state={{
            ...baseState,
            info: {
              text: "Now using my profile.",
              action: { label: "Start new Sessions this way too", defaultProfile: "default" },
            },
          }}
          actions={actions}
          popups={popupsHandle.slot}
          chromePool={popupsHandle.chromePool}
          onPageAreaElement={() => undefined}
        />,
      );
    });
    const actionToastSlot = findSlot(popupsHandle.chromePool!.getActiveSlots(), "toast");
    expect(actionToastSlot?.rect).not.toBeNull();
    expect(rectContainedIn(measuredPill, actionToastSlot!.rect!)).toBe(true);
    expect(actionToastSlot!.rect!.width).toBeGreaterThan(measuredPill.width);
    expect(actionToastSlot!.rect!.height).toBeGreaterThan(measuredPill.height);
    expect(rectContainedIn(actionToastSlot!.rect!, geometry.page)).toBe(true);
    expect(rectsOverlap(actionToastSlot!.rect!, geometry.strip)).toBe(false);
    expect(rectsOverlap(actionToastSlot!.rect!, geometry.rail)).toBe(false);
    expect(actionToastSlot?.hitRect).toEqual(measuredPill);

    act(() => {
      root.render(
        <BrowserChrome
          state={{ ...baseState, info: null }}
          actions={actions}
          popups={popupsHandle.slot}
          chromePool={popupsHandle.chromePool}
          onPageAreaElement={() => undefined}
        />,
      );
    });
    const closingActionSlot = findSlot(popupsHandle.chromePool!.getActiveSlots(), "toast");
    expect(closingActionSlot?.rect).toEqual(actionToastSlot?.rect);
    expect(closingActionSlot?.hitRect).toBeNull();

    // 4) Toast pass-through catcher emits only per-event modifiers (never targets/coords) on mousedown/mouseup.
    const catcher = fixtures.slotDocs.toast.querySelector<HTMLElement>("[data-toast-passthrough-catcher]");
    expect(catcher).not.toBeNull();
    const toastSlotWin = fixtures.slotWins.toast as unknown as { MouseEvent: typeof MouseEvent };
    catcher!.dispatchEvent(new toastSlotWin.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, metaKey: true, shiftKey: true }));
    expect(fake.calls.at(-1)).toMatchObject({
      action: "popups.completeToastMouse",
      args: {
        type: "mouseDown",
        modifiers: { shift: true, control: false, alt: false, meta: true },
      },
    });
  });

  it("places ControlGuard topmost in the guard slot (pageRect for agent, tight pill box for user)", () => {
    const geometry = {
      host: { x: 600, y: 0, width: 600, height: 800 },
      strip: { x: 600, y: 0, width: 600, height: 52 },
      rail: { x: 600, y: 52, width: 54, height: 748 },
      page: { x: 654, y: 52, width: 546, height: 748 },
      urlBox: { x: 700, y: 8, width: 320, height: 34 },
    };
    const { fake, fixtures, popupsHandle } = createViewPoolRig({ width: 1200, height: 800 });
    const container = document.createElement("div");
    document.body.appendChild(container);
    stubChromeGeometry(container, geometry);

    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    const baseState = buildPreviewSnapshot({
      mode: "managed",
      layout: "vertical-collapsed",
      scenario: "active",
      surfaceMode: "pane",
      lang: "en",
      platform: "darwin",
      spaceId: "default",
      activeTabId: "tab-1",
    });
    const actions = createMockActions();

    // Agent control -> guard covers exact pageRect at topmost zIndex 50.
    act(() => {
      root.render(
        <BrowserChrome
          state={{
            ...baseState,
            control: { holder: "agent", spaceId: "default", reason: null, pointer: null },
          }}
          actions={actions}
          popups={popupsHandle.slot}
          chromePool={popupsHandle.chromePool}
          onPageAreaElement={() => undefined}
        />,
      );
    });
    const agentGuard = findSlot(popupsHandle.chromePool!.getActiveSlots(), "guard");
    expect(agentGuard?.zIndex).toBe(50);
    expect(agentGuard?.zIndex).toBeGreaterThan(POPUP_LAYER_SLOT_DEFAULT_Z.primary);
    expect(agentGuard?.rect).toEqual(geometry.page);
    expect(fixtures.slotDocs.guard.querySelector(".fc-guard.is-agent")).not.toBeNull();

    // Agent control on another tab (`targetScope: "other-tab"`) -> tight pill rect (leaves tab-2 page clickable, no FX stage).
    act(() => {
      root.render(
        <BrowserChrome
          state={{
            ...baseState,
            control: {
              holder: "agent",
              spaceId: "default",
              reason: null,
              targetScope: "other-tab",
              targetTabId: "tab-2",
              activeActor: "Worker A",
              activeActors: ["Worker A"],
              pointer: null,
            },
          }}
          actions={actions}
          popups={popupsHandle.slot}
          chromePool={popupsHandle.chromePool}
          onPageAreaElement={() => undefined}
        />,
      );
    });
    const otherTabGuard = findSlot(popupsHandle.chromePool!.getActiveSlots(), "guard");
    expect(otherTabGuard?.zIndex).toBe(50);
    expect(otherTabGuard?.rect).not.toBeNull();
    expect(rectContainedIn(otherTabGuard!.rect!, geometry.page)).toBe(true);
    expect(otherTabGuard!.rect!.height).toBeLessThan(150);
    expect(fixtures.slotDocs.guard.querySelector(".fc-guard-stage")).toBeNull();

    // User control -> tight pill rect strictly smaller than pageRect so user clicks reach page.
    act(() => {
      root.render(
        <BrowserChrome
          state={{
            ...baseState,
            control: { holder: "user", spaceId: "default", reason: "Sign in", pointer: null },
          }}
          actions={actions}
          popups={popupsHandle.slot}
          chromePool={popupsHandle.chromePool}
          onPageAreaElement={() => undefined}
        />,
      );
    });
    const userGuard = findSlot(popupsHandle.chromePool!.getActiveSlots(), "guard");
    expect(userGuard?.zIndex).toBe(50);
    expect(userGuard?.rect).not.toBeNull();
    expect(rectContainedIn(userGuard!.rect!, geometry.page)).toBe(true);
    expect(userGuard!.rect!.height).toBeLessThan(150);
    expect(userGuard!.rect!.y).toBeGreaterThan(geometry.page.y + geometry.page.height / 2);

    // Clear control -> parks guard slot.
    act(() => {
      root.render(
        <BrowserChrome
          state={{ ...baseState, control: null }}
          actions={actions}
          popups={popupsHandle.slot}
          chromePool={popupsHandle.chromePool}
          onPageAreaElement={() => undefined}
        />,
      );
    });
    expect(findSlot(popupsHandle.chromePool!.getActiveSlots(), "guard")?.rect).toBeNull();
  });

  it("translates slot-local coordinates to host viewport coordinates for rail right-click, password reveal rect, and menu viewport clamping", () => {
    const geometry = {
      host: { x: 600, y: 0, width: 600, height: 800 },
      strip: { x: 600, y: 0, width: 600, height: 52 },
      rail: { x: 600, y: 52, width: 54, height: 748 },
      page: { x: 654, y: 52, width: 546, height: 748 },
      urlBox: { x: 700, y: 8, width: 320, height: 34 },
    };
    const { fake, fixtures, popupsHandle } = createViewPoolRig({ width: 1200, height: 800 });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (container.contains(this)) {
        if (this.classList.contains("fc-chrome")) return makeDOMRect(geometry.host);
        if (this.classList.contains("fc-strip")) return makeDOMRect(geometry.strip);
        if (this.classList.contains("fc-url") || this.classList.contains("fc-url-box")) return makeDOMRect(geometry.urlBox);
        if (this.classList.contains("fc-rail")) return makeDOMRect(geometry.rail);
        if (this.classList.contains("fc-page-area") || this.classList.contains("fc-page-stage")) return makeDOMRect(geometry.page);
      }
      return originalRect.call(this);
    });
    const primaryWin = fixtures.slotWins.primary as unknown as { HTMLElement: typeof HTMLElement };
    const originalPrimaryRect = primaryWin.HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(primaryWin.HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute("data-password-reveal-slot") === "true") {
        // Slot-local coords inside `primary` (offset 600, 52).
        return makeDOMRect({ x: 80, y: 140, width: 120, height: 20 });
      }
      if (this.classList.contains("fc-menu")) {
        return makeDOMRect({ x: 0, y: 0, width: 220, height: 240 });
      }
      return originalPrimaryRect.call(this);
    });

    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    const baseState = buildPreviewSnapshot({
      mode: "managed",
      layout: "vertical-collapsed",
      scenario: "active",
      surfaceMode: "pane",
      lang: "en",
      platform: "darwin",
      spaceId: "default",
      activeTabId: "tab-1",
    });
    const actions = createMockActions();

    // 1) Rail flyout right-click adds `rail` offset (600, 52) and clamps TabsContextMenu against host 1200x800 (not 240x80 slot!).
    act(() => {
      root.render(
        <BrowserChrome
          state={baseState}
          actions={actions}
          popups={popupsHandle.slot}
          chromePool={popupsHandle.chromePool}
          onPageAreaElement={() => undefined}
          initialPopover={{ kind: "rail-flyout" }}
        />,
      );
    });
    const flyout = fixtures.slotDocs.rail.querySelector<HTMLElement>(".fc-rail-flyout")!;
    act(() => {
      flyout.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 120 }));
    });
    const tabsMenu = fixtures.slotDocs.primary.querySelector<HTMLElement>(".fc-tabs-menu");
    expect(tabsMenu).not.toBeNull();
    // 40 + 600 = 640, 120 + 52 = 172 (would have been clamped to 12px if slot's 240px viewport had been used!).
    expect(tabsMenu!.style.left).toBe("640px");
    expect(tabsMenu!.style.top).toBe("172px");

    // 2) PasswordSaveCard "Show" adds `primary` offset (600, 52) to mask rect -> (680, 192).
    act(() => {
      root.render(
        <BrowserChrome
          key="pw-reveal-case"
          state={{
            ...baseState,
            passwordPrompt: {
              id: "pw-reveal-1",
              tabId: "tab-1",
              mode: "save",
              origin: "https://app.fleet.test",
              username: "dev@fleet.test",
              maskedLength: 10,
              hasPassword: true,
              canReveal: true,
            },
          }}
          actions={actions}
          popups={popupsHandle.slot}
          chromePool={popupsHandle.chromePool}
          onPageAreaElement={() => undefined}
        />,
      );
    });
    const showBtn = Array.from(fixtures.slotDocs.primary.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.getAttribute("aria-pressed") === "false",
    );
    expect(showBtn).not.toBeUndefined();
    act(() => {
      showBtn!.click();
    });
    expect(actions.setPasswordRevealRect).toHaveBeenCalledWith({
      surface: baseState.surface,
      promptId: "pw-reveal-1",
      rect: { x: 680, y: 192, width: 120, height: 20 },
    });

    // 3) MoreMenu uses host viewport (1200x800), not the 240x80 slot window!
    act(() => {
      root.render(
        <BrowserChrome
          key="more-menu-case"
          state={baseState}
          actions={actions}
          popups={popupsHandle.slot}
          chromePool={popupsHandle.chromePool}
          onPageAreaElement={() => undefined}
          initialPopover={{ kind: "menu" }}
        />,
      );
    });
    const moreMenu = fixtures.slotDocs.primary.querySelector<HTMLElement>(".fc-menu");
    expect(moreMenu).not.toBeNull();
    // Anchored to right edge of strip (600 + 600 - 220 - 8 = 972), strictly > 240 slot width.
    expect(Number.parseFloat(moreMenu!.style.left)).toBeGreaterThan(900);
  });

  it("escalates RuntimeUiHost ManagedDetailsDialog onto primary over the page view at open time only when Console area cannot fit, and dismisses on outside click", () => {
    // Pure open-time decision sanity checks.
    expect(
      decideScreenPopupLayerPlacement({
        preferredSize: { width: 480, height: 520 },
        consoleAreaRect: { x: 0, y: 0, width: 1100, height: 760 },
        marginPx: 80,
      }),
    ).toBe("inline");
    expect(
      decideScreenPopupLayerPlacement({
        preferredSize: { width: 480, height: 520 },
        consoleAreaRect: { x: 0, y: 0, width: 600, height: 760 },
        marginPx: 80,
      }),
    ).toBe("popup-layer");

    const { fake, fixtures, popupsHandle } = createViewPoolRig({ width: 1100, height: 760 });
    const screenRoot = document.createElement("div");
    const consoleArea = document.createElement("div");
    consoleArea.className = "console-area";
    const consolePopupRoot = document.createElement("div");
    consolePopupRoot.className = "console-area-popup-root";
    consoleArea.appendChild(consolePopupRoot);
    screenRoot.appendChild(consoleArea);
    document.body.appendChild(screenRoot);

    let currentConsoleRect: BridgePopupRect = { x: 0, y: 0, width: 1100, height: 760 };
    vi.spyOn(consoleArea, "getBoundingClientRect").mockImplementation(() => makeDOMRect(currentConsoleRect));

    const hostContainer = document.createElement("div");
    document.body.appendChild(hostContainer);
    const root = createRoot(hostContainer);
    const controller = createRuntimeUiController("en");
    cleanups.push(() => {
      act(() => root.unmount());
      hostContainer.remove();
      screenRoot.remove();
    });

    act(() => {
      root.render(
        <RuntimeUiHost
          bridge={fake.bridge}
          popups={popupsHandle.slot}
          controller={controller}
          screenRoot={screenRoot}
        />,
      );
    });

    act(() => controller.openDetails("home"));
    expect(controller.getState().dialog).toEqual({ target: "home" });
    act(() => controller.close());
    expect(controller.getState().dialog).toBeNull();

    // 1) Wide Console (browser pane closed, 1100x760) -> renders inline in `.console-area-popup-root`, holdCount=0.
    act(() => {
      controller.openDetails("wsl-ubuntu");
    });
    expect(consolePopupRoot.querySelector('[data-testid="rtui-managed-details-scrim"]')?.getAttribute("data-placement")).toBe(
      "inline",
    );
    expect(popupsHandle.getCounts().holdCount).toBe(0);
    expect(findSlot(popupsHandle.chromePool!.getActiveSlots(), "primary")?.rect).toBeNull();

    act(() => {
      controller.close();
    });

    // 2) Browser pane open -> `.console-area` narrows to 600x760 -> escalates to `primary` over the full 1100x760 window!
    currentConsoleRect = { x: 0, y: 0, width: 600, height: 760 };
    act(() => {
      controller.openDetails("wsl-ubuntu");
    });
    const scrim = fixtures.slotDocs.primary.querySelector<HTMLElement>('[data-testid="rtui-managed-details-scrim"]');
    expect(scrim).not.toBeNull();
    expect(scrim!.getAttribute("data-placement")).toBe("popup-layer");
    expect(popupsHandle.getCounts().holdCount).toBe(1);
    expect(findSlot(popupsHandle.chromePool!.getActiveSlots(), "primary")?.rect).toEqual({
      x: 0,
      y: 0,
      width: 1100,
      height: 760,
    });

    // 3) Judgment Rule 1: widening Console while open does NOT relocate the open dialog.
    currentConsoleRect = { x: 0, y: 0, width: 1100, height: 760 };
    act(() => {
      root.render(
        <RuntimeUiHost
          bridge={fake.bridge}
          popups={popupsHandle.slot}
          controller={controller}
          screenRoot={screenRoot}
        />,
      );
    });
    expect(fixtures.slotDocs.primary.querySelector('[data-testid="rtui-managed-details-dialog"]')).not.toBeNull();
    expect(popupsHandle.getCounts().holdCount).toBe(1);

    // 4) Commodore Point #4: first pointerdown outside the dialog on scrim (covering Console & page) dismisses and parks `primary`.
    act(() => {
      scrim!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    });
    expect(controller.getState().dialog).toBeNull();
    expect(popupsHandle.getCounts().holdCount).toBe(0);
    expect(findSlot(popupsHandle.chromePool!.getActiveSlots(), "primary")?.rect).toBeNull();
  });

  it("renders opaque chrome popup and rail panel backgrounds in dark and light themes with real theme.css mirrored into popup slots while preserving transparent click-through slot roots", async () => {
    const resolveCssVars = (rawValue: string, computed: CSSStyleDeclaration, depth = 0): string => {
      if (depth > 12) return "";
      let value = rawValue.trim();
      while (value.includes("var(")) {
        let failed = false;
        const next = value.replace(/var\(\s*(--[a-zA-Z0-9_-]+)(?:\s*,\s*([^)]+))?\s*\)/gu, (_m, prop: string, fb?: string) => {
          const lookedUp = computed.getPropertyValue(prop).trim();
          if (lookedUp.length > 0) return lookedUp;
          if (fb !== undefined && fb.trim().length > 0) return fb.trim();
          failed = true;
          return "";
        });
        if (failed) return "";
        if (next === value) break;
        value = next.trim();
        depth += 1;
        if (depth > 12) return "";
      }
      return value;
    };

    const failures: string[] = [];
    const checkOpaquePanelBackground = (el: HTMLElement | null, label: string): string => {
      if (!el) {
        failures.push(`${label}: element not mounted`);
        return "";
      }
      const win = el.ownerDocument.defaultView!;
      const cs = win.getComputedStyle(el);
      const raw = (cs.background || cs.backgroundColor || "").trim();
      const resolved = resolveCssVars(raw, cs);
      if (
        resolved === ""
        || resolved.includes("var(")
        || /^(?:transparent|none|rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\))$/iu.test(resolved)
        || /\/\s*(?:0(?:\.\d+)?|\d{1,2}(?:\.\d+)?%)\s*\)|rgba\([^)]*,\s*0(?:\.\d+)?\s*\)/iu.test(resolved)
      ) {
        failures.push(`${label}: raw=${JSON.stringify(raw)} -> resolved=${JSON.stringify(resolved)}`);
      }
      return resolved;
    };

    expect(themeCssRaw).toContain("--canvas-abyss");
    expect(chromeCssRaw).toContain(".fc-rail");
    expect(popupCssRaw).toContain("pointer-events: none");

    const themeStyle = document.createElement("style");
    themeStyle.textContent = themeCssRaw;
    document.head.appendChild(themeStyle);
    const chromeStyle = document.createElement("style");
    chromeStyle.textContent = chromeCssRaw;
    document.head.appendChild(chromeStyle);

    document.documentElement.setAttribute("data-view-mode", "desktop");
    document.documentElement.setAttribute("data-theme", "dark");

    const geometry = {
      host: { x: 600, y: 0, width: 600, height: 800 },
      strip: { x: 600, y: 0, width: 600, height: 52 },
      rail: { x: 600, y: 52, width: 54, height: 748 },
      page: { x: 654, y: 52, width: 546, height: 748 },
      urlBox: { x: 700, y: 8, width: 320, height: 34 },
    };
    const { fixtures, popupsHandle } = createViewPoolRig({ width: 1200, height: 800 }, { includePopupCss: true });
    const container = document.createElement("div");
    document.body.appendChild(container);
    stubChromeGeometry(container, geometry);

    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
      document.documentElement.removeAttribute("data-view-mode");
    });

    const actions = createMockActions();
    const recordedByTheme: Record<"dark" | "light", Record<string, string>> = { dark: {}, light: {} };

    for (const theme of ["dark", "light"] as const) {
      document.documentElement.setAttribute("data-theme", theme);
      await act(async () => {
        await Promise.resolve();
      });

      // Slot document roots stay transparent and pointer-events: none (popup.css invariants).
      for (const slotId of POPUP_LAYER_SLOT_IDS) {
        const slotDoc = fixtures.slotDocs[slotId];
        const slotWin = fixtures.slotWins[slotId];
        expect(slotDoc.documentElement.getAttribute("data-theme")).toBe(theme);
        expect(slotDoc.documentElement.getAttribute("data-view-mode")).toBe("desktop");
        const htmlCs = slotWin.getComputedStyle(slotDoc.documentElement);
        const bodyCs = slotWin.getComputedStyle(slotDoc.body);
        const rootCs = slotWin.getComputedStyle(slotDoc.getElementById(POPUP_LAYER_ROOT_ID)!);
        expect(htmlCs.backgroundColor).toMatch(/^(?:transparent|rgba\(0,\s*0,\s*0,\s*0\))$/u);
        expect(bodyCs.backgroundColor).toMatch(/^(?:transparent|rgba\(0,\s*0,\s*0,\s*0\))$/u);
        expect(rootCs.backgroundColor).toMatch(/^(?:transparent|rgba\(0,\s*0,\s*0,\s*0\))$/u);
        expect(htmlCs.pointerEvents).toBe("none");
        expect(bodyCs.pointerEvents).toBe("none");
        expect(rootCs.pointerEvents).toBe("none");
      }

      const baseCollapsed = buildPreviewSnapshot({
        mode: "managed",
        layout: "vertical-collapsed",
        scenario: "active",
        surfaceMode: "pane",
        lang: "ko",
        platform: "darwin",
        spaceId: "default",
        activeTabId: "tab-1",
      });
      const basePinned = buildPreviewSnapshot({
        mode: "managed",
        layout: "vertical-pinned",
        scenario: "active",
        surfaceMode: "pane",
        lang: "ko",
        platform: "darwin",
        spaceId: "default",
        activeTabId: "tab-1",
      });

      // 1) Docked pinned vertical rail + chrome frame + strip + page area.
      act(() => {
        root.render(
          <BrowserChrome
            key={`${theme}-pinned`}
            state={basePinned}
            actions={actions}
            popups={popupsHandle.slot}
            chromePool={popupsHandle.chromePool}
            onPageAreaElement={() => undefined}
          />,
        );
      });
      recordedByTheme[theme].chromeFrame = checkOpaquePanelBackground(
        container.querySelector<HTMLElement>(".fc-chrome"),
        `${theme} .fc-chrome`,
      );
      recordedByTheme[theme].strip = checkOpaquePanelBackground(
        container.querySelector<HTMLElement>(".fc-strip"),
        `${theme} .fc-strip`,
      );
      recordedByTheme[theme].pinnedRail = checkOpaquePanelBackground(
        container.querySelector<HTMLElement>(".fc-rail.is-pinned.is-open"),
        `${theme} pinned .fc-rail`,
      );
      recordedByTheme[theme].pageArea = checkOpaquePanelBackground(
        container.querySelector<HTMLElement>(".fc-page-area"),
        `${theme} .fc-page-area`,
      );

      // 2) Vertical tab rail hover flyout (`slot="rail"`).
      act(() => {
        root.render(
          <BrowserChrome
            key={`${theme}-flyout`}
            state={baseCollapsed}
            actions={actions}
            popups={popupsHandle.slot}
            chromePool={popupsHandle.chromePool}
            onPageAreaElement={() => undefined}
            initialPopover={{ kind: "rail-flyout" }}
          />,
        );
      });
      recordedByTheme[theme].railFlyout = checkOpaquePanelBackground(
        fixtures.slotDocs.rail.querySelector<HTMLElement>(".fc-rail-flyout"),
        `${theme} TabRailFlyout .fc-rail-flyout`,
      );

      // 3) Spaces popover (`slot="primary"`).
      act(() => {
        root.render(
          <BrowserChrome
            key={`${theme}-spaces`}
            state={baseCollapsed}
            actions={actions}
            popups={popupsHandle.slot}
            chromePool={popupsHandle.chromePool}
            onPageAreaElement={() => undefined}
            initialPopover={{ kind: "spaces" }}
          />,
        );
      });
      recordedByTheme[theme].spaces = checkOpaquePanelBackground(
        fixtures.slotDocs.primary.querySelector<HTMLElement>(".fc-spaces-screen"),
        `${theme} SpacesPopover .fc-spaces-screen`,
      );

      // 4) More menu (`slot="primary"`).
      act(() => {
        root.render(
          <BrowserChrome
            key={`${theme}-menu`}
            state={baseCollapsed}
            actions={actions}
            popups={popupsHandle.slot}
            chromePool={popupsHandle.chromePool}
            onPageAreaElement={() => undefined}
            initialPopover={{ kind: "menu" }}
          />,
        );
      });
      recordedByTheme[theme].moreMenu = checkOpaquePanelBackground(
        fixtures.slotDocs.primary.querySelector<HTMLElement>(".fc-menu"),
        `${theme} MoreMenu .fc-menu`,
      );

      // 5) Tabs context menu (`slot="primary"`).
      act(() => {
        root.render(
          <BrowserChrome
            key={`${theme}-tabs-menu`}
            state={baseCollapsed}
            actions={actions}
            popups={popupsHandle.slot}
            chromePool={popupsHandle.chromePool}
            onPageAreaElement={() => undefined}
            initialPopover={{ kind: "tabs-menu", x: 640, y: 90 }}
          />,
        );
      });
      recordedByTheme[theme].tabsMenu = checkOpaquePanelBackground(
        fixtures.slotDocs.primary.querySelector<HTMLElement>(".fc-menu.fc-tabs-menu"),
        `${theme} TabsContextMenu .fc-tabs-menu`,
      );

      // 6) Address suggestions popover (`slot="primary"`).
      act(() => {
        root.render(
          <BrowserChrome
            key={`${theme}-suggestions`}
            state={baseCollapsed}
            actions={actions}
            popups={popupsHandle.slot}
            chromePool={popupsHandle.chromePool}
            onPageAreaElement={() => undefined}
            initialPopover={{ kind: "suggestions", query: "fleet" }}
            initialSuggestions={[{ value: "https://fleet.dev", title: "Fleet", favicon: null, history: true }]}
          />,
        );
      });
      recordedByTheme[theme].suggestions = checkOpaquePanelBackground(
        fixtures.slotDocs.primary.querySelector<HTMLElement>(".fc-suggestions"),
        `${theme} SuggestionsPopover .fc-suggestions`,
      );

      // 7) Page dialog (`slot="primary"`).
      act(() => {
        root.render(
          <BrowserChrome
            key={`${theme}-page-dialog`}
            state={baseCollapsed}
            actions={actions}
            popups={popupsHandle.slot}
            chromePool={popupsHandle.chromePool}
            onPageAreaElement={() => undefined}
            previewPromptDialog={{ id: "dlg-bg", type: "alert", message: "Alert check" }}
          />,
        );
      });
      recordedByTheme[theme].pageDialog = checkOpaquePanelBackground(
        fixtures.slotDocs.primary.querySelector<HTMLElement>(".fc-dialog"),
        `${theme} PageDialogCard .fc-dialog`,
      );

      // 8) Password save card (`slot="primary"`).
      act(() => {
        root.render(
          <BrowserChrome
            key={`${theme}-pw-save`}
            state={{
              ...baseCollapsed,
              passwordPrompt: {
                id: "pw-bg",
                tabId: "tab-1",
                mode: "save",
                origin: "https://app.fleet.test",
                username: "dev@fleet.test",
                maskedLength: 8,
                hasPassword: true,
                canReveal: true,
              },
            }}
            actions={actions}
            popups={popupsHandle.slot}
            chromePool={popupsHandle.chromePool}
            onPageAreaElement={() => undefined}
          />,
        );
      });
      recordedByTheme[theme].passwordSave = checkOpaquePanelBackground(
        fixtures.slotDocs.primary.querySelector<HTMLElement>(".fc-dialog"),
        `${theme} PasswordSaveCard .fc-dialog`,
      );

      // 9) Remote permission card (`slot="primary"`).
      act(() => {
        root.render(
          <BrowserChrome
            key={`${theme}-remote-perm`}
            state={{
              ...baseCollapsed,
              viewOnly: {
                place: "Remote Server",
                status: "connected",
                control: true,
                permissionPrompts: [
                  { id: "perm-bg", tabId: "tab-1", origin: "https://app.fleet.test", permission: "notifications" },
                ],
              },
            }}
            actions={actions}
            popups={popupsHandle.slot}
            chromePool={popupsHandle.chromePool}
            onPageAreaElement={() => undefined}
          />,
        );
      });
      recordedByTheme[theme].remotePermission = checkOpaquePanelBackground(
        fixtures.slotDocs.primary.querySelector<HTMLElement>(".fc-dialog"),
        `${theme} RemotePermissionCard .fc-dialog`,
      );

      // 10) Annotate editor toolbar & hovercard (`slot="primary"`).
      act(() => {
        root.render(
          <BrowserChrome
            key={`${theme}-annotate`}
            state={baseCollapsed}
            actions={actions}
            popups={popupsHandle.slot}
            chromePool={popupsHandle.chromePool}
            onPageAreaElement={() => undefined}
            initialModal={{ kind: "annotate" }}
            initialAnnotateHover={{
              tag: "button",
              id: "ok",
              classes: [],
              box: { x: 20, y: 120, width: 80, height: 32 },
              component: null,
              styles: { color: "rgb(0, 0, 0)", "font-size": "14px", "font-family": "sans-serif" },
            }}
          />,
        );
      });
      recordedByTheme[theme].annotateBar = checkOpaquePanelBackground(
        fixtures.slotDocs.primary.querySelector<HTMLElement>(".fc-sketchbar"),
        `${theme} AnnotateOverlay .fc-sketchbar`,
      );
      recordedByTheme[theme].annotateHover = checkOpaquePanelBackground(
        fixtures.slotDocs.primary.querySelector<HTMLElement>(".fc-hovercard"),
        `${theme} AnnotateOverlay .fc-hovercard`,
      );

      // 11) Toast (`slot="toast"`) and ControlGuard pill (`slot="guard"`).
      act(() => {
        root.render(
          <BrowserChrome
            key={`${theme}-toast-guard`}
            state={{
              ...baseCollapsed,
              info: { text: "Saved" },
              control: { holder: "agent", spaceId: "default", reason: null, pointer: null },
            }}
            actions={actions}
            popups={popupsHandle.slot}
            chromePool={popupsHandle.chromePool}
            onPageAreaElement={() => undefined}
          />,
        );
      });
      recordedByTheme[theme].toast = checkOpaquePanelBackground(
        fixtures.slotDocs.toast.querySelector<HTMLElement>(".fc-toast"),
        `${theme} ChromeToast .fc-toast`,
      );
      recordedByTheme[theme].guardPill = checkOpaquePanelBackground(
        fixtures.slotDocs.guard.querySelector<HTMLElement>(".fc-guard-pill"),
        `${theme} ControlGuard .fc-guard-pill`,
      );
    }

    expect(failures, `Non-opaque or unresolved chrome panel backgrounds:\n${failures.join("\n")}`).toEqual([]);

    // Dark and light themes must paint distinct theme-appropriate surface colors.
    expect(recordedByTheme.dark.railFlyout).not.toBe(recordedByTheme.light.railFlyout);
    expect(recordedByTheme.dark.spaces).not.toBe(recordedByTheme.light.spaces);
    expect(recordedByTheme.dark.railFlyout).toBe(recordedByTheme.dark.spaces);
    expect(recordedByTheme.light.railFlyout).toBe(recordedByTheme.light.spaces);
  });
});
