# Isolated Console setup

## Isolate the Console

Keep fixture Theaters outside the checkout: even a nested Git repository can load ancestor instructions. A relative `cli.mjs` started the main checkout after the shell changed directories. The startup log looked identical. Start from the target worktree, use absolute paths, and keep the printed run path for subsequent commands. Examples below use `W`, `S` and `R` from this shell; in a new shell set them again to those same paths.

```bash
W=$(pwd -P)
S="$W/.claude/skills/console-e2e/scripts"
pnpm --filter @dotobokuri/fleet-console... build
BASE=$(git rev-parse --path-format=absolute --git-common-dir)
mkdir -p "${BASE%/.git}/.fleet"
R=$(mktemp -d "${BASE%/.git}/.fleet/e2e-XXXXXX")
printf '%s\n' "$R"
node "$S/isolated-env.mjs" --run-dir "$R" --fresh \
  --set CLAUDE_BIN="$S/fake-claude.mjs" --set FAKE_CLAUDE_DIR="$R/fake-claude" \
  -- node "$W/runtime/fleet-console/dist/cli.mjs" serve
```

Run `serve` as a managed background command. `--fresh` catches a previous pass's state; omit it for later commands on that slot, including a restart or launch after offline seeding. The short path matters: on macOS a deeply nested `TMPDIR` truncated the Unix socket used by `tsx` and concurrent helpers collided. On 2026-12-13 a long scratch path produced `listen EINVAL` at `tsx-501/<pid>.pipe` even for `--dry-run`. `node --import tsx` loaded the same onboarding keys without that CLI socket. Keep probes and screenshots in the scratchpad.

### Keep the real home out

