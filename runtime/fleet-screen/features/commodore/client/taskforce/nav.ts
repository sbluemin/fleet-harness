import type { ClientConversationCapability } from "../../../workbench/shared/conversation-surfaces.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { getViewModeSnapshot } from "../../../../core/client/src/integration/view-mode-store.js";
import { setMobileDestination } from "../../../../core/client/src/chrome/mobile/mobile-store.js";
import { loadTaskforce, readTaskforce, taskforceServer, wasTaskforceRemoved } from "./state.js";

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

/** 방이 있는 머신에서 바로 연다. */
export function openTaskforce(id: string, options: { readonly focusComposer?: boolean; readonly requestSeq?: number } = {}, server: ServerStore | null = taskforceServer(id)): void {
  if (getViewModeSnapshot().effective === "mobile" || !conversation?.open(TASKFORCE_SURFACE_ID, { taskforceId: id, ...options }, server)) {
    setMobileDestination({ kind: "taskforce", id });
  }
  void loadTaskforce(id, false, server);
}

/** 목표를 떠나기 전에 원문을 확인한다. 페이지를 더 읽을 수 없거나 목표를 닫았으면 이동하지 않는다. */
export async function openTaskforceRequest(
  id: string, seq: number, isCurrent: () => boolean,
  /** 가운데 화면이 아닌 창에서 여는 길. */
  show?: (taskforceId: string, seq: number, server: ServerStore | null) => void,
): Promise<boolean> {
  const server = taskforceServer(id);
  let before = Infinity;
  while (isCurrent()) {
    await loadTaskforce(id, before !== Infinity, server);
    if (!isCurrent() || wasTaskforceRemoved(id, server)) return false;
    const { entries, error, hasMore } = readTaskforce(id, server);
    if (error) return false;
    const entry = entries.find((row) => row.seq === seq);
    if (entry) {
      if (entry.speaker.kind === "system" || (!entry.text.trim() && !entry.images?.length)) return false;
      if (show) { show(id, seq, server); return true; }
      return conversation?.open(TASKFORCE_SURFACE_ID, { taskforceId: id, requestSeq: seq, focusComposer: false }, server) ?? false;
    }
    const first = entries[0]?.seq;
    if (!hasMore || first === undefined || first <= seq || first >= before) return false;
    before = first;
  }
  return false;
}
