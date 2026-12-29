/** 위임 한 줄에서 "이 일의 주인"을 가리는 데 쓰는 것만. */
export interface DelegationRouteRow {
  readonly id: string;
  readonly commodoreId: string;
  readonly taskId: string;
  readonly objectiveIds: readonly string[];
  /** 전달됐고 아직 끝나지 않았다. */
  readonly live: boolean;
}

/** 현재 맡은 턴, 같은 작전의 최근 인수자 순이다. 작업을 맡은 작전이 하나로 정해지지 않으면 직접 대화에 둔다. */
export function routeDelegation(rows: readonly DelegationRouteRow[], commodoreId: string, objectiveId?: string, origin?: string, turn?: string): string | undefined {
  const live = (row: DelegationRouteRow) => row.live && row.commodoreId === commodoreId;
  if (turn && rows.some((row) => row.id === turn && live(row))) return turn;
  if (!objectiveId && !origin) return undefined;
  const source = origin && rows.find((row) => row.id === origin && row.commodoreId === commodoreId);
  const candidates = rows.filter((row) => live(row) && (row.id === origin || (objectiveId && row.objectiveIds.includes(objectiveId))));
  const same = source && candidates.findLast((row) => row.taskId === source.taskId);
  if (same) return same.id;
  return candidates.every((row) => row.taskId === candidates[0]?.taskId) ? candidates.at(-1)?.id : undefined;
}
