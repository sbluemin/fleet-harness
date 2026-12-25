import { createHash, randomBytes } from "node:crypto";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  codesignWithFallback,
  designatedRequirementArgs,
  parseCodesignIdentities,
  resolveDevCodesignIdentity,
  runCodesign,
  signingEnv,
} from "./dev-codesign.mjs";

const execFileAsync = promisify(execFile);
const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const PRODUCT_NAME = "Fleet";
export const BUNDLE_ID = "com.dotobokuri.fleet-desktop";
export const HELPER_BUNDLE_ID = "com.dotobokuri.fleet-desktop.computer-use";
export const CARGO_BIN_NAME = "fleet-desktop-newer";
export const EXECUTABLE_NAME = "Fleet";
export const MAC_FEED_FILENAME = "latest-fleet-desktop-mac.yml";
export const REQUIRED_RELEASE_SECRETS = [
  "CSC_LINK",
  "CSC_KEY_PASSWORD",
  "APPLE_ID",
  "APPLE_APP_SPECIFIC_PASSWORD",
  "APPLE_TEAM_ID",
];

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

export function validateReleaseSecrets(env = process.env) {
  const missing = REQUIRED_RELEASE_SECRETS.filter((key) => !env[key] || !String(env[key]).trim());
  if (missing.length > 0) {
    throw new Error(
      `Release packaging requires all macOS signing/notarization secrets; missing: ${missing.join(", ")}. Use --dev for a local development bundle.`,
    );
  }
  const teamId = String(env.APPLE_TEAM_ID).trim();
  if (!/^[A-Z0-9]{10}$/.test(teamId)) {
    throw new Error(`APPLE_TEAM_ID must be a 10-character Apple Team ID (got "${teamId}")`);
  }
  return {
    cscLink: String(env.CSC_LINK).trim(),
    cscKeyPassword: String(env.CSC_KEY_PASSWORD),
    appleId: String(env.APPLE_ID).trim(),
    appleAppSpecificPassword: String(env.APPLE_APP_SPECIFIC_PASSWORD).trim(),
    appleTeamId: teamId,
  };
}

export function decodeCscLink(cscLink) {
  const trimmed = String(cscLink ?? "").trim();
  if (!trimmed) throw new Error("CSC_LINK is empty");
  if (trimmed.startsWith("file://")) {
    return readFileSync(fileURLToPath(trimmed));
  }
  if (!trimmed.includes("\n") && existsSync(trimmed)) {
    return readFileSync(trimmed);
  }
  const dataPrefix = /^data:[^;,]+;base64,/i;
  const rawBase64 = trimmed.replace(dataPrefix, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(rawBase64) || rawBase64.length % 4 !== 0) {
    throw new Error("CSC_LINK is neither an existing file path nor valid base64 PKCS#12 data");
  }
  const buf = Buffer.from(rawBase64, "base64");
  if (buf.length === 0) throw new Error("Decoded CSC_LINK certificate is empty");
  return buf;
}

export function selectDeveloperIdIdentity(identities, teamId) {
  const devIds = identities.filter((entry) => entry.name.startsWith("Developer ID Application:"));
  if (devIds.length === 0) {
    throw new Error("No valid Developer ID Application signing identity found in the imported certificate");
  }
  const teamSuffix = `(${teamId})`;
  const teamMatches = devIds.filter((entry) => entry.name.includes(teamSuffix));
  if (teamMatches.length > 0) return teamMatches[0];
  throw new Error(
    `Developer ID Application identity does not match APPLE_TEAM_ID (${teamId}); found: ${devIds.map((d) => d.name).join(", ")}`,
  );
}

export function assertReleaseCodesignDetails(
  stderr,
  { expectedIdentifier, expectedTeamId, requireRuntime = true, label = "artifact" } = {},
) {
  const text = String(stderr ?? "");
  if (/^Signature=adhoc$/m.test(text)) {
    throw new Error(`${label} has an ad hoc signature; Developer ID signature is required`);
  }
  if (!/^Authority=Developer ID Application:/m.test(text)) {
    throw new Error(`${label} is not signed with a Developer ID Application certificate`);
  }
  const team = /^TeamIdentifier=(.+)$/m.exec(text)?.[1]?.trim();
  if (!team || team === "not set" || (expectedTeamId && team !== expectedTeamId)) {
    throw new Error(`${label} TeamIdentifier mismatch: expected ${expectedTeamId ?? "(set)"}, got ${team ?? "(none)"}`);
  }
  if (expectedIdentifier) {
    const id = /^Identifier=(.+)$/m.exec(text)?.[1]?.trim();
    if (id !== expectedIdentifier) {
      throw new Error(`${label} Identifier mismatch: expected ${expectedIdentifier}, got ${id ?? "(none)"}`);
    }
  }
  const timestamp = /^Timestamp=(.+)$/m.exec(text)?.[1]?.trim();
  if (!timestamp || timestamp === "none") {
    throw new Error(`${label} is missing a secure signing timestamp`);
  }
  if (requireRuntime) {
    const flagsLine = /^CodeDirectory\b.*flags=0x[0-9a-f]+\(([^)]*)\)/m.exec(text)?.[1] ?? "";
    const flags = flagsLine.split(",").map((s) => s.trim());
    if (!flags.includes("runtime")) {
      throw new Error(`${label} is missing hardened runtime flag`);
    }
  }
}

