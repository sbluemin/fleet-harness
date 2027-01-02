import type { WorldTimeMode } from "../shared/world-types.js";

/**
 * 더 월드 3D 스카이돔(`sky-and-lighting.ts`)과 경량 진입 하늘 베일(`index.tsx`)이
 * 공유하는 하늘색 기준값·시간대 판정 모듈.
 *
 * Three.js 의존성 없이 순수 수학만 담아 진입 전 메인 번들 크기를 늘리지 않는다.
 */

export type WorldHudSkyPhase = "day" | "sunset" | "night";

export const SKY_TOP_DAY = 0x2b91fa;
export const SKY_HOR_DAY = 0xa4dbff;
export const SKY_TOP_SUNSET = 0x47307a;
export const SKY_HOR_SUNSET = 0xfd9460;
export const SKY_TOP_NIGHT = 0x0a1532;
export const SKY_HOR_NIGHT = 0x1a2d4f;

export const SKY_TOP_RAIN = 0x52739c;
export const SKY_HOR_RAIN = 0x9fb8d1;
export const SKY_TOP_SNOW = 0x76a4d6;
export const SKY_HOR_SNOW = 0xdceeff;
export const SKY_HOR_SAKURA = 0xffe9f3;

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * 3D 스카이돔과 동일한 시간대 블렌드 값(0=낮, 0.5=노을, 1=밤)을 계산한다.
 */
export function resolveWorldSkyBlend(
  mode: WorldTimeMode,
  elapsedSec = 0,
  now?: Date,
): number {
  if (mode === "day") return 0.0;
  if (mode === "sunset") return 0.5;
  if (mode === "night") return 1.0;
  if (mode === "cycle") return 0.5 - 0.5 * Math.cos(elapsedSec * 0.24);
  const d = now ?? new Date();
  const hour = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
  if (hour >= 8.5 && hour <= 16.5) return 0.0;
  if (hour > 16.5 && hour < 18.5) return smoothstep01((hour - 16.5) / 2.0) * 0.5;
  if (hour >= 18.5 && hour < 20.5) return 0.5 + smoothstep01((hour - 18.5) / 2.0) * 0.5;
  if (hour >= 5.0 && hour < 6.5) return 1.0 - smoothstep01((hour - 5.0) / 1.5) * 0.5;
  if (hour >= 6.5 && hour < 8.5) return 0.5 * (1.0 - smoothstep01((hour - 6.5) / 2.0));
  return 1.0;
}

/**
 * 사이드바·HUD 테마 토큰에 쓰이는 이산 하늘 시간대(`day` | `sunset` | `night`)를 반환한다.
 */
export function resolveWorldHudSkyPhase(
  timeMode: WorldTimeMode,
  now = new Date(),
): WorldHudSkyPhase {
  if (timeMode === "day") return "day";
  if (timeMode === "sunset") return "sunset";
  if (timeMode === "night") return "night";
  if (timeMode === "cycle") return "day";
  const hour = now.getHours() + now.getMinutes() / 60;
  if (hour >= 8.5 && hour <= 16.5) return "day";
  if ((hour > 16.5 && hour < 19.5) || (hour >= 5.5 && hour < 8.5)) return "sunset";
  return "night";
}
