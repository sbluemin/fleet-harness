import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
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
  if (approval.type === "browser.handoff") {
    return (
      approval.subjectName?.trim()
      || approval.browserTabTitle?.trim()
      || approval.browserReason?.trim()
      || t("theWorld.approval.typeBrowserHandoff")
    );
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
  readonly executionMode?: ExecutionMode | undefined;
  readonly objectiveId: string;
  readonly title: string;
  readonly progressDone: number;
  readonly progressTotal: number;
  readonly personWaiting: boolean;
}

export interface StandupCommodoreReport {
  readonly goal: string | null;
  readonly progress: string | null;
  readonly blocker: string | null;
  readonly activity: readonly string[];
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
  readonly avatarHat?: WorldActorSpec["hat"] | undefined;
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
  /** 소속 목표 중 실제 실행 중인 팀 세션이 있는지 여부 */
  readonly teamWorking?: boolean | undefined;
  /** 점호 총 안건 수 (권한 승인 대기 + 열린 질문 + 검토/사람 턴 대기 목표) */
  readonly attentionCount: number;
  /** 이 사령관에게 귀속된 권한 승인 대기 수 */
  readonly pendingApprovalsCount: number;
  /** 이 사령관에게 귀속된 권한 승인 대기 목록 */
  readonly pendingApprovals: readonly WorldQuestApprovalSummary[];
  /** 인라인 응답 가능한 열린 사령관 질문 수 */
  readonly openAsksCount: number;
  /** 인라인 응답 가능한 열린 사령관 질문 ID 목록 */
  readonly askIds: readonly string[];
  /** 검토/확인이 필요한 목표 목록 */
  readonly reviewObjectives: readonly StandupReviewObjective[];
  /** 기존 기록 기반 보고(무안건 포함, 자료 부재 시 null / 빈 배열) */
  readonly report: StandupCommodoreReport;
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

const MAX_STANDUP_ACTIVITY_ITEMS = 4;

function trimNonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formatStandupTime(ts: number | null | undefined): string | null {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return null;
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return null;
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function formatMissionActivityLine(
  mission: WorldQuestMissionSummary,
  goalTitle: string | null,
  t: ReturnType<typeof getWorldT>,
): string | null {
  const title = trimNonEmpty(mission.title);
  if (!title) return null;
  const timeLabel = formatStandupTime(mission.doneAt ?? mission.activityAt);
  let stateLabel: string;
  if (mission.status === "completed") {
    stateLabel = t("theWorld.standup.activityCompleted");
  } else if (mission.status === "review") {
    stateLabel = t("theWorld.standup.activityReview");
  } else if (mission.status === "active") {
    stateLabel = t("theWorld.standup.activityActive");
  } else if (mission.progressDone > 0 && mission.progressTotal > 0) {
    stateLabel = t("theWorld.standup.activityPaused");
  } else {
    stateLabel = t("theWorld.standup.activityRegistered");
  }
  const hasProgress =
    mission.progressTotal > 0
    && (mission.status !== "dormant" || mission.progressDone > 0);
  const statusWithProgress = hasProgress
    ? `${stateLabel} (${mission.progressDone}/${mission.progressTotal})`
    : stateLabel;
  const parts: string[] = [];
  if (timeLabel) parts.push(timeLabel);
  parts.push(statusWithProgress);
  if (title !== goalTitle) parts.push(title);
  return parts.join(" · ");
}

function indexMissionsByCommodore(
  missions: readonly WorldQuestMissionSummary[] | undefined,
): ReadonlyMap<string, readonly WorldQuestMissionSummary[]> {
  const map = new Map<string, WorldQuestMissionSummary[]>();
  for (const mission of missions ?? []) {
    if (!mission.commodoreId) continue;
    let list = map.get(mission.commodoreId);
    if (!list) {
      list = [];
      map.set(mission.commodoreId, list);
    }
    list.push(mission);
  }
  for (const list of map.values()) {
    if (list.length > 1) {
      list.sort((a, b) => (b.doneAt ?? b.activityAt) - (a.doneAt ?? a.activityAt));
    }
  }
  return map;
}

export function buildStandupEntries(params: {
  readonly snapshot: WorldSnapshot;
  readonly deps: Pick<TheWorldClientDeps, "commodore" | "formatErrorReason">;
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

  // 퀘스트 보드의 승인 대기·검토·진행·휴면·완료 목표를 사령관별로 색인한다.
  const approvalsByCommodore = new Map<string, WorldQuestApprovalSummary[]>();
  const reviewObjectivesByCommodore = new Map<string, StandupReviewObjective[]>();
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
      executionMode: mission.executionMode,
      title: mission.title,
      progressDone: mission.progressDone,
      progressTotal: mission.progressTotal,
      personWaiting: mission.personWaiting,
    });
  }

