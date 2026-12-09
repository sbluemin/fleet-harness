# Review judgment and product context

## Judgment Policy

Treat GitHub Codex review as code-local, context-incomplete evidence, never authority. Codex sees the code tree and diff but may not know the product background, cognitive-debt decisions, original user intent, or intended trade-offs. Codex approval is not proof of product correctness.

Treat every finding as an adversarial hypothesis. Severity is not disposition. First classify it as either **code-local correctness / security / data-loss** or **product policy / behavior / trade-off / hypothetical hardening**; then decide **FIX / DECLINE / DEFER** from evidence.

- **FIX** only after verifying all four gates: the defect occurs on a supported execution path; the change aligns with the original scope; no supported functionality regresses or narrows; and change cost is proportional to user/operator value. Code correctness is necessary, not sufficient.
  - **Reproduce before you edit, and record how.** An unreproduced finding is a hypothesis, and a hypothesis is a DECLINE — never a cheap defensive fix "while we are here". If the reviewer claims a defect you cannot make happen, say so and decline it; do not harden against it to close the comment.
  - **A supported execution path is one a real workflow reaches.** For a security finding, an attacker-constructed state counts. For everything else, a state that exists only because you hand-built an exotic fixture to satisfy the reviewer does not. "The predicate should be consistent", "it is only a few lines", and "the tests are green anyway" are not user value.
- **DECLINE** with cited Product Context Record or repository evidence when the finding is context-blind, hypothetical or overfit, outside scope, conflicts with an intended trade-off, narrows supported behavior, or lacks user/operator value. Record and courteously post every decline; never silently skip it.
- **DEFER** a real architectural or product-policy issue that is outside the PR scope. State why it is real and why this PR must not absorb it.
- **STOP and ask the user** when product intent is genuinely ambiguous and the Product Context Record plus cited evidence cannot resolve it. Never let the reviewer decide product policy.

Do not treat late comments as new scope. If a review fix itself caused a problem, prefer rolling it back over widening it. Verify the cumulative fix delta against the frozen record in the [review-fix re-check](merge-and-cleanup.md#review-fix-re-check-gate).

## Product Context Record

Before the first review-fix, freeze one Product Context Record for the entire PR. Do not rewrite it to justify later feedback. Only an explicit later user or release-owner directive may append a cited context amendment; preserve the original record, and never treat reviewer feedback as authority to amend it. Record:

- Original request and acceptance criteria.
- Explicit exclusions.
- Intended trade-offs.
- Supported behavior that must not regress or narrow.
- Cited issue, PRD, and decision evidence when available.
- `REVIEW_BASE_HEAD`: the pushed PR head SHA before any review-fix.

If resuming after review fixes and this record or a trustworthy pre-fix `REVIEW_BASE_HEAD` cannot be reconstructed from the PR history and cited evidence, stop and ask the user before applying more feedback or merging.

### Phase 4 — Judge & apply feedback

1. Require the frozen Product Context Record and trustworthy `REVIEW_BASE_HEAD`; stop if either is missing.
2. Collect and group review items by author/severity (Codex P1/P2/P3, human asks, nits). Filter to `<scope_hint>`. Severity never determines disposition and no comment grants new scope.
3. For each item, verify the claim against current code/docs and classify it as code-local correctness/security/data-loss or product policy/behavior/trade-off/hypothetical hardening.
4. Decide **FIX / DECLINE / DEFER** under the Judgment Policy. For FIX, record evidence for all four gates before editing. Record cited evidence for every disposition; never silently skip.
5. Apply FIX items in this session, narrowly — restrict edits to the verified defect and preserve all supported behavior named in the record. No opportunistic refactors, renames, formatting churn, or speculative hardening. Prefer `Edit` over full-file rewrite; re-read each file immediately before editing. Leave the cumulative audit to the one review-fix re-check.

### Phase 5 — Re-validate, commit and push fixes

1. Reuse validation for unchanged scope when the recorded revision or verified equivalent content still covers it. For affected checks, capture `git status --short` and `git diff --stat` (only intended files); run available checks for touched workspaces — `pnpm --filter <pkg> typecheck`, `build` (tsc — vitest alone does NOT typecheck), `test`. State explicitly if a script is absent.
   - Use the target workspace's `package.json` `name` as `<pkg>`, not its directory name. Before reporting a pass, check the run output for the intended package, the requested script or check actually running, and its successful terminal result (for tests, confirm tests ran). A zero exit alone is not evidence of execution.
   - Distinguish no package matched, package selected but no tests ran, and package selected but the script is missing. Record a legitimate no-target case separately as not applicable, with the scope evidence that explains why no workspace needs that check. None of these four outcomes is a pass for a specifically required check: correct an unintended miss and rerun, or report the check as unrun with the reason.
   - **Re-run after a FIX changes executable code or a documented command, before committing/pushing that pass.** In the head worktree, re-run the affected acceptance/reproduction commands; for a documented command, execute the changed block as written, substituting only its declared inputs, with the actual CLI and an isolated fixture that exercises the supported path. Follow **Isolated Development Data** in `docs/fleet-development-reference.md` and the command's own fixture/safety instructions. A stub CLI may test shell guards but does not verify the real CLI's flags, state lookup, or request construction. Use a no-provider fixture where available; this step grants no paid-call, external-write, or real-user-data authority. If the required real-CLI run cannot be performed safely within authorization, record the concrete blocker and leave that FIX unverified rather than claiming the stub covered it.
   - Capture each run before processing: `OUT=$(<documented-command> 2>&1); rc=$?; printf '%s\nrc=%s\n' "$OUT" "$rc"`. Record the checked head/diff, substituted inputs, CLI version, fixture, full command, output and exit code, and verify the expected behavior (exit 0 alone is not proof). Diagnose failures and re-run after any correction; earlier-pass results do not cover a changed command. Copy/link/prose-only fixes that change neither executable code nor a documented command add no real-CLI rerun.
2. Commit only the fix files under [Publishing's commit rules](publishing.md#phase-1--commit).
3. Confirm the current branch is `<headRefName>`; stop if it is not. Push the actual fix commit with `git push origin HEAD:<headRefName>` and verify it is visible on the PR. Re-evaluate any measured evidence against that head without re-entering the review wait.
4. Go to the Phase 6 [review-fix re-check](merge-and-cleanup.md#review-fix-re-check-gate) and final audit. Post FIX / DECLINE / DEFER dispositions without an activation mention. Do not request or wait for another review.
