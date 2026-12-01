/**
 * 「더 월드」 어류 도감 순수 데이터 카탈로그.
 *
 * `world-store.ts`가 3D 엔진(`fishing-controller.ts` → `three`)을 정적으로 끌어들이지 않도록
 * Three.js 의존성 없는 타입·상수만 분리한다.
 */

export type WorldFishId =
  | "meadow_minnow"
  | "golden_koi"
  | "starlight_trout"
  | "cherry_loach"
  | "moon_jelly"
  | "rainbow_carp"
  | "star_shell"
  | "message_bottle";

export type WorldFishRarity = "common" | "rare" | "legendary";

export type WorldFishingPhase = "idle" | "waiting" | "bite" | "caught";

export interface WorldFishSpec {
  readonly id: WorldFishId;
  readonly rarity: WorldFishRarity;
  readonly weight: number;
  readonly nightBonusWeight?: number | undefined;
  readonly colorHex: number;
}

export const WORLD_FISH_SPECS: readonly WorldFishSpec[] = [
  { id: "meadow_minnow", rarity: "common", weight: 32, colorHex: 0x38bdf8 },
  { id: "cherry_loach", rarity: "common", weight: 26, colorHex: 0xf472b6 },
  { id: "star_shell", rarity: "common", weight: 20, colorHex: 0xfde68a },
  { id: "golden_koi", rarity: "rare", weight: 14, colorHex: 0xfbbf24 },
  { id: "starlight_trout", rarity: "rare", weight: 12, colorHex: 0x60a5fa },
  { id: "moon_jelly", rarity: "rare", weight: 4, nightBonusWeight: 22, colorHex: 0xc084fc },
  { id: "rainbow_carp", rarity: "legendary", weight: 5, colorHex: 0x34d399 },
  { id: "message_bottle", rarity: "legendary", weight: 6, colorHex: 0xfef08a },
];

export const WORLD_FISH_IDS: readonly WorldFishId[] = WORLD_FISH_SPECS.map((s) => s.id);
