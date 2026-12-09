---
name: pr-workflow
description: Deliver a fleet-harness change through commit, PR publication, Codex review adjudication, and merge, or resume an existing PR review loop. Do not start publication for local-only edits or a standalone code review.
---

# PR Workflow

Deliver an authorized change as a PR on `sbluemin/fleet-harness`. Start new changes at commit/publication, open PRs at review, and review-complete PRs at final audit. Do not repeat completed phases ceremonially.

## Scope and authority

Run for the standing PR-to-`canary` delivery authorization in the root `AGENTS.md`, or when the user requests this lifecycle or explicitly authorizes publication/merge. Do not ask again between ordinary steps in that authorized lifecycle: in-scope feature and bug-fix PRs merge once the applicable merge gates pass, without separate user sign-off. Honor local-only requests, explicit holds or stops, and narrower delivery scopes. Automatic skill loading alone grants no authority.

Defaults: base `canary`, merge `squash`, `auto_merge=true`. The base is always `canary`: the PR Target Guard workflow closes every pull request aimed elsewhere, and a request to target `main`/`master` belongs to `release-version-update`, not a PR. Reject head=base. With `auto_merge=false`, stop at review completion and preserve branch/worktree. Read [Inputs](references/inputs.md) when options need resolving.

## Phase-specific loading

| Current task | Read before starting |
|---|---|
| New commit, push, PR creation, changelog classification | [Publishing](references/publishing.md) |
| Review start/resume, feedback application, final audit | [Judgment](references/judgment.md) |
| Review-route selection, Codex activation and signal wait | [Review wait](references/review-wait.md) |
| Final audit, base integration, required PR checks, merge, cleanup | [Merge and cleanup](references/merge-and-cleanup.md) |

## Core contracts

- Confirm head worktree/branch/PR identity and stage only relevant files. Use English Conventional Commits without amend or hook bypass, including commits an Objective's Commander or member makes directly. Run checks for affected workspaces and disclose unavailable/unrun scripts; diagnose a GitHub API failure or limit only with read requests (GET, `gh api rate_limit`), never a comment or other write.
- Do not put a Codex activation mention in a PR body, comment, or verification note, even inside backticks or code blocks. Paraphrase instead: “No additional Codex review was requested.” The workflow never manually activates or re-requests Codex.
- Write changelogs only for feature-level product changes. `.changelog.d/AGENTS.md` owns the authoring contract. A new branch fragment and amendment of an existing unreleased fragment are mutually exclusive. Do not add unnecessary fragments or no-changelog declarations for docs/prompts.
- Before creating a PR that deletes, rewrites, or adds beside existing text in `AGENTS.md`, `docs/**`, or `.claude/skills/**`, fetch and read the affected fragments in `git diff --word-diff origin/canary...HEAD`. In the PR Test Plan, record the compared base/head and where each requirement still stands. Look for detached referents, lost conditions/examples, and preserved instructions left bound to an obsolete trigger; restore or justify losses. At the final audit, reuse those verdicts and re-read only fragments whose diff or relevant surrounding instructions changed.
- Before the first review fix, freeze the **Product Context Record** and pushed `REVIEW_BASE_HEAD`: request, acceptance criteria, exclusions, trade-offs, supported behavior, decision evidence. If these cannot be reconstructed on resume, stop edits/merge.
- Review is a hypothesis, not authority. **FIX** requires a reproduced supported path, original scope alignment, preserved supported functionality, and proportional value. Do not make unreproduced defensive fixes. Post evidence-backed **DECLINE / DEFER** dispositions too; ask only when product intent is genuinely unresolved.
- Audit the review-fix delta against frozen context as part of the [review-fix re-check](references/merge-and-cleanup.md#review-fix-re-check-gate). Reuse that result at final audit for the same content. Revert only review-induced drift while preserving later user-directed changes.

## Check results and handoff

- For checks already in scope, apply this from the first report, not just after review fixes. Before reporting a pass, match the checked revision (and any working-tree changes) to the actual check's terminal result and exit code, where reported. Preserve the check's status before piping or summarizing output; a launcher, filter, or log collector exiting zero is not the check succeeding. Review the complete original output in a task-owned evidence location, not a truncated preview. Reconcile the expected scope with what actually completed (for example, packages or jobs) and account for diagnostics from that run, including zero if none. Put only non-sensitive evidence of the verdict, scope, and terminal status in the PR or objective board; do not require publishing raw output there.
- Report a live check as running, a confirmed unsuccessful result as failed, and an interrupted or partial run as incomplete. If the result or evidence is missing, say what is pending or unverified; none of these states is a pass. A corrected run can pass on its own revision and evidence without changing the earlier result.
- When a check crosses turns, keep the checked revision, scope, and run ID or owned evidence location so the result can be retrieved. Use a supported completion notification or name who will collect the final result; if neither is available, explicitly leave it pending. On resumption, read the actual result before reporting it. A separate watcher or a long wait in the same turn is not required for every check.

## Waiting and termination

Use [Review wait](references/review-wait.md) to select a route. Documentation-only changes and Objectives with [completed measured verification](references/review-wait.md#measured-verification-route) skip triggering and waiting for Codex. Treat executable scripts bundled with skills as code. Otherwise observe at most one automatic pass per PR. Adjudicate review findings already present, but never start an additional pass or wait for a clean response to fixes.

When a review or CI wait is needed, use a signal-driven background task. Report progress before launching the wait and read its output before ending a turn that launched it: a wait that ends during the same turn may not start another turn. Disclose timeouts, omissions, and failures.

## Merge and delivery

Record `FINAL_AUDIT_BASE` and re-check mergeability immediately before merging. Rebase only for a confirmed merge conflict, using `rebase-on-canary` and an authorized **head-only** `--force-with-lease`; repeat validation, audit and remote checks afterward.

Merge also requires the re-check evidence when the gate in [Merge and cleanup](references/merge-and-cleanup.md) applies. Inside an objective, the Commander performs that gate's (b) and the Commodore evaluates the result; never enlist or assign members to review or re-check. Merge only through `gh pr merge`. Never use `--admin`, protected-branch direct pushes, or required-check bypasses. Keep change-specific verification and require every required PR check to succeed for the proposed head. Full `canary` CI and release gates still run under their own rules; rely on the shared canary failure notification rather than starting a separate post-merge watcher. Confirm actual `MERGED` state before cleaning the owned head worktree through `git-worktree`. Preserve draft/blocked/unmerged work.

Report PR URL/head/base, frozen SHAs/final audit, FIX/DECLINE/DEFER, commits/push targets, validation, review termination basis, merge SHA or unmerged reason, stopped waits, and cleanup. The host owns title/body/changelog/final-report synthesis.
