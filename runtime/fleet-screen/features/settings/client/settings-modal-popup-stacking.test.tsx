// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PopupLayerProvider, PopupPortal } from "@fleet-console/ui/popup-layer";
import type { PopupLayerSlot } from "../../../slots/index.js";
import {
  bindActiveServerForTest,
  bindScreenSlotsForTest,
  bindTestStorage,
  createFakeScreenSlots,
  createFakeServerConnection,
  createFakeSlotValue,
} from "../../../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../../../core/client/src/runtime/server-store.js";
import { hydrateGlobalSettings } from "./global-settings-store.js";
import { closeSettingsModal, openSettingsModal } from "./settings-door.js";
import { SettingsModalHost } from "./settings-modal.js";
import type { GlobalSettingsState } from "../../../core/client/src/integration/types.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SETTINGS_MODAL_CSS = readFileSync(resolve(import.meta.dirname, "settings-modal.css"), "utf8");

let root: Root | null = null;
let mountNode: HTMLDivElement | null = null;
let popupHost: HTMLDivElement | null = null;
let styleEl: HTMLStyleElement | null = null;
const cleanups: Array<() => void> = [];

afterEach(() => {
  act(() => root?.unmount());
  mountNode?.remove();
  popupHost?.remove();
  styleEl?.remove();
  root = null;
  mountNode = null;
  popupHost = null;
  styleEl = null;
  closeSettingsModal();
  while (cleanups.length > 0) cleanups.pop()?.();
  vi.restoreAllMocks();
});

