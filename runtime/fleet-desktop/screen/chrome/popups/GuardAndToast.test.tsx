// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createFakeScreenSlots } from "@fleet-console/screen/testing";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { ChromeBridgeClient, ChromeSnapshot } from "../../../bridge/chrome.js";
import { BrowserChrome } from "../BrowserChrome.js";
import { buildPreviewSnapshot, type PreviewOptions } from "../preview/fixtures.js";
import { CHROME_POPUP_Z } from "./layers.js";

const BASE_PREVIEW_OPTIONS: PreviewOptions = {
  mode: "managed",
  layout: "vertical-collapsed",
  scenario: "active",
  surfaceMode: "pane",
  lang: "en",
  platform: "darwin",
  spaceId: "default",
  activeTabId: "tab-1",
};

function makeSnapshot(overrides: Partial<PreviewOptions> = {}): ChromeSnapshot {
  return buildPreviewSnapshot({ ...BASE_PREVIEW_OPTIONS, ...overrides });
}

function createMockActions() {
  const make = () => vi.fn(async () => undefined);
  return {
    navigate: make(),
    newTab: make(),
    selectTab: make(),
    closeTab: make(),
    selectSpace: make(),
    setStripPrefs: make(),
    detach: make(),
    reattach: make(),
    requestHide: make(),
    openExternal: make(),
    setDraft: make(),
    suggest: vi.fn(async () => ({ suggestions: [], settings: null })),
    setSuggestEnabled: make(),
    captureScreenshot: make(),
    annotateInspect: make(),
    deliverAttachment: make(),
    setViewport: make(),
    setViewerQuality: make(),
    setProfile: make(),
    setDefaultProfile: make(),
    listImportSources: make(),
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
  } as unknown as ChromeBridgeClient;
}