export function renderMacFeedYaml({ version, zip, dmg, releaseDate = new Date().toISOString() }) {
  return [
    `version: ${version}`,
    "files:",
    `  - url: ${zip.name}`,
    `    sha512: ${zip.sha512}`,
    `    sha256: ${zip.sha256}`,
    `    size: ${zip.size}`,
    `  - url: ${dmg.name}`,
    `    sha512: ${dmg.sha512}`,
    `    sha256: ${dmg.sha256}`,
    `    size: ${dmg.size}`,
    `path: ${zip.name}`,
    `sha512: ${zip.sha512}`,
    `releaseDate: '${releaseDate}'`,
    "",
  ].join("\n");
}

export function renderInfoPlist({ productName: name, bundleId: id, executableName: execName, version: ver }) {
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

function unregisterLaunchServices(targetPath) {
  const lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
  if (!existsSync(lsregister)) return;
  spawnSync(lsregister, ["-u", targetPath], { stdio: "ignore" });
}

function hashFile(filePath, name) {
  const bytes = readFileSync(filePath);
  return {
    name,
    sha512: createHash("sha512").update(bytes).digest("base64"),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: statSync(filePath).size,
  };
}

function stageAppBundle({ appBundle, binarySrc, distDir, helperSrc, hasScreen, isDevBundle, version }) {
  const contents = join(appBundle, "Contents");
  const macosDir = join(contents, "MacOS");
  const resourcesDir = join(contents, "Resources");
  const helpersDir = join(contents, "Helpers");

  rmSync(appBundle, { recursive: true, force: true });
  mkdirSync(macosDir, { recursive: true });
  mkdirSync(resourcesDir, { recursive: true });
  mkdirSync(helpersDir, { recursive: true });

  const packagedBinary = join(macosDir, EXECUTABLE_NAME);
  copyFileSync(binarySrc, packagedBinary);
  chmodSync(packagedBinary, 0o755);

  writeFileSync(join(contents, "PkgInfo"), "APPL????");
  writeFileSync(
    join(contents, "Info.plist"),
    renderInfoPlist({
      productName: PRODUCT_NAME,
      bundleId: BUNDLE_ID,
      executableName: EXECUTABLE_NAME,
      version,
    }),
  );

  for (const locale of BUNDLE_LOCALIZATIONS) {
    mkdirSync(join(resourcesDir, `${locale}.lproj`), { recursive: true });
  }
  if (isDevBundle) {
    // core/env.rs marks bundled apps with Contents/Resources/development as packaged=false.
    writeFileSync(join(resourcesDir, "development"), "1\n");
  }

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

  const helperDest = join(helpersDir, "Fleet Computer Use.app");
  cpSync(helperSrc, helperDest, { recursive: true });
  return { helperDest };
}

async function listUserKeychains(env) {
  const { stdout } = await execFileAsync("/usr/bin/security", ["list-keychains", "-d", "user"], { env });
  return stdout
    .split("\n")
    .map((line) => line.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
}

async function withReleaseKeychain(secrets, workDir, fn) {
  const env = signingEnv(process.env);
  const p12Path = join(workDir, "cert.p12");
  const keychainPath = join(workDir, "fleet-release.keychain-db");
  const keychainPassword = randomBytes(32).toString("hex");
  const originalKeychains = await listUserKeychains(env);

  writeFileSync(p12Path, decodeCscLink(secrets.cscLink), { mode: 0o600 });
  let keychainCreated = false;
  let searchListUpdated = false;
  try {
    await execFileAsync("/usr/bin/security", ["create-keychain", "-p", keychainPassword, keychainPath], { env });
    keychainCreated = true;
    await execFileAsync("/usr/bin/security", ["set-keychain-settings", "-lut", "3600", keychainPath], { env });
    await execFileAsync("/usr/bin/security", ["unlock-keychain", "-p", keychainPassword, keychainPath], { env });
    await execFileAsync(
      "/usr/bin/security",
      [
        "import",
        p12Path,
        "-k",
        keychainPath,
        "-P",
        secrets.cscKeyPassword,
        "-T",
        "/usr/bin/codesign",
        "-T",
        "/usr/bin/security",
      ],
      { env },
    );
    await execFileAsync(
      "/usr/bin/security",
      ["set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", keychainPassword, keychainPath],
      { env },
    );
    await execFileAsync(
      "/usr/bin/security",
      ["list-keychains", "-d", "user", "-s", keychainPath, ...originalKeychains],
      { env },
    );
    searchListUpdated = true;

    const { stdout } = await execFileAsync(
      "/usr/bin/security",
      ["find-identity", "-v", "-p", "codesigning", keychainPath],
      { env },
    );
    const identity = selectDeveloperIdIdentity(parseCodesignIdentities(stdout), secrets.appleTeamId);
    return await fn({ keychainPath, identity, env });
  } finally {
    rmSync(p12Path, { force: true });
    if (searchListUpdated) {
      try {
        await execFileAsync("/usr/bin/security", ["list-keychains", "-d", "user", "-s", ...originalKeychains], { env });
      } catch {
        // best-effort restore
      }
    }
    if (keychainCreated) {
      try {
        await execFileAsync("/usr/bin/security", ["delete-keychain", keychainPath], { env });
      } catch {
        // best-effort cleanup
      }
    }
  }
}

async function notarizeFile(filePath, secrets, label) {
  process.stdout.write(`[pack-mac] submitting ${label} for notarization...\n`);
  const { stdout, stderr } = await execFileAsync(
    "/usr/bin/xcrun",
    [
      "notarytool",
      "submit",
      filePath,
      "--apple-id",
      secrets.appleId,
      "--password",
      secrets.appleAppSpecificPassword,
      "--team-id",
      secrets.appleTeamId,
      "--wait",
      "--output-format",
      "json",
    ],
    { timeout: 30 * 60_000, maxBuffer: 10 * 1024 * 1024 },
  );
  let result;
  try {
    result = JSON.parse(stdout);
  } catch (error) {
    throw new Error(`notarytool returned non-JSON output for ${label}: ${stdout} ${stderr}`, { cause: error });
  }
  if (result.status !== "Accepted") {
    let details = "";
    if (result.id) {
      try {
        const logOut = await execFileAsync(
          "/usr/bin/xcrun",
          [
            "notarytool",
            "log",
            result.id,
            "--apple-id",
            secrets.appleId,
            "--password",
            secrets.appleAppSpecificPassword,
            "--team-id",
            secrets.appleTeamId,
          ],
          { timeout: 60_000, maxBuffer: 10 * 1024 * 1024 },
        );
        details = `\n${logOut.stdout}`;
      } catch {
        // ignore log fetch error
      }
    }
    throw new Error(`Notarization failed for ${label}: status=${result.status ?? "unknown"} id=${result.id ?? "none"}${details}`);
  }
  process.stdout.write(`[pack-mac] notarized ${label} (id=${result.id})\n`);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const allowed = new Set(["--skip-cargo", "--debug", "--allow-missing-screen", "--dev", "--local", "--release"]);
  for (const arg of args) {
    if (!allowed.has(arg)) {
      throw new Error("Usage: node scripts/pack-mac.mjs [--dev | --local | --release] [--skip-cargo] [--debug] [--allow-missing-screen]");
    }
  }
  if (["--dev", "--local", "--release"].filter((mode) => args.has(mode)).length > 1) {
    throw new Error("--dev, --local and --release cannot be combined");
  }
  if (process.platform !== "darwin") {
    throw new Error("pack-mac.mjs supports macOS only");
  }

  const isDevBundle = args.has("--dev");
  // The installed app's behavior with this Mac's own signature: for trying a build here, never for a release.
  const isLocalBundle = args.has("--local");
  if (!isDevBundle && !isLocalBundle) {
    if (args.has("--debug")) throw new Error("--debug is not allowed in release mode");
    if (args.has("--allow-missing-screen")) throw new Error("--allow-missing-screen is not allowed in release mode");
  }

  const releaseSecrets = isDevBundle || isLocalBundle ? null : validateReleaseSecrets(process.env);
  const pkg = JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8"));
  const version = pkg.version;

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
    throw new Error("Missing dist/screen/index.html. Run `pnpm build` (or pass --allow-missing-screen with --dev).");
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
  const profile = isDevBundle || args.has("--debug") ? "debug" : "release";
  if (!args.has("--skip-cargo")) {
    const cargoArgs = ["build", "--manifest-path", join(desktopDir, "src-tauri", "Cargo.toml")];
    if (profile === "release") cargoArgs.push("--release");
    const build = spawnSync("cargo", cargoArgs, { cwd: desktopDir, env: cargoEnv, stdio: "inherit" });
    if (build.status !== 0) process.exit(build.status ?? 1);
  }

  const binarySrc = join(desktopDir, "src-tauri", "target", profile, CARGO_BIN_NAME);
  if (!existsSync(binarySrc)) {
    throw new Error(`Compiled binary not found: ${binarySrc}`);
  }

  const entitlements = join(desktopDir, "build", "entitlements.mac.plist");

  if (isDevBundle || isLocalBundle) {
    const outputDir = join(desktopDir, ".stage", isDevBundle ? "dev-app" : "local-app");
    const appBundle = join(outputDir, `${PRODUCT_NAME}.app`);
    const { helperDest } = stageAppBundle({
      appBundle,
      binarySrc,
      distDir,
      helperSrc,
      hasScreen,
      isDevBundle,
      version,
    });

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
          HELPER_BUNDLE_ID,
          ...(identity !== "-" ? ["--options", "runtime"] : []),
          ...designatedRequirementArgs(identity, HELPER_BUNDLE_ID),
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
      `${PRODUCT_NAME}.app`,
      choice,
      async (identity) => {
        const signArgs = [
          "--force",
          "--sign",
          identity,
          "--timestamp=none",
          "--identifier",
          BUNDLE_ID,
          ...(identity !== "-" ? ["--options", "runtime"] : []),
          ...designatedRequirementArgs(identity, BUNDLE_ID),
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

    unregisterLaunchServices(appBundle);
    unregisterLaunchServices(helperDest);
    return;
  }

  // Release mode: stage everything in a temporary directory and only publish to release/ once
  // Developer ID signing, notarization, stapling, zip, dmg, and feed generation all succeed.
  mkdirSync(join(desktopDir, ".stage"), { recursive: true });
  const workDir = mkdtempSync(join(desktopDir, ".stage", "release-mac-"));
  try {
    const appBundle = join(workDir, `${PRODUCT_NAME}.app`);
    const { helperDest } = stageAppBundle({
      appBundle,
      binarySrc,
      distDir,
      helperSrc,
      hasScreen: true,
      isDevBundle: false,
      version,
    });

    const arch = process.arch === "x64" ? "x64" : "arm64";
    const zipName = `Fleet-Desktop-${version}-mac-${arch}.zip`;
    const dmgName = `Fleet-Desktop-${version}-mac-${arch}.dmg`;
    const zipPath = join(workDir, zipName);
    const dmgPath = join(workDir, dmgName);
    const feedPath = join(workDir, MAC_FEED_FILENAME);

    await withReleaseKeychain(releaseSecrets, workDir, async ({ keychainPath, identity, env }) => {
      process.stdout.write(`[pack-mac] release signing identity: ${identity.name}\n`);

      // Sign inside-out: helper first, then app bundle, both with hardened runtime + secure timestamp.
      await execFileAsync(
        "/usr/bin/codesign",
        [
          "--force",
          "--sign",
          identity.hash,
          "--keychain",
          keychainPath,
          "--options",
          "runtime",
          "--timestamp",
          "--identifier",
          HELPER_BUNDLE_ID,
          "--entitlements",
          entitlements,
          helperDest,
        ],
        { env, timeout: 120_000 },
      );

      await execFileAsync(
        "/usr/bin/codesign",
        [
          "--force",
          "--sign",
          identity.hash,
          "--keychain",
          keychainPath,
          "--options",
          "runtime",
          "--timestamp",
          "--identifier",
          BUNDLE_ID,
          "--entitlements",
          entitlements,
          appBundle,
        ],
        { env, timeout: 120_000 },
      );

      await execFileAsync("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--verbose=2", appBundle], { env });
      const helperVerify = await execFileAsync("/usr/bin/codesign", ["-dvvv", helperDest], { env });
      assertReleaseCodesignDetails(helperVerify.stderr, {
        expectedIdentifier: HELPER_BUNDLE_ID,
        expectedTeamId: releaseSecrets.appleTeamId,
        requireRuntime: true,
        label: "Fleet Computer Use helper",
      });
      const appVerify = await execFileAsync("/usr/bin/codesign", ["-dvvv", appBundle], { env });
      assertReleaseCodesignDetails(appVerify.stderr, {
        expectedIdentifier: BUNDLE_ID,
        expectedTeamId: releaseSecrets.appleTeamId,
        requireRuntime: true,
        label: `${PRODUCT_NAME}.app`,
      });

      // Notarize and staple the .app before building final zip and dmg so both contain the stapled bundle.
      const notarizeAppZip = join(workDir, "notarize-app.zip");
      execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", appBundle, notarizeAppZip], { stdio: "inherit" });
      await notarizeFile(notarizeAppZip, releaseSecrets, `${PRODUCT_NAME}.app`);
      rmSync(notarizeAppZip, { force: true });

      await execFileAsync("/usr/bin/xcrun", ["stapler", "staple", appBundle], { timeout: 120_000 });
      await execFileAsync("/usr/bin/xcrun", ["stapler", "validate", appBundle], { timeout: 60_000 });
      await execFileAsync("/usr/sbin/spctl", ["--assess", "--type", "execute", "--verbose=4", appBundle], { timeout: 60_000 });

      // Build final update/distribution zip from the stapled .app.
      execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", appBundle, zipPath], { stdio: "inherit" });

      // Build DMG with Fleet.app and /Applications symlink, then Developer ID sign, notarize, and staple it.
      const dmgStage = join(workDir, "dmg-stage");
      mkdirSync(dmgStage, { recursive: true });
      execFileSync("/usr/bin/ditto", [appBundle, join(dmgStage, `${PRODUCT_NAME}.app`)], { stdio: "inherit" });
      symlinkSync("/Applications", join(dmgStage, "Applications"));
      execFileSync(
        "/usr/bin/hdiutil",
        ["create", "-volname", PRODUCT_NAME, "-srcfolder", dmgStage, "-ov", "-format", "UDZO", dmgPath],
        { stdio: "inherit" },
      );
      rmSync(dmgStage, { recursive: true, force: true });

      await execFileAsync(
        "/usr/bin/codesign",
        ["--force", "--sign", identity.hash, "--keychain", keychainPath, "--timestamp", dmgPath],
        { env, timeout: 120_000 },
      );
      await execFileAsync("/usr/bin/codesign", ["--verify", "--verbose=2", dmgPath], { env });
      const dmgVerify = await execFileAsync("/usr/bin/codesign", ["-dvvv", dmgPath], { env });
      assertReleaseCodesignDetails(dmgVerify.stderr, {
        expectedTeamId: releaseSecrets.appleTeamId,
        requireRuntime: false,
        label: dmgName,
      });

      await notarizeFile(dmgPath, releaseSecrets, dmgName);
      await execFileAsync("/usr/bin/xcrun", ["stapler", "staple", dmgPath], { timeout: 120_000 });
      await execFileAsync("/usr/bin/xcrun", ["stapler", "validate", dmgPath], { timeout: 60_000 });
    });

    const zipInfo = hashFile(zipPath, zipName);
    const dmgInfo = hashFile(dmgPath, dmgName);
    writeFileSync(feedPath, renderMacFeedYaml({ version, zip: zipInfo, dmg: dmgInfo }), "utf8");

    const releaseDir = join(desktopDir, "release");
    mkdirSync(releaseDir, { recursive: true });
    for (const name of [`${PRODUCT_NAME}.app`, zipName, dmgName, MAC_FEED_FILENAME]) {
      const dest = join(releaseDir, name);
      rmSync(dest, { recursive: true, force: true });
      renameSync(join(workDir, name), dest);
    }

    const finalApp = join(releaseDir, `${PRODUCT_NAME}.app`);
    unregisterLaunchServices(finalApp);
    unregisterLaunchServices(join(finalApp, "Contents", "Helpers", "Fleet Computer Use.app"));

    process.stdout.write(`[pack-mac] release app: ${finalApp}\n`);
    process.stdout.write(`[pack-mac] release zip: ${join(releaseDir, zipName)} (${(zipInfo.size / (1024 * 1024)).toFixed(2)} MiB)\n`);
    process.stdout.write(`[pack-mac] release dmg: ${join(releaseDir, dmgName)} (${(dmgInfo.size / (1024 * 1024)).toFixed(2)} MiB)\n`);
    process.stdout.write(`[pack-mac] update feed: ${join(releaseDir, MAC_FEED_FILENAME)}\n`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
