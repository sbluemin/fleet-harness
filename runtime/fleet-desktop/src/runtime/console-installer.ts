import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { DESKTOP_RESOURCE_ROOT_MARKER, formatDesktopResourceRootMarker, isDesktopResourceRootMarkerValid } from "@fleet-console/protocol/desktop";
import { FLEET_CORE_PACKAGE_NAME, isExperimentConsoleVersion, isStableConsoleVersion, type ConsoleReleaseManifest } from "@fleet-console/protocol/release";

import { withNodeSystemCa } from "../child-env.js";

import { satisfiesNodeEngine } from "./node-bootstrap.js";
import { canReplaceConsole, downloadVerifiedConsoleTarball } from "./release-check.js";
import type { RuntimePaths } from "./runtime-paths.js";

export interface ConsoleInstallerFileSystem {
  mkdir(path: string): Promise<void>;
  readFile(path: string): Promise<string>;
  readdir(path: string): Promise<readonly string[]>;
  rename(from: string, to: string): Promise<void>;
  rm(path: string): Promise<void>;
  stat(path: string): Promise<void>;
  writeFile(path: string, content: string): Promise<void>;
}

export interface ConsoleInstallerDependencies {
  readonly environment?: NodeJS.ProcessEnv;
  readonly fileSystem: ConsoleInstallerFileSystem;
  readonly run: (command: string, arguments_: readonly string[], options: { readonly env: NodeJS.ProcessEnv; readonly signal?: AbortSignal }) => Promise<void>;
  readonly randomSuffix: () => string;
  /** Returns the absolute path of a tarball whose size and sha256 already match the manifest. */
  readonly downloadTarball?: (release: ConsoleReleaseManifest, directory: string) => Promise<string>;
}

export interface InstallConsoleOptions {
  readonly paths: RuntimePaths;
  readonly nodeRoot: string;
  readonly packageName: string;
  readonly release: ConsoleReleaseManifest;
  /** Only an explicit release-tag override may install an `X.Y.Z-exp.N` build. */
  readonly allowExperimentVersion?: boolean;
  readonly nodeRuntimeVersion: string;
  readonly platform: NodeJS.Platform;
  /** 부재 = 현재 프로세스의 아키텍처. platform과 같이 주입 가능해야 호스트 아키텍처와 무관하게 검증된다. */
  readonly architecture?: string;
  readonly dependencies?: ConsoleInstallerDependencies;
  /** Staging is verified, but the live tree is still untouched. */
  readonly beforePromote?: () => Promise<void>;
  readonly canPromote?: () => boolean;
}

export interface InstalledConsole {
  readonly root: string;
  readonly version: string;
}

const STAGING_PREFIX = ".staging-";
/** 설치와 준비는 겹칠 수 있다. 접두사가 달라야 한쪽의 정리가 다른 쪽이 쓰는 폴더를 지우지 않는다. */
const PREPARATION_PREFIX = ".prepare-";

export async function installConsole(options: InstallConsoleOptions): Promise<InstalledConsole> {
  return stageConsole(options, STAGING_PREFIX, async (staging, fileSystem) => {
    await options.beforePromote?.();
    await replaceLatest(options.paths.latest, staging, fileSystem, options.canPromote, options.platform);
    return options.paths.latest;
  });
}

/** 실행 중인 `latest`는 건드리지 않고, 다음 시작이 이름만 바꿔 쓸 검증된 설치본을 만든다. */
export async function prepareConsole(options: Omit<InstallConsoleOptions, "beforePromote" | "canPromote"> & { readonly signal?: AbortSignal }): Promise<InstalledConsole> {
  return stageConsole(options, PREPARATION_PREFIX, async (staging, fileSystem) => {
    await readThrough(staging, options.signal);
    options.signal?.throwIfAborted();
    await retryWindowsLock(options.platform, () => fileSystem.rm(options.paths.prepared));
    await retryWindowsLock(options.platform, () => fileSystem.rename(staging, options.paths.prepared));
    return options.paths.prepared;
  });
}

/**
 * 갓 설치한 파일은 처음 열릴 때 Windows의 실시간 검사를 받아 Console 기동을 몇 초 늦춘다.
 * 준비하는 동안 한 번 읽어 그 비용을 다음 시작에서 덜어낸다. 읽지 못해도 준비본은 그대로 쓸 수 있다.
 */
