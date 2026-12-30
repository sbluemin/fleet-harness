// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaskforceLedgerEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { AgentConversation } from "../../../execution/client/agent/chat/agent-conversation.js";
import { connectFreshConversation } from "../../../objectives/client/fresh-conversation.js";
import { connectCommodoreConversation } from "../commodore-conversation-nav.js";
import { isCurrentObjectivePanelDrawerLayout, isCommanderObjectivePanelVisible, resetObjectivePanelStore } from "../commodore-objective-panel-store.js";
import { installCommodoreState } from "../commodore-state.js";
import type { GlobalSettingsState } from "../../../../core/client/src/integration/types.js";
import { bindFleetForTest } from "../../../../core/client/src/runtime/fleet.js";
import { bindScreenSlotsForTest, bindTestStorage, createFakeScreenSlots, createFakeServerConnection } from "../../../../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { hydrateGlobalSettings } from "../../../settings/client/global-settings-store.js";
import type { ConversationSurfaceContext } from "../../../workbench/shared/conversation-surfaces.js";
import { EMPTY_RUN_TOTALS } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { CommodoreClientDeps } from "../deps.js";
import { replaceCommodoreList } from "../commodore-list.js";
import { installTaskforces } from "./state.js";
import { connectTaskforceRoundtable, TaskforceBody, taskforceConversationSurface } from "./taskforce.js";
import { setTaskforceActivityFilter, setTaskforceActivitySearchQuery, resetTaskforceActivityPanelForTest } from "./taskforce-activity-panel-store.js";
import { installObjectiveState, upsertObjectiveLocally } from "../../../objectives/client/objectives-state.js";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";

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
    lightMotion: false,
    avatarFuzz: 0.5,
    sidebarCommanderAvatar: true,
    sidebarHideCommanders: false,
    commodoreChatWidth,
    lowerUnfocusedFrameRate: true,
    taskforceBubbleColor: false,
    uiFont: null,
  } as unknown as GlobalSettingsState;
}