describe("Chrome ControlGuard and Toast over @fleet-console/ui/popup-layer", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
    document.body.innerHTML = "";
  });

  function mountChrome(snapshot: ChromeSnapshot, crossDoc = false) {
    const host = document.createElement("div");
    document.body.appendChild(host);

    let popupDoc: Document = document;
    let popupRoot: HTMLDivElement;
    if (crossDoc) {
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
    const actions = createMockActions();
    const root: Root = createRoot(host);

    const renderWith = (next: ChromeSnapshot) => {
      act(() => {
        root.render(
          <BrowserChrome
            state={next}
            actions={actions}
            popups={fake.slots.popups}
            onPageAreaElement={() => undefined}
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

  it("renders ControlGuard in show() with agent page-shield vs user pass-through, single-scaled cursor, and handoff extend", () => {
    const base = makeSnapshot();
    const agentSnapshot: ChromeSnapshot = {
      ...base,
      zoom: 1.25,
      control: {
        holder: "agent",
        spaceId: "default",
        reason: null,
        activeAction: { tabId: "tab-1", actor: "Commander", tool: "act", summary: "click #submit", startedAt: Date.now() },
        pointer: {
          // Already zoom-divided by `control.ts` (250 / 1.25 = 200, 125 / 1.25 = 100).
          x: 200,
          y: 100,
          kind: "click",
          seq: 7,
          actor: "Commander",
        },
      },
    };

    const { popupRoot, fake, actions, renderWith } = mountChrome(agentSnapshot);

    // ControlGuard uses show() (never hold()), sits at guard z-index (50), outer wrapper pointer-events: none.
    expect(fake.popups.getShowCount()).toBe(1);
    expect(fake.popups.getHoldCount()).toBe(0);
    const layer = popupRoot.querySelector<HTMLElement>('[data-fc-popup="control-guard"]')!;
    expect(layer.style.pointerEvents).toBe("none");
    expect(layer.style.zIndex).toBe(String(CHROME_POPUP_Z.guard));

    // Agent mode: page-area wrapper blocks clicks (pointer-events: auto), renders original 6-layer FX and cursor without double zoom division.
    const guard = popupRoot.querySelector<HTMLElement>(".fc-guard")!;
    expect(guard.classList.contains("is-agent")).toBe(true);
    expect(guard.style.pointerEvents).toBe("auto");
    expect(guard.style.getPropertyValue("--fc-guard-x")).toBe("200px");
    expect(guard.style.getPropertyValue("--fc-guard-y")).toBe("100px");
    expect(popupRoot.querySelector(".fc-guard-fx")).not.toBeNull();
    expect(popupRoot.querySelector(".fc-guard-dots")).not.toBeNull();
    expect(popupRoot.querySelector(".fc-guard-halo")).not.toBeNull();
    expect(popupRoot.querySelector(".fc-guard-cursor-label")?.textContent).toBe("Commander");
    expect(popupRoot.querySelector(".fc-guard-ripple.is-go")).not.toBeNull();

    // Clicking the blocked page area nudges the pill.
    act(() => {
      guard.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    });
    const pill = popupRoot.querySelector<HTMLElement>(".fc-guard-pill")!;
    expect(pill.classList.contains("is-nudge")).toBe(true);
    expect(pill.textContent).toContain("Clicking");
    expect(pill.textContent).not.toContain("click #submit");

    // Take over button emits control: "take".
    const buttons = pill.querySelectorAll<HTMLButtonElement>(".fc-guard-button");
    act(() => buttons[0]!.click());
    expect(actions.setControl).toHaveBeenCalledWith({ surface: base.surface, control: "take" });

    // User mode with attention: page-area wrapper is pointer-events: none; ONLY the pill is pointer-events: auto, with countdown + extend.
    renderWith({
      ...base,
      control: {
        holder: "user",
        spaceId: "default",
        reason: "Complete 2FA login",
        attention: {
          reason: "Complete 2FA login",
          actor: "M3",
          tabTitle: "Sign in",
          expiresAt: Date.now() + 90_000,
        },
        pointer: null,
      },
    });
    const userGuard = popupRoot.querySelector<HTMLElement>(".fc-guard")!;
    expect(userGuard.classList.contains("is-user")).toBe(true);
    expect(userGuard.classList.contains("is-asked")).toBe(true);
    expect(userGuard.style.pointerEvents).toBe("none");
    expect(popupRoot.querySelector(".fc-guard-fx")).toBeNull();
    const userPill = popupRoot.querySelector<HTMLElement>(".fc-guard-pill")!;
    expect(userPill.style.pointerEvents).toBe("auto");
    expect(userPill.textContent).toContain("Complete 2FA login");
    expect(userPill.textContent).toContain("Needs your action");
    expect(userPill.querySelector(".fc-guard-countdown")).not.toBeNull();

    const userButtons = userPill.querySelectorAll<HTMLButtonElement>(".fc-guard-button");
    act(() => userButtons[0]!.click());
    expect(actions.setControl).toHaveBeenCalledWith({ surface: base.surface, control: "extend", extendMs: 120_000 });
    act(() => userButtons[1]!.click());
    expect(actions.setControl).toHaveBeenCalledWith({ surface: base.surface, control: "return" });
    act(() => userButtons[2]!.click());
    expect(actions.setControl).toHaveBeenCalledWith({ surface: base.surface, control: "stop" });
  });

  it("renders ChromeToast in show(), keeps non-action notices pointer-transparent, and elevates action toast to hold() on keyboard Tab entry", () => {
    const base = makeSnapshot();

    // 1. Error notice without action: show(), pointer-events: none, no passive bridge elevation.
    const { host, popupDoc, popupRoot, fake, actions, renderWith } = mountChrome(
      { ...base, notice: "Couldn't move the browser to another window." },
      true,
    );

    expect(fake.popups.getShowCount()).toBe(1);
    expect(fake.popups.getHoldCount()).toBe(0);
    const alertToast = popupRoot.querySelector<HTMLElement>('[role="alert"]')!;
    expect(alertToast.style.pointerEvents).toBe("none");
    expect(host.querySelector("[data-popup-passive-bridge]")).toBeNull();

    // 2. Info toast WITH action button: show() initially, toast box pointer-events: auto, PassivePopupTabBridge mounts in cross-doc.
    renderWith({
      ...base,
      notice: null,
      info: {
        text: "Now using my profile.",
        action: { label: "Start new Sessions this way too", defaultProfile: "default" },
      },
    });
    expect(fake.popups.getShowCount()).toBe(1);
    expect(fake.popups.getHoldCount()).toBe(0);
    const statusToast = popupRoot.querySelector<HTMLElement>('[role="status"]')!;
    expect(statusToast.style.pointerEvents).toBe("auto");

    // Keyboard Tab entering the cross-document PassivePopupTabBridge elevates show() -> temporary hold()!
    const bridge = host.querySelector<HTMLElement>("[data-popup-passive-bridge]")!;
    expect(bridge).not.toBeNull();
    act(() => {
      bridge.focus();
    });
    expect(fake.popups.getHoldCount()).toBe(1);
    const actionBtn = popupRoot.querySelector<HTMLButtonElement>(".fc-toast-action")!;
    expect(popupDoc.activeElement).toBe(actionBtn);

    // Pressing Escape exits passive elevation and returns holdCount to 0 while toast remains in show().
    act(() => {
      const popupWin = popupDoc.defaultView ?? window;
      popupDoc.dispatchEvent(new popupWin.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(fake.popups.getHoldCount()).toBe(0);
    expect(fake.popups.getShowCount()).toBe(1);

    // Clicking action invokes setDefaultProfile.
    act(() => actionBtn.click());
    expect(actions.setDefaultProfile).toHaveBeenCalledWith({ surface: base.surface, profile: "default" });
  });
});
