import type {
  WorldDevelopmentTier,
  WorldQuestBoardData,
  WorldVillageSpec,
} from "./world-types.js";

/**
 * 「더 월드」 2축 발전도 지표 중 '활약 등급 (Activity Rank / Level)' 순수 계산 모듈.
 *
 * - 축 1: 영토 크기 (`overallTier`, `totalEntries`) — 연결된 저장소 파일·폴더 규모(3D 건물 규모 시각화 유지)
 * - 축 2: 활약 등급 (`level` Lv.1~Lv.5, `score`) — 완료 목표 · 검토 대기 · 진행 임무 진척 · 실시간 작업/루틴 기반
 *
 * 동일 대용량 저장소를 공유하는 두 사령관도 실제 목표 완수와 활동 기여도에 따라 명확히 구별되며,
 * 대용량 저장소 연결만으로 최고 성취(`tier5_citadel`)가 자동 해금되지 않도록 보장한다.
 */

export type WorldActivityLevel = 1 | 2 | 3 | 4 | 5;

export type WorldActivityRankCode = "scout" | "active" | "veteran" | "elite" | "legend";

/** Lv.1~Lv.5 진입 최소 점수 (단, Lv.5는 완료 목표 1건 이상 필수). */
export const WORLD_ACTIVITY_THRESHOLDS: readonly [0, 15, 40, 70, 100] = [0, 15, 40, 70, 100];

export const WORLD_ACTIVITY_CODES: readonly [
  "scout",
  "active",
  "veteran",
  "elite",
  "legend",
] = ["scout", "active", "veteran", "elite", "legend"];

export const WORLD_ACTIVITY_WEIGHTS = {
  completedObjective: 30,
  reviewMission: 18,
  activeObjective: 10,
  activeObjectiveCap: 50,
  missionProgressStep: 5,
  missionProgressCap: 40,
  liveWorkStep: 12,
  routine: 6,
  routineCap: 18,
  openAsk: 4,
  openAskCap: 8,
  level5MinCompleted: 1,
} as const;

export interface WorldVillageActivityRank {
  readonly level: WorldActivityLevel;
  readonly code: WorldActivityRankCode;
  readonly score: number;
  /** 호환용 영토 크기 축 (파일·폴더 수 기반 티어). */
  readonly territoryTier: WorldDevelopmentTier;
  readonly completedCount: number;
  readonly reviewCount: number;
  readonly activeCount: number;
  readonly progressDoneCount: number;
  readonly routineCount: number;
  readonly isActivelyWorking: boolean;
  readonly openAsksCount: number;
}

export interface WorldRankedVillageEntry {
  readonly village: WorldVillageSpec;
  readonly activityRank: WorldVillageActivityRank;
}

