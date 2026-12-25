import { closeSettingsModal } from "../../../../features/settings/client/settings-door.js";
import { suspendTheWorld } from "../../../../features/the-world/client/world-store.js";
import { openWholeCommandBoard } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { closeObjectiveSearch } from "./store.js";

/** 함대 전체를 보는 플로우를 가운데에 연다. 콘솔 안의 제독과 바탕화면 컴패니언의 '콘솔 열기'가 함께 쓴다. */
export function openFleetFlow(): void {
  closeSettingsModal();
  closeObjectiveSearch();
  openWholeCommandBoard();
  suspendTheWorld();
}
