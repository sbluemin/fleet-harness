import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DESKTOP_RESOURCE_ROOT_MARKER, isDesktopResourceRootMarkerValid } from "@fleet-console/protocol/desktop";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDesktopLifecycle } from "../src/app-lifecycle.js";
import { WslConsoleManager, wslConsoleDetail } from "../src/wsl-console-manager.js";
import { createWslHost, type WslDistro, type WslHost } from "../src/wsl-host.js";
import { tarStream, type TarEntry } from "./tar-stream.js";

// Node archives are "downloaded" by name only; each test hands in what its archives hold.
vi.mock("../src/runtime/node-bootstrap.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/runtime/node-bootstrap.js")>(),
  downloadVerifiedNodeArchive: vi.fn(async ({ target }: { target: { archive: string } }) => ({ path: target.archive, content: Buffer.alloc(0) })),
}));

/** A host whose `wsl.exe` lists what `read` returns. */
const listing = (read: () => readonly WslDistro[] | null): Pick<WslHost, "distros" | "listDistros"> => ({ distros: async () => read() ?? [], listDistros: async () => read() });

function delegated(fromVersion: string, targetVersion = "1.3.0") {
  return { kind: "delegated" as const, serverId: crypto.randomUUID(), fromVersion, targetVersion,
    connection: { key: "wsl:one", origin: "http://127.0.0.1:4310", token: "secret", ownerId: "this-desktop", accessPath: "wsl" as const },
    artifact: { sha256: "a".repeat(64), size: 1 }, claim: async () => {}, permit: async () => {} };
}

