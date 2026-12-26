import type { ActivityLocalizedText } from "../activity-contract.js";

export const BOAT_COPY = {
  boardPrompt: {
    ko: "E · 나룻배 타기",
    en: "E · Board Rowboat",
  },
  rideBanner: {
    ko: "습지 나룻배 · WASD 노 젓기 · Shift 빠르게 · Space 초롱불 · E 내리기",
    en: "Marsh Rowboat · WASD Row · Shift Brisk · Space Lantern · E Dismount",
  },
  lanternChimeNight: {
    ko: "초롱불이 흔들리자 반딧불이 나룻배 주위로 모여듭니다.",
    en: "The bow lantern sways and fireflies gather around the boat.",
  },
  lanternChimeDay: {
    ko: "노 끝에서 잔잔한 물결이 번져 나갑니다.",
    en: "Gentle ripples spread outward from the oars.",
  },
} as const satisfies Record<string, ActivityLocalizedText>;
