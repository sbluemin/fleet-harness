import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough } from "node:stream";

import { expect, it } from "vitest";
import type { RuntimeEvent } from "../src/canonical/index.js";
import { createCodexRuntime, type CodexProcessSpawner } from "../src/codex/index.js";

// The fixture speaks both sides of app-server stdio, including server-initiated requests. No installed CLI,
// local credentials, disk writes or network. Deliberately use the same provider IDs in both processes.
function fixture(account: string, options: {
  mismatch?: boolean; persistent?: boolean; sandboxed?: boolean; additionalRoots?: string[]; ignoreRoots?: boolean; holdStart?: boolean; holdSteer?: boolean;
} = {}) {
  const home = path.resolve("fixture", account);
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  const send = (frame: object) => child.stdout.write(`${JSON.stringify(frame)}\n`);
  const notify = (method: string, params: object, id?: number) => send({ id, method, params: { threadId: "thread", turnId: "turn", ...params } });
  let spawn!: Parameters<CodexProcessSpawner>[0];
  let closed = false;
  const frames: { method: string; id: number; result?: object; params: Record<string, unknown> }[] = [];
  child.stdin.on("finish", () => { closed = true; child.emit("exit", 0); });
  child.stdin.on("data", (chunk: Buffer) => {
    const frame = JSON.parse(chunk.toString());
    frames.push(frame);
    const { id, method, params } = frame;
    const reply = (result: object) => send({ id, result });
    switch (method) {
      case "initialize": reply({ codexHome: options.mismatch ? path.resolve("other") : spawn.env.CODEX_HOME }); break;
      case "model/list": reply({ data: [{ id: "selected", model: "native", supportedReasoningEfforts: [{ reasoningEffort: "max" }], serviceTiers: [{ id: "priority" }] }] }); break;
      case "skills/extraRoots/set": reply({}); break;
      case "skills/list": reply({ data: [] }); break;
      case "thread/start": reply({ thread: { id: "thread", ephemeral: !options.persistent && params.ephemeral !== false, ...(params.ephemeral === false ? { path: path.join(home, "sessions", "2026", "12", "24", "rollout-thread.jsonl") } : {}) }, model: params.model, serviceTier: params.serviceTier,
        runtimeWorkspaceRoots: options.ignoreRoots ? [params.cwd] : params.runtimeWorkspaceRoots,
        approvalPolicy: params.approvalPolicy, approvalsReviewer: "user", reasoningEffort: params.config.model_reasoning_effort,
        sandbox: params.sandbox === "danger-full-access" && !options.sandboxed ? { type: "dangerFullAccess" } : { type: "readOnly", networkAccess: false } }); break;
      case "thread/resume": reply({ thread: { id: params.threadId, ephemeral: false, path: path.join(home, "sessions", "2026", "12", "24", "rollout-thread.jsonl") }, model: params.model, serviceTier: params.serviceTier,
        runtimeWorkspaceRoots: options.ignoreRoots ? [params.cwd] : params.runtimeWorkspaceRoots,
        approvalPolicy: params.approvalPolicy, approvalsReviewer: "user", reasoningEffort: params.config.model_reasoning_effort,
        sandbox: params.sandbox === "danger-full-access" && !options.sandboxed ? { type: "dangerFullAccess" } : { type: "readOnly", networkAccess: false } }); break;
      case "turn/start":
        if (options.holdStart) break;
        reply({ turn: { id: "turn" } });
        notify("item/started", { item: { id: "msg", type: "userMessage", clientId: params.clientUserMessageId } });
        break;
      case "turn/steer": if (!options.holdSteer) reply({ turnId: "turn" }); break;
      case "turn/interrupt": reply({}); notify("turn/completed", { turn: { id: "turn", status: "interrupted" } }); break;
    }
  });
  const runtime = createCodexRuntime({
    codexHome: home, executable: { command: "codex", prefixArgs: [] }, env: {
      CODEX_HOME: "ambient", Codex_Api_Key: "foreign", OPENAI_API_KEY: "foreign", ANTHROPIC_API_KEY: "foreign", OPENAI_BASE_URL: "foreign",
    }, contextWindow: 500_000, compactAt: 484_000, fullAccess: true,
    resolveModel: (selection) => ({ ...selection, serviceTier: "priority" }),
    spawnProcess(request) { spawn = request; return child as unknown as ChildProcess; },
  });
  const open = (extra: { readonly skillRoots?: readonly string[]; readonly persistSession?: boolean; readonly resumeSessionId?: string } = {}) => runtime.open({ model: "selected", effort: "max", cwd: process.cwd(),
    ...(extra.skillRoots ? { skillRoots: extra.skillRoots } : {}),
    ...(extra.persistSession ? { persistSession: true } : {}),
    ...(extra.resumeSessionId ? { resumeSessionId: extra.resumeSessionId } : {}),
    mcp: [{ name: "internal", transport: "http", url: "http://127.0.0.1:1", headers: { Authorization: `Bearer ${account}` } }],
    ...(options.additionalRoots ? { additionalRoots: options.additionalRoots } : {}),
  });
  return { open, frames, notify, send, child, get closed() { return closed; }, get spawn() { return spawn; }, home };
}

