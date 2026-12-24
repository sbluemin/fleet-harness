import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 셸 빌드의 각 산출물은 dist 안에서 서로 다른 자리에 놓이므로 한 줄로 세우지 않고 함께 만든다.
 * dist는 여기서 한 번만 비운다. tsup의 clean이 나중에 돌면 먼저 끝난 헬퍼와 화면을 지운다.
 *
 * `--install`(릴리스 러너 전용)은 데스크톱이 번들에 담는 패키지만 설치하고, 설치를 기다리는 동안
 * node_modules가 필요 없는 네이티브 헬퍼부터 컴파일한다. 설치 스크립트는 돌리지 않는다. 저장소의
 * postinstall은 설치본에 들어가지 않는 Console까지 빌드하고, Electron은 electron-builder가 직접 받는다.
 */
const DESKTOP_PACKAGES = ["@dotobokuri/fleet-desktop", "@fleet-console/screen...", "@fleet-console/protocol", "@fleet-console/lifecycle"];

const desktopDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const started = Date.now();
const cliArguments = process.argv.slice(2);
if (cliArguments.some((argument) => argument !== "--install")) throw new Error("Usage: node scripts/build.mjs [--install]");

rmSync(join(desktopDirectory, "dist"), { recursive: true, force: true });

const installed = cliArguments.includes("--install")
  ? task("install", [pnpm("install", "--frozen-lockfile", "--ignore-scripts", ...DESKTOP_PACKAGES.flatMap((name) => ["--filter", name]))])
  : Promise.resolve(true);
const outcomes = await Promise.all([
  installed,
  task("mac-auth", [node("scripts/build-mac-auth.mjs")]),
  task("computer-use-helper", [node("scripts/build-computer-use-helper.mjs")]),
  task("windows-overlay", [node("scripts/build-windows-overlay.mjs")], installed),
  task("screen", [pnpm("build:screen")], installed),
  task("main", [
    pnpm("exec", "tsup", "--no-clean"),
    pnpm("exec", "tsup", "--config", "tsup.preload.config.ts"),
    node("../../scripts/check-dist-node-protocol.mjs", "runtime/fleet-desktop/dist"),
    node("scripts/copy-entry-assets.mjs"),
  ], installed),
]);
if (outcomes.includes(false)) process.exit(1);

/** 함께 도는 작업의 출력이 섞이지 않게 모아 두었다가 작업이 끝날 때 한꺼번에 내보낸다. */
async function task(name, commands, prerequisite = Promise.resolve(true)) {
  if (!(await prerequisite)) return false;
  const begin = Date.now();
  const output = [];
  let failure = null;
  for (const command of commands) {
    failure = await run(command, output);
    if (failure) break;
  }
  const now = Date.now();
  process.stdout.write(`\n[desktop build] ${name} ${failure ? "FAILED" : "done"} in ${((now - begin) / 1000).toFixed(1)}s (at ${((now - started) / 1000).toFixed(1)}s)\n`);
  process.stdout.write(Buffer.concat(output));
  if (failure) process.stderr.write(`[desktop build] ${name}: ${failure}\n`);
  return !failure;
}

function node(...args) {
  return { file: process.execPath, args, shell: false };
}

function pnpm(...args) {
  // Windows의 pnpm은 .cmd라 셸을 거쳐야 실행된다. 인자는 모두 이 파일의 고정 문자열이다.
  return { file: "pnpm", args, shell: process.platform === "win32" };
}

function run({ file, args, shell }, output) {
  return new Promise((done) => {
    const child = spawn(file, args, { cwd: desktopDirectory, shell, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => output.push(chunk));
    child.on("error", (error) => done(error.message));
    child.on("close", (code, signal) => done(code === 0 ? null : `${file} ${args.join(" ")} exited with ${signal ?? code}`));
  });
}
