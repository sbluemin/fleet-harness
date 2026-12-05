import type { WorldVillageSpec } from "./world-types.js";

export interface WorldTheaterAggregation {
  /** 고유 `theaterId` 기준 총 파일·폴더 합계 (공유 구역 중복 제외). */
  readonly uniqueTotalEntries: number;
  /** 고유 `theaterId` 구역 수. */
  readonly uniqueDistrictCount: number;
  /** 전 마을에 배정된 구역 총 건수 (공유 구역은 사령관 수만큼 포함). */
  readonly assignedDistrictCount: number;
  /** 2명 이상의 사령관이 공유하는 고유 `theaterId` 수. */
  readonly sharedTheaterCount: number;
  /** 공유 구역이 하나라도 존재하는지 여부. */
  readonly hasSharedTheaters: boolean;
  /** `theaterId`별 공유 중인 고유 사령관 수. */
  readonly theaterCommodoreCounts: ReadonlyMap<string, number>;
  /** `commodoreId`별 타 사령관과 공유 중인 구역 수. */
  readonly sharedDistrictsByCommodore: ReadonlyMap<string, number>;
}

const OBJECTIVE_CLUSTER_PREFIX = "objective:";

/**
 * 클러스터 ID 등에 붙은 `"objective:<uuid>"` 접두사를 제거해 원시 목표 ID를 반환한다.
 * 이미 접두사가 없는 원시 `<uuid>`는 그대로 반환한다.
 */
export function normalizeWorldObjectiveId(rawId: string): string {
  return rawId.startsWith(OBJECTIVE_CLUSTER_PREFIX)
    ? rawId.slice(OBJECTIVE_CLUSTER_PREFIX.length)
    : rawId;
}

/**
 * 여러 사령관 마을에 배정된 구역(`theaterId`)을 고유 `theaterId` 기준으로 중복 제거해 집계한다.
 * 동일 `theaterId`가 복수 마을에 속할 때는 최대 `totalEntries` 1회만 합산하고,
 * 고유 구역 수·배정 건수·공유 구역 수 및 사령관별 공유 현황을 함께 산출한다.
 */
export function aggregateWorldTheaters(
  villages: readonly WorldVillageSpec[],
): WorldTheaterAggregation {
  const byTheater = new Map<string, { entries: number; commodoreIds: Set<string> }>();
  let assignedDistrictCount = 0;

  for (const village of villages) {
    for (const district of village.districts) {
      assignedDistrictCount += 1;
      const key = district.theaterId || district.id;
      const ownerId = district.commodoreId || village.commodoreId;
      const existing = byTheater.get(key);
      if (existing) {
        if (district.totalEntries > existing.entries) {
          existing.entries = district.totalEntries;
        }
        if (ownerId) existing.commodoreIds.add(ownerId);
      } else {
        const commodoreIds = new Set<string>();
        if (ownerId) commodoreIds.add(ownerId);
        byTheater.set(key, {
          entries: district.totalEntries,
          commodoreIds,
        });
      }
    }
  }

  let uniqueTotalEntries = 0;
  let sharedTheaterCount = 0;
  const theaterCommodoreCounts = new Map<string, number>();

  for (const [theaterId, entry] of byTheater) {
    uniqueTotalEntries += entry.entries;
    const shareCount = entry.commodoreIds.size;
    theaterCommodoreCounts.set(theaterId, shareCount);
    if (shareCount > 1) {
      sharedTheaterCount += 1;
    }
  }

  const sharedDistrictsByCommodore = new Map<string, number>();
  for (const village of villages) {
    let sharedCount = 0;
    for (const district of village.districts) {
      const key = district.theaterId || district.id;
      if ((theaterCommodoreCounts.get(key) ?? 0) > 1) {
        sharedCount += 1;
      }
    }
    if (sharedCount > 0) {
      sharedDistrictsByCommodore.set(village.commodoreId, sharedCount);
    }
  }

  const uniqueDistrictCount = byTheater.size;
  const hasSharedTheaters = sharedTheaterCount > 0 || assignedDistrictCount > uniqueDistrictCount;

  return {
    uniqueTotalEntries,
    uniqueDistrictCount,
    assignedDistrictCount,
    sharedTheaterCount,
    hasSharedTheaters,
    theaterCommodoreCounts,
    sharedDistrictsByCommodore,
  };
}
