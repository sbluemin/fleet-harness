import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import type {
  WorldDevelopmentTier,
  WorldDistrictSpec,
  WorldTheaterGitPulse,
  WorldTheaterStatus,
  WorldVillageSpec,
} from "./world-types.js";

/** 고유 극장을 맡고 있는 개별 사령관·마을·구역 인스턴스. */
export interface WorldTheaterOwnerEntry {
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly villageId: string;
  readonly villageTone: IdentityTone;
  readonly villageX: number;
  readonly villageZ: number;
  readonly districtId: string;
  readonly district: WorldDistrictSpec;
  readonly village: WorldVillageSpec;
}

/** 공유 극장 전체 사령관에 걸쳐 연결된 정규화 목표 항목. */
export interface WorldTheaterLinkedObjectiveRef {
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly objectiveId: string;
}

/**
 * 고유 `theaterId` 기준으로 중복 제거된 프로젝트(구역) 아틀라스 항목.
 * 보안 불변식: 원시 파일시스템 절대경로(`path`)는 절대 싣지 않는다.
 */
export interface WorldUniqueTheaterEntry {
  readonly theaterId: string;
  readonly label: string;
  readonly status: WorldTheaterStatus;
  readonly tone: IdentityTone;
  readonly tier: WorldDevelopmentTier;
  readonly fileCount: number;
  readonly dirCount: number;
  readonly totalEntries: number;
  readonly truncated: boolean;
  readonly metricsLoaded: boolean;
  readonly owners: readonly WorldTheaterOwnerEntry[];
  readonly isShared: boolean;
  readonly linkedObjectives: readonly WorldTheaterLinkedObjectiveRef[];
  readonly needsAttention: boolean;
  readonly activeWorkStep: string | null;
  readonly hasError: boolean;
  readonly git?: WorldTheaterGitPulse | undefined;
}

