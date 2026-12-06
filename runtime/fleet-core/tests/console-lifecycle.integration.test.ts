import { spawn, spawnSync, type ChildProcessByStdio } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createAntigravityRuntime } from "@fleet-console/agent-runtime/antigravity";
import { createOwnedProcessRegistry, parseWindowsBootIdRegOutput, proveExitedLeaderGroup, readConsoleExitRecord, readConsoleLockFile, readWindowsBootId, recoverConsoleLockSlot, REAPER_DRAIN_MAX_MS, selectSameGroupDescendants } from "@fleet-console/lifecycle";
import { createAgentProcessSpawner } from "../core/host/bootstrap/agent-process.js";
import { createWindowsJobContainment, type WindowsJobBindings } from "../core/host/bootstrap/windows-job-containment.js";
import { describeReplacedLockAuthor, HEALTH_PROBE_TIMEOUT_MS, PROCESS_START_MARGIN_MS } from "@fleet-console/protocol/lifecycle";

import { createConsoleDaemonLifecycle, parseConsoleCliInvocation, type ConsoleDaemonProcess } from "../core/host/bootstrap/console-lifecycle.js";
import { createConsoleLock } from "../core/host/bootstrap/lock.js";
import { createConsolePaths } from "../core/host/bootstrap/paths.js";

const FIXTURE_PATH = fileURLToPath(new URL("./fixtures/controlled-console-child.mjs", import.meta.url));
const CLAIMANT_FIXTURE_PATH = fileURLToPath(new URL("./fixtures/lock-reclaim-claimant.ts", import.meta.url));
const REAPER_SOURCE = fileURLToPath(new URL("../../fleet-protocol/foundation/lifecycle/reaper-main.ts", import.meta.url));
const TSX_LOADER_URL = pathToFileURL(path.join(path.dirname(createRequire(import.meta.url).resolve("tsx/package.json")), "dist/loader.mjs")).href;
const TEMP_DIRS: string[] = [];
const CHILD_PIDS = new Set<number>();

