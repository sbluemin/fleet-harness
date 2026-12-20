// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserChatPreview } from "@fleet-console/protocol/features/browser/shared/chat-preview";
import { decodeRemoteStreamPacket, encodeRemoteStreamPacket } from "@fleet-console/protocol/foundation/remote-stream/wire";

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
const {
  openBrowserHandoffTab,
  openBrowserPane,
  resetBrowserSurfaceStateForTests,
  resolveActiveBrowserPageSurface,
  useBrowserPreviewRailState,
} = await import("./browser-surface.js");
const { BrowserHandoffReturnStrip, BrowserTabPreviewCard, formatBrowserPreviewAction } = await import("./browser-tab-preview.js");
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

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly callback: ResizeObserverCallback;
  disconnected = false;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }
  target?: Element;
  observe(target: Element) { this.target = target; }
  unobserve() {}
  disconnect() {
    this.disconnected = true;
  }
  trigger() {
    if (!this.disconnected) this.callback([], this as unknown as ResizeObserver);
  }
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const cleanups: Array<() => void> = [];
let originalIO: typeof globalThis.IntersectionObserver | undefined;
let originalRO: typeof globalThis.ResizeObserver | undefined;
let originalCreateImageBitmap: typeof globalThis.createImageBitmap | undefined;
let activeStreamSockets: FakeStreamSocket[] = [];

function createFakeStreamSocket() {
  const sentControls: Array<Record<string, unknown>> = [];
  let readyState: 0 | 1 | 2 | 3 = 1;
  let seq = 0;
  return {
    get readyState() { return readyState; },
    onmessage: null as ((event: { readonly data: string | ArrayBuffer }) => void) | null,
    onclose: null as ((event: { readonly code: number; readonly reason: string }) => void) | null,
    onerror: null as (() => void) | null,
    sentControls,
    send(data: string | ArrayBufferLike | ArrayBufferView) {
      if (typeof data === "string") return;
      const bytes = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data);
      const decoded = decodeRemoteStreamPacket(bytes);
      if (decoded.ok && decoded.packet.kind === "control") {
        sentControls.push(decoded.packet.message as unknown as Record<string, unknown>);
      }
    },
    close(code = 1000, reason = "") {
      if (readyState === 3) return;
      readyState = 3;
      this.onclose?.({ code, reason });
    },
    pushPacket(packet: Parameters<typeof encodeRemoteStreamPacket>[0]) {
      const encoded = encodeRemoteStreamPacket(packet);
      const ab = new ArrayBuffer(encoded.byteLength);
      new Uint8Array(ab).set(encoded);
      this.onmessage?.({ data: ab });
    },
    pushBrowserFrame(tabId: string, width = 1280, height = 800, epoch = 1) {
      seq += 1;
      this.pushPacket({
        kind: "jpeg",
        header: {
          channel: "browser",
          targetId: tabId,
          streamEpoch: epoch,
          seq,
          capturedAtMs: Date.now(),
          width,
          height,
          cssWidth: width,
          cssHeight: height,
        },
        data: new Uint8Array([0xff, 0xd8, 0xff, seq & 0xff, 0xd9]),
      });
    },
  };
}
type FakeStreamSocket = ReturnType<typeof createFakeStreamSocket>;

