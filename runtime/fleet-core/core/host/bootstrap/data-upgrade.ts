import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { ensureSafeDirectory, writeAtomicSync } from "@fleet-console/infra";
import { CONSOLE_DATA_DIRECTORIES, CONSOLE_DATA_FILES, type ConsoleDataFile } from "@fleet-console/protocol/lifecycle/console-data";
import { RETIRED_CONSOLE_FILES } from "@fleet-console/protocol/lifecycle/console-data-retired";

import { upgradeConsoleSettings } from "../../../features/settings/host/settings-upgrade.js";

/**
 * 옛 구조의 Console 데이터를 `console-data.ts`의 자리로 한 번 옮긴다. 이 파일, `console-data-retired.ts`,
 * `settings-upgrade.ts`와 부르는 곳 두 줄(`paths.ts`, `server.ts`)을 지우면 옮기기가 통째로 없어진다.
 *
 * 복사하지 않고 이름만 바꾸므로 로그인 파일은 늘 한 곳에만 있다. 항목마다 지금 있는 것을 보고 정하므로 중간에
 * 끊겨도 다음 기동이 남은 것을 잇는다. 옮기지 못한 파일은 `retiredFileInUse`가 이번 실행에서 옛 자리로 답한다.
 */
export function upgradeConsoleData(options: {
  readonly dir: string;
  readonly fleetDataDir: string;
  readonly warn?: (message: string) => void;
  readonly now?: () => number;
}): void {
  const { dir } = options;
  const warn = options.warn ?? console.warn;
  const stamp = (options.now ?? Date.now)();
  const attempt = (name: string, run: () => void): void => {
    // 로그에는 파일 이름과 오류 코드만 적는다. 원문 오류에는 사용자 경로가 들어 있다.
    try { run(); } catch (error) { warn(`[fleet-console] ${name} not upgraded: ${(error as NodeJS.ErrnoException).code ?? "failed"}; original kept`); }
  };
  if (!isDirectory(dir)) return;

  // Fleet 루트가 Console 데이터의 집이던 시절의 자리. 체크아웃별 개발 슬롯이 사용자의 루트에서 가져가지 않게 부모일 때만 본다.
  const roots = path.resolve(options.fleetDataDir, "console") === path.resolve(dir) ? [dir, options.fleetDataDir] : [dir];
  if (roots.length > 1) attempt("workspaces", () => {
    const [from, to] = [path.join(options.fleetDataDir, "workspaces"), path.join(dir, "workspaces")];
    if (isDirectory(from) && !stat(to)) rename(from, to);
  });
  attempt("settings.json", () => composeLayoutAndSettings(dir, roots[1], stamp));
  attempt("errors.jsonl", () => moveLog(dir));
  attempt("avatars.json", () => renameAvatarKeys(path.join(dir, "avatars.json")));
  for (const { from, to } of RETIRED_CONSOLE_FILES) for (const root of roots) {
    // 루트의 옛 자리는 모델 설정과 키 둘뿐이다. 다른 이름은 사용자의 파일일 수 있다.
    if (root !== dir && to !== "modelAuth" && to !== "modelSettings") continue;
    attempt(from, () => {
      const source = path.join(root, from);
      move(dir, source, CONSOLE_DATA_FILES[to], stamp);
      if (!stat(source)) clearLeftovers(source, path.join(dir, CONSOLE_DATA_FILES[to]));
    });
  }
  // 자동 실행 정책의 옛 저장소. 만들거나 다시 켜는 길이 없어진 뒤 남은 기록이다.
  attempt("console-use", () => { if (isDirectory(path.join(dir, "console-use"))) removeFile(path.join(dir, "console-use", "state.json")); });
  for (const empty of ["ai-gateway", "approvals", "console-use"]) attempt(empty, () => {
    const directory = path.join(dir, empty);
    if (isDirectory(directory) && fs.readdirSync(directory).length === 0) fs.rmdirSync(directory);
  });
}

