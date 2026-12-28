# Exact CDP input

Use [Fleet Browser](fleet-browser.md) for ordinary web input. These examples diagnose input within an existing [exception session](agent-browser.md), such as a CDP trace. For [Electron](desktop/shell-cdp.md), substitute the test app’s CDP port and screen URL prefix in the example below.

## One key press

On macOS with agent-browser 0.27.0, one Escape produced thousands of `Unidentified` / `Minus` keydowns. Raw CDP with `nativeVirtualKeyCode: 27` reproduced it: 27 is `kVK_ANSI_Minus` on Mac. [cdp-input](../scripts/cdp-input.mjs) omits that field. [Replace a flooded session](agent-browser.md#cleanup) before measuring.

```bash
CDP=$(agent-browser --session "$A" get cdp-url)
PREFIX="http://127.0.0.1:$PORT/console/"
node "$S/cdp-input.mjs" key --cdp "$CDP" --url-prefix "$PREFIX" --key Escape
```

For a chord add `--modifiers Meta` and the intended key. `exact` means one keydown and one keyup; `consumedByPage` catches shortcuts swallowed before a later listener. `flood` or `mismatch` exits 2. A delivered pair is not the resulting action. Check focus, visibility and the UI change.

Korean IME squares, dotted red underlines and split characters appeared with the macOS input method, not with `Input.imeSetComposition` or `insertText`. For web, [let the person type](../../console-handoff/SKILL.md); for Electron use the actual target's input method, not a browser substitute.

## Touch state that disappears

A one-shot WebSocket detached and headless Chrome reverted to fine pointer. Keep this running, then reload after `ready` so startup sees `ontouchstart`:

```bash
node "$S/cdp-input.mjs" hold --cdp "$CDP" --url-prefix "$PREFIX" --log "$LOG"
```

In another command use `probe` instead of `hold` without `--log`. `held` checks coarse pointer, no hover and positive `maxTouchPoints`. A `reapplied` entry makes that interval unreliable because the touch state changed. `set device` alone wasn't enough. Send `Input.dispatchTouchEvent` for an actual touch path. Stop the holder before the browser. [Desktop metrics](desktop/setup.md#viewport-emulation) have different lifetime pitfalls.
