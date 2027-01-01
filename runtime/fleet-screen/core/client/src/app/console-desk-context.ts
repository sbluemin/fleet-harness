import { createContext, useSyncExternalStore } from "react";

import { createListenerSet } from "../integration/listener-set.js";

/** 바탕화면에 펼친 세 칸 가운데 지금 펴져 있는 것. */
export interface DeskOpen {
  readonly left: boolean;
  readonly center: boolean;
  readonly right: boolean;
}

/** 콘솔 화면이 바탕화면의 세 칸으로 펼쳐져 있을 때만 있다. 콘솔 창과 페이지에서는 `null`이다. */
export interface DeskControls extends DeskOpen {
  /** 가운데 칸이 펴져 있거나 아직 물러나는 중이다. */
  readonly centerShown: boolean;
  readonly setOpen: (patch: Partial<DeskOpen>) => void;
  /** 읽던 대화를 그대로 두고 오른쪽 칸에 그 목표를 펼친다. */
  readonly showDetail: (objectiveId: string) => void;
}

export const DeskContext = createContext<DeskControls | null>(null);

/** 설정처럼 콘솔에서는 화면 위에 뜨지만 바탕화면에서는 가운데 칸을 채우는 화면이 설 자리. */
let pageRoot: HTMLElement | null = null;
const pageRoots = createListenerSet();

export function publishDeskPageRoot(next: HTMLElement | null): void {
  if (pageRoot === next) return;
  pageRoot = next;
  pageRoots.emit();
}

const readPageRoot = (): HTMLElement | null => pageRoot;
export const useDeskPageRoot = (): HTMLElement | null => useSyncExternalStore(pageRoots.subscribe, readPageRoot, readPageRoot);
