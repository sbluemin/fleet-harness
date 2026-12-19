import type { CommodoreAsk } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { PERSON_HOLD_TARGETS, type Objective } from "@fleet-console/protocol/features/objectives/shared/types";

export interface WaitingAction {
  readonly mode: "ask" | "objectives";
  readonly id?: string;
  readonly label: string;
  readonly impact?: string;
}

// The Console review lane includes live handoffs to a person and reviews.
// Commander consultations and handoff preparation are not requests to the person.
export function reviewReason(objective: Objective, ko: boolean): string | null {
  if (objective.removed || objective.archived || objective.done) return null;
  for (const target of PERSON_HOLD_TARGETS) {
    const hold = livePersonHold(objective, target);
    if (hold) return hold.reason;
  }
  if (objective.awaitingReview) return ko ? "검토 대기" : "Review requested";
  if (objective.criteriaProposals?.length) return ko ? "기준 제안 확인" : "Criteria proposed";
  if (objective.consultations?.some(c => c && !c.reply)) return ko ? "사령관 자문 대기" : "Awaiting Commodore advice";
  if (objective.awaitingHandoff) return ko ? "지휘관 인계 대기" : "Awaiting Commander handoff";
  return null;
}

const oneLine = (value: string) => value.replace(/\s+/gu, " ").trim();

// Validate the model citation against the live graph. Count only direct
// successors with no other unmet prerequisite, never predicted resumptions.
function dependencyCount(objective: Objective, ask: CommodoreAsk): number {
  if (!ask.blockingMissionId || objective.id !== ask.objectiveId || objective.done || objective.removed
    || objective.archived || objective.stoppedAt != null || !objective.commenced || !objective.missions?.length) return 0;
  const parent = objective.missions.find(m => m.id === ask.blockingMissionId);
  if (!parent || parent.done || parent.unplaced) return 0;
  const done = new Set(objective.missions.filter(m => m.done).map(m => m.id));
  if (!parent.prerequisites?.every(id => done.has(id))) return 0;
  return objective.missions.filter(m => !m.done && !m.unplaced && m.id !== parent.id
    && m.prerequisites?.includes(parent.id) && m.prerequisites.every(id => id === parent.id || done.has(id))).length;
}

export function waitingActions(
  asks: readonly CommodoreAsk[],
  objectives: ReadonlyMap<string, Objective> | undefined,
  ko: boolean,
): readonly WaitingAction[] {
  const questions = asks.map(ask => {
    const objective = ask.objectiveId ? objectives?.get(ask.objectiveId) : undefined;
    const count = objective ? dependencyCount(objective, ask) : 0;
    const reason = oneLine(ask.reason || ask.questions?.[0]?.text || (ko ? "답변 대기" : "Awaiting answer"));
    return { ask, count, label: objective ? `${oneLine(objective.title)} · ${reason}` : reason };
  });
  const actions: WaitingAction[] = [];
  const leaders = questions.filter(q => q.count > 0 && !questions.some(other => other.count > q.count));
  const question = leaders.length === 1 ? leaders[0] : questions.length === 1 ? questions[0] : undefined;
  if (question) {
    const { ask, count, label } = question;
    actions.push({ mode: "ask", id: ask.id, label, ...(count ? {
      impact: ko ? `후속 임무 ${count}건 대기` : `${count} dependent task${count === 1 ? "" : "s"} waiting`,
    } : {}) });
  } else if (questions.length) {
    actions.push({ mode: "ask", label: ko ? `질문 ${questions.length}건` : `${questions.length} questions` });
  }
  const reviews: WaitingAction[] = [];
  for (const objective of objectives?.values() ?? []) {
    const reason = reviewReason(objective, ko);
    if (reason === null) continue;
    reviews.push({ mode: "objectives", id: objective.id,
      label: `${oneLine(objective.title)} · ${oneLine(reason) || (ko ? "검토 대기" : "Review requested")}` });
  }
  if (reviews.length > 1) {
    actions.push({ mode: "objectives", label: ko ? `목표 검토 ${reviews.length}건` : `${reviews.length} objectives` });
  } else actions.push(...reviews);
  return actions;
}
