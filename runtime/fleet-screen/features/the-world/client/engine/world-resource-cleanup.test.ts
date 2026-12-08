import { DirectionalLight, Mesh, PointLight, Scene } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createSkyAndLighting } from "./sky-and-lighting.js";
import {
  createTrophyMonumentOrnament,
  disposeSharedTrophyOrnamentGeometries,
} from "./trophy-monument-ornament.js";
import { createVillageAuraController } from "./village-aura-controller.js";

class FakeCanvas {
  width = 0;
  height = 0;
  constructor(private readonly ctx: unknown) {}
  getContext() {
    return this.ctx;
  }
}

export function stubCanvasDocument(): { readonly createdCanvases: FakeCanvas[] } {
  const createdCanvases: FakeCanvas[] = [];
  const fakeGradient = { addColorStop() {} };
  const fakeCtx = new Proxy(
    {
      createLinearGradient: () => fakeGradient,
      createRadialGradient: () => fakeGradient,
      measureText: () => ({ width: 10 }),
      getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    },
    {
      get(target, prop: string) {
        if (prop in target) return target[prop as keyof typeof target];
        return () => {};
      },
      set() {
        return true;
      },
    },
  );

  vi.stubGlobal("HTMLCanvasElement", FakeCanvas);
  vi.stubGlobal("document", {
    documentElement: { lang: "ko" },
    createElement(tag: string) {
      if (tag !== "canvas") return {};
      const canvas = new FakeCanvas(fakeCtx);
      createdCanvases.push(canvas);
      return canvas;
    },
  });

  return { createdCanvases };
}

describe("the-world engine resource cleanup", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    disposeSharedTrophyOrnamentGeometries();
  });

  it("W1: disposes directional shadow light, point lights, and clears scene.fog on sky-and-lighting dispose", () => {
    stubCanvasDocument();
    const scene = new Scene();
    const rig = createSkyAndLighting(scene);

    expect(scene.fog).not.toBeNull();
    const dirLights: DirectionalLight[] = [];
    const pointLights: PointLight[] = [];
    rig.group.traverse((obj) => {
      if (obj instanceof DirectionalLight) dirLights.push(obj);
      if (obj instanceof PointLight) pointLights.push(obj);
    });
    expect(dirLights).toHaveLength(1);
    expect(pointLights.length).toBeGreaterThanOrEqual(10);

    const dirDisposeSpy = vi.spyOn(dirLights[0]!, "dispose");
    const shadowDisposeSpy = vi.spyOn(dirLights[0]!.shadow, "dispose");
    const pointSpies = pointLights.map((pl) => vi.spyOn(pl, "dispose"));

    rig.dispose();

    expect(dirDisposeSpy).toHaveBeenCalledTimes(1);
    expect(shadowDisposeSpy).toHaveBeenCalledTimes(1);
    for (const spy of pointSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    expect(scene.fog).toBeNull();
  });

  it("W2: ref-counts shared trophy ornament geometries and zeroes backing canvas dimensions on dispose", () => {
    const { createdCanvases } = stubCanvasDocument();
    const ornA = createTrophyMonumentOrnament({
      completedCount: 6,
      prCount: 2,
      evidenceCount: 1,
      tone: "amber",
    });
    const ornB = createTrophyMonumentOrnament({
      completedCount: 6,
      prCount: 2,
      evidenceCount: 1,
      tone: "amber",
    });

    const sharedGeos = new Set<{ dispose(): void }>();
    ornA.root.traverse((obj) => {
      if (obj instanceof Mesh) sharedGeos.add(obj.geometry);
    });
    expect(sharedGeos.size).toBeGreaterThanOrEqual(8);
    const geoSpies = [...sharedGeos].map((geo) => vi.spyOn(geo, "dispose"));

    // A 종료 시 B가 살아 있으므로 공유 지오메트리는 dispose되지 않는다.
    ornA.dispose();
    ornA.dispose();
    for (const spy of geoSpies) expect(spy).toHaveBeenCalledTimes(0);

    // B 종료 시 마지막 참조가 0이 되며 공유 지오메트리와 캔버스 backing이 모두 정리된다.
    ornB.dispose();
    for (const spy of geoSpies) expect(spy).toHaveBeenCalledTimes(1);
    expect(createdCanvases.length).toBeGreaterThan(0);
    expect(createdCanvases.every((c) => c.width === 0 && c.height === 0)).toBe(true);

    // sky-and-lighting + village-aura-controller 캔버스 backing도 dispose 시 0으로 해제된다.
    const startIdx = createdCanvases.length;
    const scene = new Scene();
    const sky = createSkyAndLighting(scene);
    const aura = createVillageAuraController(scene, () => 0);
    const newCanvases = createdCanvases.slice(startIdx);
    expect(newCanvases.length).toBe(7);
    expect(newCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);
    sky.dispose();
    aura.dispose();
    expect(newCanvases.every((c) => c.width === 0 && c.height === 0)).toBe(true);
  });
});
