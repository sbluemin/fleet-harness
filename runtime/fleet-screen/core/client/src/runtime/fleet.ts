import { useSyncExternalStore } from "react";
import type { ServerConnection } from "../../../../slots/index.js";
import { createListenerSet } from "../integration/listener-set.js";
import { fleetIdOf, NoActiveConnectionError, type ServerStore, type ServerStoreRegistry } from "./server-store.js";

/**
 * 이 화면이 선 함대. 화면에는 「지금 서 있는 머신」이 없다. 머신이 필요한 자리는 셋 가운데 하나로 고른다.
 *
 * - 대화와 목표: 그 사령관이 사는 머신. 가운데 칸은 `getConversationMachine()`(`conversation-machine.ts`).
 * - 모델과 플러그인: 사람이 왼쪽 목록에서 고른 머신(`machine-choice.ts`).
 * - 나머지: 함대의 대표(`getFleetLead()`)나 머신 전부(`getFleetMachines()`).
 *
 * 대표가 바뀌는 것은 액세스 링크로 다른 함대에 갈 때뿐이고, 그때는 화면이 통째로 새로 선다.
 */

interface FleetSource {
  lead(): ServerStore | null;
  all(): readonly ServerStore[];
  get(connectionId: string): ServerStore | null;
}

const EMPTY: readonly ServerStore[] = [];
const NO_FLEET: FleetSource = { lead: () => null, all: () => EMPTY, get: () => null };

let bound: FleetSource | null = null;
let forTest: FleetSource = NO_FLEET;
const changes = createListenerSet();
const source = (): FleetSource => bound ?? forTest;

/** 이 서버가 든 함대의 대표. 대표가 목록에 없으면 스스로 대표다. */
export function fleetLeadOf(
  server: ServerStore,
  home?: ServerConnection | null,
  find: (id: string) => ServerStore | null = source().get,
): ServerStore {
  const id = fleetIdOf(server.connection, home ?? homeConnection());
  return id === server.id ? server : find(id) ?? server;
}

function homeConnection(): ServerConnection | null {
  return source().all().find((server) => server.kind === "home")?.connection ?? null;
}

/** 지금 보는 함대의 대표. 제독, 더 월드, 플로우, 설정이 여기서 읽는다. */
export function getFleetLead(): ServerStore | null {
  return source().lead();
}

let machinesCache: { readonly lead: ServerStore | null; readonly all: readonly ServerStore[]; readonly machines: readonly ServerStore[] } | null = null;

/** 그 대표(생략하면 지금 보는 함대)의 머신 전부. 대표가 맨 앞이다. 바뀌지 않았으면 같은 배열이다. */
export function getFleetMachines(lead: ServerStore | null = getFleetLead()): readonly ServerStore[] {
  if (!lead) return EMPTY;
  const all = source().all();
  if (machinesCache && machinesCache.lead === lead && machinesCache.all === all) return machinesCache.machines;
  const machines = [lead, ...all.filter((server) => server !== lead && fleetLeadOf(server) === lead)];
  if (lead === getFleetLead()) machinesCache = { lead, all, machines };
  return machines;
}

/** 지금 보는 함대의 머신인가. 함대의 머신은 어느 대화를 열었든 모두 실시간으로 받는다. */
export function isFleetMachine(server: ServerStore | null): boolean {
  return server !== null && getFleetMachines().includes(server);
}

export function findServer(connectionId: string): ServerStore | null {
  return source().get(connectionId);
}

/** 대표나 머신 목록이 바뀔 때 부른다. */
export const subscribeFleet = changes.subscribe;

/** 대표가 바뀔 때, 곧 다른 함대로 옮길 때만 부른다. */
export function subscribeFleetLead(listener: (lead: ServerStore | null, previous: ServerStore | null) => void): () => void {
  let lead = getFleetLead();
  return subscribeFleet(() => {
    const next = getFleetLead();
    if (next === lead) return;
    const previous = lead;
    lead = next;
    listener(next, previous);
  });
}

/** 대표마다 `bind`를 부르고, 대표가 바뀌면 앞 대표의 것을 푼다. */
export function followFleetLead(bind: (lead: ServerStore) => () => void): () => void {
  let release: (() => void) | null = null;
  const sync = (): void => {
    release?.();
    const lead = getFleetLead();
    release = lead && bind(lead);
  };
  const off = subscribeFleetLead(sync);
  sync();
  return () => { off(); release?.(); };
}

/** 함대의 머신마다 `bind`를 부른다. 머신이 늘거나 줄거나 함대가 바뀌면 다시 맞춘다. */
export function onEveryMachine(bind: (server: ServerStore) => () => void): () => void {
  const offs = new Map<ServerStore, () => void>();
  const sync = (): void => {
    const machines = new Set(getFleetMachines());
    for (const [server, off] of offs) if (!machines.has(server)) { off(); offs.delete(server); }
    for (const server of machines) if (!offs.has(server)) offs.set(server, bind(server));
  };
  sync();
  const off = subscribeFleet(sync);
  return () => {
    off();
    for (const release of offs.values()) release();
    offs.clear();
  };
}

/** 정해진 서버로 요청을 보낸다. 연결이 없으면 아무 데도 보내지 않는다. */
export function requestTo(server: ServerStore | null, path: string, init?: RequestInit): Promise<Response> {
  return server ? server.request(path, init) : Promise.reject(new NoActiveConnectionError());
}

export function useFleetLead(): ServerStore | null {
  return useSyncExternalStore(subscribeFleet, getFleetLead, getFleetLead);
}

export function useFleetMachines(): readonly ServerStore[] {
  const read = (): readonly ServerStore[] => getFleetMachines();
  return useSyncExternalStore(subscribeFleet, read, read);
}

/** `mountScreen`이 자기 등록부를 묶는다. 돌려준 함수는 이전 마운트로 되돌린다. */
export function bindFleet(registry: ServerStoreRegistry): () => void {
  const previous = bound;
  const own: FleetSource = { lead: registry.getLead, all: registry.all.get, get: registry.get };
  bound = own;
  const emit = (): void => { if (bound === own) changes.emit(); };
  const offs = [registry.all.subscribe(emit), registry.leadId.subscribe(emit)];
  changes.emit();
  return () => {
    for (const off of offs) off();
    if (bound !== own) return;
    bound = previous;
    changes.emit();
  };
}

/** `mountScreen` 밖 단위 시험에서 함대를 묶는다. 첫 머신이 대표다. */
export function bindFleetForTest(machines: ServerStore | null | readonly ServerStore[]): () => void {
  const list: readonly ServerStore[] = machines === null ? EMPTY : Array.isArray(machines) ? machines : [machines as ServerStore];
  const own: FleetSource = { lead: () => list[0] ?? null, all: () => list, get: (id) => list.find((server) => server.id === id) ?? null };
  forTest = own;
  changes.emit();
  return () => {
    if (forTest !== own) return;
    forTest = NO_FLEET;
    changes.emit();
  };
}
