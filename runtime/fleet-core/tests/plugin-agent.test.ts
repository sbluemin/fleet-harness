import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClaudeGatewayMessage, ClaudeGatewaySdk, ClaudeGatewayTurn } from "@fleet-console/agent-runtime/claude";
import { createConsoleResidentAgentHost } from "../features/execution/host/agent/console-resident.js";
import { createPluginAgentHost } from "../features/execution/host/agent/plugin-agent.js";
import type { AgentEvent } from "../features/execution/shared/agent.js";

const roots: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });

function sdk(startTurn: (turn: ClaudeGatewayTurn) => Promise<unknown>) { return { startTurn: vi.fn(startTurn), dispose: vi.fn(async () => undefined) } as unknown as ClaudeGatewaySdk; }
function run(messages: readonly ClaudeGatewayMessage[]) { return { close() {}, getContextUsage: async () => null, async *[Symbol.asyncIterator]() { yield* messages; } }; }
const options = { model: "sonnet", systemPrompt: "test", continuation: "conversation" as const, settlement: "result" as const };

describe("Console-owned plugin Agent", () => {
  it("owns isolated execution, tool scope, continuation, redaction and cleanup", async () => {
    const previousCaller = process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID;
    process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID = "inherited-parent-objective";
    let root!: string; let executable: string | undefined; let autoCompactWindow: number | undefined; let childEnv: Readonly<Record<string, string | undefined>> | undefined; const events: AgentEvent[] = []; const turns: ClaudeGatewayTurn[] = [];
    const engine = sdk(async turn => { turns.push(turn); return run([
      { type: "system", subtype: "init", session_id: "private-child" },
      { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: `Read ${turn.cwd}/file` } } },
      // 같은 세션 안의 압축 — 경계가 이벤트로 나가고, 대화 크기는 턴 합계가 아니라 마지막 호출의 입력이다.
      { type: "assistant", message: { content: [], usage: { input_tokens: 10, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 0 } } },
      { type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 90_010, post_tokens: 3_000 } },
      { type: "assistant", message: { content: [], usage: { input_tokens: 4_000 } } },
      { type: "result", is_error: false, usage: { input_tokens: 94_010, output_tokens: 5 } },
    ]); });
    const host = createPluginAgentHost({ baseUrl: () => "http://127.0.0.1:1/api/v1/ai-gateway", resolveExecutablePath: async () => "/installed/claude", createSdk: async (sdkOptions) => { root = sdkOptions.tempRoot!; executable = sdkOptions.executablePath; autoCompactWindow = sdkOptions.modelAutoCompactWindows?.["sonnet[1m]"]; childEnv = sdkOptions.env; roots.push(root); return engine; } });
    try {
    await expect(host.createSession({ ...options, callerSessionId: "commodore:forbidden" } as never)).rejects.toThrow("agent_caller_session_invalid");
    // 쓰기 도구는 도구 제한을 푼 사령관(workspace 정책 호스트)만 받는다 — 플러그인 호스트는 거절한다.
    for (const builtin of ["Write", "Agent"]) await expect(host.createSession({ ...options, tools: { builtins: [builtin] } } as never)).rejects.toThrow("agent_builtin_not_allowed");
    const session = await host.createSession({ ...options, compactAt: 150_000, tools: { builtins: ["WebFetch"], custom: [{ name: "draft", tools: [{ name: "read", description: "Read only this draft", inputSchema: { type: "object", properties: {}, additionalProperties: false }, execute: async () => ({ content: [{ type: "text", text: "draft" }] }) }] }] }, onEvent: event => events.push(event) });
    await session.send("one");
    expect(childEnv?.FLEET_CONSOLE_WORKSPACE_SESSION_ID).toBeUndefined();
    const imageInput = [{ type: "text" as const, text: "two" }, { type: "image" as const, source: { type: "base64" as const, media_type: "image/png" as const, data: "iVBORw0KGgo=" } }];
    await session.send(imageInput);
    expect(turns[1]!.prompt).toEqual(imageInput);
    await expect(session.send([{ type: "image", source: { type: "url", url: "file:///private" } }] as never)).rejects.toThrow("Message required");
    expect(turns[0]).toMatchObject({ tools: ["WebFetch"], allowedTools: ["WebFetch", "mcp__draft__read"], permissionMode: "dontAsk" });
    expect(Object.keys(turns[0]!.mcpServers!)).toEqual(["draft"]);
    expect(turns[1]!.resume).toBe("private-child");
    expect(turns[0]!.cwd).toBe(root);
    expect(turns[1]!.cwd).toBe(root);
    // SDK 동봉 바이너리가 아니라 설치된 Claude Code로 뜬다 — 새 모델은 동봉본이 모르는 버전에서 400이 난다.
    expect(executable).toBe("/installed/claude");
    // 세션이 고른 지점(150k)이 카탈로그 Auto보다 이르면 그 지점에 예약 33k를 더한 창이 그 모델 키에 실린다.
    expect(autoCompactWindow).toBe(183_000);
    expect(events).toContainEqual({ kind: "compacted", trigger: "auto", preTokens: 90_010, postTokens: 3_000 });
    expect(events).toContainEqual(expect.objectContaining({ kind: "result", usage: { inputTokens: 94_010, outputTokens: 5, contextTokens: 4_000 } }));
    expect((await fs.stat(root)).isDirectory()).toBe(true);
    expect(JSON.stringify(events)).not.toContain(root);
    expect(JSON.stringify(events)).not.toContain("private-child");

    // Gateway 모델(500k)은 요청 지점(204k)이 Auto보다 이르므로 그 지점에 예약 33k를 더한 창을 싣는다. 토큰은 다시 스케일하지 않는다.
    const gatewayEvents: AgentEvent[] = [];
    let gatewayTurn: ClaudeGatewayTurn | undefined;
    const gatewayEngine = sdk(async (turn) => { gatewayTurn = turn; return run([
      { type: "assistant", message: { content: [], usage: { input_tokens: 100_000 } } },
      { type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 167_100, post_tokens: 3_000 } },
      { type: "result", is_error: false, usage: { input_tokens: 100_000, output_tokens: 5 } },
    ]); });
    let gatewayWindow: number | undefined = -1;
    const gatewayHost = createPluginAgentHost({ baseUrl: () => "http://127.0.0.1:1", createSdk: async (sdkOptions) => { roots.push(sdkOptions.tempRoot!); gatewayWindow = sdkOptions.modelAutoCompactWindows?.["claude-gateway--codex--gpt-6-luna[1m]"]; return gatewayEngine; } });
    const gatewaySession = await gatewayHost.createSession({ ...options, model: "codex--gpt-6-luna", compactAt: 204_000, tools: { builtins: ["Read"] }, onEvent: event => gatewayEvents.push(event) });
    await gatewaySession.send("one");
    // 내장 Read는 요청한 세션에만 실리고, 위의 WebFetch 세션에는 더해지지 않는다.
    expect(gatewayTurn).toMatchObject({ tools: ["Read"], allowedTools: ["Read"], permissionMode: "dontAsk" });
    expect(gatewayWindow).toBe(237_000);
    expect(gatewayEvents).toContainEqual({ kind: "compacted", trigger: "auto", preTokens: 167_100, postTokens: 3_000 });
    expect(gatewayEvents).toContainEqual(expect.objectContaining({ kind: "result", usage: { inputTokens: 100_000, outputTokens: 5, contextTokens: 3_000, context: { window: 500_000, compactAt: 204_000 } } }));
    await gatewayHost.dispose();

    await host.dispose(); await session.dispose();
    await expect(fs.stat(root)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(host.createSession(options)).rejects.toThrow("agent_host_disposed");
    } finally {
      if (previousCaller === undefined) delete process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID;
      else process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID = previousCaller;
    }
  });

  it("cancels a live turn without completing it, then allows another turn", async () => {
    let root!: string; const events: AgentEvent[] = []; let started!: () => void;
    const entered = new Promise<void>(r => { started = r; }); let release!: () => void;
    const held = new Promise<void>(r => { release = r; }); let calls = 0;
    const engine = sdk(async () => ++calls === 1 ? { close: release, getContextUsage: async () => null, async *[Symbol.asyncIterator]() { started(); await held; yield { type: "result", is_error: false }; } } : run([{ type: "result", is_error: false }]));
    const host = createPluginAgentHost({ baseUrl: () => "http://127.0.0.1:1", createSdk: async ({ tempRoot }) => { root = tempRoot!; roots.push(root); return engine; } });
    const session = await host.createSession({ ...options, onEvent: event => events.push(event) });
    const first = session.send("one"); await entered; session.cancel(); await first;
    expect(events).toEqual([{ kind: "cancelled" }]);
    await session.send("two"); expect(events.at(-1)).toMatchObject({ kind: "result", isError: false });
    await host.dispose();
  });

  it("loads the resident agy tool profile from a private additional root, never from the user home", async () => {
    const previousCaller = process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID;
    process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID = "inherited-parent-objective";
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "fleet-resident-agy-")); roots.push(root);
    vi.stubEnv("HOME", root); vi.stubEnv("USERPROFILE", root);
    const geminiDir = path.join(root, "fleet-agy");
    const nativeHome = path.join(root, ".gemini");
    const agentDir = path.join(nativeHome, "config", "agents");
    const profileReceipt = path.join(root, "observed-profile");
    let spawnedEnv: Readonly<Record<string, string | undefined>> | undefined;
    const host = createConsoleResidentAgentHost({
      baseUrl: () => "http://127.0.0.1:1", resolveExecutablePath: async () => { throw new Error("wrong backend"); },
      runtimes: { antigravity: { geminiDir, executableOverride: () => process.execPath, spawnProcess: ({ args, env }) => {
        spawnedEnv = env;
        expect(args[args.indexOf("--gemini-dir") + 1]).toBe(nativeHome);
        const name = args[args.indexOf("--agent") + 1];
        expect(name).toMatch(/^fleet-resident-/);
        expect(args).toContain("--process-per-session");
        return spawn(process.execPath, ["-e", `
          const fs = require("node:fs");
          const path = require("node:path");
          require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
            const { id, method, params } = JSON.parse(line);
            if (method === "session/new") {
              const profile = path.join(params.additionalDirectories.at(-1), ".agents", "agents", process.argv[1] + ".md");
              const text = fs.readFileSync(profile, "utf8");
              if (!text.includes('tools: ["read_file","run_command","write_file","edit_file"]') || !text.includes("inheritMcp: true")) process.exit(2);
              fs.writeFileSync(process.argv[2], profile);
            }
            const result = method === "initialize" ? { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { additionalDirectories: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } } }
              : { sessionId: "fixture", configOptions: [{ id: "model", currentValue: "gemini-4-neon" }, { id: "thought_level", currentValue: "medium" }] };
            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
          });`, name!, profileReceipt], { stdio: ["pipe", "pipe", "pipe"] });
      } } },
    });
    try {
      const session = await host.createSession({ ...options, model: "antigravity--gemini-4-neon", effort: "medium", cwd: root, callerSessionId: "commodore:comm-agy", workspace: { additionalDirectories: [], env: { FLEET_CONSOLE_WORKSPACE_SESSION_ID: "spoofed-by-plugin" } }, tools: { builtins: ["Read", "Bash", "Write", "Edit", "NotebookEdit", "Agent", "Task", "Workflow"] } });
      expect(spawnedEnv?.FLEET_CONSOLE_WORKSPACE_SESSION_ID).toBe("commodore:comm-agy");
      const profilePath = await fs.readFile(profileReceipt, "utf8");
      expect(profilePath).toContain(path.join(".agents", "agents", "fleet-resident-"));
      expect(profilePath.startsWith(nativeHome + path.sep)).toBe(false);
      await expect(fs.stat(agentDir)).rejects.toMatchObject({ code: "ENOENT" });
      await session.dispose();
      await expect(fs.stat(profilePath)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (previousCaller === undefined) delete process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID;
      else process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID = previousCaller;
      await host.dispose();
    }
  });

  it("keeps a resident Claude conversation in memory and never resumes or removes user-owned data", async () => {
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "fleet-resident-cwd-")); roots.push(dataRoot);
    const home = path.join(dataRoot, ".claude");
    vi.stubEnv("CLAUDE_CONFIG_DIR", home);
    await fs.mkdir(home);
    const original = JSON.stringify({ attribution: { commit: "", pr: "" } });
    await fs.writeFile(path.join(home, "settings.json"), original);
    const opened: Record<string, unknown>[] = []; const homes: unknown[] = []; const settingSources: unknown[] = []; let push: (message: ClaudeGatewayMessage) => void = () => undefined; let closeChild = () => {};
    // 자식 하나 — 보낸 말마다 스크립트가 답한다. 트랜스크립트는 Claude Code처럼 홈의 projects 아래에 쌓인다.
    let unread: string | undefined;
    let reply: (text: string, messageId?: string) => void = () => undefined;
    // 실제 SDK처럼 한 인스턴스의 슬롯은 하나이고 `close()`로만 돌아온다 — 스스로 끝난 자식도 닫지 않으면 다음 자식이 막힌다.
    const engine = (configDir: string) => { let slot = false; return { configDir, dispose: vi.fn(async () => undefined), openSession: vi.fn(async (request: Record<string, unknown>) => {
      if (slot) throw new Error("A turn or session is already running on this instance.");
      slot = true;
      opened.push(request);
      expect(request.persistSession).toBe(false);
      expect(request).not.toHaveProperty("resume");
      const queue: ClaudeGatewayMessage[] = []; let wake: (() => void) | null = null; let done = false;
      push = (message) => { queue.push(message); wake?.(); }; closeChild = () => { done = true; slot = false; wake?.(); };
      return { send: (input: unknown, options?: { messageId?: string }) => reply(typeof input === "string" ? input : JSON.stringify(input), options?.messageId), close: () => closeChild(), interrupt: async () => { if (unread) push({ type: "command_lifecycle", command_uuid: unread, state: "cancelled" }); push({ type: "result", is_error: true }); },
        async *[Symbol.asyncIterator]() { for (;;) { while (queue.length) yield queue.shift()!; if (done) return; await new Promise<void>((r) => { wake = r; }); wake = null; } } };
    }) } as unknown as ClaudeGatewaySdk; };
    let residentEnv: Readonly<Record<string, string | undefined>> | undefined;
    const hostFor = () => createConsoleResidentAgentHost({ baseUrl: () => "http://127.0.0.1:1", resolveExecutablePath: async () => "/installed/claude", createSdk: async (sdkOptions) => { expect(sdkOptions.executablePath).toBe("/installed/claude"); expect(sdkOptions.allowAmbientMcpServers).toBe(true); expect(sdkOptions.disableBundledSkills).toBe(true); expect(sdkOptions.skillOverrides).toEqual({ "plugin-authoring": "off" }); homes.push(sdkOptions.home); settingSources.push(sdkOptions.settingSources); residentEnv = sdkOptions.env; return engine((sdkOptions.home as { configDir: string }).configDir); } });
    const cwd = dataRoot;
    const events: AgentEvent[] = [];
    const host = hostFor();
    const theater = path.join(dataRoot, "Theater A"); await fs.mkdir(path.join(theater, ".claude", "skills"), { recursive: true });
    const selected = path.join(dataRoot, "selected-plugin"); await fs.mkdir(selected, { recursive: true });
    const session = await host.createSession({ ...options, cwd, callerSessionId: "commodore:comm-claude", workspace: { additionalDirectories: [theater, path.join(dataRoot, "no-skills")], plugins: [{ path: selected, skipMcp: true }], env: { FLEET_CONSOLE_WORKSPACE_SESSION_ID: "spoofed-by-plugin" } }, onEvent: (event) => events.push(event) });
    expect(homes[0]).toMatchObject({ kind: "shared", configDir: home });
    expect(residentEnv?.FLEET_CONSOLE_WORKSPACE_SESSION_ID).toBe("commodore:comm-claude");

    // 턴 중 건넨 말 — 턴이 그 말을 집기 전에 닫히려 하면 결말을 쥐고, 집힌 뒤의 결말과 합쳐 한 턴으로 낸다.
    let steered: string | undefined;
    reply = (text, messageId) => {
      if (messageId) { steered = messageId; return; }
      push({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: `on ${text} at ${cwd} with ${(homes[0] as { configDir: string }).configDir}` } } });
      queueMicrotask(() => {
        expect(session.steer!("also this", "m1")).toBe(true);
        push({ type: "result", is_error: false, total_cost_usd: 0.1, usage: { input_tokens: 10, output_tokens: 1 } });
        queueMicrotask(() => {
          push({ type: "command_lifecycle", command_uuid: steered, state: "started" });
          push({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "and that" } } });
          push({ type: "result", is_error: false, total_cost_usd: 0.25, usage: { input_tokens: 20, output_tokens: 2 } });
        });
      });
    };
    await session.send("first");
    expect(session.steer!("late", "m2")).toBe(false);
    expect(events.filter((event) => event.kind === "result")).toEqual([expect.objectContaining({ isError: false, usage: expect.objectContaining({ inputTokens: 30, outputTokens: 3, costUsd: 0.25 }) })]);
    expect(events.findIndex((event) => event.kind === "input-started" && event.id === "m1")).toBeLessThan(events.findIndex((event) => event.kind === "text" && event.text === "and that"));
    expect(settingSources[0]).toEqual(["user"]);
    expect(opened[0]).toMatchObject({ additionalDirectories: [theater, path.join(dataRoot, "no-skills")], plugins: [{ path: selected, skipMcp: true }], permissionMode: "dontAsk" });
    expect(JSON.stringify(events)).not.toContain(dataRoot);
    expect(events).toContainEqual({ kind: "text", text: "on first at [workspace] with [workspace]" });

    // 중지는 자식을 접고, 집히지 않은 말은 호출자에게 돌려준다.
    reply = (_text, messageId) => { if (messageId) unread = messageId; else queueMicrotask(() => expect(session.steer!("never read", "m3")).toBe(true)); };
    const stopped = session.send("second"); await new Promise((r) => setTimeout(r, 0)); session.cancel(); await stopped;
    expect(events.at(-1)).toEqual({ kind: "cancelled" });
    expect(events).toContainEqual({ kind: "input-cancelled", id: "m3" });

    reply = () => {
      push({ type: "system", subtype: "task_started", task_id: "bg-bash-1", task_type: "local_bash" });
      push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "bg-bash-1", task_type: "local_bash" }] });
      push({ type: "result", is_error: false });
    };
    await session.send("same in-memory conversation");
    expect(opened).toHaveLength(1);
    expect(events.filter((event) => event.kind === "background-tasks")).toEqual([{ kind: "background-tasks", active: true }]);
    // 턴 밖에서 백그라운드 작업이 끝나면 활성이 해제된다.
    push({ type: "system", subtype: "task_notification", task_id: "bg-bash-1", status: "completed" });
    push({ type: "system", subtype: "background_tasks_changed", tasks: [] });
    await vi.waitFor(() => expect(events.filter((event) => event.kind === "background-tasks")).toEqual([
      { kind: "background-tasks", active: true },
      { kind: "background-tasks", active: false },
    ]));
    closeChild(); await new Promise((r) => setTimeout(r, 0));
    // 끊긴 루프는 대화 이력이 없는 자식을 몰래 만들지 않는다. 감독자가 새 세션으로 원장을 이어 준다.
    await expect(session.send("after crash")).rejects.toThrow("agent_session_ended");
    await host.dispose();
    const restarted = hostFor();
    const fresh = await restarted.createSession({ ...options, cwd });
    reply = () => push({ type: "result", is_error: false });
    await fresh.send("fresh conversation");
    expect(opened).toHaveLength(2);
    await restarted.dispose();
    expect(await fs.readFile(path.join(home, "settings.json"), "utf8")).toBe(original);
    expect((await fs.stat(cwd)).isDirectory()).toBe(true);
  });

  it("rejects unavailable gateways and rolls back SDK creation racing host disposal", async () => {
    let root!: string; const unavailable = createPluginAgentHost({ baseUrl: () => null });
    await expect(unavailable.createSession(options)).rejects.toThrow("agent_gateway_unavailable");
    let release!: (value: ClaudeGatewaySdk) => void; let entered!: () => void;
    const started = new Promise<void>(r => { entered = r; }); const gate = new Promise<ClaudeGatewaySdk>(r => { release = r; });
    const engine = sdk(async () => run([]));
    const host = createPluginAgentHost({ baseUrl: () => "http://127.0.0.1:1", createSdk: ({ tempRoot }) => { root = tempRoot!; roots.push(root); entered(); return gate; } });
    const creating = host.createSession(options); const rejected = expect(creating).rejects.toThrow("disposed");
    await started; const disposing = host.dispose(); release(engine); await rejected; await disposing;
    expect(engine.dispose).toHaveBeenCalledOnce(); await expect(fs.stat(root)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
