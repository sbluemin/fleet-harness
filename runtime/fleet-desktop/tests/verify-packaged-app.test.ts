import { createPackage } from "@electron/asar";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { finished } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("release package verification", () => {
  it("rejects unsupported desktop packaging platforms including implicit Linux targets", async () => {
    const verifier = await import(pathToFileURL(path.join(desktopRoot, "scripts", "verify-packaged-app.mjs")).href);
    await expect(verifier.verifyPackagedApplication(desktopRoot, "linux")).rejects.toThrow("Unsupported Fleet Console Desktop platform: linux");
    await expect(verifier.default({ electronPlatformName: "linux", appOutDir: desktopRoot })).rejects.toThrow("Unsupported Fleet Console Desktop platform: linux");
  });

  it("targets the macOS Electron Framework binary for fuse apply and assertion", async () => {
    const verifier = await readFile(path.join(desktopRoot, "scripts", "verify-packaged-app.mjs"), "utf8");
    // macOS fuse 와이어는 런처가 아니라 프레임워크 바이너리에 있다 — 하드닝 적용/검증이 프레임워크를 겨냥해야 한다.
    expect(verifier).toContain('"Electron Framework.framework", "Versions", "A", "Electron Framework"');
    expect(verifier).toContain("await flipFuses(application.fuseBinary,");
    expect(verifier).toContain("await assertFuses(application.fuseBinary);");
  });

  it("requires an executable Computer Use helper in the macOS bundle and the app's signing team for it", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "fleet-cu-helper-"));
    const appBundle = path.join(directory, "Fleet Console.app");
    const macos = path.join(appBundle, "Contents", "Helpers", "Fleet Computer Use.app", "Contents", "MacOS");
    const helper = path.join(macos, "fleet-computer-use");
    try {
      const verifier = await import(pathToFileURL(path.join(desktopRoot, "scripts", "verify-packaged-app.mjs")).href);
      await expect(verifier.assertMacComputerUseHelper(appBundle)).rejects.toThrow("Computer Use helper is missing or not executable");
      await mkdir(macos, { recursive: true });
      await writeFile(helper, "#!/bin/sh\n");
      // Windows NTFS does not persist POSIX execute bits via chmod(0o755), so
      // keep the real chmod/stat check on POSIX and overlay only the mode bit on win32.
      const statWithMode = (mode: number) => async (target: string) => {
        const info = await stat(target);
        return { isFile: () => info.isFile(), mode };
      };
      await chmod(helper, 0o644);
      const nonExecOptions = process.platform === "win32" ? { statFile: statWithMode(0o100644) } : undefined;
      await expect(verifier.assertMacComputerUseHelper(appBundle, nonExecOptions)).rejects.toThrow("Computer Use helper is missing or not executable");
      await chmod(helper, 0o755);
      const execOptions = process.platform === "win32" ? { statFile: statWithMode(0o100755) } : undefined;
      await expect(verifier.assertMacComputerUseHelper(appBundle, execOptions)).rejects.toThrow("platform ABI marker is missing or incompatible");
      const resources = path.resolve(macos, "../Resources");
      await mkdir(resources);
      await writeFile(path.join(resources, "computer-use-platform-version"), "1\n");
      await expect(verifier.assertMacComputerUseHelper(appBundle, execOptions)).resolves.toBeUndefined();
      expect(verifier.macSigningTeam("Authority=Developer ID Application: Fleet (ABCDE12345)\nTeamIdentifier=ABCDE12345\n")).toBe("ABCDE12345");
      expect(verifier.macSigningTeam("Signature=adhoc\nTeamIdentifier=not set\n")).toBeNull();
      const source = await readFile(path.join(desktopRoot, "scripts", "verify-packaged-app.mjs"), "utf8");
      expect(source).toContain('if (platform === "darwin") await assertMacComputerUseHelper(application.appBundle);');
      expect(source).toContain("macSigningTeam(helperSignature) !== team");
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("requires both x64 and arm64 Windows Computer Use helpers with matching PE architectures and ABI markers", async () => {
    const appDirectory = await mkdtemp(path.join(os.tmpdir(), "fleet-cu-helper-win-"));
    const x64Folder = path.join(appDirectory, "helpers", "fleet-computer-use");
    const arm64Folder = path.join(appDirectory, "helpers", "fleet-computer-use-arm64");
    const peHeader = (machine: number) => {
      const buffer = Buffer.alloc(0x40);
      buffer.write("MZ", 0, "ascii");
      buffer.writeUInt32LE(0x20, 0x3c);
      buffer.write("PE\0\0", 0x20, "ascii");
      buffer.writeUInt16LE(machine, 0x24);
      return buffer;
    };
    try {
      const verifier = await import(pathToFileURL(path.join(desktopRoot, "scripts", "verify-packaged-app.mjs")).href);
      await expect(verifier.assertWindowsComputerUseHelper(appDirectory)).rejects.toThrow("Computer Use helper (x64) is missing");
      await mkdir(x64Folder, { recursive: true });
      await writeFile(path.join(x64Folder, "fleet-computer-use.exe"), "#!/bin/sh\n");
      await expect(verifier.assertWindowsComputerUseHelper(appDirectory)).rejects.toThrow("not a Windows executable");
      await writeFile(path.join(x64Folder, "fleet-computer-use.exe"), Buffer.from("MZ\0\0"));
      await expect(verifier.assertWindowsComputerUseHelper(appDirectory)).rejects.toThrow("not a valid PE executable");
      await writeFile(path.join(x64Folder, "fleet-computer-use.exe"), peHeader(0xaa64));
      await expect(verifier.assertWindowsComputerUseHelper(appDirectory)).rejects.toThrow("architecture mismatch: expected win32-x64, received win32-arm64");
      await writeFile(path.join(x64Folder, "fleet-computer-use.exe"), peHeader(0x8664));
      await expect(verifier.assertWindowsComputerUseHelper(appDirectory)).rejects.toThrow("platform ABI marker is missing or incompatible");
      await writeFile(path.join(x64Folder, "computer-use-platform-version"), "1\n");
      await expect(verifier.assertWindowsComputerUseHelper(appDirectory)).rejects.toThrow("Computer Use helper (arm64) is missing");
      await mkdir(arm64Folder, { recursive: true });
      await writeFile(path.join(arm64Folder, "fleet-computer-use.exe"), peHeader(0x8664));
      await expect(verifier.assertWindowsComputerUseHelper(appDirectory)).rejects.toThrow("architecture mismatch: expected win32-arm64, received win32-x64");
      await writeFile(path.join(arm64Folder, "fleet-computer-use.exe"), peHeader(0xaa64));
      await expect(verifier.assertWindowsComputerUseHelper(appDirectory)).rejects.toThrow("platform ABI marker is missing or incompatible");
      await writeFile(path.join(arm64Folder, "computer-use-platform-version"), "1\n");
      await expect(verifier.assertWindowsComputerUseHelper(appDirectory)).resolves.toBeUndefined();
      const source = await readFile(path.join(desktopRoot, "scripts", "verify-packaged-app.mjs"), "utf8");
      expect(source).toContain('if (platform === "win32") await assertWindowsComputerUseHelper(dirname(application.resourcesDirectory));');
      expect(source).toContain("await assertWindowsSignature(helper.executable);");
    } finally {
      await rm(appDirectory, { force: true, recursive: true });
    }
  });

  it.skipIf(process.env.FLEET_TEST_WINDOWS_PACKAGE !== "1")("launches the packaged helper on x64 Windows", async () => {
    expect(process.platform).toBe("win32");
    expect(process.arch).toBe("x64");
    const appRoot = path.join(desktopRoot, "release", "win-unpacked");
    const userData = await mkdtemp(path.join(os.tmpdir(), "fleet-x64-package-"));
    try {
      const { createHydratedDesktopEnvironment } = await import("../src/environment.js");
      const { serviceEnv } = await createHydratedDesktopEnvironment(userData, "test", desktopRoot, true,
        { ...process.env, FLEET_DESKTOP_DATA_DIR: userData, FLEET_DATA_DIR: userData }, { resourcesPath: path.join(appRoot, "resources") });
      const selected = serviceEnv.FLEET_COMPUTER_USE_HELPER;
      expect(selected).toBe(path.join(appRoot, "helpers", "fleet-computer-use", "fleet-computer-use.exe"));
      expect(serviceEnv.FLEET_COMPUTER_USE_PLATFORM_VERSION).toBe("1");
      const request = JSON.stringify({ version: 1, method: "readPermissions", params: {} });
      const child = spawnSync(selected!, ["--platform"], {
        input: String(Buffer.byteLength(request)).padStart(8, "0") + request, encoding: "utf8", timeout: 15000,
      });
      expect(child.error).toBeUndefined();
      expect(child.status).toBe(0);
      expect(JSON.parse(child.stdout)).toMatchObject({ version: 1, ok: true });
      console.log(`Windows x64 packaged helper: ${selected}; PID ${child.pid}; readPermissions succeeded`);
    } finally {
      await rm(userData, { recursive: true, force: true });
    }
  }, 20000);

  it("accepts the expected PE architecture and rejects a mismatched Electron binary", async () => {
    // Windows 실기는 [Unverified]지만 PE 헤더 판독은 fixture로 고정한다.
    const directory = await mkdtemp(path.join(os.tmpdir(), "fleet-electron-arch-"));
    const binary = path.join(directory, "Fleet Console.exe");
    const header = Buffer.alloc(0x40);
    header.write("MZ", 0, "ascii");
    header.writeUInt32LE(0x20, 0x3c);
    header.write("PE\0\0", 0x20, "ascii");
    header.writeUInt16LE(0x8664, 0x24);
    await writeFile(binary, header);
    try {
      const verifier = await import(pathToFileURL(path.join(desktopRoot, "scripts", "verify-packaged-app.mjs")).href);
      await expect(verifier.assertElectronArchitecture(binary, "win32", "x64")).resolves.toBeUndefined();
      await expect(verifier.assertElectronArchitecture(binary, "win32", "arm64")).rejects.toThrow("Electron binary target mismatch");
      expect(verifier.expectedArchitectureFromDirectory(path.join(directory, "win-x64-unpacked", "resources"))).toBe("x64");
      const fallbackExpectedArchitecture = verifier.expectedArchitectureForApplication(path.join(directory, "win-unpacked", "resources"), "win32", { FLEET_DESKTOP_TARGET: "win32-x64" }, "arm64");
      expect(fallbackExpectedArchitecture).toBe("x64");
      await expect(verifier.assertElectronArchitecture(binary, "win32", fallbackExpectedArchitecture)).resolves.toBeUndefined();
      expect(() => verifier.expectedArchitectureForApplication(path.join(directory, "win-unpacked", "resources"), "win32", {}, null)).toThrow("Unable to determine expected Electron architecture");
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("verifies screen bundle entry documents, preload, referenced assets, and zero inline scripts in app.asar", async () => {
    const realEntryHtml = await readFile(path.join(desktopRoot, "assets", "entry", "index.html"), "utf8");
    const baseFiles: Record<string, string> = {
      "dist/assets/entry/index.html": realEntryHtml,
      "dist/assets/entry/entry.css": "",
      "dist/assets/entry/fonts/manrope-latin-wght-normal.woff2": "font",
      "dist/assets/entry/fonts/jetbrains-mono-latin-wght-normal.woff2": "font",
      "dist/build/node-runtime.json": "{}",
      "dist/build/tray.png": "png",
      "dist/build/tray@2x.png": "png",
      "dist/preload/screen.cjs": "module.exports = {};\n",
      "dist/screen/index.html": '<!doctype html><html><head><script src="/theme-boot.js"></script><script type="module" src="/assets/index.js"></script><link rel="stylesheet" href="/assets/index.css"></head><body></body></html>',
      "dist/screen/popup.html": '<!doctype html><html><head><link rel="stylesheet" href="/popup.css"></head><body></body></html>',
      "dist/screen/browser-window.html": '<!doctype html><html><head><script src="/theme-boot.js"></script><script type="module" src="/assets/browserWindow.js"></script></head><body></body></html>',
      "dist/screen/theme-boot.js": "// boot\n",
      "dist/screen/popup.css": "",
      "dist/screen/assets/index.js": "// main\n",
      "dist/screen/assets/index.css": "",
      "dist/screen/assets/browserWindow.js": "// detached\n",
    };

    const assertEntries = (
      verifier: { assertShellOnlyAsarEntries: (paths: Iterable<string>, read: (p: string) => string) => void },
      overrides: Record<string, string | null>,
    ): void => {
      const files: Record<string, string> = { ...baseFiles };
      for (const [key, value] of Object.entries(overrides)) {
        if (value === null) delete files[key];
        else files[key] = value;
      }
      verifier.assertShellOnlyAsarEntries(Object.keys(files), (contractPath) => files[contractPath] ?? "");
    };

    const directory = await mkdtemp(path.join(os.tmpdir(), "fleet-shell-asar-"));
    try {
      const verifier = await import(pathToFileURL(path.join(desktopRoot, "scripts", "verify-packaged-app.mjs")).href);
      // Exercise one real @electron/asar pack + listPackage + extractFile round-trip.
      const stage = path.join(directory, "stage");
      const asarPath = path.join(directory, "app.asar");
      await Promise.all(Object.entries(baseFiles).map(async ([relativePath, content]) => {
        const full = path.join(stage, relativePath);
        await mkdir(path.dirname(full), { recursive: true });
        await writeFile(full, content);
      }));
      // @electron/asar's writeFileListToStream returns `out.end()` synchronously without waiting
      // for the WriteStream to flush/close, so immediate sync reads can observe zero-filled tail
      // bytes under parallel I/O contention unless we wait for the returned stream to finish.
      const asarStream: unknown = await createPackage(stage, asarPath);
      if (asarStream && typeof asarStream === "object" && "writableEnded" in asarStream && typeof (asarStream as { on?: unknown }).on === "function") {
        await finished(asarStream as unknown as NodeJS.WritableStream);
      }
      await expect(verifier.assertShellOnlyAsar(asarPath)).resolves.toBeUndefined();

      // Run all negative contract permutations directly in memory so parallel CI load never trips disk/asar timeouts.
      expect(() => assertEntries(verifier, { "dist/screen/browser-window.html": null })).toThrow("Shell ASAR is missing dist/screen/browser-window.html");
      expect(() => assertEntries(verifier, { "dist/preload/screen.cjs": null })).toThrow("Shell ASAR is missing dist/preload/screen.cjs");
      expect(() => assertEntries(verifier, { "dist/screen/index.html": "<!doctype html><html><head><script>alert(1)</script></head></html>" })).toThrow("contains an inline <script> or <style>");
      expect(() => assertEntries(verifier, { "dist/screen/popup.html": '<!doctype html><html><head><link rel="stylesheet" href="popup.css"></head></html>' })).toThrow("non-absolute asset URL");
      expect(() => assertEntries(verifier, { "dist/screen/assets/index.js": null })).toThrow("references missing ASAR asset: dist/screen/assets/index.js");
      expect(() => assertEntries(verifier, { "dist/screen/index.html": '<!doctype html><html><head><script src="/theme-boot.js"></script></head></html>' })).toThrow("missing a bundled /assets/*.js script");
      expect(() => assertEntries(verifier, { "node_modules/pkg/index.js": "" })).toThrow("forbidden runtime payload");
      expect(() => assertEntries(verifier, { "dist/assets/entry/index.html": `${realEntryHtml}<button id="other">x</button>` })).toThrow("Entry HTML is not passive and scriptless");
      expect(() => assertEntries(verifier, { "dist/assets/entry/index.html": `${realEntryHtml}<button type="button" class="retry-button" id="retry-button" hidden></button>` })).toThrow("Entry HTML is not passive and scriptless");
      expect(() => assertEntries(verifier, { "dist/assets/entry/index.html": realEntryHtml.replace("<body", '<body onclick="alert(1)"') })).toThrow("Entry HTML is not passive and scriptless");
      expect(() => assertEntries(verifier, { "dist/assets/entry/index.html": `${realEntryHtml}<script>alert(1)</script>` })).toThrow("Entry HTML is not passive and scriptless");
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  }, 15_000);
});
