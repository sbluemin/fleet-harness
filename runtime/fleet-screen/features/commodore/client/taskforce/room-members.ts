import { useEffect, useSyncExternalStore } from "react";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { TASKFORCE_FLEET_CAPABILITY } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { followMachine, isMachineOff, memoize, NO_RUN, onEveryMachine, rosterRows } from "../../../../core/client/src/integration/fleet-machines.js";
import { fleetLeadOf, getFleetLead, getFleetMachines } from "../../../../core/client/src/runtime/fleet-lead.js";
import { getServerAttentionSnapshot, startServerAttention, subscribeServerAttention } from "../../../../core/client/src/runtime/server-attention.js";
import { getActiveServer, subscribeActiveServer, subscribeServers } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { avatarBookOf, loadAvatarBookOf } from "../avatars/avatar-events.js";
import { readCommodoreList, subscribeCommodoreList } from "../commodore-list.js";
import { readFarNames, subscribeTaskforces } from "./state.js";

/** 방의 성원이 될 수 있는 사령관. 함대의 방은 함대 콘솔에 있고, 성원은 어느 머신에나 산다. */
export interface RoomCommodore extends ConsoleCommodoreSummary {
  /** 머신이 여럿일 때만 있다. */
  readonly server?: ServerStore;
  /** 그 머신이 이어져 있지 않다. */
  readonly away?: boolean;
}

/** 다른 머신의 사령관과 방을 나눌 수 있는 콘솔인가. 아직 닿지 않았으면 모른다(`null`). */
export function sharesRooms(server: ServerStore): boolean | null {
  const contract = server.connection.contract.get();
  return contract && contract.capabilities.includes(TASKFORCE_FLEET_CAPABILITY);
}

/** 여기서 만드는 방이 놓일 콘솔. 둘 중 하나가 옛 버전이면 지금 보는 콘솔이다. */
export function taskforceCreateServer(here: ServerStore | null = getActiveServer()): ServerStore | null {
  const lead = here && fleetLeadOf(here);
  return lead && sharesRooms(lead) && sharesRooms(here) !== false ? lead : here;
}

/** `server`에 놓이는 방에 들 수 있는 사령관. */
export function canJoinRoomOn(server: ServerStore | null, row: RoomCommodore): boolean {
  if (!row.server) return !row.away;
  return row.server === server || (server !== null && sharesRooms(server) === true && sharesRooms(row.server) !== false);
}

/** 목록은 읽기에 실패해도 빈 채로 "읽음"이 된다. 그때는 마지막 명부의 이름을 쓴다. */
export function knownCommodores(server: ServerStore): readonly ConsoleCommodoreSummary[] {
  const listed = readCommodoreList(server);
  return listed.length > 0 || server === getActiveServer() ? listed : rosterRows(server);
}
const NO_NAMES: Readonly<Record<string, string>> = {};
const farNames = (): Readonly<Record<string, string>> => {
  const lead = getFleetLead();
  return lead ? readFarNames(lead) : NO_NAMES;
};
const merged = memoize((): readonly RoomCommodore[] => {
  const machines = getFleetMachines();
  const rows: readonly RoomCommodore[] = machines.length <= 1 ? readCommodoreList()
    : machines.flatMap((server) => knownCommodores(server).map((row) => ({ ...row, server, away: server !== getActiveServer() && isMachineOff(server) })));
  const known = new Set(rows.map((row) => row.commodoreId));
  // 꺼져 있어 화면이 만난 적 없는 머신의 사령관은 함대 콘솔이 이름만 알려 준다.
  const unmet = Object.entries(farNames()).filter(([id]) => !known.has(id))
    .map(([commodoreId, name]): RoomCommodore => ({ commodoreId, alias: name, label: name, theaters: [], active: false, run: NO_RUN, away: true }));
  return unmet.length ? [...rows, ...unmet] : rows;
});
export function readRoomCommodores(): readonly RoomCommodore[] {
  return merged([getActiveServer(), readCommodoreList(), farNames(), ...getFleetMachines().flatMap((server) => [server, readCommodoreList(server), getServerAttentionSnapshot(server).roster, isMachineOff(server)])]);
}

const listeners = new Set<() => void>();
const notify = () => { for (const listener of [...listeners]) listener(); };
let release: (() => void) | null = null;
/** 머신이 하나면 화면의 목록만 본다. 다른 머신은 명부만 받는다. */
export function subscribeRoomCommodores(listener: () => void): () => void {
  listeners.add(listener);
  if (!release) {
    const offs = [
      subscribeCommodoreList(notify), subscribeActiveServer(notify, { immediate: false }), subscribeServers(notify),
      onEveryMachine((server) => {
        const lead = getFleetLead();
        const own = [subscribeCommodoreList(notify, server), subscribeTaskforces(notify, server)];
        if (lead && server !== lead) {
          own.push(startServerAttention(server), startServerAttention(lead));
          for (const store of [server, lead]) { own.push(subscribeServerAttention(store, notify), store.subscribeStatus(notify)); }
        }
        return () => { for (const off of own) off(); };
      }),
    ];
    release = () => { for (const off of offs) off(); };
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    release?.();
    release = null;
  };
}
const NO_ROWS: readonly RoomCommodore[] = [];
const readNone = () => NO_ROWS;
const subscribeNone = () => () => undefined;
/** 방이 아닌 화면은 `inRoom`을 거짓으로 넘긴다. 그때는 비어 있고 다른 머신에 잇지 않는다. */
export function useRoomCommodores(inRoom = true): readonly RoomCommodore[] {
  const read = inRoom ? readRoomCommodores : readNone;
  return useSyncExternalStore(inRoom ? subscribeRoomCommodores : subscribeNone, read, read);
}

/** 다른 머신에 사는 사령관의 얼굴을 받아 둔다. */
export function useOtherFaces(commodoreIds: readonly string[]): void {
  const rows = useRoomCommodores();
  const servers = rows.length ? [...new Set(rows.flatMap((row) => row.server && row.server !== getActiveServer() && commodoreIds.includes(row.commodoreId) ? [row.server] : []))] : [];
  const key = servers.map((server) => server.id).join("\n");
  useEffect(() => {
    for (const server of servers) if (!avatarBookOf(server)) void loadAvatarBookOf(server);
  }, [key]);
}

/** 화면의 서버가 아닌 머신에 사는 사령관이면 그 머신. */
export function otherServerOf(commodoreId: string): ServerStore | undefined {
  const server = readRoomCommodores().find((row) => row.commodoreId === commodoreId)?.server;
  return server === getActiveServer() ? undefined : server;
}

/** 방을 보고 있는 동안 성원이 사는 다른 머신의 목표와 실행도 받는다. */
export function useFollowMembers(commodoreIds: readonly string[]): void {
  const rows = useRoomCommodores();
  const servers = [...new Set(rows.flatMap((row) => row.server && row.server !== getActiveServer() && commodoreIds.includes(row.commodoreId) ? [row.server] : []))];
  const key = servers.map((server) => server.id).join("\n");
  useEffect(() => {
    const offs = servers.map((server) => followMachine(server, { attention: notify, status: notify, label: notify, list: notify }));
    return () => { for (const off of offs) off(); };
    // 머신이 바뀔 때만 다시 잇는다.
  }, [key]);
}
