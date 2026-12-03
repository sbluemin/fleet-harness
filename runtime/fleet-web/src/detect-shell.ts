/**
 * `fleet-web` 진입점의 옛 셸 판별(계약 9절).
 *
 * 공용 화면(`fleet-screen`)에는 플랫폼 판별을 둘 수 없지만, `/console/` 문서를 서빙받는
 * 웹 진입점은 옛 Desktop 셸·옛 모바일 앱·일반 브라우저를 동기적으로 갈라 알맞은 자리를 고른다.
 */

export type WebShellKind = "web" | "desktop-legacy" | "mobile-legacy";
export type DesktopPlatform = "darwin" | "win32" | "linux";

const MOBILE_LEGACY_UA = /(?:^|\s)FleetMobile\/\d/u;
const DESKTOP_LEGACY_UA = /\bElectron\//u;

export function detectWebShell(userAgent: string): WebShellKind {
  if (MOBILE_LEGACY_UA.test(userAgent)) return "mobile-legacy";
  if (DESKTOP_LEGACY_UA.test(userAgent)) return "desktop-legacy";
  return "web";
}

export function detectDesktopPlatform(userAgent: string): DesktopPlatform {
  if (userAgent.includes("Windows")) return "win32";
  if (userAgent.includes("Mac OS X")) return "darwin";
  return "linux";
}
