import { goToFleetLead } from "../runtime/fleet-lead.js";
import { bindMachineJump } from "../runtime/machine-jump.js";
import { jumpToAdmiralTarget } from "../../../../features/admiral/client/machines.js";
import { getWorldStoreSnapshot, isWorldForegroundLifecycle, suspendTheWorld } from "../../../../features/the-world/client/world-store.js";
import { closeCommandBoard } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { selectAdmiral } from "../../../../features/workspace/client/conversation/show-console-chat.js";

bindMachineJump(jumpToAdmiralTarget);

/** 다른 머신을 보고 있으면 대표로 옮겨 제독의 대화를 앞에 둔다. */
export function showLeadAdmiral(): void {
  if (!goToFleetLead()) return;
  if (isWorldForegroundLifecycle(getWorldStoreSnapshot().lifecycle)) suspendTheWorld();
  closeCommandBoard();
  selectAdmiral();
}
