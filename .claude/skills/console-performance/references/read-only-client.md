# Compare a live Console from a separate renderer

Even a panel move can persist layout. Attach a fresh `fleet-console-e2e-*` agent-browser session with [readonly-client-init.js](../scripts/readonly-client-init.js) as `--init-script` before navigation. Match the CSS viewport (physical pixels divided by display scale). Keep real input and reloads off the person's window.

The script filters fetch (GET/HEAD, selected Objectives read RPCs and a role-less chat ticket), redirects non-GET XHR, suppresses beacons and drops sends on sockets matching `agent`. It isn't a network sandbox. Check the current routes and `window.__fleetE2E` instrumentation before relying on it. If the interaction could write, resize a PTY or resume a session, reproduce it on an isolated server instead.

Inspect `blockedFetch` and `blockedWs` after each scenario: repeated retries can be an artifact of the filter. Reloading this client restores the init script but loses injected rules and focus. Long-lived panels and accessibility state in the original renderer may still differ. Keep tickets, query strings and personal content out of captures.