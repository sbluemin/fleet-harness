import { cp, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = join(desktopDir, "dist");

// Matches core/env.rs: resources holds screen/, shim.js, entry/, build/, fleet-chrome/, fleet-chrome-extension/.
const entryDest = join(distDir, "entry");
await rm(entryDest, { force: true, recursive: true });
await mkdir(entryDest, { recursive: true });
await cp(join(desktopDir, "assets", "entry"), entryDest, { recursive: true });

const requireFromDesktop = createRequire(join(desktopDir, "package.json"));
const fontDest = join(entryDest, "fonts");
await mkdir(fontDest, { recursive: true });
for (const [packageName, fileName] of [
  ["@fontsource-variable/source-code-pro", "source-code-pro-latin-wght-normal.woff2"],
  ["@fontsource-variable/fira-code", "fira-code-latin-wght-normal.woff2"],
  ["@fontsource-variable/cascadia-code", "cascadia-code-latin-wght-normal.woff2"],
  ["@fontsource-variable/manrope", "manrope-latin-wght-normal.woff2"],
  ["@fontsource-variable/jetbrains-mono", "jetbrains-mono-latin-wght-normal.woff2"],
]) {
  const packageRoot = dirname(requireFromDesktop.resolve(`${packageName}/package.json`));
  await cp(join(packageRoot, "files", fileName), join(fontDest, fileName));
  await cp(join(packageRoot, "LICENSE"), join(fontDest, fileName.replace("-latin-wght-normal.woff2", "-LICENSE.txt")));
}

const pretendardRoot = dirname(requireFromDesktop.resolve("pretendard/package.json"));
await cp(join(pretendardRoot, "dist", "web", "variable"), join(fontDest, "pretendard"), { recursive: true });
await cp(join(pretendardRoot, "dist", "LICENSE.txt"), join(fontDest, "pretendard-LICENSE.txt"));

const codingRoot = dirname(requireFromDesktop.resolve("@fontsource/nanum-gothic-coding/package.json"));
for (const weight of [400, 700]) {
  const file = `nanum-gothic-coding-korean-${weight}-normal.woff2`;
  await cp(join(codingRoot, "files", file), join(fontDest, file));
}
await cp(join(codingRoot, "LICENSE"), join(fontDest, "nanum-gothic-coding-LICENSE.txt"));

const buildDest = join(distDir, "build");
await mkdir(buildDest, { recursive: true });
for (const file of ["node-runtime.json", "icon.png", "icon.icns", "icon.ico", "tray.png", "tray@2x.png"]) {
  await cp(join(desktopDir, "build", file), join(buildDest, file));
}

const chromeExtDest = join(distDir, "fleet-chrome-extension");
await rm(chromeExtDest, { force: true, recursive: true });
await cp(join(desktopDir, "fleet-chrome-extension"), chromeExtDest, { recursive: true });

const chromeRelayDest = join(distDir, "fleet-chrome", "relay.mjs");
await mkdir(dirname(chromeRelayDest), { recursive: true });
await cp(join(desktopDir, "native", "fleet-chrome", "relay.mjs"), chromeRelayDest);
