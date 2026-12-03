import { useEffect, useSyncExternalStore } from "react";
import type { ClientConsoleEventsCapability } from "../../workspace/shared/navigation-ports.js";
import type { GlobalPluginsView } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import type { CommodoreEvent } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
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
    .then((view) => { if (started === revision && gen === switchGeneration) publish({ view, error: null }); }, (error) => {
      if (started === revision && gen === switchGeneration) publish({ ...state, error: error instanceof Error ? error.message : "failed" });
    }).finally(() => {
      if (inflight === pending) inflight = null;
      if (gen === switchGeneration && started !== revision) void loadGlobalPlugins();
    });
  inflight = pending;
  return pending;
}
export function useGlobalPlugins(): GlobalPluginsState {
  const snapshot = useSyncExternalStore(subscribe, () => state, () => state);
  useEffect(() => { void loadGlobalPlugins(); }, []);
  return snapshot;
}
export async function setGlobalPlugin(pluginId: string, installed: boolean, trusted = false): Promise<void> {
  const gen = switchGeneration;
  const view = await postCommodorePlugins<GlobalPluginsView>("/commodore/plugins/global/set", { pluginId, installed, ...(trusted ? { trusted: true } : {}) });
  if (gen !== switchGeneration) return;
  revision += 1;
  publish({ view, error: null });
}
/** 전역 설치를 목표 세션에도 실을지. 설치 목록은 서버가 그대로 둔다. */
export async function setGlobalPluginReach(pluginId: string, forObjectives: boolean): Promise<void> {
  const gen = switchGeneration;
  const view = await postCommodorePlugins<GlobalPluginsView>("/commodore/plugins/global/set", { pluginId, installed: true, forObjectives });
  if (gen !== switchGeneration) return;
  revision += 1;
  publish({ view, error: null });
}
export function installGlobalPlugins(events: ClientConsoleEventsCapability): () => void {
  active = true;
  const refresh = () => { revision += 1; void loadGlobalPlugins(); };
  const off = events.subscribe(COMMODORE_CHANNEL, (payload) => {
    const event = payload as CommodoreEvent | null;
    if (event?.op === "global-plugins" || event?.op === "state" && event.change === "plugins" || event?.op === "removed") refresh();
  });
  const offReconnect = events.onReconnect?.(refresh);
  refresh();
  return () => { off(); offReconnect?.(); active = false; revision += 1; publish({ view: null, error: null }); };
}
