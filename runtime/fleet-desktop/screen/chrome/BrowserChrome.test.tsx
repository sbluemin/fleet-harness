// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { ChromeBridgeActionKey, ChromeBridgeClient, ChromeSnapshot } from "../../bridge/chrome.js";
import { mountBrowserChrome } from "./mount.js";
import { buildPreviewSnapshot, PREVIEW_REMOTE_FRAME_JPEG } from "./preview/fixtures.js";
import type { ChromePopoverRequest, RemoteFramePacket } from "./types.js";

function createMockActions(): {
  readonly actions: ChromeBridgeClient;
  readonly calls: Array<{ readonly key: ChromeBridgeActionKey; readonly args: unknown }>;
} {
  const calls: Array<{ readonly key: ChromeBridgeActionKey; readonly args: unknown }> = [];
  const make = (key: ChromeBridgeActionKey) =>
    vi.fn(async (args: unknown) => {
      calls.push({ key, args });
      return undefined;
    });

  const actions = {
    navigate: make("navigate"),
    newTab: make("newTab"),
    selectTab: make("selectTab"),
    closeTab: make("closeTab"),
    selectSpace: make("selectSpace"),
    setStripPrefs: make("setStripPrefs"),
    detach: make("detach"),
    reattach: make("reattach"),
    requestHide: make("requestHide"),
    openExternal: make("openExternal"),
    setDraft: make("setDraft"),
    suggest: make("suggest"),
    setSuggestEnabled: make("setSuggestEnabled"),
    captureScreenshot: make("captureScreenshot"),
    annotateInspect: make("annotateInspect"),
    deliverAttachment: make("deliverAttachment"),
    setViewport: make("setViewport"),
    setViewportPan: make("setViewportPan"),
    sendViewportPanInput: make("sendViewportPanInput"),
    setViewerQuality: make("setViewerQuality"),
    setProfile: make("setProfile"),
    setDefaultProfile: make("setDefaultProfile"),
    listImportSources: make("listImportSources"),
    importChromeProfile: make("importChromeProfile"),
    clearProfile: make("clearProfile"),
    answerPageDialog: make("answerPageDialog"),
    setControl: make("setControl"),
    sendRemoteInput: make("sendRemoteInput"),
    answerSelectPopup: make("answerSelectPopup"),
    answerPermission: make("answerPermission"),
    openFileChooser: make("openFileChooser"),
    cancelFileChooser: make("cancelFileChooser"),
    pickPassword: make("pickPassword"),
    answerPasswordPrompt: make("answerPasswordPrompt"),
    setPasswordRevealRect: make("setPasswordRevealRect"),
    openRemoteFrames: make("openRemoteFrames"),
  } as unknown as ChromeBridgeClient;

  return { actions, calls };
}

