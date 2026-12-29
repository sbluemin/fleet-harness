import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { ensureSafeDirectory, writeAtomicSync } from "@fleet-console/infra";
import { CONSOLE_DATA_DIRECTORIES, CONSOLE_DATA_FILES, type ConsoleDataDirectory, type ConsoleDataFile } from "@fleet-console/protocol/lifecycle/console-data";
import { RETIRED_CONSOLE_DIRECTORIES, RETIRED_CONSOLE_FILES } from "@fleet-console/protocol/lifecycle/console-data-retired";

import { layoutInConsoleSettings, upgradeConsoleSettings } from "../../../features/settings/host/settings-upgrade.js";

/**
 * 옛 구조의 Console 데이터를 `console-data.ts`의 자리로 한 번 옮긴다. 이 파일, `console-data-retired.ts`,
 * `settings-upgrade.ts`와 부르는 곳 두 줄(`paths.ts`, `server.ts`)을 지우면 옮기기가 통째로 없어진다.
 *
 * 복사하지 않고 이름만 바꾸므로 로그인 파일은 늘 한 곳에만 있다. 항목마다 지금 있는 것을 보고 정하므로 중간에
 * 끊겨도 다음 기동이 남은 것을 잇는다. 옮기지 못한 것은 `retiredFileInUse`와
 * `retiredDirectoryInUse`가 이번 실행에서 옛 자리로 답한다. 새 자리에 파일이 있으면 새 것이 이기고 옛 자리의 것은 지운다. 옆에 남기는 사본은 없다.
 */
export function upgradeConsoleData(options: {
  readonly dir: string;
  readonly fleetDataDir: string;
  readonly warn?: (message: string) => void;
}): void {
  const { dir } = options;
  const warn = options.warn ?? console.warn;
  const attempt = (name: string, run: () => void): void => {
    // 로그에는 파일 이름과 오류 코드만 적는다. 원문 오류에는 사용자 경로가 들어 있다.
    try { run(); } catch (error) { warn(`[fleet-console] ${name} not upgraded: ${(error as NodeJS.ErrnoException).code ?? "failed"}; original kept`); }
  };
  if (!isDirectory(dir)) return;

  const fleetRoot = ownFleetRoot(dir, options.fleetDataDir);
  if (fleetRoot) attempt("workspaces", () => {
    const [from, to] = [path.join(fleetRoot, "workspaces"), path.join(dir, "workspaces")];
    if (isDirectory(from) && !stat(to)) rename(from, to);
  });
  attempt("settings.json", composeLayout(dir, fleetRoot));
  attempt("errors.jsonl", () => moveLog(dir));
  attempt("avatars.json", () => renameAvatarKeys(path.join(dir, "avatars.json")));
  // 최근 자리를 옮기지 못하면 더 옛 자리로 넘어가지 않는다. 옛 것이 새 자리를 차지하면 다음 기동이 최근 것을 지운다.
  for (const retired of RETIRED_CONSOLE_FILES) attempt(retired.from, () => {
    for (const source of retiredPlaces(dir, options.fleetDataDir, retired)) {
      move(dir, source, CONSOLE_DATA_FILES[retired.to]);
      if (!stat(source)) clearLeftovers(source, path.join(dir, CONSOLE_DATA_FILES[retired.to]));
    }
  });
  for (const retired of RETIRED_CONSOLE_DIRECTORIES) attempt(retired.from, () => moveDirectory(dir, retired));
  for (const file of PLUGIN_PATH_RECORDS) attempt(`plugins/${file}`, () => repointPlugins(dir, file));
  // 자동 실행 정책의 옛 저장소. 만들거나 다시 켜는 길이 없어진 뒤 남은 기록이다.
  attempt("console-use", () => { if (isDirectory(path.join(dir, "console-use"))) removeFile(path.join(dir, "console-use", "state.json")); });
  for (const empty of ["ai-gateway", "approvals", "console-use"]) attempt(empty, () => {
    const directory = path.join(dir, empty);
    if (isDirectory(directory) && fs.readdirSync(directory).length === 0) fs.rmdirSync(directory);
  });
}

