import { afterEach, describe, expect, it, vi } from "vitest";

import { acquireUnitGeometries, disposeUnitGeometries, releaseUnitGeometries } from "./instanced-buckets.js";
import { createMeadowTexturePack, disposeMeadowTexturePackCache } from "./meadow-textures.js";
import {
  acquireSharedMongleRigResources,
  disposeSharedMongleRigResources,
  releaseSharedMongleRigResources,
} from "./mongle-actor-rig.js";

class FakeCanvas {
  width = 0;
  height = 0;
  constructor(private readonly ctx: unknown) {}
  getContext() {
    return this.ctx;
  }
}

function stubCanvasDocument(): { readonly createdCanvases: FakeCanvas[] } {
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

describe("the-world shared resource ref-counting", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    disposeMeadowTexturePackCache();
    disposeSharedMongleRigResources();
    disposeUnitGeometries();
  });

  it("keeps geometries, materials, and textures alive for runtime B when overlapping runtime A disposes, and disposes all three pools when B also disposes", () => {
    const { createdCanvases } = stubCanvasDocument();

    const rigA = acquireSharedMongleRigResources();
    const rigB = acquireSharedMongleRigResources();
    expect(rigA).toBe(rigB);

    const unitA = acquireUnitGeometries();
    const unitB = acquireUnitGeometries();
    expect(unitA).toBe(unitB);

    const packA = createMeadowTexturePack();
    const packB = createMeadowTexturePack();
    expect(createdCanvases).toHaveLength(21);
    expect(packA.terrainMap).toBe(packB.terrainMap);

    const rigSpies = [
      vi.spyOn(rigB.cubeGeo, "dispose"),
      vi.spyOn(rigB.shadowSphereGeo, "dispose"),
      vi.spyOn(rigB.contactGeo, "dispose"),
      vi.spyOn(rigB.targetRingGeo, "dispose"),
      vi.spyOn(rigB.crateGeo, "dispose"),
      vi.spyOn(rigB.beaconGemGeo, "dispose"),
      vi.spyOn(rigB.shadowMat, "dispose"),
      vi.spyOn(rigB.crateMat, "dispose"),
      vi.spyOn(rigB.beaconMat, "dispose"),
    ];
    const unitSpies = Object.values(unitB).map((geo) => vi.spyOn(geo, "dispose"));
    const texSpies = Object.entries(packB)
      .filter(([k]) => k !== "dispose")
      .map(([, tex]) => vi.spyOn(tex as { dispose(): void }, "dispose"));

    // 런타임 A 종료(pack.dispose() 중복 호출 포함) — B가 살아 있으므로 세 풀 모두 dispose 호출 0.
    releaseSharedMongleRigResources();
    releaseUnitGeometries();
    packA.dispose();
    packA.dispose();

    for (const spy of rigSpies) expect(spy).toHaveBeenCalledTimes(0);
    for (const spy of unitSpies) expect(spy).toHaveBeenCalledTimes(0);
    for (const spy of texSpies) expect(spy).toHaveBeenCalledTimes(0);
    expect(createdCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);
    // B가 살아 있는 동안 명시적 캐시 정리 호출도 무시한다.
    disposeMeadowTexturePackCache();
    for (const spy of texSpies) expect(spy).toHaveBeenCalledTimes(0);

    // 런타임 B 종료 — 마지막 참조가 0이 되며 세 풀의 지오메트리·머티리얼·텍스처와 21장 캔버스가 모두 정리된다.
    releaseSharedMongleRigResources();
    releaseUnitGeometries();
    packB.dispose();
    packB.dispose();

    for (const spy of rigSpies) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of unitSpies) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of texSpies) expect(spy).toHaveBeenCalledTimes(1);
    expect(createdCanvases.every((c) => c.width === 0 && c.height === 0)).toBe(true);

    // 다음 재입장 시 새 풀을 정상 생성한다.
    const packC = createMeadowTexturePack();
    expect(packC.terrainMap).not.toBe(packB.terrainMap);
    expect(createdCanvases).toHaveLength(42);
    packC.dispose();
  });
});
