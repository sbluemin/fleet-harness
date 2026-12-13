import { extractFile, listPackage } from "@electron/asar";
import { flipFuses, FuseState, FuseV1Options, FuseVersion, getCurrentFuseWire } from "@electron/fuses";
import { existsSync } from "node:fs";
import { access, open, readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

const execFileAsync = promisify(execFile);
const desktopDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const invokedAsCli = process.argv[1] === fileURLToPath(import.meta.url);
const cliArguments = invokedAsCli ? parseCliArguments(process.argv.slice(2)) : { preflight: false, release: false, releaseDirectory: undefined };
const requiresReleaseSignature = process.env.FLEET_DESKTOP_RELEASE === "1" || cliArguments.release;
// CLI 실행은 모듈 평가 도중 검증을 돌리므로 검증이 쓰는 상수는 그보다 위에 둔다.
const MAC_COMPUTER_USE_HELPER_APP = ["Contents", "Helpers", "Fleet Computer Use.app"];
const WINDOWS_COMPUTER_USE_HELPERS = [
  { directoryName: "fleet-computer-use", architecture: "x64" },
  { directoryName: "fleet-computer-use-arm64", architecture: "arm64" },
];
const SCREEN_HTML_DOCUMENTS = [
  { path: "dist/screen/index.html", requiresAssetScript: true },
  { path: "dist/screen/popup.html", requiresAssetScript: false },
  { path: "dist/screen/browser-window.html", requiresAssetScript: true },
];

export default async function verifyAfterPack(context) {
  const platform = context?.electronPlatformName ?? process.platform;
  assertSupportedDesktopPlatform(platform);
  const outputDirectory = context?.appOutDir ?? join(desktopDirectory, "release");
  await applyRequiredFuses(outputDirectory, platform);
  await verifyPackagedApplication(outputDirectory, platform);
}

if (invokedAsCli) {
  if (cliArguments.preflight) assertReleasePreflight();
  else {
    const releaseDirectory = resolve(cliArguments.releaseDirectory ?? join(desktopDirectory, "release"));
    const platform = process.env.FLEET_DESKTOP_PLATFORM ?? process.platform;
    await verifyPackagedApplication(releaseDirectory, platform);
  }
}

export async function verifyPackagedApplication(releaseDirectory, platform = process.platform) {
  assertSupportedDesktopPlatform(platform);
  const applications = await findApplications(releaseDirectory, platform);
  if (applications.length === 0) throw new Error(`No unpacked Fleet Console application found in ${releaseDirectory}`);
  for (const application of applications) await verifyApplication(application, platform);
  console.log(`packaged application verification passed for ${applications.length} artifact(s)`);
}

function assertSupportedDesktopPlatform(platform) {
  if (platform !== "darwin" && platform !== "win32") {
    throw new Error(`Unsupported Fleet Console Desktop platform: ${platform} (only darwin and win32 are supported)`);
  }
}

async function verifyApplication(application, platform) {
  await access(application.asar);
  if (existsSync(join(application.resourcesDirectory, "sidecar"))) throw new Error("Embedded sidecar directory is forbidden");
  await assertShellOnlyAsar(application.asar);
  const expectedArchitecture = expectedArchitectureForApplication(application.resourcesDirectory, platform);
  await assertElectronArchitecture(application.fuseBinary, platform, expectedArchitecture);
  await assertFuses(application.fuseBinary);
  if (platform === "darwin") await assertMacComputerUseHelper(application.appBundle);
  if (platform === "win32") {
    const overlay = join(application.resourcesDirectory, "app.asar.unpacked", "dist", `companion-overlay-${expectedArchitecture}.node`);
    await assertElectronArchitecture(overlay, platform, expectedArchitecture);
  }
  if (platform === "win32") await assertWindowsComputerUseHelper(dirname(application.resourcesDirectory));
  await assertMacSignature(application, platform);
  if (platform === "win32" && requiresReleaseSignature) {
    await assertWindowsSignature(application.electronBinary);
    for (const helper of windowsComputerUseHelperPaths(dirname(application.resourcesDirectory))) {
      await assertWindowsSignature(helper.executable);
    }
  }
}

async function applyRequiredFuses(outputDirectory, platform) {
  for (const application of await findApplications(outputDirectory, platform)) {
    await flipFuses(application.fuseBinary, {
      version: FuseVersion.V1,
      // flipFuses의 config 값은 불리언 계약이다 — FuseState 상수(48/49)는 truthy라 전부 ENABLE로 기록되는 함정.
      // FuseState는 판독(assertFuses) 비교 전용으로만 쓴다.
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
      // 이 fuse를 끄면 렌더러가 asar 내부를 file://로 읽는 특권을 잃어, 셸이 자기 엔트리 HTML
      // (dist/assets/entry/index.html, ASAR 내부)을 loadFile로 로드하지 못하고 ERR_FILE_NOT_FOUND로
      // 창이 뜨기 전에 죽는다. 이 셸은 신뢰 불가한 file:// 콘텐츠를 로드하는 경로가 없고(엔트리는
      // 스크립트 없는 CSP 잠금 로컬 페이지, 콘솔은 http loopback) 실질 보안 효과가 없으므로 켜둔다.
      [FuseV1Options.GrantFileProtocolExtraPrivileges]: true,
      resetAdHocDarwinSignature: true,
    });
  }
}

export async function assertShellOnlyAsar(asar) {
  const files = new Map(listPackage(asar, { isPack: false }).map((file) => [normalizeAsarContractPath(file), normalizeAsarEntryPath(file)]));
  assertShellOnlyAsarEntries(files.keys(), (contractPath) => extractFile(asar, files.get(contractPath)).toString("utf8"));
}

export function assertShellOnlyAsarEntries(entryPaths, readUtf8) {
  const files = new Set(Array.from(entryPaths, (file) => normalizeAsarContractPath(file)));
  const required = [
    "dist/assets/entry/index.html",
    "dist/assets/entry/entry.css",
    "dist/assets/entry/fonts/manrope-latin-wght-normal.woff2",
    "dist/assets/entry/fonts/jetbrains-mono-latin-wght-normal.woff2",
    "dist/build/node-runtime.json",
    "dist/build/tray.png",
    "dist/build/tray@2x.png",
    "dist/preload/screen.cjs",
    "dist/screen/index.html",
    "dist/screen/popup.html",
    "dist/screen/browser-window.html",
    "dist/screen/theme-boot.js",
    "dist/screen/popup.css",
  ];
  for (const file of required) if (!files.has(file)) throw new Error(`Shell ASAR is missing ${file}`);
  const forbidden = [".fleet-console-resource-root", "dist/cli.mjs", "fleet-console/", "node-pty/", "node_modules/"];
  for (const file of files) if (forbidden.some((prefix) => file === prefix || (prefix.endsWith("/") && file.startsWith(prefix)) || file.includes(`/${prefix}`))) throw new Error(`Shell ASAR embeds forbidden runtime payload: ${file}`);
  const entryHtml = readUtf8("dist/assets/entry/index.html");
  if (!entryHtml.includes("default-src 'none'; style-src 'self'; script-src 'none'; connect-src 'none'; img-src 'none'; font-src 'self'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'")) throw new Error("Entry CSP contract is missing");
  if (/<(script|a|form|input)\b|contenteditable|tabindex|\bon[a-z]+\s*=/i.test(entryHtml)) throw new Error("Entry HTML is not passive and scriptless");
  const entryHtmlWithoutRetryButton = entryHtml.replace('<button type="button" class="retry-button" id="retry-button" hidden>', "");
  if (/<button\b/i.test(entryHtmlWithoutRetryButton)) throw new Error("Entry HTML is not passive and scriptless");
  const preloadContent = readUtf8("dist/preload/screen.cjs");
  if (preloadContent.trim().length === 0) throw new Error("Screen preload dist/preload/screen.cjs is empty");
  for (const doc of SCREEN_HTML_DOCUMENTS) {
    const html = readUtf8(doc.path);
    if (/<script(?![^>]*\bsrc\s*=\s*["'])/i.test(html) || /<style\b/i.test(html)) {
      throw new Error(`Screen HTML ${doc.path} contains an inline <script> or <style>`);
    }
    let hasAssetScript = false;
    for (const match of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
      const url = (match[1] ?? "").split(/[?#]/, 1)[0] ?? "";
      if (!url.startsWith("/")) {
        throw new Error(`Screen HTML ${doc.path} contains non-absolute asset URL: ${url}`);
      }
      const assetPath = `dist/screen${url}`;
      if (!files.has(assetPath)) {
        throw new Error(`Screen HTML ${doc.path} references missing ASAR asset: ${assetPath}`);
      }
      if (url.startsWith("/assets/") && url.endsWith(".js")) hasAssetScript = true;
    }
    if (doc.requiresAssetScript && !hasAssetScript) {
      throw new Error(`Screen HTML ${doc.path} is missing a bundled /assets/*.js script`);
    }
  }
}

async function findApplications(root, platform) {
  if (!existsSync(root)) return [];
  const entries = await readdir(root, { withFileTypes: true, recursive: true });
  const applications = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.toLowerCase() !== "resources") continue;
    const resourcesDirectory = join(entry.parentPath, entry.name);
    const asar = join(resourcesDirectory, "app.asar");
    if (!existsSync(asar)) continue;
    const appRoot = platform === "darwin" ? dirname(dirname(resourcesDirectory)) : dirname(resourcesDirectory);
    const electronBinary = findInstalledElectronBinary(resourcesDirectory, platform);
    applications.push({ appBundle: platform === "darwin" ? appRoot : null, asar, electronBinary, fuseBinary: findFuseBinary(resourcesDirectory, electronBinary, platform), resourcesDirectory });
  }
  return applications;
}

function findInstalledElectronBinary(resourcesDirectory, platform) {
  const contentsDirectory = dirname(resourcesDirectory);
  if (platform === "darwin") return join(contentsDirectory, "MacOS", "Fleet Console");
  if (platform === "win32") return join(dirname(resourcesDirectory), "Fleet Console.exe");
  throw new Error(`Unsupported Fleet Console Desktop platform: ${platform}`);
}

// macOS의 fuse 와이어는 런처가 아니라 Electron Framework 바이너리에 있다. @electron/fuses는 런처 경로를
// 내부적으로 프레임워크로 redirect하지만, 보안 하드닝 대상을 라이브러리 내부 동작에 의존하지 않고 명시적으로
// 프레임워크 바이너리를 겨냥한다(런처는 fuse sentinel이 없어 직접 대상이 될 수 없다). 서명 검사는 런처를 계속 쓴다.
function findFuseBinary(resourcesDirectory, electronBinary, platform) {
  if (platform !== "darwin") return electronBinary;
  const contentsDirectory = dirname(resourcesDirectory);
  return join(contentsDirectory, "Frameworks", "Electron Framework.framework", "Versions", "A", "Electron Framework");
}

async function assertFuses(electronBinary) {
  const wire = await getCurrentFuseWire(electronBinary);
  // GrantFileProtocolExtraPrivileges=ENABLE도 검증한다 — 이 fuse가 꺼지면 렌더러가 asar 내부 엔트리를
  // file://로 못 읽어 부팅이 ERR_FILE_NOT_FOUND로 깨지므로, 부팅 필수 계약으로서 회귀를 여기서 잡는다.
  const required = [[FuseV1Options.RunAsNode, FuseState.DISABLE], [FuseV1Options.EnableNodeOptionsEnvironmentVariable, FuseState.DISABLE], [FuseV1Options.EnableNodeCliInspectArguments, FuseState.DISABLE], [FuseV1Options.EnableEmbeddedAsarIntegrityValidation, FuseState.ENABLE], [FuseV1Options.OnlyLoadAppFromAsar, FuseState.ENABLE], [FuseV1Options.GrantFileProtocolExtraPrivileges, FuseState.ENABLE]];
  for (const [fuse, expected] of required) if (wire[fuse] !== expected) throw new Error(`Electron fuse ${fuse} is not configured securely`);
}

async function assertMacSignature(application, platform) {
  if (process.platform !== "darwin" || platform !== "darwin" || !application.appBundle) return;
  await execFileAsync("codesign", ["--verify", "--deep", "--strict", application.appBundle]);
  const { stderr } = await execFileAsync("codesign", ["-dvvv", application.electronBinary]);
  if (requiresReleaseSignature && !stderr.includes("Authority=Developer ID Application")) throw new Error("Release Electron binary is not Developer ID signed");
  if (!requiresReleaseSignature && !stderr.includes("Signature=adhoc") && !stderr.includes("Authority=Developer ID Application")) throw new Error("Local Electron binary has no valid signature");
  if (requiresReleaseSignature) {
    // 헬퍼는 본체와 같은 Developer ID 팀으로 서명돼야 TCC가 Fleet Console 권한으로 판정한다.
    const { stderr: helperSignature } = await execFileAsync("codesign", ["-dvvv", join(application.appBundle, ...MAC_COMPUTER_USE_HELPER_APP)]);
    const team = macSigningTeam(stderr);
    if (!helperSignature.includes("Authority=Developer ID Application") || team === null || macSigningTeam(helperSignature) !== team) throw new Error("Computer Use helper is not signed by the app's Developer ID team");
    await execFileAsync("xcrun", ["stapler", "validate", application.appBundle]);
    await execFileAsync("spctl", ["--assess", "--type", "execute", "--verbose=4", application.appBundle]);
  }
}

/** macOS 패키지에 Computer Use 헬퍼 실행 파일이 빠지면 기능이 꺼진 설치본이 조용히 나간다. */
export async function assertMacComputerUseHelper(appBundle, { statFile = stat } = {}) {
  const helper = join(appBundle, ...MAC_COMPUTER_USE_HELPER_APP, "Contents", "MacOS", "fleet-computer-use");
  const info = await statFile(helper).catch(() => null);
  if (!info?.isFile() || (info.mode & 0o111) === 0) throw new Error(`Computer Use helper is missing or not executable: ${helper}`);
  const marker = join(appBundle, ...MAC_COMPUTER_USE_HELPER_APP, "Contents", "Resources", "computer-use-platform-version");
  if (await readFile(marker, "utf8").catch(() => null) !== "1\n") throw new Error(`Computer Use helper platform ABI marker is missing or incompatible: ${marker}`);
}

export function windowsComputerUseHelperPaths(appDirectory) {
  return WINDOWS_COMPUTER_USE_HELPERS.map(({ directoryName, architecture }) => {
    const directory = join(appDirectory, "helpers", directoryName);
    return {
      architecture,
      directory,
      executable: join(directory, "fleet-computer-use.exe"),
      marker: join(directory, "computer-use-platform-version"),
    };
  });
}

/** Windows 패키지는 앱 폴더의 `helpers/fleet-computer-use/`(x64)와 `helpers/fleet-computer-use-arm64/`(arm64)에 각 헬퍼 exe와 ABI marker를 둔다. 빠지거나 아키텍처가 어긋나면 기능이 꺼진 설치본이 조용히 나간다. */
export async function assertWindowsComputerUseHelper(appDirectory) {
  for (const { architecture, executable, marker } of windowsComputerUseHelperPaths(appDirectory)) {
    const info = await stat(executable).catch(() => null);
    if (!info?.isFile() || info.size === 0) throw new Error(`Computer Use helper (${architecture}) is missing: ${executable}`);
    const detected = await readWindowsPeArchitecture(executable, architecture);
    if (detected !== architecture) throw new Error(`Computer Use helper architecture mismatch: expected win32-${architecture}, received win32-${detected} (${executable})`);
    if (await readFile(marker, "utf8").catch(() => null) !== "1\n") throw new Error(`Computer Use helper (${architecture}) platform ABI marker is missing or incompatible: ${marker}`);
  }
}

async function readWindowsPeArchitecture(filePath, expectedArchitecture) {
  const handle = await open(filePath, "r");
  try {
    const dosHeader = Buffer.alloc(0x40);
    const { bytesRead: dosRead } = await handle.read(dosHeader, 0, dosHeader.length, 0);
    if (dosRead < 2 || !dosHeader.subarray(0, 2).equals(Buffer.from("MZ"))) throw new Error(`Computer Use helper (${expectedArchitecture}) is not a Windows executable: ${filePath}`);
    if (dosRead < 0x40) throw new Error(`Computer Use helper (${expectedArchitecture}) is not a valid PE executable: ${filePath}`);
    const peOffset = dosHeader.readUInt32LE(0x3c);
    const peHeader = Buffer.alloc(6);
    const { bytesRead: peRead } = await handle.read(peHeader, 0, peHeader.length, peOffset);
    if (peRead < 6 || peHeader.subarray(0, 4).toString("ascii") !== "PE\0\0") throw new Error(`Computer Use helper (${expectedArchitecture}) is not a valid PE executable: ${filePath}`);
    return readArchitecture(peHeader.readUInt16LE(4));
  } finally {
    await handle.close();
  }
}

export function macSigningTeam(codesignInfo) {
  const team = /^TeamIdentifier=(.+)$/m.exec(codesignInfo)?.[1]?.trim();
  return team && team !== "not set" ? team : null;
}

async function assertWindowsSignature(filePath) {
  const { stdout, stderr } = await execFileAsync("signtool", ["verify", "/pa", "/all", "/v", "/tw", filePath]);
  if (!/successfully verified/i.test(`${stdout}\n${stderr}`) || !/timestamp/i.test(`${stdout}\n${stderr}`)) throw new Error(`Authenticode timestamp verification failed: ${filePath}`);
}

export async function assertElectronArchitecture(electronBinary, platform, expectedArchitecture) {
  const detected = detectElectronArchitecture(await readFile(electronBinary));
  if (detected.platform !== platform || detected.architecture !== expectedArchitecture) throw new Error(`Electron binary target mismatch: expected ${platform}-${expectedArchitecture}, received ${detected.platform}-${detected.architecture}`);
}

export function expectedArchitectureFromDirectory(resourcesDirectory) {
  let current = resolve(resourcesDirectory);
  while (dirname(current) !== current) {
    const match = /(?:^|-)(arm64|x64)(?:-unpacked)?$/i.exec(basename(current));
    if (match) return match[1].toLowerCase();
    current = dirname(current);
  }
  return null;
}

export function expectedArchitectureForApplication(resourcesDirectory, platform, environment = process.env, nativeArchitecture = process.arch) {
  const fromDirectory = expectedArchitectureFromDirectory(resourcesDirectory);
  if (fromDirectory) return fromDirectory;
  const target = environment.FLEET_DESKTOP_TARGET;
  if (target) {
    const match = /^(darwin|win32)-(arm64|x64)$/.exec(target);
    if (!match || match[1] !== platform) throw new Error(`FLEET_DESKTOP_TARGET cannot determine architecture for ${platform} package verification`);
    return match[2];
  }
  const contextPlatform = environment.FLEET_DESKTOP_PLATFORM;
  if (contextPlatform && contextPlatform !== platform) throw new Error(`FLEET_DESKTOP_PLATFORM does not match ${platform} package verification`);
  if (nativeArchitecture === "arm64" || nativeArchitecture === "x64") return nativeArchitecture;
  throw new Error(`Unable to determine expected Electron architecture for ${platform} package verification`);
}

function detectElectronArchitecture(binary) {
  if (binary.subarray(0, 2).equals(Buffer.from("MZ"))) {
    const headerOffset = binary.readUInt32LE(0x3c);
    if (binary.subarray(headerOffset, headerOffset + 4).toString("ascii") !== "PE\0\0") throw new Error("Invalid PE Electron binary");
    return { platform: "win32", architecture: readArchitecture(binary.readUInt16LE(headerOffset + 4)) };
  }
  const magic = binary.readUInt32LE(0);
  if (magic === 0xfeedfacf || magic === 0xfeedface) return { platform: "darwin", architecture: readArchitecture(binary.readUInt32LE(4)) };
  if (binary.readUInt32BE(0) === 0xcafebabe || binary.readUInt32BE(0) === 0xcafebabf) throw new Error("Universal Electron binaries are not valid single-target packages");
  throw new Error("Unrecognized Electron binary format");
}

function readArchitecture(machine) {
  if (machine === 0x01000007 || machine === 0x8664) return "x64";
  if (machine === 0x0100000c || machine === 0xaa64) return "arm64";
  throw new Error(`Unsupported Electron binary machine code: ${machine}`);
}

function normalizeAsarContractPath(file) {
  return file.replace(/\\/g, "/").replace(/^\//, "");
}

function normalizeAsarEntryPath(file) {
  return file.replace(/^[\\/]/, "");
}

function parseCliArguments(argumentsList) {
  let preflight = false;
  let release = false;
  let releaseDirectory;
  for (const argument of argumentsList) {
    if (argument === "--preflight") preflight = true;
    else if (argument === "--release") release = true;
    else if (argument.startsWith("-")) throw new Error(`Unknown verification option: ${argument}`);
    else if (releaseDirectory) throw new Error("Only one packaged application directory may be provided");
    else releaseDirectory = argument;
  }
  if (preflight && (release || releaseDirectory)) throw new Error("--preflight cannot be combined with release verification arguments");
  return { preflight, release, releaseDirectory };
}

function assertReleasePreflight() {
  const target = process.env.FLEET_DESKTOP_TARGET;
  if (!target) throw new Error("FLEET_DESKTOP_TARGET is required for release verification");
  if (!/^(darwin|win32)-(arm64|x64)$/.test(target)) throw new Error("FLEET_DESKTOP_TARGET must name a supported platform and architecture");
  if (process.env.FLEET_DESKTOP_RELEASE !== "1") throw new Error("FLEET_DESKTOP_RELEASE=1 is required for release verification");
  if (`${process.platform}-${process.arch}` !== target) throw new Error(`Release verification must run on a native ${target} runner`);
  const credentials = process.platform === "darwin" ? ["CSC_LINK", "CSC_KEY_PASSWORD", "APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"] : ["CSC_LINK", "CSC_KEY_PASSWORD"];
  for (const name of credentials) if (!process.env[name]) throw new Error(`${name} is required for ${target} release verification`);
}
