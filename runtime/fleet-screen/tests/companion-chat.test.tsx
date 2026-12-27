// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CommodoreAsk,
  CommodoreStateView,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";

import {
  DEFAULT_EXPERIMENT_SETTINGS,
  type ConsoleExperimentSettings,
} from "@fleet-console/protocol/features/settings/shared/experiments";
import {
  ADMIRAL_TALK_AWAY,
  stepAdmiralTalk,
  type AdmiralTalkEvent,
} from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import { DEFAULT_FONTS } from "@fleet-console/protocol/features/settings/shared/fonts";
import { readAdmiralDraft } from "../features/admiral/client/admiral-draft.js";
import { openUnifiedViewer, resetUnifiedViewer } from "../core/client/src/chrome/media-viewer/unified-media-viewer-store.js";
import {
  mountCompanionChat,
  type CompanionChatHandle,
  type CompanionChatTarget,
} from "../core/client/src/app/companion-chat.js";
import { mountScreenForTest } from "../core/client/src/app/mount-screen.js";
import { loadFeatureRegistry } from "../core/client/src/integration/feature-registry.js";
import { getState } from "../core/client/src/integration/store.js";
import type { GlobalSettingsState } from "../core/client/src/integration/types.js";
import {
  createFakeScreenSlots,
  createFakeServerConnection,
  createFakeSlotValue,
  type FakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
import {
  COMPANION_ENTRY_GUIDE_SEEN_KEY,
  markCompanionEntryGuideSeen,
} from "../core/client/src/runtime/companion-entry-guide.js";
import {
  bindScreenSlotsForTest,
  bindScreenStorageForTest,
  hasScreenStorage,
} from "../core/client/src/runtime/screen-runtime.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { bindActiveServerForTest } from "../core/client/src/runtime/server-bucket.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";
import { registerConnectionSwitchReset } from "../core/client/src/runtime/store-classification.js";
import { ExperimentsSection } from "../features/settings/client/experiments-section.js";
import {
  failGlobalSettingsLoad,
  hydrateGlobalSettings,
} from "../features/settings/client/global-settings-store.js";
import { listedObjectiveSummaries, openObjectiveFromCluster, runtimeHydration } from "../features/objectives/client/objectives-state.js";
import type { TheWorldCoreDeps } from "../features/the-world/client/deps.js";
import { PortalDockEntry } from "../features/the-world/client/surfaces/portal-dock-entry.js";
import { enterTheWorld, exitTheWorld, getWorldStoreSnapshot, suspendTheWorld, unloadAllTheWorlds, unloadTheWorld } from "../features/the-world/client/world-store.js";
import type { DesktopCompanionControls, ScreenSlots } from "../slots/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COMMODORE_A = "11111111-1111-4111-8111-111111111111";
const COMMODORE_B = "22222222-2222-4222-8222-222222222222";
const THEATER_B = "theater-beta";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeCommodoreView(
  commodoreId: string,
  alias: string,
  theaterId: string,
  asks: CommodoreAsk[] = [],
  boardReady = true,
): CommodoreStateView {
  return {
    boardReady,
    commodoreId,
    theaterIds: [theaterId],
    state: {
      alias,
      description: { text: "", rev: 0, updatedAt: 0 },
      asks,
    },
    enabled: true,
    defaults: { model: "opus[1m]", effort: "high" },
    active: boardReady,
    run: {
      phase: "idle",
      totals: { session: 1, costUsd: 0, actions: 0 },
    },
    asks: { open: asks.filter((ask) => !ask.settled).length, objectives: {} },
  };
}

function reviewObjective(held: readonly string[]) {
  return {
    id: "33333333-3333-4333-8333-333333333333", commodoreId: COMMODORE_B, title: "Contrast check", note: "", createdAt: 1, updatedAt: held.length ? 1 : 9, boardUpdatedAt: held.length ? 1 : 9,
    awaitingReview: true, done: null, removed: false, archived: false, commenced: true,
    hasSession: true, commander: { started: true, sessionName: "review" }, missions: [], members: [], criteria: [], decisions: [], consultations: [], extensions: [], attachments: [], results: [], merged: [],
    criteriaProposals: held.includes("criteria") ? [{ id: "p", kind: "add", text: "Stay readable" }] : [], followups: [], followupBatches: [], followupHistory: null,
    personHolds: held.map((target) => ({ id: target, target, reason: "Review it", at: 1 })),
  };
}

interface CompanionFixture {
  readonly connection: FakeServerConnection;
  readonly requestedPaths: Array<{ readonly method: string; readonly path: string }>;
}

function createCompanionFixture({ admiral = false }: { readonly admiral?: boolean } = {}): CompanionFixture {
  const requestedPaths: Array<{ readonly method: string; readonly path: string }> = [];
  const connection = createFakeServerConnection({
    id: "home",
    kind: "home",
    label: "Local Console",
    status: "open",
    access: "full",
    onRequest: async (path, init) => {
      requestedPaths.push({ method: (init?.method ?? "GET").toUpperCase(), path });
      if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
      if (admiral && path === "/api/v1/settings/global") {
        return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true } }));
      }
      if (admiral && path === "/api/v1/admiral/state") {
        return jsonResponse({
          enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 },
          run: { phase: "idle", totals: {} }, tasks: [], routines: [], delegations: [], activity: [], commodores: [],
        });
      }
      if (admiral && path === "/api/v1/admiral/transcript") {
        return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
      }
      return jsonResponse({ error: "not_found" }, 404);
    },
  });
  return { connection, requestedPaths };
}

/** What the owner of the chat window does: runs the shared rules on what happened and hands over only the result. */
function nextTarget(from: CompanionChatTarget, event: AdmiralTalkEvent, connectionId = from.connectionId): CompanionChatTarget {
  const talk = connectionId === from.connectionId ? from.talk : stepAdmiralTalk(from.talk, { type: "server" });
  const next = stepAdmiralTalk(talk, event);
  return { talk: next, connectionId, card: from.card, ...(next.form === "deck" ? { deck: DECK_PLACE } : {}) };
}
const DECK_PLACE = { area: { x: 0, y: 0, width: 1200, height: 800 }, anchor: null };

function openTarget(connectionId: string, event: AdmiralTalkEvent = { type: "chat" }): CompanionChatTarget {
  return nextTarget({ talk: ADMIRAL_TALK_AWAY, connectionId, card: { x: 28, y: 22, width: 460, height: 620 } }, event);
}

async function flushUi(ms = 40): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

