import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const temporaryDirectories: string[] = [];
const packageRoot = path.resolve(import.meta.dirname, "../..");
const sourceScript = path.join(packageRoot, "scripts/probe-claude-codex-compact.mjs");

function runScript(scriptPath: string, ...args: string[]) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: packageRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      CODEX_HOME: path.join(packageRoot, "credential-path-must-not-be-read"),
    },
  });
}

function copyScriptWithoutDist() {
  const directory = mkdtempSync(path.join(tmpdir(), "claude-codex-compact-probe-"));
  temporaryDirectories.push(directory);
  const scriptPath = path.join(directory, "probe-claude-codex-compact.mjs");
  copyFileSync(sourceScript, scriptPath);
  return { directory, scriptPath };
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});

describe("Claude Code Codex compact probe", () => {
  it("shows help before loading dist, credentials, node-pty, or network code", () => {
    const fixture = copyScriptWithoutDist();
    const result = runScript(fixture.scriptPath, "--help");

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("--fixture");
    expect(result.stdout).toContain("--confirm-live-provider");
    expect(result.stderr).toBe("");
  });

  it("requires explicit live-provider consent before importing dist or reading credentials", () => {
    const fixture = copyScriptWithoutDist();
    const result = runScript(fixture.scriptPath, "--mode", "auto");

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--confirm-live-provider");
    expect(result.stdout).toBe("");
  });

  it("refuses conflicting fixture and live options before importing dist", () => {
    const fixture = copyScriptWithoutDist();
    const result = runScript(fixture.scriptPath, "--fixture", "--confirm-live-provider", "--scratch-dir", fixture.directory, "--claude-bin", process.execPath);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("did not start");
  });
});
