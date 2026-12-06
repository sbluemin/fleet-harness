// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserChatPreview } from "@fleet-console/protocol/features/browser/shared/chat-preview";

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
const { resolveCommodoreBrowserPreviewSpeakers } = await import("../../commodore/client/commodore-conversation.js");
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
  vi.useRealTimers();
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

const fixtureActors = (previews: readonly BrowserChatPreview[]) => previews.map(({ actorLabel }) => ({ label: actorLabel, chip: actorLabel }));
const CMD_1 = "11111111-1111-4111-8111-111111111111";
const CMD_2 = "22222222-2222-4222-8222-222222222222";

describe("BrowserTabPreviewCard", () => {
  it("renders nothing outside managed Desktop (remote or unmanaged connection)", async () => {
    const preview: BrowserChatPreview = {
      ownerId: `commodore:${CMD_1}`,
      participantId: `commodore:${CMD_1}`,
      actorLabel: "Admiral Bori",
      spaceId: `commodore:${CMD_1}`,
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
        <BrowserTabPreviewCard commodoreId={CMD_1} resolveActors={fixtureActors} />
      </ComputerScreenShareProvider>,
    );
    await flushMicrotasks();
    expect(node.querySelector(".browser-tab-preview")).toBeNull();
    expect(request.mock.calls.some(([path]) => path.includes("preview-frame"))).toBe(false);
  });

  it("renders concurrent commodore/commander/member cards with matching chip & aria-label, isolates other commodores, opens clicked space+tab, and stops only docked or ended frame polling", async () => {
    vi.useFakeTimers();

    const commodoreSelf: BrowserChatPreview = {
      ownerId: `commodore:${CMD_1}`,
      participantId: `commodore:${CMD_1}`,
      actorLabel: "",
      spaceId: `commodore:${CMD_1}`,
      tabId: "tab-self",
      title: "Commodore Console",
      url: "https://fleet.example/commodore",
      action: "observe",
    };
    const commanderPreview: BrowserChatPreview = {
      ownerId: "obj-alpha",
      participantId: "obj-alpha",
      actorLabel: "Commander",
      spaceId: `commodore:${CMD_1}`,
      tabId: "tab-cmd",
      title: "OAuth Guide",
      url: "https://fleet.example/oauth",
      action: "navigate",
    };
    const memberOne: BrowserChatPreview = {
      ownerId: "obj-alpha",
      participantId: "mem-card-1",
      actorLabel: "Reviewer",
      spaceId: `commodore:${CMD_1}`,
      tabId: "tab-mem-1",
      title: "Design Tokens",
      url: "https://fleet.example/tokens",
      action: "act",
    };
    const memberTwo: BrowserChatPreview = {
      ownerId: "obj-beta",
      participantId: "mem-card-2",
      actorLabel: "Reviewer",
      spaceId: `commodore:${CMD_1}`,
      tabId: "tab-mem-2",
      title: "Billing Docs",
      url: "https://fleet.example/billing",
      action: "observe",
    };
    const otherCommodore: BrowserChatPreview = {
      ownerId: `commodore:${CMD_2}`,
      participantId: `commodore:${CMD_2}`,
      actorLabel: "Other Commodore",
      spaceId: `commodore:${CMD_2}`,
      tabId: "tab-other",
      title: "Secret Tab",
      url: "https://other.example/secret",
      action: "navigate",
    };

    const framePaths: string[] = [];
    const tabSelectBodies: unknown[] = [];
    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === "/api/v1/objective-use") {
        return new Response(JSON.stringify({
          browserPreviews: [commodoreSelf, commanderPreview, memberOne, memberTwo, otherCommodore],
        }), { status: 200 });
      }
      if (path.includes("/preview-frame")) {
        framePaths.push(path);
        return new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
          status: 200,
          headers: { "Content-Type": "image/jpeg" },
        });
      }
      if (path === "/api/v1/browser/objectives/global/tabs" && init?.method === "POST") {
        tabSelectBodies.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ selected: true }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    const countRequests = (tabId: string) => framePaths.filter((path) => path.includes(`tabId=${tabId}`)).length;

    const resolveActors = vi.fn((previews: readonly BrowserChatPreview[]) => (
      resolveCommodoreBrowserPreviewSpeakers({
        previews,
        commodoreId: CMD_1,
        commodoreLabel: "Admiral Bori",
        language: "en",
        boardObjectives: [
          { id: "obj-alpha", title: "Auth Refactor" },
          { id: "obj-beta", title: "Billing Audit" },
        ],
        clusters: [],
      }).map((speaker) => ({
        label: speaker.name,
        chip: (
          <span className="browser-tab-preview-actor" data-share-actor-kind={speaker.kind}>
            <span className="browser-tab-preview-actor-label">{speaker.name}</span>
          </span>
        ),
      }))
    ));

    const { pages, managed } = setupManagedDesktop(request);
    const selectSpaceSpy = vi.spyOn(pages!, "selectSpace");

    const node = mount(
      <ComputerScreenShareProvider managed={managed} connectionId="srv-local">
        <BrowserTabPreviewCard commodoreId={CMD_1} className="is-commodore" resolveActors={resolveActors} />
      </ComputerScreenShareProvider>,
    );
    await flushMicrotasks();

    // Only CMD_1's 4 sessions render; CMD_2 is isolated
    const cards = Array.from(node.querySelectorAll<HTMLButtonElement>(".browser-tab-preview-card"));
    expect(cards).toHaveLength(4);
    expect(node.querySelector('[data-browser-preview-tab="tab-other"]')).toBeNull();

    // Visible chip name === accessible button aria-label actor name (including empty/role-only & duplicate disambiguation)
    const expectedActors = [
      { label: "Admiral Bori", title: "Commodore Console" },
      { label: "Auth Refactor", title: "OAuth Guide" },
      { label: "Reviewer · Auth Refactor", title: "Design Tokens" },
      { label: "Reviewer · Billing Audit", title: "Billing Docs" },
    ];
    for (let i = 0; i < expectedActors.length; i += 1) {
      const card = cards[i]!;
      const expected = expectedActors[i]!;
      expect(card.querySelector(".browser-tab-preview-actor-label")?.textContent).toBe(expected.label);
      expect(card.getAttribute("aria-label")).toBe(
        getBrowserT("en")("terminal.browser.preview.cardAria", { actor: expected.label, title: expected.title }),
      );
    }
    expect(cards[1]!.querySelector(".browser-tab-preview-action")?.textContent).toBe(
      formatBrowserPreviewAction("navigate", getBrowserT("en")),
    );

    // Not visible yet -> zero preview-frame requests
    expect(framePaths).toHaveLength(0);

    // Make all 4 cards visible -> 4 requests, all using spaceId (commodore:CMD_1), NOT ownerId
    const resolvesBeforeFrames = resolveActors.mock.calls.length;
    act(() => {
      for (const observer of FakeIntersectionObserver.instances) observer.trigger(true);
    });
    await flushMicrotasks();

    const encodedSpace = encodeURIComponent(`commodore:${CMD_1}`);
    expect(framePaths).toEqual([
      `/api/v1/browser/objectives/${encodedSpace}/preview-frame?participantId=${encodeURIComponent(`commodore:${CMD_1}`)}&tabId=tab-self`,
      `/api/v1/browser/objectives/${encodedSpace}/preview-frame?participantId=obj-alpha&tabId=tab-cmd`,
      `/api/v1/browser/objectives/${encodedSpace}/preview-frame?participantId=mem-card-1&tabId=tab-mem-1`,
      `/api/v1/browser/objectives/${encodedSpace}/preview-frame?participantId=mem-card-2&tabId=tab-mem-2`,
    ]);
    expect(node.querySelectorAll(".browser-tab-preview-img")).toHaveLength(4);
    // Frame updates must not re-run actor resolution
    expect(resolveActors.mock.calls.length).toBe(resolvesBeforeFrames);

    // Clicking a member card opens its spaceId + tabId
    act(() => {
      (node.querySelector('[data-browser-preview-tab="tab-mem-1"]') as HTMLButtonElement).click();
    });
    await flushMicrotasks();
    expect(selectSpaceSpy).toHaveBeenCalledWith(expect.anything(), `commodore:${CMD_1}`);
    expect(tabSelectBodies).toEqual([{ action: "select", tabId: "tab-mem-1" }]);

    // Partial docking: dock tab-cmd and advance one poll interval -> 0 new requests for tab-cmd, remaining tabs keep polling
    const surface = selectSpaceSpy.mock.calls[0]![0];
    act(() => {
      pages!.setPresentation(surface, "attached");
      emitChannel("browser:state", { browserId: "global", activeTabId: "tab-cmd" });
    });
    await flushMicrotasks();

    expect(node.querySelector('[data-browser-preview-tab="tab-cmd"]')).toBeNull();
    const beforeDockPoll = {
      self: countRequests("tab-self"),
      cmd: countRequests("tab-cmd"),
      mem1: countRequests("tab-mem-1"),
      mem2: countRequests("tab-mem-2"),
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    await flushMicrotasks();

    expect(countRequests("tab-cmd")).toBe(beforeDockPoll.cmd);
    expect(countRequests("tab-self")).toBeGreaterThan(beforeDockPoll.self);
    expect(countRequests("tab-mem-1")).toBeGreaterThan(beforeDockPoll.mem1);
    expect(countRequests("tab-mem-2")).toBeGreaterThan(beforeDockPoll.mem2);

    // Undocking restores tab-cmd card
    act(() => {
      pages!.setPresentation(surface, "none");
    });
    await flushMicrotasks();
    expect(node.querySelector('[data-browser-preview-tab="tab-cmd"]')).not.toBeNull();
    act(() => {
      for (const observer of FakeIntersectionObserver.instances) observer.trigger(true);
    });
    await flushMicrotasks();

    // Terminate ONLY memberTwo -> advance one poll interval -> 0 new requests for tab-mem-2, remaining 3 sessions keep polling
    act(() => {
      emitChannel("objective-use:state", {
        browserPreviews: [commodoreSelf, commanderPreview, memberOne, otherCommodore],
      });
    });
    await flushMicrotasks();

    expect(node.querySelector('[data-browser-preview-tab="tab-mem-2"]')).toBeNull();
    const beforeEndPoll = {
      self: countRequests("tab-self"),
      cmd: countRequests("tab-cmd"),
      mem1: countRequests("tab-mem-1"),
      mem2: countRequests("tab-mem-2"),
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    await flushMicrotasks();

    expect(countRequests("tab-mem-2")).toBe(beforeEndPoll.mem2);
    expect(countRequests("tab-self")).toBeGreaterThan(beforeEndPoll.self);
    expect(countRequests("tab-cmd")).toBeGreaterThan(beforeEndPoll.cmd);
    expect(countRequests("tab-mem-1")).toBeGreaterThan(beforeEndPoll.mem1);
  });

  it("aborts in-flight requests, discards previous images immediately, and ignores late responses across tab switch and end", async () => {
    const tab1: BrowserChatPreview = {
      ownerId: `commodore:${CMD_1}`,
      participantId: `commodore:${CMD_1}`,
      actorLabel: "Admiral Bori",
      spaceId: `commodore:${CMD_1}`,
      tabId: "tab-1",
      title: "First Tab",
      url: "https://first.example",
      action: "observe",
    };
    const tab2: BrowserChatPreview = {
      ownerId: `commodore:${CMD_1}`,
      participantId: `commodore:${CMD_1}`,
      actorLabel: "Admiral Bori",
      spaceId: `commodore:${CMD_1}`,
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
        <BrowserTabPreviewCard commodoreId={CMD_1} resolveActors={fixtureActors} />
      </ComputerScreenShareProvider>,
    );
    await flushMicrotasks();

    act(() => {
      for (const observer of FakeIntersectionObserver.instances) observer.trigger(true);
    });
    await flushMicrotasks();

    expect(pending).toHaveLength(1);
    expect(pending[0]!.path).toContain("tabId=tab-1");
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

    // Session key preserved -> Tab 2 starts immediately with a single request (no re-observe needed)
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
