import * as fs from "node:fs";
import * as path from "node:path";
import type { WorkspacePaths } from "./path-port.js";
import { resolveSurfaceRoot, type SurfaceSelectorSource } from "./path-selector.js";
import {
  isChatDocument,
  MAX_CHAT_FILE_SUGGEST_QUERY,
  MAX_CHAT_FILE_SUGGEST_RESULTS,
  type ChatFilePreview,
  type ChatFileSuggestion,
  type ChatFileSuggestResponse,
} from "@fleet-console/protocol/features/workspace/shared/chat-file";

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
export function resolveChatRoot(paths: WorkspacePaths, source: SurfaceSelectorSource, input: string): string | null {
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

const IGNORED_SUGGEST_DIRS = new Set([
  ".git",
  "node_modules",
  ".fleet",
  "dist",
  "build",
  ".next",
  ".cache",
  ".turbo",
  ".nuxt",
  ".output",
  ".svelte-kit",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  "target",
]);
const MAX_SUGGEST_DEPTH = 10;
const MAX_SUGGEST_SCANNED_ENTRIES = 5_000;
const MAX_RELATIVE_FILE_REF_LENGTH = 1_024;

function resolveRealDirectory(root: string | null): string | null {
  if (!root || !path.isAbsolute(root)) return null;
  try {
    const stat = fs.lstatSync(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
    const realRoot = fs.realpathSync.native(root);
    return fs.statSync(realRoot).isDirectory() ? realRoot : null;
  } catch {
    return null;
  }
}

/**
 * `@파일` 자동완성·인라인 파일 참조용 단일 작전 구역 루트를 해석한다.
 * - `objectiveId`: 소유권 검증 후 목표의 Theater(또는 cwd) 루트. `theaterId`와 동시 지정은 거절한다.
 * - `commodoreId`: 등록 Theater가 정확히 1개이거나 명시한 `theaterId`가 소유 목록과 일치할 때만 허용한다.
 * - 경계가 없거나 모호하면 `null`(화면은 `@파일`을 숨기고, 메시지 검증은 거절한다).
 */
export function resolveChatFileScopeRoot(paths: WorkspacePaths, source: SurfaceSelectorSource): string | null {
  if (!source) return null;
  if (source.objectiveId !== undefined) {
    return resolveRealDirectory(resolveChatRoot(paths, source, "."));
  }
  const owner = source.commodoreId;
  if (typeof owner !== "string" || !owner) return null;
  const theaters = paths.listCommodoreTheaters(owner);
  if (theaters.length === 0) return null;
  let theaterId: string;
  if (source.theaterId !== undefined) {
    if (typeof source.theaterId !== "string" || !source.theaterId) return null;
    if (!theaters.some((theater) => theater.id === source.theaterId)) return null;
    theaterId = source.theaterId;
  } else {
    if (theaters.length !== 1) return null;
    theaterId = theaters[0]!.id;
  }
  const selection = resolveSurfaceRoot(paths, { commodoreId: owner, theaterId });
  return selection.ok ? resolveRealDirectory(selection.root) : null;
}

/**
 * 작전 구역/목표 루트 아래 일반 파일의 상대 경로 목록을 제한된 BFS로 검색한다.
 * 심볼릭 링크는 따라가지 않으며, 호스트 절대 경로와 파일 내용은 절대 읽거나 반환하지 않는다.
 */
export function suggestChatFiles(
  paths: WorkspacePaths,
  source: SurfaceSelectorSource,
  rawQuery?: string,
): ChatFileSuggestResponse {
  const realRoot = resolveChatFileScopeRoot(paths, source);
  if (!realRoot) return { available: false, files: [] };

  const needle = (rawQuery ?? "").slice(0, MAX_CHAT_FILE_SUGGEST_QUERY).trim().replaceAll("\\", "/").toLowerCase();
  const queue: { readonly dir: string; readonly depth: number }[] = [{ dir: realRoot, depth: 0 }];
  const matches: { readonly suggestion: ChatFileSuggestion; readonly rank: number; readonly depth: number }[] = [];
  let scanned = 0;
  let truncated = false;

  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head]!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const dirent of entries) {
      scanned += 1;
      if (scanned > MAX_SUGGEST_SCANNED_ENTRIES) {
        truncated = true;
        break;
      }
      if (dirent.isSymbolicLink() || /[\u0000-\u001f\u007f]/.test(dirent.name)) continue;
      const full = path.join(current.dir, dirent.name);
      if (dirent.isDirectory()) {
        if (IGNORED_SUGGEST_DIRS.has(dirent.name)) continue;
        if (current.depth + 1 >= MAX_SUGGEST_DEPTH) {
          truncated = true;
          continue;
        }
        try {
          const stat = fs.lstatSync(full);
          if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
          const realDir = fs.realpathSync.native(full);
          if (!within(realRoot, realDir) || realDir !== full) continue;
        } catch {
          continue;
        }
        queue.push({ dir: full, depth: current.depth + 1 });
        continue;
      }
      if (!dirent.isFile()) continue;
      const relPath = path.relative(realRoot, full).split(path.sep).join("/");
      if (!relPath || relPath.startsWith("..") || path.isAbsolute(relPath)) continue;
      const pathLower = relPath.toLowerCase();
      if (needle && !pathLower.includes(needle)) continue;
      try {
        const stat = fs.lstatSync(full);
        if (stat.isSymbolicLink() || !stat.isFile()) continue;
        const realFile = fs.realpathSync.native(full);
        if (!within(realRoot, realFile) || realFile !== full) continue;
      } catch {
        continue;
      }
      const name = path.posix.basename(relPath);
      const nameLower = name.toLowerCase();
      const dirName = path.posix.dirname(relPath);
      const ext = path.posix.extname(relPath).toLowerCase();
      const rank = !needle
        ? 0
        : nameLower === needle
          ? 0
          : nameLower.startsWith(needle)
            ? 1
            : nameLower.includes(needle)
              ? 2
              : 3;
      matches.push({
        suggestion: { path: relPath, name, dir: dirName === "." ? "" : dirName, ext },
        rank,
        depth: current.depth,
      });
    }
    if (scanned > MAX_SUGGEST_SCANNED_ENTRIES) break;
  }

  matches.sort((a, b) =>
    a.rank - b.rank
    || a.depth - b.depth
    || a.suggestion.path.length - b.suggestion.path.length
    || (a.suggestion.path < b.suggestion.path ? -1 : a.suggestion.path > b.suggestion.path ? 1 : 0));

  if (matches.length > MAX_CHAT_FILE_SUGGEST_RESULTS) truncated = true;
  const files = matches.slice(0, MAX_CHAT_FILE_SUGGEST_RESULTS).map((item) => item.suggestion);
  return { available: true, files, ...(truncated ? { truncated: true as const } : {}) };
}

