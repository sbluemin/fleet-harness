---
name: pr-workflow
description: Deliver a fleet-harness change through commit, PR publication, Codex review adjudication, and merge, or resume an existing PR review loop. Do not start publication for local-only edits or a standalone code review.
---

# PR Workflow

Deliver an authorized change as a PR on `sbluemin/fleet-harness`. Start new changes at commit/publication, open PRs at review, and review-complete PRs at final audit. Do not repeat completed phases ceremonially.

## Scope and authority

Run for the standing PR-to-`canary` delivery authorization in the root `AGENTS.md`, or when the user requests this lifecycle or explicitly authorizes publication/merge. The standing authorization is sufficient; do not request a new publication/merge decision per Objective. Honor local-only requests, explicit stops, and narrower delivery scopes. Automatic skill loading alone grants no authority. Do not ask again between ordinary steps within an authorized full lifecycle.

Defaults: base `canary`, merge `squash`, `auto_merge=true`. The base is always `canary`: the PR Target Guard workflow closes every pull request aimed elsewhere, and a request to target `main`/`master` belongs to `release-version-update`, not a PR. Reject head=base. With `auto_merge=false`, stop at review completion and preserve branch/worktree. Read [Inputs](references/inputs.md) when options need resolving.

## Phase-specific loading

| Current task | Read before starting |
|---|---|
| New commit, push, PR creation, changelog classification | [Publishing](references/publishing.md) |
| Review start/resume, feedback application, final audit | [Judgment](references/judgment.md) |
| Review-route selection, Codex activation and signal wait | [Review wait](references/review-wait.md) |
| Final audit, canary-only CI pre-check, base integration, merge, post-merge `canary` CI, cleanup | [Merge and cleanup](references/merge-and-cleanup.md) |

## Core contracts

- Confirm head worktree/branch/PR identity and stage only relevant files. Use English Conventional Commits without amend or hook bypass, including commits an Objective's Commander or member makes directly. Run checks for affected workspaces and disclose unavailable/unrun scripts; diagnose a GitHub API failure or limit only with read requests (GET, `gh api rate_limit`), never a comment or other write.
- When a PR body, comment, or verification note is not requesting a review, omit the literal Codex mention, even inside backticks or code blocks. Paraphrase instead: “No additional Codex review was requested.” This wording rule does not change who may request a review or how review signals are classified.
- Write changelogs only for feature-level product changes. `.changelog.d/AGENTS.md` owns the authoring contract. A new branch fragment and amendment of an existing unreleased fragment are mutually exclusive. Do not add unnecessary fragments or no-changelog declarations for docs/prompts.
- When the diff deletes, rewrites, or adds beside existing text in any `AGENTS.md`, `docs/**`, or `.claude/skills/**`, read each such fragment in `git diff --word-diff origin/canary...HEAD` after a fetch, before creating the PR and again at the final audit. For each, name where its meaning still stands and check for losses no link or skill validator detects: a referent such as "that skill" separated from the sentence or bullet that named it; an enumerated condition, example, or clause deleted as a duplicate with no surviving copy; an existing step still bound to its old trigger after the change added another path to the same outcome. Record each verdict in the PR Test Plan; restore a fragment with no surviving location or justify its removal there.
- Before the first review fix, freeze the **Product Context Record** and pushed `REVIEW_BASE_HEAD`: request, acceptance criteria, exclusions, trade-offs, supported behavior, decision evidence. If these cannot be reconstructed on resume, stop edits/merge.
- Review is a hypothesis, not authority. **FIX** requires a reproduced supported path, original scope alignment, preserved supported functionality, and proportional value. Do not make unreproduced defensive fixes. Post evidence-backed **DECLINE / DEFER** dispositions too; ask only when product intent is genuinely unresolved.
- After every pass and before merge, audit the cumulative review-fix diff against frozen context. Revert only review-induced drift while preserving later user-directed changes. The reviewer cannot expand product scope.

## Check results and handoff

- For checks already in scope, apply this from the first report, not just after review fixes. Before reporting a pass, match the checked revision (and any working-tree changes) to the actual check's terminal result and exit code, where reported. Preserve the check's status before piping or summarizing output; a launcher, filter, or log collector exiting zero is not the check succeeding. Review the complete original output in a task-owned evidence location, not a truncated preview. Reconcile the expected scope with what actually completed (for example, packages or jobs) and account for diagnostics from that run, including zero if none. Put only non-sensitive evidence of the verdict, scope, and terminal status in the PR or objective board; do not require publishing raw output there.
- Report a live check as running, a confirmed unsuccessful result as failed, and an interrupted or partial run as incomplete. If the result or evidence is missing, say what is pending or unverified; none of these states is a pass. A corrected run can pass on its own revision and evidence without changing the earlier result.
- When a check crosses turns, keep the checked revision, scope, and run ID or owned evidence location so the result can be retrieved. Use a supported completion notification or name who will collect the final result; if neither is available, explicitly leave it pending. On resumption, read the actual result before reporting it. A separate watcher or a long wait in the same turn is not required for every check.

## Waiting and termination

For an Objective with completed measured verification, default to skipping Codex under the [measured-verification route](references/review-wait.md#measured-verification-route), without another human confirmation. Record `REVIEW_BYPASS_REASON=measured_verification` and its evidence; this is not Codex approval or a waiver of the final audit, required checks, or the review-fix re-check gate.

Otherwise, when no activation signal ([Review wait](references/review-wait.md) step 1) exists yet, apply [Codex request authority](references/review-wait.md#codex-request-authority), then explicitly request review when authorized and check for a default 60 seconds. Still no activation signal becomes `codex_activation_timeout` and may proceed through normal merge gates, but is not approval and never bypasses required checks.

Use signal-driven background waiting. Launch a wait (the review poll or a CI watch) as late in its turn as you can, after any progress report such as an objective member's report to its Commander. A wait that ends while its turn is still running is folded into that turn instead of starting a new one, so before ending any turn that launched a wait, read the wait's output file and act on any signal already there. Do not treat stale `+1`, `eyes`, or re-anchored inline comments as fresh approval/feedback. A usage-limit notice means that request is not shown to have produced a review; it does not mean no review ever ran, and it does not approve the head; classify it as [Review wait](references/review-wait.md) describes and record `codex_usage_limit`. End the review loop on a pass with no FIX findings, with a default maximum of 3 passes. Continuing requires a named reproduced defect. Disclose timeouts, omissions, and failures.

## Merge and delivery

Record `FINAL_AUDIT_BASE` and re-check mergeability immediately before merging. Rebase only for a confirmed merge conflict, using `rebase-on-canary` and an authorized **head-only** `--force-with-lease`; repeat validation, audit and remote checks afterward.

Merge also requires the re-check evidence when the gate in [Merge and cleanup](references/merge-and-cleanup.md) applies. Inside an objective, the Commander performs that gate's (b) and the Commodore evaluates the result; never enlist or assign members to review or re-check. Merge only through `gh pr merge`. Never use `--admin`, protected-branch direct pushes, or required-check bypasses. Green PR checks do not cover jobs that run only on a `canary` push: cover them locally before merge, and after merge watch the merge commit's `canary` runs to completion, as [Merge and cleanup](references/merge-and-cleanup.md) describes. Confirm actual `MERGED` state before cleaning the owned head worktree through `git-worktree`. Preserve draft/blocked/unmerged work.

Report PR URL/head/base, frozen SHAs/final audit, FIX/DECLINE/DEFER, commits/push targets, validation, review termination basis, merge SHA or unmerged reason, stopped waits, and cleanup. The host owns title/body/changelog/final-report synthesis.
