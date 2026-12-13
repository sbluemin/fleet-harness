import * as fs from "node:fs";
import * as path from "node:path";
import type { WorkspacePaths } from "./path-port.js";
import { resolveSurfaceRoot, type SurfaceSelectorSource } from "./path-selector.js";
import { isChatDocument, type ChatFilePreview } from "@fleet-console/protocol/features/workspace/shared/chat-file";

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

// 목표는 그 목표의 고정 작업 폴더를 쓴다. 사령관의 상대 경로는 화면에서 누른 뒤 목록이
// 바뀌었어도 모호해지면 열지 않는다. 절대 경로는 소유한 루트 중 실제로 품는 곳만 후보이다.
export function resolveChatRoot(paths: WorkspacePaths, source: SurfaceSelectorSource, input: string): string | null {
  if (source?.objectiveId !== undefined) {
    const selection = resolveSurfaceRoot(paths, source);
    return selection.ok ? selection.root : null;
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
