import { NAVAL_BASE_ENABLED, NAVAL_BASE_LAYOUT, toHarborLocal } from "../../engine/regions/naval-base/layout.js";
import { ALPINE_OVERLOOK } from "../../engine/regions/alpine/alpine-terrain.js";
import { LANDMARKS as CANYON_LANDMARKS } from "../../engine/regions/canyon/canyon-layout.js";
import { hill as mapleHill } from "../../engine/regions/maple/maple-layout.js";
import type { WorldRegionId } from "../../engine/regions/region-contract.js";
import { point as farmPoint } from "../../engine/regions/sunflower/farm-layout.js";
import { PIER as WETLAND_PIER, local as wetlandLocal } from "../../engine/regions/wetland/marsh-layout.js";

export type SoundBottleSlug =
  | "waves"
  | "seagulls"
  | "waterfall"
  | "forest_wind"
  | "alpine_wind"
  | "maple_leaves"
  | "farm_meadow"
  | "wetland_frogs"
  | "springs_water";

export interface SoundBottleLocalizedText {
  readonly ko: string;
  readonly en: string;
}

export interface SoundBottleSpec {
  readonly slug: SoundBottleSlug;
  readonly recordId: `sound:${SoundBottleSlug}`;
  readonly soundId: `sound:${SoundBottleSlug}`;
  readonly spotId: string;
  readonly regionId: WorldRegionId;
  readonly lx: number;
  readonly lz: number;
  readonly bottleHex: number;
  readonly bottleColorCss: string;
  readonly name: SoundBottleLocalizedText;
  readonly regionName: SoundBottleLocalizedText;
  readonly description: SoundBottleLocalizedText;
}

const HARBOR_WAVES = NAVAL_BASE_ENABLED
  ? toHarborLocal(NAVAL_BASE_LAYOUT.slipway.waves)
  : { x: -7.5, z: 58.5 };
const CANYON_FALLS = CANYON_LANDMARKS.find((l) => l.id === "falls") ?? { x: -34, z: 4 };
const MAPLE_LOOKOUT_SPOT = mapleHill(-8.5, 7.5);
const FARM_LOOKOUT_SPOT = farmPoint(-6, -42.5);
const WETLAND_FERRY_SPOT = wetlandLocal(WETLAND_PIER.u + 1.2, WETLAND_PIER.end - 2.2);

/**
 * 전 명소(8개 지역)에 배치한 9종의 소리병.
 * 모든 좌표는 각 지역의 보행 가능 명소·전망대·부두 위에 놓인다.
 */
