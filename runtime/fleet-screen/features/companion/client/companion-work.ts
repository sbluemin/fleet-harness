import {
  admiralObjectiveState,
  type AdmiralDelegation,
  type AdmiralTask,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { isObjectiveStarted, livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { PERSON_HOLD_TARGETS, type Objective } from "@fleet-console/protocol/features/objectives/shared/types";

/** 발밑 칩에 서는 글리프. 종류마다 하나다. `operation`은 딸린 일이 아직 없는 작전이다. */
export type CompanionWorkKind = "operation" | "swarm" | "voyage";

/** 콘솔의 목표 패널에서 제목 없이 먼저 서는 묶음과 같다. 진행, 응답, 검토, 정체이고 시작 전과 완료는 아니다. */
export function isObjectiveInProgress(objective: Objective): boolean {
  if (objective.done !== null || objective.removed || objective.archived) return false;
  return isObjectiveStarted(objective) || objective.awaitingReview === true || PERSON_HOLD_TARGETS.some((target) => livePersonHold(objective, target));
}

/** 새로 만들어지지 않는 옛 방식의 목표에는 콘솔에서도 글리프가 없다. */
function kindsOf(modes: Iterable<string | undefined>): readonly CompanionWorkKind[] {
  const found = new Set(modes);
  return (["swarm", "voyage"] as const).filter((mode) => found.has(mode));
}

export function commodoreWorkKinds(objectives: Iterable<Objective>): readonly CompanionWorkKind[] {
  return kindsOf([...objectives].filter(isObjectiveInProgress).map(({ executionMode }) => executionMode));
}

/** 진행 중인 작전에 딸린 일로 정한다. `live`는 이 머신이 아는 목표다. 다른 머신의 것은 위임에 실린 요약으로 읽는다. */
export function admiralWorkKinds(
  tasks: Iterable<AdmiralTask>,
  delegations: ReadonlyMap<string, AdmiralDelegation>,
  live: ReadonlyMap<string, Objective>,
): readonly CompanionWorkKind[] {
  const open = [...tasks].filter((task) => task.archivedAt === undefined && (task.status === "active" || task.status === "attention"));
  if (open.length === 0) return [];
  const modes = open.flatMap((task) => task.delegationIds).flatMap((id) => {
    const item = delegations.get(id);
    if (!item || item.excludedAt !== undefined) return [];
    const summaries = item.objectives ?? [];
    const listed = summaries.flatMap((summary) => {
      const known = live.get(summary.objectiveId);
      const running = known ? isObjectiveInProgress(known) : !["queued", "done", "archived"].includes(admiralObjectiveState(summary));
      return running ? [known?.executionMode ?? summary.executionMode] : [];
    });
    const single = item.objectiveId && !summaries.some(({ objectiveId }) => objectiveId === item.objectiveId) ? live.get(item.objectiveId) : undefined;
    return single && isObjectiveInProgress(single) ? [...listed, single.executionMode] : listed;
  });
  const kinds = kindsOf(modes);
  return kinds.length > 0 ? kinds : ["operation"];
}
