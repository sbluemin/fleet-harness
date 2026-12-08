import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createWindowsFullScreenDetector } from "../src/windows-fullscreen.js";

type ProbeChildProcess = ChildProcessByStdio<Writable, Readable, null>;

class FakeProbeChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  killed = false;
  exitCode: number | null = null;
  readonly receivedLines: string[] = [];

  constructor(private readonly onLine?: (line: string, child: FakeProbeChild) => void) {
    super();
    let buf = "";
    this.stdin.setEncoding("utf8");
    this.stdin.on("data", (chunk: string) => {
      buf += chunk;
      let idx = buf.indexOf("\n");
      while (idx !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        this.receivedLines.push(line);
        this.onLine?.(line, this);
        idx = buf.indexOf("\n");
      }
    });
  }

  kill(): boolean {
    if (this.killed) return false;
    this.killed = true;
    this.exitCode = 1;
    this.emit("exit", 1, "SIGTERM");
    return true;
  }

  emitLine(line: string): void {
    this.stdout.write(`${line}\n`);
  }
}

describe("createWindowsFullScreenDetector (P2)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("allows cold-start Add-Type compilation beyond steady-state timeoutMs using warmupTimeoutMs", async () => {
    vi.useFakeTimers();
    const spawned: FakeProbeChild[] = [];
    let capturedArgs: readonly string[] = [];
    const detector = createWindowsFullScreenDetector({
      platform: "win32",
      timeoutMs: 250,
      warmupTimeoutMs: 1_200,
      spawnProcess: (_cmd, args) => {
        capturedArgs = args;
        const child = new FakeProbeChild((reqId, c) => {
          const delay = c.receivedLines.length === 1 ? 600 : 50;
          const flag = c.receivedLines.length === 1 ? "1" : "0";
          setTimeout(() => {
            if (!c.killed) c.emitLine(`${reqId}:${flag}`);
          }, delay);
        });
        spawned.push(child);
        return child as unknown as ProbeChildProcess;
      },
    });

    // First check takes 600ms (> 250ms steady-state, < 1200ms warmup) -> succeeds.
    const first = detector.check();
    await vi.advanceTimersByTimeAsync(600);
    await expect(first).resolves.toBe(true);
    // Guard against PowerShell -Command quoting/scope-colon regressions via UTF-16LE -EncodedCommand.
    const encIdx = capturedArgs.indexOf("-EncodedCommand");
    expect(encIdx).toBeGreaterThanOrEqual(0);
    const decodedScript = Buffer.from(capturedArgs[encIdx + 1] ?? "", "base64").toString("utf16le");
    expect(decodedScript).toContain("WriteLine($reqId + ':' + $flag)");
    expect(decodedScript).not.toMatch(/\$reqId:/);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.killed).toBe(false);

    // Second check uses steady-state timeoutMs and responds in 50ms.
    const second = detector.check();
    await vi.advanceTimersByTimeAsync(50);
    await expect(second).resolves.toBe(false);
    expect(spawned).toHaveLength(1);

    detector.stop();
    expect(spawned[0]!.killed).toBe(true);
  });

  it("tears down a timed-out host process and prevents 1-slot stdout response desync on subsequent checks", async () => {
    vi.useFakeTimers();
    const spawned: FakeProbeChild[] = [];
    let spawnCount = 0;
    const detector = createWindowsFullScreenDetector({
      platform: "win32",
      timeoutMs: 250,
      warmupTimeoutMs: 500,
      spawnProcess: () => {
        spawnCount += 1;
        const generation = spawnCount;
        const child = new FakeProbeChild((reqId, c) => {
          if (generation === 1) {
            // Generation 1: first request succeeds quickly (warms up), second request hangs past 250ms
            // and tries to emit a delayed "1" later.
            if (c.receivedLines.length === 1) {
              c.emitLine(`${reqId}:0`);
            } else {
              setTimeout(() => {
                c.emitLine(`${reqId}:1`);
              }, 400);
            }
            return;
          }
          // Generation 2 (restarted after timeout): emits stale mismatched id first, then true response.
          c.emitLine("999:1");
          c.emitLine(`${reqId}:0`);
        });
        spawned.push(child);
        return child as unknown as ProbeChildProcess;
      },
    });

    // Warm up generation 1
    await expect(detector.check()).resolves.toBe(false);
    expect(spawned).toHaveLength(1);

    // Second poll hangs past steady-state timeoutMs (250ms) -> resolves false AND kills generation 1
    const hung = detector.check();
    await vi.advanceTimersByTimeAsync(260);
    await expect(hung).resolves.toBe(false);
    expect(spawned[0]!.killed).toBe(true);

    // Advance past delayed emission time of generation 1; must not corrupt generation 2
    await vi.advanceTimersByTimeAsync(200);

    // Next check spawns generation 2, ignores mismatched id "999:1", and returns exact "0" (false)
    await expect(detector.check()).resolves.toBe(false);
    expect(spawned).toHaveLength(2);
    expect(spawned[1]!.killed).toBe(false);

    detector.stop();
  });

  it("returns false without spawning on non-win32 platforms", async () => {
    const spawnProcess = vi.fn();
    const detector = createWindowsFullScreenDetector({
      platform: "darwin",
      spawnProcess: spawnProcess as unknown as NonNullable<Parameters<typeof createWindowsFullScreenDetector>[0]>["spawnProcess"],
    });
    await expect(detector.check()).resolves.toBe(false);
    expect(spawnProcess).not.toHaveBeenCalled();
    detector.stop();
  });
});
