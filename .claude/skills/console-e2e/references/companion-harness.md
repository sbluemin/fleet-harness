# Companion overlay in a browser

Use this lane to inspect the same 3D actors, presentation and pointer-selection path as Desktop, without launching Electron. The local page stands in for the desktop background and window bridge. Its data comes from a fixed roster, not a running Console. No provider, account, Theater, or VM is needed.

## Open a private scene

From the target worktree with dependencies installed, choose an unused loopback port. For an Objective run, register the run and start the following command through the [isolated environment](setup.md#keep-the-real-home-out) with `--bin pnpm`; use the [browser driver](agent-browser.md) for captures. Do not start `fleet console` or attach the harness to a resident Console. Stop only the server you started.

```sh
pnpm --dir runtime/fleet-desktop exec vite --config vite.screen.config.ts --host 127.0.0.1 --port 41753 --strictPort
```

Before manually opening the scene with `agent-browser`, choose and record a unique session ID that matches the [driver's full session ID rule](agent-browser.md#load-the-contract). Use that exact ID for every browser command. After the first `open` attempt, follow the [owned-session cleanup and verification steps](agent-browser.md#cleanup) with the same ID on success or failure; a raw `close` success does not verify cleanup.

Open `http://127.0.0.1:41753/companion-harness/` (adjust the port if needed). The default data lives in `runtime/fleet-desktop/screen/companion-harness/roster.json`. For a side-by-side comparison use the same local roster file, not the same running state: choose the JSON file in the page. No credentials or network URL belong in it. Use the bundled roster for the reference sequence below.

## Reproduce and capture

1. Reset. With the pointer on the controls, locate A (Puff, idle) and B (Cloud, moving). Keep the whole scene and request count in view. Save the starting scene; a second frame or a short recording distinguishes movement from a static pose.
2. Move the browser pointer onto B, pause, then click the actor itself, not its name in a control. Look for exactly one **selection request** for `companion-b`. Click empty space on the simulated desktop: the count must stay at one. A passthrough change is not a selection. Save the observed ID and counts.
3. Reset, click **Arm on Hover** (호버 시 자동 재생), then hover over B until the replay result appears. **Replay Exit on 2nd** (둘째 위 이탈 재생) instead uses B’s current hit point without requiring you to chase it. The fake host reports an inside cursor on B; switching passthrough can produce an apparent DOM exit even though the host still places the cursor inside. Check that the exit alone does **not** re-enable passthrough, then click B. Capture the replay and its result. Moving the host cursor genuinely off the actor should restore passthrough. Reset once more: requests are empty and the A/B scene is reproducible.
4. For a presentation change, vary the relevant background, monitor size/scale, theme or language. Pick a commander and inject working, question or approval state; check the actor on the stage rather than just the controls. Record which combinations you actually saw, the revision, and any browser errors. Keep screenshots outside the worktree.

5. To compare gifts on a promoted actor, use the file picker to load a local JSON roster such as `{"commodores":[{"commodoreId":"gift-tori","label":"Tori","base":16},{"commodoreId":"gift-cloud","label":"Cloud","base":2}]}`. Under **Target Commodore**, choose Tori and capture the default look. Set **Gift / Hat** to **Gold Crown**; switch to Cloud and choose **Explorer Hat**. Switch back to Tori: both actors should still wear their own hats. Click **Reset Character Gift**: only Tori should return to its original appearance. **Default** removes the override; **No Hat** explicitly hides the hat. Capture the actors, not just the selected options. **Reset Scene** clears all gifts, as does loading a roster again, even if it contains the same IDs. Restore the bundled roster for the A/B check below. These gifts live only in the harness; no Console or saved World gifts are needed.

For the repeatable check, leave this dev server running. From the worktree root with `agent-browser` installed, run:

```sh
node runtime/fleet-desktop/scripts/check-companion-harness-replay.mjs --url http://127.0.0.1:41753/companion-harness/
```

The check opens its own headless browser session, exercises two reset/replay/selection rounds against the bundled roster, and closes that session. For a visual review, keep the direct interaction captures as well as the result.

A browser selection is evidence of an overlay hit and a bridge **request**. It is not evidence that a lower app received a click, that macOS delivered a real click to a moving actor or an inactive window, or that tray restore, real display placement, and packaging work. Leave those claims for separately authorized native verification. Machine-specific Console and VM instructions do not belong here.

## Stop and verify the owned run

After the last capture, have the launching session stop its Vite server gracefully. For an Objective run, keep the managed wrapper alive long enough to observe the command exit, then record that outcome and confirm no active wrapper markers (`.e2e-active.*`) remain in this run directory. An unused port or a dead PID alone does not establish that the wrapper completed or its descendants stopped.

If the exit is unclear or a marker remains, report shutdown as unverified. Record the observed exit evidence and remaining markers, and leave the run and its markers in place; do not delete a marker by hand. Follow [Run lifetime and reclamation](setup.md#run-lifetime-and-reclamation) for evidence preservation and any later reclaim.
