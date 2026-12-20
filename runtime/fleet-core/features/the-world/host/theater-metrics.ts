import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import {
  WORLD_METRICS_LIMITS,
  type WorldTheaterGitPulse,
  type WorldTheaterMetrics,
  type WorldTheaterStatus,
} from "@fleet-console/protocol/features/the-world/shared/world-metrics-contract";

/**
 * 사령관 소속 Theater 디렉터리의 파일·폴더 수와 읽기 전용 bounded Git 펄스를 집계하는 제한 스캐너.
 *
 * - 노이즈 디렉터리(`.git`, `node_modules`, `dist` 등) 제외
 * - 스캔 전 canonical realpath 일치 및 비심링크 디렉터리 검증, 순회 중 심링크 미추적
 * - 엔트리 수(`maxEntries`) · 깊이(`maxDepth`) · 시간(`maxDurationMs`) 하드 캡 + 주기적 이벤트 루프 양보
 * - `--no-optional-locks` + 짧은 타임아웃 기반 읽기 전용 Git 요약(비-Git 안전 폴백, 원시 경로 절대 미노출)
 * - canonical `path` 키 기준 TTL 캐시 및 single-flight 병합 (중복 배정 Theater 1회만 스캔)
 */

const IGNORED_DIRECTORY_NAMES: ReadonlySet<string> = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".pnpm-store",
  ".yarn",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".output",
  ".svelte-kit",
  ".turbo",
  ".cache",
  ".parcel-cache",
  ".vite",
  "target",
  ".fleet",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".gradle",
  ".idea",
  "coverage",
  "vendor",
  "Pods",
  "DerivedData",
  ".terraform",
]);

const IGNORED_FILE_NAMES: ReadonlySet<string> = new Set([
  ".DS_Store",
  "Thumbs.db",
]);

const YIELD_EVERY_DIRS = 64;

export interface TheaterScanTarget {
  readonly theaterId: string;
  readonly rootPath: string;
}

export interface TheaterMetricsScannerOptions {
  readonly maxEntries?: number;
  readonly maxDepth?: number;
  readonly maxDurationMs?: number;
  readonly gitTimeoutMs?: number;
  readonly cacheTtlMs?: number;
  readonly refreshCooldownMs?: number;
  readonly concurrency?: number;
  readonly now?: () => number;
  readonly probeGit?: (canonicalRoot: string, timeoutMs: number) => Promise<WorldTheaterGitPulse>;
}

interface RawScanResult {
  readonly status: WorldTheaterStatus;
  readonly fileCount: number;
  readonly dirCount: number;
  readonly totalEntries: number;
  readonly truncated: boolean;
  readonly scannedAt: number;
  readonly git?: WorldTheaterGitPulse | undefined;
}

const NOT_GIT_PULSE: WorldTheaterGitPulse = {
  state: "not_git",
  branch: null,
  detached: false,
  dirtyCount: 0,
  worktreeCount: 0,
  lastCommitSubject: null,
  lastCommitAt: null,
};

const UNAVAILABLE_GIT_PULSE: WorldTheaterGitPulse = {
  state: "unavailable",
  branch: null,
  detached: false,
  dirtyCount: 0,
  worktreeCount: 0,
  lastCommitSubject: null,
  lastCommitAt: null,
};

const MAX_BRANCH_LENGTH = 80;
const MAX_SUBJECT_LENGTH = 120;

function sanitizeSingleLine(raw: string, maxLen: number): string | null {
  const cleaned = raw
    .replace(/[\r\n\t]+/g, " ")
    // eslint-disable-next-line no-control-regex -- 의도적으로 ASCII 제어 문자를 제거한다.
    .replace(/[\x00-\x1f\x7f]/g, "")
    .trim();
  if (!cleaned) return null;
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function buildCleanGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key.startsWith("GIT_")) continue;
    env[key] = value;
  }
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_OPTIONAL_LOCKS = "0";
  env.LC_ALL = "C";
  return env;
}

interface GitExecResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly maxBufferExceeded: boolean;
}