async function readThrough(root: string, signal?: AbortSignal): Promise<void> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (signal?.aborted) return;
    if (entry.isFile()) await readFile(path.join(entry.parentPath, entry.name)).catch(() => undefined);
  }
}

/**
 * Console을 켜기 직전, 준비한 Core로 전환할 수 있으면 `latest`로 바꾼다. 시작을 붙잡지 않도록 이름만 바꾸고,
 * 물러난 폴더는 `sweepConsolePreparations`가 화면이 열린 뒤 지운다. 쓰지 못한 준비본은 버리고 `latest`를 그대로 둔다.
 */
export async function promotePreparedConsole(paths: RuntimePaths, nodeRuntimeVersion: string, dependencies: Pick<ConsoleInstallerDependencies, "fileSystem" | "randomSuffix"> = createConsoleInstallerDependencies(), platform: NodeJS.Platform = process.platform): Promise<string | null> {
  const { fileSystem } = dependencies;
  if (!await pathExists(paths.prepared, fileSystem)) return null;
  const retire = async (target: string): Promise<void> => {
    try { await fileSystem.rename(target, path.join(paths.console, `${PREPARATION_PREFIX}${dependencies.randomSuffix()}`)); } catch { /* 다음 정리에서 다시 시도한다. */ }
  };
  try {
    const prepared = await readPackage(paths.prepared, fileSystem);
    const { version } = prepared;
    if (!canPromotePrepared(prepared, await readPackage(paths.latest, fileSystem))) {
      await retire(paths.prepared);
      return null;
    }
    await verifyInstallation(paths.prepared, FLEET_CORE_PACKAGE_NAME, version, nodeRuntimeVersion, fileSystem);
    await replaceLatest(paths.latest, paths.prepared, fileSystem, undefined, platform, retire);
    return version;
  } catch (error) {
    await retire(paths.prepared);
    throw error;
  }
}

/** 끊긴 준비와 물러난 폴더, 교체할 수 없는 준비본을 지운다. 이 앱의 준비가 돌지 않을 때만 부른다. */
export async function sweepConsolePreparations(paths: RuntimePaths, fileSystem: ConsoleInstallerFileSystem = createConsoleInstallerDependencies().fileSystem): Promise<void> {
  const entries = await fileSystem.readdir(paths.console).catch((): readonly string[] => []);
  for (const entry of entries) if (entry.startsWith(PREPARATION_PREFIX)) await bestEffortCleanup(path.join(paths.console, entry), fileSystem);
  if (!entries.includes(path.basename(paths.prepared))) return;
  const [prepared, latest] = await Promise.all([paths.prepared, paths.latest].map((root) => readPackage(root, fileSystem).catch(() => null)));
  if (!prepared || !latest || !canPromotePrepared(prepared, latest)) await bestEffortCleanup(paths.prepared, fileSystem);
}