export type ChatFileReferenceValidation =
  | { readonly ok: true; readonly path: string; readonly name: string }
  | { readonly ok: false; readonly reason: "invalid_path" | "outside_theater" | "not_found" | "not_file" };

/**
 * 메시지 라우트가 받은 상대 파일 경로 참조를 검증한다.
 * 경로 각 단계의 `lstat`/`realpath`로 심볼릭 링크와 루트 이탈을 차단하며, 파일 내용은 절대 읽지 않는다.
 */
export function validateChatFileReference(
  paths: WorkspacePaths,
  source: SurfaceSelectorSource,
  relativePath: string,
): ChatFileReferenceValidation {
  if (
    typeof relativePath !== "string"
    || !relativePath
    || relativePath.length > MAX_RELATIVE_FILE_REF_LENGTH
    || /[\u0000-\u001f\u007f]/.test(relativePath)
    || relativePath.includes("\\")
    || relativePath.includes(":")
    || relativePath.startsWith("/")
  ) {
    return { ok: false, reason: "invalid_path" };
  }
  const segments = relativePath.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return { ok: false, reason: "invalid_path" };
  }
  const realRoot = resolveChatFileScopeRoot(paths, source);
  if (!realRoot) return { ok: false, reason: "outside_theater" };

  try {
    let current = realRoot;
    for (let i = 0; i < segments.length; i += 1) {
      current = path.join(current, segments[i]!);
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) return { ok: false, reason: "outside_theater" };
      if (i < segments.length - 1) {
        if (!stat.isDirectory()) return { ok: false, reason: "not_found" };
      } else if (!stat.isFile()) {
        return { ok: false, reason: "not_file" };
      }
    }
    const realFile = fs.realpathSync.native(current);
    if (!within(realRoot, realFile) || realFile !== current) {
      return { ok: false, reason: "outside_theater" };
    }
    const canonicalRelative = path.relative(realRoot, realFile).split(path.sep).join("/");
    if (!canonicalRelative || canonicalRelative.startsWith("..") || path.isAbsolute(canonicalRelative)) {
      return { ok: false, reason: "outside_theater" };
    }
    return { ok: true, path: canonicalRelative, name: path.posix.basename(canonicalRelative) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") return { ok: false, reason: "outside_theater" };
    return { ok: false, reason: "not_found" };
  }
}
