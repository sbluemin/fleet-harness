import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ConsoleMcpTool } from "../../execution/shared/tools.js";
import { inside, staysInside } from "./contained-path.js";
import { refuse, text } from "./tool-results.js";

/**
 * 제독 질의 세션 전용 읽기 도구 — 런타임이 검색 도구를 주지 않아도(agy·codex 읽기 전용) Theater 를 읽고 찾게 한다.
 * Theater 루트 안만 닿는다: 입력 경로는 어휘·실경로 검사를 거치고, 순회는 링크를 따라가지 않는다.
 * 검색은 리터럴(대소문자 무시)이라 모델이 준 정규식이 Console 을 멈추게 할 수 없다. 외부 프로세스는 쓰지 않는다.
 */
export const THEATER_FILES_LIMITS = {
  /** 한 번의 list·search 가 들여다보는 파일 수. */
  files: 5_000,
  /** search 가 읽는 파일 하나·전체 바이트. */
  fileBytes: 512 * 1024,
  totalBytes: 32 * 1024 * 1024,
  /** search 결과 줄, list 항목, read 줄의 상한. */
  matches: 80,
  entries: 300,
  readLines: 400,
  lineChars: 300,
} as const;
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", "out", "coverage", ".next", ".turbo", ".cache", ".fleet", ".venv", "__pycache__"]);

const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list"), theater: z.string().max(200).optional(), path: z.string().max(4096).optional() }).strict(),
  z.object({ action: z.literal("search"), theater: z.string().max(200).optional(), pattern: z.string().min(1).max(200), path: z.string().max(4096).optional(), glob: z.string().max(200).optional() }).strict(),
  z.object({ action: z.literal("read"), theater: z.string().max(200).optional(), path: z.string().min(1).max(4096), offset: z.number().int().min(1).optional(), limit: z.number().int().min(1).max(THEATER_FILES_LIMITS.readLines).optional() }).strict(),
]);

/** `*`·`**`·`?` 만 아는 경로 패턴. 슬래시가 없으면 파일 이름에 맞춘다. */
function globMatcher(glob: string | undefined): (relative: string) => boolean {
  if (!glob) return () => true;
  const source = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/?/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\u0000/g, ".*");
  const re = new RegExp(`^${source}$`);
  return glob.includes("/") ? (relative) => re.test(relative) : (relative) => re.test(path.posix.basename(relative));
}

const isBinary = (bytes: Buffer) => bytes.subarray(0, 8192).includes(0);
const clip = (line: string) => (line.length > THEATER_FILES_LIMITS.lineChars ? `${line.slice(0, THEATER_FILES_LIMITS.lineChars)}…` : line);

