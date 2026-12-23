# Merge what was checked

## Compare the final diff

Fetch `origin/canary` and note its SHA (`FINAL_AUDIT_BASE`). Check `gh pr diff <number> --name-only`, the actual patch, PR description and [latest feedback](review-wait.md#observe-the-single-automatic-pass) against the request. Account for changes after review, not just commits titled “fix”. In an Objective the Commander checks those edits directly. Compare fixes with the pre-fix head and their reproductions. Reuse matching evidence and rerun affected checks for changed behavior.

After a rewrite, `git range-diff <old-base>..<checked-head> <new-base>..<head>` distinguishes unchanged patches from added, changed or dropped work. Use each tip's merge base; inspect merge commits separately because range-diff can omit them.

## A textually clean merge can break a consumer

The base may have removed an export while this topic added a caller in another file. Compare base-side changes since the last tested base/head pair, or from the merge base if the pair is unknown. Include types, configuration and cross-package consumers. For plausible overlap check that consumer on the combined revision in isolation. Unrelated base movement alone doesn't call for rebasing.

- `CONFLICTING` or `DIRTY`: [rebase the topic](../../rebase-on-canary/SKILL.md), integrate both intents and repeat affected checks. For a rewritten published topic, a lease pinned to its previous remote SHA (`--force-with-lease=refs/heads/<topic>:<old-sha>`) protects intervening pushes. Apply it only to that topic, never shared branches. Recheck the pushed result.
- `UNKNOWN`: refresh GitHub's mergeability result. `BEHIND` alone isn't a conflict. `MERGEABLE` with `CLEAN` or `UNSTABLE` still needs the actual required results.

## Land and verify

Inspect `gh pr checks <number> --required` and the head's check results. Canary currently requires only `PR Impact / Verify`. Use live requirements and distinguish an empty set from a failed read. Missing, skipped, failed or pending required jobs aren't successful.

For a cancelled iOS check, set `run` to the Mobile Native Verify run ID from the check link. Inspect both jobs.

```sh
gh api "repos/{owner}/{repo}/actions/runs/$run/jobs" --jq '
  .jobs[] | {name,id,head_sha,run_attempt,status,conclusion,runner_name,steps:(.steps|length),failed:[.steps[] | select(.conclusion=="failure").name]}'
```

`cancelled` with no runner and zero steps means tests never started. If the annotation confirms `not acquired by Runner` on the current head, `gh run rerun --job <id>` retries the iOS job by its returned ID. For a failed step, inspect its log. After a retry, recheck the new iOS attempt on that SHA. Rows can briefly disappear. Count mobile checks as passed only when both iOS and Android show `success`.

Immediately before merge, refresh the base and `gh pr view <number> --json baseRefName,headRefName,headRefOid,mergeable,mergeStateStatus,isDraft`. Compare the pair with the checks above. For a ready PR use `gh pr merge <number> --squash --match-head-commit <checked-sha>` with normal branch protection.

A successful command can mean queued. Confirm `gh pr view <number> --json state,mergedAt,mergeCommit` shows `MERGED`. Canary CI reports separately via shared notifications; silence doesn't establish success. [Release verification](../../release-version-update/SKILL.md) uses its own exact revision.

## After merge

Save evidence not kept in Git, then [remove the finished topic checkout](../../git-worktree/references/remove.md). A PR still open or queued needs its working state. GitHub may already have deleted the remote topic.

Refresh the main checkout only if it is on `canary`, clean including untracked files and has no local commits ahead of freshly fetched `origin/canary`. Use `git -C <main-checkout> merge --ff-only --no-overwrite-ignore origin/canary` so a collision doesn't overwrite ignored files. Report the before/after tips or why it stayed unchanged.
