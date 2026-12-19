import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { API_CONTRACT_MAJOR, API_CONTRACT_MINOR, API_CONTRACT_PATH } from "@fleet-console/protocol/api/contract";
import type { ConsoleReleaseManifest } from "@fleet-console/protocol/release";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { EntryPageSnapshot } from "../src/entry-page.js";
import { HOME_REQUIRED_API_MINOR, checkHomeConsoleContract, readHomeRunningVersion, recoverIncompatibleHomeConsole } from "../src/home-contract.js";
import { chooseWindowsStartup } from "../src/windows-startup.js";
import { createLaunchController } from "../src/launch-controller.js";
import { createConsoleInstallerDependencies, installConsole } from "../src/runtime/console-installer.js";
import { resolveRuntimePaths } from "../src/runtime/runtime-paths.js";

const openServers = new Set<http.Server>();

async function startLoopbackServer(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  openServers.add(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  await Promise.all([...openServers].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  openServers.clear();
});

const SAMPLE_RELEASE: ConsoleReleaseManifest = {
  schema: 1,
  package: "@dotobokuri/fleet-console",
  version: "1.326.0",
  tag: "v1.326.0",
  tarball: {
    name: "dotobokuri-fleet-console-1.326.0.tgz",
    sha256: "a".repeat(64),
    size: 1024,
  },
};

describe("launch controller", () => {
  it("starts only the registered Windows choice before home procurement and recovers stale or failed choices", async () => {
    const ubuntu = { key: "registered", distro: "Ubuntu" };
    const targets = async () => [ubuntu];
    const start = vi.fn(async () => "wsl-ubuntu");
    const remember = vi.fn();
    const choose = vi.fn(async () => 0);
    const deps = { remembered: null, targets, start, choose, remember, closing: () => false };
    let selected: string | null = null;
    const window = { webContents: { executeJavaScript: async () => undefined, navigationHistory: { clear: vi.fn() } }, show: vi.fn(), loadURL: vi.fn() };
    const launch = createLaunchController({
      createWindow: async () => window,
      pushEntry: async () => {},
      beforeStart: async () => { selected = await chooseWindowsStartup(deps); },
      startOrAdopt: async () => {
        expect(selected).toBe("wsl-ubuntu");
        return "http://127.0.0.1:4310/console/";
      },
      handoffOrigin: vi.fn(),
    });
    await launch.start();
    expect(remember).toHaveBeenCalledWith(ubuntu.key);
    expect(start).toHaveBeenCalledWith(ubuntu);
    choose.mockClear();
    await expect(chooseWindowsStartup({ ...deps, remembered: ubuntu.key })).resolves.toBe("wsl-ubuntu");
    expect(choose).not.toHaveBeenCalled();
    start.mockClear();
    choose.mockResolvedValueOnce(-1);
    await expect(chooseWindowsStartup({ ...deps, remembered: "removed" })).resolves.toBe("home");
    expect(choose).toHaveBeenCalledWith({ distros: ["Ubuntu"], reason: "missing" });
    expect(start).not.toHaveBeenCalled();
    start.mockRejectedValueOnce(new Error("other-owner"));
    choose.mockResolvedValueOnce(-1);
    await expect(chooseWindowsStartup({ ...deps, remembered: ubuntu.key })).resolves.toBe("home");
    expect(start).toHaveBeenCalledOnce();
    expect(choose).toHaveBeenLastCalledWith({ distros: ["Ubuntu"], reason: "failed" });
    expect(remember).toHaveBeenLastCalledWith("home");
  });

  it("shows entry before startOrAdopt and arms the exact loopback origin before handoff", async () => {
    const order: string[] = [];
    const contents = { executeJavaScript: vi.fn(async () => undefined), navigationHistory: { clear: vi.fn(() => order.push("history-cleared")) } };
    const window = { webContents: contents, show: vi.fn(() => order.push("show")), loadURL: vi.fn(async () => { order.push("handoff"); }) };
    const entry = { executeJavaScript: vi.fn(async () => undefined) };
    const controller = createLaunchController({
      createWindow: vi.fn(async () => window),
      entryContents: () => entry,
      pushEntry: vi.fn(async (target) => { expect(target).toBe(entry); order.push("entry"); }),
      startOrAdopt: vi.fn(async () => { order.push("start"); return "http://127.0.0.1:4310/console/"; }),
      handoffOrigin: vi.fn((origin) => { order.push(`origin=${origin}`); }),
      waitForScreenReady: async () => { order.push("screen-ready"); },
      settleHandoff: async (target) => { expect(target).toBe(entry); order.push("settled"); },
      onConsoleLoaded: () => { order.push("console-loaded"); },
      dismissEntry: () => { order.push("entry-dismissed"); },
    });
    await controller.start();
    expect(order).toEqual(["entry", "show", "start", "origin=http://127.0.0.1:4310", "handoff", "screen-ready", "entry", "settled", "history-cleared", "console-loaded", "entry-dismissed"]);

    // The transition needs no renderer geometry, including when the Console has no logo.
    expect(contents.executeJavaScript).not.toHaveBeenCalled();

    // Failed navigation must also remove the cover without announcing a successful handoff.
    order.length = 0;
    window.loadURL.mockImplementationOnce(async () => { order.push("handoff"); throw new Error("console_load_failed"); });
    await expect(controller.start()).rejects.toThrow("console_load_failed");
    expect(order).toEqual(["entry", "show", "start", "origin=http://127.0.0.1:4310", "handoff", "entry-dismissed"]);
  });

  it("clears the bootstrap entry from back history only after the Console handoff succeeds", async () => {
    const order: string[] = [];
    const history = ["file:///desktop/entry/index.html"];
    const contents = {
      executeJavaScript: vi.fn(async () => undefined),
      navigationHistory: { clear: vi.fn(() => {
        order.push("history-cleared");
        history.splice(0, history.length, "http://127.0.0.1:4310/console/");
      }) },
    };
    const window = {
      webContents: contents,
      show: vi.fn(),
      loadURL: vi.fn(async (url: string) => {
        order.push("handoff");
        history.push(url);
      }),
    };
    const controller = createLaunchController({
      createWindow: vi.fn(async () => window),
      pushEntry: vi.fn(async () => undefined),
      startOrAdopt: vi.fn(async () => "http://127.0.0.1:4310/console/"),
      handoffOrigin: vi.fn(),
      onConsoleLoaded: () => order.push("console-loaded"),
    });

    await controller.start();

    expect(order).toEqual(["handoff", "history-cleared", "console-loaded"]);
    expect(contents.navigationHistory.clear).toHaveBeenCalledOnce();
    expect(history).toEqual(["http://127.0.0.1:4310/console/"]);
  });

  it("does not mislabel supervisor ownership failures as first-run procurement failures", async () => {
    const pushEntry = vi.fn(async () => undefined);
    const onFirstRunFailure = vi.fn(async () => true);
    const window = { webContents: { executeJavaScript: vi.fn(async () => undefined), navigationHistory: { clear: vi.fn() } }, show: vi.fn(), loadURL: vi.fn(async () => undefined) };
    const controller = createLaunchController({ createWindow: vi.fn(async () => window), pushEntry, startOrAdopt: vi.fn(async () => { throw new Error("cli_daemon_requires_confirmation"); }), handoffOrigin: vi.fn(), onFirstRunFailure });
    await expect(controller.start()).rejects.toThrow("cli_daemon_requires_confirmation");
    expect(onFirstRunFailure).not.toHaveBeenCalled();
    expect(pushEntry).toHaveBeenCalledTimes(1);
  });

  it("does not push or hand off a window destroyed while procurement was pending", async () => {
    let destroyed = false;
    const pushEntry = vi.fn(async () => undefined);
    const window = { isDestroyed: () => destroyed, webContents: { executeJavaScript: vi.fn(async () => undefined), navigationHistory: { clear: vi.fn() } }, show: vi.fn(), loadURL: vi.fn(async () => { throw new Error("destroyed window"); }) };
    const controller = createLaunchController({
      createWindow: vi.fn(async () => window),
      pushEntry,
      startOrAdopt: vi.fn(async () => { destroyed = true; return "http://127.0.0.1:4310/console/"; }),
      handoffOrigin: vi.fn(),
    });
    await expect(controller.start()).resolves.toBe(window);
    expect(pushEntry).toHaveBeenCalledOnce();
    expect(window.loadURL).not.toHaveBeenCalled();
  });

  it("proceeds immediately with zero recovery wait when home Console satisfies the API contract", async () => {
    let contractMode: "compatible" | "legacy" | "missing" | "old-major" | "old-minor" | "newer-major" = "compatible";
    const origin = await startLoopbackServer((req, res) => {
      if (req.url === API_CONTRACT_PATH) {
        if (contractMode === "missing") {
          res.writeHead(404).end();
          return;
        }
        const contract = contractMode === "old-major"
          ? { major: API_CONTRACT_MAJOR - 1, minor: 99 }
          : contractMode === "old-minor"
            ? { major: API_CONTRACT_MAJOR, minor: HOME_REQUIRED_API_MINOR - 1 }
            : contractMode === "newer-major"
              ? { major: API_CONTRACT_MAJOR + 1, minor: 0 }
              : { major: API_CONTRACT_MAJOR, minor: contractMode === "legacy" ? 1 : API_CONTRACT_MINOR };
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          contract,
          server: { id: "srv-home", version: "1.326.0" },
          capabilities: [],
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const recoverHomeConsole = vi.fn(async () => null);
    const waitForUpdateRetry = vi.fn(async () => false);
    const handoffOrigin = vi.fn();
    const contents = { executeJavaScript: vi.fn(async () => undefined), navigationHistory: { clear: vi.fn() } };
    const window = { webContents: contents, show: vi.fn(), loadURL: vi.fn(async () => undefined) };
    const controller = createLaunchController({
      createWindow: vi.fn(async () => window),
      pushEntry: vi.fn(async () => undefined),
      startOrAdopt: vi.fn(async () => `${origin}/console/`),
      checkHomeContract: (targetOrigin) => checkHomeConsoleContract(targetOrigin),
      recoverHomeConsole,
      waitForUpdateRetry,
      handoffOrigin,
      settleHandoff: async () => undefined,
    });

    await controller.start();
    expect(handoffOrigin).toHaveBeenCalledWith(origin);
    expect(window.loadURL).toHaveBeenCalledOnce();
    expect(recoverHomeConsole).not.toHaveBeenCalled();
    expect(waitForUpdateRetry).not.toHaveBeenCalled();

    // Direct response-based contract verdicts (same judgeApiContract rules as screen).
    contractMode = "legacy";
    await expect(checkHomeConsoleContract(origin)).resolves.toBe("compatible");
    contractMode = "missing";
    await expect(checkHomeConsoleContract(origin)).resolves.toBe("update-server");
    contractMode = "old-major";
    await expect(checkHomeConsoleContract(origin)).resolves.toBe("update-server");
    contractMode = "old-minor";
    await expect(checkHomeConsoleContract(origin)).resolves.toBe("update-server");
    contractMode = "newer-major";
    await expect(checkHomeConsoleContract(origin)).resolves.toBe("update-screen");
  });

  it("downloads, installs, restarts, and connects automatically when home Console lacks the contract and a newer release exists", async () => {
    const oldOrigin = await startLoopbackServer((_req, res) => { res.writeHead(404).end(); });
    const newOrigin = await startLoopbackServer((req, res) => {
      if (req.url === API_CONTRACT_PATH) {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
          server: { id: "srv-new", version: SAMPLE_RELEASE.version },
          capabilities: [],
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const order: string[] = [];
    let installedVersion = "1.325.0";
    let cleanedUp = false;
    const handoffOrigin = vi.fn((origin: string) => { order.push(`handoff:${origin}`); });
    const waitForUpdateRetry = vi.fn(async () => false);
    const contents = { executeJavaScript: vi.fn(async () => undefined), navigationHistory: { clear: vi.fn() } };
    const window = { webContents: contents, show: vi.fn(), loadURL: vi.fn(async (url: string) => { order.push(`loadURL:${url}`); }) };

    const controller = createLaunchController({
      createWindow: vi.fn(async () => window),
      screenUrl: "fleet-desktop://app/index.html",
      pushEntry: vi.fn(async () => undefined),
      startOrAdopt: vi.fn(async () => { order.push("startOrAdopt"); return `${oldOrigin}/console/`; }),
      checkHomeContract: (targetOrigin) => checkHomeConsoleContract(targetOrigin),
      recoverHomeConsole: ({ push }) => recoverIncompatibleHomeConsole({
        installedVersion: () => installedVersion,
        checkRelease: async (current) => { order.push(`checkRelease:${current}`); return { release: SAMPLE_RELEASE }; },
        downloadTarball: async (release) => {
          order.push(`download:${release.version}`);
          return {
            path: "/tmp/verified.tgz",
            cleanup: async () => { cleanedUp = true; },
          };
        },
        stopSidecar: async () => { order.push("stopSidecar"); },
        installRelease: async (release, tarballPath) => {
          order.push(`install:${release.version}:${tarballPath}`);
          installedVersion = release.version;
        },
        startSidecar: async () => { order.push("startSidecar"); return `${newOrigin}/console/`; },
        onProgress: (state, detail, progress) => push(state, detail, progress),
      }),
      waitForUpdateRetry,
      handoffOrigin,
      settleHandoff: async () => undefined,
    });

    await controller.start();

    expect(order).toEqual([
      "startOrAdopt",
      "checkRelease:1.325.0",
      `download:${SAMPLE_RELEASE.version}`,
      "stopSidecar",
      `install:${SAMPLE_RELEASE.version}:/tmp/verified.tgz`,
      "startSidecar",
      `handoff:${newOrigin}`,
      "loadURL:fleet-desktop://app/index.html",
    ]);
    expect(cleanedUp).toBe(true);
    expect(waitForUpdateRetry).not.toHaveBeenCalled();

    // Adopted pre-upgrade process behind an already-installed disk version restarts without a download.
    const adoptedOldOrigin = await startLoopbackServer((req, res) => {
      if (req.url === "/api/v1/status") {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ version: "1.325.0" }));
        return;
      }
      res.writeHead(404).end();
    });
    const restartOrder: string[] = [];
    const restarted = await recoverIncompatibleHomeConsole({
      installedVersion: () => "1.326.0",
      runningVersion: () => readHomeRunningVersion(adoptedOldOrigin),
      checkRelease: async () => ({ release: null }),
      downloadTarball: async () => { throw new Error("unexpected_download"); },
      stopSidecar: async () => { restartOrder.push("stop"); },
      installRelease: async () => { throw new Error("unexpected_install"); },
      startSidecar: async () => { restartOrder.push("start"); return `${newOrigin}/console/`; },
    });
    expect(restarted).toBe(`${newOrigin}/console/`);
    expect(restartOrder).toEqual(["stop", "start"]);
  });

  it("holds on the entry recovery screen when update fails and recovers when the person clicks Retry", async () => {
    const oldOrigin = await startLoopbackServer((_req, res) => { res.writeHead(404).end(); });
    const newOrigin = await startLoopbackServer((req, res) => {
      if (req.url === API_CONTRACT_PATH) {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
          server: { id: "srv-new", version: SAMPLE_RELEASE.version },
          capabilities: [],
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const snapshots: EntryPageSnapshot[] = [];
    let releaseAttempt = 0;
    let retryClicks = 0;
    const handoffOrigin = vi.fn();
    const contents = { executeJavaScript: vi.fn(async () => undefined), navigationHistory: { clear: vi.fn() } };
    const window = { webContents: contents, show: vi.fn(), loadURL: vi.fn(async () => undefined) };

    const controller = createLaunchController({
      createWindow: vi.fn(async () => window),
      screenUrl: "fleet-desktop://app/index.html",
      lang: "ko",
      pushEntry: vi.fn(async (_target, snapshot) => { snapshots.push(snapshot); }),
      startOrAdopt: vi.fn(async () => `${oldOrigin}/console/`),
      checkHomeContract: (targetOrigin) => checkHomeConsoleContract(targetOrigin),
      recoverHomeConsole: ({ push }) => recoverIncompatibleHomeConsole({
        installedVersion: () => "1.325.0",
        checkRelease: async () => {
          releaseAttempt += 1;
          return releaseAttempt === 1 ? { release: null, unavailable: true } : { release: SAMPLE_RELEASE };
        },
        downloadTarball: async () => ({ path: "/tmp/retry.tgz", cleanup: async () => undefined }),
        stopSidecar: async () => undefined,
        installRelease: async () => undefined,
        startSidecar: async () => `${newOrigin}/console/`,
        onProgress: (state, detail, progress) => push(state, detail, progress),
      }),
      waitForUpdateRetry: vi.fn(async () => {
        retryClicks += 1;
        // Screen must not have been loaded while blocked on incompatible home Console.
        expect(handoffOrigin).not.toHaveBeenCalled();
        expect(window.loadURL).not.toHaveBeenCalled();
        return true;
      }),
      handoffOrigin,
      settleHandoff: async () => undefined,
    });

    await controller.start();

    expect(retryClicks).toBe(1);
    expect(releaseAttempt).toBe(2);
    const updateRequiredSnapshot = snapshots.find((s) => s.actionLabel !== undefined);
    expect(updateRequiredSnapshot).toMatchObject({
      tone: "failed",
      title: "이 컴퓨터의 Fleet Console 업데이트가 필요합니다",
      actionLabel: "다시 시도",
    });
    expect(handoffOrigin).toHaveBeenCalledOnce();
    expect(handoffOrigin).toHaveBeenCalledWith(newOrigin);
    expect(window.loadURL).toHaveBeenCalledOnce();

    // English copy & window close during recovery screen (never loads screen).
    const enSnapshots: EntryPageSnapshot[] = [];
    const enHandoff = vi.fn();
    const enWindow = { webContents: { executeJavaScript: vi.fn(async () => undefined), navigationHistory: { clear: vi.fn() } }, show: vi.fn(), loadURL: vi.fn(async () => undefined) };
    const enController = createLaunchController({
      createWindow: vi.fn(async () => enWindow),
      lang: "en",
      pushEntry: vi.fn(async (_target, snapshot) => { enSnapshots.push(snapshot); }),
      startOrAdopt: vi.fn(async () => `${oldOrigin}/console/`),
      checkHomeContract: (targetOrigin) => checkHomeConsoleContract(targetOrigin),
      recoverHomeConsole: async () => null,
      waitForUpdateRetry: async () => false,
      handoffOrigin: enHandoff,
    });
    await enController.start();
    expect(enSnapshots.find((s) => s.actionLabel !== undefined)).toMatchObject({
      tone: "failed",
      title: "Fleet Console on this computer needs an update",
      actionLabel: "Try again",
    });
    expect(enHandoff).not.toHaveBeenCalled();
    expect(enWindow.loadURL).not.toHaveBeenCalled();
  });

  it("rolls back the previous installation when install fails after stopping sidecar and recovers on Retry", async () => {
    const oldOrigin = await startLoopbackServer((_req, res) => { res.writeHead(404).end(); });
    const newOrigin = await startLoopbackServer((req, res) => {
      if (req.url === API_CONTRACT_PATH) {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
          server: { id: "srv-new", version: SAMPLE_RELEASE.version },
          capabilities: [],
        }));
        return;
      }
      res.writeHead(404).end();
    });

    const tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "fleet-hc-rollback-"));
    try {
      const runtimePaths = resolveRuntimePaths(tempRoot);
      const readLatestVersion = (): string | null => {
        try {
          const pkg = JSON.parse(fs.readFileSync(path.join(runtimePaths.latest, "package.json"), "utf8")) as { version?: unknown };
          return typeof pkg.version === "string" ? pkg.version : null;
        } catch {
          return null;
        }
      };

      // Seed existing pre-contract installation on disk.
      await fs.promises.mkdir(path.join(runtimePaths.latest, "dist"), { recursive: true });
      await fs.promises.writeFile(
        path.join(runtimePaths.latest, "package.json"),
        JSON.stringify({ name: "@dotobokuri/fleet-console", version: "1.325.0", engines: { node: ">=22.12.0" } }),
      );
      await fs.promises.writeFile(path.join(runtimePaths.latest, "dist", "cli.mjs"), "old-1.325.0");

      let sidecarStopped = false;
      let installAttempt = 0;
      let promotionFailed = false;
      let retryClicks = 0;
      let downloadCleanups = 0;
      const checkedVersions: string[] = [];
      const handoffOrigin = vi.fn();
      const window = {
        webContents: { executeJavaScript: vi.fn(async () => undefined), navigationHistory: { clear: vi.fn() } },
        show: vi.fn(),
        loadURL: vi.fn(async () => undefined),
      };

      const controller = createLaunchController({
        createWindow: vi.fn(async () => window),
        screenUrl: "fleet-desktop://app/index.html",
        pushEntry: vi.fn(async () => undefined),
        startOrAdopt: vi.fn(async () => `${oldOrigin}/console/`),
        checkHomeContract: (targetOrigin) => checkHomeConsoleContract(targetOrigin),
        recoverHomeConsole: ({ push }) => recoverIncompatibleHomeConsole({
          installedVersion: readLatestVersion,
          checkRelease: async (current) => {
            checkedVersions.push(current);
            return { release: SAMPLE_RELEASE };
          },
          downloadTarball: async () => ({
            path: path.join(tempRoot, "verified.tgz"),
            cleanup: async () => { downloadCleanups += 1; },
          }),
          stopSidecar: async () => { sidecarStopped = true; },
          installRelease: async (release, tarballPath) => {
            installAttempt += 1;
            const currentAttempt = installAttempt;
            const baseDeps = createConsoleInstallerDependencies();
            await installConsole({
              paths: runtimePaths,
              nodeRoot: runtimePaths.node,
              packageName: "@dotobokuri/fleet-console",
              release,
              nodeRuntimeVersion: "22.23.1",
              platform: "darwin",
              dependencies: {
                ...baseDeps,
                downloadTarball: async () => tarballPath,
                run: async (_cmd, args) => {
                  const prefix = args[args.indexOf("--prefix") + 1]!;
                  const pkgDir = path.join(prefix, "node_modules", "@dotobokuri", "fleet-console");
                  await fs.promises.mkdir(path.join(pkgDir, "dist"), { recursive: true });
                  await fs.promises.mkdir(path.join(prefix, "node_modules", "ws"), { recursive: true });
                  await fs.promises.writeFile(
                    path.join(pkgDir, "package.json"),
                    JSON.stringify({ name: "@dotobokuri/fleet-console", version: release.version, engines: { node: ">=22.12.0" } }),
                  );
                  await fs.promises.writeFile(path.join(pkgDir, "dist", "cli.mjs"), `new-${release.version}`);
                  await fs.promises.writeFile(path.join(pkgDir, "dist", "desktop-protocol.mjs"), "");
                },
                fileSystem: {
                  ...baseDeps.fileSystem,
                  rename: async (from, to) => {
                    // Fail right during promotion (after stopSidecar and after latest moved to latest.rollback).
                    if (currentAttempt === 1 && to === runtimePaths.latest && path.basename(from).startsWith(".staging-")) {
                      promotionFailed = true;
                      throw new Error("simulated_promotion_failure");
                    }
                    await baseDeps.fileSystem.rename(from, to);
                  },
                },
              },
            });
          },
          startSidecar: async () => `${newOrigin}/console/`,
          onProgress: (state, detail, progress) => push(state, detail, progress),
        }),
        waitForUpdateRetry: vi.fn(async () => {
          retryClicks += 1;
          expect(sidecarStopped).toBe(true);
          expect(promotionFailed).toBe(true);
          expect(handoffOrigin).not.toHaveBeenCalled();
          expect(window.loadURL).not.toHaveBeenCalled();
          // Previous installation must be restored via rollback on disk and temp download cleaned up.
          expect(readLatestVersion()).toBe("1.325.0");
          expect(fs.readFileSync(path.join(runtimePaths.latest, "dist", "cli.mjs"), "utf8")).toBe("old-1.325.0");
          expect(fs.existsSync(`${runtimePaths.latest}.rollback`)).toBe(false);
          expect(downloadCleanups).toBe(1);
          return true;
        }),
        handoffOrigin,
        settleHandoff: async () => undefined,
      });

      await controller.start();

      expect(installAttempt).toBe(2);
      expect(retryClicks).toBe(1);
      expect(downloadCleanups).toBe(2);
      expect(checkedVersions).toEqual(["1.325.0", "1.325.0"]);
      expect(readLatestVersion()).toBe(SAMPLE_RELEASE.version);
      expect(fs.readFileSync(path.join(runtimePaths.latest, "dist", "cli.mjs"), "utf8")).toBe(`new-${SAMPLE_RELEASE.version}`);
      expect(fs.existsSync(`${runtimePaths.latest}.rollback`)).toBe(false);
      expect(handoffOrigin).toHaveBeenCalledOnce();
      expect(handoffOrigin).toHaveBeenCalledWith(newOrigin);
      expect(window.loadURL).toHaveBeenCalledOnce();
    } finally {
      await fs.promises.rm(tempRoot, { recursive: true, force: true });
    }
  });
});
