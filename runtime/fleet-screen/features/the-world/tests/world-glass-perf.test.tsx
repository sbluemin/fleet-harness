// @vitest-environment jsdom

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
  it("G1: keeps hidden chat panel log DOM unmounted when closed, retains during close transition, and preserves draft", () => {
    vi.useFakeTimers();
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

    // Resting state (chatActive = false): hidden panel log mounts 0 rows.
    expect(host.querySelectorAll(".the-world-chat-entries .the-world-chat-row")).toHaveLength(0);

    // Opening chat mounts all entries synchronously on frame 0.
    act(() => { activateChat(); });
    expect(host.querySelectorAll(".the-world-chat-entries .the-world-chat-row")).toHaveLength(12);

    // Type a draft into the composer so we verify close/reopen preserves it.
    const input = host.querySelector<HTMLInputElement>(".the-world-chat-input")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "hold course");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input.value).toBe("hold course");

    // Closing chat retains log entries throughout the 220ms closing transition...
    act(() => { deactivateChat(); });
    act(() => { vi.advanceTimersByTime(200); });
    expect(host.querySelectorAll(".the-world-chat-entries .the-world-chat-row")).toHaveLength(12);

    // ...and unmounts them once the closing transition completes while preserving the composer draft.
    act(() => { vi.advanceTimersByTime(100); });
    expect(host.querySelectorAll(".the-world-chat-entries .the-world-chat-row")).toHaveLength(0);
    expect(host.querySelector<HTMLInputElement>(".the-world-chat-input")!.value).toBe("hold course");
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
});
