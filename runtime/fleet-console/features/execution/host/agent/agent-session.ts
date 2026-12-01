import { randomUUID } from "node:crypto";
import type { RuntimeId, RuntimePort, RuntimeSession } from "@fleet-console/agent-runtime/canonical";
import { createCanonicalResident, runtimeInput, type ResidentRuntimeMcpBinding } from "./canonical-resident.js";
import { contextBreakdownOf } from "./context-breakdown.js";
import { SDK_CLAUDE_SKILL_OVERRIDES } from "@fleet-console/agent-runtime/fleet";
import { CLAUDE_AUTO_COMPACT_RESERVE, claudeAutoCompactTarget, claudeAutoCompactWindowTokens, claudeGatewayModelPolicy, claudeModelAutoCompactWindows, compactThresholdTokens, findGatewayModel, GATEWAY_MODELS, type CompactCeiling } from "@fleet-console/ai-gateway";
import path from "node:path";
import { createClaudeExecutionLoop, createClaudeGatewaySdk, createClaudeRuntimePort, createEmbeddedMcpServer, defineTool, type ClaudeExecutionTurn, type ClaudeGatewayExternalMcpServer, type ClaudeGatewayLocalPlugin, type ClaudeGatewayMcpServer, type ClaudeProcessSpawner, type ClaudeGatewayContextUsage, type ClaudeGatewaySdkOptions } from "@fleet-console/agent-runtime/claude";
import type { AgentEvent, AgentInput, AgentSession, AgentSessionOptions } from "../../shared/agent.js";
import { z } from "zod";
import { stripConsoleInternalEnv } from "../terminal/launch-env.js";
import { FLEET_BROWSER_MCP_SERVER, type BrowserPluginConnection, type BrowserPluginOptions } from "../../../browser/host/mcp.js";
import { FLEET_COMPUTER_USE_MCP_SERVER, type ComputerUsePluginConnection, type ComputerUsePluginOptions } from "../../../computer-use/host/mcp.js";

export { CLAUDE_AUTO_COMPACT_RESERVE };

export interface AgentSessionHostDeps {
  readonly antigravityRuntime?: RuntimePort;
  readonly bindResidentRuntimeMcp?: (options: InternalSessionOptions) => ResidentRuntimeMcpBinding & Required<Pick<ResidentRuntimeMcpBinding, "beginTurn">>;

  readonly baseUrl: () => string | null;
  /** 컴퓨터 사용 서버. 없는 호스트(테스트·실험 없는 구성)나 실험이 꺼진 동안에는 `tools.computerUse` 요청이 조용히 빠진다. */
  readonly computerUseMcp?: { connectPlugin(options: ComputerUsePluginOptions): ComputerUsePluginConnection | null };
  readonly browserMcp?: { connectPlugin(options: Omit<BrowserPluginOptions, "pluginId">): BrowserPluginConnection };
  readonly createSdk?: typeof createClaudeGatewaySdk;
  readonly spawnProcess?: ClaudeProcessSpawner;
  /** 설치된 Claude Code 실행 파일. 없으면 SDK 동봉본이 떠서 새 모델을 모르는 옛 버전이 될 수 있다. */
  readonly resolveExecutablePath?: () => Promise<string>;
  /**
   * Gateway의 compact 정책(Settings › AI Gateway). 모델 최대 창으로 자동 압축 창을 계산할 때 읽는다.
   * 없으면 Auto(창 − 16k)다.
   */
  readonly compactCeiling?: () => CompactCeiling | null | undefined;

}

export interface InternalAgentSession extends AgentSession {
  steer?(input: AgentInput, id: string): boolean;
}
/** 모든 호스트가 싣는 내장 도구. */
const AGENT_BUILTINS: readonly string[] = ["WebSearch", "WebFetch", "SendMessage", "ListAgents", "Read"];
/** 작업 폴더를 직접 다루는 내장 도구 — `workspace` 정책을 연 호스트만 싣는다. */
export const WORKSPACE_BUILTINS = ["Bash", "Glob", "Grep", "Skill"] as const;
export type WorkspaceBuiltin = (typeof WORKSPACE_BUILTINS)[number];

