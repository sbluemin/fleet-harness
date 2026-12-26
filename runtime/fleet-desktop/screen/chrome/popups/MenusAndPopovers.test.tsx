// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createFakeScreenSlots } from "@fleet-console/screen/testing";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { ChromeBridgeClient, ChromeSnapshot, ChromeSuggestResult } from "../../../bridge/chrome.js";
import { BrowserChrome } from "../BrowserChrome.js";
import { buildPreviewSnapshot, type PreviewOptions } from "../preview/fixtures.js";
import type { ChromeLocalModalRequest } from "../types.js";

const BASE_PREVIEW_OPTIONS: PreviewOptions = {
  mode: "managed",
  layout: "vertical-collapsed",
  scenario: "active",
  surfaceMode: "pane",
  lang: "ko",
  platform: "darwin",
  spaceId: "default",
  activeTabId: "tab-1",
};

function makeSnapshot(overrides: Partial<PreviewOptions> = {}): ChromeSnapshot {
  return buildPreviewSnapshot({ ...BASE_PREVIEW_OPTIONS, ...overrides });
}

function createMockActions(overrides?: Partial<Record<keyof ChromeBridgeClient, ReturnType<typeof vi.fn>>>) {
  const make = () => vi.fn(async () => undefined);
  const actions = {
    navigate: make(),
    newTab: make(),
    selectTab: make(),
    setTabAlias: make(),
    closeTab: make(),
    selectSpace: make(),
    setStripPrefs: make(),
    detach: make(),
    reattach: make(),
    requestHide: make(),
    openExternal: make(),
    setDraft: make(),
    suggest: vi.fn(async (): Promise<ChromeSuggestResult> => ({
      suggestions: [
        { value: "https://docs.fleet.dev/guide", title: "Fleet Guide", favicon: null, history: true },
        { value: "fleet desktop architecture", title: "fleet desktop architecture", favicon: null, history: false },
      ],
      settings: { enabled: true, prompted: true, saving: false, failed: false },
    })),
    setSuggestEnabled: vi.fn(async ({ enabled }: { enabled: boolean }) => ({
      enabled,
      prompted: true,
      saving: false,
      failed: false,
    })),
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
    ...overrides,
  } as unknown as ChromeBridgeClient;
  return actions;
}