async function through(events: AsyncIterator<RuntimeEvent>, kind: RuntimeEvent["kind"]) {
  const result: RuntimeEvent[] = [];
  for (;;) {
    const next = await events.next();
    if (next.done) throw new Error(`Missing ${kind}`);
    result.push(next.value);
    if (next.value.kind === kind) return result;
  }
}

it("opens separate non-persistent Codex threads and binds streamed model and MCP results to the host turn", async () => {
  const a = fixture("alpha");
  const extra = [path.resolve("fixture", "one"), path.resolve("fixture", "two")];
  const b = fixture("beta", { additionalRoots: [...extra, process.cwd(), ...extra] });
  const [first, second] = await Promise.all([a.open(), b.open()]);
  expect(a.frames.find((frame) => frame.method === "initialize")?.params.capabilities).toMatchObject({ experimentalApi: false });
  expect(a.frames.find((frame) => frame.method === "thread/start")?.params).not.toHaveProperty("runtimeWorkspaceRoots");
  expect(b.frames.find((frame) => frame.method === "initialize")?.params.capabilities).toMatchObject({ experimentalApi: true });
  expect(b.frames.find((frame) => frame.method === "thread/start")?.params.runtimeWorkspaceRoots).toEqual([process.cwd(), ...extra]);
  expect(a.spawn.env).toEqual({ CODEX_HOME: a.home });
  expect(b.spawn.env).toEqual({ CODEX_HOME: b.home });
  expect(a.spawn.args).toEqual(expect.arrayContaining(["app-server", "--disable", "shell_snapshot"]));
  expect(a.frames.find((frame) => frame.method === "thread/start")?.params).toMatchObject({
    ephemeral: true, model: "native", serviceTier: "priority", config: { features: { shell_snapshot: false },
      model_context_window: 537778, model_auto_compact_token_limit: 484000,
      mcp_servers: { internal: { http_headers: { Authorization: "Bearer alpha" } } } },
  });
  expect(JSON.stringify(b.frames)).not.toContain("alpha");
  await first.close();
  expect(b.closed).toBe(false);
  await expect(second.configure!({ model: "selected", effort: "unsupported" })).rejects.toMatchObject({ code: "unsupported" });
  const events = second.events[Symbol.asyncIterator]();
  await second.send({ id: "host", content: "hello" });
  expect(b.frames.at(-1)?.params).toMatchObject({ model: "native", effort: "max", serviceTier: "priority" });
  b.notify("item/agentMessage/delta", { threadId: "other-thread", delta: "wrong" });
  const item = { type: "mcpToolCall", id: "tool", server: "internal", tool: "lookup", arguments: { key: "item" } };
  b.notify("item/started", { item });
  b.notify("item/completed", { item: { ...item, result: { content: [] } } });
  b.notify("item/completed", { item: { id: "image", type: "imageView", path: "chart.webp" } });
  b.notify("item/agentMessage/delta", { delta: "yes" });
  b.notify("item/completed", { item: { id: "answer", type: "agentMessage", text: "yes" } });
  b.notify("thread/tokenUsage/updated", { tokenUsage: { modelContextWindow: 510889, total: { inputTokens: 98, outputTokens: 2 }, last: { totalTokens: 40 } } });
  b.notify("turn/completed", { turn: { id: "turn", status: "completed" } });
  await second.close();
  const result = await through(events, "session-ended");
  expect(result.map((e) => e.kind)).toEqual(["context", "input-started", "tool-start", "tool-end", "tool-start", "tool-end", "text", "text", "context", "turn-ended", "session-ended"]);
  expect(result[2]).toMatchObject({ turnId: "host", call: { tool: { source: "mcp", server: "internal", name: "lookup" } } });
  expect(result[5]).toMatchObject({ status: "success", readImage: { path: "chart.webp" } });
  expect(result[7]).toMatchObject({ text: "yes", complete: true });
  expect(result[8]).toMatchObject({ usage: { windowTokens: 500000, compactAtTokens: 484000, usedTokens: 40 } });
  expect(result[9]).toMatchObject({ result: { status: "success", answer: "yes", usage: { inputTokens: 98, outputTokens: 2, contextTokens: 40 } } });
});

