import { randomUUID } from "node:crypto";
import type { RuntimeInput, RuntimeSession, RuntimeTurnResult } from "@fleet-console/agent-runtime/canonical";
import { contextBreakdownOf, type ContextProvenance } from "./context-breakdown.js";
import {
  AI_GATEWAY_MODEL_ENV,
  CLAUDE_AUTO_COMPACT_RESERVE,
  claudeGatewayModelPolicy,
  compactThresholdTokens,
  findGatewayModel,
  type CodexExecutionSlot,
  type CodexPinnedSelection,
  type CompactCeiling,
} from "@fleet-console/ai-gateway";
import path from "node:path";
import type { ClaudeGatewayExternalMcpServer, ClaudeGatewayLocalPlugin } from "@fleet-console/agent-runtime/claude";
import type { AgentEvent, AgentInput, AgentSession, AgentSessionOptions, AgentToolGroup } from "../../shared/agent.js";
import { FLEET_BROWSER_MCP_SERVER, type BrowserPluginConnection, type BrowserPluginOptions } from "../../../browser/host/mcp.js";
import { FLEET_COMPUTER_USE_MCP_SERVER, type ComputerUsePluginConnection, type ComputerUsePluginOptions } from "../../../computer-use/host/mcp.js";
import { userClaudeHome } from "../runtime-inputs/claude-user-layer.js";
import { AGENT_RESERVED_TOOL_GROUPS, mcpToolPrefix, runtimeOfModel, openAgentRuntime, runtimeToolName, type AgentRuntimeDeps, type AgentRuntimeRequest, type RuntimeSessionInputs } from "./runtime-port.js";

export { CLAUDE_AUTO_COMPACT_RESERVE };

export interface AgentSessionHostDeps extends AgentRuntimeDeps {
  readonly baseUrl: () => string | null;
  /** 컴퓨터 사용 서버. 없는 호스트(테스트·실험 없는 구성)나 실험이 꺼진 동안에는 `tools.computerUse` 요청이 조용히 빠진다. */
  readonly computerUseMcp?: { connectPlugin(options: ComputerUsePluginOptions): ComputerUsePluginConnection | null };
  readonly browserMcp?: { connectPlugin(options: Omit<BrowserPluginOptions, "pluginId">): BrowserPluginConnection };

}

export interface InternalAgentSendOptions {
  /** 자동 재시도 턴이 이전 실패 턴의 Codex 계정 고정을 승계할 때 넘긴다. */
  readonly codexTurnCarry?: CodexPinnedSelection;
  /** 이 턴이 고정한 Codex 선택 상태를 호출자에게 알린다. */
  readonly onCodexTurnBound?: (selection: CodexPinnedSelection) => void;
}

