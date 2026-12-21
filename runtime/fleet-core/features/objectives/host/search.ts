import { z } from "zod";
import { maskBoardText } from "./memory-board.js";

import { MAX_RETRO_PAIRS, type Objective, type Retrospective } from "@fleet-console/protocol/features/objectives/shared/types";

/**
 * 보드 검색 — 사령관(`fleet-commodore` objective search)과 지휘관·구성원(`fleet-commander`·`fleet-member` objective_search)이 같은 입력과 같은 함수로 부른다.
 * 원본은 한 사령관의 목표 기록(보관 포함, 정리된 목표 제외)이고, 범위는 호출하는 도구가 정한 사령관 하나다.
 * 단어는 모두(AND) 부분 문자열로 들어 있어야 하며, 목표 하나에 대표 칸 하나를 최신순·결정적으로 돌려준다. 자세한 것은 read 로 읽는다.
 */

export const SEARCH_PARTS = ["title", "brief", "mission", "criteria", "decision", "remark", "handoff", "ref", "followup"] as const;
export type SearchPart = typeof SEARCH_PARTS[number];
/** 제목은 모든 결과에 따로 실리므로 동점이면 본문을 보여 준다. */
const PART_PRIORITY: readonly SearchPart[] = ["decision", "handoff", "criteria", "mission", "remark", "ref", "followup", "brief", "title"];
export const SEARCH_STATUSES = ["open", "done", "archived", "any"] as const;
type SearchStatus = Exclude<typeof SEARCH_STATUSES[number], "any">;

const SNIPPET = 160;
const RESPONSE_BYTES = 8_000;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** 두 도구가 그대로 싣는 입력 모양. 범위(사령관)는 입력이 아니라 도구가 정한다. */
export const searchInputShape = {
  query: z.string().trim().min(1).max(200).describe("Words, all required (AND), each matched as a case-insensitive substring."),
  parts: z.array(z.enum(SEARCH_PARTS)).min(1).max(SEARCH_PARTS.length).optional().describe("Omitted, all. remark: plan/extension context, hand-to-person reasons. ref: PR, artifact, evidence results."),
  status: z.enum(SEARCH_STATUSES).optional().describe("open: not done, not archived. Default any, archived included."),
  since: day.optional().describe("YYYY-MM-DD, inclusive, on each objective's last-updated date (UTC)."),
  until: day.optional().describe("YYYY-MM-DD, inclusive."),
  limit: z.number().int().min(1).max(50).optional(),
  cursor: z.string().regex(/^\d{1,6}$/).optional().describe("nextCursor from the previous page of the same search."),
};
const searchInput = z.object(searchInputShape);
export type SearchInput = z.output<typeof searchInput>;

interface Cell { readonly part: SearchPart; readonly where: string; readonly text: string; readonly at: number }

export interface SearchHit {
  readonly objectiveId: string;
  readonly title: string;
  readonly status: SearchStatus;
  readonly date: string;
  readonly part: SearchPart;
  readonly where: string;
  readonly snippet: string;
  readonly matchedParts: readonly SearchPart[];
  readonly prs: readonly { readonly number: number; readonly url: string }[];
}

export interface SearchPage {
  readonly query: string;
  readonly total: number;
  readonly hits: readonly SearchHit[];
  readonly nextCursor: string | null;
}

const fold = (value: string) => value.normalize("NFKC").toLowerCase();
const statusOf = (objective: Objective): SearchStatus => objective.archived ? "archived" : objective.done ? "done" : "open";
const updatedAt = (objective: Objective) => objective.boardUpdatedAt ?? objective.done?.at ?? objective.createdAt;
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