beforeEach(() => {
  channels.clear();
  FakeIntersectionObserver.instances = [];
  FakeResizeObserver.instances = [];
  activeStreamSockets = [];
  originalIO = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = FakeIntersectionObserver as unknown as typeof IntersectionObserver;
  originalRO = globalThis.ResizeObserver;
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
  originalCreateImageBitmap = globalThis.createImageBitmap;
  globalThis.createImageBitmap = vi.fn(async () => ({ width: 1280, height: 800, close: vi.fn() })) as unknown as typeof createImageBitmap;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({
    drawImage: vi.fn(),
    clearRect: vi.fn(),
  }) as unknown as CanvasRenderingContext2D);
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
  if (originalRO !== undefined) globalThis.ResizeObserver = originalRO;
  else delete (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
  if (originalCreateImageBitmap !== undefined) globalThis.createImageBitmap = originalCreateImageBitmap;
  vi.restoreAllMocks();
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
  const connection = createFakeServerConnection({
    id: "srv-local",
    kind: "home",
    status: "open",
    onRequest,
    onSocket: (kind) => {
      if (kind === "remote-stream") {
        const socket = createFakeStreamSocket();
        activeStreamSockets.push(socket);
        return { socket: socket as never, grant: { role: "viewer" } };
      }
      throw new Error(`Unexpected socket kind: ${kind}`);
    },
  });
  const store = createServerStore({ connection, screenStorage: testStorage.storage });
  cleanups.push(() => store.dispose());
  cleanups.push(bindActiveServerForTest(store));
  return { pages: fake.pages, managed, store };
}

const fixtureActors = (previews: readonly BrowserChatPreview[]) => previews.map(({ actorLabel }) => ({ label: actorLabel, chip: actorLabel }));
const CMD_1 = "11111111-1111-4111-8111-111111111111";
const CMD_2 = "22222222-2222-4222-8222-222222222222";

describe("BrowserTabPreviewCard", () => {
  it("isolates a participant's Chrome frames and closes the maximized session even with a pending frame", async () => {
    vi.useFakeTimers();
    const builtIn: BrowserChatPreview = {
      ownerId: "objective", participantId: "member", actorLabel: "Reviewer", spaceId: `commodore:${CMD_1}`,
      tabId: "internal", title: "Docs", url: "https://example.com", action: null,
    };
    const chrome: BrowserChatPreview = { ...builtIn, source: "chrome", tabId: "session", title: "Chrome", url: "" };
    const jpeg = () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { "Content-Type": "image/jpeg" } });
    let resolveLate!: (response: Response) => void;
    const frames = vi.fn<(query: URLSearchParams) => Promise<Response>>()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jpeg())
      .mockResolvedValueOnce(jpeg())
      .mockImplementationOnce(() => new Promise((resolve) => { resolveLate = resolve; }))
      .mockResolvedValue(new Response(null, { status: 404 }));
    const { managed } = setupManagedDesktop(async (path) => {
      if (path === "/api/v1/objective-use") return Response.json({ browserPreviews: [builtIn, chrome] });
      const url = new URL(path, "https://example.com");
      if (url.pathname === "/api/v1/browser/chrome/preview") return frames(url.searchParams);
      return new Response(null, { status: 404 });
    });
    const node = mount(
      <ComputerScreenShareProvider managed={managed} connectionId="srv-local">
        <BrowserTabPreviewCard commodoreId={CMD_1} resolveActors={(previews) => (
          resolveCommodoreBrowserPreviewSpeakers({
            previews, commodoreId: CMD_1, commodoreLabel: "Bori", language: "en", boardObjectives: [], clusters: [],
          }).map(({ name }) => ({ label: name, chip: name }))
        )} />
      </ComputerScreenShareProvider>,
    );
    await flushMicrotasks();
    const show = () => act(() => { for (const observer of FakeIntersectionObserver.instances) observer.trigger(true); });
    const internalCard = node.querySelector('[data-browser-preview-tab="internal"]');
    const card = node.querySelector<HTMLElement>('[data-browser-preview-tab="session"]')!;
    expect(internalCard).not.toBeNull();
    expect(frames).not.toHaveBeenCalled();
    show();
    await flushMicrotasks();
    expect(activeStreamSockets.flatMap((socket) => socket.sentControls.filter((msg) => msg.type === "subscribe").map((msg) => msg.targetId))).toEqual(["internal"]);
    act(() => card.click());
    expect(node.querySelector(".fc-share-stack-caption")?.textContent).toContain("Reviewer");
    expect(node.querySelector(".fc-share-stack-caption")?.textContent).not.toContain("Reviewer ·");
    expect(node.querySelector(".browser-tab-preview-open")).toBeNull();
    const canvas = card.querySelector("canvas")!;
    const observer = FakeResizeObserver.instances.find((item) => item.target === canvas)!;
    vi.stubGlobal("devicePixelRatio", 3);
    cleanups.push(() => vi.unstubAllGlobals());
    observer.callback([{ contentRect: { width: 360, height: 180 } } as ResizeObserverEntry], observer as unknown as ResizeObserver);
    const socket = activeStreamSockets[0]!;
    act(() => socket.pushBrowserFrame("internal"));
    await act(async () => { await vi.advanceTimersByTimeAsync(499); });
    expect(internalCard!.querySelector(".browser-tab-preview-placeholder")).toBeNull();
    expect(card.querySelector(".browser-tab-preview-placeholder")).not.toBeNull();
    expect(frames).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(Object.fromEntries(frames.mock.calls[1]![0])).toEqual({ tabId: "session", mode: "compact", w: "640", h: "360" });
    expect(canvas.width).toBe(1280);
    act(() => node.querySelector<HTMLButtonElement>(".browser-tab-preview-maximize")!.click());
    expect(card.classList.contains("is-maximized")).toBe(true);
    expect(card.querySelector("canvas")).toBe(canvas);
    expect(frames.mock.calls[2]![0].get("mode")).toBe("expanded");
    await flushMicrotasks();
    await act(async () => { await vi.advanceTimersByTimeAsync(199); });
    expect(frames).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(frames.mock.calls[3]![0].get("mode")).toBe("expanded");
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(frames).toHaveBeenCalledTimes(4);
    act(() => emitChannel("objective-use:state", { browserPreviews: [builtIn] }));
    expect(node.querySelector(".fc-share-stack-lightbox-backdrop")).toBeNull();
    expect(card.isConnected).toBe(false);
    expect(node.querySelector('[data-browser-preview-tab="internal"]')).toBe(internalCard);
    resolveLate(jpeg());
    await flushMicrotasks();
    expect(createImageBitmap).toHaveBeenCalledTimes(3);
    act(() => socket.pushBrowserFrame("internal"));
    await flushMicrotasks();
    expect(createImageBitmap).toHaveBeenCalledTimes(4);
    act(() => emitChannel("objective-use:state", { browserPreviews: [{ ...chrome, tabId: "next" }] }));
    show();
    await flushMicrotasks();
    expect(socket.readyState).toBe(3);
    expect(frames.mock.calls[4]![0].get("tabId")).toBe("next");
    expect(node.querySelector(".browser-tab-preview-card")).toBeNull();
  });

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
        return new Response(null, { status: 500 });
      }
      if (path === "/api/v1/browser/objectives/global/tabs" && init?.method === "POST") {
        tabSelectBodies.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ selected: true }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    const subscribedTabs = () => activeStreamSockets.flatMap((sock) =>
      sock.sentControls
        .filter((msg) => msg.type === "subscribe" && msg.channel === "browser")
        .map((msg) => ({ targetId: msg.targetId, quality: msg.quality })),
    );
    const unsubscribedTabs = () => activeStreamSockets.flatMap((sock) =>
      sock.sentControls
        .filter((msg) => msg.type === "unsubscribe" && msg.channel === "browser")
        .map((msg) => msg.targetId),
    );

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

    // Only CMD_1's 4 sessions render as frameless stack <article> cards; CMD_2 is isolated
    const cards = Array.from(node.querySelectorAll<HTMLElement>(".browser-tab-preview-card"));
    expect(cards).toHaveLength(4);
    expect(cards.every((card) => card.tagName === "ARTICLE")).toBe(true);
    expect(node.querySelector('[data-browser-preview-tab="tab-other"]')).toBeNull();
    expect(node.querySelector<HTMLElement>(".fc-share-stack-anchor")?.dataset.count).toBe("4");

    // Promote each card to front and verify matching actor chip, card aria-label, and open-button aria-label in the one-line caption
    const expectedActors = [
      { tabId: "tab-self", label: "Admiral Bori", title: "Commodore Console" },
      { tabId: "tab-cmd", label: "Auth Refactor", title: "OAuth Guide" },
      { tabId: "tab-mem-1", label: "Reviewer · Auth Refactor", title: "Design Tokens" },
      { tabId: "tab-mem-2", label: "Reviewer · Billing Audit", title: "Billing Docs" },
    ];
    for (const expected of expectedActors) {
      const card = node.querySelector<HTMLElement>(`[data-browser-preview-tab="${expected.tabId}"]`)!;
      expect(card).not.toBeNull();
      expect(card.getAttribute("aria-label")).toBe(
        getBrowserT("en")("terminal.browser.preview.cardAria", { actor: expected.label, title: expected.title }),
      );
      if (card.dataset.depth !== "0") {
        act(() => { card.click(); });
      }
      expect(card.dataset.depth).toBe("0");
      const caption = node.querySelector<HTMLElement>(".fc-share-stack-caption")!;
      expect(caption.querySelector(".browser-tab-preview-actor-label")?.textContent).toBe(expected.label);
      expect(caption.querySelector(".browser-tab-preview-open")?.getAttribute("aria-label")).toBe(
        getBrowserT("en")("terminal.browser.preview.openInBrowser", { actor: expected.label, title: expected.title }),
      );
      // Frameless card: no header or status pill overlapping the media stage
      expect(card.querySelector(".fc-share-card-head")).toBeNull();
      expect(card.querySelector(".browser-tab-preview-status")).toBeNull();
      if (expected.tabId === "tab-cmd") {
        expect(caption.querySelector(".browser-tab-preview-action")?.textContent).toBe(
          formatBrowserPreviewAction("navigate", getBrowserT("en")),
        );
      }
    }

    // Not visible yet -> zero remote-stream subscriptions and zero legacy /preview-frame polling
    expect(framePaths).toHaveLength(0);
    expect(activeStreamSockets).toHaveLength(0);

    // Make all 4 cards visible -> 1 shared remote-stream WS subscribing all 4 tabs at quality="high", zero /preview-frame
    const resolvesBeforeFrames = resolveActors.mock.calls.length;
    act(() => {
      for (const observer of FakeIntersectionObserver.instances) observer.trigger(true);
    });
    await flushMicrotasks(12);

    expect(framePaths).toHaveLength(0);
    expect(activeStreamSockets).toHaveLength(1);
    expect(subscribedTabs()).toEqual([
      { targetId: "tab-self", quality: "high" },
      { targetId: "tab-cmd", quality: "high" },
      { targetId: "tab-mem-1", quality: "high" },
      { targetId: "tab-mem-2", quality: "high" },
    ]);
    expect(node.querySelectorAll("canvas.browser-tab-preview-canvas")).toHaveLength(4);
    act(() => {
      activeStreamSockets[0]!.pushBrowserFrame("tab-self");
      activeStreamSockets[0]!.pushBrowserFrame("tab-cmd");
      activeStreamSockets[0]!.pushBrowserFrame("tab-mem-1");
      activeStreamSockets[0]!.pushBrowserFrame("tab-mem-2");
    });
    await flushMicrotasks(12);
    expect(node.querySelectorAll(".browser-tab-preview-placeholder")).toHaveLength(0);
    // Frame updates must not re-run actor resolution
    expect(resolveActors.mock.calls.length).toBe(resolvesBeforeFrames);

    // Clicking a back card promotes it to front without opening the browser; only the dedicated ↗ open button opens its spaceId + tabId
    const mem1Card = node.querySelector<HTMLElement>('[data-browser-preview-tab="tab-mem-1"]')!;
    act(() => {
      mem1Card.click();
    });
    await flushMicrotasks();
    expect(mem1Card.dataset.depth).toBe("0");
    expect(selectSpaceSpy).not.toHaveBeenCalled();

    act(() => {
      (node.querySelector(".fc-share-stack-caption .browser-tab-preview-open") as HTMLButtonElement).click();
    });
    await flushMicrotasks();
    expect(selectSpaceSpy).toHaveBeenCalledWith(expect.anything(), `commodore:${CMD_1}`);
    expect(tabSelectBodies).toEqual([{ action: "select", tabId: "tab-mem-1" }]);

    // Stack drag-to-cycle (>64px) moves front card to back without unmounting its live canvas, and keyboard ArrowLeft cycles it back
    const mem1Canvas = mem1Card.querySelector("canvas.browser-tab-preview-canvas");
    expect(mem1Canvas).not.toBeNull();
    act(() => {
      mem1Card.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 400, clientY: 120 }));
    });
    act(() => {
      mem1Card.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 300, clientY: 160 }));
    });
    act(() => {
      mem1Card.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 300, clientY: 160 }));
    });
    expect(mem1Card.dataset.depth).not.toBe("0");
    expect(mem1Card.querySelector("canvas.browser-tab-preview-canvas")).toBe(mem1Canvas);

    const anchor = node.querySelector<HTMLElement>(".fc-share-stack-anchor")!;
    act(() => {
      anchor.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    expect(mem1Card.dataset.depth).toBe("0");

    // Lightbox maximize preserves the live canvas node and closes cleanly on Escape
    const maxBtn = node.querySelector<HTMLButtonElement>(".fc-share-stack-caption .browser-tab-preview-maximize")!;
    act(() => {
      maxBtn.click();
    });
    expect(mem1Card.classList.contains("is-maximized")).toBe(true);
    expect(node.querySelector(".fc-share-stack-lightbox-backdrop")).not.toBeNull();
    expect(mem1Card.querySelector("canvas.browser-tab-preview-canvas")).toBe(mem1Canvas);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(mem1Card.classList.contains("is-maximized")).toBe(false);
    expect(node.querySelector(".fc-share-stack-lightbox-backdrop")).toBeNull();
    expect(mem1Card.querySelector("canvas.browser-tab-preview-canvas")).toBe(mem1Canvas);

    // Partial docking: dock tab-cmd -> unsubscribes ONLY tab-cmd; remaining 3 tabs stay subscribed
    const surface = selectSpaceSpy.mock.calls[0]![0];
    act(() => {
      pages!.setPresentation(surface, "attached");
      emitChannel("browser:state", { browserId: "global", activeTabId: "tab-cmd" });
    });
    await flushMicrotasks(10);

    expect(node.querySelector('[data-browser-preview-tab="tab-cmd"]')).toBeNull();
    expect(unsubscribedTabs()).toContain("tab-cmd");
    expect(unsubscribedTabs()).not.toContain("tab-self");
    expect(unsubscribedTabs()).not.toContain("tab-mem-1");
    expect(unsubscribedTabs()).not.toContain("tab-mem-2");

    // Undocking restores tab-cmd card and re-subscribes it at high quality
    act(() => {
      pages!.setPresentation(surface, "none");
    });
    await flushMicrotasks(10);
    expect(node.querySelector('[data-browser-preview-tab="tab-cmd"]')).not.toBeNull();
    act(() => {
      for (const observer of FakeIntersectionObserver.instances) observer.trigger(true);
    });
    await flushMicrotasks(10);
    expect(subscribedTabs().filter((s) => s.targetId === "tab-cmd")).toHaveLength(2);

    // Terminate ONLY memberTwo -> unsubscribes tab-mem-2 while remaining 3 cards keep live stream canvases
    act(() => {
      emitChannel("objective-use:state", {
        browserPreviews: [commodoreSelf, commanderPreview, memberOne, otherCommodore],
      });
    });
    await flushMicrotasks(10);

    expect(node.querySelector('[data-browser-preview-tab="tab-mem-2"]')).toBeNull();
    expect(unsubscribedTabs()).toContain("tab-mem-2");
    expect(node.querySelectorAll("canvas.browser-tab-preview-canvas")).toHaveLength(3);
    expect(framePaths).toHaveLength(0);
  });

  it("unsubscribes old tab immediately, clears previous frame across tab switch, and closes remote-stream socket on end", async () => {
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

    const request = vi.fn((path: string) => {
      if (path === "/api/v1/objective-use") {
        return Promise.resolve(new Response(JSON.stringify({ browserPreviews: [tab1] }), { status: 200 }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    const { managed } = setupManagedDesktop(request);
    const node = mount(
      <ComputerScreenShareProvider managed={managed} connectionId="srv-local">
        <BrowserTabPreviewCard commodoreId={CMD_1} resolveActors={fixtureActors} />
      </ComputerScreenShareProvider>,
    );
    await flushMicrotasks(10);

    act(() => {
      for (const observer of FakeIntersectionObserver.instances) observer.trigger(true);
    });
    await flushMicrotasks(12);

    expect(activeStreamSockets).toHaveLength(1);
    const sock = activeStreamSockets[0]!;
    expect(sock.sentControls).toContainEqual(expect.objectContaining({ type: "subscribe", channel: "browser", targetId: "tab-1", quality: "high" }));
    act(() => {
      sock.pushBrowserFrame("tab-1", 1280, 800, 1);
    });
    await flushMicrotasks(12);
    expect(node.querySelector(".browser-tab-preview-placeholder")).toBeNull();
    expect(node.querySelector("canvas.browser-tab-preview-canvas")).not.toBeNull();

    // Action -> null -> action transitions keep the same status caption mounted without flickering out.
    const enT = getBrowserT("en");
    const statusPill = node.querySelector<HTMLElement>(".fc-share-stack-caption .browser-tab-preview-status");
    expect(statusPill).not.toBeNull();
    expect(statusPill?.dataset.statusTone).toBe("active");
    expect(statusPill?.querySelector(".browser-tab-preview-action")?.textContent).toBe(
      formatBrowserPreviewAction("observe", enT),
    );

    act(() => {
      emitChannel("objective-use:state", { browserPreviews: [{ ...tab1, action: null }] });
    });
    await flushMicrotasks(8);
    expect(node.querySelector(".fc-share-stack-caption .browser-tab-preview-status")).toBe(statusPill);
    expect(statusPill?.dataset.statusTone).toBe("active");
    expect(statusPill?.querySelector(".browser-tab-preview-action")?.textContent).toBe(
      formatBrowserPreviewAction(null, enT),
    );

    act(() => {
      emitChannel("objective-use:state", { browserPreviews: [{ ...tab1, action: "navigate" }] });
    });
    await flushMicrotasks(8);
    expect(node.querySelector(".fc-share-stack-caption .browser-tab-preview-status")).toBe(statusPill);
    expect(statusPill?.dataset.statusTone).toBe("active");
    expect(statusPill?.querySelector(".browser-tab-preview-action")?.textContent).toBe(
      formatBrowserPreviewAction("navigate", enT),
    );

    // Switch to Tab 2 via SSE while Tab 1 is active
    act(() => {
      emitChannel("objective-use:state", { browserPreviews: [tab2] });
    });
    await flushMicrotasks(12);

    // Tab 1 is unsubscribed, waiting placeholder returns until Tab 2 frame arrives, and Tab 2 subscribes at high quality
    expect(node.querySelector(".browser-tab-preview-card")?.getAttribute("aria-label")).toContain("Second Tab");
    expect(node.querySelector(".browser-tab-preview-placeholder")).not.toBeNull();
    expect(sock.sentControls).toContainEqual(expect.objectContaining({ type: "unsubscribe", channel: "browser", targetId: "tab-1" }));
    const activeSock = activeStreamSockets.at(-1)!;
    expect(activeSock.sentControls).toContainEqual(expect.objectContaining({ type: "subscribe", channel: "browser", targetId: "tab-2", quality: "high" }));

    // Late frame for Tab 1 is ignored and never clears Tab 2's waiting state
    act(() => {
      activeSock.pushBrowserFrame("tab-1", 1280, 800, 1);
    });
    await flushMicrotasks(10);
    expect(node.querySelector(".browser-tab-preview-placeholder")).not.toBeNull();

    // End preview -> unsubscribes Tab 2, closes stream socket, and unmounts stack overlay
    act(() => {
      emitChannel("objective-use:state", { browserPreviews: [] });
    });
    await flushMicrotasks(12);

    expect(node.querySelector(".fc-share-stack-overlay")).toBeNull();
    expect(activeSock.readyState).toBe(3);
    expect(request.mock.calls.some(([path]) => path.includes("preview-frame"))).toBe(false);
  });

  it("C1 + V2: auto-promotes handoff card to front, renders clickable handoff caption with countdown/reason/expired state, and dismisses open header popovers on maximize", async () => {
    vi.useFakeTimers();
    const now = Date.now();
    const leadPreview: BrowserChatPreview = {
      ownerId: `commodore:${CMD_1}`,
      participantId: "member-lead",
      actorLabel: "Lead",
      spaceId: `commodore:${CMD_1}`,
      tabId: "tab-lead",
      title: "Docs",
      url: "https://docs.example",
      action: "observe",
    };
    const backPreview: BrowserChatPreview = {
      ownerId: `commodore:${CMD_1}`,
      participantId: "member-handoff",
      actorLabel: "목표 베타",
      spaceId: `commodore:${CMD_1}`,
      tabId: "tab-handoff",
      title: "보안 로그인",
      url: "https://auth.example/login",
      action: "navigate",
    };
    const handoffPreview: BrowserChatPreview = {
      ...backPreview,
      action: "handoff",
      handoffExpiresAt: now + 95_000,
      handoffReason: "2단계 인증 코드 입력",
    };

    const tabSelectBodies: unknown[] = [];
    const request = vi.fn((path: string, init?: RequestInit) => {
      if (path === "/api/v1/objective-use") {
        return Promise.resolve(new Response(JSON.stringify({ browserPreviews: [leadPreview, backPreview] }), { status: 200 }));
      }
      if (path === "/api/v1/browser/objectives/global/tabs" && init?.method === "POST") {
        tabSelectBodies.push(JSON.parse(String(init.body)));
        return Promise.resolve(new Response(JSON.stringify({ selected: true }), { status: 200 }));
      }
      return Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    });

    const { pages, managed } = setupManagedDesktop(request);
    const selectSpaceSpy = vi.spyOn(pages!, "selectSpace");
    const node = mount(
      <ComputerScreenShareProvider managed={managed} connectionId="srv-local">
        <BrowserTabPreviewCard commodoreId={CMD_1} resolveActors={fixtureActors} />
      </ComputerScreenShareProvider>,
    );
    await flushMicrotasks();

    // Initially backPreview is at depth=1 behind leadPreview.
    const anchor = node.querySelector<HTMLElement>(".fc-share-stack-anchor")!;
    const leadCard = node.querySelector<HTMLElement>('[data-browser-preview-tab="tab-lead"]')!;
    const handoffCard = node.querySelector<HTMLElement>('[data-browser-preview-tab="tab-handoff"]')!;
    expect(handoffCard.dataset.depth).toBe("1");

    // Start dragging leadCard; transitioning backPreview to handoff mid-drag must cancel/clean up the drag
    // and promote the urgent card to front (depth=0) without stranding dragging state or inline styles.
    act(() => {
      leadCard.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 7, clientX: 300, clientY: 120 }));
      leadCard.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, button: 0, pointerId: 7, clientX: 250, clientY: 130 }));
    });
    expect(anchor.classList.contains("is-dragging")).toBe(true);
    expect(leadCard.classList.contains("is-dragging")).toBe(true);

    act(() => {
      emitChannel("objective-use:state", { browserPreviews: [leadPreview, handoffPreview] });
    });
    await flushMicrotasks();
    expect(anchor.classList.contains("is-dragging")).toBe(false);
    expect(leadCard.classList.contains("is-dragging")).toBe(false);
    expect(leadCard.style.transform).toBe("");
    expect(handoffCard.classList.contains("is-drag-follower")).toBe(false);
    expect(handoffCard.style.transform).toBe("");
    expect(handoffCard.dataset.depth).toBe("0");
    expect(handoffCard.classList.contains("is-handoff")).toBe(true);

    const pill = node.querySelector<HTMLButtonElement>(".browser-tab-preview-status.is-handoff")!;
    expect(pill).not.toBeNull();
    expect(pill.tagName).toBe("BUTTON");
    expect(pill.textContent).toContain("1:35");
    expect(pill.getAttribute("title")).toContain("2단계 인증 코드 입력");

    // Clicking the handoff pill itself opens the tab via browser-surface (same as ↗ button).
    act(() => {
      pill.click();
    });
    await flushMicrotasks();
    expect(selectSpaceSpy).toHaveBeenCalledWith(expect.anything(), `commodore:${CMD_1}`);
    expect(tabSelectBodies).toEqual([{ action: "select", tabId: "tab-handoff" }]);

    // Advance past expiry -> pill switches to .is-expired + Expired label.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(96_000);
    });
    expect(pill.classList.contains("is-expired")).toBe(true);
    expect(pill.textContent).toContain("Expired");

    // V2 (#6): Maximizing card dispatches outside pointerdown so open header menus (.objectives-menu) dismiss.
    const onDocPointerDown = vi.fn();
    document.addEventListener("pointerdown", onDocPointerDown, true);
    const maxBtn = node.querySelector<HTMLButtonElement>(".browser-tab-preview-maximize")!;
    act(() => {
      maxBtn.click();
    });
    document.removeEventListener("pointerdown", onDocPointerDown, true);
    expect(node.querySelector(".browser-tab-preview-card.is-maximized")).not.toBeNull();
    expect(onDocPointerDown).toHaveBeenCalledTimes(1);
  });

  it("renders independent canvases when two participants share one tab and keeps the surviving card live after either unmounts", async () => {
    const sharedOne: BrowserChatPreview = {
      ownerId: "obj-alpha",
      participantId: "participant-a",
      actorLabel: "Commander",
      spaceId: `commodore:${CMD_1}`,
      tabId: "tab-shared",
      title: "Shared App",
      url: "https://fleet.example/shared",
      action: "observe",
    };
    const sharedTwo: BrowserChatPreview = {
      ownerId: "obj-alpha",
      participantId: "participant-b",
      actorLabel: "Member",
      spaceId: `commodore:${CMD_1}`,
      tabId: "tab-shared",
      title: "Shared App",
      url: "https://fleet.example/shared",
      action: "act",
    };

    const drawCounts = new WeakMap<HTMLCanvasElement, number>();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      return {
        drawImage: vi.fn(() => {
          drawCounts.set(this, (drawCounts.get(this) ?? 0) + 1);
        }),
        clearRect: vi.fn(),
      } as unknown as CanvasRenderingContext2D;
    });

    const request = vi.fn(async (path: string) => {
      if (path === "/api/v1/objective-use") {
        return new Response(JSON.stringify({ browserPreviews: [sharedOne, sharedTwo] }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    const { managed } = setupManagedDesktop(request);
    const node = mount(
      <ComputerScreenShareProvider managed={managed} connectionId="srv-local">
        <BrowserTabPreviewCard commodoreId={CMD_1} resolveActors={fixtureActors} />
      </ComputerScreenShareProvider>,
    );
    await flushMicrotasks(10);

    act(() => {
      for (const observer of FakeIntersectionObserver.instances) observer.trigger(true);
    });
    await flushMicrotasks(12);

    const canvases = Array.from(node.querySelectorAll<HTMLCanvasElement>("canvas.browser-tab-preview-canvas"));
    expect(canvases).toHaveLength(2);
    const [canvasA, canvasB] = canvases as [HTMLCanvasElement, HTMLCanvasElement];

    // Simulate RemoteStreamHub broadcasting a frame to every open viewer socket subscribed to tab-shared.
    act(() => {
      for (const sock of activeStreamSockets) {
        if (sock.readyState === 1) sock.pushBrowserFrame("tab-shared");
      }
    });
    await flushMicrotasks(12);

    expect(drawCounts.get(canvasA) ?? 0).toBeGreaterThan(0);
    expect(drawCounts.get(canvasB) ?? 0).toBeGreaterThan(0);

    // Unmount participant-b; participant-a must keep receiving and painting new frames on its own canvas.
    const drawsABeforeUnmount = drawCounts.get(canvasA) ?? 0;
    act(() => {
      emitChannel("objective-use:state", { browserPreviews: [sharedOne] });
    });
    await flushMicrotasks(12);

    act(() => {
      for (const sock of activeStreamSockets) {
        if (sock.readyState === 1) sock.pushBrowserFrame("tab-shared");
      }
    });
    await flushMicrotasks(12);

    expect(node.querySelectorAll("canvas.browser-tab-preview-canvas")).toHaveLength(1);
    expect(drawCounts.get(canvasA) ?? 0).toBeGreaterThan(drawsABeforeUnmount);
    expect(node.querySelector(".browser-tab-preview-placeholder")).toBeNull();

    // Re-add participant-b, then unmount participant-a (primary session owner); participant-b must stay live.
    act(() => {
      emitChannel("objective-use:state", { browserPreviews: [sharedOne, sharedTwo] });
    });
    await flushMicrotasks(10);
    act(() => {
      for (const observer of FakeIntersectionObserver.instances) observer.trigger(true);
    });
    await flushMicrotasks(12);

    const canvasesRound2 = Array.from(node.querySelectorAll<HTMLCanvasElement>("canvas.browser-tab-preview-canvas"));
    expect(canvasesRound2).toHaveLength(2);
    const canvasB2 = canvasesRound2[1]!;
    act(() => {
      for (const sock of activeStreamSockets) {
        if (sock.readyState === 1) sock.pushBrowserFrame("tab-shared");
      }
    });
    await flushMicrotasks(12);
    const drawsB2BeforeUnmount = drawCounts.get(canvasB2) ?? 0;
    expect(drawsB2BeforeUnmount).toBeGreaterThan(0);

    act(() => {
      emitChannel("objective-use:state", { browserPreviews: [sharedTwo] });
    });
    await flushMicrotasks(12);

    act(() => {
      for (const sock of activeStreamSockets) {
        if (sock.readyState === 1) sock.pushBrowserFrame("tab-shared");
      }
    });
    await flushMicrotasks(12);

    expect(node.querySelectorAll("canvas.browser-tab-preview-canvas")).toHaveLength(1);
    expect(drawCounts.get(canvasB2) ?? 0).toBeGreaterThan(drawsB2BeforeUnmount);
    expect(node.querySelector(".browser-tab-preview-placeholder")).toBeNull();

    // End all previews -> every open socket closes cleanly.
    act(() => {
      emitChannel("objective-use:state", { browserPreviews: [] });
    });
    await flushMicrotasks(12);
    expect(activeStreamSockets.every((sock) => sock.readyState === 3)).toBe(true);
  });

  it("C2: shows previous-tab or chat-only return action after another commodore handoff returns, and hides on manual move or tab close", async () => {
    const tabSelectBodies: Array<Record<string, unknown>> = [];
    const alphaPreview: BrowserChatPreview = {
      ownerId: `commodore:${CMD_1}`,
      participantId: `commodore:${CMD_1}`,
      actorLabel: "Alpha",
      spaceId: `commodore:${CMD_1}`,
      tabId: "tab-alpha-work",
      title: "Example Domain",
      url: "https://example.com/",
      action: "observe",
    };

    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === "/api/v1/objective-use") {
        return new Response(JSON.stringify({ browserPreviews: [alphaPreview] }), { status: 200 });
      }
      if (path.endsWith("/tabs") && init?.method === "POST") {
        tabSelectBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    const { pages, managed } = setupManagedDesktop(request);
    const selectSpaceSpy = vi.spyOn(pages!, "selectSpace");
    const node = mount(
      <ComputerScreenShareProvider managed={managed} connectionId="srv-local">
        <BrowserTabPreviewCard commodoreId={CMD_1} resolveActors={fixtureActors} />
      </ComputerScreenShareProvider>,
    );
    await flushMicrotasks(10);

    // 1. Browser was open on Alpha's example.org (different from Alpha's working tab example.com).
    const surface = resolveActiveBrowserPageSurface()!;
    act(() => {
      openBrowserPane();
      pages!.setPresentation(surface, "attached");
      emitChannel("browser:state", {
        browserId: "global",
        driving: true,
        activeTabId: "tab-alpha-prev",
        spaces: [
          { id: `commodore:${CMD_1}`, label: "Alpha", control: "agent", attention: null },
          {
            id: `commodore:${CMD_2}`,
            label: "Beta",
            control: "user",
            attention: { reason: "Check doc", tabId: "tab-beta", tabTitle: "Example Domain" },
          },
        ],
        tabs: [
          { id: "tab-alpha-work", spaceId: `commodore:${CMD_1}`, title: "Example Domain", url: "https://example.com/" },
          { id: "tab-alpha-prev", spaceId: `commodore:${CMD_1}`, title: "Example Domain", url: "https://example.org/" },
          { id: "tab-beta", spaceId: `commodore:${CMD_2}`, title: "Example Domain", url: "https://beta.example/" },
        ],
      });
    });
    await flushMicrotasks(6);

    // Open Beta's handoff tab, then return control -> no forced switch, return button points to actual previous tab (example.org).
    await act(async () => {
      await openBrowserHandoffTab(`commodore:${CMD_2}`, "tab-beta");
    });
    tabSelectBodies.length = 0;
    selectSpaceSpy.mockClear();

    act(() => {
      emitChannel("browser:state", {
        browserId: "global",
        driving: true,
        activeTabId: "tab-beta",
        spaces: [
          { id: `commodore:${CMD_1}`, label: "Alpha", control: "agent", attention: null },
          { id: `commodore:${CMD_2}`, label: "Beta", control: "agent", attention: null },
        ],
        tabs: [
          { id: "tab-alpha-work", spaceId: `commodore:${CMD_1}`, title: "Example Domain", url: "https://example.com/" },
          { id: "tab-alpha-prev", spaceId: `commodore:${CMD_1}`, title: "Example Domain", url: "https://example.org/" },
          { id: "tab-beta", spaceId: `commodore:${CMD_2}`, title: "Example Domain", url: "https://beta.example/" },
        ],
      });
    });
    await flushMicrotasks(6);

    expect(tabSelectBodies).toHaveLength(0);
    expect(node.querySelector(".fc-share-stack-anchor")?.classList.contains("has-visible-caption")).toBe(true);
    const returnBtn = node.querySelector<HTMLButtonElement>('[data-browser-return-action="tab"]');
    expect(returnBtn).not.toBeNull();
    expect(returnBtn?.dataset.browserReturnTab).toBe("tab-alpha-prev");
    expect(returnBtn?.textContent).toContain("Alpha · example.org");

    // Clicking the return button restores the actual previous tab (not tab-alpha-work) and clears the cue.
    await act(async () => {
      returnBtn!.click();
    });
    await flushMicrotasks(6);
    expect(selectSpaceSpy).toHaveBeenCalledWith(expect.anything(), `commodore:${CMD_1}`);
    expect(tabSelectBodies).toEqual([{ action: "select", tabId: "tab-alpha-prev" }]);
    expect(node.querySelector('[data-browser-return-action]')).toBeNull();

    // 2. If user manually navigates to another tab or the previous tab closes, the cue hides automatically.
    act(() => {
      emitChannel("browser:state", {
        browserId: "global",
        driving: true,
        activeTabId: "tab-alpha-prev",
        spaces: [
          { id: `commodore:${CMD_1}`, label: "Alpha", control: "agent", attention: null },
          {
            id: `commodore:${CMD_2}`,
            label: "Beta",
            control: "user",
            attention: { reason: "Check doc again", tabId: "tab-beta", tabTitle: "Example Domain" },
          },
        ],
        tabs: [
          { id: "tab-alpha-work", spaceId: `commodore:${CMD_1}`, title: "Example Domain", url: "https://example.com/" },
          { id: "tab-alpha-prev", spaceId: `commodore:${CMD_1}`, title: "Example Domain", url: "https://example.org/" },
          { id: "tab-beta", spaceId: `commodore:${CMD_2}`, title: "Example Domain", url: "https://beta.example/" },
        ],
      });
    });
    await act(async () => {
      await openBrowserHandoffTab(`commodore:${CMD_2}`, "tab-beta");
    });
    act(() => {
      emitChannel("browser:state", {
        browserId: "global",
        driving: true,
        activeTabId: "tab-beta",
        spaces: [
          { id: `commodore:${CMD_1}`, label: "Alpha", control: "agent", attention: null },
          { id: `commodore:${CMD_2}`, label: "Beta", control: "agent", attention: null },
        ],
        tabs: [
          { id: "tab-alpha-work", spaceId: `commodore:${CMD_1}`, title: "Example Domain", url: "https://example.com/" },
          { id: "tab-alpha-prev", spaceId: `commodore:${CMD_1}`, title: "Example Domain", url: "https://example.org/" },
          { id: "tab-beta", spaceId: `commodore:${CMD_2}`, title: "Example Domain", url: "https://beta.example/" },
        ],
      });
    });
    expect(node.querySelector('[data-browser-return-action="tab"]')).not.toBeNull();
    // Previous tab closes -> cue hides immediately.
    act(() => {
      emitChannel("browser:state", {
        browserId: "global",
        driving: true,
        activeTabId: "tab-beta",
        spaces: [
          { id: `commodore:${CMD_1}`, label: "Alpha", control: "agent", attention: null },
          { id: `commodore:${CMD_2}`, label: "Beta", control: "agent", attention: null },
        ],
        tabs: [
          { id: "tab-alpha-work", spaceId: `commodore:${CMD_1}`, title: "Example Domain", url: "https://example.com/" },
          { id: "tab-beta", spaceId: `commodore:${CMD_2}`, title: "Example Domain", url: "https://beta.example/" },
        ],
      });
    });
    expect(node.querySelector('[data-browser-return-action]')).toBeNull();

    // 2b. Manual navigation to another tab also hides the return cue.
    act(() => {
      emitChannel("browser:state", {
        browserId: "global",
        driving: true,
        activeTabId: "tab-alpha-work",
        spaces: [
          { id: `commodore:${CMD_1}`, label: "Alpha", control: "agent", attention: null },
          {
            id: `commodore:${CMD_2}`,
            label: "Beta",
            control: "user",
            attention: { reason: "Third check", tabId: "tab-beta", tabTitle: "Example Domain" },
          },
        ],
        tabs: [
          { id: "tab-alpha-work", spaceId: `commodore:${CMD_1}`, title: "Example Domain", url: "https://example.com/" },
          { id: "tab-beta", spaceId: `commodore:${CMD_2}`, title: "Example Domain", url: "https://beta.example/" },
          { id: "tab-other", spaceId: `commodore:${CMD_2}`, title: "Other", url: "https://other.example/" },
        ],
      });
    });
    await act(async () => {
      await openBrowserHandoffTab(`commodore:${CMD_2}`, "tab-beta");
    });
    act(() => {
      emitChannel("browser:state", {
        browserId: "global",
        driving: true,
        activeTabId: "tab-beta",
        spaces: [
          { id: `commodore:${CMD_1}`, label: "Alpha", control: "agent", attention: null },
          { id: `commodore:${CMD_2}`, label: "Beta", control: "agent", attention: null },
        ],
        tabs: [
          { id: "tab-alpha-work", spaceId: `commodore:${CMD_1}`, title: "Example Domain", url: "https://example.com/" },
          { id: "tab-beta", spaceId: `commodore:${CMD_2}`, title: "Example Domain", url: "https://beta.example/" },
          { id: "tab-other", spaceId: `commodore:${CMD_2}`, title: "Other", url: "https://other.example/" },
        ],
      });
    });
    expect(node.querySelector('[data-browser-return-action="tab"]')).not.toBeNull();
    act(() => {
      emitChannel("browser:state", {
        browserId: "global",
        driving: true,
        activeTabId: "tab-other",
        spaces: [
          { id: `commodore:${CMD_1}`, label: "Alpha", control: "agent", attention: null },
          { id: `commodore:${CMD_2}`, label: "Beta", control: "agent", attention: null },
        ],
        tabs: [
          { id: "tab-alpha-work", spaceId: `commodore:${CMD_1}`, title: "Example Domain", url: "https://example.com/" },
          { id: "tab-beta", spaceId: `commodore:${CMD_2}`, title: "Example Domain", url: "https://beta.example/" },
          { id: "tab-other", spaceId: `commodore:${CMD_2}`, title: "Other", url: "https://other.example/" },
        ],
      });
    });
    expect(node.querySelector('[data-browser-return-action]')).toBeNull();

    // 3. When browser was originally closed, returning offers Chat only and closes the pane on click.
    act(() => {
      pages!.setPresentation(surface, "none");
    });
    await flushMicrotasks(4);
    await act(async () => {
      await openBrowserHandoffTab(`commodore:${CMD_2}`, "tab-beta");
    });
    act(() => {
      pages!.setPresentation(surface, "attached");
      emitChannel("browser:state", {
        browserId: "global",
        driving: true,
        activeTabId: "tab-beta",
        spaces: [
          { id: `commodore:${CMD_1}`, label: "Alpha", control: "agent", attention: null },
          { id: `commodore:${CMD_2}`, label: "Beta", control: "agent", attention: null },
        ],
        tabs: [
          { id: "tab-alpha-work", spaceId: `commodore:${CMD_1}`, title: "Example Domain", url: "https://example.com/" },
          { id: "tab-beta", spaceId: `commodore:${CMD_2}`, title: "Example Domain", url: "https://beta.example/" },
        ],
      });
    });
    const chatOnlyBtn = node.querySelector<HTMLButtonElement>('[data-browser-return-action="close"]');
    expect(chatOnlyBtn).not.toBeNull();
    expect(chatOnlyBtn?.textContent).toContain(getBrowserT("en")("terminal.browser.preview.returnChatOnly"));
    await act(async () => {
      chatOnlyBtn!.click();
    });
    expect(node.querySelector('[data-browser-return-action]')).toBeNull();
  });

  it("V2: collapses to browser rail status only when overlapping visible chat content and respects manual expand", async () => {
    const preview: BrowserChatPreview = {
      ownerId: `commodore:${CMD_1}`,
      participantId: `commodore:${CMD_1}`,
      actorLabel: "Alpha",
      spaceId: `commodore:${CMD_1}`,
      tabId: "tab-alpha",
      title: "Example Domain",
      url: "https://example.com/",
      action: "handoff",
      handoffReason: "Confirm sign-in",
      handoffExpiresAt: Date.now() + 90_000,
    };
    const request = vi.fn(async (path: string) => {
      if (path === "/api/v1/objective-use") {
        return new Response(JSON.stringify({ browserPreviews: [preview] }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    const { managed } = setupManagedDesktop(request);
    const railBox: { current: ReturnType<typeof useBrowserPreviewRailState> } = { current: null };
    function RailSpy() {
      railBox.current = useBrowserPreviewRailState();
      return null;
    }

    const rect = (left: number, top: number, right: number, bottom: number): DOMRect => ({
      left, top, right, bottom,
      width: right - left,
      height: bottom - top,
      x: left,
      y: top,
      toJSON: () => ({}),
    });

    let bubbleRect = rect(900, 90, 1180, 140);
    let emptyRect = rect(0, 0, 0, 0);
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("fc-share-stack-footprint")) return rect(950, 60, 1226, 232);
      if (this.classList.contains("group-chat-log")) return rect(260, 0, 1238, 860);
      if (this.classList.contains("group-chat-bubble")) return bubbleRect;
      if (this.classList.contains("group-chat-empty")) return emptyRect;
      return rect(0, 0, 0, 0);
    });

    const node = mount(
      <ComputerScreenShareProvider managed={managed} connectionId="srv-local">
        <div className="objectives-commodore-conversation-chat">
          <BrowserHandoffReturnStrip commodoreId={CMD_1} />
          <div className="objectives-commodore-conversation-log">
            <div className="group-chat-log">
              <div className="group-chat-column">
                <p className="group-chat-empty">No history yet.</p>
                <div className="group-chat-bubble is-human">Compare example.com and example.org.</div>
              </div>
            </div>
          </div>
          <BrowserTabPreviewCard commodoreId={CMD_1} resolveActors={fixtureActors} />
          <RailSpy />
        </div>
      </ComputerScreenShareProvider>,
    );
    await flushMicrotasks(12);

    // Overlapping recent chat bubble -> collapsed out of the chat, preserving handoff intervention cues on the rail state.
    expect(node.querySelector(".browser-tab-preview-card")).toBeNull();
    expect(railBox.current?.collapsed).toBe(true);
    expect(railBox.current?.handoff).toBe(true);
    expect(railBox.current?.handoffSpaceId).toBe(`commodore:${CMD_1}`);
    expect(railBox.current?.railLabel.length).toBeGreaterThan(0);

    // Manual expand overrides overlap collapse and shows the floating preview with a collapse-back button.
    act(() => {
      railBox.current?.expand?.();
    });
    await flushMicrotasks(8);
    expect(node.querySelector(".browser-tab-preview-card")).not.toBeNull();
    expect(railBox.current).toBeNull();
    const collapseBtn = node.querySelector<HTMLButtonElement>(".browser-tab-preview-collapse");
    expect(collapseBtn).not.toBeNull();

    // Collapsing back returns to rail while still overlapping; moving the bubble out of overlap expands automatically.
    act(() => {
      collapseBtn!.click();
    });
    await flushMicrotasks(8);
    expect(node.querySelector(".browser-tab-preview-card")).toBeNull();
    expect(railBox.current?.collapsed).toBe(true);

    bubbleRect = rect(280, 90, 560, 140);
    act(() => {
      for (const observer of FakeResizeObserver.instances) observer.trigger();
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    await flushMicrotasks(8);
    expect(node.querySelector(".browser-tab-preview-card")).not.toBeNull();
    expect(railBox.current).toBeNull();

    // Overlapping empty-state copy also collapses the preview so empty chats don't get clipped.
    emptyRect = rect(700, 110, 990, 134);
    act(() => {
      for (const observer of FakeResizeObserver.instances) observer.trigger();
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    await flushMicrotasks(8);
    expect(node.querySelector(".browser-tab-preview-card")).toBeNull();
    expect(railBox.current?.collapsed).toBe(true);
    const chrome: BrowserChatPreview = { ...preview, source: "chrome", tabId: "session", title: "Chrome", url: "", action: null };
    act(() => emitChannel("objective-use:state", { browserPreviews: [chrome, preview] }));
    expect(railBox.current?.count).toBe(2);
    expect(railBox.current?.handoffTabId).toBe(preview.tabId);
    act(() => emitChannel("objective-use:state", { browserPreviews: [chrome] }));
    expect(railBox.current?.count).toBe(1);
    expect(railBox.current?.handoffTabId).toBeNull();
    expect(request.mock.calls.some(([path]) => path.includes("/chrome/preview"))).toBe(false);
    act(() => emitChannel("objective-use:state", { browserPreviews: [] }));
    expect(railBox.current).toBeNull();
    rectSpy.mockRestore();
  });
});

it("creates a work tab only in the chosen chat’s space and leaves a personal blank tab untouched", async () => {
  const { useLinkOpenChoice } = await import("../../execution/client/agent/link-open.js");
  const { publishBrowserEngine, readBrowserEngineBody } = await import("./browser-engine.js");
  const url = "https://docs.example.com/guide";
  const personal = { id: "personal", spaceId: "default", url: "about:blank" };
  const writes: unknown[] = [];
  setupManagedDesktop(async (path, init) => {
    if (init?.method === "POST") writes.push([path, JSON.parse(String(init.body))]);
    return Response.json({ activeTabId: personal.id, tabs: [personal] });
  });
  publishBrowserEngine(readBrowserEngineBody({ available: true, surfaceMode: "native" })!);
  function Chat() {
    const { choose, card } = useLinkOpenChoice({ language: "en", commodoreId: CMD_2 });
    return <><button onClick={() => choose(url, { x: 80, y: 80 })}>Link</button>{card}</>;
  }
  const node = mount(<Chat />);
  act(() => node.querySelector("button")!.click());
  expect(writes).toEqual([]);
  const choices = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  act(() => choices.find(item => item.textContent?.includes("Open with this Commodore"))!.click());
  await flushMicrotasks();
  expect(writes).toEqual([["/api/v1/browser/objectives/global/tabs", { action: "create", url, spaceId: `commodore:${CMD_2}` }]]);
});

it("keeps composer tab references in the conversation owner’s space as browser state changes", async () => {
  const { useComposerTools } = await import("../../commodore/client/composer-tools.js");
  const { composerToolItems } = await import("../../commodore/client/composer-tool-items.js");
  const { composerT } = await import("../../execution/client/composer-primitives/messages.js");
  const { publishBrowserEngine, readBrowserEngineBody } = await import("./browser-engine.js");
  const docA = { id: "doc-a", spaceId: `commodore:${CMD_1}`, title: "Docs", url: "https://docs.example.com/private?token=secret", displayNumber: 2, favicon: "https://icons.example.com/private" };
  const docB = { ...docA, id: "doc-b", displayNumber: 5, favicon: "javascript:alert(1)" };
  const uniqueHome = { id: "home", spaceId: `commodore:${CMD_1}`, title: "Home", url: "https://docs.example.com/home", displayNumber: 3, favicon: null };
  const urlTabA = { id: "url-a", spaceId: `commodore:${CMD_1}`, title: "https://docs.example.com/secret-a?token=alpha", url: "https://docs.example.com/secret-a?token=alpha", displayNumber: 7, favicon: null };
  const urlTabB = { id: "url-b", spaceId: `commodore:${CMD_1}`, title: "https://docs.example.com/secret-b?token=beta", url: "https://docs.example.com/secret-b?token=beta", displayNumber: 9, favicon: null };
  const blankA = { id: "blank-a", spaceId: `commodore:${CMD_1}`, title: "", url: "about:blank", displayNumber: 10, favicon: null };
  const blankB = { id: "blank-b", spaceId: `commodore:${CMD_1}`, title: "chrome://settings/passwords", url: "chrome://settings/passwords", displayNumber: 11, favicon: null };
  const other = { id: "other", spaceId: `commodore:${CMD_2}`, title: "Home", url: "https://docs.example.com/other", displayNumber: 1, favicon: null };
  const state = {
    browserId: "global",
    available: true,
    activeTabId: docB.id,
    tabs: [docA, other, { ...other, id: "manual", spaceId: "default" }, docB, uniqueHome, urlTabA, urlTabB, blankA, blankB],
  };
  let finishStatus!: (response: Response) => void;
  const pendingStatus = new Promise<Response>((resolve) => { finishStatus = resolve; });
  setupManagedDesktop(async (path) => path.endsWith("/state") ? Response.json(state) : pendingStatus);
  publishBrowserEngine(readBrowserEngineBody(state)!);
  let latestTools: ReturnType<typeof useComposerTools> | null = null;
  function Probe() {
    const tools = useComposerTools(CMD_1, true);
    latestTools = tools;
    return <output title={tools.computer.disabledReason ?? ""}>{JSON.stringify(tools.tabs)}</output>;
  }
  const node = mount(<Probe />);
  await flushMicrotasks();
  const tabs = () => JSON.parse(node.textContent!);
  expect(tabs()).toEqual([
    { id: "doc-b", title: "Docs", domain: "docs.example.com", active: true, disambiguator: 5 },
    { id: "doc-a", title: "Docs", domain: "docs.example.com", active: false, disambiguator: 2, faviconUrl: expect.stringMatching(/^fake-media:\/\/srv-local\/api\/v1\/browser\/objectives\/global\/favicon\?tabId=doc-a/) },
    { id: "home", title: "Home", domain: "docs.example.com", active: false },
    { id: "url-a", title: "docs.example.com", domain: "docs.example.com", active: false, disambiguator: 7 },
    { id: "url-b", title: "docs.example.com", domain: "docs.example.com", active: false, disambiguator: 9 },
    { id: "blank-a", title: "Untitled tab", domain: "", active: false, disambiguator: 10 },
    { id: "blank-b", title: "Untitled tab", domain: "", active: false, disambiguator: 11 },
  ]);
  // No sensitive path, query, or non-http URL leaks into tab projections or deck items.
  expect(node.textContent).not.toMatch(/private|secret|token=|passwords/);
  const pickedInline: Array<{ id: string; label: string }> = [];
  const deckTabs = composerToolItems(latestTools!, composerT("en"), new Set(), false, (ref) => pickedInline.push({ id: ref.id, label: ref.label })).tabs[0]!.items;
  expect(deckTabs.map(({ id, label, value }) => ({ id, label, value }))).toEqual([
    { id: "tab:doc-b", label: "Docs", value: "Current tab · Tab 5" },
    { id: "tab:doc-a", label: "Docs", value: "Tab 2" },
    { id: "tab:home", label: "Home", value: undefined },
    { id: "tab:url-a", label: "docs.example.com", value: "Tab 7" },
    { id: "tab:url-b", label: "docs.example.com", value: "Tab 9" },
    { id: "tab:blank-a", label: "Untitled tab", value: "Tab 10" },
    { id: "tab:blank-b", label: "Untitled tab", value: "Tab 11" },
  ]);
  for (const item of deckTabs) {
    expect([item.label, item.desc, item.value, item.title, item.ariaLabel, item.searchText].join(" ")).not.toMatch(/private|secret|token=|passwords/);
    item.onSelect?.();
  }
  expect(pickedInline).toEqual([
    { id: "doc-b", label: "Docs · Tab 5" },
    { id: "doc-a", label: "Docs · Tab 2" },
    { id: "home", label: "Home" },
    { id: "url-a", label: "docs.example.com · Tab 7" },
    { id: "url-b", label: "docs.example.com · Tab 9" },
    { id: "blank-a", label: "Untitled tab · Tab 10" },
    { id: "blank-b", label: "Untitled tab · Tab 11" },
  ]);

  // Switching active tab moves it first without changing disambiguators; closing a duplicate clears disambiguator on the sole survivor.
  act(() => emitChannel("browser:state", { ...state, activeTabId: docA.id }));
  expect(tabs()[0]).toMatchObject({ id: "doc-a", active: true, disambiguator: 2 });
  act(() => emitChannel("browser:state", { ...state, activeTabId: docB.id, tabs: [other, docB] }));
  expect(tabs()).toEqual([{ id: "doc-b", title: "Docs", domain: "docs.example.com", active: true }]);

  // Legacy projection without displayNumber keeps stable registry numbers across close.
  const leg1 = { id: "leg-1", spaceId: `commodore:${CMD_1}`, title: "Legacy", url: "https://example.com/1", favicon: null };
  const leg2 = { id: "leg-2", spaceId: `commodore:${CMD_1}`, title: "Legacy", url: "https://example.com/2", favicon: null };
  const leg3 = { id: "leg-3", spaceId: `commodore:${CMD_1}`, title: "Legacy", url: "https://example.com/3", favicon: null };
  act(() => emitChannel("browser:state", { ...state, activeTabId: leg2.id, tabs: [leg1, leg2, leg3] }));
  const leg2Num = tabs().find((tab: { id: string }) => tab.id === "leg-2").disambiguator;
  const leg3Num = tabs().find((tab: { id: string }) => tab.id === "leg-3").disambiguator;
  expect(leg2Num).not.toBe(leg3Num);
  act(() => emitChannel("browser:state", { ...state, activeTabId: leg2.id, tabs: [leg2, leg3] }));
  expect(tabs().map((tab: { id: string; disambiguator?: number }) => [tab.id, tab.disambiguator])).toEqual([
    ["leg-2", leg2Num],
    ["leg-3", leg3Num],
  ]);

  act(() => emitChannel("browser:state", { ...state, activeTabId: other.id, tabs: [other] }));
  expect(tabs()).toEqual([]);

  // The second Console has the same IDs, but a different page and different permissions.
  const storage = bindTestStorage();
  cleanups.push(() => storage.unbind());
  const ready = { enabled: true, supported: true, helperAvailable: true, missingPermissions: [], selfCheckFailed: false };
  const connection = createFakeServerConnection({
    id: "srv-next", status: "open",
    onRequest: (path) => Response.json(path.endsWith("/state")
      ? { ...state, tabs: [{ ...docA, title: "New Console" }] }
      : { ...ready, missingPermissions: ["accessibility"] }),
  });
  const server = createServerStore({ connection, screenStorage: storage.storage });
  cleanups.push(() => server.dispose());
  act(() => { cleanups.push(bindActiveServerForTest(server)); });
  await flushMicrotasks();
  finishStatus(Response.json(ready));
  await flushMicrotasks();
  expect(tabs()).toMatchObject([{ title: "New Console", faviconUrl: expect.stringMatching(/^fake-media:\/\/srv-next\//) }]);
  expect(node.querySelector("output")?.title).toContain("Accessibility");
});
