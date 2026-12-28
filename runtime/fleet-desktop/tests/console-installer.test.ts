import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { createConsoleInstallerDependencies, createConsoleInstallerEnvironment, installConsole, prepareConsole, promotePreparedConsole, reconcileConsoleInstallations, replaceLatest, sweepConsolePreparations } from "../src/runtime/console-installer.js";
import { resolveRuntimePaths } from "../src/runtime/runtime-paths.js";

function release(version: string) {
  return { schema: 1, package: "@dotobokuri/fleet-console", version, tag: `v${version}`, tarball: { name: `fleet-console-${version}.tgz`, size: 1, sha256: "0".repeat(64) } } as const;
}

function missing(): NodeJS.ErrnoException { const error = new Error("missing") as NodeJS.ErrnoException; error.code = "ENOENT"; return error; }

function fileSystem(existing = new Set<string>()) {
  const stat = vi.fn(async (target: string) => { if (!existing.has(target) && !target.replaceAll("\\", "/").includes(".staging-test/")) throw missing(); });
  const rename = vi.fn(async (from: string, to: string) => { if (!existing.has(from) && !from.includes(".staging-test") && !from.endsWith(".package")) throw missing(); existing.delete(from); existing.add(to); });
  return {
    mkdir: vi.fn(async () => undefined),
    readFile: vi.fn(async (target: string) => target.endsWith("package.json") ? JSON.stringify({ name: "@dotobokuri/fleet-console", version: "1.2.3", engines: { node: ">=22.12.0" } }) : "1\n"),
    readdir: vi.fn(async (target: string) => target.endsWith(".package") ? ["package.json", "dist"] : []),
    rename,
    rm: vi.fn(async (target: string) => { existing.delete(target); }),
    stat,
    writeFile: vi.fn(async () => undefined),
  };
}

