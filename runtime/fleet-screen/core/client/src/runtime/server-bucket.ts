import { useMachine } from "./machine-scope.js";
import type { ServerStore } from "./server-store.js";

/**
 * 서버별 버킷. 자료는 언제나 그것을 가진 `ServerStore`의 `retain`에 두고, 읽고 쓰는 쪽이 서버를 댄다.
 */
export interface CreateServerBucketOptions<T> {
  /** `ServerStore.retain` 키(예: `"workbench:commander-expansion"`). */
  readonly key: string;
  /** 서버별 버킷 생성 함수. `server === null`이면 단독 시험용 `unbound` 버킷 생성. */
  readonly create: (server: ServerStore | null) => T;
  /** 서버 이탈·정리 시 호출될 선택적 정리 훅. */
  readonly dispose?: (bucket: T) => void;
}

export interface ServerBucketHandle<T> {
  readonly key: string;
  /** 그 서버의 버킷. `null`이면 연결 없는 단독 시험용 버킷이다. */
  of(server: ServerStore | null): T;
  /** 새로 만들지 않고 이미 있는 버킷만 조회한다. */
  peek(server: ServerStore | null): T | undefined;
  /** 가장 가까운 `MachineScope`의 버킷. */
  use(): T;
  readonly unbound: T;
}

export function createServerBucket<T>(options: CreateServerBucketOptions<T>): ServerBucketHandle<T> {
  const { key, create, dispose } = options;
  const unbound = create(null);
  const of = (server: ServerStore | null): T => server === null ? unbound : server.retain(key, () => create(server), dispose);
  return {
    key,
    of,
    peek: (server) => server === null ? unbound : server.getRetained<T>(key),
    use: () => of(useMachine()),
    unbound,
  };
}
