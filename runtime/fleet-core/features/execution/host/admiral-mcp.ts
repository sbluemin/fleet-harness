import { randomUUID } from "node:crypto";
import { createExecutorSessionManager, createServedMcpEndpoint, type McpHttpTransport } from "@fleet-console/agent-runtime/mcp";
import { createMcpToolRegistry, createMcpToolSnapshotStore } from "@fleet-console/agent-runtime/tools";
import { inputIssues, type ConsoleMcpTool } from "../shared/tools.js";
import { type AdmiralMcpSession, type AdmiralMcpRegistration, type McpServerTools } from "../shared/admiral-mcp.js";
import { type ConsoleCaller } from "@fleet-console/protocol/features/execution/shared/control";
import { z } from "zod";

export interface AdmiralMcpHostOptions {
  /**
   * 세션 라벨(연결 접두사를 벗긴 것)을 호출자 Objective 으로 푼다. 모르는 라벨은 null — 호출자 없이 부른다(fail-closed).
   * 모델 인자나 토큰 밖의 값으로 호출자를 정하지 않는다.
   */
  readonly resolveCaller?: (label: string) => ConsoleCaller | null;
  /**
   * `commodoreScoped` 서버 도구에 실을 사령관 — 세션 라벨로 푼 호출자의 소속을 호스트가 사령관으로 바꾼다. 못 풀면 null(fail-closed).
   */
  readonly resolveCommodore?: (caller: ConsoleCaller) => string | null;
  readonly onFailure?: (kind: string, error: unknown) => void;
}

/** 연결마다 붙인 접두사(`<uuid>:`)를 벗긴다 — uuid 에는 콜론이 없으므로 첫 콜론까지가 접두사다. */
const unscopedLabel = (label: string | undefined): string | null => {
  if (!label) return null;
  const at = label.indexOf(":");
  return at > 0 ? label.slice(at + 1) : null;
};

/** Console 조립부만 등록하는 예약 서버 이름. 플러그인 경로(`register`)로는 열리지 않는다. */
const RESERVED_ADMIRAL_MCP_NAMES = new Set(["fleet-models", "fleet-commander", "fleet-member"]);

/**
 * 예약 서버의 접근 규칙. 세션 라벨로 푼 호출자를 `admit`이 받는 세션에만 토큰을 내고, 실행 때 다시 확인해 거절한다.
 * 호출자를 못 풀면 받지 않는다(fail-closed).
 */
export interface ReservedAdmiralMcpRegistration {
  readonly admit: (caller: ConsoleCaller) => boolean;
  /** 받지 않은 호출자에게 돌려줄 거절 코드. */
  readonly refusal: string;
  /** 이 서버의 도구를 도구 검색 뒤로 미루지 않는다. */
  readonly alwaysLoad?: boolean;
  /** 세션의 주 에이전트만 부른다 — 그 세션이 띄운 서브에이전트의 호출은 실행 전에 거절한다. */
  readonly mainThreadOnly?: boolean;
  /** `when`에 드는 호출자의 세션에는 같은 서버 이름으로 이 도구 목록을 대신 낸다. 호출자의 갈래는 세션 수명 동안 바뀌지 않아야 한다. */
  readonly alternate?: { readonly when: (caller: ConsoleCaller) => boolean; readonly tools: readonly ConsoleMcpTool[] };
  /** MCP initialize 의 instructions — 이 서버를 받은 세션에만 실린다. */
  readonly instructions?: string;
}

