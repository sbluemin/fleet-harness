// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observeMobileKeyboardViewport } from "../core/client/src/chrome/mobile/mobile-frame.js";
import { bindScreenStorageForTest, createFakeScreenSlots } from "../core/client/src/runtime/fake-slots.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { CommodoreComposer } from "../features/commodore/client/commodore-inbox-section.js";
import { getT as getCommodoreT } from "../features/commodore/client/i18n/index.js";
import { ComposerPlusButton, ComposerSendButton } from "../features/execution/client/composer-primitives/attachment-surface.js";
import { GroupComposer } from "../features/execution/client/agent/chat/group/group-composer.js";
import type { GroupConversationActions, GroupTimelineSnapshot } from "../features/execution/shared/conversation/types.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly callback: ResizeObserverCallback;
  readonly targets = new Set<Element>();

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.targets.add(target);
  }

  unobserve(target: Element): void {
    this.targets.delete(target);
  }

  disconnect(): void {
    this.targets.clear();
  }

  static trigger(target: Element): void {
    for (const observer of FakeResizeObserver.instances) {
      if (observer.targets.has(target)) observer.callback([], observer as unknown as ResizeObserver);
    }
  }
}

function setElementSize(element: HTMLElement, width: number, height: number): void {
  Object.defineProperty(element, "clientWidth", { configurable: true, value: width });
  Object.defineProperty(element, "clientHeight", { configurable: true, value: height });
}