/**
 * 세션이 다룰 폴더들과 그 폴더가 가져오는 능력. `workspace` 정책을 연 호스트만 받는다.
 *
 * 추가 폴더의 `.claude/skills`는 플러그인으로 싣지 않는다. 그 프로젝트 스킬은 이 세션의 Skill 도구에 오지 않고,
 * 그 Theater 목표의 지휘관·구성원 세션 몫이다. 자식은 디스크 설정 층을 하나도 읽지 않는다 — `project` 층은 작업 폴더에서
 * 상위(체크아웃·데이터 루트)로 올라가며 그곳의 스킬·설정·CLAUDE.md까지 싣기 때문이다. 그래서 작업 폴더와 그 상위, 추가
 * 폴더의 CLAUDE.md·설정 파일은 실리지 않는다. 폴더의 `.mcp.json`도 읽히지 않는다 — MCP 서버는 호출자가 `mcpServers`로
 * 지목한다. 사람이 고른 플러그인만 `plugins`로 남는다.
 */
export interface AgentWorkspace {
  readonly additionalDirectories: readonly string[];
  readonly mcpServers?: Readonly<Record<string, ClaudeGatewayExternalMcpServer>>;
  /**
   * `mcpServers` 값의 `${VAR}`에 채울 키 — 자식 환경에만 얹고 자식이 펼친다. 값이 argv(`--mcp-config`)에 실리지 않게
   * 선언은 자리표시를 그대로 둔다. 실행 환경을 바꾸는 이름(PATH·CLAUDE_* 등)은 호출자가 걸러서 넘긴다.
   */
  readonly env?: Readonly<Record<string, string>>;
  /** 사람이 고른 로컬 플러그인 디렉터리. 세션을 여는 순간의 목록이고, 바뀌면 다음 세션부터 실린다. */
  readonly plugins?: readonly ClaudeGatewayLocalPlugin[];
}

type PublicComputerUse = NonNullable<NonNullable<AgentSessionOptions["tools"]>["computerUse"]>;
/** `resident`·`commodoreId` 는 Console 내부 소유자(사령관)만 정하는 능력이다 — 플러그인 호스트의 공개 옵션에는 없다. */
type InternalComputerUse = PublicComputerUse & Pick<ComputerUsePluginOptions, "resident" | "commodoreId">;
type InternalTools = Omit<NonNullable<AgentSessionOptions["tools"]>, "builtins" | "computerUse"> & {
  readonly builtins?: readonly (NonNullable<NonNullable<AgentSessionOptions["tools"]>["builtins"]>[number] | WorkspaceBuiltin)[];
  readonly computerUse?: InternalComputerUse;
};
export interface InternalSessionOptions extends Omit<AgentSessionOptions, "tools"> {
  readonly cwd?: string;
  readonly tools?: InternalTools;
  readonly workspace?: AgentWorkspace;
  /** Console 내부 소유자가 명시하는 SDK 자동 메모리. 생략하면 기존 실행 정책을 유지한다. */
  readonly autoMemoryEnabled?: boolean;
  readonly runtime?: RuntimeId;
  readonly runtimeEffort?: string;
}
/** 호스트가 스스로 싣는 MCP 서버 이름 — 호출자의 도구 묶음·외부 서버는 이 이름을 쓸 수 없다. */
export const AGENT_RESERVED_TOOL_GROUPS: readonly string[] = ["fleet-console-use", FLEET_COMPUTER_USE_MCP_SERVER, FLEET_BROWSER_MCP_SERVER];
/** 호스트가 여는 능력. 기본은 닫혀 있다 — 플러그인 호스트는 셸·작업 폴더 도구를 싣지 않는다. */
export interface AgentSessionHostPolicy { readonly workspace?: boolean }
interface SessionResources {
  readonly cwd: string;
  readonly scratch: string;
  readonly resident: boolean;
  release(): Promise<void>;
}

