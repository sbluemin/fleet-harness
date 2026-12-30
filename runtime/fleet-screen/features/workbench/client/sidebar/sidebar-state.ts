import { useCallback, useSyncExternalStore } from "react";
import { EMPTY_SIDEBAR_LAYOUT, type SidebarLayout } from "@fleet-console/protocol/features/workbench/shared/sidebar";
import { useMachine } from "../../../../core/client/src/runtime/machine-scope.js";
import { createServerBucket } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

/** 왼쪽 목록의 배치. 사령관과 단체방의 행이 어떤 순서로 어느 섹션에 서는지만 안다. 서버별로 보존한다. */
interface SidebarBucket {
  layout: SidebarLayout;
  order: readonly string[];
  readonly listeners: Set<() => void>;
  disposed: boolean;
}

const NO_ORDER: readonly string[] = [];
const buckets = createServerBucket<SidebarBucket>({
  key: "workbench:sidebar",
  create: () => ({ layout: EMPTY_SIDEBAR_LAYOUT, order: NO_ORDER, listeners: new Set(), disposed: false }),
  dispose: (bucket) => { bucket.disposed = true; bucket.layout = EMPTY_SIDEBAR_LAYOUT; bucket.order = NO_ORDER; bucket.listeners.clear(); },
});
/** 함대의 어느 머신이든 배치가 바뀌면 듣는 구독자. */
const fleetListeners = new Set<() => void>();

/** 서버가 준 배치로 바꾼다. 응답에 없는 쪽은 그대로 둔다. */
export function adoptSidebar(next: { readonly layout?: SidebarLayout; readonly order?: readonly string[] }, server: ServerStore | null): void {
  const bucket = buckets.of(server);
  // 떠난 서버의 늦은 응답은 버린다.
  if (bucket.disposed) return;
  bucket.layout = next.layout ?? bucket.layout;
  bucket.order = next.order ?? bucket.order;
  for (const listener of [...bucket.listeners, ...fleetListeners]) listener();
}

/** `server`를 주면 그 머신만, 없으면 어느 머신이든 듣는다. */
export function subscribeSidebar(listener: () => void, server?: ServerStore | null): () => void {
  const listeners = server === undefined ? fleetListeners : buckets.of(server).listeners;
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const readSidebarLayout = (server: ServerStore | null): SidebarLayout => buckets.of(server).layout;
export const readSidebarOrder = (server: ServerStore | null): readonly string[] => buckets.of(server).order;
export const useSidebarLayout = (): SidebarLayout => useSidebar(readSidebarLayout);
export const useSidebarOrder = (): readonly string[] => useSidebar(readSidebarOrder);

function useSidebar<T>(read: (server: ServerStore | null) => T): T {
  const machine = useMachine();
  const subscribe = useCallback((listener: () => void) => subscribeSidebar(listener, machine), [machine]);
  const snapshot = useCallback(() => read(machine), [read, machine]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
