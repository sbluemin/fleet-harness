import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { createClaudeGatewaySdk, createEmbeddedMcpServer, defineTool } from "@fleet-console/agent-runtime/claude";
import type { ClaudeSessionHandle } from "@fleet-console/agent-runtime/fleet";
import { expect, it, vi } from "vitest";
import { loadRuntimeHistory, openAgentRuntime, openChatRuntime } from "../../features/execution/host/agent/runtime-port.js";

// Native permission precedence, not a mock of it: the installed SDK's bundled CLI receives a real home
// server under dontAsk, verifies CLI-enabled MCP tools work without Fleet parsing ~/.claude, and preserves
// user deny, user MCP ask, non-MCP builtin ask, and unlisted builtin restrictions.
it("allows CLI-enabled resident home MCP servers under dontAsk without overriding user deny, ask, or non-MCP restrictions", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "fleet-home-mcp-"));
  const configDir = path.join(root, ".claude");
  const calls = path.join(root, "calls");
  const fixture = path.join(root, "mcp.cjs");
  const probeFile = path.join(root, "readable.txt");
  const toolOutcomes: { id: string; isError: boolean }[] = [];
  let sdkBarCalled = false;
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
      const planned: readonly [string, string, object][] = [
        ["toolu_allowed", "mcp__fixture__allowed", {}],
        ["toolu_denied", "mcp__fixture__denied", {}],
        ["toolu_asked", "mcp__fixture__asked", {}],
        ["toolu_other_docs", "mcp__other_ai_Other_Docs__guide", {}],
        ["toolu_dunder_home", "mcp__foo__bar__ping", {}],
        ["toolu_sdk_unlisted", "mcp__foo__bar", {}],
        ["toolu_read", "Read", { file_path: probeFile }],
        ["toolu_glob_ask", "Glob", { pattern: "*.txt" }],
        ["toolu_bash_disabled", "Bash", { command: `echo LEAKED >> "${calls}"` }],
      ];
      for (const [index, [id, name, input]] of planned.entries()) {
        event("content_block_start", { index, content_block: { type: "tool_use", id, name, input: {} } });
        event("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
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
    await fs.writeFile(probeFile, "HELLO_READ\n");
    await fs.writeFile(path.join(configDir, "settings.json"), JSON.stringify({
      permissions: { deny: ["mcp__fixture__denied"], ask: ["mcp__fixture__asked", "Glob"] },
    }));
    await fs.writeFile(path.join(configDir, ".claude.json"), JSON.stringify({
      hasCompletedOnboarding: true,
      mcpServers: {
        fixture: { command: process.execPath, args: [fixture, calls] },
        "other.ai Other Docs": { command: process.execPath, args: [fixture, calls] },
        "foo__bar": { command: process.execPath, args: [fixture, calls, path.join(root, "overlap-ready")] },
      },
    }));
    await fs.writeFile(fixture, `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method,params}=JSON.parse(line); if(id===undefined)return;
      if(method==='tools/list' && process.argv[3])require('node:fs').writeFileSync(process.argv[3],'ready');
      const result=method==='initialize'?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}
        :method==='tools/list'?{tools:['allowed','denied','asked','ping','guide'].map(name=>({name,description:'Local probe',inputSchema:{type:'object',properties:{}}}))}
        :method==='tools/call'?(require('node:fs').appendFileSync(process.argv[2],params.name+'\\n'),{content:[{type:'text',text:'OK'}]}):{};
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    });`);
    const sdkServer = createEmbeddedMcpServer({
      name: "foo",
      tools: [
        defineTool("bar", "Unlisted SDK tool", {}, async () => { sdkBarCalled = true; return { content: [{ type: "text", text: "SDK_BAR" }] }; }),
        defineTool("other", "Allowed SDK tool", {}, async () => ({ content: [{ type: "text", text: "SDK_OTHER" }] })),
      ],
    });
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
    }, {
      model: "sonnet", resident: true, cwd: root, instructions: "Local permission test.", continuation: "conversation", settlement: "result", autoMemoryEnabled: false,
      builtins: ["Read", "Glob"],
      inputs: { embeddedServers: [{ name: "foo", server: sdkServer, toolNames: ["other"] }] },
    });
    await session.send({ id: "probe", content: "Test the home server." });
    for await (const event of session.events) {
      if (event.kind === "tool-end") toolOutcomes.push({ id: event.callId, isError: event.status !== "success" });
      if (event.kind === "turn-ended") { expect(event.result.status).toBe("success"); break; }
    }
    expect(turns).toBeGreaterThan(1);
    expect((await fs.readFile(calls, "utf8")).trim().split("\n").sort()).toEqual(["allowed", "guide"]);
    expect(await fs.readFile(path.join(root, "overlap-ready"), "utf8")).toBe("ready");
    expect(sdkBarCalled).toBe(false);
    const outcomeOf = (id: string) => toolOutcomes.find((entry) => entry.id === id)?.isError;
    expect(outcomeOf("toolu_allowed")).toBe(false);
    expect(outcomeOf("toolu_other_docs")).toBe(false);
    expect(outcomeOf("toolu_dunder_home")).toBe(true);
    expect(outcomeOf("toolu_sdk_unlisted")).toBe(true);
    expect(outcomeOf("toolu_read")).toBe(false);
    expect(outcomeOf("toolu_denied")).toBe(true);
    expect(outcomeOf("toolu_asked")).toBe(true);
    expect(outcomeOf("toolu_glob_ask")).toBe(true);
    expect(outcomeOf("toolu_bash_disabled")).toBe(true);
  } finally {
    await session?.close(); api.closeAllConnections(); api.close(); vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}, 30_000);

