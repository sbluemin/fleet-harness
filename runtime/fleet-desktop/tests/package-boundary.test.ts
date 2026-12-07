import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";
import { createInfoPlist, createMacDevLaunchArguments } from "../scripts/launch-dev-desktop.mjs";
import { applyDesktopIdentity } from "../src/identity.js";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceRoot = path.join(desktopRoot, "src");
const preloadRoot = path.join(desktopRoot, "preload");
const bridgeRoot = path.join(desktopRoot, "bridge");
const screenRoot = path.join(desktopRoot, "screen");
const entryRoot = path.join(desktopRoot, "assets", "entry");

const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^\s*\/\/.*$/gmu, "");

function listFiles(root: string, extensions: readonly string[]): string[] {
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { recursive: true })
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.replaceAll("\\", "/"))
    .filter((entry) => extensions.some((ext) => entry.endsWith(ext)))
    .sort();
}

const NODE_BUILTIN_IMPORT = /from\s+["'](?:node:|fs|path|os|child_process|http|https|net|tls|crypto|stream|url|util|worker_threads|module)["']|require\(\s*["'](?:node:|fs|path|os|child_process|http|https|net|tls|crypto)["']\s*\)/u;

describe("desktop package boundary", () => {
  it("separates development app identity and forwards only explicit development data overrides", () => {
    const source = '<plist><dict><key>CFBundleName</key><string>Electron</string><key>CFBundleDisplayName</key><string>Electron</string><key>CFBundleIdentifier</key><string>com.github.Electron</string><key>CFBundleIconFile</key><string>electron.icns</string></dict></plist>';
    const plist = createInfoPlist(source, "/isolated/Electron.app");
    expect(plist).toContain("<string>com.dotobokuri.fleet-console.dev</string>");
    expect(plist).not.toContain("<string>com.dotobokuri.fleet-console</string>");
    expect(plist).not.toContain("NSAppleEventsUsageDescription");
    const setName = vi.fn();
    applyDesktopIdentity({ setName, isPackaged: false }, "darwin");
    expect(setName).toHaveBeenLastCalledWith("Fleet Console Dev");
    applyDesktopIdentity({ setName, isPackaged: true }, "darwin");
    expect(setName).toHaveBeenLastCalledWith("Fleet Console");
    expect(createMacDevLaunchArguments("/dev/Fleet Console Dev.app", "/checkout/desktop", [], { FLEET_CONSOLE_DATA_DIR: "/isolated/console", FLEET_COMPUTER_USE_FAULT: "self_check", OTHER_SECRET: "not-forwarded" }))
      .toEqual(["-W", "-n", "--env", "FLEET_CONSOLE_DATA_DIR=/isolated/console", "--env", "FLEET_COMPUTER_USE_FAULT=self_check", "/dev/Fleet Console Dev.app", "--args", "/checkout/desktop"]);
  });

  it("keeps src/** free of renderer frameworks, HTTP servers, PTYs, and stray IPC/preload surfaces", () => {
    const files = listFiles(sourceRoot, [".ts"]);
    expect(files.length).toBeGreaterThan(0);

    const preloadWiringAllowed = new Set(["resource-paths.ts", "window-policy.ts", "main.ts"]);
    // The main process relays document sockets as a WebSocket client (decision: ws library behind pinned TLS).
    // Only the socket relay may import ws, and nothing in src/** may run a WebSocket server.
    const wsClientAllowed = new Set(["connection-socket-relay.ts"]);
    const allowedMainWorkspaceSpecifiers = /^@fleet-console\/(?:protocol(?:\/.*)?|lifecycle(?:\/.*)?)$/u;
    for (const rel of files) {
      const content = stripComments(fs.readFileSync(path.join(sourceRoot, rel), "utf8"));
      expect(content, rel).not.toMatch(/from\s+["'](?:react|react-dom|vite|xterm|node-pty)["']/u);
      if (!wsClientAllowed.has(rel)) {
        expect(content, rel).not.toMatch(/from\s+["']ws["']/u);
      }
      expect(content, rel).not.toMatch(/\b(?:WebSocketServer|WebSocket\.Server)\b/u);
      expect(content, rel).not.toMatch(/\bcreateServer\b/u);
      expect(content, rel).not.toMatch(/\b(?:ipcRenderer|contextBridge)\b/u);
      if (rel !== "screen-bridge.ts") {
        expect(content, rel).not.toMatch(/\bipcMain\b/u);
      }
      if (!preloadWiringAllowed.has(rel)) {
        expect(content, rel).not.toMatch(/\bpreload\b/u);
      }
      // 계약 R5 & R6: Desktop 메인(src/**)은 fleet-protocol(하위 @fleet-console/lifecycle 포함) 외의
      // 작업공간 패키지(@fleet-console/process, @fleet-console/openui, @fleet-console/screen 등)를 가져오지 않는다.
      for (const match of content.matchAll(/from\s+["'](@(?:fleet-console|dotobokuri)\/[^"']+)["']/gu)) {
        const specifier = match[1]!;
        expect(specifier, `${rel} imports forbidden workspace package ${specifier}`).not.toMatch(/^@fleet-console\/openui(?:\/|$)/u);
        expect(specifier, `${rel} violates R5 by importing ${specifier}`).toMatch(allowedMainWorkspaceSpecifiers);
      }
    }
  });

  it("keeps preload/** sandboxed and bridge/** pure (no Electron, Node, React, or DOM)", () => {
    const preloadFiles = listFiles(preloadRoot, [".ts"]);
    expect(preloadFiles.length).toBeGreaterThan(0);
    for (const rel of preloadFiles) {
      const content = stripComments(fs.readFileSync(path.join(preloadRoot, rel), "utf8"));
      expect(content, `preload/${rel}`).not.toMatch(NODE_BUILTIN_IMPORT);
      expect(content, `preload/${rel}`).not.toMatch(/from\s+["'](?:react|react-dom|vite)["']/u);
      expect(content, `preload/${rel}`).not.toMatch(/\b(?:ipcMain|createServer)\b/u);
      if (rel !== "screen.ts" && rel !== "browser-prompt.ts") {
        expect(content, `preload/${rel}`).not.toMatch(/from\s+["']electron["']/u);
      }
    }

    const bridgeFiles = listFiles(bridgeRoot, [".ts"]);
    expect(bridgeFiles.length).toBeGreaterThan(0);
    for (const rel of bridgeFiles) {
      const content = stripComments(fs.readFileSync(path.join(bridgeRoot, rel), "utf8"));
      expect(content, `bridge/${rel}`).not.toMatch(NODE_BUILTIN_IMPORT);
      expect(content, `bridge/${rel}`).not.toMatch(/from\s+["'](?:electron|react|react-dom|vite)["']/u);
      expect(content, `bridge/${rel}`).not.toMatch(/\b(?:ipcMain|ipcRenderer|contextBridge|window\.|document\.|createServer)\b/u);
    }
  });

  it("keeps screen/** free of Electron and Node built-ins (excluding Vite build configs)", () => {
    const screenFiles = listFiles(screenRoot, [".ts", ".tsx"]).filter(
      (rel) => !rel.endsWith("vite.config.ts") && rel !== "vite.screen.config.ts",
    );
    for (const rel of screenFiles) {
      const content = stripComments(fs.readFileSync(path.join(screenRoot, rel), "utf8"));
      expect(content, `screen/${rel}`).not.toMatch(/from\s+["']electron["']/u);
      expect(content, `screen/${rel}`).not.toMatch(NODE_BUILTIN_IMPORT);
      // The diagnostic view names Electron globals as strings to prove they are absent from the page, so the
      // renderer is checked for ways of reaching Electron, not for the bare words.
      expect(content, `screen/${rel}`).not.toMatch(/\brequire\s*\(\s*["'](?:electron|node:[^"']+)["']\s*\)/u);
      expect(content, `screen/${rel}`).not.toMatch(/\bcreateServer\s*\(/u);
    }
  });

  it("keeps desktop dependencies lean and free of workspace runtime dependencies", () => {
    const packageJson = JSON.parse(fs.readFileSync(path.join(desktopRoot, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
    expect(Object.keys(packageJson.dependencies ?? {})).not.toEqual(expect.arrayContaining(["react", "vite", "xterm", "node-pty"]));
    expect(Object.values(packageJson.dependencies ?? {})).not.toContain("workspace:*");
  });

  it("keeps the entry page scriptless and independent from Console renderer assets", () => {
    const html = fs.readFileSync(path.join(entryRoot, "index.html"), "utf8");
    const css = fs.readFileSync(path.join(entryRoot, "entry.css"), "utf8");
    expect(html).toContain("default-src 'none'; style-src 'self'; script-src 'none'; connect-src 'none'; img-src 'none'; font-src 'self'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'");
    expect(html).not.toMatch(/<(script|a|form|input)\b|contenteditable|tabindex|\bon[a-z]+\s*=/i);
    // 허용되는 조작 요소는 집 Console 필수 업데이트 회복용 숨김 단추 하나뿐이다(verify-packaged-app.mjs와 동일 규칙).
    const allowedRetryButton = '<button type="button" class="retry-button" id="retry-button" hidden>';
    expect(html).toContain(allowedRetryButton);
    expect(html.replace(allowedRetryButton, "")).not.toMatch(/<button\b/i);
    expect(html).not.toMatch(/https?:|runtime\/fleet-console/i);
    expect(css).toContain("--brass:");
    expect(css).toContain("--positive:");
    expect(css).toContain("--coral:");
    expect(css).toContain("--chrome-band-height");
    expect(css).not.toMatch(/@import/i);
    // 허용되는 url()은 옆에 번들한 글꼴 파일뿐이다 — Console 자산이나 원격 자원을 끌어오지 않는다.
    const urls = [...css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)].map((match) => match[1]);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(url).toMatch(/^fonts\/[a-z0-9-]+\.woff2$/);
  });
});
