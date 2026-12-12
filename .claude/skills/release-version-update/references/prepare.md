# Prepare the exact canary revision

Locate the actual `canary` checkout with `git worktree list --porcelain`. Check `git branch --show-current`, `git status --short --branch` and `gh repo view --json nameWithOwner` there. A topic's HEAD isn't the release candidate. Use a clean operator checkout of `sbluemin/fleet-harness` with its installed dependencies; preserve local changes.

## Synchronize canary

Fetch `git fetch origin canary main --tags`. Keep the originally requested SHA (or first observed upstream canary SHA and time) as `requested` across later fetches. It identifies duplicate requests, not necessarily the eventual candidate.

1. `git merge --ff-only origin/canary`, then compare HEAD with the remote tip. An ahead-only local branch can report “already up to date” while containing extra commits. Resolve that discrepancy before publishing anything.
2. `git rev-list --left-right --count origin/main...origin/canary` gives main-only then canary-only commits. If main alone advanced, fast-forward canary to it with `git merge --ff-only origin/main`. If both advanced, `git merge --no-edit origin/main` on canary. Keep main's generated changelogs and released versions, plus canary's unique work and unconsumed fragments. Rebasing public canary rewrites other people's history.
3. Push synchronization changes with `git push origin HEAD:canary`, fetch again and check ancestry. If another PR landed, reconcile the new tip rather than forcing the old one.

## Does anything ship?

Inspect commits, files and pending fragments in `origin/main..origin/canary`. For an empty range, [check publication](publish-and-sync.md#verify-publication): equality can also mean CI is running or failed. A range of commits can have an empty net diff, which the guard labels `release-affecting: 0` even though that doesn't predict a run. Check the changed paths. For a nonempty diff run `node scripts/release-tip-guard.mjs origin/main origin/canary`. `ignorable:` (0) means no release inputs; leave main alone. `release-affecting:` (1) identifies a candidate, not a guaranteed workflow run. An error is neither result. A dummy commit obscures the real trigger.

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
