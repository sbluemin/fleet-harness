import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { formatCommodoreStatusLabel, resolveCommodoreStatusFromActor } from "../../../shared/commodore-status-projection.js";
import { rankVillagesByActivity } from "../../../shared/world-activity-rank.js";
import {
  buildGazetteArticles,
  buildGazetteMarkdownBrief,
  type WorldGazetteArticle,
  type WorldGazetteArticleKind,
} from "../../../shared/world-gazette-articles.js";
import { aggregateWorldTheaters } from "../../../shared/world-theater-aggregation.js";
import type {
  WorldActorSpec,
  WorldQuestBoardData,
  WorldSnapshot,
  WorldTimeMode,
  WorldTrophyHallSection,
  WorldVillageSpec,
  WorldWeatherMode,
} from "../../../shared/world-types.js";
import { playDistrictHover, playDistrictSelect } from "../../engine/world-audio.js";
import { getWorldT } from "../../i18n/index.js";
import { openActorDialogue, requestWorldTeleport, useWorldStore } from "../../world-store.js";
import { KitButton, KitPage, KitPips } from "../kit/world-kit.js";
import type { WorldMailboxItem } from "../world-mailbox-items.js";
import { formatRelativeTime, indexCommodoreActors, WEATHER_MODES } from "../world-panel-data.js";
import { PageFace } from "./page-parts.js";

/** 신문 한 장에 갈래마다 싣는 기사 수. */
const ARTICLES_PER_KIND = 8;
const TOTAL_STAMPS = 8;

export interface WorldGazettePageProps {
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
  /** 대화, 마을 가기, 사진처럼 월드로 옮겨 가는 버튼이 창부터 닫는다. */
  readonly onClose: () => void;
}

function formatGazetteDate(locale: ConsoleLocale | undefined): string {
  return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "ko-KR", { year: "numeric", month: "long", day: "numeric", weekday: "long" }).format(new Date());
}

