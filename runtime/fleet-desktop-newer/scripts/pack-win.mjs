import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flags = new Set();
let explicitExe = null;
let explicitTargetDir = null;
let explicitDistDir = null;
let explicitOutDir = null;

for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === "--exe") {
    explicitExe = argv[++i];
  } else if (arg === "--target-dir") {
    explicitTargetDir = argv[++i];
  } else if (arg === "--dist") {
    explicitDistDir = argv[++i];
  } else if (arg === "--out") {
    explicitOutDir = argv[++i];
  } else if (
    arg === "--skip-cargo" ||
    arg === "--debug" ||
    arg === "--allow-missing-screen" ||
    arg === "--allow-missing-helpers" ||
    arg === "--skip-nsis" ||
    arg === "--dev"
  ) {
    flags.add(arg);
  } else {
    throw new Error(
      "Usage: node scripts/pack-win.mjs [--dev] [--debug] [--skip-cargo] [--skip-nsis] [--allow-missing-screen] [--allow-missing-helpers] [--exe <path>] [--target-dir <dir>] [--dist <dir>] [--out <dir>]",
    );
  }
}

const isDevBundle = flags.has("--dev");
const pkg = JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8"));
const version = pkg.version;
const productName = "Fleet";
const cargoBinName = "fleet-desktop-newer.exe";
const packagedExeName = `${productName}.exe`;
const targetTriple = "x86_64-pc-windows-msvc";
const profile = flags.has("--debug") || isDevBundle ? "debug" : "release";

