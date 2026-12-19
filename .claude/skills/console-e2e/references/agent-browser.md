# agent-browser exceptions

Use [Fleet Browser](fleet-browser.md) for web checks. Use agent-browser only when the test requires one of the following operations that Fleet Browser cannot perform. Record the reason.

| Required operation | Where to start |
|---|---|
| Attach to the test Electron renderer over CDP | [Connect to Desktop](desktop/shell-cdp.md). On [Windows ARM64](platform-automation.md), check the driver architecture separately. |
| Install a script or mock before page load | [Open with instrumentation](#open-with-instrumentation) or [mock responses](#mock-page-api-responses-before-navigation) before the app binds its handlers. |
| Isolate cookies or login state in a separate profile | [Join a test listener](remote-access-testing.md#separate-guest-profile) without touching shared cookies. |
| Collect a CDP trace | [Trace the interaction](../../console-performance/references/measurement.md). For an [Escape key flood or lost touch state](cdp-input.md) during a trace, check the input events. |

Each extra Chrome instance and its helpers cost memory. Launch headless with a short idle timeout and close your session immediately after the check, even on failure. Attaching to Electron reuses the test app. On 2026-12-13, 16 unclosed sessions left 153 helpers using about 500% CPU in aggregate. Background 3D pages kept rendering with `--disable-renderer-backgrounding` and agent-browser 0.44.0 defaults to an hour of idle time.

## Open with instrumentation

Use one fresh name per isolated run, not per command or retry. Run the driver outside the [test server](setup.md) wrapper. Launch Chrome for Testing, never a personal profile. For a single Bash script, register [cleanup](#cleanup) before opening so a failed check also closes the browser:

```bash
set -e
A=fleet-console-e2e-$(date +%s)-$$
printf '%s\n' "$A"
trap 'node "$S/close-owned-session.mjs" "$A" || exit 1' EXIT
trap 'exit 130' INT; trap 'exit 143' TERM; trap 'exit 129' HUP
agent-browser --session "$A" --idle-timeout 5m --headed false open --init-script "$S/page-diagnostics.js" "http://127.0.0.1:$PORT/console/objectives"
agent-browser --session "$A" wait --load domcontentloaded
agent-browser --session "$A" snapshot -i
# Run the checks and collect diagnostics here, before the script exits.
```

Across separate shells, omit the traps. Set `A` to the printed literal name in each shell, reuse `--session "$A"` and run `node "$S/close-owned-session.mjs" "$A"` on success or failure. Confirm that name disappeared from `agent-browser session list` before replacing it. Never close all sessions or guess ownership from a prefix. The timeout is a backstop: set it longer than gaps between CLI calls, including external CDP sampling. After expiry, relaunch with the original hooks before continuing.

Use the port from [isolated-lock](setup.md#read-the-lock-without-the-token). The daemon keeps its original launch mode. Use [Fleet Browser](fleet-browser.md) for visible web checks. Start full 3D scenes with browser defaults: the Companion replay's SwiftShader flags are specific to that check.

`--init-script` only applied on the browser's **first** command. Omitting the `console.error` hook hid failures. Use [page-diagnostics.js](../scripts/page-diagnostics.js) first, then another `--init-script` for scenario logic (both ran in order on 0.27.0, 2026-10-23). A quoted heredoc keeps `$` and backticks intact. Before closing, read `window.__fleetE2E` errors, rejections, consoleErrors and sockets. Starting video can recreate the page and lose these hooks; establish the baseline after recorder setup.

## Mock page API responses before navigation

`network route` accepted a rule but the app's fetch still ran. A plugin had already bound `fetch` when a later `eval` installed a wrapper, and a paid turn escaped. Install the wrapper at launch. This example replaces only the same-origin agent-state read:

```js
(() => {
  const nativeFetch = window.fetch.bind(window);
  const hits = window.__fleetE2EMockHits = [];
  window.fetch = async (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : String(input), location.href);
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    if (url.origin !== location.origin || method !== 'GET' || url.pathname !== '/api/v1/agent/state') {
      return nativeFetch(input, init);
    }
    const signal = init?.signal ?? request?.signal;
    if (signal?.aborted) throw signal.reason;
    hits.push({ method, pathname: url.pathname });
    return new Response(JSON.stringify({ agentClis: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
})();
```

Check `window.__fleetE2EMockHits` **and** the rendered state on a free request. A forced `429` can trigger retries. They can inflate hits, reloads reset them, and a synthetic response never reaches the network. A page mock is not a barrier against real provider calls or evidence of host events. For picker states use [model-picker-fixture](../scripts/model-picker-fixture.mjs); for sign-in use [claude-auth-fixture](../scripts/claude-auth-fixture.mjs). Use the account controls in Console settings to reach the provider login card.

## Driver pitfalls

- `ENOTEMPTY` during concurrent `npx` installs, blank output or `MODULE_NOT_FOUND`: use the cached `node_modules/.bin/agent-browser` matching the installed version. Check `--help`: 0.21.0 treated the init-script path as a URL and opened `chrome-error://`. On [Windows ARM64](platform-automation.md) the client architecture can differ from the app's.
- Repeating a top-level `const` in `eval` redeclared it. Wrap probes in an IIFE. In zsh, `read -r x y <<< "$point"` splits coordinates; unquoted `$point` doesn't.
- On macOS headless 0.27.0 (2026-10-23), `fill <sel> ""` cleared the DOM but React ignored the untrusted input. Focus and select the input, press Backspace, then check what Enter actually saved. `Meta+a` and `Control+a` left only one character deleted in that run.
- `dblclick` sent one click with `detail=2`. For a double-submit race send two press/release pairs. `mouse wheel` landed at `(0,0)` despite moving first; use `scroll … --selector <pane>` and check `scrollTop`, or CDP `mouseWheel` at the measured point. Off-screen click success can mean no event: `scrollintoview`, then [hit-test](verification.md#pointer-target-preflight).
- `press Spacebar` and separate `keydown Space`/`keyup Space` returned success with keyCode 0. Use `press Space` or [one CDP pair](cdp-input.md#one-key-press). Popups can change the active target; check the URL before continuing.

## Cleanup

`node "$S/close-owned-session.mjs" "$A"` closes just this session. On 2026-12-13 the session vanished but `ps` returned `EPERM`; treating that as a live daemon blocked a replacement. The [helper](../scripts/close-owned-session.mjs) now probes the recorded PID with signal 0 when `ps` fails. `ESRCH` means gone. A live PID is a different result; don't kill it by number.

For `Resource temporarily unavailable (os error 35)`, `daemon may be busy or unresponsive`, timeouts or an `Unidentified` key flood, save the symptoms, bound the stuck command and close that session. If the exception still applies, replay in a **new** session with fresh hooks. Otherwise retry in [Fleet Browser](fleet-browser.md). A working control isolates a driver problem; it doesn't disprove the original report. Then [stop the test server](setup.md#run-lifetime-and-reclamation).
