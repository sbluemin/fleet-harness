import { getConsoleAreaWidth, useConsoleAreaRect } from "@fleet-console/ui/console-area";

import { isObjectivePanelDrawerLayout } from "../../commodore/client/commodore-objective-panel-store.js";
import { useConversationStageGeometry } from "../../workspace/client/conversation/conversation-dock-height.js";

/**
 * 작전 패널을 대화 옆에 세울지, 덮어 여는 서랍으로 둘지.
 * 제독 대화는 가운데 화면이 아니라 대화창에 서므로 가운데 화면의 폭이 아니라 대화창의 폭으로 정한다.
 */
export function useAdmiralDrawerMode(): { readonly isDrawer: boolean; readonly dockStageWidth: number; readonly areaWidth: number } {
  const areaWidth = useConsoleAreaRect().width;
  const { width } = useConversationStageGeometry();
  return { isDrawer: isObjectivePanelDrawerLayout(areaWidth, width), dockStageWidth: width, areaWidth };
}

/** React 바깥에서 지금 열린 대화창이 서랍을 쓰는지 읽는다. */
export function isAdmiralDrawerLayout(): boolean {
  const stage = typeof document === "undefined" ? null : document.querySelector<HTMLElement>(".companion-admiral-stage");
  return isObjectivePanelDrawerLayout(getConsoleAreaWidth(), stage?.clientWidth ?? 0);
}