export const SOUND_BOTTLES: readonly SoundBottleSpec[] = [
  {
    slug: "waves",
    recordId: "sound:waves",
    soundId: "sound:waves",
    spotId: "sound-bottle-waves",
    regionId: "harbor",
    lx: HARBOR_WAVES.x,
    lz: HARBOR_WAVES.z,
    bottleHex: 0x3ec6e8,
    bottleColorCss: "#3ec6e8",
    name: { ko: "항구 파도 소리", en: "Harbor Waves" },
    regionName: { ko: "해군기지 회수 경사로", en: "Naval Base Slipway" },
    description: {
      ko: "회수 경사로 아래로 잔잔히 밀려왔다 물러나는 파도 소리.",
      en: "Gentle waves washing against the slipway.",
    },
  },
  {
    slug: "seagulls",
    recordId: "sound:seagulls",
    soundId: "sound:seagulls",
    spotId: "sound-bottle-seagulls",
    regionId: "harbor",
    lx: 65,
    lz: -27,
    bottleHex: 0x8cd9ff,
    bottleColorCss: "#8cd9ff",
    name: { ko: "부두 갈매기 소리", en: "Pier Seagulls" },
    regionName: { ko: "해군기지 주 부두", en: "Naval Base Pier" },
    description: {
      ko: "바닷바람 사이로 멀리 울리는 갈매기 울음과 물결 소리.",
      en: "Sea breeze with distant gulls circling over the pier.",
    },
  },
  {
    slug: "waterfall",
    recordId: "sound:waterfall",
    soundId: "sound:waterfall",
    spotId: "sound-bottle-waterfall",
    regionId: "canyon",
    lx: CANYON_FALLS.x,
    lz: CANYON_FALLS.z,
    bottleHex: 0x26b5c4,
    bottleColorCss: "#26b5c4",
    name: { ko: "협곡 폭포 소리", en: "Canyon Waterfall" },
    regionName: { ko: "붉은 협곡 폭포", en: "Red Canyon Falls" },
    description: {
      ko: "붉은 바위 절벽 아래로 시원하게 쏟아지는 폭포 물보라.",
      en: "Cool cascading water thundering down the canyon cliff.",
    },
  },
  {
    slug: "forest_wind",
    recordId: "sound:forest_wind",
    soundId: "sound:forest_wind",
    spotId: "sound-bottle-forest-wind",
    regionId: "forest",
    lx: -43.5,
    lz: -5,
    bottleHex: 0x54c97a,
    bottleColorCss: "#54c97a",
    name: { ko: "고대 숲바람 소리", en: "Ancient Forest Breeze" },
    regionName: { ko: "유적의 숲 빈터", en: "Ancient Forest Glade" },
    description: {
      ko: "거목 사이를 스치는 숲바람과 간간이 들리는 산새 소리.",
      en: "Soft canopy breeze and occasional distant woodland birds.",
    },
  },
  {
    slug: "alpine_wind",
    recordId: "sound:alpine_wind",
    soundId: "sound:alpine_wind",
    spotId: "sound-bottle-alpine-wind",
    regionId: "alpine",
    lx: ALPINE_OVERLOOK.x - 1.2,
    lz: ALPINE_OVERLOOK.z + 2.2,
    bottleHex: 0xaad4ff,
    bottleColorCss: "#aad4ff",
    name: { ko: "설산 고요한 바람", en: "Alpine Snow Wind" },
    regionName: { ko: "설산 전망대", en: "Alpine Overlook" },
    description: {
      ko: "눈 덮인 능선을 지나는 청명하고 맑은 고산 바람 소리.",
      en: "Crisp high-altitude breeze drifting across snowy ridges.",
    },
  },
  {
    slug: "maple_leaves",
    recordId: "sound:maple_leaves",
    soundId: "sound:maple_leaves",
    spotId: "sound-bottle-maple-leaves",
    regionId: "maple",
    lx: MAPLE_LOOKOUT_SPOT.x,
    lz: MAPLE_LOOKOUT_SPOT.z,
    bottleHex: 0xf27d42,
    bottleColorCss: "#f27d42",
    name: { ko: "단풍잎 바스락 소리", en: "Maple Leaf Rustle" },
    regionName: { ko: "단풍 천문대 전망대", en: "Maple Observatory Lookout" },
    description: {
      ko: "가을바람에 붉은 단풍잎이 나란히 스치는 포근한 소리.",
      en: "Warm autumn rustle of red maple leaves swaying overhead.",
    },
  },
  {
    slug: "farm_meadow",
    recordId: "sound:farm_meadow",
    soundId: "sound:farm_meadow",
    spotId: "sound-bottle-farm-meadow",
    regionId: "sunflower",
    lx: FARM_LOOKOUT_SPOT.x,
    lz: FARM_LOOKOUT_SPOT.z,
    bottleHex: 0xf2c138,
    bottleColorCss: "#f2c138",
    name: { ko: "해바라기 들판 소리", en: "Sunflower Meadow" },
    regionName: { ko: "해바라기 농장 언덕", en: "Sunflower Farm Lookout" },
    description: {
      ko: "따스한 들바람과 평화로운 풀벌레 울음이 어우러진 소리.",
      en: "Warm meadow wind paired with peaceful field crickets.",
    },
  },
  {
    slug: "wetland_frogs",
    recordId: "sound:wetland_frogs",
    soundId: "sound:wetland_frogs",
    spotId: "sound-bottle-wetland-frogs",
    regionId: "wetland",
    lx: WETLAND_FERRY_SPOT.x,
    lz: WETLAND_FERRY_SPOT.z,
    bottleHex: 0x45d6b0,
    bottleColorCss: "#45d6b0",
    name: { ko: "습지 물결과 풀벌레", en: "Wetland Ripples" },
    regionName: { ko: "반딧불 습지 나루터", en: "Firefly Wetland Pier" },
    description: {
      ko: "잔잔한 호수 물결과 물방울, 먼 개구리 소리가 퍼지는 밤빛.",
      en: "Quiet marsh water lapping with soft droplets and distant frogs.",
    },
  },
  {
    slug: "springs_water",
    recordId: "sound:springs_water",
    soundId: "sound:springs_water",
    spotId: "sound-bottle-springs-water",
    regionId: "springs",
    lx: 9.5,
    lz: -39.5,
    bottleHex: 0x73e2d4,
    bottleColorCss: "#73e2d4",
    name: { ko: "온천 대나무 물소리", en: "Hot Spring Spout" },
    regionName: { ko: "온천 버섯숲 상단 탕", en: "Hot Springs Upper Bath" },
    description: {
      ko: "대나무 홈통에서 떨어지는 온천수와 보글거리는 온기.",
      en: "Steady bamboo-spout pour and soft thermal bubbling.",
    },
  },
] as const;

export const SOUND_BOTTLE_BY_SLUG: Readonly<Record<SoundBottleSlug, SoundBottleSpec>> = {
  waves: SOUND_BOTTLES[0]!,
  seagulls: SOUND_BOTTLES[1]!,
  waterfall: SOUND_BOTTLES[2]!,
  forest_wind: SOUND_BOTTLES[3]!,
  alpine_wind: SOUND_BOTTLES[4]!,
  maple_leaves: SOUND_BOTTLES[5]!,
  farm_meadow: SOUND_BOTTLES[6]!,
  wetland_frogs: SOUND_BOTTLES[7]!,
  springs_water: SOUND_BOTTLES[8]!,
};

export const SOUND_BOTTLE_BY_SPOT_ID: Readonly<Record<string, SoundBottleSpec>> = Object.fromEntries(
  SOUND_BOTTLES.map((spec) => [spec.spotId, spec]),
);

export function pickSoundBottleText(
  text: SoundBottleLocalizedText,
  locale: string | undefined,
): string {
  return locale === "en" ? text.en : text.ko;
}
