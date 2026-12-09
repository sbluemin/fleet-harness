import { spawn } from "node:child_process";

import { expect, it } from "vitest";

import { createAntigravityRuntime } from "../src/antigravity/index.js";
import type { RuntimeEvent, RuntimeMcpEndpoint, RuntimeOpenRequest } from "../src/canonical/index.js";

// Same child boundary as antigravity-permissions.test.ts. Rows follow agy 1.5.27 ACP as measured in the pre-check
// (lazy `call_mcp_tool` with ServerName/ToolName/Arguments, and `<server>_<8 hex>` for a second same-named server).
const fakeAgy = String.raw`
const readline = require("node:readline");
const write = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
const update = (update) => write({ method: "session/update", params: { sessionId: "fixture", update } });
const lazy = (id, ServerName, ToolName, Arguments) => ({ sessionUpdate: "tool_call", toolCallId: id, name: "call_mcp_tool",
  title: "MCP Tool " + ToolName, status: "completed", rawInput: { Arguments, ServerName, ToolName }, rawOutput: "ok" });
const raw = (id, name, rawInput) => ({ sessionUpdate: "tool_call", toolCallId: id, name, status: "completed", rawInput, rawOutput: "ok" });
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { method, id } = JSON.parse(line);
  if (method === "initialize") write({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  if (method === "session/new") write({ id, result: { sessionId: "fixture", configOptions: [{ id: "model", currentValue: "fixture-model" }] } });
  if (method === "session/load") {
    update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "Report." } });
    update({ ...lazy("h1", "fleet-commander", "member_message", { to: "Verifier", text: "Check build" }), status: "in_progress" });
    update({ sessionUpdate: "tool_call_update", toolCallId: "h1", status: "completed", rawOutput: "sent" });
    update(lazy("h2", "fleet-tools", "use_tool", { server: "fleet-browser", name: "act", arguments: { action: "click" } }));
    update(raw("h3", "call_mcp_tool", { ServerName: "fleet-commander" }));
    update(raw("h4", "mcp_blender_9c96adbb_m2_mock_blender_probe", { toolSummary: "probe" }));
    write({ id, result: { configOptions: [{ id: "model", currentValue: "fixture-model" }] } });
  }
  if (method === "session/prompt") {
    update(lazy("l1", "fleet-commander", "member_message", { to: "Verifier", text: "Check build" }));
    update(lazy("l2", "fleet-tools", "use_tool", { server: "fleet-commander", name: "followup", arguments: { withdraw: { id: "fu" } } }));
    update(lazy("l3", "blender_9c96adbb", "m2_mock_blender_probe", {}));
    update(lazy("l4", "fleet-commander", "objective_read", undefined));
    update(raw("m1", "call_mcp_tool", { ServerName: 7, ToolName: "followup", Arguments: {} }));
    update(raw("m2", "call_mcp_tool", { ServerName: "fleet-commander", ToolName: "followup", Arguments: ["x"] }));
    update(raw("m3", "call_mcp_tool", { ServerName: "", ToolName: "followup", Arguments: {} }));
    update(raw("m4", "call_mcp_tool", "not an object"));
    update(raw("e1", "mcp_blender_9c96adbb_m2_mock_blender_probe", { toolSummary: "probe" }));
    update(raw("e2", "mcp_blender_get_scene", {}));
    update(raw("e3", "mcp_fleet-commander_member_message", { to: "Verifier" }));
    update(raw("b1", "run_command", { CommandLine: "ls" }));
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } });
    write({ id, result: { stopReason: "end_turn" } });
  }
});
`;

const mcp: RuntimeMcpEndpoint[] = ["blender", "fleet-commander", "fleet-tools"].map((name) => ({
  name, transport: "http", url: `http://127.0.0.1:1/${name}`,
}));

function runtime() {
  return createAntigravityRuntime({
    executable: { command: "fixture-agy", prefixArgs: [] },
    spawnProcess: ({ cwd }) => spawn(process.execPath, ["-e", fakeAgy], { cwd, env: {}, stdio: ["pipe", "pipe", "pipe"] }),
  });
}

async function collect(session: { events: AsyncIterable<RuntimeEvent> }, until: RuntimeEvent["kind"]): Promise<RuntimeEvent[]> {
  const events: RuntimeEvent[] = [];
  for await (const event of session.events) {
    events.push(event);
    if (event.kind === until) break;
  }
  return events;
}

