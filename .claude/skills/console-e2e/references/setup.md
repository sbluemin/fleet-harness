# Isolated Console setup

## Isolate the Console

For before/after runs, [choose the comparison worktrees](../../git-worktree/references/baseline.md#create) before setting `W`.

Keep fixture Theaters outside the checkout because even a nested Git repository can load ancestor instructions. A relative `cli.mjs` once started the main checkout after a directory change. Set `W` to the absolute target worktree root and keep the absolute `W`, `S` and `R` paths for later shells.

```bash
cd "${W:?Set W to the absolute target worktree root}" || exit 1
W=$(pwd -P)
S="$W/.claude/skills/console-e2e/scripts"
pnpm --filter @dotobokuri/fleet-console... build
```

Run [serve](../scripts/console.mjs) as a managed background command. It stays attached to the server. When the API is ready and the [fake account](#fake-account-for-live-turns) is signed in, use the printed `url` and save `runDir` as `R` for later commands. To test a fresh signed-out slot, add `--skip-login`.

```bash
node "$S/console.mjs" serve
```

For Desktop, [offline seeding](seed.md#restore-an-admiral-question) or a custom launcher, **stop before running serve** and create the empty directory separately:

```bash
BASE=$(git rev-parse --path-format=absolute --git-common-dir)
mkdir -p "${BASE%/.git}/.fleet"
R=$(mktemp -d "${BASE%/.git}/.fleet/e2e-XXXXXX")
```

Use `node "$S/console.mjs" serve --run-dir "$R"` after offline seeding or to restart a stopped web server. Add `--skip-login` to preserve the slot’s current account state. Automatic creation uses the isolation wrapper’s `--fresh` check. A supplied directory can contain existing data.

From a protected directory such as `~/.fleet`, the wrapper starts the child in `$R`. Elsewhere it keeps the current directory. See `cwd` in `--check`. A bare value like `config` is checked where the child can open it, so a namesake in the original protected directory is harmless. Explicit relative paths like `.claude/x` are checked in both locations. Use absolute paths for scripts and fixtures.

Keep the run path short. On macOS a deeply nested `TMPDIR` truncated the Unix socket used by `tsx` and concurrent helpers collided. On 2026-12-13 a long scratch path produced `listen EINVAL` at `tsx-501/<pid>.pipe` even for `--dry-run`. `node --import tsx` loaded the same onboarding keys without that CLI socket. Keep probes and screenshots in the scratchpad.

Running the product’s `cli.mjs serve --help` starts a server. Use `node "$S/console.mjs" --help` for the helper’s commands. The entry point in `runtime/fleet-core/core/host/bootstrap/console-lifecycle.ts` handles `serve` before parsing options. Run product help inside the wrapper on an initialized test run or a separate directory so the seed's `--fresh` check still passes.

```bash
node "$S/isolated-env.mjs" --run-dir "$R" -- node "$W/runtime/fleet-console/dist/cli.mjs" --help
```

### Keep the real home out

Changing only `FLEET_CONSOLE_DATA_DIR` left `FLEET_DATA_DIR` pointing at the person's store. First access can **move** legacy settings. The [wrapper](../scripts/isolated-env.mjs) sets `HOME`, `TMPDIR`, Fleet root, Console, Desktop and Claude directories together. `--check` previews them. It links just Node, requested `--bin` tools and system paths; add `--bin pnpm` for workspace helpers. This also keeps interactive shell history in the run. It isn't a network or Keychain sandbox. See [Claude state](claude-state.md) and `docs/fleet-development-reference.md` §5.

Keep the server and run-specific pnpm helpers inside the wrapper, but run browser drivers, plain Node HTTP clients, builds and unrelated workspace tests normally. On 2026-10-23 three `file-explorer` and `repository` cases failed because `os.tmpdir()` inside the wrapper inherited a parent Git repository. `GIT_CEILING_DIRECTORIES` didn't help: product Git calls drop `GIT_*`.

A browser evaluation repeatedly triggered “Keychain Not Found” on macOS when it launched the installed Chrome with a temporary `HOME`, even with `--headless` and a fresh `--user-data-dir`. Passing `--use-mock-keychain` to Chrome, as in the [Desktop example](desktop/native-and-package.md#main-inspector-observation-lane), prevented the prompt on macOS 27.

### Read the lock without the token

`node "$S/isolated-lock.mjs" "$R/console"` prints only `pid` and `port`. A lock may still be publishing at startup; retry or check the managed command’s stderr. The raw lock, process arguments and environment can contain bearer tokens. Open `http://127.0.0.1:<port>/console/objectives`, not the installed Console or canary. A responding URL alone once pointed at yesterday's build: compare the served asset name with `runtime/fleet-console/dist/client/index.html`. Rebuild and reload for client edits; restart the test host for server edits. For service status, run `node "$W/runtime/fleet-console/dist/fleet.mjs" console status` or `node "$W/runtime/fleet-console/dist/fleet.mjs" models --json` through the same wrapper.

For a direct health check use `GET /api/v1/health` with the test lock's bearer inside the probe process. The status CLI can fall back to `/health`. Listing models does not verify credentials.

### Run lifetime and reclamation

`cli.mjs console stop` returned `Unknown fleet console command: console` and left the lock. `cli.mjs` already is the Console entry; `start` or `restart` can reuse a detached server, so prefer managed `serve`. Closing a browser doesn't stop `serve`; stopping `serve` doesn't remove its data. Save useful captures outside the run, close only your [Fleet Browser tab](fleet-browser.md) or [exception session](agent-browser.md#cleanup), then use:

```bash
node "$S/isolated-env.mjs" --run-dir "$R" -- node "$W/runtime/fleet-console/dist/cli.mjs" stop
```

When the server and helpers exit, remove that exact temporary directory and the throwaway Theater you made. A shared `.fleet` also contains worktrees and other experiments; a wildcard sweeps them up. For [Desktop](desktop/setup.md#shutdown), [paired hosts](remote-access-testing.md) and [updates](console-update-fixture.md), use the launcher’s shutdown route instead. For a person trying a handoff, keep the tab and data until they're done. A fresh run can start independently of the old one. [Removing a checkout](../../git-worktree/references/remove.md) is separate.

### Restart after a forced kill

`EEXIST: file already exists, open '<run-dir>/console/console.lock'` after a crash: an abrupt exit left a dead PID in the lock. `process.kill(pid, 0)` probes without sending a signal: `ESRCH` means gone, `EPERM` doesn't. `cli.mjs stop` on that test slot clears a dead lock. Restart with the same fake and model settings, then read the new port. If the slot is busy, use a fresh directory instead of terminating an unfamiliar PID.

## Parallel preparation and commit handoff

When implementation and verification are split, prepare the baseline, fixtures and interaction script while the change is being written. Use a [detached baseline](../../git-worktree/references/baseline.md#create) for comparisons. A warm server still serves the previous build after a checkout switch. Rebuild from the supplied commit, restart, compare the loaded asset, and rerun the scenarios affected by the delta. Keep the baseline and target data separate.

## Before a paid or long run

A stale [serve bundle](live-agent-prompt-testing.md#serve-bundle-freshness) wasted real turns. Check the artifact actually executed, pick a fake when testing the protocol, and size the managed process lifetime for setup **and** sampling. A runner timeout during sampling can look like a server disconnect.

## First start with existing data

A clean start hid migrations. Seed the oldest supported synthetic record in its original live location while stopped. Compare its destination and source after startup and again after restart. For a path expected not to migrate, compare the original bytes. A backup in an unrelated directory exercises neither case.

For workspace migration include `workspaces/*/objectives/commodore` and `cwd.json` together. Check canonical folder paths, unavailable moved folders, `legacyIds` and Objective contents after a second boot.

The commissioning card and then “Fleet at a glance” intercept first clicks. Dismiss each with Escape or, for an unrelated scenario, mark them seen before navigation:

```bash
node "$S/isolated-env.mjs" --run-dir "$R" --bin pnpm -- pnpm --dir "$W/runtime/fleet-core" exec node --import tsx "$S/seed-onboarding.mts" --console-dir "$R/console"
```

## No-cost fake Claude

The launch above uses [fake-claude](../scripts/fake-claude.mjs). Its `log.jsonl` under `$R/fake-claude` shows launch, turn and exit. This exercises real host plumbing without real login, model replies or hooks. For a blocked turn send `SLOW`; create `release` there to continue (120 s cap). For a question create `ask-<sessionId>` using the launch's `sessionId`. For custom replies and boards see [seeding](seed.md).

- A quiet log didn't prove autonomy stayed off. Correlate one known turn with the target, then count **new `turn-start`** records in the action interval, including on existing processes. A new launch isn't a turn. After an autonomy restart compare launch PIDs and effective session IDs.
- For HTTP MCP use `node "$S/fake-claude-mcp.mjs" --dir "$R/fake-claude" --list`, then `--server fleet-objectives --tools` or `--tool <name> --args '<json>'` with the same directory. After a server restart use a new launch: old tokens expire even if the port stays fixed.
- `fleet-commodore` didn't appear in that list because it's an in-process SDK server. Read `sdk-mcp/tools-<pid>.json`, put `{"calls":[{"server":"fleet-commodore","tool":"<name>","args":{}}]}` in `sdk-calls-<sessionId>` and send a message. The next turn writes results in `sdk-mcp/calls-*.json`. This tests the host tool, not what a real CLI chooses. Use synthetic local inputs.
- A Computer Use call can wait on the Console's use-request card. The managing Desktop supplies the helper; setting `FLEET_COMPUTER_USE_HELPER` on the web host didn't start one.
- For harmless input, dialog, fake login and popup targets, `node "$S/page-fixture-server.mjs" --port 0` prints the actual loopback URL and PID. A `window.close()` call isn't an exit; look at the remaining tabs.

### Fake account for live turns

[Serve](#isolate-the-console) sets `CLAUDE_BIN` to the fake CLI, `FAKE_CLAUDE_DIR` to `$R/fake-claude` and `FAKE_CLAUDE_AUTH_MODE=success`. For an already running fake after `--skip-login` or [Desktop with `--agent-cli fake-auth`](desktop/setup.md#preflight-and-ownership), run this on the host with the slot, inside the VM if applicable:

```bash
node "$S/console.mjs" login --run-dir "$R"
```

Use only on a fake-backed Console. The command leaves the login URL unopened and expects `signed_in`. For a single API request see [seed](seed.md#call-the-console-api).

Without a selected account, the seed warm-up and an Objective conversation can both log `undelivered` followed by `agent_signed_out` (`authentication-required`) in the Commodore transcript. A stored `message` with the right `threadObjectiveId` proves attribution only. Match its wake and successful result to a new `turn-start` on the target Commodore’s SDK PID in the fake log.

### Fake results that looked real

- On 2026-10-21 CLI 2.1.302 omitted `ExitPlanMode` in both tested modes under `CONSOLE_DISABLED_TOOLS`. The fake can still force a question via `can_use_tool`; `AskUserQuestion` didn't create the waiting state. Answer over the chat WebSocket with an `answer` command carrying the emitted ask ID ([seed-console.mjs `--answer`](../../console-handoff/scripts/seed-console.mjs)). An empty rejection gets a `nack` with `invalid_answer`. A completed conversation without that synthetic card isn't a regression.
- `FAKE_CLAUDE_TOOLS`, `FAKE_CLAUDE_MODELS`, `FAKE_CLAUDE_REPLIES` and schema-only `FAKE_CLAUDE_STRUCTURED_OUTPUT` supply canned inputs. A listed tool doesn't mean the host executed it. Inspect the call result and the change it made.
- The standard fake has no `complete-on-cancel`, `fail-turn`, `hold-experiments` or `calls/<name>.json` controls. Use a protocol fixture for those races. For an actually retrying runner, `POST /api/v1/commodore/retry` takes `{commodoreId}`.
- Check roster changes in an isolated slot with synthetic account metadata and fake CLIs. A page-only fixture cannot demonstrate a host event. Never import subscription tokens or rely on a personal CLI login.