/** 새 자리가 비어 있고 옛 자리에만 파일이 있으면 그 경로. 잠금 전에 읽는 실행과 옮기지 못한 파일이 여기로 온다. */
export function retiredFileInUse(dir: string, fleetDataDir: string, name: ConsoleDataFile): string | null {
  const retired = RETIRED_CONSOLE_FILES.find(({ to }) => to === name);
  if (!retired || stat(path.join(dir, CONSOLE_DATA_FILES[name]))) return null;
  return retiredPlaces(dir, fleetDataDir, retired).find((file) => { try { return isFile(file); } catch { return false; } }) ?? null;
}

/** 새 자리를 아직 쓰지 않는데 옛 폴더가 남아 있으면 그 경로. 옮기지 못했거나 사람이 링크로 바꿔 둔 폴더가 여기로 온다. */
export function retiredDirectoryInUse(dir: string, name: ConsoleDataDirectory): string | null {
  const retired = RETIRED_CONSOLE_DIRECTORIES.find(({ to }) => to === name);
  if (!retired) return null;
  const source = path.join(dir, retired.from);
  return stat(source) && !isSettled(dir, retired) ? source : null;
}

/** Fleet 루트가 Console 데이터의 집이던 시절의 자리. 체크아웃별 개발 슬롯이 사용자의 루트에서 가져가지 않게 부모일 때만 본다. */
function ownFleetRoot(dir: string, fleetDataDir: string): string | undefined {
  return path.resolve(fleetDataDir, "console") === path.resolve(dir) ? fleetDataDir : undefined;
}

/** 이 파일이 있었을 수 있는 옛 자리, 최근 것부터. 옮기기와 이번 실행의 대체 경로가 같은 목록을 봐야 못 옮긴 원본을 빈 것으로 덮지 않는다. */
function retiredPlaces(dir: string, fleetDataDir: string, { from, to }: (typeof RETIRED_CONSOLE_FILES)[number]): string[] {
  // 루트의 옛 자리는 모델 설정과 키 둘뿐이다. 다른 이름은 사용자의 파일일 수 있다.
  const fleetRoot = to === "modelAuth" || to === "modelSettings" ? ownFleetRoot(dir, fleetDataDir) : undefined;
  return [dir, ...(fleetRoot ? [fleetRoot] : [])].map((root) => path.join(root, from));
}

/**
 * 화면 배치는 설정과 대화 배치 두 파일에 나뉘어 있었다. 합친 것을 저장한 뒤, 설정에서 옛 항목을 빼고 옛 파일을 지우는 일을 돌려준다.
 *
 * 옛 배치를 읽지 못하거나 합친 것을 저장하지 못하면 기동을 멈춘다. 그대로 켜면 이번 실행이 빈 배치를 저장하고, 다음 기동은 그것이
 * 이긴 줄 알고 옛 배치를 지운다. 돌려준 일은 실패해도 잃는 배치가 없어 다음 기동이 잇는다.
 */
function composeLayout(dir: string, fleetRoot: string | undefined): () => void {
  const settingsFile = path.join(dir, CONSOLE_DATA_FILES.settings);
  const workbenchFile = path.join(dir, CONSOLE_DATA_FILES.workbench);
  const conversationFile = path.join(dir, "conversation-workbench.json");
  try {
    if (!stat(workbenchFile)) patiently(() => {
      const settings = readObject(settingsFile);
      const conversations = object(readObject(conversationFile)?.layouts);
      if (settings || conversations) write(workbenchFile, { version: 1, ...layoutInConsoleSettings(settings), ...(conversations ? { conversations } : {}) });
    });
  } catch (error) {
    throw new Error(`The saved screen layout could not be upgraded (${(error as NodeJS.ErrnoException).code ?? "failed"}). The original files are kept; start Console again to retry.`);
  }
  return () => {
    const fleetSettingsFile = fleetRoot ? path.join(fleetRoot, "settings.json") : undefined;
    const settings = readObject(settingsFile);
    const { settings: next, adoptedFleetAgent } = upgradeConsoleSettings(settings, {
      remoteListener: readObject(path.join(dir, CONSOLE_DATA_DIRECTORIES.remote, "listener.json")),
      fleetAgentOptions: fleetSettingsFile ? readObject(fleetSettingsFile) : undefined,
    });
    if (next && !isDeepStrictEqual(next, settings)) patiently(() => write(settingsFile, next));
    if (adoptedFleetAgent) removeFile(fleetSettingsFile!);
    if (stat(workbenchFile)) removeFile(conversationFile);
    if (!stat(conversationFile)) clearLeftovers(conversationFile, workbenchFile);
  };
}