function byCall(events: readonly RuntimeEvent[], kind: "tool-start" | "history-tool") {
  const calls = new Map<string, { tool: unknown; input: unknown }>();
  for (const event of events) {
    if (event.kind === kind) calls.set(event.call.id, { tool: event.call.tool, input: event.input });
  }
  return calls;
}

it("attributes live call_mcp_tool rows to the wrapped MCP tool and splits agy-renamed `<server>_<8hex>` servers", async () => {
  const session = await runtime().open({ origin: { mode: "new" }, model: "fixture-model", cwd: process.cwd(), mcp });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_000);
  try {
    await session.send({ id: "turn", content: "Go.", signal: controller.signal });
    const calls = byCall(await collect(session, "turn-ended"), "tool-start");

    // Lazy rows: attributed to ServerName/ToolName, input is Arguments as the Fleet tool received it.
    expect(calls.get("l1")).toEqual({
      tool: { source: "mcp", server: "fleet-commander", name: "member_message" },
      input: { to: "Verifier", text: "Check build" },
    });
    expect(calls.get("l2")).toEqual({
      tool: { source: "mcp", server: "fleet-tools", name: "use_tool" },
      input: { server: "fleet-commander", name: "followup", arguments: { withdraw: { id: "fu" } } },
    });
    expect(calls.get("l3")).toEqual({
      tool: { source: "mcp", server: "blender_9c96adbb", name: "m2_mock_blender_probe" },
      input: {},
    });
    expect(calls.get("l4")).toEqual({ tool: { source: "mcp", server: "fleet-commander", name: "objective_read" }, input: {} });

    // Rows that do not have the lazy shape stay the builtin `call_mcp_tool` with their raw input.
    expect(calls.get("m1")).toEqual({
      tool: { source: "builtin", name: "call_mcp_tool" }, input: { ServerName: 7, ToolName: "followup", Arguments: {} },
    });
    expect(calls.get("m2")).toEqual({
      tool: { source: "builtin", name: "call_mcp_tool" }, input: { ServerName: "fleet-commander", ToolName: "followup", Arguments: ["x"] },
    });
    expect(calls.get("m3")).toEqual({
      tool: { source: "builtin", name: "call_mcp_tool" }, input: { ServerName: "", ToolName: "followup", Arguments: {} },
    });
    expect(calls.get("m4")).toEqual({ tool: { source: "builtin", name: "call_mcp_tool" }, input: "not an object" });

    // Eager rows: the 8-hex rename stays part of the server instead of leaking into the tool name.
    expect(calls.get("e1")).toEqual({
      tool: { source: "mcp", server: "blender_9c96adbb", name: "m2_mock_blender_probe" }, input: { toolSummary: "probe" },
    });
    expect(calls.get("e2")).toEqual({ tool: { source: "mcp", server: "blender", name: "get_scene" }, input: {} });
    expect(calls.get("e3")).toEqual({
      tool: { source: "mcp", server: "fleet-commander", name: "member_message" }, input: { to: "Verifier" },
    });
    expect(calls.get("b1")).toEqual({ tool: { source: "builtin", name: "run_command" }, input: { CommandLine: "ls" } });
  } finally {
    clearTimeout(timer);
    await session.close();
  }
});

it("attributes replayed call_mcp_tool rows the same way in loaded history", async () => {
  const request: RuntimeOpenRequest = {
    origin: { mode: "load", session: { runtime: "antigravity", id: "fixture" } }, model: "fixture-model", cwd: process.cwd(), mcp,
  };
  const session = await runtime().open(request);
  try {
    const events = await collect(session, "history-end");
    const calls = byCall(events, "history-tool");
    expect(calls.get("h1")).toEqual({
      tool: { source: "mcp", server: "fleet-commander", name: "member_message" },
      input: { to: "Verifier", text: "Check build" },
    });
    expect(events).toContainEqual(expect.objectContaining({
      kind: "history-tool", call: { id: "h1", tool: { source: "mcp", server: "fleet-commander", name: "member_message" } },
      result: { status: "success", output: "sent" },
    }));
    expect(calls.get("h2")).toEqual({
      tool: { source: "mcp", server: "fleet-tools", name: "use_tool" },
      input: { server: "fleet-browser", name: "act", arguments: { action: "click" } },
    });
    expect(calls.get("h3")).toEqual({ tool: { source: "builtin", name: "call_mcp_tool" }, input: { ServerName: "fleet-commander" } });
    expect(calls.get("h4")).toEqual({
      tool: { source: "mcp", server: "blender_9c96adbb", name: "m2_mock_blender_probe" }, input: { toolSummary: "probe" },
    });
  } finally {
    await session.close();
  }
});
