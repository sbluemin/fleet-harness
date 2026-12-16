import { claudeLaunchEnv } from "./launch-env.js";
import type { ClaudeExternalMcpServer, ClaudeMcpControl, ClaudeProcessSpawner } from "./contracts.js";
import { toVendorProcessSpawner } from "./process-spawn.js";
import { runVendorMcpControl } from "./vendor-sdk.js";

export interface OpenClaudeMcpControlOptions {
  /** 설치된 Claude Code 실행 파일. 생략하면 SDK 동봉본이다. */
  readonly executablePath?: string;
  /** 자식에게 줄 기반 환경. 여기서 config dir 과 보안 저장소 두 변수만 바꾸고 모델 자격은 뺀다. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** 호출자가 만들어 둔 빈 `CLAUDE_CONFIG_DIR`. 자식의 MCP 캐시가 여기 쌓이고, 지우는 것은 호출자다. */
  readonly configDir: string;
  readonly cwd: string;
  /** 붙일 서버. 이름과 `{type,url,headers}`가 토큰 열쇠라 세션들이 쓰는 것과 글자 그대로 같아야 한다. */
  readonly servers: Readonly<Record<string, ClaudeExternalMcpServer>>;
  readonly spawnProcess?: ClaudeProcessSpawner;
}

/**
 * MCP 인증만 다루는 Claude 자식을 연다. 모델 턴을 보내지 않으므로 로그인이나 사용량이 필요 없다. 디스크 설정 층과
 * ambient MCP 는 읽지 않고, 넘긴 서버만 붙인다.
 */
export function openClaudeMcpControl(options: OpenClaudeMcpControlOptions): ClaudeMcpControl {
  const env = claudeLaunchEnv(options.env, { kind: "subscription", configDir: options.configDir });
  const mcpServers = Object.fromEntries(Object.entries(options.servers).map(([name, server]) => [name, server.type === "stdio"
    ? { type: "stdio", command: server.command, ...(server.args ? { args: [...server.args] } : {}), ...(server.env ? { env: { ...server.env } } : {}) }
    : { type: server.type, url: server.url, ...(server.headers ? { headers: { ...server.headers } } : {}), ...(server.headersHelper === undefined ? {} : { headersHelper: server.headersHelper }) }]));
  return runVendorMcpControl({
    options: {
      env,
      cwd: options.cwd,
      settingSources: [],
      persistSession: false,
      strictMcpConfig: true,
      tools: [],
      mcpServers,
      ...(options.executablePath === undefined ? {} : { pathToClaudeCodeExecutable: options.executablePath }),
      ...(options.spawnProcess === undefined ? {} : { spawnClaudeCodeProcess: toVendorProcessSpawner(options.spawnProcess) }),
      stderr: () => undefined,
    },
  });
}
