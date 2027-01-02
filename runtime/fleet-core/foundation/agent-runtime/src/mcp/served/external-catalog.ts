import type { McpServerConfig } from "../types.js";

/** 내부 MCP 세션 하나의 서버 이름과 그 Bearer 토큰. */
export interface InternalMcpSessionToken {
  readonly serverName: string;
  readonly token: string;
}

/**
 * 내부 MCP Bearer 토큰이 외부 MCP 서버로 새지 않았는지, 그리고 서버끼리 토큰을 돌려쓰지 않는지
 * 확인한다.
 *
 * 내부 토큰과 외부 서버 목록을 같은 자식에게 함께 넘기는 호출자는 넘기기 직전에 이것을 불러야
 * 한다. 예전에는 ACP 실행기가 유일한 조립 지점이라 그 안에서 불렀지만, 조립하는 쪽이 바뀌어도
 * 지켜야 하는 불변식은 그대로라 여기에 둔다.
 */
export function assertInternalMcpTokensNotShared(
  mcpServers: readonly McpServerConfig[],
  tokens: readonly InternalMcpSessionToken[],
  reservedIds: readonly string[] = [],
): void {
  if (!tokens.length) return;
  const internalNames = new Set([...tokens.map((token) => token.serverName), ...reservedIds]);
  const tokenOwners = new Map<string, string>();
  for (const { serverName, token } of tokens) {
    const owner = tokenOwners.get(token);
    if (owner) throw new Error(`Internal MCP Bearer token reused by "${owner}" and "${serverName}".`);
    tokenOwners.set(token, serverName);
  }
  for (const server of mcpServers) {
    if (internalNames.has(server.name)) continue;
    for (const { serverName, token } of tokens) {
      if (server.headers?.some((header) => header.value.includes(token))) {
        throw new Error(`Internal MCP Bearer token for "${serverName}" leaked into external MCP server "${server.name}".`);
      }
    }
  }
}
