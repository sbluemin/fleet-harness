# Fleet Browser

Start ordinary web checks here. Open the [isolated URL](setup.md#read-the-lock-without-the-token) in a new tab, keep its `tabId` and target it explicitly. Loopback belongs to the browser's host. This pane is visible, not headless. All spaces share one profile, including cookies and login state. Use a test origin and synthetic data; never clear the shared profile or use real accounts.

Observe the starting state, perform the action and verify its effect. Close only your test tab on success or failure; keep a [handoff](../../console-handoff/SKILL.md) open. On `browser_user_in_control`, pause rather than switching drivers. If cleanup is blocked, report the open tab and server.

If Fleet Browser is unavailable or the check needs a clean profile, direct CDP or a script before page load, record the limitation and use [agent-browser](agent-browser.md). A failing product check isn't a reason to switch.

## Coordinate viewport changes

A resize once affected sibling tabs ([#2928](https://github.com/sbluemin/fleet-harness/pull/2928)). [#2950](https://github.com/sbluemin/fleet-harness/pull/2950) added tab scope. Check the connected `resize_window` schema: when `tabId` is absent or omitted, the whole space can change. Target your own tab. If the tool cannot isolate the resize, use the fallback instead of resizing siblings. Restore the original scope and size; remeasure after layout settles.

Two useful **review hypotheses**, not reproduced failures: does [changing color scheme alone](https://github.com/sbluemin/fleet-harness/pull/2950#discussion_r4813079595) preserve pane-following width? Does [restoring desktop inside a mobile space](https://github.com/sbluemin/fleet-harness/pull/2950#discussion_r4813079601) restore the target without changing siblings?

Re-read references after a render. Compare console and network entries against a pre-action snapshot. For a cursor offset, compare the actual tip, not its label, with a known DOM point in the same frame; record viewport, screenshot dimensions, scale and scroll. Confirm delivery in the destination, not from a successful tool call.
