import { Color } from "three";
import type { RegionPoint, WorldRegionDefinition } from "../region-contract.js";
import { ALPINE_COLLIDERS, ALPINE_LAMPS, ALPINE_OCCLUDERS, ALPINE_SHELTER_S, besideTrail, glacierAmount } from "./alpine-layout.js";
import { createAlpineFar, createAlpineNear } from "./alpine-stage.js";
import {
  ALPINE_OVERLOOK,
  ALPINE_TARN,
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
const snowBlue = new Color(0xc2dbf8);
const rockLight = new Color(0xa6bade);
const rockDark = new Color(0x6c82b2);
const glacier = new Color(0x6fc8f2);
/** 발길에 다져져 흙빛이 비치는 눈길. */
const packed = new Color(0xdac7ae);
const trailHit = createAlpineTrailHit();

function smoothstep(a: number, b: number, v: number): number {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** 산길 전체를 그리면 눈길이 흙길이 되므로 눈이 시작되기 전 산기슭까지만 길로 낸다. */
const footpath: readonly RegionPoint[] = ALPINE_TRAIL.filter((p, i) => p.s < 46 && i % 3 === 0).map(({ x, z }) => ({ x, z }));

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
      const steep = smoothstep(0.72, 1.35, slope + (drift - 0.5) * 0.5);
      out.copy(snowBlue).lerp(snowLight, smoothstep(0.25, 0.7, drift));
      const strata = Math.sin(y * 0.34 + drift * 4) * 0.5 + 0.5;
      const rockR = rockDark.r + (rockLight.r - rockDark.r) * strata;
      const rockG = rockDark.g + (rockLight.g - rockDark.g) * strata;
      const rockB = rockDark.b + (rockLight.b - rockDark.b) * strata;
      out.setRGB(out.r + (rockR - out.r) * steep, out.g + (rockG - out.g) * steep, out.b + (rockB - out.b) * steep);
      out.lerp(glacier, glacierAmount(lx, lz) * (0.62 + drift * 0.3));
      const trail = queryAlpineTrail(lx, lz, trailHit);
      out.lerp(packed, (1 - smoothstep(1.1, 2.5, trail.distance)) * (0.62 + drift * 0.3));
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
    { id: "alpine-tarn", x: ALPINE_TARN.x + 4, z: ALPINE_TARN.z + ALPINE_TARN.radius + 5 },
  ],
  createFar: createAlpineFar,
  createNear: createAlpineNear,
};
