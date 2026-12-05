import type { ConsoleLocale } from "@fleet-console/i18n";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";

import type { TheWorldClientDeps } from "../deps.js";
import {
  COMMODORE_STATUS_PRIORITY,
  formatCommodoreModelLabel,
  formatCommodoreStatusLabel,
  formatCommodoreStepLabel,
  resolveCommodoreStatus,
  resolveCommodoreStatusFromActor,
  type CommodoreStatusKind,
  type ResolvedCommodoreStatus,
} from "../../shared/commodore-status-projection.js";
import type {
  WorldActorSpec,
  WorldQuestBoardData,
  WorldQuestMissionSummary,
  WorldSnapshot,
  WorldVillageSpec,
} from "../../shared/world-types.js";
import { getWorldT } from "../i18n/index.js";

/**
 * P2-1 광장 아침 점호(Morning Standup) 상태·집계 어댑터.
 *
 * P0-2 단일 진실원(`shared/commodore-status-projection.ts`)의
 * `resolveCommodoreStatus` / `resolveCommodoreStatusFromActor` /
 * `formatCommodoreStatusLabel` / `formatCommodoreStepLabel` / `formatCommodoreModelLabel`에
 * 직결해 더 월드 전 표면과 동일한 상태 우선순위(`decision > running > queued > error > idle`)와
 * 단계 어휘를 유지한다.
 */

export type StandupCommodoreStatus = CommodoreStatusKind;

export type StandupFilterMode = "agenda" | "all";

export type StandupStatusTone = "amber" | "teal" | "cerulean" | "warn";

/** 확인 필요·진행 중·대기열·오류 등 당장 확인할 안건이 있는 사령관인지 판별한다. */
export function hasStandupAgenda(entry: StandupCommodoreEntry): boolean {
  return (
    entry.attentionCount > 0
    || entry.inProgressCount > 0
    || entry.status === "decision"
    || entry.status === "running"
    || entry.status === "queued"
    || entry.status === "error"
  );
}

export interface StandupStatusPresentation {
  readonly status: StandupCommodoreStatus;
  readonly label: string;
  readonly tone: StandupStatusTone;
  readonly stepLabel: string | null;
}

export interface StandupReviewObjective {
  readonly objectiveId: string;
  readonly title: string;
  readonly progressDone: number;
  readonly progressTotal: number;
  readonly personWaiting: boolean;
}

export interface StandupCommodoreEntry {
  readonly commodoreId: string;
  readonly actorId: string;
  readonly villageId: string | null;
  readonly name: string;
  readonly tone: IdentityTone;
  readonly status: StandupCommodoreStatus;
  readonly statusLabel: string;
  readonly statusTone: StandupStatusTone;
  readonly stepLabel: string | null;
  readonly modelDisplayLabel: string | null;
  readonly modelRawTitle: string | null;
  /** 완료된 목표 수 */
  readonly doneCount: number;
  /** 현재 진행 중 목표 수 */
  readonly inProgressCount: number;
  /** 확인 필요 건수 (열린 질문 + 검토/사람 턴 대기 목표) */
  readonly attentionCount: number;
  /** 인라인 응답 가능한 열린 사령관 질문 수 */
  readonly openAsksCount: number;
  /** 검토/확인이 필요한 목표 목록 */
  readonly reviewObjectives: readonly StandupReviewObjective[];
  /** 점호 카드/브리핑 도크용 한 줄 요약 */
  readonly summaryLine: string;
}

function resolveToneForStatusKind(kind: CommodoreStatusKind): StandupStatusTone {
  switch (kind) {
    case "decision":
      return "amber";
    case "running":
      return "teal";
    case "queued":
      return "cerulean";
    case "error":
      return "warn";
    case "idle":
      return "cerulean";
  }
}

export function formatStandupStatusPresentation(
  resolved: ResolvedCommodoreStatus,
  locale: ConsoleLocale | undefined,
): StandupStatusPresentation {
  return {
    status: resolved.kind,
    label: formatCommodoreStatusLabel(resolved, locale, { includeStep: true }),
    tone: resolveToneForStatusKind(resolved.kind),
    stepLabel:
      resolved.kind === "running" && resolved.step
        ? formatCommodoreStepLabel(resolved.step, locale)
        : null,
  };
}

