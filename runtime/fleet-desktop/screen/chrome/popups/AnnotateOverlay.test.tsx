// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createFakeScreenSlots } from "@fleet-console/screen/testing";
import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { ChromeBridgeClient, ChromeSnapshot } from "../../../bridge/chrome.js";
import { BrowserChrome } from "../BrowserChrome.js";
import { createChromeTranslator } from "../messages.js";
import { buildPreviewSnapshot, type PreviewOptions } from "../preview/fixtures.js";
import { AnnotateOverlay, formatRgbHex } from "./AnnotateOverlay.js";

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

function createMockActions(deliverResult: { readonly delivered: boolean } = { delivered: true }) {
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
    captureScreenshot: vi.fn(async () => ({
      data: "iVBORw0KGgo=",
      mime: "image/png" as const,
      width: 500,
      height: 400,
    })),
    annotateInspect: vi.fn(async () => ({
      tag: "button",
      id: "submit-cta",
      classes: ["btn-primary"],
      box: { x: 100, y: 150, width: 120, height: 36 },
      component: "SubmitButton",
      styles: { color: "rgb(47, 111, 221)", "font-size": "14px", "font-family": '"Manrope", sans-serif' },
    })),
    deliverAttachment: vi.fn(async () => deliverResult),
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

describe("Chrome AnnotateOverlay and detached window parity", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
    document.documentElement.removeAttribute("data-modal-open");
    document.body.innerHTML = "";
  });

  it("supports zoom-adjusted element inspect, numbered comment pins, undo/clear, and keeps marks open when delivered is false", async () => {
    const host = document.createElement("div");
    const popupRoot = document.createElement("div");
    document.body.append(host, popupRoot);

    const fake = createFakeScreenSlots({ popupRoot });
    let deliverOk = false;
    const actions = createMockActions();
    (actions.deliverAttachment as ReturnType<typeof vi.fn>).mockImplementation(async () => ({ delivered: deliverOk }));
    const onClose = vi.fn();
    const onDelivered = vi.fn();
    const onDeliverFailed = vi.fn();
    const composePng = vi.fn(async () => "QUFBQUFB");

    const snapshot: ChromeSnapshot = { ...makeSnapshot(), zoom: 1.25 };
    const t = createChromeTranslator("en");
    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
      popupRoot.remove();
    });

    act(() => {
      root.render(
        <PopupLayerProvider slot={fake.slots.popups} screenRoot={host}>
          <AnnotateOverlay
            state={snapshot}
            t={t}
            actions={actions}
            pageRect={{ x: 54, y: 52, width: 500, height: 400 }}
            composePng={composePng}
            onClose={onClose}
            onDelivered={onDelivered}
            onDeliverFailed={onDeliverFailed}
          />
        </PopupLayerProvider>,
      );
    });

    expect(fake.popups.getHoldCount()).toBe(1);
    expect(document.documentElement.hasAttribute("data-modal-open")).toBe(true);
    expect(formatRgbHex("rgb(47, 111, 221)")).toBe("#2F6FDD");

    // Mock stage rect so pointer coordinates transform cleanly with zoom = 1.25.
    const stage = popupRoot.querySelector<HTMLDivElement>(".fc-annotate-stage")!;
    stage.getBoundingClientRect = () =>
      ({ left: 54, top: 52, width: 500, height: 400, right: 554, bottom: 452, x: 54, y: 52, toJSON: () => ({}) }) as DOMRect;
    const canvas = popupRoot.querySelector<HTMLCanvasElement>(".fc-sketch")!;

    // Click in comment mode -> triggers annotateInspect at (80*1.25=100, 120*1.25=150) and opens comment popover.
    await act(async () => {
      canvas.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: 134, clientY: 172 }),
      );
      await Promise.resolve();
    });

    expect(actions.annotateInspect).toHaveBeenCalledWith({
      surface: snapshot.surface,
      x: 100,
      y: 150,
    });
    expect(popupRoot.querySelector(".fc-hovercard-name")?.textContent).toBe("button#submit-cta");
    expect(popupRoot.querySelector(".fc-hovercard")?.textContent).toContain("SubmitButton");
    expect(popupRoot.querySelector(".fc-hovercard")?.textContent).toContain("#2F6FDD");

    // Enter comment text and confirm pin.
    const commentInput = popupRoot.querySelector<HTMLInputElement>(".fc-comment-input")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(commentInput, "Align padding");
      commentInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      popupRoot.querySelector<HTMLButtonElement>(".fc-comment-ok")!.click();
    });

    expect(popupRoot.querySelectorAll(".fc-pinwrap")).toHaveLength(1);
    expect(popupRoot.querySelector(".fc-pin-label")?.textContent).toBe("Align padding");

    // Attach when delivered: false -> must NOT close or lose marks!
    const attachBtn = popupRoot.querySelector<HTMLButtonElement>(".fc-sketchbar .fc-button.is-primary")!;
    expect(attachBtn.disabled).toBe(false);
    expect(attachBtn.textContent).toBe("Attach 1 annotations");

    await act(async () => {
      attachBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(actions.captureScreenshot).toHaveBeenCalledTimes(1);
    expect(composePng).toHaveBeenCalledTimes(1);
    expect(actions.deliverAttachment).toHaveBeenCalledWith({
      surface: snapshot.surface,
      kind: "annotation",
      pngBase64: "QUFBQUFB",
    });
    expect(onDeliverFailed).toHaveBeenCalledTimes(1);
    expect(onDelivered).not.toHaveBeenCalled();
    expect(popupRoot.querySelectorAll(".fc-pinwrap")).toHaveLength(1);

    // Retry when delivered: true -> calls onDelivered.
    deliverOk = true;
    await act(async () => {
      attachBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it("renders detached window chrome with leading/trailing cutouts and full popup parity", () => {
    const host = document.createElement("div");
    const popupRoot = document.createElement("div");
    document.body.append(host, popupRoot);

    const fake = createFakeScreenSlots({ popupRoot });
    const actions = createMockActions();
    const detached = makeSnapshot({ surfaceMode: "window", platform: "darwin", layout: "vertical-collapsed" });

    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
      popupRoot.remove();
    });

    act(() => {
      root.render(
        <BrowserChrome
          state={detached}
          actions={actions}
          popups={fake.slots.popups}
          onPageAreaElement={() => undefined}
        />,
      );
    });

    expect(host.querySelector(".fc-chrome")?.getAttribute("data-mode")).toBe("window");
    const pads = host.querySelectorAll<HTMLElement>(".fc-strip > .fc-pad");
    expect(pads[0]?.style.width).toBe("76px");
    // Detached managed window hides close-view button (native window close handles it) and shows reattach glyph.
    expect(host.querySelector(".fc-close-view")).toBeNull();
    expect(host.querySelector(".fc-detach")?.textContent).toBe("↙");

    // MoreMenu still mounts onto PopupLayerSlot in detached window mode.
    act(() => host.querySelector<HTMLButtonElement>(".fc-more-button")!.click());
    expect(fake.popups.getHoldCount()).toBe(1);
    expect(popupRoot.querySelector('[role="menu"]')).not.toBeNull();
  });
});
