import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  formatCommodoreStatusLabel,
  resolveCommodoreStatusFromActor,
} from "../../shared/commodore-status-projection.js";
import {
  computeVillageActivityRank,
  rankVillagesByActivity,
  type WorldRankedVillageEntry,
} from "../../shared/world-activity-rank.js";
import {
  buildGazetteArticles,
  buildGazetteMarkdownBrief,
  type WorldGazetteArticleKind,
} from "../../shared/world-gazette-articles.js";
import { aggregateWorldTheaters } from "../../shared/world-theater-aggregation.js";
import type {
  WorldActorSpec,
  WorldQuestBoardData,
  WorldSnapshot,
  WorldTimeMode,
  WorldTrophyHallSection,
  WorldVillageSpec,
  WorldWeatherMode,
} from "../../shared/world-types.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import {
  openActorDialogue,
  requestWorldTeleport,
  useWorldStore,
} from "../world-store.js";
import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import { WorldIcon, type WorldIconName, type WorldIconTone } from "./world-icons.js";

/** 기사 목록이 매우 길 때도 WebGL2 캔버스 수를 상한 내로 유지한다. */
const GAZETTE_ARTICLE_AVATAR_CAP = 16;
import { WorldInlineMarkdown } from "./world-inline-markdown.js";
import type { WorldMailboxItem } from "./world-mailbox.js";

export interface WorldGazetteProps {
  readonly open?: boolean | undefined;
  readonly snapshot: WorldSnapshot;
  readonly questData?: WorldQuestBoardData | undefined;
  readonly reportItems?: readonly WorldMailboxItem[] | undefined;
  readonly focusTodaySessions?: number | undefined;
  readonly weatherMode?: WorldWeatherMode | undefined;
  readonly timeMode?: WorldTimeMode | undefined;
  readonly locale: ConsoleLocale | undefined;
  readonly onWarpToVillage?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onTalkToCommodore?: ((actorId: string) => void) | undefined;
  readonly onOpenPhotoStudio?: (() => void) | undefined;
  readonly onOpenTrophyHall?: ((commodoreId?: string | null, section?: WorldTrophyHallSection | null) => void) | undefined;
  readonly onStatusBanner?: ((msg: string) => void) | undefined;
  readonly onClose: () => void;
}

const ARTICLE_ICON_META: Readonly<Record<WorldGazetteArticleKind, { readonly icon: WorldIconName; readonly tone: WorldIconTone }>> = {
  ask: { icon: "bell", tone: "amber" },
  completed: { icon: "trophy", tone: "amber" },
  review: { icon: "inspect", tone: "cerulean" },
  report: { icon: "chat", tone: "teal" },
  active: { icon: "questMap", tone: "cerulean" },
  mvp: { icon: "crown", tone: "amber" },
  activity: { icon: "sparkle", tone: "teal" },
};

const WEATHER_META: Readonly<Record<WorldWeatherMode, { readonly key: TheWorldMessageKey; readonly icon: WorldIconName; readonly tone: WorldIconTone }>> = {
  clear: { key: "theWorld.weather.clear", icon: "sun", tone: "amber" },
  sakura: { key: "theWorld.weather.sakura", icon: "sakura", tone: "rose" },
  rain: { key: "theWorld.weather.rain", icon: "rain", tone: "cerulean" },
  snow: { key: "theWorld.weather.snow", icon: "snow", tone: "teal" },
};

const TIME_META: Readonly<Record<WorldTimeMode, { readonly key: TheWorldMessageKey; readonly icon: WorldIconName; readonly tone: WorldIconTone }>> = {
  cycle: { key: "theWorld.hud.timeCycle", icon: "cycle", tone: "teal" },
  day: { key: "theWorld.hud.timeDay", icon: "sun", tone: "amber" },
  sunset: { key: "theWorld.hud.timeSunset", icon: "sunset", tone: "rose" },
  night: { key: "theWorld.hud.timeNight", icon: "moon", tone: "indigo" },
  realtime: { key: "theWorld.hud.timeRealtime", icon: "clock", tone: "cerulean" },
};

function stripSpeechTag(text: string): string {
  return text.replace(/^\[[a-z_-]+\]\s*/i, "").trim();
}

