// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServerStore } from "../core/client/src/runtime/server-store.js";
import { CompanionFlow } from "../core/client/src/app/companion-flow.js";
import { useConsoleChatBindings } from "../core/client/src/app/console-chat-bindings.js";
import { openAdmiralConversation } from "../features/admiral/client/admiral-state.js";
import { FeatureRegistryProvider, partialFeatureRegistry } from "../core/client/src/integration/feature-registry-context.js";
import { bindActiveServerForTest, bindTestStorage, createFakeServerConnection, type BoundTestStorage } from "../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";
import {
  bindFlowWindow, isCommandBoardOpen, leaveCommandBoard, openCommandBoard, getCommandBoardState, readCommandBoardColumn, readGoalDraft, saveGoalDraft, setCommandBoardSearchQuery, showSentGoal, takeSentGoal, toggleCommandBoard, toggleCommandBoardCommodoreFilter,
} from "../features/workspace/client/command-board/command-board-store.js";
import { leaveWorldForFlow, returnToWorldFromFlow } from "../core/client/src/app/flow-world-return.js";
import { enterTheWorld, getWorldStoreSnapshot, resolveWorldForegroundContext } from "../features/the-world/client/world-store.js";
import { setActiveObjective } from "../core/client/src/integration/store.js";
import type { ObjectiveRecord } from "../core/client/src/integration/types.js";
import { publishConversationSubject } from "../features/workspace/client/conversation/conversation-slots.js";
import { closeConversationSurface, getConversationSurface, openConversationSurface } from "../features/workspace/client/conversation/conversation-surface-store.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let storage: BoundTestStorage;
let server: ServerStore;
let connection: ReturnType<typeof createFakeServerConnection>;
const cleanups: (() => void)[] = [];

beforeEach(() => {
  storage = bindTestStorage();
  connection = createFakeServerConnection({ id: "srv-flow-window" });
  server = createServerStore({ connection, screenStorage: storage.storage });
  cleanups.push(bindActiveServerForTest(server), () => server.dispose());
});

afterEach(() => {
  closeConversationSurface();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  storage.unbind();
});

async function mountHost({ visible = true, sendInPage }: { visible?: boolean; sendInPage?: () => void } = {}) {
  const send = vi.fn();
  const registry = partialFeatureRegistry({
    theWorld: {
      getContext: () => resolveWorldForegroundContext(getWorldStoreSnapshot().lifecycle),
    } as never,
  });
  function Host() {
    useConsoleChatBindings(server, send, "chat", visible, sendInPage);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  cleanups.push(() => { act(() => root.unmount()); });
  await act(async () => { root.render(<FeatureRegistryProvider value={registry}><Host /></FeatureRegistryProvider>); });
  return send;
}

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

  it("reveals the same chat for Admiral requests and opens Flow only on a reachable server", async () => {
    const send = await mountHost();
    openConversationSurface("commodore", { commodoreId: "c-moved" }, server);
    expect(openAdmiralConversation({ openMode: "ask" })).toBe(true);
    expect(getConversationSurface()).toBeNull();
    expect(send).toHaveBeenCalledWith({ type: "chat", mode: "ask" });
    connection.status.set("closed");
    expect(toggleCommandBoard(server)).toBe(false);
    connection.status.set("open");
    expect(openCommandBoard({ commodoreId: "c-moved" }, server)).toBe(true);
    expect(getCommandBoardState(server).selectedCommodores.has("c-moved")).toBe(true);
    expect(openAdmiralConversation()).toBe(true);
    expect(isCommandBoardOpen(server)).toBe(false);
  });

  it("restores the previous center conversation and its target when leaving Flow", async () => {
    await mountHost({ visible: false });
    const params = { commodoreId: "c-prev", seq: 42 };
    openConversationSurface("commodore", params, server);
    expect(toggleCommandBoard(server)).toBe(true);
    expect(getConversationSurface(server)).toBeNull();
    leaveCommandBoard();
    expect(isCommandBoardOpen(server)).toBe(false);
    expect(getConversationSurface(server)).toMatchObject({ surfaceId: "commodore", params });
  });

  it("leaves slash and Escape to the foreground while Flow is hidden", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    cleanups.push(() => vi.unstubAllGlobals());
    openCommandBoard(undefined, server);
    const root = createRoot(document.createElement("div"));
    cleanups.push(() => { act(() => root.unmount()); });
    const onLeave = vi.fn();
    const navigation = { openCommodore: vi.fn(), openObjective: vi.fn(), openArchive: vi.fn() };
    const show = (shown: boolean) => act(() => root.render(<CompanionFlow navigation={navigation} shown={shown} onLeave={onLeave} />));
    show(true);
    show(false);
    const slash = new KeyboardEvent("keydown", { key: "/", cancelable: true });
    act(() => { window.dispatchEvent(slash); });
    expect(slash.defaultPrevented).toBe(false);
    expect(getCommandBoardState(server).searchOpen).toBe(false);
    act(() => { setCommandBoardSearchQuery("keep", server); });
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })); });
    expect(getCommandBoardState(server).searchQuery).toBe("keep");
    expect(onLeave).not.toHaveBeenCalled();
  });

  it("opens the planning deck over The World without hiding it or moving the window", async () => {
    const sendInPage = vi.fn();
    const send = await mountHost({ sendInPage });
    enterTheWorld({ reducedMotion: true });
    expect(openAdmiralConversation({ openMode: "deck" })).toBe(true);
    expect(sendInPage).toHaveBeenCalledWith({ type: "planning", on: true });
    expect(send).not.toHaveBeenCalled();
    expect(resolveWorldForegroundContext(getWorldStoreSnapshot().lifecycle)).toBe("world");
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

  it("returns to The World when its in-place Flow closes", async () => {
    await mountHost();
    setActiveObjective("obj-seen");
    publishConversationSubject({ id: "obj-seen" } as ObjectiveRecord);
    cleanups.push(() => publishConversationSubject(null));
    enterTheWorld({ reducedMotion: true });
    expect(toggleCommandBoard(server)).toBe(true);
    publishConversationSubject(null);
    expect([isCommandBoardOpen(server), getWorldStoreSnapshot().lifecycle]).toEqual([true, "suspended"]);
    expect(toggleCommandBoard(server)).toBe(true);
    expect([isCommandBoardOpen(server), getWorldStoreSnapshot().lifecycle]).toEqual([false, "diving"]);
  });
});
