import http from "node:http";

import type { RuntimeMcpEndpoint } from "@fleet-console/agent-runtime/canonical";
import { afterEach, expect, it, vi } from "vitest";

import { createMcpHttpTransport } from "../../core/host/transport/mcp-http.js";
import { buildAntigravityRuntimeInputs } from "../../features/execution/host/runtime-inputs/antigravity.js";
import type { ConsoleMcpTool } from "../../features/execution/shared/tools.js";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function startTransport() {
  let origin = "";
  const transport = createMcpHttpTransport(() => origin);
  const listener = http.createServer((req, res) => {
    if (!transport.handle(req, res)) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(listener.address() as { port: number }).port}`;
  cleanups.push(async () => {
    await transport.dispose();
    listener.closeAllConnections();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  });
  return transport.transport;
}

async function rpc(endpoint: RuntimeMcpEndpoint | undefined, method: string, params: Record<string, unknown> = {}) {
  if (endpoint?.transport !== "http") throw new Error("expected http endpoint");
  const response = await fetch(endpoint.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(endpoint.headers ?? {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) as { result?: Record<string, unknown> } };
}

const ONE_LINE = String.raw`^[^\u0000-\u001f\u007f]+$`;
const ONE_LINE_AGY = String.raw`^[^\x00-\x1f\x7f]+$`;

it("hands Fleet tools to agy as their own MCP servers, with original names, schemas, instructions, validation and lifetime", async () => {
  const transport = await startTransport();
  const calls: unknown[] = [];
  const signals: AbortSignal[] = [];
  const tools: ConsoleMcpTool[] = [
    {
      name: "followup",
      description: "Record a follow-up.",
      inputSchema: { type: "object", properties: { text: { type: "string", pattern: ONE_LINE } }, required: ["text"], additionalProperties: false },
      antigravityInputSchema: { type: "object", properties: { text: { type: "string", pattern: ONE_LINE_AGY } }, required: ["text"], additionalProperties: false },
      execute: async (args, context) => { calls.push(args); signals.push(context.signal!); return { content: [{ type: "text", text: "recorded" }], isError: false }; },
    },
    ...Array.from({ length: 40 }, (_, index): ConsoleMcpTool => ({
      name: `bulk_${index}`, description: `Bulk tool ${index}.`, inputSchema: { type: "object", properties: {} },
      execute: async () => ({ content: [{ type: "text", text: "ok" }], isError: false }),
    })),
  ];
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const built = await buildAntigravityRuntimeInputs({
    servedMcpServers: [{ name: "fleet-commander", url: "http://127.0.0.1:1/mcp/fleet-commander", headers: [{ name: "Authorization", value: "Bearer served" }] }],
    embeddedToolGroups: [{ name: "fleet-browser", tools, instructions: "Browser instructions." }, { name: "fleet-empty", tools: [] }],
    // An external server that reuses a Fleet name does not displace the Fleet one.
    externalMcpServers: { "fleet-browser": { type: "http", url: "https://external.invalid/mcp" }, pdfm: { type: "http", url: "https://pdfm.invalid/mcp" } },
  }, { agy: { bin: "unused" }, transport, label: "agy-session", cwd: process.cwd() });
  cleanups.push(() => built.dispose());

  // No lazy-loading proxy: every server keeps its own name; served servers pass through untouched.
  expect(built.mcp.map((endpoint) => endpoint.name)).toEqual(["fleet-commander", "fleet-browser", "pdfm"]);
  expect(built.mcp[0]).toEqual({ name: "fleet-commander", transport: "http", url: "http://127.0.0.1:1/mcp/fleet-commander", headers: { Authorization: "Bearer served" } });
  expect(built).not.toHaveProperty("lazyMcp");
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('"fleet-browser" skipped'));

  const browser = built.mcp[1];
  const init = await rpc(browser, "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  expect(init.body.result?.instructions).toBe("Browser instructions.");

  // The whole list goes over as-is (agy defers it itself), with the agy variant of a conflicting schema.
  const listed = (await rpc(browser, "tools/list")).body.result?.tools as { name: string; inputSchema: Record<string, unknown> }[];
  expect(listed.map((tool) => tool.name)).toEqual(tools.map((tool) => tool.name));
  expect(JSON.stringify(listed[0]!.inputSchema)).toContain(JSON.stringify(ONE_LINE_AGY).slice(1, -1));
  expect(JSON.stringify(listed[0]!.inputSchema)).not.toContain(JSON.stringify(ONE_LINE).slice(1, -1));

  // Arguments are still checked against the original schema before the tool runs.
  const bad = await rpc(browser, "tools/call", { name: "followup", arguments: { text: "a\u0001b" } });
  expect(bad.body.result).toMatchObject({ isError: true });
  expect(calls).toEqual([]);
  const good = await rpc(browser, "tools/call", { name: "followup", arguments: { text: "check build" } });
  expect(good.body.result).toMatchObject({ content: [{ type: "text", text: "recorded" }] });
  expect(calls).toEqual([{ text: "check build" }]);

  // Closing the session ends the token and aborts the tool's lifetime signal.
  await built.dispose();
  expect(signals[0]!.aborted).toBe(true);
  expect((await rpc(browser, "tools/list")).status).not.toBe(200);
});