describe("Fleet Browser React chrome (mountBrowserChrome)", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
    vi.useRealTimers();
  });

  function mountHarness(initial: ChromeSnapshot, initialFrame: RemoteFramePacket | null = null) {
    const host = document.createElement("div");
    const popupRoot = document.createElement("div");
    document.body.append(host, popupRoot);
    let snapshot = initial;
    let frame = initialFrame;
    const listeners = new Set<() => void>();
    const frameListeners = new Set<(next: RemoteFramePacket | null) => void>();
    const pageAreas: Array<HTMLElement | null> = [];
    const popovers: Array<ChromePopoverRequest | null> = [];
    const { actions, calls } = createMockActions();
    const popups = {
      root: {
        get: () => popupRoot,
        subscribe: () => () => undefined,
      },
      hold: () => () => undefined,
      show: () => () => undefined,
    };

    let handle!: ReturnType<typeof mountBrowserChrome>;
    act(() => {
      handle = mountBrowserChrome(host, {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        actions,
        popups,
        onPageAreaElement: (el) => pageAreas.push(el),
        onPopoverChange: (next) => popovers.push(next),
        remoteFrames: {
          getCurrent: () => frame,
          subscribe: (listener) => {
            frameListeners.add(listener);
            return () => frameListeners.delete(listener);
          },
        },
      });
    });

    const cleanup = () => {
      act(() => handle.unmount());
      host.remove();
      popupRoot.remove();
    };
    cleanups.push(cleanup);

    return {
      host,
      actions,
      calls,
      pageAreas,
      popovers,
      updateSnapshot(next: ChromeSnapshot) {
        snapshot = next;
        act(() => {
          for (const listener of listeners) listener();
        });
      },
      pushFrame(next: RemoteFramePacket | null) {
        frame = next;
        act(() => {
          for (const listener of frameListeners) listener(next);
        });
      },
      unmountNow: cleanup,
    };
  }

  it("mounts into host, reports PageArea element lifecycle, and emits address/tab/detach/hide actions", () => {
    const initial = buildPreviewSnapshot({
      mode: "managed",
      layout: "vertical-collapsed",
      scenario: "active",
      surfaceMode: "pane",
      lang: "en",
      platform: "darwin",
      spaceId: "default",
      activeTabId: "tab-1",
    });
    const h = mountHarness(initial);

    // PageArea reported on mount
    const pageEl = h.host.querySelector<HTMLElement>("[data-fc-page-area='true']");
    expect(pageEl).not.toBeNull();
    expect(h.pageAreas[h.pageAreas.length - 1]).toBe(pageEl);

    // Pin vertical rail
    act(() => {
      h.host.querySelector<HTMLButtonElement>(".fc-rail-pin")!.click();
    });
    expect(h.calls.at(-1)).toEqual({
      key: "setStripPrefs",
      args: { surface: initial.surface, pinned: true },
    });

    // Select second tab and open new tab
    act(() => {
      h.host.querySelector<HTMLElement>(".fc-tab[data-id='tab-2']")!.click();
    });
    expect(h.calls.at(-1)).toEqual({
      key: "selectTab",
      args: { surface: initial.surface, tabId: "tab-2" },
    });
    act(() => {
      h.host.querySelector<HTMLButtonElement>(".fc-row.fc-new")!.click();
    });
    expect(h.calls.at(-1)).toEqual({
      key: "newTab",
      args: { surface: initial.surface },
    });

    // Submit URL from address bar
    const input = h.host.querySelector<HTMLInputElement>(".fc-url-input")!;
    act(() => {
      input.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "https://fleet.dev/new");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      h.host.querySelector<HTMLFormElement>("form.fc-url")!.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(h.calls.some((call) => call.key === "navigate" && (call.args as { url: string }).url === "https://fleet.dev/new")).toBe(true);

    // Detach in pane mode, requestHide on close button
    act(() => {
      h.host.querySelector<HTMLButtonElement>(".fc-detach")!.click();
    });
    expect(h.calls.at(-1)).toEqual({ key: "detach", args: { surface: initial.surface } });

    act(() => {
      h.host.querySelector<HTMLButtonElement>(".fc-close-view")!.click();
    });
    expect(h.calls.at(-1)).toEqual({ key: "requestHide", args: { surface: initial.surface } });

    // Switch to detached window mode -> detach button emits reattach
    h.updateSnapshot({ ...initial, mode: "window" });
    act(() => {
      h.host.querySelector<HTMLButtonElement>(".fc-detach")!.click();
    });
    expect(h.calls.at(-1)).toEqual({ key: "reattach", args: { surface: initial.surface } });

    // Unmount reports PageArea null
    h.unmountNow();
    expect(h.pageAreas.at(-1)).toBeNull();
  });

  it("keeps new-tab usable while an agent drives, and keeps the agent tab close-locked after switching to the new tab", () => {
    const locked = buildPreviewSnapshot({
      mode: "managed",
      layout: "horizontal",
      scenario: "agent-locked",
      surfaceMode: "pane",
      lang: "en",
      platform: "win32",
      spaceId: "default",
      activeTabId: "tab-1",
    });
    const h = mountHarness(locked);

    const input = h.host.querySelector<HTMLInputElement>(".fc-url-input")!;
    const newTabBtn = h.host.querySelector<HTMLButtonElement>(".fc-row.fc-new")!;
    expect(input.disabled).toBe(true);
    expect(newTabBtn.disabled).toBe(false);
    expect(newTabBtn.title).toBe("New tab");
    expect(h.host.querySelector<HTMLButtonElement>(".fc-tab[data-id='tab-1'] .fc-tab-close")!.disabled).toBe(true);

    act(() => {
      h.host.querySelector<HTMLFormElement>("form.fc-url")!.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(h.calls.some((call) => call.key === "navigate")).toBe(false);

    act(() => {
      newTabBtn.click();
    });
    expect(h.calls.at(-1)).toEqual({ key: "newTab", args: { surface: locked.surface } });

    // After the newly created user tab becomes active, address bar unlocks while the driving agent tab remains close-locked.
    const afterNewTab: ChromeSnapshot = {
      ...locked,
      chrome: {
        ...locked.chrome!,
        activeTabId: "tab-new",
        tabs: [
          ...locked.chrome!.tabs,
          {
            id: "tab-new",
            spaceId: "default",
            url: "about:blank",
            title: "",
            favicon: null,
            loading: false,
            canGoBack: false,
            canGoForward: false,
          },
        ],
      },
      control: null,
    };
    h.updateSnapshot(afterNewTab);

    expect(h.host.querySelector<HTMLInputElement>(".fc-url-input")!.disabled).toBe(false);
    const agentTabClose = h.host.querySelector<HTMLButtonElement>(".fc-tab[data-id='tab-1'] .fc-tab-close")!;
    expect(agentTabClose.disabled).toBe(true);
    expect(agentTabClose.title).toBe("The agent is driving this tab. Take over to use it yourself.");
    expect(h.host.querySelector<HTMLButtonElement>(".fc-tab[data-id='tab-new'] .fc-tab-close")!.disabled).toBe(false);
  });

  it("renders injected remote frames, forwards mapped input, excludes Console shortcuts, and blocks unsafe URLs", async () => {
    const remote = buildPreviewSnapshot({
      mode: "remote-control",
      layout: "horizontal",
      scenario: "active",
      surfaceMode: "pane",
      lang: "en",
      platform: "darwin",
      spaceId: "default",
      activeTabId: "tab-1",
    });
    const h = mountHarness(remote, {
      tabId: "tab-1",
      src: PREVIEW_REMOTE_FRAME_JPEG,
      meta: { cssWidth: 400, cssHeight: 600 },
    });

    // Displays execution host label as plain text (no host/port fabrication)
    expect(h.host.querySelector(".fc-view-mark-badge")!.textContent).toBe("Remote");
    expect(h.host.querySelector(".fc-view-mark-place")!.textContent).toBe("Managing Desktop");

    const img = h.host.querySelector<HTMLImageElement>("img.fc-frame")!;
    expect(img).not.toBeNull();
    vi.spyOn(img, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 50,
      width: 800,
      height: 600,
      right: 900,
      bottom: 650,
      x: 100,
      y: 50,
      toJSON: () => ({}),
    });

    // Pointer click focuses hidden IME target and maps click through top-center letterbox into remote viewport coords
    await act(async () => {
      img.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 500, clientY: 350 }));
      await Promise.resolve();
    });
    const allInputEvents = h.calls
      .filter((call) => call.key === "sendRemoteInput")
      .flatMap((call) => (call.args as { events: unknown[] }).events);
    expect(allInputEvents).toContainEqual(
      expect.objectContaining({ kind: "mouse", type: "down", x: 200, y: 300, button: "left" }),
    );

    // Console global shortcut (Mod+KeyK on darwin = metaKey + KeyK) is NOT forwarded remotely
    const beforeShortcutCount = h.calls.filter((call) => call.key === "sendRemoteInput").length;
    const stage = h.host.querySelector<HTMLElement>(".fc-remote-stage")!;
    act(() => {
      stage.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "k", code: "KeyK", metaKey: true }),
      );
    });
    expect(h.calls.filter((call) => call.key === "sendRemoteInput").length).toBe(beforeShortcutCount);

    // Ordinary key IS forwarded remotely
    act(() => {
      stage.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "a", code: "KeyA", keyCode: 65 }),
      );
    });
    expect(h.calls.filter((call) => call.key === "sendRemoteInput").length).toBeGreaterThan(beforeShortcutCount);

    // Unsafe external frame src is rejected and falls back to empty/waiting stage
    h.pushFrame({ tabId: "tab-1", src: "https://untrusted.example/frame.jpg" });
    expect(h.host.querySelector("img.fc-frame")).toBeNull();
    expect(h.host.querySelector(".fc-empty-title")!.textContent).toContain("Waiting for the latest frame");
  });

  it("keeps every narrow-pane address-bar button strictly left of the Windows trailing cutout in single-server and multi-server modes", () => {
    // Helper that computes exact flex-row horizontal geometry of `.fc-strip-main` according to chrome.css tokens,
    // verifying no visible button can invade `[stripWidth - trailingPx, stripWidth]`.
    const assertToolbarFitsBeforeCutout = (host: HTMLElement, stripWidth: number, trailingPx: number) => {
      const strip = host.querySelector<HTMLElement>(".fc-strip")!;
      const main = host.querySelector<HTMLElement>(".fc-strip-main")!;
      const pads = Array.from(strip.querySelectorAll<HTMLElement>(":scope > .fc-pad"));
      expect(pads).toHaveLength(2);
      expect(pads[1]!.style.width).toBe(`${trailingPx}px`);

      const density = main.getAttribute("data-density");
      const iconPx = density === "tight" ? 26 : density === "compact" ? 28 : 30;
      const gapPx = density === "normal" ? 4 : 2;
      const padTotalPx = density === "tight" ? 8 : density === "compact" ? 12 : 16;
      const urlMinPx = main.getAttribute("data-url-shrink") === "true"
        ? 0
        : density === "tight"
          ? 56
          : density === "compact"
            ? 72
            : 80;

      const visibleButtons = Array.from(main.querySelectorAll<HTMLButtonElement>(":scope > button.fc-icon"));
      const itemCount = visibleButtons.length + (main.querySelector(":scope > form.fc-url") ? 1 : 0);
      const minRequiredWidth =
        padTotalPx + visibleButtons.length * iconPx + urlMinPx + Math.max(0, itemCount - 1) * gapPx;
      const availableBeforeCutout = stripWidth - trailingPx;
      expect(minRequiredWidth).toBeLessThanOrEqual(availableBeforeCutout);
    };

    const origGetRect = HTMLElement.prototype.getBoundingClientRect;
    let mockStripWidth = 356;
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("fc-strip")) {
        return {
          x: 604,
          y: 0,
          left: 604,
          top: 0,
          width: mockStripWidth,
          height: 52,
          right: 604 + mockStripWidth,
          bottom: 52,
          toJSON: () => ({}),
        };
      }
      return origGetRect.call(this);
    });

    try {
      // 1) Single-server Windows narrow pane (960x740 -> 356px pane, 138px caption cutout):
      //    detach (↗) and spaces (🏠) collapse into ⋮ menu; ⋮ and × remain visible before x=822.
      const singleServerNarrow = buildPreviewSnapshot({
        mode: "managed",
        layout: "vertical-collapsed",
        scenario: "active",
        surfaceMode: "pane",
        lang: "en",
        platform: "win32",
        spaceId: "default",
        activeTabId: "tab-1",
      });
      expect(singleServerNarrow.trailing).toBe(138);
      const hSingle = mountHarness(singleServerNarrow);

      expect(hSingle.host.querySelector(".fc-detach")).toBeNull();
      expect(hSingle.host.querySelector(".fc-spaces-button")).toBeNull();
      expect(hSingle.host.querySelector(".fc-more-button")).not.toBeNull();
      expect(hSingle.host.querySelector(".fc-close-view")).not.toBeNull();
      assertToolbarFitsBeforeCutout(hSingle.host, 356, 138);

      // Opening ⋮ exposes the collapsed Spaces and Detach actions and wires them identically.
      act(() => {
        hSingle.host.querySelector<HTMLButtonElement>(".fc-more-button")!.click();
      });
      const overflowDetach = document.querySelector<HTMLButtonElement>('[data-fc-overflow-item="detach"]');
      const overflowSpaces = document.querySelector<HTMLButtonElement>('[data-fc-overflow-item="spaces"]');
      expect(overflowDetach).not.toBeNull();
      expect(overflowSpaces).not.toBeNull();

      act(() => {
        overflowSpaces!.click();
      });
      expect(hSingle.popovers.at(-1)).toEqual({ kind: "spaces" });

      // Re-open ⋮ and trigger collapsed Detach.
      act(() => {
        hSingle.host.querySelector<HTMLButtonElement>(".fc-more-button")!.click();
      });
      act(() => {
        document.querySelector<HTMLButtonElement>('[data-fc-overflow-item="detach"]')!.click();
      });
      expect(hSingle.calls.at(-1)).toEqual({ key: "detach", args: { surface: singleServerNarrow.surface } });

      // 2) Ultra-narrow pane at MIN_WINDOW_WIDTH=900 (296px pane, 138px trailing cutout):
      //    back/forward also collapse into ⋮ while reload, URL, ⋮, and × fit before cutout.
      mockStripWidth = 296;
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
      expect(hSingle.host.querySelector(".fc-reload")).not.toBeNull();
      expect(hSingle.host.querySelector(".fc-more-button")).not.toBeNull();
      expect(hSingle.host.querySelector(".fc-close-view")).not.toBeNull();
      assertToolbarFitsBeforeCutout(hSingle.host, 296, 138);
      act(() => {
        hSingle.host.querySelector<HTMLButtonElement>(".fc-more-button")!.click();
      });
      expect(document.querySelector('[data-fc-overflow-item="back"]')).not.toBeNull();
      expect(document.querySelector('[data-fc-overflow-item="forward"]')).not.toBeNull();
      hSingle.unmountNow();

      // 3) Multi-server narrow pane (356px):
      //    - When top server bar clears caption cutout (trailing=0): all controls stay visible uncollapsed.
      //    - When trailing=138 is projected (caption overlay overhang): trailing cutout is still respected.
      mockStripWidth = 356;
      const multiServerNoCutout = { ...singleServerNarrow, trailing: 0 };
      const hMulti = mountHarness(multiServerNoCutout);
      expect(hMulti.host.querySelector(".fc-detach")).not.toBeNull();
      expect(hMulti.host.querySelector(".fc-spaces-button")).not.toBeNull();
      expect(hMulti.host.querySelector(".fc-more-button")).not.toBeNull();
      expect(hMulti.host.querySelector(".fc-close-view")).not.toBeNull();
      assertToolbarFitsBeforeCutout(hMulti.host, 356, 0);

      hMulti.updateSnapshot({ ...singleServerNarrow, trailing: 138 });
      expect(hMulti.host.querySelector(".fc-detach")).toBeNull();
      expect(hMulti.host.querySelector(".fc-spaces-button")).toBeNull();
      expect(hMulti.host.querySelector(".fc-more-button")).not.toBeNull();
      expect(hMulti.host.querySelector(".fc-close-view")).not.toBeNull();
      assertToolbarFitsBeforeCutout(hMulti.host, 356, 138);
    } finally {
      rectSpy.mockRestore();
    }
  });

  it("renders Console commodore avatars across spaces cards, address bar current/leaving, narrow MoreMenu, and commodore-only empty stages", () => {
    const base = buildPreviewSnapshot({
      mode: "managed",
      layout: "vertical-collapsed",
      scenario: "active",
      surfaceMode: "pane",
      lang: "ko",
      platform: "darwin",
      spaceId: "commodore:cmd-bori",
      activeTabId: "tab-bori",
    });

    const snapshotA: ChromeSnapshot = {
      ...base,
      spaceId: "commodore:cmd-bori",
      chrome: {
        ...base.chrome!,
        available: true,
        activeTabId: "tab-bori",
        spaces: [
          { id: "default", kind: "default", label: "", viewportPreset: "responsive", driving: false, agentTabIds: [] },
          {
            id: "commodore:cmd-bori",
            kind: "commodore",
            label: "보리",
            avatar: { base: 17, tone: null },
            viewportPreset: "responsive",
            driving: false,
            agentTabIds: [],
          },
          {
            id: "commodore:cmd-world",
            kind: "commodore",
            label: "플릿 더 월드",
            avatar: { base: 5, tone: "amber" },
            viewportPreset: "responsive",
            driving: false,
            agentTabIds: [],
          },
          {
            id: "commodore:cmd-missing",
            kind: "commodore",
            label: "미배정",
            viewportPreset: "responsive",
            driving: false,
            agentTabIds: [],
          },
        ],
        tabs: [
          {
            id: "tab-bori",
            spaceId: "commodore:cmd-bori",
            title: "Bori Tab",
            url: "https://example.com/bori",
            favicon: null,
            loading: false,
            canGoBack: false,
            canGoForward: false,
          },
          {
            id: "tab-world",
            spaceId: "commodore:cmd-world",
            title: "World Tab",
            url: "https://example.com/world",
            favicon: null,
            loading: false,
            canGoBack: false,
            canGoForward: false,
          },
          {
            id: "tab-missing",
            spaceId: "commodore:cmd-missing",
            title: "Missing Tab",
            url: "https://example.com/missing",
            favicon: null,
            loading: false,
            canGoBack: false,
            canGoForward: false,
          },
        ],
      },
    };

    const harness = mountHarness(snapshotA);

    // 1. Address bar current face renders commodore:cmd-bori promoted avatar (base 17).
    const initialFace = harness.host.querySelector(".fc-spaces-face [data-fc-space-avatar]");
    expect(initialFace?.getAttribute("data-commodore-id")).toBe("cmd-bori");
    expect(initialFace?.getAttribute("data-avatar-base")).toBe("17");
    expect(initialFace?.getAttribute("data-avatar-promoted")).toBe("true");
    expect(initialFace?.querySelector("canvas.mongle-avatar.is-commodore")).not.toBeNull();

    // 2. Spaces popover renders default home glyph + each commodore's own avatar (including fallback).
    act(() => {
      harness.host.querySelector<HTMLButtonElement>(".fc-spaces-button")!.click();
    });
    const defaultTile = document.querySelector<HTMLButtonElement>('.fc-space-tile[data-space-id="default"]');
    expect(defaultTile?.querySelector("[data-fc-space-avatar]")).toBeNull();
    expect(defaultTile?.querySelector(".fc-space-mark svg")).not.toBeNull();

    const boriTile = document.querySelector<HTMLButtonElement>('.fc-space-tile[data-space-id="commodore:cmd-bori"]');
    expect(boriTile?.querySelector("[data-fc-space-avatar]")?.getAttribute("data-avatar-base")).toBe("17");

    const worldTile = document.querySelector<HTMLButtonElement>('.fc-space-tile[data-space-id="commodore:cmd-world"]');
    expect(worldTile?.querySelector("[data-fc-space-avatar]")?.getAttribute("data-avatar-base")).toBe("5");
    expect(worldTile?.querySelector("[data-fc-space-avatar]")?.getAttribute("data-avatar-tone")).toBe("amber");

    const missingTile = document.querySelector<HTMLButtonElement>('.fc-space-tile[data-space-id="commodore:cmd-missing"]');
    expect(missingTile?.querySelector("[data-fc-space-avatar]")?.getAttribute("data-avatar-fallback")).toBe("true");
    expect(missingTile?.disabled).toBe(false);

    // Close popover by selecting commodore:cmd-world.
    act(() => {
      worldTile!.click();
    });

    // 3. Switching space populates leaving (cmd-bori) and current (cmd-world) faces with their own owners.
    const snapshotB: ChromeSnapshot = {
      ...snapshotA,
      spaceId: "commodore:cmd-world",
      chrome: { ...snapshotA.chrome!, activeTabId: "tab-world" },
    };
    harness.updateSnapshot(snapshotB);
    const leavingAvatar = harness.host.querySelector(".fc-spaces-face.is-leaving [data-fc-space-avatar]");
    const currentAvatar = harness.host.querySelector(".fc-spaces-face:not(.is-leaving) [data-fc-space-avatar]");
    expect(leavingAvatar?.getAttribute("data-commodore-id")).toBe("cmd-bori");
    expect(leavingAvatar?.getAttribute("data-avatar-base")).toBe("17");
    expect(currentAvatar?.getAttribute("data-commodore-id")).toBe("cmd-world");
    expect(currentAvatar?.getAttribute("data-avatar-base")).toBe("5");
    expect(currentAvatar?.getAttribute("data-avatar-tone")).toBe("amber");

    // 4. Updating the current commodore's avatar in-place updates base/tone without replacing leaving.
    const snapshotBUpdated: ChromeSnapshot = {
      ...snapshotB,
      chrome: {
        ...snapshotB.chrome!,
        spaces: snapshotB.chrome!.spaces.map((s) =>
          s.id === "commodore:cmd-world" ? { ...s, avatar: { base: 9, tone: "teal" } } : s,
        ),
      },
    };
    harness.updateSnapshot(snapshotBUpdated);
    const updatedCurrent = harness.host.querySelector(".fc-spaces-face:not(.is-leaving) [data-fc-space-avatar]");
    expect(updatedCurrent?.getAttribute("data-avatar-base")).toBe("9");
    expect(updatedCurrent?.getAttribute("data-avatar-tone")).toBe("teal");

    // 5. Local commodore empty stage renders owner avatar; default empty stage keeps globe.
    harness.updateSnapshot({
      ...snapshotBUpdated,
      chrome: { ...snapshotBUpdated.chrome!, activeTabId: null },
    });
    expect(harness.host.querySelector(".fc-empty-glyph.is-avatar [data-fc-space-avatar]")?.getAttribute("data-avatar-base")).toBe("9");

    harness.updateSnapshot({
      ...snapshotBUpdated,
      spaceId: "default",
      chrome: { ...snapshotBUpdated.chrome!, activeTabId: null },
    });
    expect(harness.host.querySelector(".fc-empty-glyph [data-fc-space-avatar]")).toBeNull();
    expect(harness.host.querySelector(".fc-empty-glyph svg")).not.toBeNull();

    // 6. Remote connected commodore empty stage renders owner avatar; disconnected keeps globe.
    harness.updateSnapshot({
      ...snapshotBUpdated,
      spaceId: "commodore:cmd-world",
      chrome: { ...snapshotBUpdated.chrome!, activeTabId: null },
      viewOnly: { place: "Mac", status: "connected" },
    });
    expect(harness.host.querySelector(".fc-empty-glyph.is-avatar [data-fc-space-avatar]")?.getAttribute("data-commodore-id")).toBe("cmd-world");

    harness.updateSnapshot({
      ...snapshotBUpdated,
      spaceId: "commodore:cmd-world",
      chrome: { ...snapshotBUpdated.chrome!, activeTabId: null },
      viewOnly: { place: "Mac", status: "manager_disconnected" },
    });
    expect(harness.host.querySelector(".fc-empty-glyph [data-fc-space-avatar]")).toBeNull();
    expect(harness.host.querySelector(".fc-empty-glyph svg")).not.toBeNull();

    // 7. Narrow MoreMenu current space row renders commodore avatar (and preserves home glyph for default).
    const origGetRect = HTMLElement.prototype.getBoundingClientRect;
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("fc-strip")) {
        return { x: 0, y: 0, left: 0, top: 0, width: 356, height: 52, right: 356, bottom: 52, toJSON: () => ({}) };
      }
      return origGetRect.call(this);
    });
    try {
      const narrowCommodore: ChromeSnapshot = {
        ...snapshotBUpdated,
        platform: "win32",
        trailing: 138,
      };
      const hNarrow = mountHarness(narrowCommodore);
      act(() => {
        hNarrow.host.querySelector<HTMLButtonElement>(".fc-more-button")!.click();
      });
      const overflowRow = document.querySelector<HTMLButtonElement>('[data-fc-overflow-item="spaces"]');
      expect(overflowRow?.querySelector(".fc-menu-glyph.is-avatar [data-fc-space-avatar]")?.getAttribute("data-avatar-base")).toBe("9");
      expect(overflowRow?.textContent).toContain("플릿 더 월드");
      hNarrow.unmountNow();
    } finally {
      rectSpy.mockRestore();
    }
  });

  it("renders C1 cross-space handoff banner in docked and detached modes and jumps to the requested tab", () => {
    const base = buildPreviewSnapshot({
      mode: "managed",
      layout: "vertical-pinned",
      scenario: "active",
      surfaceMode: "pane",
      lang: "ko",
      platform: "darwin",
      spaceId: "default",
      activeTabId: "tab-default",
    });
    const crossSpaceSnapshot: ChromeSnapshot = {
      ...base,
      spaceId: "default",
      chrome: {
        ...base.chrome!,
        activeTabId: "tab-default",
        spaces: [
          { ...base.chrome!.spaces[0]!, id: "default", kind: "default", label: "기본", control: "agent", driving: false, agentTabIds: [] },
          {
            ...base.chrome!.spaces[0]!,
            id: "commodore:ops",
            kind: "commodore",
            label: "제안3차",
            control: "user",
            driving: false,
            agentTabIds: ["tab-handoff"],
            attention: {
              reason: "2FA 로그인",
              actor: "실측-1",
              tabId: "tab-handoff",
              expiresAt: Date.now() + 90_000,
            },
          },
        ],
        tabs: [
          { ...base.chrome!.tabs[0]!, id: "tab-default", spaceId: "default", title: "홈" },
          { ...base.chrome!.tabs[0]!, id: "tab-handoff", spaceId: "commodore:ops", title: "로그인" },
        ],
      },
    };

    // Docked pane mode shows the banner and jumps straight to attention.tabId.
    const docked = mountHarness(crossSpaceSnapshot);
    const banner = docked.host.querySelector<HTMLElement>(".fc-handoff-banner")!;
    expect(banner).not.toBeNull();
    expect(banner.textContent).toContain("실측-1 · 제안3차");
    expect(banner.querySelector(".fc-handoff-banner-countdown")).not.toBeNull();
    act(() => {
      banner.querySelector<HTMLButtonElement>(".fc-handoff-banner-go")!.click();
    });
    expect(docked.actions.selectTab).toHaveBeenCalledWith({
      surface: crossSpaceSnapshot.surface,
      tabId: "tab-handoff",
    });
    docked.unmountNow();

    // Detached window mode also shows the banner and falls back to selectSpace when the space has no tabs.
    const detachedNoTabs: ChromeSnapshot = {
      ...crossSpaceSnapshot,
      mode: "window",
      chrome: {
        ...crossSpaceSnapshot.chrome!,
        tabs: [crossSpaceSnapshot.chrome!.tabs[0]!],
      },
    };
    const detached = mountHarness(detachedNoTabs);
    const detachedBanner = detached.host.querySelector<HTMLElement>(".fc-handoff-banner")!;
    expect(detachedBanner).not.toBeNull();
    act(() => {
      detachedBanner.querySelector<HTMLButtonElement>(".fc-handoff-banner-go")!.click();
    });
    expect(detached.actions.selectSpace).toHaveBeenCalledWith({
      surface: detachedNoTabs.surface,
      spaceId: "commodore:ops",
    });
    detached.unmountNow();

    // C2: Multiple waiting spaces surface reason, clickable +N badge opening SpacesPopover, and expired distinction.
    const now = Date.now();
    const multiHandoffSnapshot: ChromeSnapshot = {
      ...crossSpaceSnapshot,
      chrome: {
        ...crossSpaceSnapshot.chrome!,
        spaces: [
          crossSpaceSnapshot.chrome!.spaces[0]!,
          {
            ...crossSpaceSnapshot.chrome!.spaces[1]!,
            id: "commodore:ops",
            label: "사령관 A",
            attention: {
              actor: "목표 베타",
              reason: "2단계 인증 코드 입력",
              tabId: "tab-handoff",
              expiresAt: now + 90_000,
            },
          },
          {
            ...crossSpaceSnapshot.chrome!.spaces[1]!,
            id: "commodore:ops-2",
            label: "사령관 B",
            attention: {
              actor: "목표 감마",
              reason: "승인 확인",
              tabId: "tab-handoff-2",
              expiresAt: now - 5_000,
            },
          },
        ],
        tabs: [
          ...crossSpaceSnapshot.chrome!.tabs,
          { ...base.chrome!.tabs[0]!, id: "tab-handoff-2", spaceId: "commodore:ops-2", title: "승인" },
        ],
      },
    };
    const multi = mountHarness(multiHandoffSnapshot);
    const multiBanner = multi.host.querySelector<HTMLElement>(".fc-handoff-banner")!;
    expect(multiBanner.textContent).toContain("2단계 인증 코드 입력");
    const moreBtn = multiBanner.querySelector<HTMLButtonElement>(".fc-handoff-banner-more")!;
    expect(moreBtn).not.toBeNull();
    expect(moreBtn.textContent).toContain("외 1건");
    act(() => {
      moreBtn.click();
    });
    expect(multi.host.ownerDocument.querySelector('[data-fc-popup="spaces"]')).not.toBeNull();
    multi.unmountNow();

    // C2: Expired handoff renders .is-expired + "시간 만료" instead of a live 0:00 countdown.
    const expiredSnapshot: ChromeSnapshot = {
      ...crossSpaceSnapshot,
      chrome: {
        ...crossSpaceSnapshot.chrome!,
        spaces: [
          crossSpaceSnapshot.chrome!.spaces[0]!,
          {
            ...crossSpaceSnapshot.chrome!.spaces[1]!,
            attention: {
              actor: "목표 베타",
              reason: "로그인",
              tabId: "tab-handoff",
              expiresAt: now - 10_000,
            },
          },
        ],
      },
    };
    const expired = mountHarness(expiredSnapshot);
    const expiredBanner = expired.host.querySelector<HTMLElement>(".fc-handoff-banner")!;
    expect(expiredBanner.classList.contains("is-expired")).toBe(true);
    expect(expiredBanner.querySelector(".fc-handoff-banner-countdown.is-expired")?.textContent).toBe("시간 만료");
    expired.unmountNow();

    // V2: Active-operator tabs in vertical rail carry .has-operator for 2-row layout.
    const opSnapshot: ChromeSnapshot = {
      ...base,
      pinned: true,
      orientation: "vertical",
      chrome: {
        ...base.chrome!,
        tabs: [
          { ...base.chrome!.tabs[0]!, id: "tab-op", title: "실시간 작업보드", activeActor: "목표 알파", activeParticipantId: "part-1" },
        ],
      },
    };
    const opHarness = mountHarness(opSnapshot);
    const opTab = opHarness.host.querySelector<HTMLElement>('.fc-tab[data-id="tab-op"]')!;
    expect(opTab.classList.contains("has-operator")).toBe(true);
    expect(opTab.querySelector(".fc-tab-operator-name")?.textContent).toBe("목표 알파");
  });

  it("keeps tab strip and address bar mounted when screenshot attachment delivers a local info toast", async () => {
    vi.useFakeTimers();
    const initial = buildPreviewSnapshot({
      mode: "managed",
      layout: "horizontal",
      scenario: "active",
      surfaceMode: "pane",
      lang: "ko",
      platform: "win32",
      spaceId: "default",
      activeTabId: "tab-1",
    });
    const snapshot: ChromeSnapshot = { ...initial, captureAvailable: true };
    const h = mountHarness(snapshot);
    (h.actions.captureScreenshot as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: "iVBORw0KGgo=",
      mime: "image/png",
      width: 500,
      height: 400,
    });
    (h.actions.deliverAttachment as ReturnType<typeof vi.fn>).mockResolvedValue({ delivered: true });

    // Open More menu and trigger screenshot attachment.
    act(() => {
      h.host.querySelector<HTMLButtonElement>(".fc-more-button")!.click();
    });
    const menuItems = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    const attachScreenshotBtn = menuItems.find((btn) => btn.textContent?.includes("스크린샷 첨부"));
    expect(attachScreenshotBtn).toBeDefined();

    await act(async () => {
      attachScreenshotBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Chrome must stay mounted (no React #301 infinite render crash) while the local info toast is visible
    // and after it auto-dismisses.
    expect(h.host.querySelector(".fc-chrome")).not.toBeNull();
    expect(h.host.querySelector('[role="tablist"]')).not.toBeNull();
    expect(h.host.querySelector(".fc-strip")).not.toBeNull();
    expect(document.querySelector(".fc-toast")).not.toBeNull();

    // A fresh snapshot with structurally identical info notice must not re-trigger an infinite loop either.
    h.updateSnapshot({ ...snapshot, info: { text: "스크린샷을 이 Session의 입력창에 붙여넣었어요" } });
    h.updateSnapshot({ ...snapshot, info: { text: "스크린샷을 이 Session의 입력창에 붙여넣었어요" } });
    expect(h.host.querySelector(".fc-strip")).not.toBeNull();

    // Clear info and expire local toast timer -> chrome remains intact.
    h.updateSnapshot({ ...snapshot, info: null });
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(h.host.querySelector(".fc-chrome")).not.toBeNull();
    expect(h.host.querySelector('[role="tablist"]')).not.toBeNull();
    expect(h.host.querySelector(".fc-strip")).not.toBeNull();
    expect(document.querySelector(".fc-toast")).toBeNull();
  });

  it("shows immediate navigation progress, guards rapid double-clicks on Back, and supports mobile 1:1 scale toggle and panning", async () => {
    const initial = buildPreviewSnapshot({
      mode: "managed",
      layout: "horizontal",
      scenario: "active",
      surfaceMode: "pane",
      lang: "ko",
      platform: "darwin",
      spaceId: "default",
      activeTabId: "tab-1",
    });
    const baseSnapshot: ChromeSnapshot = {
      ...initial,
      chrome: {
        ...initial.chrome!,
        viewport: { preset: "mobile", width: 375, height: 812, setBy: "user", displayScale: "fit" },
        spaces: initial.chrome!.spaces.map((s) => (s.id === "default" ? { ...s, viewportPreset: "mobile" } : s)),
        tabs: initial.chrome!.tabs.map((tab, idx) =>
          idx === 0
            ? {
                ...tab,
                canGoBack: true,
                canGoForward: true,
                loading: false,
                viewport: { preset: "mobile", width: 375, height: 812, setBy: "user", displayScale: "fit" },
              }
            : tab,
        ),
      },
    };

    const h = mountHarness(baseSnapshot);

    // Give outer `.fc-page-area` a 500x650 box so mobile 375x812 fits at ~80%.
    const pageAreaEl = h.host.querySelector<HTMLDivElement>('[data-fc-page-area-outer="true"]')!;
    vi.spyOn(pageAreaEl, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 52,
      left: 0,
      top: 52,
      right: 500,
      bottom: 702,
      width: 500,
      height: 650,
      toJSON: () => ({}),
    });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    // Feature 1: Synchronous double-click guard + immediate indeterminate progress bar on Back click.
    let resolveNav!: () => void;
    const navPromise = new Promise<void>((resolve) => {
      resolveNav = resolve;
    });
    (h.actions.navigate as ReturnType<typeof vi.fn>).mockImplementationOnce(() => navPromise);

    const backBtn = h.host.querySelector<HTMLButtonElement>('button[aria-label="뒤로"]')!;
    const forwardBtn = h.host.querySelector<HTMLButtonElement>('button[aria-label="앞으로"]')!;
    expect(backBtn.disabled).toBe(false);
    expect(h.host.querySelector('[data-fc-nav-progress="true"]')).toBeNull();

    // Two synchronous clicks in the same tick must only fire navigate once.
    act(() => {
      backBtn.click();
      backBtn.click();
    });
    expect(h.actions.navigate).toHaveBeenCalledTimes(1);
    expect(h.actions.navigate).toHaveBeenCalledWith({ surface: baseSnapshot.surface, url: "back" });
    expect(backBtn.disabled).toBe(true);
    expect(forwardBtn.disabled).toBe(true);
    expect(backBtn.dataset.navPending).toBe("true");
    const progress = h.host.querySelector<HTMLElement>('[data-fc-nav-progress="true"]');
    expect(progress).not.toBeNull();
    expect(progress?.dataset.fcNavPhase).toBe("pending");

    // Resolve IPC -> clears pending state and progress bar when tab.loading is false.
    await act(async () => {
      resolveNav();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(backBtn.disabled).toBe(false);
    expect(h.host.querySelector('[data-fc-nav-progress="true"]')).toBeNull();

    // Submitting a new URL while an earlier URL navigation is still in flight supersedes it and keeps the typed URL visible.
    let resolveSlowUrl!: () => void;
    let resolveNextUrl!: () => void;
    (h.actions.navigate as ReturnType<typeof vi.fn>)
      .mockImplementationOnce(() => new Promise<void>((resolve) => { resolveSlowUrl = resolve; }))
      .mockImplementationOnce(() => new Promise<void>((resolve) => { resolveNextUrl = resolve; }));

    const urlInput = h.host.querySelector<HTMLInputElement>(".fc-url-input")!;
    const urlForm = h.host.querySelector<HTMLFormElement>("form.fc-url")!;
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      urlInput.focus();
      valueSetter.call(urlInput, "http://127.0.0.1:19888/hang");
      urlInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      urlForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    act(() => {
      urlInput.focus();
      valueSetter.call(urlInput, "http://127.0.0.1:19888/tab2");
      urlInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      urlForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(h.actions.navigate).toHaveBeenLastCalledWith({ surface: baseSnapshot.surface, url: "http://127.0.0.1:19888/tab2" });
    expect(urlInput.value).toBe("http://127.0.0.1:19888/tab2");

    await act(async () => {
      resolveSlowUrl();
      await Promise.resolve();
    });
    // Stale first navigation completing must not clear the newer submitted URL.
    expect(urlInput.value).toBe("http://127.0.0.1:19888/tab2");

    await act(async () => {
      resolveNextUrl();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Feature 2: Unified mobile viewport chip shows 375×812 · 80%, 1:1 toggle, and responsive reset.
    const chip = h.host.querySelector<HTMLElement>('[data-fc-viewport-chip="true"]')!;
    expect(chip).not.toBeNull();
    expect(chip.querySelector('[data-fc-viewport-label="true"]')?.textContent).toBe("375×812 · 80%");

    const scaleToggle = chip.querySelector<HTMLButtonElement>('[data-fc-viewport-scale-toggle="true"]')!;
    expect(scaleToggle.textContent).toBe("1:1");
    expect(scaleToggle.getAttribute("aria-pressed")).toBe("false");
    act(() => {
      scaleToggle.click();
    });
    expect(h.calls.at(-1)).toEqual({
      key: "setViewport",
      args: { surface: baseSnapshot.surface, displayScale: "actual" },
    });

    // Switch snapshot to displayScale: "actual" -> chip shows 100%, vertical pan scrollbar renders and sends setViewportPan.
    const actualSnapshot: ChromeSnapshot = {
      ...baseSnapshot,
      chrome: {
        ...baseSnapshot.chrome!,
        viewport: { preset: "mobile", width: 375, height: 812, setBy: "user", displayScale: "actual" },
        tabs: baseSnapshot.chrome!.tabs.map((tab, idx) =>
          idx === 0
            ? { ...tab, viewport: { preset: "mobile", width: 375, height: 812, setBy: "user", displayScale: "actual" } }
            : tab,
        ),
      },
    };
    h.updateSnapshot(actualSnapshot);
    expect(chip.querySelector('[data-fc-viewport-label="true"]')?.textContent).toBe("375×812 · 100%");
    expect(scaleToggle.getAttribute("aria-pressed")).toBe("true");

    const vBar = h.host.querySelector<HTMLElement>('[data-fc-viewport-pan="y"]')!;
    expect(vBar).not.toBeNull();
    expect(vBar.getAttribute("role")).toBe("scrollbar");

    // Keyboard ArrowDown on scrollbar pans vertically and invokes setViewportPan.
    act(() => {
      vBar.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    expect(h.calls.some((c) => c.key === "setViewportPan")).toBe(true);
    const lastPan = h.calls.filter((c) => c.key === "setViewportPan").at(-1);
    expect(lastPan?.args).toMatchObject({ surface: baseSnapshot.surface, x: 0, y: 40 });

    // Responsive reset button restores responsive viewport.
    const resetBtn = chip.querySelector<HTMLButtonElement>('[data-fc-viewport-reset="true"]')!;
    act(() => {
      resetBtn.click();
    });
    expect(h.calls.at(-1)).toEqual({
      key: "setViewport",
      args: { surface: baseSnapshot.surface, preset: "responsive" },
    });

    // Vertical tab rail auto-scrolls `.fc-scroll` to reveal an active tab below the fold.
    h.updateSnapshot({
      ...baseSnapshot,
      orientation: "vertical",
      pinned: true,
    });
    const scrollEl = h.host.querySelector<HTMLElement>(".fc-scroll")!;
    const scrollBySpy = vi.fn();
    scrollEl.scrollBy = scrollBySpy;
    vi.spyOn(scrollEl, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 100,
      left: 0,
      top: 100,
      right: 220,
      bottom: 300,
      width: 220,
      height: 200,
      toJSON: () => ({}),
    });
    const tab2El = h.host.querySelector<HTMLElement>('.fc-tab[data-id="tab-2"]')!;
    vi.spyOn(tab2El, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 360,
      left: 0,
      top: 360,
      right: 220,
      bottom: 396,
      width: 220,
      height: 36,
      toJSON: () => ({}),
    });
    h.updateSnapshot({
      ...baseSnapshot,
      orientation: "vertical",
      pinned: true,
      chrome: { ...baseSnapshot.chrome!, activeTabId: "tab-2" },
    });
    expect(scrollBySpy).toHaveBeenCalledWith(expect.objectContaining({ top: 96 }));
  });

  it("shows an error toast when screenshot attachment fails without overwriting an existing state.notice", async () => {
    const initial = buildPreviewSnapshot({
      mode: "managed",
      layout: "vertical-collapsed",
      scenario: "active",
      surfaceMode: "window",
      lang: "ko",
      platform: "darwin",
      spaceId: "default",
      activeTabId: "tab-1",
    });
    const snapshot: ChromeSnapshot = { ...initial, captureAvailable: true, notice: null };
    const h = mountHarness(snapshot);
    (h.actions.deliverAttachment as ReturnType<typeof vi.fn>).mockResolvedValue({ delivered: false });

    act(() => {
      h.host.querySelector<HTMLButtonElement>(".fc-more-button")!.click();
    });
    const attachScreenshotBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (btn) => btn.textContent?.includes("스크린샷 첨부"),
    );
    expect(attachScreenshotBtn).toBeDefined();

    await act(async () => {
      attachScreenshotBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const toast = document.querySelector(".fc-toast.is-error");
    expect(toast).not.toBeNull();
    expect(toast?.textContent).toContain("첨부하지 못했어요");

    // When main already displays state.notice, screenshot failure must not overwrite it.
    h.updateSnapshot({ ...snapshot, notice: "캡처 실패 안내" });
    act(() => {
      h.host.querySelector<HTMLButtonElement>(".fc-more-button")!.click();
    });
    const attachScreenshotBtn2 = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (btn) => btn.textContent?.includes("스크린샷 첨부"),
    );
    await act(async () => {
      attachScreenshotBtn2!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(document.querySelector(".fc-toast.is-error")?.textContent).toBe("캡처 실패 안내");
  });
});
