import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { createClaudeSdk, readClaudeSupportedModels, type ClaudeProcessSpawner } from "@fleet-console/agent-runtime/claude";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const FAKE_CLAUDE = path.join(repoRoot, ".claude/skills/console-e2e/scripts/fake-claude.mjs");
const MODEL = "claude-sonnet-5-5";

describe("console-e2e fake Claude", () => {
  // fake는 `#!/usr/bin/env node` 스크립트다. Windows에는 .cmd 대응이 있지만 이 시험은 POSIX 경로만 쓴다.
  it.skipIf(process.platform === "win32")("answers the SDK initialize handshake and completes a turn", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "fake-claude-init-"));
    const fakeDir = path.join(root, "fake");
    mkdirSync(fakeDir);
    const env = Object.fromEntries(Object.entries({
      PATH: process.env.PATH,
      HOME: path.join(root, "home"),
      TMPDIR: root,
      FAKE_CLAUDE_DIR: fakeDir,
      CLAUDE_CONFIG_DIR: path.join(root, "parent"),
      CLAUDE_SECURESTORAGE_CONFIG_DIR: "",
      CLAUDE_CODE_OAUTH_TOKEN: "inherited",
      ANTHROPIC_API_KEY: "inherited",
      ANTHROPIC_BASE_URL: "https://example.invalid",
    }).filter((entry): entry is [string, string] => entry[1] !== undefined));
    const configDir = path.join(root, "api-key");
    mkdirSync(configDir);
    const children: Parameters<ClaudeProcessSpawner>[0][] = [];
    const spawnProcess: ClaudeProcessSpawner = (request) => {
      children.push(request);
      return spawn(request.command, request.args, { cwd: request.cwd, env: request.env, stdio: "pipe" });
    };
    const sdk = await createClaudeSdk({
      home: { kind: "api-key", configDir, apiKey: "fixture-key" },
      spawnProcess,
      models: [MODEL],
      executablePath: FAKE_CLAUDE,
      env,
    });
    try {
      await readClaudeSupportedModels({ executablePath: FAKE_CLAUDE, spawnProcess, env });
      const results = [];
      for await (const message of await sdk.startTurn({ prompt: "initialize compatibility probe", model: MODEL })) {
        if (message.type === "result") results.push(message);
      }
      expect(children).toHaveLength(2);
      const [probe, run] = children;
      for (const child of children) {
        expect(child.args).not.toContain("--resume");
        expect(child.args).toContain("--no-session-persistence");
        expect(child.args.join(" ")).not.toContain("fixture-key");
        expect(child.env).not.toHaveProperty("CLAUDE_SECURESTORAGE_CONFIG_DIR");
        expect(child.env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
        expect(child.env).not.toHaveProperty("ANTHROPIC_BASE_URL");
      }
      expect(probe!.env).not.toHaveProperty("ANTHROPIC_API_KEY");
      expect(probe!.env.CLAUDE_CONFIG_DIR).not.toBe(configDir);
      expect(probe!.env.CLAUDE_CONFIG_DIR).not.toBe(env.CLAUDE_CONFIG_DIR);
      expect(existsSync(probe!.env.CLAUDE_CONFIG_DIR!)).toBe(false);
      expect(run!.env).toMatchObject({ CLAUDE_CONFIG_DIR: configDir, ANTHROPIC_API_KEY: "fixture-key", CLAUDE_CODE_DISABLE_FAST_MODE: "1" });
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({ subtype: "success", is_error: false });
      // initialize 제어 요청이 fake에 실제로 도착했는지 — 첫 턴이 그 뒤에 열렸다는 사실만으로는
      // 핸드셰이크의 주체를 구분할 수 없다.
      const log = readFileSync(path.join(fakeDir, "log.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
      expect(log.some((entry) => entry.event === "control" && entry.subtype === "initialize")).toBe(true);
    } finally {
      await sdk.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
