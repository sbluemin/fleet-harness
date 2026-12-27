// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServerStore } from "../core/client/src/runtime/server-store.js";
import type { ConsoleAdmiralUi } from "../core/client/src/app/console-admiral-layer.js";
import type ConsoleFlowDoor from "../core/client/src/app/console-flow-door.js";

const live = vi.hoisted(() => ({
  server: null as unknown,
  storage: null as unknown,
  slots: null as unknown,
  admiral: false,
  ui: null as unknown,
  door: null as typeof ConsoleFlowDoor | null,
}));
vi.mock("../core/client/src/runtime/screen-context.js", async (load) => ({
  ...await load<object>(),
  useOptionalActiveServerStore: () => live.server,
  useScreenStorage: () => live.storage,
  useOptionalScreenSlots: () => live.slots,
}));
vi.mock("../features/settings/client/global-settings-store.js", async (load) => ({
  ...await load<object>(), useGlobalSettingsStore: () => ({ state: { experiments: { admiral: live.admiral } } }),
}));
vi.mock("../core/client/src/app/console-flow-door.js", () => ({
  default: (props: ComponentProps<typeof ConsoleFlowDoor>) => { live.ui = props.ui; return <i data-door={props.ui.form}>{live.door ? <live.door {...props} /> : null}</i>; },
}));
vi.mock("../core/client/src/app/console-admiral-popover.js", () => ({ ConsoleAdmiralPopover: () => null }));

import { ConsoleAdmiralHost } from "../core/client/src/app/console-admiral.js";
import { FeatureRegistryProvider, partialFeatureRegistry } from "../core/client/src/integration/feature-registry-context.js";
import { bindActiveServerForTest, bindTestStorage, createFakeServerConnection, createFakeSlotValue, type BoundTestStorage } from "../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";
import {
  bindFlowWindow, isCommandBoardOpen, openCommandBoard, getCommandBoardState, readCommandBoardColumn, readGoalDraft, saveGoalDraft, showSentGoal, takeSentGoal, toggleCommandBoard, toggleCommandBoardCommodoreFilter,
} from "../features/workspace/client/command-board/command-board-store.js";
import { leaveWorldForFlow, returnToWorldFromFlow } from "../core/client/src/app/flow-world-return.js";
import { enterTheWorld, getWorldStoreSnapshot } from "../features/the-world/client/world-store.js";
import { setActiveObjective } from "../core/client/src/integration/store.js";
import type { ObjectiveRecord } from "../core/client/src/integration/types.js";
import { publishConversationSubject } from "../features/workspace/client/conversation/conversation-slots.js";
import { closeConversationSurface, openConversationSurface } from "../features/workspace/client/conversation/conversation-surface-store.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let storage: BoundTestStorage;
let server: ServerStore;
let connection: ReturnType<typeof createFakeServerConnection>;
const cleanups: (() => void)[] = [];

beforeEach(() => {
  storage = bindTestStorage();
  connection = createFakeServerConnection({ id: "srv-flow-window" });
  server = createServerStore({ connection, screenStorage: storage.storage });
  live.server = server;
  live.storage = storage.storage;
  cleanups.push(bindActiveServerForTest(server), () => server.dispose());
});

afterEach(() => {
  live.door = null;
  live.slots = null;
  live.admiral = false;
  closeConversationSurface();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  storage.unbind();
});

async function mountHost(): Promise<HTMLElement> {
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  cleanups.push(() => { act(() => root.unmount()); node.remove(); });
  await act(async () => { root.render(<ConsoleAdmiralHost />); });
  await vi.waitFor(async () => { await act(async () => undefined); expect(node.querySelector("[data-door]")).not.toBeNull(); });
  return node;
}
const form = (node: HTMLElement) => node.querySelector<HTMLElement>("[data-door]")?.dataset.door ?? null;

