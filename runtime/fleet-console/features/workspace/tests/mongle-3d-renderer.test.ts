import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Mongle3DSpec } from "../client/components/mongle-3d-renderer.js";

type Renderer = typeof import("../client/components/mongle-3d-renderer.js");
type Call = readonly [string, ...unknown[]];

const LEGACY_GL_SIZE = 320;

interface Harness {
  readonly renderer: Renderer;
  readonly glCalls: Call[];
  readonly bitmaps: { closed: boolean }[];
  readonly dataset: Record<string, string>;
  readonly rafQueue: FrameRequestCallback[];
  flush(now: number): void;
  canvas(): { canvas: HTMLCanvasElement; draws: unknown[][] };
}

/** 브라우저 없이 렌더러의 그리기·복사·깨어남을 세도록 WebGL·OffscreenCanvas·rAF 를 기록용 가짜로 바꾼다. */
async function setup(): Promise<Harness> {
  const glCalls: Call[] = [];
  const results: Record<string, (...args: unknown[]) => unknown> = {
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getUniformLocation: (_program, name) => name,
    createShader: () => ({}),
    createProgram: () => ({}),
  };
  const gl = new Proxy({}, {
    get: (_target, prop: string) => (...args: unknown[]) => {
      glCalls.push([prop, ...args]);
      return results[prop]?.(...args);
    },
  });
  const bitmaps: { closed: boolean }[] = [];
  class FakeOffscreenCanvas {
    constructor(public width: number, public height: number) {}
    getContext() { return gl; }
    addEventListener() {}
    transferToImageBitmap() {
      const bitmap = { closed: false, close() { bitmap.closed = true; } };
      bitmaps.push(bitmap);
      return bitmap;
    }
  }
  const dataset: Record<string, string> = {};
  const rafQueue: FrameRequestCallback[] = [];
  vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
  vi.stubGlobal("window", { devicePixelRatio: 1 });
  vi.stubGlobal("document", { hidden: false, documentElement: { dataset }, addEventListener() {} });
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => rafQueue.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => { rafQueue.length = 0; });

  vi.resetModules();
  const renderer = await import("../client/components/mongle-3d-renderer.js");
  return {
    renderer,
    glCalls,
    bitmaps,
    dataset,
    rafQueue,
    flush(now) {
      for (const cb of rafQueue.splice(0)) cb(now);
    },
    canvas() {
      const draws: unknown[][] = [];
      const ctx = { clearRect() {}, drawImage: (...args: unknown[]) => draws.push(args) };
      const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
      return { canvas, draws };
    },
  };
}

const spec = (overrides: Partial<Mongle3DSpec>): Mongle3DSpec => ({
  baseId: 3,
  shape: "tteok",
  tone: "teal",
  quaker: null,
  role: "member",
  state: "running",
  activity: null,
  size: 64,
  tempo: 1,
  mini: false,
  hideBadge: false,
  staticIdle: false,
  ...overrides,
});

describe("mongle 3D renderer engine", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("한 프레임의 아바타를 아틀라스에 모아 한 번에 복사하고, 같은 모습은 한 번만 그리며 털 좌표는 예전 캔버스 기준을 지킨다", async () => {
    const h = await setup();
    const big = h.canvas();
    const twin = h.canvas();
    const small = h.canvas();
    const chat = h.canvas();
    h.renderer.mountMongle3DCanvas(big.canvas, spec({}));
    h.renderer.mountMongle3DCanvas(twin.canvas, spec({}));
    h.renderer.mountMongle3DCanvas(small.canvas, spec({ size: 20, baseId: 7 }));
    h.renderer.mountMongle3DCanvas(chat.canvas, spec({ size: 28, state: "awaiting" }));
    h.flush(1000);

    expect(h.renderer.readMongleRenderStats()).toMatchObject({ draws: 3, sharedDraws: 1, snapshots: 1, copies: 4 });
    expect(h.bitmaps).toHaveLength(1);
    expect(h.bitmaps[0]?.closed).toBe(true);
    for (const target of [big, twin, small, chat]) {
      expect(target.draws).toHaveLength(1);
      expect(target.draws[0]?.[0]).toBe(h.bitmaps[0]);
    }
    expect(twin.draws[0]).toEqual(big.draws[0]);
    expect(small.draws[0]?.slice(1, 3)).not.toEqual(big.draws[0]?.slice(1, 3));

    const viewports = h.glCalls.filter(([name]) => name === "viewport");
    const offsets = h.glCalls.filter(([name]) => name === "uniform2f");
    expect(offsets).toHaveLength(viewports.length);
    viewports.forEach(([, x, y, res], index) => {
      const [, , dx, dy] = offsets[index] ?? [];
      expect([Number(x) + Number(dx), Number(y) + Number(dy)]).toEqual([0, LEGACY_GL_SIZE - Number(res)]);
    });
  });

  it("그릴 것이 없으면 루프가 잠들고, 사양이 바뀌면 다시 깬다", async () => {
    const h = await setup();
    const mark = h.canvas();
    h.renderer.mountMongle3DCanvas(mark.canvas, spec({ state: "idle", staticIdle: true, size: 22 }));
    h.flush(1000);
    expect(h.renderer.readMongleRenderStats().draws).toBe(1);
    expect(h.rafQueue).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);

    h.renderer.updateMongle3DCanvas(mark.canvas, spec({ state: "running", staticIdle: true, size: 22 }));
    expect(h.rafQueue).toHaveLength(1);
    h.flush(1100);
    expect(h.renderer.readMongleRenderStats().draws).toBe(2);
    expect(h.rafQueue).toHaveLength(1);
  });

  it("간격을 두고 그리는 아바타만 있으면 매 프레임 깨지 않고 타이머로 쉬었다가 그린다", async () => {
    const h = await setup();
    h.dataset.stateMotion = "stepped";
    h.renderer.mountMongle3DCanvas(h.canvas().canvas, spec({}));

    const frameMs = 1000 / 120;
    for (let frame = 0; frame < 120; frame += 1) {
      vi.advanceTimersByTime(frameMs);
      h.flush(1000 + frame * frameMs);
    }

    const stats = h.renderer.readMongleRenderStats();
    expect(stats.draws).toBeGreaterThanOrEqual(9);
    expect(stats.draws).toBeLessThanOrEqual(11);
    expect(stats.frames).toBeLessThanOrEqual(stats.draws * 3);
    expect(stats.timerWakes).toBeGreaterThanOrEqual(stats.draws - 1);
  });
});
