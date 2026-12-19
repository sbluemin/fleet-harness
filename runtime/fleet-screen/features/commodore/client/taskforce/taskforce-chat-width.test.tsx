// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaskforceLedgerEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { AgentConversation } from "../../../execution/client/agent/chat/agent-conversation.js";
import { connectCommodoreConversation } from "../commodore-conversation-nav.js";
import { isCurrentObjectivePanelDrawerLayout, isObjectivePanelVisible, readObjectivePanelState, resetObjectivePanelStore } from "../commodore-objective-panel-store.js";
import { installCommodoreState } from "../commodore-state.js";
import type { GlobalSettingsState } from "../../../../core/client/src/integration/types.js";
import { bindActiveServerForTest, bindScreenSlotsForTest, bindTestStorage, createFakeScreenSlots, createFakeServerConnection } from "../../../../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { hydrateGlobalSettings } from "../../../settings/client/global-settings-store.js";
import type { ConversationSurfaceContext } from "../../../workspace/shared/conversation-surfaces.js";
import type { CommodoreClientDeps } from "../deps.js";
import { installTaskforces } from "./state.js";
import { connectTaskforceRoundtable, TaskforceBody, taskforceConversationSurface } from "./taskforce.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];
let root: Root | null = null;
let mountNode: HTMLDivElement | null = null;

function makeSettings(commodoreChatWidth: GlobalSettingsState["commodoreChatWidth"]): GlobalSettingsState {
  return {
    consolePortMode: "dynamic",
    consoleStaticPort: null,
    seenFeatureTours: [],
    experiments: { theWorld: false },
    theme: "dark",
    language: "ko",
    sideBarDoubleClickOpen: false,
    lightMotion: false,
    avatarFuzz: 0.5,
    sidebarCommanderAvatar: true,
    commodoreChatWidth,
    lowerUnfocusedFrameRate: true,
    taskforceBubbleColor: false,
    uiFont: null,
  } as unknown as GlobalSettingsState;
}

function setupHarness(initialWidth: GlobalSettingsState["commodoreChatWidth"] = "full", entries: TaskforceLedgerEntry[] = []) {
  let settings = makeSettings(initialWidth);
  const testStorage = bindTestStorage();
  cleanups.push(() => testStorage.unbind());

  const conn = createFakeServerConnection({
    id: "srv-tf-width",
    kind: "home",
    status: "open",
    onRequest: (path, init) => {
      if (path === "/api/v1/settings/global" && init?.method === "PUT") {
        const patch = JSON.parse(String(init.body ?? "{}")) as Partial<GlobalSettingsState>;
        settings = { ...settings, ...patch };
        return Response.json({ state: settings });
      }
      if (path === "/api/v1/settings/global") return Response.json(settings);
      return Response.json({});
    },
  });
  const server = createServerStore({ connection: conn, screenStorage: testStorage.storage });
  cleanups.push(() => server.dispose());
  cleanups.push(bindActiveServerForTest(server));
  const fakeSlots = createFakeScreenSlots();
  cleanups.push(bindScreenSlotsForTest(fakeSlots.slots));
  const deps = {
    api: {
      fetch: async () => Response.json({
        taskforce: { id: "tf-1", name: "TF", topic: "", members: entries.flatMap(({ speaker }) => speaker.kind === "commodore" ? [speaker.commodoreId] : []), chain: { count: 0, limit: 5, paused: false } },
        entries,
        hasMore: false,
      }),
    },
    consoleEvents: { subscribe: () => () => {} },
    experiments: { read: () => ({}), subscribe: () => () => {} },
    consoleState: { subscribe: () => () => {} },
    chat: { Conversation: AgentConversation },
  } as unknown as CommodoreClientDeps;
  cleanups.push(installTaskforces(deps));
  hydrateGlobalSettings(settings);

  mountNode = document.createElement("div");
  document.body.append(mountNode);
  root = createRoot(mountNode);
  return {
    deps,
    getSettings: () => settings,
  };
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  mountNode?.remove();
  mountNode = null;
  while (cleanups.length > 0) cleanups.pop()?.();
});

