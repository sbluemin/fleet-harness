// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const browser = vi.hoisted(() => ({
  surface: null as null | { id: string; browserId: string; mode: "pane" | "window" },
  driving: false,
  toggles: 0,
}));

vi.mock("../features/browser/client/browser-surface.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../features/browser/client/browser-surface.js")>();
  return {
    ...actual,
    useBrowserSurface: () => browser.surface,
    useBrowserDriving: () => browser.driving,
    toggleBrowserPane: () => { browser.toggles += 1; },
  };
});

const engine = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("../features/browser/client/browser-engine.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../features/browser/client/browser-engine.js")>();
  return { ...actual, useBrowserEngine: () => engine.value };
});

const slots = vi.hoisted(() => ({ pages: null as unknown }));
vi.mock("../core/client/src/runtime/screen-context.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/client/src/runtime/screen-context.js")>();
  return { ...actual, useOptionalScreenSlots: () => (slots.pages === null ? null : { pages: slots.pages }) };
});

import { bindScreenStorageForTest, createFakeScreenSlots } from "../core/client/src/runtime/fake-slots.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { ContextRailHost } from "../features/workspace/client/conversation/context-rail/rail.js";
import { registerContextRailProvider } from "../features/workspace/client/conversation/context-rail/registry.js";
import { setContextRailEnabled } from "../features/workspace/client/conversation/context-rail/store.js";
import type { ContextRailExtraItem } from "../features/workspace/shared/context-rail.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DESKTOP_ENGINE = { surfaceMode: "native", available: true, executionHost: { status: "managed" } };

const GOALS: ContextRailExtraItem = {
  id: "goals",
  label: "Goals",
  icon: <svg />,
  value: "2",
  bubbleTitle: "Goals",
  panelTitle: "Goals",
  render: () => null,
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let unregister: (() => void) | null = null;

function mount(extras: readonly ContextRailExtraItem[] = [GOALS]) {
  unregister = registerContextRailProvider(({ children }) => <>{children([], extras)}</>);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(<ContextRailHost scope={{ kind: "surface", surfaceId: "test", params: {} }} slot={null}><div /></ContextRailHost>);
  });
}

function chip(): HTMLButtonElement {
  const found = host!.querySelector<HTMLButtonElement>(".context-rail-chip.is-browser");
  expect(found).not.toBeNull();
  return found!;
}

let unbindStorage: (() => void) | null = null;

beforeEach(() => {
  const fake = createFakeScreenSlots({ connections: [], popupRoot: document.body });
  unbindStorage = bindScreenStorageForTest(createScreenStorage({ backend: fake.storage, coalesceMs: 0 }));
  browser.surface = null;
  browser.driving = false;
  browser.toggles = 0;
  engine.value = DESKTOP_ENGINE;
  slots.pages = {};
});

afterEach(() => {
  act(() => { root?.unmount(); });
  host?.remove();
  unregister?.();
  root = null;
  host = null;
  unregister = null;
  unbindStorage?.();
  unbindStorage = null;
});

describe("context rail browser chip", () => {
  it("stands last in the rail, below a divider, after the other chips", () => {
    mount();
    const stack = host!.querySelector(".context-rail-stack")!;
    const slotsInStack = [...stack.children];
    const last = slotsInStack.at(-1)!;
    expect(last.querySelector(".context-rail-chip.is-browser")).not.toBeNull();
    expect(slotsInStack.at(-2)!.matches("hr.context-rail-divider")).toBe(true);
    expect(slotsInStack.at(-3)!.querySelector('[data-edge-chip="goals"]')).not.toBeNull();
  });

  it("highlights while open and toggles the pane on press", () => {
    mount();
    expect(chip().getAttribute("aria-pressed")).toBe("false");
    expect(chip().classList.contains("is-open")).toBe(false);
    act(() => { chip().click(); });
    expect(browser.toggles).toBe(1);

    browser.surface = { id: "s", browserId: "global", mode: "pane" };
    act(() => { root!.render(<ContextRailHost scope={{ kind: "surface", surfaceId: "test", params: {} }} slot={null}><div /></ContextRailHost>); });
    expect(chip().getAttribute("aria-pressed")).toBe("true");
    expect(chip().classList.contains("is-open")).toBe(true);
  });

  it("says a detached window will come forward, and shows the aurora dot while an agent drives", () => {
    browser.surface = { id: "s", browserId: "global", mode: "window" };
    browser.driving = true;
    mount();
    expect(chip().getAttribute("aria-label")).toContain("Open in its own window");
    expect(chip().querySelector(".context-rail-browser-live")).not.toBeNull();
  });

  it("stays visible but unavailable on the web, with the reason in its bubble", () => {
    engine.value = null;
    slots.pages = null;
    mount();
    expect(chip().getAttribute("aria-disabled")).toBe("true");
    act(() => { chip().dispatchEvent(new PointerEvent("pointerover", { bubbles: true })); });
    act(() => { chip().dispatchEvent(new PointerEvent("pointerenter")); });
    const bubble = host!.querySelector(".context-rail-bubble");
    expect(bubble?.textContent).toContain("Fleet Browser");
    expect(bubble?.textContent).toContain("only in the Fleet Desktop app");
    act(() => { chip().click(); });
    expect(browser.toggles).toBe(0);
  });

  it("keeps the browser entrance when the context chips are switched off, without a stray divider", () => {
    act(() => { setContextRailEnabled(false); });
    try {
      unregister = registerContextRailProvider(({ children }) => <>{children([{ id: "s1", name: "Commander", role: "commander", measure: null, focus: true }])}</>);
      host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      act(() => { root!.render(<ContextRailHost scope={{ kind: "surface", surfaceId: "test", params: {} }} slot={null}><div /></ContextRailHost>); });
      expect(host.querySelector(".context-rail-chip:not(.is-extra)")).toBeNull();
      expect(chip()).toBeTruthy();
      expect(host.querySelector("hr.context-rail-divider")).toBeNull();
    } finally {
      act(() => { setContextRailEnabled(true); });
    }
  });
});
