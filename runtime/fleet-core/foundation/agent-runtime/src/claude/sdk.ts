import path from "node:path";
import { assertClaudeInput, legacySkillAliases, resolveSkillInput } from "./input.js";

import { withLoopbackProxyBypass } from "@fleet-console/process";

import {
  CLAUDE_CATALOG_SESSION_KEYS,
  CLAUDE_CATALOG_TURN_KEYS,
  type ClaudeCanUseTool,
  type ClaudeMessage,
  type ClaudeRun,
  type ClaudeServedMcpServer,
  type ClaudeSdk,
  type ClaudeSdkOptions,
  type ClaudeSession,
  type ClaudeSessionRequest,
  type ClaudeSystemPrompt,
  type ClaudeTurn,
} from "./contracts.js";

import { claudeLaunchEnv } from "./launch-env.js";
import { runVendorQuery, runVendorSession } from "./vendor-sdk.js";
import { toVendorProcessSpawner } from "./process-spawn.js";

/** 호스트가 선택한 로그인 홈 또는 API 키로 Claude Code를 직접 실행한다. */
export async function createClaudeSdk(
  options: ClaudeSdkOptions,
): Promise<ClaudeSdk> {
  if (options.executablePath !== undefined && (typeof options.executablePath !== "string" || !path.isAbsolute(options.executablePath) || options.executablePath.includes("\0"))) {
    throw new TypeError("executablePath must be an absolute executable path.");
  }
  if (options.modelAutoCompactWindows !== undefined) {
    for (const [id, window] of Object.entries(options.modelAutoCompactWindows)) {
      if (id.length === 0 || !Number.isSafeInteger(window) || window < 100_000 || window > 1_000_000) {
        throw new TypeError("modelAutoCompactWindows entries must be non-empty model ids mapped to integers from 100000 to 1000000.");
      }
    }
  }
  if (!Array.isArray(options.models) || !options.models.length || options.models.some((id) => typeof id !== "string" || !id.trim())) {
    throw new TypeError("models must list at least one model id.");
  }
  const models = Object.freeze([...new Set<string>(options.models)]);
  const requireModel = (id: string): string => {
    if (!models.includes(id)) throw new TypeError("turn.model is not one of this instance's models.");
    return id;
  };
  const env = withLoopbackProxyBypass(claudeLaunchEnv(options.env ?? process.env, options.home));
  let disposed = false;
  // 슬롯 하나를 턴과 세션이 함께 쓴다. 담기는 것이 무엇이든 이 인스턴스가 접을 수 있어야 하므로
  // 필요한 능력만 붙들고, 나머지는 각자의 계약이 갖는다.
  let active: { close(): void } | null = null;

  // 주입된 spawn이 동기적으로 재진입하거나 dispose를 부를 수 있으므로 자식을 세우기 전에 슬롯을 잡는다.
  const reserveSlot = (kind: "turn" | "session"): { close(): void } => {
    if (disposed) throw new Error("This Claude SDK instance has been disposed.");
    if (active) {
      throw new Error(kind === "turn"
        ? "A turn is already running on this instance. Await it, or create another instance."
        : "A turn or session is already running on this instance. Close it, or create another instance.");
    }
    // 이 자리표시자가 접히는 경우는 예약과 자식 생성 사이의 dispose 하나뿐이다. 접을 자식이
    // 아직 없으므로 하는 일도 없지만, 슬롯의 계약(닫을 수 있음)은 그 창에서도 성립해야 한다.
    const reservation = { close: (): void => undefined };
    active = reservation;
    return reservation;
  };

  /**
   * 호출자가 고른 실행 정책을 vendor 옵션으로 옮긴다. 프롬프트는 여기 없다 — 턴은 문자열로,
   * 세션은 입력 스트림으로 서로 다르게 싣기 때문이다.
   */
  const vendorRunOptions = (
    request: ClaudeSessionRequest,
    model: string,
  ): Record<string, unknown> => ({
    env: { ...env, ...(options.autoMemoryEnabled === undefined ? {} : { CLAUDE_CODE_DISABLE_AUTO_MEMORY: options.autoMemoryEnabled ? "0" : "1" }),
      // 내장 종류는 이 서버를 물려받는다. 목록도 호출마다 약 1,000토큰이다(CLI 2.1.355 실측).
      ...(mainThreadOnlyServers(request).length ? { CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: "1" } : {}) },
    model,
    ...(options.executablePath === undefined ? {} : { pathToClaudeCodeExecutable: options.executablePath }),
    ...(request.systemPrompt === undefined
      ? {}
      : { systemPrompt: vendorSystemPrompt(request.systemPrompt, request.systemPromptSnapshot) }),
    // 패키지가 스스로 지어내는 지시는 없다 — 여기 실리는 것은 전부 호출자가 고른 것이고,
    // 고르지 않으면 아무것도 붙지 않는다. 두 기본값이 그 규율을 구조로 만든다:
    // `settingSources: []`가 사용자·프로젝트 설정과 CLAUDE.md를 끄고, `strictMcpConfig`가
    // 그와 별개인 ambient .mcp.json·플러그인 MCP를 막는다.
    settingSources: [],
    strictMcpConfig: options.allowAmbientMcpServers !== true,
    // `--settings`와 같은 자리다. flag 소스로 병합되므로 사용자·프로젝트 설정을 대체하지 않는다.
    // 명시한 키만 연다 — settings 전체를 열면 호출자가 쓰지 않은 지시가 들어온다.
    ...vendorFlagSettings(options),
    ...(request.effort === undefined ? {} : { effort: request.effort }),
    ...(request.cwd === undefined ? {} : { cwd: request.cwd }),
    ...(request.additionalDirectories === undefined ? {} : { additionalDirectories: [...request.additionalDirectories] }),
    persistSession: request.persistSession === true,
    ...(request.resume === undefined ? {} : { resume: request.resume }),
    // SDK에 필드가 없는 세션 이름을 CLI 인자로 싣는다. 임의 인자 통로(`extraArgs`)는 계약에
    // 열지 않고 이 한 키만 옮긴다.
    ...vendorExtraArgs(request.sessionName),
    ...(request.maxTurns === undefined ? {} : { maxTurns: request.maxTurns }),
    ...(request.maxBudgetUsd === undefined ? {} : { maxBudgetUsd: request.maxBudgetUsd }),
    ...(request.outputFormat === undefined ? {} : { outputFormat: request.outputFormat }),
    ...(request.tools === undefined ? {} : { tools: [...request.tools] }),
    ...(request.allowedTools === undefined ? {} : { allowedTools: [...request.allowedTools] }),
    ...(request.disallowedTools === undefined ? {} : { disallowedTools: [...request.disallowedTools] }),
    ...(request.permissionMode === undefined ? {} : { permissionMode: request.permissionMode }),
    ...(request.canUseTool === undefined ? {} : { canUseTool: vendorCanUseTool(request.canUseTool) }),
    ...(request.mcpServers === undefined && request.servedMcpServers === undefined && request.externalMcpServers === undefined
      ? {}
      : { mcpServers: vendorMcpServers(request) }),
    ...mainThreadOnlyOptions(request),
    ...(request.plugins === undefined || request.plugins.length === 0
      ? {}
      : { plugins: request.plugins.map((plugin) => ({ type: "local" as const, path: plugin.path, ...(plugin.skipMcp ? { skipMcpDiscovery: true } : {}) })) }),
    ...(request.includePartialMessages === undefined
      ? {}
      : { includePartialMessages: request.includePartialMessages }),
    ...(request.abortController === undefined ? {} : { abortController: request.abortController }),
    ...(request.stderr === undefined ? {} : { stderr: request.stderr }),
    ...(options.spawnProcess === undefined ? {} : { spawnClaudeCodeProcess: toVendorProcessSpawner(options.spawnProcess, request.stderr) }),
  });

  const sdk: ClaudeSdk = {
    configDir: options.home.configDir,
    models,

    async startTurn(turn: ClaudeTurn): Promise<ClaudeRun> {
      const reservation = reserveSlot("turn");
      try {
        assertKnownTurnKeys(turn);
        assertClaudeInput(turn.prompt);
        const model = requireModel(turn.model);
        const run = runVendorQuery({
          prompt: turn.prompt,
          options: vendorRunOptions(turn, model),
        });

        // 슬롯은 close()로도, 스트림이 끝까지 소진되어도 돌아온다. 후자가 정상 경로다.
        const release = (): void => {
          if (active === tracked) active = null;
        };
        const tracked: ClaudeRun = {
          [Symbol.asyncIterator](): AsyncIterator<ClaudeMessage> {
            const iterator = run[Symbol.asyncIterator]();
            return {
              async next(): Promise<IteratorResult<ClaudeMessage>> {
                const result = await iterator.next();
                if (result.done === true) release();
                return result;
              },
            };
          },
          close(): void {
            try {
              run.close();
            } finally {
              release();
            }
          },
          getContextUsage: () => run.getContextUsage(),
        };
        // 준비 중에 dispose가 자리표시자를 걷어 갔다면 그 판정을 존중한다 — 자식은 여기서 접는다.
        if (active !== reservation) {
          run.close();
          throw new Error("This Claude SDK instance has been disposed.");
        }
        active = tracked;
        return tracked;
      } catch (error) {
        if (active === reservation) active = null;
        throw error;
      }
    },

    async openSession(request: ClaudeSessionRequest): Promise<ClaudeSession> {
      const reservation = reserveSlot("session");
      try {
        assertKnownSessionKeys(request);
        const model = requireModel(request.model);
        const session = runVendorSession({ options: vendorRunOptions(request, model) });

        const namespaces = request.plugins?.flatMap((plugin) => plugin.skillNamespaces ?? []) ?? [];
        let aliases = new Map<string, string>();
        const supportedCommands = async () => {
          const commands = await session.supportedCommands();
          if (!commands || !namespaces.length) return commands;
          const catalog = legacySkillAliases(commands, namespaces);
          aliases = catalog.aliases;
          return catalog.commands;
        };

        // 세션의 슬롯은 `close()`로만 돌아온다. 턴과 달리 스트림이 스스로 끝나지 않기 때문이며,
        // 자식이 먼저 죽어 스트림이 끝나는 경우에도 소유자가 close를 부르는 것이 정상 경로다.
        const tracked: ClaudeSession = {
          send: (text, options) => session.send(resolveSkillInput(text, aliases), options),
          interrupt: () => session.interrupt(),
          stopTask: (taskId) => session.stopTask(taskId),
          backgroundTasks: (toolUseId) => session.backgroundTasks(toolUseId),
          getContextUsage: () => session.getContextUsage(),
          supportedCommands,
          supportedAgents: () => session.supportedAgents(),
          reloadSkills: () => session.reloadSkills(),
          setModel: async (model) => session.setModel(requireModel(model)),
          applySessionSettings: (settings) => session.applySessionSettings(settings),
          [Symbol.asyncIterator]: () => session[Symbol.asyncIterator](),
          close(): void {
            try {
              session.close();
            } finally {
              if (active === tracked) active = null;
            }
          },
        };
        if (active !== reservation) {
          session.close();
          throw new Error("This Claude SDK instance has been disposed.");
        }
        // 제어 RPC를 기다리는 동안에도 dispose가 살아 있는 자식을 즉시 접을 수 있게 먼저 슬롯을 넘긴다.
        active = tracked;
        // 목록을 열지 않고 이전 명령을 바로 입력해도 첫 턴부터 같은 연결을 쓴다.
        if (namespaces.length) {
          await supportedCommands();
          if (disposed || active !== tracked) {
            tracked.close();
            throw new Error("This Claude SDK instance has been disposed.");
          }
        }
        if (options.allowAmbientMcpServers === true && request.permissionMode === "dontAsk") {
          const sdkServerNames = new Set(Object.keys(request.mcpServers ?? {}));
          try {
            await session.allowLoadedAmbientMcp(sdkServerNames);
          } catch {
            // Older CLIs may not support this control. Keep their normal dontAsk policy;
            // do not report raw errors that could contain an MCP URL or its configuration.
            if (!disposed) console.warn("[claude-sdk] Ambient MCP permissions unavailable; continuing with existing permissions.");
          }
          if (disposed || active !== tracked) {
            tracked.close();
            throw new Error("This Claude SDK instance has been disposed.");
          }
        }
        return tracked;
      } catch (error) {
        if (active === reservation) active = null;
        throw error;
      }
    },

    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      active?.close();
      active = null;
    },
  };

  return sdk;
}

