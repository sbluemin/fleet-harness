import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAntigravityRuntime } from "@fleet-console/agent-runtime/antigravity";
import type { RuntimeEvent, RuntimeMcpLease, RuntimeOpenRequest, RuntimePort, RuntimeSession } from "@fleet-console/agent-runtime/canonical";
import { afterEach, expect, it, vi } from "vitest";
import { createObjectiveAntigravityStaging } from "../../../core/host/bootstrap/objective-antigravity.js";
import { composeObjectiveAntigravityRuntime, type ObjectiveAntigravityExtensionsOptions } from "./objective-antigravity-extensions.js";
import { createCommodoreOwnership } from "./ownership.js";
import { createCommodorePlugins } from "./plugins.js";

const origin = "http://127.0.0.1:42110";
const temp: string[] = [];
afterEach(() => { for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

function fakeRuntime({ failAfterBind = false } = {}) {
  type Wire = { readonly request: RuntimeOpenRequest; lease?: RuntimeMcpLease; lose(): void; closes: number };
  const wires: Wire[] = [];
  const runtime: RuntimePort = { id: "antigravity", capabilities: {}, async open(request) {
    let end!: () => void;
    const closed = new Promise<void>(resolve => { end = resolve; });
    const state: Wire = { request, lose: end, closes: 0 };
    wires.push(state);
    state.lease = await request.mcp!.bind({ runtime: "antigravity", origin: request.origin, signal: request.signal! });
    // This fake deliberately does not revoke on failed open; the composition must do it itself.
    if (failAfterBind) throw new Error("fake ACP lost while opening");
    const result: RuntimeSession = {
      id: { runtime: "antigravity", id: `session-${wires.length}` }, capabilities: {},
      events: { async *[Symbol.asyncIterator](): AsyncGenerator<RuntimeEvent> { await closed; yield { sequence: 1, kind: "session-ended" }; } },
      async send() {}, async interrupt() {}, async respondToPermission() {},
      async close() { state.closes++; await state.lease?.release(); end(); },
    };
    return result;
  } };
  return { runtime, wires };
}
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-objective-extensions-"));
  temp.push(root);
  const put = (file: string, value: string) => { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, value, { mode: 0o600 }); };
  const stagingParent = fs.realpathSync(root);
  const stage = path.join(stagingParent, "stage");
  fs.mkdirSync(stage, { mode: 0o700 });
  const home = path.join(stagingParent, "synthetic-home/.gemini/config/skills");
  const skill = (name: string, body: string) => `---\nname: ${name}\ndescription: Review notes\n---\n${body}\n`;
  put(path.join(home, "kept/SKILL.md"), skill("kept", "Official home Markdown"));
  put(path.join(home, "tip/SKILL.md"), skill("tip", "Collision with selected plugin"));
  put(path.join(home, "renamed/SKILL.md"), skill("bundled", "Collision through a declared name"));
  put(path.join(home, "kept/tool.sh"), "# never load me");
  put(path.join(home, "../mcp_config.json"), "{}\n");
  fs.symlinkSync(path.join(home, "kept/SKILL.md"), path.join(home, "../linked-skill"));
  fs.mkdirSync(path.join(home, "outside"));
  fs.symlinkSync(path.join(home, "../linked-skill"), path.join(home, "outside/SKILL.md"));
  const pluginRoot = path.join(stagingParent, "fleet-plugins");
  const entries: Record<string, Array<{ installPath: string; version: string }>> = {};
  const install = (id: string, desc: string, withMcp = false) => {
    const name = id.split("@")[0]!;
    const installPath = path.join(pluginRoot, "claude/plugins/cache", id, "1");
    put(path.join(installPath, ".claude-plugin/plugin.json"), JSON.stringify({ name, version: "1" }));
    put(path.join(installPath, "skills/tip/SKILL.md"), skill("tip", desc));
    put(path.join(installPath, "commands/inspect.md"), `---\ndescription: Inspect\n---\n${desc} command\n`);
    put(path.join(installPath, "hooks/hooks.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "do-not-run" }] }] } }));
    if (withMcp) put(path.join(installPath, ".mcp.json"), JSON.stringify({ mcpServers: {
      allowed: { type: "http", url: "https://plugin.example.test/mcp" },
      denied: { type: "http", url: "https://denied.example.test/mcp" },
      local: { type: "stdio", command: "/usr/bin/no-plugin-spawn" },
    } }));
    entries[id] = [{ installPath, version: "1" }];
  };
  install("alpha@global", "Global chosen", true);
  install("alpha@owner", "Must not shadow global");
  install("kept@owner", "Selected owner plugin");
  install("absent@owner", "Excluded owner plugin");
  install("off@global", "Excluded global plugin");
  put(path.join(pluginRoot, "claude/plugins/installed_plugins.json"), JSON.stringify({ plugins: entries }));
  put(path.join(pluginRoot, "registry.json"), JSON.stringify({ version: 1, marketplaces: [], trusted: { "alpha@global": "1" } }));
  const service = createCommodorePlugins({ root: pluginRoot, executable: async () => { throw new Error("No CLI permitted"); } });
  // Even exact evidence does not override the connection's intentionally disabled hook capability.
  const proof = service.reviewAntigravityPlugin({ id: "alpha@global", reviewerScope: "synthetic" });
  service.approveAntigravityPlugin({ id: proof.id, reviewId: proof.reviewId, reviewerScope: "synthetic" });
  const { antigravityInputs } = service;
  const plugins = { antigravityInputs: vi.fn(antigravityInputs) };
  let selection = { global: ["alpha@global", "off@global"], own: ["alpha@owner", "kept@owner", "absent@owner"], globalExcluded: ["alpha@global", "off@global"], ownExcluded: ["absent@owner"] };
  const events: string[] = [];
  const baseMcp: ObjectiveAntigravityExtensionsOptions["baseMcp"] = {
    async bind() {
      events.push("base.bind");
      const token = `fleet-token-${events.length}`;
      return { endpoints: [{ name: "fleet-essential", transport: "http", url: `${origin}/mcp/fleet-essential`, headers: { Authorization: `Bearer ${token}` } }],
        cancelPending() { throw new Error("use existing beginTurn settlement"); }, release() { events.push("base.release"); } };
    },
    beginTurn() { events.push("base.begin"); return { settle: () => { events.push("base.settle"); }, cancel: () => { events.push("base.cancel"); } }; },
  };
  const scope = { objectiveId: "objective", commodoreId: "owner", role: "commander" as const, cwd: stagingParent };
  const deps = { scope, baseMcp, plugins, stagingParent: stage, homeSkillsDirectory: home, fleetSkillNames: ["bundled"], readSelection: () => selection };
  const request: Omit<RuntimeOpenRequest, "mcp"> = {
    origin: { mode: "new" }, model: { runtime: "antigravity", id: "gemini" }, cwd: scope.cwd,
    policy: { settings: "isolated" }, additionalRoots: [path.join(stagingParent, "existing")],
  };
  return { scope, deps, stage, home, consoleDataDir: stagingParent, plugins, request, events, select: (next: typeof selection) => { selection = next; } };
}

it.skipIf(process.platform !== "darwin" || process.arch !== "arm64").each(["plugin", "home", "both"] as const)("starts the real ACP adapter with %s staging inside the Console data root", async (kind) => {
  const f = fixture();
  const stagingParent = path.join(f.consoleDataDir, "objective-antigravity-extensions");
  fs.mkdirSync(stagingParent, { mode: 0o700 });
  const staging = createObjectiveAntigravityStaging(stagingParent);
  const authorize = vi.fn(staging.admitRoots);
  const ownership = createCommodoreOwnership({ consoleDataDir: f.consoleDataDir, workspaceHash: () => "theater" });
  const commodoreId = ownership.create();
  const { cwd } = ownership.creation(commodoreId);
  const executable = path.join(f.consoleDataDir, "agy");
  const log = path.join(f.consoleDataDir, "wire.jsonl");
  const script = fileURLToPath(new URL("../../../foundation/agent-runtime/tests/fixtures/fake-agy.mjs", import.meta.url));
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  fs.writeFileSync(executable, `#!/bin/sh\nexport FAKE_AGY_WIRE_LOG=${quote(log)}\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`, { mode: 0o700 });
  const spawnOwned = vi.fn<Parameters<typeof createAntigravityRuntime>[0]["processes"]["spawnOwned"]>((request) => {
    expect(request.command).toBe(executable);
    const child = spawn(executable, [...request.args], { cwd: request.cwd, env: { ...request.env }, stdio: "pipe", detached: true });
    return Object.assign(child, { killGroup(signal: NodeJS.Signals = "SIGTERM") {
      return child.pid && child.exitCode === null && child.signalCode === null ? process.kill(-child.pid, signal) : false;
    } });
  });
  const runtime = createAntigravityRuntime({ processes: { spawnOwned }, executablePath: executable,
    consoleDataDir: f.consoleDataDir, env: { HOME: path.join(f.consoleDataDir, "synthetic-home") }, profile: "objective-project",
    isManagedWorkspace: ownership.isManagedObjectiveDirectory, isStagedRoot: staging.isStagedRoot,
  });
  if (kind === "home") f.select({ global: [], own: [], globalExcluded: [], ownExcluded: [] });
  const additionalRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-external-workspace-")));
  temp.push(additionalRoot);
  const scope = { ...f.scope, commodoreId, cwd };
  const { port, mcp } = composeObjectiveAntigravityRuntime({ ...f.deps, scope, stagingParent, runtime, admitRoots: authorize, allowReviewedHooks: true,
    ...(kind === "plugin" ? { homeSkillsDirectory: undefined } : {}),
  });
  const request = { ...f.request, cwd, model: { runtime: "antigravity", id: "fake-carbon" }, mcp, additionalRoots: [additionalRoot] } as const;
  const session = await port.open(request);
  try {
    expect(spawnOwned).toHaveBeenCalledTimes(1);
    const frames = fs.readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
    const [external, ...staged]: string[] = frames.find(frame => frame.method === "session/new").params.additionalDirectories;
    expect(external).toBe(additionalRoot);
    expect(staged).toHaveLength(kind === "both" ? 2 : 1);
    expect(authorize).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal), staged);
    for (const signal of [undefined, new AbortController().signal, authorize.mock.calls[0]![0]]) {
      // The directories still exist, but the grant was tied to the completed opening.
      await expect(runtime.open({ ...request, signal, additionalRoots: staged })).rejects.toMatchObject({ code: "policy-unavailable" });
    }
    expect(spawnOwned).toHaveBeenCalledTimes(1);
    const [first, second] = staged;
    expect(staged.every(root => root.startsWith(`${stagingParent}${path.sep}`))).toBe(true);
    if (kind !== "home") {
      const pluginRoot = path.join(first!, ".agents/plugins");
      expect(fs.existsSync(path.join(pluginRoot, "alpha/skills/tip/SKILL.md"))).toBe(true);
      expect(JSON.parse(fs.readFileSync(path.join(pluginRoot, "alpha/hooks.json"), "utf8"))).toEqual({
        alpha: { SessionStart: [{ type: "command", timeout: 60, command: "do-not-run" }] },
      });
      expect(fs.existsSync(path.join(pluginRoot, "kept/hooks.json"))).toBe(false);
      expect(fs.existsSync(path.join(first!, ".agents/hooks.json"))).toBe(false);
    }
    if (kind !== "plugin") expect(fs.readdirSync(path.join((second ?? first)!, ".agents/skills/kept"))).toEqual(["SKILL.md"]);
  } finally { await session.close(); }
  expect(fs.readdirSync(stagingParent)).toEqual([]);
});

