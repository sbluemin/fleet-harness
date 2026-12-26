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
    setTabAlias: make(),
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
    setViewportPan: make(),
    sendViewportPanInput: make(),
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

    // Take over button emits control: "take" and agent mode NEVER renders a minimize toggle.
    expect(pill.querySelector(".fc-guard-button.is-minimize")).toBeNull();
    const buttons = pill.querySelectorAll<HTMLButtonElement>(".fc-guard-button");
    act(() => buttons[0]!.click());
    expect(actions.setControl).toHaveBeenCalledWith({ surface: base.surface, control: "take" });

    // User mode with attention on the SAME tab: no "View requested tab" button, explicit completed/incomplete return,
    // C3 login scope shown only for login requests, and V2 keyboard-accessible details expansion.
    renderWith({
      ...base,
      chrome: {
        ...base.chrome!,
        activeTabId: "tab-1",
        tabs: [
          { ...base.chrome!.tabs[0]!, id: "tab-1", title: "Sign in", url: "https://auth.example.com/login?token=secret", displayNumber: 1 },
          { ...base.chrome!.tabs[1]!, id: "tab-2", title: "Sign in", url: "https://auth.example.com/billing", displayNumber: 2 },
        ],
      },
      control: {
        holder: "user",
        spaceId: "default",
        reason: "Complete 2FA login for this workspace account before continuing",
        attention: {
          reason: "Complete 2FA login for this workspace account before continuing",
          actor: "M3",
          tabId: "tab-1",
          tabTitle: "Sign in",
          kind: "login",
          sameSiteOtherTabCount: 1,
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
    expect(userPill.textContent).toContain("You're in control");
    expect(userPill.querySelector(".is-return-primary")).not.toBeNull();
    expect(userPill.querySelector(".is-return-incomplete")).not.toBeNull();
    expect(userPill.querySelector(".is-extend, .is-stop, .is-minimize")).toBeNull();
    expect(userPill.textContent).not.toContain("token=secret");
    expect(userPill.querySelector(".fc-guard-countdown")).not.toBeNull();
    // C1: same tab -> no "View requested tab" button.
    expect(userPill.querySelector(".fc-guard-button.is-view-tab")).toBeNull();
    // C3: login request with 1 same-site other tab shows scope note without leaking cookies/tokens.
    expect(userPill.querySelector(".fc-guard-scope")?.textContent).toContain("1 other open tab on the same site");

    // V2: expand details and collapse via Escape.
    const detailsBtn = userPill.querySelector<HTMLButtonElement>(".fc-guard-button.is-details")!;
    expect(detailsBtn.getAttribute("aria-expanded")).toBe("false");
    act(() => detailsBtn.click());
    expect(detailsBtn.getAttribute("aria-expanded")).toBe("true");
    expect(userPill.classList.contains("is-expanded")).toBe(true);
    expect(userPill.textContent).toContain("Complete 2FA login for this workspace account before continuing");
    expect(userPill.textContent).not.toContain("token=secret");
    expect(userPill.querySelector(".fc-guard-details")?.textContent).toContain("Sign in · Tab 1");
    act(() => {
      userPill.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(detailsBtn.getAttribute("aria-expanded")).toBe("false");
    expect(userPill.querySelector(".fc-guard-details")).toBeNull();

    // C2: extend, completed return, incomplete return, stop, and slim-bar minimize toggle.
    act(() => detailsBtn.click());
    act(() => userPill.querySelector<HTMLButtonElement>(".fc-guard-button.is-extend")!.click());
    expect(actions.setControl).toHaveBeenCalledWith({ surface: base.surface, control: "extend", extendMs: 120_000 });
    act(() => userPill.querySelector<HTMLButtonElement>(".fc-guard-button.is-return-primary")!.click());
    expect(actions.setControl).toHaveBeenCalledWith({ surface: base.surface, control: "return", outcome: "completed" });
    act(() => userPill.querySelector<HTMLButtonElement>(".fc-guard-button.is-return-incomplete")!.click());
    expect(actions.setControl).toHaveBeenCalledWith({ surface: base.surface, control: "return", outcome: "incomplete" });
    act(() => userPill.querySelector<HTMLButtonElement>(".fc-guard-button.is-stop")!.click());
    expect(actions.setControl).toHaveBeenCalledWith({ surface: base.surface, control: "stop" });

    // C2: Minimize user handoff card to 1-line slim bar (countdown + Done & return + Expand) and restore.
    const minBtn = userPill.querySelector<HTMLButtonElement>(".fc-guard-button.is-minimize")!;
    expect(minBtn).not.toBeNull();
    act(() => minBtn.click());
    expect(userPill.classList.contains("is-minimized")).toBe(true);
    expect(userPill.querySelector(".fc-guard-countdown")).not.toBeNull();
    expect(userPill.querySelector(".fc-guard-button.is-return-primary")).not.toBeNull();
    const expandBtn = userPill.querySelector<HTMLButtonElement>(".fc-guard-button.is-expand")!;
    expect(expandBtn).not.toBeNull();
    act(() => userPill.querySelector<HTMLButtonElement>(".fc-guard-button.is-return-primary")!.click());
    expect(actions.setControl).toHaveBeenLastCalledWith({ surface: base.surface, control: "return", outcome: "completed" });
    act(() => expandBtn.click());
    expect(userPill.classList.contains("is-minimized")).toBe(false);
    expect(userPill.querySelector(".fc-guard-header")).not.toBeNull();

    // C1: when displayed tab differs from requested tab, "View requested tab" appears and switches only on click.
    renderWith({
      ...base,
      chrome: {
        ...base.chrome!,
        activeTabId: "tab-2",
        tabs: [
          { ...base.chrome!.tabs[0]!, id: "tab-1", title: "Sign in", url: "https://auth.example.com/login", displayNumber: 1 },
          { ...base.chrome!.tabs[1]!, id: "tab-2", title: "Sign in", url: "https://auth.example.com/billing", displayNumber: 2 },
        ],
      },
      control: {
        holder: "user",
        spaceId: "default",
        reason: "Approve checkout form",
        attention: {
          reason: "Approve checkout form",
          actor: "M3",
          tabId: "tab-1",
          tabTitle: "Sign in",
          kind: "general",
          sameSiteOtherTabCount: 1,
          expiresAt: Date.now() + 90_000,
        },
        pointer: null,
      },
    });
    // C2: when displayed tab differs from requested tab, "View requested tab" is directly visible in the card
    // (not hidden in disclosure, not duplicated in details), stays accessible when minimized, and switches only on click.
    expect(actions.selectTab).not.toHaveBeenCalled();
    const mismatchPill = popupRoot.querySelector<HTMLElement>(".fc-guard-pill")!;
    // C3: general (non-login) request does NOT show same-site login scope note.
    expect(mismatchPill.querySelector(".fc-guard-scope")).toBeNull();
    expect(mismatchPill.textContent).toContain("Viewing a different tab");
    const directViewTabBtns = mismatchPill.querySelectorAll<HTMLButtonElement>(".fc-guard-button.is-view-tab");
    expect(directViewTabBtns).toHaveLength(1);
    act(() => directViewTabBtns[0]!.click());
    expect(actions.selectTab).toHaveBeenCalledWith({ surface: base.surface, tabId: "tab-1" });
    // Expanding details must not duplicate the "View requested tab" button.
    act(() => mismatchPill.querySelector<HTMLButtonElement>(".is-details")!.click());
    expect(mismatchPill.querySelectorAll(".fc-guard-button.is-view-tab")).toHaveLength(1);
    expect(mismatchPill.querySelector(".fc-guard-details .is-view-tab")).toBeNull();
    // Minimized slim bar still keeps "View requested tab" accessible on a different tab.
    act(() => mismatchPill.querySelector<HTMLButtonElement>(".fc-guard-button.is-minimize")!.click());
    expect(mismatchPill.classList.contains("is-minimized")).toBe(true);
    const slimViewTabBtn = mismatchPill.querySelector<HTMLButtonElement>(".fc-guard-button.is-view-tab")!;
    expect(slimViewTabBtn).not.toBeNull();
    act(() => slimViewTabBtn.click());
    expect(actions.selectTab).toHaveBeenCalledTimes(2);

    // Manual user takeover (non-asked) uses plain return without outcome (unknown).
    renderWith({
      ...base,
      control: {
        holder: "user",
        spaceId: "default",
        reason: null,
        attention: null,
        pointer: null,
      },
    });
    const manualPill = popupRoot.querySelector<HTMLElement>(".fc-guard-pill")!;
    const manualReturnBtn = manualPill.querySelectorAll<HTMLButtonElement>(".fc-guard-button")[0]!;
    act(() => manualReturnBtn.click());
    expect(actions.setControl).toHaveBeenCalledWith({ surface: base.surface, control: "return" });

    // V1: multi-actor current-tab pill shows "Worker A +1", and retains Worker A between actions.
    renderWith({
      ...base,
      control: {
        holder: "agent",
        spaceId: "default",
        reason: null,
        targetScope: "current-tab",
        targetTabId: "tab-1",
        activeActor: "Worker A",
        activeActors: ["Worker A", "Worker B"],
        activeAction: { tabId: "tab-1", actor: "Worker A", tool: "wait_for", summary: "selector #done", startedAt: Date.now() },
        pointer: null,
      },
    });
    const multiPill = popupRoot.querySelector<HTMLElement>(".fc-guard-pill")!;
    expect(multiPill.textContent).toContain("Worker A +1");
    expect(multiPill.textContent).toContain("Waiting");

    // V2: viewing tab-2 while Worker A works on tab-1 -> no purple border FX/cursor, non-blocking wrapper,
    // bottom pill shows target tab title + disambiguator + Go to tab button + Stop button, and URL bar stays unlocked.
    renderWith({
      ...base,
      chrome: {
        ...base.chrome!,
        activeTabId: "tab-2",
        tabs: [
          { ...base.chrome!.tabs[0]!, id: "tab-1", title: "Dashboard", url: "https://app.example.com/1", displayNumber: 1 },
          { ...base.chrome!.tabs[1]!, id: "tab-2", title: "Dashboard", url: "https://app.example.com/2", displayNumber: 2 },
        ],
      },
      control: {
        holder: "agent",
        spaceId: "default",
        reason: null,
        targetScope: "other-tab",
        targetTabId: "tab-1",
        activeActor: "Worker A",
        activeActors: ["Worker A"],
        activeAction: { tabId: "tab-1", actor: "Worker A", tool: "wait_for", summary: "selector #ready", startedAt: Date.now() },
        pointer: null,
      },
    });
    const otherGuard = popupRoot.querySelector<HTMLElement>(".fc-guard")!;
    expect(otherGuard.classList.contains("is-agent")).toBe(true);
    expect(otherGuard.classList.contains("is-other-tab")).toBe(true);
    expect(otherGuard.style.pointerEvents).toBe("none");
    expect(popupRoot.querySelector(".fc-guard-stage")).toBeNull();
    expect(popupRoot.querySelector(".fc-guard-fx")).toBeNull();
    expect(popupRoot.querySelector(".fc-guard-cursor")).toBeNull();
    const otherPill = popupRoot.querySelector<HTMLElement>(".fc-guard-pill")!;
    expect(otherPill.textContent).toContain("Worker A");
    expect(otherPill.textContent).toContain("Dashboard · Tab 1");
    expect(otherPill.textContent).toContain("Waiting");
    const goTabBtn = otherPill.querySelector<HTMLButtonElement>(".fc-guard-button.is-go-tab")!;
    expect(goTabBtn).not.toBeNull();
    act(() => goTabBtn.click());
    expect(actions.selectTab).toHaveBeenCalledWith({ surface: base.surface, tabId: "tab-1" });
    act(() => otherPill.querySelector<HTMLButtonElement>(".fc-guard-button.is-stop")!.click());
    expect(actions.setControl).toHaveBeenLastCalledWith({ surface: base.surface, control: "stop" });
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