/** 목표를 `operation`이라 부르던 시절의 얼굴 키. 같은 목표의 지금 키가 있으면 그 얼굴이 이긴다. */
function renameAvatarKeys(file: string): void {
  const book = readObject(file);
  const avatars = object(book?.avatars);
  if (!avatars || !Object.keys(avatars).some((key) => key.startsWith("operation:"))) return;
  const renamed = Object.entries(avatars).map(([key, face]) => [key.replace(/^operation:/, "objective:"), key.startsWith("objective:") ? face : avatars[key.replace(/^operation:/, "objective:")] ?? face]);
  write(file, { ...book, avatars: Object.fromEntries(renamed) });
}

/** 로그는 잠금 전에도 써져서 새 자리가 먼저 생길 수 있다. 그때 옛 로그는 지난 로그의 자리로 간다. */
function moveLog(dir: string): void {
  const current = path.join(dir, "errors.jsonl");
  const target = path.join(dir, CONSOLE_DATA_FILES.failureLog);
  if (!isFile(current) && !isFile(`${current}.1`)) return;
  prepareParent(dir, CONSOLE_DATA_FILES.failureLog);
  if (isFile(`${current}.1`)) { if (stat(`${target}.1`)) removeFile(`${current}.1`); else rename(`${current}.1`, `${target}.1`); }
  if (isFile(current) && isFile(target)) rename(current, `${target}.1`);
}

function prepareParent(dir: string, relative: string): void {
  let at = dir;
  for (const part of path.dirname(relative).split("/")) ensureSafeDirectory(at = path.join(at, part));
}

function move(dir: string, source: string, relative: string): void {
  // 링크와 폴더는 우리가 만든 파일이 아니다. 따라가지도 옮기지도 않는다. 옛 파일이 든 폴더가 링크여도 같다.
  const folder = path.dirname(source);
  if (!isFile(source) || (path.dirname(folder) === path.resolve(dir) && !isDirectory(folder))) return;
  // 새 자리의 폴더가 링크면 여기서 멈춘다. 링크 너머의 파일을 새 것으로 보고 원본을 지우지 않는다.
  prepareParent(dir, relative);
  const target = path.join(dir, relative);
  const taken = stat(target);
  if (taken && !taken.isFile()) throw new Error("unsafe_target");
  if (taken) { removeFile(source); return; }
  if (process.platform !== "win32") fs.chmodSync(source, 0o600);
  rename(source, target);
}

/** 새 자리를 주인이 쓰고 있는가. 참이면 옛 폴더를 지우므로, 중간 폴더까지 링크를 거치지 않는 우리 폴더여야 한다. */
function isSettled(dir: string, { to, settledBy }: (typeof RETIRED_CONSOLE_DIRECTORIES)[number]): boolean {
  const relative = CONSOLE_DATA_DIRECTORIES[to];
  const target = path.join(dir, relative);
  return isDirectory(target) && isFile(path.join(target, settledBy))
    && fs.realpathSync.native(target) === path.join(fs.realpathSync.native(dir), relative);
}

/** 폴더는 통째로 이름을 바꾼다. 그래서 끊겨도 한 폴더의 내용이 두 자리로 갈리지 않는다. */
function moveDirectory(dir: string, retired: (typeof RETIRED_CONSOLE_DIRECTORIES)[number]): void {
  const source = path.join(dir, retired.from);
  if (!isDirectory(source)) return;
  if (isSettled(dir, retired)) { fs.rmSync(source, { recursive: true, force: true, maxRetries: 5 }); return; }
  const relative = CONSOLE_DATA_DIRECTORIES[retired.to];
  if (relative.includes("/")) {
    // 플러그인을 옮기지 못한 실행에서 로그인만 먼저 옮기면 `plugins/`가 생겨 다음 실행의 이름 바꾸기를 막는다.
    if (retiredDirectoryInUse(dir, "plugins")) return;
    prepareParent(dir, relative);
  }
  const target = path.join(dir, relative);
  if (stat(target)) {
    if (!isDirectory(target)) throw new Error("unsafe_target");
    // 주인이 쓴 적 없는 폴더다. 든 것을 옛 폴더로 모은 뒤 함께 옮긴다. 이름이 겹치면 아무것도 덮지 않고 옛 자리를 계속 쓴다.
    const strays = fs.readdirSync(target);
    if (strays.some((name) => stat(path.join(source, name)))) throw new Error("unsafe_target");
    for (const name of strays) rename(path.join(target, name), path.join(source, name));
    fs.rmdirSync(target);
  }
  rename(source, target);
}

