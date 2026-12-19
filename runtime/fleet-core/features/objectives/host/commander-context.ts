import type { RetrospectiveRef } from "@fleet-console/protocol/features/objectives/shared/types";

/** 지휘관이 실제로 읽은 세션에만 적용하는 보드 차분. 키와 쉼표까지 포함한 UTF-8 증분이다. */
const MAX_BYTES = 1024;
const SCOPE = "Defaults only. Current instructions prevail. No permissions. Consult on unresolved conflicts.";

type StandingDecision = { readonly id: string; readonly text: string };
export interface CommanderContext {
  scope?: string;
  standingDecisions?: StandingDecision[];
  withdrawnIds?: string[];
  retrospectiveHints?: { sourceObjectiveId: string; handoffAt: string; index: number; text: string }[];
}

interface Session {
  generation: string;
  label: string;
  delivered: Map<string, string>;
  // 첫 조회에서 예산 밖이던 항목은 본문이 바뀔 때까지 다시 싣지 않는다.
  skipped: Map<string, string>;
}

function fits(context: CommanderContext): boolean {
  return Buffer.byteLength(',"commanderContext":' + JSON.stringify(context)) <= MAX_BYTES;
}

export function createCommanderContext() {
  const sessions = new Map<string, Session>();
  return {
    forget(objectiveId: string) {
      sessions.delete(objectiveId);
    },
    hasRead(objectiveId: string, generation: string) {
      return sessions.get(objectiveId)?.generation === generation;
    },
    read(
      objectiveId: string, generation: string, label: string, decisions: readonly StandingDecision[],
      lessons: () => readonly { ref: RetrospectiveRef; text: string }[],
      confirm: (refs: readonly RetrospectiveRef[]) => void,
    ): CommanderContext | undefined {
      const prior = sessions.get(objectiveId);
      const session: Session = prior?.generation === generation && prior.label === label
        ? prior : { generation, label, delivered: new Map(), skipped: new Map() };
      const { delivered, skipped } = session;
      const context: CommanderContext = {};
      const active = new Set(decisions.map(d => d.id));
      for (const id of skipped.keys()) if (!active.has(id)) skipped.delete(id);

      // 철회와 정정은 신규보다 먼저 처리한다. 한도 때문에 못 실은 철회·정정은 다음 조회에 재시도한다.
      const needsScope = delivered.size === 0;
      for (const id of delivered.keys()) {
        if (active.has(id)) continue;
        const withdrawnIds = [...(context.withdrawnIds ?? []), id];
        if (!fits({ withdrawnIds })) break;
        context.withdrawnIds = withdrawnIds;
        delivered.delete(id);
      }
      const revisions = decisions.filter(d => delivered.has(d.id) && delivered.get(d.id) !== d.text);
      const additions = decisions.filter(d => !delivered.has(d.id) && skipped.get(d.id) !== d.text);
      for (const { id, text } of [...revisions, ...additions]) {
        const candidate = {
          ...context,
          ...(needsScope ? { scope: SCOPE } : {}),
          standingDecisions: [...(context.standingDecisions ?? []), { id, text }],
        };
        if (!fits(candidate)) {
          if (!delivered.has(id)) skipped.set(id, text);
          continue;
        }
        Object.assign(context, candidate);
        delivered.set(id, text);
        skipped.delete(id);
      }
      // 철회·정정·상시 결정의 예산을 먼저 보장한다. 한 건도 못 실어도 같은 세션에서는 재시도하지 않는다.
      if (session !== prior) {
        const refs: RetrospectiveRef[] = [];
        const scope = [context.scope, "Retrospective hints are reference only."].filter(Boolean).join(" ");
        for (const { ref, text } of lessons()) {
          const hint = { ...ref, handoffAt: new Date(ref.handoffAt).toISOString(), text };
          const candidate = { ...context, scope, retrospectiveHints: [...(context.retrospectiveHints ?? []), hint] };
          if (!fits(candidate)) continue;
          Object.assign(context, candidate);
          refs.push(ref);
        }
        confirm(refs);
        sessions.set(objectiveId, session);
      }
      return context.standingDecisions || context.withdrawnIds || context.retrospectiveHints ? context : undefined;
    },
  };
}
