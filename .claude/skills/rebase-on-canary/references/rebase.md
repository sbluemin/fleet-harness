# Rebase against the fetched commit

## Preview

In the target worktree, check `git branch --show-current` and `git status --short`. The `##` line with `--branch` is a header, not a dirty file. Finish local changes separately: the stash stack is shared across worktrees. Record HEAD and the previous base, then `git fetch origin canary` and record `git rev-parse origin/canary` as `<base-sha>` for every comparison below. Substitute the requested remote/base consistently.

By default fast-forward the clean local canary checkout with `git -C <base-path> merge --ff-only <base-sha>` if behind. Skip a missing, busy, dirty, divergent or disabled mirror. It isn't the replay target.

`git merge-base --is-ancestor <base-sha> HEAD` returns 0 for an unchanged topic (go to final counts), 1 for a replay, other codes for errors. Compare `git diff --name-only <fork> <base-sha>` with `git diff --name-only <fork> HEAD`, where `<fork>` is `git merge-base <base-sha> HEAD`. Overlap predicts where to look, not necessarily a textual conflict.

## Replay

Run `git rebase <base-sha>`. Use `git diff --name-only --diff-filter=U` to identify unresolved files. In stop mode show the conflict. Otherwise read both changes: during replay “ours” is the new base plus commits already replayed, “theirs” the commit being applied. A blanket side choice can erase the feature. Regenerate indexes and counts from coherent inputs with their owning tool. For incompatible semantics, identify the unresolved decision instead of skipping the commit.

Stage resolved paths, check the unmerged list is empty and run `GIT_EDITOR=true git rebase --continue` for each resolution.

## Check the result

- Stacked PRs can retain both the newly merged block and its edited twin even without a conflict. Compare `git diff <old-tip> HEAD -- <path>` on touched files against what the base actually added.
- A burst of `has no exported member` or missing-property errors in untouched packages often means stale `node_modules`. Refresh with `pnpm install --frozen-lockfile` and rebuild affected dependencies before checking consumers. Run affected types, tests and builds. Compare failures on [detached baselines](../../git-worktree/references/baseline.md) at the old tip and base; alternate runs for intermittent failures.
- Final counts: check clean status, ancestry, `git log --oneline <base-sha>..HEAD` and `git rev-list --left-right --count <base-sha>...HEAD`. Left should be zero; right should match the remaining topic history.