async function stageConsole(options: InstallConsoleOptions & { readonly signal?: AbortSignal }, prefix: string, publish: (staging: string, fileSystem: ConsoleInstallerFileSystem) => Promise<string>): Promise<InstalledConsole> {
  const version = options.release.version;
  if (!isStableConsoleVersion(version) && !(options.allowExperimentVersion === true && isExperimentConsoleVersion(version))) throw new Error("console_install_version_invalid");
  const dependencies = options.dependencies ?? createConsoleInstallerDependencies();
  const downloadTarball = dependencies.downloadTarball ?? ((release, directory) => downloadVerifiedConsoleTarball(release, { directory }));
  const { fileSystem } = dependencies;
  const { platform } = options;
  const staging = path.join(options.paths.console, `${prefix}${dependencies.randomSuffix()}`);
  // The tarball sits beside staging, never inside it, so it cannot be promoted with the install.
  // Sharing the staging prefix lets the matching cleanup remove it after an interrupted run.
  const download = `${staging}.download`;
  try {
    await fileSystem.mkdir(options.paths.console);
    if (prefix === STAGING_PREFIX) await reconcileConsoleInstallations(options.paths, fileSystem, platform);
    await retryWindowsLock(platform, () => fileSystem.rm(staging));
    await retryWindowsLock(platform, () => fileSystem.rm(download));
    await fileSystem.mkdir(staging);
    const tarballPath = await downloadTarball(options.release, download);
    options.signal?.throwIfAborted();
    const npmUserConfiguration = path.join(staging, ".npmrc");
    const npmGlobalConfiguration = path.join(staging, ".npmrc-global");
    await fileSystem.writeFile(npmUserConfiguration, "");
    await fileSystem.writeFile(npmGlobalConfiguration, "");
    // npm 셔뱅(#!/usr/bin/env node)·Windows .cmd 직접 실행은 시스템 Node 부재/spawn 보안 정책에서 깨지므로
    // 번들 node 바이너리로 npm-cli.js를 직접 구동한다. 단, 이것만으로는 lifecycle 스크립트가 `node`를 찾지
    // 못하므로(npm은 실행 node의 dir을 자식 PATH에 넣지 않음) createConsoleInstallerEnvironment가 PATH에 주입한다.
    const node = nodeBinaryPath(options.nodeRoot, options.platform);
    const env = createConsoleInstallerEnvironment(dependencies.environment, npmUserConfiguration, npmGlobalConfiguration, path.dirname(node), platform);
    await dependencies.run(node, [npmCliPath(options.nodeRoot, options.platform), "install", "--prefix", staging, "--global=false", "--force=false", "--package-lock=false", "--no-audit", "--no-fund", tarballPath], options.signal ? { env, signal: options.signal } : { env });
    // 실패한 prefix는 통째로 폐기한다. 성공 시에는 임시 설정 파일이 latest로 넘어가지 않게 한다.
    await retryWindowsLock(platform, () => fileSystem.rm(npmUserConfiguration));
    await retryWindowsLock(platform, () => fileSystem.rm(npmGlobalConfiguration));
    await normalizePrefixInstallation(staging, options.packageName, fileSystem, platform);
    await verifyInstallation(staging, options.packageName, version, options.nodeRuntimeVersion, fileSystem);
    return { root: await publish(staging, fileSystem), version };
  } catch (error) {
    await bestEffortCleanup(staging, fileSystem, platform);
    throw error;
  } finally {
    await bestEffortCleanup(download, fileSystem, platform);
  }
}

export function createConsoleInstallerDependencies(): ConsoleInstallerDependencies {
  return {
    environment: process.env,
    fileSystem: {
      mkdir: async (target) => { await mkdir(target, { recursive: true }); },
      readFile: async (target) => readFile(target, "utf8"),
      readdir,
      rename,
      rm: async (target) => { await rm(target, { force: true, recursive: true }); },
      stat: async (target) => { await stat(target); },
      writeFile: async (target, content) => { await writeFile(target, content); },
    },
    randomSuffix: () => Math.random().toString(36).slice(2),
    run: async (command, arguments_, options) => { await promisify(execFile)(command, [...arguments_], { ...options, windowsHide: true }); },
  };
}

export function createConsoleInstallerEnvironment(source: NodeJS.ProcessEnv = process.env, npmUserConfiguration = path.join(os.tmpdir(), "fleet-desktop-empty.npmrc"), npmGlobalConfiguration = path.join(os.tmpdir(), "fleet-desktop-empty-global.npmrc"), nodeBinDirectory?: string, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  let pathKey = platform === "win32" ? "Path" : "PATH";
  let existingPath: string | undefined;
  for (const [key, value] of Object.entries(source)) {
    const normalizedKey = key.toLowerCase();
    if (value === undefined || normalizedKey === "node_options" || normalizedKey.startsWith("npm_config_")) continue;
    // Windows 환경변수는 대소문자 무시라 PATH/Path를 하나로 보지만, POSIX는 대소문자를 구분하므로 정확히 PATH만
    // 경로 변수로 취급한다(소문자 path 등은 별개 변수로 그대로 보존) — 번들 node bin을 엉뚱한 키에 붙이지 않게.
    const isPathKey = platform === "win32" ? normalizedKey === "path" : key === "PATH";
    if (isPathKey) { pathKey = key; existingPath = value; continue; }
    environment[key] = value;
  }
  // 번들 node의 bin을 PATH 맨 앞에 둔다. npm lifecycle 스크립트는 `sh -c "node …"`로 PATH에서
  // node를 찾는데, Finder/트레이로 실행된 패키징 앱의 PATH엔 시스템 node가 없어 code 127로 설치가 깨진다.
  // npm은 실행 중인 node의 디렉토리를 자식 스크립트 PATH에 자동으로 넣어주지 않으므로 직접 주입한다.
  const pathSeparator = platform === "win32" ? ";" : ":";
  const resolvedPath = nodeBinDirectory ? (existingPath ? `${nodeBinDirectory}${pathSeparator}${existingPath}` : nodeBinDirectory) : existingPath;
  if (resolvedPath !== undefined) environment[pathKey] = resolvedPath;
  const installerEnv: NodeJS.ProcessEnv = {
    ...environment,
    npm_config_registry: "https://registry.npmjs.org/",
    npm_config_userconfig: npmUserConfiguration,
    npm_config_globalconfig: npmGlobalConfiguration,
  };
  // TLS 검사 프록시 환경 대응(issue #531): registry 조달도 OS 신뢰 저장소를 기본 신뢰한다 — 여기가 막히면
  // 최초 설치/업데이트 자체가 실패해 sidecar까지 도달하지 못한다. opt-out은 FLEET_CONSOLE_NO_SYSTEM_CA=1.
  return source.FLEET_CONSOLE_NO_SYSTEM_CA === "1" ? installerEnv : withNodeSystemCa(installerEnv);
}

