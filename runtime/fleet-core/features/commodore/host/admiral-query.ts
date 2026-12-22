import type { CommodoreMessageInput } from "./messaging.js";
import type { CommodoreStore } from "./store.js";

export const MAX_ADMIRAL_QUERY_REPLY = 4_000;
const MAX_TRAIL = 40;

export interface AdmiralQuery {
  readonly queryId: string;
  readonly question: string;
  /** 입안 중의 질문. 답은 방법, 막히면, 확인 시점 세 줄이다. */
  readonly plan?: true;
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
  if (query.plan) {
    return [
      "[Admiral question · read-only · planning live with the person, who is watching and waits for you] Answer from context and memory; open at most a few Theater files. Do not change anything or create Objectives. Write no chat text.",
      `Reply once, soon, via commodores {"action":"message","to":"admiral","replyTo":"${query.queryId}","text":…}. text = exactly three lines in the question's language, each one short spoken sentence under 60 characters, no labels or bullets: 1) how you would do it 2) what you would do if that gets stuck 3) when or by what sign you will know it works. Say only the one thing that matters most in each.`,
      "Start with the action, never with what is unknown, unconfirmed or impossible. Do not state a guess as fact; line 3 is where you settle it.",
      `> ${query.question.replaceAll("\n", "\n> ")}`,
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
  readonly store: Pick<CommodoreStore, "read">;
  readonly acceptsMessage: (commodoreId: string) => boolean;
  readonly assertWritable: (commodoreId: string) => void;
  readonly enqueue: (commodoreId: string, request: AdmiralQueryRequest) => void;
  readonly cancel: (commodoreId: string, queryId: string) => void;
}) {
  let inbox: AdmiralQueryInbox | null = null;
  const pending = new Map<string, { readonly commodoreId: string; replied: boolean; readonly trail: AdmiralQueryToolTrail[] }>();
  let disposed = false;

  return {
    connect(next: AdmiralQueryInbox): () => void {
      inbox = next;
      return () => { if (inbox === next) inbox = null; };
    },
    ask(commodoreId: string, query: AdmiralQuery) {
      if (disposed) throw new Error("commodore_unavailable");
      deps.assertWritable(commodoreId);
      const state = deps.store.read(commodoreId);
      if (!state) throw new Error("unknown_commodore");
      if (!deps.acceptsMessage(commodoreId)) throw new Error("commodore_unavailable");
      const { queryId } = query;
      if (pending.has(queryId)) throw new Error("invalid_request");
      const entry = { commodoreId, replied: false, trail: [] as AdmiralQueryToolTrail[] };
      pending.set(queryId, entry);
      try {
        deps.enqueue(commodoreId, {
          query,
          start: () => inbox?.start(commodoreId, queryId) ?? null,
          onTool(name, ok) {
            if (entry.trail.length < MAX_TRAIL) entry.trail.push({ name, ok });
          },
          finish(code) {
            if (pending.get(queryId) !== entry) return;
            pending.delete(queryId);
            if (entry.replied) return;
            try { inbox?.failed({ commodoreId, queryId, code, tools: entry.trail }); }
            catch { /* 제독 쪽 만료가 정리한다. */ }
          },
        });
      } catch (error) {
        pending.delete(queryId);
        throw error;
      }
      return { commodoreId, commodoreAlias: state.alias ?? "Commodore" };
    },
    /** 제독 쪽 원장은 이미 닫혔다. 뒤늦은 답은 `unknown_query`로 거절한다. */
    cancel(commodoreId: string, queryId: string): void {
      if (pending.get(queryId)?.commodoreId !== commodoreId) return;
      pending.delete(queryId);
      deps.cancel(commodoreId, queryId);
    },
    reply(from: string, input: Pick<CommodoreMessageInput, "text" | "replyTo" | "attachmentIds">) {
      const queryId = input.replyTo;
      const current = queryId ? pending.get(queryId) : undefined;
      if (input.attachmentIds?.length) throw new Error("attachment_not_available");
      if (!queryId || !current || current.commodoreId !== from) throw new Error("unknown_query");
      if (current.replied) throw new Error("query_already_answered");
      if (input.text.length > MAX_ADMIRAL_QUERY_REPLY) throw new Error("reply_too_long");
      if (!inbox) throw new Error("admiral_unavailable");
      // 회신 도구 자신의 tool-end는 이 호출 뒤에 오므로 성공 줄을 여기서 남긴다.
      inbox.reply({ commodoreId: from, queryId, text: input.text, tools: [...current.trail, { name: "commodores", ok: true }] });
      current.replied = true;
      return { to: "admiral", replyTo: queryId, delivered: true };
    },
    dispose() {
      disposed = true;
      pending.clear();
      inbox = null;
    },
  };
}