const distDir = explicitDistDir ? resolve(explicitDistDir) : join(desktopDir, "dist");
const requiredResources = [
  "shim.js",
  join("entry", "index.html"),
  join("entry", "entry.css"),
  join("build", "node-runtime.json"),
  join("build", "icon.png"),
  join("build", "icon.ico"),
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
if (!hasScreen && !flags.has("--allow-missing-screen")) {
  throw new Error("Missing dist/screen/index.html. Run `pnpm build` (or pass --allow-missing-screen).");
}

const targetDir = explicitTargetDir
  ? resolve(explicitTargetDir)
  : process.env.CARGO_TARGET_DIR
    ? resolve(process.env.CARGO_TARGET_DIR)
    : join(desktopDir, "src-tauri", "target");

if (!flags.has("--skip-cargo") && !explicitExe) {
  if (process.platform !== "win32") {
    throw new Error("Cargo build on Windows requires running on Windows (or pass --exe <prebuilt.exe> --skip-cargo).");
  }
  const cargoBin = join(homedir(), ".cargo", "bin");
  const pathSep = process.platform === "win32" ? ";" : ":";
  const cargoEnv = {
    ...process.env,
    CARGO_TARGET_DIR: targetDir,
    PATH: process.env.PATH?.includes(cargoBin) ? process.env.PATH : `${cargoBin}${pathSep}${process.env.PATH ?? ""}`,
  };
  const cargoArgs = [
    "build",
    "--manifest-path",
    join(desktopDir, "src-tauri", "Cargo.toml"),
    "--target",
    targetTriple,
  ];
  if (profile === "release") cargoArgs.push("--release");
  const build = spawnSync("cargo", cargoArgs, { cwd: desktopDir, env: cargoEnv, stdio: "inherit" });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

const binarySrc = explicitExe
  ? resolve(explicitExe)
  : join(targetDir, targetTriple, profile, cargoBinName);
if (!existsSync(binarySrc)) {
  throw new Error(`Compiled Windows binary not found: ${binarySrc}`);
}

const outputBase = explicitOutDir
  ? resolve(explicitOutDir)
  : isDevBundle
    ? join(desktopDir, ".stage", "dev-win")
    : join(desktopDir, "release");
const stageDir = isDevBundle
  ? join(outputBase, productName)
  : join(outputBase, "win-unpacked");
const resourcesDir = join(stageDir, "resources");
const helpersDir = join(stageDir, "helpers");

rmSync(stageDir, { recursive: true, force: true });
mkdirSync(resourcesDir, { recursive: true });
mkdirSync(helpersDir, { recursive: true });

copyFileSync(binarySrc, join(stageDir, packagedExeName));

// Matches core/env.rs: resources\ beside the executable holds screen/, shim.js, entry/, build/, fleet-chrome/, fleet-chrome-extension/.
copyFileSync(join(distDir, "shim.js"), join(resourcesDir, "shim.js"));
cpSync(join(distDir, "entry"), join(resourcesDir, "entry"), { recursive: true });
cpSync(join(distDir, "build"), join(resourcesDir, "build"), { recursive: true });
cpSync(join(distDir, "fleet-chrome"), join(resourcesDir, "fleet-chrome"), { recursive: true });
cpSync(join(distDir, "fleet-chrome-extension"), join(resourcesDir, "fleet-chrome-extension"), { recursive: true });
if (hasScreen) {
  cpSync(join(distDir, "screen"), join(resourcesDir, "screen"), { recursive: true });
} else {
  mkdirSync(join(resourcesDir, "screen"), { recursive: true });
  process.stdout.write("[pack-win] warning: dist/screen/index.html missing; created empty resources/screen/\n");
}

if (isDevBundle) {
  // core/env.rs marks bundled apps with resources/development as packaged=false.
  writeFileSync(join(resourcesDir, "development"), "1\n");
}

// Copy bundled Windows Computer Use helpers (x64 and arm64) into helpers\.
let copiedHelpers = 0;
for (const dirName of ["fleet-computer-use", "fleet-computer-use-arm64"]) {
  const src = join(distDir, "helpers", dirName);
  if (existsSync(join(src, "fleet-computer-use.exe"))) {
    cpSync(src, join(helpersDir, dirName), { recursive: true });
    if (!existsSync(join(helpersDir, dirName, "computer-use-platform-version"))) {
      writeFileSync(join(helpersDir, dirName, "computer-use-platform-version"), "1\n");
    }
    copiedHelpers++;
  }
}
if (copiedHelpers === 0 && !flags.has("--allow-missing-helpers") && !isDevBundle) {
  throw new Error(
    "Missing Windows Computer Use helpers in dist/helpers/{fleet-computer-use,fleet-computer-use-arm64}. Build them on Windows or pass --allow-missing-helpers.",
  );
}

process.stdout.write(`[pack-win] staged portable bundle: ${stageDir} (dev=${isDevBundle}, helpers=${copiedHelpers})\n`);

if (isDevBundle || flags.has("--skip-nsis")) {
  process.exit(0);
}

const makensis = findMakensis();
if (!makensis) {
  throw new Error(
    "makensis not found. Install NSIS or set MAKENSIS to makensis.exe path (or pass --skip-nsis for portable folder only).",
  );
}

const installerName = `Fleet-Desktop-${version}-win-x64.exe`;
const installerPath = join(outputBase, installerName);
const nsiScript = join(desktopDir, "build", "installer.nsi");
const iconFile = join(desktopDir, "build", "icon.ico");
rmSync(installerPath, { force: true });

const nsisArgs = [
  // makensis otherwise reads the Korean strings in the system code page.
  ...(process.platform === "win32" ? ["/INPUTCHARSET", "UTF8"] : ["-INPUTCHARSET", "UTF8"]),
  `/DAPP_VERSION=${version}`,
  `/DSTAGE_DIR=${stageDir}`,
  `/DOUT_FILE=${installerPath}`,
  `/DICON_FILE=${iconFile}`,
  ...(copiedHelpers > 0 ? ["/DHAS_HELPERS=1"] : []),
  nsiScript,
];
const nsis = spawnSync(makensis, nsisArgs, { cwd: desktopDir, stdio: "inherit" });
if (nsis.status !== 0) {
  process.exit(nsis.status ?? 1);
}

const installerBytes = readFileSync(installerPath);
const sha512 = createHash("sha512").update(installerBytes).digest("base64");
const sha256 = createHash("sha256").update(installerBytes).digest("hex");
const size = statSync(installerPath).size;
const releaseDate = new Date().toISOString();

const feedYaml = [
  `version: ${version}`,
  "files:",
  `  - url: ${installerName}`,
  `    sha512: ${sha512}`,
  `    sha256: ${sha256}`,
  `    size: ${size}`,
  `path: ${installerName}`,
  `sha512: ${sha512}`,
  `releaseDate: '${releaseDate}'`,
  "",
].join("\n");
const feedPath = join(outputBase, "latest-fleet-desktop.yml");
writeFileSync(feedPath, feedYaml, "utf8");

process.stdout.write(`[pack-win] installer: ${installerPath} (${(size / (1024 * 1024)).toFixed(2)} MiB)\n`);
process.stdout.write(`[pack-win] update feed: ${feedPath}\n`);

function findMakensis() {
  if (process.env.MAKENSIS && existsSync(process.env.MAKENSIS)) return process.env.MAKENSIS;
  const candidates = process.platform === "win32"
    ? [
        "C:\\Program Files (x86)\\NSIS\\makensis.exe",
        "C:\\Program Files\\NSIS\\makensis.exe",
        "C:\\dnt\\nsis\\makensis.exe",
        join(process.env.LOCALAPPDATA ?? "", "tauri", "NSIS", "makensis.exe"),
      ]
    : ["/opt/homebrew/bin/makensis", "/usr/local/bin/makensis", "/usr/bin/makensis"];
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  const probe = spawnSync(process.platform === "win32" ? "where.exe" : "which", ["makensis"], { encoding: "utf8" });
  if (probe.status === 0) {
    const first = probe.stdout.trim().split(/\r?\n/)[0]?.trim();
    if (first && existsSync(first)) return first;
  }
  return null;
}
