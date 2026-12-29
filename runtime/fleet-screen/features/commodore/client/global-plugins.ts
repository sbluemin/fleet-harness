import { useEffect, useSyncExternalStore } from "react";
import type { ClientConsoleEventsCapability } from "../../workbench/shared/navigation-ports.js";
import type { GlobalPluginReach, GlobalPluginsView } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import type { CommodoreEvent } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { useOtherServer, useOtherServerValue } from "../../../core/client/src/runtime/other-server.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
import { COMMODORE_CHANNEL, postCommodorePlugins } from "./commodore-state.js";

interface GlobalPluginsState {
  readonly view: GlobalPluginsView | null;
  readonly error: string | null;
}
let state: GlobalPluginsState = { view: null, error: null };
let inflight: Promise<void> | null = null;
let revision = 0;
let switchGeneration = 0;
let active = false;
/** 아직 저장이 끝나지 않은 켜고 끄기. 남아 있는 동안에는 읽어 온 목록이 누른 것보다 낡았을 수 있다. */
let reachPending = 0;
let reachQueue: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();
function publish(next: GlobalPluginsState): void {
  state = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function resetGlobalPluginsForSwitch(): void {
  switchGeneration += 1;
  revision += 1;
  reachPending = 0;
  reachQueue = Promise.resolve();
  inflight = null;
  if (state.view !== null || state.error !== null) {
    publish({ view: null, error: null });
  }
}

registerConnectionSwitchReset("commodore:global-plugins", resetGlobalPluginsForSwitch);

/** 사건이 읽기와 겹치면 낡은 응답을 적용하지 않고 한 번 더 읽는다. 목록 응답이 진실이다. */
export function loadGlobalPlugins(): Promise<void> {
  if (!active) return Promise.resolve();
  if (inflight) return inflight;
  const started = revision;
  const gen = switchGeneration;
  const pending = postCommodorePlugins<GlobalPluginsView>("/commodore/plugins/global/list", {})
    .then((view) => { if (started === revision && gen === switchGeneration && reachPending === 0) publish({ view, error: null }); }, (error) => {
      if (started === revision && gen === switchGeneration) publish({ ...state, error: error instanceof Error ? error.message : "failed" });
    }).finally(() => {
      if (inflight === pending) inflight = null;
      if (gen === switchGeneration && started !== revision) void loadGlobalPlugins();
    });
  inflight = pending;
  return pending;
}
const fetchGlobalPlugins = (server: ServerStore) => postCommodorePlugins<GlobalPluginsView>("/commodore/plugins/global/list", {}, server);
export function useGlobalPlugins(): GlobalPluginsState {
  const other = useOtherServer();
  const theirs = useOtherServerValue(other, fetchGlobalPlugins);
  const snapshot = useSyncExternalStore(subscribe, () => state, () => state);
  useEffect(() => { void loadGlobalPlugins(); }, []);
  return other ? { view: theirs, error: null } : snapshot;
}
export async function setGlobalPlugin(pluginId: string, installed: boolean, trusted = false): Promise<void> {
  const gen = switchGeneration;
  // 앞서 누른 켜고 끄기가 제거보다 늦게 닿으면 서버는 새 설치로 받는다. 먼저 끝나기를 기다린다.
  await reachQueue;
  if (gen !== switchGeneration) return;
  const view = await postCommodorePlugins<GlobalPluginsView>("/commodore/plugins/global/set", { pluginId, installed, ...(trusted ? { trusted: true } : {}) });
  if (gen !== switchGeneration) return;
  revision += 1;
  publish({ view, error: null });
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
export function setGlobalPluginReach(pluginId: string, reach: GlobalPluginReach): Promise<void> {
  const gen = switchGeneration;
  const { view } = state;
  if (view) publish({ ...state, view: {
    ...view,
    objectiveExcluded: reachList(view.objectiveExcluded, pluginId, reach.forObjectives),
    admiralExcluded: reachList(view.admiralExcluded, pluginId, reach.forAdmiral),
  } });
  reachPending += 1;
  const save = reachQueue.then(async () => {
    if (gen !== switchGeneration) return;
    try {
      const saved = await postCommodorePlugins<GlobalPluginsView>("/commodore/plugins/global/set", { pluginId, installed: true, ...reach });
      if (gen !== switchGeneration) return;
      reachPending -= 1;
      revision += 1;
      if (reachPending === 0) publish({ view: saved, error: null });
    } catch (error) {
      if (gen === switchGeneration) { reachPending -= 1; revision += 1; void loadGlobalPlugins(); }
      throw error;
    }
  });
  reachQueue = save.catch(() => undefined);
  return save;
}
export function installGlobalPlugins(events: ClientConsoleEventsCapability): () => void {
  active = true;
  const refresh = () => { revision += 1; void loadGlobalPlugins(); };
  const off = events.subscribe(COMMODORE_CHANNEL, (payload) => {
    const event = payload as CommodoreEvent | null;
    if (event?.op === "global-plugins") refresh();
  });
  const offReconnect = events.onReconnect?.(refresh);
  refresh();
  return () => { off(); offReconnect?.(); active = false; revision += 1; publish({ view: null, error: null }); };
}
