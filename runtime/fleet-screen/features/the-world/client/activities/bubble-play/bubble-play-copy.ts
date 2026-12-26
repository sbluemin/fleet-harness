import type { ConsoleLocale } from "@fleet-console/i18n";

import { pickActivityText, type ActivityLocalizedText } from "../activity-contract.js";

/**
 * 해바라기 농장 헛간 오른쪽 앞 평지 마당 (u=30, v=14).
 * 숨바꼭질 시작 자리(u=14, v=18)와 16.5m 떨어져 있으며,
 * 해바라기 밭·헛간·울타리·건초와 겹치지 않는 열린 마당이다.
 */
export const BUBBLE_PLAY_REGION_ID = "sunflower" as const;
export const BUBBLE_PLAY_LOCAL_X = -31.11;
export const BUBBLE_PLAY_LOCAL_Z = 11.31;
export const BUBBLE_PLAY_SPOT_RADIUS = 3.2;

/** 비눗방울 병과 막대를 올려 둔 나무 의자 소품 자리 (u=31.6, v=13). */
export const BUBBLE_STAND_LOCAL_X = -31.54;
export const BUBBLE_STAND_LOCAL_Z = 13.15;

/**
 * 멀리 있는 쉬는 몽글을 대여할 때 눈앞에 갑자기 나타나지 않도록
 * 헛간 동쪽 농장 길 모퉁이(장애물 없는 직선 경로, 11~14m 이격)에 두고 달려오게 하는 진입 자리들.
 */
export const BUBBLE_ARRIVAL_LOCAL_POINTS: readonly { readonly x: number; readonly z: number }[] = [
  { x: -34.65, z: 24.75 }, // u=42, v=7 (헛간 동쪽 순환 길, minPathClear=3.97m)
  { x: -36.77, z: 21.21 }, // u=41, v=11 (동쪽 농장 길 진입로, 11.4m 이격)
];

export const BUBBLE_ITEM_ID = "bubble:solution";
export const BUBBLE_RECORD_ID = "bubble:best";
export const BUBBLE_REFILL_AMOUNT = 5;
export const BUBBLE_MAX_COMFORT_STACK = 25;

export const BUBBLE_CHASE_LINES_KO = [
  "방울이다!",
  "잡을래!",
  "둥실둥실~",
  "반짝반짝해!",
] as const;

export const BUBBLE_CHASE_LINES_EN = [
  "Bubbles!",
  "I'll catch one!",
  "So floaty!",
  "Shiny!",
] as const;

export const BUBBLE_POP_LINES_KO = [
  "톡! 잡았다!",
  "헤헤, 터졌어!",
  "무지개 방울!",
] as const;

export const BUBBLE_POP_LINES_EN = [
  "Pop! Got it!",
  "Hehe, popped!",
  "Rainbow pop!",
] as const;

export const BUBBLE_PLAY_COPY = {
  spotPrompt: { ko: "E · 비눗방울 불기", en: "E · Blow Bubbles" },
  title: { ko: "비눗방울 놀이", en: "Soap Bubbles" },
  solutionLabel: { ko: "비눗방울 용액", en: "Bubble Solution" },
  blowButton: { ko: "비눗방울 불기", en: "Blow Bubbles" },
  refillButton: { ko: "병에서 담기", en: "Scoop Solution" },
  refillShort: { ko: "담기", en: "Refill" },
  closeButton: { ko: "그만하기", en: "Done" },
  emptyHint: {
    ko: "용액을 다 썼어요. 농장 병에서 새로 담아 불어 보세요.",
    en: "All used up. Scoop fresh bubble solution from the farm jar.",
  },
  readyHint: {
    ko: "불면 쉬는 몽글이 달려와 반짝이는 방울을 쫓아요.",
    en: "Blow bubbles to see resting monggles chase them.",
  },
  noRestingHint: {
    ko: "지금은 몽글들이 모두 바빠서 방울만 둥실 떠요.",
    en: "Everyone is busy right now, so only the bubbles drift by.",
  },
  bestLabel: { ko: "최고 톡톡", en: "Best Pops" },
  capRejected: {
    ko: "소지품 칸이 가득 차 더 담지 못했어요.",
    en: "Item storage is full; couldn't scoop more.",
  },
  consumeRejected: {
    ko: "남은 비눗방울 용액이 부족해요.",
    en: "Not enough bubble solution left.",
  },
  saveRejected: {
    ko: "기록 칸이 가득 차 최고 기록을 저장하지 못했어요.",
    en: "Record slots are full; couldn't save best.",
  },
} as const;

export function pickBubbleText(text: ActivityLocalizedText, locale: ConsoleLocale | undefined): string {
  return pickActivityText(text, locale);
}

export function formatSolutionCount(count: number, locale: ConsoleLocale | undefined): string {
  if (locale === "en") {
    return `${count} left`;
  }
  return `${count}회`;
}

export function formatChasingStatus(chasingCount: number, poppedInBurst: number, locale: ConsoleLocale | undefined): string {
  if (locale === "en") {
    const chasePart = chasingCount === 1
      ? "1 resting monggle chasing"
      : `${chasingCount} resting monggles chasing`;
    return poppedInBurst > 0 ? `${chasePart} · ${poppedInBurst} popped` : chasePart;
  }
  const chasePart = `쉬는 몽글 ${chasingCount}명이 쫓고 있어요`;
  return poppedInBurst > 0 ? `${chasePart} · ${poppedInBurst}개 톡!` : chasePart;
}