/** 목표 하나의 검색 칸 — 저장된 값 하나가 칸 하나다. 시각이 없는 칸은 목표의 시각을 쓴다. */
function cellsOf(objective: Objective): readonly Cell[] {
  const at = updatedAt(objective);
  const cells: Cell[] = [];
  const add = (part: SearchPart, where: string, value: string | null | undefined, when = at) => { if (value?.trim()) cells.push({ part, where, text: value, at: when }); };
  add("title", "title", objective.title);
  add("brief", "brief", objective.note);
  objective.missions.forEach((mission, index) => {
    const where = `mission ${index + 1}`;
    add("mission", where, [mission.title, mission.text].filter(Boolean).join(" — "));
    for (const record of mission.records) add("mission", `${where} record`, record.lines.join("\n"), record.at);
  });
  objective.criteria.forEach((criterion, index) => {
    add("criteria", `criterion ${index + 1}`, criterion.text);
    add("criteria", `criterion ${index + 1} evidence`, criterion.met);
  });
  for (const proposal of objective.criteriaProposals) add("criteria", "criterion proposal", proposal.text ?? proposal.reason);
  for (const decision of objective.decisions) {
    const chosen = decision.question.options.filter((option) => decision.answer.selectedOptionIds.includes(option.id)).map((option) => option.label);
    add("decision", "decision", [decision.question.header, decision.question.text, chosen.length ? `→ ${chosen.join(", ")}` : null, decision.answer.text || null].filter(Boolean).join(" "), decision.at);
  }
  add("remark", "plan request", objective.planRequest);
  for (const round of objective.extensions) add("remark", `extension ${round.n}`, round.context, round.at);
  for (const hold of objective.personHolds) add("remark", `hand to person (${hold.target})`, hold.reason, hold.at);
  add("remark", "removal reason", objective.removed?.reason);
  const retrospective = (where: string, handoff: { readonly at: number; readonly retrospective?: Retrospective | null } | null | undefined) => {
    if (!handoff?.retrospective) return;
    const { wentWell, fellShort } = handoff.retrospective;
    add("handoff", where, [...wentWell.map((pair) => `${pair.point} — ${pair.because}`), ...fellShort.map((pair) => `${pair.point} — ${pair.ifOnly}`)].join("\n"), handoff.at);
  };
  retrospective("handoff", objective.handoff);
  for (const round of objective.extensions) retrospective(`handoff before extension ${round.n}`, round.previousHandoff);
  for (const result of objective.results) {
    const ref = result.kind === "pr" ? `PR #${result.number} ${result.url}` : result.kind === "artifact" ? result.url : result.name;
    add("ref", result.kind, [ref, result.label, result.note].filter(Boolean).join(" "), result.createdAt);
  }
  for (const followup of objective.followups) add("followup", "followup", [followup.title, followup.summary, followup.userImpact, followup.brief].filter(Boolean).join(" — "));
  return cells;
}

/** 첫 일치 주변 — 앞을 조금 남겨 문맥을 보이고, 줄바꿈은 공백으로 편다. */
function snippetOf(text: string, terms: readonly string[]): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const folded = fold(flat);
  const first = Math.min(...terms.map((term) => folded.indexOf(term)).filter((index) => index >= 0));
  // NFKC 가 길이를 바꾼 칸은 위치가 어긋날 수 있다 — 그때는 앞에서부터 보인다.
  const anchor = Number.isFinite(first) && folded.length === flat.length ? first : 0;
  const start = Math.max(0, Math.min(anchor - 40, flat.length - SNIPPET));
  // 대리 쌍의 반쪽으로 끝나거나 시작하지 않게 경계를 한 칸 안쪽으로 당긴다.
  const body = flat.slice(start, start + SNIPPET).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, "");
  return `${start > 0 ? "…" : ""}${body}${start + SNIPPET < flat.length ? "…" : ""}`;
}

/** 일치하는 목표마다 대표 칸 하나. 대표: 맞은 단어 수 → 부분 우선순위 → 칸 시각 최신 → 원본 순서. */
interface Match {
  readonly objective: Objective;
  readonly best?: Cell;
  readonly matchedParts: readonly SearchPart[];
}

