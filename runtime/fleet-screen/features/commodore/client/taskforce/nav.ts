import { jumpToMachine } from "../../../../core/client/src/runtime/machine-jump.js";
import type { ClientConversationCapability } from "../../../workspace/shared/conversation-surfaces.js";
import { getActiveServer, selectActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import { fleetLeadOf } from "../../../../core/client/src/runtime/fleet-lead.js";
import { getServerAttentionSnapshot } from "../../../../core/client/src/runtime/server-attention.js";
import { readConsoleRosterTaskforces } from "@fleet-console/protocol/desktop/console-section";
import { sharesRooms } from "./room-members.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { isServerLive } from "../../../../core/client/src/runtime/server-watch.js";
import { getViewModeSnapshot } from "../../../../core/client/src/integration/view-mode-store.js";
import { setMobileDestination } from "../../../../core/client/src/chrome/mobile/mobile-store.js";
import { loadTaskforce, readTaskforce, readTaskforces, wasTaskforceRemoved } from "./state.js";

/** 좌측 목록이 TF 행을 사령관 행과 같은 자리에 세울 때 쓰는 표면 id. */
export const TASKFORCE_SURFACE_ID = "taskforce";

let conversation: ClientConversationCapability | undefined;

export function connectTaskforceConversation(port: ClientConversationCapability | undefined): () => void {
  conversation = port;
  return () => { if (conversation === port) conversation = undefined; };
}

export function closeTaskforceSurface(): void {
  conversation?.close(TASKFORCE_SURFACE_ID);
}

/** 그 방이 있는 콘솔. 머신의 목표나 기록이 가리키는 방도 함대 콘솔에 있다. */
export function taskforceServer(id: string, here: ServerStore | null = getActiveServer()): ServerStore | null {
  const lead = here && fleetLeadOf(here);
  if (!lead || lead === here) return here;
  // 목록을 아직 읽지 않은 콘솔의 방도 사이드바가 받는 명부에는 있다.
  const has = (server: ServerStore) => readTaskforces(server).some((row) => row.id === id)
    || readConsoleRosterTaskforces(getServerAttentionSnapshot(server).roster).some((row) => row.id === id);
  return !has(lead) && (has(here) || sharesRooms(lead) === false) ? here : lead;
}
/** 화면을 그 방이 있는 콘솔로 옮긴다. */
function standOnRoom(id: string): void {
  const server = taskforceServer(id);
  if (server && server !== getActiveServer()) selectActiveServer(server);
}

export function openTaskforce(id: string, options: { readonly focusComposer?: boolean; readonly requestSeq?: number } = {}): void {
  if (jumpToMachine({ taskforceId: id })) return;
  standOnRoom(id);
  if (getViewModeSnapshot().effective === "mobile" || !conversation?.open(TASKFORCE_SURFACE_ID, { taskforceId: id, ...options })) {
    setMobileDestination({ kind: "taskforce", id });
  }
  void loadTaskforce(id);
}

/** 목표를 떠나기 전에 원문을 확인한다. 페이지를 더 읽을 수 없거나 목표를 닫았으면 이동하지 않는다. */
export async function openTaskforceRequest(
  id: string, seq: number, isCurrent: () => boolean,
  /** 가운데 화면이 아닌 창에서 여는 길. */
  show?: (taskforceId: string, seq: number, server: ServerStore | null) => void,
  here: ServerStore | null = getActiveServer(),
): Promise<boolean> {
  const server = taskforceServer(id, here);
  let before = Infinity;
  while (isCurrent() && isServerLive(server)) {
    await loadTaskforce(id, before !== Infinity, server);
    if (!isCurrent() || !isServerLive(server) || wasTaskforceRemoved(id)) return false;
    const { entries, error, hasMore } = readTaskforce(id, server);
    if (error) return false;
    const entry = entries.find((row) => row.seq === seq);
    if (entry) {
      if (entry.speaker.kind === "system" || (!entry.text.trim() && !entry.images?.length)) return false;
      if (show) { show(id, seq, server); return true; }
      if (server && server !== getActiveServer()) selectActiveServer(server);
      return conversation?.open(TASKFORCE_SURFACE_ID, { taskforceId: id, requestSeq: seq, focusComposer: false }) ?? false;
    }
    const first = entries[0]?.seq;
    if (!hasMore || first === undefined || first <= seq || first >= before) return false;
    before = first;
  }
  return false;
}
