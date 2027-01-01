import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Mongle3DSpec } from "../portrait/mongle-renderer.js";

type Renderer = typeof import("../portrait/mongle-renderer.js");
interface SetupOptions {
  readonly parallelCompile?: boolean;
  readonly reducedMotion?: boolean;
  readonly onLinkStatus?: () => boolean;
  readonly isContextLost?: () => boolean;
}

interface Harness {
  readonly renderer: Renderer;
  readonly dataset: Record<string, string>;
  readonly rafQueue: FrameRequestCallback[];
  setLinkCompleted(done: boolean): void;
  setHidden(hidden: boolean): void;
  setDevicePixelRatio(dpr: number): void;
  dispatchDocumentEvent(type: string): void;
  dispatchSurfaceEvent(type: string): void;
  flush(now: number): void;
  canvas(): { canvas: HTMLCanvasElement; draws: unknown[][] };
}

/** 브라우저 없이 렌더러의 그리기·복사·깨어남을 세도록 WebGL·OffscreenCanvas·rAF 를 기록용 가짜로 바꾼다. */
async function setup(options: SetupOptions = {}): Promise<Harness> {
  const COMPLETION_STATUS_KHR = 0x91b1;
  const LINK_STATUS = 0x8b82;
  let linkCompleted = true;
  const surfaceListeners = new Map<string, ((event: Event) => void)[]>();
  const results: Record<string, (...args: unknown[]) => unknown> = {
    getShaderParameter: () => true,
    getProgramParameter: (_program, pname) => {
      if (pname === COMPLETION_STATUS_KHR) return linkCompleted;
      if (pname === LINK_STATUS) return options.onLinkStatus ? options.onLinkStatus() : true;
      return true;
    },
    getExtension: (name) => (options.parallelCompile && name === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR } : null),
    isContextLost: () => (options.isContextLost ? options.isContextLost() : false),
    getUniformLocation: (_program, name) => name,
    createShader: () => ({}),
    createProgram: () => ({}),
  };
  const gl = new Proxy({ LINK_STATUS }, {
    get: (target, prop: string) => {
      if (prop in target) return target[prop as keyof typeof target];
      return (...args: unknown[]) => results[prop]?.(...args);
    },
  });
  class FakeOffscreenCanvas {
    constructor(public width: number, public height: number) {}
    getContext() { return gl; }
    addEventListener(type: string, cb: (event: Event) => void) {
      const list = surfaceListeners.get(type) ?? [];
      list.push(cb);
      surfaceListeners.set(type, list);
    }
    transferToImageBitmap() { return { close() {} }; }
  }
  const dataset: Record<string, string> = {};
  const rafQueue: FrameRequestCallback[] = [];
  const docListeners = new Map<string, ((event: Event) => void)[]>();
  const fakeWindow = {
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: options.reducedMotion === true, addEventListener() {} }),
  };
  const fakeDocument = {
    hidden: false,
    documentElement: { dataset },
    addEventListener(type: string, cb: (event: Event) => void) {
      const list = docListeners.get(type) ?? [];
      list.push(cb);
      docListeners.set(type, list);
    },
  };
  vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
  vi.stubGlobal("window", fakeWindow);
  vi.stubGlobal("document", fakeDocument);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => rafQueue.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => { rafQueue.length = 0; });

  vi.resetModules();
  const renderer = await import("../portrait/mongle-renderer.js");
  return {
    renderer,
    dataset,
    rafQueue,
    setLinkCompleted(done) {
      linkCompleted = done;
    },
    setHidden(hidden) {
      fakeDocument.hidden = hidden;
    },
    setDevicePixelRatio(dpr) {
      fakeWindow.devicePixelRatio = dpr;
    },
    dispatchDocumentEvent(type) {
      const event = {} as Event;
      for (const cb of docListeners.get(type) ?? []) cb(event);
    },
    dispatchSurfaceEvent(type) {
      const event = { preventDefault() {} } as unknown as Event;
      for (const cb of surfaceListeners.get(type) ?? []) cb(event);
    },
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

/**
 * Chrome 같은 vsync 로 렌더 루프를 돌린다. 1ms 씩 시계를 밀며, 쉬던 컴포지터(이번 vsync 에 아직 프레임을 안 냄)에 청한 rAF 는
 * 곧바로 지난 vsync 타임스탬프로 부르고, 이미 낸 뒤라면 다음 vsync 에 부른다. `mounts` 는 [시각(ms), 할 일] 이다.
 */
function runVsync(h: Harness, hz: number, totalMs: number, mounts: readonly (readonly [number, () => void])[] = []): void {
  const period = 1000 / hz;
  let lastFrameVsync = -1;
  const pending = [...mounts];
  for (let step = 0; step < totalMs; step += 1) {
    vi.advanceTimersByTime(1);
    const wall = performance.now();
    while (pending.length > 0 && (pending[0]?.[0] ?? Infinity) <= wall) pending.shift()?.[1]();
    const vsync = Math.floor(wall / period);
    if (h.rafQueue.length > 0 && lastFrameVsync < vsync) {
      lastFrameVsync = vsync;
      h.flush(vsync * period);
    }
  }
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

  for (const hz of [120, 60]) {
    it(`가벼운 모션 ${hz}Hz 에서 그릴 것이 없는 프레임에 깨지 않는다`, async () => {
      const h = await setup();
      h.dataset.stateMotion = "stepped";
      const targets: { kind: "active" | "idle"; draws: unknown[][] }[] = [];
      const mountAt = (at: number, kind: "active" | "idle", baseId: number) => [at, () => {
        const target = h.canvas();
        targets.push({ kind, draws: target.draws });
        h.renderer.mountMongle3DCanvas(target.canvas, spec(kind === "active" ? { baseId, state: baseId % 2 ? "running" : "awaiting" } : { baseId, state: "idle", size: 20 }));
      }] as const;
      vi.advanceTimersByTime(1000);
      // 실제 화면처럼 작업 중·호출 5개가 두 묶음(약 16ms 차이)으로, 대기 4개가 세 위상으로 선다.
      const mounts = [mountAt(1003, "active", 1), mountAt(1003, "active", 2), mountAt(1003, "active", 3), mountAt(1019, "active", 4), mountAt(1019, "active", 5),
        mountAt(1003, "idle", 6), mountAt(1050, "idle", 7), mountAt(1050, "idle", 8), mountAt(1071, "idle", 9)];
      runVsync(h, hz, 1000, mounts);
      const before = h.renderer.readMongleRenderStats();
      const drawsBefore = targets.map((t) => t.draws.length);
      runVsync(h, hz, 2000);
      const after = h.renderer.readMongleRenderStats();
      const perSec = (key: keyof typeof after) => (after[key] - before[key]) / 2;
      targets.forEach((target, i) => {
        const fps = (target.draws.length - (drawsBefore[i] ?? 0)) / 2;
        if (target.kind === "active") expect(fps).toBeCloseTo(30, 0);
        else expect(fps).toBeCloseTo(10, 0);
      });
      // 고치기 전 120Hz: frames 120 · timer 0 · snapshots 70 — 묶음 사이 vsync 마다 그릴 것 없이 깼다.
      expect(perSec("frames")).toBeLessThanOrEqual(perSec("snapshots") + 1);
      // 다음 그릴 시각이 바로 다음 vsync 이면(60Hz) 타이머 없이 잇고, 두 칸 이상 떨어지면(120Hz) 그릴 때마다 타이머 한 번이다.
      expect(perSec("timerWakes")).toBeLessThanOrEqual(hz === 60 ? 1 : perSec("snapshots"));
    });
  }

  it("부드럽게 단계에서는 작은 대기 아바타와 감속·비포커스 상태에서도 60·75·120·144·165Hz 모두 초당 60장으로 그린다", async () => {
    for (const hz of [60, 75, 120, 144, 165]) {
      const h = await setup({ reducedMotion: true });
      h.dataset.motionLevel = "smooth";
      h.dataset.stateMotion = "stepped";
      const target = h.canvas();
      const unmount = h.renderer.mountMongle3DCanvas(target.canvas, spec({ baseId: 1, state: "idle", size: 24 }));
      runVsync(h, hz, 500);
      const before = target.draws.length;
      runVsync(h, hz, 1000);
      const fps = target.draws.length - before;
      expect(fps, `${hz}Hz`).toBeGreaterThanOrEqual(58);
      expect(fps, `${hz}Hz`).toBeLessThanOrEqual(62);
      unmount();
    }
  });

  it("비동기 셰이더 링크 완료 전에는 정지 아바타를 건너뛰고 완료 후 정확히 한 번 그린다", async () => {
    const h = await setup({ parallelCompile: true });
    h.setLinkCompleted(false);
    const mark = h.canvas();
    h.renderer.mountMongle3DCanvas(mark.canvas, spec({ state: "idle", placement: "transcript", size: 22 }));

    vi.advanceTimersByTime(1000);
    h.flush(performance.now());
    expect(h.renderer.readMongleRenderStats().draws).toBe(0);
    expect(mark.draws).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(1);

    h.setLinkCompleted(true);
    vi.advanceTimersByTime(40);
    h.flush(performance.now());
    expect(h.renderer.readMongleRenderStats().draws).toBe(1);
    expect(mark.draws).toHaveLength(1);
    expect(h.rafQueue).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("컨텍스트 유실 중 링크 실패해도 엔진을 영구 비활성화하지 않고 복구 시 다시 그린다", async () => {
    let contextLost = false;
    let linkCalls = 0;
    const h = await setup({
      isContextLost: () => contextLost,
      onLinkStatus: () => {
        linkCalls += 1;
        if (linkCalls === 1) {
          contextLost = true;
          return false;
        }
        return true;
      },
    });
    const mark = h.canvas();
    h.renderer.mountMongle3DCanvas(mark.canvas, spec({ state: "idle", placement: "transcript", size: 22 }));

    h.flush(1000);
    expect(h.renderer.readMongleRenderStats().draws).toBe(0);

    h.dispatchSurfaceEvent("webglcontextlost");
    contextLost = false;
    h.dispatchSurfaceEvent("webglcontextrestored");
    h.flush(1100);
    expect(h.renderer.readMongleRenderStats().draws).toBe(1);
    expect(mark.draws).toHaveLength(1);
  });

  it("다른 문서(팝업 층)에 붙은 캔버스는 IntersectionObserver를 기다리지 않고 즉시 그린다", async () => {
    const observedElements: Element[] = [];
    const ioCallbacks: ((entries: readonly { target: Element; isIntersecting: boolean }[]) => void)[] = [];
    class FakeIntersectionObserver {
      constructor(cb: (entries: readonly { target: Element; isIntersecting: boolean }[]) => void) {
        ioCallbacks.push(cb);
      }
      observe(el: Element) { observedElements.push(el); }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);

    const h = await setup();
    const foreignDocument = {} as Document;
    const popupTarget = h.canvas();
    const mainTarget = h.canvas();
    (popupTarget.canvas as { ownerDocument?: Document }).ownerDocument = foreignDocument;
    (mainTarget.canvas as { ownerDocument?: Document }).ownerDocument = globalThis.document;

    h.renderer.mountMongle3DCanvas(popupTarget.canvas, spec({ state: "idle", placement: "transcript", size: 22 }));
    h.renderer.mountMongle3DCanvas(mainTarget.canvas, spec({ state: "idle", placement: "transcript", size: 22 }));

    // 주 문서 캔버스만 IO에 등록되고, 다른 문서 팝업 캔버스는 IO 없이 첫 프레임에 바로 그려진다.
    expect(observedElements).toEqual([mainTarget.canvas]);
    h.flush(1000);
    expect(popupTarget.draws).toHaveLength(1);
    expect(mainTarget.draws).toHaveLength(0);

    // 주 문서 캔버스는 IO가 교차를 알리면 즉시 그려지고, 벗어나면 0x0으로 백킹을 해제한다.
    const emitIO = ioCallbacks[0];
    expect(emitIO).toBeDefined();
    emitIO!([{ target: mainTarget.canvas as unknown as Element, isIntersecting: true }]);
    expect(mainTarget.draws).toHaveLength(1);
    expect(mainTarget.canvas.width).toBeGreaterThan(0);

    emitIO!([{ target: mainTarget.canvas as unknown as Element, isIntersecting: false }]);
    expect(mainTarget.canvas.width).toBe(0);
    expect(mainTarget.canvas.height).toBe(0);
  });

  it("탭이 숨은 동안 보이게 된 정지 아바타는 탭 복귀(visibilitychange) 시 반드시 그려지고, 배율(DPR)이 바뀌면 새 해상도로 다시 그린다", async () => {
    const ioCallbacks: ((entries: readonly { target: Element; isIntersecting: boolean }[]) => void)[] = [];
    class FakeIntersectionObserver {
      constructor(cb: (entries: readonly { target: Element; isIntersecting: boolean }[]) => void) {
        ioCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);

    const h = await setup();
    h.setHidden(true);

    const hiddenArrival = h.canvas();
    (hiddenArrival.canvas as { ownerDocument?: Document }).ownerDocument = globalThis.document;
    h.renderer.mountMongle3DCanvas(hiddenArrival.canvas, spec({ state: "idle", placement: "transcript", size: 96 }));

    // 숨은 탭에서 새 메시지가 붙어 IO가 isIntersecting: true를 전달해도 숨은 동안은 그리지 않는다.
    const emitIO = ioCallbacks[0];
    expect(emitIO).toBeDefined();
    emitIO!([{ target: hiddenArrival.canvas as unknown as Element, isIntersecting: true }]);
    expect(hiddenArrival.draws).toHaveLength(0);
    expect(hiddenArrival.canvas.width).toBe(0);

    // 탭이 다시 보이면 visibilitychange → scheduleLoop → tick이 staticKey === null인 정지 아바타를 즉시 채운다.
    h.setHidden(false);
    h.dispatchDocumentEvent("visibilitychange");
    expect(h.rafQueue.length).toBeGreaterThan(0);
    h.flush(1000);
    expect(hiddenArrival.draws).toHaveLength(1);
    expect(hiddenArrival.canvas.width).toBe(144);
    expect(hiddenArrival.canvas.height).toBe(144);

    // 창을 다른 배율(DPR 2)의 모니터로 옮기면 res가 달라져 다음 복귀/틱에서 새 해상도로 다시 그린다.
    h.setDevicePixelRatio(2);
    h.dispatchDocumentEvent("visibilitychange");
    h.flush(1100);
    expect(hiddenArrival.draws).toHaveLength(2);
    expect(hiddenArrival.canvas.width).toBe(192);
    expect(hiddenArrival.canvas.height).toBe(192);
  });
});
