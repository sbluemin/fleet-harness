# Desktop setup

## Preflight and ownership

Choose the actual target (local development Mac, guest or [remote package](../desktop.md)) when planning. Input and screen state belong to that target, not the driver machine. Use a dedicated worktree, fresh run directory and two free loopback ports, not the installed app, the main checkout, a person's data or canary 47470. An isolated home still shares the global cursor and focus. Use a guest for disruptive input. Claim each shared VM in the reservation ledger before use.

Even a CDP-only launch can steal focus. In one run, two Korean characters being typed in another app landed in the test window.

- **Renderer checks on macOS** — `prepare-owned-desktop` and `launch-owned-desktop` open the dev window and Companion in the background by default.
- **Focus, menus or shortcuts** — add `--activate` to either helper (before `--` for the launcher) to bring Desktop forward.

Use `W`, `S`, `R` from [setup](../setup.md#isolate-the-console), **without starting web serve**. Desktop manages its own Console. Build Console and Desktop from the target checkout. Reusing a pre-rebase binary? Compare the build-time source and actual artifacts, not current HEAD or mtimes. On macOS `open` forwards the launch environment; directly running Electron missed the managed Node path and used the real data root. [prepare-owned-desktop](../../scripts/prepare-owned-desktop.mjs) supplies isolated paths and a minimal PATH:

```bash
node "$S/prepare-owned-desktop.mjs" "$W" --run-dir "$R" --cdp-port "$CDP_PORT" --inspector-port "$INSPECTOR" --agent-cli fake
```

In `runtime/fleet-desktop`, plain `pnpm exec tsup` cleans `dist`, including the screen and preload files. After a full build, use `pnpm exec tsup --no-clean` for main-only edits when those files are still current.

For sign-in or message delivery use `--agent-cli fake-auth` from the first launch. The helper builds an `env -i` command, so exporting `FAKE_CLAUDE_AUTH_MODE` in the parent shell has no effect. This choice adds `FAKE_CLAUDE_AUTH_MODE=success` to the fake environment. Complete the [fake login](../setup.md#fake-account-for-live-turns) on Desktop’s managed Console. For the [manual inspector launch](native-and-package.md#main-inspector-observation-lane), put the assignment alongside `FAKE_CLAUDE_DIR` inside `env -i`.

Choose `absent` to test missing CLIs. `--dry-run --json` runs [desktop-preflight](../../scripts/desktop-preflight.mjs) without launching. Exit 0 supports trying a window capture. Exit 10 means use CDP or the [main inspector](native-and-package.md#main-inspector-observation-lane) for composition, e.g. when Screen Recording is unavailable. `launch: refused (preflight exit 20); Electron was not started` is about the environment: read `blockers`, choose free ports or a fresh checkout/slot. `launch: refused (<reason>); Electron was not started` also covers malformed arguments like a launch command after `--dry-run`. When `ps` is blocked the launcher can still check the slot PID and ports directly. A locked display can hide renderers. Accessibility and Screen Recording are different capabilities.

On Windows `local Windows Desktop … is unsupported` (20) means the **helper**, not the product. [#2820](https://github.com/sbluemin/fleet-harness/pull/2820) tested that distinction, not GUI launch. For a development boot in a guest use `pnpm desktop` via its `pnpm.cmd` shell, with private home, AppData, temp and Fleet paths. Inherited values override checkout defaults. A process started outside the interactive desktop may have no visible window; see [platform notes](../platform-automation.md).

## Window size and Console zoom

The main window restores normal bounds and maximization, not native fullscreen or secondary windows. [resize-owned-window](../../scripts/resize-owned-window.mjs) takes `<inspector-port> <main-pid> <evidence-dir> <label> --dry-run` for the minimum and work area; replace `--dry-run` with `<width> <height> [x y]` in content DIP. For a detached Browser, choose **Open in a separate window**, optionally **Show tabs horizontally**, and select `--page /browser-window.html` before the dimensions. A 506×748 pane inside a 1280×800 window is not a 506×748 window.

[set-owned-zoom](../../scripts/set-owned-zoom.mjs) uses the same prefix and a zoom factor instead of dimensions. Saved zoom steps are 1.2×, levels −3…3. Read `getZoomFactor` back: changing it doesn't exercise menu persistence or chrome. On the bundled screen expect `outer` to match `contentBounds`, and `innerWidth/innerHeight` to match content DIP divided by `consoleZoomFactor` within one pixel. Legacy 0.49.x may tile a docked pane beside Console. A detached Browser has no Console zoom.

## Viewport emulation

A 1440×900 override in a 900×600 window produced false `--desktop-zoom: 0.667` after reload. Device metrics don't resize native views. Clear with `Emulation.clearDeviceMetricsOverride` **in the setting session**, reload and compare real bounds. Agent-browser's daemon outlives the viewport command; detach cleared headless Chrome 0.27.0 overrides but Electron persistence was only reported, not reproduced.

## Shutdown

The shell PID can be `open -W -n`, not Electron. Use `node "$S/stop-owned-desktop.mjs" "$W" --console-dir "$R/console" --cdp-port "$CDP_PORT"` ([selection](../../scripts/stop-owned-desktop.mjs), `--dry-run` previews). A stale lock isn't a live child. For Quit behavior use `node "$S/quit-owned-desktop.mjs" "$INSPECTOR" "$PID" "$W" --cdp-port "$CDP_PORT"` instead. `app.quit()` returning isn't process exit; check main, inspector, CDP and Console child. Exit 4 is a timeout, not clean Quit. Inspect `desktop.log` for bootstrap, child stderr and exit cause. [Remove just the finished run](../setup.md#run-lifetime-and-reclamation).