it("rejects and reaps a child that changed account, enabled persistence, kept a sandbox or ignored workspace roots before any input", async () => {
  const wrong = fixture("alpha", { mismatch: true });
  await expect(wrong.open()).rejects.toMatchObject({ code: "failed" });
  expect(wrong.closed).toBe(true);
  expect(JSON.stringify(wrong.frames)).not.toContain("Bearer");
  const persistent = fixture("beta", { persistent: true });
  await expect(persistent.open()).rejects.toMatchObject({ code: "unsupported" });
  expect(persistent.closed).toBe(true);
  const sandboxed = fixture("gamma", { sandboxed: true });
  await expect(sandboxed.open()).rejects.toMatchObject({ code: "unsupported" });
  expect(sandboxed.closed).toBe(true);
  const ignored = fixture("delta", { additionalRoots: [path.resolve("fixture", "extra")], ignoreRoots: true });
  await expect(ignored.open()).rejects.toMatchObject({ code: "unsupported" });
  expect(ignored.closed).toBe(true);
});

it("runs like Claude's bypassPermissions: unsandboxed, never asking, approving MCP tools, and settles once on disconnect", async () => {
  const server = fixture("alpha");
  const session = await server.open();
  // Codex asks before an MCP tool that is not marked read-only. Without these, Fleet's own board tools were
  // refused with "user rejected MCP tool call" and network access was blocked.
  expect(server.frames.find((frame) => frame.method === "thread/start")?.params).toMatchObject({
    approvalPolicy: "never", approvalsReviewer: "user", sandbox: "danger-full-access",
    config: { mcp_servers: { internal: { default_tools_approval_mode: "approve" } }, features: { multi_agent: false } },
  });
  const events = session.events[Symbol.asyncIterator]();
  await session.send({ id: "first", content: "run" });
  server.notify("mcpServer/elicitation/request", { serverName: "internal", mode: "form", message: "Allow?", _meta: { codex_approval_kind: "mcp_tool_call" } }, 1);
  server.notify("mcpServer/elicitation/request", { serverName: "internal", mode: "form", message: "Your name?", _meta: null }, 2);
  server.notify("item/permissions/requestApproval", { itemId: "command", permissions: { network: { enabled: true }, fileSystem: null } }, 3);
  server.notify("item/commandExecution/requestApproval", { itemId: "command", command: "gh pr list" }, 4);
  server.notify("item/tool/requestUserInput", { itemId: "tool", questions: [{ id: "mcp_tool_call_approval_tool" }, { id: "favourite" }] }, 5);
  await expect(session.respondToPermission("number:4", { decision: "allow-once" })).rejects.toMatchObject({ code: "unsupported" });
  await session.interrupt();
  expect(server.frames.filter((frame) => frame.result).map(({ id, result }) => ({ id, result }))).toEqual([
    { id: 1, result: { action: "accept", content: null, _meta: null } },
    { id: 2, result: { action: "decline", content: null, _meta: null } },
    { id: 3, result: { permissions: { network: { enabled: true } }, scope: "turn" } },
    { id: 4, result: { decision: "accept" } },
    { id: 5, result: { answers: { mcp_tool_call_approval_tool: { answers: ["Allow"] } } } },
  ]);
  const cancelled = await through(events, "turn-ended");
  expect(cancelled.map((e) => e.kind)).not.toContain("permission-requested");
  expect(cancelled.at(-1)).toMatchObject({ turnId: "first", result: { status: "cancelled" } });
  await session.send({ id: "second", content: "next" });
  server.child.stderr.write("private error details");
  server.child.stdout.end();
  const final = await through(events, "session-ended");
  expect(final.map((e) => e.kind)).toEqual(["input-started", "turn-ended", "session-ended"]);
  expect(final[1]).toMatchObject({ turnId: "second", result: { status: "failed", failure: { code: "disconnected" } } });
  expect(JSON.stringify(final)).not.toContain("private error");
  await session.close();
});

