// @vitest-environment jsdom

import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../core/client/src/integration/objective-records-sse.js", () => ({
  subscribeLiveConsoleChannel: () => () => undefined,
}));
vi.mock("./browser-shortcuts-sync.js", () => ({ useBrowserShortcutsSync: () => undefined }));
vi.mock("./browser-engine.js", () => ({
  publishBrowserEngine: () => undefined,
  useBrowserPluginAttach: () => null,
  useBrowserEngine: () => null,
  readBrowserEngineBody: () => null,
  watchBrowserEngine: () => () => undefined,
}));

import {
  bindScreenSlotsForTest,
  bindTestStorage,
  createFakeScreenSlots,
  createFakeServerConnection,
  type BoundTestStorage,
} from "../../../core/client/src/runtime/fake-slots.js";
import { bindFleetForTest } from "../../../core/client/src/runtime/fleet.js";
import { createServerStore } from "../../../core/client/src/runtime/server-store.js";
import { setServerConsoleState } from "../../../core/client/src/integration/store.js";
import { createBrowserPageSurface } from "./browser-page-slot.js";
import { BrowserSessionHost } from "./browser-session-host.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PNG_BYTES = new Uint8Array([137, 80, 78, 71]);
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let testStorage: BoundTestStorage | null = null;
const cleanups: Array<() => void> = [];

beforeEach(() => {
  testStorage = bindTestStorage();
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  while (cleanups.length > 0) cleanups.pop()?.();
  testStorage?.unbind();
  testStorage = null;
  vi.restoreAllMocks();
});

function setupBoundEnv(activeId: string | null) {
  const fake = createFakeScreenSlots({ withPages: true });
  const conn = createFakeServerConnection({ id: "srv-home", kind: "home", status: "open" });
  const server = createServerStore({ connection: conn, screenStorage: testStorage!.storage });
  cleanups.push(() => server.dispose());
  cleanups.push(bindScreenSlotsForTest(fake.slots));
  cleanups.push(bindFleetForTest(server));
  setServerConsoleState(server, { objectiveRecords: [{ id: "one" }, { id: "two" }] as never, activeObjectiveId: activeId });
  return { fake, server, surface: createBrowserPageSurface("srv-home") };
}

describe("PageSlot attachment receiver and passive notice portal (B4)", () => {
  it("delivers PageSlot.onAttachment PNGs to the active Objective composer and ignores windows outside the fleet", () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const { fake, server, surface } = setupBoundEnv("one");
    const push = vi.fn();

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => {
      root!.render(createElement(BrowserSessionHost, { language: "en", services: { pushComposerInbox: push } }));
    });

    const firstAccepted = fake.pages!.emitAttachment({
      surface,
      kind: "screenshot",
      image: new Blob([PNG_BYTES], { type: "image/png" }),
    });
    expect(firstAccepted).toBe(true);
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0]![0]).toBe("one");

    act(() => { setServerConsoleState(server, { activeObjectiveId: "two" }); });
    const secondAccepted = fake.pages!.emitAttachment({
      surface,
      kind: "annotation",
      image: new Blob([PNG_BYTES], { type: "image/png" }),
    });
    expect(secondAccepted).toBe(true);
    expect(push).toHaveBeenCalledTimes(2);
    expect(push.mock.calls[1]![0]).toBe("two");

    // A window outside this fleet is rejected and never delivered.
    const otherRejected = fake.pages!.emitAttachment({
      surface: createBrowserPageSurface("srv-other"),
      kind: "screenshot",
      image: new Blob([PNG_BYTES], { type: "image/png" }),
    });
    expect(otherRejected).toBe(false);
    expect(push).toHaveBeenCalledTimes(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("renders fallback failure toast through PopupPortal on both unprovided and PopupLayerProvider paths", () => {
    // 1. Unprovided fallback path (renders into document.body).
    const first = setupBoundEnv(null);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => {
      root!.render(createElement(BrowserSessionHost, { language: "en", services: { pushComposerInbox: vi.fn() } }));
    });
    expect(document.body.querySelector(".app-toast")).toBeNull();

    let accepted = true;
    act(() => {
      accepted = first.fake.pages!.emitAttachment({
        surface: first.surface,
        kind: "screenshot",
        image: new Blob([PNG_BYTES], { type: "image/png" }),
      });
    });
    expect(accepted).toBe(false);
    const unprovidedToast = document.body.querySelector(".app-toast");
    expect(unprovidedToast).not.toBeNull();
    expect(unprovidedToast?.textContent).toContain("Couldn't attach to this chat");

    act(() => root?.unmount());
    container.remove();
    root = null;
    container = null;
    while (cleanups.length > 0) cleanups.pop()?.();

    // 2. Provided PopupLayerProvider path (renders into popups.root via show(), never hold()).
    const second = setupBoundEnv(null);
    const popupRoot = document.createElement("div");
    document.body.append(popupRoot);
    cleanups.push(() => popupRoot.remove());
    second.fake.popups.root.set(popupRoot);

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        <PopupLayerProvider slot={second.fake.slots.popups} screenRoot={container!}>
          <BrowserSessionHost language="en" services={{ pushComposerInbox: vi.fn() }} />
        </PopupLayerProvider>,
      );
    });
    expect(second.fake.popups.getShowCount()).toBe(0);
    expect(second.fake.popups.getHoldCount()).toBe(0);

    act(() => {
      accepted = second.fake.pages!.emitAttachment({
        surface: second.surface,
        kind: "annotation",
        image: new Blob([PNG_BYTES], { type: "image/png" }),
      });
    });
    expect(accepted).toBe(false);
    expect(second.fake.popups.getShowCount()).toBe(1);
    expect(second.fake.popups.getHoldCount()).toBe(0);
    expect(popupRoot.querySelector(".app-toast")).not.toBeNull();

    const dismiss = popupRoot.querySelector<HTMLButtonElement>(".app-toast-close");
    expect(dismiss).not.toBeNull();
    act(() => { dismiss!.click(); });
    expect(popupRoot.querySelector(".app-toast")).toBeNull();
    expect(second.fake.popups.getShowCount()).toBe(0);
  });
});
