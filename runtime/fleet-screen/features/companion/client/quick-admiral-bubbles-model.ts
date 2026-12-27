import type { AdmiralLineState, AdmiralTranscriptEntry } from "@fleet-console/protocol/features/admiral/shared/contracts";

import { staleAnswerSeqs } from "../../admiral/client/admiral-answers.js";
import { byUrgency, pastLineState, type AdmiralLineLookup } from "../../admiral/client/admiral-lines.js";
import type { AdmiralLiveStream } from "../../admiral/client/admiral-state.js";
import { admiralReplyText } from "../../admiral/client/admiral-summary-line.js";

/** 퀵 입력 위에 기본으로 보여 줄 제독의 최근 말 개수. */
export const QUICK_ADMIRAL_BUBBLE_MAX = 3;

/** 위쪽 여백이 이보다 좁고 아래가 더 넓으면 말풍선을 카드 아래로 넘긴다. */
export const QUICK_BUBBLE_MIN_ABOVE_PX = 76;
const QUICK_BUBBLE_FLIP_ADVANTAGE_PX = 64;
const QUICK_BUBBLE_EDGE_MARGIN_PX = 14;
const QUICK_BUBBLE_GAP_PX = 6;
/** 마지막 말풍선과 카드 사이 시각 간격(꼬리 7px 포함). */
const QUICK_BUBBLE_CARD_GAP_PX = 12;

/** 말풍선 하나에 보일 줄의 수. 나머지는 채팅에서 본다. */
const QUICK_BUBBLE_LINES = 2;

/** 보고나 개시 알림에서 글 위에 서는 한 줄. 작전이면 `emoji`가, 목표면 `objectiveId`가 있다. */
export interface QuickAdmiralLine {
  readonly id: string;
  readonly title: string;
  readonly objectiveId?: string;
  readonly emoji?: string;
  readonly state?: AdmiralLineState | undefined;
  readonly past?: AdmiralLineState | undefined;
}

export interface QuickAdmiralBubbleMessage {
  readonly id: string;
  readonly text: string;
  readonly hasCard: boolean;
  readonly streaming?: boolean;
  readonly lines?: readonly QuickAdmiralLine[];
  /** 자리가 모자라 채팅에서만 보이는 줄이 있다. */
  readonly moreLines?: boolean;
  /** 합친 답이 첫 답에서 바로잡은 말의 수. */
  readonly fixes?: number;
}

export interface QuickAdmiralBubbleSelection {
  readonly items: readonly QuickAdmiralBubbleMessage[];
  readonly hasOlder: boolean;
}

export interface QuickBubbleLayoutInput {
  readonly cardTop: number;
  readonly cardBottom: number;
  readonly areaHeight: number;
  readonly heights: readonly number[];
}

export interface QuickBubbleLayout {
  readonly placement: "above" | "below";
  /** 보여 줄 말풍선 개수(최신 쪽부터 남기고 오래된 것부터 뺀다). */
  readonly visibleCount: number;
  /** 말풍선 묶음이 차지할 수 있는 최대 높이(px). */
  readonly maxStackHeight: number;
  /** 남은 공간이 좁아 마지막 말풍선도 줄 수를 줄여야 하는지. */
  readonly compact: boolean;
}

/** 서버가 대신 적은 보고와 개시 알림은 채팅처럼 줄과 본문으로 가른다. 급한 줄부터 보인다. */
function readLines(entry: Extract<AdmiralTranscriptEntry, { readonly kind: "text" }>, lookup: AdmiralLineLookup | undefined): { readonly text: string; readonly lines: readonly QuickAdmiralLine[] } {
  if (entry.launch) {
    const { taskId, title, emoji, text } = entry.launch;
    return { text, lines: [{ id: taskId, title, emoji, state: lookup?.operation(taskId) }] };
  }
  if (!entry.report?.plain) return { text: entry.text, lines: [] };
  const lines = entry.report.rows.flatMap((row): (QuickAdmiralLine & { readonly state: AdmiralLineState })[] => {
    const line = (id: string, title: string, then: AdmiralLineState, state: AdmiralLineState) => ({ id, title, state, past: pastLineState(then, state) });
    return row.objectives.length
      ? row.objectives.map((goal) => ({ ...line(goal.objectiveId, goal.title, goal.state, lookup?.objective(goal.objectiveId) ?? goal.state), objectiveId: goal.objectiveId }))
      : [line(row.delegationId, row.alias, row.state, lookup?.delegation(row.delegationId) ?? row.state)];
  });
  return { text: entry.report.rows.flatMap((row) => row.body ?? []).join("\n\n"), lines: lines.sort((a, b) => byUrgency(a.state, b.state)) };
}

/**
 * 제독의 최근 말만 추려 퀵 입력 위 말풍선 목록을 만든다.
 * - 작전 입안 대화(`planId`)와 빈 글은 제외한다.
 * - 합친 답이 온 첫 답은 최근 말을 세기 전에 뺀다. 대화를 연 적이 없어도 틀린 말과 맞는 말이 나란히 뜨지 않는다.
 * - 카드 안에 이미 펼쳐 둔 보고(`reportId`)와 같은 자동 보고는 중복을 막기 위해 제외한다.
 * - 스트리밍 중인 말(`live.text`)이 같은 `turnId`로 확정될 때 키를 유지해 재등장 깜빡임을 막는다.
 */