/** 호스트 인스턴스가 소유한다. 플러그인 번들의 모듈 사본과 상태를 공유하지 않는다. */
export function createAdmiralMcpHost(transport?: McpHttpTransport, options: AdmiralMcpHostOptions = {}) {
  type ToolRunner = { readonly tool: ConsoleMcpTool; readonly run: (args: unknown, context: Parameters<ConsoleMcpTool["execute"]>[1]) => Promise<unknown> };
  type Registration = {
    manager: ReturnType<typeof createExecutorSessionManager>;
    /** `reserved.alternate`의 도구 목록을 내는 관리자 — 같은 서버를 나눠 쓴다. */
    alternate: ReturnType<typeof createExecutorSessionManager> | null;
    stop(): Promise<void>;
    /** 사령관에 묶어 내줄 수 있는 서버면 그 도구 — 실행은 서빙 경로와 같은 검증을 지난다. 아니면 null. */
    commodoreTools: readonly ToolRunner[] | null;
    /** 예약 서버의 접근 규칙. 플러그인 서버에는 없다. */
    reserved: ReservedAdmiralMcpRegistration | null;
  };
  const registrations = new Map<string, Registration>();
  const retiring = new Set<Promise<void>>();
  let disposed = false;
  const callerOf = (label: string | null): ConsoleCaller | null => (label && options.resolveCaller ? options.resolveCaller(label) : null);
  const admitted = (entry: Registration, label: string): boolean => {
    if (!entry.reserved) return true;
    const caller = callerOf(label.trim());
    return caller !== null && entry.reserved.admit(caller);
  };
  const add = (name: string, tools: readonly ConsoleMcpTool[], registration: AdmiralMcpRegistration, reserved: ReservedAdmiralMcpRegistration | null): () => void => {
      if (disposed) throw new Error("Admiral MCP host is disposed");
      if (registrations.has(name)) throw new Error(`Admiral MCP already registered: ${name}`);
      const snapshotStore = createMcpToolSnapshotStore();
      const controller = new AbortController();
      const runners: ToolRunner[] = [];
      const registryOf = (tools: readonly ConsoleMcpTool[]) => {
        if (!tools.length || new Set(tools.map((tool) => tool.name)).size !== tools.length) throw new Error("Admiral MCP tools must be nonempty and unique");
        const registry = createMcpToolRegistry();
        for (const tool of tools) {
          if (!/^[a-zA-Z0-9_-]+$/.test(tool.name)) throw new Error("Invalid Admiral MCP tool name");
          const schema = z.fromJSONSchema(tool.inputSchema as Parameters<typeof z.fromJSONSchema>[0]);
          // 서빙 경로와 사령관 묶음 경로가 같은 선검사(내려간 서버·인자 검증)를 지난다. 호출자·cwd 는 부르는 쪽이 정한다.
          const run = async (args: unknown, context: Parameters<ConsoleMcpTool["execute"]>[1]) => {
            if (controller.signal.aborted) return { content: [{ type: "text", text: "Admiral MCP is unavailable" }], isError: true };
            const parsed = schema.safeParse(args, { reportInput: true });
            if (!parsed.success) return { content: [{ type: "text", text: JSON.stringify({ error: "Invalid MCP arguments", issues: inputIssues(parsed.error.issues) }) }], isError: true };
            return tool.execute(parsed.data, { ...context, signal: context.signal ? AbortSignal.any([context.signal, controller.signal]) : controller.signal });
          };
          runners.push({ tool, run });
          registry.registerAgentTool({
            id: tool.name, tag: tool.name, title: tool.name, description: tool.description,
            promptSnippet: "", whenToUse: [], whenNotToUse: [], usageGuidelines: [], parameters: tool.inputSchema,
            ...(tool.antigravityInputSchema ? { antigravityParameters: tool.antigravityInputSchema } : {}),
            execute: async (args, context) => {
              const label = unscopedLabel(context.sessionLabel);
              const caller = callerOf(label);
              // 예약 서버는 토큰 발급 때 받은 세션이라도 실행 때 다시 확인한다 — 받지 않은 호출자는 도구에 닿지 않는다.
              if (reserved && (!caller || !reserved.admit(caller))) {
                const refusal = { error: reserved.refusal };
                return { content: [{ type: "text", text: JSON.stringify(refusal) }], structuredContent: refusal, isError: true };
              }
              if (reserved?.mainThreadOnly && context.subagent) {
                const refusal = { error: "subagent_not_allowed", hint: "Report to the agent that started you; only it uses this server." };
                return { content: [{ type: "text", text: JSON.stringify(refusal) }], structuredContent: refusal, isError: true };
              }
              // 사령관은 호출자 소속에서만 나온다 — 모델 인자로 고를 수 없다.
              const commodoreId = registration.commodoreScoped && caller && options.resolveCommodore ? options.resolveCommodore(caller) : null;
              return run(args, { ...context, ...(caller ? { caller } : {}), ...(commodoreId ? { commodoreId } : {}) });
            },
          });
        }
        return registry;
      };
      const server = createServedMcpEndpoint({ transport, serverInfo: { name }, toolSnapshotStore: snapshotStore, ...(reserved?.instructions ? { instructions: reserved.instructions } : {}) });
      const managerOf = (tools: readonly ConsoleMcpTool[]) => createExecutorSessionManager({ runtimes: [{ name, runtime: { registry: registryOf(tools), snapshotStore, server, onFailure: options.onFailure } }] });
      const manager = managerOf(tools);
      const alternate = reserved?.alternate ? managerOf(reserved.alternate.tools) : null;
      const entry: Registration = { manager, alternate, stop: () => { controller.abort(); manager.cleanup(); alternate?.cleanup(); return server.stop(); }, commodoreTools: registration.commodoreScoped ? runners : null, reserved };
      registrations.set(name, entry);
      return () => {
        if (registrations.get(name) !== entry) return;
        registrations.delete(name);
        controller.abort();
        manager.cleanup();
        alternate?.cleanup();
        const closing = entry.stop();
        retiring.add(closing);
        void closing.then(() => retiring.delete(closing), () => {});
      };
  };
  return {
    register(name: string, tools: readonly ConsoleMcpTool[], registration: AdmiralMcpRegistration = {}): () => void {
      if (!/^fleet-[a-z0-9][a-z0-9-]*$/.test(name) || name === "fleet-console-use" || name === "fleet-core" || RESERVED_ADMIRAL_MCP_NAMES.has(name) || name === "fleet-computer-use" || name === "fleet-record") throw new Error("Invalid Admiral MCP name");
      return add(name, tools, registration, null);
    },
    /**
     * 예약 이름의 서버를 등록한다. Console 조립부만 부른다 — 플러그인에 넘기는 포트(`AdmiralMcpHost`)에는 이 메서드가 없다.
     */
    registerReserved(name: string, tools: readonly ConsoleMcpTool[], reserved: ReservedAdmiralMcpRegistration): () => void {
      if (!RESERVED_ADMIRAL_MCP_NAMES.has(name)) throw new Error("Invalid reserved Admiral MCP name");
      return add(name, tools, {}, reserved);
    },
    /**
     * `commodoreScoped` 서버들의 도구를 사령관 하나(호스트가 정한 id와 그 디렉터리)에 묶는다. 부르는 쪽이 넘긴 cwd·사령관은 버리고
     * 이 값으로 부른다 — 모델이나 세션 자리가 다른 사령관을 고를 수 없다. 호출자는 싣지 않는다(fail-closed).
     */
    bindCommodore(commodoreId: string, directory: string): McpServerTools[] {
      if (disposed) return [];
      return [...registrations].flatMap(([name, entry]) => entry.commodoreTools ? [{
        name,
        tools: entry.commodoreTools.map(({ tool, run }): ConsoleMcpTool => ({
          name: tool.name, description: tool.description, inputSchema: tool.inputSchema,
          ...(tool.antigravityInputSchema ? { antigravityInputSchema: tool.antigravityInputSchema } : {}),
          execute: (args, context) => run(args, { cwd: directory, commodoreId, ...(context.toolCallId ? { toolCallId: context.toolCallId } : {}), ...(context.signal ? { signal: context.signal } : {}) }),
        })),
      }] : []);
    },
    connect(): AdmiralMcpSession {
      const prefix = randomUUID();
      const scopedLabel = (label: string) => `${prefix}:${label.trim()}`;
      const labels = new Map<string, readonly Registration["manager"][]>();
      return {
        async getEndpoint() {
          if (disposed) throw new Error("Admiral MCP host is disposed");
          const endpoints = await Promise.all([...registrations.values()].map(async ({ manager, reserved }) => ({ endpoint: await manager.getEndpoint(), flags: { ...(reserved?.alwaysLoad ? { alwaysLoad: true } : {}), ...(reserved?.mainThreadOnly ? { mainThreadOnly: true } : {}) } })));
          return { servers: endpoints.flatMap(({ endpoint, flags }) => endpoint.servers.map((server) => ({ ...server, ...flags }))) };
        },
        issueSessionToken(request) {
          if (disposed) throw new Error("Admiral MCP host is disposed");
          if (labels.has(request.label.trim())) throw new Error("Admiral MCP session label already in use");
          // 예약 서버는 받는 호출자의 세션에만 토큰을 낸다 — 받지 않은 세션의 설정에는 그 서버가 실리지 않는다.
          const caller = callerOf(request.label.trim());
          const active = [...registrations.values()].filter((entry) => admitted(entry, request.label))
            .map((entry) => entry.alternate && caller && entry.reserved!.alternate!.when(caller) ? entry.alternate : entry.manager);
          try {
            const tokens = active.flatMap((manager) => manager.issueSessionToken({ ...request, label: scopedLabel(request.label) }));
            labels.set(request.label.trim(), active);
            return tokens;
          } catch (error) {
            for (const manager of active) manager.releaseSessionToken(scopedLabel(request.label));
            labels.delete(request.label.trim());
            throw error;
          }
        },
        releaseSessionToken(label) {
          for (const manager of labels.get(label.trim()) ?? []) manager.releaseSessionToken(scopedLabel(label));
          labels.delete(label.trim());
        },
        cleanup() {
          for (const [label, active] of labels) {
            for (const manager of active) manager.releaseSessionToken(scopedLabel(label));
          }
          labels.clear();
        },
      };
    },
    async dispose() {
      disposed = true;
      const active = [...registrations.values()];
      registrations.clear();
      for (const { manager, alternate } of active) { manager.cleanup(); alternate?.cleanup(); }
      const results = await Promise.allSettled([...retiring, ...active.map((entry) => entry.stop())]);
      retiring.clear();
      const errors = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
      if (errors.length) throw new AggregateError(errors.map((result) => result.reason), "Admiral MCP cleanup failed");
    },
  };
}

