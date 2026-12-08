import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useEffect, useMemo, useRef, useState } from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import type {
  WorldActorSpec,
  WorldCampaignDraftSeed,
  WorldDistrictSpec,
  WorldQuestApprovalSummary,
  WorldQuestBoardData,
  WorldQuestBoardTab,
  WorldQuestMissionSummary,
  WorldSnapshot,
  WorldTrophyHallSection,
  WorldVillageSpec,
} from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import { resolveApprovalCommodoreId } from "../standup/standup-status-adapter.js";
import { suspendTheWorld } from "../world-store.js";
import { useApprovalClock, WorldApprovalItem } from "./world-approval-card.js";
import { WorldCampaignBoard } from "./world-campaign-board.js";
import { WorldIcon, type WorldIconName, type WorldIconTone } from "./world-icons.js";
import { WorldRoutineHubContent } from "./world-routine-board.js";
import { WorldTrophyHall } from "./world-trophy-hall.js";

type QuestBoardTab = WorldQuestBoardTab;
type UrgentFilterType = "all" | "approvals" | "asks" | "reviews";

function resolveApprovalCommodoreName(
  approval: WorldQuestApprovalSummary,
  actorByCommodoreId: ReadonlyMap<string, WorldActorSpec>,
): string | null {
  const id = resolveApprovalCommodoreId(approval);
  const actor = id ? actorByCommodoreId.get(id) : undefined;
  return approval.proposerName ?? actor?.name ?? approval.targetName ?? approval.subjectName ?? null;
}

export interface WorldQuestBoardModalProps {
  readonly data: WorldQuestBoardData;
  readonly actors: readonly WorldActorSpec[];
  readonly villages?: readonly WorldVillageSpec[] | undefined;
  readonly snapshot?: WorldSnapshot | undefined;
  readonly deps: TheWorldClientDeps;
  readonly onClose: () => void;
  readonly onVisitCommodore: (actorId: string, objectiveId?: string | null) => void;
  readonly onOpenDialogue: (actorId: string) => void;
  readonly onInspectObjective: (commodoreActorId: string, objectiveId: string) => void;
  readonly onWarpToVillage?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onWarpToWindmill?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onWarpToDistrict?: ((district: WorldDistrictSpec, village: WorldVillageSpec) => void) | undefined;
  readonly onOpenWarRoom?: (() => void) | undefined;
  readonly onOpenMailbox?: (() => void) | undefined;
  readonly onOpenGazette?: (() => void) | undefined;
  readonly onOpenAttention?: (() => void) | undefined;
  readonly onOpenApprovals?: (() => void) | undefined;
  readonly standupAgendaCount?: number | undefined;
  readonly initialTab?: WorldQuestBoardTab | null | undefined;
  readonly initialCommodoreId?: string | null | undefined;
  readonly initialSection?: WorldTrophyHallSection | null | undefined;
  readonly initialCampaignId?: string | null | undefined;
  readonly campaignCount?: number | undefined;
  readonly starlightArcsEnabled?: boolean | undefined;
  readonly onToggleStarlightArcs?: (() => void) | undefined;
  readonly onOpenCampaignComposer?: ((options?: {
    readonly seed?: WorldCampaignDraftSeed | null;
    readonly draftId?: string | null;
  }) => void) | undefined;
}

/**
 * 다크 크리스탈 스타일 「제독 퀘스트 게시판」 모달 (`React.memo`).
 *
 * 중앙 광장의 3D 길드 게시판 또는 우측 상단 HUD 버튼으로 열리며,
 * 사령관 질문(`renderCommodoreAsks` 인라인 즉시 응답) · 권한 승인 대기 · 진행/검토/완료 작전을 한곳에서 관리한다.
 */
const EMPTY_CMD_BOARD = {
  totalOpen: 0,
  fresh: 0,
  active: 0,
  review: 0,
  done: 0,
  overdue: 0,
} as const;

function useFallbackCommandBoardCounts() {
  return EMPTY_CMD_BOARD;
}

