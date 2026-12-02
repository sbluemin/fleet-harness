import type { ServerStore } from "../runtime/server-store.js";
import { getTransitionalServer } from "../runtime/transitional/index.js";

/**
 * 이 문서가 어느 버전의 콘솔에서 서빙됐는가(`core:served-version`, 서버별 `ServerStore.retain` 분리).
 *
 * 콘솔은 자기 dist를 서빙하므로, 같은 서버가 보고하는 버전이 달라지면 그 서버가 새 버전으로
 * 재시작된 것이다. 다중 서버에서는 서버 A와 서버 B가 서로 다른 호환 버전을 실행할 수 있으므로,
 * 서버별 버킷에 기록해 서버 전환만으로 거짓 새로고침이 일어나지 않게 한다.
 */
export const SERVED_VERSION_RETAIN_KEY = "core:served-version";

interface ServedVersionBucket {
  version: string | null;
}

const unboundBucket: ServedVersionBucket = { version: null };

function getBucket(targetStore?: ServerStore | null): ServedVersionBucket {
  const store = targetStore === undefined ? getTransitionalServer() : targetStore;
  if (!store) return unboundBucket;
  return store.retain<ServedVersionBucket>(
    SERVED_VERSION_RETAIN_KEY,
    () => ({ version: null }),
    (bucket) => {
      bucket.version = null;
    },
  );
}

/** 서버가 보고한 버전. 처음 것은 기억하고, 같은 서버의 버전이 달라지면 새 번들을 받으라는 뜻으로 읽는다. */
export function observeConsoleVersion(
  version: string,
  reload: () => void = () => location.reload(),
  targetStore?: ServerStore | null,
): boolean {
  if (!version) return false;
  const bucket = getBucket(targetStore);
  if (bucket.version === null) {
    bucket.version = version;
    return false;
  }
  if (bucket.version === version) return false;
  reload();
  return true;
}

/** 이 서버에서 관측된 버전과 다른가. 아직 모르면 false — 모르는 것을 낡았다고 하지 않는다. */
export function hasConsoleVersionDrifted(version: string | null, targetStore?: ServerStore | null): boolean {
  const servedVersion = getBucket(targetStore).version ?? unboundBucket.version;
  return servedVersion !== null && version !== null && version !== "" && version !== servedVersion;
}
