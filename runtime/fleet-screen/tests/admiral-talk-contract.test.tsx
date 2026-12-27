// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdmiralTalk, AdmiralTalkEvent } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import { ADMIRAL_TALK_CONTRACT, admiralTalkContractView } from "@fleet-console/protocol/features/workspace/shared/admiral-talk-contract";

import type { CompanionOverlayStageProps } from "../features/companion/client/companion-overlay-stage.js";
import type { TheWorldClient } from "../features/the-world/client/index.js";
import type { WorldAdmiralScreenSpot, WorldAdmiralSpotReading } from "../features/the-world/client/world-store.js";
import type { WorldForegroundContext } from "../features/the-world/shared/world-types.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** 3D와 대화 화면은 그리지 않고, 콘솔의 연결부가 그 둘에게 준 것만 잡아 둔다. */
const given = vi.hoisted(() => ({
  stage: null as null | Pick<CompanionOverlayStageProps, "talk" | "callbacks" | "visible" | "onDeck">,
  deck: null as null | ((event: AdmiralTalkEvent) => void),
  deckOnGone: null as null | (() => void),
  deckArea: null as null | { readonly width: number; readonly height: number },
  deckAnchor: null as null | { readonly x: number; readonly y: number; readonly actorSize?: number },
  chat: null as null | { readonly talk: AdmiralTalk; readonly onTalk: (event: AdmiralTalkEvent) => void },
}));
vi.mock("../features/companion/client/companion-overlay-stage.js", () => ({
  CompanionOverlayStage: (props: CompanionOverlayStageProps) => { given.stage = props; return <button type="button" data-testid="admiral" />; },
}));
vi.mock("../core/client/src/app/companion-admiral.js", () => ({
  CompanionAdmiralChat: (props: NonNullable<typeof given.chat>) => { given.chat = props; return <textarea data-testid="input" />; },
}));
vi.mock("../features/admiral/client/deck/admiral-deck.js", () => ({
  AdmiralDeck: ({ open, area, anchor, onTalk, onGone }: {
    readonly open: boolean;
    readonly area: { readonly width: number; readonly height: number };
    readonly anchor: { readonly x: number; readonly y: number; readonly actorSize?: number } | null;
    readonly onTalk: (event: AdmiralTalkEvent) => void;
    readonly onGone: () => void;
  }) => {
    given.deck = onTalk;
    given.deckOnGone = onGone;
    given.deckArea = area;
    given.deckAnchor = anchor;
    return open ? <section data-testid="admiral-deck" /> : null;
  },
}));
vi.mock("../core/client/src/app/console-admiral-still.js", () => ({ canDrawAdmiral3d: () => true, StillAdmiral: () => null }));
vi.mock("@fleet-console/ui/console-area", async (original) => ({
  ...await original<object>(),
  useConsoleAreaRect: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
}));

const { default: ConsoleAdmiralLayer } = await import("../core/client/src/app/console-admiral-layer.js");
const { createAdmiralTalkStore } = await import("../core/client/src/app/companion-chat-target.js");
const { createFakeScreenSlots, createFakeServerConnection } = await import("../core/client/src/runtime/fake-slots.js");
const { createServerStoreRegistry } = await import("../core/client/src/runtime/server-store.js");
const { createActiveServerController } = await import("../core/client/src/runtime/server-bucket.js");
const { createScreenStorage } = await import("../core/client/src/runtime/screen-storage.js");
const { bindScreenRuntimeHost } = await import("../core/client/src/runtime/screen-runtime.js");
const { ScreenRuntimeProvider } = await import("../core/client/src/runtime/screen-context.js");
const { FeatureRegistryProvider } = await import("../core/client/src/integration/feature-registry-context.js");
import type { FeatureRegistry } from "../core/client/src/integration/feature-registry-context.js";

const PLACE = { connectionId: "home", anchor: { x: 1300, y: 760, actorSize: 45 } };
const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

