import { readSidebarLayout, readSidebarOrder, subscribeSidebar } from "../../workbench/client/sidebar/sidebar-state.js";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type { SidebarLayout } from "@fleet-console/protocol/features/workbench/shared/sidebar";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { useFeatureRegistry } from "../../../core/client/src/integration/feature-registry-context.js";
import { followMachine, isMachineOff, NO_RUN, onEveryMachine, rosterRows } from "../../../core/client/src/integration/fleet-machines.js";
import { createListenerSet } from "../../../core/client/src/integration/listener-set.js";
import { getServerConsoleState, getState, subscribe as subscribeConsoleState, subscribeServerConsoleState } from "../../../core/client/src/integration/store.js";
import type { ConsoleState } from "../../../core/client/src/integration/types.js";
import { getFleetMachines, subscribeFleetLead, useFleetLead } from "../../../core/client/src/runtime/fleet-lead.js";
import { getScreenSlots } from "../../../core/client/src/runtime/screen-runtime.js";
import { getServerAttentionSnapshot } from "../../../core/client/src/runtime/server-attention.js";
import { getActiveServer, subscribeActiveServer, subscribeServers } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { isServerLive } from "../../../core/client/src/runtime/server-watch.js";
import { commodoreListLoaded, readCommodoreList, subscribeCommodoreList } from "../../commodore/client/commodore-list.js";
import { subscribeCommodore, subscribeCommodoreLive } from "../../commodore/client/commodore-state.js";
import { readAllObjectives, subscribeObjective } from "../../objectives/client/objectives-state.js";
import type { ObjectiveCluster, ObjectiveClusterSource } from "../../objectives/shared/objective-clusters.js";
import { resolveStoreMachineId, useUnifiedSidebarOrder } from "../../workbench/client/sidebar/unified-sidebar.js";

/**
 * 플로우가 읽는 함대의 머신들. 머신마다 값 한 벌을 만들고, 바뀌지 않은 머신은 같은 객체를 돌려준다.
 *
 * - 지금 보고 있는 머신은 화면이 읽는 값 그대로다. 머신이 하나뿐이면 그것 하나만 선다.
 * - 다른 머신은 플로우가 서 있는 동안만 지켜본다. 이어지지 않은 머신은 이름만 남기고 목표는 거둔다.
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
  readonly order: readonly string[];
  readonly layout: SidebarLayout;
}

const NO_OBJECTIVES: readonly Objective[] = [];
const NO_CLUSTERS: readonly ObjectiveCluster[] = [];
const watching = createListenerSet();
const OTHER_MACHINE_SETTLE_MS = 80;

/** 화면의 서버와 같은 기준으로 본다. 다시 잇는 동안에는 마지막 모습을 두고, 끊긴 것이 분명할 때 거둔다. */
function isOut(server: ServerStore): boolean {
  if (server === getActiveServer()) return false;
  return !isServerLive(server) || (isMachineOff(server) && server.connection.status.get() !== "reconnecting");
}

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

