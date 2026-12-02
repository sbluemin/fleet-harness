// @vitest-environment jsdom

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import { bindTestStorage, createFakeScreenSlots, createFakeServerConnection } from "../../../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../../../core/client/src/runtime/server-store.js";
import { bindTransitionalServer, bindTransitionalSlots } from "../../../core/client/src/runtime/transitional/index.js";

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
import { GlobalPluginsEntry, GlobalPluginsHost } from "./commodore-plugins.js";
import { CommodoreRoutines } from "./commodore-routines.js";
import { installCommodoreState, loadCommodore } from "./commodore-state.js";
import type { CommodoreClientDeps } from "./deps.js";
import { TaskforceCreateDialog } from "./taskforce/taskforce.js";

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
  cleanups.push(bindTransitionalSlots(fake.slots));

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

    it(`uses passive show() for GlobalPluginsEntry tooltip and preserves PluginPalette multi-step Escape (${mode})`, async () => {
      const { fake, wrap, hostContainer } = setupHost(withProvider);
      const testStorage = bindTestStorage();
      cleanups.push(() => testStorage.unbind());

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
      cleanups.push(bindTransitionalServer(server));

      cleanups.push(installFakeCommodoreDeps((path, init) => conn.request(path, init)));

      await act(async () => {
        root!.render(wrap(
          <>
            <div className="is-compact">
              <GlobalPluginsEntry />
            </div>
            <GlobalPluginsHost />
          </>,
        ));
        await Promise.resolve();
        await Promise.resolve();
      });

      const pill = mountNode!.querySelector<HTMLButtonElement>(".commodore-global-pill");
      expect(pill).not.toBeNull();

      // Focusing the compact pill opens its passive tooltip via show() without acquiring a modal hold().
      act(() => { pill!.focus(); });
      const tooltip = hostContainer.querySelector<HTMLElement>(".commodore-global-pill-tip");
      expect(tooltip).not.toBeNull();
      if (withProvider) {
        expect(popupHost!.contains(tooltip!)).toBe(true);
        expect(fake.popups.getShowCount()).toBe(1);
        expect(fake.popups.getHoldCount()).toBe(0);
      }

      // Clicking the pill closes the tooltip and opens the blocking PluginPalette modal.
      await act(async () => {
        pill!.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(hostContainer.querySelector(".commodore-global-pill-tip")).toBeNull();
      const palette = hostContainer.querySelector<HTMLElement>(".commodore-palette");
      expect(palette).not.toBeNull();
      if (withProvider) {
        expect(popupHost!.contains(palette!)).toBe(true);
        expect(fake.popups.getShowCount()).toBe(0);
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

      // Escape #2 closes PluginPalette and restores focus to the opener pill.
      pressEscape();
      expect(leakedBubble).not.toHaveBeenCalled();
      expect(hostContainer.querySelector(".commodore-palette")).toBeNull();
      expect(document.activeElement).toBe(pill);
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
                intel: [],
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
      cleanups.push(bindTransitionalServer(server));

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
