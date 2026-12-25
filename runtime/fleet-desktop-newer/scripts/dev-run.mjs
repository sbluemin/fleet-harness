import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flags = new Set();
const appArgs = [];
for (const arg of argv) {
  if (arg === "--no-build" || arg === "--foreground" || arg === "--release" || arg === "--bundle" || arg === "--allow-missing-screen") flags.add(arg);
  else appArgs.push(arg);
}

const cargoBin = join(homedir(), ".cargo", "bin");
const env = {
  ...process.env,
  PATH: process.env.PATH?.includes(cargoBin) ? process.env.PATH : `${cargoBin}:${process.env.PATH ?? ""}`,
  INIT_CWD: "",
};

const defaultRoot = join(desktopDir, ".stage", "dev-isolated");
env.FLEET_DATA_DIR = resolveIsolatedDir(env.FLEET_DATA_DIR, join(defaultRoot, "data"), "FLEET_DATA_DIR");
env.FLEET_CONSOLE_DATA_DIR = resolveIsolatedDir(env.FLEET_CONSOLE_DATA_DIR, join(defaultRoot, "console"), "FLEET_CONSOLE_DATA_DIR");
env.FLEET_DESKTOP_DATA_DIR = resolveIsolatedDir(env.FLEET_DESKTOP_DATA_DIR, join(defaultRoot, "desktop"), "FLEET_DESKTOP_DATA_DIR");

if (!flags.has("--foreground") && env.FLEET_E2E_DESKTOP_BACKGROUND === undefined) {
  env.FLEET_E2E_DESKTOP_BACKGROUND = "1";
}

if (!existsSync(join(desktopDir, "dist", "shim.js"))) {
  throw new Error("dist/shim.js is missing. Run `pnpm build` (or `node scripts/build.mjs --skip-screen`) first.");
}

let binary;
if (flags.has("--bundle") && process.platform === "darwin") {
  const packArgs = [join(desktopDir, "scripts", "pack-mac.mjs"), "--dev"];
  if (flags.has("--no-build")) packArgs.push("--skip-cargo");
  if (flags.has("--allow-missing-screen")) packArgs.push("--allow-missing-screen");
  const pack = spawnSync(process.execPath, packArgs, { cwd: desktopDir, env, stdio: "inherit" });
  if (pack.status !== 0) process.exit(pack.status ?? 1);
  binary = join(desktopDir, ".stage", "dev-app", "Fleet Console Newer.app", "Contents", "MacOS", "fleet-desktop-newer");
} else {
  const profile = flags.has("--release") ? "release" : "debug";
  if (!flags.has("--no-build")) {
    const cargoArgs = ["build", "--manifest-path", join(desktopDir, "src-tauri", "Cargo.toml")];
    if (profile === "release") cargoArgs.push("--release");
    const build = spawnSync("cargo", cargoArgs, { cwd: desktopDir, env, stdio: "inherit" });
    if (build.status !== 0) process.exit(build.status ?? 1);
  }
  binary = join(desktopDir, "src-tauri", "target", profile, "fleet-desktop-newer");
}
if (!existsSync(binary)) {
  throw new Error(`Built binary not found: ${binary}`);
}

process.stdout.write(
  `[desktop-newer dev] launching isolated (${flags.has("--bundle") ? "dev-app" : flags.has("--release") ? "release" : "debug"}) data=${env.FLEET_DATA_DIR} background=${env.FLEET_E2E_DESKTOP_BACKGROUND ?? "0"}\n`,
);

const child = spawn(binary, appArgs, { cwd: desktopDir, env, stdio: "inherit" });
const forwardSignal = (signal) => {
  if (child.exitCode === null && child.signalCode === null) {
    try { child.kill(signal); } catch { /* already gone */ }
  }
};
process.on("SIGINT", () => forwardSignal("SIGINT"));
process.on("SIGTERM", () => forwardSignal("SIGTERM"));

child.on("exit", (code, signal) => {
  process.exit(typeof code === "number" ? code : signal ? 1 : 0);
});

function resolveIsolatedDir(value, fallback, name) {
  const dir = value && value.trim() ? value.trim() : fallback;
  if (!isAbsolute(dir)) throw new Error(`${name} must be an absolute path: ${dir}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}
