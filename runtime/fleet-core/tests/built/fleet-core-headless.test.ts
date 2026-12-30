import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { REAPER_DRAIN_MAX_MS } from "@fleet-console/lifecycle";
import { API_CONTRACT_MAJOR, API_CONTRACT_MINOR, API_CONTRACT_PATH } from "@fleet-console/protocol/api/contract";
import { CONSOLE_STOP_REQUEST_PATH } from "@fleet-console/protocol/lifecycle";

import { listDescendants, processStartTime } from "../fixtures/lifecycle-processes.js";

const corePackageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const coreCliDist = path.join(corePackageRoot, "dist", "cli.mjs");
const coreClientDist = path.join(corePackageRoot, "dist", "client");
const runBuiltSmoke = process.env.FLEET_BUILT_SMOKE === "1";

const SERVES = new Set<ChildProcess>();
const HELPERS = new Map<number, string>();
const ROOTS: string[] = [];

// The detached reaper checks the exit record after serve exits. Capture it before it loses
// its parent so removing that record cannot make it publish an external ending during rmSync.
function trackHelpers(child: ChildProcess): void {
  if (child.pid === undefined) return;
  for (const { pid, startedAt } of listDescendants(child.pid)) HELPERS.set(pid, startedAt);
}

afterEach(async () => {
  await Promise.all([...SERVES].map(async (child) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    trackHelpers(child);
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.kill("SIGKILL");
    await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 5_000))]);
  }));
  SERVES.clear();
  const deadline = Date.now() + REAPER_DRAIN_MAX_MS + 1_000;
  for (const [pid, startedAt] of HELPERS) {
    while (processStartTime(pid) === startedAt) {
      if (Date.now() >= deadline) throw new Error(`Console helper ${pid} still running after shutdown`);
      await delay(25);
    }
  }
  HELPERS.clear();
  for (const root of ROOTS.splice(0)) fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

function createNoopCliStub(binDir: string, name: string): string {
  const isWin = process.platform === "win32";
  const file = path.join(binDir, isWin ? `${name}.cmd` : name);
  fs.writeFileSync(file, isWin ? "@exit /b 0\r\n" : "#!/bin/sh\nexit 0\n", isWin ? undefined : { mode: 0o755 });
  return file;
}

function isolatedEnv(root: string, slot: string): NodeJS.ProcessEnv {
  const home = path.join(root, "home");
  const xdgConfig = path.join(root, "xdg-config");
  const xdgCache = path.join(root, "xdg-cache");
  const xdgData = path.join(root, "xdg-data");
  const claudeConfig = path.join(root, "claude-config");
  const claudeTmp = path.join(root, "claude-tmp");
  const codexHome = path.join(root, "codex-home");
  const stubBinDir = path.join(root, "stub-bin");
  for (const dir of [home, xdgConfig, xdgCache, xdgData, claudeConfig, claudeTmp, codexHome, stubBinDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const claudeBin = createNoopCliStub(stubBinDir, "claude");
  const codexBin = createNoopCliStub(stubBinDir, "codex");
  const agyBin = createNoopCliStub(stubBinDir, "agy");

  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !key.startsWith("FLEET_")
        && !key.startsWith("CLAUDE_")
        && !key.startsWith("CODEX_")
        && !key.startsWith("AGY_")
        && !key.startsWith("XDG_")
        && key !== "INIT_CWD",
    ),
  );
  const pathKey = process.platform === "win32"
    ? Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "Path"
    : "PATH";
  env[pathKey] = env[pathKey] ? `${stubBinDir}${path.delimiter}${env[pathKey]}` : stubBinDir;
  env.HOME = home;
  env.USERPROFILE = home;
  env.XDG_CONFIG_HOME = xdgConfig;
  env.XDG_CACHE_HOME = xdgCache;
  env.XDG_DATA_HOME = xdgData;
  env.CLAUDE_CONFIG_DIR = claudeConfig;
  env.CLAUDE_CODE_TMPDIR = claudeTmp;
  env.CLAUDE_SECURESTORAGE_CONFIG_DIR = "";
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  env.CODEX_HOME = codexHome;
  env.CLAUDE_BIN = claudeBin;
  env.CODEX_BIN = codexBin;
  env.AGY_BIN = agyBin;
  env.FLEET_DATA_DIR = root;
  env.FLEET_CONSOLE_DATA_DIR = slot;
  return env;
}

