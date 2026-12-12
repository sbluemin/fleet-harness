# Browser field notes

## Open with instrumentation

Start with a fresh session on the [test server](setup.md). Run the driver in its usual environment, separate from the server wrapper. Keep the literal name across shell calls. For a direct launch use Chrome for Testing rather than a personal browser profile.

```bash
A=fleet-console-e2e-$(date +%s)-$$
printf '%s\n' "$A"
agent-browser --session "$A" --headed false open --init-script "$S/page-diagnostics.js" "http://127.0.0.1:$PORT/console/objectives"
agent-browser --session "$A" wait --load domcontentloaded
agent-browser --session "$A" snapshot -i
```

Use the port from [isolated-lock](setup.md#read-the-lock-without-the-token). The daemon keeps its original launch mode; use a new session with `--headed` for visible browser checks. Start full 3D scenes with browser defaults: the Companion replay's SwiftShader flags are specific to that check.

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

Check `window.__fleetE2EMockHits` **and** the rendered state on a free request. A forced `429` can trigger retries. They can inflate hits, reloads reset them, and a synthetic response never reaches the network. A page mock is not a barrier against real provider calls or evidence of host events. For picker states use [model-picker-fixture](../scripts/model-picker-fixture.mjs); for sign-in use [claude-auth-fixture](../scripts/claude-auth-fixture.mjs). On 2026-11-15 `/console/settings?section=agent-cli` opened Appearance; click **AI Gateway** to reach the provider login card.

## Driver pitfalls

- `ENOTEMPTY` during concurrent `npx` installs, blank output or `MODULE_NOT_FOUND`: use the cached `node_modules/.bin/agent-browser` matching the installed version. Check `--help`: 0.21.0 treated the init-script path as a URL and opened `chrome-error://`. On [Windows ARM64](platform-automation.md) the client architecture can differ from the app's.
- Repeating a top-level `const` in `eval` redeclared it. Wrap probes in an IIFE. In zsh, `read -r x y <<< "$point"` splits coordinates; unquoted `$point` doesn't.
- On macOS headless 0.27.0 (2026-10-23), `fill <sel> ""` cleared the DOM but React ignored the untrusted input. Focus and select the input, press Backspace, then check what Enter actually saved. `Meta+a` and `Control+a` left only one character deleted in that run.
- `dblclick` sent one click with `detail=2`. For a double-submit race send two press/release pairs. `mouse wheel` landed at `(0,0)` despite moving first; use `scroll … --selector <pane>` and check `scrollTop`, or CDP `mouseWheel` at the measured point. Off-screen click success can mean no event: `scrollintoview`, then [hit-test](verification.md#pointer-target-preflight).
- `press Spacebar` and separate `keydown Space`/`keyup Space` returned success with keyCode 0. Use `press Space` or [one CDP pair](cdp-input.md#one-key-press). Popups can change the active target; check the URL before continuing.

## Cleanup

`node "$S/close-owned-session.mjs" "$A"` closes just this session. On 2026-12-13 the session vanished but `ps` returned `EPERM`; treating that as a live daemon blocked a replacement. The [helper](../scripts/close-owned-session.mjs) now probes the recorded PID with signal 0 when `ps` fails. `ESRCH` means gone. A live PID is a different result; don't kill it by number.

For `Resource temporarily unavailable (os error 35)`, `daemon may be busy or unresponsive`, timeouts or an `Unidentified` key flood, save the symptoms, bound the stuck command and close that session. Replay in a **new** session with fresh hooks, or switch to [Fleet Browser](fleet-browser.md). A working control isolates a driver problem; it doesn't disprove the original report. Then [stop the test server](setup.md#run-lifetime-and-reclamation).
