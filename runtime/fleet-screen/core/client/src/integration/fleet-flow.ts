import { closeSettingsModal } from "../../../../features/settings/client/settings-door.js";
import { suspendTheWorld } from "../../../../features/the-world/client/world-store.js";
import { openWholeCommandBoard } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { setMobileDestination } from "../chrome/mobile/mobile-store.js";
import { closeObjectiveSearch } from "./store.js";
import { getViewModeSnapshot } from "./view-mode-store.js";

/** 함대 전체를 보는 플로우를 제독 채팅창에 연다. 모바일 배치에는 그 창이 없으므로 플로우 화면으로 간다. */
export function openFleetFlow(): void {
  closeSettingsModal();
  closeObjectiveSearch();
  if (getViewModeSnapshot().effective === "mobile") {
    setMobileDestination({ kind: "command-board" });
    return;
  }
  openWholeCommandBoard();
  suspendTheWorld();
}