function setupHarness(initialWidth: GlobalSettingsState["commodoreChatWidth"] = "full", entries: TaskforceLedgerEntry[] = [], onRequest?: (path: string, init?: RequestInit) => Response | null) {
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
      if (path.endsWith("/taskforce/read")) return Response.json({ taskforce: room, entries, hasMore: false });
      if (path.endsWith("/commodore/transcript")) return Response.json({ entries: [], hasMore: false, clearedThrough: 0 });
      return onRequest?.(path, init) ?? Response.json({});
    },
  });
  const members = [...new Set(entries.flatMap(({ speaker }) => speaker.kind === "commodore" ? [speaker.commodoreId] : []))];
  const room = { id: "tf-1", name: "TF", topic: "", members, chain: { count: 0, limit: 5, paused: false } };
  const server = createServerStore({ connection: conn, screenStorage: testStorage.storage });
  cleanups.push(() => server.dispose());
  cleanups.push(bindFleetForTest(server));
  const fakeSlots = createFakeScreenSlots();
  cleanups.push(bindScreenSlotsForTest(fakeSlots.slots));
  const deps = {
    consoleEvents: { subscribe: () => () => {} },
    consoleState: { subscribe: () => () => {} },
    chat: { Conversation: AgentConversation },
  } as unknown as CommodoreClientDeps;
  cleanups.push(installTaskforces(deps));
  hydrateGlobalSettings(settings, server);
  replaceCommodoreList(members.map((commodoreId) => ({ commodoreId, label: commodoreId, theaters: [], active: true, run: { phase: "idle", totals: EMPTY_RUN_TOTALS } })), server);

  mountNode = document.createElement("div");
  document.body.append(mountNode);
  root = createRoot(mountNode);
  return {
    deps,
    server,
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

it("opens a reply tag on its Commander with the reporting owner without rerouting board actions", async () => {
  const first = "11111111-1111-4111-8111-111111111111";
  const owner = "22222222-2222-4222-8222-222222222222";
  const { deps, server } = setupHarness("full", [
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
  const conversation = { isActive: () => true, open, close: () => {}, current: () => null, subscribe: () => () => {} };
  cleanups.push(connectCommodoreConversation(conversation), connectFreshConversation(conversation));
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
    { label: "Goal", state: "steer", stateText: "스티어링", active: true },
    { label: "Done Goal", state: "complete", stateText: "완료", active: false },
    { label: "Mention Goal", state: null, stateText: undefined, active: false },
  ]);

  act(() => goalButtons[0]!.click());
  expect(onOpenBoardAction).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith("objective-fresh", expect.objectContaining({ commodoreId: owner, objectiveId: "goal" }), server);
  expect(isCommanderObjectivePanelVisible(isCurrentObjectivePanelDrawerLayout())).toBe(true);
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

  it("renders room-scoped Activity panel for all participating Commodores and opens objective detail inline", async () => {
    const atlasId = "11111111-1111-4111-8111-111111111111";
    const vegaId = "22222222-2222-4222-8222-222222222222";
    const lyraId = "33333333-3333-4333-8333-333333333333";
    const { deps, server } = setupHarness("full", [
      { seq: 1, at: 1, speaker: { kind: "commodore", commodoreId: atlasId }, mentions: [], text: "Atlas update" },
      { seq: 2, at: 2, speaker: { kind: "commodore", commodoreId: vegaId }, mentions: [], text: "Vega update" },
      { seq: 3, at: 3, speaker: { kind: "commodore", commodoreId: lyraId }, mentions: [], text: "" },
    ], (path, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) as { commodoreId?: string; objectiveId?: string } : {};
      if (path.endsWith("/objectives/state")) return Response.json({ objectives: seededObjectives.filter((item) => item.commodoreId === body.commodoreId), launch: { available: true } });
      if (path.endsWith("/objective/get")) return Response.json({ objective: seededObjectives.find((item) => item.id === body.objectiveId) });
      return path.includes("/objectives/") ? Response.json({ objectives: [] }) : null;
    });
    const makeObjective = (overrides: Partial<Objective> & { readonly id: string; readonly commodoreId: string; readonly title: string }): Objective => ({
      id: overrides.id,
      commodoreId: overrides.commodoreId,
      theaterId: "th-1",
      title: overrides.title,
      createdAt: 1000,
      commenced: true,
      commander: { sessionName: "cmdr", started: true },
      note: "",
      attachments: [],
      results: [],
      planning: false,
      criteriaOpen: false,
      stoppedAt: null,
      dueDate: null,
      today: false,
      addedBy: null,
      requestSource: overrides.requestSource ?? { kind: "direct" },
      done: overrides.done ?? null,
      awaitingHandoff: false,
      awaitingReview: overrides.awaitingReview ?? false,
      handoff: null,
      extensions: [],
      extensionActive: false,
      criteria: [],
      criteriaProposals: [],
      members: [],
      missions: overrides.missions ?? [],
      followups: [],
      followupBatches: [],
      followupHistory: null,
      origin: null,
      decisions: [],
      consultations: [],
      personHolds: [],
      removed: null,
      merged: [],
      archived: false,
      boardUpdatedAt: overrides.boardUpdatedAt ?? 2000,
    });

    const seededObjectives: readonly Objective[] = [
      makeObjective({
        id: "obj-active",
        commodoreId: atlasId,
        title: "Room Active Goal",
        requestSource: { kind: "taskforce", taskforceId: "tf-1", seq: 1 },
        missions: [
          { id: "m1", title: "Done step", text: "Done", done: true, prerequisites: [], why: {}, member: null, objectiveId: null, sessionName: null, seen: 0, records: [] },
          { id: "m2", title: "Open step", text: "Open", done: false, prerequisites: [], why: {}, member: null, objectiveId: null, sessionName: null, seen: 0, records: [] },
        ],
      }),
      makeObjective({
        id: "obj-atlas-done",
        commodoreId: atlasId,
        title: "Atlas Completed Goal",
        requestSource: { kind: "taskforce", taskforceId: "tf-1", seq: 1 },
        done: { at: 2500, by: "human" },
      }),
      makeObjective({
        id: "obj-done",
        commodoreId: vegaId,
        title: "Room Completed Goal",
        requestSource: { kind: "taskforce", taskforceId: "tf-1", seq: 1 },
        done: { at: 3000, by: "human" },
      }),
      makeObjective({
        id: "obj-direct",
        commodoreId: atlasId,
        title: "Direct Goal Must Hide",
        requestSource: { kind: "direct" },
      }),
      makeObjective({
        id: "obj-other-tf",
        commodoreId: vegaId,
        title: "Other TF Goal Must Hide",
        requestSource: { kind: "taskforce", taskforceId: "tf-other", seq: 1 },
      }),
    ];

    cleanups.push(
      installCommodoreState(deps),
      resetTaskforceActivityPanelForTest,
      installObjectiveState({
        consoleEvents: { subscribe: () => () => {} },
        consoleState: {
          getState: () => ({ objectiveRecords: [], objectiveRecordNotifications: {}, objectiveRecordRuntime: {} }),
          getObjectiveRecords: () => [],
          getActiveObjectiveId: () => null,
          subscribe: () => () => {},
        },
        navigation: { openObjective: () => {}, openCommodore: () => {} },
      } as never),
    );
    for (const obj of seededObjectives) upsertObjectiveLocally(obj, server);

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
          taskforceConversationSurface.render(ctx),
          taskforceConversationSurface.sidePanel?.(ctx),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const panel = mountNode!.querySelector<HTMLElement>('[data-testid="taskforce-activity-panel"]');
    expect(panel).not.toBeNull();
    // All participating Commodores appear once in a single tree even when a member has zero objectives in this room.
    expect([...panel!.querySelectorAll("[data-taskforce-activity-commodore-link]")].map((el) => el.getAttribute("data-taskforce-activity-commodore-link")))
      .toEqual([atlasId, vegaId, lyraId]);
    // Only objectives created from tf-1 appear; direct and other-TF objectives are excluded.
    expect(panel!.textContent).toContain("Room Active Goal");
    expect(panel!.textContent).toContain("1/2");
    expect(panel!.textContent).not.toContain("Direct Goal Must Hide");
    expect(panel!.textContent).not.toContain("Other TF Goal Must Hide");
    // No bottom shared completed section; each Commodore with completed objectives has its own collapsed accordion.
    expect(panel!.querySelector('[data-objective-panel-section="completed"]')).toBeNull();
    expect(panel!.querySelector(`[data-taskforce-activity-completed="${atlasId}"]`)).not.toBeNull();
    expect(panel!.querySelector(`[data-taskforce-activity-completed="${vegaId}"]`)).not.toBeNull();
    expect(panel!.querySelector(`[data-taskforce-activity-completed="${lyraId}"]`)).toBeNull();
    expect(panel!.querySelector('[data-taskforce-activity-item="obj-atlas-done"]')).toBeNull();
    expect(panel!.querySelector('[data-taskforce-activity-item="obj-done"]')).toBeNull();

    // Expanding Vega's completed accordion reveals only Vega's completed objective while Atlas stays collapsed.
    const vegaCompletedToggle = panel!.querySelector<HTMLButtonElement>(`[data-taskforce-activity-completed="${vegaId}"] [data-objective-panel-section-toggle]`);
    expect(vegaCompletedToggle?.textContent).toContain("최근 완료 (1)");
    await act(async () => { vegaCompletedToggle!.click(); });
    expect(panel!.querySelector('[data-taskforce-activity-item="obj-done"]')).not.toBeNull();
    expect(panel!.querySelector('[data-taskforce-activity-item="obj-atlas-done"]')).toBeNull();

    // Done filter renders completed objectives directly without per-Commodore accordion toggles.
    await act(async () => { setTaskforceActivityFilter("done"); });
    expect(panel!.querySelector("[data-taskforce-activity-completed]")).toBeNull();
    expect(panel!.querySelector('[data-taskforce-activity-item="obj-done"]')).not.toBeNull();
    expect(panel!.querySelector('[data-taskforce-activity-item="obj-atlas-done"]')).not.toBeNull();
    expect(panel!.querySelector('[data-taskforce-activity-item="obj-active"]')).toBeNull();

    // Search auto-expands matching completed accordions and allows per-Commodore manual collapse.
    await act(async () => {
      setTaskforceActivityFilter("all");
      setTaskforceActivitySearchQuery("Atlas Completed");
    });
    expect(panel!.querySelector('[data-taskforce-activity-item="obj-atlas-done"]')).not.toBeNull();
    const atlasSearchToggle = panel!.querySelector<HTMLButtonElement>(`[data-taskforce-activity-completed="${atlasId}"] [data-objective-panel-section-toggle]`);
    expect(atlasSearchToggle?.getAttribute("aria-expanded")).toBe("true");
    await act(async () => { atlasSearchToggle!.click(); });
    expect(atlasSearchToggle?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => { setTaskforceActivitySearchQuery(""); });

    const activeRowBtn = panel!.querySelector<HTMLButtonElement>('[data-taskforce-activity-item="obj-active"] .side-bar-cluster-row-main');
    expect(activeRowBtn).not.toBeNull();
    await act(async () => { activeRowBtn!.click(); });
    expect(panel!.getAttribute("data-panel-mode")).toBe("detail");
    expect(panel!.querySelector('[data-command-board-sheet="obj-active"]')).not.toBeNull();

    const backBtn = panel!.querySelector<HTMLButtonElement>('button[aria-label="활동 목록으로 돌아가기"]');
    expect(backBtn).not.toBeNull();
    await act(async () => { backBtn!.click(); });
    expect(panel!.getAttribute("data-panel-mode")).toBe("list");
  });
});
