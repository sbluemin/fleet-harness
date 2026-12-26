import { createContext } from "react";

/** 플로우에서 다른 자리로 가는 길. 콘솔과 바탕화면은 가는 곳이 달라 플로우를 세운 쪽이 넘긴다. */
export interface FlowNavigation {
  /** 사령관의 대화로 간다. */
  readonly openCommodore: (commodoreId: string) => void;
  /** 지휘관이나 시작 전 목표의 대화로 간다. */
  readonly openObjective: (commodoreId: string, objectiveId: string) => void;
  readonly openArchive: () => void;
  /** 플로우를 열기 전에 대화하던 사령관. 새 목표를 맡을 사령관으로 먼저 고른다. */
  readonly currentCommodoreId?: string | null | undefined;
  /** 새 목표를 대화의 입력창에서 쓴다. 돌아갈 대화가 없는 창에는 없고, 그때는 플로우 안의 창에서 쓴다. */
  readonly newObjective?: ((commodoreId: string) => void) | undefined;
  /** 창을 잠시 키우고 되돌린다. 키울 자리가 없으면 넘기지 않는다. */
  readonly enlarge?: { readonly on: boolean; readonly toggle: () => void } | undefined;
}

/** 플로우 밖에서 쓰는 목표 상세에는 없다. */
export const FlowNavigationContext = createContext<FlowNavigation | null>(null);
