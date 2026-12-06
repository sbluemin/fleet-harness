import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";

import { locateAgyExecutable } from "../src/antigravity/index.js";
import { startAgyProcess, type AgySpawnedProcess } from "../src/antigravity/process.js";

it.runIf(process.platform === "win32")("resolves the official Antigravity install when Windows PATH is stale", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "fleet-agy-locate-"));
  try {
    const localAppData = path.join(root, "Local App Data");
    const installed = path.join(localAppData, "agy", "bin", "agy.exe");
    const stalePath = path.join(root, "old PATH");
    mkdirSync(stalePath);
    mkdirSync(path.dirname(installed), { recursive: true });
    writeFileSync(installed, "");

    expect(locateAgyExecutable({ env: { Path: stalePath, LOCALAPPDATA: localAppData } }))
      .toEqual({ command: installed, prefixArgs: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function fakeSpawnedChild(killGroup: (signal?: NodeJS.Signals) => boolean) {
  const child = Object.assign(new EventEmitter(), {
    pid: 4242,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => true),
    killGroup: vi.fn(killGroup),
  });
  return child as unknown as AgySpawnedProcess & {
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    kill: ReturnType<typeof vi.fn>;
    killGroup: ReturnType<typeof vi.fn>;
  };
}

it("ends the owned process group via killGroup after stdin.end grace, including when the parent exits before workers", async () => {
  vi.useFakeTimers();
  try {
    // 1. Hung parent: stdin.end grace -> killGroup(SIGTERM) -> killGroup(SIGKILL), never raw child.kill.
    const hung = fakeSpawnedChild((signal) => {
      if (signal === "SIGKILL") {
        hung.signalCode = "SIGKILL";
        hung.emit("exit", null, "SIGKILL");
      }
      return true;
    });
    const hungProc = startAgyProcess(() => hung as ChildProcess, { command: "agy", args: ["acp"], env: {} });
    const hungClosing = hungProc.close();
    await vi.advanceTimersByTimeAsync(999);
    expect(hung.killGroup).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(hung.killGroup.mock.calls).toEqual([["SIGTERM"]]);
    await vi.advanceTimersByTimeAsync(1_000);
    await hungClosing;
    expect(hung.killGroup.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
    expect(hung.kill).not.toHaveBeenCalled();

    // 2. Parent exits cleanly on stdin.end while a worker remains (killGroup returns true) -> escalates to SIGKILL after grace.
    const earlyWithWorker = fakeSpawnedChild(() => true);
    earlyWithWorker.stdin!.once("finish", () => {
      earlyWithWorker.exitCode = 0;
      earlyWithWorker.emit("exit", 0, null);
    });
    const earlyProc = startAgyProcess(() => earlyWithWorker as ChildProcess, { command: "agy", args: ["acp"], env: {} });
    const earlyClosing = earlyProc.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(earlyWithWorker.killGroup.mock.calls).toEqual([["SIGTERM"]]);
    await vi.advanceTimersByTimeAsync(1_000);
    await earlyClosing;
    expect(earlyWithWorker.killGroup.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);

    // 3. Parent exits cleanly on stdin.end and group is already empty (killGroup returns false) -> no extra grace or SIGKILL.
    const cleanEmpty = fakeSpawnedChild(() => false);
    cleanEmpty.stdin!.once("finish", () => {
      cleanEmpty.exitCode = 0;
      cleanEmpty.emit("exit", 0, null);
    });
    const cleanProc = startAgyProcess(() => cleanEmpty as ChildProcess, { command: "agy", args: ["acp"], env: {} });
    await cleanProc.close();
    expect(cleanEmpty.killGroup.mock.calls).toEqual([["SIGTERM"]]);

    // 4. Parent exits quickly on SIGTERM, but worker ignores SIGTERM -> waits remaining grace and sends killGroup(SIGKILL).
    const termParentOnly = fakeSpawnedChild((signal) => {
      if (signal === "SIGTERM") {
        setTimeout(() => {
          termParentOnly.signalCode = "SIGTERM";
          termParentOnly.emit("exit", null, "SIGTERM");
        }, 100);
      }
      return true;
    });
    const termProc = startAgyProcess(() => termParentOnly as ChildProcess, { command: "agy", args: ["acp"], env: {} });
    const termClosing = termProc.close();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(termParentOnly.killGroup.mock.calls).toEqual([["SIGTERM"]]);
    await vi.advanceTimersByTimeAsync(900);
    await termClosing;
    expect(termParentOnly.killGroup.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
  } finally {
    vi.useRealTimers();
  }
});
