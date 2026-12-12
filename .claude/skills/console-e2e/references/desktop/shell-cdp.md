# Shell CDP

`agent-browser --session "$A" connect "$CDP_PORT"` attaches to the [test Desktop](setup.md). Use `tab`, `get url` and `snapshot -i` on that session. Popups can steal the active CDP target. Select the screen document by URL, not the first page: `fleet-desktop://app/` for bundled screens, a matching loopback `/console/` on 0.49.x. Detached Browser and `popup.html` are separate views.

Check Electron UA, screen origin, empty cookies on the bundled screen and the domain keys of `window.fleetDesktop` rather than dumping bootstrap data. Page code shouldn't see `process`, `require` or `ipcRenderer`. Recheck after navigation and reload, including errors and [real actions](../verification.md). A correct DOM behind another native view can still be invisible: compare [composition](native-and-package.md#main-inspector-observation-lane). [Close the driver session](../agent-browser.md#cleanup) and [stop the app](setup.md#shutdown).
