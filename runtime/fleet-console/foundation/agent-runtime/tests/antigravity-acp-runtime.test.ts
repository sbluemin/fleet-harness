import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { OwnedChildRequest } from "@fleet-console/process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAntigravityRuntime } from "../src/antigravity/index.js";
import type { RuntimeEvent, RuntimeMcpLease, RuntimeOpenRequest, RuntimeSession } from "../src/canonical/index.js";

const testEvidence = vi.hoisted(() => ({ verified: false }));
vi.mock("../src/antigravity/policy-support.js", async (load) => {
  const real = await load<typeof import("../src/antigravity/policy-support.js")>();
  return { requireAgyPolicySupport: () => { if (!testEvidence.verified) real.requireAgyPolicySupport(); } };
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

  function runtime(compactAt?: number) {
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
  async function open(overrides: Partial<RuntimeOpenRequest> = {}, compactAt?: number): Promise<RuntimeSession> {
    testEvidence.verified = true;
    session = await runtime(compactAt).open(request(overrides));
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

  it("refuses unproven mandatory policy and both unsafe restore operations before binding or spawning", async () => {
    const port = runtime();
    const mcp = lease();
    await expect(port.open(request({ mcp }))).rejects.toMatchObject({ code: "policy-unavailable" });
    testEvidence.verified = true;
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

  it("uses the actual Fleet hook command to guard a fake provider turn; maps scoped MCP, permissions and model options", async () => {
    for (const name of ["allowed.txt", "failed.txt", "timeout.txt"]) writeFileSync(path.join(cwd, name), "fixture\n");
    const privateFile = path.join(slot, "private.txt");
    writeFileSync(privateFile, "private fake data\n");
    symlinkSync(privateFile, path.join(cwd, "private-link.txt"));
    const mcp = lease([
      { name: "local_http", transport: "http", url: "http://127.0.0.1:4242/mcp", headers: { Authorization: "Bearer dummy-role-secret", "X-Fake": "dummy-header" } },
      { name: "local_stdio", transport: "stdio", command: executable, args: ["test-only"], env: { EXPLICIT: "dummy-stdio-value" } },
    ]);
    const active = await open({ model: { runtime: "antigravity", id: "fake-neon" }, effort: "xhigh", instructions: { mode: "append", text: "Fake append" }, mcp,
      policy: { settings: "isolated", ambientMcp: "deny", tools: { mode: "restrict", allowBuiltins: ["read_file"] }, beforeTool: {
        decide(call) {
          const target = (call.input as { Path?: string })?.Path;
          if (target?.endsWith("failed.txt")) throw new Error("private hook failure detail");
          if (target?.endsWith("timeout.txt")) return new Promise(() => {});
          return { decision: "allow-once" };
        },
      } },
    });
    const opened = frames().find(frame => frame.method === "session/new");
    expect(opened.params).toMatchObject({ _meta: { antigravity: { systemPrompt: { append: "Fake append" } } }, mcpServers: [
      { type: "http", name: "local_http", headers: [{ name: "Authorization", value: "Bearer dummy-role-secret" }, { name: "X-Fake", value: "dummy-header" }] },
      { name: "local_stdio", command: executable, args: ["test-only"], env: [{ name: "EXPLICIT", value: "dummy-stdio-value" }] },
    ] });
    expect(spawned[0]?.env).toEqual({ HOME: home, PATH: "/usr/bin:/bin" });
    expect((await active.listModels?.())?.find(item => item.model.id === "fake-neon")?.efforts?.map(item => item.id)).toContain("xhigh");
    await active.send({ id: "tools", content: [{ kind: "text", text: "tools" }, { kind: "image", mediaType: "image/png", base64: "AA==" }] });
    const permission = await next("permission-requested");
    await active.respondToPermission(permission.request.id, { decision: "allow-once" });
    expect((await next("turn-ended")).result).toMatchObject({ status: "success", answer: "allow,deny,deny,deny,deny,deny,deny,deny; permission=allow", usage: { inputTokens: 55 } });
    expect(readdirSync(cwd).filter(name => name.startsWith("executed-"))).toEqual(["executed-0"]);
    expect(captured.map(event => event.kind)).toEqual(expect.arrayContaining(["input-started", "thinking", "tool-start", "permission-ended", "tool-end"]));
    expect(JSON.stringify(captured)).not.toContain("dummy-role-secret");
    expect(captured.filter(event => event.kind === "thinking").map(event => event.text).join("")).toBe("thinking [redacted]");
    expect(cancelled).toBe(1); // Ending a turn also clears its host-side authority.
    expect(frames().find(frame => frame.method === "session/prompt").params.prompt[1]).toEqual({ type: "image", mimeType: "image/png", data: "AA==" });
    await active.close();
    await next("session-ended");
    expect(released).toBe(1);
    expect(existsSync(opened.params.additionalDirectories[0])).toBe(false);
  }, 10_000);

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

  it("refuses the next prompt and releases MCP when the mandatory guard is missing", async () => {
    const active = await open({ mcp: lease() });
    const additional = frames().find(frame => frame.method === "session/new").params.additionalDirectories[0];
    rmSync(path.join(additional, ".agents", "hooks.json"));
    await expect(active.send({ id: "must-not-send", content: "tools" })).rejects.toMatchObject({ code: "policy-unavailable" });
    expect(frames().some(frame => frame.method === "session/prompt")).toBe(false);
    expect(released).toBe(1);
  });
});
