// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { PRESENCE_TIMINGS } from "@fleet-console/protocol/foundation/presence/contract";
import type { ChromeBridgeClient, ChromeSnapshot } from "../../bridge/chrome.js";
import { createChromeTranslator } from "./messages.js";
import { buildPreviewSnapshot, PREVIEW_REMOTE_FRAME_JPEG } from "./preview/fixtures.js";
import {
  computeRemoteViewportRect,
  evaluateRemotePresenceCanShowAt,
  normalizeRemoteViewportPoint,
  type BrowserPresenceAnchorRegistration,
  type BrowserPresenceSurfaceLayer,
  type BrowserPresenceTargetHandle,
} from "./remote-presence.js";
import { RemoteFrameStage } from "./RemoteFrameStage.js";
import type { RemoteFramePacket, RemoteFrameSource } from "./types.js";

function createMockActions(): ChromeBridgeClient {
  return {
    sendRemoteInput: vi.fn(async () => undefined),
    setViewport: vi.fn(async () => undefined),
  } as unknown as ChromeBridgeClient;
}

interface MockPanelRecord {
  readonly surface: "browser";
  readonly target: string;
  readonly element: Element;
  readonly anchors: BrowserPresenceAnchorRegistration[];
  readonly offAnchor: ReturnType<typeof vi.fn>;
  readonly activate: ReturnType<typeof vi.fn>;
  readonly setMode: ReturnType<typeof vi.fn>;
  readonly dispose: ReturnType<typeof vi.fn>;
}

function createMockPresenceLayer(): {
  readonly layer: BrowserPresenceSurfaceLayer & { readonly dispose: ReturnType<typeof vi.fn> };
  readonly panels: MockPanelRecord[];
} {
  const panels: MockPanelRecord[] = [];
  const layerDispose = vi.fn();

  const layer: BrowserPresenceSurfaceLayer & { readonly dispose: ReturnType<typeof vi.fn> } = {
    dispose: layerDispose,
    registerTarget(input) {
      const anchors: BrowserPresenceAnchorRegistration[] = [];
      const offAnchor = vi.fn();
      const activate = vi.fn();
      const setMode = vi.fn();
      const dispose = vi.fn();
      const record: MockPanelRecord = {
        surface: input.surface,
        target: input.target,
        element: input.element,
        anchors,
        offAnchor,
        activate,
        setMode,
        dispose,
      };
      panels.push(record);
      const handle: BrowserPresenceTargetHandle = {
        registerAnchor(reg) {
          anchors.push(reg);
          return offAnchor;
        },
        activate,
        setMode,
        dispose,
      };
      return handle;
    },
  };

  return { layer, panels };
}

function makeRemoteSnapshot(overrides?: {
  readonly tabOverrides?: Partial<NonNullable<ChromeSnapshot["chrome"]>["tabs"][number]>;
  readonly viewOnlyOverrides?: Partial<NonNullable<ChromeSnapshot["viewOnly"]>>;
  readonly spaceOverrides?: Partial<NonNullable<ChromeSnapshot["chrome"]>["spaces"][number]>;
}): ChromeSnapshot {
  const base = buildPreviewSnapshot({
    mode: "remote-control",
    layout: "horizontal",
    scenario: "active",
    surfaceMode: "pane",
    lang: "en",
    platform: "darwin",
    spaceId: "default",
    activeTabId: "tab-1",
  });
  return {
    ...base,
    viewOnly: base.viewOnly ? { ...base.viewOnly, ...overrides?.viewOnlyOverrides } : null,
    chrome: base.chrome
      ? {
          ...base.chrome,
          tabs: base.chrome.tabs.map((tab) =>
            tab.id === "tab-1"
              ? {
                  ...tab,
                  pageEpoch: 3,
                  presenceMask: {
                    pageEpoch: 3,
                    state: "ready",
                    regions: [{ x: 0.2, y: 0.3, width: 0.2, height: 0.2 }],
                  },
                  ...overrides?.tabOverrides,
                }
              : tab,
          ),
          spaces: base.chrome.spaces.map((space) =>
            space.id === base.spaceId ? { ...space, ...overrides?.spaceOverrides } : space,
          ),
        }
      : null,
  };
}

