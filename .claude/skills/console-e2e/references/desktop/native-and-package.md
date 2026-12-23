# Native views and packages

## Main inspector observation lane

The [shortcut](setup.md) checks an inspector port but doesn't enable it. To inspect composition, start the [launcher](../../scripts/launch-owned-desktop.mjs) with a private environment. First create the slots with `node "$S/isolated-env.mjs" --run-dir "$R" -- true`. In a fresh run, link just Node and pnpm:

```bash
ln -s "$(command -v node)" "$R/pathbin/node"
ln -s "$(command -v pnpm)" "$R/pathbin/pnpm"
# For macOS focus or shortcut checks, insert --activate before the -- separator.
node "$S/launch-owned-desktop.mjs" "$W" --console-dir "$R/console" --cdp-port "$CDP_PORT" --inspector-port "$INSPECTOR" -- \
  env -i HOME="$R/home" TMPDIR="$R/tmp" USER="$USER" LANG="$LANG" PATH="$R/pathbin:/usr/bin:/bin:/usr/sbin:/sbin" \
  FLEET_DATA_DIR="$R/root" FLEET_CONSOLE_DATA_DIR="$R/console" FLEET_DESKTOP_DATA_DIR="$R/desktop" FLEET_CONSOLE_NODE_PATH="$(command -v node)" \
  CLAUDE_CONFIG_DIR="$R/claude" CLAUDE_BIN="$S/fake-claude.mjs" FAKE_CLAUDE_DIR="$R/fake-claude" CODEX_BIN="$R/absent" \
  pnpm desktop --remote-debugging-port="$CDP_PORT" --inspect="127.0.0.1:$INSPECTOR" --use-mock-keychain
```

The inspector executes code in Electron main. Keep it loopback-only on the test PID. [main-inspector](../../scripts/main-inspector.mjs) takes `<port> <evidence-dir> snapshot <label>` or `<port> <evidence-dir> crop <label> <windowId> <consoleContentsId> <x> <y> <width> <height>`. Crop in view DIP: 900×600 returns 1800×1200 at scale 2. An empty crop or missing `process.mainModule` is a probe issue. Compare view IDs and bounds on both sides of the action.

- Shown: native page above the screen document at the page-slot rect. Closed: parked below it on one bottom-right pixel. An active popup sits above the page **without** moving it; after closing, the popup returns below the screen.
- A crop sees only that webContents. For cross-view pixels use `desktop-preflight.mjs "$W" --occlusion --json` from the scripts directory and capture the test window by ID. Same-name development shells and missing titles made name matching unreliable. A screenshot still doesn't show [mouse delivery](os-mouse.md).

Native fullscreen moved a macOS window into another Space. `screencapture -l` returned `could not create image from window`; use an inspector crop for Console layout. To isolate **layout only** on a fixture, CDP `Fetch.failRequest` on the fullscreen `POST /api/v1/desktop/window/command` leaves `/command/events` alone. Check `net::ERR_BLOCKED_BY_CLIENT` and unchanged bounds. This does not test the fullscreen transition itself.

## Focus without borrowing another app

[owned-focus-pair](../../scripts/owned-focus-pair.mjs) builds two document-free AppKit windows. Use `check`, managed `start`, `status`, `focus`, `input`, `stop`, each with `--run-dir "$R"`. On macOS 14+ the other fixture window yields focus. Use the target's `--role`, `--pid`, `--started-at`, `--window-id` from `status`. Wait for `focused: true`, send `input` with a unique `--marker`, then compare both windows' `text` and `receivedCount`. Reverse roles. A focus request wasn't proof of activation.

## Empty-lock recovery

For this case only, prepare an empty `console/console.lock` (0600) in a private fixture slot (0700) without `update-progress.json`. With a whitespace-free run path use [launch-owned-lock-dialog](../../scripts/launch-owned-lock-dialog.mjs) `"$W" --run-dir "$R" --record-sentinel`, then the same prefix with `--cdp-port "$CDP_PORT" --inspector-port "$INSPECTOR" --dry-run`. To launch replace `--dry-run` with the isolated `-- env -i …` above. Recovery precedes the screen target. Cancel and refusal both leave the lock; distinguish the dialog and actual action. Stop the fixture sentinel and [Desktop](setup.md#shutdown) afterwards.

## Package vs development

`pnpm --filter @dotobokuri/fleet-desktop package:dir` then `pnpm --filter @dotobokuri/fleet-desktop verify:package` checks the unpacked build. Inspect ASAR screen documents, preload, Node manifest, architecture and fuses; the Console and Node payloads aren't embedded. A dev boot doesn't verify signing, native menus, tray or relaunch. Use the artifact on the relevant OS: macOS dock, close-without-quit and notarization; Windows titlebar, hidden-window updates, ConPTY and Authenticode.
