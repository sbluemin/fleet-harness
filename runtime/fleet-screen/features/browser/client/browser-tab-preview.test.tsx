// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  bindActiveServerForTest,
  bindScreenSlotsForTest,
  bindTestStorage,
  createFakeManagedConsoleControls,
  createFakeScreenSlots,
  createFakeServerConnection,
} from "../../../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../../../core/client/src/runtime/server-store.js";

const channels = new Map<string, Set<(payload: unknown) => void>>();
vi.mock("../../../core/client/src/integration/objective-records-sse.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../core/client/src/integration/objective-records-sse.js")>();
  return {
    ...actual,
    subscribeConsoleChannel: (channel: string, listener: (payload: unknown) => void) => {
      const set = channels.get(channel) ?? new Set();
      set.add(listener);
      channels.set(channel, set);
      return () => { set.delete(listener); };
    },
    subscribeConsoleReconnect: () => () => undefined,
  };
});
const emitChannel = (channel: string, payload: unknown) => {
  for (const listener of channels.get(channel) ?? []) listener(payload);
};

const { ComputerScreenShareProvider } = await import("../../computer-use/client/computer-screen-share.js");
const { resetBrowserSurfaceStateForTests } = await import("./browser-surface.js");
const { BrowserTabPreviewCard, formatBrowserPreviewAction } = await import("./browser-tab-preview.js");
const { getT: getBrowserT } = await import("./i18n.js");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type IOEntry = { isIntersecting: boolean };
class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  readonly callback: (entries: IOEntry[]) => void;
  disconnected = false;
  constructor(callback: (entries: IOEntry[]) => void) {
    this.callback = callback;
    FakeIntersectionObserver.instances.push(this);
  }
  observe() {}
  disconnect() {
    this.disconnected = true;
  }
  trigger(isIntersecting: boolean) {
    if (!this.disconnected) this.callback([{ isIntersecting }]);
  }
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const cleanups: Array<() => void> = [];
let originalIO: typeof globalThis.IntersectionObserver | undefined;
let originalCreateObjectURL: typeof URL.createObjectURL | undefined;
let originalRevokeObjectURL: typeof URL.revokeObjectURL | undefined;
let createdUrls: string[] = [];
let revokedUrls: string[] = [];

