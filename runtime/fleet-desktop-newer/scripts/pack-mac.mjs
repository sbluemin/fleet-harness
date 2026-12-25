import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  codesignWithFallback,
  designatedRequirementArgs,
  resolveDevCodesignIdentity,
  runCodesign,
} from "./dev-codesign.mjs";

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const allowed = new Set(["--skip-cargo", "--debug", "--allow-missing-screen", "--zip", "--dev"]);
for (const arg of args) {
  if (!allowed.has(arg)) {
    throw new Error("Usage: node scripts/pack-mac.mjs [--skip-cargo] [--debug] [--allow-missing-screen] [--zip] [--dev]");
  }
}

if (process.platform !== "darwin") {
  throw new Error("pack-mac.mjs supports macOS only");
}

const isDevBundle = args.has("--dev");
const pkg = JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8"));
const version = pkg.version;
const productName = "Fleet Console Newer";
const bundleId = "com.dotobokuri.fleet-console-newer";
const helperBundleId = "com.dotobokuri.fleet-console-newer.computer-use";
const executableName = "fleet-desktop-newer";

// Matches /Applications/Fleet Console.app/Contents/Resources/*.lproj so macOS AppKit localizes
// system-injected menu items (e.g. Korean "전체 화면 시작 ⌃⌘F", Writing Tools) to the user's locale.
const BUNDLE_LOCALIZATIONS = [
  "af", "am", "ar", "bg", "bn", "ca", "cs", "da", "de", "el",
  "en", "en_GB", "es", "es_419", "et", "fa", "fi", "fil", "fr", "gu",
  "he", "hi", "hr", "hu", "id", "it", "ja", "kn", "ko", "lt",
  "lv", "ml", "mr", "ms", "nb", "nl", "pl", "pt_BR", "pt_PT", "ro",
  "ru", "sk", "sl", "sr", "sv", "sw", "ta", "te", "th", "tr",
  "uk", "ur", "vi", "zh_CN", "zh_TW",
];

const distDir = join(desktopDir, "dist");
const requiredResources = [
  "shim.js",
  join("entry", "index.html"),
  join("entry", "entry.css"),
  join("build", "node-runtime.json"),
  join("build", "icon.png"),
  join("build", "icon.icns"),
  join("build", "tray.png"),
  join("build", "tray@2x.png"),
  join("fleet-chrome", "relay.mjs"),
  join("fleet-chrome-extension", "manifest.json"),
];
for (const rel of requiredResources) {
  if (!existsSync(join(distDir, rel))) {
    throw new Error(`Missing dist resource: dist/${rel}. Run \`pnpm build\` first.`);
  }
}
const hasScreen = existsSync(join(distDir, "screen", "index.html"));
if (!hasScreen && !args.has("--allow-missing-screen")) {
  throw new Error("Missing dist/screen/index.html. Run `pnpm build` (or pass --allow-missing-screen for skeleton bundle).");
}
const helperSrc = join(distDir, "helpers", "Fleet Computer Use.app");
if (!existsSync(join(helperSrc, "Contents", "MacOS", "fleet-computer-use"))) {
  throw new Error("Missing dist/helpers/Fleet Computer Use.app. Run `pnpm build` first.");
}

