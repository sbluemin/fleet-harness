import type { RegionPlacement } from "../../engine/regions/region-contract.js";
import { POOLS } from "../../engine/regions/springs/springs-layout.js";
import { ONSEN_POOLS } from "../onsen-bath/onsen-data.js";

export type BathSaltSlug =
  | "yuzu"
  | "sakura"
  | "hinoki"
  | "lavender"
  | "moon_mineral";

export interface BathSaltLocalizedText {
  readonly ko: string;
  readonly en: string;
}

export type RgbTuple = readonly [number, number, number];

export interface BathSaltSpec {
  readonly slug: BathSaltSlug;
  readonly itemId: `bath_salt:${BathSaltSlug}`;
  readonly name: BathSaltLocalizedText;
  readonly scentNote: BathSaltLocalizedText;
  readonly deepRgb: RgbTuple;
  readonly shallowRgb: RgbTuple;
  readonly steamRgb: RgbTuple;
  readonly burstHex: number;
  readonly swatchCss: string;
}

export interface BathPoolSpotSpec {
  readonly id: string;
  readonly poolIndex: number;
  readonly lx: number;
  readonly lz: number;
  readonly radius: number;
  readonly poolName: BathSaltLocalizedText;
}

export interface MixedBathColor {
  readonly slugs: readonly BathSaltSlug[];
  readonly label: BathSaltLocalizedText;
  readonly deepRgb: RgbTuple;
  readonly shallowRgb: RgbTuple;
  readonly steamRgb: RgbTuple;
  readonly burstHex: number;
  readonly swatchCss: string;
}

/** 입욕제 물빛·김 유지 시간(초). 페이드인(1.2s) + 유지 + 페이드아웃(4.0s) 포함. */
export const BATH_SALT_DURATION_SEC = 90;
export const BATH_SALT_FADE_IN_SEC = 1.2;
export const BATH_SALT_FADE_OUT_SEC = 4.0;

/** 입욕제 사용·색 섞기 누적 기록 ID. */
export const BATH_SALT_USES_RECORD_ID = "bath_salt:uses";
export const BATH_SALT_MIXES_RECORD_ID = "bath_salt:mixes";

export const BATH_SALTS: readonly BathSaltSpec[] = [
  {
    slug: "yuzu",
    itemId: "bath_salt:yuzu",
    name: { ko: "유자 입욕제", en: "Yuzu Citrus Salt" },
    scentNote: { ko: "따뜻한 감귤빛 물결과 상큼한 노란 김", en: "Warm citrus-gold water and bright amber steam" },
    deepRgb: [0.92, 0.62, 0.14],
    shallowRgb: [1.0, 0.87, 0.42],
    steamRgb: [1.0, 0.91, 0.62],
    burstHex: 0xffc83d,
    swatchCss: "#f5b832",
  },
  {
    slug: "sakura",
    itemId: "bath_salt:sakura",
    name: { ko: "벚꽃 입욕제", en: "Sakura Blossom Salt" },
    scentNote: { ko: "연분홍 꽃잎 물빛과 부드러운 장밋빛 김", en: "Soft cherry-blossom pink water and rosy mist" },
    deepRgb: [0.89, 0.36, 0.56],
    shallowRgb: [1.0, 0.74, 0.85],
    steamRgb: [1.0, 0.82, 0.90],
    burstHex: 0xff8ab6,
    swatchCss: "#f072a2",
  },
  {
    slug: "hinoki",
    itemId: "bath_salt:hinoki",
    name: { ko: "편백 입욕제", en: "Hinoki Cypress Salt" },
    scentNote: { ko: "깊은 숲 초록빛 온천수와 맑은 솔향 김", en: "Deep emerald forest water and crisp cypress steam" },
    deepRgb: [0.10, 0.63, 0.41],
    shallowRgb: [0.46, 0.94, 0.68],
    steamRgb: [0.74, 0.98, 0.86],
    burstHex: 0x3be095,
    swatchCss: "#24b878",
  },
  {
    slug: "lavender",
    itemId: "bath_salt:lavender",
    name: { ko: "라벤더 입욕제", en: "Lavender Mist Salt" },
    scentNote: { ko: "몽환적인 보랏빛 물결과 포근한 라일락 김", en: "Dreamy violet water and soothing lilac steam" },
    deepRgb: [0.48, 0.31, 0.86],
    shallowRgb: [0.78, 0.65, 1.0],
    steamRgb: [0.88, 0.78, 1.0],
    burstHex: 0xa680ff,
    swatchCss: "#8b62e8",
  },
  {
    slug: "moon_mineral",
    itemId: "bath_salt:moon_mineral",
    name: { ko: "달빛 유황 입욕제", en: "Moonlit Mineral Salt" },
    scentNote: { ko: "우유처럼 뽀얀 은청빛 물빛과 진주빛 김", en: "Milky pearlescent sky-blue water and pearl mist" },
    deepRgb: [0.34, 0.68, 0.96],
    shallowRgb: [0.84, 0.95, 1.0],
    steamRgb: [0.89, 0.96, 1.0],
    burstHex: 0x7fd4ff,
    swatchCss: "#69bfff",
  },
] as const;

