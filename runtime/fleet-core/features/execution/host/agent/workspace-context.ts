import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import type { AgentSessionWorkspace } from "./types.js";

/**
 * Objective의 "지금 어디" 축 — 작업 폴더와 git 브랜치를 브라우저가 읽을 수 있는 투영으로 만든다.
 *
 * 절대 경로는 이 모듈 안에서 끝난다. 밖으로 나가는 것은 Theater 루트 기준 상대 폴더(루트면 null),
 * Theater 밖이면 basename 하나와 `outside` 표식, 그리고 브랜치 이름뿐이다. git은 셸 없이
 * 고정 인자로만 부르고 사용자 입력은 인자에 오르지 않는다.
 *
 * 폴링은 없다 — 세션이 cwd를 알릴 때 한 번 계산하고, 그 뒤로는 체크아웃이 `.git/HEAD`를 바꿀
 * 때만 브랜치를 다시 읽는다.
 */

export interface WorkspaceContextTrackerDeps {
  readonly resolveSessionTheaterPath: (sessionId: string, theaterId: string) => string | null;
  readonly onChange: (sessionId: string, workspace: AgentSessionWorkspace | null) => void;
  /** 테스트 대체용. 기본은 `git` 실행. */
  readonly readGit?: (args: readonly string[], cwd: string) => Promise<string | null>;
  readonly watch?: (target: string, listener: () => void) => HeadWatch | null;
}

export interface WorkspaceContextTracker {
  /** 세션의 현재 cwd를 알린다. 같은 cwd면 아무 일도 하지 않는다. */
  observe(sessionId: string, theaterId: string, cwd: string): void;
  forget(sessionId: string): void;
  dispose(): void;
}

interface HeadWatch {
  current(): boolean;
  close(): void;
}

interface TrackedSession {
  theaterId: string;
  cwd: string;
  generation: number;
  unwatch: (() => void) | null;
  debounce: ReturnType<typeof setTimeout> | null;
}

const HEAD_DEBOUNCE_MS = 120;
const GIT_TIMEOUT_MS = 3_000;

export function createWorkspaceContextTracker(deps: WorkspaceContextTrackerDeps): WorkspaceContextTracker {
  const readGit = deps.readGit ?? defaultReadGit;
  const watch = deps.watch ?? defaultWatch;
  const sessions = new Map<string, TrackedSession>();
  // macOS에서는 감시 하나를 닫을 때마다 FSEvents가 동기로 멈출 수 있다. 같은 HEAD를 쓰는
  // 세션은 감시만 공유한다. 브랜치 읽기와 세대 검사는 각 세션의 cwd에 남긴다.
  const heads = new Map<string, { listeners: Set<() => void>; watcher: HeadWatch | null }>();

  function subscribeHead(target: string, listener: () => void): () => void {
    const head = heads.get(target) ?? { listeners: new Set<() => void>(), watcher: null };
    // 저장소를 같은 경로에 다시 만들거나 감시가 실패했으면 기존 구독자도 새 감시로 옮긴다.
    if (!head.watcher?.current()) {
      head.watcher?.close();
      const notify = () => { for (const fn of head.listeners) fn(); };
      head.watcher = watch(target, notify);
      notify();
    }
    head.listeners.add(listener);
    heads.set(target, head);
    return () => {
      if (!head.listeners.delete(listener) || head.listeners.size) return;
      heads.delete(target);
      head.watcher?.close();
    };
  }

  function observe(sessionId: string, theaterId: string, cwd: string): void {
    const existing = sessions.get(sessionId);
    if (existing) {
      if (existing.cwd === cwd && existing.theaterId === theaterId) return;
      stopWatching(existing);
      existing.cwd = cwd;
      existing.theaterId = theaterId;
      void refresh(sessionId, existing);
      return;
    }
    const tracked: TrackedSession = { theaterId, cwd, generation: 0, unwatch: null, debounce: null };
    sessions.set(sessionId, tracked);
    void refresh(sessionId, tracked);
  }

  function forget(sessionId: string): void {
    const tracked = sessions.get(sessionId);
    if (!tracked) return;
    stopWatching(tracked);
    sessions.delete(sessionId);
  }

  function dispose(): void {
    for (const tracked of sessions.values()) stopWatching(tracked);
    sessions.clear();
  }

  async function refresh(sessionId: string, tracked: TrackedSession): Promise<void> {
    const generation = ++tracked.generation;
    const cwd = tracked.cwd;
    const root = deps.resolveSessionTheaterPath(sessionId, tracked.theaterId);
    const [branch, headPath] = await Promise.all([readBranch(cwd), readGit(["rev-parse", "--git-path", "HEAD"], cwd)]);
    // 계산 중에 cwd가 바뀌었거나 세션이 사라졌으면 낡은 결과다.
    if (tracked.generation !== generation || sessions.get(sessionId) !== tracked) return;
    deps.onChange(sessionId, projectWorkspace({ cwd, theaterRoot: root, branch }));
    if (tracked.generation !== generation || sessions.get(sessionId) !== tracked) return;
    if (headPath && tracked.unwatch === null) {
      const absoluteHead = path.isAbsolute(headPath) ? headPath : path.join(cwd, headPath);
      tracked.unwatch = subscribeHead(absoluteHead, () => {
        if (tracked.debounce) clearTimeout(tracked.debounce);
        tracked.debounce = setTimeout(() => {
          tracked.debounce = null;
          // 브랜치만 다시 읽는다 — 폴더는 cwd가 바뀔 때 observe가 다시 계산한다. 읽는 동안 cwd가
          // 바뀌면(observe가 세대를 올린다) 이 결과는 옛 디렉터리의 것이므로 버린다 — refresh와 같은 규칙이다.
          const readCwd = tracked.cwd;
          const readGeneration = ++tracked.generation;
          void readBranch(readCwd).then((next) => {
            if (sessions.get(sessionId) !== tracked || tracked.generation !== readGeneration) return;
            deps.onChange(sessionId, projectWorkspace({ cwd: readCwd, theaterRoot: deps.resolveSessionTheaterPath(sessionId, tracked.theaterId), branch: next }));
          });
        }, HEAD_DEBOUNCE_MS);
      });
    }
  }

  async function readBranch(cwd: string): Promise<string | null> {
    const symbolic = await readGit(["symbolic-ref", "--quiet", "--short", "HEAD"], cwd);
    if (symbolic) return symbolic;
    // detached HEAD — 짧은 해시가 브랜치 자리를 대신한다. git이 아니면 둘 다 null이다.
    return readGit(["rev-parse", "--short", "HEAD"], cwd);
  }

  function stopWatching(tracked: TrackedSession): void {
    tracked.generation += 1;
    if (tracked.debounce) {
      clearTimeout(tracked.debounce);
      tracked.debounce = null;
    }
    tracked.unwatch?.();
    tracked.unwatch = null;
  }

  return { observe, forget, dispose };
}