describe("remote-presence geometry, fail-closed gating, and RemoteFrameStage lifecycle", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
    vi.useRealTimers();
  });

  it("blocks letterbox pixels and yields identical normalized (u, v) across windows with different aspect ratios", () => {
    const cssSize = { width: 400, height: 600 };

    // Wide window: 800x600 -> top-center drawn content is x=200..600, y=0..600 (left/right letterbox 0..200 and 600..800).
    const wideRect = computeRemoteViewportRect({ x: 0, y: 0, width: 800, height: 600 }, cssSize)!;
    expect(wideRect).toEqual({ x: 200, y: 0, width: 400, height: 600 });
    expect(normalizeRemoteViewportPoint(100, 300, wideRect)).toBeNull();
    expect(normalizeRemoteViewportPoint(700, 300, wideRect)).toBeNull();

    // Tall window: 200x500 -> top-center drawn content is x=0..200, y=0..300 (bottom letterbox 300..500).
    const tallRect = computeRemoteViewportRect({ x: 0, y: 0, width: 200, height: 500 }, cssSize)!;
    expect(tallRect).toEqual({ x: 0, y: 0, width: 200, height: 300 });
    expect(normalizeRemoteViewportPoint(100, 400, tallRect)).toBeNull();

    // Same page spot (25% across, 50% down): (300, 300) in wide window and (50, 150) in tall window.
    const widePoint = normalizeRemoteViewportPoint(300, 300, wideRect);
    const tallPoint = normalizeRemoteViewportPoint(50, 150, tallRect);
    expect(widePoint).toEqual({ u: 0.25, v: 0.5 });
    expect(tallPoint).toEqual({ u: 0.25, v: 0.5 });
  });

  it("fails closed when mask is unknown/blocked/stale, inside sensitive regions, loading, prompt/dialog/login-handoff active, or cssSize missing", () => {
    const snapshot = makeRemoteSnapshot();
    const activeTab = snapshot.chrome!.tabs.find((tab) => tab.id === "tab-1")!;
    const viewportRect = { x: 200, y: 0, width: 400, height: 600 };
    const baseInput = {
      connected: true,
      frameVisible: true,
      activeTabId: "tab-1",
      packetTabId: "tab-1",
      activeTab,
      viewOnly: snapshot.viewOnly,
      spaces: snapshot.chrome!.spaces,
      spaceId: snapshot.spaceId,
      cssSize: { width: 400, height: 600 },
      viewportRect,
      clientX: 240, // u = 0.1 (outside sensitive region x=0.2..0.4)
      clientY: 60,  // v = 0.1 (outside sensitive region y=0.3..0.5)
    };

    // Baseline safe point inside content rect
    expect(evaluateRemotePresenceCanShowAt(baseInput)).toBe(true);

    // Letterbox pixel outside content rect
    expect(evaluateRemotePresenceCanShowAt({ ...baseInput, clientX: 100, clientY: 60 })).toBe(false);

    // Sensitive region hit: u = 0.3 (clientX = 320), v = 0.4 (clientY = 240)
    expect(evaluateRemotePresenceCanShowAt({ ...baseInput, clientX: 320, clientY: 240 })).toBe(false);

    // Mask unknown / blocked / missing / stale pageEpoch
    expect(evaluateRemotePresenceCanShowAt({
      ...baseInput,
      activeTab: { ...activeTab, presenceMask: { pageEpoch: 3, state: "unknown", regions: [] } },
    })).toBe(false);
    expect(evaluateRemotePresenceCanShowAt({
      ...baseInput,
      activeTab: { ...activeTab, presenceMask: { pageEpoch: 3, state: "blocked", regions: [] } },
    })).toBe(false);
    expect(evaluateRemotePresenceCanShowAt({
      ...baseInput,
      activeTab: { ...activeTab, presenceMask: undefined },
    })).toBe(false);
    expect(evaluateRemotePresenceCanShowAt({
      ...baseInput,
      activeTab: { ...activeTab, presenceMask: { pageEpoch: 2, state: "ready", regions: [] } },
    })).toBe(false);

    // Tab loading / missing pageEpoch / unknown cssSize
    expect(evaluateRemotePresenceCanShowAt({ ...baseInput, activeTab: { ...activeTab, loading: true } })).toBe(false);
    expect(evaluateRemotePresenceCanShowAt({ ...baseInput, activeTab: { ...activeTab, pageEpoch: undefined } })).toBe(false);
    expect(evaluateRemotePresenceCanShowAt({ ...baseInput, cssSize: null })).toBe(false);

    // Dialog / remote prompts / login handoff
    expect(evaluateRemotePresenceCanShowAt({
      ...baseInput,
      activeTab: { ...activeTab, dialog: { id: "d1", type: "alert", message: "hi" } },
    })).toBe(false);
    expect(evaluateRemotePresenceCanShowAt({
      ...baseInput,
      viewOnly: {
        ...snapshot.viewOnly!,
        passwordPrompt: { kind: "save-prompt", id: "p1", tabId: "tab-1", origin: "https://a.test", username: "u", mode: "save" },
      },
    })).toBe(false);
    expect(evaluateRemotePresenceCanShowAt({
      ...baseInput,
      viewOnly: {
        ...snapshot.viewOnly!,
        selectPopup: { id: "s1", tabId: "tab-1", rect: { x: 0, y: 0, width: 10, height: 10 }, multiple: false, options: [] },
      },
    })).toBe(false);
    expect(evaluateRemotePresenceCanShowAt({
      ...baseInput,
      viewOnly: { ...snapshot.viewOnly!, fileChooser: { id: "f1", tabId: "tab-1", multiple: false } },
    })).toBe(false);
    expect(evaluateRemotePresenceCanShowAt({
      ...baseInput,
      viewOnly: {
        ...snapshot.viewOnly!,
        permissionPrompts: [{ id: "perm-1", tabId: "tab-1", origin: "https://a.test", permission: "notifications" }],
      },
    })).toBe(false);
    expect(evaluateRemotePresenceCanShowAt({
      ...baseInput,
      spaces: snapshot.chrome!.spaces.map((space) => ({
        ...space,
        attention: { reason: "Please sign in", kind: "login" as const },
      })),
    })).toBe(false);
  });

  it("never activates on mount, frame updates, wheel, pointermove, or focus; activates editing on key/IME input and cleans up without disposing layer", () => {
    vi.useFakeTimers();
    const host = document.createElement("div");
    document.body.append(host);
    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
    });

    let currentFrame: RemoteFramePacket | null = {
      tabId: "tab-1",
      src: PREVIEW_REMOTE_FRAME_JPEG,
      meta: { cssWidth: 400, cssHeight: 600 },
    };
    const listeners = new Set<(next: RemoteFramePacket | null) => void>();
    const remoteFrames: RemoteFrameSource = {
      getCurrent: () => currentFrame,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const { layer, panels } = createMockPresenceLayer();
    const actions = createMockActions();
    const t = createChromeTranslator("en");
    const snapshot = makeRemoteSnapshot();

    act(() => {
      root.render(
        <RemoteFrameStage
          state={snapshot}
          t={t}
          actions={actions}
          remoteFrames={remoteFrames}
          presenceLayer={layer}
        />,
      );
    });

    expect(panels).toHaveLength(1);
    const panel = panels[0]!;
    expect(panel.surface).toBe("browser");
    expect(panel.target).toBe("tab:tab-1:3");
    expect(panel.anchors).toHaveLength(1);
    expect(panel.anchors[0]!.anchor).toBe("viewport");
    expect(panel.activate).not.toHaveBeenCalled();
    expect(panel.setMode).not.toHaveBeenCalled();

    const stage = host.querySelector<HTMLElement>(".fc-remote-stage")!;
    const img = host.querySelector<HTMLImageElement>("img.fc-frame")!;
    const ime = host.querySelector<HTMLTextAreaElement>("textarea.fc-remote-ime")!;
    vi.spyOn(img, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 800,
      height: 600,
      right: 800,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Verify registered canShowAt respects letterbox and sensitive regions live
    const canShowAt = panel.anchors[0]!.canShowAt!;
    expect(canShowAt(100, 100, panel.anchors[0]!.element)).toBe(false); // letterbox
    expect(canShowAt(320, 240, panel.anchors[0]!.element)).toBe(false); // sensitive region
    expect(canShowAt(240, 60, panel.anchors[0]!.element)).toBe(true);   // safe content point

    // Background frame updates, wheel, pointermove/mousemove, and focus must NOT activate
    act(() => {
      currentFrame = { tabId: "tab-1", src: PREVIEW_REMOTE_FRAME_JPEG, meta: { cssWidth: 400, cssHeight: 600 } };
      for (const listener of listeners) listener(currentFrame);
      img.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 120, clientX: 300, clientY: 300 }));
      img.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 300, clientY: 300 }));
      ime.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });
    expect(panel.activate).not.toHaveBeenCalled();
    expect(panel.setMode).not.toHaveBeenCalled();

    // Real key input activates "editing" and idle timeout returns to "viewing"
    act(() => {
      stage.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "a", code: "KeyA", keyCode: 65 }));
    });
    expect(panel.activate).toHaveBeenCalledWith("editing");

    act(() => {
      vi.advanceTimersByTime(PRESENCE_TIMINGS.editingIdleResetMs);
    });
    expect(panel.setMode).toHaveBeenCalledWith("viewing");

    // Epoch change disposes previous target/anchor only and never disposes the shared layer
    const nextEpochSnapshot = makeRemoteSnapshot({
      tabOverrides: {
        pageEpoch: 4,
        presenceMask: { pageEpoch: 4, state: "ready", regions: [] },
      },
    });
    act(() => {
      root.render(
        <RemoteFrameStage
          state={nextEpochSnapshot}
          t={t}
          actions={actions}
          remoteFrames={remoteFrames}
          presenceLayer={layer}
        />,
      );
    });

    expect(panel.offAnchor).toHaveBeenCalledTimes(1);
    expect(panel.dispose).toHaveBeenCalledTimes(1);
    expect(layer.dispose).not.toHaveBeenCalled();
    expect(panels).toHaveLength(2);
    expect(panels[1]!.target).toBe("tab:tab-1:4");
    expect(panels[1]!.activate).not.toHaveBeenCalled();

    // Unmount disposes the second panel only, never the shared layer
    act(() => {
      root.unmount();
    });
    expect(panels[1]!.offAnchor).toHaveBeenCalledTimes(1);
    expect(panels[1]!.dispose).toHaveBeenCalledTimes(1);
    expect(layer.dispose).not.toHaveBeenCalled();
  });
});
