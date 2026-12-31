import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";

import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { useFeatureRegistry } from "../../../core/client/src/integration/feature-registry-context.js";
import { isMachineOff, NO_RUN, rosterRows } from "../../../core/client/src/integration/fleet-machines.js";
import { getServerConsoleState, subscribeServerConsoleState } from "../../../core/client/src/integration/store.js";
import type { ConsoleState } from "../../../core/client/src/integration/types.js";
import { getFleetMachines, onEveryMachine, subscribeFleet, useFleetLead } from "../../../core/client/src/runtime/fleet.js";
import { getScreenSlots } from "../../../core/client/src/runtime/screen-runtime.js";
import { getServerAttentionSnapshot, subscribeServerAttention } from "../../../core/client/src/runtime/server-attention.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { commodoreListFailed, commodoreListLoaded, readCommodoreList, subscribeCommodoreList } from "../../commodore/client/commodore-list.js";
import { readAllObjectives, subscribeObjective } from "../../objectives/client/objectives-state.js";
import type { ObjectiveCluster, ObjectiveClusterSource } from "../../objectives/shared/objective-clusters.js";

/**
 * 플로우가 읽는 함대의 머신들. 머신마다 값 한 벌을 만들고, 바뀌지 않은 머신은 같은 객체를 돌려준다.
 *
 * 이어지지 않은 머신은 이름만 남기고 목표는 거둔다. 대표가 끊기면 화면 전체가 알리므로 그대로 둔다.
 */
export interface FlowMachine {
  readonly roster: FlowRoster;
  readonly objectives: readonly Objective[];
  readonly clusters: readonly ObjectiveCluster[];
  readonly records: Pick<ConsoleState, "objectiveRecords" | "nestedObjectiveRecords" | "objectiveRecordRuntime">;
}

/** 머신과 그 사령관들. 목표의 실행이 바뀌어도 같은 객체다. */
export interface FlowRoster {
  readonly server: ServerStore | null;
  readonly lead: boolean;
  /** 이어지지 않아 목표를 읽거나 시킬 수 없다. 잠깐 끊겨 다시 잇는 동안은 아니다. */
  readonly off: boolean;
  readonly commodores: readonly ConsoleCommodoreSummary[];
}

const NO_OBJECTIVES: readonly Objective[] = [];
const NO_CLUSTERS: readonly ObjectiveCluster[] = [];
const OTHER_MACHINE_SETTLE_MS = 80;

/** 다시 잇는 동안에는 마지막 모습을 두고, 끊긴 것이 분명할 때 거둔다. */
const isOut = (server: ServerStore, lead: ServerStore | null): boolean =>
  server !== lead && isMachineOff(server) && server.connection.status.get() !== "reconnecting";

const rosters = new WeakMap<object, { readonly inputs: readonly unknown[]; readonly value: FlowRoster }>();
const machinesRead = new WeakMap<object, { readonly inputs: readonly unknown[]; readonly value: FlowMachine }>();
/** 콘솔에 닿기 전의 화면. 서버 없이 읽는 값만 있다. */
const DETACHED = {};

/** 입력이 그대로면 지난번 객체를 돌려준다. */
function keep<T>(held: WeakMap<object, { readonly inputs: readonly unknown[]; readonly value: T }>, key: object, inputs: readonly unknown[], make: () => T): T {
  const last = held.get(key);
  if (last && inputs.length === last.inputs.length && inputs.every((input, index) => input === last.inputs[index])) return last.value;
  const value = make();
  held.set(key, { inputs, value });
  return value;
}

/** 사령관 목록을 아직 못 읽었다. 첫 읽기가 실패해도 그렇다. 한 번 읽은 목록은 다음 읽기가 실패해도 남아 있어 그대로 쓴다. */
const lacksList = (server: ServerStore): boolean =>
  !commodoreListLoaded(server) || (commodoreListFailed(server) && readCommodoreList(server).length === 0);

function readMachine(server: ServerStore | null, lead: ServerStore | null, source: ObjectiveClusterSource): FlowMachine {
  const off = server !== null && isOut(server, lead);
  const lacking = server !== null && lacksList(server);
  const listed = readCommodoreList(server);
  const named = lacking ? getServerAttentionSnapshot(server).roster : null;
  const roster = keep(rosters, server ?? DETACHED, [lead, off, lacking, listed, named], () => {
    const known = lacking ? rosterRows(server) : listed;
    return { server, lead: server === null || server === lead, off, commodores: off ? known.map((row) => ({ ...row, run: NO_RUN })) : known };
  });
  const objectives = off ? NO_OBJECTIVES : readAllObjectives(server);
  const clusters = off ? NO_CLUSTERS : source.get(server);
  const { objectiveRecords, nestedObjectiveRecords, objectiveRecordRuntime } = getServerConsoleState(server);
  return keep(machinesRead, server ?? DETACHED, [roster, objectives, clusters, objectiveRecords, nestedObjectiveRecords, objectiveRecordRuntime], () => ({
    roster, objectives, clusters, records: { objectiveRecords, nestedObjectiveRecords, objectiveRecordRuntime },
  }));
}

const keepList = <T,>(held: readonly T[], next: readonly T[]): readonly T[] =>
  next.length === held.length && next.every((item, index) => item === held[index]) ? held : next;

/** 사령관 명단만 본다. 목표의 실행이 바뀌는 동안에는 같은 배열이다. */
export function useFlowRosters(machines: readonly FlowMachine[]): readonly FlowRoster[] {
  const held = useRef<readonly FlowRoster[]>([]);
  return held.current = keepList(held.current, machines.map((machine) => machine.roster));
}

/** 대표가 맨 앞이다. */
function flowServers(lead: ServerStore | null): readonly ServerStore[] {
  return lead ? getFleetMachines(lead) : [];
}

export function useFlowMachines(): readonly FlowMachine[] {
  const { objectiveRecordClusters: clusters } = useFeatureRegistry();
  const lead = useFleetLead();
  const on = useCallback((notify: () => void) => {
    let seen: FlowMachine | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      notify();
    };
    // 처음 열면 머신마다 응답이 여러 번에 나눠 온다. 대표의 것이 그대로면 모아서 한 번에 그린다.
    const listener = (): void => {
      const now = lead && flowServers(lead).length > 1 ? readMachine(lead, lead, clusters) : null;
      if (now === null || now !== seen) {
        seen = now;
        flush();
      } else timer ??= setTimeout(flush, OTHER_MACHINE_SETTLE_MS);
    };
    const offs = [
      onEveryMachine((server) => {
        const own = [
          subscribeCommodoreList(listener, server), subscribeServerConsoleState(server, listener),
          subscribeServerAttention(server, () => { if (lacksList(server)) listener(); }),
          server.subscribeStatus(listener), server.connection.label.subscribe(listener),
        ];
        return () => { for (const off of own) off(); };
      }),
      getScreenSlots()?.shell.managed?.states.subscribe(listener),
      subscribeObjective(listener), clusters.subscribe(listener), subscribeFleet(listener),
    ];
    return () => {
      if (timer !== null) clearTimeout(timer);
      for (const off of offs) off?.();
    };
  }, [clusters, lead]);
  const merge = useMemo(() => {
    let held: readonly FlowMachine[] = [];
    return () => {
      const servers = flowServers(lead);
      return held = keepList(held, (servers.length > 0 ? servers : [null]).map((server) => readMachine(server, lead, clusters)));
    };
  }, [clusters, lead]);
  return useSyncExternalStore(on, merge, merge);
}