/** 콘솔의 진짜 연결부를, 제독과 대화 화면과 사람이 하는 대로 부른다. */
async function consoleHost() {
  const home = createFakeServerConnection({ id: "home", kind: "home", label: "Console", status: "open", access: "full" });
  const { slots } = createFakeScreenSlots({ connections: [home], home, preferred: "home" });
  const storage = createScreenStorage({ backend: slots.shell.storage });
  cleanups.push(bindScreenRuntimeHost({ slots, storage }));
  const servers = createServerStoreRegistry({ connections: slots.connections, screenStorage: storage });
  const serverAccess = createActiveServerController(servers);
  const store = createAdmiralTalkStore({ hidden: false });
  const element = document.body.appendChild(document.createElement("div"));
  const outside = document.body.appendChild(document.createElement("main"));
  const root: Root = createRoot(element);
  const render = () => act(async () => {
    root.render(
      <ScreenRuntimeProvider value={{ slots, storage, servers, serverAccess }}>
        <ConsoleAdmiralLayer server={servers.get("home")!} store={store} ui={store.get()} />
      </ScreenRuntimeProvider>,
    );
  });
  await render();
  cleanups.push(() => { act(() => root.unmount()); element.remove(); outside.remove(); });
  return {
    async does(event: AdmiralTalkEvent) {
      await act(async () => {
        if (event.type === "outside") outside.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        else if (event.type === "close" && store.get().form === "chat") element.querySelector<HTMLButtonElement>(".companion-chat-close")!.click();
        // 대화 화면이 알리는 일과 제독이 알리는 일은 들어오는 문이 다르다.
        else if (store.get().form === "deck" && (event.type === "close" || event.type === "launched" || event.type === "press" || event.type === "toggle-chat")) given.deck?.(event);
        else if ((event.type === "sent" || event.type === "shown" || event.type === "planning") && store.get().form !== "away") given.chat?.onTalk(event);
        else given.stage?.callbacks?.onTalk?.(event, PLACE);
      });
      await render();
    },
    talk: () => given.stage!.talk,
    isShown: () => element.querySelector('[data-testid="console-admiral-popover"]:not([data-quick-closing]), [data-testid="admiral-deck"]') !== null,
  };
}

describe("Admiral talk contract in the Console", () => {
  it.each(ADMIRAL_TALK_CONTRACT)("$name", async ({ steps }) => {
    const host = await consoleHost();
    const seen = [];
    for (const { does } of steps) {
      await host.does(does);
      seen.push({ does, view: admiralTalkContractView(host.talk()), window: host.isShown() });
    }
    expect(seen).toEqual(steps.map(({ does, ...view }) => ({ does, view, window: view.shows !== "away" })));
  });
});

