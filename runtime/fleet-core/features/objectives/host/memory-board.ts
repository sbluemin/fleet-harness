/** 사령관 메모리 정리에 주는 보드 읽기 — 해당 사령관 소유 목표만, 짧게 정리·마스킹한 문자열로 돌려준다. */

import type { CommodoreBoardMemoryEvidence, CommodoreBoardMemorySummaryItem, CommodoreBoardMemorySummaryPr } from "../shared/commodore-board.js";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ObjectiveStore } from "./store.js";

const MAX_BOARD_EVIDENCE_SUMMARY = 400;
/** 정리 근거로 확인할 출처 목표 수 — 95개 기억의 고유 출처(실측 53건)가 잘리지 않을 만큼. */
const MAX_BOARD_EVIDENCE_OBJECTIVES = 100;
const DEFAULT_BOARD_SUMMARY_ITEMS = 120;
const MAX_BOARD_SUMMARY_ITEMS = 200;
const MAX_BOARD_SUMMARY_PRS = 4;
const MAX_BOARD_SUMMARY_TEXT = 120;

/** 보드 문자열을 정리 입력에 싣기 전 — 비밀값·홈 경로를 가리고 개행·제어문자를 공백 하나로 접는다. */
export function maskBoardText(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/giu, "$1 ***")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/gu, "sk-***")
    .replace(/\b(api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|oauth[_-]?token|client[_-]?secret|authorization|password|secret)\b(["']?\s*[=:]\s*["']?)[^\s"',;}]{4,}/giu, "$1$2***")
    .replace(/\/(?:Users|home)\/[^/\s"']+/gu, "/$HOME")
    .replace(/[A-Za-z]:\\Users\\[^\\\s"']+/gu, "C:\\Users\\***");
}

/** 코드 포인트 단위로 자른다 — 서로게이트 쌍을 가르지 않는다. */
function clipBoardText(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

function boardSummaryStatus(objective: Objective): CommodoreBoardMemorySummaryItem["status"] {
  return objective.archived ? "archived" : objective.done ? "done" : "open";
}

type ObjectivePrResult = Extract<Objective["results"][number], { kind: "pr" }>;

function boardPrState(result: ObjectivePrResult): CommodoreBoardMemorySummaryPr["state"] {
  const state = result.observation.state;
  return state === "open" || state === "merged" || state === "closed" ? state : result.observation.lastSuccess?.state;
}

function boardPrTitle(result: ObjectivePrResult): string | undefined {
  const raw = result.observation.title ?? result.label;
  const title = raw ? clipBoardText(maskBoardText(raw), MAX_BOARD_SUMMARY_TEXT) : "";
  return title || undefined;
}

/** `PR #3058(merged): 제목` — 상태·제목은 아는 것만 붙인다. */
function formatBoardPrRef(result: ObjectivePrResult): string {
  const state = boardPrState(result);
  const title = boardPrTitle(result);
  return `PR #${result.number}${state ? `(${state})` : ""}${title ? `: ${title}` : ""}`;
}

function formatBoardSummaryItem(objective: Objective): CommodoreBoardMemorySummaryItem {
  // 같은 정규 PR URL은 한 번만, 최근에 붙은 PR부터 목표당 상한까지.
  const prs: CommodoreBoardMemorySummaryPr[] = [];
  const seen = new Set<string>();
  for (const result of [...objective.results].reverse()) {
    if (prs.length >= MAX_BOARD_SUMMARY_PRS) break;
    if (result.kind !== "pr" || seen.has(result.url)) continue;
    seen.add(result.url);
    const state = boardPrState(result);
    const title = boardPrTitle(result);
    prs.push({ number: result.number, ...(state ? { state } : {}), ...(title ? { title } : {}) });
  }
  return {
    objectiveId: objective.id,
    title: clipBoardText(maskBoardText(objective.title), MAX_BOARD_SUMMARY_TEXT),
    status: boardSummaryStatus(objective),
    updatedAt: objectiveUpdatedAt(objective),
    prs: prs.reverse(),
  };
}

function objectiveUpdatedAt(objective: Objective): number {
  return objective.boardUpdatedAt ?? objective.done?.at ?? objective.removed?.at ?? objective.createdAt;
}

/** 정리 재확인 근거 — 요청한 출처 목표(상한까지)와 선택적 최근 목표 중 이 사령관 소유 목표만. */
export function boardMemoryEvidence(
  store: Pick<ObjectiveStore, "find" | "records">,
  commodoreId: string,
  objectiveIds: readonly string[],
  options?: { readonly recentLimit?: number },
): CommodoreBoardMemoryEvidence[] {
  const picked = new Map<string, Objective>();
  for (const id of objectiveIds.slice(0, MAX_BOARD_EVIDENCE_OBJECTIVES)) {
    if (picked.has(id)) continue;
    const found = store.find(id);
    if (found && found.commodoreId === commodoreId) picked.set(found.id, found);
  }
  const recentLimit = Math.max(0, Math.min(5, options?.recentLimit ?? 0));
  if (recentLimit > 0) {
    const recent = [...store.records(commodoreId)]
      .sort((a, b) => objectiveUpdatedAt(b) - objectiveUpdatedAt(a))
      .slice(0, recentLimit);
    for (const found of recent) {
      if (!picked.has(found.id)) picked.set(found.id, found);
    }
  }
  return [...picked.values()].map(formatBoardMemoryEvidence);
}

/**
 * 짧은 보드 요약 — 이 사령관 소유이며 제거되지 않은 목표만(방어적으로 다시 거른다).
 * 진행 중(open)을 최신순으로 먼저 담고, 남은 한도에 완료·보관 목표를 최신순으로 담는다.
 */
export function boardMemorySummary(
  records: readonly Objective[],
  commodoreId: string,
  options?: { readonly limit?: number },
): CommodoreBoardMemorySummaryItem[] {
  const limit = Math.max(0, Math.min(MAX_BOARD_SUMMARY_ITEMS, Math.floor(options?.limit ?? DEFAULT_BOARD_SUMMARY_ITEMS)));
  if (!(limit > 0)) return [];
  const owned = records.filter((objective) => objective.commodoreId === commodoreId && !objective.removed);
  const newestFirst = (a: Objective, b: Objective) => objectiveUpdatedAt(b) - objectiveUpdatedAt(a);
  const open = owned.filter((objective) => boardSummaryStatus(objective) === "open").sort(newestFirst);
  const settled = owned.filter((objective) => boardSummaryStatus(objective) !== "open").sort(newestFirst);
  return [...open, ...settled].slice(0, limit).map(formatBoardSummaryItem);
}

function formatBoardMemoryEvidence(objective: Objective): CommodoreBoardMemoryEvidence {
  const status: CommodoreBoardMemoryEvidence["status"] = objective.removed ? "removed" : objective.archived ? "archived" : objective.done ? "done" : "open";
  const parts: string[] = [`status=${status}`];
  if (objective.removed?.reason) parts.push(`removed: ${objective.removed.reason}`);
  if (objective.removed?.mergedInto) parts.push(`mergedInto: ${objective.removed.mergedInto.id}`);
  for (const decision of objective.decisions.slice(-2)) {
    const chosen = decision.question.options.filter((option) => decision.answer.selectedOptionIds.includes(option.id)).map((option) => option.label);
    const label = [decision.question.header ?? decision.question.text, chosen.length ? chosen.join(", ") : null].filter(Boolean).join(" -> ");
    if (label) parts.push(`decision: ${label}`);
  }
  const metCount = objective.criteria.filter((criterion) => criterion.met).length;
  if (objective.criteria.length > 0) parts.push(`criteria: ${metCount}/${objective.criteria.length} met`);
  for (const result of objective.results.slice(-2)) {
    const ref = result.kind === "pr" ? formatBoardPrRef(result) : result.label || result.kind;
    if (ref) parts.push(`result: ${ref}`);
  }
  const retro = objective.handoff?.retrospective;
  if (retro) {
    for (const point of [...retro.wentWell.slice(0, 1).map((item) => item.point), ...retro.fellShort.slice(0, 1).map((item) => item.point)]) {
      if (point.trim()) parts.push(`handoff: ${point}`);
    }
  }
  const summary = clipBoardText(maskBoardText(parts.join(" | ")), MAX_BOARD_EVIDENCE_SUMMARY);
  return {
    objectiveId: objective.id,
    title: clipBoardText(maskBoardText(objective.title), MAX_BOARD_SUMMARY_TEXT),
    status,
    updatedAt: objectiveUpdatedAt(objective),
    summary,
  };
}
