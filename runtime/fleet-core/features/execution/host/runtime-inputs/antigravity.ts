import { isolatedAgentEnv } from "@fleet-console/agent-runtime";
import type { RuntimeMcpEndpoint } from "@fleet-console/agent-runtime/canonical";
import type { ClaudeExternalMcpServer, ClaudeServedMcpServer } from "@fleet-console/agent-runtime/claude";
import type { McpHttpTransport } from "@fleet-console/agent-runtime/mcp";
import type { AgentToolGroup } from "../../shared/agent.js";
import { serveToolGroups } from "../admiral-mcp.js";

/**
 * Claude 세션에 넘기던 정책 결과 그대로. 무엇을 싣는지는 여기서 정하지 않는다 — 기존 Claude 정책 코드가 정한 값을 받아
 * agy(Antigravity CLI)가 받는 형식으로만 바꾼다.
 */
export interface ClaudeSessionInputs {
  /** 이미 HTTP 로 내준 Fleet MCP 서버(Chat 세션의 `resolveFleetMcpServers` 결과). agy 세션이면 발급 때 `inputSchema: "antigravity"`. */
  readonly servedMcpServers?: readonly ClaudeServedMcpServer[];
  /** 프로세스 안 서버로 싣던 도구 묶음(AgentHost `tools.custom`, Browser·Computer Use 연결의 `tools`). */
  readonly embeddedToolGroups?: readonly AgentToolGroup[];
  /** 이미 조립된 세션 MCP 엔드포인트(로컬 중계 HTTP·전개 완료 플러그인 MCP). `${VAR}` 재전개를 거치지 않는다. */
  readonly preparedMcpEndpoints?: readonly RuntimeMcpEndpoint[];
  /** 외부 MCP 선언(AgentHost `workspace.mcpServers`). 값의 `${VAR}`는 `env`로 채운다. */
  readonly externalMcpServers?: Readonly<Record<string, ClaudeExternalMcpServer>>;
  /** `${VAR}`에 채울 값 — `workspace.env` 또는 `pluginEnv`. */
  readonly env?: Readonly<Record<string, string>>;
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
  /** 자식의 기반 환경(Fleet 내부 변수를 걷은 것). 키가 없는 `${VAR}`를 채울 두 번째 자리다. */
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

/** 세션 소유 MCP와 추가 작업 폴더만 전달한다. 홈에서 이미 선택된 플러그인을 원본에서 다시 변환하지 않는다. */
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
      push({
        name: server.name, transport: "http", url: server.url,
        ...(server.alwaysLoad ? { alwaysLoad: true } : {}),
        ...(server.headers?.length ? { headers: Object.fromEntries(server.headers.map(({ name, value }) => [name, value])) } : {}),
      });
    }
    if (inputs.embeddedToolGroups?.length) {
      const served = await serveToolGroups({
        transport: deps.transport, groups: inputs.embeddedToolGroups, label: deps.label, cwd: deps.cwd, inputSchema: "antigravity", abortOnCallDisconnect: true,
        ...(deps.signal ? { signal: deps.signal } : {}), ...(deps.onFailure ? { onFailure: deps.onFailure } : {}),
      });
      releases.push(served.dispose);
      for (const server of served.servers) push({ name: server.name, transport: "http", url: server.url, headers: { ...server.headers } });
    }
    for (const endpoint of inputs.preparedMcpEndpoints ?? []) {
      push(endpoint);
    }
    const env = inputs.env ?? {};
    const baseEnv = isolatedAgentEnv(deps.env ?? process.env);
    for (const [name, config] of Object.entries(inputs.externalMcpServers ?? {})) {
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

function externalEndpoint(name: string, config: ClaudeExternalMcpServer, keys: Readonly<Record<string, string>>, base: NodeJS.ProcessEnv): RuntimeMcpEndpoint | null {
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
