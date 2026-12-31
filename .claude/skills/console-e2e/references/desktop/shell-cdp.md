# Shell CDP

Fleet Browser cannot attach to the [test Desktop](setup.md). Use [cdp-input](../../scripts/cdp-input.mjs) with the isolated renderer CDP port. For an SSH tunnel, set `CDP_PORT` to the local loopback port forwarded to the guest's loopback CDP port. They can differ. Leave the tunnel open until the last command finishes.

In zsh or Bash, set `W` to the driver checkout and `R` to its scratch directory. List the pages first. Select the screen by URL. Popups can steal the active target. Detached Browser and `popup.html` are separate views. Use a matching loopback `/console/` URL on 0.49.x. Choose one URL prefix or use `--url-contains 'index.html'` for a substring. Zero or multiple matches fail. The list omits queries and fragments.

```bash
S="$W/.claude/skills/console-e2e/scripts"
node "$S/cdp-input.mjs" list --cdp "$CDP_PORT"
screen_args=(--cdp "$CDP_PORT" --url-prefix 'fleet-desktop://app/index.html')
node "$S/cdp-input.mjs" eval "${screen_args[@]}" --js 'document.title'
node "$S/cdp-input.mjs" eval "${screen_args[@]}" --js - <<'JS'
Array.from(document.querySelectorAll('input, textarea'), el => {
  const { x, y, width, height } = el.getBoundingClientRect()
  return { type: el.type, x: x + width / 2, y: y + height / 2 }
})
JS
```

Set `X` and `Y` to the center of a visible empty test field in viewport CSS pixels. Use a fresh capture path in the driver's scratchpad. Click and text report dispatch. Check the resulting screen state separately.

```bash
node "$S/cdp-input.mjs" click "${screen_args[@]}" --x "$X" --y "$Y"
node "$S/cdp-input.mjs" text "${screen_args[@]}" --text 'Fleet test'
node "$S/cdp-input.mjs" wait "${screen_args[@]}" --js 'document.activeElement.value === "Fleet test"'
node "$S/cdp-input.mjs" capture "${screen_args[@]}" --out "$R/screen.png"
```

Both `eval` and `wait` accept a quoted heredoc with `--js -`, await promises and exit 1 on a JS exception. Return JSON-friendly values. Use a side-effect-free predicate for `wait`, which polls until truthy (default 10 seconds, change with `--timeout-ms`). For [one exact key pair or sustained touch emulation](../cdp-input.md), use the same script's `key` or `hold` mode. Text insertion skips IME composition.

For interactive snapshots with [agent-browser](../agent-browser.md), choose a fresh `fleet-console-e2e-*` session name in `A` and run `agent-browser --session "$A" --idle-timeout 5m --headed false connect "$CDP_PORT"`. This attaches to the running app without launching a second browser. Use `tab`, `get url` and `snapshot -i` on that session.

Check Electron UA, screen origin, empty cookies on the bundled screen and the domain keys of `window.fleetDesktop` rather than dumping bootstrap data. Page code shouldn't see `process`, `require` or `ipcRenderer`. Recheck after navigation and reload, including errors and [real actions](../verification.md). A correct DOM behind another native view can still be invisible: compare [composition](native-and-package.md#main-inspector-observation-lane). Immediately [close the driver session](../agent-browser.md#cleanup) and [stop the app](setup.md#shutdown).