it("uses the Claude Objective selection and official home Markdown in scoped roots, then removes them after connection loss", async () => {
  const f = fixture();
  const { runtime, wires } = fakeRuntime();
  const { port, mcp } = composeObjectiveAntigravityRuntime({ ...f.deps, runtime });
  const first = await port.open({ ...f.request, mcp });
  const wire = wires[0]!;
  expect(wire.request.policy).toBe(f.request.policy);
  expect(wire.request.policy).toEqual({ settings: "isolated" });
  expect(f.plugins.antigravityInputs).toHaveBeenCalledWith(["alpha@global", "kept@owner"]);
  const [existing, plugin, home] = wire.request.additionalRoots!;
  expect(existing).toBe(f.request.additionalRoots![0]);
  expect(fs.readdirSync(path.join(plugin!, ".agents/plugins")).sort()).toEqual(["alpha", "kept"]);
  expect(fs.readFileSync(path.join(plugin!, ".agents/plugins/alpha/skills/tip/SKILL.md"), "utf8")).toContain("Global chosen");
  expect(fs.readFileSync(path.join(plugin!, ".agents/plugins/alpha/skills/alpha-cmd-inspect/SKILL.md"), "utf8")).toContain("Global chosen command");
  expect(fs.existsSync(path.join(plugin!, ".agents/plugins/alpha/hooks.json"))).toBe(false);
  expect(fs.existsSync(path.join(plugin!, ".agents/plugins/alpha/mcp_config.json"))).toBe(false);
  expect(fs.readdirSync(path.join(home!, ".agents/skills"))).toEqual(["kept"]);
  expect(fs.readdirSync(path.join(home!, ".agents/skills/kept"))).toEqual(["SKILL.md"]);
  expect(fs.existsSync(path.join(f.home, "kept/tool.sh"))).toBe(true);
  expect(wire.lease?.endpoints.map(endpoint => endpoint.name)).toEqual(["fleet-essential"]);

  const settled = mcp.beginTurn();
  settled.settle();
  const nextTurn = mcp.beginTurn();
  settled.cancel(); // A stale handle must not touch the next turn.
  nextTurn.cancel();
  expect(f.events).toEqual(["base.bind", "base.begin", "base.settle", "base.begin", "base.cancel"]);

  wire.lose();
  const drained: RuntimeEvent[] = [];
  for await (const event of first.events) {
    drained.push(event);
    if (event.kind === "session-ended") expect(fs.readdirSync(f.stage)).toEqual([]);
  }
  expect(drained).toEqual([{ sequence: 1, kind: "session-ended" }]);
  expect(fs.readdirSync(f.stage)).toEqual([]);
  expect(wire.closes).toBe(1);

  f.select({ global: [], own: ["kept@owner"], globalExcluded: [], ownExcluded: [] });
  const policy = { settings: "isolated", ambientMcp: "deny" } as const;
  const next = await port.open({ ...f.request, mcp, policy });
  expect(wires[1]?.request.policy).toBe(policy);
  expect(f.plugins.antigravityInputs).toHaveBeenLastCalledWith(["kept@owner"]);
  expect(wires[1]?.lease?.endpoints).not.toEqual(wire.lease?.endpoints);
  await expect(wire.request.mcp!.bind({ runtime: "antigravity", origin: f.request.origin, signal: new AbortController().signal })).rejects.toThrow();
  await next.close();
  expect(fs.readdirSync(f.stage)).toEqual([]);
});

