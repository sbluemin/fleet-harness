/**
 * 이 리포에서 `@anthropic-ai/claude-agent-sdk`를 부르는 유일한 신규 지점.
 *
 * `scripts/check-claude-agent-sdk-boundary.mjs`가 이 파일 외의 import와 manifest 선언을 매 PR에
 * 차단한다. 여기서 내보내는 모든 함수의 시그니처는 `./contracts.js`와 내장 타입으로만 이루어진다 —
 * vendor 타입이 형제 모듈의 `.d.ts`로 새면 소비자 해석 그래프가 다시 vendor를 요구하게 되고,
 * 그것이 이 패키지가 막으려는 바로 그 상태다.
 */
import { assertClaudeGatewayInput } from "./input.js";
import { toVendorProcessSpawner } from "./process-spawn.js";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

import {
  createSdkMcpServer as vendorCreateSdkMcpServer,
  getSessionInfo as vendorGetSessionInfo,
  query as vendorQuery,
  tool as vendorTool,
} from "@anthropic-ai/claude-agent-sdk";

import {
  ClaudeMcpControlUnsupportedError,
  type ClaudeMcpAuthStart,
  type ClaudeMcpControl,
  type ClaudeMcpServerState,
} from "./contracts.js";
import type {
  ClaudeGatewayInput,
  ClaudeGatewayAgent,
  ClaudeGatewayCommand,
  ClaudeGatewayContextUsage,
  ClaudeGatewayMcpServer,
  ClaudeGatewayMessage,
  ClaudeGatewayRun,
  ClaudeGatewaySendOptions,
  ClaudeGatewaySession,
  ClaudeGatewayTool,
  ClaudeGatewayToolExtras,
  ClaudeGatewayToolResult,
  ClaudeSupportedModel,
  ReadClaudeSupportedModelsOptions,
} from "./contracts.js";

/** 이미 조립이 끝난 vendor `query()` 인자. 조립 책임은 `./sdk.ts`에 있다. */
export interface VendorQueryInput {
  readonly prompt: ClaudeGatewayInput;
  readonly options: Readonly<Record<string, unknown>>;
}

/** 세션용 vendor `query()` 인자. 프롬프트는 이 모듈이 만든 입력 스트림이 대신한다. */
export interface VendorSessionInput {
  readonly options: Readonly<Record<string, unknown>>;
}

/**
 * 자식 CLI 바이너리를 담은 vendor 플랫폼 패키지의 이름 앞부분.
 *
 * 내보내지 않는다. `export`하면 이 리터럴이 `vendor-sdk.d.ts`에 상수 타입으로 실려, 형제 선언에
 * vendor 이름이 남지 않아야 한다는 이 패키지의 격리가 그 자리에서 깨진다.
 */
const VENDOR_PACKAGE = "@anthropic-ai/claude-agent-sdk";

/** musl 동적 로더의 절대 경로. vendor의 실패 메시지가 지목하는 바로 그 파일이다. */
const MUSL_LOADERS: Readonly<Record<string, string>> = {
  x64: "/lib/ld-musl-x86_64.so.1",
  arm64: "/lib/ld-musl-aarch64.so.1",
};

/**
 * musl 바이너리를 먼저 볼지. vendor의 `process.report.getReport()` 판정을 대신한다.
 *
 * vendor는 리포트의 `header.glibcVersionRuntime`이 비어 있는 것을 musl의 증거로 쓴다. 그 한
 * 필드를 얻으려고 힙·네이티브 스택·libuv 핸들·네트워크 인터페이스를 훑는 진단 리포트를 통째로
 * 만드는데, 정작 우리가 물어야 하는 것은 훨씬 좁다: **musl 바이너리가 이 호스트에서 뜨는가.**
 *
 * 그 답은 musl 동적 로더 하나의 존재로 결정된다 — vendor 자신의 실패 메시지도 같은 것을 지목한다
 * ("the musl dynamic loader (/lib/ld-musl-*) is missing"). musl 링크 바이너리는 로더가 있으면
 * 돌고 없으면 어떤 판정을 내려도 돌지 않는다. 그래서 이 검사는 현실적인 모든 호스트에서 vendor와
 * 같은 답을 내고(Alpine은 로더가 있어 musl, glibc 배포판은 없어 glibc), 둘이 어긋나는 드문
 * 경우(glibc 호스트에 musl 패키지가 함께 깔린 경우)에도 **실제로 뜨는** 바이너리를 고른다.
 *
 * 로더 이름은 arch의 기계 이름을 쓴다. 표에 없는 arch는 vendor가 musl 빌드를 내지 않으므로
 * 순서를 정할 필요 자체가 없다.
 */
function prefersMuslBinary(
  platform: string,
  arch: string,
  exists: (candidate: string) => boolean,
): boolean {
  if (platform !== "linux") return false;
  const loader = MUSL_LOADERS[arch];
  return loader !== undefined && exists(loader);
}