describe("Single-Admiral handoff with The World", () => {
  function createFakeWorld(initialSpot: WorldAdmiralScreenSpot | null = { x: 640, y: 460, size: 110 }) {
    let context: WorldForegroundContext = "console";
    let spot: WorldAdmiralScreenSpot | null = initialSpot;
    let lastSpot: WorldAdmiralScreenSpot | null = initialSpot;
    let handoffHidden = false;
    const listeners = new Set<() => void>();
    const openCommandRoom = vi.fn();
    const client = {
      getContext: () => context,
      subscribeContext: (fn: () => void) => {
        listeners.add(fn);
        return () => { listeners.delete(fn); };
      },
      readAdmiralScreenSpot: (): WorldAdmiralSpotReading => ({ spot, sceneHidden: false }),
      getLastAdmiralScreenSpot: () => lastSpot,
      setAdmiralHandoffHidden: (hidden: boolean) => { handoffHidden = hidden; },
      openAdmiralCommandRoom: openCommandRoom,
      focusCommodore: vi.fn(),
      focusObjective: vi.fn(),
      openTaskforce: vi.fn(),
    } as unknown as TheWorldClient;
    return {
      client,
      openCommandRoom,
      isWorldHidden: () => handoffHidden,
      setSpot: (next: WorldAdmiralScreenSpot | null) => {
        spot = next;
        if (next) lastSpot = next;
      },
      setContext: (next: WorldForegroundContext) => {
        context = next;
        for (const fn of [...listeners]) fn();
      },
    };
  }

  async function worldHost(options?: { readonly hidden?: boolean; readonly reducedMotion?: boolean; readonly spot?: WorldAdmiralScreenSpot | null; readonly worldOnly?: boolean }) {
    if (typeof globalThis.ResizeObserver === "undefined") {
      const originalResizeObserver = globalThis.ResizeObserver;
      globalThis.ResizeObserver = class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      } as unknown as typeof ResizeObserver;
      cleanups.push(() => { globalThis.ResizeObserver = originalResizeObserver; });
    }
    if (options?.reducedMotion) {
      const originalMatchMedia = window.matchMedia;
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("prefers-reduced-motion"),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      })) as unknown as typeof window.matchMedia;
      cleanups.push(() => { window.matchMedia = originalMatchMedia; });
    }
    const home = createFakeServerConnection({ id: "home", kind: "home", label: "Console", status: "open", access: "full" });
    const { slots } = createFakeScreenSlots({ connections: [home], home, preferred: "home" });
    const storage = createScreenStorage({ backend: slots.shell.storage });
    cleanups.push(bindScreenRuntimeHost({ slots, storage }));
    const servers = createServerStoreRegistry({ connections: slots.connections, screenStorage: storage });
    const serverAccess = createActiveServerController(servers);
    const store = createAdmiralTalkStore({ hidden: options?.hidden === true });
    const world = createFakeWorld(options?.spot);
    const registry = { theWorld: world.client } as unknown as FeatureRegistry;
    const element = document.body.appendChild(document.createElement("div"));
    const root: Root = createRoot(element);
    const render = () => act(async () => {
      root.render(
        <ScreenRuntimeProvider value={{ slots, storage, servers, serverAccess }}>
          <FeatureRegistryProvider value={registry}>
            <ConsoleAdmiralLayer server={servers.get("home")!} store={store} ui={store.get()} worldOnly={options?.worldOnly === true} />
          </FeatureRegistryProvider>
        </ScreenRuntimeProvider>,
      );
    });
    await render();
    cleanups.push(() => { act(() => root.unmount()); element.remove(); });
    return {
      world,
      store,
      element,
      render,
      hopPhase: () => element.querySelector<HTMLElement>('[data-testid="console-admiral-hop"]')?.dataset.hopPhase ?? null,
    };
  }

  it("hands off cleanly on enter/exit under reduced motion, closes floating chat, and hides World Admiral while deck is open", async () => {
    const host = await worldHost({ reducedMotion: true });
    expect(given.stage?.visible).toBe(true);
    expect(host.world.isWorldHidden()).toBe(false);

    // Open floating chat on Console, then enter The World: chat closes and only World Admiral remains.
    await act(async () => { host.store.send({ type: "chat" }); });
    await host.render();
    expect(host.store.get().form).toBe("chat");

    await act(async () => { host.world.setContext("world"); });
    await host.render();
    expect(host.store.get().form).toBe("away");
    expect(host.hopPhase()).toBe("world");
    expect(given.stage?.visible).toBe(false);
    expect(host.world.isWorldHidden()).toBe(false);

    // Opening AdmiralDeck inside The World hides World Admiral until the deck folds away.
    await act(async () => { host.store.send({ type: "planning", on: true }); });
    await host.render();
    expect(host.world.isWorldHidden()).toBe(true);
    expect(given.stage?.visible).toBe(false);

    // Choosing Chat from Deck inside The World routes to World Command Room instead of floating popover.
    await act(async () => { given.deck?.({ type: "toggle-chat" }); });
    await host.render();
    expect(host.world.openCommandRoom).toHaveBeenCalledTimes(1);
    expect(host.store.get().form).toBe("away");

    await act(async () => { given.deckOnGone?.(); });
    await host.render();
    expect(host.world.isWorldHidden()).toBe(false);

    // Exiting returns to Console floating Admiral.
    await act(async () => { host.world.setContext("console"); });
    await host.render();
    expect(host.hopPhase()).toBe("console");
    expect(given.stage?.visible).toBe(true);
    expect(host.world.isWorldHidden()).toBe(false);
  });

  it("never hops or reveals a snoozed floating Admiral across enter and exit", async () => {
    const host = await worldHost({ hidden: true });
    expect(given.stage?.visible).toBe(false);

    await act(async () => { host.world.setContext("world"); });
    await host.render();
    expect(host.hopPhase()).toBe("world");
    expect(given.stage?.visible).toBe(false);
    expect(host.world.isWorldHidden()).toBe(false);

    await act(async () => { host.world.setContext("console"); });
    await host.render();
    expect(host.hopPhase()).toBe("console");
    expect(given.stage?.visible).toBe(false);
  });

  it("keeps an empty layer mounted in worldOnly mode so World deck anchors to World Admiral and avoids the district panel", async () => {
    given.stage = null;
    given.deckArea = null;
    given.deckAnchor = null;
    const host = await worldHost({ worldOnly: true, spot: { x: 640, y: 460, size: 110 } });

    // Empty .console-admiral-layer is mounted even before opening the deck, with no floating stage or hop actor.
    const layer = host.element.querySelector<HTMLElement>(".console-admiral-layer");
    expect(layer).not.toBeNull();
    expect(layer!.childElementCount).toBe(0);
    expect(given.stage).toBeNull();
    expect(host.hopPhase()).toBeNull();
    expect(host.world.isWorldHidden()).toBe(false);

    // Give the layer a real console-area origin rect and enter The World with an open district card.
    layer!.getBoundingClientRect = () => ({
      left: 40, top: 20, right: 1480, bottom: 920, width: 1440, height: 900, x: 40, y: 20, toJSON: () => ({}),
    });
    const districtCard = document.createElement("aside");
    districtCard.className = "the-world-district-card";
    districtCard.getBoundingClientRect = () => ({
      left: 1080, top: 60, right: 1468, bottom: 760, width: 388, height: 700, x: 1080, y: 60, toJSON: () => ({}),
    });
    host.element.appendChild(districtCard);

    await act(async () => { host.world.setContext("world"); });
    await host.render();
    expect(host.world.isWorldHidden()).toBe(false);

    // Open AdmiralDeck inside The World: anchor must reflect World Admiral spot (relative to layer origin)
    // and area.width must clamp to districtLeft (1080 - 40 = 1040).
    await act(async () => { host.store.send({ type: "planning", on: true }); });
    await host.render();
    expect(host.world.isWorldHidden()).toBe(true);
    expect(given.deckAnchor).toEqual({
      x: 600,
      y: Math.round(460 - 20 - 64 * 0.42),
      actorSize: 64,
    });
    expect(given.deckArea).toMatchObject({ width: 1040 });

    // Folding the deck restores World Admiral and returns the layer to empty while keeping it mounted.
    await act(async () => { given.deck?.({ type: "close" }); });
    await host.render();
    await act(async () => { given.deckOnGone?.(); });
    await host.render();
    expect(host.world.isWorldHidden()).toBe(false);
    expect(host.element.querySelector(".console-admiral-layer")?.childElementCount).toBe(0);
    districtCard.remove();
  });

  it("holds the floating Admiral until the hop avatar paints and settles two frames, and cleans up on cancel or open", async () => {
    const rafQueue: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    let nextRafId = 1;
    const rafMap = new Map<number, FrameRequestCallback>();
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafMap.set(id, cb);
      rafQueue.push(cb);
      return id;
    }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = ((id: number) => {
      rafMap.delete(id);
    }) as typeof window.cancelAnimationFrame;
    cleanups.push(() => {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
    });
    const flushOneRaf = async (now = 16) => {
      const pending = [...rafMap.entries()];
      rafMap.clear();
      rafQueue.length = 0;
      await act(async () => {
        for (const [, cb] of pending) cb(now);
      });
    };

    const worldStore = await import("../features/the-world/client/world-store.js");
    worldStore.unloadTheWorld();
    const host = await worldHost({ spot: null });
    const hopEl = () => host.element.querySelector<HTMLElement>('[data-testid="console-admiral-hop"]')!;

    // 1. Entering while hop avatar has not painted keeps floating Console Admiral visible.
    await act(async () => { host.world.setContext("world"); });
    await host.render();
    expect(host.hopPhase()).toBe("to-world");
    expect(hopEl().dataset.waitingPaint).toBe("true");
    expect(given.stage?.visible).toBe(true);
    expect(host.world.isWorldHidden()).toBe(true);

    // 2. Canceling while still waiting for paint immediately returns to console without jumping.
    await act(async () => { host.world.setContext("console"); });
    await host.render();
    expect(host.hopPhase()).toBe("console");
    expect(hopEl().dataset.waitingPaint).toBeUndefined();
    expect(given.stage?.visible).toBe(true);

    // 3. Re-entering: once hop avatar paints, wait 1 settle frame + 2 DRAWN_DELAY_FRAMES before hiding Console Admiral.
    await act(async () => { host.world.setContext("world"); });
    await host.render();
    const avatarHost = hopEl().querySelector<HTMLElement>("[data-admiral-avatar]")!;
    const canvas = hopEl().querySelector<HTMLCanvasElement>("canvas")!;
    canvas.width = 130;
    canvas.height = 130;
    avatarHost.dataset.starFrames = "1";

    await flushOneRaf(32); // poll detects paint -> schedules 1 settle frame
    expect(hopEl().dataset.waitingPaint).toBe("true");
    expect(given.stage?.visible).toBe(true);

    await flushOneRaf(48); // settle frame done -> reveals hopEl, starts 2 DRAWN_DELAY_FRAMES
    expect(hopEl().dataset.waitingPaint).toBeUndefined();
    expect(given.stage?.visible).toBe(true);

    await flushOneRaf(64); // DRAWN_DELAY_FRAMES frame 1 -> still holding floating Admiral
    expect(given.stage?.visible).toBe(true);

    await flushOneRaf(80); // DRAWN_DELAY_FRAMES frame 2 -> hides floating Admiral and starts hop
    await host.render();
    expect(given.stage?.visible).toBe(false);
    expect(host.hopPhase()).toBe("to-world");

    // 4. Reset to console, re-enter unpainted, and let world open -> settles cleanly to "world" with single Admiral.
    await act(async () => { host.world.setContext("console"); });
    await host.render();
    await act(async () => { host.world.setContext("world"); });
    await host.render();
    expect(given.stage?.visible).toBe(true);

    await act(async () => {
      worldStore.enterTheWorld({ reducedMotion: true });
      worldStore.cancelWorldEntryVeil();
    });
    await host.render();
    expect(host.hopPhase()).toBe("world");
    expect(given.stage?.visible).toBe(false);
    expect(host.world.isWorldHidden()).toBe(false);
    worldStore.unloadTheWorld();
  });
});

