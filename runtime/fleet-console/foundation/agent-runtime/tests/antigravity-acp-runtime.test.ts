import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { OwnedChildRequest } from "@fleet-console/process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAntigravityRuntime } from "../src/antigravity/index.js";
import type { RuntimeEvent, RuntimeMcpLease, RuntimeOpenRequest, RuntimeSession } from "../src/canonical/index.js";

const testEvidence = vi.hoisted(() => ({ verified: false }));
vi.mock("../src/antigravity/isolation-support.js", async (load) => {
  const real = await load<typeof import("../src/antigravity/isolation-support.js")>();
  return { requireAgyIsolationSupport: () => { if (!testEvidence.verified) real.requireAgyIsolationSupport(); } };
});
const fixture = fileURLToPath(new URL("./fixtures/fake-agy.mjs", import.meta.url));
const shell = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

describe.skipIf(process.platform !== "darwin" && process.platform !== "linux")("Antigravity ACP canonical session", () => {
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

  beforeEach(() => {
    testEvidence.verified = false;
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
    session = undefined;
  });
  afterEach(async () => {
    try { await session?.close(); } finally { rmSync(root, { recursive: true, force: true }); }
  });

  function runtime(compactAt?: number, denyDirectEdits = false) {
    return createAntigravityRuntime({
      processes: { spawnOwned(request) {
        spawned.push(request);
        expect(request.command).toBe(executable); // no real agy can start from this suite
        const child = spawn(executable, [...request.args], { cwd: request.cwd, env: { ...request.env }, stdio: "pipe", detached: true });
        return Object.assign(child, { killGroup(signal: NodeJS.Signals = "SIGTERM") {
          return child.pid && child.exitCode === null && child.signalCode === null ? process.kill(-child.pid, signal) : false;
        } });
      } }, executablePath: executable, installedVersion: resolved => resolved === executable ? "1.5.20" : undefined,
      consoleDataDir: slot, env: { HOME: home, FLEET_ROLE: "dummy-role", FLEET_MCP_TOKEN: "dummy-inherited-value", AGY_ACCESS_TOKEN: "dummy-model-token" },
      compactAtTokens: () => compactAt,
      ...(denyDirectEdits && { permissionPolicy: { denyDirectEdits: true } }),
    });
  }
  const model = { runtime: "antigravity", id: "fake-carbon" } as const;
  function request(overrides: Partial<RuntimeOpenRequest> = {}): RuntimeOpenRequest {
    return { model, cwd, origin: { mode: "new" }, ...overrides };
  }
  function lease(endpoints: RuntimeMcpLease["endpoints"] = []) {
    return { bind: vi.fn(async () => ({ endpoints, cancelPending: () => { cancelled += 1; }, release: () => { released += 1; } })) };
  }
  function frames() {
    return readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
  }
  async function open(overrides: Partial<RuntimeOpenRequest> = {}, compactAt?: number, denyDirectEdits = false): Promise<RuntimeSession> {
    testEvidence.verified = true;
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

  it("refuses unproven isolation, mandatory tool restrictions and unsafe restore before binding or spawning", async () => {
    const port = runtime();
    const mcp = lease();
    await expect(port.open(request({ mcp }))).rejects.toMatchObject({ code: "policy-unavailable" });
    testEvidence.verified = true;
    await expect(port.open(request({ mcp, policy: { tools: { mode: "restrict", allowBuiltins: ["read_file"] } } })))
      .rejects.toMatchObject({ code: "policy-unavailable" });
    for (const mode of ["load", "resume"] as const) {
      expect(port.capabilities[mode]).toBe("unsupported");
      await expect(port.open(request({ origin: { mode, session: { runtime: "antigravity", id: "stale-session" } }, mcp })))
        .rejects.toMatchObject({ code: "unsupported" });
    }
    await expect(port.open(request({ mcp: { bind: async () => { throw new Error("private binder detail"); } } })))
      .rejects.toMatchObject({ code: "mcp-unavailable" });
    const crossRole = lease([
      { name: "fleet", transport: "http", url: "http://127.0.0.1:4242/mcp", headers: { Authorization: "Bearer secret-role" } },
      { name: "other", transport: "stdio", command: executable, env: { STOLEN: "secret-role" } },
    ]);
    await expect(port.open(request({ mcp: crossRole }))).rejects.toMatchObject({ code: "mcp-unavailable" });
    expect(released).toBe(1);
    expect(mcp.bind).not.toHaveBeenCalled();
    expect(spawned).toEqual([]);
    expect(existsSync(log)).toBe(false);
  });

  it("denies commander direct edits and unknown requests; forwards only explicit once decisions for shell", async () => {
    const extra = path.join(root, "extra");
    mkdirSync(extra);
    const mcp = lease([
      { name: "local_http", transport: "http", url: "http://127.0.0.1:4242/mcp", headers: { Authorization: "Bearer dummy-role-secret", "X-Fake": "dummy-header" } },
      { name: "local_stdio", transport: "stdio", command: executable, args: ["test-only"], env: { EXPLICIT: "dummy-stdio-value" } },
    ]);
    const active = await open({ model: { runtime: "antigravity", id: "fake-neon" }, effort: "xhigh", instructions: { mode: "append", text: "Fake append" }, mcp,
      additionalRoots: [extra], policy: { settings: "isolated", ambientMcp: "deny" },
    }, undefined, true);
    const opened = frames().find(frame => frame.method === "session/new");
    expect(opened.params).toMatchObject({ additionalDirectories: [extra], _meta: { antigravity: { systemPrompt: { append: "Fake append" } } }, mcpServers: [
      { type: "http", name: "local_http", headers: [{ name: "Authorization", value: "Bearer dummy-role-secret" }, { name: "X-Fake", value: "dummy-header" }] },
      { name: "local_stdio", command: executable, args: ["test-only"], env: [{ name: "EXPLICIT", value: "dummy-stdio-value" }] },
    ] });
    expect(spawned[0]?.env).toEqual({ HOME: home, PATH: "/usr/bin:/bin" });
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
    expect(readdirSync(extra)).toEqual([]);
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
