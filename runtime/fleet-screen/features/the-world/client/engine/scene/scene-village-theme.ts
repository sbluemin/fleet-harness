/** 마을 테마 판정과 정체성 톤 팔레트. */

import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";

import type { WorldDistrictSpec, WorldVillageBiome, WorldVillageSpec } from "../../../shared/world-types.js";

export type EffectiveVillageTheme = WorldVillageBiome | "snow";

interface RoofTonePreset {
  readonly dl: number;
  readonly satScale: number;
  readonly undertoneHex: number;
  readonly undertoneMix: number;
}

const SNOW_THEME_RE = /설원|눈꽃|겨울|빙하|극지|설산|snow|winter|frost|glacier|ice|arctic/iu;
const AUTUMN_THEME_RE = /가을|단풍|낙엽|황혼|autumn|fall|maple|harvest/iu;
const SAKURA_THEME_RE = /벚꽃|사쿠라|봄꽃|화원|sakura|blossom|cherry/iu;
const CITADEL_THEME_RE = /성채|요새|시타델|citadel|fortress|castle|bastion/iu;

export const TONE_ROOF_HEX: Readonly<Record<IdentityTone, number>> = {
  crimson: 0xd94854,
  amber: 0xe58e1a,
  moss: 0x4ba85c,
  teal: 0x249e97,
  cerulean: 0x368be0,
  indigo: 0x5c62d6,
  plum: 0xb850c4,
  rose: 0xdc5888,
};

/** 고티어(Tier 4~5) 마을 지붕의 건물별 은은한 명도·채도·온기(슬레이트/테라코타) 변주 프리셋 */
const HIGH_TIER_ROOF_PRESETS: readonly RoofTonePreset[] = [
  { dl: 0.0, satScale: 0.94, undertoneHex: 0x6b7280, undertoneMix: 0.04 },
  { dl: 0.068, satScale: 0.87, undertoneHex: 0xd08c68, undertoneMix: 0.14 },
  { dl: -0.068, satScale: 0.84, undertoneHex: 0x556073, undertoneMix: 0.16 },
  { dl: -0.03, satScale: 0.9, undertoneHex: 0xb56648, undertoneMix: 0.15 },
  { dl: 0.046, satScale: 0.84, undertoneHex: 0x8f97a6, undertoneMix: 0.12 },
];

export const TONE_CRYSTAL_HEX: Readonly<Record<IdentityTone, number>> = {
  crimson: 0xfb7185,
  amber: 0xfbbf24,
  moss: 0x4ade80,
  teal: 0x2dd4bf,
  cerulean: 0x38bdf8,
  indigo: 0x818cf8,
  plum: 0xe879f9,
  rose: 0xf472b6,
};

/**
 * 사용자 수동 바이옴 지정(`sakura`/`autumn`/`citadel`)이 없을 때(`meadow`),
 * 마을·사령관 이름 키워드와 조화되는 기본 테마 팔레트를 도출한다(수동 전환 100% 호환).
 */
export function resolveEffectiveVillageTheme(
  village: Pick<WorldVillageSpec, "biome" | "label">,
): EffectiveVillageTheme {
  if (village.biome !== "meadow") return village.biome;
  const label = village.label;
  if (SNOW_THEME_RE.test(label)) return "snow";
  if (AUTUMN_THEME_RE.test(label)) return "autumn";
  if (SAKURA_THEME_RE.test(label)) return "sakura";
  if (CITADEL_THEME_RE.test(label)) return "citadel";
  return "meadow";
}

interface VillageMasonry {
  /** 석조 정문에 곱하는 색. */
  readonly gate: number;
  /** 담 몸체·기둥·갓돌에 곱하는 색. */
  readonly wall: number;
  readonly post: number;
  readonly coping: number;
  /** 저등급 울타리의 기둥·가로대에 곱하는 색. */
  readonly fence: number;
  /** 회벽 집에 차례로 돌려 쓰는 색. */
  readonly plaster: readonly number[];
}