function formatGazetteRelativeTime(
  timestamp: number,
  t: ReturnType<typeof getWorldT>,
): string {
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

function formatGazetteDate(locale: ConsoleLocale | undefined): string {
  const tag = locale === "en" ? "en-US" : "ko-KR";
  try {
    return new Intl.DateTimeFormat(tag, {
      year: "numeric",
      month: "long",
      day: "numeric",
      weekday: "short",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function resolveDigestLine(
  actor: WorldActorSpec,
  village: WorldVillageSpec | undefined,
  t: ReturnType<typeof getWorldT>,
  locale: ConsoleLocale | undefined,
): string {
  const status = resolveCommodoreStatusFromActor(actor);
  if (status.kind !== "idle") {
    return formatCommodoreStatusLabel(status, locale);
  }
  if (village) {
    if (village.districts.length > 0) {
      const shown = village.districts.slice(0, 2).map((d) => d.label).join(", ");
      const more = village.districts.length - 2;
      const districtsText = more > 0
        ? t("theWorld.gazette.digestVillageMore", { list: shown, more })
        : shown;
      return t("theWorld.gazette.digestVillageSummary", {
        tier: village.overallTier,
        districts: districtsText,
      });
    }
    return t("theWorld.gazette.digestNoDistricts", { tier: village.overallTier });
  }
  if (actor.initialSpeech) {
    const cleaned = stripSpeechTag(actor.initialSpeech);
    if (cleaned) return cleaned;
  }
  return formatCommodoreStatusLabel(status, locale);
}

function resolveBriefStatusText(
  actor: WorldActorSpec,
  locale: ConsoleLocale | undefined,
): string {
  return formatCommodoreStatusLabel(resolveCommodoreStatusFromActor(actor), locale);
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 폴백 복사 경로 시도
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * 「오늘의 초원 일보 (Fleet Daily Gazette)」 프로스트 글래스 신문형 브리핑 모달.
 *
 * - 오늘 날짜 · 현재 날씨/시간대 무드 배지 · 4개 핵심 KPI(완료 작전 · 활성 마을 · 총 파일/폴더 · 최고 성장 MVP)
 * - 최근 완료 보고 목록 및 사령관별 한 줄 현황 다이제스트(클릭 시 즉시 워프 또는 대화 오픈)
 * - 보안 불변식: 원시 파일시스템 `path`는 절대 노출하지 않는다.
 */
export const WorldGazette = memo(function WorldGazette({
  open = true,
  snapshot,
  questData,
  reportItems,
  focusTodaySessions,
  weatherMode: weatherModeProp,
  timeMode: timeModeProp,
  locale,
  onWarpToVillage,
  onTalkToCommodore,
  onOpenPhotoStudio,
  onOpenTrophyHall,
  onStatusBanner,
  onClose,
}: WorldGazetteProps) {
  const store = useWorldStore();
  const t = getWorldT(locale);
  const [copiedBrief, setCopiedBrief] = useState(false);
  const [articlesHasMoreBelow, setArticlesHasMoreBelow] = useState(false);
  const [digestHasMoreBelow, setDigestHasMoreBelow] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const articlesListRef = useRef<HTMLDivElement | null>(null);
  const digestListRef = useRef<HTMLDivElement | null>(null);
  const activeWeather = weatherModeProp ?? store.weatherMode;
  const activeTime = timeModeProp ?? store.timeMode;
  const effectiveFocusSessions = focusTodaySessions ?? store.focusTodaySessions;
  const weatherMeta = WEATHER_META[activeWeather];
  const timeMeta = TIME_META[activeTime];

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);

  usePopupDismiss({
    open,
    surfaceRef: panelRef,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "outside" && event?.target !== backdropRef.current) return;
      onClose();
    },
  });

  const dateLabel = useMemo(() => formatGazetteDate(locale), [locale]);

  const rankedVillages = useMemo(
    () => rankVillagesByActivity(snapshot.villages, questData),
    [questData, snapshot.villages],
  );

  const { actorById, actorByCommodoreId } = useMemo(() => {
    const byId = new Map<string, WorldActorSpec>();
    const byCommodore = new Map<string, WorldActorSpec>();
    for (const actor of snapshot.actors) {
      byId.set(actor.id, actor);
      if (actor.role === "commodore" && actor.commodoreId) {
        byCommodore.set(actor.commodoreId, actor);
      }
    }
    return { actorById: byId, actorByCommodoreId: byCommodore };
  }, [snapshot.actors]);

  const rankedByCommodore = useMemo(() => {
    const map = new Map<string, WorldRankedVillageEntry>();
    for (const entry of rankedVillages) {
      map.set(entry.village.commodoreId, entry);
    }
    return map;
  }, [rankedVillages]);

  const metrics = useMemo(() => {
    const villages = snapshot.villages;
    const theaterSummary = aggregateWorldTheaters(villages);
    const totalEntries = theaterSummary.uniqueTotalEntries;
    const villageCompleted = villages.reduce((sum, v) => sum + v.completedObjectiveCount, 0);
    const completedOps = Math.max(questData?.completedMissions.length ?? 0, villageCompleted);
    const mvpEntry = rankedVillages[0] ?? null;
    return {
      completedOps,
      villageCount: villages.length,
      totalEntries,
      uniqueDistrictCount: theaterSummary.uniqueDistrictCount,
      assignedDistrictCount: theaterSummary.assignedDistrictCount,
      hasSharedTheaters: theaterSummary.hasSharedTheaters,
      mvpEntry,
    };
  }, [questData?.completedMissions.length, rankedVillages, snapshot.villages]);

  const commodores = useMemo(() => {
    const list = snapshot.actors.filter((actor) => actor.role === "commodore");
    return [...list].sort((a, b) => {
      const aRank = a.commodoreId ? rankedByCommodore.get(a.commodoreId)?.activityRank : undefined;
      const bRank = b.commodoreId ? rankedByCommodore.get(b.commodoreId)?.activityRank : undefined;
      const aLevel = aRank?.level ?? 0;
      const bLevel = bRank?.level ?? 0;
      if (bLevel !== aLevel) return bLevel - aLevel;
      const aScore = aRank?.score ?? 0;
      const bScore = bRank?.score ?? 0;
      if (bScore !== aScore) return bScore - aScore;
      return (bRank?.territoryTier ?? 0) - (aRank?.territoryTier ?? 0);
    });
  }, [rankedByCommodore, snapshot.actors]);

  const villageByCommodore = useMemo(() => {
    const map = new Map<string, WorldVillageSpec>();
    for (const v of snapshot.villages) {
      map.set(v.commodoreId, v);
    }
    return map;
  }, [snapshot.villages]);

  const highlightStats = useMemo(() => {
    const stampsCount = store.unlockedStamps.length;
    const caughtSpecies = Object.values(store.caughtFishCounts).filter((n) => n > 0).length;
    const totalCatches = Object.values(store.caughtFishCounts).reduce((sum, n) => sum + n, 0);
    return { stampsCount, caughtSpecies, totalCatches };
  }, [store.caughtFishCounts, store.unlockedStamps.length]);

  const articles = useMemo(
    () =>
      buildGazetteArticles({
        snapshot,
        questData,
        reportItems,
        focusTodaySessions: effectiveFocusSessions,
        unlockedStampsCount: highlightStats.stampsCount,
        totalStampsCount: 8,
        caughtFishCounts: store.caughtFishCounts,
        t,
      }),
    [
      effectiveFocusSessions,
      highlightStats.stampsCount,
      questData,
      reportItems,
      snapshot,
      store.caughtFishCounts,
      t,
    ],
  );

  const updateArticlesScrollHint = useCallback(() => {
    const el = articlesListRef.current;
    if (!el) {
      setArticlesHasMoreBelow(false);
      return;
    }
    setArticlesHasMoreBelow(el.scrollHeight - el.clientHeight - el.scrollTop > 6);
  }, []);

  const updateDigestScrollHint = useCallback(() => {
    const el = digestListRef.current;
    if (!el) {
      setDigestHasMoreBelow(false);
      return;
    }
    setDigestHasMoreBelow(el.scrollHeight - el.clientHeight - el.scrollTop > 6);
  }, []);

  useEffect(() => {
    if (!open) {
      setArticlesHasMoreBelow(false);
      setDigestHasMoreBelow(false);
      return;
    }
    const syncHints = () => {
      updateArticlesScrollHint();
      updateDigestScrollHint();
    };
    const id = window.requestAnimationFrame(syncHints);
    window.addEventListener("resize", syncHints);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(syncHints);
      if (articlesListRef.current) observer.observe(articlesListRef.current);
      if (digestListRef.current) observer.observe(digestListRef.current);
    }
    return () => {
      window.cancelAnimationFrame(id);
      window.removeEventListener("resize", syncHints);
      observer?.disconnect();
    };
  }, [articles.length, commodores.length, open, updateArticlesScrollHint, updateDigestScrollHint]);

  const handleCopyDailyBrief = useCallback(() => {
    playDistrictSelect();
    const activeGoalsCount = snapshot.villages.reduce((sum, v) => sum + v.activeObjectiveCount, 0);
    const pendingAsksCount = questData?.asks.length
      ?? snapshot.villages.reduce((sum, v) => sum + v.openAsksCount, 0);
    const markdown = buildGazetteMarkdownBrief({
      dateLabel,
      villageCount: metrics.villageCount,
      completedOps: metrics.completedOps,
      activeGoalsCount,
      pendingAsksCount,
      totalEntries: metrics.totalEntries,
      focusTodaySessions: effectiveFocusSessions,
      topRanked: metrics.mvpEntry,
      articles,
      commodoreRows: commodores.map((actor) => {
        const village = actor.commodoreId ? villageByCommodore.get(actor.commodoreId) : undefined;
        const rank = village ? (rankedByCommodore.get(village.commodoreId)?.activityRank ?? computeVillageActivityRank(village, questData)) : undefined;
        return {
          actor,
          status: resolveBriefStatusText(actor, locale),
          digest: resolveDigestLine(actor, village, t, locale),
          activityLevel: rank?.level,
          territoryTier: village?.overallTier,
        };
      }),
      t,
    });
    void copyTextToClipboard(markdown).then((ok) => {
      if (ok) {
        setCopiedBrief(true);
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedBrief(false);
        }, 2_200);
        onStatusBanner?.(t("theWorld.gazette.copyBriefToast"));
      } else {
        onStatusBanner?.(t("theWorld.gazette.copyBriefFailedToast"));
      }
    });
  }, [articles, commodores, dateLabel, effectiveFocusSessions, locale, metrics, onStatusBanner, questData, rankedByCommodore, snapshot.villages, t, villageByCommodore]);

  if (!open) return null;

  const handleWarpVillage = (village: WorldVillageSpec) => {
    playDistrictSelect();
    onClose();
    if (onWarpToVillage) {
      onWarpToVillage(village);
    } else {
      requestWorldTeleport(village.x, village.z);
    }
  };

  const handleTalkActor = (actorId: string) => {
    playDistrictSelect();
    onClose();
    if (onTalkToCommodore) {
      onTalkToCommodore(actorId);
    } else {
      openActorDialogue(actorId);
    }
  };

  return (
    <div
      ref={backdropRef}
      className="the-world-panel-backdrop"
      role="presentation"
      onPointerDown={(e) => {
        e.stopPropagation();
      }}
    >
      <section
        ref={panelRef}
        className="the-world-panel the-world-gazette-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("theWorld.gazette.aria")}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <div className="the-world-crest" aria-hidden="true" />

        <header className="the-world-panel-head the-world-gazette-head">
          <div className="the-world-dialogue-speaker">
            <span className="the-world-qb-emblem" aria-hidden="true">
              <WorldIcon name="gazette" size={18} tone="amber" />
            </span>
            <div>
              <div className="the-world-gazette-masthead-row">
                <h2 className="the-world-dialogue-name">{t("theWorld.gazette.title")}</h2>
                <span className="the-world-gazette-date-pill">{dateLabel}</span>
              </div>
              <p className="the-world-dialogue-role">{t("theWorld.gazette.subtitle")}</p>
            </div>
          </div>

          <div className="the-world-gazette-head-right">
            <span className="the-world-gazette-mood-pill">
              <WorldIcon name={weatherMeta.icon} size={12} tone={weatherMeta.tone} />
              <span>{t(weatherMeta.key)}</span>
            </span>
            <span className="the-world-gazette-mood-pill">
              <WorldIcon name={timeMeta.icon} size={12} tone={timeMeta.tone} />
              <span>{t(timeMeta.key)}</span>
            </span>
            <button
              type="button"
              className="the-world-chat-icon-btn"
              aria-label={t("theWorld.gazette.closeAria")}
              onClick={onClose}
            >
              <WorldIcon name="close" size={15} />
            </button>
          </div>
        </header>

        <div className="the-world-panel-body the-world-gazette-body">
          {/* 상단 4 KPI 스트립 */}
          <div className="the-world-gazette-kpis">
            <div className="the-world-gazette-kpi">
              <span className="the-world-gazette-kpi-label">
                <WorldIcon name="trophy" size={12} tone="amber" />
                <span>{t("theWorld.gazette.kpiCompleted")}</span>
              </span>
              <strong className="the-world-gazette-kpi-value">{metrics.completedOps}</strong>
            </div>

            <div className="the-world-gazette-kpi">
              <span className="the-world-gazette-kpi-label">
                <WorldIcon name="warRoom" size={12} tone="teal" />
                <span>{t("theWorld.gazette.kpiVillages")}</span>
              </span>
              <strong className="the-world-gazette-kpi-value">{metrics.villageCount}</strong>
            </div>

            <div className="the-world-gazette-kpi">
              <span className="the-world-gazette-kpi-label">
                <WorldIcon name="scroll" size={12} tone="cerulean" />
                <span>{t("theWorld.gazette.kpiEntries")}</span>
              </span>
              <strong className="the-world-gazette-kpi-value">{metrics.totalEntries.toLocaleString()}</strong>
              {metrics.hasSharedTheaters ? (
                <span className="the-world-gazette-kpi-hint">
                  {t("theWorld.gazette.kpiEntriesSharedHint", {
                    unique: metrics.uniqueDistrictCount,
                    assigned: metrics.assignedDistrictCount,
                  })}
                </span>
              ) : null}
            </div>

            {metrics.mvpEntry ? (
              <button
                type="button"
                className="the-world-gazette-kpi is-mvp"
                data-tone={metrics.mvpEntry.village.tone}
                aria-label={t("theWorld.gazette.mvpWarpAria", { name: metrics.mvpEntry.village.label })}
                onMouseEnter={() => playDistrictHover()}
                onClick={() => handleWarpVillage(metrics.mvpEntry!.village)}
              >
                <span className="the-world-gazette-kpi-label">
                  <WorldIcon name="crown" size={12} tone="amber" />
                  <span>{t("theWorld.gazette.kpiMvp")}</span>
                </span>
                <strong className="the-world-gazette-kpi-mvp-name">
                  <span>{metrics.mvpEntry.village.label}</span>
                  <span className="the-world-gazette-tier-chip">Lv.{metrics.mvpEntry.activityRank.level}</span>
                  <span className="the-world-gazette-tier-chip is-territory">T{metrics.mvpEntry.village.overallTier}</span>
                </strong>
                <span className="the-world-gazette-kpi-hint">
                  <WorldIcon name="compass" size={11} tone="amber" />
                  <span>{t("theWorld.gazette.kpiMvpWarpHint")}</span>
                </span>
              </button>
            ) : (
              <div className="the-world-gazette-kpi">
                <span className="the-world-gazette-kpi-label">
                  <WorldIcon name="crown" size={12} tone="amber" />
                  <span>{t("theWorld.gazette.kpiMvp")}</span>
                </span>
                <span className="the-world-gazette-kpi-empty">{t("theWorld.gazette.kpiMvpEmpty")}</span>
              </div>
            )}
          </div>

          {/* 오늘의 함대 하이라이트 요약 카드 */}
          <div className="the-world-gazette-highlight">
            <div className="the-world-gazette-highlight-copy">
              <div className="the-world-gazette-highlight-kicker">
                <WorldIcon name="sparkle" size={13} tone="amber" />
                <span>{t("theWorld.gazette.highlightTitle")}</span>
              </div>
              <div className="the-world-gazette-highlight-pills">
                <span className="the-world-gazette-highlight-chip">
                  <WorldIcon name="trophy" size={11} tone="amber" />
                  <span>{t("theWorld.gazette.highlightStamps", { count: highlightStats.stampsCount, total: 8 })}</span>
                </span>
                {(questData?.trophyHall?.totalMergedPrCount ?? 0) > 0 ? (
                  <span className="the-world-gazette-highlight-chip is-deliverable-merged" data-gazette-merged-pr-chip="true">
                    <WorldIcon name="trophy" size={11} tone="moss" />
                    <span>{t("theWorld.gazette.mergedPrChip", { count: questData?.trophyHall?.totalMergedPrCount ?? 0 })}</span>
                  </span>
                ) : null}
                {(questData?.trophyHall?.totalEvidenceCount ?? 0) > 0 ? (
                  <span className="the-world-gazette-highlight-chip is-deliverable-evidence" data-gazette-evidence-chip="true">
                    <WorldIcon name="scroll" size={11} tone="cerulean" />
                    <span>{t("theWorld.gazette.sealedReportChip", { count: questData?.trophyHall?.totalEvidenceCount ?? 0 })}</span>
                  </span>
                ) : null}
                {(questData?.trophyHall?.totalOpenFollowupCount ?? 0) > 0 ? (
                  <span className="the-world-gazette-highlight-chip is-deliverable-followup" data-gazette-followup-chip="true">
                    <WorldIcon name="sparkle" size={11} tone="amber" />
                    <span>{t("theWorld.gazette.openFollowupChip", { count: questData?.trophyHall?.totalOpenFollowupCount ?? 0 })}</span>
                  </span>
                ) : null}
                <span className="the-world-gazette-highlight-chip">
                  <WorldIcon name="sparkle" size={11} tone="teal" />
                  <span>{t("theWorld.gazette.highlightFish", { species: highlightStats.caughtSpecies, total: highlightStats.totalCatches })}</span>
                </span>
                {effectiveFocusSessions > 0 ? (
                  <span className="the-world-gazette-highlight-chip">
                    <WorldIcon name="clock" size={11} tone="teal" />
                    <span>{t("theWorld.gazette.highlightFocus", { count: effectiveFocusSessions })}</span>
                  </span>
                ) : null}
                {metrics.mvpEntry ? (
                  <span className="the-world-gazette-highlight-chip is-mvp">
                    <WorldIcon name="crown" size={11} tone="amber" />
                    <span>
                      {t("theWorld.gazette.highlightMvp", {
                        name: metrics.mvpEntry.village.label,
                        level: metrics.mvpEntry.activityRank.level,
                        tier: metrics.mvpEntry.village.overallTier,
                      })}
                    </span>
                  </span>
                ) : null}
              </div>
            </div>
            <div className="the-world-gazette-highlight-actions">
              <button
                type="button"
                className={`the-world-btn${copiedBrief ? " is-active" : ""}`}
                aria-label={t("theWorld.gazette.copyBriefAria")}
                onClick={handleCopyDailyBrief}
              >
                <WorldIcon name={copiedBrief ? "sparkle" : "scroll"} size={13} tone={copiedBrief ? "amber" : "cerulean"} />
                <span>{copiedBrief ? t("theWorld.gazette.copyBriefDone") : t("theWorld.gazette.copyBriefBtn")}</span>
              </button>
              {onOpenTrophyHall ? (
                <button
                  type="button"
                  className="the-world-btn"
                  data-gazette-open-trophy="true"
                  aria-label={t("theWorld.gazette.openTrophyHallAria")}
                  onClick={() => {
                    playDistrictSelect();
                    onClose();
                    onOpenTrophyHall(null, null);
                  }}
                >
                  <WorldIcon name="trophy" size={13} tone="amber" />
                  <span>{t("theWorld.gazette.openTrophyHallBtn")}</span>
                </button>
              ) : null}
              {onOpenPhotoStudio ? (
                <button
                  type="button"
                  className="the-world-btn is-active"
                  onClick={() => {
                    playDistrictSelect();
                    onClose();
                    onOpenPhotoStudio();
                  }}
                >
                  <WorldIcon name="camera" size={13} tone="amber" />
                  <span>{t("theWorld.gazette.highlightPhotoBtn")}</span>
                </button>
              ) : null}
            </div>
          </div>

          {/* 2컬럼 기사 본문: 최근 보고/완료 작전 + 사령관별 한 줄 현황 */}
          <div className="the-world-gazette-columns">
            <section className="the-world-gazette-col">
              <div className="the-world-gazette-section-head">
                <WorldIcon name="confetti" size={13} tone="amber" />
                <h3 className="the-world-qb-section-title">{t("theWorld.gazette.dispatchesHeading")}</h3>
                <span className="the-world-district-objectives-count">{articles.length}</span>
              </div>

              {articles.length === 0 ? (
                <div className="the-world-gazette-empty">
                  <WorldIcon name="sparkle" size={15} tone="amber" />
                  <span>{t("theWorld.gazette.dispatchesEmpty")}</span>
                </div>
              ) : (
                <div className={`the-world-wr-ranking-wrap${articlesHasMoreBelow ? " is-scrollable-bottom" : ""}`}>
                  <div
                    ref={articlesListRef}
                    className="the-world-gazette-list"
                    onScroll={updateArticlesScrollHint}
                  >
                    {articles.map((article, articleIndex) => {
                    const iconMeta = ARTICLE_ICON_META[article.kind];
                    const articleActor =
                      articleIndex < GAZETTE_ARTICLE_AVATAR_CAP
                        ? (
                            (article.actorId ? actorById.get(article.actorId) : undefined)
                            ?? (article.commodoreId ? actorByCommodoreId.get(article.commodoreId) : undefined)
                            ?? (article.village?.commodoreId ? actorByCommodoreId.get(article.village.commodoreId) : undefined)
                          )
                        : undefined;
                    const canNavigate = Boolean(article.actorId || article.village);
                    const handleActivate = () => {
                      if (article.kind === "mvp" && article.village) {
                        handleWarpVillage(article.village);
                      } else if (article.actorId) {
                        handleTalkActor(article.actorId);
                      } else if (article.village) {
                        handleWarpVillage(article.village);
                      }
                    };
                    return (
                      <div
                        key={article.id}
                        className={`the-world-gazette-row is-article-${article.kind}${canNavigate ? "" : " is-digest-row"}`}
                        data-tone={article.tone}
                        role={canNavigate ? "button" : undefined}
                        tabIndex={canNavigate ? 0 : undefined}
                        onMouseEnter={() => {
                          if (canNavigate) playDistrictHover();
                        }}
                        onClick={(e) => {
                          if ((e.target as HTMLElement).closest("a, button")) return;
                          if (article.kind === "completed" && onOpenTrophyHall) {
                            playDistrictSelect();
                            onClose();
                            onOpenTrophyHall(article.commodoreId ?? article.village?.commodoreId ?? null, null);
                            return;
                          }
                          if (canNavigate) handleActivate();
                        }}
                        onKeyDown={(e) => {
                          if (!canNavigate || e.target !== e.currentTarget) return;
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            handleActivate();
                          }
                        }}
                      >
                        {articleActor ? (
                          <span className="the-world-gazette-avatar" aria-hidden="true">
                            <MongleAvatar
                              base={articleActor.baseId}
                              tone={articleActor.tone}
                              role={articleActor.role}
                              state={articleActor.state}
                              activity={articleActor.activity}
                              size={16}
                              label={articleActor.name}
                              hideBadge
                              placement="transcript"
                              decorative
                            />
                          </span>
                        ) : (
                          <span className="the-world-gazette-tone-dot" data-tone={article.tone} aria-hidden="true" />
                        )}
                        <div className="the-world-gazette-row-copy">
                          <div className="the-world-gazette-row-top">
                            <span className="the-world-gazette-row-title">{article.headline}</span>
                            <span className={`the-world-gazette-kind-pill is-${article.kind}`}>
                              {article.badge}
                            </span>
                            {article.at ? (
                              <span className="the-world-gazette-dispatch-time">
                                {formatGazetteRelativeTime(article.at, t)}
                              </span>
                            ) : null}
                          </div>
                          {article.summary ? (
                            <span className="the-world-gazette-dispatch-summary">
                              <WorldInlineMarkdown text={article.summary} />
                            </span>
                          ) : null}
                          {article.meta ? (
                            <span className="the-world-gazette-row-meta">{article.meta}</span>
                          ) : null}
                          {article.kind === "completed" && (
                            (article.mergedPrCount ?? 0) > 0
                            || (article.openPrCount ?? 0) > 0
                            || (article.evidenceCount ?? 0) > 0
                            || (article.openFollowupCount ?? 0) > 0
                            || Boolean(onOpenTrophyHall)
                          ) ? (
                            <div className="the-world-deliverable-badges" data-gazette-deliverable-badges="true">
                              {(article.mergedPrCount ?? 0) > 0 ? (
                                <span className="the-world-deliverable-badge is-merged">
                                  {t("theWorld.deliverables.badgeMergedPr", { count: article.mergedPrCount ?? 0 })}
                                </span>
                              ) : null}
                              {(article.openPrCount ?? 0) > 0 ? (
                                <span className="the-world-deliverable-badge is-open-pr">
                                  {t("theWorld.deliverables.badgeOpenPr", { count: article.openPrCount ?? 0 })}
                                </span>
                              ) : null}
                              {(article.evidenceCount ?? 0) > 0 ? (
                                <span className="the-world-deliverable-badge is-evidence">
                                  {t("theWorld.deliverables.badgeSealedReport", { count: article.evidenceCount ?? 0 })}
                                </span>
                              ) : null}
                              {(article.openFollowupCount ?? 0) > 0 ? (
                                <span className="the-world-deliverable-badge is-followup">
                                  {t("theWorld.deliverables.badgeFollowups", { count: article.openFollowupCount ?? 0 })}
                                </span>
                              ) : null}
                              {onOpenTrophyHall ? (
                                <button
                                  type="button"
                                  className="the-world-deliverable-jump"
                                  data-gazette-article-trophy={article.commodoreId ?? article.village?.commodoreId ?? ""}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    playDistrictSelect();
                                    onClose();
                                    onOpenTrophyHall(article.commodoreId ?? article.village?.commodoreId ?? null, null);
                                  }}
                                >
                                  <WorldIcon name="trophy" size={11} tone="amber" />
                                  <span>{t("theWorld.deliverables.openTrophyHallShort")}</span>
                                </button>
                              ) : null}
                            </div>
                          ) : null}
                          {article.links.length > 0 ? (
                            <div className="the-world-gazette-article-links">
                              {article.links.map((link) => (
                                <a
                                  key={link.url}
                                  href={link.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="the-world-gazette-link-chip"
                                  aria-label={t("theWorld.gazette.openLinkAria", { label: link.label })}
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <span>{link.label}</span>
                                </a>
                              ))}
                            </div>
                          ) : null}
                        </div>
                        <WorldIcon name={iconMeta.icon} size={13} tone={iconMeta.tone} />
                      </div>
                    );
                  })}
                  </div>
                  {articlesHasMoreBelow ? (
                    <button
                      type="button"
                      className="the-world-fast-travel-fade"
                      onClick={() => {
                        articlesListRef.current?.scrollBy({ top: 180, behavior: "smooth" });
                      }}
                    >
                      <span>{t("theWorld.fastTravel.moreBelow")} ▾</span>
                    </button>
                  ) : null}
                </div>
              )}
            </section>

            <section className="the-world-gazette-col">
              <div className="the-world-gazette-section-head">
                <WorldIcon name="commodore" size={13} tone="cerulean" />
                <h3 className="the-world-qb-section-title">{t("theWorld.gazette.digestHeading")}</h3>
                <span className="the-world-district-objectives-count">{commodores.length}</span>
              </div>

              {commodores.length === 0 ? (
                <div className="the-world-gazette-empty">
                  <WorldIcon name="commodore" size={15} tone="cerulean" />
                  <span>{t("theWorld.gazette.digestEmpty")}</span>
                </div>
              ) : (
                <div className={`the-world-wr-ranking-wrap${digestHasMoreBelow ? " is-scrollable-bottom" : ""}`}>
                  <div
                    ref={digestListRef}
                    className="the-world-gazette-list"
                    onScroll={updateDigestScrollHint}
                  >
                    {commodores.map((actor) => {
                      const village = actor.commodoreId ? villageByCommodore.get(actor.commodoreId) : undefined;
                      const resolvedStatus = resolveCommodoreStatusFromActor(actor);
                      const rank = village
                        ? (rankedByCommodore.get(village.commodoreId)?.activityRank ?? computeVillageActivityRank(village, questData))
                        : undefined;
                      const digestLine = resolveDigestLine(actor, village, t, locale);
                      const statusClass = resolvedStatus.kind === "decision"
                        ? " is-attention"
                        : resolvedStatus.kind === "running" || resolvedStatus.kind === "queued"
                          ? " is-working"
                          : "";
                      return (
                        <div
                          key={actor.id}
                          className={`the-world-gazette-row is-digest-row${statusClass}`}
                          data-tone={actor.tone}
                        >
                          <span className="the-world-gazette-avatar" aria-hidden="true">
                            <MongleAvatar
                              base={actor.baseId}
                              tone={actor.tone}
                              role={actor.role}
                              state={actor.state}
                              activity={actor.activity}
                              size={18}
                              label={actor.name}
                              hideBadge
                              placement="transcript"
                              decorative
                            />
                          </span>
                          <div className="the-world-gazette-row-copy">
                            <div className="the-world-gazette-row-top">
                              <span className="the-world-gazette-row-title">{actor.name}</span>
                            </div>
                            <div className="the-world-gazette-row-sub">
                              {village && rank ? (
                                <span className="the-world-gazette-row-chips">
                                  <span className="the-world-gazette-mini-chip is-activity">
                                    {t("theWorld.activityRank.badge", { level: rank.level })}
                                  </span>
                                  <span className="the-world-gazette-mini-chip">
                                    {t("theWorld.territory.badge", { tier: village.overallTier })}
                                  </span>
                                  {rank.completedCount > 0 ? (
                                    <span className="the-world-gazette-mini-chip is-done">
                                      {t("theWorld.gazette.doneCount", { count: rank.completedCount })}
                                    </span>
                                  ) : null}
                                </span>
                              ) : null}
                              <span className="the-world-gazette-row-meta">{digestLine}</span>
                            </div>
                          </div>
                          <div className="the-world-gazette-row-actions">
                            {village ? (
                              <button
                                type="button"
                                className="the-world-gazette-action-pill"
                                aria-label={t("theWorld.gazette.digestWarpAria", { name: actor.name })}
                                onMouseEnter={() => playDistrictHover()}
                                onClick={() => handleWarpVillage(village)}
                              >
                                <WorldIcon name="compass" size={11} tone="teal" />
                                <span>{t("theWorld.gazette.digestWarp")}</span>
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="the-world-gazette-talk-pill"
                              aria-label={t("theWorld.gazette.digestTalkAria", { name: actor.name })}
                              onMouseEnter={() => playDistrictHover()}
                              onClick={() => handleTalkActor(actor.id)}
                            >
                              <WorldIcon name="chat" size={11} tone={actor.needsAttention ? "amber" : "cerulean"} />
                              <span>{t("theWorld.gazette.digestTalk")}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {digestHasMoreBelow ? (
                    <button
                      type="button"
                      className="the-world-fast-travel-fade"
                      onClick={() => {
                        digestListRef.current?.scrollBy({ top: 180, behavior: "smooth" });
                      }}
                    >
                      <span>{t("theWorld.fastTravel.moreBelow")} ▾</span>
                    </button>
                  ) : null}
                </div>
              )}
            </section>
          </div>
        </div>
      </section>
    </div>
  );
});
