import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.dirname(scriptDir);

const coreDist = path.join(repoRoot, "runtime", "fleet-core", "dist");
const webDist = path.join(repoRoot, "runtime", "fleet-web", "dist");
const consoleDist = path.join(repoRoot, "runtime", "fleet-console", "dist");
const consoleClientDist = path.join(consoleDist, "client");

const REQUIRED_CORE_FILES = [
  "fleet.mjs",
  "cli.mjs",
  "cli.d.ts",
  "console-reaper.mjs",
  "lifecycle-worker-runtime.mjs",
  "access-protocol.mjs",
  "access-protocol.d.ts",
  "desktop-protocol.mjs",
  "desktop-protocol.d.ts",
];

const REQUIRED_WEB_FILES = ["index.html"];

const missingCore = REQUIRED_CORE_FILES.filter((file) => !existsSync(path.join(coreDist, file)));
if (missingCore.length > 0) {
  console.error(`assemble-fleet-console: missing core build output(s) in ${path.relative(repoRoot, coreDist)}: ${missingCore.join(", ")}`);
  console.error("Build @fleet-console/core first (e.g. pnpm --filter @fleet-console/core build).");
  process.exit(1);
}

const missingWeb = REQUIRED_WEB_FILES.filter((file) => !existsSync(path.join(webDist, file)));
if (missingWeb.length > 0) {
  console.error(`assemble-fleet-console: missing web build output(s) in ${path.relative(repoRoot, webDist)}: ${missingWeb.join(", ")}`);
  console.error("Build @fleet-console/web first (e.g. pnpm --filter @fleet-console/web build).");
  process.exit(1);
}

rmSync(consoleDist, { recursive: true, force: true });
mkdirSync(consoleDist, { recursive: true });
cpSync(coreDist, consoleDist, { recursive: true });
cpSync(webDist, consoleClientDist, { recursive: true });

console.log(`Assembled ${path.relative(repoRoot, consoleDist)} from fleet-core and fleet-web.`);
