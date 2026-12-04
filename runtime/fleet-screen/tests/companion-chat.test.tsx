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

import {
  mountCompanionChat,
  type CompanionChatHandle,
} from "../core/client/src/app/companion-chat.js";
import {
  createFakeScreenSlots,
  createFakeServerConnection,
  type FakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
import { hasScreenStorage } from "../core/client/src/runtime/screen-runtime.js";
import { fillCommodoreComposerDraft } from "../features/commodore/client/commodore-inbox-section.js";
import type { TheWorldCoreDeps } from "../features/the-world/client/deps.js";
import { PortalDockEntry } from "../features/the-world/client/surfaces/portal-dock-entry.js";
import { exitTheWorld, getWorldStoreSnapshot } from "../features/the-world/client/world-store.js";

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
});

describe("PortalDockEntry Desktop Companion hover entry chip", () => {
  let host: HTMLDivElement;
  let reactRoot: Root | null = null;

  beforeEach(() => {
    exitTheWorld({ reducedMotion: true });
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
    exitTheWorld({ reducedMotion: true });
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
  });
});