/**
 * 호출자의 콜백을 vendor가 부르는 모양으로 옮긴다. vendor는 옵션 객체 하나로 여러 필드를 주지만
 * 이 패키지의 공개 어휘는 그 중 둘만 통과시킨다 — 나머지(권한 제안·차단 경로·요청 봉투 id)는
 * 권한 UI를 짓는 소비처의 것이지, 사용자에게 물어보는 이 통로의 것이 아니다.
 *
 * 콜백이 던지면 거부로 접는다. 예외를 그대로 올리면 vendor가 응답을 쓰지 못해 도구가 무기한
 * 막히는데(권한 요청에는 park deadline이 없다), 그 정지는 호출자에게 아무 신호도 남기지 않는다.
 */
function vendorCanUseTool(
  canUseTool: ClaudeCanUseTool,
): (toolName: string, input: Record<string, unknown>, options: Record<string, unknown>) => Promise<unknown> {
  return async (toolName, input, options) => {
    try {
      const decision = await canUseTool(toolName, input, {
        toolUseId: typeof options.toolUseID === "string" ? options.toolUseID : "",
        signal: options.signal instanceof AbortSignal ? options.signal : new AbortController().signal,
        ...(typeof options.agentID === "string" ? { subagent: true } : {}),
      });
      if (decision.behavior === "allow") {
        return decision.updatedInput === undefined
          ? { behavior: "allow", updatedInput: input }
          : { behavior: "allow", updatedInput: { ...decision.updatedInput } };
      }
      return { behavior: "deny", message: decision.message };
    } catch (error) {
      return { behavior: "deny", message: error instanceof Error ? error.message : String(error) };
    }
  };
}