it("requires role and explicit served authorization and revokes plugin call authority at the actual turn boundary", async () => {
  const f = fixture();
  const { runtime, wires } = fakeRuntime();
  type Bind = NonNullable<ObjectiveAntigravityExtensionsOptions["pluginMcp"]>["authorizeAndBind"];
  let gate: (() => AbortSignal | undefined) | undefined;
  const bind = vi.fn<Bind>(async ({ scope, candidate, acquireToolCallSignal }) => {
    if (scope.role !== "commander" || candidate.declaration.server !== "allowed") return null;
    expect(scope).toMatchObject({ objectiveId: "objective", commodoreId: "owner" });
    gate = acquireToolCallSignal;
    return {
      endpoint: { name: candidate.name, transport: "http", url: `${origin}/mcp/${candidate.name}`, headers: { Authorization: "Bearer explicitly-approved-plugin" } },
      cancelPending() { f.events.push("plugin.cancelPending"); }, release() { f.events.push("plugin.release"); },
    };
  });
  const { port, mcp } = composeObjectiveAntigravityRuntime({ ...f.deps, runtime, pluginMcp: { origin, authorizeAndBind: bind } });
  const session = await port.open({ ...f.request, mcp });
  expect(bind.mock.calls.map(([input]) => input.candidate.declaration.server)).toEqual(["allowed", "denied"]);
  expect(wires[0]?.lease?.endpoints.map(endpoint => endpoint.name)).toEqual(["fleet-essential", "plugin-alpha-allowed"]);
  expect(gate?.()).toBeUndefined();
  const first = mcp.beginTurn();
  const toolSignal = gate?.();
  expect(toolSignal?.aborted).toBe(false);
  expect(() => mcp.beginTurn()).toThrow();
  await wires[0]?.lease?.cancelPending();
  first.settle();
  expect(toolSignal?.aborted).toBe(true);
  expect(gate?.()).toBeUndefined();
  expect(f.events.slice(1)).toEqual(["base.begin", "base.settle", "plugin.cancelPending"]);
  const second = mcp.beginTurn();
  const nextSignal = gate?.();
  expect(nextSignal).not.toBe(toolSignal);
  second.cancel();
  expect(nextSignal?.aborted).toBe(true);
  await session.close();
  expect(f.events.slice(-4)).toEqual(["base.cancel", "plugin.cancelPending", "base.release", "plugin.release"]);

  const member = composeObjectiveAntigravityRuntime({ ...f.deps, scope: { ...f.scope, role: "member" }, runtime, pluginMcp: { origin, authorizeAndBind: bind } });
  const memberSession = await member.port.open({ ...f.request, mcp: member.mcp });
  expect(wires[1]?.lease?.endpoints.map(endpoint => endpoint.name)).toEqual(["fleet-essential"]);
  await memberSession.close();
  await expect(port.open({ ...f.request, mcp: member.mcp })).rejects.toThrow();
  await expect(port.open({ ...f.request, cwd: "/another-objective", mcp })).rejects.toThrow();
  await expect(port.open({ ...f.request, policy: { ambientMcp: "deny" }, mcp })).rejects.toMatchObject({ code: "invalid-request" });
  expect(() => composeObjectiveAntigravityRuntime({ ...f.deps, scope: { ...f.scope, role: "commodore" as never }, runtime })).toThrow();
  expect(fs.readdirSync(f.stage)).toEqual([]);
});

