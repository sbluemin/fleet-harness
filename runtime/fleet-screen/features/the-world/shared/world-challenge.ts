import type {
  WorldActivityRecordOp,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";

/** 놀이 도전 단계. 1단계는 에픽, 2단계는 전설, 3단계는 신화 소품을 준다. */
export type WorldChallengeTier = 1 | 2 | 3;
export const WORLD_CHALLENGE_TIERS = [1, 2, 3] as const satisfies readonly WorldChallengeTier[];
export const WORLD_CHALLENGE_RARITY = { 1: "epic", 2: "legendary", 3: "mythic" } as const;

/** 성공한 최고 단계(1~3). 소품 해금은 `{ kind: "record", id, min: 단계 }`로 적는다. */
export const challengeRecordId = (activityId: string) => `challenge:${activityId}`;
/** 완벽하게 성공한 최고 단계(1~2). */
export const challengePerfectRecordId = (activityId: string) => `challenge:${activityId}:perfect`;

/** 성공한 도전 하나를 남기는 기록. 실패는 기록하지 않는다. */
export function challengeRecordOps(
  activityId: string, tier: WorldChallengeTier, perfect = false,
): WorldActivityRecordOp[] {
  const ops: WorldActivityRecordOp[] = [{ id: challengeRecordId(activityId), mode: "max", value: tier }];
  if (perfect) ops.push({ id: challengePerfectRecordId(activityId), mode: "max", value: Math.min(tier, 2) });
  return ops;
}

/** 지금 도전할 수 있는 가장 높은 단계. 앞 단계를 깨야 다음 단계가 열린다. */
export function openChallengeTier(cleared: number): WorldChallengeTier {
  return cleared >= 2 ? 3 : cleared >= 1 ? 2 : 1;
}
