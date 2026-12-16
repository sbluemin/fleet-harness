import { spawn } from "node:child_process";

import { expect, it } from "vitest";

import { createAntigravityRuntime } from "../src/antigravity/index.js";
import type { RuntimeEvent } from "../src/canonical/index.js";

// Use the actual child boundary and stdio framing, without a model, account or shell.
const fakeAgy = String.raw`
const readline = require("node:readline");
const write = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
const update = (update) => write({ method: "session/update", params: { sessionId: "fixture", update } });
let prompt;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { method, id, error, result } = JSON.parse(line);
  if (method === "initialize") write({ id, result: { protocolVersion: 1 } });
  if (method === "session/new") write({ id, result: { sessionId: "fixture", configOptions: [{ id: "model", currentValue: "fixture-model" }] } });
  if (method === "session/prompt") {
    prompt = id;
    write({ id: "unexpected-approval", method: "session/request_permission", params: {
      sessionId: "fixture", toolCall: { toolCallId: "unexpected", name: "another_tool" },
      options: [{ kind: "allow_once", optionId: "allow" }, { kind: "reject_once", optionId: "deny" }],
    } });
  }
  if (id === "unexpected-approval") {
    if (error?.code !== -32601 || result !== undefined) process.exit(2);
    update({ sessionUpdate: "tool_call", toolCallId: "command", name: "run_command", status: "in_progress" });
    update({ sessionUpdate: "tool_call_update", toolCallId: "command", status: "completed", rawOutput: "marker" });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Read marker." } });
    write({ id: prompt, result: { stopReason: "end_turn" } });
  }
});
`;

it("launches agy in Turbo and streams the tool and answer without a Fleet permission decision", async () => {
  const childPids = new Set<number | undefined>();
  const runtime = createAntigravityRuntime({
    geminiDir: process.cwd(),
    executable: { command: "fixture-agy", prefixArgs: [] },
    env: { agy_cli_disable_auto_update: "false", KEEP_ME: "1", Google_Api_Key: "wrong", GEMINI_API_KEY: "wrong", CLAUDE_CONFIG_DIR: "wrong", ANTHROPIC_API_KEY: "wrong" },
    spawnProcess: ({ command, args, cwd, env }) => {
      expect(command).toBe("fixture-agy");
      expect(args).toEqual(["acp", "--dangerously-skip-permissions", "--gemini-dir", process.cwd()]);
      expect(env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
      expect(env.agy_cli_disable_auto_update).toBeUndefined();
      expect(env.KEEP_ME).toBe("1");
      expect(Object.values(env)).not.toContain("wrong");
      const child = spawn(process.execPath, ["-e", fakeAgy], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
      childPids.add(child.pid);
      return child;
    },
  });
  const session = await runtime.open({ model: "fixture-model", cwd: process.cwd() });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_000);
  try {
    const other = await runtime.open({ model: "fixture-model", cwd: process.cwd() });
    await other.close();
    expect(childPids.size).toBe(2);
    await session.send({ id: "turn", content: "Read marker.", signal: controller.signal });
    const events: RuntimeEvent[] = [];
    for await (const event of session.events) {
      events.push(event);
      if (event.kind === "turn-ended") break;
    }
    expect(events.map(({ kind }) => kind)).toEqual(["input-started", "tool-start", "tool-update", "tool-end", "text", "turn-ended"]);
    expect(events).toContainEqual(expect.objectContaining({
      kind: "tool-start", turnId: "turn", call: { id: "command", tool: { source: "builtin", name: "run_command" } },
    }));
    expect(events.at(-1)).toMatchObject({ kind: "turn-ended", turnId: "turn", result: { status: "success", answer: "Read marker." } });
  } finally {
    clearTimeout(timer);
    await session.close();
  }
});
