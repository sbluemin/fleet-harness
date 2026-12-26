import { createContext } from "react";

/**
 * 사령관 대화가 가운데 화면이 아닌 창에 설 때 그 창이 정하는 목표 패널의 자리.
 * 가운데 화면의 패널과 열림 여부, 폭, 서랍 전환이 섞이지 않게 한다. 없으면 가운데 화면의 것을 쓴다.
 */
export interface CommodorePanelHost {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly isDrawer: boolean;
  readonly dockStageWidth: number;
  readonly areaWidth: number;
  /** 사람이 조절한 폭을 기억할 기기 키. */
  readonly widthKey: string;
  readonly openObjective: (objectiveId: string) => void;
  /** 플로우를 여는 길. 없으면 이 화면에서 연다. */
  readonly openFlow?: ((searchQuery: string) => void) | undefined;
}

export const CommodorePanelHostContext = createContext<CommodorePanelHost | null>(null);
