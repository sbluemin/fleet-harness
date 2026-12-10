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
  readonly children: (sessions: readonly ContextRailSession[], extras?: readonly ContextRailExtraItem[], options?: ContextRailOptions) => ReactNode;
}>;

export interface ContextRailOptions {
  readonly pinned: boolean;
  /** 세션 칩 바로 아래의 보조 단추(사령관 신경망 토글). */
  readonly control?: ReactNode;
  /** 보조 단추 아래, 디바이더 사이에 서는 세로 묶음(사령관 모델·지휘관 모델·작전 구역). 묶음이 제 플라이아웃을 소유한다. */
  readonly settings?: ReactNode;
  /**
   * 참이면 레일 맨 아래(브라우저 칩 아래)에 호스트 요약(`composerTopEntries`, 쿼터 링)을 세로로 세운다. 링 열은 늘 레일 바닥에 붙고,
   * 위 묶음이 먼저 줄어 스스로 스크롤한다. 데스크톱 대화만 — 폰은 레일 대신 지금 자리를 쓴다.
   */
  readonly quota?: boolean;
}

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
