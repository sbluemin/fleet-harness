import { getFleetLead, getFleetMachines, bindFleetForTest, findServer, requestTo, subscribeFleet, subscribeFleetLead } from "./fleet.js";
import { moveConversation } from "./conversation-machine.js";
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
  // MIGRATION: 아래 넷은 묶음 이관이 끝나면 지운다.
  forServer(server: ServerStore): T;
  current(server?: ServerStore | null): T;
  resolve(server?: ServerStore | null): { readonly server: ServerStore | null; readonly bucket: T };
  useActive(): T;
  activeServer(): ServerStore | null;
}

export function createServerBucket<T>(options: CreateServerBucketOptions<T>): ServerBucketHandle<T> {
  const { key, create, dispose } = options;
  const unbound = create(null);
  const of = (server: ServerStore | null): T => server === null ? unbound : server.retain(key, () => create(server), dispose);
  const use = (): T => of(useMachine());
  const resolve = (server?: ServerStore | null) => {
    const target = server !== undefined ? server : getFleetLead();
    return { server: target, bucket: of(target) };
  };
  return {
    key,
    of,
    peek: (server) => server === null ? unbound : server.getRetained<T>(key),
    use,
    unbound,
    forServer: of,
    current: (server) => resolve(server).bucket,
    resolve,
    useActive: use,
    activeServer: getFleetLead,
  };
}

// ── MIGRATION: 묶음 이관이 끝나면 여기부터 끝까지 지운다. 새로 부르지 않는다. ──────────────────
export type ActiveServerChangeReason = "initial" | "switch" | "reopened";
export type ActiveServerListener = (store: ServerStore | null, reason: ActiveServerChangeReason, previous: ServerStore | null) => void;
export const getActiveServer = getFleetLead;
export function subscribeActiveServer(listener: ActiveServerListener, options?: { readonly immediate?: boolean }): () => void {
  if (options?.immediate !== false) listener(getFleetLead(), "initial", null);
  return subscribeFleetLead((lead, previous) => listener(lead, "switch", previous));
}
export const selectActiveServer = moveConversation;
export const subscribeServers = subscribeFleet;
export const requestServer = (path: string, init?: RequestInit, server?: ServerStore | null): Promise<Response> => requestTo(server ?? getFleetLead(), path, init);
export const bindActiveServerForTest = (store: ServerStore | null, _options?: { readonly deferNotify?: boolean }): (() => void) => bindFleetForTest(store);
export interface ActiveServerAccess {
  active(): ServerStore | null;
  get(connectionId: string): ServerStore | null;
  all(): readonly ServerStore[];
  subscribeActive(listener: ActiveServerListener, options?: { readonly immediate?: boolean }): () => void;
}
const ACCESS: ActiveServerAccess = { active: getFleetLead, get: findServer, all: getFleetMachines, subscribeActive: subscribeActiveServer };
export const getBoundActiveServerAccess = (): ActiveServerAccess => ACCESS;
