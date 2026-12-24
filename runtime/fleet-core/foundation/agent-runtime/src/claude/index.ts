/**
 * `@fleet-console/agent-runtime/claude`
 *
 * 별도 진입점인 이유는 모듈 그래프다. 루트 파사드가 이것을 재수출하면 업데이트 확인처럼
 * Claude와 무관한 표면 하나를 쓰는 소비자까지 vendor SDK를 import 시점에
 * 끌어오게 된다.
 */
export { createClaudeSdk } from "./sdk.js";
export { createClaudeExecutionEventDecoder } from "./execution-events.js";
export { createClaudeExecutionLoop } from "./execution-loop.js";
export { createClaudeResidentLoop } from "./resident-loop.js";
export { createClaudeRuntimePort, claudeRuntimeTool, claudeProjectKey } from "./runtime-port.js";
export type { ClaudeRuntimeExecution, ClaudeRuntimePortOptions, ClaudeRuntimeSessionOptions } from "./runtime-port.js";
export { defineTool, createEmbeddedMcpServer } from "../mcp/embedded/server.js";
export type {
  ClaudeProcessSpawner,
  ClaudeProcessSpawnRequest,
  ClaudeInput,
  ClaudeInputBlock,
  ClaudeAgent,
  ClaudeCanUseTool,
  ClaudeCommand,
  ClaudeContextCategory,
  ClaudeContextUsage,
  ClaudeEffort,
  ClaudeExternalMcpServer,
  ClaudeLocalPlugin,
  ClaudeMcpServer,
  ClaudeMcpServerOptions,
  ClaudeMessage,
  ClaudeServedMcpServer,
  ClaudePermissionMode,
  ClaudeRun,
  ClaudeSdk,
  ClaudeAttributionSettings,
  ClaudeSdkOptions,
  ClaudeSendOptions,
  ClaudeSession,
  ClaudeSessionRequest,
  ClaudeSystemPrompt,
  ClaudeTool,
  ClaudeToolExtras,
  ClaudeToolPermission,
  ClaudeToolPermissionContext,
  ClaudeToolResult,
  ClaudeTurn,
} from "./contracts.js";
export type {
  ClaudeExecutionEvent,
  ClaudeExecutionEventDecoder,
  ClaudeExecutionUsage,
} from "./execution-events.js";
export type { ClaudeResidentEvent, ClaudeResidentLoop, ClaudeResidentLoopOptions } from "./resident-loop.js";
export type {
  ClaudeExecutionLoop,
  ClaudeExecutionLoopOptions,
  ClaudeExecutionSettlement,
  ClaudeExecutionTurn,
} from "./execution-loop.js";
export { openClaudeMcpControl, type OpenClaudeMcpControlOptions } from "./mcp-control.js";
export { ClaudeMcpControlUnsupportedError } from "./contracts.js";
export type { ClaudeMcpAuthStart, ClaudeMcpControl, ClaudeMcpServerState } from "./contracts.js";
export { bundledClaudeExecutablePath, readVendorSupportedModels as readClaudeSupportedModels } from "./vendor-sdk.js";

export type { ClaudeSupportedModel, ReadClaudeSupportedModelsOptions } from "./contracts.js";
