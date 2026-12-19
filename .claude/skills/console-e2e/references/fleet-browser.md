# Fleet Browser

Start ordinary web checks here. Open the [isolated URL](setup.md#read-the-lock-without-the-token) in a new tab, keep its `tabId` and target it explicitly. Loopback belongs to the browser's host. This pane is visible, not headless. All spaces share one profile, including cookies and login state. Use a test origin and synthetic data; never clear the shared profile or use real accounts.

Observe the starting state, perform the action and verify its effect. Close only your test tab on success or failure; keep a [handoff](../../console-handoff/SKILL.md) open. On `browser_user_in_control`, pause rather than switching drivers. If cleanup is blocked, report the open tab and server.

If Fleet Browser is unavailable, retry when available or report the gap. A failed check or missing observation alone never justifies switching. Use [agent-browser](agent-browser.md) only for the four operations Fleet Browser cannot perform.

## Coordinate viewport changes

A resize once affected sibling tabs ([#2928](https://github.com/sbluemin/fleet-harness/pull/2928)). [#2950](https://github.com/sbluemin/fleet-harness/pull/2950) added tab scope. Check the connected `resize_window` schema: when `tabId` is absent or omitted, the whole space can change. Target your own tab. If the tool cannot isolate the resize, leave sibling tabs untouched and report the untested size. Restore the original scope and size; remeasure after layout settles.

Two useful **review hypotheses**, not reproduced failures: does [changing color scheme alone](https://github.com/sbluemin/fleet-harness/pull/2950#discussion_r4813079595) preserve pane-following width? Does [restoring desktop inside a mobile space](https://github.com/sbluemin/fleet-harness/pull/2950#discussion_r4813079601) restore the target without changing siblings?

Re-read references after a render. Compare console and network entries against a pre-action snapshot. If an expected request is missing after a click, trace the actual click target → server receipt → browser record before retrying. In [#3296](https://github.com/sbluemin/fleet-harness/pull/3296), the click missed the button in a hidden mobile tab (no viewport meta tag, scale 0.3827), so no request went out. [#3302](https://github.com/sbluemin/fleet-harness/pull/3302) fixed the coordinates, not the recorder. For a cursor offset, compare the actual tip, not its label, with a known DOM point in the same frame; record viewport, screenshot dimensions, scale and scroll. Confirm delivery in the destination, not from a successful tool call.
