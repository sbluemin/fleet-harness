import crypto from "node:crypto";

import type { McpToolRegistry } from "../../tools/registry.js";
import type { McpToolSnapshotStore } from "../../tools/snapshot.js";
import type { AgentToolSpec, McpCallToolResult, McpTool } from "../../tools/spec.js";
import type { ToolCallArrivedCallback } from "./jsonrpc.js";

export type { ToolCallArrivedCallback } from "./jsonrpc.js";

export interface McpRouterServer {
  start(): Promise<string>;
  setOnToolCallArrived(token: string, cb: ToolCallArrivedCallback | null): void;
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

export function specToMcpTool(spec: AgentToolSpec): McpTool {
  return {
    name: spec.id,
    description: spec.description,
    parameters: spec.parameters,
  };
}

export function installExecutorToolCallRouter(
  runtime: McpRouterRuntime,
  sessionToken: string,
  ctx: { cwd: string; sessionLabel?: string; signal?: AbortSignal; acquireToolCallSignal?: () => AbortSignal | undefined },
): void {
  runtime.server.setOnToolCallArrived(sessionToken, (toolName, args) => {
    const toolCallId = crypto.randomUUID();
    const scoped = ctx.acquireToolCallSignal;
    const turn = scoped?.();
    const signal = turn && ctx.signal ? AbortSignal.any([turn, ctx.signal]) : turn ?? ctx.signal;
    const invoke = () => runtime.registry.invoke(toolName, args, { cwd: ctx.cwd, sessionLabel: ctx.sessionLabel, toolCallId, signal });
    const result = !scoped ? invoke() : turn && signal ? invokeUntilAborted(signal, invoke) : Promise.resolve(callUnavailable());
    void result.then((value) => {
        runtime.server.resolveToolCall(sessionToken, toolCallId, scoped && signal?.aborted ? callUnavailable() : value);
      }, (err) => {
        runtime.server.resolveToolCall(sessionToken, toolCallId, scoped && signal?.aborted ? callUnavailable() : {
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
  });
}

const callUnavailable = (): McpCallToolResult => ({
  content: [{ type: "text", text: "Tool call unavailable outside its active turn" }], isError: true,
});

/** Abandon a reply immediately, even if an already-dispatched operation cannot itself be interrupted. */
function invokeUntilAborted(signal: AbortSignal, invoke: () => Promise<McpCallToolResult>): Promise<McpCallToolResult> {
  if (signal.aborted) return Promise.resolve(callUnavailable());
  return new Promise((resolve, reject) => {
    const stop = () => resolve(callUnavailable());
    signal.addEventListener("abort", stop, { once: true });
    void invoke().then(
      (result) => { signal.removeEventListener("abort", stop); resolve(result); },
      (error) => { signal.removeEventListener("abort", stop); reject(error); },
    );
  });
}

export function registerExecutorSessionTools(
  runtime: McpRouterRuntime,
  sessionToken: string,
  specs: AgentToolSpec[],
  project?: Parameters<McpToolSnapshotStore["registerToolsForSession"]>[2],
): void {
  runtime.snapshotStore.registerToolsForSession(sessionToken, specs.map(specToMcpTool), project);
}

export function cleanupExecutorSession(runtime: McpRouterRuntime, sessionToken: string): void {
  runtime.server.setOnToolCallArrived(sessionToken, null);
  runtime.snapshotStore.removeToolsForSession(sessionToken);
  runtime.server.clearPendingForSession(sessionToken);
}
