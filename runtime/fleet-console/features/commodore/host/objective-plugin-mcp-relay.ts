import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { JSONRPCMessageSchema, type JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { createExecutorSessionManager, createServedMcpEndpoint, type McpHttpTransport } from "@fleet-console/agent-runtime/mcp";
import { createMcpToolRegistry, createMcpToolSnapshotStore } from "@fleet-console/agent-runtime/tools";
import type { OwnedChild, OwnedProcessPort } from "@fleet-console/process";
import type { ObjectiveAntigravityExtensionsOptions } from "./objective-antigravity-extensions.js";
import { pluginMcpLoopbackUrl } from "./antigravity-plugins.js";

type Authority = NonNullable<ObjectiveAntigravityExtensionsOptions["pluginMcp"]>;
type Stdio = { readonly command: string; readonly args: readonly string[]; readonly cwd: string };
const REQUEST_TIMEOUT = 15_000;
const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_TOOLS = 64;
const unavailable = () => ({ content: [{ type: "text", text: "Plugin tool unavailable" }], isError: true });

/** Hosts only tools from one admitted, reviewed declaration. A fresh inbound bearer is not sent upstream. */
export function createObjectivePluginMcpRelay(deps: {
  readonly origin: string;
  readonly transport: McpHttpTransport;
  readonly processes: OwnedProcessPort;
}): Authority {
  return {
    origin: deps.origin,
    async authorizeAndBind({ scope, candidate, acquireToolCallSignal, opening }) {
      if (!candidate.executionApproval) return null;
      opening.throwIfAborted();
      const config = candidate.declaration.config;
      let outbound: Transport;
      if (config.type === "stdio" && candidate.stageStdio) {
        const staged = await candidate.stageStdio();
        opening.throwIfAborted();
        outbound = new OwnedMcpStdio(deps.processes, staged);
      } else {
        const url = pluginMcpLoopbackUrl(config);
        if (!url || url.origin === deps.origin) return null;
        outbound = new StreamableHTTPClientTransport(url, {
          // An exact approved unauthenticated loopback address; no fallback, redirects, or OAuth.
          fetch: async (target, init) => {
            if (new URL(target).href !== url.href) throw new Error("Plugin MCP route changed");
            return fetch(url, { ...init, redirect: "error", credentials: "omit" });
          },
        });
      }
      const client = new Client({ name: "fleet-objective-plugin-mcp", version: "1.0.0" });
      const lifetime = new AbortController();
      const signal = AbortSignal.any([opening, lifetime.signal]);
      const registry = createMcpToolRegistry();
      const snapshotStore = createMcpToolSnapshotStore();
      const server = createServedMcpEndpoint({ transport: deps.transport, serverInfo: { name: candidate.name }, toolSnapshotStore: snapshotStore });
      const manager = createExecutorSessionManager({ runtimes: [{ name: candidate.name, runtime: { registry, snapshotStore, server, onFailure() {} } }] });
      const label = `objective-plugin:${scope.objectiveId}:${randomUUID()}`;
      let released: Promise<void> | undefined;
      const release = () => released ??= Promise.resolve().then(async () => {
        lifetime.abort();
        try { manager.cleanup(); }
        finally {
          const results = await Promise.allSettled([client.close(), server.stop()]);
          if (results.some((result) => result.status === "rejected")) throw new Error("Plugin MCP relay cleanup failed");
        }
      });
      client.onclose = () => { void release().catch(() => undefined); };
      try {
        await client.connect(outbound, { signal, timeout: REQUEST_TIMEOUT });
        const list = await client.listTools(undefined, { signal, timeout: REQUEST_TIMEOUT });
        if (list.nextCursor || list.tools.length === 0 || list.tools.length > MAX_TOOLS || new Set(list.tools.map(({ name }) => name)).size !== list.tools.length) {
          await release();
          return null;
        }
        for (const tool of list.tools) {
          registry.registerAgentTool({
            id: tool.name, tag: tool.name, title: tool.name, description: tool.description ?? "",
            promptSnippet: "", whenToUse: [], whenNotToUse: [], usageGuidelines: [], parameters: tool.inputSchema,
            execute: async (args, context) => {
              const callSignal = context.signal;
              if (!callSignal || callSignal.aborted || !args || typeof args !== "object" || Array.isArray(args)) return unavailable();
              try {
                const result = await client.callTool({ name: tool.name, arguments: args as Record<string, unknown> }, undefined, { signal: callSignal, timeout: REQUEST_TIMEOUT });
                return callSignal.aborted ? unavailable() : { ...result, content: result.content ?? [], isError: result.isError === true };
              } catch { return unavailable(); }
            },
          });
        }
        const endpoint = (await manager.getEndpoint()).servers.find(item => item.name === candidate.name);
        signal.throwIfAborted();
        if (!endpoint || new URL(endpoint.url).origin !== deps.origin) throw new Error("Plugin MCP endpoint is not on the Console loopback origin");
        const [token] = manager.issueSessionToken({ label, cwd: scope.cwd, signal: lifetime.signal, acquireToolCallSignal });
        if (token?.name !== candidate.name) throw new Error("Plugin MCP did not issue scoped authority");
        return { endpoint: { name: candidate.name, transport: "http", url: endpoint.url, headers: { Authorization: `Bearer ${token.token}` } },
          release, cancelPending: () => server.clearPendingForSession(token.token) };
      } catch {
        await release();
        opening.throwIfAborted();
        return null; // An optional upstream that cannot be authenticated and initialized exposes no tools.
      }
    },
  };
}

class OwnedMcpStdio implements Transport {
  onclose?: Transport["onclose"];
  onerror?: Transport["onerror"];
  onmessage?: Transport["onmessage"];
  private child?: OwnedChild;
  private closing?: Promise<void>;
  private exited?: Promise<void>;
  private notified = false;
  private pending = Buffer.alloc(0);
  constructor(private readonly processes: OwnedProcessPort, private readonly spec: Stdio) {}

  async start(): Promise<void> {
    const { command, args, cwd } = this.spec;
    const child = this.child = this.processes.spawnOwned({ command, args, cwd, env: { PATH: "/usr/bin:/bin", HOME: cwd, CLAUDE_PLUGIN_ROOT: cwd } });
    this.exited = new Promise<void>(resolve => {
      child.on("error", () => { this.onerror?.(new Error("Plugin MCP process failed")); resolve(); });
      child.on("exit", () => { resolve(); this.notifyClose(); });
    });
    child.stderr?.resume();
    if (!child.stdin || !child.stdout) throw new Error("Plugin MCP stdio unavailable");
    child.stdin.on("error", () => { void this.close().catch(() => undefined); });
    child.stdout.on("error", () => { void this.close().catch(() => undefined); });
    child.stdout.on("data", (data: Buffer) => {
      try {
        let start = 0;
        while (start < data.length) {
          const newline = data.indexOf(10, start);
          const end = newline < 0 ? data.length : newline;
          if (this.pending.length + end - start > MAX_FRAME_BYTES) throw new Error("Plugin MCP frame exceeded size limit");
          this.pending = Buffer.concat([this.pending, data.subarray(start, end)]);
          if (newline < 0) break;
          const frame = JSONRPCMessageSchema.parse(JSON.parse(this.pending.toString("utf8")));
          this.pending = Buffer.alloc(0);
          start = newline + 1;
          this.onmessage?.(frame);
        }
      } catch { void this.close().catch(() => undefined); }
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    const stdin = this.child?.stdin;
    if (!stdin || this.closing) throw new Error("Plugin MCP stdio closed");
    const data = serializeMessage(message);
    if (Buffer.byteLength(data) > MAX_FRAME_BYTES) throw new Error("Plugin MCP frame exceeded size limit");
    await new Promise<void>((resolve, reject) => stdin.write(data, error => { if (error) reject(error); else resolve(); }));
  }

  close(): Promise<void> {
    return this.closing ??= Promise.resolve().then(async () => {
      this.child?.stdin?.end();
      if (this.child?.killGroup("SIGTERM")) {
        const kill = setTimeout(() => this.child?.killGroup("SIGKILL"), 500);
        kill.unref();
        try {
          let deadline: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([this.exited, new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new Error("Plugin MCP process did not stop")), 2_000); })]);
          } finally { clearTimeout(deadline); }
        } finally { clearTimeout(kill); }
      }
      this.notifyClose();
    });
  }

  private notifyClose(): void {
    if (this.notified) return;
    this.notified = true;
    this.onclose?.();
  }
}
