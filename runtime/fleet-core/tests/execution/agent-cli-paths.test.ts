import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  resolveAgentCliBinary,
} from "../../features/execution/host/agent/agent-cli-paths.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("resolveAgentCliBinary", () => {

  it("finds a native install with stale PATH while respecting explicit choices and PATH precedence", () => {
    const directory = createTemporaryDirectory();
    const env = { PATH: directory, PATHEXT: ".exe", HOME: directory, USERPROFILE: directory };
    const options = { cliCommand: "claude", env, userPaths: {} };
    const name = process.platform === "win32" ? "claude.exe" : "claude";
    const nativeDir = path.join(directory, ".local", "bin");
    fs.mkdirSync(nativeDir, { recursive: true });
    expect(resolveAgentCliBinary(options).source).toBeNull();
    const nativeBinary = createFileAt(nativeDir, name);
    expect(resolveAgentCliBinary(options)).toMatchObject({ source: "fallback", resolved: { bin: nativeBinary } });

    const pathBinary = createFileAt(directory, name);
    expect(resolveAgentCliBinary(options)).toMatchObject({ source: "path", resolved: { bin: pathBinary } });
    const userBinary = createFileAt(directory, "user-claude");

    const invalidEnv = resolveAgentCliBinary({
      cliCommand: "claude",
      env: { ...env, CLAUDE_BIN: path.join(directory, "missing") },
      userPaths: { claude: userBinary },
    });
    expect(invalidEnv).toMatchObject({ resolved: undefined, source: "env", error: "path_not_found" });

    const invalidUser = resolveAgentCliBinary({
      cliCommand: "claude",
      env,
      userPaths: { claude: path.join(directory, "missing") },
    });
    expect(invalidUser).toMatchObject({ resolved: undefined, source: "user", error: "path_not_found" });
  });
});

function createTemporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-agent-cli-path-"));
  temporaryDirectories.push(directory);
  return directory;
}

function createFileAt(directory: string, name: string, mode = 0o700): string {
  const file = path.join(directory, name);
  fs.writeFileSync(file, "#!/bin/sh\n");
  fs.chmodSync(file, mode);
  return file;
}