describe("settings modal Select popup stacking inside PopupLayerProvider", () => {
  it("layers a PopupPortal-nested .fc-select__popup above .settings-modal-scrim", () => {
    styleEl = document.createElement("style");
    styleEl.textContent = `:root { --z-select-popover: 40; --z-overlay: 100; }\n.fc-select__popup { z-index: var(--z-select-popover); }\n${SETTINGS_MODAL_CSS}`;
    document.head.append(styleEl);

    popupHost = document.createElement("div");
    popupHost.setAttribute("data-popup-root", "true");
    document.body.append(popupHost);

    const slot: PopupLayerSlot = {
      root: createFakeSlotValue<HTMLElement | null>(popupHost),
      hold: () => () => undefined,
      show: () => () => undefined,
    };
    mountNode = document.createElement("div");
    document.body.append(mountNode);
    root = createRoot(mountNode);

    act(() => {
      root!.render(
        <PopupLayerProvider slot={slot}>
          <div className="settings-modal-scrim">
            <div className="settings-modal">
              <PopupPortal open mode="modal">
                <ul className="fc-select__popup" role="listbox" />
              </PopupPortal>
            </div>
          </div>
        </PopupLayerProvider>,
      );
    });

    const scrim = document.querySelector<HTMLElement>(".settings-modal-scrim");
    const popup = document.querySelector<HTMLElement>(".fc-select__popup");
    expect(scrim).not.toBeNull();
    expect(popup).not.toBeNull();
    // PopupPortal wraps the listbox inside popups.root > [data-popup-mode="modal"], so it is not a direct child of body.
    expect(popup!.parentElement).not.toBe(document.body);
    expect(popupHost.contains(popup!)).toBe(true);

    // The descendant rule in settings-modal.css raises .fc-select__popup to var(--z-overlay) above .settings-modal-scrim (z 90).
    expect(SETTINGS_MODAL_CSS).toMatch(/body:has\(\.settings-modal-scrim\)\s+\.fc-select__popup\s*\{\s*z-index:\s*var\(--z-overlay\);/);
    expect(SETTINGS_MODAL_CSS).not.toMatch(/body:has\(\.settings-modal-scrim\)\s*>\s*\.fc-select__popup/);
    expect(Number(getComputedStyle(scrim!).zIndex)).toBe(90);
    // Verify the selector resolves in the live DOM when the engine supports :has().
    let matchedViaDom = false;
    try {
      matchedViaDom = popup!.matches("body:has(.settings-modal-scrim) .fc-select__popup");
    } catch {
      matchedViaDom = false;
    }
    if (matchedViaDom) {
      expect(getComputedStyle(popup!).zIndex).toMatch(/var\(--z-overlay\)|100/);
    }
  });

  for (const withProvider of [false, true]) {
    it(`closes nested FontMenu, shortcuts recording, and search in LIFO order (${withProvider ? "with PopupLayerProvider" : "unprovided fallback"})`, async () => {
      vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
      const prevScrollIntoView = HTMLElement.prototype.scrollIntoView;
      HTMLElement.prototype.scrollIntoView = vi.fn();
      cleanups.push(() => {
        HTMLElement.prototype.scrollIntoView = prevScrollIntoView;
        vi.unstubAllGlobals();
      });

      const testStorage = bindTestStorage();
      cleanups.push(() => testStorage.unbind());

      const baseSettings = {
        consolePortMode: "dynamic",
        consoleStaticPort: null,
        seenFeatureTours: [],
        theme: "dark",
        language: "en",
        sideBarDoubleClickOpen: false,
        lightMotion: false,
        avatarFuzz: 0.5,
        sidebarCommanderAvatar: true,
        sidebarHideCommanders: false,
        commodoreChatWidth: "full",
        lowerUnfocusedFrameRate: true,
        taskforceBubbleColor: false,
        uiFont: null,
      } as unknown as GlobalSettingsState;
      hydrateGlobalSettings(baseSettings);

      const conn = createFakeServerConnection({
        id: "srv-p1",
        kind: "home",
        status: "open",
        onRequest: (path) => {
          if (path === "/api/v1/settings/global") return Response.json(baseSettings);
          if (path === "/api/v1/settings/fonts") return Response.json({ fonts: [] });
          return Response.json({});
        },
      });
      const server = createServerStore({ connection: conn, screenStorage: testStorage.storage });
      cleanups.push(() => server.dispose());
      cleanups.push(bindActiveServerForTest(server));

      const fake = createFakeScreenSlots();
      cleanups.push(bindScreenSlotsForTest(fake.slots));

      popupHost = document.createElement("div");
      document.body.append(popupHost);
      fake.popups.root.set(popupHost);

      mountNode = document.createElement("div");
      document.body.append(mountNode);
      root = createRoot(mountNode);

      const tree = withProvider ? (
        <PopupLayerProvider slot={fake.slots.popups} screenRoot={mountNode}>
          <SettingsModalHost visible />
        </PopupLayerProvider>
      ) : (
        <SettingsModalHost visible />
      );

      act(() => { openSettingsModal("appearance"); });
      await act(async () => {
        root!.render(tree);
        await Promise.resolve();
        await Promise.resolve();
      });

      const hostContainer = withProvider ? popupHost : document.body;
      const modal = hostContainer.querySelector<HTMLElement>(".settings-modal");
      expect(modal).not.toBeNull();
      if (withProvider) {
        expect(popupHost.contains(modal!)).toBe(true);
        expect(fake.popups.getHoldCount()).toBe(1);
      }

      // 1. Nested FontMenu inside SettingsModal: Esc #1 closes only FontMenu, keeping SettingsModal open.
      const fontTrigger = modal!.querySelector<HTMLButtonElement>('[data-font-axis="ui"] .settings-font-trigger');
      expect(fontTrigger).not.toBeNull();
      await act(async () => { fontTrigger!.click(); });
      const fontPopover = hostContainer.querySelector<HTMLElement>(".settings-font-popover");
      expect(fontPopover).not.toBeNull();
      if (withProvider) {
        expect(popupHost.contains(fontPopover!)).toBe(true);
        expect(fake.popups.getHoldCount()).toBe(2);
      }

      // Clicking scrim while FontMenu is open closes only FontMenu (topmost policy).
      const scrim = hostContainer.querySelector<HTMLElement>(".settings-modal-scrim")!;
      act(() => { scrim.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); });
      expect(hostContainer.querySelector(".settings-font-popover")).toBeNull();
      expect(hostContainer.querySelector(".settings-modal")).not.toBeNull();

      // Reopen FontMenu and press Escape -> closes only FontMenu and returns focus to trigger.
      await act(async () => { fontTrigger!.click(); });
      expect(hostContainer.querySelector(".settings-font-popover")).not.toBeNull();
      act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
      expect(hostContainer.querySelector(".settings-font-popover")).toBeNull();
      expect(hostContainer.querySelector(".settings-modal")).not.toBeNull();
      expect(document.activeElement).toBe(fontTrigger);

      // 2. Switch to Shortcuts section, start recording, press Escape -> stops recording without closing modal.
      const shortcutsTab = [...modal!.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((el) => el.id.endsWith("-tab-shortcuts"));
      expect(shortcutsTab).toBeDefined();
      await act(async () => { shortcutsTab!.click(); });
      const slotBtn = modal!.querySelector<HTMLButtonElement>("[data-shortcut-slot]");
      expect(slotBtn).not.toBeNull();
      await act(async () => { slotBtn!.click(); });
      expect(slotBtn!.classList.contains("is-recording")).toBe(true);

      act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true })); });
      expect(slotBtn!.classList.contains("is-recording")).toBe(false);
      expect(hostContainer.querySelector(".settings-modal")).not.toBeNull();

      // 3. Final Escape closes SettingsModal and releases all holds.
      act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
      expect(hostContainer.querySelector(".settings-modal")).toBeNull();
      if (withProvider) {
        expect(fake.popups.getHoldCount()).toBe(0);
      }
    });
  }
});