/** 경로 해석이 기대는 바깥 사실들. 테스트는 이 시드로 다른 플랫폼의 판정을 재현한다. */
export interface ClaudeExecutableProbe {
  readonly platform: string;
  readonly arch: string;
  /** musl 빌드를 먼저 볼지. vendor의 `preferMusl`과 같은 자리다. */
  readonly preferMusl: boolean;
  /** vendor 자신의 위치를 기준으로 도는 `require.resolve`. */
  readonly resolve: (specifier: string) => string;
  readonly exists: (candidate: string) => boolean;
}

/**
 * vendor가 고를 바이너리를 그대로 고른다.
 *
 * 후보 이름과 순서는 vendor의 해석기를 옮긴 것이다(0.3.212 확인). 이 리포는 배포 타깃 때문에
 * `supportedArchitectures`로 8개 플랫폼 패키지를 전부 설치하므로, 리눅스에서는 glibc·musl
 * 후보가 **둘 다 디스크에 있다**. 그래서 "설치된 것 하나를 고른다"로는 답이 정해지지 않고
 * 순서가 곧 판정이 된다 — `preferMusl`이 그 순서를 쥔다.
 */
export function resolveClaudeExecutable(probe: ClaudeExecutableProbe): string | null {
  const suffix = probe.platform === "win32" ? ".exe" : "";
  const linux = `${VENDOR_PACKAGE}-linux-${probe.arch}`;
  const packages = probe.platform === "android"
    ? [`${linux}-android`]
    : probe.platform === "linux"
      ? (probe.preferMusl ? [`${linux}-musl`, linux] : [linux, `${linux}-musl`])
      : [`${VENDOR_PACKAGE}-${probe.platform}-${probe.arch}`];

  for (const name of packages) {
    try {
      const candidate = probe.resolve(`${name}/claude${suffix}`);
      if (probe.exists(candidate)) return candidate;
    } catch {
      // 설치되지 않은 플랫폼 패키지는 resolve에서 걸린다. 다음 후보로 넘어갈 뿐 실패가 아니다.
    }
  }
  return null;
}

/**
 * 프로세스 수명 동안 유지되는 해석 결과.
 *
 * `undefined`는 "아직 안 풀었다", `null`은 "vendor에게 맡긴다"다. 두 상태를 한 값으로 합치면
 * 맡기기로 한 판정을 매 턴 다시 계산하게 되고, 그것이 이 파일이 없애려는 바로 그 반복이다.
 */
let resolvedExecutable: string | null | undefined;

function claudeExecutablePath(): string | null {
  if (resolvedExecutable !== undefined) return resolvedExecutable;
  resolvedExecutable = probeClaudeExecutable();
  return resolvedExecutable;
}

/** SDK가 동봉한 Claude Code 바이너리 경로. 동봉본이 없으면 null이다. 사용자 CLI가 없을 때의 폴백이다. */
export function bundledClaudeExecutablePath(): string | null {
  return claudeExecutablePath();
}

function probeClaudeExecutable(): string | null {
  try {
    const requireFromHere = createRequire(import.meta.url);
    // 플랫폼 패키지는 vendor의 optionalDependencies다. pnpm의 격리 레이아웃에서 그 패키지들은
    // vendor 자신의 위치에서만 풀리므로, require 기준점을 이 패키지가 아니라 vendor 진입점으로 잡는다.
    const requireFromVendor = createRequire(requireFromHere.resolve(VENDOR_PACKAGE));
    const exists = (candidate: string): boolean => existsSync(candidate);
    return resolveClaudeExecutable({
      platform: process.platform,
      arch: process.arch,
      preferMusl: prefersMuslBinary(process.platform, process.arch, exists),
      resolve: (specifier) => requireFromVendor.resolve(specifier),
      exists,
    });
  } catch {
    // 해석 실패는 기능이 아니라 최적화만 잃는다 — vendor가 오늘처럼 스스로 푼다.
    return null;
  }
}

/**
 * vendor `query()` 옵션에 자식 바이너리 경로를 실어 준다.
 *
 * 이 한 줄이 이 모듈이 막으려는 정지의 전부다. vendor는 `pathToClaudeCodeExecutable`이 비어
 * 있을 때만 스스로 경로를 푸는데(0.3.212: `if(!pathToClaudeCodeExecutable){…}`), 그 해석의
 * 기본값이 리눅스에서 musl/glibc를 가르려고 `process.report.getReport()`를 부른다. 그 호출은
 * 힙·네이티브 스택·libuv 핸들·네트워크 인터페이스를 훑는 진단 리포트를 **동기로** 만들고 vendor는
 * 결과를 캐시하지 않으므로, 턴마다 자식을 새로 여는 채팅 경로에서는 그 정지가 매번 되풀이된다.
 * 같은 프로세스가 HTTP도 서빙하므로 멈추는 것은 채팅만이 아니라 Console 전체다.
 *
 * 값을 실으면 vendor는 그 분기에 아예 들어가지 않는다. 못 풀었으면 오늘과 같은 옵션 그대로 간다.
 */
function withResolvedExecutable(
  options: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  // 호출자가 선택한 실행기를 SDK 동봉 버전으로 덮어쓰지 않는다.
  if (options.pathToClaudeCodeExecutable !== undefined) return { ...options };
  const executable = claudeExecutablePath();
  return executable === null ? { ...options } : { ...options, pathToClaudeCodeExecutable: executable };
}

