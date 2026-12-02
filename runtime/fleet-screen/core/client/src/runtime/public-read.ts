/**
 * 서버를 거치지 않는 자격 없는 공개 읽기 GET과 그 캐시 읽기·쓰기만 담당하는 유일한 모듈.
 *
 * 계약 7절 규칙 2(`PUBLIC_READ_ADDRESSES`)와 성공 기준 1의 단일 공개 읽기 예외다.
 * `PUBLIC_READ_ADDRESSES`에 등재된 주소로의 자격 없는 `GET`(`credentials: "omit"`)과
 * 기기 저장소(`storage.device`) 캐시만 다루며, 서버 요청·쿠키·인증·소켓은 다루지 않는다.
 */

import { PUBLIC_READ_ADDRESSES } from "@fleet-console/protocol/api/public-addresses";
import { getTransitionalSlots, getTransitionalStorage } from "./transitional/index.js";

const GITHUB_STARS_API_URL = PUBLIC_READ_ADDRESSES[0];
const GITHUB_STARS_CACHE_KEY = "fleet-console.github-stars";
const GITHUB_STARS_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * 계약 7절 규칙 2: 모바일(`layout === "compact"`) 문서는 `connect-src`를 앱 출처 하나로
 * 고정하므로 공개 읽기 GET을 발행하지 않는다.
 */
export function isPublicReadDisabledForLayout(): boolean {
  return getTransitionalSlots()?.shell.layout === "compact";
}

/** 기기 저장소 캐시에서 마지막으로 기록한 GitHub 별 수를 읽는다. 없거나 손상됐으면 null. */
export function readCachedGithubStars(): number | null {
  try {
    const raw = getTransitionalStorage().device.get(GITHUB_STARS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { readonly count?: unknown };
    return typeof parsed.count === "number" ? parsed.count : null;
  } catch {
    return null;
  }
}

/** GitHub 별 수 캐시가 TTL 안에 있는지 돌려준다. */
export function isGithubStarCacheFresh(now = Date.now()): boolean {
  try {
    const raw = getTransitionalStorage().device.get(GITHUB_STARS_CACHE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { readonly at?: unknown };
    return typeof parsed.at === "number" && now - parsed.at < GITHUB_STARS_TTL_MS;
  } catch {
    return false;
  }
}

/** 기기 저장소 캐시에 GitHub 별 수와 시각을 기록한다. 저장소 불가 시 조용히 무시한다. */
export function writeCachedGithubStars(count: number, now = Date.now()): void {
  try {
    getTransitionalStorage().device.set(GITHUB_STARS_CACHE_KEY, JSON.stringify({ count, at: now }));
  } catch {
    // Public GitHub metadata remains optional when device storage is unavailable.
  }
}

/**
 * 공개 GitHub 저장소 메타데이터에서 `stargazers_count`를 자격 없는 GET으로 읽는다.
 * 실패하거나 숫자가 아니면 null을 돌려준다(계약 7절: 실패는 "값 없음" 취급).
 */
export async function fetchPublicGithubStars(): Promise<number | null> {
  if (isPublicReadDisabledForLayout()) return null;
  try {
    const response = await fetch(GITHUB_STARS_API_URL, {
      method: "GET",
      credentials: "omit",
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!response.ok) return null;
    const data = await response.json() as { readonly stargazers_count?: unknown };
    return typeof data.stargazers_count === "number" ? data.stargazers_count : null;
  } catch {
    return null;
  }
}