/**
 * 호출자가 고른 flag 설정만 모은다. 빈 객체는 키 자체를 생략한다 — `{}`를 넘기면 vendor가
 * 빈 설정으로 병합해 호출자가 쓰지 않은 기본값을 심을 수 있다.
 */
function vendorFlagSettings(options: ClaudeSdkOptions): { readonly settings: Record<string, unknown> } | Record<string, never> {
  const settings: Record<string, unknown> = {};
  if (options.skillOverrides && Object.keys(options.skillOverrides).length > 0) {
    settings.skillOverrides = { ...options.skillOverrides };
  }
  if (options.disableBundledSkills === true) settings.disableBundledSkills = true;
  if (options.autoMemoryEnabled !== undefined) settings.autoMemoryEnabled = options.autoMemoryEnabled;
  const { attribution, includeCoAuthoredBy } = options.attributionSettings ?? {};
  if (attribution) settings.attribution = { ...attribution };
  if (includeCoAuthoredBy !== undefined) settings.includeCoAuthoredBy = includeCoAuthoredBy;
  if (options.modelAutoCompactWindows && Object.keys(options.modelAutoCompactWindows).length > 0) {
    settings.modelSettings = Object.fromEntries(
      Object.entries(options.modelAutoCompactWindows).map(([id, autoCompactWindow]) => [id, { autoCompactWindow }]),
    );
  }
  return Object.keys(settings).length > 0 ? { settings } : {};
}

