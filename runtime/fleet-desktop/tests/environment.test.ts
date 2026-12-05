import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { DESKTOP_CONSOLE_SOURCE_ENV, DESKTOP_DEVELOPMENT_ENV, DESKTOP_OWNER_ID_ENV, DESKTOP_OWNER_KIND_ENV, DESKTOP_PROTOCOL_VERSION_ENV, DESKTOP_RESOURCE_ROOT_ENV } from "@fleet-console/protocol/desktop";
import { CONSOLE_RELEASE_TAG_OVERRIDE_ENV } from "@fleet-console/protocol/release";

import { prependPathEntries, withNodeSystemCa } from "../src/child-env.js";
import { computerUseHelperConfiguration } from "../src/computer-use-host.js";
import { createDesktopEnvironment, createHydratedDesktopEnvironment, desktopExecutableSearchPaths, migrateLegacyBrowserProfileRoot, readInteractiveLoginShellPath, resolveBrowserProfileRoot, resolveDesktopUserDataDirectory, resolveWindowsComputerUseHelperArch, sanitizeEnvironment } from "../src/environment.js";

const TEMP_DIRS: string[] = [];

afterEach(() => {
  for (const dir of TEMP_DIRS.splice(0)) fs.rmSync(dir, { force: true, recursive: true });
});