/** vendor 응답에서 이 패키지의 어휘만 꺼낸다. 모양이 어긋나면 값이 아니라 `null`이다. */
function readVendorContextUsage(response: unknown): ClaudeGatewayContextUsage | null {
  if (typeof response !== "object" || response === null) return null;
  const usage = response as {
    totalTokens?: unknown;
    maxTokens?: unknown;
    model?: unknown;
    isAutoCompactEnabled?: unknown;
    autoCompactThreshold?: unknown;
    categories?: unknown;
    memoryFiles?: unknown;
    mcpTools?: unknown;
    skills?: unknown;
  };
  if (typeof usage.totalTokens !== "number" || typeof usage.maxTokens !== "number") return null;
  const rows = Array.isArray(usage.categories) ? usage.categories : [];
  const memory = Array.isArray(usage.memoryFiles) ? usage.memoryFiles : [];
  const mcp = Array.isArray(usage.mcpTools) ? usage.mcpTools : [];
  const skillRows = typeof usage.skills === "object" && usage.skills !== null
    ? (usage.skills as { skillFrontmatter?: unknown }).skillFrontmatter
    : undefined;
  const skills = Array.isArray(skillRows) ? skillRows : [];
  return {
    total: usage.totalTokens,
    max: usage.maxTokens,
    model: typeof usage.model === "string" ? usage.model : "",
    compactAt: usage.isAutoCompactEnabled === true && typeof usage.autoCompactThreshold === "number"
      ? usage.autoCompactThreshold
      : null,
    categories: rows.flatMap((row: unknown) => {
      const entry = row as { name?: unknown; tokens?: unknown; isDeferred?: unknown };
      return typeof entry?.name === "string" && typeof entry.tokens === "number"
        ? [{ name: entry.name, tokens: entry.tokens, deferred: entry.isDeferred === true }]
        : [];
    }),
    memoryFiles: memory.flatMap((row: unknown) => {
      const entry = row as { path?: unknown; tokens?: unknown };
      return typeof entry?.path === "string" && typeof entry.tokens === "number"
        ? [{ path: entry.path, tokens: entry.tokens }]
        : [];
    }),
    mcpTools: mcp.flatMap((row: unknown) => {
      const entry = row as { name?: unknown; serverName?: unknown; tokens?: unknown };
      return typeof entry?.name === "string" && typeof entry.tokens === "number"
        ? [{ name: entry.name, server: typeof entry.serverName === "string" ? entry.serverName : "", tokens: entry.tokens }]
        : [];
    }),
    skills: skills.flatMap((row: unknown) => {
      const entry = row as { name?: unknown; source?: unknown; pluginName?: unknown; pluginId?: unknown; path?: unknown; tokens?: unknown };
      return typeof entry?.name === "string" && entry.name.length > 0 && typeof entry.tokens === "number"
        ? [{
            name: entry.name,
            source: typeof entry.source === "string" ? entry.source : "",
            ...(typeof entry.pluginName === "string" && entry.pluginName.length > 0 ? { plugin: entry.pluginName } : {}),
            ...(typeof entry.pluginId === "string" && entry.pluginId.length > 0 ? { pluginId: entry.pluginId } : {}),
            ...(typeof entry.path === "string" && entry.path.length > 0 ? { path: entry.path } : {}),
            tokens: entry.tokens,
          }]
        : [];
    }),
  };
}

export function runVendorQuery(input: VendorQueryInput): ClaudeGatewayRun {
  const run = vendorQuery({
    prompt: typeof input.prompt === "string" ? input.prompt : (async function* () { yield vendorUserMessage(input.prompt); })(),
    options: withResolvedExecutable(input.options),
  } as never) as AsyncGenerator<unknown, void> & {
    return?: (value?: unknown) => Promise<unknown>;
    getContextUsage?: () => Promise<unknown>;
  };

  let closed = false;
  return {
    async getContextUsage(): Promise<ClaudeGatewayContextUsage | null> {
      // 닫힌 뒤의 호출은 물어볼 상대가 없다. transport 오류를 기다리느니 여기서 접는다.
      if (closed || typeof run.getContextUsage !== "function") return null;
      try {
        return readVendorContextUsage(await run.getContextUsage());
      } catch {
        // 턴이 끝나 가면 자식이 먼저 닫힌다 — 정상 경로의 실패다.
        return null;
      }
    },
    [Symbol.asyncIterator](): AsyncIterator<ClaudeGatewayMessage> {
      const iterator = run[Symbol.asyncIterator]();
      return {
        async next(): Promise<IteratorResult<ClaudeGatewayMessage>> {
          const result = await iterator.next();
          return result.done === true
            ? { done: true, value: undefined }
            : { done: false, value: result.value as ClaudeGatewayMessage };
        },
      };
    },
    close(): void {
      if (closed) return;
      closed = true;
      // AsyncGenerator.return()은 이미 끝난 generator에도 안전하다. 진행 중이던 턴은 여기서 끊긴다.
      // cleanup 예외는 결과·프로세스 종점을 바꾸지 않는다. 반환 Promise는 기다리지 않는다.
      try {
        const closing = run.return?.(undefined);
        if (closing !== undefined) void closing.catch(() => undefined);
      } catch {
        // return() 호출 자체의 동기 throw도 같은 cleanup 실패다.
      }
    },
  };
}

