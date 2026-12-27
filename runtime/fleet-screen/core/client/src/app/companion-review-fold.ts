import { useMemo, useState } from "react";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ApprovalItem } from "../../../../features/execution/client/approval/store.js";
import { livePersonHolds } from "../../../../features/objectives/client/board-commodore.js";
import type { ServerStore } from "../runtime/server-store.js";

/** 상대를 바꿔도 직접 접은 검토만 기억한다. 같은 목표를 다시 넘기거나 새 승인이 오면 함께 편다. */
export function useReviewFold(server: ServerStore, reviews: readonly Objective[], approvals: readonly ApprovalItem[]) {
  const [closed, setClosed] = useState<{ server: ServerStore; keys: ReadonlySet<string> } | null>(null);
  const keys = useMemo(() => [
    ...approvals.map((item) => item.id),
    ...reviews.flatMap((objective) => livePersonHolds(objective).map((hold) =>
      JSON.stringify([objective.id, hold.target, hold.requestId, hold.at]))),
  ], [approvals, reviews]);
  return {
    folded: reviews.length > 0 && closed?.server === server && keys.every((key) => closed.keys.has(key)),
    setFolded: (folded: boolean) => setClosed(folded ? { server, keys: new Set(keys) } : null),
  };
}
