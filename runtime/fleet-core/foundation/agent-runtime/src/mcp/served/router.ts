import crypto from "node:crypto";

import type { McpToolRegistry } from "../../tools/registry.js";
import type { McpToolSnapshotStore } from "../../tools/snapshot.js";
import type { AgentToolSpec, McpCallToolResult, McpTool, ToolInputSchemaVariant } from "../../tools/spec.js";
import type { ToolCallArrivalOptions, ToolCallArrivedCallback } from "./jsonrpc.js";

export type { ToolCallArrivalOptions, ToolCallArrivedCallback } from "./jsonrpc.js";

export interface McpRouterServer {
  start(): Promise<string>;
  setOnToolCallArrived(token: string, cb: ToolCallArrivedCallback | null, options?: ToolCallArrivalOptions): void;
  resolveToolCall(token: string, toolCallId: string, result: McpCallToolResult): void;
  failToolCall(token: string, toolCallId: string): boolean;
  clearPendingForSession(token: string): void;
}

export interface McpRouterRuntime {
  readonly resources?: readonly import("../types.js").McpResource[];
  registry: McpToolRegistry;
  server: McpRouterServer;
  snapshotStore: McpToolSnapshotStore;
  onFailure?: (kind: string, error: unknown) => void;
}

export function specToMcpTool(spec: AgentToolSpec, inputSchema?: ToolInputSchemaVariant): McpTool {
  return {
    name: spec.id,
    description: spec.description,
    parameters: inputSchema === "antigravity" && spec.antigravityParameters !== undefined ? spec.antigravityParameters : spec.parameters,
  };
}

export function installExecutorToolCallRouter(
  runtime: McpRouterRuntime,
  sessionToken: string,
  ctx: { cwd: string; sessionLabel?: string; signal?: AbortSignal; abortOnCallDisconnect?: boolean },
): void {
  const dispatch = (toolName: string, args: Record<string, unknown>, callSignal?: AbortSignal, subagent?: true) => {
    const toolCallId = crypto.randomUUID();
    const signal = ctx.abortOnCallDisconnect && callSignal
      ? (ctx.signal ? AbortSignal.any([ctx.signal, callSignal]) : callSignal)
      : ctx.signal;
    void runtime.registry.invoke(toolName, args, {
      cwd: ctx.cwd,
      sessionLabel: ctx.sessionLabel,
      toolCallId,
      signal,
      ...(subagent ? { subagent } : {}),
    })
      .then((result) => runtime.server.resolveToolCall(sessionToken, toolCallId, result), (err) => {
        runtime.server.resolveToolCall(sessionToken, toolCallId, {
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
          isError: true,
        });
      })
      .catch((error: unknown) => {
        // Tool effects may already have happened; do not retry the call or claim an execution failure.
        try { runtime.server.failToolCall(sessionToken, toolCallId); }
        catch { /* Termination must not block failure logging. */ }
        try {
          if (runtime.onFailure) runtime.onFailure("mcp_result_delivery_failed", error);
          else process.stderr.write(`[fleet-mcp] tool result delivery failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
        }
        catch { /* Logging cannot reject another detached Promise. */ }
      });
    return toolCallId;
  };
  if (ctx.abortOnCallDisconnect) {
    runtime.server.setOnToolCallArrived(sessionToken, dispatch, { abortOnCallDisconnect: true });
  } else {
    runtime.server.setOnToolCallArrived(sessionToken, (toolName, args, _signal, subagent) => dispatch(toolName, args, undefined, subagent));
  }
}

export function registerExecutorSessionTools(
  runtime: McpRouterRuntime,
  sessionToken: string,
  specs: AgentToolSpec[],
  inputSchema?: ToolInputSchemaVariant,
): void {
  runtime.snapshotStore.registerToolsForSession(sessionToken, specs.map((spec) => specToMcpTool(spec, inputSchema)));
}

export function cleanupExecutorSession(runtime: McpRouterRuntime, sessionToken: string): void {
  runtime.server.setOnToolCallArrived(sessionToken, null);
  runtime.snapshotStore.removeToolsForSession(sessionToken);
  runtime.server.clearPendingForSession(sessionToken);
}
