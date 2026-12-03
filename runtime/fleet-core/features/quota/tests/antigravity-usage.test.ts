import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { createOwnedProcessRegistry } from "@fleet-console/lifecycle";
import type { OwnedProcessPort } from "@fleet-console/process";

import {
  parseAntigravityUsageOutput,
  readAntigravityUsage,
  type AntigravityCommandRunRequest,
  type AntigravityCommandRunResult,
} from "../host/antigravity-usage.js";

const USAGE_JSON = JSON.stringify({
  status: "ok",
  command: {
    name: "usage",
    data: {
      groups: [
        { name: "Gemini", buckets: [{ name: "5 hour", window: "5h", remaining_fraction: 0.75, reset_time: "2026-12-04T05:00:00Z" }] },
        { name: "Claude", buckets: [{ name: "Weekly", window: "7d", remaining_fraction: 0.4 }] },
      ],
    },
  },
});

const FIXED_EXEC = () => ({ command: "mock-agy", prefixArgs: [] as string[] });

function scripted(outputs: Record<string, Partial<AntigravityCommandRunResult>>) {
  const calls: AntigravityCommandRunRequest[] = [];
  const runCommand = async (request: AntigravityCommandRunRequest): Promise<AntigravityCommandRunResult> => {
    calls.push(request);
    const key = request.args.includes("--version") ? "version" : "usage";
    return { stdout: "", stderr: "", exitCode: 0, timedOut: false, ...outputs[key] };
  };
  return { calls, runCommand };
}

const base = { platform: "linux" as const, env: {} as NodeJS.ProcessEnv, locateExecutable: FIXED_EXEC };

