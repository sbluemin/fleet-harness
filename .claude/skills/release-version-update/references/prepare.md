# Release synchronization and local verification

### Phase 0 — Environment and doctrine

1. Confirm the current path, `git --version`, `gh auth status`, and `gh repo view --json nameWithOwner` for the acting account and `sbluemin/fleet-harness`. Check OS/shell only when command selection depends on them.
2. Read applicable `AGENTS.md` instructions not already loaded. Run every command below from the verified `<canary-path>`, setting the absolute cwd again for independent calls.

### Phase 1 — Operate on canary, not a topic branch

1. `git worktree list --porcelain` and `git branch --show-current`.
2. Command context must be the checkout whose branch is `canary` (usually the main checkout). If the current worktree is a topic branch, switch every subsequent git command to the canary checkout with `git -C <canary-path>` — do **not** push the topic branch to `main`.
3. `git -C <canary-path> status --short --branch` must be clean. Stop if it is dirty. Do not stash, auto-commit unrelated files, or `git checkout --` to make it clean.

### Phase 2 — Fetch and synchronization

1. `git fetch origin canary main --tags --prune`. Record `REQUESTED_CANARY_HEAD` from the request evidence, or from `origin/canary` at the first observation if the request did not specify it (record that observation time). Keep this SHA across later fetches and synchronization; it is the duplicate-request check, not necessarily the SHA to release.
2. Fast-forward the canary checkout: `git -C <canary-path> merge --ff-only origin/canary`. If that fails, stop — local canary has diverged from `origin/canary`.
3. Read `git rev-list --left-right --count origin/main...origin/canary` as `<main_ahead> <canary_ahead>`.

**Diverged (`<main_ahead> ≥ 1` and `<canary_ahead> ≥ 1`).** `main` is not an ancestor of canary, so `git push origin canary:main` would be rejected. Integrate `origin/main` into canary with a merge, never a rebase (canary is public):

- `git -C <canary-path> merge --no-edit origin/main`.
- On conflict: take `origin/main` for compiler-owned `CHANGELOG.md`, `CHANGELOG.ko.md`, and version fields in `package.json`; keep canary's unique product commits and any still-unreleased `.changelog.d/*.md` fragments that the release commit did not consume. Do not hand-write changelog history.
- Push: `git -C <canary-path> push origin HEAD:canary`.
- Recompute the left-right counts. Stop if still diverged.

**Canary behind main only (`<main_ahead> ≥ 1` and `<canary_ahead> == 0`).** Fast-forward canary onto the release commit:

- `git -C <canary-path> merge --ff-only origin/main`
- `git -C <canary-path> push origin HEAD:canary`

Then continue to Phase 3 — this is synchronization, not a new product release.

### Phase 3 — Decide whether anything ships

Re-fetch once before concluding. Then:

- `git log --oneline --decorate origin/main..origin/canary`
- `git diff --stat origin/main...origin/canary`
- `git diff --name-only origin/main...origin/canary`

**Empty range.** There is nothing new to push. Verify whether the tip is a published release (`git describe --tags --exact-match origin/main`, `gh release view` not draft, the latest Console manifest check from [Publish and sync](publish-and-sync.md) Phase 6). If it is not confirmed, distinguish in-progress, failed and unknown from published. Do **not** invent an empty patch, bump versions, or push `main` to retrigger CI.

**Non-empty range.** Summarize:

- Commits waiting on `main`.
- Pending fragments: `.changelog.d/*.md` except `AGENTS.md`, legacy `CLAUDE.md`, `.gitkeep`.
- Commits since the last `chore(release):` that added no fragment (informational; CI compiles with `--allow-empty` and does not block).
- Expected CI bump: run the same grep Stable Release uses. `git log --format=%B origin/main..origin/canary` matching `^[[:space:]]*feat(\([^)]+\))?!?:` is `minor`; otherwise `patch`. That includes `feat!:` / `feat(scope)!:` and a `feat:` line in a commit body, not only a conventional subject. Record the inference. Do not write it into the tree. If the user demanded a version that would disagree with that result, stop and ask.

