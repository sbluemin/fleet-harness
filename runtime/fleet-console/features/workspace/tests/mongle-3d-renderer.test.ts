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
  placement: "live",
  ...overrides,
});

describe("mongle 3D renderer engine", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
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
    h.renderer.mountMongle3DCanvas(mark.canvas, spec({ state: "idle", placement: "transcript", size: 22 }));
    h.flush(1000);
    expect(h.renderer.readMongleRenderStats().draws).toBe(1);
    expect(h.rafQueue).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);

    h.renderer.updateMongle3DCanvas(mark.canvas, spec({ state: "running", placement: "transcript", size: 22 }));
    expect(h.rafQueue).toHaveLength(1);
    h.flush(1100);
    expect(h.renderer.readMongleRenderStats().draws).toBe(2);
    expect(h.rafQueue).toHaveLength(1);
  });

  it("가벼운 모션에서는 작업 중·호출 아바타를 초당 30번, 살아 있는 자리의 대기 아바타를 초당 10번 그리고 대화 표식은 세운 채 매 프레임 깨지 않는다", async () => {
    const h = await setup();
    h.dataset.stateMotion = "stepped";
    const working = h.canvas();
    const calling = h.canvas();
    const sidebarIdle = h.canvas();
    const transcriptIdle = h.canvas();
    const transcriptDone = h.canvas();
    h.renderer.mountMongle3DCanvas(working.canvas, spec({ activity: "edit" }));
    h.renderer.mountMongle3DCanvas(calling.canvas, spec({ state: "decision", baseId: 9, placement: "transcript", size: 22 }));
    h.renderer.mountMongle3DCanvas(sidebarIdle.canvas, spec({ state: "idle", baseId: 5, size: 20 }));
    h.renderer.mountMongle3DCanvas(transcriptIdle.canvas, spec({ state: "idle", baseId: 5, placement: "transcript", size: 22 }));
    h.renderer.mountMongle3DCanvas(transcriptDone.canvas, spec({ state: "done", baseId: 2, placement: "transcript", size: 22 }));

    // 가짜 타이머 시계가 소수 ms 를 반올림해 프레임 시각과 어긋나지 않도록 정수 프레임(8ms, 125Hz)으로 1초를 돈다.
    const frameMs = 8;
    vi.advanceTimersByTime(1000);
    for (let frame = 0; frame < 125; frame += 1) {
      // 타이머는 프레임 사이에 울린다 — 이번 프레임을 그린 뒤 다음 프레임까지 시계를 민다.
      h.flush(performance.now());
      vi.advanceTimersByTime(frameMs);
    }

    for (const target of [working, calling]) {
      expect(target.draws.length).toBeGreaterThanOrEqual(29);
      expect(target.draws.length).toBeLessThanOrEqual(32);
    }
    expect(sidebarIdle.draws.length).toBeGreaterThanOrEqual(9);
    expect(sidebarIdle.draws.length).toBeLessThanOrEqual(11);
    expect(transcriptIdle.draws).toHaveLength(1);
    expect(transcriptDone.draws).toHaveLength(1);
    const stats = h.renderer.readMongleRenderStats();
    expect(stats.copiesFrozen).toBe(2);
    // 30fps 아바타는 그릴 때마다 타이머 한 번과 rAF 한두 번으로 깬다 — 매 프레임 깨면 125번이다.
    expect(stats.frames).toBeLessThanOrEqual(70);
  });
});
