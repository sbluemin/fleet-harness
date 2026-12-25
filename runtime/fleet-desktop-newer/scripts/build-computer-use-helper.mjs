import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { codesignWithFallback, designatedRequirementArgs, resolveDevCodesignIdentity, runCodesign } from "./dev-codesign.mjs";

const desktopNewerDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const nativeCache = process.env.FLEET_DESKTOP_NATIVE_CACHE;

if (process.platform === "win32") {
  buildWindowsHelper();
  process.exit(0);
}

if (process.platform !== "darwin") {
  process.stdout.write("[build-computer-use-helper] skipping on unsupported platform\n");
  process.exit(0);
}

const helperSourceDir = resolve(desktopNewerDir, "..", "fleet-desktop", "native", "computer-use");
const scratchPath = join(desktopNewerDir, ".stage", "computer-use-build");
const appBundle = join(desktopNewerDir, "dist", "helpers", "Fleet Computer Use.app");
const executableName = "fleet-computer-use";
const helperBundleId = "com.dotobokuri.fleet-console-newer.computer-use";

if (!existsSync(join(helperSourceDir, "Package.swift"))) {
  throw new Error(`Swift Computer Use helper source not found: ${helperSourceDir}`);
}

const arch = process.arch === "x64" ? "x86_64" : "arm64";
const swiftArgs = ["build", "-c", "release", "--arch", arch, "--scratch-path", scratchPath];
const cachedExecutable = nativeCache ? join(nativeCache, executableName) : null;
let compiled = cachedExecutable && existsSync(cachedExecutable) ? cachedExecutable : null;

if (compiled) {
  process.stdout.write("[build-computer-use-helper] using cached executable\n");
} else {
  mkdirSync(scratchPath, { recursive: true });
  execFileSync("/usr/bin/swift", swiftArgs, { cwd: helperSourceDir, stdio: "inherit" });
  const binPath = execFileSync("/usr/bin/swift", [...swiftArgs, "--show-bin-path"], {
    cwd: helperSourceDir,
    encoding: "utf8",
  }).trim();
  compiled = join(binPath, executableName);
  if (cachedExecutable) {
    mkdirSync(nativeCache, { recursive: true });
    copyFileSync(compiled, cachedExecutable);
  }
}

const contents = join(appBundle, "Contents");
rmSync(appBundle, { recursive: true, force: true });
mkdirSync(join(contents, "MacOS"), { recursive: true });
mkdirSync(join(contents, "Resources"), { recursive: true });
copyFileSync(compiled, join(contents, "MacOS", executableName));
writeFileSync(
  join(contents, "Info.plist"),
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${helperBundleId}</string>
  <key>CFBundleExecutable</key><string>${executableName}</string>
  <key>CFBundleName</key><string>Fleet Computer Use</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
</dict></plist>
`,
);
writeFileSync(join(contents, "Resources", "computer-use-platform-version"), "1\n");

const choice = await resolveDevCodesignIdentity();
await codesignWithFallback(
  "Fleet Computer Use helper",
  choice,
  async (identity) => {
    const args = [
      "--force",
      "--sign",
      identity,
      "--timestamp=none",
      "--identifier",
      helperBundleId,
      ...designatedRequirementArgs(identity, helperBundleId),
      appBundle,
    ];
    await runCodesign(args);
  },
  (message) => process.stdout.write(`${message}\n`),
  { fixedRequirement: true },
);

/** Windows .NET helper: self-contained single-file x64 and arm64 binaries + platform ABI marker. */
function buildWindowsHelper() {
  const project = resolve(
    desktopNewerDir,
    "..",
    "fleet-desktop",
    "native",
    "computer-use-windows",
    "Helper",
    "FleetComputerUse.Helper.csproj",
  );
  const required = process.env.FLEET_REQUIRE_COMPUTER_USE_HELPER === "1";
  const skip = (reason) => {
    if (required) throw new Error(reason);
    process.stdout.write(`[build-computer-use-helper] warning: skipping Windows helper: ${reason}\n`);
  };
  if (spawnSync("dotnet", ["--version"], { stdio: "ignore", shell: false }).status !== 0) {
    return skip("dotnet SDK (10.x) was not found on PATH");
  }
  if (!existsSync(project)) {
    return skip(`Windows Computer Use helper project is missing: ${project}`);
  }
  for (const target of [
    { runtimeIdentifier: "win-x64", directoryName: "fleet-computer-use" },
    { runtimeIdentifier: "win-arm64", directoryName: "fleet-computer-use-arm64" },
  ]) {
    const output = join(desktopNewerDir, "dist", "helpers", target.directoryName);
    const cached = nativeCache ? join(nativeCache, target.directoryName) : null;
    rmSync(output, { recursive: true, force: true });
    if (cached && existsSync(join(cached, "fleet-computer-use.exe"))) {
      process.stdout.write(`[build-computer-use-helper] using cached Windows helper (${target.runtimeIdentifier})\n`);
      cpSync(cached, output, { recursive: true });
      if (!existsSync(join(output, "computer-use-platform-version"))) {
        writeFileSync(join(output, "computer-use-platform-version"), "1\n");
      }
      continue;
    }
    mkdirSync(output, { recursive: true });
    execFileSync(
      "dotnet",
      [
        "publish",
        project,
        "-c",
        "Release",
        "-r",
        target.runtimeIdentifier,
        "--self-contained",
        "true",
        "-p:PublishSingleFile=true",
        "-p:DebugType=None",
        "-o",
        output,
      ],
      { stdio: "inherit" },
    );
    if (!existsSync(join(output, "fleet-computer-use.exe"))) {
      throw new Error(`dotnet publish (${target.runtimeIdentifier}) did not produce fleet-computer-use.exe in ${output}`);
    }
    writeFileSync(join(output, "computer-use-platform-version"), "1\n");
    if (cached) {
      mkdirSync(cached, { recursive: true });
      cpSync(output, cached, { recursive: true });
    }
  }
}
