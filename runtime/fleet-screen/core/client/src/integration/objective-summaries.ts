import type { ConsoleObjectiveSummary } from "../../../../features/execution/shared/client-contract.js";
import { isExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { resolveObjectiveRuntimeActivity } from "../../../../features/execution/client/objective-activity.js";
import type { ServerStore } from "../runtime/server-store.js";
import { getServerConsoleState, getState, ownObjectiveRuntime } from "./store.js";

/**
 * 활성 서버(또는 `server`)의 목표 요약. 콘솔과 컴패니언의 `consoleState.getObjectiveRecords`가 함께 쓴다.
 * 기본은 사이드바와 같은 목록(구성원 제외)이다 — 목록을 읽는 플러그인이 따로 거르지 않아도 된다.
 * 구성원을 거느리는 플러그인(목표)만 nested 로 부모와 함께 읽는다.
 * nested 읽기의 부모 요약은 끌어올리기 전 자기 활동(ownActivity)도 싣는다 — 같은 규칙(resolveObjectiveRuntimeActivity)을 원 런타임에 쓴다.
 * 활동은 표시 어휘가 아니라 원시 값이다(background 를 접지 않는다) — 플러그인 계약이고, 접는 것은 각 표면의 표시 몫이다.
 */
export function readObjectiveSummaries(options?: { readonly nested?: boolean }, server?: ServerStore): readonly ConsoleObjectiveSummary[] {
  const snapshot = server ? getServerConsoleState(server) : getState();
  const nested = options?.nested === true;
  const objectiveRecords = nested ? [...snapshot.objectiveRecords, ...snapshot.nestedObjectiveRecords] : snapshot.objectiveRecords;
  const parents = nested ? new Set(snapshot.nestedObjectiveRecords.map((objectiveRecord) => objectiveRecord.parentObjectiveId)) : null;
  const own = parents && parents.size > 0 ? ownObjectiveRuntime(server) : null;
  return objectiveRecords.map((objectiveRecord) => ({
    id: objectiveRecord.id,
    commodoreId: objectiveRecord.commodoreId,
    theaterId: objectiveRecord.theaterId,
    type: "agent",
    title: objectiveRecord.title,
    ...(isExecutionMode(objectiveRecord.executionMode) ? { executionMode: objectiveRecord.executionMode } : {}),
    activity: resolveObjectiveRuntimeActivity(objectiveRecord, snapshot.objectiveRecordRuntime),
    ...(nested && objectiveRecord.parentObjectiveId ? { parentObjectiveId: objectiveRecord.parentObjectiveId } : {}),
    ...(own && parents!.has(objectiveRecord.id) ? { ownActivity: resolveObjectiveRuntimeActivity(objectiveRecord, own) } : {}),
  }));
}
