import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import { memo, useEffect, useMemo, useState } from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import type {
  WorldActorSpec,
  WorldQuestAskSummary,
  WorldQuestBoardData,
  WorldSnapshot,
  WorldVillageSpec,
} from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import { markMailboxRead, useMailboxReadKeys } from "../world-store.js";
import { WorldIcon } from "./world-icons.js";

export interface WorldMailboxItem {
  readonly key: string;
  readonly kind: "completed" | "report";
  readonly title: string;
  readonly summary: string;
  readonly commodoreId?: string | undefined;
  readonly commodoreName: string;
  readonly commodoreTone: IdentityTone;
  readonly actorId?: string | undefined;
  readonly villageId?: string | undefined;
  readonly at: number;
}

export interface WorldMailboxProps {
  readonly open: boolean;
  readonly locale: ConsoleLocale | undefined;
  readonly questData: WorldQuestBoardData;
  readonly snapshot: WorldSnapshot;
  readonly deps?: TheWorldClientDeps | undefined;
  readonly reportItems?: readonly WorldMailboxItem[] | undefined;
  readonly onAnswerAsk?: ((ask: WorldQuestAskSummary, answerText: string) => Promise<boolean> | boolean | void) | undefined;
  readonly onWarpToVillage?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onOpenDialogue?: ((actorId: string) => void) | undefined;
  readonly onOpenWarRoom?: (() => void) | undefined;
  readonly onOpenGazette?: (() => void) | undefined;
  readonly onClose: () => void;
}

type MailboxFilter = "all" | "unread";

export function mailboxMissionKey(missionId: string): string {
  return `mission:${missionId}`;
}

export function mailboxReportKey(reportKey: string): string {
  return `report:${reportKey}`;
}

/**
 * 미확인 우편 개수 계산기 (HUD 배지 · 3D 빨간 깃발 · 우체통 모달 공통 기준).
 * - 결재 대기 질문(`asks`)과 승인 대기(`pendingApprovalsCount`)는 처리 완료 전까지 항상 미확인으로 집계한다.
 * - 완료 작전(`completedMissions`) 및 사령관 보고(`reportItems`)는 `readKeys`에 없을 때만 미확인으로 집계한다.
 */
export function computeMailboxUnreadCount(
  questData: WorldQuestBoardData,
  readKeys: readonly string[],
  reportItems?: readonly WorldMailboxItem[],
): number {
  const readSet = new Set(readKeys);
  let count = questData.asks.length + questData.pendingApprovalsCount;
  for (const mission of questData.completedMissions) {
    if (!readSet.has(mailboxMissionKey(mission.id))) {
      count += 1;
    }
  }
  if (reportItems) {
    for (const item of reportItems) {
      if (!readSet.has(mailboxReportKey(item.key))) {
        count += 1;
      }
    }
  }
  return count;
}

function formatRelativeTime(timestamp: number, t: Translate<TheWorldMessageKey>): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return t("theWorld.mailbox.timeJustNow");
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return t("theWorld.mailbox.timeJustNow");
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t("theWorld.mailbox.timeMinAgo", { count: diffMin });
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t("theWorld.mailbox.timeHourAgo", { count: diffHr });
  const diffDay = Math.floor(diffHr / 24);
  return t("theWorld.mailbox.timeDayAgo", { count: diffDay });
}

/**
 * 다크 크리스탈 Starlight Glass 「함대 우체통」 모달 (`React.memo`).
 *
 * - 섹션 1: 결재 대기 편지 (사령관 Pending Asks 1클릭 응답 + 실행 승인 바로가기)
 * - 섹션 2: 사령관 최근 보고 & 완료 소식 (전체/미확인 필터 · 읽음 처리 · 마을 이동 · 대화)
 */
