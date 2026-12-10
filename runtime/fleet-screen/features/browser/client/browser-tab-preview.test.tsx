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

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly callback: ResizeObserverCallback;
  disconnected = false;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }
  observe() {}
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

    // Only CMD_1's 4 sessions render as <aside> cards; CMD_2 is isolated
    const cards = Array.from(node.querySelectorAll<HTMLElement>(".browser-tab-preview-card"));
    expect(cards).toHaveLength(4);
    expect(cards.every((card) => card.tagName === "ASIDE")).toBe(true);
    expect(node.querySelector('[data-browser-preview-tab="tab-other"]')).toBeNull();

    // Visible chip name === accessible card & dedicated open-button aria-label actor name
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
      expect(card.querySelector(".browser-tab-preview-open")?.getAttribute("aria-label")).toBe(
        getBrowserT("en")("terminal.browser.preview.openInBrowser", { actor: expected.label, title: expected.title }),
      );
      // H2 A안: no separate footer row; floating status capsule sits inside the stage
      expect(card.querySelector(".browser-tab-preview-footer")).toBeNull();
      expect(card.querySelector(".browser-tab-preview-stage > .browser-tab-preview-status")).not.toBeNull();
    }
    expect(cards[1]!.querySelector(".browser-tab-preview-action")?.textContent).toBe(
      formatBrowserPreviewAction("navigate", getBrowserT("en")),
    );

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

    // Clicking the card body does NOT open the browser; only the dedicated ↗ open button opens its spaceId + tabId
    const mem1Card = node.querySelector('[data-browser-preview-tab="tab-mem-1"]') as HTMLElement;
    act(() => {
      mem1Card.click();
    });
    await flushMicrotasks();
    expect(selectSpaceSpy).not.toHaveBeenCalled();

    act(() => {
      (mem1Card.querySelector(".browser-tab-preview-open") as HTMLButtonElement).click();
    });
    await flushMicrotasks();
    expect(selectSpaceSpy).toHaveBeenCalledWith(expect.anything(), `commodore:${CMD_1}`);
    expect(tabSelectBodies).toEqual([{ action: "select", tabId: "tab-mem-1" }]);

    // H1 A안: pointer drag move, pointer+keyboard resize, and maximize/restore toggle
    const overlay = node.querySelector(".browser-tab-preview") as HTMLElement;
    Object.defineProperty(overlay, "clientWidth", { value: 900, configurable: true });
    Object.defineProperty(overlay, "clientHeight", { value: 700, configurable: true });
    Object.defineProperty(overlay, "offsetWidth", { value: 900, configurable: true });
    Object.defineProperty(overlay, "offsetHeight", { value: 700, configurable: true });
    overlay.getBoundingClientRect = () => new DOMRect(0, 0, 900, 700);
    const mem1Head = mem1Card.querySelector(".fc-share-card-head") as HTMLElement;
    Object.defineProperty(mem1Head, "offsetHeight", { value: 60, configurable: true });
    act(() => {
      for (const observer of FakeResizeObserver.instances) observer.trigger();
    });
    mem1Card.getBoundingClientRect = () => new DOMRect(600, 380, 264, 225);
    Object.defineProperty(mem1Card, "offsetWidth", { value: 264, configurable: true });
    Object.defineProperty(mem1Card, "offsetHeight", { value: 225, configurable: true });

    act(() => {
      mem1Card.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 650, clientY: 400 }));
    });
    act(() => {
      mem1Card.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 500, clientY: 280 }));
    });
    act(() => {
      mem1Card.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 500, clientY: 280 }));
    });
    expect(mem1Card.style.left).toBe("450px");
    expect(mem1Card.style.top).toBe("260px");

    const resizeBtn = mem1Card.querySelector(".browser-tab-preview-resize") as HTMLButtonElement;
    expect(resizeBtn).not.toBeNull();
    // 우하단 사분면에서는 빈 공간 쪽인 좌상단(top-left) 손잡이가 활성화되고, 좌/상 방향키가 우하단을 고정한 채 크기를 키운다.
    expect(resizeBtn.dataset.corner).toBe("top-left");
    const widthBeforeResize = Number.parseInt(mem1Card.style.width, 10);
    const heightBeforeResize = Number.parseInt(mem1Card.style.height, 10);
    const leftBeforeResize = Number.parseInt(mem1Card.style.left, 10);
    const topBeforeResize = Number.parseInt(mem1Card.style.top, 10);
    act(() => {
      resizeBtn.focus();
      resizeBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
      resizeBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    });
    expect(Number.parseInt(mem1Card.style.width, 10)).toBe(widthBeforeResize + 16);
    expect(Number.parseInt(mem1Card.style.height, 10)).toBe(heightBeforeResize + 16);
    expect(Number.parseInt(mem1Card.style.left, 10)).toBe(leftBeforeResize - 16);
    expect(Number.parseInt(mem1Card.style.top, 10)).toBe(topBeforeResize - 16);

    // 좌상단 손잡이 포인터 드래그 역시 우하단 가장자리를 고정한 채 크기를 늘린다.
    mem1Card.getBoundingClientRect = () => new DOMRect(
      leftBeforeResize - 16,
      topBeforeResize - 16,
      widthBeforeResize + 16,
      heightBeforeResize + 16,
    );
    Object.defineProperty(mem1Card, "offsetWidth", { value: widthBeforeResize + 16, configurable: true });
    Object.defineProperty(mem1Card, "offsetHeight", { value: heightBeforeResize + 16, configurable: true });
    act(() => {
      resizeBtn.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: leftBeforeResize - 10, clientY: topBeforeResize - 10 }));
    });
    act(() => {
      mem1Card.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: leftBeforeResize - 40, clientY: topBeforeResize - 30 }));
    });
    act(() => {
      mem1Card.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: leftBeforeResize - 40, clientY: topBeforeResize - 30 }));
    });
    expect(Number.parseInt(mem1Card.style.width, 10)).toBe(widthBeforeResize + 46);
    expect(Number.parseInt(mem1Card.style.height, 10)).toBe(heightBeforeResize + 36);
    expect(Number.parseInt(mem1Card.style.left, 10)).toBe(leftBeforeResize - 46);
    expect(Number.parseInt(mem1Card.style.top, 10)).toBe(topBeforeResize - 36);

    // 연속 키보드 리사이즈 중 여유 공간이 더 넓은 쪽이 바뀌어도 포커스 유지 동안에는 손잡이 모서리가 뒤집히지 않고, blur 시 새 빈 공간 모서리로 갱신된다.
    const widthMid = Number.parseInt(mem1Card.style.width, 10);
    const leftMid = Number.parseInt(mem1Card.style.left, 10);
    const stepsAcrossMidpoint = 16;
    act(() => {
      resizeBtn.focus();
    });
    for (let step = 0; step < stepsAcrossMidpoint; step += 1) {
      act(() => {
        resizeBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
      });
    }
    expect(resizeBtn.dataset.corner).toBe("top-left");
    expect(Number.parseInt(mem1Card.style.width, 10)).toBe(widthMid + 16 * stepsAcrossMidpoint);
    expect(Number.parseInt(mem1Card.style.left, 10)).toBe(leftMid - 16 * stepsAcrossMidpoint);
    act(() => {
      resizeBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(resizeBtn.dataset.corner).toBe("top-left");
    expect(Number.parseInt(mem1Card.style.width, 10)).toBe(widthMid + 16 * (stepsAcrossMidpoint - 1));
    expect(Number.parseInt(mem1Card.style.left, 10)).toBe(leftMid - 16 * (stepsAcrossMidpoint - 1));
    act(() => {
      resizeBtn.blur();
    });
    expect(resizeBtn.dataset.corner).toBe("top-right");

    const maxBtn = mem1Card.querySelector(".browser-tab-preview-maximize") as HTMLButtonElement;
    act(() => {
      maxBtn.click();
    });
    expect(mem1Card.classList.contains("is-maximized")).toBe(true);
    expect(maxBtn.getAttribute("aria-pressed")).toBe("true");
    expect(mem1Card.querySelector(".browser-tab-preview-resize")).toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(mem1Card.classList.contains("is-maximized")).toBe(false);
    expect(mem1Card.querySelector(".browser-tab-preview-resize")).not.toBeNull();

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

    // Action -> null -> action transitions keep the same status pill mounted without flickering out.
    const enT = getBrowserT("en");
    const statusPill = node.querySelector<HTMLElement>(".browser-tab-preview-stage > .browser-tab-preview-status");
    expect(statusPill).not.toBeNull();
    expect(statusPill?.dataset.statusTone).toBe("active");
    expect(statusPill?.querySelector(".browser-tab-preview-action")?.textContent).toBe(
      formatBrowserPreviewAction("observe", enT),
    );

    act(() => {
      emitChannel("objective-use:state", { browserPreviews: [{ ...tab1, action: null }] });
    });
    await flushMicrotasks(8);
    expect(node.querySelector(".browser-tab-preview-stage > .browser-tab-preview-status")).toBe(statusPill);
    expect(statusPill?.dataset.statusTone).toBe("active");
    expect(statusPill?.querySelector(".browser-tab-preview-action")?.textContent).toBe(
      formatBrowserPreviewAction(null, enT),
    );

    act(() => {
      emitChannel("objective-use:state", { browserPreviews: [{ ...tab1, action: "navigate" }] });
    });
    await flushMicrotasks(8);
    expect(node.querySelector(".browser-tab-preview-stage > .browser-tab-preview-status")).toBe(statusPill);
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
    expect(node.querySelector(".browser-tab-preview-title")?.textContent).toBe("Second Tab");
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

    // End preview -> unsubscribes Tab 2, closes stream socket, and unmounts card
    act(() => {
      emitChannel("objective-use:state", { browserPreviews: [] });
    });
    await flushMicrotasks(12);

    expect(node.querySelector(".browser-tab-preview")).toBeNull();
    expect(activeSock.readyState).toBe(3);
    expect(request.mock.calls.some(([path]) => path.includes("preview-frame"))).toBe(false);
  });

  it("C1 + V2: renders clickable handoff pill with countdown/reason/expired state and dismisses open header popovers on maximize", async () => {
    vi.useFakeTimers();
    const now = Date.now();
    const handoffPreview: BrowserChatPreview = {
      ownerId: `commodore:${CMD_1}`,
      participantId: "member-handoff",
      actorLabel: "목표 베타",
      spaceId: `commodore:${CMD_1}`,
      tabId: "tab-handoff",
      title: "보안 로그인",
      url: "https://auth.example/login",
      action: "handoff",
      handoffExpiresAt: now + 95_000,
      handoffReason: "2단계 인증 코드 입력",
    };

    const tabSelectBodies: unknown[] = [];
    const request = vi.fn((path: string, init?: RequestInit) => {
      if (path === "/api/v1/objective-use") {
        return Promise.resolve(new Response(JSON.stringify({ browserPreviews: [handoffPreview] }), { status: 200 }));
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
});
