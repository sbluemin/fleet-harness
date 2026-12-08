// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CommodoreAsk,
  CommodoreEvent,
  CommodoreStateView,
  CommodoreTranscriptEntry,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";

import {
  DEFAULT_EXPERIMENT_SETTINGS,
  type ConsoleExperimentSettings,
} from "@fleet-console/protocol/features/settings/shared/experiments";
import { DEFAULT_FONTS } from "@fleet-console/protocol/features/settings/shared/fonts";
import {
  mountCompanionChat,
  type CompanionChatHandle,
} from "../core/client/src/app/companion-chat.js";
import { openCommodoreConversation } from "../features/commodore/client/commodore-conversation.js";
import { requestQuotaPanelOpen } from "../features/quota/client/toolbar-summary.js";
import { mountScreenForTest } from "../core/client/src/app/mount-screen.js";
import { loadFeatureRegistry } from "../core/client/src/integration/feature-registry.js";
import type { GlobalSettingsState } from "../core/client/src/integration/types.js";
import {
  createFakeScreenSlots,
  createFakeServerConnection,
  createFakeSlotValue,
  type FakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
import {
  bindScreenSlotsForTest,
  bindScreenStorageForTest,
  hasScreenStorage,
} from "../core/client/src/runtime/screen-runtime.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { bindActiveServerForTest } from "../core/client/src/runtime/server-bucket.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";
import { fillCommodoreComposerDraft } from "../features/commodore/client/commodore-inbox-section.js";
import { deriveObjectiveSignal } from "../features/companion/client/companion-commodore-source.js";
import { ExperimentsSection } from "../features/settings/client/experiments-section.js";
import {
  failGlobalSettingsLoad,
  hydrateGlobalSettings,
} from "../features/settings/client/global-settings-store.js";
import type { TheWorldCoreDeps } from "../features/the-world/client/deps.js";
import { PortalDockEntry } from "../features/the-world/client/surfaces/portal-dock-entry.js";
import { enterTheWorld, exitTheWorld, getWorldStoreSnapshot, suspendTheWorld, unloadAllTheWorlds, unloadTheWorld } from "../features/the-world/client/world-store.js";
import type { DesktopCompanionControls, ScreenSlots } from "../slots/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COMMODORE_A = "11111111-1111-4111-8111-111111111111";
const COMMODORE_B = "22222222-2222-4222-8222-222222222222";
const THEATER_A = "theater-alpha";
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
): CommodoreStateView {
  return {
    boardReady: true,
    commodoreId,
    theaterIds: [theaterId],
    state: {
      alias,
      description: { text: "", rev: 0, updatedAt: 0 },
      asks,
    },
    enabled: true,
    defaults: { model: "opus[1m]", effort: "high" },
    active: true,
    run: {
      phase: "idle",
      totals: { session: 1, costUsd: 0, actions: 0 },
    },
    asks: { open: asks.filter((ask) => !ask.settled).length, objectives: {} },
  };
}

interface CompanionFixture {
  readonly connection: FakeServerConnection;
  readonly sentMessages: Array<{ readonly commodoreId: string; readonly text: string }>;
  readonly requestedPaths: Array<{ readonly method: string; readonly path: string }>;
  emitCommodoreEvent(event: CommodoreEvent): void;
}

function createCompanionFixture(options?: { readonly asksA?: CommodoreAsk[] }): CompanionFixture {
  const sentMessages: Array<{ readonly commodoreId: string; readonly text: string }> = [];
  const requestedPaths: Array<{ readonly method: string; readonly path: string }> = [];
  let nextSeq = 10;

  const views: Record<string, CommodoreStateView> = {
    [COMMODORE_A]: makeCommodoreView(COMMODORE_A, "Alpha Commodore", THEATER_A, options?.asksA ?? []),
    [COMMODORE_B]: makeCommodoreView(COMMODORE_B, "Beta Commodore", THEATER_B),
  };
  const transcripts: Record<string, CommodoreTranscriptEntry[]> = {
    [COMMODORE_A]: [
      { seq: 1, at: 1_700_000_001_000, kind: "text", text: "Alpha reporting in." },
    ],
    [COMMODORE_B]: [
      { seq: 1, at: 1_700_000_002_000, kind: "text", text: "Beta standing by." },
    ],
  };

  const connection = createFakeServerConnection({
    id: "home",
    kind: "home",
    label: "Local Console",
    status: "open",
    access: "full",
    onRequest: async (path, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      requestedPaths.push({ method, path });
      const parsedBody = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};

      if (path === "/api/v1/commodore/list") {
        return jsonResponse({
          commodores: [
            {
              commodoreId: COMMODORE_A,
              label: "Alpha",
              alias: "Alpha Commodore",
              theaters: [{ theaterId: THEATER_A, label: "Alpha Theater", status: "available" }],
            },
            {
              commodoreId: COMMODORE_B,
              label: "Beta",
              alias: "Beta Commodore",
              theaters: [{ theaterId: THEATER_B, label: "Beta Theater", status: "available" }],
            },
          ],
        });
      }
      if (path === "/api/v1/commodore/state") {
        const id = String(parsedBody.commodoreId ?? "");
        const view = views[id];
        return view ? jsonResponse(view) : jsonResponse({ error: "unknown_commodore" }, 404);
      }
      if (path === "/api/v1/commodore/transcript") {
        const id = String(parsedBody.commodoreId ?? "");
        return jsonResponse({
          entries: transcripts[id] ?? [],
          hasMore: false,
          clearedThrough: 0,
        });
      }
      if (path === "/api/v1/commodore/cli-status") {
        return jsonResponse({ status: "ready" });
      }
      if (path === "/api/v1/commodore/message") {
        const commodoreId = String(parsedBody.commodoreId ?? "");
        const text = String(parsedBody.text ?? "");
        sentMessages.push({ commodoreId, text });
        const entry: CommodoreTranscriptEntry = {
          seq: ++nextSeq,
          at: Date.now(),
          kind: "message",
          text,
        };
        transcripts[commodoreId] = [...(transcripts[commodoreId] ?? []), entry];
        return jsonResponse({ entry });
      }
      return jsonResponse({ error: "not_found" }, 404);
    },
  });

  return {
    connection,
    sentMessages,
    requestedPaths,
    emitCommodoreEvent(event) {
      connection.emitEvent("/api/v1/objectives/events", "commodore", JSON.stringify(event));
    },
  };
}

async function flushUi(ms = 40): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