describe("Chrome menus and popovers over @fleet-console/ui/popup-layer", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  function mountChrome(
    snapshot: ChromeSnapshot,
    options: {
      readonly crossDoc?: boolean;
      readonly actions?: ChromeBridgeClient;
      readonly onModalChange?: (modal: ChromeLocalModalRequest | null) => void;
    } = {},
  ) {
    const host = document.createElement("div");
    document.body.appendChild(host);

    let popupDoc: Document = document;
    let popupRoot: HTMLDivElement;
    if (options.crossDoc) {
      const iframe = document.createElement("iframe");
      document.body.appendChild(iframe);
      popupDoc = iframe.contentDocument!;
      popupRoot = popupDoc.createElement("div");
      popupRoot.style.pointerEvents = "none";
      popupDoc.body.appendChild(popupRoot);
      cleanups.push(() => iframe.remove());
    } else {
      popupRoot = document.createElement("div");
      popupRoot.style.pointerEvents = "none";
      document.body.appendChild(popupRoot);
      cleanups.push(() => popupRoot.remove());
    }

    const fake = createFakeScreenSlots({ popupRoot });
    const actions = options.actions ?? createMockActions();
    const root: Root = createRoot(host);

    const renderWith = (next: ChromeSnapshot) => {
      act(() => {
        root.render(
          <BrowserChrome
            state={next}
            actions={actions}
            popups={fake.slots.popups}
            onPageAreaElement={() => undefined}
            onModalChange={options.onModalChange}
          />,
        );
      });
    };

    renderWith(snapshot);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
    });

    return { host, popupDoc, popupRoot, fake, actions, renderWith };
  }

  function dispatchKey(target: Document | HTMLElement, key: string, init: KeyboardEventInit = {}) {
    const win = ("defaultView" in target ? target.defaultView : target.ownerDocument?.defaultView) ?? window;
    const ev = new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    act(() => {
      target.dispatchEvent(ev);
    });
    return ev;
  }

  it("mounts MoreMenu in hold() across documents with 3 mode variants, arrow navigation, Escape dismiss, and focus return", async () => {
    const modals: Array<ChromeLocalModalRequest | null> = [];
    const { host, popupDoc, popupRoot, fake, actions, renderWith } = mountChrome(
      makeSnapshot({ mode: "managed", layout: "vertical-collapsed", scenario: "active" }),
      { crossDoc: true, onModalChange: (m) => modals.push(m) },
    );

    const moreBtn = host.querySelector<HTMLButtonElement>(".fc-more-button")!;
    act(() => {
      moreBtn.focus();
      moreBtn.click();
    });

    expect(fake.popups.getHoldCount()).toBe(1);
    expect(fake.popups.getShowCount()).toBe(0);
    const menu = popupRoot.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu).toBeTruthy();

    // Managed variant has screenshot, annotate, external, session profiles, import, clear, viewport — no streaming quality.
    const items = Array.from(menu.querySelectorAll<HTMLElement>(".fc-menu-item"));
    expect(items.some((el) => el.textContent?.includes("스크린샷 첨부"))).toBe(true);
    expect(items.some((el) => el.textContent?.includes("브라우저에서 가져오기"))).toBe(true);
    expect(items.some((el) => el.textContent?.includes("스트리밍 화질"))).toBe(false);

    // ArrowDown moves focus across items; Escape dismisses and returns focus to the More button.
    const firstFocused = popupDoc.activeElement;
    dispatchKey(menu, "ArrowDown");
    expect(popupDoc.activeElement).not.toBe(firstFocused);

    dispatchKey(popupDoc, "Escape");
    expect(fake.popups.getHoldCount()).toBe(0);
    expect(popupRoot.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(moreBtn);

    // Clicking "임시" when tabs are open (current profile is "default") requests switch-profile confirmation modal.
    act(() => moreBtn.click());
    const ephemeralRow = Array.from(popupRoot.querySelectorAll<HTMLElement>('[role="menuitemradio"]')).find((el) =>
      el.textContent?.includes("임시"),
    )!;
    act(() => ephemeralRow.click());
    expect(modals[modals.length - 1]).toEqual({ kind: "switch-profile", profile: null });

    // View-only variant exposes only streaming quality radio items.
    renderWith(makeSnapshot({ mode: "view-only", layout: "vertical-collapsed", scenario: "active" }));
    act(() => host.querySelector<HTMLButtonElement>(".fc-more-button")!.click());
    const qualityItems = popupRoot.querySelectorAll<HTMLElement>('[role="menuitemradio"]');
    expect(qualityItems).toHaveLength(3);
    act(() => qualityItems[2]!.click());
    expect(actions.setViewerQuality).toHaveBeenCalledWith({
      surface: { connectionId: "conn-preview", surfaceId: "surface-main" },
      quality: "high",
    });

    // Remote-control variant includes tools + streaming quality, but omits local Chrome import.
    renderWith(makeSnapshot({ mode: "remote-control", layout: "vertical-collapsed", scenario: "active" }));
    act(() => host.querySelector<HTMLButtonElement>(".fc-more-button")!.click());
    const remoteMenuText = popupRoot.querySelector('[role="menu"]')?.textContent ?? "";
    expect(remoteMenuText).toContain("주석");
    expect(remoteMenuText).toContain("스트리밍 화질");
    expect(remoteMenuText).not.toContain("브라우저에서 가져오기");
  });

  it("opens SuggestionsPopover in show() without stealing focus or breaking IME, and navigates with Arrow/Enter", async () => {
    const { host, popupRoot, fake, actions } = mountChrome(
      makeSnapshot({ mode: "managed", layout: "vertical-collapsed", scenario: "active" }),
    );

    const input = host.querySelector<HTMLInputElement>(".fc-url-input")!;
    await act(async () => {
      input.focus();
      await Promise.resolve();
    });

    expect(actions.suggest).toHaveBeenCalledTimes(1);
    expect(fake.popups.getHoldCount()).toBe(0);
    expect(fake.popups.getShowCount()).toBe(1);

    const layerItem = popupRoot.querySelector<HTMLElement>('[data-fc-popup="suggestions"]')!;
    expect(layerItem.style.pointerEvents).toBe("none");
    const listbox = popupRoot.querySelector<HTMLElement>('[role="listbox"]')!;
    expect(listbox.style.pointerEvents).toBe("auto");
    expect(document.activeElement).toBe(input);

    // Mousedown on a suggestion prevents default so focus remains on the input.
    const firstOption = listbox.querySelector<HTMLButtonElement>('[role="option"]')!;
    const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    act(() => {
      firstOption.dispatchEvent(mousedown);
    });
    expect(mousedown.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);

    // ArrowDown highlights the first option and Enter submits its URL.
    dispatchKey(input, "ArrowDown");
    expect(firstOption.getAttribute("aria-selected")).toBe("true");
    dispatchKey(input, "Enter");
    expect(actions.navigate).toHaveBeenCalledWith({
      surface: { connectionId: "conn-preview", surfaceId: "surface-main" },
      url: "https://docs.fleet.dev/guide",
    });

    // Korean IME composition suppresses suggestions until compositionend.
    await act(async () => {
      input.focus();
      input.dispatchEvent(new Event("compositionstart", { bubbles: true }));
      await Promise.resolve();
    });
    expect(popupRoot.querySelector('[role="listbox"]')).toBeNull();
  });

  it("opens SpacesPopover, TabsContextMenu (hold) and TabRailFlyout (show) with expected leases and actions", () => {
    vi.useFakeTimers();
    const { host, popupRoot, fake, actions } = mountChrome(
      makeSnapshot({ mode: "managed", layout: "vertical-collapsed", scenario: "active" }),
    );

    // 1. Rail hover opens TabRailFlyout in show() mode with pointer-events: none outer / auto inner.
    const rail = host.querySelector<HTMLElement>(".fc-rail")!;
    const hoverEvent = (type: "pointerover" | "pointerout" | "mouseover" | "mouseout") =>
      new MouseEvent(type, { bubbles: true });
    act(() => {
      rail.dispatchEvent(hoverEvent("pointerover"));
      rail.dispatchEvent(hoverEvent("mouseover"));
    });
    expect(fake.popups.getShowCount()).toBe(1);
    expect(fake.popups.getHoldCount()).toBe(0);
    const flyoutLayer = popupRoot.querySelector<HTMLElement>('[data-fc-popup="rail-flyout"]')!;
    expect(flyoutLayer.style.pointerEvents).toBe("none");
    const flyoutPanel = popupRoot.querySelector<HTMLElement>(".fc-rail-flyout")!;
    expect(flyoutPanel.style.pointerEvents).toBe("auto");

    // Moving pointer into flyout cancels leave timer; leaving closes after 160ms.
    act(() => {
      rail.dispatchEvent(hoverEvent("pointerout"));
      rail.dispatchEvent(hoverEvent("mouseout"));
      flyoutPanel.dispatchEvent(hoverEvent("pointerover"));
      flyoutPanel.dispatchEvent(hoverEvent("mouseover"));
      vi.advanceTimersByTime(200);
    });
    expect(popupRoot.querySelector(".fc-rail-flyout")).not.toBeNull();

    act(() => {
      flyoutPanel.dispatchEvent(hoverEvent("pointerout"));
      flyoutPanel.dispatchEvent(hoverEvent("mouseout"));
      vi.advanceTimersByTime(170);
    });
    expect(popupRoot.querySelector(".fc-rail-flyout")).toBeNull();
    expect(fake.popups.getShowCount()).toBe(0);

    // 2. Right-clicking rail opens TabsContextMenu in hold() mode.
    act(() => {
      rail.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 100 }));
    });
    expect(fake.popups.getHoldCount()).toBe(1);
    const tabsMenu = popupRoot.querySelector<HTMLElement>(".fc-tabs-menu")!;
    expect(tabsMenu).toBeTruthy();
    const horizontalItem = Array.from(tabsMenu.querySelectorAll<HTMLButtonElement>(".fc-menu-item")).find((btn) =>
      btn.textContent?.includes("가로로 탭 표시"),
    )!;
    act(() => horizontalItem.click());
    expect(actions.setStripPrefs).toHaveBeenCalledWith({
      surface: { connectionId: "conn-preview", surfaceId: "surface-main" },
      orientation: "horizontal",
    });
    expect(fake.popups.getHoldCount()).toBe(0);

    // 3. Spaces button opens SpacesPopover in hold() mode, filtering idle empty commodore spaces and supporting selection.
    const spacesBtn = host.querySelector<HTMLButtonElement>(".fc-spaces-button")!;
    act(() => spacesBtn.click());
    expect(fake.popups.getHoldCount()).toBe(1);
    const tiles = popupRoot.querySelectorAll<HTMLButtonElement>(".fc-space-tile");
    // Default + Alpha (has tab & driving) + Beta (control === "user") = 3 tiles.
    expect(tiles).toHaveLength(3);
    act(() => tiles[1]!.click());
    expect(actions.selectSpace).toHaveBeenCalledWith({
      surface: { connectionId: "conn-preview", surfaceId: "surface-main" },
      spaceId: "commodore:alpha",
    });
    expect(fake.popups.getHoldCount()).toBe(0);
  });

  it("supports C1 attention-tab pinning and C3 per-operator stop in TabsContextMenu and SpacesPopover", () => {
    const base = makeSnapshot({ mode: "managed", layout: "vertical-pinned", scenario: "active" });
    const snapshot: ChromeSnapshot = {
      ...base,
      spaceId: "commodore:alpha",
      chrome: {
        ...base.chrome!,
        activeTabId: "tab-op-1",
        spaces: [
          { ...base.chrome!.spaces[0]!, id: "default", kind: "default", label: "기본", control: "agent", driving: false, agentTabIds: [] },
          {
            ...base.chrome!.spaces[0]!,
            id: "commodore:alpha",
            kind: "commodore",
            label: "알파",
            control: "agent",
            driving: true,
            agentTabIds: ["tab-op-1", "tab-op-2"],
            activeOperators: [
              { participantId: "part-a", actor: "실측-1", tabId: "tab-op-1", active: true },
              { participantId: "part-b", actor: "실측-2", tabId: "tab-op-2", active: true },
            ],
          },
          {
            ...base.chrome!.spaces[0]!,
            id: "commodore:beta",
            kind: "commodore",
            label: "베타",
            control: "user",
            driving: false,
            agentTabIds: ["tab-b4"],
            attention: { reason: "2FA 로그인", actor: "베타-요원", tabId: "tab-b4", expiresAt: Date.now() + 60_000 },
          },
        ],
        tabs: [
          { ...base.chrome!.tabs[0]!, id: "tab-op-1", spaceId: "commodore:alpha", title: "작업 A", activeActor: "실측-1", activeParticipantId: "part-a" },
          { ...base.chrome!.tabs[0]!, id: "tab-op-2", spaceId: "commodore:alpha", title: "작업 B", activeActor: "실측-2", activeParticipantId: "part-b" },
          { ...base.chrome!.tabs[0]!, id: "tab-b1", spaceId: "commodore:beta", title: "탭 1" },
          { ...base.chrome!.tabs[0]!, id: "tab-b2", spaceId: "commodore:beta", title: "탭 2" },
          { ...base.chrome!.tabs[0]!, id: "tab-b3", spaceId: "commodore:beta", title: "탭 3" },
          { ...base.chrome!.tabs[0]!, id: "tab-b4", spaceId: "commodore:beta", title: "로그인 요청 탭" },
        ],
      },
    };
    const { host, popupRoot, actions } = mountChrome(snapshot);

    // C3: Right-clicking an active agent tab offers individual stop for that participant only.
    const tabB = host.querySelector<HTMLElement>('.fc-tab[data-id="tab-op-2"]')!;
    expect(tabB.querySelector(".fc-tab-operator-name")?.textContent).toBe("실측-2");
    act(() => {
      tabB.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 120 }));
    });
    const stopItem = Array.from(popupRoot.querySelectorAll<HTMLButtonElement>(".fc-tabs-menu .fc-menu-item")).find((btn) =>
      btn.textContent?.includes("이 에이전트 작업 중지 (실측-2)"),
    )!;
    expect(stopItem).toBeTruthy();
    act(() => stopItem.click());
    expect(actions.setControl).toHaveBeenCalledWith({
      surface: snapshot.surface,
      control: "stop",
      participantId: "part-b",
      spaceId: "commodore:alpha",
    });

    // C1 + C3: SpacesPopover pins attention tab first within TILE_TABS_LIMIT=3 and stops operators without selecting space/tab.
    act(() => host.querySelector<HTMLButtonElement>(".fc-spaces-button")!.click());
    const betaCell = popupRoot.querySelector<HTMLElement>('.fc-spaces-cell:has([data-space-id="commodore:beta"])')
      ?? Array.from(popupRoot.querySelectorAll<HTMLElement>(".fc-spaces-cell")).find((el) => el.textContent?.includes("베타"))!;
    const betaRows = Array.from(betaCell.querySelectorAll<HTMLElement>(".fc-tile-tab-row"));
    expect(betaRows).toHaveLength(3);
    expect(betaRows[0]!.textContent).toContain("로그인 요청 탭");
    expect(betaRows[0]!.querySelector(".fc-tile-tab-attention")).not.toBeNull();

    const alphaStopBtn = popupRoot.querySelector<HTMLButtonElement>('.fc-tile-operator-stop[aria-label*="실측-1"]')!;
    expect(alphaStopBtn).toBeTruthy();
    // C3: Duplicate per-tab stop buttons are omitted from tile tab rows (operator header row + tab context menu own stop).
    expect(popupRoot.querySelectorAll(".fc-tile-tab-stop")).toHaveLength(0);
    act(() => alphaStopBtn.click());
    expect(actions.setControl).toHaveBeenLastCalledWith({
      surface: snapshot.surface,
      control: "stop",
      participantId: "part-a",
      spaceId: "commodore:alpha",
    });
    expect(actions.selectSpace).not.toHaveBeenCalled();
    expect(actions.selectTab).not.toHaveBeenCalled();
  });
});
