import { describe, expect, it } from "vitest";
import { PRESENCE_TIMINGS } from "@fleet-console/protocol/foundation/presence/contract";
import {
  clientToNormalizedPoint,
  createPresencePointerController,
  normalizedPointToClient,
  type PresenceClickOutbound,
  type PresenceCursorOutbound,
} from "../connection/presence-pointer.js";

// ---------------------------------------------------------------------------
// Minimal deterministic DOM & clock harness (Node Vitest environment)
// ---------------------------------------------------------------------------

interface FakeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

class FakeElement {
  readonly tagName: string;
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  parentElement: FakeElement | null = null;
  isConnected = true;
  isContentEditable = false;
  textContent = "";
  rect: FakeRect = { left: 0, top: 0, width: 100, height: 100 };
  overflow = "visible";

  constructor(tagName = "DIV", rect?: FakeRect) {
    this.tagName = tagName.toUpperCase();
    if (rect) this.rect = rect;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  appendChild(child: FakeElement): FakeElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  remove(): void {
    this.isConnected = false;
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  contains(other: unknown): boolean {
    let cur = other as FakeElement | null | undefined;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  getBoundingClientRect() {
    return {
      left: this.rect.left,
      top: this.rect.top,
      width: this.rect.width,
      height: this.rect.height,
      right: this.rect.left + this.rect.width,
      bottom: this.rect.top + this.rect.height,
      x: this.rect.left,
      y: this.rect.top,
      toJSON: () => ({}),
    };
  }

  addEventListener(type: string, cb: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(cb);
  }

  removeEventListener(type: string, cb: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(cb);
  }

  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const cb of [...set]) cb(ev);
  }
}

function createHarness(options: { reducedMotion?: boolean } = {}) {
  let nowMs = 0;
  let nextTimerId = 1;
  let nextFrameId = 1;
  const timers = new Map<number, { at: number; cb: () => void }>();
  const frames = new Map<number, (ts: number) => void>();
  let totalFramesScheduled = 0;
  let hitElement: FakeElement | null = null;
  let hitElements: FakeElement[] | null = null;
  let hidden = false;
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const body = new FakeElement("BODY", { left: 0, top: 0, width: 1280, height: 800 });

  const fakeDoc = {
    body,
    get hidden() {
      return hidden;
    },
    createElement(tag: string) {
      return new FakeElement(tag);
    },
    createElementNS(_ns: string, tag: string) {
      return new FakeElement(tag);
    },
    elementFromPoint(_x: number, _y: number) {
      return hitElement;
    },
    elementsFromPoint(_x: number, _y: number) {
      return hitElements ?? (hitElement ? [hitElement] : []);
    },
    addEventListener(type: string, cb: (ev: unknown) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener(type: string, cb: (ev: unknown) => void) {
      docListeners.get(type)?.delete(cb);
    },
  };

  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle(el: FakeElement) {
      return { overflow: el.overflow, overflowX: el.overflow, overflowY: el.overflow };
    },
    addEventListener(type: string, cb: (ev: unknown) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener(type: string, cb: (ev: unknown) => void) {
      winListeners.get(type)?.delete(cb);
    },
  };

  const emittedCursors: PresenceCursorOutbound[] = [];
  const emittedClicks: PresenceClickOutbound[] = [];
  let reducedMotion = options.reducedMotion ?? false;

  const controller = createPresencePointerController({
    window: fakeWin as unknown as Window,
    document: fakeDoc as unknown as Document,
    overlayParent: body as unknown as Element,
    getDeviceLabel: (id) => `Device ${id}`,
    onEmitCursor: (p) => emittedCursors.push(p),
    onEmitClick: (p) => emittedClicks.push(p),
    now: () => nowMs,
    setTimeout: (cb, ms) => {
      const id = nextTimerId++;
      timers.set(id, { at: nowMs + ms, cb });
      return id as unknown as ReturnType<typeof globalThis.setTimeout>;
    },
    clearTimeout: (id) => {
      timers.delete(id as unknown as number);
    },
    requestAnimationFrame: (cb) => {
      const id = nextFrameId++;
      totalFramesScheduled += 1;
      frames.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id) => {
      frames.delete(id);
    },
    prefersReducedMotion: () => reducedMotion,
  });

  function advanceBy(ms: number): void {
    const target = nowMs + ms;
    while (true) {
      let earliestId: number | null = null;
      let earliestAt = Infinity;
      for (const [id, t] of timers) {
        if (t.at <= target && t.at < earliestAt) {
          earliestAt = t.at;
          earliestId = id;
        }
      }
      if (earliestId === null) break;
      const entry = timers.get(earliestId)!;
      timers.delete(earliestId);
      nowMs = entry.at;
      entry.cb();
    }
    nowMs = target;
  }

  function flushFrames(stepMs = 16, maxFrames = 60): number {
    let ran = 0;
    while (frames.size > 0 && ran < maxFrames) {
      const batch = [...frames.entries()];
      frames.clear();
      nowMs += stepMs;
      for (const [, cb] of batch) {
        cb(nowMs);
        ran += 1;
      }
    }
    return ran;
  }

  function setHidden(next: boolean): void {
    hidden = next;
    for (const cb of [...(docListeners.get("visibilitychange") ?? [])]) cb({});
  }

  function getOverlay(): FakeElement | null {
    return body.children.find((c) => c.getAttribute("data-presence-overlay") === "true") ?? null;
  }

  return {
    body,
    controller,
    emittedCursors,
    emittedClicks,
    timers,
    frames,
    winListeners,
    docListeners,
    setNow: (ms: number) => { nowMs = ms; },
    setHit: (el: FakeElement | null) => { hitElement = el; hitElements = null; },
    setHitStack: (els: FakeElement[]) => { hitElement = els[0] ?? null; hitElements = els; },
    setReducedMotion: (v: boolean) => { reducedMotion = v; },
    setHidden,
    advanceBy,
    flushFrames,
    getOverlay,
    getTotalFramesScheduled: () => totalFramesScheduled,
    resetTotalFramesScheduled: () => { totalFramesScheduled = 0; },
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("presence-pointer coordinate mapping", () => {
  it("converts CSS px to [0,1] u,v and back without clamping", () => {
    const rect = { left: 100, top: 50, width: 300, height: 100 };
    expect(clientToNormalizedPoint(226, 118, rect)).toEqual({ u: 0.42, v: 0.68 });
    expect(normalizedPointToClient({ u: 0.42, v: 0.68 }, rect)).toEqual({ x: 226, y: 118 });
    expect(clientToNormalizedPoint(99, 100, rect)).toBeNull();
    expect(clientToNormalizedPoint(401, 100, rect)).toBeNull();
    expect(clientToNormalizedPoint(150, 100, { left: 0, top: 0, width: 0, height: 100 })).toBeNull();
    expect(normalizedPointToClient({ u: 1.01, v: 0.5 }, rect)).toBeNull();
  });
});

describe("presence-pointer controller", () => {
  it("attaches no global pointer listeners and refuses disallowed or activity-only pairs", () => {
    const h = createHarness();
    expect(h.winListeners.get("pointermove")?.size ?? 0).toBe(0);
    expect(h.docListeners.get("pointermove")?.size ?? 0).toBe(0);

    const reviewEl = new FakeElement("DIV", { left: 0, top: 0, width: 200, height: 80 });
    h.body.appendChild(reviewEl);
    h.controller.setAudienceTargets(["review:r1", "mailbox:m1", "board:b1"]);
    const u1 = h.controller.registerAnchor({ surface: "flow", target: "review:r1", anchor: "card:c1", element: reviewEl as unknown as Element });
    const u2 = h.controller.registerAnchor({ surface: "world", target: "mailbox:m1", anchor: "signpost:s1", element: reviewEl as unknown as Element });
    const u3 = h.controller.registerAnchor({ surface: "flow", target: "board:b1", anchor: "section:s1", element: reviewEl as unknown as Element });

    expect(h.controller.getStats().registeredAnchors).toBe(0);
    expect(h.controller.getStats().outgoingListeners).toBe(0);
    u1(); u2(); u3();
    h.controller.destroy();
  });

  it("buffers raw pointermove without layout reads, flushes latest at ~84ms, replaces with hidden on leave, and throttles real click to 250ms", () => {
    const h = createHarness();
    const card = new FakeElement("DIV", { left: 100, top: 50, width: 300, height: 100 });
    let rectReads = 0;
    const origGetRect = card.getBoundingClientRect.bind(card);
    card.getBoundingClientRect = () => {
      rectReads += 1;
      return origGetRect();
    };
    h.body.appendChild(card);
    h.setHit(card);

    const unregister = h.controller.registerAnchor({
      surface: "flow",
      target: "board:b1",
      anchor: "card:c1",
      element: card as unknown as Element,
    });
    h.controller.setLocalTarget("board:b1");

    // No audience yet: no listeners attached, nothing emitted.
    expect(h.controller.getStats().outgoingListeners).toBe(0);
    card.dispatch("pointermove", { clientX: 226, clientY: 118 });
    card.dispatch("click", { clientX: 226, clientY: 118 });
    expect(h.emittedCursors).toHaveLength(0);
    expect(h.emittedClicks).toHaveLength(0);

    // Enable audience: 12 rapid pointermoves do ZERO layout reads and emit ZERO bursts.
    h.controller.setAudienceTargets(["board:b1"]);
    expect(h.controller.getStats().outgoingListeners).toBe(1);
    for (let i = 0; i < 12; i += 1) {
      card.dispatch("pointermove", { clientX: 110 + i * 10, clientY: 118 });
    }
    expect(rectReads).toBe(0);
    expect(h.emittedCursors).toHaveLength(0);

    // After ~84ms, ONLY the latest move is checked and emitted without `seq`.
    h.advanceBy(84);
    expect(rectReads).toBe(1);
    expect(h.emittedCursors).toHaveLength(1);
    expect(h.emittedCursors[0]).toEqual({
      surface: "flow",
      target: "board:b1",
      anchor: "card:c1",
      point: { u: (220 - 100) / 300, v: 0.68 },
      visible: true,
    });
    expect("seq" in h.emittedCursors[0]!).toBe(false);

    // pointerdown is ignored; real click emits without `seq` and enforces 250ms spacing.
    card.dispatch("pointerdown", { clientX: 226, clientY: 118 });
    expect(h.emittedClicks).toHaveLength(0);
    card.dispatch("click", { clientX: 226, clientY: 118 });
    card.dispatch("click", { clientX: 226, clientY: 118 });
    expect(h.emittedClicks).toHaveLength(1);
    expect(h.emittedClicks[0]).toEqual({
      surface: "flow",
      target: "board:b1",
      anchor: "card:c1",
      point: { u: 0.42, v: 0.68 },
    });
    expect("seq" in h.emittedClicks[0]!).toBe(false);
    h.advanceBy(250);
    card.dispatch("click", { clientX: 226, clientY: 118 });
    expect(h.emittedClicks).toHaveLength(2);

    // pointerleave replaces a pending move with visible: false.
    card.dispatch("pointermove", { clientX: 250, clientY: 118 });
    card.dispatch("pointerleave");
    h.advanceBy(84);
    expect(h.emittedCursors).toHaveLength(2);
    expect(h.emittedCursors[1]).toEqual({ surface: "flow", target: "board:b1", visible: false });

    // Disable audience: listeners detach immediately.
    h.controller.setAudienceTargets([]);
    expect(h.controller.getStats().outgoingListeners).toBe(0);

    unregister();
    h.controller.destroy();
  });

  it("blocks inbound cursor and click when localTarget is null and clears residuals on occlusion or epoch switch", () => {
    const h = createHarness();
    const view = new FakeElement("DIV", { left: 0, top: 0, width: 300, height: 200 });
    const popup = new FakeElement("DIV", { left: 0, top: 0, width: 300, height: 200 });
    h.body.appendChild(view);
    h.body.appendChild(popup);
    h.setHit(view);

    h.controller.registerAnchor({ surface: "browser", target: "tab:t1:0", anchor: "viewport", element: view as unknown as Element });

    // localTarget === null blocks inbound cursor and click.
    expect(h.controller.applyCursor({ v: 1, deviceId: "d1", seq: 1, surface: "browser", target: "tab:t1:0", anchor: "viewport", point: { u: 0.5, v: 0.5 }, visible: true })).toBe(false);
    expect(h.controller.applyClick({ v: 1, deviceId: "d1", seq: 2, surface: "browser", target: "tab:t1:0", anchor: "viewport", point: { u: 0.5, v: 0.5 } })).toBe(false);

    // Active target displays cursor; occlusion clears existing residual cursor immediately.
    h.controller.setLocalTarget("tab:t1:0");
    expect(h.controller.applyCursor({ v: 1, deviceId: "d1", seq: 3, surface: "browser", target: "tab:t1:0", anchor: "viewport", point: { u: 0.5, v: 0.5 }, visible: true })).toBe(true);
    expect(h.controller.getStats().activeCursors).toBe(1);
    h.setHit(popup);
    expect(h.controller.applyCursor({ v: 1, deviceId: "d1", seq: 4, surface: "browser", target: "tab:t1:0", anchor: "viewport", point: { u: 0.5, v: 0.5 }, visible: true })).toBe(false);
    expect(h.controller.getStats().activeCursors).toBe(0);

    // Restore and verify pageEpoch transition (tab:t1:0 -> tab:t1:1) clears residual immediately.
    h.setHit(view);
    expect(h.controller.applyCursor({ v: 1, deviceId: "d1", seq: 5, surface: "browser", target: "tab:t1:0", anchor: "viewport", point: { u: 0.5, v: 0.5 }, visible: true })).toBe(true);
    h.controller.setLocalTarget("tab:t1:1");
    expect(h.controller.getStats().activeCursors).toBe(0);
    h.controller.destroy();
  });

  it("drops both cursor and click when occluded, inside input, clipped, out-of-bounds, uncertain, or ambiguous", () => {
    const h = createHarness();
    const scrollBox = new FakeElement("DIV", { left: 0, top: 0, width: 200, height: 200 });
    scrollBox.overflow = "auto";
    const card = new FakeElement("DIV", { left: 50, top: 50, width: 300, height: 100 });
    const input = new FakeElement("INPUT", { left: 60, top: 60, width: 80, height: 24 });
    const popup = new FakeElement("DIV", { left: 0, top: 0, width: 400, height: 400 });
    scrollBox.appendChild(card);
    card.appendChild(input);
    h.body.appendChild(scrollBox);
    h.body.appendChild(popup);

    h.controller.setLocalTarget("board:b1");
    h.controller.registerAnchor({ surface: "flow", target: "board:b1", anchor: "card:c1", element: card as unknown as Element });

    // Occluded by popup menu
    h.setHit(popup);
    expect(h.controller.applyCursor({ v: 1, deviceId: "d1", seq: 1, surface: "flow", target: "board:b1", anchor: "card:c1", point: { u: 0.2, v: 0.2 }, visible: true })).toBe(false);
    expect(h.controller.applyClick({ v: 1, deviceId: "d1", seq: 2, surface: "flow", target: "board:b1", anchor: "card:c1", point: { u: 0.2, v: 0.2 } })).toBe(false);

    // Inside INPUT control
    h.setHit(input);
    expect(h.controller.applyCursor({ v: 1, deviceId: "d1", seq: 3, surface: "flow", target: "board:b1", anchor: "card:c1", point: { u: 0.2, v: 0.2 }, visible: true })).toBe(false);
    expect(h.controller.applyClick({ v: 1, deviceId: "d1", seq: 4, surface: "flow", target: "board:b1", anchor: "card:c1", point: { u: 0.2, v: 0.2 } })).toBe(false);

    // Clipped outside scroll container (x = 50 + 0.9 * 300 = 320 > 200)
    h.setHit(card);
    expect(h.controller.applyCursor({ v: 1, deviceId: "d1", seq: 5, surface: "flow", target: "board:b1", anchor: "card:c1", point: { u: 0.9, v: 0.5 }, visible: true })).toBe(false);
    expect(h.controller.applyClick({ v: 1, deviceId: "d1", seq: 6, surface: "flow", target: "board:b1", anchor: "card:c1", point: { u: 0.9, v: 0.5 } })).toBe(false);

    // Uncertain (elementFromPoint returns null)
    h.setHit(null);
    expect(h.controller.applyCursor({ v: 1, deviceId: "d1", seq: 7, surface: "flow", target: "board:b1", anchor: "card:c1", point: { u: 0.2, v: 0.2 }, visible: true })).toBe(false);
    expect(h.controller.applyClick({ v: 1, deviceId: "d1", seq: 8, surface: "flow", target: "board:b1", anchor: "card:c1", point: { u: 0.2, v: 0.2 } })).toBe(false);

    // Ambiguous duplicate registration for same (target, anchor)
    const dupCard = new FakeElement("DIV", { left: 50, top: 50, width: 100, height: 100 });
    h.body.appendChild(dupCard);
    const unregDup = h.controller.registerAnchor({ surface: "flow", target: "board:b1", anchor: "card:c1", element: dupCard as unknown as Element });
    h.setHit(card);
    expect(h.controller.applyCursor({ v: 1, deviceId: "d1", seq: 9, surface: "flow", target: "board:b1", anchor: "card:c1", point: { u: 0.2, v: 0.2 }, visible: true })).toBe(false);
    expect(h.controller.applyClick({ v: 1, deviceId: "d1", seq: 10, surface: "flow", target: "board:b1", anchor: "card:c1", point: { u: 0.2, v: 0.2 } })).toBe(false);
    unregDup();

    expect(h.controller.getStats().activeCursors).toBe(0);
    expect(h.controller.getStats().activeRipples).toBe(0);
    expect(h.controller.getStats().hasScheduledFrame).toBe(false);
    h.controller.destroy();
  });

  it("matches by target regardless of surface, interpolates only on same anchor, deduplicates clicks, and guarantees 0 idle frames", () => {
    const h = createHarness();
    const sec1 = new FakeElement("DIV", { left: 100, top: 100, width: 200, height: 100 });
    const sec2 = new FakeElement("DIV", { left: 500, top: 300, width: 200, height: 100 });
    h.body.appendChild(sec1);
    h.body.appendChild(sec2);
    h.setHit(sec1);

    h.controller.setLocalTarget("objective:o1");
    h.controller.registerAnchor({ surface: "flow", target: "objective:o1", anchor: "section:s1", element: sec1 as unknown as Element });
    h.controller.registerAnchor({ surface: "flow", target: "objective:o1", anchor: "section:s2", element: sec2 as unknown as Element });

    // Incoming cursor from a different surface name with same target matches!
    expect(h.controller.applyCursor({
      v: 1, deviceId: "w1", seq: 1, surface: "companion", target: "objective:o1", anchor: "section:s1", point: { u: 0, v: 0 }, visible: true,
    })).toBe(true);

    const overlay = h.getOverlay()!;
    expect(overlay.style.pointerEvents).toBe("none");
    expect(overlay.getAttribute("aria-hidden")).toBe("true");
    // Settled initial cursor schedules ZERO rAF frames.
    expect(h.controller.getStats().hasScheduledFrame).toBe(false);

    // Move on same anchor within 250ms triggers interpolation frames and stops at idle.
    h.advanceBy(80);
    expect(h.controller.applyCursor({
      v: 1, deviceId: "w1", seq: 2, surface: "companion", target: "objective:o1", anchor: "section:s1", point: { u: 1, v: 0 }, visible: true,
    })).toBe(true);
    expect(h.controller.getStats().hasScheduledFrame).toBe(true);
    h.flushFrames(20, 20);
    expect(h.controller.getStats().hasScheduledFrame).toBe(false);
    const cursorNode = overlay.children[0]!;
    expect(cursorNode.style.transform).toBe("translate3d(300px, 100px, 0)");

    // Anchor change jumps immediately with NO lerp frames.
    h.setHit(sec2);
    h.resetTotalFramesScheduled();
    h.advanceBy(50);
    expect(h.controller.applyCursor({
      v: 1, deviceId: "w1", seq: 3, surface: "companion", target: "objective:o1", anchor: "section:s2", point: { u: 0.5, v: 0.5 }, visible: true,
    })).toBe(true);
    expect(h.getTotalFramesScheduled()).toBe(0);
    expect(cursorNode.style.transform).toBe("translate3d(600px, 350px, 0)");

    // Click displays once; duplicate seq is dropped.
    expect(h.controller.applyClick({
      v: 1, deviceId: "w1", seq: 4, surface: "companion", target: "objective:o1", anchor: "section:s2", point: { u: 0.25, v: 0.25 },
    })).toBe(true);
    expect(h.controller.applyClick({
      v: 1, deviceId: "w1", seq: 4, surface: "companion", target: "objective:o1", anchor: "section:s2", point: { u: 0.25, v: 0.25 },
    })).toBe(false);
    expect(h.controller.getStats().activeRipples).toBe(1);
    h.flushFrames(20, 30);
    expect(h.controller.getStats().activeRipples).toBe(0);
    expect(h.controller.getStats().hasScheduledFrame).toBe(false);

    // Stale hide after 3000ms + 150ms fade leaves 0 cursors, 0 frames, 0 scroll/resize listeners.
    h.advanceBy(PRESENCE_TIMINGS.cursorStaleHideMs);
    expect(h.controller.getStats().hasScheduledFrame).toBe(true);
    h.flushFrames(25, 20);
    expect(h.controller.getStats().activeCursors).toBe(0);
    expect(h.controller.getStats().hasScheduledFrame).toBe(false);
    expect(h.controller.getStats().hasScrollResizeListeners).toBe(false);

    h.controller.destroy();
  });

  it("uses zero rAF frames in reduced motion and cleans up immediately on target switch or document hide", () => {
    const h = createHarness({ reducedMotion: true });
    const card = new FakeElement("DIV", { left: 10, top: 20, width: 200, height: 100 });
    h.body.appendChild(card);
    h.setHit(card);

    h.controller.setLocalTarget("board:b1");
    h.controller.registerAnchor({ surface: "flow", target: "board:b1", anchor: "card:c1", element: card as unknown as Element });

    h.controller.applyCursor({ v: 1, deviceId: "d1", seq: 1, surface: "flow", target: "board:b1", anchor: "card:c1", point: { u: 0.1, v: 0.1 }, visible: true });
    h.advanceBy(50);
    h.controller.applyCursor({ v: 1, deviceId: "d1", seq: 2, surface: "flow", target: "board:b1", anchor: "card:c1", point: { u: 0.8, v: 0.5 }, visible: true });
    h.controller.applyClick({ v: 1, deviceId: "d1", seq: 3, surface: "flow", target: "board:b1", anchor: "card:c1", point: { u: 0.8, v: 0.5 } });

    expect(h.getTotalFramesScheduled()).toBe(0);
    expect(h.controller.getStats().activeRipples).toBe(1);
    h.advanceBy(PRESENCE_TIMINGS.clickRippleMs);
    expect(h.controller.getStats().activeRipples).toBe(0);

    // Document hide clears immediately.
    h.setHidden(true);
    expect(h.controller.getStats().activeCursors).toBe(0);
    expect(h.controller.getStats().hasScrollResizeListeners).toBe(false);

    // Restore visible and verify target switch clears immediately.
    h.setHidden(false);
    h.controller.applyCursor({ v: 1, deviceId: "d1", seq: 1, surface: "flow", target: "board:b1", anchor: "card:c1", point: { u: 0.5, v: 0.5 }, visible: true });
    expect(h.controller.getStats().activeCursors).toBe(1);
    h.controller.setLocalTarget("board:b2");
    expect(h.controller.getStats().activeCursors).toBe(0);
    expect(h.controller.getStats().hasScheduledFrame).toBe(false);

    h.controller.destroy();
  });
});
