import fs from "node:fs";
import type http from "node:http";
import path from "node:path";

import type { ConsoleThemeId } from "../../../features/settings/host/settings-domain.js";
import { withSecurityHeaders } from "./http-infra.js";

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
} as const;

export const SCREEN_NOT_INSTALLED_ERROR = "screen_not_installed";
const DESKTOP_APP_REQUIRED_ERROR = "desktop_app_required";

export type StaticConsoleHandler = (req: http.IncomingMessage, res: http.ServerResponse, pathname: string) => boolean;

export function hasStaticConsoleAssets(packageRoot: string): boolean {
  try {
    return fs.statSync(path.join(packageRoot, "dist", "client", "index.html")).isFile();
  } catch {
    return false;
  }
}

export function createStaticConsoleHandler(
  packageRoot: string,
  deps?: {
    readonly getActiveTheme?: () => ConsoleThemeId;
    /** Desktop이 돌리는 Console은 화면이 든 패키지여도 내주지 않고 앱에서 열라고 알린다. */
    readonly desktopOnly?: boolean;
  },
): StaticConsoleHandler {
  const consoleRoot = path.join(packageRoot, "dist", "client");
  return (req, res, pathname) => tryServeStaticConsole(req, res, pathname, consoleRoot, deps?.desktopOnly === true, deps?.getActiveTheme);
}

function serveDesktopNotice(req: http.IncomingMessage, res: http.ServerResponse, relativePath: string): boolean {
  if (relativePath !== "index.html") {
    sendJsonError(req, res, 403, DESKTOP_APP_REQUIRED_ERROR);
    return true;
  }
  res.writeHead(403, withSecurityHeaders({ "Content-Type": MIME_TYPES[".html"] }));
  res.end(req.method === "HEAD" ? undefined : desktopNoticeHtml(/^\s*ko\b/iu.test(req.headers["accept-language"] ?? "")));
  return true;
}

/** 옛 Desktop(0.49.2까지)과 옛 휴대폰 앱은 이 문서를 앱 창에 싣는다. 둘째 문장은 그 사람의 몫이다. */
function desktopNoticeHtml(ko: boolean): string {
  const [title, update] = ko
    ? ["데스크톱 앱에서 열어 주세요", "이미 앱에서 보고 있다면 앱을 업데이트해 주세요."]
    : ["Open this in the Fleet Desktop app", "If you are already in the app, update it."];
  return `<!doctype html>
<html lang="${ko ? "ko" : "en"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
:root { color-scheme: light dark; }
body { min-height: 100vh; margin: 0; display: grid; place-content: center; padding: 24px; box-sizing: border-box; text-align: center; word-break: keep-all; font: 15px/1.6 system-ui, sans-serif; }
h1 { margin: 0 0 8px; font-size: 22px; font-weight: 600; }
p { margin: 0; opacity: .7; }
</style>
</head>
<body><main><h1>${title}</h1><p>${update}</p></main></body>
</html>
`;
}

function sendJsonError(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  status: number,
  error: string,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, withSecurityHeaders({ ...headers, "Content-Type": "application/json" }));
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(JSON.stringify({ error }));
}

function tryServeStaticConsole(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  consoleRoot: string,
  desktopOnly: boolean,
  getActiveTheme?: () => ConsoleThemeId,
): boolean {
  if (pathname !== "/console" && !pathname.startsWith("/console/")) return false;
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJsonError(req, res, 405, "Method not allowed", { Allow: "GET, HEAD" });
    return true;
  }
  const relativePath = resolveConsolePath(pathname);
  if (!relativePath) {
    sendJsonError(req, res, 404, "Not found");
    return true;
  }
  if (desktopOnly) return serveDesktopNotice(req, res, relativePath);
  const absolutePath = path.resolve(consoleRoot, relativePath);
  if (!absolutePath.startsWith(consoleRoot)) {
    sendJsonError(req, res, 404, "Not found");
    return true;
  }
  try {
    const data = fs.readFileSync(absolutePath);
    const contentType = MIME_TYPES[path.extname(absolutePath)] ?? "application/octet-stream";
    res.writeHead(200, withSecurityHeaders({ "Content-Type": contentType }));
    if (req.method === "HEAD") {
      res.end();
      return true;
    }
    res.end(contentType === MIME_TYPES[".html"] ? injectActiveTheme(data.toString("utf8"), getActiveTheme) : data);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    if (pathname.startsWith("/console/")) {
      return serveFallbackIndex(req, res, consoleRoot, getActiveTheme);
    }
    sendJsonError(req, res, 404, SCREEN_NOT_INSTALLED_ERROR);
    return true;
  }
}

function serveFallbackIndex(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  consoleRoot: string,
  getActiveTheme?: () => ConsoleThemeId,
): boolean {
  try {
    const data = fs.readFileSync(path.join(consoleRoot, "index.html"));
    res.writeHead(200, withSecurityHeaders({ "Content-Type": MIME_TYPES[".html"] }));
    if (req.method === "HEAD") {
      res.end();
      return true;
    }
    res.end(injectActiveTheme(data.toString("utf8"), getActiveTheme));
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    sendJsonError(req, res, 404, SCREEN_NOT_INSTALLED_ERROR);
    return true;
  }
}

function injectActiveTheme(html: string, getActiveTheme?: () => ConsoleThemeId): string {
  if (!getActiveTheme) return html;
  const theme = getActiveTheme();
  if (theme !== "dark" && theme !== "light") {
    return html;
  }
  return html.replace('data-theme="dark"', `data-theme="${theme}" data-theme-source="server"`);
}

function resolveConsolePath(pathname: string): string | null {
  if (pathname === "/console" || pathname === "/console/") return "index.html";
  if (!pathname.startsWith("/console/")) return null;
  let withoutPrefix: string;
  try {
    withoutPrefix = decodeURIComponent(pathname.slice("/console/".length));
  } catch {
    return null;
  }
  if (withoutPrefix === "") return "index.html";
  if (withoutPrefix.includes("\0")) return null;
  if (!path.extname(withoutPrefix)) return "index.html";
  return withoutPrefix;
}
