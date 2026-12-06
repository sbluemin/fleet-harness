# Browser fallback — Fleet Browser

Use `mcp__fleet-browser__*` only when [agent-browser](agent-browser.md) cannot run here. Record the agent-browser error and affected scope before switching. A failed product assertion is not a reason to switch drivers, and a permission denial is not permission to route around it. Fleet Browser is this Objective's Browser pane, not the Electron application under test.

## Connection and ownership

1. Inspect `tabs_context` before navigation. Create a fresh tab with `tabs_create`, record its ID, and pass that ID explicitly afterwards. Existing tabs belong to the user unless explicitly assigned to this run.
2. Navigate only the owned tab to the isolated Console URL from [setup](setup.md). A loopback host is the machine where this browser runs; when that is not the Console host, reach it only by a route already approved for this run. Verify the final URL and loaded page, not just transport success. Do not import user cookies or point at the canonical Console.
3. Record host OS/architecture, browser engine, and actual display mode. The pane is visible, so never label its evidence headless; a claim that requires headless or pre-navigation instrumentation stays unverified on this route.

## Coordinate viewport changes

Keep the current width unless the check needs a different one. Before using `resize_window`, check the schema exposed by the connected tool, not just the source revision or PR status:

- **Space scope:** If that schema does not explicitly support tab-scoped resizing, or if you omit `tabId`, a resize applies to the space, not just the selected tab. Opening a new task-owned tab does not isolate its viewport. Agree on a turn with the other people or agents using the space, then resize, do the input and capture, and restore the previous viewport setting before yielding the turn.
- **Tab scope:** Only when the exposed schema explicitly supports tab scope, pass the recorded `tabId` of your own test tab when changing and restoring its viewport. Do not assume that selecting a tab scopes the call, and do not resize a tab you do not own.

[#2928](https://github.com/sbluemin/fleet-harness/pull/2928) documented the space-wide contract available at the time. The Fleet Browser objective `0bffbc22` (an objective reference, not a build revision) led to [#2950](https://github.com/sbluemin/fleet-harness/pull/2950), whose merged source adds a tab-scoped option. That merge does not establish which schema a connected session exposes.

After any actual width change, including restoration, observe the page again before using coordinates or capturing evidence. Layout and target positions can shift, so do not reuse earlier coordinates or treat an earlier screenshot as evidence of the new layout.

### Plan viewport checks on owned fixtures

Use an isolated test space with task-owned tabs only, and run the tab-scoped cases only if the connected schema supports them. Record the build revision, tool schema, and baseline pane content size and page viewport size in CSS pixels (for example, `window.innerWidth` and `window.innerHeight` via read-only inspection of each owned test tab). Re-measure the pane and pages after setting and clearing each override, and after each pane resize. Response `preset` is not evidence of the effective size.

- **[Color scheme only](https://github.com/sbluemin/fleet-harness/pull/2950#discussion_r4813079595):** With the target following the pane, set only its color scheme and resize the isolated pane. Check that the page width still tracks the pane; clear the color override and repeat the size check with another pane width.
- **[Desktop restore in a mobile space](https://github.com/sbluemin/fleet-harness/pull/2950#discussion_r4813079601):** In the isolated fixture, set the space to mobile and record the resulting viewport sizes of the target and an owned sibling. Request `desktop` for the target alone. Check that the target's actual width and height follow the pane and that the sibling's actual dimensions stay at the mobile baseline. Observe the sibling only; do not change it individually. Restore the fixture to its original settings and re-measure.

These are review hypotheses, not VM reproduction results. If the fixture is unavailable, the tab scope is not exposed, or the measured result disagrees with the expected one, record that as such; do not substitute a resize of a person's space or tabs.

## Observe and interact

- Use `read_page`/`find` for fresh references, `computer` for real pointer/keyboard input and screenshots, and `form_input` for supported form controls. Read each tool's schema rather than assuming agent-browser syntax. When `capture` returns a file and that image is evidence, copy that exact file at once into the objective evidence directory — or the session scratchpad when the run has no objective — and cite the copy. The returned path is not the citation; do not copy its directory, and do not invent a path for an image the tool did not write to a file.
- Use `javascript_tool` for read-only DOM/state/geometry inspection, not to replace the interaction under test with DOM mutation or synthetic `.click()`.
- Use filtered `read_console_messages` and `read_network_requests`. Capture a baseline before acting and distinguish new entries on a repeat run; the tools do not promise a clear operation or complete socket/rejection capture.
- An accepted input call does not prove the UI received it; confirm with a screenshot or visible postcondition.

### Check cursor alignment

If a cursor appears offset, compare the rendered tip (not the label or the overlay box) with a known point in the page. For the same observation, record docked vs. detached, the viewport request and its scope (for example, space `mobile`, explicit `375×812`, or tab `mobile`), the effective page viewport and page/stage bounds, and the origins, units, and scale for each surface. A mobile page size is in CSS pixels, not the native window size in DIP. Include zoom, device or capture scale, and any stage offset or letterbox when converting the tip and the page point to the same origin and unit. Do not pair geometry from one layout with a capture from another.

If the points agree, the offset did not reproduce in that scene; do not patch the transform on suspicion. If the geometry is missing or the points differ, treat the screenshot as a lead and confirm the mismatch on a matched scene before classifying it as a defect. A screenshot alone does not establish a defect, a fix, or OS pointer-event delivery; judge input separately from cursor appearance.

## Cleanup

Close only recorded owned tabs with `tabs_close` on success and failure, then confirm their absence with `tabs_context`. Do not close the Browser pane, pre-existing tabs, or tabs owned by `console-handoff` or `product-proposal`. If the connection prevents cleanup, report the remaining tab IDs. Stop the owned isolated Console as [verification](verification.md) describes.
