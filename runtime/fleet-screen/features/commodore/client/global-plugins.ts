import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { ClientConsoleEventsCapability } from "../../workbench/shared/navigation-ports.js";
import type { GlobalPluginReach, GlobalPluginsView } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import type { CommodoreEvent } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { onEveryMachine } from "../../../core/client/src/runtime/fleet.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { COMMODORE_CHANNEL, postCommodorePlugins } from "./commodore-state.js";

interface GlobalPluginsState {
  readonly view: GlobalPluginsView | null;
  readonly error: string | null;
}
interface GlobalPluginsBucket {
  state: GlobalPluginsState;
  inflight: Promise<void> | null;
  revision: number;
  /** 아직 저장이 끝나지 않은 켜고 끄기. 남아 있는 동안에는 읽어 온 목록이 누른 것보다 낡았을 수 있다. */
  reachPending: number;
  reachQueue: Promise<void>;
  disposed: boolean;
  readonly listeners: Set<() => void>;
}
const buckets = createServerBucket<GlobalPluginsBucket>({
  key: "commodore:global-plugins",
  create: () => ({
    state: { view: null, error: null }, inflight: null, revision: 0, reachPending: 0, reachQueue: Promise.resolve(), disposed: false, listeners: new Set(),
  }),
  dispose: (bucket) => { bucket.disposed = true; bucket.listeners.clear(); },
});
let active = false;

function publish(bucket: GlobalPluginsBucket, next: GlobalPluginsState): void {
  if (bucket.disposed) return;
  bucket.state = next;
  for (const listener of [...bucket.listeners]) listener();
}

/** 사건이 읽기와 겹치면 낡은 응답을 적용하지 않고 한 번 더 읽는다. 목록 응답이 진실이다. */
export function loadGlobalPlugins(server: ServerStore | null): Promise<void> {
  const bucket = buckets.of(server);
  if (!active || bucket.disposed) return Promise.resolve();
  if (bucket.inflight) return bucket.inflight;
  const started = bucket.revision;
  const pending = postCommodorePlugins<GlobalPluginsView>("/commodore/plugins/global/list", {}, server)
    .then((view) => { if (started === bucket.revision && bucket.reachPending === 0) publish(bucket, { view, error: null }); }, (error) => {
      if (started === bucket.revision) publish(bucket, { ...bucket.state, error: error instanceof Error ? error.message : "failed" });
    }).finally(() => {
      if (bucket.inflight === pending) bucket.inflight = null;
      if (started !== bucket.revision) void loadGlobalPlugins(server);
    });
  bucket.inflight = pending;
  return pending;
}
export const readGlobalPlugins = (server: ServerStore | null): GlobalPluginsView | null => buckets.of(server).state.view;
export function subscribeGlobalPlugins(server: ServerStore | null, listener: () => void): () => void {
  const { listeners } = buckets.of(server);
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function useGlobalPlugins(): GlobalPluginsState {
  const server = useMachine();
  const bucket = buckets.of(server);
  const subscribe = useCallback((listener: () => void) => subscribeGlobalPlugins(server, listener), [server]);
  const read = useCallback(() => bucket.state, [bucket]);
  useEffect(() => { if (bucket.state.view === null) void loadGlobalPlugins(server); }, [bucket, server]);
  return useSyncExternalStore(subscribe, read, read);
}
export async function setGlobalPlugin(pluginId: string, installed: boolean, trusted: boolean, server: ServerStore | null): Promise<void> {
  const bucket = buckets.of(server);
  // 앞서 누른 켜고 끄기가 제거보다 늦게 닿으면 서버는 새 설치로 받는다. 먼저 끝나기를 기다린다.
  await bucket.reachQueue;
  const view = await postCommodorePlugins<GlobalPluginsView>("/commodore/plugins/global/set", { pluginId, installed, ...(trusted ? { trusted: true } : {}) }, server);
  bucket.revision += 1;
  publish(bucket, { view, error: null });
}
const reachList = (excluded: readonly string[] | undefined, id: string, on: boolean | undefined): readonly string[] => {
  const rest = (excluded ?? []).filter((item) => item !== id);
  return on === undefined ? excluded ?? [] : on ? rest : [...rest, id];
};
/**
 * 전역 설치를 목표·제독 세션에도 실을지. 설치 목록과 말하지 않은 쪽은 서버가 그대로 둔다.
 * 누른 대로 바로 보이고 저장은 누른 순서대로 하나씩 간다. 그동안의 중간 응답은 화면에 쓰지 않아, 빠르게 되풀이해 눌러도
 * 마지막에 누른 것이 남는다. 저장에 실패하면 서버의 실제 상태를 다시 읽는다.
 */
export function setGlobalPluginReach(pluginId: string, reach: GlobalPluginReach, server: ServerStore | null): Promise<void> {
  const bucket = buckets.of(server);
  const { view } = bucket.state;
  if (view) publish(bucket, { ...bucket.state, view: {
    ...view,
    objectiveExcluded: reachList(view.objectiveExcluded, pluginId, reach.forObjectives),
    admiralExcluded: reachList(view.admiralExcluded, pluginId, reach.forAdmiral),
  } });
  bucket.reachPending += 1;
  const save = bucket.reachQueue.then(async () => {
    try {
      const saved = await postCommodorePlugins<GlobalPluginsView>("/commodore/plugins/global/set", { pluginId, installed: true, ...reach }, server);
      bucket.reachPending -= 1;
      bucket.revision += 1;
      if (bucket.reachPending === 0) publish(bucket, { view: saved, error: null });
    } catch (error) {
      bucket.reachPending -= 1;
      bucket.revision += 1;
      void loadGlobalPlugins(server);
      throw error;
    }
  });
  bucket.reachQueue = save.catch(() => undefined);
  return save;
}
/** 함대의 모든 머신에서 설치 목록을 읽어 두고, 그 머신의 사건이 오면 그 머신의 것만 다시 읽는다. */
export function installGlobalPlugins(events: ClientConsoleEventsCapability): () => void {
  active = true;
  const refresh = (server: ServerStore) => {
    buckets.of(server).revision += 1;
    void loadGlobalPlugins(server);
  };
  const off = events.subscribe(COMMODORE_CHANNEL, (payload, server) => {
    if ((payload as CommodoreEvent | null)?.op === "global-plugins") refresh(server);
  });
  const offReconnect = events.onReconnect?.(refresh);
  const offMachines = onEveryMachine((server) => {
    if (server.isOpen()) refresh(server);
    return server.subscribeStatus((status) => { if (status === "open" && buckets.of(server).state.view === null) refresh(server); });
  });
  return () => { off(); offReconnect?.(); offMachines(); active = false; };
}