describe("desktop environment", () => {
  it("isolates development ownership and Console state in the current worktree", () => {
    const worktree = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-desktop-dev-"));
    TEMP_DIRS.push(worktree);
    const resourceRoot = path.join(worktree, "runtime", "fleet-console");
    const environment = createDesktopEnvironment(path.join(worktree, "user-data"), "1.23.0", resourceRoot, false, {});
    const expectedConsoleDir = path.join(worktree, ".fleet", "console");

    expect(environment.consoleDir).toBe(expectedConsoleDir);
    expect(environment.dataDir).toBe(expectedConsoleDir);
    expect(environment.serviceEnv.FLEET_CONSOLE_DIR).toBe(expectedConsoleDir);
    expect(environment.serviceEnv[DESKTOP_DEVELOPMENT_ENV]).toBe("1");
    expect(fs.existsSync(path.join(expectedConsoleDir, "desktop-owner-id"))).toBe(true);
    expect(resolveDesktopUserDataDirectory(path.join(worktree, "user-data"), resourceRoot, false, {})).toBe(path.join(expectedConsoleDir, "desktop"));
  });

  it("does not pass a development protocol marker to packaged sidecars", () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-desktop-packaged-"));
    TEMP_DIRS.push(userDataDir);
    const environment = createDesktopEnvironment(userDataDir, "1.23.0", "/packaged/resources/sidecar/fleet-console", true, {
      [DESKTOP_DEVELOPMENT_ENV]: "1",
    });
    expect(environment.serviceEnv[DESKTOP_DEVELOPMENT_ENV]).toBeUndefined();
    // Without this capability Console treats the shell as npm-only and holds every in-place update.
    expect(environment.serviceEnv[DESKTOP_CONSOLE_SOURCE_ENV]).toBe("github-release");
    expect(environment.serviceEnv[CONSOLE_RELEASE_TAG_OVERRIDE_ENV]).toBeUndefined();
    expect(fs.existsSync(path.join(userDataDir, "desktop-owner-id"))).toBe(true);
    expect(resolveDesktopUserDataDirectory(userDataDir, "/packaged/resources/sidecar/fleet-console", true, {})).toBe(userDataDir);
  });

  it("forwards a non-release tag so the packaged Console does not follow the public latest", () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-desktop-source-tag-"));
    TEMP_DIRS.push(userDataDir);
    const environment = createDesktopEnvironment(userDataDir, "1.23.0", "/packaged/resources/sidecar/fleet-console", true, {
      [CONSOLE_RELEASE_TAG_OVERRIDE_ENV]: "source",
    });
    expect(environment.serviceEnv[CONSOLE_RELEASE_TAG_OVERRIDE_ENV]).toBe("source");
  });

  it("only passes a bundled computer use helper from the current macOS shell", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-desktop-helper-"));
    TEMP_DIRS.push(root);
    const resourceRoot = path.join(root, "runtime", "fleet-console");
    const resourcesPath = path.join(root, "Fleet Console.app", "Contents", "Resources");
    const relative = path.join("Fleet Computer Use.app", "Contents", "MacOS", "fleet-computer-use");
    const dev = path.join(root, "runtime", "fleet-desktop", "dist", "helpers", relative);
    const packaged = path.join(resourcesPath, "..", "Helpers", relative);
    const env = { FLEET_DATA_DIR: root, FLEET_COMPUTER_USE_HELPER: "/untrusted/inherited/path", fleet_computer_use_platform_version: "1" };
    const helper = (isPackaged: boolean, platform: NodeJS.Platform = "darwin") => createDesktopEnvironment(root, "1.23.0", resourceRoot, isPackaged, env, { platform, resourcesPath }).serviceEnv;
    expect(helper(false).FLEET_COMPUTER_USE_HELPER).toBeUndefined();
    expect(helper(true).FLEET_COMPUTER_USE_HELPER).toBeUndefined();
    expect(helper(true).fleet_computer_use_platform_version).toBeUndefined();
    for (const [isPackaged, entry] of [[false, dev], [true, packaged]] as const) {
      fs.mkdirSync(path.dirname(entry), { recursive: true });
      fs.writeFileSync(entry, "", { mode: 0o700 });
      expect(helper(isPackaged).FLEET_COMPUTER_USE_HELPER).toBe(entry);
      expect(helper(isPackaged).FLEET_COMPUTER_USE_PLATFORM_VERSION).toBeUndefined();

      const marker = path.resolve(path.dirname(entry), "../Resources/computer-use-platform-version");
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(marker, "2\n");
      expect(helper(isPackaged).FLEET_COMPUTER_USE_PLATFORM_VERSION).toBeUndefined();
      fs.writeFileSync(marker, "1\n");
      expect(helper(isPackaged).FLEET_COMPUTER_USE_PLATFORM_VERSION).toBe("1");
    }
    expect(helper(true, "linux").FLEET_COMPUTER_USE_HELPER).toBeUndefined();
    expect(helper(true, "linux").FLEET_COMPUTER_USE_PLATFORM_VERSION).toBeUndefined();
  });

  it("selects the Windows computer use helper by native OS architecture across development and packaged layouts", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-desktop-helper-win-"));
    TEMP_DIRS.push(root);
    const resourceRoot = path.join(root, "runtime", "fleet-console");
    const resourcesPath = path.join(root, "Fleet Console", "resources");
    const devBase = path.join(root, "runtime", "fleet-desktop", "dist", "helpers");
    const packagedBase = path.resolve(resourcesPath, "..", "helpers");
    const layouts = [
      {
        isPackaged: false,
        x64: path.join(devBase, "fleet-computer-use", "fleet-computer-use.exe"),
        arm64: path.join(devBase, "fleet-computer-use-arm64", "fleet-computer-use.exe"),
      },
      {
        isPackaged: true,
        x64: path.join(packagedBase, "fleet-computer-use", "fleet-computer-use.exe"),
        arm64: path.join(packagedBase, "fleet-computer-use-arm64", "fleet-computer-use.exe"),
      },
    ] as const;

    const emulatedArm64Env = {
      FLEET_DATA_DIR: root,
      PROCESSOR_ARCHITECTURE: "AMD64",
      FLEET_COMPUTER_USE_HELPER: "C:\\untrusted\\inherited.exe",
      FLEET_COMPUTER_USE_PLATFORM_VERSION: "1",
    };
    const x64Env = {
      FLEET_DATA_DIR: root,
      // Electron's IsWow64Process2 signal must override spoofed or inherited processor env vars.
      PROCESSOR_ARCHITECTURE: "ARM64",
      PROCESSOR_ARCHITEW6432: "ARM64",
      FLEET_COMPUTER_USE_HELPER: "C:\\untrusted\\inherited.exe",
      FLEET_COMPUTER_USE_PLATFORM_VERSION: "1",
    };

    const helper = (
      isPackaged: boolean,
      options: {
        readonly platform?: NodeJS.Platform;
        readonly arch?: NodeJS.Architecture;
        readonly runningUnderARM64Translation?: boolean;
        readonly env?: NodeJS.ProcessEnv;
      } = {},
    ) => createDesktopEnvironment(root, "1.23.0", resourceRoot, isPackaged, options.env ?? emulatedArm64Env, {
      platform: options.platform ?? "win32",
      arch: options.arch ?? "x64",
      runningUnderARM64Translation: options.runningUnderARM64Translation,
      resourcesPath,
    }).serviceEnv;

    expect(helper(false, { runningUnderARM64Translation: false }).FLEET_COMPUTER_USE_HELPER).toBeUndefined();
    expect(helper(true, { runningUnderARM64Translation: true }).FLEET_COMPUTER_USE_PLATFORM_VERSION).toBeUndefined();

    for (const { isPackaged, x64, arm64 } of layouts) {
      // Only the x64 helper is present: x64 Windows selects it, ARM64 Windows refuses to fall back to emulated x64.
      fs.mkdirSync(path.dirname(x64), { recursive: true });
      fs.writeFileSync(x64, "", { mode: 0o700 });
      const x64Marker = path.join(path.dirname(x64), "computer-use-platform-version");
      expect(helper(isPackaged, { runningUnderARM64Translation: false, env: x64Env }).FLEET_COMPUTER_USE_HELPER).toBe(path.resolve(x64));
      expect(helper(isPackaged, { runningUnderARM64Translation: false, env: x64Env }).FLEET_COMPUTER_USE_PLATFORM_VERSION).toBeUndefined();
      fs.writeFileSync(x64Marker, "2\n");
      expect(helper(isPackaged, { runningUnderARM64Translation: false, env: x64Env }).FLEET_COMPUTER_USE_PLATFORM_VERSION).toBeUndefined();
      fs.writeFileSync(x64Marker, "1\n");
      expect(helper(isPackaged, { runningUnderARM64Translation: false, env: x64Env }).FLEET_COMPUTER_USE_PLATFORM_VERSION).toBe("1");
      expect(helper(isPackaged, { runningUnderARM64Translation: true, env: emulatedArm64Env }).FLEET_COMPUTER_USE_HELPER).toBeUndefined();

      // Once the sibling arm64 helper exists, x64 Desktop under ARM64 translation selects it and reads only its own marker.
      fs.mkdirSync(path.dirname(arm64), { recursive: true });
      fs.writeFileSync(arm64, "", { mode: 0o700 });
      const arm64Marker = path.join(path.dirname(arm64), "computer-use-platform-version");
      expect(helper(isPackaged, { runningUnderARM64Translation: true, env: emulatedArm64Env }).FLEET_COMPUTER_USE_HELPER).toBe(path.resolve(arm64));
      expect(helper(isPackaged, { runningUnderARM64Translation: true, env: emulatedArm64Env }).FLEET_COMPUTER_USE_PLATFORM_VERSION).toBeUndefined();
      fs.writeFileSync(arm64Marker, "2\n");
      expect(helper(isPackaged, { runningUnderARM64Translation: true, env: emulatedArm64Env }).FLEET_COMPUTER_USE_PLATFORM_VERSION).toBeUndefined();
      fs.writeFileSync(arm64Marker, "1\n");
      expect(helper(isPackaged, { runningUnderARM64Translation: true, env: emulatedArm64Env }).FLEET_COMPUTER_USE_PLATFORM_VERSION).toBe("1");

      // Native arm64 process on ARM64 Windows also selects the arm64 helper, while x64 Windows keeps the x64 helper.
      expect(helper(isPackaged, { arch: "arm64", runningUnderARM64Translation: false, env: emulatedArm64Env }).FLEET_COMPUTER_USE_HELPER).toBe(path.resolve(arm64));
      expect(helper(isPackaged, { arch: "x64", runningUnderARM64Translation: false, env: x64Env }).FLEET_COMPUTER_USE_HELPER).toBe(path.resolve(x64));

      // Verify the hydrated boot path that main.ts calls feeds the selected helper straight into computerUseHelperConfiguration.
      const hydratedArm64 = await createHydratedDesktopEnvironment(root, "1.23.0", resourceRoot, isPackaged, emulatedArm64Env, {
        platform: "win32",
        arch: "x64",
        runningUnderARM64Translation: true,
        resourcesPath,
      });
      const hydratedX64 = await createHydratedDesktopEnvironment(root, "1.23.0", resourceRoot, isPackaged, x64Env, {
        platform: "win32",
        arch: "x64",
        runningUnderARM64Translation: false,
        resourcesPath,
      });
      expect(computerUseHelperConfiguration(hydratedArm64.serviceEnv, !isPackaged)).toMatchObject({
        executable: path.resolve(arm64),
        platformVersion: 1,
      });
      expect(computerUseHelperConfiguration(hydratedX64.serviceEnv, !isPackaged)).toMatchObject({
        executable: path.resolve(x64),
        platformVersion: 1,
      });
    }

    // x64 Windows must never select the arm64 helper when the x64 folder is absent.
    fs.rmSync(path.dirname(layouts[1].x64), { recursive: true, force: true });
    expect(helper(true, { runningUnderARM64Translation: false, env: x64Env }).FLEET_COMPUTER_USE_HELPER).toBeUndefined();

    // Non-Electron fallback uses Windows processor env vars only when the translation flag is omitted.
    expect(resolveWindowsComputerUseHelperArch({ arch: "x64", env: { PROCESSOR_ARCHITEW6432: "arm64" } })).toBe("arm64");
    expect(resolveWindowsComputerUseHelperArch({ arch: "x64", env: { PROCESSOR_ARCHITECTURE: "AMD64" } })).toBe("x64");
    expect(helper(true, { platform: "linux", runningUnderARM64Translation: true }).FLEET_COMPUTER_USE_HELPER).toBeUndefined();
  });

  it("rejects a relative isolation override instead of silently using the real user root", () => {
    const worktree = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-desktop-relative-"));
    TEMP_DIRS.push(worktree);
    const resourceRoot = path.join(worktree, "runtime", "fleet-console");

    expect(() => createDesktopEnvironment(path.join(worktree, "user-data"), "1.23.0", resourceRoot, false, { FLEET_DESKTOP_DATA_DIR: ".fleet/isolated/desktop" }))
      .toThrow("desktop_data_dir_must_be_absolute");
  });

  it("rejects relative packaged Console directory overrides", () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-desktop-relative-dir-"));
    TEMP_DIRS.push(userDataDir);

    expect(() => createDesktopEnvironment(userDataDir, "1.23.0", "/packaged/resources/sidecar/fleet-console", true, { fleet_console_dir: "relative-console" })).toThrow("desktop_console_dir_must_be_absolute");
  });

  it("keeps browser profiles inside userData except on Windows, where roaming userData is avoided", () => {
    const userData = path.join(os.tmpdir(), "fleet-desktop-userdata");
    const fleetRoot = path.join(os.tmpdir(), "fleet-desktop-fleet");
    expect(resolveBrowserProfileRoot(userData, true, {}, "darwin")).toBe(path.join(userData, "browser-profiles"));
    expect(resolveBrowserProfileRoot(userData, false, { FLEET_DATA_DIR: fleetRoot }, "darwin")).toBe(path.join(userData, "browser-profiles"));
    expect(resolveBrowserProfileRoot(userData, false, { FLEET_DATA_DIR: fleetRoot }, "win32")).toBe(path.join(fleetRoot, "desktop", "browser-profiles"));
    // 패키지된 앱은 격리 지정에도 userData 를 옮기지 않으므로, 지정된 자리를 써야 사람의 실제 프로필과 섞이지 않는다.
    expect(resolveBrowserProfileRoot(userData, true, { FLEET_DATA_DIR: fleetRoot }, "darwin")).toBe(path.join(fleetRoot, "desktop", "browser-profiles"));
    expect(resolveBrowserProfileRoot(userData, true, { FLEET_DESKTOP_DATA_DIR: fleetRoot }, "darwin")).toBe(path.join(fleetRoot, "browser-profiles"));
  });

  it("moves a packaged legacy profile root once and refuses isolated or unpackaged runs", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-desktop-profile-move-"));
    TEMP_DIRS.push(root);
    const legacy = path.join(root, "legacy");
    const target = path.join(root, "user-data", "browser-profiles");
    fs.mkdirSync(path.join(legacy, "default"), { recursive: true });
    fs.writeFileSync(path.join(legacy, "default", "marker.txt"), "keep");

    expect(migrateLegacyBrowserProfileRoot({ targetRoot: target, legacyRoot: legacy, isPackaged: false })).toBe("skipped");
    expect(fs.existsSync(path.join(legacy, "default", "marker.txt"))).toBe(true);
    expect(migrateLegacyBrowserProfileRoot({ targetRoot: target, legacyRoot: legacy, isPackaged: true, env: { FLEET_DATA_DIR: root } })).toBe("skipped");
    expect(migrateLegacyBrowserProfileRoot({ targetRoot: target, legacyRoot: legacy, isPackaged: true, env: { FLEET_DESKTOP_DATA_DIR: root } })).toBe("skipped");
    expect(fs.existsSync(path.join(legacy, "default", "marker.txt"))).toBe(true);

    expect(migrateLegacyBrowserProfileRoot({ targetRoot: target, legacyRoot: legacy, isPackaged: true, env: {} })).toBe("moved");
    expect(fs.readFileSync(path.join(target, "default", "marker.txt"), "utf8")).toBe("keep");
    expect(fs.existsSync(legacy)).toBe(false);
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, "other.txt"), "nope");
    expect(migrateLegacyBrowserProfileRoot({ targetRoot: target, legacyRoot: legacy, isPackaged: true, env: {} })).toBe("occupied");
    expect(fs.existsSync(path.join(target, "other.txt"))).toBe(false);

    const legacyFail = path.join(root, "legacy-fail");
    const targetFail = path.join(root, "user-data-fail", "browser-profiles");
    fs.mkdirSync(path.join(legacyFail, "default"), { recursive: true });
    fs.writeFileSync(path.join(legacyFail, "default", "marker.txt"), "keep");
    const exdev = Object.assign(new Error("cross device"), { code: "EXDEV" });
    expect(() => migrateLegacyBrowserProfileRoot({
      targetRoot: targetFail,
      legacyRoot: legacyFail,
      isPackaged: true,
      env: {},
      renameDirectory: () => { throw exdev; },
      copyDirectory: (_from, to) => {
        fs.mkdirSync(to, { recursive: true });
        fs.writeFileSync(path.join(to, "partial.txt"), "partial");
        throw Object.assign(new Error("copy failed"), { code: "EIO" });
      },
    })).toThrow(/copy failed/);
    expect(fs.readFileSync(path.join(legacyFail, "default", "marker.txt"), "utf8")).toBe("keep");
    expect(fs.existsSync(targetFail)).toBe(false);
    expect(fs.existsSync(`${path.dirname(targetFail)}/${path.basename(targetFail)}.partial`)).toBe(false);
  });

  it("sanitizes case-insensitive Electron, Node, and Desktop control keys", () => {
    expect(sanitizeEnvironment({ Electron_No_Asar: "1", node_options: "--inspect", FLEET_CONSOLE_DIR: "/console", Fleet_Console_Owner_Id: "owner", PRESERVED: "yes" })).toEqual({ PRESERVED: "yes" });
  });

  it("defaults the sidecar service environment to trust the OS CA store", () => {
    const worktree = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-desktop-system-ca-"));
    TEMP_DIRS.push(worktree);
    const resourceRoot = path.join(worktree, "runtime", "fleet-console");
    const environment = createDesktopEnvironment(path.join(worktree, "user-data"), "1.23.0", resourceRoot, false, {});
    expect(environment.serviceEnv.NODE_USE_SYSTEM_CA).toBe("1");
  });

  it("preserves explicit NODE_USE_SYSTEM_CA values case-insensitively and deduplicates prepended PATH entries", () => {
    expect(withNodeSystemCa({})).toEqual({ NODE_USE_SYSTEM_CA: "1" });
    expect(withNodeSystemCa({ NODE_USE_SYSTEM_CA: "0" })).toEqual({ NODE_USE_SYSTEM_CA: "0" });
    expect(withNodeSystemCa({ node_use_system_ca: "0" })).toEqual({ node_use_system_ca: "0" });

    expect(
      prependPathEntries({ PATH: "/usr/bin:/opt/bin" }, ["/opt/bin", "/usr/local/bin", ""], { platform: "darwin" }).PATH,
    ).toBe("/opt/bin:/usr/local/bin:/usr/bin");

    const winEnv = prependPathEntries(
      { Path: "C:\\Windows\\System32;C:\\Tools", PATH: "C:\\IgnoredDup" },
      ["c:\\tools", "C:\\Fleet\\bin"],
      { platform: "win32" },
    );
    expect(winEnv.Path).toBe("c:\\tools;C:\\Fleet\\bin;C:\\Windows\\System32");
    expect("PATH" in winEnv).toBe(false);
  });
});
