# Browser route — agent-browser

Default driver for Console browser E2E. Switch to [Fleet Browser](fleet-browser.md) only when agent-browser cannot run here (missing binary, blocked install, unusable daemon), recording the error first. For a narrowly scoped direct-CDP alternative, follow [bounded recovery](#bound-commands-and-recover-stuck-input) below.

## Load the contract

Record the host OS/architecture. On Windows ARM64, when the native wrapper is unavailable, or when the result depends on platform-specific input, read [the platform automation reference](platform-automation.md) before running browser commands.

Load the `agent-browser` skill, then the installed CLI workflow. Multi-command examples here and in the verification reference show scenario order, not a batch to paste: run each CLI command separately under the deadline below, repeating the resolver definition or using the resolved executable in each tool call.

```bash
ab() {
  if command -v agent-browser >/dev/null 2>&1; then agent-browser "$@";
  else npx --yes agent-browser "$@"; fi
}
ab skills get core --full
ab skills get dogfood
```

Choose one unique session id matching `^fleet-console-e2e-[A-Za-z0-9][A-Za-z0-9_-]{0,63}$` and repeat that literal in every call; shell variables, `ab()`, and cwd do not survive between tool calls. The examples use `fleet-console-e2e-20260725-a7c3`, `<worktree>`, `<scratchpad>`, and `<port>`: substitute recorded absolute values consistently.

## Browser executable for a direct launch

When launching a browser yourself, including for a direct-CDP fallback, explicitly select an updater-free **Chrome for Testing** executable, such as the one installed by agent-browser, and record its absolute path and version. Do not substitute the user's installed `/Applications/Google Chrome.app`. On macOS, ordinary Chrome can start GoogleUpdater helpers that access the user's Google support paths even with an owned `HOME` and `--user-data-dir`; those settings do not contain OS helpers. Do not inspect or repair the user's Google files to diagnose that leak. Keep the launch within [Setup's environment and ownership boundaries](setup.md#keep-the-real-home-out); Chrome for Testing avoids this updater route, not every possible user-data access.

## Bound commands and recover stuck input

Run each agent-browser command in its own tool call with an explicit wall-clock deadline (normally `Bash.timeout: 30000`), including `open`, input, `find`, `reload`, and diagnostics; the resolver above does not impose a deadline, and a long timeout around a batch is not a substitute. Choose and record a longer finite deadline before an expected slow operation, such as first-time installation or a deliberate longer wait, rather than repeatedly extending a hung interaction. This also applies to `npx` and Windows native-wrapper calls; if the execution tool cannot bound a command, report that blocker instead of running it unbounded.

Drive the page with agent-browser commands. For an exact key press or a held touch/coarse-pointer state, use the [CDP input helpers](cdp-input.md). Write a hand-rolled CDP helper only for other input the CLI cannot produce ([verification](verification.md)); it must not activate the window (see the focus rule in the skill entry point).

For a directly executed native CLI on macOS without `timeout`, an additional command-local guard is `perl -e 'alarm 30; exec @ARGV; die "exec failed: $!\n"' -- agent-browser --session <owned-session-id> <command>`. Set the enclosing tool deadline slightly longer (for example, 40000 ms). Change the alarm seconds as well when intentionally allowing a longer operation. The alarm limits only the direct process: do not rely on it to bound an `npx`/Node wrapper's child processes or clean up the daemon. Record a tool timeout or alarm termination as such, not as a product assertion failure.

Suspect stuck automation input when one key press produces an event flood (for example, repeated `Unidentified` keydown/keypress), an action fires more times than the input sent, or subsequent observation/navigation commands stop returning. These are diagnostic signals, not proof of a product defect or of a driver fault.

Use the same recovery sequence for `open` or cleanup errors such as `Resource temporarily unavailable (os error 35)`, `daemon may be busy or unresponsive`, or a command that reaches its deadline. Record the command, installed driver version, elapsed time, exit/timeout status, and sanitized error. If this run already owns a CDP endpoint, one bounded read-only responsiveness probe can distinguish a responding browser from an unresponsive CLI; it does not establish that the page is healthy or explain the driver failure. Do not infer screen lock, a stale lock, or a product defect from the error alone.

1. Stop sending input or retrying `find`/`reload` in the suspect session. Preserve available command, timing, event-count, and error evidence; bound any diagnostic attempt too.
2. Run the [owned-session cleanup](#cleanup) helper with a finite enclosing tool deadline. A timed-out CLI command may leave its daemon and browser alive. If cleanup fails or times out, report cleanup as unconfirmed and stop this route rather than using global closes, killing unknown processes, or accumulating replacement sessions.
3. After verified cleanup, choose a new unique session id, open the same owned runtime with fresh pre-navigation instrumentation, restore the scenario's starting state, and repeat the exact action sequence once. Do not use a reload of the suspect session as the fresh-session control.
4. Compare the runs before classifying the failure. A failure confined to the contaminated session is evidence of an automation/session issue; report that the product defect was not reproduced in the fresh session, not that it is disproved. A fresh-session recurrence needs further driver/product isolation before changing product code. If the fresh run blocks too, stop this driver route and report the verification blocker instead of retrying indefinitely. Clean up the replacement session on either outcome.

Once any session created by the failed route has verified cleanup, an unavailable driver or a blocked fresh-session control is grounds to switch to [Fleet Browser](fleet-browser.md), not to repeat CLI attempts indefinitely. A failing product assertion is not grounds to switch. If the claim requires headless execution or pre-navigation diagnostics that Fleet Browser cannot provide, a direct-CDP scenario may instead use a newly launched owned [Chrome for Testing](#browser-executable-for-a-direct-launch). Record why that lane is needed, its executable/version, actual launch mode, profile, PID, and loopback CDP port; bound its commands and retain the same pre-navigation diagnostics, input/focus safeguards, and starting state. On every outcome, close only that recorded browser and confirm its PID and listener are gone; the agent-browser cleanup helper does not own a separately launched browser. Unconfirmed daemon cleanup blocks replacement launches, and switching drivers never bypasses a permission denial. Report unsupported claims or a denied/unavailable fallback as unverified.

## Open with instrumentation

For a full 3D scene capture, start with the browser's default renderer settings. The SwiftShader flags used by `runtime/fleet-desktop/scripts/check-companion-harness-replay.mjs` are specific to the standalone companion replay check; don't copy them into a full-scene launch. If testing a renderer override, record it as a separate run. A successful capture at default settings does not identify the active renderer or establish GPU use, a timeout cause, or a race.

Register errors, rejections, `console.error`, and WebSocket lifecycle before the first page load by passing [`scripts/page-diagnostics.js`](../scripts/page-diagnostics.js) as the first `--init-script`. Pass it by path rather than retyping or trimming a copy: a verification script without its `console.error` hook left a "0 errors" claim unverifiable. Put scenario probes and [fetch mocks](#mock-page-api-responses-before-navigation) in a second `--init-script` file on the same `open`; agent-browser 0.27.0 ran both, in the order given (measured 2026-10-23). Write that file with the Write tool or a quoted heredoc (`<<'EOF'`): an unquoted heredoc expands `$name` and backticks, so template literals in the JavaScript change silently and the run measures something else.

```bash
AGENT_BROWSER_IDLE_TIMEOUT_MS=1800000 ab --session fleet-console-e2e-20260725-a7c3 --headed false open \
  --init-script <worktree>/.claude/skills/console-e2e/scripts/page-diagnostics.js \
  [--init-script <scratchpad>/fleet-console-e2e-probe-<unique-id>.js] \
  "http://127.0.0.1:<port>/console/objectives"
ab --session fleet-console-e2e-20260725-a7c3 wait --load domcontentloaded
```

Replace `/console/objectives` only when the scenario targets another route. `--headed false` overrides a user/project `headed` config; pass `--headed` instead when the task requires a headed visual gate. The launch mode belongs to the daemon: if a running daemon ignores the flag, report the actual mode rather than claiming the requested one, and never `close --all` or kill an unknown daemon to reset it.

## Mock page API responses before navigation

For page-level API fixtures, use a `window.fetch` wrapper in `open --init-script`, not `agent-browser network route`. In a Console verification run, `network route` did not intercept the app's fetches; accepting the route command is not evidence that a fixture reached the page. This is the preferred page-fetch recipe, not a claim that network routing never works.

To reach Settings › AI Gateway › provider sign-in on a fresh slot in a desktop-width browser layout, open `/console/settings?section=agent-cli`, then click the `AI Gateway` tab: the query only opens the Settings dialog on `/console/objectives` (Appearance selected; measured 2026-11-15, agent-browser), and the tab's `공급자 로그인` card is the sign-in list.

Put the following in the scenario's second `--init-script` file, next to the diagnostics above, before opening a new owned browser session. This example supplies an empty Agent CLI launch list without probing installed CLIs through this endpoint; replace the exact path and JSON with the current endpoint's browser DTO for the scenario.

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

Use the instrumented `open` command above with both `--init-script` files; do not first open the app and then install the wrapper with `eval`. After the app's normal load/action, inspect the hit list (without manually fetching the endpoint just to make it nonempty):

```bash
ab --session fleet-console-e2e-20260725-a7c3 eval 'JSON.stringify(window.__fleetE2EMockHits)'
```

Require a matching hit **and** the expected UI state before claiming interception. A wrapper-created response does not reach the network, so a missing network-log entry is not a failure by itself. If the init script must change after opening, clean up the owned session and reopen with a new unique id and the complete scripts; do not accumulate browsers while debugging a missed first-load request.

When the wrapper is a guard that keeps a billable action off the network (for example a forced `429` before a provider turn), prove the hit before the paid trigger. Fire the same endpoint and method through a no-cost path first, either the first-load request or a non-billable UI action, and require the hit and UI state above. With no hit, stop before the paid trigger. An error-returning guard can make the app retry the same request on its own, so a rising hit count does not show that the paid trigger was intercepted: record the count and time just before the trigger, and require a hit you can attribute to it. A trigger that navigates or reloads reruns the init script and starts a new list. A wrapper installed with `eval` after load can miss more than the first-load request: in one run a plugin had already bound `fetch`, so a later request bypassed the wrapper and a paid turn went through; registering the wrapper before a reload fixed it. A route that attaches to an already-loaded page, such as Desktop `connect <cdp-port>` or [Fleet Browser](fleet-browser.md), offers no init script through its driver, so do not run a paid trigger behind a wrapper installed there.

For a model picker that needs Codex and xAI groups, `node .claude/skills/console-e2e/scripts/model-picker-fixture.mjs --out <abs>.js` writes an extra `--init-script` that merges synthetic groups into the page's `/api/v1/models/roster` responses. Pair it with `FAKE_CLAUDE_MODELS` for a Claude effort list ([setup](setup.md#no-cost-fake-claude)). Synthetic login and effort data are picker UI evidence, not evidence of real authentication, model or effort support, and do not block a real provider call. Effort chips render in the commodore model chip of a seeded Commodore (`seed.mjs --profile basic`; no session was started when verified), not in the Settings preview. Composer and routing-pool pickers were not verified; for a Commodore session use [No-cost fake Commodore](setup.md#no-cost-fake-commodore).

Keep unmatched requests unchanged and scope mocks to the owned origin, exact endpoint, method, and any scenario-specific query/body discriminator. For a POST read endpoint, inspect a cloned `Request` rather than consuming the body that a passthrough request still needs. Never broadly mock writes, authentication, permission denials, or provider launches to make a check pass. This wrapper covers page `fetch`, not worker fetches, XHR, WebSockets, or server-side calls; live events may overwrite a mocked snapshot. Report the mocked lane as UI-only evidence, not proof of backend behavior or agent activity. For durable objective/member identity, use the [child-session fixture](setup.md#objective-member-child-session-fixture) rather than inventing session names in a response.

A page `fetch` wrapper or a dispatched window event does not publish the host event and is not evidence of it. To show or hide a provider group through the host, use [Host provider status](setup.md#host-provider-status) instead of mocking the roster.

## Driver pitfalls

These CLI behaviors have produced false results in Console runs. Recheck them against the installed agent-browser version before relying on a workaround, and verify every action with an `eval` of the expected DOM or state change; an exit code of 0 is not evidence that input landed.

- **Installation:** when `agent-browser` is not on `PATH`, back-to-back `npx` calls can fail with `ENOTEMPTY` while npm renames its cache and then do nothing. After the first `npx` run, call the cached `node_modules/.bin/agent-browser` directly. `~/.npm/_npx` can keep older versions beside it, so use the cache whose `--version` matches `npx --yes agent-browser --version` and check its `--help` for the options the run needs: a cached 0.21.0 has no `--init-script` and opens the script path as the URL, leaving `chrome-error://`. An empty result or `MODULE_NOT_FOUND` from a cache being reinstalled by another session is a tooling failure, not product evidence.
- **Init script:** `--init-script` registers only on the command that launches the browser. Make the instrumented `open` the session's first command; if a launch leaves `about:blank` or any earlier command already started the browser, clean up and reopen. The script runs before `document.documentElement` exists, so observe `document`. Confirm a global it sets before trusting measurements.
- **Eval scope:** every `eval` runs in the same page scope until reload, so a repeated top-level `const` throws on the second call and returns nothing. Wrap multi-statement scripts in an IIFE.
- **Clearing a field:** in agent-browser 0.27.0 on macOS headless (measured 2026-10-23 on the Theater alias input), `fill <sel> ""` empties the DOM value with one untrusted `input` event that React's `onChange` ignores. The component state and its Enter commit therefore keep the old value. `fill` with non-empty text does reach the state, through a trusted `insertText` input. `press Meta+a` and `press Control+a` do not select the field's text there, so a following Backspace deletes one character. To clear a controlled field, `eval` its `focus()` and `select()`, then `press Backspace`. Confirm the result through what the field commits (the saved value or the request), not the DOM `value`.
- **Double click:** `dblclick` sends one click with `detail=2`. A double-submit or double-delete race needs two real presses (CDP `Input.dispatchMouseEvent` with a real gap).
- **Wheel:** `mouse wheel` dispatches at `(0, 0)` even after `mouse move`. Scroll an inner pane with `scroll <direction> <px> --selector <pane>` and read `scrollTop`; any claim about wheel hit testing needs CDP `mouseWheel` at the checked point.
- **Off-screen targets:** `click` on an element below the fold can report success without firing. Run `scrollintoview` and the [pointer target preflight](verification.md#pointer-target-preflight) first.
- **Key names:** in agent-browser 0.27.0, `press Space` and `press " "` send a real Space (`key: " "`, `code: "Space"`), but `press Spacebar` and `keydown Space`/`keyup Space` return exit 0 while sending empty key/code values (`keyCode: 0`) and do not activate a button. When Space itself is under test, use the [single-key helper](cdp-input.md#one-key-press) with `--key Space` and confirm the click or state change after keyup.
- **Key floods:** a single `press Escape`, an Alt shortcut, or `keyboard type` with focus on `body` has flooded thousands of repeated keydowns (`Unidentified`/`Minus` on macOS). Prefer the visible UI control; when a key itself is under test, send it with the [single-key helper](cdp-input.md#one-key-press). It sends one keyDown/keyUp pair, counts the page's keydowns, including those a page shortcut swallows, and fails unless exactly one arrived. Treat any flood as [stuck input](#bound-commands-and-recover-stuck-input). A synthetic `KeyboardEvent` is handler evidence only.
- **Active target:** in Desktop, opening a native view or popup makes it the active CDP page, so later commands run inside the page under test. Select the Console target before every SPA command.
- **Shell quoting:** when the shell is zsh (the macOS default), an unquoted `$p` is not word-split; split coordinates explicitly (`read -r x y <<< "$p"`).
- **Evidence before cleanup:** closing the session destroys `window.__fleetE2E`. Print the full error, rejection, and `console.error` records before cleanup and after risky actions such as reload or resize; a count without messages is lost evidence.

## Cleanup

After the first `open` attempt, run on every success and failure path:

```bash
node <worktree>/.claude/skills/console-e2e/scripts/close-owned-session.mjs fleet-console-e2e-20260725-a7c3
```

Cleanup succeeds only when the helper reports that both the session and its recorded PID disappeared, not from a raw `close` exit code. The helper closes agent-browser sessions, including a Desktop CDP session named by the same rule; it does not stop the Electron app (use the Desktop stop helper) and does not apply to Fleet Browser tabs.
