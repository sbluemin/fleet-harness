import type { CommodoreAsk } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { PERSON_HOLD_TARGETS, type Objective, type ObjectivePersonHold } from "@fleet-console/protocol/features/objectives/shared/types";

export interface MyTurnSource {
  readonly commodoreId: string;
  /** 자동 운영 상태를 아직 읽지 못했으면 undefined. */
  readonly active: boolean | undefined;
  readonly asks: readonly CommodoreAsk[];
  readonly objectives: readonly Objective[];
  readonly finished?: readonly Objective[];
}

export type MyTurnItem = { readonly key: string; readonly at: number; readonly commodoreId: string } & (
  | { readonly kind: "ask"; readonly ask: CommodoreAsk }
  | { readonly kind: "criteria" | "followup"; readonly objective: Objective; readonly hold: ObjectivePersonHold }
  | { readonly kind: "review"; readonly objective: Objective; readonly hold: ObjectivePersonHold | null }
);

function reviewAt(objective: Objective): number {
  const fallback = objective.boardUpdatedAt ?? objective.createdAt;
  if (objective.executionMode === "voyage") {
    return objective.criteria.reduce((at, criterion) => Math.max(at, criterion.seal?.at ?? 0), 0) || fallback;
  }
  return objective.swarmReport?.at ?? objective.handoff?.at ?? fallback;
}

/** 현재 보드를 보관 목록보다 우선한다. 추가 질문도 같은 키로 합치고 먼저 온 순으로 정렬한다. */
export function myTurnItems<T extends { readonly key: string; readonly at: number } = never>(
  sources: readonly MyTurnSource[], extra: readonly T[] = [],
): (MyTurnItem | T)[] {
  const items = new Map<string, MyTurnItem | T>();
  const seen = new Set<string>();
  for (const { commodoreId, active, asks, objectives, finished } of sources) {
    for (const ask of asks) {
      const key = `ask:${ask.id}`;
      if (!ask.settled && !items.has(key)) items.set(key, { key, commodoreId, at: ask.at, kind: "ask", ask });
    }
    for (const objective of finished?.length ? [...objectives, ...finished] : objectives) {
      if (seen.has(objective.id)) continue;
      seen.add(objective.id);
      if (objective.removed) continue;
      for (const kind of PERSON_HOLD_TARGETS) {
        const hold = livePersonHold(objective, kind);
        const key = `${objective.id}:${kind}`;
        if (hold) items.set(key, { key, commodoreId, at: hold.at, kind, hold, objective });
        else if (kind === "review" && active === false && objective.awaitingReview && !objective.done && !objective.archived) {
          // 후속을 먼저 판단한 뒤 원 목표의 직접 검토를 연다.
          if (livePersonHold(objective, "followup")) continue;
          items.set(key, { key, commodoreId, at: reviewAt(objective), kind, objective, hold: null });
        }
      }
    }
  }
  for (const item of extra) if (!items.has(item.key)) items.set(item.key, item);
  return [...items.values()].sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
}