describe("settings modal Fleet Chrome reconnect returns to work", () => {
  it("opens the Fleet Chrome card from a conversation, guides the reconnect checklist, and returns focus to the composer", async () => {
    const { useRef } = await import("react");
    const {
      ConversationStageComposerContext,
      __resetConversationComposerFocusForTests,
      focusComposerDomElement,
      useRegisterStageComposer,
    } = await import("../../workspace/client/conversation/conversation-composer-focus.js");
    const { FleetChromeRecoveryNote } = await import("../../browser/client/fleet-chrome-recovery-note.js");
    const { loadFleetChromeStatus } = await import("../../browser/client/fleet-chrome-card.js");

    const testStorage = bindTestStorage();
    cleanups.push(() => testStorage.unbind());
    const settings = {
      consolePortMode: "dynamic", consoleStaticPort: null, seenFeatureTours: [], theme: "dark", language: "en",
      sideBarDoubleClickOpen: false, lightMotion: false, avatarFuzz: 0.5, sidebarCommanderAvatar: true, sidebarHideCommanders: false,
      commodoreChatWidth: "full", lowerUnfocusedFrameRate: true, taskforceBubbleColor: false, uiFont: null,
      remoteAccess: { enabled: false },
    } as unknown as GlobalSettingsState;
    let connected = false;
    const conn = createFakeServerConnection({
      id: "srv-chrome-return",
      kind: "home",
      status: "open",
      onRequest: (path) => {
        if (path === "/api/v1/settings/global") return Response.json(settings);
        if (path === "/api/v1/browser/chrome/status") {
          return Response.json({ installed: true, connected, version: "1.2.0", availableVersion: "1.2.0", platform: "darwin", activeGroup: null, error: null });
        }
        return Response.json({});
      },
    });
    const server = createServerStore({ connection: conn, screenStorage: testStorage.storage });
    cleanups.push(() => server.dispose());
    cleanups.push(bindActiveServerForTest(server));
    hydrateGlobalSettings(settings);
    const fake = createFakeScreenSlots({ connections: [conn], withPages: true, withManaged: true });
    cleanups.push(bindScreenSlotsForTest(fake.slots));
    cleanups.push(() => __resetConversationComposerFocusForTests(server));
    const writeText = vi.fn(async () => undefined);
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    cleanups.push(() => {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else delete (navigator as { clipboard?: unknown }).clipboard;
    });

    function StageComposer() {
      const ref = useRef<HTMLTextAreaElement | null>(null);
      useRegisterStageComposer({
        focus: () => focusComposerDomElement(ref.current),
        isFocused: () => document.activeElement === ref.current,
        contains: (node) => !!node && !!ref.current?.contains(node),
      });
      return <textarea ref={ref} aria-label="composer" />;
    }

    mountNode = document.createElement("div");
    document.body.append(mountNode);
    root = createRoot(mountNode);
    await act(async () => {
      root!.render(
        <>
          <ConversationStageComposerContext.Provider value="conv-chrome">
            <FleetChromeRecoveryNote language="en" />
            <StageComposer />
          </ConversationStageComposerContext.Provider>
          <SettingsModalHost visible />
        </>,
      );
    });
    const flush = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve(); }); };
    const composer = mountNode.querySelector<HTMLTextAreaElement>("textarea")!;

    // 대화 속 끊김 줄의 바로가기가 설정 → 브라우저의 플릿 크롬 카드로 간다.
    await act(async () => { mountNode!.querySelector<HTMLButtonElement>(".fc-chrome-recovery-link")!.click(); });
    await flush();
    const modal = document.querySelector<HTMLElement>(".settings-modal")!;
    expect(modal.querySelector(".settings-modal-scroll")?.getAttribute("data-section")).toBe("browser");
    const card = modal.querySelector<HTMLElement>('[data-settings-item="browser-fleet-chrome"]')!;
    expect(card.textContent).toContain("Disconnected");

    // 「다시 연결」은 실제 복구 행동을 차례로 보이고, 주소 복사는 결과를 말한다.
    const reconnect = [...modal.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Reconnect")!;
    await act(async () => { reconnect.click(); });
    await flush();
    const checklist = modal.querySelector<HTMLOListElement>(".fc-chrome-checklist")!;
    expect(checklist.querySelectorAll("li")).toHaveLength(3);
    await act(async () => { checklist.querySelector<HTMLButtonElement>("button")!.click(); });
    expect(writeText).toHaveBeenCalledWith("chrome://extensions");
    expect(modal.querySelector(".fc-chrome-feedback")?.textContent).toBe("Copied chrome://extensions.");

    // 다시 연결되면 「작업으로 돌아가기」가 서고, 누르면 설정이 닫히며 연 대화의 입력창으로 포커스가 돌아온다.
    connected = true;
    await act(async () => { await loadFleetChromeStatus(); });
    await flush();
    const back = [...modal.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Return to work")!;
    expect(back).toBeDefined();
    await act(async () => { back.click(); });
    await act(async () => { await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))); });
    expect(document.querySelector(".settings-modal")).toBeNull();
    expect(document.activeElement).toBe(composer);
  });
});

