import { existsSync } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDirectory = join(desktopDirectory, "dist");
const entryDestination = join(distDirectory, "assets", "entry");
const nodeManifestDestination = join(distDirectory, "build", "node-runtime.json");
const iconDestination = join(distDirectory, "build", "icon.png");
const trayIconDestination = join(distDirectory, "build", "tray.png");
const trayIcon2xDestination = join(distDirectory, "build", "tray@2x.png");

await rm(entryDestination, { force: true, recursive: true });
await rm(join(distDirectory, "assets", "browser-chrome"), { force: true, recursive: true });
await mkdir(dirname(nodeManifestDestination), { recursive: true });
await cp(join(desktopDirectory, "assets", "entry"), entryDestination, { recursive: true });
// 진입 화면의 워드마크·본문 글꼴(OFL-1.1). Console과 같은 Fontsource 패키지에서 라틴 가변 글꼴만 옮긴다 —
// 진입 CSP는 font-src 'self'만 열어 두므로 이 폴더 밖의 글꼴은 로드되지 않는다.
const requireFromDesktop = createRequire(join(desktopDirectory, "package.json"));
const fontDestination = join(entryDestination, "fonts");
await mkdir(fontDestination, { recursive: true });
for (const [packageName, fileName] of [["@fontsource-variable/source-code-pro", "source-code-pro-latin-wght-normal.woff2"], ["@fontsource-variable/fira-code", "fira-code-latin-wght-normal.woff2"], ["@fontsource-variable/cascadia-code", "cascadia-code-latin-wght-normal.woff2"], ["@fontsource-variable/manrope", "manrope-latin-wght-normal.woff2"], ["@fontsource-variable/jetbrains-mono", "jetbrains-mono-latin-wght-normal.woff2"]]) {
  const packageRoot = dirname(requireFromDesktop.resolve(`${packageName}/package.json`));
  await cp(join(packageRoot, "files", fileName), join(fontDestination, fileName));
  await cp(join(packageRoot, "LICENSE"), join(fontDestination, fileName.replace("-latin-wght-normal.woff2", "-LICENSE.txt")));
}
// 한글도 축 스택의 일부다. Pretendard 청크와 코딩용 통짜 한글 서체를 같은 파일 origin에 둔다.
const pretendardRoot = dirname(requireFromDesktop.resolve("pretendard/package.json"));
await cp(join(pretendardRoot, "dist", "web", "variable"), join(fontDestination, "pretendard"), { recursive: true });
await cp(join(pretendardRoot, "dist", "LICENSE.txt"), join(fontDestination, "pretendard-LICENSE.txt"));
const codingRoot = dirname(requireFromDesktop.resolve("@fontsource/nanum-gothic-coding/package.json"));
for (const weight of [400, 700]) await cp(join(codingRoot, "files", `nanum-gothic-coding-korean-${weight}-normal.woff2`), join(fontDestination, `nanum-gothic-coding-korean-${weight}-normal.woff2`));
await cp(join(codingRoot, "LICENSE"), join(fontDestination, "nanum-gothic-coding-LICENSE.txt"));
await cp(join(desktopDirectory, "build", "node-runtime.json"), nodeManifestDestination);
// 창/트레이 아이콘도 dist 앵커로 동반한다 — packaged에서 resources/ 밖 경로는 존재하지 않는다.
await cp(join(desktopDirectory, "build", "icon.png"), iconDestination);
await cp(join(desktopDirectory, "build", "tray.png"), trayIconDestination);
await cp(join(desktopDirectory, "build", "tray@2x.png"), trayIcon2xDestination);

// 플릿 크롬 확장과 네이티브 릴레이도 dist에 동반한다 — Chrome은 압축 해제된 폴더 경로를,
// Node는 릴레이 스크립트를 디스크에서 직접 읽어야 하므로 asarUnpack 대상과 짝을 맞춘다.
const chromeExtensionSource = join(desktopDirectory, "fleet-chrome-extension");
const chromeExtensionDestination = join(distDirectory, "fleet-chrome-extension");
await rm(chromeExtensionDestination, { force: true, recursive: true });
if (existsSync(chromeExtensionSource)) {
  await cp(chromeExtensionSource, chromeExtensionDestination, { recursive: true });
}
const chromeRelaySource = join(desktopDirectory, "src", "fleet-chrome", "relay.mjs");
const chromeRelayDestination = join(distDirectory, "fleet-chrome", "relay.mjs");
await rm(join(distDirectory, "fleet-chrome"), { force: true, recursive: true });
if (existsSync(chromeRelaySource)) {
  await mkdir(dirname(chromeRelayDestination), { recursive: true });
  await cp(chromeRelaySource, chromeRelayDestination);
}
