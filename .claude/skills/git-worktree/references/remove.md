# Remove a Worktree

## Before removal

1. Identify `<path>`, `<parent-repo-root>`, and `<branch>` using the active target's `git rev-parse --show-toplevel`, `git worktree list --porcelain`, and `git branch --show-current`. Use absolute paths.
2. **Before any removal command**, stop for the main checkout or a `main`/`master`/`canary` checkout. If `HEAD` is detached or the worktree-specific Git directory contains `fleet-baseline`, use only the removal section of [Baseline](baseline.md), then stop this branch flow. An empty branch without a confirmed detached `HEAD` is an error; report and stop. Never treat a missing baseline record as permission to remove an unowned detached checkout.
3. Inspect `git -C <path> status --short --branch`, upstream counts with `git -C <path> rev-list --left-right --count '@{upstream}...HEAD'` when available, and merge state. For post-merge cleanup, verify integration against the [intended target](#local-branch-deletion). Disclose dirty/untracked files and unpushed/unmerged commits. Never clean another session's resources.
   This skill decides who removes a checkout. The session that created a detached baseline removes it under [Baseline](baseline.md)'s gates, which require that session's own creation evidence; another session, including an Objective's Commander, cannot pass them. The session that merges an ordinary branch removes its worktree and branch after the merge. In an Objective, the Commander's pre-hand-off cleanup removes any that remain: the ordinary branch worktrees and branches members created for that Objective, shown by their report or the objective record, plus verified isolated processes launched from them, once no session still uses them; step 4 still governs authorization. The console-e2e wrapper refuses a run directory owned by another session, so the session that started the run ends its own runtime, and the Objective's Commander reclaims the directory through the recorded [Run lifetime](../../console-e2e/references/setup.md#run-lifetime-and-reclamation) entry. When no session can stop it, the Objective's Commander reports completion as blocked; that entry records lifetime and grants no stop authority. It does not replace or duplicate the worktree gates here: a worktree is still removed only by this flow, after its own inspection. Before removing an Objective member's worktree, whether after its merge or in that pre-hand-off cleanup, copy into `evidence_dir` as text and seal only the member drafts a retrospective or handoff will cite and no merge, pull request, or other record keeps, and have the Commander attach them to a mission result; do not seal every draft.
   Resources of other sessions or objectives, or of uncertain ownership, stay protected.
4. Apply the user's current-worktree removal request or authorized post-merge cleanup scope. Default `<force>=yes` permits force cleanup after disclosing inspected local state. Explicit `<force>=no` prohibits force commands. A general task request or reading this file does not authorize deletion.

## Execution

Leave the worktree first, and stop only this session's own processes, such as a leftover background or timed-out `rg`, whose cwd is under `<path>`: `lsof -a -u "$(id -u)" -d cwd -Fpcn` lists every process of this user, so keep only entries whose `n` line is `<path>` or below it, and leave another session's process running. Stop the target's fsmonitor daemon after its last inspection, because any later Git command in `<path>` restarts it. `not running` and `not supported on this platform` (Git without a built-in daemon, such as on Linux) are a pass.

```bash
cd <parent-repo-root>
git -C <path> fsmonitor--daemon stop
git worktree remove <path>
```

Use `git worktree remove --force <path>` only when ordinary removal is blocked by dirty/untracked artifacts and force is authorized. Do not bypass locks or ownership failures with additional force. If removal fails, do not proceed to branch deletion.

### Local branch deletion

For post-merge cleanup, identify the intended target from the task or merge record, not from the upstream or whichever checkout is open. During inspection, compare the exact work tip with the verified target ref in the same repository:

```bash
git -C <parent-repo-root> merge-base --is-ancestor refs/heads/<branch> <target-ref>
```

Exit `0` confirms ancestry; `1` means the tip is not an ancestor; other errors leave the state unverified. If the target is unknown or integration cannot be verified, preserve the branch. A separate `merge --squash` followed by a commit can integrate the work without making the work tip an ancestor. Verify that the exact work was squash-merged into the intended target (for example, match the local tip to the merged PR's head and verify its base and merge commit). An equal tree or a single `-d` rejection is not proof of integration or authorization to force-delete.

`git branch -d` checks the branch's upstream if it resolves, otherwise the current `HEAD`. A successful `-d` can therefore mean the tip was merged only into a different upstream. After proving ancestry to the intended target, if there is no usable upstream, use an existing checkout in this repository whose `HEAD` matches the verified target, not the main checkout by default. If no such checkout is available, preserve the branch rather than switching another session's checkout. After the worktree removal succeeded, recheck the branch tip and protected names before deleting:

```bash
git -C <delete-from-path> branch -d -- <branch>
```

Use an absolute `<delete-from-path>` in the same repository. If `-d` rejects the branch as unmerged, check what it compared before considering force; do not change the upstream to make deletion succeed. A verified squash or a different upstream may explain the refusal. Use `git -C <delete-from-path> branch -D -- <branch>` only within step 4's force authority: for post-merge cleanup, integration must be independently verified; otherwise the removal request must cover discarding the disclosed unmerged work. If in doubt, preserve the branch and report why. Never delete a protected branch.

### Repository and remote verification

Removal already deletes this worktree's registration. Never run repository-wide pruning (`git worktree prune`, `git remote prune`, `git fetch --prune`): it also deletes other sessions' registrations and tracking refs.

Delete the remote only for explicit `<delete-remote>=yes`, using `git push origin --delete <branch>`; success also removes `refs/remotes/origin/<branch>`. Otherwise preserve it. When `git ls-remote --exit-code origin refs/heads/<branch>` exits 2 (the remote branch is already gone, for example deleted on merge), delete only this branch's tracking ref with `git update-ref -d refs/remotes/origin/<branch>`; otherwise preserve the tracking ref. Verify actual results through `git worktree list --porcelain` and branch lookup.

## Report

Include removed path/branch, prior local changes/unpublished commits, force usage, safe/forced deletion or preservation reason, and remote and tracking-ref outcome. Disclose failed steps and remaining resources.
