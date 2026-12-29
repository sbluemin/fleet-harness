import { useSyncExternalStore } from "react";
import type { ServerConnection } from "../../../../slots/index.js";
import { useOptionalActiveServerStore, useOptionalScreenRuntime } from "./screen-context.js";
import { getScreenSlots } from "./screen-runtime.js";
import {
  getActiveServer,
  getBoundActiveServerAccess,
  getSwitchTargetServer,
  selectActiveServer,
  subscribeActiveServer,
} from "./server-bucket.js";
import type { ServerStore } from "./server-store.js";

/** 이 콘솔이 든 함대의 대표 연결 id. 어느 머신이 어느 함대에 드는지는 여기서만 정한다. */
export function fleetIdOf(connection: ServerConnection, home: ServerConnection | null): string {
  if (connection.fleetId !== undefined) return connection.fleetId;
  if (home !== null && (connection.accessPath === "wsl" || connection.accessPath === "ssh")) return home.id;
  return connection.id;
}

/** 이 서버가 든 함대의 대표. 제독과 더 월드는 함대에 하나라 언제나 여기서 읽는다. */
export function fleetLeadOf(
  server: ServerStore,
  home: ServerConnection | null = getScreenSlots()?.connections.home ?? null,
  find: (id: string) => ServerStore | null = getBoundActiveServerAccess().get,
): ServerStore {
  const id = fleetIdOf(server.connection, home);
  return id === server.id ? server : find(id) ?? server;
}

let settledLead: ServerStore | null = null;
subscribeActiveServer((active) => { settledLead = active && fleetLeadOf(active); });

/** 지금 보는 함대의 대표. 다른 함대로 옮기느라 스토어를 비우는 동안에는 `null`이다. */
export function getFleetLead(): ServerStore | null {
  const active = getActiveServer();
  if (active) return fleetLeadOf(active);
  return staysInFleet() ? settledLead : null;
}

/** 그 대표(생략하면 지금 보는 함대)의 머신 전부. 대표가 맨 앞이다. */
export function getFleetMachines(lead: ServerStore | null = getFleetLead()): readonly ServerStore[] {
  if (!lead) return [];
  return [lead, ...getBoundActiveServerAccess().all().filter((server) => server !== lead && fleetLeadOf(server) === lead)];
}

/** 지금 하는 서버 전환이 같은 함대 안의 이동인가. 함대의 것은 이때 비우지 않는다. */
export function staysInFleet(): boolean {
  const next = getSwitchTargetServer();
  return next !== null && settledLead !== null && fleetLeadOf(next) === settledLead;
}

/** 대표가 바뀔 때, 곧 다른 함대로 옮길 때만 부른다. */
export function subscribeFleetLead(listener: () => void): () => void {
  let lead = getFleetLead();
  return subscribeActiveServer(() => {
    const next = getFleetLead();
    if (next === lead) return;
    lead = next;
    listener();
  }, { immediate: false });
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

/** 화면의 서버를 대표로 옮긴다. 떠나온 머신을 돌려주며, 이미 대표를 보고 있으면 `null`이다. */
export function goToFleetLead(): ServerStore | null {
  const active = getActiveServer();
  const lead = getFleetLead();
  if (!active || !lead || active === lead) return null;
  selectActiveServer(lead);
  return active;
}

const NOOP_SUBSCRIBE = () => () => undefined;

export function useFleetLead(): ServerStore | null {
  const runtime = useOptionalScreenRuntime();
  const active = useOptionalActiveServerStore();
  const bound = useSyncExternalStore(runtime ? NOOP_SUBSCRIBE : subscribeFleetLead, getFleetLead, getFleetLead);
  if (!runtime) return bound;
  return active && fleetLeadOf(active, runtime.slots.connections.home, runtime.servers.get);
}
