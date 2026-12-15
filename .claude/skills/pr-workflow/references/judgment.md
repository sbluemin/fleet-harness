# Does the finding change the outcome?

Compare with the original request, supported behavior, exclusions and trade-offs. Keep the pushed pre-fix SHA (`REVIEW_BASE_HEAD`) so later edits can be distinguished from what was requested. Severity is a clue, not a decision.

- **Fix** a demonstrated defect on a supported path, including hostile inputs at a security boundary. Show the failing input, make the smallest correction and repeat it.
- **Decline** a hypothetical, a misread contract or a policy change at odds with the goal. For example, a missing sign-off isn't itself evidence of lost work. Check which work could actually be lost.
- **Defer** a real but separate issue. Explain the impact and why the current change doesn't address it.

Record the evidence in the PR. If a fix narrows behavior, reconsider that fix before expanding the patch. [Publish](publishing.md) the corrected topic and [check the cumulative delta](merge-and-cleanup.md#compare-the-final-diff) rather than opening another review round.

Apply the root `AGENTS.md` test admission policy to new tests before the first push. In [#3359](https://github.com/sbluemin/fleet-harness/pull/3359#discussion_r4937231724), trimming the new test file to two storage-integrity cases after real-screen verification took another commit and another run of the checks.

## A green command can mean nothing ran

`pnpm --filter <pkg> <script>` uses the `package.json` name, not necessarily the folder name. Check the complete output for the intended package, script, test count and terminal result. No match, missing script and zero tests are different from success. Vitest alone doesn't typecheck. Run affected tests, types and builds; for changed CLI examples try the real command in an isolated fixture. A stub can test branching but not the actual flags or state lookup.

Check which responsive branch the test actually mounted. JSDOM starts at `innerWidth` 1024px, inside the docked panel's sidebar auto-compact range. For a wide sidebar, set `vi.stubGlobal("innerWidth", 1440)` before mounting and restore with `vi.unstubAllGlobals()` in teardown, as in [#3338](https://github.com/sbluemin/fleet-harness/pull/3338). Keep the narrow width when compacting is the behavior under test.

Capture the command's status before filtering (`out=$(command 2>&1); rc=$?`). A pipeline can report the log collector's success. Keep the revision, scope and run ID across turns. Distinguish partial, running, failed and unverified results, and share only non-sensitive evidence.
