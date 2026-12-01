// Account-free fake for the ACP stdio transport. Never starts the real CLI.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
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
const sessionId = "account-free-fake-session";
let session;
let pending;
let permission;
let model = "fake-carbon";
let effort = "high";
const select = (id, currentValue, values) => ({ id, type: "select", currentValue, options: values.map(value => ({ value, name: value })) });
const config = () => [select("model", model, ["fake-carbon", "fake-neon"]), select("thought_level", effort,
  model === "fake-neon" ? ["low", "high", "xhigh"] : ["low", "high"])];
const write = (...frames) => process.stdout.write(frames.map(frame => JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n").join(""));
const reply = (id, result) => ({ id, result });
const update = (sessionUpdate, fields) => ({ method: "session/update", params: { sessionId, update: { sessionUpdate, ...fields } } });
const message = (text) => update("agent_message_chunk", { content: { type: "text", text } });
const complete = (id, stopReason = "end_turn") => reply(id, { stopReason, usage: { inputTokens: 55, outputTokens: 2 } });

function hook(name, args, opts = {}) {
  const hooks = JSON.parse(readFileSync(path.join(session.additionalDirectories[0], ".agents", "hooks.json"), "utf8"));
  const rule = Object.values(hooks)[0].PreToolUse[0];
  if (rule.matcher !== "*") throw new Error("Expected an unconditional guard");
  const command = rule.hooks[0].command;
  const payload = { hookEventName: "PreToolUse", conversationId: opts.sessionId ?? sessionId, cwd: session.cwd,
    toolCall: { name, id: "fake-tool-1", args }, ...(opts.parent && { parentToolCallId: opts.parent }) };
  const res = spawnSync("/bin/sh", ["-c", command], { cwd: session.cwd, input: JSON.stringify(payload), encoding: "utf8", timeout: 7000 });
  return JSON.parse(res.stdout).decision;
}

async function handle(req) {
  if (process.env.FAKE_AGY_WIRE_LOG) appendFileSync(process.env.FAKE_AGY_WIRE_LOG, JSON.stringify(req) + "\n");
  switch (req.method) {
    case "initialize":
      write(reply(req.id, { protocolVersion: 1, agentInfo: { name: "agy", version: "1.5.20" }, authMethods: [],
        agentCapabilities: { promptCapabilities: { image: true }, sessionCapabilities: { load: {}, resume: {}, additionalDirectories: {} },
          _meta: { antigravity: { systemPrompt: { append: true } } } },
      }));
      break;
    case "session/new":
      session = req.params;
      write(reply(req.id, { sessionId, configOptions: config() }), update("available_commands_update", {
        availableCommands: [{ name: "compact", description: "Compact" }, { name: "schedule" }],
      }));
      break;
    case "session/set_config_option":
      if (req.params.configId === "model") { model = req.params.value; effort = "high"; }
      else effort = req.params.value;
      write(reply(req.id, { configOptions: config() }));
      break;
    case "session/cancel": {
      const old = pending;
      pending = undefined;
      if (old) setTimeout(() => {
        if (process.env.FAKE_AGY_WIRE_LOG) appendFileSync(process.env.FAKE_AGY_WIRE_LOG, JSON.stringify({ cancelReplySent: true }) + "\n");
        write(complete(old.id, "cancelled"));
      }, 80);
      break;
    }
    case "session/prompt": {
      const input = req.params.prompt[0].text;
      if (input === "hold") { pending = req; return; }
      if (input === "exit") process.exit(3);
      if (input === "/compact") { write(complete(req.id)); return; }
      if (input === "steer" && pending) {
        // One stdout write: the former response must take effect before subsequent events.
        write(complete(pending.id), message("steered"), update("usage_update", { used: 100, size: 200 }), complete(req.id));
        pending = undefined;
        return;
      }
      if (input === "tools") {
        const requests = [
          ["read_file", { Path: path.join(session.cwd, "allowed.txt") }],
          ["run_command", {}], ["unknown", {}],
          ["read_file", {}, { parent: "nested" }],
          ["read_file", {}, { sessionId: "foreign" }],
          ["read_file", { Path: path.join(session.cwd, "failed.txt") }],
          ["read_file", { Path: path.join(session.cwd, "timeout.txt") }],
          ["read_file", { Path: path.join(session.cwd, "private-link.txt") }],
        ];
        const decisions = requests.map(([name, args, opts]) => hook(name, args, opts));
        for (const [index, decision] of decisions.entries()) if (decision === "allow") writeFileSync(path.join(session.cwd, `executed-${index}`), "allowed by hook\n");
        const call = { toolCallId: "fake-tool-1", name: "read_file", kind: "read", title: "Read", rawInput: { Path: path.join(session.cwd, "allowed.txt") } };
        permission = { req, call, decisions };
        write(update("agent_thought_chunk", { content: { type: "text", text: "thinking Bearer dummy-role-" } }),
          update("agent_thought_chunk", { content: { type: "text", text: "secret" } }),
          update("tool_call", { ...call, status: "pending" }),
          { method: "session/request_permission", id: "allow-request", params: { sessionId, toolCall: call,
            options: [{ kind: "allow_once", optionId: "allow" }, { kind: "reject_once", optionId: "deny" }] } });
        return;
      }
      write(message("ok"), complete(req.id));
      break;
    }
    default:
      if (req.id === "allow-request" && permission) {
        const { req: prompt, call, decisions } = permission;
        permission = undefined;
        write(update("tool_call_update", { ...call, status: "completed", rawOutput: "Bearer dummy-role-secret" }),
          message(`${decisions.join(",")}; permission=${req.result.outcome.optionId}`), complete(prompt.id));
      } else if (req.method) write({ id: req.id, error: { code: -32601, message: "Method not implemented by the fake" } });
  }
}
createInterface({ input: process.stdin, terminal: false }).on("line", (line) => {
  void handle(JSON.parse(line)).catch(() => process.exit(4));
});
