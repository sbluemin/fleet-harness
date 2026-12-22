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
import { openUnifiedViewer, resetUnifiedViewer } from "../core/client/src/chrome/media-viewer/unified-media-viewer-store.js";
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
import { COMPANION_ENTRY_GUIDE_SEEN_KEY } from "../core/client/src/runtime/companion-entry-guide.js";
import {
  bindScreenSlotsForTest,
  bindScreenStorageForTest,
  hasScreenStorage,
} from "../core/client/src/runtime/screen-runtime.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { bindActiveServerForTest, getActiveServer } from "../core/client/src/runtime/server-bucket.js";
import { getServerStorePresenceSurface } from "../core/client/src/runtime/server-presence.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";
import { registerConnectionSwitchReset } from "../core/client/src/runtime/store-classification.js";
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

interface CompanionFixture {
  readonly connection: FakeServerConnection;
  readonly sentMessages: Array<{ readonly commodoreId: string; readonly text: string }>;
  readonly requestedPaths: Array<{ readonly method: string; readonly path: string }>;
  emitCommodoreEvent(event: CommodoreEvent): void;
  /** 다음 `/commodore/state` 응답의 보드 준비 상태 — 부팅 중 보드가 서는 순간을 흉내낸다. */
  setBoardReady(commodoreId: string, ready: boolean): void;
}