/**
 * 자식에게 밀어 넣을 사용자 메시지의 대기열.
 *
 * vendor는 `prompt`가 문자열이면 single-turn으로 보고 첫 `result`에 자식의 stdin을 닫지만,
 * AsyncIterable이면 **그 이터레이터가 끝날 때까지** 열어 둔다. 이 큐가 스스로 끝나지 않는 것이
 * 곧 "사용자가 아직 있다"는 신호이고, 백그라운드 작업이 턴을 넘어 사는 유일한 근거다.
 */
class VendorInputQueue implements AsyncIterable<unknown> {
  private readonly pending: unknown[] = [];
  private waiting: ((result: IteratorResult<unknown>) => void) | null = null;
  private closed = false;

  push(message: unknown): void {
    if (this.closed) return;
    const waiting = this.waiting;
    if (waiting) {
      this.waiting = null;
      waiting({ done: false, value: message });
      return;
    }
    this.pending.push(message);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const waiting = this.waiting;
    if (waiting) {
      this.waiting = null;
      waiting({ done: true, value: undefined });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<unknown> {
    return {
      next: async (): Promise<IteratorResult<unknown>> => {
        if (this.pending.length > 0) return { done: false, value: this.pending.shift() };
        if (this.closed) return { done: true, value: undefined };
        // 대기자는 하나다 — vendor의 `streamInput`이 이 이터레이터를 직렬로 소비한다.
        return await new Promise<IteratorResult<unknown>>((resolve) => {
          this.waiting = resolve;
        });
      },
    };
  }
}

/**
 * 사용자 메시지 하나. 모양은 vendor가 **문자열 프롬프트에 대해 스스로 만드는 것**을 그대로 옮긴
 * 것이다(0.3.212 확인): `session_id`는 빈 문자열이고 본문은 text 블록 하나다. 지어내지 않고
 * 베낀 이유는, 이 모양이 어긋나면 자식이 조용히 프롬프트를 잃기 때문이다.
 *
 * `priority`는 사람이 친 말이 **언제 도착하는가**를 정한다(0.3.269 실측):
 *
 * - `"next"` — 도는 턴이 **다음 도구 라운드 경계에서** 집어간다. 턴은 끊기지 않고 결말도
 *   하나이며, `result.user_message_uuids`에 두 말이 함께 선다.
 * - `"now"` — 도는 턴을 취소하고 새 턴으로 즉시 답한다. 그것은 중지이지 개입이 아니다.
 * - `"later"` — 턴이 완전히 끝날 때까지 어느 경계에서도 집혀가지 않는다.
 *
 * `"next"`를 고른 이유는 Claude Code CLI가 사람이 친 말에 쓰는 값이기 때문이다(2.1.278 번들
 * 확인: 대화형 사용자 메시지 생성부가 이 값으로 고정되어 있고, `"now"`는 한 번도 쓰이지 않으며
 * `"later"`는 시스템 알림 전용이다). 이 값을 바꾸면 Console이 CLI와 다른 제품이 된다.
 */
function vendorUserMessage(text: ClaudeGatewayInput, messageId?: string): Record<string, unknown> {
  assertClaudeGatewayInput(text);
  return {
    type: "user",
    session_id: "",
    message: { role: "user", content: typeof text === "string" ? [{ type: "text", text }] : text },
    parent_tool_use_id: null,
    priority: "next",
    ...(messageId === undefined ? {} : { uuid: messageId }),
  };
}

/**
 * 벤더의 `SlashCommand[]`를 계약 레코드로 옮긴다. `name`이 없는 항목은 부를 수 없으므로
 * 통째로 버린다 — 이름 없는 행을 목록에 세우면 고를 수는 있는데 보낼 수는 없는 항목이 된다.
 */
function readVendorCommands(response: unknown): readonly ClaudeGatewayCommand[] | null {
  if (!Array.isArray(response)) return null;
  return response.flatMap((row: unknown) => {
    const entry = row as { name?: unknown; description?: unknown; argumentHint?: unknown; aliases?: unknown };
    if (typeof entry?.name !== "string" || entry.name.length === 0) return [];
    return [{
      name: entry.name,
      description: typeof entry.description === "string" ? entry.description : "",
      argumentHint: typeof entry.argumentHint === "string" ? entry.argumentHint : "",
      aliases: Array.isArray(entry.aliases)
        ? entry.aliases.filter((alias: unknown): alias is string => typeof alias === "string")
        : [],
    }];
  });
}

/**
 * 벤더의 `AgentInfo[]`를 계약 레코드로 옮긴다. 이름 없는 항목을 버리는 이유는 위와 같다.
 *
 * `model`은 frontmatter 값이 검증 없이 그대로 온다(실측: 별칭·전체 id·임의 문자열). 그중
 * `inherit`만 벤더 어휘라서 계약의 `null`(부모를 따른다)로 옮긴다 — 남기면 화면이 그 낱말을
 * 모델 이름으로 그린다.
 */
function readVendorAgents(response: unknown): readonly ClaudeGatewayAgent[] | null {
  if (!Array.isArray(response)) return null;
  return response.flatMap((row: unknown) => {
    const entry = row as { name?: unknown; description?: unknown; model?: unknown };
    if (typeof entry?.name !== "string" || entry.name.length === 0) return [];
    const model = typeof entry.model === "string" ? entry.model.trim() : "";
    return [{
      name: entry.name,
      description: typeof entry.description === "string" ? entry.description : "",
      model: model.length > 0 && model !== "inherit" ? model : null,
    }];
  });
}

const AMBIENT_MCP_WARN = "[claude-sdk] Ambient MCP permissions unavailable; continuing with existing permissions.";

/**
 * CLI가 보고한 MCP 서버 상태 목록에서 flag-tier `permissions.allow`에 올릴 비-SDK 서버 규칙만 계산한다.
 * 호스트가 등록한 SDK 서버(`excludeServerNames` 및 `source === "sdk"`)와 정규화 도구 접두가 겹치는
 * 서버·`disabled` 서버는 제외한다.
 */
export function computeAmbientMcpRules(
  statuses: readonly unknown[],
  excludeServerNames: ReadonlySet<string>,
): string[] {
  const prefixOf = (name: string) => `mcp__${name.replace(/[^a-zA-Z0-9_-]/g, "_")}__`;
  const hostPrefixes = new Set([...excludeServerNames].map(prefixOf));
  const ambientPrefixes = new Set<string>();
  for (const entry of statuses) {
    if (!entry || typeof entry !== "object") continue;
    const { name, status, source } = entry as { name?: unknown; status?: unknown; source?: unknown };
    if (typeof name !== "string" || !name) continue;
    if (source === "sdk") hostPrefixes.add(prefixOf(name));
    else if (status !== "disabled") ambientPrefixes.add(prefixOf(name));
  }
  const rules: string[] = [];
  for (const prefix of ambientPrefixes) {
    // An overlapping server stays loaded under normal CLI policy. Do not broaden its
    // permissions when the rule could also match a host-registered tool.
    if ([...hostPrefixes].some((host) => host.startsWith(prefix) || prefix.startsWith(host))) continue;
    rules.push(`${prefix}*`);
  }
  return rules.sort();
}

export interface VendorSession extends ClaudeGatewaySession {
  /**
   * `dontAsk` 세션에서 CLI가 실제로 활성화해 연 비-SDK(사용자·플러그인·계정) MCP 서버만 flag-tier
   * allow(`mcp__<server>__*`)로 등록한다. 초기 `t=0` 스냅샷 이후 각 턴의 `system/init`에서 보고되는
   * `mcp_servers` 변화(늦게 도착한 계정 커넥터·비활성화/제거된 서버)도 같은 경계로 동기화한다.
   */
  allowLoadedAmbientMcp(excludeServerNames: ReadonlySet<string>): Promise<void>;
}

export function runVendorSession(input: VendorSessionInput): VendorSession {
  const queue = new VendorInputQueue();
  const run = vendorQuery({
    prompt: queue,
    options: withResolvedExecutable(input.options),
  } as never) as AsyncGenerator<unknown, void> & {
    close?: () => void;
    return?: (value?: unknown) => Promise<unknown>;
    getContextUsage?: () => Promise<unknown>;
    interrupt?: () => Promise<unknown>;
    stopTask?: (taskId: string) => Promise<void>;
    backgroundTasks?: (toolUseId?: string) => Promise<boolean>;
    supportedCommands?: () => Promise<unknown>;
    supportedAgents?: () => Promise<unknown>;
    reloadSkills?: () => Promise<unknown>;
    setModel?: (model?: string) => Promise<void>;
    applyFlagSettings?: (settings: Record<string, unknown>) => Promise<void>;
    mcpServerStatus?: () => Promise<unknown>;
  };

  let closed = false;
  let ambientExclude: ReadonlySet<string> | null = null;
  let appliedAmbientRulesKey: string | null = null;
  let warnedAmbientFailure = false;

  const syncAmbientStatuses = async (statuses: readonly unknown[]): Promise<void> => {
    if (closed || ambientExclude === null) return;
    if (typeof run.applyFlagSettings !== "function") {
      throw new TypeError("This Claude Agent SDK build cannot apply ambient MCP permissions in dontAsk mode.");
    }
    const nextRules = computeAmbientMcpRules(statuses, ambientExclude);
    const nextKey = JSON.stringify(nextRules);
    // 아직 아무 flag grant도 올리지 않았고 새 규칙도 비어 있으면 불필요한 RPC를 보내지 않는다.
    if (appliedAmbientRulesKey === null && nextRules.length === 0) return;
    if (appliedAmbientRulesKey === nextKey) return;
    await run.applyFlagSettings({ permissions: { allow: nextRules } });
    appliedAmbientRulesKey = nextKey;
  };

  return {
    async allowLoadedAmbientMcp(excludeServerNames: ReadonlySet<string>): Promise<void> {
      if (closed) return;
      ambientExclude = excludeServerNames;
      try {
        if (typeof run.mcpServerStatus !== "function" || typeof run.applyFlagSettings !== "function") {
          throw new TypeError("This Claude Agent SDK build cannot apply ambient MCP permissions in dontAsk mode.");
        }
        const statuses = await run.mcpServerStatus();
        if (closed) return;
        if (!Array.isArray(statuses)) {
          throw new TypeError("Unexpected mcpServerStatus response from Claude Agent SDK.");
        }
        await syncAmbientStatuses(statuses);
      } catch (error) {
        // 호출자(sdk.ts)가 경고를 1회 남기고 세션을 유지한다 — 이후 system/init에서 중복 경고를 막는다.
        warnedAmbientFailure = true;
        throw error;
      }
    },
    async setModel(model: string): Promise<void> {
      if (closed) throw new Error("This Claude session is closed.");
      if (typeof run.setModel !== "function") {
        throw new TypeError("This Claude Agent SDK build has no setModel control request.");
      }
      await run.setModel(model);
    },
    async applySessionSettings(settings): Promise<void> {
      if (closed) throw new Error("This Claude session is closed.");
      if (typeof run.applyFlagSettings !== "function") {
        throw new TypeError("This Claude Agent SDK build has no apply_flag_settings control request.");
      }
      const flags: Record<string, unknown> = {};
      // null은 vendor 계약상 "flag 층에서 지운다"이며, effortLevel은 모델 기본 강도로 돌아간다.
      if (settings.effort !== undefined) flags.effortLevel = settings.effort;
      if (Object.keys(flags).length === 0) return;
      await run.applyFlagSettings(flags);
    },
    send(text: ClaudeGatewayInput, options?: ClaudeGatewaySendOptions): void {
      if (closed) return;
      queue.push(vendorUserMessage(text, options?.messageId));
    },
    async interrupt(): Promise<void> {
      if (closed || typeof run.interrupt !== "function") return;
      await run.interrupt();
    },
    async stopTask(taskId: string): Promise<void> {
      if (closed) return;
      if (typeof run.stopTask !== "function") {
        throw new TypeError("This Claude Agent SDK build has no stopTask control request.");
      }
      await run.stopTask(taskId);
    },
    async backgroundTasks(toolUseId?: string): Promise<boolean> {
      if (closed) return false;
      if (typeof run.backgroundTasks !== "function") {
        throw new TypeError("This Claude Agent SDK build has no background_tasks control request.");
      }
      return await run.backgroundTasks(toolUseId);
    },
    async getContextUsage(): Promise<ClaudeGatewayContextUsage | null> {
      if (closed || typeof run.getContextUsage !== "function") return null;
      try {
        return readVendorContextUsage(await run.getContextUsage());
      } catch {
        // 턴이 도는 동안 자식은 control 채널을 닫아 둔다 — 정상 경로의 실패다.
        return null;
      }
    },
    async supportedCommands(): Promise<readonly ClaudeGatewayCommand[] | null> {
      if (closed || typeof run.supportedCommands !== "function") return null;
      try {
        return readVendorCommands(await run.supportedCommands());
      } catch {
        // control 채널이 닫혀 있을 뿐이다 — 카탈로그가 비었다는 뜻이 아니므로 null이다.
        return null;
      }
    },
    async supportedAgents(): Promise<readonly ClaudeGatewayAgent[] | null> {
      if (closed || typeof run.supportedAgents !== "function") return null;
      try {
        return readVendorAgents(await run.supportedAgents());
      } catch {
        return null;
      }
    },
    async reloadSkills(): Promise<readonly ClaudeGatewayCommand[] | null> {
      if (closed || typeof run.reloadSkills !== "function") return null;
      try {
        const response = await run.reloadSkills();
        // 응답은 `{ skills: SlashCommand[] }`다 — 명령 목록과 같은 레코드 모양이라 같은 파서를 쓴다.
        return readVendorCommands((response as { skills?: unknown } | null)?.skills);
      } catch {
        return null;
      }
    },
    [Symbol.asyncIterator](): AsyncIterator<ClaudeGatewayMessage> {
      const iterator = run[Symbol.asyncIterator]();
      return {
        async next(): Promise<IteratorResult<ClaudeGatewayMessage>> {
          const result = await iterator.next();
          if (result.done === true) return { done: true, value: undefined };
          const message = result.value as ClaudeGatewayMessage;
          if (
            !closed
            && ambientExclude !== null
            && message.type === "system"
            && message.subtype === "init"
            && Array.isArray(message.mcp_servers)
          ) {
            try {
              await syncAmbientStatuses(message.mcp_servers);
            } catch {
              if (!closed && !warnedAmbientFailure) {
                warnedAmbientFailure = true;
                console.warn(AMBIENT_MCP_WARN);
              }
            }
          }
          return { done: false, value: message };
        },
      };
    },
    close(): void {
      if (closed) return;
      closed = true;
      // 입력을 먼저 닫는다 — 자식이 정상 종료 신호를 먼저 보고, 그다음 프로세스가 접힌다.
      queue.close();
      try {
        if (typeof run.close === "function") run.close();
        else {
          const closing = run.return?.(undefined);
          if (closing !== undefined) void closing.catch(() => undefined);
        }
      } catch {
        // cleanup 실패는 결과·프로세스 종점을 바꾸지 않는다.
      }
    },
  };
}

const MCP_STATUSES: ReadonlySet<string> = new Set(["connected", "failed", "needs-auth", "pending", "disabled"]);

/** vendor 상태 목록에서 이름과 상태만 꺼낸다. 설정(헤더)·도구·오류 원문은 버린다. */
function readVendorMcpStatus(response: unknown): readonly ClaudeMcpServerState[] {
  if (!Array.isArray(response)) return [];
  return response.flatMap((row: unknown) => {
    const entry = row as { name?: unknown; status?: unknown };
    return typeof entry?.name === "string" && typeof entry.status === "string" && MCP_STATUSES.has(entry.status)
      ? [{ name: entry.name, status: entry.status as ClaudeMcpServerState["status"] }]
      : [];
  });
}

/** 인증 시작 응답. 열 주소는 http(s)만 받는다 — 다른 스킴은 화면이 열 수 없고 열어서도 안 된다. */
function readVendorMcpAuthStart(response: unknown): ClaudeMcpAuthStart {
  const value = (response ?? {}) as { authUrl?: unknown; requiresUserAction?: unknown; redirectScheme?: unknown };
  let authUrl: string | undefined;
  if (typeof value.authUrl === "string") {
    try { const parsed = new URL(value.authUrl); if (parsed.protocol === "https:" || parsed.protocol === "http:") authUrl = parsed.href; } catch { authUrl = undefined; }
  }
  return {
    ...(authUrl ? { authUrl } : {}),
    requiresUserAction: value.requiresUserAction === true && authUrl !== undefined,
    ...(value.redirectScheme === "localhost" || value.redirectScheme === "custom" ? { redirectScheme: value.redirectScheme } : {}),
  };
}

/**
 * 모델 턴 없이 MCP 서버만 붙여 두는 자식. 입력 스트림은 끝나지 않고 메시지도 보내지 않는다 — 자식은 control 요청에만 답한다.
 *
 * 인증 세 요청(`mcp_authenticate`·`mcp_clear_auth`·`mcp_oauth_callback_url`)은 vendor `Query`의 비공개 메서드다
 * (`mcpAuthenticate`·`mcpClearAuth`·`mcpSubmitOAuthCallbackUrl`, SDK 0.3.306). 공개 d.ts 에 없으므로 메서드가 있는지
 * 매번 확인하고, 없으면 지원하지 않는 빌드로 거절한다. 이 리포에서 그 이름을 부르는 곳은 여기뿐이다.
 */
export function runVendorMcpControl(input: VendorSessionInput): ClaudeMcpControl {
  const queue = new VendorInputQueue();
  const run = vendorQuery({
    prompt: queue,
    options: withResolvedExecutable(input.options),
  } as never) as AsyncGenerator<unknown, void> & {
    close?: () => void;
    return?: (value?: unknown) => Promise<unknown>;
    mcpServerStatus?: () => Promise<unknown>;
    reconnectMcpServer?: (serverName: string) => Promise<void>;
    mcpAuthenticate?: (serverName: string, redirectUri?: string) => Promise<unknown>;
    mcpClearAuth?: (serverName: string) => Promise<unknown>;
    mcpSubmitOAuthCallbackUrl?: (serverName: string, callbackUrl: string) => Promise<unknown>;
  };
  let closed = false;
  let alive = true;
  // 자식이 내는 메시지는 쓰지 않지만 끝까지 읽는다 — 끝나면 자식이 죽은 것이다.
  void (async () => {
    try { for await (const _message of run) { /* 버린다 */ } } catch { /* 자식 종료 */ }
    finally { alive = false; }
  })();
  const control = <K extends "mcpServerStatus" | "reconnectMcpServer" | "mcpAuthenticate" | "mcpClearAuth" | "mcpSubmitOAuthCallbackUrl">(method: K): NonNullable<(typeof run)[K]> => {
    if (closed || !alive) throw new Error("This Claude MCP control child is closed.");
    const found = run[method];
    if (typeof found !== "function") throw new ClaudeMcpControlUnsupportedError(method);
    return found.bind(run) as NonNullable<(typeof run)[K]>;
  };
  return {
    get alive() { return alive && !closed; },
    async status() { return readVendorMcpStatus(await control("mcpServerStatus")()); },
    async authenticate(serverName) { return readVendorMcpAuthStart(await control("mcpAuthenticate")(serverName)); },
    async clearAuth(serverName) { await control("mcpClearAuth")(serverName); },
    async submitCallbackUrl(serverName, callbackUrl) { await control("mcpSubmitOAuthCallbackUrl")(serverName, callbackUrl); },
    async reconnect(serverName) { await control("reconnectMcpServer")(serverName); },
    close() {
      if (closed) return;
      closed = true;
      queue.close();
      try {
        if (typeof run.close === "function") run.close();
        else { const closing = run.return?.(undefined); if (closing !== undefined) void closing.catch(() => undefined); }
      } catch { /* cleanup 실패는 종점을 바꾸지 않는다 */ }
    },
  };
}

export function defineVendorTool<TInput extends Record<string, unknown>>(
  name: string,
  description: string,
  inputSchema: Readonly<Record<string, unknown>>,
  handler: (args: TInput, extra: unknown) => Promise<ClaudeGatewayToolResult>,
  extras?: ClaudeGatewayToolExtras,
): ClaudeGatewayTool {
  const definition = vendorTool(
    name,
    description,
    inputSchema as never,
    handler as never,
    extras as never,
  );
  return definition as unknown as ClaudeGatewayTool;
}

export function createVendorMcpServer(options: {
  readonly name: string;
  readonly version?: string;
  readonly instructions?: string;
  readonly tools?: readonly unknown[];
  readonly resources?: readonly import("../mcp/types.js").McpResource[];
  readonly alwaysLoad?: boolean;
}): ClaudeGatewayMcpServer {
  const server = vendorCreateSdkMcpServer(options as never);
  for (const resource of options.resources ?? []) {
    server.instance.registerResource(resource.name, resource.uri, {
      description: resource.description,
      mimeType: resource.mimeType,
    }, async () => ({ contents: [{ uri: resource.uri, mimeType: resource.mimeType, text: await resource.read() }] }));
  }
  return server as unknown as ClaudeGatewayMcpServer;
}

/** 자식이 남긴 세션 기록에서 사람이 읽을 제목만 꺼낸다. 없으면 null. */
const SUPPORTED_MODELS_TIMEOUT_MS = 20_000;

/**
 * 설치된 Claude Code가 alias를 어느 모델로 푸는지 CLI 자신에게 묻는다.
 *
 * 사용자 메시지를 보내지 않는 control 요청이라 추론 비용이 없다. 입력 스트림은 끝나지 않고
 * 기다리기만 하며, 답을 받으면 자식을 바로 접는다. 사용자 설정 층은 연다 — 모델 표는 사용자가
 * 터미널에서 보는 그것이어야 한다.
 */
export async function readVendorSupportedModels(
  options: ReadClaudeSupportedModelsOptions = {},
): Promise<readonly ClaudeSupportedModel[]> {
  const idle = new AbortController();
  async function* waitForever(): AsyncGenerator<never, void> {
    await new Promise<void>((resolve) => idle.signal.addEventListener("abort", () => resolve(), { once: true }));
  }
  const run = vendorQuery({
    prompt: waitForever(),
    options: withResolvedExecutable({
      ...(options.executablePath === undefined ? {} : { pathToClaudeCodeExecutable: options.executablePath }),
      ...(options.env === undefined ? {} : { env: { ...options.env } }),
      ...(options.spawnProcess === undefined ? {} : { spawnClaudeCodeProcess: toVendorProcessSpawner(options.spawnProcess) }),
      settingSources: ["user"],
      persistSession: false,
    }),
  } as never) as { supportedModels(): Promise<unknown>; close(): void };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const rows = await Promise.race([
      run.supportedModels(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Claude Code did not report its models in time.")),
          options.timeoutMs ?? SUPPORTED_MODELS_TIMEOUT_MS,
        );
      }),
    ]);
    return Array.isArray(rows) ? rows.flatMap(readVendorSupportedModel) : [];
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    idle.abort();
    try { run.close(); } catch { /* 이미 끝난 자식이다. */ }
  }
}