/** 실행 자원과 도구 수명은 공유하되, 세션 자리의 소유 정책은 호출자가 고른다. */
export function createAgentSessionHost(deps: AgentSessionHostDeps, prepare: (options: InternalSessionOptions) => Promise<SessionResources>, policy: AgentSessionHostPolicy = {}) {
  const sessions = new Set<InternalAgentSession>();
  const pending = new Set<Promise<InternalAgentSession>>();
  let disposed = false;
  let disposal: Promise<void> | null = null;

  const createSession = (options: InternalSessionOptions): Promise<InternalAgentSession> => {
    if (disposed) return Promise.reject(new Error("agent_host_disposed"));
    const work = create(options);
    pending.add(work);
    void work.then(() => pending.delete(work), () => pending.delete(work));
    return work;
  };

  async function create(options: InternalSessionOptions): Promise<InternalAgentSession> {
    validateOptions(options, policy);
    const baseUrl = deps.baseUrl();
    if (options.runtime === "antigravity") {
      const port = deps.antigravityRuntime;
      if (!policy.workspace || port?.id !== "antigravity" || !deps.bindResidentRuntimeMcp) throw new Error("agent_runtime_unavailable");
      const resources = await prepare(options);
      if (disposed) { await resources.release(); throw new Error("agent_host_disposed"); }
      try {
        const mcp = deps.bindResidentRuntimeMcp(options);
        const session = createCanonicalResident(port, {
          model: { runtime: port.id, id: options.model },
          ...(options.runtimeEffort ? { effort: options.runtimeEffort } : {}),
          cwd: resources.cwd,
          ...(options.workspace ? { additionalRoots: options.workspace.additionalDirectories } : {}),
          ...(options.sessionName ? { title: options.sessionName } : {}),
          instructions: { mode: "append", text: options.systemPrompt },
          policy: { settings: "isolated", ambientMcp: "deny", tools: { mode: "restrict", allowBuiltins: options.tools?.builtins ?? [] } },
        }, options, mcp, async () => { sessions.delete(session); await resources.release(); });
        sessions.add(session);
        return session;
      } catch (error) { await resources.release(); throw error; }
    }
    if (!baseUrl) throw new Error("agent_gateway_unavailable");
    if (disposed) throw new Error("agent_host_disposed");
    const resources = await prepare(options);
    const { cwd, scratch } = resources;
    const releaseCwd = () => resources.release();
    if (disposed) { await releaseCwd(); throw new Error("agent_host_disposed"); }
    // 추가 폴더의 스킬은 여기서 감싸지 않는다. 사람이 고른 플러그인만 싣는다.
    const plugins: ClaudeGatewayLocalPlugin[] = (options.workspace?.plugins ?? []).map((plugin) => ({ ...plugin }));
    const lifetime = new AbortController();
    let turnController: AbortController | null = null;
    let closed = false;
    let active = false;
    let cancelled = false;
    let closing: Promise<void> | null = null;

    let computerConnection: ComputerUsePluginConnection | undefined;
    let browserConnection: BrowserPluginConnection | undefined;
    const servers: Record<string, ClaudeGatewayMcpServer> = {};
    const builtins: string[] = [...(options.tools?.builtins ?? [])];
    // 외부 서버는 이름 접두로 도구 전부를 허용한다 — 도구 목록은 서버가 정하고 dontAsk는 목록에 없는 도구를 거절한다.
    // 도구 이름의 서버 몫은 자식이 정규화한 이름이다(`plugin:a:b` → `plugin_a_b`).
    const allowed: string[] = [...builtins, ...Object.keys(options.workspace?.mcpServers ?? {}).map((name) => `mcp__${mcpToolPrefix(name)}`)];
    // 대화 자리 전체(홈·작업 디렉터리)를 가린다. 홈 경로가 먼저 가려지도록 긴 뿌리부터 지운다.
    const hidden = [scratch, cwd];
    const redactRoots = [...new Set(hidden.flatMap((root) => [root, root.replaceAll("\\", "/"), root.replaceAll("/", "\\")]))].sort((a, b) => b.length - a.length);
    const redact = (value: unknown): unknown => {
      if (typeof value === "string") return redactRoots.reduce((text, root) => text.split(root).join("[workspace]"), value);
      if (Array.isArray(value)) return value.map(redact);
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redact(item)]));
      return value;
    };
    const gateway = gatewayModelWindow(options.model);
    const emit = (event: AgentEvent) => {
      // 건넨 말의 행방은 중지 뒤에도 호출자에게 닿아야 한다 — 그래야 모델에 닿지 못한 말을 다시 보낼 수 있다.
      if (closed || (cancelled && event.kind !== "input-cancelled" && event.kind !== "input-started")) return;
      // 좌표를 바꾸는 것은 압축과 사용량을 실은 결과뿐이다 — 스트림 delta마다 Gateway 설정을 읽지 않는다.
      const reframes = event.kind === "compacted" || (event.kind === "result" && event.usage !== undefined);
      const framed = gateway === undefined || !reframes ? event : inGatewayFrame(event, gateway, deps.compactCeiling?.() ?? null, options.compactAt);
      options.onEvent?.(redact(framed) as typeof framed);
    };
    const sdkOptions = async (): Promise<ClaudeGatewaySdkOptions> => {
      const env = { ...stripConsoleInternalEnv(process.env), ...options.workspace?.env };
      delete env.FLEET_CONSOLE_SESSION_ID;
      const executablePath = await deps.resolveExecutablePath?.();
      if (resources.resident && (typeof executablePath !== "string" || !executablePath.trim())) throw new Error("agent_cli_unavailable");
      const modelAutoCompactWindows = sessionModelAutoCompactWindows(options.model, options.compactAt, deps.compactCeiling?.() ?? null);
      return {
        baseUrl, models: [options.model], env, modelPolicy: claudeGatewayModelPolicy,
        ...(deps.spawnProcess === undefined ? {} : { spawnProcess: deps.spawnProcess }),
        ...(resources.resident ? { disableBundledSkills: true as const, skillOverrides: SDK_CLAUDE_SKILL_OVERRIDES } : {}),
        ...(options.autoMemoryEnabled === undefined ? {} : { autoMemoryEnabled: options.autoMemoryEnabled }),
        // 상주 대화의 홈은 scratch 안에서만 살아 있고, 세션 폐기가 scratch 전체를 회수한다.
        ...(resources.resident ? { home: { kind: "persistent" as const, configDir: path.join(scratch, "claude") } } : { tempRoot: scratch }),
        ...(executablePath === undefined ? {} : { executablePath }),
        ...(Object.keys(modelAutoCompactWindows).length > 0 ? { modelAutoCompactWindows } : {}),
      };
    };
    const buildTurn = (): ClaudeExecutionTurn => ({
      model: options.model,
      ...(options.sessionName === undefined ? {} : { sessionName: options.sessionName }),
      ...(options.effort ? { effort: options.effort } : {}),
      systemPrompt: { mode: "replace", text: options.systemPrompt },
      cwd,
      ...(options.workspace ? { additionalDirectories: [...options.workspace.additionalDirectories] } : {}),
      tools: [...builtins],
      allowedTools: allowed,
      mcpServers: servers,
      ...(options.workspace?.mcpServers ? { externalMcpServers: { ...options.workspace.mcpServers } } : {}),
      ...(plugins.length ? { plugins: plugins.map((plugin) => ({ ...plugin })) } : {}),
      permissionMode: "dontAsk",
      includePartialMessages: true,
      ...(options.maxTurns === undefined ? {} : { maxTurns: options.maxTurns }),
      ...(options.maxBudgetUsd === undefined ? {} : { maxBudgetUsd: options.maxBudgetUsd }),
    });
    const resident = resources.resident ? (() => {
      let connection: RuntimeSession | undefined;
      let consume: Promise<void> | undefined;
      let getContext: (() => Promise<ClaudeGatewayContextUsage | null>) | undefined;
      let pending: { readonly id: string; finish(): void } | undefined;
      let sawResult = false;
      return {
        async start() {
          const { model, effort, cwd: _cwd, additionalDirectories, sessionName, systemPrompt: _systemPrompt, ...sessionOptions } = buildTurn();
          const port = createClaudeRuntimePort({
            execution: "resident-loop", sdkOptions: await sdkOptions(), createSdk: deps.createSdk,
            sessionOptions,
            resident: {
              stateFile: path.join(scratch, "session.json"), settlement: options.settlement,
              onControl: (control) => { getContext = control.getContextUsage; },
              onEvent: (event) => { if (event.kind === "result") sawResult = true; emit(event); },
            },
          });
          connection = await port.open({
            origin: { mode: "new" }, model: { runtime: "claude", id: model }, cwd,
            ...(effort ? { effort } : {}), ...(sessionName ? { title: sessionName } : {}),
            ...(additionalDirectories ? { additionalRoots: additionalDirectories } : {}),
            instructions: { mode: "replace", text: options.systemPrompt }, signal: lifetime.signal,
          });
          const events = connection.events;
          consume = (async () => {
            try {
              for await (const event of events) {
                if (event.kind === "turn-ended" && event.turnId === pending?.id) {
                  if (!sawResult && event.result.status === "failed") emit({ kind: "result", isError: true, source: "incomplete" });
                  pending.finish();
                  pending = undefined;
                }
              }
            } finally { pending?.finish(); pending = undefined; }
          })();
        },
        async run(input: AgentInput) {
          if (!connection) throw new Error("agent_session_unavailable");
          const turn = runtimeInput(randomUUID(), input);
          sawResult = false;
          const done = new Promise<void>((finish) => { pending = { id: turn.id, finish }; });
          try { await connection.send(turn); }
          catch (error) { pending = undefined; throw error; }
          await done;
        },
        steer(input: AgentInput, id: string) {
          if (!pending || !connection?.steer) return false;
          void connection.steer(runtimeInput(id, input)).catch(() => emit({ kind: "input-cancelled", id }));
          return true;
        },
        cancel() { void connection?.interrupt().catch(() => undefined); },
        async dispose() { await connection?.close(); await consume; },
        async contextUsage() { return await getContext?.() ?? null; },
      };
    })() : null;
    const loop = resident ?? createClaudeExecutionLoop({
      createSdk: async () => (deps.createSdk ?? createClaudeGatewaySdk)(await sdkOptions()),
      buildTurn: () => { turnController = new AbortController(); return buildTurn(); },
      continuation: { kind: options.continuation === "conversation" ? "resume-child" : "oneshot" },
      settlement: options.settlement === "result-required" ? { kind: "result-required", watchdogMs: options.timeoutMs } : { kind: "result" },
      onEvent: (event) => emit(event),
    });
    let tail: Promise<void> = Promise.resolve();
    let pendingCancel: (() => void) | null = null;
    const session: InternalAgentSession = {
      send(input) {
        // SDK 계약을 substrate 값으로 옮긴다. 큐 대기 중 호출자의 변경이 턴을 바꾸지 않는다.
        const text = typeof input === "string" ? input : input.map((block) => block.type === "text"
          ? { type: "text" as const, text: block.text }
          : { type: "image" as const, source: { ...block.source } });
        if (closed) return Promise.reject(new Error("Session disposed"));
        let skipped = false;
        const cancelQueued = () => { skipped = true; };
        if (!active && pendingCancel === null) { cancelled = false; pendingCancel = cancelQueued; }
        const work = tail.then(async () => {
          if (closed) throw new Error("Session disposed");
          if (pendingCancel === cancelQueued) pendingCancel = null;
          if (skipped) return;
          active = true;
          cancelled = false;
          // 상주 자식은 턴마다 조립되지 않는다 — 턴의 중지 신호는 여기서 턴마다 새로 세운다.
          if (resident) turnController = new AbortController();
          try { await loop.run(text); }
          finally { active = false; browserConnection?.endTurn(); computerConnection?.revoke(); turnController?.abort(); turnController = null; }
        });
        tail = work.catch(() => undefined);
        return work;
      },
      revokeComputerUse() {
        computerConnection?.revoke();
      },
      ...(resident ? {
        async contextUsage() {
          // 창을 모르는 Gateway 모델은 되돌릴 자가 없다 — 자식 좌표의 숫자를 실제 창의 것처럼 싣지 않는다.
          if (closed || active || gateway === null) return null;
          const usage = await resident.contextUsage();
          if (!usage) return null;
          if (gateway === undefined) return contextBreakdownOf(usage);
          // 자식이 말한 토큰은 실제 점유다. 창과 압축 지점만 카탈로그·정책으로 붙인다.
          const ceiling = deps.compactCeiling?.() ?? null;
          const threshold = compactThresholdTokens(gateway, ceiling);
          return contextBreakdownOf(usage, {
            max: gateway,
            compactAt: options.compactAt === undefined ? threshold : Math.min(options.compactAt, threshold),
            unproject: (tokens) => tokens,
          });
        },
      } : {}),
      ...(resident ? {
        steer(input: AgentInput, id: string) {
          if (closed || !active || cancelled) return false;
          const text = typeof input === "string" ? input : input.map((block) => block.type === "text"
            ? { type: "text" as const, text: block.text }
            : { type: "image" as const, source: { ...block.source } });
          return resident.steer(text, id);
        },
      } : {}),
      cancel() {
        if (closed || cancelled) return;
        if (!active) {
          if (pendingCancel) { pendingCancel(); pendingCancel = null; options.onEvent?.({ kind: "cancelled" }); }
          return;
        }
        cancelled = true;
        browserConnection?.endTurn();
        computerConnection?.revoke();
        turnController?.abort();
        loop.cancel();
        options.onEvent?.({ kind: "cancelled" });
      },
      dispose() {
        if (closing) return closing;
        closed = true;
        lifetime.abort();
        browserConnection?.endTurn();
        turnController?.abort();
        closing = (async () => {
          try { await loop.dispose(); await tail; }
          finally {
            try { await Promise.all([computerConnection?.dispose(), browserConnection?.dispose()]); }
            finally {
              sessions.delete(session);
              await releaseCwd();
            }
          }
        })();
        return closing;
      },
    };
    sessions.add(session);
    try {
      for (const group of options.tools?.custom ?? []) {
        const tools = group.tools.map((tool) => {
          const schema = z.fromJSONSchema(tool.inputSchema as Parameters<typeof z.fromJSONSchema>[0]);
          if (!(schema instanceof z.ZodObject)) throw new Error("agent_tool_schema_must_be_object");
          allowed.push(`mcp__${group.name}__${tool.name}`);
          return defineTool(tool.name, tool.description, schema.shape, async (args, extra) => {
            if (closed || !active || lifetime.signal.aborted || turnController?.signal.aborted) return { content: [{ type: "text", text: "Agent session is unavailable" }], isError: true };
            const parsed = schema.safeParse(args);
            if (!parsed.success) return { content: [{ type: "text", text: "Invalid tool arguments" }], isError: true };
            const signal = AbortSignal.any([lifetime.signal, ...(turnController ? [turnController.signal] : [])]);
            const result = await tool.execute(parsed.data, { cwd, signal, toolCallId: (extra as { toolUseId?: string } | undefined)?.toolUseId });
            if (!result || typeof result !== "object" || !("content" in result) || !Array.isArray(result.content)) throw new Error("agent_tool_result_invalid");
            return result as { content: readonly Readonly<Record<string, unknown>>[]; isError?: boolean };
          });
        });
        servers[group.name] = createEmbeddedMcpServer({ name: group.name, tools, ...(group.alwaysLoad ? { alwaysLoad: true } : {}) });
      }
      if (options.tools?.computerUse && deps.computerUseMcp) {
        const computerOptions = options.tools.computerUse;
        computerConnection = deps.computerUseMcp.connectPlugin({
          enabled: () => !closed && active && !cancelled && !turnController?.signal.aborted && computerOptions.enabled(),
          ...(computerOptions.language ? { language: computerOptions.language } : {}),
          ...(policy.workspace && computerOptions.resident ? { resident: true } : {}),
          ...(policy.workspace && computerOptions.commodoreId ? { commodoreId: computerOptions.commodoreId } : {}),
        }) ?? undefined;
        if (computerConnection) {
          servers[FLEET_COMPUTER_USE_MCP_SERVER] = computerConnection.embeddedServer;
          allowed.push(...computerConnection.toolNames.map((name) => `mcp__${FLEET_COMPUTER_USE_MCP_SERVER}__${name}`));
        }
      }
      if (options.tools?.browser) {
        if (!deps.browserMcp) throw new Error("agent_browser_unavailable");
        browserConnection = deps.browserMcp.connectPlugin({
          scopeId: options.tools.browser.scopeId,
          enabled: () => !closed && active && !cancelled && !turnController?.signal.aborted,
        });
        servers[FLEET_BROWSER_MCP_SERVER] = browserConnection.embeddedServer;
        allowed.push(...browserConnection.toolNames.map((name) => `mcp__${FLEET_BROWSER_MCP_SERVER}__${name}`));
      }
      await loop.start();
      if (disposed || closed) throw new Error("agent_host_disposed");
      return session;
    } catch (error) {
      await session.dispose();
      throw error;
    }
  }

  return {
    createSession,
    dispose() {
      if (disposal) return disposal;
      disposed = true;
      disposal = (async () => {
        const early = [...sessions].map((session) => session.dispose());
        const earlyResults = await Promise.allSettled(early);
        await Promise.allSettled([...pending]);
        const results = [...earlyResults, ...await Promise.allSettled([...sessions].map((session) => session.dispose()))];
        const failures = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
        if (failures.length) throw new AggregateError(failures.map((r) => r.reason), "Agent cleanup failed");
      })();
      return disposal;
    },
  };
}

