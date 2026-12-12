# Fleet Browser

When the CLI stalls, open the [isolated URL](setup.md#read-the-lock-without-the-token) in a new tab and address that tab explicitly. Loopback belongs to the browser's host. This is a visible pane with shared cookies, not a headless or clean profile. Use a test origin, not real accounts. Close just the test tab afterwards; keep a [handoff](../../console-handoff/SKILL.md) open.

## Coordinate viewport changes

A resize once affected sibling tabs ([#2928](https://github.com/sbluemin/fleet-harness/pull/2928)). [#2950](https://github.com/sbluemin/fleet-harness/pull/2950) added tab scope. Check the connected `resize_window` schema: when `tabId` is absent or omitted, the whole space can change. Prefer a dedicated driver for shared-space width tests. Restore the original scope and size; remeasure after layout settles.

Two useful **review hypotheses**, not reproduced failures: does [changing color scheme alone](https://github.com/sbluemin/fleet-harness/pull/2950#discussion_r4813079595) preserve pane-following width? Does [restoring desktop inside a mobile space](https://github.com/sbluemin/fleet-harness/pull/2950#discussion_r4813079601) restore the target without changing siblings?

Re-read references after a render. Compare console and network entries against a pre-action snapshot. For a cursor offset, compare the actual tip, not its label, with a known DOM point in the same frame; record viewport, screenshot dimensions, scale and scroll. Confirm delivery in the destination, not from a successful tool call.