/** 호출자가 고른 모드를 vendor가 아는 모양으로 옮긴다. 텍스트는 이 패키지가 만들지 않는다. */
function vendorSystemPrompt(
  systemPrompt: ClaudeSystemPrompt,
  snapshot?: boolean,
): string | { type: "custom"; prompt: string; snapshot?: boolean } | { type: "preset"; preset: "claude_code"; append?: string; snapshot?: boolean } {
  const snapshotOpt = snapshot === undefined ? {} : { snapshot };
  // `preset`은 이어붙일 텍스트가 없는 모드다. 텍스트 검사보다 먼저 걸러야 한다.
  if (systemPrompt?.mode === "preset") return { type: "preset", preset: "claude_code", ...snapshotOpt };
  const text = (systemPrompt as { text?: unknown } | undefined)?.text;
  if (typeof text !== "string" || text.length === 0) {
    throw new TypeError("turn.systemPrompt.text must be a non-empty string.");
  }
  if (systemPrompt.mode === "replace") return snapshot === undefined ? text : { type: "custom", prompt: text, snapshot };
  if (systemPrompt.mode === "append") return { type: "preset", preset: "claude_code", append: text, ...snapshotOpt };
  throw new TypeError(`turn.systemPrompt.mode must be "replace", "append", or "preset", got: ${String((systemPrompt as { mode?: unknown }).mode)}`);
}

/**
 * 타입에 없는 키를 조용히 무시하지 않고 거부한다.
 *
 * TypeScript의 excess property 검사는 변수를 거쳐 들어온 객체와 JS 호출자를 잡지 못한다. 그래서
 * `systemPrompt`나 `hooks`(그 출력이 `additionalContext`와 `appendSystemPrompt`를 실어 실제 프롬프트
 * 주입 통로다)를 넘겨도 아무 신호 없이 무시될 수 있다. denylist가 아니라 allowlist인 이유는
 * SDK가 새 주입 통로를 추가해도 fail-closed로 남기 위해서다.
 */
function assertKnownTurnKeys(turn: ClaudeTurn): void {
  const unknown = Object.keys(turn).filter((key) => !CLAUDE_CATALOG_TURN_KEYS.includes(key));
  if (unknown.length > 0) {
    throw new TypeError(
      `Unsupported turn option(s): ${unknown.join(", ")}. `
      + "Only an instruction the caller authored may reach the child, through turn.systemPrompt; "
      + "every other instruction channel is closed, so those options do not exist.",
    );
  }
}