async function waitForReadyLock(
  lockFile: string,
  child: ChildProcess,
  getLogs: () => string,
  timeoutMs: number,
): Promise<{ readonly endpoint: string; readonly token: string }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`fleet-core dist exited before ready (${child.exitCode ?? child.signalCode}):\n${getLogs()}`);
    }
    try {
      const lock = JSON.parse(fs.readFileSync(lockFile, "utf8")) as { endpoint: string; token: string };
      const health = await fetch(new URL("/api/v1/health", lock.endpoint), {
        headers: { authorization: `Bearer ${lock.token}` },
        signal: AbortSignal.timeout(Math.min(1_000, Math.max(1, deadline - Date.now()))),
      });
      if (health.ok) return lock;
    } catch {
      /* Wait for lock publication and listener readiness. */
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`fleet-core dist did not become healthy within ${timeoutMs}ms:\n${getLogs()}`);
}

(runBuiltSmoke ? describe : describe.skip)("built screenless fleet-core smoke", () => {
  it("boots runtime/fleet-core/dist without screen assets, serves /api/v1/contract, and returns 404 screen_not_installed under /console", async () => {
    expect(fs.existsSync(coreCliDist), "run pnpm --filter @fleet-console/core build first").toBe(true);
    expect(fs.existsSync(coreClientDist)).toBe(false);

    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-core-headless-"));
    ROOTS.push(root);
    const slot = path.join(root, "console");
    const lockFile = path.join(slot, "console.lock");

    const child = spawn(process.execPath, [coreCliDist, "serve"], {
      env: isolatedEnv(root, slot),
      stdio: ["ignore", "pipe", "pipe"],
    });
    SERVES.add(child);
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });

    const lock = await waitForReadyLock(lockFile, child, () => `stdout:\n${stdout}\nstderr:\n${stderr}`, 20_000);
    expect(stdout).toContain("[fleet-console] Screen assets not found; serving API only.");

    const contractRes = await fetch(new URL(API_CONTRACT_PATH, lock.endpoint));
    expect(contractRes.status).toBe(200);
    expect(await contractRes.json()).toMatchObject({
      contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
      server: { id: expect.any(String), version: expect.any(String) },
      capabilities: expect.any(Array),
    });

    const rootRes = await fetch(lock.endpoint, { redirect: "manual" });
    expect(rootRes.status).toBe(302);
    expect(rootRes.headers.get("location")).toBe("/console/");

    for (const pathname of ["/console", "/console/", "/console/index.html", "/console/assets/x.js"]) {
      const res = await fetch(new URL(pathname, lock.endpoint));
      expect(res.status, pathname).toBe(404);
      expect(res.headers.get("content-type")).toBe("application/json");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toEqual({ error: "screen_not_installed" });
    }

    const headRes = await fetch(new URL("/console/", lock.endpoint), { method: "HEAD" });
    expect(headRes.status).toBe(404);
    expect(headRes.headers.get("content-type")).toBe("application/json");
    expect(headRes.headers.get("cache-control")).toBe("no-store");
    expect(await headRes.text()).toBe("");

    trackHelpers(child);
    expect(HELPERS.size, "expected to observe the Console reaper before stop").toBeGreaterThan(0);
    const exited = new Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>((resolve) => {
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });
    const stopRes = await fetch(new URL(CONSOLE_STOP_REQUEST_PATH, lock.endpoint), {
      method: "POST",
      headers: { authorization: `Bearer ${lock.token}` },
    });
    expect(stopRes.status).toBe(202);
    const exit = await Promise.race([
      exited,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("fleet-core dist did not stop cleanly")), 15_000)),
    ]);
    expect(exit).toEqual({ code: 0, signal: null });
  }, 45_000);
});
