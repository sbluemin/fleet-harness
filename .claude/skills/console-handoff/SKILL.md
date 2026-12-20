---
name: console-handoff
description: Prepare and seed an isolated Fleet Console and open it in this Objective's Fleet Browser so the user can try a change themselves. Use console-e2e for agent-driven browser or Electron Desktop verification.
---

# Console Handoff

Give the person a working scene, not a server to configure. For a check you run yourself, use [console-e2e](../console-e2e/SKILL.md) instead.

## Start with the state they want to try

Use the [isolated build and launch](../console-e2e/references/setup.md#isolate-the-console) from the target checkout. Keep `serve` running long enough for the trial. A relative launch once served the main checkout; changing only the Console slot still inherited the person's Fleet root. Use the wrapper, not the person's Console, `~/.fleet`, credentials or canary on 47470.

If the launching shell will exit during review, detach the **wrapper** on macOS. With a fresh `R` from setup, use this **instead of** its managed `serve` command. It starts a separate session and redirects all three streams so the terminal can close. For message delivery include the [fake account setting](../console-e2e/references/setup.md#fake-account-for-live-turns) with the other `--set` flags.

```bash
cd "${W:?Set W to the absolute target worktree root}" || exit 1
node -e 'require("node:child_process").spawn(process.execPath, process.argv.slice(1),
  {detached: true, stdio: ["ignore", 1, 2]}).unref()' \
  "$S/isolated-env.mjs" --run-dir "$R" --fresh \
  --set CLAUDE_BIN="$S/fake-claude.mjs" --set FAKE_CLAUDE_DIR="$R/fake-claude" \
  -- node "$W/runtime/fleet-console/dist/cli.mjs" serve >>"$R/serve.log" 2>&1
```

The parent exits before readiness. Read the [test lock](../console-e2e/references/setup.md#read-the-lock-without-the-token) from a new shell and check the served build. This separates shell lifetimes but a runner can still reap descendants. Keep the same `W`, `S` and `R` for [stop and cleanup](../console-e2e/references/setup.md#run-lifetime-and-reclamation).

Give the scenario a throwaway Theater in the scratchpad with two or three useful files. With `W` and `R` from setup and `THEATER` set to that folder:

```bash
node "$W/.claude/skills/console-handoff/scripts/seed-console.mjs" --dir "$R/console" --theater "$THEATER"
```

This makes a Commodore and registers its folder. `--commodore <id>` adds it to an existing one. For populated Objectives use the [shared seed profiles](../console-e2e/references/seed.md) on a fresh slot **instead**. A prompt sends a Commodore message, not a new Objective session: `--prompt '…' --await turn` reports `turnEnded`; a result doesn't mean the requested question appeared. `--answer <sessionId> --pick 1` is for an existing parked Objective question. The helper looks up its question ID because those can contain newlines.

## Let the person take over

Open the returned `url` (or `http://127.0.0.1:<port>/console/` from the [test lock](../console-e2e/references/setup.md#read-the-lock-without-the-token)) in a fresh tab in this Objective's Fleet Browser. Check the starting scene without using up the action. Leave the tab and server running. If the pane is unavailable, give the clickable URL directly. The commissioning guide and “Fleet at a glance” may each need Escape.

Lead with the link, what's ready and one or two actions to try. Include the recreation prompt if relevant, branch/revision, test data path, and whether turns are fake or spend quota. A [model pin](../console-e2e/references/live-agent-prompt-testing.md) overrides the picker; leave it off to test switching.

A three-minute timer stopped a test server before the pre-merge reply arrived. For a live check, send the isolated URL with the tab open and keep the scene available through the reply. Include the baseline too when comparing builds. One managed server exited during a session change, so recheck the test lock and tab on return.

A host rebuild needs a restart and usually changes the port: reopen and resend the new URL. A client rebuild needs a reload. Once the person finishes, close that test tab and [stop the isolated run](../console-e2e/references/setup.md#run-lifetime-and-reclamation).