function clampNonNegativeInt(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function computeActivityLevel(score: number, completedCount: number): WorldActivityLevel {
  const safeScore = clampNonNegativeInt(score);
  const safeCompleted = clampNonNegativeInt(completedCount);
  if (
    safeScore >= WORLD_ACTIVITY_THRESHOLDS[4]
    && safeCompleted >= WORLD_ACTIVITY_WEIGHTS.level5MinCompleted
  ) {
    return 5;
  }
  if (safeScore >= WORLD_ACTIVITY_THRESHOLDS[3]) return 4;
  if (safeScore >= WORLD_ACTIVITY_THRESHOLDS[2]) return 3;
  if (safeScore >= WORLD_ACTIVITY_THRESHOLDS[1]) return 2;
  return 1;
}

/**
 * 사령관 마을 1곳의 활약 등급(Activity Rank)을 계산한다.
 * `questData`가 전달되면 검토 대기 작전 및 세부 임무 진척도(`progressDone`)까지 반영한다.
 */
export function computeVillageActivityRank(
  village: WorldVillageSpec,
  questData?: WorldQuestBoardData,
): WorldVillageActivityRank {
  const commodoreId = village.commodoreId;

  let questCompleted = 0;
  let reviewCount = 0;
  let questActive = 0;
  let questDormant = 0;
  let progressDoneCount = 0;
  let questAsks = 0;

  if (questData) {
    for (const mission of questData.completedMissions) {
      if (mission.commodoreId === commodoreId) {
        questCompleted += 1;
      }
    }
    for (const mission of questData.reviewMissions) {
      if (mission.commodoreId === commodoreId) {
        reviewCount += 1;
        progressDoneCount += clampNonNegativeInt(mission.progressDone);
      }
    }
    for (const mission of questData.activeMissions) {
      if (mission.commodoreId === commodoreId) {
        questActive += 1;
        progressDoneCount += clampNonNegativeInt(mission.progressDone);
      }
    }
    for (const mission of questData.dormantMissions ?? []) {
      if (mission.commodoreId === commodoreId) {
        questDormant += 1;
      }
    }
    for (const ask of questData.asks) {
      if (ask.commodoreId === commodoreId) {
        questAsks += 1;
      }
    }
  }

  const completedCount = Math.max(
    clampNonNegativeInt(village.completedObjectiveCount),
    questCompleted,
  );
  // `village.activeObjectiveCount`는 검토 대기·진행 중·미착수(fresh) 열린 목표 전체를 포함하므로
  // questData가 있으면 검토 대기(reviewCount) 중복만 제외하고 미착수 목표까지 일관되게 반영한다.
  const openFromVillage = clampNonNegativeInt(village.activeObjectiveCount);
  const activeCount = questData
    ? Math.max(questActive + questDormant, Math.max(0, openFromVillage - reviewCount))
    : openFromVillage;
  const routineCount = clampNonNegativeInt(village.routineCount);
  const openAsksCount = Math.max(clampNonNegativeInt(village.openAsksCount), questAsks);
  const isActivelyWorking = Boolean(
    village.workStep || village.districts.some((d) => Boolean(d.activeWorkStep)),
  );

  const completedPts = completedCount * WORLD_ACTIVITY_WEIGHTS.completedObjective;
  const reviewPts = reviewCount * WORLD_ACTIVITY_WEIGHTS.reviewMission;
  const activePts = Math.min(
    WORLD_ACTIVITY_WEIGHTS.activeObjectiveCap,
    activeCount * WORLD_ACTIVITY_WEIGHTS.activeObjective,
  );
  const progressPts = Math.min(
    WORLD_ACTIVITY_WEIGHTS.missionProgressCap,
    progressDoneCount * WORLD_ACTIVITY_WEIGHTS.missionProgressStep,
  );
  const workPts = isActivelyWorking ? WORLD_ACTIVITY_WEIGHTS.liveWorkStep : 0;
  const routinePts = Math.min(
    WORLD_ACTIVITY_WEIGHTS.routineCap,
    routineCount * WORLD_ACTIVITY_WEIGHTS.routine,
  );
  const askPts = Math.min(
    WORLD_ACTIVITY_WEIGHTS.openAskCap,
    openAsksCount * WORLD_ACTIVITY_WEIGHTS.openAsk,
  );

  const score = completedPts + reviewPts + activePts + progressPts + workPts + routinePts + askPts;
  const level = computeActivityLevel(score, completedCount);
  const code = WORLD_ACTIVITY_CODES[level - 1]!;

  return {
    level,
    code,
    score,
    territoryTier: village.overallTier,
    completedCount,
    reviewCount,
    activeCount,
    progressDoneCount,
    routineCount,
    isActivelyWorking,
    openAsksCount,
  };
}

/**
 * 활약 등급 우선 정렬(동점 시 영토 크기 보조).
 */
export function compareVillagesByActivity(
  a: WorldRankedVillageEntry,
  b: WorldRankedVillageEntry,
): number {
  if (b.activityRank.level !== a.activityRank.level) {
    return b.activityRank.level - a.activityRank.level;
  }
  if (b.activityRank.score !== a.activityRank.score) {
    return b.activityRank.score - a.activityRank.score;
  }
  if (b.activityRank.completedCount !== a.activityRank.completedCount) {
    return b.activityRank.completedCount - a.activityRank.completedCount;
  }
  if (b.village.overallTier !== a.village.overallTier) {
    return b.village.overallTier - a.village.overallTier;
  }
  if (b.village.totalEntries !== a.village.totalEntries) {
    return b.village.totalEntries - a.village.totalEntries;
  }
  return b.village.districts.length - a.village.districts.length;
}

/**
 * 영토 크기 우선 정렬(동점 시 활약 등급 보조).
 */
export function compareVillagesByTerritory(
  a: WorldRankedVillageEntry,
  b: WorldRankedVillageEntry,
): number {
  if (b.village.overallTier !== a.village.overallTier) {
    return b.village.overallTier - a.village.overallTier;
  }
  if (b.village.totalEntries !== a.village.totalEntries) {
    return b.village.totalEntries - a.village.totalEntries;
  }
  if (b.activityRank.level !== a.activityRank.level) {
    return b.activityRank.level - a.activityRank.level;
  }
  if (b.activityRank.score !== a.activityRank.score) {
    return b.activityRank.score - a.activityRank.score;
  }
  return b.village.districts.length - a.village.districts.length;
}

export function rankVillagesByActivity(
  villages: readonly WorldVillageSpec[],
  questData?: WorldQuestBoardData,
): WorldRankedVillageEntry[] {
  return villages
    .map((village) => ({
      village,
      activityRank: computeVillageActivityRank(village, questData),
    }))
    .sort(compareVillagesByActivity);
}

/**
 * `tier5_citadel` 성취 스탬프 해금 조건.
 * 대용량 저장소 연결(영토 T5)만으로는 해금되지 않으며,
 * 실제 목표 완수와 활발한 작전으로 활약 등급 Lv.5에 도달한 마을이 1곳 이상 있어야 한다.
 */
export function hasActivityCitadelAchievement(
  villages: readonly WorldVillageSpec[],
  questData?: WorldQuestBoardData,
): boolean {
  return villages.some((village) => computeVillageActivityRank(village, questData).level >= 5);
}