export const WorldQuestBoardModal = memo(function WorldQuestBoardModal({
  data,
  actors,
  villages,
  snapshot,
  deps,
  onClose,
  onVisitCommodore,
  onOpenDialogue,
  onInspectObjective,
  onWarpToVillage,
  onWarpToWindmill,
  onOpenWarRoom,
  onOpenMailbox,
  onOpenGazette,
  onOpenAttention,
  onOpenApprovals,
  standupAgendaCount,
  initialTab,
  initialCommodoreId,
  initialSection,
  initialCampaignId,
  campaignCount = 0,
  starlightArcsEnabled = true,
  onToggleStarlightArcs,
  onOpenCampaignComposer,
}: WorldQuestBoardModalProps) {
  const t = getWorldT(deps.commodore.language());
  const readCmdCounts = deps.useWorldCommandBoardCounts ?? useFallbackCommandBoardCounts;
  const cmdBoardCounts = readCmdCounts();
  const fallbackStandupCount = useMemo(() => {
    const commodoreIds = new Set<string>();
    for (const approval of data.pendingApprovals) {
      const ownerId = resolveApprovalCommodoreId(approval);
      if (ownerId) commodoreIds.add(ownerId);
    }
    for (const ask of data.asks) {
      if (ask.commodoreId) commodoreIds.add(ask.commodoreId);
    }
    for (const mission of data.reviewMissions) {
      if (mission.commodoreId) commodoreIds.add(mission.commodoreId);
    }
    return commodoreIds.size;
  }, [data.asks, data.pendingApprovals, data.reviewMissions]);
  const effectiveStandupCount = standupAgendaCount !== undefined
    ? Math.max(0, standupAgendaCount)
    : fallbackStandupCount;
  const dormantMissions = useMemo(
    () => data.dormantMissions ?? data.activeMissions.filter((m) => m.status === "dormant"),
    [data.activeMissions, data.dormantMissions],
  );
  const runningMissions = useMemo(
    () => (data.dormantMissions ? data.activeMissions : data.activeMissions.filter((m) => m.status !== "dormant")),
    [data.activeMissions, data.dormantMissions],
  );
  const totalOpenOpsCount = runningMissions.length + dormantMissions.length;
  const trophyBadgeCount = Math.max(
    data.completedMissions.length,
    data.trophyHall?.totalCompletedCount ?? 0,
  );
  const [tab, setTab] = useState<QuestBoardTab>(
    () => initialTab ?? (data.totalUrgentCount > 0 ? "urgent" : "active"),
  );
  const [activeTrophyCampaignId, setActiveTrophyCampaignId] = useState<string | null>(
    () => initialCampaignId ?? null,
  );
  useEffect(() => {
    if (initialTab) {
      setTab(initialTab);
    }
  }, [initialTab, initialCommodoreId, initialSection, initialCampaignId]);
  useEffect(() => {
    setActiveTrophyCampaignId(initialCampaignId ?? null);
  }, [initialCampaignId]);
  const [urgentTypeFilter, setUrgentTypeFilter] = useState<UrgentFilterType>("all");
  const [urgentCommodoreId, setUrgentCommodoreId] = useState<string | null>(null);
  const hasExpiringApproval = tab === "urgent" && data.pendingApprovals.some((item) => item.expiresAt !== undefined);
  const approvalNow = useApprovalClock(hasExpiringApproval);

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);

  usePopupDismiss({
    open: true,
    surfaceRef: panelRef,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "outside") {
        if (event?.target === backdropRef.current) onClose();
        return;
      }
      if (reason === "escape") {
        const target = event?.target instanceof HTMLElement ? event.target : null;
        if (
          target
          && panelRef.current?.contains(target)
          && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
        ) {
          target.blur();
          return;
        }
      }
      onClose();
    },
  });

  const commodoreActorById = useMemo(() => {
    const map = new Map<string, WorldActorSpec>();
    for (const actor of actors) {
      if (actor.role === "commodore" && actor.commodoreId) {
        map.set(actor.commodoreId, actor);
      }
    }
    return map;
  }, [actors]);

  // 긴급 처리 사령관별 집계(승인·질문·검토) — 유형·사령관 필터 칩 및 건수 산출용
  const urgentCommodores = useMemo(() => {
    const map = new Map<string, {
      id: string;
      name: string;
      tone: WorldActorSpec["tone"] | null;
      actor: WorldActorSpec | null;
      approvals: number;
      asks: number;
      reviews: number;
      total: number;
    }>();
    const ensure = (id: string, fallbackName: string, fallbackTone: WorldActorSpec["tone"] | null) => {
      const existing = map.get(id);
      if (existing) return existing;
      const actor = commodoreActorById.get(id) ?? null;
      const entry = {
        id,
        name: actor?.name || fallbackName || id.slice(0, 8),
        tone: actor?.tone ?? fallbackTone,
        actor,
        approvals: 0,
        asks: 0,
        reviews: 0,
        total: 0,
      };
      map.set(id, entry);
      return entry;
    };
    for (const approval of data.pendingApprovals) {
      const id = resolveApprovalCommodoreId(approval);
      if (!id) continue;
      const entry = ensure(
        id,
        resolveApprovalCommodoreName(approval, commodoreActorById) ?? id.slice(0, 8),
        null,
      );
      entry.approvals += 1;
      entry.total += 1;
    }
    for (const ask of data.asks) {
      if (!ask.commodoreId) continue;
      const entry = ensure(ask.commodoreId, ask.commodoreName, ask.commodoreTone);
      entry.asks += 1;
      entry.total += 1;
    }
    for (const mission of data.reviewMissions) {
      if (!mission.commodoreId) continue;
      const entry = ensure(mission.commodoreId, mission.commodoreName, mission.commodoreTone);
      entry.reviews += 1;
      entry.total += 1;
    }
    return [...map.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  }, [commodoreActorById, data.asks, data.pendingApprovals, data.reviewMissions]);

  const effectiveUrgentCommodoreId = useMemo(
    () => (
      urgentCommodoreId && urgentCommodores.some((entry) => entry.id === urgentCommodoreId)
        ? urgentCommodoreId
        : null
    ),
    [urgentCommodoreId, urgentCommodores],
  );

  // 질문이 있는 사령관 목록(중복 제거) — 인라인 `renderCommodoreAsks` 렌더링용
  const askCommodores = useMemo(() => {
    const seen = new Set<string>();
    const list: {
      readonly commodoreId: string;
      readonly actorId: string;
      readonly name: string;
      readonly actor: WorldActorSpec | null;
      readonly count: number;
    }[] = [];
    for (const ask of data.asks) {
      if (seen.has(ask.commodoreId)) continue;
      seen.add(ask.commodoreId);
      const actor = actors.find((a) => a.id === ask.commodoreActorId) ?? null;
      const count = data.asks.filter((item) => item.commodoreId === ask.commodoreId).length;
      list.push({
        commodoreId: ask.commodoreId,
        actorId: ask.commodoreActorId,
        name: ask.commodoreName,
        actor,
        count,
      });
    }
    return list;
  }, [actors, data.asks]);

  const scopedApprovals = useMemo(
    () => (
      effectiveUrgentCommodoreId
        ? data.pendingApprovals.filter((item) => resolveApprovalCommodoreId(item) === effectiveUrgentCommodoreId)
        : data.pendingApprovals
    ),
    [data.pendingApprovals, effectiveUrgentCommodoreId],
  );
  const scopedApprovalsCount = effectiveUrgentCommodoreId
    ? scopedApprovals.length
    : Math.max(data.pendingApprovalsCount, data.pendingApprovals.length);

  const scopedAskCommodores = useMemo(
    () => (
      effectiveUrgentCommodoreId
        ? askCommodores.filter((entry) => entry.commodoreId === effectiveUrgentCommodoreId)
        : askCommodores
    ),
    [askCommodores, effectiveUrgentCommodoreId],
  );
  const scopedAsksCount = useMemo(
    () => scopedAskCommodores.reduce((sum, entry) => sum + entry.count, 0),
    [scopedAskCommodores],
  );

  const scopedReviewMissions = useMemo(
    () => (
      effectiveUrgentCommodoreId
        ? data.reviewMissions.filter((mission) => mission.commodoreId === effectiveUrgentCommodoreId)
        : data.reviewMissions
    ),
    [data.reviewMissions, effectiveUrgentCommodoreId],
  );
  const scopedUrgentTotal = scopedApprovalsCount + scopedAsksCount + scopedReviewMissions.length;

  const urgentTypeChips: readonly {
    readonly id: UrgentFilterType;
    readonly label: string;
    readonly count: number;
  }[] = [
    { id: "all", label: t("theWorld.questBoard.urgentFilterAll"), count: scopedUrgentTotal },
    { id: "approvals", label: t("theWorld.questBoard.urgentFilterApprovals"), count: scopedApprovalsCount },
    { id: "asks", label: t("theWorld.questBoard.urgentFilterAsks"), count: scopedAsksCount },
    { id: "reviews", label: t("theWorld.questBoard.urgentFilterReviews"), count: scopedReviewMissions.length },
  ];

  const allCommodoresCountForType = urgentTypeFilter === "approvals"
    ? Math.max(data.pendingApprovalsCount, data.pendingApprovals.length)
    : urgentTypeFilter === "asks"
      ? data.asks.length
      : urgentTypeFilter === "reviews"
        ? data.reviewMissions.length
        : data.totalUrgentCount;

  const showApprovalsSection = (urgentTypeFilter === "all" || urgentTypeFilter === "approvals") && scopedApprovalsCount > 0;
  const showAsksSection = (urgentTypeFilter === "all" || urgentTypeFilter === "asks") && scopedAskCommodores.length > 0;
  const showReviewsSection = (urgentTypeFilter === "all" || urgentTypeFilter === "reviews") && scopedReviewMissions.length > 0;
  const hasVisibleUrgentItems = showApprovalsSection || showAsksSection || showReviewsSection;

  const tabs: readonly {
    readonly id: QuestBoardTab;
    readonly label: string;
    readonly icon: WorldIconName;
    readonly tone: WorldIconTone;
    readonly count: number;
    readonly urgent?: boolean;
  }[] = [
    {
      id: "active",
      label: t("theWorld.questBoard.tabActive"),
      icon: "questMap",
      tone: "cerulean",
      count: totalOpenOpsCount,
    },
    ...(onOpenCampaignComposer && onToggleStarlightArcs
      ? [
          {
            id: "campaigns" as const,
            label: t("theWorld.questBoard.tabCampaigns"),
            icon: "crew" as const,
            tone: "indigo" as const,
            count: campaignCount,
          },
        ]
      : []),
    {
      id: "completed",
      label: t("theWorld.questBoard.tabCompleted"),
      icon: "trophy",
      tone: "moss",
      count: trophyBadgeCount,
    },
    {
      id: "urgent",
      label: t("theWorld.questBoard.tabUrgent"),
      icon: "bell",
      tone: "amber",
      count: data.totalUrgentCount,
      urgent: data.totalUrgentCount > 0,
    },
    ...(snapshot
      ? [
          {
            id: "routines" as const,
            label: t("theWorld.questBoard.tabRoutines"),
            icon: "windmill" as const,
            tone: "amber" as const,
            count: (snapshot.routines ?? []).length,
            urgent: (snapshot.routines ?? []).some((r) => r.needsAttention),
          },
        ]
      : []),
  ];

  const renderMissionCard = (mission: WorldQuestMissionSummary, kind: "review" | "active" | "dormant" | "completed") => {
    const pct = mission.progressTotal > 0
      ? Math.round((mission.progressDone / mission.progressTotal) * 100)
      : kind === "completed" ? 100 : 0;
    const statusBadge = kind === "active"
      ? t("theWorld.questBoard.statusRunning")
      : kind === "dormant"
        ? t("theWorld.questBoard.statusDormant")
        : null;
    return (
      <article
        key={mission.id}
        className={`the-world-qb-card is-${kind}`}
        data-tone={mission.commodoreTone}
      >
        <div className="the-world-qb-card-main">
          <div className="the-world-qb-card-title-row">
            <span className="the-world-tone-dot" data-tone={mission.commodoreTone} />
            <span className="the-world-qb-card-title">{mission.title}</span>
            {statusBadge ? (
              <span className={`the-world-qb-status-badge is-${kind}`}>
                {statusBadge}
              </span>
            ) : null}
          </div>
          <div className="the-world-qb-card-meta">
            <span>{mission.commodoreName}</span>
            {mission.progressTotal > 0 ? (
              <span className="the-world-qb-progress-pill">
                {mission.progressDone}/{mission.progressTotal} ({pct}%)
              </span>
            ) : null}
          </div>
        </div>
        <div className="the-world-qb-card-actions">
          {mission.commodoreActorId ? (
            <button
              type="button"
              className="the-world-btn"
              aria-label={t("theWorld.questBoard.visitAria", { name: mission.commodoreName })}
              onClick={() => onVisitCommodore(mission.commodoreActorId!, mission.objectiveId)}
            >
              <WorldIcon name="approach" size={13} tone="cerulean" />
              <span>{t("theWorld.questBoard.visitCommodore")}</span>
            </button>
          ) : null}
          {mission.commodoreActorId && mission.objectiveId ? (
            <button
              type="button"
              className="the-world-btn is-active"
              aria-label={t("theWorld.questBoard.inspectAria", { title: mission.title })}
              onClick={() => onInspectObjective(mission.commodoreActorId!, mission.objectiveId!)}
            >
              <WorldIcon name="inspect" size={13} tone="amber" />
              <span>{t("theWorld.questBoard.openMission")}</span>
            </button>
          ) : null}
          {mission.commodoreId && mission.objectiveId ? (
            <button
              type="button"
              className="the-world-btn is-icon-only"
              aria-label={t("theWorld.questBoard.openInConsoleAria", { title: mission.title })}
              title={t("theWorld.drawer.openInConsole")}
              onClick={() => {
                playDistrictSelect();
                deps.openObjectiveInConsole(mission.commodoreId!, mission.objectiveId!);
                suspendTheWorld();
              }}
            >
              <WorldIcon name="portalExit" size={13} tone="cerulean" />
            </button>
          ) : null}
        </div>
      </article>
    );
  };

  return (
    <div
      ref={backdropRef}
      className="the-world-panel-backdrop"
      onPointerDown={(e) => {
        e.stopPropagation();
      }}
      onWheel={(e) => e.stopPropagation()}
    >
      <section
        ref={panelRef}
        className="the-world-panel the-world-quest-board"
        role="dialog"
        aria-modal="true"
        aria-label={t("theWorld.questBoard.aria")}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="the-world-crest" aria-hidden="true" />

        <header className="the-world-panel-head">
          <div className="the-world-dialogue-speaker">
            <div className="the-world-qb-emblem" aria-hidden="true">
              <WorldIcon name="questBoard" size={22} tone="amber" />
            </div>
            <div className="the-world-dialogue-meta">
              <div className="the-world-dialogue-name-row">
                <h2 className="the-world-dialogue-name">{t("theWorld.questBoard.title")}</h2>
                {data.totalUrgentCount > 0 ? (
                  <span className="the-world-dialogue-badge is-attention">
                    {t("theWorld.noticeBoard.urgentBadge", { count: data.totalUrgentCount })}
                  </span>
                ) : null}
              </div>
              <div className="the-world-dialogue-sub">{t("theWorld.questBoard.subtitleOps")}</div>
            </div>
          </div>

          <div className="the-world-dialogue-controls">
            {effectiveStandupCount > 0 && onOpenAttention ? (
              <button
                type="button"
                className="the-world-btn is-attention"
                aria-label={t("theWorld.questBoard.openStandupAria", { count: effectiveStandupCount })}
                onMouseEnter={() => playDistrictHover()}
                onClick={() => {
                  playDistrictSelect();
                  onClose();
                  onOpenAttention();
                }}
              >
                <WorldIcon name="bell" size={13} tone="amber" />
                <span>{t("theWorld.questBoard.openStandupBtn")}</span>
                <span className="the-world-hud-badge">{effectiveStandupCount}</span>
              </button>
            ) : null}
            {onOpenGazette ? (
              <button
                type="button"
                className="the-world-btn"
                aria-label={t("theWorld.questBoard.openGazetteAria")}
                onMouseEnter={() => playDistrictHover()}
                onClick={() => {
                  playDistrictSelect();
                  onClose();
                  onOpenGazette();
                }}
              >
                <WorldIcon name="gazette" size={13} tone="amber" />
                <span>{t("theWorld.questBoard.openGazetteBtn")}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="the-world-chat-icon-btn"
              aria-label={t("theWorld.questBoard.closeAria")}
              onClick={onClose}
            >
              <WorldIcon name="close" size={15} />
            </button>
          </div>
        </header>

        <div className="the-world-qb-sync-bar">
          <div className="the-world-qb-sync-stats">
            <WorldIcon name="warRoom" size={13} tone="cerulean" />
            <span className="the-world-qb-sync-label">{t("theWorld.questBoard.commandBoardSyncLabel")}</span>
            <span className="the-world-qb-sync-chip">
              {t("theWorld.questBoard.commandBoardOpen", { count: cmdBoardCounts.totalOpen })}
            </span>
            {cmdBoardCounts.review > 0 ? (
              <span className="the-world-qb-sync-chip is-review">
                {t("theWorld.questBoard.commandBoardReview", { count: cmdBoardCounts.review })}
              </span>
            ) : null}
            {cmdBoardCounts.overdue > 0 ? (
              <span className="the-world-qb-sync-chip is-overdue">
                {t("theWorld.questBoard.commandBoardOverdue", { count: cmdBoardCounts.overdue })}
              </span>
            ) : null}
          </div>
        </div>

        <div className="the-world-panel-tabs" role="tablist" aria-label={t("theWorld.questBoard.tabsAria")}>
          {tabs.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`world-quest-tab-${item.id}`}
                className={`the-world-panel-tab${active ? " is-active" : ""}`}
                onClick={() => setTab(item.id)}
              >
                <WorldIcon name={item.icon} size={14} tone={active ? "inherit" : item.tone} />
                <span>{item.label}</span>
                <span className={`the-world-qb-tab-count${item.urgent ? " is-urgent" : ""}`}>
                  {item.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="the-world-panel-body the-world-qb-body">
          {tab === "urgent" ? (
            data.totalUrgentCount === 0 ? (
              <div className="the-world-qb-empty">
                <WorldIcon name="trophy" size={24} tone="moss" />
                <span>{t("theWorld.questBoard.urgentEmpty")}</span>
                {(onOpenGazette || onOpenWarRoom || onOpenMailbox) ? (
                  <div className="the-world-empty-actions">
                    {onOpenGazette ? (
                      <button
                        type="button"
                        className="the-world-btn is-active"
                        onClick={() => {
                          playDistrictSelect();
                          onClose();
                          onOpenGazette();
                        }}
                      >
                        <WorldIcon name="gazette" size={13} tone="amber" />
                        <span>{t("theWorld.questBoard.openGazetteBtn")}</span>
                      </button>
                    ) : null}
                    {onOpenWarRoom ? (
                      <button
                        type="button"
                        className="the-world-btn"
                        onClick={() => {
                          playDistrictSelect();
                          onClose();
                          onOpenWarRoom();
                        }}
                      >
                        <WorldIcon name="warRoom" size={13} tone="teal" />
                        <span>{t("theWorld.questBoard.emptyActionWarRoom")}</span>
                      </button>
                    ) : null}
                    {onOpenMailbox ? (
                      <button
                        type="button"
                        className="the-world-btn"
                        onClick={() => {
                          playDistrictSelect();
                          onClose();
                          onOpenMailbox();
                        }}
                      >
                        <WorldIcon name="mail" size={13} tone="amber" />
                        <span>{t("theWorld.questBoard.emptyActionMailbox")}</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : (
              <>
                <div className="the-world-qb-urgent-filters" data-testid="world-quest-urgent-filters">
                  <div className="the-world-qb-filter-row" role="group" aria-label={t("theWorld.questBoard.urgentFilterTypeAria")}>
                    <span className="the-world-qb-filter-row-label">
                      {t("theWorld.questBoard.urgentFilterTypeLabel")}
                    </span>
                    <div className="the-world-qb-filter-chips">
                      {urgentTypeChips.map((chip) => {
                        const active = urgentTypeFilter === chip.id;
                        return (
                          <button
                            key={chip.id}
                            type="button"
                            className={`the-world-qb-filter-chip${active ? " is-active" : ""}${chip.count === 0 ? " is-zero" : ""}`}
                            aria-pressed={active}
                            data-testid={`world-quest-filter-type-${chip.id}`}
                            onMouseEnter={() => playDistrictHover()}
                            onClick={() => {
                              playDistrictSelect();
                              setUrgentTypeFilter(chip.id);
                            }}
                          >
                            <span>{chip.label}</span>
                            <span className="the-world-qb-filter-count">{chip.count}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {urgentCommodores.length > 0 ? (
                    <div className="the-world-qb-filter-row" role="group" aria-label={t("theWorld.questBoard.urgentFilterCommodoreAria")}>
                      <span className="the-world-qb-filter-row-label">
                        {t("theWorld.questBoard.urgentFilterCommodoreLabel")}
                      </span>
                      <div className="the-world-qb-filter-chips">
                        <button
                          type="button"
                          className={`the-world-qb-filter-chip${effectiveUrgentCommodoreId === null ? " is-active" : ""}`}
                          aria-pressed={effectiveUrgentCommodoreId === null}
                          data-testid="world-quest-filter-commodore-all"
                          onMouseEnter={() => playDistrictHover()}
                          onClick={() => {
                            playDistrictSelect();
                            setUrgentCommodoreId(null);
                          }}
                        >
                          <span>{t("theWorld.questBoard.urgentFilterAllCommodores")}</span>
                          <span className="the-world-qb-filter-count">{allCommodoresCountForType}</span>
                        </button>
                        {urgentCommodores.map((entry) => {
                          const active = effectiveUrgentCommodoreId === entry.id;
                          const count = urgentTypeFilter === "approvals"
                            ? entry.approvals
                            : urgentTypeFilter === "asks"
                              ? entry.asks
                              : urgentTypeFilter === "reviews"
                                ? entry.reviews
                                : entry.total;
                          return (
                            <button
                              key={entry.id}
                              type="button"
                              className={`the-world-qb-filter-chip${active ? " is-active" : ""}${count === 0 ? " is-zero" : ""}`}
                              aria-pressed={active}
                              data-testid={`world-quest-filter-commodore-${entry.id}`}
                              onMouseEnter={() => playDistrictHover()}
                              onClick={() => {
                                playDistrictSelect();
                                setUrgentCommodoreId(active ? null : entry.id);
                              }}
                            >
                              {entry.actor ? (
                                <MongleAvatar
                                  base={entry.actor.baseId}
                                  tone={entry.actor.tone}
                                  role={entry.actor.role}
                                  state={entry.actor.state}
                                  activity={entry.actor.activity}
                                  size={15}
                                  label={entry.name}
                                  hideBadge
                                  placement="transcript"
                                  decorative
                                />
                              ) : entry.tone ? (
                                <span className="the-world-tone-dot" data-tone={entry.tone} aria-hidden="true" />
                              ) : null}
                              <span>{entry.name}</span>
                              <span className="the-world-qb-filter-count">{count}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>

                {!hasVisibleUrgentItems ? (
                  <div className="the-world-qb-empty" data-testid="world-quest-urgent-filtered-empty">
                    <WorldIcon name="trophy" size={22} tone="moss" />
                    <span>{t("theWorld.questBoard.urgentFilterEmpty")}</span>
                    <div className="the-world-empty-actions">
                      <button
                        type="button"
                        className="the-world-btn is-active"
                        data-testid="world-quest-filter-reset"
                        onClick={() => {
                          playDistrictSelect();
                          setUrgentTypeFilter("all");
                          setUrgentCommodoreId(null);
                        }}
                      >
                        <span>{t("theWorld.questBoard.urgentFilterReset")}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    {showApprovalsSection ? (
                      <div className="the-world-qb-section" data-testid="world-quest-urgent-approvals">
                        <h3 className="the-world-qb-section-title">
                          <WorldIcon name="warning" size={13} tone="warn" />
                          <span>{t("theWorld.questBoard.approvalsHeading")}</span>
                          <span className="the-world-qb-section-count">{scopedApprovalsCount}</span>
                        </h3>
                        {scopedApprovals.length > 0 ? (
                          <div className="the-world-qb-stack">
                            {scopedApprovals.map((approval) => (
                              <article
                                key={approval.id}
                                className="the-world-qb-approval-item"
                                data-testid={`world-quest-approval-item-${approval.id}`}
                              >
                                <WorldApprovalItem
                                  approval={approval}
                                  deps={deps}
                                  now={approvalNow}
                                  onFocusActor={
                                    approval.actorId
                                      ? (actorId) => onVisitCommodore(actorId, approval.objectiveId)
                                      : undefined
                                  }
                                  allowTestId={`world-quest-approval-allow-${approval.id}`}
                                  denyTestId={`world-quest-approval-deny-${approval.id}`}
                                  focusTestId={`world-quest-approval-focus-${approval.id}`}
                                />
                              </article>
                            ))}
                          </div>
                        ) : (
                          <div className="the-world-qb-approval-banner">
                            <span>
                              {t("theWorld.questBoard.approvalsDesc", { count: scopedApprovalsCount })}
                            </span>
                            <button
                              type="button"
                              className="the-world-btn is-attention"
                              data-testid="world-quest-board-open-approvals"
                              onClick={() => {
                                playDistrictSelect();
                                onClose();
                                if (onOpenApprovals) onOpenApprovals();
                                else if (onOpenAttention) onOpenAttention();
                              }}
                            >
                              <WorldIcon name="bell" size={13} tone="amber" />
                              <span>{t("theWorld.questBoard.openApprovals")}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    ) : null}

                    {showAsksSection ? (
                      <div className="the-world-qb-section" data-testid="world-quest-urgent-asks">
                        <h3 className="the-world-qb-section-title">
                          <WorldIcon name="question" size={13} tone="amber" />
                          <span>{t("theWorld.questBoard.asksHeading")}</span>
                          <span className="the-world-qb-section-count">{scopedAsksCount}</span>
                        </h3>
                        <div className="the-world-qb-stack">
                          {scopedAskCommodores.map((entry) => (
                            <div key={entry.commodoreId} className="the-world-qb-ask-group">
                              <div className="the-world-qb-ask-head">
                                <div className="the-world-qb-ask-owner">
                                  {entry.actor ? (
                                    <MongleAvatar
                                      base={entry.actor.baseId}
                                      tone={entry.actor.tone}
                                      role={entry.actor.role}
                                      state={entry.actor.state}
                                      activity={entry.actor.activity}
                                      size={22}
                                      label={entry.name}
                                      decorative
                                    />
                                  ) : null}
                                  <span className="the-world-qb-ask-name">{entry.name}</span>
                                  <span className="the-world-qb-tab-count is-urgent">{entry.count}</span>
                                </div>
                                <div className="the-world-qb-card-actions">
                                  <button
                                    type="button"
                                    className="the-world-btn"
                                    aria-label={t("theWorld.questBoard.visitAria", { name: entry.name })}
                                    onClick={() => onVisitCommodore(entry.actorId)}
                                  >
                                    <WorldIcon name="approach" size={12} tone="cerulean" />
                                    <span>{t("theWorld.questBoard.visitCommodore")}</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="the-world-btn"
                                    onClick={() => onOpenDialogue(entry.actorId)}
                                  >
                                    <WorldIcon name="chat" size={12} tone="amber" />
                                    <span>{t("theWorld.questBoard.openDialogue")}</span>
                                  </button>
                                </div>
                              </div>
                              <div className="the-world-qb-ask-inline">
                                {deps.renderCommodoreAsks(entry.commodoreId)}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {showReviewsSection ? (
                      <div className="the-world-qb-section" data-testid="world-quest-urgent-reviews">
                        <h3 className="the-world-qb-section-title">
                          <WorldIcon name="inspect" size={13} tone="cerulean" />
                          <span>{t("theWorld.questBoard.reviewHeading")}</span>
                          <span className="the-world-qb-section-count">{scopedReviewMissions.length}</span>
                        </h3>
                        <div className="the-world-qb-stack">
                          {scopedReviewMissions.map((m) => renderMissionCard(m, "review"))}
                        </div>
                      </div>
                    ) : null}
                  </>
                )}
              </>
            )
          ) : tab === "campaigns" && onOpenCampaignComposer && onToggleStarlightArcs ? (
            <WorldCampaignBoard
              questData={data}
              actors={actors}
              deps={deps}
              starlightArcsEnabled={starlightArcsEnabled}
              onToggleStarlightArcs={onToggleStarlightArcs}
              onOpenComposer={onOpenCampaignComposer}
              onVisitCommodore={onVisitCommodore}
              onInspectObjective={onInspectObjective}
              onOpenApprovals={
                onOpenApprovals
                  ? () => {
                      onClose();
                      onOpenApprovals();
                    }
                  : undefined
              }
              onOpenTrophyRecap={(campaignId) => {
                setActiveTrophyCampaignId(campaignId);
                setTab("completed");
              }}
            />
          ) : tab === "active" ? (
            <>
              {totalOpenOpsCount === 0 ? (
                <div className="the-world-qb-empty">
                  <WorldIcon name="questMap" size={24} tone="cerulean" />
                  <span>{t("theWorld.questBoard.activeEmpty")}</span>
                  {(onOpenGazette || onOpenWarRoom) ? (
                    <div className="the-world-empty-actions">
                      {onOpenWarRoom ? (
                        <button
                          type="button"
                          className="the-world-btn is-active"
                          onClick={() => {
                            playDistrictSelect();
                            onClose();
                            onOpenWarRoom();
                          }}
                        >
                          <WorldIcon name="warRoom" size={13} tone="teal" />
                          <span>{t("theWorld.questBoard.emptyActionWarRoom")}</span>
                        </button>
                      ) : null}
                      {onOpenGazette ? (
                        <button
                          type="button"
                          className="the-world-btn"
                          onClick={() => {
                            playDistrictSelect();
                            onClose();
                            onOpenGazette();
                          }}
                        >
                          <WorldIcon name="gazette" size={13} tone="amber" />
                          <span>{t("theWorld.questBoard.openGazetteBtn")}</span>
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : (
                <>
                  {runningMissions.length > 0 ? (
                    <div className="the-world-qb-section">
                      <h3 className="the-world-qb-section-title">
                        <WorldIcon name="sparkle" size={13} tone="cerulean" />
                        <span>{t("theWorld.questBoard.runningHeading")}</span>
                        <span className="the-world-qb-section-count">{runningMissions.length}</span>
                      </h3>
                      <div className="the-world-qb-stack">
                        {runningMissions.map((m) => renderMissionCard(m, "active"))}
                      </div>
                    </div>
                  ) : null}
                  {dormantMissions.length > 0 ? (
                    <div className="the-world-qb-section">
                      <h3 className="the-world-qb-section-title">
                        <WorldIcon name="questMap" size={13} tone="moss" />
                        <span>{t("theWorld.questBoard.dormantHeading")}</span>
                        <span className="the-world-qb-section-count">{dormantMissions.length}</span>
                      </h3>
                      <div className="the-world-qb-stack">
                        {dormantMissions.map((m) => renderMissionCard(m, "dormant"))}
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </>
          ) : tab === "routines" && snapshot ? (
            <WorldRoutineHubContent
              snapshot={snapshot}
              deps={deps}
              locale={deps.commodore.language()}
              onVisitVillage={
                (onWarpToWindmill ?? onWarpToVillage)
                  ? (village) => {
                      onClose();
                      (onWarpToWindmill ?? onWarpToVillage)?.(village);
                    }
                  : undefined
              }
              onOpenDialogue={(actorId) => {
                onClose();
                onOpenDialogue(actorId);
              }}
            />
          ) : (
            <WorldTrophyHall
              data={data}
              actors={actors}
              villages={villages ?? snapshot?.villages}
              deps={deps}
              initialCommodoreId={initialCommodoreId}
              initialSection={initialSection}
              initialCampaignId={activeTrophyCampaignId}
              onVisitCommodore={onVisitCommodore}
              onOpenDialogue={onOpenDialogue}
              onInspectObjective={onInspectObjective}
              onWarpToVillage={onWarpToVillage}
              onClose={onClose}
            />
          )}
        </div>
      </section>
    </div>
  );
});
