# Native runtime and package verification

## Native and runtime workflow

Native surfaces that CDP cannot observe have no scripted runner — the repository ships no Playwright Electron suite. Verify them by hand on a shell launched as [Setup](setup.md) specifies.

Classify failures before blaming the product:

- Native dialogs, menu accelerators, tray actions, close/show behavior, and second-instance focus require headed observation, not DOM inference.
- A second shell launched while the user's Fleet Console runs is absorbed by Electron's single-instance lock and exits immediately with no output. Pass a separate `--user-data-dir` to get its own lock, and an isolated `FLEET_CONSOLE_DATA_DIR` so it does not adopt canonical Console state. `FLEET_DESKTOP_DATA_DIR` relocates Desktop's own owner identity and user data, and `FLEET_DATA_DIR` relocates the whole Fleet root when the run must also start without credentials. Note that a development Desktop honors `FLEET_CONSOLE_DATA_DIR` but deliberately ignores its former name `FLEET_CONSOLE_DIR`, which stays packaged-only so a stray inherited value cannot redirect a dev shell.
- Window capture (`screencapture -l <window-id>`) needs Screen Recording permission for the process hosting the agent session; Accessibility does not grant it. Without Screen Recording the window list also withholds titles, and dev shells from different checkouts share one name, so identify the owned window by its owner PID. Before capturing OS pixels, inspect window occlusion with `node <worktree>/.claude/skills/console-e2e/scripts/desktop-preflight.mjs <worktree> --occlusion`. If occluded by another app window (such as on a secondary display), treat the OS pixel path as obstructed: request the user uncover the window or fall back to the [main inspector observation lane](#main-inspector-observation-lane). Native macOS fullscreen moves the window into a separate Space, switching the display away from the user's Space and dropping the window from on-screen capture (`could not create image from window`); treat OS pixels as unavailable and verify via the inspector lane's Console crop instead. When the claim is a Console layout that requests native fullscreen through the renderer's `POST /api/v1/desktop/window/command` rather than the fullscreen transition itself, keep the window in place by failing only that POST over CDP (`Fetch.enable` on that path, `Fetch.failRequest` for POST) before triggering the request. Leave the shell's `/command/events` stream alone, and confirm each blocked POST as `net::ERR_BLOCKED_BY_CLIENT` rather than trusting the interception setup. Unchanged window bounds, with `--occlusion` still reporting the window on screen, then show it entered no fullscreen Space; this is not a direct Space ID comparison, and it leaves the fullscreen transition unverified.
- A native Browser view's `visibilityState` and viewport, and a CDP screenshot of the Console page, are not evidence of native occlusion. Report view-composition or renderer evidence separately from OS pixel evidence. Step 4 of the [main inspector observation lane](#main-inspector-observation-lane) gives the mechanism and verdict criteria.
- A run that claims OS pixels also runs the [read-only preflight helper](setup.md#read-only-preflight) before authorization. Put the lock and permission results in the authorization question, and when the pixel lane is blocked, settle the observation lane's evidence limits first. A locked screen can make windows offscreen and renderers hidden, so a reachable inspector is no evidence that the screen or capture is healthy.

For runtime ownership, record the lock PID/port and whether Desktop ownership metadata is present without printing tokens. Confirm the child and lock disappear after owned Quit. Read `desktop.log` for bootstrap, procurement, child stderr, and exit causes. A foreign Console must be acknowledged and left running.

## Headed focus on macOS

For an authorized two-window focus test, use only this run's foreground stand-in and target. Do not borrow TextEdit or any other ordinary app. [Register a fresh owned run](../setup.md#run-lifetime-and-reclamation), keep the existing [preflight and approval](setup.md#preflight-and-ownership), and run [`owned-focus-pair.mjs`](../../scripts/owned-focus-pair.mjs) from the target worktree (`--help` lists the arguments). It builds and launches two instances of a document-free AppKit fixture under the isolated run; no Console server is needed. To coordinate with another run, use [`with-owned-measurement.mjs`](../../scripts/with-owned-measurement.mjs) (`--help`) around only the focus- or window-order-sensitive measurement; on `measurement_busy` (exit 75), defer the measurement and retry rather than run it unprotected. This prevents overlap only between participating measurements under the same macOS account; it does not tell you whether the person is away or authorize window activation or input.

Pass the same `--objective`, `--run-dir`, and `--receipt` to `check`, managed `start --allow-activate`, `status`, `focus`, `input`, and `stop`. From `status`, use the selected window's `identity` (`role`, `pid`, `startedAt`, `windowId`) for `focus --allow-activate` and `input`. On macOS 14 or later, `focus` can request a handoff only from this run's other window when it already reports `focused: true`; it does not take focus from another run or app. An accepted request is not proof of focus. Wait for that exact window to report `focused: true` before sending one unique `--marker`. A returned post is not delivery: compare both windows' own `text` and `receivedCount` before and after, then repeat in the other direction. If the window, focus, or existing OS permission cannot be confirmed, leave OS input unverified; do not substitute global input. Use `stop` and wait for the managed `start` to exit before normal run reclamation. Its stop record under the run's `tmp` is fixture state, not a reason to bypass reclamation checks.

## Main inspector observation lane

Without Screen Recording, this lane observes whether a native Browser view moved behind Console and what Console itself shows. Report it as **view-composition observation**, never as **OS-composited pixel** evidence. It cannot verify the compositor's actual output, occlusion by other apps, focus, [pointer hit testing with the system cursor](os-mouse.md), or the look of native dialogs.

1. Follow [Setup](setup.md) as written: preflight, then the launch authorization [Preflight and ownership](setup.md#preflight-and-ownership) records, then the isolated environment. Extend only the last line of its launch command as below. Never relaunch beyond the authorized count to attach the inspector.

   ```bash
   pnpm desktop --remote-debugging-port=<cdp-port> --inspect=127.0.0.1:<inspector-port>
   ```

   That line is the command after the launch gate's `--`. Do not pass `--inspect` to `launch-owned-desktop.mjs`. The inspector grants code execution in the main process. Bind it to `127.0.0.1` only, with no forwarding, tunnel, or exposure, and never use `--inspect-brk`. After start, confirm that the address and PID from `lsof -nP -iTCP:<inspector-port> -sTCP:LISTEN` are the owned Electron main before connecting. This endpoint is separate from the renderer CDP port.
2. Read the view composition with the read-only client, which refuses a non-loopback endpoint and writes its output only on the client side:

   ```bash
   node <worktree>/.claude/skills/console-e2e/scripts/main-inspector.mjs <inspector-port> <evidence-dir> snapshot <label>
   ```

   It evaluates `process.mainModule.require('electron')` in the Electron **main** and returns each window's `contentView.children` with index, bounds, webContents ID, and page origin and path. Exit 1 is a failed observation; if `process.mainModule` is `undefined` (it is defined under the ESM `dist/main.mjs` as of Electron 43.1), report the observation as failed and do not evaluate through another module-loading path. Never extend the client to move, resize, reorder, show, hide, or focus a view, change app state, read files, environment, cookies, or tokens, spawn processes, or pause the debugger. Resizing the owned window is a separate, authorized client under [Window size](setup.md#window-size), not part of this lane.

   Match the PID against the owned main. The bundled-screen shell (`fleet-desktop://app`) is the default; legacy Desktop `0.49.x` (`/console/`, `dist/assets/browser-chrome/bar.html`) remains supported by the same scripts. Identify the screen document child by `origin === "fleet-desktop://app"` and a screen route pathname (excluding `/popup.html` and `/browser-window.html`), the four popup-layer pool slots by `origin === "fleet-desktop://app"` and `pathname === "/popup.html"` (their `slot=primary|guard|toast|rail` query is visible in CDP `/json/list`), any detached Fleet Browser window document by `origin === "fleet-desktop://app"` and `pathname === "/browser-window.html"`, and the remaining children as native Fleet Browser page webContents. On legacy Desktop `0.49.x`, identify the Console child by the owned Console origin and its `/console/` path, and legacy chrome views under `assets/browser-chrome/`. Do not record arbitrary URL queries, hashes, or titles. If any child cannot be identified, do not guess the order.
3. In the same state, capture the Console webContents region of interest, passing the numeric window and Console webContents IDs from the snapshot and a rect in **Console view coordinates (DIP)**:

   ```bash
   node <worktree>/.claude/skills/console-e2e/scripts/main-inspector.mjs <inspector-port> <evidence-dir> crop <label> <windowId> <consoleContentsId> <x> <y> <width> <height>
   ```

   Keep the rect inside the Console bounds, and confirm a real, non-empty image; its reported size is in device pixels, so a 900×600 DIP rect returns 1800×1200 at scale factor 2. Take a snapshot before and after the crop to confirm the state held; never use a capture taken mid-transition as evidence of a settled state. If a lock, minimization, or similar leaves the crop empty or stale, that part is unverified; do not recover it by activating the hidden window.
4. Observe before the user action, the target state, and the reverse return under the same window and webContents IDs. Judge by **combining** view composition with the Console crop:

   | State | Required observation |
   |---|---|
   | Native Browser shown | Its child index is above the screen document (`fleet-desktop://app/` or detached `browser-window.html`) and below any active popup-layer slot (`popup.html`); idle popup slots stay parked below the screen document. Its bounds equal the page-slot DIP rect derived by `src/page-slot-controller.ts` (clamped to the window's content bounds). React chrome (address bar, vertical/horizontal tab strip, spaces) renders inside the screen document — there is no divider view or separate static `bar.html`/`rail.html`/`stage.html` chrome view. |
   | Browser surface closed | The native page view's child index is below the screen document view and its bounds are parked on one pixel of the window's bottom-right corner; no page-slot rect is active. |
   | Menu, dialog, or guard open over the page | The active popup-layer slot view (`fleet-desktop://app/popup.html`, e.g. `primary` or `guard`) sits above the native page view at its reported slot rect while the native page view stays presented at the exact same bounds (it keeps rendering, never parked). |
   | Reverse, such as closing the popup | The popup-layer slot returns to the parked section below the screen document and the native page bounds remain unchanged. |

   The basis is `place()` in `runtime/fleet-desktop/src/browser-views.ts`, `runtime/fleet-desktop/src/page-slot-controller.ts`, `runtime/fleet-desktop/src/popup-layer-pool.ts`, and `runtime/fleet-desktop/src/shell-window.ts`. `visible:false` is not `setVisible(false)`: the view keeps `setVisible(true)` and is parked on one pixel of the window's bottom-right corner at its last viewport size behind the screen document. In the bundled-screen shell, the single screen document covers the full window content area (holding both Console and React Fleet Browser chrome), and `children` runs back to front as `parked native Browser page views → parked popup-layer slots (idle popup.html views) → screen document (fleet-desktop://app/) → presented native Browser page view (page slot) → active popup-layer slots (visible popup.html views) → startup/farewell veil`. (On legacy Desktop `0.49.x`, Console and the docked pane are sibling views tiled `Console | divider | pane` with static `assets/browser-chrome/` views stacked `parked Browser → Console → presented Browser → picker → veil`.) **The native target's `document.visibilityState` and viewport size are therefore not occlusion evidence.** The Console crop does not contain native views either, so never claim native occlusion from the crop alone. Keep the renderer's occlusion and placement reports as separate supporting evidence.
5. State `Evidence lane: view-composition observation (main inspector + Console crop)` in the report. Record each state's child indexes, bounds, and webContents IDs, the crop paths, expected versus actual, and the unverified scope, and never restate it as "OS pixel verification passed". The client disconnects after each call; perform the [owned Desktop stop](setup.md#stopping-the-owned-desktop), then confirm read-only that the inspector port no longer listens.

## Package workflow

```bash
pnpm --filter @dotobokuri/fleet-desktop package:dir
pnpm --filter @dotobokuri/fleet-desktop verify:package
```

Verify shell-only ASAR contents (bundled `dist/screen/` documents `index.html`, `popup.html`, `browser-window.html`, `dist/preload/screen.cjs`, passive entry assets, Node manifest), absence of embedded Console/Node payloads, Electron architecture, and required fuses. Run packaged-live tests against the actual artifact on its native OS. Use `package:release` evidence only when signing credentials, signing/notarization or platform signature checks, and release verifier chain all pass.

## Platform matrix

- **macOS:** hidden-inset titlebar, dock identity, app menu, close-without-quit, signed/notarized release.
- **Windows:** titlebar overlay/theme sync, tray hide/show, hidden-window update dialog, ConPTY path, Authenticode. Verify on Windows.
- **Linux:** tray lifecycle, desktop integration, architecture, checksum/GPG release evidence. Verify on Linux.

Mark every unrun native row `[Unverified — requires <OS>]`; cross-platform unit fixtures do not replace live native evidence.

## Owned empty-lock recovery dialog

Read this only to start Desktop on a run's own empty Console lock so the native recovery dialog can appear. The [launch gate](setup.md#launch-gate) still refuses that lock: preflight exit 20 does not start its command. This section adds no flag to `desktop-preflight.mjs` or `launch-owned-desktop.mjs`, no general allow-lock, and no deletion of a lock. It does not call the product's lock recovery, and it does not signal a lock pid.

Use an absolute, whitespace-free owned `--run-dir`. Claim it with `isolated-env.mjs` while `<run-dir>/console/console.lock` is absent (`--check` does not record ownership), then create that file with 0 bytes. Do not replace `owner` or `console.lock` afterwards. The console directory (mode `0700`) and regular lock file (mode `0600`) must both be owned by the current user and must not be symbolic links. `<run-dir>/console/update-progress.json` must be absent at start; only after the recovery dialog is visible may an owned update-progress file be added there to observe the product's `active_update` refusal.

`--record-sentinel` starts one owned Node process and writes `<run-dir>/owned-process.json` without touching the lock. The helper verifies the exact fixture and recorded sentinel identity. Failed proofs or any other preflight blocker — an occupied CDP or inspector port, an existing Desktop for the worktree, or a user/inherited Fleet slot — exit 20 without starting Electron or changing the lock. Stop only the recorded owned sentinel when the run is over.

```bash
node <worktree>/.claude/skills/console-e2e/scripts/launch-owned-lock-dialog.mjs <worktree> \
  --run-dir <owned-run> --record-sentinel
node <worktree>/.claude/skills/console-e2e/scripts/launch-owned-lock-dialog.mjs <worktree> \
  --run-dir <owned-run> --cdp-port <cdp-port> --inspector-port <inspector-port> --dry-run
```

For launch, replace `--dry-run` with `--` followed by the complete allowlisted `env -i` command from [Setup](setup.md#preflight-and-ownership), using the same run and ports. `FLEET_CONSOLE_DATA_DIR` must equal `<run-dir>/console`. `--dry-run` takes no command and starts no Electron.

For this fixture, the expected recovery dialog precedes startup completion. After recovery, confirm the bundled-screen `fleet-desktop://app/` target (or the owned loopback `/console/` target on legacy `0.49.x`). Cancel and product refusal both leave the lock and start no Console; record the action and observed dialog to distinguish them.
