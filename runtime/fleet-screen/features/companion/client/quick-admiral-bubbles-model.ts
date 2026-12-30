import type { AdmiralAnswerFix, AdmiralLineState, AdmiralTranscriptEntry } from "@fleet-console/protocol/features/admiral/shared/contracts";

import { staleAnswerSeqs } from "../../admiral/client/admiral-answers.js";
import { byUrgency, pastLineState, type AdmiralLineLookup } from "../../admiral/client/admiral-lines.js";
import type { ConversationReportObjectiveState } from "../../execution/shared/conversation/types.js";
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

/** 접힌 말풍선에 보일 목표·작전 줄의 수. 나머지는 펼치면 보인다. */
export const QUICK_BUBBLE_LINES = 2;

/** 말풍선의 기본 폭. */
export const QUICK_BUBBLE_WIDTH_PX = 332;
/** 펼친 말풍선의 가장 넓은 폭. 한글로 한 줄에 마흔 자쯤이라 눈이 다음 줄을 놓치지 않는다. */
export const QUICK_BUBBLE_WIDE_PX = 560;
/** 기본 폭으로 이보다 길어지면 위로만 자라지 않고 옆으로도 넓힌다. */
const QUICK_BUBBLE_NARROW_MAX_PX = 320;
/** 펼친 말이 적어도 이만큼은 보이도록 다른 말풍선이 자리를 내준다. */
const QUICK_BUBBLE_READABLE_PX = 240;
/** 펼칠 자리가 이보다 낮으면 카드 반대편을 본다. */
const QUICK_BUBBLE_CRAMPED_PX = 160;
/** 이보다 긴 말은 말풍선 안에서 스크롤한다. */
const QUICK_BUBBLE_TALLEST_PX = 560;

/** 보고나 개시 알림에서 글 위에 서는 한 줄. 작전이면 `emoji`가, 목표면 `objectiveId`가 있다. */
export interface QuickAdmiralLine {
  readonly id: string;
  readonly title: string;
  readonly objectiveId?: string;
  readonly emoji?: string;
  readonly state?: AdmiralLineState | undefined;
  readonly past?: AdmiralLineState | undefined;
  /** 사령관이 그 턴에 목표에 한 일. 사령관 채팅의 목표 줄과 같은 낱말로 보인다. */
  readonly goalState?: ConversationReportObjectiveState | undefined;
}