export function createTheaterFilesTool(theaters: readonly { readonly theaterId: string; readonly label: string; readonly root: string }[]): ConsoleMcpTool {
  const { $schema: _drop, ...inputSchema } = z.toJSONSchema(input, { target: "draft-7" }) as Record<string, unknown>;

  /** Theater 와 그 안의 시작 경로 — 밖이면 null. */
  const resolve = (theater: string | undefined, relative: string | undefined) => {
    const target = theater === undefined ? theaters[0] : theaters.find((row) => row.theaterId === theater);
    if (!target) return null;
    const absolute = relative === undefined || relative === "" || relative === "." ? target.root : inside(target.root, relative);
    if (!absolute || !staysInside(target.root, absolute)) return null;
    return { ...target, absolute };
  };
  const rel = (root: string, absolute: string) => path.relative(root, absolute).split(path.sep).join("/") || ".";

  /** 링크를 따르지 않는 너비 우선 순회. */
  async function* walk(start: string): AsyncGenerator<string> {
    const queue = [start];
    let seen = 0;
    const startStat = await fs.promises.lstat(start);
    if (startStat.isFile()) { yield start; return; }
    while (queue.length && seen < THEATER_FILES_LIMITS.files) {
      const dir = queue.shift()!;
      let entries: fs.Dirent[];
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) queue.push(full); }
        else if (entry.isFile()) { seen += 1; yield full; if (seen >= THEATER_FILES_LIMITS.files) return; }
      }
    }
  }

  return {
    name: "theater_files",
    description: "Read-only Theater files: list{path?}, search{pattern (literal, case-insensitive), path?, glob?}, read{path, offset?, limit?}. Paths are relative to the Theater root; theater is a theaterId (default: the first).",
    inputSchema,
    async execute(raw) {
      const parsed = input.safeParse(raw ?? {});
      if (!parsed.success) return refuse("invalid_request");
      const call = parsed.data;
      if (!theaters.length) return refuse("theater_unavailable");
      const target = resolve(call.theater, call.path);
      if (!target) return refuse("outside_theater");
      const base = { theaterId: target.theaterId, ...(theaters.length > 1 ? { theaters: theaters.map(({ theaterId, label }) => ({ theaterId, label })) } : {}) };
      try {
        if (call.action === "read") {
          const stat = await fs.promises.stat(target.absolute);
          if (!stat.isFile()) return refuse("not_a_file");
          if (stat.size > THEATER_FILES_LIMITS.totalBytes) return refuse("file_too_large");
          const bytes = await fs.promises.readFile(target.absolute);
          if (isBinary(bytes)) return refuse("binary_file");
          const lines = bytes.toString("utf8").split(/\r?\n/);
          const from = call.offset ?? 1;
          const count = call.limit ?? 200;
          const slice = lines.slice(from - 1, from - 1 + count).map((line, index) => `${from + index}: ${clip(line)}`);
          return text({ ...base, path: rel(target.root, target.absolute), totalLines: lines.length, lines: slice, ...(from - 1 + count < lines.length ? { nextOffset: from + count } : {}) });
        }
        if (call.action === "list") {
          const stat = await fs.promises.stat(target.absolute);
          if (!stat.isDirectory()) return refuse("not_a_directory");
          const entries = (await fs.promises.readdir(target.absolute, { withFileTypes: true }))
            .filter((entry) => !SKIP_DIRS.has(entry.name) && (entry.isFile() || entry.isDirectory()))
            .sort((a, b) => a.name.localeCompare(b.name));
          return text({ ...base, path: rel(target.root, target.absolute), entries: entries.slice(0, THEATER_FILES_LIMITS.entries).map((entry) => entry.isDirectory() ? `${entry.name}/` : entry.name), ...(entries.length > THEATER_FILES_LIMITS.entries ? { more: entries.length - THEATER_FILES_LIMITS.entries } : {}) });
        }
        const needle = call.pattern.toLowerCase();
        const matchPath = globMatcher(call.glob);
        const matches: string[] = [];
        let bytesRead = 0;
        let truncated = false;
        for await (const file of walk(target.absolute)) {
          const relative = rel(target.root, file);
          if (!matchPath(relative)) continue;
          let stat: fs.Stats;
          try { stat = await fs.promises.stat(file); } catch { continue; }
          if (stat.size > THEATER_FILES_LIMITS.fileBytes) continue;
          if (bytesRead + stat.size > THEATER_FILES_LIMITS.totalBytes) { truncated = true; break; }
          let bytes: Buffer;
          try { bytes = await fs.promises.readFile(file); } catch { continue; }
          bytesRead += bytes.byteLength;
          if (isBinary(bytes)) continue;
          const lines = bytes.toString("utf8").split(/\r?\n/);
          for (let index = 0; index < lines.length; index += 1) {
            if (!lines[index]!.toLowerCase().includes(needle)) continue;
            matches.push(`${relative}:${index + 1}: ${clip(lines[index]!.trim())}`);
            if (matches.length >= THEATER_FILES_LIMITS.matches) { truncated = true; break; }
          }
          if (truncated) break;
        }
        return text({ ...base, matches, ...(truncated ? { truncated: true } : {}) });
      } catch {
        return refuse("theater_read_failed");
      }
    },
  };
}
