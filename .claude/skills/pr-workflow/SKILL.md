---
name: pr-workflow
description: Deliver a fleet-harness change through commit, PR publication, Codex review adjudication, and merge, or resume an existing PR review loop. Do not start publication for local-only edits or a standalone code review.
---

# PR Workflow

Deliver the change on a topic branch to `sbluemin/fleet-harness` through a squash PR into `canary`. Moving `main` is a [release](../release-version-update/SKILL.md), not an ordinary merge. For a local-only change, draft or review-only request, follow that narrower outcome.

For targets other than `canary`, PR Target Guard comments and closes same-repository PRs when its token can write. On read-only fork PRs it fails the check with instructions to target `canary` instead. The guard won't run if there is a merge conflict or the PR merge commit lacks the `pull_request` workflow (for example, when both branches still carry only the old guard).

Start where the work is:

- **New change:** [publish](references/publishing.md) the staged scope. Write release notes for user-facing changes, including noticeable fixes to released behavior. Corrections to unreleased features and internal changes need no new note. For `fleet-screen` edits, try the [quick screen check](references/publishing.md#publish-the-actual-diff) before the first push. Check [defaults and resume inputs](references/inputs.md) when the branch or PR already exists.
- **Open PR:** [read the review signals](references/review-wait.md). Documentation alone and [completed measured Objective verification](references/review-wait.md#measured-verification-route) skip the wait. Otherwise observe one automatic pass. Read existing findings on every route.
- **Feedback:** [test the claim](references/judgment.md) against the original job. A reviewer's suggested policy can undo the requested behavior even if all tests pass.
- **Ready to land:** [check the combined change, merge and clean up](references/merge-and-cleanup.md#compare-the-final-diff). A clean Git merge says nothing about a removed export. Verify required PR checks for this head and use `gh pr merge`, not a direct push to a shared branch.

Report the PR, checked revision, what ran, review findings and coverage, merge result and any remaining work. A skipped review isn't approval and green PR checks aren't a release result.