export interface QuickAdmiralBubbleMessage {
  readonly id: string;
  readonly text: string;
  readonly hasCard: boolean;
  readonly streaming?: boolean;
  /** 꾸밈과 카드가 남은 원문. 펼친 말풍선이 채팅과 같은 부품으로 그린다. */
  readonly source?: string;
  readonly lines?: readonly QuickAdmiralLine[];
  /** 합친 답이 첫 답에서 바로잡은 말. */
  readonly fixes?: readonly AdmiralAnswerFix[];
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
  /** 카드 반대편에 남은 높이(px). */
  readonly oppositeHeight: number;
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

interface QuickAdmiralMessageOptions {
  readonly maxCount?: number;
  readonly excludeReportId?: string | null;
  readonly keepId?: string | null;
  readonly lines?: AdmiralLineLookup;
}

/**
 * 제독의 최근 말만 추려 퀵 입력 위 말풍선 목록을 만든다.
 * - 작전 입안 대화(`planId`)와 빈 글은 제외한다.
 * - 합친 답이 온 첫 답은 최근 말을 세기 전에 뺀다. 대화를 연 적이 없어도 틀린 말과 맞는 말이 나란히 뜨지 않는다.
 * - 카드 안에 이미 펼쳐 둔 보고(`reportId`)와 같은 자동 보고는 중복을 막기 위해 제외한다.
 * - 펼쳐 읽는 말(`keepId`)은 새 말이 와서 최근 개수 밖으로 밀려도 접을 때까지 남긴다.
 * - 스트리밍 중인 말(`live.text`)이 같은 `turnId`로 확정될 때 키를 유지해 재등장 깜빡임을 막는다.
 */
export function selectQuickAdmiralMessages(
  transcript: readonly AdmiralTranscriptEntry[],
  live: AdmiralLiveStream,
  options: QuickAdmiralMessageOptions = {},
): QuickAdmiralBubbleSelection {
  return prepareQuickAdmiralMessages(transcript, options)(live);
}

/** 글이 흘러나오는 동안에는 확정된 말을 다시 풀지 않는다. 최근 말과 펼쳐 둔 말만 남긴다. */
export function prepareQuickAdmiralMessages(
  transcript: readonly AdmiralTranscriptEntry[],
  options: QuickAdmiralMessageOptions,
): (live: AdmiralLiveStream) => QuickAdmiralBubbleSelection {
  const maxCount = Math.max(1, options.maxCount ?? QUICK_ADMIRAL_BUBBLE_MAX);
  const excludeReportId = options.excludeReportId ?? null;
  const stale = staleAnswerSeqs(transcript);
  const turnCounts = new Map<string, number>();
  const reportTurns = new Set<string>();
  const all: QuickAdmiralBubbleMessage[] = [];

  for (const entry of transcript) {
    if (entry.kind !== "text") continue;
    if (entry.turnId && entry.reportDelegationIds?.length) reportTurns.add(entry.turnId);
    if (entry.planId) continue;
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
      source: text,
      ...(lines.length ? { lines } : {}),
      ...(entry.answer?.fixes?.length ? { fixes: entry.answer.fixes } : {}),
    });
  }

  const keepId = options.keepId;
  const recent = (items: readonly QuickAdmiralBubbleMessage[]): QuickAdmiralBubbleSelection => {
    if (items.length <= maxCount) return { items, hasOlder: false };
    const start = items.length - maxCount;
    const kept = keepId ? items.slice(0, start).find((item) => item.id === keepId) : undefined;
    const tail = items.slice(start);
    return { items: kept ? [kept, ...tail] : tail, hasOlder: true };
  };

  const history = recent(all);
  return (live) => {
    if (!live.text || live.planId) return history;
    if (live.reportDelegationIds?.length && live.turnId && reportTurns.has(live.turnId)) return history;
    if (excludeReportId && live.reportDelegationIds?.includes(excludeReportId)) return history;
    const parsed = admiralReplyText(live.text);
    if (!parsed.text.trim() && !parsed.hasCard) return history;
    return recent([...history.items, {
      id: live.turnId ? `turn:${live.turnId}:${turnCounts.get(live.turnId) ?? 0}` : "admiral:live",
      text: parsed.text,
      hasCard: parsed.hasCard,
      source: live.text,
      streaming: true,
    }]);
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
    return { placement: "above", visibleCount: 0, maxStackHeight: 0, oppositeHeight: 0, compact: false };
  }
  const availableAbove = Math.max(0, Math.floor(cardTop - QUICK_BUBBLE_EDGE_MARGIN_PX - QUICK_BUBBLE_CARD_GAP_PX));
  const availableBelow = Math.max(0, Math.floor(areaHeight - cardBottom - QUICK_BUBBLE_EDGE_MARGIN_PX - QUICK_BUBBLE_CARD_GAP_PX));
  const flipBelow = availableAbove < QUICK_BUBBLE_MIN_ABOVE_PX
    && availableBelow > availableAbove + QUICK_BUBBLE_FLIP_ADVANTAGE_PX;
  const placement: "above" | "below" = flipBelow ? "below" : "above";
  const budget = placement === "above" ? availableAbove : availableBelow;
  const oppositeHeight = placement === "above" ? availableBelow : availableAbove;

  if (budget < 40) {
    return { placement, visibleCount: 0, maxStackHeight: budget, oppositeHeight, compact: true };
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
    oppositeHeight,
    compact,
  };
}

