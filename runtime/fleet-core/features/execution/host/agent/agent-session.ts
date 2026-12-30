import { capturedMedia, captureReadImage, type ReadImage } from "./read-image.js";
import { randomUUID } from "node:crypto";
import type { RuntimeInput, RuntimeSession, RuntimeTurnResult } from "@fleet-console/agent-runtime/canonical";
import { contextBreakdownOf, contextFrame, type ContextProvenance } from "./context-breakdown.js";
import { CLAUDE_AUTO_COMPACT_RESERVE } from "@fleet-console/models";
import path from "node:path";
import type { ClaudeExternalMcpServer, ClaudeLocalPlugin } from "@fleet-console/agent-runtime/claude";
import type { AgentEvent, AgentInput, AgentSession, AgentSessionOptions, AgentToolGroup } from "../../shared/agent.js";
import { FLEET_CHROME_MCP_SERVER } from "../../../browser/host/chrome-mcp.js";
import { FLEET_BROWSER_MCP_SERVER, type BrowserPluginConnection, type BrowserPluginOptions } from "../../../browser/host/mcp.js";
import { FLEET_COMPUTER_USE_MCP_SERVER, type ComputerUsePluginConnection, type ComputerUsePluginOptions } from "../../../computer-use/host/mcp.js";
import { AGENT_RESERVED_TOOL_GROUPS, mcpToolPrefix, runtimeOfModel, catalogModelWindow, openAgentRuntime, runtimeToolName, type AgentRuntimeDeps, type AgentRuntimeRequest, type RuntimeSessionInputs, type SessionInjectionManifest } from "./runtime-port.js";

export { CLAUDE_AUTO_COMPACT_RESERVE };

export interface AgentSessionHostDeps extends AgentRuntimeDeps {
  /** 컴퓨터 사용 서버. 없는 호스트(테스트·실험 없는 구성)나 실험이 꺼진 동안에는 `tools.computerUse` 요청이 조용히 빠진다. */
  readonly computerUseMcp?: { connectPlugin(options: ComputerUsePluginOptions): ComputerUsePluginConnection | null };
  readonly chromeMcp?: { connectPlugin(options: Omit<BrowserPluginOptions, "pluginId">): BrowserPluginConnection };
  readonly browserMcp?: { connectPlugin(options: Omit<BrowserPluginOptions, "pluginId">): BrowserPluginConnection };
  readonly recordMcp?: Pick<import("../../../record/host/mcp.js").RecordMcpHost, "bindCommodore">;
  /** 콘솔 화면을 조작하는 도구. 상주 세션(제독·사령관)이 `tools.consoleUse`로 청할 때만 싣는다. */
  readonly consoleUse?: { bind(seat: import("../../../console-use/host/tool.js").ConsoleUseSeat): AgentToolGroup };
}

export interface InternalAgentSession extends AgentSession {
  send(input: AgentInput, options?: { readonly onAdmitted?: () => void }): Promise<void>;
  cancel(mode?: "close"): void;
  steer?(input: AgentInput, id: string): boolean;
}
/** 모든 호스트가 싣는 내장 도구. */
const AGENT_BUILTINS: readonly string[] = ["WebSearch", "WebFetch", "SendMessage", "ListAgents", "Read"];
/** 작업 폴더를 직접 다루는 내장 도구 — `workspace` 정책을 연 호스트만 싣는다. */
export const WORKSPACE_BUILTINS = ["Edit", "Write", "Bash", "Glob", "Grep", "Skill", "ToolSearch"] as const;
export type WorkspaceBuiltin = (typeof WORKSPACE_BUILTINS)[number];

/**
 * 세션이 다룰 폴더들과 그 폴더가 가져오는 능력. `workspace` 정책을 연 호스트만 받는다.
 *
 * 추가 폴더 자체를 플러그인으로 등록하지 않는다. 사용자 설정 층은 런타임이 직접 읽는다.
 */
