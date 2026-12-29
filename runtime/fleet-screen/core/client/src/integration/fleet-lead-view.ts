import { serverUrgentCount } from "../runtime/server-navigation.js";
import { getServerAttentionSnapshot, startServerAttention, subscribeServerAttention } from "../runtime/server-attention.js";
import { getFleetLead, goToFleetLead } from "../runtime/fleet-lead.js";
import { bindMachineJump } from "../runtime/machine-jump.js";
import { jumpToAdmiralTarget } from "../../../../features/admiral/client/machines.js";
import { getActiveServer, selectActiveServer, subscribeActiveServer } from "../runtime/server-bucket.js";
import { isServerBootAuthorized } from "../runtime/server-boot.js";
import type { ServerStore } from "../runtime/server-store.js";
import type { WorldLeadPort } from "../../../../features/the-world/client/deps.js";
import { getWorldStoreSnapshot, isWorldForegroundLifecycle, suspendTheWorld } from "../../../../features/the-world/client/world-store.js";
import { getSettingsModalSnapshot } from "../../../../features/settings/client/settings-door.js";
import { closeCommandBoard, isCommandBoardOpen, onCommandBoardWorldReturnCleared } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { selectAdmiral } from "../../../../features/workspace/client/conversation/show-console-chat.js";
import { getConversationSubject } from "../../../../features/workspace/client/conversation/conversation-slots.js";
import { getConversationSurface, isConversationStageEmpty } from "../../../../features/workspace/client/conversation/conversation-surface-store.js";
import { getActiveStageViewId } from "../../../../features/workspace/client/conversation/stage-view-store.js";
import { getState } from "./store.js";

/**
 * 제독과 더 월드는 함대의 대표 것이라, 다른 머신의 사령관을 보다가 열면 화면도 대표로 옮긴다.
 * 월드에서 그냥 나오면 보던 머신으로 돌아가고, 월드에서 콘솔의 다른 곳을 골랐으면 거기에 남는다.
 */
let cameFrom: { readonly machine: ServerStore; readonly place: string } | null = null;

const place = (): string => JSON.stringify([
  getActiveStageViewId(),
  getConversationSurface() ?? (isConversationStageEmpty() ? null : getConversationSubject()?.id ?? getState().activeObjectiveId),
]);

/** `boardRestored`는 월드에 들어가기 전에 대표에 열려 있던 플로우가 되돌아온 것이다. 사람이 고른 곳이 아니다. */
function goBackFromWorld(boardRestored: boolean): void {
  if (!cameFrom) return;
  // 월드를 내린 뒤에 갈 곳을 여는 자리도 있다. 그 일이 끝난 다음에 본다.
  queueMicrotask(() => {
    if (!cameFrom || getActiveServer() !== getFleetLead()) return;
    if (isWorldForegroundLifecycle(getWorldStoreSnapshot().lifecycle) || isCommandBoardOpen() && !boardRestored || getSettingsModalSnapshot().open) return;
    const { machine, place: before } = cameFrom;
    cameFrom = null;
    if (place() === before) selectActiveServer(machine);
  });
}

export const worldLead: WorldLeadPort & { readonly onExit: (boardRestored: boolean) => void } = {
  isHere: () => getActiveServer() === getFleetLead(),
  subscribe(listener) {
    let release: (() => void) | null = null;
    const watch = (): void => {
      release?.();
      const lead = getFleetLead();
      // 보고 있는 서버의 소식은 화면이 이미 읽는다.
      if (!lead || lead === getActiveServer()) { release = null; return; }
      const stop = startServerAttention(lead);
      const off = subscribeServerAttention(lead, listener);
      release = () => { off(); stop(); };
    };
    const offActive = subscribeActiveServer(() => { watch(); listener(); }, { immediate: false });
    watch();
    return () => { offActive(); release?.(); };
  },
  isWaiting() {
    const lead = getFleetLead();
    return lead !== null && serverUrgentCount(getServerAttentionSnapshot(lead)) > 0;
  },
  go() {
    const machine = goToFleetLead();
    cameFrom = machine && { machine, place: place() };
    const lead = getActiveServer();
    // 대표가 끊겼으면 월드 대신 그 연결 상태가 보인다.
    return machine === null || isServerBootAuthorized(lead);
  },
  onExit: goBackFromWorld,
};

onCommandBoardWorldReturnCleared(() => { cameFrom = null; });
bindMachineJump((target) => {
  if (!jumpToAdmiralTarget(target)) return false;
  cameFrom = null;
  return true;
});

/** 다른 머신을 보고 있으면 대표로 옮겨 제독의 대화를 앞에 둔다. */
export function showLeadAdmiral(): void {
  if (!goToFleetLead()) return;
  cameFrom = null;
  if (isWorldForegroundLifecycle(getWorldStoreSnapshot().lifecycle)) suspendTheWorld();
  closeCommandBoard();
  selectAdmiral();
}
