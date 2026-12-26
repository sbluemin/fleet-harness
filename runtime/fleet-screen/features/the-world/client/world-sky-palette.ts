import type { WorldTimeMode, WorldWeatherMode } from "../shared/world-types.js";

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

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function hexToRgb(hex: number): Rgb {
  return {
    r: (hex >> 16) & 0xff,
    g: (hex >> 8) & 0xff,
    b: hex & 0xff,
  };
}

function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = Math.max(0, Math.min(1, t));
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
  };
}

function rgbToHex(c: Rgb): string {
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${ch(c.r)}${ch(c.g)}${ch(c.b)}`;
}

function rgbLuma(c: Rgb): number {
  return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
}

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

export interface WorldEntrySkyPalette {
  readonly phase: WorldHudSkyPhase;
  readonly gradient: string;
  readonly inkTone: "dark" | "light";
  readonly ink: string;
  readonly track: string;
  readonly fill: string;
  readonly glint: string;
  readonly hover: string;
  readonly showStars: boolean;
  readonly starOpacity: number;
  readonly cloudGradient: string;
  readonly cloudOpacityScale: number;
}

const RGB_DAY_TOP = hexToRgb(SKY_TOP_DAY);
const RGB_DAY_HOR = hexToRgb(SKY_HOR_DAY);
const RGB_SUNSET_TOP = hexToRgb(SKY_TOP_SUNSET);
const RGB_SUNSET_HOR = hexToRgb(SKY_HOR_SUNSET);
const RGB_NIGHT_TOP = hexToRgb(SKY_TOP_NIGHT);
const RGB_NIGHT_HOR = hexToRgb(SKY_HOR_NIGHT);
const RGB_RAIN_TOP = hexToRgb(SKY_TOP_RAIN);
const RGB_RAIN_HOR = hexToRgb(SKY_HOR_RAIN);
const RGB_SNOW_TOP = hexToRgb(SKY_TOP_SNOW);
const RGB_SNOW_HOR = hexToRgb(SKY_HOR_SNOW);
const RGB_SAKURA_HOR = hexToRgb(SKY_HOR_SAKURA);

/**
 * 진입 화면 하늘 베일용 그라데이션·글자 대비·구름/별 표현을 월드의 실제 하늘색에서 계산한다.
 */
export function resolveEntrySkyPalette(
  timeMode: WorldTimeMode,
  weatherMode: WorldWeatherMode,
  now = new Date(),
): WorldEntrySkyPalette {
  const phase = resolveWorldHudSkyPhase(timeMode, now);
  const blend = resolveWorldSkyBlend(timeMode, 0, now);

  let top: Rgb;
  let horizon: Rgb;
  let night: number;
  if (blend <= 0.5) {
    const k = blend * 2;
    top = lerpRgb(RGB_DAY_TOP, RGB_SUNSET_TOP, k);
    horizon = lerpRgb(RGB_DAY_HOR, RGB_SUNSET_HOR, k);
    night = k * 0.38;
  } else {
    const k = (blend - 0.5) * 2;
    top = lerpRgb(RGB_SUNSET_TOP, RGB_NIGHT_TOP, k);
    horizon = lerpRgb(RGB_SUNSET_HOR, RGB_NIGHT_HOR, k);
    night = 0.38 + k * 0.62;
  }

  const dayWeight = 1.0 - night * 0.65;
  const duskWeight = Math.max(0, 1 - Math.abs(night - 0.38) / 0.38);

  if (weatherMode === "rain") {
    top = lerpRgb(top, RGB_RAIN_TOP, 0.78 * dayWeight);
    horizon = lerpRgb(horizon, RGB_RAIN_HOR, 0.72 * dayWeight * (1.0 - duskWeight * 0.5));
  } else if (weatherMode === "snow") {
    top = lerpRgb(top, RGB_SNOW_TOP, 0.36 * dayWeight);
    horizon = lerpRgb(horizon, RGB_SNOW_HOR, 0.42 * dayWeight);
  } else if (weatherMode === "sakura") {
    horizon = lerpRgb(horizon, RGB_SAKURA_HOR, 0.24 * dayWeight);
  }

  // 3D 스카이 셰이더의 지평선 대기 밝기(낮의 연한 수평선 안개·밤의 달빛 미스트)에 맞춘 하단/중간 색
  const bottom = night >= 0.75
    ? {
      r: Math.min(255, horizon.r * 1.18 + 3),
      g: Math.min(255, horizon.g * 1.2 + 5),
      b: Math.min(255, horizon.b * 1.18 + 6),
    }
    : night <= 0.15 && weatherMode === "clear"
      ? lerpRgb(horizon, { r: 214, g: 238, b: 255 }, 0.62)
      : horizon;

  const midStop = night >= 0.75 ? "55%" : "46%";
  const mid = lerpRgb(top, bottom, night >= 0.75 ? 0.42 : 0.54);

  const gradient = `linear-gradient(${rgbToHex(top)}, ${rgbToHex(mid)} ${midStop}, ${rgbToHex(bottom)})`;
  const midLuma = rgbLuma(mid);
  const inkTone: "dark" | "light" = phase === "day" && midLuma >= 0.48 ? "dark" : "light";
  const showStars = night >= 0.65;
  const starOpacity = weatherMode === "rain" ? 0.38 : 1;

  // 구름 틴트: 낮=맑은 흰 구름, 노을=따뜻한 살구빛 구름, 비=차분한 회청 구름, 눈=포근한 서리 구름
  let cloudColorRgb = "255, 255, 255";
  let cloudOpacityScale = 1;
  if (phase === "sunset") {
    cloudColorRgb = weatherMode === "rain" ? "204, 186, 198" : "255, 224, 196";
    cloudOpacityScale = weatherMode === "rain" ? 0.52 : 0.7;
  } else if (weatherMode === "rain") {
    cloudColorRgb = "224, 234, 245";
    cloudOpacityScale = 0.65;
  } else if (weatherMode === "snow") {
    cloudColorRgb = "248, 252, 255";
    cloudOpacityScale = 0.85;
  }

  const cloudGradient = `radial-gradient(closest-side, rgba(${cloudColorRgb}, 0.95), rgba(${cloudColorRgb}, 0.5) 55%, transparent)`;
  const isDarkInk = inkTone === "dark";

  return {
    phase,
    gradient,
    inkTone,
    ink: isDarkInk ? "#07264a" : "#eef4ff",
    track: isDarkInk ? "rgba(7, 38, 74, 0.2)" : "rgba(255, 255, 255, 0.22)",
    fill: isDarkInk ? "#07264a" : "#eef4ff",
    glint: isDarkInk ? "#59b4ff" : "#7fc4ff",
    hover: isDarkInk ? "rgba(255, 255, 255, 0.35)" : "rgba(255, 255, 255, 0.12)",
    showStars,
    starOpacity,
    cloudGradient,
    cloudOpacityScale,
  };
}
