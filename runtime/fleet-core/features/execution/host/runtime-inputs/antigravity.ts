import type { RuntimeMcpEndpoint } from "@fleet-console/agent-runtime/canonical";
import type { ClaudeGatewayExternalMcpServer, ClaudeGatewayServedMcpServer } from "@fleet-console/agent-runtime/claude";
import type { McpHttpTransport } from "@fleet-console/agent-runtime/mcp";

import type { AgentToolGroup } from "../../shared/agent.js";
import { serveToolGroups } from "../admiral-mcp.js";

/**
 * Claude 세션에 넘기던 정책 결과 그대로. 무엇을 싣는지는 여기서 정하지 않는다 — 기존 Claude 정책 코드가 정한 값을 받아
 * agy(Antigravity CLI)가 받는 형식으로만 바꾼다.
 */
export interface ClaudeSessionInputs {
  /** 이미 HTTP 로 내준 Fleet MCP 서버(Chat 세션의 `resolveFleetMcpServers` 결과). agy 세션이면 발급 때 `inputSchema: "antigravity"`. */
  readonly servedMcpServers?: readonly ClaudeGatewayServedMcpServer[];
  /** 프로세스 안 서버로 싣던 도구 묶음(AgentHost `tools.custom`, Browser·Computer Use 연결의 `tools`). */
  readonly embeddedToolGroups?: readonly AgentToolGroup[];
  /** 외부 MCP 선언(AgentHost `workspace.mcpServers`). 값의 `${VAR}`는 `env`로 채운다. */
  readonly externalMcpServers?: Readonly<Record<string, ClaudeGatewayExternalMcpServer>>;
  /**
   * `${VAR}`에 채울 값 — `workspace.env` 또는 Fleet 플러그인 키(`pluginEnv`). agy 세션 프로세스 환경에도 얹힌다.
   * 플러그인은 여기로 넘기지 않는다 — Fleet 플러그인을 포함해 각 CLI 가 자기 홈(`~/.claude`·`~/.gemini`)에서 직접 싣는다.
   */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * Fleet 플러그인 키 서버(`<플러그인>_<서버>`) — agy 홈판에서 뺀 서버를 세션마다 `env` 로 `${VAR}` 를 채워 ACP 로 싣는다.
   * 키 값이 `session/new` 에 실려 agy 대화 기록에 남는 것은 사람이 받아들인 대가다. Claude 경로에는 이 필드가 없다.
   */
  readonly pluginMcpServers?: Readonly<Record<string, ClaudeGatewayExternalMcpServer>>;
  readonly additionalDirectories?: readonly string[];
}

export interface AntigravityInputDeps {
  /** Console 공유 MCP transport(`mcpHttp.transport`). 프로세스 안 도구 묶음을 여기 HTTP 로 건다. */
  readonly transport: McpHttpTransport;
  /** served 토큰을 낼 세션 라벨·cwd — 기존 served 세션 규칙 그대로다. */
  readonly label: string;
  readonly cwd: string;
  /** 세션 수명. 걸리면 진행 중 도구 호출을 끊는다. */
  readonly signal?: AbortSignal;
  /** 세션 기반 환경(Fleet 내부 변수를 걷은 것). 키가 없는 `${VAR}`를 채울 두 번째 자리다. */
  readonly env?: NodeJS.ProcessEnv;
  readonly onFailure?: (kind: string, error: unknown) => void;
}

export interface AntigravityRuntimeInputs {
  readonly mcp: RuntimeMcpEndpoint[];
  readonly additionalRoots: string[];
  /** HTTP 로 내준 도구 묶음의 토큰·서버를 거둔다. 세션을 닫은 뒤 부른다. 여러 번 불러도 된다. */
  dispose(): Promise<void>;
}

const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]{0,127})(?::-([^}]*))?\}/g;

