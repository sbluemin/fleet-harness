# Fleet Browser

Start ordinary web checks here. Open the [isolated URL](setup.md#read-the-lock-without-the-token) in a new tab, keep its `tabId` and target it explicitly. Loopback belongs to the browser's host. This pane is visible, not headless. All spaces share one profile, including cookies and login state. Use a test origin and synthetic data; never clear the shared profile or use real accounts.

Observe the starting state, perform the action and verify its effect. Close only your test tab on success or failure; keep a [handoff](../../console-handoff/SKILL.md) open. On `browser_user_in_control`, pause rather than switching drivers. If cleanup is blocked, report the open tab and server.

If Fleet Browser is unavailable, retry when available or report the gap. A failed check or missing observation alone never justifies switching. Use [agent-browser](agent-browser.md) only for the four operations Fleet Browser cannot perform.

**Copy needed captures out immediately.** Each Objective has its own folder shared by the Commander and all members across tabs. The Commodore receives images inline. The file capture result shows the current limit. Each save removes the oldest files above that limit, which defaults to `BROWSER_SCREENSHOT_KEEP_LIMIT` in `runtime/fleet-core/features/browser/host/screenshot-store.ts`.

For a cross-origin iframe, locate the link or field with `capture`. Use `computer` to click its viewport CSS coordinates, then type if needed. Capture again to verify the destination or entered text.

## A late response overwrites a newer event

Use two tabs on the same isolated Console. Leave the shared cookie alone. A normal write first confirms both views update. Then hold one **response** in A after the server has read or committed the old value. Delaying the request itself can reverse the writes.

For example, with the [Admiral seed](seed.md#restore-an-admiral-question), POST `{"cape":"aurora"}` to `/api/v1/admiral/style` in B. In A open Seed 1. To pause just the next `POST /api/v1/admiral/state` result while events keep flowing, run this in A, then open the Admiral chat from its floating avatar.

```js
const read = Response.prototype.json;
Response.prototype.json = async function (...args) {
  if (!this.url.endsWith("/api/v1/admiral/state")) return read.apply(this, args);
  Response.prototype.json = read;
  const state = await read.apply(this, args);
  window.heldCape = state.style.cape;
  await new Promise(resolve => { window.releaseState = resolve; });
  return state;
};
```

Confirm `window.heldCape` is `aurora`.

In B save `hero` through the same style route. Before releasing A, observe its `style` event and the new `data-star-cape` on the avatar. Call `window.releaseState()`, then compare both tabs and a fresh GET of the style **before** reloading. A reload alone can hide the rollback. Reload A after the check to discard the hook even if the request never fired. For an in-flight save, hold its acknowledgement instead. For retry behavior, fail one request transiently and check eventual agreement.

## Two local presence peers

Two tabs on the same loopback Console appeared as one device. For two rendered views of distinct local peers, connect the first tab, expire only this test run's `fleet_presence_<port>` cookie at `Path=/console`, then open the second tab to generate a fresh key. Look for distinct `selfId` values in the two `presence:devices` frames after connecting or reconnecting. The cookie is shared, so a reconnect can collapse the pair again.

When only one rendered view mattered, [#3513](https://github.com/sbluemin/fleet-harness/pull/3513) used one Fleet Browser tab and a Node WebSocket peer. Request the peer's events ticket from the isolated server with `X-Fleet-Presence` set to `formatPresenceNegotiationHeader("browser", "test_peer_2")`. Close that peer after the check. Remote presence groups by pairing instead.

## Coordinate viewport changes

A resize once affected sibling tabs ([#2928](https://github.com/sbluemin/fleet-harness/pull/2928)). [#2950](https://github.com/sbluemin/fleet-harness/pull/2950) added tab scope. Check the connected `resize_window` schema: when `tabId` is absent or omitted, the whole space can change. Target your own tab. If the tool cannot isolate the resize, leave sibling tabs untouched and report the untested size. Restore the original scope and size; remeasure after layout settles.

Two useful **review hypotheses**, not reproduced failures: does [changing color scheme alone](https://github.com/sbluemin/fleet-harness/pull/2950#discussion_r4813079595) preserve pane-following width? Does [restoring desktop inside a mobile space](https://github.com/sbluemin/fleet-harness/pull/2950#discussion_r4813079601) restore the target without changing siblings?

Re-read references after a render. Compare console and network entries against a pre-action snapshot. If an expected request is missing after a click, trace the actual click target → server receipt → browser record before retrying. In [#3296](https://github.com/sbluemin/fleet-harness/pull/3296), the click missed the button in a hidden mobile tab (no viewport meta tag, scale 0.3827), so no request went out. [#3302](https://github.com/sbluemin/fleet-harness/pull/3302) fixed the coordinates, not the recorder. For a cursor offset, compare the actual tip, not its label, with a known DOM point in the same frame; record viewport, screenshot dimensions, scale and scroll. Confirm delivery in the destination, not from a successful tool call.
