export interface McpCallToolResult {
  content: Array<{ type: string; text?: string }>;
  isError: boolean;
}

export interface AgentToolCtx {
  readonly cwd: string;
  readonly sessionLabel?: string;
  readonly toolCallId?: string;
  readonly signal?: AbortSignal;
  /** 세션이 띄운 서브에이전트의 호출이다(Codex·agy가 `_meta`로 밝힌다). */
  readonly subagent?: true;
}

export interface AgentToolSpec {
  readonly id: string;
  readonly tag: string;
  readonly title: string;
  readonly description: string;
  readonly promptSnippet: string;
  readonly whenToUse: readonly string[];
  readonly whenNotToUse: readonly string[];
  readonly usageGuidelines: readonly string[];
  readonly guardrails?: readonly string[];
  readonly parameters: unknown;
  /**
   * agy(Antigravity CLI)가 읽지 못하는 `parameters`를 대신할 agy용 정의. 없으면 `parameters`를 그대로 쓴다.
   * 호출 인자 검증은 언제나 `parameters` 쪽이다 — 이 값은 agy 세션의 `tools/list`에만 나간다.
   */
  readonly antigravityParameters?: unknown;
  execute(args: unknown, ctx: AgentToolCtx): Promise<unknown>;
}

/** 세션의 `tools/list`에 낼 입력 스키마 계열. 생략은 기본(Claude) 정의다. */
export type ToolInputSchemaVariant = "antigravity";

export interface McpTool {
  name: string;
  description?: string;
  parameters?: unknown;
  [key: string]: unknown;
}

export interface RegisteredTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface RegisterExecutorToolOptions {
  readonly allowedScopes?: readonly string[];
}
