import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { assertInternalMcpTokensNotShared, createExecutorSessionManager, createServedMcpEndpoint, type McpHttpTransport, type McpServerConfig } from "@fleet-console/agent-runtime/mcp";
import { createMcpToolRegistry, createMcpToolSnapshotStore } from "@fleet-console/agent-runtime/tools";
import { z } from "zod";
import type { BindCommodoreMcp, CommodoreMcpBinding, CommodoreMcpIdentity } from "../shared/commodore-mcp.js";
import { inputIssues, type ConsoleMcpTool } from "../shared/tools.js";

const SERVER_NAMES = ["fleet-commodore", "fleet-ai-gateway", "fleet-browser", "fleet-computer-use"] as const;

export interface CommodoreMcpPortDeps {
  /** This must be the Console's existing loopback transport; there is no standalone fallback. */
  readonly transport: McpHttpTransport;
  readonly admitOwner: (ownerId: string) => boolean;
  readonly bindBrowser: BindCommodoreMcp;
  readonly bindComputerUse: BindCommodoreMcp;
  readonly onFailure?: (kind: string, error: unknown) => void;
}

export interface OpenCommodoreMcpLease {
  readonly role: "commodore";
  readonly ownerId: string;
  readonly cwd: string;
  readonly commodoreTools: readonly ConsoleMcpTool[];
  /** The same roster handler registered for Objective Commanders and used by embedded Commodores. */
  readonly gatewayModelsTool: ConsoleMcpTool;
}

export interface CommodoreMcpTurn {
  cancel(): void;
  settle(): void;
}

export interface CommodoreMcpLease {
  /** Only the runtime launch may consume this configuration, never a prompt, model argument, or UI DTO. */
  serversForLaunch(external?: readonly McpServerConfig[]): readonly McpServerConfig[];
  /** Calls are refused outside an active turn, even with a valid session bearer. */
  beginTurn(): CommodoreMcpTurn;
  /** Abort calls, revoke all credentials and release the lease's bindings. Await before reopening. */
  close(): Promise<void>;
}

const unavailable = () => ({ content: [{ type: "text", text: "Commodore MCP turn is unavailable" }], isError: true });