**Release-trigger gate.** Run `node scripts/release-tip-guard.mjs origin/main origin/canary`. Exit `0` / printed `ignorable:` means every path is in Stable Release `paths-ignore` (docs, `.fleet`, `.github`, `.claude`, `**.md`, except release-input prefixes). Pushing `main` then **does not start** Stable Release. Stop and report those paths. Do not add a dummy product file to force a version. Exit `1` / `release-affecting:` is the expected case for a real release — continue.

### Phase 4 — Full local verify and exact-SHA CI evidence

From `<canary-path>`, after synchronization, set `CANDIDATE_SHA` to the full `HEAD` SHA. The release is still gated by the existing Scripts Tests, Core Boundary, Canary Screen, and Workspace Verify, and the separately required operator-local checks.

```sh
node scripts/release-candidate.mjs assess "$REQUESTED_CANARY_HEAD" "$CANDIDATE_SHA"
```

- `verified`: the newest applicable canary CI runs and same-checkout local receipt passed for this SHA. Record it as `VERIFIED_CANARY_HEAD`; do not repeat the local commands.
- `already-in-main`: do not push `main`. Check the matching Stable Release run and publication evidence read-only in Phase 6; a successful hash/ancestry check is not a publication result.
- `canary-changed`, `refs-changed`, `not-fast-forward`: stop this attempt. Return to Phase 2 and assess the synchronized exact SHA; repeat app preflight for a changed SHA. Do not fall back to the old candidate.
- `not-verified`: do not promote. Wait for running CI; investigate failure or missing evidence, then use the existing CI retry/same-ref validation path if authorized and check the SHA again. A failed or pending newer run is not hidden by an older green run. For missing, invalid, or mismatched local evidence, run the local preparation below and reassess. A `busy` local receipt is not usable: wait for preparation to finish.

**Preparation ahead of a request:** `Release Candidate Evidence` collects the four existing CI runs as they complete on `canary`. Its result is CI only, not a publication or a local receipt. In the clean *operator's* `canary` checkout at the current upstream canary SHA, the operator can run the same local preparation before a request. Preparation does not publish or authorize a release. Use the operator checkout's existing installed dependencies, not another checkout's or a CI receipt:

```sh
node scripts/release-candidate.mjs prepare "$CANDIDATE_SHA"
```

This runs `pnpm build`, `pnpm typecheck`, `pnpm test`, and `node scripts/compile-changelog-fragments.mjs --check --allow-empty`. It replaces the local Git-metadata receipt only after all four succeed and the clean checkout, environment fingerprint, and upstream canary still match. Do not copy receipts between checkouts or hosts. No time-based TTL: an advanced canary, a mismatched environment, or absent/failed checks invalidate reuse. If interrupted and a lock remains, confirm verification has stopped before removing its lock **and** receipt in that checkout's Git metadata, then rerun all four.

Root `pnpm build` already excludes `@dotobokuri/fleet-desktop`; do not add a desktop package unless the user asked. `workspace-verify.yml` is install + typecheck + test (postinstall builds); the explicit `pnpm build` is the release operator gate. The fragment `--check` is the local gate Stable Release does not run until it compiles notes on `main`; `--allow-empty` matches that compiler flag so a no-fragment range still proceeds.

**On failure during an authorized release:** fix on `canary` immediately — do not wait for a separate authorization. Keep the fix in the failing product; no opportunistic refactors. Commit in English Conventional Commits via HEREDOC (no `--amend`, no `--no-verify`). Push `git -C <canary-path> push origin HEAD:canary`. Re-run all four local commands for the new SHA through `prepare`. Repeat until green. Do not push `main` on a red tree. When preparing without a release request, report the failure without starting a release or publishing anything.
