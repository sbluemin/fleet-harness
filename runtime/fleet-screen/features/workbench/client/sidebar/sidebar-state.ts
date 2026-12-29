import { useCallback, useSyncExternalStore } from "react";
import { EMPTY_SIDEBAR_LAYOUT, type SidebarLayout } from "@fleet-console/protocol/features/workbench/shared/sidebar";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { createServerBucket, getActiveServer, subscribeActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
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
/** 보고 있는 서버의 배치를 따라가는 구독자. 서버를 옮겨도 다시 구독하지 않는다. */
const activeListeners = new Set<() => void>();

/** 서버가 준 배치로 바꾼다. 응답에 없는 쪽은 그대로 둔다. */
export function adoptSidebar(next: { readonly layout?: SidebarLayout; readonly order?: readonly string[] }, target?: ServerStore | null): void {
  const { bucket, server } = buckets.resolve(target);
  // 떠난 서버의 늦은 응답은 버린다.
  if (bucket.disposed) return;
  bucket.layout = next.layout ?? bucket.layout;
  bucket.order = next.order ?? bucket.order;
  for (const listener of new Set([...bucket.listeners, ...(server === getActiveServer() ? activeListeners : [])])) listener();
}

export function subscribeSidebar(listener: () => void, target?: ServerStore): () => void {
  if (target) {
    const { listeners } = buckets.forServer(target);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }
  activeListeners.add(listener);
  const offActive = subscribeActiveServer(() => { listener(); }, { immediate: false });
  return () => { activeListeners.delete(listener); offActive(); };
}

export const readSidebarLayout = (target?: ServerStore | null): SidebarLayout => buckets.current(target).layout;
export const readSidebarOrder = (target?: ServerStore | null): readonly string[] => buckets.current(target).order;
export const useSidebarLayout = (): SidebarLayout => useSidebar(readSidebarLayout);
export const useSidebarOrder = (): readonly string[] => useSidebar(readSidebarOrder);

function useSidebar<T>(read: (target?: ServerStore | null) => T): T {
  const server = useOptionalActiveServerStore() ?? undefined;
  const subscribe = useCallback((listener: () => void) => subscribeSidebar(listener, server), [server]);
  const snapshot = useCallback(() => read(server), [read, server]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