  const activeByCommodore = indexMissionsByCommodore(questBoardData.activeMissions);
  const reviewMissionsByCommodore = indexMissionsByCommodore(questBoardData.reviewMissions);
  const dormantByCommodore = indexMissionsByCommodore(questBoardData.dormantMissions);
  const completedByCommodore = indexMissionsByCommodore(questBoardData.completedMissions);

  const entries: StandupCommodoreEntry[] = commodoreActors.map((actor) => {
    const commodoreId = actor.commodoreId!;
    const village = villageByCommodoreId.get(commodoreId) ?? null;
    const snap = deps.commodore.read(commodoreId);
    const view = snap.view;
    const asks = snap.asks ?? [];
    const openAsksCount = asks.length;
    const askIds = Array.from(
      new Set(
        asks
          .map((ask) => ask.id)
          .filter((id): id is string => typeof id === "string" && id.length > 0),
      ),
    );
    const pendingApprovals = approvalsByCommodore.get(commodoreId) ?? [];
    const pendingApprovalsCount = pendingApprovals.length;
    const reviewObjectives = reviewObjectivesByCommodore.get(commodoreId) ?? [];
    const activeObjectives = activeByCommodore.get(commodoreId) ?? [];
    const reviewMissions = reviewMissionsByCommodore.get(commodoreId) ?? [];
    const dormantObjectives = dormantByCommodore.get(commodoreId) ?? [];
    const completedObjectives = completedByCommodore.get(commodoreId) ?? [];
    const stalledIds = view?.run.stalled ?? snap.stalled ?? [];

    const doneCount = village?.completedObjectiveCount ?? completedObjectives.length;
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
        isRetrying: actor.isRetrying,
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
    const firstAsk = asks[0];
    const firstAskPrompt = (firstAsk?.questions[0]?.text ?? firstAsk?.reason ?? "").trim();
    const firstReviewTitle = trimNonEmpty(reviewObjectives[0]?.title);
    const firstActiveTitle = trimNonEmpty(activeObjectives[0]?.title);
    const firstDormantTitle = trimNonEmpty(dormantObjectives[0]?.title);

    // 기존 기록 기반 보고(무안건 포함, 기록이 없으면 null / 빈 배열)
    const goal =
      firstActiveTitle
      ?? firstReviewTitle
      ?? firstDormantTitle
      ?? trimNonEmpty(actor.objectiveTitle)
      ?? null;

    const primaryMission =
      activeObjectives[0]
      ?? reviewMissions[0]
      ?? (dormantObjectives[0] && dormantObjectives[0].progressDone > 0 ? dormantObjectives[0] : null);
    const ratioLabel =
      primaryMission && primaryMission.progressTotal > 0
        ? t("theWorld.standup.reportProgressRatio", {
          done: primaryMission.progressDone,
          total: primaryMission.progressTotal,
        })
        : null;
    const liveWork =
      trimNonEmpty(actor.workTicker?.label)
      ?? (statusInfo.status === "running" ? trimNonEmpty(statusInfo.stepLabel) : null);
    const latestCompletedTitle = trimNonEmpty(completedObjectives[0]?.title);
    let progress: string | null = null;
    if (ratioLabel && liveWork) {
      progress = `${ratioLabel} · ${liveWork}`;
    } else if (ratioLabel) {
      progress = ratioLabel;
    } else if (liveWork) {
      progress = liveWork;
    } else if (latestCompletedTitle) {
      progress = t("theWorld.standup.reportCompleted", { title: latestCompletedTitle });
    } else if (doneCount > 0) {
      progress = t("theWorld.standup.summaryDoneOnly", { count: doneCount });
    }

    // 개별 안건 카드(승인·질문·검토)가 이미 표시하는 내용은 중복하지 않고 오류·정체 등 독립 막힘만 유지
    let blocker: string | null = null;
    if (view?.run.phase === "error" || view?.run.phase === "retrying" || view?.run.failedMessage) {
      const rawCode = trimNonEmpty(view.run.reason) ?? trimNonEmpty(view.run.failedMessage?.code);
      blocker = (rawCode ? trimNonEmpty(deps.formatErrorReason?.(rawCode) ?? rawCode) : null) ?? statusLabel;
    } else if (statusInfo.status === "error") {
      blocker = statusLabel;
    } else if (stalledIds.length > 0) {
      const stalledId = stalledIds[0]!;
      const stalledTitle = trimNonEmpty(
        [...activeObjectives, ...reviewMissions, ...dormantObjectives].find(
          (m) => m.objectiveId === stalledId || m.id === stalledId,
        )?.title,
      );
      blocker = stalledTitle
        ? t("theWorld.standup.reportStalledTitle", { title: stalledTitle })
        : t("theWorld.standup.reportStalledCount", { count: stalledIds.length });
    }

    const activity: string[] = [];
    const seenActivity = new Set<string>();
    const pushActivity = (raw: string | null | undefined) => {
      if (activity.length >= MAX_STANDUP_ACTIVITY_ITEMS) return;
      const text = trimNonEmpty(raw);
      if (!text || seenActivity.has(text)) return;
      seenActivity.add(text);
      activity.push(text);
    };
    pushActivity(liveWork);
    const recentMissions = [
      ...activeObjectives,
      ...reviewMissions,
      ...dormantObjectives,
      ...completedObjectives,
    ].sort((a, b) => (b.doneAt ?? b.activityAt) - (a.doneAt ?? a.activityAt));
    const seenMissionIds = new Set<string>();
    for (const mission of recentMissions) {
      if (activity.length >= MAX_STANDUP_ACTIVITY_ITEMS) break;
      const key = mission.objectiveId ?? mission.id;
      if (seenMissionIds.has(key)) continue;
      seenMissionIds.add(key);
      pushActivity(formatMissionActivityLine(mission, goal, t));
    }

    const report: StandupCommodoreReport = {
      goal,
      progress,
      blocker,
      activity,
    };

    let summaryLine: string;
    if (firstApprovalSummary) {
      summaryLine = firstApprovalSummary;
    } else if (firstAskPrompt) {
      summaryLine = firstAskPrompt;
    } else if (firstReviewTitle) {
      summaryLine = firstReviewTitle;
    } else if (firstActiveTitle) {
      summaryLine = firstActiveTitle;
    } else if (report.progress) {
      summaryLine = report.progress;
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
      avatarHat: actor.hat,
      status: statusInfo.status,
      statusLabel,
      statusTone: statusInfo.tone,
      stepLabel: statusInfo.stepLabel,
      modelDisplayLabel: formattedModel?.displayLabel ?? null,
      modelRawTitle: formattedModel?.rawTitle ?? null,
      doneCount,
      inProgressCount,
      teamWorking: village?.teamWorking === true,
      attentionCount,
      pendingApprovalsCount,
      pendingApprovals,
      openAsksCount,
      askIds,
      reviewObjectives,
      report,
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
