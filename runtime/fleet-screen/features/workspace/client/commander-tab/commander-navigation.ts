import { isObjectiveStarted } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { getState, requestObjectiveKeyboardFocus, revealObjectiveStage, selectNestedBody, setActiveObjective } from "../../../../core/client/src/integration/store.js";
import { resolveObjectiveActivity } from "../../../execution/client/objective-activity.js";
import { closeCommandBoard } from "../command-board/command-board-store.js";
import { closeConversationSurface, getTaskforceOrigin, setTaskforceOrigin } from "../conversation/conversation-surface-store.js";
import { closeStageView } from "../conversation/stage-view-store.js";
import { openFreshConversation } from "../../../objectives/client/fresh-conversation.js";
import { findAnyObjective } from "../../../objectives/client/objectives-state.js";

/** 목록의 선택은 실행 재개가 아니라 그룹 대화 탐색이다. 시작 전·보관 목표는 기존 시작 화면으로 간다. */
export function openCommanderConversation(commodoreId: string, objectiveId: string): void {
  const origin = getTaskforceOrigin();
  closeCommandBoard();
  closeStageView();
  const state = getState();
  const record = state.objectiveRecords.find(
    (item) => item.id === objectiveId && (!commodoreId || item.commodoreId === commodoreId),
  );
  const objective = findAnyObjective(objectiveId);
  const activity = record ? resolveObjectiveActivity(record, state.objectiveRecordRuntime) : undefined;
  if (!record || (objective && !objective.done && !isObjectiveStarted(objective, activity))) {
    if (openFreshConversation(objectiveId, undefined, commodoreId || undefined) && origin?.objectiveId === objectiveId) {
      setTaskforceOrigin(origin);
    }
    return;
  }
  revealObjectiveStage();
  closeConversationSurface();
  selectNestedBody(objectiveId, null);
  setActiveObjective(objectiveId);
  setTaskforceOrigin(origin?.objectiveId === objectiveId ? origin : null);
  requestObjectiveKeyboardFocus(objectiveId);
}