function matchOf(objective: Objective, terms: readonly string[], parts: ReadonlySet<SearchPart>): Match | null {
  if (!terms.length) return { objective, matchedParts: [] };
  const matchedTerms = new Set<string>();
  const matchedParts = new Set<SearchPart>();
  let best: Cell | undefined, bestScore = 0;
  for (const cell of cellsOf(objective)) {
    if (!parts.has(cell.part)) continue;
    const value = fold(cell.text);
    let score = 0;
    for (const term of terms) {
      if (!value.includes(term)) continue;
      matchedTerms.add(term);
      score++;
    }
    if (!score) continue;
    matchedParts.add(cell.part);
    if (!best || score > bestScore || (score === bestScore && (PART_PRIORITY.indexOf(cell.part) < PART_PRIORITY.indexOf(best.part)
      || (cell.part === best.part && cell.at > best.at)))) {
      best = cell;
      bestScore = score;
    }
  }
  if (!best || matchedTerms.size !== terms.length) return null;
  return { objective, best, matchedParts: PART_PRIORITY.filter((part) => matchedParts.has(part)) };
}

// 조각·PR 목록은 실제로 내보낼 쪽만 만든다. 상태만 조회하면 본문을 훑지 않고 제목으로 대표한다.
function hitOf({ objective, best, matchedParts }: Match, terms: readonly string[]): SearchHit {
  return {
    objectiveId: objective.id, title: objective.title, status: statusOf(objective), date: dayOf(updatedAt(objective)),
    part: best?.part ?? "title", where: best?.where ?? "title",
    snippet: best ? snippetOf(best.text, terms) : objective.title, matchedParts,
    prs: objective.results.flatMap((result) => result.kind === "pr" ? [{ number: result.number, url: result.url }] : []),
  };
}

/** 한 사령관의 목표 기록을 찾는다. 호출자가 그 사령관의 목표만 넘긴다 — 이 함수는 범위를 넓히지 않는다. */
export function searchObjectives(objectives: readonly Objective[], input: SearchInput): SearchPage {
  // 받은 단어는 모두 맞춘다 — 단어 수는 query 길이(200자)가 묶는다.
  const terms = [...new Set(fold(input.query).split(/\s+/).filter(Boolean))];
  const parts = new Set<SearchPart>(input.parts ?? SEARCH_PARTS);
  const status = input.status ?? "any";
  const matched: Match[] = [];
  for (const objective of objectives) {
    if (objective.removed || (status !== "any" && statusOf(objective) !== status)) continue;
    if (input.since || input.until) {
      const date = dayOf(updatedAt(objective));
      if ((input.since && date < input.since) || (input.until && date > input.until)) continue;
    }
    const match = matchOf(objective, terms, parts);
    if (match) matched.push(match);
  }
  matched.sort(({ objective: a }, { objective: b }) => updatedAt(b) - updatedAt(a) || a.id.localeCompare(b.id));
  const offset = Math.min(Number(input.cursor ?? 0), matched.length);
  const limit = input.limit ?? 10;
  const hits: SearchHit[] = [];
  const frame = (entries: readonly SearchHit[]): SearchPage => ({ query: input.query, total: matched.length, hits: entries, nextCursor: offset + entries.length < matched.length ? String(offset + entries.length) : null });
  for (const match of matched.slice(offset, offset + limit)) {
    const hit = hitOf(match, terms);
    const next = frame([...hits, hit]);
    // 대표 칸 하나는 조각 길이로 묶여 예산 안에 든다 — 넘치면 다음 쪽으로 미룬다.
    if (hits.length && Buffer.byteLength(JSON.stringify(next), "utf8") > RESPONSE_BYTES) break;
    hits.push(hit);
  }
  return frame(hits);
}

// 브리핑의 독립된 ‘근거 목표 UUID, UUID.’ 문장만 인용이다. 자유 검색이나 임무 본문은 근거가 아니다.
const citedGoals = /(?:^|[.!?。][ \t]+)근거 목표[ \t]+([0-9a-f-]{36}(?:[ \t]*,[ \t]*[0-9a-f-]{36})*)[ \t]*(?=[.。](?:\s|$)|$)/gim;
const goalId = z.string().uuid();

