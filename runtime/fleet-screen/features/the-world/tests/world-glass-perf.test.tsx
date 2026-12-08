// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRef } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindScreenSlotsForTest, bindTestStorage, createFakeScreenSlots } from "../../../core/client/src/runtime/fake-slots.js";
import type { TheWorldClientDeps } from "../client/deps.js";
import type { WorldActorSpec, WorldChatFeedEntry } from "../shared/world-types.js";
import {
  activateChat,
  deactivateChat,
  exitTheWorld,
} from "../client/world-store.js";
import { WorldChatLog } from "../client/surfaces/world-chat-log.js";
import { WorldFlightRingGuide } from "../client/surfaces/world-hud.js";
import { WorldLabelsOverlay, type WorldLabelsOverlayHandle } from "../client/surfaces/world-labels-overlay.js";
import type { WorldActorLabelMeta, WorldFrameOverlayPositions } from "../client/engine/world-runtime.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let mountNode: HTMLDivElement | null = null;
const cleanups: Array<() => void> = [];

afterEach(() => {
  act(() => { root?.unmount(); });
  mountNode?.remove();
  root = null;
  mountNode = null;
  deactivateChat();
  exitTheWorld({ immediate: true });
  while (cleanups.length > 0) cleanups.pop()?.();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SAMPLE_ACTOR: WorldActorSpec = {
  id: "commodore:cmd-1",
  role: "commodore",
  name: "Admiral Alpha",
  subtitle: "Harbor",
  zoneId: "village:cmd-1",
  homeX: 10,
  homeZ: 10,
  baseId: 1,
  shape: "bang",
  tone: "amber",
  quaker: null,
  hat: null,
  state: "idle",
  activity: null,
  needsAttention: false,
  commodoreId: "cmd-1",
  summaryLines: [],
};

function makeChatFeed(count: number): readonly WorldChatFeedEntry[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `msg-${idx}`,
    at: 1_700_000_000_000 + idx * 1000,
    channel: "chat",
    kind: "speech",
    actorId: SAMPLE_ACTOR.id,
    actorName: SAMPLE_ACTOR.name,
    actorRole: "commodore",
    actorTone: "amber",
    text: `Status report #${idx}`,
  }));
}

function createStubDeps(feed: readonly WorldChatFeedEntry[]): TheWorldClientDeps {
  return {
    commodore: { language: () => "en" },
    isReducedMotion: () => true,
    openApprovals: vi.fn(),
    openCommodoreInConsole: vi.fn(),
    openObjectiveInConsole: vi.fn(),
    sendMessageToCommodore: vi.fn(async () => ({ ok: true })),
    sendMessageToObjective: vi.fn(async () => ({ ok: true })),
    renderChatMarkdown: (entry: WorldChatFeedEntry) => entry.text,
    useWorldChatFeed: () => feed,
  } as unknown as TheWorldClientDeps;
}

function setupMount() {
  const testStorage = bindTestStorage();
  cleanups.push(() => testStorage.unbind());
  const fake = createFakeScreenSlots();
  cleanups.push(bindScreenSlotsForTest(fake.slots));
  mountNode = document.createElement("div");
  mountNode.className = "the-world-root";
  document.body.append(mountNode);
  root = createRoot(mountNode);
  return { mountNode, root };
}

