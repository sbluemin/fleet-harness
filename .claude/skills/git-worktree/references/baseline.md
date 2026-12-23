# Detached baseline

## Create

Resolve the requested revision once. A moving ref can otherwise give two different “before” builds. Fetch the intended ref if missing. Use a fresh path as in [Git Worktree](../SKILL.md) and account for [Windows paths](windows.md) first.

For Console comparisons, build each revision in its own checkout. Copying `dist` to `dist-base` preserved the server code in `dist-base/cli.mjs`, but after a rebuild it served the new UI from the same package's `dist/client`. If another task can advance a shared checkout, pin the “after” commit in a second detached worktree too. [Check the served asset](../../console-e2e/references/setup.md#read-the-lock-without-the-token) on each side.

```sh
git rev-parse --verify --end-of-options '<revision>^{commit}'
git -c core.logAllRefUpdates=true worktree add --detach <path> <resolved-sha>
git -C <path> rev-parse HEAD
git -C <path> status --porcelain=v1 --untracked-files=all
```

Note the path and SHA for comparison. A hook can change files without moving HEAD. Check the source after checkout, install and each bisect step. Reading needs no install; build inside this tree with its own `pnpm install --frozen-lockfile` and isolated data. Keep source edits on a topic. Record the pre-existing commits visited during bisect and keep the HEAD reflog enabled (`git -c core.logAllRefUpdates=true …`).

A nested Git repository used as a Theater can bring the main checkout's instructions back into the session. [Isolate the Console](../../console-e2e/references/setup.md#isolate-the-console) and keep the Theater outside the baseline. Check the loaded instruction paths when comparing behavior.

## Remove

A clean `status` can hide a detached commit after a checkout back to the starting SHA. Inspect `git -C <path> reflog show HEAD` back to creation, including visits during bisect. A new commit needs a durable ref before removal. If history is missing or changes are unexplained, keep the tree and locate the work first.

For a finished, unused comparison (not the main checkout), end bisect and check the registration, detached HEAD, starting SHA and status again, including ignored files (`status --short --ignored`). A switched branch, local edits, unknown files or saved data aren't disposable build output. Move needed results outside the tree.

From a surviving checkout, stop the target's fsmonitor if running, then use ordinary `git worktree remove <path>` and verify the path and registration are gone. This deletes no branch. On [Windows](windows.md#detached-linked-baseline), also check the worktree Git directory, even after an error.