describe("mountCompanionChat (Admiral chat without the main window)", () => {
  let root: HTMLDivElement;
  let handle: CompanionChatHandle | null = null;
  let target: CompanionChatTarget;
  /** The window's owner hears an event and answers with the next state. */
  const tell = (event: AdmiralTalkEvent, connectionId?: string) => {
    target = nextTarget(target, event, connectionId);
    handle!.setTarget(target);
  };

  beforeEach(() => {
    handle = null;
    root = document.createElement("div");
    document.body.appendChild(root);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 16));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
    // jsdom lacks ResizeObserver/scrollIntoView on HTMLElement by default.
    if (typeof window.ResizeObserver === "undefined") {
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observe(): void {}
          unobserve(): void {}
          disconnect(): void {}
        },
      );
    }
    if (!HTMLElement.prototype.scrollIntoView) {
      HTMLElement.prototype.scrollIntoView = () => undefined;
    }
  });

  afterEach(() => {
    if (handle) {
      const closing = handle;
      handle = null;
      act(() => {
        closing.unmount();
      });
    }
    vi.unstubAllGlobals();
    root.remove();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("data-view-mode");
    document.documentElement.removeAttribute("lang");
  });

  it("answers a remote Admiral question in place and opens its delegation in the main window", async () => {
    const home = createCompanionFixture();
    const answers: unknown[] = [];
    const ask = {
      id: "ask", reason: "Review",
      questions: [{ id: "choice", text: "Proceed?", options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] }],
    };
    const branch = {
      id: "branch", taskId: "task", commodoreId: COMMODORE_B, commodoreAlias: "Beta", request: "Report",
      status: "working", objectives: [{ objectiveId: "obj", title: "Review", missionsDone: 1, missionsTotal: 2 }],
    };
    const task = {
      id: "task", title: "Review report", emoji: "📋", description: "Check beta",
      status: "active", createdAt: Date.now(), updatedAt: Date.now(), delegationIds: ["branch"],
      sourceMessageSeqs: [],
    };
    const state = () => ({
      enabled: true, star: { state: "working", activeTasks: 1, attentionCount: answers.length ? 0 : 1 },
      run: { phase: "idle", totals: {} }, tasks: [task], routines: [],
      delegations: [{ ...branch, openAsks: answers.length ? [] : [ask] }], activity: [], commodores: [],
    });
    const remote = createFakeServerConnection({
      id: "lab", kind: "remote", label: "Lab", status: "open", access: "full",
      onRequest: async (path, init) => {
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true } }));
        if (path === "/api/v1/admiral/state") return jsonResponse(state());
        if (path === "/api/v1/admiral/answer-ask") {
          answers.push(JSON.parse(String(init?.body)));
          return jsonResponse(state());
        }
        if (path === "/api/v1/admiral/transcript" || path === "/api/v1/commodore/transcript") {
          return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        }
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [
          { commodoreId: COMMODORE_B, alias: "Beta", label: "Beta", theaters: [] },
        ] });
        if (path === "/api/v1/objectives/state") return jsonResponse({ objectives: [], launch: { available: true } });
        if (path === "/api/v1/commodore/state") return jsonResponse(makeCommodoreView(COMMODORE_B, "Beta", THEATER_B));
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const { slots } = createFakeScreenSlots({ connections: [home.connection, remote], home: home.connection, preferred: "home" });
    const onOpenMainWindow = vi.fn();
    act(() => {
      target = openTarget("lab", { type: "chat", openAsk: true });
      handle = mountCompanionChat(root, slots, {
        initialTarget: target,
        onTalk: tell, onOpenMainWindow,
      });
    });
    await flushUi();
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(root.querySelector(".group-card-choice-pick")).toBeTruthy();
    });
    const click = (selector: string) => act(() => { root.querySelector<HTMLElement>(selector)!.click(); });
    expect(root.querySelector('[data-testid="admiral-decision-toggle"]')?.getAttribute("aria-expanded")).toBe("true");
    const choices = [...root.querySelectorAll('[data-testid="admiral-decision-shell"] button')];
    expect(choices.filter((button) => button.textContent?.endsWith("Yes"))).toHaveLength(1);
    click(".group-card-choice-pick");
    const condition = root.querySelector<HTMLInputElement>(".group-card-own")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(condition, "Only for the preview");
      condition.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(answers).toEqual([]);
    click(".group-card-send");
    await flushUi();
    expect(answers).toEqual([{
      delegationId: "branch", askId: "ask", answers: [{ questionId: "choice", selectedOptionIds: ["yes"], text: "Only for the preview" }],
    }]);
    // Planning stays in this window: choosing it never opens the main window.
    click('[data-testid="admiral-mode-plan"]');
    await flushUi();
    expect(root.querySelector('[data-testid="admiral-mode-plan"]')?.getAttribute("aria-checked")).toBe("true");
    expect(onOpenMainWindow).not.toHaveBeenCalled();
    act(() => remote.emitEvent("admiral", JSON.stringify({
      op: "transcript", entry: { kind: "text", seq: 1, at: Date.now(), text: "Remote report" },
    })));
    await flushUi();
    expect(root.textContent).toContain("Remote report");
    const context = root.querySelector<HTMLButtonElement>("[data-context-header-trigger]");
    expect(context).toBeTruthy();
    act(() => { context!.click(); });
    await flushUi();
    expect(context!.getAttribute("aria-expanded")).toBe("true");
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await flushUi();
    expect(context!.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(context);
    const activityChip = root.querySelector<HTMLButtonElement>(".context-rail-chip.is-extra");
    expect(activityChip).toBeTruthy();
    if (activityChip?.getAttribute("aria-pressed") !== "true") {
      act(() => { activityChip!.click(); });
      await flushUi();
    }
    expect(root.querySelector('[data-testid="admiral-task-row"]')).toBeTruthy();
    click('[data-testid="admiral-task-row"]');
    await flushUi();
    click(".admiral-task-commodore-link");
    await flushUi();
    expect(onOpenMainWindow).toHaveBeenLastCalledWith({ connectionId: "lab", commodoreId: COMMODORE_B });

    // Text typed but not sent survives closing and reopening the chat window.
    const draft = readAdmiralDraft();
    act(() => { draft.set({ text: "아직 보내지 않은 글", references: [] }); });
    act(() => tell({ type: "close" }));
    await flushUi();
    expect(root.querySelector(".companion-admiral")).toBeNull();
    act(() => tell({ type: "chat" }, "lab"));
    await flushUi();
    expect(root.querySelector(".companion-admiral")?.textContent).toContain("아직 보내지 않은 글");

    // The desktop menu can open the chat ready to plan, without losing that text.
    click('[data-testid="admiral-mode-ask"]');
    act(() => tell({ type: "chat", mode: "plan" }, "lab"));
    await flushUi();
    expect(root.querySelector('[data-testid="admiral-mode-plan"]')?.getAttribute("aria-checked")).toBe("true");
    expect(root.querySelector(".companion-admiral")?.textContent).toContain("아직 보내지 않은 글");

    act(() => tell({ type: "chat" }, "home"));
    await flushUi();
    expect(root.textContent).not.toContain("Remote report");
    expect(home.requestedPaths.some(({ path }) => path.startsWith("/api/v1/admiral/"))).toBe(false);
  });

  it("is ready to type in when a person opens it, and leaves the focus alone when a notice does", async () => {
    const asks = [{ id: "ask", reason: "Review", questions: [{ id: "choice", text: "Proceed?", options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] }] }];
    let openAsks: typeof asks = [];
    const home = createFakeServerConnection({
      id: "home", kind: "home", label: "Home", status: "open", access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true } }));
        if (path === "/api/v1/admiral/state") {
          return jsonResponse({
            enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 }, run: { phase: "idle", totals: {} },
            tasks: [], routines: [], activity: [], commodores: [],
            delegations: [{
              id: "branch", taskId: "task", commodoreId: COMMODORE_B, commodoreAlias: "Beta", request: "Report",
              status: "working", objectives: [], openAsks,
            }],
          });
        }
        if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const { slots } = createFakeScreenSlots({ connections: [home], home, preferred: "home" });
    act(() => {
      target = openTarget("home");
      handle = mountCompanionChat(root, slots, { initialTarget: target, onTalk: tell, onOpenMainWindow: vi.fn() });
    });
    const focused = () => document.activeElement?.getAttribute("data-testid");
    const reopen = async (event: AdmiralTalkEvent) => {
      act(() => tell({ type: "close" }));
      await flushUi();
      act(() => tell(event));
      if (openAsks.length > 0) {
        await vi.waitFor(async () => {
          await flushUi(20);
          expect(root.querySelector('[data-testid="admiral-decision-toggle"]')?.getAttribute("aria-expanded")).toBe("true");
        });
      }
      await flushUi(120);
    };
    await vi.waitFor(async () => { await flushUi(20); expect(focused()).toBe("admiral-composer-input"); });

    // A waiting question opens too, but the person came to talk.
    openAsks = asks;
    await reopen({ type: "chat", openAsk: true });
    expect(focused()).toBe("admiral-composer-input");

    await reopen({ type: "chat", notice: { kind: "ask", id: "branch:ask" } });
    expect(focused()).toBe("admiral-decision-card");
    // A notice that has already ended has no card to show. The message box still does not take the focus.
    openAsks = [];
    await reopen({ type: "chat", notice: { kind: "review", id: "gone" } });
    expect(focused()).not.toBe("admiral-composer-input");
  });

  it("continues a plan on the deck, folds it with Escape, and never closes it", async () => {
    let planning: object | null = {
      id: "plan-1", rev: 1, name: "항로 정비", aim: "", aside: [], moves: [], consults: [], createdAt: 1, updatedAt: 1,
      ships: [{ id: "s1", commodoreId: COMMODORE_B, goal: "정비", items: [], why: "", wave: 1 }],
    };
    const home = createFakeServerConnection({
      id: "home", kind: "home", label: "Home", status: "open", access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true } }));
        if (path === "/api/v1/admiral/state") {
          return jsonResponse({
            enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 }, run: { phase: "idle", totals: {} },
            tasks: [], routines: [], delegations: [], activity: [], commodores: [], planning,
          });
        }
        if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const { slots } = createFakeScreenSlots({ connections: [home], home, preferred: "home" });
    const onClose = vi.fn();
    const onMove = vi.fn();
    const planningCalls: boolean[] = [];
    act(() => {
      target = openTarget("home");
      handle = mountCompanionChat(root, slots, {
        initialTarget: target,
        onTalk: (event) => {
          if (event.type === "planning") planningCalls.push(event.on);
          if (event.type === "close") onClose();
          else tell(event);
        },
        onMove,
        onOpenMainWindow: vi.fn(),
      });
    });
    const resume = () => vi.waitFor(async () => {
      await flushUi(20);
      const button = root.querySelector<HTMLElement>('[data-testid="admiral-plan-resume-btn"]');
      expect(button).toBeTruthy();
      act(() => { button!.click(); });
    }, { timeout: 5000 });
    const deck = () => root.querySelector('[data-testid="admiral-deck"]:not([data-folding])');
    const onDeck = () => vi.waitFor(async () => { await flushUi(20); expect(deck()).toBeTruthy(); }, { timeout: 5000 });
    const escape = () => act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })); });
    await resume();
    await onDeck();
    expect(planningCalls).toEqual([true]);
    act(() => { readAdmiralDraft().set({ text: "입안하며 쓰던 글", references: [] }); });
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => tell({ type: "close" }));
    await flushUi();
    expect(deck()).toBeNull();

    // A notice opens the chat it names. The words being written and the way back to the plan are both there.
    act(() => tell({ type: "chat", mode: "chat" }));
    await flushUi();
    // The same shortcut as the Console turns this window into Flow and back.
    const flow = () => root.querySelector('[data-testid="companion-flow"]');
    const boardKey = () => act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", code: "KeyB", ctrlKey: true, bubbles: true, cancelable: true })); });
    boardKey();
    await flushUi();
    expect(flow()).not.toBeNull();
    // The empty part of Flow's top row moves the window; what is pressed inside it does not.
    const bar = flow()!.querySelector<HTMLElement>(".command-board-shell-bar")!;
    const drag = (from: Element) => {
      onMove.mockClear();
      const send = (type: string, x: number, buttons: number) => from.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons, clientX: x, clientY: 20 }));
      act(() => { send("pointerdown", 100, 1); send("pointermove", 160, 1); send("pointerup", 160, 0); });
      return onMove.mock.calls.map(([move]) => move.phase);
    };
    expect(drag(bar)).toEqual(["start", "move", "end"]);
    const panel = bar.appendChild(document.createElement("div"));
    panel.setAttribute("role", "dialog");
    expect(drag(panel)).toEqual([]);
    panel.remove();
    boardKey();
    await flushUi();
    expect(flow()).toBeNull();
    expect(deck()).toBeNull();
    expect(root.querySelector(".companion-admiral")?.textContent).toContain("입안하며 쓰던 글");
    expect(root.querySelector('[data-testid="admiral-plan-resume-btn"]')).toBeTruthy();

    // The menu's planning entry resumes the plan, or takes the first line in the quick input when there is none.
    act(() => tell({ type: "chat", mode: "plan" }));
    await onDeck();
    expect(root.querySelector(".admiral-deck")?.textContent).toContain("항로 정비");
    planning = null;
    act(() => tell({ type: "close" }));
    await flushUi();
    act(() => tell({ type: "chat", mode: "plan" }));
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(root.querySelector('[data-testid="admiral-mode-plan"]')?.getAttribute("aria-checked")).toBe("true");
    }, { timeout: 5000 });
    expect(deck()).toBeNull();
    expect(document.activeElement?.getAttribute("data-testid")).toBe("admiral-composer-input");
  });

  it("never emits sent when the planning deck folds before the first planning message request settles", async () => {
    let releasePost = () => {};
    const pendingPost = new Promise<void>((resolve) => { releasePost = resolve; });
    const home = createFakeServerConnection({
      id: "home", kind: "home", label: "Local Console", status: "open", access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true } }));
        if (path === "/api/v1/admiral/state") {
          return jsonResponse({
            enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 },
            run: { phase: "idle", totals: {} }, tasks: [], routines: [], delegations: [], activity: [], commodores: [],
          });
        }
        if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        if (path === "/api/v1/admiral/message") {
          await pendingPost;
          return jsonResponse({ entry: { seq: 1, at: 1, kind: "message", text: "항로 정비", planId: "plan-1" } });
        }
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const { slots } = createFakeScreenSlots({ connections: [home], home, preferred: "home" });
    const events: AdmiralTalkEvent[] = [];
    act(() => {
      target = openTarget("home", { type: "chat", mode: "plan" });
      handle = mountCompanionChat(root, slots, {
        initialTarget: target,
        onTalk: (event) => {
          events.push(event);
          tell(event);
        },
        onOpenMainWindow: vi.fn(),
      });
    });
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(root.querySelector('[data-testid="admiral-mode-plan"]')?.getAttribute("aria-checked")).toBe("true");
    }, { timeout: 5000 });

    act(() => { readAdmiralDraft().set({ text: "항로 정비", references: [] }); });
    await flushUi(20);
    const sendButton = root.querySelector<HTMLButtonElement>('[data-testid="admiral-send-button"]')!;
    expect(sendButton.disabled).toBe(false);
    act(() => { sendButton.click(); });
    await vi.waitFor(() => { expect(target.talk.form).toBe("deck"); }, { timeout: 5000 });

    // Fold the deck before POST /api/v1/admiral/message returns.
    act(() => { tell({ type: "press" }); });
    expect(target.talk.form).toBe("away");
    expect(target.talk.words).toBeNull();

    // Now let the server accept the planning line. No `sent` event may follow.
    releasePost();
    await flushUi(60);
    expect(events.filter((e) => e.type === "sent")).toEqual([]);
    expect(target.talk.words).toBeNull();
  });

  it("never starts planning on a server the person moved to while the first one was still answering", async () => {
    const commands: string[] = [];
    let release = () => {};
    const slow = new Promise<void>((resolve) => { release = resolve; });
    const server = (id: "home" | "lab") => createFakeServerConnection({
      id, kind: id === "home" ? "home" : "remote", label: id, status: "open", access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true } }));
        if (path === "/api/v1/admiral/command") commands.push(id);
        if (path === "/api/v1/admiral/state" || path === "/api/v1/admiral/command") {
          if (id === "lab") await slow;
          return jsonResponse({
            enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 }, run: { phase: "idle", totals: {} },
            tasks: [], routines: [], delegations: [], activity: [], commodores: [],
            command: id === "home" && path === "/api/v1/admiral/state" ? "full" : "ask",
          });
        }
        if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const home = server("home");
    const { slots } = createFakeScreenSlots({ connections: [home, server("lab")], home, preferred: "home" });
    act(() => {
      target = openTarget("lab", { type: "chat", mode: "plan" });
      handle = mountCompanionChat(root, slots, {
        initialTarget: target, onTalk: tell, onOpenMainWindow: vi.fn(),
      });
    });
    await flushUi();
    act(() => tell({ type: "chat" }, "home"));
    const checked = (mode: string) => root.querySelector(`[data-testid="admiral-mode-${mode}"]`)?.getAttribute("aria-checked");
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(checked("full")).toBe("true");
    }, { timeout: 5000 });
    release();
    await flushUi();
    expect(checked("full")).toBe("true");
    expect(checked("plan")).toBe("false");
    expect(commands).toEqual([]);
  });

  it("keeps a late review answer on its own server, and drops the finished card when the person returns", async () => {
    let release = () => {};
    const slow = new Promise<void>((resolve) => { release = resolve; });
    let held = ["review", "criteria"];
    const objective = () => reviewObjective(held);
    const server = (id: "home" | "lab") => createFakeServerConnection({
      id, kind: id === "home" ? "home" : "remote", label: id, status: "open", access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true, commodore: true } }));
        if (path === "/api/v1/admiral/state") {
          return jsonResponse({
            enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 }, run: { phase: "idle", totals: {} },
            tasks: [], routines: [], delegations: [], activity: [], commodores: [],
          });
        }
        if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        if (path === "/api/v1/approvals/list") return jsonResponse({ requests: [] });
        if (id === "lab" && path === "/api/v1/commodore/list") return jsonResponse({ commodores: [{ commodoreId: COMMODORE_B, alias: "Beta", label: "Beta", theaters: [] }] });
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
        if (path === "/api/v1/commodore/state") return jsonResponse(makeCommodoreView(COMMODORE_B, "Beta", THEATER_B));
        if (path === "/api/v1/objectives/state") return jsonResponse({ objectives: [objective()], launch: { available: true } });
        if (path === "/api/v1/objectives/person-hold/return") {
          held = ["criteria"];
          const answer = objective();
          held = [];
          await slow;
          return jsonResponse({ objective: answer });
        }
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const home = server("home");
    const { slots } = createFakeScreenSlots({ connections: [home, server("lab")], home, preferred: "home" });
    act(() => {
      target = openTarget("lab");
      handle = mountCompanionChat(root, slots, { initialTarget: target, onTalk: tell, onOpenMainWindow: vi.fn() });
    });
    const card = () => root.querySelector("[data-notice-id]");
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(card()).toBeTruthy();
    });
    const giveBack = () => [...root.querySelectorAll<HTMLElement>("[data-notice-id] button")].find((button) => button.textContent === "Return to the Commodore")!.click();
    act(giveBack);
    act(giveBack);
    await flushUi();
    act(() => tell({ type: "chat" }, "home"));
    await flushUi();
    release();
    await flushUi();
    expect(card()).toBeNull();
    act(() => tell({ type: "chat" }, "lab"));
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(root.querySelector('[data-testid="admiral-mode-plan"]')).toBeTruthy();
      expect(card()).toBeNull();
    });
  });

  it("shows what arrived on a server while the person was looking at another one, reading each thing once", async () => {
    const requested: string[] = [];
    let arrived = false;
    const question = { id: "late", at: 1, reason: "Scope", objectiveId: null, questions: [{ id: "q", text: "Late question?", multiSelect: false, options: [] }] } as unknown as CommodoreAsk;
    const server = (id: "home" | "lab") => createFakeServerConnection({
      id, kind: id === "home" ? "home" : "remote", label: id, status: "open", access: "full",
      onRequest: async (path) => {
        if (id === "lab") requested.push(path);
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true, commodore: true } }));
        if (path === "/api/v1/admiral/state") {
          return jsonResponse({
            enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 }, run: { phase: "idle", totals: {} },
            tasks: [], routines: [], delegations: [], activity: [], commodores: [],
          });
        }
        if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        if (path === "/api/v1/approvals/list") return jsonResponse({ requests: [] });
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({ commodores: id === "lab" ? [{ commodoreId: COMMODORE_B, alias: "Beta", label: "Beta", theaters: [] }] : [] });
        }
        if (path === "/api/v1/commodore/state") return jsonResponse(makeCommodoreView(COMMODORE_B, "Beta", THEATER_B, arrived ? [question] : []));
        if (path === "/api/v1/objectives/state") return jsonResponse({ objectives: arrived ? [reviewObjective(["review"])] : [], launch: { available: true } });
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const home = server("home");
    const { slots } = createFakeScreenSlots({ connections: [home, server("lab")], home, preferred: "home" });
    act(() => {
      target = openTarget("lab");
      handle = mountCompanionChat(root, slots, { initialTarget: target, onTalk: tell, onOpenMainWindow: vi.fn() });
    });
    const ready = () => vi.waitFor(async () => {
      await flushUi(20);
      expect(root.querySelector('[data-testid="admiral-mode-plan"]')).toBeTruthy();
    });
    await ready();
    await flushUi(100);
    act(() => tell({ type: "chat" }, "home"));
    await ready();
    arrived = true;
    requested.length = 0;
    act(() => tell({ type: "chat" }, "lab"));
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(root.querySelector('[data-testid="admiral-decision-line"]')?.textContent).toContain("Late question?");
      expect(root.querySelector("[data-notice-id]")?.textContent).toContain("Contrast check");
    });
    await flushUi(100);
    const twice = requested.filter((path, index) => /^\/api\/v1\/(commodore|objectives|taskforce)\/(state|list)$/.test(path) && requested.indexOf(path) !== index);
    expect(twice).toEqual([]);
  });

  it.each([
    { result: "turned off", status: 200, back: "plan" },
    { result: "refused", status: 503, back: "full" },
  ])("keeps each server's mode and text when Full command is $result after the person moved on", async ({ status, back }) => {
    let command: "full" | "ask" = "full";
    let release = () => {};
    const slow = new Promise<void>((resolve) => { release = resolve; });
    const server = (id: "home" | "lab") => {
      const state = () => ({
        enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 }, run: { phase: "idle", totals: {} },
        tasks: [], routines: [], delegations: [], activity: [], commodores: [], command: id === "lab" ? command : "ask",
      });
      return createFakeServerConnection({
        id, kind: id === "home" ? "home" : "remote", label: id, status: "open", access: "full",
        onRequest: async (path) => {
          if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true } }));
          if (path === "/api/v1/admiral/state") return jsonResponse(state());
          if (path === "/api/v1/admiral/command") {
            await slow;
            if (status === 200) command = "ask";
            return jsonResponse(status === 200 ? state() : { error: "server_busy" }, status);
          }
          if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
          if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
          return jsonResponse({ error: "not_found" }, 404);
        },
      });
    };
    const home = server("home");
    const { slots } = createFakeScreenSlots({ connections: [home, server("lab")], home, preferred: "home" });
    act(() => {
      target = openTarget("home");
      handle = mountCompanionChat(root, slots, { initialTarget: target, onTalk: tell, onOpenMainWindow: vi.fn() });
    });
    const mode = () => root.querySelector('[data-testid^="admiral-mode-"][aria-checked="true"]')?.getAttribute("data-testid");
    const waitForMode = (expected: string) => vi.waitFor(async () => {
      await flushUi(20);
      expect(mode()).toBe(`admiral-mode-${expected}`);
    }, { timeout: 5000 });
    const choosePlan = () => act(() => { root.querySelector<HTMLElement>('[data-testid="admiral-mode-plan"]')!.click(); });
    const type = (text: string) => act(() => { readAdmiralDraft().set({ text, references: [] }); });
    await waitForMode("ask");
    choosePlan();
    type("home text");
    await waitForMode("plan");
    act(() => tell({ type: "chat" }, "lab"));
    await waitForMode("full");
    type("lab text");
    choosePlan();
    await flushUi();

    // The answer for the other server arrives while this one is on screen.
    act(() => tell({ type: "chat" }, "home"));
    await waitForMode("plan");
    release();
    await flushUi(80);
    expect(mode()).toBe("admiral-mode-plan");
    expect(readAdmiralDraft().read().text).toBe("home text");

    // Back there, planning stands only if Full command really ended.
    act(() => tell({ type: "chat" }, "lab"));
    await waitForMode(back);
    await flushUi(80);
    expect(mode()).toBe(`admiral-mode-${back}`);
    expect(readAdmiralDraft().composing).toBe(status === 200 ? "plan" : "chat");
    expect(readAdmiralDraft().read().text).toBe("lab text");
  });

  it("neither loses nor repeats what was typed when the server changes, even while it is being sent", async () => {
    const revoked: string[] = [];
    let previews = 0;
    vi.stubGlobal("URL", Object.assign(class extends URL {}, {
      createObjectURL: () => `blob:${previews += 1}`,
      revokeObjectURL: (url: string) => { revoked.push(url); },
    }));
    const uploads: string[] = [];
    const messages: Array<{ readonly server: string; readonly body: Record<string, unknown> }> = [];
    let upload: Promise<void> = Promise.resolve();
    let delivery: Promise<number> = Promise.resolve(200);
    const hold = <T,>() => {
      let release!: (value: T) => void;
      const promise = new Promise<T>((resolve) => { release = resolve; });
      return { promise, release };
    };
    const server = (id: "home" | "lab") => createFakeServerConnection({
      id, kind: id === "home" ? "home" : "remote", label: id, status: "open", access: "full",
      onRequest: async (path, init) => {
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true } }));
        if (path === "/api/v1/admiral/state") {
          return jsonResponse({
            enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 }, run: { phase: "idle", totals: {} },
            tasks: [], routines: [], delegations: [], activity: [], commodores: [],
          });
        }
        if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
        if (path === "/api/v1/agent/attachments") {
          uploads.push(id);
          await upload;
          return jsonResponse({ id: `${id}-image` });
        }
        if (path === "/api/v1/admiral/message-receipt") return jsonResponse({ status: "missing" });
        if (path === "/api/v1/admiral/message") {
          messages.push({ server: id, body: JSON.parse(String(init?.body)) });
          const status = await delivery;
          return jsonResponse(status === 200 ? { ok: true } : { error: "admiral_stopping" }, status);
        }
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const home = server("home");
    const lab = server("lab");
    const bundle = createFakeScreenSlots({ connections: [home, lab], home, preferred: "home" });
    act(() => {
      target = openTarget("lab");
      handle = mountCompanionChat(root, bundle.slots, {
        initialTarget: target, onTalk: tell, onOpenMainWindow: vi.fn(),
        onSelectServer: (connectionId) => tell({ type: "chat" }, connectionId),
      });
    });
    const go = async (connectionId: string) => {
      const chip = () => root.querySelector<HTMLElement>(`[data-companion-server="${connectionId}"]`);
      await vi.waitFor(async () => {
        await flushUi(20);
        expect(chip()).toBeTruthy();
      });
      act(() => { chip()!.click(); });
      await vi.waitFor(async () => {
        await flushUi(20);
        expect(root.querySelector('[data-testid="admiral-mode-plan"]')).toBeTruthy();
      });
    };
    const type = (text: string) => act(() => { readAdmiralDraft().set({ text, references: [{ id: "obj", title: "Ref", kind: "objective" }] as never }); });
    const button = () => root.querySelector<HTMLButtonElement>('[data-testid="admiral-send-button"]');
    const send = () => {
      act(() => { button()!.click(); });
      // A planning line opens the deck. The servers are listed in the chat.
      if (target.talk.form === "deck") act(() => tell({ type: "toggle-chat" }));
    };

    // Text, references, the image still uploading, and the planning choice wait on their own server.
    await go("lab");
    act(() => { root.querySelector<HTMLElement>('[data-testid="admiral-mode-plan"]')!.click(); });
    await flushUi();
    type("lab text");
    const slowUpload = hold<void>();
    upload = slowUpload.promise;
    act(() => { readAdmiralDraft().attachments.add([new File(["x"], "a.png", { type: "image/png" })]); });
    await go("home");
    expect(readAdmiralDraft().read()).toMatchObject({ text: "", references: [] });
    expect(readAdmiralDraft().attachments.read().items).toEqual([]);
    expect(root.querySelector('[data-testid="admiral-mode-plan"]')?.getAttribute("aria-checked")).toBe("false");
    type("home text");
    await act(async () => { slowUpload.release(); await slowUpload.promise; });
    await go("lab");
    expect(readAdmiralDraft().read()).toMatchObject({ text: "lab text", references: [{ id: "obj" }] });
    expect(readAdmiralDraft().attachments.read()).toMatchObject({ uploading: false, items: [{ id: "lab-image" }] });
    expect(uploads).toEqual(["lab"]);
    expect(revoked).toEqual([]);
    expect(root.querySelector('[data-testid="admiral-mode-plan"]')?.getAttribute("aria-checked")).toBe("true");

    // A failed delivery keeps everything, whichever server is on screen when it fails.
    const failing = hold<number>();
    delivery = failing.promise;
    send();
    await go("home");
    await act(async () => { failing.release(503); await failing.promise; });
    expect(readAdmiralDraft().read().text).toBe("home text");
    await go("lab");
    expect(readAdmiralDraft().read().text).toBe("");
    await act(async () => { window.dispatchEvent(new Event("online")); });
    const restore = [...root.querySelectorAll<HTMLButtonElement>("button")].find(button => ["Restore", "복원"].includes(button.textContent?.trim() ?? ""));
    expect(restore).toBeTruthy();
    await act(async () => { restore!.click(); });
    expect(readAdmiralDraft().read()).toMatchObject({ text: "lab text", references: [{ id: "obj" }] });
    expect(readAdmiralDraft().attachments.ids()).toEqual(["lab-image"]);

    // Coming back before the answer cannot send it twice. Delivery clears only the server it was sent from.
    const arriving = hold<number>();
    delivery = arriving.promise;
    send();
    await go("home");
    await go("lab");
    expect(button()?.disabled).toBe(true);
    send();
    await go("home");
    await act(async () => { arriving.release(200); await arriving.promise; });
    await flushUi();
    expect(readAdmiralDraft().read().text).toBe("home text");
    await go("lab");
    expect(readAdmiralDraft().read()).toMatchObject({ text: "", references: [], sending: false });
    expect(messages.map((message) => message.server)).toEqual(["lab", "lab"]);
    expect(messages.at(-1)!.body).toMatchObject({ text: "lab text", attachmentIds: ["lab-image"], plan: true });
    expect(revoked).toEqual(["blob:1"]);

    // Forgetting a server frees its previews.
    act(() => { readAdmiralDraft().attachments.add([new File(["x"], "b.png", { type: "image/png" })]); });
    await flushUi();
    act(() => { bundle.connections.all.set([home]); });
    await flushUi();
    expect(revoked).toEqual(["blob:1", "blob:2"]);
  });

  it("never loses an unsent answer to an Admiral question, and never carries it into another question", async () => {
    const makeAsk = (id: string) => ({
      id, reason: "Review",
      questions: [{ id: "choice", text: `Proceed ${id}?`, multiSelect: true, options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] }],
    });
    const task = {
      id: "task", title: "Review report", emoji: "📋", description: "", status: "active",
      createdAt: Date.now(), updatedAt: Date.now(), delegationIds: ["branch"], sourceMessageSeqs: [],
    };
    const state = (...askIds: string[]) => ({
      enabled: true, star: { state: "working", activeTasks: 1, attentionCount: askIds.length },
      run: { phase: "idle", totals: {} }, tasks: [task], routines: [],
      delegations: [{
        id: "branch", taskId: "task", commodoreId: COMMODORE_B, commodoreAlias: "Beta", request: "Report",
        status: "working", objectives: [], openAsks: askIds.map(makeAsk),
      }],
      activity: [], commodores: [],
    });
    let admiralState = state("first");
    let stateGate: Promise<void> = Promise.resolve();
    const remote = createFakeServerConnection({
      id: "lab", kind: "remote", label: "Lab", status: "open", access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true } }));
        if (path === "/api/v1/admiral/state") {
          await stateGate;
          return jsonResponse(admiralState);
        }
        if (path === "/api/v1/admiral/answer-ask") {
          admiralState = state();
          return jsonResponse(admiralState);
        }
        if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const home = createCompanionFixture({ admiral: true });
    const { slots } = createFakeScreenSlots({ connections: [home.connection, remote], home: home.connection, preferred: "home" });
    act(() => {
      target = openTarget("lab", { type: "chat", openAsk: true });
      handle = mountCompanionChat(root, slots, {
        initialTarget: target, onTalk: tell, onOpenMainWindow: vi.fn(),
      });
    });
    const expandCard = () => vi.waitFor(async () => {
      await flushUi(20);
      const toggle = root.querySelector<HTMLElement>('[data-testid="admiral-decision-toggle"]');
      expect(toggle).toBeTruthy();
      if (toggle!.getAttribute("aria-expanded") !== "true") act(() => { toggle!.click(); });
      expect(root.querySelector(".group-card-choice")).toBeTruthy();
    });
    const picked = () => [...root.querySelectorAll(".group-card-choice")].map((row) => row.classList.contains("is-on"));
    const pickFirst = () => act(() => { root.querySelector<HTMLElement>(".group-card-choice")!.click(); });
    const push = async (...askIds: string[]) => {
      admiralState = state(...askIds);
      act(() => remote.emitEvent("admiral", JSON.stringify({ op: "state", state: admiralState })));
      await flushUi();
    };

    await expandCard();
    pickFirst();
    expect(picked()).toEqual([true, false]);

    // Closing and reopening the chat keeps it.
    act(() => tell({ type: "close" }));
    await flushUi();
    act(() => tell({ type: "chat" }, "lab"));
    await expandCard();
    expect(picked()).toEqual([true, false]);

    // Another server does not see it, and an empty screen drawn before the state arrives does not erase it.
    act(() => tell({ type: "chat" }, "home"));
    await flushUi();
    let release = () => {};
    stateGate = new Promise((resolve) => { release = resolve; });
    act(() => tell({ type: "chat" }, "lab"));
    await flushUi();
    expect(root.querySelector('[data-testid="admiral-decision-toggle"]')).toBeNull();
    release();
    await expandCard();
    expect(picked()).toEqual([true, false]);

    // Answered elsewhere: the next question starts empty, and so does the same question when it is asked again.
    await push("second");
    await expandCard();
    expect(picked()).toEqual([false, false]);
    await push("first");
    await expandCard();
    expect(picked()).toEqual([false, false]);

    // Answered here: asking again starts empty too.
    pickFirst();
    act(() => { root.querySelector<HTMLElement>(".group-card-send:not(.is-quiet)")!.click(); });
    await flushUi();
    expect(root.querySelector(".group-card-choice")).toBeNull();
    await push("first");
    await expandCard();
    expect(picked()).toEqual([false, false]);
  });

  it("gathers approvals and questions from the Admiral and the Commodores, and answers each where it was asked", async () => {
    const makeAsk = (id: string) => ({
      id, at: 1, reason: "Review", objectiveId: null,
      questions: [{ id: "choice", text: `Proceed ${id}?`, multiSelect: true, options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] }],
    }) as unknown as CommodoreAsk;
    const answered: Array<readonly [string, unknown]> = [];
    let delegated = ["shared"];
    let own = ["shared", "own"];
    let answerFails = false;
    let viewGate: Promise<void> = Promise.resolve();
    let approvals = [{
      id: "computer", type: "computer.use", status: "pending", createdAt: 1, expiresAt: Date.now() + 200_000, payload: { objectiveId: "obj" },
    }];
    const admiralState = () => ({
      enabled: true, star: { state: "working", activeTasks: 1, attentionCount: delegated.length },
      run: { phase: "idle", totals: {} }, routines: [], activity: [], commodores: [],
      tasks: [{
        id: "task", title: "Review report", emoji: "📋", description: "", status: "active",
        createdAt: Date.now(), updatedAt: Date.now(), delegationIds: ["branch"], sourceMessageSeqs: [],
      }],
      delegations: [{
        id: "branch", taskId: "task", commodoreId: COMMODORE_B, commodoreAlias: "Beta", request: "Report",
        status: "working", objectives: [], openAsks: delegated.map(makeAsk),
      }],
    });
    const view = () => makeCommodoreView(COMMODORE_B, "Beta", THEATER_B, own.map(makeAsk));
    const remote = createFakeServerConnection({
      id: "lab", kind: "remote", label: "Lab", status: "open", access: "full",
      onRequest: async (path, init) => {
        const body = () => JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true, commodore: true } }));
        if (path === "/api/v1/admiral/state") return jsonResponse(admiralState());
        if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        if (path === "/api/v1/approvals/list") return jsonResponse({ requests: approvals });
        if (path === "/api/v1/objectives/state") return jsonResponse({ objectives: [], launch: { available: true } });
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [
          { commodoreId: COMMODORE_B, alias: "Beta", label: "Beta", theaters: [] },
        ] });
        if (path === "/api/v1/commodore/state") {
          await viewGate;
          return jsonResponse(view());
        }
        if (path === "/api/v1/approvals/answer") {
          answered.push([path, body()]);
          approvals = [];
          return jsonResponse({ ok: true });
        }
        if (path === "/api/v1/admiral/answer-ask" || path === "/api/v1/commodore/ask/answer") {
          if (answerFails) return jsonResponse({ error: "server_busy" }, 503);
          answered.push([path, body()]);
          const { askId } = body();
          delegated = delegated.filter((id) => id !== askId);
          own = own.filter((id) => id !== askId);
          return jsonResponse(path.includes("admiral") ? admiralState() : view());
        }
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const home = createCompanionFixture({ admiral: true });
    const { slots } = createFakeScreenSlots({ connections: [home.connection, remote], home: home.connection, preferred: "home" });
    const pick = (id: string): AdmiralTalkEvent => ({ type: "pick", notice: { kind: "ask", id } });
    act(() => {
      target = nextTarget(openTarget("lab"), pick(`${COMMODORE_B}:own`));
      // The window's owner answers after a round trip, so the chosen notice is still there for a few renders.
      const answerLater = (event: AdmiralTalkEvent) => { setTimeout(() => act(() => tell(event)), 5); };
      handle = mountCompanionChat(root, slots, { initialTarget: target, onTalk: answerLater, onOpenMainWindow: vi.fn() });
    });
    const shownAsk = () => root.querySelector('[data-testid="admiral-decision-card"]')?.getAttribute("data-admiral-ask-id") ?? null;
    const waitForAsk = (id: string) => vi.waitFor(async () => {
      await flushUi(20);
      expect(shownAsk()).toBe(id);
    });
    const click = (selector: string) => act(() => { root.querySelector<HTMLElement>(selector)!.click(); });
    const picked = () => [...root.querySelectorAll(".group-card-choice")].map((row) => row.classList.contains("is-on"));
    const send = async () => {
      click(".group-card-send:not(.is-quiet)");
      await flushUi();
    };

    // The chosen question opens. The one on both sides is counted once.
    await waitForAsk("own");
    expect(root.querySelector(".commodore-decision-nav")?.textContent).toContain("2/2");
    click(".group-card-choice");

    // Hearing about the same target again does not pull the person back to it.
    click(".commodore-decision-nav button");
    await waitForAsk("shared");
    act(() => handle!.setTarget(structuredClone(target)));
    await flushUi();
    expect(shownAsk()).toBe("shared");

    // Reopening before the Commodore's questions arrive keeps the unsent answer.
    let release = () => {};
    viewGate = new Promise((resolve) => { release = resolve; });
    act(() => tell({ type: "chat" }, "home"));
    await flushUi();
    act(() => tell(pick(`${COMMODORE_B}:own`), "lab"));
    await flushUi();
    release();
    await waitForAsk("own");
    expect(picked()).toEqual([true, false]);

    // So does an answer that could not be sent.
    answerFails = true;
    await send();
    expect(picked()).toEqual([true, false]);
    answerFails = false;
    await send();
    act(() => tell(pick("branch:shared")));
    await waitForAsk("shared");
    click(".group-card-choice");
    await send();
    const answers = [{ questionId: "choice", selectedOptionIds: ["yes"], text: "" }];
    expect(answered).toEqual([
      ["/api/v1/commodore/ask/answer", expect.objectContaining({ commodoreId: COMMODORE_B, askId: "own", answers })],
      ["/api/v1/admiral/answer-ask", { delegationId: "branch", askId: "shared", answers }],
    ]);
    expect(home.requestedPaths.some(({ path }) => path.includes("answer"))).toBe(false);

    // The Commodore's own list hears about it later. Until then the question must not come back.
    expect(root.querySelector('[data-testid="admiral-decision-toggle"]')).toBeNull();
    act(() => remote.emitEvent("commodore", JSON.stringify({ op: "state", commodoreId: COMMODORE_B, theaterIds: [THEATER_B], change: "asks", state: view().state })));
    await flushUi();

    // A notice finished elsewhere shows what is still waiting instead of an empty card.
    act(() => tell(pick("branch:shared")));
    await flushUi();
    expect((document.activeElement as HTMLElement | null)?.dataset.noticeId).toBe("computer");
    click(".approval-btn:not(.is-primary)");
    await flushUi();
    expect(answered.at(-1)).toEqual(["/api/v1/approvals/answer", { id: "computer", decision: "declined" }]);
    expect(root.querySelector(".companion-notice-cards")).toBeNull();
  });

  it("lists the picked Commodore's running and finished objectives and opens one in place", async () => {
    // jsdom has no CSS.escape, and the partner list looks its rows up with it.
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    const objective = (id: string, commodoreId: string, title: string, done = false) => ({
      ...reviewObjective([]), id, commodoreId, title, awaitingReview: false, done: done ? { at: 5, by: "person" } : null, removed: null, archived: null,
    });
    const boards: Record<string, unknown[]> = {
      [COMMODORE_A]: [objective("a-running", COMMODORE_A, "Alpha running"), objective("a-done", COMMODORE_A, "Alpha finished", true)],
      [COMMODORE_B]: [objective("b-running", COMMODORE_B, "Beta running"), objective("b-done", COMMODORE_B, "Beta finished", true)],
    };
    const row = (commodoreId: string, alias: string) => ({ commodoreId, alias, label: alias, theaters: [] });
    const home = createFakeServerConnection({
      id: "home", kind: "home", label: "Local Console", status: "open", access: "full",
      onRequest: async (path, init) => {
        const body = init?.body ? JSON.parse(String(init.body)) as { commodoreId?: string } : {};
        const id = body.commodoreId ?? COMMODORE_A;
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true, commodore: true } }));
        if (path === "/api/v1/admiral/state") {
          return jsonResponse({
            enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 },
            run: { phase: "idle", totals: {} }, tasks: [], routines: [], delegations: [], activity: [], commodores: [],
          });
        }
        if (path === "/api/v1/admiral/transcript") {
          return jsonResponse({ entries: [{ kind: "text", seq: 1, at: 1, text: "Hello" }], clearedThrough: 0, hasMore: false });
        }
        if (path === "/api/v1/commodore/transcript") return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [row(COMMODORE_A, "Alpha"), row(COMMODORE_B, "Beta")] });
        if (path === "/api/v1/commodore/state") return jsonResponse(makeCommodoreView(id, id === COMMODORE_A ? "Alpha" : "Beta", THEATER_B));
        if (path === "/api/v1/objectives/state") return jsonResponse({ objectives: boards[id], launch: { available: true } });
        if (path === "/api/v1/objectives/finished") return jsonResponse({ objectives: [] });
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const { slots } = createFakeScreenSlots({ connections: [home], home, preferred: "home" });
    act(() => {
      target = openTarget("home");
      handle = mountCompanionChat(root, slots, { initialTarget: target, onTalk: tell, onOpenMainWindow: vi.fn() });
    });
    const click = (selector: string) => act(() => { root.querySelector<HTMLElement>(selector)!.click(); });
    const listed = () => [...root.querySelectorAll("[data-objective-panel-item]")].map((item) => item.getAttribute("data-objective-panel-item"));
    const pick = async (commodoreId: string) => {
      await vi.waitFor(async () => {
        await flushUi(20);
        expect(root.querySelector('[data-testid="companion-partner-avatar"]')).toBeTruthy();
      });
      click('[data-testid="companion-partner-avatar"]');
      await flushUi();
      click(`[data-partner-id="${commodoreId}"]`);
      await flushUi();
      if (!root.querySelector(".commodore-objective-panel-list")) click('[data-edge-chip="goals"]');
    };

    for (const [commodoreId, prefix, title] of [[COMMODORE_A, "a", "Alpha running"], [COMMODORE_B, "b", "Beta running"]] as const) {
      await pick(commodoreId);
      await vi.waitFor(async () => {
        await flushUi(20);
        expect(listed()).toContain(`${prefix}-running`);
      });
      if (!listed().includes(`${prefix}-done`)) click('[data-objective-panel-section-toggle="completed"]');
      await flushUi();
      expect(listed()).toEqual([`${prefix}-running`, `${prefix}-done`]);
      click(`[data-objective-panel-item="${prefix}-running"] [role="button"], [data-objective-panel-item="${prefix}-running"] button`);
      await flushUi();
      expect(root.querySelector(`[data-command-board-sheet="${prefix}-running"]`)?.textContent).toContain(title);
    }
  });

  it("offers a goal's Console menu: opens it in the main window, renames it, archives it and takes that back", async () => {
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    const goalId = "44444444-4444-4444-8444-444444444444";
    let title = "Alpha goal";
    let archived = false;
    const posted: [string, unknown][] = [];
    const goal = () => ({
      ...reviewObjective([]), id: goalId, commodoreId: COMMODORE_A, title, awaitingReview: false, removed: null, archived: archived ? { at: 5 } : null,
      members: [{ id: "a-member", role: "Builder", sessionName: null, launch: { mode: "model", model: "claude-fable-1m" } }],
    });
    const ts = { createdAt: 1, updatedAt: 1 };
    const records = () => archived ? [] : [{ id: goalId, commodoreId: COMMODORE_A, theaterId: THEATER_B, title, ts }];
    const home = createFakeServerConnection({
      id: "home", kind: "home", label: "Local Console", status: "open", access: "full",
      onRequest: async (path, init) => {
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true, commodore: true } }));
        if (path === "/api/v1/admiral/state") {
          return jsonResponse({
            enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 },
            run: { phase: "idle", totals: {} }, tasks: [], routines: [], delegations: [], activity: [], commodores: [],
          });
        }
        if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries: [{ kind: "text", seq: 1, at: 1, text: "Hello" }], clearedThrough: 0, hasMore: false });
        if (path === "/api/v1/commodore/transcript") return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [{ commodoreId: COMMODORE_A, alias: "Alpha", label: "Alpha", theaters: [] }] });
        if (path === "/api/v1/commodore/state") return jsonResponse(makeCommodoreView(COMMODORE_A, "Alpha", THEATER_B));
        if (path === "/api/v1/objectives/state") return jsonResponse({ objectives: archived ? [] : [goal()], launch: { available: true } });
        if (path === "/api/v1/objectives/finished") return jsonResponse({ objectives: [] });
        if (path === "/api/v1/objectives/records") return jsonResponse({ objectiveRecords: records() });
        if (path.startsWith("/api/v1/models/roster")) {
          return jsonResponse({ roster: [{ id: "claude", label: "Claude", rows: [{ id: "claude-fable-1m", label: "Listed Fable", launch: { model: "claude-fable-1m" } }] }] });
        }
        if (init?.method === "POST" && typeof init.body === "string") posted.push([path, JSON.parse(init.body)]);
        if (path === "/api/v1/objectives/objective/patch") {
          title = "Renamed goal";
          return jsonResponse({ objective: goal() });
        }
        if (path === `/api/v1/objectives/records/${goalId}/archive`) {
          archived = true;
          return jsonResponse({ archiveId: "archive-1", targetId: goalId, rootObjectiveId: goalId, objectiveIds: [goalId], archivedAt: 5, revision: 1 });
        }
        if (path === "/api/v1/objectives/records/archive/undo") {
          archived = false;
          return jsonResponse({ targetId: goalId, rootObjectiveId: goalId, restoredIds: [goalId], objectiveRecords: [] });
        }
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const { slots } = createFakeScreenSlots({ connections: [home], home, preferred: "home" });
    const onOpenMainWindow = vi.fn();
    act(() => {
      target = openTarget("home");
      handle = mountCompanionChat(root, slots, { initialTarget: target, onTalk: tell, onOpenMainWindow });
    });
    const click = (element: Element | null | undefined) => act(() => { (element as HTMLElement).click(); });
    const until = (check: () => void) => vi.waitFor(async () => { await flushUi(20); check(); });
    const row = () => root.querySelector(`[data-objective-panel-item="${goalId}"] li`);
    const menu = () => root.querySelector('.group-context-menu-card[role="menu"]');
    const rightClick = async () => {
      act(() => { row()!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 80 })); });
      await flushUi();
      return [...menu()!.querySelectorAll('[role^="menuitem"]')];
    };
    await until(() => expect(root.querySelector('[data-testid="companion-partner-avatar"]')).toBeTruthy());
    click(root.querySelector('[data-testid="companion-partner-avatar"]'));
    await flushUi();
    click(root.querySelector(`[data-partner-id="${COMMODORE_A}"]`));
    await flushUi();
    if (!root.querySelector(".commodore-objective-panel-list")) click(root.querySelector('[data-edge-chip="goals"]'));
    await until(() => expect(row()).toBeTruthy());

    // Escape puts away the menu alone. The chat stays.
    await rightClick();
    act(() => { menu()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    await flushUi();
    expect(menu()).toBeNull();
    expect(target.talk.form).toBe("chat");

    click((await rightClick())[0]);
    expect(onOpenMainWindow.mock.calls).toEqual([[{ connectionId: "home", commodoreId: COMMODORE_A, objectiveId: goalId }]]);

    click((await rightClick())[1]);
    await flushUi();
    const input = row()!.querySelector("input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Renamed goal");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await until(() => expect(posted).toContainEqual(["/api/v1/objectives/objective/patch", { objectiveId: goalId, patch: { title: "Renamed goal" } }]));

    // A member not launched yet carries the name the Console's model list gives it.
    click(row()!.querySelector("button"));
    await until(() => expect(root.querySelector(`[data-command-board-sheet="${goalId}"]`)?.textContent).toContain("Listed Fable"));
    act(() => { root.querySelector(`[data-command-board-sheet="${goalId}"]`)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    await until(() => expect(row()?.closest("[inert]")).toBeNull());

    click((await rightClick()).at(-1));
    await until(() => expect(root.querySelector(".app-toast--undo")).toBeTruthy());
    expect(getState().objectiveRecords).toEqual([]);
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, metaKey: false, bubbles: true, cancelable: true })); });
    await until(() => expect(posted.at(-1)).toEqual(["/api/v1/objectives/records/archive/undo", { targetId: goalId, archiveId: "archive-1" }]));
    await until(() => expect(getState().objectiveRecords.map(({ id }) => id)).toEqual([goalId]));
    expect(root.querySelector(".app-toast--undo")).toBeNull();
  });

  it("binds and releases a write-free ScreenStorage even when slots.shell.storage is null", async () => {
    const fixture = createCompanionFixture();
    const { slots } = createFakeScreenSlots({
      connections: [fixture.connection],
      home: fixture.connection,
      preferred: "home",
      withStorage: false,
    });
    expect(slots.shell.storage).toBeNull();
    expect(hasScreenStorage()).toBe(false);

    const localStorageSetSpy = vi.spyOn(Storage.prototype, "setItem");
    try {
      act(() => {
        target = openTarget("home");
        handle = mountCompanionChat(root, slots, {
          initialTarget: target,
          onOpenMainWindow: () => undefined,
          initialTheme: "dark",
          initialLocale: "en",
          onTalk: tell,
        });
      });
      await flushUi(60);

      expect(hasScreenStorage()).toBe(true);
      expect(localStorageSetSpy).not.toHaveBeenCalled();

      const closing = handle;
      handle = null;
      act(() => {
        closing?.unmount();
      });
      expect(hasScreenStorage()).toBe(false);
    } finally {
      localStorageSetSpy.mockRestore();
    }
  });

  it("follows which objectives are running on the active server only, over one stream, until it unmounts", async () => {
    const session = (sessionId: string, modelActivity: "working" | "not-working") => ({
      sessionId, cwdLabel: "beta", status: "running", createdAt: 1, chatActive: true, modelActivity,
    });
    const now = { home: "working", lab: "not-working" } as Record<"home" | "lab", "working" | "not-working">;
    const server = (id: "home" | "lab") => createFakeServerConnection({
      id, kind: id === "home" ? "home" : "remote", label: id, status: "open", access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/agent/state") return jsonResponse({ agentClis: [] });
        // Both servers hold a session with the same id.
        if (path === "/api/v1/agent/sessions") return jsonResponse({ sessions: [session("goal", now[id])] });
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const home = server("home");
    const lab = server("lab");
    const update = (connection: FakeServerConnection, modelActivity: "working" | "not-working", more: object = {}) =>
      act(() => connection.emitEvent("session:updated", JSON.stringify({ session: { ...session("goal", modelActivity), ...more } })));
    const goal = () => getState().objectiveRecordRuntime.goal;
    const { slots } = createFakeScreenSlots({ connections: [home, lab], home, preferred: "home" });
    act(() => {
      target = openTarget("home");
      handle = mountCompanionChat(root, slots, { initialTarget: target, onTalk: tell, onOpenMainWindow: vi.fn() });
    });
    await flushUi();
    expect(goal()).toEqual({ lifecycle: "live", activity: "running" });
    expect(getState().objectiveRecordRuntimeHydration).toBe("ready");
    update(home, "not-working", { attentionPending: true });
    expect(goal()).toEqual({ lifecycle: "live", activity: "awaiting" });

    // Closing and opening the chat does not pile up streams.
    const streams = home.openStreams.size;
    for (let i = 0; i < 3; i += 1) {
      act(() => tell({ type: "close" }));
      await flushUi();
      act(() => tell({ type: "chat" }));
      await flushUi();
    }
    expect(home.openStreams.size).toBe(streams);

    // The other server's session does not take over the one with the same id here.
    act(() => tell({ type: "chat" }, "lab"));
    await flushUi();
    expect(goal()).toEqual({ lifecycle: "live", activity: "idle" });
    expect(home.openStreams.size).toBe(0);
    update(home, "working");
    expect(goal()).toEqual({ lifecycle: "live", activity: "idle" });

    // What changed while away or while the stream was down is read again.
    now.home = "not-working";
    act(() => tell({ type: "chat" }, "home"));
    await flushUi();
    expect(goal()).toEqual({ lifecycle: "live", activity: "idle" });
    expect(home.openStreams.size).toBe(streams);
    act(() => { for (const stream of home.openStreams) stream.state.set("connecting"); });
    expect(getState().objectiveRecordRuntimeHydration).toBe("degraded");
    now.home = "working";
    act(() => { for (const stream of home.openStreams) stream.state.set("open"); });
    await flushUi();
    expect(goal()).toEqual({ lifecycle: "live", activity: "running" });
    expect(getState().objectiveRecordRuntimeHydration).toBe("ready");

    const closing = handle!;
    handle = null;
    act(() => { closing.unmount(); });
    expect(home.openStreams.size).toBe(0);
    expect(lab.openStreams.size).toBe(0);
  });

  it("knows a goal's Commander and members, not only the goal, and opens a started one in the main window", async () => {
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    const server = (id: "home" | "lab") => {
      const goal = {
        ...reviewObjective([]), id: `${id}-goal`, title: `${id} goal`, awaitingReview: false,
        commander: { started: true, sessionName: "commander" },
        members: [{ id: `${id}-member`, role: "Builder", sessionName: "builder" }],
      };
      const session = (sessionId: string, modelActivity: string) => ({
        sessionId, cwdLabel: "beta", status: "running", createdAt: 1, chatActive: true, modelActivity,
      });
      const ts = { createdAt: 1, updatedAt: 1 };
      return createFakeServerConnection({
        id, kind: id === "home" ? "home" : "remote", label: id, status: "open", access: "full",
        onRequest: async (path) => {
          if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [{ commodoreId: COMMODORE_B, alias: "Beta", label: "Beta", theaters: [] }] });
          if (path === "/api/v1/commodore/state") return jsonResponse(makeCommodoreView(COMMODORE_B, "Beta", THEATER_B));
          if (path === "/api/v1/objectives/state") return jsonResponse({ objectives: [goal], launch: { available: true } });
          if (path === "/api/v1/objectives/records") {
            return jsonResponse({ objectiveRecords: [{
              id: goal.id, commodoreId: COMMODORE_B, theaterId: THEATER_B, title: goal.title, ts, sessions: [{ id: `${id}-member`, ts }],
            }] });
          }
          if (path === "/api/v1/agent/state") return jsonResponse({ agentClis: [] });
          if (path === "/api/v1/agent/sessions") {
            if (id === "home") await answered;
            return jsonResponse({ sessions: [session(goal.id, "not-working"), session(`${id}-member`, "working")] });
          }
          return jsonResponse({ error: "not_found" }, 404);
        },
      });
    };
    const home = server("home");
    const lab = server("lab");
    const { slots } = createFakeScreenSlots({ connections: [home, lab], home, preferred: "home" });
    const onOpenMainWindow = vi.fn();
    act(() => {
      target = openTarget("home");
      handle = mountCompanionChat(root, slots, { initialTarget: target, onTalk: tell, onOpenMainWindow });
    });
    await flushUi();
    // Until the sessions are read, no one is taken to be resting.
    expect(runtimeHydration()).toBe("pending");
    answer();
    await flushUi();
    expect(runtimeHydration()).toBe("ready");
    const known = () => listedObjectiveSummaries().map(({ id, ownActivity, activity }) => [id, ownActivity ?? activity]);
    expect(known()).toEqual([["home-goal", "idle"], ["home-member", "running"]]);

    act(() => { openObjectiveFromCluster(THEATER_B, "home-goal"); });
    expect(onOpenMainWindow.mock.calls).toEqual([[{ connectionId: "home", objectiveId: "home-goal" }]]);

    act(() => tell({ type: "chat" }, "lab"));
    await flushUi();
    expect(known()).toEqual([["lab-goal", "idle"], ["lab-member", "running"]]);
  });

  it("shows in Flow which objectives are running and which wait for an answer", async () => {
    const goal = (id: string, title: string) => ({ ...reviewObjective([]), id, title, awaitingReview: false, commander: { started: true, sessionName: id } });
    const session = (sessionId: string, modelActivity: string) => ({
      sessionId, cwdLabel: "beta", status: "running", createdAt: 1, chatActive: true, modelActivity,
    });
    const home = createFakeServerConnection({
      id: "home", kind: "home", label: "Home", status: "open", access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true } }));
        if (path === "/api/v1/admiral/state") {
          return jsonResponse({
            enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 }, run: { phase: "idle", totals: {} },
            tasks: [], routines: [], delegations: [], activity: [], commodores: [],
          });
        }
        if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({ commodores: [{ commodoreId: COMMODORE_B, alias: "Beta", label: "Beta", theaters: [], run: { phase: "idle" } }] });
        }
        if (path === "/api/v1/commodore/state") return jsonResponse(makeCommodoreView(COMMODORE_B, "Beta", THEATER_B));
        if (path === "/api/v1/objectives/state") {
          return jsonResponse({ objectives: [goal("busy", "Busy goal"), goal("quiet", "Quiet goal")], launch: { available: true } });
        }
        if (path === "/api/v1/objectives/records") {
          return jsonResponse({ objectiveRecords: ["busy", "quiet"].map((id) => ({
            id, commodoreId: COMMODORE_B, theaterId: THEATER_B, title: id, ts: { createdAt: 1, updatedAt: 1 },
          })) });
        }
        if (path === "/api/v1/agent/state") return jsonResponse({ agentClis: [] });
        if (path === "/api/v1/agent/sessions") return jsonResponse({ sessions: [session("busy", "working"), session("quiet", "not-working")] });
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const { slots } = createFakeScreenSlots({ connections: [home], home, preferred: "home" });
    act(() => {
      target = openTarget("home");
      handle = mountCompanionChat(root, slots, { initialTarget: target, onTalk: tell, onOpenMainWindow: vi.fn() });
    });
    await flushUi();
    act(() => tell({ type: "flow" }));
    const card = (id: string) => root.querySelector(`[data-command-board-card="${id}"]`);
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(card("busy")).toBeTruthy();
      expect(card("quiet")).toBeTruthy();
      expect(card("busy")!.querySelector(".command-board-live-tag")).toBeTruthy();
    }, { timeout: 5_000 });
    expect(card("quiet")!.querySelector(".command-board-live-tag")).toBeNull();

    act(() => home.emitEvent("session:updated", JSON.stringify({ session: { ...session("quiet", "not-working"), attentionPending: true } })));
    await flushUi();
    expect(card("quiet")!.querySelector(".command-board-awaiting-tag")).toBeTruthy();
  });

  it("shows the cards of Flow at once when no Admiral stands in the window", async () => {
    // Without `animate` the board would skip its opening altogether.
    Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: () => ({ currentTime: 0, cancel: vi.fn(), updatePlaybackRate: vi.fn(), onfinish: null }) });
    try {
      const home = createFakeServerConnection({
        id: "home", kind: "home", label: "Home", status: "open", access: "full",
        onRequest: async (path) => {
          if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: false } }));
          if (path === "/api/v1/commodore/list") {
            return jsonResponse({ commodores: [{ commodoreId: COMMODORE_B, alias: "Beta", label: "Beta", theaters: [], run: { phase: "idle" } }] });
          }
          if (path === "/api/v1/commodore/state") return jsonResponse(makeCommodoreView(COMMODORE_B, "Beta", THEATER_B));
          if (path === "/api/v1/objectives/state") return jsonResponse({ objectives: [{ ...reviewObjective([]), id: "goal", title: "Goal" }], launch: { available: true } });
          if (path === "/api/v1/objectives/records") {
            return jsonResponse({ objectiveRecords: [{ id: "goal", commodoreId: COMMODORE_B, theaterId: THEATER_B, title: "Goal", ts: { createdAt: 1, updatedAt: 1 } }] });
          }
          if (path === "/api/v1/agent/state") return jsonResponse({ agentClis: [] });
          if (path === "/api/v1/agent/sessions") return jsonResponse({ sessions: [] });
          return jsonResponse({ error: "not_found" }, 404);
        },
      });
      const { slots } = createFakeScreenSlots({ connections: [home], home, preferred: "home" });
      act(() => {
        target = openTarget("home");
        handle = mountCompanionChat(root, slots, { initialTarget: target, onTalk: tell, onOpenMainWindow: vi.fn() });
      });
      act(() => tell({ type: "flow" }));
      await vi.waitFor(async () => {
        await flushUi(20);
        expect(root.querySelector('[data-command-board-card="goal"]')).toBeTruthy();
      }, { timeout: 5_000 });
      expect(root.querySelector(".companion-flow-admiral")).toBeNull();
      expect(root.querySelector("[data-flow-moving]")).toBeNull();
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "animate");
    }
  });

  it("reports a close on non-IME Escape, and releases focus when target closes", async () => {
    const fixture = createCompanionFixture({ admiral: true });
    const { slots } = createFakeScreenSlots({
      connections: [fixture.connection],
      home: fixture.connection,
      preferred: "home",
    });
    const heard: AdmiralTalkEvent[] = [];

    act(() => {
      handle = mountCompanionChat(root, slots, {
        initialTarget: openTarget("home"),
        onOpenMainWindow: vi.fn(),
        initialLocale: "ko",
        // Drawing the conversation says that no plan is on stage. Nothing else is said without the person.
        onTalk: (event) => { if (event.type !== "planning" || event.on) heard.push(event); },
      });
    });
    await flushUi(80);

    const composerInput = root.querySelector<HTMLElement>(".objectives-commodore-composer-input");
    expect(composerInput).not.toBeNull();
    act(() => { composerInput?.focus(); });

    // Escape during IME composition must NOT close the chat window.
    act(() => {
      const imeEsc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      Object.defineProperty(imeEsc, "isComposing", { value: true });
      window.dispatchEvent(imeEsc);
    });
    expect(heard).toEqual([]);

    // UnifiedMediaViewerHost mounts inside companion chat's popup root and consumes Escape before window close.
    act(() => {
      openUnifiedViewer({
        context: "chat-attachment",
        items: [{ id: "att-1", kind: "image", title: "preview.png", src: "data:image/png;base64,iVBORw0KGgo=" }],
      });
    });
    const viewer = root.querySelector<HTMLElement>(".console-area-popup-root .media-viewer");
    expect(viewer).not.toBeNull();
    expect(viewer?.querySelector(".media-viewer-close")?.getAttribute("aria-label")).toBe("닫기");
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(root.querySelector(".console-area-popup-root .media-viewer")).toBeNull();
    expect(heard).toEqual([]);
    resetUnifiedViewer();

    // Non-IME Escape asks the window's owner to close. Only Admiral's two ways may fold, so the composer keeps the focus until it does.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(heard).toEqual([{ type: "close" }]);
    expect(document.activeElement).toBe(composerInput);

    // Transitioning open -> false clears active composer focus so hidden window cannot trap input.
    act(() => {
      composerInput?.focus();
    });
    act(() => {
      handle?.setTarget(nextTarget(openTarget("home"), { type: "close" }));
    });
    await flushUi(40);
    expect(root.querySelector("[data-companion-chat-root]")?.getAttribute("data-open")).toBe("false");
    expect(root.contains(document.activeElement)).toBe(false);
  });
});

