import type { AdmiralAnswer, AdmiralAnswerFix, AdmiralTranscriptEntry } from "@fleet-console/protocol/features/admiral/shared/contracts";

type TextEntry = Extract<AdmiralTranscriptEntry, { readonly kind: "text" }>;
type QuestionEntry = Extract<AdmiralTranscriptEntry, { readonly kind: "question" }>;

/** 제독이 사령관에게 물은 일 한 줄. 다시 물었으면 마지막 질문의 상태를 따른다. */
export interface AdmiralAskLine {
  readonly questionId: string;
  readonly commodoreId: string;
  readonly alias: string;
  readonly question: string;
  readonly joined: boolean;
  readonly state: "waiting" | "again" | "answered" | "failed";
  /** 이 질문까지 풀어 준 마지막 답의 번호. */
  readonly answerSeq?: number;
}

export interface AdmiralAnswerFlow {
  /** 글 아래에 달리는 줄. 글 없이 묻기만 했으면 질문 항목의 번호에 달린다. */
  readonly lines: ReadonlyMap<number, readonly AdmiralAskLine[]>;
  /** 합친 답이 대신한 글과 그 답. */
  readonly replacedBy: ReadonlyMap<number, TextEntry>;
  /** 접히면 함께 접히는 글 가운데 줄을 가진 글. */
  readonly leadOf: ReadonlyMap<number, number>;
  /** 그 사이 나눈 말이 없어 새 답이 그 자리를 이어받은 앞 답. */
  readonly hidden: ReadonlySet<number>;
  /** 못 받았다는 말뿐이었는데 뒤에 답이 온 글. 지나간 뒤에는 줄도 남기지 않는다. */
  readonly spent: ReadonlySet<number>;
  /** 물은 말에 받은 답이 하나도 없는 글. 첫 답을 대신하지 못한다. */
  readonly unanswered: ReadonlySet<number>;
}

const EMPTY: AdmiralAnswerFlow = { lines: new Map(), replacedBy: new Map(), leadOf: new Map(), hidden: new Set(), spent: new Set(), unanswered: new Set() };

const answeredSome = (answer: AdmiralAnswer): boolean => answer.questionIds.some((id) => !answer.failedIds?.includes(id));

/** 두 답 사이에 다른 말이 없었는가. 없었으면 새 답은 앞 답의 자리를 이어받는다. */
export function continuesAnswer(transcript: readonly AdmiralTranscriptEntry[], from: number, to = Infinity): boolean {
  return !transcript.some((entry) => entry.seq > from && entry.seq < to
    && (entry.kind === "message" || entry.kind === "delegation" || entry.kind === "text") && !("planId" in entry && entry.planId));
}

