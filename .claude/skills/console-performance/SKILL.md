---
name: console-performance
description: Measure Fleet Console renderer jank, typing or drag lag, and growing CPU or memory. Use Fleet Browser for web measurements and CDP tracing for deeper attribution. Use console-e2e for functional checks and design-sweep for appearance.
---

# Console Performance

“Reopening the window helps” suggests renderer state, not necessarily a slow server. Record the runtime, trigger, recovery and RSS/CPU over time. Use `ps -o pid,ppid,rss,%cpu,etime,comm` without full arguments, which can expose tokens.

## Reproduce without disturbing the evidence

The installed Desktop renderer normally exposes neither CDP nor a DevTools menu. Restarting it can lose both work and the slowdown. Leave the person's window and processes alone. Prefer an isolated `console-e2e` build. For live comparison use a [separate guarded client](references/read-only-client.md) with the same visible panels, mode and CSS viewport. Use isolated data for writes, PTY interaction and session resume.

Measure web interactions and frame intervals in [Fleet Browser](../console-e2e/references/fleet-browser.md). For a [CDP trace](references/measurement.md) or a live client that needs a guard before page load, follow the [agent-browser exceptions](../console-e2e/references/agent-browser.md).

## Compare matched runs

A comparison lost its 2× repeats when macOS `/bin/bash` 3.2 stopped on an empty `"${EXTRA[@]}"` under `set -u`. Dry-run the harness with and without options in the same shell before sampling. In the empty branch, call the probe without expanding the array.

Alternate which runs first in each pair (A/B, B/A, …), where A is the baseline and B the candidate. Keep the scene, input and sample duration fixed. Record host load alongside each sample, such as the one-minute load average from `uptime` on the rendering host. In [#3502](https://github.com/sbluemin/fleet-harness/pull/3502), a single comparison suggested typing and frame regressions. They disappeared across alternating runs as host load varied.

If you choose among several candidates after a few runs each, confirm the choice using only fresh runs before implementation. Take more samples when the margin to the limit is small relative to the observed spread. In the Companion nameplate test (`5ed6c04e`), the selected candidate’s longest stall ranged from 0.32 to 0.46 s across three runs. Three of five fresh runs exceeded the 0.5 s limit, widening the range to 0.32–0.61 s across all eight.

Check for leftover animated tabs, extra blank tabs at launch and concurrent host builds. Close only your own stale tabs. If you used an exception session, check `agent-browser session list` and [clean up your own sessions](../console-e2e/references/agent-browser.md#cleanup). Defer a contaminated comparison rather than stopping someone else's work. With possible interference, don't attribute small differences to the change: the initial 1.7% GPU time drop in #3275 didn't reproduce.

For memory growth with task history, seed both isolated runs with the same synthetic tasks beyond the suspected limit. Reopen each store from disk and compare the full task count, IDs and each task’s completion and archive state with the seed. Lost history can look like a memory saving. In [#3684](https://github.com/sbluemin/fleet-harness/pull/3684), the store pruned old delegations while retaining all 600 tasks on reload. With history held constant, compare cache entries, listeners or open streams remaining after identical open/close cycles against each run’s idle baseline.

An idle sample once included a fade-out. For a transient overlay, start measuring idle work when both the remaining marker count and the number of pending animation frames for that effect reach zero. For periodic work, mark update frames and judge stutter by their actual frame intervals, not submission counts. In one 60 Hz test, shadows updated every 15 frames; none of 5,568 intervals exceeded 25 ms.

For a [one-off hitch](references/measurement.md#false-leads), record screen entry and the start of sampling separately. Compare the same interval after entry in both runs. If sampling started too late to catch it, that's missing evidence, not an improvement. Judge initial boot stalls separately.

For steady-state 3D comparisons, wait for the scene to finish loading and check that geometry counts (e.g. The World’s `getRenderStats().geometries`) have settled across successive frames at a fixed viewpoint before sampling. In [#3275](https://github.com/sbluemin/fleet-harness/pull/3275), an 8-second warmup that worked for 8 villages let loading spill into the 24-village samples. Restart a contaminated series after stabilization, not on a fixed timer.

For each 3D baseline/target pair, record both runs’ camera view and projection matrices and full rig counts at matched points. The same camera preset can hide a different workload.

In The World, read back the active weather and time of day after loading. Compare the ordered roster of actor–avatar pairs before sampling. Equal counts can hide swapped assignments or a different order. Exclude mismatched samples and repeat with the scenes aligned.

## Find the cost per event

1. [Measure one interaction](references/measurement.md) against a control. A pooled composer can be present but inert; a dormant panel may have no composer. Check where the keystrokes landed.
2. Map hot frames to source. Thousands of elements in `UpdateLayoutTree` per key point to invalidation beyond the handler. Remove just the suspect rule or replace the code in the test client and repeat.
3. Check the shipped change with the same build setup, layout and bench. Compare competing selectors and both directions of a state change (modal open sets a marker; close clears it). An injected experiment alone isn't a fix.

For The World frame drops, include background avatars from the first sample. In [#3690](https://github.com/sbluemin/fleet-harness/pull/3690), a covered Console layer kept rendering. Where available, copy `draws`, `snapshots` and `copies` from `__fleetAdmiralRenderStats` and `__fleetMongleRenderStats` at both ends of the sample. Subtract each starting value from its final value. One offscreen draw can feed several canvases. In an isolated client, count `drawImage` calls by destination canvas to separate covered avatars from the visible sidebar. After narrowing the source (e.g. toggling `experiments.admiral`), restore the scene, hide just the suspect avatar, then show it again. Check whether its copies and slow frames fall and return together.

Stop your samplers, close the test tab or [exception session](../console-e2e/references/agent-browser.md#cleanup) immediately and confirm the original processes stayed up. Report before/after numbers, the causal test and what the separate renderer couldn't reproduce.
