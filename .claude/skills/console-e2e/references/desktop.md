# Electron Desktop

A passing browser check missed the native view above the renderer. Choose the observation that can see the symptom:

- [Launch and shutdown](desktop/setup.md) on the target OS. The driver's OS doesn't identify Electron's. For Windows clients see [platform notes](platform-automation.md).
- [CDP](desktop/shell-cdp.md) shows the Console document, URL, DOM, bridge and renderer pixels. For SPA behavior use the [same scenarios](verification.md) in that renderer.
- [Native and packaged behavior](desktop/native-and-package.md): inspector snapshots show view order and bounds; a composited window capture shows pixels across views. Menus, dialogs, tray, focus, second-instance and close/show behavior need the actual shell. [OS mouse](desktop/os-mouse.md) addresses a physical cursor path, not ordinary page input.

For a remote Mac, prepare with `node runtime/fleet-desktop/scripts/prepare-remote-mac-package.mjs` in the build checkout. Set `FLEET_E2E_SSH_TARGET` to that Mac and run [launch-remote-desktop](../scripts/launch-remote-desktop.mjs) with `"$W" --package <zip> --package-sha256 <sha256> --package-revision <rev> --run-id <unique> --local-port <n> --remote-port <n>`. `--dry-run` checks local inputs. Keep the tunnel process alive after `READY`; attach to its loopback port. A dropped tunnel is not an app result. Terminating the launcher cleans up that remote run. A missing selector doesn't mean “launch locally”.

## Companion chat

A narrow Console tab missed the chat frame. This example exercises the shared Admiral screen in its own window.

1. After [preflight](desktop/setup.md#preflight-and-ownership), run only the [offline replies command](seed.md#compare-reply-actions) for two Commodores and two goals. Launch [Desktop with the main inspector](desktop/native-and-package.md#main-inspector-observation-lane) on that slot instead of starting `serve`. On macOS, add `--activate` so the chat has focus for ⌘K. Use just the [Admiral settings snippet](seed.md#restore-an-admiral-question) on the managed Console. Check the main screen lists Admiral and Seed 1.
2. Enter Companion and select Seed 1. For a reproducible setup via [shell CDP](desktop/shell-cdp.md), use `const c = window.fleetDesktop.companion` in the **main** screen. Await `c.setEnabled({ enabled: true })`, then `c.enter()`, then `c.selectCommodore({ commodoreId, displayLabel: "Seed 1" })` with Seed 1's `commodoreId` from `seed-ids.json`. This skips the actor click. Check for **Seed report** in `fleet-desktop://app/companion-chat.html`. Selecting before entry can return success without opening chat.
3. With chat focused, press ⌘K or Ctrl+K. Check the switcher is visible and its search field has focus. From a Commodore, try `제독` and `Admiral` separately. Expect the same Admiral row. Press Enter. Check that the menu closes and Admiral content appears. Record the focused element and the input source. [CDP keys](cdp-input.md#one-key-press) and inserted text can test filtering and navigation. They don't exercise OS shortcut delivery or Korean IME composition.
4. Compare the frame, composer and Activity panel at two window sizes and back. In the **chat** renderer, `window.resizeTo(980, 780)` expanded a 460×620 window and docked Activity. Back at 460×620, opening Activity showed a drawer. Stay within the work area. Compare `screenX`, `screenY`, `innerWidth` and `innerHeight` with the same window's bounds in [inspector snapshots](desktop/native-and-package.md#main-inspector-observation-lane). Drag an edge separately to test the resize handle. The chat BrowserWindow owns its webContents directly, so `resize-owned-window --page` found no child view.

**With a detail open** — Search for **Release checklist** and press Enter. Check Seed 1 and the goal detail, then repeat the shortcut. In a narrow window the menu mounted behind the detail and typing left the search field empty. Compare after closing the detail.

**With an uncached link** — The switcher already knows the goal's owner. For an Admiral link without a supplied or cached owner, look for the Objective read and check the resolved owner and goal on the same connection (see the `loadObjective` call in `mount-companion-chat.tsx`).

## Hidden Fleet Browser tabs

Before scaling an isolated Desktop run, subtract open **and pending** tabs from both budgets in `DESKTOP_BROWSER_TAB_LIMITS` (`runtime/fleet-protocol/desktop/browser-chrome.ts`): 8 in the default space or 16 per Commodore space, 32 browser-wide. For remote viewing, both the ticket POST and the viewer WebSocket upgrade need an `Origin` exactly matching the Console listener’s HTTP(S) origin (scheme, host and port), not the page under test or a `ws:` URL. A ticket alone won't do (`isExactConsoleOrigin` in `runtime/fleet-core/core/host/bootstrap/server.ts`).

Before a load test like [#3276](https://github.com/sbluemin/fleet-harness/pull/3276), start with two tabs. Keep one visible and park an idle human tab, not an agent tab that stays awake. Check that `document.hidden` becomes true and animation frames stop. Capture the parked tab, check for fresh pixels without a focus switch, then verify it sleeps again. Repeat with a live watch, closing the viewer before checking for sleep. Only then add more tabs.

For engine comparisons, record how each tab was made active, inactive or fully hidden. Score each state separately from the raw results: did the wheel move the page, did the drop change the target, did captures show fresh frames on a changing page? Measure effective recording FPS from frames delivered over elapsed time, not the requested interval. Keep scenario execution, code inspection and untested cases separate from observed passes.

In one engine comparison outside the product:

- WebView2 ran all 25 scenarios, but capture stalled or timed out in both standalone C# and Tauri 2 with the controller's `IsVisible=false`. That was the fully hidden case, not minimization, switching Spaces or covering the window. Capture worked when the view stayed visible to the controller but sat behind another view in Z-order. Recording at a requested 60 ms interval yielded 14.61 fps versus a nominal 16.67 fps.
- WKWebView failed wheel input and HTML5 drag on an **inactive** tab. The equivalent fully hidden case wasn't tested.
