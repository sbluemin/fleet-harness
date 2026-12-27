import { Color } from "three";
import type { RegionPoint, WorldRegionDefinition } from "../region-contract.js";
import { ALPINE_COLLIDERS, ALPINE_LAMPS, ALPINE_OCCLUDERS, ALPINE_SHELTER_S, besideTrail, glacierAmount } from "./alpine-layout.js";
import { createAlpineFar, createAlpineNear } from "./alpine-stage.js";
import {
  ALPINE_OVERLOOK,
  ALPINE_TRAIL,
  alpineBlocked,
  alpineDeckHeight,
  alpineGroundHeight,
  alpineNoise,
  alpineWaterLevel,
  createAlpineTrailHit,
  queryAlpineTrail,
} from "./alpine-terrain.js";

const snowLight = new Color(0xf4faff);
const snowBlue = new Color(0xc7e2ff);
const rockLight = new Color(0x9eb8d7);
const rockDark = new Color(0x566d92);
const glacier = new Color(0x6fc8f2);
/** 발길에 다져져 흙빛이 비치는 눈길. */
const packed = new Color(0xdac7ae);
const trailHit = createAlpineTrailHit();

function smoothstep(a: number, b: number, v: number): number {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** 산길 전체를 그리면 눈길이 흙길이 되므로 눈이 시작되기 전 산기슭까지만 길로 낸다. */
const footpath: readonly RegionPoint[] = ALPINE_TRAIL.filter((p, i) => p.s < 57 && i % 3 === 0).map(({ x, z }) => ({ x, z }));

const shelterFront = besideTrail(ALPINE_SHELTER_S, 0);

export const alpineRegion: WorldRegionDefinition = {
  id: "alpine",
  ground: {
    meshStep: 1.6,
    height: alpineGroundHeight,
    waterLevel: alpineWaterLevel,
    deckHeight: alpineDeckHeight,
    blocked: alpineBlocked,
    surface(lx, lz) {
      if (alpineDeckHeight(lx, lz) !== null) return "wood";
      return Math.hypot(lx - ALPINE_OVERLOOK.x, lz - ALPINE_OVERLOOK.z) < 6.3 ? "stone" : "grass";
    },
    meadow(lx, lz) {
      if (alpineWaterLevel(lx, lz) !== null) return 0;
      return 1 - smoothstep(0.8, 3.2, alpineGroundHeight(lx, lz, 0.56));
    },
    tint(lx, lz, y, out) {
      const e = 1.7;
      const dx = alpineGroundHeight(lx + e, lz, 0.56) - alpineGroundHeight(lx - e, lz, 0.56);
      const dz = alpineGroundHeight(lx, lz + e, 0.56) - alpineGroundHeight(lx, lz - e, 0.56);
      const slope = Math.hypot(dx, dz) / (e * 2);
      const drift = alpineNoise(lx * 0.09 + 50, lz * 0.09 + 12);
      // 걸을 수 있는 비탈에는 두께를 더하지 않고 땅 자체에 골과 눈선을 이어 그린다.
      const fold = alpineNoise(lx * 0.18 + 41, lz * 0.16 + 21);
      const bed = Math.sin(y * 0.79 + drift * 7 + lx * 0.21 + fold * 3);
      const seam = smoothstep(0.32, 0.88, bed + (fold - 0.5) * 1.4);
      const shelf = smoothstep(0.64, 1.42, slope) * (1 - smoothstep(2, 3.7, slope));
      const steep = smoothstep(0.84, 1.62, slope + (drift - 0.5) * 0.92 + (fold - 0.5) * 0.8 - bed * 0.42) * (1 - seam * shelf * 0.94);
      out.copy(snowBlue).lerp(snowLight, smoothstep(0.25, 0.7, drift));
      const strata = 0.48 + bed * 0.29 + (fold - 0.5) * 0.42;
      const rockR = rockDark.r + (rockLight.r - rockDark.r) * strata;
      const rockG = rockDark.g + (rockLight.g - rockDark.g) * strata;
      const rockB = rockDark.b + (rockLight.b - rockDark.b) * strata;
      out.setRGB(out.r + (rockR - out.r) * steep, out.g + (rockG - out.g) * steep, out.b + (rockB - out.b) * steep);
      out.lerp(glacier, glacierAmount(lx, lz) * (0.62 + drift * 0.3));
      const trail = queryAlpineTrail(lx, lz, trailHit);
      // 눈길의 결은 근경 메쉬가 그린다. 멀리서 길이 이어져 보일 만큼만 땅에 옅게 남긴다.
      out.lerp(packed, (1 - smoothstep(0.7, 1.9, trail.distance)) * (0.42 + drift * 0.3));
      // 산기슭은 풀밭에 눈이 얼룩지다가 위로 갈수록 온통 눈이 된다.
      const line = smoothstep(1.2, 8, y + (drift - 0.5) * 7);
      return Math.max(line, steep * 0.9);
    },
  },
  colliders: ALPINE_COLLIDERS,
  occluders: ALPINE_OCCLUDERS,
  lamps: ALPINE_LAMPS.map(({ x, z }) => ({ x, z })),
  paths: [{ points: footpath, width: 1.6 }],
  landmarks: [
    { id: "alpine-overlook", x: ALPINE_OVERLOOK.x + 2, z: ALPINE_OVERLOOK.z + 2.6 },
    { id: "alpine-shelter", x: shelterFront.x, z: shelterFront.z },
    { id: "alpine-tarn", x: 86.5, z: 46.2 },
  ],
  createFar: createAlpineFar,
  createNear: createAlpineNear,
};