export const BATH_SALT_BY_SLUG: Readonly<Record<BathSaltSlug, BathSaltSpec>> = {
  yuzu: BATH_SALTS[0]!,
  sakura: BATH_SALTS[1]!,
  hinoki: BATH_SALTS[2]!,
  lavender: BATH_SALTS[3]!,
  moon_mineral: BATH_SALTS[4]!,
};

/** 온천 3개 탕 옆 입욕제 선반/바구니 자리(`springs` 지역 기준). */
export const BATH_POOL_SPOTS: readonly BathPoolSpotSpec[] = [
  {
    id: "bath-salt-pool-0",
    poolIndex: 0,
    lx: 7.4,
    lz: 21.8,
    radius: 3.0,
    poolName: ONSEN_POOLS[0]!.name,
  },
  {
    id: "bath-salt-pool-1",
    poolIndex: 1,
    lx: -20.2,
    lz: -11.4,
    radius: 3.0,
    poolName: ONSEN_POOLS[1]!.name,
  },
  {
    id: "bath-salt-pool-2",
    poolIndex: 2,
    lx: 5.5,
    lz: -37.5,
    radius: 3.0,
    poolName: ONSEN_POOLS[2]!.name,
  },
] as const;

const PAIR_MIX_LABELS: Readonly<Record<string, BathSaltLocalizedText>> = {
  "sakura+yuzu": { ko: "살구빛 유자·벚꽃탕", en: "Apricot Blossom Mix" },
  "hinoki+yuzu": { ko: "청귤빛 유자·편백탕", en: "Citrus Cypress Mix" },
  "lavender+yuzu": { ko: "노을빛 유자·라벤더탕", en: "Sunset Amber-Lilac Mix" },
  "moon_mineral+yuzu": { ko: "크림빛 유자·달빛탕", en: "Creamy Moon-Yuzu Mix" },
  "hinoki+sakura": { ko: "봄이끼빛 벚꽃·편백탕", en: "Spring Moss-Sakura Mix" },
  "lavender+sakura": { ko: "자줏빛 벚꽃·라벤더탕", en: "Berry Blossom Mix" },
  "moon_mineral+sakura": { ko: "딸기우유빛 벚꽃·달빛탕", en: "Pearl Sakura Milk Mix" },
  "hinoki+lavender": { ko: "청자빛 편백·라벤더탕", en: "Mystic Forest-Lilac Mix" },
  "hinoki+moon_mineral": { ko: "옥빛 편백·달빛탕", en: "Jade Mineral Mix" },
  "lavender+moon_mineral": { ko: "은하빛 라벤더·달빛탕", en: "Starlight Mineral Mix" },
};

