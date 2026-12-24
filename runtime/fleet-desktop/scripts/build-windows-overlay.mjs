import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") process.exit(0);

const project = fileURLToPath(new URL("../native/companion-windows/", import.meta.url));
// 릴리스 러너의 네이티브 캐시. 채우는 조건은 build-computer-use-helper.mjs와 같다.
const nativeCache = process.env.FLEET_DESKTOP_NATIVE_CACHE;
const gyp = createRequire(import.meta.url).resolve("node-gyp/bin/node-gyp.js");
// Windows packages always run x64 Electron, even on ARM64. Development
// Electron can also run natively there. Node-API uses node-gyp's delay-load hook.
for (const arch of new Set(["x64", process.arch])) {
  const file = `companion-overlay-${arch}.node`;
  const output = fileURLToPath(new URL(`../dist/${file}`, import.meta.url));
  mkdirSync(dirname(output), { recursive: true });
  const cached = nativeCache ? join(nativeCache, file) : null;
  if (cached && existsSync(cached)) {
    process.stdout.write(`using the cached Companion overlay (${arch})\n`);
    copyFileSync(cached, output);
    continue;
  }
  execFileSync(process.execPath, [gyp, "rebuild", `--arch=${arch}`], { cwd: project, stdio: "inherit" });
  copyFileSync(join(project, "build/Release/companion_overlay.node"), output);
  if (cached) {
    mkdirSync(nativeCache, { recursive: true });
    copyFileSync(output, cached);
  }
}
