import type { ConsoleLocale } from "@fleet-console/i18n";

import { pickActivityText, type ActivityLocalizedText } from "../activity-contract.js";

export type StonePresetId = "flat" | "thin" | "round";

export interface StonePreset {
  readonly id: StonePresetId;
  readonly label: ActivityLocalizedText;
  readonly hint: ActivityLocalizedText;
  readonly gaugeSpeed: number;
  readonly sweetHalfWidth: number;
  readonly goodHalfWidth: number;
  readonly maxSkips: number;
  readonly minGoodSkips: number;
  readonly firstHopDist: number;
  readonly colorHex: number;
}

/**
 * 반딧불 습지 동쪽 나무다리 입구 남측 자갈 물가 (u=54.5, v=-4.5).
 * 나룻배 부두(u=20, v=23, v > centerV) 건너편(v < centerV) 열린 물가로 배와 겹치지 않고,
 * 부들 군락(|v|>=5)과 수중 버드나무(u=29, v=-12)를 피해 열린 수면 위로 바로 던진다.
 * 반경을 좁게 두어 주변 상호작용을 가리지 않는다.
 */
export const STONE_SKIP_REGION_ID = "wetland" as const;
export const STONE_SKIP_LOCAL_X = 35.36;
export const STONE_SKIP_LOCAL_Z = -41.72;
export const STONE_SKIP_SPOT_RADIUS = 2.6;
export const STONE_SKIP_DEFAULT_WATER_Y = 0.36;
export const STONE_SKIP_RECORD_ID = "stone_skip:best";

/** (u=54.5, v=-4.5)에서 열린 중앙 남측 수면(u 감소, v=-4.5 일정) 방향 단위 벡터 (지역 x/z 기준). */
export const STONE_SKIP_THROW_DIR_X = -0.70711;
export const STONE_SKIP_THROW_DIR_Z = 0.70711;

export const STONE_SKIP_PRESETS: readonly StonePreset[] = [
  {
    id: "flat",
    label: { ko: "납작돌", en: "Flat Slate" },
    hint: { ko: "균형 잡힌 탄성 · 최대 10회", en: "Balanced skip · up to 10" },
    gaugeSpeed: 1.32,
    sweetHalfWidth: 0.11,
    goodHalfWidth: 0.26,
    maxSkips: 10,
    minGoodSkips: 4,
    firstHopDist: 6.2,
    colorHex: 0x5c6b7a,
  },
  {
    id: "thin",
    label: { ko: "얇은 편암", en: "Thin Shale" },
    hint: { ko: "빠른 손맛 · 최대 14회", en: "Fast flick · up to 14" },
    gaugeSpeed: 1.78,
    sweetHalfWidth: 0.075,
    goodHalfWidth: 0.21,
    maxSkips: 14,
    minGoodSkips: 5,
    firstHopDist: 6.8,
    colorHex: 0x455a6d,
  },
  {
    id: "round",
    label: { ko: "둥근 자갈", en: "Smooth Pebble" },
    hint: { ko: "넓은 판정 · 최대 7회", en: "Forgiving arc · up to 7" },
    gaugeSpeed: 0.96,
    sweetHalfWidth: 0.16,
    goodHalfWidth: 0.33,
    maxSkips: 7,
    minGoodSkips: 3,
    firstHopDist: 5.4,
    colorHex: 0x7b786c,
  },
];

export function getStonePreset(id: StonePresetId): StonePreset {
  return STONE_SKIP_PRESETS.find((preset) => preset.id === id) ?? STONE_SKIP_PRESETS[0]!;
}

export const STONE_SKIP_COPY = {
  spotPrompt: { ko: "E · 물수제비 던지기", en: "E · Skip Stones" },
  title: { ko: "물수제비", en: "Stone Skipping" },
  subtitle: { ko: "반딧불 습지 자갈 물가", en: "Firefly Wetland Pebble Shore" },
  bestLabel: { ko: "내 최고 기록", en: "Personal Best" },
  bestEmpty: { ko: "기록 없음", en: "No record yet" },
  throwButton: { ko: "던지기", en: "Throw" },
  throwingButton: { ko: "튕기는 중…", en: "Skipping…" },
  closeButton: { ko: "그만하기", en: "Done" },
  hintKey: { ko: "가운데 빛나는 구간에서 Space 또는 버튼으로 던지세요", en: "Press Space or Throw in the sweet spot" },
  newRecordBadge: { ko: "새 최고 기록!", en: "New Personal Best!" },
  saveRejected: { ko: "기록 칸이 가득 차 새 기록을 저장하지 못했어요", en: "Record slots are full; couldn't save new best" },
  gradePerfect: { ko: "완벽한 각도!", en: "Perfect flick!" },
  gradeGood: { ko: "경쾌한 물결!", en: "Clean skip!" },
  gradeSoft: { ko: "살짝 퐁당", en: "Soft splash" },
  iceHint: { ko: "얼어붙은 수면 위를 미끄러지며 튕깁니다", en: "Skips across the frozen marsh surface" },
} as const;

export function pickText(text: ActivityLocalizedText, locale: ConsoleLocale | undefined): string {
  return pickActivityText(text, locale);
}

export function formatSkipCount(count: number, locale: ConsoleLocale | undefined): string {
  if (locale === "en") {
    return count === 1 ? "1 skip" : `${count} skips`;
  }
  return `${count}회`;
}

export function formatLiveBounce(count: number, locale: ConsoleLocale | undefined): string {
  if (locale === "en") {
    return count === 1 ? "1 skip!" : `${count} skips!`;
  }
  return `${count}회!`;
}
