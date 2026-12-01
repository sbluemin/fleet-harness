import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import type { OwnedChildRequest, OwnedProcessPort } from "@fleet-console/process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startAgyAcp, type AgyAcpLaunch, type AgyAcpProcess } from "../src/antigravity/index.js";

const fixture = fileURLToPath(new URL("./fixtures/fake-agy.mjs", import.meta.url));

describe.skipIf(process.platform !== "darwin" && process.platform !== "linux")("Antigravity owned ACP process", () => {
  let root: string;
  let home: string;
  let consoleDataDir: string;
  let cwd: string;
  let executable: string;
  let geminiDir: string;
  let env: NodeJS.ProcessEnv;
  let requests: OwnedChildRequest[];
  let signals: NodeJS.Signals[];
  let started: AgyAcpProcess | undefined;

  const owner: OwnedProcessPort = {
    spawnOwned(request) {
      requests.push(request);
      // These tests cannot spawn anything except the fake executable inside this temp tree.
      expect(request.command).toBe(executable);
      const child = spawn(request.command, [...request.args], {
        cwd: request.cwd,
        env: { ...request.env },
        stdio: [request.stdin ?? "pipe", "pipe", "pipe"],
        detached: true,
      });
      return Object.assign(child, {
        killGroup(signal: NodeJS.Signals = "SIGTERM") {
          signals.push(signal);
          if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return false;
          return process.kill(-child.pid, signal);
        },
      });
    },
  };

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "fleet-fake-agy-")));
    home = path.join(root, "home");
    cwd = path.join(root, "project");
    consoleDataDir = path.join(root, "Console with spaces");
    geminiDir = path.join(consoleDataDir, "antigravity-gemini");
    const bin = path.join(root, "installation");
    const onPath = path.join(root, "bin");
    for (const dir of [home, cwd, consoleDataDir, bin, onPath]) mkdirSync(dir, { mode: 0o700 });
    executable = path.join(bin, "agy installed");
    writeFileSync(executable, '#!/bin/sh\nexec "$FAKE_AGY_NODE" "$FAKE_AGY_FIXTURE" "$@"\n', { mode: 0o700 });
    symlinkSync(executable, path.join(onPath, "agy"));
    env = { HOME: home, PATH: `:relative:${onPath}`, FAKE_AGY_NODE: process.execPath, FAKE_AGY_FIXTURE: fixture };
    requests = [];
    signals = [];
    started = undefined;
  });

  afterEach(async () => {
    try { await started?.close(); } finally { rmSync(root, { recursive: true, force: true }); }
  });

  function launch(overrides: Partial<AgyAcpLaunch> = {}): AgyAcpLaunch {
    return {
      installedVersion: (resolved) => resolved === executable ? "1.5.20" : undefined,
      consoleDataDir, cwd, env, ...overrides,
    };
  }

  async function initialize(agy: AgyAcpProcess): Promise<unknown> {
    const output = createInterface({ input: agy.stdout });
    try {
      const response = Promise.race([
        once(output, "line").then(([line]) => JSON.parse(line)),
        agy.exited.then((exit) => { throw new Error(`Fake agy exited before initialize: ${JSON.stringify(exit)}`); }),
      ]);
      agy.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } })}\n`);
      return await response;
    } finally {
      output.close();
    }
  }

  it("starts only ACP stdio with an installed executable, preserves HOME, isolates settings and closes by EOF", async () => {
    const otherConfigDir = path.join(home, ".gemini");
    const homeAlias = path.join(root, "login home");
    symlinkSync(home, homeAlias);
    env.HOME = homeAlias;
    started = startAgyAcp(owner, launch({ env: { ...env, ANTIGRAVITY_GEMINI_DIR: otherConfigDir } }));
    expect(await initialize(started)).toMatchObject({ id: 1, result: { protocolVersion: 1 } });
    expect(requests).toEqual([{
      command: executable, args: ["acp", "--gemini-dir", geminiDir], cwd, env, stdin: "pipe",
    }]);
    expect(existsSync(path.join(geminiDir, "fake-agy-started"))).toBe(true);
    expect(existsSync(otherConfigDir)).toBe(false);
    await started.close();
    expect(await started.exited).toEqual({ kind: "exit", code: 0, signal: null });
    expect(signals).toEqual([]);
  });

  it("fails closed before spawning for untrusted lookup, missing version evidence or a redirected Fleet directory", () => {
    // Empty and relative PATH entries cannot resolve via process cwd, even when they name a real executable directory.
    const relativeBin = path.relative(process.cwd(), path.dirname(executable));
    symlinkSync(executable, path.join(path.dirname(executable), "agy"));
    expect(() => startAgyAcp(owner, launch({ env: { ...env, PATH: `:${relativeBin}` } })))
      .toThrow(expect.objectContaining({ code: "executable-unavailable" }));
    expect(() => startAgyAcp(owner, launch({ executablePath: "agy" })))
      .toThrow(expect.objectContaining({ code: "executable-unavailable" }));
    expect(() => startAgyAcp(owner, launch({ installedVersion: () => undefined })))
      .toThrow(expect.objectContaining({ code: "unsupported-version" }));
    expect(() => startAgyAcp(owner, launch({ installedVersion: () => "1.6.0" })))
      .toThrow(expect.objectContaining({ code: "unsupported-version" }));
    expect(existsSync(geminiDir)).toBe(false);
    const personal = path.join(root, "personal-settings");
    mkdirSync(personal, { mode: 0o700 });
    symlinkSync(personal, path.join(home, ".gemini"));
    expect(() => startAgyAcp(owner, launch({ consoleDataDir: personal })))
      .toThrow(expect.objectContaining({ code: "unsafe-config-directory" }));
    symlinkSync(personal, geminiDir);
    expect(() => startAgyAcp(owner, launch())).toThrow(expect.objectContaining({ code: "unsafe-config-directory" }));
    expect(requests).toEqual([]);
    expect(existsSync(path.join(personal, "fake-agy-started"))).toBe(false);
  });

  it("bounds shutdown of a child that ignores EOF and TERM, without duplicate signals", async () => {
    started = startAgyAcp(owner, launch({ executablePath: executable, env: { ...env, FAKE_AGY_STUBBORN: "1" } }));
    await initialize(started); // Fake registered its signal handler before acknowledging initialize.
    await Promise.all([started.close(), started.close()]);
    expect(await started.exited).toEqual({ kind: "exit", code: null, signal: "SIGKILL" });
    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  it("reports an asynchronous spawn error without leaking the executable or cwd", async () => {
    writeFileSync(executable, `#!${path.join(root, "missing-interpreter")}\n`);
    started = startAgyAcp(owner, launch({ executablePath: executable }));
    const exit = await started.exited;
    expect(exit).toMatchObject({ kind: "spawn-error", error: { code: "spawn-failed" } });
    if (exit.kind === "spawn-error") expect(exit.error.message).not.toContain(root);
    await started.close();
    expect(signals).toEqual([]);
  });
});
