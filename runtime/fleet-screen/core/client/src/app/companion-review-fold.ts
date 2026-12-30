import { useMemo, useState } from "react";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ApprovalItem } from "../../../../features/execution/client/approval/store.js";
import { livePersonHolds } from "../../../../features/objectives/client/board-commodore.js";
import type { FleetRow } from "../integration/fleet-read.js";

/** 상대를 바꿔도 직접 접은 검토만 기억한다. 같은 목표를 다시 넘기거나 새 승인이 오면 함께 편다. */
export function useReviewFold(reviews: readonly FleetRow<Objective>[], approvals: readonly FleetRow<ApprovalItem>[]) {
  const [closed, setClosed] = useState<ReadonlySet<string> | null>(null);
  const keys = useMemo(() => [
    ...approvals.map(({ item }) => item.id),
    ...reviews.flatMap(({ item }) => livePersonHolds(item).map((hold) =>
      JSON.stringify([item.id, hold.target, hold.requestId, hold.at]))),
  ], [approvals, reviews]);
  return {
    folded: reviews.length > 0 && closed !== null && keys.every((key) => closed.has(key)),
    setFolded: (folded: boolean) => setClosed(folded ? new Set(keys) : null),
  };
}
