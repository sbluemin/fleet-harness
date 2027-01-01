/**
 * 「더 월드」 어류 도감 순수 데이터 카탈로그.
 *
 * `world-store.ts`가 3D 엔진(`fishing-controller.ts` → `three`)을 정적으로 끌어들이지 않도록
 * Three.js 의존성 없는 타입·상수만 분리한다.
 */

import {
  WORLD_FISH_IDS,
  type WorldFishId,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";

export { WORLD_FISH_IDS, type WorldFishId };

export type WorldFishRarity = "common" | "rare" | "legendary";

export type WorldFishingPhase = "idle" | "waiting" | "bite" | "caught";

export type FishingRegion = "wetland" | "canyon" | "alpine" | "harbor";
export const fishLengthKey = (id: WorldFishId) => `fish_cm:${id}`;

export interface WorldFishSpec {
  readonly region?: FishingRegion;
  readonly cm?: readonly [number, number];
  readonly id: WorldFishId;
  readonly rarity: WorldFishRarity;
  readonly weight: number;
  readonly nightBonusWeight?: number | undefined;
  readonly colorHex: number;
}

export const WORLD_FISH_SPECS: readonly WorldFishSpec[] = [
  { id: "meadow_minnow", cm: [5, 18], rarity: "common", weight: 32, colorHex: 0x38bdf8 },
  { id: "cherry_loach", cm: [7, 19], rarity: "common", weight: 26, colorHex: 0xf472b6 },
  { id: "star_shell", rarity: "common", weight: 20, colorHex: 0xfde68a },
  { id: "golden_koi", cm: [24, 74], rarity: "rare", weight: 14, colorHex: 0xfbbf24 },
  { id: "starlight_trout", cm: [20, 68], rarity: "rare", weight: 12, colorHex: 0x60a5fa },
  { id: "moon_jelly", cm: [7, 31], rarity: "rare", weight: 4, nightBonusWeight: 22, colorHex: 0xc084fc },
  { id: "rainbow_carp", cm: [25, 90], rarity: "legendary", weight: 5, colorHex: 0x34d399 },
  { id: "message_bottle", rarity: "legendary", weight: 6, colorHex: 0xfef08a },
  { id: "lotus_bream", region: "wetland", cm: [12, 36], rarity: "common", weight: 30, colorHex: 0xff8fb2 },
  { id: "jade_dace", region: "wetland", cm: [9, 28], rarity: "common", weight: 25, colorHex: 0x66ebbf },
  { id: "lantern_catfish", region: "wetland", cm: [28, 80], rarity: "rare", weight: 16, colorHex: 0xc4e95b },
  { id: "firefly_perch", region: "wetland", cm: [25, 52], rarity: "legendary", weight: 7, colorHex: 0xffbc37 },
  { id: "sand_goby", region: "canyon", cm: [8, 24], rarity: "common", weight: 30, colorHex: 0xfdc481 },
  { id: "copper_dace", region: "canyon", cm: [5, 19], rarity: "common", weight: 25, colorHex: 0xf17236 },
  { id: "mesa_perch", region: "canyon", cm: [22, 57], rarity: "rare", weight: 16, colorHex: 0xf7564c },
  { id: "echo_eel", region: "canyon", cm: [44, 106], rarity: "legendary", weight: 7, colorHex: 0x5751ca },
  { id: "ice_minnow", region: "alpine", cm: [4, 16], rarity: "common", weight: 30, colorHex: 0xa0e3f6 },
  { id: "frost_char", region: "alpine", cm: [20, 54], rarity: "common", weight: 25, colorHex: 0x717ef1 },
  { id: "snow_trout", region: "alpine", cm: [28, 75], rarity: "rare", weight: 16, colorHex: 0x33becf },
  { id: "glacier_salmon", region: "alpine", cm: [55, 125], rarity: "legendary", weight: 7, colorHex: 0xf5907f },
  { id: "sail_damsel", region: "harbor", cm: [10, 30], rarity: "common", weight: 30, colorHex: 0xfdad1b },
  { id: "foam_snapper", region: "harbor", cm: [27, 68], rarity: "common", weight: 25, colorHex: 0xff6380 },
  { id: "anchor_tuna", region: "harbor", cm: [72, 158], rarity: "rare", weight: 16, colorHex: 0x52c1fd },
  { id: "sailfish", region: "harbor", cm: [118, 243], rarity: "legendary", weight: 7, colorHex: 0x637de4 },
];

export function largestFish(records: Readonly<Record<string, number>>) {
  let best: Exclude<WorldFishId, "moon_jelly" | "star_shell" | "message_bottle"> | null = null;
  let length = 0;
  for (const { id, cm } of WORLD_FISH_SPECS) {
    if (!cm || id === "moon_jelly" || id === "star_shell" || id === "message_bottle") continue;
    const value = records[fishLengthKey(id)] ?? 0;
    if (value <= length || value > cm[1]) continue;
    best = id;
    length = value;
  }
  return best && { id: best, length };
}