describe("PortalDockEntry world lifecycle and Rest World control", () => {
  let host: HTMLDivElement;
  let reactRoot: Root | null = null;

  beforeEach(() => {
    unloadTheWorld();
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    if (reactRoot) {
      const closing = reactRoot;
      reactRoot = null;
      act(() => {
        closing.unmount();
      });
    }
    unloadTheWorld();
    host.remove();
  });

  function createPortalDeps(): TheWorldCoreDeps {
    return {
      isEnabled: () => true,
      subscribeEnabled: () => () => undefined,
      commodore: {
        language: () => "ko",
        read: () => ({ view: null, asks: [], active: false, turning: false }),
        subscribe: () => () => undefined,
        load: async () => undefined,
        open: () => undefined,
      } as unknown as TheWorldCoreDeps["commodore"],
      readCommodores: () => [],
      subscribeCommodores: () => () => undefined,
      clusters: {
        get: () => [],
        subscribe: () => () => undefined,
      },
      readObjectiveRecords: () => [],
      subscribeObjectiveRecords: () => () => undefined,
      getViewedCommodoreId: () => null,
      getActiveObjectiveId: () => null,
      isReducedMotion: () => true,
      isLowerUnfocusedFrameRate: () => false,
      getAvatarFuzz: () => 1,
      openCommodoreInConsole: () => undefined,
      openObjectiveInConsole: () => undefined,
      sendMessageToCommodore: async () => ({ ok: true }),
      sendMessageToObjective: async () => ({ ok: true }),
    };
  }

  it("distinguishes closed/open/suspended highlight states, shows crescent Rest World without Companion chip, and unloads cleanly", () => {
    const deps = createPortalDeps();

    reactRoot = createRoot(host);
    act(() => {
      reactRoot?.render(<PortalDockEntry deps={deps} locale="ko" />);
    });

    // Closed state: no crescent rest button, no companion chip, neutral state attribute.
    const portalBtn = () => host.querySelector<HTMLButtonElement>(".the-world-portal-btn")!;
    expect(portalBtn().dataset.worldState).toBe("closed");
    expect(host.querySelector("[data-world-rest-btn]")).toBeNull();
    expect(host.querySelector("[data-companion-entry-chip]")).toBeNull();
    expect(document.querySelector("[data-companion-entry-guide]")).toBeNull();

    // Enter The World -> foreground open/diving highlight + sibling crescent Rest World button.
    act(() => {
      portalBtn().click();
    });
    expect(portalBtn().dataset.worldState).toBe("open");
    expect(portalBtn().classList.contains("is-active")).toBe(true);
    const restBtn = host.querySelector<HTMLButtonElement>("[data-world-rest-btn]");
    expect(restBtn).not.toBeNull();
    expect(host.querySelector("[data-companion-entry-chip]")).toBeNull();
    expect(portalBtn().contains(restBtn)).toBe(false);
    expect(restBtn?.textContent).toContain("월드 재우기");

    // Suspend to background -> distinct suspended highlight while staying loaded & keeping crescent button.
    act(() => {
      suspendTheWorld();
    });
    expect(getWorldStoreSnapshot().lifecycle).toBe("suspended");
    expect(portalBtn().dataset.worldState).toBe("suspended");
    expect(portalBtn().classList.contains("is-suspended")).toBe(true);
    expect(portalBtn().classList.contains("is-active")).toBe(false);
    expect(host.querySelector("[data-world-rest-btn]")).not.toBeNull();

    // Compact sidebar keeps The World button and crescent Rest World button.
    act(() => {
      reactRoot?.render(<PortalDockEntry deps={deps} compact locale="ko" />);
    });
    expect(host.querySelector(".the-world-portal-compact")).not.toBeNull();
    expect(host.querySelector("[data-world-rest-btn]")).not.toBeNull();
    expect(host.querySelector("[data-companion-entry-chip]")).toBeNull();

    act(() => {
      reactRoot?.render(<PortalDockEntry deps={deps} locale="ko" />);
    });

    // Clicking portal while suspended resumes without unloading (resumeDive === true).
    act(() => {
      portalBtn().click();
    });
    expect(getWorldStoreSnapshot().lifecycle).toBe("diving");
    expect(getWorldStoreSnapshot().resumeDive).toBe(true);

    // Clicking crescent Rest World explicitly unloads to closed and removes highlight & button.
    act(() => {
      host.querySelector<HTMLButtonElement>("[data-world-rest-btn]")?.click();
    });
    expect(getWorldStoreSnapshot().lifecycle).toBe("closed");
    expect(portalBtn().dataset.worldState).toBe("closed");
    expect(host.querySelector("[data-world-rest-btn]")).toBeNull();

    // Clean up for isolation
    unloadTheWorld();
  });
});