describe("readAntigravityUsage (mock CLI)", () => {
  it("runs --version then exactly one /usage with auto-update disabled and no disable-slash-commands", async () => {
    const { calls, runCommand } = scripted({ version: { stdout: "agy 1.5.23\n" }, usage: { stdout: USAGE_JSON } });
    const dto = await readAntigravityUsage({ ...base, runCommand, now: () => 123, latch: new Set() });
    expect(dto.status).toBe("ok");
    expect(dto.fetchedAt).toBe(123);
    expect(dto.windows).toHaveLength(2);
    expect(calls.map((c) => c.args)).toEqual([["--version"], ["-p", "/usage", "--output-format", "json"]]);
    for (const call of calls) {
      expect(call.env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
      expect(call.args).not.toContain("--disable-slash-commands");
    }
  });

  it("blocks versions below 1.1.11 without running /usage", async () => {
    const { calls, runCommand } = scripted({ version: { stdout: "agy 1.1.10" } });
    const dto = await readAntigravityUsage({ ...base, runCommand, latch: new Set() });
    expect(dto).toEqual({ status: "error", message: "antigravity_unsupported_version" });
    expect(calls).toHaveLength(1);
  });

  it("maps login-required output and interactive sign-in aborts to signed_out", async () => {
    const a = scripted({ version: { stdout: "1.5.23" }, usage: { stdout: "", stderr: "Please sign in to view account usage", exitCode: 1, interactiveSignIn: true } });
    expect(await readAntigravityUsage({ ...base, runCommand: a.runCommand, latch: new Set() })).toEqual({ status: "signed_out", message: "antigravity_login_required" });
    expect(a.calls[1]!.abortOnInteractiveSignIn).toBe(true);
    const b = scripted({ version: { stdout: "1.5.23" }, usage: { stdout: JSON.stringify({ status: "auth_error" }), exitCode: 1 } });
    expect((await readAntigravityUsage({ ...base, runCommand: b.runCommand, latch: new Set() })).status).toBe("signed_out");
  });

  it("latches the runtime after a model-turn response and never runs again", async () => {
    const latch = new Set<string>();
    const turn = JSON.stringify({ status: "ok", response: "hello", conversation_id: "c1", num_turns: 1 });
    const first = scripted({ version: { stdout: "1.5.23" }, usage: { stdout: turn } });
    expect(await readAntigravityUsage({ ...base, runCommand: first.runCommand, latch })).toEqual({ status: "error", message: "antigravity_model_turn_latched" });
    const second = scripted({ version: { stdout: "1.5.23" }, usage: { stdout: USAGE_JSON } });
    expect(await readAntigravityUsage({ ...base, runCommand: second.runCommand, latch })).toEqual({ status: "error", message: "antigravity_model_turn_latched" });
    expect(second.calls).toHaveLength(0);
  });

  it("reports timeouts and spawn failures with fixed codes only", async () => {
    const t = scripted({ version: { stdout: "1.5.23" }, usage: { timedOut: true, exitCode: null } });
    expect(await readAntigravityUsage({ ...base, runCommand: t.runCommand, latch: new Set() })).toEqual({ status: "error", message: "antigravity_timeout" });
    const e = scripted({ version: { spawnError: true, spawnErrorCode: "ENOENT", exitCode: null } });
    expect(await readAntigravityUsage({ ...base, runCommand: e.runCommand, latch: new Set() })).toEqual({ status: "error", message: "antigravity_unavailable" });
  });

  it("settles the timeout through the owned group even if no close event arrives", async () => {
    vi.useFakeTimers();
    try {
      const killGroup = vi.fn(() => true);
      const child = Object.assign(new EventEmitter(), { stdin: null, stdout: null, stderr: null, exitCode: null, kill: vi.fn(), killGroup });
      const result = readAntigravityUsage({ ...base, processes: { spawnOwned: () => child }, versionTimeoutMs: 20 });
      await vi.runAllTimersAsync();
      expect(await result).toEqual({ status: "error", message: "antigravity_timeout" });
      expect(killGroup.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
      expect(child.kill).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("rejects malformed output and does not retry", async () => {
    for (const stdout of ["not json", "{}", JSON.stringify({ command: { name: "usage", data: { groups: [] } } })]) {
      const s = scripted({ version: { stdout: "1.5.23" }, usage: { stdout } });
      const dto = await readAntigravityUsage({ ...base, runCommand: s.runCommand, latch: new Set() });
      expect(dto).toEqual({ status: "error", message: "antigravity_invalid_response" });
      expect(s.calls.filter((c) => c.args.includes("/usage"))).toHaveLength(1);
    }
  });

  it("rejects the whole payload on out-of-range fraction or more than 8 buckets", () => {
    const wrap = (buckets: unknown[]) => JSON.stringify({ command: { name: "usage", data: { groups: [{ name: "G", buckets }] } } });
    const bad = parseAntigravityUsageOutput(wrap([{ name: "a", remaining_fraction: 1.2 }]));
    expect(bad).toEqual({ kind: "result", dto: { status: "error", message: "antigravity_invalid_response" } });
    const many = Array.from({ length: 9 }, (_, i) => ({ name: `m${i}`, remaining_fraction: 0.5 }));
    expect(parseAntigravityUsageOutput(wrap(many))).toEqual({ kind: "result", dto: { status: "error", message: "antigravity_invalid_response" } });
    const eight = Array.from({ length: 8 }, (_, i) => ({ name: `m${i}`, remaining_fraction: 0.5 }));
    const ok = parseAntigravityUsageOutput(wrap(eight));
    expect(ok.kind === "result" && ok.dto.windows).toHaveLength(8);
  });

  it("does not wake a stopped WSL distro for a UNC AGY_BIN", async () => {
    const { calls, runCommand } = scripted({});
    const dto = await readAntigravityUsage({
      platform: "win32",
      env: { AGY_BIN: "\\\\wsl.localhost\\Ubuntu\\home\\u\\.local\\bin\\agy" },
      listRunningWslDistros: async () => [],
      runCommand,
      latch: new Set(),
    });
    expect(dto).toEqual({ status: "error", message: "antigravity_wsl_stopped" });
    expect(calls).toHaveLength(0);
  });
});

describe("readAntigravityUsage (real child process via fixture script)", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

  it("spawns the fixture CLI, passes the update-block env, and parses its JSON", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-usage-"));
    dirs.push(dir);
    const log = path.join(dir, "calls.log");
    const script = path.join(dir, "fake-agy.js");
    fs.writeFileSync(script, `
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + "|" + process.env.AGY_CLI_DISABLE_AUTO_UPDATE + "\\n");
if (process.argv.includes("--version")) { console.log("1.5.23"); }
else { process.stdout.write(${JSON.stringify(USAGE_JSON)}); }
`);
    const registry = createOwnedProcessRegistry();
    const ownedStarts: string[][] = [];
    const processes: OwnedProcessPort = { spawnOwned(request) {
      ownedStarts.push([...request.args]);
      const child = registry.spawn({ ...request, env: request.env ?? {}, owner: "feature:quota" });
      return Object.assign(child, { killGroup: (signal?: NodeJS.Signals) => registry.killGroup(child, signal) });
    } };
    const dto = await readAntigravityUsage({
      processes,
      platform: "linux",
      env: { PATH: process.env.PATH, agy_cli_disable_auto_update: "false" },
      locateExecutable: () => ({ command: process.execPath, prefixArgs: [script] }),
      latch: new Set(),
    });
    expect(dto.status).toBe("ok");
    expect(ownedStarts).toEqual([[script, "--version"], [script, "-p", "/usage", "--output-format", "json"]]);
    const lines = fs.readFileSync(log, "utf8").trim().split("\n");
    expect(lines).toEqual(["--version|true", "-p /usage --output-format json|true"]);
  });
});
