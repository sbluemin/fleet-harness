import type { Translate } from "@fleet-console/i18n";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";

import type { TheWorldMessageKey } from "../client/i18n/index.js";
import type { WorldMailboxItem } from "../client/surfaces/world-mailbox-items.js";
import {
  rankVillagesByActivity,
  type WorldRankedVillageEntry,
} from "./world-activity-rank.js";
import type {
  WorldActorSpec,
  WorldQuestBoardData,
  WorldSnapshot,
  WorldVillageSpec,
} from "./world-types.js";

/**
 * 단일 「함대 일보 (Fleet Gazette)」 실데이터 기사 파생 및 마크다운 요약 생성 모듈.
 *
 * 기존 퀘스트 게시판 '함대 신문'의 정적 Tier 반복 문구와 '오늘의 초원 일보'의 이중화를 해소하고,
 * 최근 완료 목표 · PR/링크 포함 보고 · 확인 대기 질문 · 진행 작전 진척 · 활약 MVP ·
 * 집중 타이머/스탬프/어류 기록 등 실제 데이터에서만 동적 기사를 파생한다.
 */

export interface WorldGazetteLink {
  readonly label: string;
  readonly url: string;
}

export type WorldGazetteArticleKind =
  | "ask"
  | "completed"
  | "review"
  | "report"
  | "active"
  | "mvp"
  | "activity";

export interface WorldGazetteArticle {
  readonly id: string;
  readonly kind: WorldGazetteArticleKind;
  readonly headline: string;
  readonly summary?: string | undefined;
  readonly meta?: string | undefined;
  readonly badge: string;
  readonly tone: IdentityTone;
  readonly at?: number | undefined;
  readonly commodoreId?: string | undefined;
  readonly actorId?: string | undefined;
  readonly village?: WorldVillageSpec | undefined;
  readonly mergedPrCount?: number | undefined;
  readonly openPrCount?: number | undefined;
  readonly evidenceCount?: number | undefined;
  readonly openFollowupCount?: number | undefined;
  readonly progressDone?: number | undefined;
  readonly progressTotal?: number | undefined;
  readonly links: readonly WorldGazetteLink[];
}

export interface BuildGazetteArticlesInput {
  readonly snapshot: WorldSnapshot;
  readonly questData?: WorldQuestBoardData | undefined;
  readonly reportItems?: readonly WorldMailboxItem[] | undefined;
  readonly focusTodaySessions?: number | undefined;
  readonly unlockedStampsCount?: number | undefined;
  readonly totalStampsCount?: number | undefined;
  readonly caughtFishCounts?: Readonly<Record<string, number>> | undefined;
  /** 갈래마다 싣는 기사 수. 없으면 복사하는 글에 맞춘 짧은 수다. */
  readonly perKind?: number | undefined;
  readonly t: Translate<TheWorldMessageKey>;
}

const MARKDOWN_LINK_RE = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
const BARE_URL_RE = /\bhttps?:\/\/[^\s<>()]+/g;

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function summarizeBareUrlLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const prMatch = parsed.pathname.match(/\/pull\/(\d+)/);
    if (prMatch) return `PR #${prMatch[1]}`;
    const issueMatch = parsed.pathname.match(/\/issues\/(\d+)/);
    if (issueMatch) return `#${issueMatch[1]}`;
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * 보고 텍스트에서 `[label](https://...)` 마크다운 링크와 원시 `https://...` URL을 추출하고
 * 화면 표시용 평문 요약을 반환한다. `http:`/`https:` 외의 스킴은 링크로 허용하지 않는다.
 */