/**
 * 카탈로그 전 모델의 자동 압축 창. 세션이 `compactAt`을 주면 그 모델만 정책 지점과 그 중 이른 쪽으로 덮는다.
 * 덮는 것은 그 모델의 모든 이름이다 — 이름마다 값이 다르면 먼저 나온 키가 이긴다.
 * `compactAt`이 없어도 정책(없으면 Auto)으로 넣는다 — env 기본 1M에 기대지 않는다.
 */
function sessionModelAutoCompactWindows(model: string, compactAt: number | undefined, ceiling: CompactCeiling | null): Readonly<Record<string, number>> {
  const windows: Record<string, number> = { ...claudeModelAutoCompactWindows(GATEWAY_MODELS, ceiling) };
  if (compactAt === undefined) return windows;
  let id: string;
  try { id = claudeGatewayModelPolicy.resolve(model).id; }
  catch { return windows; }
  const target = claudeAutoCompactTarget(id, GATEWAY_MODELS);
  const catalogWindow = target.model?.contextWindow ?? findGatewayModel(model)?.contextWindow;
  const override = typeof catalogWindow === "number"
    ? claudeAutoCompactWindowTokens(catalogWindow, ceiling, compactAt)
    : Math.min(1_000_000, Math.max(100_000, compactAt + CLAUDE_AUTO_COMPACT_RESERVE));
  if (override === undefined) return windows;
  for (const key of target.keys) windows[key] = override;
  return windows;
}