describe("console installer", () => {
  it("uses bundled npm, normalizes the prefix package as latest root, and validates before promotion", async () => {
    const fs = fileSystem();
    const run = vi.fn<(command: string, arguments_: readonly string[], options: { readonly env: NodeJS.ProcessEnv }) => Promise<void>>(async () => undefined);
    const paths = resolveRuntimePaths("/Users/fleet");
    const nodeRoot = path.resolve("/runtime/node");
    const staging = path.join(paths.console, ".staging-test");
    const tarball = path.join(`${staging}.download`, "fleet-console-1.2.3.tgz");
    await expect(installConsole({ paths, nodeRoot, packageName: "@dotobokuri/fleet-console", release: release("1.2.3"), nodeRuntimeVersion: "22.23.1", platform: "darwin", architecture: "arm64", dependencies: { environment: { NODE_OPTIONS: "--require attacker", npm_config_registry: "https://attacker.invalid", NPM_CONFIG_CACHE: "/attacker", PATH: "/safe/bin" }, fileSystem: fs, run, randomSuffix: () => "test", downloadTarball: async () => tarball } })).resolves.toEqual({ root: paths.latest, version: "1.2.3" });
    const nodeBin = path.join(nodeRoot, "bin");
    // 번들 node bin이 PATH 앞에 붙어야 npm lifecycle 스크립트가 node를 찾는다.
    expect(run).toHaveBeenCalledWith(path.join(nodeBin, "node"), [path.join(nodeRoot, "lib", "node_modules", "npm", "bin", "npm-cli.js"), "install", "--prefix", staging, "--global=false", "--force=false", "--package-lock=false", "--no-audit", "--no-fund", tarball], { env: expect.objectContaining({ PATH: `${nodeBin}:/safe/bin`, npm_config_registry: "https://registry.npmjs.org/", npm_config_userconfig: path.join(staging, ".npmrc"), npm_config_globalconfig: path.join(staging, ".npmrc-global") }) });
    const firstRun = run.mock.calls[0];
    if (!firstRun) throw new Error("npm invocation was not captured");
    const runEnvironment = firstRun[2].env;
    expect(runEnvironment.NODE_OPTIONS).toBeUndefined();
    expect(runEnvironment.npm_config_registry).toBe("https://registry.npmjs.org/");
    expect(runEnvironment.NPM_CONFIG_CACHE).toBeUndefined();
    expect(runEnvironment.npm_config_userconfig).not.toBe(runEnvironment.npm_config_globalconfig);
    expect(fs.writeFile).toHaveBeenCalledWith(path.join(staging, ".npmrc"), "");
    expect(fs.writeFile).toHaveBeenCalledWith(path.join(staging, ".npmrc-global"), "");
    expect(fs.rm).toHaveBeenCalledWith(path.join(staging, ".npmrc"));
    expect(fs.rm).toHaveBeenCalledWith(path.join(staging, ".npmrc-global"));
    expect(fs.rm).toHaveBeenCalledWith(`${staging}.download`);
    expect(fs.rename).toHaveBeenCalledWith(path.join(staging, "node_modules", "@dotobokuri", "fleet-console"), `${staging}.package`);
    expect(fs.stat).toHaveBeenCalledWith(path.join(staging, "dist", "cli.mjs"));
    expect(fs.stat).toHaveBeenCalledWith(path.join(staging, "node_modules", "ws"));
    expect(fs.writeFile).toHaveBeenCalledWith(path.join(staging, ".fleet-console-resource-root"), "1\n");
  });

  it("preserves the npm failure and installs into fresh staging while the old tree stays locked", async () => {
    const paths = resolveRuntimePaths("/Users/fleet");
    const fs = fileSystem();
    const old = path.join(paths.console, ".staging-failed");
    const failure = Object.assign(new Error("npm failed"), { code: "EPERM" });
    const run = vi.fn(async () => {}).mockImplementationOnce(async () => {
      fs.rm.mockClear().mockImplementation(async (target) => {
        if (target === old) throw Object.assign(new Error("cleanup failed"), { code: "EBUSY" });
      });
      throw failure;
    });
    const install = (suffix: string) => installConsole({
      paths, nodeRoot: "/runtime/node", packageName: "@dotobokuri/fleet-console", release: release("1.2.3"),
      nodeRuntimeVersion: "22.23.1", platform: "win32", dependencies: {
        fileSystem: fs, run, randomSuffix: () => suffix, downloadTarball: async () => "verified.tgz",
      },
    });
    await expect(install("failed")).rejects.toBe(failure);
    expect(run).toHaveBeenCalledTimes(1);
    expect(fs.rm.mock.calls.filter(([target]) => target === old)).toHaveLength(5);
    expect(fs.rm).toHaveBeenCalledWith(`${old}.download`);

    fs.readdir.mockResolvedValueOnce([".staging-failed", ".staging-other"]);
    await expect(install("test")).resolves.toMatchObject({ root: paths.latest });
    expect(fs.rm).toHaveBeenCalledWith(path.join(paths.console, ".staging-other"));
  });

  it("retries a locked Windows promotion but honors cancellation before replacing latest", async () => {
    const locked = Object.assign(new Error("locked"), { code: "EPERM" });
    const fs = fileSystem(new Set(["staging"]));
    fs.rename.mockRejectedValueOnce(locked);
    await replaceLatest("latest", "staging", fs, undefined, "win32");
    await expect(fs.stat("latest")).resolves.toBeUndefined();

    let allowed = true;
    const rename = fs.rename.getMockImplementation()!;
    fs.rename.mockImplementation(async (from, to) => {
      if (from === "updated" && allowed) {
        allowed = false;
        throw locked;
      }
      return rename(from, to);
    });
    await expect(replaceLatest("latest", "updated", fs, () => allowed, "win32")).rejects.toThrow("handoff_aborted");
    await expect(fs.stat("latest")).resolves.toBeUndefined();
  });

  it("leaves the working home tree untouched when its generation cannot be stopped", async () => {
    const paths = resolveRuntimePaths("/Users/fleet");
    const fs = fileSystem(new Set([paths.latest]));
    const beforePromote = vi.fn(async () => { throw new Error("target_changed"); });
    await expect(installConsole({ paths, beforePromote, nodeRoot: path.resolve("/runtime/node"), packageName: "@dotobokuri/fleet-console",
      release: release("1.2.3"), nodeRuntimeVersion: "22.23.1", platform: "darwin", dependencies: {
        fileSystem: fs, run: async () => {}, randomSuffix: () => "test", downloadTarball: async () => "verified.tgz",
      } })).rejects.toThrow("target_changed");
    expect(fs.rename.mock.calls.some(([from, to]) => from === paths.latest || to === paths.latest)).toBe(false);
  });

  it("rejects non-release versions, and experiment builds without an override, before downloading", async () => {
    const fs = fileSystem();
    const run = vi.fn(async () => undefined);
    const downloadTarball = vi.fn(async () => "/never.tgz");
    const paths = resolveRuntimePaths("/Users/fleet");
    for (const version of ["npm:attacker@1.0.0", "^1.2.3", "1.2.3-beta.1", "1.2.3-exp.1"]) {
      await expect(installConsole({ paths, nodeRoot: "/runtime/node", packageName: "@dotobokuri/fleet-console", release: release(version), nodeRuntimeVersion: "22.23.1", platform: "darwin", dependencies: { fileSystem: fs, run, randomSuffix: () => "test", downloadTarball } })).rejects.toThrow("console_install_version_invalid");
    }
    expect(downloadTarball).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("restores the previous latest installation when promotion fails", async () => {
    const fs = fileSystem(new Set(["/console/latest", "/console/.staging"]));
    fs.rename.mockImplementation(async (from: string, to: string) => {
      if (from === "/console/.staging" && to === "/console/latest") throw new Error("rename failed");
      if (from === "/console/latest") { fs.stat.mockImplementationOnce(async () => { throw missing(); }); }
    });
    await expect(replaceLatest("/console/latest", "/console/.staging", fs)).rejects.toThrow("rename failed");
    expect(fs.rename).toHaveBeenNthCalledWith(1, "/console/latest", "/console/latest.rollback");
    expect(fs.rename).toHaveBeenNthCalledWith(2, "/console/.staging", "/console/latest");
    expect(fs.rename).toHaveBeenNthCalledWith(3, "/console/latest.rollback", "/console/latest");
  });

  it("recovers an interrupted rollback and removes abandoned staging directories", async () => {
    const paths = resolveRuntimePaths("/Users/fleet");
    const fs = fileSystem(new Set([`${paths.latest}.rollback`]));
    fs.readdir.mockResolvedValueOnce(["latest.rollback", ".staging-crashed", "keep"]);
    await reconcileConsoleInstallations(paths, fs);
    expect(fs.rename).toHaveBeenCalledWith(`${paths.latest}.rollback`, paths.latest);
    expect(fs.rm).toHaveBeenCalledWith(path.join(paths.console, ".staging-crashed"));
  });
});

describe("console prepared for the next start", () => {
  it("leaves the running tree alone until the next start, then swaps it and never goes back", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "fleet-prepared-"));
    try {
      const paths = resolveRuntimePaths(home);
      const writePackage = (root: string, version: string, name = "@dotobokuri/fleet-core") => {
        mkdirSync(path.join(root, "dist"), { recursive: true });
        for (const file of ["cli.mjs", "desktop-protocol.mjs"]) writeFileSync(path.join(root, "dist", file), "");
        writeFileSync(path.join(root, "package.json"), JSON.stringify({ name, version, engines: { node: ">=20.19.0" } }));
      };
      const latest = () => (JSON.parse(readFileSync(path.join(paths.latest, "package.json"), "utf8")) as { version: string }).version;
      writePackage(paths.latest, "1.2.3", "@dotobokuri/fleet-console");
      const prepare = (version: string, run?: () => Promise<void>) => prepareConsole({
        paths, nodeRoot: "/runtime/node", packageName: "@dotobokuri/fleet-core", release: { ...release(version), package: "@dotobokuri/fleet-core" }, nodeRuntimeVersion: "22.23.1", platform: process.platform,
        dependencies: {
          ...createConsoleInstallerDependencies(), downloadTarball: async () => "verified.tgz",
          run: run ?? (async (_command, arguments_) => {
            const modules = path.join(arguments_[arguments_.indexOf("--prefix") + 1]!, "node_modules");
            writePackage(path.join(modules, "@dotobokuri", "fleet-core"), version);
            mkdirSync(path.join(modules, "ws"));
          }),
        },
      });

      await expect(prepare("1.2.3", async () => { throw new Error("offline"); })).rejects.toThrow("offline");
      await expect(promotePreparedConsole(paths, "22.23.1")).resolves.toBeNull();
      expect(latest()).toBe("1.2.3");

      // 준비는 동시에 도는 다른 설치의 폴더를 건드리지 않고, 다른 설치의 정리도 준비본을 남긴다.
      const installing = path.join(paths.console, ".staging-other");
      mkdirSync(installing);
      await prepare("1.2.3");
      expect(existsSync(installing)).toBe(true);
      await reconcileConsoleInstallations(paths, createConsoleInstallerDependencies().fileSystem);
      expect(latest()).toBe("1.2.3");
      await expect(promotePreparedConsole(paths, "22.23.1")).resolves.toBe("1.2.3");
      expect(latest()).toBe("1.2.3");

      expect(JSON.parse(readFileSync(path.join(paths.latest, "package.json"), "utf8")).name).toBe("@dotobokuri/fleet-core");

      // 준비한 뒤 다른 길로 더 새 버전이 설치됐다면 되돌리지 않는다.
      await prepare("1.2.4");
      writePackage(paths.latest, "1.2.5");
      await expect(promotePreparedConsole(paths, "22.23.1")).resolves.toBeNull();
      expect(latest()).toBe("1.2.5");

      // 망가진 준비본은 버리고 지금 설치본으로 시작한다.
      await prepare("1.2.6");
      rmSync(path.join(paths.prepared, "dist", "cli.mjs"));
      await expect(promotePreparedConsole(paths, "22.23.1")).rejects.toThrow();
      expect(latest()).toBe("1.2.5");
      expect(existsSync(paths.prepared)).toBe(false);

      await sweepConsolePreparations(paths);
      expect(readdirSync(paths.console)).toEqual(["latest"]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("console installer environment PATH", () => {

  it("defaults the installer environment to trust the OS CA store (issue #531)", () => {
    const env = createConsoleInstallerEnvironment({}, "/s/.npmrc", "/s/.npmrc-global", "/runtime/node/bin", "darwin");
    expect(env.NODE_USE_SYSTEM_CA).toBe("1");
  });
});
