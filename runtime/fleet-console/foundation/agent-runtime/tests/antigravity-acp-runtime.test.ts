import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { OwnedChildRequest } from "@fleet-console/process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAntigravityRuntime, supportsAntigravityAcpPlatform } from "../src/antigravity/index.js";
import type { RuntimeEvent, RuntimeMcpLease, RuntimeOpenRequest, RuntimeSession } from "../src/canonical/index.js";

const fixture = fileURLToPath(new URL("./fixtures/fake-agy.mjs", import.meta.url));
const shell = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

describe.skipIf(!supportsAntigravityAcpPlatform())("Antigravity ACP canonical session", () => {
  let root: string;
  let home: string;
  let slot: string;
  let cwd: string;
  let executable: string;
  let log: string;
  let spawned: OwnedChildRequest[];
  let session: RuntimeSession | undefined;
  let iterator: AsyncIterator<RuntimeEvent>;
  let captured: RuntimeEvent[];
  let cancelled: number;
  let released: number;
  let badEffort: boolean;
  let noRestore: boolean;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "fleet-fake-runtime-")));
    home = path.join(root, "home");
    slot = path.join(root, "Fleet's private slot");
    cwd = path.join(root, "project");
    executable = path.join(root, "agy");
    log = path.join(root, "fake-wire.jsonl");
    for (const dir of [home, slot, cwd]) mkdirSync(dir, { mode: 0o700 });
    writeFileSync(executable, `#!/bin/sh\nexport FAKE_AGY_WIRE_LOG=${shell(log)}\nexec ${shell(process.execPath)} ${shell(fixture)} "$@"\n`, { mode: 0o700 });
    spawned = [];
    captured = [];
    cancelled = 0;
    released = 0;
    badEffort = false;
    noRestore = false;
    session = undefined;
  });
  afterEach(async () => {
    try { await session?.close(); } finally { rmSync(root, { recursive: true, force: true }); }
  });

  function runtime(compactAt?: number, denyDirectEdits = false, allowProjects = true) {
    return createAntigravityRuntime({
      processes: { spawnOwned(request) {
        spawned.push(request);
        expect(request.command).toBe(executable); // no real agy can start from this suite
        const child = spawn(executable, [...request.args], { cwd: request.cwd, env: { ...request.env, ...(badEffort && { FAKE_AGY_BAD_EFFORT: "1" }), ...(noRestore && { FAKE_AGY_NO_RESTORE: "1" }) }, stdio: "pipe", detached: true });
        return Object.assign(child, { killGroup(signal: NodeJS.Signals = "SIGTERM") {
          return child.pid && child.exitCode === null && child.signalCode === null ? process.kill(-child.pid, signal) : false;
        } });
      } }, executablePath: executable,
      ...(allowProjects && { profile: "objective-project" }),
      consoleDataDir: slot, env: { HOME: home, ANTIGRAVITY_GEMINI_DIR: path.join(home, ".gemini"), FLEET_ROLE: "dummy-role", FLEET_MCP_TOKEN: "dummy-inherited-value", AGY_ACCESS_TOKEN: "dummy-model-token" },
      compactAtTokens: () => compactAt,
      ...(denyDirectEdits && { permissionPolicy: { denyDirectEdits: true } }),
    });
  }
  const model = { runtime: "antigravity", id: "fake-carbon" } as const;
  function request(overrides: Partial<RuntimeOpenRequest> = {}): RuntimeOpenRequest {
    return { model, cwd, origin: { mode: "new" }, policy: { settings: "isolated" }, mcp: lease(), ...overrides };
  }
  function lease(endpoints: RuntimeMcpLease["endpoints"] = []) {
    return { bind: vi.fn(async () => ({ endpoints, cancelPending: () => { cancelled += 1; }, release: () => { released += 1; } })) };
  }
  function frames() {
    return readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
  }
  async function open(overrides: Partial<RuntimeOpenRequest> = {}, compactAt?: number, denyDirectEdits = false): Promise<RuntimeSession> {
    session = await runtime(compactAt, denyDirectEdits).open(request(overrides));
    iterator = session.events[Symbol.asyncIterator]();
    return session;
  }
  async function next<K extends RuntimeEvent["kind"]>(kind: K): Promise<Extract<RuntimeEvent, { kind: K }>> {
    while (true) {
      const event = await iterator.next();
      if (event.done) throw new Error(`Session ended before ${kind}`);
      captured.push(event.value);
      if (event.value.kind === kind) return event.value as Extract<RuntimeEvent, { kind: K }>;
    }
  }

  it("requires host profile approval, isolated settings and a fresh lease, before spawning", async () => {
    const port = runtime();
    const mcp = lease();
    const absent = runtime(undefined, false, false);
    expect(absent.getAvailability()).toMatchObject({ available: false, failure: { code: "policy-unavailable" } });
    await expect(absent.open({ ...request({ mcp }), ...{ profile: "objective-project" } })).rejects.toMatchObject({ code: "policy-unavailable" });
    await expect(absent.discoverModels()).rejects.toMatchObject({ code: "policy-unavailable" });
    expect(port.getAvailability()).toEqual({ available: true });
    await expect(port.open(request({ mcp, policy: { settings: "isolated", ambientMcp: "deny" } }))).rejects.toMatchObject({ code: "policy-unavailable" });
    await expect(port.open(request({ mcp: undefined }))).rejects.toMatchObject({ code: "mcp-unavailable" });
    const personal = path.join(home, ".gemini");
    mkdirSync(personal);
    const alias = path.join(root, "settings-alias");
    symlinkSync(personal, alias);
    await expect(port.open(request({ mcp, additionalRoots: [alias] }))).rejects.toMatchObject({ code: "policy-unavailable" });
    await expect(port.open(request({ mcp, policy: { tools: { mode: "restrict", allowBuiltins: ["read_file"] } } })))
      .rejects.toMatchObject({ code: "policy-unavailable" });
    await expect(port.open(request({ mcp: { bind: async () => { throw new Error("private binder detail"); } } })))
      .rejects.toMatchObject({ code: "mcp-unavailable" });
    const crossRole = lease([
      { name: "fleet", transport: "http", url: "http://127.0.0.1:4242/mcp", headers: { Authorization: "Bearer secret-role" } },
      { name: "other", transport: "stdio", command: executable, env: { STOLEN: "secret-role" } },
    ]);
    await expect(port.open(request({ mcp: crossRole }))).rejects.toMatchObject({ code: "mcp-unavailable" });
    expect(released).toBe(1);
    expect(mcp.bind).not.toHaveBeenCalled();
    const changing = lease();
    await expect(port.open(request({ mcp: { bind: async () => {
      writeFileSync(executable, "changed after admission\n");
      return changing.bind();
    } } }))).rejects.toMatchObject({ code: "policy-unavailable" });
    expect(released).toBe(2);
    expect(spawned).toEqual([]);
    expect(existsSync(log)).toBe(false);
  });

  it.each(["load", "resume"] as const)("negotiates %s and uses the freshly supplied MCP connection", async (mode) => {
    const server = createServer((req, res) => {
      res.statusCode = req.headers.authorization === "Bearer replacement-fixture" ? 200 : 401;
      res.end(res.statusCode === 200 ? "new MCP connected" : "stale credentials");
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing fixture TCP address");
    try {
      const saved = { runtime: "antigravity", id: "saved-coordinate" } as const;
      const mcp = lease([{ name: "admiral", transport: "http", rotateOnRestore: true,
        url: `http://127.0.0.1:${address.port}/mcp/admiral`, headers: { Authorization: "Bearer replacement-fixture" } }]);
      const active = await open({ origin: { mode, session: saved }, mcp });
      expect(active.id).toEqual(saved);
      expect(mcp.bind).toHaveBeenCalledWith(expect.objectContaining({ origin: { mode, session: saved } }));
      const frame = frames().find(frame => frame.method === `session/${mode}`);
      expect(frame.params).toMatchObject({ sessionId: saved.id, cwd, mcpServers: [{ name: expect.stringMatching(/^fleet-[a-f0-9]+-0$/) }] });
      expect(frames().some(frame => frame.method === "session/new")).toBe(false);
      if (mode === "load") {
        expect(await next("history-message")).toMatchObject({ role: "user", content: "history prompt" });
        expect(await next("history-message")).toMatchObject({ role: "assistant", content: "history answer" });
        await next("history-end");
        expect(captured.map(event => event.kind)).toEqual(["history-message", "history-message", "history-end"]);
      }
      await active.send({ id: "restored-turn", content: "rebound tool" });
      expect(await next("turn-ended")).toMatchObject({ result: { status: "success", answer: "new MCP connected" } });
      expect(captured.filter(event => event.kind === "history-end")).toHaveLength(mode === "load" ? 1 : 0);
      await active.close();
      expect(released).toBe(1);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  it.each(["load", "resume"] as const)("revokes the partial lease if %s is not negotiated", async (mode) => {
    noRestore = true;
    const saved = { runtime: "antigravity", id: "saved-coordinate" } as const;
    await expect(runtime().open(request({ origin: { mode, session: saved } }))).rejects.toMatchObject({ code: "unsupported" });
    expect(released).toBe(1);
    expect(frames().map(frame => frame.method)).toEqual(["initialize"]);
  });

  it("passes approved workspace roots without importing personal MCP and mediates permission requests", async () => {
    const extra = path.join(root, "extra");
    for (const settings of [path.join(cwd, ".agents"), path.join(extra, ".agents"), path.join(home, ".gemini", "config")]) {
      mkdirSync(settings, { recursive: true });
      writeFileSync(path.join(settings, "mcp_config.json"), "{}\n");
    }
    const mcp = lease([
      { name: "local_http", transport: "http", url: "http://127.0.0.1:4242/mcp", headers: { Authorization: "Bearer dummy-role-secret", "X-Fake": "dummy-header" } },
      { name: "local_stdio", transport: "stdio", command: executable, args: ["test-only"], env: { EXPLICIT: "dummy-stdio-value" } },
    ]);
    const active = await open({ model: { runtime: "antigravity", id: "fake-neon" }, effort: "xhigh", instructions: { mode: "append", text: "Fake append" }, mcp,
      additionalRoots: [extra], policy: { settings: "isolated" },
    }, undefined, true);
    const opened = frames().find(frame => frame.method === "session/new");
    expect(opened.params).toMatchObject({ additionalDirectories: [extra], _meta: { antigravity: { systemPrompt: { append: "Fake append" } } }, mcpServers: [
      { type: "http", name: "local_http", headers: [{ name: "Authorization", value: "Bearer dummy-role-secret" }, { name: "X-Fake", value: "dummy-header" }] },
      { name: "local_stdio", command: executable, args: ["test-only"], env: [{ name: "EXPLICIT", value: "dummy-stdio-value" }] },
    ] });
    expect(spawned[0]).toMatchObject({ cwd, args: ["acp", "--gemini-dir", path.join(slot, "antigravity-gemini")], env: { HOME: home, PATH: "/usr/bin:/bin" } });
    expect(spawned[0]?.env).toEqual({ HOME: home, PATH: "/usr/bin:/bin" });
    expect(frames()).toContainEqual({ fakeWorkspaceMcp: [true, true], fakeFleetMcp: false });
    expect(readFileSync(path.join(home, ".gemini", "config", "mcp_config.json"), "utf8")).toBe("{}\n");
    expect((await active.listModels?.())?.find(item => item.model.id === "fake-neon")?.efforts?.map(item => item.id)).toContain("xhigh");
    await active.send({ id: "tools", content: [{ kind: "text", text: "tools" }, { kind: "image", mediaType: "image/png", base64: "AA==" }] });
    const shellAllow = await next("permission-requested");
    expect(shellAllow.request.call).toEqual({ id: "shell-allow", tool: { source: "builtin", name: "run_command" } });
    expect(frames().filter(frame => frame.result?.outcome).map(frame => [frame.id, frame.result.outcome.optionId]))
      .toEqual([["direct-edit", "deny"], ["unknown", "deny"], ["ambiguous", "deny"]]); // no valid shell response before a host decision
    await active.respondToPermission(shellAllow.request.id, { decision: "allow-once" });
    const shellDeny = await next("permission-requested");
    expect(shellDeny.request.call.id).toBe("shell-deny");
    await active.respondToPermission(shellDeny.request.id, { decision: "deny" });
    expect((await next("turn-ended")).result).toMatchObject({ status: "success", answer: "deny,deny,deny,allow,deny", usage: { inputTokens: 55 } });
    expect(frames().filter(frame => frame.result?.outcome).map(frame => [frame.id, frame.result.outcome.optionId])).toEqual([
      ["direct-edit", "deny"], ["unknown", "deny"], ["ambiguous", "deny"], ["shell-allow", "allow"], ["shell-deny", "deny"],
    ]);
    expect(captured.filter(event => event.kind === "permission-requested").map(event => event.request.call.id)).toEqual(["shell-allow", "shell-deny"]);
    expect(captured.map(event => event.kind)).toEqual(expect.arrayContaining(["input-started", "thinking", "tool-start", "permission-ended", "tool-end"]));
    expect(JSON.stringify(captured)).not.toContain("dummy-role-secret");
    expect(captured.filter(event => event.kind === "thinking").map(event => event.text).join("")).toBe("thinking [redacted]");
    expect(cancelled).toBe(1); // Ending a turn also clears its host-side authority.
    expect(frames().find(frame => frame.method === "session/prompt").params.prompt[1]).toEqual({ type: "image", mimeType: "image/png", data: "AA==" });
    await active.close();
    await next("session-ended");
    expect(released).toBe(1);
    expect(readdirSync(slot)).toEqual(["antigravity-gemini"]);
    expect(readdirSync(path.join(extra, ".agents"))).toEqual(["mcp_config.json"]);
  });

  it("scopes ordinary Objective approvals separately from unbound MCP and subagent requests", async () => {
    let kept = false;
    const port = runtime().withObjectivePermissions(() => kept);
    const mcp = lease([{ name: "local_http", transport: "http", url: "http://127.0.0.1:4242/mcp" }]);
    for (const initiallyKept of [false, true]) {
      kept = initiallyKept;
      session = await port.open(request({ mcp }));
      iterator = session.events[Symbol.asyncIterator]();
      kept = !initiallyKept; // A settings change never changes an already running child.
      await session.send({ id: "permissions", content: "objective-permissions" });
      const builtin = await next("permission-requested");
      expect(builtin.request.call.tool).toEqual({ source: "builtin", name: "search_workspace" });
      await session.respondToPermission(builtin.request.id, { decision: "allow-once" });
      const registered = await next("permission-requested");
      expect(registered.request.call.tool).toEqual({ source: "mcp", server: "local_http", name: "probe" });
      await session.respondToPermission(registered.request.id, { decision: "allow-once" });
      if (initiallyKept) {
        const subagent = await next("permission-requested");
        expect(subagent.request.call).toEqual({ id: "subagent", tool: { source: "builtin", name: "invoke_subagent" } });
        await session.respondToPermission(subagent.request.id, { decision: "allow-once" });
      }
      expect((await next("turn-ended")).result).toMatchObject({
        status: "success", answer: `allow,allow,deny,${initiallyKept ? "allow" : "deny"},deny`,
      });
      await session.close();
    }
  });

  it("discovers selectable models only by an explicit, empty and cancellable host session", async () => {
    const port = runtime();
    expect(port.getAvailability()).toEqual({ available: true });
    expect(port.readConfirmedModels()).toBeUndefined();
    expect(await port.listModels()).toBeUndefined();
    const gitMarker = path.join(root, ".git");
    mkdirSync(gitMarker);
    await expect(port.discoverModels()).rejects.toMatchObject({ code: "policy-unavailable" });
    expect(spawned).toHaveLength(0); // even a scratch subdirectory would inherit this workspace
    rmSync(gitMarker, { recursive: true });
    const cancelledDiscovery = port.discoverModels();
    await expect(port.discoverModels()).rejects.toMatchObject({ code: "invalid-request" });
    await vi.waitFor(() => expect(existsSync(log) && frames().some(frame => frame.method === "session/new")).toBe(true));
    port.invalidateModels();
    await expect(cancelledDiscovery).rejects.toMatchObject({ code: "cancelled" });
    expect(port.readConfirmedModels()).toBeUndefined();
    expect(readdirSync(slot)).toEqual([]);
    rmSync(log);

    const models = await port.discoverModels();
    expect(models.map(({ model, efforts, defaultEffort }) => [model.id, efforts, defaultEffort])).toEqual([
      ["fake-carbon", [{ id: "low", label: "low" }, { id: "high", label: "high" }], "high"],
      ["fake-neon", [{ id: "low", label: "low" }, { id: "high", label: "high" }, { id: "xhigh", label: "Extra high" }], "xhigh"],
    ]);
    const snapshot = JSON.parse(JSON.stringify(port.captureModelSnapshot()));
    const restored = runtime();
    expect(restored.restoreModelSnapshot({ ...snapshot, models: snapshot.models.map(({ model, label }: { model: unknown; label: string }) => ({ model, label })) })).toBe(false);
    expect(restored.restoreModelSnapshot({ ...snapshot, models: [{ ...snapshot.models[0], defaultEffort: "unconfirmed" }] })).toBe(false);
    expect(restored.restoreModelSnapshot(snapshot)).toBe(true);
    expect(restored.readConfirmedModels()).toEqual(models);
    expect(port.readConfirmedModels()).toBe(models);
    expect(await port.listModels()).toBe(models);
    expect(spawned).toHaveLength(2);
    const successful = spawned[1];
    expect(successful.cwd).toContain("agy-discovery-");
    expect(successful.args).toEqual(["acp", "--gemini-dir", path.join(path.dirname(successful.cwd!), "antigravity-gemini")]);
    expect(successful.env).toEqual({ HOME: home, PATH: "/usr/bin:/bin" });
    expect(frames().filter(frame => frame.method).map(frame => frame.method)).toEqual(["initialize", "session/new", "session/set_config_option", "session/close"]);
    expect(frames().find(frame => frame.method === "session/set_config_option").params).toMatchObject({ configId: "model", value: "fake-neon" });
    expect(frames().find(frame => frame.method === "session/new").params).toEqual({ cwd: successful.cwd, mcpServers: [] });
    expect(frames()).toContainEqual({ fakeWorkspaceMcp: [false], fakeFleetMcp: false });
    expect(readdirSync(slot)).toEqual([]);

    writeFileSync(executable, "replacement executable bytes\n");
    expect(port.getAvailability()).toEqual({ available: true });
    expect(port.readConfirmedModels()).toBeUndefined();
    expect(await port.listModels()).toBeUndefined();
    rmSync(executable);
    await expect(port.discoverModels()).rejects.toMatchObject({ code: "unsupported" });
    await expect(port.open(request())).rejects.toMatchObject({ code: "unsupported" });
    expect(spawned).toHaveLength(2);
  });

  it("does not publish a partial roster if model selection returns an invalid effort default", async () => {
    const port = runtime();
    badEffort = true;
    await expect(port.discoverModels()).rejects.toMatchObject({ code: "unsupported" });
    expect(port.readConfirmedModels()).toBeUndefined();
    expect(port.captureModelSnapshot()).toBeUndefined();
    expect(readdirSync(slot)).toEqual([]);
  });

  it("advertises distinct native commands, executes their literal arguments and rejects withdrawn commands", async () => {
    const active = await open({}, 100);
    await next("commands-changed");
    expect(await active.listCommands?.()).toEqual([
      { name: "compact", description: "Compact" },
      { name: "schedule", description: "Schedule a fixture", argumentHint: "<time>" },
      { name: "rename", description: "Rename a fixture" },
    ]);
    await expect(active.send({ id: "invalid", content: "/unadvertised" })).rejects.toMatchObject({ code: "invalid-request" });
    await active.send({ id: "command", content: "/schedule later" });
    expect(await next("turn-ended")).toMatchObject({ turnId: "command", result: { status: "success", answer: "fixture scheduled" } });
    await vi.waitFor(async () => expect((await active.listCommands?.())?.map(command => command.name)).toEqual(["compact", "rename"]));
    await expect(active.send({ id: "withdrawn", content: "/schedule later" })).rejects.toMatchObject({ code: "invalid-request" });
    await active.send({ id: "manual-compact", content: "/compact" });
    expect(await next("turn-ended")).toMatchObject({ turnId: "manual-compact", result: { status: "failed", failure: { code: "incomplete" } } });
    await active.close();
    await next("session-ended");
    expect(frames().filter(frame => frame.method === "session/prompt").map(frame => frame.params.prompt[0].text)).toEqual(["/schedule later", "/compact"]);
    expect(captured.filter(event => event.kind === "turn-ended").map(event => event.turnId)).toEqual(["command", "manual-compact"]);
  });

  it("settles one turn for an early end_turn handoff and requests compaction once without inventing completion", async () => {
    const active = await open({}, 100);
    await active.send({ id: "first", content: "hold" });
    await active.steer?.({ id: "followup", content: "steer" });
    expect((await next("turn-ended")).result).toMatchObject({ status: "success", answer: "steered" });
    await vi.waitFor(() => expect(frames().filter(frame => frame.params?.prompt?.[0]?.text === "/compact")).toHaveLength(1));
    await active.close();
    await next("session-ended");
    expect(captured.filter(event => event.kind === "input-started").map(event => event.inputId)).toEqual(["first", "followup"]);
    expect(captured.filter(event => event.kind === "turn-ended")).toHaveLength(1);
    expect(captured.some(event => event.kind === "compaction" || event.kind === "history-end")).toBe(false);
    expect(captured.map(event => event.sequence)).toEqual(captured.map((_, i) => i + 1));
  });

  it.each([false, true])("steers after prior output and optional outstanding permission (%s) without a second logical turn", async (withPermission) => {
    const active = await open();
    await active.send({ id: "original", content: withPermission ? "hold-after-permission" : "hold-after-output" });
    expect((await next("text")).text).toBe("before steer. ");
    const permission = withPermission ? await next("permission-requested") : undefined;
    await active.steer!({ id: "replacement", content: "late-steer" });
    expect(await next("turn-ended")).toMatchObject({ turnId: "original", result: { status: "success", answer: "before steer. more old output. after steer." } });
    await expect(active.steer!({ id: "replacement", content: "ignored" })).rejects.toMatchObject({ code: "invalid-request" });
    if (permission) {
      await expect(active.respondToPermission(permission.request.id, { decision: "allow-once" })).rejects.toMatchObject({ code: "invalid-request" });
      await vi.waitFor(() => expect(frames().filter(frame => frame.id === "held-permission")).toEqual([
        { jsonrpc: "2.0", id: "held-permission", result: { outcome: { outcome: "cancelled" } } },
      ]));
      expect(captured.filter(event => event.kind === "permission-ended")).toMatchObject([{ outcome: "cancelled" }]);
      expect(captured.filter(event => event.kind === "tool-end")).toMatchObject([{ callId: "held-permission", status: "cancelled" }]);
      const toolEnd = captured.findIndex(event => event.kind === "tool-end");
      const replacementStart = captured.findIndex(event => event.kind === "input-started" && event.inputId === "replacement");
      expect(toolEnd).toBeLessThan(replacementStart);
    }
    await active.close();
    await next("session-ended");
    expect(captured.filter(event => event.kind === "input-started").map(event => event.inputId)).toEqual(["original", "replacement"]);
    expect(captured.filter(event => event.kind === "turn-ended")).toHaveLength(1);
  });

  it("cancels both outstanding wire prompts once and can send a subsequent turn", async () => {
    const active = await open();
    await active.send({ id: "original", content: "hold-after-output" });
    await next("text");
    await active.steer!({ id: "replacement", content: "hold-steer" });
    await Promise.all([active.interrupt(), active.interrupt()]);
    expect(await next("turn-ended")).toMatchObject({ turnId: "original", result: { status: "cancelled" } });
    await expect(active.send({ id: "replacement", content: "duplicate" })).rejects.toMatchObject({ code: "invalid-request" });
    await active.send({ id: "after", content: "followup" });
    expect(await next("turn-ended")).toMatchObject({ turnId: "after", result: { status: "success" } });
    expect(captured.filter(event => event.kind === "input-cancelled").map(event => event.inputId)).toEqual(["replacement"]);
    expect(captured.filter(event => event.kind === "turn-ended").map(event => event.turnId)).toEqual(["original", "after"]);
    expect(frames().filter(frame => frame.method === "session/cancel")).toHaveLength(1);
  });

  it("fails once rather than guessing when the replacement replies before the original", async () => {
    const active = await open();
    await active.send({ id: "original", content: "hold-after-output" });
    await next("text");
    await active.steer!({ id: "replacement", content: "reverse-steer" });
    expect(await next("turn-ended")).toMatchObject({ turnId: "original", result: { status: "failed" } });
    await next("session-ended");
    expect(captured.filter(event => event.kind === "input-cancelled").map(event => event.inputId)).toEqual(["replacement"]);
    expect(captured.filter(event => event.kind === "turn-ended")).toHaveLength(1);
  });

  it("waits for wire cancellation, clears pending authority, and revokes the lease on process loss", async () => {
    const active = await open({ mcp: lease() });
    await active.send({ id: "cancel-me", content: "hold" });
    await Promise.all([active.interrupt(), active.interrupt()]);
    expect(frames()).toContainEqual({ cancelReplySent: true });
    expect((await next("turn-ended")).result.status).toBe("cancelled");
    expect(cancelled).toBe(1);
    expect(released).toBe(0);
    await active.send({ id: "lose-me", content: "exit" });
    expect((await next("turn-ended")).result).toMatchObject({ status: "failed", failure: { code: "disconnected" } });
    await next("session-ended");
    expect(released).toBe(1);
    expect(captured.filter(event => event.kind === "input-cancelled").map(event => event.inputId)).toEqual(["cancel-me", "lose-me"]);
    expect((await iterator.next()).done).toBe(true);
  });

  it("lets the ordinary port ask about an edit instead of inheriting the commander's denial", async () => {
    const active = await open();
    await active.send({ id: "edit", content: "edit" });
    const permission = await next("permission-requested");
    expect(permission.request.call.tool).toEqual({ source: "builtin", name: "write_file" });
    await active.respondToPermission(permission.request.id, { decision: "allow-once" });
    expect((await next("turn-ended")).result).toMatchObject({ status: "success", answer: "allow" });
  });
});
