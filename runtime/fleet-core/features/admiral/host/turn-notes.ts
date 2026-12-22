import type { AdmiralApproval, AdmiralPlan, AdmiralPlanOption } from "@fleet-console/protocol/features/admiral/shared/contracts";

/** 한 턴에만 싣는 참고 글. 해당하지 않는 턴의 토큰은 늘지 않는다. */

/** 입안 무대의 턴. `taken`은 사람이 방금 눌러 이미 편성에 반영된 답이다. */
export function planTurnNote(plan: AdmiralPlan, taken?: AdmiralPlanOption): string {
  const { id: _id, moves: _moves, createdAt: _created, updatedAt: _updated, ...state } = plan;
  return ["Operation being planned: " + JSON.stringify(state), ...(taken ? ["Already applied by the person, do not apply again: " + JSON.stringify(taken.label)] : [])].join("\n");
}

/** 입안 중이지만 무대 밖에서 온 말. */
export function outsidePlanNote(_plan: AdmiralPlan): string {
  return "An operation is being planned on the Console stage. It is read-only here.";
}

/** 사람의 승인을 기다리는 위임. */
export function approvalsNote(approvals: readonly AdmiralApproval[]): string {
  return "Delegations awaiting the person's approval: " + JSON.stringify(approvals.map(({ id, title, items }) => ({
    approvalId: id, title, to: items.map((item) => item.alias),
  })));
}