afterEach(async () => {
  for (const pid of CHILD_PIDS) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // 이미 종료된 fixture다.
    }
  }
  CHILD_PIDS.clear();
  for (const dir of TEMP_DIRS.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("Console daemon lifecycle integration", () => {
  it("keeps a real child through delayed readiness and later stops it, killing a stalled shutdown", async () => {
    const fixture = createFixturePaths("ready");
    const lifecycle = createConsoleDaemonLifecycle({
      env: { ...fixture.env, FLEET_TEST_CONSOLE_BIND_BEFORE_READY: "1" },
      serverModulePath: FIXTURE_PATH,
      startupTimeoutMs: 8_000,
      escalationMs: 400,
      pollIntervalMs: 20,
      report: () => {},
    });

    const startedAt = Date.now();
    const ensure = lifecycle.ensureDaemon();
    void ensure.catch(() => {});
    const pid = await readPidWhenReady(fixture.pidFile);
    CHILD_PIDS.add(pid);
    await vi.waitFor(async () => expect((await lifecycle.probe()).starting).toBe(true));
    const lockBefore = fs.readFileSync(fixture.lockFile, "utf8");
    // 이미 lock을 잡고 초기화 중인 Console은 다른 start의 짧은 대기 한도로 죽거나 교체되지 않는다.
    const impatient = createConsoleDaemonLifecycle({ env: fixture.env, serverModulePath: FIXTURE_PATH, startupTimeoutMs: 100, pollIntervalMs: 10 });
    await expect(impatient.ensureDaemon()).rejects.toThrow("was not signalled");
    expect(fs.readFileSync(fixture.lockFile, "utf8")).toBe(lockBefore);
    expect(() => process.kill(pid, 0)).not.toThrow();
    const concurrentEnsure = lifecycle.ensureDaemon();
    void concurrentEnsure.catch(() => {});
    // 시작 시각 재증명은 프로세스가 PROCESS_START_MARGIN_MS보다 오래 살아야 한다. 3초 경계는 가짜 시계 케이스가 증명하고,
    // 강제 종료 사다리만 테스트 예산으로 줄인다.
    await delay(PROCESS_START_MARGIN_MS + 500);
    fs.writeFileSync(fixture.releaseFile, "ready\n", "utf8");

    const endpoint = await ensure;
    expect(await concurrentEnsure).toBe(endpoint);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(PROCESS_START_MARGIN_MS);
    expect(endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(readConsoleLockFile(fixture.lockFile)?.pid).toBe(pid);

    // SIGTERM을 받은 Console이 listener만 닫고 lock을 쥔 채 멈춘다. 테스트 예산(escalationMs)이 지나도록 lock을 놓지 않으면, SIGTERM
    // 전에 증명한 그 프로세스임을 다시 증명한 뒤 강제 종료한다. 생산 사다리는 EXTERNAL_ESCALATION_MS다. Windows의 SIGTERM은 TerminateProcess라 정리가 아예 돌지 않는다 —
    // 멈출 정리가 없으니 강제 종료도 아니며, 남은 lock은 끝난 pid의 것이라 stop이 치운다. 정체를 SIGKILL로 끝내는 계약은 POSIX에서만 성립한다.
    fs.writeFileSync(fixture.stallFile, "stall\n", "utf8");
    const stoppedAt = Date.now();
    expect(await lifecycle.stop()).toEqual(process.platform === "win32" ? { outcome: "unrecorded", killed: 0 } : { outcome: "forced-external", killed: 0 });
    expect(Date.now() - stoppedAt).toBeLessThan(5_000);
    await expectProcessGone(pid);
    CHILD_PIDS.delete(pid);
    expect(readConsoleLockFile(fixture.lockFile)).toBeNull();
    expectFileCanBeRenamed(fixture.pidFile);
  });

  it("terminates the real pre-lock child when readiness reaches its deadline", async () => {
    const fixture = createFixturePaths("timeout");
    const lifecycle = createConsoleDaemonLifecycle({
      env: fixture.env,
      serverModulePath: FIXTURE_PATH,
      startupTimeoutMs: 2_000,
      pollIntervalMs: 20,
    });

    const ensure = lifecycle.ensureDaemon();
    void ensure.catch(() => {});
    const pid = await readPidWhenReady(fixture.pidFile);
    CHILD_PIDS.add(pid);

    await expect(ensure).rejects.toThrow("did not become healthy within 2 seconds");
    await expectProcessGone(pid);
    CHILD_PIDS.delete(pid);
    expect(readConsoleLockFile(fixture.lockFile)).toBeNull();
    expectFileCanBeRenamed(fixture.pidFile);
  });
  it("never signals a live process that a stale lock's pid now names", async () => {
    // Console이 lock을 남기고 죽은 뒤 OS가 그 pid를 다른 프로세스에 재할당한 상황이다.
    const fixture = createFixturePaths("reused-pid");
    const bystander = spawn(process.execPath, ["-e", "setInterval(() => {}, 60_000)"], { stdio: "ignore" });
    const bystanderPid = bystander.pid!;
    CHILD_PIDS.add(bystanderPid);
    let bystanderSignal: NodeJS.Signals | null = null;
    bystander.once("exit", (_code, signal) => { bystanderSignal = signal ?? "SIGHUP"; });
    // lock 주소에서 무언가 듣고 있지만 lock token을 증명하지 못한다 — 멈춘 Console일 수도 있으므로 lock도 지우지 않는다.
    const impostor = http.createServer((_request, response) => response.writeHead(401).end());
    await new Promise<void>((resolve) => impostor.listen(0, "127.0.0.1", resolve));
    const port = (impostor.address() as AddressInfo).port;
    const lockInput = { dir: fixture.dir, lockFile: fixture.lockFile, pid: bystanderPid, port, endpoint: `http://127.0.0.1:${port}/`, version: "crashed" };
    const consoleLock = createConsoleLock();
    await consoleLock.acquireLock(lockInput);
    const lifecycle = createConsoleDaemonLifecycle({ env: fixture.env, serverModulePath: FIXTURE_PATH, pollIntervalMs: 20, escalationMs: 400 });

    await expect(lifecycle.stop()).rejects.toThrow(`lock pid ${bystanderPid} is alive but did not prove it owns`);
    expect(readConsoleLockFile(fixture.lockFile)?.pid).toBe(bystanderPid);

    // 아무도 lock 주소를 듣지 않는데 lock을 쓰기 전에 시작한 pid가 살아 있으면, listener를 닫고 정리 중인 Console과 구별되지
    // 않는다(계약의 stopping). 정지 예산만큼 기다릴 뿐 신호도 lock 삭제도 하지 않는다 — 지우면 다음 start가 살아 있는 Console
    // 옆에 두 번째 Console을 띄운다.
    await new Promise<void>((resolve) => impostor.close(() => resolve()));
    const stoppingAt = Date.now();
    await expect(lifecycle.stop()).rejects.toThrow(`lock pid ${bystanderPid} no longer answers at the lock's address`);
    // 닫힌 포트가 바로 거절되지 않으면 probe가 HEALTH_PROBE_TIMEOUT_MS를 다 쓰고, Windows에서는 그 중단이
    // 예산보다 늦게 돌아온다. 관측된 초과는 2초 안이고, 생산 사다리 EXTERNAL_ESCALATION_MS와는 여전히 구분된다.
    expect(Date.now() - stoppingAt).toBeLessThan(HEALTH_PROBE_TIMEOUT_MS + 3_000);
    expect(readConsoleLockFile(fixture.lockFile)?.pid).toBe(bystanderPid);

    // A pid that started after the lock was written cannot be its author, but while that pid lives the lock stays: only
    // ESRCH right before the unlink grants deletion. start refuses instead of booting a Console beside it.
    fs.rmSync(fixture.lockFile);
    await createConsoleLock({ now: () => Date.now() - 60_000 }).acquireLock(lockInput);
    fs.writeFileSync(fixture.releaseFile, "ready\n", "utf8");
    await expect(lifecycle.ensureDaemon()).rejects.toThrow(describeReplacedLockAuthor(fixture.lockFile, bystanderPid));
    expect(readConsoleLockFile(fixture.lockFile)?.pid).toBe(bystanderPid);
    expect(fs.existsSync(fixture.pidFile)).toBe(false);
    expect(bystanderSignal).toBeNull();
    expect(() => process.kill(bystanderPid, 0)).not.toThrow();
  });

  it("reclaims a previous boot's lock and claim without signalling the live pid, and keeps a same-boot lock", async () => {
    const fixture = createFixturePaths("previous-boot");
    const bystander = spawn(process.execPath, ["-e", "setInterval(() => {}, 60_000)"], { stdio: "ignore" });
    const bystanderPid = bystander.pid!;
    CHILD_PIDS.add(bystanderPid);
    let bystanderSignal: NodeJS.Signals | null = null;
    bystander.once("exit", (_code, signal) => { bystanderSignal = signal ?? "SIGHUP"; });
    const port = await closedPort();
    const previous = `${process.platform}:previous-boot`;
    const current = `${process.platform}:current-boot`;
    const endpoint = `http://127.0.0.1:${port}/`;
    const payload = { pid: bystanderPid, host: "127.0.0.1", port, endpoint, startedAt: Date.now(), token: "old-token", version: "crashed", bootSession: previous };
    const bytes = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, "utf8");
    fs.mkdirSync(path.dirname(fixture.lockFile), { recursive: true, mode: 0o700 });
    fs.chmodSync(path.dirname(fixture.lockFile), 0o700);
    fs.writeFileSync(fixture.lockFile, bytes, { mode: 0o600 });
    const hash = crypto.createHash("sha256").update(bytes).digest("hex");
    const claim = path.join(path.dirname(fixture.lockFile), `.console.lock.claim-${hash}-1`);
    fs.mkdirSync(claim, { mode: 0o700 });
    fs.writeFileSync(path.join(claim, "owner.json"), `${JSON.stringify({ v: 1, pid: bystanderPid, h: hash, bootSession: previous })}\n`, { mode: 0o600 });
    const publish = { dir: path.dirname(fixture.lockFile), lockFile: fixture.lockFile, pid: process.pid, port, endpoint, version: "next" };

    await expect(createConsoleLock({ bootSession: () => previous, report: () => {} }).acquireLock(publish)).rejects.toThrow(`held by running pid ${bystanderPid}`);
    expect(readConsoleLockFile(fixture.lockFile)?.token).toBe("old-token");

    const handle = await createConsoleLock({ bootSession: () => current, report: () => {} }).acquireLock(publish);
    expect(handle.payload.bootSession).toBe(current);
    expect(readConsoleLockFile(fixture.lockFile)?.pid).toBe(process.pid);
    expect(fs.existsSync(claim)).toBe(false);
    expect(bystanderSignal).toBeNull();
    expect(() => process.kill(bystanderPid, 0)).not.toThrow();
    handle.release();
  });

  it("clears an ownerless lock with --recover's helper and refuses a symlink, a live Console, and a running update", async () => {
    expect(parseConsoleCliInvocation(["start", "--recover"])).toEqual({ mode: "start", recover: true });
    expect(() => parseConsoleCliInvocation(["stop", "--recover"])).toThrow(/only valid with fleet console start/);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-console-recover-"));
    TEMP_DIRS.push(dir);
    fs.chmodSync(dir, 0o700);
    const lockFile = path.join(dir, "console.lock");
    const boot = `${process.platform}:same-boot`;
    fs.writeFileSync(lockFile, "", { mode: 0o600 });
    await expect(recoverConsoleLockSlot(lockFile, dir, { bootSession: () => boot })).resolves.toMatchObject({ kind: "cleared" });
    expect(fs.existsSync(lockFile)).toBe(false);

    fs.symlinkSync(path.join(dir, "missing-target"), lockFile);
    const symlink = await recoverConsoleLockSlot(lockFile, dir, { bootSession: () => boot });
    expect(symlink).toMatchObject({ kind: "refused", code: "symlink" });
    expect(fs.lstatSync(lockFile).isSymbolicLink()).toBe(true);
    fs.unlinkSync(lockFile);

    const bystanderPid = spawnIdleProcess();
    const port = await closedPort();
    const live = { pid: bystanderPid, host: "127.0.0.1", port, endpoint: `http://127.0.0.1:${port}/`, startedAt: Date.now(), token: "live-token", version: "v", bootSession: boot };
    fs.writeFileSync(lockFile, `${JSON.stringify(live, null, 2)}\n`, { mode: 0o600 });
    await expect(recoverConsoleLockSlot(lockFile, dir, { bootSession: () => boot })).resolves.toMatchObject({ kind: "refused", code: "live_console" });
    expect(readConsoleLockFile(lockFile)?.token).toBe("live-token");

    fs.writeFileSync(path.join(dir, "update-progress.json"), JSON.stringify({
      phase: "installing", startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), targetVersion: "2", fromVersion: "1", workerPid: bystanderPid,
    }));
    fs.writeFileSync(lockFile, "", { mode: 0o600 });
    await expect(recoverConsoleLockSlot(lockFile, dir, { bootSession: () => boot })).resolves.toMatchObject({ kind: "refused", code: "active_update" });
    expect(fs.readFileSync(lockFile, "utf8")).toBe("");

    // Race guard: if a newly published lock replaces the observed lock before rm, recover refuses and leaves it intact.
    fs.rmSync(path.join(dir, "update-progress.json"));
    const backupsBefore = fs.readdirSync(dir).filter((name) => name.startsWith(".console.lock.recover-"));
    const staleReplaced = { pid: bystanderPid, host: "127.0.0.1", port, endpoint: `http://127.0.0.1:${port}/`, startedAt: Date.now() - 60_000, token: "stale-replaced", version: "v", bootSession: boot };
    fs.writeFileSync(lockFile, `${JSON.stringify(staleReplaced, null, 2)}\n`, { mode: 0o600 });
    const raceResult = await recoverConsoleLockSlot(lockFile, dir, {
      bootSession: () => boot,
      isLockAuthorReplaced: async () => {
        const freshLive = { pid: bystanderPid, host: "127.0.0.1", port, endpoint: `http://127.0.0.1:${port}/`, startedAt: Date.now(), token: "new-live-token", version: "v", bootSession: boot };
        fs.writeFileSync(lockFile, `${JSON.stringify(freshLive, null, 2)}\n`, { mode: 0o600 });
        return true;
      },
    });
    expect(raceResult).toMatchObject({ kind: "refused", code: "lock_changed" });
    expect(readConsoleLockFile(lockFile)?.token).toBe("new-live-token");
    expect(fs.readdirSync(dir).filter((name) => name.startsWith(".console.lock.recover-"))).toEqual(backupsBefore);
  });

  it("parses Windows kernel BootId from PrefetchParameters registry output and returns null when unreadable", () => {
    const regOutput = [
      "",
      "HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters",
      "    BootId    REG_DWORD    0x2f",
      "",
    ].join("\r\n");
    expect(parseWindowsBootIdRegOutput(regOutput)).toBe("47");
    expect(parseWindowsBootIdRegOutput("    BootId    REG_DWORD    0x0\r\n")).toBeNull();
    expect(parseWindowsBootIdRegOutput("    OtherKey    REG_DWORD    0x5\r\n")).toBeNull();
    expect(readWindowsBootId(() => regOutput)).toBe("47");
    expect(readWindowsBootId(() => { throw new Error("missing registry key"); })).toBeNull();
  });

  it("lets one live reclaimer at a time act on a dead lock and hands over only after it exits", async () => {
    const fixture = createFixturePaths("reclaim-chain");
    const bystanderPid = spawnIdleProcess();
    const lockInput = { dir: fixture.dir, lockFile: fixture.lockFile, pid: bystanderPid, port: await closedPort(), version: "crashed" };
    const consoleLock = createConsoleLock();
    await consoleLock.acquireLock({ ...lockInput, endpoint: `http://127.0.0.1:${lockInput.port}/` });

    // A separate reclaimer reaches its final check while the lock's pid still runs: it removes nothing, and its reclaim
    // marker stays complete for as long as that reclaimer lives.
    const claimant = spawn(process.execPath, ["--import", TSX_LOADER_URL, CLAIMANT_FIXTURE_PATH, fixture.lockFile], { stdio: ["ignore", "pipe", "inherit"] });
    const claimantPid = claimant.pid!;
    CHILD_PIDS.add(claimantPid);
    expect(await readFirstLine(claimant)).toBe("alive");
    expect(readConsoleLockFile(fixture.lockFile)?.pid).toBe(bystanderPid);

    // The lock is dead now, yet no other reclaimer may take over while that claimant is alive: start fails and keeps it.
    process.kill(bystanderPid, "SIGKILL");
    await expectProcessGone(bystanderPid);
    CHILD_PIDS.delete(bystanderPid);
    fs.writeFileSync(fixture.releaseFile, "ready\n", "utf8");
    const lifecycle = createConsoleDaemonLifecycle({ env: fixture.env, serverModulePath: FIXTURE_PATH, startupTimeoutMs: 8_000, pollIntervalMs: 20, report: () => {} });
    await expect(lifecycle.ensureDaemon()).rejects.toThrow();
    expect(readConsoleLockFile(fixture.lockFile)?.pid).toBe(bystanderPid);
    expect(fs.existsSync(fixture.pidFile)).toBe(false);

    // Once the claimant has exited, the next reclaimer takes over, removes the dead lock, and the new Console owns the slot.
    claimant.kill("SIGKILL");
    await expectProcessGone(claimantPid);
    CHILD_PIDS.delete(claimantPid);
    const ensure = lifecycle.ensureDaemon();
    void ensure.catch(() => {});
    const consolePid = await readPidWhenReady(fixture.pidFile);
    CHILD_PIDS.add(consolePid);
    await expect(ensure).resolves.toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(readConsoleLockFile(fixture.lockFile)?.pid).toBe(consolePid);

    await lifecycle.stop();
    await expectProcessGone(consolePid);
    CHILD_PIDS.delete(consolePid);
  });

  it("keeps the lock a reused pid published when cleaning up an exited child", async () => {
    // The spawned Console exits and its pid now names another live process that published a lock of its own. The exit
    // event is no evidence about that lock, so cleanup keeps it and reports why.
    const fixture = createFixturePaths("child-pid-reused");
    const bystanderPid = spawnIdleProcess();
    const port = await closedPort();
    const reusedLock = { pid: bystanderPid, host: "127.0.0.1", port, endpoint: `http://127.0.0.1:${port}/`, startedAt: Date.now(), token: "reused-pid-token", version: "other" };
    const signals: Array<NodeJS.Signals | number | undefined> = [];
    const lifecycle = createConsoleDaemonLifecycle({
      env: fixture.env,
      serverModulePath: FIXTURE_PATH,
      startupTimeoutMs: 8_000,
      pollIntervalMs: 20,
      report: () => {},
      spawnDaemon: () => {
        const child = Object.assign(new EventEmitter(), {
          pid: bystanderPid,
          kill: (signal?: NodeJS.Signals | number) => { signals.push(signal); return true; },
          unref: () => {},
        }) as EventEmitter & ConsoleDaemonProcess;
        fs.mkdirSync(fixture.dir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(fixture.lockFile, `${JSON.stringify(reusedLock, null, 2)}\n`, { mode: 0o600, flag: "wx" });
        setImmediate(() => child.emit("exit", 1, null));
        return child;
      },
    });

    await expect(lifecycle.ensureDaemon()).rejects.toThrow();
    expect(readConsoleLockFile(fixture.lockFile)).toEqual(reusedLock);
    expect(signals).toEqual([]);
    expect(() => process.kill(bystanderPid, 0)).not.toThrow();
  });

  // L13 (I1, I2). Once its Console is gone (the pipe ends), the reaper ends every registered group it can prove is still that
  // group — one whose leader still runs, and one whose leader exited and whose first process-table read fails — never a
  // registration a reused number would make it signal, records that the Console vanished, and exits within its drain cap.
  it.skipIf(process.platform === "win32")("lets the reaper end only the groups it proves, then exit", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-console-reaper-"));
    TEMP_DIRS.push(dir);
    const lockFile = path.join(dir, "console.lock");
    const consolePid = await deadProcessPid();
    const lockStartedAt = Date.now();
    const leading = (spawnedAt: number, args: readonly string[]) => {
      const child = spawn(args[0]!, args.slice(1), { detached: true, stdio: ["ignore", "pipe", "ignore"] });
      CHILD_PIDS.add(child.pid!);
      return { child, group: { pgid: child.pid!, spawnedAt, leaderExitedAt: null } };
    };
    const owned = leading(Date.now(), ["/bin/sleep", "300"]);
    // The number a registration names may belong to another process by now: its start time does not match.
    const reused = leading(Date.now() - 600_000, ["/bin/sleep", "300"]);
    const orphaned = leading(Date.now(), ["/bin/sh", "-c", "/bin/sleep 300 & echo $!"]);
    const member = Number((await readFirstLine(orphaned.child as ChildProcessByStdio<null, Readable, null>)).trim());
    CHILD_PIDS.add(member);
    await new Promise((resolve) => orphaned.child.once("exit", resolve));
    // The first process-table read fails; the reaper must ask again.
    const shim = path.join(dir, "bin");
    fs.mkdirSync(shim);
    fs.writeFileSync(path.join(shim, "ps"), `#!/bin/sh\nif [ ! -f ${JSON.stringify(path.join(dir, "failed-once"))} ]; then : > ${JSON.stringify(path.join(dir, "failed-once"))}; exit 1; fi\nexec /bin/ps "$@"\n`, { mode: 0o755 });

    const reaper = spawn(process.execPath, ["--import", TSX_LOADER_URL, REAPER_SOURCE], {
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
      env: { ...process.env, PATH: [shim, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":") },
    });
    CHILD_PIDS.add(reaper.pid!);
    const reaperExit = new Promise<void>((resolve) => reaper.once("exit", () => resolve()));
    const line = (message: unknown) => reaper.stdin!.write(`${JSON.stringify(message)}\n`);
    line({ hello: { consolePid, lockFile, lockStartedAt } });
    for (const entry of [owned, reused, orphaned]) line({ add: entry.group });
    line({ leaderExited: { pgid: orphaned.group.pgid, at: Date.now() } });
    reaper.stdin!.end();

    const ended = await Promise.race([reaperExit.then(() => true), delay(REAPER_DRAIN_MAX_MS + 5_000).then(() => false)]);
    expect(ended, "the reaper exits within its drain cap").toBe(true);
    expect(isRunning(owned.group.pgid), "a proven group whose leader runs is ended").toBe(false);
    expect(isRunning(member), "a proven group whose leader exited is ended after a failed table read").toBe(false);
    expect(isRunning(reused.group.pgid), "a registration its process does not match is never signalled").toBe(true);
    expect(fs.existsSync(path.join(dir, "failed-once"))).toBe(true);
    expect(readConsoleExitRecord(lockFile, { pid: consolePid, lockStartedAt })?.outcome).toBe("external");
  }, 30_000);

  // After the owned groups, the deadline SIGKILLs what no one registered. Only this Console's own descendants that stay in its
  // process group qualify: never the group as a whole (a Desktop sidecar shares Desktop's group), never a child that leads a
  // group of its own (an owned group, the update worker and the Console it starts, a PTY session), never the ps that
  // produced the table.
  it("limits the deadline's fallback SIGKILL to unregistered descendants that stay in the Console's process group", () => {
    const rows = [
      { pid: 1, ppid: 0, pgid: 1 },
      { pid: 500, ppid: 1, pgid: 500 }, // Desktop
      { pid: 600, ppid: 500, pgid: 500 }, // the Console sidecar, in Desktop's group
      { pid: 601, ppid: 500, pgid: 500 }, // another child of Desktop
      { pid: 610, ppid: 600, pgid: 500 }, // an unregistered tool call
      { pid: 611, ppid: 610, pgid: 500 }, // its child
      { pid: 615, ppid: 600, pgid: 615 }, // an owned agent CLI group
      { pid: 616, ppid: 615, pgid: 615 }, // its MCP child
      { pid: 620, ppid: 600, pgid: 620 }, // detached update worker
      { pid: 621, ppid: 620, pgid: 620 }, // the Console the worker starts
      { pid: 630, ppid: 600, pgid: 630 }, // PTY session leader
      { pid: 631, ppid: 630, pgid: 630 }, // a process in that terminal
      { pid: 640, ppid: 600, pgid: 500 }, // the ps that listed this table
    ];
    expect(selectSameGroupDescendants(rows, 600, [640]).sort((left, right) => left - right)).toEqual([610, 611]);
    expect(selectSameGroupDescendants(rows.filter((row) => row.pid !== 600), 600)).toEqual([]);
  });

  // The deadline signals a registered group whose leader already exited only when the process table proves the members are
  // that group's: a number now held by a live process (the leader's pid reused) or members that started before the group
  // was spawned mean the number names someone else's group, which is never signalled (I1).
  it("signals an exited-leader group only when its members prove to be that group's", async () => {
    const spawnedAt = Date.UTC(2026, 9, 5, 12, 0, 0);
    const group = { pgid: 700, spawnedAt };
    const member = { pid: 701, pgid: 700, startedAt: spawnedAt + 1_000 };
    expect(proveExitedLeaderGroup([member], group, spawnedAt + 60_000)).toBe(true);
    expect(proveExitedLeaderGroup([{ pid: 700, pgid: 700, startedAt: spawnedAt + 30_000 }, member], group, spawnedAt + 60_000)).toBe(false);
    expect(proveExitedLeaderGroup([member, { pid: 702, pgid: 700, startedAt: spawnedAt - 600_000 }], group, spawnedAt + 60_000)).toBe(false);
    expect(proveExitedLeaderGroup([], group, spawnedAt + 60_000)).toBe(false);
    expect(proveExitedLeaderGroup([{ pid: 2, pgid: 1, startedAt: spawnedAt }], { pgid: 1, spawnedAt }, spawnedAt + 60_000)).toBe(false);

    // 기존 exited-leader 증명 사례를 실제 등록부 정지 경계로 확장한다. stop 전 종료된 세션의 잔여는
    // 평상시에는 그대로 두지만, beginStop의 최초 훑기에서는 놓치지 않아야 한다. Windows는 built W1이 검증한다.
    if (process.platform !== "win32") {
      const registry = createOwnedProcessRegistry();
      const child = registry.spawn({
        command: process.execPath,
        args: ["-e", "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1<<30)'],{stdio:'inherit'});console.log(c.pid);setTimeout(()=>process.exit(0),100);"],
        env: process.env,
      });
      CHILD_PIDS.add(child.pid!);
      const memberPid = Number(await readFirstLine(child as ChildProcessByStdio<null, Readable, null>));
      CHILD_PIDS.add(memberPid);
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) resolve();
        else child.once("exit", () => resolve());
      });
      await delay(200);
      expect(isRunning(memberPid), "평상시에는 종료된 리더의 잔여를 정지시키지 않는다").toBe(true);
      registry.beginStop(() => false, 200);
      await delay(50);
      expect(isRunning(memberPid), "기존 잔여에도 정지 grace를 준다").toBe(true);
      await vi.waitFor(() => expect(isRunning(memberPid), "활성화 때 이미 종료된 리더의 잔여도 정리한다").toBe(false), { timeout: 3_000 });
    }
  });

  it.runIf(process.platform !== "win32")("reaps agy parent and --worker group via createAgentProcessSpawner even when the parent exits first", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-agy-group-"));
    TEMP_DIRS.push(dir);
    const workerPidFile = path.join(dir, "worker.pid");
    const fakeAgyScript = (mode: "exit-on-eof-stubborn-worker" | "ignore-eof") => String.raw`
      const fs = require("node:fs");
      const { spawn } = require("node:child_process");
      const readline = require("node:readline");
      const workerCode = ${JSON.stringify(mode === "exit-on-eof-stubborn-worker"
        ? "process.on('SIGTERM', () => {}); setInterval(() => {}, 1 << 30);"
        : "setInterval(() => {}, 1 << 30);")};
      const worker = spawn(process.execPath, ["-e", workerCode], { stdio: "ignore" });
      fs.writeFileSync(${JSON.stringify(workerPidFile)}, String(worker.pid));
      const write = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
      const rl = readline.createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const { method, id } = JSON.parse(line);
        if (method === "initialize") write({ id, result: { protocolVersion: 1 } });
        if (method === "session/new") write({ id, result: { sessionId: "fixture", configOptions: [{ id: "model", currentValue: "fixture-model" }] } });
      });
      rl.on("close", () => {
        if (${JSON.stringify(mode === "exit-on-eof-stubborn-worker")}) process.exit(0);
      });
      setInterval(() => {}, 1 << 30);
    `;

    const registry = createOwnedProcessRegistry();
    const failures: unknown[] = [];
    const spawnOwned = createAgentProcessSpawner(registry, (_kind, error) => failures.push(error));
    const runScenario = async (mode: "exit-on-eof-stubborn-worker" | "ignore-eof") => {
      fs.rmSync(workerPidFile, { force: true });
      let parentPid = 0;
      const runtime = createAntigravityRuntime({
        executable: { command: "fixture-agy", prefixArgs: [] },
        spawnProcess: (request) => {
          const child = spawnOwned({
            command: process.execPath,
            args: ["-e", fakeAgyScript(mode)],
            cwd: request.cwd,
            env: request.env,
          });
          parentPid = child.pid!;
          CHILD_PIDS.add(parentPid);
          return child;
        },
      });
      const session = await runtime.open({ origin: { mode: "new" }, model: "fixture-model", cwd: dir });
      const workerPid = Number(fs.readFileSync(workerPidFile, "utf8").trim());
      CHILD_PIDS.add(workerPid);
      expect(isRunning(parentPid)).toBe(true);
      expect(isRunning(workerPid)).toBe(true);
      await session.close();
      await vi.waitFor(() => {
        expect(isRunning(parentPid)).toBe(false);
        expect(isRunning(workerPid)).toBe(false);
      }, { timeout: 3_000 });
    };

    await runScenario("exit-on-eof-stubborn-worker");
    await runScenario("ignore-eof");
    expect(failures).toEqual([]);
  }, 15_000);
});