/** 새 자리가 비어 있고 옛 자리에만 파일이 있으면 그 경로. 잠금 전에 읽는 실행과 옮기지 못한 파일이 여기로 온다. */
export function retiredFileInUse(dir: string, name: ConsoleDataFile): string | null {
  const retired = RETIRED_CONSOLE_FILES.find(({ to }) => to === name);
  if (!retired || stat(path.join(dir, CONSOLE_DATA_FILES[name]))) return null;
  const file = path.join(dir, retired.from);
  try { return isFile(file) ? file : null; } catch { return null; }
}

/**
 * 화면 배치는 두 파일에 나뉘어 있었다. 합친 것을 먼저 쓰고, 설정에서 옛 항목을 빼고, 옛 파일을 마지막에 지운다.
 * 새 배치가 이미 있는데 옛 자리의 것이 다르면 옛 버전으로 돌아갔다 온 것이므로 옆에 남긴다.
 */
function composeLayoutAndSettings(dir: string, fleetRoot: string | undefined, stamp: number): void {
  const settingsFile = path.join(dir, CONSOLE_DATA_FILES.settings);
  const workbenchFile = path.join(dir, CONSOLE_DATA_FILES.workbench);
  const conversationFile = path.join(dir, "conversation-workbench.json");
  const settings = readObject(settingsFile);
  const conversations = object(readObject(conversationFile)?.layouts);
  const first = stat(workbenchFile) === null;
  const fleetSettingsFile = fleetRoot ? path.join(fleetRoot, "settings.json") : undefined;
  const { settings: next, sidebar, fleetSidebar, adoptedFleetAgent } = upgradeConsoleSettings(settings, {
    remoteListener: readObject(path.join(dir, CONSOLE_DATA_DIRECTORIES.remote, "listener.json")),
    fleetAgentOptions: fleetSettingsFile ? readObject(fleetSettingsFile) : undefined,
  });
  const layout = { ...(sidebar ? { sidebar } : {}), ...(fleetSidebar ? { fleetSidebar } : {}), ...(conversations ? { conversations } : {}) };
  if (first ? settings || conversations : Object.keys(layout).length > 0) {
    const current = first ? undefined : readObject(workbenchFile);
    const known = current && Object.entries(layout).every(([key, value]) => isDeepStrictEqual(current[key], value));
    if (!known) write(first ? workbenchFile : `${workbenchFile}.older-${stamp}`, { version: 1, ...layout });
  }
  if (next && !isDeepStrictEqual(next, settings)) write(settingsFile, next);
  if (adoptedFleetAgent) removeFile(fleetSettingsFile!);
  if (conversations) removeFile(conversationFile);
  if (!stat(conversationFile)) clearLeftovers(conversationFile);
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

function move(dir: string, source: string, relative: string, stamp: number): void {
  // 링크와 폴더는 우리가 만든 파일이 아니다. 따라가지도 옮기지도 않는다.
  if (!isFile(source)) return;
  let target = path.join(dir, relative);
  prepareParent(dir, relative);
  const taken = stat(target);
  if (taken && !taken.isFile()) throw new Error("unsafe_target");
  if (taken && fs.readFileSync(source).equals(fs.readFileSync(target))) { removeFile(source); return; }
  if (taken) target = `${target}.older-${stamp}`;
  if (process.platform !== "win32") fs.chmodSync(source, 0o600);
  rename(source, target);
}

/** 옮긴 파일에 딸린 것. 끝난 잠금과 쓰다 만 사본은 걷고, 깨져서 따로 둔 원본은 함께 옮긴다. */
function clearLeftovers(source: string, target?: string): void {
  const [directory, name] = [path.dirname(source), path.basename(source)];
  if (!isDirectory(directory)) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory() && entry.name === `${name}.lock`) fs.rmSync(file, { recursive: true, force: true });
    else if (entry.isFile() && entry.name.startsWith(`${name}.`) && entry.name.endsWith(".tmp")) removeFile(file);
    else if (target && entry.isFile() && entry.name.startsWith(`${name}.broken-`)) rename(file, `${target}${entry.name.slice(name.length)}`);
  }
}

/** Windows에서는 백신이나 색인기가 잠깐 쥔 파일의 이름을 바꿀 수 없다. */
function rename(from: string, to: string): void {
  for (let tries = 0; ; tries++) {
    try { fs.renameSync(from, to); return; } catch (error) {
      if (tries >= 20 || process.platform !== "win32" || !["EACCES", "EBUSY", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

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
