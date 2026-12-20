import type { ConsoleResidentAgentHost, ConsoleResidentSession } from "../../execution/host/agent/console-resident.js";
import type { ConsoleMcpTool } from "../../execution/shared/tools.js";
import type { AgentEffort } from "../../execution/shared/agent.js";
import { FLEET_COMMODORE_TOOL_GROUP, COMMODORES_TOOL_NAMES } from "@fleet-console/protocol/features/commodore/shared/tool-names";
import { refuse } from "./tool-results.js";
import { createTheaterFilesTool } from "./theater-files.js";
import type { CommodoreStore } from "./store.js";

/**
 * 제독의 읽기 전용 질문 — 사령관 신원으로 여는 단명 세션에서 답한다. 사령관의 메인 세션·턴은 건드리지 않는다.
 * 쓰기 수단은 세션 구성에서 뺀다: 내장은 읽기 셋뿐(Bash·Skill·브라우저·컴퓨터 사용·플러그인 없음),
 * 커스텀 도구는 읽기 action만, 회신은 commodores message(to:"admiral", replyTo:<이 질의>)만 통과한다.
 */
export const ADMIRAL_QUERY_BUILTINS = ["Read", "Glob", "Grep"] as const;
export const MAX_ADMIRAL_QUERY_REPLY = 4_000;
/** 질의 세션 한 턴의 상한 — 넘으면 끊고 제독에 실패로 알린다(제독 쪽 만료와 별개). */
export const ADMIRAL_QUERY_TURN_MS = 8 * 60_000;
/** 읽기로 선언됐지만 읽는 순간 상태를 바꾸는 도구(ask list는 답을 읽음 처리한다). */
const SIDE_EFFECT_TOOLS = new Set(["console_ask", "ask"]);

export interface AdmiralQuery {
  readonly queryId: string;
  readonly question: string;
  readonly expiresAt: number;
}

/** 제독 쪽 수신함 — 조립부가 잇는다. 거절은 오류 코드 예외로 돌려준다. */
export interface AdmiralQueryInbox {
  reply(input: { readonly commodoreId: string; readonly queryId: string; readonly text: string; readonly tools: readonly AdmiralQueryToolTrail[] }): void;
  failed(input: { readonly commodoreId: string; readonly queryId: string; readonly code: string; readonly tools: readonly AdmiralQueryToolTrail[] }): void;
}

const actionOf = (args: unknown): string | undefined => {
  const action = args && typeof args === "object" && !Array.isArray(args) ? (args as { action?: unknown }).action : undefined;
  return typeof action === "string" ? action : undefined;
};

/**
 * 질의 세션의 커스텀 도구 — 읽기 action이 하나도 없는 도구와 action 선언이 없는 도구는 싣지 않고,
 * 실은 도구도 호출마다 쓰기 action을 거절한다. commodores는 list와 이 질의에 대한 제독 회신만 통과한다.
 */
export function admiralQueryTools(tools: readonly ConsoleMcpTool[], queryId: string): readonly ConsoleMcpTool[] {
  return tools.flatMap((tool): ConsoleMcpTool[] => {
    if (SIDE_EFFECT_TOOLS.has(tool.name)) return [];
    const actions = tool.actionSchema?.actions;
    if (!actions) return [];
    const reads = new Set(Object.entries(actions).flatMap(([name, info]) => (info.kind === "read" ? [name] : [])));
    const commodores = COMMODORES_TOOL_NAMES.has(tool.name);
    if (!reads.size && !commodores) return [];
    return [{
      ...tool,
      execute: async (args, context) => {
        const action = actionOf(args);
        if (action && reads.has(action)) return tool.execute(args, context);
        if (commodores && action === "message") {
          const input = args as { to?: unknown; replyTo?: unknown; attachmentIds?: unknown };
          if (input.to === "admiral" && input.replyTo === queryId && input.attachmentIds === undefined) return tool.execute(args, context);
        }
        return refuse("admiral_query_read_only");
      },
    }];
  });
}