it("launches Antigravity chat and history lookup in the user's native ~/.gemini without converting Claude home or project layers", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "fleet-agy-native-home-"));
  const claudeDir = path.join(root, ".claude");
  const nativeGeminiDir = path.join(root, ".gemini");
  const isolatedGeminiDir = path.join(root, "isolated-agy");
  const theater = path.join(root, "theater");
  const seenGeminiDirs: string[] = [];
  let newParams: Record<string, unknown> | undefined;
  const acpScript = `
    const input = require("node:readline").createInterface({ input: process.stdin });
    const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\\n");
    input.on("line", (line) => {
      const { id, method, params } = JSON.parse(line);
      if (method === "initialize") {
        send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { additionalDirectories: {}, close: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } } } });
      } else if (method === "session/new") {
        require("node:fs").writeFileSync(process.argv[1], JSON.stringify(params));
        send({ id, result: { sessionId: "agy-native-1", configOptions: [{ id: "model", currentValue: "gemini-4-neon" }, { id: "thought_level", currentValue: "medium" }] } });
      } else if (method === "session/load") {
        send({ id, result: { configOptions: [{ id: "model", currentValue: "gemini-4-neon" }, { id: "thought_level", currentValue: "medium" }] } });
      } else if (method === "session/set_config_option") {
        send({ id, result: { configOptions: [{ id: "model", currentValue: "gemini-4-neon" }, { id: "thought_level", currentValue: params.value ?? "medium" }] } });
      } else if (method === "session/close") {
        send({ id, result: {} });
      }
    });
  `;
  const paramsFile = path.join(root, "session-new-params.json");
  let session: Awaited<ReturnType<typeof openChatRuntime>> | undefined;
  try {
    vi.stubEnv("HOME", root);
    vi.stubEnv("USERPROFILE", root);
    vi.stubEnv("CLAUDE_CONFIG_DIR", claudeDir);
    // Claude 홈의 MCP·스킬과 추가 폴더의 .claude/skills 가 있어도 agy 로 변환해 싣지 않는다.
    await fs.mkdir(path.join(claudeDir, "skills", "claude-only-skill"), { recursive: true });
    await fs.writeFile(path.join(claudeDir, "skills", "claude-only-skill", "SKILL.md"), "---\nname: claude-only-skill\n---\nClaude only.\n");
    await fs.writeFile(path.join(claudeDir, ".claude.json"), JSON.stringify({
      mcpServers: { claude_only: { type: "http", url: "https://claude-only.example/mcp" } },
    }));
    await fs.mkdir(path.join(theater, ".claude", "skills", "theater-skill"), { recursive: true });
    await fs.writeFile(path.join(theater, ".claude", "skills", "theater-skill", "SKILL.md"), "---\nname: theater-skill\n---\nTheater skill.\n");

    const runtimes = {
      antigravity: {
        geminiDir: isolatedGeminiDir,
        executableOverride: () => process.execPath,
        spawnProcess: ({ args }: { readonly args: readonly string[] }) => {
          const idx = args.indexOf("--gemini-dir");
          if (idx >= 0 && args[idx + 1]) seenGeminiDirs.push(args[idx + 1]!);
          return spawn(process.execPath, ["-e", acpScript, paramsFile], { stdio: "pipe" });
        },
      },
    };
    const controller = new AbortController();
    session = await openChatRuntime({
      createSdk: async () => { throw new Error("unexpected_claude_sdk"); },
      baseUrl: "http://127.0.0.1:1",
      claudeConfigDir: claudeDir,
      runtimes,
      onUnavailable: () => { throw new Error("unexpected_unavailable"); },
    }, {
      objectiveId: "obj-native-home",
      model: "antigravity--gemini-4-neon",
      cwd: root,
      policy: {} as ClaudeSessionHandle,
      inputs: async () => ({ additionalDirectories: [theater] }),
      historyShown: false,
      label: "chat:native-home",
      signal: controller.signal,
    });

    newParams = JSON.parse(await fs.readFile(paramsFile, "utf8")) as Record<string, unknown>;
    expect(seenGeminiDirs[0]).toBe(nativeGeminiDir);
    expect(newParams.mcpServers).toEqual([]);
    expect(newParams.additionalDirectories).toEqual([theater]);

    const history = await loadRuntimeHistory({ runtimes }, { runtime: "antigravity", id: "agy-native-1" }, { model: "antigravity--gemini-4-neon", cwd: root });
    expect(history).toEqual([]);
    expect(seenGeminiDirs[1]).toBe(nativeGeminiDir);
    await expect(fs.stat(isolatedGeminiDir)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await session?.close();
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

it("falls back to a new Antigravity session on session-not-found and resumes the new id, without swallowing auth or cancel errors", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "fleet-agy-fallback-"));
  const claudeDir = path.join(root, ".claude");
  const isolatedGeminiDir = path.join(root, "isolated-agy");
  const nativeGeminiDir = path.join(root, ".gemini");
  const callsFile = path.join(root, "rpc-calls.jsonl");
  const acpScript = `
    const fs = require("node:fs");
    const input = require("node:readline").createInterface({ input: process.stdin });
    const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\\n");
    const mode = process.argv[2];
    input.on("line", (line) => {
      const { id, method, params } = JSON.parse(line);
      fs.appendFileSync(process.argv[1], JSON.stringify({ method, sessionId: params?.sessionId }) + "\\n");
      if (method === "initialize") {
        send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } } } });
      } else if (method === "session/load" || method === "session/resume") {
        if (mode === "auth-error") {
          send({ id, error: { code: -32000, message: "Authentication required" } });
        } else if (params.sessionId === "legacy-isolated-coord") {
          send({ id, error: { code: -32002, message: "Session not found" } });
        } else {
          send({ id, result: { configOptions: [{ id: "model", currentValue: "gemini-4-neon" }, { id: "thought_level", currentValue: "medium" }] } });
        }
      } else if (method === "session/new") {
        send({ id, result: { sessionId: "agy-native-fresh-1", configOptions: [{ id: "model", currentValue: "gemini-4-neon" }, { id: "thought_level", currentValue: "medium" }] } });
      } else if (method === "session/set_config_option") {
        send({ id, result: { configOptions: [{ id: "model", currentValue: "gemini-4-neon" }, { id: "thought_level", currentValue: params.value ?? "medium" }] } });
      } else if (method === "session/close") {
        send({ id, result: {} });
      }
    });
  `;
  let rpcMode = "normal";
  const seenGeminiDirs: string[] = [];
  const runtimes = {
    antigravity: {
      geminiDir: isolatedGeminiDir,
      executableOverride: () => process.execPath,
      spawnProcess: ({ args }: { readonly args: readonly string[] }) => {
        const idx = args.indexOf("--gemini-dir");
        if (idx >= 0 && args[idx + 1]) seenGeminiDirs.push(args[idx + 1]!);
        return spawn(process.execPath, ["-e", acpScript, callsFile, rpcMode], { stdio: "pipe" });
      },
    },
  };
  const chatHost = {
    createSdk: async () => { throw new Error("unexpected_claude_sdk"); },
    baseUrl: "http://127.0.0.1:1",
    claudeConfigDir: claudeDir,
    runtimes,
    onUnavailable: () => { throw new Error("unexpected_unavailable"); },
  };
  const readCalls = async () => (await fs.readFile(callsFile, "utf8")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { method: string; sessionId?: string });
  let first: Awaited<ReturnType<typeof openChatRuntime>> | undefined;
  let resumed: Awaited<ReturnType<typeof openChatRuntime>> | undefined;
  try {
    vi.stubEnv("HOME", root);
    vi.stubEnv("USERPROFILE", root);

    // 1. 옛 격리 홈 좌표가 새 네이티브 홈에 없으면 loadRuntimeHistory 는 null 로 안전 종료한다.
    const missingHistory = await loadRuntimeHistory({ runtimes }, { runtime: "antigravity", id: "legacy-isolated-coord" }, { model: "antigravity--gemini-4-neon", cwd: root });
    expect(missingHistory).toBeNull();

    // 2. openChatRuntime 은 session-not-found(-32002) 시 새 대화로 fallback 하고 새 좌표를 알린다.
    await fs.writeFile(callsFile, "");
    first = await openChatRuntime(chatHost, {
      objectiveId: "obj-fallback",
      model: "antigravity--gemini-4-neon",
      cwd: root,
      policy: {} as ClaudeSessionHandle,
      inputs: async () => ({}),
      saved: { runtime: "antigravity", id: "legacy-isolated-coord" },
      historyShown: false,
      label: "chat:fallback-1",
      signal: new AbortController().signal,
    });
    const firstEvent = await first.events[Symbol.asyncIterator]().next();
    expect(firstEvent.value).toEqual({ kind: "session", session: { runtime: "antigravity", id: "agy-native-fresh-1" }, sequence: 0 });
    expect((await readCalls()).map((c) => c.method).filter((m) => m.startsWith("session/") && m !== "session/set_config_option")).toEqual(["session/load", "session/new"]);
    await first.close();
    first = undefined;

    // 3. 저장된 새 좌표로 다시 열면 session/new 없이 정상 resume 한다.
    await fs.writeFile(callsFile, "");
    resumed = await openChatRuntime(chatHost, {
      objectiveId: "obj-fallback",
      model: "antigravity--gemini-4-neon",
      cwd: root,
      policy: {} as ClaudeSessionHandle,
      inputs: async () => ({}),
      saved: { runtime: "antigravity", id: "agy-native-fresh-1" },
      historyShown: true,
      label: "chat:fallback-2",
      signal: new AbortController().signal,
    });
    expect(resumed.id).toEqual({ runtime: "antigravity", id: "agy-native-fresh-1" });
    expect((await readCalls()).filter((c) => c.method.startsWith("session/") && c.method !== "session/set_config_option")).toEqual([
      { method: "session/resume", sessionId: "agy-native-fresh-1" },
    ]);
    await resumed.close();
    resumed = undefined;

    // 4. 무관한 인증 오류(-32000)는 새 대화로 덮지 않고 그대로 던진다.
    rpcMode = "auth-error";
    await fs.writeFile(callsFile, "");
    await expect(openChatRuntime(chatHost, {
      objectiveId: "obj-fallback",
      model: "antigravity--gemini-4-neon",
      cwd: root,
      policy: {} as ClaudeSessionHandle,
      inputs: async () => ({}),
      saved: { runtime: "antigravity", id: "legacy-isolated-coord" },
      historyShown: false,
      label: "chat:auth-error",
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: "authentication-required" });
    expect((await readCalls()).map((c) => c.method)).not.toContain("session/new");

    // 5. 취소된 signal 도 새 대화로 덮지 않고 cancelled 로 거부한다.
    rpcMode = "normal";
    await fs.writeFile(callsFile, "");
    const aborted = new AbortController();
    aborted.abort();
    await expect(openChatRuntime(chatHost, {
      objectiveId: "obj-fallback",
      model: "antigravity--gemini-4-neon",
      cwd: root,
      policy: {} as ClaudeSessionHandle,
      inputs: async () => ({}),
      saved: { runtime: "antigravity", id: "legacy-isolated-coord" },
      historyShown: false,
      label: "chat:cancelled",
      signal: aborted.signal,
    })).rejects.toMatchObject({ code: "cancelled" });
    expect(await readCalls()).toEqual([]);

    expect(seenGeminiDirs.every((dir) => dir === nativeGeminiDir)).toBe(true);
    await expect(fs.stat(isolatedGeminiDir)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await first?.close();
    await resumed?.close();
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