function makeGlobalSettingsState(
  overrides: Partial<Omit<GlobalSettingsState, "experiments">> & {
    readonly experiments?: Partial<ConsoleExperimentSettings>;
  } = {},
): GlobalSettingsState {
  const { experiments, ...rest } = overrides;
  return {
    consolePortMode: "dynamic",
    consoleStaticPort: null,
    seenFeatureTours: ["commissioning"],
    theme: "dark",
    sideBarDoubleClickOpen: false,
    lightMotion: false,
    avatarFuzz: 1.05,
    sidebarCommanderAvatar: true,
    sidebarHideCommanders: false,
    commodoreChatWidth: "full",
    lowerUnfocusedFrameRate: true,
    taskforceBubbleColor: false,
    shortcuts: {},
    fonts: DEFAULT_FONTS,
    uiFont: { source: "builtin", id: "manrope", size: 14 },
    language: "ko",
    archiveRetentionDays: null,
    ...rest,
    experiments: {
      ...DEFAULT_EXPERIMENT_SETTINGS,
      ...(experiments ?? {}),
    },
  };
}

interface FakeCompanionControlHarness {
  readonly controls: DesktopCompanionControls;
  readonly enabledSlot: ReturnType<typeof createFakeSlotValue<boolean>>;
  readonly setEnabledSpy: ReturnType<typeof vi.fn>;
  readonly enterSpy: ReturnType<typeof vi.fn>;
  readonly isSessionActive: () => boolean;
}