describe("WSL console manager", () => {
  afterEach(() => vi.unstubAllGlobals());

  /**
   * The boundary a managed WSL Console depends on: a stopped distribution is never touched, another owner's Console is
   * shown but never asked to stop, and this Desktop's own is stopped through its stop request alone.
   */
  it("leaves a stopped distribution alone and asks only a Console it proved its own to stop", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-wsl-"));
    const slot = path.join(root, "slot");
    fs.mkdirSync(slot, { mode: 0o700 });
    const lockFile = path.join(slot, "console.lock");
    const registryFile = path.join(root, "wsl-consoles.json");
    fs.writeFileSync(registryFile, JSON.stringify({ v: 1, consoles: [{ id: "one", distro: "Ubuntu", user: "me", uid: 1000, home: "/home/me", arch: "x64" }] }));
    let running = false;
    const sh = vi.fn(async () => ({ code: 0, stdout: "", stderr: "" }));
    const windowsPath = vi.fn(() => lockFile);
    const host: WslHost = { ...listing(() => [{ name: "Ubuntu", running, version: 2 }]), sh, pipe: vi.fn(async () => ({ code: 0, stdout: "", stderr: "" })), windowsPath };
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL, init?: RequestInit) => {
      requests.push(`${init?.method ?? "GET"} ${new URL(String(url)).pathname}`);
      return init?.method === "POST" ? new Response(JSON.stringify({ accepted: true, pid: 4321 }), { status: 202 }) : new Response(JSON.stringify({ pid: 4321 }), { status: 200 });
    }));
    const publish = (owner: unknown): void => fs.writeFileSync(lockFile, JSON.stringify({ pid: 4321, host: "127.0.0.1", port: 4310, endpoint: "http://127.0.0.1:4310/", startedAt: Date.now(), token: "secret", version: "1.2.3", owner }), { mode: 0o600 });
    const makeManager = () => new WslConsoleManager({
      host, ownerId: "this-desktop", registryFile, cacheDirectory: root, fleetDirectory: ".fleet", isolatedData: true, desktopVersion: "1.0.0", development: false, systemCa: true,
      packageName: "@dotobokuri/fleet-console", nodeManifest: () => ({ version: "24.0.0", source: "", targets: {} }), consoleTarball: async () => "",
      log: { info: () => undefined, error: () => undefined }, stopTimeoutMs: 5_000,
    });
    const manager = makeManager();
    try {
      // A stopped distribution runs nothing: its files are not read (reading would start it) and Quit asks nothing of it.
      await expect(manager.startupTargets()).resolves.toEqual([{ key: "one", distro: "Ubuntu" }]);
      expect(await manager.list()).toMatchObject([{ distro: "Ubuntu", lifecycle: "stopped", origin: null }]);
      expect(await manager.managedBrowsers()).toEqual([]);
      await makeManager().stopAll();
      expect(windowsPath).not.toHaveBeenCalled();
      expect(requests).toEqual([]);

      // Another Desktop's Console in the slot can be opened, and is neither stopped nor taken over.
      running = true;
      publish({ kind: "desktop", id: "another-desktop", protocolVersion: 1 });
      expect(await manager.list()).toMatchObject([{ management: "other-desktop", lifecycle: null, origin: "http://127.0.0.1:4310", takeover: false }]);
      expect(await manager.managedBrowsers()).toEqual([]);
      await expect(manager.stop("one")).rejects.toThrow("wsl_console_other_owner");
      await expect(manager.takeOver("one")).rejects.toThrow("wsl_console_other_owner");
      await makeManager().stopAll();
      expect(requests.filter((request) => request.startsWith("POST"))).toEqual([]);

      // Its own Console is proved by the owner record and the authenticated answer, then asked to stop once.
      publish({ kind: "desktop", id: "this-desktop", protocolVersion: 1 });
      expect(await manager.list()).toMatchObject([{ management: "this-desktop", lifecycle: "running", identityProven: true }]);
      expect(await manager.managedBrowsers()).toEqual([{ key: "wsl:one", origin: "http://127.0.0.1:4310", token: "secret", ownerId: "this-desktop", accessPath: "wsl" }]);
      const stopping = manager.stop("one");
      await vi.waitFor(() => expect(requests).toContain("POST /api/v1/lifecycle/stop"));
      fs.rmSync(lockFile);
      await stopping;
      expect(requests.filter((request) => request.startsWith("POST"))).toHaveLength(1);
      // Nothing was run inside the distribution to observe or stop it: no signal, no distribution shutdown.
      expect(sh).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  /**
   * What the Fleet Browser and Computer Use hosts are told: a look that could not judge the Console is `unverified`, never
   * "not managed", while a Console seen stopped, ending, or another owner's has no entry.
   */
  it("tells a Console it could not judge from one it saw end", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-wsl-lookup-"));
    const slot = path.join(root, "slot");
    fs.mkdirSync(slot, { mode: 0o700 });
    const lockFile = path.join(slot, "console.lock");
    const registryFile = path.join(root, "wsl-consoles.json");
    fs.writeFileSync(registryFile, JSON.stringify({ v: 1, consoles: [{ id: "one", distro: "Ubuntu", user: "me", uid: 1000, home: "/home/me", arch: "x64" }] }));
    let list: "running" | "stopped" | "fails" = "running";
    let health: "answers" | "silent" | "refused" = "answers";
    let liveness: "alive" | "gone" | "fails" | "throws" = "alive";
    // As the real host answers: `distros` turns a failed listing into none, `listDistros` into null.
    const listed = () => (list === "fails" ? null : [{ name: "Ubuntu", running: list === "running", version: 1 as const }]);
    const host: WslHost = {
      distros: async () => listed() ?? [],
      listDistros: async () => listed(),
      sh: vi.fn(async () => {
        if (liveness === "throws") throw new Error("wsl_timeout");
        return liveness === "fails" ? { code: 1, stdout: "", stderr: "Catastrophic failure" } : { code: 0, stdout: `${liveness}\n`, stderr: "" };
      }),
      pipe: vi.fn(async () => ({ code: 0, stdout: "", stderr: "" })),
      windowsPath: () => lockFile,
    };
    vi.stubGlobal("fetch", vi.fn(async (_url: string | URL, init?: RequestInit) => {
      if (health === "refused") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
      if (health === "silent") return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      return new Response(JSON.stringify({ pid: 4321 }), { status: 200 });
    }));
    const publish = (owner = "this-desktop"): void => fs.writeFileSync(lockFile, JSON.stringify({ pid: 4321, host: "127.0.0.1", port: 4310, endpoint: "http://127.0.0.1:4310/", startedAt: Date.now(), token: "secret", version: "1.2.3", owner: { kind: "desktop", id: owner, protocolVersion: 1 } }), { mode: 0o600 });
    const manager = new WslConsoleManager({
      host, ownerId: "this-desktop", registryFile, cacheDirectory: root, fleetDirectory: ".fleet", isolatedData: true, desktopVersion: "1.0.0", development: false, systemCa: true,
      packageName: "@dotobokuri/fleet-console", nodeManifest: () => ({ version: "24.0.0", source: "", targets: {} }), consoleTarball: async () => "",
      log: { info: () => undefined, error: () => undefined }, probeTimeoutMs: 20,
    });
    const undecided = [{ kind: "unverified", key: "wsl:one", token: "secret" }];
    try {
      publish();
      expect(await manager.managedBrowserLookup()).toEqual([{ kind: "proven", connection: { key: "wsl:one", origin: "http://127.0.0.1:4310", token: "secret", ownerId: "this-desktop", accessPath: "wsl" } }]);

      // Could not judge: `wsl.exe` could not list, the health endpoint did not answer in time, or the distribution did
      // not say whether the lock's pid lives.
      list = "fails";
      await expect(manager.managedBrowserLookup()).rejects.toThrow("wsl_list_failed");
      list = "running";
      health = "silent";
      expect(await manager.managedBrowserLookup()).toEqual(undecided);
      health = "refused";
      liveness = "fails";
      expect(await manager.managedBrowserLookup()).toEqual(undecided);
      liveness = "throws";
      expect(await manager.managedBrowserLookup()).toEqual(undecided);
      // Starting then starts nothing beside it (I1), and says it could not tell rather than that another owner holds the slot.
      const launches = () => vi.mocked(host.sh).mock.calls.filter(([, , script]) => !script.includes("/proc/"));
      await expect(manager.start("one")).rejects.toThrow("wsl_console_unverified");
      const [refused] = await manager.list();
      expect(refused).toMatchObject({ failure: "unverified" });
      // On the wire it stays the failure a page from before it knows, with the additive flag a current page reads.
      expect(wslConsoleDetail(refused!)).toEqual({ failure: "other-owner", unverified: true });
      liveness = "fails";
      await expect(manager.start("one")).rejects.toThrow("wsl_console_unverified");
      health = "silent";
      liveness = "alive";
      await expect(manager.start("one")).rejects.toThrow("wsl_console_unverified");
      expect(launches()).toEqual([]);
      expect(host.pipe).not.toHaveBeenCalled();
      health = "refused";
      // A lock that cannot be read names no token.
      fs.rmSync(lockFile);
      fs.mkdirSync(lockFile);
      expect(await manager.managedBrowserLookup()).toEqual([{ kind: "unverified", key: "wsl:one", token: null }]);
      fs.rmdirSync(lockFile);

      // Seen to end: a refused listener behind a live pid is stopping, a gone pid has stopped, and so has a removed lock
      // or a stopped distribution. Another Desktop's Console is not this Desktop's even when it does not answer.
      publish();
      liveness = "alive";
      expect(await manager.managedBrowserLookup()).toEqual([]);
      liveness = "gone";
      expect(await manager.managedBrowserLookup()).toEqual([]);
      fs.rmSync(lockFile);
      expect(await manager.managedBrowserLookup()).toEqual([]);
      publish("another-desktop");
      health = "silent";
      liveness = "alive";
      expect(await manager.managedBrowserLookup()).toEqual([]);
      // Another Desktop's Console seen alive but closing its listener is a judgment: that owner holds the slot.
      health = "refused";
      await expect(manager.start("one")).rejects.toThrow("wsl_console_other_owner");
      const [held] = await manager.list();
      expect(held).toMatchObject({ failure: "other-owner" });
      expect(wslConsoleDetail(held!)).toEqual({ failure: "other-owner" });
      expect(launches()).toEqual([]);
      publish();
      list = "stopped";
      expect(await manager.managedBrowserLookup()).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  /** The real host's failure mapping, not only a fake: a listing `wsl.exe` could not give is never read as every distribution stopped. */
  it("reads a wsl.exe that could not list as undecided through the real host", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-wsl-list-"));
    const registryFile = path.join(root, "wsl-consoles.json");
    fs.writeFileSync(registryFile, JSON.stringify({ v: 1, consoles: [{ id: "one", distro: "Ubuntu", user: "me", uid: 1000, home: "/home/me", arch: "x64" }] }));
    const manager = (host: WslHost) => new WslConsoleManager({
      host, ownerId: "this-desktop", registryFile, cacheDirectory: root, fleetDirectory: ".fleet", isolatedData: true, desktopVersion: "1.0.0", development: false, systemCa: true,
      packageName: "@dotobokuri/fleet-console", nodeManifest: () => ({ version: "24.0.0", source: "", targets: {} }), consoleTarball: async () => "",
      log: { info: () => undefined, error: () => undefined },
    });
    try {
      // wsl.exe cannot be started at all.
      const missing = createWslHost("win32", { SystemRoot: path.join(root, "no-windows") })!;
      await expect(missing.listDistros()).resolves.toBeNull();
      await expect(missing.distros()).resolves.toEqual([]);
      await expect(manager(missing).managedBrowserLookup()).rejects.toThrow("wsl_list_failed");
      await expect(manager(missing).distros()).rejects.toThrow("wsl_list_failed");
      await expect(manager(missing).list()).rejects.toThrow("wsl_list_failed");
      if (process.platform === "win32") {
        // wsl.exe runs and exits non-zero: a Node binary standing in for it rejects `--list --verbose`.
        const system = path.join(root, "windows", "System32");
        fs.mkdirSync(system, { recursive: true });
        try { fs.linkSync(process.execPath, path.join(system, "wsl.exe")); } catch { fs.copyFileSync(process.execPath, path.join(system, "wsl.exe")); }
        const failing = createWslHost("win32", { SystemRoot: path.join(root, "windows") })!;
        await expect(failing.listDistros()).resolves.toBeNull();
        await expect(manager(failing).managedBrowserLookup()).rejects.toThrow("wsl_list_failed");
        await expect(manager(failing).distros()).rejects.toThrow("wsl_list_failed");
        await expect(manager(failing).list()).rejects.toThrow("wsl_list_failed");
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);

  /** The explicit update path protects ownership and keeps failures visible without silently restarting or updating. */
  it("offers only newer owned runtimes and stops only after download and transfer succeed", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-wsl-update-"));
    const slot = path.join(root, "slot");
    fs.mkdirSync(slot, { mode: 0o700 });
    const lockFile = path.join(slot, "console.lock");
    const registryFile = path.join(root, "registry.json");
    fs.writeFileSync(registryFile, JSON.stringify({ consoles: [{ id: "one", distro: "Ubuntu", user: "me", uid: 1000, home: "/home/me", arch: "x64" }] }));
    let owner = "this-desktop";
    let version = "1.2.3";
    let legacy = false;
    let contractUnavailable = false;
    const serverId = crypto.randomUUID();
    const confirmMaintenance = vi.fn(async () => true);
    let replaceLock = false;
    let transferFails = false;
    let installFails = false;
    let downloadFails = false;
    let stops = 0;
    let launches = 0;
    let withholdLock = false;
    const publish = () => fs.writeFileSync(lockFile, JSON.stringify({ pid: 4321, host: "127.0.0.1", port: 4310, endpoint: "http://127.0.0.1:4310/", startedAt: Date.now() + (replaceLock ? 5000 : 0), token: version === "1.3.0" ? "new" : "secret", version, owner: { kind: "desktop", id: owner, protocolVersion: 1 } }), { mode: 0o600 });
    publish();
    let resolveTarget!: () => void;
    let resolveVersions!: () => void;
    const targetReady = new Promise<void>((resolve) => { resolveTarget = resolve; });
    const versionsReady = new Promise<void>((resolve) => { resolveVersions = resolve; });
    const target = vi.fn(async () => { await targetReady; return { version: "1.3.0", tarball: async () => { if (downloadFails) throw new Error("download"); return "verified.tgz"; } }; });
    const host: WslHost = {
      ...listing(() => [{ name: "Ubuntu", running: true, version: 2 }]), windowsPath: () => lockFile,
      pipe: vi.fn(async () => { if (replaceLock) publish(); return { code: transferFails ? 1 : 0, stdout: "", stderr: "transfer" }; }),
      sh: vi.fn(async (_distro, _user, script) => {
        if (script.includes("nohup setsid")) { launches++; if (!withholdLock) publish(); return { code: 0, stdout: "launched", stderr: "" }; }
        if (script.includes("npm install")) return { code: installFails ? 1 : 0, stdout: installFails ? "" : "prepared", stderr: "install" };
        if (script.includes("echo installed")) { version = "1.3.0"; return { code: 0, stdout: "installed", stderr: "" }; }
        if (script.includes("echo node=")) await versionsReady;
        return { code: 0, stdout: `node=v22.0.0\nconsole=1\nconsole_version=${version}\n`, stderr: "" };
      }),
    };
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (String(_url).endsWith("/contract") && contractUnavailable) return new Response(null, { status: 503 });
      if (String(_url).endsWith("/contract")) return Response.json({ contract: { major: 2, minor: 1 }, server: { id: serverId, version }, capabilities: legacy && version === "1.2.3" ? [] : ["console-update-v1"] });
      if (init?.method === "POST") { stops++; fs.rmSync(lockFile); return new Response(JSON.stringify({ accepted: true, pid: 4321 }), { status: 202 }); }
      return new Response(JSON.stringify({ pid: 4321 }), { status: 200 });
    }));
    const manager = new WslConsoleManager({ host, ownerId: "this-desktop", registryFile, cacheDirectory: root, fleetDirectory: ".fleet", isolatedData: true,
      desktopVersion: "1.0.0", development: false, systemCa: true, packageName: "@dotobokuri/fleet-console", nodeManifest: () => ({ version: "22.0.0", source: "", targets: {} }),
      confirmMaintenance, verifyCandidate: async () => {}, consoleTarget: target, consoleTarball: async () => "verified.tgz", log: { info: () => undefined, error: () => undefined }, stopTimeoutMs: 1000, startTimeoutMs: 20,
    });
    try {
      // The directory answers even while both background sources are unresolved.
      expect(await manager.list()).toMatchObject([{ update: null, lifecycle: "running" }]);
      await manager.list();
      expect(host.sh).toHaveBeenCalledTimes(1);
      resolveVersions(); resolveTarget();
      await vi.waitFor(async () => expect(await manager.list()).toMatchObject([{ update: { node: { installed: "22.0.0", target: "22.0.0" }, console: { installed: "1.2.3", target: "1.3.0" } } }]));
      await manager.list(); await manager.list();
      expect(target).toHaveBeenCalledTimes(1);
      expect(host.sh).toHaveBeenCalledTimes(1);
      expect(host.pipe).not.toHaveBeenCalled();
      expect(stops).toBe(0);
      owner = "other-desktop"; publish();
      expect(await manager.list()).toMatchObject([{ update: null }]);
      await expect(manager.update("one", delegated("1.2.3"))).rejects.toThrow("other_owner");
      expect(stops).toBe(0);
      owner = "this-desktop"; publish();
      await expect(manager.update("one", { kind: "migrate-legacy" })).rejects.toThrow("target_changed");
      expect(confirmMaintenance).not.toHaveBeenCalled();
      downloadFails = true;
      await expect(manager.update("one", delegated("1.2.3"))).rejects.toThrow("download");
      expect(stops).toBe(0);
      expect(await manager.list()).toMatchObject([{ failure: "download" }]);
      downloadFails = false; transferFails = true;
      await expect(manager.update("one", delegated("1.2.3"))).rejects.toThrow("install");
      expect(stops).toBe(0);
      transferFails = false; replaceLock = true;
      const permit = vi.fn(async () => {});
      await expect(manager.update("one", { ...delegated("1.2.3"), permit })).rejects.toThrow("target_changed");
      expect(permit).not.toHaveBeenCalled();
      replaceLock = false; publish();
      await expect(manager.update("one", { ...delegated("1.2.3"), permit: async () => { throw new Error("lost_ack"); } })).rejects.toThrow("lost_ack");
      expect(stops).toBe(0);
      installFails = true;
      await expect(manager.update("one", delegated("1.2.3"))).rejects.toThrow("install");
      expect(stops).toBe(1);
      expect(launches).toBe(0);
      expect(await manager.list()).toMatchObject([{ lifecycle: "failed", failure: "install", update: null }]);
      await manager.start("one");
      expect(version).toBe("1.2.3");
      expect(await manager.list()).toMatchObject([{ failure: null }]);
      installFails = false;
      await manager.update("one", delegated("1.2.3"));
      expect(version).toBe("1.3.0");
      expect(stops).toBe(2);
      expect(launches).toBe(2);
      expect(await manager.list()).toMatchObject([{ update: null, failure: null }]);
      // A late healthy start clears its obsolete timeout, unlike a failed update on the still-running old Console.
      await manager.stop("one");
      withholdLock = true;
      await expect(manager.start("one")).rejects.toThrow("start");
      expect(await manager.list()).toMatchObject([{ failure: "start", lifecycle: "failed" }]);
      publish();
      expect(await manager.list()).toMatchObject([{ failure: null, lifecycle: "running" }]);

      // Node trusts the system CA store in the Console and in the npm commands that install it; opting out drops it from both.
      const scripts = () => vi.mocked(host.sh).mock.calls.map((call) => call[2]);
      const trusted = scripts().length;
      const commands = scripts().filter((script) => script.includes("nohup setsid") || script.includes("npm install"));
      expect(commands.length).toBeGreaterThan(0);
      expect(commands.every((script) => script.includes('NODE_USE_SYSTEM_CA="1"'))).toBe(true);
      await manager.stop("one");
      withholdLock = false; version = "1.2.3";
      const optedOut = new WslConsoleManager({ host, ownerId: "this-desktop", registryFile, cacheDirectory: root, fleetDirectory: ".fleet", isolatedData: true,
        desktopVersion: "1.0.0", development: false, systemCa: false, packageName: "@dotobokuri/fleet-console", nodeManifest: () => ({ version: "22.0.0", source: "", targets: {} }),
        confirmMaintenance, verifyCandidate: async () => {}, consoleTarget: target, consoleTarball: async () => "verified.tgz", log: { info: () => undefined, error: () => undefined }, stopTimeoutMs: 1000, startTimeoutMs: 20 });
      legacy = true;
      contractUnavailable = true;
      await optedOut.start("one");
      await vi.waitFor(async () => expect(await optedOut.list()).toMatchObject([{ update: { console: { target: "1.3.0" } } }]));
      expect((await optedOut.list())[0]?.maintenance).toBeUndefined();
      contractUnavailable = false;
      optedOut.retryMaintenanceDiscovery("one");
      await vi.waitFor(async () => expect((await optedOut.list())[0]?.maintenance).toMatchObject({ kind: "migrate-legacy", installed: "1.2.3" }));
      // A new lock may now advertise the manager contract at the same version and origin.
      legacy = false; replaceLock = true; publish();
      expect((await optedOut.list())[0]?.maintenance).toBeUndefined();
      await expect(optedOut.update("one", { kind: "migrate-legacy" })).rejects.toThrow("target_changed");
      expect(confirmMaintenance).not.toHaveBeenCalled();
      legacy = true; replaceLock = false; publish();
      await optedOut.update("one", { kind: "migrate-legacy" });
      expect(confirmMaintenance).toHaveBeenCalledOnce();
      await expect(optedOut.update("one", { kind: "migrate-legacy" })).rejects.toThrow("target_changed");
      const after = scripts().slice(trusted);
      expect(after.filter((script) => script.includes("nohup setsid") || script.includes("npm install")).length).toBeGreaterThanOrEqual(3);
      expect(after.some((script) => script.includes("NODE_USE_SYSTEM_CA"))).toBe(false);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  /** Quit must not leave behind a Console it was in the middle of starting. */
  it("drains an in-flight WSL start on quit and restores management only after failed quit recovery", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-wsl-"));
    const slot = path.join(root, "slot");
    fs.mkdirSync(slot, { mode: 0o700 });
    const lockFile = path.join(slot, "console.lock");
    const registryFile = path.join(root, "wsl-consoles.json");
    fs.writeFileSync(registryFile, JSON.stringify({ v: 1, consoles: [{ id: "one", distro: "Ubuntu", user: "me", uid: 1000, home: "/home/me", arch: "x64" }] }));
    const launches: number[] = [];
    const sh = vi.fn(async (_distro: string, _user: string | null, script: string) => {
      if (!script.includes("nohup setsid")) return { code: 0, stdout: "node=v22.0.0\nconsole=1\n", stderr: "" };
      // The Console publishes its lock a moment after the launch command returns.
      launches.push(Date.now());
      setTimeout(() => fs.writeFileSync(lockFile, JSON.stringify({ pid: 4321, host: "127.0.0.1", port: 4310, endpoint: "http://127.0.0.1:4310/", startedAt: Date.now(), token: "secret", version: "1.2.3", owner: { kind: "desktop", id: "this-desktop", protocolVersion: 1 } }), { mode: 0o600 }), 60);
      return { code: 0, stdout: "launched\n", stderr: "" };
    });
    const host: WslHost = { ...listing(() => [{ name: "Ubuntu", running: true, version: 2 }]), sh, pipe: vi.fn(async () => ({ code: 0, stdout: "", stderr: "" })), windowsPath: () => lockFile };
    const stops: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (init?.method !== "POST") return new Response(JSON.stringify({ pid: 4321 }), { status: 200 });
      stops.push(new URL(String(url)).pathname);
      fs.rmSync(lockFile, { force: true });
      return new Response(JSON.stringify({ accepted: true, pid: 4321 }), { status: 202 });
    }));
    const manager = new WslConsoleManager({
      host, ownerId: "this-desktop", registryFile, cacheDirectory: root, fleetDirectory: ".fleet", isolatedData: true, desktopVersion: "1.0.0", development: false, systemCa: true,
      packageName: "@dotobokuri/fleet-console", nodeManifest: () => ({ version: "24.0.0", source: "", targets: {} }), consoleTarball: async () => "",
      log: { info: () => undefined, error: () => undefined }, stopTimeoutMs: 5_000,
    });
    try {
      const starting = manager.start("one").catch((error: unknown) => error);
      await vi.waitFor(() => expect(launches).toHaveLength(1));
      let release!: () => void;
      const recovery = new Promise<void>((resolve) => { release = resolve; });
      const lifecycle = createDesktopLifecycle({} as never, async () => { throw new Error("no window"); }, async () => {
        await manager.stopAll();
        throw new Error("home_stop_failed");
      }, {
        onBeforeQuit: () => manager.beginQuit(),
        onQuitPreparationFailed: async () => { await recovery; await manager.recoverFromFailedQuit(); },
      });
      const preparing = lifecycle.prepareToQuit();
      await starting;
      await vi.waitFor(() => expect(stops).toEqual(["/api/v1/lifecycle/stop"]));
      expect(fs.existsSync(lockFile)).toBe(false);
      expect(lifecycle.prepareToQuit()).toBe(preparing);
      await expect(manager.start("one")).rejects.toThrow("wsl_console_quitting");
      release();
      await expect(preparing).rejects.toThrow("home_stop_failed");
      expect(lifecycle.isQuitting()).toBe(false);
      await expect(manager.start("one")).resolves.toBe("http://127.0.0.1:4310");
      await manager.stopAll();
      await expect(manager.start("one")).rejects.toThrow("wsl_console_quitting");
      expect(launches).toHaveLength(2);
      // An installed Node older than the fresh-install manifest is still used by start, never silently replaced.
      expect(host.pipe).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  /**
   * The packaged Console refuses to start from a runtime root that lacks the Desktop marker. The other tests replace
   * the shell, so this one runs the generated scripts for real, with only `npm` stubbed: a fresh install, a runtime
   * installed before the marker existed, and a confirmed update must each leave the root the Console will validate.
   */
  it.skipIf(process.platform === "win32")("leaves every installed Console package root with the marker the packaged Console demands", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-wsl-marker-"));
    const name = "@dotobokuri/fleet-core";
    const previous = "@dotobokuri/fleet-console";
    const runtime = `${root}/home/.fleet/desktop/runtime`;
    const pkg = `${runtime}/console/latest/node_modules/${name}`;
    const marker = `${pkg}/${DESKTOP_RESOURCE_ROOT_MARKER}`;
    const lockFile = `${root}/console.lock`;
    const write = (file: string, body: string, mode = 0o644) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body, { mode }); };
    for (const tool of ["python3", "make", "g++"]) write(`${root}/tools/${tool}`, "#!/bin/sh\n", 0o755);
    write(`${runtime}/node/bin/node`, '#!/bin/sh\ncase "$1" in -v) echo v22.0.0;; -p) echo 1.0.0;; esac\n', 0o755);
    write(`${runtime}/node/bin/npm`, `#!/bin/sh\n[ "$1" = install ] || exit 0\nmkdir -p "$3/node_modules/${name}/dist" && : > "$3/node_modules/${name}/dist/cli.mjs"\n`, 0o755);
    const publish = () => write(lockFile, JSON.stringify({ pid: 4321, host: "127.0.0.1", port: 4310, endpoint: "http://127.0.0.1:4310/", startedAt: Date.now(), token: updating && launches >= 5 ? "new" : "secret", version: updating && launches >= 5 ? "1.3.0" : "1.0.0", owner: { kind: "desktop", id: "this-desktop", protocolVersion: 1 } }), 0o600);
    const registryFile = `${root}/registry.json`;
    write(registryFile, JSON.stringify({ consoles: [{ id: "one", distro: "Ubuntu", user: "me", uid: 1000, home: `${root}/home`, arch: "x64" }] }));
    let launches = 0;
    let updating = false;
    let offline = true;
    const host: WslHost = {
      ...listing(() => [{ name: "Ubuntu", running: true, version: 2 }]), windowsPath: () => lockFile,
      pipe: vi.fn(async (_distro, _user, input) => { if ("file" in input) write(`${runtime}/console/.incoming.tgz`, ""); return { code: 0, stdout: "", stderr: "" }; }),
      sh: vi.fn(async (_distro, _user, script) => {
        if (script.includes("nohup setsid")) { launches++; if (updating) publish(); return { code: 0, stdout: "launched", stderr: "" }; }
        const ran = spawnSync("/bin/sh", ["-c", script], { encoding: "utf8", env: { PATH: `${root}/tools:${process.env.PATH}` } });
        return { code: ran.status ?? 1, stdout: ran.stdout, stderr: ran.stderr };
      }),
    };
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (init?.method === "POST") { fs.rmSync(lockFile, { force: true }); return new Response(JSON.stringify({ accepted: true, pid: 4321 }), { status: 202 }); }
      return new Response(JSON.stringify({ pid: 4321 }), { status: 200 });
    }));
    const manager = new WslConsoleManager({
      host, ownerId: "this-desktop", registryFile, cacheDirectory: root, fleetDirectory: ".fleet", isolatedData: true, desktopVersion: "1.0.0", development: false, systemCa: false,
      packageName: name, previousPackageName: previous, nodeManifest: () => ({ version: "22.0.0", source: "", targets: {} }), consoleTarball: async () => "x.tgz",
      verifyCandidate: async () => {}, consoleTarget: async () => ({ version: updating ? "1.3.0" : "1.0.0", tarball: async () => {
        if (offline) throw new Error("offline");
        return "x.tgz";
      } }), log: { info: () => undefined, error: () => undefined }, stopTimeoutMs: 1000, startTimeoutMs: 20,
    });
    const accepted = () => isDesktopResourceRootMarkerValid(fs.readFileSync(marker, "utf8"));
    try {
      // First install: the Console is never launched from a tree without the marker (the start itself times out, as no lock appears).
      await expect(manager.start("one")).rejects.toThrow("wsl_console_start");
      expect(launches).toBe(1);
      expect(accepted()).toBe(true);
      // An install made before the marker existed is repaired where it stands, with no reinstall.
      write(`${pkg}/kept.txt`, "");
      fs.rmSync(marker);
      await expect(manager.start("one")).rejects.toThrow("wsl_console_start");
      expect(accepted()).toBe(true);
      expect(fs.existsSync(`${pkg}/kept.txt`)).toBe(true);
      // A stopped web installation must still launch offline. Retry the same version on its next start.
      const web = `${runtime}/console/latest/node_modules/${previous}`;
      fs.renameSync(pkg, web);
      await expect(manager.start("one")).rejects.toThrow("wsl_console_start");
      expect(fs.existsSync(`${web}/kept.txt`)).toBe(true);
      offline = false;
      await expect(manager.start("one")).rejects.toThrow("wsl_console_start");
      expect(accepted()).toBe(true);
      expect(fs.existsSync(web)).toBe(false);
      write(`${pkg}/kept.txt`, "");
      // A confirmed update replaces the tree, and the replacement carries the marker too.
      publish();
      updating = true;
      await expect(manager.update("one", delegated("1.0.0"))).resolves.toBeTypeOf("string");
      expect(launches).toBe(5);
      expect(fs.existsSync(`${pkg}/kept.txt`)).toBe(false);
      expect(accepted()).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  /**
   * A distribution's own tar cannot be trusted to unpack Node (Ubuntu 26.04's GNU tar fails on WSL 1), so neither the
   * first install nor a confirmed Node update uses it: `bin/node` goes in alone and unpacks the rest. The generated
   * scripts and pipe commands run for real here; only `wsl.exe` and Windows `tar.exe` are played by the test.
   */
  it.skipIf(process.platform === "win32")("installs and updates Node with the Node it hands in, never the distribution's tar", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-wsl-node-"));
    const name = "@dotobokuri/fleet-console";
    const runtime = `${root}/home/.fleet/desktop/runtime`;
    const lockFile = `${root}/console.lock`;
    const write = (file: string, body: string, mode = 0o644) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body, { mode }); };
    for (const tool of ["python3", "make", "g++"]) write(`${root}/tools/${tool}`, "#!/bin/sh\n", 0o755);
    const publish = () => write(lockFile, JSON.stringify({ pid: 4321, host: "127.0.0.1", port: 4310, endpoint: "http://127.0.0.1:4310/", startedAt: Date.now(), token: updating && launches >= 2 ? "new" : "secret", version: "1.0.0", owner: { kind: "desktop", id: "this-desktop", protocolVersion: 1 } }), 0o600);
    const registryFile = `${root}/registry.json`;
    write(registryFile, JSON.stringify({ consoles: [{ id: "one", distro: "Ubuntu", user: "me", uid: 1000, home: `${root}/home`, arch: "x64" }] }));
    // What a Node archive holds: a `bin/node` that answers the version probes and is otherwise the real Node, and an npm.
    const archive = (version: string): readonly TarEntry[] => {
      const top = `node-v${version}-linux-x64`;
      return [
        { name: `${top}/`, type: "dir" },
        { name: `${top}/bin/`, type: "dir" },
        { name: `${top}/bin/node`, mode: 0o755, data: `#!/bin/sh\ncase "$1" in -v) echo v${version}; exit 0;; -p) echo 1.0.0; exit 0;; -e) exit 0;; esac\nexec "${process.execPath}" "$@"\n` },
        { name: `${top}/bin/npm`, mode: 0o755, data: `#!/bin/sh\n[ "$1" = install ] || exit 0\nmkdir -p "$3/node_modules/${name}/dist" && : > "$3/node_modules/${name}/dist/cli.mjs"\n` },
        { name: `${top}/bin/npx`, type: "symlink", link: "../lib/node_modules/npm/bin/npx-cli.js" },
        { name: `${top}/lib/node_modules/npm/bin/npx-cli.js`, data: "npx" },
        { name: `${top}/lib/node_modules/${"n".repeat(120)}/index.js`, long: "pax", data: version },
      ];
    };
    let nodeVersion = "22.0.0";
    let launches = 0;
    let updating = false;
    const commands: string[] = [];
    // The distribution's environment may carry Node options of its own; the unpacking Node must not inherit them.
    const run = (command: string, input: Buffer | string) => {
      const ran = spawnSync("/bin/sh", ["-c", command], { input, encoding: "utf8", env: { PATH: `${root}/tools:${process.env.PATH}`, NODE_OPTIONS: "--require=/fleet-missing-preload.cjs" } });
      return { code: ran.status ?? 1, stdout: ran.stdout, stderr: ran.stderr };
    };
    const host: WslHost = {
      ...listing(() => [{ name: "Ubuntu", running: true, version: 2 }]), windowsPath: () => lockFile,
      pipe: vi.fn(async (_distro, _user, source, command) => {
        commands.push(command);
        if ("file" in source) return run(command, "");
        // Windows tar.exe: `member` writes that member's contents, otherwise a plain stream without `exclude`.
        const entries = archive(/^node-v(.+)-linux-x64\.tar\.xz$/u.exec(source.archive)![1]!);
        if ("member" in source) return run(command, Buffer.from(entries.find((entry) => entry.name === source.member)!.data!));
        return run(command, tarStream(entries.filter((entry) => entry.name !== source.exclude)));
      }),
      sh: vi.fn(async (_distro, _user, script) => {
        if (script.includes("nohup setsid")) { launches++; if (updating) publish(); return { code: 0, stdout: "launched", stderr: "" }; }
        commands.push(script);
        return run(script, "");
      }),
    };
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (init?.method === "POST") { fs.rmSync(lockFile, { force: true }); return new Response(JSON.stringify({ accepted: true, pid: 4321 }), { status: 202 }); }
      return new Response(JSON.stringify({ pid: 4321 }), { status: 200 });
    }));
    const manager = new WslConsoleManager({
      host, ownerId: "this-desktop", registryFile, cacheDirectory: root, fleetDirectory: ".fleet", isolatedData: true, desktopVersion: "1.0.0", development: false, systemCa: false,
      packageName: name, nodeManifest: () => ({ version: nodeVersion, source: "", targets: { "linux-x64": { archive: `node-v${nodeVersion}-linux-x64.tar.xz`, sha256: "" } } }), consoleTarball: async () => "x.tgz",
      confirmMaintenance: async () => true, consoleTarget: async () => ({ version: "1.0.0", tarball: async () => "x.tgz" }), log: { info: () => undefined, error: () => undefined }, stopTimeoutMs: 1000, startTimeoutMs: 20,
    });
    const placed = (version: string) => {
      expect(fs.readFileSync(`${runtime}/node/lib/node_modules/${"n".repeat(120)}/index.js`, "utf8")).toBe(version);
      expect(fs.statSync(`${runtime}/node/bin/node`).mode & 0o777).toBe(0o755);
      expect(fs.readlinkSync(`${runtime}/node/bin/npx`)).toBe("../lib/node_modules/npm/bin/npx-cli.js");
      expect(fs.existsSync(`${runtime}/node/.fleet-untar.cjs`)).toBe(false);
    };
    try {
      // First install: the Console is installed with the placed Node (the start itself times out, as no lock appears).
      await expect(manager.start("one")).rejects.toThrow("wsl_console_start");
      expect(launches).toBe(1);
      placed("22.0.0");
      // A confirmed Node update stages the new Node the same way and promotes it.
      publish();
      updating = true;
      nodeVersion = "22.1.0";
      await expect(manager.update("one", { kind: "node-only" })).resolves.toBeTypeOf("string");
      placed("22.1.0");
      expect(commands.filter((command) => command.includes(".fleet-untar.cjs ")).map((command) => command.replace(/\.runtime-staging-[0-9a-f-]+/gu, "<stage>"))).toEqual([
        `env -i ${runtime}/node.staging/bin/node ${runtime}/node.staging/.fleet-untar.cjs ${runtime}/node.staging && rm -f ${runtime}/node.staging/.fleet-untar.cjs`,
        `env -i ${runtime}/<stage>/node/bin/node ${runtime}/<stage>/node/.fleet-untar.cjs ${runtime}/<stage>/node && rm -f ${runtime}/<stage>/node/.fleet-untar.cjs`,
      ]);
      expect(commands.filter((command) => /\btar\s+-/u.test(command))).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  /**
   * `inspect()` runs its own login-shell probe for real: without a user-installed `fleet` in the distribution,
   * `ownFleet` stays false even when login startup prints a `/`-prefixed line (e.g. Ubuntu MOTD's `/root/.hushlogin file.`),
   * and turns true when a real user-installed `fleet` is on the login PATH.
   */
  it.skipIf(process.platform === "win32")("reports ownFleet only when the distribution has a user-installed fleet", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-wsl-own-"));
    const home = `${root}/home`;
    const tools = `${root}/tools`;
    const userBin = `${home}/bin`;
    const write = (file: string, body: string, mode = 0o644) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body, { mode }); };
    write(`${tools}/uname`, "#!/bin/sh\necho x86_64\n", 0o755);
    write(`${tools}/getent`, `#!/bin/sh\necho "$2:x:1000:1000::${home}:/bin/bash"\n`, 0o755);
    write(`${tools}/setsid`, '#!/bin/sh\n[ "$1" = "-w" ] && shift\nexec "$@"\n', 0o755);
    write(`${tools}/timeout`, '#!/bin/sh\nshift\nexec "$@"\n', 0o755);
    const host: WslHost = {
      ...listing(() => [{ name: "Ubuntu", running: true, version: 2 }]),
      windowsPath: () => `${root}/console.lock`,
      pipe: vi.fn(async () => ({ code: 0, stdout: "", stderr: "" })),
      sh: vi.fn(async (_distro, _user, script) => {
        const ran = spawnSync("/bin/sh", ["-s"], { input: script, encoding: "utf8", env: { HOME: home, PATH: `${tools}:/usr/bin:/bin` } });
        return { code: ran.status ?? 1, stdout: ran.stdout, stderr: ran.stderr };
      }),
    };
    const manager = new WslConsoleManager({
      host, ownerId: "this-desktop", registryFile: `${root}/registry.json`, cacheDirectory: root, fleetDirectory: ".fleet", isolatedData: true, desktopVersion: "1.0.0", development: false, systemCa: false,
      packageName: "@dotobokuri/fleet-console", nodeManifest: () => ({ version: "24.0.0", source: "", targets: {} }), consoleTarball: async () => "",
      log: { info: () => undefined, error: () => undefined },
    });
    try {
      // No user-installed fleet, while login startup emits a `/`-prefixed line like Ubuntu MOTD: ownFleet must be false.
      write(`${home}/.profile`, 'export PATH="/usr/bin:/bin"\nprintf "Welcome\\n/root/.hushlogin file.\\n"\n');
      expect((await manager.inspect("Ubuntu")).ownFleet).toBe(false);

      // Actual user-installed fleet on the user's login PATH: ownFleet must be true.
      write(`${userBin}/fleet`, "#!/bin/sh\nexit 0\n", 0o755);
      write(`${home}/.profile`, `export PATH="${userBin}:/usr/bin:/bin"\n`);
      expect((await manager.inspect("Ubuntu")).ownFleet).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  /** A transient `wsl.exe` listing failure preserves watched state, cached runtime versions, and registrations. */
  it("keeps watched state, version cache, and registration across a transient wsl listing failure", async () => {
    vi.useFakeTimers();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-wsl-transient-"));
    const slot = path.join(root, "slot");
    fs.mkdirSync(slot, { mode: 0o700 });
    const lockFile = path.join(slot, "console.lock");
    const registryFile = path.join(root, "wsl-consoles.json");
    fs.writeFileSync(registryFile, JSON.stringify({ v: 1, consoles: [{ id: "one", distro: "Ubuntu", user: "me", uid: 1000, home: "/home/me", arch: "x64" }] }));
    fs.writeFileSync(lockFile, JSON.stringify({
      pid: 4321, host: "127.0.0.1", port: 4310, endpoint: "http://127.0.0.1:4310/", startedAt: Date.now(),
      token: "secret", version: "1.2.3", owner: { kind: "desktop", id: "this-desktop", protocolVersion: 1 },
    }), { mode: 0o600 });

    let listed: readonly WslDistro[] | null = [{ name: "Ubuntu", running: true, version: 2 }];
    let versionReads = 0;
    const onChange = vi.fn();
    const host: WslHost = {
      distros: async () => listed ?? [],
      listDistros: async () => listed,
      windowsPath: () => lockFile,
      pipe: vi.fn(async () => ({ code: 0, stdout: "", stderr: "" })),
      sh: vi.fn(async (_distro, _user, script) => {
        if (script.includes("echo node=")) versionReads++;
        return { code: 0, stdout: "node=v22.0.0\nconsole=1\nconsole_version=1.2.3\n", stderr: "" };
      }),
    };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ pid: 4321 }), { status: 200 })));
    const manager = new WslConsoleManager({
      host, ownerId: "this-desktop", registryFile, cacheDirectory: root, fleetDirectory: ".fleet", isolatedData: true, desktopVersion: "1.0.0", development: false, systemCa: true,
      packageName: "@dotobokuri/fleet-console",
      nodeManifest: () => ({ version: "24.0.0", source: "", targets: {} }),
      consoleTarball: async () => "",
      verifyCandidate: async () => {}, consoleTarget: async () => ({ version: "1.3.0", tarball: async () => "" }),
      log: { info: () => undefined, error: () => undefined },
      onChange,
    });
    try {
      // Seed watched state and populate the installed-version / update cache.
      manager.watch(1_000);
      await vi.advanceTimersByTimeAsync(1_000);
      // Wait for async refreshVersions() microtasks to resolve and emit its update change.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(versionReads).toBe(1);
      const before = await manager.list();
      expect(before).toMatchObject([{ key: "one", lifecycle: "running", update: { console: { installed: "1.2.3", target: "1.3.0" } } }]);
      const changesBeforeFailure = onChange.mock.calls.length;

      // Transient listing failure: list() and remove() reject, watch() stays silent, and registration stays intact.
      listed = null;
      await expect(manager.list()).rejects.toThrow("wsl_list_failed");
      await expect(manager.remove("one")).rejects.toThrow("wsl_list_failed");
      expect(JSON.parse(fs.readFileSync(registryFile, "utf8")).consoles).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(onChange).toHaveBeenCalledTimes(changesBeforeFailure);

      // Recovery with unchanged state: version cache survived (no re-read) and watch() emits no spurious change.
      listed = [{ name: "Ubuntu", running: true, version: 2 }];
      await vi.advanceTimersByTimeAsync(1_000);
      expect(onChange).toHaveBeenCalledTimes(changesBeforeFailure);
      const recovered = await manager.list();
      expect(recovered).toMatchObject([{ key: "one", lifecycle: "running", update: { console: { installed: "1.2.3", target: "1.3.0" } } }]);
      expect(versionReads).toBe(1);

      // An actual state change after recovery (empty distro list = stopped) is still reported normally.
      listed = [];
      await vi.advanceTimersByTimeAsync(1_000);
      expect(onChange).toHaveBeenCalledTimes(changesBeforeFailure + 1);
      expect(await manager.list()).toMatchObject([{ key: "one", lifecycle: "stopped", update: null }]);
    } finally {
      manager.unwatch();
      vi.useRealTimers();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  /** Quit retries transient listing failures and, if listing still fails, observes only distributions last seen running. */
  it("retries wsl listing on quit and falls back only to distributions last seen running", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-wsl-quit-list-"));
    const slot = path.join(root, "slot");
    fs.mkdirSync(slot, { mode: 0o700 });
    const lockFile = path.join(slot, "console.lock");
    const registryFile = path.join(root, "wsl-consoles.json");
    fs.writeFileSync(registryFile, JSON.stringify({ v: 1, consoles: [{ id: "one", distro: "Ubuntu", user: "me", uid: 1000, home: "/home/me", arch: "x64" }] }));
    const publish = (): void => fs.writeFileSync(lockFile, JSON.stringify({
      pid: 4321, host: "127.0.0.1", port: 4310, endpoint: "http://127.0.0.1:4310/", startedAt: Date.now(),
      token: "secret", version: "1.2.3", owner: { kind: "desktop", id: "this-desktop", protocolVersion: 1 },
    }), { mode: 0o600 });

    const setup = (read: () => readonly WslDistro[] | null) => {
      publish();
      const requests: string[] = [];
      const errors: string[] = [];
      const sh = vi.fn(async () => ({ code: 0, stdout: "", stderr: "" }));
      const windowsPath = vi.fn(() => lockFile);
      const listDistros = vi.fn(async () => read());
      const host: WslHost = {
        ...listing(read),
        listDistros,
        sh,
        pipe: vi.fn(async () => ({ code: 0, stdout: "", stderr: "" })),
        windowsPath,
      };
      vi.stubGlobal("fetch", vi.fn(async (url: string | URL, init?: RequestInit) => {
        requests.push(`${init?.method ?? "GET"} ${new URL(String(url)).pathname}`);
        if (init?.method === "POST") {
          fs.rmSync(lockFile, { force: true });
          return new Response(JSON.stringify({ accepted: true, pid: 4321 }), { status: 202 });
        }
        return new Response(JSON.stringify({ pid: 4321 }), { status: 200 });
      }));
      const manager = new WslConsoleManager({
        host, ownerId: "this-desktop", registryFile, cacheDirectory: root, fleetDirectory: ".fleet", isolatedData: true, desktopVersion: "1.0.0", development: false, systemCa: true,
        packageName: "@dotobokuri/fleet-console", nodeManifest: () => ({ version: "24.0.0", source: "", targets: {} }), consoleTarball: async () => "",
        log: { info: () => undefined, error: (message) => { errors.push(message); } }, stopTimeoutMs: 5_000, quitListRetryDelayMs: 0,
      });
      return { manager, requests, errors, sh, windowsPath, listDistros };
    };

    try {
      // (a) First listing on Quit returns null, retry returns Running -> stops this Desktop's Console once.
      let attempt = 0;
      const retryCase = setup(() => (++attempt === 1 ? null : [{ name: "Ubuntu", running: true, version: 2 }]));
      await retryCase.manager.stopAll();
      expect(retryCase.listDistros).toHaveBeenCalledTimes(2);
      expect(retryCase.requests.filter((request) => request.startsWith("POST"))).toEqual(["POST /api/v1/lifecycle/stop"]);
      expect(retryCase.errors).toEqual([]);
      expect(retryCase.sh).not.toHaveBeenCalled();

      // (b) Prior list() saw Running, then Quit listing keeps returning null -> falls back and stops once.
      let runningFallbackList: readonly WslDistro[] | null = [{ name: "Ubuntu", running: true, version: 2 }];
      const fallbackCase = setup(() => runningFallbackList);
      expect(await fallbackCase.manager.list()).toMatchObject([{ distro: "Ubuntu", lifecycle: "running", identityProven: true }]);
      fallbackCase.requests.length = 0;
      runningFallbackList = null;
      await fallbackCase.manager.stopAll();
      expect(fallbackCase.requests.filter((request) => request.startsWith("POST"))).toEqual(["POST /api/v1/lifecycle/stop"]);
      expect(fallbackCase.errors.some((message) => message.includes("wsl_list_failed"))).toBe(true);
      expect(fallbackCase.sh).not.toHaveBeenCalled();

      // Rejecting listDistros() is also treated as a listing failure and uses the same fallback path.
      let shouldReject = false;
      const rejectCase = setup(() => {
        if (shouldReject) throw new Error("wsl_spawn_failed");
        return [{ name: "Ubuntu", running: true, version: 2 }];
      });
      expect(await rejectCase.manager.list()).toMatchObject([{ distro: "Ubuntu", lifecycle: "running", identityProven: true }]);
      rejectCase.requests.length = 0;
      shouldReject = true;
      await rejectCase.manager.stopAll();
      expect(rejectCase.requests.filter((request) => request.startsWith("POST"))).toEqual(["POST /api/v1/lifecycle/stop"]);
      expect(rejectCase.errors.some((message) => message.includes("wsl_list_failed"))).toBe(true);
      expect(rejectCase.sh).not.toHaveBeenCalled();

      // (c) Prior list() saw Stopped, then Quit listing keeps returning null -> never wakes the distribution.
      let stoppedList: readonly WslDistro[] | null = [{ name: "Ubuntu", running: false, version: 2 }];
      const stoppedCase = setup(() => stoppedList);
      expect(await stoppedCase.manager.list()).toMatchObject([{ distro: "Ubuntu", lifecycle: "stopped" }]);
      stoppedList = null;
      await stoppedCase.manager.stopAll();
      expect(stoppedCase.windowsPath).not.toHaveBeenCalled();
      expect(stoppedCase.sh).not.toHaveBeenCalled();
      expect(stoppedCase.requests).toEqual([]);
      expect(stoppedCase.errors.some((message) => message.includes("wsl_list_failed"))).toBe(true);

      // (c) No prior successful listing, and Quit listing keeps returning null -> never wakes the distribution.
      const neverListedCase = setup(() => null);
      await neverListedCase.manager.stopAll();
      expect(neverListedCase.windowsPath).not.toHaveBeenCalled();
      expect(neverListedCase.sh).not.toHaveBeenCalled();
      expect(neverListedCase.requests).toEqual([]);
      expect(neverListedCase.errors.some((message) => message.includes("wsl_list_failed"))).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  /** Restart keeps phase "restarting" and its initial phaseStartedAt across stop -> start without dropping phase mid-way. */
  it("keeps phase restarting and its initial phaseStartedAt across the entire restart span", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-wsl-restart-"));
    const slot = path.join(root, "slot");
    fs.mkdirSync(slot, { mode: 0o700 });
    const lockFile = path.join(slot, "console.lock");
    const registryFile = path.join(root, "wsl-consoles.json");
    fs.writeFileSync(registryFile, JSON.stringify({ v: 1, consoles: [{ id: "one", distro: "Ubuntu", user: "me", uid: 1000, home: "/home/me", arch: "x64" }] }));

    const publish = (): void => fs.writeFileSync(
      lockFile,
      JSON.stringify({ pid: 4321, host: "127.0.0.1", port: 4310, endpoint: "http://127.0.0.1:4310/", startedAt: Date.now(), token: "secret", version: "1.339.0", owner: { kind: "desktop", id: "this-desktop", protocolVersion: 1 } }),
      { mode: 0o600 },
    );
    publish();

    let releaseStop!: () => void;
    let releaseLaunch!: () => void;
    const stopEntered = new Promise<void>((resolve) => {
      vi.stubGlobal("fetch", vi.fn(async (_url: string | URL, init?: RequestInit) => {
        if (init?.method === "POST") {
          resolve();
          await new Promise<void>((r) => { releaseStop = r; });
          fs.rmSync(lockFile, { force: true });
          return new Response(JSON.stringify({ accepted: true, pid: 4321 }), { status: 202 });
        }
        return new Response(JSON.stringify({ pid: 4321 }), { status: 200 });
      }));
    });
    let launchEnteredResolve!: () => void;
    const launchEntered = new Promise<void>((resolve) => { launchEnteredResolve = resolve; });

    const host: WslHost = {
      ...listing(() => [{ name: "Ubuntu", running: true, version: 2 }]),
      windowsPath: () => lockFile,
      pipe: vi.fn(async () => ({ code: 0, stdout: "", stderr: "" })),
      sh: vi.fn(async (_distro, _user, script) => {
        if (script.includes("nohup setsid")) {
          launchEnteredResolve();
          await new Promise<void>((r) => { releaseLaunch = r; });
          publish();
          return { code: 0, stdout: "launched\n", stderr: "" };
        }
        return { code: 0, stdout: "node=v22.0.0\nconsole=1\nconsole_version=1.339.0\n", stderr: "" };
      }),
    };

    const manager = new WslConsoleManager({
      host, ownerId: "this-desktop", registryFile, cacheDirectory: root, fleetDirectory: ".fleet", isolatedData: true, desktopVersion: "1.0.0", development: false, systemCa: true,
      packageName: "@dotobokuri/fleet-console", nodeManifest: () => ({ version: "22.0.0", source: "", targets: {} }), consoleTarball: async () => "",
      log: { info: () => undefined, error: () => undefined }, stopTimeoutMs: 5_000, startTimeoutMs: 5_000,
    });

    try {
      const restarting = manager.restart("one");

      await stopEntered;
      const [duringStop] = await manager.list();
      expect(duringStop?.phase).toBe("restarting");
      expect(typeof duringStop?.phaseStartedAt).toBe("number");
      const startedAt = duringStop!.phaseStartedAt!;

      releaseStop();
      await launchEntered;
      const [duringLaunch] = await manager.list();
      expect(duringLaunch?.phase).toBe("restarting");
      expect(duringLaunch?.phaseStartedAt).toBe(startedAt);

      releaseLaunch();
      await expect(restarting).resolves.toBe("http://127.0.0.1:4310");

      const [afterRestart] = await manager.list();
      expect(afterRestart?.lifecycle).toBe("running");
      expect(afterRestart?.phase).toBeNull();
      expect(afterRestart?.phaseStartedAt).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  /**
   * Build-tool pre-check: inspect/add caches missingTools without waking stopped distros, start fails fast on missing
   * build tools before cleanup/install, and explicit checkTools updates missingTools and clears build-tools failure.
   */
  it("caches missingTools without waking stopped distros, fails start fast before cleanup/install, and clears build-tools via checkTools", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-wsl-tools-"));
    const lockFile = path.join(root, "console.lock");
    const registryFile = path.join(root, "wsl-consoles.json");
    let distroRunning = false;
    let toolsInstalled = false;
    let nodeInstalled = false;
    let consoleInstalled = false;
    const scripts: string[] = [];

    const host: WslHost = {
      ...listing(() => [{ name: "Ubuntu", running: distroRunning, version: 1 }]),
      windowsPath: vi.fn(() => lockFile),
      pipe: vi.fn(async () => ({ code: 0, stdout: "", stderr: "" })),
      sh: vi.fn(async (_distro, _user, script) => {
        scripts.push(script);
        if (script.includes("echo user=")) {
          const missing = toolsInstalled ? "" : "missing_make=1\nmissing_g__=1\n";
          return { code: 0, stdout: `user=me\nuid=1000\nhome=/home/me\nmachine=aarch64\n${missing}slots=\n`, stderr: "" };
        }
        if (script.includes("echo node=")) {
          const rt = `${nodeInstalled ? "node=v22.0.0\n" : "node=\n"}${consoleInstalled ? "console=1\nconsole_version=1.339.0\n" : "console_version=\n"}`;
          const missing = toolsInstalled ? "" : "tool=make\ntool=g++\n";
          return { code: 0, stdout: `${rt}${missing}`, stderr: "" };
        }
        return { code: 0, stdout: "", stderr: "" };
      }),
    };

    const makeManager = () => new WslConsoleManager({
      host, ownerId: "this-desktop", registryFile, cacheDirectory: root, fleetDirectory: ".fleet", isolatedData: true, desktopVersion: "1.0.0", development: false, systemCa: true,
      packageName: "@dotobokuri/fleet-console", nodeManifest: () => ({ version: "22.0.0", source: "", targets: {} }),
      consoleTarball: vi.fn(async () => { throw new Error("should_not_download"); }),
      log: { info: () => undefined, error: () => undefined },
    });

    try {
      const manager = makeManager();
      const inspected = await manager.inspect("Ubuntu");
      expect(inspected.runtime).toBe("missing");
      expect(inspected.missingTools).toEqual(["make", "g++"]);

      const record = manager.add("Ubuntu");
      expect(record.missingTools).toEqual(["make", "g++"]);

      // Reload from disk while distro is stopped: cached missingTools is preserved and stopped distro is never woken.
      scripts.length = 0;
      vi.mocked(host.windowsPath).mockClear();
      const reloaded = makeManager();
      const [stoppedView] = await reloaded.list();
      expect(stoppedView).toMatchObject({
        key: record.id,
        lifecycle: "stopped",
        missingTools: ["make", "g++"],
      });
      expect(scripts).toEqual([]);
      expect(host.windowsPath).not.toHaveBeenCalled();

      // Start fails fast on missing build tools BEFORE cleanup (.update-rollback), download, or install.
      await expect(reloaded.start(record.id)).rejects.toThrow("wsl_console_build_tools");
      expect(scripts.some((s) => s.includes(".update-rollback") && s.includes("rm -rf"))).toBe(false);
      expect(scripts.some((s) => s.includes("npm install"))).toBe(false);
      expect(host.pipe).not.toHaveBeenCalled();
      const [failedView] = await reloaded.list();
      expect(failedView).toMatchObject({
        lifecycle: "failed",
        failure: "build-tools",
        missingTools: ["make", "g++"],
      });

      // Explicit checkTools after installing build tools updates missingTools to [] and clears build-tools failure -> stopped.
      toolsInstalled = true;
      await expect(reloaded.checkTools(record.id)).resolves.toEqual([]);
      const [recheckedView] = await reloaded.list();
      expect(recheckedView).toMatchObject({
        lifecycle: "stopped",
        failure: null,
        missingTools: [],
      });

      // Once the Console package is present, build tools are not required even if Node still needs repair.
      toolsInstalled = false;
      consoleInstalled = true;
      nodeInstalled = false;
      await expect(reloaded.checkTools(record.id)).resolves.toEqual([]);
      const [consoleOnlyView] = await reloaded.list();
      expect(consoleOnlyView?.missingTools).toBeNull();

      // Inspecting a distro with Console installed but Node missing does not cache missingTools on the record.
      const inspectedNodeRepair = await reloaded.inspect("Ubuntu");
      expect(inspectedNodeRepair.runtime).toBe("missing");
      const nodeRepairManager = makeManager();
      await nodeRepairManager.inspect("Ubuntu");
      const addedNodeRepair = nodeRepairManager.add("Ubuntu");
      expect(addedNodeRepair.missingTools).toBeUndefined();

      // Once both Node and Console are installed, missingTools remains null.
      nodeInstalled = true;
      await expect(reloaded.checkTools(record.id)).resolves.toEqual([]);
      const [readyView] = await reloaded.list();
      expect(readyView?.missingTools).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