export interface InternalAgentSession extends AgentSession {
  send(input: AgentInput, options?: InternalAgentSendOptions): Promise<void>;
  cancel(mode?: "close"): void;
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
 * 추가 폴더 자체를 플러그인으로 등록하지 않는다. 사용자 설정 층은 런타임이 직접 읽는다.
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
  /** 컨텍스트 창 MCP·스킬 출처 분류용 메타(서버 전용, 브라우저 미전송). */
  readonly contextProvenance?: ContextProvenance;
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
  /** Console 내부 상주 세션(사령관)의 런타임 중립 호출자 신원. `workspace` 정책 없는 호스트는 거절한다. */
  readonly callerSessionId?: string;
}
/** 호스트가 여는 능력. 기본은 닫혀 있다 — 플러그인 호스트는 셸·작업 폴더 도구를 싣지 않는다. */
export interface AgentSessionHostPolicy { readonly workspace?: boolean }
interface SessionResources {
  readonly cwd: string;
  readonly resident: boolean;
  /** 비상주 전용 세션에서도 내장 도구·MCP 상속을 런타임 프로필로 닫는다. */
  readonly isolateTools?: true;
  release?(): Promise<void>;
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
    if (!baseUrl) throw new Error("agent_gateway_unavailable");
    if (disposed) throw new Error("agent_host_disposed");
    const resources = await prepare(options);
    const { cwd } = resources;
    const releaseCwd = () => resources.release?.();
    if (disposed) { await releaseCwd(); throw new Error("agent_host_disposed"); }
    const lifetime = new AbortController();
    let turnController: AbortController | null = null;
    let closed = false;
    let active = false;
    let cancelled = false;
    /** 호출자가 끊은 턴 — 그 턴이 실제로 닫힌 뒤(건넨 말의 취소가 먼저 흐른 뒤)에 중지를 알린다. */
    let interrupting = false;
    let closing: Promise<void> | null = null;
    let runtime: RuntimeSession | null = null;
    let reader: Promise<void> | null = null;
    let openRuntimeRequest: Omit<AgentRuntimeRequest, "codexSlot"> | null = null;
    // agent-session의 모든 턴은 `send()` 경계에서만 열린다 — 턴 밖의 지연·고아 요청은 암묵 허용하지 않는다.
    let codexSlot: CodexExecutionSlot | undefined = deps.codexTurns && runtimeOfModel(options.model) === "claude"
      ? deps.codexTurns.issueSlot({ allowImplicitTurn: false })
      : undefined;
    const isCodexTurnApplicable = (): boolean => {
      if (!deps.codexTurns || runtimeOfModel(options.model) !== "claude") return false;
      const override = process.env[AI_GATEWAY_MODEL_ENV]?.trim();
      return findGatewayModel(override || options.model)?.provider === "codex";
    };

