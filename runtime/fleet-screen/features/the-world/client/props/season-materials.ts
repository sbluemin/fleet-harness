import type { WorldSeason } from "../activities/activity-contract.js";
import type { WorldRegionId } from "../engine/regions/region-contract.js";
import type { PropText } from "./contract.js";

export interface SeasonMaterial {
  readonly id: string;
  readonly name: PropText;
  readonly regionId: WorldRegionId;
  /** Absolute world coordinates on the approach path of each region. */
  readonly x: number;
  readonly z: number;
  readonly condition:
    | { readonly kind: "season"; readonly season: WorldSeason }
    | { readonly kind: "night" }
    | { readonly kind: "weather"; readonly weather: "rain" | "snow" | "sakura" };
}

export const WORLD_SEASON_MATERIALS: readonly SeasonMaterial[] = [
  { id: "season:spring", name: { ko: "튤립 구근", en: "Tulip bulb" },
    regionId: "forest", x: -3, z: -262, condition: { kind: "season", season: "spring" } },
  { id: "season:summer", name: { ko: "수박씨", en: "Watermelon seed" },
    regionId: "harbor", x: 268, z: -33, condition: { kind: "season", season: "summer" } },
  { id: "season:autumn", name: { ko: "황금 이삭", en: "Golden wheat" },
    regionId: "sunflower", x: 242, z: 238, condition: { kind: "season", season: "autumn" } },
  { id: "season:winter", name: { ko: "겨울 솜", en: "Winter cotton" },
    regionId: "alpine", x: -260, z: -40, condition: { kind: "season", season: "winter" } },
  { id: "night:dew", name: { ko: "달이슬", en: "Moon dew" },
    regionId: "maple", x: 241, z: -241, condition: { kind: "night" } },
  { id: "weather:rain", name: { ko: "빗방울 구슬", en: "Rain bead" },
    regionId: "wetland", x: -244, z: 239, condition: { kind: "weather", weather: "rain" } },
  { id: "weather:snow", name: { ko: "서리 조각", en: "Frost shard" },
    regionId: "canyon", x: 8, z: 262, condition: { kind: "weather", weather: "snow" } },
  { id: "weather:sakura", name: { ko: "꽃비 실", en: "Petal thread" },
    regionId: "springs", x: -251, z: -251, condition: { kind: "weather", weather: "sakura" } },
];

export function getSeasonMaterial(id: string) {
  return WORLD_SEASON_MATERIALS.find(material => material.id === id);
}