/** 테마가 담·정문·집벽에서 바로 읽히게 하는 석재·회벽 팔레트. 지붕과 깃발의 사령관 색은 건드리지 않는다. */
export const VILLAGE_MASONRY: Readonly<Record<EffectiveVillageTheme, VillageMasonry>> = {
  meadow: {
    gate: 0xffeed0, wall: 0xffcb80, post: 0xffe0a8, coping: 0xffefcc, fence: 0xffffff,
    plaster: [0xffffff, 0xffcfae, 0xbfeccb, 0xbcdcff, 0xffeaa0],
  },
  sakura: {
    gate: 0xfff0ea, wall: 0xfffaf4, post: 0xffe2da, coping: 0xfff4f0, fence: 0xffe3dc,
    plaster: [0xffffff, 0xffc2d4, 0xffe2d0, 0xe6c8f4],
  },
  autumn: {
    gate: 0xf9cf9c, wall: 0xdf9f6d, post: 0xf0c08c, coping: 0xffe4c0, fence: 0xe9a87a,
    plaster: [0xffe2b4, 0xffc09a, 0xfff0d4, 0xffc6b6],
  },
  citadel: {
    gate: 0xf6eedd, wall: 0xb9caee, post: 0xf0ead9, coping: 0xfaf5e8, fence: 0xdfe4f0,
    plaster: [0xf4f2ff, 0xcfd8fa, 0xfff0d4],
  },
  snow: {
    gate: 0xe2f0ff, wall: 0xc4def7, post: 0xe0efff, coping: 0xf6fbff, fence: 0xe4eef8,
    plaster: [0xffffff, 0xb8dcff, 0xd0f0ee, 0xd2ccfa],
  },
};

/** 정문 기둥과 진입로 끝점이 같은 문턱을 사용한다. */
export function villageGateRadius(v: WorldVillageSpec): number {
  return v.radius - 0.25;
}

export function isStonePavedVillage(v: WorldVillageSpec): boolean {
  return v.overallTier >= 3 || resolveEffectiveVillageTheme(v) === "citadel";
}

/**
 * 사령관 정체성 색상은 분명히 유지하면서 고티어(Tier 4~5) 마을 지붕에
 * 건물별 결정적 ±6~8% 명도·채도 완화와 은은한 슬레이트/테라코타 언더톤을 부여한다.
 */
export function resolveDistrictRoofTintHex(
  baseHex: number,
  districtIndex: number,
  d: WorldDistrictSpec,
  villageOverallTier: number,
): number {
  if (d.tier < 1 || (villageOverallTier < 4 && d.tier < 4)) {
    return baseHex;
  }
  const r = ((baseHex >> 16) & 0xff) / 255;
  const g = ((baseHex >> 8) & 0xff) / 255;
  const b = (baseHex & 0xff) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) * 0.5;
  if (max !== min) {
    const delta = max - min;
    s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
    if (max === r) h = ((g - b) / delta + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / delta + 2) / 6;
    else h = ((r - g) / delta + 4) / 6;
  }

  let idHash = 0;
  for (let i = 0; i < d.theaterId.length; i += 1) {
    idHash = ((idHash * 31) + d.theaterId.charCodeAt(i)) | 0;
  }
  const preset = HIGH_TIER_ROOF_PRESETS[Math.abs(districtIndex) % HIGH_TIER_ROOF_PRESETS.length]!;
  const microL = (((Math.abs(idHash) % 9) / 8) - 0.5) * 0.02;
  const nextS = Math.max(0, Math.min(1, s * preset.satScale));
  const nextL = Math.max(0.18, Math.min(0.84, l + preset.dl + microL));

  let r1 = nextL;
  let g1 = nextL;
  let b1 = nextL;
  if (nextS > 0) {
    const q = nextL < 0.5 ? nextL * (1 + nextS) : nextL + nextS - nextL * nextS;
    const p = 2 * nextL - q;
    const hueToRgb = (tRaw: number): number => {
      let t = tRaw;
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    r1 = hueToRgb(h + 1 / 3);
    g1 = hueToRgb(h);
    b1 = hueToRgb(h - 1 / 3);
  }

  const ur = ((preset.undertoneHex >> 16) & 0xff) / 255;
  const ug = ((preset.undertoneHex >> 8) & 0xff) / 255;
  const ub = (preset.undertoneHex & 0xff) / 255;
  const mix = preset.undertoneMix;
  const rr = Math.max(0, Math.min(255, Math.round((r1 * (1 - mix) + ur * mix) * 255)));
  const rg = Math.max(0, Math.min(255, Math.round((g1 * (1 - mix) + ug * mix) * 255)));
  const rb = Math.max(0, Math.min(255, Math.round((b1 * (1 - mix) + ub * mix) * 255)));
  return (rr << 16) | (rg << 8) | rb;
}
