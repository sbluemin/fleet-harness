import { execFileSync } from "node:child_process";
import { copyFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") process.exit(0);

const project = fileURLToPath(new URL("../native/companion-windows/", import.meta.url));
const gyp = createRequire(import.meta.url).resolve("node-gyp/bin/node-gyp.js");
// Windows packages always run x64 Electron, even on ARM64. Development
// Electron can also run natively there. Node-API uses node-gyp's delay-load hook.
for (const arch of new Set(["x64", process.arch])) {
  execFileSync(process.execPath, [gyp, "rebuild", `--arch=${arch}`], { cwd: project, stdio: "inherit" });
  copyFileSync(join(project, "build/Release/companion_overlay.node"), new URL(`../dist/companion-overlay-${arch}.node`, import.meta.url));
}
