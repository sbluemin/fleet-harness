/**
 * 제독 무대의 테마 감지 및 사령관 정체성 톤 → 선체 셰이더/CSS 색 변환 도우미.
 */
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { PLUSH_VIVID_TONES, type MongleRgb } from "@fleet-console/ui/mongle-3d-glsl";

export function isLightThemeDocument(): boolean {
  return typeof document !== "undefined" && document.documentElement?.dataset?.theme === "light";
}

export function subscribeLightTheme(listener: (isLight: boolean) => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
    return () => {};
  }
  let current = isLightThemeDocument();
  const observer = new MutationObserver(() => {
    const next = isLightThemeDocument();
    if (next === current) return;
    current = next;
    listener(next);
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => observer.disconnect();
}

export function isReducedMotionPreferred(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** sRGB [0..1] 3채널을 선형 RGB로 변환해 함선 셰이더 `uHue`에 넘긴다. */
export function toneToLinearRgb(tone: IdentityTone): readonly [number, number, number] {
  const rgb: MongleRgb = PLUSH_VIVID_TONES[tone] ?? PLUSH_VIVID_TONES.amber;
  return [rgb[0] ** 2.2, rgb[1] ** 2.2, rgb[2] ** 2.2];
}

/** sRGB [0..1] 3채널을 0..255 정수로 변환해 출항 컷인 함영 생성에 넘긴다. */
export function toneToRgb255(tone: IdentityTone): readonly [number, number, number] {
  const rgb: MongleRgb = PLUSH_VIVID_TONES[tone] ?? PLUSH_VIVID_TONES.amber;
  return [Math.round(rgb[0] * 255), Math.round(rgb[1] * 255), Math.round(rgb[2] * 255)];
}

/** 정체성 톤에 대응하는 `theme.css`의 CSS 변수 참조. */
export function toneToCssVar(tone: IdentityTone): string {
  return `var(--id-${tone})`;
}
