import { getFleetLead } from "../../../core/client/src/runtime/fleet.js";
import { getGlobalSettingsStoreState, isSavingGlobalSettingsField, setGlobalSettingsField } from "../../settings/client/global-settings-store.js";

/**
 * 본 기록 — 사용자 설정 seenFeatureTours 한 필드에 키로 쌓인다.
 *
 * 피처 투어·힌트 엔진은 제거됐고, 이 모듈은 첫 실행 안내가 쓰는 키만 남긴다.
 */

const SEEN_LIMIT = 64;

export * from "@fleet-console/protocol/features/settings/shared/seen-guides";

export function appendSeen(seen: readonly string[], key: string): readonly string[] {
  return seen.includes(key) ? seen : [...seen, key].slice(-SEEN_LIMIT);
}

export function appendSeenAll(seen: readonly string[], keys: readonly string[]): readonly string[] {
  return keys.reduce((next, key) => appendSeen(next, key), seen);
}

/**
 * 1회성 안내가 본 기록을 남긴다. 같은 seenFeatureTours 필드를 쓰는 저장이 겹칠 수 있으므로,
 * 인플라이트 저장이 끝난 틱에만 최신 값 위에 덧붙인다 — 같은 필드의 동시 저장은 뒤쪽이 밀려 기록이 유실된다.
 * 첫 안내의 기록은 함대의 대표가 가진다.
 */
export function rememberSeen(keys: readonly string[]): void {
  if (keys.length === 0) return;
  const lead = getFleetLead();
  void (async () => {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const base = getGlobalSettingsStoreState(lead).state?.seenFeatureTours ?? [];
      const next = appendSeenAll(base, keys);
      if (next === base) return;
      if (!isSavingGlobalSettingsField("seenFeatureTours", lead) && await setGlobalSettingsField("seenFeatureTours", next, lead)) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  })();
}
