import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import type { ScreenSlots, ServerConnection, SlotValue } from "../../../../slots/index.js";
import type { LayoutPolicyStore, ViewModeSnapshot } from "./layout-policy.js";
import type { ScreenStorage } from "./screen-storage.js";
import type { ServerStore, ServerStoreRegistry } from "./server-store.js";

export interface ScreenRuntimeValue {
  readonly slots: ScreenSlots;
  readonly storage: ScreenStorage;
  readonly servers: ServerStoreRegistry;
  readonly layout: LayoutPolicyStore;
}

const ScreenRuntimeContext = createContext<ScreenRuntimeValue | null>(null);

export function ScreenRuntimeProvider({
  value,
  children,
}: {
  readonly value: ScreenRuntimeValue;
  readonly children: ReactNode;
}) {
  return <ScreenRuntimeContext.Provider value={value}>{children}</ScreenRuntimeContext.Provider>;
}

export function useScreenRuntime(): ScreenRuntimeValue {
  const value = useContext(ScreenRuntimeContext);
  if (value === null) {
    throw new Error("useScreenRuntime must be called inside ScreenRuntimeProvider (mountScreen)");
  }
  return value;
}

export function useScreenSlots(): ScreenSlots {
  return useScreenRuntime().slots;
}

export function useScreenStorage(): ScreenStorage {
  return useScreenRuntime().storage;
}

export function useServerRegistry(): ServerStoreRegistry {
  return useScreenRuntime().servers;
}

export function useSlotValue<T>(slotValue: SlotValue<T>): T {
  return useSyncExternalStore(slotValue.subscribe, slotValue.get, slotValue.get);
}

export function useScreenViewMode(): ViewModeSnapshot {
  const { layout } = useScreenRuntime();
  return useSyncExternalStore(layout.subscribe, layout.get, layout.get);
}

export function useServerStores(): readonly ServerStore[] {
  const { servers } = useScreenRuntime();
  return useSlotValue(servers.all);
}

export function useActiveServerStore(): ServerStore | null {
  const { servers } = useScreenRuntime();
  const activeId = useSlotValue(servers.activeId);
  return activeId === null ? null : servers.get(activeId);
}

export function useActiveConnection(): ServerConnection | null {
  return useActiveServerStore()?.connection ?? null;
}
