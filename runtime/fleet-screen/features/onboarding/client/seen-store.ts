import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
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

let switchGeneration = 0;
const activeRetryCancels = new Set<() => void>();

function cancelPendingSeenRetries(): void {
  switchGeneration += 1;
  for (const cancel of [...activeRetryCancels]) cancel();
  activeRetryCancels.clear();
}

registerConnectionSwitchReset("onboarding:seen", cancelPendingSeenRetries);

function waitRetryDelay(ms: number, generation: number): Promise<boolean> {
  if (generation !== switchGeneration) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const finish = (ok: boolean) => {
      activeRetryCancels.delete(cancel);
      resolve(ok);
    };
    const timer = setTimeout(() => finish(generation === switchGeneration), ms);
    const cancel = () => {
      clearTimeout(timer);
      finish(false);
    };
    activeRetryCancels.add(cancel);
  });
}

/**
 * 1회성 안내가 본 기록을 남긴다. 같은 seenFeatureTours 필드를 쓰는 저장이 겹칠 수 있으므로,
 * 인플라이트 저장이 끝난 틱에만 최신 값 위에 덧붙인다 — 같은 필드의 동시 저장은 뒤쪽이 밀려 기록이 유실된다.
 * 활성 서버가 바뀌면 이전 서버의 지연 재시도를 즉시 취소해 새 서버 설정에 섞이지 않게 막는다.
 */
export function rememberSeen(keys: readonly string[]): void {
  if (keys.length === 0) return;
  const generation = switchGeneration;
  const targetServerId = getActiveServer()?.id ?? null;
  void (async () => {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (generation !== switchGeneration) return;
      if (targetServerId !== null && getActiveServer()?.id !== targetServerId) return;
      const base = getGlobalSettingsStoreState().state?.seenFeatureTours ?? [];
      const next = appendSeenAll(base, keys);
      if (next === base) return;
      if (!isSavingGlobalSettingsField("seenFeatureTours")) {
        const saved = await setGlobalSettingsField("seenFeatureTours", next);
        if (saved || generation !== switchGeneration) return;
      }
      if (!(await waitRetryDelay(500, generation))) return;
    }
  })();
}
