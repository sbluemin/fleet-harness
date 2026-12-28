import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ScreenSlots, ServerConnection } from "../../../../slots/index.js";
import type { Translate } from "@fleet-console/i18n";
import { useT, type CoreMessageKey } from "../i18n/index.js";
import { getServerConsoleState, subscribeServerConsoleState } from "../integration/store.js";
import { useOptionalActiveServerStore, useOptionalScreenSlots, useOptionalServerStores, useOptionalSlotValue } from "./screen-context.js";
import { useServersWaiting } from "./server-navigation.js";
import type { ServerStore, ServerStoreRegistry } from "./server-store.js";

/**
 * 함대와 머신의 구분.
 *
 * - 함대: 제독 하나와 그 아래 사령관 전부. 액세스 링크로 연결한 콘솔은 저마다 다른 함대다.
 * - 머신: 데스크톱 앱이 관리하는 콘솔(본체·WSL·SSH). 이 기기의 앱이 관리하면 이 기기의 함대에, 건너간 함대를 거쳐 닿으면(`fleetId`) 그 함대에 든다.
 *
 * 이미 저장된 연결도 닿는 길(`accessPath`)만으로 갈리므로 따로 옮길 것이 없다.
 */
export interface Fleet {
  /** 함대를 대표하는 콘솔의 연결 id. */
  readonly id: string;
  readonly lead: ServerStore;
  readonly machines: readonly ServerStore[];
}

/** 이 콘솔이 든 함대의 대표 연결 id. 어느 머신이 어느 함대에 드는지는 여기서만 정한다. */
export function fleetIdOf(connection: ServerConnection, home: ServerConnection | null): string {
  if (connection.fleetId !== undefined) return connection.fleetId;
  if (home !== null && (connection.accessPath === "wsl" || connection.accessPath === "ssh")) return home.id;
  return connection.id;
}

export function groupFleets(stores: readonly ServerStore[], home: ServerConnection | null): readonly Fleet[] {
  return stores
    .filter((store) => fleetIdOf(store.connection, home) === store.id)
    .map((lead) => ({ id: lead.id, lead, machines: stores.filter((store) => fleetIdOf(store.connection, home) === lead.id) }));
}

/** 함대마다 마지막으로 보던 머신. 돌아오면 그 자리부터 다시 보인다. */
const lastMachine = new WeakMap<ServerStore, ServerStore>();

export function selectFleet(registry: ServerStoreRegistry, slots: ScreenSlots, fleet: Fleet): void {
  const active = registry.getActive();
  const current = active && groupFleets(registry.all.get(), slots.connections.home).find((entry) => entry.machines.includes(active));
  if (current?.id === fleet.id) return;
  if (active && current) lastMachine.set(current.lead, active);
  const remembered = lastMachine.get(fleet.lead);
  registry.select((remembered && fleet.machines.includes(remembered) ? remembered : fleet.lead).id);
}

export function useFleets(): { readonly fleets: readonly Fleet[]; readonly current: Fleet | null; readonly isHome: boolean } {
  const stores = useOptionalServerStores();
  const active = useOptionalActiveServerStore();
  const home = useOptionalScreenSlots()?.connections.home ?? null;
  const fleets = useMemo(() => groupFleets(stores, home), [stores, home]);
  const current = fleets.find((fleet) => active !== null && fleet.machines.includes(active)) ?? null;
  return { fleets, current, isHome: current !== null && home !== null && current.id === home.id };
}

function fleetName(name: string, t: Translate<CoreMessageKey>): string {
  // 기기 이름에 붙는 망 이름은 함대를 가리는 데 쓸모가 없다.
  name = name.replace(/\.(?:local|shared|lan|home|internal|localdomain)$/iu, "");
  return /(?:함대|fleet)$/iu.test(name) ? name : t("fleet.name", { name });
}

const HOME_NAME_KEY = "fleet-console.fleet-name";

/**
 * 이 기기의 연결 이름은 「이 컴퓨터」일 수 있어, 함대 이름은 그 콘솔이 스스로 쓰는 이름을 먼저 쓴다.
 * 그 이름은 연 뒤에야 오므로 지난번 이름을 기억해 두고, 다른 머신에서 시작해 아직 읽지 않았으면 한 번 읽는다.
 */
export function useFleetName(store: ServerStore | null): string {
  const t = useT();
  const home = useOptionalScreenSlots()?.connections.home ?? null;
  const homeStore = store !== null && home?.id === store.id ? store : null;
  const label = useOptionalSlotValue(store?.connection.label ?? null, "").trim();
  const status = useOptionalSlotValue(homeStore?.connection.status ?? null, null);
  const own = useSyncExternalStore(
    useCallback((listener: () => void) => homeStore ? subscribeServerConsoleState(homeStore, listener) : () => undefined, [homeStore]),
    () => homeStore ? getServerConsoleState(homeStore).consoleName.trim() : "",
  );
  const [remembered, setRemembered] = useState(() => homeStore?.storage.get(HOME_NAME_KEY) ?? "");
  useEffect(() => {
    if (!homeStore) return;
    if (own) { homeStore.storage.set(HOME_NAME_KEY, own); return; }
    if (remembered || status !== "open") return;
    let live = true;
    void homeStore.request("/api/v1/status").then(async (response) => {
      const body = response.ok ? await response.json() as { name?: unknown } : null;
      if (!live || typeof body?.name !== "string" || !body.name.trim()) return;
      homeStore.storage.set(HOME_NAME_KEY, body.name.trim());
      setRemembered(body.name.trim());
    }).catch(() => undefined);
    return () => { live = false; };
  }, [homeStore, own, remembered, status]);
  return fleetName((homeStore ? own || remembered : "") || label || "Fleet", t);
}

/** 보고 있지 않은 함대에 사람을 기다리는 일이 있는가. */
export function useOtherFleetsWaiting(): boolean {
  const { fleets, current } = useFleets();
  return useServersWaiting(useMemo(() => fleets.filter((fleet) => fleet !== current).flatMap((fleet) => fleet.machines), [fleets, current]));
}