export interface AgentWorkspace {
  readonly additionalDirectories: readonly string[];
  readonly mcpServers?: Readonly<Record<string, ClaudeExternalMcpServer>>;
  /**
   * `mcpServers` 값의 `${VAR}`에 채울 키 — 자식 환경에만 얹고 자식이 펼친다. 값이 argv(`--mcp-config`)에 실리지 않게
   * 선언은 자리표시를 그대로 둔다. 실행 환경을 바꾸는 이름(PATH·CLAUDE_* 등)은 호출자가 걸러서 넘긴다.
   */
  readonly env?: Readonly<Record<string, string>>;
  /** 사람이 고른 로컬 플러그인 디렉터리. 세션을 여는 순간의 목록이고, 바뀌면 다음 세션부터 실린다. */
  readonly plugins?: readonly ClaudeLocalPlugin[];
  /** 컨텍스트 창 MCP·스킬 출처 분류용 메타(서버 전용, 브라우저 미전송). */
  readonly contextProvenance?: ContextProvenance;
  /** 공급자별 제외·충돌 처리가 끝난 세션의 목록과 격리한 스킬 본문만 제공한다. */
  readonly onPluginInjection?: AgentRuntimeRequest["onInjectionManifest"];
}

type PublicComputerUse = NonNullable<NonNullable<AgentSessionOptions["tools"]>["computerUse"]>;
/** `resident`·`commodoreId` 는 Console 내부 소유자(사령관)만 정하는 능력이다 — 플러그인 호스트의 공개 옵션에는 없다. */
type InternalComputerUse = PublicComputerUse & Pick<ComputerUsePluginOptions, "resident" | "commodoreId">;
type InternalTools = Omit<NonNullable<AgentSessionOptions["tools"]>, "builtins" | "computerUse"> & {
  readonly builtins?: readonly (NonNullable<NonNullable<AgentSessionOptions["tools"]>["builtins"]>[number] | WorkspaceBuiltin)[];
  readonly computerUse?: InternalComputerUse;
  /** `null`은 제독이다. 플러그인 호스트의 공개 옵션에는 없다. */
  readonly consoleUse?: { readonly commodoreId: string | null };
};
export interface InternalSessionOptions extends Omit<AgentSessionOptions, "tools"> {
  readonly cwd?: string;
  readonly tools?: InternalTools;
  readonly workspace?: AgentWorkspace;
  readonly saveReadImage?: (image: ReadImage) => void;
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
    let runtimeEnded = false;
    let interruptFlight: Promise<void> | null = null;
    let closing: Promise<void> | null = null;
    let runtime: RuntimeSession | null = null;
    let reader: Promise<void> | null = null;
    let computerConnection: ComputerUsePluginConnection | undefined;
    let chromeConnection: BrowserPluginConnection | undefined;
    let browserConnection: BrowserPluginConnection | undefined;
    // 대화 자리(작업 디렉터리)를 가린다. 긴 뿌리부터 지운다.
    const hidden = [cwd];
    const redactRoots = [...new Set(hidden.flatMap((root) => [root, root.replaceAll("\\", "/"), root.replaceAll("/", "\\")]))].sort((a, b) => b.length - a.length);
    const redact = (value: unknown): unknown => {
      if (typeof value === "string") return redactRoots.reduce((text, root) => text.split(root).join("[workspace]"), value);
      if (Array.isArray(value)) return value.map(redact);
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redact(item)]));
      return value;
    };
    const catalogWindow = catalogModelWindow(options.model);
    let runtimeTurnId: string | null = null;
    let finishRuntimeTurn: (() => void) | null = null;
    let primaryTurnDone: Promise<void> | null = null;
    let awaitingSendCount = 0;
    let pendingRuntimeTurn = false;
    let queuedRuntimeTurnId: string | null = null;
    let parkedPrimary: { readonly turnController: AbortController | null; readonly toolNames: Map<string, string> } | null = null;
    const emit = (event: AgentEvent) => {
      // 건넨 말의 행방·백그라운드 작업 활성/생애주기·자동 턴 종료는 턴 중지 뒤에도 호출자에게 닿아야 한다.
      if (closed || (cancelled && event.kind !== "input-cancelled" && event.kind !== "input-started" && event.kind !== "background-tasks" && event.kind !== "task" && event.kind !== "turn-ended")) return;
      // 좌표를 바꾸는 것은 압축과 사용량을 실은 결과뿐이다 — 스트림 delta마다 다시 계산하지 않는다.
      const reframes = event.kind === "compacted" || (event.kind === "result" && event.usage !== undefined);
      const framed = catalogWindow === undefined || !reframes ? event : inCatalogFrame(event, catalogWindow, options.compactAt);
      options.onEvent?.(redact(framed) as typeof framed);
    };
    // 이 세션이 보낸 턴 — 그 턴 자신의 시작·취소는 호출자에게 건넨 말이 아니므로 싣지 않는다.
    const primaryTurns = new Set<string>();
    const turnWaiters = new Map<string, (result: RuntimeTurnResult) => void>();
    const toolNames = new Map<string, string>();
    const activeBackgroundTasks = new Set<string>();
    let backgroundTasksActive = false;
    const syncBackgroundTasks = () => {
      const next = activeBackgroundTasks.size > 0;
      if (next === backgroundTasksActive) return;
      backgroundTasksActive = next;
      emit({ kind: "background-tasks", active: next });
    };
    const markRuntimeEnded = () => {
      if (runtimeEnded) return;
      runtimeEnded = true;
      if (!closed) options.onEvent?.({ kind: "session-ended" });
    };
    const settleRuntimeTurn = async () => {
      while (interruptFlight) {
        const flight = interruptFlight;
        interruptFlight = null;
        await flight;
      }
      runtimeTurnId = null;
      browserConnection?.endTurn(); chromeConnection?.endTurn();
      computerConnection?.revoke();
      if (parkedPrimary !== null) {
        const saved = parkedPrimary;
        parkedPrimary = null;
        turnController = saved.turnController;
        toolNames.clear();
        for (const [id, name] of saved.toolNames) toolNames.set(id, name);
        emit({ kind: "turn-ended" });
        return;
      }
      active = false;
      turnController?.abort();
      turnController = null;
      emit({ kind: "turn-ended" });
      const finish = finishRuntimeTurn;
      finishRuntimeTurn = null;
      finish?.();
    };
    const openRuntimeTurn = (turnId: string) => {
      if (active || closed) return;
      active = true;
      cancelled = false;
      runtimeTurnId = turnId;
      turnController = new AbortController();
      const runtimeDone = new Promise<void>((resolve) => { finishRuntimeTurn = resolve; });
      const previousTail = tail;
      tail = previousTail.then(() => runtimeDone);
      emit({ kind: "turn-started", by: "runtime" });
    };
    const read = async (session: RuntimeSession): Promise<void> => {
      for await (const event of session.events) {
        switch (event.kind) {
          case "turn-started":
            if (event.by === "runtime" && resources.resident && !closed) {
              if (!active && queuedRuntimeTurnId === null) {
                openRuntimeTurn(event.turnId);
              } else if (runtimeTurnId === null && primaryTurnDone !== null) {
                if (primaryTurns.size === awaitingSendCount) {
                  pendingRuntimeTurn = true;
                  await primaryTurnDone;
                  pendingRuntimeTurn = false;
                  if (!active && !closed) openRuntimeTurn(event.turnId);
                  else if (!closed && runtimeTurnId === null) queuedRuntimeTurnId = event.turnId;
                } else {
                  // 이미 stdin에 들어간 주 턴이 queued 상태다 — 세워 두고 자동 턴을 정식 턴으로 연 뒤 끝날 때 되돌린다.
                  parkedPrimary = { turnController, toolNames: new Map(toolNames) };
                  toolNames.clear();
                  runtimeTurnId = event.turnId;
                  cancelled = false;
                  turnController = new AbortController();
                  emit({ kind: "turn-started", by: "runtime" });
                }
              }
            }
            break;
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
            const image = options.saveReadImage && policy.workspace && !closed && !cancelled && event.status === "success" && event.readImage && !event.parentToolCallId
              ? await captureReadImage(event.readImage, [cwd, ...(options.workspace?.additionalDirectories ?? [])]) : null;
            if (image && !closed && !cancelled) options.saveReadImage?.(image);
            const error = event.status !== "success" ? toolEndErrorCode(event.output) : undefined;
            emit({ kind: "tool-end", id: event.callId, ...(name === undefined ? {} : { name }), isError: event.status !== "success", ...(error ? { error } : {}) });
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
            if (resources.resident && (event.phase === "started" || event.phase === "ended")) {
              emit({ kind: "task", phase: event.phase, taskId: event.taskId, ...(event.outcome ? { outcome: event.outcome } : {}) });
            }
            break;
          case "tasks":
            activeBackgroundTasks.clear();
            for (const task of event.tasks) activeBackgroundTasks.add(task.taskId);
            syncBackgroundTasks();
            break;
          case "turn-ended": {
            primaryTurns.delete(event.turnId);
            const isRuntimeTurn = runtimeTurnId === event.turnId;
            if (event.result.status === "cancelled" && interrupting && !closed) options.onEvent?.({ kind: "cancelled" });
            interrupting = false;
            const result = agentResultOf(event.result);
            if (result) emit(result);
            if (isRuntimeTurn) {
              await settleRuntimeTurn();
              break;
            }
            const wake = turnWaiters.get(event.turnId);
            turnWaiters.delete(event.turnId);
            wake?.(event.result);
            break;
          }
          case "session-ended":
            markRuntimeEnded();
            break;
          default:
            break;
        }
      }
      if (runtimeTurnId !== null) await settleRuntimeTurn();
      activeBackgroundTasks.clear();
      syncBackgroundTasks();
      for (const wake of turnWaiters.values()) wake({ status: "failed", failure: { code: "disconnected" } });
      turnWaiters.clear();
      markRuntimeEnded();
    };
    const runTurn = async (content: RuntimeInput["content"], onAdmitted?: () => void): Promise<void> => {
      const session = runtime;
      if (!session) throw new Error("Session not started");
      const id = randomUUID();
      primaryTurns.add(id);
      const settled = new Promise<RuntimeTurnResult>((resolve) => { turnWaiters.set(id, resolve); });
      const limits = options.maxTurns === undefined && options.maxBudgetUsd === undefined ? undefined
        : { ...(options.maxTurns === undefined ? {} : { modelTurns: options.maxTurns }), ...(options.maxBudgetUsd === undefined ? {} : { budgetUsd: options.maxBudgetUsd }) };
      awaitingSendCount += 1;
      try { await session.send({ id, content, ...(limits ? { limits } : {}) }); }
      catch (error) { primaryTurns.delete(id); turnWaiters.delete(id); throw error; }
      finally { awaitingSendCount -= 1; }
      onAdmitted?.();
      const result = await settled;
      if (result.status === "failed" && (result.failure.reason === "error" || result.failure.code === "disconnected")) {
        throw new Error(result.failure.message ?? "Session disposed");
      }
    };
    let tail: Promise<void> = Promise.resolve();
    let pendingCancel: (() => void) | null = null;
    let fleetMcpServers: readonly string[] = [];
    let injectionManifest: SessionInjectionManifest | undefined;
    const provenanceForContext = (): ContextProvenance => ({
      ...options.workspace?.contextProvenance,
      ...(injectionManifest ? { injected: injectionManifest } : {}),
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
          if (pendingRuntimeTurn || queuedRuntimeTurnId !== null) throw new Error("runtime_turn_active");
          active = true;
          cancelled = false;
          let releasePrimary!: () => void;
          primaryTurnDone = new Promise<void>((resolve) => { releasePrimary = resolve; });
          // 턴의 중지 신호는 여기서 턴마다 새로 세운다.
          turnController = new AbortController();
          try {
            await runTurn(content, sendOptions?.onAdmitted);
          } finally {
            while (interruptFlight) {
              const flight = interruptFlight;
              interruptFlight = null;
              await flight;
            }
            active = false;
            browserConnection?.endTurn(); chromeConnection?.endTurn();
            computerConnection?.revoke();
            turnController?.abort();
            turnController = null;
            primaryTurnDone = null;
            const queued = queuedRuntimeTurnId;
            queuedRuntimeTurnId = null;
            if (queued !== null && resources.resident && !closed) {
              pendingRuntimeTurn = false;
              openRuntimeTurn(queued);
            }
            releasePrimary();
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
          if (closed || active || !runtime?.getContextUsage) return null;
          const usage = await runtime.getContextUsage();
          if (!usage) return null;
          if (catalogWindow === null && usage.windowSource === "host") return null;
          if (catalogWindow == null) return contextBreakdownOf(usage, undefined, provenanceForContext());
          // 호스트 좌표를 요청한 런타임에만 카탈로그 압축 지점을 적용한다.
          const frame = contextFrame(catalogWindow, options.compactAt);
          return contextBreakdownOf(usage, frame, provenanceForContext());
        },
        steer(input: AgentInput, id: string) {
          if (closed || !active || runtimeTurnId !== null || cancelled || !runtime?.steer) return false;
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
        browserConnection?.endTurn(); chromeConnection?.endTurn();
        computerConnection?.revoke();
        turnController?.abort();
        interrupting = true;
        // 전체 종료는 새 턴을 받지 않는다. 무응답 자식의 interrupt 기한을 기다리지 않고 닫아 미전달 입력을 정산한다.
        const nextFlight = (mode === "close" ? runtime?.close() : runtime?.interrupt())?.catch(() => undefined) ?? null;
        if (nextFlight) {
          const previous = interruptFlight;
          interruptFlight = previous ? Promise.all([previous, nextFlight]).then(() => undefined) : nextFlight;
        }
      },
      dispose() {
        if (closing) return closing;
        closed = true;
        lifetime.abort();
        browserConnection?.endTurn(); chromeConnection?.endTurn();
        turnController?.abort();
        closing = (async () => {
          try { await runtime?.close(); await reader; await tail; }
          finally {
            try { await Promise.all([computerConnection?.dispose(), browserConnection?.dispose(), chromeConnection?.dispose()]); }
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
        const binding = {
          scopeId: options.tools.browser.scopeId,
          enabled: () => !closed && active && !cancelled && !turnController?.signal.aborted,
        };
        browserConnection = deps.browserMcp.connectPlugin(binding);
        chromeConnection = deps.chromeMcp?.connectPlugin(binding);
        if (chromeConnection) embeddedServers.push({ name: FLEET_CHROME_MCP_SERVER, server: chromeConnection.embeddedServer, toolNames: chromeConnection.toolNames, tools: chromeConnection.tools, ...(chromeConnection.instructions ? { instructions: chromeConnection.instructions } : {}) });
        embeddedServers.push({ name: FLEET_BROWSER_MCP_SERVER, server: browserConnection.embeddedServer, toolNames: browserConnection.toolNames, tools: browserConnection.tools, ...(browserConnection.instructions ? { instructions: browserConnection.instructions } : {}) });
      }
      const groups = [...(options.tools?.custom ?? [])];
      if (resources.resident && browserConnection && deps.recordMcp) {
        const record = deps.recordMcp.bindCommodore(browserConnection, computerConnection, lifetime.signal, () => turnController?.signal, (bytes) => {
          const image = capturedMedia(bytes);
          if (image && active && !closed && !cancelled) options.saveReadImage?.(image);
        }, chromeConnection);
        if (record) groups.push(record);
      }
      if (resources.resident && options.tools?.consoleUse && deps.consoleUse) {
        groups.push(deps.consoleUse.bind({ commodoreId: options.tools.consoleUse.commodoreId, turn: () => turnController?.signal }));
      }
      fleetMcpServers = [...groups.map((group) => group.name), ...embeddedServers.map((server) => server.name)];
      const request: AgentRuntimeRequest = {
        model: options.model,
        ...(options.effort ? { effort: options.effort } : {}),
        ...(options.sessionName === undefined ? {} : { sessionName: options.sessionName }),
        ...(options.callerSessionId === undefined ? {} : { callerSessionId: options.callerSessionId }),
        instructions: { mode: resources.resident ? "append" : "replace", text: options.systemPrompt },
        cwd, resident: resources.resident,
        ...(resources.isolateTools ? { isolateTools: true as const } : {}),
        settlement: options.settlement,
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        ...(options.compactAt === undefined ? {} : { compactAt: options.compactAt }),
        ...(options.autoMemoryEnabled === undefined ? {} : { autoMemoryEnabled: options.autoMemoryEnabled }),
        builtins: [...(options.tools?.builtins ?? [])],
        inputs: {
          embeddedToolGroups: groups.map(guarded),
          embeddedServers,
          ...(options.workspace?.mcpServers ? { externalMcpServers: options.workspace.mcpServers } : {}),
          ...(options.workspace?.env ? { env: options.workspace.env } : {}),
          // 추가 폴더의 스킬은 여기서 감싸지 않는다. 사람이 고른 플러그인만 싣는다.
          ...(options.workspace?.plugins?.length ? { plugins: options.workspace.plugins } : {}),
          ...(options.workspace ? { additionalDirectories: [...options.workspace.additionalDirectories] } : {}),
        },
        onInjectionManifest: (manifest, readSkill) => {
          injectionManifest = manifest;
          options.workspace?.onPluginInjection?.(manifest, readSkill);
        },
      };
      const opened = await openAgentRuntime({ ...deps, ...(options.modelSpeed ? { modelSpeed: options.modelSpeed } : {}) }, request);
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
 * 카탈로그 모델 세션의 결과에 실제 창과 압축 지점을 싣는다. 토큰은 다시 스케일하지 않는다.
 * 세션이 지점을 요청했으면 기본 지점과 요청 중 이른 쪽이 실제 지점이다. 창을 모르면 지점은 `null`이다.
 */
function inCatalogFrame(event: AgentEvent, window: number | null, compactAt?: number): AgentEvent {
  if (window === null) {
    return event.kind === "result" && event.usage ? { ...event, usage: { ...event.usage, context: { window: null, compactAt: null } } } : event;
  }
  if (event.kind !== "result" || !event.usage) return event;
  const frame = contextFrame(window, compactAt);
  return { ...event, usage: { ...event.usage, context: { window, compactAt: frame.compactAt } } };
}

function validateOptions(options: InternalSessionOptions, policy: AgentSessionHostPolicy): void {
  if (!options || typeof options.model !== "string" || !options.model.trim() || typeof options.systemPrompt !== "string") throw new Error("agent_options_invalid");
  if (!["result", "result-required"].includes(options.settlement)) throw new Error("agent_policy_invalid");
  if (options.effort && !["low", "medium", "high", "xhigh", "max", "persistent"].includes(options.effort)) throw new Error("agent_effort_invalid");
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
  // 로그인이 없는 계정 홈은 런타임 어휘(`authentication-required`)로 온다. 사유 문장은 런타임마다 다르므로 그대로 넘기지 않고
  // 미로그인의 정확한 이름(`authentication_failed`)으로 말한다 — 호출자가 그것을 로그인 원인으로 분류해 같은 입력을 재시도하지 않는다.
  if (code === "authentication-required") {
    return { kind: "result", isError: true, detail: "authentication_failed", source: "message", ...(usage ? { usage } : {}) };
  }
  if (reason === "error" || code === "disconnected" || (code === "incomplete" && reason === undefined)) return null;
  const source = reason === "watchdog" ? "watchdog" as const : reason === "incomplete" ? "incomplete" as const : "message" as const;
  return { kind: "result", isError: true, ...(lastMessage === undefined ? {} : { detail: lastMessage }), source, ...(usage ? { usage } : {}) };
}

/** 실패한 도구 출력(JSON 문자열·콘텐츠 블록·객체)에서 정규화된 snake_case 오류 코드만 추출한다. */
function toolEndErrorCode(output: unknown): string | undefined {
  const safeCode = (value: unknown): string | undefined =>
    typeof value === "string" && /^[a-z0-9_]{1,64}$/.test(value) ? value : undefined;
  const readCode = (value: unknown, depth: number): string | undefined => {
    if (depth > 3 || value === null || value === undefined) return undefined;
    if (typeof value === "string") {
      try { return safeCode((JSON.parse(value) as { error?: unknown })?.error); } catch { return undefined; }
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        const block = item as { type?: unknown; text?: unknown } | null;
        if (block?.type === "text" && typeof block.text === "string") {
          const code = readCode(block.text, depth + 1);
          if (code) return code;
        }
      }
      return undefined;
    }
    if (typeof value === "object") {
      const obj = value as { error?: unknown; structuredContent?: { error?: unknown }; content?: unknown };
      return safeCode(obj.structuredContent?.error) ?? safeCode(obj.error) ?? (obj.content !== undefined ? readCode(obj.content, depth + 1) : undefined);
    }
    return undefined;
  };
  return readCode(output, 0);
}
