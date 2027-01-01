import { createContext } from "react";
import type { OpenObjectiveDetailRequest } from "../../objectives/client/unified-detail-nav.js";

/**
 * 사령관이나 태스크포스, 지휘관의 대화가 가운데 화면이 아닌 창에 설 때 그 창이 정하는 옆 패널의 자리.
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
  /** 패널 안에서 누른 Esc만 패널을 접는다. 옆의 칸이 저마다의 Esc를 가진 화면에서 쓴다. */
  readonly escapesInside?: true | undefined;
  /** 닫는 단추가 패널 바깥에 있다. 안의 것은 그리지 않는다. */
  readonly closesOutside?: true | undefined;
  /** `commodoreId`가 없으면 지금 대화하는 사령관의 목표다. */
  readonly openObjective: (objectiveId: string, commodoreId?: string) => void;
  readonly openCommodore: (commodoreId: string) => void;
  /** 플로우를 여는 길. 없으면 이 화면에서 연다. */
  readonly openFlow?: ((searchQuery: string) => void) | undefined;
  /** 제독의 패널에 펼칠 목표. `nonce`가 바뀔 때마다 그 목표의 상세로 간다. */
  readonly detail?: { readonly objectiveId: string; readonly nonce: number } | null | undefined;
}

export const CommodorePanelHostContext = createContext<CommodorePanelHost | null>(null);

/**
 * 대화의 옆 패널이 설 자리. 여닫고 목표를 펼치는 답은 자리마다 다르고, 대화는 묻기만 한다.
 * 콘솔은 대화 안에 세우고, 바탕화면은 오른쪽 칸에 세우며 이 맥락으로 그 답을 준다. 없으면 대화 안이다.
 */
export interface CommodorePanelSeat extends Pick<CommodorePanelHost, "open" | "setOpen" | "isDrawer"> {
  readonly toggle: () => void;
  /** 읽던 대화를 그대로 두고 패널에 그 목표를 펼친다. */
  readonly openDetail: (request: OpenObjectiveDetailRequest) => void;
  /** 패널을 대화가 제 안에 그린다. */
  readonly inside: boolean;
}

export const CommodorePanelSeatContext = createContext<CommodorePanelSeat | null>(null);