export function buildStandupEntries(params: {
  readonly snapshot: WorldSnapshot;
  readonly deps: Pick<TheWorldClientDeps, "commodore">;
  readonly questBoardData: WorldQuestBoardData;
  readonly locale: ConsoleLocale | undefined;
}): readonly StandupCommodoreEntry[] {
  const { snapshot, deps, questBoardData, locale } = params;
  const t = getWorldT(locale);

  const villageByCommodoreId = new Map<string, WorldVillageSpec>();
  for (const v of snapshot.villages) {
    villageByCommodoreId.set(v.commodoreId, v);
  }

  const commodoreActors: WorldActorSpec[] = snapshot.actors.filter(
    (a) => a.role === "commodore" && typeof a.commodoreId === "string" && a.commodoreId.length > 0,
  );

  // 퀘스트 보드의 검토/진행 목표를 사령관별로 색인한다.
  const reviewObjectivesByCommodore = new Map<string, StandupReviewObjective[]>();
  const activeObjectivesByCommodore = new Map<string, WorldQuestMissionSummary[]>();
  const seenReviewObjKeys = new Set<string>();

  for (const mission of questBoardData.reviewMissions) {
    if (!mission.commodoreId || !mission.objectiveId) continue;
    const dedupeKey = `${mission.commodoreId}:${mission.objectiveId}`;
    if (seenReviewObjKeys.has(dedupeKey)) continue;
    seenReviewObjKeys.add(dedupeKey);
    let reviewList = reviewObjectivesByCommodore.get(mission.commodoreId);
    if (!reviewList) {
      reviewList = [];
      reviewObjectivesByCommodore.set(mission.commodoreId, reviewList);
    }
    reviewList.push({
      objectiveId: mission.objectiveId,
      title: mission.title,
      progressDone: mission.progressDone,
      progressTotal: mission.progressTotal,
      personWaiting: mission.personWaiting,
    });
  }

  for (const mission of questBoardData.activeMissions) {
    if (!mission.commodoreId) continue;
    let activeList = activeObjectivesByCommodore.get(mission.commodoreId);
    if (!activeList) {
      activeList = [];
      activeObjectivesByCommodore.set(mission.commodoreId, activeList);
    }
    activeList.push(mission);
  }

  const entries: StandupCommodoreEntry[] = commodoreActors.map((actor) => {
    const commodoreId = actor.commodoreId!;
    const village = villageByCommodoreId.get(commodoreId) ?? null;
    const snap = deps.commodore.read(commodoreId);
    const view = snap.view;
    const openAsksCount = snap.asks.length;
    const reviewObjectives = reviewObjectivesByCommodore.get(commodoreId) ?? [];
    const activeObjectives = activeObjectivesByCommodore.get(commodoreId) ?? [];

    const doneCount = village?.completedObjectiveCount ?? 0;
    const inProgressCount = village?.activeObjectiveCount ?? activeObjectives.length;
    const attentionCount = openAsksCount + reviewObjectives.length;

    const resolved = view?.run
      ? resolveCommodoreStatus({
        run: view.run,
        openAsksCount: attentionCount,
        hasQueuedMessages: actor.state === "awaiting",
      })
      : resolveCommodoreStatusFromActor({
        state: actor.state,
        workStep: actor.workStep,
        activity: actor.activity,
        needsAttention: actor.needsAttention || attentionCount > 0,
        askCount: attentionCount,
      });

    const statusInfo = formatStandupStatusPresentation(resolved, locale);

    const rawModel = view?.run.session?.model ?? view?.state.model ?? view?.defaults.model ?? null;
    const rawEffort = view?.run.session?.effort ?? view?.state.effort ?? view?.defaults.effort ?? null;
    const formattedModel = formatCommodoreModelLabel(rawModel, rawEffort);

    const firstAsk = snap.asks[0];
    const firstAskPrompt = (firstAsk?.questions[0]?.text ?? firstAsk?.reason ?? "").trim();
    const firstReviewTitle = reviewObjectives[0]?.title?.trim();
    const firstActiveTitle = activeObjectives[0]?.title?.trim();

    let summaryLine: string;
    if (firstAskPrompt) {
      summaryLine = firstAskPrompt;
    } else if (firstReviewTitle) {
      summaryLine = firstReviewTitle;
    } else if (firstActiveTitle) {
      summaryLine = firstActiveTitle;
    } else if (doneCount > 0) {
      summaryLine = t("theWorld.standup.summaryDoneOnly", { count: doneCount });
    } else {
      summaryLine = t("theWorld.standup.summaryStandingBy");
    }

    return {
      commodoreId,
      actorId: actor.id,
      villageId: village?.id ?? null,
      name: actor.name,
      tone: actor.tone,
      status: statusInfo.status,
      statusLabel: statusInfo.label,
      statusTone: statusInfo.tone,
      stepLabel: statusInfo.stepLabel,
      modelDisplayLabel: formattedModel?.displayLabel ?? null,
      modelRawTitle: formattedModel?.rawTitle ?? null,
      doneCount,
      inProgressCount,
      attentionCount,
      openAsksCount,
      reviewObjectives,
      summaryLine,
    };
  });

  // P0-2 통일 상태 우선순위(`decision > running > queued > error > idle`)로 정렬한다.
  entries.sort((a, b) => {
    const prioDiff = COMMODORE_STATUS_PRIORITY[b.status] - COMMODORE_STATUS_PRIORITY[a.status];
    if (prioDiff !== 0) return prioDiff;
    if (b.attentionCount !== a.attentionCount) return b.attentionCount - a.attentionCount;
    if (b.inProgressCount !== a.inProgressCount) return b.inProgressCount - a.inProgressCount;
    return a.name.localeCompare(b.name);
  });

  return entries;
}