/** 복사하는 글에 사령관마다 한 줄로 적는 지금 모습. */
function digestLine(actor: WorldActorSpec, village: WorldVillageSpec | undefined, t: ReturnType<typeof getWorldT>, locale: ConsoleLocale | undefined): string {
  const status = resolveCommodoreStatusFromActor(actor);
  if (status.kind === "idle" && village) {
    if (village.districts.length === 0) return t("theWorld.gazette.digestNoDistricts", { tier: village.overallTier });
    const list = village.districts.slice(0, 2).map((d) => d.label).join(", ");
    const more = village.districts.length - 2;
    return t("theWorld.gazette.digestVillageSummary", {
      tier: village.overallTier,
      districts: more > 0 ? t("theWorld.gazette.digestVillageMore", { list, more }) : list,
    });
  }
  const speech = status.kind === "idle" ? actor.initialSpeech?.replace(/^\[[a-z_-]+\]\s*/i, "").trim() : "";
  return speech || formatCommodoreStatusLabel(status, locale);
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 아래의 옛 복사 경로로 다시 해 본다.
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

/** 함대 창의 「일보」 화면: 가장 바쁜 사령관의 머리기사와 두 단의 짧은 기사. 원시 `path`는 싣지 않는다. */
export const WorldGazettePage = memo(function WorldGazettePage({
  snapshot,
  questData,
  reportItems,
  focusTodaySessions,
  weatherMode,
  locale,
  onWarpToVillage,
  onTalkToCommodore,
  onOpenPhotoStudio,
  onOpenTrophyHall,
  onStatusBanner,
  onClose,
}: WorldGazettePageProps) {
  const store = useWorldStore();
  const t = getWorldT(locale);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

  const dateLabel = useMemo(() => formatGazetteDate(locale), [locale]);
  const weather = WEATHER_MODES.find((mode) => mode.id === (weatherMode ?? store.weatherMode));
  const actorById = useMemo(() => new Map(snapshot.actors.map((actor) => [actor.id, actor])), [snapshot.actors]);
  const actorByCommodoreId = useMemo(() => indexCommodoreActors(snapshot.actors), [snapshot.actors]);
  const ranked = useMemo(() => rankVillagesByActivity(snapshot.villages, questData), [questData, snapshot.villages]);
  const completedCount = Math.max(questData?.completedMissions.length ?? 0, snapshot.villages.reduce((sum, v) => sum + v.completedObjectiveCount, 0));
  const mergedPrCount = questData?.trophyHall?.totalMergedPrCount ?? 0;

  const buildArticles = useCallback((perKind?: number) => buildGazetteArticles({
    snapshot,
    questData,
    reportItems,
    focusTodaySessions: focusTodaySessions ?? store.focusTodaySessions,
    unlockedStampsCount: store.unlockedStamps.length,
    totalStampsCount: TOTAL_STAMPS,
    caughtFishCounts: store.caughtFishCounts,
    perKind,
    t,
  }), [focusTodaySessions, questData, reportItems, snapshot, store.caughtFishCounts, store.focusTodaySessions, store.unlockedStamps.length, t]);
  const articles = useMemo(() => buildArticles(ARTICLES_PER_KIND), [buildArticles]);

  const star = ranked[0] && ranked[0].activityRank.score > 0 ? ranked[0].village : null;
  const headline = useMemo(() => {
    if (!star) return t("theWorld.fleet2.news.quiet");
    const done = (questData?.completedMissions ?? [])
      .filter((m) => m.commodoreId === star.commodoreId)
      .sort((a, b) => (b.doneAt ?? b.activityAt) - (a.doneAt ?? a.activityAt))[0]?.title;
    const active = (questData?.activeMissions ?? [])
      .filter((m) => m.commodoreId === star.commodoreId)
      .sort((a, b) => b.activityAt - a.activityAt)[0]?.title;
    const name = star.label;
    if (done && active) return t("theWorld.fleet2.news.headBoth", { name, done, active });
    if (done) return t("theWorld.fleet2.news.headDone", { name, done });
    if (active) return t("theWorld.fleet2.news.headActive", { name, active });
    return t("theWorld.fleet2.news.headBusy", { name });
  }, [questData?.activeMissions, questData?.completedMissions, star, t]);

  const copyBrief = () => {
    playDistrictSelect();
    const rankByCommodore = new Map(ranked.map((entry) => [entry.village.commodoreId, entry]));
    const standing = (actor: WorldActorSpec) => rankByCommodore.get(actor.commodoreId ?? "")?.activityRank;
    const markdown = buildGazetteMarkdownBrief({
      dateLabel,
      villageCount: snapshot.villages.length,
      completedOps: completedCount,
      activeGoalsCount: snapshot.villages.reduce((sum, v) => sum + v.activeObjectiveCount, 0),
      pendingAsksCount: questData?.asks.length ?? snapshot.villages.reduce((sum, v) => sum + v.openAsksCount, 0),
      totalEntries: aggregateWorldTheaters(snapshot.villages).uniqueTotalEntries,
      focusTodaySessions: focusTodaySessions ?? store.focusTodaySessions,
      topRanked: ranked[0] ?? null,
      articles: buildArticles(),
      commodoreRows: [...actorByCommodoreId.values()]
        .sort((a, b) =>
          (standing(b)?.level ?? 0) - (standing(a)?.level ?? 0)
          || (standing(b)?.score ?? 0) - (standing(a)?.score ?? 0)
          || (standing(b)?.territoryTier ?? 0) - (standing(a)?.territoryTier ?? 0))
        .map((actor) => {
          const village = rankByCommodore.get(actor.commodoreId ?? "")?.village;
          return {
            actor,
            status: formatCommodoreStatusLabel(resolveCommodoreStatusFromActor(actor), locale),
            digest: digestLine(actor, village, t, locale),
            activityLevel: standing(actor)?.level,
            territoryTier: village?.overallTier,
          };
        }),
      t,
    });
    void copyTextToClipboard(markdown).then((ok) => {
      onStatusBanner?.(t(ok ? "theWorld.gazette.copyBriefToast" : "theWorld.gazette.copyBriefFailedToast"));
      if (!ok) return;
      setCopied(true);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2_200);
    });
  };

  const leave = (go: () => void) => {
    playDistrictSelect();
    onClose();
    go();
  };
  const goVillage = (village: WorldVillageSpec) => leave(() => (onWarpToVillage ? onWarpToVillage(village) : requestWorldTeleport(village.x, village.z)));
  const goTalk = (actorId: string) => leave(() => (onTalkToCommodore ? onTalkToCommodore(actorId) : openActorDialogue(actorId)));

  const readArticle = (article: WorldGazetteArticle): (() => void) | null => {
    if (article.kind === "completed" && onOpenTrophyHall) {
      return () => leave(() => onOpenTrophyHall(article.commodoreId ?? article.village?.commodoreId ?? null, null));
    }
    if (article.actorId) return () => goTalk(article.actorId!);
    return article.village ? () => goVillage(article.village!) : null;
  };

  const row = (article: WorldGazetteArticle, end: ReactNode) => {
    const read = readArticle(article);
    const actor = (article.actorId ? actorById.get(article.actorId) : undefined)
      ?? actorByCommodoreId.get(article.commodoreId ?? article.village?.commodoreId ?? "");
    const text = (
      <>
        <PageFace actor={actor} size={24} />
        <span className="twk-main twk-one">{article.kind === "report" ? <><b>{article.headline}</b> {article.summary}</> : article.headline}</span>
      </>
    );
    return (
      <div key={article.id} className="twk-row twk-news-row" data-gazette-article={article.kind}>
        {read
          ? <button type="button" className="twk-row-hit" title={article.headline} onMouseEnter={() => playDistrictHover()} onClick={read}>{text}</button>
          : <span className="twk-row-hit">{text}</span>}
        {article.links.length > 0 ? (
          <span className="twk-acts">
            {article.links.map((link) => (
              <a key={link.url} className="twk-btn is-sm" href={link.url} target="_blank" rel="noopener noreferrer" aria-label={t("theWorld.gazette.openLinkAria", { label: link.label })}>{link.label}</a>
            ))}
          </span>
        ) : null}
        {end}
      </div>
    );
  };

  const section = (title: string, kinds: readonly WorldGazetteArticleKind[], end: (article: WorldGazetteArticle) => ReactNode, more?: ReactNode) => {
    const list = articles.filter((article) => kinds.includes(article.kind));
    return list.length > 0 ? (
      <section>
        <div className="twk-news-cap"><h3 className="twk-cap">{title}</h3>{more}</div>
        {list.map((article) => row(article, end(article)))}
      </section>
    ) : null;
  };
  const ago = (article: WorldGazetteArticle) => (article.at ? <span className="twk-dim">{formatRelativeTime(article.at, t)}</span> : null);
  const diary = articles.find((article) => article.kind === "activity");

  return (
    <KitPage
      tools={(
        <>
          <span className="twk-sub twk-sp twk-one">{weather ? `${dateLabel}, ${t(weather.key)}` : dateLabel}</span>
          <KitButton icon={copied ? "check" : "note"} className="twk-news-tool" aria-label={t("theWorld.gazette.copyBriefAria")} title={t("theWorld.gazette.copyBriefAria")} onClick={copyBrief}>
            <span>{t(copied ? "theWorld.gazette.copyBriefDone" : "theWorld.fleet2.news.copy")}</span>
          </KitButton>
          {onOpenPhotoStudio ? <KitButton icon="camera" className="twk-news-tool" title={t("theWorld.fleet2.news.photo")} onClick={() => leave(onOpenPhotoStudio)}><span>{t("theWorld.fleet2.news.photo")}</span></KitButton> : null}
        </>
      )}
    >
      <div className="twk-body twk-scroll twk-news-body" data-testid="world-gazette-page">
        <header className={`twk-news-head${star ? "" : " is-quiet"}`}>
          {star ? (
            <button type="button" className="twk-news-star" data-gazette-star={star.commodoreId} aria-label={t("theWorld.fleet2.goVillage", { name: star.label })} title={t("theWorld.fleet2.goVillage", { name: star.label })} onClick={() => goVillage(star)}>
              <PageFace actor={actorByCommodoreId.get(star.commodoreId)} size={132} />
            </button>
          ) : null}
          <div>
            <h2>{headline}</h2>
            <p className="twk-sub">
              {t("theWorld.fleet2.news.sum", { count: completedCount })}
              {mergedPrCount > 0 ? ` ${t("theWorld.fleet2.news.sumPr", { count: mergedPrCount })}` : ""}
              {star ? ` ${t("theWorld.fleet2.news.sumStar", { name: star.label, count: star.districts.length })}` : ""}
            </p>
            {star ? <KitButton size="sm" tone="soft" icon="compass" onClick={() => goVillage(star)}>{t("theWorld.fleet2.goVillage", { name: star.label })}</KitButton> : null}
          </div>
        </header>
        <div className="twk-news-columns">
          <div>
            {section(t("theWorld.fleet2.news.waiting"), ["ask", "review"], (article) => (article.kind === "review" ? <span className="twk-dim">{t("theWorld.fleet2.news.review")}</span> : ago(article)))}
            {section(t("theWorld.fleet2.news.busy"), ["active"], ({ progressDone = 0, progressTotal = 0 }) => (
              progressTotal === 0 ? null : progressTotal <= 7 ? <KitPips done={progressDone} total={progressTotal} /> : <span className="twk-dim">{progressDone}/{progressTotal}</span>
            ))}
            {diary ? (
              <section>
                <h3 className="twk-cap">{t("theWorld.fleet2.news.diary")}</h3>
                <p className="twk-news-diary">{diary.summary}</p>
              </section>
            ) : null}
          </div>
          <div>
            {section(t("theWorld.fleet2.news.done"), ["completed"], ago, onOpenTrophyHall ? (
              <KitButton size="sm" data-gazette-open-trophy="true" aria-label={t("theWorld.gazette.openTrophyHallAria")} onClick={() => leave(() => onOpenTrophyHall(null, null))}>{t("theWorld.fleet2.news.all")}</KitButton>
            ) : null)}
            {section(t("theWorld.fleet2.news.reports"), ["report"], ago)}
          </div>
        </div>
      </div>
    </KitPage>
  );
});