Changing only `FLEET_CONSOLE_DATA_DIR` left `FLEET_DATA_DIR` pointing at the person's store. First access can **move** legacy settings. The [wrapper](../scripts/isolated-env.mjs) sets `HOME`, `TMPDIR`, Fleet root, Console, Desktop and Claude directories together. `--check` previews them. It links just Node, requested `--bin` tools and system paths; add `--bin pnpm` for workspace helpers. This also keeps interactive shell history in the run. It isn't a network or Keychain sandbox. See [Claude state](claude-state.md) and [development data](../../../../docs/fleet-development-reference.md#5-isolated-development-data).

Keep the server and run-specific pnpm helpers inside the wrapper, but run browser drivers, plain Node HTTP clients, builds and unrelated workspace tests normally. On 2026-10-23 three `file-explorer` and `repository` cases failed because `os.tmpdir()` inside the wrapper inherited a parent Git repository. `GIT_CEILING_DIRECTORIES` didn't help: product Git calls drop `GIT_*`.

### Read the lock without the token

`node "$S/isolated-lock.mjs" "$R/console"` prints only `pid` and `port`. A lock may still be publishing at startup; retry or check the run's `serve.log`. The raw lock, process arguments and environment can contain bearer tokens. Open `http://127.0.0.1:<port>/console/objectives`, not the installed Console or canary. A responding URL alone once pointed at yesterday's build: compare the served asset name with `runtime/fleet-console/dist/client/index.html`. Rebuild and reload for client edits; restart the test host for server edits. For service status, run `node "$W/runtime/fleet-console/dist/fleet.mjs" console status` or `gateway status` through the same wrapper.

A `404` from `/observer/status` or `/api/v1/ai-gateway/status` was a guessed route, not a Gateway failure. For a direct health check use `GET /api/v1/health` with the test lock's bearer inside the probe process. The status CLI can fall back to `/health`. `gateway status` reports configuration, not credential validity.

### Run lifetime and reclamation

`cli.mjs console stop` returned `Unknown fleet console command: console` and left the lock. `cli.mjs` already is the Console entry; `start` or `restart` can reuse a detached server, so prefer managed `serve`. Closing `agent-browser` doesn't stop `serve`; stopping `serve` doesn't remove its data. Save useful captures outside the run, [close the browser session](agent-browser.md#cleanup) or just the test tab, then use:

```bash
node "$S/isolated-env.mjs" --run-dir "$R" -- node "$W/runtime/fleet-console/dist/cli.mjs" stop
```

When the server and helpers exit, remove that exact temporary directory and the throwaway Theater you made. A shared `.fleet` also contains worktrees and other experiments; a wildcard sweeps them up. For [Desktop](desktop/setup.md#shutdown), [paired hosts](remote-access-testing.md) and [updates](console-update-fixture.md), use the launcher’s shutdown route instead. For a person trying a handoff, keep the tab and data until they're done. A fresh run can start independently of the old one. [Removing a checkout](../../git-worktree/references/remove.md) is separate.

### Restart after a forced kill

`EEXIST: file already exists, open '<run-dir>/console/console.lock'` after a crash: an abrupt exit left a dead PID in the lock. `process.kill(pid, 0)` probes without sending a signal: `ESRCH` means gone, `EPERM` doesn't. `cli.mjs stop` on that test slot clears a dead lock. Restart with the same fake and model settings, then read the new port. If the slot is busy, use a fresh directory instead of terminating an unfamiliar PID.

## Parallel preparation and commit handoff

When implementation and verification are split, prepare the baseline, fixtures and interaction script while the change is being written. Use a [detached baseline](../../git-worktree/references/baseline.md#create) for comparisons. A warm server still serves the previous build after a checkout switch. Rebuild from the supplied commit, restart, compare the loaded asset, and rerun the scenarios affected by the delta. Keep the baseline and target data separate.

## Before a paid or long run

A stale [serve bundle](live-agent-prompt-testing.md#serve-bundle-freshness) wasted real turns. Check the artifact actually executed (for a standalone runner, [its package `dist/index.js`](../../ai-gateway-loop-optimization/references/execution.md#standalone-provider-loop-runner)), pick a fake when testing the protocol, and size the managed process lifetime for setup **and** sampling. A runner timeout during sampling can look like a server disconnect.

## First start with existing data

A clean start hid migrations. Seed the oldest supported synthetic record in its original live location while stopped. Compare its destination and source after startup and again after restart. For a path expected not to migrate, compare the original bytes. A backup in an unrelated directory exercises neither case.

For workspace migration include `workspaces/*/objectives/commodore` and `cwd.json` together. Check canonical folder paths, unavailable moved folders, `legacyIds` and Objective contents after a second boot. The older quota source was `plugins/quota/settings.json`, not the current `quota.json`.

The commissioning card and then “Fleet at a glance” intercept first clicks. Dismiss each with Escape or, for an unrelated scenario, mark them seen before navigation:

```bash
node "$S/isolated-env.mjs" --run-dir "$R" --bin pnpm -- pnpm --dir "$W/runtime/fleet-core" exec node --import tsx "$S/seed-onboarding.mts" --console-dir "$R/console"
```

## No-cost fake Claude

The launch above uses [fake-claude](../scripts/fake-claude.mjs). Its `log.jsonl` under `$R/fake-claude` shows launch, resume, turn and exit. This exercises real host plumbing without model replies, hooks or login. For a blocked turn send `SLOW`; create `release` there to continue (120 s cap). For a question create `ask-<sessionId>` using the launch's `sessionIdArg` or `resume`. For custom replies and boards see [seeding](seed.md).

- A quiet log didn't prove autonomy stayed off. Correlate one known turn with the target, then count **new `turn-start`** records in the action interval, including on existing processes. A new launch isn't a turn. After an autonomy restart compare effective session IDs and `resume`.
- For HTTP MCP use `node "$S/fake-claude-mcp.mjs" --dir "$R/fake-claude" --list`, then `--server fleet-objectives --tools` or `--tool <name> --args '<json>'` with the same directory. After a server restart use a new launch: old tokens expire even if the port stays fixed.
- `fleet-commodore` didn't appear in that list because it's an in-process SDK server. Read `sdk-mcp/tools-<pid>.json`, put `{"calls":[{"server":"fleet-commodore","tool":"<name>","args":{}}]}` in `sdk-calls-<sessionId>` and send a message. The next turn writes results in `sdk-mcp/calls-*.json`. This tests the host tool, not what a real CLI chooses. Use synthetic local inputs.
- A Computer Use call can wait on the Console's use-request card. The managing Desktop supplies the helper; setting `FLEET_COMPUTER_USE_HELPER` on the web host didn't start one.
- For harmless input, dialog, fake login and popup targets, `node "$S/page-fixture-server.mjs" --port 0` prints the actual loopback URL and PID. A `window.close()` call isn't an exit; look at the remaining tabs.

### Fake results that looked real

- On 2026-10-21 CLI 2.1.302 omitted `ExitPlanMode` in both tested modes under `CONSOLE_DISABLED_TOOLS`. The fake can still force a question via `can_use_tool`; `AskUserQuestion` didn't create the waiting state. Use `chat-answer` on the active Objective with the emitted ask ID. An empty rejection gives `400 invalid_answer`. A completed conversation without that synthetic card isn't a regression.
- `FAKE_CLAUDE_TOOLS`, `FAKE_CLAUDE_MODELS`, `FAKE_CLAUDE_REPLIES` and schema-only `FAKE_CLAUDE_STRUCTURED_OUTPUT` supply canned inputs. A listed tool doesn't mean the host executed it. Inspect the call result and the change it made.
- The standard fake has no `complete-on-cancel`, `fail-turn`, `hold-experiments` or `calls/<name>.json` controls. Use a protocol fixture for those races. For an actually retrying runner, `POST /api/v1/commodore/retry` takes `{commodoreId}`.
- For a real roster event on a clean **credential-free** slot, `GET /api/v1/ai-gateway/quota?forceProvider=codex` exposes `gateway:codex` in `error`; `POST /api/v1/ai-gateway/oauth/codex/logout` with `{}` returns it to `not_connected`. Repeating logout emits no change. This isn't a signed-in provider; use a fresh fixture to repeat.
