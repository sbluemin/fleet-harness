// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAvatarHop, type AvatarHopResult, type AvatarHopSpot } from "@fleet-console/ui/avatar-hop";

function createFakeFrames() {
  let now = 1000;
  let nextId = 1;
  const queued = new Map<number, FrameRequestCallback>();
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    const id = nextId++;
    queued.set(id, callback);
    return id;
  });
  const caf = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    queued.delete(id);
  });
  const perf = vi.spyOn(window.performance, "now").mockImplementation(() => now);
  const step = (deltaMs: number): void => {
    now += deltaMs;
    const callbacks = [...queued.values()];
    queued.clear();
    for (const callback of callbacks) callback(now);
  };
  return {
    step,
    pending: () => queued.size,
    restore: () => {
      raf.mockRestore();
      caf.mockRestore();
      perf.mockRestore();
    },
  };
}

function parseTransform(value: string): { readonly x: number; readonly y: number; readonly scale: number } {
  const move = /translate\(([-\d.e]+)px,\s*([-\d.e]+)px\)/u.exec(value);
  const scale = /scale\(([-\d.e]+)\)/u.exec(value);
  return {
    x: move ? Number(move[1]) : 0,
    y: move ? Number(move[2]) : 0,
    scale: scale ? Number(scale[1]) : 1,
  };
}

function setDocumentHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("createAvatarHop", () => {
  afterEach(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("reads moving targets each frame, scales from the foot origin, keeps last target on null, and reports arrival once", () => {
    const frames = createFakeFrames();
    const el = document.createElement("div");
    document.body.append(el);
    let target: AvatarHopSpot | null = { x: 200, y: 100, size: 80 };
    const results: AvatarHopResult[] = [];
    const hop = createAvatarHop(el, { base: { x: 0, y: 0, size: 40 } });

    hop.start({
      from: { x: 0, y: 0, size: 40 },
      to: () => target,
      reducedMotion: false,
      onDone: (result) => results.push(result),
    });

    expect(el.style.transformOrigin).toBe("50% 100%");
    expect(parseTransform(el.style.transform)).toEqual({ x: 0, y: 0, scale: 1 });

    target = { x: 300, y: 100, size: 80 };
    frames.step(220);
    const mid = parseTransform(el.style.transform);
    expect(mid.x).toBeGreaterThan(0);
    expect(mid.x).toBeLessThan(300);
    expect(mid.y).toBeLessThan(100);
    expect(mid.scale).toBeGreaterThan(1);
    expect(mid.scale).toBeLessThan(2);

    // Moving target disappears mid-flight: continue cleanly to the last known spot.
    target = null;
    frames.step(120);
    const later = parseTransform(el.style.transform);
    expect(later.x).toBeGreaterThan(mid.x);
    expect(results).toEqual([]);

    frames.step(300);
    expect(parseTransform(el.style.transform)).toEqual({ x: 300, y: 100, scale: 2 });
    expect(results).toEqual([{ outcome: "arrived", at: "to", spot: { x: 300, y: 100, size: 80 } }]);
    expect(frames.pending()).toBe(0);
    hop.dispose();
  });

  it("reverses from the visible spot, preserves from/to labels across flips, and never climbs higher", () => {
    const frames = createFakeFrames();
    const el = document.createElement("div");
    document.body.append(el);
    const events: string[] = [];
    const hop = createAvatarHop(el, { base: { x: 0, y: 0, size: 40 } });
    const home: AvatarHopSpot = { x: 0, y: 0, size: 40 };
    const dest: AvatarHopSpot = { x: 400, y: 0, size: 80 };

    hop.start({ from: home, to: dest, reducedMotion: false, onDone: (r) => events.push(`1:${r.outcome}:${r.at}`) });
    frames.step(270);
    const peak = hop.current()!;
    expect(peak.y).toBeLessThan(-50);

    let minY = peak.y;
    hop.reverse({ reducedMotion: false, onDone: (r) => events.push(`2:${r.outcome}:${r.at}`) });
    expect(hop.current()).toEqual(peak);
    expect(events).toEqual(["1:cancelled:to"]);

    frames.step(120);
    const midBack = hop.current()!;
    minY = Math.min(minY, midBack.y);
    hop.reverse({ reducedMotion: false, onDone: (r) => events.push(`3:${r.outcome}:${r.at}`) });
    expect(hop.current()).toEqual(midBack);
    expect(events).toEqual(["1:cancelled:to", "2:cancelled:from"]);

    frames.step(120);
    minY = Math.min(minY, hop.current()!.y);
    hop.reverse({ reducedMotion: false, onDone: (r) => events.push(`4:${r.outcome}:${r.at}`) });
    frames.step(1000);

    expect(minY).toBeGreaterThanOrEqual(peak.y - 0.01);
    expect(hop.current()).toEqual(home);
    expect(events).toEqual(["1:cancelled:to", "2:cancelled:from", "3:cancelled:to", "4:arrived:from"]);
    hop.dispose();
  });

  it("finishes at from immediately when reversed while waiting for a null target", () => {
    const frames = createFakeFrames();
    const el = document.createElement("div");
    document.body.append(el);
    const results: string[] = [];
    const hop = createAvatarHop(el, { base: { x: 0, y: 0, size: 40 } });
    const home: AvatarHopSpot = { x: 10, y: 20, size: 40 };

    hop.start({
      from: home,
      to: () => null,
      reducedMotion: false,
      onDone: (r) => results.push(`start:${r.outcome}:${r.at}`),
    });

    frames.step(100);
    expect(hop.current()).toEqual(home);
    expect(results).toEqual([]);

    hop.reverse({ reducedMotion: false, onDone: (r) => results.push(`rev:${r.outcome}:${r.at}`) });
    expect(hop.current()).toEqual(home);
    expect(hop.isActive()).toBe(false);
    expect(frames.pending()).toBe(0);
    expect(results).toEqual(["start:cancelled:to", "rev:arrived:from"]);
    hop.dispose();
  });

  it("reports disposed once on unmount and settles as arrived when the document hides", () => {
    const frames = createFakeFrames();
    const el = document.createElement("div");
    document.body.append(el);
    const results: AvatarHopResult[] = [];
    const hop = createAvatarHop(el, { base: { x: 0, y: 0, size: 40 } });
    const target: AvatarHopSpot = { x: 240, y: 40, size: 80 };

    hop.start({ from: { x: 0, y: 0, size: 40 }, to: target, reducedMotion: false, onDone: (r) => results.push(r) });
    frames.step(100);
    setDocumentHidden(true);
    expect(hop.current()).toEqual(target);
    expect(results).toEqual([{ outcome: "arrived", at: "to", spot: target }]);

    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    const disposedResults: AvatarHopResult[] = [];
    hop.start({ from: target, to: () => null, reducedMotion: false, onDone: (r) => disposedResults.push(r) });
    hop.dispose();
    hop.dispose();
    expect(disposedResults).toEqual([{ outcome: "disposed", at: "to", spot: target }]);
    expect(frames.pending()).toBe(0);
  });

  it("arrives immediately on reducedMotion once the target is known", () => {
    const frames = createFakeFrames();
    const el = document.createElement("div");
    document.body.append(el);
    let target: AvatarHopSpot | null = null;
    const results: AvatarHopResult[] = [];
    const hop = createAvatarHop(el, { base: { x: 0, y: 0, size: 40 } });

    hop.start({
      from: { x: 12, y: 24, size: 40 },
      to: () => target,
      reducedMotion: true,
      onDone: (result) => results.push(result),
    });

    frames.step(100);
    expect(hop.current()).toEqual({ x: 12, y: 24, size: 40 });
    expect(results).toEqual([]);

    target = { x: 180, y: 60, size: 80 };
    frames.step(16);
    expect(parseTransform(el.style.transform)).toEqual({ x: 180, y: 60, scale: 2 });
    expect(results).toEqual([{ outcome: "arrived", at: "to", spot: { x: 180, y: 60, size: 80 } }]);
    expect(frames.pending()).toBe(0);
    hop.dispose();
  });

  it("reads the updated base after arrival so start and reverse never snap to an old position", () => {
    const frames = createFakeFrames();
    const el = document.createElement("div");
    document.body.append(el);
    let base: AvatarHopSpot = { x: 100, y: 100, size: 40 };
    const hop = createAvatarHop(el, { base: () => base });

    hop.start({ from: { x: 100, y: 300, size: 40 }, to: () => base, reducedMotion: false });
    frames.step(700);
    expect(el.style.transform).toBe("");
    expect(hop.current()).toEqual({ x: 100, y: 100, size: 40 });

    // Deck moves or widens after arrival: transform is empty, so visible spot is the new base.
    base = { x: 420, y: 140, size: 40 };
    expect(hop.current()).toEqual({ x: 420, y: 140, size: 40 });

    hop.start({ to: { x: 420, y: 340, size: 40 }, kind: "fold", rest: "hold", reducedMotion: false });
    expect(parseTransform(el.style.transform)).toEqual({ x: 0, y: 0, scale: 1 });
    expect(hop.current()).toEqual({ x: 420, y: 140, size: 40 });

    // Moving base again during flight keeps the element glued relative to the live base.
    frames.step(170);
    const beforeShift = hop.current()!;
    base = { x: 520, y: 160, size: 40 };
    expect(hop.current()).toEqual({ x: beforeShift.x + 100, y: beforeShift.y + 20, size: 40 });

    hop.reverse({ to: () => base, reducedMotion: false });
    expect(parseTransform(el.style.transform).y).toBeCloseTo(beforeShift.y - 140, 2);
    frames.step(600);
    expect(hop.current()).toEqual(base);
    hop.dispose();
  });

  it("delivers completion when a new start is launched inside the previous onDone callback", () => {
    const frames = createFakeFrames();
    const el = document.createElement("div");
    document.body.append(el);
    const events: string[] = [];
    const hop = createAvatarHop(el, { base: { x: 0, y: 0, size: 40 } });

    hop.start({
      from: { x: 0, y: 0, size: 40 },
      to: { x: 200, y: 0, size: 40 },
      reducedMotion: false,
      onDone: (r) => {
        events.push(`first:${r.outcome}:${r.at}`);
        hop.start({
          to: { x: 400, y: 0, size: 40 },
          reducedMotion: false,
          onDone: (inner) => events.push(`inner:${inner.outcome}:${inner.at}`),
        });
      },
    });
    frames.step(120);
    hop.start({
      to: { x: 600, y: 0, size: 40 },
      reducedMotion: false,
      onDone: (outer) => events.push(`outer:${outer.outcome}:${outer.at}`),
    });
    frames.step(1000);
    expect(events).toEqual(["first:cancelled:to", "outer:cancelled:to", "inner:arrived:to"]);
    expect(hop.current()).toEqual({ x: 400, y: 0, size: 40 });
    hop.dispose();
  });

  it("preserves exact wall-clock behavior without maxStepMs, clamps hitches with maxStepMs, and finishes at the wall cap", () => {
    const frames = createFakeFrames();
    const elDefault = document.createElement("div");
    const elClamped = document.createElement("div");
    document.body.append(elDefault, elClamped);
    const defaultResults: AvatarHopResult[] = [];
    const clampedResults: AvatarHopResult[] = [];
    const home: AvatarHopSpot = { x: 0, y: 0, size: 40 };
    const dest: AvatarHopSpot = { x: 400, y: 0, size: 80 };

    const hopDefault = createAvatarHop(elDefault, { base: home });
    const hopClamped = createAvatarHop(elClamped, { base: home });

    // Without maxStepMs: a 500ms hitch advances the full wall-clock duration and jumps near/to arrival.
    hopDefault.start({ from: home, to: dest, durationMs: 500, reducedMotion: false, onDone: (r) => defaultResults.push(r) });
    // With maxStepMs: the same 500ms hitch advances only 34ms of flight progress.
    hopClamped.start({ from: home, to: dest, durationMs: 500, maxStepMs: 34, reducedMotion: false, onDone: (r) => clampedResults.push(r) });

    frames.step(500);
    expect(defaultResults).toEqual([{ outcome: "arrived", at: "to", spot: dest }]);
    expect(clampedResults).toEqual([]);
    const afterHitch = hopClamped.current()!;
    expect(afterHitch.x).toBeGreaterThan(0);
    expect(afterHitch.x).toBeLessThan(40);

    // Normal 16ms frames advance smoothly without skipping.
    frames.step(16);
    const nextSpot = hopClamped.current()!;
    expect(nextSpot.x).toBeGreaterThan(afterHitch.x);
    expect(nextSpot.x).toBeLessThan(80);

    // Prolonged stalls still settle cleanly at the wall-clock safety cap (duration * 2.5 = 1250ms).
    frames.step(800);
    expect(clampedResults).toEqual([{ outcome: "arrived", at: "to", spot: dest }]);
    expect(hopClamped.current()).toEqual(dest);

    hopDefault.dispose();
    hopClamped.dispose();
  });
});
