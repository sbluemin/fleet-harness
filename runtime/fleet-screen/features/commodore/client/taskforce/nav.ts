import { jumpToMachine } from "../../../../core/client/src/runtime/machine-jump.js";
import type { ClientConversationCapability } from "../../../workspace/shared/conversation-surfaces.js";
import { getActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { isServerLive } from "../../../../core/client/src/runtime/server-watch.js";
import { getViewModeSnapshot } from "../../../../core/client/src/integration/view-mode-store.js";
import { setMobileDestination } from "../../../../core/client/src/chrome/mobile/mobile-store.js";
import { loadTaskforce, readTaskforce, wasTaskforceRemoved } from "./state.js";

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

export function openTaskforce(id: string, options: { readonly focusComposer?: boolean; readonly requestSeq?: number } = {}): void {
  if (jumpToMachine({ taskforceId: id })) return;
  if (getViewModeSnapshot().effective === "mobile" || !conversation?.open(TASKFORCE_SURFACE_ID, { taskforceId: id, ...options })) {
    setMobileDestination({ kind: "taskforce", id });
  }
  void loadTaskforce(id);
}

/** 목표를 떠나기 전에 원문을 확인한다. 페이지를 더 읽을 수 없거나 목표를 닫았으면 이동하지 않는다. */
export async function openTaskforceRequest(
  id: string, seq: number, isCurrent: () => boolean,
  /** 가운데 화면이 아닌 창에서 여는 길. */
  show?: (taskforceId: string, seq: number) => void,
  server: ServerStore | null = getActiveServer(),
): Promise<boolean> {
  let before = Infinity;
  while (isCurrent() && isServerLive(server)) {
    await loadTaskforce(id, before !== Infinity, server);
    if (!isCurrent() || !isServerLive(server) || wasTaskforceRemoved(id)) return false;
    const { entries, error, hasMore } = readTaskforce(id, server);
    if (error) return false;
    const entry = entries.find((row) => row.seq === seq);
    if (entry) {
      if (entry.speaker.kind === "system" || (!entry.text.trim() && !entry.images?.length)) return false;
      if (show) { show(id, seq); return true; }
      return conversation?.open(TASKFORCE_SURFACE_ID, { taskforceId: id, requestSeq: seq, focusComposer: false }) ?? false;
    }
    const first = entries[0]?.seq;
    if (!hasMore || first === undefined || first <= seq || first >= before) return false;
    before = first;
  }
  return false;
}
