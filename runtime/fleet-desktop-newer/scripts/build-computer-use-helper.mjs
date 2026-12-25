import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { codesignWithFallback, designatedRequirementArgs, resolveDevCodesignIdentity, runCodesign } from "./dev-codesign.mjs";

const desktopNewerDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const helperSourceDir = resolve(desktopNewerDir, "..", "fleet-desktop", "native", "computer-use");
const scratchPath = join(desktopNewerDir, ".stage", "computer-use-build");
const appBundle = join(desktopNewerDir, "dist", "helpers", "Fleet Computer Use.app");
const executableName = "fleet-computer-use";
const helperBundleId = "com.dotobokuri.fleet-console-newer.computer-use";
const nativeCache = process.env.FLEET_DESKTOP_NATIVE_CACHE;

if (process.platform !== "darwin") {
  process.stdout.write("[build-computer-use-helper] skipping on non-darwin platform\n");
  process.exit(0);
}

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
