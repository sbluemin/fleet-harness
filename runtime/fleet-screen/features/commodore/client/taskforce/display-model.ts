import type {
  TaskforceJudgingSnapshot,
  TaskforceLedgerEntry,
  TaskforceSummary,
} from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";

export interface TaskforceReadCursor {
  readonly seq: number;
  readonly readCommodoreCount: number;
}

export type TaskforceMemberStatusKind = "reviewing" | "waiting" | "silent" | "failed";

export interface TaskforceMemberStatus {
  readonly commodoreId: string;
  readonly kind: TaskforceMemberStatusKind;
}

export interface SupersededGroup {
  readonly targetSeq: number;
  readonly supersededBySeq: number;
  readonly replies: readonly TaskforceLedgerEntry[];
}

export interface TaskforceSupersedesAnalysis {
  readonly supersededBy: ReadonlyMap<number, TaskforceLedgerEntry>;
  readonly groupsByTargetSeq: ReadonlyMap<number, SupersededGroup>;
  readonly foldedEntryToTarget: ReadonlyMap<number, number>;
  readonly anchorBeforeSeq: ReadonlyMap<number, readonly number[]>;
}

/** 미열람 집계 대상 발언 — 본문이 있는 사령관 답변만 세며 관리(system)·사람·빈 작업 항목은 제외한다. */
export function isCountableTaskforceReply(entry: TaskforceLedgerEntry): boolean {
  return entry.speaker.kind === "commodore" && entry.text.trim().length > 0;
}

/** 답변의 원문 이동 및 대체 묶음 판단 기준 — 명시적 replyTo 우선, 없으면 서버 화면용 respondingTo. */
export function replySourceSeq(entry: TaskforceLedgerEntry): number | undefined {
  return entry.replyTo ?? entry.respondingTo;
}

