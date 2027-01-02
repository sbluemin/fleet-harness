import type {
  WorldActorSpec,
  WorldPersonDecision,
  WorldQuestApprovalSummary,
} from "../../../shared/world-types.js";
import { resolveApprovalCommodoreId } from "../../standup/standup-status-adapter.js";

export type WorldDecisionKind = WorldPersonDecision["kind"] | "computer" | "description" | "browser";

/** 「결정」 서랍의 한 건. 승인과 사람을 기다리는 결정을 한 줄로 세운다. */
export interface WorldDecision {
  readonly key: string;
  readonly kind: WorldDecisionKind;
  readonly at: number;
  readonly expiresAt: number | null;
  readonly commodoreId: string | null;
  readonly taskforceId: string | null;
  readonly objectiveId: string | null;
  readonly actorId: string | null;
  readonly name: string | null;
  readonly about: string | null;
  readonly approval: WorldQuestApprovalSummary | null;
}

const APPROVAL_KINDS: Readonly<Record<string, WorldDecisionKind>> = {
  "computer.use": "computer",
  "browser.handoff": "browser",
};

/**
 * 시간이 정해진 것을 급한 순으로 앞에 두고 나머지는 오래 기다린 순으로 잇는다.
 * 콘솔의 「결정」과 같은 것만 담는다. 제독이 맡긴 일의 질문은 콘솔처럼 제독과의 대화에서 답한다.
 */
export function collectWorldDecisions(
  approvals: readonly WorldQuestApprovalSummary[],
  persons: readonly WorldPersonDecision[],
): readonly WorldDecision[] {
  const rows: WorldDecision[] = [
    ...approvals.map((approval): WorldDecision => ({
      key: `approval:${approval.id}`,
      kind: APPROVAL_KINDS[approval.type] ?? "description",
      at: approval.createdAt,
      expiresAt: approval.expiresAt ?? null,
      commodoreId: resolveApprovalCommodoreId(approval),
      taskforceId: null,
      objectiveId: approval.objectiveId ?? null,
      actorId: approval.actorId ?? null,
      name: approval.proposerName ?? approval.subjectName ?? null,
      about: null,
      approval,
    })),
    ...persons.map((person): WorldDecision => ({
      ...person,
      expiresAt: null,
      actorId: null,
      approval: null,
    })),
  ];
  return rows.sort((a, b) =>
    (a.expiresAt ?? Number.POSITIVE_INFINITY) === (b.expiresAt ?? Number.POSITIVE_INFINITY)
      ? a.at - b.at || a.key.localeCompare(b.key)
      : (a.expiresAt ?? Number.POSITIVE_INFINITY) - (b.expiresAt ?? Number.POSITIVE_INFINITY));
}

export function decisionName(decision: WorldDecision, actor: WorldActorSpec | null, fallback: string): string {
  return actor?.name ?? decision.name ?? fallback;
}
