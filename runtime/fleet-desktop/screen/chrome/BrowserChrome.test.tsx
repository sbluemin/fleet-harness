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
    document.body.append(host);
    let snapshot = initial;
    let frame = initialFrame;
    const listeners = new Set<() => void>();
    const frameListeners = new Set<(next: RemoteFramePacket | null) => void>();
    const pageAreas: Array<HTMLElement | null> = [];
    const popovers: Array<ChromePopoverRequest | null> = [];
    const { actions, calls } = createMockActions();

    let handle!: ReturnType<typeof mountBrowserChrome>;
    act(() => {
      handle = mountBrowserChrome(host, {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        actions,
        popups: null,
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

  it("locks address bar and agent tab close while an agent is in control", () => {
    const locked = buildPreviewSnapshot({
      mode: "managed",
      layout: "vertical-pinned",
      scenario: "agent-locked",
      surfaceMode: "pane",
      lang: "en",
      platform: "darwin",
      spaceId: "default",
      activeTabId: "tab-1",
    });
    const h = mountHarness(locked);

    const input = h.host.querySelector<HTMLInputElement>(".fc-url-input")!;
    expect(input.disabled).toBe(true);
    expect(h.host.querySelector<HTMLButtonElement>(".fc-row.fc-new")!.disabled).toBe(true);
    expect(h.host.querySelector<HTMLButtonElement>(".fc-tab[data-id='tab-1'] .fc-tab-close")!.disabled).toBe(true);

    act(() => {
      h.host.querySelector<HTMLFormElement>("form.fc-url")!.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(h.calls.some((call) => call.key === "navigate")).toBe(false);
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
});