function readMachine(server: ServerStore | null, lead: ServerStore | null, source: ObjectiveClusterSource): FlowMachine {
  const target = server ?? undefined;
  const off = server !== null && isOut(server);
  const loaded = server === null || server === getActiveServer() || commodoreListLoaded(server);
  const listed = readCommodoreList(target);
  const named = loaded ? null : getServerAttentionSnapshot(server).roster;
  const order = readSidebarOrder(target);
  const layout = readSidebarLayout(target);
  const roster = keep(rosters, server ?? DETACHED, [lead, off, loaded, listed, named, order, layout], () => {
    const known = loaded || !server ? listed : rosterRows(server);
    return { server, lead: server === null || server === lead, off, order, layout, commodores: off ? known.map((row) => ({ ...row, run: NO_RUN })) : known };
  });
  const objectives = off ? NO_OBJECTIVES : readAllObjectives(target);
  const clusters = off ? NO_CLUSTERS : source.get(target);
  const { objectiveRecords, nestedObjectiveRecords, objectiveRecordRuntime } = server ? getServerConsoleState(server) : getState();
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

/** 플로우가 서 있는 동안 함대의 다른 머신도 받는다. */
export function useFlowFleetWatch(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return undefined;
    // 상태와 이름이 바뀐 것은 `watching`으로 알린다. 목록과 목표는 각 상점이 직접 알린다.
    const off = onEveryMachine((server) => followMachine(server, {
      attention: () => { if (!commodoreListLoaded(server)) watching.emit(); },
      status: watching.emit,
      label: watching.emit,
      list: () => undefined,
    }));
    const offManaged = getScreenSlots()?.shell.managed?.states.subscribe(watching.emit);
    watching.emit();
    return () => { off(); offManaged?.(); watching.emit(); };
  }, [enabled]);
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
    const settle = (): void => { timer ??= setTimeout(flush, OTHER_MACHINE_SETTLE_MS); };
    // 처음 열면 머신마다 응답이 여러 번에 나눠 온다. 화면의 서버가 그대로면 모아서 한 번에 그린다.
    const listener = (): void => {
      const active = getActiveServer();
      const now = active && flowServers(lead).length > 1 ? readMachine(active, lead, clusters) : null;
      if (now === null || now !== seen) {
        seen = now;
        flush();
      } else settle();
    };
    const offs = [
      onEveryMachine((server) => {
        const other = (): void => {
          const active = getActiveServer();
          // 화면의 서버는 아래 공통 구독에서 받는다. 첫 응답과 서버 전환 때만 화면을 다시 확인한다.
          if (server === active) return;
          if (seen && seen.roster.server === active) settle();
          else listener();
        };
        // 묶음은 서버를 지정해도 함대 전체의 목표 변경을 알린다.
        const own = [subscribeCommodoreList(other, server), subscribeSidebar(other, server), subscribeServerConsoleState(server, other), clusters.subscribe(listener, server)];
        return () => { for (const off of own) off(); };
      }),
      subscribeCommodoreList(listener), subscribeSidebar(listener), subscribeConsoleState(listener), subscribeObjective(listener), clusters.subscribe(listener),
      subscribeActiveServer(listener, { immediate: false }), subscribeFleetLead(listener), subscribeServers(listener), watching.subscribe(listener),
    ];
    return () => {
      if (timer !== null) clearTimeout(timer);
      for (const off of offs) off();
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

/** 어느 머신의 사령관이든 질문이 바뀌면 부른다. */
export function subscribeFlowAsks(listener: () => void): () => void {
  const active = getActiveServer();
  const offs = [
    subscribeCommodore(listener),
    // 화면의 서버는 위에서 이미 받는다.
    onEveryMachine((server) => server === active ? () => undefined : subscribeCommodoreLive(listener, server)),
  ];
  return () => { for (const off of offs) off(); };
}

interface FlowOrder { readonly order: readonly string[]; readonly layout: SidebarLayout }

/** 사령관의 차례와 섹션. 머신이 여럿이면 사이드바가 함대 전체에 쓰는 배치를 그대로 따른다. */
export function useFlowOrder(machines: readonly FlowRoster[]): FlowOrder {
  const unified = useUnifiedSidebarOrder(machines.length > 1);
  return useMemo(() => {
    const [first] = machines;
    if (machines.length <= 1 && first) return { order: first.order, layout: first.layout };
    const lead = machines.find((machine) => machine.lead)?.server;
    if (unified && unified.commodoreIds.length > 0 && lead) {
      const { layout } = unified;
      const known = new Set(machines.flatMap(({ server }) => server ? [resolveStoreMachineId(server, lead.id)] : []));
      return {
        order: unified.commodoreIds,
        layout: {
          ...first!.layout,
          sections: layout.sections.map(({ id, name }) => ({ id, name, collapsed: false })),
          membership: Object.fromEntries(layout.membership.flatMap((item) => item.sectionId && known.has(item.consoleId) ? [[item.commodoreId, item.sectionId]] : [])),
        },
      };
    }
    // 함대 배치가 없는 화면(휴대폰 등)에서는 대표부터 머신마다의 배치를 잇는다.
    return {
      order: machines.flatMap(({ order, commodores }) => {
        const known = new Set(order);
        return [...order, ...commodores.map((row) => row.commodoreId).filter((id) => !known.has(id))];
      }),
      layout: {
        ...first!.layout,
        sections: machines.flatMap((machine) => machine.layout.sections),
        membership: Object.assign({}, ...[...machines].reverse().map((machine) => machine.layout.membership)),
      },
    };
  }, [machines, unified]);
}
