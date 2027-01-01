// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { expectObjectivePanelReturn } from "./objective-panel.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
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
} from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import { DEFAULT_FONTS } from "@fleet-console/protocol/features/settings/shared/fonts";
import { findAnyObjective, subscribeObjective } from "../features/objectives/client/objectives-state.js";
import { getConversationSurface } from "../features/workbench/client/conversation/conversation-surface-store.js";
import { bindFleetForTest, getFleetLead } from "../core/client/src/runtime/fleet.js";
import { openCommodoreConversation } from "../features/commodore/client/commodore-conversation-nav.js";
import { readAdmiralDraft } from "../features/admiral/client/admiral-draft.js";
import { isCommandBoardOpen } from "../features/flow/client/command-board-store.js";
import { openMachines } from "../features/workbench/client/machines/open-machines.js";
import { getActiveStageViewId } from "../features/workbench/client/conversation/stage-view-store.js";
import { openUnifiedViewer, resetUnifiedViewer } from "../core/client/src/chrome/media-viewer/unified-media-viewer-store.js";
import { mountScreen } from "../index.js";
import type { CompanionChatHandle, CompanionChatTarget, CompanionDeskHost, CompanionDeskShape, DesktopCompanionControls, ScreenSlots } from "@fleet-console/screen/slots";
import { mountScreenForTest } from "../core/client/src/app/mount-screen.js";
import { loadFeatureRegistry } from "../core/client/src/integration/feature-registry.js";
import { getServerConsoleState, openObjectiveSearch } from "../core/client/src/integration/store.js";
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
} from "../core/client/src/runtime/screen-runtime.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";
import { ShortcutsCard } from "../features/settings/client/shortcuts-section.js";
import {
  failGlobalSettingsLoad,
  hydrateGlobalSettings,
} from "../features/settings/client/global-settings-store.js";
import { listedObjectiveSummaries, runtimeHydration } from "../features/objectives/client/objectives-state.js";
import type { TheWorldCoreDeps } from "../features/the-world/client/deps.js";
import { PortalDockEntry } from "../features/the-world/client/surfaces/portal-dock-entry.js";
import { enterTheWorld, exitTheWorld, getWorldStoreSnapshot, suspendTheWorld, unloadAllTheWorlds, unloadTheWorld } from "../features/the-world/client/world-store.js";
import { FEATURE_CARDS } from "../features/onboarding/client/feature-cards.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COMMODORE_A = "11111111-1111-4111-8111-111111111111";
const COMMODORE_B = "22222222-2222-4222-8222-222222222222";
const COMMODORE_C = "55555555-5555-4555-8555-555555555555";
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
        if (connection.status.get() === "reconnecting") throw new Error("desktop_transport_unreachable:unreachable");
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

/** The suite stubs getComputedStyle with inline styles only. */
const realComputedStyle = globalThis.getComputedStyle;

function openTarget(connectionId: string, event: AdmiralTalkEvent = { type: "chat" }): CompanionChatTarget {
  return nextTarget({ talk: ADMIRAL_TALK_AWAY, connectionId, card: { x: 28, y: 22, width: 460, height: 620 } }, event);
}

function typeAnswer(input: HTMLInputElement, text: string): void {
  act(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function flushUi(ms = 40): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

beforeAll(async () => {
  await Promise.all([
    loadFeatureRegistry(),
    import("../core/client/src/app/screen-window-frame.js"),
    import("../features/workbench/client/workbench.js").then(({ preloadObjectiveRecordsDesktop }) => preloadObjectiveRecordsDesktop()),
  ]);
});

beforeEach(() => {
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/objectives");
  // No stylesheets or layout in this suite. Avoid jsdom's recursive inherited CSS lookup through the full screen.
  vi.stubGlobal("getComputedStyle", (node: HTMLElement) => node.style);
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false, media: query, onchange: null, addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
  }));
  const previous = Object.getOwnPropertyDescriptor(document, "getAnimations");
  Object.defineProperty(document, "getAnimations", { configurable: true, value: () => [] });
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
  return () => {
    canvas.mockRestore();
    if (previous) Object.defineProperty(document, "getAnimations", previous);
    else Reflect.deleteProperty(document, "getAnimations");
    vi.unstubAllGlobals();
  };
});

