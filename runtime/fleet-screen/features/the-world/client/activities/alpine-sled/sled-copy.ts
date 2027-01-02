import { pickActivityText, type ActivityLocalizedText } from "../activity-contract.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import type { SledRouteId } from "./sled-courses.js";

export const SLED_SPOT_SUMMIT_PROMPT: ActivityLocalizedText = {
  ko: "정상 눈썰매 타기",
  en: "Ride Summit Sled",
};

export const SLED_SPOT_SHELTER_PROMPT: ActivityLocalizedText = {
  ko: "대피소 눈썰매 타기",
  en: "Ride Shelter Sled",
};

export const SLED_RIDE_BANNER_FALLBACK: ActivityLocalizedText = {
  ko: "고산 눈썰매 · W/S 가속·멈춤 · A/D 조향 · Space 점프",
  en: "Alpine Sled · W/S Speed/Brake · A/D Steer · Space Hop",
};

export interface SledRouteCopy {
  readonly name: ActivityLocalizedText;
  readonly description: ActivityLocalizedText;
  readonly distanceLabel: ActivityLocalizedText;
}

export const SLED_ROUTE_COPY: Readonly<Record<SledRouteId, SledRouteCopy>> = {
  "summit-trail": {
    name: { ko: "산길 본선 코스", en: "Main Alpine Trail" },
    description: {
      ko: "전망대 능선에서 눈사람·대피소·얼음 문·나무다리를 지나 산기슭까지 미끄러집니다.",
      en: "Carve the full mountain spiral from the summit ridge through the Ice Arch and wooden bridge.",
    },
    distanceLabel: { ko: "약 426m", en: "~426m" },
  },
  "summit-chute": {
    name: { ko: "서쪽 활강로 지름길", en: "West Timber Chute" },
    description: {
      ko: "대피소 갈림길에서 왼쪽 나무 활강로로 꺾어 서쪽 들판까지 단숨에 내려옵니다.",
      en: "Steer left at the Shelter fork onto the elevated timber chute for a fast drop to the west meadow.",
    },
    distanceLabel: { ko: "약 224m", en: "~224m" },
  },
  "shelter-chute": {
    name: { ko: "대피소 활강로 직행", en: "Shelter Chute Express" },
    description: {
      ko: "대피소 광장에서 곧바로 서쪽 나무 활강로를 타고 서쪽 들판으로 내려갑니다.",
      en: "Drop straight from Shelter Plaza down the west timber toboggan chute to the west meadow.",
    },
    distanceLabel: { ko: "약 56m", en: "~56m" },
  },
  "shelter-trail": {
    name: { ko: "대피소 하단 산길", en: "Lower Alpine Trail" },
    description: {
      ko: "대피소에서 얼음 동굴 벽과 얼음 문, 나무다리를 거쳐 산기슭 들머리까지 내려옵니다.",
      en: "Ride past the Ice Gallery, under the Ice Arch, and across the wooden bridge to the foot gate.",
    },
    distanceLabel: { ko: "약 261m", en: "~261m" },
  },
};

export const SLED_UI_COPY = {
  title: { ko: "고산 눈썰매", en: "Alpine Sledding" },
  subtitleSummit: {
    ko: "내려오다 대피소 갈림길에서 길을 바꿀 수 있어요.",
    en: "You can switch routes at the shelter fork.",
  },
  subtitleShelter: {
    ko: "왼쪽은 가파른 활강로, 오른쪽은 산길이에요.",
    en: "Steep chute on the left, trail on the right.",
  },
  bestTimePrefix: { ko: "최고 기록", en: "Best" },
  startButton: { ko: "눈썰매 타기", en: "Launch Sled" },
  controlsHint: {
    ko: "W/Shift 빠르게 · S 멈추기 · A/D 방향 · Space 점프",
    en: "W/Shift faster · S stop · A/D steer · Space hop",
  },
  finishTitle: { ko: "완주!", en: "Run Complete!" },
  finishNewBest: { ko: "새 최고 기록", en: "New Personal Best" },
  statTime: { ko: "소요 시간", en: "Time" },
  statTopSpeed: { ko: "최고 속도", en: "Top Speed" },
  statGates: { ko: "통과 깃발", en: "Gates" },
  rideAgain: { ko: "다시 타기", en: "Ride Again" },
  dismountHere: { ko: "여기서 내리기", en: "Step Off Here" },
  toastForkChute: { ko: "서쪽 활강로 진입!", en: "Entered the West Timber Chute!" },
  toastForkTrail: { ko: "산길 본선으로 계속 내려갑니다", en: "Continuing on the Main Alpine Trail" },
  toastFinishTrail: { ko: "산기슭 도착! 고산 눈썰매 완주", en: "Arrived at the foothill gate!" },
  toastFinishChute: { ko: "서쪽 들판 도착! 활강로 완주", en: "Landed in the West Meadow!" },
  toastStopped: { ko: "눈썰매를 멈추고 안전하게 내렸습니다", en: "Stopped and stepped off safely" },
} as const;

export function formatRunDuration(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const mins = Math.floor(clamped / 60);
  const rem = clamped - mins * 60;
  return mins > 0 ? `${mins}:${rem.toFixed(1).padStart(4, "0")}` : `${rem.toFixed(1)}s`;
}

export function formatSledBannerText(
  speedMps: number,
  options: {
    readonly nearFork: boolean;
    readonly onChute: boolean;
    readonly stopped: boolean;
  },
): ActivityLocalizedText {
  // 2 km/h 단위로 반올림해 React 배너 갱신 빈도를 최소화한다.
  const kmh = Math.round((Math.max(0, speedMps) * 3.6) / 2) * 2;
  if (options.stopped) {
    return {
      ko: "정지 · W 다시 출발",
      en: "Sled stopped · W to glide",
    };
  }
  if (options.nearFork) {
    return {
      ko: `${kmh} km/h · 갈림길: A 서쪽 활강로 / D 산길 본선`,
      en: `${kmh} km/h · Fork ahead: A West Chute / D Main Trail`,
    };
  }
  if (options.onChute) {
    return {
      ko: `${kmh} km/h · 서쪽 활강로 · S 멈춤`,
      en: `${kmh} km/h · West Timber Chute · S Brake`,
    };
  }
  return {
    ko: `${kmh} km/h · 산길 눈썰매 · S 멈춤`,
    en: `${kmh} km/h · Alpine Trail · S Brake`,
  };
}

export function pickSledText(text: ActivityLocalizedText, locale: ConsoleLocale | undefined): string {
  return pickActivityText(text, locale);
}
