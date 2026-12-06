import type { ComponentType, ReactNode } from "react";
import { useSyncExternalStore } from "react";

import type { ContextRailExtraItem, ContextRailScope, ContextRailSession } from "../../../shared/context-rail.js";

/**
 * 컨텍스트 레일의 데이터 제공자. 대화 칸의 범위(scope)를 보고 자기 것이면 세션 목록(필요 시 보조 엣지 칩 포함)으로 `children`을 부르고,
 * 아니면 아무것도 그리지 않는다. 제공자는 훅을 쓰므로 함수가 아니라 컴포넌트다 — 세션 목록은 그 기능의 상태에서 나온다.
 */
export type ContextRailProvider = ComponentType<{
  readonly scope: ContextRailScope;
  /** 고정 레일은 세션 칩을 끌 수 없고, 필요하면 세션 아래에 보조 단추를 둔다. */
  readonly children: (sessions: readonly ContextRailSession[], extras?: readonly ContextRailExtraItem[], options?: { readonly pinned: boolean; readonly control?: ReactNode }) => ReactNode;
}>;

let providers: readonly ContextRailProvider[] = [];
const listeners = new Set<() => void>();

/** 제공자를 등록한다. 돌려준 함수로 거둔다. */
export function registerContextRailProvider(provider: ContextRailProvider): () => void {
  providers = [...providers, provider];
  for (const listener of listeners) listener();
  return () => {
    providers = providers.filter((candidate) => candidate !== provider);
    for (const listener of listeners) listener();
  };
}

export function useContextRailProviders(): readonly ContextRailProvider[] {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => providers,
    () => providers,
  );
}
