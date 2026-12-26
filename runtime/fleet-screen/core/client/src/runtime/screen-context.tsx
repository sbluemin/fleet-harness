import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import type { ScreenSlots, ServerConnection, SlotValue } from "../../../../slots/index.js";
import type { LayoutPolicyStore, ViewModeSnapshot } from "./layout-policy.js";
import { getViewModeSnapshot, subscribeViewMode } from "../integration/view-mode-store.js";
import {
  getOptionalScreenStorage,
  getScreenSlots,
  subscribeScreenRuntimeHost,
} from "./screen-runtime.js";
import type { ScreenStorage } from "./screen-storage.js";
import type { ActiveServerAccess } from "./server-bucket.js";
import type { ServerStore, ServerStoreRegistry } from "./server-store.js";

export interface ScreenRuntimeValue {
  readonly slots: ScreenSlots;
  readonly storage: ScreenStorage;
  readonly servers: ServerStoreRegistry;
  readonly serverAccess?: ActiveServerAccess;
  readonly layout?: LayoutPolicyStore;
}

/** A hidden Companion keeps its chat mounted but releases its presence panel. */
export const ConversationPresenceSurface = createContext<"flow" | "companion" | null>("flow");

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

export function useOptionalScreenRuntime(): ScreenRuntimeValue | null {
  return useContext(ScreenRuntimeContext);
}

export function useScreenSlots(): ScreenSlots {
  return useScreenRuntime().slots;
}

/**
 * `ScreenRuntimeProvider` 안에서는 React Context의 `slots`를 직접 읽고,
 * 컨텍스트 밖 단독 단위 시험에서는 정식 시험 폴백(`bindScreenSlotsForTest`)을 반응형으로 읽는다.
 */
export function useOptionalScreenSlots(): ScreenSlots | null {
  const runtime = useContext(ScreenRuntimeContext);
  const fallback = useSyncExternalStore(
    runtime !== null ? NOOP_SUBSCRIBE : subscribeScreenRuntimeHost,
    getScreenSlots,
    getScreenSlots,
  );
  return runtime !== null ? runtime.slots : fallback;
}

export function useScreenStorage(): ScreenStorage {
  return useScreenRuntime().storage;
}

/**
 * `ScreenRuntimeProvider` 안에서는 React Context의 `storage`를 직접 읽고,
 * 컨텍스트 밖 단독 단위 시험에서는 정식 시험 폴백(`bindScreenStorageForTest`·`bindTestStorage`)을 반응형으로 읽는다.
 */
export function useOptionalScreenStorage(): ScreenStorage | null {
  const runtime = useContext(ScreenRuntimeContext);
  const fallback = useSyncExternalStore(
    runtime !== null ? NOOP_SUBSCRIBE : subscribeScreenRuntimeHost,
    getOptionalScreenStorage,
    getOptionalScreenStorage,
  );
  return runtime !== null ? runtime.storage : fallback;
}

export function useServerRegistry(): ServerStoreRegistry {
  return useScreenRuntime().servers;
}

export function useOptionalServerRegistry(): ServerStoreRegistry | null {
  return useContext(ScreenRuntimeContext)?.servers ?? null;
}

const NOOP_SUBSCRIBE = () => () => undefined;
const EMPTY_SERVER_STORES: readonly ServerStore[] = [];

export function useSlotValue<T>(slotValue: SlotValue<T>): T {
  return useSyncExternalStore(slotValue.subscribe, slotValue.get, slotValue.get);
}

export function useOptionalSlotValue<T>(slotValue: SlotValue<T> | null, fallback: T): T {
  return useSyncExternalStore(
    slotValue ? slotValue.subscribe : NOOP_SUBSCRIBE,
    () => (slotValue ? slotValue.get() : fallback),
    () => fallback,
  );
}

export function useScreenViewMode(): ViewModeSnapshot {
  const { layout } = useScreenRuntime();
  return useSyncExternalStore(
    layout ? layout.subscribe : subscribeViewMode,
    layout ? layout.get : getViewModeSnapshot,
    layout ? layout.get : getViewModeSnapshot,
  );
}

export function useServerStores(): readonly ServerStore[] {
  const { servers } = useScreenRuntime();
  return useSlotValue(servers.all);
}

export function useOptionalServerStores(): readonly ServerStore[] {
  const runtime = useContext(ScreenRuntimeContext);
  return useOptionalSlotValue(runtime?.servers.all ?? null, EMPTY_SERVER_STORES);
}

export function useActiveServerStore(): ServerStore | null {
  const { servers } = useScreenRuntime();
  const activeId = useSlotValue(servers.activeId);
  return activeId === null ? null : servers.get(activeId);
}

/** `ScreenRuntimeProvider` 밖(단독 `App` 시험)에서도 안전하게 활성 `ServerStore`를 읽는다. */
export function useOptionalActiveServerStore(): ServerStore | null {
  const runtime = useContext(ScreenRuntimeContext);
  const activeId = useOptionalSlotValue(runtime?.servers.activeId ?? null, null);
  return runtime && activeId !== null ? runtime.servers.get(activeId) : null;
}

export function useActiveConnection(): ServerConnection | null {
  return useActiveServerStore()?.connection ?? null;
}