describe("observeMobileKeyboardViewport", () => {
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalVisualViewport = window.visualViewport;
  const cleanups: (() => void)[] = [];

  beforeEach(() => {
    FakeResizeObserver.instances = [];
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    for (const stop of cleanups.splice(0)) stop();
    globalThis.ResizeObserver = originalResizeObserver;
    Object.defineProperty(window, "visualViewport", { configurable: true, value: originalVisualViewport });
  });

  function createFrame(width: number, height: number, inputKind: "textarea" | "contenteditable") {
    const frame = document.createElement("div");
    frame.className = "mobile-frame";
    const input = inputKind === "textarea"
      ? document.createElement("textarea")
      : Object.assign(document.createElement("div"), { tabIndex: 0 });
    if (inputKind === "contenteditable") input.setAttribute("contenteditable", "true");
    frame.append(input);
    document.body.append(frame);
    setElementSize(frame, width, height);
    const stop = observeMobileKeyboardViewport(frame);
    cleanups.push(() => {
      stop();
      frame.remove();
    });
    return { frame, input };
  }

  it("clears data-soft-keyboard when the IME closes while DOM focus remains on the field", () => {
    const { frame, input } = createFrame(412, 914, "contenteditable");

    // Focusing without a viewport shrink (hardware keyboard) keeps primary nav visible.
    input.focus();
    expect(document.activeElement).toBe(input);
    expect(frame.hasAttribute("data-soft-keyboard")).toBe(false);

    // Native shell shrinks WebView when Android IME opens.
    setElementSize(frame, 412, 578);
    FakeResizeObserver.trigger(frame);
    expect(frame.hasAttribute("data-soft-keyboard")).toBe(true);

    // Dismissing IME via Android back/chevron restores height without blurring the field.
    setElementSize(frame, 412, 914);
    FakeResizeObserver.trigger(frame);
    expect(document.activeElement).toBe(input);
    expect(frame.hasAttribute("data-soft-keyboard")).toBe(false);

    // Re-opening IME on the already-focused field hides primary nav again.
    setElementSize(frame, 412, 578);
    FakeResizeObserver.trigger(frame);
    expect(frame.hasAttribute("data-soft-keyboard")).toBe(true);
  });

  it("keeps data-soft-keyboard steady if focus leaves while the keyboard is still shrunk, and clears on restore", () => {
    const { frame, input } = createFrame(412, 914, "textarea");

    input.focus();
    setElementSize(frame, 412, 578);
    FakeResizeObserver.trigger(frame);
    expect(frame.hasAttribute("data-soft-keyboard")).toBe(true);

    // Blur while IME is still up must not synchronously restore nav space mid-tap.
    input.blur();
    FakeResizeObserver.trigger(frame);
    expect(frame.hasAttribute("data-soft-keyboard")).toBe(true);

    // Once the IME finishes closing and the WebView regains full height, nav returns.
    setElementSize(frame, 412, 914);
    FakeResizeObserver.trigger(frame);
    expect(frame.hasAttribute("data-soft-keyboard")).toBe(false);
  });

  it("ignores unfocused vertical resizes and tracks visualViewport shrinks without pinch-zoom false positives", () => {
    const { frame, input } = createFrame(412, 914, "textarea");

    // Unfocused shrink (e.g. split-screen) updates fullHeight baseline rather than flagging a keyboard.
    setElementSize(frame, 412, 680);
    FakeResizeObserver.trigger(frame);
    expect(frame.hasAttribute("data-soft-keyboard")).toBe(false);

    input.focus();
    expect(frame.hasAttribute("data-soft-keyboard")).toBe(false);

    // Browser visualViewport shrink opens soft keyboard state; pinch-zoom does not.
    const listeners = new Set<EventListener>();
    const fakeVv = {
      height: 680,
      scale: 1,
      addEventListener: (_type: string, fn: EventListener) => { listeners.add(fn); },
      removeEventListener: (_type: string, fn: EventListener) => { listeners.delete(fn); },
    };
    Object.defineProperty(window, "visualViewport", { configurable: true, value: fakeVv });
    const frame2 = document.createElement("div");
    const textarea2 = document.createElement("textarea");
    frame2.append(textarea2);
    document.body.append(frame2);
    setElementSize(frame2, 412, 680);
    const stop2 = observeMobileKeyboardViewport(frame2);
    cleanups.push(() => { stop2(); frame2.remove(); });

    textarea2.focus();
    fakeVv.height = 360;
    fakeVv.scale = 1.8;
    for (const fn of listeners) fn(new Event("resize"));
    expect(frame2.hasAttribute("data-soft-keyboard")).toBe(false);

    fakeVv.scale = 1;
    for (const fn of listeners) fn(new Event("resize"));
    expect(frame2.hasAttribute("data-soft-keyboard")).toBe(true);

    fakeVv.height = 680;
    for (const fn of listeners) fn(new Event("resize"));
    expect(frame2.hasAttribute("data-soft-keyboard")).toBe(false);
  });

  it("keeps data-short-input-viewport behavior in landscape IME and clears both attributes on dismissal", () => {
    const { frame, input } = createFrame(844, 390, "textarea");
    input.focus();

    setElementSize(frame, 844, 180);
    FakeResizeObserver.trigger(frame);
    expect(frame.hasAttribute("data-soft-keyboard")).toBe(true);
    expect(frame.hasAttribute("data-short-input-viewport")).toBe(true);

    setElementSize(frame, 844, 390);
    FakeResizeObserver.trigger(frame);
    expect(document.activeElement).toBe(input);
    expect(frame.hasAttribute("data-soft-keyboard")).toBe(false);
    expect(frame.hasAttribute("data-short-input-viewport")).toBe(false);
  });
});