function createFakeCompanionControls(initialEnabled: boolean): FakeCompanionControlHarness {
  const enabledSlot = createFakeSlotValue<boolean>(initialEnabled);
  let sessionActive = false;
  const setEnabledSpy = vi.fn((next: boolean) => {
    const normalized = next === true;
    enabledSlot.set(normalized);
    if (!normalized) {
      sessionActive = false;
    }
  });
  const enterSpy = vi.fn(() => {
    if (enabledSlot.get()) {
      sessionActive = true;
    }
  });
  return {
    controls: {
      enabled: enabledSlot,
      setEnabled: setEnabledSpy,
      enter: enterSpy,
    },
    enabledSlot,
    setEnabledSpy,
    enterSpy,
    isSessionActive: () => sessionActive,
  };
}

function withCompanionSlot(slots: ScreenSlots, companion: DesktopCompanionControls | null): ScreenSlots {
  return {
    ...slots,
    shell: {
      ...slots.shell,
      companion,
    },
  };
}

describe("Decision 3e9d4e58: Desktop Companion as child of The World", () => {
  let host: HTMLDivElement;
  let reactRoot: Root | null = null;
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    if (reactRoot) {
      const closing = reactRoot;
      reactRoot = null;
      act(() => {
        closing.unmount();
      });
    }
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    exitTheWorld({ reducedMotion: true });
    host.remove();
  });

  it("renders Companion nested below The World, disables it with localized notice when World is OFF without auto-enabling parent, hides on non-Desktop shells, and disables Companion when World turns OFF", async () => {
    const companion = createFakeCompanionControls(false);
    const savedExperiments: ConsoleExperimentSettings[] = [];
    const conn = createFakeServerConnection({
      id: "home-settings-test",
      kind: "home",
      status: "open",
      onRequest: async (path, init) => {
        if (path === "/api/v1/computer-use") {
          return jsonResponse({ supported: false, host: "unmanaged", helperAvailable: false, os: "darwin" });
        }
        if (path === "/api/v1/settings/global" && init?.method === "PUT") {
          const body = JSON.parse(String(init.body ?? "{}")) as { experiments?: ConsoleExperimentSettings };
          if (body.experiments) savedExperiments.push(body.experiments);
          return jsonResponse({
            state: makeGlobalSettingsState({ experiments: body.experiments }),
          });
        }
        return jsonResponse({});
      },
    });
    const bundle = createFakeScreenSlots({ connections: [conn], home: conn, withStorage: true });
    const screenStorage = createScreenStorage({ backend: bundle.slots.shell.storage });
    const serverStore = createServerStore({ connection: conn, screenStorage });
    cleanups.push(() => serverStore.dispose());
    cleanups.push(() => screenStorage.dispose());
    cleanups.push(bindScreenStorageForTest(screenStorage));
    cleanups.push(bindActiveServerForTest(serverStore));
    cleanups.push(bindScreenSlotsForTest(withCompanionSlot(bundle.slots, companion.controls)));

    const offStateKo = makeGlobalSettingsState({ language: "ko", experiments: { theWorld: false } });
    hydrateGlobalSettings(offStateKo);

    reactRoot = createRoot(host);
    act(() => {
      reactRoot?.render(<ExperimentsSection state={offStateKo} saving={false} />);
    });

    // Placed directly below The World row inside the experiments card.
    const rows = Array.from(host.querySelectorAll<HTMLElement>(".global-settings-row.experiments-row"));
    const worldIdx = rows.findIndex((row) => row.querySelector('input[aria-label="더 월드 (The World)"]'));
    const companionIdx = rows.findIndex((row) => row.hasAttribute("data-companion-sub-row"));
    expect(worldIdx).toBeGreaterThanOrEqual(0);
    expect(companionIdx).toBe(worldIdx + 1);

    // World OFF + Companion OFF -> actually disabled, unchecked, localized Korean notice shown.
    const companionToggleOff = host.querySelector<HTMLInputElement>('input[aria-label="데스크톱 컴패니언"]');
    expect(companionToggleOff).not.toBeNull();
    expect(companionToggleOff?.disabled).toBe(true);
    expect(companionToggleOff?.checked).toBe(false);
    expect(rows[companionIdx]?.querySelector('[role="status"]')?.textContent).toBe("켜려면 더 월드를 먼저 켜 주세요.");

    // Clicking disabled Companion toggle must neither enable Companion nor force The World ON.
    act(() => {
      companionToggleOff?.click();
    });
    expect(companion.setEnabledSpy).not.toHaveBeenCalled();
    expect(savedExperiments).toHaveLength(0);

    // World OFF + legacy persisted Companion ON -> still visually unchecked & disabled with notice.
    act(() => {
      companion.enabledSlot.set(true);
    });
    expect(companionToggleOff?.disabled).toBe(true);
    expect(companionToggleOff?.checked).toBe(false);

    // English localized notice check.
    const offStateEn = makeGlobalSettingsState({ language: "en", experiments: { theWorld: false } });
    act(() => {
      hydrateGlobalSettings(offStateEn);
      reactRoot?.render(<ExperimentsSection state={offStateEn} saving={false} />);
    });
    const companionRowEn = host.querySelector<HTMLElement>("[data-companion-sub-row]");
    expect(companionRowEn?.querySelector('[role="status"]')?.textContent).toBe("Turn on The World to enable Desktop Companion.");
    const companionToggleEn = host.querySelector<HTMLInputElement>('input[aria-label="Desktop Companion"]');
    expect(companionToggleEn?.disabled).toBe(true);
    expect(companionToggleEn?.checked).toBe(false);

    // Turning The World ON does NOT auto-enable Companion.
    act(() => {
      companion.enabledSlot.set(false);
      hydrateGlobalSettings(offStateKo);
      reactRoot?.render(<ExperimentsSection state={offStateKo} saving={false} />);
    });
    const worldToggleOff = host.querySelector<HTMLInputElement>('input[aria-label="더 월드 (The World)"]');
    await act(async () => {
      worldToggleOff?.click();
      await Promise.resolve();
    });
    expect(savedExperiments.at(-1)?.theWorld).toBe(true);
    expect(companion.setEnabledSpy).not.toHaveBeenCalled();

    // World ON + Companion OFF -> enabled, unchecked, no notice; toggling enables Companion without entering.
    const onStateKo = makeGlobalSettingsState({ language: "ko", experiments: { theWorld: true } });
    act(() => {
      hydrateGlobalSettings(onStateKo);
      reactRoot?.render(<ExperimentsSection state={onStateKo} saving={false} />);
    });
    const companionToggleOn = host.querySelector<HTMLInputElement>('input[aria-label="데스크톱 컴패니언"]');
    expect(companionToggleOn?.disabled).toBe(false);
    expect(companionToggleOn?.checked).toBe(false);
    expect(host.querySelector('[data-companion-sub-row] [role="status"]')).toBeNull();

    act(() => {
      companionToggleOn?.click();
    });
    expect(companion.setEnabledSpy).toHaveBeenCalledWith(true);
    expect(companion.enterSpy).not.toHaveBeenCalled();
    expect(companionToggleOn?.checked).toBe(true);

    // World ON + Companion ON -> turning The World OFF disables Companion & terminates any session.
    companion.controls.enter();
    expect(companion.isSessionActive()).toBe(true);
    const worldToggleOn = host.querySelector<HTMLInputElement>('input[aria-label="더 월드 (The World)"]');
    act(() => {
      worldToggleOn?.click();
    });
    expect(companion.setEnabledSpy).toHaveBeenCalledWith(false);
    expect(companion.isSessionActive()).toBe(false);

    // Non-Desktop shell (slots.shell.companion === null) hides the Companion row completely.
    cleanups.push(bindScreenSlotsForTest(withCompanionSlot(bundle.slots, null)));
    act(() => {
      reactRoot?.render(<ExperimentsSection state={onStateKo} saving={false} />);
    });
    expect(host.querySelector("[data-companion-sub-row]")).toBeNull();
  });

  it("gates PortalDockEntry row by theWorld without rendering any Companion chip across all (theWorld, companion) combinations", async () => {
    // Wait for any previous test's reduced-motion exit transition (180ms) to settle back to closed.
    await new Promise((resolve) => setTimeout(resolve, 220));
    const companion = createFakeCompanionControls(true);
    const bundle = createFakeScreenSlots({ withStorage: true });
    const screenStorage = createScreenStorage({ backend: bundle.slots.shell.storage });
    cleanups.push(() => screenStorage.dispose());
    cleanups.push(bindScreenStorageForTest(screenStorage));
    cleanups.push(bindScreenSlotsForTest(withCompanionSlot(bundle.slots, companion.controls)));

    const registry = await loadFeatureRegistry();
    const portalEntry = registry.sidebarTopEntries.find((entry) => entry.id === "the-world:portal");
    expect(portalEntry).toBeDefined();

    // World OFF + Companion ON -> The World row does not appear.
    hydrateGlobalSettings(makeGlobalSettingsState({ experiments: { theWorld: false } }));
    reactRoot = createRoot(host);
    act(() => {
      reactRoot?.render(<>{portalEntry?.render({ compact: false })}</>);
    });
    expect(registry.theWorld.isEnabled()).toBe(false);
    expect(host.querySelector(".the-world-portal-btn")).toBeNull();
    expect(host.querySelector("[data-companion-entry-chip]")).toBeNull();

    // World ON + Companion OFF -> The World row visible, NO chip.
    act(() => {
      companion.enabledSlot.set(false);
      hydrateGlobalSettings(makeGlobalSettingsState({ experiments: { theWorld: true } }));
    });
    expect(host.querySelector(".the-world-portal-btn")).not.toBeNull();
    expect(host.querySelector("[data-companion-entry-chip]")).toBeNull();

    // World ON + Companion ON -> The World row visible, STILL no sidebar Companion chip or guide.
    act(() => {
      companion.enabledSlot.set(true);
    });
    expect(host.querySelector(".the-world-portal-btn")).not.toBeNull();
    expect(host.querySelector("[data-companion-entry-chip]")).toBeNull();
    expect(document.querySelector("[data-companion-entry-guide]")).toBeNull();
    expect(companion.enterSpy).not.toHaveBeenCalled();

    // Non-Desktop shell (companion: null) + World ON -> row visible, no chip.
    cleanups.push(bindScreenSlotsForTest(withCompanionSlot(bundle.slots, null)));
    act(() => {
      reactRoot?.render(<>{portalEntry?.render({ compact: false })}</>);
    });
    expect(host.querySelector(".the-world-portal-btn")).not.toBeNull();
    expect(host.querySelector("[data-companion-entry-chip]")).toBeNull();
  });

  it("shows the one-time Desktop Companion entry hint in Settings until marked seen, never renders a sidebar popover, and never exposes it on web", async () => {
    const companion = createFakeCompanionControls(false);
    const bundle = createFakeScreenSlots({ withStorage: true });
    const screenStorage = createScreenStorage({ backend: bundle.slots.shell.storage });
    cleanups.push(() => {
      screenStorage.dispose();
    });
    cleanups.push(bindScreenStorageForTest(screenStorage));
    cleanups.push(bindScreenSlotsForTest(withCompanionSlot(bundle.slots, companion.controls)));

    const registry = await loadFeatureRegistry();
    const portalEntry = registry.sidebarTopEntries.find((entry) => entry.id === "the-world:portal");
    expect(portalEntry).toBeDefined();

    const settingsState = makeGlobalSettingsState({ experiments: { theWorld: true } });
    hydrateGlobalSettings(settingsState);

    reactRoot = createRoot(host);
    act(() => {
      reactRoot?.render(
        <>
          {portalEntry?.render({ compact: false })}
          <ExperimentsSection state={settingsState} saving={false} />
        </>,
      );
    });
    expect(document.querySelector("[data-companion-entry-guide]")).toBeNull();
    expect(host.querySelector("[data-companion-settings-entry-hint]")).toBeNull();

    // Activate Companion for the first time -> Settings inline hint appears; no sidebar popover or chip renders.
    act(() => {
      companion.enabledSlot.set(true);
    });
    const settingsHint = host.querySelector("[data-companion-settings-entry-hint]");
    expect(settingsHint).not.toBeNull();
    expect(settingsHint?.textContent).toContain("데스크톱 컴패니언으로 전환");
    expect(settingsHint?.textContent).toContain("Fleet Console");
    expect(host.querySelector("[data-companion-entry-chip]")).toBeNull();
    expect(document.querySelector("[data-companion-entry-guide]")).toBeNull();

    // Marking seen (e.g. via mount-screen onEnter) persists COMPANION_ENTRY_GUIDE_SEEN_KEY immediately to shell.storage.
    act(() => {
      markCompanionEntryGuideSeen();
    });
    expect(host.querySelector("[data-companion-settings-entry-hint]")).toBeNull();
    expect(bundle.slots.shell.storage?.get(COMPANION_ENTRY_GUIDE_SEEN_KEY)).toBe("1");

    // Re-enabling Companion does NOT show the hint again.
    act(() => {
      companion.enabledSlot.set(false);
    });
    act(() => {
      companion.enabledSlot.set(true);
    });
    expect(host.querySelector("[data-companion-settings-entry-hint]")).toBeNull();

    // Remounting with the same persisted shell.storage (simulated Desktop restart) does NOT repeat the hint.
    act(() => {
      reactRoot?.unmount();
    });
    const restartedStorage = createScreenStorage({ backend: bundle.slots.shell.storage });
    cleanups.push(() => restartedStorage.dispose());
    cleanups.push(bindScreenStorageForTest(restartedStorage));
    reactRoot = createRoot(host);
    act(() => {
      reactRoot?.render(<ExperimentsSection state={settingsState} saving={false} />);
    });
    expect(host.querySelector("[data-companion-settings-entry-hint]")).toBeNull();

    // Web / non-companion shell (companion: null) never shows the hint and never writes to storage.
    bundle.slots.shell.storage?.set(COMPANION_ENTRY_GUIDE_SEEN_KEY, null);
    const webStorage = createScreenStorage({ backend: bundle.slots.shell.storage });
    cleanups.push(() => webStorage.dispose());
    cleanups.push(bindScreenStorageForTest(webStorage));
    cleanups.push(bindScreenSlotsForTest(withCompanionSlot(bundle.slots, null)));
    act(() => {
      reactRoot?.render(
        <>
          {portalEntry?.render({ compact: false })}
          <ExperimentsSection state={settingsState} saving={false} />
        </>,
      );
    });
    expect(host.querySelector(".the-world-portal-btn")).not.toBeNull();
    expect(host.querySelector("[data-companion-entry-chip]")).toBeNull();
    expect(document.querySelector("[data-companion-entry-guide]")).toBeNull();
    expect(host.querySelector("[data-companion-settings-entry-hint]")).toBeNull();
    expect(bundle.slots.shell.storage?.get(COMPANION_ENTRY_GUIDE_SEEN_KEY)).toBeNull();
  });

  it("preserves persisted companion setting while initial global settings are unloaded or failed, and terminates an active session in a hidden main renderer when home The World turns OFF", async () => {
    window.history.replaceState(null, "", "/objectives");
    const prevGetAnimations = (document as unknown as { getAnimations?: unknown }).getAnimations;
    Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: () => [] });
    const prevMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
    cleanups.push(() => {
      if (prevGetAnimations === undefined) delete (document as unknown as { getAnimations?: unknown }).getAnimations;
      else Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
      Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: prevMatchMedia });
    });
    const companion = createFakeCompanionControls(true);
    let resolveInitialSettings: ((response: Response) => void) | null = null;
    const homeSettingsDeferred = new Promise<Response>((resolve) => {
      resolveInitialSettings = resolve;
    });

    const homeConn = createFakeServerConnection({
      id: "home-companion-sync",
      kind: "home",
      label: "Home Console",
      status: "open",
      onRequest: async (path) => {
        if (path === "/api/v1/settings/global") {
          return homeSettingsDeferred;
        }
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({
            commodores: [{ commodoreId: COMMODORE_A, label: "Alpha", theaters: [], run: { phase: "idle" } }],
            order: [COMMODORE_A],
          });
        }
        if (path.startsWith("/api/v1/objectives/records")) {
          return jsonResponse({ records: [] });
        }
        if (path.startsWith("/api/v1/admiral/")) return jsonResponse({ error: "not_found" }, 404);
        if (path.startsWith("/api/v1/updates")) {
          return jsonResponse({ status: "idle" });
        }
        return jsonResponse({});
      },
    });
    const remoteConn = createFakeServerConnection({
      id: "remote-companion-sync",
      kind: "remote",
      label: "Remote Console",
      status: "open",
      onRequest: async (path) => {
        if (path === "/api/v1/settings/global") {
          return jsonResponse(makeGlobalSettingsState({ experiments: { theWorld: false } }));
        }
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({ commodores: [], order: [] });
        }
        return jsonResponse({});
      },
    });
    const popupRoot = document.createElement("div");
    document.body.appendChild(popupRoot);
    cleanups.push(() => popupRoot.remove());

    const bundle = createFakeScreenSlots({
      connections: [homeConn, remoteConn],
      home: homeConn,
      popupRoot,
      withStorage: true,
    });
    let mounted!: ReturnType<typeof mountScreenForTest>;
    act(() => {
      mounted = mountScreenForTest(host, withCompanionSlot(bundle.slots, companion.controls));
    });
    cleanups.push(() => {
      act(() => {
        mounted.unmount();
      });
    });

    // Phase 1: Initial settings still pending (state === null) -> MUST NOT erase persisted companion.enabled.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(companion.setEnabledSpy).not.toHaveBeenCalled();
    expect(companion.enabledSlot.get()).toBe(true);

    // Phase 2: Initial load failure while state === null -> still MUST NOT erase persisted companion.enabled.
    act(() => {
      failGlobalSettingsLoad(new Error("transient boot failure"));
    });
    expect(companion.setEnabledSpy).not.toHaveBeenCalled();
    expect(companion.enabledSlot.get()).toBe(true);

    // Phase 3: Home settings resolve with theWorld: true -> App mounts, Companion stays enabled & enters session.
    await act(async () => {
      resolveInitialSettings?.(jsonResponse(makeGlobalSettingsState({ experiments: { theWorld: true, admiral: true } })));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(companion.setEnabledSpy).not.toHaveBeenCalled();
    expect(companion.enabledSlot.get()).toBe(true);

    companion.controls.enter();
    expect(companion.isSessionActive()).toBe(true);

    // Simulate hidden main window (tray) with Settings modal closed.
    const originalHidden = Object.getOwnPropertyDescriptor(document, "hidden");
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    cleanups.push(() => {
      if (originalHidden) Object.defineProperty(document, "hidden", originalHidden);
      else delete (document as { hidden?: boolean }).hidden;
    });
    expect(document.hidden).toBe(true);
    expect(host.querySelector("[data-companion-sub-row]")).toBeNull();

    // Phase 4: Switching to a remote server whose theWorld is false must NOT disable home Companion.
    await act(async () => {
      mounted.servers.select(remoteConn.id);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(companion.setEnabledSpy).not.toHaveBeenCalled();
    expect(companion.isSessionActive()).toBe(true);

    // Phase 5: Home server's theWorld turns OFF (while main renderer is hidden & Settings unmounted)
    // -> terminates the active Companion session immediately.
    await act(async () => {
      mounted.servers.select(homeConn.id);
      await Promise.resolve();
    });
    act(() => {
      hydrateGlobalSettings(makeGlobalSettingsState({ experiments: { theWorld: false } }));
    });
    expect(companion.setEnabledSpy).toHaveBeenCalledWith(false);
    expect(companion.enabledSlot.get()).toBe(false);
    expect(companion.isSessionActive()).toBe(false);
  });

  it("never leaves an empty desktop: pairs Companion with The World and handles older servers", async () => {
    window.history.replaceState(null, "", "/objectives");
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false, media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined,
      addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
    }));
    const prevGetAnimations = (document as unknown as { getAnimations?: unknown }).getAnimations;
    Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: () => [] });
    cleanups.push(() => {
      vi.unstubAllGlobals();
      Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
    });
    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });

    /** 한 번의 앱 실행. `device`를 넘기면 같은 기기에서 다시 켠 것이다. */
    const launch = async (
      experiments: { theWorld: boolean; admiral: boolean },
      options: { enabled?: boolean; device?: ScreenSlots["shell"]["storage"]; save?: () => Response; remoteFirst?: boolean } = {},
    ) => {
      let saved = experiments;
      const puts: string[] = [];
      const serve = (id: string, kind: "home" | "remote") => createFakeServerConnection({
        id, kind, label: id, status: "open",
        onRequest: async (path, init) => {
          if (path === "/api/v1/settings/global") {
            if ((init?.method ?? "GET").toUpperCase() !== "GET") {
              const next = (JSON.parse(String(init?.body)) as { experiments?: typeof saved }).experiments;
              if (!next) return jsonResponse({ state: makeGlobalSettingsState({ experiments: saved }) });
              puts.push(id);
              if (options.save) return options.save();
              saved = { ...saved, ...next };
              return jsonResponse({ state: makeGlobalSettingsState({ experiments: saved }) });
            }
            return jsonResponse(makeGlobalSettingsState({ experiments: kind === "home" ? saved : { theWorld: false, admiral: false } }));
          }
          if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [], order: [] });
          if (path.startsWith("/api/v1/admiral/")) return jsonResponse({ error: "not_found" }, 404);
          return jsonResponse({});
        },
      });
      const home = serve("pair-home", "home");
      const remote = serve("pair-remote", "remote");
      const companion = createFakeCompanionControls(options.enabled ?? true);
      const bundle = createFakeScreenSlots({ connections: [home, remote], home, popupRoot: host, withStorage: true });
      const slots = withCompanionSlot(bundle.slots, companion.controls);
      const device = options.device ?? slots.shell.storage;
      const target = document.createElement("div");
      document.body.appendChild(target);
      let mounted!: ReturnType<typeof mountScreenForTest>;
      act(() => { mounted = mountScreenForTest(target, { ...slots, shell: { ...slots.shell, storage: device } }); });
      if (options.remoteFirst) act(() => { mounted.servers.select(remote.id); });
      await settle();
      let live = true;
      const quit = () => {
        if (!live) return;
        live = false;
        act(() => { mounted.unmount(); });
        target.remove();
      };
      cleanups.push(quit);
      const push = async (next: { theWorld: boolean; admiral: boolean }) => {
        act(() => home.emitEvent("settings:experiments", JSON.stringify({ experiments: next })));
        await settle();
      };
      return { companion, puts, device, saved: () => saved, push, quit };
    };

    // Current servers already offer Admiral. Only The World follows Companion.
    const updated = await launch({ theWorld: true, admiral: true });
    expect(updated.puts).toEqual([]);
    expect(updated.companion.enabledSlot.get()).toBe(true);
    await updated.push({ theWorld: false, admiral: true });
    expect(updated.companion.enabledSlot.get()).toBe(false);
    updated.quit();

    const again = await launch({ theWorld: false, admiral: true }, { device: updated.device });
    expect(again.companion.enabledSlot.get()).toBe(false);
    expect(again.puts).toEqual([]);
    act(() => { again.companion.enabledSlot.set(true); });
    await settle();
    expect(again.saved().theWorld).toBe(true);
    expect(again.companion.enabledSlot.get()).toBe(true);
    again.quit();

    const older = await launch({ theWorld: true, admiral: false });
    expect(older.puts).toEqual([]);
    expect(older.companion.enabledSlot.get()).toBe(false);
    older.quit();

    const failed = await launch({ theWorld: false, admiral: true }, { enabled: false, save: () => jsonResponse({ error: "io" }, 500) });
    act(() => { failed.companion.enabledSlot.set(true); });
    await settle();
    expect(failed.companion.enabledSlot.get()).toBe(false);
    failed.quit();
    const half = await launch({ theWorld: false, admiral: true }, {
      enabled: false,
      save: () => jsonResponse({ state: makeGlobalSettingsState({ experiments: { theWorld: true, admiral: false } }) }),
    });
    act(() => { half.companion.enabledSlot.set(true); });
    await settle();
    expect(half.puts).toEqual(["pair-home"]);
    expect(half.companion.enabledSlot.get()).toBe(false);
    half.quit();

    // While a remote server is on screen, only the home server's settings count.
    const remote = await launch({ theWorld: true, admiral: true }, { remoteFirst: true });
    // 뒤에 있는 홈 서버의 읽기는 보이는 서버의 첫 화면이 끝난 뒤에 나간다.
    await vi.waitFor(async () => { await settle(); expect(remote.companion.enabledSlot.get()).toBe(true); }, { timeout: 10_000 });
    expect(remote.puts).toEqual([]);
    await settle();
    expect(remote.saved().admiral).toBe(true);
    expect(remote.companion.enabledSlot.get()).toBe(true);
    await vi.waitFor(async () => {
      await remote.push({ theWorld: true, admiral: false });
      expect(remote.companion.enabledSlot.get()).toBe(false);
    }, { timeout: 10_000 });
  });

  it("P1: companion entry (window close / shortcut / tray) unloads suspended The World across multi-server buckets via closed path while keeping #3008 in-Console suspend intact", async () => {
    const origGetAnimations = (document as { getAnimations?: () => Animation[] }).getAnimations;
    if (typeof origGetAnimations !== "function") {
      (document as { getAnimations?: () => Animation[] }).getAnimations = () => [];
      cleanups.push(() => { delete (document as { getAnimations?: () => Animation[] }).getAnimations; });
    }
    const origMatchMedia = window.matchMedia;
    if (typeof origMatchMedia !== "function") {
      window.matchMedia = ((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      })) as typeof window.matchMedia;
      cleanups.push(() => { (window as { matchMedia?: typeof window.matchMedia }).matchMedia = origMatchMedia; });
    }
    const enterListeners = new Set<() => void>();
    const homeConn = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "Local",
      status: "open",
      access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/settings/global") {
          return jsonResponse(makeGlobalSettingsState({ experiments: { theWorld: true } }));
        }
        if (path.startsWith("/api/v1/admiral/")) return jsonResponse({ error: "not_found" }, 404);
        return jsonResponse({});
      },
    });
    const remoteConn = createFakeServerConnection({
      id: "remote-1",
      kind: "remote",
      label: "Remote",
      status: "open",
      access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/settings/global") {
          return jsonResponse(makeGlobalSettingsState({ experiments: { theWorld: true } }));
        }
        if (path.startsWith("/api/v1/admiral/")) return jsonResponse({ error: "not_found" }, 404);
        return jsonResponse({});
      },
    });
    const enabledSlot = createFakeSlotValue(true);
    const companionControls: DesktopCompanionControls = {
      enabled: enabledSlot,
      setEnabled: vi.fn(),
      enter: vi.fn(),
      onEnter: (listener) => {
        enterListeners.add(listener);
        return () => { enterListeners.delete(listener); };
      },
    };
    const { slots: baseSlots } = createFakeScreenSlots({
      connections: [homeConn, remoteConn],
      home: homeConn,
      preferred: "home",
      withStorage: true,
    });
    const slots: ScreenSlots = {
      ...baseSlots,
      shell: {
        ...baseSlots.shell,
        companion: companionControls,
      },
    };

    const host = document.createElement("div");
    document.body.appendChild(host);
    cleanups.push(() => host.remove());

    let mounted!: ReturnType<typeof mountScreenForTest>;
    act(() => {
      mounted = mountScreenForTest(host, slots);
    });
    cleanups.push(() => {
      unloadAllTheWorlds();
      act(() => { mounted.unmount(); });
    });

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    // Enter The World and suspend it (in-Console #3008 residency)
    act(() => {
      enterTheWorld({ reducedMotion: true });
      suspendTheWorld();
    });
    expect(getWorldStoreSnapshot().lifecycle).toBe("suspended");

    // In-Console screen switch (without companion entry) preserves #3008 suspended residency on active server.
    const homeStore = mounted.servers.get("home")!;
    const remoteStore = mounted.servers.get("remote-1")!;
    expect(getWorldStoreSnapshot(homeStore).lifecycle).toBe("suspended");

    // Render PortalDockEntry and verify suspended state + Rest World button are visible
    const dockHost = document.createElement("div");
    document.body.appendChild(dockHost);
    cleanups.push(() => dockHost.remove());
    const dockRoot = createRoot(dockHost);
    cleanups.push(() => act(() => { dockRoot.unmount(); }));
    const deps: TheWorldCoreDeps = {
      isEnabled: () => true,
      subscribeEnabled: () => () => undefined,
      isReducedMotion: () => true,
      readCommodores: () => [],
      subscribeCommodores: () => () => undefined,
      getActiveObjectiveId: () => null,
      getViewedCommodoreId: () => null,
      clusters: { get: () => [], subscribe: () => () => undefined },
      commodore: {
        read: () => ({ asks: [] }),
        subscribe: () => () => undefined,
        language: () => "ko",
      },
    } as unknown as TheWorldCoreDeps;
    act(() => {
      dockRoot.render(<PortalDockEntry deps={deps} locale="ko" />);
    });
    expect(dockHost.querySelector("[data-world-state]")?.getAttribute("data-world-state")).toBe("suspended");
    expect(dockHost.querySelector("[data-world-rest-btn]")).not.toBeNull();

    // Also open a second server's world bucket (multi-server coverage)
    await act(async () => {
      mounted.servers.select("remote-1");
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    act(() => {
      enterTheWorld({ reducedMotion: true });
    });
    expect(getWorldStoreSnapshot(remoteStore).lifecycle).toBe("diving");
    await act(async () => {
      mounted.servers.select("home");
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    act(() => {
      enterTheWorld({ reducedMotion: true });
      suspendTheWorld();
    });
    expect(getWorldStoreSnapshot(homeStore).lifecycle).toBe("suspended");

    // Trigger Companion entry via onEnter (simulating main window close / Alt+Shift+M / tray)
    act(() => {
      for (const listener of enterListeners) listener();
    });

    // Both server buckets transition to closed, and PortalDockEntry matches Rest World state
    expect(getWorldStoreSnapshot(homeStore).lifecycle).toBe("closed");
    expect(getWorldStoreSnapshot(remoteStore).lifecycle).toBe("closed");
    expect(dockHost.querySelector("[data-world-state]")?.getAttribute("data-world-state")).toBe("closed");
    expect(dockHost.querySelector("[data-world-rest-btn]")).toBeNull();
  });

  it("P1: 8 repeated open/close cycles produce 0 EventTarget listener growth", async () => {
    const activeListeners = new Map<string, { target: EventTarget; type: string }>();
    const origAdd = EventTarget.prototype.addEventListener;
    const origRemove = EventTarget.prototype.removeEventListener;
    const listenerIds = new WeakMap<object, number>();
    const targetIds = new WeakMap<EventTarget, number>();
    let nextLid = 1;
    let nextTid = 1;
    const getLid = (fn: EventListenerOrEventListenerObject | null): number => {
      if (!fn || (typeof fn !== "object" && typeof fn !== "function")) return 0;
      let id = listenerIds.get(fn as object);
      if (!id) { id = nextLid++; listenerIds.set(fn as object, id); }
      return id;
    };
    const getTid = (t: EventTarget): number => {
      let id = targetIds.get(t);
      if (!id) { id = nextTid++; targetIds.set(t, id); }
      return id;
    };
    const captureFlag = (opts?: boolean | EventListenerOptions): boolean =>
      typeof opts === "boolean" ? opts : Boolean(opts?.capture);

    EventTarget.prototype.addEventListener = function (type, listener, options) {
      if (listener) {
        activeListeners.set(`${getTid(this)}:${type}:${getLid(listener)}:${captureFlag(options)}`, { target: this, type });
      }
      return origAdd.call(this, type, listener, options);
    };
    EventTarget.prototype.removeEventListener = function (type, listener, options) {
      if (listener) {
        activeListeners.delete(`${getTid(this)}:${type}:${getLid(listener)}:${captureFlag(options)}`);
      }
      return origRemove.call(this, type, listener, options);
    };

    try {
      const fixture = createCompanionFixture();
      const conn = fixture.connection;
      const { slots } = createFakeScreenSlots({
        connections: [conn],
        home: conn,
        preferred: "home",
        withStorage: true,
      });
      const host = document.createElement("div");
      document.body.appendChild(host);
      cleanups.push(() => host.remove());

      let chatHandle: CompanionChatHandle | null = null;
      act(() => {
        chatHandle = mountCompanionChat(host, slots, {
          initialTarget: openTarget("home"),
          initialTheme: "dark",
          initialLocale: "ko",
          onTalk: () => undefined,
          onOpenMainWindow: () => undefined,
        });
      });
      cleanups.push(() => { act(() => { chatHandle?.unmount(); }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

      // P1: 8 open/close cycles must not grow EventTarget listener count.
      const baselineTotal = activeListeners.size;
      for (let i = 0; i < 8; i += 1) {
        await act(async () => {
          chatHandle?.setTarget(nextTarget(openTarget("home"), { type: "close" }));
          await new Promise((r) => setTimeout(r, 15));
        });
        await act(async () => {
          chatHandle?.setTarget(openTarget("home"));
          await new Promise((r) => setTimeout(r, 15));
        });
      }
      expect(activeListeners.size - baselineTotal).toBe(0);
    } finally {
      EventTarget.prototype.addEventListener = origAdd;
      EventTarget.prototype.removeEventListener = origRemove;
    }
  });

  it("resets unmigrated (다) stores on Companion Chat server switch and clears removed servers", async () => {
    const resetCalls: number[] = [];
    const unregisterReset = registerConnectionSwitchReset("test:m7-companion-switch", () => {
      resetCalls.push(Date.now());
    });
    cleanups.push(unregisterReset);

    const homeFixture = createCompanionFixture();
    const remoteConn = createFakeServerConnection({
      id: "rem-m7",
      kind: "remote",
      status: "open",
      onRequest: () => new Response(JSON.stringify({ entries: [], hasMore: false, commodores: [], requests: [], objectives: [], objectiveRecords: [] }), { status: 200 }),
    });
    const bundle = createFakeScreenSlots({
      connections: [homeFixture.connection, remoteConn],
      home: homeFixture.connection,
      preferred: "home",
      withStorage: true,
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    cleanups.push(() => host.remove());

    let chatHandle: CompanionChatHandle | null = null;
    act(() => {
      chatHandle = mountCompanionChat(host, bundle.slots, {
        initialTarget: openTarget("home"),
        initialTheme: "dark",
        initialLocale: "ko",
        onTalk: () => undefined,
        onOpenMainWindow: () => undefined,
      });
    });
    cleanups.push(() => { act(() => { chatHandle?.unmount(); }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const beforeSwitch = resetCalls.length;

    await act(async () => {
      chatHandle?.setTarget(openTarget("rem-m7"));
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(resetCalls.length).toBeGreaterThan(beforeSwitch);

    // Removing the remote server triggers fallback back to home and resets unmigrated stores again.
    const beforeForget = resetCalls.length;
    await act(async () => {
      bundle.connections.all.set([homeFixture.connection]);
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(resetCalls.length).toBeGreaterThan(beforeForget);
  });

  it("refreshes multi-account quota rings and popover after Console restart resets snapshotSeq", async () => {
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = () => undefined;
    cleanups.push(() => { HTMLElement.prototype.scrollIntoView = origScrollIntoView; });

    const now = Date.now();
    const makeSummary = (
      claudeSeq: number,
      claudePcts: readonly [number, number],
      codexSeq: number,
      codexPcts: readonly [number, number],
    ) => {
      const claudePrimary = { status: "ok", fetchedAt: now, windows: [{ id: "session", usedPercent: claudePcts[0] }] };
      const claudeSecondary = { status: "ok", fetchedAt: now, windows: [{ id: "session", usedPercent: claudePcts[1] }] };
      const codexPrimary = { status: "ok", fetchedAt: now, windows: [{ id: "session", usedPercent: codexPcts[0] }] };
      const codexSecondary = { status: "ok", fetchedAt: now, windows: [{ id: "session", usedPercent: codexPcts[1] }] };
      return {
        providers: {
          claude: claudePrimary,
          codex: codexPrimary,
          anthropic: { status: "not_connected" },
          antigravity: { status: "not_connected" },
        },
        claudeAccounts: {
          revision: 3,
          snapshotSeq: claudeSeq,
          selectedId: "cl-1",
          rows: [
            { id: "cl-1", primary: true, shortTag: "A", email: "a@example.test", quota: claudePrimary },
            { id: "cl-2", primary: false, shortTag: "B", email: "b@example.test", quota: claudeSecondary },
          ],
        },
        codexAccounts: {
          revision: 2,
          snapshotSeq: codexSeq,
          selectedId: "cx-1",
          rows: [
            { id: "cx-1", primary: true, shortTag: "C", email: "c@example.test", quota: codexPrimary },
            { id: "cx-2", primary: false, shortTag: "D", email: "d@example.test", quota: codexSecondary },
          ],
        },
      };
    };

    let restarted = false;
    const conn = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "Local Console",
      status: "open",
      access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
        if (path === "/api/v1/settings/global") {
          return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true } }));
        }
        if (path === "/api/v1/settings/quota") {
          return jsonResponse({ value: { toolbarProviders: ["claude", "codex"] } });
        }
        if (path === "/api/v1/admiral/state") {
          return jsonResponse({
            enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 },
            run: { phase: "idle", totals: {} }, tasks: [], routines: [], delegations: [], activity: [], commodores: [],
          });
        }
        if (path === "/api/v1/admiral/transcript") {
          return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        }
        if (path.startsWith("/api/v1/quota/summary")) {
          return jsonResponse(restarted
            ? makeSummary(1, [72, 33], 1, [88, 51])
            : makeSummary(5, [25, 10], 4, [40, 15]));
        }
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const { slots } = createFakeScreenSlots({
      connections: [conn],
      home: conn,
      preferred: "home",
      withStorage: true,
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    cleanups.push(() => host.remove());

    let chatHandle: CompanionChatHandle | null = null;
    act(() => {
      chatHandle = mountCompanionChat(host, slots, {
        initialTarget: openTarget("home"),
        initialTheme: "dark",
        initialLocale: "ko",
        onTalk: () => undefined,
        onOpenMainWindow: () => undefined,
      });
    });
    cleanups.push(() => { act(() => { chatHandle?.unmount(); }); });
    await flushUi(80);

    const readRings = () => [...host.querySelectorAll<HTMLButtonElement>(".quota-toolbar-summary__ring")]
      .map((el) => `${el.dataset.provider}:${el.textContent?.trim()}`);

    expect(readRings()).toEqual(["claude:25%", "claude:10%", "codex:40%", "codex:15%"]);

    // Simulate Console restart: snapshotSeq resets to 1 with new multi-account usage values, and SSE reconnects.
    restarted = true;
    await act(async () => {
      for (const stream of conn.openStreams) stream.state.set("connecting");
      for (const stream of conn.openStreams) stream.state.set("open");
    });
    await flushUi(80);

    // Also open the Usage Limits popover to verify both rail and popover reflect post-restart values.
    const firstRing = host.querySelector<HTMLButtonElement>(".quota-toolbar-summary__ring");
    await act(async () => { firstRing?.click(); });
    await flushUi(80);

    expect(readRings()).toEqual(["claude:72%", "claude:33%", "codex:88%", "codex:51%"]);
  });

  it("keeps desktop view mode and Enter send on narrow companion viewports and releases policy on unmount", async () => {
    const { __setViewportNarrowForTests, getViewModeSnapshot } = await import("../core/client/src/integration/view-mode-store.js");
    const sentMessages: string[] = [];
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query === "(pointer: coarse)",
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    cleanups.push(() => { window.matchMedia = originalMatchMedia; });
    const conn = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "Local Console",
      status: "open",
      access: "full",
      onRequest: async (path, init) => {
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
        if (path === "/api/v1/settings/global") {
          return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true } }));
        }
        if (path === "/api/v1/admiral/state") {
          return jsonResponse({
            enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 },
            run: { phase: "idle", totals: {} }, tasks: [], routines: [], delegations: [], activity: [], commodores: [],
          });
        }
        if (path === "/api/v1/admiral/transcript") {
          return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        }
        if (path === "/api/v1/admiral/message") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { text?: string };
          if (body.text) sentMessages.push(body.text);
          return jsonResponse({ ok: true });
        }
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const { slots } = createFakeScreenSlots({
      connections: [conn],
      home: conn,
      preferred: "home",
      withStorage: true,
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    cleanups.push(() => host.remove());

    __setViewportNarrowForTests(true);
    cleanups.push(() => __setViewportNarrowForTests(false));
    expect(getViewModeSnapshot().effective).toBe("mobile");

    let chatHandle: CompanionChatHandle | null = null;
    act(() => {
      chatHandle = mountCompanionChat(host, slots, {
        initialTarget: openTarget("home"),
        initialTheme: "dark",
        initialLocale: "ko",
        onTalk: () => undefined,
        onOpenMainWindow: () => undefined,
      });
    });
    cleanups.push(() => { act(() => { chatHandle?.unmount(); }); });

    __setViewportNarrowForTests(true);
    expect(getViewModeSnapshot().viewportNarrow).toBe(true);
    expect(getViewModeSnapshot().effective).toBe("desktop");

    await vi.waitFor(async () => {
      await flushUi(20);
      expect(host.querySelector('[data-testid="admiral-composer-input"]')).toBeTruthy();
    });
    const input = host.querySelector<HTMLDivElement>('[data-testid="admiral-composer-input"]')!;
    input.focus();
    act(() => {
      input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      input.textContent = "컴패니언한글";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "컴패니언한글" }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
    });
    expect(sentMessages).toEqual([]);
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(sentMessages).toEqual(["컴패니언한글"]);
    });

    act(() => { chatHandle?.unmount(); });
    chatHandle = null;
    __setViewportNarrowForTests(true);
    expect(getViewModeSnapshot().effective).toBe("mobile");
  });
});
