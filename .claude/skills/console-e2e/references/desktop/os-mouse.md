# macOS cursor input

An isolated HOME still shares the real pointer. Use an isolated test desktop for cursor movement; prefer renderer input when OS delivery isn't the question. With [setup](setup.md) variables and a scratch binary path outside the checkout:

```bash
node "$S/os-mouse.mjs" compile --out "$BIN"
node "$S/os-mouse.mjs" check --json
node "$S/os-mouse.mjs" click --binary "$BIN" --pid "$PID" --window-id "$WID" --origin "$X,$Y" --dip "$DX,$DY" --max-clicks 1
```

Compilation writes a source stamp. `check` tests the probe's Accessibility and screen state, not Screen Recording or delivery. `--origin` is the CoreGraphics origin and `--dip` is the offset, not raw CSS pixels at non-default zoom. The helper checks the window at the point; a post can move the pointer and activate it. On a partial sequence read `postedCount` before retrying. `delivery: "unverified"` means look at the [actual target event or UI reaction](../verification.md#pointer-target-preflight), not that input failed.
