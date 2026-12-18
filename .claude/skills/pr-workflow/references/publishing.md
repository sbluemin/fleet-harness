# Commit and open the PR

## Decide what belongs

Check `git status --short --branch` in the topic worktree. Stage the intended paths with `git add -- <paths>` and read `git diff --cached`. Local credentials, generated output and unrelated edits can slip in with a blanket add. Fix hook failures at their source. Use English Conventional Commits for commits and PR titles.

For changes to the published Console dependencies, pair the package checks with `pnpm --filter @fleet-console/core exec vitest run tests/published-manifest.test.ts` before pushing. The Console build checks the real manifest. The Core test passes a separate fixture to `scripts/pack-fleet-console-manifest.mjs`, so adding an external such as `undici` to `EXTERNAL_DEP_NAMES` can leave both the fixture input and expected dependencies stale.

For a feature-level product change check `.changelog.d/AGENTS.md`, pending fragments and the released behavior:

- New behavior: get the filename with `node scripts/compile-changelog-fragments.mjs --name-for-branch` and commit the fragment with the change.
- Changing or withdrawing an unreleased feature: amend or remove its existing fragment instead. Apply `changelog-amend` and add one `Changelog-Amend: <file-name>.md` or `Changelog-Remove: <file-name>.md` line per affected file to the PR body.
- Validate fragments with `node scripts/compile-changelog-fragments.mjs --check`. Documentation and internal-only changes need neither a fragment nor a declaration.

## Publish the actual diff

A new worktree may still track `origin/canary`. Use `git push -u origin HEAD:<topic>` and compare the remote tip. Create with `gh pr create --repo sbluemin/fleet-harness --base canary --head <topic> --title <title> --body-file <file>` (add `--draft` for a draft). Keep the title within 70 characters. Derive Summary and Test Plan from the final diff, not the initial plan.

For instructions, fetch canary and inspect `git diff --word-diff origin/canary...HEAD` alongside the surrounding rules. A surviving paragraph under a narrower heading can silently lose callers. Check links into moved sections too. Note the compared revisions, intentional changes and where the important cases are covered.

A bot mention can start a review even in a code example. Describe the review in prose without activation syntax.
