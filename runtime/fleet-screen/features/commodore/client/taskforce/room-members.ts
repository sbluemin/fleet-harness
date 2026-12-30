import { useSyncExternalStore } from "react";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { TASKFORCE_FLEET_CAPABILITY } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { isMachineOff, memoize, NO_RUN, rosterRows } from "../../../../core/client/src/integration/fleet-machines.js";
import { fleetLeadOf, getFleetLead, getFleetMachines, onEveryMachine, subscribeFleet } from "../../../../core/client/src/runtime/fleet.js";
import { getServerAttentionSnapshot, subscribeServerAttention } from "../../../../core/client/src/runtime/server-attention.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { commodoreListLoaded, readCommodoreList, subscribeCommodoreList } from "../commodore-list.js";
import { readFarNames, subscribeTaskforces } from "./state.js";

/** 방의 성원이 될 수 있는 사령관. 함대의 방은 대표에 있고, 성원은 어느 머신에나 산다. */
export interface RoomCommodore extends ConsoleCommodoreSummary {
  /** 사는 머신. 대표가 이름만 아는 사령관에게는 없다. */
  readonly server?: ServerStore;
  /** 그 머신이 이어져 있지 않다. */
  readonly away?: boolean;
}

/** 다른 머신의 사령관과 방을 나눌 수 있는 머신인가. 아직 닿지 않았으면 모른다(`null`). */
export function sharesRooms(server: ServerStore): boolean | null {
  const contract = server.connection.contract.get();
  return contract && contract.capabilities.includes(TASKFORCE_FLEET_CAPABILITY);
}

/** 새 방이 놓일 머신. 대표나 `home`이 옛 버전이면 방을 나눌 수 없어 `home`에 놓인다. */
export function taskforceCreateServer(home: ServerStore | null): ServerStore | null {
  const lead = home && fleetLeadOf(home);
  return lead && home && sharesRooms(lead) && sharesRooms(home) !== false ? lead : home;
}

/** `server`에 놓이는 방에 들 수 있는 사령관. */
export function canJoinRoomOn(server: ServerStore | null, row: RoomCommodore): boolean {
  if (!row.server) return !row.away;
  return row.server === server || (server !== null && sharesRooms(server) === true && sharesRooms(row.server) !== false);
}

/** 목록을 읽지 못한 머신은 마지막 명부의 이름으로 세운다. */
export function knownCommodores(server: ServerStore): readonly ConsoleCommodoreSummary[] {
  const listed = readCommodoreList(server);
  return listed.length > 0 || (commodoreListLoaded(server) && !isMachineOff(server)) ? listed : rosterRows(server);
}

const merged = memoize((): readonly RoomCommodore[] => {
  const lead = getFleetLead();
  const rows: readonly RoomCommodore[] = getFleetMachines().flatMap((server) =>
    knownCommodores(server).map((row) => ({ ...row, server, away: server !== lead && isMachineOff(server) })));
  const known = new Set(rows.map((row) => row.commodoreId));
  // 꺼져 있어 화면이 만난 적 없는 머신의 사령관은 대표가 이름만 알려 준다.
  const unmet = Object.entries(readFarNames(lead)).filter(([id]) => !known.has(id))
    .map(([commodoreId, name]): RoomCommodore => ({ commodoreId, alias: name, label: name, theaters: [], active: false, run: NO_RUN, away: true }));
  return [...rows, ...unmet];
});
export function readRoomCommodores(): readonly RoomCommodore[] {
  return merged([readFarNames(getFleetLead()), ...getFleetMachines().flatMap((server) =>
    [server, readCommodoreList(server), commodoreListLoaded(server), getServerAttentionSnapshot(server).roster, isMachineOff(server)])]);
}

export function subscribeRoomCommodores(listener: () => void): () => void {
  const offs = [
    subscribeCommodoreList(listener), subscribeTaskforces(listener), subscribeFleet(listener),
    onEveryMachine((server) => {
      const own = [subscribeServerAttention(server, listener), server.subscribeStatus(listener)];
      return () => { for (const off of own) off(); };
    }),
  ];
  return () => { for (const off of offs) off(); };
}
const NO_ROWS: readonly RoomCommodore[] = [];
const readNone = () => NO_ROWS;
const subscribeNone = () => () => undefined;
/** 방이 아닌 화면은 `inRoom`을 거짓으로 넘긴다. 그때는 비어 있다. */
export function useRoomCommodores(inRoom = true): readonly RoomCommodore[] {
  const read = inRoom ? readRoomCommodores : readNone;
  return useSyncExternalStore(inRoom ? subscribeRoomCommodores : subscribeNone, read, read);
}