describe("mountCompanionChat (independent commodore chat without main window)", () => {
  let root: HTMLDivElement;
  let handle: CompanionChatHandle | null = null;

  beforeEach(() => {
    handle = null;
    root = document.createElement("div");
    document.body.appendChild(root);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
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

  it("recovers initial selection from bootstrap, sends to the selected commodoreId, receives live SSE replies, and writes no settings or host storage", async () => {
    const fixture = createCompanionFixture();
    const bundle = createFakeScreenSlots({
      connections: [fixture.connection],
      home: fixture.connection,
      preferred: "home",
      layout: "wide",
      withStorage: true,
    });
    const hostStorageSetSpy = vi.spyOn(bundle.storage, "set");
    const { slots } = bundle;
    const onClose = vi.fn();

    act(() => {
      handle = mountCompanionChat(root, slots, {
        initialTarget: {
          open: true,
          commodoreId: COMMODORE_A,
          displayLabel: "Alpha Fallback",
        },
        initialTheme: "dark",
        initialLocale: "en",
        onClose,
      });
    });
    await flushUi(80);

    expect(fixture.connection.openStreams.has("/api/v1/objectives/events")).toBe(true);
    expect(root.querySelector("[data-companion-chat-title]")?.textContent).toBe("Alpha Commodore");
    expect(root.textContent).toContain("Alpha reporting in.");

    const composerInput = root.querySelector<HTMLElement>(".objectives-commodore-composer-input");
    expect(composerInput).not.toBeNull();
    expect(document.activeElement).toBe(composerInput);

    // Send a real message through the existing CommodoreComposer path.
    act(() => {
      fillCommodoreComposerDraft(COMMODORE_A, "Status report please");
    });
    await flushUi(40);
    const sendButton = root.querySelector<HTMLButtonElement>("button.fc-composer-send");
    expect(sendButton).not.toBeNull();
    expect(sendButton?.disabled).toBe(false);
    act(() => {
      sendButton?.click();
    });
    await flushUi(60);

    expect(fixture.sentMessages).toEqual([
      { commodoreId: COMMODORE_A, text: "Status report please" },
    ]);

    // Deliver real server turn sequence over /api/v1/objectives/events:
    // transcript(wake) opens the turn boundary required by commodoreConversationLiveEntries,
    // followed by run(turn) + live(text-delta) streaming, then confirmed transcript(text + result) + run(idle).
    act(() => {
      fixture.emitCommodoreEvent({
        op: "transcript",
        commodoreId: COMMODORE_A,
        theaterIds: [THEATER_A],
        entry: { seq: 12, at: Date.now(), kind: "wake", reasons: ["message"] },
      });
      fixture.emitCommodoreEvent({
        op: "run",
        commodoreId: COMMODORE_A,
        theaterIds: [THEATER_A],
        run: { phase: "turn", step: "text", totals: { session: 1, costUsd: 0, actions: 0 } },
      });
      fixture.emitCommodoreEvent({
        op: "live",
        commodoreId: COMMODORE_A,
        theaterIds: [THEATER_A],
        live: { kind: "text-delta", text: "Streaming live answer..." },
      });
    });
    await flushUi(60);
    expect(root.textContent).toContain("Streaming live answer...");

    act(() => {
      fixture.emitCommodoreEvent({
        op: "transcript",
        commodoreId: COMMODORE_A,
        theaterIds: [THEATER_A],
        entry: { seq: 13, at: Date.now(), kind: "text", text: "All systems green, Admiral." },
      });
      fixture.emitCommodoreEvent({
        op: "transcript",
        commodoreId: COMMODORE_A,
        theaterIds: [THEATER_A],
        entry: { seq: 14, at: Date.now(), kind: "result", outcome: "ok" },
      });
      fixture.emitCommodoreEvent({
        op: "run",
        commodoreId: COMMODORE_A,
        theaterIds: [THEATER_A],
        run: { phase: "idle", totals: { session: 1, costUsd: 0, actions: 1 } },
      });
    });
    await flushUi(60);
    expect(root.textContent).toContain("All systems green, Admiral.");
    expect(root.textContent).not.toContain("Streaming live answer...");

    // Least-privilege check: companion chat never writes global/font settings or host device storage.
    const settingWrites = fixture.requestedPaths.filter(
      (req) => req.path.startsWith("/api/v1/settings/") && req.method !== "GET",
    );
    expect(settingWrites).toEqual([]);
    expect(hostStorageSetSpy).not.toHaveBeenCalled();

    // Theme/locale updates bind cleanly against the write-free storage and leave host storage untouched.
    act(() => {
      handle?.setTheme("light");
      handle?.setLocale("ko");
    });
    await flushUi(40);
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(document.documentElement.getAttribute("lang")).toBe("ko");
    expect(hostStorageSetSpy).not.toHaveBeenCalled();
  });

  it("binds and releases a write-free ScreenStorage even when slots.shell.storage is null", async () => {
    const fixture = createCompanionFixture();
    const { slots } = createFakeScreenSlots({
      connections: [fixture.connection],
      home: fixture.connection,
      preferred: "home",
      layout: "wide",
      withStorage: false,
    });
    expect(slots.shell.storage).toBeNull();
    expect(hasScreenStorage()).toBe(false);

    const localStorageSetSpy = vi.spyOn(Storage.prototype, "setItem");
    try {
      act(() => {
        handle = mountCompanionChat(root, slots, {
          initialTarget: { open: true, commodoreId: COMMODORE_A },
          initialTheme: "dark",
          initialLocale: "en",
          onClose: () => undefined,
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

  it("switches to another selected commodoreId without cross-leaking messages", async () => {
    const fixture = createCompanionFixture();
    const { slots } = createFakeScreenSlots({
      connections: [fixture.connection],
      home: fixture.connection,
      preferred: "home",
      layout: "wide",
    });

    act(() => {
      handle = mountCompanionChat(root, slots, {
        initialTarget: { open: true, commodoreId: COMMODORE_A },
        initialLocale: "en",
        onClose: () => undefined,
      });
    });
    await flushUi(80);
    expect(root.textContent).toContain("Alpha reporting in.");

    act(() => {
      handle?.setTarget({ open: true, commodoreId: COMMODORE_B, displayLabel: "Beta" });
    });
    await flushUi(80);

    expect(root.querySelector("[data-companion-chat-title]")?.textContent).toBe("Beta Commodore");
    expect(root.textContent).toContain("Beta standing by.");
    expect(root.textContent).not.toContain("Alpha reporting in.");

    act(() => {
      fillCommodoreComposerDraft(COMMODORE_B, "Hello Beta");
    });
    await flushUi(40);
    act(() => {
      root.querySelector<HTMLButtonElement>("button.fc-composer-send")?.click();
    });
    await flushUi(60);

    expect(fixture.sentMessages).toEqual([
      { commodoreId: COMMODORE_B, text: "Hello Beta" },
    ]);
  });

  it("blurs focus and invokes onClose on Close button and non-IME Escape, and releases focus when target closes", async () => {
    const fixture = createCompanionFixture();
    const { slots } = createFakeScreenSlots({
      connections: [fixture.connection],
      home: fixture.connection,
      preferred: "home",
      layout: "wide",
    });
    const onClose = vi.fn();

    act(() => {
      handle = mountCompanionChat(root, slots, {
        initialTarget: { open: true, commodoreId: COMMODORE_A },
        initialLocale: "ko",
        onClose,
      });
    });
    await flushUi(80);

    const composerInput = root.querySelector<HTMLElement>(".objectives-commodore-composer-input");
    expect(composerInput).not.toBeNull();
    expect(document.activeElement).toBe(composerInput);

    // Escape during IME composition must NOT close the chat window.
    act(() => {
      const imeEsc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      Object.defineProperty(imeEsc, "isComposing", { value: true });
      window.dispatchEvent(imeEsc);
    });
    expect(onClose).not.toHaveBeenCalled();

    // Non-IME Escape blurs composer and notifies native window to close/hide.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(composerInput);

    // Re-focusing and clicking Close button also releases focus and calls onClose.
    act(() => {
      composerInput?.focus();
    });
    expect(document.activeElement).toBe(composerInput);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-chat-close="true"]')?.click();
    });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(document.activeElement).not.toBe(composerInput);

    // Transitioning open -> false clears active composer focus so hidden window cannot trap input.
    act(() => {
      composerInput?.focus();
    });
    act(() => {
      handle?.setTarget({ open: false, commodoreId: null });
    });
    await flushUi(40);
    expect(root.querySelector("[data-companion-chat-root]")?.getAttribute("data-open")).toBe("false");
    expect(root.contains(document.activeElement)).toBe(false);
  });

  it("renders pending commodore decision state via shared CommodoreChatPane and isolates it across commodore switches", async () => {
    const fixture = createCompanionFixture({
      asksA: [
        {
          id: "ask-alpha-1",
          at: 1_700_000_005_000,
          reason: "Confirm popup width",
          objectiveId: null,
          questions: [
            {
              id: "q1",
              text: "Approve 460 DIP companion popup?",
              options: [{ id: "yes", label: "Approve" }],
              multiSelect: false,
            },
          ],
        },
      ],
    });
    const { slots } = createFakeScreenSlots({
      connections: [fixture.connection],
      home: fixture.connection,
      preferred: "home",
      layout: "wide",
    });

    act(() => {
      handle = mountCompanionChat(root, slots, {
        initialTarget: { open: true, commodoreId: COMMODORE_A },
        initialLocale: "en",
        onClose: () => undefined,
      });
    });
    await flushUi(80);
    expect(root.textContent).toContain("Approve 460 DIP companion popup?");

    act(() => {
      handle?.setTarget({ open: true, commodoreId: COMMODORE_B });
    });
    await flushUi(80);
    expect(root.textContent).not.toContain("Approve 460 DIP companion popup?");
    expect(root.textContent).toContain("Beta standing by.");
  });

  it("wires lightweight commodore board (inbox quick approve), attention-first header switcher, and external links", async () => {
    const approvedCalls: Array<Record<string, unknown>> = [];
    const objectiveB: Objective = {
      id: "obj-beta-1",
      commodoreId: COMMODORE_B,
      theaterId: THEATER_B,
      title: "Ship companion board",
      createdAt: 1_700_000_000_000,
      commander: { sessionName: "cmd-b", started: true },
      note: "Verify https://example.com/pr/42",
      attachments: [],
      results: [],
      planning: false,
      criteriaOpen: true,
      stoppedAt: null,
      dueDate: null,
      today: false,
      addedBy: null,
      requestSource: null,
      done: null,
      awaitingHandoff: false,
      awaitingReview: false,
      handoff: null,
      extensions: [],
      extensionActive: false,
      criteria: [],
      criteriaProposals: [
        {
          id: "prop-1",
          kind: "add",
          text: "Approve via companion chat",
        },
      ],
      members: [],
      missions: [],
      followups: [],
      followupBatches: [],
      followupHistory: null,
      origin: null,
      consultations: [],
      decisions: [],
      personHolds: [
        {
          target: "criteria",
          at: 1_700_000_011_000,
          reason: "Ready for approval https://example.com/pr/42",
          by: { kind: "commodore", commodoreId: COMMODORE_B },
          requestId: null,
          settled: null,
        },
      ],
      commenced: true,
      removed: null,
      merged: [],
    };

    const views: Record<string, CommodoreStateView> = {
      [COMMODORE_A]: makeCommodoreView(COMMODORE_A, "Alpha Commodore", THEATER_A),
      [COMMODORE_B]: makeCommodoreView(COMMODORE_B, "Beta Commodore", THEATER_B),
    };
    let currentObjB: Objective = objectiveB;

    const connection = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "Local Console",
      status: "open",
      access: "full",
      onRequest: async (path, init) => {
        const parsedBody = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({
            commodores: [
              {
                commodoreId: COMMODORE_A,
                label: "Alpha",
                alias: "Alpha Commodore",
                theaters: [{ theaterId: THEATER_A, label: "Alpha Theater", status: "available" }],
              },
              {
                commodoreId: COMMODORE_B,
                label: "Beta",
                alias: "Beta Commodore",
                theaters: [{ theaterId: THEATER_B, label: "Beta Theater", status: "available" }],
              },
            ],
          });
        }
        if (path === "/api/v1/commodore/state") {
          const view = views[String(parsedBody.commodoreId ?? "")];
          return view ? jsonResponse(view) : jsonResponse({ error: "unknown_commodore" }, 404);
        }
        if (path === "/api/v1/commodore/transcript") {
          return jsonResponse({
            entries: [
              { seq: 1, at: 1_700_000_001_000, kind: "text", text: "See https://example.com/pr/42" },
            ],
            hasMore: false,
            clearedThrough: 0,
          });
        }
        if (path === "/api/v1/commodore/cli-status") {
          return jsonResponse({ status: "ready" });
        }
        if (path === "/api/v1/objectives/state") {
          const id = String(parsedBody.commodoreId ?? "");
          return jsonResponse({
            objectives: id === COMMODORE_B ? [currentObjB] : [],
            launch: { available: true },
          });
        }
        if (path === "/api/v1/objectives/criterion/approve") {
          approvedCalls.push(parsedBody);
          currentObjB = {
            ...currentObjB,
            criteriaProposals: [],
            personHolds: [
              {
                ...currentObjB.personHolds[0]!,
                settled: { at: Date.now(), by: "human", outcome: "answered" },
              },
            ],
          };
          return jsonResponse({ objective: currentObjB });
        }
        return jsonResponse({ error: "not_found" }, 404);
      },
    });

    const bundle = createFakeScreenSlots({
      connections: [connection],
      home: connection,
      preferred: "home",
      layout: "wide",
    });
    const openExternalSpy = vi.spyOn(bundle.slots.shell, "openExternal");
    const onSelectCommodore = vi.fn();

    act(() => {
      handle = mountCompanionChat(root, bundle.slots, {
        initialTarget: { open: true, commodoreId: COMMODORE_A },
        initialTheme: "light",
        initialLocale: "en",
        onClose: () => undefined,
        onSelectCommodore,
      });
    });
    await flushUi(100);

    // V1: theme synced synchronously on documentElement.
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");

    // F1: switcher shows attention indicator for Beta while viewing Alpha, and sorts Beta first.
    const trigger = root.querySelector<HTMLButtonElement>('[data-companion-switcher-trigger="true"]');
    expect(trigger).not.toBeNull();
    expect(root.querySelector('[data-companion-switcher-attention="true"]')).not.toBeNull();

    act(() => {
      trigger?.click();
    });
    await flushUi(40);
    const items = [...root.querySelectorAll<HTMLButtonElement>("[data-companion-switcher-item]")];
    expect(items.map((el) => el.getAttribute("data-companion-switcher-item"))).toEqual([
      COMMODORE_B,
      COMMODORE_A,
    ]);
    expect(items[0]?.getAttribute("data-needs-attention")).toBe("true");

    // Clicking Beta switches immediately and notifies host bridge callback.
    act(() => {
      items[0]?.click();
    });
    await flushUi(100);
    expect(onSelectCommodore).toHaveBeenCalledWith(COMMODORE_B, "Beta Commodore", "home");
    expect(root.querySelector("[data-companion-chat-title]")?.textContent).toBe("Beta Commodore");

    // D2: inbox quick approve renders and posts to /api/v1/objectives/criterion/approve.
    const quickBtn = root.querySelector<HTMLButtonElement>("button.commodore-decision-quick");
    expect(quickBtn).not.toBeNull();
    act(() => {
      quickBtn?.click();
    });
    await flushUi(80);
    expect(approvedCalls).toHaveLength(1);
    expect(approvedCalls[0]).toMatchObject({ objectiveId: "obj-beta-1", proposalId: "prop-1" });

    // Fix 2: clicking an external https:// link routes through slots.shell.openExternal.
    const externalAnchor = root.querySelector<HTMLAnchorElement>('a[href="https://example.com/pr/42"]');
    expect(externalAnchor).not.toBeNull();
    act(() => {
      externalAnchor?.click();
    });
    expect(openExternalSpy).toHaveBeenCalledWith("https://example.com/pr/42");
  });

  it("supports inline objective drawer (non-hold criteria approval, review completion, PR link, console handoff with objectiveId), unified header status, and single ask open-objective button", async () => {
    const approvedCalls: Array<Record<string, unknown>> = [];
    const completedCalls: Array<Record<string, unknown>> = [];
    const onOpenMainWindow = vi.fn();
    const onClose = vi.fn();

    const activeObjective: Objective = {
      commodoreId: COMMODORE_A,
      id: "obj-a-active",
      theaterId: THEATER_A,
      title: "Active Commenced Objective",
      createdAt: 1_700_000_001_000,
      commander: { sessionName: "cmd-a", started: false },
      note: "",
      attachments: [],
      results: [
        {
          kind: "pr",
          id: "res-pr-99",
          label: "Ship companion drawer",
          url: "https://github.com/org/repo/pull/99",
          host: "github.com",
          owner: "org",
          repo: "repo",
          number: 99,
          createdAt: 1_700_000_001_000,
          updatedAt: 1_700_000_001_000,
          observation: { state: "open", checkedAt: 1_700_000_001_000, stale: false, title: "Ship companion drawer" },
        },
      ],
      planning: false,
      criteriaOpen: false,
      stoppedAt: null,
      dueDate: null,
      today: false,
      addedBy: null,
      requestSource: null,
      done: null,
      awaitingHandoff: false,
      awaitingReview: false,
      handoff: null,
      extensions: [],
      extensionActive: false,
      criteria: [{ id: "crit-1", text: "Drawer opens inline", by: "human", met: "Verified" }],
      criteriaProposals: [],
      members: [{ id: "mem-1", role: "Builder", by: "commander", launch: null, sessionName: null, switchesLive: false, next: null }],
      missions: [
        {
          id: "m-1",
          title: "Implement drawer",
          text: "Implement drawer",
          done: false,
          prerequisites: [],
          why: {},
          member: "mem-1",
          objectiveId: null,
          sessionName: null,
          records: [],
          seen: 0,
        },
      ],
      followups: [],
      followupBatches: [],
      followupHistory: null,
      origin: null,
      consultations: [],
      decisions: [],
      personHolds: [],
      commenced: true,
      removed: null,
      merged: [],
    };

    let reviewObjective: Objective = {
      ...activeObjective,
      id: "obj-a-review",
      title: "Review & Non-Hold Criteria Objective",
      results: [],
      missions: [],
      criteria: [],
      criteriaProposals: [
        { id: "prop-nohold-1", kind: "add", text: "Verify non-hold criteria approval" },
      ],
      awaitingReview: true,
      personHolds: [],
      commenced: true,
    };

    const askA: CommodoreAsk = {
      id: "ask-a-1",
      at: 1_700_000_002_000,
      reason: "Need direction on active objective",
      objectiveId: "obj-a-active",
      questions: [
        {
          id: "q-1",
          text: "Proceed with drawer?",
          multiSelect: false,
          options: [
            { id: "opt-yes", label: "Yes" },
            { id: "opt-no", label: "No" },
          ],
        },
      ],
    };

    const viewA: CommodoreStateView = makeCommodoreView(COMMODORE_A, "Alpha Commodore", THEATER_A, [askA]);

    const connection = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "Local Console",
      status: "open",
      access: "full",
      onRequest: async (path, init) => {
        const parsedBody = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({
            commodores: [
              {
                commodoreId: COMMODORE_A,
                label: "Alpha",
                alias: "Alpha Commodore",
                theaters: [{ theaterId: THEATER_A, label: "Alpha Theater", status: "available" }],
              },
            ],
          });
        }
        if (path === "/api/v1/commodore/state") {
          return jsonResponse(viewA);
        }
        if (path === "/api/v1/commodore/transcript") {
          return jsonResponse({ entries: [], hasMore: false, clearedThrough: 0 });
        }
        if (path === "/api/v1/commodore/cli-status") {
          return jsonResponse({ status: "ready" });
        }
        if (path === "/api/v1/objectives/state") {
          return jsonResponse({
            objectives: [activeObjective, reviewObjective],
            launch: { available: true },
          });
        }
        if (path === "/api/v1/objectives/finished") {
          return jsonResponse({ objectives: [] });
        }
        if (path === "/api/v1/objectives/criterion/approve") {
          approvedCalls.push(parsedBody);
          reviewObjective = { ...reviewObjective, criteriaProposals: [] };
          return jsonResponse({ objective: reviewObjective });
        }
        if (path === "/api/v1/objectives/objective/complete") {
          completedCalls.push(parsedBody);
          reviewObjective = {
            ...reviewObjective,
            awaitingReview: false,
            done: { at: Date.now(), by: "human" },
          };
          return jsonResponse({ objective: reviewObjective });
        }
        return jsonResponse({ error: "not_found" }, 404);
      },
    });

    const bundle = createFakeScreenSlots({
      connections: [connection],
      home: connection,
      preferred: "home",
      layout: "wide",
    });
    const openExternalSpy = vi.spyOn(bundle.slots.shell, "openExternal");

    act(() => {
      handle = mountCompanionChat(root, bundle.slots, {
        initialTarget: { open: true, commodoreId: COMMODORE_A },
        initialTheme: "dark",
        initialLocale: "en",
        onClose,
        onOpenMainWindow,
      });
    });
    await flushUi(100);

    // Header reflects attention state (warn tone) while ask & review/criteria are pending.
    const statusEl = root.querySelector<HTMLElement>(".companion-chat-status");
    expect(statusEl?.getAttribute("data-tone")).toBe("warn");

    // Expand Ask detail card and verify only ONE "Open objective" button is rendered (Fix 5).
    const decisionTitleBtn = root.querySelector<HTMLButtonElement>("button.commodore-decision-title");
    expect(decisionTitleBtn).not.toBeNull();
    act(() => {
      decisionTitleBtn?.click();
    });
    await flushUi(60);
    const openObjectiveButtons = [...root.querySelectorAll<HTMLButtonElement>(".commodore-decision-card button.group-chat-link")];
    expect(openObjectiveButtons).toHaveLength(1);

    // Clicking the Ask card's "Open objective" button opens the inline drawer without opening the main Console.
    act(() => {
      openObjectiveButtons[0]?.click();
    });
    await flushUi(60);
    expect(onOpenMainWindow).not.toHaveBeenCalled();
    expect(root.querySelector('[data-companion-objective-detail="obj-a-active"]')).not.toBeNull();

    // Clicking the PR link routes through slots.shell.openExternal.
    const prLinkBtn = root.querySelector<HTMLButtonElement>('[data-companion-result-link="true"]');
    expect(prLinkBtn).not.toBeNull();
    act(() => {
      prLinkBtn?.click();
    });
    expect(openExternalSpy).toHaveBeenCalledWith("https://github.com/org/repo/pull/99");

    // Clicking "Open in Console" passes commodoreId, objectiveId, and connectionId.
    const openConsoleBtn = root.querySelector<HTMLButtonElement>('[data-companion-objective-open-console="true"]');
    expect(openConsoleBtn).not.toBeNull();
    act(() => {
      openConsoleBtn?.click();
    });
    expect(onOpenMainWindow).toHaveBeenCalledWith(COMMODORE_A, "obj-a-active", "home");

    // Navigate back to list, open non-hold criteria/review objective, approve criteria, then complete review.
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-back="true"]')?.click();
    });
    await flushUi(40);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-item="obj-a-review"]')?.click();
    });
    await flushUi(40);
    expect(root.querySelector('[data-companion-objective-detail="obj-a-review"]')).not.toBeNull();

    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-proposal-approve="prop-nohold-1"]')?.click();
    });
    await flushUi(80);
    expect(approvedCalls).toHaveLength(1);
    expect(approvedCalls[0]).toMatchObject({ objectiveId: "obj-a-review", proposalId: "prop-nohold-1" });

    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-complete="true"]')?.click();
    });
    await flushUi(80);
    expect(completedCalls).toHaveLength(1);
    expect(completedCalls[0]).toMatchObject({ objectiveId: "obj-a-review" });

    // Settle the Ask over SSE -> remaining commenced objective (commander.started=false) keeps header in live state (D2).
    act(() => {
      connection.emitEvent("/api/v1/objectives/events", "commodore", JSON.stringify({
        op: "state",
        commodoreId: COMMODORE_A,
        theaterIds: [THEATER_A],
        change: "asks",
        state: { ...viewA.state, asks: [] },
      }));
    });
    await flushUi(80);
    expect(root.querySelector<HTMLElement>(".companion-chat-status")?.getAttribute("data-tone")).toBe("live");

    // Escape closes the inline drawer first without closing the companion chat window.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await flushUi(40);
    expect(root.querySelector('[data-companion-objective-drawer="true"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("supports H1 multi-connection routing & remote/WSL badges, D1 inline tool approvals + openAsk auto-expand, and D3 keyboard switcher/cycling", async () => {
    const answeredApprovals: Array<Record<string, unknown>> = [];
    const onSelectCommodore = vi.fn();
    const onCycleAttention = vi.fn();

    const askA: CommodoreAsk = {
      id: "ask-open-1",
      at: 1_700_000_005_000,
      reason: "Need immediate answer",
      objectiveId: null,
      questions: [
        {
          id: "q1",
          text: "Proceed with deployment?",
          options: [
            { id: "yes", label: "Proceed" },
            { id: "no", label: "Hold" },
          ],
          multiSelect: false,
        },
      ],
    };

    const homeConn = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "macOS local",
      status: "open",
      access: "full",
      onRequest: async (path, init) => {
        const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({
            commodores: [
              {
                commodoreId: COMMODORE_A,
                label: "Alpha",
                alias: "Alpha Home",
                theaters: [{ theaterId: THEATER_A, label: "Alpha Theater", status: "available" }],
              },
            ],
          });
        }
        if (path === "/api/v1/commodore/state") {
          return jsonResponse(makeCommodoreView(COMMODORE_A, "Alpha Home", THEATER_A, [askA]));
        }
        if (path === "/api/v1/commodore/transcript") {
          return jsonResponse({ entries: [{ seq: 1, at: 1_700_000_001_000, kind: "text", text: "Home ready." }], hasMore: false, clearedThrough: 0 });
        }
        if (path === "/api/v1/commodore/cli-status") return jsonResponse({ status: "ready" });
        if (path === "/api/v1/approvals/list") {
          return jsonResponse({
            requests: [
              {
                id: "appr-1",
                type: "computer.use",
                status: "pending",
                createdAt: 1_700_000_010_000,
                payload: { summary: "Run build check", targetId: COMMODORE_A },
              },
            ],
          });
        }
        if (path === "/api/v1/approvals/answer") {
          answeredApprovals.push(body);
          return jsonResponse({ ok: true });
        }
        return jsonResponse({ error: "not_found" }, 404);
      },
    });

    const wslConn = createFakeServerConnection({
      id: "wsl-ubuntu",
      kind: "remote",
      label: "Ubuntu",
      status: "open",
      access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({
            commodores: [
              {
                commodoreId: COMMODORE_B,
                label: "Beta",
                alias: "Beta WSL",
                theaters: [{ theaterId: THEATER_B, label: "Beta Theater", status: "available" }],
              },
            ],
          });
        }
        if (path === "/api/v1/commodore/state") {
          return jsonResponse(makeCommodoreView(COMMODORE_B, "Beta WSL", THEATER_B, [
            {
              id: "ask-wsl-1",
              at: 1_700_000_006_000,
              reason: "WSL question",
              objectiveId: null,
              questions: [{ id: "qw", text: "Continue on WSL?", options: [{ id: "ok", label: "Yes" }], multiSelect: false }],
            },
          ]));
        }
        if (path === "/api/v1/commodore/transcript") {
          return jsonResponse({ entries: [{ seq: 1, at: 1_700_000_002_000, kind: "text", text: "WSL standing by." }], hasMore: false, clearedThrough: 0 });
        }
        if (path === "/api/v1/commodore/cli-status") return jsonResponse({ status: "ready" });
        if (path === "/api/v1/approvals/list") return jsonResponse({ requests: [] });
        return jsonResponse({ error: "not_found" }, 404);
      },
    });

    const bundle = createFakeScreenSlots({
      connections: [homeConn, wslConn],
      home: homeConn,
      preferred: "home",
      layout: "wide",
    });

    act(() => {
      handle = mountCompanionChat(root, bundle.slots, {
        initialTarget: {
          open: true,
          commodoreId: COMMODORE_A,
          connectionId: "home",
          openAsk: true,
        },
        initialLocale: "en",
        connectionMetaById: {
          home: { kind: "home", label: "macOS local" },
          "wsl-ubuntu": { kind: "wsl", label: "Ubuntu" },
        },
        onClose: () => undefined,
        onSelectCommodore,
        onCycleAttention,
      });
    });
    await flushUi(120);

    // D1: Inline ApprovalHost is mounted and renders pending approval with approve action.
    const approvalHost = root.querySelector('[data-companion-approval-host="true"]');
    expect(approvalHost).not.toBeNull();
    expect(approvalHost?.getAttribute("data-pending-count")).toBe("1");
    expect(root.textContent).toContain("Run build check");
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-approval-approve="appr-1"]')?.click();
    });
    await flushUi(80);
    expect(answeredApprovals).toEqual([{ id: "appr-1", decision: "approve" }]);

    // D1: openAsk=true immediately expanded the Ask bar (aria-expanded="true") with options visible.
    const decisionTitle = root.querySelector<HTMLButtonElement>("button.commodore-decision-title");
    expect(decisionTitle?.getAttribute("aria-expanded")).toBe("true");
    expect(root.textContent).toContain("Proceed with deployment?");

    // H1: Home header has no remote/WSL badge; Cmd/Ctrl+K opens multi-server switcher showing WSL badge.
    expect(root.querySelector('[data-companion-server-badge="header"]')).toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await flushUi(40);
    expect(root.querySelector('[data-companion-switcher-menu="true"]')).not.toBeNull();
    const wslItem = root.querySelector<HTMLButtonElement>('[data-companion-switcher-item="' + COMMODORE_B + '"][data-connection-id="wsl-ubuntu"]');
    expect(wslItem).not.toBeNull();
    expect(wslItem?.querySelector('[data-companion-server-badge="switcher"]')?.getAttribute("data-connection-kind")).toBe("wsl");

    // D3: ArrowDown + Enter selects Beta WSL across servers and updates header with WSL badge.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    await flushUi(20);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await flushUi(120);
    expect(onSelectCommodore).toHaveBeenCalledWith(COMMODORE_B, "Beta WSL", "wsl-ubuntu");
    expect(root.querySelector('[data-companion-chat-title]')?.textContent).toBe("Beta WSL");
    expect(root.querySelector('[data-companion-server-badge="header"]')?.getAttribute("data-connection-kind")).toBe("wsl");
    expect(root.textContent).toContain("WSL standing by.");

    // D3: Alt+Shift+N cycles back to the other attention-needing commodore (Alpha Home).
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "N", code: "KeyN", altKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    });
    await flushUi(120);
    expect(onSelectCommodore).toHaveBeenLastCalledWith(COMMODORE_A, "Alpha Home", "home");
  });

  it("supports D2 complete objective drawer (sealed evidence viewer, commence, extend, followups, retrospective) and Fix 5 in-chat commodore switch", async () => {
    const startCalls: Array<Record<string, unknown>> = [];
    const extendCalls: Array<Record<string, unknown>> = [];
    const completeCalls: Array<Record<string, unknown>> = [];
    const onOpenMainWindow = vi.fn();

    const plannedObj: Objective = {
      commodoreId: COMMODORE_A,
      id: "obj-plan-1",
      theaterId: THEATER_A,
      title: "Planned Objective",
      createdAt: 1_700_000_001_000,
      commander: { sessionName: "cmd-plan", started: false },
      note: "",
      attachments: [],
      results: [],
      planning: true,
      criteriaOpen: false,
      stoppedAt: null,
      dueDate: null,
      today: false,
      addedBy: null,
      requestSource: null,
      done: null,
      awaitingHandoff: false,
      awaitingReview: false,
      handoff: null,
      extensions: [],
      extensionActive: false,
      criteria: [],
      criteriaProposals: [],
      members: [],
      missions: [],
      followups: [],
      followupBatches: [],
      followupHistory: null,
      origin: null,
      consultations: [],
      decisions: [],
      personHolds: [],
      commenced: false,
      removed: null,
      merged: [],
    };

    const reviewObj: Objective = {
      ...plannedObj,
      id: "obj-review-full",
      title: "Review With Evidence & Followups",
      planning: false,
      commenced: true,
      awaitingReview: true,
      handoff: {
        at: 1_700_000_020_000,
        by: "commander",
        retrospective: {
          wentWell: [{ point: "Clean modular diff", because: "Shared contract was clear" }],
          fellShort: [{ point: "Initial flake", ifOnly: "Add deterministic wait" }],
        },
      },
      results: [
        {
          kind: "evidence",
          id: "ev-txt-1",
          evidenceId: "sha-ev-1",
          sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          name: "report.md",
          label: "Verification Report",
          mediaType: "text/plain",
          bytes: 512,
          capturedAt: 1_700_000_015_000,
          createdAt: 1_700_000_015_000,
          updatedAt: 1_700_000_015_000,
          note: "All checks passed",
        },
      ],
      followups: [
        {
          id: "fu-1",
          rev: 2,
          state: "open",
          title: "Add telemetry dashboard",
          summary: "Track latency metrics",
          userImpact: "Faster regression detection",
          fromMission: "m-1",
          brief: "Build telemetry",
          evidence: [],
          at: 1_700_000_018_000,
          updatedAt: 1_700_000_018_000,
          batchId: null,
          discarded: null,
        },
      ],
    };

    const connection = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "Local Console",
      status: "open",
      access: "full",
      onRequest: async (path, init) => {
        const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({
            commodores: [
              { commodoreId: COMMODORE_A, label: "Alpha", alias: "Alpha", theaters: [{ theaterId: THEATER_A, label: "T-A", status: "available" }] },
              { commodoreId: COMMODORE_B, label: "Beta", alias: "Beta", theaters: [{ theaterId: THEATER_B, label: "T-B", status: "available" }] },
            ],
          });
        }
        if (path === "/api/v1/commodore/state") {
          const id = String(body.commodoreId ?? "");
          return jsonResponse(makeCommodoreView(id, id === COMMODORE_A ? "Alpha" : "Beta", id === COMMODORE_A ? THEATER_A : THEATER_B));
        }
        if (path === "/api/v1/commodore/transcript") return jsonResponse({ entries: [], hasMore: false, clearedThrough: 0 });
        if (path === "/api/v1/commodore/cli-status") return jsonResponse({ status: "ready" });
        if (path === "/api/v1/approvals/list") return jsonResponse({ requests: [] });
        if (path === "/api/v1/objectives/state") {
          return jsonResponse({ objectives: [plannedObj, reviewObj], launch: { available: true } });
        }
        if (path === "/api/v1/objectives/finished") return jsonResponse({ objectives: [] });
        if (path.startsWith("/api/v1/objectives/result/file")) {
          return new Response("# Sealed Verification\nEverything is green.", {
            status: 200,
            headers: { "Content-Type": "text/plain" },
          });
        }
        if (path === "/api/v1/objectives/commander/start") {
          startCalls.push(body);
          return jsonResponse({ objective: { ...plannedObj, commenced: true, planning: false } });
        }
        if (path === "/api/v1/objectives/objective/extend") {
          extendCalls.push(body);
          return jsonResponse({ objective: { ...reviewObj, awaitingReview: false, extensionActive: true } });
        }
        if (path === "/api/v1/objectives/objective/complete") {
          completeCalls.push(body);
          return jsonResponse({ objective: { ...reviewObj, awaitingReview: false, done: { at: Date.now(), by: "human" } } });
        }
        return jsonResponse({ error: "not_found" }, 404);
      },
    });

    const bundle = createFakeScreenSlots({
      connections: [connection],
      home: connection,
      preferred: "home",
      layout: "wide",
    });

    act(() => {
      handle = mountCompanionChat(root, bundle.slots, {
        initialTarget: { open: true, commodoreId: COMMODORE_A, connectionId: "home" },
        initialLocale: "en",
        onClose: () => undefined,
        onOpenMainWindow,
      });
    });
    await flushUi(100);

    // Open Goals via shared CommodoreContextRail chip and inspect planned objective -> commence posts to /commander/start.
    act(() => {
      const goalsChip = Array.from(root.querySelectorAll<HTMLButtonElement>(".context-rail-chip.is-extra")).find(
        (btn) => btn.textContent?.includes("Goals") || btn.textContent?.includes("목표"),
      );
      goalsChip?.click();
    });
    await flushUi(60);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-item="obj-plan-1"]')?.click();
    });
    await flushUi(60);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-commence-btn="true"]')?.click();
    });
    await flushUi(60);
    expect(startCalls).toHaveLength(1);
    expect(startCalls[0]).toMatchObject({ objectiveId: "obj-plan-1" });

    // Switch to reviewObj: verify retrospective, sealed evidence viewer, extend, and followup completion.
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-back="true"]')?.click();
    });
    await flushUi(40);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-item="obj-review-full"]')?.click();
    });
    await flushUi(60);

    // Retrospective is rendered.
    expect(root.querySelector('[data-companion-objective-retro="true"]')?.textContent).toContain("Clean modular diff");

    // Sealed evidence item is clickable and renders inline markdown/text content.
    const evidenceBtn = root.querySelector<HTMLButtonElement>('[data-companion-result-evidence="ev-txt-1"]');
    expect(evidenceBtn).not.toBeNull();
    act(() => {
      evidenceBtn?.click();
    });
    await flushUi(80);
    expect(root.querySelector('[data-companion-evidence-viewer="ev-txt-1"]')).not.toBeNull();
    expect(root.textContent).toContain("Sealed Verification");
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-evidence-back="true"]')?.click();
    });
    await flushUi(40);

    // Select follow-up candidate and complete -> posts batchId + followups to /objective/complete.
    const followupCheckbox = root.querySelector<HTMLInputElement>('[data-companion-followup-item="fu-1"] input[type="checkbox"]');
    expect(followupCheckbox).not.toBeNull();
    act(() => {
      followupCheckbox?.click();
    });
    await flushUi(20);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-complete="true"]')?.click();
    });
    await flushUi(60);
    expect(completeCalls).toHaveLength(1);
    expect(completeCalls[0]).toMatchObject({
      objectiveId: "obj-review-full",
      followups: [{ id: "fu-1", rev: 2 }],
    });
    expect(typeof completeCalls[0]?.batchId).toBe("string");

    // Extend / feedback form on completed/review objective posts to /objective/extend.
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-extend-toggle="true"]')?.click();
    });
    await flushUi(20);
    const textarea = root.querySelector<HTMLTextAreaElement>(".companion-objective-extend-input");
    expect(textarea).not.toBeNull();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "Also verify dark mode rim");
      textarea?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushUi(20);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-extend-submit="true"]')?.click();
    });
    await flushUi(60);
    expect(extendCalls).toHaveLength(1);
    expect(extendCalls[0]).toMatchObject({
      objectiveId: "obj-review-full",
      context: "Also verify dark mode rim",
    });
    expect(onOpenMainWindow).not.toHaveBeenCalled();
  });

  it("supports Phase 4 background Remote/WSL SSE, searchable switcher with type badges, openMode routing, and F1 Attention Queue auto-advance", async () => {
    const answeredApprovals: Array<Record<string, unknown>> = [];
    const answeredRemoteAsks: Array<Record<string, unknown>> = [];
    const onOpenAttentionQueue = vi.fn();

    const homeConn = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "macOS local",
      status: "open",
      access: "full",
      onRequest: async (path, init) => {
        const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({
            commodores: [
              {
                commodoreId: COMMODORE_A,
                label: "Alpha",
                alias: "Alpha Home",
                theaters: [{ theaterId: THEATER_A, label: "Alpha Theater", status: "available" }],
              },
            ],
          });
        }
        if (path === "/api/v1/commodore/state") {
          return jsonResponse(makeCommodoreView(COMMODORE_A, "Alpha Home", THEATER_A));
        }
        if (path === "/api/v1/commodore/transcript") {
          return jsonResponse({ entries: [], hasMore: false, clearedThrough: 0 });
        }
        if (path === "/api/v1/commodore/cli-status") return jsonResponse({ status: "ready" });
        if (path === "/api/v1/objectives/state") return jsonResponse({ objectives: [], launch: { available: true } });
        if (path === "/api/v1/approvals/list") {
          return jsonResponse({
            requests: answeredApprovals.length > 0
              ? []
              : [
                  {
                    id: "appr-home-1",
                    type: "computer.use",
                    status: "pending",
                    createdAt: 1_700_000_010_000,
                    payload: { summary: "Approve home tool", targetId: COMMODORE_A },
                  },
                ],
          });
        }
        if (path === "/api/v1/approvals/answer") {
          answeredApprovals.push(body);
          return jsonResponse({ ok: true });
        }
        return jsonResponse({ error: "not_found" }, 404);
      },
    });

    const remoteAsk: CommodoreAsk = {
      id: "ask-remote-live",
      at: 1_700_000_020_000,
      reason: "Remote deployment",
      objectiveId: null,
      questions: [
        {
          id: "q-rem",
          text: "Ship remote build?",
          options: [{ id: "ship", label: "Ship now" }],
          multiSelect: false,
        },
        {
          id: "q-rem-note",
          text: "Release note?",
          options: [],
          multiSelect: false,
        },
      ],
    };
    const remoteProposalObj: Objective = {
      commodoreId: COMMODORE_B,
      id: "obj-remote-live",
      theaterId: THEATER_B,
      title: "Remote Canary Gate",
      createdAt: 1_700_000_021_000,
      commander: { sessionName: null, started: false },
      note: "",
      attachments: [],
      results: [],
      planning: true,
      criteriaOpen: true,
      stoppedAt: null,
      dueDate: null,
      today: false,
      addedBy: null,
      requestSource: null,
      done: null,
      awaitingHandoff: false,
      awaitingReview: false,
      handoff: null,
      extensions: [],
      extensionActive: false,
      criteria: [],
      criteriaProposals: [{ id: "cp-rem-1", kind: "add", text: "Pass remote canary checks" }],
      members: [],
      missions: [],
      followups: [],
      followupBatches: [],
      followupHistory: null,
      origin: null,
      consultations: [],
      decisions: [],
      personHolds: [],
      commenced: false,
      removed: null,
      merged: [],
    };
    let remoteHasAsk = false;
    let remoteHasProposal = false;

    const remoteConn = createFakeServerConnection({
      id: "remote-lab",
      kind: "remote",
      label: "Sub Remote Console Lab",
      status: "open",
      access: "full",
      onRequest: async (path, init) => {
        const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({
            commodores: [
              {
                commodoreId: COMMODORE_B,
                label: "Beta",
                alias: "Beta Remote",
                theaters: [{ theaterId: THEATER_B, label: "Beta Theater", status: "available" }],
              },
            ],
          });
        }
        if (path === "/api/v1/commodore/state") {
          return jsonResponse(
            makeCommodoreView(COMMODORE_B, "Beta Remote", THEATER_B, remoteHasAsk ? [remoteAsk] : []),
          );
        }
        if (path === "/api/v1/commodore/transcript") return jsonResponse({ entries: [], hasMore: false, clearedThrough: 0 });
        if (path === "/api/v1/commodore/cli-status") return jsonResponse({ status: "ready" });
        if (path === "/api/v1/commodore/ask/answer") {
          answeredRemoteAsks.push(body);
          remoteHasAsk = false;
          return jsonResponse(makeCommodoreView(COMMODORE_B, "Beta Remote", THEATER_B, []));
        }
        if (path === "/api/v1/objectives/state") {
          return jsonResponse({
            objectives: remoteHasProposal ? [remoteProposalObj] : [],
            launch: { available: true },
          });
        }
        if (path === "/api/v1/objectives/finished") return jsonResponse({ objectives: [] });
        if (path === "/api/v1/approvals/list") return jsonResponse({ requests: [] });
        return jsonResponse({ error: "not_found" }, 404);
      },
    });

    const bundle = createFakeScreenSlots({
      connections: [homeConn, remoteConn],
      home: homeConn,
      preferred: "home",
      layout: "wide",
    });

    act(() => {
      handle = mountCompanionChat(root, bundle.slots, {
        initialTarget: {
          open: true,
          commodoreId: COMMODORE_B,
          connectionId: "remote-lab",
        },
        initialLocale: "en",
        connectionMetaById: {
          home: { kind: "home", label: "macOS local" },
          "remote-lab": { kind: "remote", label: "Sub Remote Console Lab" },
        },
        onClose: () => undefined,
        onOpenAttentionQueue,
      });
    });
    await flushUi(120);

    // Switch back to Home after Remote was visited once (cached readCommodore/readBoard snapshots remain on remote-lab).
    act(() => {
      handle?.setTarget({
        open: true,
        commodoreId: COMMODORE_A,
        connectionId: "home",
        openMode: "approvals",
      });
    });
    await flushUi(120);

    // D2: Inactive Remote server receives live SSE commodore ask + objective proposal events while Home is active.
    remoteHasAsk = true;
    remoteHasProposal = true;
    act(() => {
      remoteConn.emitEvent(
        "/api/v1/objectives/events",
        "commodore",
        JSON.stringify({
          op: "state",
          commodoreId: COMMODORE_B,
          view: makeCommodoreView(COMMODORE_B, "Beta Remote", THEATER_B, [remoteAsk]),
        }),
      );
      remoteConn.emitEvent(
        "/api/v1/objectives/events",
        "objectives:objective",
        JSON.stringify({ objective: remoteProposalObj }),
      );
    });
    await flushUi(80);

    // Header queue counter reflects Home approval + Remote live ask + Remote live objective proposal (3 pending).
    expect(remoteConn.openStreams.has("/api/v1/objectives/events")).toBe(true);
    const queueBtn = root.querySelector<HTMLButtonElement>('[data-companion-queue-toggle="true"]');
    expect(queueBtn?.getAttribute("data-queue-count")).toBe("3");

    // D2: Switcher search filters by server label and displays ask + objective badges + full server tooltip.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await flushUi(30);
    const searchInput = root.querySelector<HTMLInputElement>('[data-companion-switcher-search="true"]');
    expect(searchInput).not.toBeNull();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(searchInput, "Sub Remote");
      searchInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushUi(30);
    const filteredItems = root.querySelectorAll('[data-companion-switcher-item]');
    expect(filteredItems).toHaveLength(1);
    expect(filteredItems[0]?.getAttribute("data-companion-switcher-item")).toBe(COMMODORE_B);
    expect(filteredItems[0]?.querySelector('[data-badge-kind="ask"]')?.textContent).toBe("? 1");
    expect(filteredItems[0]?.querySelector('[data-badge-kind="objective"]')?.textContent).toBe("! 1");
    expect(filteredItems[0]?.querySelector('[data-companion-server-badge="switcher"]')?.getAttribute("title")).toBe("Sub Remote Console Lab");
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await flushUi(20);

    // Resolving the remote objective elsewhere via background SSE removes it even with cached readBoard present.
    remoteHasProposal = false;
    act(() => {
      remoteConn.emitEvent(
        "/api/v1/objectives/events",
        "objectives:objective",
        JSON.stringify({ objective: { ...remoteProposalObj, criteriaProposals: [], done: { at: Date.now() } } }),
      );
    });
    await flushUi(60);
    expect(queueBtn?.getAttribute("data-queue-count")).toBe("2");

    // D1: openMode === "objectives" immediately opens objective drawer.
    act(() => {
      handle?.setTarget({
        open: true,
        commodoreId: COMMODORE_A,
        connectionId: "home",
        openMode: "objectives",
      });
    });
    await flushUi(40);
    expect(root.querySelector('[data-companion-objective-drawer="true"]')).not.toBeNull();

    // F1: Alt+Shift+A opens Attention Queue and calls onOpenAttentionQueue.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "A", code: "KeyA", altKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    });
    await flushUi(40);
    expect(onOpenAttentionQueue).toHaveBeenCalledTimes(1);
    const queueRoot = root.querySelector('[data-companion-attention-queue="true"]');
    expect(queueRoot?.getAttribute("data-pending-count")).toBe("2");
    expect(root.querySelector('[data-companion-queue-current]')?.getAttribute("data-queue-kind")).toBe("approval");

    // Approve first item -> auto-advances to Remote multi-question ask item!
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-queue-approve="true"]')?.click();
    });
    await flushUi(80);
    expect(answeredApprovals).toEqual([{ id: "appr-home-1", decision: "approve" }]);
    expect(root.querySelector('[data-companion-queue-current]')?.getAttribute("data-queue-kind")).toBe("ask");
    expect(root.textContent).toContain("Ship remote build?");
    expect(root.textContent).toContain("Release note?");

    // Answering only Q1 must keep submit disabled until Q2's free-text input is answered.
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-queue-option="ship"]')?.click();
    });
    await flushUi(20);
    const submitBtn = root.querySelector<HTMLButtonElement>('[data-companion-queue-ask-submit="true"]');
    expect(submitBtn?.disabled).toBe(true);

    const q2Input = root.querySelector<HTMLInputElement>('[data-companion-queue-ask-question="q-rem-note"]');
    expect(q2Input).not.toBeNull();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(q2Input, "Ready for canary");
      q2Input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushUi(20);
    expect(submitBtn?.disabled).toBe(false);

    act(() => {
      submitBtn?.click();
    });
    await flushUi(80);
    expect(answeredRemoteAsks).toHaveLength(1);
    expect(answeredRemoteAsks[0]).toMatchObject({
      commodoreId: COMMODORE_B,
      askId: "ask-remote-live",
      answers: [
        { questionId: "q-rem", selectedOptionIds: ["ship"], text: "" },
        { questionId: "q-rem-note", selectedOptionIds: [], text: "Ready for canary" },
      ],
    });
    // D2: Resolving the final pending item automatically closes the unified attention queue.
    expect(root.querySelector('[data-companion-attention-queue="true"]')).toBeNull();
  });

  it("supports Phase 4 D1/D3 active objective controls (mission records, steer, stop, consult reply), quick new goal, and error retry / turn stop", async () => {
    const steerCalls: Array<Record<string, unknown>> = [];
    const stopObjCalls: Array<Record<string, unknown>> = [];
    const consultMsgCalls: Array<Record<string, unknown>> = [];
    const createdRecords: Array<Record<string, unknown>> = [];
    const retryCalls: Array<Record<string, unknown>> = [];
    const stopCommodoreCalls: Array<Record<string, unknown>> = [];

    const activeObj: Objective = {
      commodoreId: COMMODORE_A,
      id: "obj-active-1",
      theaterId: THEATER_A,
      title: "Phase 4 Active Goal",
      createdAt: 1_700_000_000_000,
      commander: { sessionName: "cmd-1", started: true },
      note: "",
      attachments: [],
      results: [],
      planning: false,
      criteriaOpen: false,
      stoppedAt: null,
      dueDate: null,
      today: false,
      addedBy: null,
      requestSource: null,
      done: null,
      awaitingHandoff: false,
      awaitingReview: false,
      handoff: null,
      extensions: [],
      extensionActive: false,
      criteria: [{ id: "c1", text: "Ship clean build", by: "human" }],
      criteriaProposals: [],
      members: [{ id: "m1", role: "Builder", by: "commander", launch: null, sessionName: "s1", switchesLive: false, next: null }],
      missions: [
        {
          id: "mis-1",
          title: "Compile core",
          text: "Compile core and check output",
          done: true,
          prerequisites: [],
          why: {},
          member: "m1",
          objectiveId: null,
          sessionName: null,
          records: [{ id: "rec-1", at: 1_700_000_005_000, kind: "done", lines: ["Built cleanly in 2.4s"] }],
          seen: 1,
        },
      ],
      followups: [],
      followupBatches: [],
      followupHistory: null,
      origin: null,
      consultations: [
        {
          id: "cons-1",
          question: "Should we keep backward compatibility?",
          at: 1_700_000_006_000,
          by: "commander",
        },
      ],
      decisions: [],
      personHolds: [],
      commenced: true,
      removed: null,
      merged: [],
    };

    let currentPhase: "error" | "turn" = "error";
    const makeCurrentView = (): CommodoreStateView => ({
      ...makeCommodoreView(COMMODORE_A, "Alpha Commodore", THEATER_A),
      run: {
        phase: currentPhase,
        ...(currentPhase === "error" ? { reason: "rate_limited" } : {}),
        totals: { session: 1, costUsd: 0, actions: 0 },
      },
    });

    const conn = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "Local Console",
      status: "open",
      access: "full",
      onRequest: async (path, init) => {
        const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({
            commodores: [
              {
                commodoreId: COMMODORE_A,
                label: "Alpha",
                alias: "Alpha Commodore",
                theaters: [{ theaterId: THEATER_A, label: "Alpha Theater", status: "available" }],
              },
            ],
          });
        }
        if (path === "/api/v1/commodore/state") return jsonResponse(makeCurrentView());
        if (path === "/api/v1/commodore/transcript") return jsonResponse({ entries: [], hasMore: false, clearedThrough: 0 });
        if (path === "/api/v1/commodore/cli-status") return jsonResponse({ status: "ready" });
        if (path === "/api/v1/commodore/retry") {
          retryCalls.push(body);
          currentPhase = "turn";
          return jsonResponse(makeCurrentView());
        }
        if (path === "/api/v1/commodore/stop") {
          stopCommodoreCalls.push(body);
          return jsonResponse(makeCurrentView());
        }
        if (path === "/api/v1/approvals/list") return jsonResponse({ requests: [] });
        if (path === "/api/v1/objectives/state") return jsonResponse({ objectives: [activeObj], launch: { available: true } });
        if (path === "/api/v1/objectives/finished") return jsonResponse({ objectives: [] });
        if (path === "/api/v1/objectives/objective/get") {
          if (body.objectiveId === "obj-created-9") {
            return jsonResponse({
              objective: { ...activeObj, id: "obj-created-9", title: "Quick New Goal", commenced: false, commander: { sessionName: null, started: false } },
            });
          }
          return jsonResponse({ objective: activeObj });
        }
        if (path === "/api/v1/objectives/commander/steer") {
          steerCalls.push(body);
          return jsonResponse({ objective: activeObj });
        }
        if (path === "/api/v1/objectives/commander/stop") {
          stopObjCalls.push(body);
          return jsonResponse({ objective: { ...activeObj, stoppedAt: Date.now() } });
        }
        if (path === "/api/v1/objectives/consult/answer") {
          consultMsgCalls.push(body);
          const answeredObj = {
            ...activeObj,
            consultations: activeObj.consultations.map((c) =>
              c.id === body.consultId
                ? { ...c, reply: { kind: "advice" as const, text: String(body.answer ?? ""), at: Date.now(), by: "human" as const } }
                : c,
            ),
          };
          return jsonResponse({ objective: answeredObj, consultId: String(body.consultId ?? "") });
        }
        if (path === "/api/v1/objectives/records") {
          if ((init?.method ?? "GET").toUpperCase() === "GET") {
            return jsonResponse({ objectiveRecords: [] });
          }
          createdRecords.push(body);
          return jsonResponse({
            objectiveRecord: {
              id: "obj-created-9",
              commodoreId: COMMODORE_A,
              theaterId: THEATER_A,
              title: String(body.title ?? ""),
              ts: { createdAt: Date.now(), updatedAt: Date.now() },
            },
          }, 201);
        }
        if (path === "/api/v1/objectives/objective/patch") {
          return jsonResponse({ objective: activeObj });
        }
        return jsonResponse({ error: "not_found" }, 404);
      },
    });

    const bundle = createFakeScreenSlots({
      connections: [conn],
      home: conn,
      preferred: "home",
      layout: "wide",
    });

    act(() => {
      handle = mountCompanionChat(root, bundle.slots, {
        initialTarget: {
          open: true,
          commodoreId: COMMODORE_A,
          connectionId: "home",
        },
        initialLocale: "en",
        onClose: () => undefined,
      });
    });
    await flushUi(120);

    // D1/D3: Single unified error banner (no duplicate .companion-error-banner); Retry switches to turn phase where Stop appears.
    expect(root.querySelector('[data-companion-error-banner="true"]')).toBeNull();
    const retryBanner = root.querySelector(".objectives-commodore-retry");
    expect(retryBanner).not.toBeNull();
    act(() => {
      retryBanner?.querySelector<HTMLButtonElement>("button")?.click();
    });
    await flushUi(80);
    expect(retryCalls).toHaveLength(1);
    const stopTurnBtn = root.querySelector<HTMLButtonElement>('[data-companion-commodore-stop="true"]');
    expect(stopTurnBtn).not.toBeNull();
    act(() => {
      stopTurnBtn?.click();
    });
    await flushUi(60);
    expect(stopCommodoreCalls).toHaveLength(1);

    // Open Goals via shared CommodoreContextRail chip -> inspect active objective -> expand mission records, steer, consult reply, stop.
    act(() => {
      const goalsChip = Array.from(root.querySelectorAll<HTMLButtonElement>(".context-rail-chip.is-extra")).find(
        (btn) => btn.textContent?.includes("Goals") || btn.textContent?.includes("목표"),
      );
      goalsChip?.click();
    });
    await flushUi(60);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-item="obj-active-1"]')?.click();
    });
    await flushUi(60);

    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-mission-toggle="mis-1"]')?.click();
    });
    await flushUi(20);
    expect(root.querySelector('[data-companion-mission-records="mis-1"]')?.textContent).toContain("Built cleanly in 2.4s");

    const steerInput = root.querySelector<HTMLInputElement>('[data-companion-objective-steer-input="true"]');
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(steerInput, "Focus on typecheck first");
      steerInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushUi(20);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-steer-submit="true"]')?.click();
    });
    await flushUi(60);
    expect(steerCalls[0]).toMatchObject({ objectiveId: "obj-active-1", context: "Focus on typecheck first" });

    const consultInput = root.querySelector<HTMLInputElement>('[data-companion-consult-input="cons-1"]');
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(consultInput, "Yes, preserve existing keys");
      consultInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushUi(20);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-consult-submit="cons-1"]')?.click();
    });
    await flushUi(60);
    expect(consultMsgCalls[0]).toMatchObject({
      objectiveId: "obj-active-1",
      consultId: "cons-1",
      answer: "Yes, preserve existing keys",
    });

    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-stop="true"]')?.click();
    });
    await flushUi(60);
    expect(stopObjCalls[0]).toMatchObject({ objectiveId: "obj-active-1" });

    // D3: Back to list -> "+ New goal" quick create posts to /api/v1/objectives/records and opens created goal.
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-back="true"]')?.click();
    });
    await flushUi(30);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-new-toggle="true"]')?.click();
    });
    await flushUi(20);
    const titleInput = root.querySelector<HTMLInputElement>('[data-companion-objective-new-title="true"]');
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(titleInput, "Quick New Goal");
      titleInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushUi(20);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-new-submit="true"]')?.click();
    });
    await flushUi(80);
    expect(createdRecords[0]).toMatchObject({
      commodoreId: COMMODORE_A,
      theaterId: THEATER_A,
      title: "Quick New Goal",
    });
    expect(root.querySelector('[data-companion-objective-detail="obj-created-9"]')).not.toBeNull();
  });

  it("supports Phase 5 D1 cold queue entry, error/personHold/multi-attention queue items, source labels, keyboard batching, and persistent consult/answer", async () => {
    const retryCalls: Array<Record<string, unknown>> = [];
    const consultAnswerCalls: Array<Record<string, unknown>> = [];
    const holdReturnCalls: Array<Record<string, unknown>> = [];
    const approveProposalsCalls: Array<Record<string, unknown>> = [];
    const askAnswerCalls: Array<Record<string, unknown>> = [];

    const multiObj: Objective = {
      commodoreId: COMMODORE_A,
      id: "obj-multi-1",
      theaterId: THEATER_A,
      title: "Multi-Attention Goal",
      createdAt: 1_700_000_000_000,
      commander: { sessionName: "cmd-1", started: true },
      note: "",
      attachments: [],
      results: [],
      planning: false,
      criteriaOpen: false,
      stoppedAt: null,
      dueDate: null,
      today: false,
      addedBy: null,
      requestSource: null,
      done: null,
      awaitingHandoff: false,
      awaitingReview: true,
      handoff: null,
      extensions: [],
      extensionActive: false,
      criteria: [{ id: "crit-1", text: "Ship clean", by: "human" }],
      criteriaProposals: [{ id: "prop-1", kind: "add", text: "Verify queue" }],
      members: [],
      missions: [],
      followups: [],
      followupBatches: [],
      followupHistory: null,
      origin: null,
      consultations: [{ id: "cons-q1", question: "Approve migration?", at: 1_700_000_000_200, by: "commander" }],
      decisions: [],
      personHolds: [
        {
          target: "review",
          requestId: null,
          reason: "Please verify final review",
          at: 1_700_000_000_300,
          by: { kind: "commodore", commodoreId: COMMODORE_A },
          settled: null,
        },
      ],
      commenced: true,
      removed: null,
      merged: [],
    };

    const askItem = {
      id: "ask-q1",
      questions: [
        {
          id: "q-choice",
          text: "Pick deployment target?",
          options: [
            { id: "opt-canary", label: "Canary" },
            { id: "opt-stable", label: "Stable" },
          ],
          multiSelect: false,
        },
      ],
      at: 1_700_000_000_400,
      settled: false,
    };

    let currentRun: {
      phase: "error" | "turn";
      reason?: string;
      failedMessage?: { seq: number; code: string };
      totals: { session: number; costUsd: number; actions: number };
    } = {
      phase: "error",
      reason: "turn_failed",
      failedMessage: { seq: 1, code: "stuck" },
      totals: { session: 1, costUsd: 0, actions: 0 },
    };

    const conn = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "macOS local",
      status: "open",
      access: "full",
      onRequest: async (path, init) => {
        const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        if (path === "/api/v1/approvals") return jsonResponse({ items: [] });
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({
            commodores: [
              {
                commodoreId: COMMODORE_A,
                alias: "Bori",
                label: "Bori",
                theaters: [{ theaterId: THEATER_A, label: "Fleet", status: "available" }],
                run: currentRun,
              },
            ],
          });
        }
        if (path === "/api/v1/commodore/state") {
          return jsonResponse({
            ...makeCommodoreView(COMMODORE_A, "Bori", THEATER_A),
            state: {
              ...makeCommodoreView(COMMODORE_A, "Bori", THEATER_A).state,
              asks: [askItem],
              routines: [],
            },
            run: currentRun,
          });
        }
        if (path === "/api/v1/commodore/transcript") return jsonResponse({ entries: [], hasMore: false, clearedThrough: 0 });
        if (path === "/api/v1/commodore/cli-status") return jsonResponse({ status: "ready" });
        if (path === "/api/v1/commodore/retry") {
          retryCalls.push(body);
          return jsonResponse({ ok: true });
        }
        if (path === "/api/v1/commodore/ask/answer") {
          askAnswerCalls.push(body);
          return jsonResponse({ ok: true });
        }
        if (path.startsWith("/api/v1/objectives/state")) {
          return jsonResponse({ objectives: [multiObj], launch: { available: true } });
        }
        if (path === "/api/v1/objectives/criterion/approve-all") {
          approveProposalsCalls.push(body);
          return jsonResponse({ objective: { ...multiObj, criteriaProposals: [] } });
        }
        if (path === "/api/v1/objectives/consult/answer") {
          consultAnswerCalls.push(body);
          return jsonResponse({
            objective: {
              ...multiObj,
              consultations: multiObj.consultations.map((c) =>
                c.id === body.consultId
                  ? { ...c, reply: { kind: "advice" as const, text: String(body.answer ?? ""), at: Date.now(), by: "human" as const } }
                  : c,
              ),
            },
            consultId: String(body.consultId ?? ""),
          });
        }
        if (path === "/api/v1/objectives/objective/person-hold/return") {
          holdReturnCalls.push(body);
          return jsonResponse({ objective: { ...multiObj, personHolds: [] } });
        }
        return jsonResponse({ ok: true });
      },
    });

    const bundle = createFakeScreenSlots({
      connections: [conn],
      home: conn,
      preferred: "home",
      layout: "wide",
    });

    // Cold entry: commodoreId === null && openMode === "queue" opens the Attention Queue immediately.
    act(() => {
      handle = mountCompanionChat(root, bundle.slots, {
        initialTarget: {
          open: true,
          commodoreId: null,
          connectionId: "home",
          openMode: "queue",
        },
        initialLocale: "en",
        connectionMetaById: { home: { kind: "home", label: "macOS local" } },
        onClose: () => undefined,
      });
    });
    await flushUi(140);

    const queueRoot = root.querySelector('[data-companion-attention-queue="true"]');
    expect(queueRoot).not.toBeNull();
    // 6 independent items: error + ask + proposals + review + consult + personHold (none dropped by if/else if).
    expect(queueRoot?.getAttribute("data-pending-count")).toBe("6");

    // Bottom mini-list rows display "Commodore · Server label".
    const sources = [...root.querySelectorAll('[data-companion-queue-source="true"]')].map((el) => el.textContent);
    expect(sources.length).toBe(6);
    expect(sources[0]).toBe("Bori · macOS local");

    // First item is error -> J navigates to ask, K navigates back to error.
    expect(root.querySelector('[data-companion-queue-current]')?.getAttribute("data-queue-kind")).toBe("error");
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }));
    });
    await flushUi(30);
    expect(root.querySelector('[data-companion-queue-current]')?.getAttribute("data-queue-kind")).toBe("ask");

    // Pressing "2" selects option 2 ("opt-stable") and Ctrl+Enter submits the ask answer.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true }));
    });
    await flushUi(20);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    });
    await flushUi(80);
    expect(askAnswerCalls).toHaveLength(1);
    expect(askAnswerCalls[0]?.answers).toMatchObject([{ questionId: "q-choice", selectedOptionIds: ["opt-stable"] }]);

    // Navigate to error item with K and trigger one-click retry via Cmd+Enter.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", bubbles: true }));
    });
    await flushUi(20);
    expect(root.querySelector('[data-companion-queue-current]')?.getAttribute("data-queue-kind")).toBe("error");
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
    });
    await flushUi(80);
    expect(retryCalls).toHaveLength(1);

    // Select the consult item and verify J/K does not steal keystrokes while typing in the consult input.
    const consultMiniBtn = root.querySelector<HTMLButtonElement>('[data-companion-queue-item*="::consult::cons-q1"]');
    expect(consultMiniBtn).not.toBeNull();
    act(() => {
      consultMiniBtn?.click();
    });
    await flushUi(30);
    const qConsultInput = root.querySelector<HTMLInputElement>('[data-companion-queue-consult-input="true"]');
    expect(qConsultInput).not.toBeNull();
    act(() => {
      qConsultInput?.focus();
      qConsultInput?.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }));
    });
    await flushUi(20);
    // Still on consult item (J was ignored while focused in input).
    expect(root.querySelector('[data-companion-queue-consult-input="true"]')).not.toBeNull();

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(qConsultInput, "Approved via queue");
      qConsultInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushUi(20);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-queue-consult-submit="true"]')?.click();
    });
    await flushUi(80);
    expect(consultAnswerCalls[0]).toMatchObject({
      objectiveId: "obj-multi-1",
      consultId: "cons-q1",
      answer: "Approved via queue",
    });

    // Person hold item is independently actionable.
    const holdMiniBtn = root.querySelector<HTMLButtonElement>('[data-companion-queue-item*="::hold::review"]');
    expect(holdMiniBtn).not.toBeNull();
    act(() => {
      holdMiniBtn?.click();
    });
    await flushUi(30);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-queue-hold-return="review"]')?.click();
    });
    await flushUi(80);
    expect(holdReturnCalls[0]).toMatchObject({ objectiveId: "obj-multi-1", target: "review" });
    expect(approveProposalsCalls).toHaveLength(0);

    // Subsequent failure after retry must re-enter the still-open Attention Queue.
    expect(root.querySelector('[data-companion-queue-item^="error::"]')).toBeNull();
    currentRun = { phase: "turn", totals: { session: 1, costUsd: 0, actions: 1 } };
    act(() => {
      conn.emitEvent(
        "/api/v1/objectives/events",
        "commodore",
        JSON.stringify({
          op: "run",
          commodoreId: COMMODORE_A,
          theaterIds: [THEATER_A],
          run: currentRun,
        }),
      );
    });
    await flushUi(80);
    currentRun = {
      phase: "error",
      reason: "turn_failed",
      failedMessage: { seq: 1, code: "stuck" },
      totals: { session: 1, costUsd: 0, actions: 1 },
    };
    act(() => {
      conn.emitEvent(
        "/api/v1/objectives/events",
        "commodore",
        JSON.stringify({
          op: "run",
          commodoreId: COMMODORE_A,
          theaterIds: [THEATER_A],
          run: currentRun,
        }),
      );
    });
    await flushUi(80);
    expect(root.querySelector('[data-companion-queue-item^="error::"]')).not.toBeNull();
  });

  it("supports Phase 5 D2 (plan/request, brief/criteria edit, shared files), D3 (model/effort + routines), and F1 (taskforce bridge)", async () => {
    const planRequestCalls: Array<Record<string, unknown>> = [];
    const patchCalls: Array<Record<string, unknown>> = [];
    const criterionAddCalls: Array<Record<string, unknown>> = [];
    const coordinatesCalls: Array<Record<string, unknown>> = [];
    const routineToggleCalls: Array<Record<string, unknown>> = [];
    const commodoreMsgCalls: Array<Record<string, unknown>> = [];
    const taskforcePostCalls: Array<Record<string, unknown>> = [];

    let draftObj: Objective = {
      commodoreId: COMMODORE_A,
      id: "obj-d2-1",
      theaterId: THEATER_A,
      title: "Phase 5 Goal",
      createdAt: 1_700_000_000_000,
      commander: { sessionName: null, started: false },
      note: "Initial brief",
      attachments: [],
      results: [],
      planning: false,
      criteriaOpen: false,
      stoppedAt: null,
      dueDate: null,
      today: false,
      addedBy: null,
      requestSource: null,
      done: null,
      awaitingHandoff: false,
      awaitingReview: false,
      handoff: null,
      extensions: [],
      extensionActive: false,
      criteria: [{ id: "crit-d2-1", text: "Original criterion", by: "human" }],
      criteriaProposals: [],
      members: [],
      missions: [],
      followups: [],
      followupBatches: [],
      followupHistory: null,
      origin: null,
      consultations: [],
      decisions: [],
      personHolds: [],
      commenced: false,
      removed: null,
      merged: [],
    };

    const tfId = "33333333-3333-4333-8333-333333333333";
    const tfState = {
      id: tfId,
      name: "Release War Room",
      topic: "Coordinate v5 release",
      members: [COMMODORE_A],
      createdAt: 1_700_000_000_000,
      readSeq: {},
      chain: { count: 0, limit: 15, paused: false },
      lastSeq: 1,
      counts: { person: 0, commodore: 1 },
    };
    const tfEntry1 = {
      seq: 1,
      at: 1_700_000_001_000,
      speaker: { kind: "commodore" as const, commodoreId: COMMODORE_A },
      text: "Ready for release check.",
      mentions: [],
    };

    const conn = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "macOS local",
      status: "open",
      access: "full",
      onRequest: async (path, init) => {
        const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        if (path === "/api/v1/approvals") return jsonResponse({ items: [] });
        if (path.startsWith("/api/v1/models/roster")) {
          return jsonResponse({
            roster: [
              {
                id: "anthropic",
                label: "Anthropic",
                rows: [
                  {
                    id: "claude-sonnet-4-5",
                    label: "Claude Sonnet 4.5",
                    launch: { model: "claude-sonnet-4-5" },
                    chips: [
                      { id: "low", label: "Low", launch: { model: "claude-sonnet-4-5", effort: "low" } },
                      { id: "high", label: "High", launch: { model: "claude-sonnet-4-5", effort: "high" } },
                    ],
                  },
                ],
              },
            ],
          });
        }
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({
            commodores: [
              {
                commodoreId: COMMODORE_A,
                alias: "Gamja",
                label: "Gamja",
                theaters: [{ theaterId: THEATER_A, label: "Fleet", status: "available" }],
                run: { phase: "idle" },
              },
            ],
          });
        }
        if (path === "/api/v1/commodore/state") {
          const baseView = makeCommodoreView(COMMODORE_A, "Gamja", THEATER_A);
          return jsonResponse({
            ...baseView,
            defaults: { model: "claude-sonnet-4-5", effort: "low" },
            state: {
              ...baseView.state,
              model: "claude-sonnet-4-5",
              effort: "low",
              asks: [],
              routines: [
                {
                  id: "rtn-1",
                  name: "Daily Digest",
                  task: "Summarize open PRs",
                  enabled: true,
                  schedule: { kind: "every", minutes: 60 },
                  createdAt: 1_700_000_000_000,
                },
              ],
            },
            run: {
              phase: "idle",
              totals: { session: 1, costUsd: 0, actions: 0 },
              routineNextRuns: { "rtn-1": 1_700_003_600_000 },
              routineTimeZone: "UTC",
            },
          });
        }
        if (path === "/api/v1/commodore/transcript") {
          return jsonResponse({ entries: [], hasMore: false, clearedThrough: 0 });
        }
        if (path === "/api/v1/commodore/cli-status") {
          return jsonResponse({ status: "ready" });
        }
        if (path === "/api/v1/commodore/coordinates") {
          coordinatesCalls.push(body);
          return jsonResponse({ ok: true });
        }
        if (path === "/api/v1/commodore/routine-toggle") {
          routineToggleCalls.push(body);
          return jsonResponse({ ok: true });
        }
        if (path === "/api/v1/commodore/message") {
          commodoreMsgCalls.push(body);
          return jsonResponse({ ok: true });
        }
        if (path.startsWith("/api/v1/objectives/state")) {
          return jsonResponse({ objectives: [draftObj], launch: { available: true } });
        }
        if (path === "/api/v1/objectives/plan/request") {
          planRequestCalls.push(body);
          draftObj = { ...draftObj, planning: true };
          return jsonResponse({ objective: draftObj });
        }
        if (path === "/api/v1/objectives/objective/patch") {
          patchCalls.push(body);
          const patch = (body.patch ?? {}) as { note?: string };
          draftObj = { ...draftObj, ...(patch.note !== undefined ? { note: patch.note } : {}) };
          return jsonResponse({ objective: draftObj });
        }
        if (path === "/api/v1/objectives/criterion/add") {
          criterionAddCalls.push(body);
          const crit = (body.criterion ?? {}) as { text?: string };
          draftObj = {
            ...draftObj,
            criteria: [
              ...draftObj.criteria,
              { id: "crit-d2-2", text: String(crit.text ?? ""), by: "human" },
            ],
          };
          return jsonResponse({ objective: draftObj });
        }
        if (path.startsWith("/api/v1/objectives/shared/list")) {
          return jsonResponse({
            entries: [
              { path: "proposal.md", bytes: 42, modifiedAt: 1_700_000_000_000, kind: "text" },
              { path: "big-korean.md", bytes: 786_440, modifiedAt: 1_700_000_000_000, kind: "text" },
            ],
            truncated: false,
          });
        }
        if (path.startsWith("/api/v1/objectives/shared/chunk")) {
          const url = new URL(path, "http://127.0.0.1");
          const offset = Number(url.searchParams.get("offset") ?? "0");
          const full = new TextEncoder().encode("prefix-한글 경계 안전");
          const splitAt = 8; // splits the 3-byte UTF-8 sequence for '한' after its first byte
          const slice = offset === 0 ? full.slice(0, splitAt) : full.slice(splitAt);
          return jsonResponse({
            offset,
            next: offset === 0 ? splitAt : null,
            size: full.length,
            version: "v-utf8-1",
            type: "text/plain",
            data: Buffer.from(slice).toString("base64"),
          });
        }
        if (path.startsWith("/api/v1/objectives/shared/file")) {
          return new Response("# Phase 5 Proposal\nAll tracks ready.", {
            status: 200,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }
        if (path === "/api/v1/taskforce/list") {
          return jsonResponse({
            taskforces: [{ ...tfState, judging: [], preview: { seq: 1, at: tfEntry1.at, text: tfEntry1.text, speaker: tfEntry1.speaker } }],
          });
        }
        if (path === "/api/v1/taskforce/read") {
          return jsonResponse({
            taskforce: tfState,
            entries: [tfEntry1],
            hasMore: false,
            judging: { taskforceId: tfId, judging: [], at: 1 },
          });
        }
        if (path === "/api/v1/taskforce/post") {
          taskforcePostCalls.push(body);
          const posted = {
            seq: 2,
            at: 1_700_000_002_000,
            speaker: { kind: "person" as const },
            text: String(body.text ?? ""),
            mentions: [],
          };
          return jsonResponse({
            taskforce: { ...tfState, lastSeq: 2 },
            entry: posted,
          });
        }
        return jsonResponse({ ok: true });
      },
    });

    const remoteTfId = "tf-remote-1";
    const remoteConn = createFakeServerConnection({
      id: "remote-1",
      kind: "remote",
      label: "Lab Box",
      status: "open",
      access: "full",
      onRequest: async (path) => {
        if (path === "/api/v1/approvals") return jsonResponse({ items: [] });
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({
            commodores: [{ commodoreId: COMMODORE_B, alias: "Cloud", label: "Cloud", theaters: [] }],
          });
        }
        if (path === "/api/v1/commodore/state") {
          return jsonResponse(makeCommodoreView(COMMODORE_B, "Cloud", THEATER_A));
        }
        if (path === "/api/v1/commodore/transcript") return jsonResponse({ entries: [], hasMore: false, clearedThrough: 0 });
        if (path === "/api/v1/commodore/cli-status") return jsonResponse({ status: "ready" });
        if (path.startsWith("/api/v1/objectives/state")) return jsonResponse({ objectives: [], launch: { available: true } });
        if (path === "/api/v1/taskforce/list") {
          return jsonResponse({
            taskforces: [
              {
                id: remoteTfId,
                name: "Remote Ops Room",
                topic: "Remote coordination",
                members: [COMMODORE_B],
                createdAt: 1_700_000_010_000,
                lastSeq: 1,
                judging: [],
              },
            ],
          });
        }
        return jsonResponse({ ok: true });
      },
    });

    const bundle = createFakeScreenSlots({
      connections: [conn, remoteConn],
      home: conn,
      preferred: "home",
      layout: "wide",
    });

    const seenTaskforceCalls: Array<{ readonly connectionId?: string | null; readonly taskforceId: string; readonly seenSeq?: number }> = [];
    const onOpenMainWindow = vi.fn();
    act(() => {
      handle = mountCompanionChat(root, bundle.slots, {
        initialTarget: {
          open: true,
          commodoreId: COMMODORE_A,
          connectionId: "home",
        },
        initialLocale: "en",
        platform: "win32",
        onClose: () => undefined,
        onOpenMainWindow,
        onMarkTaskforceSeen: (input) => { seenTaskforceCalls.push(input); },
      });
    });
    await flushUi(140);

    // D1: Commodore settings live in the shared right card stack, not in the composer — no chips or quota row there.
    expect(root.querySelector('[data-companion-model-trigger="true"]')).toBeNull();
    expect(root.querySelector(".commodore-composer-chips-switch")).toBeNull();
    expect(root.querySelector(".conversation-composer-trailing")).toBeNull();
    expect(root.querySelector(".conversation-composer-top-content")).toBeNull();
    // The Settings card sits right under the context card and above the network toggle and goals.
    const railStack = Array.from(root.querySelectorAll<HTMLElement>(".context-rail-stack > .context-rail-chip-slot"));
    const slotIndex = (match: (slot: HTMLElement) => boolean) => railStack.findIndex(match);
    const settingsAt = slotIndex((slot) => slot.querySelector('[data-edge-chip="commodore-settings"]') !== null);
    const networkAt = slotIndex((slot) => slot.textContent?.includes("Network") === true);
    const goalsAt = slotIndex((slot) => slot.querySelector('[data-edge-chip="goals"]') !== null);
    expect(settingsAt).toBe(1);
    expect(networkAt).toBe(settingsAt + 1);
    expect(goalsAt).toBeGreaterThan(networkAt);
    const settingsChip = root.querySelector<HTMLButtonElement>('[data-edge-chip="commodore-settings"]');
    act(() => { settingsChip?.click(); });
    await flushUi(60);
    const settingsCard = root.querySelector<HTMLElement>(".commodore-settings-card");
    expect(settingsCard).not.toBeNull();
    expect(Array.from(settingsCard!.querySelectorAll(".commodore-settings-card-label")).map((label) => label.textContent))
      .toEqual(["Commodore model", "Commander model", "Theaters", "Advanced"]);
    // Sections start folded to their current values; opening the model section and picking another effort saves the Commodore coordinates.
    expect(settingsCard!.querySelectorAll(".commodore-settings-card-body")).toHaveLength(0);
    act(() => { settingsCard!.querySelector<HTMLButtonElement>('[data-section="model"] .commodore-settings-card-head')!.click(); });
    await flushUi(30);
    const highEffort = settingsCard!.querySelector<HTMLButtonElement>('[data-section="model"] .commodore-composer-effort [data-effort="high"]');
    expect(highEffort).not.toBeNull();
    act(() => { highEffort!.click(); });
    await flushUi(60);
    expect(coordinatesCalls).toHaveLength(1);
    expect(coordinatesCalls[0]).toMatchObject({ commodoreId: COMMODORE_A, effort: "high" });
    // The companion has no Models page: 「Add in Models」 asks the main window to open it (pool tab) on this connection.
    act(() => { settingsCard!.querySelector<HTMLButtonElement>('[data-section="commander"] .commodore-settings-card-head')!.click(); });
    await flushUi(30);
    const poolLink = settingsCard!.querySelector<HTMLButtonElement>(".commodore-settings-card-pool-link");
    expect(poolLink?.textContent).toBe("Add in Models");
    act(() => { poolLink!.click(); });
    expect(onOpenMainWindow).toHaveBeenCalledTimes(1);
    expect(onOpenMainWindow).toHaveBeenCalledWith(null, null, "home", { surface: "models", section: "pool" });
    act(() => { settingsChip?.click(); });
    await flushUi(30);
    expect(root.querySelector(".commodore-settings-card")).toBeNull();

    // D1: Shared ContextRailHost + CommodoreContextRail renders BOTH Goals & Routines chips (no duplicate header Goals button).
    expect(root.querySelector('[data-companion-routines-toggle="true"]')).toBeNull();
    expect(root.querySelector('[data-companion-objectives-toggle="true"]')).toBeNull();
    const queueBtn = root.querySelector<HTMLButtonElement>('[data-companion-queue-toggle="true"]');
    expect(queueBtn?.classList.contains("is-icon")).toBe(true);
    expect(queueBtn?.getAttribute("aria-label")).toContain("Alt+Shift+A");
    const railGoalsChip = Array.from(root.querySelectorAll<HTMLButtonElement>(".context-rail-chip.is-extra")).find(
      (btn) => btn.textContent?.includes("Goals") || btn.textContent?.includes("목표"),
    );
    expect(railGoalsChip).toBeDefined();
    const railRoutinesChip = Array.from(root.querySelectorAll<HTMLButtonElement>(".context-rail-chip.is-extra")).find(
      (btn) => btn.textContent?.includes("Routines"),
    );
    expect(railRoutinesChip).toBeDefined();
    act(() => {
      railRoutinesChip?.click();
    });
    await flushUi(60);
    expect(root.querySelector(".commodore-routines")).not.toBeNull();
    expect(root.querySelector(".commodore-routines")?.textContent).toContain("Daily Digest");
    const routineToggleBtn = root.querySelector<HTMLInputElement>('.commodore-routines [data-routine-toggle] input[type="checkbox"]');
    expect(routineToggleBtn).not.toBeNull();
    act(() => {
      routineToggleBtn?.click();
    });
    await flushUi(60);
    expect(routineToggleCalls[0]).toMatchObject({ commodoreId: COMMODORE_A, routineId: "rtn-1", enabled: false });
    expect(commodoreMsgCalls.length).toBe(0);

    // D3: Open Goals via shared CommodoreContextRail chip -> inline drill-down, plan/request, brief/criteria dirty protection, shared markdown.
    act(() => {
      railGoalsChip?.click();
    });
    await flushUi(60);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-item="obj-d2-1"]')?.click();
    });
    await flushUi(80);

    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-plan-btn="true"]')?.click();
    });
    await flushUi(20);
    const planCtxInput = root.querySelector<HTMLInputElement>('[data-companion-objective-plan-context="true"]');
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(planCtxInput, "Prioritize track B");
      planCtxInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushUi(20);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-plan-submit="true"]')?.click();
    });
    await flushUi(60);
    expect(planRequestCalls[0]).toMatchObject({ objectiveId: "obj-d2-1", context: "Prioritize track B" });

    // Brief & criteria editor (no duplicate read-only criteria block).
    expect(root.querySelector('[data-companion-objective-criteria="true"]')).toBeNull();
    const noteInput = root.querySelector<HTMLTextAreaElement>('[data-companion-brief-input="true"]');
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(noteInput, "Updated brief text");
      noteInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushUi(20);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-brief-save="true"]')?.click();
    });
    await flushUi(60);
    expect(patchCalls[0]).toMatchObject({ objectiveId: "obj-d2-1", patch: { note: "Updated brief text" } });

    const critInput = root.querySelector<HTMLInputElement>('[data-companion-criterion-add-input="true"]');
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(critInput, "Zero regressions");
      critInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flushUi(20);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-criterion-add-submit="true"]')?.click();
    });
    await flushUi(60);
    expect(criterionAddCalls[0]).toMatchObject({ objectiveId: "obj-d2-1", criterion: { text: "Zero regressions" } });

    // Shared folder inline preview via shared SharedFileTextContent (markdown + copy + streaming UTF-8 chunk boundary).
    const sharedFileBtn = root.querySelector<HTMLButtonElement>('[data-companion-shared-file="proposal.md"]');
    expect(sharedFileBtn).not.toBeNull();
    act(() => {
      sharedFileBtn?.click();
    });
    await flushUi(80);
    expect(root.querySelector('[data-shared-text-mode="markdown"]')?.textContent).toContain("All tracks ready.");
    expect(root.querySelector('[data-shared-copy-all="true"]')).not.toBeNull();
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-shared-back="true"]')?.click();
    });
    await flushUi(20);

    const bigKoreanBtn = root.querySelector<HTMLButtonElement>('[data-companion-shared-file="big-korean.md"]');
    expect(bigKoreanBtn).not.toBeNull();
    act(() => {
      bigKoreanBtn?.click();
    });
    await flushUi(80);
    const loadMoreBtn = root.querySelector<HTMLButtonElement>('[data-shared-load-more="true"]');
    expect(loadMoreBtn).not.toBeNull();
    act(() => {
      loadMoreBtn?.click();
    });
    await flushUi(80);
    const chunkedText = root.querySelector('[data-shared-text-mode="markdown"]')?.textContent ?? "";
    expect(chunkedText).toContain("prefix-한글 경계 안전");
    expect(chunkedText).not.toContain("\uFFFD");
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-shared-back="true"]')?.click();
    });
    await flushUi(20);

    // D2: Shared TaskforceBody via header button -> open room -> marks seen via onMarkTaskforceSeen -> post -> SSE reply.
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-taskforce-toggle="true"]')?.click();
    });
    await flushUi(80);
    const tfItemBtn = root.querySelector<HTMLButtonElement>(`[data-companion-taskforce-item="${tfId}"]`);
    expect(tfItemBtn).not.toBeNull();
    // Unread dot is shown on first unread room (no seenSeq > 0 suppression).
    expect(tfItemBtn?.getAttribute("data-unread")).toBe("true");
    act(() => {
      tfItemBtn?.click();
    });
    await flushUi(80);
    expect(root.querySelector(".taskforce-conversation")?.textContent).toContain("Ready for release check.");
    expect(seenTaskforceCalls.some((call) => call.taskforceId === tfId && call.connectionId === "home")).toBe(true);

    act(() => {
      fillCommodoreComposerDraft(tfId, "Proceed with final verification");
    });
    await flushUi(40);
    const tfSendBtn = root.querySelector<HTMLButtonElement>(".taskforce-foot button.fc-composer-send");
    expect(tfSendBtn).not.toBeNull();
    act(() => {
      tfSendBtn?.click();
    });
    await flushUi(80);
    expect(taskforcePostCalls[0]).toMatchObject({ taskforceId: tfId, text: "Proceed with final verification" });
    expect(root.querySelector(".taskforce-conversation")?.textContent).toContain("Proceed with final verification");

    // Live SSE taskforce-ledger event appends in real time.
    act(() => {
      conn.emitEvent(
        "/api/v1/objectives/events",
        "commodore",
        JSON.stringify({
          op: "taskforce-ledger",
          taskforceId: tfId,
          entry: {
            seq: 3,
            at: 1_700_000_003_000,
            speaker: { kind: "commodore", commodoreId: COMMODORE_A },
            text: "Verification passed!",
            mentions: [],
          },
        }),
      );
    });
    await flushUi(40);
    expect(root.querySelector(".taskforce-conversation")?.textContent).toContain("Verification passed!");

    // Switching active connection while the Taskforce drawer stays open fetches and renders the destination Console's rooms.
    act(() => {
      handle?.setTarget({
        open: true,
        commodoreId: COMMODORE_B,
        connectionId: "remote-1",
        openMode: "taskforce",
      });
    });
    await flushUi(100);
    expect(root.querySelector(`[data-companion-taskforce-item="${remoteTfId}"]`)?.textContent).toContain("Remote Ops Room");
  });

  it("deriveObjectiveSignal projects commenced objectives (even when commander.started is false) as active and non-hold criteriaProposals as attention", () => {
    const base: Objective = {
      commodoreId: COMMODORE_A,
      id: "obj-sig-1",
      theaterId: THEATER_A,
      title: "Signal Test",
      createdAt: 1_700_000_000_000,
      commander: { sessionName: null, started: false },
      note: "",
      attachments: [],
      results: [],
      planning: false,
      criteriaOpen: false,
      stoppedAt: null,
      dueDate: null,
      today: false,
      addedBy: null,
      requestSource: null,
      done: null,
      awaitingHandoff: false,
      awaitingReview: false,
      handoff: null,
      extensions: [],
      extensionActive: false,
      criteria: [],
      criteriaProposals: [],
      members: [],
      missions: [],
      followups: [],
      followupBatches: [],
      followupHistory: null,
      origin: null,
      consultations: [],
      decisions: [],
      personHolds: [],
      commenced: true,
      removed: null,
      merged: [],
    };

    expect(deriveObjectiveSignal([base])).toEqual({
      hasActiveObjective: true,
      hasObjectiveAttention: false,
      objectiveWorkStep: null,
    });

    expect(deriveObjectiveSignal([{
      ...base,
      commenced: false,
      criteriaProposals: [{ id: "p-1", kind: "add", text: "Non-hold criterion" }],
    }])).toEqual({
      hasActiveObjective: false,
      hasObjectiveAttention: true,
      objectiveWorkStep: null,
    });

    expect(deriveObjectiveSignal([{
      ...base,
      stoppedAt: 1_700_000_005_000,
    }])).toEqual({
      hasActiveObjective: false,
      hasObjectiveAttention: false,
      objectiveWorkStep: null,
    });

    // D2 (CA-3): Unanswered consult_ask alone triggers attention; answered consultation clears it.
    expect(deriveObjectiveSignal([{
      ...base,
      commenced: false,
      consultations: [{ id: "c-1", question: "Need decision", at: 1_700_000_010_000, by: "commander" }],
    }])).toEqual({
      hasActiveObjective: false,
      hasObjectiveAttention: true,
      objectiveWorkStep: null,
    });
    expect(deriveObjectiveSignal([{
      ...base,
      commenced: false,
      consultations: [{
        id: "c-1",
        question: "Need decision",
        at: 1_700_000_010_000,
        by: "commander",
        reply: { kind: "advice", text: "Proceed", at: 1_700_000_011_000, by: "human" },
      }],
    }])).toEqual({
      hasActiveObjective: false,
      hasObjectiveAttention: false,
      objectiveWorkStep: null,
    });
  });

  it("supports Phase 7 companion chat contracts (settings/quota host, @commodore switch, objective jump, ledger history, and archived restore)", async () => {
    const selectedCommodores: Array<string> = [];
    const restoreCalls: Array<{ readonly path: string; readonly body: Record<string, unknown> }> = [];
    let settingsRequested = 0;

    const liveObj: Objective = {
      commodoreId: COMMODORE_A,
      id: "obj-p7-live",
      theaterId: THEATER_A,
      title: "Phase 7 Mission Control",
      createdAt: 1_700_000_000_000,
      boardUpdatedAt: 1_700_000_020_000,
      commander: { sessionName: "cmd-p7", started: true },
      note: "",
      attachments: [],
      results: [],
      planning: false,
      stoppedAt: null,
      done: null,
      awaitingHandoff: false,
      awaitingReview: false,
      handoff: null,
      extensions: [],
      extensionActive: false,
      criteria: [{ id: "crit-1", text: "Keep overlap 0", by: { kind: "commodore", commodoreId: COMMODORE_A } }],
      criteriaOpen: true,
      dueDate: null,
      today: false,
      addedBy: { kind: "commodore", commodoreId: COMMODORE_A },
      requestSource: { kind: "direct" },
      criteriaProposals: [],
      members: [],
      missions: [
        {
          id: "mis-1",
          title: "Step 1",
          text: "Do step 1",
          done: true,
          prerequisites: [],
          why: {},
          member: null,
          objectiveId: null,
          sessionName: null,
          records: [],
          seen: 0,
        },
        {
          id: "mis-2",
          title: "Step 2",
          text: "Do step 2",
          done: false,
          prerequisites: [],
          why: {},
          member: null,
          objectiveId: null,
          sessionName: null,
          records: [],
          seen: 0,
        },
      ],
      followups: [],
      followupBatches: [],
      followupHistory: null,
      origin: null,
      consultations: [{ id: "cons-p7", question: "Approve launch?", at: 1_700_000_015_000, by: "commander" }],
      decisions: [],
      personHolds: [],
      commenced: true,
      removed: null,
      merged: [],
    };

    const conn = createFakeServerConnection({
      id: "home",
      kind: "home",
      label: "Local Console",
      status: "open",
      access: "full",
      onRequest: async (path, init) => {
        const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        if (path === "/api/v1/commodore/list") {
          return jsonResponse({
            commodores: [
              { commodoreId: COMMODORE_A, label: "Alpha", alias: "Alpha Commodore", theaters: [{ theaterId: THEATER_A, label: "Alpha Theater", status: "available" }] },
              { commodoreId: COMMODORE_B, label: "Beta", alias: "Beta Commodore", theaters: [{ theaterId: THEATER_A, label: "Alpha Theater", status: "available" }] },
            ],
          });
        }
        if (path === "/api/v1/commodore/state") {
          const cid = String(body.commodoreId ?? COMMODORE_A);
          return jsonResponse(makeCommodoreView(cid, cid === COMMODORE_B ? "Beta Commodore" : "Alpha Commodore", THEATER_A));
        }
        if (path === "/api/v1/commodore/transcript") return jsonResponse({ entries: [], hasMore: false, clearedThrough: 0 });
        if (path === "/api/v1/commodore/cli-status") return jsonResponse({ status: "ready" });
        if (path === "/api/v1/settings/global") {
          settingsRequested += 1;
          return jsonResponse(makeGlobalSettingsState({ experiments: { theWorld: true } }));
        }
        if (path === "/api/v1/approvals/list") {
          return jsonResponse({ requests: [] });
        }
        if (path === "/api/v1/objectives/state") {
          return jsonResponse({
            objectives: body.commodoreId === COMMODORE_A ? [liveObj] : [],
            launch: { available: true },
          });
        }
        if (path === "/api/v1/objectives/finished") return jsonResponse({ objectives: [] });
        if (path === "/api/v1/objectives/objective/get") return jsonResponse({ objective: liveObj });
        if (path === "/api/v1/objectives/records") {
          return jsonResponse({
            objectiveRecords: [
              {
                id: liveObj.id,
                commodoreId: COMMODORE_A,
                theaterId: THEATER_A,
                type: "agent",
                pluginId: null,
                title: liveObj.title,
                ts: { createdAt: 1_700_000_000_000, updatedAt: 1_700_000_020_000 },
              },
            ],
          });
        }
        if (path === "/api/v1/objectives/records/archive") {
          return jsonResponse({
            revision: 1,
            total: 1,
            entries: [
              {
                location: "archived",
                archiveId: "arch-1",
                archivedAt: 1_700_000_010_000,
                objectiveRecord: {
                  id: "obj-archived-1",
                  commodoreId: COMMODORE_A,
                  theaterId: THEATER_A,
                  type: "agent",
                  pluginId: null,
                  title: "Archived Old Goal",
                  ts: { createdAt: 1_700_000_000_000, updatedAt: 1_700_000_010_000 },
                },
              },
            ],
          });
        }
        if (path === "/api/v1/objectives/records/obj-archived-1/access") {
          restoreCalls.push({ path, body });
          return jsonResponse({
            objectiveRecords: [
              {
                id: "obj-archived-1",
                commodoreId: COMMODORE_A,
                theaterId: THEATER_A,
                type: "agent",
                pluginId: null,
                title: "Archived Old Goal",
                ts: { createdAt: 1_700_000_000_000, updatedAt: 1_700_000_025_000 },
              },
            ],
          });
        }
        if (path === `/api/v1/agent/sessions/${liveObj.id}/chat-history`) {
          return jsonResponse({
            entries: [
              { seq: 1, at: 1_700_000_001_000, event: { kind: "dispatch", text: "Check build" } },
              { seq: 2, at: 1_700_000_003_000, event: { kind: "tool", id: "t-1", name: "Bash", detail: "pnpm typecheck" } },
              { seq: 3, at: 1_700_000_005_000, event: { kind: "tool-result", id: "t-1", ok: true, summary: "0 errors" } },
              { seq: 4, at: 1_700_000_006_000, event: { kind: "text", text: "Build green." } },
              { seq: 5, at: 1_700_000_007_000, event: { kind: "turn-end", ok: true, durationMs: 6000 } },
            ],
          });
        }
        if (path.startsWith("/api/v1/quota/summary")) {
          return jsonResponse({ providers: {} });
        }
        return jsonResponse({});
      },
    });

    const { slots } = createFakeScreenSlots({
      connections: [conn],
      home: conn,
      preferred: "home",
      layout: "wide",
    });
    act(() => {
      handle = mountCompanionChat(root, slots, {
        initialTarget: { open: true, commodoreId: COMMODORE_A, connectionId: "home", displayLabel: "Alpha Commodore" },
        initialTheme: "dark",
        initialLocale: "ko",
        onClose: () => undefined,
        onSelectCommodore: (cid) => { selectedCommodores.push(cid); },
      });
    });
    await flushUi(120);

    // D1-3c: global/display settings loaded & requestQuotaPanelOpen() opens QuotaSignInHost dialog.
    expect(settingsRequested).toBeGreaterThan(0);
    act(() => {
      requestQuotaPanelOpen();
    });
    await flushUi(40);
    expect(document.querySelector(".quota-signin-dialog")).not.toBeNull();
    act(() => {
      document.querySelector<HTMLButtonElement>(".quota-signin-close")?.click();
    });
    await flushUi(20);

    // D1-3b: @commodore mention navigation switches target commodore inside companion chat.
    act(() => {
      openCommodoreConversation(COMMODORE_B);
    });
    await flushUi(40);
    expect(selectedCommodores).toContain(COMMODORE_B);
    act(() => {
      handle?.setTarget({ open: true, commodoreId: COMMODORE_A, connectionId: "home", displayLabel: "Alpha Commodore" });
    });
    await flushUi(60);

    // D2-3: Cmd/Ctrl+K lists active/attention objective and jumps straight to detail.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await flushUi(40);
    const switcherObjBtn = root.querySelector<HTMLButtonElement>(`[data-companion-switcher-objective="${liveObj.id}"]`);
    expect(switcherObjBtn).not.toBeNull();
    act(() => {
      switcherObjBtn?.click();
    });
    await flushUi(80);
    expect(root.querySelector(`[data-companion-objective-detail="${liveObj.id}"]`)).not.toBeNull();

    // D3-1: Opening the objective ledger loads tool + tool-result + text entries via AgentLedger.
    act(() => {
      root.querySelector<HTMLButtonElement>(`[data-companion-objective-open-ledger="${liveObj.id}"]`)?.click();
    });
    await flushUi(80);
    const ledgerEl = root.querySelector(`[data-companion-objective-ledger="${liveObj.id}"]`);
    expect(ledgerEl).not.toBeNull();
    expect(ledgerEl?.textContent).toContain("Build green.");
    // Expand folded work tally to confirm tool step & tool result from /chat-history are preserved.
    const foldBtn = ledgerEl?.querySelector<HTMLButtonElement>("button.agent-chat-tally-toggle, button[aria-expanded]");
    if (foldBtn) {
      act(() => {
        foldBtn.click();
      });
      await flushUi(30);
    }
    expect(ledgerEl?.textContent).toContain("pnpm typecheck");
    act(() => {
      ledgerEl?.querySelector<HTMLButtonElement>("button.group-ledger-back")?.click();
    });
    await flushUi(40);

    // D3-2: Back to objective list -> Archived filter shows archived goal and restores via #3007 access API.
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-back="true"]')?.click();
    });
    await flushUi(40);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-filter="archived"]')?.click();
    });
    await flushUi(80);
    const restoreBtn = root.querySelector<HTMLButtonElement>('[data-companion-objective-restore="obj-archived-1"]');
    expect(restoreBtn).not.toBeNull();
    act(() => {
      restoreBtn?.click();
    });
    await flushUi(80);
    expect(restoreCalls).toHaveLength(1);
    expect(restoreCalls[0]?.body).toEqual({ intent: "ensure-active" });
    expect(root.querySelector('[data-companion-archived-item="obj-archived-1"]')).toBeNull();
  });
});

