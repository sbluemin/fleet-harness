import type { CommodoreMessageInput } from "./messaging.js";
import type { CommodoreStore } from "./store.js";
import { MAX_ADMIRAL_QUERY_TRAIL, type CommodoreTranscriptInput } from "@fleet-console/protocol/features/commodore/shared/contracts/types";

export const MAX_ADMIRAL_QUERY_REPLY = 4_000;
const MAX_TRAIL = MAX_ADMIRAL_QUERY_TRAIL;

export interface AdmiralQuery {
  readonly queryId: string;
  readonly question: string;
  /** 갑판에서 건넨 말. `question`이 말하는 법까지 담은 전문이고, 도는 동안 사령관의 쓰기 도구를 막는다. */
  readonly deck?: true;
}

export interface AdmiralQueryRequest {
  readonly query: AdmiralQuery;
  /** 처리 시작 시 원장이 정한 답변 기한. 대기 중 이미 종료된 질문이면 null. */
  readonly start: () => number | null;
  readonly onTool: (name: string, ok: boolean) => void;
  readonly finish: (code: string) => void;
}

/** 질문 원장에는 도구 이름·성공만 싣는다. */
export interface AdmiralQueryToolTrail { readonly name: string; readonly ok: boolean }

export interface AdmiralQueryInbox {
  start(commodoreId: string, queryId: string): number | null;
  reply(input: { readonly commodoreId: string; readonly queryId: string; readonly text: string; readonly tools: readonly AdmiralQueryToolTrail[] }): void;
  failed(input: { readonly commodoreId: string; readonly queryId: string; readonly code: string; readonly tools: readonly AdmiralQueryToolTrail[] }): void;
}

export function admiralQueryPrompt(query: AdmiralQuery): string {
  if (query.deck) {
    return [
      "[On deck · read-only · planning live with the person, who waits for you] Answer from context and memory. Do not change files or run commands that change anything; write actions are refused. Write no chat text.",
      `Say your line once, soon, via commodores {"action":"message","to":"admiral","replyTo":"${query.queryId}","text":…}.`,
      query.question,
    ].join("\n");
  }
  return [
    "[Admiral question · read-only] Use your context, memory and Theater files. Do not change anything or create Objectives. Write no chat text.",
    `Reply once via commodores {"action":"message","to":"admiral","replyTo":"${query.queryId}","text":…}. Give the conclusion and file:line evidence in under ${MAX_ADMIRAL_QUERY_REPLY} characters. State any uncertainty.`,
    `> ${query.question.replaceAll("\n", "\n> ")}`,
  ].join("\n");
}

