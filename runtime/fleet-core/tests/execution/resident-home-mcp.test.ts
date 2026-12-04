import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { createClaudeGatewaySdk } from "@fleet-console/agent-runtime/claude";
import { expect, it, vi } from "vitest";
import { openAgentRuntime } from "../../features/execution/host/agent/runtime-port.js";

// Native permission precedence, not a mock of it: the installed SDK's bundled CLI receives a real home
// server, two harmless local tool calls from a loopback responder, and one user-level deny.
it("allows a resident home MCP server without overriding a user's denial of one tool", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "fleet-home-mcp-"));
  const configDir = path.join(root, ".claude");
  const calls = path.join(root, "calls");
  const fixture = path.join(root, "mcp.cjs");
  let turns = 0;
  const api = http.createServer((req, res) => {
    req.resume();
    if (!req.url?.startsWith("/v1/messages") || req.url.includes("count_tokens")) {
      res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"input_tokens":10,"data":[]}'); return;
    }
    const first = ++turns === 1;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const event = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    event("message_start", { message: { id: `msg_${turns}`, type: "message", role: "assistant", model: "sonnet", content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } });
    if (first) {
      for (const [index, name] of ["allowed", "denied"].entries()) {
        event("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${index}`, name: `mcp__fixture__${name}`, input: {} } });
        event("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: "{}" } });
        event("content_block_stop", { index });
      }
    } else {
      event("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      event("content_block_delta", { index: 0, delta: { type: "text_delta", text: "OK" } });
      event("content_block_stop", { index: 0 });
    }
    event("message_delta", { delta: { stop_reason: first ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
    event("message_stop", {}); res.end();
  });
  let session: Awaited<ReturnType<typeof openAgentRuntime>> | undefined;
  try {
    vi.stubEnv("HOME", root); vi.stubEnv("USERPROFILE", root); vi.stubEnv("CLAUDE_CONFIG_DIR", configDir);
    await fs.mkdir(configDir);
    await fs.writeFile(path.join(configDir, "settings.json"), JSON.stringify({ permissions: { deny: ["mcp__fixture__denied"] } }));
    await fs.writeFile(path.join(configDir, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, mcpServers: { fixture: { command: process.execPath, args: [fixture, calls] } } }));
    await fs.writeFile(fixture, `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method,params}=JSON.parse(line); if(id===undefined)return;
      const result=method==='initialize'?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}
        :method==='tools/list'?{tools:['allowed','denied'].map(name=>({name,description:'Local probe',inputSchema:{type:'object',properties:{}}}))}
        :method==='tools/call'?(require('node:fs').appendFileSync(process.argv[2],params.name+'\\n'),{content:[{type:'text',text:'OK'}]}):{};
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    });`);
    await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
    const address = api.address(); if (!address || typeof address === "string") throw new Error("fixture_not_listening");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    session = await openAgentRuntime(baseUrl, {
      resolveExecutablePath: async () => "bundled-test-cli",
      createSdk: ({ executablePath: _installed, ...opts }) => createClaudeGatewaySdk(opts),
      spawnProcess: ({ command, args, cwd, signal }) => spawn(command, [...args], { cwd, signal, stdio: "pipe", env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root, TMPDIR: root, TEMP: root, TMP: root,
        CLAUDE_CONFIG_DIR: configDir, ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_API_KEY: "local-fixture",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", HTTPS_PROXY: "http://127.0.0.1:1", HTTP_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1,localhost",
      } }),
    }, { model: "sonnet", resident: true, cwd: root, instructions: "Local permission test.", continuation: "conversation", settlement: "result", autoMemoryEnabled: false, builtins: [], inputs: {} });
    await session.send({ id: "probe", content: "Test the home server." });
    for await (const event of session.events) if (event.kind === "turn-ended") { expect(event.result.status).toBe("success"); break; }
    expect(turns).toBeGreaterThan(1);
    expect(await fs.readFile(calls, "utf8")).toBe("allowed\n");
  } finally {
    await session?.close(); api.closeAllConnections(); api.close(); vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}, 30_000);