/** Serve existing resident tools without trusting Objective labels or provider session IDs for Commodore identity. */
export function createCommodoreMcpPort(deps: CommodoreMcpPortDeps) {
  const { transport } = deps;
  if (!transport) throw new Error("Commodore MCP requires the Console transport");
  const leases = new Map<string, CommodoreMcpLease>();
  let disposed = false;

  async function open(request: OpenCommodoreMcpLease): Promise<CommodoreMcpLease> {
    const { ownerId, cwd } = request;
    const admitted = () => !disposed && deps.admitOwner(ownerId);
    if (request.role !== "commodore" || !ownerId || !isAbsolute(cwd) || !admitted()) throw new Error("Commodore MCP owner not admitted");
    if (leases.has(ownerId)) throw new Error("Commodore MCP owner already has a lease");
    if (request.gatewayModelsTool.name !== "models") throw new Error("Commodore MCP requires the Gateway models tool");
    const identity: CommodoreMcpIdentity = Object.freeze({ role: "commodore", ownerId, leaseId: randomUUID() });
    const endpoints: { manager: ReturnType<typeof createExecutorSessionManager>; stop(): Promise<void> }[] = [];
    const bindings: CommodoreMcpBinding[] = [];
    const internal: { serverName: string; token: string }[] = [];
    const configs: McpServerConfig[] = [];
    let turn: AbortController | null = null;
    let closed = false;
    let closing: Promise<void> | undefined;
    let ready = false;

    const close = (): Promise<void> => {
      if (closing) return closing;
      closed = true;
      let complete!: (cleanup: Promise<void>) => void;
      closing = new Promise<void>((resolve) => { complete = resolve; });
      const active = turn;
      turn = null;
      const cleanup: Promise<unknown>[] = [];
      const run = (step: () => unknown) => {
        try { cleanup.push(Promise.resolve(step())); } catch (error) { cleanup.push(Promise.reject(error)); }
      };
      for (const { manager, stop } of endpoints.splice(0)) {
        run(() => manager.cleanup());
        run(stop);
      }
      configs.length = internal.length = 0;
      active?.abort();
      for (const binding of bindings.splice(0)) run(() => binding.dispose());
      complete(Promise.allSettled(cleanup).then((results) => {
        leases.delete(ownerId);
        const errors = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
        if (errors.length) throw new AggregateError(errors, "Commodore MCP close failed");
      }));
      return closing;
    };

    const lease: CommodoreMcpLease = {
      serversForLaunch(external = []) {
        if (!ready || closed || !admitted()) throw new Error("Commodore MCP lease unavailable");
        if (external.some((server) => SERVER_NAMES.some((name) => name === server.name) || internal.some(({ token }) => server.url.includes(token)))) {
          throw new Error("External MCP configuration overlaps Commodore MCP");
        }
        const combined = [...configs, ...external];
        assertInternalMcpTokensNotShared(combined, internal);
        return combined;
      },
      beginTurn() {
        if (!ready || closed || !admitted()) throw new Error("Commodore MCP lease unavailable");
        if (turn) throw new Error("Commodore MCP turn already active");
        const current = new AbortController();
        turn = current;
        const finish = () => {
          if (turn !== current || current.signal.aborted) return;
          current.abort();
          try {
            const errors: unknown[] = [];
            for (const binding of bindings) {
              try { binding.endTurn(); } catch (error) { errors.push(error); }
            }
            if (errors.length) throw new AggregateError(errors, "Commodore MCP turn cleanup failed");
          } finally { turn = null; }
        };
        return { settle: finish, cancel: finish };
      },
      close,
    };
    leases.set(ownerId, lease);

    async function serve(name: string, tools: readonly ConsoleMcpTool[], binding?: CommodoreMcpBinding) {
      if (!tools.length || new Set(tools.map((tool) => tool.name)).size !== tools.length) throw new Error(`Invalid Commodore MCP tools for ${name}`);
      const registry = createMcpToolRegistry();
      for (const tool of tools) {
        // The resident Browser/Computer Use bindings already apply their own schemas and gates.
        const schema = binding ? undefined : z.fromJSONSchema(tool.inputSchema as Parameters<typeof z.fromJSONSchema>[0]);
        if (!binding && !(schema instanceof z.ZodObject)) throw new Error("agent_tool_schema_must_be_object");
        registry.registerAgentTool({
          id: tool.name, tag: tool.name, title: tool.name, description: tool.description, parameters: tool.inputSchema,
          promptSnippet: "", whenToUse: [], whenNotToUse: [], usageGuidelines: [],
          execute: async (args, context) => {
            const current = turn;
            if (!current || current.signal.aborted || closed || !admitted() || context.sessionLabel !== identity.leaseId) return unavailable();
            const parsed = schema?.safeParse(args);
            if (parsed && !parsed.success) return { content: [{ type: "text", text: JSON.stringify({ error: "Invalid MCP arguments", issues: inputIssues(parsed.error.issues) }) }], isError: true };
            // Use the router's host call ID, not the client's freely chosen JSON-RPC ID or tool arguments.
            return whileActive(current.signal, async () => {
              const result = await tool.execute(parsed ? parsed.data : args, { cwd, commodoreId: ownerId, toolCallId: context.toolCallId, signal: current.signal });
              if (!admitted()) return unavailable();
              if (!result || typeof result !== "object" || !("content" in result) || !Array.isArray(result.content)) throw new Error("agent_tool_result_invalid");
              return { ...result, isError: "isError" in result && result.isError === true };
            });
          },
        });
      }
      const snapshotStore = createMcpToolSnapshotStore();
      const server = createServedMcpEndpoint({ transport, serverInfo: { name }, toolSnapshotStore: snapshotStore, instructions: binding?.instructions });
      const manager = createExecutorSessionManager({ runtimes: [{ name, runtime: { registry, snapshotStore, server, onFailure: deps.onFailure } }] });
      endpoints.push({ manager, stop: () => server.stop() });
      const { servers: [hosted] } = await manager.getEndpoint();
      if (closed || !admitted()) throw new Error("Commodore MCP lease unavailable");
      if (!hosted) throw new Error("Commodore MCP endpoint unavailable");
      const endpoint = new URL(hosted.url);
      if (endpoint.protocol !== "http:" || endpoint.hostname !== "127.0.0.1" || endpoint.username || endpoint.password) throw new Error("Commodore MCP endpoint is not loopback");
      const [issued] = manager.issueSessionToken({ label: identity.leaseId, cwd });
      if (!issued) throw new Error("Commodore MCP credential unavailable");
      internal.push({ serverName: name, token: issued.token });
      configs.push(Object.freeze({ type: "http", name, url: hosted.url, headers: Object.freeze([Object.freeze({ name: "Authorization", value: `Bearer ${issued.token}` })]) }));
    }

    try {
      const browser = deps.bindBrowser(identity);
      if (!browser) throw new Error("Commodore Browser MCP unavailable");
      bindings.push(browser);
      const computer = deps.bindComputerUse(identity);
      if (computer) bindings.push(computer);
      await serve(SERVER_NAMES[0], request.commodoreTools);
      await serve(SERVER_NAMES[1], [request.gatewayModelsTool]);
      await serve(SERVER_NAMES[2], browser.tools, browser);
      if (computer) await serve(SERVER_NAMES[3], computer.tools, computer);
      if (closed || !admitted()) throw new Error("Commodore MCP lease unavailable");
      ready = true;
      return lease;
    } catch (error) {
      try { await close(); } catch (cleanupError) { throw new AggregateError([error, cleanupError], "Commodore MCP open and cleanup failed"); }
      throw error;
    }
  }

  return { open, async dispose() {
    disposed = true;
    const results = await Promise.allSettled([...leases.values()].map((lease) => lease.close()));
    const errors = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
    if (errors.length) throw new AggregateError(errors, "Commodore MCP port disposal failed");
  } };
}

/** A cancelled caller gets no late result, even when a backend cannot interrupt work already dispatched. */
function whileActive(signal: AbortSignal, run: () => Promise<unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { resolve(unavailable()); return; }
    const abort = () => resolve(unavailable());
    signal.addEventListener("abort", abort, { once: true });
    void run().then(
      (result) => { signal.removeEventListener("abort", abort); resolve(result); },
      (error) => { signal.removeEventListener("abort", abort); reject(error); },
    );
  });
}
