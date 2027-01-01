import { createHash } from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import zlib from "node:zlib";

import type { ConsoleThemeId } from "../../../features/settings/host/settings-domain.js";
import { withSecurityHeaders } from "./http-infra.js";

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
} as const;

const COMPRESSIBLE_EXTS: ReadonlySet<string> = new Set([".css", ".gltf", ".html", ".js", ".json", ".svg"]);
const COMPRESS_MIN_BYTES = 512;
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
const REVALIDATE_CACHE_CONTROL = "no-cache";
const MAX_COMPRESSED_CACHE_ENTRIES = 64;
const MAX_COMPRESSED_CACHE_BYTES = 16 * 1024 * 1024;

type ContentEncoding = "br" | "gzip";

interface CachedStaticPayload {
  readonly etag: string;
  readonly body: Buffer;
  readonly encoding: ContentEncoding | null;
}

class StaticPayloadCache {
  private readonly entries = new Map<string, CachedStaticPayload>();
  private totalBytes = 0;

  get(key: string): CachedStaticPayload | undefined {
    const found = this.entries.get(key);
    if (!found) return undefined;
    this.entries.delete(key);
    this.entries.set(key, found);
    return found;
  }

  set(key: string, payload: CachedStaticPayload): void {
    const size = payload.body.byteLength;
    if (size > MAX_COMPRESSED_CACHE_BYTES) return;
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes -= existing.body.byteLength;
      this.entries.delete(key);
    }
    while (
      this.entries.size >= MAX_COMPRESSED_CACHE_ENTRIES
      || this.totalBytes + size > MAX_COMPRESSED_CACHE_BYTES
    ) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      const dropped = this.entries.get(oldest)!;
      this.entries.delete(oldest);
      this.totalBytes -= dropped.body.byteLength;
    }
    this.entries.set(key, payload);
    this.totalBytes += size;
  }
}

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
  const cache = new StaticPayloadCache();
  return (req, res, pathname) =>
    tryServeStaticConsole(req, res, pathname, consoleRoot, cache, deps?.desktopOnly === true, deps?.getActiveTheme);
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
  cache: StaticPayloadCache,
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
    const stat = fs.statSync(absolutePath);
    if (!stat.isFile()) {
      sendJsonError(req, res, 404, "Not found");
      return true;
    }
    const ext = path.extname(absolutePath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
    if (contentType === MIME_TYPES[".html"]) {
      serveHtmlFile(req, res, absolutePath, stat, cache, getActiveTheme);
      return true;
    }
    const cacheControl = isImmutableAsset(relativePath) ? IMMUTABLE_CACHE_CONTROL : REVALIDATE_CACHE_CONTROL;
    const compressible = COMPRESSIBLE_EXTS.has(ext);
    const preferred = compressible ? negotiateEncoding(req.headers["accept-encoding"]) : null;
    const cacheKey = `${absolutePath}\0${stat.mtimeMs}\0${stat.size}\0${preferred ?? "id"}`;
    let payload = cache.get(cacheKey);
    if (!payload) {
      const raw = fs.readFileSync(absolutePath);
      payload = buildStaticPayload(raw, compressible ? preferred : null);
      cache.set(cacheKey, payload);
    }
    sendStaticPayload(req, res, contentType, cacheControl, compressible, payload);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    if (!hasIndexHtml(consoleRoot)) {
      sendJsonError(req, res, 404, SCREEN_NOT_INSTALLED_ERROR);
      return true;
    }
    if (normalizeRelativePath(relativePath).startsWith("assets/")) {
      sendJsonError(req, res, 404, "Not found");
      return true;
    }
    if (pathname.startsWith("/console/")) {
      return serveFallbackIndex(req, res, consoleRoot, cache, getActiveTheme);
    }
    sendJsonError(req, res, 404, SCREEN_NOT_INSTALLED_ERROR);
    return true;
  }
}

function serveFallbackIndex(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  consoleRoot: string,
  cache: StaticPayloadCache,
  getActiveTheme?: () => ConsoleThemeId,
): boolean {
  const indexPath = path.join(consoleRoot, "index.html");
  try {
    const stat = fs.statSync(indexPath);
    if (!stat.isFile()) {
      sendJsonError(req, res, 404, SCREEN_NOT_INSTALLED_ERROR);
      return true;
    }
    serveHtmlFile(req, res, indexPath, stat, cache, getActiveTheme);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    sendJsonError(req, res, 404, SCREEN_NOT_INSTALLED_ERROR);
    return true;
  }
}

function serveHtmlFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  absolutePath: string,
  stat: fs.Stats,
  cache: StaticPayloadCache,
  getActiveTheme?: () => ConsoleThemeId,
): void {
  const theme = getActiveTheme ? getActiveTheme() : "";
  const preferred = negotiateEncoding(req.headers["accept-encoding"]);
  const cacheKey = `${absolutePath}\0${stat.mtimeMs}\0${stat.size}\0${theme}\0${preferred ?? "id"}`;
  let payload = cache.get(cacheKey);
  if (!payload) {
    const rawHtml = fs.readFileSync(absolutePath, "utf8");
    const html = Buffer.from(injectActiveTheme(rawHtml, getActiveTheme), "utf8");
    payload = buildStaticPayload(html, preferred);
    cache.set(cacheKey, payload);
  }
  sendStaticPayload(req, res, MIME_TYPES[".html"]!, REVALIDATE_CACHE_CONTROL, true, payload);
}

function buildStaticPayload(raw: Buffer, encoding: ContentEncoding | null): CachedStaticPayload {
  const hash = createHash("sha256").update(raw).digest("hex").slice(0, 16);
  if (encoding !== null && raw.byteLength >= COMPRESS_MIN_BYTES) {
    const compressed = encoding === "br"
      ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } })
      : zlib.gzipSync(raw, { level: 6 });
    if (compressed.byteLength < raw.byteLength) {
      return { etag: `"${hash}-${encoding}"`, body: compressed, encoding };
    }
  }
  return { etag: `"${hash}"`, body: raw, encoding: null };
}

function sendStaticPayload(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  contentType: string,
  cacheControl: string,
  compressible: boolean,
  payload: CachedStaticPayload,
): void {
  const baseHeaders: http.OutgoingHttpHeaders = {
    "Cache-Control": cacheControl,
    ETag: payload.etag,
    ...(compressible ? { Vary: "Accept-Encoding" } : {}),
  };
  if (matchesIfNoneMatch(req.headers["if-none-match"], payload.etag)) {
    res.writeHead(304, withSecurityHeaders(baseHeaders));
    res.end();
    return;
  }
  const headers: http.OutgoingHttpHeaders = {
    ...baseHeaders,
    "Content-Type": contentType,
    "Content-Length": payload.body.byteLength,
    ...(payload.encoding ? { "Content-Encoding": payload.encoding } : {}),
  };
  res.writeHead(200, withSecurityHeaders(headers));
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(payload.body);
}

function hasIndexHtml(consoleRoot: string): boolean {
  try {
    return fs.statSync(path.join(consoleRoot, "index.html")).isFile();
  } catch {
    return false;
  }
}

function normalizeRelativePath(relativePath: string): string {
  return relativePath.replace(/\\/gu, "/");
}

function isImmutableAsset(relativePath: string): boolean {
  const normalized = normalizeRelativePath(relativePath);
  return /^assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/iu.test(normalized)
    || /^assets\/world\/[0-9a-f]{64}\.[a-z0-9]+(?:\.gz)?$/iu.test(normalized);
}

function negotiateEncoding(header: string | readonly string[] | undefined): ContentEncoding | null {
  const raw = typeof header === "string" ? header : header?.join(",");
  if (!raw) return null;
  let brQ = -1;
  let gzipQ = -1;
  for (const part of raw.split(",")) {
    const [tokenRaw, ...params] = part.split(";");
    const token = tokenRaw?.trim().toLowerCase();
    if (token !== "br" && token !== "gzip") continue;
    let q = 1;
    for (const param of params) {
      const [key, value] = param.split("=");
      if (key?.trim().toLowerCase() === "q") {
        const parsed = Number(value?.trim());
        q = Number.isFinite(parsed) ? parsed : 0;
      }
    }
    if (token === "br") brQ = Math.max(brQ, q);
    else gzipQ = Math.max(gzipQ, q);
  }
  if (brQ > 0 && brQ >= gzipQ) return "br";
  if (gzipQ > 0) return "gzip";
  return null;
}

function matchesIfNoneMatch(header: string | readonly string[] | undefined, etag: string): boolean {
  const raw = typeof header === "string" ? header : header?.join(",");
  if (!raw) return false;
  const trimmed = raw.trim();
  if (trimmed === "*") return true;
  const target = stripWeakPrefix(etag);
  for (const part of trimmed.split(",")) {
    if (stripWeakPrefix(part.trim()) === target) return true;
  }
  return false;
}

function stripWeakPrefix(tag: string): string {
  return tag.startsWith("W/") ? tag.slice(2) : tag;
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