export interface WorldTheaterAggregation {
  /** 고유 `theaterId` 기준 총 파일·폴더 합계 (공유 구역 중복 제외). */
  readonly uniqueTotalEntries: number;
  /** 고유 `theaterId` 구역 수. */
  readonly uniqueDistrictCount: number;
  /** 전 마을에 배정된 구역 총 건수 (공유 구역은 사령관 수만큼 포함). */
  readonly assignedDistrictCount: number;
  /** 2명 이상의 사령관이 공유하는 고유 `theaterId` 수. */
  readonly sharedTheaterCount: number;
  /** 미커밋 변경(`dirtyCount > 0`)이 있는 고유 Git 극장 수. */
  readonly dirtyTheaterCount: number;
  /** 파생 워크트리(`worktreeCount > 0`)가 있는 고유 Git 극장 수. */
  readonly worktreeTheaterCount: number;
  /** 공유 구역이 하나라도 존재하는지 여부. */
  readonly hasSharedTheaters: boolean;
  /** `theaterId`별 공유 중인 고유 사령관 수. */
  readonly theaterCommodoreCounts: ReadonlyMap<string, number>;
  /** `commodoreId`별 타 사령관과 공유 중인 구역 수. */
  readonly sharedDistrictsByCommodore: ReadonlyMap<string, number>;
  /** 고유 `theaterId` 단위 전체 프로젝트 아틀라스 목록. */
  readonly uniqueTheaters: readonly WorldUniqueTheaterEntry[];
  /** 2명 이상이 공동 담당하는 공유 극장 목록(공동 담당 수·상태·규모 순). */
  readonly sharedTheaters: readonly WorldUniqueTheaterEntry[];
  /** `theaterId` → 고유 극장 아틀라스 항목 조회 맵. */
  readonly theaterById: ReadonlyMap<string, WorldUniqueTheaterEntry>;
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

function compareUniqueTheaters(a: WorldUniqueTheaterEntry, b: WorldUniqueTheaterEntry): number {
  if (a.owners.length !== b.owners.length) return b.owners.length - a.owners.length;
  if (a.needsAttention !== b.needsAttention) return a.needsAttention ? -1 : 1;
  if (Boolean(a.activeWorkStep) !== Boolean(b.activeWorkStep)) return a.activeWorkStep ? -1 : 1;
  if (a.tier !== b.tier) return b.tier - a.tier;
  if (a.totalEntries !== b.totalEntries) return b.totalEntries - a.totalEntries;
  return a.label.localeCompare(b.label);
}

/**
 * 여러 사령관 마을에 배정된 구역(`theaterId`)을 고유 `theaterId` 기준으로 중복 제거해 집계한다.
 * 동일 `theaterId`가 복수 마을에 속할 때는 최대 `totalEntries` 1회만 합산하고,
 * 고유 구역 수·배정 건수·공유 구역 수, 사령관별 공유 현황, 고유 극장 아틀라스(공동 담당자·통합 목표)를 함께 산출한다.
 */
export function aggregateWorldTheaters(
  villages: readonly WorldVillageSpec[],
): WorldTheaterAggregation {
  interface MutableTheaterBucket {
    readonly theaterId: string;
    label: string;
    status: WorldTheaterStatus;
    tone: IdentityTone;
    tier: WorldDevelopmentTier;
    fileCount: number;
    dirCount: number;
    entries: number;
    truncated: boolean;
    metricsLoaded: boolean;
    readonly commodoreIds: Set<string>;
    readonly owners: WorldTheaterOwnerEntry[];
    readonly objectiveKeys: Set<string>;
    readonly linkedObjectives: WorldTheaterLinkedObjectiveRef[];
    needsAttention: boolean;
    activeWorkStep: string | null;
    hasError: boolean;
    git: WorldTheaterGitPulse | undefined;
  }

  const byTheater = new Map<string, MutableTheaterBucket>();
  let assignedDistrictCount = 0;

  for (const village of villages) {
    for (const district of village.districts) {
      assignedDistrictCount += 1;
      const key = district.theaterId || district.id;
      const ownerId = district.commodoreId || village.commodoreId;
      const ownerName = district.commodoreName || village.label;
      let bucket = byTheater.get(key);
      if (!bucket) {
        bucket = {
          theaterId: key,
          label: district.label,
          status: district.status,
          tone: district.tone,
          tier: district.tier,
          fileCount: district.fileCount,
          dirCount: district.dirCount,
          entries: district.totalEntries,
          truncated: district.truncated,
          metricsLoaded: district.metricsLoaded,
          commodoreIds: new Set<string>(),
          owners: [],
          objectiveKeys: new Set<string>(),
          linkedObjectives: [],
          needsAttention: district.needsAttention,
          activeWorkStep: district.activeWorkStep,
          hasError: district.hasError,
          git: district.git,
        };
        byTheater.set(key, bucket);
      } else {
        if (district.totalEntries > bucket.entries) {
          bucket.entries = district.totalEntries;
          bucket.fileCount = district.fileCount;
          bucket.dirCount = district.dirCount;
        }
        if (district.tier > bucket.tier) {
          bucket.tier = district.tier;
        }
        if (district.truncated) bucket.truncated = true;
        if (district.metricsLoaded) bucket.metricsLoaded = true;
        if (bucket.status !== "available" && district.status === "available") {
          bucket.status = district.status;
        }
        if (district.needsAttention) bucket.needsAttention = true;
        if (!bucket.activeWorkStep && district.activeWorkStep) {
          bucket.activeWorkStep = district.activeWorkStep;
        }
        if (district.hasError) bucket.hasError = true;
        if (district.git && (!bucket.git || (bucket.git.state !== "git" && district.git.state === "git"))) {
          bucket.git = district.git;
        }
      }

      if (ownerId && !bucket.commodoreIds.has(ownerId)) {
        bucket.commodoreIds.add(ownerId);
        bucket.owners.push({
          commodoreId: ownerId,
          commodoreName: ownerName,
          villageId: village.id,
          villageTone: village.tone,
          villageX: village.x,
          villageZ: village.z,
          districtId: district.id,
          district,
          village,
        });
      }

      for (const rawObjId of district.linkedObjectiveIds) {
        const objectiveId = normalizeWorldObjectiveId(rawObjId);
        const dedupKey = `${ownerId}:${objectiveId}`;
        if (bucket.objectiveKeys.has(dedupKey)) continue;
        bucket.objectiveKeys.add(dedupKey);
        bucket.linkedObjectives.push({
          commodoreId: ownerId,
          commodoreName: ownerName,
          objectiveId,
        });
      }
    }
  }

  let uniqueTotalEntries = 0;
  let sharedTheaterCount = 0;
  let dirtyTheaterCount = 0;
  let worktreeTheaterCount = 0;
  const theaterCommodoreCounts = new Map<string, number>();
  const theaterById = new Map<string, WorldUniqueTheaterEntry>();
  const uniqueTheaters: WorldUniqueTheaterEntry[] = [];

  for (const [theaterId, bucket] of byTheater) {
    uniqueTotalEntries += bucket.entries;
    const shareCount = bucket.commodoreIds.size;
    theaterCommodoreCounts.set(theaterId, shareCount);
    const isShared = shareCount > 1;
    if (isShared) {
      sharedTheaterCount += 1;
    }
    if (bucket.git?.state === "git" && bucket.git.dirtyCount > 0) {
      dirtyTheaterCount += 1;
    }
    if (bucket.git?.state === "git" && bucket.git.worktreeCount > 0) {
      worktreeTheaterCount += 1;
    }
    const entry: WorldUniqueTheaterEntry = {
      theaterId,
      label: bucket.label,
      status: bucket.status,
      tone: bucket.tone,
      tier: bucket.tier,
      fileCount: bucket.fileCount,
      dirCount: bucket.dirCount,
      totalEntries: bucket.entries,
      truncated: bucket.truncated,
      metricsLoaded: bucket.metricsLoaded,
      owners: bucket.owners,
      isShared,
      linkedObjectives: bucket.linkedObjectives,
      needsAttention: bucket.needsAttention,
      activeWorkStep: bucket.activeWorkStep,
      hasError: bucket.hasError,
      ...(bucket.git ? { git: bucket.git } : {}),
    };
    theaterById.set(theaterId, entry);
    uniqueTheaters.push(entry);
  }

  uniqueTheaters.sort(compareUniqueTheaters);
  const sharedTheaters = uniqueTheaters.filter((item) => item.isShared);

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
    dirtyTheaterCount,
    worktreeTheaterCount,
    hasSharedTheaters,
    theaterCommodoreCounts,
    sharedDistrictsByCommodore,
    uniqueTheaters,
    sharedTheaters,
    theaterById,
  };
}
