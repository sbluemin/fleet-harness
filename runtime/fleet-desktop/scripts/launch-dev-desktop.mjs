import { execFile, spawn } from "node:child_process";
import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { codesignWithFallback, designatedRequirementArgs, hasFixedDesignatedRequirement, resolveDevCodesignIdentity, signingEnv } from "./dev-codesign.mjs";

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const desktopDirectory = path.resolve(scriptDirectory, "..");
const productName = "Fleet Console Dev";
const bundleIdentifier = "com.dotobokuri.fleet-console.dev";
const wrapperSourceKey = "FleetConsoleDevElectronApp";

export async function createMacDevWrapper(input) {
  const electronAppPath = path.resolve(input.electronBinary, "..", "..", "..");
  const wrapperPath = path.join(input.stageDirectory, `${productName}.app`);
  const contentsDirectory = path.join(wrapperPath, "Contents");
  const executablePath = path.join(contentsDirectory, "MacOS", "Electron");
  const wrapperIconPath = path.join(contentsDirectory, "Resources", "icon.icns");
  // checkout 경로를 서명된 Info.plist에 넣으면 같은 Electron도 worktree마다 다른 앱이 된다.
  const sourceIdentity = createHash("sha256");
  for (const file of [path.join(electronAppPath, "Contents", "MacOS", "Electron"), path.join(electronAppPath, "Contents", "Info.plist"), input.iconPath,
    path.join(desktopDirectory, "build", "entitlements.mac.plist")]) sourceIdentity.update(await readFile(file));
  const identity = sourceIdentity.digest("hex");
  // 고른 ID(팀 서명 또는 식별자 고정 adhoc)와 다른 서명이면 다시 서명한다. 둘 다 재빌드 뒤에도 TCC 허용이 유지된다.
  const signing = await (input.resolveSigning ?? resolveDevCodesignIdentity)();
  if (await isReusableWrapper(wrapperPath, identity, signing)) {
    return { appPath: wrapperPath, executablePath };
  }

  await rm(wrapperPath, { force: true, recursive: true });
  await mkdir(input.stageDirectory, { recursive: true });
  await (input.cloneApp ?? cloneMacApp)(electronAppPath, wrapperPath);
  const sourceInfoPath = path.join(electronAppPath, "Contents", "Info.plist");
  const wrapperInfoPath = path.join(contentsDirectory, "Info.plist");
  const sourceInfo = await readFile(sourceInfoPath, "utf8");
  await writeFile(wrapperInfoPath, createInfoPlist(sourceInfo, identity));
  await copyFile(input.iconPath, wrapperIconPath);
  await codesignWithFallback(productName, signing, async (signer) => {
    await execFileAsync("/usr/bin/codesign", createDevWrapperCodesignArgs(signer, wrapperPath, path.join(desktopDirectory, "build", "entitlements.mac.plist")), { env: signingEnv() });
  }, input.log ?? ((message) => process.stderr.write(`${message}\n`)), { fixedRequirement: true });
  await execFileAsync("/usr/bin/codesign", ["--verify", "--deep", "--strict", wrapperPath]);
  return { appPath: wrapperPath, executablePath };
}

/**
 * 래퍼 서명 인자. adhoc이면 지정 요구 조건을 번들 식별자로 고정한다. 기본 adhoc 요구 조건(cdhash)은 Electron 갱신·래퍼 재생성마다
 * TCC 허용을 무효로 만들고, 켜짐으로 남은 목록 줄은 껐다 켜도 되살아나지 않았다(macOS 26.5 실측). 팀 서명 인자는 그대로다.
 */
export function createDevWrapperCodesignArgs(signer, wrapperPath, entitlementsPath) {
  return ["--force", "--deep", "--sign", signer, "--timestamp=none", "--identifier", bundleIdentifier,
    ...designatedRequirementArgs(signer, bundleIdentifier), "--entitlements", entitlementsPath, wrapperPath];
}

/**
 * 기존 래퍼 서명을 그대로 쓸 수 있는가. `details`는 `codesign -dvv`의 stderr, `requirement`는 `codesign -d -r-`의 stdout이다.
 * adhoc은 식별자 고정 요구 조건까지 있어야 한다. 이전 빌드가 남긴 cdhash 요구 조건 래퍼는 한 번 다시 서명한다.
 */
export function isReusableDevSignature(signing, details, requirement) {
  if (signing.identity !== "-") return details.includes(`Authority=${signing.label}\n`);
  return details.includes("Signature=adhoc") && hasFixedDesignatedRequirement(requirement, bundleIdentifier);
}

export function createInfoPlist(sourceInfo, electronAppPath) {
  return appendPlistString(
    replacePlistString(
      replacePlistString(
        replacePlistString(
          replacePlistString(sourceInfo, "CFBundleDisplayName", productName),
          "CFBundleIconFile",
          "icon.icns",
        ),
        "CFBundleIdentifier",
        bundleIdentifier,
      ),
      "CFBundleName",
      productName,
    ),
    wrapperSourceKey,
    electronAppPath,
  );
}