function rgbToHex(rgb: RgbTuple): number {
  const r = Math.max(0, Math.min(255, Math.round(rgb[0] * 255)));
  const g = Math.max(0, Math.min(255, Math.round(rgb[1] * 255)));
  const b = Math.max(0, Math.min(255, Math.round(rgb[2] * 255)));
  return (r << 16) | (g << 8) | b;
}

function rgbToCss(rgb: RgbTuple): string {
  return `#${rgbToHex(rgb).toString(16).padStart(6, "0")}`;
}

function blendRgb(a: RgbTuple, b: RgbTuple): RgbTuple {
  // 단순 평균의 탁함을 줄이기 위해 채도/명도를 살짝 살린다.
  const r = Math.min(1, (a[0] + b[0]) * 0.54);
  const g = Math.min(1, (a[1] + b[1]) * 0.54);
  const bl = Math.min(1, (a[2] + b[2]) * 0.54);
  return [r, g, bl];
}

export function mixBathSaltColors(slugs: readonly BathSaltSlug[]): MixedBathColor {
  const unique = Array.from(new Set(slugs)).slice(0, 2);
  const first = BATH_SALT_BY_SLUG[unique[0] ?? "yuzu"];
  if (unique.length <= 1) {
    return {
      slugs: [first.slug],
      label: first.name,
      deepRgb: first.deepRgb,
      shallowRgb: first.shallowRgb,
      steamRgb: first.steamRgb,
      burstHex: first.burstHex,
      swatchCss: first.swatchCss,
    };
  }
  const second = BATH_SALT_BY_SLUG[unique[1]!];
  const pairKey = [first.slug, second.slug].sort().join("+");
  const deepRgb = blendRgb(first.deepRgb, second.deepRgb);
  const shallowRgb = blendRgb(first.shallowRgb, second.shallowRgb);
  const steamRgb = blendRgb(first.steamRgb, second.steamRgb);
  return {
    slugs: [first.slug, second.slug],
    label: PAIR_MIX_LABELS[pairKey] ?? {
      ko: `${first.name.ko} + ${second.name.ko}`,
      en: `${first.name.en} + ${second.name.en}`,
    },
    deepRgb,
    shallowRgb,
    steamRgb,
    burstHex: rgbToHex(shallowRgb),
    swatchCss: rgbToCss(deepRgb),
  };
}

/** 월드 좌표에서 가장 가까운 온천 탕 인덱스(0..2)를 고른다. */
export function findNearestSpringsPoolIndex(
  worldX: number,
  worldZ: number,
  springsPlacement: RegionPlacement,
): number {
  const lx = worldX - springsPlacement.x;
  const lz = worldZ - springsPlacement.z;
  let bestIdx = 0;
  let bestDistSq = Infinity;
  for (let i = 0; i < POOLS.length; i += 1) {
    const p = POOLS[i]!;
    const dx = lx - p.x;
    const dz = lz - p.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function pickBathSaltText(text: BathSaltLocalizedText, locale: string | undefined): string {
  return locale === "en" ? text.en : text.ko;
}

export function getBathSaltErrorText(reason: string | undefined): BathSaltLocalizedText {
  switch (reason) {
    case "insufficient_items":
      return {
        ko: "보유한 입욕제가 부족해요. 선반에서 먼저 챙겨 보세요.",
        en: "Not enough bath salts. Grab some from the shelf first.",
      };
    case "item_stack_cap":
      return {
        ko: "이 입욕제는 가방에 가득 찼어요(최대 99개).",
        en: "This bath salt stack is full (max 99).",
      };
    case "item_type_cap":
      return {
        ko: "소지품 칸이 가득 차서 더 챙길 수 없어요.",
        en: "Your item pouch is full.",
      };
    default:
      return {
        ko: "지금은 입욕제 상태를 저장할 수 없어요.",
        en: "Could not save bath salt changes right now.",
      };
  }
}
