import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface DesktopResourcePaths {
  readonly nodePath: string;
  readonly serviceRoot: string;
  readonly cliPath: string;
  readonly iconPath: string;
  readonly trayIconPath: string;
  readonly entryPagePath: string;
  /** 호스트를 갈아타는 동안 옛 화면을 붙잡아 두는 판(switch-hold). 진입 화면과 같은 폴더·글꼴을 쓴다. */
  readonly switchPagePath: string;
  /** 브라우저 크롬 문서(bar.html·rail.html)와 주입 프로그램(chrome.js)이 있는 폴더. */
  readonly browserChromeDir: string;
  /** Desktop 자기 화면 번들(`fleet-desktop://app`)이 놓이는 폴더(`dist/screen`). */
  readonly screenDistDir: string;
  /** 화면 문서 전용 샌드박스 preload 스크립트(`dist/preload/screen.cjs`). */
  readonly screenPreloadPath: string;
}

const sourceDir = path.dirname(fileURLToPath(import.meta.url));

export function resolveDesktopResourcePaths(isPackaged: boolean, resourcesPath?: string): DesktopResourcePaths {
  const runtimeRoot = isPackaged ? path.join(os.homedir(), ".fleet", "desktop", "runtime") : path.resolve(sourceDir, "../../fleet-console");
  const serviceRoot = isPackaged ? path.join(runtimeRoot, "console", "latest") : runtimeRoot;
  const nodePath = isPackaged ? path.join(runtimeRoot, "node", process.platform === "win32" ? "node.exe" : "bin/node") : resolveDevelopmentNodePath();
  // 번들 main.mjs의 sourceDir은 dev/packaged(ASAR 내) 모두 dist다 — 자산은 copy-entry-assets가 dist로 나르므로 dist 앵커가 두 모드의 유일한 공통 계약이다.
  return {
    nodePath,
    serviceRoot,
    cliPath: path.join(serviceRoot, "dist", "cli.mjs"),
    iconPath: path.join(sourceDir, "build", "icon.png"),
    trayIconPath: path.join(sourceDir, "build", "tray.png"),
    entryPagePath: path.join(sourceDir, "assets", "entry", "index.html"),
    switchPagePath: path.join(sourceDir, "assets", "entry", "switch.html"),
    browserChromeDir: path.join(sourceDir, "assets", "browser-chrome"),
    screenDistDir: path.join(sourceDir, "screen"),
    screenPreloadPath: path.join(sourceDir, "preload", "screen.cjs"),
  };
}

function resolveDevelopmentNodePath(): string {
  const nodePath = process.env.FLEET_CONSOLE_NODE_PATH ?? process.env.npm_node_execpath;
  if (!nodePath) throw new Error("development_node_path_missing: set FLEET_CONSOLE_NODE_PATH or run through pnpm/npm");
  return nodePath;
}