function createCompanionFixture(options?: {
  readonly asksA?: CommodoreAsk[];
  readonly boardReadyA?: boolean;
  readonly transcriptA?: CommodoreTranscriptEntry[];
  readonly objectivesA?: Objective[];
}): CompanionFixture {
  const sentMessages: Array<{ readonly commodoreId: string; readonly text: string }> = [];
  const requestedPaths: Array<{ readonly method: string; readonly path: string }> = [];
  let nextSeq = 10;

  const views: Record<string, CommodoreStateView> = {
    [COMMODORE_A]: makeCommodoreView(COMMODORE_A, "Alpha Commodore", THEATER_A, options?.asksA ?? [], options?.boardReadyA ?? true),
    [COMMODORE_B]: makeCommodoreView(COMMODORE_B, "Beta Commodore", THEATER_B),
  };
  const transcripts: Record<string, CommodoreTranscriptEntry[]> = {
    [COMMODORE_A]: options?.transcriptA ?? [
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
      if (path.startsWith("/api/v1/objectives/state") && options?.objectivesA) {
        return jsonResponse({ objectives: options.objectivesA, launch: { available: true } });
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
      connection.emitEvent("commodore", JSON.stringify(event));
    },
    setBoardReady(commodoreId, ready) {
      const view = views[commodoreId];
      if (view) views[commodoreId] = { ...view, boardReady: ready, active: ready && view.enabled };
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

  it("answers a remote Admiral question and follows its delegation without changing servers", async () => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 16));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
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
    const onSelectCommodore = vi.fn();
    const onSelectAdmiral = vi.fn();
    const onOpenMainWindow = vi.fn();
    act(() => {
      handle = mountCompanionChat(root, slots, {
        initialTarget: { open: true, commodoreId: COMMODORE_A, connectionId: "home" },
        onClose: vi.fn(), onSelectCommodore, onSelectAdmiral, onOpenMainWindow,
      });
    });
    await flushUi();
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true })); });
    // Inactive servers load settings after the foreground request gate opens.
    await vi.waitFor(async () => {
      await flushUi(20);
      expect(root.querySelector('[data-companion-switcher-item="admiral"] [data-badge-kind="ask"]')).toBeTruthy();
    });
    const click = (selector: string) => act(() => { root.querySelector<HTMLElement>(selector)!.click(); });
    expect(root.querySelector("[data-companion-switcher-item]")?.getAttribute("data-connection-id")).toBe("lab");
    click('[data-companion-switcher-item="admiral"] [data-badge-kind="ask"]');
    await flushUi();
    expect(onSelectAdmiral).toHaveBeenCalledWith("lab", true);
    expect(root.querySelector(".companion-chat-head")).toBeNull();
    expect(root.querySelector('[data-testid="admiral-header-avatar"]')).toBeNull();
    expect(root.querySelector('[data-testid="admiral-decision-toggle"]')?.getAttribute("aria-expanded")).toBe("true");
    click('[data-testid="admiral-quick-option-yes"]');
    await flushUi();
    expect(answers).toEqual([{
      delegationId: "branch", askId: "ask", answers: [{ questionId: "choice", selectedOptionIds: ["yes"], text: "" }],
    }]);
    // Planning has no stage here: the main window opens it on this server and collects the draft offered under the id.
    click('[data-testid="admiral-mode-plan"]');
    expect(onOpenMainWindow).toHaveBeenCalledExactlyOnceWith(null, null, "lab", { surface: "admiral", planning: expect.stringMatching(/^\d+(-\d+){3}$/) });
    act(() => remote.emitEvent("admiral", JSON.stringify({
      op: "transcript", entry: { kind: "text", seq: 1, at: Date.now(), text: "Remote report" },
    })));
    await flushUi();
    expect(root.textContent).toContain("Remote report");
    expect(root.querySelector('[data-testid="admiral-header-avatar"]')).toBeTruthy();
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
    expect(onSelectCommodore).toHaveBeenCalledWith(COMMODORE_B, "Beta", "lab");
    click(".companion-admiral-return");
    await flushUi();
    expect(root.querySelector(".companion-chat-head")).toBeNull();
    act(() => handle!.setTarget({ open: true, commodoreId: COMMODORE_A, connectionId: "home" }));
    await flushUi();
    expect(root.textContent).not.toContain("Remote report");
    expect(home.requestedPaths.some(({ path }) => path.startsWith("/api/v1/admiral/"))).toBe(false);
  });

  it("recovers initial selection from bootstrap, sends to the selected commodoreId, receives live SSE replies, and writes no settings or host storage", async () => {
    const fixture = createCompanionFixture();
    const bundle = createFakeScreenSlots({
      connections: [fixture.connection],
      home: fixture.connection,
      preferred: "home",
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

    expect(fixture.connection.openStreams.size).toBeGreaterThan(0);
    expect(root.querySelector(".companion-chat-identity .conversation-pill-title")?.textContent).toBe("Alpha Commodore");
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

  it("re-reads a provisional view so a commodore read before the objectives board registered stops being stuck idle", async () => {
    // 콘솔이 올라오는 중에는 `/commodore/state`가 `boardReady:false`로 답한다
    // (`registerBoard`는 사령관 라우트가 선 뒤에 돈다). 그 잠정값을 들고 있으면
    // 증분 사건은 `boardReady`를 실어 오지 않으므로 새로고침 전까지 입력창이 영영 잠긴다.
    const fixture = createCompanionFixture({ boardReadyA: false });
    const { slots } = createFakeScreenSlots({
      connections: [fixture.connection],
      home: fixture.connection,
      preferred: "home",
      withStorage: true,
    });

    act(() => {
      handle = mountCompanionChat(root, slots, {
        initialTarget: { open: true, commodoreId: COMMODORE_A, displayLabel: "Alpha Fallback" },
        initialTheme: "dark",
        initialLocale: "en",
        onClose: vi.fn(),
      });
    });
    await flushUi(80);

    const stateReads = (): number =>
      fixture.requestedPaths.filter((req) => req.path === "/api/v1/commodore/state").length;
    const readsBefore = stateReads();
    expect(readsBefore).toBeGreaterThan(0);
    expect(root.querySelector(".objectives-commodore-composer-idle")).not.toBeNull();

    // 보드가 선 뒤 조용한 사령관에게 오는 사건은 phase "off"다 — 예전에는 이 분기가 걸러져 갇혔다.
    fixture.setBoardReady(COMMODORE_A, true);
    act(() => {
      fixture.emitCommodoreEvent({
        op: "run",
        commodoreId: COMMODORE_A,
        theaterIds: [THEATER_A],
        run: { phase: "off", totals: { session: 0, costUsd: 0, actions: 0 } },
      });
    });
    await flushUi(80);

    expect(stateReads()).toBeGreaterThan(readsBefore);
    expect(root.querySelector(".objectives-commodore-composer-idle")).toBeNull();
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

    expect(root.querySelector(".companion-chat-identity .conversation-pill-title")?.textContent).toBe("Beta Commodore");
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
    expect(onClose).not.toHaveBeenCalled();
    resetUnifiedViewer();

    // Non-IME Escape blurs composer and notifies native window to close/hide.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(composerInput);

    // Dedicated top bar and header Close/Open Console buttons are absent in Commodore chat.
    expect(root.querySelector(".companion-chat-head")).toBeNull();
    expect(root.querySelector('[data-companion-chat-close="true"]')).toBeNull();
    expect(root.querySelector('[data-companion-chat-open-main="true"]')).toBeNull();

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

  it("hides inline objective orchestration flow (DispatchFlowBlock and fallback rows) while preserving exchanges, alerts, and chat", async () => {
    const obj: Objective = {
      commodoreId: COMMODORE_A,
      id: "obj-flow-1",
      theaterId: THEATER_A,
      title: "Flow Target Objective",
      createdAt: 1_700_000_000_000,
      commander: { sessionName: null, started: true },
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
      consultations: [
        {
          id: "con-flow-1",
          at: 1_700_000_004_000,
          by: "commander",
          question: "Should we keep the drag region?",
          reply: { kind: "advice", at: 1_700_000_005_000, text: "Yes, keep dragging on the identity band.", by: { kind: "commodore", commodoreId: COMMODORE_A } },
        },
      ],
      decisions: [],
      personHolds: [],
      commenced: true,
      removed: null,
      merged: [],
    };
    const fixture = createCompanionFixture({
      objectivesA: [obj],
      transcriptA: [
        { seq: 1, at: 1_700_000_001_000, kind: "message", text: "Start the flow check" },
        { seq: 2, at: 1_700_000_002_000, kind: "tool", name: "objective", ok: true, action: "add", objectiveId: "obj-flow-1" },
        { seq: 3, at: 1_700_000_003_000, kind: "tool", name: "objective", ok: true, action: "plan", objectiveId: "obj-flow-1" },
        { seq: 4, at: 1_700_000_006_000, kind: "ask", askId: "ask-flow-1", reason: "Need scope check", objective: { id: "obj-flow-1", title: "Flow Target Objective" }, questions: [{ text: "Keep exchanges?", options: ["Yes"], multiSelect: false }] },
        { seq: 5, at: 1_700_000_007_000, kind: "ask-answered", askId: "ask-flow-1", answers: [{ question: "Keep exchanges?", selected: ["Yes"], text: "Keep them" }] },
        { seq: 6, at: 1_700_000_008_000, kind: "text", text: "Flow check reply ready." },
        { seq: 7, at: 1_700_000_009_000, kind: "tool", name: "commodores", action: "create", ok: true, commodoreId: COMMODORE_B, alias: "Flow Alias" },
        { seq: 8, at: 1_700_000_010_000, kind: "result", outcome: "error", error: "failed" },
      ],
    });
    const bundle = createFakeScreenSlots({
      connections: [fixture.connection],
      home: fixture.connection,
      preferred: "home",
    });

    act(() => {
      handle = mountCompanionChat(root, bundle.slots, {
        initialTarget: { open: true, commodoreId: COMMODORE_A, connectionId: "home" },
        initialTheme: "dark",
        initialLocale: "ko",
        onClose: vi.fn(),
        onOpenMainWindow: vi.fn(),
      });
    });
    await flushUi(100);

    // Tools leave neither cards nor fallback rows. Runtime warnings stay visible.
    expect(root.querySelector(".dispatch-alert")).not.toBeNull();
    expect(root.textContent).not.toContain("Flow Alias");
    expect(root.querySelector(".dispatch-flow-steps")).toBeNull();
    expect(root.querySelector(".dispatch-flow-step")).toBeNull();
    expect(root.querySelector(".group-chat-board")).toBeNull();
    expect(root.querySelector('[data-entry-id="c2"]')).toBeNull();
    expect(root.querySelector('[data-entry-id="c3"]')).toBeNull();
    expect(root.textContent).not.toContain("목표 흐름");
    expect(root.textContent).not.toContain("목표 추가");
    expect(root.textContent).not.toContain("구상 요청");
    // Inline orchestration flows remain hidden; ask exchange, alerts, normal chat, and shared CommodoreConversationBody layout match Console.
    expect(root.querySelector('[data-entry-id="consult:obj-flow-1:con-flow-1:ask"]')).toBeNull();
    expect(root.querySelector('[data-entry-id="c4"]')).not.toBeNull();
    expect(root.textContent).toContain("Start the flow check");
    expect(root.textContent).toContain("Flow check reply ready.");
    expect(root.textContent).toContain("Keep exchanges?");
    expect(root.querySelector(".companion-chat-status")).toBeNull();
    expect(root.querySelector(".companion-recent-objective")).toBeNull();
    expect(root.querySelector(".companion-chat-body.conversation-column.has-avatar-header")).not.toBeNull();
    expect(root.querySelector(".conversation-pill-row .conversation-avatar-header")).not.toBeNull();
    expect(root.querySelector(".objectives-commodore-conversation[data-chat-width]")).not.toBeNull();
    expect(root.querySelector(".objectives-commodore-composer-actions")).not.toBeNull();
    expect(document.documentElement.dataset.stateMotion).toBeTruthy();
    // Dedicated top bar and duplicate Console entry points remain absent.
    expect(root.querySelector(".companion-chat-head")).toBeNull();
    expect(root.querySelector('[data-companion-chat-open-main="true"]')).toBeNull();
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

  it("fills only unambiguous unanswered choices and waits for explicit submission", async () => {
    const ask = (id: string, at: number): CommodoreAsk => ({
      id, at, objectiveId: "release", reason: "Release review",
      questions: ["Deploy?", "Notify?", "Publish?", "Archive?"].map((text, index) => ({
        id: id + index, text, multiSelect: false,
        options: ["Yes", "No"].map((label) => ({ id: id + label, label })),
      })),
    });
    const previous = (id: string, choices: string[]): CommodoreAsk => ({
      ...ask(id, 1),
      settled: {
        by: "human", outcome: "answered", at: 2,
        answers: choices.map((choice, index) => ({ questionId: id + index, selectedOptionIds: [id + choice], text: "" })),
      },
    });
    const current = ask("current", 3);
    current.questions[0]!.previousAskId = "a";
    current.questions[1]!.previousAskId = "a";
    current.questions[3]!.previousAskId = null;
    const fixture = createCompanionFixture({ asksA: [
      previous("a", ["Yes", "Yes", "Yes", "Yes"]),
      previous("b", ["Yes", "No", "Yes", "Yes"]),
      { ...previous("c", ["No", "Yes", "Yes", "Yes"]), objectiveId: "another" },
      current,
    ] });
    const { slots } = createFakeScreenSlots({ connections: [fixture.connection], home: fixture.connection, preferred: "home" });
    act(() => {
      handle = mountCompanionChat(root, slots, {
        initialTarget: { open: true, commodoreId: COMMODORE_A, openAsk: true },
        initialLocale: "en", onClose: () => undefined,
      });
    });
    await flushUi(80);
    const choices = [...root.querySelectorAll<HTMLButtonElement>(".group-card-choice-pick")];
    const selected = () => choices.map((button) => button.getAttribute("aria-pressed") === "true");
    const submissions = () => fixture.requestedPaths.filter(({ path }) => path.endsWith("/commodore/ask/answer"));
    expect(selected()).toEqual([false, false, false, false, false, false, false, false]);
    act(() => choices[5]!.click());
    act(() => root.querySelector<HTMLButtonElement>(".group-card-send.is-quiet")!.click());
    expect(selected()).toEqual([true, false, false, false, false, true, false, false]);
    act(() => choices[7]!.click());
    act(() => choices[2]!.click());
    expect(submissions()).toHaveLength(0);
    act(() => root.querySelector<HTMLButtonElement>(".group-card-send:not(.is-quiet)")!.click());
    await flushUi();
    expect(submissions()).toHaveLength(1);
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
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-profile-trigger="true"]')?.click();
    });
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
    expect(root.querySelector(".companion-chat-identity .conversation-pill-title")?.textContent).toBe("Beta Commodore");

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
    });
    const openExternalSpy = vi.spyOn(bundle.slots.shell, "openExternal");

    act(() => {
      handle = mountCompanionChat(root, bundle.slots, {
        initialTarget: {
          open: true,
          commodoreId: COMMODORE_A,
          connectionId: "home",
          openMode: "objectives",
          targetId: reviewObjective.id,
        },
        initialTheme: "dark",
        initialLocale: "en",
        onClose,
        onOpenMainWindow,
      });
    });
    await flushUi(100);

    // A cold resume must show the requested objective even when it isn't first on the board.
    const resumed = root.querySelector(`[data-command-board-sheet="${reviewObjective.id}"]`);
    expect(resumed?.textContent).toContain(reviewObjective.title);
    act(() => {
      resumed?.querySelector<HTMLButtonElement>("[data-detail-back]")?.click();
    });
    await flushUi(40);
    expect(root.querySelector("[data-companion-objective-drawer]")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // Top status text (not present in Console) is removed; shared avatar header & pill remain.
    expect(root.querySelector(".companion-chat-status")).toBeNull();
    expect(root.querySelector(".companion-chat-identity .conversation-avatar-header")).not.toBeNull();

    // Expand Ask detail card and verify only ONE "Open objective" button is rendered (Fix 5).
    const decisionTitleBtn = root.querySelector<HTMLButtonElement>("button.commodore-decision-title");
    expect(decisionTitleBtn).not.toBeNull();
    act(() => {
      decisionTitleBtn?.click();
    });
    await flushUi(60);
    const openObjectiveButtons = [...root.querySelectorAll<HTMLButtonElement>(".commodore-decision-card button.group-chat-link")];
    expect(openObjectiveButtons).toHaveLength(1);

    // Track shared #3511 presence target registration on the active ServerStore (single live registration, disposed on back/close).
    const activeStore = getActiveServer();
    expect(activeStore?.id).toBe("home");
    const presenceLayer = getServerStorePresenceSurface(activeStore!, document);
    const activePresenceTargets: string[] = [];
    const origRegisterTarget = presenceLayer.registerTarget.bind(presenceLayer);
    vi.spyOn(presenceLayer, "registerTarget").mockImplementation((input) => {
      const handle = origRegisterTarget(input);
      const key = `${input.surface}:${input.target}`;
      activePresenceTargets.push(key);
      return {
        ...handle,
        dispose() {
          const idx = activePresenceTargets.lastIndexOf(key);
          if (idx >= 0) activePresenceTargets.splice(idx, 1);
          handle.dispose();
        },
      };
    });

    // Clicking the Ask card's "Open objective" button opens the shared CommandBoardCardSheet without opening the main Console.
    act(() => {
      openObjectiveButtons[0]?.click();
    });
    await flushUi(60);
    expect(onOpenMainWindow).not.toHaveBeenCalled();
    expect(root.querySelector('[data-command-board-sheet="obj-a-active"]')).not.toBeNull();
    expect(root.querySelector('[data-companion-objective-detail]')).toBeNull();
    expect(activePresenceTargets).toEqual(["flow:objective:obj-a-active"]);

    // Clicking the PR link inside the shared sheet routes through slots.shell.openExternal.
    const evidenceToggle = root.querySelector<HTMLButtonElement>('[data-sheet-section="evidence"] .command-board-sheet-sec-toggle');
    if (evidenceToggle?.getAttribute("aria-expanded") === "false") {
      act(() => {
        evidenceToggle.click();
      });
      await flushUi(40);
    }
    const prLink = root.querySelector<HTMLAnchorElement>('[data-command-board-sheet="obj-a-active"] a[href="https://github.com/org/repo/pull/99"]');
    expect(prLink).not.toBeNull();
    act(() => {
      prLink?.click();
    });
    expect(openExternalSpy).toHaveBeenCalledWith("https://github.com/org/repo/pull/99");

    // Dedicated top bar and header "Open in Console" button are absent (tray icon handles opening Console).
    expect(root.querySelector(".companion-chat-head")).toBeNull();
    expect(root.querySelector('[data-companion-chat-open-main="true"]')).toBeNull();

    // Left back button returns directly to the same Commodore's companion chat in 1 click (no intermediate list, window stays open).
    const backBtn = root.querySelector<HTMLButtonElement>("[data-detail-back]");
    expect(backBtn?.getAttribute("aria-label")).toBe("Back to Commodore chat");
    act(() => {
      backBtn?.click();
    });
    await flushUi(40);
    expect(root.querySelector('[data-companion-objective-drawer="true"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(activePresenceTargets).toEqual([]);

    // Open review objective via the Goals rail chip and verify shared sheet mounts cleanly.
    act(() => {
      const goalsChip = Array.from(root.querySelectorAll<HTMLButtonElement>(".context-rail-chip.is-extra")).find(
        (btn) => btn.textContent?.includes("Goals") || btn.textContent?.includes("목표"),
      );
      goalsChip?.click();
    });
    await flushUi(40);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-item="obj-a-review"]')?.click();
    });
    await flushUi(40);
    expect(root.querySelector('[data-command-board-sheet="obj-a-review"]')).not.toBeNull();
    expect(activePresenceTargets).toEqual(["flow:objective:obj-a-review"]);
    expect(approvedCalls).toHaveLength(0);
    expect(completedCalls).toHaveLength(0);

    // Settle both reviewObjective and Ask over SSE -> no extra companion-chat-status line appears.
    reviewObjective = {
      ...reviewObjective,
      criteriaProposals: [],
      awaitingReview: false,
      done: { at: Date.now(), by: "human" },
    };
    act(() => {
      connection.emitEvent("objectives:objective", JSON.stringify({
        op: "upsert",
        objectiveId: reviewObjective.id,
        commodoreId: COMMODORE_A,
        objective: reviewObjective,
      }));
      connection.emitEvent("commodore", JSON.stringify({
        op: "state",
        commodoreId: COMMODORE_A,
        theaterIds: [THEATER_A],
        change: "asks",
        state: { ...viewA.state, asks: [] },
      }));
    });
    await flushUi(80);
    expect(root.querySelector(".companion-chat-status")).toBeNull();

    // Escape closes the inline drawer first without closing the companion chat window.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await flushUi(40);
    expect(root.querySelector('[data-companion-objective-drawer="true"]')).toBeNull();
    expect(activePresenceTargets).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
    expect(onOpenMainWindow).not.toHaveBeenCalled();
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

    // Compact windows must reveal the request before offering any decision.
    vi.stubGlobal("innerHeight", 360);
    act(() => { window.dispatchEvent(new Event("resize")); });
    const approvalHost = root.querySelector('[data-companion-approval-host="true"]');
    expect(approvalHost).not.toBeNull();
    expect(approvalHost?.getAttribute("data-pending-count")).toBe("1");
    expect(approvalHost?.querySelector("[data-companion-approval-approve], [data-companion-approval-reject]")).toBeNull();
    act(() => {
      approvalHost?.querySelector<HTMLButtonElement>("[data-companion-approval-expand]")?.click();
    });
    expect(root.textContent).toContain("Run build check");
    act(() => {
      approvalHost?.querySelector<HTMLButtonElement>("[data-companion-approval-expand]")?.click();
    });
    expect(approvalHost?.querySelector("[data-companion-approval-approve]")).toBeNull();
    act(() => {
      handle?.setTarget({ open: true, commodoreId: COMMODORE_A, connectionId: "home", openMode: "approvals" });
    });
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
    expect(root.querySelector('.companion-chat-identity .conversation-pill-title')?.textContent).toBe("Beta WSL");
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
      boardUpdatedAt: 1_700_000_050_000,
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
      boardUpdatedAt: 1_700_000_040_000,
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

    // Console-absent "recent objective" strip is removed; original composer stays mounted across drawer open/back.
    const composer = root.querySelector(".objectives-commodore-composer-input");
    expect(composer).toBeTruthy();
    expect(root.querySelector(".companion-recent-objective")).toBeNull();

    // Open Goals via shared CommodoreContextRail chip and navigate to planned objective in CommandBoardCardSheet.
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
    expect(root.querySelector('[data-command-board-sheet="obj-plan-1"]')).not.toBeNull();

    // Clicking back returns directly to the same Commodore's chat with the original composer still mounted.
    act(() => {
      root.querySelector<HTMLButtonElement>("[data-detail-back]")?.click();
    });
    await flushUi(40);
    expect(root.querySelector('[data-companion-objective-drawer="true"]')).toBeNull();
    expect(root.querySelector(".objectives-commodore-composer-input")).toBe(composer);

    // Re-open Goals via rail chip to inspect reviewObj retrospective & evidence sections in shared sheet.
    act(() => {
      const goalsChip = Array.from(root.querySelectorAll<HTMLButtonElement>(".context-rail-chip.is-extra")).find(
        (btn) => btn.textContent?.includes("Goals") || btn.textContent?.includes("목표"),
      );
      goalsChip?.click();
    });
    await flushUi(40);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-item="obj-review-full"]')?.click();
    });
    await flushUi(60);
    expect(root.querySelector('[data-command-board-sheet="obj-review-full"]')).not.toBeNull();
    expect(root.querySelector('[data-sheet-section="followup"]')?.textContent).toContain("Clean modular diff");
    expect(root.querySelector('[data-sheet-section="evidence"]')?.textContent).toContain("Verification Report");
    expect(startCalls).toHaveLength(0);
    expect(completeCalls).toHaveLength(0);
    expect(extendCalls).toHaveLength(0);
    expect(onOpenMainWindow).not.toHaveBeenCalled();
  });

  it("supports Phase 4 background Remote/WSL SSE, searchable switcher with type badges, and openMode routing", async () => {
    const answeredApprovals: Array<Record<string, unknown>> = [];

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
      personHolds: [{
        target: "criteria", reason: "Confirm the remote checks", at: 1_700_000_022_000,
        by: { kind: "commodore", commodoreId: COMMODORE_B }, requestId: null, settled: null,
      }],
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
      onRequest: async (path) => {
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
        "commodore",
        JSON.stringify({
          op: "state",
          commodoreId: COMMODORE_B,
          view: makeCommodoreView(COMMODORE_B, "Beta Remote", THEATER_B, [remoteAsk]),
        }),
      );
      remoteConn.emitEvent(
        "objectives:objective",
        JSON.stringify({ objective: remoteProposalObj }),
      );
    });
    await flushUi(80);

    // Background Remote SSE stays active while Home is selected; dedicated top header bar is absent.
    expect(remoteConn.openStreams.size).toBeGreaterThan(0);
    expect(root.querySelector(".companion-chat-head")).toBeNull();
    expect(root.querySelectorAll(".companion-chat-actions button")).toHaveLength(0);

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

    // Console-absent recent objective strip stays absent on both home and remote commodores.
    const recent = () => root.querySelector(".companion-recent-objective");
    expect(recent()).toBeNull();
    act(() => handle?.setTarget({ open: true, commodoreId: COMMODORE_B, connectionId: "remote-lab" }));
    await flushUi(120);
    expect(recent()).toBeNull();
    act(() => handle?.setTarget({ open: true, commodoreId: COMMODORE_A, connectionId: "home" }));
    await flushUi(120);
    expect(recent()).toBeNull();

    // Resolving the remote objective elsewhere via background SSE clears its switcher objective badge.
    remoteHasProposal = false;
    act(() => {
      remoteConn.emitEvent(
        "objectives:objective",
        JSON.stringify({ objective: { ...remoteProposalObj, criteriaProposals: [], done: { at: Date.now() } } }),
      );
    });
    await flushUi(60);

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

    // Inline approval host approves directly in-place.
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-approval-approve="appr-home-1"]')?.click();
    });
    await flushUi(80);
    expect(answeredApprovals).toEqual([{ id: "appr-home-1", decision: "approve" }]);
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

    // D1/D3: Single unified error banner (no duplicate .companion-error-banner); Retry switches to turn phase
    // where the header stop button is absent while the shared Console composer stop button works.
    expect(root.querySelector('[data-companion-error-banner="true"]')).toBeNull();
    const retryBanner = root.querySelector(".objectives-commodore-retry");
    expect(retryBanner).not.toBeNull();
    act(() => {
      retryBanner?.querySelector<HTMLButtonElement>("button")?.click();
    });
    await flushUi(80);
    expect(retryCalls).toHaveLength(1);
    expect(root.querySelector(".companion-chat-head")).toBeNull();
    expect(root.querySelectorAll(".companion-chat-actions button")).toHaveLength(0);
    const composerStopBtn = root.querySelector<HTMLButtonElement>("button.fc-composer-send.is-stop");
    expect(composerStopBtn).not.toBeNull();
    act(() => {
      composerStopBtn?.click();
    });
    await flushUi(60);
    expect(stopCommodoreCalls).toHaveLength(1);

    // Open Goals via shared CommodoreContextRail chip -> inspect active objective in shared CommandBoardCardSheet.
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

    expect(root.querySelector('[data-command-board-sheet="obj-active-1"]')).not.toBeNull();
    expect(root.querySelector('[data-sheet-section="missions"]')?.textContent).toContain("Compile core");
    expect(root.querySelector('[data-sheet-section="missions"]')?.textContent).toContain("Built cleanly in 2.4s");
    expect(steerCalls).toHaveLength(0);
    expect(consultMsgCalls).toHaveLength(0);
    expect(stopObjCalls).toHaveLength(0);

    // D3: Back returns directly to chat; open Goals drawer -> "+ New goal" quick create posts to /api/v1/objectives/records and opens created goal in shared sheet.
    act(() => {
      root.querySelector<HTMLButtonElement>("[data-detail-back]")?.click();
    });
    await flushUi(30);
    expect(root.querySelector('[data-companion-objective-drawer="true"]')).toBeNull();
    act(() => {
      const goalsChip = Array.from(root.querySelectorAll<HTMLButtonElement>(".context-rail-chip.is-extra")).find(
        (btn) => btn.textContent?.includes("Goals") || btn.textContent?.includes("목표"),
      );
      goalsChip?.click();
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
    expect(root.querySelector('[data-command-board-sheet="obj-created-9"]')).not.toBeNull();
  });

  it("supports Phase 5 D2 (plan/request, brief/criteria edit, shared files) and D3 (model/effort + routines)", async () => {
    const planRequestCalls: Array<Record<string, unknown>> = [];
    const patchCalls: Array<Record<string, unknown>> = [];
    const criterionAddCalls: Array<Record<string, unknown>> = [];
    const coordinatesCalls: Array<Record<string, unknown>> = [];
    const routineToggleCalls: Array<Record<string, unknown>> = [];
    const commodoreMsgCalls: Array<Record<string, unknown>> = [];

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
        return jsonResponse({ ok: true });
      },
    });

    const bundle = createFakeScreenSlots({
      connections: [conn],
      home: conn,
      preferred: "home",
    });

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
      });
    });
    await flushUi(140);

    // D1: Commodore settings live at the left of the row above the composer (Commodore model, Commander model, Theaters). No quota row.
    expect(root.querySelector('[data-companion-model-trigger="true"]')).toBeNull();
    expect(root.querySelector(".conversation-composer-top-content")).toBeNull();
    // Picking another effort from the Commodore model chip's popover saves the Commodore coordinates.
    // The open popover follows its chip every frame, so frames must not run synchronously here.
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => window.setTimeout(() => cb(0), 16));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
    const modelChip = root.querySelector<HTMLButtonElement>('.commodore-composer-chip[data-section="commodore"]')!;
    act(() => { modelChip.click(); });
    await flushUi(30);
    const highEffort = document.querySelector<HTMLButtonElement>('.commodore-settings-popover .commodore-composer-effort [data-effort="high"]');
    expect(highEffort).not.toBeNull();
    act(() => { highEffort!.click(); });
    await flushUi(60);
    expect(coordinatesCalls).toHaveLength(1);
    expect(coordinatesCalls[0]).toMatchObject({ commodoreId: COMMODORE_A, effort: "high" });
    act(() => { document.querySelector<HTMLButtonElement>(".commodore-settings-popover .commodore-composer-panel-close")!.click(); });
    await flushUi(260);
    expect(document.querySelector(".commodore-settings-popover")).toBeNull();

    // D1: Shared ContextRailHost + CommodoreContextRail renders BOTH Goals & Routines chips without a dedicated top bar.
    expect(root.querySelector('[data-companion-routines-toggle="true"]')).toBeNull();
    expect(root.querySelector('[data-companion-objectives-toggle="true"]')).toBeNull();
    expect(root.querySelector(".companion-chat-head")).toBeNull();
    expect(root.querySelectorAll(".companion-chat-actions button")).toHaveLength(0);
    const railGoalsChip = Array.from(root.querySelectorAll<HTMLButtonElement>(".context-rail-chip.is-extra")).find(
      (btn) => btn.textContent?.includes("Goals") || btn.textContent?.includes("목표"),
    );
    expect(railGoalsChip).toBeDefined();
    const railRoutinesChip = Array.from(root.querySelectorAll<HTMLButtonElement>(".context-rail-chip.is-extra")).find(
      (btn) => btn.textContent?.includes("Routines"),
    );
    expect(railRoutinesChip).toBeDefined();
    // Keyboard activation has no outside pointerdown. Only the new owner may consume Escape and restore focus.
    act(() => { modelChip.click(); });
    expect(modelChip.getAttribute("aria-expanded")).toBe("true");
    act(() => { railRoutinesChip!.click(); });
    expect(modelChip.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector(".commodore-settings-popover:not([inert])")).toBeNull();
    act(() => {
      const close = root.querySelector<HTMLButtonElement>(".context-rail-panel-close")!;
      close.focus();
      close.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(railRoutinesChip!.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(railRoutinesChip);
    act(() => { railRoutinesChip!.click(); });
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

    // D3: Open Goals via shared CommodoreContextRail chip -> opens shared CommandBoardCardSheet with brief, criteria, and shared files.
    act(() => {
      railGoalsChip?.click();
    });
    await flushUi(60);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-item="obj-d2-1"]')?.click();
    });
    await flushUi(80);

    expect(root.querySelector('[data-command-board-sheet="obj-d2-1"]')).not.toBeNull();
    expect(root.querySelector('[data-sheet-section="brief"]')?.textContent).toContain("Initial brief");
    expect(root.querySelector('[data-sheet-section="evidence"]')?.textContent).toContain("proposal.md");
    expect(planRequestCalls).toHaveLength(0);
    expect(patchCalls).toHaveLength(0);
    expect(criterionAddCalls).toHaveLength(0);
  });

  it("keeps commenced objectives active without calling the person for Commodore work", () => {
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
      hasObjectiveAttention: false,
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

    expect(deriveObjectiveSignal([{
      ...base,
      commenced: false,
      consultations: [{ id: "c-1", question: "Need decision", at: 1_700_000_010_000, by: "commander" }],
    }])).toEqual({
      hasActiveObjective: false,
      hasObjectiveAttention: false,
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

  it("supports Phase 7 companion chat contracts (settings/quota host, @commodore switch, objective jump, and archived restore)", async () => {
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
    // A live resume replaces Beta. Back must reveal Alpha's chat in the same window.
    act(() => {
      handle?.setTarget({
        open: true,
        commodoreId: COMMODORE_A,
        connectionId: "home",
        openMode: "objectives",
        targetId: liveObj.id,
      });
    });
    await flushUi(60);
    const resumed = root.querySelector(`[data-command-board-sheet="${liveObj.id}"]`);
    expect(resumed?.textContent).toContain(liveObj.title);
    act(() => {
      resumed?.querySelector<HTMLButtonElement>("[data-detail-back]")?.click();
    });
    await flushUi(40);
    expect(root.querySelector("[data-companion-objective-drawer]")).toBeNull();
    expect(root.querySelector(".companion-chat-identity .conversation-pill-title")?.textContent).toBe("Alpha Commodore");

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
    expect(root.querySelector(`[data-command-board-sheet="${liveObj.id}"]`)).not.toBeNull();

    // D3-2: Back returns directly to chat; open Goals drawer -> Archived filter shows archived goal and restores via #3007 access API.
    act(() => {
      root.querySelector<HTMLButtonElement>("[data-detail-back]")?.click();
    });
    await flushUi(40);
    expect(root.querySelector('[data-companion-objective-drawer="true"]')).toBeNull();
    act(() => {
      handle?.setTarget({
        open: true,
        commodoreId: COMMODORE_A,
        connectionId: "home",
        openMode: "objectives",
      });
    });
    await flushUi(40);
    act(() => {
      root.querySelector<HTMLButtonElement>('[data-companion-objective-filter="archived"]')?.click();
    });
    await flushUi(80);
    const restoreBtn = root.querySelector<HTMLButtonElement>('[data-companion-objective-restore="obj-archived-1"]');
    expect(restoreBtn).not.toBeNull();
    // 보관 탭의 행은 다른 표면과 같은 상태 칩 해석기의 「보관」 톤으로 선다.
    expect(root.querySelector('[data-companion-archived-item="obj-archived-1"] [data-compact-tone="archived"]')).not.toBeNull();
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

  it("shows the one-time Desktop Companion entry/return guide on first activation, persists seen across re-enable and remount, and never exposes it on web", async () => {
    const companion = createFakeCompanionControls(false);
    const bundle = createFakeScreenSlots({ withStorage: true });
    const screenStorage = createScreenStorage({ backend: bundle.slots.shell.storage });
    cleanups.push(() => {
      document.documentElement.removeAttribute("data-modal-open");
      screenStorage.dispose();
    });
    cleanups.push(bindScreenStorageForTest(screenStorage));
    cleanups.push(bindScreenSlotsForTest(withCompanionSlot(bundle.slots, companion.controls)));

    const registry = await loadFeatureRegistry();
    const portalEntry = registry.sidebarTopEntries.find((entry) => entry.id === "the-world:portal");
    expect(portalEntry).toBeDefined();

    const settingsState = makeGlobalSettingsState({ experiments: { theWorld: true } });
    hydrateGlobalSettings(settingsState);

    // 1. Simulate enabling Companion while Settings modal is open (data-modal-open set).
    document.documentElement.setAttribute("data-modal-open", "");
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

    // Activate Companion for the first time inside Settings -> inline hint appears, sidebar popover waits for modal close.
    act(() => {
      companion.enabledSlot.set(true);
    });
    const settingsHint = host.querySelector("[data-companion-settings-entry-hint]");
    expect(settingsHint).not.toBeNull();
    expect(document.querySelector("[data-companion-entry-guide]")).toBeNull();
    expect(host.querySelector(".the-world-portal-line")?.classList.contains("is-companion-guide-open")).toBe(false);

    // Close Settings modal -> sidebar entry/return guide appears immediately and reveals the Companion chip.
    await act(async () => {
      document.documentElement.removeAttribute("data-modal-open");
      await Promise.resolve();
    });
    const guide = document.querySelector<HTMLElement>("[data-companion-entry-guide]");
    expect(guide).not.toBeNull();
    expect(host.querySelector(".the-world-portal-line")?.classList.contains("is-companion-guide-open")).toBe(true);
    expect(guide?.textContent).toContain("Fleet Console");

    // 2. Dismissing persists COMPANION_ENTRY_GUIDE_SEEN_KEY immediately to shell.storage.
    act(() => {
      guide?.querySelector<HTMLButtonElement>("[data-companion-guide-dismiss]")?.click();
    });
    expect(document.querySelector("[data-companion-entry-guide]")).toBeNull();
    expect(host.querySelector("[data-companion-settings-entry-hint]")).toBeNull();
    expect(bundle.slots.shell.storage?.get(COMPANION_ENTRY_GUIDE_SEEN_KEY)).toBe("1");

    // Re-enabling Companion does NOT show the guide again.
    act(() => {
      companion.enabledSlot.set(false);
    });
    act(() => {
      companion.enabledSlot.set(true);
    });
    expect(document.querySelector("[data-companion-entry-guide]")).toBeNull();
    expect(host.querySelector("[data-companion-settings-entry-hint]")).toBeNull();

    // Remounting with the same persisted shell.storage (simulated Desktop restart) does NOT repeat the guide.
    act(() => {
      reactRoot?.unmount();
    });
    const restartedStorage = createScreenStorage({ backend: bundle.slots.shell.storage });
    cleanups.push(() => restartedStorage.dispose());
    cleanups.push(bindScreenStorageForTest(restartedStorage));
    reactRoot = createRoot(host);
    act(() => {
      reactRoot?.render(<>{portalEntry?.render({ compact: false })}</>);
    });
    expect(document.querySelector("[data-companion-entry-guide]")).toBeNull();

    // 3. Clicking "Enter now" on a fresh first-time state enters Companion and persists seen.
    bundle.slots.shell.storage?.set(COMPANION_ENTRY_GUIDE_SEEN_KEY, null);
    const freshStorage = createScreenStorage({ backend: bundle.slots.shell.storage });
    cleanups.push(() => freshStorage.dispose());
    cleanups.push(bindScreenStorageForTest(freshStorage));
    act(() => {
      reactRoot?.render(<>{portalEntry?.render({ compact: false })}</>);
    });
    const freshGuide = document.querySelector<HTMLElement>("[data-companion-entry-guide]");
    expect(freshGuide).not.toBeNull();
    act(() => {
      freshGuide?.querySelector<HTMLButtonElement>("[data-companion-guide-enter]")?.click();
    });
    expect(companion.enterSpy).toHaveBeenCalledTimes(1);
    expect(bundle.slots.shell.storage?.get(COMPANION_ENTRY_GUIDE_SEEN_KEY)).toBe("1");
    expect(document.querySelector("[data-companion-entry-guide]")).toBeNull();

    // 4. Web / non-companion shell (companion: null) never shows the guide and never writes to storage.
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
          initialTarget: { open: true, commodoreId: COMMODORE_A, connectionId: "home", displayLabel: "Alpha" },
          initialTheme: "dark",
          initialLocale: "ko",
          platform: "darwin",
          onClose: () => undefined,
        });
      });
      cleanups.push(() => { act(() => { chatHandle?.unmount(); }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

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
        initialTarget: { open: true, commodoreId: COMMODORE_A, connectionId: "home", displayLabel: "Alpha" },
        initialTheme: "dark",
        initialLocale: "ko",
        platform: "darwin",
        onClose: () => undefined,
      });
    });
    cleanups.push(() => { act(() => { chatHandle?.unmount(); }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const beforeSwitch = resetCalls.length;

    await act(async () => {
      chatHandle?.setTarget({ open: true, commodoreId: COMMODORE_A, connectionId: "rem-m7", displayLabel: "Remote" });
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
});
