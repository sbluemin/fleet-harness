import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { latestRecord, type MissionRecord, type Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import type { AdmiralObjectiveDetail } from "./ports.js";

/** 목표의 보관 여부와 작업의 완료 여부는 독립적이다. 끝난 목표를 보관해도 완료 근거는 유지한다. */
export function admiralObjectiveDetail(item: Objective): AdmiralObjectiveDetail {
  const status = item.done ? "done" : item.archived ? "archived" : "open";
  const holds = status === "open"
    ? item.personHolds.filter((hold) => livePersonHold(item, hold.target) === hold)
    : [];
  const failed = item.commander.outcome === "failed" || item.members.some((member) => member.failure && !member.failure.acknowledged);
  const attention = status !== "open" ? undefined
    : holds.length ? "review"
    : failed ? "failed"
    : item.stoppedAt != null ? "stopped"
    : undefined;

  let newest: MissionRecord | null = null;
  let missionsDone = 0;
  for (const mission of item.missions) {
    if (!mission.done) continue;
    missionsDone++;
    const record = latestRecord(mission);
    if (record && (!newest || record.at > newest.at)) newest = record;
  }
  const lines = [...holds.map((hold) => `Decision (${hold.target}): ${hold.reason}`), ...(newest?.lines ?? [])];
  return {
    objectiveId: item.id,
    commodoreId: item.commodoreId,
    title: item.title,
    status,
    ...(item.archived ? { archived: true } : {}),
    commenced: item.commenced,
    ...(item.executionMode ? { executionMode: item.executionMode } : {}),
    missionsDone,
    missionsTotal: item.missions.length,
    criteriaTotal: item.criteria.length,
    criteriaMet: item.criteria.filter((criterion) => criterion.met).length,
    updatedAt: item.boardUpdatedAt ?? item.createdAt,
    ...(item.done ? { completion: {
      at: item.done.at,
      by: typeof item.done.by === "object" ? item.done.by.kind : item.done.by,
    } } : {}),
    ...(attention ? { attention } : {}),
    ...(lines.length ? { latestRecord: lines } : {}),
    results: item.results.slice().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 10).map((result) => ({
      kind: result.kind,
      label: result.label ?? (result.kind === "evidence" ? result.name : result.kind),
      ...(result.note ? { note: result.note } : {}),
      ...(result.kind !== "evidence" ? { url: result.url } : {}),
    })),
  };
}
