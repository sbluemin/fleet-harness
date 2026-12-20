import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIRAL_IDLE_TRICKS,
  ADMIRAL_TRICK_DURATION_MS,
  computeAdmiralRig,
  createEmptyAdmiralRig,
} from "../client/admiral-3d-glsl.js";
import type { Admiral3DSpec } from "../client/admiral-3d-renderer.js";

type Renderer = typeof import("../client/admiral-3d-renderer.js");

interface SetupOptions {
  readonly webgl2?: boolean;
  readonly reducedMotion?: boolean;
  readonly has2DContext?: boolean;
}

interface Harness {
  readonly renderer: Renderer;
  readonly dataset: Record<string, string>;
  readonly rafQueue: FrameRequestCallback[];
  readonly uniformCalls: Map<string, unknown[]>;
  setHidden(hidden: boolean): void;
  dispatchDocumentEvent(type: string): void;
  flush(now: number): void;
  canvas(options?: { readonly occluded?: boolean }): {
    canvas: HTMLCanvasElement;
    draws: unknown[][];
    fallbackFills: number[];
    dataset: Record<string, string>;
  };
}

async function setup(options: SetupOptions = {}): Promise<Harness> {
  const webgl2 = options.webgl2 ?? true;
  const has2DContext = options.has2DContext ?? true;
  const LINK_STATUS = 0x8b82;
  const uniformCalls = new Map<string, unknown[]>();
  const recordUniform = (loc: unknown, ...vals: unknown[]) => {
    if (typeof loc === "string") uniformCalls.set(loc, vals);
  };

  const results: Record<string, (...args: unknown[]) => unknown> = {
    getShaderParameter: () => true,
    getProgramParameter: (_program, pname) => (pname === LINK_STATUS ? true : true),
    getExtension: () => null,
    isContextLost: () => false,
    getUniformLocation: (_program, name) => name,
    createShader: () => ({}),
    createProgram: () => ({}),
    createVertexArray: () => ({}),
    uniform1i: recordUniform,
    uniform1f: recordUniform,
    uniform2f: recordUniform,
    uniform3f: recordUniform,
    uniform4f: recordUniform,
  };

  const gl = new Proxy({ LINK_STATUS }, {
    get: (target, prop: string) => {
      if (prop in target) return target[prop as keyof typeof target];
      return (...args: unknown[]) => results[prop]?.(...args);
    },
  });

  if (webgl2) {
    class FakeOffscreenCanvas {
      constructor(public width: number, public height: number) {}
      getContext(kind: string) {
        return kind === "webgl2" ? gl : null;
      }
      addEventListener() {}
      transferToImageBitmap() {
        return { close() {} };
      }
    }
    vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
  } else {
    vi.stubGlobal("OffscreenCanvas", undefined);
  }

  const dataset: Record<string, string> = {};
  const rafQueue: FrameRequestCallback[] = [];
  const docListeners = new Map<string, ((event: Event) => void)[]>();
  const fakeWindow = {
    devicePixelRatio: 1,
    matchMedia: (query: string) => ({
      matches: query.includes("prefers-reduced-motion") && options.reducedMotion === true,
      addEventListener() {},
    }),
  };
  const fakeDocument = {
    hidden: false,
    documentElement: { dataset },
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: (kind: string) => (kind === "webgl2" && webgl2 ? gl : null),
      addEventListener() {},
    }),
    addEventListener(type: string, cb: (event: Event) => void) {
      const list = docListeners.get(type) ?? [];
      list.push(cb);
      docListeners.set(type, list);
    },
  };

  vi.stubGlobal("window", fakeWindow);
  vi.stubGlobal("document", fakeDocument);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => rafQueue.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => {
    rafQueue.length = 0;
  });

  vi.resetModules();
  const renderer = await import("../client/admiral-3d-renderer.js");
  return {
    renderer,
    dataset,
    rafQueue,
    uniformCalls,
    setHidden(hidden) {
      fakeDocument.hidden = hidden;
    },
    dispatchDocumentEvent(type) {
      const event = {} as Event;
      for (const cb of docListeners.get(type) ?? []) cb(event);
    },
    flush(now) {
      for (const cb of rafQueue.splice(0)) cb(now);
    },
    canvas(canvasOptions) {
      const draws: unknown[][] = [];
      const fallbackFills: number[] = [];
      const elDataset: Record<string, string> = {};
      const ctx = has2DContext
        ? {
            clearRect() {},
            drawImage: (...args: unknown[]) => draws.push(args),
            save() {},
            restore() {},
            translate() {},
            rotate() {},
            scale() {},
            beginPath() {},
            closePath() {},
            moveTo() {},
            lineTo() {},
            arc() {},
            ellipse() {},
            fill() {
              fallbackFills.push(1);
            },
            fillStyle: "",
          }
        : null;
      const canvas = {
        width: 0,
        height: 0,
        dataset: elDataset,
        closest: (selector: string) => (
          canvasOptions?.occluded && selector === '[data-avatar-occluded="true"]' ? {} : null
        ),
        getContext: () => ctx,
      } as unknown as HTMLCanvasElement;
      return { canvas, draws, fallbackFills, dataset: elDataset };
    },
  };
}

