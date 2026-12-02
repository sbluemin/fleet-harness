// @vitest-environment jsdom

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import { bindTestStorage, createFakeScreenSlots } from "../../../core/client/src/runtime/fake-slots.js";
import { bindTransitionalSlots } from "../../../core/client/src/runtime/transitional/index.js";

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
  cleanups.push(() => {
    HTMLElement.prototype.scrollIntoView = prevScrollIntoView;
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

describe("commodore & taskforce popup-layer stacking (P2a)", () => {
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
  }
});
