import { clearObjectiveSelection, closeObjectiveSearch } from "../../../../core/client/src/integration/store.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { closeSettingsModal } from "../../../settings/client/settings-door.js";
import { suspendTheWorld } from "../../../the-world/client/world-store.js";
import { clearConversationStage } from "./conversation-surface-store.js";
import { closeStageView } from "./stage-view-store.js";

/** 보조 화면만 걷는다. 월드에서 플로우로 이동해도 고른 상대를 잃지 않는다. */
export function showConsoleChat(): void {
  closeObjectiveSearch();
  closeSettingsModal();
  suspendTheWorld();
  closeStageView();
}

export function selectAdmiral(server?: ServerStore): void {
  clearConversationStage(server);
  clearObjectiveSelection(server);
}