it("sets extra skill roots and reloads skills before thread/start without enabling home plugins, and rejects relative skill roots", async () => {
  const theater = path.resolve("fixture", "extra-theater");
  const server = fixture("alpha", { additionalRoots: [theater] });
  const skillRoot = path.resolve("fixture", "staged-skills");
  const session = await server.open({ skillRoots: [skillRoot, skillRoot] });
  const methods = server.frames.map((frame) => frame.method);
  const setIndex = methods.indexOf("skills/extraRoots/set");
  const listIndex = methods.indexOf("skills/list");
  const startIndex = methods.indexOf("thread/start");
  expect(setIndex).toBeGreaterThan(-1);
  expect(listIndex).toBeGreaterThan(setIndex);
  expect(startIndex).toBeGreaterThan(listIndex);
  expect(server.frames[setIndex]?.params).toEqual({ extraRoots: [skillRoot] });
  expect(server.frames[listIndex]?.params).toEqual({ cwds: [process.cwd()], forceReload: true });
  expect(server.frames[startIndex]?.params).toMatchObject({
    runtimeWorkspaceRoots: [process.cwd(), theater],
    config: { features: { plugins: false, hooks: false }, mcp_servers: { internal: { http_headers: { Authorization: "Bearer alpha" } } } },
  });
  expect((server.frames[startIndex]?.params as { config?: Record<string, unknown> }).config).not.toHaveProperty("plugins");
  await session.close();

  const invalid = fixture("beta");
  await expect(invalid.open({ skillRoots: ["relative/skills"] })).rejects.toMatchObject({ code: "invalid-request" });
  expect(invalid.frames).toEqual([]);
});

it("persists a Codex thread when requested and resumes it via thread/resume with provider-session identity", async () => {
  const persisted = fixture("alpha");
  const s1 = await persisted.open({ persistSession: true });
  const startParams = persisted.frames.find((frame) => frame.method === "thread/start")?.params;
  expect(startParams).toMatchObject({ ephemeral: false });
  const firstEvent = await s1.events[Symbol.asyncIterator]().next();
  expect(firstEvent.value).toMatchObject({
    kind: "provider-session",
    sessionId: "thread",
    storagePath: path.join(persisted.home, "sessions", "2026", "12", "24", "rollout-thread.jsonl"),
  });
  await s1.close();

  const resumed = fixture("alpha");
  const s2 = await resumed.open({ persistSession: true, resumeSessionId: "019a0000-0000-7000-8000-000000000001" });
  expect(resumed.frames.some((frame) => frame.method === "thread/start")).toBe(false);
  expect(resumed.frames.find((frame) => frame.method === "thread/resume")?.params).toMatchObject({
    threadId: "019a0000-0000-7000-8000-000000000001",
    approvalPolicy: "never",
    config: { mcp_servers: { internal: { http_headers: { Authorization: "Bearer alpha" } } } },
  });
  const resumedEvent = await s2.events[Symbol.asyncIterator]().next();
  expect(resumedEvent.value).toMatchObject({
    kind: "provider-session",
    sessionId: "019a0000-0000-7000-8000-000000000001",
  });
  await s2.close();
});

it("reports the subagents Codex started, including one that finishes after the turn closed", async () => {
  const a = fixture("alpha");
  const session = await a.open();
  const events = session.events[Symbol.asyncIterator]();
  const row = (id: string, kind: string, threadId = "thread") => a.notify("item/completed", { threadId, item: { id, type: "subAgentActivity", kind, agentThreadId: "child", agentPath: "/root/word_count" } });
  void session.send({ id: "host-turn", content: "Go." });
  await through(events, "input-started");
  row("spawn", "started");
  row("spawn", "started", "child");
  a.notify("turn/completed", { turn: { id: "turn", status: "completed" } });
  row("end", "completed");
  const seen = [...await through(events, "turn-ended"), ...await through(events, "subagent")];
  expect(seen.filter((event) => event.kind === "subagent")).toMatchObject([
    { id: "child", phase: "called", label: "word_count", running: true }, { id: "child", phase: "ended", outcome: "success" },
  ]);
  await session.close();
});