export async function reconcileConsoleInstallations(paths: RuntimePaths, fileSystem: ConsoleInstallerFileSystem, platform: NodeJS.Platform = process.platform): Promise<void> {
  const backup = `${paths.latest}.rollback`;
  let hasLatest = await pathExists(paths.latest, fileSystem);
  const hasBackup = await pathExists(backup, fileSystem);
  if (!hasLatest && hasBackup) {
    await retryWindowsLock(platform, () => fileSystem.rename(backup, paths.latest));
    hasLatest = true;
  } else if (hasLatest && hasBackup) await bestEffortCleanup(backup, fileSystem);
  try {
    for (const entry of await fileSystem.readdir(paths.console)) {
      // 지난 설치의 잠금이 새 설치를 늦추거나 막지 않도록 잔여물마다 한 번만 정리한다.
      if (entry.startsWith(STAGING_PREFIX)) await bestEffortCleanup(path.join(paths.console, entry), fileSystem);
    }
  } catch (error) {
    if (!hasLatest && !isMissing(error)) throw error;
  }
}

export async function replaceLatest(latest: string, staging: string, fileSystem: ConsoleInstallerFileSystem, canPromote: () => boolean = () => true, platform: NodeJS.Platform = process.platform, discard: (backup: string) => Promise<void> = (backup) => bestEffortCleanup(backup, fileSystem)): Promise<void> {
  const promote = (from: string, to: string) => retryWindowsLock(platform, () => {
    if (!canPromote()) throw new Error("handoff_aborted");
    return fileSystem.rename(from, to);
  });
  const backup = `${latest}.rollback`;
  let movedLatest = false;
  try {
    const hasLatest = await pathExists(latest, fileSystem);
    const hasBackup = await pathExists(backup, fileSystem);
    if (!hasLatest && hasBackup) await retryWindowsLock(platform, () => fileSystem.rename(backup, latest));
    else if (hasLatest && hasBackup) await retryWindowsLock(platform, () => fileSystem.rm(backup));
    if (await pathExists(latest, fileSystem)) {
      await promote(latest, backup);
      movedLatest = true;
    }
    await promote(staging, latest);
  } catch (error) {
    if (movedLatest) {
      try {
        if (!await pathExists(latest, fileSystem)) await retryWindowsLock(platform, () => fileSystem.rename(backup, latest));
      } catch {
        // 원래 설치본 복구 실패는 호출자가 즉시 발견할 수 있도록 원인 오류를 유지한다.
      }
    }
    throw error;
  }
  // 새 latest는 이미 검증을 끝낸 설치본이다. 정리 실패가 이를 폐기하거나 부팅을 막아서는 안 되며,
  // 다음 시작의 reconciliation이 고아 rollback을 제거한다.
  if (movedLatest) await discard(backup);
}