/** 원문·주제 미리보기용 짧은 한 줄 발췌 — 마크다운 표식과 줄바꿈을 걷는다. */
export function extractTaskforceExcerpt(text: string, maxChars = 42): string {
  const first = text
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*(?:>\s?|#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)/u, "")
        .replace(/[*`~_]/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .find((line) => line.length > 0) ?? "";
  if (first.length <= maxChars) return first;
  return `${first.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/** 방의 로드된 원장 구간과 전체 사령관 발언 수로부터 `readSeq`까지 읽은 사령관 답변 수를 계산한다. */
export function computeReadCommodoreCountAtSeq(
  entries: readonly TaskforceLedgerEntry[],
  totalCommodoreCount: number,
  readSeq: number,
): number {
  let unreadAfter = 0;
  for (const entry of entries) {
    if (entry.seq > readSeq && isCountableTaskforceReply(entry)) {
      unreadAfter += 1;
    }
  }
  return Math.max(0, totalCommodoreCount - unreadAfter);
}

/** 목록·대화 공통 미열람 답변 수 — summary.counts.commodore와 저장한 읽음 수의 차이를 우선한다. */
export function computeTaskforceUnreadCount(
  summary: Pick<TaskforceSummary, "lastSeq" | "counts">,
  cursor: TaskforceReadCursor | undefined,
): number {
  if (!cursor) return 0;
  if (summary.lastSeq <= cursor.seq) return 0;
  return Math.max(0, summary.counts.commodore - cursor.readCommodoreCount);
}

/**
 * 명시적 대체(`supersedes`)와 답글(`replyTo ?? respondingTo`)을 분석한다.
 * - 명시적으로 대체된 앞선 사람 요청의 답만 묶어 접는다(보충 질문은 접지 않는다).
 * - 대체 이후 늦게 도착한 이전 요청의 답도 같은 묶음에 합쳐 대체 요청 바로 앞에 배치한다.
 */
export function analyzeTaskforceSupersedes(entries: readonly TaskforceLedgerEntry[]): TaskforceSupersedesAnalysis {
  const bySeq = new Map<number, TaskforceLedgerEntry>();
  for (const entry of entries) bySeq.set(entry.seq, entry);

  const supersededBy = new Map<number, TaskforceLedgerEntry>();
  for (const entry of entries) {
    if (entry.speaker.kind !== "person" || entry.supersedes === undefined) continue;
    const targetSeq = entry.supersedes;
    if (targetSeq >= entry.seq) continue;
    const target = bySeq.get(targetSeq);
    if (target && target.speaker.kind !== "person") continue;
    if (!supersededBy.has(targetSeq)) {
      supersededBy.set(targetSeq, entry);
    }
  }

  const groupsByTargetSeq = new Map<number, SupersededGroup>();
  const foldedEntryToTarget = new Map<number, number>();
  const anchorBeforeSeq = new Map<number, number[]>();

  if (supersededBy.size === 0) {
    return { supersededBy, groupsByTargetSeq, foldedEntryToTarget, anchorBeforeSeq };
  }

  const resolveSupersededTarget = (entry: TaskforceLedgerEntry): number | undefined => {
    let cursor = replySourceSeq(entry);
    const visited = new Set<number>([entry.seq]);
    while (cursor !== undefined && !visited.has(cursor)) {
      if (supersededBy.has(cursor)) return cursor;
      visited.add(cursor);
      const parent = bySeq.get(cursor);
      if (!parent || parent.speaker.kind !== "commodore") return undefined;
      cursor = replySourceSeq(parent);
    }
    return undefined;
  };

  const repliesByTarget = new Map<number, TaskforceLedgerEntry[]>();
  for (const entry of entries) {
    if (entry.speaker.kind !== "commodore") continue;
    // 빈 본문 보드 작업 전용 항목은 기존 replyTo 묶음 규칙이 처리한다.
    if (!entry.text.trim() && !entry.images?.length) continue;
    const targetSeq = resolveSupersededTarget(entry);
    if (targetSeq === undefined) continue;
    const list = repliesByTarget.get(targetSeq);
    if (list) list.push(entry);
    else repliesByTarget.set(targetSeq, [entry]);
    foldedEntryToTarget.set(entry.seq, targetSeq);
  }

  for (const [targetSeq, replacer] of supersededBy) {
    const replies = repliesByTarget.get(targetSeq);
    if (!replies || replies.length === 0) continue;
    groupsByTargetSeq.set(targetSeq, {
      targetSeq,
      supersededBySeq: replacer.seq,
      replies,
    });
    const list = anchorBeforeSeq.get(replacer.seq);
    if (list) list.push(targetSeq);
    else anchorBeforeSeq.set(replacer.seq, [targetSeq]);
  }

  return { supersededBy, groupsByTargetSeq, foldedEntryToTarget, anchorBeforeSeq };
}

/**
 * 해당 성원에게 새 턴이 시작된 최신 시각 — 이전 턴의 무응답(`silent`)·오류(`failed`)가
 * 새 사람 발언이나 새 지목 이후까지 남지 않게 거르는 기준 시각이다.
 */
function latestRoundCutoffFor(entries: readonly TaskforceLedgerEntry[], memberId: string): number {
  let cutoff = 0;
  for (const entry of entries) {
    if (entry.speaker.kind === "person" || entry.speaker.kind === "admiral") {
      if (entry.at > cutoff) cutoff = entry.at;
    } else if (entry.speaker.kind === "commodore") {
      if (entry.speaker.commodoreId === memberId || entry.mentions.includes(memberId)) {
        if (entry.at > cutoff) cutoff = entry.at;
      }
    }
  }
  return cutoff;
}

/**
 * 대상별 현재 진행 상태를 계산한다.
 * - `judging` 안이면서 `reviewing` 안이면 `reviewing`(검토 중)
 * - `judging` 안이고 `reviewing` 밖일 때 `outcomes[id]`가 `failed`(재시도 대기)면 `failed`(전달 오류)를 우선하고, 아니면 `waiting`(전달 대기)
 * - `judging` 밖이고 최신 라운드 이후 `outcomes[id]`가 `silent`면 `silent`(답변 없이 종료), `failed`면 `failed`(전달 오류)
 */
export function computeTaskforceMemberStatuses(input: {
  readonly members: readonly string[];
  readonly entries: readonly TaskforceLedgerEntry[];
  readonly judging: readonly string[];
  readonly reviewing: readonly string[];
  readonly outcomes: Readonly<TaskforceJudgingSnapshot["outcomes"]>;
  readonly chainPaused: boolean;
}): readonly TaskforceMemberStatus[] {
  const { members, entries, judging, reviewing, outcomes, chainPaused } = input;
  const activeJudging = chainPaused ? new Set<string>() : new Set(judging);
  const activeReviewing = chainPaused ? new Set<string>() : new Set(reviewing);

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  const addId = (id: string) => {
    if (!seen.has(id)) {
      seen.add(id);
      orderedIds.push(id);
    }
  };
  for (const id of members) addId(id);
  for (const id of activeJudging) addId(id);

  const statuses: TaskforceMemberStatus[] = [];
  for (const id of orderedIds) {
    const outcome = outcomes[id];
    const outcomeFresh = outcome !== undefined && outcome.at >= latestRoundCutoffFor(entries, id);
    if (activeReviewing.has(id)) {
      statuses.push({ commodoreId: id, kind: "reviewing" });
      continue;
    }
    if (activeJudging.has(id)) {
      statuses.push({
        commodoreId: id,
        kind: outcomeFresh && outcome.outcome === "failed" ? "failed" : "waiting",
      });
      continue;
    }
    if (!outcomeFresh || (outcome.outcome !== "silent" && outcome.outcome !== "failed")) continue;
    statuses.push({ commodoreId: id, kind: outcome.outcome });
  }

  return statuses;
}
