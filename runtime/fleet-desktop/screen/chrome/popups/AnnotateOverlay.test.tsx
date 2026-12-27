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
import { AnnotateOverlay, drawAnnotatePins, formatRgbHex } from "./AnnotateOverlay.js";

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

// jsdom does not decode the screenshot in the popup.
async function loadCapture(popupRoot: HTMLElement): Promise<void> {
  await act(async () => { await Promise.resolve(); });
  act(() => { popupRoot.querySelector(".fc-annotate-stage img")!.dispatchEvent(new Event("load")); });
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

    await loadCapture(popupRoot);
    expect(actions.captureScreenshot).toHaveBeenCalledTimes(1);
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
    expect(actions.captureScreenshot).toHaveBeenCalledTimes(1);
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

  it("aligns stage, inspect, highlight, and composed marks to emulated mobile frame and keeps the original shot on responsive", async () => {
    const host = document.createElement("div");
    const popupRoot = document.createElement("div");
    document.body.append(host, popupRoot);

    const fake = createFakeScreenSlots({ popupRoot });
    const actions = createMockActions();
    (actions.captureScreenshot as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: "iVBORw0KGgo=",
      mime: "image/png" as const,
      width: 375,
      height: 812,
    });
    (actions.annotateInspect as ReturnType<typeof vi.fn>).mockResolvedValue({
      tag: "a",
      id: "learn-more",
      classes: [],
      box: { x: 40, y: 210, width: 90, height: 22 },
      component: null,
      styles: { color: "rgb(47, 111, 221)", "font-size": "14px", "font-family": "sans-serif" },
    });
    const composePng = vi.fn(async () => "QUFBQUFB");
    const t = createChromeTranslator("en");
    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
      popupRoot.remove();
    });

    const base = makeSnapshot();
    const mobileViewport = { preset: "mobile" as const, width: 375, height: 812, setBy: "user" as const };
    const mobileSnapshot: ChromeSnapshot = {
      ...base,
      zoom: 1,
      chrome: base.chrome
        ? {
            ...base.chrome,
            viewport: mobileViewport,
            tabs: base.chrome.tabs.map((tab) =>
              tab.id === base.chrome?.activeTabId ? { ...tab, viewport: mobileViewport } : tab,
            ),
          }
        : null,
    };

    const pageRect = { x: 54, y: 52, width: 895, height: 1206 };
    act(() => {
      root.render(
        <PopupLayerProvider slot={fake.slots.popups} screenRoot={host}>
          <AnnotateOverlay
            state={mobileSnapshot}
            t={t}
            actions={actions}
            pageRect={pageRect}
            composePng={composePng}
            onClose={() => undefined}
            onDelivered={() => undefined}
            onDeliverFailed={() => undefined}
          />
        </PopupLayerProvider>,
      );
    });

    await loadCapture(popupRoot);
    // Centered 375x812 frame inside 895x1206 pageRect: offset (+260, +197).
    const stage = popupRoot.querySelector<HTMLDivElement>(".fc-annotate-stage")!;
    expect(stage.style.left).toBe("260px");
    expect(stage.style.top).toBe("197px");
    expect(stage.style.width).toBe("375px");
    expect(stage.style.height).toBe("812px");

    const stageLeft = pageRect.x + 260;
    const stageTop = pageRect.y + 197;
    stage.getBoundingClientRect = () =>
      ({
        left: stageLeft,
        top: stageTop,
        width: 375,
        height: 812,
        right: stageLeft + 375,
        bottom: stageTop + 812,
        x: stageLeft,
        y: stageTop,
        toJSON: () => ({}),
      }) as DOMRect;

    const overlay = popupRoot.querySelector<HTMLDivElement>(".fc-annotate")!;
    const canvas = popupRoot.querySelector<HTMLCanvasElement>(".fc-sketch")!;

    // Clicking empty letterbox outside the emulated stage must not trigger inspect.
    await act(async () => {
      overlay.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: pageRect.x + 40, clientY: pageRect.y + 40 }),
      );
      await Promise.resolve();
    });
    expect(actions.annotateInspect).not.toHaveBeenCalled();

    // Clicking Learn more at page CSS (85, 221) inside the offset stage sends (85, 221) to annotateInspect.
    await act(async () => {
      canvas.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: stageLeft + 85, clientY: stageTop + 221 }),
      );
      await Promise.resolve();
    });
    expect(actions.annotateInspect).toHaveBeenCalledWith({
      surface: mobileSnapshot.surface,
      x: 85,
      y: 221,
    });

    const highlight = popupRoot.querySelector<HTMLDivElement>(".fc-highlight")!;
    expect(highlight.style.left).toBe("40px");
    expect(highlight.style.top).toBe("210px");
    expect(highlight.style.width).toBe("90px");
    expect(highlight.style.height).toBe("22px");

    // Confirm comment pin and verify composed marks use page CSS coordinates (85, 221).
    const commentInput = popupRoot.querySelector<HTMLInputElement>(".fc-comment-input")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(commentInput, "Link target");
      commentInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      popupRoot.querySelector<HTMLButtonElement>(".fc-comment-ok")!.click();
    });

    await act(async () => {
      popupRoot.querySelector<HTMLButtonElement>(".fc-sketchbar .fc-button.is-primary")!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(composePng).toHaveBeenCalledWith(
      expect.objectContaining({ width: 375, height: 812 }),
      [{ kind: "pin", pin: { x: 85, y: 221, text: "Link target" } }],
      expect.any(String),
    );

    // Fit-scaled narrow pane (300x500) with zoom = 1.25: targetW=300, targetH=649.6, scale=500/649.6, stageScale=scale/1.25.
    const narrowRect = { x: 54, y: 52, width: 300, height: 500 };
    const zoomedMobile: ChromeSnapshot = { ...mobileSnapshot, zoom: 1.25 };
    act(() => {
      root.render(
        <PopupLayerProvider slot={fake.slots.popups} screenRoot={host}>
          <AnnotateOverlay
            state={zoomedMobile}
            t={t}
            actions={actions}
            pageRect={narrowRect}
            composePng={composePng}
            onClose={() => undefined}
            onDelivered={() => undefined}
            onDeliverFailed={() => undefined}
          />
        </PopupLayerProvider>,
      );
    });

    const expectedScale = 500 / (812 / 1.25);
    const expectedWidth = Math.round((375 / 1.25) * expectedScale);
    const expectedOffsetX = Math.floor((300 - expectedWidth) / 2);
    expect(stage.style.left).toBe(`${expectedOffsetX}px`);
    expect(stage.style.top).toBe("0px");
    expect(stage.style.width).toBe(`${expectedWidth}px`);
    expect(stage.style.height).toBe("500px");

    const narrowStageLeft = narrowRect.x + expectedOffsetX;
    const narrowStageTop = narrowRect.y;
    stage.getBoundingClientRect = () =>
      ({
        left: narrowStageLeft,
        top: narrowStageTop,
        width: expectedWidth,
        height: 500,
        right: narrowStageLeft + expectedWidth,
        bottom: narrowStageTop + 500,
        x: narrowStageLeft,
        y: narrowStageTop,
        toJSON: () => ({}),
      }) as DOMRect;

    const stageScale = expectedScale / 1.25;
    (actions.annotateInspect as ReturnType<typeof vi.fn>).mockClear();
    await act(async () => {
      canvas.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          clientX: narrowStageLeft + 100 * stageScale,
          clientY: narrowStageTop + 200 * stageScale,
        }),
      );
      await Promise.resolve();
    });
    const call = (actions.annotateInspect as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as { x: number; y: number };
    expect(call.x).toBeCloseTo(100, 1);
    expect(call.y).toBeCloseTo(200, 1);

    // Dismiss the draft pin opened by the narrow-pane click before clicking in 1:1 mode.
    act(() => {
      popupRoot.querySelector<HTMLInputElement>(".fc-comment-input")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });

    // 1:1 ("actual") display scale with viewportPan in narrow pane (300x500, zoom = 1):
    // pan = { x: 40, y: 100 } shifts visible frame; click at stage (60, 150) maps to page (100, 250).
    const actualViewport = { ...mobileViewport, displayScale: "actual" as const };
    const actualMobile: ChromeSnapshot = {
      ...base,
      zoom: 1,
      chrome: base.chrome
        ? {
            ...base.chrome,
            viewport: actualViewport,
            tabs: base.chrome.tabs.map((tab) =>
              tab.id === base.chrome?.activeTabId ? { ...tab, viewport: actualViewport } : tab,
            ),
          }
        : null,
    };
    (actions.annotateInspect as ReturnType<typeof vi.fn>).mockResolvedValue({
      tag: "a",
      id: "scrolled-link",
      classes: [],
      box: { x: 80, y: 240, width: 100, height: 24 },
      component: null,
      styles: { color: "rgb(47, 111, 221)", "font-size": "14px", "font-family": "sans-serif" },
    });
    act(() => {
      root.render(
        <PopupLayerProvider slot={fake.slots.popups} screenRoot={host}>
          <AnnotateOverlay
            state={actualMobile}
            t={t}
            actions={actions}
            pageRect={narrowRect}
            viewportPan={{ x: 40, y: 100 }}
            composePng={composePng}
            onClose={() => undefined}
            onDelivered={() => undefined}
            onDeliverFailed={() => undefined}
          />
        </PopupLayerProvider>,
      );
    });
    expect(stage.style.left).toBe("0px");
    expect(stage.style.top).toBe("0px");
    expect(stage.style.width).toBe("300px");
    expect(stage.style.height).toBe("500px");

    stage.getBoundingClientRect = () =>
      ({
        left: narrowRect.x,
        top: narrowRect.y,
        width: 300,
        height: 500,
        right: narrowRect.x + 300,
        bottom: narrowRect.y + 500,
        x: narrowRect.x,
        y: narrowRect.y,
        toJSON: () => ({}),
      }) as DOMRect;

    // The earlier pin at page (85, 221) is still inside the panned window at stage (45, 121).
    const pannedPin = popupRoot.querySelector<HTMLSpanElement>(".fc-pinwrap")!;
    expect(pannedPin.style.left).toBe("45px");
    expect(pannedPin.style.top).toBe("121px");

    (actions.annotateInspect as ReturnType<typeof vi.fn>).mockClear();
    await act(async () => {
      canvas.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          clientX: narrowRect.x + 60,
          clientY: narrowRect.y + 150,
        }),
      );
      await Promise.resolve();
    });
    expect(actions.annotateInspect).toHaveBeenCalledWith({
      surface: actualMobile.surface,
      x: 100,
      y: 250,
    });
    const pannedHighlight = popupRoot.querySelector<HTMLDivElement>(".fc-highlight")!;
    expect(pannedHighlight.style.left).toBe("40px");
    expect(pannedHighlight.style.top).toBe("140px");

    // Changing the live page to responsive must not stretch the captured mobile page.
    const responsiveSnapshot: ChromeSnapshot = {
      ...base,
      zoom: 1,
      chrome: base.chrome
        ? {
            ...base.chrome,
            viewport: { preset: "responsive", width: 895, height: 1206, setBy: "user" },
            tabs: base.chrome.tabs.map((tab) =>
              tab.id === base.chrome?.activeTabId
                ? { ...tab, viewport: { preset: "responsive", width: 895, height: 1206, setBy: "user" } }
                : tab,
            ),
          }
        : null,
    };
    act(() => {
      root.render(
        <PopupLayerProvider slot={fake.slots.popups} screenRoot={host}>
          <AnnotateOverlay
            state={responsiveSnapshot}
            t={t}
            actions={actions}
            pageRect={pageRect}
            composePng={composePng}
            onClose={() => undefined}
            onDelivered={() => undefined}
            onDeliverFailed={() => undefined}
          />
        </PopupLayerProvider>,
      );
    });
    expect(stage.style.left).toBe("260px");
    expect(stage.style.top).toBe("197px");
    expect(stage.style.width).toBe("375px");
    expect(stage.style.height).toBe("812px");
    expect(actions.captureScreenshot).toHaveBeenCalledTimes(1);
  });

  it("numbers pins starting from 1 regardless of preceding strokes and wraps long CJK text within canvas bounds", async () => {
    const host = document.createElement("div");
    const popupRoot = document.createElement("div");
    document.body.append(host, popupRoot);

    const fake = createFakeScreenSlots({ popupRoot });
    const actions = createMockActions();
    const snapshot = makeSnapshot();
    const t = createChromeTranslator("ko");
    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
      popupRoot.remove();
    });

    const initialMarks = [
      { kind: "stroke" as const, stroke: { tool: "pen" as const, color: "#d94343", points: [{ x: 10, y: 10 }, { x: 30, y: 30 }] } },
      { kind: "stroke" as const, stroke: { tool: "arrow" as const, color: "#d94343", a: { x: 20, y: 20 }, b: { x: 60, y: 60 } } },
      { kind: "pin" as const, pin: { x: 100, y: 120, text: "첫 번째 핀" } },
    ];

    act(() => {
      root.render(
        <PopupLayerProvider slot={fake.slots.popups} screenRoot={host}>
          <AnnotateOverlay
            state={snapshot}
            t={t}
            actions={actions}
            pageRect={{ x: 0, y: 0, width: 500, height: 400 }}
            initialMarks={initialMarks}
            onClose={() => undefined}
            onDelivered={() => undefined}
            onDeliverFailed={() => undefined}
          />
        </PopupLayerProvider>,
      );
    });

    await loadCapture(popupRoot);
    // Existing pin after 2 strokes must be numbered 1, not 3.
    const pinBtn = popupRoot.querySelector<HTMLButtonElement>(".fc-pins .fc-pin")!;
    expect(pinBtn.textContent).toBe("1");
    expect(pinBtn.getAttribute("aria-label")).toBe("주석 1 제거");

    // Clicking canvas for a new draft pin must show anchor number 2, not 4.
    const stage = popupRoot.querySelector<HTMLDivElement>(".fc-annotate-stage")!;
    stage.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 500, height: 400, right: 500, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    const canvas = popupRoot.querySelector<HTMLCanvasElement>(".fc-sketch")!;
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
      await Promise.resolve();
    });
    expect(popupRoot.querySelector(".fc-pin.is-anchor")?.textContent).toBe("2");

    // drawAnnotatePins wraps long space-less Korean text across multiple lines and clamps inside canvas bounds.
    const fillTextCalls: Array<{ text: string; x: number; y: number }> = [];
    const roundRectCalls: Array<{ x: number; y: number; w: number; h: number }> = [];
    const fakeCtx = {
      canvas: { width: 500, height: 400 },
      font: "",
      textBaseline: "middle",
      textAlign: "left",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      measureText: (txt: string) => ({ width: Array.from(txt).length * 10 }),
      beginPath: vi.fn(),
      roundRect: vi.fn((x: number, y: number, w: number, h: number) => {
        roundRectCalls.push({ x, y, w, h });
      }),
      rect: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      clip: vi.fn(),
      fillText: vi.fn((text: string, x: number, y: number) => {
        fillTextCalls.push({ text, x, y });
      }),
    } as unknown as CanvasRenderingContext2D;

    const longKorean = "한글주석긴텍스트잘림검증문장입니다일이삼사오육칠팔구십가나다라마바사아자차카타파하열글자더추가하여길게작성한주석핀입니다";
    drawAnnotatePins(fakeCtx, [{ x: 480, y: 390, text: longKorean }], 1, "#2f6fdd");

    const badgeCall = fillTextCalls.at(-1)!;
    expect(badgeCall.text).toBe("1");
    const wrappedLines = fillTextCalls.slice(0, -1).map((c) => c.text);
    expect(wrappedLines.length).toBeGreaterThan(1);
    expect(wrappedLines.join("")).toBe(longKorean);

    const bubble = roundRectCalls[0]!;
    expect(bubble.h).toBeGreaterThan(22);
    expect(bubble.x).toBeGreaterThanOrEqual(0);
    expect(bubble.x + bubble.w).toBeLessThanOrEqual(500);
    expect(bubble.y).toBeGreaterThanOrEqual(0);
    expect(bubble.y + bubble.h).toBeLessThanOrEqual(400);
  });

  it("pauses and restores per-tab annotation drafts on tab switch, closes silently when empty, and blocks mismatched-tab attach", async () => {
    const host = document.createElement("div");
    const popupRoot = document.createElement("div");
    document.body.append(host, popupRoot);

    const fake = createFakeScreenSlots({ popupRoot });
    const actions = createMockActions();
    const tab1Snap = makeSnapshot({ lang: "ko", activeTabId: "tab-1" });
    const tab2Snap = makeSnapshot({ lang: "ko", activeTabId: "tab-2" });

    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
      popupRoot.remove();
    });

    const renderSnap = (snap: ChromeSnapshot) => {
      act(() => {
        root.render(
          <BrowserChrome
            state={snap}
            actions={actions}
            popups={fake.slots.popups}
            onPageAreaElement={() => undefined}
          />,
        );
      });
    };

    const openAnnotateFromMenu = () => {
      act(() => host.querySelector<HTMLButtonElement>(".fc-more-button")!.click());
      const annotateBtn = Array.from(popupRoot.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
        (btn) => btn.textContent?.includes("주석"),
      );
      expect(annotateBtn).toBeDefined();
      act(() => annotateBtn!.click());
    };

    renderSnap(tab1Snap);

    // 1. Empty annotate overlay closes silently on tab switch without a toast.
    openAnnotateFromMenu();
    expect(popupRoot.querySelector(".fc-annotate")).not.toBeNull();
    renderSnap(tab2Snap);
    expect(popupRoot.querySelector(".fc-annotate")).toBeNull();
    expect(popupRoot.querySelector(".fc-toast")).toBeNull();

    // 2. Annotate with a pin on tab-1 pauses on tab switch, shows toast, and restores when reopened on tab-1.
    renderSnap(tab1Snap);
    openAnnotateFromMenu();
    await loadCapture(popupRoot);
    const stage = popupRoot.querySelector<HTMLDivElement>(".fc-annotate-stage")!;
    stage.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 500, height: 400, right: 500, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    const canvas = popupRoot.querySelector<HTMLCanvasElement>(".fc-sketch")!;
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: 120, clientY: 140 }));
      await Promise.resolve();
    });
    const commentInput = popupRoot.querySelector<HTMLInputElement>(".fc-comment-input")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(commentInput, "탭1 주석");
      commentInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => popupRoot.querySelector<HTMLButtonElement>(".fc-comment-ok")!.click());
    expect(popupRoot.querySelectorAll(".fc-pinwrap")).toHaveLength(1);

    // A second, unconfirmed instruction must survive an attempt to attach and a tab switch.
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 170, clientY: 240 }));
    });
    const draft = popupRoot.querySelector<HTMLInputElement>(".fc-comment-input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(draft, "두 번째");
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => popupRoot.querySelector<HTMLButtonElement>(".fc-sketchbar .fc-button.is-primary")!.click());
    expect(actions.deliverAttachment).not.toHaveBeenCalled();
    expect(popupRoot.querySelector('[role="alert"]')).not.toBeNull();
    expect(draft.value).toBe("두 번째");
    vi.mocked(actions.captureScreenshot).mockClear();

    // Switch to tab-2 -> closes overlay and shows pause toast.
    renderSnap(tab2Snap);
    expect(popupRoot.querySelector(".fc-annotate")).toBeNull();
    expect(popupRoot.querySelector(".fc-toast")?.textContent).toContain("원래 탭에서 주석을 다시 열면");

    // Return to tab-1 and reopen Annotate -> restores saved pin.
    renderSnap(tab1Snap);
    openAnnotateFromMenu();
    expect(popupRoot.querySelectorAll(".fc-pinwrap")).toHaveLength(1);
    expect(popupRoot.querySelector(".fc-pin-label")?.textContent).toBe("탭1 주석");

    await loadCapture(popupRoot);
    expect(actions.captureScreenshot).not.toHaveBeenCalled();
    expect(popupRoot.querySelector<HTMLInputElement>(".fc-comment-input")?.value).toBe("두 번째");
    act(() => popupRoot.querySelector<HTMLButtonElement>(".fc-comment-ok")!.click());
    act(() => popupRoot.querySelector<HTMLButtonElement>(".fc-pin")!.click());
    expect(popupRoot.querySelector(".fc-pin-label")?.textContent).toBe("두 번째");
    act(() => popupRoot.querySelector<HTMLButtonElement>('.fc-sketchbar button[aria-label="실행 취소"]')!.click());
    expect(Array.from(popupRoot.querySelectorAll(".fc-pin-label"), (el) => el.textContent)).toEqual(["탭1 주석", "두 번째"]);

    // Explicit close clears the draft so reopening starts empty.
    act(() => popupRoot.querySelector<HTMLButtonElement>('.fc-sketchbar button[aria-label="닫기"]')!.click());
    expect(popupRoot.querySelector(".fc-annotate")).toBeNull();
    openAnnotateFromMenu();
    expect(popupRoot.querySelectorAll(".fc-pinwrap")).toHaveLength(0);

    // 3. Standalone AnnotateOverlay blocks handleAttach when activeTabId differs from originTabId.
    const onTabMismatch = vi.fn();
    const standaloneActions = createMockActions();
    act(() => {
      root.render(
        <PopupLayerProvider slot={fake.slots.popups} screenRoot={host}>
          <AnnotateOverlay
            state={tab2Snap}
            t={createChromeTranslator("ko")}
            actions={standaloneActions}
            pageRect={{ x: 0, y: 0, width: 500, height: 400 }}
            originTabId="tab-1"
            initialDraft={{
              shot: { data: "iVBORw0KGgo=", mime: "image/png", width: 500, height: 400 },
              marks: [{ kind: "pin", pin: { x: 50, y: 50, text: "원래 탭 핀" } }],
              undo: [{ kind: "add" }],
              draftPin: null,
              commentText: "",
            }}
            onTabSwitch={() => undefined}
            onTabMismatch={onTabMismatch}
            onClose={() => undefined}
            onDelivered={() => undefined}
            onDeliverFailed={() => undefined}
          />
        </PopupLayerProvider>,
      );
    });
    await loadCapture(popupRoot);
    await act(async () => {
      popupRoot.querySelector<HTMLButtonElement>(".fc-sketchbar .fc-button.is-primary")!.click();
      await Promise.resolve();
    });
    expect(onTabMismatch).toHaveBeenCalledTimes(1);
    expect(standaloneActions.captureScreenshot).not.toHaveBeenCalled();
    expect(standaloneActions.deliverAttachment).not.toHaveBeenCalled();
  });
});
