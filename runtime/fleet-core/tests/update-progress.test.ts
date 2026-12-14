import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { takeConsoleResumePort } from "../core/host/bootstrap/server.js";
import {
  consoleUpdateProgressPath,
  readConsoleUpdateProgress,
  writeConsoleUpdateProgress,
  type ConsoleUpdateProgressRecord,
} from "../features/updates/host/update-progress.js";

const dirs: string[] = [];
/** 기록이 남은 직후의 시각. 결과에도 시효가 있으므로 판정 시각을 고정해야 뜻이 고정된다. */
const JUST_AFTER = Date.parse("2026-08-19T00:01:00.000Z");

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-update-progress-"));
  dirs.push(dir);
  return dir;
}

function record(overrides: Partial<ConsoleUpdateProgressRecord> = {}): ConsoleUpdateProgressRecord {
  return {
    phase: "installing",
    startedAt: "2026-08-19T00:00:00.000Z",
    updatedAt: "2026-08-19T00:00:05.000Z",
    fromVersion: "1.0.0",
    targetVersion: "1.1.0",
    ...overrides,
  };
}

describe("console update progress", () => {
  it("concludes a running update as lost the moment its worker is gone, instead of holding the curtain", () => {
    // Only ESRCH ends a worker: a running record whose worker pid is gone can never move again.
    const dir = makeDir();
    const identity = { operationId: crypto.randomUUID(), generation: crypto.randomUUID(), serverId: crypto.randomUUID() };
    writeConsoleUpdateProgress(dir, record({ ...identity, workerPid: 4242 }));
    const read = (alive: boolean) => readConsoleUpdateProgress(dir, { now: () => JUST_AFTER, isPidAlive: () => alive });

    expect(read(true)).toMatchObject({ state: "running", ...identity });
    expect(read(false)).toMatchObject({ state: "failed", reason: "worker-lost" });
  });

  it("treats an unreadable or malformed record as no update rather than a failure", () => {
    const dir = makeDir();
    fs.writeFileSync(consoleUpdateProgressPath(dir), "{ not json");

    expect(readConsoleUpdateProgress(dir)).toEqual({ state: "idle" });
  });

  it("emits every update progress status shape pinned in the shared protocol vector", () => {
    const vectors = JSON.parse(
      fs.readFileSync(
        new URL("../../fleet-protocol/features/updates/shared/vectors/update-progress.json", import.meta.url),
        "utf8",
      ),
    ) as Record<string, unknown>;
    const produce = (entry: ConsoleUpdateProgressRecord | null, alive = true) => {
      const dir = makeDir();
      if (entry) writeConsoleUpdateProgress(dir, entry);
      return readConsoleUpdateProgress(dir, { now: () => JUST_AFTER, isPidAlive: () => alive });
    };
    const actual = {
      idle: produce(null),
      starting: produce(record({ phase: "starting", workerPid: 4242 })),
      preflightOk: produce(record({ phase: "preflight-ok", workerPid: 4242 })),
      stoppingConsole: produce(record({ phase: "stopping-console", workerPid: 4242 })),
      installing: produce(record({ phase: "installing", workerPid: 4242, oldConsoleOutcome: "clean" })),
      startingDaemon: produce(record({ phase: "starting-daemon", workerPid: 4242, oldConsoleOutcome: "clean" })),
      completed: produce(record({ phase: "completed", oldConsoleOutcome: "clean" })),
      completedEndpointChanged: produce(record({ phase: "completed", endpointChanged: true, oldConsoleOutcome: "clean" })),
      failedPreflightTimeout: produce(record({
        phase: "failed",
        reason: "preflight-timeout",
        failureStage: "preflight",
        error: "preflight_timeout",
        workerPid: 4242,
        updatedAt: "2026-08-19T00:00:20.000Z",
      })),
      failedWorkerLost: produce(record({ phase: "installing", workerPid: 4242 }), false),
      failedInstall: produce(record({
        phase: "failed",
        reason: "install-failed",
        failureStage: "handoff",
        oldConsoleOutcome: "clean",
        oldConsolePid: 9100,
        error: "npm_install_failed",
      })),
      failedUnknownReason: produce(record({
        phase: "failed",
        reason: "future-reason",
        error: "unexpected_failure",
      })),
    };
    expect(actual).toEqual(vectors);
  });
});

describe("console resume port", () => {
  it("reads the one-shot port and removes it, so a later restart is not pinned to an old address", () => {
    const env: NodeJS.ProcessEnv = { FLEET_CONSOLE_RESUME_PORT: "51530" };

    expect(takeConsoleResumePort(env)).toBe(51530);
    expect(env.FLEET_CONSOLE_RESUME_PORT).toBeUndefined();
    expect(takeConsoleResumePort(env)).toBeNull();
  });
});