/** 브라우저에 내보낼 수 있는 모양으로 접는다 — 절대 경로는 이 함수를 통과하지 못한다. */
export function projectWorkspace(input: { readonly cwd: string; readonly theaterRoot: string | null; readonly branch: string | null }): AgentSessionWorkspace {
  const branch = input.branch && input.branch.length > 0 ? input.branch : null;
  const cwd = path.resolve(input.cwd);
  if (input.theaterRoot) {
    const root = path.resolve(input.theaterRoot);
    const relative = path.relative(root, cwd);
    if (relative === "") return { folder: null, outside: false, branch };
    if (!relative.startsWith("..") && !path.isAbsolute(relative)) {
      return { folder: relative.split(path.sep).join("/"), outside: false, branch };
    }
  }
  return { folder: path.basename(cwd) || null, outside: true, branch };
}

function defaultReadGit(args: readonly string[], cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    try {
      const child = execFile("git", [...args], { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 }, (error, stdout) => {
        if (error) {
          finish(null);
          return;
        }
        const trimmed = String(stdout).trim();
        finish(trimmed.length > 0 ? trimmed : null);
      });
      child.on("error", () => finish(null));
    } catch {
      finish(null);
    }
  });
}

/** 디렉터리 감시는 체크아웃이 HEAD를 교체하거나 잠시 지워도 유지한다. */
function defaultWatch(headPath: string, listener: () => void): HeadWatch | null {
  const dir = path.dirname(headPath);
  const name = path.basename(headPath);
  let file: fs.FSWatcher | null = null;
  let failed = false;

  // macOS의 디렉터리 FSEvents가 밀려도 현재 HEAD의 교체를 즉시 받는다. 파일 감시는
  // 교체 전 inode에 묶이므로 rename마다 다시 열고, 파일이 없으면 디렉터리 통지를 기다린다.
  function watchFile(): void {
    if (process.platform !== "darwin" || file) return;
    try {
      if (!fs.lstatSync(headPath).isFile()) return;
      const next = fs.watch(headPath, { persistent: false }, (event) => {
        if (file !== next) return;
        if (event === "rename") {
          file = null;
          next.close();
          watchFile();
        }
        listener();
      });
      file = next;
      next.on("error", () => {
        if (file === next) file = null;
        next.close();
      });
    } catch { /* 디렉터리 감시가 남는다. */ }
  }

  try {
    const identity = fs.statSync(dir, { bigint: true });
    const directory = fs.watch(dir, { persistent: false }, (_event, filename) => {
      if (failed || (filename != null && String(filename) !== name)) return;
      watchFile();
      listener();
    });
    directory.on("error", () => { failed = true; });
    watchFile();
    return {
      current() {
        if (failed) return false;
        try {
          const stat = fs.statSync(dir, { bigint: true });
          if (stat.dev !== identity.dev || stat.ino !== identity.ino) return false;
          watchFile();
          return true;
        } catch { return false; }
      },
      close() {
        failed = true;
        const previous = file;
        file = null;
        previous?.close();
        directory.close();
      },
    };
  } catch {
    return null;
  }
}
