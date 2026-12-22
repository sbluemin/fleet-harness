# Read Codex signals

Read reviews, inline and top-level comments, the editable summary and PR-body reactions at entry and before merge. An API error isn't an empty result; inspect the failed read or `gh api rate_limit` rather than probing with a comment.

Documentation-only diffs skip waiting (`docs_only`); for other work see [measured verification](#measured-verification-route). Examples in prose count as documentation; bundled executable scripts and config changes don't. Consider findings already present using [review judgment](judgment.md).

If expected checks never appear, or the base moves during the wait, refresh `gh pr view <number> --json headRefOid,mergeable,mergeStateStatus` before another long poll. A conflict kept checks from starting for ten minutes. Follow the [mergeability guidance](merge-and-cleanup.md#a-textually-clean-merge-can-break-a-consumer) for that head.

## Measured-verification route

Completed Objective verification can also skip waiting (`measured_verification`). Map affected criteria to the checked revision, real execution, raw sources and results. A mock isn't a real-app check; a document walkthrough isn't a representative model run. Check coverage again after edits.

## Observe the single automatic pass

Otherwise observe the automatic review from `chatgpt-codex-connector[bot]` (some APIs omit the suffix). No manual activation or re-request is needed. Use a bounded background wait while checks run. Defaults: `review_activation_timeout` 60s from opening, `review_poll_interval` about 30s and up to 40 minutes from first observed start. Resume against the original deadlines.

| Signal | What it tells you |
|---|---|
| Eyes or running summary | Started only. Read the JSON in the summary body's `codex-review-state:v1` HTML comment. `code_review.status` can be `running` even with a matching SHA. A setup message isn't a review. |
| Completed summary or submitted review | Match `code_review.commit_sha` (status `completed`) or the submitted review's `commit_id` to the pushed head. Check `code_review.has_unresolved_findings` separately. `codex-pull-request-review-summary` can be edited in place, so inspect `updated_at`. Inline anchors can move. |
| Fresh bot +1 after the push | Completion signal, not a reviewed SHA. An old reaction doesn't cover a new push. |
| Usage limit or timeout | Record `codex_usage_limit`, `codex_activation_timeout` (no start) or `codex_review_timeout` (started). A limit doesn't cancel a separately running pass. Check the uncovered diff locally, all of it if the SHA is unknown. |

For a usage limit, trace each uncovered behavior change through its callers and error paths. Look for cases the existing tests miss.

Refresh once at the deadline, finish the wait and inspect the result. A late finding changes what needs attention, not the number of review rounds. Return to the [combined change](merge-and-cleanup.md#land-and-verify).