/** 질문 전용 래퍼 — 사람의 메시지·위임과 섞이지 않게 한다. 근거와 간결함, 회신 경로를 여기서만 지시한다. */
export function admiralQueryPrompt(query: AdmiralQuery, context: { readonly memory: string; readonly theaters: string; readonly alias: string; readonly recent: readonly string[] }): string {
  return [
    `[Admiral question · read-only · queryId ${query.queryId}]`,
    "The Admiral (the person's agent) asks you a question about your Theaters or Fleet behavior. This is not the person's message, a delegation, or a task: create nothing, change nothing. Writes are refused.",
    "Investigate with your file read/search tools (names vary by runtime) and read-only Fleet tools, then answer exactly once with commodores {\"action\":\"message\",\"to\":\"admiral\",\"replyTo\":\"" + query.queryId + "\",\"text\":…} — your only output; write no chat text.",
    `Answer: conclusion first, then evidence as file:line (relative to the Theater root) for each claim; under ${MAX_ADMIRAL_QUERY_REPLY} characters. If unsure or not found, say so plainly instead of guessing.`,
    context.memory,
    context.theaters,
    context.alias,
    ...(context.recent.length ? ["Your recent 1:1 conversation (reference only):", ...context.recent.map((line) => `- ${line}`)] : []),
    "Question:",
    `> ${query.question.replaceAll("\n", "\n> ")}`,
  ].filter(Boolean).join("\n\n");
}

export interface AdmiralQuerySessionSpec {
  readonly cwd: string;
  readonly model: string;
  readonly effort?: AgentEffort;
  readonly systemPrompt: string;
  readonly additionalDirectories: readonly string[];
  /** 사령관 세션과 같은 원천의 커스텀 도구 — 여기서 읽기 전용으로 좁힌다. */
  readonly tools: readonly ConsoleMcpTool[];
  readonly prompt: string;
}

/** 질의 세션의 열기 인자 — 내장·커스텀 도구 구성이 읽기 전용 경계의 전부다. */
export function admiralQuerySessionOptions(commodoreId: string, query: AdmiralQuery, spec: AdmiralQuerySessionSpec): Parameters<ConsoleResidentAgentHost["createSession"]>[0] {
  return {
    model: spec.model,
    ...(spec.effort ? { effort: spec.effort } : {}),
    sessionName: `commodore-query-${commodoreId.slice(0, 12)}`,
    callerSessionId: `commodore:${commodoreId}`,
    systemPrompt: spec.systemPrompt,
    autoMemoryEnabled: false,
    settlement: "result",
    cwd: spec.cwd,
    workspace: { additionalDirectories: [...spec.additionalDirectories] },
    // 런타임 홈·설정의 MCP(사용자 agy 전역 서버 등)는 상속하지 않는다 — 쓰기 도구가 섞여 들어올 수 있다.
    inheritMcp: false,
    tools: {
      builtins: [...ADMIRAL_QUERY_BUILTINS],
      // 런타임 검색 도구가 없는 질의 세션(agy·codex 읽기 전용)도 Theater 를 읽게 하는 Fleet 읽기 도구 — 질의 세션에만 싣는다.
      custom: [{ name: FLEET_COMMODORE_TOOL_GROUP, tools: [...admiralQueryTools(spec.tools, query.queryId), createTheaterFilesTool(spec.additionalDirectories)], alwaysLoad: true }],
    },
  };
}

/** 질의 세션이 부른 도구 한 줄 — 제독 질의 원장의 관측용(입력·결과 본문은 싣지 않는다). */
export interface AdmiralQueryToolTrail { readonly name: string; readonly ok: boolean }
const MAX_TRAIL = 40;
const MCP_PREFIX = /^mcp__[^_]+(?:_[^_]+)*__/;

/**
 * 질의를 단명 세션으로 돌린다. 사령관의 1:1 기록·실시간 방송·미읽음에는 아무것도 남기지 않는다(질문·생각·글·회신 모두) —
 * 그 채팅방은 사람과 사령관의 대화만이다. 메인 러너의 큐·깨움·steer와 무관하게 병렬로 돈다.
 * 회신 없이 끝나거나 실패하면 제독에 실패로 알린다 — 제독 쪽 만료가 최후의 경계다.
 */