/**
 * Claude 세션이 받는 MCP·추가 폴더를 agy 세션 입력(`mcp`·`additionalRoots`)으로 바꾼다.
 *
 * - Fleet 소유 서버도 다른 MCP 처럼 그대로 넘긴다 — 큰 도구 목록은 agy(1.5.27+)가 스스로 지연 로딩한다(`call_mcp_tool`).
 *   served MCP 는 이미 HTTP 다 — 이름·주소·헤더를 그대로 옮긴다. 프로세스 안 도구 묶음은 agy 가 받지 못하므로 기존 served
 *   경로로 세션 토큰을 내 HTTP 로 제공한다(`serveToolGroups`, agy 스키마·호출별 단절 취소). 이름이 겹치면 먼저 실은 Fleet 서버가 남는다.
 * - 외부 MCP(`externalMcpServers`)는 원본 pass-through 경로 그대로 옮기고 `${VAR}`를 채운다(agy 는 펼치지 않는다).
 *   sse·ws·`headersHelper`는 agy 에 대응이 없어 싣지 않고 남긴다(#2714 와 같은 처리).
 * - 플러그인은 agy 가 자기 홈(`~/.gemini`)에서 직접 싣는다. 예외는 키 서버(`pluginMcpServers`) 하나다 — agy 는 홈 플러그인의
 *   `${VAR}` 를 펼치지 못하므로 Fleet 이 그 서버를 뺀 판을 agy 홈에 깔고, 여기서 키를 채워 `<플러그인>_<서버>` 이름으로 싣는다.
 *   홈판에 그 서버가 없으므로 같은 서버가 두 번 실리지 않는다.
 */
export async function buildAntigravityRuntimeInputs(request: ClaudeSessionInputs, deps: AntigravityInputDeps): Promise<AntigravityRuntimeInputs> {
  const inputs = request;
  const releases: (() => Promise<void>)[] = [];
  let disposing: Promise<void> | null = null;
  const dispose = () => disposing ??= Promise.allSettled(releases.splice(0).reverse().map((release) => release())).then(() => undefined);
  try {
    const mcp: RuntimeMcpEndpoint[] = [];
    const taken = new Set<string>();
    const push = (endpoint: RuntimeMcpEndpoint) => {
      if (taken.has(endpoint.name)) { warn(`MCP server "${endpoint.name}" skipped: name already loaded`); return; }
      taken.add(endpoint.name);
      mcp.push(endpoint);
    };
    for (const server of inputs.servedMcpServers ?? []) {
      push({ name: server.name, transport: "http", url: server.url, ...(server.headers?.length ? { headers: Object.fromEntries(server.headers.map(({ name, value }) => [name, value])) } : {}) });
    }
    if (inputs.embeddedToolGroups?.length) {
      const served = await serveToolGroups({
        transport: deps.transport, groups: inputs.embeddedToolGroups, label: deps.label, cwd: deps.cwd, inputSchema: "antigravity", abortOnCallDisconnect: true,
        ...(deps.signal ? { signal: deps.signal } : {}), ...(deps.onFailure ? { onFailure: deps.onFailure } : {}),
      });
      releases.push(served.dispose);
      for (const server of served.servers) push({ name: server.name, transport: "http", url: server.url, headers: { ...server.headers } });
    }
    const env = inputs.env ?? {};
    const baseEnv = deps.env ?? process.env;
    for (const [name, config] of Object.entries(inputs.externalMcpServers ?? {})) {
      const endpoint = externalEndpoint(name, config, env, baseEnv);
      if (endpoint) push(endpoint);
    }
    for (const [name, config] of Object.entries(inputs.pluginMcpServers ?? {})) {
      const endpoint = externalEndpoint(name, config, env, baseEnv);
      if (endpoint) push(endpoint);
    }
    const additionalRoots = [...new Set(inputs.additionalDirectories ?? [])];
    return { mcp, additionalRoots, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

function externalEndpoint(name: string, config: ClaudeGatewayExternalMcpServer, keys: Readonly<Record<string, string>>, base: NodeJS.ProcessEnv): RuntimeMcpEndpoint | null {
  const fill = (text: string) => text.replace(PLACEHOLDER, (match, key: string, fallback: string | undefined) => keys[key] ?? base[key] ?? fallback ?? match);
  const map = (record: Readonly<Record<string, string>> | undefined) => record ? Object.fromEntries(Object.entries(record).map(([key, value]) => [key, fill(value)])) : undefined;
  if (config.type === "stdio") {
    const childEnv = map(config.env);
    return { name, transport: "stdio", command: fill(config.command), ...(config.args?.length ? { args: config.args.map(fill) } : {}), ...(childEnv ? { env: childEnv } : {}) };
  }
  if (config.type !== "http") { warn(`MCP server "${name}" skipped: agy has no ${config.type} transport`); return null; }
  if (config.headersHelper) { warn(`MCP server "${name}" skipped: its headersHelper can't be carried to agy`); return null; }
  const headers = map(config.headers);
  return { name, transport: "http", url: fill(config.url), ...(headers ? { headers } : {}) };
}

function warn(line: string): void {
  console.warn(`[antigravity-inputs] ${line}`);
}
