import type { WorldSeason } from "../activities/activity-contract.js";
import type { WorldRegionId } from "../engine/regions/region-contract.js";
import type { PropText } from "./contract.js";

export interface SeasonMaterial {
  readonly id: string;
  readonly name: PropText;
  readonly image: string;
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
    image: new URL("../../../../assets/icons/season-pickups/spring.webp", import.meta.url).href,
    regionId: "forest", x: -3, z: -262, condition: { kind: "season", season: "spring" } },
  { id: "season:summer", name: { ko: "수박씨", en: "Watermelon seed" },
    image: new URL("../../../../assets/icons/season-pickups/summer.webp", import.meta.url).href,
    regionId: "harbor", x: 268, z: -33, condition: { kind: "season", season: "summer" } },
  { id: "season:autumn", name: { ko: "황금 이삭", en: "Golden wheat" },
    image: new URL("../../../../assets/icons/season-pickups/autumn.webp", import.meta.url).href,
    regionId: "sunflower", x: 242, z: 238, condition: { kind: "season", season: "autumn" } },
  { id: "season:winter", name: { ko: "겨울 솜", en: "Winter cotton" },
    image: new URL("../../../../assets/icons/season-pickups/winter.webp", import.meta.url).href,
    regionId: "alpine", x: -260, z: -40, condition: { kind: "season", season: "winter" } },
  { id: "night:dew", name: { ko: "달이슬", en: "Moon dew" },
    image: new URL("../../../../assets/icons/season-pickups/dew.webp", import.meta.url).href,
    regionId: "maple", x: 241, z: -241, condition: { kind: "night" } },
  { id: "weather:rain", name: { ko: "빗방울 구슬", en: "Rain bead" },
    image: new URL("../../../../assets/icons/season-pickups/rain.webp", import.meta.url).href,
    regionId: "wetland", x: -244, z: 239, condition: { kind: "weather", weather: "rain" } },
  { id: "weather:snow", name: { ko: "서리 조각", en: "Frost shard" },
    image: new URL("../../../../assets/icons/season-pickups/snow.webp", import.meta.url).href,
    regionId: "canyon", x: 8, z: 262, condition: { kind: "weather", weather: "snow" } },
  { id: "weather:sakura", name: { ko: "꽃비 실", en: "Petal thread" },
    image: new URL("../../../../assets/icons/season-pickups/sakura.webp", import.meta.url).href,
    regionId: "springs", x: -251, z: -251, condition: { kind: "weather", weather: "sakura" } },
];

export function getSeasonMaterial(id: string) {
  return WORLD_SEASON_MATERIALS.find(material => material.id === id);
}