/**
 * Gateway 카탈로그 모델(비-Claude)이면 그 실제 창(모르면 `null`), 아니면 `undefined`.
 *
 * 창은 카탈로그 조회다. 자식은 1M 좌표로 광고된 채 토큰을 실제 점유로 말하므로, 여기서 다시 스케일하지 않는다.
 */
function gatewayModelWindow(model: string): number | null | undefined {
  try { if (claudeGatewayModelPolicy.resolve(model).discovery === undefined) return undefined; }
  catch { return undefined; }
  const window = findGatewayModel(model)?.contextWindow;
  return typeof window === "number" && Number.isFinite(window) && window > 0 ? window : null;
}

/**
 * Gateway 모델 세션의 결과에 실제 창과 압축 지점을 싣는다. 토큰은 다시 스케일하지 않는다.
 * 세션이 지점을 요청했으면 정책 지점과 요청 중 이른 쪽이 실제 지점이다. 창을 모르면 지점은 `null`이다.
 */
function inGatewayFrame(event: AgentEvent, window: number | null, ceiling: CompactCeiling | null, compactAt?: number): AgentEvent {
  if (window === null) {
    return event.kind === "result" && event.usage ? { ...event, usage: { ...event.usage, context: { window: null, compactAt: null } } } : event;
  }
  if (event.kind !== "result" || !event.usage) return event;
  const threshold = compactThresholdTokens(window, ceiling);
  return { ...event, usage: { ...event.usage, context: { window, compactAt: compactAt === undefined ? threshold : Math.min(compactAt, threshold) } } };
}