beforeEach(() => {
  channels.clear();
  FakeIntersectionObserver.instances = [];
  createdUrls = [];
  revokedUrls = [];
  originalIO = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = FakeIntersectionObserver as unknown as typeof IntersectionObserver;
  originalCreateObjectURL = URL.createObjectURL;
  originalRevokeObjectURL = URL.revokeObjectURL;
  let nextId = 0;
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:preview-${++nextId}`;
    createdUrls.push(url);
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => {
    revokedUrls.push(url);
  });
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  while (cleanups.length > 0) cleanups.pop()?.();
  resetBrowserSurfaceStateForTests();
  if (originalIO !== undefined) globalThis.IntersectionObserver = originalIO;
  if (originalCreateObjectURL !== undefined) URL.createObjectURL = originalCreateObjectURL;
  if (originalRevokeObjectURL !== undefined) URL.revokeObjectURL = originalRevokeObjectURL;
});

function mount(element: React.ReactElement): HTMLDivElement {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root!.render(element));
  return container;
}

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function setupManagedDesktop(
  onRequest: (path: string, init?: RequestInit) => Promise<Response>,
  options: { managedTargets?: readonly string[]; withPages?: boolean; withManaged?: boolean } = {},
) {
  const { managedTargets = ["srv-local"], withPages = true, withManaged = true } = options;
  const testStorage = bindTestStorage();
  cleanups.push(() => testStorage.unbind());
  const managed = withManaged ? createFakeManagedConsoleControls(managedTargets) : null;
  const fake = createFakeScreenSlots({
    withPages,
    ...(managed ? { shell: { managed } } : { shell: { managed: null } }),
  });
  cleanups.push(bindScreenSlotsForTest(fake.slots));
  const connection = createFakeServerConnection({ id: "srv-local", kind: "home", status: "open", onRequest });
  const store = createServerStore({ connection, screenStorage: testStorage.storage });
  cleanups.push(() => store.dispose());
  cleanups.push(bindActiveServerForTest(store));
  return { pages: fake.pages, managed, store };
}

describe("BrowserTabPreviewCard", () => {
  it("renders nothing outside managed Desktop (remote or unmanaged connection)", async () => {
    const preview = {
      ownerId: "commodore:cmd-1",
      participantId: "commodore:cmd-1",
      spaceId: "space-1",
      tabId: "tab-1",
      title: "Docs",
      url: "https://example.com/docs",
      action: "navigate",
    };
    const request = vi.fn(async (path: string) => {
      if (path === "/api/v1/objective-use") {
        return new Response(JSON.stringify({ browserPreviews: [preview] }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    const { managed } = setupManagedDesktop(request, { managedTargets: ["other-server"], withPages: true, withManaged: true });
    const node = mount(
      <ComputerScreenShareProvider managed={managed} connectionId="srv-local">
        <BrowserTabPreviewCard commodoreId="cmd-1" />
      </ComputerScreenShareProvider>,
    );
    await flushMicrotasks();
    expect(node.querySelector(".browser-tab-preview")).toBeNull();
    expect(request.mock.calls.some(([path]) => path.includes("preview-frame"))).toBe(false);
  });

  it("scopes strictly by ownerId/participantId, polls only while visible, and opens explicit space+tab on click", async () => {
    const preview = {
      ownerId: "obj-root",
      participantId: "obj-child-1",
      spaceId: "space-alpha",
      tabId: "tab-42",
      title: "Fleet Docs",
      url: "https://fleet.example/guide",
      action: "navigate",
    };
    let frameCalls = 0;
    const tabSelectBodies: unknown[] = [];
    const signals: AbortSignal[] = [];
    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === "/api/v1/objective-use") {
        return new Response(JSON.stringify({ browserPreviews: [preview] }), { status: 200 });
      }
      if (path.includes("/preview-frame")) {
        frameCalls += 1;
        if (init?.signal) signals.push(init.signal);
        return new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
          status: 200,
          headers: { "Content-Type": "image/jpeg" },
        });
      }
      if (path === "/api/v1/browser/objectives/global/tabs" && init?.method === "POST") {
        tabSelectBodies.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ selected: "tab-42" }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    const { pages, managed } = setupManagedDesktop(request);
    const selectSpaceSpy = vi.spyOn(pages!, "selectSpace");

    const node = mount(
      <ComputerScreenShareProvider managed={managed} connectionId="srv-local">
        <div data-testid="root"><BrowserTabPreviewCard objectiveId="obj-root" /></div>
        <div data-testid="other-child"><BrowserTabPreviewCard objectiveId="obj-root" participantId="obj-child-2" /></div>
        <div data-testid="other-owner"><BrowserTabPreviewCard objectiveId="obj-other" /></div>
      </ComputerScreenShareProvider>,
    );
    await flushMicrotasks();

    expect(node.querySelector('[data-testid="root"] .browser-tab-preview')).not.toBeNull();
    expect(node.querySelector('[data-testid="other-child"] .browser-tab-preview')).toBeNull();
    expect(node.querySelector('[data-testid="other-owner"] .browser-tab-preview')).toBeNull();

    // Not visible yet -> zero preview-frame requests
    expect(frameCalls).toBe(0);
    expect(node.querySelector(".browser-tab-preview-title")?.textContent).toBe("Fleet Docs");
    expect(node.querySelector(".browser-tab-preview-url")?.textContent).toBe("fleet.example/guide");
    expect(node.querySelector(".browser-tab-preview-action")?.textContent).toBe(
      formatBrowserPreviewAction("navigate", getBrowserT("en")),
    );

    act(() => {
      for (const observer of FakeIntersectionObserver.instances) observer.trigger(true);
    });
    await flushMicrotasks();

    expect(frameCalls).toBe(1);
    const img = node.querySelector(".browser-tab-preview-img") as HTMLImageElement | null;
    expect(img?.getAttribute("src")).toBe(createdUrls[0]);

    const button = node.querySelector(".browser-tab-preview-card") as HTMLButtonElement;
    act(() => { button.click(); });
    await flushMicrotasks();

    expect(selectSpaceSpy).toHaveBeenCalledWith(expect.anything(), "space-alpha");
    expect(tabSelectBodies).toEqual([{ action: "select", tabId: "tab-42" }]);

    act(() => {
      for (const observer of FakeIntersectionObserver.instances) observer.trigger(false);
    });
    await flushMicrotasks();

    expect(signals.at(-1)?.aborted).toBe(true);
    expect(revokedUrls).toContain(createdUrls[0]);
    expect(node.querySelector(".browser-tab-preview-img")).toBeNull();

    // Selection alone does not mean the pane is open. The actual docked tab replaces the preview.
    const surface = selectSpaceSpy.mock.calls[0]![0];
    act(() => {
      pages!.setPresentation(surface, "attached");
      emitChannel("browser:state", { browserId: "global", activeTabId: preview.tabId });
    });
    expect(node.querySelector(".browser-tab-preview")).toBeNull();
    act(() => { emitChannel("browser:state", { browserId: "global", activeTabId: "another-tab" }); });
    expect(node.querySelector(".browser-tab-preview")).not.toBeNull();
    act(() => {
      pages!.setPresentation(surface, "none");
      emitChannel("browser:state", { browserId: "global", activeTabId: preview.tabId });
    });
    expect(node.querySelector(".browser-tab-preview")).not.toBeNull();
  });

  it("aborts in-flight requests, discards previous images immediately, and ignores late responses across tab switch and end", async () => {
    const tab1 = {
      ownerId: "commodore:cmd-1",
      participantId: "commodore:cmd-1",
      spaceId: "space-1",
      tabId: "tab-1",
      title: "First Tab",
      url: "https://first.example",
      action: "observe",
    };
    const tab2 = {
      ownerId: "commodore:cmd-1",
      participantId: "commodore:cmd-1",
      spaceId: "space-1",
      tabId: "tab-2",
      title: "Second Tab",
      url: "https://second.example",
      action: "act",
    };

    const pending: Array<{ path: string; signal: AbortSignal | null | undefined; resolve: (res: Response) => void }> = [];
    const request = vi.fn((path: string, init?: RequestInit) => {
      if (path === "/api/v1/objective-use") {
        return Promise.resolve(new Response(JSON.stringify({ browserPreviews: [tab1] }), { status: 200 }));
      }
      if (path.includes("/preview-frame")) {
        return new Promise<Response>((resolve) => {
          pending.push({ path, signal: init?.signal, resolve });
        });
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    const { managed } = setupManagedDesktop(request);
    const node = mount(
      <ComputerScreenShareProvider managed={managed} connectionId="srv-local">
        <BrowserTabPreviewCard commodoreId="cmd-1" />
      </ComputerScreenShareProvider>,
    );
    await flushMicrotasks();

    act(() => {
      for (const observer of FakeIntersectionObserver.instances) observer.trigger(true);
    });
    await flushMicrotasks();

    expect(pending).toHaveLength(1);
    expect(pending[0]!.path).toContain("tabId=tab-1");
    // Resolve Tab 1 first frame
    pending[0]!.resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    await flushMicrotasks();
    expect(node.querySelector(".browser-tab-preview-img")?.getAttribute("src")).toBe("blob:preview-1");

    // Switch to Tab 2 via SSE while Tab 1 is active
    act(() => {
      emitChannel("objective-use:state", { browserPreviews: [tab2] });
    });
    await flushMicrotasks();

    // Old image is revoked & never displayed under Tab 2's title
    expect(node.querySelector(".browser-tab-preview-title")?.textContent).toBe("Second Tab");
    expect(node.querySelector(".browser-tab-preview-img")).toBeNull();
    expect(revokedUrls).toContain("blob:preview-1");

    // Card is already visible -> Tab 2 starts immediately with a single request (no flicker)
    expect(pending).toHaveLength(2);
    expect(pending[1]!.path).toContain("tabId=tab-2");
    expect(pending[1]!.signal?.aborted).toBe(false);

    // End preview while Tab 2 fetch is still pending -> aborts immediately & unmounts card
    act(() => {
      emitChannel("objective-use:state", { browserPreviews: [] });
    });
    await flushMicrotasks();

    expect(pending[1]!.signal?.aborted).toBe(true);
    expect(node.querySelector(".browser-tab-preview")).toBeNull();

    // Release the stale Tab 2 pending response AFTER end -> must not create a leaked object URL
    const createdBeforeLateResolve = createdUrls.length;
    pending[1]!.resolve(new Response(new Uint8Array([4, 5, 6]), { status: 200 }));
    await flushMicrotasks();
    expect(createdUrls.length).toBe(createdBeforeLateResolve);
  });
});
