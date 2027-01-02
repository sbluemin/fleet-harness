import { useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { ObjectiveRuntimeState } from "@fleet-console/protocol/features/execution/shared/runtime-state";
import { commodoreListLoaded, readCommodoreList, readLastCommodoreList, serverOfCommodore, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { readTaskforces } from "../../../../features/commodore/client/taskforce/state.js";
import type { CommodoreClientHost } from "../../../../features/commodore/shared/contracts/client.js";
import { GroupClusterProvider } from "../../../../features/execution/client/agent/chat/group-timeline-store.js";
import type { ObjectiveCluster, ObjectiveClusterSource } from "../../../../features/objectives/shared/objective-clusters.js";
import { messageCommodoreMention } from "../../../../features/commodore/client/commodore-mention.js";
import { messageAgentSession } from "../../../../features/execution/client/agent/api.js";
import type { WorldClusterSource, WorldFleetPort, WorldMessageResult } from "../../../../features/the-world/client/deps.js";
import { getWorldStoreSnapshot, isWorldForegroundLifecycle, isWorldLoadedLifecycle, subscribeWorldStore, useWorldForeground } from "../../../../features/the-world/client/world-store.js";
import type { WorldCommodoreRow, WorldMachineRef } from "../../../../features/the-world/shared/world-types.js";
import { AvatarBookScope } from "../../../../features/commodore/client/avatars/avatar-events.js";
import { StoppedConnectionCard } from "../app/connection-status-card.js";
import { getFleetLead, getFleetMachines, onEveryMachine, useFleetLead } from "../runtime/fleet.js";
import { MachineScope } from "../runtime/machine-scope.js";
import { useManagedServer } from "../runtime/managed-server.js";
import { getScreenSlots } from "../runtime/screen-runtime.js";
import { useOptionalSlotValue } from "../runtime/screen-context.js";
import { getServerAttentionSnapshot, subscribeServerAttention } from "../runtime/server-attention.js";
import type { ServerStore } from "../runtime/server-store.js";
import { isMachineOff, memoize, NO_RUN, readFleetBook, rosterRows, serverOfObjective, subscribeFleetBook } from "./fleet-machines.js";
import { createListenerSet } from "./listener-set.js";
import { getServerConsoleState, ownObjectiveRuntime, subscribeServerConsoleState } from "./store.js";
import type { ObjectiveRecord } from "./types.js";

/**
 * 함대의 월드에 모든 머신의 사령관을 세운다. 월드 자신의 것(날씨·도감·우체통)은 언제나 대표의 것이고,
 * 사령관의 것(상태·목표·말)은 그 사령관이 사는 머신의 것이다.
 */

const fleetChanges = createListenerSet();

/** 월드에 선 머신. 처음 읽은 것이 다 모이기 전에 세우면 마을이 들어설 때마다 월드가 다시 지어진다. */
const joined = new WeakSet<ServerStore>();
const metricsRead = new WeakSet<ServerStore>();

/** 처음 들어갈 때 다른 머신을 기다리는 한도. 늦은 머신은 닿은 뒤에 한꺼번에 선다. */
const FIRST_GATHER_MS = 900;

/** 월드에 선 머신. 대표가 맨 앞이라 자리도 대표의 사령관이 먼저 갖는다. 월드가 떠 있지 않으면 함대의 머신 전부다. */
export function worldMachines(): readonly ServerStore[] {
  const machines = getFleetMachines();
  if (machines.length <= 1 || !isWorldLoadedLifecycle(getWorldStoreSnapshot().lifecycle)) return machines;
  return machines.filter((server, index) => index === 0 || joined.has(server));
}

/** 지금 상태를 믿을 수 있는 머신. 끊긴 머신의 목표와 실행은 거둔다. */
export function reachableMachines(): readonly ServerStore[] {
  return worldMachines().filter((server, index) => index === 0 || !isMachineOff(server));
}

/** 그 사령관이 사는 머신. 모르는 사령관이면 대표다. */
export const homeOfCommodore = (commodoreId: string): ServerStore | null => serverOfCommodore(commodoreId) ?? getFleetLead();

/** 그 목표가 사는 머신. 모르는 목표면 대표다. */
export const homeOfObjective = (objectiveId: string): ServerStore | null => serverOfObjective(objectiveId) ?? getFleetLead();

const mergeCommodores = memoize((): readonly WorldCommodoreRow[] => {
  const seen = new Set<string>();
  return worldMachines().flatMap((server, index) => {
    const listed = readLastCommodoreList(server) ?? rosterRows(server);
    // 같은 사령관이 두 머신에 있으면(콘솔 폴더를 통째로 옮긴 경우) 앞 머신의 것 하나만 선다.
    const rows = listed.filter((row) => !seen.has(row.commodoreId));
    for (const row of rows) seen.add(row.commodoreId);
    if (index === 0) return rows;
    const offline = isMachineOff(server);
    const machine: WorldMachineRef = { id: server.id, label: server.connection.label.get() || server.id, offline };
    return rows.map((row) => ({ ...row, machine, ...(offline ? { run: NO_RUN } : {}) }));
  });
});

export function readFleetCommodores(): readonly WorldCommodoreRow[] {
  const machines = worldMachines();
  const [first] = machines;
  if (!first) return readCommodoreList(null);
  if (machines.length === 1) {
    const listed = readLastCommodoreList(first);
    if (listed) return listed;
  }
  return mergeCommodores(machines.flatMap((server) => [
    server, readLastCommodoreList(server) ?? getServerAttentionSnapshot(server).roster, isMachineOff(server), server.connection.label.get(),
  ]));
}

/** 월드에 선 머신이 바뀌거나 끊기거나 돌아오면 부른다. */
export const subscribeWorldMachines = fleetChanges.subscribe;

export function subscribeFleetCommodores(listener: () => void): () => void {
  return subscribeEveryMachine((server) => {
    const offList = subscribeCommodoreList(listener, server);
    const offRoster = subscribeServerAttention(server, () => { if (readLastCommodoreList(server) === null) listener(); });
    return () => { offList(); offRoster(); };
  }, listener);
}

export function subscribeEveryMachine(bind: (server: ServerStore) => () => void, listener: () => void): () => void {
  const offs = [onEveryMachine(bind), subscribeWorldMachines(listener)];
  return () => { for (const off of offs) off(); };
}

/** 함대 전체의 목표 묶음. 끊긴 머신의 것은 사이드바처럼 거둔다. */
export function createFleetClusters(source: ObjectiveClusterSource): WorldClusterSource {
  const merge = memoize((): readonly ObjectiveCluster[] => reachableMachines().flatMap((server) => source.get(server)));
  return {
    subscribe: (listener) => {
      const offs = [source.subscribe(listener), subscribeWorldMachines(listener)];
      return () => { for (const off of offs) off(); };
    },
    get: () => {
      const machines = reachableMachines();
      if (machines.length <= 1) return source.get(machines[0] ?? null);
      return merge(machines.map((server) => source.get(server)));
    },
  };
}

const mergeRecords = memoize((): readonly ObjectiveRecord[] => reachableMachines().flatMap((server) => getServerConsoleState(server).objectiveRecords));
export function readFleetObjectiveRecords(): readonly ObjectiveRecord[] {
  const machines = reachableMachines();
  if (machines.length <= 1) return getServerConsoleState(machines[0] ?? null).objectiveRecords;
  return mergeRecords(machines.map((server) => getServerConsoleState(server).objectiveRecords));
}

const mergeRuntime = memoize((): Readonly<Record<string, ObjectiveRuntimeState>> => Object.assign({}, ...reachableMachines().map((server) => ownObjectiveRuntime(server))));
export function readFleetObjectiveRuntime(): Readonly<Record<string, ObjectiveRuntimeState>> {
  const machines = reachableMachines();
  if (machines.length <= 1) return ownObjectiveRuntime(machines[0] ?? null);
  return mergeRuntime(machines.map((server) => ownObjectiveRuntime(server)));
}

export function subscribeFleetObjectiveRecords(listener: () => void): () => void {
  return subscribeEveryMachine((server) => subscribeServerConsoleState(server, listener), listener);
}

/** 월드가 사령관을 읽는 창구. 어느 머신의 사령관이든 그 머신의 상태를 읽는다. */
export function createFleetCommodoreHost(host: CommodoreClientHost): CommodoreClientHost {
  return {
    ...host,
    read: (commodoreId, server = homeOfCommodore(commodoreId)) => {
      const read = host.read(commodoreId, server);
      return !server || server === getFleetLead() || !isMachineOff(server) ? read : { ...read, asks: [] };
    },
    subscribe: (listener) => subscribeEveryMachine((server) => host.subscribe(listener, server), listener),
    ids: () => readFleetCommodores().map((row) => row.commodoreId),
    load: (commodoreId, server = homeOfCommodore(commodoreId)) => host.load(commodoreId, server),
  };
}

const failed = (error: unknown): WorldMessageResult => ({ ok: false, error: error instanceof Error ? error.message : String(error) });

/** 말은 그 사령관이 사는 머신으로 간다. */
export async function sendToWorldCommodore(host: CommodoreClientHost, commodoreId: string, text: string): Promise<WorldMessageResult> {
  const server = homeOfCommodore(commodoreId);
  try {
    if (host.read(commodoreId, server).view === null) await host.load(commodoreId, server);
    await messageCommodoreMention(`commodore:${commodoreId}`, text, server);
    return { ok: true };
  } catch (error) {
    return failed(error);
  }
}

export async function sendToWorldObjective(objectiveId: string, text: string): Promise<WorldMessageResult> {
  try {
    await messageAgentSession(objectiveId, text, undefined, undefined, homeOfObjective(objectiveId));
    return { ok: true };
  } catch (error) {
    return failed(error);
  }
}

/** 원탁이 놓인 콘솔. 구성원은 함대의 어느 머신에나 산다. */
export const taskforceHome = (taskforceId: string): ServerStore | null =>
  worldMachines().find((server) => readTaskforces(server).some((row) => row.id === taskforceId)) ?? getFleetLead();

/** 이 머신에서 여는 월드 안쪽 화면. 끊긴 머신이면 그 자리에 연결 상태를 보인다. */
export function MachineStage({ server, children }: { readonly server: ServerStore | null; readonly children: ReactNode }) {
  const status = useOptionalSlotValue(server?.connection.status ?? null, "open");
  const { lifecycle } = useManagedServer(server);
  const lead = useFleetLead();
  const off = server !== null && server !== lead
    && (status === "closed" || status === "unauthorized" || status === "incompatible" || status === "connecting" || lifecycle === "stopped" || lifecycle === "failed" || lifecycle === "starting");
  return (
    <MachineScope machine={server}>
      <div className="the-world-machine-stage">
        {off ? <div className="the-world-machine-off"><StoppedConnectionCard store={server} scoped /></div> : children}
      </div>
    </MachineScope>
  );
}

/** 월드에 선 머신을 살핀다. 마을 크기를 정하는 폴더 지표(`readMetrics`)만 월드가 앞에 있을 때 읽는다. */
export function installWorldFleet(readMetrics: (server: ServerStore) => Promise<void>): () => void {
  let foreground = false;
  let loaded = false;
  let asked = new WeakSet<ServerStore>();
  const gather = (server: ServerStore): void => {
    if (!foreground || server === getFleetLead()) return;
    const off = isMachineOff(server);
    const listed = commodoreListLoaded(server);
    if (listed && !off && !asked.has(server)) {
      asked.add(server);
      void readMetrics(server).catch(() => undefined).finally(() => { metricsRead.add(server); gather(server); });
    }
    const known = listed ? off || metricsRead.has(server) : off && getServerAttentionSnapshot(server).roster !== null;
    if (!known || joined.has(server)) return;
    joined.add(server);
    fleetChanges.emit();
  };
  const changed = (server: ServerStore): void => { gather(server); fleetChanges.emit(); };
  const offMachines = onEveryMachine((server) => {
    const offs = [
      server.subscribeStatus(() => { changed(server); }),
      server.connection.label.subscribe(() => { fleetChanges.emit(); }),
      subscribeCommodoreList(() => { gather(server); }, server),
      subscribeServerAttention(server, () => { gather(server); }),
    ];
    changed(server);
    return () => { for (const off of offs) off(); fleetChanges.emit(); };
  });
  const offManaged = getScreenSlots()?.shell.managed?.states.subscribe(() => { for (const server of getFleetMachines()) gather(server); fleetChanges.emit(); });
  const sync = (): void => {
    const { lifecycle } = getWorldStoreSnapshot();
    const entered = !foreground && isWorldForegroundLifecycle(lifecycle);
    foreground = isWorldForegroundLifecycle(lifecycle);
    if (entered) {
      asked = new WeakSet();
      for (const server of getFleetMachines()) gather(server);
    }
    if (loaded === isWorldLoadedLifecycle(lifecycle)) return;
    loaded = !loaded;
    fleetChanges.emit();
  };
  const offWorld = subscribeWorldStore(sync);
  sync();
  return () => { offWorld(); offMachines(); offManaged?.(); };
}

const gathered = (): boolean => getFleetMachines().every((server, index) => index === 0 || joined.has(server) || isMachineOff(server));

export function createWorldFleetPort(clusters: WorldClusterSource): WorldFleetPort {
  return {
    Scope({ children }) {
      const book = useSyncExternalStore(subscribeFleetBook, readFleetBook, readFleetBook);
      return (
        <MachineScope machine={useFleetLead()}>
          <GroupClusterProvider value={clusters}>
            <AvatarBookScope.Provider value={book}>{children}</AvatarBookScope.Provider>
          </GroupClusterProvider>
        </MachineScope>
      );
    },
    useGathered() {
      const foreground = useWorldForeground();
      const ready = useSyncExternalStore(subscribeWorldMachines, gathered, gathered);
      const [late, setLate] = useState(false);
      useLayoutEffect(() => {
        if (!foreground || ready) { setLate(false); return undefined; }
        const timer = setTimeout(() => setLate(true), FIRST_GATHER_MS);
        return () => clearTimeout(timer);
      }, [foreground, ready]);
      return ready || late;
    },
  };
}
