---
name: console-performance
description: Measure Fleet Console renderer jank, typing or drag lag, and growing CPU or memory with CDP. Use console-e2e for functional checks and design-sweep for appearance.
---

# Console Performance

“Reopening the window helps” suggests renderer state, not necessarily a slow server. Record the runtime, trigger, recovery and RSS/CPU over time. Use `ps -o pid,ppid,rss,%cpu,etime,comm` without full arguments, which can expose tokens.

## Reproduce without disturbing the evidence

Restarting the person's Console loses both work and the slowdown. Leave their window and processes alone. Prefer an isolated `console-e2e` build. For live comparison use a [separate guarded client](references/read-only-client.md) with the same visible panels, mode and CSS viewport. Use isolated data for writes, PTY interaction and session resume.

## Find the cost per event

1. [Measure one interaction](references/measurement.md) against a control. A pooled composer can be present but inert; check where the keystrokes landed.
2. Map hot frames to source. Thousands of elements in `UpdateLayoutTree` per key point to invalidation beyond the handler. Remove just the suspect rule or replace the code in the test client and repeat.
3. Check the shipped change with the same build setup, layout and bench. Compare competing selectors and both directions of a state change (modal open sets a marker; close clears it). An injected experiment alone isn't a fix.

Close the measurement session via `console-e2e` and stop its samplers. Report before/after numbers, the causal test and what the separate renderer couldn't reproduce.
