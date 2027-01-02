import type {
  WorldActorSpec,
  WorldAdmiralDelegatedAskSummary,
  WorldPersonDecision,
  WorldQuestApprovalSummary,
} from "../../../shared/world-types.js";
import { resolveApprovalCommodoreId } from "../../standup/standup-status-adapter.js";

export type WorldDecisionKind = WorldPersonDecision["kind"] | "computer" | "description" | "browser";

/** 「결정」 서랍의 한 건. 승인, 사람을 기다리는 결정, 제독이 맡긴 일의 질문을 한 줄로 세운다. */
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
  readonly admiral: WorldAdmiralDelegatedAskSummary | null;
}

const APPROVAL_KINDS: Readonly<Record<string, WorldDecisionKind>> = {
  "computer.use": "computer",
  "browser.handoff": "browser",
};

/**
 * 시간이 정해진 것을 급한 순으로 앞에 두고 나머지는 오래 기다린 순으로 잇는다.
 * 제독이 맡긴 일의 질문은 사령관의 질문으로도 온다. 제독에게 답이 돌아가도록 제독 쪽 하나만 남긴다.
 */
export function collectWorldDecisions(
  approvals: readonly WorldQuestApprovalSummary[],
  persons: readonly WorldPersonDecision[],
  admiralAsks: readonly WorldAdmiralDelegatedAskSummary[],
): readonly WorldDecision[] {
  const delegated = new Set(admiralAsks.map((ask) => `ask:${ask.askId}`));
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
      admiral: null,
    })),
    ...persons.filter(({ key }) => !delegated.has(key)).map((person): WorldDecision => ({
      ...person,
      expiresAt: null,
      actorId: null,
      approval: null,
      admiral: null,
    })),
    ...admiralAsks.map((ask): WorldDecision => ({
      key: `admiral:${ask.delegationId}:${ask.askId}`,
      kind: "ask",
      at: persons.find(({ key }) => key === `ask:${ask.askId}`)?.at ?? Number.MAX_SAFE_INTEGER,
      expiresAt: null,
      commodoreId: ask.commodoreId || null,
      taskforceId: null,
      objectiveId: ask.objectiveId ?? null,
      actorId: null,
      name: ask.commodoreName,
      about: persons.find(({ key }) => key === `ask:${ask.askId}`)?.about ?? null,
      approval: null,
      admiral: ask,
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