export const WorldMailbox = memo(function WorldMailbox({
  open,
  locale,
  questData,
  snapshot,
  deps,
  reportItems,
  onAnswerAsk,
  onWarpToVillage,
  onOpenDialogue,
  onOpenWarRoom,
  onOpenGazette,
  onClose,
}: WorldMailboxProps) {
  const t = getWorldT(locale);
  const readKeys = useMailboxReadKeys();
  const readKeySet = useMemo(() => new Set(readKeys), [readKeys]);
  const [filter, setFilter] = useState<MailboxFilter>("all");
  const [askDrafts, setAskDrafts] = useState<Readonly<Record<string, string>>>({});
  const [sendingAskId, setSendingAskId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.key !== "Escape") return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (
        target
        && !target.closest(".the-world-mailbox-modal")
        && target.closest('[aria-modal="true"], .approval-surface, .fc-coord-menu, .fc-select__popup, .quota-popover')
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (
        target
        && target.closest(".the-world-mailbox-modal")
        && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
      ) {
        target.blur();
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  const actorById = useMemo(() => {
    const map = new Map<string, WorldActorSpec>();
    for (const actor of snapshot.actors) {
      map.set(actor.id, actor);
    }
    return map;
  }, [snapshot.actors]);

  const actorByCommodoreId = useMemo(() => {
    const map = new Map<string, WorldActorSpec>();
    for (const actor of snapshot.actors) {
      if (actor.role === "commodore" && actor.commodoreId) {
        map.set(actor.commodoreId, actor);
      }
    }
    return map;
  }, [snapshot.actors]);

  const villageByCommodoreId = useMemo(() => {
    const map = new Map<string, WorldVillageSpec>();
    for (const v of snapshot.villages) {
      map.set(v.commodoreId, v);
    }
    return map;
  }, [snapshot.villages]);

  const villageById = useMemo(() => {
    const map = new Map<string, WorldVillageSpec>();
    for (const v of snapshot.villages) {
      map.set(v.id, v);
    }
    return map;
  }, [snapshot.villages]);

  const askCommodores = useMemo(() => {
    const seen = new Set<string>();
    const groups: {
      readonly commodoreId: string;
      readonly actorId: string;
      readonly name: string;
      readonly tone: IdentityTone;
      readonly actor: WorldActorSpec | null;
      readonly asks: readonly WorldQuestAskSummary[];
    }[] = [];
    for (const ask of questData.asks) {
      if (seen.has(ask.commodoreId)) continue;
      seen.add(ask.commodoreId);
      const groupAsks = questData.asks.filter((item) => item.commodoreId === ask.commodoreId);
      const actor = actorByCommodoreId.get(ask.commodoreId) ?? actorById.get(ask.commodoreActorId) ?? null;
      groups.push({
        commodoreId: ask.commodoreId,
        actorId: ask.commodoreActorId,
        name: ask.commodoreName,
        tone: ask.commodoreTone,
        actor,
        asks: groupAsks,
      });
    }
    return groups;
  }, [actorByCommodoreId, actorById, questData.asks]);

  const newsItems = useMemo<readonly WorldMailboxItem[]>(() => {
    const list: WorldMailboxItem[] = [];
    for (const mission of questData.completedMissions) {
      list.push({
        key: mailboxMissionKey(mission.id),
        kind: "completed",
        title: mission.title,
        summary: mission.progressTotal > 0
          ? t("theWorld.mailbox.completedSummaryProgress", {
              done: mission.progressDone,
              total: mission.progressTotal,
            })
          : t("theWorld.mailbox.completedSummaryDefault"),
        commodoreId: mission.commodoreId ?? undefined,
        commodoreName: mission.commodoreName,
        commodoreTone: mission.commodoreTone,
        actorId: mission.commodoreActorId ?? undefined,
        at: mission.doneAt ?? mission.activityAt,
      });
    }
    if (reportItems) {
      for (const item of reportItems) {
        list.push({
          ...item,
          key: mailboxReportKey(item.key),
          title: item.title || t("theWorld.mailbox.reportTitle", { name: item.commodoreName }),
        });
      }
    }
    list.sort((a, b) => b.at - a.at);
    return list;
  }, [questData.completedMissions, reportItems, t]);

  const unreadNewsKeys = useMemo(
    () => newsItems.filter((item) => !readKeySet.has(item.key)).map((item) => item.key),
    [newsItems, readKeySet],
  );

  const visibleNewsItems = useMemo(
    () => (filter === "unread" ? newsItems.filter((item) => !readKeySet.has(item.key)) : newsItems),
    [filter, newsItems, readKeySet],
  );

  const pendingDecisionCount = questData.asks.length + questData.pendingApprovalsCount;
  const totalItemCount = pendingDecisionCount + newsItems.length;
  const totalUnread = pendingDecisionCount + unreadNewsKeys.length;
  const isEmpty = totalItemCount === 0;
  const isUnreadFilterEmpty = !isEmpty && filter === "unread" && totalUnread === 0;

  if (!open) return null;

  const findVillage = (commodoreId?: string, villageId?: string): WorldVillageSpec | null => {
    if (villageId) {
      const byId = villageById.get(villageId);
      if (byId) return byId;
    }
    if (commodoreId) {
      return villageByCommodoreId.get(commodoreId) ?? null;
    }
    return null;
  };

  const findActor = (commodoreId?: string, actorId?: string): WorldActorSpec | null => {
    if (actorId) {
      const byId = actorById.get(actorId);
      if (byId) return byId;
    }
    if (commodoreId) {
      return actorByCommodoreId.get(commodoreId) ?? null;
    }
    return null;
  };

  const handleFallbackAskSubmit = async (ask: WorldQuestAskSummary) => {
    const text = (askDrafts[ask.id] ?? "").trim();
    if (!text || sendingAskId) return;
    setSendingAskId(ask.id);
    try {
      let ok = false;
      if (onAnswerAsk) {
        const res = await onAnswerAsk(ask, text);
        ok = res !== false;
      } else if (deps) {
        const res = await deps.sendMessageToCommodore(ask.commodoreId, text);
        ok = res.ok;
      }
      if (ok) {
        setAskDrafts((prev) => ({ ...prev, [ask.id]: "" }));
      }
    } finally {
      setSendingAskId(null);
    }
  };

  const markAllLabel = t("theWorld.mailbox.markAllRead");
  const warpBtnLabel = t("theWorld.mailbox.warpVillage");
  const talkBtnLabel = t("theWorld.questBoard.openDialogue");

  return (
    <div
      className="the-world-panel-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onWheel={(e) => e.stopPropagation()}
    >
      <section
        className="the-world-panel the-world-mailbox-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("theWorld.mailbox.title")}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="the-world-crest" aria-hidden="true" />

        <header className="the-world-panel-head">
          <div className="the-world-dialogue-speaker">
            <div className="the-world-qb-emblem" aria-hidden="true">
              <WorldIcon name="mail" size={22} tone="amber" />
            </div>
            <div className="the-world-dialogue-meta">
              <div className="the-world-dialogue-name-row">
                <h2 className="the-world-dialogue-name">{t("theWorld.mailbox.title")}</h2>
                {totalUnread > 0 ? (
                  <span className="the-world-dialogue-badge is-attention">
                    {t("theWorld.mailbox.unreadBadge", { count: totalUnread })}
                  </span>
                ) : null}
              </div>
              <div className="the-world-dialogue-sub">{t("theWorld.mailbox.subtitle")}</div>
            </div>
          </div>

          <div className="the-world-dialogue-controls">
            {unreadNewsKeys.length > 0 ? (
              <button
                type="button"
                className="the-world-btn"
                aria-label={markAllLabel}
                onClick={() => {
                  playDistrictSelect();
                  markMailboxRead(unreadNewsKeys);
                }}
              >
                <WorldIcon name="sparkle" size={13} tone="teal" />
                <span>{markAllLabel}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="the-world-btn"
              aria-label={t("theWorld.panel.closeAria")}
              onClick={onClose}
            >
              <WorldIcon name="close" size={14} />
            </button>
          </div>
        </header>

        {!isEmpty ? (
          <div className="the-world-mailbox-toolbar">
            <div
              className="the-world-wr-sort"
              role="group"
              aria-label={t("theWorld.mailbox.filterAria")}
            >
              <button
                type="button"
                className={`the-world-wr-sort-btn${filter === "all" ? " is-active" : ""}`}
                aria-pressed={filter === "all"}
                onClick={() => {
                  playDistrictHover();
                  setFilter("all");
                }}
              >
                <span>{t("theWorld.mailbox.filterAll")}</span>
                <span className="the-world-mailbox-filter-count">{totalItemCount}</span>
              </button>
              <button
                type="button"
                className={`the-world-wr-sort-btn${filter === "unread" ? " is-active" : ""}`}
                aria-pressed={filter === "unread"}
                onClick={() => {
                  playDistrictHover();
                  setFilter("unread");
                }}
              >
                <span>{t("theWorld.mailbox.filterUnread")}</span>
                <span className={`the-world-mailbox-filter-count${totalUnread > 0 ? " is-urgent" : ""}`}>
                  {totalUnread}
                </span>
              </button>
            </div>
          </div>
        ) : null}

        <div className="the-world-panel-body the-world-mailbox-body">
          {isEmpty ? (
            <div className="the-world-mailbox-empty">
              <div className="the-world-mailbox-empty-icon" aria-hidden="true">
                <WorldIcon name="mail" size={28} tone="teal" />
              </div>
              <p className="the-world-mailbox-empty-title">{t("theWorld.mailbox.emptyTitle")}</p>
              <p className="the-world-mailbox-empty-desc">{t("theWorld.mailbox.emptyDesc")}</p>
              {(onOpenWarRoom || onOpenGazette) ? (
                <div className="the-world-empty-actions">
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
                      <span>{t("theWorld.mailbox.openWarRoomBtn")}</span>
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
                      <span>{t("theWorld.mailbox.openGazetteBtn")}</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : isUnreadFilterEmpty ? (
            <div className="the-world-mailbox-empty">
              <div className="the-world-mailbox-empty-icon" aria-hidden="true">
                <WorldIcon name="sparkle" size={26} tone="amber" />
              </div>
              <p className="the-world-mailbox-empty-title">{t("theWorld.mailbox.unreadEmptyTitle")}</p>
              <p className="the-world-mailbox-empty-desc">{t("theWorld.mailbox.unreadEmptyDesc")}</p>
              <div className="the-world-empty-actions">
                <button
                  type="button"
                  className="the-world-btn is-active"
                  onClick={() => {
                    playDistrictHover();
                    setFilter("all");
                  }}
                >
                  <span>{t("theWorld.mailbox.showAllBtn")}</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* 섹션 1: 결재 대기 편지 (Pending Asks & Approvals) */}
              {(askCommodores.length > 0 || questData.pendingApprovalsCount > 0) ? (
                <section className="the-world-mailbox-section">
                  <h3 className="the-world-mailbox-section-title">
                    <WorldIcon name="bell" size={13} tone="amber" />
                    <span>{t("theWorld.mailbox.pendingHeading")}</span>
                    <span className="the-world-qb-tab-count is-urgent">{pendingDecisionCount}</span>
                  </h3>

                  {questData.pendingApprovalsCount > 0 && deps ? (
                    <div className="the-world-qb-approval-banner">
                      <span>
                        {t("theWorld.questBoard.approvalsDesc", { count: questData.pendingApprovalsCount })}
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
                  ) : null}

                  <div className="the-world-mailbox-list">
                    {askCommodores.map((group) => {
                      const village = findVillage(group.commodoreId);
                      return (
                        <article key={group.commodoreId} className="the-world-mailbox-card is-urgent">
                          <div className="the-world-mailbox-card-head">
                            <div className="the-world-mailbox-card-owner">
                              {group.actor ? (
                                <MongleAvatar
                                  base={group.actor.baseId}
                                  tone={group.actor.tone}
                                  role={group.actor.role}
                                  state={group.actor.state}
                                  activity={group.actor.activity}
                                  size={22}
                                  label={group.name}
                                  decorative
                                />
                              ) : (
                                <span className="the-world-tone-dot" data-tone={group.tone} />
                              )}
                              <span className="the-world-mailbox-card-name">{group.name}</span>
                              <span className="the-world-qb-tab-count is-urgent">{group.asks.length}</span>
                            </div>
                            <div className="the-world-mailbox-card-actions">
                              {village && onWarpToVillage ? (
                                <button
                                  type="button"
                                  className="the-world-btn"
                                  onClick={() => {
                                    playDistrictSelect();
                                    onClose();
                                    onWarpToVillage(village);
                                  }}
                                >
                                  <WorldIcon name="compass" size={12} tone="cerulean" />
                                  <span>{warpBtnLabel}</span>
                                </button>
                              ) : null}
                              {onOpenDialogue ? (
                                <button
                                  type="button"
                                  className="the-world-btn"
                                  onClick={() => {
                                    playDistrictSelect();
                                    onClose();
                                    onOpenDialogue(group.actorId);
                                  }}
                                >
                                  <WorldIcon name="chat" size={12} tone="amber" />
                                  <span>{talkBtnLabel}</span>
                                </button>
                              ) : null}
                            </div>
                          </div>

                          {deps ? (
                            <div className="the-world-qb-ask-inline the-world-asks-stack">
                              {deps.renderCommodoreAsks(group.commodoreId)}
                            </div>
                          ) : (
                            <div className="the-world-mailbox-ask-fallbacks">
                              {group.asks.map((ask) => (
                                <div key={ask.id} className="the-world-mailbox-ask-row">
                                  <p className="the-world-mailbox-ask-text">
                                    {ask.firstQuestion || ask.reason}
                                  </p>
                                  <form
                                    className="the-world-mailbox-ask-form"
                                    onSubmit={(e) => {
                                      e.preventDefault();
                                      void handleFallbackAskSubmit(ask);
                                    }}
                                  >
                                    <input
                                      type="text"
                                      className="the-world-input"
                                      value={askDrafts[ask.id] ?? ""}
                                      placeholder={t("theWorld.mailbox.replyPlaceholder")}
                                      disabled={sendingAskId === ask.id}
                                      onKeyDown={(e) => {
                                        e.stopPropagation();
                                        if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                                          e.preventDefault();
                                        }
                                      }}
                                      onChange={(e) =>
                                        setAskDrafts((prev) => ({ ...prev, [ask.id]: e.target.value }))
                                      }
                                    />
                                    <button
                                      type="submit"
                                      className="the-world-btn is-active"
                                      disabled={sendingAskId === ask.id || !(askDrafts[ask.id] ?? "").trim()}
                                    >
                                      {t("theWorld.rpg.send")}
                                    </button>
                                  </form>
                                </div>
                              ))}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              {/* 섹션 2: 사령관 최근 보고 & 완료 소식 */}
              {visibleNewsItems.length > 0 ? (
                <section className="the-world-mailbox-section">
                  <h3 className="the-world-mailbox-section-title">
                    <WorldIcon name="scroll" size={13} tone="teal" />
                    <span>{t("theWorld.mailbox.reportsHeading")}</span>
                    <span className="the-world-qb-tab-count">{visibleNewsItems.length}</span>
                  </h3>

                  <div className="the-world-mailbox-list">
                    {visibleNewsItems.map((item) => {
                      const unread = !readKeySet.has(item.key);
                      const village = findVillage(item.commodoreId, item.villageId);
                      const actor = findActor(item.commodoreId, item.actorId);
                      return (
                        <article
                          key={item.key}
                          className={`the-world-mailbox-item${unread ? " is-unread" : ""}`}
                          onClick={() => {
                            if (unread) markMailboxRead([item.key]);
                          }}
                        >
                          <div className="the-world-mailbox-item-main">
                            <div className="the-world-mailbox-item-head">
                              {unread ? <span className="the-world-mailbox-unread-dot" aria-hidden="true" /> : null}
                              {actor ? (
                                <MongleAvatar
                                  base={actor.baseId}
                                  tone={actor.tone}
                                  role={actor.role}
                                  state={actor.state}
                                  activity={actor.activity}
                                  size={20}
                                  label={item.commodoreName}
                                  decorative
                                />
                              ) : (
                                <span className="the-world-tone-dot" data-tone={item.commodoreTone} />
                              )}
                              <span className="the-world-mailbox-item-title">{item.title}</span>
                              <span className={`the-world-mailbox-kind-pill is-${item.kind}`}>
                                {t(item.kind === "completed" ? "theWorld.mailbox.kindCompleted" : "theWorld.mailbox.kindReport")}
                              </span>
                              <span className="the-world-mailbox-item-time">
                                {formatRelativeTime(item.at, t)}
                              </span>
                            </div>
                            <p className="the-world-mailbox-item-summary">
                              {item.kind === "completed" ? (
                                <>
                                  <strong className="the-world-mailbox-item-sender">{item.commodoreName}</strong>
                                  {" · "}
                                </>
                              ) : null}
                              {item.summary}
                            </p>
                          </div>

                          <div className="the-world-mailbox-item-actions">
                            {unread ? (
                              <button
                                type="button"
                                className="the-world-btn"
                                aria-label={t("theWorld.mailbox.markReadAria", { title: item.title })}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  playDistrictHover();
                                  markMailboxRead([item.key]);
                                }}
                              >
                                <WorldIcon name="sparkle" size={12} tone="teal" />
                                <span>{t("theWorld.mailbox.markRead")}</span>
                              </button>
                            ) : null}
                            {village && onWarpToVillage ? (
                              <button
                                type="button"
                                className="the-world-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (unread) markMailboxRead([item.key]);
                                  playDistrictSelect();
                                  onClose();
                                  onWarpToVillage(village);
                                }}
                              >
                                <WorldIcon name="compass" size={12} tone="cerulean" />
                                <span>{warpBtnLabel}</span>
                              </button>
                            ) : null}
                            {item.actorId && onOpenDialogue ? (
                              <button
                                type="button"
                                className="the-world-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (unread) markMailboxRead([item.key]);
                                  playDistrictSelect();
                                  onClose();
                                  onOpenDialogue(item.actorId!);
                                }}
                              >
                                <WorldIcon name="chat" size={12} tone="amber" />
                                <span>{talkBtnLabel}</span>
                              </button>
                            ) : null}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>
              ) : null}
            </>
          )}
        </div>
      </section>
    </div>
  );
});
