import * as fs from "node:fs";
import type * as http from "node:http";
import * as path from "node:path";
import { withSecurityHeaders } from "../../../core/host/transport/http-infra.js";
import type { ConsolePathPort } from "../../commodore/host/theaters/path-port.js";
import { resolveSurfaceRoot, type SurfaceSelectorSource } from "../../commodore/host/theaters/path-selector.js";
import { isChatDocument, type ChatFilePreview } from "@fleet-console/protocol/features/execution/shared/chat-file";

const images = new Map([
  [".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".webp", "image/webp"],
  [".gif", "image/gif"], [".bmp", "image/bmp"], [".ico", "image/x-icon"], [".avif", "image/avif"],
]);
const textFile = /\.(?:txt|md|mdx|markdown|rst|log|csv|tsv|jsonc?|jsonl|ya?ml|toml|ini|conf|config|properties|svg|xml|html?|[cs]ss|scss|less|vue|svelte|[cm]?[jt]sx?|sh|bash|zsh|fish|py|rb|pl|php|java|kt|swift|rs|go|[ch]|[ch]pp|cc|cs|sql|lua|r|diff|patch|gitignore|editorconfig)$/i;
const outside = { kind: "error", reason: "outside_theater" } as const;
const unsupported = { kind: "error", reason: "unsupported" } as const;

function within(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

function canonicalDirectory(root: string): boolean {
  try { return path.isAbsolute(root) && fs.realpathSync.native(root) === root && fs.statSync(root).isDirectory(); }
  catch { return false; }
}

// 지휘관의 cwd는 목표 기록 폴더일 수 있다. 프로젝트는 요청값이 아니라 서버에 저장한 소속으로만 정한다.
// 사령관의 상대 경로는 화면에서 누른 뒤 목록이 바뀌었어도 모호해지면 열지 않는다.
export function resolveChatRoot(paths: ConsolePathPort, source: SurfaceSelectorSource, input: string): string | null {
  if (source?.objectiveId !== undefined) {
    const id = source.objectiveId;
    if (typeof id !== "string" || !id || source.theaterId !== undefined) return null;
    const owner = paths.resolveObjectiveOwner(id);
    if (!owner || (source.commodoreId !== undefined && owner !== source.commodoreId)) return null;
    const theaterId = paths.resolveObjectiveTheaterId?.(id);
    const theater = theaterId ? paths.resolveCommodoreTheaterPath(owner, theaterId) : null;
    const cwd = paths.resolveObjectivePath?.(id) ?? null;
    if (!path.isAbsolute(input)) return theater ?? cwd;
    if (theater && within(theater, input)) return theater;
    if (cwd && within(cwd, input)) return cwd;
    // 세션에 따로 허가된 디렉터리는 절대 경로에만 쓴다. 사라진 범위는 권한이 아니다.
    try {
      return paths.resolveObjectiveAdditionalDirectories?.(id)?.find(root => within(root, input) && canonicalDirectory(root)) ?? null;
    } catch { return null; }
  }
  const owner = source?.commodoreId;
  if (typeof owner !== "string" || !owner) return null;
  const theaters = paths.listCommodoreTheaters(owner);
  if (!path.isAbsolute(input)) {
    if (theaters.length !== 1 || theaters[0]?.id !== source?.theaterId) return null;
    const selection = resolveSurfaceRoot(paths, source);
    return selection.ok ? selection.root : null;
  }
  const roots = theaters.flatMap(({ id }) => {
    if (source?.theaterId !== undefined && source.theaterId !== id) return [];
    const root = paths.resolveCommodoreTheaterPath(owner, id);
    return root && within(root, input) ? [root] : [];
  });
  return roots.length === 1 ? roots[0]! : null;
}

/** 이미 소유권이 확인된 루트만 받는다. 실행은 하지 않으며 원격에는 실제 위치도 보내지 않는다. */
export function inspectChatFile(root: string, input: string, localDesktop: boolean): ChatFilePreview {
  if (!input || input.length > 4096 || /[\u0000-\u001f\u007f]/.test(input) || /^(?:[/\\]{2}|\\)/.test(input)
    || input.replace(/^[a-z]:[/\\]/i, "").includes(":") || (/^[a-z]:/i.test(input) && !path.isAbsolute(input))) return outside;
  const candidate = path.resolve(root, input);
  if (!within(root, candidate)) return outside;
  try {
    const realRoot = fs.realpathSync.native(root);
    const file = fs.realpathSync.native(candidate);
    if (root !== realRoot || !within(realRoot, file)) return outside;
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) return unsupported;
    if (isChatDocument(file)) {
      if (!isChatDocument(candidate) || candidate !== file || (process.platform !== "win32" && (stat.mode & 0o111))) return unsupported;
      return localDesktop ? { kind: "document", canonicalPath: file } : { kind: "document" };
    }
    const mime = images.get(path.extname(file).toLowerCase());
    if (!mime && !textFile.test(file) && !/^(?:README|LICENSE|Makefile|Dockerfile)$/i.test(path.basename(file))) return unsupported;
    const limit = mime ? 4 * 1024 * 1024 : 1024 * 1024;
    if (stat.size > limit) return { kind: "error", reason: "too_large" };
    // 열기 사이 교체·증가에 대비해 같은 일반 파일인지 확인하고 정해진 길이까지만 읽는다.
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const opened = fs.fstatSync(fd);
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || fs.realpathSync.native(file) !== file) return outside;
      if (opened.size > limit) return { kind: "error", reason: "too_large" };
      const bytes = Buffer.alloc(opened.size);
      if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) return unsupported;
      if (mime) return { kind: "image", mime, base64: bytes.toString("base64") };
      if (bytes.includes(0)) return unsupported;
      try { return { kind: "text", text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) }; }
      catch { return unsupported; }
    } finally { fs.closeSync(fd); }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EACCES" || code === "EPERM" ? outside : { kind: "error", reason: "not_found" };
  }
}

export function createChatFileRoute(deps: {
  readonly paths: ConsolePathPort;
  readonly localDesktop: (req: http.IncomingMessage) => boolean;
  readonly isTerminalAuthorized: (req: http.IncomingMessage) => boolean;
  readonly readJsonBody: <T>(req: http.IncomingMessage) => Promise<T | null>;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
}) {
  const { isTerminalAuthorized, readJsonBody, writeJson } = deps;
  return async function handleChatFilePreview(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method !== "POST") return writeJson(res, 405, { error: "Method not allowed" });
    if (!isTerminalAuthorized(req)) return writeJson(res, 401, { error: "unauthorized" });
    const body = await readJsonBody<Record<string, unknown>>(req);
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.path !== "string") return writeJson(res, 400, { error: "invalid_path" });
    const root = resolveChatRoot(deps.paths, body, body.path);
    const preview = root ? inspectChatFile(root, body.path, deps.localDesktop(req)) : { kind: "error", reason: "outside_theater" };
    res.writeHead(200, withSecurityHeaders({
      "Content-Type": "application/json",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    }));
    res.end(JSON.stringify(preview));
  };
}