/** Claude Code 가 MCP 도구 이름에 쓰는 서버 몫 — 영숫자·`_`·`-` 밖의 글자는 `_`가 된다. */
function mcpToolPrefix(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function validateOptions(options: InternalSessionOptions, policy: AgentSessionHostPolicy): void {
  if (!options || typeof options.model !== "string" || !options.model.trim() || typeof options.systemPrompt !== "string") throw new Error("agent_options_invalid");
  if (!["conversation", "oneshot"].includes(options.continuation) || !["result", "result-required"].includes(options.settlement)) throw new Error("agent_policy_invalid");
  if (options.effort && !["low", "medium", "high", "xhigh", "max"].includes(options.effort)) throw new Error("agent_effort_invalid");
  for (const value of [options.timeoutMs, options.maxTurns, options.maxBudgetUsd]) if (value !== undefined && (!Number.isFinite(value) || value <= 0)) throw new Error("agent_limit_invalid");
  if (options.timeoutMs !== undefined && options.settlement !== "result-required") throw new Error("agent_timeout_requires_result_settlement");
  if (options.maxTurns !== undefined && !Number.isInteger(options.maxTurns)) throw new Error("agent_limit_invalid");
  if (options.compactAt !== undefined && (!Number.isSafeInteger(options.compactAt) || options.compactAt <= 0)) throw new Error("agent_limit_invalid");
  if (options.sessionName !== undefined && (typeof options.sessionName !== "string" || !options.sessionName.trim() || options.sessionName.length > 160 || /[\r\n]/.test(options.sessionName))) throw new Error("agent_session_name_invalid");
  const builtins = policy.workspace ? [...AGENT_BUILTINS, ...WORKSPACE_BUILTINS] : AGENT_BUILTINS;
  if (options.tools?.builtins?.some((tool) => !builtins.includes(tool))) throw new Error("agent_builtin_not_allowed");
  if (options.workspace) {
    if (!policy.workspace) throw new Error("agent_workspace_not_allowed");
    if (options.workspace.additionalDirectories.some((dir) => typeof dir !== "string" || !path.isAbsolute(dir) || dir.includes("\0"))) throw new Error("agent_workspace_invalid");
  }
  if (options.tools?.browser && (typeof options.tools.browser.scopeId !== "string" || !options.tools.browser.scopeId.trim() || options.tools.browser.scopeId.length > 256)) throw new Error("agent_browser_scope_invalid");
  const groups = new Set<string>(AGENT_RESERVED_TOOL_GROUPS);
  // 외부 서버 이름에는 `:`·`.`도 받는다 — 플러그인 MCP 는 Claude Code 가 쓰는 `plugin:<플러그인>:<서버>` 이름이어야 그
  // 서버의 OAuth 토큰(이름과 설정이 열쇠)을 목표 세션과 함께 쓴다. 겹침은 자식이 도구 이름에 쓰는 정규화 이름으로 판정한다.
  for (const name of Object.keys(options.workspace?.mcpServers ?? {})) {
    if (!/^[a-zA-Z0-9_.:-]+$/.test(name) || groups.has(mcpToolPrefix(name))) throw new Error("agent_tool_group_invalid");
    groups.add(mcpToolPrefix(name));
  }
  for (const group of options.tools?.custom ?? []) {
    if (!/^[a-zA-Z0-9_-]+$/.test(group.name) || groups.has(group.name)) throw new Error("agent_tool_group_invalid");
    groups.add(group.name);
    const names = new Set<string>();
    for (const tool of group.tools) {
      if (!/^[a-zA-Z0-9_-]+$/.test(tool.name) || names.has(tool.name)) throw new Error("agent_tool_name_invalid");
      names.add(tool.name);
    }
  }
}