describe("CompanionChatHop calm hidden-window handoff", () => {
  it("waits for visibility and target paint before sending onDrawn, and omits onDrawn if still hidden at timeout", async () => {
    const { CompanionChatHop } = await import("../core/client/src/app/companion-chat-hop.js");
    vi.useFakeTimers();
    const rafQueue: Array<FrameRequestCallback> = [];
    const origRaf = window.requestAnimationFrame;
    const origCaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => { rafQueue.push(cb); return rafQueue.length; }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = (() => undefined) as typeof window.cancelAnimationFrame;
    let hidden = true;
    const origHidden = Object.getOwnPropertyDescriptor(document, "hidden");
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    const origReduce = document.documentElement.dataset.reduceMotion;
    document.documentElement.dataset.reduceMotion = "on";
    const flushRafs = (rounds: number) => {
      for (let i = 0; i < rounds; i += 1) {
        const batch = rafQueue.splice(0);
        for (const cb of batch) cb(performance.now());
      }
    };
    const shell = document.body.appendChild(document.createElement("div"));
    const header = shell.appendChild(document.createElement("div"));
    header.setAttribute("data-testid", "admiral-header-avatar");
    header.setAttribute("data-star-frames", "1");
    header.getBoundingClientRect = () => ({ left: 200, top: 20, width: 80, height: 80, right: 280, bottom: 100, x: 200, y: 20, toJSON: () => ({}) });
    const host = document.body.appendChild(document.createElement("div"));
    const root: Root = createRoot(host);
    const shellRef = { current: shell };
    const onDrawn = vi.fn();
    const onLanded = vi.fn();
    try {
      // 1. 숨긴 채 calm(lightMotion) 열기: 보이기 전에는 onDrawn/onLanded를 보내지 않는다.
      await act(async () => {
        root.render(
          <CompanionChatHop
            shellRef={shellRef}
            request={{ phase: "open", seq: 1, anchor: { x: 400, y: 400, actorSize: 48 } }}
            admiralFace={{ state: "idle", size: 80 }}
            onDrawn={onDrawn}
            onLanded={onLanded}
          />,
        );
      });
      expect(onDrawn).not.toHaveBeenCalled();
      expect(onLanded).not.toHaveBeenCalled();

      // 창이 보이고 도착 아바타가 첫 장을 그린 뒤 한 프레임이 지나면 onDrawn과 onLanded를 함께 보낸다.
      hidden = false;
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        flushRafs(5);
      });
      expect(onDrawn).toHaveBeenCalledTimes(1);
      expect(onLanded).toHaveBeenCalledTimes(1);

      // 2. 끝내 숨어 있으면 시간 초과 시 onDrawn 없이 onLanded로 끝내 바탕화면 제독을 유지한다.
      onDrawn.mockClear();
      onLanded.mockClear();
      hidden = true;
      await act(async () => {
        root.render(
          <CompanionChatHop
            shellRef={shellRef}
            request={{ phase: "open", seq: 2, anchor: { x: 400, y: 400, actorSize: 48 } }}
            admiralFace={{ state: "idle", size: 80 }}
            onDrawn={onDrawn}
            onLanded={onLanded}
          />,
        );
      });
      await act(async () => { vi.advanceTimersByTime(1000); });
      expect(onDrawn).not.toHaveBeenCalled();
      expect(onLanded).toHaveBeenCalledTimes(1);

      // 3. 3D 불가(jsdom 폴백) + 모션 활성: prewarmAdmiral3D가 안전히 무시되고 폴백 아바타가 onDrawn 약속을 기다린 뒤 출발·착지한다.
      const { prewarmAdmiral3D } = await import("../features/admiral/client/admiral-3d-renderer.js");
      expect(() => prewarmAdmiral3D()).not.toThrow();
      delete document.documentElement.dataset.reduceMotion;
      hidden = false;
      onDrawn.mockClear();
      onLanded.mockClear();
      let resolveLowered: (() => void) | null = null;
      onDrawn.mockImplementation(() => new Promise<void>((resolve) => { resolveLowered = resolve; }));
      await act(async () => {
        root.render(
          <CompanionChatHop
            shellRef={shellRef}
            request={{ phase: "open", seq: 3, anchor: { x: 400, y: 400, actorSize: 48 } }}
            admiralFace={{ state: "idle", size: 80 }}
            onDrawn={onDrawn}
            onLanded={onLanded}
          />,
        );
      });
      await act(async () => {
        vi.advanceTimersByTime(32);
        flushRafs(6);
      });
      expect(onDrawn).toHaveBeenCalledTimes(1);
      expect(onLanded).not.toHaveBeenCalled();
      await act(async () => {
        resolveLowered?.();
        await Promise.resolve();
        for (let step = 0; step < 30; step += 1) {
          vi.advanceTimersByTime(32);
          flushRafs(2);
        }
      });
      expect(onLanded).toHaveBeenCalledTimes(1);

      // 4. 앉을 자리가 끝내 없는 창(연결 끊김 등): 대기 중 바탕화면 제독을 내리지 않고, 나중에 자리가 생기면 비로소 출발한다.
      header.remove();
      onDrawn.mockReset();
      onLanded.mockClear();
      await act(async () => {
        root.render(
          <CompanionChatHop
            shellRef={shellRef}
            request={{ phase: "open", seq: 4, anchor: { x: 400, y: 400, actorSize: 48 } }}
            admiralFace={{ state: "idle", size: 80 }}
            onDrawn={onDrawn}
            onLanded={onLanded}
          />,
        );
      });
      await act(async () => {
        for (let step = 0; step < 150; step += 1) {
          vi.advanceTimersByTime(16);
          flushRafs(1);
        }
      });
      expect(onDrawn).not.toHaveBeenCalled();
      expect(onLanded).not.toHaveBeenCalled();

      // 연결이 돌아와 상단 아바타가 나타나면 대기하던 이동이 출발해 착지한다.
      shell.appendChild(header);
      await act(async () => {
        for (let step = 0; step < 40; step += 1) {
          vi.advanceTimersByTime(32);
          flushRafs(2);
        }
      });
      expect(onDrawn).toHaveBeenCalledTimes(1);
      expect(onLanded).toHaveBeenCalledTimes(1);

      // 5. 여닫은 뒤 창이 줄어든 상태에서 다시 열어도 앞 비행의 transform이 남아 화면 밖으로 밀리지 않는다.
      const onGone = vi.fn();
      await act(async () => {
        root.render(
          <CompanionChatHop
            shellRef={shellRef}
            request={{ phase: "idle", seq: 4, anchor: { x: 900, y: 400, actorSize: 48 } }}
            admiralFace={{ state: "idle", size: 80 }}
            onDrawn={onDrawn}
            onLanded={onLanded}
            onGone={onGone}
          />,
        );
      });
      await act(async () => {
        root.render(
          <CompanionChatHop
            shellRef={shellRef}
            request={{ phase: "close", seq: 5, anchor: { x: 900, y: 400, actorSize: 48 } }}
            admiralFace={{ state: "idle", size: 80 }}
            onDrawn={onDrawn}
            onLanded={onLanded}
            onGone={onGone}
          />,
        );
      });
      await act(async () => {
        for (let step = 0; step < 30; step += 1) {
          vi.advanceTimersByTime(32);
          flushRafs(2);
        }
      });
      expect(onGone).toHaveBeenCalledTimes(1);
      await act(async () => {
        root.render(
          <CompanionChatHop
            shellRef={shellRef}
            request={{ phase: "idle", seq: 5, anchor: { x: 900, y: 400, actorSize: 48 } }}
            admiralFace={{ state: "idle", size: 80 }}
            onDrawn={onDrawn}
            onLanded={onLanded}
            onGone={onGone}
          />,
        );
      });
      await act(async () => {
        root.render(
          <CompanionChatHop
            shellRef={shellRef}
            request={{ phase: "open", seq: 6, anchor: { x: 200, y: 400, actorSize: 48 } }}
            admiralFace={{ state: "idle", size: 80 }}
            onDrawn={onDrawn}
            onLanded={onLanded}
            onGone={onGone}
          />,
        );
      });
      const hopActor = host.querySelector<HTMLElement>('[data-testid="companion-chat-hop-actor"]')!;
      expect(Number.parseFloat(hopActor.style.left) + 56).toBeCloseTo(200, 0);
      expect(Number(/translate\(([-\d.]+)px/.exec(hopActor.style.transform)?.[1] ?? 0)).toBeCloseTo(0, 1);
    } finally {
      act(() => root.unmount());
      shell.remove();
      host.remove();
      if (origReduce === undefined) delete document.documentElement.dataset.reduceMotion;
      else document.documentElement.dataset.reduceMotion = origReduce;
      if (origHidden) Object.defineProperty(document, "hidden", origHidden);
      else delete (document as { hidden?: boolean }).hidden;
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCaf;
      vi.useRealTimers();
    }
  });
});
