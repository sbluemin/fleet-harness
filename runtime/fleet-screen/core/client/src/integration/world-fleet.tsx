import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { ObjectiveRuntimeState } from "@fleet-console/protocol/features/execution/shared/runtime-state";
import { commodoreListLoaded, readCommodoreList, serverOfCommodore, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import type { CommodoreClientHost } from "../../../../features/commodore/shared/contracts/client.js";
import { GroupClusterProvider } from "../../../../features/execution/client/agent/chat/group-timeline-store.js";
import type { ObjectiveCluster, ObjectiveClusterSource } from "../../../../features/objectives/shared/objective-clusters.js";
import { messageCommodoreMention } from "../../../../features/commodore/client/commodore-mention.js";
import { messageAgentSession } from "../../../../features/execution/client/agent/api.js";
import type { WorldFleetPort, WorldMessageResult } from "../../../../features/the-world/client/deps.js";
import { getWorldStoreSnapshot, isWorldForegroundLifecycle, subscribeWorldStore, useWorldForeground } from "../../../../features/the-world/client/world-store.js";
import type { WorldCommodoreRow, WorldMachineRef } from "../../../../features/the-world/shared/world-types.js";
import { AvatarBookScope } from "../../../../features/commodore/client/avatars/avatar-events.js";
import { StoppedConnectionCard } from "../app/connection-status-card.js";
import { FleetLeadScope } from "../runtime/fleet-lead-scope.js";
import { getFleetLead, getFleetMachines, goToFleetLead, subscribeFleetLead } from "../runtime/fleet-lead.js";
import { useManagedServer } from "../runtime/managed-server.js";
import { getScreenSlots } from "../runtime/screen-runtime.js";
import { useOptionalSlotValue } from "../runtime/screen-context.js";
import { getServerAttentionSnapshot, startServerAttention, subscribeServerAttention } from "../runtime/server-attention.js";
import { isServerBootAuthorized } from "../runtime/server-boot.js";
import { getActiveServer, selectActiveServer, subscribeActiveServer, subscribeServers } from "../runtime/server-bucket.js";
import { serverUrgentCount } from "../runtime/server-navigation.js";
import { ServerScope } from "../runtime/server-scope.js";
import type { ServerStore } from "../runtime/server-store.js";
import { isServerLive } from "../runtime/server-watch.js";
import { followMachine, isMachineOff, memoize, NO_RUN, onEveryMachine, readFleetBook, rosterRows, serverOfObjective, standOn, subscribeFleetBook } from "./fleet-machines.js";
import { createListenerSet } from "./listener-set.js";
import { getServerConsoleState, getState, ownObjectiveRuntime, subscribe, subscribeServerConsoleState } from "./store.js";
import type { ObjectiveRecord } from "./types.js";

/**
 * 함대의 월드에 모든 머신의 사령관을 세운다.
 *
 * - 월드 자신의 것(날씨·도감·우체통)은 언제나 대표의 것이고, 사령관의 것(상태·목표·말)은 그 사령관이 사는 머신의 것이다.
 * - 월드가 앞에 있는 동안만 다른 머신을 지켜본다(`watchServer`). 월드를 내리면 모두 놓는다.
 * - 사령관을 열면 화면의 서버를 그 머신으로 옮긴다. 대화·입력·목표 화면이 본체 사령관일 때와 같은 코드로 돌고, 월드는 대표에 묶여 그대로다.
 */

const fleetChanges = createListenerSet();

/** 월드에 선 머신. 처음 읽은 것이 다 모이기 전에 세우면 마을이 들어설 때마다 월드가 다시 지어진다. */
const joined = new WeakSet<ServerStore>();
const metricsRead = new WeakSet<ServerStore>();

/** 처음 들어갈 때 다른 머신을 기다리는 한도. 늦은 머신은 닿은 뒤에 한꺼번에 선다. */
const FIRST_GATHER_MS = 900;

/** 월드에 선 머신. 대표가 맨 앞이라 자리도 대표의 사령관이 먼저 갖는다. */
export function worldMachines(): readonly ServerStore[] {
  return getFleetMachines().filter((server, index) => index === 0 || joined.has(server));
}

/** 지금 상태를 믿을 수 있는 머신. 끊겼거나 받지 않는 머신의 목표와 실행은 거둔다. */
export function reachableMachines(): readonly ServerStore[] {
  return worldMachines().filter((server, index) => index === 0 || (!isMachineOff(server) && isServerLive(server)));
}

const mergeCommodores = memoize((): readonly WorldCommodoreRow[] => {
  const seen = new Set<string>();
  return worldMachines().flatMap((server, index) => {
    const listed = commodoreListLoaded(server) ? readCommodoreList(server) : rosterRows(server);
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
  if (machines.length <= 1) return readCommodoreList(machines[0]);
  return mergeCommodores(machines.flatMap((server) => [
    server, readCommodoreList(server), commodoreListLoaded(server) ? null : getServerAttentionSnapshot(server).roster, isMachineOff(server), server.connection.label.get(),
  ]));
}

/** 월드에 선 머신이 바뀌거나 끊기거나 돌아오면 부른다. */
export const subscribeWorldMachines = fleetChanges.subscribe;

export function subscribeFleetCommodores(listener: () => void): () => void {
  const offs = [onEveryMachine((server) => subscribeCommodoreList(listener, server)), subscribeCommodoreList(listener), subscribeWorldMachines(listener)];
  return () => { for (const off of offs) off(); };
}

export function subscribeEveryMachine(bind: (server: ServerStore) => () => void, listener: () => void): () => void {
  const offs = [onEveryMachine(bind), subscribeWorldMachines(listener), subscribeActiveServer(listener, { immediate: false })];
  return () => { for (const off of offs) off(); };
}

/** 함대 전체의 목표 묶음. 끊긴 머신의 것은 사이드바처럼 거둔다. */
export function createFleetClusters(source: ObjectiveClusterSource): ObjectiveClusterSource {
  const merge = memoize((): readonly ObjectiveCluster[] => reachableMachines().flatMap((server) => source.get(server)));
  return {
    subscribe: (listener) => subscribeEveryMachine((server) => source.subscribe(listener, server), listener),
    get: () => {
      const machines = reachableMachines();
      if (machines.length <= 1) return source.get(machines[0]);
      return merge(machines.map((server) => source.get(server)));
    },
  };
}

const mergeRecords = memoize((): readonly ObjectiveRecord[] => reachableMachines().flatMap((server) => getServerConsoleState(server).objectiveRecords));
export function readFleetObjectiveRecords(): readonly ObjectiveRecord[] {
  const machines = reachableMachines();
  if (machines.length === 0) return getState().objectiveRecords;
  if (machines.length === 1) return getServerConsoleState(machines[0]!).objectiveRecords;
  return mergeRecords(machines.map((server) => getServerConsoleState(server).objectiveRecords));
}

const mergeRuntime = memoize((): Readonly<Record<string, ObjectiveRuntimeState>> => Object.assign({}, ...reachableMachines().map((server) => ownObjectiveRuntime(server))));
export function readFleetObjectiveRuntime(): Readonly<Record<string, ObjectiveRuntimeState>> {
  const machines = reachableMachines();
  if (machines.length <= 1) return ownObjectiveRuntime(machines[0]);
  return mergeRuntime(machines.map((server) => ownObjectiveRuntime(server)));
}

export function subscribeFleetObjectiveRecords(listener: () => void): () => void {
  const off = subscribeEveryMachine((server) => subscribeServerConsoleState(server, listener), listener);
  const offActive = subscribe(listener);
  return () => { off(); offActive(); };
}

/** 월드가 사령관을 읽고 여는 창구. 어느 머신의 사령관이든 그 머신의 상태를 읽고 그 머신에서 연다. */
export function createFleetCommodoreHost(host: CommodoreClientHost): CommodoreClientHost {
  return {
    ...host,
    read: (commodoreId, server = serverOfCommodore(commodoreId) ?? undefined) => {
      const read = host.read(commodoreId, server);
      return !server || server === getFleetLead() || isServerLive(server) ? read : { ...read, asks: [] };
    },
    subscribe: (listener) => {
      const offActive = host.subscribe(listener);
      const off = subscribeEveryMachine((server) => host.subscribe(listener, server), listener);
      return () => { offActive(); off(); };
    },
    ids: () => readFleetCommodores().map((row) => row.commodoreId),
    load: (commodoreId, server = serverOfCommodore(commodoreId) ?? undefined) => host.load(commodoreId, server),
    open: (commodoreId, options) => {
      standOn(serverOfCommodore(commodoreId));
      return host.open(commodoreId, options);
    },
  };
}

const failed = (error: unknown): WorldMessageResult => ({ ok: false, error: error instanceof Error ? error.message : String(error) });

/** 말은 그 사령관이 사는 머신으로 간다. 받을 머신은 처음에 정하므로, 기다리는 사이 화면이 옮겨 가도 따라가지 않는다. */
export async function sendToWorldCommodore(host: CommodoreClientHost, commodoreId: string, text: string): Promise<WorldMessageResult> {
  const server = serverOfCommodore(commodoreId) ?? undefined;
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
    await messageAgentSession(objectiveId, text, undefined, undefined, serverOfObjective(objectiveId) ?? getActiveServer());
    return { ok: true };
  } catch (error) {
    return failed(error);
  }
}

/** 이 머신에서 여는 월드 안쪽 화면. 조작이 엉뚱한 머신으로 가지 않게, 화면의 서버가 이 머신일 때만 누를 수 있다. */
export function MachineStage({ server, children }: { readonly server: ServerStore | null; readonly children: ReactNode }) {
  const screen = useSyncExternalStore((listener) => subscribeActiveServer(listener, { immediate: false }), getActiveServer, getActiveServer);
  const status = useOptionalSlotValue(server?.connection.status ?? null, "open");
  const { lifecycle } = useManagedServer(server);
  const here = server === null || screen === server;
  // 옮겨 가기 전의 첫 렌더에서는 안쪽이 다른 머신에 물어보지 않게 아무것도 세우지 않는다. 그리기 전에 옮긴다.
  const arrived = useRef(here);
  if (here) arrived.current = true;
  const [, redraw] = useState(0);
  useLayoutEffect(() => {
    standOn(server);
    if (!arrived.current) redraw((count) => count + 1);
  }, [server]);
  if (!here && !arrived.current) return null;
  const off = server !== null && server !== getFleetLead()
    && (status === "closed" || status === "unauthorized" || status === "incompatible" || status === "connecting" || lifecycle === "stopped" || lifecycle === "failed" || lifecycle === "starting");
  return (
    <ServerScope server={server}>
      <div className="the-world-machine-stage" onPointerDownCapture={() => standOn(server)}>
        <div className="the-world-machine-stage-body" inert={!here}>
          {off ? <div className="the-world-machine-off"><StoppedConnectionCard store={server} scoped /></div> : children}
        </div>
      </div>
    </ServerScope>
  );
}

/** 월드가 앞에 있는 동안 다른 머신을 지켜본다. `readMetrics`는 마을 크기를 정하는 폴더 지표다. */
export function installWorldFleet(readMetrics: (server: ServerStore) => Promise<void>): () => void {
  let release: (() => void) | null = null;
  const watch = (server: ServerStore): (() => void) => {
    const lead = server === getFleetLead();
    const join = (): void => {
      if (lead || joined.has(server)) return;
      const known = commodoreListLoaded(server) ? metricsRead.has(server) || isMachineOff(server) : isMachineOff(server) && getServerAttentionSnapshot(server).roster !== null;
      if (!known) return;
      joined.add(server);
      fleetChanges.emit();
    };
    let asked = false;
    const readFolders = (): void => {
      if (lead || asked || !isServerLive(server) || !isServerBootAuthorized(server) || !commodoreListLoaded(server)) { join(); return; }
      asked = true;
      void readMetrics(server).catch(() => undefined).finally(() => { metricsRead.add(server); join(); });
    };
    const status = (): void => { readFolders(); fleetChanges.emit(); };
    const off = followMachine(server, { attention: join, status, label: fleetChanges.emit, list: readFolders });
    readFolders();
    return off;
  };
  const sync = (): void => {
    const foreground = isWorldForegroundLifecycle(getWorldStoreSnapshot().lifecycle);
    if (foreground && !release) {
      const offMachines = onEveryMachine(watch);
      const offManaged = getScreenSlots()?.shell.managed?.states.subscribe(() => { fleetChanges.emit(); });
      release = () => { offMachines(); offManaged?.(); };
      fleetChanges.emit();
    } else if (!foreground && release) {
      release();
      release = null;
    }
  };
  const offWorld = subscribeWorldStore(sync);
  const offServers = subscribeServers(() => { fleetChanges.emit(); });
  sync();
  return () => { offWorld(); offServers(); release?.(); release = null; };
}

const gathered = (): boolean => getFleetMachines().every((server, index) => index === 0 || joined.has(server) || isMachineOff(server));

export function createWorldFleetPort(clusters: ObjectiveClusterSource): WorldFleetPort {
  return {
    open() {
      const lead = getFleetLead();
      if (!lead || lead === getActiveServer() || isServerBootAuthorized(lead)) return true;
      // 대표가 끊겼으면 월드 대신 그 연결 상태를 보인다.
      goToFleetLead();
      return false;
    },
    // 월드를 열지 않은 동안에는 다른 머신의 사령관을 명부로만 안다.
    isWaiting: () => getFleetMachines().some((server) => !isServerLive(server) && serverUrgentCount(getServerAttentionSnapshot(server)) > 0),
    subscribe: (listener) => subscribeEveryMachine((server) => {
      const stop = startServerAttention(server);
      const off = subscribeServerAttention(server, listener);
      return () => { off(); stop(); };
    }, listener),
    Scope({ children }) {
      const book = useSyncExternalStore(subscribeFleetBook, readFleetBook, readFleetBook);
      return (
        <FleetLeadScope>
          <GroupClusterProvider value={clusters}>
            <AvatarBookScope.Provider value={book}>{children}</AvatarBookScope.Provider>
          </GroupClusterProvider>
        </FleetLeadScope>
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
      return useMemo(() => ready || late, [ready, late]);
    },
  };
}