describe("Flow in the chat window", () => {
  it("does not open while its window cannot be shown", () => {
    let shows = 0;
    let ready = false;
    cleanups.push(bindFlowWindow({ canShow: () => ready, isShown: () => false, show: () => { shows += 1; }, close: () => undefined }));
    expect(openCommandBoard(undefined, server)).toBe(false);
    expect(toggleCommandBoard(server)).toBe(false);
    expect([isCommandBoardOpen(server), shows]).toEqual([false, 0]);
    ready = true;
    expect(toggleCommandBoard(server)).toBe(true);
    expect([isCommandBoardOpen(server), shows]).toEqual([true, 1]);
  });

  it("keeps the two new-goal drafts apart and drops blank ones", () => {
    saveGoalDraft("create", { commodoreId: "a", intent: "run", text: "한글 초안" }, server);
    saveGoalDraft("add", { commodoreId: "b", intent: null, text: "다른 글" }, server);
    expect(readGoalDraft("create", server)).toEqual({ commodoreId: "a", intent: "run", text: "한글 초안" });
    saveGoalDraft("add", { commodoreId: "b", intent: null, text: "  " }, server);
    expect(readGoalDraft("add", server)).toBeNull();
    expect(readGoalDraft("create", server)?.commodoreId).toBe("a");
  });

  it("returns from a sent goal to the column it lands in, past a filter that would hide it", () => {
    toggleCommandBoardCommodoreFilter("a", server);
    showSentGoal({ commodoreId: "b", receipt: undefined, text: "보낸 목표", intent: "run" }, server);
    expect([isCommandBoardOpen(server), readCommandBoardColumn(server), getCommandBoardState(server).selectedCommodores.size]).toEqual([true, "active", 0]);
    expect(takeSentGoal(server)?.text).toBe("보낸 목표");
    expect(takeSentGoal(server)).toBeNull();
  });

  it("withdraws when the server cannot be reached and returns to the same Flow", async () => {
    const node = await mountHost();
    act(() => { openCommandBoard(undefined, server); });
    expect(form(node)).toBe("chat");
    act(() => connection.status.set("reconnecting"));
    expect(form(node)).toBe("chat");
    act(() => connection.status.set("closed"));
    expect(form(node)).toBeNull();
    expect(toggleCommandBoard(server)).toBe(false);
    await act(async () => connection.status.set("open"));
    expect([form(node), isCommandBoardOpen(server)]).toEqual(["chat", true]);

    // 목표를 보다가 창을 눌러 활성 목표가 풀린 채 끊겨도 같은 화면이다.
    act(() => { setActiveObjective("obj-seen"); publishConversationSubject({ id: "obj-seen" } as ObjectiveRecord); });
    cleanups.push(() => publishConversationSubject(null));
    act(() => { setActiveObjective(null); connection.status.set("closed"); });
    act(() => setActiveObjective("obj-seen"));
    await act(async () => connection.status.set("open"));
    expect([form(node), isCommandBoardOpen(server)]).toEqual(["chat", true]);
  });

  it("stays away after a reconnect when the person moved to another screen", async () => {
    const node = await mountHost();
    act(() => { openCommandBoard(undefined, server); });
    act(() => connection.status.set("closed"));
    act(() => { openConversationSurface("commodore", { commodoreId: "c-moved" }, server); });
    await act(async () => connection.status.set("open"));
    expect([form(node), isCommandBoardOpen(server)]).toEqual(["away", false]);
  });

  it("returns to The World when Flow opened there closes, unless the person moved on", () => {
    enterTheWorld({ reducedMotion: true });
    leaveWorldForFlow();
    expect(getWorldStoreSnapshot().lifecycle).toBe("suspended");
    returnToWorldFromFlow();
    expect(getWorldStoreSnapshot().lifecycle).toBe("diving");

    // 창을 누르면 활성 목표가 잠깐 풀렸다 돌아온다. 가운데 칸은 그대로라 옮긴 것이 아니다.
    publishConversationSubject({ id: "obj-seen" } as ObjectiveRecord);
    cleanups.push(() => publishConversationSubject(null));
    setActiveObjective("obj-seen");
    leaveWorldForFlow();
    setActiveObjective(null);
    setActiveObjective("obj-seen");
    returnToWorldFromFlow();
    expect(getWorldStoreSnapshot().lifecycle).toBe("diving");

    leaveWorldForFlow();
    publishConversationSubject({ id: "obj-moved" } as ObjectiveRecord);
    publishConversationSubject({ id: "obj-seen" } as ObjectiveRecord);
    returnToWorldFromFlow();
    expect(getWorldStoreSnapshot().lifecycle).toBe("suspended");

    enterTheWorld({ reducedMotion: true });
    leaveWorldForFlow();
    openConversationSurface("commodore", { commodoreId: "c-moved" }, server);
    returnToWorldFromFlow();
    expect(getWorldStoreSnapshot().lifecycle).toBe("suspended");
    returnToWorldFromFlow();
    expect(getWorldStoreSnapshot().lifecycle).toBe("suspended");
  });

  it("puts Flow away and returns to The World when the shortcut closes it on a server without an Admiral", async () => {
    live.door = (await vi.importActual<{ default: typeof ConsoleFlowDoor }>("../core/client/src/app/console-flow-door.js")).default;
    const node = await mountHost();
    enterTheWorld({ reducedMotion: true });
    await act(async () => { leaveWorldForFlow(); toggleCommandBoard(server); });
    expect([form(node), isCommandBoardOpen(server)]).toEqual(["chat", true]);
    await act(async () => { toggleCommandBoard(server); });
    expect([form(node), isCommandBoardOpen(server), getWorldStoreSnapshot().lifecycle]).toEqual(["away", false, "diving"]);
  });

  it("routes Flow to the always-on Desktop companion for the viewed server and returns to The World on close or open failure", async () => {
    live.admiral = true;
    const flowOpen = createFakeSlotValue(false);
    const flowClosedListeners = new Set<() => void>();
    let openFlowResult = { ok: true };
    const openFlow = vi.fn(async () => openFlowResult);
    const closeFlow = vi.fn();
    live.slots = {
      shell: {
        companion: {
          alwaysOn: true,
          flowOpen,
          openFlow,
          closeFlow,
          onFlowClosed: (listener: () => void) => {
            flowClosedListeners.add(listener);
            return () => { flowClosedListeners.delete(listener); };
          },
        },
      },
    };
    const node = document.createElement("div");
    document.body.append(node);
    const root = createRoot(node);
    cleanups.push(() => { act(() => root.unmount()); node.remove(); });
    await act(async () => { root.render(<ConsoleAdmiralHost />); });

    // Opening Flow from The World forwards the viewed server's connectionId, and companion close returns to The World.
    enterTheWorld({ reducedMotion: true });
    await act(async () => {
      leaveWorldForFlow();
      openCommandBoard({ commodoreId: "comm-world" }, server);
      await Promise.resolve();
    });
    expect(openFlow).toHaveBeenCalledWith(expect.objectContaining({ connectionId: "srv-flow-window", commodoreId: "comm-world" }));
    expect(getWorldStoreSnapshot().lifecycle).toBe("suspended");
    act(() => {
      flowOpen.set(true);
      for (const listener of flowClosedListeners) listener();
    });
    expect(isCommandBoardOpen(server)).toBe(false);
    expect(getWorldStoreSnapshot().lifecycle).toBe("diving");

    // If the companion window fails to open Flow, return to The World immediately.
    openFlowResult = { ok: false };
    await act(async () => {
      leaveWorldForFlow();
      openCommandBoard(undefined, server);
      await Promise.resolve();
    });
    expect(isCommandBoardOpen(server)).toBe(false);
    expect(getWorldStoreSnapshot().lifecycle).toBe("diving");
  });

  it("waits for The World to paint out before revealing the overlay or opening Flow, and never stalls if World re-enters, hides, or unmounts", async () => {
    live.admiral = true;
    const rafQueue: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = ((id: number) => {
      if (id > 0 && id <= rafQueue.length) rafQueue[id - 1] = () => undefined;
    }) as typeof window.cancelAnimationFrame;
    const flushFrame = () => {
      const batch = rafQueue.splice(0, rafQueue.length);
      for (const cb of batch) cb(performance.now());
    };
    let hidden = false;
    const origHidden = Object.getOwnPropertyDescriptor(document, "hidden");
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    cleanups.push(() => {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
      if (origHidden) Object.defineProperty(document, "hidden", origHidden);
      else delete (document as unknown as { hidden?: boolean }).hidden;
    });

    let worldContext: "console" | "world" = "world";
    const worldListeners = new Set<() => void>();
    const setWorldContext = (next: "console" | "world") => {
      worldContext = next;
      for (const l of worldListeners) l();
    };
    const registry = partialFeatureRegistry({
      theWorld: {
        getContext: () => worldContext,
        subscribeContext: (l: () => void) => {
          worldListeners.add(l);
          return () => { worldListeners.delete(l); };
        },
        openAdmiralCommandRoom: vi.fn(),
        setAdmiralHandoffHidden: vi.fn(),
        readAdmiralScreenSpot: () => ({ spot: null, sceneHidden: false }),
        getLastAdmiralScreenSpot: () => null,
      } as never,
    });

    const flowOpen = createFakeSlotValue(false);
    const flowConnectionId = createFakeSlotValue<string | null>(null);
    const setWorldVisible = vi.fn();
    const openFlow = vi.fn(async () => ({ ok: true }));
    const closeFlow = vi.fn();
    live.slots = {
      shell: {
        companion: {
          alwaysOn: true,
          flowOpen,
          flowConnectionId,
          setWorldVisible,
          openFlow,
          closeFlow,
        },
      },
    };

    const worldDom = document.createElement("div");
    worldDom.className = "the-world-root";
    document.body.append(worldDom);
    cleanups.push(() => worldDom.remove());

    const node = document.createElement("div");
    document.body.append(node);
    const root = createRoot(node);
    cleanups.push(() => { act(() => root.unmount()); node.remove(); });

    await act(async () => {
      root.render(
        <FeatureRegistryProvider value={registry}>
          <ConsoleAdmiralHost />
        </FeatureRegistryProvider>,
      );
    });
    expect(setWorldVisible).toHaveBeenLastCalledWith(true, true);
    setWorldVisible.mockClear();

    // 1) World -> Flow: while .the-world-root is still visible in DOM, neither setWorldVisible(false) nor openFlow fires.
    enterTheWorld({ reducedMotion: true });
    act(() => { openCommandBoard({ commodoreId: "comm-1" }, server); });
    // Real theWorld.getContext() becomes "console" synchronously when leaveWorldForFlow() suspends the world,
    // while React has not yet painted .the-world-root.is-suspended.
    act(() => { setWorldContext("console"); });
    expect(openFlow).not.toHaveBeenCalled();
    expect(setWorldVisible).not.toHaveBeenCalledWith(false, false);

    // Even after 1 frame while World DOM is still visible, overlay stays hidden.
    act(() => { flushFrame(); });
    expect(openFlow).not.toHaveBeenCalled();

    // Once React marks .the-world-root.is-suspended AND 2 paint frames pass, overlay + openFlow fire cleanly.
    worldDom.classList.add("is-suspended");
    act(() => { flushFrame(); });
    expect(openFlow).not.toHaveBeenCalled();
    act(() => { flushFrame(); });
    expect(openFlow).not.toHaveBeenCalled();
    await act(async () => { flushFrame(); await Promise.resolve(); });
    expect(setWorldVisible).toHaveBeenCalledWith(false, false);
    expect(openFlow).toHaveBeenCalledWith(expect.objectContaining({ connectionId: "srv-flow-window", commodoreId: "comm-1" }));

    // 2) Exiting World -> re-entering before paint completes cancels pending reveal.
    setWorldVisible.mockClear();
    worldDom.classList.remove("is-suspended");
    act(() => { setWorldContext("world"); });
    expect(setWorldVisible).toHaveBeenLastCalledWith(true, true);
    setWorldVisible.mockClear();
    worldDom.classList.add("is-suspended");
    act(() => { setWorldContext("console"); });
    expect(setWorldVisible).not.toHaveBeenCalled();
    act(() => { flushFrame(); });
    expect(setWorldVisible).not.toHaveBeenCalled();
    // Re-enter World before second frame -> cancels reveal and keeps overlay hidden.
    worldDom.classList.remove("is-suspended");
    act(() => { setWorldContext("world"); });
    act(() => { flushFrame(); flushFrame(); });
    expect(setWorldVisible).not.toHaveBeenCalledWith(false, false);

    // 3) Window becomes hidden (rAF paused) while waiting for World exit paint -> immediately reveals overlay.
    setWorldVisible.mockClear();
    worldDom.classList.add("is-suspended");
    act(() => { setWorldContext("console"); });
    expect(setWorldVisible).not.toHaveBeenCalled();
    hidden = true;
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(setWorldVisible).toHaveBeenCalledWith(false, false);
    hidden = false;

    // 4) Codex P2 #2: Flow open on another server ("other-srv") does not hijack toggleCommandBoard on current server.
    openFlow.mockClear();
    closeFlow.mockClear();
    flowOpen.set(true);
    flowConnectionId.set("other-srv");
    await act(async () => {
      toggleCommandBoard(server);
      await Promise.resolve();
    });
    expect(closeFlow).not.toHaveBeenCalled();
    expect(openFlow).toHaveBeenCalledWith(expect.objectContaining({ connectionId: "srv-flow-window" }));

    // When Flow IS open for the current server, toggleCommandBoard closes it.
    openFlow.mockClear();
    flowConnectionId.set("srv-flow-window");
    act(() => { toggleCommandBoard(server); });
    expect(closeFlow).toHaveBeenCalledTimes(1);
    expect(openFlow).not.toHaveBeenCalled();
  });
});
