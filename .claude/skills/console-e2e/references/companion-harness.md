# Companion without a Desktop launch

This harness exercises the actor overlay with a fake host. For the shared Admiral screen, keyboard switcher or window frame, see [Companion chat in Electron](desktop.md#companion-chat).

From the worktree root run `pnpm --dir runtime/fleet-desktop exec vite --config vite.screen.config.ts --host 127.0.0.1 --port 41753 --strictPort`. Open `http://127.0.0.1:41753/companion-harness/` in a [new Fleet Browser tab](fleet-browser.md). No Console or login needed. The two-round replay needs a [pre-load script](agent-browser.md#open-with-instrumentation) and its own Chrome flags. It launches headless and closes its session on exit. Set a five-minute idle timeout with `AGENT_BROWSER_IDLE_TIMEOUT_MS=300000 node runtime/fleet-desktop/scripts/check-companion-harness-replay.mjs --url http://127.0.0.1:41753/companion-harness/`.

- Reset: Puff is idle and Cloud moves. Click Cloud itself, then empty space. Expect just one `companion-b` selection request. Passthrough isn't selection.
- **Arm on Hover** or **Replay Exit on 2nd** reproduces a misleading DOM exit during a passthrough switch. The fake host still places the cursor on B: passthrough should stay off until a genuine exit. Reset clears the requests. This proves bridge requests, not a click reaching another OS window.
- Compare the same local roster and background. Give Tori (base 16) Gold Crown and Cloud (base 2) Explorer Hat. Reset Tori: only Tori should change. **Default** removes an override; **No Hat** hides it. Inspect the actors, not the control labels.

Close your test tab, [check replay cleanup](agent-browser.md#cleanup) if used and end that Vite process. A server on the port before the test belonged to a different run; choose another port instead.