it("holds input for a turn that is still starting, sends each once in order, and hands back what never left", async () => {
  const steered = (x: ReturnType<typeof fixture>) => x.frames.filter((frame) => frame.method === "turn/steer").map((frame) => frame.params.clientUserMessageId);
  const start = async () => {
    const x = fixture("alpha", { holdStart: true });
    const session = await x.open();
    await session.send({ id: "first", content: "start" });
    const settled: string[] = [];
    const steer = (id: string) => { void session.steer!({ id, content: id }).then(() => settled.push(`sent:${id}`), () => settled.push(`unsent:${id}`)); };
    steer("a"); steer("b");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toEqual([]);
    expect(steered(x)).toEqual([]);
    return { x, session, settled, steer, reply: (frame: object) => x.send({ id: x.frames.find(({ method }) => method === "turn/start")!.id, ...frame }) };
  };

  const running = await start();
  running.reply({ result: { turn: { id: "turn" } } });
  await expect.poll(() => steered(running.x)).toEqual(["a", "b"]);
  running.steer("c");
  await expect.poll(() => steered(running.x)).toEqual(["a", "b", "c"]);
  // Codex took these and the turn ran to its end: they are cancelled in the stream and never handed back.
  running.x.notify("turn/completed", { turn: { id: "turn", status: "completed" } });
  const ended = await through(running.session.events[Symbol.asyncIterator](), "turn-ended");
  expect(ended.flatMap((event) => event.kind === "input-cancelled" ? [event.inputId] : [])).toEqual(["first", "a", "b", "c"]);
  expect(running.settled).toEqual(["sent:a", "sent:b", "sent:c"]);
  await running.session.close();

  for (const end of ["failed", "interrupted", "closed"] as const) {
    const x = await start();
    if (end === "failed") x.reply({ error: { code: -32603, message: "no turn" } });
    else if (end === "interrupted") { void x.session.interrupt(); x.reply({ result: { turn: { id: "turn" } } }); }
    else void x.session.close();
    await expect.poll(() => x.settled, { message: end }).toEqual(["unsent:a", "unsent:b"]);
    const events = await through(x.session.events[Symbol.asyncIterator](), "turn-ended");
    expect(events.some((event) => event.kind === "input-cancelled" && event.inputId !== "first")).toBe(false);
    expect(steered(x.x)).toEqual([]);
    await x.session.close();
  }
});

it("hands back what Codex refused or a stopped turn left unread, in order and before the turn ends", async () => {
  const start = async (holdSteer: boolean) => {
    const x = fixture("alpha", { holdSteer });
    const session = await x.open();
    const events = session.events[Symbol.asyncIterator]();
    await session.send({ id: "first", content: "start" });
    await through(events, "input-started");
    const settled: string[] = [];
    const steer = (id: string) => { void session.steer!({ id, content: id }).then(() => settled.push(`taken:${id}`), () => settled.push(`back:${id}`)); };
    const steers = () => x.frames.filter((frame) => frame.method === "turn/steer");
    const refuse = (id: string) => x.send({ id: steers().find((frame) => frame.params.clientUserMessageId === id)!.id, error: { code: -32600, message: "no active turn to steer" } });
    const read = (id: string) => x.notify("item/started", { item: { id: `item-${id}`, type: "userMessage", clientId: id } });
    const end = (status: string) => x.notify("turn/completed", { turn: { id: "turn", status } });
    const finish = async () => {
      const seen = await through(events, "turn-ended");
      const at = [...settled];
      await session.close();
      return { at, inputs: seen.flatMap((event) => event.kind === "input-started" || event.kind === "input-cancelled" ? [`${event.kind}:${event.inputId}`] : []), ended: seen.at(-1), sent: steers().map((frame) => frame.params.clientUserMessageId) };
    };
    return { session, steer, steers, refuse, read, end, finish, settled };
  };

  // Codex 0.180.0 on a real account: the refusal comes just before the end of the turn, or after it when the host reads late.
  const before = await start(true);
  before.steer("a");
  await expect.poll(() => before.steers().length).toBe(1);
  before.refuse("a"); before.end("completed");
  expect(await before.finish()).toMatchObject({ at: ["back:a"], inputs: [], ended: { result: { status: "success" } } });

  const after = await start(true);
  after.steer("a"); after.steer("b");
  await expect.poll(() => after.steers().length).toBe(2);
  after.end("completed");
  await new Promise((resolve) => setTimeout(resolve, 10));
  after.steer("c");
  expect(after.settled).toEqual([]);
  after.refuse("a"); after.refuse("b");
  expect(await after.finish()).toMatchObject({ at: ["back:a", "back:b", "back:c"], inputs: [], ended: { result: { status: "success" } }, sent: ["a", "b"] });

  // Also measured: a stopped turn drops what it accepted and had not read. What it read stays read.
  const stopped = await start(false);
  stopped.steer("a"); stopped.steer("b"); stopped.steer("c");
  await expect.poll(() => stopped.steers().length).toBe(3);
  stopped.read("a");
  await expect.poll(() => stopped.settled).toEqual(["taken:a"]);
  void stopped.session.interrupt();
  expect(await stopped.finish()).toMatchObject({ at: ["taken:a", "back:b", "back:c"], inputs: ["input-started:a"], ended: { result: { status: "cancelled" } } });

  // A lost connection says nothing about what Codex read, so nothing comes back to be sent twice.
  const lost = await start(true);
  lost.steer("a");
  await expect.poll(() => lost.steers().length).toBe(1);
  void lost.session.close();
  expect(await lost.finish()).toMatchObject({ inputs: ["input-cancelled:a"], ended: { result: { status: "cancelled" } } });
  expect(lost.settled).toEqual(["taken:a"]);
});
