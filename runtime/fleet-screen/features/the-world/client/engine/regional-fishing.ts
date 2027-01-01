import type { FishingRegion } from "../../shared/world-fish-catalog.js";
import { REGION_PLACEMENTS, WORLD_WATER_Y } from "./regions/region-layout.js";
import { local, WATER } from "./regions/wetland/marsh-layout.js";
import { ALPINE_TARN } from "./regions/alpine/alpine-terrain.js";
import { STREAM_Y } from "./regions/canyon/canyon-shape.js";
import { NAVAL_BASE_LAYOUT } from "./regions/naval-base/layout.js";

export interface FishingSpot {
  readonly id: FishingRegion;
  readonly ko: string;
  readonly en: string;
  readonly x: number;
  readonly z: number;
  readonly lookAt?: { readonly x: number; readonly z: number };
  readonly waterX: number;
  readonly waterZ: number;
  readonly waterY: number;
}

// Keep the landing on dry ground and the float in open water, off the side of each deck.
const { wetland, canyon, alpine } = REGION_PLACEMENTS;
const marshBank = local(-29, 1.8);
const marshWater = local(-29, 7.4);
const pier = NAVAL_BASE_LAYOUT.pier;
export const FISHING_SPOTS: readonly FishingSpot[] = [
  {
    id: "wetland", ko: "습지 데크", en: "Marsh boardwalk",
    x: wetland.x + marshBank.x, z: wetland.z + marshBank.z,
    waterX: wetland.x + marshWater.x, waterZ: wetland.z + marshWater.z, waterY: WATER,
  },
  {
    id: "canyon", ko: "협곡 개울", en: "Canyon stream",
    x: canyon.x + 50, z: canyon.z + 44,
    waterX: canyon.x + 54, waterZ: canyon.z + 40.5, waterY: STREAM_Y,
  },
  {
    id: "alpine", ko: "고산 호수", en: "Alpine lake",
    // Look across the lake towards the bank. The snowy slope behind the angler is steeper than the walking camera.
    lookAt: { x: alpine.x + ALPINE_TARN.x + 13.1, z: alpine.z + ALPINE_TARN.z + 13.8 },
    x: alpine.x + ALPINE_TARN.x + 9.3, z: alpine.z + ALPINE_TARN.z + 7.8,
    waterX: alpine.x + ALPINE_TARN.x + 5.6, waterZ: alpine.z + ALPINE_TARN.z + 5.3, waterY: ALPINE_TARN.level,
  },
  {
    id: "harbor", ko: "바다 부두", en: "Ocean pier",
    x: pier.x - 19, z: pier.z + 1.5,
    waterX: pier.x - 19, waterZ: pier.z + 7, waterY: WORLD_WATER_Y,
  },
];

export function fishingSpotAt(x: number, z: number): FishingSpot | undefined {
  for (const spot of FISHING_SPOTS) {
    if ((spot.x - x) ** 2 + (spot.z - z) ** 2 <= 3.15 ** 2) return spot;
  }
  return undefined;
}
