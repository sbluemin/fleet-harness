import { useSyncExternalStore } from "react";
import type { CompanionSidePanelOwner, ScreenWindowHost } from "../../../../slots/index.js";

/** 바탕화면의 왼쪽 칸에 서는 것. 사람과의 대화는 오른쪽 칸의 주인을 따른다. */
export type DesktopLeftView =
  | { readonly kind: "talk" }
  | { readonly kind: "room"; readonly id: string; readonly seq?: number | undefined }
  | { readonly kind: "commander"; readonly objectiveId: string };

export interface DesktopSideRequest {
  /** 두 칸의 주인. `commodoreId`가 없으면 제독이다. */
  readonly owner: CompanionSidePanelOwner;
  readonly left?: DesktopLeftView | undefined;
  /** 오른쪽 칸에 펼칠 목표. */
  readonly detail?: string | undefined;
}

let current: (DesktopSideRequest & { readonly nonce: number }) | null = null;
let nonce = 0;
const listeners = new Set<() => void>();

export const sideOwnerKey = (owner: CompanionSidePanelOwner): string => owner.commodoreId ?? "admiral";

/** 두 칸을 이 모습으로 펴 달라. 주인을 정하고 창을 띄우는 일은 창을 가진 쪽이 하고, 안에 무엇을 세울지는 두 칸이 이어서 정한다. */
export function requestDesktopSide(host: ScreenWindowHost, request: DesktopSideRequest): void {
  current = { ...request, nonce: ++nonce };
  for (const listener of [...listeners]) listener();
  const { connectionId, commodoreId } = request.owner;
  host.onSidePanel?.({ rects: [], width: 0, owner: connectionId && commodoreId ? { commodore: { connectionId, commodoreId } } : {} });
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const read = () => current;

export const useDesktopSideRequest = () => useSyncExternalStore(subscribe, read, read);

/** 콘솔이 열리면 이어서 할 일. 모델과 계정, 설정, 보관함은 콘솔에 있다. */
let errand: (() => void) | null = null;

export function openInConsole(host: ScreenWindowHost, run: () => void): void {
  errand = run;
  host.onTalk({ type: "console" });
}

/** 콘솔이 대화를 앞에 세운 뒤에 부른다. 먼저 하면 그때 걷힌다. */
export function runConsoleErrand(): void {
  const run = errand;
  errand = null;
  run?.();
}
