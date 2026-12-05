import type { WorldTimeMode, WorldWeatherMode } from "../shared/world-types.js";
import type { TheWorldMessageKey } from "./i18n/index.js";
import type { WorldIconName, WorldIconTone } from "./surfaces/world-icons.js";

export type WorldAmbiancePresetId =
  | "sunset-stroll"
  | "aurora-night"
  | "clear-morning"
  | "rainy-study";

export interface WorldAmbiancePreset {
  readonly id: WorldAmbiancePresetId;
  readonly labelKey: TheWorldMessageKey;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
  readonly timeMode: WorldTimeMode;
  readonly weatherMode: WorldWeatherMode;
  readonly auroraEnabled: boolean;
}

/**
 * 1클릭 분위기 프리셋 4종 (P2-4).
 * 시간대(`timeMode`) · 날씨(`weatherMode`) · 오로라(`auroraEnabled`)를 한 번에 전환한다.
 */
export const WORLD_AMBIANCE_PRESETS: readonly WorldAmbiancePreset[] = [
  {
    id: "sunset-stroll",
    labelKey: "theWorld.ambiance.sunsetStroll",
    icon: "sunset",
    tone: "rose",
    timeMode: "sunset",
    weatherMode: "sakura",
    auroraEnabled: false,
  },
  {
    id: "aurora-night",
    labelKey: "theWorld.ambiance.auroraNight",
    icon: "rainbow",
    tone: "indigo",
    timeMode: "night",
    weatherMode: "snow",
    auroraEnabled: true,
  },
  {
    id: "clear-morning",
    labelKey: "theWorld.ambiance.clearMorning",
    icon: "sun",
    tone: "amber",
    timeMode: "day",
    weatherMode: "clear",
    auroraEnabled: false,
  },
  {
    id: "rainy-study",
    labelKey: "theWorld.ambiance.rainyStudy",
    icon: "rain",
    tone: "cerulean",
    timeMode: "sunset",
    weatherMode: "rain",
    auroraEnabled: false,
  },
];

export function getAmbiancePresetById(id: WorldAmbiancePresetId): WorldAmbiancePreset | null {
  for (let i = 0; i < WORLD_AMBIANCE_PRESETS.length; i += 1) {
    if (WORLD_AMBIANCE_PRESETS[i]!.id === id) return WORLD_AMBIANCE_PRESETS[i]!;
  }
  return null;
}

export function findMatchingAmbiancePreset(
  timeMode: WorldTimeMode,
  weatherMode: WorldWeatherMode,
  auroraEnabled: boolean,
): WorldAmbiancePresetId | null {
  for (let i = 0; i < WORLD_AMBIANCE_PRESETS.length; i += 1) {
    const p = WORLD_AMBIANCE_PRESETS[i]!;
    if (
      p.timeMode === timeMode
      && p.weatherMode === weatherMode
      && p.auroraEnabled === auroraEnabled
    ) {
      return p.id;
    }
  }
  return null;
}
