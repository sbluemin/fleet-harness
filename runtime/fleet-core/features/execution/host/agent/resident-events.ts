import { findCatalogModel } from "@fleet-console/models";
import { canonicalModelId } from "@fleet-console/protocol/features/models/shared/models";
import { contextSources } from "@fleet-console/protocol/features/workspace/shared/context-origin";
import type { AgentContextBreakdown, AgentEvent, AgentUsage } from "../../shared/agent.js";
import type { ChatStepReporter } from "./chat-step.js";
import type { ConsoleResidentSession } from "./console-resident.js";

export function contextWindowForModel(model: string): number {
  const id = canonicalModelId(model);
  const declared = findCatalogModel(id)?.contextWindow;
  if (declared) return declared;
  if (/\[1m\]/i.test(id) || id === "fable" || id === "opus" || id === "sonnet" || id === "haiku") return 1_000_000;
  return 200_000;
}

export interface ResidentContext {
  /** 호스트가 실제 창을 보고하면 모델 기본값을 대체한다. */
  contextWindow: number;
  lastInputTokens: number;
  /** 실행 경로가 정하는 압축 지점을 호스트도 모르면 null이다. */
  compactAt: number | null;
  contextDetail: Omit<AgentContextBreakdown, "compactAt"> | null;
}

export function noteResidentUsage(state: ResidentContext, usage: AgentUsage | undefined) {
  if (!usage) return;
  // 대화 크기는 턴 누계가 아니라 마지막 호출의 입력이다.
  state.lastInputTokens = usage.contextTokens ?? usage.inputTokens;
  if (usage.context) {
    if (usage.context.window !== null) state.contextWindow = usage.context.window;
    state.compactAt = usage.context.compactAt;
  }
}

export function refreshResidentContext(
  state: ResidentContext,
  session: Pick<ConsoleResidentSession, "contextUsage">,
  isCurrent: () => boolean,
  publish: () => void,
) {
  void session.contextUsage?.().then((usage) => {
    if (!usage || !isCurrent()) return;
    if (usage.max > 0) state.contextWindow = usage.max;
    if (usage.compactAt !== undefined) state.compactAt = usage.compactAt;
    state.contextDetail = {
      ...contextSources(usage),
      total: usage.total, max: usage.max, ...(usage.reserved !== undefined ? { reserved: usage.reserved } : {}),
      slices: usage.slices, memoryFiles: usage.memoryFiles, mcpTools: usage.mcpTools, skills: usage.skills,
    };
    publish();
  }, () => undefined);
}

export function residentToolName(name: string): string {
  return name.replace(/^mcp__[^_]+(?:_[^_]+)*__/, "");
}

type ToolStart = Extract<AgentEvent, { kind: "tool-start" }>;
type ToolEnd = Extract<AgentEvent, { kind: "tool-end" }>;
type Result = Extract<AgentEvent, { kind: "result" }>;
type Failure = { readonly code: string; readonly detail?: string };

interface UsageTotals {
  readonly costUsd?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

export interface ResidentTurnSummary extends UsageTotals {
  readonly error: Failure | null;
  readonly cancelled: boolean;
}

interface ResidentEventOptions {
  readonly flush?: () => void;
  readonly steps?: ChatStepReporter | null;
  readonly onToolStart?: (event: ToolStart, name: string) => void;
  readonly onToolEnd: (event: ToolEnd, name: string, start: ToolStart | undefined) => void;
  readonly onUnfinishedTool?: (start: ToolStart) => void;
  readonly onFailure?: (event: Result) => Failure;
  readonly onResult?: (event: Result, failure: Failure | null, totals: UsageTotals) => void;
  readonly onCancelled?: () => void;
}

/** 한 세션의 도구 시작·종료를 연결한다. 본문과 기록은 역할별로, 무출력 턴은 관측만 한다. */
export function createResidentEvents(options: ResidentEventOptions) {
  const pending = new Map<string, ToolStart>();
  let usage: AgentUsage | undefined;
  let error: Failure | null = null;
  let cancelled = false;
  const flushTools = () => {
    if (!options.onUnfinishedTool) return;
    for (const start of pending.values()) options.onUnfinishedTool(start);
    pending.clear();
  };
  const reset = () => {
    pending.clear();
    usage = undefined;
    error = null;
    cancelled = false;
  };
  const takeSummary = (): ResidentTurnSummary => {
    const summary = { ...usageTotals(usage), error, cancelled };
    reset();
    return summary;
  };

  const observe = (event: AgentEvent) => {
    switch (event.kind) {
      case "tool-start":
        options.flush?.();
        if (event.id) pending.set(event.id, event);
        else options.onUnfinishedTool?.(event);
        options.onToolStart?.(event, residentToolName(event.name));
        // 계열 판정은 MCP 접두를 포함한 원시 이름으로 한다.
        if (event.id !== undefined) options.steps?.observe({ kind: "tool-start", id: event.id, name: event.name });
        else options.steps?.observe({ kind: "tool", name: event.name, detail: "" });
        return;
      case "tool-end": {
        options.flush?.();
        const start = event.id ? pending.get(event.id) : undefined;
        if (event.id) pending.delete(event.id);
        options.onToolEnd(event, residentToolName(start?.name ?? (event.name || "tool")), start);
        if (event.id !== undefined) options.steps?.observe({ kind: "tool-result", id: event.id, ok: !event.isError, summary: "" });
        return;
      }
      case "result": {
        options.flush?.();
        flushTools();
        if (event.usage) usage = event.usage;
        const failure = event.isError ? options.onFailure?.(event) ?? null : null;
        if (failure) error = failure;
        options.onResult?.(event, failure, usageTotals(event.usage));
        return;
      }
      case "cancelled":
        options.flush?.();
        flushTools();
        cancelled = true;
        options.onCancelled?.();
        return;
    }
  };

  return { observe, flushTools, takeSummary, reset };
}

function usageTotals(usage: AgentUsage | undefined): UsageTotals {
  return {
    ...(usage?.costUsd !== undefined ? { costUsd: usage.costUsd } : {}),
    ...(usage ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } : {}),
  };
}
