import { useSyncExternalStore, type ReactNode } from "react";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";

import type { TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { AvatarBookScope } from "../../../../features/commodore/client/avatars/avatar-events.js";
import { readCommodoreList, serverOfCommodore, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { readTaskforces, subscribeTaskforces } from "../../../../features/commodore/client/taskforce/state.js";
import { findAnyObjective, findFinishedObjective, readAllObjectives, subscribeObjectiveOrFinished } from "../../../../features/objectives/client/objectives-state.js";
import { getFleetMachines, onEveryMachine, subscribeFleet, useFleetLead } from "../runtime/fleet.js";
import { MachineScope } from "../runtime/machine-scope.js";
import { getScreenSlots } from "../runtime/screen-runtime.js";
import type { ServerStore } from "../runtime/server-store.js";
import { isMachineOff, readFleetBook, subscribeFleetBook } from "./fleet-machines.js";
import { getServerConsoleState, subscribeServerConsoleState } from "./store.js";
import type { ConsoleState, ObjectiveRecord } from "./types.js";

/** 함대의 여러 머신에서 읽은 것을 한 목록으로 모은다. 줄마다 그것이 사는 머신을 든다. */
export interface FleetRow<T> {
  readonly server: ServerStore;
  readonly item: T;
}

/** 지금 답을 보낼 수 있는 머신. 짧은 재연결은 그대로 두고, 머신이 하나뿐이면 끊겨도 보던 것을 거두지 않는다. */
export function answerableMachines(): readonly ServerStore[] {
  const machines = getFleetMachines();
  return machines.length < 2 ? machines : machines.filter((server) => server.connection.status.get() === "reconnecting" || !isMachineOff(server));
}

/** 머신이 들고 나거나 이어지고 끊길 때 부른다. */
export function subscribeMachineReach(listener: () => void): () => void {
  const offs = [
    subscribeFleet(listener),
    onEveryMachine((server) => server.subscribeStatus(() => listener())),
    getScreenSlots()?.shell.managed?.states.subscribe(listener),
  ];
  return () => { for (const off of offs) off?.(); };
}

interface FleetRowsOptions<T> {
  readonly machinesOf?: () => readonly ServerStore[];
  /** 통째로 옮긴 콘솔처럼 두 머신에 같은 것이 있으면 앞 머신의 것 하나만 선다. */
  readonly idOf?: (item: T) => string;
}

/** `read`는 그 머신의 것이 그대로면 같은 배열을 돌려줘야 한다. 아무 머신도 바뀌지 않았으면 이 목록도 같은 배열이다. */
export function createFleetRows<T>(
  subscribe: (listener: () => void) => () => void,
  read: (server: ServerStore) => readonly T[],
  { machinesOf = getFleetMachines, idOf }: FleetRowsOptions<T> = {},
): { readonly get: () => readonly FleetRow<T>[]; readonly subscribe: (listener: () => void) => () => void; readonly use: () => readonly FleetRow<T>[] } {
  let parts: readonly { readonly server: ServerStore; readonly items: readonly T[] }[] = [];
  let rows: readonly FleetRow<T>[] = [];
  const get = (): readonly FleetRow<T>[] => {
    const next = machinesOf().map((server) => ({ server, items: read(server) }));
    if (next.length !== parts.length || next.some(({ server, items }, index) => server !== parts[index]!.server || items !== parts[index]!.items)) {
      parts = next;
      const seen = new Set<string>();
      rows = next.flatMap(({ server, items }) => items.flatMap((item) => {
        const id = idOf?.(item);
        if (id !== undefined && seen.has(id)) return [];
        if (id !== undefined) seen.add(id);
        return [{ server, item }];
      }));
    }
    return rows;
  };
  const on = (listener: () => void): (() => void) => {
    const offs = [subscribe(listener), subscribeMachineReach(listener)];
    return () => { for (const off of offs) off(); };
  };
  return { get, subscribe: on, use: () => useSyncExternalStore(on, get, get) };
}

/** 모든 머신의 사령관, 태스크포스, 목표, 시작한 목표의 기록. */
export const fleetCommodores = createFleetRows<ConsoleCommodoreSummary>(subscribeCommodoreList, readCommodoreList, { idOf: (row) => row.commodoreId });
export const fleetTaskforces = createFleetRows<TaskforceSummary>(subscribeTaskforces, readTaskforces, { idOf: (room) => room.id });
export const fleetObjectives = createFleetRows<Objective>(subscribeObjectiveOrFinished, readAllObjectives, { idOf: (objective) => objective.id });

const subscribeStates = (listener: () => void): (() => void) => onEveryMachine((server) => subscribeServerConsoleState(server, listener));
export const fleetRecords = createFleetRows<ObjectiveRecord>(subscribeStates, (server) => getServerConsoleState(server).objectiveRecords, { idOf: (record) => record.id });
const states = new WeakMap<ConsoleState, readonly ConsoleState[]>();
/** 머신마다 한 줄씩, 그 머신의 목표 기록과 실행 상태. */
export const fleetStates = createFleetRows<ConsoleState>(subscribeStates, (server) => {
  const state = getServerConsoleState(server);
  let row = states.get(state);
  if (!row) states.set(state, row = [state]);
  return row;
});

/** 어느 머신에 살든 그 사령관의 요약. */
export const findFleetCommodore = (commodoreId: string): ConsoleCommodoreSummary | undefined =>
  readCommodoreList(serverOfCommodore(commodoreId)).find((row) => row.commodoreId === commodoreId);

/** 그 목표와 그것이 사는 머신. 끝난 목표도 찾는다. */
export function findFleetObjective(objectiveId: string): FleetRow<Objective> | null {
  for (const server of getFleetMachines()) {
    const item = findAnyObjective(objectiveId, server) ?? findFinishedObjective(objectiveId, server);
    if (item) return { server, item };
  }
  return null;
}

/** 안쪽에서 어느 머신의 사령관이든 제 얼굴로 서게 한다. */
export function FleetAvatarScope({ children }: { readonly children: ReactNode }) {
  const book = useSyncExternalStore(subscribeFleetBook, readFleetBook, readFleetBook);
  return <AvatarBookScope.Provider value={book}>{children}</AvatarBookScope.Provider>;
}

/** 제독과 플로우처럼 함대에 하나인 화면을 감싼다. 어느 대화 곁에 서든 대표에서 읽고, 사령관의 얼굴은 모든 머신에서 찾는다. */
export function FleetScope({ children }: { readonly children: ReactNode }) {
  return <MachineScope machine={useFleetLead()}><FleetAvatarScope>{children}</FleetAvatarScope></MachineScope>;
}
