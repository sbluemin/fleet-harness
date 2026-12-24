# Diagnosing what changed

## Pointer target preflight

A successful click did nothing below the fold. Scroll into view, refresh the target after rendering, and compare its `getBoundingClientRect()` center with `document.elementFromPoint(x,y)` in viewport CSS pixels. A child is fine; an overlay, a WebGL canvas or another row explains a miss. Scope repeated controls to the intended article. Check the resulting event and committed state. For a moved anchor, test both new and old locations; a correctly painted object can retain yesterday's hitbox.

Menus render in portals, so a container count missed them. A mounted node can also be hidden. In [#3303](https://github.com/sbluemin/fleet-harness/pull/3303), a 360px layout check missed a keyboard bug: focus stayed on the trigger because the menu was still `visibility: hidden` when `.focus()` ran. Open the popover by keyboard, check `document.activeElement` as soon as the menu appears, then check where the first arrow key moves focus. Read visible trigger and menu rectangles in one frame, including submenu edges, clipping and scroll. For a long list, check actual drawn rows and the last reachable row. If order matters, trace `pointerdown`, focus, key, click, blur and target in capture phase before changing code. A synthetic click skips part of that sequence.

## Activation and layout

- A fresh window can stack commissioning, tours and a newly opened dialog. Inspect the top layer after each dismissal, then check focus entry, Tab wrap, shortcuts behind the modal, Escape and focus return. A direct URL skips entry bugs: for The World, check the experiment setting, use **Enter The World** from the palette and look for the stage. A `409` at entry is not a stage measurement.
- After a click, ⌘K alone didn't switch `:focus-visible` to keyboard mode. Compare click → shortcut with Tab → `document.activeElement.matches(':focus-visible')` → shortcut.
- A 390×844 browser still tested the desktop UI. For desktop theme controls use `/console/settings?section=appearance`. For [Fleet Mobile](mobile-shell.md), rotate the simulator or emulator and check the visible panes and theme in the native app. Browser width and DOM attributes can't verify them.
- In [#2955](https://github.com/sbluemin/fleet-harness/pull/2955) resetting Fleet zoom helped. Non-default zoom exposed a CSS pixel vs DIP mismatch. Compare saved zoom, OS scaling and actual input separately: a replay didn't establish a native macOS click.

A rapidly growing composer appeared stuck at 80 px because the sampling `requestAnimationFrame` ran before the frame that applied the `ResizeObserver` update. Record the height frame by frame and again 200 ms after the input (`settled_200ms`). Compare the sequence with that later reading to distinguish a delayed resize from a persistent limit.

## Measure from the source

Record the revision, fixture, action and the actual value from the relevant field, event or image. A page mock is not a server event; an answered question is no longer the same seed. For storage, create via the reader/writer path rather than localStorage overwritten by hydration. Follow one record through edit, reload, restart and removal. For pagination cross the page boundary, checking gaps and duplicates. A silent hang, early close and overlapping replies stress different reconnect paths. For ConPTY, compare the toggle under repeated resizes on Windows itself.

## Compare before and after

Before editing, pick the counts and request sources to compare. Check each in the [seed](seed.md) and save its first reading on the original build. We had baselines for 1, 3 and 6 ships but missed 4 (English titles) and 10. A taskforce reply mentioning an Objective didn’t put it in the activity list. Check for a row you can open: `taskforce-activity-panel.tsx` filters by `requestSource.kind === "taskforce"` and matching `requestSource.taskforceId`.

Save the first frame before retrying. Distinguish first navigation in a new browser from first boot of a data slot. Match the original build, state, input, viewport, DPR, zoom, theme, language and relevant neighbors; rebuild and repeat on the target. Compare the inverse too. If the baseline never showed the problem, report that rather than calling it fixed.

Before comparing apps, check that both builds can replay the same event. A real turn on one side and a synthetic event on the other aren't a matched pair. Before stopping either server, pair baseline and candidate evidence by scenario and flag gaps. Report rig-only results separately from app passes. In The World, we checked gifts and saves in the app. With camera, gaze and time fixed on the 3D rig, all 24 pairs matched in pixels and shader inputs. The Tori error was verified only on the rig: the baseline server was already down.

A menu capture once showed the previous state because the sender had clicked but the receiving view still showed the old label. For an after-state screenshot, wait for the expected text to appear on the receiving side and check it in the saved image.

After entry or resize, wait for the destination layout and a visible landmark to settle. On Admiral’s planning stage, `is-revealed` appeared during entry. Even in `talk`, shrinking the window faded both ships while their plates still reported opacity 1. For a two-ship plan, poll on animation frames for `.admiral-stage-root[data-phase="talk"]` with both `.admiral-stage-ship-plate` rectangles in view and stable across frames. Check computed opacity is `1` on each plate **and** its `.admiral-stage-ship` parent. Widening moved them without a fade.

For a brief effect, start recording before the trigger or capture at a visible onset signal. Inspect the **saved** frame for the cue: a selector wait can finish after it vanished. A headless reconnect can change target or size; compare actual PNG dimensions and content with the capturing page's CSS viewport and DPR. Compare detached previews by **content** size, not outer frames. For transparency include realistic content behind it; for crowded 3D scenes include the same neighbors. A convenient FPS scene can hide the visibility bug.

For a flash on focus return, start tracing before you switch windows. Use real OS clicks to switch to another window you own for the test and back to the same Objective. Confirm `document.hasFocus()` goes true → false → true. Compare clips and per-frame position, opacity and width from the first returning frame on both builds. Switch Objectives normally as a control: the intended entry animation should still play with motion enabled. In [#3328](https://github.com/sbluemin/fleet-harness/pull/3328), synthetic events missed the replay. Before the fix, the detail shifted 18 px and faded out and back, and the Flow dock went 620 → 0 → 620 px. Afterward the detail stayed put and opaque and the dock stayed at 620 px.

When a recording dropped frames under load, we compared stills at the same transition times. With motion enabled and the Commodore’s Objective list open, run this in [Fleet Browser](fleet-browser.md) to pause both fades and both moving titles together:

```js
const panel = document.querySelector(".commodore-objective-panel-stage");
panel.querySelector(".side-bar-cluster-row-main").click();
await new Promise(requestAnimationFrame);
const motions = panel.getAnimations({ subtree: true }).filter(a =>
  a.id === "panel-title" ||
  (a.transitionProperty === "opacity" && a.effect.target.matches(".panel-fade")));
for (const a of motions) a.pause();
await Promise.all(motions.map(a => a.ready));
window.seekPanel = ms => motions.map(a => {
  a.currentTime = ms;
  const el = a.effect.target;
  return [a.playState, a.currentTime, getComputedStyle(el).opacity, el.getBoundingClientRect().top];
});
return window.seekPanel(120);
```

Expect four paused animations. Capture at 120 ms, run `return window.seekPanel(200)` and capture again, then reload. Compare computed opacity and title position at each time. The clock includes the incoming fade’s 90 ms delay. These stills can’t show smoothness.

When motion itself is an Objective acceptance criterion, capture one short `fleet-record` clip through the transition during final verification. After checking it, seal the clip with `result_seal` and attach it to the mission. A 0 px shift of adjacent text measures stability, not how smoothly the new row appears. If recording is unavailable, report that gap.

Decode the saved clip and check the frame count and duration against the recording response (`frames`, `durationMs` for Fleet Record). Look for the intended intermediate state, such as a panel edge between its start and end positions. Repeated endpoints can’t show how it moved. In one 0.3 s transition at 2× scale, separating capture from compression yielded 10 frames instead of 4. Neither count is a pass threshold.

Hash the original file bytes, not a re-encoded preview. For attached evidence, compare that SHA-256 with `sha256` in the board’s `evidence` response for the same result ID. Fleet Record stop and `result_seal` don't return a digest; if you can't read back the result, report the hash comparison as unverified.

In [#3237](https://github.com/sbluemin/fleet-harness/pull/3237) we missed a blank browser panel on opening and sidebar labels wrapping mid-slide. A settled frame hides both. On the first run, timestamp each step: click → browser chrome ready → page content first visible. Record native and DOM left-edge `x` values in that first visible frame and count lines per label throughout the slide. The ≤0.4 px difference and one line per label were observations, not thresholds.

## Compare FPS on a shared GPU

For web FPS checks use [Fleet Browser](fleet-browser.md). Follow the [matched comparison](../../console-performance/SKILL.md#compare-matched-runs) for alternating samples, host load and cleanup. Keep the camera fixed and avoid overlapping other rendering on the same GPU. Both builds hitting a 60 Hz cap says little about underlying workload. Report frame timing separately from workload counters.

For macOS focus-sensitive sampling, [with-owned-measurement](../scripts/with-owned-measurement.mjs) shares one lock per user across checkouts. With [S and R](setup.md#isolate-the-console) and a private scratch directory `T` (canonical absolute path outside R, mode 0700, no ACL), use an in-process probe. Its default export must await all work.

```sh
node "$S/with-owned-measurement.mjs" --run-dir "$R" --scratch-dir "$T" --module "$T/probe.mjs"
```

`measurement_busy` (exit 75) means the probe didn’t start. The OS releases the lock when the process running the module exits, even on SIGKILL. Killing just the launcher can leave that process running.

## Compare against an approved mock

A full-page glance missed borders and adjacent column colors. Match viewport and theme, then compare header, footer, dividers, backgrounds and content region by region across the affected themes.
