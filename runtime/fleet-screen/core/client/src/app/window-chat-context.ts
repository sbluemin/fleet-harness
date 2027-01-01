import { createContext } from "react";
import type { AdmiralTalk, AdmiralTalkEvent } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import type { CompanionDeskTarget, ScreenWindowHost } from "../../../../slots/index.js";

export const WindowChatContext = createContext<{
  /** 콘솔 창과 바탕화면의 가운데 칸이 함께 쓰는 대화. 두 창을 오가도 새로 고른 것이 없으면 같은 값이다. */
  readonly main: AdmiralTalk | null;
  /** 퀵 입력이 떠 있거나 물러나는 중이다. 콘솔 창이나 세 칸과 함께 떠 있을 수 있다. */
  readonly quick: AdmiralTalk | null;
  /** 퀵 입력에서 일어난 일을 보낸다. 콘솔 창과 동시에 열렸으면 퀵 입력 경로로 보낸다. */
  readonly onQuickTalk: (event: AdmiralTalkEvent) => void;
  /** 퀵 입력이 사령관의 것이면 그 사령관. */
  readonly commodoreId: string | null;
  readonly host: ScreenWindowHost;
  readonly flowRequest: ScreenWindowHost["initialTarget"]["flowRequest"];
  readonly quickSide: "left" | "right" | "center";
  readonly quickClosing: boolean;
  readonly quickRoot: HTMLElement | null;
  readonly onQuickHeight: (height: number) => void;
  /** 바탕화면에 펼친 세 칸. 콘솔 창에 있거나 모두 다 물러났으면 `null`이다. */
  readonly desk: CompanionDeskTarget | null;
  /** 콘솔의 메뉴와 알림이 서는 뿌리. */
  readonly popupRoot: HTMLElement | null;
  /** 창이 아직 가려져 있다. 세 칸은 드러난 뒤에 움직인다. */
  readonly veiled: boolean;
  /** 갑판이 화면을 쓰고 있다. */
  readonly deck: boolean;
  /** 이 주인의 대화가 서면 우측 패널을 편다. */
  readonly openSidePanel: ScreenWindowHost["initialTarget"]["openSidePanel"] | null;
} | null>(null);