/** 카드와 작업 영역의 좌표에서 펼친 말풍선이 쓸 수 있는 폭. 제독이 선 쪽이 아니라 그 반대쪽으로 넓힌다. */
export function resolveQuickBubbleWideWidth({ cardLeft, cardRight, areaWidth, side }: {
  readonly cardLeft: number;
  readonly cardRight: number;
  readonly areaWidth: number;
  readonly side: "left" | "right" | "center";
}): { readonly width: number; readonly shift: number } {
  const margin = QUICK_BUBBLE_EDGE_MARGIN_PX;
  const room = side === "left" ? areaWidth - margin - cardLeft : side === "right" ? cardRight - margin : areaWidth - margin * 2;
  const width = Math.floor(Math.min(QUICK_BUBBLE_WIDE_PX, Math.max(room, Math.min(QUICK_BUBBLE_WIDTH_PX, cardRight - cardLeft))));
  if (side !== "center") return { width, shift: 0 };
  const left = (cardLeft + cardRight - width) / 2;
  return { width, shift: Math.round(Math.min(Math.max(left, margin), Math.max(margin, areaWidth - margin - width)) - left) };
}

/** 다른 말풍선이 모두 비켜도 몇 줄밖에 안 보일 만큼 좁으면, 펼친 동안만 카드 반대편으로 옮긴다. */
export function flipsToExpand(layout: QuickBubbleLayout, need: number | null): boolean {
  return layout.maxStackHeight < QUICK_BUBBLE_CRAMPED_PX
    && layout.oppositeHeight > layout.maxStackHeight + QUICK_BUBBLE_FLIP_ADVANTAGE_PX
    && (need === null || need > layout.maxStackHeight);
}

export interface QuickBubbleExpansion {
  /** 함께 보일 말풍선의 자리(펼친 말 포함, 오래된 말부터). */
  readonly shown: readonly number[];
  /** 펼친 말풍선의 가장 큰 높이. 넘치면 안에서 스크롤한다. */
  readonly maxHeight: number;
  /** 기본 폭으로 둘 수 있는 가장 큰 높이. 넘치면 옆으로 넓힌다. */
  readonly narrowMax: number;
}

/**
 * 말풍선 하나를 펼쳤을 때의 자리. 방향과 다른 말풍선은 접혔을 때 그대로 두고 남는 높이를 펼친 말이 쓴다.
 * 읽을 만한 높이가 안 나올 때만 오래된 말부터 잠시 비키고, 가장 최근 말은 마지막까지 남긴다.
 * `need`는 다 펼친 높이이며 아직 재지 않았으면 null이다.
 */
export function resolveQuickBubbleExpansion({ budget, heights, visibleCount, index, need }: {
  readonly budget: number;
  readonly heights: readonly number[];
  readonly visibleCount: number;
  readonly index: number;
  readonly need: number | null;
}): QuickBubbleExpansion {
  const others = heights.flatMap((_, at) => at !== index && at >= heights.length - visibleCount ? [at] : []);
  const roomBeside = (kept: readonly number[]): number =>
    budget - kept.reduce((sum, at) => sum + Math.ceil(heights[at] ?? 44) + QUICK_BUBBLE_GAP_PX, 0);
  const readable = Math.min(need ?? QUICK_BUBBLE_READABLE_PX, QUICK_BUBBLE_READABLE_PX);
  const kept = [...others];
  while (kept.length > 0 && roomBeside(kept) < readable) kept.shift();
  const maxHeight = Math.max(QUICK_BUBBLE_MIN_ABOVE_PX, Math.min(QUICK_BUBBLE_TALLEST_PX, roomBeside(kept)));
  return {
    shown: [...kept, index].sort((a, b) => a - b),
    maxHeight,
    narrowMax: Math.min(QUICK_BUBBLE_NARROW_MAX_PX, maxHeight),
  };
}