// The representative Windows containment failure, at the port rather than a second Console boot. A failed create or
// assign is reported and returns null, a throw does not escape, and a job that still has members is not closed.
describe("Windows job containment failure", () => {
  it("reports a failed job and never throws or closes a job that still has members", () => {
    const closed: string[] = [];
    const bindings = (overrides: Partial<WindowsJobBindings>): WindowsJobBindings => ({
      createJob: () => "job",
      setKillOnJobClose: () => true,
      openProcess: () => "proc",
      assign: () => true,
      activeProcesses: () => 1,
      terminate: () => true,
      close: (handle) => { closed.push(String(handle)); },
      lastError: () => 5,
      ...overrides,
    });

    const created: string[] = [];
    expect(createWindowsJobContainment(bindings({ setKillOnJobClose: () => false }), (detail) => created.push(detail.stage)).contain(41)).toBeNull();
    expect(created).toEqual(["create"]);
    expect(closed.splice(0)).toEqual(["job"]);

    const assigned: string[] = [];
    expect(createWindowsJobContainment(bindings({ assign: () => false }), (detail) => assigned.push(detail.stage)).contain(42)).toBeNull();
    expect(assigned).toEqual(["assign"]);
    expect(closed.splice(0)).toEqual(["proc", "job"]);

    const thrown: string[] = [];
    expect(createWindowsJobContainment(bindings({ createJob: () => { throw new Error("injected"); } }), (detail) => thrown.push(detail.stage)).contain(43)).toBeNull();
    expect(thrown).toEqual(["create"]);

    const port = createWindowsJobContainment(bindings({}), () => { throw new Error("a live job must not be reported degraded"); });
    const held = port.contain(44);
    expect(held?.hasMembers()).toBe(true);
    held?.close();
    expect(closed).toEqual([]);
  });
});

