import {
  isWorldAdmiralHat,
  type WorldAdmiralHat,
} from "../../workspace/shared/avatars.js";

/**
 * 「더 월드 (The World)」 전역 영속 상태 및 방향 1 모자 우선순위 공유 계약.
 *
 * 호스트(Node), 콘솔 브라우저, 데스크톱 컴패니언이 함께 소비하는 순수 TypeScript 계층이다.
 * Node 전용 API·DOM 전역·원시 파일시스템 경로는 절대 포함하지 않는다.
 */

export const THE_WORLD_CHANNEL = "the-world" as const;

export const THE_WORLD_STATE_PATH = "/api/v1/the-world/state" as const;

export const THE_WORLD_STATE_VERSION = 1 as const;

export const WORLD_WEATHER_MODES = ["clear", "sakura", "rain", "snow"] as const;
export type WorldWeatherMode = (typeof WORLD_WEATHER_MODES)[number];

/** 파일 누락·손상·잘못된 값 시 기본 외형(산타모자 미착용)으로 안전 폴백하는 기본 날씨. */
export const DEFAULT_WORLD_WEATHER_MODE: WorldWeatherMode = "clear";

export const WORLD_WEATHER_LEGACY_STORAGE_KEY = "fleet.theWorld.weatherMode.v2" as const;

export function isWorldWeatherMode(value: unknown): value is WorldWeatherMode {
  return value === "clear" || value === "sakura" || value === "rain" || value === "snow";
}

export function sanitizeWorldWeatherMode(
  raw: unknown,
  fallback: WorldWeatherMode = DEFAULT_WORLD_WEATHER_MODE,
): WorldWeatherMode {
  return isWorldWeatherMode(raw) ? raw : fallback;
}

/**
 * `~/.fleet/console/the-world/state.json` 영속 스키마(v1).
 * 2차 PR(오로라·스탬프·낚시 등)에서 최상위 선택 필드로 확장할 수 있게 원자 병합 시 미지 필드를 보존한다.
 */
export interface TheWorldPersistedState {
  readonly version: typeof THE_WORLD_STATE_VERSION;
  readonly weatherMode: WorldWeatherMode;
  readonly updatedAt: number;
}

export interface TheWorldStatePatch {
  readonly weatherMode?: WorldWeatherMode | undefined;
}

export interface TheWorldStateResponse {
  readonly state: TheWorldPersistedState;
  /** `the-world/state.json`에 명시적으로 저장되었는지 여부(1회 localStorage `ifUnset` 이관 판별용). */
  readonly persisted: boolean;
  readonly updatedAt: number;
}

export type TheWorldEvent = {
  readonly op: "state";
  readonly state: TheWorldPersistedState;
  readonly persisted: boolean;
  readonly updatedAt: number;
};

/** 3표면(더 월드·콘솔·데스크톱 컴패니언)에서 실제로 그리는 사령관 모자. `"santa"`는 파생 값이며 디스크에 저장하지 않는다. */
export type EffectiveCommodoreHat = WorldAdmiralHat | "santa" | null;

/**
 * 방향 1 사령관 모자 우선순위 단일 원천 (`선물 모자 > 날씨 산타 > 기본 외형`):
 * - 착용 가능한 선물 모자(`admiral` | `crown` | `explorer` | `flower_crown`)가 있으면 눈 날씨에도 선물 모자를 유지한다.
 * - 명시적 모자 벗김(`"none"`)은 유지한다.
 * - 선물 모자가 없는 사령관(`null` | `undefined`)은 `weatherMode === "snow"`일 때 `"santa"`를 착용하고,
 *   눈이 그치면 `null`(기본 외형: 일반 몽글 별빛 참 / 진급 퀘이커 약모 `uHat == 5`)로 복귀한다.
 */
export function resolveEffectiveCommodoreHat(
  giftHat: WorldAdmiralHat | null | undefined,
  weatherMode: WorldWeatherMode | null | undefined,
): EffectiveCommodoreHat {
  if (isWorldAdmiralHat(giftHat)) {
    return giftHat;
  }
  return weatherMode === "snow" ? "santa" : null;
}

/**
 * 사령관이 머리 위 모자(착용 가능한 선물 모자 또는 눈 날씨 산타모자)를 쓰고 있는지 판정한다.
 * 데스크톱 컴패니언 `?`/`!` 배지 여백(`hasHat`) 등 머리 위 여백 계산의 단일 기준이다.
 */
export function hasCommodoreHatClearance(
  giftHat: WorldAdmiralHat | null | undefined,
  weatherMode: WorldWeatherMode | null | undefined,
): boolean {
  const effective = resolveEffectiveCommodoreHat(giftHat, weatherMode);
  return effective !== null && effective !== "none";
}