/** 대화 기록에서 물음과 답을 잇는다. 이음이 없는 옛 기록은 아무것도 바꾸지 않는다. */
export function readAnswerFlow(transcript: readonly AdmiralTranscriptEntry[]): AdmiralAnswerFlow {
  const questions = transcript.filter((entry): entry is QuestionEntry => entry.kind === "question");
  const answers = transcript.filter((entry): entry is TextEntry & { readonly answer: AdmiralAnswer } => entry.kind === "text" && entry.answer !== undefined);
  if (!questions.length && !answers.length) return EMPTY;

  const retry = new Map(questions.flatMap((entry) => entry.retryOf ? [[entry.retryOf, entry.questionId] as const] : []));
  const latest = (id: string): string => { let at = id; for (let next = retry.get(at); next; next = retry.get(at)) at = next; return at; };
  const next = new Map(answers.flatMap((entry) => entry.answer.replaces !== undefined ? [[entry.answer.replaces, entry] as const] : []));
  const current = (entry: TextEntry): TextEntry => { let at = entry; for (let by = next.get(at.seq); by; by = next.get(at.seq)) at = by; return at; };
  const settled = new Map(answers.flatMap((entry) => entry.answer.questionIds.map((id) => [id, { failed: entry.answer.failedIds?.includes(id) === true, by: entry }] as const)));
  /** 그 말에 온 마지막 글. 아직 못 받은 질문의 줄은 여기에만 단다. */
  const lastFor = new Map(answers.flatMap((entry) => entry.answer.asked.map(({ seq }) => [seq, entry] as const)));
  /** 그 말을 풀어 준 답. 전하지 못했다는 알림은 답의 자리를 가로채지 않는다. */
  const solvedBy = new Map(answers.flatMap((entry) => answeredSome(entry.answer) ? entry.answer.asked.map(({ seq }) => [seq, current(entry)] as const) : []));

  const lineOf = (entry: QuestionEntry): AdmiralAskLine => {
    const id = latest(entry.questionId);
    const outcome = settled.get(id);
    return {
      questionId: id, commodoreId: entry.commodoreId, alias: entry.commodoreAlias, question: entry.question, joined: entry.joined === true,
      state: outcome ? outcome.failed ? "failed" : "answered" : id === entry.questionId ? "waiting" : "again",
      ...(outcome && !outcome.failed ? { answerSeq: current(outcome.by).seq } : {}),
    };
  };
  const once = (rows: readonly AdmiralAskLine[]) => [...new Map(rows.map((row) => [row.questionId, row])).values()];

  const lines = new Map<number, readonly AdmiralAskLine[]>();
  const replacedBy = new Map<number, TextEntry>();
  const leadOf = new Map<number, number>();
  const asked = questions.filter((entry) => !entry.retryOf);
  for (const messageSeq of new Set(asked.map((entry) => entry.messageSeq))) {
    const own = asked.filter((entry) => entry.messageSeq === messageSeq);
    const first = transcript.filter((entry): entry is TextEntry => entry.kind === "text" && entry.messageSeq === messageSeq && !entry.answer && !entry.planId);
    const lead = first.at(-1)?.seq ?? own.at(-1)!.seq;
    lines.set(lead, once(own.map(lineOf)));
    const by = solvedBy.get(messageSeq);
    if (by) for (const entry of first) { replacedBy.set(entry.seq, by); leadOf.set(entry.seq, lead); }
  }

  const hidden = new Set<number>();
  const spent = new Set<number>();
  const unanswered = new Set<number>();
  for (const entry of answers) {
    if (!entry.answer.asked.some(({ seq }) => solvedBy.has(seq))) unanswered.add(entry.seq);
    const by = next.get(entry.seq);
    if (by && continuesAnswer(transcript, entry.seq, by.seq)) { hidden.add(entry.seq); continue; }
    const seqs = new Set(entry.answer.asked.map(({ seq }) => seq));
    const rows = once(asked.filter((row) => seqs.has(row.messageSeq)).map(lineOf));
    if (by) {
      // 앞 답을 접으면 그 답이 전한 질문의 줄이 그 자리를 지킨다.
      const told = rows.filter((row) => entry.answer.questionIds.some((id) => latest(id) === row.questionId));
      if (!told.length) continue;
      if (!answeredSome(entry.answer) && told.every((row) => row.state === "answered")) spent.add(entry.seq);
      lines.set(entry.seq, told);
      leadOf.set(entry.seq, entry.seq);
      replacedBy.set(entry.seq, current(by));
    } else {
      const open = entry.answer.asked.some(({ seq }) => lastFor.get(seq) === entry) ? rows.filter((row) => row.state !== "answered") : [];
      if (open.length) lines.set(entry.seq, open);
    }
  }
  return { lines, replacedBy, leadOf, hidden, spent, unanswered };
}

/** 앞선 글에서 틀린 말에 줄을 긋는다. 꾸밈이 섞여 그대로 찾지 못하면 두고, 바로잡은 말은 합친 답에 있다. */
export function strikeFixes(text: string, fixes: readonly AdmiralAnswerFix[] | undefined): string {
  return (fixes ?? []).reduce((out, { before }) => before.includes("\n") ? out : out.replace(before, () => `~~${before}~~`), text);
}

const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s/u;

/** 결론 뒤에 한 줄을 끼울 수 있게 첫 문단을 가른다. 코드 블록과 띄어 쓴 목록은 가운데를 끊지 않는다. */
export function splitConclusion(text: string): readonly [string, string] {
  const lines = text.split("\n");
  let fence = "";
  let list = false;
  for (const [at, line] of lines.entries()) {
    const mark = /^\s*(`{3,}|~{3,})/u.exec(line)?.[1];
    if (mark && !fence) fence = mark;
    else if (mark && mark.startsWith(fence)) fence = "";
    else if (!fence && LIST_ITEM_RE.test(line)) list = true;
    else if (!fence && at > 0 && !line.trim()) {
      const next = lines.slice(at + 1).find((after) => after.trim());
      if (list && next && (LIST_ITEM_RE.test(next) || /^\s/u.test(next))) continue;
      return [lines.slice(0, at).join("\n"), lines.slice(at).join("\n").trim()];
    }
  }
  return [text, ""];
}

/** 합친 답이 왔거나 새 답으로 바뀐 글은 최근 글에서 뺀다. 답을 하나도 못 받았으면 첫 답이 그대로 남는다. */
export function staleAnswerSeqs(transcript: readonly AdmiralTranscriptEntry[]): ReadonlySet<number> {
  const { hidden, replacedBy } = readAnswerFlow(transcript);
  return new Set([...hidden, ...replacedBy.keys()]);
}
