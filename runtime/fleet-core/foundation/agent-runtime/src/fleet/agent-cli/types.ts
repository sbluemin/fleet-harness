/** 이 세션이 들고 가는 게이트웨이 정체성의 등록 이름. */
export const FLEET_PLUGIN_NAME = "fleet";

export type AgentCliId = "claude";

export const MAX_LAUNCH_PROMPT_CHARS = 16000;

/**
 * 못박힌 Claude 세션 좌표. 새 세션과 갈래는 Fleet이 발급한 UUID를 못박고,
 * 재개(`resume`)는 기존 트랜스크립트 id를 그대로 쓴다.
 */
export type ClaudeSessionCoordinate =
  | { readonly kind: "new"; readonly sessionId: string }
  | { readonly kind: "resume"; readonly sessionId: string }
  | { readonly kind: "fork"; readonly sessionId: string; readonly from: string };
