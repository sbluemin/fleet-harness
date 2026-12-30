import { useSyncExternalStore } from "react";

import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import type { SideBarRowItem } from "./side-bar-cluster-row.js";

/** 사이드바 목록·채팅 안 목록·고스트 얼굴이 같은 지휘관 행 메뉴를 연다. */
export interface CommanderRowMenuRequest {
  readonly item: SideBarRowItem;
  /** 그 목표가 사는 머신. 메뉴의 명령은 여기로 간다. */
  readonly server: ServerStore | null;
  readonly anchor: DOMRect;
  readonly returnFocus: HTMLElement | null;
  readonly focusFirst?: boolean | undefined;
  /** 목록이 콘솔 가운데 화면이 아닌 창에 있을 때 여는 곳. */
  readonly open?: (commodoreId: string, objectiveId: string) => void;
}

let request: CommanderRowMenuRequest | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function openCommanderRowMenu(next: CommanderRowMenuRequest): void {
  request = next;
  emit();
}

export function closeCommanderRowMenu(): void {
  if (request === null) return;
  request = null;
  emit();
}

export function useCommanderRowMenuRequest(): CommanderRowMenuRequest | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => request,
    () => null,
  );
}
