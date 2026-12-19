# Prepare the exact canary revision

Locate the actual `canary` checkout with `git worktree list --porcelain`. Check `git branch --show-current`, `git status --short --branch` and `gh repo view --json nameWithOwner` there. A topic's HEAD isn't the release candidate. Use a clean operator checkout of `sbluemin/fleet-harness` with its installed dependencies; preserve local changes.

## Synchronize canary

Fetch `git fetch origin canary main --tags`. Keep the originally requested SHA (or first observed upstream canary SHA and time) as `requested` across later fetches. It identifies duplicate requests, not necessarily the eventual candidate.

1. `git merge --ff-only origin/canary`, then compare HEAD with the remote tip. An ahead-only local branch can report “already up to date” while containing extra commits. Resolve that discrepancy before publishing anything.
2. `git rev-list --left-right --count origin/main...origin/canary` gives main-only then canary-only commits. If the first count is zero, skip steps 3–4 and continue to [Does anything ship?](#does-anything-ship). Otherwise start a [topic worktree](../../git-worktree/SKILL.md) from `origin/canary` on `sync/vX.Y.Z-canary`. If main alone advanced, run `git merge --ff-only origin/main` there. If both advanced, use `git merge --no-edit origin/main`. Keep main's generated changelogs and released versions, plus canary's unique work and unconsumed fragments.
3. Push only the sync branch and open a PR targeting `canary`. If the diff drops branch fragments already consumed by the release, verify their entries in both published changelogs, apply `changelog-amend` and include one `Changelog-Remove: <file-name>.md` line per file in the PR body (basename only, never `canary.md`). [#3396](https://github.com/sbluemin/fleet-harness/pull/3396) used `Changelog-Remove: fix-codex-bypass-permissions.md`. [#3397](https://github.com/sbluemin/fleet-harness/pull/3397) declared three files for four entries.
   In [#3484](https://github.com/sbluemin/fleet-harness/pull/3484), the opening Changelog Fragment run lacked the label and stayed red after the labeled run passed. For those removals, pass `--label changelog-amend` to `gh pr create` with the declarations already in the body. Check both runs if GitHub delivers the label separately.
4. Wait for Changelog Fragment and all required checks (`gh pr checks <number> --required`), including `PR Impact / Verify`, to pass on the current PR head. If canary moved, reconcile and recheck instead of forcing. Fast-forward canary to the checked PR head without squashing or rebasing so it retains main's history. Confirm the PR merged, fetch both branches again and fast-forward the operator checkout to `origin/canary`. Verify `git merge-base --is-ancestor origin/main origin/canary` before continuing.

## Does anything ship?

Inspect commits, files and pending fragments in `origin/main..origin/canary`. For an empty range, [check publication](publish-and-sync.md#verify-publication): equality can also mean CI is running or failed. A range of commits can have an empty net diff, which the guard labels `release-affecting: 0` even though that doesn't predict a run. Check the changed paths. For a nonempty diff run `node scripts/release-tip-guard.mjs origin/main origin/canary`. `ignorable:` (0) means no release inputs; leave main alone. `release-affecting:` (1) identifies a candidate, not a guaranteed workflow run. An error is neither result. A dummy commit obscures the real trigger.

Even for a web or Desktop release, check that range for changes under `runtime/fleet-mobile/native/ios/` and `runtime/fleet-mobile/native/android/`. If either changed, report which platforms are affected and whether the changes warrant a separate mobile rollout.

The workflow checks full messages since the latest release tag: `^[[:space:]]*feat(\([^)]+\))?!?:` selects minor, otherwise patch. A body line, `feat!:` or `feat(scope)!:` can count. Note fragmentless commits too; the compiler allows an empty set.

## Candidate evidence

Start in the clean operator `canary` checkout (not a topic) with dependencies installed at the current upstream SHA (`candidate`, full hash). For preparation alone, run just:

```sh
node scripts/release-candidate.mjs prepare "$candidate"
```

This runs `pnpm build`, `pnpm typecheck`, `pnpm test` and `node scripts/compile-changelog-fragments.mjs --check --allow-empty`. The local receipt belongs to this SHA, checkout and environment. A green CI summary can't replace it; a `busy` receipt can mean concurrent preparation or an interrupted process. For a confirmed abandoned lock, clear that checkout's lock and receipt together and rerun all four checks. After a fix or environment change prepare again.

For release, `node scripts/release-candidate.mjs assess "$requested" "$candidate"` combines that receipt with the latest applicable Scripts Tests, Core Boundary, Canary Screen and Workspace Verify runs. `Release Candidate Evidence` summarizes CI only. An older green result can mask a newer failure if read by hand.

- `verified`: use that exact SHA for [app prediction and promotion](publish-and-sync.md).
- `already-in-main`: inspect the matching run and assets, not another push.
- `canary-changed`, `refs-changed`, `not-fast-forward`: refresh and reconcile; reassess the new candidate.
- `not-verified`: distinguish pending CI from a failed check or stale local receipt. Address the failing check and reassess, reusing valid same-SHA work.
