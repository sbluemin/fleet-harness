import { memo, useEffect, useMemo, useState } from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import type {
  WorldActorSpec,
  WorldDistrictSpec,
  WorldQuestBoardData,
  WorldQuestMissionSummary,
  WorldVillageSpec,
} from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import { exitTheWorld } from "../world-store.js";
import { WorldIcon, type WorldIconName, type WorldIconTone } from "./world-icons.js";

type QuestBoardTab = "urgent" | "active" | "completed" | "chronicle";

export interface WorldQuestBoardModalProps {
  readonly data: WorldQuestBoardData;
  readonly actors: readonly WorldActorSpec[];
  readonly villages?: readonly WorldVillageSpec[] | undefined;
  readonly deps: TheWorldClientDeps;
  readonly onClose: () => void;
  readonly onVisitCommodore: (actorId: string) => void;
  readonly onOpenDialogue: (actorId: string) => void;
  readonly onInspectObjective: (commodoreActorId: string, objectiveId: string) => void;
  readonly onWarpToVillage?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onWarpToDistrict?: ((district: WorldDistrictSpec, village: WorldVillageSpec) => void) | undefined;
  readonly onOpenWarRoom?: (() => void) | undefined;
  readonly onOpenMailbox?: (() => void) | undefined;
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
  villages = [],
  deps,
  onClose,
  onVisitCommodore,
  onOpenDialogue,
  onInspectObjective,
  onWarpToVillage,
  onWarpToDistrict,
  onOpenWarRoom,
  onOpenMailbox,
}: WorldQuestBoardModalProps) {
  const t = getWorldT(deps.commodore.language());
  const readCmdCounts = deps.useWorldCommandBoardCounts ?? useFallbackCommandBoardCounts;
  const cmdBoardCounts = readCmdCounts();
  const [tab, setTab] = useState<QuestBoardTab>(() =>
    data.totalUrgentCount > 0 ? "urgent" : data.activeMissions.length > 0 ? "active" : "urgent",
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key !== "Escape") return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (
        target
        && !target.closest(".the-world-quest-board")
        && target.closest('[aria-modal="true"], .approval-surface, .fc-coord-menu, .fc-select__popup, .quota-popover')
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (
        target
        && target.closest(".the-world-quest-board")
        && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
      ) {
        target.blur();
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [onClose]);

  const actorByCommodoreId = useMemo(() => {
    const map = new Map<string, WorldActorSpec>();
    for (const actor of actors) {
      if (actor.role === "commodore" && actor.commodoreId) {
        map.set(actor.commodoreId, actor);
      }
    }
    return map;
  }, [actors]);

  // 질문이 있는 사령관 목록(중복 제거) — 인라인 `renderCommodoreAsks` 렌더링용
  const askCommodores = (() => {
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
  })();

  // (#6) 초원 함대 신문(Fleet Chronicle) 실시간 마을 기사 생성
  const chronicleStories = (() => {
    const items: {
      readonly id: string;
      readonly village: WorldVillageSpec;
      readonly district?: WorldDistrictSpec | undefined;
      readonly actor: WorldActorSpec | null;
      readonly kind: "ask" | "active" | "done" | "tier";
      readonly icon: WorldIconName;
      readonly tone: WorldIconTone;
      readonly headline: string;
      readonly badge: string;
    }[] = [];
    for (const v of villages) {
      const actor = actorByCommodoreId.get(v.commodoreId) ?? null;
      if (v.openAsksCount > 0) {
        items.push({
          id: `ask:${v.id}`,
          village: v,
          actor,
          kind: "ask",
          icon: "bell",
          tone: "amber",
          headline: t("theWorld.questBoard.chronicleAsk", { village: v.label, count: v.openAsksCount }),
          badge: `Tier ${v.overallTier}`,
        });
      }
      const activeD = v.districts.find((d) => Boolean(d.activeWorkStep));
      if (activeD) {
        items.push({
          id: `active:${activeD.id}`,
          village: v,
          district: activeD,
          actor,
          kind: "active",
          icon: "sparkle",
          tone: "cerulean",
          headline: t("theWorld.questBoard.chronicleActive", { village: v.label, district: activeD.label }),
          badge: `T${activeD.tier}`,
        });
      }
      if (v.completedObjectiveCount > 0) {
        items.push({
          id: `done:${v.id}`,
          village: v,
          actor,
          kind: "done",
          icon: "trophy",
          tone: "moss",
          headline: t("theWorld.questBoard.chronicleDone", { village: v.label, count: v.completedObjectiveCount }),
          badge: `Tier ${v.overallTier}`,
        });
      }
      const topD = v.districts.reduce<(typeof v.districts)[number] | null>(
        (best, cur) => (!best || cur.totalEntries > best.totalEntries ? cur : best),
        null,
      );
      if (topD && topD.tier >= 2) {
        items.push({
          id: `tier:${topD.id}`,
          village: v,
          district: topD,
          actor,
          kind: "tier",
          icon: "gazette",
          tone: "amber",
          headline: t("theWorld.questBoard.chronicleTier", {
            village: v.label,
            tier: topD.tier,
            district: topD.label,
            entries: topD.totalEntries.toLocaleString(),
          }),
          badge: `T${topD.tier}`,
        });
      }
    }
    return items.slice(0, 10);
  })();

  const tabs: readonly {
    readonly id: QuestBoardTab;
    readonly label: string;
    readonly icon: WorldIconName;
    readonly tone: WorldIconTone;
    readonly count: number;
    readonly urgent?: boolean;
  }[] = [
    {
      id: "urgent",
      label: t("theWorld.questBoard.tabUrgent"),
      icon: "bell",
      tone: "amber",
      count: data.totalUrgentCount,
      urgent: data.totalUrgentCount > 0,
    },
    {
      id: "active",
      label: t("theWorld.questBoard.tabActive"),
      icon: "questMap",
      tone: "cerulean",
      count: data.activeMissions.length,
    },
    {
      id: "completed",
      label: t("theWorld.questBoard.tabCompleted"),
      icon: "trophy",
      tone: "moss",
      count: data.completedMissions.length,
    },
    {
      id: "chronicle",
      label: t("theWorld.questBoard.tabChronicle"),
      icon: "gazette",
      tone: "amber",
      count: chronicleStories.length,
    },
  ];

  const renderMissionCard = (mission: WorldQuestMissionSummary, kind: "review" | "active" | "completed") => {
    const pct = mission.progressTotal > 0
      ? Math.round((mission.progressDone / mission.progressTotal) * 100)
      : kind === "completed" ? 100 : 0;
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
              onClick={() => onVisitCommodore(mission.commodoreActorId!)}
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
                exitTheWorld({ reducedMotion: deps.isReducedMotion() });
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
      className="the-world-panel-backdrop"
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
      onWheel={(e) => e.stopPropagation()}
    >
      <section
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
              <div className="the-world-dialogue-sub">{t("theWorld.questBoard.subtitle")}</div>
            </div>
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
                {(chronicleStories.length > 0 || onOpenWarRoom || onOpenMailbox) ? (
                  <div className="the-world-empty-actions">
                    {chronicleStories.length > 0 ? (
                      <button
                        type="button"
                        className="the-world-btn is-active"
                        onClick={() => {
                          playDistrictHover();
                          setTab("chronicle");
                        }}
                      >
                        <WorldIcon name="gazette" size={13} tone="amber" />
                        <span>{t("theWorld.questBoard.emptyActionChronicle", { count: chronicleStories.length })}</span>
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
                {data.pendingApprovalsCount > 0 ? (
                  <div className="the-world-qb-section">
                    <h3 className="the-world-qb-section-title">
                      <WorldIcon name="warning" size={13} tone="warn" />
                      <span>{t("theWorld.questBoard.approvalsHeading")}</span>
                    </h3>
                    <div className="the-world-qb-approval-banner">
                      <span>
                        {t("theWorld.questBoard.approvalsDesc", { count: data.pendingApprovalsCount })}
                      </span>
                      <button
                        type="button"
                        className="the-world-btn is-attention"
                        onClick={() => {
                          onClose();
                          deps.openApprovals();
                        }}
                      >
                        <WorldIcon name="bell" size={13} tone="amber" />
                        <span>{t("theWorld.questBoard.openApprovals")}</span>
                      </button>
                    </div>
                  </div>
                ) : null}

                {askCommodores.length > 0 ? (
                  <div className="the-world-qb-section">
                    <h3 className="the-world-qb-section-title">
                      <WorldIcon name="question" size={13} tone="amber" />
                      <span>{t("theWorld.questBoard.asksHeading")}</span>
                    </h3>
                    <div className="the-world-qb-stack">
                      {askCommodores.map((entry) => (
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

                {data.reviewMissions.length > 0 ? (
                  <div className="the-world-qb-section">
                    <h3 className="the-world-qb-section-title">
                      <WorldIcon name="inspect" size={13} tone="cerulean" />
                      <span>{t("theWorld.questBoard.reviewHeading")}</span>
                    </h3>
                    <div className="the-world-qb-stack">
                      {data.reviewMissions.map((m) => renderMissionCard(m, "review"))}
                    </div>
                  </div>
                ) : null}
              </>
            )
          ) : tab === "active" ? (
            data.activeMissions.length === 0 ? (
              <div className="the-world-qb-empty">
                <WorldIcon name="questMap" size={24} tone="cerulean" />
                <span>{t("theWorld.questBoard.activeEmpty")}</span>
                {(chronicleStories.length > 0 || onOpenWarRoom) ? (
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
                    {chronicleStories.length > 0 ? (
                      <button
                        type="button"
                        className="the-world-btn"
                        onClick={() => {
                          playDistrictHover();
                          setTab("chronicle");
                        }}
                      >
                        <WorldIcon name="gazette" size={13} tone="amber" />
                        <span>{t("theWorld.questBoard.emptyActionChronicle", { count: chronicleStories.length })}</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="the-world-qb-stack">
                {data.activeMissions.map((m) => renderMissionCard(m, "active"))}
              </div>
            )
          ) : tab === "completed" ? (
            data.completedMissions.length === 0 ? (
              <div className="the-world-qb-empty">
                <WorldIcon name="trophy" size={24} tone="amber" />
                <span>{t("theWorld.questBoard.completedEmpty")}</span>
              </div>
            ) : (
              <div className="the-world-qb-stack">
                {data.completedMissions.map((m) => renderMissionCard(m, "completed"))}
              </div>
            )
          ) : chronicleStories.length === 0 ? (
            <div className="the-world-qb-empty">
              <WorldIcon name="gazette" size={24} tone="amber" />
              <span>{t("theWorld.questBoard.chronicleEmpty")}</span>
            </div>
          ) : (
            <div className="the-world-qb-stack">
              {chronicleStories.map((story) => {
                const targetActorId = story.actor?.id ?? `commodore:${story.village.commodoreId}`;
                const canInspectDistrict = Boolean(story.district && onWarpToDistrict);
                return (
                  <article
                    key={story.id}
                    className={`the-world-qb-card is-${story.kind === "done" ? "completed" : "active"}`}
                    data-tone={story.village.tone}
                  >
                    <div className="the-world-qb-card-main">
                      <div className="the-world-qb-card-title-row">
                        <WorldIcon name={story.icon} size={13} tone={story.tone} />
                        <span className="the-world-qb-card-title">{story.headline}</span>
                      </div>
                      <div className="the-world-qb-card-meta">
                        {story.actor ? (
                          <MongleAvatar
                            base={story.actor.baseId}
                            tone={story.actor.tone}
                            role={story.actor.role}
                            state={story.actor.state}
                            activity={story.actor.activity}
                            size={18}
                            label={story.village.label}
                            decorative
                          />
                        ) : (
                          <span className="the-world-tone-dot" data-tone={story.village.tone} />
                        )}
                        <span>{story.village.label}</span>
                        <span className="the-world-qb-progress-pill">{story.badge}</span>
                      </div>
                    </div>
                    <div className="the-world-qb-card-actions">
                      <button
                        type="button"
                        className="the-world-btn"
                        aria-label={t("theWorld.questBoard.chronicleChatAria", { village: story.village.label })}
                        onClick={() => {
                          playDistrictSelect();
                          onClose();
                          onOpenDialogue(targetActorId);
                        }}
                      >
                        <WorldIcon name="chat" size={12} tone="amber" />
                        <span>{t("theWorld.questBoard.openDialogue")}</span>
                      </button>
                      <button
                        type="button"
                        className="the-world-btn is-active"
                        aria-label={
                          canInspectDistrict && story.district
                            ? t("theWorld.questBoard.chronicleInspectAria", {
                                district: story.district.label,
                                village: story.village.label,
                              })
                            : t("theWorld.questBoard.chronicleWarpAria", { village: story.village.label })
                        }
                        onClick={() => {
                          playDistrictSelect();
                          onClose();
                          if (canInspectDistrict && story.district && onWarpToDistrict) {
                            onWarpToDistrict(story.district, story.village);
                          } else if (onWarpToVillage) {
                            onWarpToVillage(story.village);
                          } else {
                            onVisitCommodore(targetActorId);
                          }
                        }}
                      >
                        <WorldIcon
                          name={canInspectDistrict ? "inspect" : "approach"}
                          size={13}
                          tone={canInspectDistrict ? "amber" : "cerulean"}
                        />
                        <span>
                          {t(
                            canInspectDistrict
                              ? "theWorld.questBoard.chronicleInspectDistrict"
                              : "theWorld.questBoard.chronicleWarp",
                          )}
                        </span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  );
});
