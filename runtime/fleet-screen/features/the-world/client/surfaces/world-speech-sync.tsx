import type { Translate } from "@fleet-console/i18n";
import { memo, useEffect, useMemo, useRef } from "react";

import { WORLD_ADMIRAL_ACTOR_ID, type WorldActorSpec, type WorldChatFeedEntry } from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playWakeChime } from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import { isExplicitMailboxReport, type WorldMailboxItem } from "./world-mailbox-items.js";

const MAX_COMPACT_CACHE = 512;
const compactLineCache = new Map<string, string>();

/** 마크다운 링크 `[라벨](https://...)` 중간을 자르지 않도록 보존하며 요약을 압축한다. */
function compactReportSummary(text: string, maxLen = 240): string {
  const key = `${maxLen}:${text}`;
  const cached = compactLineCache.get(key);
  if (cached !== undefined) return cached;
  const cleaned = text
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  let result: string;
  if (cleaned.length <= maxLen) {
    result = cleaned;
  } else {
    let cut = maxLen - 1;
    const linkRe = /\[[^\]\r\n]+\]\([^()\r\n]+(?:\([^()\r\n]*\)[^()\r\n]*)*\)/g;
    let match: RegExpExecArray | null;
    while ((match = linkRe.exec(cleaned)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      if (start < cut && end > cut) {
        cut = end <= maxLen + 120 ? end : start;
        break;
      }
    }
    const sliced = cleaned.slice(0, cut).trimEnd();
    result = sliced.length < cleaned.length ? `${sliced}…` : sliced;
  }
  if (compactLineCache.size >= MAX_COMPACT_CACHE) {
    const oldestKey = compactLineCache.keys().next().value;
    if (oldestKey !== undefined) compactLineCache.delete(oldestKey);
  }
  compactLineCache.set(key, result);
  return result;
}

/** 접힌 텍스트 미리보기에는 카드의 프로그램 대신 앞선 설명(없으면 카드 표지)을 남긴다. */
function previewWords(entry: WorldChatFeedEntry, t: Translate<TheWorldMessageKey>): string {
  if (!entry.openUIOrigin) return entry.text;
  const start = entry.text.search(/^[ \t>]*(?:`{3,}|~{3,})[ \t]*openui(?:-lang)?(?=\s|$)/im);
  return start < 0 ? entry.text : entry.text.slice(0, start).trim() || t("theWorld.chat.visualCard");
}

function formatBubbleSnippet(text: string, maxLen = 36): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

/**
 * 실시간 채팅·감시자 깨우기·도구 활동 피드를 3D 말풍선으로 중계하는 경량 헤드리스 컴포넌트.
 * `WorldStage` 루트가 아닌 독립 자식으로 구독해 LLM 스트리밍 중 루트 리렌더를 원천 차단한다.
 */
export const WorldSpeechSync = memo(function WorldSpeechSync({
  actors,
  deps,
  onPushSpeech,
  onCourierEvent,
  onReportsChanged,
}: {
  readonly actors: readonly WorldActorSpec[];
  readonly deps: TheWorldClientDeps;
  readonly onPushSpeech: (actorId: string, text: string) => void;
  readonly onCourierEvent?: ((fromActorId: string, targetName: string) => void) | undefined;
  readonly onReportsChanged?: ((items: readonly WorldMailboxItem[]) => void) | undefined;
}) {
  const chatFeed = deps.useWorldChatFeed();
  const t = getWorldT(deps.commodore.language());
  const mountedAtRef = useRef(Date.now());
  const lastBubbleSigRef = useRef<Record<string, string>>({});
  const seenLiveEventIdsRef = useRef<Set<string>>(new Set());
  const lastReportsSigRef = useRef<string>("");

  // 월드에 서 있지 않은 구성원의 말은 그 목표의 지휘관 머리 위에 뜬다.
  const standing = useMemo(() => new Set(actors.map((actor) => actor.id)), [actors]);

  useEffect(() => {
    const mountAt = mountedAtRef.current;
    const cutoff = mountAt - 5_000;
    const latestByActor = new Map<string, (typeof chatFeed)[number]>();
    const latestReportByActor = new Map<string, (typeof chatFeed)[number]>();
    const seen = seenLiveEventIdsRef.current;
    let shouldChime = false;

    for (const entry of chatFeed) {
      // 마운트 이후 새로 도착한 실시간 사건만 효과음/전령 비행 트리거 (초기 히스토리 로드 무음 보장)
      if (entry.at > mountAt && !seen.has(entry.id)) {
        seen.add(entry.id);
        if (entry.kind === "system-wake" || entry.kind === "ask") {
          shouldChime = true;
        } else if (entry.kind === "peer" && entry.targetName && onCourierEvent) {
          onCourierEvent(entry.actorId, entry.targetName);
        }
      }

      if (
        onReportsChanged
        && !entry.streaming
        && entry.kind === "speech"
        && entry.actorRole === "commodore"
        && entry.actorId !== WORLD_ADMIRAL_ACTOR_ID
        && entry.text.trim().length > 0
        && isExplicitMailboxReport(entry.text)
      ) {
        const prevReport = latestReportByActor.get(entry.actorId);
        if (!prevReport || entry.at >= prevReport.at) {
          latestReportByActor.set(entry.actorId, entry);
        }
      }

      if (entry.kind === "player") continue;
      if (entry.at < cutoff && !entry.streaming) continue;
      latestByActor.set(standing.has(entry.actorId) || !entry.rootObjectiveId ? entry.actorId : `commander:${entry.rootObjectiveId}`, entry);
    }

    if (seen.size > 400) {
      const keep = chatFeed.map((e) => e.id);
      seen.clear();
      for (const id of keep) seen.add(id);
    }

    if (shouldChime) {
      playWakeChime();
    }

    for (const [actorId, entry] of latestByActor.entries()) {
      const bubbleText = entry.kind === "ask"
        ? formatBubbleSnippet(entry.text, 34)
        : entry.kind === "speech" || entry.kind === "peer"
          ? formatBubbleSnippet(previewWords(entry, t), 38)
          : "";
      if (!bubbleText) continue;
      const sig = `${entry.id}:${bubbleText}`;
      if (lastBubbleSigRef.current[actorId] === sig) continue;
      lastBubbleSigRef.current[actorId] = sig;
      onPushSpeech(actorId, bubbleText);
    }

    if (onReportsChanged) {
      const actorById = new Map<string, WorldActorSpec>();
      for (const actor of actors) {
        actorById.set(actor.id, actor);
      }
      const reports: WorldMailboxItem[] = [];
      for (const entry of latestReportByActor.values()) {
        const summary = compactReportSummary(previewWords(entry, t), 240);
        if (!summary) continue;
        const actor = actorById.get(entry.actorId);
        reports.push({
          key: entry.id,
          kind: "report",
          title: "",
          summary,
          commodoreId: actor?.commodoreId,
          commodoreName: actor?.name ?? entry.actorName,
          commodoreTone: actor?.tone ?? entry.actorTone,
          actorId: entry.actorId,
          at: entry.at,
        });
      }
      reports.sort((a, b) => b.at - a.at);
      const bounded = reports.slice(0, 12);
      const reportsSig = bounded
        .map((item) => `${item.key}:${item.at}:${item.summary.length}:${item.commodoreName}`)
        .join("|");
      if (reportsSig !== lastReportsSigRef.current) {
        lastReportsSigRef.current = reportsSig;
        onReportsChanged(bounded);
      }
    }
  }, [actors, chatFeed, onCourierEvent, onPushSpeech, onReportsChanged, standing, t]);

  return null;
});
