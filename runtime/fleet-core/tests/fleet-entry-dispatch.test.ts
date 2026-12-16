import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifyFleetArgv, dispatchFleetArgv } from "../cli/fleet-dispatch.js";

function createIo() {
  let stdout = "";
  let stderr = "";
  return {
    stdout: {
      write(chunk: string) {
        stdout += chunk;
        return true;
      },
      isTTY: false as boolean | undefined,
      toString() {
        return stdout;
      },
    },
    stderr: {
      write(chunk: string) {
        stderr += chunk;
        return true;
      },
      toString() {
        return stderr;
      },
    },
  };
}

describe("dual-entry dispatch", () => {

  it("lists the active slot without migrating old files or enabling removed providers", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-models-"));
    try {
      const snapshot = JSON.stringify({ version: 1, models: [
        { id: "claude-gateway--codex--gpt-6.2-sol[1m]", speed: "ultrafast" },
        { id: "gemini--gemini-4-hydrogen" },
      ] });
      const file = path.join(dir, "ai-gateway.json");
      fs.writeFileSync(file, snapshot);
      const io = createIo();
      expect(await dispatchFleetArgv(["models", "--json"], { ...io, env: { FLEET_CONSOLE_DATA_DIR: dir } })).toBe(0);
      const { models } = JSON.parse(io.stdout.toString());
      expect(models.filter((model: { enabled: boolean }) => model.enabled)).toEqual([
        expect.objectContaining({ id: "codex--gpt-6.2-sol", speed: "ultrafast", contextWindow: 500_000 }),
      ]);
      expect(fs.readFileSync(file, "utf8")).toBe(snapshot);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects retired commands and treats a bare invocation as help", () => {
    expect(classifyFleetArgv(["gateway"])).toEqual({ kind: "unknown", command: "gateway" });
    expect(classifyFleetArgv([])).toEqual({ kind: "help" });
    expect(classifyFleetArgv(["--help"])).toEqual({ kind: "help" });
    expect(classifyFleetArgv(["cli", "gateway"])).toEqual({ kind: "unknown", command: "cli" });
    expect(classifyFleetArgv(["--version"])).toEqual({ kind: "version" });
  });

  it("prints help for bare fleet and rejects a retired cli invocation", async () => {
    const helpIo = createIo();
    const helpStatus = await dispatchFleetArgv([], {
      stdout: helpIo.stdout,
      stderr: helpIo.stderr,
      env: {},
      dispatchUpdateCommand: (async () => 0) as never,
    });
    expect(helpStatus).toBe(0);
    expect(helpIo.stdout.toString()).toContain("console");
    expect(helpIo.stderr.toString()).toBe("");

    const io = createIo();
    const status = await dispatchFleetArgv(["cli", "--version"], {
      stdout: io.stdout,
      stderr: io.stderr,
      env: {},
      dispatchUpdateCommand: (async () => 0) as never,
    });
    expect(status).not.toBe(0);
    const stderr = io.stderr.toString();
    expect(stderr).toContain("Unknown fleet command: cli");
    expect(stderr).toContain("fleet --help");
    expect(io.stdout.toString()).toBe("");
  });

  it("keeps entry isolation: fleet entry never imports the direct-run-guarded Console entry", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const source = fs.readFileSync(path.join(packageRoot, "cli", "fleet-entry.ts"), "utf8");
    expect(source).toContain("./fleet-dispatch.js");
    expect(source).not.toContain("../core/host/cli.js");
    expect(source).not.toContain("basename");
    expect(source).toContain("process.exitCode = status");
    expect(source).not.toContain("process.exit(status)");
  });
});
