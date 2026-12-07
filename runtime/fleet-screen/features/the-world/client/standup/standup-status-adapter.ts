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
  WorldQuestApprovalSummary,
  WorldQuestBoardData,
  WorldQuestMissionSummary,
  WorldSnapshot,
  WorldVillageSpec,
} from "../../shared/world-types.js";
import { getWorldT } from "../i18n/index.js";

/** 권한 승인 요청을 담당 사령관 ID로 귀속시킨다(아침 점호 · 퀘스트 긴급 처리 · 전술 지도 · 탐색 허브 3종 공용). */
export function resolveApprovalCommodoreId(
  approval: Pick<WorldQuestApprovalSummary, "proposerId" | "commodoreId" | "targetId">,
): string | null {
  return approval.proposerId ?? approval.commodoreId ?? approval.targetId ?? null;
}

/** 승인 대기 요청 목록을 사령관 ID별 건수 맵으로 집계한다. */
export function countPendingApprovalsByCommodore(
  approvals?: readonly Pick<WorldQuestApprovalSummary, "proposerId" | "commodoreId" | "targetId">[] | undefined,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  if (!approvals || approvals.length === 0) return counts;
  for (const approval of approvals) {
    const cid = resolveApprovalCommodoreId(approval);
    if (!cid) continue;
    counts.set(cid, (counts.get(cid) ?? 0) + 1);
  }
  return counts;
}

function formatStandupApprovalSummary(
  approval: WorldQuestApprovalSummary,
  t: ReturnType<typeof getWorldT>,
): string {
  if (approval.type === "commodore.description") {
    if (approval.proposerName && approval.targetName) {
      return t("theWorld.approval.proposerToTarget", {
        proposer: approval.proposerName,
        target: approval.targetName,
      });
    }
    return (
      approval.targetName
      ?? approval.proposerName
      ?? approval.subjectName
      ?? t("theWorld.approval.typeCommodoreDesc")
    );
  }
  if (approval.type === "computer.use") {
    return approval.subjectName?.trim() || t("theWorld.approval.typeComputerUse");
  }
  return approval.subjectName?.trim() || approval.type || t("theWorld.approval.typeGeneric");
}

/** 사령관 액터에 귀속되지 않는 기타 권한 승인 대기 항목을 추출한다. */
export function collectUnassignedStandupApprovals(
  snapshot: Pick<WorldSnapshot, "actors">,
  questBoardData: Pick<WorldQuestBoardData, "pendingApprovals">,
): readonly WorldQuestApprovalSummary[] {
  if (questBoardData.pendingApprovals.length === 0) return [];
  const commodoreIds = new Set<string>();
  for (const actor of snapshot.actors) {
    if (actor.role === "commodore" && typeof actor.commodoreId === "string" && actor.commodoreId.length > 0) {
      commodoreIds.add(actor.commodoreId);
    }
  }
  return questBoardData.pendingApprovals.filter((approval) => {
    const ownerId = resolveApprovalCommodoreId(approval);
    return !ownerId || !commodoreIds.has(ownerId);
  });
}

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

/**
 * 더 월드 전역(상단 HUD · 우체통 배너 · 아침 점호)에서 공통으로 사용하는 단일 결재·확인 필요 집계 요약.
 *
 * - `approvalsCount`: 권한 승인 대기(`pendingApprovalsCount`) — 승인 카드·승인 드로어에서 처리.
 * - `attentionCount`: 사령관 질문(`asks`) + 목표 검토·기준 승인 대기(`reviewMissions`) — 상단 HUD `확인 필요` · 아침 점호 기준.
 * - `totalPendingDecisions`: 권한 승인 + 확인 필요 전체 합계(우체통 3D 깃발 · 퀘스트 긴급 처리 총합용).
 */
export interface WorldDecisionSummary {
  readonly approvalsCount: number;
  readonly asksCount: number;
  readonly reviewCount: number;
  readonly attentionCount: number;
  readonly totalPendingDecisions: number;
  readonly attentionCommodoreIds: ReadonlySet<string>;
}

export function summarizeWorldDecisionCounts(
  questData: Pick<WorldQuestBoardData, "asks" | "pendingApprovalsCount" | "reviewMissions">,
): WorldDecisionSummary {
  const approvalsCount = Math.max(0, questData.pendingApprovalsCount);
  const asksCount = questData.asks.length;
  const reviewCount = questData.reviewMissions.length;
  const attentionCount = asksCount + reviewCount;
  const attentionCommodoreIds = new Set<string>();
  for (const ask of questData.asks) {
    if (ask.commodoreId) attentionCommodoreIds.add(ask.commodoreId);
  }
  for (const mission of questData.reviewMissions) {
    if (mission.commodoreId) attentionCommodoreIds.add(mission.commodoreId);
  }
  return {
    approvalsCount,
    asksCount,
    reviewCount,
    attentionCount,
    totalPendingDecisions: approvalsCount + attentionCount,
    attentionCommodoreIds,
  };
}

