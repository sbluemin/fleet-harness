import { createContext } from "react";
import type { AdmiralTalk } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import type { CompanionFlowPopupTarget, CompanionSidePanelOwner, CompanionSideTalkTarget, ScreenWindowHost } from "../../../../slots/index.js";

export const WindowChatContext = createContext<{
  readonly talk: AdmiralTalk | null;
  /** 퀵 입력이 사령관의 것이면 그 사령관. */
  readonly commodoreId: string | null;
  readonly host: ScreenWindowHost;
  readonly flowRequest: ScreenWindowHost["initialTarget"]["flowRequest"];
  readonly quickSide: "left" | "right" | "center";
  readonly quickClosing: boolean;
  readonly quickRoot: HTMLElement | null;
  readonly onQuickHeight: (height: number) => void;
  /** 바탕화면 오른쪽 끝에 켜 둔 패널의 주인과, 그 패널이 서는 창 전체의 자리. */
  readonly sidePanel: CompanionSidePanelOwner | null;
  readonly sideTalk: CompanionSideTalkTarget | null;
  /** 바탕화면 가운데의 플로우. 물러나는 동안에도 `open`이 거짓인 채 남는다. */
  readonly flowPopup: CompanionFlowPopupTarget | null;
  /** 창이 아직 가려져 있다. 두 칸과 팝업은 드러난 뒤에 움직인다. */
  readonly veiled: boolean;
  readonly sideRoot: HTMLElement | null;
  readonly sidePopupRoot: HTMLElement | null;
  /** 갑판이 화면을 쓰고 있다. */
  readonly deck: boolean;
  /** 이 주인의 대화가 서면 우측 패널을 편다. */
  readonly openSidePanel: ScreenWindowHost["initialTarget"]["openSidePanel"] | null;
} | null>(null);
