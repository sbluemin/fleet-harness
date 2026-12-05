// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindConsoleAreaElement, bindConsoleAreaPopupRoot, createConsoleAreaPopupSlot } from "@fleet-console/ui/console-area";
import {
  PopupLayerProvider,
  PopupPortal,
  usePopupDismiss,
  usePopupLayerId,
  type PopupLayerController,
} from "@fleet-console/ui/popup-layer";
import { closeTopBackLayer, pushBackLayer } from "../../../core/client/src/chrome/mobile/mobile-back.js";
import { setMobileDestination } from "../../../core/client/src/chrome/mobile/mobile-store.js";
import { __setViewportNarrowForTests } from "../../../core/client/src/integration/view-mode-store.js";
import { bindActiveServerForTest, bindScreenSlotsForTest, bindTestStorage, createFakeScreenSlots, createFakeServerConnection } from "../../../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../../../core/client/src/runtime/server-store.js";
import { registerContextRailProvider } from "../../workspace/client/conversation/context-rail/registry.js";
import type { PaneContext } from "../../workspace/shared/pane.js";

vi.mock("../../workspace/client/sidebar/unified-sidebar.js", () => ({
  useUnifiedSidebar: () => ({
    active: true,
    layout: null,
    machines: [
      { consoleId: "home", home: true, label: "Home", address: null, status: "ready", creatable: true },
      { consoleId: "remote-1", home: false, label: "Studio Mac", address: "studio.local", status: "ready", creatable: true },
    ],
    rows: [],
    run: () => {},
    createCommodore: async () => ({ v: 1 as const, request: "noop", consoleId: "home", ok: false as const, reason: "unsupported" as const }),
  }),
}));

import { CommodoreCreateDialog } from "./commodore-create-modal.js";
import { CommodoreDeleteDialog } from "./commodore-delete-modal.js";
import type { CommodoreDeleteFrame } from "./commodore-delete-body.js";
import { replaceCommodoreList } from "./commodore-list.js";
import { MobileCommodore } from "./commodore-mobile.js";
import { GlobalPluginsEntry, GlobalPluginsHost, MobileGlobalPluginsRow } from "./commodore-plugins.js";
import { __resetStageViewStoreForTests, isStageViewOpen } from "../../workspace/client/conversation/stage-view-store.js";
import { CommodoreRoutines } from "./commodore-routines.js";
import { installCommodoreState, loadCommodore, openCommodoreMobile } from "./commodore-state.js";
import type { CommodoreClientDeps } from "./deps.js";
import { installTaskforces, loadTaskforce, refreshTaskforces } from "./taskforce/state.js";
import { openTaskforce, TaskforceCreateDialog, TaskforceHost } from "./taskforce/taskforce.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let mountNode: HTMLDivElement | null = null;
let popupHost: HTMLDivElement | null = null;
const cleanups: Array<() => void> = [];

afterEach(() => {
  act(() => root?.unmount());
  mountNode?.remove();
  popupHost?.remove();
  root = null;
  mountNode = null;
  popupHost = null;
  while (cleanups.length > 0) cleanups.pop()?.();
  vi.restoreAllMocks();
});