describe("PortalDockEntry Desktop Companion hover entry chip", () => {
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

  function createPortalDeps(companion?: TheWorldCoreDeps["desktopCompanion"]): TheWorldCoreDeps {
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
      isMobileLayout: () => false,
      isReducedMotion: () => true,
      isLowerUnfocusedFrameRate: () => false,
      getAvatarFuzz: () => 1,
      openCommodoreInConsole: () => undefined,
      openObjectiveInConsole: () => undefined,
      sendMessageToCommodore: async () => ({ ok: true }),
      sendMessageToObjective: async () => ({ ok: true }),
      desktopCompanion: companion,
    };
  }

  it("hides the chip while companion is disabled, reveals sibling chip on enable without entering, and keeps The World click independent", () => {
    let companionEnabled = false;
    const listeners = new Set<() => void>();
    const enter = vi.fn();
    const deps = createPortalDeps({
      isEnabled: () => companionEnabled,
      subscribeEnabled: (listener) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      enter,
    });

    reactRoot = createRoot(host);
    act(() => {
      reactRoot?.render(<PortalDockEntry deps={deps} locale="ko" />);
    });

    // Disabled -> single The World button, no companion chip.
    expect(host.querySelector(".the-world-portal-btn")).not.toBeNull();
    expect(host.querySelector("[data-companion-entry-chip]")).toBeNull();
    expect(enter).not.toHaveBeenCalled();

    // Enabling Desktop Companion only allows entry; it must NOT call enter() automatically.
    act(() => {
      companionEnabled = true;
      for (const listener of listeners) listener();
    });
    const portalBtn = host.querySelector<HTMLButtonElement>(".the-world-portal-btn");
    const chipBtn = host.querySelector<HTMLButtonElement>("[data-companion-entry-chip]");
    expect(portalBtn).not.toBeNull();
    expect(chipBtn).not.toBeNull();
    // Sibling buttons (never nested <button> inside <button>).
    expect(portalBtn?.contains(chipBtn)).toBe(false);
    expect(enter).not.toHaveBeenCalled();

    // Clicking the chip invokes enter() without entering The World.
    act(() => {
      chipBtn?.click();
    });
    expect(enter).toHaveBeenCalledTimes(1);
    expect(getWorldStoreSnapshot().lifecycle).toBe("closed");

    // Clicking The World button preserves original behavior without invoking enter().
    act(() => {
      portalBtn?.click();
    });
    expect(getWorldStoreSnapshot().lifecycle).not.toBe("closed");
    expect(enter).toHaveBeenCalledTimes(1);

    // Compact sidebar omits the sibling chip.
    act(() => {
      reactRoot?.render(<PortalDockEntry deps={deps} compact locale="ko" />);
    });
    expect(host.querySelector(".the-world-portal-compact")).not.toBeNull();
    expect(host.querySelector("[data-companion-entry-chip]")).toBeNull();
    expect(host.querySelector("[data-world-rest-btn]")).not.toBeNull();
  });

  it("distinguishes closed/open/suspended highlight states, coexists crescent Rest World with Companion chip, and unloads cleanly on click or Companion entry", () => {
    const enter = vi.fn();
    const deps = createPortalDeps({
      isEnabled: () => true,
      subscribeEnabled: () => () => undefined,
      enter,
    });

    reactRoot = createRoot(host);
    act(() => {
      reactRoot?.render(<PortalDockEntry deps={deps} locale="ko" />);
    });

    // Closed state: no crescent rest button, neutral state attribute.
    const portalBtn = () => host.querySelector<HTMLButtonElement>(".the-world-portal-btn")!;
    expect(portalBtn().dataset.worldState).toBe("closed");
    expect(host.querySelector("[data-world-rest-btn]")).toBeNull();

    // Enter The World -> foreground open/diving highlight + sibling crescent Rest World button coexisting with Companion chip.
    act(() => {
      portalBtn().click();
    });
    expect(portalBtn().dataset.worldState).toBe("open");
    expect(portalBtn().classList.contains("is-active")).toBe(true);
    const restBtn = host.querySelector<HTMLButtonElement>("[data-world-rest-btn]");
    const chipBtn = host.querySelector<HTMLButtonElement>("[data-companion-entry-chip]");
    expect(restBtn).not.toBeNull();
    expect(chipBtn).not.toBeNull();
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

    // Entering Desktop Companion while The World is loaded unloads The World first.
    act(() => {
      portalBtn().click();
    });
    expect(getWorldStoreSnapshot().lifecycle).not.toBe("closed");
    act(() => {
      host.querySelector<HTMLButtonElement>("[data-companion-entry-chip]")?.click();
    });
    expect(getWorldStoreSnapshot().lifecycle).toBe("closed");
    expect(enter).toHaveBeenCalledTimes(1);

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
    commodoreComposerChipsExpanded: false,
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

  it("gates PortalDockEntry row, hover chip, and desktopCompanion registry port across all (theWorld, companion) combinations", async () => {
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

    // World OFF + Companion ON -> neither The World row nor chip appears, and registry blocks entry.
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

    // World ON + Companion ON -> The World row + sibling hover chip; chip enters Companion, row opens The World.
    act(() => {
      companion.enabledSlot.set(true);
    });
    const portalBtn = host.querySelector<HTMLButtonElement>(".the-world-portal-btn");
    const chipBtn = host.querySelector<HTMLButtonElement>("[data-companion-entry-chip]");
    expect(portalBtn).not.toBeNull();
    expect(chipBtn).not.toBeNull();
    act(() => {
      chipBtn?.click();
    });
    expect(companion.enterSpy).toHaveBeenCalledTimes(1);
    expect(getWorldStoreSnapshot().lifecycle).toBe("closed");

    // Non-Desktop shell (companion: null) + World ON -> row visible, no chip.
    cleanups.push(bindScreenSlotsForTest(withCompanionSlot(bundle.slots, null)));
    act(() => {
      reactRoot?.render(<>{portalEntry?.render({ compact: false })}</>);
    });
    expect(host.querySelector(".the-world-portal-btn")).not.toBeNull();
    expect(host.querySelector("[data-companion-entry-chip]")).toBeNull();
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
      resolveInitialSettings?.(jsonResponse(makeGlobalSettingsState({ experiments: { theWorld: true } })));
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
      layout: "wide",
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
      isMobileLayout: () => false,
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
      desktopCompanion: {
        isEnabled: () => true,
        subscribeEnabled: () => () => undefined,
        enter: vi.fn(),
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

  it("P1 + P3: 8 repeated open/close cycles produce 0 EventTarget listener growth and initialSeenTaskforceSeq persists across reload", async () => {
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
      const origOnRequest = fixture.connection;
      let tfLastSeq = 3;
      const conn = createFakeServerConnection({
        id: "home",
        kind: "home",
        label: "Local Console",
        status: "open",
        access: "full",
        onRequest: async (path, init) => {
          if (path === "/api/v1/taskforce/list") {
            return jsonResponse({
              taskforces: [
                {
                  id: "tf-1",
                  name: "Ops",
                  topic: "T",
                  members: [COMMODORE_A],
                  lastSeq: tfLastSeq,
                  createdAt: 1,
                  counts: { person: 0, commodore: tfLastSeq },
                  judging: [],
                },
              ],
            });
          }
          return origOnRequest.request(path, init);
        },
      });
      const { slots } = createFakeScreenSlots({
        connections: [conn],
        home: conn,
        preferred: "home",
        layout: "wide",
        withStorage: true,
      });
      const host = document.createElement("div");
      document.body.appendChild(host);
      cleanups.push(() => host.remove());

      let chatHandle: CompanionChatHandle | null = null;
      act(() => {
        chatHandle = mountCompanionChat(host, slots, {
          initialTarget: { open: true, commodoreId: COMMODORE_A, connectionId: "home", displayLabel: "Alpha" },
          initialTheme: "dark",
          initialLocale: "ko",
          platform: "darwin",
          initialSeenTaskforceSeq: { "home::tf-1": 3 },
          onClose: () => undefined,
        });
      });
      cleanups.push(() => { act(() => { chatHandle?.unmount(); }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

      // P3: initialSeenTaskforceSeq === lastSeq (3) keeps taskforce unread dot off across reload.
      expect(host.querySelector(".companion-chat-taskforce-btn .companion-chat-attention-dot")).toBeNull();

      // P1: 8 open/close cycles must not grow EventTarget listener count.
      const baselineTotal = activeListeners.size;
      for (let i = 0; i < 8; i += 1) {
        await act(async () => {
          chatHandle?.setTarget({ open: false, commodoreId: null, connectionId: "home", displayLabel: null });
          await new Promise((r) => setTimeout(r, 15));
        });
        await act(async () => {
          chatHandle?.setTarget({ open: true, commodoreId: COMMODORE_A, connectionId: "home", displayLabel: "Alpha" });
          await new Promise((r) => setTimeout(r, 15));
        });
      }
      expect(activeListeners.size - baselineTotal).toBe(0);
    } finally {
      EventTarget.prototype.addEventListener = origAdd;
      EventTarget.prototype.removeEventListener = origRemove;
    }
  });
});