export function selectQuickAdmiralMessages(
  transcript: readonly AdmiralTranscriptEntry[],
  live: AdmiralLiveStream,
  options: {
    readonly maxCount?: number;
    readonly excludeReportId?: string | null;
    readonly lines?: AdmiralLineLookup;
  } = {},
): QuickAdmiralBubbleSelection {
  const maxCount = Math.max(1, options.maxCount ?? QUICK_ADMIRAL_BUBBLE_MAX);
  const excludeReportId = options.excludeReportId ?? null;
  const stale = staleAnswerSeqs(transcript);
  const turnCounts = new Map<string, number>();
  const all: QuickAdmiralBubbleMessage[] = [];

  for (const entry of transcript) {
    if (entry.kind !== "text" || entry.planId) continue;
    const turnCount = entry.turnId ? (turnCounts.get(entry.turnId) ?? 0) : 0;
    if (entry.turnId) turnCounts.set(entry.turnId, turnCount + 1);
    if (stale.has(entry.seq)) continue;
    if (excludeReportId && entry.reportDelegationIds?.includes(excludeReportId)) continue;
    const { text, lines } = readLines(entry, options.lines);
    const parsed = admiralReplyText(text);
    if (!parsed.text.trim() && !parsed.hasCard && !lines.length) continue;
    all.push({
      id: entry.turnId ? `turn:${entry.turnId}:${turnCount}` : `seq:${entry.seq}`,
      text: parsed.text,
      hasCard: parsed.hasCard,
      ...(lines.length ? { lines: lines.slice(0, QUICK_BUBBLE_LINES) } : {}),
      ...(lines.length > QUICK_BUBBLE_LINES ? { moreLines: true } : {}),
      ...(entry.answer?.fixes?.length ? { fixes: entry.answer.fixes.length } : {}),
    });
  }

  const recordedReport = Boolean(
    live.reportDelegationIds?.length
    && live.turnId
    && transcript.some((row) => row.kind === "text" && row.reportDelegationIds?.length && row.turnId === live.turnId),
  );
  const excludedLiveReport = Boolean(excludeReportId && live.reportDelegationIds?.includes(excludeReportId));
  if (live.text && !live.planId && !recordedReport && !excludedLiveReport) {
    const parsed = admiralReplyText(live.text);
    if (parsed.text.trim() || parsed.hasCard) {
      const liveIndex = live.turnId ? (turnCounts.get(live.turnId) ?? 0) : 0;
      all.push({
        id: live.turnId ? `turn:${live.turnId}:${liveIndex}` : "admiral:live",
        text: parsed.text,
        hasCard: parsed.hasCard,
        streaming: true,
      });
    }
  }

  if (all.length <= maxCount) {
    return { items: all, hasOlder: false };
  }
  return {
    items: all.slice(all.length - maxCount),
    hasOlder: true,
  };
}

/**
 * 카드 위아래 남은 높이에 맞춰 말풍선 방향과 개수를 정한다.
 * 기본은 카드 위(`above`)이며, 공간이 모자라면 오래된 말부터 빼고
 * 화면 맨 위라 위쪽이 극도로 좁을 때만 아래(`below`)로 넘긴다.
 */
export function resolveQuickBubbleLayout({
  cardTop,
  cardBottom,
  areaHeight,
  heights,
}: QuickBubbleLayoutInput): QuickBubbleLayout {
  const count = heights.length;
  if (count === 0) {
    return { placement: "above", visibleCount: 0, maxStackHeight: 0, compact: false };
  }
  const availableAbove = Math.max(0, Math.floor(cardTop - QUICK_BUBBLE_EDGE_MARGIN_PX - QUICK_BUBBLE_CARD_GAP_PX));
  const availableBelow = Math.max(0, Math.floor(areaHeight - cardBottom - QUICK_BUBBLE_EDGE_MARGIN_PX - QUICK_BUBBLE_CARD_GAP_PX));
  const flipBelow = availableAbove < QUICK_BUBBLE_MIN_ABOVE_PX
    && availableBelow > availableAbove + QUICK_BUBBLE_FLIP_ADVANTAGE_PX;
  const placement: "above" | "below" = flipBelow ? "below" : "above";
  const budget = placement === "above" ? availableAbove : availableBelow;

  if (budget < 40) {
    return { placement, visibleCount: 0, maxStackHeight: budget, compact: true };
  }

  // 최신 말(배열 끝)부터 채우며 들어가는 개수를 센다.
  let used = 0;
  let fit = 0;
  for (let i = count - 1; i >= 0; i -= 1) {
    const h = Math.max(36, Math.ceil(heights[i] ?? 44));
    const next = fit === 0 ? h : used + QUICK_BUBBLE_GAP_PX + h;
    if (next <= budget) {
      used = next;
      fit += 1;
    } else {
      break;
    }
  }

  // 마지막 말 하나가 예산보다 조금 크더라도 최소 높이가 있으면 줄 수를 줄여 한 개는 보여 준다.
  const visibleCount = fit > 0 ? fit : budget >= 52 ? 1 : 0;
  const compact = fit === 0 && visibleCount === 1 || budget < 130;
  return {
    placement,
    visibleCount,
    maxStackHeight: budget,
    compact,
  };
}