export function extractGazetteTextAndLinks(raw: string): {
  readonly text: string;
  readonly links: readonly WorldGazetteLink[];
} {
  const seenUrls = new Set<string>();
  const links: WorldGazetteLink[] = [];

  const withoutMdLinks = raw.replace(MARKDOWN_LINK_RE, (_match, rawLabel: string, rawUrl: string) => {
    const label = rawLabel.trim();
    const url = rawUrl.trim();
    if (isSafeHttpUrl(url) && !seenUrls.has(url) && links.length < 3) {
      seenUrls.add(url);
      links.push({ label: label || summarizeBareUrlLabel(url), url });
    }
    return label || url;
  });

  const cleaned = withoutMdLinks
    .replace(BARE_URL_RE, (rawUrl) => {
      const trimmed = rawUrl.replace(/[.,;:!?]+$/, "");
      const suffix = rawUrl.slice(trimmed.length);
      if (isSafeHttpUrl(trimmed)) {
        const label = summarizeBareUrlLabel(trimmed);
        if (!seenUrls.has(trimmed) && links.length < 3) {
          seenUrls.add(trimmed);
          links.push({ label, url: trimmed });
        }
        return `${label}${suffix}`;
      }
      return rawUrl;
    })
    .replace(/\s+/g, " ")
    .trim();

  return { text: cleaned, links };
}