describe("World Glass & Surface performance contracts", () => {
  it("G1: keeps chat log entries mounted across close/reopen so scrolled-up position and jump-latest state stay intact", () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
    const flushRaf = () => {
      while (rafQueue.length > 0) {
        const cb = rafQueue.shift();
        act(() => { cb?.(16); });
      }
    };

    const { mountNode: host, root: reactRoot } = setupMount();
    const feed = makeChatFeed(12);
    const deps = createStubDeps(feed);

    act(() => {
      reactRoot.render(
        <WorldChatLog
          actors={[SAMPLE_ACTOR]}
          feed={feed}
          deps={deps}
          onStatusBanner={vi.fn()}
        />,
      );
    });

    // Entries stay mounted so scrolled-up state and text selection survive close/reopen while CSS drops hidden backdrop-filter.
    expect(host.querySelectorAll(".the-world-chat-entries .the-world-chat-row")).toHaveLength(12);
    expect(host.querySelector(".the-world-chat-shell.is-active")).toBeNull();

    act(() => { activateChat(); });
    flushRaf();
    expect(host.querySelector(".the-world-chat-shell.is-active")).not.toBeNull();
    const logEl = host.querySelector<HTMLDivElement>(".the-world-chat-log")!;
    Object.defineProperty(logEl, "scrollHeight", { value: 1200, configurable: true });
    Object.defineProperty(logEl, "clientHeight", { value: 300, configurable: true });
    logEl.scrollTop = 240;
    act(() => { logEl.dispatchEvent(new Event("scroll")); });
    flushRaf();
    expect(host.querySelector(".the-world-chat-jump-latest")).not.toBeNull();

    act(() => { deactivateChat(); });
    expect(host.querySelectorAll(".the-world-chat-entries .the-world-chat-row")).toHaveLength(12);
    expect(logEl.scrollTop).toBe(240);

    act(() => { activateChat(); });
    flushRaf();
    expect(logEl.scrollTop).toBe(240);
    expect(host.querySelector(".the-world-chat-jump-latest")).not.toBeNull();
  });

  it("G2: mounts WorldFlightRingGuide hidden via data-visible='false' instead of inline opacity:0", () => {
    const { mountNode: host, root: reactRoot } = setupMount();
    const containerRef = createRef<HTMLDivElement>();
    const chevronRef = createRef<HTMLSpanElement>();
    const distRef = createRef<HTMLSpanElement>();
    const altRef = createRef<HTMLSpanElement>();

    act(() => {
      reactRoot.render(
        <WorldFlightRingGuide
          containerRef={containerRef}
          chevronRef={chevronRef}
          distRef={distRef}
          altRef={altRef}
          locale="en"
        />,
      );
    });

    const el = host.querySelector<HTMLDivElement>(".the-world-ring-guide-arrow")!;
    expect(el).not.toBeNull();
    expect(el.dataset.visible).toBe("false");
    expect(el.style.opacity).toBe("");
  });

  it("G1/G2: preserves ancestor visibility:hidden inheritance on ambient chat descendants and visible ring guide", () => {
    const { mountNode: host } = setupMount();
    const cssText = readFileSync(resolve(__dirname, "../client/the-world.css"), "utf8");
    const styleEl = document.createElement("style");
    styleEl.textContent = cssText;
    document.head.append(styleEl);
    cleanups.push(() => styleEl.remove());

    // G1: .the-world-chat-ambient-lines and interactive descendants must inherit visibility:hidden from .the-world-chat-shell.is-hidden and .is-active .the-world-chat-ambient.
    const shell = document.createElement("div");
    shell.className = "the-world-chat-shell is-ambient is-hidden";
    const ambient = document.createElement("div");
    ambient.className = "the-world-chat-ambient";
    const lines = document.createElement("div");
    lines.className = "the-world-chat-ambient-lines";
    const row = document.createElement("div");
    row.className = "the-world-chat-row";
    const avatarBtn = document.createElement("button");
    avatarBtn.className = "the-world-chat-avatar-btn";
    row.append(avatarBtn);
    lines.append(row);
    ambient.append(lines);
    shell.append(ambient);
    host.append(shell);

    expect(getComputedStyle(shell).visibility).toBe("hidden");
    expect(getComputedStyle(lines).visibility).toBe("hidden");
    expect(getComputedStyle(avatarBtn).visibility).toBe("hidden");

    // When chat panel is active (shell visible, ambient hidden), ambient lines and buttons must still inherit visibility:hidden.
    shell.className = "the-world-chat-shell is-active";
    expect(getComputedStyle(ambient).visibility).toBe("hidden");
    expect(getComputedStyle(lines).visibility).toBe("hidden");
    expect(getComputedStyle(avatarBtn).visibility).toBe("hidden");

    // When ambient is visible and .is-faded toggles, .is-faded hides lines and removing .is-faded restores visibility immediately.
    shell.className = "the-world-chat-shell is-ambient";
    expect(getComputedStyle(lines).visibility).toBe("visible");
    lines.classList.add("is-faded");
    expect(getComputedStyle(lines).visibility).toBe("hidden");
    expect(getComputedStyle(lines).transition).toContain("visibility 0s linear var(--duration-base)");
    lines.classList.remove("is-faded");
    expect(getComputedStyle(lines).visibility).toBe("visible");
    expect(getComputedStyle(lines).transition).not.toContain("visibility");

    // G2: .the-world-ring-guide-arrow[data-visible="true"] must inherit ancestor visibility:hidden and yield to photo/cinema mode hiding.
    const hiddenWrapper = document.createElement("div");
    hiddenWrapper.style.visibility = "hidden";
    const guide = document.createElement("div");
    guide.className = "the-world-ring-guide-arrow";
    guide.dataset.visible = "true";
    hiddenWrapper.append(guide);
    host.append(hiddenWrapper);

    expect(getComputedStyle(guide).visibility).toBe("hidden");

    hiddenWrapper.style.visibility = "";
    expect(getComputedStyle(guide).visibility).toBe("visible");

    host.classList.add("is-photo-mode");
    expect(getComputedStyle(guide).opacity).toBe("0");
    expect(getComputedStyle(guide).visibility).toBe("hidden");

    host.classList.remove("is-photo-mode");
    host.classList.add("is-cinema-mode");
    expect(getComputedStyle(guide).opacity).toBe("0");
    expect(getComputedStyle(guide).visibility).toBe("hidden");
  });

  it("G3: ignores mutations inside hidden chat panel wrap and coalesces ambient chat layout reads via rAF", async () => {
    const { mountNode: host, root: reactRoot } = setupMount();
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);

    const chatShell = document.createElement("div");
    chatShell.className = "the-world-chat-shell is-ambient";
    const ambient = document.createElement("div");
    ambient.className = "the-world-chat-ambient";
    const bar = document.createElement("div");
    bar.className = "the-world-chat-ambient-bar";
    ambient.append(bar);
    const panelWrap = document.createElement("div");
    panelWrap.className = "the-world-chat-panel-wrap";
    chatShell.append(ambient, panelWrap);
    host.append(chatShell);

    const rectSpy = vi.spyOn(bar, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 500, 200, 32));
    vi.spyOn(host, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1280, 800));

    const overlayMount = document.createElement("div");
    host.append(overlayMount);
    const overlayRoot = createRoot(overlayMount);
    cleanups.push(() => { act(() => { overlayRoot.unmount(); }); });

    const renderOverlay = (lifecycle: "open" | "suspended") => {
      act(() => {
        overlayRoot.render(
          <WorldLabelsOverlay
            lifecycle={lifecycle}
            cameraMode="follow"
            interactionMode="closed"
            anyModalOpen={false}
            photoMode={false}
            cinemaMode={false}
            sittingAtCampfire={false}
            playerLabelRevealed={false}
            villages={[]}
            labelMetas={[]}
            hoveredDistrict={null}
            selectedDistrictId={null}
            dragTargetVillageId={null}
            totalUrgentCount={0}
            locale="en"
            onOpenAdmiralCustomizer={vi.fn()}
            onVillageSignPointerDown={vi.fn()}
            onVillageSignClick={vi.fn()}
            onOpenWarRoom={vi.fn()}
            onSitAtCampfire={vi.fn()}
            onOpenQuestBoard={vi.fn()}
            onInteractActor={vi.fn()}
          />,
        );
      });
    };

    renderOverlay("open");
    // Initial mount measures synchronously once.
    expect(rectSpy).toHaveBeenCalledTimes(1);
    rectSpy.mockClear();

    // Streaming DOM mutations inside hidden .the-world-chat-panel-wrap must not trigger layout reads.
    for (let i = 0; i < 5; i += 1) {
      const row = document.createElement("div");
      row.textContent = `stream-${i}`;
      panelWrap.append(row);
    }
    await Promise.resolve();
    expect(rectSpy).toHaveBeenCalledTimes(0);
    expect(rafCallbacks).toHaveLength(0);

    // Burst mutations inside .the-world-chat-ambient must coalesce into a single rAF read (no sync layout thrashing).
    for (let i = 0; i < 4; i += 1) {
      const line = document.createElement("div");
      ambient.append(line);
    }
    await Promise.resolve();
    expect(rectSpy).toHaveBeenCalledTimes(0);
    expect(rafCallbacks).toHaveLength(1);
    act(() => { rafCallbacks.shift()?.(16); });
    expect(rectSpy).toHaveBeenCalledTimes(1);

    // Suspended world disconnects ambient chat observer completely.
    rectSpy.mockClear();
    renderOverlay("suspended");
    ambient.append(document.createElement("div"));
    await Promise.resolve();
    expect(rafCallbacks).toHaveLength(0);
    expect(rectSpy).toHaveBeenCalledTimes(0);
    void reactRoot;
  });

  it("G5: keeps visibility:hidden on off-screen anchors while clearing transform and flagging data-anchor-hidden", () => {
    const { mountNode: host, root: reactRoot } = setupMount();
    const overlayRef = createRef<WorldLabelsOverlayHandle>();
    const meta: WorldActorLabelMeta = {
      actorId: SAMPLE_ACTOR.id,
      name: SAMPLE_ACTOR.name,
      role: "commodore",
      tone: "amber",
      quaker: null,
      speech: "",
      state: "running",
      isNearPlayer: false,
      isSelected: false,
      needsAttention: false,
    };

    act(() => {
      reactRoot.render(
        <WorldLabelsOverlay
          ref={overlayRef}
          lifecycle="open"
          cameraMode="follow"
          interactionMode="closed"
          anyModalOpen={false}
          photoMode={false}
          cinemaMode={false}
          sittingAtCampfire={false}
          playerLabelRevealed={false}
          villages={[]}
          labelMetas={[meta]}
          hoveredDistrict={null}
          selectedDistrictId={null}
          dragTargetVillageId={null}
          totalUrgentCount={0}
          locale="en"
          onOpenAdmiralCustomizer={vi.fn()}
          onVillageSignPointerDown={vi.fn()}
          onVillageSignClick={vi.fn()}
          onOpenWarRoom={vi.fn()}
          onSitAtCampfire={vi.fn()}
          onOpenQuestBoard={vi.fn()}
          onInteractActor={vi.fn()}
        />,
      );
    });

    const anchor = Array.from(host.querySelectorAll<HTMLDivElement>(".the-world-actor-anchor")).find(
      (el) => el.textContent?.includes(SAMPLE_ACTOR.name),
    )!;
    expect(anchor).not.toBeUndefined();
    // Newly mounted anchor keeps visibility:hidden (preserving animations/transitions) while dropping layers via data-anchor-hidden.
    expect(anchor.style.display).toBe("");
    expect(anchor.style.visibility).toBe("hidden");
    expect(anchor.dataset.anchorHidden).toBe("true");

    const hiddenPoint = { x: 0, y: 0, visible: false };
    const baseFrame: WorldFrameOverlayPositions = {
      actors: [
        {
          actorId: SAMPLE_ACTOR.id,
          x: 640,
          y: 400,
          hitX: 640,
          hitY: 400,
          hitRadius: 24,
          distance: 5,
          playerDist: 5,
          visible: true,
          isDistant: false,
          opacity: 1,
          scale: 1,
        },
      ],
      actorCount: 1,
      player: hiddenPoint,
      playerWorldX: 0,
      playerWorldZ: 0,
      playerYaw: 0,
      nearActorDist: 5,
      brookEdgeDist: 50,
      villages: [],
      villageCount: 0,
      hoveredDistrict: hiddenPoint,
      hoveredTrophyStatue: hiddenPoint,
      noticeBoard: hiddenPoint,
      guildHall: hiddenPoint,
      roundtable: hiddenPoint,
      campfireBench: hiddenPoint,
      ringGuide: { visible: false, xPx: 0, yPx: 0, xPct: 0, yPct: 0, angleRad: 0, distM: 0, deltaY: 0 },
    };

    act(() => { overlayRef.current?.applyFramePositions(baseFrame); });
    expect(anchor.style.visibility).toBe("visible");
    expect(anchor.dataset.anchorHidden).toBeUndefined();
    expect(anchor.style.transform).toContain("translate3d(");

    act(() => {
      overlayRef.current?.applyFramePositions({
        ...baseFrame,
        actors: [{ ...baseFrame.actors[0]!, visible: false }],
      });
    });
    expect(anchor.style.display).toBe("");
    expect(anchor.style.visibility).toBe("hidden");
    expect(anchor.dataset.anchorHidden).toBe("true");
    expect(anchor.style.transform).toBe("");
  });
});
