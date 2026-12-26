import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClaudeMessage, ClaudeSdk, ClaudeTurn } from "@fleet-console/agent-runtime/claude";
import { createConsoleResidentAgentHost } from "../features/execution/host/agent/console-resident.js";
import { createPluginAgentHost } from "../features/execution/host/agent/plugin-agent.js";
import { openAgentRuntime } from "../features/execution/host/agent/runtime-port.js";
import type { AgentEvent } from "../features/execution/shared/agent.js";

const roots: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });

function sdk(startTurn: (turn: ClaudeTurn) => Promise<unknown>) { return { startTurn: vi.fn(startTurn), dispose: vi.fn(async () => undefined) } as unknown as ClaudeSdk; }
function run(messages: readonly ClaudeMessage[]) { return { close() {}, getContextUsage: async () => null, async *[Symbol.asyncIterator]() { yield* messages; } }; }
const options = { model: "sonnet", systemPrompt: "test", settlement: "result" as const };

async function sandbox() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "fleet-plugin-test-"));
  roots.push(root);
  return root;
}

function accountHome(home: string, expected = "claude") {
  return {
    revision: () => 0,
    async resolve(provider: string) {
      expect(provider).toBe(expected);
      return { home };
    },
  };
}

describe("Console-owned plugin Agent", () => {
  it("isolates working directories and tools, redacts session data and removes only owned resources", async () => {
    vi.stubEnv("FLEET_CONSOLE_WORKSPACE_SESSION_ID", "inherited-parent-objective");
    const home = await sandbox();
    let executable: string | undefined; let autoCompactWindow: number | undefined; let childEnv: Readonly<Record<string, string | undefined>> | undefined; const events: AgentEvent[] = []; const turns: ClaudeTurn[] = [];
    const engine = sdk(async turn => { turns.push(turn); return run([
      { type: "system", subtype: "init", session_id: "private-child" },
      { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: `Read ${turn.cwd}/file` } } },
      // 같은 세션 안의 압축 — 경계가 이벤트로 나가고, 대화 크기는 턴 합계가 아니라 마지막 호출의 입력이다.
      { type: "assistant", message: { content: [], usage: { input_tokens: 10, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 0 } } },
      { type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 90_010, post_tokens: 3_000 } },
      { type: "assistant", message: { content: [], usage: { input_tokens: 4_000 } } },
      { type: "result", is_error: false, usage: { input_tokens: 94_010, output_tokens: 5 } },
    ]); });
    const host = createPluginAgentHost({
      runtimes: { homes: accountHome(home) },
      resolveExecutablePath: async () => "/installed/claude",
      createSdk: async (sdkOptions) => {
        expect(sdkOptions.home).toEqual({ kind: "subscription", configDir: home });
        executable = sdkOptions.executablePath;
        autoCompactWindow = sdkOptions.modelAutoCompactWindows?.["sonnet[1m]"];
        childEnv = sdkOptions.env;
        return engine;
      },
    });
    try {
      await expect(host.createSession({ ...options, callerSessionId: "commodore:forbidden" } as never)).rejects.toThrow("agent_caller_session_invalid");
      const session = await host.createSession({ ...options, compactAt: 150_000, tools: { builtins: ["WebFetch"], custom: [{ name: "draft", tools: [{ name: "read", description: "Read only this draft", inputSchema: { type: "object", properties: {}, additionalProperties: false }, execute: async () => ({ content: [{ type: "text", text: "draft" }] }) }] }] }, onEvent: event => events.push(event) });
      await session.send("one");
      expect(childEnv?.FLEET_CONSOLE_WORKSPACE_SESSION_ID).toBeUndefined();
      const imageInput = [{ type: "text" as const, text: "two" }, { type: "image" as const, source: { type: "base64" as const, media_type: "image/png" as const, data: "iVBORw0KGgo=" } }];
      await session.send(imageInput);
      expect(turns[1]!.prompt).toEqual(imageInput);
      await expect(session.send([{ type: "image", source: { type: "url", url: "file:///private" } }] as never)).rejects.toThrow("Message required");
      expect(turns[0]).toMatchObject({ tools: ["WebFetch"], allowedTools: ["WebFetch", "mcp__draft__read"], permissionMode: "dontAsk" });
      expect(Object.keys(turns[0]!.mcpServers!)).toEqual(["draft"]);
      const root = turns[0]!.cwd!;
      expect(root).not.toBe(home);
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

      const otherEngine = sdk(async (turn) => { turns.push(turn); return run([{ type: "result", is_error: false }]); });
      const otherHome = await sandbox();
      const other = createPluginAgentHost({
        runtimes: { homes: accountHome(otherHome) },
        createSdk: async ({ home }) => {
          expect(home).toEqual({ kind: "subscription", configDir: otherHome });
          return otherEngine;
        },
      });
      try {
        const readOnly = await other.createSession({ ...options, tools: { builtins: ["Read"] } });
        await readOnly.send("read");
        expect(turns[2]).toMatchObject({ tools: ["Read"], allowedTools: ["Read"], permissionMode: "dontAsk" });
        expect(turns[2]!.cwd).not.toBe(root);
        await readOnly.dispose();
        await expect(fs.stat(turns[2]!.cwd!)).rejects.toMatchObject({ code: "ENOENT" });
        expect((await fs.stat(root)).isDirectory()).toBe(true);
      } finally {
        await other.dispose();
      }

      await host.dispose(); await session.dispose();
      await expect(fs.stat(root)).rejects.toMatchObject({ code: "ENOENT" });
      expect((await fs.stat(home)).isDirectory()).toBe(true);
      await expect(host.createSession(options)).rejects.toThrow("agent_host_disposed");
    } finally {
      await host.dispose();
    }
  });

  it("cancels a live turn without completing it, then allows another turn", async () => {
    const events: AgentEvent[] = []; let started!: () => void;
    const entered = new Promise<void>(r => { started = r; }); let release!: () => void;
    const held = new Promise<void>(r => { release = r; }); let calls = 0;
    const engine = sdk(async () => ++calls === 1 ? { close: release, getContextUsage: async () => null, async *[Symbol.asyncIterator]() { started(); await held; yield { type: "result", is_error: false }; } } : run([{ type: "result", is_error: false }]));
    const host = createPluginAgentHost({ runtimes: { homes: accountHome(await sandbox()) }, createSdk: async () => engine });
    const session = await host.createSession({ ...options, onEvent: event => events.push(event) });
    const first = session.send("one"); await entered; session.cancel(); await first;
    expect(events).toEqual([{ kind: "cancelled" }]);
    await session.send("two"); expect(events.at(-1)).toMatchObject({ kind: "result", isError: false });
    await host.dispose();
  });

  it("reports a signed-out account home as authentication_failed so the caller does not retry the same input", async () => {
    const events: AgentEvent[] = [];
    const engine = sdk(async () => run([
      { type: "result", subtype: "success", is_error: true, error: "authentication_failed", result: "Not logged in · Please run /login" },
    ]));
    const host = createPluginAgentHost({ runtimes: { homes: accountHome(await sandbox()) }, createSdk: async () => engine });
    const session = await host.createSession({ ...options, onEvent: event => events.push(event) });
    await session.send("one");
    expect(events.at(-1)).toEqual({ kind: "result", isError: true, detail: "authentication_failed", source: "message" });
    await host.dispose();
  });

  it("loads the resident agy tool profile from a private additional root, never from the user home", async () => {
    vi.stubEnv("FLEET_CONSOLE_WORKSPACE_SESSION_ID", "inherited-parent-objective");
    const root = await sandbox();
    vi.stubEnv("HOME", root); vi.stubEnv("USERPROFILE", root);
    const geminiDir = path.join(root, "fleet-agy");
    const nativeHome = path.join(root, ".gemini");
    const agentDir = path.join(nativeHome, "config", "agents");
    const profileReceipt = path.join(root, "observed-profile");
    let spawnedEnv: Readonly<Record<string, string | undefined>> | undefined;
    const host = createConsoleResidentAgentHost({
      resolveExecutablePath: async () => { throw new Error("wrong backend"); },
      runtimes: { homes: accountHome(geminiDir, "antigravity"), stdio: { agyExecutableOverride: () => process.execPath, spawnProcess: ({ args, env }) => {
        spawnedEnv = env;
        expect(args[args.indexOf("--gemini-dir") + 1]).toBe(geminiDir);
        const name = args[args.indexOf("--agent") + 1];
        expect(name).toMatch(/^fleet-resident-/);
        expect(args).toContain("--process-per-session");
        return spawn(process.execPath, ["-e", `
          const fs = require("node:fs");
          const path = require("node:path");
          require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
            const { id, method, params } = JSON.parse(line);
            if (method === "session/new") {
              if (params._meta?.antigravity?.systemPrompt?.append !== "test") process.exit(3);
              const profile = path.join(params.additionalDirectories.at(-1), ".agents", "agents", process.argv[1] + ".md");
              const text = fs.readFileSync(profile, "utf8");
              if (!text.includes('tools: ["read_file","run_command"]') || !text.includes("inheritMcp: true")) process.exit(2);
              fs.writeFileSync(process.argv[2], profile);
            }
            const result = method === "initialize" ? { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { additionalDirectories: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } } }
              : { sessionId: "fixture", configOptions: [{ id: "model", currentValue: "gemini-4-neon" }, { id: "thought_level", currentValue: "medium" }] };
            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
          });`, name!, profileReceipt], { stdio: ["pipe", "pipe", "pipe"] });
      } } },
    });
    try {
      const session = await host.createSession({ ...options, model: "antigravity--gemini-4-neon", effort: "medium", cwd: root, callerSessionId: "commodore:comm-agy", workspace: { additionalDirectories: [], env: { FLEET_CONSOLE_WORKSPACE_SESSION_ID: "spoofed-by-plugin" } }, tools: { builtins: ["Read", "Bash"] } });
      expect(spawnedEnv?.FLEET_CONSOLE_WORKSPACE_SESSION_ID).toBe("commodore:comm-agy");
      const profilePath = await fs.readFile(profileReceipt, "utf8");
      expect(profilePath).toContain(path.join(".agents", "agents", "fleet-resident-"));
      expect(profilePath.startsWith(nativeHome + path.sep)).toBe(false);
      await expect(fs.stat(agentDir)).rejects.toMatchObject({ code: "ENOENT" });
      await session.dispose();
      await expect(fs.stat(profilePath)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await host.dispose();
    }
  });

  it("requests agy compaction once per resident threshold crossing, between prompts and without reporting completion", async () => {
    const root = await sandbox();
    async function open(resident: boolean, compactAt?: number) {
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
      child.stdin.on("finish", () => child.emit("exit", 0, null));
      const write = (frame: object) => child.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
      const prompts: string[] = [];
      let promptId: number;
      child.stdin.on("data", (line) => {
        const { method, id, params } = JSON.parse(line);
        if (method === "initialize") write({ id, result: { protocolVersion: 1, agentCapabilities: {
          sessionCapabilities: { additionalDirectories: {} }, _meta: { antigravity: { systemPrompt: { append: true } } },
        } } });
        if (method === "session/new") write({ id, result: { sessionId: "fixture", configOptions: [
          { id: "model", currentValue: "gemini-4-neon" }, { id: "thought_level", currentValue: "medium" },
        ] } });
        if (method === "session/prompt") {
          prompts.push(params.prompt[0].text);
          promptId = id;
        }
      });
      const session = await openAgentRuntime({ runtimes: { homes: accountHome(root, "antigravity"), stdio: {
        agyExecutableOverride: () => process.execPath, spawnProcess: () => child as unknown as ChildProcess,
      } } }, {
        model: "antigravity--gemini-4-neon", effort: "medium", instructions: { mode: "append", text: "test" },
        cwd: root, resident, compactAt, settlement: "result", builtins: [], inputs: {},
      });
      const events = (async () => {
        const kinds = [];
        for await (const event of session.events) kinds.push(event.kind);
        return kinds;
      })();
      return {
        session, prompts, events,
        send: (id: string) => session.send({ id, content: id }),
        usage: (used: number, size?: number) => write({ method: "session/update", params: {
          sessionId: "fixture", update: { sessionUpdate: "usage_update", used, size },
        } }),
        end: () => write({ id: promptId, result: { stopReason: "end_turn" } }),
        reject: () => write({ id: promptId, error: { code: -32602 } }),
      };
    }

    const live = await open(true);
    try {
      await live.send("below");
      live.usage(0, 1_048_576);
      expect(await live.session.getContextUsage?.()).toMatchObject({
        usedTokens: 0, totalSource: "measured", windowTokens: 1_048_576, compactAtTokens: 524_288,
      });
      live.usage(524_287, 1_048_576);
      live.end();
      expect(live.prompts).toEqual(["below"]);
      await live.send("at");
      live.usage(524_288, 1_048_576);
      live.usage(524_288, 1_048_576);
      expect(live.prompts).toEqual(["below", "at"]);
      live.end();
      expect(live.prompts.at(-1)).toBe("/compact");
      const next = live.send("above");
      expect(live.prompts.at(-1)).toBe("/compact");
      live.reject();
      await next;
      live.usage(524_289, 1_048_576);
      live.end();
      expect(live.prompts).toEqual(["below", "at", "/compact", "above"]);
      // Late usage can outlive a turn, and the provider can change the window.
      live.usage(49, 100);
      live.usage(55, 100);
      live.usage(56, 100);
      live.end();
      await live.send("still above");
      live.usage(57, 100);
      live.end();
      live.usage(12, 100);
      expect(live.prompts).toEqual(["below", "at", "/compact", "above", "/compact", "still above"]);
    } finally { await live.session.close(); }
    expect(await live.events).not.toContain("compaction");

    const early = await open(true, 40);
    try {
      early.usage(40);
      expect(await early.session.getContextUsage?.()).toMatchObject({ windowTokens: 500_000, compactAtTokens: 40 });
      expect(early.prompts).toEqual(["/compact"]);
      early.end();
    } finally { await early.session.close(); }
    const other = await open(false);
    try {
      other.usage(90, 100);
      expect(other.prompts).toEqual([]);
    } finally { await other.session.close(); }
  });

  it("keeps a resident Claude conversation in memory without adopting or deleting the ambient home", async () => {
    const dataRoot = await sandbox();
    const home = path.join(dataRoot, ".claude");
    vi.stubEnv("CLAUDE_CONFIG_DIR", home);
    await fs.mkdir(home);
    const original = JSON.stringify({ attribution: { commit: "", pr: "" } });
    await fs.writeFile(path.join(home, "settings.json"), original);
    const account = path.join(dataRoot, "account");
    await fs.mkdir(account);
    const opened: Record<string, unknown>[] = []; const homes: unknown[] = []; let push: (message: ClaudeMessage) => void = () => undefined; let closeChild = () => {};
    // 자식 하나 — 보낸 말마다 스크립트가 답한다.
    let unread: string | undefined;
    let reply: (text: string, messageId?: string) => void = () => undefined;
    // 실제 SDK처럼 한 인스턴스의 슬롯은 하나이고 `close()`로만 돌아온다 — 스스로 끝난 자식도 닫지 않으면 다음 자식이 막힌다.
    const engine = (configDir: string) => { let slot = false; return { configDir, dispose: vi.fn(async () => undefined), openSession: vi.fn(async (request: Record<string, unknown>) => {
      if (slot) throw new Error("A turn or session is already running on this instance.");
      slot = true;
      opened.push(request);
      const queue: ClaudeMessage[] = []; let wake: (() => void) | null = null; let done = false;
      push = (message) => { queue.push(message); wake?.(); }; closeChild = () => { done = true; slot = false; wake?.(); };
      return { send: (input: unknown, options?: { messageId?: string }) => reply(typeof input === "string" ? input : JSON.stringify(input), options?.messageId), close: () => closeChild(), interrupt: async () => { if (unread) push({ type: "command_lifecycle", command_uuid: unread, state: "cancelled" }); push({ type: "result", is_error: true }); },
        async *[Symbol.asyncIterator]() { for (;;) { while (queue.length) yield queue.shift()!; if (done) return; await new Promise<void>((r) => { wake = r; }); wake = null; } } };
    }) } as unknown as ClaudeSdk; };
    let residentEnv: Readonly<Record<string, string | undefined>> | undefined;
    const hostFor = () => createConsoleResidentAgentHost({
      runtimes: { homes: accountHome(account) },
      resolveExecutablePath: async () => "/installed/claude",
      createSdk: async (sdkOptions) => {
        expect(sdkOptions.executablePath).toBe("/installed/claude");
        expect(sdkOptions.disableBundledSkills).toBe(true);
        expect(sdkOptions.skillOverrides).toEqual({ "plugin-authoring": "off" });
        homes.push(sdkOptions.home);
        residentEnv = sdkOptions.env;
        return engine(sdkOptions.home.configDir);
      },
    });
    const cwd = dataRoot;
    const events: AgentEvent[] = [];
    const host = hostFor();
    const theater = path.join(dataRoot, "Theater A"); await fs.mkdir(path.join(theater, ".claude", "skills"), { recursive: true });
    const selected = path.join(dataRoot, "selected-plugin");
    await fs.mkdir(path.join(selected, ".claude-plugin"), { recursive: true });
    await fs.writeFile(path.join(selected, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "selected-plugin" }));
    await fs.mkdir(path.join(selected, "skills", "selected-skill"), { recursive: true });
    await fs.writeFile(path.join(selected, "skills", "selected-skill", "SKILL.md"), "---\nname: selected-skill\n---\nBody\n");
    const session = await host.createSession({ ...options, cwd, callerSessionId: "commodore:comm-claude", workspace: { additionalDirectories: [theater, path.join(dataRoot, "no-skills")], plugins: [{ path: selected, skipMcp: true }], env: { FLEET_CONSOLE_WORKSPACE_SESSION_ID: "spoofed-by-plugin" } }, onEvent: (event) => events.push(event) });
    expect(homes[0]).toMatchObject({ kind: "subscription", configDir: account });
    expect(residentEnv?.FLEET_CONSOLE_WORKSPACE_SESSION_ID).toBe("commodore:comm-claude");

    // 턴 중 건넨 말 — 턴이 그 말을 집기 전에 닫히려 하면 결말을 쥐고, 집힌 뒤의 결말과 합쳐 한 턴으로 낸다.
    let steered: string | undefined;
    reply = (text, messageId) => {
      if (messageId && text === "also this") { steered = messageId; return; }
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
    expect(opened[0]?.systemPrompt).toEqual({ mode: "append", text: options.systemPrompt });
    expect(opened[0]).toMatchObject({ additionalDirectories: [theater, path.join(dataRoot, "no-skills")], permissionMode: "dontAsk" });
    const stagedPlugins = opened[0]?.plugins as { path: string; skipMcp?: boolean }[] | undefined;
    expect(stagedPlugins).toHaveLength(1);
    expect(stagedPlugins?.[0]?.skipMcp).toBe(true);
    expect(stagedPlugins?.[0]?.path).not.toBe(selected);
    expect(await fs.stat(path.join(stagedPlugins![0]!.path, "skills", "selected-skill", "SKILL.md")).then((s) => s.isFile())).toBe(true);
    expect(JSON.stringify(events)).not.toContain(dataRoot);
    expect(events).toContainEqual({ kind: "text", text: `on first at [workspace] with [workspace]${path.sep}account` });

    // 중지는 자식을 접고, 집히지 않은 말은 호출자에게 돌려준다.
    reply = (text, messageId) => { if (messageId && text === "never read") unread = messageId; else queueMicrotask(() => expect(session.steer!("never read", "m3")).toBe(true)); };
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
    expect((await fs.stat(account)).isDirectory()).toBe(true);
  });

  it("requires an account home and rolls back SDK creation racing host disposal", async () => {
    const home = await sandbox();
    const scratch = await sandbox();
    for (const key of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(key, scratch);
    const unavailable = createPluginAgentHost({});
    await expect(unavailable.createSession(options)).rejects.toThrow("No account home");
    await unavailable.dispose();
    expect(await fs.readdir(scratch)).toEqual([]);
    let release!: (value: ClaudeSdk) => void; let entered!: () => void;
    const started = new Promise<void>(r => { entered = r; }); const gate = new Promise<ClaudeSdk>(r => { release = r; });
    const engine = sdk(async () => run([]));
    const host = createPluginAgentHost({ runtimes: { homes: accountHome(home) }, createSdk: () => { entered(); return gate; } });
    const creating = host.createSession(options); const rejected = expect(creating).rejects.toThrow("disposed");
    await started; const disposing = host.dispose(); release(engine); await rejected; await disposing;
    expect(engine.dispose).toHaveBeenCalledOnce();
    expect(await fs.readdir(scratch)).toEqual([]);
    expect((await fs.stat(home)).isDirectory()).toBe(true);
  });
});
