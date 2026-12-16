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
    const key = request.args.includes("--version") ? "version" : request.args.includes("login") ? "login" : "usage";
    return { stdout: "", stderr: "", exitCode: 0, timedOut: false, ...outputs[key] };
  };
  return { calls, runCommand };
}

const base = { runtimeHome: path.resolve("fixture"), platform: "linux" as const, env: {} as NodeJS.ProcessEnv, locateExecutable: FIXED_EXEC };

describe("readAntigravityUsage (mock CLI)", () => {
  it("runs --version, login --status, then exactly one usage --json with auto-update disabled", async () => {
    const { calls, runCommand } = scripted({ version: { stdout: "agy 1.5.28\n" }, usage: { stdout: USAGE_JSON } });
    const signal = new AbortController().signal;
    const dto = await readAntigravityUsage({ ...base, runCommand, signal, now: () => 123, latch: new Set() });
    expect(dto.status).toBe("ok");
    expect(dto.fetchedAt).toBe(123);
    expect(dto.windows).toHaveLength(2);
    expect(calls.map((c) => c.args)).toEqual([["--version"], ["login", "--status"], ["usage", "--json"]]);
    for (const call of calls) {
      expect(call.env.HOME).toBe(base.runtimeHome);
      expect(call.env.USERPROFILE).toBe(base.runtimeHome);
      expect(call.env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
      expect(call.signal).toBe(signal);
    }
  });

  it("blocks versions below 1.5.28 without checking sign-in or reading usage", async () => {
    const { calls, runCommand } = scripted({ version: { stdout: "agy 1.5.27" } });
    const dto = await readAntigravityUsage({ ...base, runCommand, latch: new Set() });
    expect(dto).toEqual({ status: "error", message: "antigravity_unsupported_version" });
    expect(calls).toHaveLength(1);
  });

  it("decides sign-in by the login --status exit code and never reads usage when signed out", async () => {
    const out = scripted({ version: { stdout: "1.5.28" }, login: { stdout: "Signed in as someone", exitCode: 1 } });
    expect(await readAntigravityUsage({ ...base, runCommand: out.runCommand, latch: new Set() })).toEqual({ status: "signed_out", message: "antigravity_login_required" });
    expect(out.calls.map((c) => c.args)).toEqual([["--version"], ["login", "--status"]]);
    const odd = scripted({ version: { stdout: "1.5.28" }, login: { exitCode: 2 } });
    expect(await readAntigravityUsage({ ...base, runCommand: odd.runCommand, latch: new Set() })).toEqual({ status: "error", message: "antigravity_refresh_failed" });
    expect(odd.calls).toHaveLength(2);
    const lapsed = scripted({ version: { stdout: "1.5.28" }, usage: { stdout: JSON.stringify({ status: "auth_error" }), exitCode: 1 } });
    expect((await readAntigravityUsage({ ...base, runCommand: lapsed.runCommand, latch: new Set() })).status).toBe("signed_out");
  });

  it("latches the runtime after a model-turn response and never runs again", async () => {
    const latch = new Set<string>();
    const turn = JSON.stringify({ status: "ok", response: "hello", conversation_id: "c1", num_turns: 1 });
    const first = scripted({ version: { stdout: "1.5.28" }, usage: { stdout: turn } });
    expect(await readAntigravityUsage({ ...base, runCommand: first.runCommand, latch })).toEqual({ status: "error", message: "antigravity_model_turn_latched" });
    const second = scripted({ version: { stdout: "1.5.28" }, usage: { stdout: USAGE_JSON } });
    expect(await readAntigravityUsage({ ...base, runCommand: second.runCommand, latch })).toEqual({ status: "error", message: "antigravity_model_turn_latched" });
    expect(second.calls).toHaveLength(0);
  });

  it("reports timeouts and spawn failures with fixed codes only", async () => {
    const t = scripted({ version: { stdout: "1.5.28" }, usage: { timedOut: true, exitCode: null } });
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
      const s = scripted({ version: { stdout: "1.5.28" }, usage: { stdout } });
      const dto = await readAntigravityUsage({ ...base, runCommand: s.runCommand, latch: new Set() });
      expect(dto).toEqual({ status: "error", message: "antigravity_invalid_response" });
      expect(s.calls.filter((c) => c.args.includes("usage"))).toHaveLength(1);
    }
  });

  it("keeps a bucket without remaining_fraction as unknown, and rejects the whole payload on a bad fraction or more than 8 buckets", () => {
    const wrap = (buckets: unknown[]) => JSON.stringify({ command: { name: "usage", data: { groups: [{ name: "G", buckets }] } } });
    const partial = parseAntigravityUsageOutput(wrap([
      { name: "5 hour", window: "5h", remaining_fraction: 0.75 },
      { name: "Weekly", window: "weekly", reset_time: "2026-12-04T05:00:00Z" },
      { name: "Pro", window: "weekly", remaining_fraction: null },
    ]), "", 0, 7);
    expect(partial).toEqual({ kind: "result", dto: { status: "ok", fetchedAt: 7, windows: [
      { id: "session", usedPercent: 25, scope: "pool:g", label: "G - 5 hour", period: { durationMs: 5 * 3_600_000, durationBasis: "upstream" } },
      { id: "weekly", scope: "pool:g", label: "G - Weekly", resetsAt: Date.parse("2026-12-04T05:00:00Z") },
      { id: "weekly", scope: "model:unknown", label: "G - Pro", period: { durationMs: 7 * 24 * 3_600_000, durationBasis: "catalog" } },
    ] } });
    // Single non-generic groups retain pool scopes, exact model buckets take priority over group scope,
    // and tiny positive remaining fractions never round up to 100% (exhausted).
    const singleGroup = parseAntigravityUsageOutput(JSON.stringify({
      command: { name: "usage", data: { groups: [{ name: "Claude and GPT models", buckets: [
        { name: "Weekly", window: "7d", remaining_fraction: 0.004 },
        { id: "claude-sonnet-5-5", name: "Sonnet 5.5", window: "5h", remaining_fraction: 1e-8 },
        { name: "Claude-Opus-5.5", remaining_fraction: 0 },
      ] }] } },
    }), "", 0, 9);
    expect(singleGroup).toEqual({ kind: "result", dto: { status: "ok", fetchedAt: 9, windows: [
      { id: "weekly", usedPercent: 99.6, scope: "pool:claude-and-gpt-models", label: "Claude and GPT models - Weekly", period: { durationMs: 7 * 24 * 3_600_000, durationBasis: "upstream" } },
      { id: "session", usedPercent: 99.999999, scope: "model:claude-sonnet-5-5", label: "Claude and GPT models - Sonnet 5.5", period: { durationMs: 5 * 3_600_000, durationBasis: "upstream" } },
      { id: "model", usedPercent: 100, scope: "model:claude-opus-5-5", label: "Claude and GPT models - Claude-Opus-5.5" },
    ] } });
    const geminiModels = parseAntigravityUsageOutput(JSON.stringify({
      command: { name: "usage", data: { groups: [
        { name: "Gemini models", buckets: [{ name: "5 hour", window: "5h", remaining_fraction: 0.6 }] },
        { name: "Gemini 4", buckets: [{ name: "Weekly", window: "7d", remaining_fraction: 0.2 }] },
      ] } },
    }), "", 0, 10);
    expect(geminiModels).toEqual({ kind: "result", dto: { status: "ok", fetchedAt: 10, windows: [
      { id: "session", usedPercent: 40, scope: "pool:gemini", label: "Gemini models - 5 hour", period: { durationMs: 5 * 3_600_000, durationBasis: "upstream" } },
      { id: "weekly", usedPercent: 80, scope: "pool:gemini-4", label: "Gemini 4 - Weekly", period: { durationMs: 7 * 24 * 3_600_000, durationBasis: "upstream" } },
    ] } });
    for (const remaining_fraction of [1.2, -0.1, "0.5", true]) {
      const bad = parseAntigravityUsageOutput(wrap([{ name: "a", remaining_fraction: 0.5 }, { name: "b", remaining_fraction }]));
      expect(bad).toEqual({ kind: "result", dto: { status: "error", message: "antigravity_invalid_response" } });
    }
    const many = Array.from({ length: 9 }, (_, i) => ({ name: `m${i}`, remaining_fraction: 0.5 }));
    expect(parseAntigravityUsageOutput(wrap(many))).toEqual({ kind: "result", dto: { status: "error", message: "antigravity_invalid_response" } });
    const eight = Array.from({ length: 8 }, (_, i) => ({ name: `m${i}`, remaining_fraction: 0.5 }));
    const ok = parseAntigravityUsageOutput(wrap(eight));
    expect(ok.kind === "result" && ok.dto.windows).toHaveLength(8);
  });

  it("derives verified fixed-window periods, strips redundant Limit Remaining labels, and omits period for uncertain or contradictory clocks", () => {
    const fetchedAt = Date.parse("2026-12-13T14:52:00Z");
    const weeklyReset = Date.parse("2026-12-20T02:16:00Z");
    const fiveHourReset = Date.parse("2026-12-13T17:26:00Z");
    const HOUR_MS = 3_600_000;
    const WEEK_MS = 7 * 24 * HOUR_MS;

    const realShape = parseAntigravityUsageOutput(JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.65, reset_time: "2026-12-20T02:16:00Z" },
                { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.53, reset_time: "2026-12-13T17:26:00Z" },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [
                { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.99, reset_time: "2026-12-13T17:26:00Z" },
              ],
            },
          ],
        },
      },
    }), "", 0, fetchedAt);

    expect(realShape).toEqual({
      kind: "result",
      dto: {
        status: "ok",
        fetchedAt,
        windows: [
          {
            id: "weekly",
            usedPercent: 35,
            scope: "pool:gemini",
            label: "Gemini Models - Weekly",
            resetsAt: weeklyReset,
            period: { durationMs: WEEK_MS, durationBasis: "catalog", startsAt: weeklyReset - WEEK_MS, startsAtBasis: "derived" },
          },
          {
            id: "session",
            usedPercent: 47,
            scope: "pool:gemini",
            label: "Gemini Models - Five Hour",
            resetsAt: fiveHourReset,
            period: { durationMs: 5 * HOUR_MS, durationBasis: "upstream", startsAt: fiveHourReset - 5 * HOUR_MS, startsAtBasis: "derived" },
          },
          {
            id: "session",
            usedPercent: 1,
            scope: "pool:claude-and-gpt-models",
            label: "Claude and GPT models - Five Hour",
            resetsAt: fiveHourReset,
            period: { durationMs: 5 * HOUR_MS, durationBasis: "upstream", startsAt: fiveHourReset - 5 * HOUR_MS, startsAtBasis: "derived" },
          },
        ],
      },
    });

    // Ambiguous/unrecognized windows, already-lapsed resets, resets beyond durationMs, and missing durations never fabricate `period`.
    const guarded = parseAntigravityUsageOutput(JSON.stringify({
      command: {
        name: "usage",
        data: {
          groups: [{
            name: "Alpha Beta Gamma Delta",
            buckets: [
              { name: "Five Hour", window: "rolling", remaining_fraction: 0.5, reset_time: "2026-12-13T17:26:00Z" },
              { name: "Monthly", window: "monthly", remaining_fraction: 0.5, reset_time: "2026-12-20T02:16:00Z" },
              { name: "Session", remaining_fraction: 0.5, reset_time: "2026-12-13T17:26:00Z" },
              { name: "5h lapsed", window: "5h", remaining_fraction: 0.5, reset_time: "2026-12-13T14:52:00Z" },
              { name: "5h oversized", window: "5h", remaining_fraction: 0.5, reset_time: "2026-12-14T14:52:00Z" },
              { name: "Epsilon Zeta Eta Theta Iota", remaining_fraction: 0.5 },
            ],
          }],
        },
      },
    }), "", 0, fetchedAt);

    expect(guarded.kind).toBe("result");
    if (guarded.kind === "result") {
      expect(guarded.dto.windows?.map((w) => w.period)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
      // Over-40-char custom label trims cleanly at a word boundary rather than chopping mid-word.
      expect(guarded.dto.windows?.[5]?.label).toBe("Alpha Beta Gamma Delta - Epsilon Zeta");
    }
  });

  it("does not wake a stopped WSL distro for a UNC AGY_BIN", async () => {
    const { calls, runCommand } = scripted({});
    const dto = await readAntigravityUsage({
      runtimeHome: base.runtimeHome, platform: "win32",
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
if (process.argv.includes("--version")) { console.log("1.5.28"); }
else if (process.argv.includes("login")) { process.exitCode = 0; }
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
      processes, runtimeHome: dir,
      platform: "linux",
      env: { PATH: process.env.PATH, agy_cli_disable_auto_update: "false" },
      locateExecutable: () => ({ command: process.execPath, prefixArgs: [script] }),
      latch: new Set(),
    });
    expect(dto.status).toBe("ok");
    expect(ownedStarts).toEqual([[script, "--version"], [script, "login", "--status"], [script, "usage", "--json"]]);
    const lines = fs.readFileSync(log, "utf8").trim().split("\n");
    expect(lines).toEqual(["--version|true", "login --status|true", "usage --json|true"]);
  });
});
