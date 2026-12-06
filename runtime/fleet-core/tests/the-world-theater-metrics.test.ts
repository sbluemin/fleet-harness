import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createTheaterMetricsScanner } from "../features/the-world/host/theater-metrics.js";

const CLEAN_GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet-test@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet-test@example.invalid",
  GIT_TERMINAL_PROMPT: "0",
};

function runGit(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], {
    cwd,
    env: CLEAN_GIT_ENV,
    stdio: "pipe",
  });
}

describe("createTheaterMetricsScanner — bounded Git pulse & containment", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("collects read-only Git pulse (branch, dirty, linked worktrees, last commit), falls back for non-Git, rejects symlinks, and never leaks raw paths", async () => {
    const tmpBase = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-world-metrics-")));
    tempDirs.push(tmpBase);

    // 1. Git repo with dirty files and 1 linked worktree
    const gitRepo = path.join(tmpBase, "alpha-repo");
    const linkedWt = path.join(tmpBase, "alpha-wt-linked");
    fs.mkdirSync(gitRepo);
    runGit(gitRepo, ["init", "-b", "feat/pulse-test"]);
    fs.writeFileSync(path.join(gitRepo, "README.md"), "# alpha\n");
    runGit(gitRepo, ["add", "README.md"]);
    runGit(gitRepo, ["commit", "-m", "feat: initial radar commit"]);
    runGit(gitRepo, ["worktree", "add", "-b", "feat/wt-side", linkedWt]);

    // Make 2 dirty changes: 1 modified tracked file + 1 untracked file
    fs.writeFileSync(path.join(gitRepo, "README.md"), "# alpha modified\n");
    fs.writeFileSync(path.join(gitRepo, "notes.txt"), "untracked\n");

    // 2. Non-Git directory (outside any Git repository)
    const nonGitDir = path.join(tmpBase, "plain-folder");
    fs.mkdirSync(nonGitDir);
    fs.writeFileSync(path.join(nonGitDir, "hello.txt"), "hi\n");

    // 3. Symlink directory (must be rejected as missing, never probed)
    const symlinkDir = path.join(tmpBase, "symlink-repo");
    fs.symlinkSync(gitRepo, symlinkDir);

    const scanner = createTheaterMetricsScanner();
    try {
      const metrics = await scanner.scanTargets([
        { theaterId: "t-git", rootPath: gitRepo },
        { theaterId: "t-git-shared", rootPath: gitRepo },
        { theaterId: "t-nongit", rootPath: nonGitDir },
        { theaterId: "t-symlink", rootPath: symlinkDir },
      ]);

      expect(metrics["t-git"]?.status).toBe("available");
      expect(metrics["t-git"]?.git).toMatchObject({
        state: "git",
        branch: "feat/pulse-test",
        detached: false,
        dirtyCount: 2,
        worktreeCount: 1,
        lastCommitSubject: "feat: initial radar commit",
      });
      expect(typeof metrics["t-git"]?.git?.lastCommitAt).toBe("number");
      expect(metrics["t-git-shared"]?.git).toEqual(metrics["t-git"]?.git);

      expect(metrics["t-nongit"]?.status).toBe("available");
      expect(metrics["t-nongit"]?.git).toEqual({
        state: "not_git",
        branch: null,
        detached: false,
        dirtyCount: 0,
        worktreeCount: 0,
        lastCommitSubject: null,
        lastCommitAt: null,
      });

      expect(metrics["t-symlink"]?.status).toBe("missing");
      expect(metrics["t-symlink"]?.git).toBeUndefined();

      // Security invariant: serialized response must never contain raw filesystem paths
      const serialized = JSON.stringify(metrics);
      expect(serialized).not.toContain(tmpBase);
      expect(serialized).not.toContain("alpha-repo");
      expect(serialized).not.toContain("alpha-wt-linked");
      expect(serialized).not.toContain("plain-folder");
    } finally {
      scanner.dispose();
    }
  });
});