function createFixturePaths(name: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fleet-console-lifecycle-${name}-`));
  TEMP_DIRS.push(dir);
  const pidFile = path.join(dir, "child.pid");
  const releaseFile = path.join(dir, "release");
  const stallFile = path.join(dir, "stall");
  const env = {
    ...process.env,
    FLEET_CONSOLE_DATA_DIR: dir,
    FLEET_TEST_CONSOLE_PID_FILE: pidFile,
    FLEET_TEST_CONSOLE_RELEASE_FILE: releaseFile,
    FLEET_TEST_CONSOLE_STALL_FILE: stallFile,
  };
  const lockFile = createConsolePaths({ env }).lockFile;
  return { dir, env, pidFile, releaseFile, stallFile, lockFile };
}

function spawnIdleProcess(): number {
  const idle = spawn(process.execPath, ["-e", "setInterval(() => {}, 60_000)"], { stdio: "ignore" });
  CHILD_PIDS.add(idle.pid!);
  return idle.pid!;
}

/** A loopback port nothing listens on, so the lock's endpoint refuses connections. */
async function closedPort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function readFirstLine(child: ChildProcessByStdio<null, Readable, null>): Promise<string> {
  let output = "";
  return await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`reclaimer printed no outcome: ${output}`)), 15_000);
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      const newline = output.indexOf("\n");
      if (newline < 0) return;
      clearTimeout(timer);
      resolve(output.slice(0, newline));
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`reclaimer exited with ${code}: ${output}`));
    });
  });
}

/** A pid that just exited: the Console a reaper outlives. */
async function deadProcessPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await new Promise((resolve) => child.once("exit", resolve));
  return child.pid!;
}

/** Alive and not a zombie this test still has to reap. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
  return state.length > 0 && !state.startsWith("Z");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readPidWhenReady(pidFile: string): Promise<number> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    try {
      const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
      if (Number.isInteger(pid) && pid > 0) return pid;
    } catch {
      // fixture가 Node에서 부팅되는 동안 기다린다.
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("controlled Console child did not publish its pid");
}

async function expectProcessGone(pid: number): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`controlled Console child ${pid} is still alive`);
}

function expectFileCanBeRenamed(filePath: string): void {
  const renamed = `${filePath}.renamed`;
  fs.renameSync(filePath, renamed);
  fs.renameSync(renamed, filePath);
}
