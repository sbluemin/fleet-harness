# Codex review routing and waiting

### Phase 3 — Choose a review route

0. Confirm the PR number, repository, branch, and pushed head. Check that the current branch is the PR head and the worktree has no unrelated changes before editing or pushing fixes. When a changelog fragment was warranted, confirm the selected fragment and any required label and body declarations are on the PR. Freeze the [Product Context Record](judgment.md#product-context-record) before the first review fix.
1. Choose the route from the actual PR diff and evidence:

| Condition | Action |
|---|---|
| Documentation-only | Record `REVIEW_BYPASS_REASON=docs_only` and the changed paths. Do not trigger or wait for a review. Prose and examples in documentation count as documentation; executable scripts bundled with a skill are code, regardless of filename or path. A mixed diff containing code or executable configuration is not documentation-only. |
| Completed Objective verification under the [measured-verification route](#measured-verification-route) | Apply that route without a new request, waiting period, or confirmation. |
| Everything else | Observe at most one automatic PR review. Never post an activation or re-review request, including after fixes, a new head, or a resume. |

Read existing review state before proceeding and again at final audit on every route. GitHub may run review automation on PR open regardless of the route. Classify and adjudicate findings already present, but do not wait for new ones on a skip route or after the single pass. A skip is not Codex approval and does not waive any [merge gate](merge-and-cleanup.md#phase-6--auto-merge).

## Measured-verification route

- Read the evidence, not just a completion label or another agent's assurance. It must identify the checked revision, the affected acceptance criteria, the actual execution/measurement and its raw sources, and results. UI changes require the applicable real-app verification; test/build success, a mock, or static document checks alone are not measured verification. For instruction changes, use the actual representative task evaluation required by `docs/instruction-maintenance.md`; a document dry-run or free request fixture is not model-behavior evidence. Missing, failed, or stale evidence by itself does not qualify. If the head changed, verify that the evidence still covers its affected behavior and re-run affected verification when it does not.
- Record `REVIEW_BYPASS_REASON=measured_verification`, the current head, and criterion-to-evidence mapping in the PR Test Plan or a PR comment. Skip the activation window and review poll; use Phase 4 for findings already present, otherwise go to Phase 6. Re-evaluate coverage after a fix or rebase. Do not use this route as an exception to the review-fix re-check.

## Observe the single automatic pass

Read PR reviews, inline comments, top-level comments and PR-body reactions. Count signals only from `chatgpt-codex-connector[bot]` (shown without `[bot]` by some APIs). The summary carries `codex-pull-request-review-summary`; a setup/environment notice is not a review signal. For a fresh PR with no automatic start signal, allow one bounded activation window, default 60 seconds from PR opening; do not restart the clock on resume or after a push. At the end of that window, refresh those surfaces once. With no start or completion signal, record `REVIEW_BYPASS_REASON=codex_activation_timeout` and proceed through the normal merge gates. Never treat no signal, an API error, or a timeout as approval.

If the automatic pass is already running, use one harness-tracked background poll while other checks run, default ~30 seconds between reads and ~40 minutes total from the first observed start. On resumption read current state first, preserving the original deadline rather than starting a new window. Freeze the first observation of the bot's review count, new top-level comment IDs, summary `updated_at` (the bot edits it in place), and the pushed head timestamp. A changed review count, fresh bot reaction, new comment, or summary edit wakes the session to classify the full state. Count only bot-authored signals; a stale reaction or re-anchored inline comment is not a new pass. Check each `gh` read's exit status before interpreting emptiness. On read failures, diagnose with read-only requests; do not use a failed read as a clean review. If the harness cannot wake the session on poll completion, use one cron fallback under the same deadline and remove it at Phase 6.

<a id="classify-what-codex-actually-reviewed"></a>Classify what Codex actually reviewed:

| Signal | Meaning and action |
|---|---|
| Summary shows `Completed` and a reviewed SHA, or the bot submitted a review tied to a commit | Record the reviewed SHA and findings. Only a matching SHA covers the current head; use a review object's `commit_id`, not a re-anchored inline comment. |
| Fresh bot PR-body `+1` newer than the pushed head | A completion signal, not proof of product correctness or of the reviewed SHA. Verify coverage from the summary or review object; otherwise report it as unconfirmed. |
| An `eyes` reaction or running summary for the automatic pass | Started, not approved; observe only until the existing deadline. Do not let a stale reaction on an earlier head restart the timer. |
| A usage-limit notice without a completed run | A limit is not coverage or approval. If the original automatic pass is separately shown running, observe only until its existing deadline. Otherwise record `REVIEW_BYPASS_REASON=codex_usage_limit`. An earlier completed run still stands for its own SHA. Verify the unreviewed delta locally (the whole PR diff if no reviewed SHA) before Phase 6. |
| Bounded automatic wait ends with no completion | Record `REVIEW_BYPASS_REASON=codex_review_timeout` if it started, or `codex_activation_timeout` if it never started. Record any reviewed coverage and pending/unverified evidence accurately; continue through normal merge gates, not as approved. |

Use [Judgment](judgment.md) for findings and stop waiting once the first pass is accounted for. Apply only reproduced, in-scope FIX items. After any fix, go to the review-fix re-check and final audit, not back to the review wait. A late finding already present at final audit still gets a disposition; it does not open another waiting window.