function setupHost(withProvider: boolean) {
  const prevScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  if (typeof globalThis.CSS === "undefined") {
    vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/["\\]/g, "\\$&") });
  }
  cleanups.push(() => {
    HTMLElement.prototype.scrollIntoView = prevScrollIntoView;
    vi.unstubAllGlobals();
  });

  const testStorage = bindTestStorage();
  cleanups.push(() => testStorage.unbind());

  const fake = createFakeScreenSlots();
  cleanups.push(bindScreenSlotsForTest(fake.slots));

  popupHost = document.createElement("div");
  document.body.append(popupHost);
  fake.popups.root.set(popupHost);

  mountNode = document.createElement("div");
  document.body.append(mountNode);
  root = createRoot(mountNode);

  const wrap = (node: React.ReactNode) =>
    withProvider
      ? <PopupLayerProvider slot={fake.slots.popups} screenRoot={mountNode}>{node}</PopupLayerProvider>
      : node;

  const hostContainer = withProvider ? popupHost : document.body;
  return { fake, wrap, hostContainer };
}

function pointerDown(target: Element) {
  act(() => {
    target.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
  });
}

function pressEscape() {
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
}

function installFakeCommodoreDeps(request: (path: string, init?: RequestInit) => Promise<Response>) {
  return installCommodoreState({
    api: {
      fetch: (path: string, init?: RequestInit) => request(path, init),
      url: (path: string) => path,
    },
    consoleEvents: {
      subscribe: () => () => {},
      onReconnect: () => () => {},
    },
    consoleState: {
      subscribe: () => () => {},
      getConnection: () => "live",
    },
    experiments: {
      read: () => ({ commodore: true }),
      subscribe: () => () => {},
    },
  } as unknown as CommodoreClientDeps);
}

describe("commodore & taskforce popup-layer stacking (P2a + P2b)", () => {
  for (const withProvider of [false, true]) {
    const mode = withProvider ? "with PopupLayerProvider" : "unprovided fallback";

    it(`closes MemberPicker before TaskforceCreateDialog on scrim click and Escape (${mode})`, () => {
      const { fake, wrap, hostContainer } = setupHost(withProvider);
      const onClose = vi.fn();

      function Harness() {
        const [open, setOpen] = useState(true);
        if (!open) return null;
        return (
          <TaskforceCreateDialog
            onClose={() => {
              onClose();
              setOpen(false);
            }}
            adapter={{
              candidates: [
                { id: "c1", name: "Alpha", avatar: null },
                { id: "c2", name: "Beta", avatar: null },
              ],
              create: async () => "tf-1",
            }}
          />
        );
      }

      act(() => { root!.render(wrap(<Harness />)); });

      const scrim = hostContainer.querySelector<HTMLElement>(".taskforce-scrim");
      const dialog = hostContainer.querySelector<HTMLElement>(".taskforce-dialog");
      expect(scrim).not.toBeNull();
      expect(dialog).not.toBeNull();
      if (withProvider) {
        expect(popupHost!.contains(dialog!)).toBe(true);
        expect(fake.popups.getHoldCount()).toBe(1);
      }

      // Open nested MemberPicker via the "+ Add" trigger inside TaskforceCreateDialog.
      const addButton = dialog!.querySelector<HTMLButtonElement>(".commodore-theaters-add");
      expect(addButton).not.toBeNull();
      act(() => { addButton!.click(); });

      const picker = hostContainer.querySelector<HTMLElement>(".taskforce-picker");
      expect(picker).not.toBeNull();
      if (withProvider) {
        expect(popupHost!.contains(picker!)).toBe(true);
        expect(fake.popups.getHoldCount()).toBe(2);
      }

      // Clicking the parent scrim must close ONLY MemberPicker (fixes canary double-close bug).
      pointerDown(scrim!);
      expect(hostContainer.querySelector(".taskforce-picker")).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
      expect(hostContainer.querySelector(".taskforce-dialog")).not.toBeNull();
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(1);

      // Reopen MemberPicker and verify LIFO Escape: first closes picker, second closes dialog.
      act(() => { addButton!.click(); });
      expect(hostContainer.querySelector(".taskforce-picker")).not.toBeNull();
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(2);

      pressEscape();
      expect(hostContainer.querySelector(".taskforce-picker")).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(addButton);
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(1);

      pressEscape();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(hostContainer.querySelector(".taskforce-dialog")).toBeNull();
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(0);
    });

    it(`closes CommodoreCreateMachineSelect before CommodoreCreateDialog on scrim click (${mode})`, () => {
      const { fake, wrap, hostContainer } = setupHost(withProvider);
      const onClose = vi.fn();

      function Harness() {
        const [open, setOpen] = useState(true);
        if (!open) return null;
        return (
          <CommodoreCreateDialog
            onClose={() => {
              onClose();
              setOpen(false);
            }}
          />
        );
      }

      act(() => { root!.render(wrap(<Harness />)); });

      const scrim = hostContainer.querySelector<HTMLElement>(".commodore-create-scrim");
      const dialog = hostContainer.querySelector<HTMLElement>(".commodore-create");
      expect(scrim).not.toBeNull();
      expect(dialog).not.toBeNull();
      if (withProvider) {
        expect(popupHost!.contains(dialog!)).toBe(true);
        expect(fake.popups.getHoldCount()).toBe(1);
      }

      const machineTrigger = dialog!.querySelector<HTMLButtonElement>(".commodore-create-machine .fc-select__trigger");
      expect(machineTrigger).not.toBeNull();
      act(() => { machineTrigger!.click(); });

      const machinePopup = hostContainer.querySelector<HTMLElement>(".commodore-create-machine-popup");
      expect(machinePopup).not.toBeNull();
      if (withProvider) {
        expect(popupHost!.contains(machinePopup!)).toBe(true);
        expect(fake.popups.getHoldCount()).toBe(2);
      }

      // Clicking the parent scrim must close ONLY the machine dropdown (fixes canary double-close bug).
      pointerDown(scrim!);
      expect(hostContainer.querySelector(".commodore-create-machine-popup")).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
      expect(hostContainer.querySelector(".commodore-create")).not.toBeNull();
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(1);

      // Clicking the scrim again now closes CommodoreCreateDialog.
      pointerDown(scrim!);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(hostContainer.querySelector(".commodore-create")).toBeNull();
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(0);
    });

    it(`gates outside pointer dismiss on step 1 only for CommodoreDeleteDialog (${mode})`, () => {
      const { fake, wrap, hostContainer } = setupHost(withProvider);
      const closeStep1 = vi.fn();
      const closeStep2 = vi.fn();

      const makeFrame = (step: 1 | 2, close: () => void): CommodoreDeleteFrame => ({
        title: "Delete commodore",
        closeLabel: "Close",
        questionId: "q-id",
        step,
        busy: false,
        body: <p id="q-id">Confirm?</p>,
        footer: <button type="button" onClick={close}>Cancel</button>,
        close,
        back: close,
      });

      act(() => { root!.render(wrap(<CommodoreDeleteDialog frame={makeFrame(1, closeStep1)} />)); });
      const scrim1 = hostContainer.querySelector<HTMLElement>(".commodore-delete-scrim");
      expect(scrim1).not.toBeNull();
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(1);

      pointerDown(scrim1!);
      expect(closeStep1).toHaveBeenCalledTimes(1);

      act(() => { root!.render(wrap(<CommodoreDeleteDialog frame={makeFrame(2, closeStep2)} />)); });
      const scrim2 = hostContainer.querySelector<HTMLElement>(".commodore-delete-scrim");
      pointerDown(scrim2!);
      expect(closeStep2).not.toHaveBeenCalled();

      pressEscape();
      expect(closeStep2).toHaveBeenCalledTimes(1);

      act(() => { root!.render(wrap(null)); });
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(0);
    });

    it(`uses passive show() for GlobalPluginsEntry tooltip, routes desktop entry to stage without modal hold, and preserves PluginPalette multi-step Escape (${mode})`, async () => {
      const { fake, wrap, hostContainer } = setupHost(withProvider);
      const testStorage = bindTestStorage();
      cleanups.push(() => testStorage.unbind());
      cleanups.push(() => __resetStageViewStoreForTests());

      const conn = createFakeServerConnection({
        id: "srv-p2b",
        kind: "home",
        status: "open",
        onRequest: (path) => {
          if (path.endsWith("/commodore/marketplaces/list")) {
            return Response.json({
              marketplaces: [{ name: "official", enabled: true, pluginCount: 1 }],
              plugins: [{ id: "demo@official", name: "demo", displayName: "Demo Plugin", marketplace: "official", description: "Demo" }],
            });
          }
          if (path.endsWith("/commodore/plugins/global/list")) {
            return Response.json({ plugins: [], objectiveExcluded: [], installedBy: {} });
          }
          if (path.endsWith("/commodore/plugins/detail")) {
            return Response.json({
              plugin: {
                id: "demo@official",
                name: "demo",
                displayName: "Demo Plugin",
                marketplace: "official",
                description: "Demo",
              },
            });
          }
          return Response.json({});
        },
      });
      const server = createServerStore({ connection: conn, screenStorage: testStorage.storage });
      cleanups.push(() => server.dispose());
      cleanups.push(bindActiveServerForTest(server));

      cleanups.push(installFakeCommodoreDeps((path, init) => conn.request(path, init)));

      await act(async () => {
        root!.render(wrap(
          <>
            <div className="is-compact">
              <GlobalPluginsEntry />
            </div>
            <MobileGlobalPluginsRow />
            <GlobalPluginsHost />
          </>,
        ));
        await Promise.resolve();
        await Promise.resolve();
      });

      const pill = mountNode!.querySelector<HTMLButtonElement>(".commodore-plugins-nav");
      const mobileRow = mountNode!.querySelector<HTMLButtonElement>(".mobile-group-row");
      expect(pill).not.toBeNull();
      expect(mobileRow).not.toBeNull();

      // Focusing the compact pill opens its passive tooltip via show() without acquiring a modal hold().
      act(() => { pill!.focus(); });
      const tooltip = hostContainer.querySelector<HTMLElement>(".commodore-plugins-nav-tip");
      expect(tooltip).not.toBeNull();
      if (withProvider) {
        expect(popupHost!.contains(tooltip!)).toBe(true);
        expect(fake.popups.getShowCount()).toBe(1);
        expect(fake.popups.getHoldCount()).toBe(0);
      }

      // Clicking the desktop left-nav pill closes the tooltip and opens the stage view without a blocking modal hold.
      await act(async () => {
        pill!.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(hostContainer.querySelector(".commodore-plugins-nav-tip")).toBeNull();
      expect(isStageViewOpen("global-plugins")).toBe(true);
      expect(pill!.getAttribute("aria-current")).toBe("page");
      expect(hostContainer.querySelector(".commodore-palette")).toBeNull();
      if (withProvider) {
        expect(fake.popups.getShowCount()).toBe(0);
        expect(fake.popups.getHoldCount()).toBe(0);
        expect(document.documentElement.hasAttribute("data-modal-open")).toBe(false);
      }

      // Clicking the explicit mobile/palette entry still opens the blocking PluginPalette modal.
      await act(async () => {
        mobileRow!.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      const palette = hostContainer.querySelector<HTMLElement>(".commodore-palette");
      expect(palette).not.toBeNull();
      if (withProvider) {
        expect(popupHost!.contains(palette!)).toBe(true);
        expect(fake.popups.getHoldCount()).toBe(1);
        expect(document.documentElement.hasAttribute("data-modal-open")).toBe(true);
      }

      // Open plugin detail view so we can verify multi-step Escape (detail -> list -> close).
      const pluginBtn = palette!.querySelector<HTMLButtonElement>('[data-plugin-id="demo@official"]');
      expect(pluginBtn).not.toBeNull();
      await act(async () => {
        pluginBtn!.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(palette!.querySelector(".commodore-plugin-detail")).not.toBeNull();

      // A document bubble listener (like map-view's Escape handler) must not see Escape consumed by popup-layer.
      const leakedBubble = vi.fn();
      document.addEventListener("keydown", leakedBubble);
      cleanups.push(() => document.removeEventListener("keydown", leakedBubble));

      // Escape #1 returns from detail view to list view without closing PluginPalette.
      pressEscape();
      expect(leakedBubble).not.toHaveBeenCalled();
      expect(hostContainer.querySelector(".commodore-palette")).not.toBeNull();
      expect(hostContainer.querySelector(".commodore-plugin-detail")).toBeNull();
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(1);

      // Escape #2 closes PluginPalette and restores focus to the opener button.
      pressEscape();
      expect(leakedBubble).not.toHaveBeenCalled();
      expect(hostContainer.querySelector(".commodore-palette")).toBeNull();
      expect(document.activeElement).toBe(mobileRow);
      if (withProvider) {
        expect(fake.popups.getHoldCount()).toBe(0);
        expect(document.documentElement.hasAttribute("data-modal-open")).toBe(false);
      }
    });

    it(`routes CommodoreRoutines context menu through popup-layer and restores focus on Escape (${mode})`, async () => {
      const { fake, wrap, hostContainer } = setupHost(withProvider);
      const testStorage = bindTestStorage();
      cleanups.push(() => testStorage.unbind());

      const conn = createFakeServerConnection({
        id: "srv-p2b-routines",
        kind: "home",
        status: "open",
        onRequest: (path) => {
          if (path.endsWith("/commodore/state")) {
            return Response.json({
              state: {
                commodoreId: "cmd-r1",
                description: "",
                asks: [],
                routines: [{
                  id: "rtn-1",
                  name: "Morning check",
                  task: "Check status",
                  enabled: true,
                  schedule: { kind: "every", minutes: 60 },
                }],
              },
              run: { running: false, routineNextRuns: {} },
              defaults: { model: null, effort: null },
            });
          }
          return Response.json({});
        },
      });
      const server = createServerStore({ connection: conn, screenStorage: testStorage.storage });
      cleanups.push(() => server.dispose());
      cleanups.push(bindActiveServerForTest(server));

      cleanups.push(installFakeCommodoreDeps((path, init) => conn.request(path, init)));

      await act(async () => {
        root!.render(wrap(<CommodoreRoutines commodoreId="cmd-r1" language="en" />));
        await loadCommodore("cmd-r1", true);
      });

      const row = mountNode!.querySelector<HTMLElement>(".commodore-routines-row");
      expect(row).not.toBeNull();

      act(() => { row!.click(); });
      const menu = hostContainer.querySelector<HTMLElement>(".commodore-routines-menu");
      expect(menu).not.toBeNull();
      if (withProvider) {
        expect(popupHost!.contains(menu!)).toBe(true);
        expect(fake.popups.getHoldCount()).toBe(1);
      }

      pressEscape();
      expect(hostContainer.querySelector(".commodore-routines-menu")).toBeNull();
      expect(document.activeElement).toBe(row);
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(0);
    });
  }
});

const STYLES_DIR = resolve(import.meta.dirname, "../../../core/client/src/styles");
const MOBILE_SHEET_STACKING_CSS = [
  readFileSync(resolve(STYLES_DIR, "theme.css"), "utf8"),
  readFileSync(resolve(STYLES_DIR, "layout.css"), "utf8"),
  readFileSync(resolve(STYLES_DIR, "components.css"), "utf8"),
  readFileSync(resolve(STYLES_DIR, "mobile.css"), "utf8"),
  readFileSync(resolve(import.meta.dirname, "../../objectives/client/result-window.css"), "utf8"),
  readFileSync(resolve(import.meta.dirname, "taskforce/taskforce.css"), "utf8"),
].join("\n");

function resolveComputedZIndex(el: Element): number {
  const raw = getComputedStyle(el).zIndex.trim();
  const direct = Number(raw);
  if (Number.isFinite(direct)) return direct;
  // jsdom keeps CSS custom properties inside `var(...)` / `calc(...)` verbatim; resolve against theme/layout tokens.
  const vars: Record<string, number> = {
    "--z-overlay": 100,
    "--z-select-popover": 40,
    "--z-floating": 60,
    "--z-lightbox": 104,
  };
  const substituted = raw.replace(/var\((--[a-z0-9-]+)(?:\s*,\s*([^)]+))?\)/gi, (_m, name: string, fallback?: string) => {
    const val = vars[name];
    return val !== undefined ? String(val) : (fallback ?? "0");
  });
  const calcMatch = /^calc\(\s*(-?\d+(?:\.\d+)?)\s*([+-])\s*(-?\d+(?:\.\d+)?)\s*\)$/.exec(substituted);
  if (calcMatch) {
    const a = Number(calcMatch[1]);
    const b = Number(calcMatch[3]);
    return calcMatch[2] === "+" ? a + b : a - b;
  }
  return Number(substituted);
}

function setupConsoleAreaHost() {
  const prevScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  if (typeof globalThis.CSS === "undefined") {
    vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/["\\]/g, "\\$&") });
  }
  const styleEl = document.createElement("style");
  styleEl.textContent = MOBILE_SHEET_STACKING_CSS;
  document.head.append(styleEl);

  const frame = document.createElement("div");
  frame.className = "console-layout-frame";
  const consoleArea = document.createElement("div");
  consoleArea.className = "console-area";
  const shell = document.createElement("div");
  shell.className = "console-shell";
  const popupRoot = document.createElement("div");
  popupRoot.className = "console-area-popup-root";
  consoleArea.append(shell, popupRoot);
  frame.append(consoleArea);
  document.body.append(frame);
  const unbindArea = bindConsoleAreaElement(consoleArea);
  const unbindPopupRoot = bindConsoleAreaPopupRoot(popupRoot);

  const testStorage = bindTestStorage();
  const fake = createFakeScreenSlots({ popupRoot: document.body });
  const unbindSlots = bindScreenSlotsForTest(fake.slots);
  const consoleAreaSlot = createConsoleAreaPopupSlot(() => frame);

  let controller: PopupLayerController | null = null;
  const handleController = (next: PopupLayerController | null) => {
    controller = next;
  };
  const hostRoot = createRoot(shell);
  let unmounted = false;
  const unmount = () => {
    if (unmounted) return;
    unmounted = true;
    act(() => hostRoot.unmount());
  };
  const render = (node: React.ReactNode) => {
    hostRoot.render(
      <PopupLayerProvider slot={consoleAreaSlot} screenRoot={frame} onController={handleController}>
        {node}
      </PopupLayerProvider>,
    );
  };

  cleanups.push(() => {
    unmount();
    unbindPopupRoot();
    unbindArea();
    frame.remove();
    styleEl.remove();
    unbindSlots();
    testStorage.unbind();
    HTMLElement.prototype.scrollIntoView = prevScrollIntoView;
    vi.unstubAllGlobals();
  });

  return {
    fake,
    testStorage,
    consoleArea,
    shell,
    popupRoot,
    render,
    unmount,
    getController: () => controller,
  };
}

function ChildModalPopup({ open, onClose }: { readonly open: boolean; readonly onClose: () => void }) {
  const layerId = usePopupLayerId();
  const cardRef = useRef<HTMLDivElement | null>(null);
  usePopupDismiss({
    open,
    layerId,
    surfaceRef: cardRef,
    outsidePolicy: "topmost",
    onDismiss: onClose,
  });
  return (
    <PopupPortal open={open} layerId={layerId} mode="modal">
      <div ref={cardRef} className="test-sheet-child-popup" role="dialog">
        Child popup
      </div>
    </PopupPortal>
  );
}

describe("Feature B mobile sheets on shared MobileSheet PopupPortal (commodore-mobile & taskforce)", () => {
  it("mounts CommodoreMobile routing pool sheet in console-area-popup-root with 220ms exit, single-layer mobile back, dismissAllLayers, and child Escape LIFO", async () => {
    vi.useFakeTimers();
    try {
      const host = setupConsoleAreaHost();
      const conn = createFakeServerConnection({
        id: "srv-cm-mobile-sheet",
        kind: "home",
        status: "open",
        onRequest: (path) => {
          if (path.endsWith("/commodore/state")) {
            return Response.json({
              state: {
                commodoreId: "cmd-m1",
                description: "",
                asks: [],
                routines: [],
              },
              run: {
                phase: "idle",
                totals: { session: 2, costUsd: 0.25 },
                routineNextRuns: {},
              },
              defaults: { model: "claude-sonnet", effort: "medium" },
            });
          }
          if (path.endsWith("/commodore/transcript")) {
            return Response.json({ entries: [], hasMore: false });
          }
          return Response.json({});
        },
      });
      const server = createServerStore({ connection: conn, screenStorage: host.testStorage.storage });
      cleanups.push(() => server.dispose());
      cleanups.push(bindActiveServerForTest(server));

      let openedParams: Record<string, string> = {};
      const deps = {
        api: {
          fetch: (path: string, init?: RequestInit) => conn.request(path, init),
          url: (path: string) => path,
        },
        chat: {
          Conversation: () => <div className="stub-conv" />,
          Transcript: () => null,
          ComposerTopEntries: () => null,
        },
        consoleEvents: {
          subscribe: () => () => {},
          onReconnect: () => () => {},
        },
        consoleState: {
          subscribe: () => () => {},
          getConnection: () => "live",
        },
        experiments: {
          read: () => ({ commodore: true }),
          subscribe: () => () => {},
        },
        models: {
          load: async () => undefined,
          read: () => null,
          subscribe: () => () => {},
        },
        rail: {
          open: (_entryId: string, params?: Record<string, string>) => {
            openedParams = params ?? {};
          },
        },
      } as unknown as CommodoreClientDeps;

      cleanups.push(installCommodoreState(deps));
      cleanups.push(host.unmount);
      replaceCommodoreList([{
        commodoreId: "cmd-m1",
        alias: "Admiral Mobile",
        theaters: [{ theaterId: "th-m1", label: "Harbor", missing: false }],
      }] as unknown as Parameters<typeof replaceCommodoreList>[0], server);
      openCommodoreMobile("settings", "cmd-m1", true);

      const paneCtx = {
        language: "en",
        visible: true,
        params: openedParams,
        panes: { replaceParams: vi.fn(), open: vi.fn() },
        mobileBar: {
          set: vi.fn(),
          leave: (collapse: () => void, go: () => void) => { collapse(); go(); },
        },
      } as unknown as PaneContext;

      let setChildOpen!: (open: boolean) => void;
      function Harness() {
        const [childOpen, _setChildOpen] = useState(false);
        setChildOpen = _setChildOpen;
        return (
          <>
            <MobileCommodore ctx={paneCtx} />
            <ChildModalPopup open={childOpen} onClose={() => _setChildOpen(false)} />
          </>
        );
      }

      await act(async () => {
        host.render(<Harness />);
        await loadCommodore("cmd-m1", true);
        await Promise.resolve();
        await Promise.resolve();
      });

      const trigger = host.shell.querySelector<HTMLButtonElement>(".objectives-cm-pool-trigger");
      expect(trigger).not.toBeNull();

      // 1. Open -> renders inside console-area-popup-root (NOT inside .console-shell or raw body), marks modal open without holding full-window slot.
      act(() => { trigger!.click(); });
      const sheet = host.popupRoot.querySelector<HTMLElement>(".mobile-sheet");
      const scrim = host.popupRoot.querySelector<HTMLElement>(".mobile-sheet-scrim");
      expect(sheet).not.toBeNull();
      expect(scrim).not.toBeNull();
      expect(host.consoleArea.contains(sheet!)).toBe(true);
      expect(host.popupRoot.querySelector(".objectives-cm-pool-sheet-head")).not.toBeNull();
      expect(host.shell.querySelector(".mobile-sheet")).toBeNull();
      expect(document.documentElement.hasAttribute("data-modal-open")).toBe(true);
      expect(host.fake.popups.getHoldCount()).toBe(0);

      // 2. Escape triggers 220ms exit animation (still mounted at 219ms, unmounted at 220ms).
      pressEscape();
      expect(host.popupRoot.querySelector(".mobile-sheet.is-leaving")).not.toBeNull();
      act(() => { vi.advanceTimersByTime(219); });
      expect(host.popupRoot.querySelector(".mobile-sheet")).not.toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      expect(host.popupRoot.querySelector(".mobile-sheet")).toBeNull();
      expect(document.documentElement.hasAttribute("data-modal-open")).toBe(false);
      // Flush jsdom's async popstate from releaseOverlayHistory() -> window.history.back().
      act(() => { vi.advanceTimersByTime(10); });

      // 3. Mobile back (pushBackLayer + overlay-history popstate) closes ONLY the sheet, leaving underlying back layer intact.
      const underlyingBack = vi.fn();
      cleanups.push(pushBackLayer(underlyingBack));

      act(() => { trigger!.click(); });
      expect(host.popupRoot.querySelector(".mobile-sheet")).not.toBeNull();
      act(() => { expect(closeTopBackLayer()).toBe(true); });
      expect(host.popupRoot.querySelector(".mobile-sheet")).toBeNull();
      expect(underlyingBack).not.toHaveBeenCalled();
      act(() => { vi.advanceTimersByTime(10); });

      act(() => { trigger!.click(); });
      expect(host.popupRoot.querySelector(".mobile-sheet")).not.toBeNull();
      expect((window.history.state as { fleetMobileOverlay?: number } | null)?.fleetMobileOverlay).toBeTypeOf("number");
      act(() => {
        window.history.replaceState({}, "");
        window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
      });
      expect(host.popupRoot.querySelector(".mobile-sheet")).toBeNull();
      expect(underlyingBack).not.toHaveBeenCalled();

      // 4a. dismissAllLayers() (server switch / stop overlay) closes immediately (0ms) and cancels pending 220ms timer.
      act(() => { trigger!.click(); });
      pressEscape();
      expect(host.popupRoot.querySelector(".mobile-sheet.is-leaving")).not.toBeNull();
      act(() => { host.getController()!.dismissAllLayers(); });
      expect(host.popupRoot.querySelector(".mobile-sheet")).toBeNull();
      act(() => { vi.advanceTimersByTime(300); });
      expect(host.popupRoot.querySelector(".mobile-sheet")).toBeNull();

      // 4b. Stacked child popup above sheet -> 1st Escape closes ONLY child, 2nd Escape starts sheet 220ms exit.
      act(() => { trigger!.click(); });
      act(() => { setChildOpen(true); });
      expect(host.popupRoot.querySelector(".test-sheet-child-popup")).not.toBeNull();
      expect(host.popupRoot.querySelector(".mobile-sheet")).not.toBeNull();

      pressEscape();
      expect(host.popupRoot.querySelector(".test-sheet-child-popup")).toBeNull();
      expect(host.popupRoot.querySelector(".mobile-sheet")).not.toBeNull();
      expect(host.popupRoot.querySelector(".mobile-sheet.is-leaving")).toBeNull();

      pressEscape();
      expect(host.popupRoot.querySelector(".mobile-sheet.is-leaving")).not.toBeNull();
      act(() => { vi.advanceTimersByTime(220); });
      expect(host.popupRoot.querySelector(".mobile-sheet")).toBeNull();
      act(() => { vi.advanceTimersByTime(10); });
    } finally {
      vi.useRealTimers();
    }
  });

  it("layers TaskforceMobileScreen below MobileSheet and child popups with 220ms exit, single-layer back, dismissAllLayers, and LIFO Escape", async () => {
    vi.useFakeTimers();
    try {
      __setViewportNarrowForTests(true);
      const unregisterRail = registerContextRailProvider(({ children }) => (
        <>{children([{
          id: "tf-sess-1",
          name: "Taskforce Session",
          role: "commander",
          focus: true,
          measure: { occupied: 1200, max: 10000, slices: [], memoryFiles: [], mcpTools: [], skills: [], stale: false },
        }])}</>
      ));
      cleanups.push(() => {
        unregisterRail();
        __setViewportNarrowForTests(false);
        setMobileDestination({ kind: "home" });
      });

      const host = setupConsoleAreaHost();

      const tfState = {
        id: "tf-m1",
        name: "Harbor Taskforce",
        topic: "Coordinate mobile sheets",
        members: ["cmd-1"],
        chain: { limit: 4, count: 0, paused: false },
        lastSeq: 1,
      };
      const conn = createFakeServerConnection({
        id: "srv-tf-mobile-sheet",
        kind: "home",
        status: "open",
        onRequest: (path) => {
          if (path.endsWith("taskforce/list")) {
            return Response.json({
              taskforces: [{
                id: tfState.id,
                name: tfState.name,
                members: tfState.members,
                judging: [],
                lastSeq: tfState.lastSeq,
              }],
            });
          }
          if (path.endsWith("taskforce/read")) {
            return Response.json({
              taskforce: tfState,
              entries: [],
              hasMore: false,
            });
          }
          return Response.json({});
        },
      });
      const server = createServerStore({ connection: conn, screenStorage: host.testStorage.storage });
      cleanups.push(() => server.dispose());
      cleanups.push(bindActiveServerForTest(server));

      const deps = {
        api: {
          fetch: (path: string, init?: RequestInit) => conn.request(path, init),
          url: (path: string) => path,
        },
        chat: {
          Conversation: () => <div className="stub-conv" />,
          Transcript: () => null,
          ComposerTopEntries: () => null,
        },
        consoleEvents: {
          subscribe: () => () => {},
          onReconnect: () => () => {},
        },
        consoleState: {
          subscribe: () => () => {},
          getConnection: () => "live",
        },
        experiments: {
          read: () => ({ commodore: true, taskforce: true }),
          subscribe: () => () => {},
        },
      } as unknown as CommodoreClientDeps;

      cleanups.push(installCommodoreState(deps));
      cleanups.push(installTaskforces(deps));
      cleanups.push(host.unmount);
      replaceCommodoreList([
        { commodoreId: "cmd-1", alias: "Admiral One", theaters: [] },
        { commodoreId: "cmd-2", alias: "Admiral Two", theaters: [] },
      ] as unknown as Parameters<typeof replaceCommodoreList>[0], server);

      await refreshTaskforces(server);
      await loadTaskforce("tf-m1");

      await act(async () => {
        openTaskforce("tf-m1");
        host.render(<TaskforceHost />);
      });
      await act(async () => {
        for (let i = 0; i < 6; i += 1) await Promise.resolve();
      });

      const tfScreen = host.shell.querySelector<HTMLElement>(".taskforce-mobile-screen");
      expect(tfScreen).not.toBeNull();
      const tfScreenZ = resolveComputedZIndex(tfScreen!);
      const popupRootZ = resolveComputedZIndex(host.popupRoot);

      // Probe in-shell peers from real CSS: request banner (48), floating widget (60), mobile result window (70) < taskforce screen (89) < popup root (92) < update screen (95).
      const probeBanner = document.createElement("div");
      probeBanner.className = "mobile-request-banner";
      const probeFloating = document.createElement("div");
      probeFloating.className = "floating-widget-layer";
      const probeResult = document.createElement("div");
      probeResult.className = "objectives-result-window is-mobile";
      const probeUpdate = document.createElement("div");
      probeUpdate.className = "mobile-update-screen";
      host.shell.append(probeBanner, probeFloating, probeResult, probeUpdate);
      const bannerZ = resolveComputedZIndex(probeBanner);
      const floatingZ = resolveComputedZIndex(probeFloating);
      const mobileResultZ = resolveComputedZIndex(probeResult);
      const updateScreenZ = resolveComputedZIndex(probeUpdate);
      probeBanner.remove();
      probeFloating.remove();
      probeResult.remove();
      probeUpdate.remove();

      expect(bannerZ).toBe(48);
      expect(floatingZ).toBe(60);
      expect(mobileResultZ).toBe(70);
      expect(tfScreenZ).toBe(89);
      expect(popupRootZ).toBe(92);
      expect(updateScreenZ).toBe(95);
      expect(bannerZ).toBeLessThan(tfScreenZ);
      expect(floatingZ).toBeLessThan(tfScreenZ);
      expect(mobileResultZ).toBeLessThan(tfScreenZ);
      expect(tfScreenZ).toBeLessThan(popupRootZ);
      expect(popupRootZ).toBeLessThan(updateScreenZ);

      // 1a. Header MobileContextRail sheet mounts in console-area-popup-root (z 92 > 89) above .taskforce-mobile-screen.
      const railChip = tfScreen!.querySelector<HTMLButtonElement>(".context-rail-hchip.is-mobile");
      expect(railChip).not.toBeNull();
      act(() => { railChip!.click(); });
      const railSheet = host.popupRoot.querySelector<HTMLElement>(".mobile-sheet");
      const railScrim = host.popupRoot.querySelector<HTMLElement>(".mobile-sheet-scrim");
      expect(railSheet).not.toBeNull();
      expect(railScrim).not.toBeNull();
      expect(railSheet!.querySelector(".context-rail-sheet")).not.toBeNull();
      expect(host.shell.querySelector(".mobile-sheet")).toBeNull();
      expect(resolveComputedZIndex(railScrim!)).toBe(50);
      expect(resolveComputedZIndex(railSheet!)).toBe(51);
      expect(popupRootZ).toBeGreaterThan(tfScreenZ);
      act(() => { host.getController()!.dismissAllLayers(); });
      expect(host.popupRoot.querySelector(".mobile-sheet")).toBeNull();
      act(() => { vi.advanceTimersByTime(10); });

      // 1b. Taskforce ⓘ overview sheet mounts in console-area-popup-root (z 92 > 89) above .taskforce-mobile-screen and retains padding.
      const infoBtn = tfScreen!.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]');
      expect(infoBtn).not.toBeNull();
      act(() => { infoBtn!.click(); });

      const sheet = host.popupRoot.querySelector<HTMLElement>(".mobile-sheet");
      const scrim = host.popupRoot.querySelector<HTMLElement>(".mobile-sheet-scrim");
      const details = sheet?.querySelector<HTMLElement>(".taskforce-details") ?? null;
      expect(sheet).not.toBeNull();
      expect(scrim).not.toBeNull();
      expect(details).not.toBeNull();
      expect(host.consoleArea.contains(sheet!)).toBe(true);
      expect(host.shell.querySelector(".mobile-sheet")).toBeNull();
      expect(document.documentElement.hasAttribute("data-modal-open")).toBe(true);
      expect(host.fake.popups.getHoldCount()).toBe(0);

      const scrimZ = resolveComputedZIndex(scrim!);
      const sheetZ = resolveComputedZIndex(sheet!);
      expect(scrimZ).toBe(50);
      expect(sheetZ).toBe(51);
      expect(sheetZ).toBeGreaterThan(scrimZ);
      expect(popupRootZ).toBeGreaterThan(tfScreenZ);
      expect(getComputedStyle(details!).padding).toBe("0px 16px 16px");

      // 2. Escape triggers 220ms exit animation while keeping .taskforce-mobile-screen open.
      pressEscape();
      expect(host.popupRoot.querySelector(".mobile-sheet.is-leaving")).not.toBeNull();
      act(() => { vi.advanceTimersByTime(219); });
      expect(host.popupRoot.querySelector(".mobile-sheet")).not.toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      expect(host.popupRoot.querySelector(".mobile-sheet")).toBeNull();
      expect(host.shell.querySelector(".taskforce-mobile-screen")).not.toBeNull();
      act(() => { vi.advanceTimersByTime(10); });

      // 3. Mobile back (pushBackLayer + popstate) closes ONLY the overview sheet, not underlying layer or TF screen.
      const underlyingBack = vi.fn();
      cleanups.push(pushBackLayer(underlyingBack));

      act(() => { infoBtn!.click(); });
      expect(host.popupRoot.querySelector(".mobile-sheet")).not.toBeNull();
      act(() => { expect(closeTopBackLayer()).toBe(true); });
      expect(host.popupRoot.querySelector(".mobile-sheet")).toBeNull();
      expect(host.shell.querySelector(".taskforce-mobile-screen")).not.toBeNull();
      expect(underlyingBack).not.toHaveBeenCalled();
      act(() => { vi.advanceTimersByTime(10); });

      act(() => { infoBtn!.click(); });
      expect((window.history.state as { fleetMobileOverlay?: number } | null)?.fleetMobileOverlay).toBeTypeOf("number");
      act(() => {
        window.history.replaceState({}, "");
        window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
      });
      expect(host.popupRoot.querySelector(".mobile-sheet")).toBeNull();
      expect(host.shell.querySelector(".taskforce-mobile-screen")).not.toBeNull();
      expect(underlyingBack).not.toHaveBeenCalled();

      // 4a. Child popup: TaskforceChainLimitRow Select stacks above MobileSheet (local z 101 > 51, inside popupRoot z 92 > 89) and closes first on Escape.
      act(() => { infoBtn!.click(); });
      const activeSheet = host.popupRoot.querySelector<HTMLElement>(".mobile-sheet");
      expect(activeSheet).not.toBeNull();
      const chainTrigger = host.popupRoot.querySelector<HTMLButtonElement>(".taskforce-chain-limit .fc-row-value");
      expect(chainTrigger).not.toBeNull();
      act(() => { chainTrigger!.click(); });
      const chainPopup = host.popupRoot.querySelector<HTMLElement>(".fc-select__popup.taskforce-chain-limit-popup");
      expect(chainPopup).not.toBeNull();
      expect(activeSheet!.contains(chainPopup!)).toBe(false);
      expect(resolveComputedZIndex(chainPopup!)).toBe(101);
      expect(resolveComputedZIndex(chainPopup!)).toBeGreaterThan(sheetZ);

      pressEscape();
      expect(host.popupRoot.querySelector(".fc-select__popup.taskforce-chain-limit-popup")).toBeNull();
      expect(host.popupRoot.querySelector(".mobile-sheet")).not.toBeNull();
      expect(host.popupRoot.querySelector(".mobile-sheet.is-leaving")).toBeNull();

      // 4b. Child popup: MemberPicker stacks above MobileSheet (local z 106 > 51, inside popupRoot z 92 > 89) and closes first on Escape.
      const openMembersCard = () => {
        const button = [...host.popupRoot.querySelectorAll<HTMLButtonElement>(".taskforce-sheet-cards button")].find((item) => /^(Members|멤버)$/.test(item.textContent ?? ""));
        expect(button).toBeDefined();
        act(() => { button!.click(); });
      };
      openMembersCard();
      const addMemberBtn = host.popupRoot.querySelector<HTMLButtonElement>(".taskforce-members-section .commodore-theaters-add");
      expect(addMemberBtn).not.toBeNull();
      act(() => { addMemberBtn!.click(); });
      const picker = host.popupRoot.querySelector<HTMLElement>(".taskforce-picker");
      expect(picker).not.toBeNull();
      expect(activeSheet!.contains(picker!)).toBe(false);
      expect(resolveComputedZIndex(picker!)).toBe(106);
      expect(resolveComputedZIndex(picker!)).toBeGreaterThan(sheetZ);

      pressEscape();
      expect(host.popupRoot.querySelector(".taskforce-picker")).toBeNull();
      expect(host.popupRoot.querySelector(".mobile-sheet")).not.toBeNull();
      expect(host.popupRoot.querySelector(".mobile-sheet.is-leaving")).toBeNull();

      // 4c. Child popup: ConfirmDialog stacks above MobileSheet (local z 105 > 51, inside popupRoot z 92 > 89) and closes first on Escape, then 2nd Escape exits sheet.
      const removeBtn = host.popupRoot.querySelector<HTMLButtonElement>(".taskforce-member-remove");
      expect(removeBtn).not.toBeNull();
      act(() => { removeBtn!.click(); });
      const confirmScrim = host.popupRoot.querySelector<HTMLElement>(".fc-confirm-scrim");
      expect(confirmScrim).not.toBeNull();
      expect(activeSheet!.contains(confirmScrim!)).toBe(false);
      expect(resolveComputedZIndex(confirmScrim!)).toBe(105);
      expect(resolveComputedZIndex(confirmScrim!)).toBeGreaterThan(sheetZ);

      pressEscape();
      expect(host.popupRoot.querySelector(".fc-confirm-scrim")).toBeNull();
      expect(host.popupRoot.querySelector(".mobile-sheet")).not.toBeNull();
      expect(host.popupRoot.querySelector(".mobile-sheet.is-leaving")).toBeNull();

      pressEscape();
      expect(host.popupRoot.querySelector(".mobile-sheet.is-leaving")).not.toBeNull();
      act(() => { vi.advanceTimersByTime(220); });
      expect(host.popupRoot.querySelector(".mobile-sheet")).toBeNull();

      // 4d. dismissAllLayers() closes stacked sheet + child popup immediately (0ms).
      act(() => { infoBtn!.click(); });
      openMembersCard();
      const addBtn2 = host.popupRoot.querySelector<HTMLButtonElement>(".taskforce-members-section .commodore-theaters-add");
      act(() => { addBtn2!.click(); });
      expect(host.popupRoot.querySelector(".taskforce-picker")).not.toBeNull();
      expect(host.popupRoot.querySelector(".mobile-sheet")).not.toBeNull();
      act(() => { host.getController()!.dismissAllLayers(); });
      expect(host.popupRoot.querySelector(".taskforce-picker")).toBeNull();
      expect(host.popupRoot.querySelector(".mobile-sheet")).toBeNull();
      expect(document.documentElement.hasAttribute("data-modal-open")).toBe(false);
      act(() => { vi.advanceTimersByTime(10); });
    } finally {
      vi.useRealTimers();
    }
  });
});