    let computerConnection: ComputerUsePluginConnection | undefined;
    let browserConnection: BrowserPluginConnection | undefined;
    // 대화 자리 전체(홈·작업 디렉터리)를 가린다. 홈 경로가 먼저 가려지도록 긴 뿌리부터 지운다.
    const claudeHome = resources.resident && runtimeOfModel(options.model) === "claude" ? userClaudeHome() : undefined;
    const hidden = claudeHome ? [claudeHome.configDir, cwd] : [cwd];
    const redactRoots = [...new Set(hidden.flatMap((root) => [root, root.replaceAll("\\", "/"), root.replaceAll("/", "\\")]))].sort((a, b) => b.length - a.length);
    const redact = (value: unknown): unknown => {
      if (typeof value === "string") return redactRoots.reduce((text, root) => text.split(root).join("[workspace]"), value);
      if (Array.isArray(value)) return value.map(redact);
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redact(item)]));
      return value;
    };
    const gateway = gatewayModelWindow(options.model);
    const emit = (event: AgentEvent) => {
      // 건넨 말의 행방과 백그라운드 작업 활성은 턴 중지 뒤에도 호출자에게 닿아야 한다.
      if (closed || (cancelled && event.kind !== "input-cancelled" && event.kind !== "input-started" && event.kind !== "background-tasks")) return;
      // 좌표를 바꾸는 것은 압축과 사용량을 실은 결과뿐이다 — 스트림 delta마다 Gateway 설정을 읽지 않는다.
      const reframes = event.kind === "compacted" || (event.kind === "result" && event.usage !== undefined);
      const framed = gateway === undefined || !reframes ? event : inGatewayFrame(event, gateway, deps.compactCeiling?.() ?? null, options.compactAt);
      options.onEvent?.(redact(framed) as typeof framed);
    };
    // 이 세션이 보낸 턴 — 그 턴 자신의 시작·취소는 호출자에게 건넨 말이 아니므로 싣지 않는다.
    const primaryTurns = new Set<string>();
    const turnWaiters = new Map<string, (result: RuntimeTurnResult) => void>();
    const toolNames = new Map<string, string>();
    const activeBackgroundTasks = new Set<string>();
    const backgroundTaskWaiters = new Set<() => void>();
    const notifyBackgroundTaskWaiters = () => {
      for (const wake of [...backgroundTaskWaiters]) wake();
    };
    const awaitBackgroundTasksIdle = async (): Promise<void> => {
      if (activeBackgroundTasks.size === 0 || closed || cancelled || turnController?.signal.aborted) return;
      await new Promise<void>((resolve) => {
        const check = () => {
          if (activeBackgroundTasks.size === 0 || closed || cancelled || turnController?.signal.aborted) {
            backgroundTaskWaiters.delete(check);
            resolve();
          }
        };
        backgroundTaskWaiters.add(check);
        check();
      });
    };
    let backgroundTasksActive = false;
    const syncBackgroundTasks = () => {
      const next = activeBackgroundTasks.size > 0;
      codexSlot?.setBackgroundTasksActive(next);
      if (!next) notifyBackgroundTaskWaiters();
      if (next === backgroundTasksActive) return;
      backgroundTasksActive = next;
      emit({ kind: "background-tasks", active: next });
    };
    const ensureLiveRuntime = async (targetSelection?: CodexPinnedSelection): Promise<boolean> => {
      const selectionMismatch = targetSelection !== undefined
        && codexSlot !== undefined
        && !codexSlot.isRevoked()
        && !codexSlot.matchesSelection(targetSelection);
      if (selectionMismatch && resources.resident) {
        // 사령관 상주 세션은 프롬프트 표식·강제 세션 교체 없이 다른 선택의 논리 턴을 같은 자식에 오귀속하지 않고 명시 거절한다.
        throw new Error("codex_selection_changed");
      }
      const needsCodexRotate = selectionMismatch;
      const needsSlotReissue = deps.codexTurns !== undefined
        && runtimeOfModel(options.model) === "claude"
        && (codexSlot === undefined || codexSlot.isRevoked());
      if (runtime !== null && !needsCodexRotate && !needsSlotReissue) return true;
      if (needsCodexRotate) {
        await awaitBackgroundTasksIdle();
        if (closed || cancelled || turnController?.signal.aborted) return false;
      }
      codexSlot?.revoke();
      codexSlot = undefined;
      const previousRuntime = runtime;
      const previousReader = reader;
      runtime = null;
      reader = null;
      activeBackgroundTasks.clear();
      syncBackgroundTasks();
      await previousRuntime?.close().catch(() => undefined);
      if (previousReader) await previousReader.catch(() => undefined);
      if (closed || cancelled || turnController?.signal.aborted) return false;
      if (!openRuntimeRequest) throw new Error("Session not started");
      const nextSlot = deps.codexTurns && runtimeOfModel(options.model) === "claude"
        ? deps.codexTurns.issueSlot({
            allowImplicitTurn: false,
            ...(targetSelection ? { selection: targetSelection } : {}),
          })
        : undefined;
      let reopened: RuntimeSession;
      try {
        reopened = await openAgentRuntime(baseUrl, deps, {
          ...openRuntimeRequest,
          ...(nextSlot ? { codexSlot: nextSlot } : {}),
        });
      } catch (error) {
        nextSlot?.revoke();
        throw error;
      }
      if (disposed || closed || cancelled || turnController?.signal.aborted) {
        nextSlot?.revoke();
        await reopened.close().catch(() => undefined);
        return false;
      }
      codexSlot = nextSlot;
      runtime = reopened;
      reader = read(reopened);
      return true;
    };
    const read = async (session: RuntimeSession): Promise<void> => {
      for await (const event of session.events) {
        switch (event.kind) {
          case "text": case "thinking":
            emit({ kind: event.kind, text: event.text });
            break;
          case "tool-start": {
            const name = runtimeToolName(event.call.tool);
            toolNames.set(event.call.id, name);
            emit({ kind: "tool-start", id: event.call.id, name, input: event.input });
            break;
          }
          case "tool-end": {
            const name = toolNames.get(event.callId);
            toolNames.delete(event.callId);
            emit({ kind: "tool-end", id: event.callId, ...(name === undefined ? {} : { name }), isError: event.status !== "success" });
            break;
          }
          case "compaction":
            if (event.phase === "completed" && event.beforeTokens !== undefined) {
              emit({ kind: "compacted", trigger: event.trigger ?? "auto", preTokens: event.beforeTokens, ...(event.afterTokens === undefined ? {} : { postTokens: event.afterTokens }) });
            } else if (event.phase === "failed") emit({ kind: "compact-failed" });
            break;
          case "input-started": case "input-cancelled":
            if (!primaryTurns.has(event.inputId)) emit({ kind: event.kind, id: event.inputId });
            break;
          case "task":
            if (event.phase === "started") activeBackgroundTasks.add(event.taskId);
            else if (event.phase === "ended") activeBackgroundTasks.delete(event.taskId);
            syncBackgroundTasks();
            break;
          case "tasks":
            activeBackgroundTasks.clear();
            for (const task of event.tasks) activeBackgroundTasks.add(task.taskId);
            syncBackgroundTasks();
            break;
          case "turn-ended": {
            primaryTurns.delete(event.turnId);
            if (event.result.status === "cancelled" && interrupting && !closed) options.onEvent?.({ kind: "cancelled" });
            interrupting = false;
            const result = agentResultOf(event.result);
            if (result) emit(result);
            const wake = turnWaiters.get(event.turnId);
            turnWaiters.delete(event.turnId);
            wake?.(event.result);
            break;
          }
          default:
            break;
        }
      }
      activeBackgroundTasks.clear();
      syncBackgroundTasks();
      for (const wake of turnWaiters.values()) wake({ status: "failed", failure: { code: "disconnected" } });
      turnWaiters.clear();
    };
    const runTurn = async (content: RuntimeInput["content"]): Promise<void> => {
      const session = runtime;
      if (!session) throw new Error("Session not started");
      const id = randomUUID();
      primaryTurns.add(id);
      const settled = new Promise<RuntimeTurnResult>((resolve) => { turnWaiters.set(id, resolve); });
      const limits = options.maxTurns === undefined && options.maxBudgetUsd === undefined ? undefined
        : { ...(options.maxTurns === undefined ? {} : { modelTurns: options.maxTurns }), ...(options.maxBudgetUsd === undefined ? {} : { budgetUsd: options.maxBudgetUsd }) };
      try { await session.send({ id, content, ...(limits ? { limits } : {}) }); }
      catch (error) { primaryTurns.delete(id); turnWaiters.delete(id); throw error; }
      const result = await settled;
      if (result.status === "failed" && (result.failure.reason === "error" || result.failure.code === "disconnected")) {
        throw new Error(result.failure.message ?? "Session disposed");
      }
    };
    let tail: Promise<void> = Promise.resolve();
    let pendingCancel: (() => void) | null = null;
    let fleetMcpServers: readonly string[] = [];
    const provenanceForContext = (): ContextProvenance => ({
      ...options.workspace?.contextProvenance,
      ...(claudeHome ? { readsUserClaudeHome: true, claudeHomeDir: claudeHome.configDir } : {}),
      fleetMcpServers: [...(options.workspace?.contextProvenance?.fleetMcpServers ?? []), ...fleetMcpServers],
    });
    const session: InternalAgentSession = {
      send(input, sendOptions) {
        // 호출자 입력을 Canonical 값으로 옮긴다. 큐 대기 중 호출자의 변경이 턴을 바꾸지 않는다.
        const content = runtimeContent(input);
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
          // 턴의 중지 신호는 여기서 턴마다 새로 세운다.
          turnController = new AbortController();
          let turnBound = false;
          let boundSlot: CodexExecutionSlot | undefined;
          const finishCancelledEarly = () => {
            if (interrupting && !closed) {
              interrupting = false;
              options.onEvent?.({ kind: "cancelled" });
            }
          };
          try {
            const codexApplicable = isCodexTurnApplicable();
            const targetSelection = codexApplicable
              ? (sendOptions?.codexTurnCarry ?? await deps.codexTurns!.snapshotSelection())
              : undefined;
            if (closed || cancelled || turnController.signal.aborted) {
              codexSlot?.cancelTurn({ draining: false });
              finishCancelledEarly();
              if (closed) throw new Error("Session disposed");
              return;
            }
            const ready = await ensureLiveRuntime(targetSelection);
            if (!ready || closed || cancelled || turnController.signal.aborted) {
              codexSlot?.cancelTurn({ draining: false });
              finishCancelledEarly();
              if (closed) throw new Error("Session disposed");
              return;
            }
            if (codexApplicable && codexSlot && targetSelection) {
              const bound = await codexSlot.beginTurn({ selection: targetSelection });
              if (!bound) throw new Error("codex_turn_binding_unavailable");
              turnBound = true;
              boundSlot = codexSlot;
              sendOptions?.onCodexTurnBound?.(bound);
              if (closed || cancelled || turnController.signal.aborted) {
                codexSlot.cancelTurn({ draining: false });
                finishCancelledEarly();
                if (closed) throw new Error("Session disposed");
                return;
              }
            }
            await runTurn(content);
          } finally {
            const activeSlot = boundSlot ?? codexSlot;
            if (activeSlot && !activeSlot.isRevoked()) {
              if (turnBound) activeSlot.endTurn({ draining: false });
              else activeSlot.settleDraining();
            }
            active = false;
            browserConnection?.endTurn();
            computerConnection?.revoke();
            turnController?.abort();
            turnController = null;
          }
        });
        tail = work.catch(() => undefined);
        return work;
      },
      revokeComputerUse() {
        computerConnection?.revoke();
      },
      ...(resources.resident ? {
        async contextUsage() {
          // 창을 모르는 Gateway 모델은 되돌릴 자가 없다 — 자식 좌표의 숫자를 실제 창의 것처럼 싣지 않는다.
          if (closed || active || gateway === null || !runtime?.getContextUsage) return null;
          const usage = await runtime.getContextUsage();
          if (!usage) return null;
          if (gateway === undefined) return contextBreakdownOf(usage, undefined, provenanceForContext());
          // 자식이 말한 토큰은 실제 점유다. 창과 압축 지점만 카탈로그·정책으로 붙인다.
          const ceiling = deps.compactCeiling?.() ?? null;
          const threshold = compactThresholdTokens(gateway, ceiling);
          return contextBreakdownOf(usage, {
            max: gateway,
            compactAt: options.compactAt === undefined ? threshold : Math.min(options.compactAt, threshold),
            unproject: (tokens) => tokens,
          }, provenanceForContext());
        },
        steer(input: AgentInput, id: string) {
          if (closed || !active || cancelled || !runtime?.steer) return false;
          // 도는 턴이 받는지는 런타임이 동기로 답하지 않는다 — 거절은 건넨 말의 취소로 돌려준다.
          void runtime.steer({ id, content: runtimeContent(input) }).catch(() => emit({ kind: "input-cancelled", id }));
          return true;
        },
      } : {}),
      cancel(mode) {
        if (closed || (cancelled && mode !== "close")) return;
        if (!active) {
          if (pendingCancel) { pendingCancel(); pendingCancel = null; options.onEvent?.({ kind: "cancelled" }); }
          return;
        }
        cancelled = true;
        codexSlot?.cancelTurn({ draining: true });
        browserConnection?.endTurn();
        computerConnection?.revoke();
        turnController?.abort();
        notifyBackgroundTaskWaiters();
        interrupting = true;
        // 전체 종료는 새 턴을 받지 않는다. 무응답 자식의 interrupt 기한을 기다리지 않고 닫아 미전달 입력을 정산한다.
        void (mode === "close" ? runtime?.close() : runtime?.interrupt())?.catch(() => undefined);
      },
      dispose() {
        if (closing) return closing;
        closed = true;
        codexSlot?.revoke();
        lifetime.abort();
        notifyBackgroundTaskWaiters();
        browserConnection?.endTurn();
        turnController?.abort();
        closing = (async () => {
          try { await runtime?.close(); await reader; await tail; }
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
      const isAntigravity = runtimeOfModel(options.model) === "antigravity";
      /** 이 세션이 돌고 있고 이 턴이 끊기지 않았을 때만 도구가 일한다. Claude 수명 신호는 그대로 유지하고 agy에만 호출별 신호를 합친다. */
      const guarded = (group: AgentToolGroup): AgentToolGroup => ({
        ...group,
        tools: group.tools.map((tool) => ({
          ...tool,
          execute: async (args, context) => {
            if (closed || !active || lifetime.signal.aborted || turnController?.signal.aborted || (isAntigravity && context.signal?.aborted)) return { content: [{ type: "text", text: "Agent session is unavailable" }], isError: true };
            const signal = AbortSignal.any([lifetime.signal, ...(turnController ? [turnController.signal] : []), ...(isAntigravity && context.signal ? [context.signal] : [])]);
            return await tool.execute(args, { ...context, cwd, signal });
          },
        })),
      });
      const embeddedServers: NonNullable<RuntimeSessionInputs["embeddedServers"]>[number][] = [];
      if (options.tools?.computerUse && deps.computerUseMcp) {
        const computerOptions = options.tools.computerUse;
        computerConnection = deps.computerUseMcp.connectPlugin({
          enabled: () => !closed && active && !cancelled && !turnController?.signal.aborted && computerOptions.enabled(),
          ...(computerOptions.language ? { language: computerOptions.language } : {}),
          ...(policy.workspace && computerOptions.resident ? { resident: true } : {}),
          ...(policy.workspace && computerOptions.commodoreId ? { commodoreId: computerOptions.commodoreId } : {}),
        }) ?? undefined;
        if (computerConnection) embeddedServers.push({ name: FLEET_COMPUTER_USE_MCP_SERVER, server: computerConnection.embeddedServer, toolNames: computerConnection.toolNames, tools: computerConnection.tools });
      }
      if (options.tools?.browser) {
        if (!deps.browserMcp) throw new Error("agent_browser_unavailable");
        browserConnection = deps.browserMcp.connectPlugin({
          scopeId: options.tools.browser.scopeId,
          enabled: () => !closed && active && !cancelled && !turnController?.signal.aborted,
        });
        embeddedServers.push({ name: FLEET_BROWSER_MCP_SERVER, server: browserConnection.embeddedServer, toolNames: browserConnection.toolNames, tools: browserConnection.tools, ...(browserConnection.instructions ? { instructions: browserConnection.instructions } : {}) });
      }
      fleetMcpServers = [...(options.tools?.custom ?? []).map((group) => group.name), ...embeddedServers.map((server) => server.name)];
      const baseRequest: Omit<AgentRuntimeRequest, "codexSlot"> = {
        model: options.model,
        ...(options.effort ? { effort: options.effort } : {}),
        ...(options.sessionName === undefined ? {} : { sessionName: options.sessionName }),
        ...(options.callerSessionId === undefined ? {} : { callerSessionId: options.callerSessionId }),
        instructions: options.systemPrompt,
        cwd, resident: resources.resident,
        ...(resources.isolateTools ? { isolateTools: true as const } : {}),
        continuation: options.continuation, settlement: options.settlement,
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        ...(options.compactAt === undefined ? {} : { compactAt: options.compactAt }),
        ...(options.autoMemoryEnabled === undefined ? {} : { autoMemoryEnabled: options.autoMemoryEnabled }),
        builtins: [...(options.tools?.builtins ?? [])],
        inputs: {
          embeddedToolGroups: (options.tools?.custom ?? []).map(guarded),
          embeddedServers,
          ...(options.workspace?.mcpServers ? { externalMcpServers: options.workspace.mcpServers } : {}),
          ...(options.workspace?.env ? { env: options.workspace.env } : {}),
          // 추가 폴더의 스킬은 여기서 감싸지 않는다. 사람이 고른 플러그인만 싣는다.
          ...(options.workspace?.plugins?.length ? { plugins: options.workspace.plugins } : {}),
          ...(options.workspace ? { additionalDirectories: [...options.workspace.additionalDirectories] } : {}),
        },
      };
      openRuntimeRequest = baseRequest;
      const request: AgentRuntimeRequest = {
        ...baseRequest,
        ...(codexSlot ? { codexSlot } : {}),
      };
      const opened = await openAgentRuntime(baseUrl, deps, request);
      // 여는 사이 접혔으면 방금 연 자식을 여기서 거둔다 — 접는 쪽은 아직 이 세션을 몰랐다.
      if (disposed || closed) { await opened.close().catch(() => undefined); throw new Error("agent_host_disposed"); }
      runtime = opened;
      reader = read(opened);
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

function validateOptions(options: InternalSessionOptions, policy: AgentSessionHostPolicy): void {
  if (!options || typeof options.model !== "string" || !options.model.trim() || typeof options.systemPrompt !== "string") throw new Error("agent_options_invalid");
  if (!["conversation", "oneshot"].includes(options.continuation) || !["result", "result-required"].includes(options.settlement)) throw new Error("agent_policy_invalid");
  if (options.effort && !["low", "medium", "high", "xhigh", "max"].includes(options.effort)) throw new Error("agent_effort_invalid");
  for (const value of [options.timeoutMs, options.maxTurns, options.maxBudgetUsd]) if (value !== undefined && (!Number.isFinite(value) || value <= 0)) throw new Error("agent_limit_invalid");
  if (options.timeoutMs !== undefined && options.settlement !== "result-required") throw new Error("agent_timeout_requires_result_settlement");
  if (options.maxTurns !== undefined && !Number.isInteger(options.maxTurns)) throw new Error("agent_limit_invalid");
  if (options.compactAt !== undefined && (!Number.isSafeInteger(options.compactAt) || options.compactAt <= 0)) throw new Error("agent_limit_invalid");
  if (options.sessionName !== undefined && (typeof options.sessionName !== "string" || !options.sessionName.trim() || options.sessionName.length > 160 || /[\r\n]/.test(options.sessionName))) throw new Error("agent_session_name_invalid");
  if (options.callerSessionId !== undefined && (!policy.workspace || typeof options.callerSessionId !== "string" || !options.callerSessionId.trim() || options.callerSessionId.length > 160 || /[\u0000-\u001f\u007f]/.test(options.callerSessionId))) throw new Error("agent_caller_session_invalid");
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

function runtimeContent(input: AgentInput): RuntimeInput["content"] {
  return typeof input === "string" ? input : input.map((block) => block.type === "text"
    ? { kind: "text" as const, text: block.text }
    : { kind: "image" as const, mediaType: block.source.media_type, base64: block.source.data });
}

/**
 * 닫힌 턴을 호출자의 결과 사건으로 옮긴다. 중지는 `cancel()`이 이미 말했고, 런타임이 아무 결과도 내지 않은 턴(결과 없이 끝난
 * 자식, 실행 오류)은 결과를 지어내지 않는다.
 */
function agentResultOf(result: RuntimeTurnResult): AgentEvent | null {
  const usage = result.usage?.inputTokens !== undefined && result.usage.outputTokens !== undefined ? {
    inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens,
    ...(result.usage.costUsd === undefined ? {} : { costUsd: result.usage.costUsd }),
    ...(result.usage.contextTokens === undefined ? {} : { contextTokens: result.usage.contextTokens }),
  } : undefined;
  if (result.status === "cancelled") return null;
  if (result.status === "success") {
    return { kind: "result", isError: false, ...(result.answer === undefined ? {} : { detail: result.answer }), source: "message", ...(usage ? { usage } : {}) };
  }
  const { code, reason, lastMessage } = result.failure;
  if (reason === "error" || code === "disconnected" || (code === "incomplete" && reason === undefined)) return null;
  const source = reason === "watchdog" ? "watchdog" as const : reason === "incomplete" ? "incomplete" as const : "message" as const;
  return { kind: "result", isError: true, ...(lastMessage === undefined ? {} : { detail: lastMessage }), source, ...(usage ? { usage } : {}) };
}
