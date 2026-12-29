import { execFileSync, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { readConsoleUpdateProgress, writeConsoleUpdateProgress } from "../features/updates/host/update-progress.js";
import { UPDATE_WORKER_COMMIT_MS, UPDATE_WORKER_PREFLIGHT_MS } from "@fleet-console/protocol/lifecycle";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createHash, randomUUID } from "node:crypto";

import type * as http from "node:http";

import { createConsoleUpdateApplyService } from "../features/updates/host/update-apply.js";
import { createUpdatesRoutes } from "../features/updates/host/routes.js";
import { DESKTOP_RESOURCE_ROOT_MARKER, formatDesktopResourceRootMarker } from "@fleet-console/protocol/desktop";
import type { ConsoleReleaseManifest } from "@fleet-console/protocol/release";
import { downloadVerifiedConsoleTarball } from "@fleet-console/updates";

const TEMP_DIRS: string[] = [];
afterEach(() => { for (const dir of TEMP_DIRS.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

describe("console update apply worker", () => {

  it("rejects worker spawn before writing the worker when no current global manager matches", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-update-preflight-"));
    TEMP_DIRS.push(root);
    const writes: string[] = [];
    const service = createConsoleUpdateApplyService({
      preflightInstall: () => {
        throw new Error("no supported global package manager found");
      },
      tmpDir: "/tmp",
      writeFile: (filePath) => {
        writes.push(filePath);
      },
      spawnWorker: () => {
        throw new Error("must not spawn");
      },
    });

    await expect(service.start({
      currentEndpoint: "http://127.0.0.1:4000/",
      currentLockToken: "token",
      currentLockStartedAt: Date.now(),
      currentPackageRoot: root,
      currentPid: 111,
      dataDir: root,
      fromVersion: "1.2.2",
      lockFile: "/tmp/console.lock",
      release: createRelease("1.2.3", Buffer.from("tarball")),
    })).rejects.toMatchObject({ progress: { state: "failed", reason: "preflight-failed", failureStage: "preflight" } });

    expect(writes).toEqual([]);
  });

  it.each(["", "node_modules/@dotobokuri/fleet-console"])("protects the managed console/latest/%s tree before global detection", async (suffix) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-update-managed-"));
    TEMP_DIRS.push(root);
    const latest = path.join(root, "console", "latest", suffix);
    fs.mkdirSync(latest, { recursive: true });
    fs.writeFileSync(path.join(latest, DESKTOP_RESOURCE_ROOT_MARKER), formatDesktopResourceRootMarker());
    const preflightInstall = vi.fn(() => createPackageManagerSpec());
    const writeFile = vi.fn();
    const service = createConsoleUpdateApplyService({ preflightInstall, writeFile, spawnWorker: () => { throw new Error("must not spawn"); } });

    await expect(service.start({ currentEndpoint: "http://127.0.0.1:4000/", currentLockToken: "token", currentLockStartedAt: Date.now(), currentPackageRoot: latest, currentPid: 111, dataDir: root, fromVersion: "1.2.2", lockFile: path.join(root, "console.lock"), release: createRelease("1.2.3", Buffer.from("tarball")) })).rejects.toThrow("managed_runtime_update_requires_relaunch");
    expect(preflightInstall).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("refuses a release tarball whose bytes do not match the manifest before stopping Console", async () => {
    const fleetDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-update-integrity-"));
    TEMP_DIRS.push(fleetDataDir);
    const release = createRelease("1.2.3", Buffer.from("the published tarball"));
    const tampered = Buffer.from("a different tarball!!");
    const requested: string[] = [];
    const writeFile = vi.fn();
    const spawnWorker = vi.fn(() => { throw new Error("must not spawn"); });
    const service = createConsoleUpdateApplyService({
      fleetDataDir,
      preflightInstall: () => createPackageManagerSpec(),
      downloadTarball: (manifest, releasesDir) => downloadVerifiedConsoleTarball(manifest, {
        releasesDir,
        fetch: async (url) => {
          requested.push(url);
          return new Response(tampered, { status: 200 });
        },
      }),
      writeFile,
      spawnWorker,
    });

    await expect(service.start({ currentEndpoint: "http://127.0.0.1:4000/", currentLockToken: "token", currentLockStartedAt: Date.now(), currentPackageRoot: fleetDataDir, currentPid: 111, dataDir: fleetDataDir, fromVersion: "1.2.2", lockFile: path.join(fleetDataDir, "console.lock"), release })).rejects.toThrow("checksum_mismatch");

    expect(requested).toEqual(["https://github.com/sbluemin/fleet-harness/releases/download/v1.2.3/fleet-console-1.2.3.tgz"]);
    // 검증에 실패한 바이트는 설치 후보로 남지 않고, Console을 멈출 worker도 만들어지지 않는다.
    expect(fs.readdirSync(path.join(fleetDataDir, "console-releases"))).toEqual([]);
    expect(writeFile).not.toHaveBeenCalled();
    expect(spawnWorker).not.toHaveBeenCalled();
  });

  it("never signals a live pid that did not prove it is the Console being updated", async () => {
    // The Console exited and the OS handed its pid to an unrelated program. That program is alive, the Console
    // endpoint refuses, the lock is gone, and the worker is not that pid's child: nothing proves identity.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-update-containment-"));
    TEMP_DIRS.push(root);
    const signalLog = path.join(root, "unrelated-signals.log");
    const unrelated = spawn(process.execPath, ["-e", `process.on("SIGTERM", () => require("fs").appendFileSync(${JSON.stringify(signalLog)}, "SIGTERM\\n")); setInterval(() => {}, 1 << 30);`], { stdio: "ignore" });
    const daemonPidFile = path.join(root, "new-console.pid");
    let workerExit: Promise<void> | undefined;
    try {
      const globalRoot = path.join(root, "global");
      const packageRoot = path.join(globalRoot, "@dotobokuri", "fleet-console");
      fs.mkdirSync(packageRoot, { recursive: true });
      const prefixDir = path.join(root, "prefix");
      fs.mkdirSync(path.join(prefixDir, "bin"), { recursive: true });
      const packageManager = path.join(root, "package-manager.mjs");
      fs.writeFileSync(packageManager, `if (process.argv[2] === "root") console.log(${JSON.stringify(globalRoot)}); else if (process.argv[2] === "prefix") console.log(${JSON.stringify(prefixDir)});`);
      const dataDir = path.join(root, "console");
      const lockFile = path.join(dataDir, "console.lock");
      // The next Console: takes the lock and answers health with the target version, like `serve` does.
      const nextConsole = path.join(root, "next-console.mjs");
      fs.writeFileSync(nextConsole, [
        `import fs from "node:fs"; import http from "node:http";`,
        `fs.writeFileSync(${JSON.stringify(daemonPidFile)}, String(process.pid));`,
        `const server = http.createServer((req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ pid: process.pid, version: "1.2.3" })); });`,
        `server.listen(0, "127.0.0.1", () => { const port = server.address().port; fs.writeFileSync(${JSON.stringify(lockFile)}, JSON.stringify({ pid: process.pid, host: "127.0.0.1", port, endpoint: \`http://127.0.0.1:\${port}/\`, startedAt: Date.now(), token: "next", version: "1.2.3" }), { mode: 0o600 }); });`,
      ].join("\n"));
      const service = createConsoleUpdateApplyService({
        env: { PATH: process.env.PATH, TMPDIR: root, FLEET_CONSOLE_NO_SYSTEM_CA: "1" },
        fleetDataDir: root,
        tmpDir: root,
        preflightInstall: () => ({ bin: process.execPath, command: "npm", globalRoot, prefixArgs: [packageManager] }),
        downloadTarball: async () => ({ ok: true, tarballPath: path.join(root, "fleet-console-1.2.3.tgz") }),
        spawnWorker: (file, args, options) => {
          const worker = spawn(file, args, options);
          if (worker.pid !== undefined) workerExit = new Promise<void>((resolve) => worker.once("exit", () => resolve()));
          return worker;
        },
        serverModulePath: nextConsole,
        // The built lifecycle runtime, as an installed Console ships it beside its bundle.
        workerRuntimePath: fileURLToPath(new URL("../dist/lifecycle-worker-runtime.mjs", import.meta.url)),
      });

      const identity = { serverId: randomUUID(), operationId: randomUUID(), generation: randomUUID() };
      const prepared = await service.start({
        identity, currentEndpoint: `http://127.0.0.1:${await closedLoopbackPort()}/`,
        currentLockToken: "the-exited-console",
        // The exited Console wrote its lock well before the unrelated program took its pid.
        currentLockStartedAt: Date.now() - 60_000,
        currentPackageRoot: packageRoot,
        currentPid: unrelated.pid!,
        dataDir,
        fromVersion: "1.2.2",
        lockFile,
        release: createRelease("1.2.3", Buffer.from("tarball")),
      });

      await prepared.commit();
      const progressFile = path.join(dataDir, "update-progress.json");
      await vi.waitFor(() => {
        expect(JSON.parse(fs.readFileSync(progressFile, "utf8"))).toMatchObject({ ...identity, phase: "completed" });
      }, { timeout: 20_000, interval: 100 });
      expect(unrelated.exitCode).toBeNull();
      expect(unrelated.signalCode).toBeNull();
      expect(fs.existsSync(signalLog)).toBe(false);
    } finally {
      // The worker publishes completed before its final status and log writes. Let it finish before afterEach removes the directory.
      unrelated.kill("SIGKILL");
      try { process.kill(Number(fs.readFileSync(daemonPidFile, "utf8")), "SIGKILL"); } catch { /* never started */ }
      await workerExit;
    }
  }, 30_000);

  // host의 검사가 통과한 뒤 실제 worker에서만 실패하는 public apply 경계다.
  it("keeps the production worker preflight budget at 15s", () => {
    expect(UPDATE_WORKER_PREFLIGHT_MS).toBe(15_000);
  });

  it.each(["failure", "hung"] as const)("keeps the Console serving when worker preflight is %s", async (mode) => {
    const startedAt = Date.now();
    const fixture = workerFixture(mode);
    const stop = vi.fn(async () => undefined);
    const routes = applyRoutes(fixture, stop);
    const response = new EventEmitter() as http.ServerResponse & { result: { status: number; body: any } };
    await routes.handleUpdateApply({ method: "POST", headers: {} } as http.IncomingMessage, response);
    expect(response.result.status).toBe(503);
    const progress = response.result.body.progress;
    expect(progress).toMatchObject({ state: "failed", phase: "failed", reason: mode === "hung" ? "preflight-timeout" : "preflight-failed", failureStage: "preflight", fromVersion: "1.2.2", targetVersion: "1.2.3" });
    expect(progress.startedAt).toBeTruthy();
    expect(progress.description).toBeTruthy();
    expect(JSON.stringify(progress)).not.toContain(fixture.root);
    expect(readConsoleUpdateProgress(fixture.root)).toMatchObject(progress);
    expect(stop).not.toHaveBeenCalled();
    expect(fs.readFileSync(fixture.calls, "utf8").trim().split("\n")).toEqual(["root", "root"]);
    expect(fs.existsSync(fixture.serveMarker)).toBe(false);
    // 거절한 실행은 자리를 비우며, 다음 실행의 식별자는 지난 결과 확인과 충돌하지 않는다.
    if (mode === "failure") {
      await routes.handleUpdateApply({ method: "POST", headers: {} } as http.IncomingMessage, response);
      expect(response.result.status).toBe(503);
      expect(response.result.body.progress.startedAt).not.toBe(progress.startedAt);
    }
    if (mode === "hung") expect(Date.now() - startedAt).toBeLessThan(8_000);
  }, UPDATE_WORKER_PREFLIGHT_MS + 10_000);

  // root는 쓸 수 있지만 전역 bin만 막힌 경우: 같은 preflight-failed로 거절하고 Console을 정지하지 않는다.
  // lib/node_modules 거절과 메커니즘이 다른 별개의 방어다.
  it("keeps the Console serving when the global bin directory is not writable", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-update-bin-"));
    TEMP_DIRS.push(root);
    const globalRoot = path.join(root, "global");
    const packageRoot = path.join(globalRoot, "@dotobokuri", "fleet-console");
    fs.mkdirSync(packageRoot, { recursive: true });
    // bin 해결이 파일 아래를 가리키게 한다: ENOTDIR라서 root 권한과 무관하게 W_OK가 실패한다.
    const prefixFile = path.join(root, "prefix-file");
    fs.writeFileSync(prefixFile, "not a directory");
    const calls = path.join(root, "calls");
    const manager = path.join(root, "npm.mjs");
    fs.writeFileSync(manager, `import fs from "node:fs";
const calls = ${JSON.stringify(calls)};
fs.appendFileSync(calls, process.argv[2] + "\\n");
if (process.argv[2] === "root") console.log(${JSON.stringify(globalRoot)});
else if (process.argv[2] === "prefix") console.log(${JSON.stringify(prefixFile)});
else process.exitCode = 1;
`);
    const serveMarker = path.join(root, "serve-called");
    fs.writeFileSync(path.join(root, "serve.mjs"), `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(serveMarker)}, "unexpected");`);
    const service = createConsoleUpdateApplyService({
      env: { PATH: process.env.PATH, TMPDIR: root, FLEET_CONSOLE_NO_SYSTEM_CA: "1" },
      fleetDataDir: root, tmpDir: root,
      preflightInstall: () => {
        execFileSync(process.execPath, [manager, "root", "-g"]);
        return { bin: process.execPath, command: "npm", globalRoot, prefixArgs: [manager] };
      },
      downloadTarball: async () => ({ ok: true, tarballPath: path.join(root, "release.tgz") }),
      serverModulePath: path.join(root, "serve.mjs"),
      workerRuntimePath: fileURLToPath(new URL("../dist/lifecycle-worker-runtime.mjs", import.meta.url)),
    });
    const request = {
      currentEndpoint: "http://127.0.0.1:1/", currentLockToken: "fixture", currentLockStartedAt: Date.now(),
      currentPackageRoot: packageRoot, currentPid: process.pid, dataDir: root, fromVersion: "1.2.2",
      lockFile: path.join(root, "console.lock"), release: createRelease("1.2.3", Buffer.from("fixture")),
    };
    const fixture = { root, calls, serveMarker, service, request };
    const stop = vi.fn(async () => undefined);
    const routes = applyRoutes(fixture, stop);
    const response = new EventEmitter() as http.ServerResponse & { result: { status: number; body: any } };
    await routes.handleUpdateApply({ method: "POST", headers: {} } as http.IncomingMessage, response);
    expect(response.result.status).toBe(503);
    const progress = response.result.body.progress;
    expect(progress).toMatchObject({ state: "failed", phase: "failed", reason: "preflight-failed", failureStage: "preflight", fromVersion: "1.2.2", targetVersion: "1.2.3" });
    expect(progress.description).toBeTruthy();
    expect(JSON.stringify(progress)).not.toContain(root);
    expect(readConsoleUpdateProgress(root)).toMatchObject(progress);
    expect(stop).not.toHaveBeenCalled();
    expect(fs.readFileSync(calls, "utf8").trim().split("\n")).toEqual(["root", "root", "prefix"]);
    expect(fs.existsSync(serveMarker)).toBe(false);
  }, UPDATE_WORKER_PREFLIGHT_MS + 10_000);

  it("retires an uncommitted ready worker without signalling, installing, or recovering", async () => {
    const fixture = workerFixture("ready");
    const prepared = await fixture.service.start(fixture.request);
    await prepared.cancelled;
    await expect(prepared.commit()).rejects.toThrow();
    expect(readConsoleUpdateProgress(fixture.root)).toMatchObject({ state: "failed", reason: "handoff-aborted", failureStage: "handoff" });
    expect(fs.readFileSync(fixture.calls, "utf8").trim().split("\n")).toEqual(["root", "root", "prefix"]);
    expect(fs.existsSync(fixture.serveMarker)).toBe(false);
  }, UPDATE_WORKER_COMMIT_MS + 10_000);

  it("aborts a prepared worker when the accepted response closes before finish", async () => {
    const fixture = workerFixture("ready");
    const stop = vi.fn(async () => undefined);
    const routes = applyRoutes(fixture, stop, true);
    const response = new EventEmitter() as http.ServerResponse;
    await routes.handleUpdateApply({ method: "POST", headers: {} } as http.IncomingMessage, response);
    expect(stop).not.toHaveBeenCalled();
    expect(readConsoleUpdateProgress(fixture.root)).toMatchObject({ state: "failed", reason: "handoff-aborted" });
    expect(fs.readFileSync(fixture.calls, "utf8").trim().split("\n")).toEqual(["root", "root", "prefix"]);
  });

  it("requires a live claim and preserves one stop permit through duplicates and a new boot", async () => {
    const fixture = workerFixture("ready");
    const stop = vi.fn(async () => undefined);
    let clock = 0;
    const serverId = randomUUID();
    const runtime = (version: string) => applyRoutes(fixture, stop, false, { version, serverId: () => serverId,
      now: () => clock, installation: { protected: true, verified: true, role: "wsl", homeSource: false } });
    const unsupported = applyRoutes(fixture, stop, false, { serverId: () => serverId,
      installation: { protected: true, verified: true, role: "home", homeSource: false } });
    const old = unsupported.getCoordinator();
    expect(old.policy({ updateAvailable: true }, false)).toMatchObject({ shellUpdateRequired: true, updatePolicy: { block: "shell_update_required" } });
    expect(old.register("wsl", randomUUID())).toBeNull();
    expect(old.reserve({})).toEqual({ error: "shell_update_required" });
    unsupported.dispose();
    const routes = runtime("1.2.2");
    const target = routes.getCoordinator();
    const request = { method: "POST", headers: {} } as http.IncomingMessage;
    const response = () => new EventEmitter() as http.ServerResponse & { result: { status: number; body: any } };
    const apply = async (res = response()) => { await routes.handleUpdateApply(request, res); return res.result; };
    expect(await apply()).toMatchObject({ status: 503, body: { error: "manager_unavailable" } });
    const instance = randomUUID();
    const lease = target.register("wsl", instance)!;
    const { generation, leaseId } = lease;
    let operationId = "";
    target.subscribe(leaseId, { send: (_, event) => { if (event) operationId = event.operationId; }, close: () => {} });
    const pending = apply();
    await vi.waitFor(() => expect(operationId).not.toBe(""));
    const expired = { operationId, generation, leaseId, claimId: randomUUID() };
    clock += 15_001;
    expect(target.claim(expired)).toBeNull();
    expect(await pending).toMatchObject({ status: 503, body: { error: "manager_timeout" } });
    const abandoned = response();
    const interrupted = apply(abandoned);
    await vi.waitFor(() => expect(operationId).not.toBe(expired.operationId));
    const aborted = operationId;
    abandoned.emit("close");
    await interrupted;
    expect(target.claim({ ...expired, operationId: aborted })).toBeNull();
    expect(target.progress(aborted)).toMatchObject({ state: "failed", operation: { stop: "not-requested" } });
    const res = response();
    const first = apply(res);
    await vi.waitFor(() => expect(operationId).not.toBe(aborted));
    expect(res.result).toBeUndefined();
    expect(await apply()).toMatchObject({ status: 409, body: { error: "update_already_in_progress", operation: { operationId } } });
    const binding = { generation, leaseId, operationId, claimId: randomUUID() };
    const claim = target.claim(binding);
    expect(target.claim(binding)).toBeNull();
    expect(await first).toMatchObject({ status: 202, body: { status: "delegated", operation: { operationId } } });
    expect(await claim).toBe(true);
    expect(target.advance({ ...binding, step: "downloading", seq: 1 })).toBe(true);
    for (let i = 0; i < 7; i++) { clock += 10_000; expect(target.register("wsl", instance, leaseId)).toMatchObject({ leaseId }); }
    expect(await apply()).toMatchObject({ status: 409, body: { operation: { operationId } } });
    expect(target.advance({ ...binding, step: "stopping", seq: 2 })).toBe(true);
    expect(target.advance({ ...binding, step: "stopping", seq: 3 })).toBe(false);
    const ledger = path.join(fixture.root, "update-operation.json");
    expect(fs.readFileSync(ledger, "utf8")).not.toContain(binding.claimId);
    if (process.platform !== "win32") expect(fs.statSync(ledger).mode & 0o777).toBe(0o600);
    routes.dispose();
    // A boot at the old version leaves the attempt open, and Desktop's failure report still lands.
    const permitted = fs.readFileSync(ledger, "utf8");
    const reverted = runtime("1.2.2");
    const back = reverted.getCoordinator();
    const failing = back.register("wsl", instance)!;
    back.subscribe(failing.leaseId, { send: () => {}, close: () => {} });
    expect(back.progress(operationId)).toMatchObject({ state: "idle", operation: { step: "unconfirmed", observedVersion: "1.2.2" } });
    const unconfirmed = fs.readFileSync(ledger, "utf8");
    expect(back.result({ ...binding, leaseId: failing.leaseId, step: "failed", reason: "install_failed" })).toBe(true);
    expect(back.progress(operationId)).toMatchObject({ state: "failed" });
    reverted.dispose();
    // The target version running is the result, for a fresh attempt and for a record an earlier core left unconfirmed.
    // Desktop may have quit, so nobody reports it.
    for (const record of [unconfirmed, permitted]) {
      fs.writeFileSync(ledger, record);
      const alone = runtime("1.2.3");
      expect(alone.getCoordinator().progress(operationId)).toMatchObject({ state: "completed", operation: { observedVersion: "1.2.3", stop: "confirmed" } });
      alone.dispose();
    }
    fs.writeFileSync(ledger, permitted);
    const next = runtime("1.2.3").getCoordinator();
    const renewed = next.register("wsl", instance)!;
    next.subscribe(renewed.leaseId, { send: () => {}, close: () => {} });
    const result = { ...binding, leaseId: renewed.leaseId, step: "completed" as const };
    expect(next.result({ ...result, claimId: randomUUID() })).toBe(false);
    expect(next.result(result)).toBe(true);
    expect(next.result({ ...result, step: "failed", reason: "install_failed" })).toBe(false);
    expect(next.progress(operationId)).toMatchObject({ state: "completed", operation: { observedGeneration: renewed.generation, serverId, generation } });
    expect(next.progress(expired.operationId)).toMatchObject({ state: "failed" });
    expect(stop).not.toHaveBeenCalled();
    next.disconnect();
  });

  it("reconciles an active restarted standalone worker entry even after its progress file outcome TTL expires", () => {
    const fixture = workerFixture("ready");
    const serverId = randomUUID();
    const oldGeneration = randomUUID();
    const operationId = randomUUID();
    const startedAt = new Date(Date.now() - 8 * 60 * 60 * 1000).toISOString();
    const expiredAt = new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString();
    const runningAt = new Date().toISOString();

    fs.writeFileSync(path.join(fixture.root, "update-operation.json"), JSON.stringify({
      v: 1,
      serverId,
      records: [{
        operation: {
          operationId,
          serverId,
          executor: "worker",
          generation: oldGeneration,
          fromVersion: "1.2.2",
          targetVersion: "1.2.3",
          startedAt,
          step: "starting",
          revision: 3,
          stop: "confirmed",
        },
        offer: null,
        requests: [],
        seq: 0,
      }],
    }), { mode: 0o600 });

    // Console restarts while worker is still running (kept active at startup).
    writeConsoleUpdateProgress(fixture.root, {
      operationId,
      serverId,
      generation: oldGeneration,
      phase: "starting-daemon",
      startedAt,
      updatedAt: runningAt,
      fromVersion: "1.2.2",
      targetVersion: "1.2.3",
      workerPid: process.pid,
    });
    const nextRoutes = applyRoutes(fixture, async () => {}, false, {
      serverId: () => serverId,
      version: "1.2.3",
      updateCheck: { refresh: async () => ({ updateAvailable: true, latestVersion: "1.2.4" }), latestRelease: () => createRelease("1.2.4", Buffer.from("v124")) } as never,
    });
    const coordinator = nextRoutes.getCoordinator();
    expect(coordinator.policy({ updateAvailable: true, latestVersion: "1.2.4" }, false).updatePolicy?.block).toBe("update_already_in_progress");

    // Worker finishes, then >6 hours pass before the next status/progress read.
    writeConsoleUpdateProgress(fixture.root, {
      operationId,
      serverId,
      generation: oldGeneration,
      phase: "completed",
      startedAt,
      updatedAt: expiredAt,
      fromVersion: "1.2.2",
      targetVersion: "1.2.3",
    });

    const settledPolicy = coordinator.policy({ updateAvailable: true, latestVersion: "1.2.4" }, false).updatePolicy;
    expect(settledPolicy?.block).toBeNull();
    expect(settledPolicy?.operationId).toBeNull();
    expect(coordinator.progress(operationId)).toMatchObject({
      state: "completed",
      operation: { operationId, step: "completed", observedVersion: "1.2.3", stop: "confirmed" },
    });
    expect(coordinator.reserve({})).toMatchObject({ operation: { targetVersion: "1.2.4", executor: "worker" } });
    nextRoutes.dispose();
  });

});

function workerFixture(mode: "failure" | "hung" | "ready") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-update-barrier-"));
  TEMP_DIRS.push(root);
  const globalRoot = path.join(root, "global");
  const packageRoot = path.join(globalRoot, "@dotobokuri", "fleet-console");
  fs.mkdirSync(packageRoot, { recursive: true });
  const prefixDir = path.join(root, "prefix");
  fs.mkdirSync(path.join(prefixDir, "bin"), { recursive: true });
  const calls = path.join(root, "calls");
  const manager = path.join(root, "npm.mjs");
  fs.writeFileSync(manager, `import fs from "node:fs";
const calls = ${JSON.stringify(calls)};
const first = !fs.existsSync(calls);
fs.appendFileSync(calls, process.argv[2] + "\\n");
const mode = ${JSON.stringify(mode)};
const arg = process.argv[2];
if (arg === "root") {
  if (first || mode === "ready") console.log(${JSON.stringify(globalRoot)});
  else if (mode === "hung") setInterval(() => {}, 1000);
  else process.exitCode = 1;
} else {
  if (mode === "ready") console.log(${JSON.stringify(prefixDir)});
  else if (mode === "hung") setInterval(() => {}, 1000);
  else process.exitCode = 1;
}
`);
  const serveMarker = path.join(root, "serve-called");
  const serve = path.join(root, "serve.mjs");
  fs.writeFileSync(serve, `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(serveMarker)}, "unexpected");`);
  const service = createConsoleUpdateApplyService({
    env: { PATH: process.env.PATH, TMPDIR: root, FLEET_CONSOLE_NO_SYSTEM_CA: "1" },
    fleetDataDir: root, tmpDir: root,
    preflightInstall: () => {
      execFileSync(process.execPath, [manager, "root", "-g"]);
      return { bin: process.execPath, command: "npm", globalRoot, prefixArgs: [manager] };
    },
    downloadTarball: async () => ({ ok: true, tarballPath: path.join(root, "release.tgz") }),
    serverModulePath: serve,
    workerRuntimePath: fileURLToPath(new URL("../dist/lifecycle-worker-runtime.mjs", import.meta.url)),
    ...(mode === "hung" ? { preflightTimeoutMs: 400 } : {}),
  });
  const request = {
    currentEndpoint: "http://127.0.0.1:1/", currentLockToken: "fixture", currentLockStartedAt: Date.now(),
    currentPackageRoot: packageRoot, currentPid: process.pid, dataDir: root, fromVersion: "1.2.2",
    lockFile: path.join(root, "console.lock"), release: createRelease("1.2.3", Buffer.from("fixture")),
  };
  return { root, calls, serveMarker, service, request };
}

function applyRoutes(fixture: ReturnType<typeof workerFixture>, stop: () => Promise<void>, closeBeforeFinish = false, overrides: Partial<Parameters<typeof createUpdatesRoutes>[0]> = {}) {
  return createUpdatesRoutes({
    releaseNotes: {} as never,
    updateCheck: { refresh: async () => ({ updateAvailable: true, latestVersion: "1.2.3" }), latestRelease: () => fixture.request.release } as never,
    updateApply: fixture.service, durablePaths: { dir: fixture.root },
    release: { packageRoot: fixture.request.currentPackageRoot }, version: "1.2.2", channel: "stable",
    isExactConsoleOrigin: () => true, isLoopbackListener: () => true,
    readJsonBody: async <T,>() => ({}) as T,
    writeJson: (res, status, body) => {
      Object.assign(res, { result: { status, body } });
      res.emit(closeBeforeFinish ? "close" : "finish");
    },
    readUrl: () => new URL("http://127.0.0.1/"),
    currentRuntime: () => ({ lockHandle: { payload: { token: "fixture", startedAt: fixture.request.currentLockStartedAt } }, activeEndpoint: fixture.request.currentEndpoint, activeLockFile: fixture.request.lockFile }),
    serverId: randomUUID, installation: { protected: false, verified: true, role: null, homeSource: false },
    live: () => true, invalidate: () => {}, stopAfterAcceptedUpdateApply: stop, ...overrides,
  });
}

function createRelease(version: string, bytes: Buffer): ConsoleReleaseManifest {
  return {
    schema: 1,
    package: "@dotobokuri/fleet-console",
    version,
    tag: `v${version}`,
    tarball: { name: `fleet-console-${version}.tgz`, size: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex") },
  };
}

async function closedLoopbackPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function createPackageManagerSpec() {
  return {
    bin: "/resolved/npm.cmd",
    command: "npm" as const,
    globalRoot: "/global/root",
    prefixArgs: ["/d", "/s", "/c", "call", "/resolved/npm.cmd "],
  };
}
