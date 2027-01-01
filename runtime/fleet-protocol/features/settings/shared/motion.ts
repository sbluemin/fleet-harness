/**
 * Console 전역 「움직임」 단계 계약.
 *
 * - `light` (절약): 기존 가벼운 모션. 반복 모션·화면 전환을 줄이고 쉬는 아바타를 10fps, 작업 중 아바타를 30fps로 그린다.
 * - `default` (기본): 쉬거나 창이 뒤로 가면 알아서 장수를 낮춘다.
 * - `smooth` (부드럽게): 제독·사령관·단체방·좌우 목록·콘솔의 아바타를 다른 앱을 쓰는 동안에도 60fps로 그린다.
 */

export const CONSOLE_MOTION_LEVELS = ["light", "default", "smooth"] as const;

export type ConsoleMotionLevel = (typeof CONSOLE_MOTION_LEVELS)[number];

export const DEFAULT_CONSOLE_MOTION_LEVEL: ConsoleMotionLevel = "default";

export interface LegacyMotionSettingsInput {
  readonly motion?: unknown;
  readonly smoothMotion?: unknown;
  readonly lightMotion?: unknown;
  readonly lowerUnfocusedFrameRate?: unknown;
  readonly reduceMotion?: unknown;
  readonly calmAvatars?: unknown;
}

export interface LegacyMotionFields {
  readonly lightMotion: boolean;
  readonly lowerUnfocusedFrameRate: boolean;
}

export interface MotionSettingsEventPayload extends LegacyMotionFields {
  readonly motion: ConsoleMotionLevel;
}

export function isConsoleMotionLevel(value: unknown): value is ConsoleMotionLevel {
  return value === "light" || value === "default" || value === "smooth";
}

/**
 * 이전 세 옵션(`smoothMotion`, `lightMotion`, `lowerUnfocusedFrameRate`)과 더 옛 이름(`reduceMotion`, `calmAvatars`)을
 * 통합 「움직임」 세 단계로 옮긴다.
 *
 * 우선순위:
 * 1. `smoothMotion === true` -> `smooth` (가벼운 모션과 함께 켜져 있어도 부드럽게가 이긴다)
 * 2. `lightMotion === true` (또는 구 `reduceMotion`/`calmAvatars`) -> `light`
 * 3. `lowerUnfocusedFrameRate === false` -> `smooth` (비포커스 감속을 명시적으로 끈 의도를 보존하고 구서버 왕복과 1:1 대응)
 * 4. 그 밖 -> `default`
 */
export function migrateLegacyMotionLevel(input: Omit<LegacyMotionSettingsInput, "motion">): ConsoleMotionLevel {
  if (input.smoothMotion === true) return "smooth";
  const light = input.lightMotion === true
    || (input.lightMotion === undefined && (input.reduceMotion === true || input.calmAvatars === true));
  if (light) return "light";
  if (input.lowerUnfocusedFrameRate === false) return "smooth";
  return DEFAULT_CONSOLE_MOTION_LEVEL;
}

/** 새 `motion` 필드를 우선 읽고, 구서버·구설정 응답이면 이전 필드에서 파생한다. */
export function readConsoleMotionLevel(input: LegacyMotionSettingsInput): ConsoleMotionLevel {
  if (isConsoleMotionLevel(input.motion)) return input.motion;
  return migrateLegacyMotionLevel(input);
}

/** 구앱·구서버와의 호환용 파생 필드. */
export function legacyMotionFields(level: ConsoleMotionLevel): LegacyMotionFields {
  return {
    lightMotion: level === "light",
    lowerUnfocusedFrameRate: level !== "smooth",
  };
}

/** `settings:motion` 실시간 이벤트와 호환 PUT 본문에 함께 싣는 모양. */
export function motionEventPayload(level: ConsoleMotionLevel): MotionSettingsEventPayload {
  return {
    motion: level,
    ...legacyMotionFields(level),
  };
}