/** 감독자가 본체 턴을 실행한다. 이쪽은 질문과 사령관을 묶고 제독에게 한 번만 결말을 전한다. */
export function createAdmiralMailbox(deps: {
  readonly store: Pick<CommodoreStore, "read" | "transcriptAppend">;
  readonly acceptsMessage: (commodoreId: string) => boolean;
  readonly assertWritable: (commodoreId: string) => void;
  readonly enqueue: (commodoreId: string, request: AdmiralQueryRequest) => void;
  readonly cancel: (commodoreId: string, queryId: string) => void;
}) {
  let inbox: AdmiralQueryInbox | null = null;
  const pending = new Map<string, { readonly commodoreId: string; replied: boolean; readonly trail: AdmiralQueryToolTrail[]; readonly query: AdmiralQuery; readonly own?: AdmiralQueryInbox }>();
  let disposed = false;
  /** 묻고 답한 말을 사령관 대화에 남긴다. 작전 입안 중의 말은 갑판의 것이라 남기지 않는다. 남기지 못해도 답은 전한다. */
  const note = (commodoreId: string, query: AdmiralQuery, entry: Omit<Extract<CommodoreTranscriptInput, { kind: "admiral-answer" }>, "queryId"> | Omit<Extract<CommodoreTranscriptInput, { kind: "admiral-question" }>, "queryId">) => {
    if (query.deck) return;
    try { deps.store.transcriptAppend(commodoreId, { ...entry, queryId: query.queryId } as CommodoreTranscriptInput); }
    catch (error) { console.warn(`[commodore] admiral question log failed: ${error instanceof Error ? error.message : String(error)}`); }
  };
  const toolNames = (trail: readonly AdmiralQueryToolTrail[]) => {
    const names = trail.flatMap(({ name, ok }) => ok ? [name] : []);
    return names.length ? { tools: names } : {};
  };

  return {
    connect(next: AdmiralQueryInbox): () => void {
      inbox = next;
      return () => { if (inbox === next) inbox = null; };
    },
    /** `own`을 주면 답이 제독의 질문 원장이 아니라 그 자리로 간다. */
    ask(commodoreId: string, query: AdmiralQuery, own?: AdmiralQueryInbox) {
      if (disposed) throw new Error("commodore_unavailable");
      deps.assertWritable(commodoreId);
      const state = deps.store.read(commodoreId);
      if (!state) throw new Error("unknown_commodore");
      if (!deps.acceptsMessage(commodoreId)) throw new Error("commodore_unavailable");
      const { queryId } = query;
      if (pending.has(queryId)) throw new Error("invalid_request");
      const entry = { commodoreId, replied: false, query, trail: [] as AdmiralQueryToolTrail[], ...(own ? { own } : {}) };
      pending.set(queryId, entry);
      try {
        deps.enqueue(commodoreId, {
          query,
          start: () => (own ?? inbox)?.start(commodoreId, queryId) ?? null,
          onTool(name, ok) {
            if (entry.trail.length < MAX_TRAIL) entry.trail.push({ name, ok });
          },
          finish(code) {
            if (pending.get(queryId) !== entry) return;
            pending.delete(queryId);
            if (entry.replied) return;
            note(commodoreId, query, { kind: "admiral-answer", error: code, ...toolNames(entry.trail) });
            try { (own ?? inbox)?.failed({ commodoreId, queryId, code, tools: entry.trail }); }
            catch { /* 제독 쪽 만료가 정리한다. */ }
          },
        });
      } catch (error) {
        pending.delete(queryId);
        throw error;
      }
      note(commodoreId, query, { kind: "admiral-question", text: query.question });
      return { commodoreId, commodoreAlias: state.alias ?? "Commodore" };
    },
    /** 제독 쪽 원장은 이미 닫혔다. 뒤늦은 답은 `unknown_query`로 거절한다. */
    cancel(commodoreId: string, queryId: string): void {
      if (pending.get(queryId)?.commodoreId !== commodoreId) return;
      const { query, trail, replied } = pending.get(queryId)!;
      pending.delete(queryId);
      if (!replied) note(commodoreId, query, { kind: "admiral-answer", error: "query_cancelled", ...toolNames(trail) });
      deps.cancel(commodoreId, queryId);
    },
    reply(from: string, input: Pick<CommodoreMessageInput, "text" | "replyTo" | "attachmentIds">) {
      const queryId = input.replyTo;
      const current = queryId ? pending.get(queryId) : undefined;
      if (input.attachmentIds?.length) throw new Error("attachment_not_available");
      if (!queryId || !current || current.commodoreId !== from) throw new Error("unknown_query");
      if (current.replied) throw new Error("query_already_answered");
      if (input.text.length > MAX_ADMIRAL_QUERY_REPLY) throw new Error("reply_too_long");
      const target = current.own ?? inbox;
      if (!target) throw new Error("admiral_unavailable");
      // 회신 도구 자신의 tool-end는 이 호출 뒤에 오므로 성공 줄을 여기서 남긴다.
      target.reply({ commodoreId: from, queryId, text: input.text, tools: [...current.trail, { name: "commodores", ok: true }] });
      current.replied = true;
      note(from, current.query, { kind: "admiral-answer", text: input.text, ...toolNames(current.trail) });
      return { to: "admiral", replyTo: queryId, delivered: true };
    },
    dispose() {
      disposed = true;
      pending.clear();
      inbox = null;
    },
  };
}