describe("mountScreen in a floating window", () => {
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
  });

  afterEach(() => {
    if (handle) {
      const closing = handle;
      handle = null;
      act(() => {
        closing.unmount();
      });
    }
    root.remove();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("data-view-mode");
    document.documentElement.removeAttribute("lang");
  });

  it("shows quick input before the first connection and restores the composer when the server opens", async () => {
    const { connection: home } = createCompanionFixture({ admiral: true });
    home.status.set("reconnecting");
    const { slots } = createFakeScreenSlots({ connections: [home], home, preferred: "home" });
    act(() => {
      target = { ...openTarget("home", { type: "press" }), measured: true };
      handle = mountScreen(root, slots, { initialTarget: target, onTalk: tell });
    });
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(root.querySelector('[data-companion-admiral-state="reconnecting"]')).toBeTruthy();
    });
    act(() => home.status.set("open"));
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(root.querySelector('[data-testid="admiral-composer-input"]')).toBeTruthy();
      expect(root.querySelector("[data-companion-admiral-state]")).toBeNull();
    }, { timeout: 5000 });
  });

  it("answers a remote Admiral question and opens its commodore in the same window", async () => {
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
          { commodoreId: COMMODORE_B, alias: "Beta", label: "Beta", theaters: [], run: { phase: "idle" } },
        ] });
        if (path === "/api/v1/objectives/state") return jsonResponse({ objectives: [], launch: { available: true } });
        if (path === "/api/v1/commodore/state") return jsonResponse(makeCommodoreView(COMMODORE_B, "Beta", THEATER_B));
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const { slots } = createFakeScreenSlots({ connections: [home.connection, remote], home: home.connection, preferred: "home" });
    const openDesk = vi.fn();
    act(() => {
      target = openTarget("lab", { type: "chat", openAsk: true });
      handle = mountScreen(root, slots, {
        initialTarget: target,
        onTalk: tell,
        desk: { open: openDesk, report: vi.fn() },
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
    typeAnswer(root.querySelector<HTMLInputElement>(".group-card-own")!, "Only for the preview");
    expect(answers).toEqual([]);
    click(".group-card-send");
    await flushUi();
    expect(answers).toEqual([{
      delegationId: "branch", askId: "ask", answers: [{ questionId: "choice", selectedOptionIds: ["yes"], text: "Only for the preview" }],
    }]);
    click('[data-testid="admiral-mode-plan"]');
    await flushUi();
    expect(root.querySelector('[data-testid="admiral-mode-plan"]')?.getAttribute("aria-checked")).toBe("true");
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
    expect(root.querySelector('[data-testid="companion-partner-avatar"]')?.getAttribute("aria-label")).toContain("Beta");

    // Planning from a partner goes straight to quick input, without closing the window first.
    act(() => tell({ type: "chat", mode: "plan" }));
    await flushUi();
    expect(target.talk.form).toBe("quick");
    expect(root.querySelector('[data-testid="admiral-composer-input"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="companion-partner-avatar"]')).toBeNull();

    // A new selection in quick input opens in the center of the desktop instead of the Console, even for the same partner.
    openDesk.mockClear();
    act(() => { openCommodoreConversation(COMMODORE_B); });
    await flushUi();
    expect(target.talk.form).toBe("quick");
    expect(openDesk.mock.calls).toEqual([[{ center: true }]]);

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
    expect(home.requestedPaths.some(({ path }) => path.startsWith("/api/v1/admiral/") && !/\/(?:style|state)$/u.test(path))).toBe(false);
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
      handle = mountScreen(root, slots, { initialTarget: target, onTalk: tell });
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

    // Coming back from another app puts the cursor in the message box, unless something else is being typed in.
    let returned = 0;
    const comeBack = async () => {
      target = { ...target, returned: ++returned };
      act(() => handle!.setTarget(target));
      await flushUi(20);
    };
    await comeBack();
    expect(focused()).toBe("admiral-composer-input");
    const search = document.createElement("input");
    root.append(search);
    search.focus();
    await comeBack();
    expect(document.activeElement).toBe(search);
    search.remove();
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
    const planningCalls: boolean[] = [];
    act(() => {
      target = openTarget("home");
      handle = mountScreen(root, slots, {
        initialTarget: target,
        onTalk: (event) => {
          if (event.type === "planning") planningCalls.push(event.on);
          if (event.type === "close") onClose();
          else tell(event);
        },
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

  it("shows up to three recent Admiral bubbles above quick input without duplicating replies or stealing focus", async () => {
    let entries: Array<Record<string, unknown>> = [
      { seq: 1, at: 1, kind: "text", text: "첫 번째 제독 말" },
      { seq: 2, at: 2, kind: "message", text: "사람의 질문" },
      { seq: 3, at: 3, kind: "text", text: "두 번째 제독 말" },
      { seq: 4, at: 4, kind: "text", planId: "plan-1", text: "입안 전용 말은 제외" },
      { seq: 5, at: 5, kind: "text", text: "   " },
      { seq: 6, at: 6, kind: "text", text: "세 번째 제독 말" },
      { seq: 7, at: 7, kind: "text", text: "네 번째 최신 답\n```openui\nroot = Card(\"x\", [])\n```" },
    ];
    const home = createFakeServerConnection({
      id: "home", kind: "home", label: "Local Console", status: "open", access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ theme: "dark", experiments: { admiral: true } }));
        if (path === "/api/v1/admiral/state") {
          return jsonResponse({
            enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 },
            run: { phase: "idle", totals: {} }, tasks: [], routines: [], delegations: [], activity: [], commodores: [],
          });
        }
        if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries, clearedThrough: 0, hasMore: false });
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const emptyServer = createFakeServerConnection({
      id: "empty", kind: "remote", label: "Empty", status: "open", access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ theme: "dark", experiments: { admiral: true } }));
        if (path === "/api/v1/admiral/state") {
          return jsonResponse({
            enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 },
            run: { phase: "idle", totals: {} }, tasks: [], routines: [], delegations: [], activity: [], commodores: [],
          });
        }
        if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const { slots } = createFakeScreenSlots({ connections: [home, emptyServer], home, preferred: "home" });
    act(() => {
      // Simulate opening quick input by clicking the floating reply pill (`words.phase === "reply"`).
      target = {
        talk: { ...stepAdmiralTalk(ADMIRAL_TALK_AWAY, { type: "press" }), words: { phase: "reply", seen: true } },
        connectionId: "home",
        card: { x: 28, y: 600, width: 352, height: 100 },
        measured: true,
      };
      handle = mountScreen(root, slots, {
        initialTarget: target,
        initialTheme: "light",
        initialLocale: "ko",
        onTalk: tell,
      });
    });

    await vi.waitFor(async () => {
      await flushUi(20);
      expect(root.querySelectorAll('[data-testid="companion-quick-bubble"]').length).toBe(3);
    }, { timeout: 5000 });

    const bubbles = [...root.querySelectorAll<HTMLElement>('[data-testid="companion-quick-bubble"]')];
    expect(bubbles).toHaveLength(3);
    expect(bubbles.some((el) => el.textContent?.includes("입안 전용"))).toBe(false);
    // Reply text is shown in the floating bubble, never duplicated inside the card.
    expect(root.querySelector('[data-testid="companion-quick-words"]')).toBeNull();
    // Composer focus remains intact on open and after a plain bubble click.
    expect(document.activeElement?.getAttribute("data-testid")).toBe("admiral-composer-input");
    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      bubbles[0]!.click();
    });
    expect(document.activeElement?.getAttribute("data-testid")).toBe("admiral-composer-input");

    // Switching to a server with an empty transcript renders zero bubbles and no empty stack container.
    act(() => {
      target = { ...target, connectionId: "empty" };
      handle!.setTarget(target);
    });
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(root.querySelector('[data-testid="companion-quick-bubbles"]')).toBeNull();
    }, { timeout: 5000 });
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
      handle = mountScreen(root, slots, {
        initialTarget: target,
        onTalk: (event) => {
          events.push(event);
          tell(event);
        },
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
      handle = mountScreen(root, slots, {
        initialTarget: target, onTalk: tell,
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
    const requested = vi.fn();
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
        // Both servers know the owner, but only lab has the review. Pruning an unknown owner must not mask a cross-server write.
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [{ commodoreId: COMMODORE_B, alias: "Beta", label: "Beta", theaters: [], run: { phase: "idle" } }] });
        if (path === "/api/v1/commodore/state") return jsonResponse(makeCommodoreView(COMMODORE_B, "Beta", THEATER_B));
        if (path === "/api/v1/objectives/state") return jsonResponse({ objectives: id === "lab" ? [objective()] : [], launch: { available: true } });
        if (path === "/api/v1/objectives/person-hold/return") {
          held = ["criteria"];
          const answer = objective();
          held = [];
          requested(id);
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
      // Keep the English button label stable even if home's Korean settings arrive before the lab review.
      handle = mountScreen(root, slots, { initialTarget: target, initialLocale: "en", onTalk: tell });
    });
    const card = () => root.querySelector("[data-notice-id]");
    // The card can paint before its actions. Confirmation replaces the first button.
    const giveBack = async () => {
      const button = await vi.waitFor(async () => {
        await flushUi(20);
        const action = [...root.querySelectorAll<HTMLButtonElement>("[data-notice-id] button")]
          .find((candidate) => candidate.textContent === "Return to the Commodore");
        expect(action?.disabled).toBe(false);
        return action!;
      }, { timeout: 5000 });
      act(() => button.click());
    };
    await giveBack();
    await giveBack();
    await vi.waitFor(() => expect(requested).toHaveBeenCalledWith("lab"));
    act(() => tell({ type: "chat" }, "home"));
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(getFleetLead()?.id).toBe("home");
      expect(card()).toBeNull();
      expect(root.querySelector('[data-testid="admiral-mode-plan"]')).toBeTruthy();
    });
    // Even a transient write before the next board refresh leaks the other server's review.
    const leaked = vi.fn();
    const off = subscribeObjective(() => {
      if (findAnyObjective(objective().id, getFleetLead())) leaked();
    });
    try {
      release();
      await flushUi();
      expect(leaked).not.toHaveBeenCalled();
    } finally {
      off();
    }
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
          return jsonResponse({ commodores: id === "lab" ? [{ commodoreId: COMMODORE_B, alias: "Beta", label: "Beta", theaters: [], run: { phase: "idle" } }] : [] });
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
      handle = mountScreen(root, slots, { initialTarget: target, onTalk: tell });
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

    // Switching servers keeps each conversation until the window leaves chat.
    const lab = getFleetLead();
    expect(lab?.id).toBe("lab");
    act(() => { openCommodoreConversation(COMMODORE_B); });
    await flushUi();
    const partner = () => root.querySelector('[data-testid="companion-partner-avatar"]');
    expect(partner()?.getAttribute("aria-label")).toContain("Beta");
    act(() => tell({ type: "server" }, "home"));
    await ready();
    expect(partner()).toBeNull();
    act(() => tell({ type: "server" }, "lab"));
    await flushUi();
    expect(partner()?.getAttribute("aria-label")).toContain("Beta");

    act(() => tell({ type: "server" }, "home"));
    await ready();
    act(() => tell({ type: "close" }));
    await flushUi();
    expect(getConversationSurface()).toBeNull();
    act(() => tell({ type: "summon" }, "lab"));
    await flushUi();
    expect(target.talk.form).toBe("quick");
    expect(root.querySelector('[data-testid="admiral-composer-input"]')).toBeTruthy();
    act(() => tell({ type: "summon" }));
    await flushUi();
    expect(target.talk.form).toBe("chat");
    expect(partner()).toBeNull();
    expect(root.querySelector('[data-testid="admiral-composer-input"]')).toBeTruthy();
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
      handle = mountScreen(root, slots, { initialTarget: target, onTalk: tell });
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

  it("opens another machine's Commodore on the first press, without showing its Admiral on the way", async () => {
    const server = (id: "home" | "lab", commodoreId: string, alias: string) => createFakeServerConnection({
      id, kind: id === "home" ? "home" : "remote", accessPath: id === "home" ? "loopback" : "ssh", label: id, status: "open", access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true } }));
        if (path === "/api/v1/admiral/state") {
          return jsonResponse({
            enabled: true, star: { state: "idle", activeTasks: 0, attentionCount: 0 }, run: { phase: "idle", totals: {} },
            tasks: [], routines: [], delegations: [], activity: [], commodores: [],
          });
        }
        if (path === "/api/v1/admiral/transcript" || path === "/api/v1/commodore/transcript") {
          return jsonResponse({ entries: [], clearedThrough: 0, hasMore: false });
        }
        if (path === "/api/v1/desktop/unified-sidebar") return jsonResponse({ v: 1, layout: null });
        if (path === "/api/v1/commodore/roster" || path === "/api/v1/console-roster") {
          return jsonResponse({ v: 1, more: 0, sections: [], commodores: [
            { id: commodoreId, name: alias, run: "quiet", preview: "Ready", look: { base: 1, tone: "teal" }, commanders: [] },
          ] });
        }
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({ commodores: [{ commodoreId, alias, label: alias, theaters: [], run: { phase: "idle" } }] });
        }
        if (path === "/api/v1/commodore/state") return jsonResponse(makeCommodoreView(commodoreId, alias, THEATER_B));
        if (path === "/api/v1/objectives/state") return jsonResponse({ objectives: [], launch: { available: true } });
        if (path === "/api/v1/objectives/records") return jsonResponse({ objectiveRecords: [] });
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const home = server("home", COMMODORE_A, "Alpha");
    const { slots } = createFakeScreenSlots({ connections: [home, server("lab", COMMODORE_B, "Beta")], home, preferred: "home" });
    act(() => {
      // The person called the Admiral by hand, and the window's owner answers after the screen has already moved.
      target = openTarget("home", { type: "toggle-chat" });
      handle = mountScreen(root, slots, {
        initialTarget: target, onTalk: tell,
        onSelectServer: (connectionId) => { setTimeout(() => act(() => tell({ type: "server" }, connectionId)), 50); },
      });
    });
    const row = () => root.querySelector<HTMLElement>(`li[data-commodore-id="${COMMODORE_B}"] .side-bar-theater-activate`);
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(root.querySelector('[data-testid="admiral-composer-input"]')).toBeTruthy();
      expect(row()).toBeTruthy();
    });

    const partner = () => {
      const shown = root.querySelector('[data-testid="companion-partner-avatar"]');
      return shown && !shown.closest("[hidden]") ? shown.getAttribute("aria-label") : null;
    };
    const seen: Array<string | null> = [];
    const watch = new MutationObserver(() => {
      if (seen.at(-1) !== partner()) seen.push(partner());
    });
    watch.observe(root, { attributes: true, childList: true, subtree: true });
    act(() => { row()!.click(); });
    await flushUi(300);
    watch.disconnect();
    // Both machines are one fleet, so the window stays on it and only the conversation moves.
    expect(target.connectionId).toBe("home");
    expect(getConversationSurface()?.server?.id).toBe("lab");
    expect(partner()).toContain("Beta");
    expect(seen.filter((label) => label !== null && !label.includes("Beta"))).toEqual([]);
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
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true, theWorld: true } }));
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
      handle = mountScreen(root, bundle.slots, {
        initialTarget: target, onTalk: tell,
        onSelectServer: (connectionId) => tell({ type: "server" }, connectionId),
      });
    });
    const go = async (connectionId: string) => {
      act(() => tell({ type: "chat" }, connectionId));
      await vi.waitFor(async () => {
        await flushUi(20);
        expect(root.querySelector('[data-testid="admiral-mode-plan"]')).toBeTruthy();
      });
    };
    const type = (text: string) => act(() => { readAdmiralDraft().set({ text, references: [{ id: "obj", title: "Ref", kind: "objective" }] as never }); });
    const button = () => root.querySelector<HTMLButtonElement>('[data-testid="admiral-send-button"]');
    const send = () => {
      act(() => { button()!.click(); });
      // A planning line opens the deck. Return to the chat before switching servers.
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

    // Moving between servers is not a new call for the chat: The World someone was in is still there on return.
    act(() => { enterTheWorld({ reducedMotion: true }); });
    act(() => tell({ type: "server" }, "home"));
    await flushUi();
    act(() => tell({ type: "server" }, "lab"));
    await flushUi();
    expect(getWorldStoreSnapshot().lifecycle).toBe("diving");
    act(() => { unloadAllTheWorlds(); });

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
      onRequest: async (path, init) => {
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true } }));
        if (path === "/api/v1/admiral/state") {
          await stateGate;
          return jsonResponse(admiralState);
        }
        if (path === "/api/v1/admiral/answer-ask") {
          const { askId } = JSON.parse(String(init?.body));
          admiralState = state(...admiralState.delegations[0]!.openAsks.map((ask) => ask.id).filter((id) => id !== askId));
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
      handle = mountScreen(root, slots, {
        initialTarget: target, onTalk: tell,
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

    // Another server does not see it. Coming back shows the last look at once, before the state arrives again.
    act(() => tell({ type: "chat" }, "home"));
    await flushUi();
    let release = () => {};
    stateGate = new Promise((resolve) => { release = resolve; });
    act(() => tell({ type: "chat" }, "lab"));
    await flushUi();
    expect(root.querySelector('[data-testid="admiral-decision-toggle"]')).not.toBeNull();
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

    // In quick input, answering advances to the next question without choosing an answer.
    await push("first", "second");
    act(() => tell({ type: "close" }));
    await flushUi();
    act(() => tell({ type: "press" }));
    await flushUi();
    const composer = () => root.querySelector<HTMLElement>('[data-testid="admiral-composer-input"]')!;
    const expectMessageReady = () => {
      expect(composer().closest("[hidden]")).toBeNull();
      expect(composer().textContent).toContain("Unsent message");
      expect(document.activeElement).toBe(composer());
    };
    act(() => readAdmiralDraft().set({ text: "Unsent message", references: [] }));
    await expandCard();
    expect(composer().closest("[hidden]")).toBeTruthy();
    pickFirst();
    act(() => { root.querySelector<HTMLElement>(".group-card-send:not(.is-quiet)")!.click(); });
    await vi.waitFor(async () => {
      await flushUi(20);
      const firstChoice = root.querySelector('[data-admiral-ask-id="second"] .group-card-choice-pick');
      expect(firstChoice).toBe(document.activeElement);
    });
    expect(picked()).toEqual([false, false]);
    expect(composer().closest("[hidden]")).toBeTruthy();

    // Escape returns to the message first. Closing and reopening keeps both parts of the answer.
    const own = () => root.querySelector<HTMLInputElement>(".group-card-own")!;
    const press = (key: string, options: KeyboardEventInit = {}) => act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
    });
    pickFirst();
    typeAnswer(own(), "Only for the preview");
    press("Enter", { keyCode: 229 });
    press("Escape", { isComposing: true });
    expect(composer().closest("[hidden]")).toBeTruthy();
    press("Escape");
    press("Escape", { repeat: true });
    await flushUi();
    expect(target.talk.form).toBe("quick");
    expectMessageReady();
    press("Escape");
    expect(target.talk.form).toBe("away");
    await flushUi();
    act(() => tell({ type: "press" }));
    await expandCard();
    expect(picked()).toEqual([true, false]);
    expect(own().value).toBe("Only for the preview");

    // Answered here: asking again starts empty too.
    act(() => { root.querySelector<HTMLElement>(".group-card-send:not(.is-quiet)")!.click(); });
    await flushUi();
    expect(root.querySelector(".group-card-choice")).toBeNull();
    expectMessageReady();
    await push("second");
    await expandCard();
    expect(picked()).toEqual([false, false]);
    expect(own().value).toBe("");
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
          { commodoreId: COMMODORE_B, alias: "Beta", label: "Beta", theaters: [], run: { phase: "idle" } },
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
      handle = mountScreen(root, slots, { initialTarget: target, onTalk: answerLater });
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
    const row = (commodoreId: string, alias: string) => ({
      commodoreId, alias, label: alias, theaters: [], run: { phase: "idle" },
      last: commodoreId === COMMODORE_B ? { from: "commodore", at: 2, text: "Alpha invitation" } : undefined,
    });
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
      handle = mountScreen(root, slots, { initialTarget: target, onTalk: tell });
    });
    const click = (selector: string) => act(() => { root.querySelector<HTMLElement>(selector)!.click(); });
    const listed = () => [...root.querySelectorAll("[data-objective-panel-item]")].map((item) => item.getAttribute("data-objective-panel-item"));
    const pick = async (query: string) => {
      await vi.waitFor(async () => {
        await flushUi(20);
        expect(root.querySelector('[data-testid="companion-partner-avatar"]')).toBeTruthy();
      });
      click('[data-testid="companion-partner-avatar"]');
      await flushUi();
      const input = root.querySelector<HTMLInputElement>('[data-testid="companion-partner-find"]')!;
      root.querySelector<HTMLElement>('[role="listbox"]')!.scrollTo = vi.fn();
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
      await flushUi();
      if (!root.querySelector(".commodore-objective-panel-list")) click('[data-edge-chip="goals"]');
    };

    // Beta is newer and mentions Alpha. Enter must still open Alpha by name, then Beta by preview.
    for (const [query, prefix, title] of [["Alpha", "a", "Alpha running"], ["invitation", "b", "Beta running"]] as const) {
      await pick(query);
      await vi.waitFor(async () => {
        await flushUi(20);
        expect(listed()).toContain(`${prefix}-running`);
      });
      if (!listed().includes(`${prefix}-done`)) click('[data-objective-panel-section-toggle="completed"]');
      await flushUi();
      expect(listed()).toEqual([`${prefix}-running`, `${prefix}-done`]);
      click(`[data-objective-panel-item="${prefix}-running"] [role="button"], [data-objective-panel-item="${prefix}-running"] button`);
      await flushUi();
      const sheet = root.querySelector<HTMLElement>(`[data-command-board-sheet="${prefix}-running"]`)!;
      expect(sheet.textContent).toContain(title);
      // Switch away from Alpha with its detail still open. Exercise the return path on Beta.
      if (prefix === "b") expectObjectivePanelReturn(sheet, '[data-objective-panel-item="b-running"] .side-bar-cluster-row-main');
    }
  });

  it("keeps a goal row free of menus while it opens its Commander, renames, archives and takes that back", async () => {
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    const goalId = "44444444-4444-4444-8444-444444444444";
    let title = "Alpha goal";
    let archived = false;
    const posted: [string, unknown][] = [];
    const goal = () => ({
      ...reviewObjective([]), id: goalId, commodoreId: COMMODORE_C, title, awaitingReview: false, removed: null, archived: archived ? { at: 5 } : null,
      members: [{ id: "a-member", role: "Builder", sessionName: null, launch: { mode: "model", model: "claude-fable-1m" } }],
    });
    const ts = { createdAt: 1, updatedAt: 1 };
    const records = () => archived ? [] : [{ id: goalId, commodoreId: COMMODORE_C, theaterId: THEATER_B, title, ts }];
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
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [{ commodoreId: COMMODORE_C, alias: "Alpha", label: "Alpha", theaters: [], run: { phase: "idle" } }] });
        if (path === "/api/v1/commodore/state") return jsonResponse(makeCommodoreView(COMMODORE_C, "Alpha", THEATER_B));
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
    act(() => {
      target = openTarget("home");
      handle = mountScreen(root, slots, { initialTarget: target, onTalk: tell });
    });
    const click = (element: Element | null | undefined) => act(() => { (element as HTMLElement).click(); });
    const until = (check: () => void) => vi.waitFor(async () => { await flushUi(20); check(); });
    const row = () => root.querySelector(`[data-objective-panel-item="${goalId}"] li`);
    const sheet = () => root.querySelector(`[data-command-board-sheet="${goalId}"]`);
    await until(() => expect(root.querySelector('[data-testid="companion-partner-avatar"]')).toBeTruthy());
    click(root.querySelector('[data-testid="companion-partner-avatar"]'));
    await flushUi();
    click(root.querySelector(`[data-partner-id="${COMMODORE_C}"]`));
    await flushUi();
    if (!root.querySelector(".commodore-objective-panel-list")) click(root.querySelector('[data-edge-chip="goals"]'));
    await until(() => expect(row()).toBeTruthy());

    // The row does not answer a right-click or the menu keys.
    const press = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 80 });
    act(() => { row()!.querySelector("button")!.dispatchEvent(press); });
    for (const init of [{ key: "ContextMenu" }, { key: "F10", shiftKey: true }]) {
      act(() => { row()!.querySelector("button")!.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true })); });
    }
    await flushUi();
    expect(press.defaultPrevented).toBe(true);
    expect(document.querySelector('[role="menu"]')).toBeNull();

    // The Commander shares the same header. The star returns to Admiral even after visiting a Commodore.
    click(row()!.querySelector("button"));
    await until(() => expect(sheet()?.querySelector(".command-board-sheet-open-link")).toBeTruthy());
    click(sheet()!.querySelector(".command-board-sheet-open-link"));
    await until(() => expect(root.querySelector(".companion-commander-layer")).toBeTruthy());
    expect(sheet()?.closest("[inert]")).toBeTruthy();
    click(root.querySelector('[data-testid="companion-partner-back"]'));
    await until(() => expect(root.querySelector(".companion-commander-layer")).toBeNull());
    expect(root.querySelector('[data-testid="admiral-composer-input"]')).toBeTruthy();
    click(root.querySelector('[data-testid="companion-partner-avatar"]'));
    click(root.querySelector(`[data-partner-id="${COMMODORE_C}"]`));
    await until(() => expect(sheet()?.closest("[inert]")).toBeNull());
    act(() => { sheet()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    await until(() => { expect(row()).toBeTruthy(); expect(row()!.closest("[inert]")).toBeNull(); });

    act(() => { row()!.querySelector("button")!.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true })); });
    await flushUi();
    const input = row()!.querySelector("input")!;
    expect(document.activeElement).toBe(input);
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

    // Archiving goes through the command for the open conversation.
    click(row()!.querySelector("button"));
    await until(() => expect(sheet()?.querySelector(".command-board-sheet-open-link")).toBeTruthy());
    click(sheet()!.querySelector(".command-board-sheet-open-link"));
    await until(() => expect(root.querySelector(".companion-commander-layer")).toBeTruthy());
    act(() => { openObjectiveSearch("archive"); });
    const archiveCommand = () => document.querySelector('[id^="objective-search-option-command-archive-objectiveRecord-"]');
    await until(() => expect(archiveCommand()).toBeTruthy());
    click(archiveCommand());
    await until(() => expect(root.querySelector(".app-toast--undo")).toBeTruthy());
    expect(getServerConsoleState(getFleetLead()).objectiveRecords).toEqual([]);
    // In a text field the shortcut undoes typing instead.
    act(() => { (document.activeElement as HTMLElement).blur(); });
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, metaKey: false, bubbles: true, cancelable: true })); });
    await until(() => expect(posted).toContainEqual(["/api/v1/objectives/records/archive/undo", { targetId: goalId, archiveId: "archive-1" }]));
    await until(() => expect(getServerConsoleState(getFleetLead()).objectiveRecords.map(({ id }) => id)).toEqual([goalId]));
    expect(root.querySelector(".app-toast--undo")).toBeNull();
  });

  it("keeps active server activity isolated and releases all streams when unmounted", async () => {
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
    const goal = () => getServerConsoleState(getFleetLead()).objectiveRecordRuntime.goal;
    const { slots } = createFakeScreenSlots({ connections: [home, lab], home, preferred: "home" });
    act(() => {
      target = openTarget("home");
      handle = mountScreen(root, slots, { initialTarget: target, onTalk: tell });
    });
    await flushUi();
    expect(goal()).toEqual({ lifecycle: "live", activity: "running" });
    expect(getServerConsoleState(getFleetLead()).objectiveRecordRuntimeHydration).toBe("ready");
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
    // The shared screen keeps a home subscription for device settings.
    expect(home.openStreams.size).toBe(1);
    update(home, "working");
    expect(goal()).toEqual({ lifecycle: "live", activity: "idle" });

    // What changed while away or while the stream was down is read again.
    now.home = "not-working";
    act(() => tell({ type: "chat" }, "home"));
    await flushUi();
    expect(goal()).toEqual({ lifecycle: "live", activity: "idle" });
    expect(home.openStreams.size).toBe(streams);
    act(() => { for (const stream of home.openStreams) stream.state.set("connecting"); });
    expect(getServerConsoleState(getFleetLead()).objectiveRecordRuntimeHydration).toBe("degraded");
    now.home = "working";
    act(() => { for (const stream of home.openStreams) stream.state.set("open"); });
    await flushUi();
    expect(goal()).toEqual({ lifecycle: "live", activity: "running" });
    expect(getServerConsoleState(getFleetLead()).objectiveRecordRuntimeHydration).toBe("ready");

    const closing = handle!;
    handle = null;
    act(() => { closing.unmount(); });
    expect(home.openStreams.size).toBe(0);
    expect(lab.openStreams.size).toBe(0);
  });

  it("tracks each server's Commander and member activity during switches", async () => {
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
          if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [{ commodoreId: COMMODORE_B, alias: "Beta", label: "Beta", theaters: [], run: { phase: "idle" } }] });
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
    act(() => {
      target = openTarget("home");
      handle = mountScreen(root, slots, { initialTarget: target, onTalk: tell });
    });
    await flushUi();
    // Until the sessions are read, no one is taken to be resting.
    expect(runtimeHydration(getFleetLead())).toBe("pending");
    answer();
    await flushUi();
    expect(runtimeHydration(getFleetLead())).toBe("ready");
    const known = () => listedObjectiveSummaries(getFleetLead()).map(({ id, ownActivity, activity }) => [id, ownActivity ?? activity]);
    expect(known()).toEqual([["home-goal", "idle"], ["home-member", "running"]]);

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
      handle = mountScreen(root, slots, { initialTarget: target, onTalk: tell });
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
        handle = mountScreen(root, slots, { initialTarget: target, onTalk: tell });
      });
      const open = ".companion-chat-empty .companion-chat-action-btn";
      await vi.waitFor(async () => {
        await flushUi(20);
        expect(root.querySelector(open)).toBeTruthy();
      });
      act(() => root.querySelector<HTMLButtonElement>(open)!.click());
      await vi.waitFor(async () => {
        await flushUi(20);
        expect(root.querySelector('[data-command-board-card="goal"]')).toBeTruthy();
      }, { timeout: 5_000 });
      expect(root.querySelector(".companion-flow-admiral")).toBeNull();
      expect(root.querySelector("[data-flow-moving]")).toBeNull();
      act(() => root.querySelector<HTMLButtonElement>(".companion-flow-close")!.click());
      expect(isCommandBoardOpen()).toBe(false);
      expect(root.querySelector(open)).toBeTruthy();
      act(() => tell({ type: "flow" }));
      expect(isCommandBoardOpen()).toBe(true);
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "animate");
    }
  });

  it("spreads the Console into three desktop cards that take clicks only where they stand, and folds the center on a press outside", async () => {
    const { connection } = createCompanionFixture({ admiral: true });
    const { slots } = createFakeScreenSlots({ connections: [connection], home: connection, preferred: "home" });
    const shapes: CompanionDeskShape[] = [];
    const desk = { left: true, center: false, right: false };
    const pins = { left: true, center: false, right: true };
    const away = ({ pins: pinned, outside, ...patch }: Parameters<CompanionDeskHost["open"]>[0]) => {
      Object.assign(pins, pinned);
      Object.assign(desk, patch, outside ? { left: desk.left && pins.left, center: desk.center && pins.center, right: desk.right && pins.right } : {});
      return target = { ...openTarget("home"), talk: ADMIRAL_TALK_AWAY, desk: { ...desk, from: null, pins: { ...pins }, ...(outside ? { outside } : {}), ...(target?.desk?.ask ? { ask: target.desk.ask } : {}) } };
    };
    act(() => {
      handle = mountScreen(root, slots, {
        initialTarget: away({}),
        onTalk: tell,
        desk: { open: (patch) => handle!.setTarget(away(patch)), report: (shape) => shapes.push(shape) },
      });
    });
    // Wide enough for the list beside a wide page.
    act(() => { Object.assign(window, { innerWidth: 1600 }); window.dispatchEvent(new Event("resize")); });
    onTestFinished(() => { Object.assign(window, { innerWidth: 1024 }); });
    const settled = async (rects: number) => await vi.waitFor(async () => {
      await flushUi(20);
      expect(shapes.at(-1)).toMatchObject({ settled: true });
      expect(shapes.at(-1)!.rects).toHaveLength(rects);
    }, { timeout: 4_000 });
    await settled(1);
    const list = shapes.at(-1)!.rects[0]!;
    expect(list).toMatchObject({ x: 0, y: 10 });

    // Any Console navigation raises the center, and a file opens over the conversation there.
    act(() => { openCommodoreConversation(COMMODORE_A); });
    await settled(2);
    expect(shapes.at(-1)).toMatchObject({ view: "talk", talking: { commodore: { commodoreId: COMMODORE_A } } });
    const center = shapes.at(-1)!.center!;
    expect(center.x).toBeGreaterThanOrEqual(list.x + list.width);
    act(() => { openUnifiedViewer({ context: "shared-folder", items: [{ kind: "text", id: "notes.md", title: "notes.md", text: "Shared notes" }] }); });
    await flushUi();
    expect(root.querySelector('[data-testid="desk-center"] .media-viewer')?.textContent).toContain("Shared notes");
    expect(shapes.at(-1)).toMatchObject({ view: "page", center });

    // The center leaves with everything it held. The list stays.
    act(() => { root.querySelector<HTMLElement>('[data-testid="desk-out"]')!.click(); });
    await settled(1);
    expect(desk).toEqual({ left: true, center: false, right: false });
    expect(root.querySelector(".media-viewer")).toBeNull();

    // A file opened with nothing under it takes the center away when it closes.
    act(() => { openUnifiedViewer({ context: "shared-folder", items: [{ kind: "text", id: "notes.md", title: "notes.md", text: "Shared notes" }] }); });
    await settled(2);
    act(() => { resetUnifiedViewer(); });
    await settled(1);
    expect(desk.center).toBe(false);

    // A pinned center lets presses outside through to the app behind. Its own handle still closes it.
    act(() => { openCommodoreConversation(COMMODORE_A); });
    await settled(2);
    act(() => { root.querySelector<HTMLElement>('[data-testid="desk-center-pin"]')!.click(); });
    expect(pins).toEqual({ left: true, center: true, right: true });
    expect(root.querySelector('[data-testid="desk-out"]')).toBeNull();
    // Its buttons slide out from the corner. The place they come to rest takes the press, not the one they left.
    const close = root.querySelector<HTMLElement>('[data-testid="desk-center-close"]')!;
    act(() => { close.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" })); });
    vi.spyOn(close, "getBoundingClientRect").mockReturnValue(new DOMRect(1_400, 30, 26, 26));
    act(() => { close.dispatchEvent(Object.assign(new Event("transitionend", { bubbles: true }), { propertyName: "translate" })); });
    expect(shapes.at(-1)!.rects).toContainEqual({ x: 1_400, y: 30, width: 26, height: 26 });
    act(() => { close.click(); });
    await settled(1);
    act(() => { handle!.setTarget(away({ pins: { center: false } })); });

    // Flow asked for once from its chip does not come back under whatever the center shows next.
    act(() => { handle!.setTarget(target = { ...away({ center: true }), desk: { ...desk, from: null, pins, ask: { seq: 1, to: "flow", person: { connectionId: "home" } } } }); });
    await settled(2);
    expect(isCommandBoardOpen()).toBe(true);
    act(() => { root.querySelector<HTMLElement>('[data-testid="desk-out"]')!.click(); });
    await settled(1);
    act(() => { openCommodoreConversation(COMMODORE_A); });
    await settled(2);
    expect(isCommandBoardOpen()).toBe(false);
    act(() => { root.querySelector<HTMLElement>('[data-testid="desk-out"]')!.click(); });
    await settled(1);

    // Dragging the left pane past the compact threshold switches to the avatar-only column and reports its narrow width,
    // and dragging back restores the expanded width.
    const resizeHandle = root.querySelector<HTMLElement>('[data-testid="desk-left"] .objective-records-side-bar-resize-handle')!;
    const expandedLeft = shapes.at(-1)!.left;
    act(() => {
      resizeHandle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: expandedLeft }));
      document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 80 }));
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: 80 }));
    });
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(root.querySelector('[data-testid="desk-left"] .objective-records-side-bar.is-compact')).not.toBeNull();
      expect(shapes.at(-1)!.left).toBe(72);
    }, { timeout: 3_000 });

    // In compact mode, opening the emblem menu and its Help submenu portals both into popupRoot and adds their rects
    // to deskShape so clicks hit the menus instead of being clipped or falling through the transparent window.
    const emblemBtn = root.querySelector<HTMLButtonElement>('[data-testid="desk-left"] button.sidebar-emblem')!;
    act(() => { emblemBtn.click(); });
    const emblemMenu = root.querySelector<HTMLElement>('.console-area-popup-root #sidebar-emblem-menu[role="menu"]')!;
    expect(emblemMenu).not.toBeNull();
    vi.spyOn(emblemMenu, "getBoundingClientRect").mockReturnValue(new DOMRect(12, 60, 236, 160));
    const helpTrigger = emblemMenu.querySelector<HTMLButtonElement>(".command-band-help")!;
    act(() => { helpTrigger.click(); });
    const helpMenu = root.querySelector<HTMLElement>('.console-area-popup-root .command-band-system-menu[role="menu"]')!;
    expect(helpMenu).not.toBeNull();
    vi.spyOn(helpMenu, "getBoundingClientRect").mockReturnValue(new DOMRect(250, 120, 220, 240));
    // Focusing a submenu item must not dismiss the portaled submenu.
    const helpItem = helpMenu.querySelector<HTMLButtonElement>('button[role="menuitem"]')!;
    act(() => { helpItem.focus(); });
    expect(root.querySelector('.console-area-popup-root .command-band-system-menu[role="menu"]')).not.toBeNull();
    act(() => { window.dispatchEvent(new Event("resize")); });
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(shapes.at(-1)!.rects).toContainEqual({ x: 250, y: 120, width: 220, height: 240 });
    }, { timeout: 3_000 });
    // Escape closes the submenu first, then the emblem menu.
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(root.querySelector('.console-area-popup-root .command-band-system-menu[role="menu"]')).toBeNull();
    expect(root.querySelector('.console-area-popup-root #sidebar-emblem-menu[role="menu"]')).not.toBeNull();
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(root.querySelector('.console-area-popup-root #sidebar-emblem-menu[role="menu"]')).toBeNull();

    // Dragging the compact left pane back out restores the expanded sidebar.
    act(() => {
      resizeHandle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 72 }));
      document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 310 }));
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: 310 }));
    });
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(root.querySelector('[data-testid="desk-left"] .objective-records-side-bar.is-compact')).toBeNull();
      expect(shapes.at(-1)!.left).toBeGreaterThanOrEqual(280);
    }, { timeout: 3_000 });
  });

  it("brings back the card a wide page pushed out when that page closes, but not when the Admiral goes to rest", async () => {
    const { connection } = createCompanionFixture({ admiral: true });
    const { slots } = createFakeScreenSlots({ connections: [connection], home: connection, preferred: "home" });
    let desk = { left: false, center: false, right: true };
    const pins = { left: true, center: false, right: true };
    const show = ({ outside, pins: _, ...patch }: Parameters<CompanionDeskHost["open"]>[0], dismissed = false) => {
      desk = { ...desk, ...patch, ...(outside ? { center: false } : {}) };
      return { ...openTarget("home"), talk: ADMIRAL_TALK_AWAY, desk: { ...desk, from: null, pins, ...(outside ? { outside } : {}), ...(dismissed ? { dismissed } : {}) } };
    };
    act(() => {
      handle = mountScreen(root, slots, {
        initialTarget: show({}),
        onTalk: vi.fn(),
        desk: { open: (patch) => handle!.setTarget(show(patch)), report: vi.fn() },
      });
    });
    const press = () => act(() => { root.click(); openMachines(); });
    await flushUi();
    // A card folded before it came out is let go at once. The right card has no width here, so it never starts out.
    expect(root.querySelector('[data-testid="desk-right"]')).toBeTruthy();
    act(() => { handle!.setTarget(show({ right: false })); });
    expect(root.querySelector('[data-testid="desk-right"]')).toBeNull();
    act(() => { handle!.setTarget(show({ right: true })); });
    await flushUi();
    // The center lets go of its page as well, so the same page opens again. Nothing waits between the two presses.
    press();
    act(() => { root.querySelector<HTMLElement>('[data-testid="desk-out"]')!.click(); });
    expect(getActiveStageViewId()).toBeNull();
    press();
    await flushUi();
    expect(desk).toEqual({ left: false, center: true, right: false });
    act(() => { root.querySelector<HTMLElement>('[data-testid="desk-out"]')!.click(); });
    await flushUi();
    expect(desk).toEqual({ left: false, center: false, right: true });

    press();
    await flushUi();
    expect(desk).toEqual({ left: false, center: true, right: false });
    act(() => { handle!.setTarget(show({ center: false }, true)); });
    await flushUi();
    expect(desk).toEqual({ left: false, center: false, right: false });

    // On a display too narrow for the list and a wide page, the list makes room as well and comes back after it.
    act(() => { handle!.setTarget(show({ left: true })); });
    await flushUi();
    press();
    await flushUi();
    expect(desk).toEqual({ left: false, center: true, right: false });
    act(() => { root.querySelector<HTMLElement>('[data-testid="desk-out"]')!.click(); });
    await flushUi();
    expect(desk).toEqual({ left: true, center: false, right: false });

    // A result being read in the center goes on in the Console window.
    act(() => { openUnifiedViewer({ context: "shared-folder", items: [{ kind: "text", id: "notes.md", title: "notes.md", text: "Shared notes" }] }); });
    await flushUi();
    act(() => { handle!.setTarget({ ...openTarget("home"), carried: true }); });
    await flushUi();
    expect(root.querySelector(".media-viewer")?.textContent).toContain("Shared notes");
    act(() => { resetUnifiedViewer(); });
  });

  it("leaves the Console top row draggable and keeps every desktop card clickable", async () => {
    // Electron joins drag and no-drag boxes in document order, even where clicks pass through. A later no-drag box
    // over the whole window takes every drag strip before it away. jsdom drops the property, so read it as a variable.
    const style = document.createElement("style");
    style.textContent = readFileSync(`${import.meta.dirname}/../core/client/src/app/console-desk.css`, "utf8").replaceAll("-webkit-app-region", "--app-region");
    document.head.append(style);
    try {
      const { connection } = createCompanionFixture({ admiral: true });
      const { slots } = createFakeScreenSlots({ connections: [connection], home: connection, preferred: "home" });
      const desk = { open: vi.fn(), report: vi.fn() };
      act(() => { handle = mountScreen(root, slots, { initialTarget: openTarget("home"), onTalk: tell, desk }); });
      await flushUi();
      const region = (element: Element) => realComputedStyle(element).getPropertyValue("--app-region").trim();
      for (const selector of [".companion-chat-shell", ".console-left", ".console-center", ".console-area-popup-root"]) {
        expect(region(root.querySelector(selector)!)).not.toBe("no-drag");
      }

      act(() => { handle!.setTarget({ ...openTarget("home"), talk: ADMIRAL_TALK_AWAY, desk: { left: true, center: true, right: false, from: null, pins: { left: true, center: false, right: true } } }); });
      await flushUi();
      for (const name of ["desk-left", "desk-center"]) {
        const card = root.querySelector(`[data-testid="${name}"]`)!;
        expect([card, card.querySelector("button")!].map(region)).toEqual(["no-drag", "no-drag"]);
      }
    } finally {
      style.remove();
    }
  });

  it("keeps the Console window open on Escape while closing popups and quick input on non-IME Escape", async () => {
    const fixture = createCompanionFixture({ admiral: true });
    const { slots } = createFakeScreenSlots({
      connections: [fixture.connection],
      home: fixture.connection,
      preferred: "home",
    });
    const heard: AdmiralTalkEvent[] = [];

    act(() => {
      handle = mountScreen(root, slots, {
        initialTarget: openTarget("home"),
        initialLocale: "ko",
        // Drawing the conversation says that no plan is on stage. Nothing else is said without the person.
        onTalk: (event) => { if (event.type !== "planning" || event.on) heard.push(event); },
      });
    });
    await flushUi(80);

    const composerInput = root.querySelector<HTMLElement>(".objectives-commodore-composer-input");
    expect(composerInput).not.toBeNull();
    act(() => { composerInput?.focus(); });

    // UnifiedMediaViewerHost mounts inside companion chat's popup root and still closes on Escape.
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

    // Non-IME Escape in the ordinary Console window (`form === "chat"`) must NOT close the window.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(heard).toEqual([]);
    expect(document.activeElement).toBe(composerInput);

    // In floating quick input (`form === "quick"`), IME Escape is ignored while non-IME Escape closes it.
    act(() => {
      handle?.setTarget({ ...openTarget("home", { type: "press" }), measured: true });
    });
    await flushUi(40);
    const quickComposer = root.querySelector<HTMLElement>('[data-testid="admiral-composer-input"]');
    expect(quickComposer).not.toBeNull();
    act(() => { quickComposer?.focus(); });

    act(() => {
      const imeEsc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      Object.defineProperty(imeEsc, "isComposing", { value: true });
      window.dispatchEvent(imeEsc);
    });
    expect(heard).toEqual([]);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(heard).toEqual([{ type: "close" }]);
    expect(document.activeElement).toBe(quickComposer);

    // Transitioning open -> false clears active composer focus so hidden window cannot trap input.
    act(() => {
      handle?.setTarget(nextTarget(openTarget("home", { type: "press" }), { type: "close" }));
    });
    await flushUi(40);
    expect(root.querySelector(".companion-admiral")).toBeNull();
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
    expect(restBtn?.textContent).toContain("월드 완전히 닫기");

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
    seenFeatureTours: ["commissioning", ...FEATURE_CARDS.map((card) => card.seenKey)],
    theme: "dark",
    motion: rest.motion ?? (rest.lightMotion ? "light" : rest.lowerUnfocusedFrameRate === false ? "smooth" : "default"),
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
  const shortcutSlot = createFakeSlotValue<{
    readonly enabled: boolean;
    readonly accelerator: string;
    readonly status: "registered" | "conflict" | "disabled";
  }>({ enabled: true, accelerator: "Alt+Shift+M", status: "registered" });
  return {
    controls: {
      alwaysOn: true,
      enabled: enabledSlot,
      setEnabled: setEnabledSpy,
      enter: enterSpy,
      shortcut: shortcutSlot,
      setShortcut: vi.fn(),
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

describe("Desktop window and The World", () => {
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

  it("places the Companion shortcut in Shortcuts on Desktop only", () => {
    const companion = createFakeCompanionControls(true);
    const conn = createFakeServerConnection({ id: "home-settings-test", kind: "home", status: "open" });
    const bundle = createFakeScreenSlots({ connections: [conn], home: conn, withStorage: true });
    const screenStorage = createScreenStorage({ backend: bundle.slots.shell.storage });
    const serverStore = createServerStore({ connection: conn, screenStorage });
    cleanups.push(() => serverStore.dispose());
    cleanups.push(() => screenStorage.dispose());
    cleanups.push(bindScreenStorageForTest(screenStorage));
    cleanups.push(bindFleetForTest(serverStore));
    cleanups.push(bindScreenSlotsForTest(withCompanionSlot(bundle.slots, companion.controls)));

    const state = makeGlobalSettingsState({ language: "ko" });
    hydrateGlobalSettings(state, serverStore);
    reactRoot = createRoot(host);
    act(() => {
      reactRoot?.render(<ShortcutsCard state={state} saving={false} />);
    });
    // Shortcuts exposes the Desktop Admiral global shortcut on Desktop.
    expect(host.querySelector('[data-settings-item="shortcut-desktop-companion"]')).not.toBeNull();

    cleanups.push(bindScreenSlotsForTest(withCompanionSlot(bundle.slots, null)));
    act(() => {
      reactRoot?.render(<ShortcutsCard state={state} saving={false} />);
    });
    expect(host.querySelector('[data-settings-item="shortcut-desktop-companion"]')).toBeNull();
  });

  it("shows the World portal even with a legacy opt-out and keeps Companion separate", async () => {
    // Wait for any previous test's reduced-motion exit transition (180ms) to settle back to closed.
    await new Promise((resolve) => setTimeout(resolve, 220));
    const companion = createFakeCompanionControls(true);
    const bundle = createFakeScreenSlots({ withStorage: true });
    const screenStorage = createScreenStorage({ backend: bundle.slots.shell.storage });
    const serverStore = createServerStore({ connection: createFakeServerConnection({ onRequest: async () => jsonResponse({}) }), screenStorage });
    cleanups.push(() => serverStore.dispose());
    cleanups.push(() => screenStorage.dispose());
    cleanups.push(bindScreenStorageForTest(screenStorage));
    cleanups.push(bindFleetForTest(serverStore));
    cleanups.push(bindScreenSlotsForTest(withCompanionSlot(bundle.slots, companion.controls)));

    const registry = await loadFeatureRegistry();
    const portalEntry = registry.sidebarTopEntries.find((entry) => entry.id === "the-world:portal");
    expect(portalEntry).toBeDefined();

    hydrateGlobalSettings(makeGlobalSettingsState({ experiments: { theWorld: false } }), serverStore);
    reactRoot = createRoot(host);
    act(() => {
      reactRoot?.render(<>{portalEntry?.render({ compact: false })}</>);
    });
    expect(host.querySelector(".the-world-portal-btn")).not.toBeNull();
    expect(host.querySelector("[data-companion-entry-chip]")).toBeNull();
    expect(document.querySelector("[data-companion-entry-guide]")).toBeNull();
    expect(companion.enterSpy).not.toHaveBeenCalled();
  });

  it("does not rewrite legacy settings or change Companion on mount", async () => {
    const companion = createFakeCompanionControls(true);
    const puts: string[] = [];
    const homeConn = createFakeServerConnection({
      id: "home-companion-decoupled",
      kind: "home",
      label: "Home Console",
      status: "open",
      onRequest: async (path, init) => {
        if (path === "/api/v1/settings/global") {
          if ((init?.method ?? "GET").toUpperCase() !== "GET") {
            const body = JSON.parse(String(init?.body ?? "{}")) as { experiments?: unknown };
            if (body.experiments) puts.push(path);
          }
          return jsonResponse(makeGlobalSettingsState({ experiments: { theWorld: false, admiral: true } }));
        }
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [], order: [] });
        if (path.startsWith("/api/v1/admiral/")) return jsonResponse({ error: "not_found" }, 404);
        return jsonResponse({});
      },
    });
    const popupRoot = document.createElement("div");
    document.body.appendChild(popupRoot);
    cleanups.push(() => popupRoot.remove());

    const bundle = createFakeScreenSlots({ connections: [homeConn], home: homeConn, popupRoot, withStorage: true });
    let mounted!: ReturnType<typeof mountScreenForTest>;
    act(() => {
      mounted = mountScreenForTest(host, withCompanionSlot(bundle.slots, companion.controls));
    });
    cleanups.push(() => {
      act(() => { mounted.unmount(); });
    });

    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
    expect(puts).toEqual([]);
    expect(companion.setEnabledSpy).not.toHaveBeenCalled();
    expect(companion.enabledSlot.get()).toBe(true);
  });

  it("P1: companion entry (window close / shortcut / tray) unloads suspended The World across multi-server buckets via closed path while keeping #3008 in-Console suspend intact", async () => {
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
      mounted.servers.openFleet("remote-1");
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    act(() => {
      enterTheWorld({ reducedMotion: true });
    });
    expect(getWorldStoreSnapshot(remoteStore).lifecycle).toBe("diving");
    await act(async () => {
      mounted.servers.openFleet("home");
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
        chatHandle = mountScreen(host, slots, {
          initialTarget: openTarget("home"),
          initialTheme: "dark",
          initialLocale: "ko",
          onTalk: () => undefined,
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
      chatHandle = mountScreen(host, slots, {
        initialTarget: openTarget("home"),
        initialTheme: "dark",
        initialLocale: "ko",
        onTalk: () => undefined,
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
      chatHandle = mountScreen(host, slots, {
        initialTarget: openTarget("home"),
        initialTheme: "dark",
        initialLocale: "ko",
        onTalk: () => undefined,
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

  it("returns to an existing chat but closes a window opened directly for Flow", async () => {
    const conn = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "Local Console",
      status: "open",
      access: "full",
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
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const { slots } = createFakeScreenSlots({ connections: [conn], home: conn, preferred: "home", withStorage: true });
    const host = document.createElement("div");
    document.body.appendChild(host);
    cleanups.push(() => host.remove());
    const talkEvents: AdmiralTalkEvent[] = [];
    let chatHandle: CompanionChatHandle | null = null;
    const initial = openTarget("home");
    act(() => {
      chatHandle = mountScreen(host, slots, {
        initialTarget: initial,
        initialTheme: "dark",
        initialLocale: "ko",
        onTalk: (event) => { talkEvents.push(event); },
      });
    });
    cleanups.push(() => { act(() => { chatHandle?.unmount(); }); });

    await vi.waitFor(async () => {
      await flushUi(20);
      expect(host.querySelector('[data-testid="admiral-composer-input"]')).toBeTruthy();
    });

    // Simulate Console opening Flow while companion chat is already open: direct=false must win over talk.openFlow auto-entry.
    act(() => {
      chatHandle!.setTarget({
        ...initial,
        talk: { ...initial.talk, openFlow: true, selectionNonce: initial.talk.selectionNonce + 1 },
        flowRequest: { nonce: 1, action: "open", connectionId: "home", whole: true, direct: false },
      });
    });
    await flushUi(20);
    expect(isCommandBoardOpen()).toBe(true);

    // Leaving Flow returns to the existing conversation instead of emitting a window-close talk event.
    act(() => {
      chatHandle!.setTarget({
        ...initial,
        talk: { ...initial.talk, openFlow: true, selectionNonce: initial.talk.selectionNonce + 1 },
        flowRequest: { nonce: 2, action: "leave" },
      });
    });
    await flushUi(20);
    expect(isCommandBoardOpen()).toBe(false);
    expect(talkEvents.filter((event) => event.type === "close")).toEqual([]);

    const direct = { ...initial.talk, openFlow: true, selectionNonce: initial.talk.selectionNonce + 2 };
    act(() => chatHandle!.setTarget({
      ...initial, talk: direct,
      flowRequest: { nonce: 3, action: "open", connectionId: "home", whole: true, direct: true },
    }));
    expect(isCommandBoardOpen()).toBe(true);
    act(() => chatHandle!.setTarget({
      ...initial, talk: direct,
      flowRequest: { nonce: 4, action: "leave" },
    }));
    expect(talkEvents.filter((event) => event.type === "close")).toHaveLength(1);
  });

  it("keeps the host theme while syncing only home motion settings on a remote server", async () => {
    const homeConn = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "Home",
      status: "open",
      access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ lightMotion: true, lowerUnfocusedFrameRate: false }));
        if (path === "/api/v1/admiral/state") return jsonResponse({ star: { state: "idle" }, run: { phase: "idle" } });
        if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries: [] });
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const remoteConn = createFakeServerConnection({
      id: "remote-1",
      kind: "remote",
      label: "Remote",
      status: "open",
      access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ lightMotion: false, lowerUnfocusedFrameRate: true }));
        if (path === "/api/v1/admiral/state") return jsonResponse({ star: { state: "idle" }, run: { phase: "idle" } });
        if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries: [] });
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const { slots } = createFakeScreenSlots({ connections: [homeConn, remoteConn], home: homeConn, preferred: "remote-1", withStorage: true });
    const host = document.createElement("div");
    document.body.appendChild(host);
    cleanups.push(() => host.remove());
    let chatHandle: CompanionChatHandle | null = null;
    act(() => {
      chatHandle = mountScreen(host, slots, {
        initialTarget: openTarget("remote-1"),
        initialTheme: "dark",
        initialLocale: "ko",
        onTalk: () => undefined,
      });
    });
    cleanups.push(() => { act(() => { chatHandle?.unmount(); }); });

    await vi.waitFor(async () => {
      await flushUi(20);
      expect(document.documentElement.dataset.reduceMotion).toBe("on");
    });

    act(() => chatHandle!.setTheme("light"));
    expect(document.documentElement.dataset.theme).toBe("light");

    // Remote server emitting settings:motion must not alter local display motion settings.
    act(() => {
      remoteConn.emitEvent("settings:motion", JSON.stringify({ lightMotion: false, lowerUnfocusedFrameRate: true }));
    });
    await flushUi(20);
    expect(document.documentElement.dataset.reduceMotion).toBe("on");

    // Home server emitting settings:motion updates the already-open companion chat window immediately.
    act(() => {
      homeConn.emitEvent("settings:motion", JSON.stringify({ lightMotion: false, lowerUnfocusedFrameRate: false }));
    });
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(document.documentElement.dataset.reduceMotion).toBeUndefined();
    });
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(getServerConsoleState(getFleetLead()).activeTheme).toBe("light");
    expect([...homeConn.requests, ...remoteConn.requests].filter(({ path, init }) =>
      path === "/api/v1/settings/global" && init?.method === "PUT")).toEqual([]);
  });

  it("never falls back inline when quick portal root is absent and settles clamped quick cards as placed (W7)", async () => {
    const conn = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "Home",
      status: "open",
      access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/commodore/list") return jsonResponse({ commodores: [] });
        if (path === "/api/v1/settings/global") return jsonResponse(makeGlobalSettingsState({ experiments: { admiral: true } }));
        if (path === "/api/v1/admiral/state") return jsonResponse({ star: { state: "idle" }, run: { phase: "idle" } });
        if (path === "/api/v1/admiral/transcript") return jsonResponse({ entries: [] });
        return jsonResponse({ error: "not_found" }, 404);
      },
    });
    const { slots } = createFakeScreenSlots({ connections: [conn], home: conn, preferred: "home", withStorage: true });
    const host = document.createElement("div");
    document.body.appendChild(host);
    cleanups.push(() => host.remove());
    const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    const origInnerHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 1285 });
    // Simulate the reported 352x1261 max-height-clamped card measurement with 0 bubbles (offsetHeight >= maxCardDip 1261).
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        if (this.closest?.('.companion-chat-card[data-form="quick"]')) return 1300;
        return origOffsetHeight?.get ? origOffsetHeight.get.call(this) : 0;
      },
    });
    cleanups.push(() => {
      if (origOffsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", origOffsetHeight);
      Object.defineProperty(window, "innerHeight", { configurable: true, value: origInnerHeight });
    });

    const drawnVeils: number[] = [];
    let chatHandle: CompanionChatHandle | null = null;
    const baseTarget = {
      ...openTarget("home"),
      talk: { form: "quick", notice: null, words: null, selectionNonce: 0, openComposer: true, pendingDraft: null },
      card: { x: 2525, y: 12, width: 352, height: 121 },
      room: { x: 0, y: 0, width: 3200, height: 1285, scaleFactor: 1 },
      measured: false,
      veil: 7,
    } as never;
    act(() => {
      chatHandle = mountScreen(host, slots, {
        initialTarget: baseTarget,
        initialTheme: "dark",
        initialLocale: "ko",
        onTalk: () => undefined,
        onQuickSize: (size) => {
          const clampedHeight = Math.min(size.height, 1261);
          chatHandle?.setTarget({
            ...(baseTarget as object),
            measured: true,
            card: { x: 2525, y: 12, width: 352, height: clampedHeight },
          } as never);
        },
        onDrawn: (veil) => { drawnVeils.push(veil); },
      });
    });
    cleanups.push(() => { act(() => { chatHandle?.unmount(); }); });

    await vi.waitFor(async () => {
      await flushUi(30);
      const card = host.querySelector<HTMLElement>('.companion-chat-card[data-form="quick"]');
      expect(card).toBeTruthy();
      expect(card?.dataset.placed).toBe("true");
      expect(drawnVeils).toContain(7);
    });
    // Quick composer must live inside the dedicated quick-card portal root, never fallen back inline outside it.
    const quickCard = host.querySelector<HTMLElement>('.companion-chat-card[data-form="quick"]');
    const quickComposer = host.querySelector<HTMLElement>('[data-testid="admiral-composer-input"]');
    expect(quickComposer).toBeTruthy();
    expect(quickComposer?.closest('.companion-chat-card[data-form="quick"]')).toBe(quickCard);
  });
});
