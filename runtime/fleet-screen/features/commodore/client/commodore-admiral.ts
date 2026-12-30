import { addAdmiralCounts, type CommodoreAdmiralCounts, type CommodoreAdmiralLine, type CommodoreAdmiralReport } from "@fleet-console/protocol/features/commodore/shared/admiral-exchange";
import type { CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { AgentConversationEntry } from "../../execution/shared/chat-renderer.js";

/** 아랫줄이 보고 대신 말하는 지금. 보고가 있으면 그 글 뒤에 짧게 붙는다. */
export type AdmiralExchangeState = "waiting" | "running" | "asked" | "unreported" | "failed" | "cancelled";
type Request = Extract<CommodoreAdmiralLine, { kind: "request" }>;

/** 대화에 한 자리로 서는 주고받음. 사이에 사람과의 대화가 끼면 이어진 보고는 온 자리에 따로 선다. */
export interface AdmiralExchange {
  readonly key: string;
  readonly seq: number;
  readonly at: number;
  readonly request?: Request;
  /** 앞자리에서 이미 보인 요청에 이어진 보고다. 접었을 때는 보고만 보인다. */
  readonly continued: boolean;
  readonly counts: CommodoreAdmiralCounts;
  readonly said: readonly { readonly kind: "text" | "report"; readonly at: number; readonly text: string }[];
  readonly state: AdmiralExchangeState | null;
  readonly error?: string;
  readonly detail?: string;
}

/** 답을 기다리는 질문의 기한. 호스트의 대기·답변 기한을 합친 것보다 길다. 지나면 답이 오지 않는다. */
const QUESTION_LIFETIME_MS = 60 * 60_000;
const DIALOGUE: ReadonlySet<CommodoreTranscriptEntry["kind"]> = new Set(["message", "text", "sent", "received", "ask", "ask-answered", "read-media"]);

type Draft = { -readonly [K in keyof AdmiralExchange]: AdmiralExchange[K] } & { last: number; started: boolean; asking: boolean };

/** 접은 줄을 자리별로 묶는다. `entries`는 사람의 기록이고 자리를 가르는 데만 쓴다. */
export function admiralExchanges(lines: readonly CommodoreAdmiralLine[], entries: readonly CommodoreTranscriptEntry[], now = Date.now()): readonly AdmiralExchange[] {
  const dialogue = entries.flatMap((entry) => DIALOGUE.has(entry.kind) ? [entry.seq] : []);
  const talkedBetween = (after: number, before: number) => dialogue.some((seq) => seq > after && seq < before);
  // 턴은 하나씩 돈다. 뒤에 다른 턴이나 세션이 섰으면 결말 없이 끊긴 턴이다.
  const boundaries = [
    ...entries.flatMap((entry) => entry.kind === "wake" || entry.kind === "session" ? [entry.seq] : []),
    ...lines.flatMap((line) => line.kind === "turn" ? [line.seq] : []),
  ];
  const groups = new Map<string, CommodoreAdmiralLine[]>();
  for (const line of lines) { const group = groups.get(line.id); if (group) group.push(line); else groups.set(line.id, [line]); }
  const out: Draft[] = [];
  for (const [id, group] of groups) {
    const placed: Draft[] = [];
    let request: Request | undefined;
    let carried: CommodoreAdmiralCounts = {};
    let turnSeq = -1;
    let turnAt = 0;
    let reportedAt = -1;
    const interim: CommodoreAdmiralReport[] = [];
    const open = (line: CommodoreAdmiralLine, continued: boolean): Draft => {
      const draft: Draft = { key: `admiral:${id}:${placed.length}`, seq: line.seq, at: line.at, ...(request ? { request } : {}), continued, counts: carried, said: [], state: null, last: line.seq, started: false, asking: false };
      carried = {};
      placed.push(draft);
      return draft;
    };
    /** 이 줄이 설 자리. 아직 시작하지 않은 요청은 일을 시작한 자리로 옮긴다. */
    const place = (line: CommodoreAdmiralLine): Draft => {
      const current = placed.at(-1);
      if (!current) return open(line, request !== undefined || line.kind !== "request");
      if (request?.question || !talkedBetween(current.last, line.seq)) return current;
      if (!current.started) { current.seq = line.seq; return current; }
      return open(line, true);
    };
    const settle = (draft: Draft, state: AdmiralExchangeState | null, error?: string, detail?: string) => {
      draft.state = state;
      delete draft.error; delete draft.detail;
      if (error) draft.error = error;
      if (detail) draft.detail = detail;
    };
    for (const line of group) {
      if (line.kind === "request") {
        request = line;
        if (!line.earlier) settle(open(line, false), line.question ? "running" : "waiting");
        continue;
      }
      const running = turnSeq >= 0 ? placed.at(-1) : undefined;
      const draft = running ?? place(line);
      draft.last = line.kind === "steps" ? line.through : line.seq;
      switch (line.kind) {
        case "progress": interim.push({ at: line.at, text: line.text }); break;
        case "reported": reportedAt = draft.said.length; break;
        case "turn": reportedAt = -1; interim.length = 0; turnSeq = line.seq; turnAt = line.at; draft.started = true; draft.asking = false; settle(draft, "running"); break;
        case "steps": draft.counts = addAdmiralCounts(draft.counts, line.counts); break;
        case "said": draft.said = [...draft.said, { kind: "text", at: line.at, text: line.text }]; break;
        case "ask": draft.asking = true; if (!running) settle(draft, "asked"); break;
        case "answered": draft.asking = false; if (draft.state === "asked") settle(draft, "waiting"); break;
        case "report":
        case "end": {
          draft.started = true;
          turnSeq = -1;
          const reports = [...interim.splice(0), ...line.reports];
          // 보고 도구를 쓰지 않은 턴은 마지막 글이 제독에게 간 답이다. 보고와 똑같은 글은 한 번만 보인다.
          if (line.kind === "end") {
            const words = new Set(reports.map((report) => report.text.trim()));
            // 보고한 뒤에 덧붙인 글은 제독에게 간 말이 아니다.
            if (words.size && reportedAt >= 0) draft.said = draft.said.slice(0, reportedAt);
            draft.said = draft.said.filter((item) => item.kind === "report" || !words.has(item.text.trim()));
            const answer = line.outcome === "ok" && !reports.length && !draft.asking ? draft.said.findLastIndex((item) => item.kind === "text" && item.at >= turnAt) : -1;
            if (answer >= 0) draft.said = draft.said.map((item, index) => index === answer ? { ...item, kind: "report" as const } : item);
          }
          draft.said = [...draft.said, ...reports.map((report) => ({ kind: "report" as const, ...report }))];
          if (line.kind === "report") { settle(draft, null); break; }
          draft.counts = addAdmiralCounts(draft.counts, line.counts);
          const reported = draft.said.some((item) => item.kind === "report");
          if (line.outcome === "cancelled") settle(draft, "cancelled");
          else if (line.outcome === "error") settle(draft, "failed", line.error, line.detail);
          else if (draft.asking) settle(draft, "asked");
          else if (reported) settle(draft, null);
          // 조용히 끝난 이어진 턴은 자리를 남기지 않는다. 한 일은 다음 보고에 함께 센다.
          else if (draft.continued && placed.length > 1) { carried = draft.counts; placed.pop(); }
          else settle(draft, "unreported");
          break;
        }
        case "failed": turnSeq = -1; settle(draft, "failed", line.error, line.detail ?? draft.detail); break;
        case "dropped": turnSeq = -1; if (line.recalled) settle(draft, "cancelled"); else settle(draft, "failed", line.error, line.detail); break;
      }
    }
    const final = placed.at(-1);
    if (final?.state === "running") {
      const cut = request?.question ? now - final.at > QUESTION_LIFETIME_MS : boundaries.some((seq) => seq > turnSeq);
      if (cut) settle(final, request?.question ? "failed" : "unreported");
    }
    // 뒤에 이어진 자리가 있으면 앞자리의 지금은 지난 일이다.
    for (const draft of placed.slice(0, -1)) if (draft.state !== "failed" && draft.state !== "cancelled") settle(draft, null);
    out.push(...placed);
  }
  return out.sort((a, b) => a.seq - b.seq);
}

/** 확정된 대화 줄 사이에 기록 순서대로 끼운다. 자문처럼 기록 번호가 없는 줄은 앞줄을 따른다. */
export function withAdmiralExchanges(items: readonly AgentConversationEntry[], exchanges: readonly AdmiralExchange[], row: (exchange: AdmiralExchange) => AgentConversationEntry): readonly AgentConversationEntry[] {
  if (!exchanges.length) return items;
  const out: AgentConversationEntry[] = [];
  let next = 0;
  for (const item of items) {
    const seq = Number(/^c(\d+)$/u.exec(item.id)?.[1] ?? Number.NaN);
    while (next < exchanges.length && exchanges[next]!.seq < seq) out.push(row(exchanges[next++]!));
    out.push(item);
  }
  for (; next < exchanges.length; next++) out.push(row(exchanges[next]!));
  return out;
}
