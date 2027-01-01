# Commit and open the PR

## Decide what belongs

Check `git status --short --branch` in the topic worktree. Stage the intended paths with `git add -- <paths>` and read `git diff --cached`. Local credentials, generated output and unrelated edits can slip in with a blanket add. Fix hook failures at their source. Use English Conventional Commits for commits and PR titles.

For changes to the published Console dependencies, pair the package checks with `pnpm --filter @fleet-console/core exec vitest run tests/published-manifest.test.ts` before pushing. The Console build checks the real manifest. The Core test passes a separate fixture to `scripts/pack-fleet-console-manifest.mjs`, so adding an external such as `undici` to `EXTERNAL_DEP_NAMES` can leave both the fixture input and expected dependencies stale.

For user-facing changes, including fixes, check `.changelog.d/AGENTS.md` and pending fragments. Compare the change with the last public release.

- For additions, removals, behavior changes and noticeable fixes, get the filename with `node scripts/compile-changelog-fragments.mjs --name-for-branch` and commit the fragment with the change. For a problem users could encounter in a public release, describe the symptom in one short `Fixed` entry. Combine overlapping notes for the same runtime and release.
- A correction to an unreleased feature needs no new fragment. Amend its pending note if needed, or remove its branch fragment if the feature is withdrawn. For either edit, apply `changelog-amend` and add one `Changelog-Amend: <file-name>.md` or `Changelog-Remove: <file-name>.md` line per affected file to the PR body.
- Validate fragments with `node scripts/compile-changelog-fragments.mjs --check`. For `HEAD:<topic>` with a different destination name, pass that PR branch to both `--name-for-branch <topic>` and `--check <topic>`, and use it in `branch:`. Documentation and internal-only changes need neither a fragment nor a declaration.

## Publish the actual diff

Before the first push, the [path lookup](../../git-worktree/references/create.md#before-the-first-edit) also covers the committed diff. Replace its first line with `git diff --name-only -z --no-renames origin/canary...HEAD |` to include both sides of moves. Apply the root `AGENTS.md` test admission policy to new tests. In [#3359](https://github.com/sbluemin/fleet-harness/pull/3359#discussion_r4937231724), trimming 12 tests to two storage-integrity cases after review cost another commit and CI run.

For `runtime/` changes, try `pnpm check:boundaries` (about 10 seconds on macOS) before running full PR Impact. It catches conditional hooks, missing `windowsHide: true`, direct `fetch()` calls, undefined CSS variables and violations of the font-size and border-radius rules.

For The World's naval base GLBs, use `const { scene } = await loadNavalModel(url)` from `runtime/fleet-screen/features/the-world/client/engine/regions/naval-base/load-model.ts`. For CSS, use existing theme tokens such as `var(--t-md)` and `var(--radius-md)`.

Separate CI runs caught an unclassified subscriber store in `local-date.ts` and a Core dispatch path missing from the API catalog. To run PR Impact locally, use the committed change in a clean worktree based on the fetched canary.

```sh
base=$(git rev-parse origin/canary) && git merge-base --is-ancestor "$base" HEAD &&
  scope=$(node scripts/verify-pr-impact.mjs plan "$base") &&
  node scripts/verify-pr-impact.mjs run "$scope"
```

The planner compares commits and can select the full workspace. A skills-only `docs` verdict leaves skill validation to Scripts Tests. If canary has diverged, the ancestry check stops this example because CI tests the combined revision.

A new worktree may still track `origin/canary`. Use `git push -u origin HEAD:<topic>` and compare the remote tip. Create with `gh pr create --repo sbluemin/fleet-harness --base canary --head <topic> --title <title> --body-file <file>` (add `--draft` for a draft). Keep the title within 70 characters. Derive Summary and Test Plan from the final diff, not the initial plan.

After a follow-up push, reconcile the PR body with the new head. Title and body edits alone do not rerun `PR Impact / Verify`.

For instructions, fetch canary and inspect `git diff --word-diff origin/canary...HEAD` alongside the surrounding rules. A surviving paragraph under a narrower heading can silently lose callers. Check links into moved sections too. Note the compared revisions, intentional changes and where the important cases are covered.

A bot mention can start a review even in a code example. Describe the review in prose without activation syntax.
