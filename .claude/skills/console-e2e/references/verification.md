# Console observation and verification

Data a run needs before the first navigation (commodores, theaters, objectives) is seeded by [Seed an owned Console](seed.md).

## Plan visual evidence by affected scene

For a theme or presentation change, start with what the user must be able to read or see. For each affected criterion, record the theme, UI state, content to seed or reveal, rendering branch, and the text or controls that must be legible. Name the planned capture for each selected scene and link the actual capture to that criterion after the run. For example, to judge question-card contrast in the light theme, plan a populated card with its title and choices visible; an empty standup only shows the empty state.

For a display-size or aspect-ratio claim that compares a Desktop preview card with its detached source, use [Compare a preview with its detached source](#compare-a-preview-with-its-detached-source).

When what shows through translucent UI can change legibility, choose a scene with representative content visible through it and the hardest-to-read relevant foreground state. For example, plan for an unfocused name tag against bright snow, or caption buttons over an actual conversation rather than an empty window. Match that backdrop and foreground state across builds as in [Compare before and after](#compare-before-and-after). Skip this backdrop check for opaque UI when the backdrop cannot change the verdict.

For a 3D presentation change with both a performance comparison and a visibility claim, decide whether the planned performance view shows what users need to see well enough to judge the change. If it does, use that view for both; otherwise, plan an additional representative user view for visibility. Pair before/after captures from that additional view only with each other, following [Compare before and after](#compare-before-and-after). Compare performance numbers only between runs with the same fixed performance view.

When nearby characters can change a 3D visibility verdict, capture the affected user view with the targets and relevant neighbors rendered together. For each target, judge separately whether the viewport edge cuts it off and whether another character obscures it; note the edge or the obstructing character in the capture. A targets-only scene is a useful control, not evidence for the crowded view.

Group variants that share the relevant rendering and styling. If approval types use different affected renderers, layouts, or styles, select a representative of each affected branch; a capture of one type does not establish the others. Select only combinations that could change the verdict, not every theme × state combination.

If parallel changes can affect the same scene when combined, plan to inspect the affected combination in a capture from the integrated build containing those changes, following [Final-build evidence](setup.md#final-build-evidence). Separate branch captures do not show the interaction. This is a targeted integrated check, not a new sweep after every squash.

## Observe, act, observe

1. Capture the target route, accessibility snapshot, console/errors, and relevant network evidence before acting: `snapshot -i`, `errors`, and `console` on agent-browser/CDP; `read_page`, `read_console_messages`, and `read_network_requests` on Fleet Browser.
2. Perform one meaningful action per command. Re-snapshot after navigation, rerender, dropdown, or dialog changes; refs are short-lived.
3. Probe the smallest DOM/state fingerprint that distinguishes success from failure, read from its source as in [Measure from the source](#measure-from-the-source).
4. Reproduce both directions for switch or persistence bugs.
5. Capture a screenshot only when spatial evidence matters.
6. After submitting input, compare each value you entered with what the screen then shows (the field, the list row, the detail view). A missing or altered value is a finding even when the action reported success.

Interpret evidence in this order: page errors/rejections, DOM presence and size, WebSocket churn, console/network symptoms, screenshot. A missing React tree, zero-sized layout, and closed-socket flood are different failures.

## Verify actions after moving an anchor

When a scene object or location serves as an anchor for an action, verify its new rendered position separately from the action's outcome. Trigger each affected action in scope through its supported path and compare the expected new destination or effect location with the one actually reached or used. A screenshot of the moved object can pass while a gathering action still sends characters to the old spot. Record the trigger, expected and observed locations, and evidence for each verdict. For a non-visual outcome such as spatial audio, use evidence from the relevant output during the action (for example, an audio capture from known listener positions); a still image cannot establish it.

Use the old coordinates or value as a search clue to find candidate references. Check what each reference controls; a matching number is not a reason to replace it, and a search result is not runtime evidence.

## Measure from the source

A reported count, visibility verdict, entered value, or seeded state is only as good as the place it was read from. For each one, record the source (DOM query, accessibility snapshot, API response field, screenshot) and the time, and check it against a second source before reporting.

- **Scoped counts.** A query scoped to a container counts only what renders inside it, and Console portals some controls away from the panel they belong to (a panel's tab buttons and their badges can render in a toolbar outside the panel's container). When a scoped query returns 0 or disagrees with the screen, repeat it document-wide and compare it with the accessible names in the snapshot and with a screenshot. Report the value they agree on, or the disagreement.
- **Mounted is not visible.** A non-null `querySelector` proves only that the node is mounted. Closed menus and popovers often keep their children mounted under a `[hidden]` or `display: none` ancestor, and the child's own computed style still reads visible. Judge visibility from all of these: no ancestor that is hidden, `display: none`, `visibility: hidden`, or `opacity: 0` (`el.checkVisibility({ opacityProperty: true, visibilityProperty: true })`); the rect, viewport, and `elementFromPoint` check of [Pointer target preflight](#pointer-target-preflight); and a screenshot. Report presence and visibility separately; for a visual claim, exercise and record the relevant reveal action (including hover or keyboard focus where applicable) and inspect the revealed layout in a screenshot. On Desktop, read these values from the owned renderer first, as [Evidence order](desktop.md#evidence-order) directs.
- When verifying that an element’s size or aspect ratio has been restored, compare its settled rendered width and height with the expected size or ratio, using the pre-transition measurement only under comparable conditions (such as the same viewport); returned content, resumed playback, or intrinsic video dimensions alone do not verify the card’s layout.
- **Scrollable lists.** For row readability or end-of-list reachability claims, use the affected screen with enough representative rows and content to exercise the constrained layout. For readability, check how much space representative rows actually occupy and whether the text or controls they are meant to show are clipped or overlap. For reachability, use supported user scroll input in the intended container and confirm that the last expected item comes into view; a direct DOM scroll does not prove the user path.

  For example, a mounted card with positive height still fails the readability check if its required metadata is clipped, while a compact one-line row passes if its intended label is legible. A virtualized list can pass the reachability check even if the last item is not initially mounted, as long as user scrolling brings it into view.

- **Product path or fixture path.** Name which component produced the value. A [page-fetch mock](agent-browser.md#mock-page-api-responses-before-navigation) or durable fixture can change what renders. For example, Objectives projects top-level agent Objectives by default (the record selection in `runtime/fleet-core/features/objectives/host/store.ts`), so a mock that hides an Objective from Objectives also changes which conversation body and composer render for it. Label values from a changed path as fixture-path evidence, and identify what the product renders by default for the same state before claiming product behavior.
- **Consumable seeds.** Some seeded states end when exercised: answering a Commodore ask or a use-request card, dismissing a notice or hint, sending a queued message, accepting an update. Before such an action, read its source state (for a Commodore ask, `state.asks` in `POST /api/v1/commodore/state`). Prefer a check that does not consume the state, such as making a selection and reading whether the submit control becomes enabled, without submitting. When the consuming action itself is under test, run it after the measurements that still need the state, or prepare the re-seed path first. Record each re-seed (time, reason, preceding action), and after it re-measure any value that was read while the state was gone.

## Pointer target preflight

Before real pointer input, especially near rails, captions, floating panels, or overlays, establish that the intended control receives the planned coordinate:

If more than one control matches by name, use a fresh snapshot to narrow the candidates to the intended screen region (such as a panel, row, or dialog). If that still does not identify exactly one control, stop before sending input rather than taking the first match. Once the target is clear, use the checks below and [measure the expected effect of that control](#measure-from-the-source). If the effect differs from what you expected, observe the target and state again before retrying.

1. Confirm the actual viewport and scroll position, visible overlays, and settled layout with a fresh snapshot and screenshot when spatial evidence matters. Use [Fresh-window chrome preflight](#fresh-window-chrome-preflight) when applicable. Do not reuse coordinates after scrolling, resizing, rerendering, or a transition.
2. Resolve the current target and inspect its center with `elementFromPoint` in the same document and viewport coordinate system as `getBoundingClientRect`. For example, with `target` set to the intended control:

   ```js
   const r = target.getBoundingClientRect();
   const x = r.left + r.width / 2;
   const y = r.top + r.height / 2;
   const inViewport = r.width > 0 && r.height > 0 &&
     x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
   const hit = inViewport ? document.elementFromPoint(x, y) : null;
   ({
     viewport: [innerWidth, innerHeight], scroll: [scrollX, scrollY],
     rect: { x: r.x, y: r.y, width: r.width, height: r.height },
     point: [x, y], inViewport,
     hit: hit && { tag: hit.tagName, id: hit.id, class: hit.getAttribute('class') },
     reachesTarget: !!hit && (hit === target || target.contains(hit)),
   });
   ```

3. If the center is outside the viewport, the hit is null, or another control/overlay receives it, **do not click or attribute the result to the intended control**. Preserve the target/occluder evidence first. Resolve expected obstruction only through supported UI actions, or scroll the target into view, then refresh the snapshot and repeat the hit-test. Do not remove overlays, force-click, or use DOM `.click()` to bypass them. If testing a visible non-center point, record and hit-test that exact point too; do not silently substitute it for a center-click claim. Unexpected obstruction may be a product defect, not a required workaround.
4. Send real pointer input at the checked point using the selected driver and inspect the resulting target/event and state. If the driver's click chooses a different coordinate, check that coordinate instead. A passing hit-test is a precondition, not proof of a usable click, focus, or completed transition; synthetic DOM activation remains handler-diagnosis evidence only. For an owned Desktop claim needing the system cursor, see [OS mouse input](desktop/os-mouse.md); posting is not reaction evidence.

## Verify popover and submenu placement

When verifying a layout or styling change to a popover with a fixed-position submenu, check the revealed placement, not just the closed popover or its backdrop.

1. In the affected scroll and viewport state, open the parent popover and then the submenu through their supported controls. Capture the open state and confirm that both surfaces are rendered on screen; mounted nodes alone do not establish visibility (see [Measure from the source](#measure-from-the-source)).
2. Name the intended anchor and alignment (for example, the trigger row's right and top edges, or an inset from the viewport), including any expected flip or clamp at an edge. Once the layout settles, record the viewport size, page scroll offsets, and offsets of any relevant scroll container. Compare the expected edges with the measured popover and submenu edges in one coordinate space, such as viewport-relative CSS pixels from `getBoundingClientRect()` taken in the same state. Do not mix document or screenshot pixels with viewport-relative values, or reset scroll just to make the comparison pass.
3. Record expected and actual placement and whether the open menu is clipped by a boundary or covered by another surface. Inspect the capture from that same state even if the rectangles align: matching coordinates do not establish that the whole menu is visible.

## Event contracts: record the sequence before changing code

When a fix turns on **which** event fires, in what order, or at which target, log the real sequence first. The specification and the engine disagree often enough that a listener placed by reasoning can silently never run, and the symptom — nothing happens — looks identical to a wrong fix. Record type, pointer id, and coordinate, install in the capture phase so nothing is missed, and read the order rather than the outcome:

```js
window.__ev = [];
const rec = (name) => (event) => window.__ev.push(`${name}#${event.pointerId}@${Math.round(event.clientX)}`);
for (const name of ["pointerdown", "pointerup", "pointercancel", "gotpointercapture", "lostpointercapture"]) {
  window.addEventListener(name, rec(name), true);
}
document.addEventListener("lostpointercapture", rec("doc-lost"), false);
```

For example, Chromium fires `lostpointercapture` at the **document**, not at the element that held capture, and defers it to the next pointer event; it also ends the first touch pointer the instant a second finger lands, so a terminal event that looks like another pointer's carries the drag's own id.

Drive input the interaction actually uses. When the browser driver cannot produce it — multiple simultaneous pointers, for example — send it over the page's CDP session (`Input.dispatchTouchEvent`, `Input.dispatchMouseEvent`) rather than dispatching synthetic DOM events, which reproduce neither pointer capture nor gesture arbitration. A touch-device claim (`pointer: coarse`, `hover: none`, touch detection) also needs that emulation held for the whole scenario and confirmed after every reload and resize: use the [coarse pointer and touch holder](cdp-input.md#coarse-pointer-and-touch-holder). A key-specific claim uses the [single-key helper](cdp-input.md#one-key-press).

## Preserve the first reproduction capture

Before attempting an intermittent or first-entry visual reproduction, reserve a unique absolute path outside the worktree for the first capture that shows the symptom. For example, start with `<evidence-dir>/<run-id>/first-repro.png`. If a path already exists, choose a new one before saving. Link the original in the run notes as soon as it is captured. Save retries to their own paths (for example, `retry-02.png` in that run directory), and have comparisons read the original without writing over it; save any comparison output separately, such as `comparison-01.png`.

When first entry or startup may matter, record two conditions separately for each capture: whether the browser session was fresh and whether the server was already running or cold-started for that attempt. Verify a claimed cold start from server startup evidence, such as the owned process's launch log. A new browser session alone is not evidence of a server restart. Mark either condition as unknown if it was not verified.

## Capture short-lived visual states

1. **Prepare before the trigger.** Name the expected visible cue (such as the bubble text or a specific phase of an effect), where it should appear, and the signal that indicates its onset. In the selected, owned target, arm a supported read-only observation if available and have capture ready. Choose the technique for the expected window and driver: prepare a still capture for an immediate follow-up, or start supported recording before the trigger if a tool round trip could outlast the scene. For agent-browser recording, check the installed workflow and [re-establish the baseline and diagnostics after recording setup as needed](#fresh-window-chrome-preflight).
2. **Keep the signal and frame close.** Trigger the normal action. For a still, capture at the onset signal without intervening diagnostics; for a recording, inspect the saved frames around that signal rather than relying on a thumbnail or frame count. Record the signal and the capture from the same attempt, with their times or observed order and the file or video frame offset. A selector wait can return before the intended pixels paint or after the cue is already fading; it and the capture need not be one command, and batching them does not guarantee the intended frame.
3. **Judge the saved frame.** Open the saved image or video frame and compare it to the expected cue. Mark **captured** only when the intended scene is visible in that frame. If the scene was missed, mark **not captured** and note whether the signal was seen and what the frame showed (or why no usable frame was saved). A successful wait or save is not visual proof; conversely, a missed capture does not prove the UI never appeared. Lengthening, freezing, or slowing the effect changes the observation: label that run diagnostic, not evidence of the original timing or a successful capture at normal speed.

## Validate headless PNG evidence

For an **owned headless browser page**, keep the same driver/CDP connection through setup, observation, and capture when possible. Reattaching to the same page does not establish that the earlier viewport, emulation, or scene still applies.

1. Define the intended CSS viewport, device pixel ratio (DPR), capture region/mode (viewport, crop, or full page), expected PNG pixel dimensions for that mode, and text or visual landmark that must be visible.
2. Before capturing, verify the intended page and read the actual CSS viewport and DPR from the connection that will take the PNG (for example, `innerWidth`, `innerHeight`, `devicePixelRatio`). After any reconnect or handoff, reapply needed settings and verify them again on the new connection. Confirm the relevant scene or target frame has rendered. Check focus or visibility only if the scene depends on it. Do not reuse observations from the earlier connection.
3. Read the saved PNG's dimensions and inspect the image itself for the expected text or scene; a matching DOM or file size alone is not enough. Record expected and observed values. If a required condition is wrong or unconfirmed, exclude that PNG from the verdict and recapture after rechecking. Keep a rejected original separately if it is useful for diagnosis.

Focus emulation is only a setup aid for a page state that needs it. A solid-color image can be a diagnostic clue, not a universal rejection test. Neither establishes actual app/window focus or performance; Desktop native claims still follow [Desktop evidence order](desktop.md#evidence-order).

## Compare before and after

When verifying a fix for a visual defect cited in a report or proposal, link the original and identify the scene and the visible symptom to look for. On the unedited baseline, replay that scene and check that the reported defect is actually visible. A matching pair from a different scene does not establish reproduction. If the defect is not observed on the baseline, record it as **not reproduced**, note what was tried and what was missing, and do not use those captures as evidence of a fix. If the baseline was not exercised, report reproduction as unverified.

Leave enough information for another verifier to replay the baseline: the build version or revision, starting state, steps in order, and a link to the evidence with what it shows. Where applicable and available, record the scene or fixture seed, target ID, location, camera and target coordinates (with their coordinate space), and zoom. Mark relevant unknowns and give an available fallback, such as a stable landmark, a setup link, or a framing reference. If a missing detail prevents replay, name the blocker rather than guessing.

Establish that the captures form a valid pair before interpreting the diff. Name the variable under test and match the other conditions:

- **Across builds:** Reproduce the same starting state and replay the same input sequence on both builds. Confirm the actual trigger reached the intended target on each build; matching the trigger does not require matching the resulting appearance.
- **Within one build:** Change only the state under test (for example, off-target versus hovering the target). Confirm the intended trigger is absent or present at the corresponding capture, rather than requiring both captures to show the revealed state.
- **For either pair:** Record the trigger or state evidence for each capture, the target ID and scene/fixture seed where applicable, and the action history in order. Match the viewport, theme, and framing (such as scroll, camera, and crop); do not adjust the output under test just to make it look the same. If a required condition differs or cannot be confirmed, exclude the pair from the verdict and recapture under matched conditions.

When nearby characters can change 3D visibility, use evidence tied to each captured frame to confirm the relevant neighbors match in position relative to the targets (in scene space, not on screen) and in movement state (for example, patrol phase). The same seed or headcount does not prove that the same formation was replayed. If the layout or movement state differs or is unknown, exclude the pair. If the baseline attempt never reproduced the reported crowded scene and symptom, report **not reproduced** even if another scene passes. If the baseline reproduced them but the fixed build has no matching capture, leave the fix **unverified**.

If camera behavior is under test, match its starting state and inputs, then observe the resulting framing without forcing it to match. Holding characters in place is optional: use it only as a confirmed isolation method in the owned run, and report the held scene separately, not as evidence that a moving scene was replayed.

Only then classify the differences. Report a difference as an effect of the change only when evidence links it to that change, even if it appears outside the target region. Hold the pass verdict if another difference is unexplained. For a CSS difference, compare the rule order in the CSS actually loaded by each build, inspect the affected element's computed style, then cross-check the matching selectors that overlap on the relevant properties. Those checks help trace the cause; an unchanged computed style alone does not establish a rasterization cause, and the investigation does not relax an existing `0px` criterion.

## Compare a preview with its detached source

- **Measure what is displayed.** Record the actual content width and height of each task-owned window, not its outer frame. Separately record the rendered width and height of the preview inside the card and of the source region if it does not fill the detached window. Record units, zoom, and display scale; intrinsic stream dimensions are not displayed dimensions. Use [Window size](desktop/setup.md#window-size) for each window's own `minimumSize`; the main window's minimum does not apply to the detached window.
- **Compare the same scene.** When the claim needs OS pixels, follow the [window size and occlusion safeguards](desktop/setup.md#window-size). Prefer one scoped capture of both owned windows showing the same scene at the same moment, only if they are unobscured, do not overlap, and no unrelated screen content is included. If that cannot be done safely, do not force the shot or manipulate other windows. Use separate scoped captures only if the same scene or frame can be confirmed and the claim does not require simultaneous display; otherwise leave the unsupported part unverified.
- **Reuse only matching evidence.** Apply the [matched-scene conditions](#compare-before-and-after). Reuse a baseline only for the build it records, when the scene and scale match the claim and the evidence actually shows what is needed. It does not replace evidence for a different build. Hash equality alone does not verify displayed size or ratio, image quality, or input behavior.

## Compare against an approved mock

When the work implements an adopted proposal or mock, capture the mock and the built screen at the same viewport and theme and compare them region by region: header and footer, dividers and borders, and the colors of neighboring columns. A single full-page glance misses these edges. Report each region's result, not one overall verdict.

## Plan activation paths by starting state

Before measuring an activation flow, including non-modal surfaces, list its starting states and target control. For each state, check whether another surface covers the target or blocks pointer input; record the covering surface and starting focus. Use a screenshot and [Pointer target preflight](#pointer-target-preflight) to plan and verify each pointer route.

- Verify pointer and keyboard activation paths where available. Keep the requested starting state intact: closing a covering surface or moving a panel creates a separate control case, not evidence for the covered state.
- When pointer input cannot reach the target, measure through an available user path such as Tab/Shift+Tab followed by Enter or Space as supported. Record the focus origin and actual keys. If no supported path reaches the target, report the block rather than forcing activation.
- `:focus-visible` follows the last input modality. After a mouse click, a modifier shortcut such as ⌘K does not switch the page to keyboard mode, so a focus-ring defect that needs keyboard mode stays hidden. When the claim depends on it, first press a non-modifier key such as Tab, confirm `document.activeElement.matches(':focus-visible')`, then send the shortcut; run the click-then-shortcut sequence as its own case when the user reported it.
- Programmatic `focus()` followed by a key is supporting activation-handler evidence only, not proof of normal keyboard reachability or visible focus. Do not remove `inert`, disabled state, focus traps, or pointer blocking to make the scenario pass.
- Report what each route proves, what remains unverified, and what is not applicable. Keyboard activation can establish the resulting reveal or surface reuse, but not the covered control's pointer handler or hit testing. Mark pointer access not applicable only when intentional blocking is supported by design or implementation evidence; separate that intent judgment from observed behavior and record any untested handler separately. Report observed failures, such as focus hidden behind a covering surface, with their evidence rather than as unverified; judge separately whether they are product defects.

For each affected entry path, plan the starting screen and layout, any feature setting that controls availability and its required state, the supported user steps, and the intended destination (for example, a sheet or route). Include distinct [mobile entries](#narrow-viewports-use-the-mobile-layout) when affected. Before the main measurements, record the actual starting screen, layout, and effective setting in the owned slot; exercise the planned steps and record evidence that the intended destination opened, such as the visible sheet heading or the route with its expected content. A finished click or a direct jump in place of the planned steps does not establish that path. If entry is blocked, including by an approval requirement or a `409` response, record the blocker and leave the dependent measurement unverified rather than bypassing it.

For example, for a desktop-layout scenario that starts with The World closed, verify its experiment state in that scenario's owned slot, then use **Enter The World** from the command palette when that is the planned entry. Confirm the World stage is visible before measuring it; an enabled setting or a palette entry alone is not arrival evidence. This is a scenario-specific setting check, not a change to shared seed defaults or computer-use permissions.

## Desktop theme

To set a comparison theme in the browser Console's desktop layout, open `/console/settings?section=appearance` and choose the dark/light `button.theme-card`; `prefers-color-scheme` emulation is not a substitute for changing that saved setting. Check `html[data-theme]` against the rendered appearance. For persistence checks, also compare it with `localStorage["fleet-console.theme-hint"]` and `theme` from `GET /api/v1/settings/global` after reload.

## Narrow viewports use the mobile layout

The browser Console picks its layout from the viewport width, so a phone-width run such as `set viewport 390 844` never reaches the desktop conversation stage, rail, or chips. `initializeViewportQueries` in `core/client/src/integration/view-mode-store.ts` switches to mobile at `max-width: 767px` and back to desktop at `min-width: 832px`. Between the two widths the previous layout stays, and a page first opened there starts on desktop. Nothing stored on the origin overrides that width. An Electron renderer is always desktop, and the Fleet Mobile shell is always mobile. Before measuring at a narrow width, confirm which layout rendered, for example from `html[data-view-mode="mobile"]`, rather than inferring it from the width. The mobile layout also carries its own color mode as `html[data-mobile-scheme]` (`dark` or `light`), independent of the [desktop Console theme](#desktop-theme). Sidebar compact and mobile layout are separate states. For manual compact, use the sidebar resize handle; viewport-driven transitions still require the requested resize sequence.

In the mobile layout there are no bottom tabs and no drawer. Home lists every commodore (avatar, name, time and one-line preview of the latest message); its header holds the **Settings** button (opens the profile and settings sheet) and **+** (new commodore, new conversation, add Theater), and a dock at the bottom holds the shortcuts button, whose sheet reaches the plugin destinations (commodore, Objectives), then **Archive** and **More** (the plugin tools), and the search field, which opens the search screen. Commander sessions are not on Home: a commodore row opens that commodore's chat (a long press or context menu opens its settings and name-and-look actions), its header pill opens the commodore detail, a profile page with a round back arrow and overflow menu (**New session**, **Theaters…**), a large avatar, the name, an **Edit** pill (the same name-and-look sheet), and two cards of section rows (**Commander sessions**, **Log**, **Routines**, **Objectives**, then **Info** (description, intel and memory) and **Settings**), each with a gray status value. A row opens that section one level deeper, and the back arrow, the system back, and `window.__fleetMobileBack()` return one level at a time; on the **Commander sessions** screen, plugin attention items sit above one commander list for that commodore, including not-started, active, and completed rows. Rows that need the person's answer come first; within each set, higher progress comes first. There is no sort sheet or group selector. Selecting a row expands its three most recent commodore actions as non-clickable records and an **Open session** button; selecting it again collapses it. Archived completed objectives retain a separate collapsed entry below the list, including objectives without a commander session. Objectives have no chip or list on the phone: an objective's board is the **Objectives** tab of its conversation info screen, and an objective without a commander Objective opens on a chipless objective screen. **Open session** opens the Objective screen (back arrow, a pill that opens the conversation info screen, and the overflow menu), or the cluster's start screen when no root session exists; the back arrow, the system back, and `window.__fleetMobileBack()` return to Home, and the bridge returns `false` at Home. Settings detail is its own `/settings` route, and screens and sheets close through the browser back stack. When a desktop selector returns null at a narrow width, the panel has a different entry path in this layout. That alone is not a product finding.

When an affected surface has a different mobile entry, apply [Plan activation paths by starting state](#plan-activation-paths-by-starting-state) separately to that entry. For example, for the mobile profile and settings sheet, start at Home, use its header **Settings** button, and confirm the sheet opened before measuring its contents. Opening desktop settings or loading a settings detail route directly does not verify that sheet entry.

## Lifecycle, network, and storage changes

Use this only when the change touches state lifetime, a connection or retry path, durable storage, or the component that renders a record or log. Choose the representative inputs that exercise the changed mechanism, not a matrix of every state:

- **State lifetime:** trace one instance through creation, change, restore after reload or restart, and teardown (close, delete, archive, process exit). For each step, name the event the code actually waits on; a delay or `await` may also be covering a process exit or a late callback, so find what it resolves on before removing or relying on it.
- **Connections:** inject the failure the path claims to handle — a silent hang (no bytes, no close), an early close, and two failures at once — and note that independent timers or backoffs run out of phase. CDP offline emulation does not drop an already-open EventSource or WebSocket; fail the stream at its source or through the page hook and confirm in the instrumentation that it actually closed.
- **Moved records:** when a record or log is rendered by a different component than before, exercise the first page edge, a page boundary, and an entry cut off by it (a turn still in progress, a truncated input), not only a complete history. Compare the same entry before and after.
- **Durable state:** build fixtures through the current reader and writer, or from a fresh owned runtime, so files that must agree (for example state and its archive or revision) are written together. A guard that refuses an inconsistent pair is product behavior to report, not something to bypass with a fresh directory, a deleted archive, or a relaxed check. When restart or restore is the claim, a new slot is not an equivalent verification. For Desktop cookie-lifetime claims, use the [cookie fixture](desktop/setup.md#stopping-the-owned-desktop).

Report which of these inputs ran and which remain unverified. Promote one into the permanent suite only through the root test admission policy.

## High-risk browser boundaries

- For every modal, drawer, drop-up, or shared-state deck, verify initial focus, Tab wrap, Escape close, shortcut suppression behind the modal, [activation paths by starting state](#plan-activation-paths-by-starting-state), mutual exclusion, and focus return.
- Before a no-modal shortcut or chrome-changing scenario, follow [Fresh-window chrome preflight](#fresh-window-chrome-preflight); closing one dialog does not establish a clear input path.
- Create structural state through APIs or real UI actions. Do not seed store-managed collections in localStorage; hydration may overwrite them.
- Target destructive controls by article-scoped accessible name. WebGL can swallow loose hit tests; confirm selector accuracy before reporting a broken action.
- Windows ConPTY behavior must be tested on Windows. Record renderer, ConPTY toggle, resize stress, repeated frequency, page errors, and screenshots; mark it unverified elsewhere.

## Fresh-window chrome preflight

Use this before a chrome-changing scenario in a fresh isolated Console, unless the commissioning interaction itself is under test:

1. Finish browser/context setup, including video recording, before establishing the scenario baseline. `agent-browser record start` can recreate the page and drop page instrumentation. After recording setup or a reload, re-establish and verify pre-navigation diagnostics and take a fresh snapshot; do not reuse the earlier dismissal or refs. If the driver cannot restore diagnostics, use a fresh instrumented session without recording and disclose the recording limitation.
2. Seed commissioning before the first navigation through the [setup commissioning seed](setup.md#first-load-commissioning-state); do not dismiss the seeded layer through the UI. Assert no visible `[aria-modal="true"]` remains, and recheck after opening panels.
3. A layer that still appears after seeding is a finding: record which one and its key gap before dismissing it through its real control (**Skip**, or Escape where supported).
4. Establish only the Objective presentation the scenario needs. Open the relevant Objectives from the sidebar or the new session screen, then confirm the conversation stage shows that Objective. API-created records alone are not an open conversation.
5. With the route/layout settled and no visible first-run layer, capture the baseline, refresh the target ref, and click once. CLI click completion is not transition completion. Then inspect for a newly triggered dialog before continuing. Verify the inverse with the same state/transition checks.

If the click still does not apply, preserve the before/after snapshot, visible overlays, actual pointer target/event sequence, Objective presentation, and transition state before changing them. Report a reproduced product defect separately; do not turn an unproven guard or swallowed click into a required workaround. A clean control or a recording-induced reload does not establish the cause of an earlier, uninstrumented failure.

## Verify and clean up

Repeat the exact scenario and its inverse after the required build/reload or owned-server restart. Report observed values, not only pass/fail.

### agent-browser

Clear diagnostics, reload, repeat, then clean up. Before running, substitute recorded absolute paths and redeclare `ab()`. Confirm the owned directory's lock PID matches the process launched for this run; never run `stop` with an empty or guessed directory, and pass the same `--run-dir` that started the server.

```bash
ab --session fleet-console-e2e-20260725-a7c3 errors --clear
ab --session fleet-console-e2e-20260725-a7c3 console --clear
ab --session fleet-console-e2e-20260725-a7c3 reload
ab --session fleet-console-e2e-20260725-a7c3 wait --load domcontentloaded
ab --session fleet-console-e2e-20260725-a7c3 screenshot <scratchpad>/fleet-console-e2e.png
node <worktree>/.claude/skills/console-e2e/scripts/close-owned-session.mjs fleet-console-e2e-20260725-a7c3
node <worktree>/.claude/skills/console-e2e/scripts/isolated-env.mjs --run-dir '<owned-run>' -- node <worktree>/runtime/fleet-console/dist/cli.mjs stop
```

The `stop` above ends the runtime, not the run directory. After the last use, preserve the evidence and run its reclaim as [Run lifetime](setup.md#run-lifetime-and-reclamation) describes, recording what remains.

For Desktop CDP, close the recorded session with the same `close-owned-session.mjs`, then stop the app through [Desktop cleanup](desktop.md) instead of the standalone Console `stop`.

### Fleet Browser fallback

Record a new diagnostics baseline, reload the owned tab, read fresh page, console, and network evidence, and capture screenshots when needed. Clean up tabs per [Fleet Browser](fleet-browser.md), then stop only the verified owned Console with the `stop` command above.
