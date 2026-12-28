# Measure the interaction, not the whole window

Use [Fleet Browser](../../console-e2e/references/fleet-browser.md) for web timing. For example, collect frame timestamps with `requestAnimationFrame` while typing. Use the probes below on an existing CDP target. For a browser trace of style invalidation or a drag, open a [headless tracing session](../../console-e2e/references/agent-browser.md#open-with-instrumentation). A metrics read alone is no reason to launch one.

For [Electron](../../console-e2e/references/desktop/shell-cdp.md) use the test CDP port. For an exception browser get its endpoint with `agent-browser --session "$A" get cdp-url`. Select the Console page by URL in `/json/list` on that host and port. Pass the page WebSocket to these Node scripts.

| Symptom | Probe | Readout |
|---|---|---|
| Slow typing | [cdp-type-bench.mjs](../scripts/cdp-type-bench.mjs) `<pageWs> composer\|control <chars> [bucket]` | Median and p90 latency through the next frame, task/script/style/layout ms per character |
| Growth over time | [cdp-metrics-sample.mjs](../scripts/cdp-metrics-sample.mjs) `<pageWs> <out.jsonl> <intervalSec> <count>` | Heap, nodes, listeners; subtract successive cumulative `taskS`, `styleS`, `scriptS` and `layoutS` readings |
| Broad recalculation | [cdp-invalidation-trace.mjs](../scripts/cdp-invalidation-trace.mjs) `<pageWs> <chars>` | Subtree selectors and large `UpdateLayoutTree` stacks; focus the target first |
| Choppy drag | Bracket `mouse down/move/up` with `profiler start` and `profiler stop` | Lifecycle, style/layout, commit and hot JS frames |

## False leads

- A hitch in snow also appeared in clear weather in [#3318](https://github.com/sbluemin/fleet-harness/pull/3318). Over 50–86 s it happened once, about 7 s after entering The World. Delaying entry by 10 s shifted the hitch by 10 s. One Edge CDP trace showed 593 wormhole and warp tiles freed together. Across five matched pairs, runs with a frame gap over 50 ms at entry +5–12 s fell from 5/5 to 0/5. In a separate delayed-entry pair, a multi-second stall began during boot (0–3 s) on the candidate alone and spilled into that window without the tile burst.
- Pooled panels can be inert. Look for `focus ok` and `typed N (valid)`; an invalid length means input went elsewhere. Use whole buckets (default 20 characters) and compare the composer with `control`, a plain textarea, to separate browser cost. Start growth sampling at [idle](../SKILL.md#compare-matched-runs) and mark overlapping activity.
- A `Blink.ForcedStyleAndLayout` inside `EventDispatch` can be a handler reading `scrollHeight` after invalidation. `Affected by :has()` followed by `Invalidation set invalidates subtree` on `BODY` points to a high anchor with a broad right side like `> :not(...)`. Inspect `UpdateLayoutTree.args.elementCount`. Compare insertions, text and inline-style changes separately. Locate minified hot frames by line and column in the served bundle.
- To isolate a suspect rule, remove it in the test client, including nested CSSOM rules. Reload to restore the baseline. Build the fix into a separate output directory so the live server keeps its assets. Check emitted CSS and specificity: replacing `:has()` with a class can let another rule win.
- Headless accessibility cost needn't match the person's renderer. For an old selector that became slow recently, look for DOM growth as well as its introduction (`git log -S'<selector>' --reverse`).

- For a delayed resize, [compare frame heights with the later reading](../../console-e2e/references/verification.md#activation-and-layout). To estimate excess renders, count `ResizeObserver` constructions only if the component creates one per render. Compare with the feature off. When checking emitted CSS, loop over files: zsh passes an unquoted `grep $LIST` as one argument rather than splitting the names.
