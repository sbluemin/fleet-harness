import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const allowed = new Set(["--skip-screen", "--skip-helper"]);
for (const arg of args) {
  if (!allowed.has(arg)) {
    throw new Error("Usage: node scripts/build.mjs [--skip-screen] [--skip-helper]");
  }
}

const started = Date.now();
rmSync(join(desktopDir, "dist"), { recursive: true, force: true });

const tasks = [
  task("shim", [pnpm("build:shim")]),
  task("assets", [node("scripts/copy-assets.mjs")]),
];
if (!args.has("--skip-helper")) {
  tasks.push(task("computer-use-helper", [node("scripts/build-computer-use-helper.mjs")]));
}
if (!args.has("--skip-screen")) {
  tasks.push(task("screen", [pnpm("build:screen")]));
}

const outcomes = await Promise.all(tasks);
if (outcomes.includes(false)) process.exit(1);

async function task(name, commands) {
  const begin = Date.now();
  const output = [];
  let failure = null;
  for (const command of commands) {
    failure = await run(command, output);
    if (failure) break;
  }
  const now = Date.now();
  process.stdout.write(
    `\n[desktop-newer build] ${name} ${failure ? "FAILED" : "done"} in ${((now - begin) / 1000).toFixed(1)}s (at ${((now - started) / 1000).toFixed(1)}s)\n`,
  );
  process.stdout.write(Buffer.concat(output));
  if (failure) process.stderr.write(`[desktop-newer build] ${name}: ${failure}\n`);
  return !failure;
}

function node(...commandArgs) {
  return { file: process.execPath, args: commandArgs, shell: false };
}

function pnpm(...commandArgs) {
  return { file: "pnpm", args: commandArgs, shell: process.platform === "win32" };
}

function run({ file, args: commandArgs, shell }, output) {
  return new Promise((done) => {
    const child = spawn(file, commandArgs, { cwd: desktopDir, shell, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => output.push(chunk));
    child.on("error", (error) => done(error.message));
    child.on("close", (code, signal) => done(code === 0 ? null : `${file} ${commandArgs.join(" ")} exited with ${signal ?? code}`));
  });
}
