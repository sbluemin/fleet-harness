import { DirectionalLight, PointLight, Scene } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createSkyAndLighting } from "./sky-and-lighting.js";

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
});