async function normalizePrefixInstallation(root: string, packageName: string, fileSystem: ConsoleInstallerFileSystem, platform: NodeJS.Platform): Promise<void> {
  const packageRoot = path.join(root, "node_modules", packageName);
  const heldPackage = `${root}.package`;
  await retryWindowsLock(platform, () => fileSystem.rm(heldPackage));
  await retryWindowsLock(platform, () => fileSystem.rename(packageRoot, heldPackage));
  try {
    for (const entry of await fileSystem.readdir(heldPackage)) {
      await retryWindowsLock(platform, () => fileSystem.rename(path.join(heldPackage, entry), path.join(root, entry)));
    }
  } finally {
    await bestEffortCleanup(heldPackage, fileSystem, platform);
  }
  await fileSystem.writeFile(path.join(root, DESKTOP_RESOURCE_ROOT_MARKER), formatDesktopResourceRootMarker());
}

interface InstalledPackage { readonly name: string; readonly version: string }

async function readPackage(root: string, fileSystem: ConsoleInstallerFileSystem): Promise<InstalledPackage> {
  const { name, version } = JSON.parse(await fileSystem.readFile(path.join(root, "package.json"))) as Partial<InstalledPackage>;
  if (typeof name !== "string" || typeof version !== "string") throw new Error("console_install_version_invalid");
  return { name, version };
}

function canPromotePrepared(prepared: InstalledPackage, latest: InstalledPackage): boolean {
  return prepared.name === FLEET_CORE_PACKAGE_NAME
    && canReplaceConsole({ package: prepared.name, version: prepared.version }, latest.version, latest.name);
}

async function verifyInstallation(root: string, expectedName: string, expectedVersion: string, nodeRuntimeVersion: string, fileSystem: ConsoleInstallerFileSystem): Promise<void> {
  await fileSystem.stat(path.join(root, "dist", "cli.mjs"));
  await fileSystem.stat(path.join(root, "dist", "desktop-protocol.mjs"));
  await fileSystem.stat(path.join(root, "node_modules", "ws"));
  const packageJson = JSON.parse(await fileSystem.readFile(path.join(root, "package.json"))) as { name?: unknown; version?: unknown; engines?: { node?: unknown } };
  if (packageJson.name !== expectedName) throw new Error("console_install_package_mismatch");
  if (packageJson.version !== expectedVersion) throw new Error("console_install_version_mismatch");
  const engine = typeof packageJson.engines?.node === "string" ? packageJson.engines.node : null;
  if (!satisfiesNodeEngine(nodeRuntimeVersion, engine)) throw new Error("console_install_node_engine_incompatible");
  const marker = await fileSystem.readFile(path.join(root, DESKTOP_RESOURCE_ROOT_MARKER));
  if (!isDesktopResourceRootMarkerValid(marker)) throw new Error("console_install_marker_invalid");
}

function nodeBinaryPath(nodeRoot: string, platform: NodeJS.Platform): string {
  return path.join(nodeRoot, platform === "win32" ? "node.exe" : "bin/node");
}

function npmCliPath(nodeRoot: string, platform: NodeJS.Platform): string {
  return path.join(nodeRoot, platform === "win32" ? "node_modules/npm/bin/npm-cli.js" : "lib/node_modules/npm/bin/npm-cli.js");
}

async function pathExists(target: string, fileSystem: ConsoleInstallerFileSystem): Promise<boolean> {
  try {
    await fileSystem.stat(target);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

// Windows에서 네이티브 모듈을 로드한 직후 디렉터리 이동·삭제가 잠시 막힐 수 있다.
// npm이나 전체 설치는 반복하지 않고 해당 파일 연산만 최대 750ms 더 기다린다.
async function retryWindowsLock(platform: NodeJS.Platform, operation: () => Promise<void>): Promise<void> {
  if (platform !== "win32") return operation();
  const delays = [50, 100, 200, 400];
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const wait = delays[attempt];
      if (wait === undefined || typeof error !== "object" || error === null
        || !("code" in error) || (error.code !== "EPERM" && error.code !== "EBUSY")) throw error;
      await delay(wait);
    }
  }
}

async function bestEffortCleanup(target: string, fileSystem: ConsoleInstallerFileSystem, platform?: NodeJS.Platform): Promise<void> {
  try {
    if (platform) await retryWindowsLock(platform, () => fileSystem.rm(target));
    else await fileSystem.rm(target);
  } catch {
    // 정리 실패는 다음 시작으로 미루고 설치 결과를 보존한다.
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