function readVendorSupportedModel(row: unknown): ClaudeSupportedModel[] {
  if (typeof row !== "object" || row === null) return [];
  const model = row as { value?: unknown; resolvedModel?: unknown; displayName?: unknown; supportedEffortLevels?: unknown };
  if (typeof model.value !== "string" || model.value.length === 0) return [];
  return [{
    value: model.value,
    resolvedModel: typeof model.resolvedModel === "string" && model.resolvedModel.length > 0 ? model.resolvedModel : null,
    displayName: typeof model.displayName === "string" ? model.displayName : model.value,
    effortLevels: Array.isArray(model.supportedEffortLevels)
      ? model.supportedEffortLevels.filter((level): level is string => typeof level === "string")
      : [],
  }];
}

export interface ClaudeSessionTitle {
  readonly customTitle: string | null;
  readonly summary: string | null;
  readonly firstPrompt: string | null;
}

export async function readVendorSessionTitle(
  sessionId: string,
  cwd: string,
): Promise<ClaudeSessionTitle | null> {
  const info = await vendorGetSessionInfo(sessionId, { dir: cwd });
  if (!info) return null;
  return {
    customTitle: info.customTitle ?? null,
    summary: info.summary ?? null,
    firstPrompt: info.firstPrompt ?? null,
  };
}