export function createAdmiralQueryRunner(deps: {
  readonly store: Pick<CommodoreStore, "read">;
  readonly agent: ConsoleResidentAgentHost;
  readonly acceptsMessage: (commodoreId: string) => boolean;
  readonly assertWritable: (commodoreId: string) => void;
  readonly spec: (commodoreId: string, query: AdmiralQuery) => Promise<AdmiralQuerySessionSpec>;
  readonly turnMs?: number;
}) {
  let inbox: AdmiralQueryInbox | null = null;
  /** queryId → 진행 중 질의. 회신은 여기 있는 같은 사령관의 질의에만 붙는다. */
  const running = new Map<string, { readonly commodoreId: string; replied: boolean; session: ConsoleResidentSession | null; readonly trail: AdmiralQueryToolTrail[] }>();
  let disposed = false;

  const fail = (commodoreId: string, queryId: string, code: string, trail: readonly AdmiralQueryToolTrail[]) => {
    try { inbox?.failed({ commodoreId, queryId, code, tools: trail }); } catch { /* 제독 쪽 만료가 정리한다. */ }
  };

  const run = async (commodoreId: string, query: AdmiralQuery) => {
    const entry = running.get(query.queryId)!;
    const names = new Map<string, string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const spec = await deps.spec(commodoreId, query);
      if (disposed) return;
      const session = await deps.agent.createSession({
        ...admiralQuerySessionOptions(commodoreId, query, spec),
        // 사건은 관측 줄로만 모은다 — 사령관 채널로 방송하지 않는다.
        onEvent: (event) => {
          if (event.kind === "tool-start" && event.id) names.set(event.id, event.name.replace(MCP_PREFIX, ""));
          else if (event.kind === "tool-end" && entry.trail.length < MAX_TRAIL) {
            const name = (event.id ? names.get(event.id) : undefined) ?? event.name?.replace(MCP_PREFIX, "") ?? "tool";
            entry.trail.push({ name, ok: !event.isError });
          }
        },
      });
      entry.session = session;
      if (disposed) return;
      timer = setTimeout(() => { try { session.cancel(); } catch { /* 이미 끝났다. */ } }, deps.turnMs ?? ADMIRAL_QUERY_TURN_MS);
      timer.unref?.();
      await session.send(spec.prompt);
      if (!entry.replied) fail(commodoreId, query.queryId, "commodore_no_reply", entry.trail);
    } catch {
      if (!entry.replied) fail(commodoreId, query.queryId, "commodore_query_failed", entry.trail);
    } finally {
      if (timer) clearTimeout(timer);
      running.delete(query.queryId);
      await entry.session?.dispose().catch(() => undefined);
    }
  };

  return {
    connect(next: AdmiralQueryInbox): () => void {
      inbox = next;
      return () => { if (inbox === next) inbox = null; };
    },
    /** 제독의 질문을 받는다 — 즉시 돌려주고, 답은 수신함으로 비동기로 간다. */
    ask(commodoreId: string, query: AdmiralQuery): { readonly commodoreId: string; readonly commodoreAlias: string } {
      if (disposed) throw new Error("commodore_unavailable");
      deps.assertWritable(commodoreId);
      const state = deps.store.read(commodoreId);
      if (!state) throw new Error("unknown_commodore");
      if (!deps.acceptsMessage(commodoreId)) throw new Error("commodore_unavailable");
      if (running.has(query.queryId)) throw new Error("invalid_request");
      running.set(query.queryId, { commodoreId, replied: false, session: null, trail: [] });
      void run(commodoreId, query);
      return { commodoreId, commodoreAlias: state.alias ?? "Commodore" };
    },
    /** commodores message(to:"admiral") — 진행 중인 같은 사령관의 질의에만 한 번 답한다. 1:1 기록에는 남기지 않는다. */
    reply(from: string, input: { readonly text: string; readonly replyTo?: string | undefined; readonly attachmentIds?: readonly string[] | undefined }) {
      const queryId = input.replyTo;
      const current = queryId ? running.get(queryId) : undefined;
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
    async dispose() {
      disposed = true;
      const sessions = [...running.values()].flatMap((entry) => (entry.session ? [entry.session] : []));
      running.clear();
      await Promise.all(sessions.map((session) => session.dispose().catch(() => undefined)));
    },
  };
}

export type AdmiralQueryRunner = ReturnType<typeof createAdmiralQueryRunner>;