export function buildGazetteArticles(input: BuildGazetteArticlesInput): readonly WorldGazetteArticle[] {
  const {
    snapshot,
    questData,
    reportItems = [],
    focusTodaySessions = 0,
    unlockedStampsCount = 0,
    totalStampsCount = 8,
    caughtFishCounts = {},
    perKind,
    t,
  } = input;

  const articles: WorldGazetteArticle[] = [];
  const villageByCommodore = new Map<string, WorldVillageSpec>();
  for (const village of snapshot.villages) {
    villageByCommodore.set(village.commodoreId, village);
  }

  // 1. 확인 대기 질문 (가장 시급한 실데이터 기사)
  for (const ask of (questData?.asks ?? []).slice(0, perKind ?? 3)) {
    const rawPrompt = (ask.firstQuestion || ask.reason || "").trim();
    const extracted = extractGazetteTextAndLinks(rawPrompt);
    const headline = extracted.text || t("theWorld.gazette.articleAskFallback", { name: ask.commodoreName });
    articles.push({
      id: `ask:${ask.id}`,
      kind: "ask",
      headline,
      meta: ask.commodoreName,
      badge: t("theWorld.gazette.badgeAsk"),
      tone: ask.commodoreTone,
      at: ask.at,
      actorId: ask.commodoreActorId,
      village: villageByCommodore.get(ask.commodoreId),
      links: extracted.links,
    });
  }

  // 2. 최근 완료 목표 (PR 머지/열림 링크 · 봉인 보고 · 후속 안건 집계 연계)
  const prsByObjectiveId = new Map<string, WorldGazetteLink[]>();
  for (const pr of questData?.trophyHall?.prs ?? []) {
    if (!pr.url) continue;
    const list = prsByObjectiveId.get(pr.objectiveId) ?? [];
    if (list.length < 2) {
      list.push({ label: `PR #${pr.number}`, url: pr.url });
      prsByObjectiveId.set(pr.objectiveId, list);
    }
  }
  for (const mission of (questData?.completedMissions ?? []).slice(0, perKind ?? 4)) {
    const progressPart = mission.progressTotal > 0
      ? ` · ${mission.progressDone}/${mission.progressTotal}`
      : "";
    const theaterPart = mission.theaterLabel ? ` · ${mission.theaterLabel}` : "";
    const prLinks = mission.objectiveId ? (prsByObjectiveId.get(mission.objectiveId) ?? []) : [];
    articles.push({
      id: `completed:${mission.id}`,
      kind: "completed",
      headline: mission.title,
      meta: `${mission.commodoreName}${theaterPart}${progressPart}`,
      badge: t("theWorld.gazette.completedBadge"),
      tone: mission.commodoreTone,
      at: mission.doneAt ?? mission.activityAt,
      commodoreId: mission.commodoreId ?? undefined,
      actorId: mission.commodoreActorId ?? undefined,
      village: mission.commodoreId ? villageByCommodore.get(mission.commodoreId) : undefined,
      mergedPrCount: mission.mergedPrCount ?? 0,
      openPrCount: mission.openPrCount ?? 0,
      evidenceCount: mission.evidenceCount ?? 0,
      openFollowupCount: mission.openFollowupCount ?? 0,
      links: prLinks,
    });
  }

  // 3. 검토 대기 작전
  for (const mission of (questData?.reviewMissions ?? []).slice(0, perKind ?? 3)) {
    const progressPart = mission.progressTotal > 0
      ? ` · ${mission.progressDone}/${mission.progressTotal}`
      : "";
    articles.push({
      id: `review:${mission.id}`,
      kind: "review",
      headline: mission.title,
      meta: `${mission.commodoreName}${progressPart}`,
      badge: t("theWorld.gazette.badgeReview"),
      tone: mission.commodoreTone,
      at: mission.activityAt,
      actorId: mission.commodoreActorId ?? undefined,
      village: mission.commodoreId ? villageByCommodore.get(mission.commodoreId) : undefined,
      links: [],
    });
  }

  // 4. 사령관 보고 (PR/외부 링크 자동 추출 & 마크다운 원문 정리)
  for (const item of reportItems.slice(0, perKind ?? 4)) {
    const extracted = extractGazetteTextAndLinks(item.summary);
    const targetActorId = item.actorId ?? (item.commodoreId ? `commodore:${item.commodoreId}` : undefined);
    articles.push({
      id: `report:${item.key}`,
      kind: "report",
      headline: item.commodoreName,
      summary: extracted.text || item.title,
      badge: t("theWorld.gazette.reportBadge"),
      tone: item.commodoreTone,
      at: item.at,
      actorId: targetActorId,
      village: item.commodoreId ? villageByCommodore.get(item.commodoreId) : undefined,
      links: extracted.links,
    });
  }

  // 5. 진행 중 작전 진척 (진척이 있는 작전 우선)
  const sortedActive = [...(questData?.activeMissions ?? [])].sort((a, b) => {
    const aHasProgress = a.progressTotal > 0 ? 1 : 0;
    const bHasProgress = b.progressTotal > 0 ? 1 : 0;
    if (bHasProgress !== aHasProgress) return bHasProgress - aHasProgress;
    return b.activityAt - a.activityAt;
  });
  for (const mission of sortedActive.slice(0, perKind ?? 3)) {
    const pct = mission.progressTotal > 0
      ? Math.round((mission.progressDone / mission.progressTotal) * 100)
      : null;
    const badge = pct !== null
      ? t("theWorld.gazette.badgeProgress", { done: mission.progressDone, total: mission.progressTotal })
      : t("theWorld.gazette.badgeActive");
    articles.push({
      id: `active:${mission.id}`,
      kind: "active",
      headline: mission.title,
      meta: pct !== null ? `${mission.commodoreName} · ${pct}%` : mission.commodoreName,
      badge,
      tone: mission.commodoreTone,
      at: mission.activityAt,
      actorId: mission.commodoreActorId ?? undefined,
      village: mission.commodoreId ? villageByCommodore.get(mission.commodoreId) : undefined,
      progressDone: mission.progressDone,
      progressTotal: mission.progressTotal,
      links: [],
    });
  }

  // 6. 활약 등급 MVP 기사 (실제 활동 점수가 0보다 클 때만 게재 — 정적 Tier 반복 금지)
  const rankedVillages = rankVillagesByActivity(snapshot.villages, questData);
  const topRanked = rankedVillages[0];
  if (topRanked && topRanked.activityRank.score > 0) {
    const { village, activityRank } = topRanked;
    const detailParts: string[] = [
      t("theWorld.activityRank.badge", { level: activityRank.level }),
      t("theWorld.territory.badge", { tier: village.overallTier }),
    ];
    if (activityRank.completedCount > 0) {
      detailParts.push(t("theWorld.gazette.doneCount", { count: activityRank.completedCount }));
    }
    if (activityRank.reviewCount > 0) {
      detailParts.push(t("theWorld.gazette.reviewCount", { count: activityRank.reviewCount }));
    }
    if (activityRank.activeCount > 0) {
      detailParts.push(t("theWorld.gazette.activeCount", { count: activityRank.activeCount }));
    }
    articles.push({
      id: `mvp:${village.id}`,
      kind: "mvp",
      headline: t("theWorld.gazette.articleMvpHeadline", {
        name: village.label,
        level: activityRank.level,
      }),
      meta: detailParts.join(" · "),
      badge: t("theWorld.gazette.badgeMvp"),
      tone: village.tone,
      actorId: `commodore:${village.commodoreId}`,
      village,
      links: [],
    });
  }

  // 7. 집중 타이머 · 스탬프 · 어류 활동 요약
  const caughtSpecies = Object.values(caughtFishCounts).filter((n) => n > 0).length;
  const totalCatches = Object.values(caughtFishCounts).reduce((sum, n) => sum + n, 0);
  if (focusTodaySessions > 0 || unlockedStampsCount > 0 || totalCatches > 0) {
    const parts: string[] = [];
    if (focusTodaySessions > 0) {
      parts.push(t("theWorld.gazette.highlightFocus", { count: focusTodaySessions }));
    }
    if (unlockedStampsCount > 0) {
      parts.push(t("theWorld.gazette.highlightStamps", { count: unlockedStampsCount, total: totalStampsCount }));
    }
    if (totalCatches > 0) {
      parts.push(t("theWorld.gazette.highlightFish", { species: caughtSpecies, total: totalCatches }));
    }
    articles.push({
      id: "activity:meadow",
      kind: "activity",
      headline: t("theWorld.gazette.articleActivityHeadline"),
      summary: parts.join(", "),
      badge: t("theWorld.gazette.badgeActivity"),
      tone: "teal",
      links: [],
    });
  }

  return articles;
}

