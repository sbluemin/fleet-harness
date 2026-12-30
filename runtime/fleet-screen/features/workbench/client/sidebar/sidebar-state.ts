import { useCallback, useSyncExternalStore } from "react";
import { EMPTY_SIDEBAR_LAYOUT, type SidebarLayout } from "@fleet-console/protocol/features/workbench/shared/sidebar";
import { useMachine } from "../../../../core/client/src/runtime/machine-scope.js";
import { createServerBucket } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

/**
 * 머신마다 사령관 목록과 함께 말한 자기 배치. 화면은 이것을 바로 읽지 않는다. 함대의 배치를 읽기 전이거나 옛 Core라 읽을 수 없을 때
 * `sidebar-source.ts`가 대표의 것을 대신 쓴다.
 */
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

/** 서버가 준 배치로 바꾼다. 응답에 없는 쪽은 그대로 둔다. */
export function adoptSidebar(next: { readonly layout?: SidebarLayout; readonly order?: readonly string[] }, server: ServerStore | null): void {
  const bucket = buckets.of(server);
  // 떠난 서버의 늦은 응답은 버린다.
  if (bucket.disposed) return;
  bucket.layout = next.layout ?? bucket.layout;
  bucket.order = next.order ?? bucket.order;
  for (const listener of [...bucket.listeners]) listener();
}

export function subscribeSidebar(listener: () => void, server: ServerStore | null): () => void {
  const { listeners } = buckets.of(server);
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const readSidebarLayout = (server: ServerStore | null): SidebarLayout => buckets.of(server).layout;
export const readSidebarOrder = (server: ServerStore | null): readonly string[] => buckets.of(server).order;
export const useSidebarOrder = (): readonly string[] => useSidebar(readSidebarOrder);

function useSidebar<T>(read: (server: ServerStore | null) => T): T {
  const machine = useMachine();
  const subscribe = useCallback((listener: () => void) => subscribeSidebar(listener, machine), [machine]);
  const snapshot = useCallback(() => read(machine), [read, machine]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
