import { openAdmiralPlanning } from "../../../../features/admiral/client/admiral-state.js";
import { suspendTheWorld } from "../../../../features/the-world/client/world-store.js";
import { clearCommandBoardWorldReturn, closeCommandBoard } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { closeStageView } from "../../../../features/workspace/client/conversation/stage-view-store.js";

/** 더 월드에서 고른 작전 입안은 월드를 재우고 콘솔에서 연다. 월드 안 제독 대화와 월드 위 아바타가 함께 쓴다. */
export function openAdmiralPlanningInConsole(): void {
  clearCommandBoardWorldReturn();
  closeCommandBoard();
  closeStageView();
  suspendTheWorld();
  openAdmiralPlanning();
}