/** 플러그인의 절대 경로를 적어 두는 파일. 앞의 것은 Fleet이, 뒤의 둘은 Claude Code CLI가 쓴다. */
const PLUGIN_PATH_RECORDS = ["registry.json", "claude/plugins/installed_plugins.json", "claude/plugins/known_marketplaces.json"] as const;

/** 폴더를 옮긴 뒤 끊겨도 다음 기동이 잇도록, 옮겼는지가 아니라 옛 경로가 남았는지를 본다. */
function repointPlugins(dir: string, name: (typeof PLUGIN_PATH_RECORDS)[number]): void {
  const plugins = path.join(dir, CONSOLE_DATA_DIRECTORIES.plugins);
  const file = path.join(plugins, name);
  if (retiredDirectoryInUse(dir, "plugins") || !isDirectory(plugins) || !isFile(file)) return;
  const before = patiently(() => fs.readFileSync(file, "utf8"));
  // `registry.json`은 경로를 JSON 문자열 안의 JSON에 넣어 Windows의 역슬래시가 두 번 이스케이프된다.
  const quoted = (value: string): string => JSON.stringify(value).slice(1, -1);
  let after = before;
  for (const root of new Set([path.resolve(dir), fs.realpathSync.native(dir)])) {
    let [from, to] = [path.join(root, RETIRED_CONSOLE_DIRECTORIES.find(({ to }) => to === "plugins")!.from), path.join(root, CONSOLE_DATA_DIRECTORIES.plugins)];
    for (let depth = 0; depth < 2; depth++) {
      [from, to] = [quoted(from), quoted(to)];
      const found = new RegExp(`${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[\\\\/"])`, process.platform === "win32" ? "gi" : "g");
      after = after.replace(found, () => to);
    }
  }
  if (after !== before) patiently(() => writeAtomicSync(file, after, { mode: fs.statSync(file).mode & 0o777 }));
}

/** 옮긴 파일에 딸린 것. 끝난 잠금과 쓰다 만 사본을 걷는다. 깨져서 비켜 둔 원본은 새 자리에 파일이 있을 때만 지운다. */
function clearLeftovers(source: string, target: string): void {
  const [directory, name] = [path.dirname(source), path.basename(source)];
  if (!isDirectory(directory)) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory() && entry.name === `${name}.lock`) fs.rmSync(file, { recursive: true, force: true });
    else if (entry.isFile() && entry.name.startsWith(`${name}.`) && entry.name.endsWith(".tmp")) removeFile(file);
    else if (entry.isFile() && entry.name.startsWith(`${name}.broken-`) && stat(target)) removeFile(file);
  }
}

/** Windows에서는 백신이나 색인기가 잠깐 쥔 파일을 읽거나 이름을 바꿀 수 없다. */
function patiently<T>(run: () => T): T {
  for (let tries = 0; ; tries++) {
    try { return run(); } catch (error) {
      if (tries >= 20 || process.platform !== "win32" || !["EACCES", "EBUSY", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}
function rename(from: string, to: string): void { patiently(() => fs.renameSync(from, to)); }

function write(file: string, value: unknown): void { writeAtomicSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 }); }
function stat(file: string): fs.Stats | null { return fs.lstatSync(file, { throwIfNoEntry: false }) ?? null; }
function isFile(file: string): boolean { return stat(file)?.isFile() === true; }
function isDirectory(file: string): boolean { return stat(file)?.isDirectory() === true; }
function removeFile(file: string): void { if (isFile(file)) fs.rmSync(file, { force: true }); }
function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
/** 없거나 깨진 파일은 옮길 것이 없다. 잠깐 읽지 못한 것은 던져서 이번 기동의 이 단계만 미룬다. */
function readObject(file: string): Record<string, unknown> | undefined {
  if (!isFile(file)) return undefined;
  const bytes = fs.readFileSync(file, "utf8");
  try { return object(JSON.parse(bytes)); } catch { return undefined; }
}