describe("composer action buttons first tap above soft keyboard", () => {
  const mounted: (() => void)[] = [];

  afterEach(() => {
    for (const unmount of mounted.splice(0)) unmount();
  });

  function mount(node: ReturnType<typeof createElement>): HTMLDivElement {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => { root.render(node); });
    mounted.push(() => { act(() => root.unmount()); host.remove(); });
    return host;
  }

  it("prevents primary mousedown focus theft on ComposerPlusButton and ComposerSendButton while firing click", () => {
    const onPlus = vi.fn();
    const onSend = vi.fn();
    const onCustomDown = vi.fn();
    const host = mount(
      createElement("div", null,
        createElement("div", { contentEditable: true, tabIndex: 0, "data-testid": "field" }),
        createElement(ComposerPlusButton, { onClick: onPlus, onMouseDown: onCustomDown }),
        createElement(ComposerSendButton, { onClick: onSend }),
      ),
    );

    const field = host.querySelector<HTMLDivElement>('[data-testid="field"]')!;
    const plus = host.querySelector<HTMLButtonElement>(".fc-composer-plus")!;
    const send = host.querySelector<HTMLButtonElement>(".fc-composer-send")!;

    field.focus();
    const plusDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    act(() => { plus.dispatchEvent(plusDown); });
    expect(plusDown.defaultPrevented).toBe(true);
    expect(onCustomDown).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(field);
    act(() => { plus.click(); });
    expect(onPlus).toHaveBeenCalledTimes(1);

    const rightDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 2 });
    act(() => { send.dispatchEvent(rightDown); });
    expect(rightDown.defaultPrevented).toBe(false);

    const sendDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    act(() => { send.dispatchEvent(sendDown); });
    expect(sendDown.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(field);
    act(() => { send.click(); });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("opens the GroupComposer '+' menu and sends on the first tap without stealing focus on mousedown", async () => {
    const sendSpy = vi.fn<GroupConversationActions["send"]>(async () => ({ targets: [] }));
    const snapshot: GroupTimelineSnapshot = {
      rootObjectiveId: "obj-kbd-1",
      entries: [],
      participants: [{ speaker: { kind: "commander", name: "Commander", objectiveId: "obj-kbd-1" }, activity: "idle" }],
      working: [],
      decision: null,
      holds: [],
      preview: null,
      loading: false,
      truncated: false,
      unavailableObjectiveIds: [],
    };
    const actions: GroupConversationActions = {
      send: sendSpy,
      stopAll: async () => ({ targets: [] }),
    };

    const host = mount(
      createElement(GroupComposer, {
        rootObjectiveId: "obj-kbd-1",
        snapshot,
        actions,
        language: "en",
        onStopOne: async () => undefined,
      }),
    );

    const textarea = host.querySelector<HTMLTextAreaElement>("textarea.group-composer-input")!;
    const plus = host.querySelector<HTMLButtonElement>(".fc-composer-plus")!;

    textarea.focus();
    const plusDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    act(() => { plus.dispatchEvent(plusDown); });
    expect(plusDown.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(textarea);
    act(() => { plus.click(); });
    expect(host.querySelector(".group-composer-plus-menu")).not.toBeNull();

    // Close menu, enter text, and tap Send in one tap.
    act(() => { plus.click(); });
    textarea.focus();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(textarea, "hello commander");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const send = host.querySelector<HTMLButtonElement>(".fc-composer-send")!;
    expect(send.disabled).toBe(false);

    const sendDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    await act(async () => {
      send.dispatchEvent(sendDown);
      send.click();
    });
    expect(sendDown.defaultPrevented).toBe(true);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith({ kind: "commander" }, "hello commander", undefined);
  });

  it("opens the CommodoreComposer '+' menu and sends on the first tap without stealing focus on mousedown", async () => {
    const { slots } = createFakeScreenSlots({ layout: "compact", storageInitial: { "fleet-console.locale": "en" } });
    const storage = createScreenStorage({ backend: slots.shell.storage });
    const unbindStorage = bindScreenStorageForTest(storage);
    mounted.push(() => { unbindStorage(); storage.dispose(); });

    const sendSpy = vi.fn(async () => undefined);
    const onPending = vi.fn();
    const host = mount(
      createElement(CommodoreComposer, {
        t: getCommodoreT("en"),
        theaterId: "commodore-kbd-1",
        active: true,
        phone: { online: true, failure: null, onPending },
        onFail: vi.fn(),
        onClear: vi.fn(),
        sender: sendSpy,
      }),
    );

    const field = host.querySelector<HTMLDivElement>(".objectives-commodore-composer-input")!;
    const plus = host.querySelector<HTMLButtonElement>(".fc-composer-plus")!;

    field.focus();
    const plusDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    act(() => { plus.dispatchEvent(plusDown); });
    expect(plusDown.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(field);
    act(() => { plus.click(); });
    expect(host.querySelector(".objectives-commodore-composer-menu")).not.toBeNull();

    act(() => { plus.click(); });
    field.focus();
    act(() => {
      field.textContent = "hello commodore";
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const send = host.querySelector<HTMLButtonElement>(".fc-composer-send")!;
    const sendDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    await act(async () => {
      send.dispatchEvent(sendDown);
      send.click();
    });
    expect(sendDown.defaultPrevented).toBe(true);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith({ text: "hello commodore", attachmentIds: [], references: [] });
  });
});