it("cleans a cancelled private converter before any provider connection or role authority is opened", async () => {
  const f = fixture();
  const { runtime, wires } = fakeRuntime();
  const stopping = new AbortController();
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const actor = composeObjectiveAntigravityRuntime({ ...f.deps, runtime, async convert({ source, home, outputParent, signal }) {
    expect(home.startsWith(`${f.stage}${path.sep}`)).toBe(true);
    expect(outputParent.startsWith(`${home}${path.sep}`)).toBe(true);
    expect(fs.existsSync(path.join(source, ".mcp.json"))).toBe(false);
    expect(fs.existsSync(path.join(source, "hooks/hooks.json"))).toBe(false);
    entered();
    await new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  } });
  const stopped = expect(actor.port.open({ ...f.request, mcp: actor.mcp, signal: stopping.signal })).rejects.toMatchObject({ code: "cancelled" });
  await started;
  stopping.abort();
  await stopped;
  expect(wires).toEqual([]);
  expect(f.events).toEqual([]);
  expect(fs.readdirSync(f.stage)).toEqual([]);
});

it("rejects a direct external endpoint or leaked Fleet bearer and releases partial authorization and staged roots", async () => {
  const f = fixture();
  const { runtime } = fakeRuntime();
  const pluginRelease = vi.fn();
  let unsafe = "https://plugin.example.test/mcp";
  const actor = composeObjectiveAntigravityRuntime({ ...f.deps, runtime, pluginMcp: { origin, async authorizeAndBind({ candidate }) {
    return { endpoint: { transport: "http", name: candidate.name, url: unsafe, headers: { Authorization: "Bearer fleet-token-1" } },
      release: pluginRelease, cancelPending() {} };
  } } });
  await expect(actor.port.open({ ...f.request, mcp: actor.mcp })).rejects.toMatchObject({ code: "mcp-unavailable" });
  expect(pluginRelease).toHaveBeenCalledTimes(1);
  expect(f.events).toEqual(["base.bind", "base.release"]);
  expect(fs.readdirSync(f.stage)).toEqual([]);
  unsafe = `${origin}/mcp/plugin-alpha-allowed`;
  f.events.length = 0;
  await expect(actor.port.open({ ...f.request, mcp: actor.mcp })).rejects.toMatchObject({ code: "mcp-unavailable" });
  expect(pluginRelease).toHaveBeenCalledTimes(2);
  expect(f.events).toEqual(["base.bind", "base.release"]);
  expect(fs.readdirSync(f.stage)).toEqual([]);

  const failed = fakeRuntime({ failAfterBind: true });
  const clean = composeObjectiveAntigravityRuntime({ ...f.deps, runtime: failed.runtime });
  await expect(clean.port.open({ ...f.request, mcp: clean.mcp })).rejects.toMatchObject({ code: "failed" });
  expect(f.events.slice(-2)).toEqual(["base.bind", "base.release"]);
  expect(fs.readdirSync(f.stage)).toEqual([]);
});