it("opens a reply tag in the reporting Commodore's objective panel without rerouting board actions", async () => {
  const first = "11111111-1111-4111-8111-111111111111";
  const owner = "22222222-2222-4222-8222-222222222222";
  const { deps } = setupHarness("full", [
    { seq: 1, at: 1, speaker: { kind: "commodore", commodoreId: first }, mentions: [], text: "", actions: [{ kind: "add", objectiveId: "other", title: "Other" }] },
    {
      seq: 2,
      at: 2,
      speaker: { kind: "commodore", commodoreId: owner },
      mentions: [],
      text: "Ready",
      actions: [
        { kind: "edit", objectiveId: "goal", title: "Goal" },
        { kind: "complete", objectiveId: "done-goal", title: "Done Goal" },
        { kind: "add", objectiveId: "removed-goal", title: "Removed Goal" },
        { kind: "unknown_kind", objectiveId: "mention-goal", title: "Mention Goal" },
      ],
    },
    {
      seq: 3,
      at: 3,
      replyTo: 2,
      speaker: { kind: "commodore", commodoreId: owner },
      mentions: [],
      text: "",
      actions: [
        { kind: "steer", objectiveId: "goal", title: "Goal" },
        { kind: "remove", objectiveId: "removed-goal", title: "Removed Goal" },
      ],
    },
  ]);
  cleanups.push(installCommodoreState(deps), resetObjectivePanelStore);
  const open = vi.fn(() => true);
  cleanups.push(connectCommodoreConversation({ isActive: () => true, open, close: () => {}, current: () => null, subscribe: () => () => {} }));
  const onOpenBoardAction = vi.fn();
  await act(async () => {
    root!.render(createElement(TaskforceBody, { id: "tf-1", language: "ko", onOpenBoardAction }));
  });
  act(() => mountNode!.querySelector<HTMLButtonElement>("button.group-chat-board")!.click());
  expect(onOpenBoardAction).toHaveBeenCalledWith(first, "other");
  expect(open).not.toHaveBeenCalled();

  // TF 응답 관련목표가 사령관 1:1과 동일한 대표 동작 1줄("목표명 · 동작")과 2단 색 클래스를 사용한다.
  const goalButtons = [...mountNode!.querySelectorAll<HTMLButtonElement>("button.group-chat-goal-item")];
  expect(goalButtons.map((btn) => ({
    label: btn.querySelector(".group-chat-goal-label")?.textContent,
    state: btn.getAttribute("data-goal-state"),
    stateText: btn.querySelector(".group-chat-goal-state")?.textContent?.trim(),
    active: btn.querySelector(".group-chat-goal-state")?.classList.contains("is-state-active") ?? false,
  }))).toEqual([
    { label: "Goal", state: "steer", stateText: "· 스티어링", active: true },
    { label: "Done Goal", state: "complete", stateText: "· 완료", active: false },
    { label: "Mention Goal", state: null, stateText: undefined, active: false },
  ]);

  act(() => goalButtons[0]!.click());
  expect(onOpenBoardAction).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith("commodore", expect.objectContaining({ commodoreId: owner }));
  expect(isObjectivePanelVisible(owner, false, isCurrentObjectivePanelDrawerLayout())).toBe(true);
  expect(readObjectivePanelState(owner).expandedObjectiveId).toBe("goal");
});