export interface BuildGazetteMarkdownInput {
  readonly dateLabel: string;
  readonly villageCount: number;
  readonly completedOps: number;
  readonly activeGoalsCount: number;
  readonly pendingAsksCount: number;
  readonly totalEntries: number;
  readonly focusTodaySessions: number;
  readonly topRanked: WorldRankedVillageEntry | null;
  readonly articles: readonly WorldGazetteArticle[];
  readonly commodoreRows: readonly {
    readonly actor: WorldActorSpec;
    readonly status: string;
    readonly digest: string;
    readonly activityLevel?: number | undefined;
    readonly territoryTier?: number | undefined;
  }[];
  readonly t: Translate<TheWorldMessageKey>;
}

export function buildGazetteMarkdownBrief(input: BuildGazetteMarkdownInput): string {
  const {
    dateLabel,
    villageCount,
    completedOps,
    activeGoalsCount,
    pendingAsksCount,
    totalEntries,
    focusTodaySessions,
    topRanked,
    articles,
    commodoreRows,
    t,
  } = input;

  const lines: string[] = [
    `# ${t("theWorld.gazette.briefHeading")} (${dateLabel})`,
    t("theWorld.gazette.briefSummaryLine", {
      villages: villageCount,
      completed: completedOps,
      active: activeGoalsCount,
      asks: pendingAsksCount,
      entries: totalEntries.toLocaleString(),
    }),
  ];

  if (topRanked) {
    lines.push(
      t("theWorld.gazette.briefMvpLine", {
        name: topRanked.village.label,
        level: topRanked.activityRank.level,
        tier: topRanked.village.overallTier,
      }),
    );
  }
  if (focusTodaySessions > 0) {
    lines.push(t("theWorld.gazette.briefFocusLine", { count: focusTodaySessions }));
  }

  if (articles.length > 0) {
    lines.push("", `## ${t("theWorld.gazette.dispatchesHeading")}`);
    for (const article of articles.slice(0, 8)) {
      const body = article.summary ? `${article.headline} — ${article.summary}` : article.headline;
      const linkSuffix = article.links.length > 0
        ? ` (${article.links.map((l) => `[${l.label}](${l.url})`).join(", ")})`
        : "";
      lines.push(`- [${article.badge}] ${body}${linkSuffix}`);
    }
  }

  if (commodoreRows.length > 0) {
    lines.push("", `## ${t("theWorld.gazette.briefCommodoresHeading")}`);
    for (const row of commodoreRows) {
      const rankTag = row.activityLevel !== undefined && row.territoryTier !== undefined
        ? ` · ${t("theWorld.activityRank.badge", { level: row.activityLevel })} / ${t("theWorld.territory.badge", { tier: row.territoryTier })}`
        : "";
      lines.push(`- ${row.actor.name} (${row.status}${rankTag}) — ${row.digest}`);
    }
  }

  return lines.join("\n");
}