const cargoBin = join(homedir(), ".cargo", "bin");
const cargoEnv = {
  ...process.env,
  PATH: process.env.PATH?.includes(cargoBin) ? process.env.PATH : `${cargoBin}:${process.env.PATH ?? ""}`,
};
const profile = args.has("--debug") || isDevBundle ? "debug" : "release";
if (!args.has("--skip-cargo")) {
  const cargoArgs = ["build", "--manifest-path", join(desktopDir, "src-tauri", "Cargo.toml")];
  if (profile === "release") cargoArgs.push("--release");
  const build = spawnSync("cargo", cargoArgs, { cwd: desktopDir, env: cargoEnv, stdio: "inherit" });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

const binarySrc = join(desktopDir, "src-tauri", "target", profile, executableName);
if (!existsSync(binarySrc)) {
  throw new Error(`Compiled binary not found: ${binarySrc}`);
}

const outputDir = isDevBundle ? join(desktopDir, ".stage", "dev-app") : join(desktopDir, "release");
const appBundle = join(outputDir, `${productName}.app`);
const contents = join(appBundle, "Contents");
const macosDir = join(contents, "MacOS");
const resourcesDir = join(contents, "Resources");
const helpersDir = join(contents, "Helpers");

rmSync(appBundle, { recursive: true, force: true });
mkdirSync(macosDir, { recursive: true });
mkdirSync(resourcesDir, { recursive: true });
mkdirSync(helpersDir, { recursive: true });

copyFileSync(binarySrc, join(macosDir, executableName));
writeFileSync(join(contents, "PkgInfo"), "APPL????");
writeFileSync(join(contents, "Info.plist"), renderInfoPlist({ productName, bundleId, executableName, version }));

// Populate *.lproj directories so macOS recognizes supported localizations for system menu items.
for (const locale of BUNDLE_LOCALIZATIONS) {
  mkdirSync(join(resourcesDir, `${locale}.lproj`), { recursive: true });
}
if (isDevBundle) {
  // core/env.rs marks bundled apps with Contents/Resources/development as packaged=false.
  writeFileSync(join(resourcesDir, "development"), "1\n");
}

// Contents/Resources matches core/env.rs: screen/, shim.js, entry/, build/, fleet-chrome/, fleet-chrome-extension/, plus icon.icns.
copyFileSync(join(distDir, "build", "icon.icns"), join(resourcesDir, "icon.icns"));
copyFileSync(join(distDir, "shim.js"), join(resourcesDir, "shim.js"));
cpSync(join(distDir, "entry"), join(resourcesDir, "entry"), { recursive: true });
cpSync(join(distDir, "build"), join(resourcesDir, "build"), { recursive: true });
cpSync(join(distDir, "fleet-chrome"), join(resourcesDir, "fleet-chrome"), { recursive: true });
cpSync(join(distDir, "fleet-chrome-extension"), join(resourcesDir, "fleet-chrome-extension"), { recursive: true });
if (hasScreen) {
  cpSync(join(distDir, "screen"), join(resourcesDir, "screen"), { recursive: true });
} else {
  mkdirSync(join(resourcesDir, "screen"), { recursive: true });
  process.stdout.write("[pack-mac] warning: dist/screen/index.html missing; created empty Contents/Resources/screen/\n");
}

// Contents/Helpers matches core/env.rs.
const helperDest = join(helpersDir, "Fleet Computer Use.app");
cpSync(helperSrc, helperDest, { recursive: true });

// Sign inside-out: helper first, then outer app bundle. Never install to /Applications or register in LaunchServices.
const entitlements = join(desktopDir, "build", "entitlements.mac.plist");
const choice = await resolveDevCodesignIdentity();

await codesignWithFallback(
  "Fleet Computer Use helper (packaged)",
  choice,
  async (identity) => {
    const signArgs = [
      "--force",
      "--sign",
      identity,
      "--timestamp=none",
      "--identifier",
      helperBundleId,
      ...(identity !== "-" ? ["--options", "runtime"] : []),
      ...designatedRequirementArgs(identity, helperBundleId),
      "--entitlements",
      entitlements,
      helperDest,
    ];
    await runCodesign(signArgs);
  },
  (message) => process.stdout.write(`[pack-mac] ${message}\n`),
  { fixedRequirement: true },
);

await codesignWithFallback(
  `${productName}.app`,
  choice,
  async (identity) => {
    const signArgs = [
      "--force",
      "--sign",
      identity,
      "--timestamp=none",
      "--identifier",
      bundleId,
      ...(identity !== "-" ? ["--options", "runtime"] : []),
      ...designatedRequirementArgs(identity, bundleId),
      "--entitlements",
      entitlements,
      appBundle,
    ];
    await runCodesign(signArgs);
  },
  (message) => process.stdout.write(`[pack-mac] ${message}\n`),
  { fixedRequirement: true },
);

await runCodesign(["--verify", "--deep", "--strict", appBundle]);
const verifyDetails = await runCodesign(["-dvv", appBundle]);
process.stdout.write(`[pack-mac] verified: ${appBundle}\n`);
for (const line of String(verifyDetails.stderr ?? "").split("\n")) {
  if (/^(Identifier|Format|Authority|Signature|TeamIdentifier|Runtime Version)=/.test(line)) {
    process.stdout.write(`[pack-mac]   ${line}\n`);
  }
}

// Ensure LaunchServices does not retain any registration for this build artifact.
unregisterLaunchServices(appBundle);
unregisterLaunchServices(helperDest);

if (args.has("--zip") && !isDevBundle) {
  const arch = process.arch === "x64" ? "x64" : "arm64";
  const zipPath = join(outputDir, `Fleet-Console-Newer-${version}-mac-${arch}.zip`);
  rmSync(zipPath, { force: true });
  execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", appBundle, zipPath], { stdio: "inherit" });
  process.stdout.write(`[pack-mac] archive: ${zipPath}\n`);
}

function unregisterLaunchServices(targetPath) {
  const lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
  if (!existsSync(lsregister)) return;
  spawnSync(lsregister, ["-u", targetPath], { stdio: "ignore" });
}

function renderInfoPlist({ productName: name, bundleId: id, executableName: execName, version: ver }) {
  const localizationsXml = BUNDLE_LOCALIZATIONS
    .map((locale) => `    <string>${escapeXml(locale)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>${escapeXml(name)}</string>
  <key>CFBundleExecutable</key>
  <string>${escapeXml(execName)}</string>
  <key>CFBundleIconFile</key>
  <string>icon.icns</string>
  <key>CFBundleIdentifier</key>
  <string>${escapeXml(id)}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleLocalizations</key>
  <array>
${localizationsXml}
  </array>
  <key>CFBundleName</key>
  <string>${escapeXml(name)}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${escapeXml(ver)}</string>
  <key>CFBundleVersion</key>
  <string>${escapeXml(ver)}</string>
  <key>LSApplicationCategoryType</key>
  <string>public.app-category.developer-tools</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSHumanReadableCopyright</key>
  <string>Copyright © 2026 Fleet Console</string>
  <key>NSPrefersDisplaySafeAreaCompatibilityMode</key>
  <false/>
  <key>NSPrincipalClass</key>
  <string>NSApplication</string>
  <key>NSQuitAlwaysKeepsWindows</key>
  <false/>
  <key>NSRequiresAquaSystemAppearance</key>
  <false/>
  <key>NSSupportsAutomaticGraphicsSwitching</key>
  <true/>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleTypeRole</key>
      <string>Editor</string>
      <key>CFBundleURLName</key>
      <string>Fleet Console access link</string>
      <key>CFBundleURLSchemes</key>
      <array>
        <string>fleet</string>
      </array>
    </dict>
  </array>
</dict>
</plist>
`;
}

function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&apos;" })[ch]);
}
