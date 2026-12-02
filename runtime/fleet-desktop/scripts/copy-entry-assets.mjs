import { cp, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writePlaceholderScreenBundle } from "./write-placeholder-screen.mjs";

const desktopDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDirectory = join(desktopDirectory, "dist");
const entryDestination = join(distDirectory, "assets", "entry");
const nodeManifestDestination = join(distDirectory, "build", "node-runtime.json");
const iconDestination = join(distDirectory, "build", "icon.png");
const trayIconDestination = join(distDirectory, "build", "tray.png");
const trayIcon2xDestination = join(distDirectory, "build", "tray@2x.png");

const chromeDestination = join(distDirectory, "assets", "browser-chrome");

await rm(entryDestination, { force: true, recursive: true });
await mkdir(dirname(nodeManifestDestination), { recursive: true });
await cp(join(desktopDirectory, "assets", "entry"), entryDestination, { recursive: true });
// 브라우저 크롬 문서(주소줄·레일)의 정적 HTML·CSS. 주입 프로그램(chrome.js)은 tsup.chrome.config.ts 가 같은 폴더에 먼저 만들어 둔다.
await mkdir(chromeDestination, { recursive: true });
for (const name of ["bar.html", "rail.html", "stage.html", "guard.html", "chrome.css"]) await cp(join(desktopDirectory, "assets", "browser-chrome", name), join(chromeDestination, name));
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
// 화면·끼움 번들이 dist/screen/index.html을 채우기 전까지 --own-screen 확인용 자리 채우기 문서를 둔다.
await writePlaceholderScreenBundle(distDirectory);
