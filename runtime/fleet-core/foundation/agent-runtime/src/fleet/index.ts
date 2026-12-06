export {
  FLEET_MCP_SERVER_NAME,
  isHostSessionToolAllowed,
} from "./tools.js";

// Agent CLI 계약 타입
export {
  MAX_LAUNCH_PROMPT_CHARS,
  type AgentCliId,
} from "./agent-cli/types.js";
export {
  sanitizeAgentMessageText,
  sanitizeLaunchPrompt,
} from "./agent-cli/prompt.js";

// Agent CLI 레지스트리 해석기
export {
  type AgentCliMetadata,
  getAgentCliIds,
  getAgentCliMetadata,
  getDefaultAgentCliId,
  parseAgentCliId,
  resolveAgentCliId,
} from "./agent-cli/registry.js";
export {
  NATIVE_CLAUDE_EFFORTS,
  NATIVE_CLAUDE_MODEL_ALIASES,
  resolveNativeClaudeModelAlias,
} from "./agent-cli/claude/definitions.js";

/**
 * 세션 하나의 정체성과 능력 표면을 여기서 한 번에 확정한다.
 * SDK 표면은 이 핸들의 `sdk` 투영을 그대로 펼쳐 쓴다.
 */
export {
  prepareClaudeSession,
  type ClaudeSessionHandle,
  type ClaudeSessionOrigin,
  type ClaudeSessionCoordinate,
  type ClaudeSessionSdkOptions,
  type ClaudeSessionSdkProjection,
  type ClaudeSessionSdkRequest,
  type PrepareClaudeSessionOptions,
} from "./agent-cli/session.js";

export { reclaimLegacyTrees } from "./agent-cli/plugin/legacy-trees.js";

export {
  GATEWAY_DISABLED_CLAUDE_SKILLS,
  SDK_CLAUDE_SKILL_OVERRIDES,
  buildDisabledSkillOverrides,
  type ClaudeSkillOverride,
} from "./agent-cli/gateway-skills.js";
export { OBJECTIVE_PEER_TOOLS } from "./agent-cli/claude-agent-rules.js";

// Fleet 에이전트 in-process MCP 런타임 라이프사이클
export {
  createFleetGatewayAgentRuntimeLifecycle,
  type FleetGatewayAgentRuntimeLifecycle,
  type FleetGatewayAgentRuntimeLifecycleDeps,
} from "./agent-runtime/gateway-runtime.js";

export {
  EXECUTION_CONTRACT_PLACEHOLDER,
  FLEET_EXECUTION_AGENT,
  FLEET_EXECUTION_AGENT_TYPE,
  FLEET_EXECUTION_CONTRACT,
} from "./agent-cli/execution-contract.js";
export { FLEET_PLUGIN_NAME } from "./agent-cli/types.js";
export { FLEET_HARNESS_VERSION } from "./agent-cli/assets.generated.js";
