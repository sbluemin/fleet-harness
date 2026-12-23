import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import { PopupPortal, usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph, MenuCheckGlyph, useSelect, type SelectOption } from "@fleet-console/ui/react";
import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import { ClusterRowProgressRing } from "../../../workspace/client/sidebar/side-bar-cluster-row.js";
import type {
  WorldActorSpec,
  WorldDistrictSpec,
  WorldQuestApprovalSummary,
  WorldQuestAskSummary,
  WorldQuestBoardData,
  WorldQuestBoardTab,
  WorldQuestMissionSummary,
  WorldSnapshot,
  WorldTrophyHallSection,
  WorldVillageSpec,
} from "../../shared/world-types.js";
import type {
  TheWorldClientDeps,
  WorldObjectiveDetailIntent,
  WorldObjectiveDetailSection,
  WorldSurfaceObjectiveDetailHandler,
} from "../deps.js";
import { playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import { resolveApprovalCommodoreId } from "../standup/standup-status-adapter.js";
import { resolveWorldActorEffectiveHat, suspendTheWorld, useWorldWeatherMode } from "../world-store.js";
import { useApprovalClock, WorldApprovalItem } from "./world-approval-card.js";
import { WorldIcon, type WorldIconName, type WorldIconTone } from "./world-icons.js";
import { WorldTrophyHall } from "./world-trophy-hall.js";

type VisibleQuestBoardTab = Exclude<WorldQuestBoardTab, "routines">;
type ActiveOpsView = "running" | "dormant";
type UrgentFilterType = "all" | "approvals" | "asks" | "reviews";

function normalizeQuestBoardTab(
  requested: WorldQuestBoardTab | null | undefined,
  fallback: VisibleQuestBoardTab,
): VisibleQuestBoardTab {
  if (requested === "urgent" || requested === "active" || requested === "completed") {
    return requested;
  }
  return fallback;
}

function matchesSearchTokens(fields: readonly (string | null | undefined)[], tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const hay = fields.filter(Boolean).join(" ").toLowerCase();
  if (!hay) return false;
  for (let i = 0; i < tokens.length; i += 1) {
    if (!hay.includes(tokens[i]!)) return false;
  }
  return true;
}

interface QuestBoardSelectProps {
  readonly value: string;
  readonly options: readonly SelectOption[];
  readonly triggerLabel?: string | undefined;
  readonly ariaLabel: string;
  readonly testId: string;
  readonly optionTestIdPrefix: string;
  readonly onChange: (value: string) => void;
}

function QuestBoardSelect({
  value,
  options,
  triggerLabel,
  ariaLabel,
  testId,
  optionTestIdPrefix,
  onChange,
}: QuestBoardSelectProps) {
  const select = useSelect({
    value,
    options,
    compact: true,
    onChange,
  });
  const currentLabel = triggerLabel ?? options.find((opt) => opt.value === value)?.label ?? "";
  return (
    <div {...select.rootProps} className={`${select.rootProps.className} fc-select--compact the-world-qb-select-wrap`.trim()}>
      <button
        {...select.triggerProps}
        type="button"
        className="the-world-qb-select-btn"
        aria-label={ariaLabel}
        data-testid={testId}
      >
        <span className="the-world-qb-select-text">{currentLabel}</span>
        <ChevronGlyph direction="down" className="the-world-qb-select-chevron" />
      </button>
      <PopupPortal open={select.isOpen} mode="modal">
        <ul
          {...select.listboxProps}
          className={`${select.listboxProps.className} the-world-qb-select-popup`}
          aria-label={ariaLabel}
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              {...select.getOptionProps(index)}
              className="fc-select__option"
              data-testid={`${optionTestIdPrefix}-${option.value}`}
            >
              <span>{option.label}</span>
              <MenuCheckGlyph className="fc-select__check" size={14} />
            </li>
          ))}
        </ul>
      </PopupPortal>
    </div>
  );
}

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
  readonly onOpenDialogue: (actorId: string, askId?: string | null) => void;
  readonly onInspectObjective: (commodoreActorId: string, objectiveId: string) => void;
  readonly onOpenObjectiveDetail?: WorldSurfaceObjectiveDetailHandler | undefined;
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
}

