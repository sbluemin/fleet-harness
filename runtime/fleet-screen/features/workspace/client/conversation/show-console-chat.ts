import { closeObjectiveSearch, selectObjective, setActiveObjective } from "../../../../core/client/src/integration/store.js";
import { closeSettingsModal } from "../../../settings/client/settings-door.js";
import { suspendTheWorld } from "../../../the-world/client/world-store.js";
import { clearConversationStage } from "./conversation-surface-store.js";
import { closeStageView } from "./stage-view-store.js";

/** 보조 화면을 걷어도 열린 채팅의 상대와 쓰던 글은 그대로 둔다. */
export function showConsoleChat(): void {
  closeObjectiveSearch();
  closeSettingsModal();
  suspendTheWorld();
  closeStageView();
  clearConversationStage();
  setActiveObjective(null);
  selectObjective(null);
}