describe("taskforce chat width", () => {
  it("controls shared commodoreChatWidth from the main Console TF composer", async () => {
    const { getSettings } = setupHarness("full");
    const ctx: ConversationSurfaceContext = {
      params: { taskforceId: "tf-1" },
      language: "ko",
      theme: "dark",
      close: () => {},
    };

    await act(async () => {
      root!.render(
        createElement(
          "div",
          null,
          createElement("div", { className: "test-actions" }, taskforceConversationSurface.actions?.(ctx)),
          createElement("div", { className: "test-body" }, taskforceConversationSurface.render(ctx)),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const conv = mountNode!.querySelector<HTMLElement>(".taskforce-conversation");
    expect(mountNode!.querySelector(".test-actions .commodore-chat-width")).toBeNull();
    const widthBtn = conv!.querySelector<HTMLButtonElement>(".objectives-commodore-composer-actions .commodore-chat-width");
    expect(conv).not.toBeNull();
    expect(conv!.getAttribute("data-chat-width")).toBe("full");
    expect(widthBtn).not.toBeNull();
    expect(widthBtn!.getAttribute("data-width")).toBe("full");
    expect(mountNode!.querySelector(".objectives-commodore-clear-wrap, .objectives-commodore-clear-composer")).toBeNull();

    // 글리프를 누르면 full -> narrow -> full 2단으로 순환하며 기기 설정과 TF 본문 data-chat-width가 함께 바뀐다(adaptive 제거).
    await act(async () => {
      widthBtn!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(getSettings().commodoreChatWidth).toBe("narrow");
    expect(conv!.getAttribute("data-chat-width")).toBe("narrow");
    expect(widthBtn!.getAttribute("data-width")).toBe("narrow");

    await act(async () => {
      widthBtn!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(getSettings().commodoreChatWidth).toBe("full");
    expect(conv!.getAttribute("data-chat-width")).toBe("full");
    expect(widthBtn!.getAttribute("data-width")).toBe("full");
  });

  it("omits data-chat-width when TaskforceBody is rendered directly (e.g. The World drawer)", async () => {
    setupHarness("narrow");

    await act(async () => {
      root!.render(createElement(TaskforceBody, { id: "tf-1", language: "ko" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const conv = mountNode!.querySelector<HTMLElement>(".taskforce-conversation");
    expect(conv).not.toBeNull();
    expect(conv!.hasAttribute("data-chat-width")).toBe(false);
    expect(conv!.querySelector(".fc-composer-capsule")).not.toBeNull();
    expect(conv!.querySelector(".commodore-chat-width")).toBeNull();
  });

  it("shows and triggers the Roundtable continuation action only when The World roundtable port is enabled", async () => {
    setupHarness("full");
    let enabled = false;
    const listeners = new Set<() => void>();
    const openTaskforce = vi.fn();
    cleanups.push(connectTaskforceRoundtable({
      isEnabled: () => enabled,
      subscribeEnabled: (listener) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      openTaskforce,
    }));

    const ctx: ConversationSurfaceContext = {
      params: { taskforceId: "tf-1" },
      language: "ko",
      theme: "dark",
      close: () => {},
    };

    await act(async () => {
      root!.render(createElement("div", { className: "test-actions" }, taskforceConversationSurface.actions?.(ctx)));
    });
    expect(mountNode!.querySelector('[data-testid="taskforce-roundtable-continue"]')).toBeNull();

    await act(async () => {
      enabled = true;
      for (const listener of listeners) listener();
    });
    const btn = mountNode!.querySelector<HTMLButtonElement>('[data-testid="taskforce-roundtable-continue"]');
    expect(btn).not.toBeNull();
    expect(btn!.textContent).toBe("");
    expect(btn!.querySelector("svg")).not.toBeNull();
    expect(btn!.getAttribute("title")).toBeNull();
    expect(btn!.getAttribute("aria-label")).toContain("더 월드 원탁에서");
    const tip = btn!.closest(".fleet-caption-slot")?.querySelector<HTMLElement>(".fleet-caption-tip");
    expect(tip?.textContent).toBe("원탁에서 계속");
    expect(tip?.getAttribute("aria-hidden")).toBe("true");
    act(() => { btn!.click(); });
    expect(openTaskforce).toHaveBeenCalledWith("tf-1");
  });
});
