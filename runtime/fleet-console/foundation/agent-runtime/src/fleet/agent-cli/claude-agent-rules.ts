/** 목표 세션(지휘관·구성원)에서 빼는 피어 도구. 목표 밖 세션은 이 목록을 받지 않는다. */
export const OBJECTIVE_PEER_TOOLS = ["SendMessage", "ListAgents"] as const;

/** CLI와 SDK가 같은 도구 차단 목록을 받는다. */
export function buildClaudeDenyRules(disabledTools: readonly string[] | undefined): string[] {
  return [...new Set(disabledTools ?? [])];
}
