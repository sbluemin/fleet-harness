/**
 * 7 모닥불 간식 — 굽기 타이밍 게이지 판정 로직.
 *
 * - 0..1 진행도에서 구간을 나눠 "굽는 때를 맞춰 꺼내는" 손맛을 만든다.
 * - 덜 익음(`raw`)에서 꺼내면 재료를 소비하지 않고 다시 구울 수 있다.
 * - 딱 알맞음(`perfect`)에서 꺼내면 2개를 얻고, 살짝 탄(`charred`) 구간은 불향 바삭 꼬치가 된다.
 */

import type { ActivityText, RoastDoneness } from "./catalog.js";

export interface RoastZoneBounds {
  readonly rawEnd: number;
  readonly toastyEarlyEnd: number;
  readonly perfectEnd: number;
  readonly toastyLateEnd: number;
}

export const ROAST_ZONE_BOUNDS: RoastZoneBounds = {
  rawEnd: 0.34,
  toastyEarlyEnd: 0.56,
  perfectEnd: 0.74,
  toastyLateEnd: 0.87,
};

/** 0 -> 1 까지 걸리는 기본 굽기 시간(ms). */
export const ROAST_CYCLE_DURATION_MS = 3400;

export function evaluateRoastDoneness(progress01: number): RoastDoneness {
  const clamped = Math.max(0, Math.min(1, progress01));
  if (clamped < ROAST_ZONE_BOUNDS.rawEnd) return "raw";
  if (clamped < ROAST_ZONE_BOUNDS.toastyEarlyEnd) return "toasty";
  if (clamped < ROAST_ZONE_BOUNDS.perfectEnd) return "perfect";
  if (clamped < ROAST_ZONE_BOUNDS.toastyLateEnd) return "toasty";
  return "charred";
}

export interface DonenessMeta {
  readonly doneness: RoastDoneness;
  readonly label: ActivityText;
  readonly summary: ActivityText;
  readonly tone: "cerulean" | "amber" | "moss" | "plum";
}

export const DONENESS_META: Readonly<Record<RoastDoneness, DonenessMeta>> = {
  raw: {
    doneness: "raw",
    label: { ko: "덜 익음", en: "Still Raw" },
    summary: {
      ko: "아직 차가워요! 재료는 그대로 두었으니 조금 더 구워 볼까요?",
      en: "Still cool! Your ingredients are safe — roast a little longer.",
    },
    tone: "cerulean",
  },
  toasty: {
    doneness: "toasty",
    label: { ko: "노릇노릇", en: "Nicely Toasty" },
    summary: {
      ko: "따끈하고 노릇하게 잘 구워졌어요! (1개 완성)",
      en: "Warm and nicely toasted! (1 snack made)",
    },
    tone: "amber",
  },
  perfect: {
    doneness: "perfect",
    label: { ko: "딱 알맞음!", en: "Golden Perfect!" },
    summary: {
      ko: "완벽한 불 조절이에요! 넉넉하게 2개 구워졌어요!",
      en: "Spot-on timing! You roasted 2 golden snacks!",
    },
    tone: "moss",
  },
  charred: {
    doneness: "charred",
    label: { ko: "바삭 그을림", en: "Smoky Charred" },
    summary: {
      ko: "겉이 바삭하게 그을렸어요! 불향을 좋아하는 몽글에게 딱일지도 몰라요.",
      en: "Crisp and smoky! Some Monggles secretly love this charred crunch.",
    },
    tone: "plum",
  },
};