const makeSpec = (overrides: Partial<Admiral3DSpec> = {}): Admiral3DSpec => ({
  state: "idle",
  activity: null,
  attentionTone: "warn",
  hat: "crown",
  tone: "amber",
  cape: "starlight",
  size: 80,
  ...overrides,
});

describe("admiral 3D renderer and rig contracts", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("공유 WebGL2 컨텍스트로 다중 크기 캔버스를 배치 복사하고 왕관 모자(uHat=1)·라이트 테마(uLightBg)를 전달한다", async () => {
    const h = await setup();
    h.dataset.theme = "light";
    const sidebar = h.canvas();
    const railA = h.canvas();
    const railB = h.canvas();
    const header = h.canvas();

    const u1 = h.renderer.mountAdmiral3DCanvas(sidebar.canvas, makeSpec({ size: 20, state: "working" }));
    const u2 = h.renderer.mountAdmiral3DCanvas(railA.canvas, makeSpec({ size: 26, state: "working" }));
    const u3 = h.renderer.mountAdmiral3DCanvas(railB.canvas, makeSpec({ size: 26, state: "working" }));
    const u4 = h.renderer.mountAdmiral3DCanvas(header.canvas, makeSpec({ size: 80, state: "working" }));

    h.flush(1000);

    expect(h.uniformCalls.get("uHat")).toEqual([1]);
    expect(h.uniformCalls.get("uCape")).toEqual([0]);
    expect(h.uniformCalls.get("uLightBg")).toEqual([1]);
    expect(sidebar.draws).toHaveLength(1);
    expect(railA.draws).toHaveLength(1);
    expect(railB.draws).toHaveLength(1);
    expect(header.draws).toHaveLength(1);
    expect(header.dataset.starRenderer).toBe("webgl2");
    expect(header.dataset.starPhase).toBe("working");

    const stats = h.renderer.readAdmiralRenderStats();
    // 26px 두 인스턴스는 같은 그리기 결과를 공유하므로 4개 캔버스에 3회 드로우 + 1회 스냅숏
    expect(stats.draws).toBe(3);
    expect(stats.sharedDraws).toBe(1);
    expect(stats.snapshots).toBe(1);

    u1();
    u2();
    u3();

    // 5종 모자·5종 망토 코드가 mongle-actor-rig.ts SSOT와 일치해 uHat/uCape로 전달된다
    h.renderer.updateAdmiral3DCanvas(header.canvas, makeSpec({ size: 80, state: "working", hat: "flower_crown", cape: "aurora", tone: "cerulean" }));
    h.flush(1100);
    expect(h.uniformCalls.get("uHat")).toEqual([4]);
    expect(h.uniformCalls.get("uCape")).toEqual([4]);

    h.renderer.updateAdmiral3DCanvas(header.canvas, makeSpec({ size: 80, state: "working", hat: "admiral", cape: "none", tone: "amber" }));
    h.flush(1200);
    expect(h.uniformCalls.get("uHat")).toEqual([0]);
    expect(h.uniformCalls.get("uCape")).toEqual([3]);

    u4();
  });

  it("대기(idle) 중 랜덤 간격으로 역동 트릭이 발동·종료되며 상태 전환 시 즉시 복귀하고 5종 트릭이 고유 3D 리그를 생성한다", async () => {
    const h = await setup();
    h.renderer.setAdmiralTrickRandomForTest(() => 0); // 최소 간격(3500ms) + 첫 후보 선택
    const target = h.canvas();
    const unmount = h.renderer.mountAdmiral3DCanvas(target.canvas, makeSpec({ state: "idle", size: 80 }));

    h.flush(1000);
    expect(target.dataset.starTrick).toBe("none");
    expect(target.dataset.starTrickCount).toBe("0");
    expect(target.dataset.starPhase).toBe("idle");

    // 3500ms 경과 후 첫 트릭 발동
    h.flush(4600);
    const firstTrick = target.dataset.starTrick;
    expect(ADMIRAL_IDLE_TRICKS).toContain(firstTrick);
    expect(target.dataset.starTrickCount).toBe("1");
    expect(target.dataset.starPhase).toBe("trick");

    // 트릭 길이 경과 후 idle 복귀
    const duration = ADMIRAL_TRICK_DURATION_MS[firstTrick as keyof typeof ADMIRAL_TRICK_DURATION_MS];
    h.flush(4600 + duration + 50);
    expect(target.dataset.starTrick).toBe("none");
    expect(target.dataset.starPhase).toBe("idle");

    // 트릭 도중 working 상태로 전환되면 즉시 중단
    h.flush(4600 + duration + 3700);
    expect(target.dataset.starTrick).not.toBe("none");
    h.renderer.updateAdmiral3DCanvas(target.canvas, makeSpec({ state: "working", size: 80 }));
    expect(target.dataset.starTrick).toBe("none");
    expect(target.dataset.starPhase).toBe("working");

    // 5종 트릭 각각의 고유 3D 동역학 확인
    const rig = createEmptyAdmiralRig();
    computeAdmiralRig(rig, { state: "idle", prevState: "idle", transBlend: 1, attentionTone: "warn", timeSec: 1, frozen: false, trick: "spin", trickProgress: 0.5 });
    expect(rig.yawAdd).toBeGreaterThan(2.5);
    computeAdmiralRig(rig, { state: "idle", prevState: "idle", transBlend: 1, attentionTone: "warn", timeSec: 1, frozen: false, trick: "tumble", trickProgress: 0.5 });
    expect(rig.pitchAdd).toBeGreaterThan(2.5);
    computeAdmiralRig(rig, { state: "idle", prevState: "idle", transBlend: 1, attentionTone: "warn", timeSec: 1, frozen: false, trick: "barrel_roll", trickProgress: 0.5 });
    expect(rig.roll).toBeGreaterThan(2.5);
    computeAdmiralRig(rig, { state: "idle", prevState: "idle", transBlend: 1, attentionTone: "warn", timeSec: 1, frozen: false, trick: "star_hop", trickProgress: 0.45 });
    expect(rig.fightPose).toBeGreaterThan(0.7);
    expect(rig.exprMode).toBe(1);
    computeAdmiralRig(rig, { state: "idle", prevState: "idle", transBlend: 1, attentionTone: "warn", timeSec: 1, frozen: false, trick: "wave", trickProgress: 0.72 });
    expect(rig.wingFlapR).toBeGreaterThan(0.2);
    expect(rig.exprMode).toBe(5);

    unmount();
  });

  it("감속 모션·inactive에서는 트릭과 루프를 중단해 정적 자세를 유지하고, stepped는 저빈도 페이싱·숨은 탭 정지를 따른다", async () => {
    // 1. stateMotion="inactive" → 정적 1회 렌더 후 루프·트릭 중단
    const hInactive = await setup();
    hInactive.dataset.stateMotion = "inactive";
    hInactive.renderer.setAdmiralTrickRandomForTest(() => 0);
    const frozenTarget = hInactive.canvas();
    const uFrozen = hInactive.renderer.mountAdmiral3DCanvas(frozenTarget.canvas, makeSpec({ state: "idle", size: 80 }));

    hInactive.flush(1000);
    expect(frozenTarget.draws).toHaveLength(1);
    expect(frozenTarget.dataset.starMotion).toBe("frozen");
    expect(frozenTarget.dataset.starPhase).toBe("static");
    expect(frozenTarget.dataset.starTrick).toBe("none");
    expect(frozenTarget.dataset.starTrickCount).toBe("0");
    expect(hInactive.rafQueue).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    uFrozen();

    // 2. prefers-reduced-motion: reduce 도 동일하게 정적 자세 유지
    const hReduced = await setup({ reducedMotion: true });
    const reducedTarget = hReduced.canvas();
    const uReduced = hReduced.renderer.mountAdmiral3DCanvas(reducedTarget.canvas, makeSpec({ state: "attention", attentionTone: "coral", size: 40 }));
    hReduced.flush(1000);
    expect(reducedTarget.draws).toHaveLength(1);
    expect(reducedTarget.dataset.starMotion).toBe("frozen");
    expect(hReduced.rafQueue).toHaveLength(0);
    uReduced();

    // 3. stateMotion="stepped" 저빈도 페이싱 + 숨은 탭 정지
    const hStepped = await setup();
    hStepped.dataset.stateMotion = "stepped";
    hStepped.renderer.setAdmiralTrickRandomForTest(() => 0.9); // 1초 창 동안 트릭 미발동
    const idleTarget = hStepped.canvas();
    const workTarget = hStepped.canvas();
    const uIdle = hStepped.renderer.mountAdmiral3DCanvas(idleTarget.canvas, makeSpec({ state: "idle", size: 20 }));
    const uWork = hStepped.renderer.mountAdmiral3DCanvas(workTarget.canvas, makeSpec({ state: "working", size: 80 }));

    vi.advanceTimersByTime(1000);
    for (let frame = 0; frame < 125; frame += 1) {
      hStepped.flush(performance.now());
      vi.advanceTimersByTime(8);
    }
    expect(workTarget.draws.length).toBeGreaterThanOrEqual(29);
    expect(workTarget.draws.length).toBeLessThanOrEqual(32);
    expect(idleTarget.draws.length).toBeGreaterThanOrEqual(9);
    expect(idleTarget.draws.length).toBeLessThanOrEqual(11);

    // 숨은 탭에서는 그리지 않는다
    const beforeHide = workTarget.draws.length;
    hStepped.setHidden(true);
    hStepped.dispatchDocumentEvent("visibilitychange");
    hStepped.flush(performance.now() + 50);
    expect(workTarget.draws.length).toBe(beforeHide);

    uIdle();
    uWork();

    // 4. 불투명 오버레이 차폐(`data-avatar-occluded="true"`)는 드로우 0을 유지하고,
    // `data-avatar-pacing="stepped"`는 `data-star-motion="active"`를 유지한 채 저빈도 페이싱한다.
    const hOccluded = await setup();
    hOccluded.dataset.avatarPacing = "stepped";
    hOccluded.renderer.setAdmiralTrickRandomForTest(() => 0.9);
    const occludedTarget = hOccluded.canvas({ occluded: true });
    const sidebarTarget = hOccluded.canvas();
    const uOccluded = hOccluded.renderer.mountAdmiral3DCanvas(occludedTarget.canvas, makeSpec({ state: "idle", size: 112 }));
    const uSidebar = hOccluded.renderer.mountAdmiral3DCanvas(sidebarTarget.canvas, makeSpec({ state: "idle", size: 40 }));

    vi.advanceTimersByTime(1000);
    for (let frame = 0; frame < 125; frame += 1) {
      hOccluded.flush(performance.now());
      vi.advanceTimersByTime(8);
    }
    expect(occludedTarget.draws).toHaveLength(0);
    expect(sidebarTarget.dataset.starMotion).toBe("active");
    expect(sidebarTarget.draws.length).toBeGreaterThanOrEqual(9);
    expect(sidebarTarget.draws.length).toBeLessThanOrEqual(11);

    uOccluded();
    uSidebar();
  });

  it("WebGL2 불가 환경(jsdom 등)에서는 예외 없이 fallback 렌더러로 안전 전환한다", async () => {
    const h = await setup({ webgl2: false, has2DContext: true });
    const target = h.canvas();
    const unmount = h.renderer.mountAdmiral3DCanvas(target.canvas, makeSpec({ state: "complete", size: 40 }));

    h.flush(1000);
    expect(target.dataset.starRenderer).toBe("fallback");
    expect(target.fallbackFills.length).toBeGreaterThan(0);
    expect(h.renderer.readAdmiralRenderStats().fallbackDraws).toBe(1);
    unmount();

    // 2D 컨텍스트마저 없는 최소 DOM 환경에서도 안전하게 동작
    const hBare = await setup({ webgl2: false, has2DContext: false });
    const bare = hBare.canvas();
    const uBare = hBare.renderer.mountAdmiral3DCanvas(bare.canvas, makeSpec({ state: "idle", size: 20 }));
    expect(() => hBare.flush(1000)).not.toThrow();
    expect(bare.dataset.starRenderer).toBe("fallback");
    uBare();
  });
});