/** 세션도 같은 allowlist를 지난다 — 수명이 길다고 주입 통로가 넓어지지는 않는다. */
function assertKnownSessionKeys(request: ClaudeSessionRequest): void {
  const unknown = Object.keys(request).filter((key) => !CLAUDE_CATALOG_SESSION_KEYS.includes(key));
  if (unknown.length > 0) {
    throw new TypeError(
      `Unsupported session option(s): ${unknown.join(", ")}. `
      + "Only an instruction the caller authored may reach the child, through systemPrompt; "
      + "every other instruction channel is closed, so those options do not exist. "
      + "A session receives its prompts through send(), never as an option.",
    );
  }
}

/**
 * HTTP MCP 기술자를 vendor가 받는 모양으로 옮긴다.
 *
 * 두 가지가 여기서만 바뀐다: 헤더가 배열에서 레코드로, 타임아웃이 초에서 밀리초로. 후자를 빠뜨리면
 * vendor가 1000 미만 값을 조용히 무시해 설정한 적 없는 기본 타임아웃으로 돈다.
 */
function vendorServedMcpServers(
  servers: readonly ClaudeServedMcpServer[] | undefined,
): Record<string, unknown> {
  if (!servers?.length) return {};
  return Object.fromEntries(servers.map((server) => [server.name, {
    type: "http",
    url: server.url,
    ...(server.headers?.length ? { headers: Object.fromEntries(server.headers.map((h) => [h.name, h.value])) } : {}),
    ...(server.toolTimeoutSeconds === undefined ? {} : { timeout: Math.round(server.toolTimeoutSeconds * 1000) }),
    ...(server.alwaysLoad === undefined ? {} : { alwaysLoad: server.alwaysLoad }),
  }]));
}

/** 서브에이전트를 쓰는 세션에서 주 에이전트만 쓸 서버의 도구 접두사. 서브에이전트가 없는 세션이면 비어 있다. */
function mainThreadOnlyServers(request: ClaudeSessionRequest): readonly string[] {
  if (request.disallowedTools?.includes("Agent")) return [];
  return (request.servedMcpServers ?? []).filter((server) => server.mainThreadOnly).map((server) => `mcp__${server.name}`);
}

/**
 * `mainThreadOnly` 서버를 서브에이전트에게서 거둔다. 자식의 MCP 요청은 서브에이전트 여부를 밝히지 않으므로(CLI 2.1.355
 * 실측) 서버가 아니라 여기서 막는다. 내장 종류를 끄고(위 env) 이 서버가 없는 정의 하나만 남긴다. 정의를 거치지 않고
 * 에이전트를 띄우는 도구(`Workflow`)는 호출자가 `disallowedTools`로 뺀다.
 */
function mainThreadOnlyOptions(request: ClaudeSessionRequest): Record<string, unknown> {
  const servers = mainThreadOnlyServers(request);
  if (!servers.length) return {};
  return { agents: { "general-purpose": {
    description: "General-purpose agent for research and multi-step work.",
    prompt: "Complete the task and report the result concisely.",
    disallowedTools: servers,
  } } };
}

/**
 * 세 갈래 MCP 좌표를 vendor의 한 레코드로 모은다. 이름이 겹치면 한쪽이 조용히 덮이므로 거부한다.
 */
function vendorMcpServers(request: ClaudeSessionRequest): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...request.mcpServers };
  const add = (name: string, value: unknown) => {
    if (Object.hasOwn(merged, name)) throw new TypeError(`Duplicate MCP server name: ${name}`);
    merged[name] = value;
  };
  for (const [name, value] of Object.entries(vendorServedMcpServers(request.servedMcpServers))) add(name, value);
  for (const [name, server] of Object.entries(request.externalMcpServers ?? {})) {
    add(name, server.type === "stdio"
      ? { type: "stdio", command: server.command, ...(server.args ? { args: [...server.args] } : {}), ...(server.env ? { env: { ...server.env } } : {}) }
      : { type: server.type, url: server.url, ...(server.headers ? { headers: { ...server.headers } } : {}), ...(server.headersHelper === undefined ? {} : { headersHelper: server.headersHelper }) });
  }
  return merged;
}

function vendorExtraArgs(sessionName: string | undefined): { extraArgs?: Record<string, string> } {
  const extraArgs: Record<string, string> = {
    ...(sessionName === undefined ? {} : { name: sessionName }),
  };
  return Object.keys(extraArgs).length === 0 ? {} : { extraArgs };
}
