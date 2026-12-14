# Measure the interaction, not the whole window

Use `agent-browser --session <id> get cdp-url` and `/json/list` to locate the Console page's WebSocket in the test browser. Pass the page endpoint, not the browser endpoint, to these Node scripts.

| Symptom | Probe | Readout |
|---|---|---|
| Slow typing | [cdp-type-bench.mjs](../scripts/cdp-type-bench.mjs) `<pageWs> composer\|control <chars> [bucket]` | Median and p90 latency through the next frame, task/script/style/layout ms per character |
| Growth over time | [cdp-metrics-sample.mjs](../scripts/cdp-metrics-sample.mjs) `<pageWs> <out.jsonl> <intervalSec> <count>` | Heap, nodes, listeners; subtract successive cumulative `taskS`, `styleS`, `scriptS` and `layoutS` readings |
| Broad recalculation | [cdp-invalidation-trace.mjs](../scripts/cdp-invalidation-trace.mjs) `<pageWs> <chars>` | Subtree selectors and large `UpdateLayoutTree` stacks; focus the target first |
| Choppy drag | Bracket `mouse down/move/up` with `profiler start` and `profiler stop` | Lifecycle, style/layout, commit and hot JS frames |

## False leads

- A hitch in snow also appeared in clear weather in [#3318](https://github.com/sbluemin/fleet-harness/pull/3318). Over 50–86 s it happened once, about 7 s after entering The World. Delaying entry by 10 s shifted the hitch by 10 s. One Edge CDP trace showed 593 wormhole and warp tiles freed together. Across five matched pairs, runs with a frame gap over 50 ms at entry +5–12 s fell from 5/5 to 0/5. In a separate delayed-entry pair, a multi-second stall began during boot (0–3 s) on the candidate alone and spilled into that window without the tile burst.
- Pooled panels can be inert. Look for `focus ok` and `typed N (valid)`; an invalid length means input went elsewhere. Use whole buckets (default 20 characters) and compare the composer with `control`, a plain textarea, to separate browser cost. Start growth sampling at idle and mark overlapping activity.
- A `Blink.ForcedStyleAndLayout` inside `EventDispatch` can be a handler reading `scrollHeight` after invalidation. `Affected by :has()` followed by `Invalidation set invalidates subtree` on `BODY` points to a high anchor with a broad right side like `> :not(...)`. Inspect `UpdateLayoutTree.args.elementCount`. Compare insertions, text and inline-style changes separately. Locate minified hot frames by line and column in the served bundle.
- Remove the suspect rule (including nested CSSOM rules) in the test client and repeat. Reload to restore the baseline. Build the fix into a separate output directory so the live server keeps its assets. Check emitted CSS and specificity: replacing `:has()` with a class can let another rule win.
- Headless accessibility cost needn't match the person's renderer. For an old selector that became slow recently, look for DOM growth as well as its introduction (`git log -S'<selector>' --reverse`).

- To estimate excess renders, count `ResizeObserver` constructions only if the component creates one per render. Compare with the feature off. When checking emitted CSS, loop over files: zsh passes an unquoted `grep $LIST` as one argument rather than splitting the names.