/** `serveToolGroups`가 세션 하나에 내준 HTTP 서버 — 이름은 도구 묶음 이름 그대로, 헤더는 그 세션의 Bearer. */
export interface ServedToolGroup {
  readonly name: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

/**
 * 프로세스 안 서버로 싣던 도구 묶음(`AgentToolGroup`)을 세션 하나에 HTTP MCP 서버로 내준다 — 프로세스 안 서버를 받지 못하는
 * 런타임(agy)용이다. 등록부(`add`)와 같은 served 경로·같은 규칙을 쓴다: 묶음마다 `createServedMcpEndpoint`를 공유 transport 에
 * 걸고, 세션 라벨로 토큰을 하나 낸다. 인자는 도구의 `inputSchema`로 검증하고, 목록에는 `inputSchema` 선택값을 낸다.
 * 무엇을 싣는지는 정하지 않는다 — 호출자가 Claude 세션에 싣던 묶음을 그대로 넘긴다. 돌려준 `dispose`가 토큰과 서버를 거둔다.
 */
export async function serveToolGroups(options: {
  readonly transport: McpHttpTransport;
  readonly groups: readonly {
    readonly name: string;
    readonly tools: readonly ConsoleMcpTool[];
    readonly instructions?: string;
  }[];
  readonly label: string;
  readonly cwd: string;
  /** 세션 수명 — 걸리면 진행 중 호출이 끊긴다. */
  readonly signal?: AbortSignal;
  readonly inputSchema?: "antigravity";
  /** true면 이 그룹의 세션 토큰에만 개별 tools/call 단절·타임아웃·세션 종료를 호출별 AbortSignal로 전파한다(agy opt-in). */
  readonly abortOnCallDisconnect?: boolean;
  readonly onFailure?: (kind: string, error: unknown) => void;
}): Promise<{ readonly servers: readonly ServedToolGroup[]; dispose(): Promise<void> }> {
  const controller = new AbortController();
  const lifetime = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const opened: { manager: ReturnType<typeof createExecutorSessionManager>; server: ReturnType<typeof createServedMcpEndpoint> }[] = [];
  const dispose = async () => {
    controller.abort();
    const closing = opened.splice(0).map(({ manager, server }) => { manager.cleanup(); return server.stop(); });
    await Promise.allSettled(closing);
  };
  try {
    const servers: ServedToolGroup[] = [];
    for (const group of options.groups) {
      if (!group.tools.length) continue;
      const registry = createMcpToolRegistry();
      const snapshotStore = createMcpToolSnapshotStore();
      for (const tool of group.tools) {
        const schema = z.fromJSONSchema(tool.inputSchema as Parameters<typeof z.fromJSONSchema>[0]);
        registry.registerAgentTool({
          id: tool.name, tag: tool.name, title: tool.name, description: tool.description,
          promptSnippet: "", whenToUse: [], whenNotToUse: [], usageGuidelines: [], parameters: tool.inputSchema,
          ...(tool.antigravityInputSchema ? { antigravityParameters: tool.antigravityInputSchema } : {}),
          execute: async (args, context) => {
            if (lifetime.aborted) return { content: [{ type: "text", text: "Agent session is unavailable" }], isError: true };
            const parsed = schema.safeParse(args, { reportInput: true });
            if (!parsed.success) return { content: [{ type: "text", text: JSON.stringify({ error: "Invalid MCP arguments", issues: inputIssues(parsed.error.issues) }) }], isError: true };
            const signal = context.signal ? AbortSignal.any([context.signal, lifetime]) : lifetime;
            return tool.execute(parsed.data, { cwd: options.cwd, signal, ...(context.toolCallId ? { toolCallId: context.toolCallId } : {}) });
          },
        });
      }
      const server = createServedMcpEndpoint({ transport: options.transport, serverInfo: { name: group.name }, toolSnapshotStore: snapshotStore, ...(group.instructions ? { instructions: group.instructions } : {}) });
      const manager = createExecutorSessionManager({ runtimes: [{ name: group.name, runtime: { registry, snapshotStore, server, onFailure: options.onFailure } }] });
      opened.push({ manager, server });
      const url = (await manager.getEndpoint()).servers[0]?.url;
      const token = manager.issueSessionToken({
        label: options.label,
        cwd: options.cwd,
        signal: lifetime,
        ...(options.inputSchema ? { inputSchema: options.inputSchema } : {}),
        ...(options.abortOnCallDisconnect ? { abortOnCallDisconnect: true } : {}),
      })[0]?.token;
      if (!url || !token) throw new Error(`Served tool group unavailable: ${group.name}`);
      servers.push({ name: group.name, url, headers: { Authorization: `Bearer ${token}` } });
    }
    return { servers, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
