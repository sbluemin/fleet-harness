// Account-free fake for the ACP stdio transport. Never starts the real CLI.
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const [mode, geminiFlag, geminiDir] = args;
if (mode !== "acp" || geminiFlag !== "--gemini-dir" || !path.isAbsolute(geminiDir ?? "") || args.length !== 3) {
  process.exit(2);
}
writeFileSync(path.join(geminiDir, "fake-agy-started"), "test only\n");
if (process.env.FAKE_AGY_STUBBORN === "1") {
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 1_000);
}
// More than a pipe buffer; an undrained stderr can stall the protocol.
process.stderr.write("diagnostic\n".repeat(30_000));
let sessionId = process.env.FAKE_AGY_UNIQUE_SESSION === "1" ? randomUUID() : "account-free-fake-session";
let pending;
let heldReplacement;
let permission;
let model = "fake-carbon";
let effort = "high";
let restoreServers = [];
const select = (id, currentValue, values) => ({ id, type: "select", currentValue, options: values.map(value => ({ value, name: value === "xhigh" ? "Extra high" : value })) });
const config = () => [select("model", model, ["fake-carbon", "fake-neon"]), select("thought_level", effort,
  model === "fake-neon" ? ["low", "high", "xhigh"] : ["low", "high"])];
const write = (...frames) => process.stdout.write(frames.map(frame => JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n").join(""));
const reply = (id, result) => ({ id, result });
const update = (sessionUpdate, fields) => ({ method: "session/update", params: { sessionId, update: { sessionUpdate, ...fields } } });
const message = (text) => update("agent_message_chunk", { content: { type: "text", text } });
const complete = (id, stopReason = "end_turn") => reply(id, { stopReason, usage: { inputTokens: 55, outputTokens: 2 } });

function nextPermission() {
  const item = permission.requests.shift();
  if (!item) {
    write(message(permission.decisions.join(",")), complete(permission.req.id));
    permission = undefined;
    return;
  }
  const [toolCallId, name, kind] = item;
  const call = { toolCallId, name, kind, title: name, rawInput: { synthetic: true } };
  permission.call = call;
  write(update("tool_call", { ...call, status: "pending" }), {
    method: "session/request_permission", id: toolCallId, params: { sessionId, toolCall: call,
      options: [{ kind: "allow_once", optionId: "allow" }, { kind: "reject_once", optionId: "deny" },
        { kind: "allow_always", optionId: toolCallId === "ambiguous" ? "allow" : "always" }],
    },
  });
}

async function handle(req) {
  const log = frame => {
    if (process.env.FAKE_AGY_WIRE_LOG) appendFileSync(process.env.FAKE_AGY_WIRE_LOG, JSON.stringify(frame) + "\n");
  };
  log(req);
  switch (req.method) {
    case "initialize":
      write(reply(req.id, { protocolVersion: 1, agentInfo: { name: "agy", version: "1.5.20" }, authMethods: [],
        agentCapabilities: { loadSession: process.env.FAKE_AGY_NO_RESTORE !== "1", promptCapabilities: { image: true }, sessionCapabilities: { ...(process.env.FAKE_AGY_NO_RESTORE === "1" ? {} : { resume: {} }), close: {}, additionalDirectories: {} },
          _meta: { antigravity: { systemPrompt: { append: true } } } },
      }));
      break;
    case "session/new": {
      const { cwd, additionalDirectories = [] } = req.params;
      const configFile = [".agents", "mcp_config.json"];
      log({ fakeWorkspaceMcp: [cwd, ...additionalDirectories].map(root => existsSync(path.join(root, ...configFile))),
        fakeFleetMcp: existsSync(path.join(geminiDir, "config", "mcp_config.json")) });
      if (path.basename(path.dirname(cwd)).startsWith("agy-discovery-")) await new Promise(resolve => setTimeout(resolve, 150));
      write(reply(req.id, { sessionId, configOptions: config(), models: { availableModels: [{ modelId: "not-selectable", name: "Unselectable" }] } }), update("available_commands_update", {
        availableCommands: [
          { name: "compact", description: "Compact" },
          { name: "schedule", description: "Schedule a fixture", input: { hint: "<time>" } },
          { name: "schedule", description: "Duplicate" }, { name: "rename", description: "Rename a fixture" },
          { name: "/invalid command" },
        ],
      }));
      break;
    }
    case "session/load":
    case "session/resume": {
      sessionId = req.params.sessionId;
      restoreServers = req.params.mcpServers;
      const replay = req.method === "session/load" ? [
        update("usage_update", { used: 12, size: 200 }),
        update("user_message_chunk", { content: { type: "text", text: "history " } }),
        update("user_message_chunk", { content: { type: "text", text: "prompt" } }),
        message("history answer"),
      ] : [];
      write(...replay, reply(req.id, { configOptions: config() }), update("available_commands_update", {
        availableCommands: [{ name: "compact", description: "Compact" }],
      }));
      break;
    }
    case "session/close":
      write(reply(req.id, {}));
      break;
    case "session/set_config_option":
      if (req.params.configId === "model") { model = req.params.value; effort = model === "fake-neon" ? "xhigh" : "high"; }
      else effort = req.params.value;
      const options = config();
      if (process.env.FAKE_AGY_BAD_EFFORT === "1") options[1].currentValue = "not-advertised";
      write(reply(req.id, { configOptions: options }));
      break;
    case "session/cancel": {
      const old = pending;
      const replacement = heldReplacement;
      heldReplacement = pending = undefined;
      if (old) setTimeout(() => {
        if (process.env.FAKE_AGY_WIRE_LOG) appendFileSync(process.env.FAKE_AGY_WIRE_LOG, JSON.stringify({ cancelReplySent: true }) + "\n");
        write(complete(old.id, "cancelled"), ...(replacement ? [complete(replacement.id, "cancelled")] : []));
      }, 80);
      break;
    }
    case "session/prompt": {
      const input = req.params.prompt[0].text;
      if (input === "hold") { pending = req; return; }
      if (input === "hold-after-output" || input === "hold-after-permission") {
        pending = req;
        write(message("before steer. "));
        if (input === "hold-after-permission") {
          const call = { toolCallId: "held-permission", name: "run_command", kind: "execute" };
          write(update("tool_call", { ...call, status: "pending" }), { method: "session/request_permission", id: call.toolCallId,
            params: { sessionId, toolCall: call, options: [{ kind: "allow_once", optionId: "allow" }, { kind: "reject_once", optionId: "deny" }] } });
        }
        return;
      }
      if (input === "late-steer" && pending) {
        const old = pending;
        pending = undefined;
        const toolResult = update("tool_call_update", { toolCallId: "held-permission", status: "cancelled" });
        write(message("more old output. "), complete(old.id), complete(old.id),
          ...(old.params.prompt[0].text === "hold-after-permission" ? [toolResult, toolResult] : []), message("after steer."), complete(req.id), complete(req.id));
        return;
      }
      if (input === "hold-steer" && pending) { heldReplacement = req; return; }
      if (input === "reverse-steer" && pending) { write(complete(req.id), complete(pending.id)); pending = undefined; return; }
      if (input === "exit" || input.endsWith("\nsynthetic disconnected child")) process.exit(3);
      if (input === "rebound tool") {
        const server = restoreServers.find(server => server.type === "http");
        const response = await fetch(server.url, { method: "POST", headers: Object.fromEntries(server.headers.map(({ name, value }) => [name, value])), body: "{}" });
        write(message(await response.text()), complete(req.id));
        return;
      }
      if (input === "/compact") { write(update("usage_update", { used: 100, size: 200 }), complete(req.id)); return; }
      if (input === "/schedule later") {
        write(message("fixture scheduled"), complete(req.id), update("available_commands_update", {
          availableCommands: [{ name: "compact", description: "Compact" }, { name: "rename", description: "Rename a fixture" }],
        }));
        return;
      }
      if (input === "steer" && pending) {
        // One stdout write: the former response must take effect before subsequent events.
        write(complete(pending.id), message("steered"), update("usage_update", { used: 100, size: 200 }), complete(req.id));
        pending = undefined;
        return;
      }
      if (process.env.FAKE_AGY_UNIQUE_SESSION === "1" && /\nsynthetic (commander|member) turn$/.test(input)) {
        permission = { req, decisions: [], requests: [
          ["direct-edit", "write_file", "edit"], ["shell-allow", "run_command", "execute"],
          ["fleet-mcp", "mcp_admiral_probe", "other"], ["foreign-mcp", "mcp_unbound_probe", "other"],
          ["unknown", "unverified_tool", "execute"], ["ambiguous", "run_command", "execute"],
        ] };
        nextPermission();
        return;
      }
      if (input === "objective-permissions") {
        permission = { req, decisions: [], requests: [
          ["new-builtin", "search_workspace", "search"], ["approved-mcp", "mcp_local_http_probe", "other"],
          ["foreign-mcp", "mcp_not_bound_probe", "other"], ["subagent", "invoke_subagent", "other"],
          ["ambiguous", "run_command", "execute"],
        ] };
        nextPermission();
        return;
      }
      if (input === "tools" || input === "edit") {
        const requests = [["direct-edit", "write_file", "edit"]];
        if (input === "tools") requests.push(["unknown", "unverified_tool", "execute"], ["ambiguous", "run_command", "execute"],
          ["shell-allow", "run_command", "execute"], ["shell-deny", "run_command", "execute"]);
        permission = { req, requests, decisions: [] };
        write(update("agent_thought_chunk", { content: { type: "text", text: "thinking Bearer dummy-role-" } }),
          update("agent_thought_chunk", { content: { type: "text", text: "secret" } }));
        nextPermission();
        return;
      }
      write(message("ok"), complete(req.id));
      break;
    }
    default:
      if (permission?.call && req.id === permission.call.toolCallId) {
        const { call, decisions } = permission;
        const choice = req.result.outcome.optionId ?? "cancelled";
        decisions.push(choice);
        write(update("tool_call_update", { ...call, status: choice === "allow" ? "completed" : "failed", rawOutput: "Bearer dummy-role-secret" }));
        nextPermission();
      } else if (req.method) write({ id: req.id, error: { code: -32601, message: "Method not implemented by the fake" } });
  }
}
createInterface({ input: process.stdin, terminal: false }).on("line", (line) => {
  void handle(JSON.parse(line)).catch(() => process.exit(4));
});