function runGitReadOnly(
  cwd: string,
  args: readonly string[],
  timeoutMs: number,
  maxBuffer: number,
): Promise<GitExecResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: GitExecResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      const child = execFile(
        "git",
        ["--no-optional-locks", ...args],
        {
          cwd,
          timeout: timeoutMs,
          maxBuffer,
          windowsHide: true,
          encoding: "utf8",
          env: buildCleanGitEnv(),
        },
        (error, stdout, stderr) => {
          const outText = typeof stdout === "string" ? stdout : String(stdout ?? "");
          const errText = typeof stderr === "string" ? stderr : String(stderr ?? "");
          if (!error) {
            finish({ ok: true, stdout: outText, stderr: errText, maxBufferExceeded: false });
            return;
          }
          const code = (error as NodeJS.ErrnoException | null)?.code;
          const maxBufferExceeded = code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
          finish({ ok: false, stdout: outText, stderr: errText, maxBufferExceeded });
        },
      );
      child.on("error", () => {
        finish({ ok: false, stdout: "", stderr: "", maxBufferExceeded: false });
      });
    } catch {
      finish({ ok: false, stdout: "", stderr: "", maxBufferExceeded: false });
    }
  });
}

function parseStatusHeader(headerLine: string): { readonly branch: string | null; readonly detached: boolean } {
  const rest = headerLine.slice(3).trim();
  if (!rest || rest.startsWith("HEAD (no branch)")) {
    return { branch: null, detached: true };
  }
  const noCommitsMatch = /^(?:No commits yet|Initial commit) on (.+)$/.exec(rest);
  if (noCommitsMatch) {
    return { branch: sanitizeSingleLine(noCommitsMatch[1] ?? "", MAX_BRANCH_LENGTH), detached: false };
  }
  const dotsIdx = rest.indexOf("...");
  const rawBranch = dotsIdx >= 0 ? rest.slice(0, dotsIdx) : (rest.split(/\s+\[/)[0] ?? rest);
  const branch = sanitizeSingleLine(rawBranch, MAX_BRANCH_LENGTH);
  return { branch, detached: branch === null };
}

async function defaultProbeGitPulse(
  canonicalRoot: string,
  timeoutMs: number,
): Promise<WorldTheaterGitPulse> {
  const maxBuffer = WORLD_METRICS_LIMITS.gitMaxBufferBytes;
  const maxDirty = WORLD_METRICS_LIMITS.gitMaxDirtyCount;

  const statusRes = await runGitReadOnly(
    canonicalRoot,
    ["status", "--porcelain=v1", "--branch"],
    timeoutMs,
    maxBuffer,
  );
  if (!statusRes.ok && !statusRes.maxBufferExceeded) {
    if (/not a git repository/i.test(statusRes.stderr)) {
      return NOT_GIT_PULSE;
    }
    return UNAVAILABLE_GIT_PULSE;
  }

  const lines = statusRes.stdout.split(/\r?\n/);
  const firstLine = lines[0] ?? "";
  const header = firstLine.startsWith("## ")
    ? parseStatusHeader(firstLine)
    : { branch: null, detached: false };
  let dirtyCount = 0;
  for (let i = firstLine.startsWith("## ") ? 1 : 0; i < lines.length; i += 1) {
    if ((lines[i] ?? "").length > 0) {
      dirtyCount += 1;
      if (dirtyCount >= maxDirty) break;
    }
  }
  if (statusRes.maxBufferExceeded) {
    dirtyCount = maxDirty;
  }

  const [worktreeRes, logRes] = await Promise.all([
    runGitReadOnly(canonicalRoot, ["worktree", "list", "--porcelain"], timeoutMs, maxBuffer),
    runGitReadOnly(canonicalRoot, ["log", "-1", "--format=%h%x1f%ct%x1f%s"], timeoutMs, maxBuffer),
  ]);

  let worktreeCount = 0;
  if (worktreeRes.ok) {
    let totalWorktrees = 0;
    for (const line of worktreeRes.stdout.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) {
        totalWorktrees += 1;
      }
    }
    worktreeCount = Math.max(0, totalWorktrees - 1);
  }

  let branch = header.branch;
  let lastCommitSubject: string | null = null;
  let lastCommitAt: number | null = null;
  if (logRes.ok && logRes.stdout.trim().length > 0) {
    const firstLogLine = logRes.stdout.split(/\r?\n/)[0] ?? "";
    const parts = firstLogLine.split("\x1f");
    const shortSha = sanitizeSingleLine(parts[0] ?? "", 24);
    const epochSec = Number(parts[1] ?? "");
    if (Number.isFinite(epochSec) && epochSec > 0) {
      lastCommitAt = Math.floor(epochSec * 1000);
    }
    lastCommitSubject = sanitizeSingleLine(parts.slice(2).join(" "), MAX_SUBJECT_LENGTH);
    if (header.detached && !branch && shortSha) {
      branch = shortSha;
    }
  }

  return {
    state: "git",
    branch,
    detached: header.detached,
    dirtyCount,
    worktreeCount,
    lastCommitSubject,
    lastCommitAt,
  };
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

function isContainedPath(root: string, candidate: string): boolean {
  if (candidate === root) return true;
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return candidate.startsWith(prefix);
}

async function scanDirectoryBounded(
  rootPath: string,
  limits: {
    readonly maxEntries: number;
    readonly maxDepth: number;
    readonly maxDurationMs: number;
    readonly gitTimeoutMs: number;
  },
  now: () => number,
  probeGit: (canonicalRoot: string, timeoutMs: number) => Promise<WorldTheaterGitPulse>,
): Promise<RawScanResult> {
  const startedAt = now();

  // 1. 어휘적 검사 + 실제 경로(realpath) 및 심링크 거부 검사
  if (!rootPath || !path.isAbsolute(rootPath) || rootPath.includes("\0") || path.normalize(rootPath) !== rootPath) {
    return { status: "missing", fileCount: 0, dirCount: 0, totalEntries: 0, truncated: false, scannedAt: now() };
  }

  let canonicalRoot: string;
  try {
    const lstat = await fs.promises.lstat(rootPath);
    if (!lstat.isDirectory() || lstat.isSymbolicLink()) {
      return { status: "missing", fileCount: 0, dirCount: 0, totalEntries: 0, truncated: false, scannedAt: now() };
    }
    canonicalRoot = await fs.promises.realpath(rootPath);
    if (canonicalRoot !== rootPath) {
      return { status: "missing", fileCount: 0, dirCount: 0, totalEntries: 0, truncated: false, scannedAt: now() };
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    const status: WorldTheaterStatus = code === "EACCES" || code === "EPERM" ? "unreadable" : "missing";
    return { status, fileCount: 0, dirCount: 0, totalEntries: 0, truncated: false, scannedAt: now() };
  }

  // 2. 읽기 전용 bounded Git 펄스 수집을 BFS 순회와 병렬 시작한다.
  const gitPromise = probeGit(canonicalRoot, limits.gitTimeoutMs).catch(() => UNAVAILABLE_GIT_PULSE);

  // 3. 제한 BFS 순회 (심링크 미추적, 노이즈 디렉터리 스킵, 하드 캡 적용)
  let fileCount = 0;
  let dirCount = 0;
  let truncated = false;
  let dirsVisited = 0;

  const queue: Array<{ readonly dir: string; readonly depth: number }> = [{ dir: canonicalRoot, depth: 0 }];
  let cursor = 0;

  while (cursor < queue.length) {
    const current = queue[cursor++]!;
    if (now() - startedAt >= limits.maxDurationMs) {
      truncated = true;
      break;
    }
    if (fileCount + dirCount >= limits.maxEntries) {
      truncated = true;
      break;
    }

    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(current.dir, { withFileTypes: true });
    } catch {
      if (current.depth === 0) {
        void gitPromise;
        return { status: "unreadable", fileCount: 0, dirCount: 0, totalEntries: 0, truncated: false, scannedAt: now() };
      }
      continue;
    }

    dirsVisited += 1;
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;

      if (entry.isDirectory()) {
        if (IGNORED_DIRECTORY_NAMES.has(entry.name)) continue;
        dirCount += 1;
        if (fileCount + dirCount >= limits.maxEntries) {
          truncated = true;
          break;
        }
        if (current.depth + 1 < limits.maxDepth) {
          const childPath = path.join(current.dir, entry.name);
          if (isContainedPath(canonicalRoot, childPath)) {
            queue.push({ dir: childPath, depth: current.depth + 1 });
          }
        }
      } else if (entry.isFile()) {
        if (IGNORED_FILE_NAMES.has(entry.name)) continue;
        fileCount += 1;
        if (fileCount + dirCount >= limits.maxEntries) {
          truncated = true;
          break;
        }
      }
    }

    if (truncated) break;
    if (dirsVisited % YIELD_EVERY_DIRS === 0) {
      await yieldToEventLoop();
    }
  }

  const git = await gitPromise;

  return {
    status: "available",
    fileCount,
    dirCount,
    totalEntries: fileCount + dirCount,
    truncated,
    scannedAt: now(),
    git,
  };
}

