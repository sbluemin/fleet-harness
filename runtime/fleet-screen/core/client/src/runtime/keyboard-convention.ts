/**
 * 기기의 OS 키보드 관례(명령 키 ⌘/Ctrl, Windows 터미널 선택 복사)만 읽는 유일한 모듈.
 *
 * 계약 6절(v0.20)과 성공 기준 1의 단일 예외다. `navigator.platform`만 읽으며,
 * 런타임(Desktop·Mobile·웹) 판별이나 UA 문자열 읽기는 하지 않는다.
 */

export type KeyboardConvention = "apple" | "windows" | "other";

export interface KeyboardPlatformSource {
  readonly platform?: string;
}

const APPLE_PLATFORM_RE = /mac|iphone|ipad|ipod/i;
const WINDOWS_PLATFORM_RE = /^win/i;

let cachedSource: KeyboardPlatformSource | null = null;
let cachedConvention: KeyboardConvention = "other";

function resolvePlatform(source?: KeyboardPlatformSource | null): KeyboardConvention {
  const target = source !== undefined ? source : (typeof navigator !== "undefined" ? navigator : null);
  if (!target) return "other";
  if (target === cachedSource) return cachedConvention;

  const platform = typeof target.platform === "string" ? target.platform : "";
  const convention: KeyboardConvention = APPLE_PLATFORM_RE.test(platform)
    ? "apple"
    : WINDOWS_PLATFORM_RE.test(platform)
      ? "windows"
      : "other";

  if (source === undefined) {
    cachedSource = target;
    cachedConvention = convention;
  }
  return convention;
}

/** 현재 기기의 OS 키보드 관례를 돌려준다. */
export function getKeyboardConvention(source?: KeyboardPlatformSource | null): KeyboardConvention {
  return resolvePlatform(source);
}

/** 주 명령 수식키가 ⌘(Meta)인지 여부. 단축키 표시·파싱·터미널 검색 단축키가 쓴다. */
export function usesAppleCommandKey(source?: KeyboardPlatformSource | null): boolean {
  return resolvePlatform(source) === "apple";
}

/** Windows 터미널의 Ctrl+Shift+C 선택 복사 관례 적용 여부. */
export function usesWindowsSelectionCopy(source?: KeyboardPlatformSource | null): boolean {
  return resolvePlatform(source) === "windows";
}

/** 단축키 안내 배지·메뉴에 표시할 주 수식키 문자열. */
export function primaryModifierLabel(source?: KeyboardPlatformSource | null): "⌘" | "Ctrl" {
  return usesAppleCommandKey(source) ? "⌘" : "Ctrl";
}
