import { isObjectiveStarted } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { getServerConsoleState, requestObjectiveKeyboardFocus, revealObjectiveStage, selectNestedBody, setActiveObjective } from "../../../../core/client/src/integration/store.js";
import { closeAdmiralRailDrawer } from "../../../admiral/client/admiral-state.js";
import { serverOfCommodore } from "../../../commodore/client/commodore-list.js";
import { clearObjectiveDetailReturn } from "../../../commodore/client/commodore-objective-panel-store.js";
import { resolveObjectiveActivity } from "../../../execution/client/objective-activity.js";
import { closeConversationSurface, getTaskforceOrigin, setTaskforceOrigin } from "../../../workbench/client/conversation/conversation-surface-store.js";
import { closeStageView } from "../../../workbench/client/conversation/stage-view-store.js";
import { openFreshConversation } from "../fresh-conversation.js";
import { findAnyObjective, serverOfObjective } from "../objectives-state.js";

/**
 * 목록의 선택은 실행 재개가 아니라 그룹 대화 탐색이다. 시작 전·보관 목표는 기존 시작 화면으로 간다.
 * 어느 머신의 목표든 그대로 연다. 그 머신의 목표 기록이 아직 오지 않았으면 시작 화면이 기다렸다가 대화로 넘긴다.
 */
export function openCommanderConversation(commodoreId: string, objectiveId: string): void {
  clearObjectiveDetailReturn();
  const origin = getTaskforceOrigin();
  const server = (commodoreId ? serverOfCommodore(commodoreId) : null) ?? serverOfObjective(objectiveId);
  const state = getServerConsoleState(server);
  const record = state.objectiveRecords.find(
    (item) => item.id === objectiveId && (!commodoreId || item.commodoreId === commodoreId),
  );
  const objective = findAnyObjective(objectiveId, server);
  const activity = record ? resolveObjectiveActivity(record, state.objectiveRecordRuntime) : undefined;
  if (!record || (objective && !objective.done && !isObjectiveStarted(objective, activity))) {
    closeAdmiralRailDrawer();
    closeStageView();
    if (openFreshConversation(objectiveId, server, undefined, commodoreId || undefined) && origin?.objectiveId === objectiveId) {
      setTaskforceOrigin(origin);
    }
    return;
  }
  selectNestedBody(objectiveId, null, server);
  focusConversationObjective(objectiveId);
  setTaskforceOrigin(origin?.objectiveId === objectiveId ? origin : null);
}

/** 검색·알림에서 이미 고른 구성원 본문은 그대로 열고, 목표를 직접 고른 경우만 위에서 루트로 맞춘다. */
export function focusConversationObjective(objectiveId: string): void {
  closeAdmiralRailDrawer();
  revealObjectiveStage();
  closeStageView();
  closeConversationSurface();
  setActiveObjective(objectiveId);
  requestObjectiveKeyboardFocus(objectiveId);
}