/**
 * 다크 크리스탈 스타일 「제독 퀘스트 게시판」 모달 (`React.memo`).
 *
 * 중앙 광장의 3D 길드 게시판 또는 우측 상단 HUD 버튼으로 열리며,
 * 사령관 질문(`renderCommodoreAsks` 인라인 즉시 응답) · 권한 승인 대기 · 진행/검토/완료 작전을 한곳에서 관리한다.
 */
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
  onOpenObjectiveDetail,
  onWarpToVillage,
  onOpenWarRoom,
  onOpenMailbox,
  onOpenGazette,
  onOpenAttention,
  onOpenApprovals,
  initialTab,
  initialCommodoreId,
  initialSection,
}: WorldQuestBoardModalProps) {
  const language = deps.commodore.language() === "en" ? "en" : "ko";
  const t = getWorldT(language);
  const weatherMode = useWorldWeatherMode();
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
  const defaultTab: VisibleQuestBoardTab = data.totalUrgentCount > 0 ? "urgent" : "active";
  const defaultTabRef = useRef(defaultTab);
  defaultTabRef.current = defaultTab;
  const [tab, setTab] = useState<VisibleQuestBoardTab>(
    () => normalizeQuestBoardTab(initialTab, defaultTab),
  );
  useEffect(() => {
    if (initialTab) {
      setTab(normalizeQuestBoardTab(initialTab, defaultTabRef.current));
    }
  }, [initialTab, initialCommodoreId, initialSection]);
  const [urgentTypeFilter, setUrgentTypeFilter] = useState<UrgentFilterType>("all");
  const [urgentCommodoreId, setUrgentCommodoreId] = useState<string | null>(null);
  const [urgentSearchQuery, setUrgentSearchQuery] = useState("");
  const urgentSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [activeOpsView, setActiveOpsView] = useState<ActiveOpsView | null>(null);
  const effectiveActiveOpsView: ActiveOpsView = activeOpsView
    ?? (runningMissions.length > 0 ? "running" : dormantMissions.length > 0 ? "dormant" : "running");
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const runningSubtabRef = useRef<HTMLButtonElement | null>(null);
  const dormantSubtabRef = useRef<HTMLButtonElement | null>(null);
  const hasExpiringApproval = tab === "urgent" && data.pendingApprovals.some((item) => item.expiresAt !== undefined);
  const approvalNow = useApprovalClock(hasExpiringApproval);

  const selectActiveOpsView = (next: ActiveOpsView) => {
    playDistrictSelect();
    setActiveOpsView(next);
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  };

  const handleActiveSubtabKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    let next: ActiveOpsView | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      next = effectiveActiveOpsView === "running" ? "dormant" : "running";
    } else if (event.key === "Home") {
      next = "running";
    } else if (event.key === "End") {
      next = "dormant";
    }
    if (!next) return;
    event.preventDefault();
    selectActiveOpsView(next);
    (next === "running" ? runningSubtabRef : dormantSubtabRef).current?.focus();
  };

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

  const normalizedUrgentSearch = urgentSearchQuery.trim().toLowerCase();
  const urgentSearchTokens = useMemo(
    () => (normalizedUrgentSearch.length === 0 ? [] : normalizedUrgentSearch.split(/\s+/).filter(Boolean)),
    [normalizedUrgentSearch],
  );

  // 질문이 있는 사령관 목록(중복 제거) — 필터에 일치한 질문(askId)만 인라인 렌더한다.
  const askCommodores = useMemo(() => {
    const seen = new Set<string>();
    const list: {
      readonly commodoreId: string;
      readonly actorId: string;
      readonly name: string;
      readonly actor: WorldActorSpec | null;
      readonly count: number;
      readonly asks: readonly WorldQuestAskSummary[];
    }[] = [];
    const matchedAsks = urgentSearchTokens.length === 0
      ? data.asks
      : data.asks.filter((ask) =>
          matchesSearchTokens(
            [ask.commodoreName, ask.reason, ask.firstQuestion],
            urgentSearchTokens,
          ),
        );
    for (const ask of matchedAsks) {
      if (seen.has(ask.commodoreId)) continue;
      seen.add(ask.commodoreId);
      const actor = actors.find((a) => a.id === ask.commodoreActorId) ?? null;
      const commodoreAsks = matchedAsks.filter((item) => item.commodoreId === ask.commodoreId);
      list.push({
        commodoreId: ask.commodoreId,
        actorId: ask.commodoreActorId,
        name: ask.commodoreName,
        actor,
        count: commodoreAsks.length,
        asks: commodoreAsks,
      });
    }
    return list;
  }, [actors, data.asks, urgentSearchTokens]);

  const scopedApprovals = useMemo(
    () => {
      const byCommodore = effectiveUrgentCommodoreId
        ? data.pendingApprovals.filter((item) => resolveApprovalCommodoreId(item) === effectiveUrgentCommodoreId)
        : data.pendingApprovals;
      if (urgentSearchTokens.length === 0) return byCommodore;
      return byCommodore.filter((item) =>
        matchesSearchTokens(
          [
            resolveApprovalCommodoreName(item, commodoreActorById),
            item.subjectName,
            item.proposerName,
            item.targetName,
            item.currentText,
            item.proposedText,
            item.browserTabTitle,
            item.browserReason,
            item.type,
            ...(item.tools ?? []),
            ...(item.requestedBy ?? []),
          ],
          urgentSearchTokens,
        ),
      );
    },
    [commodoreActorById, data.pendingApprovals, effectiveUrgentCommodoreId, urgentSearchTokens],
  );
  const scopedApprovalsCount = effectiveUrgentCommodoreId || urgentSearchTokens.length > 0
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
    () => {
      const byCommodore = effectiveUrgentCommodoreId
        ? data.reviewMissions.filter((mission) => mission.commodoreId === effectiveUrgentCommodoreId)
        : data.reviewMissions;
      if (urgentSearchTokens.length === 0) return byCommodore;
      return byCommodore.filter((mission) =>
        matchesSearchTokens([mission.title, mission.commodoreName], urgentSearchTokens),
      );
    },
    [data.reviewMissions, effectiveUrgentCommodoreId, urgentSearchTokens],
  );
  const scopedUrgentTotal = scopedApprovalsCount + scopedAsksCount + scopedReviewMissions.length;
  const isDefaultUrgentView =
    urgentTypeFilter === "all"
    && effectiveUrgentCommodoreId === null
    && urgentSearchTokens.length === 0;

  const urgentTypeOptions: readonly SelectOption[] = useMemo(
    () => [
      { value: "all", label: `${t("theWorld.questBoard.urgentFilterAll")} (${scopedUrgentTotal})` },
      { value: "approvals", label: `${t("theWorld.questBoard.urgentFilterApprovals")} (${scopedApprovalsCount})` },
      { value: "asks", label: `${t("theWorld.questBoard.urgentFilterAsks")} (${scopedAsksCount})` },
      { value: "reviews", label: `${t("theWorld.questBoard.urgentFilterReviews")} (${scopedReviewMissions.length})` },
    ],
    [scopedApprovalsCount, scopedAsksCount, scopedReviewMissions.length, scopedUrgentTotal, t],
  );

  const allCommodoresCountForType = urgentTypeFilter === "approvals"
    ? Math.max(data.pendingApprovalsCount, data.pendingApprovals.length)
    : urgentTypeFilter === "asks"
      ? data.asks.length
      : urgentTypeFilter === "reviews"
        ? data.reviewMissions.length
        : data.totalUrgentCount;

  const urgentCommodoreOptions: readonly SelectOption[] = useMemo(
    () => [
      {
        value: "all",
        label: `${t("theWorld.questBoard.urgentFilterAllCommodores")} (${allCommodoresCountForType})`,
      },
      ...urgentCommodores.map((entry) => {
        const count = urgentTypeFilter === "approvals"
          ? entry.approvals
          : urgentTypeFilter === "asks"
            ? entry.asks
            : urgentTypeFilter === "reviews"
              ? entry.reviews
              : entry.total;
        return {
          value: entry.id,
          label: `${entry.name} (${count})`,
        };
      }),
    ],
    [allCommodoresCountForType, t, urgentCommodores, urgentTypeFilter],
  );

  const showApprovalsSection = (urgentTypeFilter === "all" || urgentTypeFilter === "approvals") && scopedApprovalsCount > 0;
  const showAsksSection = (urgentTypeFilter === "all" || urgentTypeFilter === "asks") && scopedAskCommodores.length > 0;
  const showReviewsSection = (urgentTypeFilter === "all" || urgentTypeFilter === "reviews") && scopedReviewMissions.length > 0;
  const hasVisibleUrgentItems = showApprovalsSection || showAsksSection || showReviewsSection;

  const tabs: readonly {
    readonly id: VisibleQuestBoardTab;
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
  ];

  const renderMissionCard = (mission: WorldQuestMissionSummary, kind: "review" | "active" | "dormant" | "completed") => {
    const statusBadge = kind === "active"
      ? t("theWorld.questBoard.statusRunning")
      : kind === "dormant"
        ? t("theWorld.questBoard.statusDormant")
        : null;
    const detailTarget: {
      readonly intent: WorldObjectiveDetailIntent;
      readonly section?: WorldObjectiveDetailSection;
    } = kind === "review"
      ? { intent: "review" }
      : kind === "active"
        ? { intent: "detail", section: "missions" }
        : kind === "dormant"
          ? { intent: "detail", section: "brief" }
          : { intent: "results", section: "evidence" };
    const detailOpenerKey = mission.objectiveId ? `qb:${kind}:${mission.objectiveId}` : undefined;
    const canInspectDetail = Boolean(
      mission.objectiveId && (onOpenObjectiveDetail || mission.commodoreActorId),
    );
    const opensDetailInConsole = Boolean(onOpenObjectiveDetail);
    const primaryDetailLabel = opensDetailInConsole
      ? kind === "review"
        ? t("theWorld.questBoard.reviewInConsole")
        : kind === "completed"
          ? t("theWorld.questBoard.resultsInConsole")
          : t("theWorld.questBoard.inspectInConsole")
      : t("theWorld.questBoard.openMission");
    const primaryDetailTitle = opensDetailInConsole
      ? kind === "review"
        ? t("theWorld.questBoard.reviewInConsoleTitle")
        : kind === "active"
          ? t("theWorld.questBoard.activeInConsoleTitle")
          : kind === "dormant"
            ? t("theWorld.questBoard.dormantInConsoleTitle")
            : t("theWorld.questBoard.resultsInConsoleTitle")
      : undefined;
    const primaryDetailAria = opensDetailInConsole
      ? kind === "review"
        ? t("theWorld.questBoard.reviewInConsoleAria", { title: mission.title })
        : kind === "active"
          ? t("theWorld.questBoard.activeInConsoleAria", { title: mission.title })
          : kind === "dormant"
            ? t("theWorld.questBoard.dormantInConsoleAria", { title: mission.title })
            : t("theWorld.questBoard.resultsInConsoleAria", { title: mission.title })
      : t("theWorld.questBoard.inspectAria", { title: mission.title });
    const openDetail = (returnToWorld: boolean) => {
      if (!mission.objectiveId) return;
      if (onOpenObjectiveDetail) {
        onOpenObjectiveDetail({
          objectiveId: mission.objectiveId,
          commodoreId: mission.commodoreId,
          intent: detailTarget.intent,
          section: detailTarget.section,
          openerKey: detailOpenerKey,
          fallbackSelector: ".the-world-quest-board .the-world-chat-icon-btn",
          returnToWorld,
          questBoardContext: { tab },
        });
        return;
      }
      if (returnToWorld && mission.commodoreActorId) {
        onInspectObjective(mission.commodoreActorId, mission.objectiveId);
        return;
      }
      if (mission.commodoreId) {
        playDistrictSelect();
        deps.openObjectiveInConsole(mission.commodoreId, mission.objectiveId);
        suspendTheWorld();
      }
    };
    return (
      <article
        key={mission.id}
        className={`the-world-qb-card is-${kind}`}
        data-tone={mission.commodoreTone}
      >
        <div className="the-world-qb-card-main">
          <div className="the-world-qb-card-title-row">
            <span className="the-world-tone-dot" data-tone={mission.commodoreTone} />
            <span className="the-world-qb-card-title"><SwarmGlyph mode={mission.executionMode} />{mission.title}</span>
            {statusBadge ? (
              <span className={`the-world-qb-status-badge is-${kind}`}>
                {statusBadge}
              </span>
            ) : null}
          </div>
          <div className="the-world-qb-card-meta">
            <span>{mission.commodoreName}</span>
          </div>
        </div>
        {mission.progressTotal > 0 ? (
          <span className="side-bar-cluster-row-progress-static the-world-qb-progress">
            <ClusterRowProgressRing
              progress={{ done: mission.progressDone, total: mission.progressTotal }}
            />
          </span>
        ) : null}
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
          {canInspectDetail ? (
            <button
              type="button"
              className="the-world-btn is-active"
              data-world-detail-opener={detailOpenerKey}
              aria-label={primaryDetailAria}
              title={primaryDetailTitle}
              onClick={() => openDetail(true)}
            >
              <WorldIcon name="inspect" size={13} tone="amber" />
              <span>{primaryDetailLabel}</span>
            </button>
          ) : null}
          {mission.commodoreId && mission.objectiveId ? (
            <button
              type="button"
              className="the-world-btn is-icon-only"
              data-world-detail-stay-console={detailOpenerKey}
              aria-label={t("theWorld.questBoard.openInConsoleAria", { title: mission.title })}
              title={t("theWorld.questBoard.openInConsoleStayTitle")}
              onClick={() => openDetail(false)}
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
        aria-label={tab === "completed" ? t("theWorld.hud.trophyHallLabel") : t("theWorld.questBoard.aria")}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="the-world-crest" aria-hidden="true" />

        <header className="the-world-panel-head is-inline-tabs-head">
          <div className="the-world-dialogue-speaker">
            <div className="the-world-qb-emblem" aria-hidden="true">
              <WorldIcon name={tab === "completed" ? "trophy" : "questBoard"} size={18} tone="amber" />
            </div>
            <div className="the-world-dialogue-meta">
              <div className="the-world-dialogue-name-row">
                <h2 className="the-world-dialogue-name">
                  {tab === "completed" ? t("theWorld.hud.trophyHallLabel") : t("theWorld.questBoard.title")}
                </h2>
              </div>
            </div>
          </div>

          <div
            className="the-world-panel-tabs is-inline-head"
            role="tablist"
            aria-label={t("theWorld.questBoard.tabsAria")}
          >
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
                  <WorldIcon name={item.icon} size={13} tone={active ? "inherit" : item.tone} />
                  <span>{item.label}</span>
                  <span className={`the-world-qb-tab-count${item.urgent ? " is-urgent" : ""}`}>
                    {item.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="the-world-dialogue-controls">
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

        {tab === "active" && totalOpenOpsCount > 0 ? (
          <div className="the-world-qb-active-nav" data-testid="world-quest-active-nav">
            <div
              className="the-world-qb-active-tabs"
              role="tablist"
              aria-label={t("theWorld.questBoard.activeSectionTabsAria")}
              onKeyDown={handleActiveSubtabKeyDown}
            >
              <button
                ref={runningSubtabRef}
                id="world-quest-active-subtab-running"
                type="button"
                role="tab"
                aria-selected={effectiveActiveOpsView === "running"}
                aria-controls="world-quest-active-panel-running"
                tabIndex={effectiveActiveOpsView === "running" ? 0 : -1}
                data-testid="world-quest-active-subtab-running"
                className={`the-world-qb-active-tab is-running${effectiveActiveOpsView === "running" ? " is-active" : ""}${runningMissions.length === 0 ? " is-zero" : ""}`}
                onClick={() => selectActiveOpsView("running")}
              >
                <WorldIcon name="sparkle" size={13} tone="cerulean" />
                <span>{t("theWorld.questBoard.runningHeading")}</span>
                <span className="the-world-qb-active-tab-count">{runningMissions.length}</span>
              </button>
              <button
                ref={dormantSubtabRef}
                id="world-quest-active-subtab-dormant"
                type="button"
                role="tab"
                aria-selected={effectiveActiveOpsView === "dormant"}
                aria-controls="world-quest-active-panel-dormant"
                tabIndex={effectiveActiveOpsView === "dormant" ? 0 : -1}
                data-testid="world-quest-active-subtab-dormant"
                className={`the-world-qb-active-tab is-dormant${effectiveActiveOpsView === "dormant" ? " is-active" : ""}${dormantMissions.length === 0 ? " is-zero" : ""}`}
                onClick={() => selectActiveOpsView("dormant")}
              >
                <WorldIcon name="questMap" size={13} tone="moss" />
                <span>{t("theWorld.questBoard.dormantHeading")}</span>
                <span className="the-world-qb-active-tab-count">{dormantMissions.length}</span>
              </button>
            </div>
          </div>
        ) : null}

        <div ref={bodyRef} className="the-world-panel-body the-world-qb-body">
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
                <div className="the-world-qb-urgent-toolbar" data-testid="world-quest-urgent-filters">
                  <div className="the-world-qb-search-wrap">
                    <WorldIcon name="inspect" size={13} tone="cerulean" />
                    <input
                      ref={urgentSearchInputRef}
                      type="text"
                      role="searchbox"
                      className="the-world-qb-search-input"
                      data-testid="world-quest-urgent-search"
                      value={urgentSearchQuery}
                      onChange={(e) => setUrgentSearchQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape" && urgentSearchQuery.length > 0) {
                          e.preventDefault();
                          e.stopPropagation();
                          setUrgentSearchQuery("");
                          return;
                        }
                        e.stopPropagation();
                      }}
                      placeholder={
                        language === "en"
                          ? "Search approvals, asks, or reviews…"
                          : "승인·질문·검토 키워드 검색…"
                      }
                      aria-label={
                        language === "en"
                          ? "Search urgent items"
                          : "긴급 안건 키워드 검색"
                      }
                    />
                    {urgentSearchQuery.length > 0 ? (
                      <button
                        type="button"
                        className="the-world-qb-search-clear"
                        data-testid="world-quest-urgent-search-clear"
                        aria-label={language === "en" ? "Clear search" : "검색어 지우기"}
                        onClick={() => {
                          setUrgentSearchQuery("");
                          urgentSearchInputRef.current?.focus();
                        }}
                      >
                        <WorldIcon name="close" size={11} />
                      </button>
                    ) : null}
                  </div>

                  <QuestBoardSelect
                    value={urgentTypeFilter}
                    options={urgentTypeOptions}
                    triggerLabel={isDefaultUrgentView ? t("theWorld.questBoard.urgentFilterAll") : undefined}
                    ariaLabel={t("theWorld.questBoard.urgentFilterTypeAria")}
                    testId="world-quest-filter-type"
                    optionTestIdPrefix="world-quest-filter-type"
                    onChange={(val) => {
                      playDistrictSelect();
                      setUrgentTypeFilter(val as UrgentFilterType);
                    }}
                  />

                  {urgentCommodores.length > 0 ? (
                    <QuestBoardSelect
                      value={effectiveUrgentCommodoreId ?? "all"}
                      options={urgentCommodoreOptions}
                      triggerLabel={isDefaultUrgentView ? t("theWorld.questBoard.urgentFilterAllCommodores") : undefined}
                      ariaLabel={t("theWorld.questBoard.urgentFilterCommodoreAria")}
                      testId="world-quest-filter-commodore"
                      optionTestIdPrefix="world-quest-filter-commodore"
                      onChange={(val) => {
                        playDistrictSelect();
                        setUrgentCommodoreId(val === "all" ? null : val);
                      }}
                    />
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
                          setUrgentSearchQuery("");
                        }}
                      >
                        <span>{t("theWorld.questBoard.urgentFilterReset")}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    {showApprovalsSection ? (
                      <div className="the-world-qb-section is-approvals" data-testid="world-quest-urgent-approvals">
                        <h3 className="the-world-qb-section-title">
                          <WorldIcon name="warning" size={13} tone="warn" />
                          <span>{t("theWorld.questBoard.approvalsHeading")}</span>
                          <span className="the-world-qb-section-count">{scopedApprovalsCount}</span>
                        </h3>
                        {scopedApprovals.length > 0 ? (
                          <div className="the-world-qb-stack">
                            {scopedApprovals.map((approval) => {
                              const moveAction = approval.actorId ? (
                                <button
                                  type="button"
                                  className="approval-btn"
                                  data-testid={`world-quest-approval-focus-${approval.id}`}
                                  aria-label={t("theWorld.approval.focusActorAria")}
                                  onClick={() => {
                                    playDistrictSelect();
                                    onVisitCommodore(approval.actorId!, approval.objectiveId);
                                  }}
                                >
                                  {t("theWorld.approval.focusActor")}
                                </button>
                              ) : undefined;
                              const sharedCard = deps.renderApprovalCard?.({
                                approvalId: approval.id,
                                actions: moveAction,
                                onOpenBrowserTab: onClose,
                              });
                              if (sharedCard !== undefined) {
                                return (
                                  <div key={approval.id} data-testid={`world-quest-approval-item-${approval.id}`}>
                                    {sharedCard}
                                  </div>
                                );
                              }
                              return (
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
                              );
                            })}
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
                                      hat={resolveWorldActorEffectiveHat(entry.actor, weatherMode)}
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
                                    onClick={() => onOpenDialogue(entry.actorId, entry.asks.length === 1 ? entry.asks[0]?.askId : null)}
                                  >
                                    <WorldIcon name="chat" size={12} tone="amber" />
                                    <span>{t("theWorld.questBoard.openDialogue")}</span>
                                  </button>
                                </div>
                              </div>
                              <div className="the-world-qb-ask-inline">
                                {entry.asks.map((ask) => (
                                  <div
                                    key={ask.askId}
                                    className="the-world-qb-ask-item"
                                    data-testid={`world-quest-ask-item-${ask.askId}`}
                                    data-ask-id={ask.askId}
                                  >
                                    <div className="the-world-qb-ask-item-head">
                                      <span className="the-world-qb-ask-item-summary">
                                        {ask.firstQuestion || ask.reason}
                                      </span>
                                      <button
                                        type="button"
                                        className="the-world-btn"
                                        data-testid={`world-quest-ask-dialogue-${ask.askId}`}
                                        aria-label={t("theWorld.questBoard.openAskInDialogueAria", {
                                          name: entry.name,
                                          question: ask.firstQuestion || ask.reason,
                                        })}
                                        onClick={() => onOpenDialogue(entry.actorId, ask.askId)}
                                      >
                                        <WorldIcon name="chat" size={12} tone="amber" />
                                        <span>{t("theWorld.questBoard.openAskInDialogue")}</span>
                                      </button>
                                    </div>
                                    {deps.renderCommodoreAsks(entry.commodoreId, ask.askId)}
                                  </div>
                                ))}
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
                        {onOpenObjectiveDetail ? (
                          <p className="the-world-qb-console-hint" data-testid="world-quest-console-return-hint">
                            <span>{t("theWorld.questBoard.consoleReturnHintReviewPrimary")}</span>
                            <span className="the-world-qb-console-hint-sep" aria-hidden="true">·</span>
                            <span className="the-world-qb-console-hint-stay">
                              <WorldIcon name="portalExit" size={11} tone="cerulean" />
                              <span>{t("theWorld.questBoard.consoleReturnHintStay")}</span>
                            </span>
                          </p>
                        ) : null}
                        <div className="the-world-qb-stack">
                          {scopedReviewMissions.map((m) => renderMissionCard(m, "review"))}
                        </div>
                      </div>
                    ) : null}
                  </>
                )}
              </>
            )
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
                <div
                  role="tabpanel"
                  id={`world-quest-active-panel-${effectiveActiveOpsView}`}
                  aria-labelledby={`world-quest-active-subtab-${effectiveActiveOpsView}`}
                  className="the-world-qb-section"
                  data-testid={`world-quest-active-section-${effectiveActiveOpsView}`}
                >
                  {onOpenObjectiveDetail
                    && (effectiveActiveOpsView === "running" ? runningMissions.length : dormantMissions.length) > 0 ? (
                    <p className="the-world-qb-console-hint" data-testid="world-quest-console-return-hint">
                      <span>{t("theWorld.questBoard.consoleReturnHintActivePrimary")}</span>
                      <span className="the-world-qb-console-hint-sep" aria-hidden="true">·</span>
                      <span className="the-world-qb-console-hint-stay">
                        <WorldIcon name="portalExit" size={11} tone="cerulean" />
                        <span>{t("theWorld.questBoard.consoleReturnHintStay")}</span>
                      </span>
                    </p>
                  ) : null}
                  {effectiveActiveOpsView === "running" ? (
                    runningMissions.length > 0 ? (
                      <div className="the-world-qb-stack">
                        {runningMissions.map((m) => renderMissionCard(m, "active"))}
                      </div>
                    ) : (
                      <div className="the-world-qb-empty" data-testid="world-quest-active-running-empty">
                        <WorldIcon name="sparkle" size={22} tone="cerulean" />
                        <span>{t("theWorld.questBoard.runningEmpty")}</span>
                      </div>
                    )
                  ) : dormantMissions.length > 0 ? (
                    <div className="the-world-qb-stack">
                      {dormantMissions.map((m) => renderMissionCard(m, "dormant"))}
                    </div>
                  ) : (
                    <div className="the-world-qb-empty" data-testid="world-quest-active-dormant-empty">
                      <WorldIcon name="questMap" size={22} tone="moss" />
                      <span>{t("theWorld.questBoard.dormantEmpty")}</span>
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <WorldTrophyHall
              data={data}
              actors={actors}
              villages={villages ?? snapshot?.villages}
              deps={deps}
              initialCommodoreId={initialCommodoreId}
              initialSection={initialSection}
              onVisitCommodore={onVisitCommodore}
              onOpenDialogue={onOpenDialogue}
              onInspectObjective={onInspectObjective}
              onOpenObjectiveDetail={onOpenObjectiveDetail}
              onWarpToVillage={onWarpToVillage}
              onClose={onClose}
            />
          )}
        </div>
      </section>
    </div>
  );
});