/** 승인 대기·질문·목표 검토·오류 등 제독의 확인이 필요한 안건이 있는 사령관인지 판별한다(단순 작업 중 사령관은 제외). */
export function hasStandupAgenda(entry: StandupCommodoreEntry): boolean {
  return (
    entry.pendingApprovalsCount > 0
    || entry.attentionCount > 0
    || entry.status === "decision"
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
  readonly baseId?: number | undefined;
  readonly avatarState?: WorldActorSpec["state"] | undefined;
  readonly avatarActivity?: WorldActorSpec["activity"] | undefined;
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
  /** 점호 총 안건 수 (권한 승인 대기 + 열린 질문 + 검토/사람 턴 대기 목표) */
  readonly attentionCount: number;
  /** 이 사령관에게 귀속된 권한 승인 대기 수 */
  readonly pendingApprovalsCount: number;
  /** 이 사령관에게 귀속된 권한 승인 대기 목록 */
  readonly pendingApprovals: readonly WorldQuestApprovalSummary[];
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

  // 퀘스트 보드의 승인 대기·검토·진행 목표를 사령관별로 색인한다.
  const approvalsByCommodore = new Map<string, WorldQuestApprovalSummary[]>();
  const reviewObjectivesByCommodore = new Map<string, StandupReviewObjective[]>();
  const activeObjectivesByCommodore = new Map<string, WorldQuestMissionSummary[]>();
  const seenReviewObjKeys = new Set<string>();

  for (const approval of questBoardData.pendingApprovals) {
    const ownerId = resolveApprovalCommodoreId(approval);
    if (!ownerId) continue;
    let approvalList = approvalsByCommodore.get(ownerId);
    if (!approvalList) {
      approvalList = [];
      approvalsByCommodore.set(ownerId, approvalList);
    }
    approvalList.push(approval);
  }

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
    const pendingApprovals = approvalsByCommodore.get(commodoreId) ?? [];
    const pendingApprovalsCount = pendingApprovals.length;
    const reviewObjectives = reviewObjectivesByCommodore.get(commodoreId) ?? [];
    const activeObjectives = activeObjectivesByCommodore.get(commodoreId) ?? [];

    const doneCount = village?.completedObjectiveCount ?? 0;
    const inProgressCount = village?.activeObjectiveCount ?? activeObjectives.length;
    const attentionCount = pendingApprovalsCount + openAsksCount + reviewObjectives.length;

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
    const hasApprovalOnly =
      pendingApprovalsCount > 0 && openAsksCount === 0 && reviewObjectives.length === 0;
    const statusLabel = hasApprovalOnly
      ? t("theWorld.standup.statusApprovalPending")
      : statusInfo.label;

    const rawModel = view?.run.session?.model ?? view?.state.model ?? view?.defaults.model ?? null;
    const rawEffort = view?.run.session?.effort ?? view?.state.effort ?? view?.defaults.effort ?? null;
    const formattedModel = formatCommodoreModelLabel(rawModel, rawEffort);

    const firstApproval = pendingApprovals[0];
    const firstApprovalSummary = firstApproval ? formatStandupApprovalSummary(firstApproval, t).trim() : "";
    const firstAsk = snap.asks[0];
    const firstAskPrompt = (firstAsk?.questions[0]?.text ?? firstAsk?.reason ?? "").trim();
    const firstReviewTitle = reviewObjectives[0]?.title?.trim();
    const firstActiveTitle = activeObjectives[0]?.title?.trim();

    let summaryLine: string;
    if (firstApprovalSummary) {
      summaryLine = firstApprovalSummary;
    } else if (firstAskPrompt) {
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
      baseId: actor.baseId,
      avatarState: actor.state,
      avatarActivity: actor.activity,
      status: statusInfo.status,
      statusLabel,
      statusTone: statusInfo.tone,
      stepLabel: statusInfo.stepLabel,
      modelDisplayLabel: formattedModel?.displayLabel ?? null,
      modelRawTitle: formattedModel?.rawTitle ?? null,
      doneCount,
      inProgressCount,
      attentionCount,
      pendingApprovalsCount,
      pendingApprovals,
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
    if (b.pendingApprovalsCount !== a.pendingApprovalsCount) {
      return b.pendingApprovalsCount - a.pendingApprovalsCount;
    }
    if (b.inProgressCount !== a.inProgressCount) return b.inProgressCount - a.inProgressCount;
    return a.name.localeCompare(b.name);
  });

  return entries;
}
