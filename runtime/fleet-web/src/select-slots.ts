import { detectDesktopPlatform, detectWebShell, type WebShellKind } from "./detect-shell.js";
import { createDesktopLegacySlots, type CreateDesktopLegacySlotsOptions } from "./compat/desktop-legacy/index.js";
import { createMobileLegacySlots, type CreateMobileLegacySlotsOptions } from "./compat/mobile-legacy/index.js";
import { createWebSlots, type CreateWebSlotsOptions, type WebSlotsHandle } from "./web-slots.js";

export interface SelectWebSlotsOptions {
  /** 생략 시 진입점에서 `navigator.userAgent`를 1회 읽는다. */
  readonly userAgent?: string;
  readonly web?: CreateWebSlotsOptions;
  readonly desktopLegacy?: CreateDesktopLegacySlotsOptions;
  readonly mobileLegacy?: CreateMobileLegacySlotsOptions;
}

export interface SelectedWebSlotsHandle extends WebSlotsHandle {
  readonly kind: WebShellKind;
}

/**
 * `fleet-web` 진입점 전용 자리 묶음 선택기(계약 9절).
 * 플랫폼 판별(`navigator.userAgent`)은 이 진입점 경로에만 존재하며 공용 화면(`fleet-screen`)에는 없다.
 */
export function selectWebSlots(options: SelectWebSlotsOptions = {}): SelectedWebSlotsHandle {
  const userAgent = options.userAgent
    ?? (typeof navigator !== "undefined" && typeof navigator.userAgent === "string" ? navigator.userAgent : "");
  const kind = detectWebShell(userAgent);
  if (kind === "mobile-legacy") {
    const handle = createMobileLegacySlots({
      userAgent,
      ...options.mobileLegacy,
    });
    return { kind, ...handle };
  }
  if (kind === "desktop-legacy") {
    const handle = createDesktopLegacySlots({
      platform: detectDesktopPlatform(userAgent),
      ...options.desktopLegacy,
    });
    return { kind, ...handle };
  }
  const handle = createWebSlots(options.web);
  return { kind, ...handle };
}