function citesGoal(target: Objective, id: string): boolean {
  if (target.removed || target.merged.length || target.id === id || !goalId.safeParse(id).success) return false;
  // 첨부만 바꿔도 note 편집이다. 마지막 편집자로 원문 작성자를 대체하지 않고 이력이 잘렸으면 닫는다.
  const creator = target.addedBy;
  if (creator && (!("kind" in creator) || creator.commodoreId !== target.commodoreId)) return false;
  const edits = (target.actions ?? []).filter(action => action.kind === "edit");
  if (edits.length !== (target.actionCounts?.edit ?? 0)) return false;
  for (const { by, kinds } of edits) {
    if (kinds && !kinds.includes("note")) continue;
    if (by !== "human" && !(typeof by === "object" && by.kind === "commodore" && by.commodoreId === target.commodoreId)) return false;
  }
  for (const [, list] of target.note.matchAll(citedGoals)) {
    const ids = list!.toLowerCase().split(/[ \t]*,[ \t]*/);
    if (ids.includes(id) && ids.every(value => goalId.safeParse(value).success)) return true;
  }
  return false;
}

/** 지휘관이 지정한 근거 하나만 조회한다. 연결 여부와 원본 상태는 실패 응답으로 구별하지 않는다. */
export function linkedRetrospective(target: Objective, query: string, find: (id: string) => Objective | null) {
  const id = query.toLowerCase();
  if (!citesGoal(target, id)) return null;
  const source = find(id);
  const handoff = source?.handoff;
  if (!source?.done || source.removed || handoff?.by !== "commander" || !handoff.retrospective) return null;
  const { wentWell, fellShort } = handoff.retrospective;
  return {
    sourceObjectiveId: id, handoffAt: new Date(handoff.at).toISOString(),
    retrospective: {
      wentWell: wentWell.map(({ point, because }) => ({ point: maskBoardText(point), because: maskBoardText(because) })),
      fellShort: fellShort.map(({ point, ifOnly }) => ({ point: maskBoardText(point), ifOnly: maskBoardText(ifOnly) })),
    },
  };
}

/** 사령관만 쓰는 회고 후보. 인계 하나를 쪼개지 않고 원문 위치를 보존한다. */
export function retrospectivePage(objectives: readonly Objective[], input: Pick<SearchInput, "cursor" | "limit">) {
  const eligible = objectives.flatMap(({ id, title, done, handoff, removed }) => {
    if (removed || !done || handoff?.by !== "commander" || !handoff.retrospective?.fellShort.length) return [];
    return [{ id, title, completedAt: done.at, at: handoff.at, pairs: handoff.retrospective.fellShort }];
  }).sort((a, b) => b.completedAt - a.completedAt || a.id.localeCompare(b.id));
  const limit = Math.min(input.limit ?? 10, 10);
  type Source = { sourceObjectiveId: string; title: string; handoffAt: string; items: { index: number; ifOnly: string }[] };
  const hits: Source[] = [];
  let offset = Math.min(Number(input.cursor ?? 0), eligible.length);
  const page = (entries: Source[], end: number) => ({
    hits: entries,
    nextCursor: end < eligible.length ? String(end) : null,
    ...(end < eligible.length ? { guidance: "For retroRefs use only this page. Do not search or read further. Omit retroRefs if no clear match." } : {}),
  });
  for (; offset < eligible.length && hits.length < limit; offset++) {
    const source = eligible[offset]!;
    const items = source.pairs.slice(0, MAX_RETRO_PAIRS).flatMap(({ ifOnly }, index) => {
      const text = maskBoardText(ifOnly);
      return text ? [{ index, ifOnly: text }] : [];
    });
    if (!items.length) continue;
    const entry = { sourceObjectiveId: source.id, title: maskBoardText(source.title), handoffAt: new Date(source.at).toISOString(), items };
    if (Buffer.byteLength(JSON.stringify(page([...hits, entry], offset + 1))) > RESPONSE_BYTES) {
      // 크기 제한을 벗어난 옛 기록 하나가 다음 쪽을 막지 않게 한다.
      if (!hits.length) continue;
      break;
    }
    hits.push(entry);
  }
  return page(hits, offset);
}