export function createTheaterMetricsScanner(options: TheaterMetricsScannerOptions = {}) {
  const maxEntries = options.maxEntries ?? WORLD_METRICS_LIMITS.maxEntries;
  const maxDepth = options.maxDepth ?? WORLD_METRICS_LIMITS.maxDepth;
  const maxDurationMs = options.maxDurationMs ?? WORLD_METRICS_LIMITS.maxDurationMs;
  const gitTimeoutMs = options.gitTimeoutMs ?? WORLD_METRICS_LIMITS.gitTimeoutMs;
  const cacheTtlMs = options.cacheTtlMs ?? WORLD_METRICS_LIMITS.cacheTtlMs;
  const refreshCooldownMs = options.refreshCooldownMs ?? WORLD_METRICS_LIMITS.refreshCooldownMs;
  const concurrency = Math.max(1, options.concurrency ?? WORLD_METRICS_LIMITS.concurrency);
  const now = options.now ?? (() => Date.now());
  const probeGit = options.probeGit ?? defaultProbeGitPulse;

  const cache = new Map<string, RawScanResult>();
  const inFlight = new Map<string, Promise<RawScanResult>>();
  const maxCacheEntries = 128;

  function touchCache(rootPath: string, value: RawScanResult): void {
    cache.delete(rootPath);
    cache.set(rootPath, value);
    while (cache.size > maxCacheEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }

  async function scanOne(rootPath: string, forceRefresh: boolean): Promise<RawScanResult> {
    const cached = cache.get(rootPath);
    const currentNow = now();
    if (cached) {
      const age = currentNow - cached.scannedAt;
      if ((!forceRefresh && age < cacheTtlMs) || (forceRefresh && age < refreshCooldownMs)) {
        touchCache(rootPath, cached);
        return cached;
      }
    }

    const existing = inFlight.get(rootPath);
    if (existing) return existing;

    const promise = scanDirectoryBounded(
      rootPath,
      { maxEntries, maxDepth, maxDurationMs, gitTimeoutMs },
      now,
      probeGit,
    )
      .then((result) => {
        touchCache(rootPath, result);
        return result;
      })
      .finally(() => {
        inFlight.delete(rootPath);
      });
    inFlight.set(rootPath, promise);
    return promise;
  }

  async function scanTargets(
    targets: readonly TheaterScanTarget[],
    options?: { readonly refresh?: boolean },
  ): Promise<Readonly<Record<string, WorldTheaterMetrics>>> {
    const forceRefresh = options?.refresh === true;
    // 동일 canonical path를 공유하는 Theater는 1회만 스캔한다.
    const uniqueByPath = new Map<string, string[]>();
    for (const target of targets) {
      const ids = uniqueByPath.get(target.rootPath);
      if (ids) {
        if (!ids.includes(target.theaterId)) ids.push(target.theaterId);
      } else {
        uniqueByPath.set(target.rootPath, [target.theaterId]);
      }
    }

    const paths = [...uniqueByPath.keys()];
    const resultsByPath = new Map<string, RawScanResult>();
    let nextIndex = 0;

    async function worker(): Promise<void> {
      while (nextIndex < paths.length) {
        const rootPath = paths[nextIndex++]!;
        const scan = await scanOne(rootPath, forceRefresh);
        resultsByPath.set(rootPath, scan);
      }
    }

    const workerCount = Math.min(concurrency, paths.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    const out: Record<string, WorldTheaterMetrics> = {};
    for (const [rootPath, theaterIds] of uniqueByPath.entries()) {
      const scan = resultsByPath.get(rootPath);
      if (!scan) continue;
      for (const theaterId of theaterIds) {
        out[theaterId] = {
          theaterId,
          status: scan.status,
          fileCount: scan.fileCount,
          dirCount: scan.dirCount,
          totalEntries: scan.totalEntries,
          truncated: scan.truncated,
          scannedAt: scan.scannedAt,
          ...(scan.git ? { git: scan.git } : {}),
        };
      }
    }
    return out;
  }

  return {
    scanTargets,
    invalidatePath(rootPath?: string): void {
      if (rootPath === undefined) {
        cache.clear();
      } else {
        cache.delete(rootPath);
      }
    },
    dispose(): void {
      cache.clear();
      inFlight.clear();
    },
  };
}

export type TheaterMetricsScanner = ReturnType<typeof createTheaterMetricsScanner>;
