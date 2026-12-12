# Clean up a topic after merge

Use `git worktree list --porcelain` and `git -C <path> branch --show-current` to match the path and branch. Keep the main checkout, shared branches (`main`, `master`, `canary`), locked trees and active work intact. For a detached HEAD use [baseline cleanup](baseline.md#remove); on Windows read [junction handling](windows.md) before scanning.

## What can still be lost?

- `git -C <path> status --short --branch --ignored` shows edits, untracked files and ignored directories. Check inside relevant ignored paths: install outputs can sit beside retained drafts, local data or credentials. Save needed evidence elsewhere. A clean status also misses an unfinished rebase or merge; finish that operation first. Compare the local tip with the pushed head and the intended target; an extra commit can land after the PR merged.
- `git branch -d` compares with the upstream or current HEAD, **not necessarily the intended merge target**. It can succeed for a topic pushed only to itself. Fetch the target and check `git merge-base --is-ancestor <tip> <target-ref>` (0 yes, 1 no, other errors inconclusive).
- Squash merges break ancestry. Match the exact local tip to the merged PR's head in the same repository, check its base and locate the merge commit on the target. Matching file trees alone can hide unpublished history. Keep unintegrated work.

## Remove just this checkout

Finish processes launched for this task before leaving the tree. For Console processes see [run lifetime](../../console-e2e/references/setup.md#run-lifetime-and-reclamation). A timed-out search can still hold its cwd: match entries in `lsof -a -u "$(id -u)" -d cwd -Fpcn` to the exact directory or its descendants. Use the target path, not a process name. Stop fsmonitor after the last inspection since another Git command there can restart it. From a surviving checkout:

```sh
git -C <path> fsmonitor--daemon stop
git worktree remove <path>
```

`not running` or `not supported on this platform` is normal for fsmonitor. Once removal succeeds, recheck the topic name and tip, then `git branch -d -- <topic>`. If `-d` objects to a verified squash, `-D` can remove that exact integrated local topic; it also discards unmerged commits, so investigate a changed tip instead. Respect `force=no`.

Leave the remote by default. For requested remote cleanup, compare its current tip and use an explicit lease for that topic. If `git ls-remote --exit-code origin refs/heads/<topic>` returns 2, the branch is already gone; remove only its stale tracking ref (`git update-ref -d refs/remotes/origin/<topic> <expected-old-sha>`). Global pruning affects other sessions. Check the worktree list and refs for leftovers.