export function createMacDevLaunchArguments(wrapperPath, appPath, args = [], env = process.env) {
  const overrides = ["FLEET_CONSOLE_DATA_DIR", "FLEET_DESKTOP_DATA_DIR", "FLEET_DATA_DIR", "FLEET_CONSOLE_NODE_PATH", "FLEET_DESKTOP_DEV_UPDATE_FEED", "FLEET_COMPUTER_USE_FAULT", "TMPDIR"]
    .flatMap((key) => env[key] ? ["--env", `${key}=${env[key]}`] : []);
  const background = env.FLEET_E2E_DESKTOP_BACKGROUND === "1" ? ["-g", "--env", "FLEET_E2E_DESKTOP_BACKGROUND=1"] : [];
  return ["-W", "-n", ...background, ...overrides, wrapperPath, "--args", appPath, ...args];
}

async function main() {
  if (process.platform !== "darwin" && process.platform !== "win32") {
    throw new Error(`Fleet Console Desktop supports macOS and Windows only (current platform: ${process.platform})`);
  }
  const electronBinary = require("electron");
  if (process.platform === "win32") return process.argv.includes("--build-only") ? 0 : run(electronBinary, [desktopDirectory, ...process.argv.slice(2)]);
  const wrapper = await createMacDevWrapper({
    electronBinary,
    iconPath: path.join(desktopDirectory, "build", "icon.icns"),
    stageDirectory: path.join(desktopDirectory, ".stage", "dev-app"),
  });
  if (process.argv.includes("--build-only")) { process.stdout.write(`${wrapper.appPath}\n`); return 0; }
  return run("/usr/bin/open", createMacDevLaunchArguments(wrapper.appPath, desktopDirectory, process.argv.slice(2)));
}

async function cloneMacApp(sourcePath, destinationPath) {
  await execFileAsync("/bin/cp", ["-cR", sourcePath, destinationPath]);
}

async function isReusableWrapper(wrapperPath, electronAppPath, signing) {
  try {
    const [info, executable] = await Promise.all([
      readFile(path.join(wrapperPath, "Contents", "Info.plist"), "utf8"),
      stat(path.join(wrapperPath, "Contents", "MacOS", "Electron")),
    ]);
    if (!executable.isFile() || !info.includes(plistString(wrapperSourceKey, electronAppPath))
      || !info.includes(`<string>${bundleIdentifier}</string>`) || !info.includes(`<string>${productName}</string>`)) return false;
    await execFileAsync("/usr/bin/codesign", ["--verify", "--deep", "--strict", wrapperPath]);
    // 서명 ID가 고른 것과 다르면(adhoc으로 물러났던 래퍼 포함) 다시 서명한다.
    const { stderr } = await execFileAsync("/usr/bin/codesign", ["-dvv", wrapperPath]);
    const requirement = signing.identity === "-" ? (await execFileAsync("/usr/bin/codesign", ["-d", "-r-", wrapperPath])).stdout : "";
    return isReusableDevSignature(signing, stderr, requirement);
  } catch {
    return false;
  }
}

function replacePlistString(plist, key, value) {
  const entry = new RegExp(`(<key>${escapeRegExp(key)}</key>\\s*<string>)([\\s\\S]*?)(</string>)`);
  if (!entry.test(plist)) throw new Error(`Electron Info.plist is missing ${key}`);
  return plist.replace(entry, `$1${escapeXml(value)}$3`);
}

function appendPlistString(plist, key, value) {
  const closingDict = plist.lastIndexOf("</dict>");
  if (closingDict === -1) throw new Error("Electron Info.plist is missing its root dictionary");
  return `${plist.slice(0, closingDict)}  <key>${key}</key><string>${escapeXml(value)}</string>\n${plist.slice(closingDict)}`;
}

function plistString(key, value) {
  return `<key>${key}</key><string>${escapeXml(value)}</string>`;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&");
}

function escapeXml(value) {
  return value.replace(/[&<>\"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&apos;" })[character]);
}

function run(command, args) {
  // windowsHide를 걸지 않는다. 여기서 띄우는 것은 GUI 프로세스(electron.exe)라 숨길 콘솔 창이 없고, Windows에서는
  // STARTUPINFO가 SW_HIDE가 되어 주 창이 숨은 채로 떠서 그 창을 부모로 한 모달까지 보이지 않는다.
  const child = spawn(command, args, { cwd: desktopDirectory, env: process.env, stdio: "inherit" });
  return new Promise((resolve) => {
    child.on("error", () => resolve(1));
    child.on("exit", (code, signal) => resolve(typeof code === "number" ? code : signal ? 1 : 0));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  void main().then((code) => { process.exitCode = code; }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
