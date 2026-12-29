import { useEffect, useState, useSyncExternalStore } from "react";
import { useOptionalActiveServerStore } from "./screen-context.js";
import { getActiveServer, subscribeActiveServer } from "./server-bucket.js";
import type { ServerStore } from "./server-store.js";

const subscribe = (listener: () => void): (() => void) => subscribeActiveServer(listener, { immediate: false });

/** `ServerScope`가 화면의 서버가 아닌 머신을 가리키면 그 머신. 화면의 서버를 읽고 있으면 `null`이다. */
export function useOtherServer(): ServerStore | null {
  const scoped = useOptionalActiveServerStore();
  const active = useSyncExternalStore(subscribe, getActiveServer, getActiveServer);
  return scoped !== active ? scoped : null;
}

/**
 * 화면의 서버 것만 캐시하는 값(모델·플러그인 목록)을 다른 머신 안에서 읽는다. 화면에 설 때마다 그 머신에 한 번 묻는다.
 * `load`는 렌더마다 바뀌지 않아야 한다.
 */
export function useOtherServerValue<T>(server: ServerStore | null, load: (server: ServerStore) => Promise<T>): T | null {
  const [held, setHeld] = useState<{ readonly server: ServerStore; readonly value: T } | null>(null);
  useEffect(() => {
    if (!server) return undefined;
    let live = true;
    load(server).then((value) => { if (live) setHeld({ server, value }); }, () => undefined);
    return () => { live = false; };
  }, [load, server]);
  return held !== null && held.server === server ? held.value : null;
}
