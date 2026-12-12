---
name: git-worktree
description: Create or clean up a Fleet topic worktree, or compare a specific revision in a detached baseline. Use rebase-on-canary to refresh an existing topic.
---

# Git Worktree

A green build in the wrong checkout tells you nothing about your edit. Use `git worktree list --porcelain` to locate the main checkout (first entry) and existing paths. Pick a new, short directory under its `.fleet/worktrees/`, using a task name with slashes replaced by hyphens. Check the physical parent: a symlink or junction can redirect an apparently new path into another tree. Pick another name on a collision.

- **Editing**, even a temporary measurement marker: [create a topic](references/create.md) from `origin/canary`.
- **Comparing or bisecting**: [detach at the chosen commit](references/baseline.md#create). Reading the current source needs no extra checkout.
- **Cleaning up**: [topic and branch](references/remove.md) or [detached comparison](references/baseline.md#remove). Leave the main checkout and shared `canary`, `main` and `master` branches intact.
- **Windows**: check [path lengths and junctions](references/windows.md) before creation or status scans.

## Objective handoff inventory

Temporary review branches and baselines can outlive a PR or have no PR. Note their repository, path or branch and starting SHA as you go. At the end compare those notes with `git worktree list --porcelain` and local refs, clean up finished scratch work and say what remains and why. A familiar prefix can also belong to a concurrent task.

For a quiet inspection use `git --no-optional-locks -C <path> status`. This skips the [optional index refresh write](https://git-scm.com/docs/git-status#_background_refresh), not every possible filesystem change.
